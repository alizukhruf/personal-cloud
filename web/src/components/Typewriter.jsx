import { useEffect, useState } from 'react';

/**
 * True when the interface should skip decorative motion: either the OS asks for
 * reduced motion or the Appearance studio's own toggle is off. The typed
 * greeting is decoration, so it renders in full in that case.
 */
function prefersStill() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (document.documentElement.dataset.motion === 'reduce') return true;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Types text one character at a time. Changing `cycle` restarts the animation,
 * which the dashboard increments every 15 seconds.
 */
export function Typewriter({ text = '', cycle = 0, speed = 110, startDelay = 0, className = '' }) {
  const [shown, setShown] = useState('');

  useEffect(() => {
    if (prefersStill()) {
      setShown(text);
      return undefined;
    }

    let cancelled = false;
    let timer = 0;
    let index = 0;
    setShown('');

    const tick = () => {
      if (cancelled) return;
      index += 1;
      setShown(text.slice(0, index));
      if (index < text.length) timer = window.setTimeout(tick, speed);
    };

    const start = window.setTimeout(tick, startDelay);
    return () => {
      cancelled = true;
      window.clearTimeout(start);
      window.clearTimeout(timer);
    };
  }, [text, cycle, speed, startDelay]);

  const typing = shown.length < text.length;
  return (
    <span className={`typewriter ${className}`.trim()} aria-label={text}>
      <span aria-hidden="true">{shown}</span>
      {typing && <span className="typewriter__caret" aria-hidden="true" />}
    </span>
  );
}
