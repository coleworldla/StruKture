import { describe, expect, it } from 'vitest';
import { bestLag, bestLagIn, correlate, CURVE_FPS, measureAlignment, normalise } from './songAlign';

const SR = 8000;

/** A deterministic pseudo-track: bursts of noise on a grid, the way a mix has hits. */
function track(seconds: number, seed = 1): { pcm: Float32Array; curve: Float32Array } {
  let s = seed >>> 0;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 0xffffffff - 0.5; };
  const pcm = new Float32Array(Math.round(seconds * SR));
  const curve = new Float32Array(Math.round(seconds * CURVE_FPS));
  for (let hit = 0; hit * 0.25 < seconds; hit++) {
    const t = hit * 0.25 + (hit % 3) * 0.013;
    const gain = 0.2 + ((hit * 37) % 11) / 11;
    const start = Math.round(t * SR);
    for (let i = 0; i < SR * 0.12 && start + i < pcm.length; i++) pcm[start + i] += gain * rnd() * Math.exp(-i / (SR * 0.03));
    const f = Math.round(t * CURVE_FPS);
    if (f < curve.length) curve[f] += gain;
  }
  for (let i = 0; i < pcm.length; i++) pcm[i] += rnd() * 0.002;      // a little floor everywhere
  return { pcm, curve };
}

const cutHead = (x: Float32Array, n: number) => x.slice(n);

describe('songAlign — where one recording sits inside another [0.22.9]', () => {
  it('correlates exactly like the definition, at every lag', () => {
    const a = Float32Array.from([1, 2, 3, 4, 5, 6]);
    const b = Float32Array.from([0, 1, 2]);
    const got = correlate(a, b);
    for (let k = 0; k < got.length; k++) {
      const lag = k - (b.length - 1);
      let want = 0;
      for (let i = 0; i < b.length; i++) { const j = i + lag; if (j >= 0 && j < a.length) want += a[j] * b[i]; }
      expect(got[k]).toBeCloseTo(want, 3);
    }
  });

  it('normalises to zero mean and unit norm, and survives a flat signal', () => {
    const n = normalise(Float32Array.from([2, 4, 6, 8]));
    expect(n.reduce((s, v) => s + v, 0)).toBeCloseTo(0, 6);
    expect(Math.sqrt(n.reduce((s, v) => s + v * v, 0))).toBeCloseTo(1, 6);
    expect(Array.from(normalise(new Float32Array(4)))).toEqual([0, 0, 0, 0]);
  });

  it('finds a known shift in both directions, and a window inside a longer reference', () => {
    const { pcm } = track(4);
    expect(bestLag(pcm, cutHead(pcm, 800)).lag).toBe(800);
    expect(bestLag(cutHead(pcm, 800), pcm).lag).toBe(-800);
    const hit = bestLagIn(pcm, pcm.subarray(1600, 1600 + 2000));
    expect(hit.lag).toBe(1600);
    expect(hit.peak).toBeGreaterThan(0.99);
  });

  it('a louder passage elsewhere does not win over the one that matches', () => {
    const { pcm } = track(6);
    const loud = Float32Array.from(pcm);
    for (let i = 3 * SR; i < 4 * SR; i++) loud[i] *= 8;              // a chorus twice as loud as the verse we look for
    const seg = pcm.subarray(SR, SR + SR);                           // the verse at 1 s
    expect(bestLagIn(loud, seg).lag).toBe(SR);
  });

  it('the same master with its head cut: the offset is exact to the sample and every window agrees', () => {
    const old = track(24);
    const cut = 5;
    const fresh = { pcm: cutHead(old.pcm, cut * SR), curve: cutHead(old.curve, cut * CURVE_FPS) };
    const a = measureAlignment({
      source: { ...old, sampleRate: SR, duration: 24 },
      target: { ...fresh, sampleRate: SR, duration: 24 - cut },
    });
    expect(a.from).toBe('samples');
    expect(a.offset).toBeCloseTo(cut, 6);
    expect(a.sameMaster).toBe(true);
    expect(a.disagrees).toBe(false);
    expect(a.spread).toBe(0);
    expect(a.peak).toBeGreaterThan(0.98);
    expect(a.note).toMatch(/The same master: the new song starts 5\.000 s into the old one, and all \d+ windows agree to the sample/);
  });

  it('a different master of the same performance still lines up, and is not called the same audio', () => {
    const old = track(24);
    const pcm = Float32Array.from(cutHead(old.pcm, 2 * SR));
    let s = 99;
    const rnd = () => { s = (s * 1103515245 + 12345) >>> 0; return s / 0xffffffff - 0.5; };
    let y = 0;
    for (let i = 0; i < pcm.length; i++) {                                          // re-mastered: filtered, squashed, noisier
      y = 0.6 * y + 0.4 * pcm[i];
      pcm[i] = Math.tanh((y * 1.2 + pcm[i] * 0.5) * 3) * 0.4 + rnd() * 0.02;
    }
    const a = measureAlignment({
      source: { ...old, sampleRate: SR, duration: 24 },
      target: { pcm, curve: cutHead(old.curve, 2 * CURVE_FPS), sampleRate: SR, duration: 22 },
    });
    expect(a.offset).toBeCloseTo(2, 6);                                             // still exact to the sample
    expect(a.peak).toBeLessThan(0.98);
    expect(a.sameMaster).toBe(false);
    expect(a.disagrees).toBe(false);
    expect(a.matched).toBe(a.windows.length);
    expect(a.note).toMatch(/windows agree to the sample \(correlation 0\.9\d — a different master/);
  });

  it('a cut INSIDE the song is not papered over: the windows disagree and it says so', () => {
    const old = track(30);
    const head = old.pcm.slice(0, 8 * SR);
    const tail = old.pcm.slice(16 * SR);
    const pcm = new Float32Array(head.length + tail.length);
    pcm.set(head); pcm.set(tail, head.length);
    const curve = new Float32Array(old.curve.length - 8 * CURVE_FPS);
    curve.set(old.curve.slice(0, 8 * CURVE_FPS));
    curve.set(old.curve.slice(16 * CURVE_FPS), 8 * CURVE_FPS);
    const a = measureAlignment({
      source: { ...old, sampleRate: SR, duration: 30 },
      target: { pcm, curve, sampleRate: SR, duration: pcm.length / SR },
    });
    expect(a.disagrees).toBe(true);
    expect(a.sameMaster).toBe(false);
    // the windows before the cut match nothing at the offset the rest of the song agrees on,
    // and the note names where they are - that is where the edit is
    expect(a.unmatched.length).toBeGreaterThanOrEqual(3);
    expect(a.unmatched.every((w) => w.at < 8)).toBe(true);
    expect(a.matched).toBe(a.windows.length - a.unmatched.length);
    expect(a.note).toMatch(/do not line up the same way all through/);
  });

  it('with no audio it still answers from the analysis curves, and says that is all it had', () => {
    const old = track(24);
    const a = measureAlignment({
      source: { curve: old.curve, sampleRate: SR, duration: 24 },
      target: { curve: cutHead(old.curve, 5 * CURVE_FPS), sampleRate: SR, duration: 19 },
    });
    expect(a.from).toBe('curves');
    expect(a.offset).toBeCloseTo(5, 2);
    expect(a.windows).toEqual([]);
    expect(a.note).toMatch(/analysis curves only/);
  });

  it('an offset given by hand is checked against the audio, not taken on trust', () => {
    const old = track(24);
    const fresh = cutHead(old.pcm, 5 * SR);
    const a = measureAlignment({
      source: { ...old, sampleRate: SR, duration: 24 },
      target: { pcm: fresh, curve: cutHead(old.curve, 5 * CURVE_FPS), sampleRate: SR, duration: 19 },
      guess: 4.5,                                            // half a second out: the windows correct it
    });
    expect(a.offset).toBeCloseTo(5, 6);
    expect(a.sameMaster).toBe(true);
  });

  it('two different recordings do not become one because their curves agree', () => {
    // the hardest case for the coarse pass: two takes with the same hits in the same places, so the
    // analysis curves line up perfectly at lag 0 - and not one sample of audio matches
    const a = track(20, 1);
    const b = track(20, 7777);
    const out = measureAlignment({
      source: { ...a, sampleRate: SR, duration: 20 },
      target: { ...b, sampleRate: SR, duration: 20 },
    });
    expect(out.sameMaster).toBe(false);
    expect(out.disagrees).toBe(true);
    expect(out.matched).toBe(0);
    expect(out.peak).toBeLessThan(0.3);                      // what the samples said, not the curves
    expect(out.note).toMatch(/do not line up the same way all through/);
  });

  it('silence proves nothing: a window of digital black is left out', () => {
    const old = track(24);
    const fresh = Float32Array.from(cutHead(old.pcm, 5 * SR));
    fresh.fill(0, 0, 4 * SR);                                 // the new file opens with four seconds of nothing
    const a = measureAlignment({
      source: { ...old, sampleRate: SR, duration: 24 },
      target: { pcm: fresh, curve: cutHead(old.curve, 5 * CURVE_FPS), sampleRate: SR, duration: 19 },
    });
    // a window inside the silence is left out entirely; the one straddling it finds nothing and is
    // named rather than counted as a match - the offset still comes out exact
    expect(a.windows.some((w) => w.at + 2 <= 4)).toBe(false);
    expect(a.offset).toBeCloseTo(5, 6);
    expect(a.disagrees).toBe(false);
    expect(a.sameMaster).toBe(false);
    expect(a.note).toMatch(/match nothing here - silence, or music the old recording does not have|match nothing here/);
  });
});
