import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './context/AuthContext.jsx';
import { AppShell } from './components/AppShell.jsx';
import { LogoMark } from './components/Logo.jsx';
import { Login } from './pages/Login.jsx';
import { Dashboard } from './pages/Dashboard.jsx';
import { Files } from './pages/Files.jsx';
import { Folder } from './pages/Folder.jsx';
import { Search } from './pages/Search.jsx';
import { Recent } from './pages/Recent.jsx';
import { Starred } from './pages/Starred.jsx';
import { Trash } from './pages/Trash.jsx';
import { Settings } from './pages/Settings.jsx';
import { AutoFolder } from './pages/AutoFolder.jsx';
import { Locker } from './pages/Locker.jsx';
import { Notepad } from './pages/Notepad.jsx';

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
  );
}
