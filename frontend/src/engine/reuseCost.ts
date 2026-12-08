/** Read-only estimates for a reuse plan's FINAL lanes. Exact export validation remains authoritative. */
import { COST_NEAR, estimateNativeKeys, EXPORT_NATIVE_KEY_LIMIT, LANE_NATIVE_KEY_LIMIT } from './kfGen/cost';
import type { EvalMood, EvalTiming } from './parameterEvaluation';
import type { KfTrack } from './state';

export interface ReuseCostTarget { kind: 'value' | 'choice'; controls?: number; errorTarget?: number }
export interface ReuseCostInput {
  songId: string; songName: string; track: KfTrack; timing: EvalTiming | null;
  moods: readonly EvalMood[]; constant?: number; targets?: readonly ReuseCostTarget[]; notes?: readonly string[];
}
export interface ReuseLaneCost {
  songId: string; trackId: string; name: string; sourceKeys: number; nativeKeys: number | null;
  totalNativeKeys: number | null; level: 'ok' | 'near' | 'over' | 'unknown'; controls: number; notes: string[];
}
export interface ReuseExportCost {
  estimate: true; total: number; overLimit: boolean; unknown: string[]; lanes: ReuseLaneCost[]; label: string;
}

export function estimateReuseCost(inputs: readonly ReuseCostInput[]): ReuseExportCost {
  let total = 0, overLimit = false;
  const unknown: string[] = [];
  const lanes = inputs.map((input): ReuseLaneCost => {
    const notes = [...(input.notes ?? [])];
    const targets = input.targets?.length ? input.targets : [{ kind: 'value' as const, controls: 1 }];
    if (!input.targets?.length) notes.push('unbound — estimated as one value control');
    let highest = 0, sum = 0, controls = 0, missing = false;
    for (const target of targets) {
      const count = Number.isSafeInteger(target.controls) && target.controls! > 0 ? target.controls! : 1;
      controls += count;
      if (!input.timing || !(input.timing.beatDur > 0) || !Number.isFinite(input.timing.beatDur)) {
        missing = true;
        if (!notes.includes('timing unknown — open this song first')) notes.push('timing unknown — open this song first');
        continue;
      }
      if (target.kind === 'choice') {
        missing = true;
        notes.push('CHOICE cost needs PREVIEW EXPORT');
        continue;
      }
      const n = estimateNativeKeys(input.track, input.timing, input.moods, { constant: input.constant, errorTarget: target.errorTarget });
      if (!Number.isFinite(n)) { missing = true; notes.push('cost could not be estimated'); continue; }
      highest = Math.max(highest, n);
      sum += n * count;
      if (n > LANE_NATIVE_KEY_LIMIT) overLimit = true;
    }
    total += sum;
    if (missing) unknown.push(`${input.songName} › ${input.track.name || input.track.id}`);
    return {
      songId: input.songId, trackId: input.track.id, name: input.track.name, sourceKeys: input.track.keys.length,
      nativeKeys: missing ? null : highest, totalNativeKeys: missing ? null : sum,
      level: highest > LANE_NATIVE_KEY_LIMIT ? 'over' : missing ? 'unknown' : highest >= COST_NEAR ? 'near' : 'ok', controls, notes,
    };
  });
  if (total > EXPORT_NATIVE_KEY_LIMIT) overLimit = true;
  return {
    estimate: true, total, overLimit, unknown, lanes,
    label: `EXPORT COST ≈ ${total.toLocaleString('en-US')} native keys${unknown.length ? ` + ${unknown.length} unknown` : ''}${overLimit ? ' — over the export limit' : ''}`,
  };
}
