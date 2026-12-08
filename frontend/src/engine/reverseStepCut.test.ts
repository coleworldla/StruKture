/**
 * 0.23.1 H1 V4 — REVERSE of a STEPPED hold whose jump lands on a cut: the hold backwards is a cut at its new start
 * then the hold, and reverseKeys added that cut's key onto a beat that already held the mirrored cut — three keys on
 * one beat (the sampled values were right). A beat keeps its first key (the value arriving) and its last (the value
 * leaving): the jump's own key takes the held value, no key is added, every key keeps its identity.
 */
import { describe, expect, it } from 'vitest';
import { reverseKeys } from './kfEdit';
import { sampleKeys } from './parameterEvaluation';
import type { KfPoint, KfTrack } from './state';

const lane = (keys: KfPoint[], smooth = false): KfTrack => ({ id: 'a', name: 'A', addr: '', color: '#fff', smooth, keys });
const copy = (keys: readonly KfPoint[]) => keys.map((k) => [...k] as KfPoint);
/** at most two keys on any beat */
const maxStack = (keys: readonly KfPoint[]) => Math.max(...keys.map((k) => keys.filter((q) => q[0] === k[0]).length));
/** the lane at from + to − b afterwards against the lane at b before, off the keyed beats */
function mismatches(before: KfPoint[], after: KfPoint[], from: number, to: number, smooth: boolean): number[] {
  const bad: number[] = [];
  for (let i = 0; i < 400; i++) {
    const b = from + ((to - from) * (i + 0.37)) / 400;
    if (before.some((k) => Math.abs(k[0] - b) < 1e-6)) continue;
    if (Math.abs(sampleKeys(before, b, smooth) - sampleKeys(after, from + to - b, smooth)) > 1e-9) bad.push(b);
  }
  return bad;
}

describe('V4: REVERSE never writes a third key on one beat', () => {
  it('the review\'s case: a hold whose jump lands on a cut — beat 4 keeps the value arriving and the value leaving', () => {
    const tr = lane([[0, 0, 'stepped'], [4, 1, 'linear'], [4, 0.5, 'linear'], [8, 0.2]]);
    const before = copy(tr.keys);
    const refs = [...tr.keys];
    const n = reverseKeys([tr], tr.keys);
    expect(tr.keys.filter((k) => k[0] === 4)).toHaveLength(2);
    expect(tr.keys).toEqual([[0, 0.2, 'linear'], [4, 0.5, 'linear'], [4, 0, 'linear'], [8, 0]]);
    expect(n).toBe(4);
    for (const k of refs) expect(tr.keys).toContain(k);                // every key is still the same array
    expect(mismatches(before, tr.keys, 0, 8, false)).toEqual([]);
  });

  it('a span that starts on a cut\'s leaving key (its arriving key stays outside): still two keys on that beat, exact', () => {
    const before: KfPoint[] = [[0, 0.1], [4, 0.2], [4, 0.3, 'stepped'], [8, 0.9], [12, 0.5]];
    const tr = lane(copy(before));
    reverseKeys([tr], [tr.keys[2], tr.keys[3]]);
    expect(maxStack(tr.keys)).toBe(2);
    expect(tr.keys.map((k) => [k[0], k[1]])).toEqual([[0, 0.1], [4, 0.2], [4, 0.3], [8, 0.3], [12, 0.5]]);
    expect(mismatches(before, tr.keys, 4, 8, false)).toEqual([]);
  });

  it('a span from the leaving key of one cut to the leaving key of another: two keys on each end, the unheard middle gone, exact', () => {
    const before: KfPoint[] = [[0, 0.1], [8, 0.2], [8, 0.9, 'linear'], [10, 0.5, 'linear'], [12, 0.7, 'linear'], [12, 0.3, 'linear'], [16, 0.4]];
    const tr = lane(copy(before), true);
    reverseKeys([tr], [tr.keys[2], tr.keys[5]]);
    expect(maxStack(tr.keys)).toBe(2);
    expect(tr.keys.filter((k) => k[0] === 8).map((k) => k[1])).toEqual([0.2, 0.7]);
    expect(mismatches(before, tr.keys, 8, 12, true)).toEqual([]);
  });

  it('a lone jump still becomes a cut at its new start, then the hold', () => {
    const tr = lane([[0, 0.2, 'stepped'], [4, 0.9]], true);
    expect(reverseKeys([tr], tr.keys)).toBe(3);
    expect(tr.keys).toEqual([[0, 0.9, 'linear'], [0, 0.2, 'linear'], [4, 0.2]]);
  });

  it('two holds in a row, each jump on a cut, eased neighbours: exact, never more than two keys a beat', () => {
    for (const smooth of [true, false]) {
      const tr = lane([[0, 0.3, 'stepped'], [2, 0.7, 'easein'], [2, 0.1, 'stepped'], [5, 0.6], [5, 0.9, 'easeout'], [8, 0.4]], smooth);
      const before = copy(tr.keys);
      const refs = [...tr.keys];
      reverseKeys([tr], tr.keys);
      expect(maxStack(tr.keys)).toBeLessThanOrEqual(2);
      for (const k of refs) expect(tr.keys).toContain(k);
      expect(mismatches(before, tr.keys, 0, 8, smooth)).toEqual([]);
    }
  });

  it('random lanes of cuts and holds: exact, at most two keys on a beat, every key kept', () => {
    let seed = 11;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const modes = [undefined, 'linear', 'smooth', 'stepped', 'stepped', 'easein', 'easeout'];
    for (let trial = 0; trial < 200; trial++) {
      const keys: KfPoint[] = [];
      let b = 0;
      const n = 3 + Math.floor(rnd() * 10);
      for (let i = 0; i < n; i++) {
        // a cut (a second key on the beat) only after a lone key: the lanes the editor writes
        const onBeat = i > 0 && rnd() < 0.3 && !(keys.length > 1 && keys[keys.length - 2][0] === b);
        if (!onBeat && i > 0) b += 0.25 * (1 + Math.floor(rnd() * 12));
        const m = modes[Math.floor(rnd() * modes.length)];
        const v = Math.round(rnd() * 1000) / 1000;
        keys.push(m ? [b, v, m] : [b, v]);
      }
      const smooth = rnd() < 0.5;
      const tr = lane(keys, smooth);
      const from = tr.keys[0][0], to = tr.keys[tr.keys.length - 1][0];
      if (to - from < 0.01) continue;
      const before = copy(tr.keys);
      const refs = [...tr.keys];
      reverseKeys([tr], tr.keys);
      expect({ trial, stacked: maxStack(tr.keys) > 2 }).toEqual({ trial, stacked: false });
      for (const k of refs) expect(tr.keys).toContain(k);
      expect({ trial, bad: mismatches(before, tr.keys, from, to, smooth) }).toEqual({ trial, bad: [] });
    }
  });
});
