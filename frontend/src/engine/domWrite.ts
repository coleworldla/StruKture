/**
 * Writes for the frame loop that touch the page only when something changed. The browser does not compare for us: setting
 * the same textContent again replaces the text node, and one such write a frame costs a layout of the panel it is in -
 * with 200 cues and 66 routes on screen that was most of a frame, paused too.
 */

/** The element's whole text. Compared with what the page shows, so a render that wrote it in between is seen. */
export function setText(el: HTMLElement, s: string): void {
  const n = el.firstChild;
  if (n && n.nodeType === 3 && !n.nextSibling) {
    if ((n as Text).data !== s) (n as Text).data = s;
  } else if (n || s !== '') el.textContent = s;
}

type StyleKey = 'width' | 'opacity' | 'color' | 'background' | 'transform' | 'display' | 'left' | 'willChange';
/** per element and property: what was asked for last, and how the page wrote it down (it rounds numbers and rewrites colours) */
const wrote = new WeakMap<HTMLElement, Partial<Record<StyleKey, { asked: string; kept: string }>>>();

/** One inline style. Skipped when the same value was asked for last time and nobody has changed it on the element since. */
export function setStyle(el: HTMLElement, key: StyleKey, v: string): void {
  let mine = wrote.get(el);
  if (!mine) { mine = {}; wrote.set(el, mine); }
  const last = mine[key];
  if (last && last.asked === v && el.style[key] === last.kept) return;
  el.style[key] = v;
  mine[key] = { asked: v, kept: el.style[key] };
}

/** A meter's fill, 0-1 of its bar. */
export function setMeter(el: HTMLElement, frac: number): void {
  setStyle(el, 'width', `${frac * 100}%`);
}
