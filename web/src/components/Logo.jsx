import { useId } from 'react';

/**
 * The Personal Cloud brand mark: a silver P overlapping a graphite C, with a
 * silver cloud outline and dashed circle behind them. Rendered as inline SVG
 * so the same mark is used by web, desktop and mobile.
 */
export function LogoMark({ size = 40, className = '', title }) {
  const rawId = useId();
  const uid = rawId.replace(/[^a-zA-Z0-9_-]/g, '');
  const cloudId = `pc-cloudline-${uid}`;
  const pId = `pc-p-${uid}`;
  const cId = `pc-c-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="90 40 420 390"
      className={`logo-mark ${className}`.trim()}
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : 'true'}
      aria-label={title || undefined}
      focusable="false"
    >
      {title ? <title>{title}</title> : null}
      <defs>
        <linearGradient id={cloudId} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#c3ccd5" />
          <stop offset="0.55" stopColor="#eef1f4" />
          <stop offset="1" stopColor="#8a95a1" />
        </linearGradient>
        <linearGradient id={pId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#eef1f4" />
          <stop offset="0.55" stopColor="#c3ccd5" />
          <stop offset="1" stopColor="#8a95a1" />
        </linearGradient>
        <linearGradient id={cId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#7c8794" />
          <stop offset="0.55" stopColor="#4c565f" />
          <stop offset="1" stopColor="#22282f" />
        </linearGradient>
      </defs>
      <circle cx="300" cy="228" r="202" fill="none" stroke="#cbd3db" strokeWidth="3" strokeDasharray="5 9" />
      <path
        d="M145 318C104 272 126 206 182 190c14-56 76-88 132-68 36-30 102-14 126 38 48 16 62 80 28 132"
        fill="none"
        stroke={`url(#${cloudId})`}
        strokeWidth="14"
        strokeLinecap="round"
      />
      <path d="M455 202a106 106 0 1 0 0 146" fill="none" stroke={`url(#${cId})`} strokeWidth="46" />
      <path
        fillRule="evenodd"
        d="M205 392V154h70a73 73 0 0 1 0 146h-24v92zM251 196h24a31 31 0 0 1 0 62h-24z"
        fill={`url(#${pId})`}
      />
    </svg>
  );
}

export default LogoMark;
