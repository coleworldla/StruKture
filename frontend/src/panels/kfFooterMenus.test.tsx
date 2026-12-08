/**
 * 0.24.0 — the KEYFRAMES footer's front cluster: [SNAP ¼ BEAT | ▾] [SNAP TO ▾ (n)] [✎ DRAW] [VIEW ▾] [TIME ▾], then the
 * zoom cluster with FOLLOW after FIT. The SNAP half switches SNAP (as G does, both logged), ▾ opens GRID; SNAP TO ticks
 * the targets; TIME picks how times read. Every pick is remembered on this device and logged. The menus are portaled
 * and placed from their measured size, so they open on screen however low the footer sits; they close on a press
 * outside, a resize and Esc (which gives the focus back to the button). A pointer click leaves no footer control holding
 * the focus — Space goes on playing.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { useKeyboard } from '@/shell/useKeyboard';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { LS } from '@/persist/local';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfB2x, kfGeom, kfUi, selectKey } from '@/engine/drawKf';
import { refreshKeyframes } from '@/engine/keyframes';
import { KF_GRIDS } from '@/engine/kfGrid';
import { logEntries } from '@/log/log';
import { isScrubbing, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';

const rect = { left: 0, top: 0, width: 400, height: 216, right: 400, bottom: 216, x: 0, y: 0, toJSON: () => ({}) };
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let canvas: HTMLCanvasElement;
const ALL_OFF = { keys: false, playhead: false, section: false, loop: false, cues: false, hits: false };

function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [{ start: 0, end: 30, name: 'Verse', color: '#abcdef', e: 0.5 }] } as Analysis;
}
function Harness() {
  useKeyboard();
  return <div data-panel-key="keyframes"><KeyframesPanel /></div>;
}
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const logSince = (mark: number) => logEntries().filter((e) => e.id > mark).map((e) => e.msg);
const footer = () => host!.querySelector<HTMLElement>('.kf-footer')!;
const menuButton = (name: string) => footer().querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
const snapChip = () => footer().querySelector<HTMLElement>('.kf-split-main')!;
const openMenu = () => document.body.querySelector<HTMLElement>('.kf-foot-menu');
const item = (label: string) => [...openMenu()!.querySelectorAll<HTMLButtonElement>('.kf-menu-item')].find((b) => (b.firstChild?.textContent ?? '') === label)!;
/** A pointer click as a browser gives it: the press, the focus the press gives a button, then the click (detail 1). */
function pointerClick(el: HTMLElement) {
  act(() => { el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })); });
  act(() => { el.focus(); });
  act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })); });
}
/** A checkbox ticked with the pointer: the press, the focus, the click that changes it. */
function pointerTick(el: HTMLInputElement) {
  act(() => { el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })); });
  act(() => { el.focus(); });
  act(() => { el.click(); });
}
function press(key: string, init: KeyboardEventInit = {}) {
  const target = (document.activeElement as HTMLElement | null) ?? document.body;
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  act(() => { target.dispatchEvent(ev); });
  return ev;
}
/** Space plays from wherever the focus was left, and pauses again. */
function spacePlays() {
  const inFooter = !!document.activeElement?.closest('.kf-footer, .kf-foot-menu, .editor-view-menu');
  press(' ');
  const played = useTransport.getState().playing;
  press(' ');
  return !inFooter && played && !useTransport.getState().playing;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  songDataFor('kf-foot').analysis = analysis();
  setActiveSong('kf-foot');
  E.kfTracks = [{ id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [[12, 0.62, 'easein'], [18, 0.4]] }];
  songDataFor('kf-foot').kfTracks = E.kfTracks;
  E.paramGroups = [];
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null; kfUi.hover = null; kfUi.readout = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfMenu: null, snSel: null, edMenu: null, kfDraw: false, settingsOpen: false });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  setKfPrefs({ kfGrid: '1/2', kfSnap: true, kfMagnets: ALL_OFF, timeFormat: 'beats', kfFollow: false, kfLayers: { waveform: false, hits: false, cues: false } });
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<Harness />); });
  act(() => { refreshKeyframes(); });
  canvas = host.querySelector('canvas')!;
  // KEYFRAMES in front (the keyboard's G acts only there)
  act(() => { canvas.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 395, clientY: 5, button: 2 })); });
});
afterEach(() => {
  if (isScrubbing()) scrubEnd();
  pause();
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  document.querySelectorAll('.kf-foot-menu, .editor-view-menu').forEach((el) => el.remove());
  setKfPrefs({ kfGrid: '1/2', kfSnap: true, kfMagnets: ALL_OFF, timeFormat: 'beats' });
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('SNAP | ▾ GRID', () => {
  it('the chip reads the GRID; a pick is remembered on this device, logged, and the menu closes', () => {
    expect(snapChip().textContent).toBe('SNAP ½ BEAT');
    pointerClick(menuButton('GRID'));
    expect(openMenu()).not.toBeNull();
    expect([...openMenu()!.querySelectorAll('.kf-menu-item')].map((b) => [b.firstChild?.textContent, b.getAttribute('title')])).toEqual(KF_GRIDS.map((g) => [g.label, g.note]));
    const mark = lastLogId();
    pointerClick(item('¼ BEAT'));
    expect(openMenu()).toBeNull();
    expect(usePrefs.getState().kfGrid).toBe('1/4');
    expect(JSON.parse(localStorage.getItem(LS.prefs)!).kfGrid).toBe('1/4');
    expect(logSince(mark)).toEqual(['grid ¼ BEAT (16th notes)']);
    expect(snapChip().textContent).toBe('SNAP ¼ BEAT');
    expect(footer().textContent).toContain('✎ DRAW');
    expect(footer().querySelector<HTMLElement>('.kf-snap[title^="DRAW"]')!.title).toContain('¼ BEAT');
  });

  it('with SNAP off a grid pick says so; the chip and G switch the one SNAP, logged, and agree', () => {
    let mark = lastLogId();
    act(() => { snapChip().click(); });
    expect(useApp.getState().kfSnap).toBe(false);
    expect(usePrefs.getState().kfSnap).toBe(false);
    expect(snapChip().classList.contains('on')).toBe(false);
    expect(logSince(mark)).toEqual(['SNAP off — free placement (the 1/1000-beat grid)']);
    mark = lastLogId();
    pointerClick(menuButton('GRID'));
    pointerClick(item('⅓ BEAT'));
    expect(logSince(mark)).toEqual(['grid ⅓ BEAT (8th-note triplets) · SNAP is off — G turns it on']);
    press('g');
    expect(useApp.getState().kfSnap).toBe(true);
    expect(snapChip().classList.contains('on')).toBe(true);
    expect(snapChip().textContent).toBe('SNAP ⅓ BEAT');
    mark = lastLogId();
    act(() => { snapChip().click(); });
    expect(useApp.getState().kfSnap).toBe(false);
    press('G');
    expect(useApp.getState().kfSnap).toBe(true);
    act(() => { snapChip().click(); });
    expect(useApp.getState().kfSnap).toBe(false);
    expect(snapChip().classList.contains('on')).toBe(false);
  });
});

describe('SNAP TO ▾', () => {
  it('six targets; a tick is remembered and logged, and the chip counts them', () => {
    pointerClick(menuButton('SNAP TO'));
    const boxes = [...openMenu()!.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
    expect(boxes.map((b) => b.parentElement!.textContent)).toEqual(['KEYS', 'PLAYHEAD (paused)', 'SECTIONS (their downbeat)', 'LOOP I/O', 'CUES', 'HITS (kick · snare)']);
    expect(openMenu()!.textContent).toContain('the grid line and a ticked target within 8 px wins — G switches SNAP and these together');
    const mark = lastLogId();
    pointerTick(boxes[0]);
    pointerTick(boxes[5]);
    expect(usePrefs.getState().kfMagnets).toEqual({ ...ALL_OFF, keys: true, hits: true });
    expect(JSON.parse(localStorage.getItem(LS.prefs)!).kfMagnets).toEqual({ ...ALL_OFF, keys: true, hits: true });
    expect(logSince(mark)).toEqual(['SNAP TO KEYS on', 'SNAP TO HITS on']);
    expect(menuButton('SNAP TO').textContent).toBe('SNAP TO ▾ (2)');
    pointerTick(openMenu()!.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[0]);
    expect(usePrefs.getState().kfMagnets.keys).toBe(false);
    expect(logSince(mark).at(-1)).toBe('SNAP TO KEYS off');
    expect(menuButton('SNAP TO').textContent).toBe('SNAP TO ▾ (1)');
  });
});

describe('TIME ▾', () => {
  it('a pick is remembered, logged, and what KEYFRAMES reads times in — its readouts say BAR.BEAT', () => {
    pointerClick(menuButton('TIME'));
    expect([...openMenu()!.querySelectorAll('.kf-menu-item')].map((b) => b.textContent)).toEqual(['BEATS', 'BAR.BEAT', 'SECONDS', 'TC']);
    expect(openMenu()!.textContent).toContain('BAR.BEAT counts 4/4 bars song-wide, as the ruler numbers them');
    const mark = lastLogId();
    pointerClick(item('BAR.BEAT'));
    expect(usePrefs.getState().timeFormat).toBe('barbeat');
    expect(JSON.parse(localStorage.getItem(LS.prefs)!).timeFormat).toBe('barbeat');
    expect(logSince(mark)).toEqual(['time shown as BAR.BEAT — 4/4 bars counted song-wide, as the ruler numbers them']);
    const g = kfGeom(canvas)!;
    const row = g.rows[0];
    const ev = new MouseEvent('pointermove', { bubbles: true, clientX: Math.round(kfB2x(12, g)), clientY: Math.round(row.top + 6 + 0.38 * (row.h - 12)), buttons: 0 });
    Object.defineProperty(ev, 'pointerType', { value: 'mouse' });
    act(() => { canvas.dispatchEvent(ev); });
    expect(kfUi.readout?.text).toBe('4.1.000 · 0.620 · Ease In');
    pointerClick(menuButton('TIME'));
    pointerClick(item('SECONDS'));
    expect(usePrefs.getState().timeFormat).toBe('seconds');
  });

  it('a pick from the keyboard, the pointer resting on a key: the readout in the old format goes — the next move says it anew', () => {
    const g = kfGeom(canvas)!;
    const row = g.rows[0];
    const at = { clientX: Math.round(kfB2x(12, g)), clientY: Math.round(row.top + 6 + 0.38 * (row.h - 12)), buttons: 0 };
    const hoverKey = () => {
      const ev = new MouseEvent('pointermove', { bubbles: true, ...at });
      Object.defineProperty(ev, 'pointerType', { value: 'mouse' });
      act(() => { canvas.dispatchEvent(ev); });
    };
    hoverKey();
    expect(kfUi.readout?.text).toBe('12 (4.1.000) · 0.620 · Ease In');
    const btn = menuButton('TIME');
    act(() => { btn.focus(); });
    act(() => { btn.click(); });                                       // (from the keyboard: detail 0)
    act(() => { item('BAR.BEAT').click(); });
    expect(usePrefs.getState().timeFormat).toBe('barbeat');
    expect(kfUi.hover).toBeNull();
    expect(kfUi.readout).toBeNull();
    hoverKey();
    expect(kfUi.readout?.text).toBe('4.1.000 · 0.620 · Ease In');
  });
});

describe('Esc with a menu opened by the pointer', () => {
  const anyMenu = () => document.body.querySelector<HTMLElement>('.kf-foot-menu, .editor-view-menu');
  for (const name of ['GRID', 'SNAP TO', 'TIME', 'Keyframes visibility']) {
    it(`${name}: Esc closes it and takes nothing behind it — DRAW and the key selection stay, the focus stays off the footer`, () => {
      const key = E.kfTracks[0].keys[0];
      act(() => { selectKey(E.kfTracks[0], key); useApp.getState().setKfDraw(true); });
      // DRAW on: the window's Esc chain would turn it off first
      pointerClick(menuButton(name));
      expect(anyMenu()).not.toBeNull();
      expect(document.activeElement).toBe(document.body);
      const ev = press('Escape');
      expect(anyMenu()).toBeNull();
      expect(ev.defaultPrevented).toBe(true);
      expect(useApp.getState().kfDraw).toBe(true);
      expect(document.activeElement).toBe(document.body);             // (not the button: Space goes on playing)
      expect(menuButton(name).getAttribute('aria-expanded')).toBe('false');
      // DRAW off: the key selection is next in that chain
      act(() => { useApp.getState().setKfDraw(false); });
      pointerClick(menuButton(name));
      const box = anyMenu()!.querySelector<HTMLInputElement>('input[type=checkbox]');
      if (box) pointerTick(box);                                        // (a tick keeps the menu open, the focus let go)
      expect(anyMenu()).not.toBeNull();
      press('Escape');
      expect(anyMenu()).toBeNull();
      expect(kfUi.keySel?.key).toBe(key);
      expect(spacePlays()).toBe(true);
      // with no menu open, Esc is the window's again: it clears the selection
      press('Escape');
      expect(kfUi.keySel).toBeNull();
    });
  }
});

describe('BAKE FROM', () => {
  it('a choice made with the pointer lets go of the focus, so Space plays; from the keyboard the select keeps it', () => {
    const sel = footer().querySelector<HTMLSelectElement>('.kf-bake select')!;
    act(() => { sel.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })); });
    act(() => { sel.focus(); });
    act(() => { sel.value = 'BASS'; sel.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(useApp.getState().kfSrc).toBe('BASS');
    expect(document.activeElement).not.toBe(sel);
    expect(spacePlays()).toBe(true);
    // the keyboard: Tab to it, an arrow changes it — the select keeps the focus (its keys are its own)
    act(() => { sel.focus(); });
    act(() => { sel.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); });
    act(() => { sel.value = 'MID'; sel.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(useApp.getState().kfSrc).toBe('MID');
    expect(document.activeElement).toBe(sel);
  });
});

describe('the focus after a pointer click', () => {
  it('no footer control keeps it — Space plays after every one of them', () => {
    pointerClick(menuButton('GRID'));
    expect(spacePlays()).toBe(true);                                  // (the menu open: Space still plays)
    pointerClick(item('⅛ BEAT'));
    expect(spacePlays()).toBe(true);
    pointerClick(menuButton('SNAP TO'));
    pointerTick(openMenu()!.querySelector<HTMLInputElement>('input[type=checkbox]')!);
    expect(spacePlays()).toBe(true);
    act(() => { document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });   // a press outside closes it
    expect(openMenu()).toBeNull();
    pointerClick(menuButton('TIME'));
    pointerClick(item('TC'));
    expect(spacePlays()).toBe(true);
    const view = footer().querySelector<HTMLButtonElement>('[aria-label="Keyframes visibility"]')!;
    pointerClick(view);
    expect(spacePlays()).toBe(true);
    pointerTick(document.body.querySelector<HTMLInputElement>('.editor-view-menu input')!);
    expect(spacePlays()).toBe(true);
    pointerClick(view);                                                // (closes it)
    const fourBeats = [...footer().querySelectorAll<HTMLButtonElement>('button.sn-zfit')].find((b) => b.textContent === '4 BEATS')!;
    pointerClick(fourBeats);
    expect(spacePlays()).toBe(true);
  });

  it('from the keyboard the menu takes the focus, and Esc gives it back to its button', () => {
    const btn = menuButton('GRID');
    act(() => { btn.focus(); });
    act(() => { btn.click(); });                                       // (a keyboard activation: detail 0)
    expect(openMenu()).not.toBeNull();
    expect(openMenu()!.contains(document.activeElement)).toBe(true);
    press('Escape');
    expect(openMenu()).toBeNull();
    expect(document.activeElement).toBe(btn);
  });

  // 0.24.0 review (canvas-snap-view #3): each menu is drawn hidden until it has been measured, and a focus() on an item
  // of a hidden menu does nothing in Chromium / WebView2 — the first item was focused in that very frame, so a menu
  // opened from the keyboard never took the focus (jsdom focuses it anyway: the harness applies Chromium's rule)
  it('from the keyboard each menu focuses its first item only once it is shown — never while it is still hidden', () => {
    const real = HTMLElement.prototype.focus;
    const calls: { el: HTMLElement; hidden: boolean }[] = [];
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, opts?: FocusOptions) {
      const menu = this.closest<HTMLElement>('.kf-foot-menu, .editor-view-menu');
      const hidden = !!menu && getComputedStyle(menu).visibility === 'hidden';
      if (menu) calls.push({ el: this, hidden });
      if (hidden) return;                                              // (Chromium: a hidden element is not focusable)
      real.call(this, opts);
    });
    for (const name of ['GRID', 'SNAP TO', 'TIME', 'Keyframes visibility']) {
      calls.length = 0;
      const btn = menuButton(name);
      act(() => { btn.focus(); });
      act(() => { btn.click(); });                                     // (a keyboard activation: detail 0)
      const menu = document.body.querySelector<HTMLElement>('.kf-foot-menu, .editor-view-menu')!;
      expect(menu).not.toBeNull();
      expect(getComputedStyle(menu).visibility).not.toBe('hidden');
      const first = menu.querySelector<HTMLElement>('button, input')!;
      expect(calls.map((c) => [c.el === first, c.hidden])).toEqual([[true, false]]);   // one call, on the first item, the menu shown
      expect(document.activeElement).toBe(first);
      press('Escape');
      expect(document.body.querySelector('.kf-foot-menu, .editor-view-menu')).toBeNull();
      expect(document.activeElement).toBe(btn);
    }
  });

  it('opened with the pointer, no menu item is focused at all — shown or not', () => {
    const calls: string[] = [];
    const real = HTMLElement.prototype.focus;
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, opts?: FocusOptions) {
      if (this.closest('.kf-foot-menu, .editor-view-menu')) calls.push(this.textContent || this.tagName);
      real.call(this, opts);
    });
    for (const name of ['GRID', 'SNAP TO', 'TIME', 'Keyframes visibility']) {
      pointerClick(menuButton(name));
      expect(document.body.querySelector('.kf-foot-menu, .editor-view-menu')).not.toBeNull();
      expect(document.activeElement).toBe(document.body);
      pointerClick(menuButton(name));                                  // (closes it)
    }
    expect(calls).toEqual([]);
  });
});

describe('the menus are portaled and placed from their measured size', () => {
  it('opened from a footer at the bottom-right of the window, each opens fully on screen, above its button', () => {
    const W = window.innerWidth, H = window.innerHeight;
    const real = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.closest('.kf-footer')) return new DOMRect(W - 40, H - 30, 36, 20);
      if (this.classList.contains('kf-foot-menu') || this.classList.contains('editor-view-menu')) return new DOMRect(0, 0, 230, 300);
      return real.call(this);
    });
    for (const name of ['GRID', 'SNAP TO', 'TIME', 'Keyframes visibility']) {
      pointerClick(footer().querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!);
      const menu = document.body.querySelector<HTMLElement>('.kf-foot-menu, .editor-view-menu')!;
      expect(menu.parentElement).toBe(document.body);
      expect(host!.contains(menu)).toBe(false);
      const left = Number.parseFloat(menu.style.left), top = Number.parseFloat(menu.style.top);
      expect(left + 230).toBeLessThanOrEqual(W);
      expect(top).toBeGreaterThanOrEqual(8);
      expect(top + 300).toBeLessThanOrEqual(H - 30);                   // above the button, all of it on screen
      act(() => { window.dispatchEvent(new Event('resize')); });      // a resize closes it
      expect(document.body.querySelector('.kf-foot-menu, .editor-view-menu')).toBeNull();
    }
  });
});
