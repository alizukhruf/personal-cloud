import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Loader2, Lock, ShieldCheck, Unlock } from 'lucide-react';
import { api } from '../lib/api.js';
import { useAuth } from './AuthContext.jsx';
import { Modal } from '../components/Modal.jsx';

const LockerContext = createContext(null);
const TOKEN_KEY = 'pc.lockerToken';

function readStoredToken() {
  try {
    const raw = window.sessionStorage.getItem(TOKEN_KEY);
    if (!raw) return '';
    const parsed = JSON.parse(raw);
    if (!parsed?.token || Number(parsed.expiresAt) <= Date.now()) return '';
    return parsed.token;
  } catch {
    return '';
  }
}

function storeToken(token, expiresAt) {
  try {
    if (!token) window.sessionStorage.removeItem(TOKEN_KEY);
    else window.sessionStorage.setItem(TOKEN_KEY, JSON.stringify({ token, expiresAt }));
  } catch {
    /* storage disabled */
  }
}

export function LockerProvider({ children }) {
  const { user, loading: authLoading } = useAuth();
  const location = useLocation();
  const [token, setToken] = useState(readStoredToken);
  const [status, setStatus] = useState(null);
  const [pinOpen, setPinOpen] = useState(false);
  const [pin, setPin] = useState('');
  const [pinError, setPinError] = useState('');
  const [busy, setBusy] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const resolverRef = useRef(null);
  const previousPathRef = useRef(location.pathname);
  const mountedRef = useRef(false);

  const settle = useCallback((value) => {
    const resolver = resolverRef.current;
    resolverRef.current = null;
    if (resolver) resolver(value);
  }, []);

  const lock = useCallback(() => {
    storeToken('', 0);
    setToken('');
  }, []);

  const loadStatus = useCallback(async () => {
    try {
      const data = await api.lockerStatus();
      setStatus(data.locker || null);
      return data.locker || null;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    if (authLoading) return;
    if (!user?.id) {
      storeToken('', 0);
      setToken('');
      setStatus(null);
      setPinOpen(false);
      setPin('');
      setPinError('');
      settle(null);
      return;
    }
    loadStatus();
  }, [authLoading, user?.id, loadStatus, settle]);

  // The locker token only belongs to the Locker route. Leaving the section
  // immediately clears it, so opening Photos/Files/Settings always re-locks.
  useEffect(() => {
    const previousPath = previousPathRef.current;
    previousPathRef.current = location.pathname;
    const firstRun = !mountedRef.current;
    mountedRef.current = true;
    if (location.pathname !== '/locker' && (firstRun || previousPath === '/locker')) {
      lock();
    }
  }, [location.pathname, lock]);

  const ensureUnlocked = useCallback(() => {
    if (token) return Promise.resolve(token);
    return new Promise((resolve) => {
      resolverRef.current = resolve;
      setPin('');
      setPinError('');
      setPinOpen(true);
    });
  }, [token]);

  const closePin = useCallback(() => {
    setPinOpen(false);
    setPin('');
    setPinError('');
    settle(null);
  }, [settle]);

  const unlock = useCallback(
    async (value = pin) => {
      if (busy) return null;
      setBusy(true);
      setUnlocking(true);
      setPinError('');
      try {
        const data = await api.unlockLocker(value);
        storeToken(data.token, data.expiresAt);
        setToken(data.token);
        if (data.locker) setStatus(data.locker);
        setPin('');
        setPinOpen(false);
        settle(data.token);
        window.setTimeout(() => setUnlocking(false), 900);
        return data.token;
      } catch (error) {
        setPinError(error.message || 'Incorrect PIN.');
        setUnlocking(false);
        return null;
      } finally {
        setBusy(false);
      }
    },
    [busy, pin, settle],
  );

  const handleLockerError = useCallback(
    (error) => {
      if (error?.code === 'locker_locked' || error?.status === 403) {
        lock();
        loadStatus();
        return true;
      }
      return false;
    },
    [loadStatus, lock],
  );

  const value = useMemo(
    () => ({
      token,
      status,
      folderId: status?.folderId || null,
      isUnlocked: Boolean(token),
      unlocking,
      loadStatus,
      ensureUnlocked,
      unlock,
      lock,
      handleLockerError,
    }),
    [token, status, unlocking, loadStatus, ensureUnlocked, unlock, lock, handleLockerError],
  );

  return (
    <LockerContext.Provider value={value}>
      {children}
      <Modal
        open={pinOpen}
        onClose={busy ? undefined : closePin}
        title="Unlock Locker"
        subtitle="Enter your PIN to open the protected folder."
        size="sm"
        className="locker-pin-modal"
        footer={
          <>
            <button type="button" className="btn btn--ghost" onClick={closePin} disabled={busy}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => unlock()}
              disabled={busy || pin.length < 4}
            >
              {busy ? <Loader2 size={15} className="spin" /> : <Unlock size={15} />} Unlock
            </button>
          </>
        }
      >
        <div className={`locker-pin-visual ${unlocking ? 'is-unlocking' : ''}`}>
          <span className="locker-pin-visual__icon">{unlocking ? <Unlock size={26} /> : <Lock size={26} />}</span>
          <span className="locker-pin-visual__copy">
            <strong>Protected folder</strong>
            <small>
              {status?.count ? `${status.count} protected item${status.count === 1 ? '' : 's'}` : 'Nothing saved yet'}
            </small>
          </span>
          <ShieldCheck size={18} className="locker-pin-visual__shield" />
        </div>
        <form
          className="locker-pin-form"
          onSubmit={(event) => {
            event.preventDefault();
            unlock();
          }}
        >
          <label className="field">
            <span className="field__label">PIN code</span>
            <input
              className="input locker-pin-input"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              autoFocus
              value={pin}
              maxLength={12}
              onChange={(event) => {
                setPin(event.target.value.replace(/\D/g, '').slice(0, 12));
                setPinError('');
              }}
              placeholder="••••"
            />
          </label>
          {pinError && (
            <p className="locker-pin-error" role="alert">
              {pinError}
            </p>
          )}
          {status?.usingDefaultPin && <p className="field__hint">Initial PIN is 1234. Change it in Settings.</p>}
        </form>
      </Modal>
    </LockerContext.Provider>
  );
}

export function useLocker() {
  const context = useContext(LockerContext);
  if (!context) throw new Error('useLocker must be used inside LockerProvider');
  return context;
}
