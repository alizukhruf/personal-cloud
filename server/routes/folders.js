import crypto from 'node:crypto';
import { Router } from 'express';
import { nowIso, q } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { logActivity } from '../lib/activity.js';
import { descendantFolderIds, sanitizeFilename, serializeFolder, uniqueName } from '../lib/media.js';
import { activeFolder, findFolder, trashFolder } from '../lib/trash.js';
import { ensureFolderDirectory, folderAbsoluteDir, removeEmptyTree, syncFolderStorage } from '../lib/storage.js';
import { badRequest, notFound } from '../lib/errors.js';

const router = Router();
router.use(requireAuth);

const MAX_BULK = 500;

function folderOrThrow(id, ownerId) {
  const folder = findFolder(id, ownerId);
  if (!folder || folder.system_key === 'locker') throw notFound('Folder not found.');
  return folder;
}

router.get('/tree', (req, res, next) => {
  try {
    const rows = q.all(
      `SELECT id, name, parent_id, starred, created_at, updated_at
         FROM folders
        WHERE owner_id = ? AND trashed_at IS NULL
          AND COALESCE(system_key, '') <> 'locker'
        ORDER BY name COLLATE NOCASE ASC`,
      req.user.id,
    );

    const byId = new Map(rows.map((row) => [row.id, row]));
    const pathOf = (row, guard = 0) => {
      if (!row || guard > 64) return '';
      const parent = row.parent_id ? byId.get(row.parent_id) : null;
      return parent ? `${pathOf(parent, guard + 1)} / ${row.name}` : row.name;
    };

    res.json({
      folders: rows.map((row) => ({
        id: row.id,
        name: row.name,
        parentId: row.parent_id || null,
        starred: Boolean(row.starred),
        path: pathOf(row),
      })),
    });
  } catch (error) {
    next(error);
  }
});

router.post('/', (req, res, next) => {
  try {
    const parentId = req.body?.parent_id ? String(req.body.parent_id) : null;
    const parent = parentId ? activeFolder(parentId, req.user.id) : null;
    if (parentId && !parent) throw badRequest('The destination folder no longer exists.', 'folder_missing');
    if (parent?.system_key === 'locker') throw badRequest('The Locker cannot contain folders.', 'locker_folder');

    const requested = String(req.body?.name || '').trim();
    if (!requested) throw badRequest('Enter a folder name.', 'invalid_folder_name');
    if (requested.length > 120) throw badRequest('Folder names can be up to 120 characters.', 'invalid_folder_name');

    const name = uniqueName(req.user.id, parent?.id ?? null, sanitizeFilename(requested));
    const id = crypto.randomUUID();
    const timestamp = nowIso();

    q.run(
      `INSERT INTO folders (id, owner_id, name, parent_id, starred, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, ?, ?)`,
      id,
      req.user.id,
      name,
      parent?.id ?? null,
      timestamp,
      timestamp,
    );

    try {
      ensureFolderDirectory(id);
    } catch (error) {
      console.error('Could not create folder on the storage drive:', error.message);
    }

    logActivity({
      userId: req.user.id,
      action: 'folder_create',
      itemType: 'folder',
      itemId: id,
      itemName: name,
      detail: JSON.stringify({ parentId: parent?.id ?? null }),
    });

    const row = q.get('SELECT * FROM folders WHERE id = ?', id);
    res.status(201).json({
      folder: serializeFolder({ ...row, item_count: 0, total_size: 0 }),
      message: `Folder "${name}" created.`,
    });
  } catch (error) {
    next(error);
  }
});

router.patch('/:id', (req, res, next) => {
  try {
    const folder = folderOrThrow(req.params.id, req.user.id);
    if (folder.trashed_at) throw badRequest('Restore this folder before editing it.', 'folder_trashed');

    const body = req.body || {};
    const changes = [];
    const params = [];
    const notes = [];

    if (body.name !== undefined) {
      const requested = String(body.name).trim();
      if (!requested) throw badRequest('Folder name cannot be empty.', 'invalid_folder_name');
      if (requested.length > 120) throw badRequest('Folder names can be up to 120 characters.', 'invalid_folder_name');
      const finalName = uniqueName(req.user.id, folder.parent_id, sanitizeFilename(requested), {
        excludeFolderId: folder.id,
      });
      changes.push('name = ?');
      params.push(finalName);
      if (finalName !== folder.name) notes.push('renamed');
    }

    if (body.starred !== undefined) {
      const starred = body.starred ? 1 : 0;
      changes.push('starred = ?');
      params.push(starred);
      if (starred !== Number(folder.starred)) notes.push(starred ? 'starred' : 'unstarred');
    }

    if (body.parent_id !== undefined) {
      const targetId = body.parent_id ? String(body.parent_id) : null;
      if (targetId) {
        if (targetId === folder.id) throw badRequest('A folder cannot be moved inside itself.', 'invalid_move');
        const descendants = descendantFolderIds(folder.id);
        if (descendants.includes(targetId)) {
          throw badRequest('A folder cannot be moved inside one of its own subfolders.', 'invalid_move');
        }
      }
      const target = targetId ? activeFolder(targetId, req.user.id) : null;
      if (targetId && !target) throw badRequest('The destination folder no longer exists.', 'folder_missing');
      if (target?.system_key === 'locker')
        throw badRequest('Files and folders cannot be moved into the Locker this way.', 'locker_folder');
      if ((folder.parent_id || null) !== (target?.id ?? null)) {
        changes.push('parent_id = ?');
        params.push(target?.id ?? null);
        notes.push('moved');
      }
    }

    if (!changes.length) {
      const row = q.get('SELECT * FROM folders WHERE id = ?', folder.id);
      return res.json({ folder: serializeFolder(row), message: 'No changes.' });
    }

    let previousDir = null;
    try {
      previousDir = folderAbsoluteDir(folder.id);
    } catch {
      previousDir = null;
    }

    changes.push('updated_at = ?');
    params.push(nowIso(), folder.id);
    q.run(`UPDATE folders SET ${changes.join(', ')} WHERE id = ?`, ...params);

    // A rename or move changes the directory path, so mirror it on disk.
    try {
      syncFolderStorage(folder.id);
    } catch (error) {
      console.error('Could not move stored folder:', error.message);
    }
    if (previousDir) removeEmptyTree(previousDir);

    const fresh = q.get('SELECT * FROM folders WHERE id = ?', folder.id);
    for (const note of notes) {
      logActivity({
        userId: req.user.id,
        action: note,
        itemType: 'folder',
        itemId: folder.id,
        itemName: fresh.name,
      });
    }

    const messages = {
      renamed: `Folder renamed to "${fresh.name}".`,
      moved: 'Folder moved.',
      starred: 'Folder added to Starred.',
      unstarred: 'Folder removed from Starred.',
    };
    res.json({
      folder: serializeFolder(fresh),
      message:
        notes
          .map((note) => messages[note])
          .filter(Boolean)
          .join(' ') || 'Folder updated.',
    });
  } catch (error) {
    next(error);
  }
});

router.delete('/:id', (req, res, next) => {
  try {
    const folder = folderOrThrow(req.params.id, req.user.id);
    if (folder.trashed_at) throw badRequest('This folder is already in the Trash.', 'already_trashed');
    trashFolder(folder.id, req.user.id);
    logActivity({
      userId: req.user.id,
      action: 'trash',
      itemType: 'folder',
      itemId: folder.id,
      itemName: folder.name,
    });
    res.json({ message: `"${folder.name}" moved to Trash.`, trashedAt: nowIso() });
  } catch (error) {
    next(error);
  }
});

router.post('/bulk', (req, res, next) => {
  try {
    const { action, ids } = req.body || {};
    if (!Array.isArray(ids) || !ids.length) throw badRequest('Select at least one folder.', 'no_items');
    if (ids.length > MAX_BULK) throw badRequest(`You can update up to ${MAX_BULK} folders at once.`, 'too_many_items');
    if (!['trash', 'star', 'unstar'].includes(action)) throw badRequest('Unsupported bulk action.', 'invalid_action');

    let updated = 0;
    for (const id of [...new Set(ids.map(String))]) {
      const folder = findFolder(id, req.user.id);
      if (!folder || folder.trashed_at || folder.system_key === 'locker') continue;
      if (action === 'trash') {
        trashFolder(folder.id, req.user.id);
      } else {
        q.run('UPDATE folders SET starred = ? WHERE id = ?', action === 'star' ? 1 : 0, folder.id);
      }
      updated += 1;
    }

    if (action === 'trash') {
      logActivity({
        userId: req.user.id,
        action: 'trash',
        itemType: 'folder',
        detail: JSON.stringify({ count: updated, bulk: true }),
      });
    }

    const message =
      action === 'trash'
        ? `${updated} folder${updated === 1 ? '' : 's'} moved to Trash.`
        : action === 'star'
          ? `${updated} folder${updated === 1 ? '' : 's'} added to Starred.`
          : `${updated} folder${updated === 1 ? '' : 's'} removed from Starred.`;

    res.json({ updated, message });
  } catch (error) {
    next(error);
  }
});

export default router;
