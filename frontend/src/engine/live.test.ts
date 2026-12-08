import { describe, expect, it } from 'vitest';
import { detectHit, foldDbBins, LIVE_BANDS, liveBandDb, liveBandFreq, valsFromSpectrum } from './live';
import { liveDbAt } from './drawLive';
import { AN_DB } from './bands';

describe('live analysis', () => {
  it('folds analyser dB bins into 64 log bands with the peak where the tone is', () => {
    const sr = 48000;
    const fft = 2048;
    const bins = new Float32Array(fft / 2).fill(-100);
    const k1k = Math.round((1000 * fft) / sr);
    bins[k1k] = -6; bins[k1k - 1] = -12; bins[k1k + 1] = -12;
    const out = foldDbBins(bins, sr, fft, new Float32Array(LIVE_BANDS));
    let best = 0;
    for (let b = 1; b < LIVE_BANDS; b++) if (out[b] > out[best]) best = b;
    expect(liveBandFreq(best)).toBeGreaterThan(850);
    expect(liveBandFreq(best)).toBeLessThan(1200);
    expect(out[best]).toBeGreaterThan(0.5);
    expect(out[0]).toBe(0);
    // interpolated readout at 1 kHz is near the band peak, in dB
    expect(liveDbAt(1000, out)).toBeGreaterThan(out[best] * AN_DB - AN_DB - 6);
  });

  it('measures band levels from the frame and derives lane values', () => {
    const spec = new Float32Array(LIVE_BANDS);
    for (let b = 0; b < LIVE_BANDS; b++) spec[b] = liveBandFreq(b) < 200 ? 0.9 : 0.1;
    const bass = liveBandDb({ id: 'x', name: 'BASS', lo: 40, hi: 120, thr: -12, smooth: 0, color: '#fff' }, spec);
    const high = liveBandDb({ id: 'y', name: 'HIGH', lo: 4000, hi: 12000, thr: -12, smooth: 0, color: '#fff' }, spec);
    expect(bass).toBeCloseTo(0.9 * AN_DB - AN_DB, 5);
    expect(high).toBeCloseTo(0.1 * AN_DB - AN_DB, 5);
    const v = valsFromSpectrum(spec, new Float32Array(LIVE_BANDS));
    expect(v.low).toBeCloseTo(0.9, 5);
    expect(v.high).toBeCloseTo(0.1, 5);
    expect(v.onset).toBeGreaterThan(0);
    expect(v.brightness).toBeLessThan(0.5);
  });

  it('fires hits on the rising edge only, at least 90 ms apart', () => {
    expect(detectHit('h', -20, -12, 0)).toBe(false);
    expect(detectHit('h', -6, -12, 10)).toBe(true);
    expect(detectHit('h', -6, -12, 20)).toBe(false);   // still above
    expect(detectHit('h', -20, -12, 30)).toBe(false);
    expect(detectHit('h', -6, -12, 50)).toBe(false);   // rising edge but < 90 ms
    expect(detectHit('h', -20, -12, 60)).toBe(false);
    expect(detectHit('h', -6, -12, 200)).toBe(true);
  });
});
