/**
 * P8 [0.25.0] — a lane may drive several controls of ONE layer (LIGHTACT BRIDGE's '+ CONTROL'): the batch bakes it once
 * per layer and writes those keys once per ROW, and the helper's 2,000,000 counts every copy. The preview's target of
 * that lane on that layer stands for every one of those rows (`controls`), and the totals — this song, the show — count
 * the lane once per control, as EXPORT writes it. The fixture is lightactOptions.test's: lane a bound by r1 → Opacity
 * and r3 → Gamma, both on layer 100.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { bakeInline, runLightActBatch, type BakeRunner, type HelperRunner, type HelperRunOptions } from './lightactJob';
import { float32 } from './lightactBake';
import { bakeEach, type BakeEachJob } from './lightactBakeEach';
import { showNativeEstimate, songTargetsFrom, type LaneTarget } from './lightactPreview';
import { songNativeEstimate } from './kfPreview';
import { captureSnapshot, checkTimeline, newPreset, type CheckMood } from './lightactExport';
import { useLightAct } from './lightactStore';
import { estimateNativeKeys } from './kfGen/cost';
import { useMoods } from './moods';
import { setActiveSong, songDataFor, type KfTrack, type ParameterGroup } from './state';
import { useApp } from '@/store/app';
import type { Analysis } from './analysis';
import type { LaBindingRow, LaCatalog, LaVariable, LightActExportPreset } from './lightactTypes';

const BUILD = '4.16.0-0-geeb329161';
const D1 = float32(8), D2 = float32(7.5);
const variable = (id: number, name: string, o: Partial<LaVariable> = {}): LaVariable => ({ id, name, variable_group_id: 102, variable_group_name: 'Notch', native_type: 1, curves: [{ id: id + 1, index: 0, native_type: 1 }], import_supported: true, unsupported_reason: null, ...o });
const catalog: LaCatalog = {
  schema: 'lightact.curve-targets.v1', project_path: 'C:/Show/Show.la', project_sha256: 'f'.repeat(64), lightact_version: BUILD, writer_version: BUILD, notes: [],
  groups: [{ id: 1, name: 'Show', timelines: [{ id: 10, name: 'Fathom', tracks: [
    { id: 12, name: 'Track 1', index: 0, layers: [{ id: 100, name: 'Notch', start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: D1, variables: [
      variable(1001, 'Opacity'), variable(1003, 'Gamma'), variable(1007, 'Contrast'),
    ] }] },
    { id: 13, name: 'Track 2', index: 1, layers: [{ id: 200, name: 'Clip', start_seconds: 0, duration_seconds: 7.5, runtime_duration_seconds: D2, variables: [
      variable(2001, 'Opacity', { variable_group_name: 'Render' }),
    ] }] },
  ] }] }],
};
const row = (id: string, sourceTrackId: string, variableId: number, variableName: string, layerId: number): LaBindingRow => ({ id, sourceTrackId, variableId, curveId: variableId + 1, variableName, layerId });
const preset = (rows: LaBindingRow[]): LightActExportPreset => ({ ...newPreset('C:/Show/Show.la', 'lp1'), destination: { groupId: 1, timelineId: 10, trackId: 12, layerId: 100 }, holdToLayerEnd: true, errorTarget: 5e-5, stepRampMs: 2, rows });
const lane = (id: string, name: string, keys: KfTrack['keys']): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: true, keys });
const FADE: KfTrack['keys'] = [[0, 0.05], [3, 0.95, 'easeout'], [3.5, 0.2, 'bend:0.35'], [9, 0.8, 'linear'], [15, 0.1]];
const tracks: KfTrack[] = [lane('a', 'fade', FADE), lane('b', 'gamma', [[0, 0.5, 'linear'], [12, 0.8]])];
const groups: ParameterGroup[] = [];
const moods: CheckMood[] = [{ name: 'Chaos', weight: 0.4, mods: { 'name:fade': { gain: 1.6, offset: -0.2, invert: false } } }];
const snapshot = captureSnapshot({ songId: 'song', songTitle: 'Fathom', durationSeconds: 8, beatDur: 0.5, tracks, groups, moods: moods.map((m, i) => ({ id: `m${i}`, color: '#fff', ...m })) });
// the two-control fan-out: lane a → Opacity and Gamma of layer 100
const FAN = [row('r1', 'a', 1001, 'Opacity', 100), row('r3', 'a', 1003, 'Gamma', 100)];

async function batch(p: LightActExportPreset) {
  const bake: BakeRunner = (snap, trackIds, options, onProgress, signal) => bakeInline(snap, trackIds, options, onProgress, signal);
  const staged: Record<string, string>[] = [];
  const runner = {
    available: async () => ({ ok: true }),
    run: async <T,>(request: Record<string, unknown>, o: HelperRunOptions = {}) => { expect(request.command).toBe('validate'); staged.push(o.files ?? {}); return {} as T; },
    readText: async () => '',
  } as HelperRunner;
  const result = await runLightActBatch({ runner, bake, catalog, appVersion: 'test', projectName: 'Show', mode: 'package', songs: [{ snapshot, tracks, groups, reports: new Map(), preset: p, showOffset: '00:00:00:00', moods }] });
  // (one layer and no CHOICE row: the package itself — else a bundle of them)
  type Package = { parameters: { components: { variable_id: number; keys: unknown[] }[] }[] };
  const doc = staged.length ? JSON.parse(staged[0]['package.json']) as Package & { packages?: Package[] } : null;
  const components = doc ? (doc.packages ?? [doc]).flatMap((x) => x.parameters.flatMap((q) => q.components)) : [];
  // what la_transaction._check_package_limits sums against the 2,000,000: every component of every package
  return { result, components, helperCount: components.reduce((n, c) => n + c.keys.length, 0) };
}
const jobOf = (trackId: string, t: LaneTarget): BakeEachJob => ({ id: `${trackId}|${t.id}`, kind: 'value', trackId, options: t.options! });
/** What the preview says EXPORT writes: each value target's bake, once per control it stands for. */
function previewed(targets: readonly { trackId: string; t: LaneTarget }[]): number {
  const outcomes = bakeEach({ type: 'bakeEach', snapshot, jobs: targets.map(({ trackId, t }) => jobOf(trackId, t)) });
  return outcomes.reduce((n, o, i) => n + (o.ok && o.kind === 'value' ? o.summary.nativeKeyCount * (targets[i].t.controls ?? 1) : 0), 0);
}
const valueTargets = (byLane: Map<string, LaneTarget[]>) => [...byLane].flatMap(([trackId, list]) => list.filter((t) => t.kind === 'value').map((t) => ({ trackId, t })));

describe('a lane driving several controls of one layer is counted once per control [0.25.0]', () => {
  it('the two-control fixture of the review: ONE target stands for both rows, and the count of the preview is the count of the staged package', async () => {
    const p = preset(FAN);
    const { result, components, helperCount } = await batch(p);
    expect(result.state).toBe('ready');
    expect(components.map((c) => c.variable_id).sort()).toEqual([1001, 1003]);                      // the keys go out twice
    expect(result.nativeKeys).toBe(helperCount);
    const t = songTargetsFrom({ catalog, preset: p, report: null, reports: {}, tracks, groups, durationSeconds: 8, moods });
    expect(t.byLane.get('a')!.map((x) => [x.id, x.label, x.controls])).toEqual([['v:100:a', 'Track 1 › Notch · Opacity · Gamma', 2]]);
    expect(previewed(valueTargets(t.byLane))).toBe(helperCount);
    // the ESTIMATE (no project read): the same one target of the layer, standing for both saved rows
    const est = songTargetsFrom({ catalog: null, preset: p, report: null, reports: {}, tracks, groups, durationSeconds: 8, moods });
    expect(est.byLane.get('a')!.map((x) => [x.id, x.label, x.controls])).toEqual([['v:100:a', 'Opacity · Gamma', 2]]);
  });

  it('two controls on one layer and one on another: each target of a layer its own count, and the sum is the count of the helper', async () => {
    const p = preset([...FAN, row('r2', 'a', 2001, 'Opacity', 200), row('r4', 'b', 1007, 'Contrast', 100)]);
    const { result, helperCount } = await batch(p);
    expect(result.state).toBe('ready');
    const t = songTargetsFrom({ catalog, preset: p, report: null, reports: {}, tracks, groups, durationSeconds: 8, moods });
    expect(t.byLane.get('a')!.map((x) => [x.id, x.controls])).toEqual([['v:100:a', 2], ['v:200:a', 1]]);
    expect(t.byLane.get('b')!.map((x) => [x.id, x.controls])).toEqual([['v:100:b', 1]]);
    expect(previewed(valueTargets(t.byLane))).toBe(helperCount);
    const est = songTargetsFrom({ catalog: null, preset: p, report: null, reports: {}, tracks, groups, durationSeconds: 8, moods });
    expect(est.byLane.get('a')!.map((x) => [x.id, x.controls])).toEqual([['v:100:a', 2], ['v:200:a', 1]]);
  });
});

describe('the totals count the lane once per control — with the project read and without [0.25.0]', () => {
  let songId = '';
  const est = (keys: KfTrack['keys']) => estimateNativeKeys({ id: 'x', name: 'x', smooth: true, keys }, { beatDur: 0.5 }, [], { errorTarget: 5e-5 });
  beforeEach(() => {
    useLightAct.setState({ catalog: null, preset: null, reports: {}, sessions: {}, songId: null, skipped: [], rev: 0 });
    useMoods.setState({ moods: [], rev: 0 });
    useApp.setState({ songs: [], activeSong: 0 });
    const i = useApp.getState().addSong({ name: 'Fathom', dur: 8, bpm: 120, nEv: 0, source: '' });
    songId = useApp.getState().songs[i].id;
    const d = songDataFor(songId);
    d.analysis = { dur: 8, beatDur: 0.5, bpm: 120 } as Analysis;
    d.kfTracks = tracks.map((tr) => ({ ...tr, keys: tr.keys.map((k) => [...k] as KfTrack['keys'][number]) }));
    d.paramGroups = [];
    d.lightactPresets = [{ ...preset(FAN), updatedAt: '2026-09-20T10:00:00.000Z' }];
    setActiveSong(songId);
  });

  it('the ESTIMATE from the saved preset: this song and the show are two copies of the lane', () => {
    expect(songNativeEstimate(songId)).toBe(2 * est(FADE));
    expect(showNativeEstimate()).toEqual({ total: 2 * est(FADE), songs: 1, notCounted: [] });
  });

  it('with the catalog read and the check passing: the same — the count EXPORT ALL takes', () => {
    const mine = songDataFor(songId).lightactPresets![0];
    const check = checkTimeline({ catalog, reports: new Map(), preset: mine, tracks, groups, songDurationSeconds: 8 });
    expect(check.ok).toBe(true);
    expect(check.rows.filter((r) => r.row.sourceTrackId === 'a' && !r.row.excluded)).toHaveLength(2);
    useLightAct.setState({ catalog, songId, preset: mine, reports: {}, check, sessions: {}, skipped: [], rev: 1 });
    expect(songNativeEstimate(songId)).toBe(2 * est(FADE));
    expect(showNativeEstimate()).toEqual({ total: 2 * est(FADE), songs: 1, notCounted: [] });
  });
});
