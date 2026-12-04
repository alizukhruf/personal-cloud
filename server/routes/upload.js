import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import { config, MAX_FILES_PER_UPLOAD } from '../config.js';
import { nowIso, q } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { logActivity } from '../lib/activity.js';
import { kindFor, mimeFor, sanitizeFilename, serializeFile, uniqueName } from '../lib/media.js';
import { newStorageLocation, isLockerFolder } from '../lib/storage.js';
import { encryptToVault, requireLockerToken, warmLockerVault } from '../lib/locker.js';
import { activeFolder } from '../lib/trash.js';
import { ensureAutoFolders } from '../lib/autoFolders.js';
import { badRequest, HttpError, insufficientStorage, tooLarge } from '../lib/errors.js';

const router = Router();

// Multer resolves a `limits` function once per request, which keeps the admin
// "Max upload size" setting live: a value saved from Settings (or replayed from
// cloud.db at startup) applies to the very next upload, with no restart.
const uploader = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, config.tempDir),
    filename: (req, file, cb) => cb(null, `${Date.now()}-${crypto.randomUUID()}.part`),
  }),
  limits: () => ({
    fileSize: config.maxUploadBytes,
    files: MAX_FILES_PER_UPLOAD,
  }),
});

function cleanupTemp(files = []) {
  for (const file of files) {
    if (!file?.path) continue;
    try {
      fs.unlinkSync(file.path);
    } catch {
      /* already moved or removed */
    }
  }
}

function decodeOriginalName(name) {
  if (!name) return 'untitled';
  // When every code unit is a single byte the header was decoded as latin1 and
  // has to be re-read as UTF-8; the check is intentionally byte-oriented.
  // eslint-disable-next-line no-control-regex
  if (/[^\u0000-\u00ff]/.test(name)) return name;
  const decoded = Buffer.from(name, 'latin1').toString('utf8');
  return decoded.includes('\uFFFD') ? name : decoded;
}

function availableBytes() {
  try {
    const stats = fs.statfsSync(config.storageRoot);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}

function mapMulterError(error) {
  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      return tooLarge(`A file exceeds the ${config.maxUploadMb} MB upload limit.`);
    }
    if (error.code === 'LIMIT_FILE_COUNT' || error.code === 'LIMIT_UNEXPECTED_FILE') {
      return badRequest(`You can upload up to ${MAX_FILES_PER_UPLOAD} files at a time.`);
    }
    return badRequest(error.message || 'Upload failed.');
  }
  return error;
}

router.post('/', requireAuth, (req, res, next) => {
  uploader.array('files', MAX_FILES_PER_UPLOAD)(req, res, async (uploadError) => {
    if (uploadError) {
      cleanupTemp(req.files);
      return next(mapMulterError(uploadError));
    }

    try {
      const files = req.files || [];
      if (!files.length) throw badRequest('Choose at least one file to upload.', 'no_files');

      const rawFolderId = req.body?.folder_id;
      const folderId =
        rawFolderId && rawFolderId !== 'null' && rawFolderId !== 'undefined' ? String(rawFolderId) : null;
      const folder = folderId ? activeFolder(folderId, req.user.id) : null;
      if (folderId && !folder) throw badRequest('The destination folder no longer exists.', 'folder_missing');

      const uploadingToLocker = Boolean(folder && isLockerFolder(folder.id));
      if (uploadingToLocker) requireLockerToken(req.body?.locker_token, req.user.id);

      // Uploads sent to the cloud root are filed by kind. Uploads made inside
      // an explicitly selected folder always stay in that folder.
      const autoFolders = folder ? null : ensureAutoFolders(req.user.id);

      if (!fs.existsSync(config.storageRoot)) {
        throw new HttpError(
          503,
          'The storage drive is unavailable. Check that the drive is connected.',
          'storage_unavailable',
        );
      }

      const free = availableBytes();
      const totalIncoming = files.reduce((sum, file) => sum + Number(file.size || 0), 0);
      if (free !== null && totalIncoming + 64 * 1024 * 1024 > free) {
        throw insufficientStorage('There is not enough free disk space on the storage drive.');
      }

      const created = [];
      const touchedFolders = new Set();
      const timestamp = nowIso();

      for (const file of files) {
        const displayName = sanitizeFilename(decodeOriginalName(file.originalname));
        const mimeType = mimeFor(displayName, file.mimetype);
        const kind = kindFor(displayName, mimeType);
        const destination = folder || autoFolders?.[kind] || null;
        const unique = uniqueName(req.user.id, destination?.id ?? null, displayName);
        const location = newStorageLocation(unique, destination?.id ?? null);
        let moved = false;

        try {
          if (location.encrypted) {
            await encryptToVault(file.path, location.absolutePath, {
              name: unique,
              mime: mimeType,
              kind,
              size: Number(file.size || 0),
              addedAt: timestamp,
            });
            try {
              fs.unlinkSync(file.path);
            } catch {
              /* temp file already consumed */
            }
          } else {
            try {
              fs.renameSync(file.path, location.absolutePath);
            } catch (error) {
              if (error.code === 'EXDEV') {
                fs.copyFileSync(file.path, location.absolutePath);
                fs.unlinkSync(file.path);
              } else {
                throw error;
              }
            }
          }
          moved = true;

          const id = crypto.randomUUID();
          q.run(
            `INSERT INTO files
               (id, owner_id, name, stored_name, rel_path, mime_type, ext, size, kind, folder_id,
                starred, locked, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
            id,
            req.user.id,
            unique,
            location.storedName,
            location.relPath,
            mimeType,
            path.extname(unique).slice(1).toLowerCase() || null,
            Number(file.size || 0),
            kind,
            destination?.id ?? null,
            location.encrypted ? 1 : 0,
            timestamp,
            timestamp,
          );

          if (destination) touchedFolders.add(destination.id);

          logActivity({
            userId: req.user.id,
            action: 'upload',
            itemType: 'file',
            itemId: id,
            itemName: unique,
            detail: JSON.stringify({
              size: Number(file.size || 0),
              kind,
              folderId: destination?.id ?? null,
              autoFiled: Boolean(!folder && destination),
            }),
          });

          const row = q.get(
            `SELECT f.*, p.name AS folder_name FROM files f
               LEFT JOIN folders p ON p.id = f.folder_id WHERE f.id = ?`,
            id,
          );
          created.push(serializeFile(row));
        } catch (error) {
          if (moved) {
            try {
              fs.unlinkSync(location.absolutePath);
            } catch {
              /* ignore */
            }
          }
          throw error;
        }
      }

      for (const touchedId of touchedFolders) {
        q.run('UPDATE folders SET updated_at = ? WHERE id = ?', timestamp, touchedId);
      }

      if (uploadingToLocker) {
        try {
          warmLockerVault(req.user.id);
        } catch (error) {
          console.error('Could not refresh the locker vault marker:', error.message);
        }
      }

      const autoFiled = created.filter((item) => !folder && item.folderId).length;

      res.status(201).json({
        files: created,
        folderId: folder?.id ?? null,
        autoFiled,
        message:
          created.length === 1
            ? `"${created[0].name}" uploaded successfully${autoFiled ? ' and filed automatically' : ''}.`
            : `${created.length} files uploaded successfully${autoFiled ? ` · ${autoFiled} filed automatically` : ''}.`,
      });
    } catch (error) {
      cleanupTemp(req.files);
      next(error);
    }
  });
});

export default router;
