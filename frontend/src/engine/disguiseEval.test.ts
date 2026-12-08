import { describe, expect, it } from 'vitest';
import fixture from './__fixtures__/disguise-eval.conformance.json';
import { D3_CUBIC, D3_LINEAR, D3_SELECT, d3Eval, d3SegmentAt, d3Tangent, type D3Key } from './disguiseEval';

interface Case { keys: [number, number, number][]; samples: [number, number][] }
const cases = (fixture as unknown as { cases: Case[] }).cases;
const range = (fixture as unknown as { field_range: [number, number] }).field_range;

describe('disguiseEval — Designer r32.4.22 conformance', () => {
  it('has the measured cases', () => {
    expect(cases.length).toBeGreaterThanOrEqual(40);
    expect(cases.reduce((n, c) => n + c.samples.length, 0)).toBeGreaterThan(2000);
  });

  it('plays every sampled time as Designer did (float32)', () => {
    let worst = 0;
    for (const c of cases) {
      const keys = c.keys as D3Key[];
      for (const [t, v] of c.samples) worst = Math.max(worst, Math.abs(d3Eval(keys, t, range) - v));
    }
    expect(worst).toBeLessThan(2e-7);
  });
});

describe('disguiseEval — the rules', () => {
  it('holds a select key, draws a linear one straight', () => {
    const keys: D3Key[] = [[0, 0, D3_SELECT], [4, 1, D3_LINEAR], [8, 0, D3_LINEAR]];
    expect(d3Eval(keys, 3.999)).toBe(0);
    expect(d3Eval(keys, 4)).toBe(1);
    expect(d3Eval(keys, 6)).toBeCloseTo(0.5, 12);
    expect(d3Eval(keys, 99)).toBe(0);
    expect(d3Eval(keys, -1)).toBe(0);
  });

  it('a cubic key between two extremes is a smoothstep (flat tangents)', () => {
    const keys: D3Key[] = [[0, 0, D3_CUBIC], [4, 1, D3_CUBIC], [8, 0, D3_CUBIC]];
    expect(d3Tangent(keys, 1)).toBe(0);
    expect(d3Eval(keys, 1)).toBeCloseTo(0.15625, 12);
    expect(d3Eval(keys, 2)).toBeCloseTo(0.5, 12);
  });

  it('a cubic key on a rise takes the neighbours’ slope (the measured 0 / 0.25 / 0.75 / 1 case)', () => {
    const keys: D3Key[] = [[0, 0, D3_CUBIC], [4, 0.25, D3_CUBIC], [6, 0.75, D3_CUBIC], [12, 1, D3_CUBIC]];
    expect(d3Tangent(keys, 1)).toBeCloseTo(0.125, 12);
    expect(d3Eval(keys, 5)).toBeCloseTo(0.507812, 6);
    expect(d3Eval(keys, 7)).toBeCloseTo(0.833623, 6);
  });

  it('clamps to the field range', () => {
    const keys: D3Key[] = [[0, 0, D3_CUBIC], [1, 0.9, D3_CUBIC], [2, 1, D3_CUBIC], [3, 0, D3_CUBIC]];
    expect(d3Eval(keys, 1.5)).toBeGreaterThan(1);
    expect(d3Eval(keys, 1.5, [0, 1])).toBe(1);
  });

  it('finds segments by binary search', () => {
    const keys: D3Key[] = [[0, 0, 1], [1, 0, 1], [2, 0, 1], [3, 0, 1]];
    expect(d3SegmentAt(keys, -0.1)).toBe(-1);
    expect(d3SegmentAt(keys, 0)).toBe(0);
    expect(d3SegmentAt(keys, 1.5)).toBe(1);
    expect(d3SegmentAt(keys, 3)).toBe(3);
    expect(d3SegmentAt(keys, 9)).toBe(3);
  });
});
