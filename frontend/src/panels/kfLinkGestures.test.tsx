/**
 * 0.23.1 C1 — a group drag and the transform box honour LINK. The arrows, REVERSE, SPREAD and QUANTIZE
 * bring a LINKed parameter's other components along (withLinked); a drag of a multi-selection and a
 * box stretch moved only the selected keys, so marqueeing X@4 and X@8 of a LINKed vec3 and dragging
 * them a beat later parted the vector: X on 5 / 9, Y and Z still on 4 / 8.
 *
 * R2.1 — one LINK rule for every path (parameterGroups.linkedKeys): the key at the same beat (the nearest within
 * 5e-4, the same rank on a stacked beat), its cut partners only where the moving component has no key standing
 * at their beat. R2.2 — a drag never stacks a third key on a beat: it stops where it last could, as the box does.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { edit, KfMenu, setKeyBeatLinked } from '@/shell/KfMenus';
import { useKeyboard } from '@/shell/useKeyboard';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack, type ParameterGroup } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfB2x, kfBoxGeom, kfGeom, kfUi, type KfPlacedRow } from '@/engine/drawKf';
import { refreshKeyframes } from '@/engine/keyframes';
import { undo, undoDepth } from '@/engine/notes';
import { isScrubbing, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';

// a 400 × 416 canvas, a 60-beat song (120 BPM, 30 s): a beat is 6⅔ px. The BPM strip is hidden: the rows start at y 16.
const rect = { left: 0, top: 0, width: 400, height: 416, right: 400, bottom: 416, x: 0, y: 0, toJSON: () => ({}) };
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
  return (<><div data-panel-key="keyframes"><KeyframesPanel /></div><KfMenu /></>);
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
const beats = (id: string) => lane(id).keys.map((k) => k[0]);
const values = (id: string) => lane(id).keys.map((k) => k[1]);

/** A vec3 "Pos" over lanes x, y, z with LINK on, keys on beats 0 / 4 / 8 on each. */
function vec3(extra: Partial<Record<'x' | 'y' | 'z', KfPoint[]>> = {}, link = true) {
  const keys = (id: 'x' | 'y' | 'z', vs: number[]): KfPoint[] => [[0, vs[0]], [4, vs[1]], [8, vs[2]], ...(extra[id] ?? [])].sort((a, b) => a[0] - b[0]) as KfPoint[];
  const tracks: KfTrack[] = [
    { id: 'x', name: 'X', addr: '', color: '#ff0000', smooth: false, keys: keys('x', [0.2, 0.5, 0.8]) },
    { id: 'y', name: 'Y', addr: '', color: '#00ff00', smooth: false, keys: keys('y', [0.3, 0.6, 0.1]) },
    { id: 'z', name: 'Z', addr: '', color: '#0000ff', smooth: false, keys: keys('z', [0.4, 0.7, 0.9]) },
  ];
  const groups: ParameterGroup[] = [{
    id: 'pos', label: 'Pos', kind: 'vec3', linkKeyEdits: link,
    components: (['x', 'y', 'z'] as const).map((id) => ({ id: 'c' + id, label: id.toUpperCase(), scalarTrackId: id, units: '', authoredRange: [0, 1] as [number, number], constantValue: 0 })),
  }];
  act(() => {
    E.kfTracks = tracks; songDataFor('kf-link').kfTracks = tracks;
    E.paramGroups = groups; songDataFor('kf-link').paramGroups = groups;
    useApp.getState().setKfSel('x');
    refreshKeyframes();
  });
}
/** Marquee X@4 and X@8 (shift-drag around them on X's row). */
function selectX48() {
  const row = laneRow('x');
  fire(canvas, 'pointerdown', X(4) - 6, row.top + 2, { shiftKey: true });
  fire(canvas, 'pointermove', X(8) + 6, row.top + row.h - 2, { shiftKey: true });
  fire(canvas, 'pointerup', X(8) + 6, row.top + row.h - 2, { shiftKey: true });
  expect([...kfUi.multi].map((k) => k[0]).sort((a, b) => a - b)).toEqual([4, 8]);
  expect([...kfUi.multi].every((k) => lane('x').keys.includes(k))).toBe(true);
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  songDataFor('kf-link').analysis = analysis();
  setActiveSong('kf-link');
  E.kfTracks = []; E.paramGroups = [];
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: null, kfMenu: null, snSel: null, edMenu: null, kfDraw: false });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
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
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('C1: a selection dragged in time takes its LINKed components along', () => {
  it('X@4 and X@8 dragged a beat later: Y and Z go to 5 / 9 with them, their values stay — one undo step', () => {
    vec3();
    selectX48();
    const depth = undoDepth();
    const k4 = lane('x').keys[1];
    fire(canvas, 'pointerdown', X(4), Y('x', 0.5));
    expect(kfUi.drag?.key).toBe(k4);
    fire(canvas, 'pointermove', X(5), Y('x', 0.5));
    fire(canvas, 'pointerup', X(5), Y('x', 0.5));
    expect(beats('x')).toEqual([0, 5, 9]);
    expect(beats('y')).toEqual([0, 5, 9]);
    expect(beats('z')).toEqual([0, 5, 9]);
    expect(values('y')).toEqual([0.3, 0.6, 0.1]);
    expect(values('z')).toEqual([0.4, 0.7, 0.9]);
    expect(undoDepth()).toBe(depth + 1);
    act(() => { undo(); refreshKeyframes(); });
    expect(beats('y')).toEqual([0, 4, 8]);
    expect(beats('x')).toEqual([0, 4, 8]);
  });

  it('a component\'s cut on a moving beat travels whole and stays a cut, in its order', () => {
    vec3({ y: [[8, 0.95, 'stepped']] });
    expect(lane('y').keys).toEqual([[0, 0.3], [4, 0.6], [8, 0.1], [8, 0.95, 'stepped']]);
    selectX48();
    fire(canvas, 'pointerdown', X(4), Y('x', 0.5));
    fire(canvas, 'pointermove', X(5), Y('x', 0.5));
    fire(canvas, 'pointerup', X(5), Y('x', 0.5));
    expect(lane('y').keys).toEqual([[0, 0.3], [5, 0.6], [9, 0.1], [9, 0.95, 'stepped']]);
    // and the box: both keys of the cut to 10
    const box = kfBoxGeom(kfGeom(canvas)!)!;
    const hy = (box.y0 + box.y1) / 2;
    fire(canvas, 'pointerdown', box.x1, hy);
    fire(canvas, 'pointermove', X(11) + 9, hy);
    fire(canvas, 'pointerup', X(11) + 9, hy);
    expect(beats('x')).toEqual([0, 5, 11]);
    expect(lane('y').keys).toEqual([[0, 0.3], [5, 0.6], [11, 0.1], [11, 0.95, 'stepped']]);
  });

  it('one key dragged alone takes its components\' keys at its beat along (a cut whole), as it always did', () => {
    vec3({ z: [[4, 0.1, 'stepped']] });
    const k = lane('x').keys[1];
    fire(canvas, 'pointerdown', X(4), Y('x', 0.5));
    expect(kfUi.drag?.key).toBe(k);
    fire(canvas, 'pointermove', X(6), Y('x', 0.5));
    fire(canvas, 'pointerup', X(6), Y('x', 0.5));
    expect(beats('x')).toEqual([0, 6, 8]);
    expect(beats('y')).toEqual([0, 6, 8]);
    expect(lane('z').keys).toEqual([[0, 0.4], [6, 0.7], [6, 0.1, 'stepped'], [8, 0.9]]);
  });

  it('with LINK off the other components stay (the drag is the selection\'s alone)', () => {
    vec3({}, false);
    selectX48();
    fire(canvas, 'pointerdown', X(4), Y('x', 0.5));
    fire(canvas, 'pointermove', X(5), Y('x', 0.5));
    fire(canvas, 'pointerup', X(5), Y('x', 0.5));
    expect(beats('x')).toEqual([0, 5, 9]);
    expect(beats('y')).toEqual([0, 4, 8]);
  });

  it('dragged away and back: no undo step, every lane where it was', () => {
    vec3();
    selectX48();
    const depth = undoDepth();
    fire(canvas, 'pointerdown', X(4), Y('x', 0.5));
    fire(canvas, 'pointermove', X(6), Y('x', 0.5));
    expect(beats('z')).toEqual([0, 6, 10]);
    fire(canvas, 'pointermove', X(4), Y('x', 0.5));
    fire(canvas, 'pointerup', X(4), Y('x', 0.5));
    expect(beats('z')).toEqual([0, 4, 8]);
    expect(undoDepth()).toBe(depth);
  });

  it('a song switch in the middle of the drag puts the other components back too', () => {
    vec3();
    selectX48();
    songDataFor('kf-link-next').analysis = analysis();
    songDataFor('kf-link-next').kfTracks = [{ id: 'x', name: 'Other', addr: '', color: '#fff', smooth: true, keys: [[3, 0.5]] }];
    songDataFor('kf-link-next').paramGroups = [];
    const depth = undoDepth();
    const old = songDataFor('kf-link').kfTracks;
    fire(canvas, 'pointerdown', X(4), Y('x', 0.5));
    fire(canvas, 'pointermove', X(6), Y('x', 0.5));
    expect(old[1].keys.map((k) => k[0])).toEqual([0, 6, 10]);         // Y is under way with X
    act(() => { setActiveSong('kf-link-next'); });
    fire(canvas, 'pointerup', X(6), Y('x', 0.5));
    expect(old.map((t) => t.keys.map((k) => k[0]))).toEqual([[0, 4, 8], [0, 4, 8], [0, 4, 8]]);
    expect(undoDepth()).toBe(depth);
  });
});

describe('C1: the transform box stretches LINKed components in time with the selection', () => {
  it('the right edge from beat 8 to 10: X, Y and Z all end on 10, their values untouched', () => {
    vec3();
    selectX48();
    const box = kfBoxGeom(kfGeom(canvas)!)!;
    const hy = (box.y0 + box.y1) / 2;
    const depth = undoDepth();
    fire(canvas, 'pointerdown', box.x1, hy);
    fire(canvas, 'pointermove', X(10) + 9, hy);
    fire(canvas, 'pointerup', X(10) + 9, hy);
    expect(beats('x')).toEqual([0, 4, 10]);
    expect(beats('y')).toEqual([0, 4, 10]);
    expect(beats('z')).toEqual([0, 4, 10]);
    expect(values('y')).toEqual([0.3, 0.6, 0.1]);
    expect(values('z')).toEqual([0.4, 0.7, 0.9]);
    expect(undoDepth()).toBe(depth + 1);
  });

  it('the box stops for a component too: Z@8 would pass Z@9, so nothing moves and there is no undo step', () => {
    vec3({ z: [[9, 0.5]] });
    selectX48();
    const box = kfBoxGeom(kfGeom(canvas)!)!;
    const hy = (box.y0 + box.y1) / 2;
    const depth = undoDepth();
    fire(canvas, 'pointerdown', box.x1, hy);
    fire(canvas, 'pointermove', X(10) + 9, hy);
    fire(canvas, 'pointerup', X(10) + 9, hy);
    expect(beats('x')).toEqual([0, 4, 8]);
    expect(beats('z')).toEqual([0, 4, 8, 9]);
    expect(undoDepth()).toBe(depth);
  });

  it('a VALUE stretch (top edge) is the selection\'s alone', () => {
    vec3();
    selectX48();
    const box = kfBoxGeom(kfGeom(canvas)!)!;
    const mx = (box.x0 + box.x1) / 2;
    fire(canvas, 'pointerdown', mx, box.y0);
    fire(canvas, 'pointermove', mx, Y('x', 1) - 9);
    fire(canvas, 'pointerup', mx, Y('x', 1) - 9);
    expect(values('x')[2]).toBeGreaterThan(0.9);
    expect(lane('y').keys).toEqual([[0, 0.3], [4, 0.6], [8, 0.1]]);
    expect(lane('z').keys).toEqual([[0, 0.4], [4, 0.7], [8, 0.9]]);
  });
});

describe('R2.1: one LINK rule for the drag, the box, the arrows and the inspector', () => {
  it('(a) one key of a cut every component carries, dragged alone: every component keeps its partner (round 1 kept X\'s alone)', () => {
    vec3({ x: [[3.99, 0.1]], y: [[3.99, 0.15]], z: [[3.99, 0.25]] });
    const k = lane('x').keys[2];
    expect(k).toEqual([4, 0.5]);
    const depth = undoDepth();
    fire(canvas, 'pointerdown', X(4), Y('x', 0.5));
    expect(kfUi.drag?.key).toBe(k);
    fire(canvas, 'pointermove', X(6), Y('x', 0.5));
    fire(canvas, 'pointerup', X(6), Y('x', 0.5));
    expect(beats('x')).toEqual([0, 3.99, 6, 8]);
    expect(beats('y')).toEqual([0, 3.99, 6, 8]);
    expect(beats('z')).toEqual([0, 3.99, 6, 8]);
    expect(values('y')).toEqual([0.3, 0.15, 0.6, 0.1]);
    expect(values('z')).toEqual([0.4, 0.25, 0.7, 0.9]);
    expect(undoDepth()).toBe(depth + 1);
  });

  it('(a) the same cut in the box: the partners stay where X keeps its own', () => {
    vec3({ x: [[3.99, 0.1]], y: [[3.99, 0.15]], z: [[3.99, 0.25]] });
    act(() => { kfUi.multi = new Set([lane('x').keys[2], lane('x').keys[3]]); refreshKeyframes(); });   // X@4 and X@8, not X@3.99
    const box = kfBoxGeom(kfGeom(canvas)!)!;
    const hy = (box.y0 + box.y1) / 2;
    fire(canvas, 'pointerdown', box.x1, hy);
    fire(canvas, 'pointermove', X(10) + 9, hy);
    fire(canvas, 'pointerup', X(10) + 9, hy);
    expect(beats('x')).toEqual([0, 3.99, 4, 10]);
    expect(beats('y')).toEqual([0, 3.99, 4, 10]);
    expect(beats('z')).toEqual([0, 3.99, 4, 10]);
  });

  it('(b) the arrows with a component\'s cut on a moving beat: the cut moves whole, in its order', () => {
    vec3({ y: [[8, 0.95, 'stepped']] });
    selectX48();
    const depth = undoDepth();
    press('ArrowRight');
    expect(beats('x')).toEqual([0, 4.5, 8.5]);
    expect(lane('y').keys).toEqual([[0, 0.3], [4.5, 0.6], [8.5, 0.1], [8.5, 0.95, 'stepped']]);
    expect(beats('z')).toEqual([0, 4.5, 8.5]);
    expect(undoDepth()).toBe(depth + 1);
  });

  it('the inspector\'s BEAT on one key of a 0.001 cut every component carries: each component\'s key of that beat, never its partner', () => {
    // (8.001 − 8 is a hair UNDER 1e-3 in floating point: 0.23.0's tolerance took Y@8 for Y@8.001)
    vec3({ x: [[8.001, 0.35]], y: [[8.001, 0.45]], z: [[8.001, 0.55]] });
    const k = lane('x').keys.find((x) => x[0] === 8.001)!;
    act(() => { edit('', () => setKeyBeatLinked(lane('x'), k, 9, 60)); });
    expect(beats('x')).toEqual([0, 4, 8, 9]);
    expect(beats('y')).toEqual([0, 4, 8, 9]);
    expect(beats('z')).toEqual([0, 4, 8, 9]);
    expect(values('y')).toEqual([0.3, 0.6, 0.1, 0.45]);
  });

  it('the inspector\'s BEAT with a component\'s cut on that beat: the cut moves whole and stays in its order', () => {
    vec3({ y: [[8, 0.95, 'stepped']] });
    const k = lane('x').keys[2];
    act(() => { edit('', () => setKeyBeatLinked(lane('x'), k, 9, 60)); });
    expect(lane('y').keys).toEqual([[0, 0.3], [4, 0.6], [9, 0.1], [9, 0.95, 'stepped']]);
  });
});

describe('R2.2: a drag never stacks a third key on a beat', () => {
  it('a LINKed component\'s key landing on that component\'s cut: the drag stops where it last could, then goes on past', () => {
    vec3({ y: [[5, 0.5], [5, 0.9, 'stepped']] });
    selectX48();
    const depth = undoDepth();
    fire(canvas, 'pointerdown', X(4), Y('x', 0.5));
    fire(canvas, 'pointermove', X(5), Y('x', 0.5));
    expect(lane('y').keys.filter((k) => Math.abs(k[0] - 5) < 1e-3)).toHaveLength(2);
    expect(beats('x')).toEqual([0, 4, 8]);
    fire(canvas, 'pointermove', X(6), Y('x', 0.5));                  // past the cut: legal again
    expect(beats('x')).toEqual([0, 6, 10]);
    expect(beats('y')).toEqual([0, 5, 5, 6, 10]);
    fire(canvas, 'pointermove', X(5), Y('x', 0.5));                  // back onto it: held at 6
    fire(canvas, 'pointerup', X(5), Y('x', 0.5));
    expect(beats('y')).toEqual([0, 5, 5, 6, 10]);
    expect(beats('x')).toEqual([0, 6, 10]);
    expect(undoDepth()).toBe(depth + 1);
  });

  it('refused from the start: nothing moves and there is no undo step', () => {
    vec3({ y: [[5, 0.5], [5, 0.9, 'stepped']] });
    selectX48();
    const depth = undoDepth();
    fire(canvas, 'pointerdown', X(4), Y('x', 0.5));
    fire(canvas, 'pointermove', X(5), Y('x', 0.5));
    fire(canvas, 'pointerup', X(5), Y('x', 0.5));
    expect(beats('x')).toEqual([0, 4, 8]);
    expect(beats('y')).toEqual([0, 4, 5, 5, 8]);
    expect(undoDepth()).toBe(depth);
  });

  it('one key dragged onto a cut of its own lane stops short of it; onto a lone key it makes a cut', () => {
    vec3({ x: [[6, 0.3], [6, 0.9, 'stepped']] }, false);
    const k = lane('x').keys[1];
    expect(k).toEqual([4, 0.5]);
    fire(canvas, 'pointerdown', X(4), Y('x', 0.5));
    fire(canvas, 'pointermove', X(6), Y('x', 0.5));
    expect(k[0]).toBe(4);
    expect(beats('x')).toEqual([0, 4, 6, 6, 8]);
    fire(canvas, 'pointermove', X(8), Y('x', 0.5));
    expect(k[0]).toBe(8);
    fire(canvas, 'pointerup', X(8), Y('x', 0.5));
    expect(beats('x')).toEqual([0, 6, 6, 8, 8]);
  });

  it('a cut dragged onto a lone key: refused too', () => {
    vec3({ x: [[4, 0.1, 'stepped']] }, false);
    const [, a, b] = lane('x').keys;
    expect([a, b]).toEqual([[4, 0.5], [4, 0.1, 'stepped']]);
    act(() => { kfUi.multi = new Set([a, b]); refreshKeyframes(); });
    fire(canvas, 'pointerdown', X(4), Y('x', 0.5));
    expect(kfUi.drag?.key).toBe(a);
    fire(canvas, 'pointermove', X(8), Y('x', 0.5));
    expect([a[0], b[0]]).toEqual([4, 4]);
    fire(canvas, 'pointerup', X(8), Y('x', 0.5));
    expect(beats('x')).toEqual([0, 4, 4, 8]);
  });
});
