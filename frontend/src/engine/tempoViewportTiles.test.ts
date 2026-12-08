import { describe, expect, it } from 'vitest';
import { sampleRangeExtrema, tempoWaveformPath, type TempoView } from './tempoViewport';

/** The pre-cache algorithm, kept as the reference: a straight min/max scan of every column's samples. */
function referencePath(peaks: Float32Array, duration: number, buffer: AudioBuffer | null, view: TempoView): { path: string; detail: boolean } {
  const [lo, hi] = view, span = hi - lo;
  const detail = !!buffer && span * buffer.sampleRate <= 2_000_000;
  const samples = detail ? buffer!.getChannelData(0) : peaks;
  const rate = detail ? buffer!.sampleRate : peaks.length / duration;
  const points: string[] = [];
  for (let i = 0; i < 1000; i++) {
    const from = Math.max(0, Math.floor((lo + i / 1000 * span) * rate));
    const to = Math.min(samples.length, Math.max(from + 1, Math.ceil((lo + (i + 1) / 1000 * span) * rate)));
    let min = 0, max = 0;
    for (let j = from; j < to; j++) { const value = samples[j] || 0; min = Math.min(min, value); max = Math.max(max, value); }
    if (!detail) { max = Math.max(max, -min); min = -max; }
    points.push(`M${i},${(68 - Math.min(1, max) * 33).toFixed(2)}V${(68 - Math.max(-1, min) * 33).toFixed(2)}`);
  }
  return { path: points.join(''), detail };
}
function signal(length: number, seed: number): Float32Array {
  const data = new Float32Array(length); let s = seed >>> 0;
  for (let i = 0; i < length; i++) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; data[i] = (s / 2 ** 32 * 2.4 - 1.2) * Math.sin(i / 700); }
  data[123] = NaN; data[4096 * 3 + 5] = -0;
  return data;
}
const source = (data: Float32Array, sampleRate: number) => ({ sampleRate, getChannelData: () => data } as unknown as AudioBuffer);

describe('tempo waveform tile cache', () => {
  it('draws exactly the reference path across random views, cold and warm', () => {
    const rate = 16000, data = signal(rate * 400, 7), buffer = source(data, rate), peaks = signal(12000, 3);
    let s = 99; const random = () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s / 2 ** 32; };
    const views: TempoView[] = Array.from({ length: 40 }, () => { const span = 0.01 + random() * 130, lo = random() * (400 - span); return [lo, lo + span]; });
    for (let pass = 0; pass < 2; pass++) for (const view of views) {
      expect(tempoWaveformPath(peaks, 400, buffer, view)).toEqual(referencePath(peaks, 400, buffer, view));
      expect(tempoWaveformPath(peaks, 400, null, view)).toEqual(referencePath(peaks, 400, null, view));
    }
    expect(sampleRangeExtrema(data, 5, 70000)).toEqual([Math.min(0, ...data.subarray(5, 70000).map((v) => v || 0)), Math.max(0, ...data.subarray(5, 70000).map((v) => v || 0))]);
  });

  it('draws exactly the reference path after sweeps past the 4096-tile cap evict and rebuild tiles', () => {
    // 16 kHz × 1100 s = 17.6M samples = 4297 tiles — more than the 4096-tile cap, so each full sweep evicts the
    // song's oldest tiles and the next views mix rebuilt, surviving and partly evicted ranges.
    const rate = 16000, dur = 1100, data = signal(rate * dur, 5), buffer = source(data, rate), peaks = signal(12000, 9);
    expect(data.length / 4096).toBeGreaterThan(4096);
    let s = 7; const random = () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s / 2 ** 32; };
    const views: TempoView[] = [[0, 120], [0.003, 40.7], [1000, 1100], ...Array.from({ length: 12 }, (): TempoView => { const span = 0.01 + random() * 120, lo = random() * (dur - span); return [lo, lo + span]; })];
    const expected = views.map((view) => referencePath(peaks, dur, buffer, view));
    for (let pass = 0; pass < 3; pass++) {
      views.forEach((view, i) => expect(tempoWaveformPath(peaks, dur, buffer, view)).toEqual(expected[i]));
      // Sweep the whole song front to back (pass 0) or back to front (pass 1): either way the first views' tiles go.
      if (pass === 0) sampleRangeExtrema(data, 0, data.length);
      else for (let tile = Math.ceil(data.length / 4096) - 1; tile >= 0; tile--) sampleRangeExtrema(data, tile * 4096, Math.min(data.length, (tile + 1) * 4096));
    }
  });

  it('keeps the tiles of three far-apart two-minute views, so returning to one reads only its column edges', () => {
    const rate = 16000, data = signal(rate * 400, 11);
    let reads = 0;
    const counted = new Proxy(data, { get(target, key) { if (typeof key === 'string' && key.charCodeAt(0) <= 57) reads++; const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value; } });
    const buffer = source(counted, rate), peaks = new Float32Array(12000);
    // 3 × 120 s at 16 kHz = 1407 tiles — nearly three times the old 512-tile cap, which evicted each view's tiles.
    const views: TempoView[] = [[0, 120], [130, 250], [260, 380]];
    const first = views.map((view) => { reads = 0; const path = tempoWaveformPath(peaks, 400, buffer, view).path; return { path, reads }; });
    const again = views.map((view) => { reads = 0; const path = tempoWaveformPath(peaks, 400, buffer, view).path; return { path, reads }; });
    again.forEach((pass, i) => {
      expect(pass.path).toBe(first[i].path);
      expect(first[i].reads).toBeGreaterThanOrEqual(120 * rate);
      expect(pass.reads).toBeLessThan(first[i].reads / 20);
    });
  });
});
