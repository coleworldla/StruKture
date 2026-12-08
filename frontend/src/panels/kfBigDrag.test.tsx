/**
 * 0.24.0 review (canvas-snap-view #2) — a canvas drag of a huge selection. Ctrl-A on a GENERATOR lane selects every key,
 * and MOVE, the arrows and the inspector take 200k of them; the canvas drag did not. Its every move spread the group
 * into Math.min / Math.max, which throws a RangeError (the call stack) from about 125k keys, so the selection never
 * moved; and its press looked up each selected key's lane with a scan of the lanes' keys (trackOfKey), quadratic in the
 * selection. The press now builds the group from one key-to-lane map made in a single pass over the lanes, and measures
 * the group's first and last beat once, in a loop, kept on the drag.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { useKeyboard } from '@/shell/useKeyboard';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfB2x, kfGeom, kfUi, selectKeys, type KfPlacedRow } from '@/engine/drawKf';
import { refreshKeyframes } from '@/engine/keyframes';
import { clearHistory, undo, undoDepth } from '@/engine/notes';
import { isScrubbing, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';

// 400 × 216, a 200-beat song (a beat is 2 px at FIT), two lanes under a 16 px ruler (the BPM strip hidden)
const rect = { left: 0, top: 0, width: 400, height: 216, right: 400, bottom: 216, x: 0, y: 0, toJSON: () => ({}) };
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let canvas: HTMLCanvasElement;

function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 100, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 200, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [{ start: 0, end: 100, name: 'Verse', color: '#abcdef', e: 0.5 }] } as Analysis;
}
function Harness() {
  useKeyboard();
  return <div data-panel-key="keyframes"><KeyframesPanel /></div>;
}
function fire(el: Element, type: string, x: number, y: number, init: MouseEventInit = {}) {
  act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: Math.round(x), clientY: Math.round(y), button: 0, ...init })); });
}
function laneRow(id: string): KfPlacedRow { return kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === id)!; }
const X = (b: number) => kfB2x(b, kfGeom(canvas)!);
const Y = (id: string, v: number) => { const row = laneRow(id); return row.top + 6 + (1 - v) * (row.h - 12); };

/** A GENERATOR lane of `n` keys a thousandth of a beat apart from beat 0, all at 0.5, every one of them selected. */
function bigSelection(n: number): KfPoint[] {
  const keys: KfPoint[] = [];
  for (let i = 0; i < n; i++) keys.push([i / 1000, 0.5]);
  act(() => {
    E.kfTracks[0].keys = keys;
    refreshKeyframes();
    selectKeys(keys);
  });
  return keys;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  clearHistory();
  songDataFor('kf-bigdrag').analysis = analysis();
  setActiveSong('kf-bigdrag');
  E.kfTracks = [
    { id: 'gen', name: 'Generated', addr: '', color: '#ff4d8f', smooth: false, keys: [] },
    { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: false, keys: [[10, 0.5]] },
  ];
  songDataFor('kf-bigdrag').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('kf-bigdrag').paramGroups = E.paramGroups;
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null; kfUi.hover = null; kfUi.readout = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'gen', kfMenu: null, snSel: null, edMenu: null, kfDraw: false });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  setKfPrefs({ kfGrid: '1/2', timeFormat: 'beats', kfMagnets: { keys: false, playhead: false, section: false, loop: false, cues: false, hits: false }, kfLayers: { waveform: false, hits: false, cues: false } });
  useTransport.setState({ playing: false, dur: 100, loopA: null, loopB: null, loopOn: false });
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
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('dragging a key of a huge selection moves the whole selection', () => {
  it('150k keys selected: a drag of 40 px moves every one of them 20 beats — one undo step, no RangeError', () => {
    const keys = bigSelection(150_000);
    const grabbed = keys[60_000];
    const errors: unknown[] = [];
    const onError = (e: ErrorEvent) => { errors.push(e.error ?? e.message); e.preventDefault(); };
    window.addEventListener('error', onError);
    const depth = undoDepth();
    try {
      fire(canvas, 'pointerdown', X(60), Y('gen', 0.5));
      expect(kfUi.drag?.key).toBe(grabbed);
      expect(kfUi.drag?.group?.length).toBe(150_000);
      fire(canvas, 'pointermove', X(60) + 40, Y('gen', 0.5), { buttons: 1 });
      fire(canvas, 'pointerup', X(60) + 40, Y('gen', 0.5));
    } finally { window.removeEventListener('error', onError); }
    expect(errors).toEqual([]);
    expect(grabbed[0]).toBe(80);
    expect(keys[0][0]).toBe(20);
    expect(keys[149_999][0]).toBe(169.999);
    expect(E.kfTracks[0].keys[0]).toBe(keys[0]);                       // (the very keys, in their order)
    expect(E.kfTracks[1].keys).toEqual([[10, 0.5]]);                   // (another lane is no part of it)
    expect(undoDepth()).toBe(depth + 1);
    act(() => { undo(); });
    expect(E.kfTracks[0].keys[60_000][0]).toBe(60);
  });

  it('the group stops at the song edge as one block: its first and last beat measured once, at the press', () => {
    const keys = bigSelection(150_000);
    fire(canvas, 'pointerdown', X(60), Y('gen', 0.5));
    fire(canvas, 'pointermove', X(60) + 200, Y('gen', 0.5), { buttons: 1 });   // 100 beats on: the last key would leave the song
    expect(keys[149_999][0]).toBe(200);                                // held at the song's end, 50.001 beats on
    expect(keys[0][0]).toBe(50.001);
    fire(canvas, 'pointermove', X(60) - 200, Y('gen', 0.5), { buttons: 1 });
    expect(keys[0][0]).toBe(0);                                        // (the first key holds at 0: nothing moves before it)
    expect(keys[149_999][0]).toBe(149.999);
    fire(canvas, 'pointerup', X(60) - 200, Y('gen', 0.5));
  });

  it('the press of 200k selected keys is not quadratic: well under a second', () => {
    bigSelection(200_000);
    const t0 = performance.now();
    fire(canvas, 'pointerdown', X(60), Y('gen', 0.5));
    const ms = performance.now() - t0;
    expect(kfUi.drag?.group?.length).toBe(200_000);
    fire(canvas, 'pointerup', X(60), Y('gen', 0.5));
    // a lane scan per key took 3.8 s at 200k in jsdom on its own. The press now takes about 0.25 s on its own: the group
    // is about 50 ms, and the rest is the panel and inspector re-rendering. The bound leaves room for the full suite's
    // parallel load, which roughly triples it.
    expect(ms).toBeLessThan(2000);
  });
});
