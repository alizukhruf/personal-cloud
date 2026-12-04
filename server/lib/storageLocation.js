import fs from 'node:fs';
import path from 'node:path';
import { applyRuntimePaths, config, prepareDirectory, resolveDirectory, ROOT_FOLDER_LABEL } from '../config.js';
import { setAppSetting } from '../db.js';
import { logActivity } from './activity.js';
import { ensureAutoFolders } from './autoFolders.js';
import { HttpError } from './errors.js';

/**
 * Storage location changes
 * ------------------------
 * The admin can point the cloud at any folder on the machine from Settings.
 * The new location is created automatically (including `My Files` and the `db`
 * drop folder), the choice is persisted in the database, and — unless the admin
 * opted out — the existing library tree is moved across so the drive keeps a
 * single copy of every file.
 */

const MAX_MOVE_FILES = 20000;

function isInside(child, parent) {
  const a = path.resolve(child).toLowerCase();
  const b = path.resolve(parent).toLowerCase();
  return a === b || a.startsWith(`${b}${path.sep}`);
}

function moveFile(from, to, counters) {
  if (fs.existsSync(to)) {
    counters.skipped += 1;
    return;
  }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    fs.renameSync(from, to);
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
    fs.copyFileSync(from, to);
    fs.unlinkSync(from);
  }
  counters.moved += 1;
}

/** Move every file in a tree, preserving relative paths, then drop empty folders. */
function mirrorTree(sourceDir, targetDir, counters, depth = 0) {
  if (depth > 24) return;
  if (counters.moved + counters.failed >= MAX_MOVE_FILES) return;

  let entries;
  try {
    entries = fs.readdirSync(sourceDir, { withFileTypes: true });
  } catch {
    return;
  }

  try {
    fs.mkdirSync(targetDir, { recursive: true });
  } catch {
    counters.failed += 1;
    return;
  }

  for (const entry of entries) {
    if (counters.moved + counters.failed >= MAX_MOVE_FILES) return;
    const from = path.join(sourceDir, entry.name);
    const to = path.join(targetDir, entry.name);

    if (entry.isDirectory()) {
      mirrorTree(from, to, counters, depth + 1);
      try {
        if (fs.readdirSync(from).length === 0) fs.rmdirSync(from);
      } catch {
        /* directory still in use */
      }
      continue;
    }
    if (!entry.isFile()) continue;

    counters.scanned += 1;
    try {
      moveFile(from, to, counters);
    } catch {
      counters.failed += 1;
    }
  }
}

export function storageLocationInfo() {
  return {
    storageRoot: config.storageRoot,
    importDir: config.importDir,
    databasePath: config.dbFile,
    libraryRoot: path.join(config.storageRoot, ROOT_FOLDER_LABEL),
  };
}

export function changeStorageLocation({ storageRoot, importDir, migrate = true, actorId = null } = {}) {
  const previousRoot = config.storageRoot;
  const previousImport = config.importDir;
  let nextRoot;
  let nextImport;
  try {
    nextRoot = resolveDirectory(storageRoot, 'Storage location');
    nextImport = importDir ? resolveDirectory(importDir, 'Drop folder') : path.join(nextRoot, 'db');

    // A drop folder inside the old storage root follows the cloud to the new
    // root instead of being left behind (same relative place, e.g. <root>\db).
    if (
      importDir &&
      path.resolve(previousRoot).toLowerCase() !== path.resolve(nextRoot).toLowerCase() &&
      isInside(nextImport, previousRoot) &&
      !isInside(nextImport, nextRoot)
    ) {
      nextImport = path.join(nextRoot, path.relative(previousRoot, nextImport));
    }
  } catch (error) {
    throw new HttpError(400, error.message, 'invalid_storage_path');
  }

  try {
    prepareDirectory(nextRoot, 'Storage location');
    prepareDirectory(path.join(nextRoot, ROOT_FOLDER_LABEL), 'Library folder');
    prepareDirectory(path.join(nextRoot, 'blobs', 'locker'), 'Locker vault');
    prepareDirectory(nextImport, 'Drop folder');
  } catch (error) {
    throw new HttpError(400, error.message, 'storage_not_writable');
  }

  const rootChanged = path.resolve(previousRoot).toLowerCase() !== path.resolve(nextRoot).toLowerCase();
  const importChanged = path.resolve(previousImport).toLowerCase() !== path.resolve(nextImport).toLowerCase();

  const counters = { scanned: 0, moved: 0, skipped: 0, failed: 0 };

  if (migrate && rootChanged && !isInside(nextRoot, previousRoot) && !isInside(previousRoot, nextRoot)) {
    try {
      mirrorTree(path.join(previousRoot, ROOT_FOLDER_LABEL), path.join(nextRoot, ROOT_FOLDER_LABEL), counters);
      mirrorTree(path.join(previousRoot, 'blobs', 'locker'), path.join(nextRoot, 'blobs', 'locker'), counters);
    } catch (error) {
      console.error('Library migration failed:', error.message);
    }
  }

  if (migrate && importChanged && fs.existsSync(previousImport) && !isInside(nextImport, previousImport)) {
    try {
      mirrorTree(previousImport, nextImport, counters);
    } catch (error) {
      console.error('Drop folder migration failed:', error.message);
    }
  }

  applyRuntimePaths({ storageRoot: nextRoot, importDir: nextImport });
  setAppSetting('storageRoot', config.storageRoot);
  setAppSetting('importDir', config.importDir);

  // Create Photos / Videos / Documents / Audio (and My Files) at the new root
  // immediately, so the drive looks complete even before the first upload.
  if (actorId) {
    try {
      ensureAutoFolders(actorId);
    } catch (error) {
      console.error('Could not prepare library folders at the new location:', error.message);
    }
  }

  if (rootChanged || importChanged) {
    logActivity({
      userId: actorId,
      action: 'storage',
      itemType: 'system',
      itemName: config.storageRoot,
      detail: JSON.stringify({
        from: previousRoot,
        to: config.storageRoot,
        fromImport: previousImport,
        toImport: config.importDir,
        migrate,
        ...counters,
      }),
    });
  }

  const message = rootChanged || importChanged ? 'Storage location updated.' : 'No changes.';

  return {
    ...storageLocationInfo(),
    changed: rootChanged || importChanged,
    rootChanged,
    importChanged,
    ...counters,
    message,
  };
}
