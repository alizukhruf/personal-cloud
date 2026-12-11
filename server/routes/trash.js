import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import {
  deleteFilePermanently,
  deleteFolderPermanently,
  emptyTrash,
  listTrash,
  restoreFile,
  restoreFolder,
  trashSummary,
} from '../lib/trash.js';
import { serializeFile } from '../lib/media.js';
import { logActivity } from '../lib/activity.js';
import { badRequest } from '../lib/errors.js';

const router = Router();
router.use(requireAuth);

router.get('/', (req, res, next) => {
  try {
    const { files, folders } = listTrash(req.user.id);
    const summary = trashSummary(req.user.id);
    res.json({
      files: files.map((row) => ({
        ...serializeFile(row),
        // The preview/download routes refuse trashed files, so the listing must
        // not advertise a thumbnail that can only resolve to a 404 and paint a
        // broken-image icon in the Trash list.
        preview: null,
        canPreview: false,
        originalLocation: row.folder_name || 'My Files',
        deletedAt: row.trashed_at,
      })),
      folders: folders.map((row) => ({
        id: row.id,
        type: 'folder',
        name: row.name,
        originalLocation: row.original_parent_name || 'My Files',
        deletedAt: row.trashed_at,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        size: row.total_size,
        itemCount: row.item_count,
      })),
      summary,
    });
  } catch (error) {
    next(error);
  }
});

router.post('/restore/:type/:id', (req, res, next) => {
  try {
    const { type, id } = req.params;
    if (type === 'file') {
      const result = restoreFile(id, req.user.id);
      logActivity({
        userId: req.user.id,
        action: 'restore',
        itemType: 'file',
        itemId: id,
        itemName: result.name,
      });
      let message = `"${result.name}" restored.`;
      if (result.renamed) message = `Restored as "${result.name}" to avoid overwriting an existing file.`;
      if (result.locationLost) message += ' Its original folder no longer exists, so it was restored to My Files.';
      return res.json({ message, ...result });
    }

    if (type === 'folder') {
      const result = restoreFolder(id, req.user.id);
      logActivity({
        userId: req.user.id,
        action: 'restore',
        itemType: 'folder',
        itemId: id,
        itemName: result.name,
      });
      let message = `Folder "${result.name}" restored with its contents.`;
      if (result.renamed) message = `Restored as "${result.name}" to avoid overwriting an existing folder.`;
      if (result.locationLost) message += ' Its original location no longer exists, so it was restored to My Files.';
      return res.json({ message, ...result });
    }

    throw badRequest('Unknown item type.', 'invalid_type');
  } catch (error) {
    next(error);
  }
});

router.delete('/:type/:id', (req, res, next) => {
  try {
    const { type, id } = req.params;
    if (type === 'file') {
      const file = deleteFilePermanently(id, req.user.id);
      logActivity({
        userId: req.user.id,
        action: 'delete_permanent',
        itemType: 'file',
        itemId: id,
        itemName: file.name,
      });
      return res.json({ message: `"${file.name}" was permanently deleted.` });
    }

    if (type === 'folder') {
      const result = deleteFolderPermanently(id, req.user.id);
      logActivity({
        userId: req.user.id,
        action: 'delete_permanent',
        itemType: 'folder',
        itemId: id,
        itemName: result.name,
      });
      return res.json({
        message: `"${result.name}" and its ${result.files} file${result.files === 1 ? '' : 's'} were permanently deleted.`,
      });
    }

    throw badRequest('Unknown item type.', 'invalid_type');
  } catch (error) {
    next(error);
  }
});

router.post('/empty', (req, res, next) => {
  try {
    const result = emptyTrash(req.user.id);
    logActivity({
      userId: req.user.id,
      action: 'empty_trash',
      itemType: 'trash',
      detail: JSON.stringify(result),
    });
    res.json({
      message: `Trash emptied. ${result.files} file${result.files === 1 ? '' : 's'} permanently deleted.`,
      ...result,
    });
  } catch (error) {
    next(error);
  }
});

export default router;
