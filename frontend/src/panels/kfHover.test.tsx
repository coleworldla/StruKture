/**
 * 0.24.0 — KEYFRAMES says what is under the pointer before it is pressed: one kfPick, shared with the press, finds the
 * target in the press's own precedence; the cursor shows it (grab on a key, ew-resize on the box's side handles), a
 * readout beside the pointer names it in the TIME ▾ format (a cut says which of its two keys a press moves), and on a
 * lane's empty space a ghost diamond sits where a double-click would put a key. The ring, the ghost and the readout are
 * painted on a hover layer stacked over the lanes, which repaints alone (redrawSoon) only when the target or what the
 * readout says changes, never on every move — on the next frame, never inside the event, and never the lanes nor every
 * canvas of the app (markDirty): a frame of the lanes costs as much as the keys on screen. Keys closer than 4 px apart are
 * one target, so a mouse crossing a dense GENERATOR lane asks for no repaint per key. A key is found by binary search: the
 * same key a scan of every key finds, first on a tie; a bend handle the same way. Dense is judged at the target (a lone key
 * beside a run keeps its ring; a lane's empty space keeps its ghost), a hover said in a view FOLLOW has paged away from
 * goes at the next frame, and the transform box of a 200k-key selection is measured once, not on every move.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { useKeyboard } from '@/shell/useKeyboard';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { drawKf, kfB2x, kfBendHandleAt, kfBoxGeom, kfBoxHandleAt, kfGeom, kfHit, kfPick, kfUi, kfX2b, selectKeys, KF_BEND_HANDLE_MIN_PX, type KfBox, type KfGeom, type KfPlacedRow } from '@/engine/drawKf';
import { refreshKeyframes, trackBaseAt } from '@/engine/keyframes';
import { canBend } from '@/engine/kfEdit';
import { kfFollow } from '@/engine/kfView';
import { clearHistory, undoDepth } from '@/engine/notes';
import { beatToSeconds } from '@/engine/tempoMap';
import { registerDrawer, startTick } from '@/engine/tick';
import { isScrubbing, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';

/**
 * Every redraw the canvas asks for: every canvas of the app on the next frame (markDirty), the lanes at once
 * (redrawNow('kf')), or the hover layer alone on the next frame (redrawSoon('kfHover')) — and how often each drawer ran.
 */
const redraws = vi.hoisted(() => ({ frame: 0, now: 0, overlay: 0, drawn: {} as Record<string, number> }));
vi.mock('@/engine/tick', async (importOriginal) => {
  const m = await importOriginal<typeof import('@/engine/tick')>();
  return {
    ...m,
    markDirty: () => { redraws.frame++; m.markDirty(); },
    redrawNow: (key?: string) => { if (key === 'kf') redraws.now++; m.redrawNow(key); },
    redrawSoon: (key: string, fn: () => void) => { if (key === 'kfHover') redraws.overlay++; m.redrawSoon(key, fn); },
    registerDrawer: (key: string, fn: (() => void) | null) => m.registerDrawer(key, fn && (() => { redraws.drawn[key] = (redraws.drawn[key] ?? 0) + 1; fn(); })),
  };
});
const asked = () => redraws.frame + redraws.now + redraws.overlay;

// 400 × 216, a 60-beat song (a beat is 6⅔ px), two lanes of 100 px under a 16 px ruler (the BPM strip hidden)
const rect = { left: 0, top: 0, width: 400, height: 216, right: 400, bottom: 216, x: 0, y: 0, toJSON: () => ({}) };
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let canvas: HTMLCanvasElement;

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
function press(key: string, init: KeyboardEventInit = {}) {
  act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })); });
}
function fire(el: Element, type: string, x: number, y: number, init: MouseEventInit = {}) {
  act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: Math.round(x), clientY: Math.round(y), button: 0, ...init })); });
}
/** A mouse moving over the canvas with no button held (a hover: a PointerEvent says it is a mouse). */
function hover(x: number, y: number) {
  const ev = new MouseEvent('pointermove', { bubbles: true, cancelable: true, clientX: Math.round(x), clientY: Math.round(y), buttons: 0 });
  Object.defineProperty(ev, 'pointerType', { value: 'mouse' });
  act(() => { canvas.dispatchEvent(ev); });
}
const dim = () => E.kfTracks[0];
function laneRow(id: string): KfPlacedRow { return kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === id)!; }
const X = (b: number) => kfB2x(b, kfGeom(canvas)!);
const Y = (id: string, v: number) => { const row = laneRow(id); return row.top + 6 + (1 - v) * (row.h - 12); };
function setDim(keys: KfPoint[]) { act(() => { dim().keys = keys; refreshKeyframes(); }); }

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  clearHistory();
  songDataFor('kf-hover').analysis = analysis();
  setActiveSong('kf-hover');
  E.kfTracks = [
    { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[6, 0.2, 'linear'], [12, 0.62, 'easein'], [18, 0.4], [24, 0.6]] },
    { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: true, keys: [] },
  ];
  songDataFor('kf-hover').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('kf-hover').paramGroups = E.paramGroups;
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null; kfUi.hover = null; kfUi.readout = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfMenu: null, snSel: null, edMenu: null, kfDraw: false });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  setKfPrefs({ kfGrid: '1/2', timeFormat: 'beats', kfMagnets: { keys: false, playhead: false, section: false, loop: false, cues: false, hits: false }, kfLayers: { waveform: false, hits: false, cues: false } });
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<Harness />); });
  act(() => { refreshKeyframes(); });
  canvas = host.querySelector('canvas')!;
});
afterEach(() => {
  if (isScrubbing()) scrubEnd();
  pause();
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  kfFollow(0, false);                                                  // (a play the FOLLOW test started is over)
  setKfPrefs({ timeFormat: 'beats', kfFollow: false });
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('the hover names what a press there would act on', () => {
  it('a key: the grab cursor, and a readout with its time, value and interpolation — grabbing while it is dragged', () => {
    expect(canvas.style.cursor).toBe('crosshair');
    hover(X(12), Y('dim', 0.62));
    expect(canvas.style.cursor).toBe('grab');
    expect(kfUi.hover).toMatchObject({ kind: 'key', trId: 'dim', key: dim().keys[1] });
    expect(kfUi.readout?.text).toBe('12 (4.1.000) · 0.620 · Ease In');
    act(() => { setKfPrefs({ timeFormat: 'barbeat' }); });
    hover(X(18), Y('dim', 0.4));
    expect(kfUi.readout?.text).toBe('5.3.000 · 0.400 · Linear');
    fire(canvas, 'pointerdown', X(18), Y('dim', 0.4));
    expect(kfUi.hover).toBeNull();                                     // a press ends the hover
    expect(canvas.style.cursor).toBe('grabbing');
    fire(canvas, 'pointermove', X(20), Y('dim', 0.4));
    expect(kfUi.readout?.text).toMatch(/^6\.1\.000 · 0\.400$/);       // the gesture's own readout, where the key goes
    fire(canvas, 'pointerup', X(20), Y('dim', 0.4));
    expect(kfUi.readout).toBeNull();
    hover(200, 5);                                                      // the ruler's section band [0.25.0]: it says what a double-click there makes the range
    expect(canvas.style.cursor).toBe('crosshair');
    expect(kfUi.readout?.text).toBe('Verse · bars 1–15 — double-click: range · Shift-drag: paint a range (Alt: off the bar) · right-click: RANGE');
  });

  it('the box\'s left handle: ew-resize — and a press there stretches (the hover and the press pick alike)', () => {
    act(() => { selectKeys([dim().keys[0], dim().keys[1], dim().keys[2]]); });
    const box = kfBoxGeom(kfGeom(canvas)!)!;
    const hy = (box.y0 + box.y1) / 2;
    hover(box.x0, hy);
    expect(kfUi.hover).toMatchObject({ kind: 'box', handle: 'l' });
    expect(canvas.style.cursor).toBe('ew-resize');
    const depth = undoDepth();
    fire(canvas, 'pointerdown', box.x0, hy);
    expect(kfUi.boxDrag).toBe('l');
    fire(canvas, 'pointermove', X(3) - 9, hy);
    expect(kfUi.readout?.text).toMatch(/^3 \(1\.4\.000\) – 18 \(5\.3\.000\)$/);
    fire(canvas, 'pointerup', X(3) - 9, hy);
    expect(dim().keys.map((k) => k[0])).toEqual([3, 10.5, 18, 24]);
    expect(undoDepth()).toBe(depth + 1);
    hover(box.x0, box.y0 - 30);                                        // above the box, off every lane key: no handle
    expect(canvas.style.cursor).toBe('crosshair');
  });

  it('a cut: its readout says which of its two keys a press moves — and a press moves that one', () => {
    setDim([[6, 0.2], [12, 0.2, 'linear'], [12.001, 0.9, 'linear'], [24, 0.6]]);
    // nearer the leaving key (0.9, up the row): the readout says so and a drag moves it
    hover(X(12.001), Y('dim', 0.85));
    expect(kfUi.readout?.text).toBe('CUT · 12 (4.1.000) → 12.001 (4.1.001) · 0.20 → 0.90 · drag moves the leaving key');
    const leaving = dim().keys[2];
    fire(canvas, 'pointerdown', X(12.001), Y('dim', 0.85));
    expect(kfUi.drag?.key).toBe(leaving);
    fire(canvas, 'pointerup', X(12.001), Y('dim', 0.85));
    hover(X(12), Y('dim', 0.25));
    expect(kfUi.readout?.text).toMatch(/drag moves the arriving key$/);
    fire(canvas, 'pointerdown', X(12), Y('dim', 0.25));
    expect(kfUi.drag?.key).toBe(dim().keys[1]);
    fire(canvas, 'pointerup', X(12), Y('dim', 0.25));
  });

  it('a segment: its interpolation and span, the curve drawn thicker — on the selected expanded lane its middle is the bend handle', () => {
    // halfway along DIMMER's 12 → 18 segment (Ease In from 0.62 to 0.4), on the curve: DIMMER is selected and 100 px
    // tall, so the bend handle sits right there and wins (a press would bend)
    hover(X(15), Y('dim', trackBaseAt(dim(), 15)));
    expect(kfUi.hover).toMatchObject({ kind: 'bend', trId: 'dim', si: 1 });
    expect(canvas.style.cursor).toBe('pointer');
    act(() => { useApp.getState().setKfSel('hue'); });                 // (another lane selected: no handle on DIMMER)
    hover(X(15), Y('dim', trackBaseAt(dim(), 15)));
    expect(kfUi.hover).toMatchObject({ kind: 'segment', trId: 'dim', si: 1, key: dim().keys[1] });
    expect(kfUi.readout?.text).toBe('Ease In · 12 (4.1.000) → 18 (5.3.000) · Alt-drag bends');
  });

  it('an empty lane: a ghost at the beat and value a double-click writes — and the double-click writes exactly that', () => {
    hover(X(30.2), Y('hue', 0.3));
    const ghost = kfUi.hover?.ghost;
    expect(kfUi.hover).toMatchObject({ kind: 'lane', trId: 'hue' });
    expect(ghost?.beat).toBe(30);
    expect(Math.abs(ghost!.value - 0.3)).toBeLessThan(0.01);          // (the pointer's pixel, rounded)
    expect(kfUi.readout?.text).toBe(`double-click: key at 30 (8.3.000) · ${ghost!.value.toFixed(2)}`);
    fire(canvas, 'dblclick', X(30.2), Y('hue', 0.3));
    expect(E.kfTracks[1].keys.map((k) => [k[0], k[1]])).toEqual([[ghost!.beat, ghost!.value]]);
    expect(kfUi.hover).toBeNull();                                     // the ghost is a key now
  });

  it('asks for a redraw only when the target changes — not on every move over it — and on the next frame, never inside the event', () => {
    const draws = vi.fn();
    registerDrawer('kf', draws);
    const at0 = asked(), frame0 = redraws.frame;
    hover(X(12), Y('dim', 0.62));
    expect(asked() - at0).toBe(1);
    hover(X(12) + 1, Y('dim', 0.62) + 1);                              // the same key
    hover(X(12) - 2, Y('dim', 0.62));
    expect(asked() - at0).toBe(1);
    hover(X(18), Y('dim', 0.4));                                       // another key
    expect(asked() - at0).toBe(2);
    hover(200, 5); hover(210, 6);                                      // the ruler, twice
    expect(asked() - at0).toBe(3);
    act(() => { canvas.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body })); });   // (React's leave)
    expect(kfUi.hover).toBeNull();
    expect(asked() - at0).toBe(4);
    expect(redraws.now).toBe(0);
    expect(redraws.frame - frame0).toBe(0);                            // (the hover layer alone: never every canvas of the app)
    expect(draws).not.toHaveBeenCalled();                              // (the frame draws it: a move never waits on a full redraw)
  });

  it('the key under a still pointer changes (↑ ↑ ↑, an undo): the readout says it as it is now, not as it was', () => {
    const k = dim().keys[1];                                           // [12, 0.62, 'easein']
    fire(canvas, 'pointerdown', X(12), Y('dim', 0.62)); fire(canvas, 'pointerup', X(12), Y('dim', 0.62));   // select it
    expect(kfUi.keySel?.key).toBe(k);
    hover(X(12) + 1, Y('dim', 0.62));
    expect(kfUi.readout?.text).toBe('12 (4.1.000) · 0.620 · Ease In');
    press('ArrowUp'); press('ArrowUp'); press('ArrowUp');
    expect(k[1]).toBe(0.65);
    // the pointer has not moved: the readout already says the value now
    expect(kfUi.hover?.key).toBe(k);
    expect(kfUi.readout?.text).toBe('12 (4.1.000) · 0.650 · Ease In');
    // a wiggle over the very same key: the same
    hover(X(12) + 2, Y('dim', 0.65)); hover(X(12) + 1, Y('dim', 0.65));
    expect(kfUi.hover?.key).toBe(k);
    expect(kfUi.readout?.text).toBe('12 (4.1.000) · 0.650 · Ease In');
    // 1–5 set the key's mode: its readout follows
    press('1');
    expect(kfUi.readout?.text).not.toContain('Ease In');
    // an undo: whatever the readout says after it is the key as it is now
    press('z', { ctrlKey: true });
    hover(X(12) + 2, Y('dim', 0.65));
    const now = dim().keys.find((x) => x[0] === 12)!;
    expect(kfUi.readout?.text).toBe(`12 (4.1.000) · ${now[1].toFixed(3)} · Ease In`);
  });

  it('a song switch lets go of the hover', () => {
    hover(X(12), Y('dim', 0.62));
    expect(kfUi.hover).not.toBeNull();
    songDataFor('kf-hover-2').analysis = analysis();
    act(() => { setActiveSong('kf-hover-2'); });
    expect(kfUi.hover).toBeNull();
    expect(kfUi.readout).toBeNull();
    act(() => { setActiveSong('kf-hover'); });
  });
});

/** A GENERATOR-like lane: 200k keys across the song, a sawtooth 0.3 → 0.7 every 50 keys (over 3000 keys a px at FIT). */
function dense(): KfTrack {
  const keys: KfPoint[] = [];
  for (let i = 0; i < 200_000; i++) keys.push([Math.round((i * 60 / 200_000) * 1e6) / 1e6, 0.3 + 0.4 * ((i % 50) / 50)]);
  return { id: 'gen', name: 'Gen', addr: '', color: '#ff4d8f', smooth: false, keys };
}

describe('a mouse over a dense lane asks for no redraw per key', () => {
  it('100 one-px moves across a 200k-key lane: the keys under 4 px apart are one target — one redraw asked for, none inside the event', () => {
    act(() => { E.kfTracks = [dense(), E.kfTracks[1]]; useApp.getState().setKfSel('gen'); refreshKeyframes(); });
    const draws = vi.fn();
    registerDrawer('kf', draws);
    const at0 = asked();
    for (let i = 0; i < 100; i++) hover(100 + i, Y('gen', 0.5));
    expect(asked() - at0).toBeLessThanOrEqual(2);
    expect(redraws.now).toBe(0);
    expect(draws).not.toHaveBeenCalled();
    expect(kfUi.hover).toMatchObject({ kind: 'dense', trId: 'gen' });
    expect(kfUi.hover?.key).toBeUndefined();                           // (no ring on one key of thousands)
    expect(kfUi.readout?.text).toBe('Gen · keys closer than 4 px here — zoom in to pick one');
    expect(canvas.style.cursor).toBe('grab');                          // (a press still grabs the nearest)
    // above the keys (no key within reach, the lane's empty space): what a double-click there does — on this lane every
    // GRID line holds keys a hair apart, so it adds nothing (the double-click's own rule, keysOnBeat); said per GRID line
    // (½ beat: 3⅓ px), never per key, so 20 px of moves ask for a redraw per line — and cost a window of keys, not the lane
    const at1 = asked();
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) hover(100 + i, Y('gen', 0.95));
    expect(performance.now() - t0).toBeLessThan(150);                  // (a filter of every key per move: 7 ms a move)
    expect(asked() - at1).toBeLessThanOrEqual(8);
    expect(redraws.now).toBe(0);
    expect(kfUi.hover).toMatchObject({ kind: 'lane', trId: 'gen' });
    expect(kfUi.readout?.text).toBe('a cut sits at 18 (5.3.000) — a double-click here adds nothing');
    expect(canvas.style.cursor).toBe('crosshair');
  });

  it('keys 6 px apart are each a target (a ring and a redraw per key); 3 px apart, one', () => {
    const lane = (gap: number): KfTrack => ({ id: 'gen', name: 'Gen', addr: '', color: '#fff', smooth: false,
      keys: Array.from({ length: 60 }, (_, i) => [Math.round(i * gap / (400 / 60) * 1000) / 1000, 0.5] as KfPoint) });
    act(() => { E.kfTracks = [lane(6), E.kfTracks[1]]; refreshKeyframes(); });
    let at0 = asked();
    for (let x = 100; x < 160; x++) hover(x, Y('gen', 0.5));
    expect(asked() - at0).toBeGreaterThanOrEqual(9);                   // (60 px over keys 6 px apart: every key its own)
    expect(kfUi.hover?.kind).toBe('key');
    act(() => { E.kfTracks = [lane(3), E.kfTracks[1]]; refreshKeyframes(); });
    hover(99, Y('gen', 0.5));
    at0 = asked();
    for (let x = 100; x < 160; x++) hover(x, Y('gen', 0.5));
    expect(asked() - at0).toBe(0);
    expect(kfUi.hover?.kind).toBe('dense');
  });

  it('a bend handle is found in a window around the pointer: the handle a scan of every segment finds — on a 200k-key lane, in no time', () => {
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    // wide segments (bendable, with handles) among runs of narrow ones, eases and holds mixed
    const keys: KfPoint[] = [];
    let b = 0;
    const modes = ['linear', 'easein', 'easeout', 'stepped', undefined];
    while (b < 59.5) {
      const m = modes[Math.floor(rnd() * modes.length)];
      keys.push(m ? [Math.round(b * 1000) / 1000, Math.round(rnd() * 1000) / 1000, m] : [Math.round(b * 1000) / 1000, Math.round(rnd() * 1000) / 1000]);
      const r = rnd();
      b += r < 0.05 ? 0 : r < 0.35 ? 0.5 + rnd() * 4 : 0.001 + rnd() * 0.05;   // (cuts, wide segments, narrow runs)
    }
    const tr: KfTrack = { id: 'mix', name: 'Mix', addr: '', color: '#fff', smooth: false, keys };
    act(() => { E.kfTracks = [tr]; useApp.getState().setKfSel('mix'); refreshKeyframes(); });
    /** The 0.24.0 wave-2 kfBendHandleAt: every segment of the lane measured, the first in index order within 7 px. */
    const scan = (px: number, py: number) => {
      const g = kfGeom(canvas)!;
      const row = g.rows.find((r) => r.kind === 'track' && r.track.id === 'mix')!;
      if (py < g.TY) return null;
      for (let i = 0; i + 1 < keys.length; i++) {
        const xa = kfB2x(keys[i][0], g), xb = kfB2x(keys[i + 1][0], g);
        if (xb - xa < KF_BEND_HANDLE_MIN_PX || !canBend(tr, i)) continue;
        const mb = (keys[i][0] + keys[i + 1][0]) / 2;
        if (Math.hypot(kfB2x(mb, g) - px, row.top + 6 + (1 - trackBaseAt(tr, mb)) * (row.h - 12) - py) <= 7) return i;
      }
      return null;
    };
    let found = 0;
    for (const [zoom, off] of [[1, 0], [6, 20], [40, 31]] as const) {
      act(() => { E.kfZoom = zoom; E.kfOff = off; refreshKeyframes(); });
      const g = kfGeom(canvas)!;
      const row = g.rows.find((r) => r.kind === 'track')!;
      expect(row.h).toBeGreaterThanOrEqual(96);                         // (the selected lane is tall enough to show handles)
      const handles: [number, number][] = [];
      for (let i = 0; i + 1 < keys.length; i++) {
        const mb = (keys[i][0] + keys[i + 1][0]) / 2;
        handles.push([kfB2x(mb, g), row.top + 6 + (1 - trackBaseAt(tr, mb)) * (row.h - 12)]);
      }
      for (let n = 0; n < 400; n++) {
        // around a random segment's middle (a handle or none), or anywhere
        const [hx, hy] = handles[Math.floor(rnd() * handles.length)];
        const [px, py] = rnd() < 0.7 ? [hx + (rnd() - 0.5) * 18, hy + (rnd() - 0.5) * 18] : [rnd() * 400, 16 + rnd() * 200];
        const want = scan(px, py);
        if (want != null) found++;
        expect(kfBendHandleAt(px, py, canvas)?.i ?? null).toBe(want);
      }
    }
    expect(found).toBeGreaterThan(20);                                 // (the points did land on handles)
    // the 200k-key lane selected and expanded: the handle the hover's pick looks for on every move costs two binary
    // searches, not a scan of the lane (5 ms a move here) — and a pick there still finds the key under the pointer
    const big = dense();
    act(() => { E.kfTracks = [big]; E.kfZoom = 1; E.kfOff = 0; useApp.getState().setKfSel('gen'); refreshKeyframes(); });
    expect(kfGeom(canvas)!.rows[0].h).toBeGreaterThanOrEqual(96);
    const t0 = performance.now();
    for (let n = 0; n < 1000; n++) kfBendHandleAt(rnd() * 400, 16 + rnd() * 200, canvas);
    expect(performance.now() - t0).toBeLessThan(300);                  // (a scan of every segment: over 5 s)
    expect(kfPick(200, Y('gen', 0.5), canvas).kind).toBe('key');
  }, 60_000);
});

describe('dense is the spacing of the keys around the target, not what a window around the pointer holds', () => {
  /** `n` keys at value 0.5, `gap` px apart at FIT (on the 1/1000-beat grid, as a GENERATOR lays them). */
  const lane = (gap: number, n = 100): KfTrack => ({ id: 'gen', name: 'Gen', addr: '', color: '#fff', smooth: false,
    keys: Array.from({ length: n }, (_, i) => [Math.round(i * gap / (400 / 60) * 1000) / 1000, 0.5] as KfPoint) });
  /** 120 one-px moves along the keys: every kind the hover took, how often it flipped, and the redraws asked for. */
  function sweep(): { kinds: string[]; flips: number; redraws: number; keys: number } {
    hover(99, Y('gen', 0.5));
    const at0 = asked();
    const kinds = new Set<string>(), keys = new Set<KfPoint>();
    let flips = 0, last = kfUi.hover?.kind;
    for (let x = 100; x < 220; x++) {
      hover(x, Y('gen', 0.5));
      const k = kfUi.hover?.kind ?? 'none';
      kinds.add(k);
      if (k !== last) flips++;
      last = k;
      const pk = kfPick(x, Y('gen', 0.5), canvas);
      if (pk.kind === 'key') keys.add(pk.key);
    }
    return { kinds: [...kinds], flips, redraws: asked() - at0, keys: keys.size };
  }

  // keys 24/7 ≈ 3.43 to 4 px apart put 6 or 7 in a 24 px window depending on where the pointer is: a count of the window
  // flipped the hover between one key and 'dense' every px or two (94 redraws over 120 px at 3.7 px)
  for (const gap of [3.5, 3.7, 3.9]) {
    it(`keys ${gap} px apart: one steady answer wherever the pointer is — dense, no flip, no redraw per key`, () => {
      act(() => { E.kfTracks = [lane(gap), E.kfTracks[1]]; useApp.getState().setKfSel('hue'); refreshKeyframes(); });
      const s = sweep();
      expect(s.kinds).toEqual(['dense']);
      expect(s.flips).toBe(0);
      expect(s.redraws).toBe(0);
      expect(kfUi.readout?.text).toBe('Gen · keys closer than 4 px here — zoom in to pick one');
    });
  }

  it('keys 4.5 px apart: each its own target, never dense — at most one redraw per key the pointer crosses', () => {
    act(() => { E.kfTracks = [lane(4.5), E.kfTracks[1]]; useApp.getState().setKfSel('hue'); refreshKeyframes(); });
    const s = sweep();
    expect(s.kinds).toEqual(['key']);
    expect(s.redraws).toBeLessThanOrEqual(s.keys);
    expect(s.redraws).toBeGreaterThanOrEqual(20);                      // (120 px over keys 4.5 px apart: every key its own)
  });

  it('a lone key 6.7 px from a dense run keeps its ring and its readout — it is the key a press there takes', () => {
    // [2, .5], [10, .8], then 1000 keys at 0.3 from beat 11 to 20 (0.06 px apart): the key at 10 stands 6.7 px from the run
    const keys: KfPoint[] = [[2, 0.5], [10, 0.8]];
    for (let i = 0; i < 1000; i++) keys.push([Math.round((11 + i * 0.009) * 1000) / 1000, 0.3]);
    act(() => { E.kfTracks = [{ id: 'gen', name: 'Gen', addr: '', color: '#fff', smooth: false, keys }, E.kfTracks[1]]; useApp.getState().setKfSel('hue'); refreshKeyframes(); });
    hover(X(10), Y('gen', 0.8));
    expect(kfUi.hover).toMatchObject({ kind: 'key', trId: 'gen', key: keys[1] });
    expect(kfUi.readout?.text).toBe('10 (3.3.000) · 0.800 · Linear');
    expect(canvas.style.cursor).toBe('grab');
    // inside the run: one target
    hover(X(15), Y('gen', 0.3));
    expect(kfUi.hover).toMatchObject({ kind: 'dense', trId: 'gen' });
    // back on the lone key, and a press there takes it
    hover(X(10), Y('gen', 0.8));
    expect(kfUi.hover?.key).toBe(keys[1]);
    fire(canvas, 'pointerdown', X(10), Y('gen', 0.8));
    expect(kfUi.drag?.key).toBe(keys[1]);
    fire(canvas, 'pointerup', X(10), Y('gen', 0.8));
  });

  it('a cut with ONE key 6.7 px after it, and a stepped lane whose steps are 8 px apart: never dense (the cut is one target)', () => {
    act(() => { E.kfTracks = [{ id: 'gen', name: 'Gen', addr: '', color: '#fff', smooth: false, keys: [[6, 0.2], [12, 0.2, 'linear'], [12.001, 0.9, 'linear'], [13, 0.5], [24, 0.6]] as KfPoint[] }, E.kfTracks[1]]; useApp.getState().setKfSel('hue'); refreshKeyframes(); });
    hover(X(12.001), Y('gen', 0.85));
    expect(kfUi.hover?.kind).toBe('key');
    expect(kfUi.readout?.text).toMatch(/^CUT · 12 /);
    const steps: KfPoint[] = [];
    for (let i = 0; i < 20; i++) { steps.push([Math.round(i * 1.2 * 1000) / 1000, 0.2, 'linear']); steps.push([Math.round((i * 1.2 + 0.001) * 1000) / 1000, 0.8, 'linear']); }
    act(() => { E.kfTracks = [{ id: 'gen', name: 'Gen', addr: '', color: '#fff', smooth: false, keys: steps }, E.kfTracks[1]]; refreshKeyframes(); });
    hover(X(6.001), Y('gen', 0.8));                                   // steps 8 px apart, each a cut
    expect(kfUi.hover?.kind).toBe('key');
  });

  it('a cut (two keys a hair apart) among keys 6 px apart is not a dense run: its CUT readout stays', () => {
    const keys: KfPoint[] = Array.from({ length: 40 }, (_, i) => [Math.round(i * 0.9 * 1000) / 1000, 0.5] as KfPoint);
    keys.splice(12, 0, [9.901, 0.9]);                                  // 9.9 → 9.901: a cut
    act(() => { E.kfTracks = [{ id: 'gen', name: 'Gen', addr: '', color: '#fff', smooth: false, keys }, E.kfTracks[1]]; useApp.getState().setKfSel('hue'); refreshKeyframes(); });
    hover(X(9.901), Y('gen', 0.85));
    expect(kfUi.hover?.kind).toBe('key');
    expect(kfUi.readout?.text).toMatch(/^CUT · 9\.9 \(3\.2\.900\) → 9\.901 \(3\.2\.901\)/);
  });

  it('a lane\'s empty space above keys 3 px apart: the ghost and "double-click: key at …" — what a double-click there writes', () => {
    const keys: KfPoint[] = Array.from({ length: 100 }, (_, i) => [Math.round(i * 3 / (400 / 60) * 1000) / 1000, 0.2] as KfPoint);
    act(() => { E.kfTracks = [{ id: 'gen', name: 'Gen', addr: '', color: '#fff', smooth: false, keys }, E.kfTracks[1]]; useApp.getState().setKfSel('hue'); refreshKeyframes(); });
    const px = X(10.3), py = Y('gen', 0.9);
    hover(px, py);
    expect(kfUi.hover).toMatchObject({ kind: 'lane', trId: 'gen', ghost: { beat: 10.5, value: 0.898 } });
    expect(kfUi.readout?.text).toBe('double-click: key at 10.5 (3.3.500) · 0.90');
    const before = keys.slice();
    fire(canvas, 'dblclick', px, py, { detail: 2 });
    expect(E.kfTracks[0].keys).toHaveLength(101);
    expect(E.kfTracks[0].keys.find((k) => !before.includes(k))?.slice(0, 2)).toEqual([10.5, 0.898]);
  });
});

describe('a hover said in another view goes', () => {
  it('a FOLLOW page under a still pointer: the frame it draws lets go of the old hover — never a readout or ghost naming a beat no longer there', () => {
    act(() => { setKfPrefs({ kfFollow: true }); E.kfZoom = 4; E.kfOff = 0; refreshKeyframes(); });   // 15 beats on screen
    const px = 200, py = Y('hue', 0.5);
    hover(px, py);
    expect(kfUi.readout?.text).toBe('double-click: key at 7.5 (2.4.500) · 0.50');
    expect(kfUi.hover?.ghost?.beat).toBe(7.5);
    // playing: the frame loop pages FOLLOW once the playhead leaves the view (tick calls kfFollow, then draws)
    act(() => { useTransport.setState({ playing: true }); });
    let paged = false;
    act(() => { paged = kfFollow(beatToSeconds(E.A!, 20), true); });
    expect(paged).toBe(true);
    expect(E.kfOff).toBeCloseTo(18.5, 9);
    expect(kfX2b(px, kfGeom(canvas)!)).toBeCloseTo(26, 9);
    drawKf(canvas, 'dim');                                             // (the frame the page asked for)
    expect(kfUi.hover).toBeNull();
    expect(kfUi.readout).toBeNull();
    // a frame with the view where it was keeps a hover said in it
    hover(px + 1, py);
    expect(kfUi.readout?.text).toMatch(/^double-click: key at 26 \(7\.3\.000\) · 0\.50$/);
    drawKf(canvas, 'dim');
    expect(kfUi.hover?.ghost?.beat).toBe(26);
    act(() => { useTransport.setState({ playing: false }); });
    pause();
    fire(canvas, 'dblclick', px + 1, py, { detail: 2 });
    expect(E.kfTracks[1].keys.map((k) => [k[0], k[1]])).toEqual([[26, 0.5]]);
  });

  it('a gesture\'s own readout is not a hover: a key drag\'s stays through a view move', () => {
    act(() => { E.kfZoom = 2; E.kfOff = 0; refreshKeyframes(); });
    fire(canvas, 'pointerdown', X(12), Y('dim', 0.62));
    fire(canvas, 'pointermove', X(12) + 20, Y('dim', 0.62));
    const ro = kfUi.readout;
    expect(ro?.text).toMatch(/ · 0\.620$/);
    act(() => { E.kfOff = 3; });
    drawKf(canvas, 'dim');
    expect(kfUi.readout).toBe(ro);
    fire(canvas, 'pointerup', X(12) + 20, Y('dim', 0.62));
  });
});

describe('the transform box costs the pointer nothing per key selected', () => {
  /** The 0.24.0 wave-2 kfBoxGeom: every key of every lane measured, the selected ones taken — the box as it must be. */
  function scanBox(g: KfGeom): KfBox | null {
    if (kfUi.multi.size < 2) return null;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, b0 = Infinity, b1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    let lane: KfBox['lane'] = null, lanes = 0;
    for (const row of g.rows) {
      if (row.kind !== 'track') continue;
      let here = false;
      for (const k of row.track.keys) {
        if (!kfUi.multi.has(k)) continue;
        here = true;
        const kx = kfB2x(k[0], g), ky = row.top + 6 + (1 - k[1]) * (row.h - 12);
        x0 = Math.min(x0, kx); x1 = Math.max(x1, kx); y0 = Math.min(y0, ky); y1 = Math.max(y1, ky);
        b0 = Math.min(b0, k[0]); b1 = Math.max(b1, k[0]); v0 = Math.min(v0, k[1]); v1 = Math.max(v1, k[1]);
      }
      if (here) { lanes++; lane = { tr: row.track, top: row.top, h: row.h }; }
    }
    if (!Number.isFinite(x0)) return null;
    return { x0: x0 - 9, x1: x1 + 9, y0: y0 - 9, y1: y1 + 9, lane: lanes === 1 ? lane : null, b0, b1, v0, v1 };
  }
  /**
   * The box the handles are found on is the box a scan of every key gives, to the bit — and the drawn one. The handles
   * first: what they read is what the last pick kept, measured before the change just made.
   */
  function expectBoxAsScanned() {
    const g = kfGeom(canvas)!;
    const want = scanBox(g);
    if (want) {
      const my = (want.y0 + want.y1) / 2;
      expect(kfBoxHandleAt(want.x0, my, canvas)?.box).toEqual(want);
      expect(kfBoxHandleAt(want.x1, my, canvas)?.box).toEqual(want);
    } else expect(kfBoxHandleAt(200, 100, canvas)).toBeNull();
    expect(kfBoxGeom(g)).toEqual(want);
  }

  it('100 hover moves with 200k keys selected: the selection is measured once, not per move — and in a fraction of the old cost', () => {
    const keys: KfPoint[] = [];
    for (let i = 0; i < 200_000; i++) keys.push([Math.round((i * 60 / 200_000) * 1e6) / 1e6, 0.3 + 0.4 * ((i % 50) / 50)]);
    act(() => { E.kfTracks = [{ id: 'gen', name: 'Gen', addr: '', color: '#ff4d8f', smooth: false, keys }, E.kfTracks[1]]; useApp.getState().setKfSel('hue'); refreshKeyframes(); });
    act(() => { selectKeys(keys.slice()); });                          // (Ctrl+A)
    const multi = kfUi.multi, has = multi.has.bind(multi);
    let asks = 0;
    multi.has = (k: KfPoint) => { asks++; return has(k); };
    const t0 = performance.now();
    for (let i = 0; i < 100; i++) hover(100 + i, Y('gen', 0.5));
    const ms = performance.now() - t0;
    // a scan of every key per move asked 20 million times and took ~900 ms (8.8 ms a move)
    expect(asks).toBeLessThanOrEqual(201_000);
    expect(ms).toBeLessThan(400);
    expect(kfUi.hover?.kind).toBe('dense');
    expectBoxAsScanned();
  }, 60_000);

  it('the box the handles are found on follows every edit, selection and view change — as a scan of every key finds it', () => {
    // DIMMER [6 .2] [12 .62] [18 .4] [24 .6]; HUE gets two keys
    act(() => { E.kfTracks[1].keys = [[9, 0.1], [30, 0.9]]; refreshKeyframes(); });
    act(() => { selectKeys([dim().keys[0], dim().keys[1], dim().keys[2]]); });
    expectBoxAsScanned();
    // a key drag, released away: the box goes with it
    fire(canvas, 'pointerdown', X(12), Y('dim', 0.62));
    fire(canvas, 'pointermove', X(14), Y('dim', 0.5));
    expectBoxAsScanned();                                               // (under the drag: measured as it is now)
    fire(canvas, 'pointerup', X(14), Y('dim', 0.5));
    expectBoxAsScanned();
    // a drag brought back where it started (no edit)
    const b = dim().keys[1][0], v = dim().keys[1][1];
    fire(canvas, 'pointerdown', X(b), Y('dim', v));
    fire(canvas, 'pointermove', X(b) + 30, Y('dim', v));
    expectBoxAsScanned();                                               // (a frame drawn mid-drag keeps nothing)
    fire(canvas, 'pointermove', X(b), Y('dim', v));
    fire(canvas, 'pointerup', X(b), Y('dim', v));
    expectBoxAsScanned();
    // → (the GRID) and ↑ move the selection
    act(() => { (host!.querySelector('[data-panel-key="keyframes"]') as HTMLElement).dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
    press('ArrowRight'); expectBoxAsScanned();
    press('ArrowUp'); expectBoxAsScanned();
    // a key of another lane joins the selection (Ctrl-click), then the undo of the nudges
    fire(canvas, 'pointerdown', X(30), Y('hue', 0.9), { ctrlKey: true }); fire(canvas, 'pointerup', X(30), Y('hue', 0.9), { ctrlKey: true });
    expectBoxAsScanned();
    press('z', { ctrlKey: true }); expectBoxAsScanned();
    // the view: zoomed in and moved, and the rows re-laid (EXPAND)
    act(() => { E.kfZoom = 3; E.kfOff = 4; refreshKeyframes(); }); expectBoxAsScanned();
    act(() => { selectKeys(dim().keys.slice(0, 3)); });
    act(() => { E.kfSolo = 'dim'; refreshKeyframes(); }); expectBoxAsScanned();
    // a lane's keys replaced outright, and a key deleted in place
    act(() => { E.kfSolo = null; dim().keys = dim().keys.map((k) => [k[0] + 1, k[1]] as KfPoint); refreshKeyframes(); }); expectBoxAsScanned();
    act(() => { selectKeys(dim().keys.slice()); });
    act(() => { dim().keys.splice(0, 1); refreshKeyframes(); }); expectBoxAsScanned();
    // an edit in place that says so with nothing but a keyframes revision (the inspector, a menu, the MCP)
    act(() => { dim().keys[0][1] = 0.05; dim().keys[2][0] = 29; refreshKeyframes(); }); expectBoxAsScanned();
  });
});

describe('kfHit finds a key by binary search', () => {
  it('on a 200k-key lane, the same index a scan of every key finds, for 1000 random points (the first on a tie)', () => {
    let seed = 11;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    const keys: KfPoint[] = [];
    let b = 0;
    for (let i = 0; i < 200_000; i++) {
      const r = rnd();
      b += r < 0.1 ? 0 : r < 0.2 ? 0.001 : rnd() * 0.0006;           // stacked keys, cuts, and keys a hair apart
      keys.push([Math.round(Math.min(59.999, b) * 1000) / 1000, Math.round(rnd() * 1000) / 1000]);
    }
    keys.sort((p, q) => p[0] - q[0]);
    const big: KfTrack = { id: 'big', name: 'Big', addr: '', color: '#fff', smooth: false, keys };
    act(() => { E.kfTracks = [big]; refreshKeyframes(); });
    const kx = new Float64Array(keys.length), ky = new Float64Array(keys.length);
    /** The old kfHit: every key measured, the first strictly nearest within 12 px. */
    const scan = (px: number, py: number) => {
      const g = kfGeom(canvas)!;
      const row = g.rows.find((r) => r.kind === 'track' && py >= r.top && py < r.top + r.h);
      if (!row) return null;
      let bi = -1, bd = 12;
      for (let i = 0; i < keys.length; i++) { const d = Math.hypot(kx[i] - px, ky[i] - py); if (d < bd) { bd = d; bi = i; } }
      return bi;
    };
    for (const zoom of [1, 400]) {
      act(() => { E.kfZoom = zoom; E.kfOff = zoom === 1 ? 0 : 20; });
      const g = kfGeom(canvas)!;
      const row = g.rows.find((r) => r.kind === 'track')!;
      keys.forEach(([kb, v], i) => { kx[i] = kfB2x(kb, g); ky[i] = row.top + 6 + (1 - v) * (row.h - 12); });
      for (let n = 0; n < 500; n++) {
        const px = rnd() * 400, py = 16 + rnd() * 200;
        expect(kfHit(px, py, canvas)?.bi ?? null).toBe(scan(px, py));
      }
    }
    // and it costs a window's worth of keys, not the lane: 1000 hover picks take a moment, not 1000 × 200k hypot (seconds)
    const t0 = performance.now();
    for (let n = 0; n < 1000; n++) kfHit(rnd() * 400, 16 + rnd() * 200, canvas);
    expect(performance.now() - t0).toBeLessThan(400);
  }, 60_000);
});

/**
 * A 2D context that records every call (with the alpha it was made at) and keeps every property set on it — saved and
 * restored with save() / restore(), as a canvas does.
 */
type Call = { op: string; args: unknown[]; alpha: number };
function recorder(): { ctx: CanvasRenderingContext2D; calls: Call[] } {
  const calls: Call[] = [];
  let props: Record<string | symbol, unknown> = { globalAlpha: 1 };
  const saved: Record<string | symbol, unknown>[] = [];
  const own: Record<string, unknown> = {
    save: () => { saved.push({ ...props }); },
    restore: () => { props = saved.pop() ?? props; },
    measureText: (s: string) => ({ width: s.length * 5 }),
  };
  const ctx = new Proxy({}, {
    get: (_t, p) => (typeof p === 'string' && p in own ? own[p] : p in props ? props[p]
      : (...args: unknown[]) => { calls.push({ op: String(p), args, alpha: props.globalAlpha as number }); }),
    set: (_t, p, v) => { props[p] = v; return true; },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}
/** What a canvas shows now: the calls since its last clear. */
function shown(calls: Call[]): Call[] {
  let i = calls.length - 1;
  while (i >= 0 && calls[i].op !== 'clearRect') i--;
  return calls.slice(i + 1);
}
const near = (c: Call, x: number, y: number) => Math.abs((c.args[0] as number) - x) < 0.01 && Math.abs((c.args[1] as number) - y) < 0.01;
/** Each diamond drawn at (x, y): the translate there and the square filled after it — its half side and its alpha. */
function diamondsAt(calls: Call[], x: number, y: number): { r: number; alpha: number }[] {
  const out: { r: number; alpha: number }[] = [];
  calls.forEach((c, i) => {
    if (c.op !== 'translate' || !near(c, x, y)) return;
    const f = calls.slice(i + 1).find((d) => d.op === 'fillRect');
    if (f) out.push({ r: -(f.args[0] as number), alpha: f.alpha });
  });
  return out;
}
/** Every square filled at half strength — the ghost is the only diamond drawn at 0.5. */
const halfDiamonds = (calls: Call[]) => calls.filter((c) => c.op === 'fillRect' && c.alpha === 0.5);

describe('a hover repaints its own layer over the lanes, never the lanes', () => {
  let pending: FrameRequestCallback | null = null;
  let stop: (() => void) | null = null;
  /** One animation frame of the app's real loop (engine/tick.ts). */
  const frame = () => { const cb = pending; pending = null; act(() => { cb?.(performance.now()); }); };
  /** The lanes canvas and the hover layer each draw into a context of their own (`lanesDrawn` false: the lanes get none). */
  function contexts(lanesDrawn = true) {
    const lanes = recorder(), layer = recorder();
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(function (this: HTMLCanvasElement) {
      return this === canvas ? lanesDrawn ? lanes.ctx : null : this.classList.contains('kf-hover') ? layer.ctx : null;
    } as never);
    return { lanes, layer };
  }
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending = cb; return 1; });
    vi.stubGlobal('cancelAnimationFrame', () => { pending = null; });
    act(() => { stop = startTick(); });
  });
  afterEach(() => { stop?.(); stop = null; pending = null; });

  it('60 moves over the empty space of a lane beside a 200k-key lane: the lanes drawer runs 0 times, markDirty 0 times — the hover layer shows the ghost', () => {
    const { layer } = contexts(false);                                  // (jsdom has no canvas: the frames are counted, not timed)
    act(() => { E.kfTracks = [dense(), E.kfTracks[0]]; useApp.getState().setKfSel('dim'); refreshKeyframes(); });
    frame(); frame();
    const f0 = redraws.frame, n0 = redraws.now, kf0 = redraws.drawn.kf ?? 0, ov0 = redraws.overlay;
    layer.calls.length = 0;
    const row = laneRow('dim');
    // after DIMMER's last key (beat 24, 0.6): its flat line sits at 0.6, the pointer 13 to 32 px above it
    for (let i = 0; i < 60; i++) { hover(200 + 3 * i, row.top + 8 + (i % 20)); frame(); }
    expect(redraws.frame - f0).toBe(0);
    expect(redraws.now - n0).toBe(0);
    expect((redraws.drawn.kf ?? 0) - kf0).toBe(0);                    // (a frame of the lanes: 1.8 s with this lane at FIT)
    expect(redraws.overlay - ov0).toBeGreaterThanOrEqual(30);         // (the ghost moved with the pointer)
    expect(layer.calls.filter((c) => c.op === 'clearRect').length).toBeGreaterThanOrEqual(30);
    const ghost = kfUi.hover?.ghost;
    expect(kfUi.hover).toMatchObject({ kind: 'lane', trId: 'dim' });
    expect(diamondsAt(shown(layer.calls), X(ghost!.beat), Y('dim', ghost!.value))).toEqual([{ r: 5, alpha: 0.5 }]);
  }, 60_000);

  it('the ring and the ghost are painted on the hover layer on the next frame — the lanes canvas draws neither, even on a full frame', () => {
    const { lanes, layer } = contexts();
    frame(); frame();
    expect(host!.querySelector('canvas.kf-hover')).not.toBeNull();
    expect(host!.querySelector('canvas')).toBe(canvas);                // (the lanes canvas first: the layer is stacked over it)
    lanes.calls.length = 0; layer.calls.length = 0;
    hover(X(12), Y('dim', 0.62));
    expect(layer.calls).toEqual([]);                                   // (never inside the event)
    frame();
    expect(lanes.calls).toEqual([]);                                   // (the lanes are not drawn for a hover)
    // DIMMER is the selected lane: its keys are drawn 5 px, the hovered one a size larger, with its readout
    expect(diamondsAt(shown(layer.calls), X(12), Y('dim', 0.62))).toEqual([{ r: 6, alpha: 1 }]);
    expect(shown(layer.calls).some((c) => c.op === 'fillText' && c.args[0] === '12 (4.1.000) · 0.620 · Ease In')).toBe(true);
    // a full frame (anything that marks the lanes dirty) draws the lanes plain and paints the layer again, as it was
    act(() => { refreshKeyframes(); });
    frame();
    expect(diamondsAt(shown(lanes.calls), X(12), Y('dim', 0.62))).toEqual([{ r: 5, alpha: 1 }]);
    expect(shown(lanes.calls).some((c) => c.op === 'fillText' && String(c.args[0]).includes('Ease In'))).toBe(false);
    expect(diamondsAt(shown(layer.calls), X(12), Y('dim', 0.62))).toEqual([{ r: 6, alpha: 1 }]);
    // the empty space of HUE: the ghost, on the layer alone
    lanes.calls.length = 0;
    hover(X(30.2), Y('hue', 0.3));
    frame();
    expect(lanes.calls).toEqual([]);
    const ghost = kfUi.hover!.ghost!;
    expect(diamondsAt(shown(layer.calls), X(ghost.beat), Y('hue', ghost.value))).toEqual([{ r: 5, alpha: 0.5 }]);
    act(() => { refreshKeyframes(); });
    frame();
    expect(halfDiamonds(shown(lanes.calls))).toEqual([]);
    expect(halfDiamonds(shown(layer.calls))).toHaveLength(1);
    // the pointer leaves: the layer is cleared on the next frame, the lanes are not drawn
    lanes.calls.length = 0;
    act(() => { canvas.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body })); });
    frame();
    expect(lanes.calls).toEqual([]);
    expect(shown(layer.calls)).toEqual([]);
  });

  it('a ghost is said anew only when its beat or the value its readout shows changes — not for each pixel up or down', () => {
    act(() => { E.kfSolo = 'hue'; refreshKeyframes(); });              // HUE alone: 200 px tall, 0.01 of value is over 1.8 px
    const row = laneRow('hue');
    expect(row.h).toBe(200);
    const px = X(30.2);
    hover(px, row.top + 20);
    const at0 = asked();
    let said = kfUi.hover!.ghost!.value.toFixed(2), changes = 0;
    const exact = new Set<number>();
    for (let i = 1; i <= 40; i++) {
      hover(px, row.top + 20 + i);
      exact.add(Math.round((1 - (i + 14) / (row.h - 12)) * 1000) / 1000);   // (the value a double-click there writes)
      const v = kfUi.hover!.ghost!.value.toFixed(2);
      if (v !== said) { changes++; said = v; }
    }
    expect(exact.size).toBe(40);                                       // (to 1/1000 the value changes with every pixel)
    expect(changes).toBeLessThanOrEqual(25);
    expect(asked() - at0).toBe(changes);                               // (a repaint of the layer per value shown, no more)
    expect(kfUi.hover!.ghost!.beat).toBe(30);
    expect(kfUi.readout?.text).toBe(`double-click: key at 30 (8.3.000) · ${said}`);
    // a double-click writes the value under the pointer, to 1/1000, as ever
    fire(canvas, 'dblclick', px, row.top + 60, { detail: 2 });
    expect(E.kfTracks[1].keys.map((k) => [k[0], k[1]])).toEqual([[30, Math.round((1 - 54 / 188) * 1000) / 1000]]);
  });

  it('an edit or a view change clears or moves what the hover layer shows', () => {
    const { layer } = contexts();
    frame(); frame();
    // a ghost, then the wheel zooms: the hover goes (the next move says it anew), and the frame that draws the new view
    // clears the layer
    hover(X(30.2), Y('hue', 0.3));
    frame();
    expect(halfDiamonds(shown(layer.calls))).toHaveLength(1);
    act(() => { canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, clientX: 200, clientY: 150, bubbles: true, cancelable: true })); });
    frame();
    expect(E.kfZoom).toBeGreaterThan(1);
    expect(kfUi.hover).toBeNull();
    expect(shown(layer.calls)).toEqual([]);
    // the view moved under a still pointer by anything else (FIT, 4 BEATS, a key): the hover is said anew where the pointer
    // rests, and its ghost moves with the view
    hover(X(45.2), Y('hue', 0.3));
    frame();
    const was = kfUi.hover!.ghost!;
    act(() => { E.kfZoom = 1; E.kfOff = 0; refreshKeyframes(); });
    frame();
    const now = kfUi.hover!.ghost!;
    expect(now.beat).not.toBe(was.beat);
    expect(halfDiamonds(shown(layer.calls))).toHaveLength(1);
    expect(diamondsAt(shown(layer.calls), X(now.beat), Y('hue', now.value))).toEqual([{ r: 5, alpha: 0.5 }]);
    // a key selected, then hovered: ↑ moves it under the still pointer — the ring moves with it
    fire(canvas, 'pointerdown', X(12), Y('dim', 0.62)); fire(canvas, 'pointerup', X(12), Y('dim', 0.62));
    hover(X(12) + 1, Y('dim', 0.62));
    frame();
    expect(diamondsAt(shown(layer.calls), X(12), Y('dim', 0.62))).toEqual([{ r: 7, alpha: 1 }]);   // (selected: 6, hovered: 7)
    press('ArrowUp');
    frame();
    expect(dim().keys[1][1]).toBe(0.63);
    expect(diamondsAt(shown(layer.calls), X(12), Y('dim', 0.62))).toEqual([]);
    expect(diamondsAt(shown(layer.calls), X(12), Y('dim', 0.63))).toEqual([{ r: 7, alpha: 1 }]);
    // the key deleted: no ring is left on the layer — the empty space there shows its ghost
    press('Delete');
    frame();
    expect(dim().keys.some((k) => k[0] === 12)).toBe(false);
    expect(kfUi.hover?.kind).toBe('lane');
    // (a diamond is a square centred on its translate: the ring's is 6 px or more a side, the readout's tag is no square)
    expect(shown(layer.calls).filter((c) => c.op === 'fillRect' && c.args[0] === -(c.args[2] as number) / 2 && (c.args[2] as number) >= 12)).toEqual([]);
    expect(halfDiamonds(shown(layer.calls))).toHaveLength(1);
  });
});
