import { useId } from 'react';

const HEX = 'M60 8 104 33 104 87 60 112 16 87 16 33Z';
const CLOUD = 'M35 75 Q24 75 24 64.5 Q24 55 34 55 Q34 41 49 41 Q61 41 67 50 Q79 48 84 57.5 Q92 60 92 68 Q92 75 84 75 Z';

/**
 * The Personal Cloud brand mark: a cyan shield holding a circuit cloud with a
 * lock and a gold hammer (The Logic Forge). Rendered as inline SVG so it scales
 * crisply in the sidebar, top bar, login screen and browser tab.
 */
export function LogoMark({ size = 40, className = '', title }) {
  const rawId = useId();
  const uid = rawId.replace(/[^a-zA-Z0-9_-]/g, '');
  const ringId = `pc-ring-${uid}`;
  const fillId = `pc-fill-${uid}`;
  const goldId = `pc-gold-${uid}`;
  const cyanId = `pc-cyan-${uid}`;
  const cloudClipId = `pc-cloud-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 120 120"
      className={`logo-mark ${className}`.trim()}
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
        <clipPath id={cloudClipId}>
          <path d={CLOUD} />
        </clipPath>
      </defs>

      <path d={HEX} fill={`url(#${fillId})`} stroke={`url(#${ringId})`} strokeWidth="9" strokeLinejoin="round" />
      <path
        d={HEX}
        fill="none"
        stroke="rgba(120, 220, 255, 0.28)"
        strokeWidth="1.4"
        strokeLinejoin="round"
        transform="translate(60 60) scale(0.86) translate(-60 -60)"
      />

      <g clipPath={`url(#${cloudClipId})`}>
        <path d={CLOUD} fill="rgba(9, 38, 74, 0.82)" />
        <g stroke="rgba(84, 176, 255, 0.9)" strokeWidth="1.5" strokeLinecap="round">
          <line x1="27" y1="58.5" x2="72" y2="58.5" />
          <line x1="31" y1="64" x2="88" y2="64" />
          <line x1="27" y1="69.5" x2="80" y2="69.5" />
          <line x1="47" y1="53" x2="72" y2="53" />
        </g>
        <g fill="#6fc9ff">
          <circle cx="27" cy="58.5" r="1.7" />
          <circle cx="88" cy="64" r="1.7" />
          <circle cx="27" cy="69.5" r="1.7" />
          <circle cx="72" cy="53" r="1.7" />
        </g>
      </g>
      <path d={CLOUD} fill="none" stroke={`url(#${cyanId})`} strokeWidth="2.8" strokeLinejoin="round" />

      <g stroke="rgba(84, 176, 255, 0.85)" strokeWidth="1.5" strokeLinecap="round" fill="none">
        <path d="M45 75v7l-5 5" />
        <path d="M56 75v12" />
        <path d="M79 75v6l5 5" />
      </g>
      <g fill="#6fc9ff">
        <circle cx="40" cy="87" r="1.8" />
        <circle cx="56" cy="87" r="1.8" />
        <circle cx="84" cy="86" r="1.8" />
      </g>

      <g>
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

      <g transform="rotate(-40 76 88)">
        <rect x="73.4" y="81" width="4.4" height="19" rx="2.2" fill={`url(#${goldId})`} />
        <rect x="66.4" y="75" width="18.4" height="7.6" rx="2.6" fill={`url(#${goldId})`} />
        <rect x="66.4" y="75" width="6" height="7.6" rx="2.2" fill="#ffeec4" opacity="0.72" />
      </g>
    </svg>
  );
}

export default LogoMark;
