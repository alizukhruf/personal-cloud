import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  ImagePlus,
  Layers,
  Loader2,
  Monitor,
  Moon,
  Palette,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
} from 'lucide-react';
import { useAppearance } from '../context/AppearanceContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import {
  ACCENT_PRESETS,
  BACKGROUND_MODES,
  DEFAULT_APPEARANCE,
  SCHEME_MODES,
  THEME_PRESETS,
} from '../lib/appearance.js';
import { prepareBackgroundImage } from '../lib/images.js';

const SAVE_DELAY = 450;

function StudioRange({ label, value, min, max, step = 1, suffix = '', onChange }) {
  return (
    <label className="studio-range">
      <span className="studio-range__head">
        <span className="studio-range__label">{label}</span>
        <span className="studio-range__value">
          {value}
          {suffix}
        </span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </label>
  );
}

function StudioToggle({ title, text, checked, onChange }) {
  return (
    <label className="toggle-row">
      <span>
        <span className="toggle-row__title">{title}</span>
        <span className="toggle-row__text">{text}</span>
      </span>
      <input
        type="checkbox"
        className="toggle"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  );
}

/**
 * Live appearance editor rendered inside Settings → Appearance.
 * Theme and accent changes save right away; sliders preview instantly and
 * commit once the user stops moving them.
 */
export function AppearanceStudio() {
  const { appearance, preview, save, busy } = useAppearance();
  const toast = useToast();
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef(null);
  const timerRef = useRef(0);
  const pendingRef = useRef({});

  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  const commit = useCallback(
    async (patch) => {
      window.clearTimeout(timerRef.current);
      pendingRef.current = {};
      try {
        await save(patch);
      } catch (error) {
        toast.error(error.message || 'Your appearance settings could not be saved.');
      }
    },
    [save, toast],
  );

  const commitSoon = useCallback(
    (patch) => {
      pendingRef.current = { ...pendingRef.current, ...patch };
      window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        const queued = pendingRef.current;
        pendingRef.current = {};
        if (!Object.keys(queued).length) return;
        save(queued).catch((error) => {
          toast.error(error.message || 'Your appearance settings could not be saved.');
        });
      }, SAVE_DELAY);
    },
    [save, toast],
  );

  const slide = (patch) => {
    preview(patch);
    commitSoon(patch);
  };

  const handleWallpaper = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast.error('Choose an image file such as PNG, JPEG or WebP.');
      return;
    }
    setUploading(true);
    try {
      const dataUrl = await prepareBackgroundImage(file);
      await commit({
        backgroundImage: dataUrl,
        backgroundImageName: file.name.slice(0, 80),
        backgroundMode: 'image',
      });
      toast.success('Wallpaper updated.');
    } catch (error) {
      toast.error(error.message || 'That image could not be used.');
    } finally {
      setUploading(false);
    }
  };

  const useDefaultAccent = appearance.accent === '';
  const mode = appearance.backgroundMode;
  const themeAccent = THEME_PRESETS.find((theme) => theme.id === appearance.theme)?.accent || '#60a5fa';

  return (
    <div className="studio" aria-busy={busy ? 'true' : 'false'}>
      {/* Always mounted so the Image mode button can open the picker before a
          wallpaper exists. */}
      <input ref={fileRef} type="file" accept="image/*" className="studio-photo__input" onChange={handleWallpaper} />
      <div className="studio__block">
        <div className="studio__head">
          <Palette size={16} />
          <span className="studio__label">Colour theme</span>
          {busy && <Loader2 size={14} className="studio__spinner" aria-label="Saving" />}
        </div>
        <div className="theme-grid" role="radiogroup" aria-label="Colour theme">
          {THEME_PRESETS.map((theme) => {
            const active = appearance.theme === theme.id;
            return (
              <button
                key={theme.id}
                type="button"
                role="radio"
                aria-checked={active}
                title={theme.hint}
                className={`theme-chip ${active ? 'is-active' : ''}`}
                onClick={() => commit({ theme: theme.id })}
              >
                <span className="theme-chip__swatch" style={{ background: theme.swatch }}>
                  {theme.dots.map((dot) => (
                    <span key={dot} className="theme-chip__dot" style={{ background: dot }} />
                  ))}
                </span>
                <span className="theme-chip__name">{theme.name}</span>
                {active && <Check size={13} className="theme-chip__check" />}
              </button>
            );
          })}
        </div>
        <p className="studio__hint">Themes repaint the whole app: panels, sidebar, buttons and highlights.</p>
      </div>

      <div className="studio__block">
        <div className="studio__head">
          {appearance.scheme === 'light' ? (
            <Sun size={16} />
          ) : appearance.scheme === 'system' ? (
            <Monitor size={16} />
          ) : (
            <Moon size={16} />
          )}
          <span className="studio__label">Light or dark</span>
        </div>
        <div className="studio-modes" role="radiogroup" aria-label="Light or dark">
          {SCHEME_MODES.map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={appearance.scheme === option.value}
              title={option.hint}
              className={`studio-mode ${appearance.scheme === option.value ? 'is-active' : ''}`}
              onClick={() => {
                if (appearance.scheme !== option.value) commit({ scheme: option.value });
              }}
            >
              {option.label}
            </button>
          ))}
        </div>
        <p className="studio__hint">
          Every theme is drawn twice — on near-black and on paper. System follows your device.
        </p>
      </div>

      <div className="studio__block">
        <div className="studio__head">
          <Sparkles size={16} />
          <span className="studio__label">Accent colour</span>
        </div>
        <div className="accent-row">
          <button
            type="button"
            className={`accent-swatch accent-swatch--auto ${useDefaultAccent ? 'is-active' : ''}`}
            onClick={() => commit({ accent: '' })}
            title="Use the theme accent"
            aria-label="Use the theme accent"
          >
            <Sparkles size={14} />
          </button>
          {ACCENT_PRESETS.map((colour) => (
            <button
              key={colour}
              type="button"
              className={`accent-swatch ${appearance.accent === colour ? 'is-active' : ''}`}
              style={{ '--swatch': colour }}
              onClick={() => commit({ accent: colour })}
              aria-label={`Accent ${colour}`}
              title={colour}
            />
          ))}
          <label className="accent-custom" title="Pick any colour">
            <input
              type="color"
              value={appearance.accent || themeAccent}
              onChange={(event) => slide({ accent: event.target.value })}
              aria-label="Custom accent colour"
            />
            <span>Custom</span>
          </label>
        </div>
        <p className="studio__hint">Accents tint links, focus rings, active nav items and gradient buttons.</p>
      </div>

      <div className="studio__block">
        <div className="studio__head">
          <ImagePlus size={16} />
          <span className="studio__label">Page background</span>
        </div>
        <div className="studio-modes" role="radiogroup" aria-label="Page background">
          {BACKGROUND_MODES.map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={mode === option.value}
              title={option.hint}
              className={`studio-mode ${mode === option.value ? 'is-active' : ''}`}
              onClick={() => {
                if (mode !== option.value) commit({ backgroundMode: option.value });
                if (option.value === 'image' && !appearance.backgroundImage) fileRef.current?.click();
              }}
            >
              {option.label}
            </button>
          ))}
        </div>

        {mode === 'solid' && (
          <div className="studio-colors">
            <label className="studio-color">
              <span>Colour</span>
              <input
                type="color"
                value={appearance.backgroundSolid}
                onChange={(event) => slide({ backgroundSolid: event.target.value })}
              />
            </label>
          </div>
        )}

        {mode === 'gradient' && (
          <div className="studio-colors">
            <label className="studio-color">
              <span>Top colour</span>
              <input
                type="color"
                value={appearance.backgroundFrom}
                onChange={(event) => slide({ backgroundFrom: event.target.value })}
              />
            </label>
            <label className="studio-color">
              <span>Bottom colour</span>
              <input
                type="color"
                value={appearance.backgroundTo}
                onChange={(event) => slide({ backgroundTo: event.target.value })}
              />
            </label>
          </div>
        )}

        {mode === 'image' && (
          <div className="studio-photo">
            <div className="studio-photo__frame">
              {appearance.backgroundImage ? (
                <img src={appearance.backgroundImage} alt="Current wallpaper" />
              ) : (
                <span className="studio-photo__empty">
                  <ImagePlus size={22} />
                  No image yet
                </span>
              )}
            </div>
            <div className="studio-photo__side">
              <div className="studio-photo__actions">
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  onClick={() => fileRef.current?.click()}
                  disabled={uploading}
                >
                  {uploading ? <Loader2 size={15} className="studio__spinner" /> : <ImagePlus size={15} />}
                  {appearance.backgroundImage ? 'Replace image' : 'Upload image'}
                </button>
                {appearance.backgroundImage && (
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm btn--danger-text"
                    onClick={() => commit({ backgroundImage: '', backgroundImageName: '', backgroundMode: 'theme' })}
                  >
                    <Trash2 size={15} /> Remove
                  </button>
                )}
              </div>
              <p className="studio__hint">
                {appearance.backgroundImageName
                  ? `${appearance.backgroundImageName} — saved with your account.`
                  : 'PNG, JPEG or WebP. Large pictures are shrunk automatically.'}
              </p>
              <StudioRange
                label="Dimming"
                value={appearance.backgroundDim}
                min={0}
                max={90}
                suffix="%"
                onChange={(value) => slide({ backgroundDim: value })}
              />
              <StudioRange
                label="Blur"
                value={appearance.backgroundBlur}
                min={0}
                max={30}
                suffix="px"
                onChange={(value) => slide({ backgroundBlur: value })}
              />
            </div>
          </div>
        )}
        <p className="studio__hint">
          Panels turn translucent while a wallpaper is active so the picture stays visible.
        </p>
      </div>

      <div className="studio__block">
        <div className="studio__head">
          <Layers size={16} />
          <span className="studio__label">Dashboard welcome panel</span>
        </div>
        <div className="studio-modes" role="radiogroup" aria-label="Welcome panel style">
          <button
            type="button"
            role="radio"
            aria-checked={appearance.heroStyle === 'transparent'}
            className={`studio-mode ${appearance.heroStyle === 'transparent' ? 'is-active' : ''}`}
            onClick={() => commit({ heroStyle: 'transparent' })}
          >
            Transparent
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={appearance.heroStyle === 'tint'}
            className={`studio-mode ${appearance.heroStyle === 'tint' ? 'is-active' : ''}`}
            onClick={() => commit({ heroStyle: 'tint' })}
          >
            Tinted card
          </button>
        </div>
        <p className="studio__hint">Transparent lets your background show through the greeting panel.</p>
      </div>

      <div className="studio__block">
        <div className="studio__head">
          <SlidersHorizontal size={16} />
          <span className="studio__label">Shape and interface</span>
        </div>
        <StudioRange
          label="Corner radius"
          value={appearance.radius}
          min={8}
          max={28}
          suffix="px"
          onChange={(value) => slide({ radius: value })}
        />
        <StudioRange
          label="Text size"
          value={appearance.fontScale}
          min={85}
          max={120}
          step={5}
          suffix="%"
          onChange={(value) => slide({ fontScale: value })}
        />
        <div className="studio__toggles">
          <StudioToggle
            title="Glass panels"
            text="Blur the surface behind cards and the sidebar."
            checked={appearance.glass}
            onChange={(value) => commit({ glass: value })}
          />
          <StudioToggle
            title="Ambient glow"
            text="Soft coloured light behind the interface."
            checked={appearance.ambient}
            onChange={(value) => commit({ ambient: value })}
          />
          <StudioToggle
            title="Reduce motion"
            text="Turn off most animation and transitions."
            checked={appearance.reduceMotion}
            onChange={(value) => commit({ reduceMotion: value })}
          />
        </div>
      </div>

      <div className="studio__footer">
        <span className="studio__hint">Saved to your account and remembered on every device you sign in to.</span>
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          onClick={() => commit({ ...DEFAULT_APPEARANCE })}
          disabled={busy}
        >
          <RotateCcw size={15} /> Reset appearance
        </button>
      </div>
    </div>
  );
}
