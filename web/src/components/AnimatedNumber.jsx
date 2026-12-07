import { useEffect, useState } from 'react';
import { formatBytes, formatNumber } from '../lib/format.js';

const REDUCED_MOTION =
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

/*
 * Every count-up owns a requestAnimationFrame loop that re-renders its own
 * component on each frame. A handful of those (the dashboard totals) is cheap;
 * a whole page of them is not, so only a few animate at a time and anything
 * beyond the budget renders its final value straight away.
 */
const MAX_ANIMATED = 6;
let animating = 0;

/**
 * Counts from 0 to `value` every time the component mounts or the value changes.
 * Page switches remount the pages, so dashboard/library numbers animate on
 * every navigation as requested.
 */
export function useCountUp(value, duration = 850) {
  const target = Number(value) || 0;
  const [display, setDisplay] = useState(() => (REDUCED_MOTION || animating >= MAX_ANIMATED ? target : 0));

  useEffect(() => {
    if (REDUCED_MOTION || animating >= MAX_ANIMATED) {
      setDisplay(target);
      return undefined;
    }

    animating += 1;
    let frame = 0;
    const started = performance.now();
    const tick = (now) => {
      const progress = Math.min(1, (now - started) / duration);
      const eased = 1 - (1 - progress) ** 3;
      setDisplay(target * eased);
      if (progress < 1) frame = requestAnimationFrame(tick);
      else setDisplay(target);
    };

    setDisplay(0);
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      animating -= 1;
    };
  }, [target, duration]);

  return display;
}

export function AnimatedNumber({ value, duration = 850, decimals = 0, prefix = '', suffix = '', className = '' }) {
  const display = useCountUp(value, duration);
  const formatted = decimals > 0 ? Number(display).toFixed(decimals) : formatNumber(Math.round(display));
  return (
    <span className={`animated-number ${className}`.trim()}>
      {prefix}
      {formatted}
      {suffix}
    </span>
  );
}

export function AnimatedBytes({ value, duration = 850, decimals = 1, className = '' }) {
  const display = useCountUp(value, duration);
  return <span className={`animated-number ${className}`.trim()}>{formatBytes(display, decimals)}</span>;
}

export function AnimatedPercent({ value, duration = 850, className = '' }) {
  const display = useCountUp(value, duration);
  const rounded = Math.round(display);
  return (
    <span className={`animated-number ${className}`.trim()}>
      {Number(value) > 0 && rounded === 0 ? '<1' : rounded}%
    </span>
  );
}

export function AnimatedPlural({ count, singular, plural, duration = 850, className = '' }) {
  const display = useCountUp(count, duration);
  const rounded = Math.round(display);
  return (
    <span className={`animated-number ${className}`.trim()}>
      {formatNumber(rounded)} {rounded === 1 ? singular : plural || `${singular}s`}
    </span>
  );
}
