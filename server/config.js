import 'dotenv/config';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { badRequest } from './lib/errors.js';

export const MAX_FILES_PER_UPLOAD = 25;

const projectRoot = path.resolve(process.env.APP_ROOT || process.cwd());

/**
 * The application version reported by /api/health, /api/status and the
 * dashboard footer. The desktop apps pass APP_VERSION through the controller
 * because a packaged install keeps package.json inside app.asar, which plain
 * Node cannot read; a source checkout falls back to package.json.
 */
function readAppVersion() {
  const fromEnvironment = String(process.env.APP_VERSION || '').trim();
  if (fromEnvironment) return fromEnvironment;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
    const version = String(pkg.version || '').trim();
    if (version) return version;
  } catch {
    /* a packaged install has no readable package.json next to the server */
  }
  return '1.0.2';
}

// Existing standalone installs may still keep their library on the old default
// volume. Only use that path when a database is already there; a fresh install
// defaults to the signed-in user's profile instead of assuming a D: drive.
const legacyStorageRoot = 'D:\\MyCloudStorage';
const resolvedStorage = process.env.STORAGE_ROOT
  ? process.env.STORAGE_ROOT
  : fs.existsSync(path.join(legacyStorageRoot, 'data', 'cloud.db'))
    ? legacyStorageRoot
    : path.join(os.homedir(), 'PersonalCloud');
const storageRoot = path.resolve(resolvedStorage);
// Metadata lives next to the files by default, so the whole cloud can be
// backed up from one place on the storage drive.
const defaultDataDir = path.join(storageRoot, 'data');
const dataDir = path.resolve(process.env.DATA_DIR || defaultDataDir);
const blobsDir = path.join(storageRoot, 'blobs');
const tempDir = path.join(storageRoot, '.uploads');
const backupsDir = path.join(storageRoot, 'backups');
// Drop folder for manual imports: paste files here, then press "Update DB" in
// the dashboard. Kept outside the mirrored library tree so the scan is quick.
const importDir = path.resolve(process.env.IMPORT_DIR || path.join(storageRoot, 'db'));
const dbFile = path.join(dataDir, 'cloud.db');
// The React build output lives with the front end: <project>/web/dist.
const distDir = path.resolve(process.env.DIST_DIR || path.join(projectRoot, 'web', 'dist'));

/**
 * Local project data is kept in `<project>/data` (database in `data\db`, logs in
 * `data\logs`, certificates in `data\certs`). When DATA_DIR moves (for example
 * to D:\MyCloudStorage\data), copy an existing database across once so users
 * keep their accounts and file index. Older layouts stored it directly in
 * `<project>/data`, so both locations are checked.
 */
function migrateLegacyDataDir(targetDir) {
  const legacyCandidates = [path.join(projectRoot, 'data', 'db'), path.join(projectRoot, 'data')];
  const legacyDir = legacyCandidates.find((dir) => fs.existsSync(path.join(dir, 'cloud.db')));
  if (!legacyDir) return;
  if (path.resolve(legacyDir) === path.resolve(targetDir)) return;
  if (fs.existsSync(path.join(targetDir, 'cloud.db'))) return;

  fs.mkdirSync(targetDir, { recursive: true });
  for (const suffix of ['', '-wal', '-shm']) {
    const source = path.join(legacyDir, `cloud.db${suffix}`);
    if (fs.existsSync(source)) fs.copyFileSync(source, path.join(targetDir, `cloud.db${suffix}`));
  }
  const legacySecret = path.join(legacyDir, '.jwt-secret');
  if (fs.existsSync(legacySecret)) fs.copyFileSync(legacySecret, path.join(targetDir, '.jwt-secret'));
  console.log(`  Database migrated to ${path.join(targetDir, 'cloud.db')}`);
}

// Only the standard location (the storage drive's data folder) adopts the old
// project-local database; custom test/preview directories start clean.
if (path.resolve(dataDir) === path.resolve(defaultDataDir)) {
  migrateLegacyDataDir(dataDir);
}

for (const dir of [dataDir, storageRoot, blobsDir, tempDir, backupsDir, importDir]) {
  fs.mkdirSync(dir, { recursive: true });
}

/**
 * Read a one-time administrator password written by the Windows setup wizard.
 * The file is removed as soon as it is read so the secret is not left on disk.
 */
function readInitialAdminPassword() {
  const credentialFile = String(process.env.ADMIN_PASSWORD_FILE || '').trim();
  if (!credentialFile) return process.env.ADMIN_PASSWORD || '';
  const resolved = path.resolve(credentialFile);
  try {
    const value = fs.readFileSync(resolved, 'utf8').trim();
    try {
      fs.unlinkSync(resolved);
    } catch {
      /* best effort; the desktop also removes its temporary file */
    }
    return value;
  } catch (error) {
    throw new Error(`Could not read the setup credential file: ${error.message}`);
  }
}

function loadJwtSecret() {
  const fromEnv = (process.env.JWT_SECRET || '').trim();
  if (fromEnv.length >= 32) return fromEnv;
  const secretFile = process.env.JWT_SECRET_FILE
    ? path.resolve(process.env.JWT_SECRET_FILE)
    : path.join(dataDir, '.jwt-secret');
  try {
    fs.mkdirSync(path.dirname(secretFile), { recursive: true });
    const existing = fs.readFileSync(secretFile, 'utf8').trim();
    if (existing.length >= 32) return existing;
  } catch {
    /* first run */
  }
  const secret = crypto.randomBytes(48).toString('hex');
  fs.mkdirSync(path.dirname(secretFile), { recursive: true });
  fs.writeFileSync(secretFile, secret, { mode: 0o600 });
  return secret;
}

const maxUploadMb = Math.max(1, Number(process.env.MAX_UPLOAD_MB || 2048));

export const ROOT_FOLDER_LABEL = 'My Files';

/**
 * Resolve a user-supplied directory from the Settings page.
 * Absolute paths only, and never a bare drive root, so a typo cannot point the
 * whole cloud at `C:\`.
 */
export function resolveDirectory(value, label = 'Folder') {
  const raw = String(value || '')
    .trim()
    .replace(/^"(.*)"$/, '$1');
  if (!raw) throw badRequest(`${label} is required.`, 'invalid_folder');
  if (!path.isAbsolute(raw)) {
    throw badRequest(`${label} must be a full path, for example D:\\MyCloudStorage.`, 'invalid_folder');
  }
  const resolved = path.resolve(raw);
  if (resolved === path.parse(resolved).root) {
    throw badRequest(`${label} cannot be a drive root.`, 'invalid_folder');
  }
  return resolved;
}

/** Create a directory and prove it is writable before we rely on it. */
export function prepareDirectory(directory, label = 'Folder') {
  fs.mkdirSync(directory, { recursive: true });
  const probe = path.join(directory, `.write-test-${process.pid}-${Date.now()}.tmp`);
  try {
    fs.writeFileSync(probe, 'ok');
  } catch {
    throw new Error(`${label} is not writable: ${directory}`);
  } finally {
    try {
      fs.unlinkSync(probe);
    } catch {
      /* probe already gone */
    }
  }
  return directory;
}

/**
 * Point the running server at a new storage location (and optionally a new
 * drop folder) without a restart. The metadata database keeps living where it
 * was opened; only the file tree moves.
 */
export function applyRuntimePaths({ storageRoot, importDir } = {}) {
  const nextRoot = storageRoot ? resolveDirectory(storageRoot, 'Storage location') : config.storageRoot;
  const nextImport = importDir ? resolveDirectory(importDir, 'Drop folder') : path.join(nextRoot, 'db');

  prepareDirectory(nextRoot, 'Storage location');
  prepareDirectory(path.join(nextRoot, ROOT_FOLDER_LABEL), 'Library folder');
  prepareDirectory(nextImport, 'Drop folder');

  config.storageRoot = nextRoot;
  config.importDir = nextImport;
  config.blobsDir = path.join(nextRoot, 'blobs');
  config.tempDir = path.join(nextRoot, '.uploads');
  fs.mkdirSync(config.blobsDir, { recursive: true });
  fs.mkdirSync(config.tempDir, { recursive: true });

  return { storageRoot: config.storageRoot, importDir: config.importDir };
}

export function applyUploadLimit(megabytes) {
  const value = Math.round(Number(megabytes));
  const next = Number.isFinite(value) ? Math.min(20480, Math.max(1, value)) : config.maxUploadMb;
  config.maxUploadMb = next;
  config.maxUploadBytes = next * 1024 * 1024;
  return next;
}

export function applySessionDays(days) {
  const value = Math.round(Number(days));
  const next = Number.isFinite(value) ? Math.min(365, Math.max(1, value)) : config.sessionDays;
  config.sessionDays = next;
  return next;
}

export const config = {
  projectRoot,
  dataDir,
  storageRoot,
  blobsDir,
  tempDir,
  backupsDir,
  importDir,
  dbFile,
  distDir,
  host: process.env.HOST || '127.0.0.1',
  port: Number(process.env.PORT || 3000),
  isProd: process.env.NODE_ENV === 'production',
  jwtSecret: loadJwtSecret(),
  cookieName: process.env.COOKIE_NAME || 'mpc_session',
  sessionDays: Math.max(1, Number(process.env.SESSION_DAYS || 7)),
  maxUploadMb,
  maxUploadBytes: maxUploadMb * 1024 * 1024,
  adminUsername: (process.env.ADMIN_USERNAME || 'admin').trim(),
  adminPassword: readInitialAdminPassword(),
  appName: 'Personal Cloud',
  version: readAppVersion(),
  desktopSupervised: process.env.DESKTOP_SUPERVISED === '1',
};
