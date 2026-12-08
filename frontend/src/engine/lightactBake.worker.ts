import { bakeLane, BakeError, type BakedComponent, type BakeOptions } from './lightactBake';
import { bakeEach, type BakeEachOutcome, type BakeEachRequest } from './lightactBakeEach';
import type { EvalSnapshot } from './parameterEvaluation';

/** The bake off the UI thread. Imports only the pure baker and evaluator — never a store, never `E`: it sees the frozen snapshot and nothing else. */
export interface BakeRequest { type: 'bake'; snapshot: EvalSnapshot; trackIds: string[]; options: BakeOptions }
export type BakeMessage =
  | { type: 'progress'; done: number; total: number; lane: string }
  | { type: 'result'; lanes: BakedComponent[] }
  | { type: 'error'; code: string; message: string; trackId?: string; /** where in the layer the refusal is (seconds) [0.25.0] */ atSeconds?: number };
/**
 * What the export preview's `bakeEach` request is answered with [0.25.0]: one progress line per job, then every job's
 * outcome — a refusal is an outcome, not the end of the request. The native key times travel as transferred buffers.
 */
export type BakeEachMessage =
  | { type: 'eachProgress'; done: number; total: number; id: string }
  | { type: 'eachResult'; outcomes: BakeEachOutcome[] };

// Keep the worker's scope local: adding lib.webworker globally conflicts with the UI's DOM types.
const scope = self as unknown as { onmessage: ((event: MessageEvent<BakeRequest | BakeEachRequest>) => void) | null; postMessage: (message: BakeMessage | BakeEachMessage, transfer?: Transferable[]) => void };

scope.onmessage = (event) => {
  const request = event.data;
  try {
    if (request?.type === 'bakeEach') {
      if (!Array.isArray(request.jobs)) throw new BakeError('INVALID_REQUEST', 'Invalid bake request.');
      const outcomes = bakeEach(request, (done, total, id) => scope.postMessage({ type: 'eachProgress', done, total, id }));
      scope.postMessage({ type: 'eachResult', outcomes }, outcomes.flatMap((o) => (o.ok && o.kind === 'value' ? [o.ticks.buffer] : [])));
      return;
    }
    if (request?.type !== 'bake' || !Array.isArray(request.trackIds)) throw new BakeError('INVALID_REQUEST', 'Invalid bake request.');
    const lanes: BakedComponent[] = [];
    request.trackIds.forEach((trackId, i) => {
      const baked = bakeLane(request.snapshot, trackId, request.options);
      lanes.push(baked);
      scope.postMessage({ type: 'progress', done: i + 1, total: request.trackIds.length, lane: baked.name });
    });
    scope.postMessage({ type: 'result', lanes });
  } catch (error) {
    const e = error as BakeError;
    scope.postMessage({ type: 'error', code: e?.code ?? 'INTERNAL', message: e?.message ?? 'The bake failed.', trackId: e?.trackId, atSeconds: e?.atSeconds });
  }
};
