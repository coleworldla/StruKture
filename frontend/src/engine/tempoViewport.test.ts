import { describe, expect, it } from 'vitest';
import { MIN_TEMPO_VIEW_SECONDS, sampleRange, tempoViewAt, zoomTempoView } from './tempoViewport';

function trackedSamples(raw: Float32Array) {
  let reads = 0;
  const samples = new Proxy(raw, { get(target, property) {
    if (typeof property === 'string' && property.charCodeAt(0) <= 57) reads++;
    const value = Reflect.get(target, property) as unknown;
    return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
  } });
  return { samples, reads: () => { const n = reads; reads = 0; return n; } };
}
/** Independent exhaustive reference: every sample of the range contributes. */
function reference(samples: Float32Array, from: number, to: number): [number, number, number] {
  let min = 0, max = 0, sq = 0;
  for (let j = from; j < to; j++) { const v = samples[j] || 0; min = Math.min(min, v); max = Math.max(max, v); sq += v * v; }
  return [min, max, sq / (to - from)];
}
function signal(length: number, seed: number): Float32Array {
  const data = new Float32Array(length); let s = seed >>> 0;
  for (let i = 0; i < length; i++) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; data[i] = (s / 2 ** 32 * 2.4 - 1.2) * Math.sin(i / 700); }
  data[123] = NaN; data[4096 * 3 + 5] = -0;
  return data;
}
function expectSame(got: [number, number, number], want: [number, number, number]) {
  expect(got[0]).toBeCloseTo(want[0], 12); expect(got[1]).toBeCloseTo(want[1], 12); expect(got[2]).toBeCloseTo(want[2], 5);
}

describe('the BPM editor viewport', () => {
  it('preserves the time under the cursor while zooming and clamps zoom/pan at song boundaries', () => {
    const view: [number, number] = [10, 30];
    expect(zoomTempoView(view, 60, 2, 0.25)).toEqual([12.5, 22.5]);
    expect(zoomTempoView(view, 60, 0.5, 0.25)).toEqual([5, 45]);
    expect(view).toEqual([10, 30]);
    expect(tempoViewAt(60, -10, 4)).toEqual([0, 4]);
    expect(tempoViewAt(60, 59, 4)).toEqual([56, 60]);
    expect(zoomTempoView([0, 60], 60, 0.5)).toEqual([0, 60]);
    expect(zoomTempoView([58, 60], 60, 2, 1)).toEqual([59, 60]);
  });

  it('supports a tiny fit span, respects the minimum view, and sanitizes invalid viewport inputs', () => {
    const tiny = tempoViewAt(60, 15, 0.001);
    expect(tiny[0]).toBe(15); expect(tiny[1] - tiny[0]).toBeCloseTo(MIN_TEMPO_VIEW_SECONDS, 9);
    expect(tempoViewAt(0.02, 0, 0.001)).toEqual([0, 0.02]);
    expect(tempoViewAt(60, NaN, Infinity)).toEqual([0, 60]);
    expect(tempoViewAt(NaN, Infinity, -3)).toEqual([0, MIN_TEMPO_VIEW_SECONDS]);
    for (const factor of [0, -1, NaN, Infinity]) expect(zoomTempoView([10, 20], 60, factor)).toEqual([10, 20]);
    expect(zoomTempoView([10, 20], 60, 2, NaN)).toEqual([12.5, 17.5]);
    expect(zoomTempoView([10, 20], 60, 2, -2)).toEqual([10, 15]);
  });
});

describe('sampleRange — a stretch of audio, from cached tiles', () => {
  it('is every sample\'s lowest, highest and mean square, cold and warm, across random stretches', () => {
    const data = signal(1_000_000, 7);
    let s = 99; const random = () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s / 2 ** 32; };
    const ranges = Array.from({ length: 60 }, () => { const from = Math.floor(random() * 990_000); return [from, Math.min(data.length, from + 1 + Math.floor(random() ** 3 * 200_000))] as const; });
    for (let pass = 0; pass < 2; pass++) for (const [from, to] of ranges) expectSame(sampleRange(data, from, to), reference(data, from, to));
  });

  it('keeps impulses on block and tile edges, and one a stride would step over', () => {
    const samples = new Float32Array(500_017);
    for (const edge of [64, 4096, 8192, 499_968]) { samples[edge - 1] = 1; samples[edge] = -0.75; samples[edge + 1] = 0.5; }
    samples[samples.length - 1] = -1; samples[123_451] = 0.25;
    for (const [from, to] of [[0, 64], [64, 4096], [4096, 8192], [4097, 4099], [499_900, 500_017], [123_400, 123_500]]) expectSame(sampleRange(samples, from, to), reference(samples, from, to));
    expect(sampleRange(samples, 4096, 4097).slice(0, 2)).toEqual([-0.75, 0]);
  });

  it('is clamped to the audio, and nothing at all outside it', () => {
    const data = signal(50_000, 3);
    expect(sampleRange(data, -10, 0)).toEqual([0, 0, 0]);
    expect(sampleRange(data, 60_000, 70_000)).toEqual([0, 0, 0]);
    expect(sampleRange(data, 49_990, 60_000)).toEqual(sampleRange(data, 49_990, 50_000));
  });

  it('three far-apart two-minute views keep their tiles: returning to one reads only the edges', () => {
    const rate = 16_000, tracked = trackedSamples(signal(rate * 400, 11));
    const view = (start: number) => { for (let i = 0; i < 1000; i++) sampleRange(tracked.samples, (start + i * 0.12) * rate, (start + (i + 1) * 0.12) * rate); return tracked.reads(); };
    const cold = [0, 130, 260].map(view), warm = [0, 130, 260].map(view);
    warm.forEach((reads, i) => { expect(cold[i]).toBeGreaterThanOrEqual(119 * rate); expect(reads).toBeLessThan(cold[i] / 14); });
  });

  it('the cap is 4096 tiles, least recently used out first; another channel has its own', () => {
    // PCM is immutable in the app, so a sample changed behind the cache shows only once its tile was evicted and rebuilt.
    const long = new Float32Array(4097 * 4096), tile = (index: number) => sampleRange(long, index * 4096, (index + 1) * 4096).slice(0, 2);
    expect(tile(0)).toEqual([0, 0]);
    long[100] = 1; expect(tile(0)).toEqual([0, 0]);
    sampleRange(long, 4096, 4096 * 4096); // tiles 1…4095: the cache is now exactly full, nothing evicted
    expect(tile(0)).toEqual([0, 0]); // still cached (and now the most recent), so the cap holds at least 4096
    long[4096 + 100] = 1; expect(tile(1)).toEqual([0, 0]); // tile 1 is cached too — reading it makes it the newest…
    long[2 * 4096 + 100] = 1; // …leaving tile 2 the oldest
    expect(tile(4096)).toEqual([0, 0]); // tile 4097 evicts exactly one: the least recently used, tile 2
    expect(tile(2)).toEqual([0, 1]); expect(tile(0)).toEqual([0, 0]); expect(tile(1)).toEqual([0, 0]);
    const other = new Float32Array(8192); other[100] = -1;
    expect(sampleRange(other, 0, 4096).slice(0, 2)).toEqual([-1, 0]);
  });
});
