import { Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { FolderClosed, Image as ImageIcon, LayoutDashboard, Menu } from 'lucide-react';
import { Sidebar } from './Sidebar.jsx';
import { TopBar } from './TopBar.jsx';
import { useIdleLogout } from '../hooks/useIdleLogout.js';
import { canGoBackInApp, closeTopOverlay, installAndroidBack } from '../lib/shell.js';

const SIDEBAR_KEY = 'pc.sidebarCollapsed';

function readSidebarCollapsed() {
  try {
    const stored = window.localStorage.getItem(SIDEBAR_KEY);
    if (stored !== null) return stored === '1';
    // The finalized silver design starts with the full sidebar visible.
    return false;
  } catch {
    return false;
  }
}

function resetWindowScroll(node) {
  const root = document.documentElement;
  const previous = root.style.scrollBehavior;
  root.style.scrollBehavior = 'auto';
  window.scrollTo(0, 0);
  if (node) node.scrollTop = 0;
  root.style.scrollBehavior = previous;
}

export function AppShell() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(readSidebarCollapsed);
  const scrollRef = useRef(null);
  const location = useLocation();
  const navigate = useNavigate();

  // Auto sign-out after five minutes without input.
  useIdleLogout();

  /*
   * Hardware Back on the phone. The drawer closes first, then an open dialog or
   * menu, then the previous page - and only the first page of the session lets
   * the press through, which is what closes the app. `MainActivity` asks this
   * hook and closes the shell when it answers anything but 'handled'.
   */
  useEffect(
    () =>
      installAndroidBack(() => {
        if (sidebarOpen) {
          setSidebarOpen(false);
          return 'handled';
        }
        if (closeTopOverlay()) return 'handled';
        if (canGoBackInApp()) {
          navigate(-1);
          return 'handled';
        }
        return 'exit';
      }),
    [sidebarOpen, navigate],
  );

  const toggleSidebarCollapsed = () => {
    setSidebarCollapsed((current) => {
      const next = !current;
      try {
        window.localStorage.setItem(SIDEBAR_KEY, next ? '1' : '0');
      } catch {
        /* preference is best-effort */
      }
      return next;
    });
  };

  useLayoutEffect(() => {
    setSidebarOpen(false);
    resetWindowScroll(scrollRef.current);
  }, [location.pathname, location.search]);

  useEffect(() => {
    if (!sidebarOpen) return undefined;
    const handleKey = (event) => {
      if (event.key === 'Escape') setSidebarOpen(false);
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKey);
    };
  }, [sidebarOpen]);

  return (
    <div className={`app-shell ${sidebarCollapsed ? 'app-shell--rail' : ''}`}>
      <Sidebar
        open={sidebarOpen}
        collapsed={sidebarCollapsed}
        onToggleCollapsed={toggleSidebarCollapsed}
        onClose={() => setSidebarOpen(false)}
      />
      <div className="app-main">
        <TopBar onOpenSidebar={() => setSidebarOpen(true)} />
        <div className="app-scroll" ref={scrollRef}>
          <main className="app-content">
            {/* Pages are code-split, so the first visit to one shows this
                fallback while its chunk arrives - the shell stays put. */}
            <Suspense
              fallback={
                <div className="page-loading">
                  <span className="spinner" aria-label="Loading" />
                </div>
              }
            >
              <div className="page-transition" key={`${location.pathname}${location.search}`}>
                <Outlet />
              </div>
            </Suspense>
          </main>
          <footer className="app-footer">
            <span>Personal Cloud</span>
            <span>Private by design — your files never leave your network.</span>
          </footer>
          <nav className="mobile-bottom-nav" aria-label="Mobile">
            <NavLink to="/" end className={({ isActive }) => `mobile-bottom-nav__item ${isActive ? 'is-active' : ''}`}>
              <LayoutDashboard size={20} />
              <span>Home</span>
            </NavLink>
            <NavLink to="/files" className={({ isActive }) => `mobile-bottom-nav__item ${isActive ? 'is-active' : ''}`}>
              <FolderClosed size={20} />
              <span>Files</span>
            </NavLink>
            <NavLink
              to="/photos"
              className={({ isActive }) => `mobile-bottom-nav__item ${isActive ? 'is-active' : ''}`}
            >
              <ImageIcon size={20} />
              <span>Photos</span>
            </NavLink>
            <button type="button" className="mobile-bottom-nav__item" onClick={() => setSidebarOpen(true)}>
              <Menu size={20} />
              <span>More</span>
            </button>
          </nav>
        </div>
      </div>
    </div>
  );
}
