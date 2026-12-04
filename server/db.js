import fs from 'node:fs';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

const db = new DatabaseSync(config.dbFile);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA busy_timeout = 5000;');

export const nowIso = () => new Date().toISOString();

db.exec(`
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

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    ip TEXT,
    user_agent TEXT,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    revoked_at TEXT
  );

  CREATE TABLE IF NOT EXISTS folders (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    system_key TEXT,
    parent_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
    starred INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    trashed_at TEXT,
    trashed_with TEXT,
    original_parent_id TEXT
  );

  CREATE TABLE IF NOT EXISTS files (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    stored_name TEXT NOT NULL,
    rel_path TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    ext TEXT,
    size INTEGER NOT NULL,
    kind TEXT NOT NULL,
    folder_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
    starred INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    accessed_at TEXT,
    trashed_at TEXT,
    trashed_with TEXT,
    original_folder_id TEXT
  );

  CREATE TABLE IF NOT EXISTS user_settings (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    theme TEXT NOT NULL DEFAULT 'dark',
    compact INTEGER NOT NULL DEFAULT 0,
    default_view TEXT NOT NULL DEFAULT 'grid',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS activity_logs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    action TEXT NOT NULL,
    item_type TEXT,
    item_id TEXT,
    item_name TEXT,
    detail TEXT,
    created_at TEXT NOT NULL
  );

  -- Installation-wide preferences chosen from the admin Settings page
  -- (storage location, drop folder, upload limit). Kept in the database so the
  -- choices survive restarts and follow the metadata file.
  CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT,
    updated_at TEXT NOT NULL
  );

  -- Notepad documents. Text is stored as Markdown so notes stay portable and
  -- can be exported to any other editor.
  CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT 'blue',
    pinned INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_files_folder ON files(owner_id, folder_id, trashed_at);
  CREATE INDEX IF NOT EXISTS idx_files_kind ON files(owner_id, kind, trashed_at);
  CREATE INDEX IF NOT EXISTS idx_files_name ON files(owner_id, name);
  CREATE INDEX IF NOT EXISTS idx_files_starred ON files(owner_id, starred);
  CREATE INDEX IF NOT EXISTS idx_files_updated ON files(owner_id, updated_at);
  CREATE INDEX IF NOT EXISTS idx_files_trashed ON files(owner_id, trashed_at);
  CREATE INDEX IF NOT EXISTS idx_folders_parent ON folders(owner_id, parent_id, trashed_at);
  CREATE INDEX IF NOT EXISTS idx_folders_starred ON folders(owner_id, starred);
  CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_logs(user_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id, revoked_at);
`);

/**
 * Safe schema updates. Existing databases created by earlier versions keep
 * their data; only missing columns/tables are added.
 */
function ensureColumn(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

ensureColumn('users', 'avatar_url', 'TEXT');
ensureColumn('folders', 'starred', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('folders', 'trashed_at', 'TEXT');
ensureColumn('folders', 'trashed_with', 'TEXT');
ensureColumn('folders', 'original_parent_id', 'TEXT');
ensureColumn('folders', 'system_key', 'TEXT');
ensureColumn('files', 'kind', "TEXT NOT NULL DEFAULT 'other'");
ensureColumn('files', 'starred', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('files', 'locked', 'INTEGER NOT NULL DEFAULT 0');

ensureColumn('files', 'accessed_at', 'TEXT');
ensureColumn('files', 'trashed_at', 'TEXT');
ensureColumn('files', 'trashed_with', 'TEXT');
ensureColumn('files', 'original_folder_id', 'TEXT');
ensureColumn('user_settings', 'theme', "TEXT NOT NULL DEFAULT 'dark'");
ensureColumn('user_settings', 'compact', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('user_settings', 'default_view', "TEXT NOT NULL DEFAULT 'grid'");
// Theme, accent colour, page background and interface tuning are kept together
// in one JSON column so new appearance options never need another migration.
ensureColumn('user_settings', 'appearance_json', "TEXT NOT NULL DEFAULT '{}'");

// The column is created by the migration above, so this index is safe for
// both fresh databases and installations upgraded from older releases.
db.exec('CREATE INDEX IF NOT EXISTS idx_folders_system ON folders(owner_id, system_key);');
db.exec('CREATE INDEX IF NOT EXISTS idx_files_locked ON files(owner_id, locked, trashed_at);');
db.exec('CREATE INDEX IF NOT EXISTS idx_notes_owner ON notes(owner_id, updated_at);');

// Repair trash rows written by releases that tagged a deleted root folder with
// its own ID in `trashed_with`. That column exists only to mark the descendants
// that were trashed together with a folder; a NULL value is what makes the
// folder itself (and therefore its contents) visible in the Trash again.
// Idempotent, so it is safe on every start.
db.exec(`
  UPDATE folders SET trashed_with = NULL
   WHERE trashed_at IS NOT NULL AND trashed_with = id;
`);

export const q = {
  get: (sql, ...params) => db.prepare(sql).get(...params),
  all: (sql, ...params) => db.prepare(sql).all(...params),
  run: (sql, ...params) => db.prepare(sql).run(...params),
};

/** Runtime preferences stored in `app_settings` (storage location, limits…). */
export function getAppSetting(key, fallback = null) {
  try {
    const row = q.get('SELECT value FROM app_settings WHERE key = ?', key);
    return row && row.value != null ? row.value : fallback;
  } catch {
    return fallback;
  }
}

export function setAppSetting(key, value) {
  q.run(
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    key,
    value == null ? null : String(value),
    nowIso(),
  );
}

export function appSettingNumber(key, fallback) {
  const raw = getAppSetting(key);
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function transaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore rollback failure */
    }
    throw error;
  }
}

function seedAdministrator() {
  const { c } = q.get('SELECT COUNT(*) AS c FROM users');
  if (c > 0) return;

  if (!config.adminPassword) {
    throw new Error(
      'No administrator exists yet. Run the Personal Cloud setup wizard (desktop app) or set ADMIN_USERNAME and ADMIN_PASSWORD before starting the server.',
    );
  }

  const id = crypto.randomUUID();
  const timestamp = nowIso();
  const passwordHash = bcrypt.hashSync(config.adminPassword, 12);

  q.run(
    `INSERT INTO users (id, username, password_hash, display_name, email, avatar_color, role, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'admin', ?, ?)`,
    id,
    config.adminUsername,
    passwordHash,
    'Administrator',
    null,
    '#4F8DFD',
    timestamp,
    timestamp,
  );
  q.run(
    `INSERT INTO user_settings (user_id, theme, compact, default_view, updated_at)
     VALUES (?, 'dark', 0, 'grid', ?)`,
    id,
    timestamp,
  );

  console.log('');
  console.log('  ============================================================');
  console.log('     Personal Cloud - administrator account created');
  console.log(`   Username: ${config.adminUsername}`);
  console.log('   Password: the password chosen during setup (never written to logs)');
  console.log('   Change it from Settings -> Security after first login.');
  console.log('  ============================================================');
  console.log('');
}

seedAdministrator();

export function isStorageWritable(root = config.storageRoot) {
  try {
    fs.accessSync(root, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

let databaseClosed = false;

/** Close SQLite cleanly so the WAL is checkpointed before process exit. */
export function closeDatabase() {
  if (databaseClosed) return;
  databaseClosed = true;
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    /* a busy checkpoint is safe; SQLite recovers on the next open */
  }
  try {
    db.close();
  } catch {
    /* already closed */
  }
}

export default db;
