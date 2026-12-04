import { CloudUpload, RotateCcw, UploadCloud, X } from 'lucide-react';
import { formatBytes } from '../lib/format.js';
import { Modal } from './Modal.jsx';

const STATUS_LABEL = {
  pending: 'Queued',
  uploading: '',
  done: 'Done',
  cancelled: 'Cancelled',
  error: 'Failed',
};

export function UploadModal({ open, running, items, target, onClose, onAddFiles, onCancel, onRetry, onClearFinished }) {
  const totalBytes = items.reduce((sum, item) => sum + item.file.size, 0) || 1;
  const loadedBytes = items.reduce(
    (sum, item) =>
      sum + item.file.size * (item.status === 'done' ? 1 : item.status === 'uploading' ? item.progress : 0),
    0,
  );
  const overall = Math.min(100, Math.round((loadedBytes / totalBytes) * 100));
  const failedCount = items.filter((item) => item.status === 'error' || item.status === 'cancelled').length;
  const doneCount = items.filter((item) => item.status === 'done').length;
  const autoFiled = !target.id;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={running ? 'Uploading files' : 'Upload files'}
      subtitle={
        autoFiled
          ? 'Destination: My Files · photos, videos, documents and audio are auto-filed'
          : `Destination: ${target.name}`
      }
      size="md"
      footer={
        <>
          <div className="upload-foot__left">
            {!running && failedCount > 0 && (
              <button type="button" className="btn btn--ghost btn--sm" onClick={onRetry}>
                <RotateCcw size={15} /> Retry failed
              </button>
            )}
            {!running && doneCount > 0 && (
              <button type="button" className="btn btn--ghost btn--sm" onClick={onClearFinished}>
                Clear finished
              </button>
            )}
          </div>
          <div className="upload-foot__right">
            {running && (
              <button type="button" className="btn btn--ghost" onClick={onCancel}>
                <X size={15} /> Cancel
              </button>
            )}
            <button type="button" className="btn btn--primary" onClick={onClose}>
              {running ? 'Continue in background' : 'Done'}
            </button>
          </div>
        </>
      }
    >
      <div className="upload-panel">
        <label className="upload-drop">
          <input
            type="file"
            multiple
            hidden
            onChange={(event) => {
              onAddFiles(event.target.files);
              event.target.value = '';
            }}
          />
          <CloudUpload size={30} aria-hidden="true" />
          <span className="upload-drop__title">Add more files</span>
          <span className="upload-drop__hint">
            {autoFiled
              ? 'Click to browse · files are sorted into Photos, Videos, Documents and Audio'
              : `Click to browse · uploads go to “${target.name}”`}
          </span>
        </label>

        {items.length > 0 && (
          <>
            <div className="upload-overall">
              <div className="upload-overall__labels">
                <span>
                  {running ? 'Uploading' : 'Upload complete'} · {doneCount}/{items.length} files
                </span>
                <span>{overall}%</span>
              </div>
              <div className="upload-overall__track">
                <span style={{ width: `${overall}%` }} />
              </div>
            </div>

            <ul className="upload-list">
              {items.map((item) => (
                <li key={item.id} className={`upload-item upload-item--${item.status}`}>
                  <div className="upload-item__icon">
                    <UploadCloud size={17} />
                  </div>
                  <div className="upload-item__body">
                    <div className="upload-item__row">
                      <span className="upload-item__name" title={item.file.name}>
                        {item.file.name}
                      </span>
                      <span className="upload-item__size">{formatBytes(item.file.size)}</span>
                    </div>
                    {item.status === 'uploading' && (
                      <div className="upload-item__track">
                        <span style={{ width: `${Math.round(item.progress * 100)}%` }} />
                      </div>
                    )}
                    {item.status === 'error' && <p className="upload-item__error">{item.error}</p>}
                    {item.status === 'cancelled' && <p className="upload-item__error">Cancelled</p>}
                  </div>
                  <span className={`upload-item__state upload-item__state--${item.status}`}>
                    {item.status === 'uploading'
                      ? `${Math.round(item.progress * 100)}%`
                      : STATUS_LABEL[item.status] || ''}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}

        {items.length === 0 && (
          <p className="upload-note">Files upload in the background — you can keep browsing while they finish.</p>
        )}
      </div>
    </Modal>
  );
}
