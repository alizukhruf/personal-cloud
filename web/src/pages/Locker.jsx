import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Download,
  FileArchive,
  FileText,
  FolderInput,
  Image as ImageIcon,
  LayoutGrid,
  List,
  Loader2,
  Lock,
  LockKeyhole,
  Music,
  Pencil,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Unlock,
  UploadCloud,
  Video,
  X,
} from 'lucide-react';
import { api } from '../lib/api.js';
import { useLocker } from '../context/LockerContext.jsx';
import { useRefresh } from '../context/RefreshContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { useUpload } from '../components/UploadProvider.jsx';
import { AnimatedBytes, AnimatedNumber } from '../components/AnimatedNumber.jsx';
import { ConfirmDialog, PromptDialog } from '../components/Modal.jsx';
import { FileGrid } from '../components/FileGrid.jsx';
import { PreviewModal } from '../components/PreviewModal.jsx';

const LOCKER_CATEGORIES = [
  { value: 'all', label: 'All', icon: LockKeyhole, match: () => true },
  { value: 'image', label: 'Photos', icon: ImageIcon, match: (file) => file.kind === 'image' },
  { value: 'video', label: 'Videos', icon: Video, match: (file) => file.kind === 'video' },
  { value: 'document', label: 'Documents', icon: FileText, match: (file) => file.kind === 'document' },
  { value: 'audio', label: 'Audio', icon: Music, match: (file) => file.kind === 'audio' },
  {
    value: 'other',
    label: 'Other',
    icon: FileArchive,
    match: (file) => !['image', 'video', 'document', 'audio'].includes(file.kind),
  },
];

function triggerDownload(file, token) {
  const link = document.createElement('a');
  link.href = api.downloadUrl(file.id, token);
  link.download = file.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export function Locker() {
  const { token, status, ensureUnlocked, lock, loadStatus, handleLockerError, unlocking } = useLocker();
  const { version, notifyChanged } = useRefresh();
  const { openUpload } = useUpload();
  const toast = useToast();

  const [files, setFiles] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState(null);
  const [deleteState, setDeleteState] = useState(null);
  const [renameTarget, setRenameTarget] = useState(null);
  const [renameBusy, setRenameBusy] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [bulkBusy, setBulkBusy] = useState('');
  const [locking, setLocking] = useState(false);
  const [rescanning, setRescanning] = useState(false);
  const [selected, setSelected] = useState(() => new Set());
  const [category, setCategory] = useState('all');
  const [view, setView] = useState('list');

  const categoryRows = useMemo(
    () =>
      LOCKER_CATEGORIES.map((entry) => ({
        ...entry,
        count: files.filter(entry.match).length,
      })),
    [files],
  );
  const activeCategory = categoryRows.find((entry) => entry.value === category) || categoryRows[0];
  const visibleFiles = useMemo(() => files.filter((file) => activeCategory.match(file)), [files, activeCategory]);
  const selectedFiles = useMemo(() => files.filter((file) => selected.has(file.id)), [files, selected]);

  useEffect(() => {
    setSelected(new Set());
  }, [category]);

  const loadFiles = useCallback(async () => {
    if (!token) {
      setFiles([]);
      setSelected(new Set());
      return;
    }
    setLoading(true);
    setError('');
    try {
      const data = await api.lockerFiles(token);
      const nextFiles = data.files || [];
      setFiles(nextFiles);
      setSelected((current) => {
        const valid = new Set(nextFiles.map((file) => file.id));
        return new Set([...current].filter((id) => valid.has(id)));
      });
      if (data.locker) await loadStatus();
    } catch (err) {
      if (handleLockerError(err)) {
        setFiles([]);
        setSelected(new Set());
      } else {
        setError(err.message);
      }
    } finally {
      setLoading(false);
    }
  }, [token, loadStatus, handleLockerError]);

  useEffect(() => {
    loadFiles();
  }, [loadFiles, version]);

  const startUpload = async () => {
    const info = status?.folderId ? status : await loadStatus();
    if (!info?.folderId) {
      toast.error('Could not open the Locker.');
      return;
    }
    const freshToken = await ensureUnlocked();
    if (!freshToken) return;
    openUpload(info.folderId, 'Locker');
  };

  // Same idea as the dashboard's "Update DB": pick up encrypted files that are
  // already in the vault folder but are missing from the database.
  const rescanVault = async () => {
    if (rescanning) return;
    const freshToken = await ensureUnlocked();
    if (!freshToken) return;
    setRescanning(true);
    try {
      const result = await api.lockerRescan(freshToken);
      const recovered = result.recovered?.length || 0;
      const refreshed = result.refreshed?.length || 0;
      if (recovered > 0 || refreshed > 0) {
        toast.success(result.message || `${recovered} locker files recovered.`);
        notifyChanged();
      } else if (result.failed?.length) {
        toast.error(result.failed[0].reason || 'Some vault files could not be read.');
      } else {
        toast.info(result.message || 'Locker is up to date.');
      }
      await loadFiles();
      await loadStatus();
    } catch (err) {
      if (handleLockerError(err)) toast.error('Locker locked.');
      else toast.error(err.message);
    } finally {
      setRescanning(false);
    }
  };

  const moveOut = async (file) => {
    setBusyId(file.id);
    try {
      const result = await api.restoreLockerFile(file.id, null, token);
      toast.success(result.message || 'Moved to its library folder.');
      setPreview(null);
      setSelected((current) => {
        const next = new Set(current);
        next.delete(file.id);
        return next;
      });
      await loadFiles();
      notifyChanged();
    } catch (err) {
      if (handleLockerError(err)) toast.error('Locker locked.');
      else toast.error(err.message);
    } finally {
      setBusyId('');
    }
  };

  const submitRename = async (name) => {
    if (!renameTarget) return;
    setRenameBusy(true);
    try {
      const result = await api.renameLockerFile(renameTarget.id, name, token);
      toast.success(result.message || 'File renamed.');
      setPreview((current) => (current && current.id === renameTarget.id ? result.file : current));
      setRenameTarget(null);
      await loadFiles();
      notifyChanged();
    } catch (err) {
      if (handleLockerError(err)) toast.error('Locker locked.');
      else toast.error(err.message);
    } finally {
      setRenameBusy(false);
    }
  };

  const askDelete = (file) => setDeleteState({ items: [file], bulk: false });
  const askBulkDelete = () => {
    if (!selectedFiles.length) return;
    setDeleteState({ items: selectedFiles, bulk: true });
  };

  const confirmDelete = async () => {
    if (!deleteState?.items?.length) return;
    const items = deleteState.items;
    setBulkBusy('delete');
    let deleted = 0;
    let failure = null;
    let lockedOut = false;
    for (const file of items) {
      try {
        await api.deleteLockerFile(file.id, token);
        deleted += 1;
      } catch (err) {
        failure = err;
        if (handleLockerError(err)) lockedOut = true;
        break;
      }
    }
    setDeleteState(null);
    setPreview(null);
    setSelected(new Set());
    await loadFiles();
    if (deleted > 0) notifyChanged();
    if (lockedOut) toast.error('Locker locked.');
    else if (failure) toast.error(failure.message);
    else {
      toast.success(deleted === 1 ? 'File deleted.' : `${deleted} files deleted permanently.`);
    }
    setBulkBusy('');
  };

  const handleSelect = (file, event) => {
    const additive = Boolean(event?.ctrlKey || event?.metaKey || event?.shiftKey);
    setSelected((current) => {
      const next = additive ? new Set(current) : new Set();
      if (additive && current.has(file.id)) next.delete(file.id);
      else next.add(file.id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    setSelected((current) =>
      current.size === visibleFiles.length ? new Set() : new Set(visibleFiles.map((file) => file.id)),
    );
  };

  const bulkDownload = () => {
    if (!selectedFiles.length) return;
    selectedFiles.forEach((file, index) => {
      window.setTimeout(() => triggerDownload(file, token), index * 120);
    });
    toast.success(
      selectedFiles.length === 1 ? 'Preparing your download…' : `Preparing ${selectedFiles.length} downloads…`,
    );
  };

  const bulkMoveOut = async () => {
    if (!selectedFiles.length || bulkBusy) return;
    const items = selectedFiles;
    setBulkBusy('move');
    let moved = 0;
    let failure = null;
    let lockedOut = false;
    for (const file of items) {
      try {
        await api.restoreLockerFile(file.id, null, token);
        moved += 1;
      } catch (err) {
        failure = err;
        if (handleLockerError(err)) lockedOut = true;
        break;
      }
    }
    setPreview(null);
    setSelected(new Set());
    await loadFiles();
    if (moved > 0) notifyChanged();
    if (lockedOut) toast.error('Locker locked.');
    else if (failure) toast.error(failure.message);
    else {
      toast.success(
        moved === 1 ? 'Moved 1 file to its library folder.' : `Moved ${moved} files to their library folders.`,
      );
    }
    setBulkBusy('');
  };

  const startLock = () => {
    setLocking(true);
    window.setTimeout(() => {
      lock();
      setFiles([]);
      setSelected(new Set());
      setPreview(null);
      setLocking(false);
    }, 480);
  };

  const menuFor = (file) => [
    { label: 'Preview', icon: <ImageIcon size={16} />, onClick: () => setPreview(file) },
    { label: 'Download', icon: <Download size={16} />, onClick: () => triggerDownload(file, token) },
    { label: 'Rename', icon: <Pencil size={16} />, onClick: () => setRenameTarget(file) },
    {
      label: 'Move to library',
      icon: <FolderInput size={16} />,
      onClick: () => moveOut(file),
      disabled: busyId === file.id,
    },
    { separator: true },
    {
      label: 'Delete permanently',
      icon: <Trash2 size={16} />,
      danger: true,
      onClick: () => askDelete(file),
    },
  ];

  const ActiveCategoryIcon = activeCategory.icon;

  return (
    <div className="page locker-page">
      <section className={`locker-hero ${locking ? 'is-locking' : ''} ${unlocking ? 'is-unlocking' : ''}`}>
        <span className="locker-hero__glow" aria-hidden="true" />
        <span className="locker-hero__icon">
          {locking ? <Lock size={30} /> : token ? <Unlock size={30} /> : <LockKeyhole size={30} />}
        </span>
        <div className="locker-hero__copy">
          <p className="locker-hero__eyebrow">
            <ShieldCheck size={13} /> Protected folder
          </p>
          <h1 className="locker-hero__title">Locker</h1>
          <p className="locker-hero__meta">
            {token ? (
              <>
                <AnimatedNumber value={status?.count ?? files.length} /> protected item
                {Number(status?.count ?? files.length) === 1 ? '' : 's'} ·{' '}
                <AnimatedBytes value={status?.sizeBytes || 0} /> encrypted at rest
              </>
            ) : (
              'Unlock with your PIN to view and save private files.'
            )}
          </p>
        </div>
        <div className="locker-hero__actions">
          {token ? (
            <>
              <button type="button" className="btn btn--primary" onClick={startUpload}>
                <UploadCloud size={16} /> Upload
              </button>
              <button
                type="button"
                className="btn btn--ghost"
                onClick={rescanVault}
                disabled={rescanning || loading}
                title="Index encrypted files already saved in the vault folder"
              >
                {rescanning ? <Loader2 size={16} className="spin" /> : <RefreshCw size={16} />} Update
              </button>
              <button type="button" className="btn btn--ghost" onClick={startLock} disabled={locking}>
                {locking ? <Loader2 size={16} className="spin" /> : <Lock size={16} />} Lock
              </button>
            </>
          ) : (
            <button type="button" className="btn btn--primary" onClick={() => ensureUnlocked()}>
              <Unlock size={16} /> Unlock Locker
            </button>
          )}
        </div>
      </section>

      {!token ? (
        <div className="locker-gate">
          <span className={`locker-gate__icon ${unlocking ? 'is-unlocking' : ''}`}>
            <LockKeyhole size={30} />
          </span>
          <h2>Locker is locked</h2>
          <p>Files saved here are encrypted and stay hidden from My Files and the drop folder.</p>
          <button type="button" className="btn btn--primary" onClick={() => ensureUnlocked()}>
            <Unlock size={16} /> Enter PIN
          </button>
        </div>
      ) : (
        <>
          {error && (
            <div className="browser__error" role="alert">
              <p>{error}</p>
              <button type="button" className="btn btn--ghost btn--sm" onClick={loadFiles}>
                Try again
              </button>
            </div>
          )}
          {loading && !error && (
            <div className="browser__loading-list">
              <span className="skeleton-row" />
              <span className="skeleton-row" />
              <span className="skeleton-row" />
            </div>
          )}
          {!loading && !error && (
            <>
              <div className="locker-toolbar">
                <div className="locker-categories" role="tablist" aria-label="Locker categories">
                  {categoryRows.map((entry) => {
                    const Icon = entry.icon;
                    return (
                      <button
                        key={entry.value}
                        type="button"
                        role="tab"
                        aria-selected={category === entry.value}
                        className={`locker-category ${category === entry.value ? 'is-active' : ''}`}
                        onClick={() => setCategory(entry.value)}
                      >
                        <Icon size={14} />
                        <span>{entry.label}</span>
                        <small>{entry.count}</small>
                      </button>
                    );
                  })}
                </div>
                <div className="locker-toolbar__actions">
                  <button type="button" className="chip" onClick={toggleSelectAll} disabled={!visibleFiles.length}>
                    {selected.size === visibleFiles.length && visibleFiles.length ? 'Clear' : 'Select all'}
                  </button>
                  <div className="view-toggle" role="group" aria-label="Locker view">
                    <button
                      type="button"
                      className={`view-toggle__btn ${view === 'grid' ? 'is-active' : ''}`}
                      onClick={() => setView('grid')}
                      aria-label="Grid view"
                      title="Grid view"
                    >
                      <LayoutGrid size={16} />
                    </button>
                    <button
                      type="button"
                      className={`view-toggle__btn ${view === 'list' ? 'is-active' : ''}`}
                      onClick={() => setView('list')}
                      aria-label="List view"
                      title="List view"
                    >
                      <List size={16} />
                    </button>
                  </div>
                </div>
              </div>

              {selected.size > 0 && (
                <div className="selection-bar locker-selection">
                  <span className="selection-bar__count">{selected.size} selected</span>
                  <button type="button" className="btn btn--ghost btn--sm" onClick={bulkDownload}>
                    <Download size={15} /> Download
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={bulkMoveOut}
                    disabled={Boolean(bulkBusy)}
                  >
                    {bulkBusy === 'move' ? <Loader2 size={15} className="spin" /> : <FolderInput size={15} />} Move to
                    library
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm btn--danger-text"
                    onClick={askBulkDelete}
                    disabled={Boolean(bulkBusy)}
                  >
                    <Trash2 size={15} /> Delete
                  </button>
                  <button
                    type="button"
                    className="icon-btn icon-btn--sm"
                    onClick={() => setSelected(new Set())}
                    aria-label="Clear selection"
                  >
                    <X size={16} />
                  </button>
                </div>
              )}

              <FileGrid
                key={`${view}-${category}`}
                items={visibleFiles}
                view={view}
                selected={selected}
                onSelect={handleSelect}
                onOpen={(file) => setPreview(file)}
                menuFor={menuFor}
                previewToken={token}
                emptyState={
                  files.length ? (
                    <div className="locker-gate locker-gate--empty">
                      <span className="locker-gate__icon">
                        <ActiveCategoryIcon size={26} />
                      </span>
                      <h2>No {activeCategory.label.toLowerCase()} yet</h2>
                      <p>Choose another category, upload a file, or move one in from My Files.</p>
                    </div>
                  ) : (
                    <div className="locker-gate locker-gate--empty">
                      <span className="locker-gate__icon">
                        <LockKeyhole size={26} />
                      </span>
                      <h2>No protected files</h2>
                      <p>Upload here, or use “Move to Locker” on any file.</p>
                      <button type="button" className="btn btn--primary" onClick={startUpload}>
                        <UploadCloud size={16} /> Upload files
                      </button>
                    </div>
                  )
                }
              />
            </>
          )}
        </>
      )}

      <PreviewModal
        open={Boolean(preview)}
        file={preview}
        lockerToken={token}
        onClose={() => setPreview(null)}
        onRename={(file) => setRenameTarget(file)}
        onDelete={(file) => {
          askDelete(file);
          setPreview(null);
        }}
      />

      <PromptDialog
        open={Boolean(renameTarget)}
        title="Rename protected file"
        description="Give this file its real name so it is easy to find after it leaves the Locker."
        label="File name"
        placeholder="e.g. holiday-photo.jpg"
        confirmLabel="Rename"
        busy={renameBusy}
        maxLength={160}
        initialValue={renameTarget?.name || ''}
        onSubmit={submitRename}
        onClose={() => {
          if (!renameBusy) setRenameTarget(null);
        }}
      />

      <ConfirmDialog
        open={Boolean(deleteState)}
        title={
          deleteState?.bulk
            ? `Delete ${deleteState.items.length} protected files permanently?`
            : `Delete “${deleteState?.items?.[0]?.name || ''}” permanently?`
        }
        description="Protected files are deleted immediately and cannot be restored from Trash."
        confirmLabel="Delete permanently"
        busy={Boolean(bulkBusy)}
        onConfirm={confirmDelete}
        onClose={() => {
          if (!bulkBusy) setDeleteState(null);
        }}
      />
    </div>
  );
}
