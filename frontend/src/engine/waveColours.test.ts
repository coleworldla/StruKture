import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drawLane, drawMini, drawWf, LANES } from './draw';
import { E, dropSongData, songDataFor } from './state';
import type { Analysis } from './analysis';
import { bandRgb, solidRgb, wavePaint, type Rgb } from './wavePaint';
import { defaultSettings, useSettings } from '@/settings/settings';

vi.mock('@/shell/uiScale', () => ({ uiZoom: () => 1 }));

/**
 * Waveform colours [0.62.1]: Settings › LOOK › Waveform colour scheme colours WAVEFORM, the timeline's WAVEFORM lane
 * and the overview, brighter than before; SECTIONS paints each stretch in its section's colour.
 */
interface Drawn { method: string; args: unknown[]; fill: unknown; stroke: unknown }
/** A canvas context that records every call; `transform` is what getTransform answers (css px → device px). */
function recorder(transform?: { a: number; e: number }) {
  const calls: Drawn[] = [];
  const state: Record<string, unknown> = { fillStyle: '#000', strokeStyle: '#000', font: '10px sans-serif', lineWidth: 1 };
  const stack: Record<string, unknown>[] = [];
  const ctx = new Proxy({}, {
    get(_t, key) {
      if (typeof key !== 'string') return undefined;
      if (key in state) return state[key];
      if (key === 'measureText') return (text: string) => ({ width: text.length * 6 });
      if (key === 'getTransform' && transform) return () => ({ a: transform.a, b: 0, c: 0, d: transform.a, e: transform.e, f: 0 });
      return (...args: unknown[]) => {
        calls.push({ method: key, args, fill: state.fillStyle, stroke: state.strokeStyle });
        if (key === 'save') stack.push({ ...state });
        if (key === 'restore') Object.assign(state, stack.pop());
      };
    },
    set(_t, key, value) { state[String(key)] = value; return true; },
  }) as CanvasRenderingContext2D;
  return { calls, ctx };
}
function fakeCanvas(ctx: CanvasRenderingContext2D, w: number, h: number): HTMLCanvasElement {
  return { getBoundingClientRect: () => ({ width: w, height: h }), style: { height: '' }, width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement;
}
/** The rgb of a css colour the drawers set (rgb() / rgba()), and its alpha; null for anything else. */
function parse(css: unknown): { rgb: Rgb; a: number } | null {
  const m = /^rgba?\((\d+),(\d+),(\d+)(?:,([\d.]+))?\)$/.exec(String(css));
  return m ? { rgb: [Number(m[1]), Number(m[2]), Number(m[3])], a: m[4] == null ? 1 : Number(m[4]) } : null;
}
const hex = (h: string): Rgb => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const TEAL = '#2dd4bf', PINK = '#ff4d8f';
const SECTIONS = [
  { start: 0, end: 50, e: 0.5, name: 'VERSE', color: TEAL },
  { start: 50, end: 100, e: 0.9, name: 'CHORUS', color: PINK },
];
const scheme = (name: string) => useSettings.getState().replace({ ...defaultSettings(), scheme: name });

beforeEach(() => {
  const c = Float32Array.from({ length: 101 }, (_, i) => 0.2 + (i / 100) * 0.6);
  E.A = {
    dur: 100, sr: 1000, bpm: 120, beatDur: 0.5, totalBeats: 200,
    beats: [], downbeats: [],
    C: { full: c, low: c, bass: c, mid: c, high: c, pitch: c, energy: c, brightness: c, vocal: c, density: c },
    wpk: c, pitchData: c, flux: c, events: { KICK: [], SNARE: [], HAT: [] },
    allEvents: [], sections: SECTIONS.map((s) => ({ ...s })), bassNotes: [],
  } satisfies Analysis;
  E.songId = 'wave-colours'; E.cues = [];
  songDataFor(E.songId).buffer = null;
});
afterEach(() => { dropSongData('wave-colours'); E.A = null; E.songId = null; useSettings.getState().replace(defaultSettings()); });

const waveLane = LANES.find((l) => l.name === 'WAVEFORM')!;

describe('the timeline\'s WAVEFORM lane', () => {
  it('a named scheme fills the lane in its solid colour, brighter than the old grey', () => {
    scheme('Ice');
    const r = recorder();
    drawLane(r.ctx, 100, waveLane, 0, 64, 0, 100);
    const fills = r.calls.filter((c) => c.method === 'fill').map((c) => parse(c.fill));
    expect(fills.length).toBeGreaterThan(0);
    for (const f of fills) {
      expect(f?.rgb).toEqual(solidRgb(wavePaint('Ice', []), 0));
      expect(f!.a).toBeGreaterThanOrEqual(0.8);
    }
  });

  it('SECTIONS fills each section\'s stretch in its colour, clipped to it', () => {
    scheme('Sections');
    const r = recorder();
    drawLane(r.ctx, 100, waveLane, 0, 64, 0, 100);
    const fills = r.calls.filter((c) => c.method === 'fill').map((c) => parse(c.fill)?.rgb);
    expect(fills).toEqual([hex(TEAL), hex(PINK)]);
    const clips = r.calls.filter((c) => c.method === 'rect').map((c) => [c.args[0], c.args[2]]);
    expect(clips).toEqual([[0, 50], [50, 50]]);
  });

  it('SECTIONS: two stretches meet on a whole device pixel, so no faint seam shows where they join', () => {
    scheme('Sections');
    E.A!.sections[0].end = 50.3; E.A!.sections[1].start = 50.3;
    const r = recorder({ a: 1.875, e: 0 });                              // a 1.5× display at 125 % UI scale
    drawLane(r.ctx, 100, waveLane, 0, 64, 0, 100);
    const rects = r.calls.filter((c) => c.method === 'rect').map((c) => [c.args[0] as number, (c.args[0] as number) + (c.args[2] as number)]);
    expect(rects).toHaveLength(2);
    const [[left, join], [join2, right]] = rects;
    expect(left).toBe(0);
    expect(right).toBe(100);
    expect(join2).toBeCloseTo(join, 9);
    expect(Math.abs(join * 1.875 - Math.round(join * 1.875))).toBeLessThan(1e-9);
    expect(Math.abs(join - 50.3)).toBeLessThanOrEqual(0.5 / 1.875 + 1e-9);   // at most half a device pixel from the edge
  });

  it('SECTIONS: the silhouette is built once a frame and filled once a section', () => {
    const built: { lines: number }[] = [];
    vi.stubGlobal('Path2D', class { lines = 0; constructor() { built.push(this); } moveTo() {} lineTo() { this.lines++; } closePath() {} });
    try {
      scheme('Sections');
      const r = recorder();
      drawLane(r.ctx, 100, waveLane, 0, 64, 0, 100);
      expect(built).toHaveLength(1);
      expect(built[0].lines).toBeGreaterThan(100);
      expect(r.calls.filter((c) => c.method === 'fill').map((c) => c.args[0])).toEqual([built[0], built[0]]);
      expect(r.calls.filter((c) => c.method === 'stroke' && c.args[0] === built[0])).toHaveLength(2);
    } finally { vi.unstubAllGlobals(); }
  });

  it('a view inside one section is one stretch', () => {
    scheme('Sections');
    const r = recorder();
    drawLane(r.ctx, 100, waveLane, 0, 64, 60, 20);
    expect(r.calls.filter((c) => c.method === 'fill').map((c) => parse(c.fill)?.rgb)).toEqual([hex(PINK)]);
  });
});

describe('the overview', () => {
  const bars = (calls: Drawn[]) => calls.filter((c) => c.method === 'fillRect' && parse(c.fill));

  it('draws its bars in the scheme\'s solid colour, not the old grey', () => {
    scheme('Heat');
    const r = recorder();
    drawMini(fakeCanvas(r.ctx, 100, 36));
    const drawn = bars(r.calls);
    expect(drawn.length).toBeGreaterThanOrEqual(100);
    for (const b of drawn) expect(parse(b.fill)?.rgb).toEqual(solidRgb(wavePaint('Heat', []), 0));
  });

  it('SECTIONS: each bar in its section\'s colour', () => {
    scheme('Sections');
    const r = recorder();
    drawMini(fakeCanvas(r.ctx, 100, 36));
    const at = (px: number) => parse(bars(r.calls).find((c) => c.args[0] === px)?.fill)?.rgb;
    expect(at(10)).toEqual(hex(TEAL));
    expect(at(80)).toEqual(hex(PINK));
  });
});

describe('the WAVEFORM panel', () => {
  const buffer = { sampleRate: 1000, length: 100_000, getChannelData: () => Float32Array.from({ length: 100_000 }, (_, i) => Math.sin(i / 7) * 0.8) } as unknown as AudioBuffer;
  const columns = (calls: Drawn[]) => calls.filter((c) => c.method === 'fillRect' && parse(c.fill));

  it('keeps the low / mid / high blend of a named scheme, with a brighter peak around the core', () => {
    scheme('Rekordbox Classic');
    const r = recorder();
    drawWf(fakeCanvas(r.ctx, 100, 120), buffer, 1, false);
    const cols = columns(r.calls);
    const core = cols.filter((c) => parse(c.fill)!.a === 1);
    const peak = cols.filter((c) => parse(c.fill)!.a < 1);
    expect(core.length).toBeGreaterThan(90);
    expect(peak.length).toBeGreaterThan(90);
    // every band reads the same curve here, so each column holds low : mid : high = 1.5 : 1 : 1 (bass counts half)
    for (const c of core) expect(parse(c.fill)!.rgb).toEqual(bandRgb(wavePaint('Rekordbox Classic', []), 0, 1.5, 1, 1));
    for (const c of peak) expect(parse(c.fill)!.a).toBeGreaterThanOrEqual(0.6);
  });

  it('SECTIONS: the columns of each section shade its own colour', () => {
    scheme('Sections');
    const r = recorder();
    drawWf(fakeCanvas(r.ctx, 100, 120), buffer, 1, false);
    const paint = wavePaint('Sections', SECTIONS);
    const coreAt = (px: number) => parse(columns(r.calls).find((c) => c.args[0] === px && parse(c.fill)!.a === 1)?.fill)?.rgb;
    expect(coreAt(10)).toEqual(bandRgb(paint, 10, 1.5, 1, 1));
    expect(coreAt(80)).toEqual(bandRgb(paint, 80, 1.5, 1, 1));
    expect(coreAt(10)).not.toEqual(coreAt(80));
  });
});
