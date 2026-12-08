/**
 * 0.25.0 — the ghost: what an edit under way would write (REPEAT, LOOP, FILTER, a paste into a range), drawn before it is
 * written. It is multi-lane and multi-span, lives on the HOVER layer — showing it repaints that layer alone on the next
 * frame, never the lanes nor every canvas of the app — and is drawn only inside its spans with a cursor that starts at
 * each span, so a 4-beat span on a 200k-key lane costs its px and its keys, never the lane. A lane EXPAND hides draws
 * nothing. It is not the hover: letting go of the hover keeps it, and every frame of the lanes paints it again. A range
 * being painted is drawn dashed on the same layer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// (drawKf first: the engine's modules load from it, so the tick module it asks for is the mock below)
import { drawKf, drawKfHover, kfGeom, kfUi, setKfCanvas, setKfHoverCanvas, showKfGhost, type KfGhost } from './drawKf';
import { E, setActiveSong, songDataFor, type KfPoint } from './state';
import type { Analysis } from './analysis';
import { useApp } from '@/store/app';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { useTransport } from './clock';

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

interface Drawn { m: string; a: unknown[]; fill: unknown; stroke: unknown; dash: number[] }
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
      return (...a: unknown[]) => {
        if (k === 'save') stack.push([{ ...st }, dash]);
        else if (k === 'restore') { const s = stack.pop(); if (s) { Object.assign(st, s[0]); dash = s[1]; } }
        else if (k === 'setLineDash') dash = [...(a[0] as number[])];
        calls.push({ m: k, a, fill: st.fillStyle, stroke: st.strokeStyle, dash });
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

function analysis(): Analysis {
  const f = new Float32Array(1500).fill(0.5);
  return { dur: 100, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 200, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [{ start: 0, end: 100, name: 'Verse', color: '#abcdef', e: 0.5 }] } as Analysis;
}

let lanes: ReturnType<typeof recorder>;
let hover: ReturnType<typeof recorder>;
let canvas: HTMLCanvasElement;
/** 200,000 keys, one every 1/1000 beat over the song, a saw of value */
function bigLane(): KfPoint[] {
  const keys: KfPoint[] = [];
  for (let i = 0; i < 200_000; i++) keys.push([i / 1000, (i % 1000) / 1000, 'linear']);
  return keys;
}
const x = (b: number) => (b - E.kfOff) * (W * E.kfZoom) / 200;
/** the ghost's strokes: its dashed cyan paths, each with the points it was drawn through */
function ghostPaths(calls: Drawn[]): { x: number; y: number }[][] {
  const out: { x: number; y: number }[][] = [];
  let pts: { x: number; y: number }[] = [];
  for (const c of calls) {
    if (c.m === 'beginPath') pts = [];
    else if (c.m === 'moveTo' || c.m === 'lineTo') pts.push({ x: c.a[0] as number, y: c.a[1] as number });
    else if (c.m === 'stroke' && c.stroke === '#7dd8ff' && c.dash.join() === '5,3') out.push(pts);
  }
  return out;
}

beforeEach(() => {
  songDataFor('kf-ghost').analysis = analysis();
  setActiveSong('kf-ghost');
  E.kfTracks = [
    { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[8, 0.2, 'linear'], [16, 0.8, 'linear'], [24, 0.4]] },
    { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: true, keys: [[4, 0.1, 'linear'], [12, 0.9]] },
  ];
  E.paramGroups = [];
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.hover = null; kfUi.readout = null; kfUi.ghost = null; kfUi.rangePaint = null; kfUi.range = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfMenu: null, kfDraw: false });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  setKfPrefs({ kfLayers: { waveform: false, hits: false, cues: false } });
  useTransport.setState({ loopA: null, loopB: null, loopOn: false });
  lanes = recorder(); hover = recorder();
  canvas = canvasWith(lanes.ctx);
  setKfCanvas(canvas);
  setKfHoverCanvas(canvasWith(hover.ctx));
  asks.soon = []; asks.now = []; asks.dirty = 0;
});
afterEach(() => {
  setKfCanvas(null); setKfHoverCanvas(null);
  kfUi.ghost = null; kfUi.rangePaint = null;
  vi.restoreAllMocks();
});

const ghostOf = (keys: KfPoint[], spans: { from: number; to: number }[], trId = 'dim'): KfGhost => ({ edits: [{ trId, keys }], spans, label: 'REPEAT · CHORUS ×4' });

describe('the ghost of an edit under way', () => {
  it('showKfGhost asks for the hover layer only — never the lanes, never every canvas', () => {
    showKfGhost(ghostOf([[0, 1], [200, 0]], [{ from: 20, to: 40 }]));
    expect(asks.soon).toEqual(['kfHover']);
    expect(asks.now).toEqual([]);
    expect(asks.dirty).toBe(0);
    expect(kfUi.ghost?.label).toBe('REPEAT · CHORUS ×4');
  });

  it('on a 200k-key lane a 4-beat span draws at most (canvas px + keys in the span + 4) points, all inside the span', () => {
    const keys = bigLane();
    const inSpan = (a: number, b: number) => keys.filter((k) => k[0] >= a && k[0] <= b).length;
    for (const [zoom, off] of [[1, 0], [50, 100]] as const) {
      E.kfZoom = zoom; E.kfOff = off;
      kfUi.ghost = ghostOf(keys, [{ from: 100, to: 104 }]);
      hover.reset();
      drawKfHover();
      const paths = ghostPaths(hover.calls);
      expect(paths).toHaveLength(1);
      const pts = paths[0];
      expect(pts.length).toBeGreaterThan(1);
      expect(pts.length).toBeLessThanOrEqual(W + inSpan(100, 104) + 4);
      const xa = Math.max(0, x(100)), xb = Math.min(W, x(104));
      for (const p of pts) { expect(p.x).toBeGreaterThanOrEqual(xa - 1e-9); expect(p.x).toBeLessThanOrEqual(xb + 1e-9); }
      // the tint: the span on the lane's row
      const row = kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === 'dim')!;
      expect(hover.calls.find((c) => c.m === 'fillRect' && c.fill === '#7dd8ff14')?.a).toEqual([xa, row.top, xb - xa, row.h]);
      expect(hover.calls.some((c) => c.m === 'fillText' && c.a[0] === 'REPEAT · CHORUS ×4')).toBe(true);
    }
  });

  it('draws the lane as it would be: at a key of the span its drawn y is the key\'s', () => {
    const keys: KfPoint[] = [[0, 0, 'linear'], [100, 0, 'linear'], [102, 1, 'linear'], [104, 0]];
    E.kfZoom = 50; E.kfOff = 100;                                      // beats 100–104 fill the canvas: 100 px a beat
    kfUi.ghost = ghostOf(keys, [{ from: 100, to: 104 }]);
    hover.reset();
    drawKfHover();
    const row = kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === 'dim')!;
    const yOf = (v: number) => row.top + 6 + (1 - v) * (row.h - 12);
    const pts = ghostPaths(hover.calls)[0];
    expect(pts.find((p) => p.x === 200)?.y).toBeCloseTo(yOf(1), 9);   // beat 102
    expect(pts[0].y).toBeCloseTo(yOf(0), 9);
  });

  it('several spans on several lanes: a tint and a path per span, each inside its span', () => {
    kfUi.ghost = { edits: [{ trId: 'dim', keys: [[0, 1], [200, 0]] }, { trId: 'hue', keys: [[0, 0], [200, 1]] }], spans: [{ from: 20, to: 40 }, { from: 120, to: 140 }], label: '' };
    hover.reset();
    drawKfHover();
    const paths = ghostPaths(hover.calls);
    expect(paths).toHaveLength(4);
    for (const [i, [a, b]] of [[20, 40], [120, 140], [20, 40], [120, 140]].entries()) {
      expect(Math.min(...paths[i].map((p) => p.x))).toBeCloseTo(x(a), 9);
      expect(Math.max(...paths[i].map((p) => p.x))).toBeCloseTo(x(b), 9);
    }
    expect(hover.calls.filter((c) => c.m === 'fillRect' && c.fill === '#7dd8ff14')).toHaveLength(4);
  });

  it('an edit for a lane EXPAND hides draws nothing', () => {
    E.kfSolo = 'hue';
    kfUi.ghost = ghostOf([[0, 1], [200, 0]], [{ from: 20, to: 40 }], 'dim');
    hover.reset();
    drawKfHover();
    expect(ghostPaths(hover.calls)).toHaveLength(0);
    expect(hover.calls.some((c) => c.m === 'fillRect' && c.fill === '#7dd8ff14')).toBe(false);
    expect(hover.calls.some((c) => c.m === 'fillText')).toBe(false);   // (nor its label)
  });

  it('survives the hover being let go, and every frame of the lanes paints it again — on the hover layer, never in the lanes', () => {
    showKfGhost(ghostOf([[0, 1], [200, 0]], [{ from: 20, to: 40 }]));
    kfUi.hover = { kind: 'lane', trId: 'dim', ghost: { beat: 30, value: 0.5 } };
    hover.reset();
    drawKfHover();
    expect(ghostPaths(hover.calls)).toHaveLength(1);
    kfUi.hover = null; kfUi.readout = null;                              // the pointer leaves: the hover goes, the layer repaints
    hover.reset();
    drawKfHover();
    expect(ghostPaths(hover.calls)).toHaveLength(1);
    expect(kfUi.ghost).not.toBeNull();
    hover.reset(); lanes.reset();
    drawKf(canvas, 'dim');                                              // a frame of the lanes
    expect(hover.calls.some((c) => c.m === 'clearRect')).toBe(true);
    expect(ghostPaths(hover.calls)).toHaveLength(1);
    expect(ghostPaths(lanes.calls)).toHaveLength(0);
  });

  it('showKfGhost(null) takes it away: one hover frame, and nothing of it drawn', () => {
    showKfGhost(ghostOf([[0, 1], [200, 0]], [{ from: 20, to: 40 }]));
    asks.soon = [];
    showKfGhost(null);
    expect(kfUi.ghost).toBeNull();
    expect(asks.soon).toEqual(['kfHover']);
    expect(asks.dirty).toBe(0);
    hover.reset();
    drawKfHover();
    expect(ghostPaths(hover.calls)).toHaveLength(0);
    expect(hover.calls.some((c) => c.m === 'fillRect' && c.fill === '#7dd8ff14')).toBe(false);
    asks.soon = [];
    showKfGhost(null);                                                  // (none to take away: nothing asked)
    expect(asks.soon).toEqual([]);
  });
});

describe('a range being painted', () => {
  it('is drawn dashed on the hover layer, the whole height under the BPM strip, whichever way it was dragged', () => {
    kfUi.rangePaint = { b0: 40, b1: 20, free: false };
    hover.reset();
    drawKfHover();
    const outline = hover.calls.find((c) => c.m === 'strokeRect' && c.stroke === '#7dd8ff');
    expect(outline?.dash).toEqual([4, 3]);
    expect(outline?.a).toEqual([Math.round(x(20)) + 0.5, 0.5, Math.round(x(40) - x(20)), H - 1]);
    expect(hover.calls.find((c) => c.m === 'fillRect' && c.fill === '#7dd8ff0f')?.a).toEqual([x(20), 0, x(40) - x(20), H]);
    kfUi.rangePaint = null;
    hover.reset();
    drawKfHover();
    expect(hover.calls.some((c) => c.m === 'strokeRect')).toBe(false);
  });

  it('a Shift press still inside its dead zone (pending) is held but draws nothing — no tint, no outline', () => {
    kfUi.rangePaint = { b0: 40, b1: 40, free: false, pending: true };
    hover.reset();
    drawKfHover();
    expect(hover.calls.some((c) => c.m === 'strokeRect' || (c.m === 'fillRect' && c.fill === '#7dd8ff0f'))).toBe(false);
    kfUi.rangePaint = { b0: 40, b1: 20, free: false };                  // (past the zone: drawn)
    hover.reset();
    drawKfHover();
    expect(hover.calls.some((c) => c.m === 'strokeRect' && c.stroke === '#7dd8ff')).toBe(true);
    kfUi.rangePaint = null;
  });
});
