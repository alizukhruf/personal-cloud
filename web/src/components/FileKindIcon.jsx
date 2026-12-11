import { api } from '../lib/api.js';
import { FileArchive, FileAudio, FileCode, FileImage, FileSpreadsheet, FileText, FileVideo } from 'lucide-react';
import { FolderIcon } from './FolderIcon.jsx';

const CODE_EXT = new Set([
  'js',
  'mjs',
  'ts',
  'tsx',
  'jsx',
  'css',
  'html',
  'htm',
  'json',
  'xml',
  'yml',
  'yaml',
  'sql',
  'sh',
  'env',
]);

export function iconForItem(item) {
  if (item?.type === 'folder') return FolderIcon;
  const ext = String(item?.ext || '').toLowerCase();
  if (item?.kind === 'image') return FileImage;
  if (item?.kind === 'video') return FileVideo;
  if (item?.kind === 'audio') return FileAudio;
  if (item?.kind === 'archive') return FileArchive;
  if (CODE_EXT.has(ext)) return FileCode;
  if (['csv', 'tsv', 'xls', 'xlsx', 'ods'].includes(ext)) return FileSpreadsheet;
  if (item?.kind === 'document') return FileText;
  return FileText;
}

export function FileKindIcon({ item, size = 44, className = '', folderIcon = 'closed' }) {
  if (item?.type === 'folder') {
    return (
      <span
        className={`file-kind file-kind--folder ${folderIcon === 'open' ? 'file-kind--folder-open' : ''} ${className}`}
        style={{ '--icon-size': `${size}px` }}
      >
        <FolderIcon size={size * 0.72} />
      </span>
    );
  }

  const Icon = iconForItem(item);
  return (
    <span
      className={`file-kind file-kind--${item?.kind || 'other'} ${className}`}
      style={{ '--icon-size': `${size}px` }}
    >
      <Icon size={size * 0.58} strokeWidth={1.6} aria-hidden="true" />
    </span>
  );
}

export function FileThumb({ item, size = 44, className = '', previewToken = '' }) {
  if (item?.type === 'file' && item.kind === 'image' && item.canPreview) {
    return (
      <span className={`file-kind file-kind--thumb ${className}`} style={{ '--icon-size': `${size}px` }}>
        <img src={api.previewUrl(item.id, previewToken)} alt="" loading="lazy" decoding="async" draggable="false" />
      </span>
    );
  }
  return <FileKindIcon item={item} size={size} className={className} />;
}
