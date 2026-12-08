import { describe, expect, it } from 'vitest';
import {
  BEND_KEY_STEP, BEND_KEY_STEP_SHIFT, bendBy, bendsAtStart, bendStartsFor, canBend, CUT_UNIT_BEATS, modeTargetsFor, restoreBends, setSegmentModes,
} from './kfEdit';
import { bendTau } from './parameterEvaluation';
import type { KfPoint, KfTrack } from './state';

const lane = (id: string, keys: KfPoint[], smooth = true): KfTrack => ({ id, name: id, addr: '', color: '#fff', smooth, keys });

describe('modeTargetsFor — the segments 1–5, Ctrl+↑ / Ctrl+↓ and PASTE EASE act on (0.24.0)', () => {
  it('one key on a plain lane means the segment after it; the lane\'s last key the segment into it', () => {
    const tr = lane('a', [[0, 0], [4, 1], [8, 0.2]]);
    const [k0, k1, k2] = tr.keys;
    expect(modeTargetsFor([tr], [k0])).toEqual({ segs: [k0], cuts: 0 });
    expect(modeTargetsFor([tr], [k1]).segs[0]).toBe(k1);
    expect(modeTargetsFor([tr], [k2]).segs).toEqual([k1]);
    expect(modeTargetsFor([tr], [k2]).segs[0]).toBe(k1);
    expect(modeTargetsFor([tr], [])).toEqual({ segs: [], cuts: 0 });
    // a lone key on its lane has no segment at all — nor is it a cut
    const lone = lane('l', [[3, 0.5]]);
    expect(modeTargetsFor([lone], lone.keys)).toEqual({ segs: [], cuts: 0 });
  });

  it('the ARRIVING key of a 0.001 cut means the segment LEAVING the cut, never the 0.001 jump', () => {
    const tr = lane('a', [[0, 0], [4, 0.2], [4.001, 0.9], [8, 0.1]]);
    const [, arrive, leave] = tr.keys;
    const got = modeTargetsFor([tr], [arrive]);
    expect(got.segs).toEqual([leave]);
    expect(got.segs[0]).toBe(leave);
    expect(got.cuts).toBe(0);
    // segmentStartsFor's own answer (0.23.1) was the jump itself: an ease there changes nothing anyone sees
    expect(got.segs).not.toContain(arrive);
  });

  it('the LEAVING key of the cut means the same segment', () => {
    const tr = lane('a', [[0, 0], [4, 0.2], [4.001, 0.9], [8, 0.1]]);
    const leave = tr.keys[2];
    expect(modeTargetsFor([tr], [leave])).toEqual({ segs: [leave], cuts: 0 });
  });

  it('a key-on-key cut (both keys on one beat) resolves the same way', () => {
    const tr = lane('a', [[0, 0], [4, 0.2], [4, 0.9], [8, 0.1]]);
    for (const k of [tr.keys[1], tr.keys[2]]) expect(modeTargetsFor([tr], [k]).segs).toEqual([tr.keys[2]]);
  });

  it('a cut at the lane\'s end means the segment arriving at the cut', () => {
    const tr = lane('a', [[0, 0], [4, 0.6], [8, 0.2], [8.001, 1]]);
    const [, k1, k2, k3] = tr.keys;
    for (const k of [k2, k3]) {
      const got = modeTargetsFor([tr], [k]);
      expect(got.segs).toEqual([k1]);
      expect(got.segs[0]).toBe(k1);
      expect(got.cuts).toBe(0);
    }
  });

  it('a cut at the lane\'s start means the segment leaving it', () => {
    const tr = lane('a', [[0, 0], [0.001, 1], [4, 0.2]]);
    expect(modeTargetsFor([tr], [tr.keys[0]]).segs).toEqual([tr.keys[1]]);
  });

  it('a marquee over four keys holding a cut: the two segments around the cut, the cut counted and left alone', () => {
    const tr = lane('a', [[0, 0], [4, 0.2], [4.001, 0.9], [8, 0.1]]);
    const [k0, k1, k2] = tr.keys;
    const got = modeTargetsFor([tr], tr.keys);
    expect(got.segs).toEqual([k0, k2]);
    expect(got.segs[0]).toBe(k0);
    expect(got.segs[1]).toBe(k2);
    expect(got.segs).not.toContain(k1);
    expect(got.cuts).toBe(1);
  });

  it('a selection that is one cut and nothing else is the selection\'s only segment — a cut, left alone', () => {
    const tr = lane('a', [[0, 0], [4, 0.2], [4.001, 0.9], [8, 0.1]]);
    expect(modeTargetsFor([tr], [tr.keys[1], tr.keys[2]])).toEqual({ segs: [], cuts: 1 });
    // a lane that is only a cut: its one key selected is a cut too
    const only = lane('b', [[2, 0], [2.001, 1]]);
    expect(modeTargetsFor([only], [only.keys[0]])).toEqual({ segs: [], cuts: 1 });
  });

  it('keys picked here and there each mean their own segment; deduped, in lane order, lane after lane', () => {
    const a = lane('a', [[0, 0], [4, 0.2], [4.001, 0.9], [8, 0.1], [12, 0.5], [16, 0.7]]);
    const b = lane('b', [[0, 1], [2, 0]]);
    // (no two of them neighbours: the cut's arriving key means the segment leaving the cut, b's last key the one into it)
    const got = modeTargetsFor([a, b], [b.keys[1], a.keys[4], a.keys[1]]);
    expect(got.segs).toEqual([a.keys[2], a.keys[4], b.keys[0]]);
    expect(got.cuts).toBe(0);
  });

  it('a run of keys packed closer than a cut over a longer stretch (a dense lane) is not one cut: nothing far away is taken', () => {
    // a 1/64-beat strobe from beat 4 to 8, then a long segment to beat 16
    const keys: KfPoint[] = [[0, 0]];
    for (let i = 0; i <= 256; i++) keys.push([4 + i / 64, i % 2]);
    keys.push([16, 0.5]);
    const tr = lane('a', keys.map((k) => [Math.round(k[0] * 1000) / 1000, k[1]] as KfPoint));
    const mid = tr.keys[100];
    const got = modeTargetsFor([tr], [mid]);
    expect(got.segs).toEqual([]);
    expect(got.cuts).toBe(1);
    // the strobe's last key: the long segment leaving it is a real segment
    const last = tr.keys[tr.keys.length - 2];
    expect(modeTargetsFor([tr], [last]).segs).toEqual([last]);
  });

  it('stays linear on a 200k-key selection', () => {
    const keys: KfPoint[] = [];
    for (let i = 0; i < 200_000; i++) keys.push([i * 0.05, (i % 7) / 7]);
    const tr = lane('big', keys);
    const t0 = performance.now();
    const got = modeTargetsFor([tr], tr.keys);
    expect(got.segs).toHaveLength(199_999);
    expect(performance.now() - t0).toBeLessThan(2000);
  });

  it('canBend takes the 0.001 jump (0.23.1) — bendStartsFor(modeTargetsFor(…)) never holds it', () => {
    const tr = lane('a', [[0, 0], [4, 0.2], [4.001, 0.9], [8, 0.1]]);
    expect(canBend(tr, 1)).toBe(true);
    expect(4.001 - 4).toBeLessThan(CUT_UNIT_BEATS);
    for (const sel of [[tr.keys[1]], [tr.keys[2]], tr.keys, [tr.keys[0], tr.keys[1]]]) {
      const starts = bendStartsFor([tr], modeTargetsFor([tr], sel).segs);
      expect(starts.map((s) => s.key)).not.toContain(tr.keys[1]);
      expect(starts.length).toBeGreaterThan(0);
    }
  });
});

describe('bend keys — Ctrl+↑ / Ctrl+↓ (0.24.0)', () => {
  it('the steps', () => {
    expect(BEND_KEY_STEP).toBe(0.1);
    expect(BEND_KEY_STEP_SHIFT).toBe(0.25);
  });

  it('↑ bulges the curve UP on screen: a rising segment gets +τ (toward ease-out), a falling one −τ (toward ease-in)', () => {
    const tr = lane('a', [[0, 0, 'linear'], [4, 1, 'linear'], [8, 0, 'linear']], false);
    const starts = bendStartsFor([tr], [tr.keys[0], tr.keys[1]]);
    expect(starts.map((s) => s.dir)).toEqual([1, -1]);
    expect(bendBy(starts, BEND_KEY_STEP)).toBe(2);
    expect(tr.keys[0][2]).toBe('bend:0.100');
    expect(tr.keys[1][2]).toBe('bend:-0.100');
    // a bend already there moves from where it is
    tr.keys[0][2] = 'bend:0.300';
    const again = bendStartsFor([tr], [tr.keys[0]]);
    expect(again[0].tau0).toBeCloseTo(0.3, 12);
    bendBy(again, -BEND_KEY_STEP_SHIFT);
    expect(tr.keys[0][2]).toBe('bend:0.050');
  });

  it('a SMOOTH segment (an S, not a bend) starts from a straight line', () => {
    const tr = lane('a', [[0, 0], [4, 1, 'smooth'], [8, 0]]);
    const starts = bendStartsFor([tr], [tr.keys[0], tr.keys[1]]);
    expect(starts.map((s) => s.tau0)).toEqual([0, 0]);
    expect(starts.map((s) => s.mode0)).toEqual([undefined, 'smooth']);
    bendBy(starts, 0.2);
    expect(tr.keys[0][2]).toBe('bend:0.200');
    expect(tr.keys[1][2]).toBe('bend:-0.200');
  });

  it('clamps at ±1 — ease-out and ease-in, bit for bit', () => {
    const tr = lane('a', [[0, 0, 'bend:0.950'], [4, 1, 'bend:-0.950'], [8, 0]]);
    const starts = bendStartsFor([tr], [tr.keys[0], tr.keys[1]]);
    bendBy(starts, 0.25);
    expect(tr.keys[0][2]).toBe('easeout');
    expect(tr.keys[1][2]).toBe('easein');
    bendBy(starts, 5);
    expect(tr.keys[0][2]).toBe('easeout');
    expect(bendTau(tr.keys[0][2])).toBeNaN();
    // an ease-out pressed further up is where it was: nothing changed, the key as it was
    const eo = lane('b', [[0, 0, 'easeout'], [4, 1]]);
    const s2 = bendStartsFor([eo], [eo.keys[0]]);
    expect(bendBy(s2, BEND_KEY_STEP)).toBe(0);
    expect(bendsAtStart(s2)).toBe(true);
    expect(eo.keys[0][2]).toBe('easeout');
  });

  it('back where it began — bendBy(…, 0), or ↑ ×3 then ↓ ×3 — the burst is at its start and the key as it was; restoreBends puts back a mode the key never had', () => {
    const tr = lane('a', [[0, 0], [4, 1], [8, 0.5]]);
    const starts = bendStartsFor([tr], [tr.keys[0]]);
    expect(starts[0].mode0).toBeUndefined();
    expect(bendBy(starts, 0.1)).toBe(1);
    expect(bendsAtStart(starts)).toBe(false);
    expect(bendBy(starts, 0)).toBe(0);
    expect(bendsAtStart(starts)).toBe(true);
    expect(tr.keys[0]).toHaveLength(2);
    // presses add up in floating point: 0.1 + 0.1 + 0.1 − 0.1 − 0.1 − 0.1 is not exactly 0
    let total = 0;
    for (const d of [0.1, 0.1, 0.1, -0.1, -0.1, -0.1]) { total += d; bendBy(starts, total); }
    expect(total).not.toBe(0);
    expect(bendsAtStart(starts)).toBe(true);
    expect(tr.keys[0]).toHaveLength(2);
    bendBy(starts, 0.1);
    restoreBends(starts);
    expect(tr.keys[0]).toEqual([0, 0]);
    expect(tr.keys[0][2]).toBeUndefined();
    expect(bendsAtStart(starts)).toBe(true);
  });

  it('a hand-made bend comes back with every digit; a linear lane\'s unspelled key stays unspelled at τ 0', () => {
    const tr = lane('a', [[0, 0, 'bend:0.3456'], [4, 1], [8, 0]], false);
    const starts = bendStartsFor([tr], [tr.keys[0], tr.keys[1]]);
    bendBy(starts, 0.1);
    expect(tr.keys[0][2]).toBe('bend:0.446');
    expect(bendBy(starts, 0)).toBe(0);
    expect(tr.keys[0][2]).toBe('bend:0.3456');
    expect(tr.keys[1]).toHaveLength(2);
    restoreBends(starts);
    expect(tr.keys[0][2]).toBe('bend:0.3456');
  });

  it('holds (STEPPED) and flat segments are not bent; a selection of neither gives no starts', () => {
    const tr = lane('a', [[0, 0, 'stepped'], [4, 1], [8, 1], [12, 0]]);
    expect(bendStartsFor([tr], [tr.keys[0], tr.keys[1]])).toEqual([]);
    const starts = bendStartsFor([tr], [tr.keys[2]]);
    expect(starts.map((s) => s.key)).toEqual([tr.keys[2]]);
    expect(starts[0].tr).toBe(tr);
    // (and 1–5 reach them all the same: modeTargetsFor keeps holds and flat segments)
    expect(modeTargetsFor([tr], tr.keys).segs).toHaveLength(3);
    expect(setSegmentModes(modeTargetsFor([tr], [tr.keys[0]]).segs, 'linear')).toBe(1);
  });
});
