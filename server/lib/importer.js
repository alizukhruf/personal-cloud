import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { nowIso, q } from '../db.js';
import { ensureAutoFolders } from './autoFolders.js';
import { logActivity } from './activity.js';
import { HttpError, insufficientStorage } from './errors.js';
import { kindFor, mimeFor, sanitizeFilename, serializeFile, uniqueName } from './media.js';
import { newStorageLocation, folderRelativeDir, ROOT_FOLDER_LABEL } from './storage.js';

/**
 * Drop-folder import
 * ------------------
 * Anything the user pastes into `config.importDir` (D:\MyCloudStorage\db by
 * default) is moved into the library and indexed in the metadata database when
 * they press "Update DB". Files are filed by kind exactly like uploads made at
 * the cloud root: photos → Photos, videos → Videos, documents → Documents,
 * audio → Audio, everything else → My Files. Moving (rather than copying) keeps
 * the drive free of duplicates, and sub-directories in the drop folder are
 * flattened into those library folders.
 *
 * The same button also indexes files that were copied straight into the library
 * tree from Explorer (for example `My Files\Photos`), so the app never shows an
 * empty library while the drive clearly contains files.
 */

const MAX_FILES_PER_SYNC = 1000;
const IGNORED_NAMES = new Set(['desktop.ini', 'thumbs.db', 'ehthumbs.db', '.ds_store']);

function isInside(child, parent) {
  const childPath = path.resolve(child).toLowerCase();
  const parentPath = path.resolve(parent).toLowerCase();
  return childPath === parentPath || childPath.startsWith(`${parentPath}${path.sep}`);
}

/** Directories that belong to the app itself and must never be imported. */
function protectedRoots() {
  return [config.dataDir, config.blobsDir, config.tempDir, path.join(config.storageRoot, 'My Files')];
}

function isProtected(absolutePath) {
  return protectedRoots().some((root) => isInside(absolutePath, root));
}

function shouldSkipName(name) {
  const lower = name.toLowerCase();
  return !name || name.startsWith('.') || name.startsWith('~$') || IGNORED_NAMES.has(lower);
}

function walk(directory, files = [], depth = 0) {
  if (depth > 16 || files.length >= MAX_FILES_PER_SYNC) return files;
  let entries;
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return files;
  }

  for (const entry of entries) {
    if (files.length >= MAX_FILES_PER_SYNC) break;
    const absolute = path.join(directory, entry.name);
    if (isProtected(absolute) || shouldSkipName(entry.name)) continue;
    if (entry.isDirectory()) {
      walk(absolute, files, depth + 1);
    } else if (entry.isFile()) {
      files.push(absolute);
    }
  }
  return files;
}

function availableBytes() {
  try {
    const stats = fs.statfsSync(config.storageRoot);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}

/** Remove sub-directories left empty after their files moved into the library. */
function pruneEmptyDirectories(directory) {
  let entries;
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const child = path.join(directory, entry.name);
    pruneEmptyDirectories(child);
    try {
      if (fs.readdirSync(child).length === 0) fs.rmdirSync(child);
    } catch {
      /* directory vanished or is in use */
    }
  }
}

export function importFolderInfo() {
  return {
    path: config.importDir,
    exists: fs.existsSync(config.importDir),
    storageRoot: config.storageRoot,
    libraryRoot: path.join(config.storageRoot, ROOT_FOLDER_LABEL),
    maxFilesPerSync: MAX_FILES_PER_SYNC,
  };
}

/** Every live folder keyed by its on-disk relative directory (lower-case). */
function folderDirectoryIndex(ownerId) {
  const map = new Map();
  const rows = q.all(
    `SELECT id, name, parent_id, system_key FROM folders
      WHERE owner_id = ? AND trashed_at IS NULL
        AND COALESCE(system_key, '') <> 'locker'`,
    ownerId,
  );
  for (const row of rows) {
    try {
      map.set(folderRelativeDir(row.id).toLowerCase(), row);
    } catch {
      /* folder chain broken: index the file without a folder */
    }
  }
  return map;
}

/**
 * Index files that already live in the library tree
 * ------------------------------------------------
 * Users (reasonably) copy photos straight into
 * `D:\MyCloudStorage\My Files\Photos` from Explorer. Those files exist on disk
 * but not in the metadata table, so the app used to show nothing. This pass
 * adds a row for every unknown file *in place* — nothing is moved, renamed or
 * duplicated — and maps it to the matching folder so previews, search and the
 * dashboard counters all work.
 */
export function indexLibraryFiles(ownerId, limit = MAX_FILES_PER_SYNC) {
  const libraryRoot = path.join(config.storageRoot, ROOT_FOLDER_LABEL);
  try {
    fs.mkdirSync(libraryRoot, { recursive: true });
  } catch (error) {
    throw new HttpError(
      503,
      `Could not open the library folder (${libraryRoot}): ${error.message}`,
      'storage_unavailable',
    );
  }

  const folders = folderDirectoryIndex(ownerId);
  const known = new Set(
    q
      .all('SELECT rel_path FROM files WHERE owner_id = ?', ownerId)
      .map((row) => String(row.rel_path || '').toLowerCase()),
  );

  const indexed = [];
  const failed = [];
  let scanned = 0;
  const touchedFolders = new Set();
  const timestamp = nowIso();

  const visit = (directory, depth = 0) => {
    if (depth > 24 || indexed.length >= limit) return;
    let entries;
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (indexed.length >= limit) break;
      if (shouldSkipName(entry.name)) continue;
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        visit(absolute, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      scanned += 1;

      const relative = path.relative(config.storageRoot, absolute).split(path.sep).join('/');
      if (known.has(relative.toLowerCase())) continue;

      let stat;
      try {
        stat = fs.statSync(absolute);
      } catch {
        continue;
      }

      const diskName = path.basename(absolute);
      const storedName = sanitizeFilename(diskName) || 'untitled';
      const folder = folders.get(path.posix.dirname(relative).toLowerCase()) || null;
      const folderId = folder ? folder.id : null;
      const displayName = uniqueName(ownerId, folderId, storedName);
      const mimeType = mimeFor(displayName);
      const kind = kindFor(displayName, mimeType);
      const fileDate = Number.isNaN(stat.mtime.getTime()) ? timestamp : stat.mtime.toISOString();

      try {
        const id = crypto.randomUUID();
        q.run(
          `INSERT INTO files
             (id, owner_id, name, stored_name, rel_path, mime_type, ext, size, kind, folder_id,
              starred, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
          id,
          ownerId,
          displayName,
          diskName,
          relative,
          mimeType,
          path.extname(diskName).slice(1).toLowerCase() || null,
          Number(stat.size || 0),
          kind,
          folderId,
          fileDate,
          timestamp,
        );

        if (folderId) touchedFolders.add(folderId);

        logActivity({
          userId: ownerId,
          action: 'index',
          itemType: 'file',
          itemId: id,
          itemName: displayName,
          detail: JSON.stringify({ size: Number(stat.size || 0), kind, folderId, source: relative }),
        });

        const row = q.get(
          `SELECT f.*, p.name AS folder_name FROM files f
             LEFT JOIN folders p ON p.id = f.folder_id WHERE f.id = ?`,
          id,
        );
        indexed.push(serializeFile(row));
        known.add(relative.toLowerCase());
      } catch (error) {
        failed.push({ name: displayName, error: error.message });
      }
    }
  };

  visit(libraryRoot);

  for (const folderId of touchedFolders) {
    q.run('UPDATE folders SET updated_at = ? WHERE id = ?', timestamp, folderId);
  }

  return { indexed, failed, scanned };
}

export function syncImportFolder(ownerId) {
  if (isInside(config.importDir, config.dataDir) || isInside(config.importDir, config.blobsDir)) {
    throw new HttpError(
      500,
      `The import folder (${config.importDir}) cannot be inside the app's database or blob storage. Choose a separate folder such as D:\\MyCloudStorage\\db.`,
      'invalid_import_dir',
    );
  }

  if (!fs.existsSync(config.storageRoot)) {
    throw new HttpError(
      503,
      'The storage drive is unavailable. Check that the D: drive is connected.',
      'storage_unavailable',
    );
  }

  try {
    fs.mkdirSync(config.importDir, { recursive: true });
  } catch (error) {
    throw new HttpError(
      503,
      `Could not open the import folder (${config.importDir}): ${error.message}`,
      'import_dir_unavailable',
    );
  }

  // Prepare Photos / Videos / Documents / Audio so every import lands in the
  // same place an upload would.
  const autoFolders = ensureAutoFolders(ownerId);
  const sources = walk(config.importDir);

  const free = availableBytes();
  if (free !== null && sources.length) {
    let incoming = 0;
    for (const source of sources) {
      try {
        incoming += fs.statSync(source).size;
      } catch {
        /* counted as failed below */
      }
    }
    if (incoming + 64 * 1024 * 1024 > free) {
      throw insufficientStorage('There is not enough free disk space on the storage drive for these files.');
    }
  }

  const imported = [];
  const failed = [];
  let skipped = 0;
  const touchedFolders = new Set();
  const timestamp = nowIso();

  for (const source of sources) {
    let stat;
    try {
      stat = fs.statSync(source);
    } catch {
      skipped += 1;
      continue;
    }
    if (!stat.isFile()) {
      skipped += 1;
      continue;
    }

    const displayName = sanitizeFilename(path.basename(source));
    if (!displayName || shouldSkipName(displayName)) {
      skipped += 1;
      continue;
    }

    const mimeType = mimeFor(displayName);
    const kind = kindFor(displayName, mimeType);
    const destination =
      kind === 'image' || kind === 'video' || kind === 'document' || kind === 'audio' ? autoFolders[kind] : null;
    const unique = uniqueName(ownerId, destination?.id ?? null, displayName);
    const location = newStorageLocation(unique, destination?.id ?? null);
    const fileDate = Number.isNaN(stat.mtime.getTime()) ? timestamp : stat.mtime.toISOString();
    let moved = false;

    try {
      try {
        fs.renameSync(source, location.absolutePath);
      } catch (error) {
        if (error.code !== 'EXDEV') throw error;
        fs.copyFileSync(source, location.absolutePath);
        fs.unlinkSync(source);
      }
      moved = true;

      const id = crypto.randomUUID();
      q.run(
        `INSERT INTO files
           (id, owner_id, name, stored_name, rel_path, mime_type, ext, size, kind, folder_id,
            starred, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        id,
        ownerId,
        unique,
        location.storedName,
        location.relPath,
        mimeType,
        path.extname(unique).slice(1).toLowerCase() || null,
        Number(stat.size || 0),
        kind,
        destination?.id ?? null,
        fileDate,
        timestamp,
      );

      if (destination) touchedFolders.add(destination.id);

      logActivity({
        userId: ownerId,
        action: 'import',
        itemType: 'file',
        itemId: id,
        itemName: unique,
        detail: JSON.stringify({
          size: Number(stat.size || 0),
          kind,
          folderId: destination?.id ?? null,
          source: path.basename(source),
        }),
      });

      const row = q.get(
        `SELECT f.*, p.name AS folder_name FROM files f
           LEFT JOIN folders p ON p.id = f.folder_id WHERE f.id = ?`,
        id,
      );
      imported.push(serializeFile(row));
    } catch (error) {
      if (moved) {
        // Never lose the user's original file: put it back in the drop folder.
        try {
          fs.mkdirSync(path.dirname(source), { recursive: true });
          try {
            fs.renameSync(location.absolutePath, source);
          } catch {
            fs.copyFileSync(location.absolutePath, source);
            fs.unlinkSync(location.absolutePath);
          }
        } catch (restoreError) {
          console.error(`Could not restore ${source}:`, restoreError.message);
        }
      }
      failed.push({ name: displayName, error: error.message });
    }
  }

  for (const folderId of touchedFolders) {
    q.run('UPDATE folders SET updated_at = ? WHERE id = ?', timestamp, folderId);
  }

  pruneEmptyDirectories(config.importDir);

  // Second pass: adopt anything the user dropped straight into the library
  // folders on the drive (Photos, My Files, …). Runs after the drop-folder
  // import so the message can report both kinds of work in one go.
  const library = indexLibraryFiles(ownerId);
  const indexedCount = library.indexed.length;
  const folderLabel = config.importDir;
  const libraryLabel = path.join(config.storageRoot, ROOT_FOLDER_LABEL);
  const hasWork = imported.length + indexedCount > 0;
  const message = hasWork ? 'DB is updated.' : 'No files to save changes.';

  return {
    imported: imported.length,
    indexed: indexedCount,
    scanned: library.scanned,
    autoFiled: [...imported, ...library.indexed].filter((file) => file.folderId).length,
    failed: [...failed, ...library.failed],
    skipped,
    files: imported,
    indexedFiles: library.indexed.slice(0, 25),
    folder: folderLabel,
    library: libraryLabel,
    message,
  };
}
