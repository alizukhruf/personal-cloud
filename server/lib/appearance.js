/**
 * Appearance preferences live as a single JSON object on
 * `user_settings.appearance_json` (theme, accent colour, page background,
 * hero treatment and interface tuning). The client always sends the whole
 * object, so everything is validated and normalised here before it is written
 * to the database. Unknown keys are dropped, which keeps old clients and
 * future fields harmless.
 */

export const APPEARANCE_THEMES = [
  'silver',
  'aurora',
  'midnight',
  'ocean',
  'forest',
  'sunset',
  'rose',
  'slate',
  'royal',
];

/** Dark or light paper; `system` follows the operating system at paint time. */
export const APPEARANCE_SCHEMES = ['dark', 'light', 'system'];

export const BACKGROUND_MODES = ['theme', 'solid', 'gradient', 'image'];
export const HERO_STYLES = ['transparent', 'tint'];

/** Uploaded wallpapers are stored inline, so they must stay below the 1 MB JSON body limit. */
export const BACKGROUND_IMAGE_MAX_LENGTH = 900_000;

const BACKGROUND_IMAGE_RE = /^data:image\/(?:png|jpe?g|webp);base64,[a-z0-9+/=\s]+$/i;
const HEX_RE = /^#[0-9a-f]{6}$/i;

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

function clampInt(value, min, max, fallback) {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function text(value, maxLength) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function colour(value, fallback) {
  const hex = text(value, 7);
  return HEX_RE.test(hex) ? hex.toLowerCase() : fallback;
}

function flag(value, fallback) {
  if (value === undefined || value === null) return fallback;
  return Boolean(value);
}

function imageData(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > BACKGROUND_IMAGE_MAX_LENGTH) return '';
  return BACKGROUND_IMAGE_RE.test(trimmed) ? trimmed : '';
}

export function normalizeAppearance(raw) {
  const rawSource = raw && typeof raw === 'object' ? raw : {};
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
  return {
    designVersion: DEFAULT_APPEARANCE.designVersion,
    theme: APPEARANCE_THEMES.includes(source.theme) ? source.theme : DEFAULT_APPEARANCE.theme,
    scheme: APPEARANCE_SCHEMES.includes(source.scheme) ? source.scheme : DEFAULT_APPEARANCE.scheme,
    accent: HEX_RE.test(text(source.accent, 7)) ? text(source.accent, 7).toLowerCase() : '',
    backgroundMode: BACKGROUND_MODES.includes(source.backgroundMode)
      ? source.backgroundMode
      : DEFAULT_APPEARANCE.backgroundMode,
    backgroundSolid: colour(source.backgroundSolid, DEFAULT_APPEARANCE.backgroundSolid),
    backgroundFrom: colour(source.backgroundFrom, DEFAULT_APPEARANCE.backgroundFrom),
    backgroundTo: colour(source.backgroundTo, DEFAULT_APPEARANCE.backgroundTo),
    backgroundImage: imageData(source.backgroundImage),
    backgroundImageName: text(source.backgroundImageName, 120),
    backgroundDim: clampInt(source.backgroundDim, 0, 90, DEFAULT_APPEARANCE.backgroundDim),
    backgroundBlur: clampInt(source.backgroundBlur, 0, 30, DEFAULT_APPEARANCE.backgroundBlur),
    radius: clampInt(source.radius, 8, 28, DEFAULT_APPEARANCE.radius),
    fontScale: clampInt(source.fontScale, 85, 120, DEFAULT_APPEARANCE.fontScale),
    heroStyle: HERO_STYLES.includes(source.heroStyle) ? source.heroStyle : DEFAULT_APPEARANCE.heroStyle,
    glass: flag(source.glass, DEFAULT_APPEARANCE.glass),
    ambient: flag(source.ambient, DEFAULT_APPEARANCE.ambient),
    reduceMotion: flag(source.reduceMotion, DEFAULT_APPEARANCE.reduceMotion),
  };
}

/** Parse the stored JSON column without ever throwing on corrupt data. */
export function parseAppearance(raw) {
  if (!raw) return { ...DEFAULT_APPEARANCE };
  try {
    return normalizeAppearance(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_APPEARANCE };
  }
}
