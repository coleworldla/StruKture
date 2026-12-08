/**
 * 0.25.0 — the KEYFRAMES range and the lanes' export marks (drawKf): the editor surfaces the range actions, the export
 * preview and the moves draw and write through.
 *  - A range is view state on the 1/1000 grid inside the song, at least 0.02 beat long: setKfRange refreshes (the keyframes
 *    revision), never bumps — no unsaved mark, no undo step.
 *  - A range and a key selection never exist together: a range lets go of the keys, and a key selected however it was
 *    (a click, a marquee, an undo putting a selection back) lets go of the range.
 *  - A range is said in the song's timing: after a tempo edit the canvas skips it, and the next action lets go of it and
 *    says so. A song switch lets go of the range, a range being painted, the ghost and the marks.
 *  - The range is drawn the whole height under the BPM strip with its label in the band, and a lane's marks cost its row
 *    O(px) — 400k native keys are a few hundred tick rects, never more than the canvas is wide — and a burst of marks is
 *    ONE frame of the lanes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// (drawKf first: the engine's modules load from it, so the tick module it asks for is the mock below — loaded first
// through state, drawKf would be loaded inside the mock's own importOriginal and hold the real one)
import {
  activeKfRange, drawKf, kfGeom, kfRangeValid, kfUi, pruneKfSelection, rangeInView, rangeLabelOf, selectKey, selectKeys,
  selectWrittenKeys, setKfCanvas, setKfHoverCanvas, setKfLaneMarks, setKfLaneMarksMany, setKfRange, showKfGhost,
  useKfSelection, type KfLaneMarks,
} from './drawKf';
import { E, setActiveSong, songDataFor, type KfTrack } from './state';
import type { Analysis } from './analysis';
import { useKeyframes } from './keyframes';
import { applyTempoMap } from './tempoMap';
import { useProject } from './projectStore';
import { clearHistory, undoDepth } from './notes';
import { markDirty, registerDrawer, startTick } from './tick';
import { useApp } from '@/store/app';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { logEntries } from '@/log/log';
import { useTransport } from './clock';

/** Every frame the range, the ghost and the marks ask for: the layers asked for by name, and the lanes drawn at once. */
const asks = vi.hoisted(() => ({ soon: [] as string[], now: [] as string[], dirty: 0 }));
vi.mock('./tick', async (importOriginal) => {
  const m = await importOriginal<typeof import('./tick')>();
  return {
    ...m,
    markDirty: () => { asks.dirty++; m.markDirty(); },
    redrawSoon: (key: string, fn: () => void) => { asks.soon.push(key); m.redrawSoon(key, fn); },
    redrawNow: (key?: string) => { asks.now.push(key ?? ''); m.redrawNow(key); },
  };
});

// ---------- a 2D context that records what is drawn ----------

interface Drawn { m: string; a: unknown[]; fill: unknown; stroke: unknown; alpha: unknown; dash: number[] }
function recorder() {
  const calls: Drawn[] = [];
  const st: Record<string, unknown> = { fillStyle: '#000', strokeStyle: '#000', globalAlpha: 1, lineWidth: 1, font: '10px sans-serif' };
  let dash: number[] = [];
  const stack: [Record<string, unknown>, number[]][] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get(_t, k) {
      if (typeof k !== 'string') return undefined;
      if (k in st) return st[k];
      if (k === 'measureText') return (t: string) => ({ width: String(t).length * 5 });
      if (k === 'getLineDash') return () => dash;
      return (...a: unknown[]) => {
        if (k === 'save') stack.push([{ ...st }, dash]);
        else if (k === 'restore') { const s = stack.pop(); if (s) { Object.assign(st, s[0]); dash = s[1]; } }
        else if (k === 'setLineDash') dash = [...(a[0] as number[])];
        calls.push({ m: k, a, fill: st.fillStyle, stroke: st.strokeStyle, alpha: st.globalAlpha, dash });
        return k.startsWith('create') ? { addColorStop() {} } : undefined;
      };
    },
    set(_t, k, v) { if (typeof k === 'string') st[k] = v; return true; },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls, reset: () => { calls.length = 0; } };
}

const W = 400, H = 216;
function canvasWith(ctx: CanvasRenderingContext2D): HTMLCanvasElement {
  const c = document.createElement('canvas');
  vi.spyOn(c, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: W, height: H, right: W, bottom: H, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
  vi.spyOn(c, 'getContext').mockReturnValue(ctx as unknown as ReturnType<HTMLCanvasElement['getContext']>);
  return c;
}

// ---------- a 200-beat song, two lanes ----------

function analysis(totalBeats = 200): Analysis {
  const f = new Float32Array(1500).fill(0.5);
  return { dur: totalBeats / 2, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [{ start: 0, end: totalBeats / 2, name: 'Verse', color: '#abcdef', e: 0.5 }] } as Analysis;
}

let lanes: ReturnType<typeof recorder>;
let hover: ReturnType<typeof recorder>;
let canvas: HTMLCanvasElement;
const dim = (): KfTrack => E.kfTracks[0];
const hue = (): KfTrack => E.kfTracks[1];
const CHORUS = { from: 128, to: 160, label: 'CHORUS 2', source: 'section' as const };

function song(id: string, totalBeats = 200) {
  songDataFor(id).analysis = analysis(totalBeats);
  setActiveSong(id);
  E.kfTracks = [
    { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[8, 0.2, 'linear'], [16, 0.8, 'linear'], [24, 0.4]] },
    { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: true, keys: [[4, 0.1, 'linear'], [12, 0.9]] },
  ];
  songDataFor(id).kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor(id).paramGroups = E.paramGroups;
}

beforeEach(() => {
  clearHistory();
  song('kf-range');
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.hover = null; kfUi.readout = null;
  kfUi.range = null; kfUi.rangePaint = null; kfUi.ghost = null; kfUi.laneMarks = new Map();
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfMenu: null, kfDraw: false });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  setKfPrefs({ kfLayers: { waveform: false, hits: false, cues: false } });
  useTransport.setState({ loopA: null, loopB: null, loopOn: false });
  useProject.setState({ dirty: false });
  lanes = recorder(); hover = recorder();
  canvas = canvasWith(lanes.ctx);
  setKfCanvas(canvas);
  setKfHoverCanvas(canvasWith(hover.ctx));
  asks.soon = []; asks.now = []; asks.dirty = 0;
});
afterEach(() => {
  setKfCanvas(null); setKfHoverCanvas(null);
  kfUi.range = null; kfUi.rangePaint = null; kfUi.ghost = null; kfUi.laneMarks = new Map();
  vi.restoreAllMocks();
});

describe('setKfRange: view state on the 1/1000 grid inside the song', () => {
  it('orders and clamps its ends to [0, the song end] on the grid', () => {
    song('kf-range-odd', 150.2346);                                    // the song's last beat on the grid: 150.234
    expect(setKfRange({ from: 999, to: 140.12345, label: 'OUTRO', source: 'paint' })).toBe(true);
    expect(kfUi.range).toMatchObject({ from: 140.123, to: 150.234, label: 'OUTRO', source: 'paint' });
    expect(setKfRange({ from: -5, to: 3.0004, label: '', source: 'paint' })).toBe(true);
    expect(kfUi.range).toMatchObject({ from: 0, to: 3 });
    expect(typeof kfUi.range!.tempoSig).toBe('string');
  });

  it('refuses a range under 0.02 beat — false, and the range stays as it was — and takes one of exactly 0.02', () => {
    expect(setKfRange(CHORUS)).toBe(true);
    const before = kfUi.range;
    expect(setKfRange({ from: 10, to: 10.019, label: 'x', source: 'paint' })).toBe(false);
    expect(setKfRange({ from: 199.99, to: 250, label: 'x', source: 'paint' })).toBe(false);   // clamped to 0.01
    expect(setKfRange({ from: Number.NaN, to: 20, label: 'x', source: 'paint' })).toBe(false);
    expect(kfUi.range).toBe(before);
    expect(setKfRange({ from: 10, to: 10.02, label: 'y', source: 'paint' })).toBe(true);         // (10.02 − 10 is 0.01999… in floats)
    expect(kfUi.range).toMatchObject({ from: 10, to: 10.02 });
  });

  it('refuses with no song', () => {
    setActiveSong(null);
    expect(setKfRange(CHORUS)).toBe(false);
    expect(kfUi.range).toBeNull();
  });

  it('lets go of the key selection and bumps the keyframes revision — no unsaved mark, no undo step', () => {
    kfUi.multi = new Set([dim().keys[0], hue().keys[1]]);
    const kfRev = useKeyframes.getState().rev, selRev = useKfSelection.getState().rev, depth = undoDepth();
    expect(setKfRange(CHORUS)).toBe(true);
    expect(kfUi.multi.size).toBe(0);
    expect(kfUi.keySel).toBeNull();
    expect(kfUi.range).toMatchObject({ from: 128, to: 160 });           // (the selection's own change did not take it)
    expect(useKeyframes.getState().rev).toBeGreaterThan(kfRev);
    expect(useKfSelection.getState().rev).toBeGreaterThan(selRev);
    expect(useProject.getState().dirty).toBe(false);
    expect(undoDepth()).toBe(depth);
    kfUi.keySel = { trId: 'dim', i: 1, key: dim().keys[1] };
    expect(setKfRange(CHORUS)).toBe(true);
    expect(kfUi.keySel).toBeNull();
    // letting go of it: the same view refresh
    const rev = useKeyframes.getState().rev;
    expect(setKfRange(null)).toBe(true);
    expect(kfUi.range).toBeNull();
    expect(useKeyframes.getState().rev).toBeGreaterThan(rev);
    expect(useProject.getState().dirty).toBe(false);
  });
});

describe('a range and a key selection never exist together', () => {
  it('a key selected however it was lets go of the range: selectKey, selectKeys, and an undo restoring kfUi.multi (pruneKfSelection)', () => {
    setKfRange(CHORUS);
    selectKey(dim(), dim().keys[1]);
    expect(kfUi.range).toBeNull();
    setKfRange(CHORUS);
    selectKeys([dim().keys[0], hue().keys[0]]);
    expect(kfUi.range).toBeNull();
    setKfRange(CHORUS);
    kfUi.multi = new Set([hue().keys[1]]);                              // (undoSelection's restore: the set, then a prune)
    pruneKfSelection();
    expect(kfUi.range).toBeNull();
    // a selection change that leaves nothing selected keeps it
    setKfRange(CHORUS);
    pruneKfSelection();
    selectKeys([]);
    expect(kfUi.range).toMatchObject({ from: 128, to: 160 });
  });

  it('selectWrittenKeys selects the keys an edit wrote — a key on a lane EXPAND hides drops out', () => {
    E.kfSolo = 'dim';
    selectWrittenKeys([dim().keys[0], dim().keys[2], hue().keys[0]]);
    expect([...kfUi.multi]).toEqual([dim().keys[0], dim().keys[2]]);
    E.kfSolo = null;
    selectWrittenKeys([hue().keys[0]]);
    expect([...kfUi.multi]).toEqual([hue().keys[0]]);
  });
});

describe('a range is said in the song\'s timing', () => {
  it('after a tempo-map change the canvas skips it, and activeKfRange lets go of it and says so', () => {
    setKfRange(CHORUS);
    expect(activeKfRange()).toBe(kfUi.range);
    expect(kfRangeValid(kfUi.range)).toBe(true);
    applyTempoMap(E.A!, [{ start: 0, bpm: 120, anchor: 0 }, { start: 20, bpm: 90, anchor: 20 }]);
    expect(kfRangeValid(kfUi.range)).toBe(false);
    lanes.reset();
    drawKf(canvas, 'dim');
    expect(lanes.calls.some((c) => c.m === 'fillRect' && c.fill === '#7dd8ff0f')).toBe(false);   // not drawn…
    expect(kfUi.range).not.toBeNull();                                  // …and not let go of by drawing
    const n = logEntries().length;
    expect(activeKfRange()).toBeNull();
    expect(kfUi.range).toBeNull();
    expect(logEntries().slice(n).map((e) => e.msg)).toContain('range let go — the tempo map changed');
    expect(activeKfRange()).toBeNull();
  });

  it('a song switch lets go of the range, a range being painted, the ghost and the marks', () => {
    setKfRange(CHORUS);
    kfUi.rangePaint = { b0: 4, b1: 12, free: false };
    showKfGhost({ edits: [{ trId: 'dim', keys: [[0, 0.5]] }], spans: [{ from: 0, to: 4 }], label: 'ghost' });
    setKfLaneMarks('dim', { state: 'exact', ticks: new Float64Array([1, 2, 3]) });
    expect(kfUi.laneMarks.size).toBe(1);
    song('kf-range-next');
    expect(kfUi.range).toBeNull();
    expect(kfUi.rangePaint).toBeNull();
    expect(kfUi.ghost).toBeNull();
    expect(kfUi.laneMarks.size).toBe(0);
  });
});

describe('what the range is called, and whether it is on screen', () => {
  it('rangeLabelOf names the bars — a cut a hair before the bar line is still that bar — or the beats with no analysis', () => {
    expect(rangeLabelOf(CHORUS)).toBe('CHORUS 2 · bars 33–40');
    expect(rangeLabelOf({ from: 127.999, to: 160.001, label: 'CHORUS 2' })).toBe('CHORUS 2 · bars 33–40');
    expect(rangeLabelOf({ from: 128, to: 132, label: ' DROP ' })).toBe('DROP · bar 33');
    expect(rangeLabelOf({ from: 0, to: 16, label: '' })).toBe('bars 1–4');
    expect(rangeLabelOf(CHORUS, null)).toBe('CHORUS 2 · beats 128–160');
  });

  it('rangeInView is whether the range overlaps the beats the view shows', () => {
    setKfRange(CHORUS);
    const r = kfUi.range!;
    E.kfZoom = 4; E.kfOff = 0;                                          // beats 0–50
    expect(rangeInView(r)).toBe(false);
    E.kfOff = 100;                                                      // 100–150
    expect(rangeInView(r)).toBe(true);
    E.kfOff = 160;                                                      // it ends where the view starts
    expect(rangeInView(r)).toBe(false);
    E.kfZoom = 1; E.kfOff = 0;
    expect(rangeInView(r)).toBe(true);
  });
});

describe('drawing the range and the lanes\' marks', () => {
  const row = (id: string) => kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === id)!;
  const x = (b: number) => (b / 200) * W;

  it('the range fills the whole height under the BPM strip, with 1.5 px edges and its label in the band', () => {
    setKfRange(CHORUS);
    lanes.reset();
    drawKf(canvas, 'dim');
    const tint = lanes.calls.find((c) => c.m === 'fillRect' && c.fill === '#7dd8ff0f');
    expect(tint?.a).toEqual([x(128), 0, x(160) - x(128), H]);          // (tempoH 0: the BPM strip is hidden)
    const edges = lanes.calls.filter((c) => c.m === 'fillRect' && c.fill === '#7dd8ff' && c.a[2] === 1.5 && c.a[3] === H);
    expect(edges.map((c) => c.a[0])).toEqual([x(128), x(160) - 1.5]);
    const label = lanes.calls.find((c) => c.m === 'fillText' && c.a[0] === 'CHORUS 2 · bars 33–40');
    expect(label?.a.slice(1)).toEqual([x(128) + 4, 11]);
    // with the BPM strip on, it starts under it
    usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: true } }, rev: s.rev + 1 }));
    lanes.reset();
    drawKf(canvas, 'dim');
    expect(lanes.calls.find((c) => c.m === 'fillRect' && c.fill === '#7dd8ff0f')?.a).toEqual([x(128), 22, x(160) - x(128), H - 22]);
  });

  it('400k native keys on a row are no more tick rects than the canvas is wide', () => {
    const n = 400_000;
    const ticks = new Float64Array(n);
    for (let i = 0; i < n; i++) ticks[i] = Math.round((i / n) * 200 * 1e6) / 1e6;
    setKfLaneMarks('dim', { state: 'exact', ticks });
    lanes.reset();
    const t0 = performance.now();
    drawKf(canvas, 'dim');
    const ms = performance.now() - t0;
    const r = row('dim');
    const rects = lanes.calls.filter((c) => c.m === 'fillRect' && c.a[3] === 2 && c.a[1] === r.top + r.h - 2);
    expect(rects.length).toBeGreaterThan(W * 0.9);
    expect(rects.length).toBeLessThanOrEqual(W);
    expect(new Set(rects.map((c) => c.a[0])).size).toBe(rects.length);  // one per px column
    expect(ms).toBeLessThan(500);
  });

  it('blocks write their labels where they fit; windows, the part after the layer\'s end and merged jumps draw; an estimate is dimmer; stale marks are dashed', () => {
    const marks: KfLaneMarks = {
      state: 'exact',
      blocks: [{ from: 0, to: 40, band: 0, count: 3, label: 'MAP A' }, { from: 40, to: 100, band: 1, count: 3, label: 'MAP B' }, { from: 100, to: 100.5, band: 2, count: 3, label: 'TOO NARROW' }],
      windows: [{ from: 50, to: 50.002 }, { from: 70, to: 72 }],
      afterEnd: 150,
      merged: [60, 60.0001, 90],
    };
    setKfLaneMarks('hue', marks);
    lanes.reset();
    drawKf(canvas, 'dim');
    const r = row('hue');
    const texts = lanes.calls.filter((c) => c.m === 'fillText').map((c) => c.a[0]);
    expect(texts).toContain('MAP A');
    expect(texts).toContain('MAP B');
    expect(texts).not.toContain('TOO NARROW');
    const blocks = lanes.calls.filter((c) => c.m === 'fillRect' && (c.fill === '#7dd8ff12' || c.fill === '#ffffff0c') && c.a[1] === r.top && c.a[3] === r.h);
    expect(blocks.map((c) => c.fill)).toEqual(['#7dd8ff12', '#ffffff0c', '#7dd8ff12']);   // alternating per band
    const wins = lanes.calls.filter((c) => c.m === 'fillRect' && c.fill === '#ffb34d26');
    expect(wins).toHaveLength(2);
    expect(wins[0].a[2] as number).toBeGreaterThanOrEqual(0.9);         // a 0.002-beat ramp still a px wide
    expect(lanes.calls.some((c) => c.m === 'fillRect' && c.fill === '#ff4d8f0c' && Math.abs((c.a[0] as number) - x(150)) < 1e-9)).toBe(true);
    expect(lanes.calls.some((c) => c.m === 'stroke' && c.stroke === '#ff4d8f66')).toBe(true);   // the hatch
    const merged = lanes.calls.filter((c) => c.m === 'fill' && c.fill === '#ffb34d');
    expect(merged).toHaveLength(1);
    const tri = lanes.calls.filter((c) => c.m === 'moveTo' && c.a[1] === r.top + 1);
    expect(tri.map((c) => c.a[0])).toEqual([Math.floor(x(60)) - 3, Math.floor(x(90)) - 3]);   // two in one px: one mark
    expect(lanes.calls.filter((c) => c.m === 'fillRect' && c.fill === '#7dd8ff12').every((c) => c.alpha === 1)).toBe(true);
    // an estimate: half strength
    setKfLaneMarks('hue', { ...marks, state: 'estimate' });
    lanes.reset();
    drawKf(canvas, 'dim');
    expect(lanes.calls.filter((c) => c.m === 'fillRect' && c.fill === '#ffb34d26').every((c) => c.alpha === 0.5)).toBe(true);
    expect(lanes.calls.some((c) => c.dash.length && c.m === 'strokeRect')).toBe(false);
    // stale: dashed outlines and hatch
    setKfLaneMarks('hue', { ...marks, state: 'stale' });
    lanes.reset();
    drawKf(canvas, 'dim');
    expect(lanes.calls.filter((c) => c.m === 'strokeRect' && c.dash.length).length).toBeGreaterThanOrEqual(5);
    expect(lanes.calls.find((c) => c.m === 'stroke' && c.stroke === '#ff4d8f66')?.dash).toEqual([3, 3]);
  });

  it('marks on a lane with no row on screen draw nothing', () => {
    E.kfSolo = 'dim';
    setKfLaneMarks('hue', { state: 'exact', blocks: [{ from: 0, to: 40, band: 0, count: 2, label: 'MAP A' }], ticks: new Float64Array([10, 20]) });
    lanes.reset();
    drawKf(canvas, 'dim');
    expect(lanes.calls.some((c) => c.m === 'fillText' && c.a[0] === 'MAP A')).toBe(false);
    expect(lanes.calls.some((c) => c.m === 'fillRect' && c.a[3] === 2)).toBe(false);
  });
});

describe('a burst of marks is ONE frame of the lanes', () => {
  let pending: FrameRequestCallback | null = null;
  let stop: (() => void) | null = null;
  let wall = 1000;
  const frame = () => { wall += 16; const cb = pending; pending = null; cb?.(wall); };
  afterEach(() => { stop?.(); stop = null; registerDrawer('kf', null); vi.unstubAllGlobals(); });

  it('setKfLaneMarksMany with 10 lanes asks for one lanes frame, and the next frame draws the lanes once', () => {
    vi.spyOn(performance, 'now').mockImplementation(() => wall);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending = cb; return 1; });
    vi.stubGlobal('cancelAnimationFrame', () => { pending = null; });
    let drawn = 0;
    registerDrawer('kf', () => { drawn++; drawKf(canvas, 'dim'); });
    stop = startTick();
    frame();                                                            // (registering a drawer draws everything once)
    drawn = 0; asks.soon = []; asks.now = []; asks.dirty = 0;
    const burst = new Map<string, KfLaneMarks | null>();
    for (let i = 0; i < 10; i++) burst.set(i === 0 ? 'dim' : i === 1 ? 'hue' : `lane${i}`, { state: 'exact', ticks: new Float64Array([i, i + 1]) });
    expect(burst.size).toBe(10);
    setKfLaneMarksMany(burst);
    expect(asks.soon).toEqual(['kfLanes']);                             // one ask for the whole burst
    expect(asks.now).toEqual([]);                                       // nothing drawn inside the call
    expect(asks.dirty).toBe(0);                                         // and never every canvas of the app
    expect(drawn).toBe(0);
    frame();
    expect(asks.now).toEqual(['kf']);
    expect(drawn).toBe(1);
    frame();
    expect(drawn).toBe(1);                                              // (and nothing more)
    // taking away marks a lane does not have asks for nothing; taking them away is one more frame
    asks.soon = [];
    setKfLaneMarks('nobody', null);
    expect(asks.soon).toEqual([]);
    setKfLaneMarksMany(new Map([...burst.keys()].map((k) => [k, null])));
    expect(asks.soon).toEqual(['kfLanes']);
    expect(kfUi.laneMarks.size).toBe(0);
  });

  /** The real frame loop with a KEYFRAMES drawer that counts its frames, after the first frame (a drawer registered). */
  function loop(): { drawn: () => number } {
    vi.spyOn(performance, 'now').mockImplementation(() => wall);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending = cb; return 1; });
    vi.stubGlobal('cancelAnimationFrame', () => { pending = null; });
    let drawn = 0;
    registerDrawer('kf', () => { drawn++; drawKf(canvas, 'dim'); });
    stop = startTick();
    frame();
    drawn = 0; asks.soon = []; asks.now = []; asks.dirty = 0;
    return { drawn: () => drawn };
  }

  it('marks and a full frame due in one tick draw the lanes once — the full frame draws them, whichever came first', () => {
    const { drawn } = loop();
    setKfLaneMarks('dim', { state: 'exact', ticks: new Float64Array([1, 2]) });
    markDirty();                                                        // (a key click, an edit, setKfRange in the same tick)
    frame();
    expect(drawn()).toBe(1);
    expect(asks.now).toEqual([]);                                       // (the lanes frame asked for was the full frame's)
    markDirty();
    setKfLaneMarks('hue', { state: 'exact', ticks: new Float64Array([3, 4]) });
    frame();
    expect(drawn()).toBe(2);
    frame();
    expect(drawn()).toBe(2);
    // marks set after a full frame are still drawn on the next one, by their own lanes frame
    setKfLaneMarks('dim', { state: 'estimate', ticks: new Float64Array([5, 6]) });
    frame();
    expect(drawn()).toBe(3);
    expect(asks.now).toEqual(['kf']);
  });

  it('marks set by a drawer after the full frame drew the lanes are drawn by their lanes frame in that same tick', () => {
    const { drawn } = loop();
    let once = true;
    registerDrawer('late', () => {                                      // (drawn after the lanes: drawers draw in order)
      if (once) { once = false; setKfLaneMarks('dim', { state: 'exact', ticks: new Float64Array([7, 8]) }); }
    });
    frame();                                                            // (registering a drawer draws everything once)
    expect(drawn()).toBe(2);                                            // the full frame, then the lanes frame for its marks
    expect(asks.now).toEqual(['kf']);
    registerDrawer('late', null);
  });

  it('a lane whose marks are set again as the same object — marked stale in place — gets its lanes frame', () => {
    const { drawn } = loop();
    const m: KfLaneMarks = { state: 'exact', ticks: new Float64Array([3, 4]), windows: [{ from: 10, to: 20 }] };
    setKfLaneMarks('dim', m);
    frame();
    expect(drawn()).toBe(1);
    expect(lanes.calls.some((c) => c.m === 'strokeRect' && c.dash.length)).toBe(false);
    lanes.reset();
    asks.soon = [];
    m.state = 'stale';
    setKfLaneMarks('dim', m);
    expect(asks.soon).toEqual(['kfLanes']);
    frame();
    expect(drawn()).toBe(2);
    const r = kfGeom(canvas)!.rows.find((row) => row.kind === 'track' && row.track.id === 'dim')!;
    expect(lanes.calls.some((c) => c.m === 'strokeRect' && c.stroke === '#ffb34d88' && c.dash.length && c.a[1] === r.top + 0.5)).toBe(true);   // drawn stale
    // setKfLaneMarksMany with the same objects again: one lanes frame for the burst
    const n = { state: 'exact', ticks: new Float64Array([9]) } as KfLaneMarks;
    setKfLaneMarks('hue', n);
    frame();
    asks.soon = [];
    setKfLaneMarksMany(new Map([['dim', m], ['hue', n]]));
    expect(asks.soon).toEqual(['kfLanes']);
    frame();
    expect(drawn()).toBe(4);
  });
});
