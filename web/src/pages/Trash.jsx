import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, FolderClosed, Info, Loader2, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import { api } from '../lib/api.js';
import { formatBytes, formatRelative, pluralize } from '../lib/format.js';
import { useRefresh } from '../context/RefreshContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { FileKindIcon } from '../components/FileKindIcon.jsx';
import { ConfirmDialog } from '../components/Modal.jsx';
import { EmptyState } from '../components/EmptyState.jsx';
import { PageHeader } from '../components/PageHeader.jsx';

export function Trash() {
  const { version, notifyChanged } = useRefresh();
  const toast = useToast();

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyKey, setBusyKey] = useState('');
  const [confirm, setConfirm] = useState(null);
  const [emptyOpen, setEmptyOpen] = useState(false);
  const [emptyBusy, setEmptyBusy] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    api
      .trash()
      .then((result) => {
        if (active) setData(result);
      })
      .catch((err) => {
        if (active) setError(err.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [version]);

  const folders = useMemo(() => data?.folders || [], [data]);
  const files = useMemo(() => data?.files || [], [data]);
  const total = folders.length + files.length;
  const totalSize = files.reduce((sum, file) => sum + (file.size || 0), 0);

  const restore = async (item) => {
    const key = `${item.type}:${item.id}`;
    setBusyKey(key);
    try {
      const result =
        item.type === 'folder'
          ? await api.restoreTrashItem('folder', item.id)
          : await api.restoreTrashItem('file', item.id);
      toast.success(result.message || 'Restored.');
      notifyChanged();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusyKey('');
    }
  };

  const deleteForever = async () => {
    if (!confirm) return;
    setBusyKey(`${confirm.type}:${confirm.id}`);
    try {
      const result =
        confirm.type === 'folder'
          ? await api.deleteTrashItem('folder', confirm.id)
          : await api.deleteTrashItem('file', confirm.id);
      toast.success(result.message || 'Deleted permanently.');
      setConfirm(null);
      notifyChanged();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusyKey('');
    }
  };

  const emptyAll = async () => {
    setEmptyBusy(true);
    try {
      const result = await api.emptyTrash();
      toast.success(result.message || 'Trash emptied.');
      setEmptyOpen(false);
      notifyChanged();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setEmptyBusy(false);
    }
  };

  const renderRow = (item, isFolder) => {
    const key = `${item.type}:${item.id}`;
    const busy = busyKey === key;
    return (
      <li key={key} className="trash-row">
        <span className="trash-row__thumb">
          {isFolder ? (
            <span className="file-icon file-icon--folder">
              <FolderClosed size={20} />
            </span>
          ) : (
            // Trashed files cannot be previewed (the preview route refuses
            // them), so the row shows the kind tile instead of a thumbnail
            // that would only ever render as a broken image.
            <FileKindIcon item={item} size={40} />
          )}
        </span>
        <span className="trash-row__body">
          <span className="trash-row__name" title={item.name}>
            {item.name}
          </span>
          <span className="trash-row__meta">
            From {item.originalLocation || 'My Files'} · deleted {formatRelative(item.deletedAt)}
            {isFolder
              ? ` · ${pluralize(item.itemCount || 0, 'file')} · ${formatBytes(item.size || 0)}`
              : ` · ${formatBytes(item.size || 0)}`}
          </span>
        </span>
        <span className="trash-row__actions">
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => restore(item)} disabled={busy}>
            {busy ? <Loader2 size={14} className="spin" /> : <RotateCcw size={14} />} Restore
          </button>
          <button
            type="button"
            className="icon-btn icon-btn--danger"
            onClick={() => setConfirm(item)}
            disabled={busy}
            title="Delete forever"
            aria-label={`Delete ${item.name} forever`}
          >
            <Trash2 size={16} />
          </button>
        </span>
      </li>
    );
  };

  return (
    <div className="page trash-page">
      <PageHeader
        eyebrow="Trash"
        title="Trash"
        description="Items stay here until you restore them or delete them for good."
        actions={
          <>
            <Link className="btn btn--ghost" to="/files">
              <ArrowLeft size={16} /> Back to files
            </Link>
            <button
              type="button"
              className="btn btn--danger"
              onClick={() => setEmptyOpen(true)}
              disabled={total === 0 || loading}
            >
              <Trash2 size={16} /> Empty trash
            </button>
          </>
        }
      />

      <div className="trash-summary">
        <span className="chip">
          <Trash2 size={14} /> {pluralize(total, 'item')}
        </span>
        <span className="chip">
          <FolderClosed size={14} /> {pluralize(folders.length, 'folder')}
        </span>
        <span className="chip">{formatBytes(totalSize)} restorable</span>
      </div>

      <div className="notice">
        <Info size={16} />
        <p>
          Deleting from Trash is permanent and frees the space immediately. Folders in Trash include every file that was
          inside them.
        </p>
      </div>

      {error && (
        <div className="panel browser__error" role="alert">
          <p>{error}</p>
          <button type="button" className="btn btn--ghost btn--sm" onClick={notifyChanged}>
            <RefreshCw size={15} /> Try again
          </button>
        </div>
      )}

      {loading && !error && (
        <div className="panel trash-panel">
          <ul className="trash-list">
            {[0, 1, 2].map((row) => (
              <li key={row} className="skeleton-row" />
            ))}
          </ul>
        </div>
      )}

      {!loading && !error && total === 0 && (
        <div className="panel">
          <EmptyState
            icon={<Trash2 size={28} />}
            title="Your trash is empty"
            description="Files and folders you delete will appear here, ready to be restored."
            action={
              <Link className="btn btn--primary" to="/files">
                Browse files
              </Link>
            }
          />
        </div>
      )}

      {!loading && !error && total > 0 && (
        <>
          {folders.length > 0 && (
            <section className="panel trash-panel">
              <div className="panel__head">
                <div>
                  <h2 className="panel__title">Folders</h2>
                  <p className="panel__sub">Restoring a folder brings back everything inside it.</p>
                </div>
              </div>
              <ul className="trash-list">{folders.map((folder) => renderRow(folder, true))}</ul>
            </section>
          )}

          {files.length > 0 && (
            <section className="panel trash-panel">
              <div className="panel__head">
                <div>
                  <h2 className="panel__title">Files</h2>
                  <p className="panel__sub">{pluralize(files.length, 'file')} waiting to be restored.</p>
                </div>
              </div>
              <ul className="trash-list">{files.map((file) => renderRow(file, false))}</ul>
            </section>
          )}
        </>
      )}

      <ConfirmDialog
        open={Boolean(confirm)}
        title={`Delete “${confirm?.name || ''}” forever?`}
        description={
          confirm?.type === 'folder'
            ? 'This permanently removes the folder and every file inside it. This cannot be undone.'
            : 'This permanently removes the file and frees its space. This cannot be undone.'
        }
        confirmLabel="Delete forever"
        tone="danger"
        busy={Boolean(confirm) && busyKey === `${confirm.type}:${confirm.id}`}
        onConfirm={deleteForever}
        onClose={() => setConfirm(null)}
      />

      <ConfirmDialog
        open={emptyOpen}
        title="Empty the trash?"
        description={`Permanently delete ${pluralize(total, 'item')}? This cannot be undone.`}
        confirmLabel="Empty trash"
        tone="danger"
        busy={emptyBusy}
        onConfirm={emptyAll}
        onClose={() => setEmptyOpen(false)}
      />
    </div>
  );
}
