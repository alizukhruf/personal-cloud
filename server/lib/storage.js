import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config, ROOT_FOLDER_LABEL } from '../config.js';
import { q } from '../db.js';
import { descendantFolderIds, resolveStoragePath, sanitizeFilename, splitFilename } from './media.js';

/**
 * On-disk layout
 * --------------
 * Files are mirrored into the same folder tree the UI shows:
 *
 *   D:\MyCloudStorage\My Files\Photos\Screenshot 2026-11-12.png
 *   D:\MyCloudStorage\My Files\Documents\Guide.pdf
 *   D:\MyCloudStorage\My Files\Photos\Trip 2026\beach.jpg
 *
 * `My Files` is the cloud root (folder_id = NULL); every real folder adds one
 * path segment. The database still stores a relative path (`rel_path`) so the
 * storage root can be moved without rewriting rows.
 */

export { ROOT_FOLDER_LABEL };

/**
 * The Locker is a virtual folder: its files live encrypted inside
 * `<storageRoot>/blobs/locker` and are never mirrored into `My Files`.
 */
export function isLockerFolder(folderId) {
  if (!folderId) return false;
  try {
    const row = q.get('SELECT system_key FROM folders WHERE id = ?', folderId);
    return row?.system_key === 'locker';
  } catch {
    return false;
  }
}

export function folderChain(folderId) {
  const chain = [];
  let currentId = folderId || null;
  let guard = 0;
  while (currentId && guard < 64) {
    const row = q.get('SELECT id, name, parent_id FROM folders WHERE id = ?', currentId);
    if (!row) break;
    chain.unshift(row);
    currentId = row.parent_id || null;
    guard += 1;
  }
  return chain;
}

export function folderSegments(folderId) {
  return folderChain(folderId).map((folder) => sanitizeFilename(folder.name) || 'Folder');
}

/** Relative directory, always using forward slashes (portable for rel_path). */
export function folderRelativeDir(folderId) {
  return path.posix.join(ROOT_FOLDER_LABEL, ...folderSegments(folderId));
}

export function folderAbsoluteDir(folderId) {
  return resolveStoragePath(folderRelativeDir(folderId));
}

export function ensureFolderDirectory(folderId) {
  const absolute = folderAbsoluteDir(folderId);
  fs.mkdirSync(absolute, { recursive: true });
  return absolute;
}

function nameInUse(absoluteDir, name, ignoreAbsolutePath) {
  const candidate = path.join(absoluteDir, name);
  if (ignoreAbsolutePath && path.resolve(candidate).toLowerCase() === path.resolve(ignoreAbsolutePath).toLowerCase()) {
    return false;
  }
  return fs.existsSync(candidate);
}

function uniqueDiskName(absoluteDir, desiredName, ignoreAbsolutePath) {
  const cleaned = sanitizeFilename(desiredName);
  if (!nameInUse(absoluteDir, cleaned, ignoreAbsolutePath)) return cleaned;
  const { base, ext } = splitFilename(cleaned);
  for (let i = 1; i < 5000; i += 1) {
    const candidate = `${base} (${i})${ext}`;
    if (!nameInUse(absoluteDir, candidate, ignoreAbsolutePath)) return candidate;
  }
  return `${base}-${Date.now()}${ext}`;
}

/**
 * Where a brand-new upload should be written. The visible file name is used on
 * disk (with a numeric suffix if a stale file is already sitting there).
 */
export function newStorageLocation(name, folderId = null) {
  if (isLockerFolder(folderId)) {
    const vaultDir = path.join(config.blobsDir, 'locker');
    fs.mkdirSync(vaultDir, { recursive: true });
    const storedName = `${crypto.randomUUID()}.pclk`;
    const absolutePath = path.join(vaultDir, storedName);
    const relPath = path.posix.join('blobs', 'locker', storedName);
    return { storedName, relPath, absolutePath, encrypted: true };
  }

  const absoluteDir = ensureFolderDirectory(folderId);
  const storedName = uniqueDiskName(absoluteDir, name);
  const absolutePath = path.join(absoluteDir, storedName);
  const relPath = path.posix.join(folderRelativeDir(folderId), storedName);
  return { storedName, relPath, absolutePath, encrypted: false };
}

/**
 * Relative directories that mirror a folder in the database (plus the My Files
 * root). These must survive even when they are empty so the drive keeps
 * showing the same folder tree as the app.
 */
function managedFolderDirs() {
  const dirs = new Set([ROOT_FOLDER_LABEL.toLowerCase()]);
  try {
    for (const row of q.all("SELECT id FROM folders WHERE COALESCE(system_key, '') <> 'locker'")) {
      dirs.add(folderRelativeDir(row.id).toLowerCase());
    }
  } catch {
    /* database not ready yet */
  }
  return dirs;
}

/** Remove now-empty directories, walking up but never touching managed ones. */
export function pruneEmptyDirectories(startDir) {
  if (!startDir) return;
  const root = path.resolve(config.storageRoot).toLowerCase();
  const managed = managedFolderDirs();
  let current = path.resolve(startDir);
  let guard = 0;
  while (guard < 64) {
    guard += 1;
    const normalized = current.toLowerCase();
    if (normalized === root || !normalized.startsWith(`${root}${path.sep}`)) return;
    const relative = path.relative(path.resolve(config.storageRoot), current).split(path.sep).join('/').toLowerCase();
    try {
      if (fs.readdirSync(current).length > 0) return;
      if (!managed.has(relative)) fs.rmdirSync(current);
    } catch {
      return;
    }
    current = path.dirname(current);
  }
}

/**
 * Bring one file's physical storage in line with its database row (folder,
 * name and extension). Safe to call after rename/move/restore: a missing file
 * is left untouched so the row can still be fixed by an administrator.
 */
export function syncFileStorage(fileId) {
  const row = q.get('SELECT * FROM files WHERE id = ?', fileId);
  if (!row) return null;
  // Locker files are encrypted vault entries with a random on-disk name; never
  // mirror them into the visible folder tree.
  if (Number(row.locked) || isLockerFolder(row.folder_id)) return row;

  const absoluteDir = folderAbsoluteDir(row.folder_id);
  const desiredName = sanitizeFilename(row.name);
  const desiredPath = path.join(absoluteDir, desiredName);

  let sourcePath = null;
  try {
    sourcePath = resolveStoragePath(row.rel_path);
  } catch {
    sourcePath = null;
  }

  if (sourcePath && path.resolve(sourcePath).toLowerCase() === path.resolve(desiredPath).toLowerCase()) {
    return row;
  }
  if (!sourcePath || !fs.existsSync(sourcePath)) return row;

  fs.mkdirSync(absoluteDir, { recursive: true });
  const storedName = uniqueDiskName(absoluteDir, desiredName, sourcePath);
  const absolutePath = path.join(absoluteDir, storedName);

  try {
    fs.renameSync(sourcePath, absolutePath);
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
    fs.copyFileSync(sourcePath, absolutePath);
    fs.unlinkSync(sourcePath);
  }

  const relPath = path.posix.join(folderRelativeDir(row.folder_id), storedName);
  q.run('UPDATE files SET stored_name = ?, rel_path = ? WHERE id = ?', storedName, relPath, fileId);
  pruneEmptyDirectories(path.dirname(sourcePath));

  return { ...row, stored_name: storedName, rel_path: relPath };
}

/** Recursively delete empty directories left behind by a rename or move. */
export function removeEmptyTree(startDir) {
  if (!startDir) return;
  const root = path.resolve(config.storageRoot).toLowerCase();
  const resolved = path.resolve(startDir);
  const normalized = resolved.toLowerCase();
  if (normalized === root || !normalized.startsWith(`${root}${path.sep}`)) return;

  const relative = path.relative(path.resolve(config.storageRoot), resolved).split(path.sep).join('/').toLowerCase();
  // The folder may have been restored or renamed to this very path again.
  if (managedFolderDirs().has(relative)) return;

  let entries = [];
  try {
    entries = fs.readdirSync(resolved, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) removeEmptyTree(path.join(resolved, entry.name));
  }
  try {
    if (fs.readdirSync(resolved).length === 0) fs.rmdirSync(resolved);
  } catch {
    /* directory vanished or is in use */
  }
}

/** Re-home every file inside a folder subtree (used after rename or move). */
export function syncFolderStorage(folderId) {
  if (!folderId) return 0;
  const ids = descendantFolderIds(folderId);
  if (!ids.length) return 0;
  const placeholders = ids.map(() => '?').join(',');
  const rows = q.all(`SELECT id, rel_path FROM files WHERE folder_id IN (${placeholders})`, ...ids);

  let moved = 0;
  for (const row of rows) {
    try {
      const updated = syncFileStorage(row.id);
      if (updated && updated.rel_path !== row.rel_path) moved += 1;
    } catch (error) {
      console.error(`Could not re-home file ${row.id}:`, error.message);
    }
  }
  return moved;
}

/**
 * One-time (and idempotent) migration of legacy `blobs/YYYY/MM/<uuid>` files
 * into the friendly folder layout. Runs on every server start and only moves
 * rows whose path is out of date.
 */
export function migrateStorageLayout() {
  const rows = q.all('SELECT id, rel_path FROM files');
  let moved = 0;
  for (const row of rows) {
    try {
      const updated = syncFileStorage(row.id);
      if (updated && updated.rel_path !== row.rel_path) moved += 1;
    } catch (error) {
      console.error(`Storage migration failed for file ${row.id}:`, error.message);
    }
  }
  return moved;
}
