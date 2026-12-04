import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { Sidebar } from './Sidebar.jsx';
import { TopBar } from './TopBar.jsx';
import { useIdleLogout } from '../hooks/useIdleLogout.js';

const SIDEBAR_KEY = 'pc.sidebarCollapsed';

function readSidebarCollapsed() {
  try {
    const stored = window.localStorage.getItem(SIDEBAR_KEY);
    if (stored !== null) return stored === '1';
    // Start as the compact icon rail on desktop; phones open the full drawer.
    return window.innerWidth >= 1021;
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

  // Auto sign-out after five minutes without input.
  useIdleLogout();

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
      <div className="app-ambient" aria-hidden="true">
        <span className="app-ambient__orb app-ambient__orb--blue" />
        <span className="app-ambient__orb app-ambient__orb--violet" />
        <span className="app-ambient__orb app-ambient__orb--cyan" />
        <span className="app-ambient__grid" />
      </div>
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
            <div className="page-transition" key={`${location.pathname}${location.search}`}>
              <Outlet />
            </div>
          </main>
          <footer className="app-footer">
            <span>Personal Cloud</span>
            <span>Private by design — your files never leave your network.</span>
          </footer>
        </div>
      </div>
    </div>
  );
}
