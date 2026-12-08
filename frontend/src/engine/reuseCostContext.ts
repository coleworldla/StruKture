/** App adapter for planned lanes: no keys, stores or bindings are mutated to obtain a cost. */
import { estimateReuseCost, type ReuseCostInput, type ReuseExportCost } from './reuseCost';
import { songContext, useLightAct } from './lightactStore';
import { songTargetsFrom } from './lightactPreview';
import { samePath } from './lightactExport';
import { useMoods } from './moods';
import { songDataFor, type KfTrack, type ParameterGroup } from './state';
import type { LightActExportPreset } from './lightactTypes';

export interface ReuseCostChange {
  songId: string; tracks: readonly KfTrack[]; groups?: readonly ParameterGroup[]; presets?: readonly LightActExportPreset[];
}

export function reuseCostForSongs(changes: readonly ReuseCostChange[]): ReuseExportCost {
  const inputs: ReuseCostInput[] = [];
  const lightact = useLightAct.getState(), moods = useMoods.getState().moods;
  for (const change of changes) {
    const c = songContext(change.songId);
    const data = songDataFor(change.songId);
    const groups = change.groups ?? c?.groups ?? data.paramGroups;
    const session = lightact.songId === change.songId ? lightact : lightact.sessions[change.songId];
    const saved = [...(change.presets ?? data.lightactPresets ?? [])].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt)).pop() ?? null;
    const preset = change.presets ? saved : session?.preset ?? saved;
    const catalog = preset && lightact.catalog && samePath(preset.projectPath, lightact.catalog.project_path ?? '') ? lightact.catalog : null;
    // Include unchanged siblings so parameter validation sees a complete vector, while costing only requested tracks.
    const byId = new Map((c?.tracks ?? data.kfTracks).map(tr => [tr.id, tr]));
    for (const tr of change.tracks) byId.set(tr.id, tr);
    const targets = songTargetsFrom({ catalog, preset, report: null, reports: session?.reports ?? {}, tracks: [...byId.values()], groups, durationSeconds: c?.duration ?? 0, moods });
    for (const tr of change.tracks) {
      const bound = targets.byLane.get(tr.id);
      const notes: string[] = [];
      if (bound && !bound.length) notes.push('binding needs review in LIGHTACT BRIDGE');
      if (targets.why) notes.push(targets.why);
      const constant = groups.flatMap(g => g.components).find(x => x.scalarTrackId === tr.id)?.constantValue;
      inputs.push({ songId: change.songId, songName: c?.song.name ?? change.songId, track: tr, timing: c?.timing ?? null, moods, constant,
        targets: bound?.map(t => ({ kind: t.kind, controls: t.controls, errorTarget: t.options?.errorTarget })), notes });
    }
  }
  return estimateReuseCost(inputs);
}

/** Include this in preview fingerprints: acknowledging an old cost never approves changed export settings. */
export function reuseCostSignature(): string {
  const s = useLightAct.getState();
  return JSON.stringify({ moods: useMoods.getState().moods, catalog: s.catalog, preset: s.preset, sessions: s.sessions });
}
