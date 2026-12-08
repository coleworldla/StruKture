/**
 * 0.23.1 R2.4 — a double-click on empty space adds a key where it lands, and with SNAP on that is the snapped
 * beat — which may already hold a key the pointer was not near (kfHit only reports a key within 12 px). 0.23.0
 * pushed a second key there (an accidental cut) or a third onto a cut. Now it does what the right-click dialog's
 * "Add a key here" does: one key already on that beat takes the new value; a cut there is left alone, and the
 * log says so.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfB2x, kfGeom, kfHit, kfUi, type KfPlacedRow } from '@/engine/drawKf';
import { refreshKeyframes } from '@/engine/keyframes';
import { undoDepth } from '@/engine/notes';
import { logEntries } from '@/log/log';
import { isScrubbing, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';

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
function fire(el: Element, type: string, x: number, y: number, init: MouseEventInit = {}) {
  act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: Math.round(x), clientY: Math.round(y), button: 0, ...init })); });
}
const dim = () => E.kfTracks[0];
function laneRow(id: string): KfPlacedRow { return kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === id)!; }
const X = (b: number) => kfB2x(b, kfGeom(canvas)!);
const Y = (id: string, v: number) => { const row = laneRow(id); return row.top + 6 + (1 - v) * (row.h - 12); };
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const logSince = (mark: number) => logEntries().filter((e) => e.id > mark);
function setDim(keys: KfPoint[]) {
  act(() => { dim().keys = keys; refreshKeyframes(); });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  songDataFor('kf-dbl').analysis = analysis();
  setActiveSong('kf-dbl');
  E.kfTracks = [
    { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [] },
    { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: true, keys: [[6, 0.5]] },
  ];
  songDataFor('kf-dbl').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('kf-dbl').paramGroups = E.paramGroups;
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfMenu: null, snSel: null, edMenu: null, kfDraw: false });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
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

describe('R2.4: a double-click whose beat snaps onto keys already there', () => {
  it('onto a cut: nothing is added (never a third key on one beat), no undo step, the log says why', () => {
    setDim([[4, 0, 'linear'], [4, 1, 'linear'], [8, 0.5]]);
    const at = { x: X(4.1), y: Y('dim', 0.5) };
    expect(kfHit(at.x, at.y, canvas)?.bi).toBe(-1);                    // no key under the pointer: empty space
    const depth = undoDepth();
    const mark = lastLogId();
    fire(canvas, 'dblclick', at.x, at.y);
    expect(dim().keys).toEqual([[4, 0, 'linear'], [4, 1, 'linear'], [8, 0.5]]);
    expect(undoDepth()).toBe(depth);
    expect(logSince(mark).some((e) => e.msg.includes('cut') && e.msg.includes('beat 4'))).toBe(true);
  });

  it('onto one key: that key takes the value (no accidental cut), one undo step, and it is selected', () => {
    setDim([[4, 0.2, 'linear'], [8, 0.5]]);
    const k = dim().keys[0];
    const at = { x: X(4.1), y: Y('dim', 0.7) };
    expect(kfHit(at.x, at.y, canvas)?.bi).toBe(-1);
    const depth = undoDepth();
    fire(canvas, 'dblclick', at.x, at.y);
    expect(dim().keys).toHaveLength(2);
    expect(dim().keys[0]).toBe(k);
    expect(k[0]).toBe(4);
    expect(Math.abs(k[1] - 0.7)).toBeLessThan(0.02);                  // (the pointer's pixel, rounded)
    expect(k[2]).toBe('linear');
    expect(undoDepth()).toBe(depth + 1);
    expect(kfUi.keySel?.key).toBe(k);
  });

  it('onto one key already at that value: nothing changes, no undo step', () => {
    // (zoomed in ×8 a beat is 53 px: a quarter beat off the key is more than the 12 px a key is hit within)
    act(() => { E.kfZoom = 8; E.kfOff = 0; });
    setDim([[4, 0.5, 'linear'], [8, 0.5]]);
    const at = { x: X(4.24), y: Y('dim', 0.5) };
    expect(kfHit(at.x, at.y, canvas)?.bi).toBe(-1);
    const depth = undoDepth();
    fire(canvas, 'dblclick', at.x, at.y);
    expect(dim().keys).toEqual([[4, 0.5, 'linear'], [8, 0.5]]);
    expect(undoDepth()).toBe(depth);
  });

  it('onto an empty beat: a key is added there, as before', () => {
    setDim([[4, 0.2, 'linear'], [8, 0.5]]);
    const depth = undoDepth();
    fire(canvas, 'dblclick', X(6.1), Y('dim', 0.5));
    expect(dim().keys.map((k) => k[0])).toEqual([4, 6, 8]);
    expect(undoDepth()).toBe(depth + 1);
  });

  it('with SNAP off the pointer\'s own beat decides: a key a little off the cut is added beside it', () => {
    act(() => { useApp.getState().setKfSnap(false); });
    setDim([[4, 0, 'linear'], [4, 1, 'linear'], [8, 0.5]]);
    fire(canvas, 'dblclick', X(5), Y('dim', 0.5));
    expect(dim().keys.filter((k) => k[0] === 4)).toHaveLength(2);
    expect(dim().keys).toHaveLength(4);
  });
});
