/**
 * RATE CURVES [0.58.0] — manimgx's rate functions as written in rateCurves.ts, held to manimgx's own numbers, and the
 * fitter's promises.
 *
 * __fixtures__/manimgx-rate-functions.golden.json is manimgx's docs/content/javascripts/rate-functions.json at commit
 * 1fb4dd7 (github.com/academa-labs/manimgx, MIT, © 2026 Academa, Inc.; docs/THIRD_PARTY_NOTICES.md): all 44 rate
 * functions at t = i/120, rounded to 4 decimals by manimgx's scripts/docs/rates.py, and pinned by manimgx's own test to
 * its Python functions. Matching every one of its 5,324 numbers is what says the formulas here are manimgx's.
 */
import { describe, expect, it } from 'vitest';
import golden from './__fixtures__/manimgx-rate-functions.golden.json';
import { ANIMATION_CURVES, BOUNCE_LANDINGS, BOUNCE_VERTICES, fitRateCurve, KEY_GAP, RATE_CURVE_TOL, RATE_FUNCTIONS, smoothInverse, turningPoints, type RateFunction, type RateName } from './rateCurves';
import { canonicalMode, sampleKeys } from './parameterEvaluation';
import { CUT_UNIT_BEATS } from './kfGen/util';

/** a gap in whole thousandths of a beat: keys sit on that grid, and KEYFRAMES reads a float gap under CUT_UNIT_BEATS as a cut */
const milli = (a: number, b: number) => Math.round(b * 1000) - Math.round(a * 1000);

const names = Object.keys(RATE_FUNCTIONS) as RateName[];
const table = golden as Record<string, number[]>;

describe('manimgx rate functions [0.58.0]', () => {
  it('are the 44 of manimgx, each matching its golden table at all 121 times to the table’s 4 decimals', () => {
    expect(names).toHaveLength(44);
    expect(new Set(Object.keys(table))).toEqual(new Set(names));
    let worst = 0;
    for (const name of names) {
      const f = RATE_FUNCTIONS[name], row = table[name];
      expect(row, name).toHaveLength(121);
      row.forEach((v, i) => {
        const gap = Math.abs(f(i / 120) - v);
        worst = Math.max(worst, gap);
        expect(gap, `${name} at ${i}/120`).toBeLessThanOrEqual(5e-5 + 1e-12);
      });
    }
    expect(worst).toBeGreaterThan(0);                                      // the table is rounded: it was read, not echoed
  });

  it('hold their ends as manimgx’s unit_interval and zero do, and start and end exactly', () => {
    const backToZero: RateName[] = ['there_and_back', 'there_and_back_with_pause', 'wiggle'];
    for (const name of names) {
      const f = RATE_FUNCTIONS[name], end = backToZero.includes(name) ? 0 : 1;
      expect(f(0), name).toBe(0); expect(f(-0.5), name).toBe(0);
      expect(f(1), name).toBe(end); expect(f(1.5), name).toBe(end);
      expect(Number.isFinite(f(0.5)), name).toBe(true);
    }
  });

  it('keep Penner’s symmetries: an ease-out is its ease-in turned around, an in-out is point-symmetric', () => {
    for (const fam of ['sine', 'quad', 'cubic', 'quart', 'quint', 'expo', 'circ', 'back', 'elastic', 'bounce']) {
      const fin = RATE_FUNCTIONS[`ease_in_${fam}` as RateName], fout = RATE_FUNCTIONS[`ease_out_${fam}` as RateName], fio = RATE_FUNCTIONS[`ease_in_out_${fam}` as RateName];
      for (let i = 1; i < 100; i++) {
        const t = i / 100;
        expect(fout(t), fam).toBeCloseTo(1 - fin(1 - t), 12);
        expect(fio(1 - t), fam).toBeCloseTo(1 - fio(t), 12);
      }
    }
    expect(RATE_FUNCTIONS.slow_into(0.3)).toBe(RATE_FUNCTIONS.ease_out_circ(0.3));
  });

  it('turn where manimgx says they do: back’s ±0.1, elastic’s 1.37, wiggle’s ±0.73, running start’s −0.18, bounce’s landings', () => {
    const extreme = (name: RateName) => { const ts = turningPoints(RATE_FUNCTIONS[name]); return ts.map((t) => RATE_FUNCTIONS[name](t)); };
    expect(Math.min(...extreme('ease_in_back'))).toBeCloseTo(-0.1, 3);
    expect(Math.max(...extreme('ease_out_back'))).toBeCloseTo(1.1, 3);
    expect(Math.max(...extreme('ease_out_elastic'))).toBeCloseTo(1.3725, 3);
    expect(Math.min(...extreme('ease_in_out_elastic'))).toBeCloseTo(-0.118, 3);
    expect(Math.max(...extreme('wiggle'))).toBeCloseTo(0.733, 3);
    expect(Math.min(...extreme('wiggle'))).toBeCloseTo(-0.733, 3);
    const [dip] = turningPoints(RATE_FUNCTIONS.running_start);
    expect(dip).toBeCloseTo(0.29, 2); expect(RATE_FUNCTIONS.running_start(dip)).toBeCloseTo(-0.1848, 3);
    for (const t of BOUNCE_LANDINGS) expect(RATE_FUNCTIONS.ease_out_bounce(t + 1e-12)).toBeCloseTo(1, 9);
    expect(RATE_FUNCTIONS.exponential_decay(0.1)).toBeCloseTo(0.6321, 4);
    expect(smoothInverse(RATE_FUNCTIONS.smooth(0.3165))).toBeCloseTo(0.3165, 12);
  });
});

describe('fitRateCurve [0.58.0]', () => {
  const dense = (keys: [number, number, string?][], g: RateFunction, L: number, n = 4000) => {
    let worst = 0;
    for (let i = 0; i <= n; i++) { const b = L * i / n; worst = Math.max(worst, Math.abs(sampleKeys(keys, b, false) - g(b / L))); }
    return worst;
  };

  it('lays keys a lane and its editor take: on the 1/1000 grid, never within a cut, explicit valid modes, 0 to the length', () => {
    for (const name of names) {
      const { keys } = fitRateCurve(RATE_FUNCTIONS[name], { length: 4, turns: true });
      expect(keys[0][0], name).toBe(0); expect(keys.at(-1)![0], name).toBe(4);
      keys.forEach((k, i) => {
        expect(Math.round(k[0] * 1000) / 1000, name).toBe(k[0]);
        expect(k[1] >= 0 && k[1] <= 1, name).toBe(true);
        if (i) expect(milli(keys[i - 1][0], k[0]), name).toBeGreaterThanOrEqual(21);
        // canonicalMode re-spells an ease whose slopes leave the 0…3 box, so an unchanged mode is in the box
        if (i < keys.length - 1) expect(canonicalMode(k[2]), `${name} key ${i}`).toBe(k[2]);
      });
    }
  });

  it('plays pieces of a cubic exactly: the quad and cubic eases, smoothstep, lingering', () => {
    const exact: [RateName, string[]][] = [
      ['ease_in_quad', ['ease:0,2']], ['ease_out_quad', ['ease:2,0']], ['ease_in_out_quad', ['ease:0,2', 'ease:2,0']],
      ['ease_in_cubic', ['easein']], ['ease_out_cubic', ['easeout']], ['ease_in_out_cubic', ['easein', 'easeout']],
      ['smoothstep', ['smooth']], ['linear', ['linear']], ['lingering', ['linear', 'linear']],
    ];
    for (const [name, modes] of exact) {
      const fit = fitRateCurve(RATE_FUNCTIONS[name], { length: 4, marks: name === 'lingering' ? [0.8] : name.includes('out_') && name.includes('in_') ? [0.5] : [] });
      expect(fit.keys.slice(0, -1).map((k) => k[2]), name).toEqual(modes);
      expect(fit.maxError, name).toBeLessThan(1e-12);
      expect(dense(fit.keys, RATE_FUNCTIONS[name], 4), name).toBeLessThan(1e-12);
    }
  });

  it('holds every other curve within the bound it reports — read at 4,000 points — and the bound is tol where a key can follow it', () => {
    for (const name of names) {
      const fit = fitRateCurve(RATE_FUNCTIONS[name], { length: 4, turns: true, marks: [0.5] });
      const [lo, hi] = fit.range, g: RateFunction = (t) => (RATE_FUNCTIONS[name](t) - lo) / (hi - lo);
      const measured = dense(fit.keys, g, 4);
      expect(measured, name).toBeLessThanOrEqual(fit.maxError * 1.02 + 1e-12);
      // a corner the options leave unnamed (lingering's 0.8, the pause's edges, the bounces) or a vertical end stays above tol
      if (!/circ|slow_into|bounce|pause|lingering/.test(name)) expect(fit.maxError, name).toBeLessThanOrEqual(RATE_CURVE_TOL);
    }
  });

  it('keys a corner between grid lines at its own value without chasing it: a bounce is its parabolas, off by its landings’ shift alone', () => {
    const fit = fitRateCurve(RATE_FUNCTIONS.ease_out_bounce, { length: 4, corners: [...BOUNCE_LANDINGS, ...BOUNCE_VERTICES] });
    expect(fit.keys).toHaveLength(8);
    expect(fit.keys.filter((k) => k[1] === 1).map((k) => k[0])).toEqual([1.455, 2.909, 3.636, 4]);
    expect(fit.keys.slice(0, -1).every((k) => k[2] === 'ease:0,2' || k[2] === 'ease:2,0')).toBe(true);
    // the error is the half-thousandth-of-a-beat shift of a landing, not the shape: below a 16-bit DMX step's 40 at the steepest
    expect(fit.maxError).toBeGreaterThan(RATE_CURVE_TOL); expect(fit.maxError).toBeLessThan(7e-4);
  });

  it('is deterministic, maps an overshoot into the lane and keeps an absolute curve’s own values', () => {
    const a = fitRateCurve(RATE_FUNCTIONS.ease_out_elastic, { length: 4, turns: true }), b = fitRateCurve(RATE_FUNCTIONS.ease_out_elastic, { length: 4, turns: true });
    expect(b).toEqual(a);
    expect(a.range[0]).toBe(0); expect(a.range[1]).toBeCloseTo(1.3725, 3);
    expect(Math.max(...a.keys.map((k) => k[1]))).toBeCloseTo(1, 6); expect(a.keys.at(-1)![1]).toBeCloseTo(1 / 1.3725, 3);
    const dim = fitRateCurve((t) => 0.2 * RATE_FUNCTIONS.smooth(t), { length: 4, absolute: true, marks: [0.5] });
    expect(dim.range).toEqual([0, 1]); expect(dim.keys.at(-1)![1]).toBeCloseTo(0.2, 12);
    expect(() => fitRateCurve(RATE_FUNCTIONS.ease_out_back, { length: 4, turns: true, absolute: true })).toThrow(/inside 0…1/);
    expect(() => fitRateCurve(RATE_FUNCTIONS.linear, { length: 4, marks: [0.5, 0.501] })).toThrow(/within a cut/);
    // two grid keys exactly a cut apart (0.1 and 0.12: 0.12 − 0.1 = 0.019999999999999997) are a cut to KEYFRAMES: refused too
    expect(KEY_GAP).toBe(0.021); expect(0.12 - 0.1 < CUT_UNIT_BEATS).toBe(true);
    expect(() => fitRateCurve(RATE_FUNCTIONS.linear, { length: 4, marks: [0.025, 0.03] })).toThrow(/within a cut/);
    expect(fitRateCurve(RATE_FUNCTIONS.linear, { length: 4, marks: [0.025, 0.03025] }).keys.map((k) => k[0])).toEqual([0, 0.1, 0.121, 4]);
  });

  it('reports the error playback makes: its maxError is the lane read through sampleKeys at the fitter’s own reads', () => {
    const fit = fitRateCurve(RATE_FUNCTIONS.smooth, { length: 4, marks: [0.5] }), k = fit.keys;
    let worst = 0;
    for (let i = 1; i < k.length; i++) for (let j = 0; j <= 32; j++) {
      const b = k[i - 1][0] + (k[i][0] - k[i - 1][0]) * j / 32;
      worst = Math.max(worst, Math.abs(sampleKeys(k, b, false) - RATE_FUNCTIONS.smooth(b / 4)));
    }
    expect(fit.maxError).toBeGreaterThan(1e-6);                          // a real fit, not an exact one
    expect(worst).toBeCloseTo(fit.maxError, 12);
  });
});

describe('manimgx animations as lanes [0.58.0]', () => {
  const s = RATE_FUNCTIONS.smooth;
  it('carry the scalars motion.py moves, at its defaults', () => {
    // ShowPassingFlash (time_width 0.1): the window [1.1·s − 0.1, 1.1·s] clipped to the path
    const pf = ANIMATION_CURVES.ShowPassingFlash.lanes;
    for (const t of [0.1, 0.3, 0.5, 0.7, 0.95]) {
      expect(pf[0].f(t)).toBeCloseTo(Math.min(1, 1.1 * s(t)), 14);
      expect(pf[1].f(t)).toBeCloseTo(Math.max(0, 1.1 * s(t) - 0.1), 14);
    }
    // Circumscribe: head reaches the end at t ≈ 0.618, the tail leaves the start at t ≈ 0.382 (the corners keyed)
    expect(smoothInverse(1 / 1.3)).toBeCloseTo(0.618, 3); expect(smoothInverse(0.3 / 1.3)).toBeCloseTo(0.382, 3);
    // Flash (time_width 1): the head is full at the middle, the tail starts there
    expect(ANIMATION_CURVES.Flash.lanes[0].f(0.5)).toBe(1); expect(ANIMATION_CURVES.Flash.lanes[1].f(0.5)).toBe(0);
    // Indicate: there_and_back; Wiggle: there_and_back and wiggle(·, 6) of the eased time, six half-swings to ±0.973
    expect(ANIMATION_CURVES.Indicate.lanes[0].f(0.5)).toBe(1);
    const rock = ANIMATION_CURVES.Wiggle.lanes[1].f, swings = turningPoints(rock);
    expect(swings).toHaveLength(6);
    expect(Math.max(...swings.map(rock))).toBeCloseTo(0.5 + 0.5 * 0.973, 2); expect(Math.min(...swings.map(rock))).toBeCloseTo(0.5 - 0.5 * 0.973, 2);
    // Broadcast: ripple k grows over [k/9, (k + 5)/9] of its 3 s
    const ripples = ANIMATION_CURVES.Broadcast.lanes;
    expect(ripples).toHaveLength(5);
    ripples.forEach((r, k) => { expect(r.f(k / 9)).toBe(0); expect(r.f((k + 5) / 9)).toBe(1); expect(r.f((k + 2.5) / 9)).toBeCloseTo(0.5, 12); });
    // ApplyWave: the centre point peaks when the front is at the middle, t = 0.5, and is flat outside 0.392 … 0.608
    const centre = ANIMATION_CURVES.ApplyWave.lanes[2].f;
    expect(centre(0.5)).toBeCloseTo(1, 12); expect(centre(0.39)).toBe(0); expect(centre(0.61)).toBe(0);
    // SpiralIn: opacity full from smooth = 0.3; FocusOn's dim ends at its opacity 0.2
    expect(ANIMATION_CURVES.SpiralIn.lanes[2].f(smoothInverse(0.3) + 1e-9)).toBe(1);
    expect(ANIMATION_CURVES.FocusOn.lanes[1].f(1)).toBeCloseTo(0.2, 15);
    // default run times
    expect(Object.fromEntries(Object.entries(ANIMATION_CURVES).map(([k, v]) => [k, v.seconds]))).toEqual({
      FadeIn: 1, FadeOut: 1, Indicate: 1, Wiggle: 2, Flash: 1, Circumscribe: 1, ShowPassingFlash: 1, DrawBorderThenFill: 2, Write: 1, SpiralIn: 1, FocusOn: 2, Broadcast: 3, ApplyWave: 2, Rotating: 5,
    });
  });
});
