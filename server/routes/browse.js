import { Router } from 'express';
import { q } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { serializeFile, serializeFolder } from '../lib/media.js';
import { notFound } from '../lib/errors.js';

const router = Router();
router.use(requireAuth);

const FILE_SORTS = {
  name: 'f.name COLLATE NOCASE',
  modified: 'f.updated_at',
  size: 'f.size',
  kind: 'f.kind',
};

const KINDS = new Set(['image', 'video', 'audio', 'document', 'archive', 'other']);

function escapeLike(value) {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

function clampInt(value, fallback, min, max) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function buildBreadcrumb(folder) {
  const chain = [];
  let current = folder;
  let guard = 0;
  while (current && guard < 64) {
    chain.unshift({ id: current.id, name: current.name });
    current = current.parent_id ? q.get('SELECT * FROM folders WHERE id = ?', current.parent_id) : null;
    guard += 1;
  }
  return [{ id: null, name: 'My Files' }, ...chain];
}

router.get('/', (req, res, next) => {
  try {
    const ownerId = req.user.id;
    const search = String(req.query.q || '')
      .trim()
      .slice(0, 120);
    const kindParam = String(req.query.kind || '').trim();
    const kind = KINDS.has(kindParam) ? kindParam : null;
    const starred = req.query.starred === '1';
    const recent = req.query.recent === '1';
    const folderId = req.query.folder_id ? String(req.query.folder_id) : null;
    const sortKey = FILE_SORTS[req.query.sort] ? String(req.query.sort) : recent ? 'recent' : 'name';
    const order = req.query.order === 'desc' ? 'DESC' : 'ASC';
    const page = clampInt(req.query.page, 1, 1, 100000);
    const limit = clampInt(req.query.limit, 40, 1, 200);
    const offset = (page - 1) * limit;

    const flat = Boolean(search || kind || starred || recent);

    let currentFolder = null;
    let breadcrumb = [];
    if (!flat && folderId) {
      currentFolder = q.get(
        `SELECT * FROM folders
          WHERE id = ? AND owner_id = ? AND trashed_at IS NULL
            AND COALESCE(system_key, '') <> 'locker'`,
        folderId,
        ownerId,
      );
      if (!currentFolder) throw notFound('Folder not found.');
      breadcrumb = buildBreadcrumb(currentFolder);
    }

    const where = ['f.owner_id = ?', 'f.trashed_at IS NULL', 'COALESCE(f.locked, 0) = 0'];
    const params = [ownerId];

    if (!flat) {
      if (folderId) {
        where.push('f.folder_id = ?');
        params.push(folderId);
      } else {
        where.push('f.folder_id IS NULL');
      }
    }
    if (kind) {
      where.push('f.kind = ?');
      params.push(kind);
    }
    if (search) {
      where.push("f.name LIKE ? ESCAPE '\\'");
      params.push(`%${escapeLike(search)}%`);
    }
    if (starred) where.push('f.starred = 1');

    const orderBy = recent
      ? 'COALESCE(f.accessed_at, f.updated_at) DESC, f.updated_at DESC'
      : `${FILE_SORTS[sortKey] || 'f.name COLLATE NOCASE'} ${order}`;

    const totalRow = q.get(`SELECT COUNT(*) AS total FROM files f WHERE ${where.join(' AND ')}`, ...params);
    const total = Number(totalRow?.total || 0);

    const rows = q.all(
      `SELECT f.*, p.name AS folder_name
         FROM files f
         LEFT JOIN folders p ON p.id = f.folder_id
        WHERE ${where.join(' AND ')}
        ORDER BY ${orderBy}
        LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset,
    );

    let folders = [];
    if (!kind && !recent) {
      const folderWhere = ['owner_id = ?', 'trashed_at IS NULL', "COALESCE(system_key, '') <> 'locker'"];
      const folderParams = [ownerId];

      if (!flat) {
        if (folderId) {
          folderWhere.push('parent_id = ?');
          folderParams.push(folderId);
        } else {
          folderWhere.push('parent_id IS NULL');
        }
      }
      if (search) {
        folderWhere.push("name LIKE ? ESCAPE '\\'");
        folderParams.push(`%${escapeLike(search)}%`);
      }
      if (starred) folderWhere.push('starred = 1');

      const folderLimit = flat ? 100 : 500;
      folders = q.all(
        `SELECT folders.*,
                (SELECT COUNT(*) FROM files fi
                  WHERE fi.folder_id = folders.id AND fi.trashed_at IS NULL) AS item_count,
                (SELECT COALESCE(SUM(size), 0) FROM files fi
                  WHERE fi.folder_id = folders.id AND fi.trashed_at IS NULL) AS total_size
           FROM folders
          WHERE ${folderWhere.join(' AND ')}
          ORDER BY name COLLATE NOCASE ASC
          LIMIT ${folderLimit}`,
        ...folderParams,
      );
    }

    res.json({
      mode: flat ? (search ? 'search' : starred ? 'starred' : recent ? 'recent' : 'filter') : 'browse',
      folder: currentFolder ? serializeFolder(currentFolder) : null,
      breadcrumb,
      folders: folders.map(serializeFolder),
      files: rows.map(serializeFile),
      pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
      query: {
        q: search,
        kind,
        starred,
        recent,
        sort: sortKey,
        order: order === 'DESC' ? 'desc' : 'asc',
      },
    });
  } catch (error) {
    next(error);
  }
});

export default router;
