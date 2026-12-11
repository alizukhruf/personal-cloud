/**
 * Appearance options shared by the Settings page and the runtime provider.
 *
 * The theme presets themselves live in `theme.css` (one `[data-theme="…"]`
 * block per preset). This module only knows their name, their swatch colours
 * and the defaults, so the picker can be rendered without duplicating styling.
 */

export const THEME_PRESETS = [
  {
    id: 'silver',
    name: 'Silver',
    hint: 'Silver mist, graphite and filled folders',
    accent: '#66717d',
    swatch: '#e9ecef',
    dots: ['#eef1f4', '#c3ccd5', '#4c565f'],
  },
  {
    id: 'aurora',
    name: 'Aurora',
    hint: 'Indigo sky, cyan and blue light',
    accent: '#60a5fa',
    swatch: '#17264a',
    dots: ['#22d3ee', '#60a5fa', '#7dd3fc'],
  },
  {
    id: 'midnight',
    name: 'Midnight',
    hint: 'Near-black with cool blue neon',
    accent: '#5b9dff',
    swatch: '#0a1122',
    dots: ['#22d3ee', '#5b9dff', '#7dd3fc'],
  },
  {
    id: 'ocean',
    name: 'Ocean',
    hint: 'Deep teal water and sea glass',
    accent: '#2dd4bf',
    swatch: '#062a33',
    dots: ['#2dd4bf', '#38bdf8', '#5eead4'],
  },
  {
    id: 'forest',
    name: 'Forest',
    hint: 'Pine shadow with emerald light',
    accent: '#34d399',
    swatch: '#07231c',
    dots: ['#34d399', '#a3e635', '#22d3ee'],
  },
  {
    id: 'sunset',
    name: 'Sunset',
    hint: 'Warm wine, amber and rose',
    accent: '#fb923c',
    swatch: '#261117',
    dots: ['#fb923c', '#f472b6', '#fbbf24'],
  },
  {
    id: 'rose',
    name: 'Rose',
    hint: 'Berry wine with soft pink',
    accent: '#f472b6',
    swatch: '#24101d',
    dots: ['#f472b6', '#fb7185', '#fda4af'],
  },
  {
    id: 'slate',
    name: 'Slate',
    hint: 'Quiet graphite and silver',
    accent: '#94a3b8',
    swatch: '#12161d',
    dots: ['#94a3b8', '#cbd5e1', '#60a5fa'],
  },
  {
    id: 'royal',
    name: 'Royal',
    hint: 'Royal blue with gold',
    accent: '#4f7df5',
    swatch: '#0d1733',
    dots: ['#3b82f6', '#4f7df5', '#7dd3fc'],
  },
];

export const ACCENT_PRESETS = [
  '#66717d',
  '#60a5fa',
  '#22d3ee',
  '#34d399',
  '#fbbf24',
  '#fb923c',
  '#f472b6',
  '#f43f5e',
  '#94a3b8',
];

export const BACKGROUND_MODES = [
  { value: 'theme', label: 'Theme', hint: 'Use the colours of the selected theme.' },
  { value: 'solid', label: 'Solid', hint: 'A single flat colour.' },
  { value: 'gradient', label: 'Gradient', hint: 'Two colours blending top to bottom.' },
  { value: 'image', label: 'Image', hint: 'Your own wallpaper behind the interface.' },
];

/**
 * Light or dark. Every theme preset ships both schemes: the preset decides the
 * hue ramp, the scheme decides whether the surfaces are painted dark or on
 * paper. `system` follows the operating system and re-applies when it changes.
 */
export const SCHEME_MODES = [
  { value: 'dark', label: 'Dark', hint: 'The near-black workspace.' },
  { value: 'light', label: 'Light', hint: 'Bright surfaces for daylight.' },
  { value: 'system', label: 'System', hint: 'Follow the operating system.' },
];

export const DEFAULT_APPEARANCE = Object.freeze({
  designVersion: 2,
  theme: 'silver',
  scheme: 'light',
  accent: '',
  backgroundMode: 'theme',
  backgroundSolid: '#e9ecef',
  backgroundFrom: '#eef1f4',
  backgroundTo: '#d9e0e7',
  backgroundImage: '',
  backgroundImageName: '',
  backgroundDim: 45,
  backgroundBlur: 0,
  radius: 14,
  fontScale: 100,
  heroStyle: 'transparent',
  glass: false,
  ambient: false,
  reduceMotion: false,
});

const THEME_IDS = THEME_PRESETS.map((theme) => theme.id);
const SCHEME_IDS = SCHEME_MODES.map((scheme) => scheme.value);
const HEX_RE = /^#[0-9a-f]{6}$/i;
const IMAGE_RE = /^data:image\/(?:png|jpe?g|webp);base64,[a-z0-9+/=\s]+$/i;
const IMAGE_MAX_LENGTH = 900_000;
const STORAGE_KEY = 'pc.appearance';
const LIGHT_QUERY = '(prefers-color-scheme: light)';

function clampInt(value, min, max, fallback) {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function shortText(value, length) {
  return typeof value === 'string' ? value.trim().slice(0, length) : '';
}

function colour(value, fallback) {
  const hex = shortText(value, 7);
  return HEX_RE.test(hex) ? hex.toLowerCase() : fallback;
}

/** Merge a stored/partial object with the defaults and drop anything invalid. */
export function normalizeAppearance(raw) {
  const rawSource = raw && typeof raw === 'object' ? raw : {};
  // One-time migration to the finalized silver design. Existing accounts may
  // have the old Aurora/dark defaults saved; after this version is stored,
  // later user choices in Settings are preserved normally.
  const source =
    Number(rawSource.designVersion || 0) < DEFAULT_APPEARANCE.designVersion
      ? {
          ...rawSource,
          designVersion: DEFAULT_APPEARANCE.designVersion,
          theme: DEFAULT_APPEARANCE.theme,
          scheme: DEFAULT_APPEARANCE.scheme,
          accent: '',
          backgroundMode: 'theme',
          backgroundImage: '',
          backgroundImageName: '',
          ambient: false,
        }
      : rawSource;
  const image = typeof source.backgroundImage === 'string' ? source.backgroundImage.trim() : '';
  const validImage = image && image.length <= IMAGE_MAX_LENGTH && IMAGE_RE.test(image) ? image : '';
  return {
    designVersion: DEFAULT_APPEARANCE.designVersion,
    theme: THEME_IDS.includes(source.theme) ? source.theme : DEFAULT_APPEARANCE.theme,
    scheme: SCHEME_IDS.includes(source.scheme) ? source.scheme : DEFAULT_APPEARANCE.scheme,
    accent: HEX_RE.test(shortText(source.accent, 7)) ? shortText(source.accent, 7).toLowerCase() : '',
    backgroundMode: BACKGROUND_MODES.some((mode) => mode.value === source.backgroundMode)
      ? source.backgroundMode
      : DEFAULT_APPEARANCE.backgroundMode,
    backgroundSolid: colour(source.backgroundSolid, DEFAULT_APPEARANCE.backgroundSolid),
    backgroundFrom: colour(source.backgroundFrom, DEFAULT_APPEARANCE.backgroundFrom),
    backgroundTo: colour(source.backgroundTo, DEFAULT_APPEARANCE.backgroundTo),
    backgroundImage: validImage,
    backgroundImageName: validImage ? shortText(source.backgroundImageName, 120) : '',
    backgroundDim: clampInt(source.backgroundDim, 0, 90, DEFAULT_APPEARANCE.backgroundDim),
    backgroundBlur: clampInt(source.backgroundBlur, 0, 30, DEFAULT_APPEARANCE.backgroundBlur),
    radius: clampInt(source.radius, 8, 28, DEFAULT_APPEARANCE.radius),
    fontScale: clampInt(source.fontScale, 85, 120, DEFAULT_APPEARANCE.fontScale),
    heroStyle: source.heroStyle === 'tint' ? 'tint' : 'transparent',
    glass: source.glass === undefined ? DEFAULT_APPEARANCE.glass : Boolean(source.glass),
    ambient: source.ambient === undefined ? DEFAULT_APPEARANCE.ambient : Boolean(source.ambient),
    reduceMotion: source.reduceMotion === undefined ? DEFAULT_APPEARANCE.reduceMotion : Boolean(source.reduceMotion),
  };
}

/* Colour helpers -------------------------------------------------------- */

export function hexToRgb(hex) {
  const value = HEX_RE.test(shortText(hex, 7)) ? hex.slice(1) : '60a5fa';
  return {
    r: Number.parseInt(value.slice(0, 2), 16),
    g: Number.parseInt(value.slice(2, 4), 16),
    b: Number.parseInt(value.slice(4, 6), 16),
  };
}

export function rgbTriple(hex) {
  const { r, g, b } = hexToRgb(hex);
  return `${r}, ${g}, ${b}`;
}

export function rgba(hex, alpha) {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** Mix two hex colours. `ratio` is how much of `target` ends up in the result. */
export function mixHex(hex, target, ratio) {
  const from = hexToRgb(hex);
  const to = hexToRgb(target);
  const amount = Math.min(1, Math.max(0, ratio));
  const channel = (a, b) =>
    Math.round(a + (b - a) * amount)
      .toString(16)
      .padStart(2, '0');
  return `#${channel(from.r, to.r)}${channel(from.g, to.g)}${channel(from.b, to.b)}`;
}

/* Persistence helpers --------------------------------------------------- */

export function readCachedAppearance() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return normalizeAppearance(raw ? JSON.parse(raw) : null);
  } catch {
    return { ...DEFAULT_APPEARANCE };
  }
}

export function writeCachedAppearance(appearance) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(appearance));
  } catch {
    /* full or blocked storage is not fatal */
  }
}

/* Runtime application --------------------------------------------------- */

const ACCENT_PROPERTIES = [
  '--accent',
  '--accent-strong',
  '--accent-soft',
  '--accent-rgb',
  '--link',
  '--grad-a',
  '--grad-b',
  '--grad-c',
];

/** The scheme that is actually painted right now (`system` is resolved here). */
export function resolveScheme(scheme) {
  if (scheme === 'light') return 'light';
  if (scheme === 'system' && typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia(LIGHT_QUERY).matches ? 'light' : 'dark';
  }
  return 'dark';
}

/**
 * Re-run `onChange` when the operating system flips between light and dark.
 * Returns an unsubscribe function; a no-op unless the stored scheme is
 * `system`.
 */
export function watchScheme(scheme, onChange) {
  if (scheme !== 'system' || typeof window === 'undefined' || !window.matchMedia) return () => {};
  const query = window.matchMedia(LIGHT_QUERY);
  const handler = () => onChange(resolveScheme('system'));
  query.addEventListener('change', handler);
  return () => query.removeEventListener('change', handler);
}

/**
 * Push the appearance onto <html> and <body>. Theme colours themselves come
 * from the `[data-theme]` blocks in theme.css; only the user overrides (accent,
 * radius, text size, page background) are written inline, and inline values are
 * removed again when the user returns to the theme default.
 *
 * `data-scheme` is the one attribute the light layer keys off. A custom accent
 * is re-tinted for paper: on white the preset blues and ambers are too light to
 * carry white label text, so the light scheme mixes the same hue towards black.
 */
export function applyAppearance(appearance) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const body = document.body;
  const scheme = resolveScheme(appearance.scheme);
  const light = scheme === 'light';

  root.dataset.theme = appearance.theme;
  root.dataset.scheme = scheme;
  root.style.colorScheme = scheme;
  root.dataset.hero = appearance.heroStyle;
  root.dataset.glass = appearance.glass ? 'true' : 'false';
  root.dataset.ambient = appearance.ambient ? 'true' : 'false';
  root.dataset.motion = appearance.reduceMotion ? 'reduce' : 'full';
  root.dataset.bg = appearance.backgroundMode;

  root.style.setProperty('--ui-radius', `${appearance.radius}px`);
  root.style.setProperty('--ui-font-scale', String(appearance.fontScale / 100));

  if (appearance.accent) {
    const accent = light ? mixHex(appearance.accent, '#000000', 0.24) : appearance.accent;
    root.style.setProperty('--accent', accent);
    root.style.setProperty('--accent-strong', mixHex(accent, '#000000', light ? 0.28 : 0.2));
    root.style.setProperty('--accent-soft', rgba(accent, light ? 0.14 : 0.26));
    root.style.setProperty('--accent-rgb', rgbTriple(accent));
    root.style.setProperty('--link', light ? mixHex(accent, '#000000', 0.16) : mixHex(accent, '#ffffff', 0.52));
    root.style.setProperty('--grad-a', mixHex(accent, light ? '#000000' : '#ffffff', light ? 0.16 : 0.3));
    root.style.setProperty('--grad-b', accent);
    // The custom accent owns the whole ramp: the third leg cools towards cyan
    // instead of falling back to the theme's own (blue) end stop.
    root.style.setProperty('--grad-c', mixHex(accent, light ? '#0e7490' : '#22d3ee', 0.45));
  } else {
    for (const property of ACCENT_PROPERTIES) root.style.removeProperty(property);
  }

  // Page background: the stylesheet handles `theme`; everything else is inline
  // so no extra attribute selector is needed for plain colours.
  if (body) {
    body.style.removeProperty('background-image');
    body.style.removeProperty('background-color');
    body.style.removeProperty('background-size');
    body.style.removeProperty('background-attachment');
    body.style.removeProperty('background-position');
    if (appearance.backgroundMode === 'solid') {
      body.style.backgroundColor = appearance.backgroundSolid;
      body.style.backgroundImage = 'none';
    } else if (appearance.backgroundMode === 'gradient') {
      body.style.backgroundColor = appearance.backgroundTo;
      body.style.backgroundImage = `linear-gradient(160deg, ${appearance.backgroundFrom} 0%, ${appearance.backgroundTo} 100%)`;
      body.style.backgroundAttachment = 'fixed';
    } else if (appearance.backgroundMode === 'image' && appearance.backgroundImage) {
      // The wallpaper itself is a fixed layer rendered by <AppBackground>, so
      // the body only needs a base colour behind it.
      body.style.backgroundColor = light ? '#e9ecef' : '#22282f';
      body.style.backgroundImage = 'none';
    }
  }
}

/** Data for the fixed wallpaper layer, or null when no image is configured. */
export function backgroundLayer(appearance) {
  if (appearance.backgroundMode !== 'image' || !appearance.backgroundImage) return null;
  return {
    image: appearance.backgroundImage,
    dim: Math.min(0.9, Math.max(0, appearance.backgroundDim / 100)),
    blur: Math.min(30, Math.max(0, appearance.backgroundBlur)),
  };
}
