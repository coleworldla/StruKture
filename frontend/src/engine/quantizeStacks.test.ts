/**
 * 0.23.1 R1.2 — QUANTIZE NEVER STACKS THREE. quantizeKeys snaps each cut unit (keys within
 * CUT_UNIT_BEATS of the unit's first) as one unit; a unit of more than two keys — the fitted keys of
 * a short eased segment from insertKeyOnCurve, or keys a user packed together — landed all of them on
 * one beat, and a beat holds at most two keys (a cut: the value arriving, the value leaving). Now a
 * unit that collapses onto one beat keeps its first and its last key, and the others are counted
 * with the keys merged away (which the QUANTIZE log reports).
 */
import { describe, expect, it } from 'vitest';
import { quantizeKeys } from './kfEdit';
import type { KfPoint, KfTrack } from './state';

const lane = (keys: KfPoint[], smooth = true): KfTrack => ({ id: 'q', name: 'Q', addr: '', color: '#fff', smooth, keys });
const sixteenth = (b: number) => Math.round(b * 16) / 16;
const halfBeat = (b: number) => Math.round(b * 2) / 2;
/** the most keys any one beat of the lane holds */
const tallest = (keys: readonly KfPoint[]) => {
  const n = new Map<number, number>();
  for (const k of keys) n.set(k[0], (n.get(k[0]) ?? 0) + 1);
  return Math.max(0, ...n.values());
};

describe('R1.2: QUANTIZE keeps at most two keys on one beat', () => {
  it('the review case: a short eased segment keyed on its curve, quantised to a 1/16 grid', () => {
    // Dense legacy fit keys, explicit now that inserting on a smooth segment writes only one key.
    const tr = lane([[0, 0, 'linear'], [4, 0.2, 'smooth'], [4.002, 0.201, 'smooth'], [4.008, 0.203, 'smooth'], [4.014, 0.208, 'smooth'],
      [4.17, 0.805, 'smooth'], [4.175, 0.827, 'smooth'], [4.18, 0.847, 'smooth'], [4.25, 1, 'linear'], [8, 1]]);
    const k0 = tr.keys[1];
    const fitted = tr.keys.filter((k) => k[0] > 4 && k[0] < 4.25);
    expect(fitted.length).toBeGreaterThan(4);                        // the exact re-lay: many keys a hair apart
    const count = tr.keys.length;
    const r = quantizeKeys([tr], fitted, sixteenth);
    // 0.23.0 / round 1: three keys on beat 4 and three on 4.188
    expect(tr.keys.filter((k) => k[0] === 4)).toHaveLength(2);
    expect(tr.keys.filter((k) => k[0] === 4.188)).toHaveLength(2);
    expect(tr.keys.find((k) => k[0] === 4)).toBe(k0);                // the unit's first key — the value arriving — stays first
    expect(tallest(tr.keys)).toBeLessThanOrEqual(2);
    for (let i = 1; i < tr.keys.length; i++) expect(tr.keys[i][0]).toBeGreaterThanOrEqual(tr.keys[i - 1][0]);
    expect(count - tr.keys.length).toBe(r.merged);                   // every key that went is counted
  });

  it('a unit of keys packed a hair apart keeps its first (arriving) and its last (leaving) key, the same arrays', () => {
    const tr = lane([[0, 0, 'linear'], [4.1, 0.1, 'linear'], [4.105, 0.5, 'linear'], [4.11, 0.7, 'linear'], [4.115, 0.9, 'linear'], [8, 1]]);
    const first = tr.keys[1], last = tr.keys[4];
    const r = quantizeKeys([tr], [tr.keys[2]], halfBeat);             // one key of the unit picked: the whole unit snaps
    expect(tr.keys).toEqual([[0, 0, 'linear'], [4, 0.1, 'linear'], [4, 0.9, 'linear'], [8, 1]]);
    expect(tr.keys[1]).toBe(first);
    expect(tr.keys[2]).toBe(last);
    expect(r).toEqual({ moved: 4, merged: 2 });
  });

  it('a cut of two stays a cut of two, and a unit merged away with another is still counted once', () => {
    const cut = lane([[0, 0], [3.2, 0.1], [3.2, 0.9], [8, 0.5]]);
    expect(quantizeKeys([cut], cut.keys, halfBeat)).toEqual({ moved: 2, merged: 0 });
    expect(cut.keys).toEqual([[0, 0], [3, 0.1], [3, 0.9], [8, 0.5]]);
    // a three-key unit landing on a key that was not selected: the unselected key stays, all three go
    const onto = lane([[0, 0], [4, 0.3], [4.3, 0.1], [4.305, 0.5], [4.31, 0.9], [8, 0.5]]);
    const r = quantizeKeys([onto], [onto.keys[2]], (b) => Math.round(b));
    expect(onto.keys).toEqual([[0, 0], [4, 0.3], [8, 0.5]]);
    expect(r).toEqual({ moved: 3, merged: 3 });
  });
});
