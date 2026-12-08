import { describe, expect, it } from 'vitest';
import { COST_CHIP_MIN, COST_NEAR, costLevel, estimateNativeKeys, EXPORT_NATIVE_KEY_LIMIT, formatCost, LANE_NATIVE_KEY_LIMIT } from './cost';
import { DEFAULT_SHAPE, shapeKeys } from './legacy';
import { bakeLane, float32 } from '../lightactBake';
import type { EvalMood, EvalSnapshot, EvalTrack } from '../parameterEvaluation';
import type { KfPoint } from '../state';

// the calibration's setting: 120 BPM, 480 beats (4 minutes), the default error target
const beatDur = 0.5, beats = 480;
const timing = { beatDur };
const D = float32(beats * beatDur);
const lane = (keys: KfPoint[], o: Partial<EvalTrack> = {}): EvalTrack => ({ id: 't', name: 'lane', smooth: true, keys, ...o });
const sine = (cycleBeats: number) => shapeKeys({ ...DEFAULT_SHAPE(), wave: 'sine', cycleBeats }, { from: 0, to: beats });
/** What the export really writes for the lane (the baker, not the estimate). */
const baked = (tr: EvalTrack, moods: EvalMood[] = []) => {
  const s: EvalSnapshot = { evaluatorVersion: 'x', songId: 's', songTitle: 's', durationSeconds: D, timing, tracks: [tr], groups: [], moods, capturedAt: '' };
  return bakeLane(s, tr.id, { durationSeconds: D, errorTarget: 1e-4 }).nativeKeyCount;
};
const within = (est: number, real: number, lo: number, hi: number) => { expect(est / real).toBeGreaterThanOrEqual(lo); expect(est / real).toBeLessThanOrEqual(hi); };

describe('estimateNativeKeys — what a lane will cost LightAct, before it is baked [0.25.0]', () => {
  it('GENERATOR sines of a 4, 2, 1 and ½-beat cycle come out within ×0.7…1.4 of what the baker writes (60,481 / 120,961 / 241,921 / 483,953)', () => {
    const real: [number, number][] = [[4, 60_481], [2, 120_961], [1, 241_921], [0.5, 483_953]];
    for (const [cyc, n] of real) within(estimateNativeKeys(lane(sine(cyc)), timing, []), n, 0.7, 1.4);
    // the ½-beat sine is past what a LightAct lane takes; the 1-beat one is near it
    expect(costLevel(estimateNativeKeys(lane(sine(0.5)), timing, []))).toBe('over');
    expect(costLevel(estimateNativeKeys(lane(sine(1)), timing, []))).toBe('near');
    expect(costLevel(estimateNativeKeys(lane(sine(4)), timing, []))).toBe('ok');
  });

  it('a ½-beat triangle, a 5,000-key walk, steps and bends come out within ×0.3…2 of the baker', () => {
    const tri = lane(shapeKeys({ ...DEFAULT_SHAPE(), wave: 'triangle', cycleBeats: 0.5 }, { from: 0, to: beats }));
    within(estimateNativeKeys(tri, timing, []), baked(tri), 0.3, 2);
    let x = 0.5, seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const walk = lane(Array.from({ length: 5000 }, (_, i): KfPoint => { x = Math.max(0, Math.min(1, x + (rnd() - 0.5) * 0.002)); return [Math.round((i * beats / 5000) * 1000) / 1000, Math.round(x * 1000) / 1000, 'linear']; }));
    within(estimateNativeKeys(walk, timing, []), baked(walk), 0.3, 2);
    const steps = lane(shapeKeys({ ...DEFAULT_SHAPE(), wave: 'random', cycleBeats: 1, steps: 4 }, { from: 0, to: beats }));
    within(estimateNativeKeys(steps, timing, []), baked(steps), 0.3, 2);
    for (const tau of [0.1, -0.6, 0.9]) {
      const bent = lane(Array.from({ length: 121 }, (_, i): KfPoint => [i * 4, i % 2 ? 0.9 : 0.1, `bend:${tau}`]));
      within(estimateNativeKeys(bent, timing, []), baked(bent), 0.3, 2);
    }
  });

  it('counts what it can count: a keyless lane is two keys, a flat or straight segment one, a jump two', () => {
    expect(estimateNativeKeys(lane([]), timing, [], { constant: 0.4 })).toBe(2);
    expect(estimateNativeKeys(lane([[0, 0.3], [100, 0.3]]), timing, [])).toBe(3);
    expect(estimateNativeKeys(lane([[0, 0.3, 'linear'], [100, 0.9]]), timing, [])).toBe(3);
    expect(estimateNativeKeys(lane([[0, 0.3, 'stepped'], [100, 0.9]]), timing, [])).toBe(4);
    expect(estimateNativeKeys(lane([[0, 0.3], [50, 0.9], [50, 0.1]]), timing, [])).toBeGreaterThan(estimateNativeKeys(lane([[0, 0.3], [50, 0.9]]), timing, []) + 1);   // a cut drawn key-on-key: two more
    // a tempo change inside a sloped segment splits its piece: one key more
    const map = { beatDur, tempoMap: [{ start: 0, bpm: 120 }, { start: 10, bpm: 90 }] };
    expect(estimateNativeKeys(lane([[0, 0.3, 'linear'], [100, 0.9]]), map, [])).toBe(4);
  });

  it('custom Hermite eases estimate within ×0.3…2 of the exported native keys', () => {
    for (const mode of ['ease:2.123456789,0.4', 'ease:3,3', 'ease:1.9,0.1', 'ease:0,1.5']) {
      const tr = lane(Array.from({ length: 13 }, (_, i): KfPoint => [i * 4, i % 2 ? 0.9 : 0.1, mode]));
      within(estimateNativeKeys(tr, timing, []), baked(tr), 0.3, 2);
    }
  });

  it('the moods scale it: a fader that halves a lane halves the rise its curve must follow', () => {
    const tr = lane(sine(1));
    const half: EvalMood[] = [{ weight: 1, mods: { 'name:lane': { gain: 0.5, offset: 0, invert: false } } }];
    const plain = estimateNativeKeys(tr, timing, []);
    const shaped = estimateNativeKeys(tr, timing, half);
    expect(shaped).toBeLessThan(plain * 0.8);
    within(shaped, baked(tr, half), 0.7, 1.4);
    // a mood on another lane, or one whose fader is down, changes nothing
    expect(estimateNativeKeys(tr, timing, [{ weight: 1, mods: { 'name:other': { gain: 0.5, offset: 0, invert: false } } }])).toBe(plain);
    expect(estimateNativeKeys(tr, timing, [{ ...half[0], weight: 0 }])).toBe(plain);
    // … and a looser error target costs fewer keys
    expect(estimateNativeKeys(tr, timing, [], { errorTarget: 1e-3 })).toBeLessThan(plain / 2);
  });

  it('200,000 keys are estimated in under 60 ms', () => {
    let seed = 3;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const modes = ['smooth', 'linear', 'easein', 'bend:0.4', 'stepped', 'ease:2,0.5'];
    const big = lane(Array.from({ length: 200_000 }, (_, i): KfPoint => [Math.round((i * beats / 200_000) * 1000) / 1000, Math.round(rnd() * 1000) / 1000, modes[i % modes.length]]));
    const moods: EvalMood[] = [{ weight: 0.6, mods: { 'name:lane': { gain: 1.4, offset: -0.1, invert: false } } }];
    const map = { beatDur, tempoMap: [{ start: 0, bpm: 120 }, { start: 60, bpm: 128 }] };
    // the best of three: the suite runs files side by side, and a busy core is not the estimator's cost
    let best = Infinity, n = 0;
    for (let run = 0; run < 3; run++) { const t0 = performance.now(); n = estimateNativeKeys(big, map, moods); best = Math.min(best, performance.now() - t0); }
    expect(best, `took ${best.toFixed(1)} ms`).toBeLessThan(60);
    expect(n).toBeGreaterThan(200_000);
  });
});

describe('the budget\'s words and levels', () => {
  it('ok below 200,000 · near up to the 400,000 a lane takes · over past it; the show takes 2,000,000 in one export', () => {
    expect([LANE_NATIVE_KEY_LIMIT, EXPORT_NATIVE_KEY_LIMIT, COST_NEAR, COST_CHIP_MIN]).toEqual([400_000, 2_000_000, 200_000, 20_000]);
    expect([0, 199_999, 200_000, 400_000, 400_001].map(costLevel)).toEqual(['ok', 'ok', 'near', 'near', 'over']);
  });

  it('an exact count in full, an estimate rounded and marked ≈', () => {
    expect(formatCost(60_481, true)).toBe('60,481');
    expect(formatCost(1_234_567, true)).toBe('1,234,567');
    expect(formatCost(412, true)).toBe('412');
    expect(formatCost(60_962, false)).toBe('≈ 61k');
    expect(formatCost(487_682, false)).toBe('≈ 488k');
    expect(formatCost(4_321, false)).toBe('≈ 4.3k');
    expect(formatCost(480, false)).toBe('≈ 480');
    expect(formatCost(1_234_567, false)).toBe('≈ 1.2M');
  });

  it('an estimate at the edge of a format reads the way the next one writes it — 9,960 is ≈ 10k like 10,000, never ≈ 10.0k', () => {
    // one decimal only while the rounded value stays under 10k: 9,950 to 9,999 round to 10.0 and are whole thousands
    expect([9_949, 9_950, 9_960, 9_999, 10_000, 10_499].map((n) => formatCost(n, false))).toEqual(['≈ 9.9k', '≈ 10k', '≈ 10k', '≈ 10k', '≈ 10k', '≈ 10k']);
    // the same at the thousand (a count under one rounds to 1000) and at the million
    expect([999.4, 999.6, 1_000, 1_049].map((n) => formatCost(n, false))).toEqual(['≈ 999', '≈ 1.0k', '≈ 1.0k', '≈ 1.0k']);
    expect([999_499, 999_500, 1_000_000].map((n) => formatCost(n, false))).toEqual(['≈ 999k', '≈ 1.0M', '≈ 1.0M']);
  });
});
