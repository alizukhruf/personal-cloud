import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Router } from 'express';
import { applySessionDays, applyUploadLimit, config, ROOT_FOLDER_LABEL } from '../config.js';
import { isStorageWritable, q, setAppSetting } from '../db.js';
import { getSettings, requireAuth } from '../middleware/auth.js';
import { descendantFolderIds, serializeFile } from '../lib/media.js';
import { serializeActivity } from '../lib/activity.js';
import { ensureAutoFolders, serializeAutoFolders } from '../lib/autoFolders.js';
import { importFolderInfo, indexLibraryFiles, syncImportFolder } from '../lib/importer.js';
import { changeStorageLocation, storageLocationInfo } from '../lib/storageLocation.js';
import { normalizeAppearance } from '../lib/appearance.js';
import { trashSummary } from '../lib/trash.js';
import { badRequest, forbidden } from '../lib/errors.js';

const router = Router();
router.use(requireAuth);

const startedAt = Date.now();

function requireAdmin(req) {
  if (req.user?.role !== 'admin') {
    throw forbidden('Only the cloud administrator can change these settings.', 'admin_only');
  }
}

function libraryRoot() {
  return path.join(config.storageRoot, ROOT_FOLDER_LABEL);
}

function diskUsage() {
  try {
    const stats = fs.statfsSync(config.storageRoot);
    const totalBytes = Number(stats.blocks) * Number(stats.bsize);
    const freeBytes = Number(stats.bavail) * Number(stats.bsize);
    return { totalBytes, freeBytes, usedBytes: Math.max(0, totalBytes - freeBytes) };
  } catch {
    return { totalBytes: null, freeBytes: null, usedBytes: null };
  }
}

const SKIP_DIRECTORIES = new Set([
  '$recycle.bin',
  'system volume information',
  'recovery',
  'config.msi',
  'windows.old',
]);

function directoryRoots() {
  if (process.platform === 'win32') {
    const roots = [];
    for (let code = 65; code <= 90; code += 1) {
      const root = `${String.fromCharCode(code)}:\\`;
      try {
        if (fs.existsSync(root)) roots.push({ name: root, path: root });
      } catch {
        /* drive is unavailable */
      }
    }
    return roots;
  }
  return [{ name: '/', path: '/' }];
}

function cleanDirectoryPath(value) {
  return String(value || '')
    .trim()
    .replace(/^"(.*)"$/, '$1');
}

function listDirectory(target) {
  const current = path.resolve(target);
  const stat = fs.statSync(current);
  if (!stat.isDirectory()) throw new Error('That path is not a folder.');

  const entries = fs
    .readdirSync(current, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .filter((entry) => !entry.name.startsWith('.') && !SKIP_DIRECTORIES.has(entry.name.toLowerCase()))
    .map((entry) => ({ name: entry.name, path: path.join(current, entry.name) }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));

  const parsedRoot = path.parse(current).root;
  const parent = path.resolve(current) === path.resolve(parsedRoot) ? null : path.dirname(current);
  return { path: current, parent, entries, roots: directoryRoots() };
}

router.get('/stats', (req, res, next) => {
  try {
    const ownerId = req.user.id;
    const autoFolders = ensureAutoFolders(ownerId);

    const usage = q.get(
      `SELECT COUNT(*) AS file_count, COALESCE(SUM(size), 0) AS bytes
         FROM files WHERE owner_id = ? AND trashed_at IS NULL AND COALESCE(locked, 0) = 0`,
      ownerId,
    );

    const kindRows = q.all(
      `SELECT kind, COUNT(*) AS count, COALESCE(SUM(size), 0) AS bytes
         FROM files WHERE owner_id = ? AND trashed_at IS NULL AND COALESCE(locked, 0) = 0 GROUP BY kind`,
      ownerId,
    );

    const byKind = {
      image: { count: 0, bytes: 0 },
      video: { count: 0, bytes: 0 },
      audio: { count: 0, bytes: 0 },
      document: { count: 0, bytes: 0 },
      archive: { count: 0, bytes: 0 },
      other: { count: 0, bytes: 0 },
    };
    for (const row of kindRows) {
      byKind[row.kind] = { count: Number(row.count), bytes: Number(row.bytes) };
    }

    const folderCount = Number(
      q.get(
        "SELECT COUNT(*) AS c FROM folders WHERE owner_id = ? AND trashed_at IS NULL AND COALESCE(system_key, '') <> 'locker'",
        ownerId,
      ).c,
    );

    const rootFolders = q.all(
      `SELECT * FROM folders
        WHERE owner_id = ? AND trashed_at IS NULL AND parent_id IS NULL
          AND COALESCE(system_key, '') <> 'locker'
        ORDER BY name COLLATE NOCASE ASC`,
      ownerId,
    );
    const libraryFolders = rootFolders.map((folder) => {
      const ids = descendantFolderIds(folder.id);
      const placeholders = ids.map(() => '?').join(',');
      const totals = q.get(
        `SELECT COUNT(*) AS c, COALESCE(SUM(size), 0) AS b
           FROM files
          WHERE trashed_at IS NULL AND COALESCE(locked, 0) = 0 AND folder_id IN (${placeholders})`,
        ...ids,
      );
      return {
        id: folder.id,
        name: folder.name,
        systemKey: folder.system_key || null,
        itemCount: Number(totals.c || 0),
        bytes: Number(totals.b || 0),
        updatedAt: folder.updated_at,
      };
    });
    const unfiled = q.get(
      `SELECT COUNT(*) AS c, COALESCE(SUM(size), 0) AS b
         FROM files
        WHERE owner_id = ? AND trashed_at IS NULL AND COALESCE(locked, 0) = 0 AND folder_id IS NULL`,
      ownerId,
    );
    const starredFiles = Number(
      q.get(
        'SELECT COUNT(*) AS c FROM files WHERE owner_id = ? AND starred = 1 AND trashed_at IS NULL AND COALESCE(locked, 0) = 0',
        ownerId,
      ).c,
    );
    const starredFolders = Number(
      q.get(
        "SELECT COUNT(*) AS c FROM folders WHERE owner_id = ? AND starred = 1 AND trashed_at IS NULL AND COALESCE(system_key, '') <> 'locker'",
        ownerId,
      ).c,
    );
    const trash = trashSummary(ownerId);

    const recentRows = q.all(
      `SELECT f.*, p.name AS folder_name
         FROM files f LEFT JOIN folders p ON p.id = f.folder_id
        WHERE f.owner_id = ? AND f.trashed_at IS NULL AND COALESCE(f.locked, 0) = 0
        ORDER BY COALESCE(f.accessed_at, f.updated_at) DESC
        LIMIT 6`,
      ownerId,
    );

    const photoRows = q.all(
      `SELECT f.*, p.name AS folder_name
         FROM files f LEFT JOIN folders p ON p.id = f.folder_id
        WHERE f.owner_id = ? AND f.trashed_at IS NULL AND COALESCE(f.locked, 0) = 0 AND f.kind = 'image'
        ORDER BY COALESCE(f.accessed_at, f.updated_at) DESC
        LIMIT 9`,
      ownerId,
    );

    const disk = diskUsage();

    res.json({
      storage: {
        usedBytes: Number(usage.bytes || 0),
        fileCount: Number(usage.file_count || 0),
        folderCount,
        maxUploadMb: config.maxUploadMb,
        diskTotalBytes: disk.totalBytes,
        diskFreeBytes: disk.freeBytes,
        diskUsedBytes: disk.usedBytes,
        importFolder: config.importDir,
        storageRoot: config.storageRoot,
        libraryRoot: libraryRoot(),
        writable: isStorageWritable(),
      },
      counts: {
        ...byKind,
        folders: folderCount,
        starred: starredFiles + starredFolders,
        starredFiles,
        starredFolders,
        trashFiles: trash.files,
        trashFolders: trash.folders,
        trashTotal: trash.files + trash.folders,
      },
      autoFolders: serializeAutoFolders(autoFolders),
      library: {
        folders: libraryFolders,
        unfiled: {
          itemCount: Number(unfiled.c || 0),
          bytes: Number(unfiled.b || 0),
        },
      },
      recentFiles: recentRows.map(serializeFile),
      photos: photoRows.map(serializeFile),
      generatedAt: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
});

router.get('/storage', (req, res, next) => {
  try {
    const usage = q.get(
      `SELECT COUNT(*) AS file_count, COALESCE(SUM(size), 0) AS bytes
         FROM files WHERE owner_id = ? AND trashed_at IS NULL AND COALESCE(locked, 0) = 0`,
      req.user.id,
    );
    const disk = diskUsage();
    res.json({
      usedBytes: Number(usage.bytes || 0),
      fileCount: Number(usage.file_count || 0),
      diskTotalBytes: disk.totalBytes,
      diskFreeBytes: disk.freeBytes,
      diskUsedBytes: disk.usedBytes,
      maxUploadMb: config.maxUploadMb,
    });
  } catch (error) {
    next(error);
  }
});

router.get('/settings', (req, res) => {
  res.json({ settings: getSettings(req.user.id) });
});

/**
 * Import everything pasted into the D:\ drop folder and index files that were
 * copied straight into the library tree. The scan + move runs synchronously,
 * which keeps the metadata database consistent with the drive (a run is capped
 * at 1000 files per phase).
 */
router.post('/import', (req, res, next) => {
  try {
    if (req.body?.mode === 'library') {
      const result = indexLibraryFiles(req.user.id);
      res.status(result.indexed.length > 0 ? 201 : 200).json({
        imported: 0,
        indexed: result.indexed.length,
        scanned: result.scanned,
        autoFiled: result.indexed.filter((file) => file.folderId).length,
        failed: result.failed,
        indexedFiles: result.indexed.slice(0, 25),
        message: result.indexed.length ? 'DB is updated.' : 'No files to save changes.',
      });
      return;
    }
    const result = syncImportFolder(req.user.id);
    res.status(result.imported + result.indexed > 0 ? 201 : 200).json(result);
  } catch (error) {
    next(error);
  }
});

router.get('/import', (req, res) => {
  res.json({
    ...importFolderInfo(),
    storage: storageLocationInfo(),
  });
});

/** Admin: folder browser used by the storage-location picker in Settings. */
router.get('/directories', (req, res, next) => {
  try {
    requireAdmin(req);
    const requested = cleanDirectoryPath(req.query.path) || os.homedir();
    try {
      res.json(listDirectory(requested));
    } catch (error) {
      throw badRequest(`Could not open that folder: ${error.message}`, 'directory_unavailable');
    }
  } catch (error) {
    next(error);
  }
});

/** Admin: create a folder from inside the picker. */
router.post('/directories', (req, res, next) => {
  try {
    requireAdmin(req);
    const parent = cleanDirectoryPath(req.body?.parent);
    const name = String(req.body?.name || '').trim();
    if (!parent) throw badRequest('Choose a parent folder first.', 'directory_required');
    if (!name || /[\\/:*?"<>|]/.test(name) || name === '.' || name === '..') {
      throw badRequest('Enter a valid folder name.', 'invalid_folder_name');
    }
    const target = path.join(path.resolve(parent), name);
    fs.mkdirSync(target, { recursive: true });
    res.status(201).json(listDirectory(target));
  } catch (error) {
    next(error);
  }
});

/** Admin: move the cloud to a new folder on this machine (created on demand). */
router.post('/storage-root', (req, res, next) => {
  try {
    requireAdmin(req);
    const body = req.body || {};
    if (!body.storageRoot) {
      throw badRequest('Choose a storage location first.', 'storage_root_required');
    }
    const result = changeStorageLocation({
      storageRoot: body.storageRoot,
      importDir: body.importDir || '',
      migrate: body.migrate !== false,
      actorId: req.user.id,
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

router.get('/storage-root', (req, res, next) => {
  try {
    requireAdmin(req);
    res.json({
      ...storageLocationInfo(),
      writable: isStorageWritable(),
      maxUploadMb: config.maxUploadMb,
      sessionDays: config.sessionDays,
    });
  } catch (error) {
    next(error);
  }
});

/** Admin: tune the installation limits without editing .env or restarting. */
router.patch('/admin-settings', (req, res, next) => {
  try {
    requireAdmin(req);
    const body = req.body || {};
    const changed = [];

    if (body.maxUploadMb !== undefined) {
      const value = Math.round(Number(body.maxUploadMb));
      if (!Number.isFinite(value) || value < 1 || value > 20480) {
        throw badRequest('Upload limit must be between 1 and 20480 MB.', 'invalid_upload_limit');
      }
      const next = applyUploadLimit(value);
      setAppSetting('maxUploadMb', next);
      changed.push(`upload limit ${next} MB`);
    }
    if (body.sessionDays !== undefined) {
      const value = Math.round(Number(body.sessionDays));
      if (!Number.isFinite(value) || value < 1 || value > 365) {
        throw badRequest('Session length must be between 1 and 365 days.', 'invalid_session_days');
      }
      const next = applySessionDays(value);
      setAppSetting('sessionDays', next);
      changed.push(`sessions ${next} day${next === 1 ? '' : 's'}`);
    }

    res.json({
      maxUploadMb: config.maxUploadMb,
      sessionDays: config.sessionDays,
      message: changed.length ? 'Settings saved.' : 'No changes.',
    });
  } catch (error) {
    next(error);
  }
});

router.patch('/settings', (req, res, next) => {
  try {
    const body = req.body || {};
    const changes = [];
    const params = [];

    if (body.compact !== undefined) {
      changes.push('compact = ?');
      params.push(body.compact ? 1 : 0);
    }
    if (body.defaultView !== undefined) {
      if (!['grid', 'list'].includes(body.defaultView)) {
        throw badRequest('Default view must be "grid" or "list".', 'invalid_view');
      }
      changes.push('default_view = ?');
      params.push(body.defaultView);
    }
    if (body.appearance !== undefined) {
      if (!body.appearance || typeof body.appearance !== 'object' || Array.isArray(body.appearance)) {
        throw badRequest('Appearance must be an object.', 'invalid_appearance');
      }
      // Merge over what is stored so a partial patch (one accent, one toggle)
      // never wipes the rest of the saved appearance.
      const merged = { ...getSettings(req.user.id).appearance, ...body.appearance };
      changes.push('appearance_json = ?');
      params.push(JSON.stringify(normalizeAppearance(merged)));
    }

    if (!changes.length) {
      return res.json({ settings: getSettings(req.user.id), message: 'No changes.' });
    }

    changes.push('updated_at = ?');
    params.push(new Date().toISOString(), req.user.id);
    q.run(`UPDATE user_settings SET ${changes.join(', ')} WHERE user_id = ?`, ...params);
    res.json({ settings: getSettings(req.user.id), message: 'Preferences saved.' });
  } catch (error) {
    next(error);
  }
});

router.get('/activity', (req, res, next) => {
  try {
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
    const rows = q.all(
      'SELECT * FROM activity_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT ?',
      req.user.id,
      limit,
    );
    res.json({ activity: rows.map(serializeActivity) });
  } catch (error) {
    next(error);
  }
});

router.get('/downloads', (req, res, next) => {
  try {
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 40));
    const rows = q.all(
      `SELECT a.id, a.item_id, a.item_name, a.detail, a.created_at,
              f.name AS current_name, f.size AS file_size, f.kind AS file_kind, f.trashed_at
         FROM activity_logs a
         LEFT JOIN files f ON f.id = a.item_id AND f.owner_id = a.user_id
        WHERE a.user_id = ? AND a.action = 'download'
        ORDER BY a.created_at DESC
        LIMIT ?`,
      req.user.id,
      limit,
    );

    const downloads = rows.map((row) => {
      let detail = null;
      try {
        detail = row.detail ? JSON.parse(row.detail) : null;
      } catch {
        detail = null;
      }
      return {
        id: row.id,
        fileId: row.item_id,
        name: row.current_name || row.item_name || 'File',
        size: row.file_size != null ? Number(row.file_size) : null,
        kind: row.file_kind || null,
        downloadedAt: row.created_at,
        available: Boolean(row.item_id && row.current_name && !row.trashed_at),
        zip: Boolean(detail?.zip),
        count: detail?.count || null,
      };
    });

    res.json({ downloads });
  } catch (error) {
    next(error);
  }
});

router.get('/app-info', (req, res, next) => {
  try {
    let dbSize = null;
    try {
      dbSize = fs.statSync(config.dbFile).size;
    } catch {
      dbSize = null;
    }

    let storageWritable = isStorageWritable();

    const disk = diskUsage();

    res.json({
      appName: config.appName,
      version: config.version,
      nodeVersion: process.version,
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
      startedAt: new Date(startedAt).toISOString(),
      serverTime: new Date().toISOString(),
      storage: {
        root: config.storageRoot,
        libraryRoot: libraryRoot(),
        importFolder: config.importDir,
        writable: storageWritable,
        diskTotalBytes: disk.totalBytes,
        diskFreeBytes: disk.freeBytes,
      },
      database: {
        path: config.dbFile,
        sizeBytes: dbSize,
        status: 'connected',
      },
      maxUploadMb: config.maxUploadMb,
      sessionDays: config.sessionDays,
      environment: process.env.NODE_ENV || 'development',
    });
  } catch (error) {
    next(error);
  }
});

export default router;
