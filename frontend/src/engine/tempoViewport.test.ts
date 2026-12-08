import { describe, expect, it, vi } from 'vitest';
import { MIN_TEMPO_VIEW_SECONDS, sampleRangeExtrema, tempoViewAt, tempoWaveformPath, zoomTempoView } from './tempoViewport';

function audio(samples: Float32Array, sampleRate: number): AudioBuffer {
  return { sampleRate, length: samples.length, duration: samples.length / sampleRate, numberOfChannels: 1,
    getChannelData: vi.fn(() => samples) } as unknown as AudioBuffer;
}

function columns(path: string) {
  return [...path.matchAll(/M(\d+),(-?[\d.]+)V(-?[\d.]+)/g)]
    .map((match) => ({ x: Number(match[1]), top: Number(match[2]), bottom: Number(match[3]) }));
}

function trackedSamples(length: number) {
  let reads = 0, lowest = Infinity, highest = -1;
  const raw = new Float32Array(length);
  const samples = new Proxy(raw, { get(target, property) {
    if (typeof property === 'string' && /^\d+$/.test(property)) {
      reads++; lowest = Math.min(lowest, Number(property)); highest = Math.max(highest, Number(property));
    }
    return Reflect.get(target, property, target);
  } });
  return { raw, samples, stats: () => ({ reads, lowest, highest }), reset: () => { reads = 0; lowest = Infinity; highest = -1; } };
}

/** Independent exhaustive reference; every sample inside each pixel contributes. */
function exactColumns(samples: Float32Array, sampleRate: number, view: [number, number]) {
  const [lo, hi] = view;
  return Array.from({ length: 1000 }, (_, x) => {
    const from = Math.max(0, Math.floor((lo + x / 1000 * (hi - lo)) * sampleRate));
    const to = Math.min(samples.length, Math.max(from + 1, Math.ceil((lo + (x + 1) / 1000 * (hi - lo)) * sampleRate)));
    let min = 0, max = 0;
    for (let j = from; j < to; j++) { min = Math.min(min, samples[j] || 0); max = Math.max(max, samples[j] || 0); }
    return { x, top: Number((68 - Math.min(1, max) * 33).toFixed(2)), bottom: Number((68 - Math.max(-1, min) * 33).toFixed(2)) };
  });
}

describe('precise BPM waveform viewport', () => {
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

  it('retains isolated positive and negative samples that a stride-based waveform would miss', () => {
    // 500 samples per drawn column: sampling every second sample would skip both
    // odd-index impulses. Detailed rendering must inspect every sample instead.
    const samples = new Float32Array(500_000);
    samples[123451] = 1;
    samples[123453] = -0.5;
    const buffer = audio(samples, 500_000), peaks = new Float32Array(1600).fill(0.25);
    const result = tempoWaveformPath(peaks, 1, buffer, [0, 1]);
    const points = columns(result.path);
    expect(result.detail).toBe(true); expect(points).toHaveLength(1000);
    expect(points[246]).toEqual({ x: 246, top: 35, bottom: 84.5 });
    expect(points[245]).toEqual({ x: 245, top: 68, bottom: 68 });
    expect(points[247]).toEqual({ x: 247, top: 68, bottom: 68 });
    expect(buffer.getChannelData).toHaveBeenCalledWith(0);
    expect(samples[123451]).toBe(1); expect(samples[123453]).toBe(-0.5);
  });

  it('uses the selected sample-time window and clamps amplitude while excluding outside impulses', () => {
    const samples = new Float32Array(10_000);
    samples[1999] = 1; samples[2500] = 2; samples[2501] = -2; samples[4000] = 1;
    const result = tempoWaveformPath(new Float32Array(1600).fill(0.8), 1, audio(samples, 10_000), [0.2, 0.4]);
    const points = columns(result.path);
    expect(points[0]).toEqual({ x: 0, top: 68, bottom: 68 });
    expect(points[250]).toEqual({ x: 250, top: 35, bottom: 101 });
    expect(points[999]).toEqual({ x: 999, top: 68, bottom: 68 });
    expect(points.every((p) => p.top >= 35 && p.bottom <= 101)).toBe(true);
  });

  it('uses inexpensive cached peaks for wide views and for audio that is offline', () => {
    const getChannelData = vi.fn(() => { throw new Error('Wide overview must not scan decoded samples'); });
    const buffer = { sampleRate: 48_000, getChannelData } as unknown as AudioBuffer;
    const peaks = new Float32Array(1600).fill(0.25);
    for (const source of [buffer, null, undefined]) {
      const result = tempoWaveformPath(peaks, 120, source, [0, 120]);
      expect(result.detail).toBe(false);
      expect(columns(result.path)[500]).toEqual({ x: 500, top: 59.75, bottom: 76.25 });
    }
    expect(getChannelData).not.toHaveBeenCalled();
    const empty = tempoWaveformPath(new Float32Array(), 1, null, [0, 1]);
    expect(columns(empty.path).every((p) => p.top === 68 && p.bottom === 68)).toBe(true);
  });

  it('reuses exact aggregates while panning without eagerly reading the rest of a long song', () => {
    const tracked = trackedSamples(4_000_000), buffer = audio(tracked.samples, 500_000), peaks = new Float32Array(1600);
    tracked.raw[623451] = 1; tracked.raw[623453] = -0.5;
    const first = tempoWaveformPath(peaks, 8, buffer, [1, 2]);
    const cold = tracked.stats();
    // Building a visited tile may read at most one tile beyond either view edge.
    expect(cold.lowest).toBeGreaterThanOrEqual(500_000 - 4096);
    expect(cold.highest).toBeLessThan(1_000_000 + 4096);
    expect(cold.reads).toBeLessThan(650_000);
    tracked.reset();
    expect(tempoWaveformPath(peaks, 8, buffer, [1, 2])).toEqual(first);
    expect(tracked.stats().reads).toBeLessThan(cold.reads / 4);
    tracked.reset();
    const panned = tempoWaveformPath(peaks, 8, buffer, [1.002, 2.002]);
    expect(tracked.stats().reads).toBeLessThan(cold.reads / 4);
    expect(columns(panned.path)).toEqual(exactColumns(tracked.raw, 500_000, [1.002, 2.002]));
  });

  it('keeps impulses on tile/block boundaries exact in cached and partially clipped views', () => {
    const samples = new Float32Array(500_017), buffer = audio(samples, 500_000), peaks = new Float32Array(1600);
    for (const edge of [64, 4096, 8192, 499_968]) {
      samples[edge - 1] = 1; samples[edge] = -0.75; samples[edge + 1] = 0.5;
    }
    samples[samples.length - 1] = -1;
    const views: [number, number][] = [[0, 1], [4096 / 500_000, 254_096 / 500_000], [4097 / 500_000, 254_097 / 500_000], [0.7, samples.length / 500_000]];
    for (const view of [...views, ...views]) {
      const result = tempoWaveformPath(peaks, buffer.duration, buffer, view);
      expect(result.detail).toBe(true);
      expect(columns(result.path)).toEqual(exactColumns(samples, 500_000, view));
    }
    const clipped = columns(tempoWaveformPath(peaks, buffer.duration, buffer, views[1]).path);
    expect(clipped[0]).toEqual({ x: 0, top: 51.5, bottom: 92.75 });
  });

  it('evicts old tiles after exploring a long song and isolates different decoded channels', () => {
    const peaks = new Float32Array(1600);
    const first = tempoWaveformPath(peaks, 7, audio(new Float32Array(3_500_000), 500_000), [0, 1]);
    // The cap is exactly 4096 tiles (4096 × 4096 samples), least recently used out first. PCM is immutable in the app,
    // so a sample changed behind the cache shows only once its tile has been evicted and rebuilt.
    const long = new Float32Array(4097 * 4096), tile = (index: number) => sampleRangeExtrema(long, index * 4096, (index + 1) * 4096);
    expect(tile(0)).toEqual([0, 0]);
    long[100] = 1; expect(tile(0)).toEqual([0, 0]);
    sampleRangeExtrema(long, 4096, 4096 * 4096); // tiles 1…4095: the cache is now exactly full, nothing evicted
    expect(tile(0)).toEqual([0, 0]); // still cached (and now the most recent), so the cap holds at least 4096
    long[4096 + 100] = 1; expect(tile(1)).toEqual([0, 0]); // tile 1 is cached too — reading it makes it the newest…
    long[2 * 4096 + 100] = 1; // …leaving tile 2 the oldest
    expect(tile(4096)).toEqual([0, 0]); // tile 4097 evicts exactly one: the least recently used, tile 2
    expect(tile(2)).toEqual([0, 1]); expect(tile(0)).toEqual([0, 0]); expect(tile(1)).toEqual([0, 0]);

    const otherSamples = new Float32Array(500_000); otherSamples[123451] = -1;
    const other = tempoWaveformPath(peaks, 1, audio(otherSamples, 500_000), [0, 1]);
    expect(columns(other.path)[246]).toEqual({ x: 246, top: 68, bottom: 101 });
    expect(columns(first.path)[246]).toEqual({ x: 246, top: 68, bottom: 68 });
  });
});
