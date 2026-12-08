/**
 * 0.26.0 — the mode `ease:<s0>,<s1>`: a segment with any pair of end slopes (each 0…3, a share of the chord's slope),
 * played by the ONE cubic Hermite in parameterEvaluation.easeUnit's 'ease' case. This is the mode's own suite: its
 * grammar and clamp (easeSlopes, THE classifier — bendTau's sibling), its spellings (easeString, easeMode,
 * slopesOfMode), the Hermite against the named expressions (within 1e-15, never bit for bit: the named modes and the
 * bends keep their own expressions), the exact slices (easeHeadSlopes / easeTailSlopes against sampling, and null exactly
 * where a slice leaves the box by more than EASE_SLICE_EPS), the mirror, the bend slice helpers moved out of span.ts
 * text for text, the readers on an ease: string (modeKindOf, canonicalMode, segmentModeString, spellMode, playsSame),
 * and the versions — eval.3 and schema 6.
 */
import { describe, expect, it } from 'vitest';
import {
  bendHeadTau, bendTailTau, bendTau, canonicalMode, EASE_MAX, EASE_SLICE_EPS, easeHeadSlopes, easeMode, easeSlope, easeSlopes, easeString,
  easeTailSlopes, easeUnit, EVALUATOR_VERSION, mirrorEase, modeKindOf, sampleKeys, sampleKeysSorted, segmentEase, segmentMode, segmentModeString,
  segmentValueAt, slopesOfMode,
} from './parameterEvaluation';
import { playsSame, spellMode } from './kfGen/span';
import { PROJECT_SCHEMA } from './project';
import type { KfPoint } from './state';

/** mulberry32: the same pairs every run. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (x: number) => Math.max(0, Math.min(3, x));
/** The Hermite as the spec writes it, for the reader: what easeUnit('ease') must be (checked bit for bit below, once). */
const hermite = (s0: number, s1: number, u: number) => u * u * (3 - 2 * u) + s0 * (u * (1 - u) * (1 - u)) + s1 * (u * u * (u - 1));
const U = Array.from({ length: 1001 }, (_, i) => i / 1000);
const NAMED_POINTS: [string, number, number][] = [['linear', 1, 1], ['smooth', 0, 0], ['easein', 0, 3], ['easeout', 3, 0]];

describe('easeSlopes — the grammar and the clamp', () => {
  it('reads ease:<half>,<half> — a plain decimal each, an optional sign and exponent — into the pair', () => {
    const ok: [string, number, number][] = [
      ['ease:1,2', 1, 2], ['ease:1.5,0', 1.5, 0], ['ease:.5,2.', 0.5, 2], ['ease:+1,+2.25', 1, 2.25], ['ease:1e-7,2.5', 1e-7, 2.5],
      ['ease:5e-324,3', 5e-324, 3], ['ease:1E0,2e+0', 1, 2], ['ease:0.30000000000000004,1', 0.30000000000000004, 1], ['ease:1.2345678,0.5', 1.2345678, 0.5],
      ['ease:0,0', 0, 0], ['ease:3,3', 3, 3], ['ease:1,1', 1, 1], ['ease:0,3', 0, 3], ['ease:3,0', 3, 0],
    ];
    for (const [m, a, b] of ok) {
      const s = easeSlopes(m);
      expect({ m, s }).toEqual({ m, s: [a, b] });
      expect(Object.is(s![0], a) && Object.is(s![1], b)).toBe(true);
    }
  });

  it('clamps each half into [0, EASE_MAX] — never refuses a pair past the box; −0 clamps to 0; 1e999 is 3', () => {
    expect(EASE_MAX).toBe(3);
    expect(easeSlopes('ease:7,-2')).toEqual([3, 0]);
    expect(easeSlopes('ease:3.5,1.2')).toEqual([3, 1.2]);
    expect(easeSlopes('ease:-1,4')).toEqual([0, 3]);
    expect(easeSlopes('ease:3.0004,-0.0004')).toEqual([3, 0]);
    expect(easeSlopes('ease:1e999,0')).toEqual([3, 0]);
    const z = easeSlopes('ease:-0,1')!;
    expect(Object.is(z[0], 0)).toBe(true);
    expect(Object.is(z[0], -0)).toBe(false);
  });

  it('refuses a blank, a hex, an Infinity or a NaN half, a missing or a third half, any other prefix, and anything not a string', () => {
    const bad: unknown[] = [
      'ease:', 'ease:1', 'ease:1,', 'ease:,1', 'ease:a,b', 'ease:1,2,3', 'ease:NaN,1', 'ease:Infinity,0', 'ease:-Infinity,0', 'ease: 1, 2', 'ease: ,1',
      'ease:0x1,1', 'ease:1,2 ', 'ease:1_0,2', 'ease:1.2.3,0', 'ease:1e,2', 'ease:1,2e', 'ease:1;2', 'ease:1,,2', 'ease:1..2,1', 'ease:0.5;0.5', 'EASE:1,2', 'Ease:1,2',
      ' ease:1,2', 'ease 1,2', 'bend:0.5', 'linear', 'smooth', 'stepped', 'easein', 'easeout', 'foo', '', undefined, null, 1, {}, [], 'constructor', '__proto__',
    ];
    for (const m of bad) expect({ m, s: easeSlopes(m) }).toEqual({ m, s: null });
    // Number() alone would have read these two as [0, 1] and [1, 1]
    expect(Number(' ')).toBe(0);
    expect(Number('0x1')).toBe(1);
  });

  it('returns a fresh array each call, Object.is-equal whatever was parsed before (the one-entry cache is invisible)', () => {
    const a = easeSlopes('ease:1,2'), b = easeSlopes('ease:3,3'), c = easeSlopes('ease:1,2'), d = easeSlopes('ease:1,2');
    expect(c).not.toBe(d);
    expect(c).toEqual(a);
    expect(b).toEqual([3, 3]);
    c![0] = 99;                                                   // (a caller writing into its copy reaches no one else)
    expect(easeSlopes('ease:1,2')).toEqual([1, 2]);
    expect(easeSlopes('ease:1,')).toBeNull();
    expect(easeSlopes('ease:1,2')).toEqual([1, 2]);
    expect(easeSlopes('ease:1,')).toBeNull();
    expect(easeSlopes('ease:1,')).toBeNull();
    expect(easeSlopes('ease:7,-2')).toEqual([3, 0]);
    expect(canonicalMode('ease:7,-2')).toBe('ease:3,0');
    expect(canonicalMode('ease:1,2')).toBe('ease:1,2');
    expect(easeSlopes('ease:7,-2')).toEqual([3, 0]);
  });
});

describe('easeString / easeMode / slopesOfMode — the spellings', () => {
  it('easeString writes the clamped pair in shortest round-trip digits: easeSlopes(easeString(a, b)) is the clamped pair, Object.is, on 10,000 random pairs', () => {
    const r = rng(2026);
    for (let i = 0; i < 10_000; i++) {
      const a = r() * 5 - 1, b = r() * 5 - 1;
      const m = easeString(a, b);
      expect(m.startsWith('ease:')).toBe(true);
      const s = easeSlopes(m)!;
      if (!Object.is(s[0], clamp(a)) || !Object.is(s[1], clamp(b))) expect({ a, b, m, s }).toBe('round-trips');
      expect(canonicalMode(m)).toBe(m);                           // (in the box: verbatim)
      expect(modeKindOf(m)).toBe('ease');
    }
    expect(easeString(1.2345678, 0.5)).toBe('ease:1.2345678,0.5');
    expect(easeString(7, -2)).toBe('ease:3,0');
    expect(easeString(-0, 1)).toBe('ease:0,1');
    expect(easeString(0.1 + 0.2, 1)).toBe('ease:0.30000000000000004,1');
  });

  it('easeMode names exactly the four named points — (1,1) (0,0) (0,3) (3,0) — and spells ease: everywhere else, the clamp first', () => {
    for (const [name, a, b] of NAMED_POINTS) expect(easeMode(a, b)).toBe(name);
    expect(easeMode(7, -2)).toBe('easeout');
    expect(easeMode(-1, 4)).toBe('easein');
    expect(easeMode(-0, -0)).toBe('smooth');
    for (const [a, b] of [[1, 1.0000001], [0.9999999, 1], [0, 2.9999999], [3, 1e-9], [3, 3], [1.5, 1.5], [2, 0.5], [0, 1.5]]) {
      const m = easeMode(a, b);
      expect(m).toBe(easeString(a, b));
      expect(modeKindOf(m)).toBe('ease');
    }
  });

  it('slopesOfMode: the pair of every playable, non-hold mode — the table, a bend on its arm, an ease its own, STEPPED null, the lane default and a malformed string', () => {
    for (const [name, a, b] of NAMED_POINTS) expect(slopesOfMode(name, true)).toEqual([a, b]);
    expect(slopesOfMode('stepped', true)).toBeNull();
    expect(slopesOfMode(undefined, true)).toEqual([0, 0]);
    expect(slopesOfMode(undefined, false)).toEqual([1, 1]);
    expect(slopesOfMode(undefined, undefined)).toEqual([0, 0]);
    expect(slopesOfMode('', false)).toEqual([1, 1]);
    for (const m of ['foo', 'bend:abc', 'bend:0.0003', 'ease:1,', 'ease:a,b', 'constructor']) expect({ m, s: slopesOfMode(m, true) }).toEqual({ m, s: [1, 1] });
    expect(slopesOfMode('ease:2,0.5', true)).toEqual([2, 0.5]);
    expect(slopesOfMode('ease:7,-2', true)).toEqual([3, 0]);
    expect(slopesOfMode('ease:1,1', true)).toEqual([1, 1]);
    expect(slopesOfMode('bend:0.5', true)).toEqual([2, 0.5]);
    expect(slopesOfMode('bend:-0.5', true)).toEqual([0.5, 2]);
    expect(slopesOfMode('bend:1', true)).toEqual([3, 0]);
    expect(slopesOfMode('bend:-1', true)).toEqual([0, 3]);
    // the pair of a bend is the point on its arm: its Hermite slope coefficients equal easeSlope's bend branch in the maths —
    // measured 1.33e-15 apart at worst over the 1,998 three-decimal bends (bend:-0.995: 3·2.995 − 6 against −3τ), never bit for bit
    let n = 0, worst = 0;
    for (let k = -999; k <= 999; k++) {
      if (!k) continue;
      const tau = k / 1000, m = `bend:${tau}`;
      const [s0, s1] = slopesOfMode(m, false)!;
      expect(s0).toBe(tau > 0 ? 1 + 2 * tau : 1 + tau);
      expect(s1).toBe(tau > 0 ? 1 - tau : 1 - 2 * tau);
      const want = easeSlope('bend', tau), got = easeSlope('ease', 0, s0, s1);
      for (let i = 0; i < 3; i++) worst = Math.max(worst, Math.abs(got[i] - want[i]));
      n++;
    }
    expect(n).toBe(1998);
    expect(worst).toBeLessThanOrEqual(2e-15);
  });
});

describe('easeUnit / easeSlope — the one Hermite, only for the EASE kind', () => {
  it('the ease case is the spec expression, bit for bit, with s0 = s1 = 0 as its defaults', () => {
    const r = rng(7);
    for (let i = 0; i < 5000; i++) {
      const s0 = r() * 3, s1 = r() * 3, u = r();
      expect(Object.is(easeUnit('ease', 0, u, s0, s1), hermite(s0, s1, u))).toBe(true);
      expect(easeSlope('ease', 0, s0, s1)).toEqual([3 * s0 + 3 * s1 - 6, 6 - 4 * s0 - 2 * s1, s0]);
    }
    for (const u of U) {
      expect(Object.is(easeUnit('ease', 0, u), easeUnit('ease', 0, u, 0, 0))).toBe(true);
      expect(Object.is(easeUnit('ease', 5, u), easeUnit('ease', 0, u))).toBe(true);     // (τ is not an ease's parameter)
    }
    expect(easeSlope('ease', 0)).toEqual(easeSlope('ease', 0, 0, 0));
    expect(easeUnit('ease', 0, 0, 2, 0.5)).toBe(0);
    expect(easeUnit('ease', 0, 1, 2, 0.5)).toBe(1);
  });

  it('every named mode and every bend is a point of the Hermite in the maths — within 1e-15 of its own expression, NEVER asserted bit for bit', () => {
    for (const [name, a, b] of NAMED_POINTS) {
      for (const u of U) expect(Math.abs(easeUnit('ease', 0, u, a, b) - easeUnit(name as 'linear', 0, u))).toBeLessThanOrEqual(1e-15);
    }
    for (const tau of [0.35, 0.123, 0.999, 0.001, 1, -0.35, -0.123, -0.999, -0.001, -1, 0.5, -0.5]) {
      const [a, b] = slopesOfMode(`bend:${tau}`, false)!;
      for (const u of U) expect(Math.abs(easeUnit('ease', 0, u, a, b) - easeUnit('bend', tau, u))).toBeLessThanOrEqual(1e-15);
    }
  });

  it('the existing kinds keep their expressions with three arguments — a fourth and fifth are unread there', () => {
    const r = rng(11);
    for (let i = 0; i < 2000; i++) {
      const u = r(), tau = r() * 2 - 1;
      expect(Object.is(easeUnit('smooth', 0, u), u * u * (3 - 2 * u))).toBe(true);
      expect(Object.is(easeUnit('easein', 0, u), u * u * u)).toBe(true);
      expect(Object.is(easeUnit('easeout', 0, u), 1 - Math.pow(1 - u, 3))).toBe(true);
      expect(Object.is(easeUnit('bend', tau, u), tau > 0 ? (1 - tau) * u + tau * (1 - Math.pow(1 - u, 3)) : (1 + tau) * u - tau * (u * u * u))).toBe(true);
      expect(Object.is(easeUnit('linear', 0, u), u)).toBe(true);
      expect(Object.is(easeUnit('stepped', 0, u), u)).toBe(true);
      for (const kind of ['smooth', 'easein', 'easeout', 'bend', 'linear', 'stepped'] as const) {
        expect(Object.is(easeUnit(kind, tau, u, 2.5, 0.1), easeUnit(kind, tau, u))).toBe(true);
        expect(easeSlope(kind, tau, 2.5, 0.1)).toEqual(easeSlope(kind, tau));
      }
    }
  });

  it('on the box the Hermite starts at 0, ends at 1, never runs backwards and is never steeper than 3 — tight at (3,3), where the middle is flat', () => {
    const r = rng(3);
    let backwards = 0, steep = 0, ends = 0, minSlope = Infinity, maxSlope = -Infinity;
    for (let i = 0; i < 400; i++) {
      const s0 = i < 4 ? [0, 3, 0, 3][i] : r() * 3, s1 = i < 4 ? [0, 0, 3, 3][i] : r() * 3;
      const [q2, q1, q0] = easeSlope('ease', 0, s0, s1);
      if (easeUnit('ease', 0, 0, s0, s1) !== 0 || easeUnit('ease', 0, 1, s0, s1) !== 1) ends++;
      let prev = 0;
      for (const u of U) {
        const v = easeUnit('ease', 0, u, s0, s1);
        if (v < prev - 1e-15) backwards++;
        prev = v;
        const d = q2 * u * u + q1 * u + q0;
        if (d > 3 + 1e-12 || d < -1e-12) steep++;
        if (d < minSlope) minSlope = d;
        if (d > maxSlope) maxSlope = d;
      }
    }
    expect({ backwards, steep, ends }).toEqual({ backwards: 0, steep: 0, ends: 0 });
    expect(minSlope).toBeGreaterThanOrEqual(-1e-12);
    expect(maxSlope).toBe(3);                                       // (reached on the edges s0 = 3 at u = 0 and s1 = 3 at u = 1, never inside)
    expect(easeSlope('ease', 0, 3, 3)).toEqual([12, -12, 3]);
    expect(12 * 0.25 - 12 * 0.5 + 3).toBe(0);
  });
});

describe('easeHeadSlopes / easeTailSlopes — a slice of a Hermite is a Hermite', () => {
  it('the head [0, a] and the tail [a, 1] re-drawn from their slopes play the parent within 1e-12, on 300 random slices', () => {
    const r = rng(26);
    let heads = 0, tails = 0;
    for (let i = 0; i < 300; i++) {
      const s0 = r() * 3, s1 = r() * 3, a = 0.02 + r() * 0.96;
      const Pa = easeUnit('ease', 0, a, s0, s1);
      const h = easeHeadSlopes(s0, s1, a), t = easeTailSlopes(s0, s1, a);
      if (h) {
        heads++;
        for (let j = 0; j <= 100; j++) {
          const w = j / 100;
          expect(Math.abs(easeUnit('ease', 0, w, h[0], h[1]) - easeUnit('ease', 0, a * w, s0, s1) / Pa)).toBeLessThanOrEqual(1e-12);
        }
      }
      if (t) {
        tails++;
        for (let j = 0; j <= 100; j++) {
          const w = j / 100;
          expect(Math.abs(easeUnit('ease', 0, w, t[0], t[1]) - (easeUnit('ease', 0, a + (1 - a) * w, s0, s1) - Pa) / (1 - Pa))).toBeLessThanOrEqual(1e-12);
        }
      }
    }
    expect(heads).toBeGreaterThan(270);
    expect(tails).toBeGreaterThan(270);
  });

  it('the halves of the named points and of a bend are what the kernel rules say: smooth at ½ → (0,1.5) / (1.5,0), ease-in head stays (0,3), ease-out tail stays (3,0), bend halves on the bend line', () => {
    const near = (got: [number, number] | null, want: [number, number]) => { expect(got).not.toBeNull(); expect(Math.abs(got![0] - want[0])).toBeLessThanOrEqual(1e-12); expect(Math.abs(got![1] - want[1])).toBeLessThanOrEqual(1e-12); };
    near(easeHeadSlopes(0, 0, 0.5), [0, 1.5]);
    near(easeTailSlopes(0, 0, 0.5), [1.5, 0]);
    near(easeHeadSlopes(0, 3, 0.5), [0, 3]);
    near(easeTailSlopes(3, 0, 0.5), [3, 0]);
    near(easeHeadSlopes(0, 3, 0.7), [0, 3]);
    near(easeTailSlopes(3, 0, 0.3), [3, 0]);
    // a bend τ<0's head lies on the τ<0 arm (2s0' + s1' = 3) with τ' = s0' − 1 = bendHeadTau; a τ>0's tail on the τ>0 arm with τ' = 1 − s1' = bendTailTau
    for (const tau of [-0.4, -0.123, -0.999]) for (const a of [0.1, 0.5, 0.9]) {
      const [s0, s1] = slopesOfMode(`bend:${tau}`, false)!;
      const h = easeHeadSlopes(s0, s1, a)!;
      expect(Math.abs(2 * h[0] + h[1] - 3)).toBeLessThanOrEqual(1e-12);
      expect(Math.abs((h[0] - 1) - bendHeadTau(tau, a))).toBeLessThanOrEqual(1e-12);
    }
    for (const tau of [0.4, 0.123, 0.999]) for (const a of [0.1, 0.5, 0.9]) {
      const [s0, s1] = slopesOfMode(`bend:${tau}`, false)!;
      const t = easeTailSlopes(s0, s1, a)!;
      expect(Math.abs(t[0] + 2 * t[1] - 3)).toBeLessThanOrEqual(1e-12);
      expect(Math.abs((1 - t[1]) - bendTailTau(tau, a))).toBeLessThanOrEqual(1e-12);
    }
  });

  it('null exactly where a slope leaves the box by more than EASE_SLICE_EPS (1e-7): ease:3,0 tails at a = 0.995…0.999 answer, the (3,3) corner at a ≠ ½ does not, ease:3,3 at ½ is exactly (3,0) / (0,3)', () => {
    expect(EASE_SLICE_EPS).toBe(1e-7);
    // a ≥ 0.995 on a parent with s1 = 0: the cancellation in 1 − P(a) overshoots 3 by ~2e-9 — inside the tolerance, clamped back into the box
    for (const a of [0.995, 0.996, 0.997, 0.998, 0.999]) {
      const t = easeTailSlopes(3, 0, a);
      expect(t).not.toBeNull();
      expect(t![0]).toBeLessThanOrEqual(3);
      expect(Math.abs(t![0] - 3)).toBeLessThanOrEqual(1e-6);
      expect(t![1]).toBe(0);
    }
    // the corner: for a < ½ the tail is steeper than 3, for a > ½ the head — never both; at ½ both halves are exact and named points spelled as eases
    for (let i = 1; i <= 99; i++) {
      const a = i / 100;
      const h = easeHeadSlopes(3, 3, a), t = easeTailSlopes(3, 3, a);
      if (a < 0.5) { expect({ a, h: !!h, t }).toEqual({ a, h: true, t: null }); }
      else if (a > 0.5) { expect({ a, h, t: !!t }).toEqual({ a, h: null, t: true }); }
      else { expect(h).toEqual([3, 0]); expect(t).toEqual([0, 3]); }
    }
    expect(easeString(...easeHeadSlopes(3, 3, 0.5)!)).toBe('ease:3,0');
    expect(easeString(...easeTailSlopes(3, 3, 0.5)!)).toBe('ease:0,3');
    expect(easeHeadSlopes(3, 3, 0.6)).toBeNull();                                        // (3.571, 0.143)
    // a genuine overshoot stays refused, by more than 1e-6: of the 1,998 slices of ease:3,1.5 (999 heads, 999 tails) 199 leave the box —
    // its heads past a ≈ 0.8, where the curve dips under the chord — and 998 of ease:3,3's (every a but ½, one half each)
    const refusedOf = (s0: number, s1: number) => { let n = 0; for (let i = 1; i <= 999; i++) { if (!easeHeadSlopes(s0, s1, i / 1000)) n++; if (!easeTailSlopes(s0, s1, i / 1000)) n++; } return n; };
    expect(refusedOf(3, 1.5)).toBe(199);
    expect(refusedOf(3, 3)).toBe(998);
    for (const [s0, s1] of [[3, 0], [0, 3], [0, 0], [1, 1], [3, 1], [2, 2], [3, 0.5]]) expect({ s0, s1, refused: refusedOf(s0, s1) }).toEqual({ s0, s1, refused: 0 });
    // never a slope under 0 by more than round-off: a slice of a monotone curve is monotone; an end with slope 0 stays 0
    for (const a of [0.1, 0.5, 0.9]) {
      expect(easeHeadSlopes(0, 1.5, a)![0]).toBe(0);
      expect(easeTailSlopes(1.5, 0, a)![1]).toBe(0);
    }
    // outside (0, 1) there is no slice
    for (const a of [0, 1, -0.1, 1.1, NaN]) { expect(easeHeadSlopes(2, 0.5, a)).toBeNull(); expect(easeTailSlopes(2, 0.5, a)).toBeNull(); }
    // the pair comes back clamped
    for (let i = 0; i < 300; i++) {
      const s0 = (i * 7919) % 300 / 100, s1 = (i * 104729) % 300 / 100, a = 0.01 + (i % 98) / 100;
      for (const p of [easeHeadSlopes(s0, s1, a), easeTailSlopes(s0, s1, a)]) if (p) { expect(p[0]).toBeGreaterThanOrEqual(0); expect(p[0]).toBeLessThanOrEqual(3); expect(p[1]).toBeGreaterThanOrEqual(0); expect(p[1]).toBeLessThanOrEqual(3); }
    }
  });
});

describe('the mirror', () => {
  it('1 − P_{s0,s1}(1 − u) = P_{s1,s0}(u) within 1e-15; mirrorEase swaps the clamped pair in full digits and is null for anything else', () => {
    const r = rng(99);
    for (let i = 0; i < 200; i++) {
      const s0 = r() * 3, s1 = r() * 3;
      for (const u of U) expect(Math.abs((1 - easeUnit('ease', 0, 1 - u, s0, s1)) - easeUnit('ease', 0, u, s1, s0))).toBeLessThanOrEqual(1e-15);
      const m = easeString(s0, s1);
      expect(mirrorEase(m)).toBe(easeString(s1, s0));
      expect(mirrorEase(mirrorEase(m))).toBe(m);
    }
    expect(mirrorEase('ease:0.5,2')).toBe('ease:2,0.5');
    expect(mirrorEase('ease:1.2345678,0.5')).toBe('ease:0.5,1.2345678');
    expect(mirrorEase('ease:7,-2')).toBe('ease:0,3');
    expect(mirrorEase('ease:1,1')).toBe('ease:1,1');
    for (const m of ['linear', 'easein', 'bend:0.5', 'ease:1,', 'foo', undefined, null]) expect(mirrorEase(m)).toBeNull();
  });
});

describe('the bend slice helpers moved out of span.ts, text for text', () => {
  it('bendHeadTau / bendTailTau are Object.is-equal to the kernel expressions of 0.25.0 on 1,998 bends × 9 values of a', () => {
    let n = 0;
    for (let k = -999; k <= 999; k++) {
      if (!k) continue;
      const tau = k / 1000;
      for (const a of [0.05, 0.1, 0.25, 0.4, 0.5, 0.6, 0.75, 0.9, 0.95]) {
        const head = (tau * a * a) / ((1 + tau) - tau * a * a);
        const c = (1 - a) * (1 - a);
        const tail = (tau * c) / ((1 - tau) + tau * c);
        if (!Object.is(bendHeadTau(tau, a), head) || !Object.is(bendTailTau(tau, a), tail)) expect({ tau, a }).toBe('bit-identical');
        n++;
      }
    }
    expect(n).toBe(1998 * 9);
  });
});

describe('the readers on an ease: string', () => {
  it('modeKindOf: a well-formed ease: is kind ease — past the box too, and a named point spelled as one; a malformed one is no mode', () => {
    for (const m of ['ease:2,0.5', 'ease:1.2345678,0.5', 'ease:7,-2', 'ease:1,1', 'ease:0,0', 'ease:3,3', 'ease:-0,1', 'ease:1e-7,2.5']) expect({ m, kind: modeKindOf(m) }).toEqual({ m, kind: 'ease' });
    for (const m of ['ease:', 'ease:1', 'ease:1,', 'ease:,1', 'ease:a,b', 'ease:1,2,3', 'ease:NaN,1', 'ease:Infinity,0', 'ease: 1, 2', 'ease:0x1,1']) expect({ m, kind: modeKindOf(m) }).toEqual({ m, kind: null });
    // the order of the tests: no string is both — a bend is never an ease, a named mode never either
    expect(modeKindOf('bend:0.5')).toBe('bend');
    expect(modeKindOf('linear')).toBe('linear');
    expect(segmentMode([0, 0, 'ease:2,0.5'], true)).toBe('ease');
    expect(segmentMode([0, 0, 'ease:1,'], true)).toBe('linear');
    expect(segmentMode([0, 0, 'ease:1,'], false)).toBe('linear');
    expect(segmentEase([0, 0, 'ease:2,0.5'])).toEqual([2, 0.5]);
    expect(segmentEase([0, 0, 'bend:0.5'])).toBeNull();
    expect(segmentEase([0, 0])).toBeNull();
  });

  it('canonicalMode: an ease in the box is the digits the user wrote, verbatim; one the clamp moved is easeString of the clamped pair; a malformed one is null', () => {
    for (const m of ['ease:2,0.5', 'ease:1.2345678,0.5', 'ease:1.0,2', 'ease:1,1', 'ease:0,0', 'ease:3,3', 'ease:-0,1', 'ease:1e-7,2.5', 'ease:+1,2', 'ease:.5,2.', 'ease:1E0,2']) expect(canonicalMode(m)).toBe(m);
    expect(canonicalMode('ease:7,-2')).toBe('ease:3,0');
    expect(canonicalMode('ease:3.5,1.2')).toBe('ease:3,1.2');
    expect(canonicalMode('ease:-1,4')).toBe('ease:0,3');
    expect(canonicalMode('ease:3.0004,-0.0004')).toBe('ease:3,0');
    expect(canonicalMode('ease:1e999,1')).toBe('ease:3,1');
    for (const m of ['ease:', 'ease:1,', 'ease:a,b', 'ease:1,2,3', 'ease:NaN,1', 'ease: 1, 2']) expect(canonicalMode(m)).toBeNull();
    // the bend precedent stands
    expect(canonicalMode('bend:1.5')).toBe('easeout');
    expect(canonicalMode('bend:0.35')).toBe('bend:0.350');
    expect(canonicalMode('bend:abc')).toBe('linear');
    expect(canonicalMode('smooth')).toBe('smooth');
    expect(canonicalMode('foo')).toBeNull();
  });

  it('segmentModeString and spellMode carry an ease: whole; a bend stays at 3 decimals in segmentModeString and full in spellMode; a malformed ease is the straight line', () => {
    const k = (m: string | undefined): KfPoint => (m === undefined ? [0, 0] : [0, 0, m]);
    for (const m of ['ease:2,0.5', 'ease:1.2345678,0.5', 'ease:7,-2', 'ease:1,1']) {
      expect(segmentModeString(k(m), true)).toBe(m);
      expect(spellMode(k(m), true)).toBe(m);
      expect(spellMode(k(m), false)).toBe(m);
    }
    expect(segmentModeString(k('bend:0.12345678'), true)).toBe('bend:0.123');
    expect(spellMode(k('bend:0.12345678'), true)).toBe('bend:0.12345678');
    expect(segmentModeString(k('ease:1,'), true)).toBe('linear');
    expect(spellMode(k('ease:1,'), true)).toBe('linear');
    expect(segmentModeString(k(undefined), true)).toBe('smooth');
    expect(spellMode(k(undefined), false)).toBe('linear');
  });

  it('playsSame: two eases play the same only when their clamped pairs match slope for slope (Object.is) — a slope-only edit is never a no-op', () => {
    const at = (m: string): KfPoint[] => [[0, 0, m], [4, 1]];
    expect(playsSame(at('ease:1,2'), at('ease:1,2.5'), true)).toBe(false);
    expect(playsSame(at('ease:1,2'), at('ease:1.5,2'), true)).toBe(false);
    expect(playsSame(at('ease:1,2'), at('ease:1.0,2.0'), true)).toBe(true);
    expect(playsSame(at('ease:7,-2'), at('ease:3,0'), true)).toBe(true);
    expect(playsSame(at('ease:1,1'), at('linear'), true)).toBe(false);
    expect(playsSame(at('ease:2,0.5'), at('bend:0.5'), true)).toBe(false);
    expect(playsSame(at('ease:1,'), at('linear'), true)).toBe(true);
    expect(playsSame(at('ease:1,'), at('smooth'), true)).toBe(false);
  });

  it('segmentValueAt on an ease: key is v0 + (v1 − v0) · easeUnit(ease, 0, t, s0, s1), Object.is, and sampleKeysSorted is sampleKeys there', () => {
    const r = rng(1234);
    let n = 0;
    for (let i = 0; i < 200; i++) {
      const m = i % 10 === 0 ? 'ease:7,-2' : i % 10 === 5 ? 'ease:1,1' : easeString(r() * 3, r() * 3);
      const [s0, s1] = easeSlopes(m)!;
      const b0 = r() * 8, b1 = b0 + (i % 7 === 0 ? 0.001 : 0.5 + r() * 4), v0 = r(), v1 = r();
      const keys: KfPoint[] = [[b0, v0, m], [b1, v1]];
      for (let j = 1; j <= 50; j++) {
        const b = b0 + (b1 - b0) * (j / 50);
        const t = (b - b0) / Math.max(1e-6, b1 - b0);
        const want = v0 + (v1 - v0) * easeUnit('ease', 0, t, s0, s1);
        const smooth = j % 2 === 0;
        if (!Object.is(segmentValueAt(keys[0], keys[1], b, smooth), want)) expect({ m, b }).toBe('Object.is');
        if (!Object.is(sampleKeys(keys, b, smooth), want) || !Object.is(sampleKeysSorted(keys, b, smooth), want)) expect({ m, b }).toBe('Object.is');
        n++;
      }
    }
    expect(n).toBe(200 * 50);
  });
});

describe('the versions', () => {
  it('EVALUATOR_VERSION is eval.3 — an ease changed what a lane is worth (a build before it plays an ease as a straight line)', () => {
    expect(EVALUATOR_VERSION).toBe('strukture.eval.3');
  });

  it('PROJECT_SCHEMA is 6 or later — additive; an ease is read from any schema', () => {
    expect(PROJECT_SCHEMA).toBeGreaterThanOrEqual(6);
  });

  it('bendTau never reads an ease, whatever its digits', () => {
    for (const m of ['ease:1,2', 'ease:7,-2', 'ease:1,']) expect(Number.isNaN(bendTau(m))).toBe(true);
  });
});
