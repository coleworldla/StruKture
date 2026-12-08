import { describe, expect, it } from 'vitest';
import { activeModifiers, applyModifiers, MOD_ORDER, modifierDefs } from './modifiers';
import { normalizeKeys, valueAfter } from './util';
import { buildLaneModel, verifyLaneModel } from '../lightactBake';
import { sampleKeys } from '../parameterEvaluation';
import type { ModifierSpec, ModKind } from './types';
import type { KfPoint } from '../state';

const at = (keys: KfPoint[], b: number) => sampleKeys(keys, b, false);
const R = { from: 0, to: 16 };
/** A lane with a bit of everything: a straight ramp, a hold-then-jump, an ease out, a bend, a cut. */
const lane = (): KfPoint[] => normalizeKeys([[0, 0.1, 'linear'], [4, 0.9, 'stepped'], [6, 0.3, 'easeout'], [9, 0.7, 'bend:-0.500'], [12, 0.2, 'linear'], [12, 0.8, 'smooth'], [16, 0.5]], 0, 16);
const mod = (kind: ModKind, p: Record<string, number | string | boolean> = {}, on = true): ModifierSpec => ({ kind, on, p });
const run = (...mods: ModifierSpec[]) => applyModifiers(lane(), mods, R);

/** Every output must still be a lane the export takes. */
function exportable(keys: KfPoint[]) {
  const tr = { id: 'm', name: 'm', smooth: true, keys };
  const timing = { beatDur: 0.5 };
  expect(verifyLaneModel(buildLaneModel(tr, timing, [], 8), tr, timing, []).maxDifference).toBeLessThan(1e-6);
  expect(keys[0][0]).toBe(0);
  expect(keys[keys.length - 1][0]).toBe(16);
  for (let i = 1; i < keys.length; i++) expect(keys[i][0]).toBeGreaterThanOrEqual(keys[i - 1][0]);
}

describe('MODIFIERS', () => {
  it('with none switched on hand back the very same keys', () => {
    const keys = lane();
    expect(applyModifiers(keys, [], R)).toBe(keys);
    expect(applyModifiers(keys, undefined, R)).toBe(keys);
    expect(applyModifiers(keys, [mod('invert', {}, false), mod('reverse', {}, false)], R)).toBe(keys);
  });

  it('always run in the same documented order, whatever order they were switched on in', () => {
    expect(modifierDefs().map((d) => d.kind)).toEqual([...MOD_ORDER]);
    const a = run(mod('reverse'), mod('quantize', { levels: 3 }), mod('shift', { beats: 2 }));
    const b = run(mod('shift', { beats: 2 }), mod('reverse'), mod('quantize', { levels: 3 }));
    expect(a).toEqual(b);
    expect(activeModifiers([mod('thin'), mod('invert'), mod('shift', {}, false)]).map((m) => m.kind)).toEqual(['invert', 'thin']);
  });

  it('SHIFT moves the shape later and wraps what falls off the end back to the start', () => {
    const src = lane();
    const out = run(mod('shift', { beats: 3 }));
    for (let b = 0.01; b < 16; b += 0.07) {
      const from = ((b - 3) % 16 + 16) % 16;
      // (a slice through an eased segment is fitted again: within 1e-3)
      expect(at(out, b), `beat ${b}`).toBeCloseTo(at(src, from), 2);
    }
    exportable(out);
  });

  it('REVERSE plays it backwards exactly — ease-in and ease-out trade places, a hold-then-jump becomes a cut', () => {
    const src = lane();
    const out = run(mod('reverse'));
    for (let b = 0.01; b < 16; b += 0.05) {
      if ([4, 6, 12].some((j) => Math.abs(b - j) < 0.02)) continue;           // (the jumps themselves)
      expect(at(out, 16 - b), `beat ${b}`).toBeCloseTo(at(src, b), 9);
    }
    exportable(out);
  });

  it('SWING moves the off-beat eighths late and leaves the beats where they are', () => {
    const src = normalizeKeys([[0, 0, 'linear'], [0.5, 1, 'linear'], [1, 0, 'linear'], [1.5, 1, 'linear'], [2, 0]], 0, 2);
    const out = applyModifiers(src, [mod('swing', { amount: 0.66, grid: '8' })], { from: 0, to: 2 });
    expect(out.map((k) => k[0])).toEqual([0, 0.66, 1, 1.66, 2]);
    expect(out.map((k) => k[1])).toEqual([0, 1, 0, 1, 0]);
  });

  it('HUMANIZE nudges values and times within its amounts, the same way for a seed, never out of order', () => {
    const a = run(mod('humanize', { value: 0.1, time: 0.2, seed: 3 }));
    expect(run(mod('humanize', { value: 0.1, time: 0.2, seed: 3 }))).toEqual(a);
    expect(run(mod('humanize', { value: 0.1, time: 0.2, seed: 4 }))).not.toEqual(a);
    const src = lane();
    expect(a.length).toBe(src.length);
    a.forEach((k, i) => { expect(Math.abs(k[1] - src[i][1])).toBeLessThanOrEqual(0.1 + 1e-9); expect(Math.abs(k[0] - src[i][0])).toBeLessThanOrEqual(0.2 + 1e-9); });
    exportable(a);
    // a cut stays a cut
    const cut = a.findIndex((k, i) => i > 0 && k[0] === a[i - 1][0]);
    expect(cut).toBeGreaterThan(0);
  });

  it('INVERT turns it upside down, exactly', () => {
    const src = lane();
    const out = run(mod('invert'));
    for (let b = 0; b <= 16; b += 0.1) expect(at(out, b)).toBeCloseTo(1 - at(src, b), 9);
  });

  it('DEPTH FADE grows the shape in from its floor and shrinks it back out', () => {
    const src = lane();
    const out = run(mod('fade', { in: 4, out: 2 }));
    expect(at(out, 0)).toBeCloseTo(0.1, 3);                       // the floor (the lane's lowest value)
    expect(at(out, 2)).toBeCloseTo(0.1 + (at(src, 2) - 0.1) * 0.5, 2);
    for (let b = 4; b <= 14; b += 0.1) if (Math.abs(b - 6) > 0.02 && Math.abs(b - 12) > 0.02) expect(at(out, b), `beat ${b}`).toBeCloseTo(at(src, b), 2);
    expect(at(out, 16)).toBeCloseTo(0.1, 3);
    exportable(out);
  });

  it('QUANTIZE makes an exact staircase: only its levels, stepping where the curve crosses half way between two', () => {
    const src = lane();
    const out = run(mod('quantize', { levels: 5 }));
    const q = (v: number) => Math.round(v * 4) / 4;
    for (let b = 0; b <= 16; b += 0.03) {
      const v = at(out, b);
      expect([0, 0.25, 0.5, 0.75, 1]).toContain(v);
      // away from a crossing it is the original, rounded to the nearest level
      const o = at(src, b);
      if (Math.abs(o * 4 - Math.round(o * 4)) < 0.45) expect(v, `beat ${b}`).toBe(q(o));
    }
    expect(out.slice(0, -1).every((k) => k[2] === 'stepped')).toBe(true);
    exportable(out);
  });

  it('CLAMP keeps it between two levels, with a key where a straight segment crosses one', () => {
    const src = lane();
    const out = run(mod('clamp', { min: 0.25, max: 0.75 }));
    for (let b = 0; b <= 16; b += 0.05) {
      // (an eased segment across a bound is fitted again and written to 1e-3: within a thousandth)
      const want = Math.max(0.25, Math.min(0.75, at(src, b)));
      expect(Math.abs(at(out, b) - want), `beat ${b}`).toBeLessThanOrEqual(0.001);
    }
    // the ramp 0.1 → 0.9 over beats 0–4 crosses 0.25 at 0.75 and 0.75 at 3.25
    expect(out.some((k) => k[0] === 0.75 && k[1] === 0.25)).toBe(true);
    expect(out.some((k) => k[0] === 3.25 && k[1] === 0.75)).toBe(true);
    exportable(out);
  });

  it('SMOOTH makes the straight segments smooth, THIN drops the keys the curve does not need', () => {
    const out = run(mod('smooth'));
    expect(out[0][2]).toBe('smooth');
    expect(out.filter((k) => k[2] === 'stepped').length).toBe(1);
    // a finely sampled ramp thins down to its two ends, within the tolerance of the original
    const ramp = normalizeKeys(Array.from({ length: 65 }, (_, i): KfPoint => [i / 4, i / 64, 'linear']), 0, 16);
    const thin = applyModifiers(ramp, [mod('thin', { tol: 0.005 })], R);
    expect(thin.length).toBe(2);
    for (let b = 0; b <= 16; b += 0.1) expect(Math.abs(at(thin, b) - at(ramp, b))).toBeLessThanOrEqual(0.005);
  });

  it('together, every modifier still leaves a lane the export takes', () => {
    const all = MOD_ORDER.map((k) => mod(k, k === 'shift' ? { beats: 5 } : {}));
    const out = applyModifiers(lane(), all, R);
    exportable(out);
    expect(valueAfter(out, 16)).toBeGreaterThanOrEqual(0);
  });
});

// ---------- found in review ----------

describe('MODIFIERS, found in review', () => {
  it('SHIFT: both sides of the seam come from one number, so the jump there always goes the right way (generator-3)', () => {
    // a 0 → 1 line over 0.017–7.317 shifted by ⅛: it used to dip, jump and go flat
    const r = { from: 0.017, to: 7.317 };
    const line = normalizeKeys([[r.from, 0, 'linear'], [r.to, 1]], r.from, r.to);
    const out = applyModifiers(line, [mod('shift', { beats: 0.125 })], r);
    expect(at(out, 0.142)).toBeCloseTo(1, 3);                  // the end of the line arrives at the seam …
    expect(valueAfter(out, 0.142)).toBeCloseTo(0, 3);          // … and its start leaves from it
    expect(at(out, 3.7)).toBeCloseTo((3.7 - 0.142) / 7.3, 2);
    // and over many ranges and shifts: arriving at the seam is the line's end, leaving it its start
    let seed = 11;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let n = 0; n < 500; n++) {
      const from = Math.round(rnd() * 50 * 1000) / 1000, to = Math.round((from + 0.5 + rnd() * 40) * 1000) / 1000;
      const d = Math.round((rnd() * 2 - 1) * 16 * 8) / 8;
      const len = to - from, s = ((d % len) + len) % len;
      if (s < 0.01 || len - s < 0.01) continue;
      const src = normalizeKeys([[from, 0, 'linear'], [to, 1]], from, to);
      const o = applyModifiers(src, [mod('shift', { beats: d })], { from, to });
      const seam = o.findIndex((k, i) => i > 0 && k[0] === o[i - 1][0]);
      expect(seam, `${from}–${to} by ${d}`).toBeGreaterThan(0);
      expect(o[seam - 1][1], `${from}–${to} by ${d}: arriving`).toBeGreaterThan(o[seam][1]);
    }
  });

  it('DEPTH FADE on 128,000 keys neither overflows the stack nor stalls (generator-10)', () => {
    const r = { from: 0, to: 2000 };
    const keys: KfPoint[] = [];
    for (let j = 0; j < 64000; j++) keys.push([j / 32, 1, 'stepped'], [j / 32 + 1 / 64, 0, 'stepped']);
    keys.push([2000, 0]);
    const t0 = performance.now();
    const out = applyModifiers(keys, [mod('fade', { in: 64, out: 64 })], r);
    expect(performance.now() - t0).toBeLessThan(4000);
    expect(out.length).toBeGreaterThan(100000);
    expect(valueAfter(out, 1000)).toBe(1);
    expect(valueAfter(out, 0.001)).toBeLessThan(0.01);          // the depth grows in from the floor
  });

  it('THIN on a long glide is quick and stays within its tolerance of the original (generator-4)', () => {
    const r = { from: 0, to: 800 };
    const keys: KfPoint[] = [];
    for (let j = 0; j <= 3200; j++) keys.push([j / 4, Math.round((0.5 + 0.45 * Math.sin(j / 40)) * 1000) / 1000, 'linear']);
    const src = normalizeKeys(keys, r.from, r.to);
    const t0 = performance.now();
    const out = applyModifiers(src, [mod('thin', { tol: 0.01 })], r);
    const ms = performance.now() - t0;
    expect(ms, `took ${ms.toFixed(0)} ms`).toBeLessThan(500);
    expect(out.length).toBeLessThan(src.length / 3);
    for (let b = 0; b <= 800; b += 0.13) expect(Math.abs(at(out, b) - at(src, b)), `beat ${b}`).toBeLessThanOrEqual(0.0101);
  });
});
