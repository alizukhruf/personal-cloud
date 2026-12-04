import { useId, useLayoutEffect, useRef } from 'react';

const HEX = 'M60 8 104 33 104 87 60 112 16 87 16 33Z';
const CLOUD = 'M35 75 Q24 75 24 64.5 Q24 55 34 55 Q34 41 49 41 Q61 41 67 50 Q79 48 84 57.5 Q92 60 92 68 Q92 75 84 75 Z';

// Hexagon edges, in the order they assemble.
const HEX_SEGMENTS = [
  [60, 8, 104, 33],
  [104, 33, 104, 87],
  [104, 87, 60, 112],
  [60, 112, 16, 87],
  [16, 87, 16, 33],
  [16, 33, 60, 8],
];

// Cloud circuit lines and their dots (same geometry as LogoMark).
const CLOUD_LINES = [
  [27, 58.5, 72, 58.5],
  [31, 64, 88, 64],
  [27, 69.5, 80, 69.5],
  [47, 53, 72, 53],
];
const CLOUD_DOTS = [
  [27, 58.5],
  [88, 64],
  [27, 69.5],
  [72, 53],
];

const BRANCHES = ['M45 75v7l-5 5', 'M56 75v12', 'M79 75v6l5 5'];
const BRANCH_DOTS = [
  [40, 87],
  [56, 87],
  [84, 86],
];

// Stage cues, in seconds. These mirror logo-animation/scene.html exactly so the
// in-app reveal and the rendered video share one choreography.
const CLOUD_LINE_AT = [2.5, 2.69, 2.88, 3.07];
const CLOUD_DOT_AT = [2.64, 2.83, 3.02, 3.21];
const BRANCH_AT = [3.1, 3.32, 3.54];
const BRANCH_DOT_AT = [3.62, 3.8, 3.98];
const DURATION = 8;

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const smooth = (x) => {
  const t = clamp(x);
  return t * t * (3 - 2 * t);
};
const outCubic = (x) => 1 - Math.pow(1 - clamp(x), 3);
const inOutCubic = (x) => {
  const t = clamp(x);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
};
const outBack = (x, s = 1.2) => {
  const t = clamp(x);
  const c = s + 1;
  return 1 + c * Math.pow(t - 1, 3) + s * Math.pow(t - 1, 2);
};
const seg = (t, a, b, fn) => fn(clamp((t - a) / (b - a)));
const bump = (t, at, len) => Math.max(0, 1 - Math.abs(t - at) / len);

/**
 * Plays the brand-mark reveal in place: the hexagon frame draws edge by edge,
 * the cloud inks itself in, circuits light up, the lock snaps into the centre
 * and the gold hammer slides home. The finished mark is identical to
 * <LogoMark>, so it can replace the static mark anywhere without a layout
 * shift. Pass `replayEvery` (seconds) to loop the choreography — the dashboard
 * hero replays it every 10 s. Honours `prefers-reduced-motion` by rendering
 * the final mark only.
 */
export function LogoReveal({ size = 120, className = '', title, replayEvery = 0 }) {
  const rawId = useId();
  const uid = rawId.replace(/[^a-zA-Z0-9_-]/g, '');
  const svgRef = useRef(null);

  const ringId = `pcr-ring-${uid}`;
  const fillId = `pcr-fill-${uid}`;
  const goldId = `pcr-gold-${uid}`;
  const cyanId = `pcr-cyan-${uid}`;
  const clipId = `pcr-clip-${uid}`;
  const bloomId = `pcr-bloom-${uid}`;
  const lockFlashId = `pcr-lock-${uid}`;
  const hammerFlashId = `pcr-hammer-${uid}`;
  const pulseId = `pcr-pulse-${uid}`;

  useLayoutEffect(() => {
    const svg = svgRef.current;
    if (!svg) return undefined;

    const pick = (name) => svg.querySelector(`[data-lr="${name}"]`);
    const hexSegments = HEX_SEGMENTS.map((_, i) => pick(`hexSeg${i}`));
    const cloudLines = CLOUD_LINES.map((_, i) => pick(`cloudLine${i}`));
    const cloudDots = CLOUD_DOTS.map((_, i) => pick(`cloudDot${i}`));
    const branches = BRANCHES.map((_, i) => pick(`branch${i}`));
    const branchDots = BRANCH_DOTS.map((_, i) => pick(`branchDot${i}`));
    const hexFill = pick('hexFill');
    const hexInner = pick('hexInner');
    const hexBloom = pick('hexBloom');
    const cloudDraw = pick('cloudDraw');
    const cloudDrawBloom = pick('cloudDrawBloom');
    const cloudFill = pick('cloudFill');
    const lock = pick('lock');
    const lockFlash = pick('lockFlash');
    const hammer = pick('hammer');
    const hammerFlash = pick('hammerFlash');
    const finalPulse = pick('finalPulse');
    if (!hexSegments[0] || !cloudDraw || !lock || !hammer) return undefined;

    const render = (time) => {
      const t = clamp(time, 0, DURATION);

      hexSegments.forEach((el, i) => {
        const start = 0.14 + i * 0.19;
        const drawn = seg(t, start, start + 0.46, outCubic);
        el.setAttribute('stroke-dashoffset', (1 - drawn).toFixed(4));
        el.setAttribute('opacity', Math.min(1, drawn * 30).toFixed(3));
      });
      hexFill?.setAttribute('opacity', seg(t, 1.06, 1.86, smooth).toFixed(3));
      hexInner?.setAttribute('opacity', (seg(t, 1.25, 2.0, smooth) * 0.9).toFixed(3));
      hexBloom?.setAttribute('opacity', (seg(t, 1.1, 2.2, smooth) * 0.55).toFixed(3));

      const cloudP = seg(t, 1.62, 2.78, inOutCubic);
      cloudDraw.setAttribute('stroke-dashoffset', (1 - cloudP).toFixed(4));
      cloudDraw.setAttribute('opacity', Math.min(1, cloudP * 30).toFixed(3));
      cloudDrawBloom?.setAttribute('stroke-dashoffset', (1 - cloudP).toFixed(4));
      cloudDrawBloom?.setAttribute(
        'opacity',
        (seg(t, 1.62, 2.78, smooth) * 0.45 * Math.min(1, cloudP * 30)).toFixed(3),
      );
      cloudFill?.setAttribute('opacity', seg(t, 1.95, 2.75, smooth).toFixed(3));

      cloudLines.forEach((el, i) => {
        if (!el) return;
        el.setAttribute('opacity', seg(t, CLOUD_LINE_AT[i], CLOUD_LINE_AT[i] + 0.24, outCubic).toFixed(3));
        const dot = cloudDots[i];
        if (!dot) return;
        const cd = clamp((t - CLOUD_DOT_AT[i]) / 0.26);
        dot.setAttribute('opacity', outCubic(cd).toFixed(3));
        dot.setAttribute('r', (1.7 * (0.55 + 0.45 * outBack(cd, 1.6))).toFixed(2));
      });

      branches.forEach((el, i) => {
        if (!el) return;
        const bp = seg(t, BRANCH_AT[i], BRANCH_AT[i] + 0.34, outCubic);
        el.setAttribute('stroke-dashoffset', (1 - bp).toFixed(4));
        el.setAttribute('opacity', Math.min(1, bp * 30).toFixed(3));
        const dot = branchDots[i];
        if (!dot) return;
        const bd = clamp((t - BRANCH_DOT_AT[i]) / 0.28);
        dot.setAttribute('opacity', outCubic(bd).toFixed(3));
        dot.setAttribute('r', (1.8 * (0.5 + 0.5 * outBack(bd, 1.6))).toFixed(2));
      });

      const lockIn = clamp((t - 3.96) / 0.74);
      lock.setAttribute('opacity', smooth(lockIn).toFixed(3));
      const lk = 0.55 + 0.45 * outBack(lockIn, 1.5);
      lock.setAttribute('transform', `translate(62.5 62) scale(${lk.toFixed(4)}) translate(-62.5 -62)`);
      if (lockFlash) {
        const lf = bump(t, 4.66, 0.42);
        lockFlash.setAttribute('opacity', (lf * 0.9).toFixed(3));
        lockFlash.setAttribute('r', (14 + 5 * lf).toFixed(2));
      }

      const hp = clamp((t - 4.62) / 0.9);
      const he = outBack(hp, 0.9);
      const dx = (1 - he) * 30;
      const dy = (1 - he) * 32;
      const rot = -40 + (1 - he) * -26;
      hammer.setAttribute('opacity', smooth(clamp((t - 4.62) / 0.28)).toFixed(3));
      hammer.setAttribute('transform', `translate(${dx.toFixed(2)} ${dy.toFixed(2)}) rotate(${rot.toFixed(2)} 76 88)`);
      if (hammerFlash) {
        const hf = bump(t, 5.48, 0.36);
        hammerFlash.setAttribute('opacity', (hf * 0.85).toFixed(3));
        hammerFlash.setAttribute('r', (15 + 7 * hf).toFixed(2));
      }

      if (finalPulse) {
        const p = clamp((t - 5.6) / 0.8);
        const amt = Math.sin(Math.PI * p);
        const scale = 0.85 + 0.45 * outCubic(p);
        finalPulse.setAttribute('transform', `translate(60 60) scale(${scale.toFixed(4)}) translate(-60 -60)`);
        finalPulse.setAttribute('opacity', (amt * 0.5).toFixed(3));
      }
    };

    // Hidden by a responsive breakpoint: paint the finished mark, skip the loop.
    if (!svg.getClientRects().length) {
      render(DURATION);
      return undefined;
    }

    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      render(DURATION);
      return undefined;
    }

    render(0);
    // A positive `replayEvery` turns the one-shot reveal into a loop: the
    // choreography runs for DURATION seconds, holds the finished mark for the
    // rest of the cycle, then starts over.
    const cycleSeconds = Number(replayEvery) > 0 ? Math.max(DURATION, Number(replayEvery)) : 0;
    let raf = 0;
    const started = performance.now();
    const tick = (now) => {
      const elapsed = (now - started) / 1000;
      const t = cycleSeconds ? elapsed % cycleSeconds : Math.min(elapsed, DURATION);
      render(t);
      if (cycleSeconds || elapsed < DURATION) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [replayEvery]);

  return (
    <svg
      ref={svgRef}
      width={size}
      height={size}
      viewBox="0 0 120 120"
      className={`logo-mark logo-reveal ${className}`.trim()}
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : 'true'}
      aria-label={title || undefined}
      focusable="false"
    >
      {title ? <title>{title}</title> : null}
      <defs>
        <linearGradient id={ringId} x1="12" y1="6" x2="108" y2="114" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#5ceaff" />
          <stop offset="0.5" stopColor="#22b6ff" />
          <stop offset="1" stopColor="#2f6bff" />
        </linearGradient>
        <radialGradient id={fillId} cx="0.5" cy="0.34" r="0.82">
          <stop offset="0" stopColor="#1d528f" />
          <stop offset="0.55" stopColor="#12335b" />
          <stop offset="1" stopColor="#091a30" />
        </radialGradient>
        <linearGradient id={goldId} x1="62" y1="70" x2="92" y2="98" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#ffe9b6" />
          <stop offset="0.5" stopColor="#f3c56a" />
          <stop offset="1" stopColor="#d89a32" />
        </linearGradient>
        <linearGradient id={cyanId} x1="24" y1="40" x2="94" y2="78" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#9beeff" />
          <stop offset="0.55" stopColor="#35c6ff" />
          <stop offset="1" stopColor="#2f8dff" />
        </linearGradient>
        <clipPath id={clipId}>
          <path d={CLOUD} />
        </clipPath>
        <filter id={bloomId} x="-40%" y="-40%" width="180%" height="180%">
          <feGaussianBlur stdDeviation="3.2" />
        </filter>
        <radialGradient id={lockFlashId}>
          <stop offset="0" stopColor="#8ff0ff" stopOpacity="0.9" />
          <stop offset="1" stopColor="#2f8dff" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={hammerFlashId}>
          <stop offset="0" stopColor="#ffe6ae" stopOpacity="0.9" />
          <stop offset="1" stopColor="#f3b04a" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={pulseId}>
          <stop offset="0" stopColor="#57c8ff" stopOpacity="0.5" />
          <stop offset="1" stopColor="#2f8dff" stopOpacity="0" />
        </radialGradient>
      </defs>

      <path
        data-lr="hexBloom"
        d={HEX}
        fill="none"
        stroke="#33c6ff"
        strokeWidth="7.4"
        strokeLinejoin="round"
        filter={`url(#${bloomId})`}
        opacity="0"
      />
      <path data-lr="hexFill" d={HEX} fill={`url(#${fillId})`} opacity="0" />
      <path
        data-lr="hexInner"
        d={HEX}
        fill="none"
        stroke="rgba(120, 220, 255, 0.28)"
        strokeWidth="1.4"
        strokeLinejoin="round"
        transform="translate(60 60) scale(0.86) translate(-60 -60)"
        opacity="0"
      />

      <g fill="none" stroke={`url(#${ringId})`} strokeWidth="9" strokeLinecap="round" strokeLinejoin="round">
        {HEX_SEGMENTS.map(([x1, y1, x2, y2], i) => (
          <line
            key={`seg-${x2}-${y2}`}
            data-lr={`hexSeg${i}`}
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            pathLength="1"
            strokeDasharray="1"
            strokeDashoffset="1"
          />
        ))}
      </g>

      <g clipPath={`url(#${clipId})`}>
        <path data-lr="cloudFill" d={CLOUD} fill="rgba(9, 38, 74, 0.82)" opacity="0" />
        {CLOUD_LINES.map(([x1, y1, x2, y2], i) => (
          <g key={`line-${x2}-${y2}`} data-lr={`cloudLine${i}`} opacity="0">
            <line
              x1={x1}
              y1={y1}
              x2={x2}
              y2={y2}
              stroke="rgba(84, 176, 255, 0.9)"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </g>
        ))}
        <g fill="#6fc9ff">
          {CLOUD_DOTS.map(([cx, cy], i) => (
            <circle key={`dot-${cx}-${cy}`} data-lr={`cloudDot${i}`} cx={cx} cy={cy} r="1.7" opacity="0" />
          ))}
        </g>
      </g>

      <path
        data-lr="cloudDrawBloom"
        d={CLOUD}
        fill="none"
        stroke="#45c9ff"
        strokeWidth="5.6"
        strokeLinejoin="round"
        strokeLinecap="round"
        pathLength="1"
        strokeDasharray="1"
        strokeDashoffset="1"
        filter={`url(#${bloomId})`}
        opacity="0"
      />
      <path
        data-lr="cloudDraw"
        d={CLOUD}
        fill="none"
        stroke={`url(#${cyanId})`}
        strokeWidth="2.8"
        strokeLinejoin="round"
        strokeLinecap="round"
        pathLength="1"
        strokeDasharray="1"
        strokeDashoffset="1"
      />

      <g stroke="rgba(84, 176, 255, 0.85)" strokeWidth="1.5" strokeLinecap="round" fill="none">
        {BRANCHES.map((d, i) => (
          <path key={d} data-lr={`branch${i}`} d={d} pathLength="1" strokeDasharray="1" strokeDashoffset="1" />
        ))}
      </g>
      <g fill="#6fc9ff">
        {BRANCH_DOTS.map(([cx, cy], i) => (
          <circle key={`bd-${cx}-${cy}`} data-lr={`branchDot${i}`} cx={cx} cy={cy} r="1.8" opacity="0" />
        ))}
      </g>

      <circle data-lr="lockFlash" cx="62.5" cy="62" r="14" fill={`url(#${lockFlashId})`} opacity="0" />
      <g data-lr="lock" opacity="0">
        <path
          d="M57 57v-4.6a5.6 5.6 0 0 1 11.2 0V57"
          fill="none"
          stroke="#4ad6ff"
          strokeWidth="2.6"
          strokeLinecap="round"
        />
        <rect x="52" y="56" width="21" height="15.5" rx="3.6" fill="#22bdf2" stroke="#9af1ff" strokeWidth="1.1" />
        <circle cx="62.5" cy="62.6" r="2.1" fill="#082033" />
        <path d="M62.5 64v3" stroke="#082033" strokeWidth="1.7" strokeLinecap="round" />
      </g>

      <circle data-lr="hammerFlash" cx="73" cy="86" r="15" fill={`url(#${hammerFlashId})`} opacity="0" />
      <g data-lr="hammer">
        <g transform="rotate(-40 76 88)">
          <rect x="73.4" y="81" width="4.4" height="19" rx="2.2" fill={`url(#${goldId})`} />
          <rect x="66.4" y="75" width="18.4" height="7.6" rx="2.6" fill={`url(#${goldId})`} />
          <rect x="66.4" y="75" width="6" height="7.6" rx="2.2" fill="#ffeec4" opacity="0.72" />
        </g>
      </g>

      <circle data-lr="finalPulse" cx="60" cy="60" r="60" fill={`url(#${pulseId})`} opacity="0" />
    </svg>
  );
}

export default LogoReveal;
