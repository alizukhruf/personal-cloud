import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  ChevronDown,
  Clock3,
  FileText,
  Filter,
  FolderPlus,
  Image as ImageIcon,
  Info,
  LockKeyhole,
  Music,
  NotebookPen,
  Plus,
  RefreshCw,
  Sparkles,
  TrendingUp,
  UploadCloud,
  Video,
} from 'lucide-react';
import { api } from '../lib/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useLocker } from '../context/LockerContext.jsx';
import { useRefresh } from '../context/RefreshContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { useUpload } from '../components/UploadProvider.jsx';
import { AnimatedBytes, AnimatedPlural } from '../components/AnimatedNumber.jsx';
import { Typewriter } from '../components/Typewriter.jsx';
import { PromptDialog } from '../components/Modal.jsx';
import { Menu } from '../components/Menu.jsx';
import { PreviewModal } from '../components/PreviewModal.jsx';
import { FolderIcon } from '../components/FolderIcon.jsx';

/**
 * How the auto-created library folders are drawn on the dashboard. Custom
 * folders fall back to a neutral folder tile.
 */
const FOLDER_LOOKS = {
  photos: { icon: ImageIcon, tone: 'silver', unit: 'photo' },
  videos: { icon: Video, tone: 'silver', unit: 'video' },
  documents: { icon: FileText, tone: 'silver', unit: 'file' },
  audio: { icon: Music, tone: 'silver', unit: 'track' },
};
const LIBRARY_FOLDER_FALLBACK = { icon: FolderIcon, tone: 'folder', unit: 'item' };

const LIBRARY_FILTERS = [
  { value: 'size', label: 'Largest first', icon: TrendingUp },
  { value: 'count', label: 'Most files', icon: FolderIcon },
  { value: 'name', label: 'Name A–Z', icon: Filter },
];

// Gallery tiles use the gradient set from the reference board so placeholder
// photos still look like the finished design.
const GALLERY_TONES = ['blue', 'amber', 'sky', 'teal'];

// The gallery fills a fixed three-per-row grid, so empty positions become
// "Add photo" slots instead of leaving holes in the card.
const GALLERY_SLOTS = 9;

export function Dashboard() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { ensureUnlocked } = useLocker();
  const { version, notifyChanged } = useRefresh();
  const { openUpload } = useUpload();
  const toast = useToast();

  const [stats, setStats] = useState(null);
  const [error, setError] = useState('');
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [folderBusy, setFolderBusy] = useState(false);
  const [libraryFilter, setLibraryFilter] = useState('size');
  const [syncing, setSyncing] = useState(false);
  const [lockerAnimating, setLockerAnimating] = useState(false);
  const [typingCycle, setTypingCycle] = useState(0);
  const [previewPhoto, setPreviewPhoto] = useState(null);

  useEffect(() => {
    const timer = window.setInterval(() => setTypingCycle((cycle) => cycle + 1), 15000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let active = true;
    setError('');
    api
      .stats()
      .then((data) => {
        if (active) setStats(data);
      })
      .catch((err) => {
        if (active) setError(err.message);
      });
    return () => {
      active = false;
    };
  }, [version]);

  const storage = stats?.storage || {};
  const counts = stats?.counts || {};
  const photos = useMemo(() => stats?.photos || [], [stats]);
  const fileCount = storage.fileCount || 0;
  const photoCount = counts.image?.count || 0;
  const importFolder = storage.importFolder || 'D:\\MyCloudStorage\\db';

  const library = useMemo(() => {
    const folderRows = (stats?.library?.folders || []).map((folder) => {
      const look = FOLDER_LOOKS[folder.systemKey] || LIBRARY_FOLDER_FALLBACK;
      return {
        key: folder.id,
        label: folder.name,
        icon: look.icon,
        tone: look.tone,
        unit: look.unit,
        to: `/folder/${folder.id}`,
        count: Number(folder.itemCount || 0),
        bytes: Number(folder.bytes || 0),
      };
    });

    // Files that live directly in My Files (no folder) still deserve a row.
    const unfiled = stats?.library?.unfiled || { itemCount: 0, bytes: 0 };
    if (Number(unfiled.itemCount || 0) > 0) {
      folderRows.push({
        key: 'my-files',
        label: 'My Files',
        icon: FolderIcon,
        tone: 'folder',
        unit: 'file',
        to: '/files',
        count: Number(unfiled.itemCount),
        bytes: Number(unfiled.bytes || 0),
      });
    }

    const sorted = [...folderRows].sort((a, b) => {
      if (libraryFilter === 'count') return b.count - a.count;
      if (libraryFilter === 'name') return a.label.localeCompare(b.label);
      return b.bytes - a.bytes;
    });
    const totalBytes = folderRows.reduce((sum, row) => sum + row.bytes, 0);
    return { rows: sorted, totalBytes };
  }, [stats, libraryFilter]);

  const autoFolders = stats?.autoFolders || {};
  const folderLink = (kind, fallback) => {
    const folder = autoFolders[kind];
    return folder?.id ? `/folder/${folder.id}` : fallback;
  };

  const galleryPhotos = photos.slice(0, GALLERY_SLOTS);
  const previewIndex = previewPhoto ? galleryPhotos.findIndex((photo) => photo.id === previewPhoto.id) : -1;
  const movePreview = (delta) => {
    const next = galleryPhotos[previewIndex + delta];
    if (next) setPreviewPhoto(next);
  };
  const userName = user?.displayName || user?.username || 'there';
  const filterLabel = LIBRARY_FILTERS.find((option) => option.value === libraryFilter)?.label || 'Largest first';
  const maxLibraryBytes = Math.max(1, ...library.rows.map((row) => row.bytes));
  const subtitle = fileCount ? (
    <>
      <AnimatedPlural count={fileCount} singular="file" /> and <AnimatedPlural count={photoCount} singular="photo" />{' '}
      saved
    </>
  ) : (
    'Drop files into your D: drive folder and press Update DB'
  );

  const openLocker = async () => {
    setLockerAnimating(true);
    try {
      const token = await ensureUnlocked();
      if (token) window.setTimeout(() => navigate('/locker'), 260);
    } finally {
      window.setTimeout(() => setLockerAnimating(false), 950);
    }
  };

  /**
   * Pulls anything the user dropped into the D:\ import folder into the
   * library (the server moves the files and indexes them in one pass).
   */
  const syncLibrary = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const result = await api.syncImports();
      const total = (result.imported || 0) + (result.indexed || 0);
      if (total > 0) {
        toast.success(result.message || 'DB is updated.');
        notifyChanged();
      } else {
        toast.info(result.message || 'No files to save changes.');
      }
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSyncing(false);
    }
  };

  const submitFolder = async (name) => {
    setFolderBusy(true);
    try {
      const result = await api.createFolder(name, null);
      toast.success(result.message || 'Folder created.');
      setCreatingFolder(false);
      notifyChanged();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setFolderBusy(false);
    }
  };

  return (
    <div className="dashboard dashboard--home">
      {error && (
        <div className="notice">
          <Info size={16} />
          <p>{error}</p>
        </div>
      )}

      <div className="dash-panels">
        <section className="dash-hero">
          <div className="dash-hero__copy">
            <p className="dash-hero__eyebrow">
              <span className="dash-hero__online-dot" aria-hidden="true" />
              <span>Private cloud online</span>
            </p>
            <h1 className="dash-hero__title" aria-label={`Welcome Back, ${userName}`}>
              <span className="dash-hero__title-line">
                <Typewriter text="Welcome Back," cycle={typingCycle} speed={105} />
              </span>
              <span className="dash-hero__name">
                <Typewriter text={userName} cycle={typingCycle} speed={145} startDelay={900} />
              </span>
            </h1>
            <p className="dash-hero__text">Your files, photos and workspace are organized in one secure place.</p>
            <div className="dash-hero__chips" aria-label="Library summary">
              <span>
                <AnimatedBytes value={storage.usedBytes || library.totalBytes} duration={900} /> stored
              </span>
              <span>
                <AnimatedPlural count={photoCount} singular="photo" duration={900} />
              </span>
              <span>
                <AnimatedPlural count={library.rows.length} singular="folder" duration={900} />
              </span>
            </div>
            <span className="dash-hero__hint dash-hero__hint--sr">
              <Sparkles size={13} /> {subtitle}
            </span>
          </div>
          <div className="dash-hero__visual">
            <span className="dash-hero__folder" aria-hidden="true">
              <FolderIcon size={132} />
            </span>
            <span className="dash-hero__cloud-badge" aria-hidden="true">
              <UploadCloud size={22} />
            </span>
            <Link
              className="dash-float dash-float--image"
              to={folderLink('image', '/photos')}
              title="Open the Photos folder"
              aria-label="Open the Photos folder"
            >
              <ImageIcon size={19} />
            </Link>
            <Link
              className="dash-float dash-float--audio"
              to={folderLink('audio', '/audio')}
              title="Open the Audio folder"
              aria-label="Open the Audio folder"
            >
              <Music size={19} />
            </Link>
            <Link
              className="dash-float dash-float--pdf"
              to={folderLink('document', '/documents')}
              title="Open the Documents folder"
              aria-label="Open the Documents folder"
            >
              <FileText size={19} />
            </Link>
            <Link
              className="dash-float dash-float--video"
              to={folderLink('video', '/videos')}
              title="Open the Videos folder"
              aria-label="Open the Videos folder"
            >
              <Video size={19} />
            </Link>
            <Link
              className="dash-float dash-float--doc"
              to="/files"
              title="Browse My Files"
              aria-label="Browse My Files"
            >
              <FolderIcon size={22} />
            </Link>
          </div>
        </section>

        <section className="panel dash-card">
          <div className="panel__head">
            <div className="dash-card__heading">
              <span className="panel__icon panel__icon--library">
                <FolderIcon size={24} />
              </span>
              <div className="dash-card__heading-copy">
                <h2 className="panel__title">My Library</h2>
                <p className="panel__sub">Everything you have stored, sorted by size.</p>
              </div>
            </div>
            <Menu
              align="end"
              buttonClassName="forge-select-btn"
              label="Sort library"
              trigger={
                <span className="forge-select">
                  {filterLabel}
                  <ChevronDown size={13} />
                </span>
              }
              items={LIBRARY_FILTERS.map((option) => {
                const Icon = option.icon;
                return {
                  label: option.label,
                  icon: <Icon size={14} />,
                  active: option.value === libraryFilter,
                  onClick: () => setLibraryFilter(option.value),
                };
              })}
            />
          </div>
          {library.rows.length ? (
            <>
              <div className="forge-rows">
                {library.rows.map((row) => {
                  const Icon = row.icon;
                  const pct = Math.max(6, Math.round((row.bytes / maxLibraryBytes) * 100));
                  return (
                    <Link
                      key={row.key}
                      className={`forge-row forge-row--${row.tone}`}
                      to={row.to}
                      title={`Open ${row.label}`}
                    >
                      <span className={`forge-row__icon forge-row__icon--${row.tone}`}>
                        <Icon size={18} />
                      </span>
                      <span className="forge-row__copy">
                        <span className="forge-row__line">
                          <span className="forge-row__name">{row.label}</span>
                          <span className="forge-row__value">
                            <AnimatedBytes value={row.bytes} duration={900} />
                          </span>
                        </span>
                        <span className="forge-row__meta">
                          <AnimatedPlural count={row.count} singular={row.unit} duration={900} />
                        </span>
                        <span className="forge-row__track">
                          <span className="forge-row__fill" style={{ width: `${pct}%` }} />
                        </span>
                      </span>
                      <span className="forge-row__go" aria-hidden="true">
                        <ArrowRight size={14} />
                      </span>
                    </Link>
                  );
                })}
              </div>
              <div className="forge-library__summary">
                <span>Total stored</span>
                <strong>
                  <AnimatedBytes value={library.totalBytes} duration={1000} />
                </strong>
              </div>
            </>
          ) : (
            <div className="forge-library__empty">
              <span className="forge-library__empty-icon">
                <FolderPlus size={20} />
              </span>
              <p>Your library is empty. Upload a file and it will be filed into Photos, Videos, Documents or Audio.</p>
              <button type="button" className="btn btn--primary btn--sm" onClick={() => openUpload()}>
                <UploadCloud size={15} /> Upload a file
              </button>
            </div>
          )}
        </section>

        <section className="panel dash-card">
          <div className="panel__head">
            <div className="dash-card__heading">
              <span className="panel__icon panel__icon--cyan">
                <ImageIcon size={19} />
              </span>
              <div className="dash-card__heading-copy">
                <h2 className="panel__title">Photo Gallery</h2>
                <p className="panel__sub">Your memories, organized beautifully.</p>
              </div>
            </div>
            <Link className="panel__link" to="/photos">
              View all <ArrowRight size={13} />
            </Link>
          </div>
          {galleryPhotos.length ? (
            <>
              <div className="photo-gallery photo-gallery--tiles">
                {galleryPhotos.map((photo, index) => (
                  <button
                    key={photo.id}
                    type="button"
                    className={`photo-gallery__tile photo-gallery__tile--${
                      GALLERY_TONES[index % GALLERY_TONES.length]
                    }`}
                    onClick={() => setPreviewPhoto(photo)}
                    title={`Preview ${photo.name}`}
                  >
                    {photo.canPreview ? (
                      <img src={api.previewUrl(photo.id)} alt={photo.name} loading="lazy" />
                    ) : (
                      <span className="photo-gallery__fallback">
                        <ImageIcon size={20} />
                      </span>
                    )}
                    <span className="photo-gallery__tile-caption">{photo.name}</span>
                  </button>
                ))}
                {Array.from({ length: Math.max(0, GALLERY_SLOTS - galleryPhotos.length) }, (_, index) => (
                  <button
                    key={`add-photo-${index}`}
                    type="button"
                    className="photo-gallery__tile photo-gallery__tile--add"
                    onClick={() => openUpload()}
                    title="Add a photo"
                  >
                    <Plus size={18} />
                    <span>Add photo</span>
                  </button>
                ))}
              </div>
              <p className="photo-gallery__more">
                <AnimatedPlural count={photoCount} singular="photo" duration={900} /> in your library
              </p>
            </>
          ) : (
            <button type="button" className="photo-gallery--empty" onClick={() => openUpload()}>
              <span className="photo-gallery__empty-icon">
                <ImageIcon size={22} />
              </span>
              <span>Add your first photo</span>
              <small>PNG, JPG, GIF and WebP are supported</small>
            </button>
          )}
        </section>

        <section className="panel dash-card">
          <div className="panel__head">
            <div className="dash-card__heading">
              <span className="panel__icon panel__icon--amber">
                <Sparkles size={19} />
              </span>
              <div className="dash-card__heading-copy">
                <h2 className="panel__title">Quick Actions</h2>
                <p className="panel__sub">One place for actions.</p>
              </div>
            </div>
          </div>
          <div className="quick-actions">
            {[
              {
                key: 'upload',
                label: 'Upload',
                icon: UploadCloud,
                tone: 'silver',
                onClick: () => openUpload(),
              },
              {
                key: 'folder',
                label: 'New folder',
                icon: FolderIcon,
                tone: 'silver',
                onClick: () => setCreatingFolder(true),
              },
              {
                key: 'locker',
                label: 'Locker',
                icon: LockKeyhole,
                tone: 'silver',
                onClick: openLocker,
                iconClass: lockerAnimating ? 'is-unlocking' : '',
              },
              { key: 'notepad', label: 'Notepad', icon: NotebookPen, tone: 'silver', to: '/notepad' },
              {
                key: 'update',
                label: syncing ? 'Updating' : 'Update DB',
                icon: RefreshCw,
                tone: 'silver',
                onClick: syncLibrary,
                disabled: syncing,
                iconClass: syncing ? 'is-spinning' : '',
                title: `Import files dropped into ${importFolder}`,
              },
              { key: 'recent', label: 'Recent', icon: Clock3, tone: 'silver', to: '/recent' },
            ].map((action) => {
              const Icon = action.icon;
              const content = (
                <>
                  <span
                    className={`quick-action__icon quick-action__icon--${action.tone} ${action.iconClass || ''}`.trim()}
                  >
                    <Icon size={16} />
                  </span>
                  <span className="quick-action__label">{action.label}</span>
                </>
              );
              return action.to ? (
                <Link
                  key={action.key}
                  className="quick-action quick-action--compact"
                  to={action.to}
                  title={action.label}
                >
                  {content}
                </Link>
              ) : (
                <button
                  key={action.key}
                  type="button"
                  className="quick-action quick-action--compact"
                  onClick={action.onClick}
                  disabled={action.disabled}
                  title={action.title || action.label}
                >
                  {content}
                </button>
              );
            })}
          </div>
        </section>
      </div>

      <PreviewModal
        open={Boolean(previewPhoto)}
        file={previewPhoto}
        onClose={() => setPreviewPhoto(null)}
        onNavigate={movePreview}
        hasPrev={previewIndex > 0}
        hasNext={previewIndex >= 0 && previewIndex < galleryPhotos.length - 1}
        showDelete={false}
      />

      <PromptDialog
        open={creatingFolder}
        title="New folder"
        description="Create a folder at the top level of your cloud."
        label="Folder name"
        placeholder="e.g. Summer 2026"
        confirmLabel="Create folder"
        busy={folderBusy}
        onSubmit={submitFolder}
        onClose={() => setCreatingFolder(false)}
      />
    </div>
  );
}
