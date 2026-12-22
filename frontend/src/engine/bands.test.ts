import { describe, expect, it } from 'vitest';
import { anBin, anDb, AN_DB, autoCurveFor, fft, hitsFor } from './bands';
import { FPS } from './analysis';

describe('fft', () => {
  it('finds a single tone in the right bin', () => {
    const N = 1024;
    const re = new Float32Array(N);
    const im = new Float32Array(N);
    const k = 64;
    for (let i = 0; i < N; i++) re[i] = Math.sin((2 * Math.PI * k * i) / N);
    fft(re, im);
    let best = 0;
    let bestK = -1;
    for (let b = 0; b < N / 2; b++) { const m = Math.hypot(re[b], im[b]); if (m > best) { best = m; bestK = b; } }
    expect(bestK).toBe(k);
    expect(best).toBeCloseTo(N / 2, 0);
  });
});

describe('band math', () => {
  it('maps frequency to bins and magnitudes to a clamped dB scale', () => {
    expect(anBin(1000, 48000)).toBe(Math.round((1000 * 1024) / 48000));
    expect(anBin(0, 48000)).toBe(1);
    expect(anBin(1e6, 48000)).toBe(511);
    expect(anDb(1)).toBe(0);
    expect(anDb(0)).toBe(-AN_DB);
    expect(anDb(0.1)).toBeCloseTo(-20, 6);
  });

  it('detects rising edges above threshold with a 90 ms hold-off', () => {
    const cur = new Float32Array(FPS * 2).fill(-30);
    for (let f = 10; f < 14; f++) cur[f] = -5;   // hit at 10/30 s
    for (let f = 11; f < 12; f++) cur[f] = -8;
    cur[40] = -5;                                // hit at 40/30 s
    cur[42] = -5;                                // re-trigger 2 frames later: inside the 90 ms hold-off, suppressed
    cur[50] = -5;                                // 10 frames later: a new hit
    const hits = hitsFor(cur, -12);
    expect(hits).toEqual([10 / FPS, 40 / FPS, 50 / FPS]);
  });

  it('a sound that is there from the first frame is a hit at 0:00 [0.64.0]', () => {
    const cur = new Float32Array(FPS * 2).fill(-30);
    for (let f = 0; f < 6; f++) cur[f] = -5;                     // the song starts on its first kick
    cur[40] = -5;
    expect(hitsFor(cur, -12)).toEqual([0, 40 / FPS]);
    cur.fill(-30); cur[1] = -5;
    expect(hitsFor(cur, -12)).toEqual([1 / FPS]);
  });

  it('classifies envelopes into curves like the prototype', () => {
    expect(autoCurveFor(0, 1, 0.2)).toBe('hit');
    expect(autoCurveFor(0, 1, 0.8)).toBe('pluck');
    expect(autoCurveFor(0, 2, 2)).toBe('slow');
    expect(autoCurveFor(0, 4, 3)).toBe('hold');
    expect(autoCurveFor(1.2, 2, 2)).toBe('ramp');
  });
});
