import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { currentWavePaint, drawLane, drawMini, drawWf, LANES, songWaveData } from './draw';
import { drawKfMusicStrip } from './kfMusic';
import { PEAK_ALPHA, waveCss } from './songWaveform';
import { drawStemRows, stemCurves, useStems } from './stems';
import { E, dropSongData, songDataFor } from './state';
import type { Analysis } from './analysis';
import { bandRgb, wavePaint } from './wavePaint';
import { defaultSettings, useSettings } from '@/settings/settings';

vi.mock('@/shell/uiScale', () => ({ uiZoom: () => 1 }));

/**
 * Every waveform of a song looks the same [0.68.0]: WAVEFORM, the timeline's lane (SHOTZ draws it too), the overview, the
 * KEYFRAMES strip and STEMS' MASTER draw one moment in one colour — the scheme's low, mid and high blended — as a translucent
 * peak around a solid core. (CUE LANES and the BPM editor: CueLanes.test.tsx, TempoEditorRenders.test.tsx; DECK VIEWER:
 * deckViewerDraw.test.ts.)
 */
interface Drawn { method: string; args: unknown[]; fill: unknown; alpha: number }
/** A canvas context that records every call; `scale` is what getTransform answers (css px → device px). */
function recorder(scale?: number) {
  const calls: Drawn[] = [];
  const state: Record<string, unknown> = { fillStyle: '#000', strokeStyle: '#000', font: '10px sans-serif', lineWidth: 1, globalAlpha: 1 };
  const stack: Record<string, unknown>[] = [];
  const ctx = new Proxy({}, {
    get(_t, key) {
      if (typeof key !== 'string') return undefined;
      if (key in state) return state[key];
      if (key === 'measureText') return (text: string) => ({ width: text.length * 6 });
      if (key === 'getTransform' && scale) return () => ({ a: scale, b: 0, c: 0, d: scale, e: 0, f: 0 });
      return (...args: unknown[]) => {
        calls.push({ method: key, args, fill: state.fillStyle, alpha: state.globalAlpha as number });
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
const TEAL = '#2dd4bf', PINK = '#ff4d8f';
const SECTIONS = [
  { start: 0, end: 50, e: 0.5, name: 'VERSE', color: TEAL },
  { start: 50, end: 100, e: 0.9, name: 'CHORUS', color: PINK },
];
const scheme = (name: string) => useSettings.getState().replace({ ...defaultSettings(), scheme: name });

const DUR = 100, SR = 1000, W = 200;
/** lows in the first third, mids in the second, highs in the last, over a floor of the others; loudness as it goes */
function analysis(): Analysis {
  const curve = (f: (t: number) => number) => Float32Array.from({ length: DUR * 30 }, (_, i) => f(i / 30));
  const third = (k: number) => curve((t) => (Math.floor((t / DUR) * 3) === k ? 1 : 0.15));
  const c = curve((t) => 0.3 + 0.6 * (t / DUR));
  return {
    dur: DUR, sr: SR, bpm: 120, beatDur: 0.5, totalBeats: 200, beats: [], downbeats: [],
    C: { full: c, low: third(0), bass: third(0), mid: third(1), high: third(2), pitch: c, energy: c, brightness: c, vocal: c, density: c },
    wpk: Float32Array.from({ length: 1600 }, (_, i) => 0.4 + 0.6 * (i / 1600)), pitchData: c, flux: c, events: { KICK: [], SNARE: [], HAT: [] },
    allEvents: [], sections: SECTIONS.map((s) => ({ ...s })), bassNotes: [],
  } satisfies Analysis;
}
const samples = Float32Array.from({ length: DUR * SR }, (_, i) => Math.sin(i * 0.7) * (0.4 + 0.6 * (i / (DUR * SR))));
const buffer = { sampleRate: SR, length: samples.length, numberOfChannels: 1, duration: DUR, getChannelData: () => samples } as unknown as AudioBuffer;

beforeEach(() => {
  E.A = analysis(); E.songId = 'wave-colours'; E.cues = [];
  songDataFor(E.songId).buffer = buffer;
  useStems.setState({ solo: null, solos: [], mutes: [], job: null });
  vi.stubGlobal('OffscreenCanvas', undefined);                           // the KEYFRAMES strip straight into its panel
});
afterEach(() => { dropSongData('wave-colours'); E.A = null; E.songId = null; useSettings.getState().replace(defaultSettings()); vi.unstubAllGlobals(); });

const waveLane = LANES.find((l) => l.name === 'WAVEFORM')!;
/** the whole song across W px, by each panel's own drawer */
const PANELS: Record<string, (x: CanvasRenderingContext2D) => void> = {
  WAVEFORM: (x) => drawWf(fakeCanvas(x, W, 160), buffer, 1),
  'the timeline, SHOTZ': (x) => drawLane(x, W, waveLane, 0, 64, 0, DUR),
  'the overview': (x) => drawMini(fakeCanvas(x, W, 36)),
  KEYFRAMES: (x) => drawKfMusicStrip(x, 0, 28, { w: W, fromBeat: 0, pxPerBeat: 1, dpr: 1 }, { A: E.A!, wave: songWaveData(E.A!, songDataFor('wave-colours').buffer), cues: [], paint: currentWavePaint() }, { waveform: true, hits: false, cues: false }),
  "STEMS' MASTER": (x) => drawStemRows((name) => (name === 'MASTER' ? fakeCanvas(x, W, 44) : null)),
};
interface Column { fill: unknown; h: number }
/** a panel's waveform: its columns' peak and core, by column */
function waveform(calls: Drawn[]): { peak: Map<number, Column>; core: Map<number, Column> } {
  // a column is two bars: its peak, then its core over it
  const at = calls.flatMap((c, i) => (c.method === 'fillRect' && c.alpha === PEAK_ALPHA ? [i] : []));
  const by = (list: Drawn[]) => new Map(list.map((c) => [Math.round(c.args[0] as number), { fill: c.fill, h: c.args[3] as number }]));
  return { peak: by(at.map((i) => calls[i])), core: by(at.map((i) => calls.slice(i + 1).find((c) => c.method === 'fillRect' && c.alpha === 1)!)) };
}
const drawn = (name: string) => { const r = recorder(); PANELS[name](r.ctx); return waveform(r.calls); };

describe.each(['Rekordbox Classic', 'Ice', 'Heat', 'Sections'])('every panel, %s', (name) => {
  it.each(Object.keys(PANELS))('%s: a peak and a core a column, each the blend of its lows, mids and highs', (panel) => {
    scheme(name);
    const { peak, core } = drawn(panel), paint = wavePaint(name, SECTIONS);
    expect(peak.size).toBe(W); expect(core.size).toBe(W);
    for (const [px, t, lo, md, hi] of [[20, 10, 1.5, 0.15, 0.15], [90, 45, 0.225, 1, 0.15], [180, 90, 0.225, 0.15, 1]]) {
      expect(peak.get(px)!.fill).toBe(waveCss(...bandRgb(paint, t, lo, md, hi)));
      expect(core.get(px)!.fill).toBe(peak.get(px)!.fill);
      expect(core.get(px)!.h).toBeLessThanOrEqual(peak.get(px)!.h);
    }
    // lows, mids and highs are three colours, not one
    expect(new Set([20, 90, 180].map((px) => peak.get(px)!.fill)).size).toBe(3);
  });

  it('they are the same waveform, whatever the height: colour for colour, in proportion', () => {
    scheme(name);
    const all = Object.keys(PANELS).map(drawn), one = all[0];
    const full = (w: ReturnType<typeof drawn>) => Math.max(...[...w.peak.values()].map((c) => c.h));
    for (const w of all.slice(1)) for (let px = 0; px < W; px++) {
      expect(w.peak.get(px)!.fill).toBe(one.peak.get(px)!.fill);
      expect(w.peak.get(px)!.h / full(w)).toBeCloseTo(one.peak.get(px)!.h / full(one), 5);
      expect(w.core.get(px)!.h / full(w)).toBeCloseTo(one.core.get(px)!.h / full(one), 5);
    }
  });
});

it('the audio let go (Songs kept decoded): the same colours, about the same size', () => {
  const before = drawn('the timeline, SHOTZ');
  songDataFor('wave-colours').buffer = null;
  const after = drawn('the timeline, SHOTZ');
  for (let px = 0; px < W; px++) {
    expect(after.peak.get(px)!.fill).toBe(before.peak.get(px)!.fill);
    expect(Math.abs(after.peak.get(px)!.h / before.peak.get(px)!.h - 1)).toBeLessThan(0.1);
  }
});

it('a column a device pixel, edge to edge, so no faint seam shows between two', () => {
  const r = recorder(1.875);                                             // a 1.5× display at 125 % UI scale
  drawLane(r.ctx, W, waveLane, 0, 64, 0, DUR);
  const xs = r.calls.filter((c) => c.method === 'fillRect' && c.alpha === PEAK_ALPHA).map((c) => c.args as number[]);
  expect(xs).toHaveLength(W * 1.875);
  for (const [x, , w] of xs) { expect(x * 1.875).toBeCloseTo(Math.round(x * 1.875), 6); expect(w * 1.875).toBeCloseTo(1, 9); }
});

describe('STEMS: a stem is shaded by what it holds of the song', () => {
  const tone = (hz: number, level: number) => Float32Array.from({ length: 10 * 8000 }, (_, i) => level * Math.sin((2 * Math.PI * hz * i) / 8000));
  const audio = (d: Float32Array) => ({ sampleRate: 8000, length: d.length, duration: 10, numberOfChannels: 1, getChannelData: () => d }) as unknown as AudioBuffer;

  it('the bass reads low, the voice mid, the hats high — a peak around a core like every other row', () => {
    scheme('Rekordbox Classic');
    E.A = { ...analysis(), dur: 10 };
    const parts = { drums: tone(3600, 0.3), bass: tone(60, 0.8), vocals: tone(700, 0.5), other: tone(700, 0.1) };
    const each = <T,>(f: (d: Float32Array, k: string) => T) => Object.fromEntries(Object.entries(parts).map(([k, d]) => [k, f(d, k)])) as Record<string, T>;
    songDataFor('wave-colours').stems = { jobId: 'j', dir: '/s', backend: 'Demucs', model: 'htdemucs', files: each((_, k) => ({ path: `/s/${k}.wav` })), buffers: each(audio), curves: each((d) => stemCurves(d, 8000)) };
    const at = (row: string) => { const r = recorder(); drawStemRows((n) => (n === row ? fakeCanvas(r.ctx, W, 44) : null)); return waveform(r.calls); };
    const rgb = (row: string) => (/(\d+),(\d+),(\d+)/.exec(String(at(row).core.get(100)!.fill)) ?? []).slice(1).map(Number);
    const nearest = (c: number[]) => { const d = [[40, 120, 255], [235, 170, 70], [240, 245, 255]].map((s) => Math.hypot(...s.map((v, i) => v - c[i]))); return ['low', 'mid', 'high'][d.indexOf(Math.min(...d))]; };
    expect(['BASS', 'VOCALS', 'DRUMS'].map((row) => nearest(rgb(row)))).toEqual(['low', 'mid', 'high']);
    expect(at('BASS').peak.size).toBe(W);
    expect(at('OTHER').peak.get(100)!.h).toBeLessThan(at('BASS').peak.get(100)!.h / 4);      // one scale for them all
  });
});
