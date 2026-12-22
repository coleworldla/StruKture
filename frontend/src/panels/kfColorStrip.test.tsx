/**
 * The COLOR STRIP on the lanes [0.65.0]: a parameter's header drawn as the color it plays, its color keys — the R, G and
 * B keys on one beat — picked, dragged, added and deleted as one. The lanes under it stay as they were.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { KfMenu } from '@/shell/KfMenus';
import { useKeyboard } from '@/shell/useKeyboard';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack, type ParameterGroup } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfB2x, kfGeom, kfPick, kfUi, pruneKfSelection } from '@/engine/drawKf';
import { patchGroup } from '@/engine/parameterGroups';
import { colorKeys, setColorStrip } from '@/engine/kfColor';
import { refreshKeyframes } from '@/engine/keyframes';
import { undo, undoDepth } from '@/engine/notes';
import { isScrubbing, now, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';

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
const X = (b: number) => kfB2x(b, kfGeom(canvas)!);
const header = () => kfGeom(canvas)!.rows.find((r) => r.kind === 'group')!;
const stripY = () => header().top + 30;
const beats = (id: string) => lane(id).keys.map((k) => k[0]);
const wash = () => E.paramGroups[0];
const selected = () => [...kfUi.multi].map((k) => k[0]).sort((a, b) => a - b);
/** a plain drag on the strip */
function drag(b0: number, b1: number, init: MouseEventInit = {}, y1 = stripY()) {
  fire(canvas, 'pointerdown', X(b0), stripY(), init);
  fire(canvas, 'pointermove', X((b0 + b1) / 2), y1, init);
  fire(canvas, 'pointermove', X(b1), y1, init);
  fire(canvas, 'pointerup', X(b1), y1, init);
}

const RED: KfPoint[] = [[10, 1, 'linear'], [20, 0, 'linear'], [40, 0.5, 'linear']];
const GREEN: KfPoint[] = [[10, 0, 'linear'], [20, 1, 'linear'], [40, 0.5, 'linear']];
const BLUE: KfPoint[] = [[10, 0, 'linear'], [20, 0, 'linear'], [40, 1, 'linear']];

/** A color "Wash" over lanes r, g, b, a, its strip on unless said otherwise. */
function song(keys: { r?: KfPoint[]; g?: KfPoint[]; b?: KfPoint[]; a?: KfPoint[] } = {}, group: Partial<ParameterGroup> = {}, extra: KfTrack[] = []) {
  const all = { r: RED, g: GREEN, b: BLUE, a: [] as KfPoint[], ...keys };
  const tracks: KfTrack[] = (['r', 'g', 'b', 'a'] as const).map((id, i) => ({ id, name: `Wash ${id.toUpperCase()}`, addr: '', color: ['#ff0000', '#00ff00', '#0000ff', '#ffffff'][i], smooth: false, keys: all[id].map((k) => [...k] as KfPoint) }));
  const groups: ParameterGroup[] = [{
    id: 'wash', label: 'Wash', kind: 'color', linkKeyEdits: true, colorStrip: true,
    components: tracks.map((t, i) => ({ id: 'c' + t.id, label: 'RGBA'[i], scalarTrackId: t.id, units: '', authoredRange: [0, 1] as [number, number], constantValue: i === 3 ? 1 : 0 })), ...group,
  }];
  act(() => {
    E.kfTracks = [...extra, ...tracks]; songDataFor('kf-strip').kfTracks = E.kfTracks;
    E.paramGroups = groups; songDataFor('kf-strip').paramGroups = groups;
    useApp.getState().setKfSel(extra[0]?.id ?? 'r');
    refreshKeyframes();
  });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  songDataFor('kf-strip').analysis = analysis();
  setActiveSong('kf-strip');
  E.kfTracks = []; E.paramGroups = []; E.kfGroups = [];
  songDataFor('kf-strip').kfGroups = E.kfGroups;
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null; kfUi.hover = null; kfUi.readout = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: null, kfMenu: null, snSel: null, edMenu: null, kfDraw: false });
  usePrefs.setState((s) => ({ kfGrid: '1', editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 } as never));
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

describe('a color key on the strip', () => {
  it('a click selects its R, G and B keys, writes nothing and leaves the playhead', () => {
    song();
    const depth = undoDepth();
    fire(canvas, 'pointerdown', X(20), stripY());
    fire(canvas, 'pointerup', X(20), stripY());
    expect(selected()).toEqual([20, 20, 20]);
    for (const id of ['r', 'g', 'b']) expect(kfUi.multi.has(lane(id).keys[1])).toBe(true);
    expect(undoDepth()).toBe(depth);
    expect(now()).toBe(0);
  });

  it('a drag moves the three keys in time, on the grid, their values untouched — one undo step', () => {
    song();
    const depth = undoDepth();
    drag(20, 25.2, {}, stripY() + 80);                                // (the pointer wanders well off the strip: the color does not change)
    expect([beats('r'), beats('g'), beats('b')]).toEqual([[10, 25, 40], [10, 25, 40], [10, 25, 40]]);
    expect(['r', 'g', 'b'].map((id) => lane(id).keys[1][1])).toEqual([0, 1, 0]);
    expect(undoDepth()).toBe(depth + 1);
    act(() => { undo(); refreshKeyframes(); });
    expect(beats('g')).toEqual([10, 20, 40]);
  });

  it('with LINK off the drag still moves all three: it is one color', () => {
    song({}, { linkKeyEdits: false });
    drag(20, 25);
    expect([beats('r'), beats('g'), beats('b')]).toEqual([[10, 25, 40], [10, 25, 40], [10, 25, 40]]);
  });

  it('with LINK on an alpha key on that beat goes along, its value too', () => {
    song({ a: [[20, 0.3]] });
    drag(20, 25);
    expect(lane('a').keys).toEqual([[25, 0.3]]);
  });

  it('dragged and brought back is no edit: no undo step is left', () => {
    song();
    const depth = undoDepth();
    fire(canvas, 'pointerdown', X(20), stripY());
    fire(canvas, 'pointermove', X(26), stripY());
    fire(canvas, 'pointermove', X(20), stripY());
    fire(canvas, 'pointerup', X(20), stripY());
    expect(beats('r')).toEqual([10, 20, 40]);
    expect(undoDepth()).toBe(depth);
  });

  it('Ctrl-click adds and removes color keys; a drag then moves the selection together', () => {
    song();
    fire(canvas, 'pointerdown', X(10), stripY()); fire(canvas, 'pointerup', X(10), stripY());
    fire(canvas, 'pointerdown', X(20), stripY(), { ctrlKey: true }); fire(canvas, 'pointerup', X(20), stripY(), { ctrlKey: true });
    expect(selected()).toEqual([10, 10, 10, 20, 20, 20]);
    drag(20, 22);
    expect(beats('r')).toEqual([12, 22, 40]);
    fire(canvas, 'pointerdown', X(12), stripY(), { ctrlKey: true }); fire(canvas, 'pointerup', X(12), stripY(), { ctrlKey: true });
    expect(selected()).toEqual([22, 22, 22]);
  });

  it('Shift-drag across the strip selects the color keys it covers', () => {
    song();
    const h = header();
    fire(canvas, 'pointerdown', X(7), h.top + 2, { shiftKey: true });
    fire(canvas, 'pointermove', X(23), h.top + h.h - 2, { shiftKey: true });
    fire(canvas, 'pointerup', X(23), h.top + h.h - 2, { shiftKey: true });
    expect(selected()).toEqual([10, 10, 10, 20, 20, 20]);
  });

  it('Delete removes the selected color key from its three lanes in one step', () => {
    song({ a: [[20, 0.3]] });
    const depth = undoDepth();
    fire(canvas, 'pointerdown', X(20), stripY()); fire(canvas, 'pointerup', X(20), stripY());
    press('Delete');
    expect([beats('r'), beats('g'), beats('b'), beats('a')]).toEqual([[10, 40], [10, 40], [10, 40], [20]]);
    expect(undoDepth()).toBe(depth + 1);
  });

  it('Alt-click deletes it, as on a lane', () => {
    song();
    const depth = undoDepth();
    fire(canvas, 'pointerdown', X(20), stripY(), { altKey: true }); fire(canvas, 'pointerup', X(20), stripY(), { altKey: true });
    expect([beats('r'), beats('g'), beats('b')]).toEqual([[10, 40], [10, 40], [10, 40]]);
    expect(undoDepth()).toBe(depth + 1);
    expect(kfUi.multi.size).toBe(0);
  });

  it('dropped on another color key it makes a cut: the two sides are picked left and right of the line', () => {
    song();
    drag(20, 40);
    expect(beats('r')).toEqual([10, 40, 40]);
    const [near, far] = colorKeys(wash()).slice(-2);
    const left = kfPick(X(40) - 9, stripY(), canvas), right = kfPick(X(40) + 9, stripY(), canvas);
    expect(left.kind === 'strip' && left.key?.keys).toEqual(near.keys);
    expect(right.kind === 'strip' && right.key?.keys).toEqual(far.keys);
    expect(near.rgb).toEqual([0, 1, 0]);
  });

  it('an undo in mid-drag puts the keys back and the selection as it was', () => {
    song();
    const depth = undoDepth();
    fire(canvas, 'pointerdown', X(20), stripY());
    fire(canvas, 'pointermove', X(30), stripY());
    expect(beats('r')).toEqual([10, 30, 40]);
    press('z', { ctrlKey: true });
    fire(canvas, 'pointerup', X(30), stripY());
    expect(beats('r')).toEqual([10, 20, 40]);
    expect(undoDepth()).toBe(depth);
  });

  it('a right-click selects it and opens the KEY dialog for its three keys', () => {
    song();
    fire(canvas, 'contextmenu', X(20), stripY(), { button: 2 });
    expect(selected()).toEqual([20, 20, 20]);
    expect(useApp.getState().kfMenu).toMatchObject({ target: 'key', trId: 'r' });
  });
});

describe('the strip\'s empty space', () => {
  it('a double-click adds a color key at the color it plays, on the grid, and selects it', () => {
    song();
    const depth = undoDepth();
    fire(canvas, 'dblclick', X(15.2), stripY());
    expect(beats('r')).toEqual([10, 15, 20, 40]);
    expect(['r', 'g', 'b'].map((id) => lane(id).keys[1][1])).toEqual([0.5, 0.5, 0]);
    expect(selected()).toEqual([15, 15, 15]);
    expect(undoDepth()).toBe(depth + 1);
  });

  it('a double-click on a color key deletes nothing', () => {
    song();
    fire(canvas, 'dblclick', X(20), stripY());
    expect(beats('r')).toEqual([10, 20, 40]);
  });

  it('a press moves the playhead, lets go of the selection and selects the parameter', () => {
    const other: KfTrack = { id: 'dim', name: 'Dimmer', addr: '', color: '#fff', smooth: true, keys: [[5, 1]] };
    song({}, {}, [other]);
    fire(canvas, 'pointerdown', X(20), stripY()); fire(canvas, 'pointerup', X(20), stripY());
    expect(useApp.getState().kfSel).toBe('r');
    act(() => { useApp.getState().setKfSel('dim'); });
    fire(canvas, 'pointerdown', X(30), stripY()); fire(canvas, 'pointerup', X(30), stripY());
    expect(kfUi.multi.size).toBe(0);
    expect(now()).toBeCloseTo(15, 1);
    expect(useApp.getState().kfSel).toBe('r');
  });

  it('a press keeps the lane that is already selected inside the parameter', () => {
    song();
    act(() => { useApp.getState().setKfSel('b'); });
    fire(canvas, 'pointerdown', X(20), stripY()); fire(canvas, 'pointerup', X(20), stripY());
    expect(useApp.getState().kfSel).toBe('b');
  });

  it('a right-click opens the PARAMETER dialog', () => {
    song();
    fire(canvas, 'contextmenu', X(15), stripY(), { button: 2 });
    expect(useApp.getState().kfMenu).toMatchObject({ target: 'parameter', groupId: 'wash' });
  });
});

describe('what is under the pointer', () => {
  it('a color key: its time, its color, and how it goes on', () => {
    song({ r: [[10, 1, 'stepped'], [20, 0]], g: [[10, 0.5, 'stepped'], [20, 1]], b: [[10, 0, 'stepped'], [20, 0]] });
    fire(canvas, 'pointermove', X(10), stripY());
    // (a synthetic move has no pointerType: the hover is asked for the way a mouse asks)
    act(() => { const e = new MouseEvent('pointermove', { bubbles: true, clientX: Math.round(X(10)), clientY: stripY() }); Object.defineProperty(e, 'pointerType', { value: 'mouse' }); canvas.dispatchEvent(e); });
    expect(kfUi.hover).toMatchObject({ kind: 'strip', groupId: 'wash', beat: 10 });
    expect(kfUi.readout?.text).toMatch(/#ff8000 · holds/i);
  });

  it('empty space: the color key a double-click would add', () => {
    song();
    act(() => { const e = new MouseEvent('pointermove', { bubbles: true, clientX: Math.round(X(15.2)), clientY: stripY() }); Object.defineProperty(e, 'pointerType', { value: 'mouse' }); canvas.dispatchEvent(e); });
    expect(kfUi.hover?.ghost?.beat).toBe(15);
    expect(kfUi.readout?.text).toMatch(/double-click: color key .*#808000/i);
  });
});

describe('collapsed, locked, off', () => {
  it('collapsed: the strip stays and its keys are still selected, dragged and deleted', () => {
    song({}, { collapsed: true });
    expect(kfGeom(canvas)!.rows).toHaveLength(1);
    fire(canvas, 'pointerdown', X(20), stripY()); fire(canvas, 'pointerup', X(20), stripY());
    act(() => { pruneKfSelection(); });
    expect(selected()).toEqual([20, 20, 20]);
    drag(20, 25);
    expect(beats('g')).toEqual([10, 25, 40]);
    press('Delete');
    expect(beats('g')).toEqual([10, 40]);
  });

  it('a strip turned off on a collapsed parameter lets go of the keys nobody can see', () => {
    song({}, { collapsed: true });
    fire(canvas, 'pointerdown', X(20), stripY()); fire(canvas, 'pointerup', X(20), stripY());
    act(() => { setColorStrip('wash', false); pruneKfSelection(); });
    expect(kfUi.multi.size).toBe(0);
  });

  it('LOCKED: nothing is selected, moved, added or deleted', () => {
    song();
    act(() => {
      E.kfGroups = [{ id: 'f1', name: 'Lights', color: '#7dd8ff', locked: true }];
      songDataFor('kf-strip').kfGroups = E.kfGroups;
      for (const t of E.kfTracks) t.group = 'f1';
      refreshKeyframes();
    });
    drag(20, 25);
    fire(canvas, 'dblclick', X(15), stripY());
    fire(canvas, 'pointerdown', X(20), stripY(), { altKey: true }); fire(canvas, 'pointerup', X(20), stripY(), { altKey: true });
    expect(kfUi.multi.size).toBe(0);
    expect([beats('r'), beats('g'), beats('b')]).toEqual([[10, 20, 40], [10, 20, 40], [10, 20, 40]]);
  });

  it('off: the header is the 22 px it always was and a press there only moves the playhead', () => {
    song({}, { colorStrip: undefined });
    expect(header().h).toBe(22);
    expect(kfPick(X(20), header().top + 10, canvas).kind).toBe('none');
    fire(canvas, 'pointerdown', X(20), header().top + 10); fire(canvas, 'pointerup', X(20), header().top + 10);
    expect(kfUi.multi.size).toBe(0);
    expect(now()).toBeCloseTo(10, 1);
  });

  it('folding and opening a parameter with its strip on keeps the strip\'s height', () => {
    song();
    expect(header().h).toBe(44);
    act(() => { patchGroup('wash', { collapsed: true }, false); });
    expect(header().h).toBe(44);
  });
});
