/**
 * 0.24.0 — the music under KEYFRAMES' lanes (engine/kfMusic.ts): the waveform, the K / S / H hits and the cues,
 * drawn tempo-warped on the lanes' beat axis. The hits' beats are worked out once per analysis and tempo map; the
 * waveform is drawn once into an offscreen canvas and blitted while nothing it was drawn from changes, so a key
 * drag frame re-reads no sample; with no offscreen 2D context (jsdom) it draws straight into the panel's context;
 * an evicted buffer falls back to the analysis peaks at the same size; nothing here ever throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { peaks, type AnEvent, type Analysis, type EventKind } from './analysis';
import { applyTempoMap, secondsToBeat, type TempoRange } from './tempoMap';
import { sampleRangeExtrema } from './tempoViewport';
import type { Cue } from './state';
import { rgbCss, solidRgb, wavePaint, type WavePaint } from './wavePaint';

type KfMusic = typeof import('./kfMusic');
let M: KfMusic;
// the module remembers its one offscreen canvas (and an environment without one): every test starts from a fresh copy
beforeEach(async () => { vi.resetModules(); M = await import('./kfMusic'); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const ev = (t: number, intensity = 1): AnEvent => ({ t, dur: 0.05, intensity, curve: [] });

/** A `dur`-second song at 120 BPM (beatDur 0.5), optionally with its own peaks, hits and tempo map. */
function analysis(dur: number, o: { wpk?: Float32Array; events?: Partial<Record<EventKind, AnEvent[]>>; map?: TempoRange[] } = {}): Analysis {
  const f = new Float32Array(Math.ceil(dur * 30)).fill(0.5);
  const A = {
    dur, sr: 8000, bpm: 120, beatDur: 0.5, totalBeats: dur * 2, beats: [], downbeats: [],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: o.wpk ?? new Float32Array(1600).fill(0.5), pitchData: f,
    events: { KICK: [], SNARE: [], HAT: [], ...o.events }, allEvents: [], bassNotes: [], sections: [],
  } as unknown as Analysis;
  if (o.map) applyTempoMap(A, o.map);
  return A;
}

const cue = (t: number, name: string, dept = 'lighting'): Cue => ({ id: `c${t}`, t, name, dept, notes: '' });

type Call = { fn: string; args: unknown[]; fillStyle: unknown; globalAlpha: unknown };
/** A 2D context that records every call with the fill style and alpha it was made under. */
function recorder() {
  const calls: Call[] = [];
  const state: Record<string, unknown> = { fillStyle: '#000000', globalAlpha: 1, font: '' };
  const ctx = new Proxy(state, {
    get: (t, k) => (typeof k === 'string' && k in t ? t[k] : (...args: unknown[]) => { calls.push({ fn: String(k), args, fillStyle: t.fillStyle, globalAlpha: t.globalAlpha }); }),
    set: (t, k, v) => { t[String(k)] = v; return true; },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

/** gridEditors.test.ts' context: every method a no-op, nothing recorded. */
function noopContext(): CanvasRenderingContext2D {
  const properties: Record<string, unknown> = { measureText: () => ({ width: 0 }) };
  return new Proxy(properties, { get: (target, key) => target[String(key)] ?? (() => {}) }) as unknown as CanvasRenderingContext2D;
}

/** Samples whose index reads are counted. */
function counting(s: Float32Array) {
  const n = { reads: 0 };
  const samples = new Proxy(s, {
    get: (t, k) => {
      if (typeof k === 'string' && /^\d+$/.test(k)) n.reads++;
      const v = (t as unknown as Record<PropertyKey, unknown>)[k];
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
  return { samples: samples as Float32Array, n };
}

/** A stand-in OffscreenCanvas whose 2D context records what the cache draws into it. */
function stubOffscreen() {
  const made: { width: number; height: number; rec: ReturnType<typeof recorder> }[] = [];
  class FakeOffscreen {
    width: number; height: number; rec = recorder();
    constructor(w: number, h: number) { this.width = w; this.height = h; made.push(this); }
    getContext() { return this.rec.ctx; }
  }
  vi.stubGlobal('OffscreenCanvas', FakeOffscreen);
  return made;
}

const ALL = { waveform: true, hits: true, cues: true } as const;
const WAVE = { waveform: true, hits: false, cues: false } as const;
const bars = (calls: Call[]) => calls.filter((c) => c.fn === 'rect').map((c) => ({ x: c.args[0] as number, y: c.args[1] as number, h: c.args[3] as number }));

describe('hit beats', () => {
  it('eventBeats is tempo-warped, sorted, and cached per analysis and tempo map — a new map (applyTempoMap) recomputes', () => {
    const A = analysis(20, { events: { KICK: [ev(15, 0.8), ev(5)], SNARE: [ev(12)] }, map: [{ start: 0, bpm: 120 }, { start: 10, bpm: 240 }] });
    const first = M.eventBeats(A);
    // 5 s at 120 BPM = beat 10; 15 s = 20 beats to the marker + 5 s at 240 BPM = beat 40 (not 30, the un-warped beat)
    expect(first.KICK.map((h) => h.b)).toEqual([10, 40]);
    expect(first.KICK[1]).toEqual({ b: secondsToBeat(A, 15), i: 0.8 });
    expect(first.SNARE[0].b).toBeCloseTo(secondsToBeat(A, 12), 9);
    expect(first.HAT).toEqual([]);
    expect(M.eventBeats(A)).toBe(first);                                // same map: the cached beats
    applyTempoMap(A, [{ start: 0, bpm: 120 }]);
    const second = M.eventBeats(A);
    expect(second).not.toBe(first);
    expect(second.KICK.map((h) => h.b)).toEqual([10, 30]);
    expect(M.eventBeats(A)).toBe(second);
  });

  it('hitsInView returns only the hits in range (both ends in), of the kinds asked', () => {
    const A = analysis(10, { events: { KICK: [ev(0.5), ev(1), ev(1.5), ev(2)], SNARE: [ev(1.25), ev(3)], HAT: [ev(1.5)] } });
    const got = M.hitsInView(A, 2, 3, ['KICK', 'SNARE']);
    expect(got).toEqual([{ kind: 'KICK', b: 2, i: 1 }, { kind: 'KICK', b: 3, i: 1 }, { kind: 'SNARE', b: 2.5, i: 1 }]);
    expect(M.hitsInView(A, 2.01, 2.99, ['HAT'])).toEqual([]);
    expect(M.hitsInView(A, 3, 3, ['HAT', 'KICK'])).toEqual([{ kind: 'HAT', b: 3, i: 1 }, { kind: 'KICK', b: 3, i: 1 }]);
    expect(M.hitsInView(A, 5, 4, ['KICK'])).toEqual([]);
    expect(M.hitsInView(A, 100, 200, ['KICK', 'SNARE', 'HAT'])).toEqual([]);
  });

  it('kfMusicStripH: 28 with WAVEFORM or HITS, 0 with CUES alone or nothing', () => {
    expect(M.kfMusicStripH({ waveform: true, hits: false, cues: false })).toBe(28);
    expect(M.kfMusicStripH({ waveform: false, hits: true, cues: false })).toBe(28);
    expect(M.kfMusicStripH({ waveform: false, hits: false, cues: true })).toBe(0);
    expect(M.kfMusicStripH({ waveform: false, hits: false, cues: false })).toBe(0);
  });
});

describe('drawing never throws', () => {
  const A = () => analysis(20, { events: { KICK: [ev(1)], SNARE: [ev(2)], HAT: [ev(3)] } });
  const view = { w: 400, fromBeat: 0, pxPerBeat: 10, dpr: 2 };

  it('with the no-op Proxy context of gridEditors.test.ts (and no OffscreenCanvas, as in jsdom)', () => {
    const x = noopContext();
    const samples = new Float32Array(20 * 8000).map((_, i) => Math.sin(i / 10));
    const cues = [cue(1, 'GO'), cue(2, 'odd dept', 'nobody'), cue(Number.NaN, 'broken')];
    for (const s of [samples, null]) {
      expect(() => M.drawKfMusicStrip(x, 54, 28, view, { A: A(), samples: s, sampleRate: 8000, cues }, ALL)).not.toThrow();
      expect(() => M.drawKfMusicLines(x, 82, 300, view, { A: A(), samples: s, sampleRate: 8000, cues }, ALL)).not.toThrow();
    }
    for (const bad of [{ ...view, pxPerBeat: 0 }, { ...view, w: Number.NaN }, { ...view, fromBeat: Infinity }, { ...view, dpr: 0 }]) {
      expect(() => M.drawKfMusicStrip(x, 54, 28, bad, { A: A(), samples, sampleRate: 8000, cues }, ALL)).not.toThrow();
      expect(() => M.drawKfMusicLines(x, 82, 300, bad, { A: A(), samples, sampleRate: 8000, cues }, ALL)).not.toThrow();
    }
    // an analysis with no events and no peaks at all
    const bare = { ...A(), events: undefined, wpk: undefined } as unknown as Analysis;
    expect(() => M.drawKfMusicStrip(x, 54, 28, view, { A: bare, samples: null, sampleRate: 0, cues: [] }, ALL)).not.toThrow();
    expect(() => M.drawKfMusicLines(x, 82, 300, view, { A: bare, samples: null, sampleRate: 0, cues: [] }, ALL)).not.toThrow();
  });

  it('with a real jsdom canvas as the offscreen (getContext null): draws straight into the panel, and remembers it', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});   // jsdom: "not implemented: getContext"
    let made = 0;
    vi.stubGlobal('OffscreenCanvas', function OffscreenCanvas() { made++; return document.createElement('canvas'); });
    const { ctx, calls } = recorder();
    const src = { A: A(), samples: null, sampleRate: 8000, cues: [] };
    expect(() => M.drawKfMusicStrip(ctx, 54, 28, view, src, WAVE)).not.toThrow();
    expect(bars(calls).length).toBeGreaterThan(300);                   // the waveform went straight into the panel's context
    expect(calls.some((c) => c.fn === 'drawImage')).toBe(false);
    calls.length = 0;
    M.drawKfMusicStrip(ctx, 54, 28, { ...view, fromBeat: 1 }, src, WAVE);
    expect(bars(calls).length).toBeGreaterThan(300);
    expect(made).toBe(1);                                               // no second try
    error.mockRestore();
  });

  it('an offscreen whose getContext throws draws straight in too', () => {
    vi.stubGlobal('OffscreenCanvas', class { width = 1; height = 1; getContext(): never { throw new Error('no 2d'); } });
    const { ctx, calls } = recorder();
    expect(() => M.drawKfMusicStrip(ctx, 54, 28, view, { A: A(), samples: null, sampleRate: 8000, cues: [] }, WAVE)).not.toThrow();
    expect(bars(calls).length).toBeGreaterThan(300);
  });
});

describe('the waveform', () => {
  it('a second draw with the same inputs (a key drag frame) re-reads no sample: the offscreen image is blitted', () => {
    const made = stubOffscreen();
    const raw = new Float32Array(20 * 8000).map((_, i) => 0.5 * Math.sin(i / 7));
    const { samples, n } = counting(raw);
    const A = analysis(20);
    const view = { w: 400, fromBeat: 0, pxPerBeat: 10, dpr: 2 };
    const src = { A, samples, sampleRate: 8000, cues: [] };
    const panel = recorder();
    M.drawKfMusicStrip(panel.ctx, 54, 28, view, src, WAVE);
    expect(n.reads).toBeGreaterThan(0);
    expect(made).toHaveLength(1);
    expect(made[0].width).toBe(800);                                   // w × dpr
    expect(bars(made[0].rec.calls).length).toBeGreaterThan(300);        // drawn into the offscreen, not the panel
    expect(bars(panel.calls)).toHaveLength(0);
    const blits = () => panel.calls.filter((c) => c.fn === 'drawImage');
    expect(blits()).toHaveLength(1);
    expect(blits()[0].args).toEqual([made[0], 0, 54, 400, 27]);         // the separator row stays the strip's
    n.reads = 0; made[0].rec.calls.length = 0;
    for (let i = 0; i < 3; i++) M.drawKfMusicStrip(panel.ctx, 54, 28, { ...view }, { ...src }, { ...ALL });
    expect(n.reads).toBe(0);
    expect(bars(made[0].rec.calls)).toHaveLength(0);
    expect(blits()).toHaveLength(4);
    // what the image was drawn from changes → drawn again: the view, then the tempo map
    M.drawKfMusicStrip(panel.ctx, 54, 28, { ...view, fromBeat: 2 }, src, WAVE);
    expect(n.reads).toBeGreaterThan(0);
    n.reads = 0;
    M.drawKfMusicStrip(panel.ctx, 54, 28, { ...view, fromBeat: 2 }, src, WAVE);
    expect(n.reads).toBe(0);
    applyTempoMap(A, [{ start: 0, bpm: 120 }, { start: 8, bpm: 100 }]);
    M.drawKfMusicStrip(panel.ctx, 54, 28, { ...view, fromBeat: 2 }, src, WAVE);
    expect(n.reads).toBeGreaterThan(0);
    expect(made).toHaveLength(1);                                       // one offscreen canvas, reused
  });

  it('is drawn in the paint it is given [0.62.1]: brighter, one fill per section colour under SECTIONS, a new paint redraws', () => {
    const made = stubOffscreen();
    const raw = new Float32Array(20 * 8000).map((_, i) => 0.5 * Math.sin(i / 7));
    const A = analysis(20);
    const view = { w: 400, fromBeat: 0, pxPerBeat: 10, dpr: 1 };      // beats 0-40: the whole 20 s song
    const sections = wavePaint('Sections', [{ start: 0, end: 10, color: '#2dd4bf' }, { start: 10, end: 20, color: '#ff4d8f' }]);
    const draw = (paint?: WavePaint) => M.drawKfMusicStrip(recorder().ctx, 54, 28, view, { A, samples: raw, sampleRate: 8000, cues: [], paint }, WAVE);
    const fills = () => made[0].rec.calls.filter((c) => c.fn === 'fill');
    draw(sections);
    expect(fills().map((c) => c.fillStyle)).toEqual(['rgb(45,212,191)', 'rgb(255,77,143)']);
    for (const f of fills()) expect(f.globalAlpha).toBeGreaterThanOrEqual(0.8);
    made[0].rec.calls.length = 0;
    draw(sections);
    expect(fills()).toHaveLength(0);                                    // the same paint: blitted
    const ice = wavePaint('Ice', []);
    draw(ice);
    expect(fills().map((c) => c.fillStyle)).toEqual([rgbCss(solidRgb(ice, 0))]);
  });

  it('with no paint given, Rekordbox Classic\'s solid colour — not the old grey', () => {
    const made = stubOffscreen();
    M.drawKfMusicStrip(recorder().ctx, 54, 28, { w: 400, fromBeat: 0, pxPerBeat: 10, dpr: 1 }, { A: analysis(20), samples: null, sampleRate: 8000, cues: [] }, WAVE);
    expect(made[0].rec.calls.filter((c) => c.fn === 'fill').map((c) => c.fillStyle)).toEqual([rgbCss(solidRgb(wavePaint('Rekordbox Classic', []), 0))]);
  });

  it('a new tempo map alone redraws the cached image: the song as long in beats, its audio under other beats', () => {
    const made = stubOffscreen();
    const sr = 1000, raw = new Float32Array(20 * sr).fill(0.01);
    raw.fill(1, 15 * sr, 15 * sr + 50);                                 // a burst at 15 s
    const A = analysis(20, { map: [{ start: 0, bpm: 120 }, { start: 10, bpm: 240 }] });   // 15 s = beat 40
    const view = { w: 600, fromBeat: 0, pxPerBeat: 10, dpr: 1 };
    const src = { A, samples: raw, sampleRate: sr, cues: [] };
    const panel = recorder();
    const tallest = () => bars(made[0].rec.calls).reduce((a, b) => (b.h > a.h ? b : a));
    M.drawKfMusicStrip(panel.ctx, 0, 28, view, src, WAVE);
    expect(tallest().x).toBe(400);
    const rest = { totalBeats: A.totalBeats, beatDur: A.beatDur, dur: A.dur };
    made[0].rec.calls.length = 0;
    applyTempoMap(A, [{ start: 0, bpm: 240 }, { start: 10, bpm: 120 }]);   // 15 s = 40 beats + 5 s at 120 = beat 50
    expect({ totalBeats: A.totalBeats, beatDur: A.beatDur, dur: A.dur }).toEqual(rest);   // still 60 beats: only the map is new
    M.drawKfMusicStrip(panel.ctx, 0, 28, view, src, WAVE);
    expect(bars(made[0].rec.calls).length).toBeGreaterThan(300);        // drawn again — not the old image blitted
    expect(tallest().x).toBe(500);                                      // the burst moved with its beat
    expect(panel.calls.filter((c) => c.fn === 'drawImage')).toHaveLength(2);
  });

  it('is tempo-warped: a column reads the audio of its own beats through the tempo map', () => {
    const sr = 1000, raw = new Float32Array(20 * sr).fill(0.01);
    raw.fill(1, 15 * sr, 15 * sr + 50);                                 // a burst at 15 s
    const A = analysis(20, { map: [{ start: 0, bpm: 120 }, { start: 10, bpm: 240 }] });   // 15 s = beat 40, not 30
    const { ctx, calls } = recorder();
    M.drawKfMusicStrip(ctx, 0, 28, { w: 600, fromBeat: 0, pxPerBeat: 10, dpr: 1 }, { A, samples: raw, sampleRate: sr, cues: [] }, WAVE);
    const got = bars(calls);
    const tallest = got.reduce((a, b) => (b.h > a.h ? b : a));
    expect(tallest.x).toBe(400);
    expect(got.find((b) => b.x === 300)!.h).toBeLessThan(2);
  });

  it('an evicted buffer (samples null) falls back to the analysis peaks, and so does a view wider than 2M samples', () => {
    const wpk = new Float32Array(1600);
    wpk.fill(1, 0, 800); wpk.fill(0.25, 800);
    const A = analysis(20, { wpk });
    const view = { w: 400, fromBeat: 0, pxPerBeat: 10, dpr: 1 };
    const { ctx, calls } = recorder();
    M.drawKfMusicStrip(ctx, 0, 28, view, { A, samples: null, sampleRate: 8000, cues: [] }, WAVE);
    const got = bars(calls);
    const amp = 27 / 2 - 1;
    expect(got.find((b) => b.x === 50)!.h).toBeCloseTo(2 * amp, 6);     // the first half of the song: peaks at 1
    expect(got.find((b) => b.x === 350)!.h).toBeCloseTo(0.5 * amp, 6);  // the second: 0.25
    // a buffer is there, but at 1 MHz the 20 s in view hold 20 M samples: the peaks draw it, the buffer is not read
    const { samples, n } = counting(new Float32Array(1000));
    calls.length = 0;
    M.drawKfMusicStrip(ctx, 0, 28, view, { A, samples, sampleRate: 1_000_000, cues: [] }, WAVE);
    expect(n.reads).toBe(0);
    expect(bars(calls).find((b) => b.x === 50)!.h).toBeCloseTo(2 * amp, 6);
  });

  it('the buffer and the peaks draw a sine the same size (within 10 %), so nothing jumps when the buffer is evicted', () => {
    const sr = 8000, raw = new Float32Array(10 * sr).map((_, i) => 0.6 * Math.sin(2 * Math.PI * 50 * i / sr));
    const A = analysis(10, { wpk: peaks(raw) });
    const view = { w: 400, fromBeat: 0, pxPerBeat: 20, dpr: 1 };        // the whole song: 25 ms (1.25 periods) a column
    const fromBuffer = recorder(), fromPeaks = recorder();
    M.drawKfMusicStrip(fromBuffer.ctx, 0, 28, view, { A, samples: raw, sampleRate: sr, cues: [] }, WAVE);
    M.drawKfMusicStrip(fromPeaks.ctx, 0, 28, view, { A, samples: null, sampleRate: sr, cues: [] }, WAVE);
    const b = bars(fromBuffer.calls), p = bars(fromPeaks.calls);
    expect(b.length).toBe(400);
    expect(p.length).toBe(400);
    for (let i = 0; i < 400; i++) expect(Math.abs(b[i].h / p[i].h - 1)).toBeLessThan(0.1);
  });

  it('sampleRangeExtrema is the exact min / max of the range (with 0), from the tiles', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const s = new Float32Array(50_000).map(() => rnd() * 2 - 1);
    for (let k = 0; k < 200; k++) {
      const from = Math.floor(rnd() * 50_000), to = Math.min(50_000, from + 1 + Math.floor(rnd() * 20_000));
      let mn = 0, mx = 0;
      for (let j = from; j < to; j++) { mn = Math.min(mn, s[j]); mx = Math.max(mx, s[j]); }
      expect(sampleRangeExtrema(s, from, to)).toEqual([mn, mx]);
    }
    expect(sampleRangeExtrema(s, -10, 0)).toEqual([0, 0]);
    expect(sampleRangeExtrema(s, 49_990, 60_000)).toEqual(sampleRangeExtrema(s, 49_990, 50_000));
  });
});

describe('ticks, cue flags and the lines behind the lanes', () => {
  const view = { w: 400, fromBeat: 0, pxPerBeat: 20, dpr: 1 };

  it('at most one tick per px per kind — the strongest — rising from the strip floor by intensity', () => {
    const A = analysis(20, { events: { KICK: [ev(0.5, 0.3), ev(0.5001, 0.9), ev(2, 0.5)], HAT: [ev(0.5, 0.4)] } });
    const { ctx, calls } = recorder();
    M.drawKfMusicStrip(ctx, 100, 28, view, { A, samples: null, sampleRate: 0, cues: [] }, { waveform: false, hits: true, cues: false });
    const kicks = calls.filter((c) => c.fn === 'fillRect' && c.fillStyle === '#ff5c33');
    expect(kicks.map((c) => c.args)).toEqual([[20, 100 + 27 - 0.9 * 27 * 0.45, 1, 0.9 * 27 * 0.45], [80, 100 + 27 - 0.5 * 27 * 0.45, 1, 0.5 * 27 * 0.45]]);
    expect(calls.filter((c) => c.fn === 'fillRect' && c.fillStyle === '#7dd8ff')).toHaveLength(1);
    expect(calls.some((c) => c.fn === 'rect')).toBe(false);             // WAVEFORM off: no waveform
  });

  it('cue flags in their department colour, named only with 40 px to the next flag', () => {
    const A = analysis(20);
    const cues = [cue(5, 'LAST'), cue(1, 'FIRST'), cue(1.5, 'SECOND', 'nobody')];   // beats 10, 2, 3 → x 200, 40, 60
    const { ctx, calls } = recorder();
    M.drawKfMusicStrip(ctx, 0, 28, view, { A, samples: null, sampleRate: 0, cues }, { waveform: false, hits: false, cues: true });
    const flags = calls.filter((c) => c.fn === 'fillRect' && c.args[2] === 2);
    expect(flags.map((c) => [c.args[0], c.fillStyle])).toEqual([[39, '#ffc94d'], [59, '#a8aec0'], [199, '#ffc94d']]);
    expect(calls.filter((c) => c.fn === 'fillText').map((c) => c.args[0])).toEqual(['SECOND', 'LAST']);
  });

  it('cue flags and cue lines are tempo-warped: a cue at 15 s on a two-tempo map sits on beat 40, not 15 ÷ 0.5 = 30', () => {
    const A = analysis(20, { map: [{ start: 0, bpm: 120 }, { start: 10, bpm: 240 }] });
    const px = Math.round(secondsToBeat(A, 15) * 10);                   // at 10 px a beat
    expect(px).toBe(400);
    const v = { w: 600, fromBeat: 0, pxPerBeat: 10, dpr: 1 };
    const src = { A, samples: null, sampleRate: 0, cues: [cue(15, 'DROP')] };
    const strip = recorder();
    M.drawKfMusicStrip(strip.ctx, 0, 28, v, src, { waveform: false, hits: false, cues: true });
    expect(strip.calls.filter((c) => c.fn === 'fillRect' && c.args[2] === 2).map((c) => c.args[0])).toEqual([px - 1]);   // the 2 px flag
    const lines = recorder();
    M.drawKfMusicLines(lines.ctx, 44, 300, v, src, { waveform: false, hits: false, cues: true });
    expect(lines.calls.filter((c) => c.fn === 'fillRect').map((c) => c.args[0])).toEqual([px]);
  });

  it('faint KICK and SNARE lines at least 6 px apart per kind, and cue lines — only for the layers on', () => {
    const A = analysis(20, { events: { KICK: [ev(0.5), ev(0.6), ev(1)], SNARE: [ev(0.55)], HAT: [ev(0.7)] } });   // beats 1, 1.2, 2 · 1.1 · 1.4
    const src = { A, samples: null, sampleRate: 0, cues: [cue(2, 'GO', 'video')] };
    const { ctx, calls } = recorder();
    M.drawKfMusicLines(ctx, 44, 300, view, src, { waveform: false, hits: true, cues: true });
    const lines = calls.filter((c) => c.fn === 'fillRect').map((c) => [c.args[0], c.fillStyle, c.args[1], c.args[3]]);
    expect(lines).toEqual([[22, '#ffc94d22', 44, 256], [20, '#ff5c3322', 44, 256], [40, '#ff5c3322', 44, 256], [80, '#7dd8ff33', 44, 256]]);
    calls.length = 0;
    M.drawKfMusicLines(ctx, 44, 300, view, src, { waveform: true, hits: false, cues: false });
    expect(calls.filter((c) => c.fn === 'fillRect')).toEqual([]);
  });
});
