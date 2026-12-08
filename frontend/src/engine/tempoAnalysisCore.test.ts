import { describe, expect, it } from 'vitest';
import { runTempoAnalysis } from './tempoAnalysisCore';
import { detectTempoMarkers, estimateBeatAnchor } from './tempoDetection';
import { estimateRangeBpm } from './tempoMap';

function fluxForSong(): Float32Array {
  const flux = new Float32Array(1440);
  for (const [start, end, bpm] of [[0, 24, 123.4], [24, 48, 141.2]]) {
    for (let t = start + 0.1; t < end; t += 60 / bpm) flux[Math.round(t * 30)] = 1;
  }
  return flux;
}

describe('worker tempo computation parity', () => {
  it('returns the same single-range BPM, phase and beat ticks with absolute audio times', async () => {
    const flux = fluxForSong(), original = flux.slice();
    const options = { start: 5.25, end: 23.25, minBpm: 110, maxBpm: 155, auto: false };
    const bpm = estimateRangeBpm(flux, 30, options.start, options.end, options.minBpm, options.maxBpm)!;
    const phase = estimateBeatAnchor(flux, 30, options.start, options.end, bpm)!;
    const progress: number[] = [];
    expect(await runTempoAnalysis(flux, 30, options, (p) => progress.push(p))).toEqual({
      markers: [{ start: 5.25, bpm, anchor: phase.anchor, strength: phase.strength }], beats: phase.beats, warnings: [],
    });
    expect(progress).toEqual([0, 0.8, 1]); expect(flux).toEqual(original);
  });

  it('preserves automatic tempo-change results and warnings without altering the flux', async () => {
    const flux = fluxForSong(), original = flux.slice();
    const options = { start: 0, end: 48, minBpm: 110, maxBpm: 155, auto: true };
    const expected = await detectTempoMarkers(flux, 30, options);
    expect(expected.markers).toHaveLength(2);
    expect(await runTempoAnalysis(flux, 30, options)).toEqual(expected);
    expect(flux).toEqual(original);
  });

  it('returns a reviewable no-beat result for silence and rejects invalid bounds explicitly', async () => {
    const options = { start: 0, end: 30, minBpm: 80, maxBpm: 180, auto: false };
    const flux = new Float32Array(900);
    const silent = await runTempoAnalysis(flux, 30, options);
    expect(silent.markers).toEqual([]); expect(silent.beats).toEqual([]); expect(silent.warnings[0]).toContain('No consistent beat');
    await expect(runTempoAnalysis(flux, 30, { ...options, minBpm: 200 })).rejects.toThrow('BPM limits');
    await expect(runTempoAnalysis(flux, 30, { ...options, end: 3 })).rejects.toThrow('at least four seconds');
    await expect(runTempoAnalysis(flux, NaN, options)).rejects.toThrow('invalid timing');
  });
});
