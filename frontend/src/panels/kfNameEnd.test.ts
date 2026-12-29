import { afterEach, describe, expect, it, vi } from 'vitest';
import { nameEnd } from './kfNameEnd';

const field = (value: string) => {
  const el = document.createElement('input'); el.value = value; document.body.append(el);
  Object.defineProperty(el, 'scrollWidth', { value: 400 });
  return el;
};
afterEach(() => { document.body.textContent = ''; vi.unstubAllGlobals(); });

describe('a lane header too narrow for its name [0.71.0]', () => {
  it('shows the end of "Layer › Param": every lane of a layer starts the same', () => {
    const el = field('Component -> Main screen › Bpm');
    nameEnd(el);
    expect(el.scrollLeft).toBe(400);
  });
  it('follows the field when a badge beside it (3 switches) takes its room', () => {
    let resized: (e: { target: Element }[]) => void = () => {};
    const watched: Element[] = [];
    vi.stubGlobal('ResizeObserver', class { constructor(f: typeof resized) { resized = f; } observe(x: Element) { watched.push(x); } });
    const el = field('Component › Play');
    nameEnd(el); nameEnd(el);
    expect(watched).toEqual([el]);
    el.scrollLeft = 0;
    resized([{ target: el }]);
    expect(el.scrollLeft).toBe(400);
  });
  it('leaves a name of its own, and one being typed in, alone', () => {
    const own = field('kick to strobe'), typed = field('Component › Bpm');
    typed.focus();
    nameEnd(own); nameEnd(typed); nameEnd(null);
    expect([own.scrollLeft, typed.scrollLeft]).toEqual([0, 0]);
  });
});
