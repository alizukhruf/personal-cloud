import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [settings, setSettings] = useState(null);
  const [sessionId, setSessionId] = useState(null);
  const [loading, setLoading] = useState(true);

  const loadSession = useCallback(async () => {
    try {
      const data = await api.me();
      setUser(data.user);
      setSettings(data.settings);
      setSessionId(data.sessionId || null);
    } catch (error) {
      if (error.status !== 401) {
        console.error('Session check failed:', error.message);
      }
      setUser(null);
      setSettings(null);
      setSessionId(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSession();
    const handleUnauthorized = () => {
      setUser(null);
      setSettings(null);
      setSessionId(null);
    };
    window.addEventListener('mpc:unauthorized', handleUnauthorized);
    return () => window.removeEventListener('mpc:unauthorized', handleUnauthorized);
  }, [loadSession]);

  useEffect(() => {
    const root = document.documentElement;
    if (settings?.compact) root.dataset.compact = 'true';
    else delete root.dataset.compact;
  }, [settings?.compact]);

  const login = useCallback(async (username, password) => {
    const data = await api.login(username, password);
    setUser(data.user);
    setSettings(data.settings);
    setLoading(false);
    return data;
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      /* the local session is cleared regardless */
    } finally {
      setUser(null);
      setSettings(null);
      setSessionId(null);
    }
  }, []);

  const saveSettings = useCallback(async (patch) => {
    const data = await api.updateSettings(patch);
    setSettings(data.settings);
    return data;
  }, []);

  const value = useMemo(
    () => ({
      user,
      settings,
      sessionId,
      loading,
      login,
      logout,
      saveSettings,
      setUser,
      refreshSession: loadSession,
    }),
    [user, settings, sessionId, loading, login, logout, saveSettings, loadSession],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}
