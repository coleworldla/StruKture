/**
 * A ★ lane preset saved while the lane's easing is CUSTOM (0.23.1). CURVE LAB saves the lane as it stands —
 * { kind: 'lane', easing: 'CUSTOM', manual } — and clicking the tile puts it back correctly, but presetVal knew
 * only BEZIER and MANUAL by name: CUSTOM fell through to snCurveVal, whose last resort is a sine hump. So the
 * tile drew a sine, a drag (curveFn of the preset payload — what a drop onto a lane writes) wrote a sine, and
 * the preset applied to a note (bakeFrom) baked one. A lane preset now draws what the lane plays: ease().
 */
import { describe, expect, it } from 'vitest';
import { bakeFrom, ease, presetVal, sampleShape, snCurveVal, type CurvePreset } from './curves';
import { curveClass, curveFn } from './curveTypes';
import type { KfPoint, LaneCfg } from './state';

const clone = <T,>(o: T): T => JSON.parse(JSON.stringify(o)) as T;
const manual: KfPoint[] = [[0, 0.1, 'linear'], [0.4, 0.9, 'stepped'], [0.7, 0.3, 'linear'], [1, 0.6]];
const lane = (easing: string): LaneCfg => ({ behavior: 'Envelope Follow', easing, bez: [0.3, 0.05, 0.6, 0.95], shape: [[0, 1, 'smooth'], [1, 0]], manual: clone(manual) });
/** exactly what CURVE LAB's + SAVE writes for a lane (CurveLab.tsx saveCurvePreset) */
const saved = (c: LaneCfg, name = 'mine'): CurvePreset => ({ name, kind: 'lane', easing: c.easing, bez: c.bez ? clone(c.bez) : null, manual: c.manual ? clone(c.manual) : null });
const U = Array.from({ length: 81 }, (_, i) => i / 80);

describe('a ★ lane preset saved while the lane is CUSTOM', () => {
  const c = lane('CUSTOM');
  const p = saved(c);

  it('draws the lane\'s own points — what the lane plays — not a sine', () => {
    for (const u of U) expect(presetVal(p, u), `u ${u}`).toBeCloseTo(ease('CUSTOM', u, c), 9);
    // the points, spelled out: a linear rise, the stepped hold, a linear leg
    expect(presetVal(p, 0.2)).toBeCloseTo(0.5, 9);
    expect(presetVal(p, 0.55)).toBeCloseTo(0.9, 9);
    expect(presetVal(p, 0.85)).toBeCloseTo(0.45, 9);
    // what it used to draw
    expect(presetVal(p, 0.5)).not.toBeCloseTo(snCurveVal('CUSTOM', 0.5), 3);
  });

  it('drags as its points: a drop onto a lane (curveFn of the payload) writes the shape the tile shows', () => {
    const f = curveFn({ kind: 'preset', preset: clone(p) })!;
    for (const u of U) expect(f(u), `u ${u}`).toBeCloseTo(sampleShape(manual, u), 9);
    // classed by its own ends (0.1 → 0.6: a shape), not the sine's (0 → 0: an envelope) — and a rise when its points rise
    expect(curveClass({ kind: 'preset', preset: p })).toBe('shape');
    expect(curveClass({ kind: 'preset', preset: { ...p, manual: [[0, 0, 'linear'], [1, 1]] } })).toBe('rise');
  });

  it('bakes its points when it is applied to a note', () => {
    const kf = bakeFrom(p);
    expect(kf).toHaveLength(9);
    kf.forEach(([t, v]) => expect(v, `t ${t}`).toBeCloseTo(Math.round(sampleShape(manual, t) * 100) / 100, 9));
  });

  it('a CUSTOM preset saved without points still draws (the old last resort), never throws', () => {
    const bare: CurvePreset = { name: 'bare', kind: 'lane', easing: 'CUSTOM', bez: null, manual: null };
    for (const u of U) expect(Number.isFinite(presetVal(bare, u))).toBe(true);
  });
});

describe('every other kind of lane preset draws as it did', () => {
  it('MANUAL (a note preset applied to a lane) — its points', () => {
    const c = lane('MANUAL');
    for (const u of U) expect(presetVal(saved(c), u)).toBeCloseTo(ease('MANUAL', u, c), 9);
  });

  it('BEZIER — its handles', () => {
    const c = lane('BEZIER');
    for (const u of U) expect(presetVal(saved(c), u)).toBeCloseTo(ease('BEZIER', u, c), 9);
  });

  it('an AHEasing entry and a recipe — by name, whatever points the lane also carried', () => {
    for (const name of ['easeInCubic', 'easeOutBounce', 'linear', 'Punch', 'Breath', 'Ramp Down']) {
      const c = lane(name);
      for (const u of U) expect(presetVal(saved(c), u), `${name} u ${u}`).toBeCloseTo(ease(name, u, c), 9);
    }
  });

  it('a note preset — its note curve or its keys', () => {
    const note: CurvePreset = { name: 'n', kind: 'note', curve: 'snap', kf: null };
    for (const u of U) expect(presetVal(note, u)).toBeCloseTo(snCurveVal('snap', u), 9);
    const keyed: CurvePreset = { name: 'k', kind: 'note', curve: 'pluck', kf: [[0, 0.2, 'linear'], [1, 0.7]] };
    expect(presetVal(keyed, 0.5)).toBeCloseTo(0.45, 9);
  });
});
