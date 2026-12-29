/**
 * The export preview's bake [0.25.0]: many lanes of one song, each against the layer it goes to, in ONE request — and a
 * refusal is an outcome like any other, so one lane that cannot go out never hides what the others would be. EXPORT
 * stops at the first refusal because it must write all or nothing; the preview's job is to say, lane by lane, what an
 * export would do, and where it would stop (`atSeconds`).
 *
 * What it bakes is what the export bakes: a value lane goes through bakeLaneDetailed (bakeLane is its `.baked`), a
 * CHOICE lane through bakeChoiceLane and — with the control's real entries — the very tuples the helper writes
 * (choiceNativeKeys, or enumNativeKeys for a numbered choice), so the counts are the export's, not a guess. Only what
 * the lane shows comes back: the numbers, the native key TIMES (a Float64Array the worker hands over without a copy),
 * the step windows and the merged jumps. Key arrays stay here.
 *
 * Pure, and part of the bake worker's closure (lightactBake.worker.ts): imports only the baker, the evaluator's types
 * and nothing that reaches a store, the DOM or `E`.
 */
import { bakeChoiceLane, bakeLaneDetailed, BakeError, choiceNativeKeys, enumNativeKeys, type BakeOptions, type ChoiceSwitch } from './lightactBake';
import type { EvalSnapshot, SegmentMode } from './parameterEvaluation';

export type BakeEachJob =
  | { id: string; kind: 'value'; trackId: string; options: BakeOptions }
  | { id: string; kind: 'choice'; trackId: string; durationSeconds: number; count: number; entries?: { ids: number[]; enumRange?: { min: number; max: number; menu?: boolean } } };
export interface BakeEachRequest { type: 'bakeEach'; snapshot: EvalSnapshot; jobs: BakeEachJob[] }
/** Every number of a BakedComponent — no key arrays — plus where the steps and the merged jumps are (seconds). */
export interface ValueSummary { name: string; sourceKeyCount: number; nativeKeyCount: number; modes: SegmentMode[]; tolerance: number; maxErrorInitial: number; maxErrorAfterOneSave: number; modelSamples: number; modelMaxDifference: number; attempts: number; constant: boolean; steps: number; stepRampSeconds: number; maxStepArrivalError: number; timedChords: number; timingSeconds: number; keysAfterEnd: number; mergedJumps: number; stepWindows: { t0: number; t1: number; at: number }[]; mergedAt: number[] }
export type BakeEachOutcome =
  | { id: string; ok: true; kind: 'value'; summary: ValueSummary; ticks: Float64Array }
  | { id: string; ok: true; kind: 'choice'; switches: ChoiceSwitch[]; nativeKeys: number; nativeExact: boolean; enumError?: { code: string; message: string; atSeconds?: number } }
  | { id: string; ok: false; code: string; message: string; atSeconds?: number };

/** A refusal as an outcome: the baker's own code, message and time — anything else is the baker's bug, said as INTERNAL. */
function refused(id: string, e: unknown): BakeEachOutcome {
  if (e instanceof BakeError) return { id, ok: false, code: e.code, message: e.message, ...(e.atSeconds !== undefined ? { atSeconds: e.atSeconds } : {}) };
  return { id, ok: false, code: 'INTERNAL', message: e instanceof Error ? e.message : String(e) };
}

function valueJob(snapshot: EvalSnapshot, job: Extract<BakeEachJob, { kind: 'value' }>): BakeEachOutcome {
  const { baked: b, model } = bakeLaneDetailed(snapshot, job.trackId, job.options);
  const D = job.options.durationSeconds;
  const ticks = new Float64Array(b.nativeKeys.length);
  for (let i = 0; i < b.nativeKeys.length; i++) ticks[i] = b.nativeKeys[i][0] * D;
  const summary: ValueSummary = {
    name: b.name, sourceKeyCount: b.sourceKeyCount, nativeKeyCount: b.nativeKeyCount, modes: b.modes, tolerance: b.tolerance,
    maxErrorInitial: b.maxErrorInitial, maxErrorAfterOneSave: b.maxErrorAfterOneSave, modelSamples: b.modelSamples, modelMaxDifference: b.modelMaxDifference,
    attempts: b.attempts, constant: b.constant, steps: b.steps, stepRampSeconds: b.stepRampSeconds, maxStepArrivalError: b.maxStepArrivalError,
    timedChords: b.timedChords, timingSeconds: b.timingSeconds, keysAfterEnd: b.keysAfterEnd, mergedJumps: b.mergedJumps,
    stepWindows: model.steps.map((s) => ({ t0: s.t0, t1: s.t1, at: s.at })), mergedAt: [...model.mergedAt],
  };
  return { id: job.id, ok: true, kind: 'value', summary, ticks };
}

function choiceJob(snapshot: EvalSnapshot, job: Extract<BakeEachJob, { kind: 'choice' }>): BakeEachOutcome {
  const choice = bakeChoiceLane(snapshot, job.trackId, job.durationSeconds, job.count);
  const S = choice.switches.length;
  const ids = job.entries?.ids ?? [];
  const range = job.entries?.enumRange;
  // without the control's entries the count is the helper's rule: an object's switches and LightAct's end key, or a
  // numbered choice's two keys per switch — an estimate, said as one
  if (!ids.length) return { id: job.id, ok: true, kind: 'choice', switches: choice.switches, nativeKeys: range ? 2 * S : S + 1, nativeExact: false };
  if (!range) return { id: job.id, ok: true, kind: 'choice', switches: choice.switches, nativeKeys: choiceNativeKeys(choice, ids).length, nativeExact: true };
  try {
    return { id: job.id, ok: true, kind: 'choice', switches: choice.switches, nativeKeys: enumNativeKeys(choice, ids, range.min, range.max, range.menu).length, nativeExact: true };
  } catch (e) {
    // two switches too close for LightAct's time grid: the export refuses this row — the switches still show where they are
    if (!(e instanceof BakeError)) throw e;
    return { id: job.id, ok: true, kind: 'choice', switches: choice.switches, nativeKeys: 2 * S, nativeExact: false, enumError: { code: e.code, message: e.message, ...(e.atSeconds !== undefined ? { atSeconds: e.atSeconds } : {}) } };
  }
}

/** Every job of the request, in order, each to an outcome; `onProgress` after each one. Never throws for a lane. */
export function bakeEach(req: BakeEachRequest, onProgress?: (done: number, total: number, id: string) => void): BakeEachOutcome[] {
  const out: BakeEachOutcome[] = [];
  const total = req.jobs.length;
  req.jobs.forEach((job, i) => {
    let outcome: BakeEachOutcome;
    try { outcome = job.kind === 'value' ? valueJob(req.snapshot, job) : choiceJob(req.snapshot, job); } catch (e) { outcome = refused(job.id, e); }
    out.push(outcome);
    onProgress?.(i + 1, total, job.id);
  });
  return out;
}
