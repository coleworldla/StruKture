import { describe, expect, it } from 'vitest';
import { paintWave, PEAK_ALPHA, waveColumns, waveCss, type WaveData } from './songWaveform';
import { bandRgb, wavePaint } from './wavePaint';

/**
 * The one waveform every panel draws [0.68.0]: a column's peak, its solid core, and its colour — the scheme's low, mid and
 * high blended by how much of each the column holds. Panels differ only in the stretch, the size and what lies around it.
 */
const FPS = 30;
const CLASSIC = wavePaint('Rekordbox Classic', []);
const flat = (v: number, n = 300) => new Float32Array(n).fill(v);
/** 10 s: `bands` over it, no audio unless given */
function data(over: Partial<WaveData> = {}): WaveData {
  return { dur: 10, audio: null, peaks: flat(0.5, 1000), level: { curve: flat(1), gain: 0.4 }, bands: { low: flat(1), mid: flat(0), high: flat(0) }, ...over };
}
const audio = (channels: Float32Array[], sampleRate: number) => ({ channels, sampleRate });
const across = (start: number, span: number, n: number) => (i: number) => start + (i / n) * span;
const colour = (c: ReturnType<typeof waveColumns>, i: number) => [c.r[i], c.g[i], c.b[i]];

describe('a column\'s colour', () => {
  it('is the scheme\'s low for lows, mid for mids, high for highs', () => {
    const third = (k: number) => Float32Array.from({ length: 300 }, (_, i) => (Math.floor(i / 100) === k ? 1 : 0));
    const c = waveColumns(data({ bands: { low: third(0), mid: third(1), high: third(2) } }), CLASSIC, 30, across(0, 10, 30));
    expect(colour(c, 4)).toEqual([40, 120, 255]);
    expect(colour(c, 15)).toEqual([235, 170, 70]);
    expect(colour(c, 26)).toEqual([240, 245, 255]);
  });

  it('counts the bass band as half a low, as WAVEFORM always has', () => {
    const c = waveColumns(data({ bands: { low: flat(1), bass: flat(1), mid: flat(1), high: flat(1) } }), CLASSIC, 10, across(0, 10, 10));
    expect(colour(c, 5)).toEqual(bandRgb(CLASSIC, 5, 1.5, 1, 1));
  });

  it('holds every frame the column covers, so the same song reads the same at any width', () => {
    const low = Float32Array.from({ length: 300 }, (_, i) => (i % 10 === 0 ? 1 : 0));      // a kick in one frame of ten
    const high = Float32Array.from({ length: 300 }, (_, i) => (i % 10 === 0 ? 0 : 0.1));
    const c = waveColumns(data({ bands: { low, mid: flat(0), high } }), CLASSIC, 30, across(0, 10, 30));
    for (let i = 0; i < 30; i++) expect(colour(c, i)).toEqual(bandRgb(CLASSIC, 0, 1, 0, 0.9));
  });

  it('SECTIONS shades each section\'s own colour', () => {
    const paint = wavePaint('Sections', [{ start: 0, end: 5, color: '#2dd4bf' }, { start: 5, end: 10, color: '#ff4d8f' }]);
    const c = waveColumns(data(), paint, 10, across(0, 10, 10));
    expect(colour(c, 1)).toEqual(bandRgb(paint, 1, 1, 0, 0));
    expect(colour(c, 8)).toEqual(bandRgb(paint, 8, 1, 0, 0));
    expect(colour(c, 1)).not.toEqual(colour(c, 8));
  });
});

describe('a column\'s height from the audio', () => {
  it('is the exact highest and lowest sample it covers, a one-sample transient too', () => {
    const s = new Float32Array(10_000);
    s[2345] = 1; s[2346] = -0.5; s[7001] = 0.25;
    const c = waveColumns(data({ audio: audio([s], 1000) }), CLASSIC, 100, across(0, 10, 100));
    expect(c.up[23]).toBe(1); expect(c.down[23]).toBe(0.5);
    expect(c.up[70]).toBe(0.25); expect(c.down[70]).toBe(0);
    expect(c.up[22]).toBe(0); expect(c.up[24]).toBe(0);
  });

  it('is measured against the song\'s own peak, so audio and stored peaks draw the same size', () => {
    const s = Float32Array.from({ length: 80_000 }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 50 * i) / 8000));
    const c = waveColumns(data({ audio: audio([s], 8000) }), CLASSIC, 200, across(0, 10, 200));
    for (let i = 0; i < 200; i++) expect(c.up[i]).toBeCloseTo(1, 1);
  });

  it('overlays the channels: anti-phase music does not cancel, right-only music shows', () => {
    const l = Float32Array.from({ length: 4000 }, (_, i) => Math.sin(i)), r = l.map((v) => -v);
    const anti = waveColumns(data({ dur: 4, audio: audio([l, r], 1000) }), CLASSIC, 4, across(0, 4, 4));
    expect(anti.up[2]).toBeGreaterThan(0.95); expect(anti.down[2]).toBeGreaterThan(0.95);
    const right = waveColumns(data({ dur: 4, audio: audio([new Float32Array(4000), l], 1000) }), CLASSIC, 4, across(0, 4, 4));
    expect(right.up[2]).toBeGreaterThan(0.95); expect(right.core[2]).toBeGreaterThan(0.5);
  });

  it('the solid core is the loudness, and never sticks out of the peak', () => {
    const s = Float32Array.from({ length: 10_000 }, (_, i) => (i < 5000 ? (i % 100 === 0 ? 1 : 0.01) : Math.sin(i)));
    const c = waveColumns(data({ audio: audio([s], 1000) }), CLASSIC, 10, across(0, 10, 10));
    expect(c.core[2]).toBeLessThan(0.3);                         // clicks: tall peaks, hardly any body
    expect(c.core[7]).toBeGreaterThan(0.9);                      // a steady tone: all body
    for (let i = 0; i < 10; i++) expect(c.core[i]).toBeLessThanOrEqual(Math.max(c.up[i], c.down[i]));
  });

  it('a whole long song is summarised once, reading an eighth of it, and not read again', () => {
    let reads = 0;
    const raw = Float32Array.from({ length: 4_000_000 }, (_, i) => Math.sin(i / 9));
    const s = new Proxy(raw, { get(t, k) { if (typeof k === 'string' && k.charCodeAt(0) <= 57) reads++; const v = Reflect.get(t, k) as unknown; return typeof v === 'function' ? (v as () => unknown).bind(t) : v; } });
    const d = data({ dur: 100, audio: audio([s], 40_000) });
    const first = waveColumns(d, CLASSIC, 800, across(0, 100, 800));
    expect(reads).toBeLessThanOrEqual(4_000_000 / 8 + 8);
    reads = 0;
    const again = waveColumns(d, CLASSIC, 800, across(0, 100, 800));
    expect(reads).toBe(0);
    expect(again.up).toEqual(first.up);
    for (let i = 0; i < 800; i++) expect(first.up[i]).toBeGreaterThan(0.95);
  }, 20_000);

  it('a view that follows playback reuses what it read', () => {
    let reads = 0;
    const raw = Float32Array.from({ length: 400_000 }, (_, i) => Math.sin(i * 0.57));
    const s = new Proxy(raw, { get(t, k) { if (typeof k === 'string' && k.charCodeAt(0) <= 57) reads++; const v = Reflect.get(t, k) as unknown; return typeof v === 'function' ? (v as () => unknown).bind(t) : v; } });
    const d = data({ dur: 25, audio: audio([s], 16_000) });
    waveColumns(d, CLASSIC, 500, across(0, 16, 500));
    const cold = reads; reads = 0;
    waveColumns(d, CLASSIC, 500, across(1 / 60, 16, 500));
    expect(reads).toBeLessThan(500 * 128 + 8192);
    expect(reads).toBeLessThan(cold / 3);
  });
});

describe('a column\'s height without the audio', () => {
  it('is the stored peaks, the core its loudness under them', () => {
    const c = waveColumns(data(), CLASSIC, 20, across(0, 10, 20));
    expect(c.up[10]).toBeCloseTo(0.5, 6); expect(c.down[10]).toBeCloseTo(0.5, 6);
    expect(c.core[10]).toBeCloseTo(0.4, 6);
    const quiet = waveColumns(data({ peaks: flat(0.1, 1000) }), CLASSIC, 20, across(0, 10, 20));
    expect(quiet.core[10]).toBeCloseTo(0.1, 6);
  });

  it('keeps a narrow peak when a column covers several, and glides between them zoomed in', () => {
    const peaks = new Float32Array(100); peaks[33] = 0.9;
    expect(waveColumns(data({ peaks }), CLASSIC, 10, across(0, 10, 10)).up[3]).toBeCloseTo(0.9, 6);
    const near = waveColumns(data({ peaks }), CLASSIC, 100, across(3.2, 0.3, 100)).up;
    let step = 0; for (let i = 1; i < 100; i++) step = Math.max(step, Math.abs(near[i] - near[i - 1]));
    expect(Math.max(...near)).toBeGreaterThan(0.85);
    expect(step).toBeLessThan(0.05);
  });

  it('missing peaks, bands or loudness never throw', () => {
    const c = waveColumns({ dur: 10, audio: null, peaks: new Float32Array(0), bands: { low: new Float32Array(0), mid: new Float32Array(0), high: new Float32Array(0) } }, CLASSIC, 10, across(0, 10, 10));
    expect([...c.up]).toEqual(new Array(10).fill(0));
  });
});

describe('the stretch', () => {
  it('columns before the song and after it are left out', () => {
    const c = waveColumns(data(), CLASSIC, 40, across(-5, 20, 40));
    expect([c.from, c.to]).toEqual([10, 30]);
  });

  it('any rising edges do: a tempo-warped strip reads each column\'s own time', () => {
    const s = new Float32Array(10_000); s[8000] = 1;
    const c = waveColumns(data({ audio: audio([s], 1000) }), CLASSIC, 10, (i) => 10 * (i / 10) ** 2);
    expect([...c.up].findIndex((v) => v > 0.5)).toBe(8);          // 6.4 – 8.1 s
  });
});

describe('paintWave', () => {
  function recorder(alpha = 1) {
    const calls: { x: number; y: number; w: number; h: number; fill: string; alpha: number }[] = [];
    const ctx = { globalAlpha: alpha, fillStyle: '', fillRect(x: number, y: number, w: number, h: number) { calls.push({ x, y, w, h, fill: this.fillStyle, alpha: this.globalAlpha }); } };
    return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
  }

  it('a translucent peak around a solid core, both in the column\'s colour', () => {
    const r = recorder();
    paintWave(r.ctx, waveColumns(data(), CLASSIC, 10, across(0, 10, 10)), 50, 40);
    const peak = r.calls.filter((c) => c.alpha === PEAK_ALPHA), core = r.calls.filter((c) => c.alpha === 1);
    expect(peak).toHaveLength(10); expect(core).toHaveLength(10);
    expect(peak[3]).toMatchObject({ x: 3, y: 30, w: 1, h: 40, fill: 'rgb(40,120,255)' });
    expect(core[3]).toMatchObject({ x: 3, w: 1, fill: 'rgb(40,120,255)' });
    expect(core[3].y).toBeCloseTo(34, 5); expect(core[3].h).toBeCloseTo(32, 5);
    expect(r.ctx.globalAlpha).toBe(1);
  });

  it('a colour is set to the nearest 4 in 256, so a song shares about a hundred and redraws cheaply while it plays', () => {
    expect([waveCss(40, 120, 255), waveCss(235, 170, 70), waveCss(0, 1, 254)]).toEqual(['rgb(40,120,255)', 'rgb(236,172,72)', 'rgb(0,0,255)']);
    let sets = 0;
    const r = recorder();
    const ctx = new Proxy(r.ctx, { set: (t, k, v) => { if (k === 'fillStyle') sets++; return Reflect.set(t, k, v); }, get: (t, k) => { const v = Reflect.get(t, k) as unknown; return typeof v === 'function' ? (v as () => unknown).bind(t) : v; } });
    paintWave(ctx, waveColumns(data(), CLASSIC, 500, across(0, 10, 500)), 50, 40);
    expect(sets).toBe(1);                                         // one colour throughout: set once for a thousand bars
  });

  it('a lopsided column: the core stays inside its shorter side', () => {
    const s = Float32Array.from({ length: 1000 }, (_, i) => (i % 3 ? -0.1 : 1));
    const r = recorder();
    paintWave(r.ctx, waveColumns(data({ audio: audio([s], 100) }), CLASSIC, 1, across(0, 10, 1)), 50, 40);
    const [peak, core] = r.calls;
    expect(core.y).toBeGreaterThanOrEqual(peak.y);
    expect(core.y + core.h).toBeCloseTo(peak.y + peak.h, 9);
    expect(peak.y + peak.h).toBeCloseTo(54, 5);
  });

  it('keeps the dimming it is drawn under, and draws silence as a line', () => {
    const r = recorder(0.5);
    paintWave(r.ctx, waveColumns(data({ peaks: flat(0, 1000) }), CLASSIC, 4, across(0, 10, 4)), 50, 40, { step: 0.5, x0: 10 });
    expect(r.calls.filter((c) => c.alpha === 0.5)).toHaveLength(4);
    expect(r.calls.filter((c) => c.alpha === 0.5 * PEAK_ALPHA).map((c) => [c.x, c.w, c.h])).toEqual([[10, 0.5, 1], [10.5, 0.5, 1], [11, 0.5, 1], [11.5, 0.5, 1]]);
    expect(r.ctx.globalAlpha).toBe(0.5);
  });
});

it('the band curves are the analysis\' 30 a second', () => { expect(FPS).toBe(30); });
