/**
 * 0.25.0 — sampleKeysSorted: sampleKeys by binary search, for lanes KNOWN to be sorted (the baker proves its lanes are,
 * lightactBake.buildLaneModel). It must be Object.is-equal to the scanning sampleKeys on every sorted lane at every
 * beat — NaN and ±Infinity included, stacks of two and three keys on one beat, every mode and malformed ones, both lane
 * defaults — because the export's verify (wave 3) will switch to it and the export must not move by a bit.
 */
import { describe, expect, it } from 'vitest';
import { evaluateScalar, evaluateScalarSorted, sampleKeys, sampleKeysSorted, type EvalMood, type EvalTrack } from './parameterEvaluation';
import type { KfPoint } from './state';

/** A seeded generator (mulberry32): the same lanes every run. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MODES: (string | undefined)[] = [
  undefined, undefined, 'linear', 'smooth', 'stepped', 'easein', 'easeout', 'bend:0.35', 'bend:-0.8', 'bend:0.12345678', 'bend:1', 'bend:-1',
  'bend:0.0003', 'bend:abc', 'nonsense', '', 'BEND:0.5', 'constructor',
  // 0.26.0 — the EASE kind beside the corpus: in the box, on its edges, a named point spelled as an ease, clamped past it, and malformed ones that play straight
  'ease:2,0.5', 'ease:0.3,1.9', 'ease:1.2345678,0.5', 'ease:3,3', 'ease:0,0', 'ease:1,1', 'ease:3,0', 'ease:7,-2', 'ease:1e-7,2.5', 'ease:', 'ease:1', 'ease:1,', 'ease:,1', 'ease:a,b', 'ease:1,2,3', 'ease:NaN,1', 'ease:Infinity,0', 'ease: 1, 2',
];

/** A sorted lane: steps of every size (a millionth of a beat, a thousandth, whole beats), stacks of 2–3 keys on one beat. */
function sortedLane(r: () => number): KfPoint[] {
  const keys: KfPoint[] = [];
  const n = 1 + Math.floor(r() * 40);
  let b = r() * 8 - 4;
  for (let i = 0; i < n; i++) {
    const x = r();
    if (i > 0) b = x < 0.15 ? b : x < 0.22 ? b + 1e-7 : x < 0.35 ? Math.round((b + 0.001) * 1000) / 1000 : b + r() * 4;
    const stack = i > 0 && r() < 0.15 ? 1 + Math.floor(r() * 2) : 0;       // 1 or 2 more keys on this very beat
    for (let s = 0; s <= stack && keys.length < 60; s++) {
      const m = MODES[Math.floor(r() * MODES.length)];
      const v = r() < 0.1 ? Math.round(r()) : r();
      keys.push(m === undefined ? [b, v] : [b, v, m]);
    }
  }
  return keys;
}

function beatsFor(keys: KfPoint[], r: () => number): number[] {
  const out: number[] = [NaN, Infinity, -Infinity, keys[0][0] - 1, keys[keys.length - 1][0] + 1];
  for (const [b] of keys) out.push(b, b - 1e-12, b + 1e-12);
  const lo = keys[0][0] - 0.5, hi = keys[keys.length - 1][0] + 0.5;
  for (let i = 0; i < 1000; i++) out.push(lo + (hi - lo) * r());
  return out;
}

describe('sampleKeysSorted ≡ sampleKeys on sorted lanes (Object.is)', () => {
  it('2,000 seeded sorted lanes × every key beat, ±1e-12 around it, before, after, NaN, ±Infinity and 1,000 random beats, both lane defaults', () => {
    const r = rng(250);
    let n = 0, stacks = 0;
    for (let lane = 0; lane < 2000; lane++) {
      const keys = sortedLane(r);
      for (let i = 1; i < keys.length; i++) {
        if (keys[i][0] < keys[i - 1][0]) throw new Error('the fixture must be sorted');
        if (keys[i][0] === keys[i - 1][0]) stacks++;
      }
      const smooth = r() < 0.5;
      for (const b of beatsFor(keys, r)) {
        const want = sampleKeys(keys, b, smooth), got = sampleKeysSorted(keys, b, smooth);
        if (!Object.is(got, want)) expect({ lane, keys, b, smooth, got }).toEqual({ lane, keys, b, smooth, got: want });
        n++;
      }
    }
    expect(n).toBeGreaterThan(2000 * 1000);
    expect(stacks).toBeGreaterThan(1000);                                   // the stacks really are in there
  });

  it('the guards: empty and missing lanes are 0, one key holds everywhere, the default lane default is smooth', () => {
    for (const b of [NaN, -Infinity, 0, 3, Infinity]) {
      expect(sampleKeysSorted([], b)).toBe(sampleKeys([], b));
      expect(sampleKeysSorted(undefined, b)).toBe(sampleKeys(undefined, b));
      expect(Object.is(sampleKeysSorted([[2, 0.4]], b), sampleKeys([[2, 0.4]], b))).toBe(true);
    }
    const keys: KfPoint[] = [[0, 0], [4, 1]];
    expect(sampleKeysSorted(keys, 1)).toBe(sampleKeys(keys, 1));                // smooth by default, as sampleKeys
    expect(sampleKeysSorted(keys, 1)).not.toBe(sampleKeysSorted(keys, 1, false));
  });

  it('evaluateScalarSorted ≡ evaluateScalar, with moods and a tempo map', () => {
    const r = rng(7);
    const tempoMap = [{ start: 0, bpm: 120 }, { start: 4, bpm: 90, anchor: 4.2 }, { start: 9, bpm: 150 }];
    const moods: EvalMood[] = [
      { weight: 0.4, mods: { 'name:beam': { gain: 0.5, offset: 0.1, invert: false }, 'id:b': { gain: 1, offset: 0, invert: true } } },
      { weight: 1, mods: { 'name:beam': { gain: 1.3, offset: -0.05, invert: true } } },
      { weight: 0, mods: { 'name:beam': { gain: 0, offset: 0, invert: false } } },
    ];
    let n = 0;
    for (let lane = 0; lane < 200; lane++) {
      const keys = sortedLane(r);
      const tr: EvalTrack = { id: lane % 2 ? 'b' : 'a', name: lane % 3 ? 'Beam' : '', smooth: r() < 0.5, keys };
      for (const timing of [{ beatDur: 0.5 }, { beatDur: 0.5, tempoMap }, { beatDur: 0.4137 }]) {
        for (let i = 0; i < 200; i++) {
          const t = r() * 30 - 5;
          const want = evaluateScalar(tr, timing, moods, t), got = evaluateScalarSorted(tr, timing, moods, t);
          if (!Object.is(got, want)) expect({ lane, t, got }).toEqual({ lane, t, got: want });
          n++;
        }
      }
    }
    // a keyless lane plays its constant, or 0
    const empty: EvalTrack = { id: 'c', name: 'Beam', smooth: true, keys: [] };
    expect(evaluateScalarSorted(empty, { beatDur: 0.5 }, moods, 3, 0.37)).toBe(evaluateScalar(empty, { beatDur: 0.5 }, moods, 3, 0.37));
    expect(evaluateScalarSorted(empty, { beatDur: 0.5 }, moods, 3)).toBe(evaluateScalar(empty, { beatDur: 0.5 }, moods, 3));
    expect(n).toBe(200 * 3 * 200);
  });

  it('a 200k-key lane sampled 200k times takes under 200 ms (the scan would take minutes)', () => {
    const keys: KfPoint[] = [];
    for (let i = 0; i < 200_000; i++) keys.push([i / 16, (i % 97) / 96, i % 5 === 0 ? 'smooth' : 'linear']);
    const end = keys[keys.length - 1][0];
    // warm up, then time
    let sum = 0;
    for (let i = 0; i < 20_000; i++) sum += sampleKeysSorted(keys, (end * i) / 20_000, false);
    const t0 = performance.now();
    for (let i = 0; i < 200_000; i++) sum += sampleKeysSorted(keys, (end * i) / 200_000, false);
    const ms = performance.now() - t0;
    expect(Number.isFinite(sum)).toBe(true);
    expect(ms).toBeLessThan(200);
    // and it is the scan's answer (a few beats checked against it — the whole lane would be the minutes above)
    for (const b of [0, 1e-3, end / 3, end / 2 + 1 / 32, end - 1e-3, end]) expect(Object.is(sampleKeysSorted(keys, b, false), sampleKeys(keys, b, false))).toBe(true);
  });
});
