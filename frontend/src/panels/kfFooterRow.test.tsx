/** KEYFRAMES' bottom row wraps [0.68.0]: how tall it is, and when it may change while you work in the lanes above it. */
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useFooterRow } from './kfFooterRow';

const frames = vi.hoisted(() => [] as (() => void)[]);
vi.mock('@/engine/tick', () => ({ redrawSoon: (_key: string, fn: () => void) => { frames.push(fn); } }));

let root: Root | null = null, host: HTMLElement | null = null;
let resized: (() => void) | null = null;
let watched: string[] = [];
/** the row's own size, and what the panel's CSS lets the box have of it */
const size = { w: 1000, h: 60, cap: 500 };
const Row = () => {
  const box = useRef<HTMLDivElement>(null), row = useRef<HTMLDivElement>(null);
  useFooterRow(box, row);
  return <div ref={box} className="box"><div ref={row} className="row" /></div>;
};
const height = () => host!.querySelector<HTMLElement>('.box')!.style.height;
/** the browser laid the row out again, and drew the next frame */
const layout = (w: number, h: number) => { size.w = w; size.h = h; const before = height(); resized!(); expect(height()).toBe(before); for (const f of frames.splice(0)) f(); };
const press = () => window.dispatchEvent(new Event('pointerdown'));
const letGo = () => window.dispatchEvent(new Event('pointerup'));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { resized = cb; } observe(el: Element) { watched.push(el.className); resized!(); } disconnect() { resized = null; } });
  frames.length = 0; watched = [];
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(() => size.w);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => size.h);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => Math.min(size.h, size.cap));
  Object.assign(size, { w: 1000, h: 60, cap: 500 });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  act(() => root!.render(<Row />));
});
afterEach(() => { act(() => root!.unmount()); host!.remove(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("KEYFRAMES' bottom row", () => {
  it('is as tall as its lines, and follows the panel getting wider or narrower, a drag of its edge included', () => {
    expect(height()).toBe('60px');
    press();
    layout(700, 84);
    expect(height()).toBe('84px');
    layout(1700, 36);
    expect(height()).toBe('36px');
  });

  it('never grows under a press or between the two clicks of a double-click: the lanes above keep their place', () => {
    press();
    layout(1000, 84);                       // (selecting a color's lane adds a button, and it needs a new line)
    expect(height()).toBe('60px');
    letGo();
    vi.advanceTimersByTime(200);
    expect(height()).toBe('60px');
    press();
    vi.advanceTimersByTime(2000);
    expect(height()).toBe('60px');
    letGo();
    vi.advanceTimersByTime(600);
    expect(height()).toBe('84px');
  });

  it('keeps the line when the button goes again, until the panel changes its width', () => {
    press(); letGo();
    vi.advanceTimersByTime(600);
    layout(1000, 84);
    expect(height()).toBe('84px');
    layout(1000, 60);
    expect(height()).toBe('84px');
    layout(1010, 60);
    expect(height()).toBe('60px');
  });

  it('grows after a press whose release never came: the window lost the focus', () => {
    press();
    layout(1000, 84);
    window.dispatchEvent(new Event('blur'));
    vi.advanceTimersByTime(600);
    expect(height()).toBe('84px');
  });

  it('scrolls once the panel is too low for all of it, though its width stayed the same', () => {
    const scrolls = () => host!.querySelector('.box')!.classList.contains('scrolls');
    expect(watched).toEqual(['row', 'box']);
    press(); letGo();
    vi.advanceTimersByTime(600);
    size.cap = 40; layout(1000, 60);
    expect(scrolls()).toBe(true);
    size.cap = 500; layout(1000, 60);
    expect(scrolls()).toBe(false);
  });

  it('before anything was pressed it follows both ways (the fonts load after the first layout)', () => {
    layout(1000, 84);
    layout(1000, 60);
    expect(height()).toBe('60px');
  });
});
