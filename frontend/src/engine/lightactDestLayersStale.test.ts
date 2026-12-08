import { beforeEach, describe, expect, it } from 'vitest';
import { bindRow, chooseDestination, closeLightActExport, readProject, setLightActRunner, useLightAct } from './lightactStore';
import { laneTargets, PREVIEW_NOT_BOUND, showNativeEstimate } from './lightactPreview';
import { float32 } from './lightactBake';
import { estimateNativeKeys } from './kfGen/cost';
import { setActiveSong, songDataFor, type KfTrack } from './state';
import { useApp } from '@/store/app';
import type { Analysis } from './analysis';
import type { LaBindingReport, LaCatalog, LaVariable, LightActExportPreset } from './lightactTypes';
import type { HelperRunner } from './lightactJob';

// P5 [0.25.0]: the destination timeline's layers a preset was saved with (destLayerIds) place its rows in the export
// preview's ESTIMATE only while the preset's destination is the timeline they were read from (destLayerIdsFor). A build
// before 0.25.0 keeps both fields through a save that moves the destination; the ESTIMATE then counts every row, as
// it did before 0.25.0, instead of reading the lanes EXPORT writes as unbound. Its own file: the preview here has never
// seen the project read (it remembers every catalog it sees, and one read of the project places the rows by itself).

const BUILD = '4.16.0-0-geeb329161';
const LA = 'C:/Show/Show.la';
const variable = (id: number, name: string): LaVariable => ({ id, name, variable_group_id: 102, variable_group_name: 'Render', native_type: 1, curves: [{ id: id + 1, index: 0, native_type: 1 }], import_supported: true, unsupported_reason: null } as LaVariable);
const layer = (id: number, name: string, variables: LaVariable[]) => ({ id, name, start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: float32(8), variables });
/** Timeline 10 (the song's: layers 100 and 200) and timeline 20 (an older cut: layer 300) — lightactDestLayers.test.ts's project. */
const catalogOf = (project: string): LaCatalog => ({
  schema: 'lightact.curve-targets.v1', project_path: project, project_sha256: '1'.repeat(64), lightact_version: BUILD, writer_version: BUILD, notes: [],
  groups: [{ id: 1, name: 'Show', timelines: [
    { id: 10, name: 'Fathom', tracks: [
      { id: 12, name: 'Track 1', index: 0, layers: [layer(100, 'Notch', [variable(1001, 'Opacity')])] },
      { id: 13, name: 'Track 2', index: 1, layers: [layer(200, 'Clip', [variable(2001, 'Gamma')])] },
    ] },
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
const KEYS: KfTrack['keys'] = [[0, 0.2], [8, 0.8]];
/** One lane's native keys as the show estimate counts them, with the preset's own error target. */
const perLane = () => estimateNativeKeys({ id: 'x', name: 'x', smooth: true, keys: KEYS }, { beatDur: 0.5 }, [], { errorTarget: saved().errorTarget });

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
  const lane = (id: string, name: string) => ({ id, name, addr: '', color: '#fff', smooth: true, keys: KEYS });
  d.kfTracks = [lane('fade', 'fade'), lane('glow', 'glow'), lane('far', 'far away')];
  d.paramGroups = [];
  d.lightactPresets = [];
  setActiveSong(songId);
  // saved by this build: destination timeline 10 (fade and glow), far parked on timeline 20
  await readProject(LA);
  await chooseDestination({ groupId: 1, timelineId: 20, trackId: 0, layerId: 0 });
  bindRow('far', 3001);
  await chooseDestination({ groupId: 1, timelineId: 10, trackId: 0, layerId: 0 });
  bindRow('fade', 1001);
  bindRow('glow', 2001);
});

describe('the ESTIMATE reads the saved timeline layers only for the timeline they were read from [0.25.0]', () => {
  it('the review\'s repro: an older build moved the destination to timeline 20 and kept the ids of 10 — every lane counts', () => {
    expect([saved().destination.timelineId, saved().destLayerIds, saved().destLayerIdsFor]).toEqual([10, [100, 200], 10]);
    expect(saved().rows.map((r) => [r.sourceTrackId, r.layerId])).toEqual([['far', 300], ['fade', 100], ['glow', 200]]);
    // step 1, 0.24.2: readProject + chooseDestination(timeline 20) — its savePreset spreads the preset, fields it does
    // not know included, and puts the parked rows first
    const rows = saved().rows;
    const byOld: LightActExportPreset = {
      ...saved(), destination: { groupId: 1, timelineId: 20, trackId: 0, layerId: 0 }, breadcrumb: 'Show › Fathom (old)',
      rows: [rows[1], rows[2], rows[0]], updatedAt: '2026-09-29T10:00:00.000Z',
    };
    songDataFor(songId).lightactPresets = [byOld];
    expect([byOld.destLayerIds, byOld.destLayerIdsFor]).toEqual([[100, 200], 10]);
    // step 2, this build: no catalog, the project never seen by the preview — far is what EXPORT writes now; without
    // the project nothing says fade and glow are parked, so every saved row counts (the pre-0.25.0 count, never under)
    useLightAct.setState((s) => ({ catalog: null, preset: null, parked: [], reports: {}, sessions: {}, songId: null, rev: s.rev + 1 }));
    expect(laneTargets(songId, 'far')).toMatchObject({ bound: true, estimate: true, targets: [{ id: 'v:300:far' }] });
    expect(laneTargets(songId, 'fade')).toMatchObject({ bound: true, estimate: true, targets: [{ id: 'v:100:fade' }] });
    expect(laneTargets(songId, 'glow')).toMatchObject({ bound: true, estimate: true, targets: [{ id: 'v:200:glow' }] });
    expect(showNativeEstimate()).toEqual({ total: 3 * perLane(), songs: 1, notCounted: [] });
    expect(songDataFor(songId).lightactPresets).toEqual([byOld]);                                 // only read
    // the same preset as this build saved it (the ids read for its own timeline): the parked lane is not bound
    songDataFor(songId).lightactPresets = [{ ...byOld, destination: { groupId: 1, timelineId: 10, trackId: 0, layerId: 0 }, breadcrumb: 'Show › Fathom' }];
    useLightAct.setState((s) => ({ rev: s.rev + 1 }));
    expect(laneTargets(songId, 'far')).toMatchObject({ bound: false, estimate: true, targets: [{ label: PREVIEW_NOT_BOUND }] });
    expect(laneTargets(songId, 'fade').bound).toBe(true);
    expect(showNativeEstimate().total).toBe(2 * perLane());
  });

  it('the carry of the round-3 review: an older build carried the preset to another .la with the same group and timeline ids — its ids are not of that file, and every row counts', () => {
    // P11 — step 0 (this build, beforeEach): saved against C:/Show/Show.la with the ids of its timeline 10
    const original = saved();
    expect([original.destLayerIds, original.destLayerIdsFor]).toEqual([[100, 200], 10]);
    // step 1, 0.24.2: readProject('D:/Tour/Other show.la') carries the preset (carryPreset spreads every field) — fade
    // and glow follow their controls by name to layers 500 and 600 of that file's timeline 10, far is dropped
    const OTHER = 'D:/Tour/Other show.la';
    const rows = saved().rows;
    const carried: LightActExportPreset = {
      ...saved(), id: 'lp9', projectPath: OTHER, breadcrumb: 'Show › Fathom',
      rows: [{ ...rows[1], variableId: 5001, curveId: 5002, layerId: 500 }, { ...rows[2], variableId: 6001, curveId: 6002, layerId: 600 }], updatedAt: '2026-09-29T10:00:00.000Z',
    };
    expect([carried.destination.timelineId, carried.destLayerIds, carried.destLayerIdsFor]).toEqual([10, [100, 200], 10]);
    songDataFor(songId).lightactPresets = [carried];
    // step 2, this build: no catalog, nothing of the other file remembered — the ids of Show.la say nothing of it
    useLightAct.setState((s) => ({ catalog: null, preset: null, parked: [], reports: {}, sessions: {}, songId: null, rev: s.rev + 1 }));
    expect(laneTargets(songId, 'fade')).toMatchObject({ bound: true, estimate: true, targets: [{ id: 'v:500:fade' }] });
    expect(laneTargets(songId, 'glow')).toMatchObject({ bound: true, estimate: true, targets: [{ id: 'v:600:glow' }] });
    expect(laneTargets(songId, 'far').bound).toBe(false);
    expect(showNativeEstimate()).toEqual({ total: 2 * perLane(), songs: 1, notCounted: [] });
    expect(songDataFor(songId).lightactPresets).toEqual([carried]);                                // only read
    // what tells the two files apart: savePreset writes the file the ids were read from beside them
    expect(original.destLayerIdsProject).toBe(LA);
  });
});
