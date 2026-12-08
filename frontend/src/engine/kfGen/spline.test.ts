import { describe, expect, it } from 'vitest';
import { splineRuns, splineSlopes } from './spline';
import { splineSegments } from '../kfEase';
import { easeUnit } from '../parameterEvaluation';
import type { KfPoint, KfTrack } from '../state';

describe('monotone cubic SPLINE', () => {
  it('hits every key, stays monotone, and shares a derivative across unequal segments and extrema', () => {
    for (const keys of [
      [[0, 0], [2, 0.2], [3, 0.6], [7, 0.9], [8, 0.95]],
      [[0, 0.2], [1, 0.8], [3, 0.1], [6, 1]],
      [[0, 0], [10, 0.005], [11, 0.5], [12, 1]],
    ] as KfPoint[][]) {
      const slopes = splineSlopes(keys, keys.slice(1).map((_, i) => i));
      expect(slopes.size).toBe(keys.length - 1);
      for (const [i, pair] of slopes) {
        expect(pair.every(s => s >= 0 && s <= 3)).toBe(true);
        let last = 0;
        for (let j = 0; j <= 100; j++) { const v = easeUnit('ease', 0, j / 100, ...pair); expect(v + 1e-14).toBeGreaterThanOrEqual(last); last = v; }
        expect(last).toBeCloseTo(1, 14);
        if (i) {
          const prev = slopes.get(i - 1)!;
          expect(prev[1] * (keys[i][1] - keys[i - 1][1]) / (keys[i][0] - keys[i - 1][0])).toBeCloseTo(pair[0] * (keys[i + 1][1] - keys[i][1]) / (keys[i + 1][0] - keys[i][0]), 14);
        }
      }
    }
  });
  it('cuts, holds and flat segments separate runs; lone segments are untouched', () => {
    const keys: KfPoint[] = [[0, 0], [1, 0.2], [2, 0.4, 'stepped'], [3, 0.5], [4, 0.5005], [5, 0.8], [5.001, 0.1], [7, 1]];
    expect(splineRuns(keys, [0, 1, 2, 3, 4, 5, 6])).toEqual([[0, 1], [4], [6]]);
    expect([...splineSlopes(keys, [0, 1, 2, 3, 4, 5, 6]).keys()]).toEqual([0, 1]);
    const tr = { id: 'a', name: '', addr: '', color: '', smooth: true, keys } as KfTrack;
    const before = keys.map(k => [...k]);
    const dry = splineSegments([tr], keys, { dryRun: true }); expect(keys).toEqual(before);
    expect(dry).toMatchObject({ holds: 1, flat: 1, cuts: 1, single: 2 });
    splineSegments([tr], keys); expect(keys.map(k => k.slice(0, 2))).toEqual(before.map(k => k.slice(0, 2)));
    expect(keys.slice(2)).toEqual(before.slice(2));
  });
  it('a lone curved segment is not silently straightened and computed slopes keep full digits', () => {
    const tr: KfTrack = { id: 'a', name: '', addr: '', color: '', smooth: true, keys: [[0, 0], [10, 0.005], [11, 0.5], [12, 1]] };
    expect(splineSegments([tr], [tr.keys[0], tr.keys[1]])).toMatchObject({ changed: 0, single: 1 });
    expect(splineSegments([tr], tr.keys).changed).toBe(3);
    expect(tr.keys[0][2]).toMatch(/^ease:0,2\.745/);
    expect(tr.keys[0][2]!.length).toBeGreaterThan(15);
  });
});
