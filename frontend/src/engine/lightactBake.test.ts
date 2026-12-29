import { describe, expect, it, vi } from 'vitest';
import { auditKeys, auditNativeKeys, auditSteps, bakeChoiceLane, bakeLane, bakeLaneDetailed, choiceBand, choiceNativeKeys, ENUM_GAP, enumNativeKeys, BakeError, buildLaneModel, chordError, DEFAULT_STEP_RAMP_SECONDS, evalModel, timingSeconds, float32, moodMap, nativeKeysMatch, savedCoordinate, savedKeys, serializeCoordinate, verifyLaneModel, type BakedChoice, type LaneModel, type LanePiece, type NativeKey } from './lightactBake';
import { applyMoods, bendMode, easeSlope, easeUnit, evaluateScalar, EVALUATOR_VERSION, moodKeyOf, sampleKeys, type EvalMood, type EvalSnapshot, type EvalTiming, type EvalTrack, type SegmentMode } from './parameterEvaluation';
import type { KfPoint } from './state';
import { beatToSeconds, secondsToBeat } from './tempoMap';
import serialGolden from './__fixtures__/lightact-serialization.golden.json';
import bakeGolden from './__fixtures__/lightact-bake.golden.json';

const D = float32(109.56666564941406);
const lane = (keys: KfPoint[], o: Partial<EvalTrack> = {}): EvalTrack => ({ id: 'a', name: 'block_a_opacity', smooth: true, keys, ...o });
const snap = (tr: EvalTrack, o: Partial<EvalSnapshot> = {}): EvalSnapshot => ({
  evaluatorVersion: EVALUATOR_VERSION, songId: 's', songTitle: 'Song', durationSeconds: D, timing: { beatDur: 1 / 3 }, tracks: [tr], groups: [], moods: [], capturedAt: '', ...o,
});

/** Independent of the baker's analytic machinery: sample the playback evaluator against straight lines between the native keys. */
function bruteError(s: EvalSnapshot, keys: readonly (readonly number[])[], step = 0.0007): number {
  const tr = s.tracks[0];
  const constant = s.groups[0]?.components[0]?.constantValue;
  let worst = 0, i = 0;
  for (let t = 0; t <= D; t += step) {
    const x = t / D;
    while (i + 2 < keys.length && x > keys[i + 1][0]) i++;
    const [x0, y0] = keys[i], [x1, y1] = keys[i + 1];
    const line = y0 + (y1 - y0) * Math.max(0, Math.min(1, (x - x0) / (x1 - x0)));
    worst = Math.max(worst, Math.abs(evaluateScalar(tr, s.timing, s.moods, t, constant) - line));
  }
  return worst;
}

describe('the measured native serialisation, pinned to the vendored adapter', () => {
  const rows = serialGolden.rows as number[][];
  it(`matches float32, the import serialiser and the one-Save model on ${rows.length} goldens, exact ties included`, () => {
    let ties = 0;
    for (const [input, f32, initial, saved, savedOfInitial] of rows) {
      expect(float32(input)).toBe(f32);
      expect(serializeCoordinate(input)).toBe(initial);
      expect(savedCoordinate(input)).toBe(saved);
      expect(savedCoordinate(initial)).toBe(savedOfInitial);
      if ((f32 * 1e8) % 1 === 0.5) ties++;
    }
    expect(ties).toBeGreaterThan(90);
    // the tie JavaScript's own formatter gets "wrong" for this purpose: 1/512 = 0.001953125 → …312 (half-even), toFixed says …313
    expect(serializeCoordinate(1 / 512)).toBe(float32(0.00195312));
    expect(Number((1 / 512).toFixed(8))).toBe(0.00195313);
  });

  it('is idempotent, so the writer recomputing x from seconds lands on the predicted x', () => {
    for (const [input] of rows) {
      const x = serializeCoordinate(input);
      expect(serializeCoordinate(x)).toBe(x);
      if (x > 0 && x <= 1) expect(serializeCoordinate((x * D) / D)).toBe(x);
    }
    expect(() => float32(1e40)).toThrow(BakeError);
  });
});

describe('the mood stack as a piecewise-linear map', () => {
  const moods: EvalMood[] = [
    { weight: 0.6, mods: { k: { gain: 2.2, offset: -0.4, invert: false } } },    // clamps at both ends
    { weight: 0, mods: { k: { gain: 0, offset: 0, invert: false } } },            // fader down: skipped
    { weight: 1, mods: { k: { gain: 1.5, offset: 0.1, invert: true } } },         // full weight, inverted, clamps
    { weight: 0.35, mods: { other: { gain: 0, offset: 0, invert: false } } },     // another lane's shaping
    { weight: 0.5, mods: { k: { gain: 0, offset: 0.3, invert: false } } },        // gain 0: a constant target
  ];
  it('equals applyMoods everywhere, kinks included', () => {
    const map = moodMap('k', moods);
    expect(map.length).toBeGreaterThan(2);
    expect(map[0].from).toBe(0);
    expect(map[map.length - 1].to).toBe(1);
    for (let i = 0; i + 1 < map.length; i++) expect(map[i].to).toBe(map[i + 1].from);
    for (let v = 0; v <= 1; v += 0.00097) {
      const seg = map.find((s) => v <= s.to)!;
      expect(seg.alpha * v + seg.beta).toBeCloseTo(applyMoods('k', v, moods), 12);
    }
    expect(moodMap('nobody', moods)).toEqual([{ from: 0, to: 1, alpha: 1, beta: 0 }]);
  });
});

describe('STEPPED jumps — exported under their own criterion, never under the continuous one [0.19.3]', () => {
  // what the GENERATOR's random shape makes: a value held for a while, then another
  const stepped: KfPoint[] = [[0, 0.2, 'stepped'], [12, 0.9, 'stepped'], [24, 0.35, 'stepped'], [36, 0.35, 'stepped'], [48, 1, 'stepped'], [60, 0]];
  const timing = { beatDur: 1 / 3 };
  const at = (beat: number) => beat / 3;

  it('a step is a const piece, then a ramp that ends ON the step, both ends on the native grid', () => {
    const m = buildLaneModel(lane(stepped), timing, [], D);
    expect(m.steps.map((x) => x.at)).toEqual([at(12), at(24), at(48), at(60)]);              // 24 → 36 holds one value: no jump, no ramp
    for (const w of m.steps) {
      expect(serializeCoordinate(w.t0 / D) * D).toBe(w.t0);
      expect(serializeCoordinate(w.t1 / D) * D).toBe(w.t1);
      expect(Math.abs(w.t1 - w.at)).toBeLessThan(1e-5);                                       // arrives at the step, to the grid
      expect(w.t1 - w.t0).toBeGreaterThan(0.00099);
      expect(w.t1 - w.t0).toBeLessThan(0.00101);
    }
    expect(m.stepRampSeconds).toBe(DEFAULT_STEP_RAMP_SECONDS);
    // held right up to the window, the new value from its end on
    expect(evalModel(m, m.steps[0].t0 - 1e-6)).toBe(0.2);
    expect(evalModel(m, m.steps[0].t0 + (m.steps[0].t1 - m.steps[0].t0) / 2)).toBeCloseTo(0.55, 6);
    expect(evalModel(m, m.steps[0].t1)).toBe(0.9);
    expect(verifyLaneModel(m, lane(stepped), timing, []).maxDifference).toBeLessThan(1e-12);  // outside the windows the model IS playback
  });

  it('bakes to a handful of linear keys; the 1e-4 bound holds everywhere outside the windows, and the windows hold the step criterion — as written and after one Save', () => {
    const s = snap(lane(stepped));
    const b = bakeLane(s, 'a', { durationSeconds: D, errorTarget: 1e-4 });
    expect(b.steps).toBe(4);
    expect(b.nativeKeys.length).toBeLessThanOrEqual(12);                                       // two keys per jump, plus the ends — not thousands
    expect(b.nativeKeys.every((k, i) => k[3] === (i === b.nativeKeys.length - 1 ? 0 : 1))).toBe(true);   // linear keys only: the measured native mode
    expect(b.packageKeys.every((k) => k[2] === 'linear')).toBe(true);
    expect(b.maxErrorInitial).toBeLessThanOrEqual(1e-4);
    expect(b.maxErrorAfterOneSave).toBeLessThanOrEqual(1e-4);
    expect(b.stepRampSeconds).toBeGreaterThan(0.00099);
    expect(b.maxStepArrivalError).toBeLessThan(2e-5);                                          // the new value within ~20 µs of the step, Save included
    const m = buildLaneModel(lane(stepped), s.timing, [], D);
    expect(auditSteps(m, b.nativeKeys, D)).toBeLessThan(2e-5);
    expect(auditSteps(m, savedKeys(b.nativeKeys), D)).toBeLessThan(2e-5);
    // independent of the baker: sample playback against the native lines, leaving out only the step windows
    const tr = s.tracks[0];
    let worst = 0, inside = 0, i = 0;
    for (let t = 0; t <= D; t += 0.00037) {
      const x = t / D;
      while (i + 2 < b.nativeKeys.length && x > b.nativeKeys[i + 1][0]) i++;
      const [x0, y0] = b.nativeKeys[i], [x1, y1] = b.nativeKeys[i + 1];
      const line = y0 + (y1 - y0) * Math.max(0, Math.min(1, (x - x0) / (x1 - x0)));
      const e = Math.abs(evaluateScalar(tr, s.timing, s.moods, t) - line);
      if (m.steps.some((w) => t >= w.t0 - m.guard && t <= Math.max(w.t1, w.at) + m.guard)) { inside++; expect(line).toBeGreaterThanOrEqual(-1e-6); continue; }
      worst = Math.max(worst, e);
    }
    expect(worst).toBeLessThanOrEqual(1e-4);
    expect(inside).toBeGreaterThan(0);                                                          // the windows were really sampled and really left out
    // a stray key inside a window breaks the criterion, and is caught
    const broken = [...b.nativeKeys.slice(0, 2), [(b.nativeKeys[1][0] + b.nativeKeys[2][0]) / 2, 0.5, b.nativeKeys[0][2], 1] as NativeKey, ...b.nativeKeys.slice(2)];
    expect(() => auditSteps(m, broken, D)).toThrow(/did not come out as one ramp/);
  });

  it('jumps closer together than their ramp are ONE jump: keys stacked on a beat, a cut a hair after a cut, a value held for less than the ramp [0.22.3]', () => {
    const timing = { beatDur: 60 / 144 };
    /** Independent of the baker: playback against the native lines, leaving out only the step windows. */
    const outside = (tr: EvalTrack, m: ReturnType<typeof buildLaneModel>, keys: readonly (readonly number[])[]) => {
      let worst = 0, i = 0;
      for (let t = 0; t <= D; t += 0.00041) {
        const x = t / D;
        while (i + 2 < keys.length && x > keys[i + 1][0]) i++;
        if (m.steps.some((w) => t >= w.t0 - m.guard && t <= Math.max(w.t1, w.at) + m.guard)) continue;
        const [x0, y0] = keys[i], [x1, y1] = keys[i + 1];
        worst = Math.max(worst, Math.abs(evaluateScalar(tr, timing, [], t) - (y0 + (y1 - y0) * Math.max(0, Math.min(1, (x - x0) / (x1 - x0))))));
      }
      return worst;
    };
    // the lane that stopped an export of a real show: FOUR keys on beat 208.814 — 0.174 → 0.116 → 0.116 → 0 — two cuts at one instant
    const stacked = lane([[200, 0.1], [208.749, 0.108], [208.814, 0.174], [208.814, 0.116], [208.814, 0.116], [208.814, 0], [209.314, 1], [230, 0.4]]);
    const at = 208.814 * timing.beatDur;
    const m = buildLaneModel(stacked, timing, [], D);
    expect([m.steps.length, m.mergedJumps]).toEqual([1, 1]);                                      // one ramp for the two cuts
    expect(Math.abs(m.steps[0].t1 - at)).toBeLessThan(1e-5);
    expect(m.steps[0].t1 - m.steps[0].t0).toBeGreaterThan(0.00099);
    const ramp = m.pieces.find((x) => x.kind === 'ramp')!;
    expect(ramp.kind === 'ramp' && [ramp.v1, Math.abs(ramp.v0 - evaluateScalar(stacked, timing, [], ramp.t0)) < 1e-9]).toEqual([0, true]);   // from the lane's value before the FIRST cut to the value after the LAST
    expect(m.pieces.every((x, i) => i === 0 || x.t0 === m.pieces[i - 1].t1)).toBe(true);           // no gap, no overlap
    expect(verifyLaneModel(m, stacked, timing, []).maxDifference).toBeLessThan(1e-9);
    const b = bakeLane(snap(stacked, { timing }), 'a', { durationSeconds: D, errorTarget: 1e-4 });
    expect([b.steps, b.mergedJumps]).toEqual([1, 1]);
    expect(b.maxErrorAfterOneSave).toBeLessThanOrEqual(1e-4);
    expect(b.maxStepArrivalError).toBeLessThan(2e-5);
    expect(outside(stacked, m, b.nativeKeys)).toBeLessThanOrEqual(1e-4);
    expect(outside(stacked, m, savedKeys(b.nativeKeys))).toBeLessThanOrEqual(1e-4);
    // the same lane with LINEAR segments: the rise that follows the cut has already moved a few millionths by the grid point the
    // cut lands on — the key there holds the lane's value, not the ramp's bare end value (this failed the step audit before 0.22.3)
    const linear = lane(stacked.keys, { smooth: false });
    const bl = bakeLane(snap(linear, { timing }), 'a', { durationSeconds: D, errorTarget: 1e-4 });
    expect([bl.steps, bl.mergedJumps, bl.maxErrorAfterOneSave <= 1e-4, bl.maxStepArrivalError < 2e-5]).toEqual([1, 1, true, true]);
    expect(outside(linear, buildLaneModel(linear, timing, [], D), bl.nativeKeys)).toBeLessThanOrEqual(1e-4);

    // a cut 0.667 ms after a cut (it used to be refused by name): one ramp, arriving at the SECOND; the value between them lasted less than the ramp
    const pair = lane([[0, 0.3], [4, 0.2], [4, 0.9], [4.0016, 0.1], [4.0016, 0.8], [40, 0.8]]);
    const mp = buildLaneModel(pair, timing, [], D);
    expect([mp.steps.length, mp.mergedJumps]).toEqual([1, 1]);
    expect(Math.abs(mp.steps[0].at - 4.0016 * timing.beatDur)).toBeLessThan(1e-12);
    expect(evalModel(mp, mp.steps[0].t1 + 1e-4)).toBe(0.8);
    expect(verifyLaneModel(mp, pair, timing, []).maxDifference).toBeLessThan(1e-9);
    const bp = bakeLane(snap(pair, { timing }), 'a', { durationSeconds: D, errorTarget: 1e-4 });
    expect(outside(pair, mp, bp.nativeKeys)).toBeLessThanOrEqual(1e-4);

    // a STEPPED value held for less than the ramp (also refused before): the ramp starts in what came before it
    const brief = lane([[0, 0.2], [10, 0.6, 'stepped'], [10.001, 0.95], [40, 0.95]]);
    const mb = buildLaneModel(brief, timing, [], D);
    expect([mb.steps.length, mb.mergedJumps]).toEqual([1, 0]);
    expect(mb.steps[0].t0).toBeLessThan(10 * timing.beatDur);                                     // the window reaches back into the rise before the hold
    expect(verifyLaneModel(mb, brief, timing, []).maxDifference).toBeLessThan(1e-9);
    const bb = bakeLane(snap(brief, { timing }), 'a', { durationSeconds: D, errorTarget: 1e-4 });
    expect(outside(brief, mb, bb.nativeKeys)).toBeLessThanOrEqual(1e-4);

    // three STEPPED values a hair apart at the very start: the lane simply begins on the last of them
    const opening = lane([[0, 0.2, 'stepped'], [0.00005, 0.9, 'stepped'], [0.0001, 0.4], [40, 0.4]]);   // 21 and 42 µs in: inside the first few grid steps of the layer
    const mo = buildLaneModel(opening, timing, [], D);
    expect([mo.steps.length, evalModel(mo, 0), evalModel(mo, 1)]).toEqual([0, 0.4, 0.4]);
    expect(bakeLane(snap(opening, { timing }), 'a', { durationSeconds: D, errorTarget: 1e-4 }).maxErrorAfterOneSave).toBeLessThanOrEqual(1e-4);

    // jumps that are a full ramp apart stay two jumps, as ever
    const apart = buildLaneModel(lane([[0, 0.3], [4, 0.2], [4, 0.9], [4.01, 0.1], [4.01, 0.8], [40, 0.8]]), timing, [], D);
    expect([apart.steps.length, apart.mergedJumps]).toEqual([2, 0]);

    // a choice lane switches once, at the last of the stacked cuts, to the band of the final value
    const choice = bakeChoiceLane(snap(lane([[0, 0.9], [208.814, 0.9], [208.814, 0.6], [208.814, 0.1], [300, 0.1]]), { timing }), 'a', D, 2);
    expect(choice.switches.map((x) => x.band)).toEqual([1, 0]);
    expect(Math.abs(choice.switches[1].seconds - at)).toBeLessThan(1e-5);
  });

  it('a second key on the beat of a jump — the pattern that stopped a show export with "differs from playback by 1.00e+0" [0.22.4]', () => {
    // [15.56, 0, stepped] → [16, 1, stepped] → [16, 1, stepped]: the ramp ends on a grid point a hair BEFORE beat 16, and the duplicate key
    // makes a piece out of that hair. The model has the new value there, playback a fraction of a microsecond later — the step
    // criterion's business, not a disagreement about the lane
    const timing = { beatDur: 0.4332129963898917 };
    const Dh = float32(124.76667022705078);
    const dup = lane([[0, 1, 'stepped'], [15.435, 1, 'stepped'], [15.56, 0, 'stepped'], [16, 1, 'stepped'], [16, 1, 'stepped'], [51.5, 0, 'stepped'], [51.5, 0], [60, 0.4]]);
    const m = buildLaneModel(dup, timing, [], Dh);
    expect(m.steps.length).toBe(3);
    const sliver = m.pieces.find((p) => p.kind === 'const' && p.t1 - p.t0 < 1e-6 && p.t1 - p.t0 > 0);
    expect(sliver).toBeDefined();                                                                  // the case really is this one
    expect(verifyLaneModel(m, dup, timing, []).maxDifference).toBeLessThan(1e-9);
    const b = bakeLane({ ...snap(dup, { timing }), durationSeconds: Dh }, 'a', { durationSeconds: Dh, errorTarget: 1e-4 });
    expect([b.steps, b.maxErrorAfterOneSave <= 1e-4, b.maxStepArrivalError < 2e-5]).toEqual([3, true, true]);
    // … and the proof still catches a model that really is wrong, right beside a step window
    const wrong = { ...m, pieces: m.pieces.map((p) => (p.kind === 'const' && p.t1 - p.t0 > 1 && p.value === 1 ? { ...p, value: 0.5 } : p)) };
    expect(() => verifyLaneModel(wrong, dup, timing, [])).toThrow(/differs from playback/);
  });

  it('two keys on ONE beat are a jump too — a cut drawn key-on-key — and go out the same way: a ramp that ends at the jump [0.20.1]', () => {
    // the lane that stopped an export: … 0.5 → 0 → up to 0.575, and on that very beat 1
    const keys: KfPoint[] = [[170, 0.5], [177.585, 0.5], [177.835, 0], [178.212, 0.575], [178.212, 1], [190, 1], [200, 0.2]];
    const timing = { beatDur: 1 / 3 };
    const at = 178.212 / 3;
    const m = buildLaneModel(lane(keys), timing, [], D);
    expect(m.steps).toHaveLength(1);
    expect(Math.abs(m.steps[0].t1 - at)).toBeLessThan(1e-5);                                   // the new value arrives AT the jump
    expect(m.steps[0].t1 - m.steps[0].t0).toBeGreaterThan(0.00099);
    expect(m.pieces.every((p, i) => i === 0 || p.t0 === m.pieces[i - 1].t1)).toBe(true);        // the rise before it was cut back to the window: no gap, no overlap
    expect(evalModel(m, m.steps[0].t0 - 1e-4)).toBeCloseTo(evaluateScalar(lane(keys), timing, [], m.steps[0].t0 - 1e-4), 9);   // the rise is still the lane's, up to the window
    expect(evalModel(m, at + 1e-4)).toBe(1);
    expect(verifyLaneModel(m, lane(keys), timing, []).maxDifference).toBeLessThan(1e-9);
    const s = snap(lane(keys), { timing });
    const b = bakeLane(s, 'a', { durationSeconds: D, errorTarget: 1e-4 });
    expect(b.steps).toBe(1);
    expect(b.maxErrorAfterOneSave).toBeLessThanOrEqual(1e-4);
    expect(b.maxStepArrivalError).toBeLessThan(2e-5);
    expect(b.nativeKeys.every((k, i) => k[3] === (i === b.nativeKeys.length - 1 ? 0 : 1))).toBe(true);
    // independent of the baker: playback against the native lines, leaving out only the window
    let worst = 0, i = 0;
    for (let t = 0; t <= D; t += 0.00037) {
      const x = t / D;
      while (i + 2 < b.nativeKeys.length && x > b.nativeKeys[i + 1][0]) i++;
      const [x0, y0] = b.nativeKeys[i], [x1, y1] = b.nativeKeys[i + 1];
      const line = y0 + (y1 - y0) * Math.max(0, Math.min(1, (x - x0) / (x1 - x0)));
      if (t >= m.steps[0].t0 - m.guard && t <= Math.max(m.steps[0].t1, at) + m.guard) continue;
      worst = Math.max(worst, Math.abs(evaluateScalar(s.tracks[0], s.timing, s.moods, t) - line));
    }
    expect(worst).toBeLessThanOrEqual(1e-4);
    // keys a hair apart (not the same number, but closer than a millionth of a beat) are the same case
    expect(buildLaneModel(lane([[4, 0.2], [12, 0.2], [12 + 1e-7, 0.9], [20, 0.9]]), timing, [], D).steps).toHaveLength(1);
    // a jump on the very first beat: the lane simply begins on the new value
    const first = buildLaneModel(lane([[0, 0.2], [0, 0.9], [20, 0.9]]), timing, [], D);
    expect(first.steps).toHaveLength(0);
    expect(evalModel(first, 1)).toBe(0.9);
    // and a choice lane switches on it
    expect(bakeChoiceLane(snap(lane([[0, 0], [30, 0], [30, 1], [60, 1]]), { timing }), 'a', D, 2).switches.map((x) => [x.band, +x.seconds.toFixed(3)])).toEqual([[0, 0], [1, 10]]);
  });

  it('mixes with eased segments, tempo changes and moods; the ramp length is the export\'s choice', () => {
    const keys: KfPoint[] = [[2, 0.1], [14, 0.95, 'stepped'], [20, 0.3, 'easeout'], [31, 0.2, 'stepped'], [60, 0.7, 'easein'], [140, 0.05]];
    const tempo = { beatDur: 1 / 3, tempoMap: [{ start: 0, bpm: 180 }, { start: 7.25, bpm: 96, anchor: 7.3 }, { start: 31.5, bpm: 174.5 }] };
    const moods: EvalMood[] = [{ weight: 0.7, mods: { 'name:block_a_opacity': { gain: 1.8, offset: -0.3, invert: false } } }];
    const s = snap(lane(keys), { timing: tempo, moods });
    const b = bakeLane(s, 'a', { durationSeconds: D, errorTarget: 1e-4, stepRampSeconds: 0.02 });
    expect(b.steps).toBe(2);
    expect(b.stepRampSeconds).toBeGreaterThan(0.0199);
    expect(b.maxErrorAfterOneSave).toBeLessThanOrEqual(1e-4);
    const m = buildLaneModel(lane(keys), tempo, moods, D, undefined, 0.02);
    // the ramp runs between the MOOD-mapped values: what LightAct plays is what StruKture plays
    const first = m.pieces.find((p) => p.kind === 'ramp') as { v0: number; v1: number };
    expect(first.v0).toBeCloseTo(applyMoods('name:block_a_opacity', 0.95, moods), 12);
    expect(first.v1).toBeCloseTo(applyMoods('name:block_a_opacity', 0.3, moods), 12);
    expect(verifyLaneModel(m, lane(keys), tempo, moods).maxDifference).toBeLessThan(1e-9);
  });
});

describe('choice lanes — a control that points at an object (a layer\'s Mapping) [0.19.4]', () => {
  const timing = { beatDur: 1 / 3 };
  it('cuts 0…1 into equal bands', () => {
    expect([0, 0.49, 0.5, 0.99, 1].map((v) => choiceBand(v, 2))).toEqual([0, 0, 1, 1, 1]);
    expect([0, 0.33, 0.34, 0.5, 0.67, 1].map((v) => choiceBand(v, 3))).toEqual([0, 0, 1, 1, 2, 2]);
    expect(choiceBand(0.7, 1)).toBe(0);
  });

  it('a STEPPED lane switches AT its steps — no ramp, no in-between object', () => {
    const keys: KfPoint[] = [[0, 0, 'stepped'], [30, 1, 'stepped'], [60, 0, 'stepped'], [90, 0.5, 'stepped'], [120, 0.5]];
    const b = bakeChoiceLane(snap(lane(keys), { timing }), 'a', D, 3);
    expect(b.switches.map((s) => s.band)).toEqual([0, 2, 0, 1]);
    expect(b.switches.map((s) => +s.seconds.toFixed(4))).toEqual([0, 10, 20, 30]);
    expect(b.nativeTimes[0]).toBe(0);
    expect(b.switches.every((s, i) => serializeCoordinate(s.seconds / D) === b.nativeTimes[i])).toBe(true);
    // as the helper writes them: [x, editor height, OBJECT ID, mode] and LightAct's own end key
    const native = choiceNativeKeys(b, [3702, 5614, 7569]);
    expect(native.map((k) => [k[2], k[3]])).toEqual([[3702, 2], [7569, 1], [3702, 1], [5614, 1], [4294967294, 2]]);
    expect(native[native.length - 1]).toEqual([1, 0.5, 4294967294, 2]);
    expect(native[1][1]).toBe(serializeCoordinate(2.5 / 3));                                   // the middle of the top band
  });

  it('a NUMBERED choice (a Blend mode) is keyed by height, every switch as two keys a hair apart so each stretch is flat [0.20.2]', () => {
    const keys: KfPoint[] = [[0, 0, 'stepped'], [30, 1, 'stepped'], [60, 0.5, 'stepped'], [90, 0.5]];
    const b = bakeChoiceLane(snap(lane(keys), { timing }), 'a', D, 3);
    expect(b.switches.map((s) => s.band)).toEqual([0, 2, 1]);
    // the user's pick of blends: entries 0, 17 and 8 of 0…20 → heights 0, 0.85, 0.4 — what LightAct itself writes
    const native = enumNativeKeys(b, [0, 17, 8], 0, 20);
    expect(native.map((k) => k[1])).toEqual([0, 0, 0.4, 0.4, 0.85, 0.85].map((v) => serializeCoordinate(v)));   // band 0 → entry 0, band 2 → entry 8, band 1 → entry 17
    expect(native.map((k) => k[3])).toEqual([2, 1, 1, 1, 1, 2]);
    expect(native.every((k) => k[2] === 4294967294)).toBe(true);
    expect(native[2][0]).toBe(b.nativeTimes[1]);                                            // the new value AT the switch
    expect(native[1][0]).toBe(serializeCoordinate(b.nativeTimes[1] - ENUM_GAP));            // the old one pinned just before
    expect(native[1][0]).toBeLessThan(native[2][0]);
    for (const [l, r] of [[0, 1], [2, 3], [4, 5]]) expect(native[l][1]).toBe(native[r][1]); // flat between switches, and to the end
    expect(native[native.length - 1][0]).toBe(1);
    expect(savedKeys(native).every((k, i, all) => i === 0 || k[0] > all[i - 1][0])).toBe(true);   // still separate keys after a native Save
    expect(enumNativeKeys(bakeChoiceLane(snap(lane([])), 'a', D, 2), [5, 9], 0, 20).map((k) => [k[0], k[1]])).toEqual([[0, 0.25], [1, 0.25]]);   // an empty lane: the first pick, flat
  });

  it('a menu with names counts its names: entry i sits at i / names, not on a share of the range [0.71.0]', () => {
    const b = bakeChoiceLane(snap(lane([[0, 0, 'hold'], [60, 0.5, 'hold'], [90, 1, 'hold']]), { timing }), 'a', D, 3);
    expect(enumNativeKeys(b, [0, 1, 2], 0, 2, true).map((k) => k[1])).toEqual([0, 0, 1 / 3, 1 / 3, 2 / 3, 2 / 3].map((v) => serializeCoordinate(v)));
  });

  it('an eased lane switches where it crosses a band edge; a lane that never leaves a band is one key', () => {
    const b = bakeChoiceLane(snap(lane([[0, 0, 'linear'], [60, 1, 'linear'], [120, 0]]), { timing }), 'a', D, 4);
    expect(b.switches.map((s) => s.band)).toEqual([0, 1, 2, 3, 2, 1, 0]);
    expect(b.switches.slice(1, 4).map((s) => +s.seconds.toFixed(3))).toEqual([5, 10, 15]);     // linear 0→1 over 20 s: the edges 0.25 · 0.5 · 0.75
    const smooth = bakeChoiceLane(snap(lane([[0, 0], [60, 1]]), { timing }), 'a', D, 2);
    expect(smooth.switches.map((s) => [s.band, +s.seconds.toFixed(3)])).toEqual([[0, 0], [1, 10]]);   // a smoothstep is at 0.5 half-way
    for (const s of smooth.switches.slice(1)) expect(Math.abs(evaluateScalar(lane([[0, 0], [60, 1]]), timing, [], s.seconds) - 0.5)).toBeLessThan(1e-5);
    expect(bakeChoiceLane(snap(lane([[0, 0.2], [60, 0.4]]), { timing }), 'a', D, 2).switches).toEqual([{ seconds: 0, band: 0 }]);
    expect(bakeChoiceLane(snap(lane([])), 'a', D, 3).switches).toEqual([{ seconds: 0, band: 0 }]);   // an empty lane: the first choice, for the whole layer
  });
});

describe('the analytic lane model', () => {
  const keys: KfPoint[] = [[2, 0.1], [14, 0.95, 'stepped'], [20, 0.95, 'easeout'], [31, 0.2, 'linear'], [60, 0.7, 'easein'], [140, 0.05], [250, 0.6]];
  const timing = { beatDur: 1 / 3, tempoMap: [{ start: 0, bpm: 180 }, { start: 7.25, bpm: 96, anchor: 7.3 }, { start: 31.5, bpm: 174.5 }] };
  const moods: EvalMood[] = [{ weight: 0.7, mods: { 'name:block_a_opacity': { gain: 1.8, offset: -0.3, invert: false } } }, { weight: 0.4, mods: { 'name:block_a_opacity': { gain: 1, offset: 0, invert: true } } }];

  it('is the playback evaluator, piece by piece, across every easing, tempo changes and mood kinks', () => {
    const tr = lane(keys);
    const model = buildLaneModel(tr, timing, moods, D);
    const proof = verifyLaneModel(model, tr, timing, moods);
    expect(proof.maxDifference).toBeLessThan(1e-12);
    expect(model.pieces[0].t0).toBe(0);
    expect(model.pieces[model.pieces.length - 1].t1).toBe(D);
    for (let i = 0; i + 1 < model.pieces.length; i++) expect(model.pieces[i].t1).toBe(model.pieces[i + 1].t0);
    expect(model.breaks).toContain(7.25);                                          // a tempo change inside a segment is a piece boundary
    expect(model.pieces.length).toBeGreaterThan(keys.length + 2);                  // … and so are the times the mood clamp engages
    for (let t = 0; t <= D; t += 0.0131) expect(evalModel(model, t)).toBeCloseTo(evaluateScalar(tr, timing, moods, t), 10);
    expect(model.modes).toEqual(['smooth', 'stepped', 'easeout', 'linear', 'easein', 'smooth']);   // a stepped segment between equal values is a hold, not a jump
  });

  it('a keyless lane is its explicit constant through the moods; without one it is 0', () => {
    const c = buildLaneModel(lane([]), timing, moods, D, 0.8);
    expect(c.constant).toBe(true);
    expect(evalModel(c, 50)).toBeCloseTo(applyMoods('name:block_a_opacity', 0.8, moods), 14);
    expect(evalModel(buildLaneModel(lane([]), timing, [], D), 50)).toBe(0);
  });

  it('refuses what the continuous guarantee does not cover, naming the lane and the fix', () => {
    const refuse = (k: KfPoint[], code: string, text: RegExp, d = D) => {
      let caught: unknown;
      try { buildLaneModel(lane(k), timing, [], d); } catch (e) { caught = e; }
      expect(caught).toBeInstanceOf(BakeError);
      expect((caught as BakeError).code).toBe(code);
      expect((caught as BakeError).message).toMatch(text);
      expect((caught as BakeError).trackId).toBe('a');
    };
    refuse([[8, 0.2], [4, 0.9]], 'INVALID_KEYS', /not in time order/);
    refuse([[0, 0.2], [8, 1.2]], 'INVALID_KEYS', /outside 0…1/);
    refuse([[0, 0.2], [8, Number.NaN]], 'INVALID_KEYS', /finite/);
  });

  it('a lane that runs past the layer\'s end is exported up to the end — the keys after it are left out, nothing is moved [0.20.4]', () => {
    // D is 109.57 s = beat 328.7: the eased segment to beat 400 is cut at the end, the jump at beat 500 never happens in this layer
    const timing = { beatDur: 1 / 3 };
    const long = lane([[0, 0.2], [300, 0.2], [400, 0.9, 'stepped'], [500, 0.1]]);
    const model = buildLaneModel(long, timing, [], D);
    expect(model.keysAfterEnd).toBe(2);
    expect(model.steps).toEqual([]);
    expect(model.pieces[model.pieces.length - 1].t1).toBe(D);
    expect(verifyLaneModel(model, long, timing, []).maxDifference).toBeLessThan(1e-9);
    for (const t of [0, 50, 99.9, 105, D - 1e-6]) expect(Math.abs(evalModel(model, t) - evaluateScalar(long, timing, [], t))).toBeLessThan(1e-9);
    const baked = bakeLane(snap(long, { timing }), 'a', { durationSeconds: D, errorTarget: 1e-4 });
    expect(baked.keysAfterEnd).toBe(2);
    expect(bruteError(snap(long, { timing }), baked.nativeKeys)).toBeLessThanOrEqual(1e-4);
    expect(baked.nativeKeys[baked.nativeKeys.length - 1][1]).toBe(serializeCoordinate(evaluateScalar(long, timing, [], D)));   // the end key is the lane's value AT the layer's end, not its last key's
    // a STEPPED value that changes only after the end: held to the end, no ramp
    const held = buildLaneModel(lane([[0, 0.3, 'stepped'], [400, 0.9]]), timing, [], D);
    expect([held.steps.length, held.keysAfterEnd, evalModel(held, D - 0.001)]).toEqual([0, 1, 0.3]);
    // a lane entirely inside the layer is what it was
    expect(buildLaneModel(lane([[0, 0.2], [300, 0.9]]), timing, [], D).keysAfterEnd).toBe(0);
    // a choice lane: a switch after the end is not in the layer either
    const choice = bakeChoiceLane(snap(lane([[0, 0, 'stepped'], [150, 1, 'stepped'], [400, 0]]), { timing }), 'a', D, 2);
    expect(choice.switches.map((s) => s.band)).toEqual([0, 1]);
  });
});

describe('exact chord error', () => {
  it('finds a smoothstep\'s maximum, which end points and the mid point both miss', () => {
    const s = snap(lane([[0, 0], [30, 1]]));
    const model = buildLaneModel(s.tracks[0], s.timing, [], D);
    const t1 = 10;                                                                  // 30 beats at 3 beats / s
    expect(Math.abs(evalModel(model, t1 / 2) - 0.5)).toBeLessThan(1e-15);           // the mid point sits exactly on the chord
    expect(chordError(model, 0, 0, t1, 1)).toBeCloseTo(Math.sqrt(3) / 18, 12);      // 0.0962…: the real maximum, at u = (1 ∓ 1/√3) / 2
  });

  it('agrees with the reference baker\'s analytic check on every golden interval', () => {
    for (const [a, b, delta, expected] of bakeGolden.smoothstep_chord_error as number[][]) {
      const v0 = delta > 0 ? 0 : 0.9;
      const model = buildLaneModel(lane([[0, v0], [30, v0 + delta]]), { beatDur: 1 / 3 }, [], D);
      const value = (u: number) => v0 + delta * u * u * (3 - 2 * u);
      expect(chordError(model, a * 10, value(a), b * 10, value(b))).toBeCloseTo(expected, 12);
    }
  });

  it('is never under what dense sampling sees, across pieces of different easings', () => {
    const tr = lane([[0, 0.1], [9, 0.9, 'easein'], [15, 0.3, 'easeout'], [33, 0.8, 'linear'], [45, 0.2]]);
    const model = buildLaneModel(tr, { beatDur: 1 / 3 }, [], D);
    for (const [tL, tR] of [[0, 15], [1.3, 4.9], [2.9, 3.1], [4, 12.5], [0, D]]) {
      const yL = evalModel(model, tL), yR = evalModel(model, tR);
      let brute = 0;
      for (let i = 0; i <= 20000; i++) { const t = tL + ((tR - tL) * i) / 20000; brute = Math.max(brute, Math.abs(evalModel(model, t) - (yL + ((yR - yL) * (t - tL)) / (tR - tL)))); }
      const exact = chordError(model, tL, yL, tR, yR);
      expect(exact).toBeGreaterThanOrEqual(brute - 1e-12);
      expect(exact - brute).toBeLessThan(2e-5);                                      // the sampler's own resolution, not the bound's slack
    }
  });
});

describe('baking a lane', () => {
  it('stays under the target as written and after one native Save — checked by brute force against playback', () => {
    const tr = lane([[0, 0.001], [6, 0.999], [6.129, 0.001], [24, 0.5, 'easeout'], [24.129, 0.999, 'easein'], [96, 0.25, 'linear'], [180, 0.75], [318, 0.001]]);
    const s = snap(tr, { timing: { beatDur: 1 / 3, tempoMap: [{ start: 0, bpm: 180 }, { start: 40, bpm: 176 }] }, moods: [{ weight: 0.5, mods: { 'name:block_a_opacity': { gain: 1.6, offset: -0.2, invert: false } } }] });
    const baked = bakeLane(s, 'a', { durationSeconds: D, errorTarget: 1e-4 });
    expect(baked.maxErrorInitial).toBeLessThanOrEqual(1e-4);
    expect(baked.maxErrorAfterOneSave).toBeLessThanOrEqual(1e-4);
    expect(bruteError(s, baked.nativeKeys)).toBeLessThanOrEqual(1e-4);
    expect(bruteError(s, savedKeys(baked.nativeKeys))).toBeLessThanOrEqual(1e-4);
    expect(bruteError(s, baked.nativeKeys)).toBeLessThanOrEqual(baked.maxErrorInitial + 1e-9);   // the exact figure bounds the sampled one
    // package shape: exact end points, strictly increasing times, values in range, the terminal key closes the layer
    expect(baked.packageKeys[0][0]).toBe(0);
    expect(baked.packageKeys[baked.packageKeys.length - 1][0]).toBe(D);
    for (let i = 1; i < baked.packageKeys.length; i++) expect(baked.packageKeys[i][0]).toBeGreaterThan(baked.packageKeys[i - 1][0]);
    expect(baked.packageKeys.every((k) => k[1] >= 0 && k[1] <= 1 && k[2] === 'linear')).toBe(true);
    expect(baked.nativeKeys[baked.nativeKeys.length - 1][3]).toBe(0);
    expect(baked.nativeKeys.slice(0, -1).every((k) => k[2] === 4294967294 && k[3] === 1)).toBe(true);
    expect(baked.nativeKeyCount).toBeGreaterThan(200);
    expect(baked.modelMaxDifference).toBeLessThan(1e-9);
  });

  it('is on par with the reference baker for the family it covers (constant tempo, smoothstep)', () => {
    const g = bakeGolden.lane;
    const s = snap(lane(g.keys as KfPoint[]), { timing: { beatDur: 1 / g.beats_per_second } });
    const baked = bakeLane(s, 'a', { durationSeconds: g.duration_seconds, errorTarget: g.tolerance * 2 });
    expect(baked.tolerance).toBe(g.tolerance);
    expect(Math.abs(baked.nativeKeyCount - g.native_key_count)).toBeLessThanOrEqual(g.native_key_count * 0.02);
    expect(baked.maxErrorInitial).toBeLessThanOrEqual(g.tolerance);
    // … and judges the reference's own keys as the reference does
    const model = buildLaneModel(s.tracks[0], s.timing, [], g.duration_seconds);
    expect(auditNativeKeys(model, g.native_keys as NativeKey[], g.duration_seconds)).toBeCloseTo(g.audit_initial, 9);
    expect(auditNativeKeys(model, savedKeys(g.native_keys as NativeKey[]), g.duration_seconds)).toBeCloseTo(g.audit_after_one_save, 9);
  });

  it('a constant is two equal end keys; a tighter target costs keys; an impossible one is refused', () => {
    const c = bakeLane(snap(lane([]), { groups: [{ id: 'g', label: 'cut', kind: 'float', components: [{ id: 'pc', label: '', trackId: 'a', constantValue: 0.42 }] }] }), 'a', { durationSeconds: D, errorTarget: 1e-4 });
    expect(c.packageKeys).toEqual([[0, serializeCoordinate(0.42), 'linear'], [D, serializeCoordinate(0.42), 'linear']]);
    expect(c.constant).toBe(true);
    const s = snap(lane([[0, 0], [60, 1], [120, 0.2]]));
    const loose = bakeLane(s, 'a', { durationSeconds: D, errorTarget: 1e-3 });
    const tight = bakeLane(s, 'a', { durationSeconds: D, errorTarget: 1e-5 });
    expect(tight.nativeKeyCount).toBeGreaterThan(loose.nativeKeyCount * 3);
    expect(tight.maxErrorAfterOneSave).toBeLessThanOrEqual(1e-5);
    expect(() => bakeLane(s, 'a', { durationSeconds: D, errorTarget: 1e-9 })).toThrow(/FIDELITY|faster than|error stays|more than \d+ keys would be needed/i);   // under float32's own resolution: no number of keys gets there
    expect(() => bakeLane(s, 'a', { durationSeconds: D, errorTarget: 1e-5, maxPointsPerLane: 50 })).toThrow(/more than 50 keys/);
    expect(() => bakeLane(s, 'a', { durationSeconds: 109.565, errorTarget: 1e-4 })).toThrow(/float32 runtime duration/);
    expect(() => bakeLane(s, 'nope', { durationSeconds: D, errorTarget: 1e-4 })).toThrow(/not in the snapshot/);
  });

  describe('ramps steeper than LightAct\'s time grid — the bound stated in TIME [0.20.4]', () => {
    // the lane that stopped an export of the real show: cuts drawn as two keys 0.001 beat apart (0.64 ms at 93.46 bpm) late in a
    // 169.7 s layer, where a key's time can only sit every ~10 µs — the corner of such a ramp is off by up to 4e-3 in VALUE for those microseconds
    const D2 = float32(169.6999969482422);
    const timing2 = { beatDur: 60 / 94.7, tempoMap: [{ start: 0, bpm: 139.78, anchor: 14.9 }, { start: 129.43333333333334, bpm: 93.46, anchor: 129.43333333333334 }, { start: 143.76666666666668, bpm: 139.86, anchor: 143.76666666666668 }] };
    const cuts: KfPoint[] = [[0, 0], [137.212, 1]];
    for (let b = 319.026; b < 324; b += 0.5) cuts.push([b, 0], [Math.round((b + 0.001) * 1000) / 1000, 1]);
    cuts.push([352.213, 0], [352.214, 1], [360, 0.4]);
    const snap2 = (tr: EvalTrack): EvalSnapshot => ({ ...snap(tr, { timing: timing2 }), durationSeconds: D2 });

    /** Independent of the baker: is the exported value, at every sampled moment, within `target` of what PLAYBACK has at some moment no more than T away? */
    function bruteTimed(s: EvalSnapshot, keys: readonly (readonly number[])[], T: number, windows: [number, number][], step: number): number {
      const tr = s.tracks[0];
      let worst = 0;
      for (const [a, b] of windows) {
        let i = 0;
        for (let t = Math.max(0, a); t <= Math.min(D2, b); t += step) {
          const x = t / D2;
          while (i + 2 < keys.length && x > keys[i + 1][0]) i++;
          while (i > 0 && x < keys[i][0]) i--;
          const [x0, y0] = keys[i], [x1, y1] = keys[i + 1];
          const line = y0 + (y1 - y0) * Math.max(0, Math.min(1, (x - x0) / (x1 - x0)));
          // playback is continuous, so within the window it takes every value between the lowest and the highest sample:
          // the distance from the line to that range is what no shift inside the window can take away
          let lo = Infinity, hi = -Infinity;
          for (let k = -40; k <= 40; k++) { const v = evaluateScalar(tr, s.timing, s.moods, Math.max(0, Math.min(D2, t + (T * k) / 40)), undefined); lo = Math.min(lo, v); hi = Math.max(hi, v); }
          worst = Math.max(worst, lo - line, line - hi, 0);
        }
      }
      return worst;
    }

    for (const smooth of [true, false]) {
      it(`exports the cuts as drawn (${smooth ? 'eased' : 'linear'} lane): in VALUE where the grid allows, in TIME where it cannot, as written and after a Save`, () => {
        const tr = lane(cuts, { smooth });
        const s = snap2(tr);
        const baked = bakeLane(s, 'a', { durationSeconds: D2, errorTarget: 1e-4 });
        expect(baked.maxErrorInitial).toBeLessThanOrEqual(1e-4);
        expect(baked.maxErrorAfterOneSave).toBeLessThanOrEqual(1e-4);
        expect(baked.timedChords).toBeGreaterThan(0);
        expect(baked.timingSeconds).toBe(timingSeconds(D2));
        expect(baked.timingSeconds).toBeLessThan(70e-6);                                  // 68 µs on this layer: a 240th of a frame at 60 fps
        expect(baked.steps).toBe(0);                                                       // nothing was turned into something else: the ramps are the lane's own
        // the plain value bound does NOT hold here — that is the point; the stated one does, judged against playback itself
        const model = buildLaneModel(tr, timing2, [], D2);
        expect(auditNativeKeys(model, baked.nativeKeys, D2)).toBeGreaterThan(1e-4);
        const around: [number, number][] = cuts.filter((k) => k[1] === 1 && k[0] > 300).map((k) => { const t = beatToSeconds(timing2, k[0]); return [t - 0.0012, t + 0.0006] as [number, number]; });
        expect(bruteTimed(s, baked.nativeKeys, baked.timingSeconds, around, 1.7e-6)).toBeLessThanOrEqual(1e-4 + 1e-7);
        expect(bruteTimed(s, savedKeys(baked.nativeKeys), baked.timingSeconds, around, 1.7e-6)).toBeLessThanOrEqual(1e-4 + 1e-7);
        expect(bruteTimed(s, baked.nativeKeys, baked.timingSeconds, [[0, D2]], 0.0313)).toBeLessThanOrEqual(1e-4 + 1e-7);
        // keys stay keys through a Save, and the writer's own serialisation
        const saved = savedKeys(baked.nativeKeys);
        expect(saved.every((k, i) => i === 0 || k[0] > saved[i - 1][0])).toBe(true);
      });
    }

    it('is used only where the value bound cannot be met: a gentle lane has no timed stretch and bakes to the keys it always did', () => {
      const gentle = bakeLane(snap(lane([[0, 0], [60, 1], [120, 0.2]])), 'a', { durationSeconds: D, errorTarget: 1e-4 });
      expect(gentle.timedChords).toBe(0);
      expect(auditNativeKeys(buildLaneModel(lane([[0, 0], [60, 1], [120, 0.2]]), { beatDur: 1 / 3 }, [], D), gentle.nativeKeys, D)).toBeLessThanOrEqual(1e-4);
    });

    it('the audit still catches a key that is not on the lane, however short its stretch, and a Save that moves a key too far', () => {
      const tr = lane(cuts, { smooth: false });
      const baked = bakeLane(snap2(tr), 'a', { durationSeconds: D2, errorTarget: 1e-4 });
      const model = buildLaneModel(tr, timing2, [], D2);
      const short = baked.nativeKeys.findIndex((k, i, all) => i > 0 && i + 1 < all.length && all[i + 1][0] - k[0] <= 3e-7 && k[1] > 0.05 && k[1] < 0.95);
      expect(short).toBeGreaterThan(0);
      const bent = baked.nativeKeys.map((k, i) => (i === short ? [k[0], k[1] + 0.01, k[2], k[3]] : k));
      expect(auditKeys(model, bent, D2, { target: 1e-4 }).maxError).toBeGreaterThan(5e-3);
      // moved by more than a Save moves a key: compared where it IS, not where it was written for
      const onRamp = baked.nativeKeys.findIndex((k, i, all) => i > 0 && i + 1 < all.length && k[1] > 0.2 && k[1] < 0.8 && all[i + 1][0] - k[0] > 3e-7);
      const far = baked.nativeKeys.map((k, i) => (i === onRamp ? [float32(k[0] + 3e-7), k[1], k[2], k[3]] : k));
      expect(auditKeys(model, far, D2, { target: 1e-4, original: baked.nativeKeys }).maxError).toBeGreaterThan(1e-4);
    });
  });

  it('nativeKeysMatch is exact, number for number', () => {
    const a: NativeKey[] = [[0, 0.5, 4294967294, 1], [1, 0.5, 4294967294, 0]];
    expect(nativeKeysMatch(a, [[0, 0.5, 4294967294, 1], [1, 0.5, 4294967294, 0]])).toBe(true);
    expect(nativeKeysMatch(a, [[0, 0.5, 4294967294, 1], [1, 0.50000001, 4294967294, 0]])).toBe(false);
    expect(nativeKeysMatch(a, [[0, 0.5, 4294967294, 1]])).toBe(false);
  });
});

// ---------- BENDS [0.23.0] ----------

/** A seeded stream (mulberry32): a failing chord reproduces. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

type Cubic = Extract<LanePiece, { kind: 'cubic' }>;

/**
 * Independent of chordError: max |model − chord| over 20 000 even samples plus every piece boundary inside the chord,
 * each local maximum then zoomed in on three times — so what is left between it and the true maximum is round-off.
 */
function bruteChord(model: LaneModel, tL: number, yL: number, tR: number, yR: number): number {
  const err = (t: number) => Math.abs(evalModel(model, t) - (yL + ((yR - yL) * (t - tL)) / (tR - tL)));
  const ts: number[] = [];
  for (let i = 0; i <= 20000; i++) ts.push(tL + ((tR - tL) * i) / 20000);
  for (const b of model.breaks) if (b > tL && b < tR) ts.push(b);
  ts.sort((a, b) => a - b);
  const es = ts.map(err);
  let best = 0;
  for (const e of es) if (e > best) best = e;
  const top = best;
  for (let i = 1; i + 1 < ts.length; i++) {
    if (!(es[i] >= es[i - 1] && es[i] >= es[i + 1] && (es[i] > es[i - 1] || es[i] > es[i + 1]) && es[i] > top - 1e-5)) continue;
    let a = ts[i - 1], b = ts[i + 1];
    for (let zoom = 0; zoom < 3; zoom++) {
      let bt = a, be = -1;
      for (let j = 0; j <= 200; j++) { const t = a + ((b - a) * j) / 200; const e = err(t); if (e > be) { be = e; bt = t; } }
      if (be > best) best = be;
      const w = (b - a) / 200;
      a = Math.max(ts[i - 1], bt - w); b = Math.min(ts[i + 1], bt + w);
    }
  }
  return best;
}

describe('BENDS — a segment curved by τ is certified like every other ease [0.23.0]', () => {
  const timing = { beatDur: 1 / 3 };
  const tempoMapTiming: EvalTiming = { beatDur: 1 / 3, tempoMap: [{ start: 0, bpm: 180 }, { start: 7.25, bpm: 96, anchor: 7.3 }, { start: 31.5, bpm: 174.5 }] };
  /** bends of each sign on rises and on falls, then a straight stretch: every bend sweeps most of 0…1, so even τ = ±0.0005 lies more than the target off straight */
  const bent = (tau: number): KfPoint[] => [[0, 0.1, `bend:${tau}`], [24, 0.95, `bend:${-tau}`], [48, 0.05, `bend:${tau}`], [96, 0.9, `bend:${-tau}`], [140, 0.02, 'linear'], [200, 0.6]];
  const straight = (keys: KfPoint[]): KfPoint[] => keys.map((k) => (k[2]?.startsWith('bend:') ? [k[0], k[1], 'linear'] : k));
  const BAKE = { durationSeconds: D, errorTarget: 1e-4 };
  const TAUS = [0.35, -0.35, 0.73, -0.12, 1, -1, 0.9996, -0.9996, 0.002, -0.002, 0.0005, -0.0005];

  for (const tau of TAUS) {
    it(`τ = ${tau}: the model is playback, and the bake holds the target as written and after a Save — judged by brute force against playback`, () => {
      const tr = lane(bent(tau));
      const model = buildLaneModel(tr, timing, [], D);
      expect(model.modes).toEqual(['bend', 'bend', 'bend', 'bend', 'linear']);
      expect(model.pieces.filter((p): p is Cubic => p.kind === 'cubic' && p.mode === 'bend').map((p) => p.tau)).toEqual([tau, -tau, tau, -tau]);
      expect(verifyLaneModel(model, tr, timing, []).maxDifference).toBeLessThan(1e-12);
      let apart = 0;
      for (let t = 0; t <= D; t += 0.0131) apart = Math.max(apart, Math.abs(evalModel(model, t) - evaluateScalar(tr, timing, [], t)));
      expect(apart).toBeLessThan(1e-12);
      const s = snap(tr);
      const b = bakeLane(s, 'a', BAKE);
      expect([b.maxErrorInitial <= 1e-4, b.maxErrorAfterOneSave <= 1e-4, b.modelMaxDifference < 1e-12, b.steps, b.timedChords]).toEqual([true, true, true, 0, 0]);
      const brute = bruteError(s, b.nativeKeys);
      expect(brute).toBeLessThanOrEqual(1e-4);
      expect(brute).toBeLessThanOrEqual(b.maxErrorInitial + 1e-9);                                     // the exact figure bounds the sampled one
      expect(bruteError(s, savedKeys(b.nativeKeys))).toBeLessThanOrEqual(1e-4);
      // the curve really went out: the same lane drawn straight misses this one by more than the target
      const flat = bakeLane(snap(lane(straight(bent(tau)))), 'a', BAKE);
      expect(bruteError(s, flat.nativeKeys)).toBeGreaterThan(1e-4);
    });
  }

  it('τ = ±1 IS ease-out / ease-in, bit for bit, and a τ past ±1 is clamped onto it: playback and the keys are the same', () => {
    const eased = (keys: KfPoint[]): KfPoint[] => keys.map((k) => (k[2]?.startsWith('bend:') ? [k[0], k[1], Number(k[2].slice(5)) > 0 ? 'easeout' : 'easein'] : k));
    const up = lane(eased(bent(1))), down = lane(eased(bent(-1)));
    const want = { up: bakeLane(snap(up), 'a', BAKE).nativeKeys, down: bakeLane(snap(down), 'a', BAKE).nativeKeys };
    expect([bendMode(1), bendMode(-1), bendMode(1.7)]).toEqual(['easeout', 'easein', 'easeout']);
    for (const tau of [1, -1, 1.7, -12]) {
      const tr = lane(bent(tau));
      const ref = tau > 0 ? up : down;
      for (let t = 0; t <= D; t += 0.0977) expect(evaluateScalar(tr, timing, [], t)).toBe(evaluateScalar(ref, timing, [], t));
      expect(bakeLane(snap(tr), 'a', BAKE).nativeKeys).toEqual(tau > 0 ? want.up : want.down);
    }
  });

  it('the slope chordError solves with IS the ease playback samples, for every curvature — the proof compares values only, so a drift here would pass the export 400× over its target', () => {
    // (measured with a slope drifted on purpose: every bake above still reported ≤ 1e-4 while playback was 0.04 away)
    const modes: [SegmentMode, number][] = [['linear', 0], ['smooth', 0], ['easein', 0], ['easeout', 0]];
    for (let i = -1000; i <= 1000; i += 7) modes.push(['bend', i / 1000]);
    for (const tau of [-1, -0.9995, -5e-4, 5e-4, 0.9995, 1]) modes.push(['bend', tau]);
    let worst = 0;
    for (const [mode, tau] of modes) {
      if (mode === 'bend' && Math.abs(tau) < 5e-4) continue;
      const [q2, q1, q0] = easeSlope(mode, tau);
      expect([easeUnit(mode, tau, 0), easeUnit(mode, tau, 1)]).toEqual([0, 1]);
      for (let u = 0.001; u < 1; u += 0.0123) {
        const h = 1e-5;
        const numeric = (easeUnit(mode, tau, u + h) - easeUnit(mode, tau, u - h)) / (2 * h);
        worst = Math.max(worst, Math.abs(q2 * u * u + q1 * u + q0 - numeric));
      }
    }
    expect(worst).toBeLessThan(1e-8);
  });

  it('chordError is EXACT on bend pieces: never under a brute-force maximum over 20 000 samples, and over it by round-off only — random chords, on and off the lane', () => {
    const r = rng(0x62656e64);
    const tempo: EvalTiming = { beatDur: 1 / 3, tempoMap: [{ start: 0, bpm: 180 }, { start: 5.3, bpm: 97, anchor: 5.3 }, { start: 11.9, bpm: 151.5 }, { start: 30.25, bpm: 122 }] };
    const moods: EvalMood[] = [{ weight: 0.7, mods: { 'name:block_a_opacity': { gain: 1.8, offset: -0.3, invert: false } } }, { weight: 1, mods: { 'name:block_a_opacity': { gain: 1.5, offset: 0.1, invert: true } } }];
    const cases: [number, EvalTiming, EvalMood[]][] = [[0.35, timing, []], [-0.62, timing, []], [1, timing, []], [-1, timing, []], [0.0005, timing, []], [-0.0005, timing, []], [-0.9996, timing, []], [0.41, tempo, []], [-0.27, tempo, moods], [0.88, timing, moods]];
    let chords = 0, over = 0;
    for (const [tau, tm, md] of cases) {
      const model = buildLaneModel(lane(bent(tau)), tm, md, D);
      expect(model.pieces.some((p) => p.kind === 'cubic' && p.mode === 'bend')).toBe(true);
      for (let c = 0; c < 24; c++) {
        const tL = r() * 70;
        const tR = Math.min(D, tL + [1e-4, 0.01, 0.3, 2, 8, 30, 70][Math.floor(r() * 7)] * (0.5 + r()));
        const on = r() < 0.5;
        const yL = evalModel(model, tL) + (on ? 0 : (r() - 0.5) * 0.1);
        const yR = evalModel(model, tR) + (on ? 0 : (r() - 0.5) * 0.1);
        const exact = chordError(model, tL, yL, tR, yR);
        const brute = bruteChord(model, tL, yL, tR, yR);
        expect(exact, `τ ${tau}: chord ${tL} → ${tR}`).toBeGreaterThanOrEqual(brute - 1e-12);
        over = Math.max(over, exact - brute);
        chords++;
      }
    }
    expect(chords).toBe(cases.length * 24);
    expect(over).toBeLessThan(1e-12);
  }, 20000);

  it('a bend across several tempo ranges: every change inside it is a piece boundary, each piece the same bend at its own tempo, and model, chords and bake are playback', () => {
    const tm: EvalTiming = { beatDur: 0.5, tempoMap: [{ start: 0, bpm: 120 }, { start: 4.1, bpm: 87.5, anchor: 4.1 }, { start: 6.35, bpm: 176 }, { start: 9.02, bpm: 142.25, anchor: 2 }, { start: 13.7, bpm: 99 }] };
    const keys: KfPoint[] = [[2, 0.05, 'bend:0.55'], [40, 0.95, 'bend:-0.8'], [70, 0.1, 'bend:0.0007'], [100, 0.85]];
    const tr = lane(keys);
    const model = buildLaneModel(tr, tm, [], D);
    const ta = beatToSeconds(tm, 2), tb = beatToSeconds(tm, 40);
    expect([ta < 4.1, tb > 13.7]).toEqual([true, true]);                                          // the first bend spans all four changes
    for (const change of [4.1, 6.35, 9.02, 13.7]) expect(model.breaks).toContain(change);
    const inside = model.pieces.filter((p) => p.t0 >= ta - 1e-12 && p.t1 <= tb + 1e-12);
    expect(inside).toHaveLength(5);
    expect(inside.every((p) => p.kind === 'cubic' && p.mode === 'bend' && p.tau === 0.55)).toBe(true);
    expect(new Set(inside.map((p) => (p as Cubic).k)).size).toBe(5);                              // each at its own range's tempo
    expect(verifyLaneModel(model, tr, tm, []).maxDifference).toBeLessThan(1e-12);
    let apart = 0;
    for (let t = 0; t <= 40; t += 0.00311) apart = Math.max(apart, Math.abs(evalModel(model, t) - evaluateScalar(tr, tm, [], t)));
    expect(apart).toBeLessThan(1e-12);
    for (const [tL, tR] of [[3, 15], [4, 4.2], [6.3, 9.1], [0, 25], [13.69, 13.71], [ta, tb]]) {
      const yL = evalModel(model, tL), yR = evalModel(model, tR);
      const exact = chordError(model, tL, yL, tR, yR), brute = bruteChord(model, tL, yL, tR, yR);
      expect(exact).toBeGreaterThanOrEqual(brute - 1e-12);
      expect(exact - brute).toBeLessThan(1e-12);
    }
    const s = snap(tr, { timing: tm });
    const b = bakeLane(s, 'a', BAKE);
    expect([b.maxErrorInitial <= 1e-4, b.maxErrorAfterOneSave <= 1e-4]).toEqual([true, true]);
    expect(bruteError(s, b.nativeKeys)).toBeLessThanOrEqual(1e-4);
    expect(bruteError(s, savedKeys(b.nativeKeys))).toBeLessThanOrEqual(1e-4);
  });

  it('a mood stack whose kinks are crossed INSIDE bends: each crossing is a piece boundary, where playback itself crosses it, and the lane is playback on both sides', () => {
    const moods: EvalMood[] = [
      { weight: 0.6, mods: { 'name:block_a_opacity': { gain: 2.2, offset: -0.4, invert: false } } },    // clamps at both ends
      { weight: 1, mods: { 'name:block_a_opacity': { gain: 1.5, offset: 0.1, invert: true } } },         // inverted, clamps
      { weight: 0.5, mods: { 'name:block_a_opacity': { gain: 0, offset: 0.3, invert: false } } },        // a constant target
    ];
    const keys: KfPoint[] = [[0, 0.02, 'bend:0.8'], [30, 0.98, 'bend:-0.45'], [60, 0.01, 'bend:0.0006'], [90, 0.99, 'bend:-1'], [120, 0.03]];
    const tr = lane(keys);
    const kinks = moodMap(moodKeyOf(tr), moods).slice(1).map((m) => m.from);
    expect(kinks.length).toBeGreaterThanOrEqual(2);
    expect(kinks.every((kv) => kv > 0.03 && kv < 0.98)).toBe(true);                               // so every bend crosses every kink
    const model = buildLaneModel(tr, timing, moods, D);
    expect(model.modes).toEqual(['bend', 'bend', 'bend', 'bend']);
    // independent of the baker: where the lane BEFORE the moods crosses each kink value, bisected on playback's own sampleKeys
    const raw = (t: number) => sampleKeys(tr.keys, secondsToBeat(timing, t), tr.smooth);
    let crossings = 0;
    for (let i = 0; i + 1 < keys.length; i++) {
      const rising = keys[i + 1][1] > keys[i][1];
      for (const kv of kinks) {
        let lo = beatToSeconds(timing, keys[i][0]), hi = beatToSeconds(timing, keys[i + 1][0]);
        for (let it = 0; it < 200; it++) { const mid = (lo + hi) / 2; if (mid <= lo || mid >= hi) break; if ((raw(mid) < kv) === rising) lo = mid; else hi = mid; }
        const at = (lo + hi) / 2;
        const nearest = model.breaks.reduce((best, x) => (Math.abs(x - at) < Math.abs(best - at) ? x : best), Infinity);
        expect(Math.abs(nearest - at), `kink ${kv} in bend ${i}`).toBeLessThan(1e-9);
        // on both sides of it the model is playback — the kink is a corner of the lane, not a place the model guesses
        for (const d of [-1e-6, -1e-8, 1e-8, 1e-6]) expect(Math.abs(evalModel(model, at + d) - evaluateScalar(tr, timing, moods, at + d))).toBeLessThan(1e-12);
        crossings++;
      }
    }
    expect(crossings).toBe(kinks.length * 4);
    expect(verifyLaneModel(model, tr, timing, moods).maxDifference).toBeLessThan(1e-12);
    const s = snap(tr, { moods });
    const b = bakeLane(s, 'a', BAKE);
    expect([b.maxErrorInitial <= 1e-4, b.maxErrorAfterOneSave <= 1e-4]).toEqual([true, true]);
    expect(bruteError(s, b.nativeKeys)).toBeLessThanOrEqual(1e-4);
    expect(bruteError(s, savedKeys(b.nativeKeys))).toBeLessThanOrEqual(1e-4);
  });

  it('a choice lane on bends switches once per band edge crossed, where playback crosses it — against a brute-force scan of evaluateScalar', () => {
    const keys: KfPoint[] = [[0, 0.02, 'bend:0.7'], [30, 0.97, 'bend:-0.9'], [60, 0.1, 'bend:0.0008'], [75, 0.61, 'bend:-0.3'], [120, 0.3, 'stepped'], [135, 0.9, 'bend:1'], [150, 0.45]];
    /** independent of the baker: step through playback, and bisect every change of band down to the picosecond */
    const scan = (s: EvalSnapshot, count: number) => {
      const band = (t: number) => choiceBand(evaluateScalar(s.tracks[0], s.timing, s.moods, t), count);
      const out = [{ seconds: 0, band: band(0) }];
      const h = 0.003;
      for (let t = 0; t + h < D; t += h) {
        const b0 = band(t);
        if (band(t + h) === b0) continue;
        let lo = t, hi = t + h;
        for (let i = 0; i < 100 && hi - lo > 1e-12; i++) { const mid = (lo + hi) / 2; if (band(mid) === b0) lo = mid; else hi = mid; }
        out.push({ seconds: hi, band: band(hi) });
      }
      return out;
    };
    let switches = 0;
    for (const tm of [timing, tempoMapTiming] as EvalTiming[]) {
      const s = snap(lane(keys), { timing: tm });
      for (const count of [2, 3, 5, 7]) {
        const c = bakeChoiceLane(s, 'a', D, count);
        const want = scan(s, count);
        expect(c.switches.map((x) => x.band), `${count} choices, ${tm.tempoMap ? 'tempo map' : 'constant tempo'}`).toEqual(want.map((x) => x.band));
        for (let i = 0; i < want.length; i++) expect(Math.abs(c.switches[i].seconds - want[i].seconds), `switch ${i} of ${count}`).toBeLessThan(1e-5);
        switches += c.switches.length;
      }
    }
    expect(switches).toBeGreaterThan(60);
  });

  it('a mode that is not a bend — bend:NaN, empty, not a number, under BEND_MIN, a number instead of a string — is LINEAR to playback, and bakes exactly as linear', () => {
    const base: KfPoint[] = [[0, 0.1], [20, 0.9], [45, 0.2], [80, 0.75], [120, 0.3]];
    const withMode = (m: unknown): KfPoint[] => base.map((k, i) => (i < base.length - 1 ? ([k[0], k[1], m] as unknown as KfPoint) : k));
    const ref = lane(withMode('linear'));
    const want = bakeLane(snap(ref), 'a', BAKE);
    for (const m of ['bend:NaN', 'bend:', 'bend: ', 'bend:abc', 'bend:0x', 'bend:Infinity', 'bend:-Infinity', 'bend:0.0004', 'bend:-0.0004999', 'bend:-0.000', 'bend:1e-4', 'bend', 'BEND:0.5', 'curve:0.5', 0.35, -1, 7]) {
      const tr = lane(withMode(m));                                                                  // a SMOOTH track: the mode is not the track's default either
      for (let t = 0; t <= 45; t += 0.0731) expect(evaluateScalar(tr, timing, [], t), `${String(m)} at ${t}`).toBe(evaluateScalar(ref, timing, [], t));
      const b = bakeLane(snap(tr), 'a', BAKE);
      expect(b.modes, String(m)).toEqual(['linear', 'linear', 'linear', 'linear']);
      expect(b.nativeKeys, String(m)).toEqual(want.nativeKeys);
    }
    // a key with no mode at all — undefined, JSON's null, an empty string, 0 — is the track's default, to playback and to the export alike
    const smoothRef = bakeLane(snap(lane(withMode('smooth'))), 'a', BAKE);
    for (const m of [undefined, null, '', 0]) {
      expect(bakeLane(snap(lane(withMode(m))), 'a', BAKE).nativeKeys, String(m)).toEqual(smoothRef.nativeKeys);
      expect(bakeLane(snap(lane(withMode(m), { smooth: false })), 'a', BAKE).nativeKeys, String(m)).toEqual(want.nativeKeys);
    }
  });

  it('a model broken by hand is refused, never passed: a NaN anywhere in a bend piece, the bend read as straight, the curvature off by a hundredth', () => {
    const tr = lane(bent(0.35));
    const model = buildLaneModel(tr, timing, [], D);
    expect(verifyLaneModel(model, tr, timing, []).maxDifference).toBeLessThan(1e-12);               // the model as built passes …
    const at = model.pieces.findIndex((p) => p.kind === 'cubic' && p.mode === 'bend');
    const broken = (patch: Record<string, unknown>, i = at, m = model): LaneModel => ({ ...m, pieces: m.pieces.map((p, j) => (j === i ? ({ ...p, ...patch } as LanePiece) : p)) });
    const refused = (m: LaneModel, t: EvalTrack = tr) => {
      let caught: unknown;
      try { verifyLaneModel(m, t, timing, []); } catch (e) { caught = e; }
      expect(caught).toBeInstanceOf(BakeError);
      expect((caught as BakeError).code).toBe('UNSUPPORTED_EVALUATOR');
      expect((caught as BakeError).message).toMatch(/differs from playback/);
    };
    for (const field of ['tau', 'alpha', 'beta', 'v0', 'delta', 'B', 'r', 'k', 'b0', 'den']) refused(broken({ [field]: Number.NaN }));
    refused(broken({ value: Number.NaN }, model.pieces.length - 1));                                 // the held tail after the last key
    refused(broken({ tau: 0 }));                                                                     // the bend dropped
    refused(broken({ mode: 'linear' }));
    refused(broken({ tau: 0.34 }));
    refused(broken({ tau: -0.35 }));                                                                 // mirrored
    // a bend a hair off straight, read as straight: still more than the proof lets through
    const tiny = lane(bent(0.0005));
    const mt = buildLaneModel(tiny, timing, [], D);
    expect(verifyLaneModel(mt, tiny, timing, []).maxDifference).toBeLessThan(1e-12);
    refused(broken({ tau: 0 }, mt.pieces.findIndex((p) => p.kind === 'cubic' && p.mode === 'bend'), mt), tiny);
  });

  it('… and through the whole export: an evaluator whose ease gives NaN for a bend is refused by bakeLane and bakeChoiceLane, while a lane without a bend still bakes', async () => {
    vi.resetModules();
    vi.doMock('./parameterEvaluation', async (importOriginal) => {
      const real = await importOriginal<typeof import('./parameterEvaluation')>();
      return { ...real, easeUnit: (mode: Parameters<typeof real.easeUnit>[0], tau: number, u: number) => (mode === 'bend' ? Number.NaN : real.easeUnit(mode, tau, u)) };
    });
    try {
      const patched = await import('./lightactBake');
      const s = snap(lane(bent(0.35)));
      expect(() => patched.bakeLane(s, 'a', BAKE)).toThrow(/differs from playback by Infinity/);
      expect(() => patched.bakeChoiceLane(s, 'a', D, 3)).toThrow(/differs from playback/);
      expect(patched.bakeLane(snap(lane(straight(bent(0.35)))), 'a', BAKE).maxErrorAfterOneSave).toBeLessThanOrEqual(1e-4);
    } finally {
      vi.doUnmock('./parameterEvaluation');
      vi.resetModules();
    }
  });
});

// ---------- the export preview's side of the baker [0.25.0] ----------

describe('bakeLaneDetailed and the refusal times the export preview jumps to [0.25.0]', () => {
  const timing = { beatDur: 1 / 3 };
  const fixtures: [string, EvalSnapshot][] = [
    ['eased, tempo map, moods', snap(lane([[0, 0.001], [6, 0.999], [6.129, 0.001], [24, 0.5, 'easeout'], [24.129, 0.999, 'easein'], [96, 0.25, 'linear'], [180, 0.75], [318, 0.001]]), { timing: { beatDur: 1 / 3, tempoMap: [{ start: 0, bpm: 180 }, { start: 40, bpm: 176 }] }, moods: [{ weight: 0.5, mods: { 'name:block_a_opacity': { gain: 1.6, offset: -0.2, invert: false } } }] })],
    ['STEPPED jumps', snap(lane([[0, 0.2, 'stepped'], [12, 0.9, 'stepped'], [24, 0.35, 'stepped'], [36, 0.35, 'stepped'], [48, 1, 'stepped'], [60, 0]]), { timing })],
    ['four keys on one beat', snap(lane([[200, 0.1], [208.749, 0.108], [208.814, 0.174], [208.814, 0.116], [208.814, 0.116], [208.814, 0], [209.314, 1], [230, 0.4]]), { timing: { beatDur: 60 / 144 } })],
    ['bends', snap(lane([[0, 0.1, 'bend:0.35'], [24, 0.95, 'bend:-0.35'], [48, 0.05, 'bend:0.9'], [96, 0.9, 'bend:-0.9'], [140, 0.02, 'linear'], [200, 0.6]]), { timing })],
    ['a keyless lane on its constant', snap(lane([]), { groups: [{ id: 'g', label: 'cut', kind: 'float', components: [{ id: 'pc', label: '', trackId: 'a', constantValue: 0.42 }] }] })],
    ['past the layer\'s end', snap(lane([[0, 0.2], [300, 0.2], [400, 0.9, 'stepped'], [500, 0.1]]), { timing })],
  ];

  for (const [name, s] of fixtures) {
    it(`bakeLane IS bakeLaneDetailed().baked — ${name}`, () => {
      const o = { durationSeconds: D, errorTarget: 1e-4 };
      const detailed = bakeLaneDetailed(s, 'a', o);
      expect(bakeLane(s, 'a', o)).toEqual(detailed.baked);
      // the model it hands back is the one the bake was made from
      expect(detailed.model).toEqual(buildLaneModel(s.tracks[0], s.timing, s.moods, D, s.groups[0]?.components[0]?.constantValue));
      expect(detailed.model.mergedAt).toHaveLength(detailed.baked.mergedJumps);
    });
  }

  it('each merged jump is recorded where it was: mergedAt holds the times of the jumps that went out as part of the next', () => {
    const t = { beatDur: 60 / 144 };
    // two cuts at one instant (keys stacked on a beat), and a STEPPED value held for less than the ramp (0.001 beat = 0.4 ms)
    const m = buildLaneModel(lane([[200, 0.1], [208.814, 0.174], [208.814, 0.116], [208.814, 0], [209.314, 1], [219, 0.5, 'stepped'], [220, 1, 'stepped'], [220.001, 0.2, 'stepped'], [221, 0.9]]), t, [], D);
    expect(m.mergedJumps).toBe(2);
    expect(m.mergedAt.map((x) => +x.toFixed(6))).toEqual([208.814 * t.beatDur, 220 * t.beatDur].map((x) => +x.toFixed(6)));
    expect(buildLaneModel(lane([[0, 0.2], [60, 0.9]]), timing, [], D).mergedAt).toEqual([]);
    expect(buildLaneModel(lane([]), timing, [], D).mergedAt).toEqual([]);
  });

  /** The refusal, with its code, its exact words and where it is. */
  const caught = (fn: () => unknown): BakeError => { try { fn(); } catch (e) { return e as BakeError; } throw new Error('nothing was refused'); };

  it('keys out of order and out of range are refused AT their beat, in seconds on the lane\'s own tempo map — the words unchanged', () => {
    const t = { beatDur: 1 / 3, tempoMap: [{ start: 0, bpm: 180 }, { start: 2, bpm: 90 }] };
    const order = caught(() => buildLaneModel(lane([[8, 0.2], [4, 0.9]]), t, [], D));
    expect([order.code, order.message, order.trackId]).toEqual(['INVALID_KEYS', 'block_a_opacity: its keys are not in time order (beat 4) — re-sort or re-enter them', 'a']);
    expect(order.atSeconds).toBe(beatToSeconds(t, 4));
    expect(order.atSeconds).toBeCloseTo(4 / 3, 12);                                        // 180 BPM up to the change at 2 s (beat 6)
    const range = caught(() => buildLaneModel(lane([[0, 0.2], [8, 1.2]]), t, [], D));
    expect([range.code, range.message]).toEqual(['INVALID_KEYS', 'block_a_opacity: the key at beat 8 is 1.2, outside 0…1']);
    expect(range.atSeconds).toBe(beatToSeconds(t, 8));
    expect(range.atSeconds).toBeCloseTo(2 + 2 / 1.5, 12);                                  // two beats past the change, at 90 BPM
    // a key that is not a number has no time: nothing is claimed
    expect(caught(() => buildLaneModel(lane([[0, 0.2], [8, Number.NaN]]), t, [], D)).atSeconds).toBeUndefined();
  });

  it('a lane that needs more keys than the limit is refused where the halving ran out, inside the layer — the words unchanged', () => {
    const e = caught(() => bakeLane(snap(lane([[0, 0], [60, 1], [120, 0.2]])), 'a', { durationSeconds: D, errorTarget: 1e-5, maxPointsPerLane: 50 }));
    expect([e.code, e.message]).toEqual(['RESOURCE_LIMIT', 'block_a_opacity: more than 50 keys would be needed — raise the error target or simplify the lane']);
    expect(e.atSeconds).toBeGreaterThanOrEqual(0);
    expect(e.atSeconds).toBeLessThan(D);
  });

  it('a step that did not come out as one ramp is refused AT the step', () => {
    const m = buildLaneModel(lane([[0, 0.2, 'stepped'], [12, 0.9, 'stepped'], [60, 0.9]]), timing, [], D);
    const e = caught(() => auditSteps(m, [[0, 0.2, 4294967294, 1], [1, 0.9, 4294967294, 0]], D));
    expect([e.code, e.message]).toEqual(['FIDELITY_LIMIT', `block_a_opacity: the step at ${(4).toFixed(4)} s did not come out as one ramp between its two values — please report this lane`]);
    expect(e.atSeconds).toBe(m.steps[0].at);
    expect(e.atSeconds).toBeCloseTo(4, 9);
  });

  it('two native keys on one time are refused at that time', () => {
    const m = buildLaneModel(lane([[0, 0.2], [60, 0.9]]), timing, [], D);
    const e = caught(() => auditKeys(m, [[0, 0.2, 4294967294, 1], [0.5, 0.5, 4294967294, 1], [0.5, 0.6, 4294967294, 1], [1, 0.9, 4294967294, 0]], D));
    expect([e.code, e.message]).toEqual(['TIME_QUANTIZATION_COLLISION', `block_a_opacity: two keys land on the same native time (${(0.5 * D).toFixed(5)} s)`]);
    expect(e.atSeconds).toBe(0.5 * D);
  });

  it('two switches of a numbered choice too close for LightAct\'s grid are refused at the switch', () => {
    const x = serializeCoordinate(10 / D);
    const baked: BakedChoice = { trackId: 'a', name: 'Blend', switches: [{ seconds: 0, band: 0 }, { seconds: x * D, band: 1 }, { seconds: (x + ENUM_GAP / 4) * D, band: 0 }], nativeTimes: [0, x, float32(x + ENUM_GAP / 4)], sourceKeyCount: 3 };
    const e = caught(() => enumNativeKeys(baked, [0, 5], 0, 20));
    expect([e.code, e.message]).toEqual(['TIME_QUANTIZATION_COLLISION', `Blend: two switches land too close on LightAct's time grid (${baked.switches[2].seconds.toFixed(5)} s) — move them apart`]);
    expect(e.atSeconds).toBe(baked.switches[2].seconds);
  });

  it('what has no place in the layer claims none: an unknown lane, a bad duration, a failed last attempt', () => {
    const s = snap(lane([[0, 0], [60, 1]]));
    expect(caught(() => bakeLane(s, 'nope', { durationSeconds: D, errorTarget: 1e-4 })).atSeconds).toBeUndefined();
    expect(caught(() => bakeLane(s, 'a', { durationSeconds: 109.565, errorTarget: 1e-4 })).atSeconds).toBeUndefined();
    const last = caught(() => bakeLane(s, 'a', { durationSeconds: D, errorTarget: 1e-4, maxAttempts: 0 }));
    expect([last.code, last.message, last.atSeconds]).toEqual(['FIDELITY_LIMIT', 'block_a_opacity: after one native Save the error stays at Infinity, over the target 1.0e-4 — raise the error target or soften the steepest ramp', undefined]);
  });
});
