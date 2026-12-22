import { describe, expect, it } from 'vitest';
import { planCurveDrop, planSegmentShape, type DropPlan, type DropPoint, type PlanOptions } from './curveDrop';
import { curveClass, curveProgress, type CurvePayload } from './curveTypes';
import { sampleKeys } from './parameterEvaluation';
import { buildLaneModel, verifyLaneModel } from './lightactBake';
import type { KfPoint, KfTrack } from './state';

/*
 * A 64-beat song at 120 BPM (32 s). Snap is the ½-beat grid; a stamp is 4 beats.
 */
const TB = 64;
const timing = { beatDur: 0.5 };
const opts = (o: Partial<PlanOptions> = {}): PlanOptions => ({ totalBeats: TB, snap: (b) => Math.round(b * 2) / 2, ...o });
const lane = (keys: KfPoint[], smooth = true, id = 'a'): KfTrack => ({ id, name: 'Dimmer', addr: '', color: '#fff', smooth, keys });
const at = (beat: number, value: number, o: Partial<DropPoint> = {}): DropPoint => ({ trId: 'a', beat, value, valueTol: 0.05, shift: false, ...o });
const easing = (name: string): CurvePayload => ({ kind: 'easing', name });
const recipe = (name: string): CurvePayload => ({ kind: 'recipe', name });
const keysOf = (p: DropPlan, id = 'a') => p.edits.find((e) => e.trId === id)!.keys;

const EPS = 1e-6;
const onGrid = (x: number) => Math.round(x * 1000) / 1000 === x;

/**
 * Everything the LightAct export and the editor demand of a lane — and the export's own model accepts it and agrees with playback.
 * `orig`: the lane before the drop — a key it already had (the same beat and value) may stay off the 1e-3 grid; every key the drop
 * wrote is on it, but for one that jumps ON a key the lane had (a cut there shares that key's beat).
 */
function expectLegal(keys: KfPoint[], smooth = true, orig?: readonly KfPoint[]) {
  const had = (k: KfPoint) => !!orig?.some((o) => o[0] === k[0] && o[1] === k[1]);
  const hadBeat = (b: number) => !!orig?.some((o) => o[0] === b);
  keys.forEach((k, i) => {
    expect(Number.isFinite(k[0]) && Number.isFinite(k[1])).toBe(true);
    expect(k[0]).toBeGreaterThanOrEqual(0);
    expect(k[0]).toBeLessThanOrEqual(TB);
    expect(k[1]).toBeGreaterThanOrEqual(0);
    expect(k[1]).toBeLessThanOrEqual(1);
    if (!had(k)) expect((onGrid(k[0]) || hadBeat(k[0])) && onGrid(k[1]), `written key ${JSON.stringify(k)} on the grid`).toBe(true);
    if (i > 0) expect(k[0]).toBeGreaterThanOrEqual(keys[i - 1][0]);
    if (i + 1 < keys.length) expect(typeof k[2]).toBe('string');
    // never three keys on one beat: a cut is the value arrived at and the value that leaves
    if (i > 1) expect(keys[i - 2][0] === k[0] && keys[i - 1][0] === k[0]).toBe(false);
  });
  const tr = { id: 'a', name: 'Dimmer', smooth, keys };
  const model = buildLaneModel(tr, timing, [], TB * timing.beatDur);
  expect(verifyLaneModel(model, tr, timing, []).maxDifference).toBeLessThan(1e-6);
}

/**
 * Every key of `orig` outside the plan's span is in `out` exactly as it was: the same beat and value to the
 * last digit, in order, none merged. Its mode too, but for two changes that play the same: a key that had
 * none gets the lane default, and the key whose segment a stamp cuts into (an eased one, re-drawn as linear
 * keys up to the cut) plays those keys straight. Any other key outside the span is one of those re-drawn
 * keys — between that key and the span — and on the grid.
 */
function expectKeptOutside(orig: readonly KfPoint[], out: readonly KfPoint[], span: { from: number; to: number }, smooth = true) {
  const dflt = smooth ? 'smooth' : 'linear';
  const outside = (b: number) => b < span.from - EPS || b > span.to + EPS;
  let head = -1;
  for (let i = 0; i + 1 < orig.length; i++) if (orig[i][0] < span.from - EPS && orig[i + 1][0] > span.from + EPS) head = i;
  const tail = orig.findIndex((k) => k[0] > span.to + EPS);
  const kept = new Set<KfPoint>();
  let j = 0;
  orig.forEach((o, i) => {
    if (!outside(o[0])) return;
    while (j < out.length && !(out[j][0] === o[0] && out[j][1] === o[1])) j++;
    expect(j, `key ${JSON.stringify(o)} kept as it was`).toBeLessThan(out.length);
    const m = out[j][2];
    if (m !== o[2]) expect((o[2] === undefined && m === dflt) || (i === head && m === 'linear'), `mode of ${JSON.stringify(o)} → ${m}`).toBe(true);
    kept.add(out[j]); j++;
  });
  const lo = head >= 0 ? orig[head][0] : -Infinity;
  const hi = tail >= 0 ? orig[tail][0] : Infinity;
  for (const k of out) {
    if (!outside(k[0]) || kept.has(k)) continue;
    expect((k[0] > lo && k[0] < span.from) || (k[0] > span.to && k[0] < hi), `new key ${JSON.stringify(k)} outside the span`).toBe(true);
    expect(onGrid(k[0]) && onGrid(k[1])).toBe(true);
  }
}

/** The largest difference between two lanes over the beats `beats`. */
function worstApart(a: KfPoint[], b: KfPoint[], beats: number[], smoothA = true, smoothB = true): number {
  return Math.max(0, ...beats.map((x) => Math.abs(sampleKeys(a, x, smoothA) - sampleKeys(b, x, smoothB))));
}
const range = (from: number, to: number, step: number) => { const out: number[] = []; for (let b = from; b <= to + 1e-9; b += step) out.push(b); return out; };

describe('a transition dropped ON a segment', () => {
  const keys = (): KfPoint[] => [[0, 0.2, 'smooth'], [8, 0.8, 'smooth'], [16, 0.3, 'linear'], [24, 0.6]];

  it('sets the segment\'s own mode when the shape is one exactly — nothing else changes', () => {
    for (const [p, mode] of [[easing('easeOutCubic'), 'easeout'], [easing('easeInCubic'), 'easein'], [easing('linear'), 'linear'], [recipe('Section Rise'), 'smooth'], [recipe('ramp'), 'linear']] as const) {
      const tr = lane(keys());
      const plan = planCurveDrop([tr], p, at(4, sampleKeys(tr.keys, 4)), opts())!;
      expect(plan.target).toBe('segment');
      const out = keysOf(plan);
      expect(out.map((k) => [k[0], k[1]])).toEqual(tr.keys.map((k) => [k[0], k[1]]));
      expect(out.map((k) => k[2])).toEqual([mode, 'smooth', 'linear', undefined]);
      expect(plan.stamped).toEqual([out[0], out[1]]);
      expect(plan.span).toEqual({ from: 0, to: 8 });
      expectLegal(out);
    }
    const tr = lane(keys());
    expect(planCurveDrop([tr], easing('easeOutCubic'), at(4, sampleKeys(tr.keys, 4)), opts())!.label).toBe('SHAPE SEGMENT · beats 0–8 · Out Cubic · exact');
  });

  it('never touches the lane it was given — every key in a plan is a copy', () => {
    const tr = lane(keys());
    const before = JSON.stringify(tr.keys);
    const plan = planCurveDrop([tr], easing('easeInExpo'), at(4, sampleKeys(tr.keys, 4)), opts())!;
    expect(JSON.stringify(tr.keys)).toBe(before);
    for (const k of keysOf(plan)) expect(tr.keys.includes(k)).toBe(false);
  });

  it('bakes any other transition into linear keys that follow its progress within 0.003, both ways, the rest of the lane untouched', () => {
    const shapes: CurvePayload[] = [
      easing('easeInExpo'), easing('easeOutExpo'), easing('easeInOutSine'), easing('easeInQuad'), easing('easeOutBounce'), easing('easeInOutBounce'),
      easing('easeOutElastic'), easing('easeOutBack'), easing('easeInBack'), easing('easeInOutCirc'),
      { kind: 'bezier', name: 'BEZIER', bez: [0.7, 0, 0.2, 1] },
      { kind: 'points', name: 'CUSTOM', pts: [[0, 0, 'easein'], [0.4, 0.7, 'linear'], [1, 1]] },
      recipe('Out Bounce'), recipe('slow'), recipe('Ramp Down'),
    ];
    for (const p of shapes) {
      for (const [v0, v1] of [[0, 1], [0.9, 0.1]]) {
        const tr = lane([[0, 0.5, 'smooth'], [8, v0, 'smooth'], [24, v1, 'stepped'], [40, 0.4]]);
        const plan = planCurveDrop([tr], p, at(12, sampleKeys(tr.keys, 12)), opts())!;
        expect(plan.target).toBe('segment');
        const out = keysOf(plan);
        expectLegal(out);
        const prog = curveProgress(p)!;
        let worst = 0;
        for (const b of range(8, 24, 0.01)) worst = Math.max(worst, Math.abs(sampleKeys(out, b) - (v0 + (v1 - v0) * prog((b - 8) / 16))));
        expect(worst, `${p.kind} ${'name' in p ? p.name : ''} ${v0}→${v1}`).toBeLessThan(0.003);
        expect(worstApart(out, tr.keys, [...range(0, 8, 0.05), ...range(24, 48, 0.05)])).toBeLessThan(1e-9);
        expect(out[1][2]).toBe('linear');                                       // the segment's first key plays the baked keys straight
        expect(out.filter((k) => k[0] > 8 && k[0] < 24).every((k) => k[2] === 'linear')).toBe(true);
        expect(out.length).toBeLessThan(80);                                     // compressed: what the curve needs, not every sample
      }
    }
  });

  it('keeps overshooting easings inside 0…1 — a Back or an Elastic lands on the lane clamped, not past it', () => {
    for (const name of ['easeOutBack', 'easeInBack', 'easeInOutBack', 'easeOutElastic', 'easeInElastic', 'easeInOutElastic']) {
      const tr = lane([[0, 0, 'linear'], [16, 1]]);
      const out = keysOf(planCurveDrop([tr], easing(name), at(8, 0.5, { valueTol: 1 }), opts())!);
      expectLegal(out);
      expect(Math.min(...out.map((k) => k[1]))).toBeGreaterThanOrEqual(0);
      expect(Math.max(...out.map((k) => k[1]))).toBeLessThanOrEqual(1);
    }
  });

  it('keeps a hard jump in a shape as a cut, not a steep ramp', () => {
    // a points shape that holds, then jumps: 0.1 up to the middle, 0.9 after it
    const p: CurvePayload = { kind: 'points', name: 'jump', pts: [[0, 0, 'linear'], [0.5, 0.1, 'stepped'], [0.51, 0.9, 'linear'], [1, 1]] };
    const tr = lane([[0, 0, 'linear'], [16, 1]]);
    const out = keysOf(planCurveDrop([tr], p, at(4, sampleKeys(tr.keys, 4), { valueTol: 0.1 }), opts())!);
    expectLegal(out);
    const cut = out.findIndex((k, i) => i + 1 < out.length && out[i + 1][0] === k[0]);
    expect(cut).toBeGreaterThan(0);
    expect(out[cut + 1][1] - out[cut][1]).toBeGreaterThan(0.5);
  });

  it('skips a cut and a lane\'s last key — they have no segment to shape', () => {
    const tr = lane([[0, 0, 'linear'], [8, 0.2, 'linear'], [8, 0.9, 'linear'], [16, 0.4]]);
    expect(planSegmentShape([tr], easing('easeInCubic'), [tr.keys[1], tr.keys[3]])).toBeNull();
    const plan = planSegmentShape([tr], easing('easeInCubic'), [tr.keys[0], tr.keys[1], tr.keys[2]])!;
    expect(keysOf(plan).map((k) => k[2])).toEqual(['easein', 'linear', 'easein', undefined]);
    expect(plan.target).toBe('segment');
    expect(plan.label).toBe('SHAPE 2 SEGMENTS · beats 0–16 · In Cubic · exact');
  });

  it('shapes segments of several lanes in one plan', () => {
    const a = lane([[0, 0, 'linear'], [8, 1]], true, 'a');
    const b = lane([[4, 1, 'smooth'], [12, 0]], true, 'b');
    const plan = planSegmentShape([a, b], easing('easeOutCubic'), [a.keys[0], b.keys[0]])!;
    expect(plan.edits.map((e) => e.trId)).toEqual(['a', 'b']);
    expect(keysOf(plan, 'a')[0][2]).toBe('easeout');
    expect(keysOf(plan, 'b')[0][2]).toBe('easeout');
    expect(plan.stamped).toHaveLength(4);
    expect(plan.span).toEqual({ from: 0, to: 12 });
  });
});

describe('a 200,000-key lane [0.64.0]', () => {
  const N = 200_000;
  const big = () => lane(Array.from({ length: N }, (_, i) => [i, (i % 10) / 10, 'linear'] as KfPoint));

  it('takes a stamp near its start: the keys after it are never spread', () => {
    const plan = planCurveDrop([big()], recipe('Punch'), at(2.5, 0.99, { valueTol: 0 }), opts({ totalBeats: N }))!;
    expect(keysOf(plan).at(-1)).toEqual([N - 1, 0.9, 'linear']);
  });

  it('takes a shape on every segment', () => {
    const tr = big();
    const plan = planSegmentShape([tr], easing('easeInCubic'), tr.keys)!;
    expect(plan.stamped).toHaveLength(N);
  });
});

describe('an envelope dropped ON a segment', () => {
  it('rides the segment\'s line and comes back to it, the drop height as its peak', () => {
    const tr = lane([[0, 0.2, 'linear'], [8, 0.2, 'linear'], [16, 0.6, 'smooth'], [24, 0.3]]);
    const plan = planCurveDrop([tr], recipe('Punch'), at(12, sampleKeys(tr.keys, 12) + 0.04, { valueTol: 0.05 }), opts())!;
    expect(plan.target).toBe('segment');
    expect(plan.span).toEqual({ from: 8, to: 16 });
    expect(plan.label).toMatch(/^SHAPE SEGMENT · beats 8–16 · Punch · peak 0\.44/);
    const out = keysOf(plan);
    expectLegal(out);
    // the peak where Punch peaks (a tenth of the way in), the segment's own ends kept
    expect(sampleKeys(out, 8.8)).toBeCloseTo(0.44, 2);
    expect(sampleKeys(out, 8)).toBe(0.2);
    expect(sampleKeys(out, 16.0001)).toBeCloseTo(0.6, 3);
    expect(worstApart(out, tr.keys, [...range(0, 8, 0.05), ...range(16, 30, 0.05)])).toBeLessThanOrEqual(1e-9);
  });
});

describe('a SELECTION drop', () => {
  const keys = (): KfPoint[] => [[0, 0.1, 'smooth'], [8, 0.9, 'smooth'], [16, 0.2, 'smooth'], [24, 0.7, 'smooth'], [32, 0.5]];

  it('is not what a drop outside the selected span does — that is an ordinary stamp', () => {
    const tr = lane(keys());
    const sel = [tr.keys[0], tr.keys[1], tr.keys[2]];
    expect(planCurveDrop([tr], easing('easeInCubic'), at(20, 0.95, { valueTol: 0 }), opts({ selection: sel }))!.target).toBe('stamp');
    // a selection of one lane says nothing about another
    const other = lane(keys(), true, 'b');
    expect(planCurveDrop([tr, other], easing('easeInCubic'), at(5, 0.99, { trId: 'b', valueTol: 0 }), opts({ selection: sel }))!.target).toBe('stamp');
  });

  it('is what a drop inside the selected span does, on or off the curve', () => {
    const tr = lane(keys());
    const sel = [tr.keys[0], tr.keys[1], tr.keys[2]];
    const plan = planCurveDrop([tr], easing('easeInCubic'), at(5, 0.99, { valueTol: 0 }), opts({ selection: sel }))!;
    expect(plan.target).toBe('selection');
    expect(keysOf(plan).map((k) => k[2])).toEqual(['easein', 'easein', 'smooth', 'smooth', undefined]);
    expect(plan.label).toBe('SHAPE 2 SEGMENTS · beats 0–16 · In Cubic · exact');
    expect(plan.stamped.map((k) => k[0])).toEqual([0, 8, 16]);
    const baked = planCurveDrop([tr], easing('easeOutBounce'), at(5, 0.99, { valueTol: 0 }), opts({ selection: sel }))!;
    expect(baked.target).toBe('selection');
    expectLegal(keysOf(baked));
    expect(worstApart(keysOf(baked), tr.keys, range(16, 40, 0.05))).toBeLessThan(1e-9);
  });

  it('refuses an envelope (it has no start and end to follow across segments), and Shift stamps instead', () => {
    const tr = lane(keys());
    const sel = [tr.keys[0], tr.keys[1], tr.keys[2]];
    expect(planCurveDrop([tr], recipe('Punch'), at(5, 0.99), opts({ selection: sel }))).toBeNull();
    const stamp = planCurveDrop([tr], recipe('Punch'), at(5, 0.99, { shift: true }), opts({ selection: sel }))!;
    expect(stamp.target).toBe('stamp');
  });
});

describe('a STAMP', () => {
  it('lands over four beats from the snapped drop point, the lane outside it unchanged (an envelope)', () => {
    for (const smooth of [true, false]) {
      for (const p of [recipe('Punch'), recipe('Breath'), recipe('Strobe'), recipe('hold')]) {
        const tr = lane([[0, 0.1], [10, 0.9, 'easeout'], [20, 0.3, 'bend:0.4'], [30, 0.6, 'stepped'], [40, 0.2]], smooth);
        for (const beat of [5.2, 13.9, 21.7, 28.1, 35.4, 50]) {
          const plan = planCurveDrop([tr], p, at(beat, 0.97, { valueTol: 0 }), opts())!;
          expect(plan.target).toBe('stamp');
          const from = Math.round(beat * 2) / 2;
          expect(plan.span).toEqual({ from, to: from + 4 });
          const out = keysOf(plan);
          expectLegal(out, smooth);
          const outside = [...range(0, from - 0.001, 0.01), ...range(from + 4.001, 60, 0.01)];
          // re-drawn stretches of an eased segment follow it within the bake's tolerance; the rest is exact
          expect(worstApart(out, tr.keys, outside, smooth, smooth), `${JSON.stringify(p)} @ ${beat}`).toBeLessThan(0.003);
          expect(plan.stamped.every((k) => k[0] >= from && k[0] <= from + 4)).toBe(true);
        }
      }
    }
  });

  it('is exact outside the span when the segments it cuts into are straight or holds', () => {
    const tr = lane([[0, 0.1, 'linear'], [10, 0.9, 'linear'], [20, 0.3, 'stepped'], [30, 0.6, 'linear'], [40, 0.2]], false);
    for (const beat of [6, 17, 26, 38]) {
      const out = keysOf(planCurveDrop([tr], recipe('Punch'), at(beat, 1, { valueTol: 0 }), opts())!);
      expect(worstApart(out, tr.keys, [...range(0, beat - 0.001, 0.01), ...range(beat + 4.001, 60, 0.01)], false, false)).toBeLessThanOrEqual(0.0005 + 1e-9);
    }
  });

  it('keeps a Strobe\'s hard edges as cuts', () => {
    const tr = lane([]);
    const plan = planCurveDrop([tr], recipe('Strobe'), at(8.1, 1), opts())!;
    expect(plan.label).toBe('STAMP 4 BEATS @ 8 · Strobe · peak 1.00');
    const out = keysOf(plan);
    expectLegal(out);
    for (let k = 0; k < 8; k++) {
      const b = 8 + k / 2;
      const on = out.filter((x) => x[0] === b);
      expect(on, `beat ${b}`).toHaveLength(2);                                // every edge: the value arrived at, the value that leaves
      expect(Math.abs(on[0][1] - on[1][1])).toBeGreaterThan(0.5);
    }
    // and at its end it drops from its last flash back to what the lane plays after it
    expect(out.filter((x) => x[0] === 12).map((x) => x[1])).toEqual([0.09, 0]);
    expect(sampleKeys(out, 7.99)).toBe(0);                                     // an empty lane plays 0 — before and after the stamp too
    expect(sampleKeys(out, 12.01)).toBe(0);
    expect(sampleKeys(out, 8.25)).toBeCloseTo(1 - (0.25 / 4) * 0.25, 2);
    expect(sampleKeys(out, 8.75)).toBeCloseTo(0.12 * (1 - (0.75 / 4) * 0.25), 2);
  });

  it('runs a transition from the lane\'s value to the drop height and ends there — the lane carries on from it to its next key', () => {
    const tr = lane([[0, 0.3, 'linear'], [32, 0.3]]);
    const plan = planCurveDrop([tr], easing('easeOutCubic'), at(20, 0.9, { valueTol: 0 }), opts())!;
    const out = keysOf(plan);
    // [0.25.1: it jumped back to 0.3 at 24 — a rise dropped 'to 0.90' must stay there, not snap back]
    expect(out).toEqual([[0, 0.3, 'linear'], [20, 0.3, 'easeout'], [24, 0.9, 'linear'], [32, 0.3]]);
    expect(plan.label).toBe('STAMP 4 BEATS @ 20 · Out Cubic · to 0.90 · carries on to beat 32');
    expectLegal(out);
  });

  it('a transition on an empty lane (or past the last key) ends on its height and holds it — no jump back', () => {
    // Cole's drop: In Cubic 'to 0.45' on an empty lane
    const plan = planCurveDrop([lane([])], easing('easeInCubic'), at(20.2, 0.45), opts())!;
    expect(plan.label).toBe('STAMP 4 BEATS @ 20 · In Cubic · to 0.45 · holds from there');
    const out = keysOf(plan);
    expect(out).toEqual([[20, 0, 'easein'], [24, 0.45]]);
    expectLegal(out);
    for (const b of [24, 24.001, 30, 64]) expect(sampleKeys(out, b), `at ${b}`).toBe(0.45);
    expect(plan.stamped).toEqual(out);
    // past the last key: the same
    const after = keysOf(planCurveDrop([lane([[0, 0.1, 'linear'], [8, 0.2]])], easing('easeOutQuart'), at(20, 0.8, { valueTol: 0 }), opts())!);
    expect(after.at(-1)).toEqual([24, 0.8]);
    expect(after.filter((k) => k[0] === 24)).toHaveLength(1);
    expect(sampleKeys(after, 40)).toBe(0.8);
    expectLegal(after);
    // and a fall the same way down
    const fall = keysOf(planCurveDrop([lane([[0, 0.9]])], recipe('Ramp Down'), at(20, 0.1, { valueTol: 0 }), opts())!);
    expect(fall.at(-1)).toEqual([24, 0.1]);
    expect(sampleKeys(fall, 30)).toBe(0.1);
  });

  it('a transition that ends inside a segment carries on from its height to that segment\'s next key, in the segment\'s own shape', () => {
    for (const mode of ['linear', 'easeout', 'smooth', 'bend:0.4', 'stepped']) {
      const tr = lane([[0, 0.2, 'linear'], [10, 0.2, mode], [40, 0.8, 'linear'], [60, 0.5]]);
      const plan = planCurveDrop([tr], easing('easeInOutSine'), at(20, 0.95, { shift: true }), opts())!;
      const out = keysOf(plan);
      expectLegal(out, true, tr.keys);
      const end = out.filter((k) => k[0] === 24);
      expect(end, mode).toEqual([[24, 0.95, mode]]);                              // one key: no jump back
      // what follows is the lane's own, to the last digit
      expect(out.slice(out.indexOf(end[0]) + 1)).toEqual([[40, 0.8, 'linear'], [60, 0.5]]);
      expect(sampleKeys(out, 24.001), mode).toBeCloseTo(0.95, 2);
      // before the stamp: exact
      expect(worstApart(out, tr.keys, range(0, 19.999, 0.01))).toBeLessThan(0.003);         // before the stamp: as it was (an eased head re-drawn within the bake's tolerance)
    }
  });

  it('a transition that ends ON a key replaces that key\'s value with its height and keeps its mode', () => {
    const tr = lane([[0, 0.2, 'linear'], [24, 0.6, 'smooth'], [40, 0.1]]);
    const plan = planCurveDrop([tr], easing('easeInCubic'), at(20, 0.9, { shift: true }), opts())!;
    const out = keysOf(plan);
    expectLegal(out, true, tr.keys);
    expect(out.filter((k) => k[0] === 24)).toEqual([[24, 0.9, 'smooth']]);
    expect(out.at(-1)).toEqual([40, 0.1]);
    // a cut ON the end: both its keys go, the stamp arrives on its height and leaves in the cut's leaving shape
    const cut = lane([[0, 0.2, 'linear'], [24, 0.6, 'stepped'], [24, 0.3, 'easeout'], [40, 0.1]]);
    const out2 = keysOf(planCurveDrop([cut], easing('easeInCubic'), at(20, 0.9, { shift: true }), opts())!);
    expectLegal(out2, true, cut.keys);
    expect(out2.filter((k) => k[0] === 24)).toEqual([[24, 0.9, 'easeout']]);
  });

  it('a ★ preset or a drawn shape that rises lands the same way (Cole\'s ENERGY curve, \'hit edit\')', () => {
    for (const p of [
      { kind: 'preset', preset: { name: 'ENERGY curve', kind: 'lane', easing: 'easeOutExpo' } } as CurvePayload,
      { kind: 'points', name: 'CUSTOM', pts: [[0, 0.05, 'smooth'], [0.4, 0.3, 'linear'], [1, 0.95]] } as CurvePayload,
      { kind: 'bezier', name: 'BEZIER', bez: [0.25, 0.1, 0.75, 0.9] } as CurvePayload,
    ]) {
      const tr = lane([[0, 0, 'linear'], [147.5 - 100, 0]]);
      const plan = planCurveDrop([tr], p, at(48.5, 0.74, { valueTol: 0 }), opts())!;
      const out = keysOf(plan);
      expectLegal(out, true, tr.keys);
      expect(out.filter((k) => k[0] === 52.5), JSON.stringify(p)).toEqual([[52.5, 0.74]]);
      expect(sampleKeys(out, 60)).toBe(0.74);
    }
  });

  it('stamps from the drop point on a lane with no keys, a keyless component holding its constant around it', () => {
    const tr = lane([]);
    const plan = planCurveDrop([tr], recipe('Punch'), at(20, 0.8), opts({ constantOf: () => 0.25 }))!;
    expect(plan.label).toBe('STAMP 4 BEATS @ 20 · Punch · peak 0.80');
    const out = keysOf(plan);
    expectLegal(out);
    expect(out[0]).toEqual([20, 0.25, 'linear']);
    expect(out[out.length - 1][0]).toBe(24);
    expect(out[out.length - 1][1]).toBe(0.25);
    expect(sampleKeys(out, 20.4)).toBeCloseTo(0.8, 2);
  });

  it('with Shift, even on the curve', () => {
    const tr = lane([[0, 0, 'linear'], [16, 1]]);
    expect(planCurveDrop([tr], easing('easeInCubic'), at(8, 0.5), opts())!.target).toBe('segment');
    expect(planCurveDrop([tr], easing('easeInCubic'), at(8, 0.5, { shift: true }), opts())!.target).toBe('stamp');
  });

  it('runs up to the song\'s end instead of past it', () => {
    const tr = lane([[0, 0.5, 'linear'], [64, 0.5]]);
    const plan = planCurveDrop([tr], recipe('Breath'), at(63.2, 1, { valueTol: 0 }), opts())!;
    expect(plan.span).toEqual({ from: 60, to: 64 });
    expectLegal(keysOf(plan));
    expect(Math.max(...keysOf(plan).map((k) => k[0]))).toBe(64);
  });

  it('replaces the keys inside the span and keeps a key ON its end (it is what follows)', () => {
    const tr = lane([[0, 0.2, 'linear'], [9, 0.9, 'linear'], [10, 0.1, 'linear'], [12, 0.8, 'stepped'], [12, 0.4, 'smooth'], [20, 0.6]]);
    const plan = planCurveDrop([tr], recipe('Punch'), at(8, 1, { valueTol: 0 }), opts())!;
    const out = keysOf(plan);
    expectLegal(out);
    expect(out.some((k) => k[0] === 9 || k[0] === 10)).toBe(false);
    expect(out.filter((k) => k[0] === 12).at(-1)).toEqual([12, 0.4, 'smooth']);
    expect(worstApart(out, tr.keys, range(12.001, 24, 0.01))).toBeLessThan(1e-9);
  });
});

describe('a lane off the 1e-3 grid — as TRANSFER WORK leaves it (beats and values to 1e-6)', () => {
  // two keys 0.0008 beat apart at 32 (a steep ramp after a tempo change): rounded to the grid, both would sit on 32.001 — a cut nobody drew
  const offGrid = (): KfPoint[] => [
    [0.000412, 0.123456, 'linear'], [4.333712, 0.812345, 'smooth'], [8.123457, 0.3, 'linear'], [16.000321, 0.5, 'easeout'],
    [24.000789, 0.654321, 'bend:0.4'], [32.0006, 0.100001, 'linear'], [32.0014, 0.9, 'smooth'], [40.0004, 0.2],
  ];

  it('shapes a segment natively by its mode alone — no key anywhere moves, not even by a thousandth', () => {
    const tr = lane(offGrid());
    const plan = planCurveDrop([tr], easing('easeInCubic'), at(12, sampleKeys(tr.keys, 12)), opts())!;
    expect(plan.target).toBe('segment');
    const want = offGrid(); want[2][2] = 'easein';
    expect(keysOf(plan)).toEqual(want);
    expect(plan.span).toEqual({ from: 8.123457, to: 16.000321 });
    expect(plan.label).toBe('SHAPE SEGMENT · beats 8.123–16 · In Cubic · exact');
    expect(plan.stamped).toEqual([want[2], want[3]]);
    expectLegal(keysOf(plan), true, tr.keys);
  });

  it('changes nothing at all when the segment already has that shape — so the drop leaves no ⌘Z step', () => {
    const tr = lane(offGrid());
    const plan = planCurveDrop([tr], easing('easeOutCubic'), at(20, sampleKeys(tr.keys, 20)), opts())!;
    expect(plan.label).toBe('SHAPE SEGMENT · beats 16–24.001 · Out Cubic · exact');
    expect(JSON.stringify(keysOf(plan))).toBe(JSON.stringify(tr.keys));
  });

  it('bakes a segment between its own two keys as they are — the rest of the lane to the last digit', () => {
    const tr = lane(offGrid());
    const plan = planCurveDrop([tr], easing('easeOutBounce'), at(12, sampleKeys(tr.keys, 12)), opts())!;
    const out = keysOf(plan);
    expectLegal(out, true, tr.keys);
    expectKeptOutside(tr.keys, out, plan.span);
    // the segment's own ends too: only the first key's mode changes (it plays the baked keys straight)
    expect(out.find((k) => k[0] === 8.123457)).toEqual([8.123457, 0.3, 'linear']);
    expect(out.find((k) => k[0] === 16.000321)).toEqual([16.000321, 0.5, 'easeout']);
    const prog = curveProgress(easing('easeOutBounce'))!;
    const [b0, b1] = [8.123457, 16.000321];
    for (const b of range(b0, b1, 0.01)) expect(Math.abs(sampleKeys(out, b) - (0.3 + 0.2 * prog((b - b0) / (b1 - b0))))).toBeLessThan(0.003);
    expect(worstApart(out, tr.keys, [...range(0, b0, 0.01), ...range(b1, 48, 0.01)])).toBe(0);
  });

  it('lays an envelope over a segment between its own two keys', () => {
    const tr = lane(offGrid());
    const plan = planCurveDrop([tr], recipe('Punch'), at(12, sampleKeys(tr.keys, 12) + 0.04), opts())!;
    expect(plan.target).toBe('segment');
    expect(plan.span).toEqual({ from: 8.123457, to: 16.000321 });
    const out = keysOf(plan);
    expectLegal(out, true, tr.keys);
    expectKeptOutside(tr.keys, out, plan.span);
    expect(out.find((k) => k[0] === 16.000321)).toEqual([16.000321, 0.5, 'easeout']);
    expect(worstApart(out, tr.keys, [...range(0, 8.123457, 0.01), ...range(16.000321, 48, 0.01)])).toBe(0);
  });

  it('stamps without moving a key outside the stamp — not the one 16 beats on, not two a thousandth of a beat apart', () => {
    for (const smooth of [true, false]) {
      const tr = lane(offGrid(), smooth);
      for (const beat of [20, 13.9, 26.2, 36]) {
        const plan = planCurveDrop([tr], recipe('Punch'), at(beat, 1, { shift: true }), opts())!;
        expect(plan.target).toBe('stamp');
        const out = keysOf(plan);
        expectLegal(out, smooth, tr.keys);
        expectKeptOutside(tr.keys, out, plan.span, smooth);
        expect(worstApart(out, tr.keys, [...range(0, plan.span.from - 0.001, 0.01), ...range(plan.span.to + 0.001, 48, 0.01)], smooth, smooth), `@ ${beat}`).toBeLessThan(0.003);
      }
      // the drop the review measured: a stamp at 20–24 — the key at 40.0004 stays where it is, every value outside keeps its last digit
      const out = keysOf(planCurveDrop([tr], recipe('Punch'), at(20, 1, { shift: true }), opts())!);
      for (const k of tr.keys.filter((x) => x[0] < 20 || x[0] > 24)) expect(out.some((o) => o[0] === k[0] && o[1] === k[1])).toBe(true);
      expect(out.filter((k) => k[0] > 32 && k[0] < 33)).toEqual([[32.0006, 0.100001, 'linear'], [32.0014, 0.9, 'smooth']]);
    }
  });

  it('re-draws the eased segment a stamp cuts into from the key it leaves — the second key of a cut too', () => {
    // the lane READS the value arriving at a cut's beat: a re-draw sampled there would start with a jump and swallow the key
    const tr = lane([[0.000412, 0.1, 'linear'], [1.58532, 0.365002, 'bend:0.4'], [1.58532, 0.957159], [6.17111, 0.516862, 'easeout'], [12, 0.2]]);
    const plan = planCurveDrop([tr], recipe('Punch'), at(2.3, 1, { shift: true }), opts())!;
    expect(plan.span).toEqual({ from: 2.5, to: 6.5 });
    const out = keysOf(plan);
    expectLegal(out, true, tr.keys);
    expectKeptOutside(tr.keys, out, plan.span);
    expect(out.filter((k) => k[0] === 1.58532)).toEqual([[1.58532, 0.365002, 'bend:0.4'], [1.58532, 0.957159, 'linear']]);
    expect(worstApart(out, tr.keys, range(0, 2.499, 0.01))).toBeLessThan(0.003);
  });
});

describe('what never lands', () => {
  it('a behaviour (the drop target bakes those itself) or an unknown lane', () => {
    const tr = lane([[0, 0, 'linear'], [8, 1]]);
    expect(planCurveDrop([tr], { kind: 'behavior', lane: 'ENERGY' }, at(4, 0.5), opts())).toBeNull();
    expect(planCurveDrop([tr], recipe('Punch'), at(4, 0.5, { trId: 'nope' }), opts())).toBeNull();
  });
});

describe('every plan, everywhere', () => {
  it('is a legal lane the LightAct export accepts', () => {
    const payloads: CurvePayload[] = [
      ...['linear', 'easeInQuad', 'easeOutQuart', 'easeInOutQuint', 'easeInExpo', 'easeOutCirc', 'easeInOutElastic', 'easeOutBack', 'easeInOutBounce'].map(easing),
      ...['Punch', 'Soft Pluck', 'Breath', 'Strobe', 'Bass Bloom', 'Section Rise', 'Ramp Down', 'pluck', 'snap', 'hold', 'bounce', 'hit', 'In Out Sine'].map(recipe),
      { kind: 'bezier', name: 'BEZIER', bez: [0.9, 0.05, 0.1, 0.95] },
      { kind: 'points', name: 'CUSTOM', pts: [[0, 0.2, 'smooth'], [0.3, 1, 'stepped'], [0.6, 0.1, 'easeout'], [1, 0.8]] },
      { kind: 'preset', preset: { name: 'mine', kind: 'lane', easing: 'easeOutExpo' } },
    ];
    const lanes = [
      lane([]),
      lane([[16, 0.5]]),
      lane([[0, 0, 'smooth'], [4, 1, 'stepped'], [4, 0.2, 'easein'], [12, 0.7, 'bend:-0.6'], [20, 0.7, 'smooth'], [28, 0.1]]),
      lane([[2, 0.4], [6, 0.9], [14, 0.1], [62, 1]], false),
      // off the grid, as TRANSFER WORK writes it
      lane([[0.000412, 0.123456, 'linear'], [4.333712, 0.812345, 'smooth'], [9.000321, 0.3, 'easein'], [9.001, 0.954321], [17.500009, 0.5, 'bend:-0.3'], [27.499999, 0.2, 'stepped'], [40.0004, 0.7]]),
    ];
    let plans = 0;
    for (const p of payloads) for (const tr of lanes) for (const beat of [0, 1.3, 4, 9.9, 17, 27.5, 63.9]) for (const shift of [false, true]) {
      const v = tr.keys.length ? sampleKeys(tr.keys, beat, tr.smooth) : 0.6;
      const plan = planCurveDrop([tr], p, at(beat, v, { shift, valueTol: 0.03 }), opts({ selection: tr.keys.slice(1, 3) }));
      if (!plan) continue;
      plans++;
      expectLegal(keysOf(plan), tr.smooth, tr.keys);
      expectKeptOutside(tr.keys, keysOf(plan), plan.span, tr.smooth);
      expect(plan.stamped.length).toBeGreaterThan(0);
      for (const k of plan.stamped) expect(keysOf(plan).includes(k)).toBe(true);
    }
    expect(plans).toBeGreaterThan(600);
  });
});

describe('a hit is a hit — it comes back to the lane (0.25.1 review)', () => {
  // Cole's own ★ preset, as the running app stores it
  const hitEdit: CurvePayload = { kind: 'preset', preset: { name: 'hit edit', kind: 'note', curve: 'hit', kf: [[0, 1, 'smooth'], [0.5538, 0.3202], [0.7943, 0.931], [1, 0]] } };

  it('the hit and snap tiles, and a note ★ preset that starts at its peak, are envelopes — a note preset that swells is still a rise', () => {
    expect(curveClass(recipe('hit'))).toBe('envelope');
    expect(curveClass(recipe('snap'))).toBe('envelope');
    expect(curveClass(hitEdit)).toBe('envelope');
    expect(curveClass({ kind: 'preset', preset: { name: 'swell', kind: 'note', curve: 'hit', kf: [[0, 0, 'easein'], [1, 1]] } })).toBe('rise');
    expect(curveClass(recipe('Ramp Down'))).toBe('fall');
    expect(curveClass({ kind: 'preset', preset: { name: 'ENERGY curve', kind: 'lane', easing: 'easeInCubic' } })).toBe('rise');
  });

  it('Cole\'s ★ hit edit stamped: jumps to the drop height, plays its shape the right way up, and lands back on the lane', () => {
    const tr = lane([[0, 0.2, 'linear'], [64, 0.2]]);
    const plan = planCurveDrop([tr], hitEdit, at(20, 0.9, { valueTol: 0 }), opts())!;
    expect(plan.label).toBe('STAMP 4 BEATS @ 20 · ★ hit edit · peak 0.90');
    const out = keysOf(plan);
    expectLegal(out);
    // the attack: the lane's 0.2 arriving at 20, then the peak
    expect(sampleKeys(out, 20.001)).toBeCloseTo(0.9, 2);
    // its dip and its second hit, off the lane's line toward the peak (line + (peak − line) · shape)
    expect(sampleKeys(out, 20 + 4 * 0.5538)).toBeCloseTo(0.2 + 0.7 * 0.3202, 2);
    expect(sampleKeys(out, 20 + 4 * 0.7943)).toBeCloseTo(0.2 + 0.7 * 0.931, 2);
    // and back: after the stamp the lane plays exactly as before
    for (const b of [24, 24.5, 40, 60]) expect(sampleKeys(out, b), `at ${b}`).toBeCloseTo(0.2, 9);
    // Cole's drop on an empty lane: back to 0 after it, not held at 0.43
    const empty = keysOf(planCurveDrop([lane([])], hitEdit, at(165.6 - 120, 0.432), opts())!);
    expectLegal(empty);
    expect(sampleKeys(empty, 49.6)).toBe(0);
  });

  it('the hit tile stamped comes back to the lane as Punch does', () => {
    for (const p of [recipe('hit'), recipe('snap')]) {
      const tr = lane([[0, 0.2, 'linear'], [64, 0.2]]);
      const plan = planCurveDrop([tr], p, at(20, 0.9, { valueTol: 0 }), opts())!;
      expect(plan.label).toContain('peak 0.90');
      const out = keysOf(plan);
      expectLegal(out);
      expect(sampleKeys(out, 20.001)).toBeCloseTo(0.9, 1);
      for (const b of [24.5, 40, 60]) expect(sampleKeys(out, b)).toBeCloseTo(0.2, 9);
    }
  });
});

