import { describe, expect, it } from 'vitest';
import { bakeEach, type BakeEachJob, type BakeEachOutcome } from './lightactBakeEach';
import { bakeChoiceLane, bakeLane, buildLaneModel, choiceNativeKeys, enumNativeKeys, float32 } from './lightactBake';
import { EVALUATOR_VERSION, type EvalSnapshot, type EvalTrack } from './parameterEvaluation';
import type { KfPoint } from './state';

const D = float32(109.56666564941406);
const timing = { beatDur: 1 / 3 };
const track = (id: string, keys: KfPoint[], o: Partial<EvalTrack> = {}): EvalTrack => ({ id, name: id, smooth: true, keys, ...o });
const snapshot: EvalSnapshot = {
  evaluatorVersion: EVALUATOR_VERSION, songId: 's', songTitle: 'Song', durationSeconds: D, timing, capturedAt: '', moods: [], groups: [],
  tracks: [
    track('ease', [[0, 0.1], [60, 0.9, 'easeout'], [120, 0.2]]),
    track('dense', [[0, 0], [60, 1], [120, 0.2]]),
    // stepped jumps, two of them closer than the ramp (a value held 0.001 beat = 0.3 ms): one merged jump
    track('steps', [[0, 0.2, 'stepped'], [12, 0.9, 'stepped'], [24, 0.35, 'stepped'], [24.001, 0.8, 'stepped'], [48, 1, 'stepped'], [60, 0]]),
    track('choice', [[0, 0, 'stepped'], [30, 1, 'stepped'], [60, 0.5, 'stepped'], [90, 0.5]]),
    // a cut drawn as a ramp of 0.0001 beat (33 µs) crosses three band edges ~8 µs apart: fewer than a numbered choice's two keys need
    track('tight', [[0, 0, 'linear'], [30, 0, 'linear'], [30.0001, 1, 'linear'], [60, 1]]),
  ],
};
const value = (id: string, trackId: string, o: Partial<Extract<BakeEachJob, { kind: 'value' }>['options']> = {}): BakeEachJob => ({ id, kind: 'value', trackId, options: { durationSeconds: D, errorTarget: 1e-4, ...o } });

describe('bakeEach — the export preview\'s bake, lane by lane [0.25.0]', () => {
  const jobs: BakeEachJob[] = [
    value('v1', 'ease'),
    value('resource', 'dense', { errorTarget: 1e-5, maxPointsPerLane: 50 }),                  // RESOURCE_LIMIT, mid-work
    { id: 'c1', kind: 'choice', trackId: 'choice', durationSeconds: D, count: 3, entries: { ids: [3702, 5614, 7569] } },
    value('fidelity', 'ease', { maxAttempts: 0 }),                                              // FIDELITY_LIMIT: no attempt may pass
    { id: 'enum', kind: 'choice', trackId: 'tight', durationSeconds: D, count: 4, entries: { ids: [0, 5, 10, 17], enumRange: { min: 0, max: 20 } } },
    value('gone', 'nobody'),                                                                    // not in the snapshot
    value('v2', 'steps'),
    { id: 'c2', kind: 'choice', trackId: 'choice', durationSeconds: D, count: 3, entries: { ids: [0, 17, 8], enumRange: { min: 0, max: 20 } } },
    { id: 'c3', kind: 'choice', trackId: 'choice', durationSeconds: D, count: 3 },
    { id: 'c4', kind: 'choice', trackId: 'choice', durationSeconds: D, count: 3, entries: { ids: [], enumRange: { min: 0, max: 20 } } },
  ];
  const progress: [number, number, string][] = [];
  const out = bakeEach({ type: 'bakeEach', snapshot, jobs }, (done, total, id) => progress.push([done, total, id]));
  const of = (id: string) => out.find((o) => o.id === id)!;
  const ok = <K extends 'value' | 'choice'>(id: string, kind: K) => { const o = of(id); if (!o.ok || o.kind !== kind) throw new Error(`${id} is not an ok ${kind}`); return o as Extract<BakeEachOutcome, { ok: true; kind: K }>; };

  it('answers EVERY job, in order, with refused lanes in the middle — and says so after each one', () => {
    expect(out.map((o) => o.id)).toEqual(jobs.map((j) => j.id));
    expect(out.map((o) => (o.ok ? 'ok' : o.code))).toEqual(['ok', 'RESOURCE_LIMIT', 'ok', 'FIDELITY_LIMIT', 'ok', 'INVALID_REQUEST', 'ok', 'ok', 'ok', 'ok']);
    expect(progress).toEqual(jobs.map((j, i) => [i + 1, jobs.length, j.id]));
  });

  it('a refusal carries the baker\'s own code and words, and where in the layer it stopped', () => {
    const r = of('resource');
    expect(r).toMatchObject({ ok: false, code: 'RESOURCE_LIMIT', message: 'dense: more than 50 keys would be needed — raise the error target or simplify the lane' });
    const at = (r as { atSeconds?: number }).atSeconds!;
    expect(at).toBeGreaterThanOrEqual(0);
    expect(at).toBeLessThan(D);
    expect(of('fidelity')).toMatchObject({ ok: false, code: 'FIDELITY_LIMIT', message: expect.stringMatching(/^ease: after one native Save the error stays at Infinity/) });
    expect(of('gone')).toMatchObject({ ok: false, code: 'INVALID_REQUEST', message: 'the lane nobody is not in the snapshot' });
    // what has no place in the layer claims none
    expect('atSeconds' in of('fidelity')).toBe(false);
    for (const o of out) if (!o.ok && o.atSeconds !== undefined) { expect(o.atSeconds).toBeGreaterThanOrEqual(0); expect(o.atSeconds).toBeLessThanOrEqual(D); }
  });

  it('a value lane: every number of the export\'s bake, and its native key times in seconds, strictly increasing', () => {
    for (const [id, trackId] of [['v1', 'ease'], ['v2', 'steps']] as const) {
      const o = ok(id, 'value');
      const baked = bakeLane(snapshot, trackId, { durationSeconds: D, errorTarget: 1e-4 });
      const { packageKeys: _p, nativeKeys, trackId: _t, ...numbers } = baked;
      expect(o.summary).toEqual({ ...numbers, stepWindows: expect.any(Array), mergedAt: expect.any(Array) });
      expect(o.ticks).toBeInstanceOf(Float64Array);
      expect(o.ticks.length).toBe(o.summary.nativeKeyCount);
      expect(Array.from(o.ticks)).toEqual(nativeKeys.map((k) => k[0] * D));
      for (let i = 1; i < o.ticks.length; i++) expect(o.ticks[i]).toBeGreaterThan(o.ticks[i - 1]);
      expect(o.ticks[0]).toBe(0);
      expect(o.ticks[o.ticks.length - 1]).toBe(D);
      expect(o.summary.mergedAt).toHaveLength(o.summary.mergedJumps);
      expect(o.summary.stepWindows).toHaveLength(o.summary.steps);
    }
    const steps = ok('v2', 'value').summary;
    expect([steps.steps, steps.mergedJumps]).toEqual([4, 1]);                                  // five jumps, the two 0.3 ms apart went out as one
    const model = buildLaneModel(snapshot.tracks[2], timing, [], D);
    expect(steps.stepWindows).toEqual(model.steps);
    expect(steps.mergedAt).toEqual(model.mergedAt);
    expect(steps.mergedAt[0]).toBeCloseTo(24 / 3, 9);
  });

  it('a CHOICE lane: its switches, and — with the control\'s real entries — the helper\'s own tuples counted', () => {
    const choice = bakeChoiceLane(snapshot, 'choice', D, 3);
    const c1 = ok('c1', 'choice');
    expect(c1.switches).toEqual(choice.switches);
    expect([c1.nativeKeys, c1.nativeExact]).toEqual([choiceNativeKeys(choice, [3702, 5614, 7569]).length, true]);
    const c2 = ok('c2', 'choice');
    expect([c2.nativeKeys, c2.nativeExact, c2.enumError]).toEqual([enumNativeKeys(choice, [0, 17, 8], 0, 20).length, true, undefined]);
    // without the entries: the helper's rule, marked as an estimate
    expect([ok('c3', 'choice').nativeKeys, ok('c3', 'choice').nativeExact]).toEqual([choice.switches.length + 1, false]);
    expect([ok('c4', 'choice').nativeKeys, ok('c4', 'choice').nativeExact]).toEqual([2 * choice.switches.length, false]);
    expect(c1.nativeKeys).toBe(choice.switches.length + 1);
    expect(c2.nativeKeys).toBe(2 * choice.switches.length);
  });

  it('two switches of a numbered choice too close for LightAct\'s grid: the export refuses the row — enumError, with the time, and the switches still shown', () => {
    const e = ok('enum', 'choice');
    const choice = bakeChoiceLane(snapshot, 'tight', D, 4);
    expect(choice.switches.map((s) => s.band)).toEqual([0, 1, 2, 3]);
    expect(e.switches).toEqual(choice.switches);
    expect(() => enumNativeKeys(choice, [0, 5, 10, 17], 0, 20)).toThrow(/two switches land too close/);
    expect(choiceNativeKeys(choice, [1, 2, 3, 4])).toHaveLength(5);                              // an object control takes them: one key per switch
    expect(e.enumError).toMatchObject({ code: 'TIME_QUANTIZATION_COLLISION', message: expect.stringMatching(/^tight: two switches land too close on LightAct's time grid/) });
    expect(e.enumError!.atSeconds).toBeGreaterThan(10);
    expect(e.enumError!.atSeconds).toBeLessThan(10.0001);
    expect(e.enumError!.atSeconds).toBe(choice.switches[2].seconds);
    expect([e.nativeKeys, e.nativeExact]).toEqual([2 * choice.switches.length, false]);
  });
});
