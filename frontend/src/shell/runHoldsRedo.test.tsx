/**
 * 0.24.0 — a no-op in the middle of a key run costs the run nothing. An arrow run (or a Ctrl+↑ / Ctrl+↓ burst) takes one
 * undo step as it begins, sets the song's redo aside on it and, back where it began, gives that step back with the redo.
 * A step pushed and given back on top of it in between — a click on the BEND slider that bent nothing, a key dragged out
 * and back on the canvas — took the run's holds with it (pushUndo ends the edit of the step below): the run came back
 * home, gave back an empty-handed step, and a pending Ctrl+Y did nothing — and at 60 steps the oldest step was gone for
 * good. The push now keeps what it takes from the step below, and its give-back puts it back there.
 *
 * A 60-beat song (120 BPM, 30 s) on a 400 × 216 canvas, GRID 1 and SNAP on; the lane DIMMER is [6, .2] [12, .8]
 * [18, .4] [24, .6], all linear, and HUE [6, .5].
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { KfMenu } from './KfMenus';
import { useKeyboard } from './useKeyboard';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfB2x, kfGeom, kfUi, selectKey, type KfPlacedRow } from '@/engine/drawKf';
import { bumpKeyframes, refreshKeyframes } from '@/engine/keyframes';
import { clearHistory, pushUndo, redoDepth, undo, undoDepth, UNDO_LEVELS } from '@/engine/notes';
import { isScrubbing, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';

const SONG = 'run-holds-redo';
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
  return (
    <>
      <div data-panel-key="keyframes"><KeyframesPanel /></div>
      <KfMenu />
    </>
  );
}
function fire(el: Element, type: string, x: number, y: number, init: MouseEventInit = {}) {
  act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: Math.round(x), clientY: Math.round(y), button: 0, ...init })); });
}
function press(key: string, init: KeyboardEventInit = {}) {
  act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })); });
}
const dim = () => E.kfTracks[0];
const hue = () => E.kfTracks[1];
const keysJson = () => JSON.stringify(E.kfTracks.map((t) => t.keys));
function laneRow(id: string): KfPlacedRow { return kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === id)!; }
const X = (b: number) => kfB2x(b, kfGeom(canvas)!);
const Y = (id: string, v: number) => { const row = laneRow(id); return row.top + 6 + (1 - v) * (row.h - 12); };
const inspectorSlider = () => document.querySelector<HTMLInputElement>('.kf-insp .kf-insp-bend')!;
/** A click on the inspector's BEND slider that moves nothing: its press takes a step, its release gives it back. */
function sliderClick() {
  const s = inspectorSlider();
  expect(s).toBeTruthy();
  act(() => { s.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true })); });
  act(() => { s.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, cancelable: true })); });
}
/** A key dragged 20 px out and back to where it was: its step taken, and given back on the release. */
function dragOutAndBack(b: number, v: number) {
  fire(canvas, 'pointerdown', X(b), Y('dim', v));
  fire(canvas, 'pointermove', X(b) + 20, Y('dim', v));
  fire(canvas, 'pointermove', X(b), Y('dim', v));
  fire(canvas, 'pointerup', X(b), Y('dim', v));
}
/** An edit on HUE taken back: one redo pending. */
function pendingRedo() {
  act(() => { pushUndo({ label: 'hue lifted' }); hue().keys[0][1] = 0.9; bumpKeyframes(); });
  act(() => { undo(); });
  expect(hue().keys[0][1]).toBe(0.5);
  expect(redoDepth()).toBe(1);
}
/** Ctrl+Y brings the HUE edit back. */
function expectRedoIntact() {
  expect(redoDepth()).toBe(1);
  press('y', { ctrlKey: true });
  expect(hue().keys[0][1]).toBe(0.9);
}
/** `n` steps of history, each a real edit of HUE. */
function history(n: number) {
  for (let i = 0; i < n; i++) act(() => { pushUndo({ label: `old ${i}` }); hue().keys[0][1] = Math.round((0.1 + i / 1000) * 1000) / 1000; bumpKeyframes(); });
  expect(undoDepth()).toBe(n);
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  clearHistory();
  songDataFor(SONG).analysis = analysis();
  setActiveSong(SONG);
  E.kfTracks = [
    { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[6, 0.2, 'linear'], [12, 0.8, 'linear'], [18, 0.4, 'linear'], [24, 0.6, 'linear']] as KfPoint[] },
    { id: 'hue', name: 'Hue', addr: '/hue', color: '#7dd8ff', smooth: false, keys: [[6, 0.5, 'linear']] as KfPoint[] },
  ];
  songDataFor(SONG).kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor(SONG).paramGroups = E.paramGroups;
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfSelAuto: false, kfMenu: null, snSel: null, edMenu: null, kfDraw: false });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  setKfPrefs({ kfGrid: '1' });
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<Harness />); });
  act(() => { refreshKeyframes(); });
  canvas = host.querySelector('canvas')!;
  // KEYFRAMES in front
  act(() => { host!.querySelector('[data-panel-key="keyframes"]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
});
afterEach(() => {
  if (isScrubbing()) scrubEnd();
  pause();
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('a BEND slider click that bends nothing, in the middle of a key run', () => {
  it('(a) → , a click on the slider, ← : the keys as they were, no step, and the pending redo still redoes', () => {
    pendingRedo();
    act(() => { selectKey(dim(), dim().keys[1]); });
    const before = keysJson();
    const depth = undoDepth();
    press('ArrowRight');
    expect(dim().keys[1][0]).toBe(13);
    expect(redoDepth()).toBe(0);                                     // (set aside on the run's step)
    sliderClick();
    expect(undoDepth()).toBe(depth + 1);                             // the click gave its own step back
    press('ArrowLeft');
    expect(keysJson()).toBe(before);
    expect(undoDepth()).toBe(depth);
    expectRedoIntact();
  });

  it('(b) Ctrl+↑, a click on the slider, Ctrl+↓: the curve straight again, no step, and the pending redo still redoes', () => {
    pendingRedo();
    act(() => { selectKey(dim(), dim().keys[1]); });
    const before = keysJson();
    const depth = undoDepth();
    press('ArrowUp', { ctrlKey: true });
    expect(dim().keys[1][2]).toMatch(/^bend:/);
    sliderClick();
    press('ArrowDown', { ctrlKey: true });
    expect(keysJson()).toBe(before);
    expect(undoDepth()).toBe(depth);
    expectRedoIntact();
  });

  it('at 60 steps: → , a click on the slider, ← — the history is as it was, down to the very first step', () => {
    history(UNDO_LEVELS);
    act(() => { selectKey(dim(), dim().keys[1]); });
    press('ArrowRight');
    expect(undoDepth()).toBe(UNDO_LEVELS);                           // (the run's push evicted the oldest)
    sliderClick();
    press('ArrowLeft');
    expect(dim().keys[1][0]).toBe(12);
    expect(undoDepth()).toBe(UNDO_LEVELS);
    for (let i = 0; i < UNDO_LEVELS; i++) act(() => { expect(undo()).toBe(true); });
    expect(hue().keys[0][1]).toBe(0.5);                              // the first step was still there to take back
  });
});

describe('a key dragged out and back on the canvas, in the middle of a key run', () => {
  it('→ , the key dragged 20 px and back, ← : no step, and the pending redo still redoes', () => {
    pendingRedo();
    fire(canvas, 'pointerdown', X(12), Y('dim', 0.8)); fire(canvas, 'pointerup', X(12), Y('dim', 0.8));
    const k = dim().keys[1];
    expect(kfUi.keySel?.key).toBe(k);
    const depth = undoDepth();
    press('ArrowRight');
    expect(k[0]).toBe(13);
    dragOutAndBack(13, 0.8);
    expect(k[0]).toBe(13);
    expect(undoDepth()).toBe(depth + 1);                             // the drag gave its own step back
    press('ArrowLeft');
    expect(k[0]).toBe(12);
    expect(undoDepth()).toBe(depth);
    expectRedoIntact();
  });

  it('at 60 steps: → , a drag out and back, ← — the oldest step the run evicted comes back with it', () => {
    history(UNDO_LEVELS);
    fire(canvas, 'pointerdown', X(12), Y('dim', 0.8)); fire(canvas, 'pointerup', X(12), Y('dim', 0.8));
    const k = dim().keys[1];
    press('ArrowRight');
    dragOutAndBack(13, 0.8);
    press('ArrowLeft');
    expect(k[0]).toBe(12);
    expect(undoDepth()).toBe(UNDO_LEVELS);
    for (let i = 0; i < UNDO_LEVELS; i++) act(() => { expect(undo()).toBe(true); });
    expect(hue().keys[0][1]).toBe(0.5);
  });
});
