/**
 * 0.24.0 review G1 — a key dragged onto a 1/16 line steps from the line, whatever the arrows did before. SNAP-on ← →
 * remember nothing between runs: a press moves the selection by the difference of two stored lines, read from where the
 * keys are. A key a thousandth off a line, tapped, undone and then dragged onto the line (or another key dragged onto
 * the beat the tapped key had left) lands on every line after it. (A reviewed fix that kept each tapped key's exact
 * place under its lane, beat and value had the key the drag put there read it, and stepped it a thousandth off every
 * line: 8.126, 8.188, 8.251. Before this fix the first tap from 8.001 went to 8.063 — onto the line, read from the
 * exact line 8.) The panel's own drag, the keyboard's own arrows: the kfSnapGestures setup, zoomed in to 266⅔ px a beat.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { useKeyboard } from '@/shell/useKeyboard';
import { keyBursts } from '@/shell/keyBursts';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfB2x, kfGeom, kfUi, type KfPlacedRow } from '@/engine/drawKf';
import { refreshKeyframes } from '@/engine/keyframes';
import { clearHistory } from '@/engine/notes';
import { isScrubbing, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';

// 400 × 416, a 60-beat song (120 BPM, 30 s). The BPM strip is hidden: the rows start at y 16.
const rect = { left: 0, top: 0, width: 400, height: 416, right: 400, bottom: 416, x: 0, y: 0, toJSON: () => ({}) };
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
function fire(el: Element, type: string, x: number, y: number, init: MouseEventInit = {}) {
  act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: Math.round(x), clientY: Math.round(y), button: 0, ...init })); });
}
function press(key: string, init: KeyboardEventInit = {}) {
  act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })); });
}
/** A tap of `key` a second after the last: a run of its own. */
function tap(key: string, init: KeyboardEventInit = {}) {
  if (keyBursts.nudge) keyBursts.nudge.at -= 1000;
  press(key, init);
}
const lane = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const beats = (id: string) => lane(id).keys.map((k) => k[0]);
function laneRow(id: string): KfPlacedRow { return kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === id)!; }
const X = (b: number) => kfB2x(b, kfGeom(canvas)!);
const Y = (id: string, v: number) => { const row = laneRow(id); return row.top + 6 + (1 - v) * (row.h - 12); };
const t = (id: string, keys: KfPoint[], name = id.toUpperCase()): KfTrack => ({ id, name, addr: '', color: '#ff4d8f', smooth: false, keys });
function setLanes(tracks: KfTrack[]) {
  act(() => {
    E.kfTracks = tracks; songDataFor('kf-gridnd').kfTracks = tracks;
    E.paramGroups = []; songDataFor('kf-gridnd').paramGroups = [];
    useApp.getState().setKfSel(tracks[0].id);
    refreshKeyframes();
  });
}
/** Drag a key by the pointer onto beat `to` (SNAP lands it on the nearest line), and let go. */
function dragKeyTo(id: string, key: KfPoint, to: number) {
  const y = Y(id, key[1]);
  fire(canvas, 'pointerdown', X(key[0]), y);
  fire(canvas, 'pointermove', X((key[0] + to) / 2), y);
  fire(canvas, 'pointermove', X(to), y);
  fire(canvas, 'pointerup', X(to), y);
}
/** Click the `i`th key of `id`: it alone is selected. */
function sel(id: string, i: number) {
  const k = lane(id).keys[i];
  fire(canvas, 'pointerdown', X(k[0]), Y(id, k[1]));
  fire(canvas, 'pointerup', X(k[0]), Y(id, k[1]));
  expect(kfUi.keySel?.key ?? [...kfUi.multi][0]).toBe(k);
}
/** Each tap's beat of the `i`th key of `id`. */
const walk = (id: string, i: number, keys: string[]) => keys.map((key) => { tap(key); return lane(id).keys[i][0]; });
const zoom = (z: number) => { E.kfOff = 7.5; E.kfZoom = z; act(() => { refreshKeyframes(); }); };

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  clearHistory();
  songDataFor('kf-gridnd').analysis = analysis();
  setActiveSong('kf-gridnd');
  E.kfTracks = []; E.paramGroups = [];
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.cues = [];
  E.kfZoom = 40; E.kfOff = 7.5; E.kfScrollY = 0; E.kfSolo = null;         // 266⅔ px a beat: a 1/16 line every 16.7 px
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
  keyBursts.nudge = null; keyBursts.bend = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: null, kfSelAuto: false, kfMenu: null, snSel: null, edMenu: null, kfDraw: false, settingsOpen: false });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false, grid: true } }, rev: s.rev + 1 }));
  setKfPrefs({ kfGrid: '1/16', kfMagnets: ALL_OFF, kfLayers: { waveform: false, hits: false, cues: false } });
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
  setKfPrefs({ kfGrid: '1/2', kfMagnets: ALL_OFF });
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('a key dragged onto a 1/16 line steps along the lines, whatever the arrows did before', () => {
  it('8.001 → (8.064), Ctrl+Z, the key dragged onto 8 1/16 (8.063): → ×3 — 8.125, 8.188, 8.25', () => {
    setLanes([t('x', [[0, 0.2], [8.001, 0.5, 'linear'], [30, 0.1]])]);
    sel('x', 1);
    tap('ArrowRight');
    expect(lane('x').keys[1][0]).toBe(8.064);                           // a thousandth after the stored line 8.063
    press('z', { ctrlKey: true });
    expect(lane('x').keys[1][0]).toBe(8.001);
    dragKeyTo('x', lane('x').keys[1], 8.0625);
    expect(lane('x').keys[1]).toEqual([8.063, 0.5, 'linear']);
    sel('x', 1);
    expect(walk('x', 1, ['ArrowRight', 'ArrowRight', 'ArrowRight'])).toEqual([8.125, 8.188, 8.25]);
  });

  it('8.001 → (8.064), that key dragged away to 12, another key of the lane dragged from 9 onto 8 1/16: → → — 8.125, 8.188', () => {
    setLanes([t('x', [[0, 0.2], [8.001, 1, 'linear'], [9, 1, 'linear'], [30, 0.1]])]);
    sel('x', 1);
    tap('ArrowRight');
    expect(lane('x').keys[1][0]).toBe(8.064);
    zoom(10);
    dragKeyTo('x', lane('x').keys[1], 12);
    expect(beats('x')).toEqual([0, 9, 12, 30]);
    zoom(40);
    dragKeyTo('x', lane('x').keys[1], 8.0625);
    expect(beats('x')).toEqual([0, 8.063, 12, 30]);
    sel('x', 1);
    expect(walk('x', 1, ['ArrowRight', 'ArrowRight'])).toEqual([8.125, 8.188]);
  });
});
