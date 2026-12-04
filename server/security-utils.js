import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { DatabaseSync } from 'node:sqlite';

/**
 * Create the first administrator inside the selected database without running
 * the full server. Existing databases are never re-initialized or overwritten:
 * when any user already exists this function reports that and changes nothing.
 */
export function ensureAdminAccount(dbFile, username, password) {
  const resolved = path.resolve(dbFile);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });

  const database = new DatabaseSync(resolved);
  try {
    database.exec('PRAGMA journal_mode = WAL;');
    database.exec('PRAGMA foreign_keys = ON;');
    database.exec('PRAGMA busy_timeout = 5000;');
    database.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        display_name TEXT NOT NULL,
        email TEXT,
        avatar_url TEXT,
        avatar_color TEXT NOT NULL DEFAULT '#168BFF',
        role TEXT NOT NULL DEFAULT 'admin',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_login_at TEXT
      );
      CREATE TABLE IF NOT EXISTS user_settings (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        theme TEXT NOT NULL DEFAULT 'dark',
        compact INTEGER NOT NULL DEFAULT 0,
        default_view TEXT NOT NULL DEFAULT 'grid',
        appearance_json TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL
      );
    `);

    const existing = database.prepare('SELECT COUNT(*) AS count FROM users').get();
    if (Number(existing?.count || 0) > 0) {
      const admin = database
        .prepare("SELECT username FROM users WHERE role = 'admin' ORDER BY created_at LIMIT 1")
        .get();
      return { created: false, existing: true, username: String(admin?.username || '') };
    }

    const id = crypto.randomUUID();
    const timestamp = new Date().toISOString();
    const passwordHash = bcrypt.hashSync(password, 12);

    database.exec('BEGIN IMMEDIATE');
    try {
      database
        .prepare(
          `INSERT INTO users
             (id, username, password_hash, display_name, email, avatar_color, role, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'admin', ?, ?)`,
        )
        .run(id, username, passwordHash, 'Administrator', null, '#4F8DFD', timestamp, timestamp);
      database
        .prepare(
          `INSERT INTO user_settings (user_id, theme, compact, default_view, updated_at)
           VALUES (?, 'dark', 0, 'grid', ?)`,
        )
        .run(id, timestamp);
      database.exec('COMMIT');
    } catch (error) {
      try {
        database.exec('ROLLBACK');
      } catch {
        /* ignore rollback failure */
      }
      throw error;
    }

    return { created: true, existing: false, username, userId: id };
  } finally {
    try {
      database.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      /* a busy checkpoint is safe */
    }
    try {
      database.close();
    } catch {
      /* already closed */
    }
  }
}
