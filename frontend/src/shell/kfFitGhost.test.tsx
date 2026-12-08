/**
 * 0.25.0 FIT & FILTER — the ghost of a FILTER over lanes on DIFFERENT stretches (the wave-2 review's C5). The ghost's
 * shared `spans` list is every lane's stretch; drawn for every edit, lane A was tinted and dashed inside lane B's stretch
 * as if its keys there would be refitted, though nothing changes on A there. Each ghost edit now carries its OWN spans
 * (KfGhost.edits[i].spans, an optional field — drawGhost falls back to the shared list without it), and KfFitBody hands
 * each lane its own stretch. Pinned here, through the body and a frame of the hover layer:
 *  - two lanes filtered on different stretches: one tint and one dashed path per lane, each inside its own stretch only;
 *  - the shared list still names every stretch (the contract's `spans`), and a ghost with no per-edit spans draws as before.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drawKfHover, kfGeom, kfUi, setKfCanvas, setKfHoverCanvas } from '@/engine/drawKf';
import { KfFitBody } from './KfFitBody';
import { allSongData, E, setActiveSong, songDataFor, type KfPoint, type KfTrack } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { clearHistory } from '@/engine/notes';
import { useApp } from '@/store/app';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { useTransport } from '@/engine/clock';

interface Drawn { m: string; a: unknown[]; fill: unknown; stroke: unknown; dash: number[] }
/** A 2D context that records every call with the fill, stroke and dash it was made under. */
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
  const f = new Float32Array(10).fill(0.5);
  return { dur: 100, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 200, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [] } as Analysis;
}
const r3 = (x: number) => Math.round(x * 1000) / 1000;
/** a gentle wave as straight keys every 1/8 beat over [a, a + 10): something a fit shortens */
const wave = (a: number): KfPoint[] => Array.from({ length: 80 }, (_, i): KfPoint => [r3(a + i / 8), r3(0.5 + 0.3 * Math.sin((a + i / 8) / 2)), 'linear']);
/** A lane with the wave over [a, a + 10) and a key of its own either side. */
const laneAt = (id: string, a: number): KfTrack => ({ id, name: id.toUpperCase(), addr: '', color: '#fff', smooth: false, keys: [[0, 0.2, 'linear'], ...wave(a), [199, 0.4]] });

const x = (b: number) => (b - E.kfOff) * (W * E.kfZoom) / 200;
/** The tints the ghost laid ([x, y, w, h]) and the x extent of each of its dashed cyan paths. */
function ghostDrawn(calls: Drawn[]): { tints: number[][]; paths: { x0: number; x1: number }[] } {
  const tints = calls.filter((c) => c.m === 'fillRect' && c.fill === '#7dd8ff14').map((c) => c.a as number[]);
  const paths: { x0: number; x1: number }[] = [];
  let xs: number[] = [];
  for (const c of calls) {
    if (c.m === 'beginPath') xs = [];
    else if (c.m === 'moveTo' || c.m === 'lineTo') xs.push(c.a[0] as number);
    else if (c.m === 'stroke' && c.stroke === '#7dd8ff' && c.dash.join() === '5,3') paths.push({ x0: Math.min(...xs), x1: Math.max(...xs) });
  }
  return { tints, paths };
}

let root: Root | undefined;
let host: HTMLDivElement | undefined;
let hover: ReturnType<typeof recorder>;
let lanesCanvas: HTMLCanvasElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  clearHistory();
  allSongData().clear();
  const d = songDataFor('fit-ghost');
  d.analysis = analysis();
  d.kfTracks = [laneAt('a', 10), laneAt('b', 100)];
  d.paramGroups = [];
  setActiveSong('fit-ghost');
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  useApp.setState({ ready: true, songs: [], kfSnap: true, kfSel: 'a', kfMenu: null, kfDraw: false });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  setKfPrefs({ kfFitTol: 0.005, kfLayers: { waveform: false, hits: false, cues: false } });
  useTransport.setState({ loopA: null, loopB: null, loopOn: false });
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.hover = null; kfUi.readout = null; kfUi.ghost = null; kfUi.rangePaint = null; kfUi.range = null;
  hover = recorder();
  lanesCanvas = canvasWith(recorder().ctx);
  setKfCanvas(lanesCanvas);
  setKfHoverCanvas(canvasWith(hover.ctx));
});
afterEach(() => {
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  setKfCanvas(null); setKfHoverCanvas(null);
  kfUi.ghost = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the FILTER ghost over lanes on different stretches', () => {
  it('draws each lane inside its own stretch only — no tint of A in the stretch of B, nor of B in the stretch of A', () => {
    const a = E.kfTracks[0], b = E.kfTracks[1];
    const keys = [...a.keys.slice(1, 81), ...b.keys.slice(1, 81)];
    host = document.createElement('div'); host.className = 'kfmenu'; document.body.appendChild(host); root = createRoot(host);
    act(() => { root!.render(<KfFitBody keys={keys} close={() => {}} />); });
    act(() => { vi.advanceTimersByTime(0); });                      // the first plan, at once
    const g = kfUi.ghost!;
    expect(g).not.toBeNull();
    // the contract's shared list still names every stretch; each edit carries its own
    expect(g.spans).toEqual([{ from: 10, to: 19.875 }, { from: 100, to: 109.875 }]);
    expect(g.edits.map((e) => [e.trId, e.spans])).toEqual([['a', [{ from: 10, to: 19.875 }]], ['b', [{ from: 100, to: 109.875 }]]]);
    hover.reset();
    drawKfHover();
    const { tints, paths } = ghostDrawn(hover.calls);
    const rows = kfGeom(lanesCanvas)!.rows;
    const rowTop = (id: string) => rows.find((r) => r.kind === 'track' && r.track.id === id)!.top;
    expect(tints).toHaveLength(2);
    expect(paths).toHaveLength(2);
    // one tint on each row, across that lane's own stretch and nothing else
    for (const [id, from, to] of [['a', 10, 19.875], ['b', 100, 109.875]] as const) {
      const mine = tints.filter((t) => t[1] === rowTop(id));
      expect(mine).toHaveLength(1);
      expect(mine[0][0]).toBeCloseTo(x(from), 9);
      expect(mine[0][0] + mine[0][2]).toBeCloseTo(x(to), 9);
    }
    expect(paths[0].x0).toBeCloseTo(x(10), 9);
    expect(paths[0].x1).toBeCloseTo(x(19.875), 9);
    expect(paths[1].x0).toBeCloseTo(x(100), 9);
    expect(paths[1].x1).toBeCloseTo(x(109.875), 9);
  });

  it('a ghost whose edits carry no spans of their own draws every edit in the shared list, as before', () => {
    kfUi.ghost = { edits: [{ trId: 'a', keys: [[0, 1], [200, 0]] }, { trId: 'b', keys: [[0, 0], [200, 1]] }], spans: [{ from: 20, to: 40 }, { from: 120, to: 140 }], label: '' };
    hover.reset();
    drawKfHover();
    const { tints, paths } = ghostDrawn(hover.calls);
    expect(tints).toHaveLength(4);
    expect(paths).toHaveLength(4);
    // one edit with its own span, one without: the first its own, the second the shared list
    kfUi.ghost = { edits: [{ trId: 'a', keys: [[0, 1], [200, 0]], spans: [{ from: 60, to: 70 }] }, { trId: 'b', keys: [[0, 0], [200, 1]] }], spans: [{ from: 20, to: 40 }], label: '' };
    hover.reset();
    drawKfHover();
    const mixed = ghostDrawn(hover.calls);
    expect(mixed.paths.map((p) => [p.x0, p.x1])).toEqual([[x(60), x(70)], [x(20), x(40)]]);
  });
});
