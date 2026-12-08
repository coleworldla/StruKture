import { describe, expect, it } from 'vitest';
import { blendKeys, type GenBlend } from './blend';
import { generatorDef, runGenerator, syntheticContext } from './registry';
import { valueAfter } from './util';
import { buildLaneModel, verifyLaneModel } from '../lightactBake';
import { sampleKeys, type EvalTrack } from '../parameterEvaluation';
import type { KfPoint } from '../state';

const BLENDS: GenBlend[] = ['replace', 'add', 'multiply', 'max', 'min'];
const run = (id: string, p: Record<string, unknown>, from: number, to: number) => runGenerator(generatorDef(id)!, syntheticContext({ from, to }), p);
const copyLane = (keys: KfPoint[]): KfPoint[] => keys.map((k) => [...k] as KfPoint);

/**
 * What a lane may hold: sorted, finite, 0…1, at most a cut on a beat, every key WRITTEN but the last
 * saying how it plays (the lane's own keys, kept as they were, are `own`) — and the export takes it.
 */
function expectLane(keys: KfPoint[], smooth: boolean, what: string, own: readonly KfPoint[] = []) {
  const kept = new Set(own);
  let stack = 1;
  for (let i = 0; i < keys.length; i++) {
    const [b, v, m] = keys[i];
    expect(Number.isFinite(b) && Number.isFinite(v) && v >= 0 && v <= 1, `${what}: key ${i} finite, 0…1`).toBe(true);
    if (i < keys.length - 1 && !kept.has(keys[i])) expect(typeof m === 'string' && m.length > 0, `${what}: key ${i} at ${b} carries its mode`).toBe(true);
    if (i) {
      expect(b >= keys[i - 1][0], `${what}: sorted at ${i}`).toBe(true);
      stack = b === keys[i - 1][0] ? stack + 1 : 1;
      expect(stack <= 2, `${what}: at most a cut on beat ${b}`).toBe(true);
    }
  }
  const tr: EvalTrack = { id: 'b', name: what, smooth, keys };
  const timing = { beatDur: 0.5 };
  expect(verifyLaneModel(buildLaneModel(tr, timing, [], 40), tr, timing, []).maxDifference, what).toBeLessThan(1e-6);
}

/** The lane sampled outside [from, to] (and on its edges, arriving and leaving) is what it was. */
function expectOutsideUnchanged(before: KfPoint[], after: KfPoint[], smooth: boolean, from: number, to: number, end: number, tol: number, what: string) {
  for (let b = -1; b < from - 1e-9; b += 0.0625) expect(Math.abs(sampleKeys(after, b, smooth) - sampleKeys(before, b, smooth)), `${what}: beat ${b} before the range`).toBeLessThanOrEqual(tol);
  expect(Math.abs(sampleKeys(after, from, smooth) - sampleKeys(before, from, smooth)), `${what}: arriving at ${from}`).toBeLessThanOrEqual(tol);
  for (let b = to + 0.0625; b <= end; b += 0.0625) expect(Math.abs(sampleKeys(after, b, smooth) - sampleKeys(before, b, smooth)), `${what}: beat ${b} after the range`).toBeLessThanOrEqual(tol);
  expect(Math.abs(valueAfter(after, to, smooth) - valueAfter(before, to, smooth)), `${what}: leaving ${to}`).toBeLessThanOrEqual(tol);
}

describe('blending into a lane leaves it alone outside the range', () => {
  it('two sections of CONSTANT in either order: each section keeps its own level (the review scenario)', () => {
    const lane = { keys: [] as KfPoint[], smooth: true };
    lane.keys = blendKeys(lane, run('constant', { value: 0.2 }, 0, 16), { from: 0, to: 16 }).keys;
    lane.keys = blendKeys(lane, run('constant', { value: 0.8 }, 16, 32), { from: 16, to: 32 }).keys;
    expect(sampleKeys(lane.keys, 8, true)).toBeCloseTo(0.2, 9);        // section A is still 0.2 (it used to ramp to 0.8)
    expect(sampleKeys(lane.keys, 24, true)).toBeCloseTo(0.8, 9);
    expectLane(lane.keys, true, 'A then B');
    // B first, then A: B's constant must not turn into a smoothstep from A's level
    const other = { keys: [] as KfPoint[], smooth: true };
    other.keys = blendKeys(other, run('constant', { value: 0.8 }, 16, 32), { from: 16, to: 32 }).keys;
    other.keys = blendKeys(other, run('constant', { value: 0.2 }, 0, 16), { from: 0, to: 16 }).keys;
    for (let b = 16.01; b < 32; b += 0.5) expect(sampleKeys(other.keys, b, true), `beat ${b}`).toBeCloseTo(0.8, 9);
    expect(sampleKeys(other.keys, 8, true)).toBeCloseTo(0.2, 9);
    expectLane(other.keys, true, 'B then A');
  });

  it('a RAMP over 8–16 leaves the linear segment after 16 linear (integrity-1)', () => {
    const lane = { keys: [[0, 0, 'linear'], [8, 0.2, 'linear'], [16, 1, 'linear'], [32, 0, 'linear']] as KfPoint[], smooth: true };
    const out = blendKeys(lane, run('ramp', {}, 8, 16), { from: 8, to: 16 }).keys;
    expect(sampleKeys(out, 20, true)).toBeCloseTo(0.75, 9);           // it was 0.844 (smoothstep) after the old APPLY
    expect(sampleKeys(out, 28, true)).toBeCloseTo(0.25, 9);
    expectOutsideUnchanged(lane.keys, out, true, 8, 16, 34, 1e-9, 'ramp');
    expectLane(out, true, 'ramp');
  });

  // lanes with every kind of seam: an eased segment across `from`, a stepped one across `to`, keys ON the
  // edges (one a cut), keys without a mode on a smooth lane, a lane only on one side
  const LANES: { name: string; keys: KfPoint[]; smooth: boolean; exact: boolean }[] = [
    { name: 'linear across both edges', keys: [[0, 0.1, 'linear'], [5, 0.9, 'linear'], [27, 0.3, 'linear'], [40, 0.6]], smooth: false, exact: false },
    { name: 'keys on both edges, a cut on the end', keys: [[0, 0.3, 'smooth'], [6, 0.7, 'easeout'], [20, 0.1, 'linear'], [20, 0.9, 'bend:0.400'], [36, 0.2]], smooth: true, exact: true },
    { name: 'eased across both edges (mode-less on a smooth lane)', keys: [[0, 0.1], [9, 0.95, 'easein'], [30, 0.2], [40, 0.8]], smooth: true, exact: false },
    { name: 'stepped across the end, bend across the start', keys: [[0, 0.2, 'bend:-0.600'], [10, 0.9, 'linear'], [14, 0.4, 'stepped'], [33, 0.7, 'linear'], [40, 0.1]], smooth: true, exact: false },
    { name: 'only keys after the range', keys: [[24, 0.4, 'smooth'], [30, 0.9]], smooth: true, exact: true },
  ];
  const FROM = 6, TO = 20;
  for (const blend of BLENDS) {
    for (const L of LANES) {
      it(`${blend.toUpperCase()} · ${L.name}: the lane plays the same before ${FROM} and after ${TO}, and the export takes it`, () => {
        for (const gen of [run('sine', {}, FROM, TO), run('constant', { value: 0.55 }, FROM, TO), run('strobe', {}, FROM, TO), run('exp-saw', {}, FROM, TO)]) {
          const lane = { keys: copyLane(L.keys), smooth: L.smooth };
          const res = blendKeys(lane, gen, { from: FROM, to: TO }, blend);
          // keys on the edges are kept exactly; a segment the range cuts into is re-drawn on the 1e-3 grid
          expectOutsideUnchanged(L.keys, res.keys, L.smooth, FROM, TO, 42, L.exact ? 1e-9 : 2e-3, `${blend} · ${L.name}`);
          expectLane(res.keys, L.smooth, `${blend} · ${L.name}`, lane.keys);
          expect(lane.keys, 'the lane itself is not touched').toEqual(L.keys);
          // what went in is in the lane, by reference, and inside the range
          expect(res.written.length).toBe(res.inside);
          const live = new Set(res.keys);
          expect(res.written.every((k) => live.has(k) && k[0] >= FROM && k[0] <= TO)).toBe(true);
        }
      });
    }
  }

  it('with nothing keyed past the range, the new shape\'s last value holds on after it — the lane before it is still untouched', () => {
    const lane = { keys: [[0, 0.3, 'linear'], [4, 0.6]] as KfPoint[], smooth: true };
    const out = blendKeys(lane, run('constant', { value: 0.9 }, 8, 16), { from: 8, to: 16 }).keys;
    expect(sampleKeys(out, 6, true)).toBeCloseTo(0.6, 9);             // before: as it was
    expect(sampleKeys(out, 30, true)).toBeCloseTo(0.9, 9);            // after: nothing was keyed there
    const empty = blendKeys({ keys: [], smooth: true }, run('ramp', {}, 8, 16), { from: 8, to: 16 }).keys;
    expect(empty).toEqual([[8, 0, 'linear'], [16, 1]]);
  });

  it('writes nothing, and changes nothing, when there are no keys to write', () => {
    const keys: KfPoint[] = [[0, 0.3, 'linear'], [4, 0.6, 'linear'], [9, 0.1]];
    const res = blendKeys({ keys, smooth: true }, [], { from: 2, to: 8 });
    expect(res.keys).toEqual(keys);
    expect(res.inside).toBe(0);
  });
});

describe('the range and the keys on one grid (generator-2)', () => {
  it('a range end off the 1e-3 grid never leaves the key a previous APPLY wrote there outside the new one', () => {
    const range = { from: 0, to: 412.3456 };
    const ctx = syntheticContext(range);
    const lane = { keys: [] as KfPoint[], smooth: true };
    lane.keys = blendKeys(lane, runGenerator(generatorDef('ramp')!, ctx, { a: 1, b: 0 }), range).keys;
    lane.keys = blendKeys(lane, runGenerator(generatorDef('constant')!, ctx, { value: 0.5 }), range).keys;
    expect(sampleKeys(lane.keys, 200, true)).toBeCloseTo(0.5, 9);    // it played 0.70: a ramp from a stale key on 412.346
    lane.keys = blendKeys(lane, runGenerator(generatorDef('constant')!, ctx, { value: 0.5 }), range).keys;
    expect(lane.keys).toEqual([[0, 0.5, 'linear'], [412.346, 0.5]]);
    expectLane(lane.keys, true, 'three APPLYs');
  });
});

describe('ADD and MULTIPLY keep the lane\'s own shape (generator-5)', () => {
  const zigzag = (): KfPoint[] => [[0, 0, 'linear'], [4, 1, 'linear'], [8, 0, 'linear'], [12, 1, 'linear'], [16, 0, 'linear'], [32, 0.5]];

  it('ADD a CONSTANT 0.1 onto a zig-zag is the zig-zag lifted by 0.1 (it used to be a straight line)', () => {
    const out = blendKeys({ keys: zigzag(), smooth: true }, run('constant', { value: 0.1 }, 0, 16), { from: 0, to: 16 }, 'add').keys;
    // (held at 1 where the sum passes it: that corner is found exactly, not on the next grid line)
    for (let b = 0; b <= 16; b += 0.05) expect(Math.abs(sampleKeys(out, b, true) - Math.min(1, sampleKeys(zigzag(), b, true) + 0.1)), `beat ${b}`).toBeLessThanOrEqual(0.003);
    expect(out.some((k) => k[0] === 3.6 && k[1] === 1)).toBe(true);
    expectLane(out, true, 'add');
  });

  it('MULTIPLY by a sine is the product everywhere, and a cut in the lane stays a cut', () => {
    const lane: KfPoint[] = [[0, 0.8, 'smooth'], [6, 0.2, 'linear'], [6, 1, 'easeout'], [16, 0.4]];
    const gen = run('sine', { cycleBeats: 8 }, 0, 16);
    const out = blendKeys({ keys: lane, smooth: true }, gen, { from: 0, to: 16 }, 'multiply').keys;
    for (let b = 0; b <= 16; b += 0.05) {
      if (Math.abs(b - 6) < 0.03) continue;
      expect(Math.abs(sampleKeys(out, b, true) - sampleKeys(lane, b, true) * sampleKeys(gen, b, true)), `beat ${b}`).toBeLessThanOrEqual(0.005);
    }
    expect(sampleKeys(out, 6, true)).toBeCloseTo(0.2 * sampleKeys(gen, 6, true), 2);
    expect(valueAfter(out, 6, true)).toBeCloseTo(1 * sampleKeys(gen, 6, true), 2);
    expect(out.some((k, i) => i > 0 && k[0] === 6 && out[i - 1][0] === 6)).toBe(true);
    expectLane(out, true, 'multiply');
  });
});

describe('MAX / MIN over a whole song are quick (generator-4)', () => {
  it('MAX of a constant over a flat lane across 400 beats takes well under a second, and is right', () => {
    const lane = { keys: [[0, 0.2, 'linear'], [400, 0.2]] as KfPoint[], smooth: true };
    const gen = run('constant', { value: 0.7 }, 0, 400);
    const t0 = performance.now();
    const res = blendKeys(lane, gen, { from: 0, to: 400 }, 'max');
    const ms = performance.now() - t0;
    expect(ms, `took ${ms.toFixed(0)} ms`).toBeLessThan(400);
    for (let b = 0; b <= 400; b += 3.7) expect(sampleKeys(res.keys, b, true)).toBeCloseTo(0.7, 9);
    expect(res.keys.length).toBeLessThanOrEqual(3);
  });

  it('MIN of a sine against a zig-zag lane across 400 beats is quick too, and within the tolerance', () => {
    const zz: KfPoint[] = [];
    for (let b = 0; b <= 400; b += 8) zz.push([b, (b / 8) % 2 ? 0.9 : 0.1, 'linear']);
    const gen = run('sine', { cycleBeats: 4 }, 0, 400);
    const t0 = performance.now();
    const out = blendKeys({ keys: zz, smooth: true }, gen, { from: 0, to: 400 }, 'min').keys;
    const ms = performance.now() - t0;
    expect(ms, `took ${ms.toFixed(0)} ms`).toBeLessThan(600);
    for (let b = 0; b <= 400; b += 0.37) expect(Math.abs(sampleKeys(out, b, true) - Math.min(sampleKeys(zz, b, true), sampleKeys(gen, b, true))), `beat ${b}`).toBeLessThanOrEqual(0.012);
  });
});
