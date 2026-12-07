import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './context/AuthContext.jsx';
import { AppShell } from './components/AppShell.jsx';
import { LogoMark } from './components/Logo.jsx';

/*
 * Every page is its own chunk. The shell - session, sidebar, top bar - is all
 * the browser needs before it can paint something useful, and a phone that only
 * opens the library no longer downloads the note editor, the locker and the
 * settings page up front. `page()` adapts the named exports the pages use.
 */
const page = (load, name) => lazy(() => load().then((module) => ({ default: module[name] })));

const Login = page(() => import('./pages/Login.jsx'), 'Login');
const Dashboard = page(() => import('./pages/Dashboard.jsx'), 'Dashboard');
const Files = page(() => import('./pages/Files.jsx'), 'Files');
const Folder = page(() => import('./pages/Folder.jsx'), 'Folder');
const Search = page(() => import('./pages/Search.jsx'), 'Search');
const Recent = page(() => import('./pages/Recent.jsx'), 'Recent');
const Starred = page(() => import('./pages/Starred.jsx'), 'Starred');
const Trash = page(() => import('./pages/Trash.jsx'), 'Trash');
const Settings = page(() => import('./pages/Settings.jsx'), 'Settings');
const AutoFolder = page(() => import('./pages/AutoFolder.jsx'), 'AutoFolder');
const Locker = page(() => import('./pages/Locker.jsx'), 'Locker');
const Notepad = page(() => import('./pages/Notepad.jsx'), 'Notepad');

function BootScreen() {
  return (
    <div className="boot">
      <span className="brand-mark brand-mark--lg brand-mark--logo boot__mark">
        <LogoMark size={46} title="Personal Cloud" />
      </span>
      <p className="boot__title">Personal Cloud</p>
      <span className="spinner" aria-label="Loading" />
    </div>
  );
}

function Protected({ children }) {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) return <BootScreen />;
  if (!user) {
    return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />;
  }
  return children;
}

export function App() {
  const { loading } = useAuth();
  if (loading) return <BootScreen />;

  return (
    <Suspense fallback={<BootScreen />}>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route
          element={
            <Protected>
              <AppShell />
            </Protected>
          }
        >
          <Route index element={<Dashboard />} />
          <Route path="files" element={<Files />} />
          <Route path="folder/:id" element={<Folder />} />
          <Route path="photos" element={<AutoFolder type="photos" />} />
          <Route path="videos" element={<AutoFolder type="videos" />} />
          <Route path="documents" element={<AutoFolder type="documents" />} />
          <Route path="audio" element={<AutoFolder type="audio" />} />
          <Route path="search" element={<Search />} />
          <Route path="recent" element={<Recent />} />
          <Route path="starred" element={<Starred />} />
          <Route path="favorites" element={<Starred />} />
          <Route path="trash" element={<Trash />} />
          <Route path="locker" element={<Locker />} />
          <Route path="notepad" element={<Notepad />} />
          <Route path="settings" element={<Settings />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </Suspense>
  );
}
