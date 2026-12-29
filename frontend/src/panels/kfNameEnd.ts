/**
 * CREATE LANES names a lane "Layer › Param". A lane header has room for some twenty letters, so with a long layer name every
 * lane of it read the same [0.71.0]: such a name shows its end instead, which is what tells the lanes apart. The browser goes
 * back to the start when the field is left, so it is set again on blur, and when a badge beside it takes or gives room; a
 * field being typed in is left alone.
 */
let widths: ResizeObserver | null = null;
const watched = new WeakSet<Element>();

export function nameEnd(el: HTMLInputElement | null): void {
  if (!el) return;
  if (!watched.has(el) && typeof ResizeObserver !== 'undefined') {
    watched.add(el);
    (widths ??= new ResizeObserver((all) => { for (const x of all) nameEnd(x.target as HTMLInputElement); })).observe(el);
  }
  if (el !== document.activeElement && el.value.includes(' › ')) el.scrollLeft = el.scrollWidth;
}
