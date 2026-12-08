/**
 * 0.25.0 — GENERATOR REPLACE at a cut (engine/kfGen/blend.ts collapseEdgeUnits). Cole's cut is two keys 0.001 beat apart,
 * drawn either way round, and a section snapped to its bar starts on one of them — so the range edge splits the lane's
 * cut unit. REPLACE left the replaced value as the middle key of a three-key cut (the lens025 probe:
 * [54.399,.2][54.4,.8][54.4,.5]); the jump now lands on the new keys: [54.399,.2][54.4,.5]. ADD, MULT, MAX and MIN are
 * untouched, and a key a re-drawn ease puts near an edge is no cut. What goes is only what the blend wrote between the
 * jump's keys (review H1: the lane's own keys beyond the edge stay, so REPLACE twice is a no-op — engine/kfGen/
 * blendReapply.test.ts); a key-on-key cut ON the edge splits nothing, and a flat stretch into the edge is no jump.
 */
import { describe, expect, it } from 'vitest';
import { blendKeys, type GenBlend } from './blend';
import { sampleKeys } from '../parameterEvaluation';
import type { KfPoint } from '../state';

const FROM = 54.4, TO = 70.4;
/** The generated keys over [54.4, 70.4]: g0 = 0.5 on the range's start, gN = 0.6 on its end. */
const GEN: KfPoint[] = [[54.4, 0.5, 'linear'], [62, 0.9, 'linear'], [70.4, 0.6]];
/** The lens025 probe lane: cut into CHORUS 2 drawn 54.399 → 54.4 (arriving on the bar), cut out 70.4 → 70.401 (leaving on the bar). */
const probe = (): KfPoint[] => [[50, 0.2, 'linear'], [54.399, 0.2, 'linear'], [54.4, 0.8, 'linear'], [60, 0.8, 'linear'], [70.4, 0.8, 'linear'], [70.401, 0.3, 'linear'], [80, 0.3]];
/** The other two cut styles: 54.4 → 54.401 (the cut after the bar), 70.399 → 70.4 (before it). */
const other = (): KfPoint[] => [[50, 0.2, 'linear'], [54.4, 0.2, 'linear'], [54.401, 0.8, 'linear'], [60, 0.8, 'linear'], [70.399, 0.8, 'linear'], [70.4, 0.3, 'linear'], [80, 0.3]];
/** Every key within 0.02 beat of `b`, as [beat, value]. */
const near = (keys: readonly KfPoint[], b: number) => keys.filter((k) => Math.abs(k[0] - b) < 0.02).map((k) => [k[0], k[1]]);
/**
 * The lane plays bit for bit the same at every 1e-3 beat of [a, b]. (Checked from the unit's far key on — at a key's own
 * beat sampleKeys gives the value ARRIVING there, which inside a unit comes from the unit.)
 */
function samePlay(was: readonly KfPoint[], now: readonly KfPoint[], a: number, b: number, smooth = false): void {
  for (let m = Math.round(a * 1000); m <= Math.round(b * 1000); m++) {
    const x = m / 1000;
    expect(Object.is(sampleKeys(now as KfPoint[], x, smooth), sampleKeys(was as KfPoint[], x, smooth)), `beat ${x}`).toBe(true);
  }
}

describe('REPLACE swallows a cut unit an edge splits (0.25.0)', () => {
  it('the lens025 probe: edge units of 2 keys — [54.399,.2][54.4,g0] and [70.4,gN][70.401,.3] — the far keys by reference', () => {
    const lane = probe();
    const r = blendKeys({ keys: lane, smooth: false }, GEN, { from: FROM, to: TO });
    expect(near(r.keys, FROM)).toEqual([[54.399, 0.2], [54.4, 0.5]]);
    expect(near(r.keys, TO)).toEqual([[70.4, 0.6], [70.401, 0.3]]);
    // the unit's outer keys are the lane's own: outside the units it plays bit for bit
    expect(r.keys).toContain(lane[1]);
    expect(r.keys).toContain(lane[5]);
    expect(r.keys[0]).toBe(lane[0]);
    expect(r.keys[r.keys.length - 1]).toBe(lane[6]);
    samePlay(lane, r.keys, 0, 54.399);
    samePlay(lane, r.keys, 70.402, 90);
    // every generated key went in: nothing new is dropped, and `written` is what `keys` holds
    expect(r.inside).toBe(GEN.length);
    expect(r.written.map((k) => [k[0], k[1]])).toEqual(GEN.map((k) => [k[0], k[1]]));
    for (const k of r.written) expect(r.keys).toContain(k);
    // at most two keys on a beat, every key but the last says how it plays, sorted, on the grid
    for (let i = 2; i < r.keys.length; i++) expect(r.keys[i][0] === r.keys[i - 2][0], `three keys on ${r.keys[i][0]}`).toBe(false);
    expect(r.keys.slice(0, -1).every((k) => typeof k[2] === 'string')).toBe(true);
    expect(r.keys.every((k, i) => i === 0 || k[0] >= r.keys[i - 1][0])).toBe(true);
    expect(r.keys.every((k) => Math.round(k[0] * 1000) / 1000 === k[0])).toBe(true);
  });

  it('the other cut styles (54.4 → 54.401, 70.399 → 70.4) end on the edge and already leave two keys: a key-on-key cut each side', () => {
    const lane = other();
    const r = blendKeys({ keys: lane, smooth: false }, GEN, { from: FROM, to: TO });
    expect(near(r.keys, FROM)).toEqual([[54.4, 0.2], [54.4, 0.5]]);
    expect(near(r.keys, TO)).toEqual([[70.4, 0.6], [70.4, 0.3]]);
    samePlay(lane, r.keys, 0, 54.4);
    samePlay(lane, r.keys, 70.402, 90);
  });

  it('mixed: the arriving style at one edge and the leaving style at the other — each edge on its own', () => {
    const a: KfPoint[] = [[50, 0.2, 'linear'], [54.399, 0.2, 'linear'], [54.4, 0.8, 'linear'], [60, 0.8, 'linear'], [70.399, 0.8, 'linear'], [70.4, 0.3, 'linear'], [80, 0.3]];
    const ra = blendKeys({ keys: a, smooth: false }, GEN, { from: FROM, to: TO });
    expect(near(ra.keys, FROM)).toEqual([[54.399, 0.2], [54.4, 0.5]]);
    expect(near(ra.keys, TO)).toEqual([[70.4, 0.6], [70.4, 0.3]]);
    const b: KfPoint[] = [[50, 0.2, 'linear'], [54.4, 0.2, 'linear'], [54.401, 0.8, 'linear'], [60, 0.8, 'linear'], [70.4, 0.8, 'linear'], [70.401, 0.3, 'linear'], [80, 0.3]];
    const rb = blendKeys({ keys: b, smooth: false }, GEN, { from: FROM, to: TO });
    expect(near(rb.keys, FROM)).toEqual([[54.4, 0.2], [54.4, 0.5]]);
    expect(near(rb.keys, TO)).toEqual([[70.4, 0.6], [70.401, 0.3]]);
    samePlay(b, rb.keys, 70.402, 90);
  });

  it('a unit the edge falls inside (54.395 → 54.405), and a stack beyond the edge (70.401 twice): the jumps land on the new keys, the stack stays as the lane has it', () => {
    // (the lane is at 0.55 on 54.4, halfway up the unit: the head written there is neither the lane's key nor g0)
    const lane: KfPoint[] = [[50, 0.2, 'linear'], [54.395, 0.2, 'linear'], [54.405, 0.9, 'linear'], [60, 0.8, 'linear'], [70.4, 0.8, 'linear'], [70.401, 0.3, 'linear'], [70.401, 0.4, 'linear'], [80, 0.3]];
    const r = blendKeys({ keys: lane, smooth: false }, GEN, { from: FROM, to: TO });
    expect(near(r.keys, FROM)).toEqual([[54.395, 0.2], [54.4, 0.5]]);
    // only the tail on 70.4 goes (review H1): the lane's own keys beyond the edge are never dropped — its jump now runs
    // from gN into the stack's arriving key, and after 70.401 the lane plays as it did
    expect(near(r.keys, TO)).toEqual([[70.4, 0.6], [70.401, 0.3], [70.401, 0.4]]);
    expect(r.keys).toContain(lane[1]);
    expect(r.keys).toContain(lane[5]);
    expect(r.keys).toContain(lane[6]);
    samePlay(lane, r.keys, 0, 54.395);
    samePlay(lane, r.keys, 70.402, 90);
  });

  it('an ease the edge cuts is no cut: the head keeps the value the lane arrives with, and no re-drawn key sits between the lane\'s key and the edge', () => {
    // a short smooth segment across 54.4 (54.38 → 54.45): no unit of the lane touches the edge, the part before it is
    // re-drawn — collapsing it would move the outside. The slice is no longer than a cut unit, so it is ONE segment from
    // the lane's own 54.38 (re-spelled) to the edge: no key in between [review H2; this pinned re-drawn keys a few
    // thousandths of a beat before the edge until then — the keys the next APPLY with other settings read as a cut]
    const lane: KfPoint[] = [[50, 0.2, 'linear'], [54.38, 0.2, 'smooth'], [54.45, 0.9, 'linear'], [60, 0.8, 'linear'], [80, 0.3]];
    const r = blendKeys({ keys: lane, smooth: false }, GEN, { from: FROM, to: TO });
    const arriving = Math.round(sampleKeys(lane, FROM, false) * 1000) / 1000;
    expect(r.keys.some((k) => k[0] === FROM && k[1] === arriving)).toBe(true);
    expect(r.keys.some((k) => k[0] === FROM && k[1] === 0.5)).toBe(true);
    expect(r.keys.filter((k) => k[0] > 54.38 && k[0] < FROM)).toEqual([]);
    expect(r.keys.some((k) => k[0] === 54.38 && k[1] === 0.2)).toBe(true);
    samePlay(lane, r.keys, 0, 54.38);
  });

  it('what counts as a real cut at an edge (review H1): a flat stretch or a key-on-key cut on the edge keeps the lane arriving as it did; a STEPPED or eased jump lands on the new keys', () => {
    const at = (lane: KfPoint[], smooth = false) => blendKeys({ keys: lane, smooth }, GEN, { from: FROM, to: TO }).keys;
    // flat into the edge: no jump — the head stays, a key-on-key cut into the new level
    expect(near(at([[50, 0.2, 'linear'], [54.39, 0.8, 'linear'], [54.4, 0.8, 'linear'], [60, 0.8, 'linear'], [80, 0.3]]), FROM)).toEqual([[54.39, 0.8], [54.4, 0.8], [54.4, 0.5]]);
    // the lane already cuts ON the edge (arriving 0.8, leaving 0.3): it arrives as it did, the new keys take over from there
    expect(near(at([[50, 0.2, 'linear'], [54.399, 0.2, 'linear'], [54.4, 0.8, 'linear'], [54.4, 0.3, 'linear'], [60, 0.8, 'linear'], [80, 0.3]]), FROM)).toEqual([[54.399, 0.2], [54.4, 0.8], [54.4, 0.5]]);
    // a STEPPED cut: held to the edge, then the jump lands on the new level
    const st: KfPoint[] = [[50, 0.2, 'linear'], [54.399, 0.2, 'stepped'], [54.4, 0.8, 'linear'], [60, 0.8, 'linear'], [80, 0.3]];
    const rs = at(st);
    expect(near(rs, FROM)).toEqual([[54.399, 0.2], [54.4, 0.5]]);
    expect(rs).toContain(st[1]);
    // a short eased jump across the edge (54.39 → 54.405): its re-drawn ramp goes with the head, 54.39 stays by reference in its own mode
    const ez: KfPoint[] = [[50, 0.2, 'linear'], [54.39, 0.2, 'smooth'], [54.405, 0.9, 'linear'], [60, 0.8, 'linear'], [80, 0.3]];
    const re = at(ez);
    expect(near(re, FROM)).toEqual([[54.39, 0.2], [54.4, 0.5]]);
    expect(re).toContain(ez[1]);
    // the tail: the new last key runs into the lane's jump in the mode the lane left the edge with (a mode-less key on a smooth lane: smooth)
    const tl: KfPoint[] = [[50, 0.2, 'linear'], [60, 0.8, 'linear'], [70.4, 0.8], [70.401, 0.3, 'linear'], [80, 0.3]];
    const rt = blendKeys({ keys: tl, smooth: true }, GEN, { from: FROM, to: TO }).keys;
    expect(near(rt, TO)).toEqual([[70.4, 0.6], [70.401, 0.3]]);
    expect(rt.find((k) => k[0] === TO)![2]).toBe('smooth');
    samePlay(tl, rt, 70.402, 90, true);
  });

  it('ADD, MULT, MAX and MIN are unchanged: the probe keeps the lane value on the edge beside the blend', () => {
    for (const blend of ['add', 'multiply', 'max', 'min'] as GenBlend[]) {
      const lane = probe();
      const r = blendKeys({ keys: lane, smooth: false }, GEN, { from: FROM, to: TO }, blend);
      const head = near(r.keys, FROM);
      // the lane's own 54.399, the value it arrives at 54.4 with (0.8) — then the blend's first value, when it differs
      expect(head.slice(0, 2), blend).toEqual([[54.399, 0.2], [54.4, 0.8]]);
      const tail = near(r.keys, TO);
      expect(tail[tail.length - 1], blend).toEqual([70.401, 0.3]);
      expect(tail.some((k) => k[0] === 70.4 && k[1] === 0.8), blend).toBe(true);
    }
  });
});
