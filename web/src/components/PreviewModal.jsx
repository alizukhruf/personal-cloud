import { useEffect } from 'react';
import { ChevronLeft, ChevronRight, Download, ExternalLink, Pencil, Star, Trash2, X } from 'lucide-react';
import { api } from '../lib/api.js';
import { formatBytes, formatDateTime, formatRelative, typeLabel } from '../lib/format.js';
import { FileKindIcon } from './FileKindIcon.jsx';
import { Modal } from './Modal.jsx';
import { PreviewBody } from './PreviewBody.jsx';

export function PreviewModal({
  open,
  file,
  onClose,
  onStar,
  onRename,
  onDelete,
  onNavigate,
  hasPrev,
  hasNext,
  lockerToken,
  showDelete = true,
}) {
  useEffect(() => {
    if (!open || !onNavigate) return undefined;
    const handleKey = (event) => {
      const tag = event.target instanceof HTMLElement ? event.target.tagName : '';
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;
      if (event.key === 'ArrowLeft' && hasPrev) onNavigate(-1);
      if (event.key === 'ArrowRight' && hasNext) onNavigate(1);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onNavigate, hasPrev, hasNext]);

  return (
    <Modal
      open={open && Boolean(file)}
      onClose={onClose}
      size="xl"
      hideHeader
      className="preview-modal"
      closeLabel="Close preview"
    >
      {file && (
        <div className="preview">
          <header className="preview__bar">
            <div className="preview__ident">
              <FileKindIcon item={file} size={38} />
              <div className="preview__titles">
                <h2 className="preview__name" title={file.name}>
                  {file.name}
                </h2>
                <p className="preview__meta">
                  {typeLabel(file)} · {formatBytes(file.size)} · updated {formatRelative(file.updatedAt)}
                </p>
              </div>
            </div>
            <div className="preview__actions">
              {onStar && (
                <button
                  type="button"
                  className={`icon-btn ${file.starred ? 'is-active' : ''}`}
                  onClick={() => onStar(file)}
                  title={file.starred ? 'Remove from Starred' : 'Add to Starred'}
                  aria-label={file.starred ? 'Remove from Starred' : 'Add to Starred'}
                >
                  <Star size={18} fill={file.starred ? 'currentColor' : 'none'} />
                </button>
              )}
              <a
                className="icon-btn"
                href={api.downloadUrl(file.id, lockerToken)}
                download={file.name}
                title="Download"
                aria-label="Download file"
              >
                <Download size={18} />
              </a>
              {onRename && (
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => onRename(file)}
                  title="Rename"
                  aria-label="Rename file"
                >
                  <Pencil size={17} />
                </button>
              )}
              {showDelete && (
                <button
                  type="button"
                  className="icon-btn icon-btn--danger"
                  onClick={() => onDelete?.(file)}
                  title="Move to Trash"
                  aria-label="Move file to Trash"
                >
                  <Trash2 size={17} />
                </button>
              )}
              <span className="preview__divider" aria-hidden="true" />
              <button type="button" className="icon-btn" onClick={onClose} title="Close" aria-label="Close preview">
                <X size={19} />
              </button>
            </div>
          </header>

          <div className="preview__body">
            <div className="preview__stage">
              {hasPrev && (
                <button
                  type="button"
                  className="preview__nav preview__nav--prev"
                  onClick={() => onNavigate?.(-1)}
                  aria-label="Previous file"
                >
                  <ChevronLeft size={22} />
                </button>
              )}
              <PreviewBody key={file.id} file={file} lockerToken={lockerToken} />
              {hasNext && (
                <button
                  type="button"
                  className="preview__nav preview__nav--next"
                  onClick={() => onNavigate?.(1)}
                  aria-label="Next file"
                >
                  <ChevronRight size={22} />
                </button>
              )}
            </div>

            <aside className="preview__side">
              <h3 className="preview__side-title">Details</h3>
              <dl className="detail-list">
                <div>
                  <dt>Type</dt>
                  <dd>{typeLabel(file)}</dd>
                </div>
                <div>
                  <dt>Size</dt>
                  <dd>{formatBytes(file.size)}</dd>
                </div>
                <div>
                  <dt>Location</dt>
                  <dd>{file.folderName || 'My Files'}</dd>
                </div>
                <div>
                  <dt>Uploaded</dt>
                  <dd>{formatDateTime(file.createdAt)}</dd>
                </div>
                <div>
                  <dt>Modified</dt>
                  <dd>{formatDateTime(file.updatedAt)}</dd>
                </div>
                <div>
                  <dt>Last opened</dt>
                  <dd>{file.accessedAt ? formatDateTime(file.accessedAt) : 'Never'}</dd>
                </div>
                <div>
                  <dt>Starred</dt>
                  <dd>{file.starred ? 'Yes' : 'No'}</dd>
                </div>
              </dl>
              <div className="preview__side-actions">
                <a
                  className="btn btn--primary btn--block"
                  href={api.downloadUrl(file.id, lockerToken)}
                  download={file.name}
                >
                  <Download size={16} /> Download
                </a>
                <a
                  className="btn btn--ghost btn--block"
                  href={api.previewUrl(file.id, lockerToken)}
                  target="_blank"
                  rel="noreferrer"
                >
                  <ExternalLink size={16} /> Open in new tab
                </a>
              </div>
            </aside>
          </div>
        </div>
      )}
    </Modal>
  );
}
