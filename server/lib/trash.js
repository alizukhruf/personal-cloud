import fs from 'node:fs';
import path from 'node:path';
import { q, nowIso, transaction } from '../db.js';
import { descendantFolderIds, discardStoredFile, folderSize, resolveStoragePath, uniqueName } from './media.js';
import {
  folderAbsoluteDir,
  pruneEmptyDirectories,
  removeEmptyTree,
  syncFileStorage,
  syncFolderStorage,
} from './storage.js';
import { badRequest, notFound } from './errors.js';

export function findFile(id, ownerId) {
  return q.get('SELECT * FROM files WHERE id = ? AND owner_id = ?', id, ownerId);
}

export function findFolder(id, ownerId) {
  return q.get('SELECT * FROM folders WHERE id = ? AND owner_id = ?', id, ownerId);
}

export function activeFolder(id, ownerId) {
  if (!id) return null;
  const folder = q.get('SELECT * FROM folders WHERE id = ? AND owner_id = ? AND trashed_at IS NULL', id, ownerId);
  return folder || null;
}

export function trashFile(fileId, ownerId) {
  const file = findFile(fileId, ownerId);
  if (!file) throw notFound('File not found');
  if (file.trashed_at) return file;
  const ts = nowIso();
  q.run(
    `UPDATE files SET trashed_at = ?, trashed_with = NULL, original_folder_id = folder_id, updated_at = ?
      WHERE id = ?`,
    ts,
    ts,
    fileId,
  );
  return { ...file, trashed_at: ts, original_folder_id: file.folder_id };
}

export function trashFolder(folderId, ownerId) {
  const folder = findFolder(folderId, ownerId);
  if (!folder) throw notFound('Folder not found');
  if (folder.trashed_at) return folder;

  const ids = descendantFolderIds(folderId);
  const placeholders = ids.map(() => '?').join(',');
  const ts = nowIso();

  transaction(() => {
    q.run(
      `UPDATE files SET trashed_at = ?, trashed_with = ?, original_folder_id = folder_id, updated_at = ?
        WHERE folder_id IN (${placeholders}) AND trashed_at IS NULL`,
      ts,
      folderId,
      ts,
      ...ids,
    );
    // `trashed_with` marks rows that were trashed together with a folder so that
    // restore/empty can act on the whole subtree. The folder the user actually
    // deleted is the root of that subtree and must stay NULL, otherwise it is
    // indistinguishable from its own children and vanishes from the Trash list.
    q.run(
      `UPDATE folders SET trashed_at = ?,
              trashed_with = CASE WHEN id = ? THEN NULL ELSE ? END,
              updated_at = ?,
              original_parent_id = CASE WHEN id = ? THEN parent_id ELSE original_parent_id END
        WHERE id IN (${placeholders}) AND trashed_at IS NULL`,
      ts,
      folderId,
      folderId,
      ts,
      folderId,
      ...ids,
    );
  });

  return folder;
}

export function restoreFile(fileId, ownerId) {
  const file = findFile(fileId, ownerId);
  if (!file) throw notFound('File not found');
  if (!file.trashed_at) throw badRequest('This file is not in the trash');

  const parent = activeFolder(file.original_folder_id, ownerId);
  const finalName = uniqueName(ownerId, parent?.id ?? null, file.name, { excludeFileId: file.id });

  q.run(
    `UPDATE files SET name = ?, folder_id = ?, trashed_at = NULL, trashed_with = NULL,
            original_folder_id = NULL, updated_at = ?
      WHERE id = ?`,
    finalName,
    parent?.id ?? null,
    nowIso(),
    file.id,
  );

  try {
    syncFileStorage(file.id);
  } catch (error) {
    console.error('Could not restore stored file location:', error.message);
  }

  return {
    name: finalName,
    folderId: parent?.id ?? null,
    renamed: finalName !== file.name,
    locationLost: Boolean(file.original_folder_id && !parent),
  };
}

export function restoreFolder(folderId, ownerId) {
  const folder = findFolder(folderId, ownerId);
  if (!folder) throw notFound('Folder not found');
  if (!folder.trashed_at) throw badRequest('This folder is not in the trash');

  const parent = activeFolder(folder.original_parent_id, ownerId);
  const finalName = uniqueName(ownerId, parent?.id ?? null, folder.name, { excludeFolderId: folder.id });
  let previousDir = null;
  try {
    previousDir = folderAbsoluteDir(folder.id);
  } catch {
    previousDir = null;
  }

  transaction(() => {
    q.run(
      `UPDATE folders SET name = ?, parent_id = ?, trashed_at = NULL, trashed_with = NULL,
              original_parent_id = NULL, updated_at = ?
        WHERE id = ?`,
      finalName,
      parent?.id ?? null,
      nowIso(),
      folder.id,
    );
    q.run(
      `UPDATE folders SET trashed_at = NULL, trashed_with = NULL, original_parent_id = NULL WHERE trashed_with = ?`,
      folder.id,
    );
    q.run(
      `UPDATE files SET trashed_at = NULL, trashed_with = NULL, original_folder_id = NULL WHERE trashed_with = ?`,
      folder.id,
    );
  });

  try {
    syncFolderStorage(folder.id);
  } catch (error) {
    console.error('Could not restore stored folder location:', error.message);
  }
  if (previousDir) removeEmptyTree(previousDir);

  return {
    name: finalName,
    parentId: parent?.id ?? null,
    renamed: finalName !== folder.name,
    locationLost: Boolean(folder.original_parent_id && !parent),
  };
}

export function deleteFilePermanently(fileId, ownerId) {
  const file = findFile(fileId, ownerId);
  if (!file) throw notFound('File not found');
  if (!file.trashed_at) throw badRequest('Move the file to the trash before deleting it permanently');

  let parentDir = null;
  try {
    parentDir = path.dirname(resolveStoragePath(file.rel_path));
  } catch {
    parentDir = null;
  }

  discardStoredFile(file.rel_path);
  q.run('DELETE FROM files WHERE id = ?', file.id);
  if (parentDir) pruneEmptyDirectories(parentDir);
  return file;
}

export function deleteFolderPermanently(folderId, ownerId) {
  const folder = findFolder(folderId, ownerId);
  if (!folder) throw notFound('Folder not found');
  if (!folder.trashed_at) throw badRequest('Move the folder to the trash before deleting it permanently');

  const ids = descendantFolderIds(folderId);
  const placeholders = ids.map(() => '?').join(',');
  const files = q.all(`SELECT * FROM files WHERE folder_id IN (${placeholders})`, ...ids);
  let folderDir = null;
  try {
    folderDir = folderAbsoluteDir(folderId);
  } catch {
    folderDir = null;
  }

  transaction(() => {
    for (const file of files) discardStoredFile(file.rel_path);
    q.run(`DELETE FROM files WHERE folder_id IN (${placeholders})`, ...ids);
    q.run(`DELETE FROM folders WHERE id = ?`, folderId);
  });

  if (folderDir) {
    try {
      fs.rmSync(folderDir, { recursive: true, force: true });
    } catch (error) {
      console.error('Could not remove stored folder:', error.message);
    }
    pruneEmptyDirectories(path.dirname(folderDir));
  }

  return { name: folder.name, files: files.length };
}

export function emptyTrash(ownerId) {
  const trashedRoots = q.all(
    `SELECT * FROM folders WHERE owner_id = ? AND trashed_at IS NOT NULL AND trashed_with IS NULL`,
    ownerId,
  );
  const files = q.all(
    `SELECT DISTINCT f.* FROM files f
       LEFT JOIN folders p ON p.id = f.folder_id
      WHERE f.owner_id = ? AND (f.trashed_at IS NOT NULL OR p.trashed_at IS NOT NULL)`,
    ownerId,
  );

  const folderDirs = [];
  for (const folder of trashedRoots) {
    try {
      folderDirs.push(folderAbsoluteDir(folder.id));
    } catch {
      /* ignore invalid paths */
    }
  }

  transaction(() => {
    for (const file of files) discardStoredFile(file.rel_path);
    q.run(`DELETE FROM files WHERE owner_id = ? AND trashed_at IS NOT NULL`, ownerId);
    for (const folder of trashedRoots) {
      const ids = descendantFolderIds(folder.id);
      const placeholders = ids.map(() => '?').join(',');
      q.run(`DELETE FROM files WHERE folder_id IN (${placeholders})`, ...ids);
      q.run(`DELETE FROM folders WHERE id = ?`, folder.id);
    }
  });

  for (const folderDir of folderDirs) {
    try {
      fs.rmSync(folderDir, { recursive: true, force: true });
    } catch (error) {
      console.error('Could not remove stored folder:', error.message);
    }
    pruneEmptyDirectories(path.dirname(folderDir));
  }

  return { files: files.length, folders: trashedRoots.length };
}

export function listTrash(ownerId) {
  const files = q
    .all(
      `SELECT f.*, p.name AS folder_name,
            (p.trashed_at IS NOT NULL) AS parent_trashed
       FROM files f
       LEFT JOIN folders p ON p.id = f.folder_id
      WHERE f.owner_id = ? AND f.trashed_at IS NOT NULL AND f.trashed_with IS NULL
      ORDER BY f.trashed_at DESC`,
      ownerId,
    )
    .filter((row) => !row.parent_trashed);

  const folders = q
    .all(
      `SELECT f.*, p.name AS parent_name,
            (p.trashed_at IS NOT NULL) AS parent_trashed
       FROM folders f
       LEFT JOIN folders p ON p.id = f.parent_id
      WHERE f.owner_id = ? AND f.trashed_at IS NOT NULL AND f.trashed_with IS NULL
      ORDER BY f.trashed_at DESC`,
      ownerId,
    )
    .filter((row) => !row.parent_trashed);

  const folderEntries = folders.map((folder) => {
    const size = folderSize(folder.id);
    return {
      ...folder,
      original_parent_name: folder.parent_name || null,
      total_size: size.size,
      item_count: size.count,
    };
  });

  return { files, folders: folderEntries };
}

export function trashSummary(ownerId) {
  // Counts must match what listTrash() returns, otherwise the sidebar badge and
  // the page disagree. Items inside a trashed folder are represented by their
  // folder row, and rows whose parent folder is trashed are not listed.
  const files = q.get(
    `SELECT COUNT(*) AS c FROM files f
       LEFT JOIN folders p ON p.id = f.folder_id
      WHERE f.owner_id = ? AND f.trashed_at IS NOT NULL AND f.trashed_with IS NULL
        AND p.trashed_at IS NULL`,
    ownerId,
  );
  const folders = q.get(
    `SELECT COUNT(*) AS c FROM folders f
       LEFT JOIN folders p ON p.id = f.parent_id
      WHERE f.owner_id = ? AND f.trashed_at IS NOT NULL AND f.trashed_with IS NULL
        AND p.trashed_at IS NULL`,
    ownerId,
  );
  return { folders: Number(folders.c), files: Number(files.c) };
}
