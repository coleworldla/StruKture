import { type RefObject, useLayoutEffect } from 'react';
import { redrawSoon } from '@/engine/tick';

/** after the button comes up: the second click of a double-click still lands on the lanes as they were */
const SETTLE_MS = 500;

/**
 * KEYFRAMES' bottom row wraps onto as many lines as its buttons need [0.67.2]. The lanes above stretch to the height that
 * is left, and what is selected adds and removes buttons — so the row's height is set here, never by the wrap itself: it
 * waits while the pointer is down, or a press on a lane would move the lanes under it (and the value a drag writes), and
 * it keeps a line it has grown until the panel's width changes, or every selection would move them.
 */
export function useFooterRow(box: RefObject<HTMLElement | null>, row: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const b = box.current, r = row.current;
    if (!b || !r) return;
    let width = -1, height = 0, down = false, pressed = false, timer: ReturnType<typeof setTimeout> | undefined;
    const apply = () => {
      height = r.offsetHeight;
      b.style.height = `${height}px`;
    };
    const settle = () => { if (!down && r.offsetHeight > height) apply(); };
    const changed = () => {
      if (!r.isConnected) return;
      if (r.offsetWidth !== width) { width = r.offsetWidth; pressed = down; clearTimeout(timer); timer = undefined; apply(); }
      else if (!pressed) apply();
      else if (!down && !timer) settle();
      b.classList.toggle('scrolls', height > b.clientHeight + 1);         // (a panel too low for all of it: the CSS caps the box)
    };
    const press = () => { down = pressed = true; clearTimeout(timer); timer = undefined; };
    const letGo = () => { down = false; clearTimeout(timer); timer = setTimeout(() => { timer = undefined; settle(); }, SETTLE_MS); };
    // (captured: it holds before the press selects anything)
    window.addEventListener('pointerdown', press, true);
    window.addEventListener('pointerup', letGo, true);
    window.addEventListener('pointercancel', letGo, true);
    window.addEventListener('blur', letGo);                              // (not captured: the window's own, never a text field's)
    // on the next frame, never inside the observer's own callback: the new height resizes what other observers watch, and the
    // browser reports that as a "ResizeObserver loop"
    const ro = new ResizeObserver(() => redrawSoon('kf-footer', changed));
    changed();
    ro.observe(r);
    ro.observe(b);
    return () => {
      ro.disconnect(); clearTimeout(timer);
      window.removeEventListener('pointerdown', press, true);
      window.removeEventListener('pointerup', letGo, true);
      window.removeEventListener('pointercancel', letGo, true);
      window.removeEventListener('blur', letGo);
    };
  }, [box, row]);
}
