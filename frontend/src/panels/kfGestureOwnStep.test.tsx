/**
 * 0.24.0 review (entry-keys-ease #1, the KEYFRAMES half) — a gesture gives back its OWN undo step, never the one on top.
 * A key drag, a bend, a box stretch and a lane resize each take one step at their first real change, and give it back
 * when they end where they began (or an undo cancels them mid-way). They gave back whatever step was on top: a step
 * pushed while the pointer was held (a key pressed mid-drag) was popped in their place — that action's step gone, the
 * gesture's own left behind. Each gesture now keeps its step by identity (notes.undoTop right after its push) and gives
 * it back only while it is still the top one, as SIGNAL NOTES, the section handles and the key runs do.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { cancelKfGestures, kfB2x, kfBoxGeom, kfGeom, kfUi, type KfPlacedRow } from '@/engine/drawKf';
import { refreshKeyframes } from '@/engine/keyframes';
import { clearHistory, pushUndo, undo, undoDepth, undoTop } from '@/engine/notes';
import { isScrubbing, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';

// the harness of panels/kfCancelGestures.test.tsx: 400 × 216, a 60-beat song, two lanes of 100 px under a 16 px ruler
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
function fire(el: Element, type: string, x: number, y: number, init: MouseEventInit = {}) {
  act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: Math.round(x), clientY: Math.round(y), button: 0, ...init })); });
}
const dim = () => E.kfTracks[0];
const hue = () => E.kfTracks[1];
function laneRow(id: string): KfPlacedRow { return kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === id)!; }
const X = (b: number) => kfB2x(b, kfGeom(canvas)!);
const Y = (id: string, v: number) => { const row = laneRow(id); return row.top + 6 + (1 - v) * (row.h - 12); };
const ORIGINAL: KfPoint[] = [[6, 0.2, 'linear'], [12, 0.8], [18, 0.4], [24, 0.6]];

/** Another action's step, taken while the gesture is held (as a key pressed mid-drag takes one): Hue's key lifted. */
function stepOnTop(): object {
  act(() => { pushUndo({ label: 'hue lifted' }); hue().keys[0][1] = 0.9; refreshKeyframes(); });
  return undoTop()!;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  clearHistory();
  songDataFor('kf-ownstep').analysis = analysis();
  setActiveSong('kf-ownstep');
  E.kfTracks = [
    { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: JSON.parse(JSON.stringify(ORIGINAL)) as KfPoint[] },
    { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: true, keys: [[6, 0.5]] },
  ];
  songDataFor('kf-ownstep').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('kf-ownstep').paramGroups = E.paramGroups;
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfMenu: null, snSel: null, edMenu: null, kfDraw: false });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, kfLayers: { waveform: false, hits: false, cues: false }, rev: s.rev + 1 }));
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<div data-panel-key="keyframes"><KeyframesPanel /></div>); });
  act(() => { refreshKeyframes(); });
  canvas = host.querySelector('canvas')!;
});
afterEach(() => {
  if (isScrubbing()) scrubEnd();
  pause();
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('a gesture back where it began gives back its own step, never the one on top', () => {
  it('a key dragged away and back: the step taken on top of the drag stays — and undoes what it did', () => {
    const p = { x: X(12), y: Y('dim', 0.8) };
    const depth = undoDepth();
    fire(canvas, 'pointerdown', p.x, p.y);
    fire(canvas, 'pointermove', p.x + 20, p.y - 10);
    expect(undoDepth()).toBe(depth + 1);                               // the drag's own step
    const other = stepOnTop();
    fire(canvas, 'pointermove', p.x, p.y);
    fire(canvas, 'pointerup', p.x, p.y);
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 18, 24]);
    expect(undoTop()).toBe(other);                                     // (0.24.0: popped — the drag's own step left under it)
    expect(undoDepth()).toBe(depth + 2);
    act(() => { undo(); });
    expect(hue().keys[0][1]).toBe(0.5);                                // the other action's step still undoes it
  });

  it('a key dragged and its drag still on top: given back as before — no step left', () => {
    const p = { x: X(12), y: Y('dim', 0.8) };
    const depth = undoDepth();
    fire(canvas, 'pointerdown', p.x, p.y);
    fire(canvas, 'pointermove', p.x + 20, p.y - 10);
    fire(canvas, 'pointermove', p.x, p.y);
    fire(canvas, 'pointerup', p.x, p.y);
    expect(undoDepth()).toBe(depth);
  });

  it('an Alt-drag bend back to its mode: the step on top stays', () => {
    const depth = undoDepth();
    const y = Y('dim', 0.7);                                           // on the rising segment 6 → 12 at beat 10.5
    fire(canvas, 'pointerdown', X(10.5), y, { altKey: true });
    fire(canvas, 'pointermove', X(10.5), y + 20, { altKey: true });
    expect(dim().keys[0][2]).toMatch(/^bend:/);
    const other = stepOnTop();
    fire(canvas, 'pointermove', X(10.5), y, { altKey: true });
    fire(canvas, 'pointerup', X(10.5), y, { altKey: true });
    expect(dim().keys[0][2]).toBe('linear');
    expect(undoTop()).toBe(other);
    expect(undoDepth()).toBe(depth + 2);
  });

  it('a box stretch back to where it began: the step on top stays', () => {
    act(() => { kfUi.multi = new Set(dim().keys.slice(0, 3)); refreshKeyframes(); });
    const box = kfBoxGeom(kfGeom(canvas)!)!;
    const hy = (box.y0 + box.y1) / 2;
    const depth = undoDepth();
    fire(canvas, 'pointerdown', box.x1, hy);
    fire(canvas, 'pointermove', X(21) + 9, hy);
    expect(dim().keys.map((k) => k[0])).toEqual([6, 13.5, 21, 24]);
    const other = stepOnTop();
    fire(canvas, 'pointermove', box.x1, hy);
    fire(canvas, 'pointerup', box.x1, hy);
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 18, 24]);
    expect(undoTop()).toBe(other);
    expect(undoDepth()).toBe(depth + 2);
  });

  it('a lane resized and back: the step on top stays', () => {
    const grip = host!.querySelector('[data-kf-lane="dim"] .kf-lrsz')!;
    const depth = undoDepth();
    fire(grip, 'pointerdown', 5, 110);
    fire(grip, 'pointermove', 5, 160);
    expect(dim().h).toBeGreaterThan(1);
    const other = stepOnTop();
    fire(grip, 'pointermove', 5, 110);
    fire(grip, 'pointerup', 5, 110);
    expect(undoTop()).toBe(other);
    expect(undoDepth()).toBe(depth + 2);
  });
});

describe('an undo mid-gesture (cancelKfGestures) gives back only the step the gesture took', () => {
  it('a key held mid-drag with another step on top: the keys go back, the other step stays on top', () => {
    const p = { x: X(12), y: Y('dim', 0.8) };
    const depth = undoDepth();
    fire(canvas, 'pointerdown', p.x, p.y);
    fire(canvas, 'pointermove', p.x + 20, p.y - 10);
    const other = stepOnTop();
    let took = false;
    act(() => { took = cancelKfGestures(); });
    expect(took).toBe(true);
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 18, 24]);
    expect(undoTop()).toBe(other);
    expect(undoDepth()).toBe(depth + 2);
    fire(canvas, 'pointerup', p.x + 20, p.y - 10);
    expect(undoTop()).toBe(other);
  });

  it('a bend, a box stretch and a stroke under way with another step on top: none of them pops it', () => {
    // the bend
    const y = Y('dim', 0.7);
    fire(canvas, 'pointerdown', X(10.5), y, { altKey: true });
    fire(canvas, 'pointermove', X(10.5), y + 20, { altKey: true });
    let other = stepOnTop();
    act(() => { cancelKfGestures(); });
    expect(dim().keys[0][2]).toBe('linear');
    expect(undoTop()).toBe(other);
    fire(canvas, 'pointerup', X(10.5), y + 20);
    // the box
    act(() => { kfUi.multi = new Set(dim().keys.slice(0, 3)); refreshKeyframes(); });
    const box = kfBoxGeom(kfGeom(canvas)!)!;
    const hy = (box.y0 + box.y1) / 2;
    fire(canvas, 'pointerdown', box.x1, hy);
    fire(canvas, 'pointermove', X(21) + 9, hy);
    other = stepOnTop();
    act(() => { cancelKfGestures(); });
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 18, 24]);
    expect(undoTop()).toBe(other);
    fire(canvas, 'pointerup', X(21) + 9, hy);
    // the stroke
    act(() => { kfUi.multi = new Set(); useApp.getState().setKfDraw(true); });
    fire(canvas, 'pointerdown', X(30), Y('hue', 0.2));
    for (let b = 30.25; b <= 34; b += 0.25) fire(canvas, 'pointermove', X(b), Y('hue', 0.2));
    other = stepOnTop();
    act(() => { cancelKfGestures(); });
    expect(undoTop()).toBe(other);
  });
});
