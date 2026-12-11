import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from './AuthContext.jsx';
import {
  DEFAULT_APPEARANCE,
  applyAppearance,
  backgroundLayer,
  normalizeAppearance,
  readCachedAppearance,
  resolveScheme,
  watchScheme,
  writeCachedAppearance,
} from '../lib/appearance.js';

const AppearanceContext = createContext(null);

/** Fixed wallpaper layer used when the user picks a background image. */
function AppBackground() {
  const context = useContext(AppearanceContext);
  const layer = context?.background;
  if (!layer) return null;
  return (
    <div className="app-backdrop" aria-hidden="true">
      <span
        className="app-backdrop__image"
        style={{
          backgroundImage: `url("${layer.image}")`,
          filter: layer.blur ? `blur(${layer.blur}px)` : 'none',
          inset: layer.blur ? `${layer.blur * 2}px` : '0',
        }}
      />
      <span className="app-backdrop__dim" style={{ background: `rgba(var(--backdrop-rgb, 4, 9, 20), ${layer.dim})` }} />
    </div>
  );
}

function updateThemeColor(scheme) {
  if (typeof document === 'undefined') return;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) return;
  meta.setAttribute('content', scheme === 'light' ? '#E9ECEF' : '#22282F');
}

/**
 * Owns the visual preferences of the signed-in user.
 *
 * Value is painted immediately (optimistic), then persisted through
 * `saveSettings`. A copy is cached in localStorage so the very first paint —
 * including the login screen — already uses the chosen theme.
 */
export function AppearanceProvider({ children }) {
  const { settings, saveSettings } = useAuth();
  const [appearance, setAppearance] = useState(() => readCachedAppearance());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const appearanceRef = useRef(appearance);

  const applyLocal = useCallback((next) => {
    appearanceRef.current = next;
    setAppearance(next);
  }, []);

  // The server copy wins as soon as the session (or a save) delivers it.
  const storedAppearance = settings?.appearance;
  useEffect(() => {
    if (!storedAppearance) return;
    const next = normalizeAppearance(storedAppearance);
    appearanceRef.current = next;
    setAppearance(next);
    writeCachedAppearance(next);
  }, [storedAppearance]);

  useLayoutEffect(() => {
    applyAppearance(appearance);
    updateThemeColor(resolveScheme(appearance.scheme));
  }, [appearance]);

  // `system` follows the OS: repaint when the operating system flips scheme.
  useEffect(() => watchScheme(appearance.scheme, () => applyAppearance(appearanceRef.current)), [appearance.scheme]);

  /** Change the look right away without touching the server. */
  const preview = useCallback(
    (patch) => {
      const next = normalizeAppearance({ ...appearanceRef.current, ...patch });
      applyLocal(next);
      return next;
    },
    [applyLocal],
  );

  /** Apply and persist. Reverts the local copy when the request fails. */
  const save = useCallback(
    async (patch) => {
      const previous = appearanceRef.current;
      const next = normalizeAppearance({ ...previous, ...(patch || {}) });
      applyLocal(next);
      if (!settings) return next; // signed out: nothing to persist yet
      setBusy(true);
      try {
        const data = await saveSettings({ appearance: next });
        const stored = data?.settings?.appearance ? normalizeAppearance(data.settings.appearance) : next;
        if (appearanceRef.current === next) {
          applyLocal(stored);
          writeCachedAppearance(stored);
        }
        setError(null);
        return stored;
      } catch (failure) {
        if (appearanceRef.current === next) applyLocal(previous);
        setError(failure);
        throw failure;
      } finally {
        setBusy(false);
      }
    },
    [applyLocal, saveSettings, settings],
  );

  const reset = useCallback(() => save({ ...DEFAULT_APPEARANCE }), [save]);

  const value = useMemo(
    () => ({
      appearance,
      preview,
      save,
      reset,
      busy,
      error,
      background: backgroundLayer(appearance),
    }),
    [appearance, preview, save, reset, busy, error],
  );

  return (
    <AppearanceContext.Provider value={value}>
      <AppBackground />
      {children}
    </AppearanceContext.Provider>
  );
}

export function useAppearance() {
  const context = useContext(AppearanceContext);
  if (!context) throw new Error('useAppearance must be used inside AppearanceProvider');
  return context;
}
