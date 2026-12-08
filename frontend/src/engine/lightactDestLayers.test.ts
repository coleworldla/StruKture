import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindRow, chooseDestination, closeLightActExport, readProject, setExportOption, setLightActRunner, useLightAct } from './lightactStore';
import { float32 } from './lightactBake';
import { setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import type { Analysis } from './analysis';
import type { LaBindingReport, LaCatalog, LaVariable, LightActExportPreset } from './lightactTypes';
import type { HelperRunner } from './lightactJob';

// P3 [0.25.0]: a saved preset says which layers its destination timeline has, so the export preview's ESTIMATE can
// tell the rows EXPORT writes from the ones parked on the project's other timelines without the project in memory

const BUILD = '4.16.0-0-geeb329161';
const LA = 'C:/Show/Show.la';
const variable = (id: number, name: string): LaVariable => ({ id, name, variable_group_id: 102, variable_group_name: 'Render', native_type: 1, curves: [{ id: id + 1, index: 0, native_type: 1 }], import_supported: true, unsupported_reason: null } as LaVariable);
const layer = (id: number, name: string, variables: LaVariable[]) => ({ id, name, start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: float32(8), variables });
/** Timeline 10 (the song's: layers 100 and 200) and timeline 20 (an older cut: layer 300); `only10` leaves 20 out, `only20` leaves 10 out. */
const catalogOf = (project: string, which: 'both' | 'only20' = 'both'): LaCatalog => ({
  schema: 'lightact.curve-targets.v1', project_path: project, project_sha256: '1'.repeat(64), lightact_version: BUILD, writer_version: BUILD, notes: [],
  groups: [{ id: 1, name: 'Show', timelines: [
    ...(which === 'both' ? [{ id: 10, name: 'Fathom', tracks: [
      { id: 12, name: 'Track 1', index: 0, layers: [layer(100, 'Notch', [variable(1001, 'Opacity')])] },
      { id: 13, name: 'Track 2', index: 1, layers: [layer(200, 'Clip', [variable(2001, 'Gamma')])] },
    ] }] : []),
    { id: 20, name: 'Fathom (old)', tracks: [{ id: 22, name: 'Track 1', index: 0, layers: [layer(300, 'Clip', [variable(3001, 'Contrast')])] }] },
  ] }],
} as LaCatalog);
const reportOf = (id: number): LaBindingReport => ({ schema: 'strukture.lightact-bindings.v1', project_sha256: '1'.repeat(64), layer_id: id, warnings: [], notch_nodes: [], variables: [] } as LaBindingReport);
const scripted: HelperRunner = {
  available: async () => ({ ok: true }),
  run: async <T,>(request: Record<string, unknown>) => {
    if (request.command === 'catalog') return catalogOf(String(request.project)) as T;
    return { reports: (request.layer_ids as number[]).map(reportOf) } as T;
  },
} as HelperRunner;

let songId = '';
const saved = (): LightActExportPreset => songDataFor(songId).lightactPresets![0];

beforeEach(async () => {
  setLightActRunner(scripted);
  closeLightActExport();
  useLightAct.setState({ catalog: null, preset: null, parked: [], reports: {}, sessions: {}, songId: null });
  useApp.setState({ songs: [], activeSong: 0 });
  const i = useApp.getState().addSong({ name: 'Fathom', dur: 8, bpm: 120, nEv: 0, source: '' });
  songId = useApp.getState().songs[i].id;
  const d = songDataFor(songId);
  d.analysis = { dur: 8, beatDur: 0.5, bpm: 120 } as Analysis;
  const lane = (id: string, name: string) => ({ id, name, addr: '', color: '#fff', smooth: true, keys: [[0, 0.2], [8, 0.8]] as [number, number][] });
  d.kfTracks = [lane('fade', 'fade'), lane('glow', 'glow'), lane('far', 'far away')];
  d.paramGroups = [];
  d.lightactPresets = [];
  setActiveSong(songId);
  await readProject(LA);
  // fade and glow on the song's timeline (two layers); far on the older cut's, parked while timeline 10 is chosen
  await chooseDestination({ groupId: 1, timelineId: 20, trackId: 0, layerId: 0 });
  bindRow('far', 3001);
  await chooseDestination({ groupId: 1, timelineId: 10, trackId: 0, layerId: 0 });
  bindRow('fade', 1001);
  bindRow('glow', 2001);
});

describe('savePreset records the destination timeline layers [0.25.0]', () => {
  it('from the catalog it saves against — the chosen timeline layers, the parked rows kept beside them', async () => {
    expect(saved().rows.map((r) => [r.sourceTrackId, r.layerId])).toEqual([['far', 300], ['fade', 100], ['glow', 200]]);
    expect(useLightAct.getState().parked.map((r) => r.sourceTrackId)).toEqual(['far']);
    expect([saved().destLayerIds, saved().destLayerIdsFor, saved().destLayerIdsProject]).toEqual([[100, 200], 10, LA]);
    // another timeline chosen: its layers, and its id beside them
    await chooseDestination({ groupId: 1, timelineId: 20, trackId: 0, layerId: 0 });
    expect([saved().destLayerIds, saved().destLayerIdsFor, saved().destLayerIdsProject]).toEqual([[300], 20, LA]);
    expect(saved().rows).toHaveLength(3);
  });

  it('with no catalog the recorded layers stay; a catalog without the destination timeline records none', () => {
    // the panel let its catalog go (it does so each time it opens) and an option is changed before the read comes back
    useLightAct.setState({ catalog: null });
    setExportOption({ errorTarget: 1e-4 });
    expect([saved().errorTarget, saved().destLayerIds, saved().destLayerIdsFor, saved().destLayerIdsProject]).toEqual([1e-4, [100, 200], 10, LA]);
    // the project read again without the song's timeline: nothing says which layers it has now
    useLightAct.setState({ catalog: catalogOf(LA, 'only20') });
    setExportOption({ errorTarget: 2e-4 });
    expect(saved().errorTarget).toBe(2e-4);
    expect('destLayerIds' in saved()).toBe(false);
    expect('destLayerIdsFor' in saved()).toBe(false);
    expect('destLayerIdsProject' in saved()).toBe(false);
    expect(saved().rows).toHaveLength(3);
  });

  it('ids an older build left beside a destination it moved are not carried into the next save as the new timeline\'s', () => {
    // P5: a build before 0.25.0 keeps the fields it does not know through its own saves — its chooseDestination moved
    // the preset to timeline 20 and kept the ids read for timeline 10 beside it (the rows as its savePreset leaves them)
    const byOld: LightActExportPreset = { ...saved(), destination: { groupId: 1, timelineId: 20, trackId: 0, layerId: 0 }, breadcrumb: 'Show › Fathom (old)', updatedAt: '2026-09-29T10:00:00.000Z' };
    songDataFor(songId).lightactPresets = [byOld];
    expect([byOld.destLayerIds, byOld.destLayerIdsFor]).toEqual([[100, 200], 10]);
    // this build opens it and an option is changed before the read comes back: with no catalog nothing says which
    // layers timeline 20 has — the ids read for timeline 10 are not them
    useLightAct.setState({ catalog: null, preset: byOld, parked: [] });
    setExportOption({ errorTarget: 1e-4 });
    expect(saved().errorTarget).toBe(1e-4);
    expect('destLayerIds' in saved()).toBe(false);
    expect('destLayerIdsFor' in saved()).toBe(false);
    expect('destLayerIdsProject' in saved()).toBe(false);
    expect(saved().rows).toHaveLength(3);
  });

  it('ids an older build carried to another .la with the same group and timeline ids are not carried into the next save as the ids of that file', () => {
    // P11: a build before 0.25.0 carries the preset to D:/Tour/Other show.la (carryPreset spreads every field) — the
    // ids read from C:/Show/Show.la, and their timeline id, stay beside the new file
    const OTHER = 'D:/Tour/Other show.la';
    const carried: LightActExportPreset = { ...saved(), projectPath: OTHER, updatedAt: '2026-09-29T10:00:00.000Z' };
    songDataFor(songId).lightactPresets = [carried];
    expect([carried.destLayerIds, carried.destLayerIdsFor, carried.destLayerIdsProject]).toEqual([[100, 200], 10, LA]);
    // this build opens it and an option is changed before the read of the other file comes back
    useLightAct.setState({ catalog: null, preset: carried, parked: [] });
    setExportOption({ errorTarget: 1e-4 });
    expect([saved().errorTarget, saved().projectPath]).toEqual([1e-4, OTHER]);
    expect('destLayerIds' in saved()).toBe(false);
    expect('destLayerIdsFor' in saved()).toBe(false);
    expect('destLayerIdsProject' in saved()).toBe(false);
    // the same file as the ids': they stay, with it
    songDataFor(songId).lightactPresets = [{ ...carried, projectPath: LA }];
    useLightAct.setState({ catalog: null, preset: { ...carried, projectPath: LA }, parked: [] });
    setExportOption({ errorTarget: 2e-4 });
    expect([saved().destLayerIds, saved().destLayerIdsFor, saved().destLayerIdsProject]).toEqual([[100, 200], 10, LA]);
  });

  it('the ESTIMATE reads a lane parked on another timeline unbound once the catalog is let go, with none of it in memory', async () => {
    const subscribe = vi.spyOn(useLightAct, 'subscribe');
    // the first use of the preview in this file: nothing of it ran while the project was read
    const { laneTargets, showNativeEstimate, PREVIEW_NOT_BOUND } = await import('./lightactPreview');
    expect(subscribe).not.toHaveBeenCalled();                                                     // nothing at load
    useLightAct.setState((s) => ({ catalog: null, preset: null, parked: [], reports: {}, sessions: {}, songId: null, rev: s.rev + 1 }));
    expect(laneTargets(songId, 'far')).toMatchObject({ bound: false, estimate: true, targets: [{ label: PREVIEW_NOT_BOUND }] });
    expect(laneTargets(songId, 'fade')).toMatchObject({ bound: true, estimate: true, targets: [{ id: 'v:100:fade' }] });
    expect(laneTargets(songId, 'glow')).toMatchObject({ bound: true, targets: [{ id: 'v:200:glow' }] });
    expect(showNativeEstimate().songs).toBe(1);
    expect(subscribe).toHaveBeenCalledTimes(1);                                                   // lazily, once
    subscribe.mockRestore();
  });
});
