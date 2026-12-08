import { describe, expect, it } from 'vitest';
import { detectTempoMarkers, estimateBeatAnchor } from './tempoDetection';

const FPS = 30;
function pulseSong(duration: number, sections: { start: number; end: number; bpm: number; phase?: number }[]): Float32Array {
  const flux = new Float32Array(Math.ceil(duration * FPS));
  for (const { start, end, bpm, phase = 0.1 } of sections) {
    for (let t = start + phase; t < end; t += 60 / bpm) flux[Math.round(t * FPS)] = 1;
  }
  return flux;
}

describe('automatic tempo and beat proposals', () => {
  it('detects noninteger BPM with onset anchors, bounded ordered ticks, and no input mutation', async () => {
    const flux = pulseSong(48, [{ start: 0, end: 48, bpm: 123.4 }]);
    const original = flux.slice(), progress: number[] = [];
    const result = await detectTempoMarkers(flux, FPS, { start: 5, end: 43, minBpm: 110, maxBpm: 145, onProgress: (p) => progress.push(p) });
    expect(result.markers).toHaveLength(1);
    expect(result.markers[0].start).toBe(5);
    expect(result.markers[0].bpm).toBeCloseTo(123.4, 0);
    expect(flux[Math.round(result.markers[0].anchor * FPS)]).toBe(1);
    expect(result.markers[0].strength).toBeGreaterThan(0.3);
    expect(result.beats.length).toBeGreaterThan(70);
    expect(result.beats.every((t, i) => t >= 5 && t < 43 && (!i || t > result.beats[i - 1]))).toBe(true);
    const supported = result.beats.filter((t) => {
      const index = Math.round(t * FPS);
      return flux[index - 1] || flux[index] || flux[index + 1];
    });
    expect(supported.length / result.beats.length).toBeGreaterThan(0.9);
    expect(flux).toEqual(original);
    expect(progress[0]).toBe(0); expect(progress.at(-1)).toBe(1);
    expect(progress.every((p, i) => p >= 0 && p <= 1 && (!i || p >= progress[i - 1]))).toBe(true);
  });

  it('finds a persistent tempo change and restarts the beat phase at an observed onset', async () => {
    const flux = pulseSong(72, [{ start: 0, end: 36, bpm: 118.7 }, { start: 36, end: 72, bpm: 143.2, phase: 0.2 }]);
    const result = await detectTempoMarkers(flux, FPS, { start: 0, end: 72, minBpm: 100, maxBpm: 155 });
    expect(result.markers).toHaveLength(2);
    expect(result.markers[0].bpm).toBeCloseTo(118.7, 0);
    expect(result.markers[1].bpm).toBeCloseTo(143.2, 0);
    expect(Math.abs(result.markers[1].start - 36.2)).toBeLessThan(1.2);
    expect(result.markers[1].anchor).toBeGreaterThanOrEqual(result.markers[1].start);
    expect(flux[Math.round(result.markers[1].anchor * FPS)]).toBe(1);
    expect(result.beats.filter((t) => t > 45).length).toBeGreaterThan(55);
  });

  it('keeps one tempo through changing accents instead of emitting half/double-time changes', async () => {
    const flux = pulseSong(72, [{ start: 0, end: 72, bpm: 120 }]);
    let beat = 0;
    for (let i = 0; i < flux.length; i++) {
      if (!flux[i]) continue;
      if (i / FPS >= 24 && i / FPS < 48 && beat % 2) flux[i] = 0.32;
      beat++;
    }
    const result = await detectTempoMarkers(flux, FPS, { start: 0, end: 72, minBpm: 60, maxBpm: 180 });
    expect(result.markers).toHaveLength(1); expect(result.markers[0].bpm).toBeCloseTo(120, 0);
  });

  it('reports weak sections and places the anchor inside the musical evidence', async () => {
    const flux = pulseSong(48, [{ start: 18, end: 48, bpm: 128 }]);
    const result = await detectTempoMarkers(flux, FPS, { start: 0, end: 48, minBpm: 110, maxBpm: 150 });
    expect(result.markers).toHaveLength(1);
    expect(result.markers[0].anchor).toBeGreaterThanOrEqual(18);
    expect(result.warnings.some((w) => w.includes('weak or irregular'))).toBe(true);
  });

  it('rejects silence, constant energy, and irregular noise instead of inventing markers', async () => {
    let seed = 12345;
    const noise = Float32Array.from({ length: 900 }, () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; });
    for (const flux of [new Float32Array(900), new Float32Array(900).fill(0.5), noise]) {
      const result = await detectTempoMarkers(flux, FPS, { start: 0, end: 30, minBpm: 60, maxBpm: 180 });
      expect(result.markers).toEqual([]); expect(result.beats).toEqual([]); expect(result.warnings.length).toBeGreaterThan(0);
    }
  });

  it('rejects short/invalid spans, nonfinite flux and invalid analysis settings', async () => {
    const flux = pulseSong(30, [{ start: 0, end: 30, bpm: 120 }]);
    const valid = { start: 0, end: 30, minBpm: 60, maxBpm: 180 };
    for (const patch of [{ end: 3 }, { start: -1 }, { end: 31 }, { start: 10, end: 10 }, { minBpm: 180 }, { maxBpm: 301 }, { windowSec: NaN }, { hopSec: 0 }]) {
      const result = await detectTempoMarkers(flux, FPS, { ...valid, ...patch });
      expect(result.markers).toEqual([]); expect(result.warnings.length).toBeGreaterThan(0);
    }
    expect((await detectTempoMarkers(flux, NaN, valid)).markers).toEqual([]);
    flux[50] = NaN;
    expect((await detectTempoMarkers(flux, FPS, valid)).markers).toEqual([]);
  });

  it('supports a short but sufficiently rhythmic selected span', async () => {
    const flux = pulseSong(6, [{ start: 0, end: 6, bpm: 120 }]);
    const result = await detectTempoMarkers(flux, FPS, { start: 0, end: 6, minBpm: 100, maxBpm: 140 });
    expect(result.markers).toHaveLength(1); expect(result.markers[0].bpm).toBeCloseTo(120, 0);
  });

  it('estimates beat phase for a supplied tempo without assigning a meter downbeat', () => {
    const flux = pulseSong(20, [{ start: 0, end: 20, bpm: 127.3, phase: 0.23 }]);
    const phase = estimateBeatAnchor(flux, FPS, 3, 18, 127.3);
    expect(phase).not.toBeNull();
    expect(phase!.anchor).toBeGreaterThanOrEqual(3); expect(phase!.anchor).toBeLessThan(18);
    expect(flux[Math.round(phase!.anchor * FPS)]).toBe(1);
    expect(phase!.beats.every((t) => t >= 3 && t < 18)).toBe(true);
    expect(estimateBeatAnchor(new Float32Array(600), FPS, 0, 20, 120)).toBeNull();
    expect(estimateBeatAnchor(flux, FPS, 0, 3, 120)).toBeNull();
    expect(estimateBeatAnchor(flux, FPS, 0, 20, NaN)).toBeNull();
  });

  it('honors cancellation before starting and yields between windows for UI cancellation', async () => {
    const flux = pulseSong(120, [{ start: 0, end: 120, bpm: 120 }]);
    const aborted = new AbortController(); aborted.abort();
    await expect(detectTempoMarkers(flux, FPS, { start: 0, end: 120, minBpm: 60, maxBpm: 180, signal: aborted.signal })).rejects.toMatchObject({ name: 'AbortError' });
    const controller = new AbortController();
    let windowsSeen = 0;
    const detection = detectTempoMarkers(flux, FPS, {
      start: 0, end: 120, minBpm: 60, maxBpm: 180, signal: controller.signal,
      onProgress: (p) => { if (p > 0 && ++windowsSeen === 1) setTimeout(() => controller.abort(), 0); },
    });
    await expect(detection).rejects.toMatchObject({ name: 'AbortError' });
    expect(windowsSeen).toBe(1);
  });
});
