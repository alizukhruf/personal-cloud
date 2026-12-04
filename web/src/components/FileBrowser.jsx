import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowDownAZ,
  ArrowDownWideNarrow,
  ArrowUpDown,
  ArrowUpNarrowWide,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  Clock3,
  Copy,
  Download,
  Eye,
  FileText,
  FolderInput,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Home,
  Image as ImageIcon,
  LayoutGrid,
  List,
  LockKeyhole,
  Music,
  Pencil,
  Search as SearchIcon,
  Star,
  Trash2,
  UploadCloud,
  Video,
  X,
} from 'lucide-react';
import { api, downloadZip } from '../lib/api.js';
import { monthDayGroup } from '../lib/format.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useLocker } from '../context/LockerContext.jsx';
import { useRefresh } from '../context/RefreshContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { AnimatedBytes, AnimatedPlural } from './AnimatedNumber.jsx';
import { PageHeader } from './PageHeader.jsx';
import { FileGrid } from './FileGrid.jsx';
import { EmptyState } from './EmptyState.jsx';
import { Menu } from './Menu.jsx';
import { ConfirmDialog, PromptDialog } from './Modal.jsx';
import { MoveDialog } from './MoveDialog.jsx';
import { PreviewModal } from './PreviewModal.jsx';
import { useUpload } from './UploadProvider.jsx';

function triggerDownload(file) {
  const link = document.createElement('a');
  link.href = api.downloadUrl(file.id);
  link.download = file.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

const KIND_VIEWS = {
  image: { title: 'Photos', singular: 'photo', plural: 'photos', icon: ImageIcon },
  video: { title: 'Videos', singular: 'video', plural: 'videos', icon: Video },
  document: { title: 'Documents', singular: 'document', plural: 'documents', icon: FileText },
  audio: { title: 'Audio', singular: 'track', plural: 'tracks', icon: Music },
};

const SORT_OPTIONS = [
  { value: 'name', label: 'Name', icon: ArrowDownAZ },
  { value: 'modified', label: 'Modified', icon: Clock3 },
  { value: 'size', label: 'Size', icon: HardDrive },
  { value: 'type', label: 'Type', icon: FileText },
];

export function FileBrowser({ mode = 'browse', folderId = null, query = {} }) {
  const navigate = useNavigate();
  const { settings } = useAuth();
  const { version, notifyChanged } = useRefresh();
  const { ensureUnlocked, handleLockerError, lock: lockLocker } = useLocker();
  const toast = useToast();
  const { addFiles, openUpload } = useUpload();

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(() => new Set());
  const [preview, setPreview] = useState(null);
  const [renameTarget, setRenameTarget] = useState(null);
  const [renameBusy, setRenameBusy] = useState(false);
  const [deleteState, setDeleteState] = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [moveTarget, setMoveTarget] = useState(null);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [folderBusy, setFolderBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [view, setView] = useState(() => {
    try {
      return localStorage.getItem('mpc:view') || settings?.defaultView || 'grid';
    } catch {
      return 'grid';
    }
  });
  const [sort, setSort] = useState('name');
  const [order, setOrder] = useState('asc');
  const [groupByDate, setGroupByDate] = useState(() => {
    try {
      return localStorage.getItem('mpc:groupByDate') === '1';
    } catch {
      return false;
    }
  });

  const queryKey = JSON.stringify(query || {});
  const skip = mode === 'search' && !query?.q;

  useEffect(() => {
    if (skip) {
      setLoading(false);
      setData(null);
      return undefined;
    }
    let active = true;
    setLoading(true);
    setError('');
    api
      .browse({ ...query, folder_id: folderId || undefined, limit: 200 })
      .then((result) => {
        if (!active) return;
        setData(result);
        setSelected(new Set());
      })
      .catch((err) => {
        if (!active) return;
        setError(err.message);
        setData(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, folderId, queryKey, version, skip]);

  useEffect(() => {
    try {
      localStorage.setItem('mpc:view', view);
    } catch {
      /* storage disabled */
    }
  }, [view]);

  useEffect(() => {
    try {
      localStorage.setItem('mpc:groupByDate', groupByDate ? '1' : '0');
    } catch {
      /* storage disabled */
    }
  }, [groupByDate]);

  useEffect(() => {
    if (!preview || !data) return;
    const fresh = data.files.find((file) => file.id === preview.id);
    if (fresh && fresh !== preview) setPreview(fresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const folders = useMemo(
    () =>
      [...(data?.folders || [])].sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }),
      ),
    [data],
  );

  const files = useMemo(() => {
    const list = [...(data?.files || [])];
    const dir = order === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      if (sort === 'modified') return (new Date(a.updatedAt) - new Date(b.updatedAt)) * dir;
      if (sort === 'size') return (a.size - b.size) * dir;
      if (sort === 'type') return String(a.ext || '').localeCompare(String(b.ext || '')) * dir;
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }) * dir;
    });
    return list;
  }, [data, sort, order]);

  const items = useMemo(() => [...folders, ...files], [folders, files]);
  const fileGroups = useMemo(() => {
    if (!groupByDate || !files.length) return null;
    const buckets = new Map();
    for (const file of files) {
      const iso = file.updatedAt || file.createdAt;
      const parsed = iso ? new Date(iso) : null;
      const valid = parsed && !Number.isNaN(parsed.getTime());
      const day = valid ? `${parsed.getFullYear()}-${parsed.getMonth()}-${parsed.getDate()}` : 'unknown';
      if (!buckets.has(day)) {
        buckets.set(day, {
          key: day,
          label: valid ? monthDayGroup(iso) : 'Undated',
          date: valid ? parsed.getTime() : 0,
          items: [],
        });
      }
      buckets.get(day).items.push(file);
    }
    return [...buckets.values()].sort((a, b) => b.date - a.date);
  }, [files, groupByDate]);
  const selectedItems = useMemo(() => items.filter((item) => selected.has(item.id)), [items, selected]);
  const totalSize = files.reduce((sum, file) => sum + Number(file.size || 0), 0);

  const patchItem = (id, changes) => {
    setData((current) =>
      current
        ? {
            ...current,
            files: current.files.map((file) => (file.id === id ? { ...file, ...changes } : file)),
            folders: current.folders.map((folder) => (folder.id === id ? { ...folder, ...changes } : folder)),
          }
        : current,
    );
    setPreview((current) => (current && current.id === id ? { ...current, ...changes } : current));
    setRenameTarget((current) => (current && current.id === id ? { ...current, ...changes } : current));
  };

  const handleSelect = (item, event) => {
    const additive = Boolean(event?.ctrlKey || event?.metaKey || event?.shiftKey);
    setSelected((current) => {
      const next = additive ? new Set(current) : new Set();
      if (additive && current.has(item.id)) next.delete(item.id);
      else next.add(item.id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    setSelected((current) => (current.size === items.length ? new Set() : new Set(items.map((item) => item.id))));
  };

  const openItem = (item) => {
    if (item.type === 'folder') navigate(`/folder/${item.id}`);
    else setPreview(item);
  };

  const toggleStar = async (item) => {
    try {
      const next = !item.starred;
      if (item.type === 'folder') await api.updateFolder(item.id, { starred: next });
      else await api.updateFile(item.id, { starred: next });
      patchItem(item.id, { starred: next });
      notifyChanged();
    } catch (err) {
      toast.error(err.message);
    }
  };

  const submitRename = async (name) => {
    if (!renameTarget) return;
    setRenameBusy(true);
    try {
      const result =
        renameTarget.type === 'folder'
          ? await api.updateFolder(renameTarget.id, { name })
          : await api.updateFile(renameTarget.id, { name });
      toast.success(result.message || 'Renamed.');
      setRenameTarget(null);
      setPreview(null);
      notifyChanged();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setRenameBusy(false);
    }
  };

  const askDelete = (item) => setDeleteState({ items: [item], bulk: false });
  const askBulkDelete = () => setDeleteState({ items: selectedItems, bulk: true });

  const confirmDelete = async () => {
    if (!deleteState || !deleteState.items.length) return;
    setDeleteBusy(true);
    try {
      if (!deleteState.bulk) {
        const item = deleteState.items[0];
        const result = item.type === 'folder' ? await api.trashFolder(item.id) : await api.trashFile(item.id);
        toast.success(result.message || 'Moved to Trash.');
      } else {
        const fileIds = deleteState.items.filter((item) => item.type === 'file').map((item) => item.id);
        const folderIds = deleteState.items.filter((item) => item.type === 'folder').map((item) => item.id);
        if (fileIds.length) await api.bulkFiles('trash', fileIds);
        if (folderIds.length) await api.bulkFolders('trash', folderIds);
        toast.success(`${deleteState.items.length} items moved to Trash.`);
      }
      setDeleteState(null);
      setSelected(new Set());
      setPreview(null);
      notifyChanged();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setDeleteBusy(false);
    }
  };

  const createFolder = async (name) => {
    setFolderBusy(true);
    try {
      const result = await api.createFolder(name, folderId || null);
      toast.success(result.message || 'Folder created.');
      setCreatingFolder(false);
      notifyChanged();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setFolderBusy(false);
    }
  };

  const copyItem = async (item) => {
    try {
      const result = await api.copyFile(item.id);
      toast.success(result.message || 'Copy created.');
      notifyChanged();
    } catch (err) {
      toast.error(err.message);
    }
  };

  const moveToLocker = async (item) => {
    try {
      const token = await ensureUnlocked();
      if (!token) return;
      const result = await api.moveToLocker([item.id], token);
      toast.success(result.message || 'Moved to Locker.');
      setPreview(null);
      setSelected(new Set());
      notifyChanged();
    } catch (err) {
      if (handleLockerError(err)) toast.error('Locker locked.');
      else toast.error(err.message);
    } finally {
      lockLocker();
    }
  };

  const bulkStar = async (starred) => {
    const fileIds = selectedItems.filter((item) => item.type === 'file').map((item) => item.id);
    const folderIds = selectedItems.filter((item) => item.type === 'folder').map((item) => item.id);
    try {
      if (fileIds.length) await api.bulkFiles(starred ? 'star' : 'unstar', fileIds);
      if (folderIds.length) await api.bulkFolders(starred ? 'star' : 'unstar', folderIds);
      toast.success(starred ? 'Added selection to Starred.' : 'Removed selection from Starred.');
      setSelected(new Set());
      notifyChanged();
    } catch (err) {
      toast.error(err.message);
    }
  };

  const bulkDownload = async () => {
    const ids = selectedItems.filter((item) => item.type === 'file').map((item) => item.id);
    if (!ids.length) {
      toast.info('Select at least one file to download. Folders must be downloaded one at a time.');
      return;
    }
    try {
      await downloadZip(ids, `Personal Cloud - ${ids.length} files.zip`);
      toast.success('Preparing your ZIP download…');
    } catch (err) {
      toast.error(err.message);
    }
  };

  const handleDrop = (event) => {
    event.preventDefault();
    setDragging(false);
    if (mode !== 'browse') return;
    const dropped = Array.from(event.dataTransfer?.files || []);
    if (dropped.length) addFiles(dropped, folderId || null, data?.folder?.name || 'My Files');
  };

  const menuFor = (item) => [
    item.type === 'file' && { label: 'Preview', icon: <Eye size={16} />, onClick: () => setPreview(item) },
    item.type === 'folder' && { label: 'Open folder', icon: <FolderOpen size={16} />, onClick: () => openItem(item) },
    item.type === 'file' && { label: 'Download', icon: <Download size={16} />, onClick: () => triggerDownload(item) },
    {
      label: item.starred ? 'Remove from Starred' : 'Add to Starred',
      icon: <Star size={16} />,
      onClick: () => toggleStar(item),
    },
    { separator: true },
    { label: 'Rename', icon: <Pencil size={16} />, onClick: () => setRenameTarget(item) },
    { label: 'Move to…', icon: <FolderInput size={16} />, onClick: () => setMoveTarget(item) },
    item.type === 'file' && {
      label: 'Move to Locker',
      icon: <LockKeyhole size={16} />,
      onClick: () => moveToLocker(item),
    },
    item.type === 'file' && { label: 'Duplicate', icon: <Copy size={16} />, onClick: () => copyItem(item) },
    { separator: true },
    { label: 'Move to Trash', icon: <Trash2 size={16} />, danger: true, onClick: () => askDelete(item) },
  ];

  const previewIndex = preview ? files.findIndex((file) => file.id === preview.id) : -1;
  const goToPreview = (delta) => {
    const next = files[previewIndex + delta];
    if (next) setPreview(next);
  };

  const isBrowse = mode === 'browse';
  const isKindView = mode === 'kind';
  const sortLabel = SORT_OPTIONS.find((option) => option.value === sort)?.label || 'Name';
  const kindView = isKindView ? KIND_VIEWS[query?.kind] || KIND_VIEWS.image : null;
  const KindIcon = kindView?.icon;
  const heading =
    mode === 'search'
      ? {
          eyebrow: 'Search',
          title: query?.q ? `Results for “${query.q}”` : 'Search your cloud',
          description: query?.q ? (
            <>
              <AnimatedPlural count={folders.length} singular="folder" /> ·{' '}
              <AnimatedPlural count={files.length} singular="file" /> matched
            </>
          ) : (
            'Use the search bar above to find files and folders by name.'
          ),
        }
      : mode === 'starred'
        ? {
            eyebrow: 'Workspace',
            title: 'Favorites',
            description: 'Everything you have marked for quick access.',
          }
        : mode === 'recent'
          ? {
              eyebrow: 'Workspace',
              title: 'Recent Files',
              description: loading ? (
                'Loading your files…'
              ) : (
                <>
                  <AnimatedPlural count={files.length} singular="file" /> recently opened or updated
                </>
              ),
            }
          : isKindView
            ? {
                eyebrow: 'Library',
                title: kindView.title,
                description: loading ? (
                  'Loading your files…'
                ) : (
                  <>
                    <AnimatedPlural count={files.length} singular={kindView.singular} /> ·{' '}
                    <AnimatedBytes value={totalSize} /> across My Files
                  </>
                ),
              }
            : {
                eyebrow: 'Workspace',
                title: data?.folder?.name || 'All Files',
                description: loading ? (
                  'Loading your files…'
                ) : (
                  <>
                    <AnimatedPlural count={folders.length} singular="folder" /> ·{' '}
                    <AnimatedPlural count={files.length} singular="file" /> · <AnimatedBytes value={totalSize} />
                  </>
                ),
              };

  return (
    <div
      className={`browser ${dragging ? 'is-dragging' : ''}`}
      onDragOver={(event) => {
        if (mode !== 'browse') return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        setDragging(false);
      }}
      onDrop={handleDrop}
    >
      {isKindView ? (
        <header className={`library-hero library-hero--${query?.kind || 'image'}`}>
          <span className="library-hero__art" aria-hidden="true" />
          <div className="library-hero__body">
            <span className={`library-hero__icon library-hero__icon--${query?.kind || 'image'}`}>
              <KindIcon size={30} strokeWidth={1.7} />
            </span>
            <div className="library-hero__copy">
              <p className="library-hero__eyebrow">
                <span>Library</span>
                <i aria-hidden="true" />
              </p>
              <h1 className="library-hero__title">{kindView.title}</h1>
              <p className="library-hero__meta">
                {loading ? (
                  'Loading your files…'
                ) : (
                  <>
                    <AnimatedPlural count={files.length} singular={kindView.singular} /> ·{' '}
                    <AnimatedBytes value={totalSize} /> across My Files
                  </>
                )}
              </p>
            </div>
          </div>
          <div className="library-hero__actions">
            <button type="button" className="btn btn--primary" onClick={() => openUpload(null, 'My Files')}>
              <UploadCloud size={16} /> Upload files
            </button>
          </div>
        </header>
      ) : (
        <PageHeader
          eyebrow={heading.eyebrow}
          title={heading.title}
          description={heading.description}
          actions={
            isBrowse ? (
              <>
                <button type="button" className="btn btn--ghost" onClick={() => setCreatingFolder(true)}>
                  <FolderPlus size={16} /> New folder
                </button>
                <button
                  type="button"
                  className="btn btn--primary"
                  onClick={() => openUpload(folderId || null, data?.folder?.name || 'My Files')}
                >
                  <UploadCloud size={16} /> Upload
                </button>
              </>
            ) : mode === 'recent' ? (
              <button type="button" className="btn btn--primary" onClick={() => openUpload(null, 'My Files')}>
                <UploadCloud size={16} /> Upload files
              </button>
            ) : null
          }
        />
      )}

      {isBrowse && data?.breadcrumb?.length > 0 && (
        <nav className="breadcrumb" aria-label="Breadcrumb">
          {data.breadcrumb.map((crumb, index) => {
            const last = index === data.breadcrumb.length - 1;
            return (
              <span key={crumb.id || 'root'} className="breadcrumb__item">
                {index > 0 && <ChevronRight size={13} className="breadcrumb__sep" aria-hidden="true" />}
                {last ? (
                  <span className="breadcrumb__current" aria-current="page">
                    {index === 0 ? <Home size={13} /> : null}
                    {crumb.name}
                  </span>
                ) : (
                  <button
                    type="button"
                    className="breadcrumb__link"
                    onClick={() => navigate(crumb.id ? `/folder/${crumb.id}` : '/files')}
                  >
                    {index === 0 ? <Home size={13} /> : null}
                    {crumb.name}
                  </button>
                )}
              </span>
            );
          })}
        </nav>
      )}

      <div className="browser__toolbar">
        <div className="browser__toolbar-left">
          {selected.size > 0 ? (
            <div className="selection-bar">
              <span className="selection-bar__count">{selected.size} selected</span>
              <button type="button" className="btn btn--ghost btn--sm" onClick={bulkDownload}>
                <Download size={15} /> Download
              </button>
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => bulkStar(true)}>
                <Star size={15} /> Star
              </button>
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => bulkStar(false)}>
                Unstar
              </button>
              <button type="button" className="btn btn--ghost btn--sm btn--danger-text" onClick={askBulkDelete}>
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
          ) : (
            <div className="browser__sort">
              <Menu
                align="start"
                className="sort-menu"
                buttonClassName="sort-btn"
                label={`Sort by ${sortLabel}`}
                trigger={
                  <span className="sort-btn__inner">
                    <ArrowUpDown size={14} aria-hidden="true" />
                    <span className="sort-btn__value">{sortLabel}</span>
                    <ChevronDown size={13} aria-hidden="true" />
                  </span>
                }
                items={SORT_OPTIONS.map((option) => {
                  const Icon = option.icon;
                  return {
                    label: option.label,
                    icon: <Icon size={15} />,
                    active: option.value === sort,
                    onClick: () => setSort(option.value),
                  };
                })}
              />
              <button
                type="button"
                className="chip chip--icon"
                onClick={() => setOrder((current) => (current === 'asc' ? 'desc' : 'asc'))}
                title={
                  order === 'asc'
                    ? 'Sorted ascending — click for descending'
                    : 'Sorted descending — click for ascending'
                }
                aria-label={order === 'asc' ? 'Sort ascending' : 'Sort descending'}
                aria-pressed={order === 'desc'}
              >
                {order === 'asc' ? <ArrowUpNarrowWide size={15} /> : <ArrowDownWideNarrow size={15} />}
              </button>
            </div>
          )}
        </div>

        <div className="browser__toolbar-right">
          <button
            type="button"
            className={`chip chip--group ${groupByDate ? 'is-active' : ''}`}
            onClick={() => setGroupByDate((current) => !current)}
            aria-pressed={groupByDate}
            title={groupByDate ? 'Stop grouping by date' : 'Group files by date'}
          >
            <CalendarDays size={14} /> <span>{groupByDate ? 'Grouped by date' : 'Group by date'}</span>
          </button>
          <button
            type="button"
            className="chip"
            onClick={toggleSelectAll}
            disabled={!items.length}
            title={selected.size === items.length && items.length ? 'Clear selection' : 'Select all'}
          >
            {selected.size === items.length && items.length ? 'Clear' : 'Select all'}
          </button>
          <div className="view-toggle" role="group" aria-label="View mode">
            <button
              type="button"
              className={`view-toggle__btn ${view === 'grid' ? 'is-active' : ''}`}
              onClick={() => setView('grid')}
              aria-pressed={view === 'grid'}
              title="Grid view"
              aria-label="Grid view"
            >
              <LayoutGrid size={16} />
            </button>
            <button
              type="button"
              className={`view-toggle__btn ${view === 'list' ? 'is-active' : ''}`}
              onClick={() => setView('list')}
              aria-pressed={view === 'list'}
              title="List view"
              aria-label="List view"
            >
              <List size={16} />
            </button>
          </div>
        </div>
      </div>
      {error && (
        <div className="browser__error" role="alert">
          <p>{error}</p>
          <button type="button" className="btn btn--ghost btn--sm" onClick={notifyChanged}>
            Try again
          </button>
        </div>
      )}

      {loading && !error && (
        <div className={view === 'grid' ? 'file-grid' : 'browser__loading-list'} aria-label="Loading files">
          {Array.from({ length: view === 'grid' ? 8 : 6 }).map((_, index) => (
            <div key={index} className={view === 'grid' ? 'item-card skeleton-card' : 'skeleton-row'} />
          ))}
        </div>
      )}

      {!loading && !error && (
        <FileGrid
          key={`${mode}-${folderId || 'root'}-${queryKey}-${view}-${groupByDate ? 'grouped' : 'flat'}`}
          items={groupByDate ? folders : items}
          groups={fileGroups}
          view={view}
          selected={selected}
          onSelect={handleSelect}
          onOpen={openItem}
          menuFor={menuFor}
          emptyState={
            skip ? (
              <EmptyState
                icon={<SearchIcon size={26} />}
                title="Search your cloud"
                description="Type in the search bar at the top of the page to find files and folders by name."
              />
            ) : isBrowse ? (
              <EmptyState
                icon={<FolderOpen size={26} />}
                title="This folder is empty"
                description="Drop files anywhere on this page, or use the buttons below to get started."
                action={
                  <button
                    type="button"
                    className="btn btn--primary"
                    onClick={() => openUpload(folderId || null, data?.folder?.name || 'My Files')}
                  >
                    <UploadCloud size={16} /> Upload files
                  </button>
                }
                secondaryAction={
                  <button type="button" className="btn btn--ghost" onClick={() => setCreatingFolder(true)}>
                    <FolderPlus size={16} /> New folder
                  </button>
                }
              />
            ) : isKindView ? (
              <EmptyState
                icon={<KindIcon size={26} />}
                title={`No ${kindView.plural} yet`}
                description={`Upload ${kindView.plural} from Home or My Files and they will be filed automatically.`}
                action={
                  <button type="button" className="btn btn--primary" onClick={() => openUpload(null, 'My Files')}>
                    <UploadCloud size={16} /> Upload files
                  </button>
                }
              />
            ) : mode === 'recent' ? (
              <EmptyState
                icon={<Clock3 size={26} />}
                title="No recent files yet"
                description="Open, upload or update a file and it will appear here for quick access."
                action={
                  <button type="button" className="btn btn--primary" onClick={() => openUpload(null, 'My Files')}>
                    <UploadCloud size={16} /> Upload files
                  </button>
                }
              />
            ) : mode === 'starred' ? (
              <EmptyState
                icon={<Star size={26} />}
                title="Nothing starred yet"
                description="Open the actions menu on any file or folder and choose “Add to Starred” to pin it here."
              />
            ) : (
              <EmptyState
                icon={<SearchIcon size={26} />}
                title="No matches found"
                description="Try a different name or check the spelling of your search."
              />
            )
          }
        />
      )}

      {dragging && mode === 'browse' && (
        <div className="drop-overlay">
          <UploadCloud size={34} />
          <p>Drop files to upload to “{data?.folder?.name || 'My Files'}”</p>
        </div>
      )}

      <PreviewModal
        open={Boolean(preview)}
        file={preview}
        onClose={() => setPreview(null)}
        onStar={toggleStar}
        onRename={(file) => {
          setRenameTarget(file);
          setPreview(null);
        }}
        onDelete={(file) => {
          askDelete(file);
          setPreview(null);
        }}
        onNavigate={goToPreview}
        hasPrev={previewIndex > 0}
        hasNext={previewIndex >= 0 && previewIndex < files.length - 1}
      />

      <PromptDialog
        open={Boolean(renameTarget)}
        title="Rename"
        label={renameTarget?.type === 'folder' ? 'Folder name' : 'File name'}
        initialValue={renameTarget?.name || ''}
        confirmLabel="Rename"
        busy={renameBusy}
        onSubmit={submitRename}
        onClose={() => setRenameTarget(null)}
      />

      <PromptDialog
        open={creatingFolder}
        title="New folder"
        label="Folder name"
        placeholder="e.g. Documents"
        confirmLabel="Create folder"
        busy={folderBusy}
        onSubmit={createFolder}
        onClose={() => setCreatingFolder(false)}
      />

      <ConfirmDialog
        open={Boolean(deleteState)}
        title={
          deleteState?.bulk
            ? `Move ${deleteState.items.length} items to Trash?`
            : `Move “${deleteState?.items?.[0]?.name || ''}” to Trash?`
        }
        description="You can restore it later from the Trash page."
        confirmLabel="Move to Trash"
        busy={deleteBusy}
        onConfirm={confirmDelete}
        onClose={() => setDeleteState(null)}
      />

      <MoveDialog
        open={Boolean(moveTarget)}
        item={moveTarget}
        onClose={() => setMoveTarget(null)}
        onMoved={notifyChanged}
      />
    </div>
  );
}
