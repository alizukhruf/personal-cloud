import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Bell, ChevronDown, HardDrive, LogOut, Menu, Search, Settings, Sparkles, Trash2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { useRefresh } from '../context/RefreshContext.jsx';
import { api } from '../lib/api.js';
import { formatBytes } from '../lib/format.js';
import { Avatar } from './Avatar.jsx';
import { LogoReveal } from './LogoReveal.jsx';
import { Menu as DropMenu } from './Menu.jsx';

export function TopBar({ onOpenSidebar }) {
  const { user, logout } = useAuth();
  const { version } = useRefresh();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const [query, setQuery] = useState(params.get('q') || '');
  const [stats, setStats] = useState(null);
  const inputRef = useRef(null);

  useEffect(() => {
    if (location.pathname === '/search') setQuery(params.get('q') || '');
  }, [location.pathname, params]);

  useEffect(() => {
    let active = true;
    api
      .stats()
      .then((data) => {
        if (active) setStats(data);
      })
      .catch(() => {
        /* the notification summary is optional */
      });
    return () => {
      active = false;
    };
  }, [version]);

  useEffect(() => {
    const handleKey = (event) => {
      const tag = event.target instanceof HTMLElement ? event.target.tagName : '';
      if (event.key !== '/' || ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || event.metaKey || event.ctrlKey) return;
      event.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, []);

  const submit = (event) => {
    event.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) {
      navigate('/search');
      return;
    }
    navigate(`/search?q=${encodeURIComponent(trimmed)}`);
  };

  const handleLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  const counts = stats?.counts || {};
  const storage = stats?.storage || {};
  const trashTotal = (counts.trashFiles || 0) + (counts.trashFolders || 0);
  const fileCount = storage.fileCount || 0;
  const usedBytes = storage.usedBytes || 0;
  const accountName = user?.displayName || user?.username || 'Account';
  const roleLabel = user?.role ? `${user.role.charAt(0).toUpperCase()}${user.role.slice(1)}` : 'Member';

  return (
    <header className="topbar">
      <button type="button" className="icon-btn topbar__menu" onClick={onOpenSidebar} aria-label="Open navigation">
        <Menu size={20} />
      </button>

      <Link to="/" className="topbar__identity" aria-label="Personal Cloud home">
        <span className="topbar__logo-badge">
          <LogoReveal size={38} title="Personal Cloud" replayEvery={12} />
        </span>
        <span className="topbar__identity-divider" aria-hidden="true" />
        <span className="topbar__identity-copy">
          <span className="topbar__identity-title">
            Personal <em>Cloud</em>
          </span>
          <span className="topbar__identity-sub">The Logic Forge</span>
        </span>
      </Link>

      <form className="topbar__search" onSubmit={submit} role="search">
        <Search size={18} aria-hidden="true" />
        <input
          type="search"
          ref={inputRef}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search your files..."
          aria-label="Search files and folders"
        />
        <kbd>/</kbd>
      </form>

      <div className="topbar__actions">
        <DropMenu
          label="Notifications"
          buttonClassName="icon-btn topbar__bell"
          trigger={
            <span className="topbar__bell-inner">
              <Bell size={19} />
              {trashTotal > 0 && <span className="topbar__bell-badge">{trashTotal > 9 ? '9+' : trashTotal}</span>}
            </span>
          }
          items={[
            trashTotal > 0
              ? {
                  label: `${trashTotal} item${trashTotal === 1 ? '' : 's'} in Trash`,
                  icon: <Trash2 size={16} />,
                  onClick: () => navigate('/trash'),
                }
              : { label: 'Trash is empty', icon: <Trash2 size={16} />, disabled: true },
            {
              label: 'Auto-sort is active',
              icon: <Sparkles size={16} />,
              hint: 'Photos · Videos · Documents · Audio',
              onClick: () => navigate('/photos'),
            },
            { separator: true },
            {
              label: `${fileCount} file${fileCount === 1 ? '' : 's'} stored`,
              icon: <HardDrive size={16} />,
              hint: formatBytes(usedBytes),
              disabled: true,
            },
          ]}
        />

        <span className="topbar__actions-divider" aria-hidden="true" />

        <DropMenu
          label="Account menu"
          trigger={
            <span className="topbar__account">
              <Avatar user={user} name={accountName} size="sm" online />
              <span className="topbar__account-name">{accountName}</span>
              <span className="topbar__account-role">{roleLabel}</span>
              <ChevronDown size={14} className="topbar__account-chevron" />
            </span>
          }
          buttonClassName="topbar__avatar-btn topbar__avatar-btn--account"
          items={[
            { label: 'Profile & settings', icon: <Settings size={16} />, onClick: () => navigate('/settings') },
            { label: 'Sign out', icon: <LogOut size={16} />, onClick: handleLogout },
          ]}
        />
      </div>
    </header>
  );
}
