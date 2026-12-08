import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// the real functions, watched: how often the check runs, and that nothing is ever baked on this thread
vi.mock('./lightactExport', async (importOriginal) => {
  const real = await importOriginal<typeof import('./lightactExport')>();
  return { ...real, checkTimeline: vi.fn(real.checkTimeline) };
});
vi.mock('./lightactBake', async (importOriginal) => {
  const real = await importOriginal<typeof import('./lightactBake')>();
  return { ...real, bakeLane: vi.fn(real.bakeLane), bakeLaneDetailed: vi.fn(real.bakeLaneDetailed), bakeChoiceLane: vi.fn(real.bakeChoiceLane) };
});

import { cancelPreviewWorker, laneHash, laneTargets, PREVIEW_ESTIMATE_WHY, PREVIEW_NEEDS_WORKER, PREVIEW_NOT_BOUND, PREVIEW_NOT_BOUND_WHY, previewSnapshot, runLanePreview, runLanePreviews, showNativeEstimate, songTargets, songTargetsFrom, type LaneTarget } from './lightactPreview';
import { checkTimeline, newPreset } from './lightactExport';
import { bakeChoiceLane, bakeLane, bakeLaneDetailed, float32 } from './lightactBake';
import { bakeEach, type BakeEachRequest } from './lightactBakeEach';
import { bakeOptionsFor } from './lightactJob';
import { useLightAct } from './lightactStore';
import { estimateNativeKeys } from './kfGen/cost';
import { useKeyframes } from './keyframes';
import { useMoods, type Mood } from './moods';
import { useRouting } from './routing';
import { E, setActiveSong, songDataFor, type KfTrack } from './state';
import { useApp } from '@/store/app';
import type { Analysis } from './analysis';
import type { LaBindingRow, LaCatalog, LaVariable, LightActExportPreset } from './lightactTypes';

const BUILD = '4.16.0-0-geeb329161';
const D1 = float32(8), D2 = float32(7.5);
const MAPPINGS = [{ id: 7001, name: 'Stage centre' }, { id: 7002, name: 'IMAG left' }];
const BLENDS = Array.from({ length: 21 }, (_, i) => ({ id: i, name: String(i) }));
const variable = (id: number, name: string, o: Partial<LaVariable> = {}): LaVariable => ({ id, name, variable_group_id: 102, variable_group_name: 'Notch', native_type: 1, curves: [{ id: id + 1, index: 0, native_type: 1 }], import_supported: true, unsupported_reason: null, ...o });
const catalog = (): LaCatalog => ({
  schema: 'lightact.curve-targets.v1', project_path: 'C:/Show/Show.la', project_sha256: 'f'.repeat(64), lightact_version: BUILD, writer_version: BUILD, notes: [],
  groups: [{ id: 1, name: 'Show', timelines: [{ id: 10, name: 'Fathom', tracks: [
    { id: 12, name: 'Track 1', index: 0, layers: [{ id: 100, name: 'Notch', start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: D1, variables: [
      variable(1001, 'Opacity'), variable(1003, 'Gamma'), variable(1007, 'Contrast'),
      variable(1005, 'Mapping', { native_type: 89, import_supported: false, unsupported_reason: 'a reference', reference: { options: MAPPINGS, current: 7001, keyed: false } }),
    ] }] },
    { id: 13, name: 'Track 2', index: 1, layers: [{ id: 200, name: 'Clip', start_seconds: 0, duration_seconds: 7.5, runtime_duration_seconds: D2, variables: [
      variable(2001, 'Opacity', { variable_group_name: 'Render' }),
      variable(2003, 'Blend', { variable_group_name: 'Render', native_type: 2, import_supported: false, unsupported_reason: 'a numbered choice', reference: { kind: 'enum', options: BLENDS, current: 0, keyed: false, min: 0, max: 20 } }),
    ] }] },
  ] }] }],
});
/** The same project with a second timeline — an older cut of the song on timeline 20, one layer (300). */
const twoTimelines = (projectPath = 'C:/Show/Show.la'): LaCatalog => {
  const c = catalog();
  c.project_path = projectPath;
  c.groups[0].timelines.push({ id: 20, name: 'Fathom (old)', tracks: [
    { id: 22, name: 'Track 1', index: 0, layers: [{ id: 300, name: 'Notch', start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: D1, variables: [variable(3001, 'Opacity')] }] },
  ] });
  return c;
};
const row = (id: string, sourceTrackId: string, variableId: number, variableName: string, layerId: number, o: Partial<LaBindingRow> = {}): LaBindingRow => ({ id, sourceTrackId, variableId, curveId: variableId + 1, variableName, layerId, ...o });
const preset = (o: Partial<LightActExportPreset> = {}): LightActExportPreset => ({
  ...newPreset('C:/Show/Show.la', 'lp1'), destination: { groupId: 1, timelineId: 10, trackId: 12, layerId: 100 }, holdToLayerEnd: true, errorTarget: 2e-4, stepRampMs: 5,
  rows: [
    row('r1', 'a', 1001, 'Opacity', 100), row('r2', 'a', 2001, 'Opacity', 200), row('r3', 'b', 1003, 'Gamma', 100),
    row('r4', 'm', 1005, 'Mapping', 100, { choices: MAPPINGS }), row('r5', 'm', 2003, 'Blend', 200, { choices: [{ id: 0, name: '0' }, { id: 17, name: '17' }] }),
    // choices on a control that takes a value: the check refuses the row — an issue, never a target
    row('r6', 'e', 1007, 'Contrast', 100, { choices: [{ id: 7001, name: 'Stage centre' }] }),
  ], ...o,
});
const lane = (id: string, name: string, keys: KfTrack['keys']): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: true, keys });
const tracks = (): KfTrack[] => [
  lane('a', 'fade', [[0, 0.1], [4, 0.9, 'easeout'], [8, 0.2]]),
  lane('b', 'gamma', [[0, 0.5, 'linear'], [12, 0.8]]),
  lane('c', 'loose', [[0, 0.3], [6, 0.7]]),
  lane('m', 'look', [[0, 0, 'stepped'], [4, 1, 'stepped'], [8, 0.2]]),
  lane('e', 'contrast', [[0, 0.2], [8, 0.6]]),
];
const input = (o: Partial<Parameters<typeof songTargetsFrom>[0]> = {}) => ({ catalog: catalog(), preset: preset(), report: null, reports: {}, tracks: tracks(), groups: [], durationSeconds: 8, ...o });

let songId = '';
/** A song of the set list: its lanes, its analysis (or none: its timing is then unknown) and its saved presets. */
function addSong(name: string, o: { dur?: number; analysis?: boolean; presets?: LightActExportPreset[]; lanes?: KfTrack[] } = {}): string {
  const i = useApp.getState().addSong({ name, dur: o.dur ?? 8, bpm: 120, nEv: 0, source: '' });
  const id = useApp.getState().songs[i].id;
  const d = songDataFor(id);
  if (o.analysis !== false) d.analysis = { dur: o.dur ?? 8, beatDur: 0.5, bpm: 120 } as Analysis;
  d.kfTracks = o.lanes ?? tracks();
  d.paramGroups = [];
  d.lightactPresets = o.presets ?? [];
  return id;
}

beforeEach(() => {
  cancelPreviewWorker();
  useLightAct.setState({ catalog: null, preset: null, reports: {}, sessions: {}, songId: null, rev: 0 });
  useMoods.setState({ moods: [], rev: 0 });
  useApp.setState({ songs: [], activeSong: 0 });
  songId = addSong('Fathom');
  setActiveSong(songId);
  vi.mocked(checkTimeline).mockClear();
  vi.mocked(bakeLane).mockClear(); vi.mocked(bakeLaneDetailed).mockClear(); vi.mocked(bakeChoiceLane).mockClear();
});
afterEach(() => { cancelPreviewWorker(); vi.unstubAllGlobals(); });

describe('the targets, as EXPORT picks them [0.25.0]', () => {
  it('with a catalog: one value bake per lane per layer, each against ITS layer\'s duration, with the export\'s own options', () => {
    const t = songTargetsFrom(input());
    expect(t.estimate).toBe(false);
    const a = t.byLane.get('a')!;
    expect(a.map((x) => [x.kind, x.layerId, x.durationSeconds, x.estimate])).toEqual([['value', 100, D1, false], ['value', 200, D2, false]]);
    expect(a[0].options).toEqual(bakeOptionsFor(preset(), { runtime_duration_seconds: D1 }));
    expect(a[1].options).toEqual({ durationSeconds: D2, errorTarget: 2e-4, stepRampSeconds: 0.005 });
    expect(a.map((x) => x.label)).toEqual(['Track 1 › Notch · Opacity', 'Track 2 › Clip · Opacity']);
    expect(t.byLane.get('b')!.map((x) => [x.kind, x.layerId])).toEqual([['value', 100]]);
  });

  it('with a catalog: a CHOICE row is one switch list with the control\'s real entries — a numbered one with its range', () => {
    const m = songTargetsFrom(input()).byLane.get('m')!;
    expect(m.map((x) => [x.kind, x.layerId, x.durationSeconds, x.count])).toEqual([['choice', 100, D1, 2], ['choice', 200, D2, 2]]);
    expect(m[0].entries).toEqual({ ids: [7001, 7002] });
    expect(m[0].names).toEqual(['Stage centre', 'IMAG left']);
    expect(m[1].entries).toEqual({ ids: [0, 17], enumRange: { min: 0, max: 20 } });
    expect(m[1].names).toEqual(['Blend 0', 'Blend 17']);                                        // a numbered entry reads with its control's name
  });

  it('a row the check refuses is an issue — with its lane — and never a target; the lane is still bound', () => {
    const t = songTargetsFrom(input());
    expect(t.byLane.get('e')).toEqual([]);
    expect(t.issues.filter((i) => i.severity === 'error').map((i) => [i.code, i.rowId, i.trackId])).toEqual([['UNSUPPORTED_NATIVE_TYPE', 'r6', 'e']]);
    expect(t.byLane.has('c')).toBe(false);                                                        // a lane no row binds
    // issues about no lane first, then lane by lane in the lanes' order
    const lanes = t.issues.map((i) => i.trackId);
    const firstLane = lanes.findIndex((x) => x !== undefined);
    expect(lanes.slice(firstLane).every((x) => x !== undefined)).toBe(true);
  });

  it('without a catalog: an ESTIMATE from the saved preset — every layer as long as the song, in float32, the controls by their saved names', () => {
    const t = songTargetsFrom(input({ catalog: null, durationSeconds: 8.3 }));
    expect([t.estimate, t.why]).toEqual([true, PREVIEW_ESTIMATE_WHY]);
    const a = t.byLane.get('a')!;
    expect(a.map((x) => [x.kind, x.durationSeconds, x.estimate, x.label])).toEqual([['value', Math.fround(8.3), true, 'Opacity'], ['value', Math.fround(8.3), true, 'Opacity']]);
    expect(Math.fround(8.3)).not.toBe(8.3);
    expect(a[0].options).toEqual({ durationSeconds: Math.fround(8.3), errorTarget: 2e-4, stepRampSeconds: 0.005 });
    expect(t.byLane.get('m')!.map((x) => [x.kind, x.count, x.entries, x.names])).toEqual([['choice', 2, undefined, ['Stage centre', 'IMAG left']], ['choice', 2, undefined, ['Blend 0', 'Blend 17']]]);
    expect(songTargetsFrom(input({ catalog: null, preset: null }))).toEqual({ estimate: true, why: PREVIEW_ESTIMATE_WHY, byLane: new Map(), issues: [] });
  });

  it('songTargets: the panel\'s session with the catalog it read — ONE check per song however many lanes ask, again only when a rev moves', () => {
    useLightAct.setState({ catalog: catalog(), songId, preset: preset(), reports: {} });
    for (const id of ['a', 'b', 'c', 'm', 'e']) laneTargets(songId, id);
    songTargets(songId);
    expect(checkTimeline).toHaveBeenCalledTimes(1);
    expect(songTargets(songId).estimate).toBe(false);
    useKeyframes.setState((s) => ({ rev: s.rev + 1 }));
    laneTargets(songId, 'a');
    laneTargets(songId, 'b');
    expect(checkTimeline).toHaveBeenCalledTimes(2);
    // another song's session: its own check, once
    const other = addSong('Strata');
    useLightAct.setState({ sessions: { [other]: { preset: preset(), parked: [], reports: {}, hints: [], healed: [], carried: null, check: null } } });
    laneTargets(other, 'a'); laneTargets(other, 'b');
    expect(checkTimeline).toHaveBeenCalledTimes(3);
  });

  it('songTargets without a read project: the NEWEST saved preset, as an ESTIMATE on the song\'s length', () => {
    const d = songDataFor(songId);
    d.analysis = { dur: 8.3, beatDur: 0.5, bpm: 120 } as Analysis;
    setActiveSong(songId);
    d.lightactPresets = [
      { ...preset({ rows: [row('n1', 'a', 1003, 'Newer Gamma', 100)] }), updatedAt: '2026-09-20T10:00:00.000Z' },
      { ...preset({ rows: [row('o1', 'a', 1001, 'Older Opacity', 100)] }), updatedAt: '2026-09-18T10:00:00.000Z' },
    ];
    const t = songTargets(songId);
    expect([t.estimate, t.why]).toEqual([true, PREVIEW_ESTIMATE_WHY]);
    expect(t.byLane.get('a')!.map((x) => [x.label, x.durationSeconds])).toEqual([['Newer Gamma', Math.fround(8.3)]]);
    expect(checkTimeline).not.toHaveBeenCalled();
  });

  it('without a catalog: a row parked on another timeline of the project is not bound — the ESTIMATE keeps the rows EXPORT writes', () => {
    // the review's repro: the saved preset's destination is timeline 10, with r1 (lane a, layer 100) and p1 (lane b,
    // layer 300 of timeline 20) — savePreset keeps the rows of every timeline, EXPORT writes the destination's only
    const saved = preset({ rows: [row('r1', 'a', 1001, 'Opacity', 100), row('p1', 'b', 3001, 'Opacity', 300)] });
    const ids = (t: ReturnType<typeof songTargetsFrom>) => [...t.byLane].map(([k, l]) => [k, l.map((x) => x.id)]);
    expect(ids(songTargetsFrom(input({ catalog: twoTimelines(), preset: saved })))).toEqual([['a', ['v:100:a']]]);
    const est = songTargetsFrom(input({ catalog: null, layout: twoTimelines(), preset: saved }));
    expect([est.estimate, est.why]).toEqual([true, PREVIEW_ESTIMATE_WHY]);
    expect(ids(est)).toEqual([['a', ['v:100:a']]]);
    // a second layer of the destination timeline is on it; a CHOICE row parked elsewhere is not bound either
    const both = preset({ rows: [row('p2', 'm', 3001, 'Opacity', 300, { choices: MAPPINGS }), row('r1', 'a', 1001, 'Opacity', 100), row('r2', 'a', 2001, 'Opacity', 200)] });
    expect(ids(songTargetsFrom(input({ catalog: null, layout: twoTimelines(), preset: both })))).toEqual([['a', ['v:100:a', 'v:200:a']]]);
    // a row whose layer is nowhere in the project stays: EXPORT lets it follow its control onto the timeline
    expect(ids(songTargetsFrom(input({ catalog: null, layout: twoTimelines(), preset: preset({ rows: [row('o1', 'c', 9001, 'Opacity', 999)] }) })))).toEqual([['c', ['v:999:c']]]);
    // a catalog of another project file places nothing, and with none a parked row cannot be told from a row of the
    // destination's second layer — both stay, as before
    const all = [['a', ['v:100:a']], ['b', ['v:300:b']]];
    expect(ids(songTargetsFrom(input({ catalog: null, layout: twoTimelines('C:/Show/Other.la'), preset: saved })))).toEqual(all);
    expect(ids(songTargetsFrom(input({ catalog: null, preset: saved })))).toEqual(all);
  });

  it('songTargets with no session for the song: a project read this app session places its saved rows — a parked lane is not bound, not counted, and stays so while the panel reads again', () => {
    const path = 'C:/Show/Parked.la';
    songDataFor(songId).lightactPresets = [{ ...preset({ projectPath: path, rows: [row('r1', 'a', 1001, 'Opacity', 100), row('p1', 'b', 3001, 'Opacity', 300)] }), updatedAt: '2026-09-20T10:00:00.000Z' }];
    const est = (keys: KfTrack['keys']) => estimateNativeKeys({ id: 'x', name: 'x', smooth: true, keys }, { beatDur: 0.5 }, [], { errorTarget: 2e-4 });
    const [fade, gamma] = [tracks()[0].keys, tracks()[1].keys];
    // nothing of the project read yet: every saved row counts
    expect(laneTargets(songId, 'b').bound).toBe(true);
    expect(showNativeEstimate().total).toBe(est(fade) + est(gamma));
    // LIGHTACT BRIDGE read the project; this song has no session of its own yet
    useLightAct.setState({ catalog: twoTimelines(path), rev: 1 });
    expect(songTargets(songId).estimate).toBe(true);
    expect(laneTargets(songId, 'a')).toMatchObject({ bound: true, estimate: true });
    expect(laneTargets(songId, 'b')).toMatchObject({ bound: false, targets: [{ label: PREVIEW_NOT_BOUND }] });
    // the panel opened again: its catalog is gone until the read comes back — what the read placed is not
    useLightAct.setState({ catalog: null, rev: 2 });
    expect(laneTargets(songId, 'b').bound).toBe(false);
    expect(showNativeEstimate()).toEqual({ total: est(fade), songs: 1, notCounted: [] });
    expect(checkTimeline).not.toHaveBeenCalled();
  });

  it('a preset saved with its destination timeline layers reads a parked lane unbound with no catalog in memory', () => {
    // P3: savePreset records the chosen timeline's layers (destLayerIds) — a project never read this app session
    const path = 'C:/Show/Never read.la';
    const saved = {
      ...preset({ projectPath: path, rows: [row('r1', 'a', 1001, 'Opacity', 100), row('r2', 'a', 2001, 'Opacity', 200), row('p1', 'b', 3001, 'Opacity', 300), row('p2', 'm', 3001, 'Opacity', 300, { choices: MAPPINGS })] }),
      destLayerIds: [100, 200], destLayerIdsFor: 10, destLayerIdsProject: path, updatedAt: '2026-09-20T10:00:00.000Z',
    };
    const ids = (t: ReturnType<typeof songTargetsFrom>) => [...t.byLane].map(([k, l]) => [k, l.map((x) => x.id)]);
    expect(ids(songTargetsFrom(input({ catalog: null, preset: saved })))).toEqual([['a', ['v:100:a', 'v:200:a']]]);
    // a read of the project this app session is the fresher word: its timeline places the rows, not the saved ids
    expect(ids(songTargetsFrom(input({ catalog: null, layout: twoTimelines(path), preset: { ...saved, destLayerIds: [100] } })))).toEqual([['a', ['v:100:a', 'v:200:a']]]);
    // through the store: laneTargets and the show estimate, and the saved preset is only read
    songDataFor(songId).lightactPresets = [saved];
    const before = structuredClone(saved);
    const est = (keys: KfTrack['keys']) => estimateNativeKeys({ id: 'x', name: 'x', smooth: true, keys }, { beatDur: 0.5 }, [], { errorTarget: 2e-4 });
    expect(laneTargets(songId, 'b')).toMatchObject({ bound: false, estimate: true, targets: [{ label: PREVIEW_NOT_BOUND }] });
    expect(laneTargets(songId, 'm').bound).toBe(false);
    expect(laneTargets(songId, 'a')).toMatchObject({ bound: true, estimate: true, why: PREVIEW_ESTIMATE_WHY });
    expect(showNativeEstimate()).toEqual({ total: 2 * est(tracks()[0].keys), songs: 1, notCounted: [] });
    expect(songDataFor(songId).lightactPresets).toEqual([before]);
    expect(checkTimeline).not.toHaveBeenCalled();
  });

  it('the saved layer ids place the rows only while the destination is the timeline they were read from — else every row counts', () => {
    // P5: a build before 0.25.0 keeps destLayerIds and destLayerIdsFor through a save that moves the destination
    const path = 'C:/Show/Moved by an older build.la';
    const rows = [row('r1', 'a', 1001, 'Opacity', 100), row('r2', 'b', 2001, 'Opacity', 200), row('p1', 'c', 3001, 'Opacity', 300)];
    const on10 = { ...preset({ projectPath: path, rows }), destLayerIds: [100, 200], destLayerIdsFor: 10, destLayerIdsProject: path, updatedAt: '2026-09-20T10:00:00.000Z' };
    const moved = { ...on10, destination: { groupId: 1, timelineId: 20, trackId: 22, layerId: 300 }, updatedAt: '2026-09-21T10:00:00.000Z' };
    const ids = (t: ReturnType<typeof songTargetsFrom>) => [...t.byLane].map(([k, l]) => [k, l.map((x) => x.id)]);
    const all = [['a', ['v:100:a']], ['b', ['v:200:b']], ['c', ['v:300:c']]];
    // read for the destination: the row on timeline 20 is parked
    expect(ids(songTargetsFrom(input({ catalog: null, preset: on10 })))).toEqual([['a', ['v:100:a']], ['b', ['v:200:b']]]);
    // the destination moved, the ids of timeline 10 beside it: they say nothing of timeline 20 — every row counts
    expect(ids(songTargetsFrom(input({ catalog: null, preset: moved })))).toEqual(all);
    // ids with no timeline beside them (the shape before this fix) say nothing either
    const { destLayerIdsFor: _for, ...bare } = on10;
    expect(ids(songTargetsFrom(input({ catalog: null, preset: bare })))).toEqual(all);
    // P11: nor ids of another project file — an older build carried the preset to another .la with the same group and
    // timeline ids — nor ids without their file; the same file spelled the other way round is that file
    expect(ids(songTargetsFrom(input({ catalog: null, preset: { ...on10, projectPath: 'D:/Tour/Other show.la' } })))).toEqual(all);
    const { destLayerIdsProject: _from, ...fileless } = on10;
    expect(ids(songTargetsFrom(input({ catalog: null, preset: fileless })))).toEqual(all);
    expect(ids(songTargetsFrom(input({ catalog: null, preset: { ...on10, projectPath: path.replace(/\//g, '\\') } })))).toEqual([['a', ['v:100:a']], ['b', ['v:200:b']]]);
    // a read of the project this app session still places them, whatever the ids say
    expect(ids(songTargetsFrom(input({ catalog: null, layout: twoTimelines(path), preset: moved })))).toEqual([['c', ['v:300:c']]]);
    // through the store: laneTargets and the show estimate count all three lanes, and the preset is only read
    songDataFor(songId).lightactPresets = [moved];
    const before = structuredClone(moved);
    const est = (keys: KfTrack['keys']) => estimateNativeKeys({ id: 'x', name: 'x', smooth: true, keys }, { beatDur: 0.5 }, [], { errorTarget: 2e-4 });
    expect(laneTargets(songId, 'c')).toMatchObject({ bound: true, estimate: true, why: PREVIEW_ESTIMATE_WHY, targets: [{ id: 'v:300:c' }] });
    expect(laneTargets(songId, 'a').bound).toBe(true);
    expect(showNativeEstimate()).toEqual({ total: est(tracks()[0].keys) + est(tracks()[1].keys) + est(tracks()[2].keys), songs: 1, notCounted: [] });
    expect(songDataFor(songId).lightactPresets).toEqual([before]);
    expect(checkTimeline).not.toHaveBeenCalled();
  });

  it('a preset saved before 0.25.0 has no layer ids: every saved row counts as before, and reading it never rewrites it', () => {
    const old = { ...preset({ projectPath: 'C:/Show/Old.la', rows: [row('r1', 'a', 1001, 'Opacity', 100), row('p1', 'b', 3001, 'Opacity', 300)] }), updatedAt: '2025-09-20T10:00:00.000Z' };
    expect('destLayerIds' in old).toBe(false);
    songDataFor(songId).lightactPresets = [old];
    const before = structuredClone(old);
    const est = (keys: KfTrack['keys']) => estimateNativeKeys({ id: 'x', name: 'x', smooth: true, keys }, { beatDur: 0.5 }, [], { errorTarget: 2e-4 });
    expect(laneTargets(songId, 'b')).toMatchObject({ bound: true, estimate: true, why: PREVIEW_ESTIMATE_WHY, targets: [{ id: 'v:300:b' }] });
    expect(showNativeEstimate().total).toBe(est(tracks()[0].keys) + est(tracks()[1].keys));
    expect(songDataFor(songId).lightactPresets).toEqual([before]);
    expect('destLayerIds' in songDataFor(songId).lightactPresets![0]).toBe(false);
  });

  it('a catalog LIGHTACT BRIDGE read and let go with no preview call in between still places the saved rows', () => {
    // P4: the preview remembers every catalog the panel holds, not only one a preview call happened to see
    const path = 'C:/Show/Let go.la';
    const saved = (p: string) => [{ ...preset({ projectPath: p, rows: [row('r1', 'a', 1001, 'Opacity', 100), row('p1', 'b', 3001, 'Opacity', 300)] }), updatedAt: '2026-09-20T10:00:00.000Z' }];
    songDataFor(songId).lightactPresets = saved(path);
    const est = (keys: KfTrack['keys']) => estimateNativeKeys({ id: 'x', name: 'x', smooth: true, keys }, { beatDur: 0.5 }, [], { errorTarget: 2e-4 });
    // the preview in use before the panel reads anything: nothing places the rows yet
    expect(laneTargets(songId, 'b').bound).toBe(true);
    // the panel reads the project and lets it go at once (it does so each time it opens, and on a failed read)
    useLightAct.setState({ catalog: twoTimelines(path), rev: 1 });
    useLightAct.setState({ catalog: null, rev: 2 });
    expect(laneTargets(songId, 'b')).toMatchObject({ bound: false, targets: [{ label: PREVIEW_NOT_BOUND }] });
    expect(laneTargets(songId, 'a').bound).toBe(true);
    expect(showNativeEstimate()).toEqual({ total: est(tracks()[0].keys), songs: 1, notCounted: [] });
    // ANOTHER PROJECT… reads a second file straight after the first: the first is still known
    const other = addSong('Strata', { presets: saved('C:/Show/X.la') });
    useLightAct.setState({ catalog: twoTimelines('C:/Show/X.la'), rev: 3 });
    useLightAct.setState({ catalog: twoTimelines('C:/Show/Y.la'), rev: 4 });
    expect(laneTargets(other, 'b').bound).toBe(false);
    expect(laneTargets(songId, 'b').bound).toBe(false);
    // the memory counts even when the store rev does not move (a memo keyed on it alone would miss the layout)
    const third = addSong('Encore', { presets: saved('C:/Show/Z.la') });
    expect(laneTargets(third, 'b').bound).toBe(true);
    useLightAct.setState({ catalog: twoTimelines('C:/Show/Z.la') });
    useLightAct.setState({ catalog: null });
    expect(laneTargets(third, 'b').bound).toBe(false);
    expect(checkTimeline).not.toHaveBeenCalled();
  });

  it('a lane no row binds: bound false, one ESTIMATE value target — and the moods that reach it and the routes that read it', () => {
    useLightAct.setState({ catalog: catalog(), songId, preset: preset(), reports: {} });
    const info = laneTargets(songId, 'c');
    expect([info.bound, info.estimate, info.why]).toEqual([false, true, PREVIEW_NOT_BOUND_WHY]);
    expect(laneTargets(songId, 'a').why).toBeUndefined();                                         // the project was read: the exact targets need no excuse
    expect(info.targets.map((x) => [x.kind, x.estimate, x.label, x.durationSeconds])).toEqual([['value', true, PREVIEW_NOT_BOUND, float32(8)]]);
    expect(info.targets[0].options).toEqual({ durationSeconds: float32(8), errorTarget: 2e-4, stepRampSeconds: 0.005 });
    expect(laneTargets(songId, 'a')).toMatchObject({ bound: true, estimate: false });
    expect(laneTargets(songId, 'e')).toMatchObject({ bound: true, targets: [] });
    // what else touches the lane
    useMoods.setState({ moods: [{ id: 'm1', name: 'Chaos', color: '#f00', weight: 0.3, mods: { 'name:loose': { gain: 1.5, offset: 0, invert: false } } } as Mood], rev: 1 });
    useRouting.setState({ mappings: [
      { id: 'map1', src: 'KEY·loose', curve: 'kf:c', color: '#fff', target: 'LightAct', addr: '/la/loose', kind: 'OSC', on: true, songId, argType: 'i' },
      { id: 'map2', src: 'KEY·loose', curve: 'kf:c', color: '#fff', target: 'LightAct', addr: '/la/elsewhere', kind: 'OSC', on: true, songId: 'another-song' },
      { id: 'map3', src: 'KEY·fade', curve: 'kf:a', color: '#fff', target: 'LightAct', addr: '/la/fade', kind: 'OSC', on: true, songId: null },
    ], rev: 1 });
    const again = laneTargets(songId, 'c');
    expect(again.moods).toEqual([{ name: 'Chaos', amount: '30 %' }]);
    expect(again.routes).toEqual([{ id: 'map1', address: '/la/loose', type: 'i' }]);
    expect(laneTargets(songId, 'a').routes).toEqual([{ id: 'map3', address: '/la/fade', type: 'f' }]);
  });
});

describe('laneHash — the key a preview result is kept under', () => {
  const base = () => previewSnapshot(songId, ['a', 'b'])!;
  const targets = (): LaneTarget[] => laneTargets(songId, 'a').targets;
  beforeEach(() => { useLightAct.setState({ catalog: catalog(), songId, preset: preset(), reports: {} }); });

  it('changes with a key\'s 4th decimal, a mood\'s fader, a rename (the mood key), the tempo map and the error target — not with another lane', () => {
    useMoods.setState({ moods: [{ id: 'm1', name: 'Chaos', color: '#f00', weight: 0.3, mods: { 'name:fade': { gain: 1.5, offset: 0, invert: false } } } as Mood], rev: 1 });
    const s = base();
    const h = laneHash(s, 'a', targets());
    expect(h).toMatch(/^[0-9a-f]{16}$/);
    expect(laneHash(base(), 'a', targets())).toBe(h);                                              // the same lane, the same hash
    const edit = (fn: (x: typeof s) => void) => { const c = structuredClone(s); fn(c); return laneHash(c, 'a', targets()); };
    expect(edit((x) => { x.tracks[0].keys[1][1] = 0.9001; })).not.toBe(h);
    expect(edit((x) => { x.moods[0].weight = 0.31; })).not.toBe(h);
    expect(edit((x) => { x.tracks[0].name = 'fade 2'; })).not.toBe(h);                            // the mood no longer reaches it
    expect(edit((x) => { x.timing.tempoMap = [{ start: 0, bpm: 120 }, { start: 3, bpm: 121 }]; })).not.toBe(h);
    expect(edit((x) => { x.timing.beatDur = 0.5001; })).not.toBe(h);
    expect(edit((x) => { x.tracks[0].smooth = false; })).not.toBe(h);
    expect(laneHash(s, 'a', targets().map((t) => ({ ...t, options: { ...t.options!, errorTarget: 1e-4 } })))).not.toBe(h);
    // another lane, and a mood that does not reach this one, change nothing
    expect(edit((x) => { x.tracks[1].keys[0][1] = 0.123; })).toBe(h);
    expect(edit((x) => { x.moods.push({ weight: 0.9, mods: { 'name:gamma': { gain: 0, offset: 1, invert: true } } }); })).toBe(h);
  });
});

/** A worker as the preview drives one: it answers a bakeEach request the way lightactBake.worker.ts does. */
class FakeWorker {
  static made = 0;
  static terminated = 0;
  static requests: BakeEachRequest[] = [];
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: { message: string }) => void) | null = null;
  private dead = false;
  constructor() { FakeWorker.made++; }
  postMessage(req: BakeEachRequest) {
    FakeWorker.requests.push(req);
    setTimeout(() => {
      if (this.dead) return;
      const outcomes = bakeEach(req, (done, total, id) => this.onmessage?.({ data: { type: 'eachProgress', done, total, id } }));
      this.onmessage?.({ data: { type: 'eachResult', outcomes } });
    }, 0);
  }
  terminate() { this.dead = true; FakeWorker.terminated++; }
}

describe('the preview\'s bakes: one session worker, never the UI thread', () => {
  beforeEach(() => { FakeWorker.made = 0; FakeWorker.terminated = 0; FakeWorker.requests = []; useLightAct.setState({ catalog: catalog(), songId, preset: preset(), reports: {} }); });

  it('refuses without a worker, and bakes nothing here instead', async () => {
    expect(typeof Worker).toBe('undefined');                                                        // jsdom has none
    await expect(runLanePreview(songId, 'a')).rejects.toThrow(PREVIEW_NEEDS_WORKER);
    await expect(runLanePreviews(songId, ['a', 'm'])).rejects.toThrow('the export preview needs its worker — reload the app');
    expect([vi.mocked(bakeLane).mock.calls.length, vi.mocked(bakeLaneDetailed).mock.calls.length, vi.mocked(bakeChoiceLane).mock.calls.length]).toEqual([0, 0, 0]);
  });

  it('one request per call on ONE worker; the results are the export\'s bakes, lane by lane, with their hash', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const progress: number[] = [];
    const first = await runLanePreviews(songId, ['a', 'm', 'c'], { onProgress: (done) => progress.push(done) });
    expect(FakeWorker.made).toBe(1);
    expect(FakeWorker.requests).toHaveLength(1);
    expect(FakeWorker.requests[0].jobs.map((j) => [j.kind, j.trackId])).toEqual([['value', 'a'], ['value', 'a'], ['choice', 'm'], ['choice', 'm'], ['value', 'c']]);
    expect(progress).toEqual([1, 2, 3, 4, 5]);
    const a = first.find((r) => r.trackId === 'a')!;
    const snap = previewSnapshot(songId, ['a', 'm', 'c'])!;
    expect(a.hash).toBe(laneHash(snap, 'a', laneTargets(songId, 'a').targets));
    expect([a.estimate, a.sourceKeys]).toEqual([false, 3]);
    const expected = bakeLane(snap, 'a', bakeOptionsFor(preset(), { runtime_duration_seconds: D2 }));
    const onClip = a.targets.find((t) => t.target.layerId === 200)!.outcome;
    expect(onClip.ok && onClip.kind === 'value' && [onClip.summary.nativeKeyCount, onClip.summary.maxErrorAfterOneSave]).toEqual([expected.nativeKeyCount, expected.maxErrorAfterOneSave]);
    expect(first.find((r) => r.trackId === 'c')!).toMatchObject({ estimate: true, targets: [{ target: { label: PREVIEW_NOT_BOUND } }] });
    // a second call: the same worker, a second request
    const second = await runLanePreview(songId, 'b');
    expect([FakeWorker.made, FakeWorker.requests.length]).toEqual([1, 2]);
    expect(second.targets.map((t) => t.outcome.ok)).toEqual([true]);
    // CANCEL terminates it; the next run makes a new one
    cancelPreviewWorker();
    expect(FakeWorker.terminated).toBe(1);
    await runLanePreview(songId, 'b');
    expect(FakeWorker.made).toBe(2);
  });

  it('two calls at once are answered in order; CANCEL (or an abort) rejects what is waiting', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const [x, y] = await Promise.all([runLanePreview(songId, 'a'), runLanePreview(songId, 'b')]);
    expect([x.trackId, y.trackId, FakeWorker.made]).toEqual(['a', 'b', 1]);
    const waiting = runLanePreviews(songId, ['a', 'b']);
    cancelPreviewWorker();
    await expect(waiting).rejects.toMatchObject({ code: 'CANCELLED' });
    const abort = new AbortController();
    const aborted = runLanePreview(songId, 'a', { signal: abort.signal });
    abort.abort();
    await expect(aborted).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(FakeWorker.terminated).toBe(2);
  });

  it('a song whose timing is not known yet is refused, never baked on a guess', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const blind = addSong('Blind', { analysis: false });
    await expect(runLanePreview(blind, 'a')).rejects.toThrow(/Blind: its beat length is not known yet/);
    expect(FakeWorker.made).toBe(0);
  });
});

describe('showNativeEstimate — the show against the 2,000,000 one EXPORT ALL takes', () => {
  it('sums the bound value lanes of every song with a saved preset, and names a song whose timing is not known', () => {
    const sine: KfTrack['keys'] = Array.from({ length: 65 }, (_, i) => [i * 0.5, i % 2 ? 0.95 : 0.05]);
    const lanes = () => [lane('a', 'fade', sine), lane('b', 'gamma', [[0, 0.5, 'linear'], [12, 0.8]]), lane('c', 'loose', sine)];
    const p = (rows: LaBindingRow[]) => [{ ...preset({ rows }), updatedAt: '2026-09-20T10:00:00.000Z' }];
    useApp.setState({ songs: [], activeSong: 0 });
    const one = addSong('One', { lanes: lanes(), presets: p([row('r1', 'a', 1001, 'Opacity', 100), row('r2', 'a', 2001, 'Opacity', 200), row('r4', 'c', 1005, 'Mapping', 100, { choices: MAPPINGS })]) });
    const two = addSong('Two', { dur: 16, lanes: lanes(), presets: p([row('r3', 'b', 1003, 'Gamma', 100)]) });
    addSong('Blind', { analysis: false, lanes: lanes(), presets: p([row('r1', 'a', 1001, 'Opacity', 100)]) });
    addSong('Nothing bound', { lanes: lanes() });
    setActiveSong(one);
    const est = (keys: KfTrack['keys']) => estimateNativeKeys({ id: 'x', name: 'x', smooth: true, keys }, { beatDur: 0.5 }, [], { errorTarget: 2e-4 });
    const got = showNativeEstimate();
    // One: the fade lane twice (two layers), the Mapping (a CHOICE) not counted · Two: the gamma lane · Blind: named
    expect(got).toEqual({ total: 2 * est(sine) + est([[0, 0.5, 'linear'], [12, 0.8]]), songs: 2, notCounted: ['Blind'] });
    expect(got.total).toBeGreaterThan(100);
    // with a read project: the songs EXPORT ALL takes (a session whose check passes), and nothing else
    expect(E.songId).toBe(one);
    const mine = songDataFor(one).lightactPresets![0];
    const check = checkTimeline({ catalog: catalog(), reports: new Map(), preset: mine, tracks: lanes(), groups: [], songDurationSeconds: 8 });
    expect(check.ok).toBe(true);
    useLightAct.setState({ catalog: catalog(), songId: one, preset: mine, reports: {}, check, sessions: {}, skipped: [], rev: 5 });
    expect(showNativeEstimate()).toEqual({ total: 2 * est(sine), songs: 1, notCounted: [] });
    useLightAct.setState({ skipped: [one], rev: 6 });                                                // left out of EXPORT ALL on purpose
    expect(showNativeEstimate()).toEqual({ total: 0, songs: 0, notCounted: [] });
    void two;
  });
});
