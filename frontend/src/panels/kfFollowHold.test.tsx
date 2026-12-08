/**
 * 0.24.0 — view FOLLOW never turns the KEYFRAMES page under a hand at work. A DRAW stroke maps the pointer through the
 * live view and replaces every key between its ends: a page flip mid-stroke would lay keys a page away from the pointer
 * and wipe what lies between. A marquee would select the wrong keys. The panel registers its own holds (a key press, a
 * lane being resized, a middle-drag, a CURVE LAB shape being dragged over it) beside the gestures kfUi knows; once the
 * hand lets go, FOLLOW pages again.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfB2x, kfGeom, kfUi, type KfPlacedRow } from '@/engine/drawKf';
import { refreshKeyframes } from '@/engine/keyframes';
import { clearHistory } from '@/engine/notes';
import { kfFollow } from '@/engine/kfView';
import { beginCurveDrag, cancelCurveDrag, isCurveDragging } from '@/shell/curveDrag';
import { isScrubbing, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';

// 400 × 216, a 60-beat song (120 BPM: beat = seconds × 2); zoomed ×8 a page is 7.5 beats, 53⅓ px a beat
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
function fire(el: EventTarget, type: string, x: number, y: number, init: MouseEventInit = {}) {
  act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: Math.round(x), clientY: Math.round(y), button: 0, ...init })); });
}
const lane = (id: string) => E.kfTracks.find((t) => t.id === id)!;
function laneRow(id: string): KfPlacedRow { return kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === id)!; }
const X = (b: number) => kfB2x(b, kfGeom(canvas)!);
const Y = (id: string, v: number) => { const row = laneRow(id); return row.top + 6 + (1 - v) * (row.h - 12); };
/** A frame of the loop with the playhead at `sec`: whether FOLLOW turned the page. */
function frame(sec: number): boolean { let paged = false; act(() => { paged = kfFollow(sec, true); }); return paged; }

const OUTSIDE: KfPoint[] = [[0, 0.5], [20, 0.8], [40, 0.2]];
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  clearHistory();
  songDataFor('kf-hold').analysis = analysis();
  setActiveSong('kf-hold');
  const tracks: KfTrack[] = [
    { id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [[1, 0.2], [3, 0.8], [5, 0.4], [7.2, 0.6], [9, 0.3]] },
    { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: false, keys: OUTSIDE.map((k) => [...k] as KfPoint) },
  ];
  E.kfTracks = tracks; songDataFor('kf-hold').kfTracks = tracks;
  E.paramGroups = [];
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 8; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfMenu: null, snSel: null, edMenu: null, kfDraw: false });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  setKfPrefs({ kfFollow: true, kfGrid: '1/2', kfLayers: { waveform: false, hits: false, cues: false } });
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  kfFollow(0, false);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<div data-panel-key="keyframes"><KeyframesPanel /></div>); });
  act(() => { refreshKeyframes(); });
  canvas = host.querySelector('canvas')!;
  // playing, the playhead on beat 1 — in view
  act(() => { useTransport.setState({ playing: true }); });
  expect(frame(0.5)).toBe(false);
});
afterEach(() => {
  if (isScrubbing()) scrubEnd();
  if (isCurveDragging()) cancelCurveDrag();
  act(() => { useTransport.setState({ playing: false }); });
  pause();
  kfFollow(0, false);
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  setKfPrefs({ kfFollow: false });
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('view FOLLOW holds while a hand is at work', () => {
  it('a DRAW stroke held across the page edge lands under the pointer; the keys outside it stay', () => {
    act(() => { useApp.getState().setKfDraw(true); });
    fire(canvas, 'pointerdown', X(2), Y('hue', 0.3));
    for (let b = 2; b <= 4; b += 0.25) fire(canvas, 'pointermove', X(b), Y('hue', 0.3));
    expect(frame(4)).toBe(false);                                      // the playhead (beat 8) left the page: held
    expect(E.kfOff).toBe(0);
    for (let b = 4.25; b <= 7.25; b += 0.25) fire(canvas, 'pointermove', X(b), Y('hue', 0.6));
    expect(frame(4.2)).toBe(false);
    fire(canvas, 'pointerup', X(7.25), Y('hue', 0.6));
    const keys = lane('hue').keys;
    const drawn = keys.filter((k) => k[0] > 0 && k[0] < 20);
    expect(drawn.length).toBeGreaterThanOrEqual(2);
    expect(Math.min(...drawn.map((k) => k[0]))).toBeGreaterThanOrEqual(2);
    expect(Math.max(...drawn.map((k) => k[0]))).toBeLessThanOrEqual(7.5);
    expect(keys[0]).toEqual([0, 0.5]);                                 // nothing outside the stroke was replaced
    expect(keys.slice(-2)).toEqual([[20, 0.8], [40, 0.2]]);
    expect(frame(4.3)).toBe(true);                                     // let go: FOLLOW pages again
    expect(E.kfOff).toBeCloseTo(8.6 - 0.75, 9);
  });

  it('a marquee held across the edge selects what is under its rectangle', () => {
    fire(canvas, 'pointerdown', X(0.5), 17, { shiftKey: true });
    fire(canvas, 'pointermove', X(4), 110, { shiftKey: true });
    expect(frame(4)).toBe(false);
    expect(E.kfOff).toBe(0);
    fire(canvas, 'pointermove', X(6), 110, { shiftKey: true });
    fire(canvas, 'pointerup', X(6), 110, { shiftKey: true });
    expect([...kfUi.multi].map((k) => k[0]).sort((a, b) => a - b)).toEqual([1, 3, 5]);
    expect(frame(4.1)).toBe(true);
  });

  it('a lane being resized by its grip in the list holds too', () => {
    const grip = host!.querySelector<HTMLElement>('[data-kf-lane="dim"] .kf-lrsz')!;
    fire(grip, 'pointerdown', 50, 110);
    fire(grip, 'pointermove', 50, 130);
    expect(frame(4)).toBe(false);
    fire(grip, 'pointerup', 50, 130);
    expect(frame(4.1)).toBe(true);
  });

  it('a CURVE LAB shape dragged over the panel holds, and FOLLOW pages again once it is dropped', () => {
    const src = document.createElement('div'); document.body.appendChild(src);
    src.addEventListener('pointerdown', (e) => beginCurveDrag({ kind: 'recipe', name: 'Punch' }, e as PointerEvent));
    fire(src, 'pointerdown', 700, 400);
    fire(src, 'pointermove', 600, 300);
    expect(isCurveDragging()).toBe(true);
    expect(frame(4)).toBe(false);
    expect(E.kfOff).toBe(0);
    fire(src, 'pointerup', 600, 300);
    expect(isCurveDragging()).toBe(false);
    expect(frame(4.1)).toBe(true);
    src.remove();
  });
});
