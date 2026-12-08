import { describe, expect, it } from 'vitest';
import type { KfPoint, KfTrack } from './state';
import { easeString, easeUnit, sampleKeys } from './parameterEvaluation';
import { insertKeyOnCurve, mirrorMode, splitModes, splitSegmentOneKey, thinKeys } from './kfEdit';
import { mapValues, reverseKeyArray, segProgress, sliceSegment } from './kfGen/util';
import { blendKeys } from './kfGen/blend';
import { fitSpan, thinSpan } from './kfGen/fit';
import { easeCurvatureIntegral, estimateNativeKeys } from './kfGen/cost';

const track = (keys: KfPoint[]): KfTrack => ({ id: 'ease', name: 'Ease', addr: '/ease', color: '#fff', smooth: false, keys });
const scan = (got: KfPoint[], want: (b: number) => number, a = 0, b = 4) => {
  let worst = 0;
  for (let i = 0; i <= 2000; i++) { const x = a + (b - a) * i / 2000; worst = Math.max(worst, Math.abs(sampleKeys(got, x, false) - want(x))); }
  return worst;
};

describe('editable ease shapes', () => {
  it('all progress readers use the evaluator expression and reverse swaps the two slopes', () => {
    for (let i = 0; i <= 10000; i++) expect(segProgress('ease:2,0.5', i / 10000)).toBe(easeUnit('ease', 0, i / 10000, 2, 0.5));
    expect(mirrorMode('ease:2.123456789,0.3')).toBe('ease:0.3,2.123456789');
    const keys: KfPoint[] = [[0, 0.1, 'ease:2,0.5'], [4, 0.9]];
    expect(scan(reverseKeyArray(keys, 0, 4), (b) => sampleKeys(keys, 4 - b, false))).toBeLessThan(1e-12);
  });

  it('both split entry points write one key and exact shape halves on smooth, bends and in-box ease slices', () => {
    for (const mode of ['smooth', 'easein', 'easeout', 'bend:0.123456789', 'bend:-0.0006', 'ease:2,0.5']) {
      const halves = splitModes(mode, 0.4);
      expect(halves.headMiss).toBe(0);
      expect(halves.tailMiss).toBe(0);
      const keys: KfPoint[] = [[0, 0.1, mode], [4, 0.9]];
      const mid = sampleKeys(keys, 1.6, false);
      expect(scan([[0, 0.1, halves.head], [1.6, mid, halves.tail], [4, 0.9]], (b) => sampleKeys(keys, b, false))).toBeLessThan(1e-12);
      for (const split of [insertKeyOnCurve, splitSegmentOneKey]) {
        const lane = track(keys.map((k) => [...k]));
        const first = lane.keys[0], last = lane.keys[1];
        expect(split(lane, 1.6)).not.toBeNull();
        expect(lane.keys).toHaveLength(3);
        expect(lane.keys[0]).toBe(first);
        expect(lane.keys[2]).toBe(last);
        expect(scan(lane.keys, (b) => sampleKeys(keys, b, false))).toBeLessThanOrEqual(0.0005 + 1e-12);
      }
    }
  });

  it('an out-of-box half reports its approximation while its other half remains exact', () => {
    const r = splitModes('ease:3,3', 0.4);
    expect(r.headMiss).toBe(0);
    expect(r.tailMiss).toBeGreaterThan(0);
    const keys: KfPoint[] = [[0, 0, 'ease:3,3'], [4, 1]];
    const middle = sampleKeys(keys, 1.6, false);
    expect(scan([[0, 0, r.head], [1.6, middle]], (b) => sampleKeys(keys, b, false), 0, 1.6)).toBeLessThan(1e-12);
  });

  it('head, tail and middle slices remain single full-precision shapes', () => {
    const keys: KfPoint[] = [[0, 0.1, 'ease:2,0.5'], [4, 0.9]];
    for (const [a, b] of [[0, 1.2], [2.8, 4], [1.2, 2.8]]) {
      const got = sliceSegment(keys[0], keys[1], a, b);
      expect(got).toHaveLength(1);
      expect(got[0][2]).toMatch(/^ease:/);
      got.push([b, sampleKeys(keys, b, false)]);
      expect(scan(got, (x) => sampleKeys(keys, x, false), a, b)).toBeLessThan(1e-12);
    }
  });

  it('clamping one or both bounds keeps exact ease shapes where their slopes fit', () => {
    const keys: KfPoint[] = [[0, 0.1, 'ease:2,0.5'], [4, 0.9]];
    for (const fn of [(v: number) => v + 0.3, (v: number) => v - 0.3, (v: number) => v * 2 - 0.5, (v: number) => 1.5 - v * 2]) {
      const got = mapValues(keys, fn);
      expect(got.length).toBeLessThanOrEqual(4);
      expect(got.some((k) => k[2]?.startsWith('ease:'))).toBe(true);
      expect(scan(got, (b) => Math.max(0, Math.min(1, fn(sampleKeys(keys, b, false)))))).toBeLessThan(1e-12);
    }
  });

  it('GENERATOR replace preserves ease shapes outside its span without dense keys', () => {
    const keys: KfPoint[] = [[0, 0.1, 'ease:2,0.5'], [8, 0.9]];
    const got = blendKeys({ keys, smooth: false }, [[2, 0.7], [6, 0.7]], { from: 2, to: 6 });
    expect(got.keys.length).toBeLessThanOrEqual(6);
    expect(got.keys[0][2]).toMatch(/^ease:/);
    expect(got.keys.find((k) => k[0] === 6 && k[2]?.startsWith('ease:'))).toBeDefined();
    expect(scan(got.keys, (b) => sampleKeys(keys, b, false), 0, 2)).toBeLessThanOrEqual(0.0005 + 1e-12);
    expect(scan(got.keys, (b) => sampleKeys(keys, b, false), 6.001, 8)).toBeLessThanOrEqual(0.0005 + 1e-12);
  });

  it('out-of-box slices and clamps are redrawn within their promised bound on a dense independent grid', () => {
    let seed = 26;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let j = 0; j < 30; j++) {
      const mode = j < 6 ? 'ease:3,3' : easeString(rnd() * 3, rnd() * 3);
      const keys: KfPoint[] = [[0, 0.1, mode], [4, 0.9]];
      const a = 0.2 + rnd() * 1.1, b = 2.4 + rnd() * 1.4;
      const sliced = sliceSegment(keys[0], keys[1], a, b);
      sliced.push([b, sampleKeys(keys, b, false)]);
      expect(scan(sliced, (x) => sampleKeys(keys, x, false), a, b), `${mode} slice`).toBeLessThanOrEqual(1e-4 + 1e-6);
      const gain = 1 + rnd() * 1.5, offset = rnd() * -0.7;
      const mapped = mapValues(keys, (v) => gain * v + offset);
      expect(scan(mapped, (x) => Math.max(0, Math.min(1, gain * sampleKeys(keys, x, false) + offset))), `${mode} clamp`).toBeLessThanOrEqual(1e-4 + 1e-6);
    }
  });
});

describe('ease FIT, THIN and export cost', () => {
  it('FIT retains an original ease exactly and THIN agrees with the key chip', () => {
    const keys: KfPoint[] = [[0, 0, 'ease:3,3'], [4, 1, 'ease:2.123456789,0.1'], [8, 0]];
    const fit = fitSpan({ keys, smooth: false }, 0, 2, 1e-4);
    expect(fit.keys).toEqual(keys);
    expect(fit.keys[0]).toBe(keys[0]);
    expect(fit.keys[2]).toBe(keys[2]);
    expect(fit.maxError).toBeLessThan(1e-12);
    const lane = track(keys.map((k) => [...k]));
    thinKeys(lane, 0.001);
    expect(thinSpan({ keys, smooth: false }, 0, 2, 0.001).keys).toEqual(lane.keys);
    expect(lane.keys).toHaveLength(3);
    const short = track([[0, 0, 'linear'], [4.5, 0.45, 'ease:0,3'], [4.55, 0.455, 'linear'], [10, 1]]);
    const filtered = thinSpan({ keys: short.keys, smooth: false }, 0, 3, 0.001);
    thinKeys(short, 0.001);
    expect(short.keys).toHaveLength(4);
    expect(filtered.keys).toEqual(short.keys);
  });

  it('integrates ease curvature for the cost estimate, including constant second derivatives', () => {
    const unit = 2 * Math.sqrt(6) / 3;
    for (const [a, b] of [[0, 0], [0, 3], [3, 0]]) expect(easeCurvatureIntegral(a, b)).toBeCloseTo(unit, 14);
    expect(easeCurvatureIntegral(1, 1)).toBe(0);
    expect(easeCurvatureIntegral(1.9, 0.1)).toBeCloseTo(Math.sqrt(1.8), 14);
    for (const t of [0.01, 0.3, 0.999]) expect(easeCurvatureIntegral(1 + 2 * t, 1 - t)).toBeCloseTo(unit * Math.sqrt(t), 12);
    const lane = track([[0, 0, 'ease:0,0'], [4, 1]]);
    expect(estimateNativeKeys(lane, { beatDur: 0.5 }, [])).toBeGreaterThan(100);
    lane.keys[0][2] = 'ease:1,1';
    expect(estimateNativeKeys(lane, { beatDur: 0.5 }, [])).toBe(3);
  });
});
