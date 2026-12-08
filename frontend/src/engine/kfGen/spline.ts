/** Shape-preserving cubic interpolation. Pure: no live state or mutation. */
import type { KfPoint } from '../state';
import { modeKindOf } from '../parameterEvaluation';

const CUT = 0.02;
const FLAT = 1e-3;
const clamp = (x: number) => Math.max(0, Math.min(3, x));

/** Consecutive segment runs; a cut, hold or flat segment ends one. */
export function splineRuns(keys: readonly KfPoint[], segIndices: readonly number[]): number[][] {
  const runs: number[][] = [];
  let run: number[] = [];
  for (const i of segIndices) {
    const a = keys[i], b = keys[i + 1];
    if (!a || !b || b[0] - a[0] < CUT || Math.abs(b[1] - a[1]) < FLAT || modeKindOf(a[2]) === 'stepped') { if (run.length) runs.push(run); run = []; continue; }
    if (run.length && run[run.length - 1] + 1 !== i) { runs.push(run); run = []; }
    run.push(i);
  }
  if (run.length) runs.push(run);
  return runs;
}

/** PCHIP slopes share one physical derivative per key, including the box clamp. */
export function splineSlopes(keys: readonly KfPoint[], segIndices: readonly number[]): Map<number, [number, number]> {
  const out = new Map<number, [number, number]>();
  for (const run of splineRuns(keys, segIndices)) {
    const n = run.length;
    if (n < 2) continue;
    const h = run.map(i => keys[i + 1][0] - keys[i][0]);
    const d = run.map((i, j) => (keys[i + 1][1] - keys[i][1]) / h[j]);
    const m = new Array<number>(n + 1);
    const endpoint = (h0: number, h1: number, d0: number, d1: number) => {
      const v = ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1);
      if (Math.sign(v) !== Math.sign(d0)) return 0;
      return Math.sign(v) * Math.min(Math.abs(v), 3 * Math.abs(d0));
    };
    m[0] = endpoint(h[0], h[1], d[0], d[1]);
    m[n] = endpoint(h[n - 1], h[n - 2], d[n - 1], d[n - 2]);
    for (let i = 1; i < n; i++) {
      if (d[i - 1] * d[i] <= 0) { m[i] = 0; continue; }
      const w1 = 2 * h[i] + h[i - 1], w2 = h[i] + 2 * h[i - 1];
      const value = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
      m[i] = Math.sign(value) * Math.min(Math.abs(value), 3 * Math.min(Math.abs(d[i - 1]), Math.abs(d[i])));
    }
    for (let i = 0; i < n; i++) out.set(run[i], [clamp(m[i] / d[i]), clamp(m[i + 1] / d[i])]);
  }
  return out;
}
