import path from 'node:path';
import fs from 'node:fs';
import mime from 'mime-types';
import { config } from '../config.js';
import { q } from '../db.js';

const IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'avif', 'ico']);
const VIDEO_EXT = new Set(['mp4', 'webm', 'ogv', 'm4v', 'mov', 'mkv', 'avi']);
const AUDIO_EXT = new Set(['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac', 'opus']);
const DOC_EXT = new Set([
  'pdf',
  'txt',
  'csv',
  'tsv',
  'md',
  'json',
  'xml',
  'yml',
  'yaml',
  'log',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'rtf',
  'odt',
  'ods',
  'odp',
]);
const ARCHIVE_EXT = new Set(['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso']);

const PREVIEW_IMAGE = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'avif']);
const PREVIEW_VIDEO = new Set(['mp4', 'webm', 'ogv', 'm4v', 'mov', 'mkv', 'avi']);
const PREVIEW_AUDIO = new Set(['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac']);
const PREVIEW_TEXT = new Set([
  'txt',
  'md',
  'json',
  'xml',
  'yml',
  'yaml',
  'log',
  'js',
  'ts',
  'css',
  'html',
  'htm',
  'ini',
  'env',
  'sql',
]);
const PREVIEW_CSV = new Set(['csv', 'tsv']);

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export function extensionOf(name = '') {
  const idx = name.lastIndexOf('.');
  if (idx <= 0 || idx === name.length - 1) return '';
  return name.slice(idx + 1).toLowerCase();
}

export function kindFor(name, mimeType = '') {
  const ext = extensionOf(name);
  if (IMAGE_EXT.has(ext) || mimeType.startsWith('image/')) return 'image';
  if (VIDEO_EXT.has(ext) || mimeType.startsWith('video/')) return 'video';
  if (AUDIO_EXT.has(ext) || mimeType.startsWith('audio/')) return 'audio';
  if (DOC_EXT.has(ext) || mimeType === 'application/pdf') return 'document';
  if (ARCHIVE_EXT.has(ext)) return 'archive';
  return 'other';
}

export function previewTypeFor(name) {
  const ext = extensionOf(name);
  if (PREVIEW_IMAGE.has(ext)) return 'image';
  if (PREVIEW_VIDEO.has(ext)) return 'video';
  if (PREVIEW_AUDIO.has(ext)) return 'audio';
  if (ext === 'pdf') return 'pdf';
  if (PREVIEW_TEXT.has(ext)) return 'text';
  if (PREVIEW_CSV.has(ext)) return 'csv';
  return null;
}

export function mimeFor(name, provided = '') {
  const looked = mime.lookup(name);
  if (looked) return looked;
  if (provided && /^[\w.+-]+\/[\w.+-]+$/.test(provided)) return provided;
  return 'application/octet-stream';
}

/**
 * Preserve the user's display name but remove anything that could be used as
 * a path or break the Windows filesystem.
 */
export function sanitizeFilename(rawName) {
  let name = String(rawName || '')
    // Windows file names cannot hold control characters, so they are stripped
    // before the path-hostile characters below are escaped.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.\s]+$/g, '');

  if (!name) name = 'untitled';

  const { base, ext } = splitFilename(name);
  let safeBase = base.slice(0, 150) || 'untitled';
  if (WINDOWS_RESERVED.test(safeBase)) safeBase = `_${safeBase}`;
  let safeExt = ext.slice(0, 20);
  if (safeExt && !/^\.[a-z0-9]+$/i.test(safeExt)) safeExt = '';
  return `${safeBase}${safeExt}`;
}

export function splitFilename(name) {
  const idx = name.lastIndexOf('.');
  if (idx <= 0) return { base: name, ext: '' };
  return { base: name.slice(0, idx), ext: name.slice(idx) };
}

function nameTaken(ownerId, folderId, name, excludeFileId, excludeFolderId) {
  const file = q.get(
    `SELECT id FROM files
      WHERE owner_id = ? AND trashed_at IS NULL AND name = ? COLLATE NOCASE
        AND COALESCE(folder_id, '') = COALESCE(?, '') AND id != ?
      LIMIT 1`,
    ownerId,
    name,
    folderId,
    excludeFileId || '',
  );
  if (file) return true;
  const folder = q.get(
    `SELECT id FROM folders
      WHERE owner_id = ? AND trashed_at IS NULL AND name = ? COLLATE NOCASE
        AND COALESCE(parent_id, '') = COALESCE(?, '') AND id != ?
      LIMIT 1`,
    ownerId,
    name,
    folderId,
    excludeFolderId || '',
  );
  return Boolean(folder);
}

export function uniqueName(ownerId, folderId, desiredName, options = {}) {
  const cleaned = sanitizeFilename(desiredName);
  if (!nameTaken(ownerId, folderId, cleaned, options.excludeFileId, options.excludeFolderId)) {
    return cleaned;
  }
  const { base, ext } = splitFilename(cleaned);
  for (let i = 1; i < 5000; i += 1) {
    const candidate = `${base} (${i})${ext}`;
    if (!nameTaken(ownerId, folderId, candidate, options.excludeFileId, options.excludeFolderId)) {
      return candidate;
    }
  }
  return `${base}-${Date.now()}${ext}`;
}

export function resolveStoragePath(relativePath) {
  const root = path.resolve(config.storageRoot);
  const abs = path.resolve(root, relativePath);
  const normalizedRoot = root.toLowerCase().endsWith(path.sep)
    ? root.toLowerCase()
    : `${root.toLowerCase()}${path.sep}`;
  if (!abs.toLowerCase().startsWith(normalizedRoot)) {
    const error = new Error('Invalid storage path');
    error.status = 400;
    error.code = 'invalid_path';
    throw error;
  }
  return abs;
}

export function discardStoredFile(relativePath) {
  if (!relativePath) return;
  try {
    fs.unlinkSync(resolveStoragePath(relativePath));
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Failed to remove stored file:', error.message);
  }
}

export function serializeFile(row) {
  const preview = previewTypeFor(row.name);
  return {
    id: row.id,
    type: 'file',
    name: row.name,
    ext: row.ext || extensionOf(row.name),
    mime: row.mime_type,
    size: Number(row.size),
    kind: row.kind,
    folderId: row.folder_id || null,
    folderName: row.folder_name || null,
    starred: Boolean(row.starred),
    locked: Boolean(row.locked),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    accessedAt: row.accessed_at || null,
    trashedAt: row.trashed_at || null,
    originalFolderId: row.original_folder_id || null,
    preview,
    canPreview: Boolean(preview),
  };
}

export function serializeFolder(row) {
  return {
    id: row.id,
    type: 'folder',
    name: row.name,
    parentId: row.parent_id || null,
    starred: Boolean(row.starred),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    trashedAt: row.trashed_at || null,
    size: row.total_size != null ? Number(row.total_size) : null,
    itemCount: row.item_count != null ? Number(row.item_count) : null,
  };
}

export function fileTypeLabel(file) {
  const ext = (file.ext || extensionOf(file.name)).toUpperCase();
  if (file.kind === 'image') return ext === 'SVG' ? 'SVG Image' : 'Image';
  if (file.kind === 'video') return ext ? `${ext} Video` : 'Video';
  if (file.kind === 'audio') return ext ? `${ext} Audio` : 'Audio';
  if (ext === 'PDF') return 'PDF';
  if (file.kind === 'document') return ext ? `${ext} Document` : 'Document';
  if (file.kind === 'archive') return ext ? `${ext} Archive` : 'Archive';
  return ext || 'File';
}

export function contentDisposition(name, attachment) {
  const fallback = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '');
  return `${attachment ? 'attachment' : 'inline'}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export function descendantFolderIds(folderId) {
  return q
    .all(
      `WITH RECURSIVE sub(id) AS (
         SELECT id FROM folders WHERE id = ?
         UNION ALL
         SELECT f.id FROM folders f JOIN sub ON f.parent_id = sub.id
       ) SELECT id FROM sub`,
      folderId,
    )
    .map((row) => row.id);
}

export function folderSize(folderId) {
  const ids = descendantFolderIds(folderId);
  const placeholders = ids.map(() => '?').join(',');
  const row = q.get(
    `SELECT COALESCE(SUM(size), 0) AS total, COUNT(*) AS c FROM files WHERE folder_id IN (${placeholders})`,
    ...ids,
  );
  return { size: Number(row.total || 0), count: Number(row.c || 0) };
}
