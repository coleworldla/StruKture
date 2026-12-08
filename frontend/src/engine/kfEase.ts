/** Selection adapters for SPLINE. Shape edits keep every key and every unselected segment. */
import type { KfPoint, KfTrack } from './state';
import { modeTargetsFor } from './kfEdit';
import { easeMode, segmentMode } from './parameterEvaluation';
import { splineRuns, splineSlopes } from './kfGen/spline';

export function splineSegments(tracks: readonly KfTrack[], keys: Iterable<KfPoint>, options?: { dryRun?: boolean }): { changed: number; cuts: number; flat: number; single: number; holds: number } {
  const { segs, cuts } = modeTargetsFor(tracks, keys);
  const wanted = new Set(segs), result = { changed: 0, cuts, flat: 0, single: 0, holds: 0 };
  for (const tr of tracks) {
    const indices: number[] = [];
    for (let i = 0; i + 1 < tr.keys.length; i++) {
      if (!wanted.has(tr.keys[i])) continue;
      if (segmentMode(tr.keys[i], tr.smooth) === 'stepped') result.holds++;
      else if (Math.abs(tr.keys[i + 1][1] - tr.keys[i][1]) < 1e-3) result.flat++;
      indices.push(i);
    }
    for (const run of splineRuns(tr.keys, indices)) if (run.length === 1) result.single++;
    for (const [i, pair] of splineSlopes(tr.keys, indices)) {
      const mode = easeMode(pair[0], pair[1]);
      if (tr.keys[i][2] === mode || (tr.keys[i][2] === undefined && mode === (tr.smooth !== false ? 'smooth' : 'linear'))) continue;
      result.changed++;
      if (!options?.dryRun) tr.keys[i][2] = mode;
    }
  }
  return result;
}
