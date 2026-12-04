import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MoreHorizontal } from 'lucide-react';

const VIEWPORT_GUTTER = 10;
const TRIGGER_GAP = 8;

export function Menu({
  items = [],
  label = 'More actions',
  align = 'end',
  trigger,
  className = '',
  buttonClassName = 'icon-btn',
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState(null);
  const containerRef = useRef(null);
  const triggerRef = useRef(null);
  const panelRef = useRef(null);

  const updatePosition = useCallback(() => {
    const triggerElement = triggerRef.current;
    const panel = panelRef.current;
    if (!triggerElement || !panel) return;
    const triggerRect = triggerElement.getBoundingClientRect();
    const panelRect = panel.getBoundingClientRect();
    const viewportWidth = Math.min(window.innerWidth, document.documentElement.clientWidth || window.innerWidth);
    const viewportHeight = Math.min(window.innerHeight, document.documentElement.clientHeight || window.innerHeight);
    const maxTop = Math.max(VIEWPORT_GUTTER, viewportHeight - VIEWPORT_GUTTER - panelRect.height);
    let top = triggerRect.bottom + TRIGGER_GAP;
    if (top > maxTop) {
      const above = triggerRect.top - TRIGGER_GAP - panelRect.height;
      top = above >= VIEWPORT_GUTTER ? above : maxTop;
    }
    const maxLeft = Math.max(VIEWPORT_GUTTER, viewportWidth - VIEWPORT_GUTTER - panelRect.width);
    const preferredLeft = align === 'start' ? triggerRect.left : triggerRect.right - panelRect.width;
    const left = Math.min(Math.max(VIEWPORT_GUTTER, preferredLeft), maxLeft);
    const nextTop = Math.round(Math.max(VIEWPORT_GUTTER, top));
    const nextLeft = Math.round(left);
    setPosition((previous) =>
      previous && previous.top === nextTop && previous.left === nextLeft ? previous : { top: nextTop, left: nextLeft },
    );
  }, [align]);

  useLayoutEffect(() => {
    if (!open) return undefined;
    updatePosition();
    const frame = requestAnimationFrame(updatePosition);
    const panel = panelRef.current;
    const observer = panel && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updatePosition) : null;
    observer?.observe(panel);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return undefined;
    const handlePointer = (event) => {
      const target = event.target;
      if (containerRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleKey = (event) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
        return;
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || !panelRef.current) return;
      const items = [...panelRef.current.querySelectorAll('.menu__item:not(:disabled)')];
      if (!items.length) return;
      event.preventDefault();
      const current = items.indexOf(document.activeElement);
      let next = 0;
      if (event.key === 'End') next = items.length - 1;
      else if (event.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % items.length;
      else if (event.key === 'ArrowUp') next = current <= 0 ? items.length - 1 : current - 1;
      items[next].focus();
    };
    const timer = setTimeout(() => panelRef.current?.querySelector('.menu__item:not(:disabled)')?.focus(), 20);
    document.addEventListener('mousedown', handlePointer);
    document.addEventListener('keydown', handleKey);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('mousedown', handlePointer);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  const visibleItems = items.filter(Boolean);
  if (!visibleItems.length) return null;

  return (
    <div className={`menu ${open ? 'is-open' : ''} ${className}`} ref={containerRef}>
      <button
        type="button"
        ref={triggerRef}
        className={buttonClassName}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((current) => !current);
        }}
      >
        {trigger || <MoreHorizontal size={18} />}
      </button>
      {open &&
        createPortal(
          <div
            ref={panelRef}
            className={`menu__panel menu__panel--${align}`}
            role="menu"
            style={{
              position: 'fixed',
              top: position?.top ?? 0,
              left: position?.left ?? 0,
              right: 'auto',
              bottom: 'auto',
              visibility: position ? 'visible' : 'hidden',
            }}
          >
            {visibleItems.map((item, index) =>
              item.separator ? (
                <div key={`separator-${index}`} className="menu__sep" role="separator" />
              ) : (
                <button
                  key={`${item.label}-${index}`}
                  type="button"
                  role="menuitem"
                  className={`menu__item ${item.danger ? 'is-danger' : ''} ${item.active ? 'is-active' : ''}`}
                  disabled={item.disabled}
                  onClick={(event) => {
                    event.stopPropagation();
                    setOpen(false);
                    item.onClick?.();
                  }}
                >
                  <span className="menu__icon">{item.icon}</span>
                  <span className="menu__label">{item.label}</span>
                  {item.hint && <span className="menu__hint">{item.hint}</span>}
                </button>
              ),
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
