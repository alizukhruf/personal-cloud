import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Router } from 'express';
import archiver from 'archiver';
import { nowIso, q } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { logActivity } from '../lib/activity.js';
import {
  contentDisposition,
  extensionOf,
  resolveStoragePath,
  serializeFile,
  splitFilename,
  uniqueName,
} from '../lib/media.js';
import { newStorageLocation, syncFileStorage } from '../lib/storage.js';
import { decryptLockerToCache, verifyLockerToken } from '../lib/locker.js';
import { activeFolder, deleteFilePermanently, findFile, restoreFile, trashFile } from '../lib/trash.js';
import { HttpError, badRequest, notFound } from '../lib/errors.js';

const router = Router();
router.use(requireAuth);

const MAX_BULK = 500;

function ownedFile(id, ownerId) {
  const file = findFile(id, ownerId);
  if (!file) throw notFound('File not found.');
  return file;
}

function visibleFile(id, ownerId) {
  const file = ownedFile(id, ownerId);
  if (file.locked) throw notFound('File not found.');
  return file;
}

function withFolder(row) {
  return q.get(
    `SELECT f.*, p.name AS folder_name FROM files f
       LEFT JOIN folders p ON p.id = f.folder_id WHERE f.id = ?`,
    row.id,
  );
}

router.get('/:id', (req, res) => {
  const file = visibleFile(req.params.id, req.user.id);
  res.json({ file: serializeFile(withFolder(file)) });
});

router.patch('/:id', (req, res, next) => {
  try {
    const file = visibleFile(req.params.id, req.user.id);
    if (file.trashed_at) throw badRequest('Restore this file from the trash before editing it.', 'file_trashed');

    const body = req.body || {};
    const changes = [];
    const params = [];
    const notes = [];

    if (body.name !== undefined) {
      const requested = String(body.name).trim();
      if (!requested) throw badRequest('File name cannot be empty.', 'invalid_name');
      const finalName = uniqueName(req.user.id, file.folder_id, requested, { excludeFileId: file.id });
      changes.push('name = ?', 'ext = ?');
      params.push(finalName, path.extname(finalName).slice(1).toLowerCase() || null);
      if (finalName !== file.name) notes.push('renamed');
    }

    if (body.starred !== undefined) {
      const starred = body.starred ? 1 : 0;
      changes.push('starred = ?');
      params.push(starred);
      if (starred !== Number(file.starred)) notes.push(starred ? 'starred' : 'unstarred');
    }

    if (body.folder_id !== undefined) {
      const targetId = body.folder_id ? String(body.folder_id) : null;
      const target = targetId ? activeFolder(targetId, req.user.id) : null;
      if (targetId && !target) throw badRequest('The destination folder no longer exists.', 'folder_missing');
      if (target?.system_key === 'locker')
        throw badRequest('Use the Locker action to move files into the Locker.', 'locker_folder');
      if ((file.folder_id || null) !== (target?.id ?? null)) {
        changes.push('folder_id = ?');
        params.push(target?.id ?? null);
        notes.push('moved');
      }
    }

    if (!changes.length && !notes.length) {
      return res.json({ file: serializeFile(withFolder(file)), message: 'No changes.' });
    }

    changes.push('updated_at = ?');
    params.push(nowIso(), file.id);
    q.run(`UPDATE files SET ${changes.join(', ')} WHERE id = ?`, ...params);

    // Keep the file on the storage drive in the same folder and under the
    // same name the UI now shows.
    try {
      syncFileStorage(file.id);
    } catch (error) {
      console.error('Could not move stored file:', error.message);
    }

    const fresh = ownedFile(file.id, req.user.id);
    for (const note of notes) {
      logActivity({
        userId: req.user.id,
        action: note,
        itemType: 'file',
        itemId: file.id,
        itemName: fresh.name,
      });
    }

    const messages = {
      renamed: `Renamed to "${fresh.name}".`,
      moved: 'File moved.',
      starred: 'Added to Starred.',
      unstarred: 'Removed from Starred.',
    };
    const message =
      notes
        .map((note) => messages[note])
        .filter(Boolean)
        .join(' ') || 'File updated.';
    res.json({ file: serializeFile(withFolder(fresh)), message });
  } catch (error) {
    next(error);
  }
});

router.delete('/:id', (req, res, next) => {
  try {
    const file = visibleFile(req.params.id, req.user.id);
    if (file.trashed_at) throw badRequest('This file is already in the trash.', 'already_trashed');
    trashFile(file.id, req.user.id);
    logActivity({
      userId: req.user.id,
      action: 'trash',
      itemType: 'file',
      itemId: file.id,
      itemName: file.name,
    });
    res.json({ message: `"${file.name}" moved to Trash.`, trashedAt: nowIso() });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/restore', (req, res, next) => {
  try {
    const file = visibleFile(req.params.id, req.user.id);
    const result = restoreFile(file.id, req.user.id);
    logActivity({
      userId: req.user.id,
      action: 'restore',
      itemType: 'file',
      itemId: file.id,
      itemName: result.name,
    });
    let message = `"${result.name}" restored.`;
    if (result.renamed) message = `Restored as "${result.name}" to avoid overwriting an existing item.`;
    if (result.locationLost) message += ' Its original folder no longer exists, so it was restored to My Files.';
    res.json({ message, ...result });
  } catch (error) {
    next(error);
  }
});

router.delete('/:id/permanent', (req, res, next) => {
  try {
    const file = visibleFile(req.params.id, req.user.id);
    deleteFilePermanently(file.id, req.user.id);
    logActivity({
      userId: req.user.id,
      action: 'delete_permanent',
      itemType: 'file',
      itemId: file.id,
      itemName: file.name,
    });
    res.json({ message: `"${file.name}" was permanently deleted.` });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/copy', (req, res, next) => {
  try {
    const source = visibleFile(req.params.id, req.user.id);
    if (source.trashed_at) throw badRequest('Restore this file before copying it.', 'file_trashed');

    const { base, ext } = splitFilename(source.name);
    const finalName = uniqueName(req.user.id, source.folder_id, `${base} (copy)${ext}`);
    const location = newStorageLocation(finalName, source.folder_id);
    let copied = false;

    try {
      fs.copyFileSync(resolveStoragePath(source.rel_path), location.absolutePath);
      copied = true;

      const id = crypto.randomUUID();
      const timestamp = nowIso();
      q.run(
        `INSERT INTO files
           (id, owner_id, name, stored_name, rel_path, mime_type, ext, size, kind, folder_id,
            starred, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        id,
        req.user.id,
        finalName,
        location.storedName,
        location.relPath,
        source.mime_type,
        path.extname(finalName).slice(1).toLowerCase() || null,
        source.size,
        source.kind,
        source.folder_id,
        timestamp,
        timestamp,
      );

      logActivity({
        userId: req.user.id,
        action: 'copy',
        itemType: 'file',
        itemId: id,
        itemName: finalName,
      });

      const row = q.get(
        `SELECT f.*, p.name AS folder_name FROM files f
           LEFT JOIN folders p ON p.id = f.folder_id WHERE f.id = ?`,
        id,
      );
      res.status(201).json({ file: serializeFile(row), message: `Copied as "${finalName}".` });
    } catch (error) {
      if (copied) {
        try {
          fs.unlinkSync(location.absolutePath);
        } catch {
          /* ignore */
        }
      }
      throw error;
    }
  } catch (error) {
    next(error);
  }
});

router.post('/bulk', (req, res, next) => {
  try {
    const { action, ids } = req.body || {};
    if (!Array.isArray(ids) || !ids.length) throw badRequest('Select at least one file.', 'no_items');
    if (ids.length > MAX_BULK) throw badRequest(`You can update up to ${MAX_BULK} files at once.`, 'too_many_items');
    if (!['trash', 'star', 'unstar'].includes(action)) throw badRequest('Unsupported bulk action.', 'invalid_action');

    let updated = 0;
    const timestamp = nowIso();
    for (const id of [...new Set(ids.map(String))]) {
      const file = findFile(id, req.user.id);
      if (!file || file.trashed_at || file.locked) continue;
      if (action === 'trash') {
        trashFile(file.id, req.user.id);
      } else {
        q.run('UPDATE files SET starred = ? WHERE id = ?', action === 'star' ? 1 : 0, file.id);
      }
      updated += 1;
    }

    if (action === 'trash') {
      logActivity({
        userId: req.user.id,
        action: 'trash',
        itemType: 'file',
        detail: JSON.stringify({ count: updated, bulk: true }),
      });
    }

    const message =
      action === 'trash'
        ? `${updated} file${updated === 1 ? '' : 's'} moved to Trash.`
        : action === 'star'
          ? `${updated} file${updated === 1 ? '' : 's'} added to Starred.`
          : `${updated} file${updated === 1 ? '' : 's'} removed from Starred.`;

    res.json({ updated, message, timestamp });
  } catch (error) {
    next(error);
  }
});

router.post('/bulk-download', (req, res, next) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? [...new Set(req.body.ids.map(String))] : [];
    if (!ids.length) throw badRequest('Select at least one file to download.', 'no_items');
    if (ids.length > MAX_BULK) throw badRequest(`You can download up to ${MAX_BULK} files at once.`, 'too_many_items');

    const files = [];
    for (const id of ids) {
      const file = findFile(id, req.user.id);
      if (file && !file.trashed_at && !file.locked) files.push(file);
    }
    if (!files.length) throw notFound('The selected files are no longer available.', 'files_missing');

    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', contentDisposition(`Personal Cloud - ${stamp}.zip`, true));
    res.setHeader('Cache-Control', 'no-store');

    const archive = archiver('zip', { zlib: { level: 6 } });
    archive.on('warning', (error) => {
      if (error.code !== 'ENOENT') console.error('ZIP warning:', error.message);
    });
    archive.on('error', (error) => {
      console.error('ZIP error:', error.message);
      res.destroy(error);
    });
    archive.pipe(res);

    const usedNames = new Set();
    for (const file of files) {
      const base = path.basename(file.name, path.extname(file.name));
      const ext = path.extname(file.name);
      let name = file.name;
      let counter = 1;
      while (usedNames.has(name.toLowerCase())) {
        name = `${base} (${counter})${ext}`;
        counter += 1;
      }
      usedNames.add(name.toLowerCase());
      try {
        archive.file(resolveStoragePath(file.rel_path), { name });
      } catch {
        /* missing blob: skip */
      }
    }

    logActivity({
      userId: req.user.id,
      action: 'download',
      itemType: 'file',
      itemName: `${files.length} files (ZIP)`,
      detail: JSON.stringify({ count: files.length, zip: true }),
    });

    archive.finalize();
  } catch (error) {
    next(error);
  }
});

async function serveContent(req, res, next, attachment) {
  try {
    const file = ownedFile(req.params.id, req.user.id);
    if (file.trashed_at) throw notFound('This file is in the Trash.');

    let absolute;
    if (file.locked) {
      const lockerToken = req.query.locker || req.get('x-locker-token');
      if (!verifyLockerToken(lockerToken, req.user.id)) {
        throw new HttpError(403, 'Unlock the locker to open this file.', 'locker_locked');
      }
      try {
        absolute = await decryptLockerToCache(file);
      } catch (error) {
        console.error('Could not decrypt locker file:', error.message);
        throw new HttpError(500, 'The locker file could not be opened.', 'locker_decrypt_failed');
      }
    } else {
      try {
        absolute = resolveStoragePath(file.rel_path);
      } catch {
        throw notFound('The stored file path is not valid.', 'invalid_path');
      }
    }

    let stat;
    try {
      stat = fs.statSync(absolute);
    } catch {
      throw new HttpError(410, 'The stored file is missing from the storage drive.', 'storage_missing');
    }
    if (!stat.isFile()) throw notFound('The stored file is missing.', 'storage_missing');

    const ext = extensionOf(file.name);
    let type = file.mime_type || 'application/octet-stream';

    // Videos are played inside the app by the preview modal. Chromium handles
    // H.264/AAC inside QuickTime and Matroska containers, so inline playback
    // uses a MIME type the browser understands instead of the download one.
    const INLINE_VIDEO_MIME = {
      mov: 'video/mp4',
      m4v: 'video/mp4',
      mkv: 'video/x-matroska',
      avi: 'video/x-msvideo',
      ogv: 'video/ogg',
    };

    if (!attachment && INLINE_VIDEO_MIME[ext]) {
      type = INLINE_VIDEO_MIME[ext];
    } else if (['html', 'htm', 'xhtml'].includes(ext)) {
      type = attachment ? 'application/octet-stream' : 'text/plain; charset=utf-8';
    } else if (attachment && ext === 'svg') {
      type = 'application/octet-stream';
    } else if (!attachment && ext === 'svg') {
      type = 'image/svg+xml';
    }

    const textual = /^text\//i.test(type) || /(json|xml|csv|javascript)/i.test(type);
    if (textual && !/charset=/i.test(type)) type = `${type}; charset=utf-8`;

    res.setHeader('Content-Type', type);
    res.setHeader('Content-Disposition', contentDisposition(file.name, attachment));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    if (['svg', 'txt', 'csv', 'json', 'xml', 'md', 'log', 'html', 'htm'].includes(ext)) {
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    }

    const now = Date.now();
    const lastAccess = file.accessed_at ? new Date(file.accessed_at).getTime() : 0;
    if (!Number.isFinite(lastAccess) || now - lastAccess > 10 * 60 * 1000) {
      q.run('UPDATE files SET accessed_at = ? WHERE id = ?', nowIso(), file.id);
    }

    if (attachment) {
      logActivity({
        userId: req.user.id,
        action: 'download',
        itemType: 'file',
        itemId: file.id,
        itemName: file.name,
        detail: JSON.stringify({ size: Number(file.size), kind: file.kind }),
      });
    }

    const rangeHeader = req.headers.range;
    if (rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(String(rangeHeader).trim());
      if (!match || (match[1] === '' && match[2] === '')) {
        res.status(416).setHeader('Content-Range', `bytes */${stat.size}`);
        return res.end();
      }

      let start;
      let end;
      if (match[1] === '') {
        const suffix = Number.parseInt(match[2], 10);
        if (!Number.isFinite(suffix) || suffix <= 0) {
          res.status(416).setHeader('Content-Range', `bytes */${stat.size}`);
          return res.end();
        }
        start = Math.max(0, stat.size - suffix);
        end = stat.size - 1;
      } else {
        start = Number.parseInt(match[1], 10);
        end = match[2] === '' ? stat.size - 1 : Number.parseInt(match[2], 10);
      }

      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stat.size) {
        res.status(416).setHeader('Content-Range', `bytes */${stat.size}`);
        return res.end();
      }
      if (end >= stat.size) end = stat.size - 1;

      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
      res.setHeader('Content-Length', end - start + 1);

      const stream = fs.createReadStream(absolute, { start, end });
      stream.on('error', (error) => {
        console.error('Stream error:', error.message);
        res.destroy(error);
      });
      stream.pipe(res);
      return;
    }

    res.setHeader('Content-Length', stat.size);
    const stream = fs.createReadStream(absolute);
    stream.on('error', (error) => {
      console.error('Stream error:', error.message);
      res.destroy(error);
    });
    stream.pipe(res);
  } catch (error) {
    next(error);
  }
}

router.get('/:id/preview', (req, res, next) => {
  serveContent(req, res, next, false).catch(next);
});
router.get('/:id/download', (req, res, next) => {
  serveContent(req, res, next, true).catch(next);
});

export default router;
