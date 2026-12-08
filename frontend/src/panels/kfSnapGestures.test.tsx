/**
 * 0.24.0 — KEYFRAMES gestures on the snapper: GRID ▾ sets the division SNAP lands keys on (and the lines drawn), and
 * SNAP TO ▾ ticks targets a pointer gesture may land on besides the line — the nearer of the grid line and a target
 * within 8 px wins, the grid line on a tie. A drag is never pulled onto a key of its own lane (a silent cut) nor onto
 * its LINKed lanes; a double-click never onto its own lane; a CURVE LAB drop and SNAP off take no target at all.
 * 0.23.1's cut rules hold unchanged with KEYS and PLAYHEAD ticked.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { aimKfDrop } from '@/panels/kfCurveDrop';
import { useKeyboard } from '@/shell/useKeyboard';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack, type ParameterGroup } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { drawKf, kfB2x, kfGeom, kfUi, type KfPlacedRow } from '@/engine/drawKf';
import { refreshKeyframes } from '@/engine/keyframes';
import { clearHistory, undo, undoDepth } from '@/engine/notes';
import { isScrubbing, now, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';
import { beatToSeconds, secondsToBeat } from '@/engine/tempoMap';

// 400 × 416, a 60-beat song (120 BPM, 30 s): a beat is 6⅔ px at FIT. The BPM strip is hidden: the rows start at y 16.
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
const lane = (id: string) => E.kfTracks.find((t) => t.id === id)!;
function laneRow(id: string): KfPlacedRow { return kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === id)!; }
const X = (b: number) => kfB2x(b, kfGeom(canvas)!);
const Y = (id: string, v: number) => { const row = laneRow(id); return row.top + 6 + (1 - v) * (row.h - 12); };
const copy = (keys: readonly KfPoint[]) => keys.map((k) => [...k] as KfPoint);
const t = (id: string, keys: KfPoint[], name = id.toUpperCase()): KfTrack => ({ id, name, addr: '', color: '#ff4d8f', smooth: false, keys });
function setLanes(tracks: KfTrack[], vec2 = false) {
  const groups: ParameterGroup[] = vec2 ? [{
    id: 'pos', label: 'Pos', kind: 'vec2', linkKeyEdits: true,
    components: (['x', 'y'] as const).map((id) => ({ id: 'c' + id, label: id.toUpperCase(), scalarTrackId: id, units: '', authoredRange: [0, 1] as [number, number], constantValue: 0 })),
  }] : [];
  act(() => {
    E.kfTracks = tracks; songDataFor('kf-snapg').kfTracks = tracks;
    E.paramGroups = groups; songDataFor('kf-snapg').paramGroups = groups;
    useApp.getState().setKfSel(tracks[0].id);
    refreshKeyframes();
  });
}
function dragKey(id: string, key: KfPoint, ...through: number[]) {
  const y = Y(id, key[1]);
  fire(canvas, 'pointerdown', X(key[0]), y);
  for (const b of through) fire(canvas, 'pointermove', X(b), y);
}
/** Where the pointer must be for the grabbed key's raw beat to read `raw` (the drag moves the key by the pointer's move). */
const pointerFor = (key0: number, raw: number) => Math.round(X(key0)) + (raw - key0) * (kfGeom(canvas)!.w * E.kfZoom) / 60;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  clearHistory();
  songDataFor('kf-snapg').analysis = analysis();
  setActiveSong('kf-snapg');
  E.kfTracks = []; E.paramGroups = [];
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: null, kfSelAuto: false, kfMenu: null, snSel: null, edMenu: null, kfDraw: false, settingsOpen: false });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false, grid: true } }, rev: s.rev + 1 }));
  setKfPrefs({ kfGrid: '1/2', kfMagnets: ALL_OFF, kfLayers: { waveform: false, hits: false, cues: false } });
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

describe('0.23.1\'s cut drags, with SNAP TO › KEYS and PLAYHEAD ticked: the same results', () => {
  const CUT: KfPoint[] = [[0, 0.2], [8, 0.9], [8, 0.1, 'linear'], [12, 0.5]];
  beforeEach(() => { act(() => { setKfPrefs({ kfMagnets: { keys: true, playhead: true } }); }); });

  it('a cut drawn 0.001 apart: its leaving key dragged across and back lands on 8 (the grid), still the leaving key', () => {
    setLanes([t('x', [[0, 0.2], [8, 0.9], [8.001, 0.1, 'linear'], [12, 0.5]])]);
    const leaving = lane('x').keys[2];
    dragKey('x', leaving, 6, 8.001);
    fire(canvas, 'pointerup', X(8.001), Y('x', 0.1));
    expect(lane('x').keys.filter((k) => k[0] === 8).map((k) => k[1])).toEqual([0.9, 0.1]);
    expect(lane('x').keys[2]).toBe(leaving);
  });

  it('the leaving key of a cut dragged past its partner, Ctrl+Z: the cut as it was, the very keys', () => {
    setLanes([t('x', copy(CUT))]);
    const refs = [...lane('x').keys];
    const depth = undoDepth();
    dragKey('x', refs[2], 6);
    expect(lane('x').keys.map((k) => k[0])).toEqual([0, 6, 8, 12]);
    press('z', { ctrlKey: true });
    expect(lane('x').keys).toEqual(CUT);
    lane('x').keys.forEach((k, i) => expect(k).toBe(refs[i]));
    expect(undoDepth()).toBe(depth);
    fire(canvas, 'pointerup', X(6), Y('x', 0.1));
    expect(lane('x').keys).toEqual(CUT);
  });

  it('a key dragged onto a lone key of its own lane arrives or leaves by the side it came from', () => {
    setLanes([t('x', [[0, 0.2], [6, 0.5], [8, 0.9], [12, 0.3]])]);
    dragKey('x', lane('x').keys[1], 10, 8);
    fire(canvas, 'pointerup', X(8), Y('x', 0.5));
    expect(lane('x').keys.map((k) => [k[0], k[1]])).toEqual([[0, 0.2], [8, 0.9], [8, 0.5], [12, 0.3]]);
    setLanes([t('x', [[0, 0.2], [8, 0.9], [10, 0.5], [12, 0.3]])]);
    dragKey('x', lane('x').keys[2], 6, 8);
    fire(canvas, 'pointerup', X(8), Y('x', 0.5));
    expect(lane('x').keys.map((k) => [k[0], k[1]])).toEqual([[0, 0.2], [8, 0.5], [8, 0.9], [12, 0.3]]);
  });

  it('the arriving key dragged past the leaving one, Ctrl+Z: the same', () => {
    setLanes([t('x', copy(CUT))]);
    const refs = [...lane('x').keys];
    dragKey('x', refs[1], 10);
    expect(lane('x').keys.map((k) => k[1])).toEqual([0.2, 0.1, 0.9, 0.5]);
    press('z', { ctrlKey: true });
    lane('x').keys.forEach((k, i) => expect(k).toBe(refs[i]));
  });

  it('a key dragged across its partner and back, then released: the cut in its order, no undo step', () => {
    setLanes([t('x', copy(CUT))]);
    const refs = [...lane('x').keys];
    const depth = undoDepth();
    dragKey('x', refs[2], 6, 8);
    fire(canvas, 'pointerup', X(8), Y('x', 0.1));
    expect(lane('x').keys).toEqual(CUT);
    lane('x').keys.forEach((k, i) => expect(k).toBe(refs[i]));
    expect(undoDepth()).toBe(depth);
  });

  it('a key dropped on the far side of its partner is an edit, and undo gives the cut back', () => {
    setLanes([t('x', copy(CUT))]);
    const depth = undoDepth();
    dragKey('x', lane('x').keys[2], 6);
    fire(canvas, 'pointerup', X(6), Y('x', 0.1));
    expect(undoDepth()).toBe(depth + 1);
    act(() => { undo(); });
    expect(lane('x').keys).toEqual(CUT);
  });

  it('a 0.001 cut, GRID 1/16 and every target ticked: its key dragged 5 px and back — unchanged, no undo step', () => {
    act(() => { setKfPrefs({ kfGrid: '1/16', kfMagnets: { keys: true, playhead: true, section: true, loop: true, cues: true, hits: true } }); });
    const LANE: KfPoint[] = [[0, 0.2], [8, 0.9], [8.001, 0.1, 'linear'], [12, 0.5]];
    setLanes([t('x', copy(LANE)), t('y', [[0, 0.3], [8.5, 0.6], [12, 0.4]])]);
    const refs = [...lane('x').keys];
    const depth = undoDepth();
    const x0 = Math.round(X(8)), y = Y('x', 0.9);
    fire(canvas, 'pointerdown', x0, y);
    fire(canvas, 'pointermove', x0 + 5, y);
    expect(refs[1][0]).not.toBe(8);                                    // under way: it moved
    fire(canvas, 'pointermove', x0, y);
    fire(canvas, 'pointerup', x0, y);
    expect(lane('x').keys).toEqual(LANE);
    lane('x').keys.forEach((k, i) => expect(k).toBe(refs[i]));
    expect(undoDepth()).toBe(depth);
  });
});

describe('SNAP TO › KEYS on a drag: the nearer of the grid line and another lane\'s key within 8 px', () => {
  beforeEach(() => {
    // ×4 from beat 5: a beat is 26⅔ px, the pointer's pixel rounding under 0.02 beat
    E.kfZoom = 4; E.kfOff = 5;
    act(() => { setKfPrefs({ kfMagnets: { keys: true } }); });
    setLanes([t('x', [[0, 0.2], [10, 0.5], [20, 0.3]]), t('y', [[0, 0.4], [13.3, 0.7], [20, 0.3]])]);
  });

  it('the key is nearer than the line: the dragged key lands on it, and the hint names it while the drag is under way', () => {
    const k = lane('x').keys[1];
    const y = Y('x', 0.5);
    fire(canvas, 'pointerdown', X(10), y);
    fire(canvas, 'pointermove', pointerFor(10, 13.22), y);             // grid 13 is 0.22 away, Y's key 0.08
    expect(k[0]).toBe(13.3);
    expect(kfUi.snapHint).toEqual({ beat: 13.3, label: 'key · Y' });
    fire(canvas, 'pointerup', pointerFor(10, 13.22), y);
    expect(k[0]).toBe(13.3);
    expect(kfUi.snapHint).toBeNull();
  });

  it('the line is nearer: the grid line wins, no hint', () => {
    const k = lane('x').keys[1];
    const y = Y('x', 0.5);
    fire(canvas, 'pointerdown', X(10), y);
    fire(canvas, 'pointermove', pointerFor(10, 13.45), y);             // grid 13.5 is 0.05 away, Y's key 0.15
    expect(k[0]).toBe(13.5);
    expect(kfUi.snapHint).toBeNull();
    fire(canvas, 'pointerup', pointerFor(10, 13.45), y);
  });

  it('with KEYS off the key is no target: the grid line', () => {
    act(() => { setKfPrefs({ kfMagnets: { keys: false } }); });
    const k = lane('x').keys[1];
    const y = Y('x', 0.5);
    fire(canvas, 'pointerdown', X(10), y);
    fire(canvas, 'pointermove', pointerFor(10, 13.22), y);
    expect(k[0]).toBe(13);
    fire(canvas, 'pointerup', pointerFor(10, 13.22), y);
  });

  it('a LINKed component\'s key is never a target (the drag carries it): the grid line', () => {
    setLanes([t('x', [[0, 0.2], [10, 0.5], [20, 0.3]]), t('y', [[0, 0.4], [10, 0.6], [13.3, 0.7], [20, 0.3]])], true);
    const k = lane('x').keys[1];
    const y = Y('x', 0.5);
    fire(canvas, 'pointerdown', X(10), y);
    fire(canvas, 'pointermove', pointerFor(10, 13.22), y);
    expect(k[0]).toBe(13);
    fire(canvas, 'pointerup', pointerFor(10, 13.22), y);
  });

  it('SNAP off (G) pulls to nothing: free placement on the 1/1000-beat grid', () => {
    fire(canvas, 'pointerdown', 395, 5, { button: 2 }); fire(canvas, 'pointerup', 395, 5, { button: 2 });   // KEYFRAMES in front
    press('g');
    expect(useApp.getState().kfSnap).toBe(false);
    const k = lane('x').keys[1];
    const y = Y('x', 0.5);
    fire(canvas, 'pointerdown', X(10), y);
    const px = pointerFor(10, 13.22);
    fire(canvas, 'pointermove', px, y);
    expect(k[0]).toBeCloseTo(10 + (Math.round(px) - Math.round(X(10))) / (400 * 4 / 60), 3);
    expect(k[0]).not.toBe(13.3);
    expect(kfUi.snapHint).toBeNull();
    fire(canvas, 'pointerup', px, y);
  });
});

describe('a double-click beside a cut, KEYS ticked: a key on the grid, as 0.23.1 added it', () => {
  it('the lane\'s own cut, nearer than the grid line, is no target: the key lands on the grid line', () => {
    E.kfZoom = 4; E.kfOff = 0;                                         // 26⅔ px a beat
    act(() => { setKfPrefs({ kfMagnets: { keys: true } }); });
    setLanes([t('dim', [[4.1, 0.2, 'linear'], [4.101, 0.9, 'linear'], [12, 0.5]]), t('hue', [[0, 0.5]])]);
    const depth = undoDepth();
    fire(canvas, 'dblclick', X(4.15), Y('dim', 0.5));                  // the cut 1⅓ px away, grid line 4 four px
    expect(lane('dim').keys.map((k) => k[0])).toEqual([4, 4.1, 4.101, 12]);
    fire(canvas, 'dblclick', X(4.62), Y('dim', 0.5));                  // the cut 7 px away, grid 4.5 three
    expect(lane('dim').keys.map((k) => k[0])).toEqual([4, 4.1, 4.101, 4.5, 12]);
    expect(lane('dim').keys[1][1]).toBe(0.2);
    expect(undoDepth()).toBe(depth + 2);
  });

  it('another lane\'s key nearer than the grid line takes it — a key lands on it', () => {
    E.kfZoom = 4; E.kfOff = 0;
    act(() => { setKfPrefs({ kfMagnets: { keys: true } }); });
    setLanes([t('dim', [[0, 0.2], [12, 0.5]]), t('hue', [[0, 0.5], [6.3, 0.2], [14, 0.5]])]);
    fire(canvas, 'dblclick', X(6.22), Y('dim', 0.4));
    expect(lane('dim').keys.map((k) => k[0])).toEqual([0, 6.3, 12]);
  });
});

describe('SNAP TO › PLAYHEAD and a double-click add', () => {
  /** A mouse moving over the canvas with no button held (a hover). */
  function hover(x: number, y: number) {
    const ev = new MouseEvent('pointermove', { bubbles: true, cancelable: true, clientX: Math.round(x), clientY: Math.round(y), buttons: 0 });
    Object.defineProperty(ev, 'pointerType', { value: 'mouse' });
    act(() => { canvas.dispatchEvent(ev); });
  }
  const playheadBeat = () => secondsToBeat(E.A!, now());

  it('the two presses of a double-click scrub the playhead under the pointer — the key still lands on the GRID line the ghost named', () => {
    setLanes([t('x', [[0, 0.5], [30, 0.5]])]);
    act(() => { setKfPrefs({ kfMagnets: { playhead: true } }); });
    const px = X(10.3), py = Y('x', 0.8);
    hover(px, py);
    expect(kfUi.hover?.ghost?.beat).toBe(10.5);
    expect(kfUi.readout?.text).toMatch(/^double-click: key at 10\.5 /);
    // the presses as a browser sends them before its dblclick: each one scrubs (0.23.1), so the playhead ends under the pointer
    for (let i = 0; i < 2; i++) {
      fire(canvas, 'pointerdown', px, py); fire(canvas, 'pointerup', px, py);
      if (isScrubbing()) act(() => { scrubEnd(); });
    }
    expect(Math.abs(playheadBeat() - 10.3)).toBeLessThan(0.1);
    const depth = undoDepth();
    fire(canvas, 'dblclick', px, py, { detail: 2 });
    expect(lane('x').keys.map((k) => k[0])).toEqual([0, 10.5, 30]);
    expect(undoDepth()).toBe(depth + 1);
  });

  it('a playhead parked right by the pointer is no target for the ghost either — while a dragged key still lands on it', () => {
    setLanes([t('x', [[0, 0.5], [20, 0.4], [30, 0.5]])]);
    act(() => { setKfPrefs({ kfMagnets: { playhead: true } }); });
    act(() => { seekTo(beatToSeconds(E.A!, 10.35)); });              // paused at 10.35: the grid line 10.5 is farther from 10.3
    hover(X(10.3), Y('x', 0.8));
    expect(kfUi.hover?.ghost?.beat).toBe(10.5);
    // a drag of another key to 10.3: the playhead, nearer than the line, takes it (the target works where no press moved it)
    const k = lane('x').keys[1];
    fire(canvas, 'pointerdown', X(20), Y('x', 0.4));
    fire(canvas, 'pointermove', pointerFor(20, 10.3), Y('x', 0.4));
    expect(k[0]).toBe(10.35);
    expect(kfUi.snapHint).toEqual({ beat: 10.35, label: 'PLAYHEAD' });
    fire(canvas, 'pointerup', pointerFor(20, 10.3), Y('x', 0.4));
    expect(k[0]).toBe(10.35);
  });
});

describe('GRID ▾ draws its lines by SIGNAL NOTES\' density rule', () => {
  /** Every vertical line drawn from the lanes' top down, by x. */
  function verticalLines(width: number, zoom: number): number[] {
    const xs: number[] = [];
    let pts: [number, number][] = [];
    const props: Record<string, unknown> = {
      beginPath: () => { pts = []; }, moveTo: (x: number, y: number) => { pts.push([x, y]); }, lineTo: (x: number, y: number) => { pts.push([x, y]); },
      measureText: () => ({ width: 0 }),
      stroke: () => { if (pts.length === 2 && pts[0][0] === pts[1][0] && pts[0][1] === 16) xs.push(pts[0][0]); },
    };
    const ctx = new Proxy(props, { get: (target, key) => target[String(key)] ?? (() => {}) });
    const fake = { width, height: 200, style: {}, getContext: () => ctx, getBoundingClientRect: () => ({ width, height: 200 }) } as unknown as HTMLCanvasElement;
    E.kfZoom = zoom; E.kfOff = 0;
    drawKf(fake, null);
    return xs;
  }
  const has = (xs: number[], beat: number, ppb: number) => xs.some((x) => Math.abs(x - beat * ppb) < 1e-6);

  it('BAR draws the downbeats and every beat line between them (no half beats)', () => {
    act(() => { setKfPrefs({ kfGrid: '4' }); });
    const xs = verticalLines(400, 2);                                  // 13⅓ px a beat
    const ppb = 400 * 2 / 60;
    expect(has(xs, 4, ppb)).toBe(true);
    expect(has(xs, 5, ppb)).toBe(true);
    expect(has(xs, 6, ppb)).toBe(true);
    expect(has(xs, 5.5, ppb)).toBe(false);
  });

  it('¼ at a low zoom draws no quarter lines (under 5 px apart) — zoomed in, it does', () => {
    act(() => { setKfPrefs({ kfGrid: '1/4' }); });
    let ppb = 400 * 2 / 60;                                            // a quarter is 3⅓ px
    let xs = verticalLines(400, 2);
    expect(has(xs, 5, ppb)).toBe(true);
    expect(has(xs, 5.25, ppb)).toBe(false);
    expect(has(xs, 5.5, ppb)).toBe(false);
    ppb = 400 * 4 / 60;                                                // a quarter is 6⅔ px
    xs = verticalLines(400, 4);
    expect(has(xs, 5.25, ppb)).toBe(true);
    expect(has(xs, 5.5, ppb)).toBe(true);
  });

  it('with SNAP off only beats and bars are drawn, whatever the GRID', () => {
    act(() => { setKfPrefs({ kfGrid: '1/2' }); });
    act(() => { useApp.setState({ kfSnap: false }); });
    const ppb = 400 * 4 / 60;
    const xs = verticalLines(400, 4);
    expect(has(xs, 5, ppb)).toBe(true);
    expect(has(xs, 5.5, ppb)).toBe(false);
  });
});

describe('DRAW on the GRID', () => {
  it('⅓ BEAT lays the stroke\'s keys on the triplet lines', () => {
    act(() => { setKfPrefs({ kfGrid: '1/3' }); });
    setLanes([t('dim', [[6, 0.2], [50, 0.8]]), t('hue', [[6, 0.5]])]);
    act(() => { useApp.getState().setKfDraw(true); });
    fire(canvas, 'pointerdown', X(30.1), Y('hue', 0.2));
    for (let b = 30.1; b <= 40; b += 0.23) fire(canvas, 'pointermove', X(b), Y('hue', 0.2 + ((b - 30) / 10) * 0.7));
    fire(canvas, 'pointerup', X(40), Y('hue', 0.9));
    const drawn = lane('hue').keys.filter((k) => k[0] >= 29);
    expect(drawn.length).toBeGreaterThanOrEqual(3);
    for (const k of drawn) expect(Math.abs(k[0] * 3 - Math.round(k[0] * 3))).toBeLessThan(0.0031);
    expect(drawn.some((k) => Math.abs(k[0] * 3 - Math.round(k[0] * 3)) > 1e-6)).toBe(true);   // (a third, not only whole beats)
  });
});

describe('a CURVE LAB drop takes the grid alone', () => {
  it('its stamp starts on the GRID line (¼ here) — never on a SNAP TO target, however near', () => {
    act(() => { setKfPrefs({ kfGrid: '1/4', kfMagnets: { keys: true, playhead: true } }); });
    setLanes([t('dim', [[6, 0.2], [24, 0.6]]), t('hue', [[40.3, 0.5]])]);
    const aim = aimKfDrop(canvas, { kind: 'recipe', name: 'Punch' }, X(40.2), Y('dim', 0.9), { shift: true, alt: false });
    expect(aim?.plan?.label).toMatch(/^STAMP 4 BEATS @ 40\.25 ·/);
    const alt = aimKfDrop(canvas, { kind: 'recipe', name: 'Punch' }, X(40.2), Y('dim', 0.9), { shift: true, alt: true });
    expect(alt?.plan?.label).toMatch(/^STAMP 4 BEATS @ 40\.2 ·/);
  });
});
