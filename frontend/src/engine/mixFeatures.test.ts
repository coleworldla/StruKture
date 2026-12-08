import { describe, expect, it } from 'vitest';
import { MIX_FRAME, MixFeatureExtractor, biquadCoefs, biquadRun, mixFrameSamples, songCurvesFromPcm } from './mixFeatures';
import { rmsCurve } from './analysis';

/** the fixture both twins measure: cpp/juce_app/tests/test_mix_feature_tap.cpp pins the same frames */
function fixture(n: number, sr: number): Float32Array {
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    x[i] = 0.5 * Math.sin(2 * Math.PI * 57 * t) + 0.3 * Math.sin(2 * Math.PI * 1234.5 * t) + 0.2 * Math.sin(2 * Math.PI * 5321 * t) * (i % 4321 < 2000 ? 1 : 0.25);
  }
  return x;
}

const gainAt = (c: ReturnType<typeof biquadCoefs>, f: number, sr: number) => {
  const w = (2 * Math.PI * f) / sr;
  const re = (a: number[]) => a[0] + a[1] * Math.cos(w) + a[2] * Math.cos(2 * w);
  const im = (a: number[]) => -(a[1] * Math.sin(w) + a[2] * Math.sin(2 * w));
  const num = [c.b0, c.b1, c.b2], den = [1, c.a1, c.a2];
  return Math.hypot(re(num), im(num)) / Math.hypot(re(den), im(den));
};

describe('DECK SYNC › MIX features', () => {
  it('uses Web Audio’s biquads: lowpass and highpass Q in dB, bandpass unity at its centre', () => {
    const sr = 48000;
    expect(gainAt(biquadCoefs('lowpass', 100, 0.9, sr), 0, sr)).toBeCloseTo(1, 9);
    expect(gainAt(biquadCoefs('lowpass', 100, 0.9, sr), 90, sr)).toBeGreaterThan(1);
    expect(gainAt(biquadCoefs('bandpass', 1200, 0.8, sr), 1200, sr)).toBeCloseTo(1, 9);
    expect(gainAt(biquadCoefs('highpass', 4000, 0.8, sr), 0, sr)).toBeLessThan(1e-9);
  });

  it('frames the live stream exactly as the analysis frames a song, whatever the block size', () => {
    const sr = 44100;
    const x = fixture(sr * 2, sr);
    const ex = new MixFeatureExtractor(sr);
    const parts: Float32Array[] = [];
    for (let s = 0, b = 0; s < x.length; b++) { const n = [128, 997, 4096, 31][b % 4]; parts.push(ex.push(x.subarray(s, s + n))); s += n; }
    const live = Float32Array.from(parts.flatMap((p) => Array.from(p)));
    const n = live.length / MIX_FRAME;
    expect(n).toBe(60);
    expect(ex.frameSamples).toBe(mixFrameSamples(sr));
    // the analysis divides each curve by its peak: so does this comparison
    const song = songCurvesFromPcm(x, sr);
    const lowAnalysis = rmsCurve(biquadRun(biquadCoefs('lowpass', 100, 0.9, sr), x), n, ex.frameSamples);
    const lowLive = Float32Array.from({ length: n }, (_, i) => live[i * MIX_FRAME + 1]);
    const peak = Math.max(...lowLive);
    for (let i = 0; i < n; i++) {
      expect(lowLive[i] / peak).toBeCloseTo(lowAnalysis[i], 5);
      expect(lowLive[i] / peak).toBeCloseTo(song.low[i], 5);
    }
  });

  it('gives the frames the native host pins (the C++ twin, same numbers)', () => {
    const sr = 48000;
    const x = fixture(48000, sr);
    const ex = new MixFeatureExtractor(sr);
    const out: number[] = [];
    for (let s = 0; s < x.length; s += 333) out.push(...ex.push(x.subarray(s, Math.min(x.length, s + 333))));
    expect(out.length / MIX_FRAME).toBe(30);
    const pins: [number, number[]][] = [
      [0, [0.441900045, 0.400372565, 0.214851856, 0.174773961]],
      [1, [0.416657567, 0.406456113, 0.214440629, 0.0961977839]],
      [3, [0.432921261, 0.425346047, 0.215844572, 0.171558365]],
      [7, [0.406771004, 0.414266765, 0.21291317, 0.0481176265]],
      [13, [0.422472507, 0.42517668, 0.214399442, 0.127461389]],
      [29, [0.426112384, 0.424544603, 0.214365929, 0.103206843]],
    ];
    for (const [f, v] of pins) for (let k = 0; k < 4; k++) expect(out[f * 4 + k]).toBeCloseTo(v[k], 6);
  });
});
