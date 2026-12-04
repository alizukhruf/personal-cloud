import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';

/** Sign the user out after five minutes without pointer, key or scroll input. */
export const IDLE_TIMEOUT_MS = 5 * 60 * 1000;

const ACTIVITY_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll'];
const CHECK_INTERVAL_MS = 10 * 1000;

/**
 * Watches for user activity while a session is active. The handler only
 * records a timestamp (no re-renders), and a light interval decides whether the
 * session has been idle for longer than `timeoutMs`. When it has, the session is
 * revoked and the app returns to the login screen with an explanatory toast.
 */
export function useIdleLogout(timeoutMs = IDLE_TIMEOUT_MS) {
  const { user, logout } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const lastActivity = useRef(Date.now());
  const signingOut = useRef(false);

  useEffect(() => {
    if (!user) {
      signingOut.current = false;
      return undefined;
    }

    lastActivity.current = Date.now();

    const markActive = () => {
      lastActivity.current = Date.now();
    };

    const checkIdle = () => {
      if (signingOut.current || Date.now() - lastActivity.current < timeoutMs) return;
      signingOut.current = true;
      const minutes = Math.max(1, Math.round(timeoutMs / 60000));
      logout()
        .catch(() => {
          /* the local session is cleared even if the request fails */
        })
        .finally(() => {
          toast.info(`Signed out automatically after ${minutes} minutes of inactivity.`);
          navigate('/login', { replace: true });
        });
    };

    for (const eventName of ACTIVITY_EVENTS) {
      window.addEventListener(eventName, markActive, { passive: true, capture: true });
    }

    const interval = window.setInterval(checkIdle, CHECK_INTERVAL_MS);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') checkIdle();
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      for (const eventName of ACTIVITY_EVENTS) {
        window.removeEventListener(eventName, markActive, { capture: true });
      }
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [user, logout, toast, navigate, timeoutMs]);
}

export default useIdleLogout;
