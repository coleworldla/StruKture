/**
 * 0.25.0 — the segment glyphs an expanded, selected KEYFRAMES lane draws (drawKf's drawSegmentDetail) now come from the
 * mode registry's face, modeUi.glyphOfMode, not drawKf's own object-literal table. What is drawn is what efcc896 (0.24.2)
 * drew — every named mode, a lane's default, a bend either way and a malformed string: the fillText calls below were
 * recorded from efcc896's drawKf on this very lane and are frozen here. The one deliberate difference: a mode spelled like
 * a member of Object.prototype ('constructor', 'toString') drew that member's source text there — now it draws nothing,
 * as a malformed mode does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// (drawKf gets the spy: modeUi is a leaf outside the import cycle, so the mock is simply the module every importer sees)
vi.mock('./modeUi', async (importOriginal) => {
  const real = await importOriginal<typeof import('./modeUi')>();
  return { ...real, glyphOfMode: vi.fn(real.glyphOfMode) };
});

import { drawKf, drawKfHover, kfUi, setKfCanvas, setKfHoverCanvas } from './drawKf';
import { E, setActiveSong, songDataFor, type KfPoint } from './state';
import { glyphOfMode } from './modeUi';
import type { Analysis } from './analysis';
import { useApp } from '@/store/app';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { useTransport } from './clock';

// ---------- a 2D context that records what is drawn ----------

interface Drawn { m: string; a: unknown[]; fill: unknown; font: unknown }
function recorder() {
  const calls: Drawn[] = [];
  const st: Record<string, unknown> = { fillStyle: '#000', strokeStyle: '#000', globalAlpha: 1, lineWidth: 1, font: '10px sans-serif' };
  const stack: Record<string, unknown>[] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get(_t, k) {
      if (typeof k !== 'string') return undefined;
      if (k in st) return st[k];
      if (k === 'measureText') return (t: string) => ({ width: String(t).length * 5 });
      if (k === 'getLineDash') return () => [];
      return (...a: unknown[]) => {
        if (k === 'save') stack.push({ ...st });
        else if (k === 'restore') { const s = stack.pop(); if (s) Object.assign(st, s); }
        calls.push({ m: k, a, fill: st.fillStyle, font: st.font });
        return k.startsWith('create') ? { addColorStop() {} } : undefined;
      };
    },
    set(_t, k, v) { if (typeof k === 'string') st[k] = v; return true; },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

const W = 400, H = 216;
function canvasWith(ctx: CanvasRenderingContext2D): HTMLCanvasElement {
  const c = document.createElement('canvas');
  vi.spyOn(c, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: W, height: H, right: W, bottom: H, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
  vi.spyOn(c, 'getContext').mockReturnValue(ctx as unknown as ReturnType<HTMLCanvasElement['getContext']>);
  return c;
}

/** 40 s at 120 BPM: 80 beats, 5 px a beat at FIT on a 400 px canvas — every 8-beat segment 40 px wide (a glyph from 36). */
function analysis(): Analysis {
  const f = new Float32Array(10).fill(0.5);
  return {
    dur: 40, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 80, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [], sections: [],
  } as Analysis;
}

/** One segment per mode: the five named ones, the lane's default (no mode), a bend each way and a malformed string. */
const KEYS: KfPoint[] = [
  [0, 0.2, 'linear'], [8, 0.8, 'smooth'], [16, 0.2, 'stepped'], [24, 0.8, 'easein'], [32, 0.2, 'easeout'],
  [40, 0.8], [48, 0.2, 'bend:0.4'], [56, 0.8, 'bend:-0.25'], [64, 0.2, 'foo'], [72, 0.8],
];
/** What efcc896's drawKf drew there: each segment's glyph, and where (recorded, then frozen). */
const EFCC896: [string, number, number][] = [
  ['╱', 4.199999999999999, 146.096],
  ['∿', 44.199999999999996, 63.248460799999975],
  ['⊓', 84.20000000000002, 166.4],
  ['◜', 124.2, 54.2578496],
  ['◝', 164.2, 115.79431040000006],
  ['╱', 204.20000000000002, 73.90399999999997],
  ['⌒', 244.2, 133.97532416],
  ['⌒', 284.2, 68.99246239999997],
  ['', 324.2, 146.09600000000003],
];

let lanes: ReturnType<typeof recorder>;
let canvas: HTMLCanvasElement;
const glyphs = (calls: Drawn[]) => calls.filter((c) => c.m === 'fillText' && c.font === '9px "Red Hat Mono",monospace' && c.fill === '#8a90a0').map((c) => c.a as [string, number, number]);
const spy = vi.mocked(glyphOfMode);

beforeEach(() => {
  songDataFor('kf-glyph').analysis = analysis();
  setActiveSong('kf-glyph');
  E.kfTracks = [{ id: 'g', name: 'Glyphs', addr: '', color: '#ff4d8f', smooth: false, keys: KEYS.map((k) => [...k] as KfPoint) }];
  songDataFor('kf-glyph').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('kf-glyph').paramGroups = E.paramGroups;
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.range = null; kfUi.rangePaint = null; kfUi.ghost = null; kfUi.laneMarks = new Map(); kfUi.hover = null; kfUi.readout = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'g', kfMenu: null, kfDraw: false });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false, sections: true } }, rev: s.rev + 1 }));
  setKfPrefs({ kfLayers: { waveform: false, hits: false, cues: false } });
  useTransport.setState({ loopA: null, loopB: null, loopOn: false });
  lanes = recorder();
  canvas = canvasWith(lanes.ctx);
  setKfCanvas(canvas);
  setKfHoverCanvas(null);
  spy.mockClear();
});
afterEach(() => {
  setKfCanvas(null); setKfHoverCanvas(null);
  kfUi.hover = null;
  vi.restoreAllMocks();
});

describe('the segment glyphs on an expanded, selected lane', () => {
  it('are efcc896\'s for every named mode, the default, a bend each way and a malformed string — drawn from glyphOfMode', () => {
    drawKf(canvas, 'g');
    expect(glyphs(lanes.calls)).toEqual(EFCC896);
    // each one asked of the registry's face, with the mode the segment plays (keyMode: the lane's default for none)
    expect(spy.mock.calls.map((c) => c[0])).toEqual(['linear', 'smooth', 'stepped', 'easein', 'easeout', 'linear', 'bend:0.4', 'bend:-0.25', 'foo']);
  });

  it('the hover layer draws a hovered segment\'s glyph the same way', () => {
    const hover = recorder();
    const layer = canvasWith(hover.ctx);
    setKfHoverCanvas(layer);
    drawKf(canvas, 'g');                                               // (the lanes' frame: the hover layer sizes the selected lane as it did)
    for (const si of [1, 6, 8]) {
      hover.calls.length = 0; spy.mockClear();
      kfUi.hover = { kind: 'segment', trId: 'g', key: E.kfTracks[0].keys[si], si };
      drawKfHover();
      expect(glyphs(hover.calls)).toEqual([EFCC896[si]]);
      expect(spy.mock.calls.map((c) => c[0])).toEqual([KEYS[si][2]]);
    }
  });

  it('an EASE segment draws ⌇ where its glyph goes, asked of the registry face with the very string (0.26.0)', () => {
    E.kfTracks[0].keys[1][2] = 'ease:1.25,0.8';
    E.kfTracks[0].keys[6][2] = 'ease:7,-2';                            // (a pair past the box: clamped, still an ease)
    E.kfTracks[0].keys[8][2] = 'ease:1,';                              // (malformed: no ease, no glyph)
    drawKf(canvas, 'g');
    const drawn = glyphs(lanes.calls);
    expect(drawn[1].slice(0, 2)).toEqual(['⌇', EFCC896[1][1]]);
    expect(drawn[6].slice(0, 2)).toEqual(['⌇', EFCC896[6][1]]);
    expect(drawn[8].slice(0, 2)).toEqual(['', EFCC896[8][1]]);
    expect(drawn.map(([t]) => t)).toEqual(['╱', '⌇', '⊓', '◜', '◝', '╱', '⌇', '⌒', '']);
    expect(spy.mock.calls.map((c) => c[0])).toEqual(['linear', 'ease:1.25,0.8', 'stepped', 'easein', 'easeout', 'linear', 'ease:7,-2', 'bend:-0.25', 'ease:1,']);
  });

  it('a mode spelled like an Object.prototype member draws nothing — efcc896 drew that member there', () => {
    E.kfTracks[0].keys[3][2] = 'constructor';
    E.kfTracks[0].keys[4][2] = 'toString';
    drawKf(canvas, 'g');
    const drawn = glyphs(lanes.calls);
    expect(drawn[3].slice(0, 2)).toEqual(['', EFCC896[3][1]]);
    expect(drawn[4].slice(0, 2)).toEqual(['', EFCC896[4][1]]);
    expect(drawn.every(([t]) => typeof t === 'string')).toBe(true);
  });
});
