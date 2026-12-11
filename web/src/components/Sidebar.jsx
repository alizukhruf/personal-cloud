import { useEffect, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  ChevronLeft,
  ChevronRight,
  Clock3,
  FileText,
  Image as ImageIcon,
  LayoutDashboard,
  LockKeyhole,
  LogOut,
  Music,
  Settings,
  Star,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import { api } from '../lib/api.js';
import { AnimatedBytes, AnimatedNumber } from './AnimatedNumber.jsx';
import { Avatar } from './Avatar.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useRefresh } from '../context/RefreshContext.jsx';
import { StorageBar } from './StorageBar.jsx';
import { FolderIcon } from './FolderIcon.jsx';

const NAV_GROUPS = [
  {
    label: 'Favourites',
    items: [
      { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true, tone: 'silver' },
      { to: '/recent', label: 'Recents', icon: Clock3, tone: 'silver' },
      { to: '/favorites', label: 'Favorites', icon: Star, tone: 'silver' },
      { to: '/files', label: 'All Files', icon: FolderIcon, tone: 'silver' },
    ],
  },
  {
    label: 'Library',
    items: [
      { to: '/photos', label: 'Photos', icon: ImageIcon, tone: 'silver' },
      { to: '/videos', label: 'Videos', icon: Video, tone: 'silver' },
      { to: '/documents', label: 'Documents', icon: FileText, tone: 'silver' },
      { to: '/audio', label: 'Audio', icon: Music, tone: 'silver' },
    ],
  },
  {
    label: 'Locations',
    items: [
      { to: '/locker', label: 'Locker', icon: LockKeyhole, tone: 'silver' },
      { to: '/settings', label: 'Settings', icon: Settings, tone: 'silver' },
      { to: '/trash', label: 'Trash', icon: Trash2, tone: 'silver', badgeKey: 'trash' },
    ],
  },
];

export function Sidebar({ open, collapsed = false, onToggleCollapsed, onClose }) {
  const { user, logout } = useAuth();
  const { version } = useRefresh();
  const [stats, setStats] = useState(null);
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    let active = true;
    api
      .stats()
      .then((data) => {
        if (active) setStats(data);
      })
      .catch(() => {
        /* statistics are decorative; ignore */
      });
    return () => {
      active = false;
    };
  }, [version]);

  const trashCount = stats?.counts ? stats.counts.trashFiles + stats.counts.trashFolders : 0;
  const storage = stats?.storage;
  const diskTotal = storage?.diskTotalBytes || 0;
  const usedBytes = storage?.usedBytes || 0;
  const usedPercent = diskTotal > 0 ? Math.min(100, Math.round((usedBytes / diskTotal) * 100)) : 0;

  const handleLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  return (
    <>
      <div className={`sidebar-scrim ${open ? 'is-open' : ''}`} onClick={onClose} aria-hidden="true" />
      <aside className={`sidebar ${open ? 'is-open' : ''} ${collapsed ? 'is-rail' : ''}`} aria-label="Main navigation">
        <div className="sidebar__brand">
          <button
            type="button"
            className="icon-btn sidebar__collapse"
            onClick={onToggleCollapsed}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!collapsed}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsed ? <ChevronRight size={17} /> : <ChevronLeft size={17} />}
          </button>
          <button type="button" className="icon-btn sidebar__close" onClick={onClose} aria-label="Close navigation">
            <X size={18} />
          </button>
        </div>

        <nav className="sidebar__nav" aria-label="Primary">
          {NAV_GROUPS.map((group) => (
            <div className="sidebar__group" key={group.label}>
              <p className="sidebar__label">{group.label}</p>
              {group.items.map(({ to, label, icon: Icon, end, badgeKey, tone }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={end}
                  className={({ isActive }) => `nav-link ${isActive ? 'is-active' : ''}`}
                  onClick={onClose}
                  title={label}
                >
                  <span className={`nav-link__icon nav-link__icon--${tone || 'blue'}`} aria-hidden="true">
                    <Icon size={18} strokeWidth={2} />
                  </span>
                  <span className="nav-link__label">{label}</span>
                  {badgeKey === 'trash' && trashCount > 0 && <span className="nav-link__badge">{trashCount}</span>}
                  <span className="nav-link__tip" aria-hidden="true">
                    {label}
                  </span>
                </NavLink>
              ))}
            </div>
          ))}
        </nav>

        <div className="sidebar__storage">
          <div className="sidebar__storage-head">
            <span>Cloud storage</span>
            <NavLink to="/settings" className="sidebar__storage-link" onClick={onClose}>
              Manage <ChevronRight size={13} />
            </NavLink>
          </div>
          <p className="sidebar__storage-amount">
            <AnimatedBytes key={`used-${location.pathname}`} value={usedBytes} duration={900} />{' '}
            <span>
              of{' '}
              {diskTotal ? <AnimatedBytes key={`total-${location.pathname}`} value={diskTotal} duration={900} /> : '—'}
            </span>
          </p>
          <StorageBar used={usedBytes} total={diskTotal} />
          <div className="sidebar__storage-foot">
            <span>
              {diskTotal ? (
                <>
                  <AnimatedNumber key={`percent-${location.pathname}`} value={usedPercent} duration={900} />% of local
                  disk
                </>
              ) : (
                'Disk size unavailable'
              )}
            </span>
            <span>
              {storage ? (
                <>
                  <AnimatedNumber key={`files-${location.pathname}`} value={storage.fileCount} duration={900} />{' '}
                  {storage.fileCount === 1 ? 'file' : 'files'}
                </>
              ) : (
                '…'
              )}
            </span>
          </div>
        </div>

        <div className="sidebar__user">
          <Avatar user={user} />
          <span className="sidebar__user-copy">
            <span className="sidebar__user-name">{user?.displayName || user?.username || 'Account'}</span>
            <span className="sidebar__user-handle">@{user?.username || 'private'}</span>
          </span>
          <button
            type="button"
            className="icon-btn sidebar__logout"
            onClick={handleLogout}
            title="Sign out"
            aria-label="Sign out"
          >
            <LogOut size={17} />
          </button>
        </div>
      </aside>
    </>
  );
}
