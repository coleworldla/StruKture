/**
 * One derivation of a bake's options [0.25.0], and the export preview held to the export itself: what PREVIEW EXPORT
 * bakes for a lane is, number for number, what runLightActBatch bakes and writes into the package.
 */
import { describe, expect, it } from 'vitest';
import { bakeInline, bakeInWorker, bakeOptionsFor, choiceBakeArgs, errorTargetOf, runLightActBatch, stepRampSecondsOf, type BakeRunner, type HelperRunner, type HelperRunOptions } from './lightactJob';
import { BakeError, choiceHeight, DEFAULT_STEP_RAMP_SECONDS, float32, type BakedComponent, type BakeOptions } from './lightactBake';
import { bakeEach, type BakeEachJob, type BakeEachOutcome } from './lightactBakeEach';
import { songTargetsFrom, type LaneTarget } from './lightactPreview';
import { captureSnapshot, newPreset, type CheckMood } from './lightactExport';
import { DEFAULT_ERROR_TARGET, type LaBindingRow, type LaCatalog, type LaVariable, type LightActExportPreset } from './lightactTypes';
import type { KfTrack, ParameterGroup } from './state';

describe('the bake\'s options: one derivation, the rules EXPORT always had', () => {
  // efcc896's inline rules, word for word (runLightActBatch before 0.25.0)
  const oldErrorTarget = (p: Pick<LightActExportPreset, 'errorTarget'>) => p.errorTarget || DEFAULT_ERROR_TARGET;
  const oldStepRamp = (p: Pick<LightActExportPreset, 'stepRampMs'>) => (p.stepRampMs && p.stepRampMs > 0 ? p.stepRampMs / 1000 : DEFAULT_STEP_RAMP_SECONDS);

  it('errorTargetOf, stepRampSecondsOf and bakeOptionsFor on every way a preset says it (0, unset, set)', () => {
    const layer = { runtime_duration_seconds: float32(169.7) };
    for (const errorTarget of [0, undefined, 2e-4]) for (const stepRampMs of [undefined, 0, 5]) {
      const p = { errorTarget: errorTarget as number, stepRampMs };
      expect(errorTargetOf(p)).toBe(oldErrorTarget(p));
      expect(stepRampSecondsOf(p)).toBe(oldStepRamp(p));
      expect(bakeOptionsFor(p, layer)).toEqual({ durationSeconds: layer.runtime_duration_seconds, errorTarget: oldErrorTarget(p), stepRampSeconds: oldStepRamp(p) });
    }
    expect([errorTargetOf({ errorTarget: 0 }), stepRampSecondsOf({ stepRampMs: 0 }), stepRampSecondsOf({ stepRampMs: 5 })]).toEqual([1e-4, 0.001, 0.005]);
  });

  it('choiceBakeArgs: the layer\'s duration and one band per choice', () => {
    const layer = { runtime_duration_seconds: float32(7.5) };
    expect(choiceBakeArgs({ choices: [{ id: 1, name: 'a' }, { id: 2, name: 'b' }, { id: 3, name: 'c' }] }, layer)).toEqual({ durationSeconds: float32(7.5), count: 3 });
    expect(choiceBakeArgs({ choices: [] }, layer).count).toBe(0);
  });
});

// ---------- a two-layer timeline with value and CHOICE rows ----------

const BUILD = '4.16.0-0-geeb329161';
const D1 = float32(8), D2 = float32(7.5);
const MAPPINGS = [{ id: 7001, name: 'Stage centre' }, { id: 7002, name: 'IMAG left' }, { id: 7003, name: 'IMAG right' }];
const BLENDS = Array.from({ length: 21 }, (_, i) => ({ id: i, name: String(i) }));
const variable = (id: number, name: string, o: Partial<LaVariable> = {}): LaVariable => ({ id, name, variable_group_id: 102, variable_group_name: 'Notch', native_type: 1, curves: [{ id: id + 1, index: 0, native_type: 1 }], import_supported: true, unsupported_reason: null, ...o });
const catalog: LaCatalog = {
  schema: 'lightact.curve-targets.v1', project_path: 'C:/Show/Show.la', project_sha256: 'f'.repeat(64), lightact_version: BUILD, writer_version: BUILD, notes: [],
  groups: [{ id: 1, name: 'Show', timelines: [{ id: 10, name: 'Fathom', tracks: [
    { id: 12, name: 'Track 1', index: 0, layers: [{ id: 100, name: 'Notch', start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: D1, variables: [
      variable(1001, 'Opacity'), variable(1003, 'Gamma'), variable(1007, 'Contrast'), variable(1009, 'Level'),
      variable(1005, 'Mapping', { native_type: 89, import_supported: false, unsupported_reason: 'a reference', reference: { options: MAPPINGS, current: 7001, keyed: false } }),
    ] }] },
    { id: 13, name: 'Track 2', index: 1, layers: [{ id: 200, name: 'Clip', start_seconds: 0, duration_seconds: 7.5, runtime_duration_seconds: D2, variables: [
      variable(2001, 'Opacity', { variable_group_name: 'Render' }),
      variable(2003, 'Blend', { variable_group_name: 'Render', native_type: 2, import_supported: false, unsupported_reason: 'a numbered choice', reference: { kind: 'enum', options: BLENDS, current: 0, keyed: false, min: 0, max: 20 } }),
    ] }] },
  ] }] }],
};
const row = (id: string, sourceTrackId: string, variableId: number, variableName: string, layerId: number, o: Partial<LaBindingRow> = {}): LaBindingRow => ({ id, sourceTrackId, variableId, curveId: variableId + 1, variableName, layerId, ...o });
const ROWS = [
  row('r1', 'a', 1001, 'Opacity', 100), row('r2', 'a', 2001, 'Opacity', 200), row('r3', 's', 1003, 'Gamma', 100), row('r7', 'k', 1009, 'Level', 100),
  row('r4', 'm', 1005, 'Mapping', 100, { choices: MAPPINGS }),
  row('r5', 'm', 2003, 'Blend', 200, { choices: [{ id: 0, name: '0' }, { id: 17, name: '17' }, { id: 8, name: '8' }] }),
];
// choices on a control that takes a value: its verdict is 'error'
const ERROR_ROW = row('r6', 'e', 1007, 'Contrast', 100, { choices: [{ id: 7001, name: 'Stage centre' }] });
const preset = (rows: LaBindingRow[]): LightActExportPreset => ({ ...newPreset('C:/Show/Show.la', 'lp1'), destination: { groupId: 1, timelineId: 10, trackId: 12, layerId: 100 }, holdToLayerEnd: true, errorTarget: 5e-5, stepRampMs: 2, rows });
const lane = (id: string, name: string, keys: KfTrack['keys']): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: true, keys });
const tracks: KfTrack[] = [
  lane('a', 'fade', [[0, 0.05], [3, 0.95, 'easeout'], [3.5, 0.2, 'bend:0.35'], [9, 0.8, 'linear'], [15, 0.1]]),
  // STEPPED jumps, two of them closer than the 2 ms ramp (one merged jump), a cut drawn key-on-key
  lane('s', 'strobe', [[0, 0.2, 'stepped'], [2, 0.9, 'stepped'], [4, 0.3, 'stepped'], [4.002, 0.7, 'stepped'], [6, 1], [6, 0.1, 'easein'], [12, 0.6]]),
  lane('k', 'level', []),
  lane('m', 'look', [[0, 0, 'stepped'], [3, 1, 'stepped'], [6, 0.5, 'linear'], [12, 0.1]]),
  lane('e', 'contrast', [[0, 0.2], [8, 0.6]]),
];
const groups: ParameterGroup[] = [{ id: 'g1', label: 'Level', kind: 'float', linkKeyEdits: false, components: [{ id: 'c1', label: '', scalarTrackId: 'k', units: '', authoredRange: [0, 1], constantValue: 0.42 }] }];
const moods: CheckMood[] = [{ name: 'Chaos', weight: 0.4, mods: { 'name:fade': { gain: 1.6, offset: -0.2, invert: false } } }];
const snapshot = captureSnapshot({ songId: 'song', songTitle: 'Fathom', durationSeconds: 8, beatDur: 0.5, tracks, groups, moods: moods.map((m, i) => ({ id: `m${i}`, color: '#fff', ...m })) });
const layerOf = (id: number) => catalog.groups[0].timelines[0].tracks.flatMap((t) => t.layers).find((l) => l.id === id)!;

interface Recorded { options: BakeOptions; trackIds: string[]; lanes: BakedComponent[] }
async function batch(p: LightActExportPreset) {
  const recorded: Recorded[] = [];
  const bake: BakeRunner = async (snap, trackIds, options, onProgress, signal) => {
    const lanes = await bakeInline(snap, trackIds, options, onProgress, signal);
    recorded.push({ options, trackIds, lanes });
    return lanes;
  };
  const staged: Record<string, string>[] = [];
  const runner = {
    available: async () => ({ ok: true }),
    run: async <T,>(request: Record<string, unknown>, o: HelperRunOptions = {}) => { expect(request.command).toBe('validate'); staged.push(o.files ?? {}); return {} as T; },
    readText: async () => '',
  } as HelperRunner;
  const result = await runLightActBatch({ runner, bake, catalog, appVersion: 'test', projectName: 'Show', mode: 'package', songs: [{ snapshot, tracks, groups, reports: new Map(), preset: p, showOffset: '00:00:00:00', moods }] });
  return { result, recorded, staged };
}

const jobOf = (trackId: string, t: LaneTarget): BakeEachJob => (t.kind === 'value'
  ? { id: `${trackId}|${t.id}`, kind: 'value', trackId, options: t.options! }
  : { id: `${trackId}|${t.id}`, kind: 'choice', trackId, durationSeconds: t.durationSeconds, count: t.count!, entries: t.entries });

describe('the export preview bakes what EXPORT bakes [0.25.0]', () => {
  it('runLightActBatch asks bakeOptionsFor for every value bake: each layer its own duration, the preset\'s error target and step ramp', async () => {
    const p = preset(ROWS);
    const { result, recorded } = await batch(p);
    expect(result.state).toBe('ready');
    expect(recorded.map((r) => r.options.durationSeconds)).toEqual([D1, D2]);
    for (const r of recorded) expect(r.options).toEqual(bakeOptionsFor(p, layerOf(r.options.durationSeconds === D1 ? 100 : 200)));
    expect(recorded[0].options).toEqual({ durationSeconds: D1, errorTarget: 5e-5, stepRampSeconds: 0.002 });
  });

  it('THE EQUALITY: bakeEach over songTargetsFrom gives, per lane and layer, the batch\'s bake number for number, the package\'s key times, and its CHOICE switches and native keys', async () => {
    const p = preset(ROWS);
    const { result, recorded, staged } = await batch(p);
    expect(result.state).toBe('ready');
    const targets = songTargetsFrom({ catalog, preset: p, report: null, reports: {}, tracks, groups, durationSeconds: 8, moods });
    expect(targets.estimate).toBe(false);
    const jobs: BakeEachJob[] = [...targets.byLane].flatMap(([trackId, list]) => list.map((t) => jobOf(trackId, t)));
    const outcomes = new Map<string, BakeEachOutcome>(bakeEach({ type: 'bakeEach', snapshot, jobs }).map((o) => [o.id, o]));
    const pkg = JSON.parse(staged[0]['package.json']) as { packages: { target: { layer_id: number }; duration_seconds: number; parameters: { components: { variable_id: number; keys: [number, number, string][] }[] }[] }[]; references: { layer_id: number; variable_id: number; kind?: string; keys: number[][] }[] };

    // value lanes: one per (lane, layer), exactly the batch's
    const values = [...targets.byLane].flatMap(([trackId, list]) => list.filter((t) => t.kind === 'value').map((t) => ({ trackId, t })));
    expect(values.map((v) => `${v.trackId}@${v.t.layerId}`).sort()).toEqual(recorded.flatMap((r) => r.lanes.map((b) => `${b.trackId}@${r.options.durationSeconds === D1 ? 100 : 200}`)).sort());
    for (const { trackId, t } of values) {
      const r = recorded.find((x) => x.options.durationSeconds === t.durationSeconds)!;
      expect(t.options).toEqual(r.options);
      const baked = r.lanes.find((b) => b.trackId === trackId)!;
      const o = outcomes.get(`${trackId}|${t.id}`)!;
      if (!o.ok || o.kind !== 'value') throw new Error(`${trackId} did not bake`);
      const { packageKeys, nativeKeys, trackId: _id, ...numbers } = baked;
      expect(o.summary).toEqual({ ...numbers, stepWindows: expect.any(Array), mergedAt: expect.any(Array) });
      expect(o.summary.mergedAt).toHaveLength(baked.mergedJumps);
      expect(Array.from(o.ticks)).toEqual(nativeKeys.map((k) => k[0] * t.durationSeconds));
      // … and the times the package carries for the control, to the bit
      const layerPkg = pkg.packages.find((x) => x.target.layer_id === t.layerId)!;
      const variableId = ROWS.find((x) => x.id === t.rowId)!.variableId;
      const component = layerPkg.parameters.flatMap((x) => x.components).find((c) => c.variable_id === variableId)!;
      expect(Array.from(o.ticks)).toEqual(component.keys.map((k) => k[0]));
      expect(component.keys.map((k) => k[0])).toEqual(packageKeys.map((k) => k[0]));
    }
    expect(values.some((v) => { const o = outcomes.get(`${v.trackId}|${v.t.id}`); return o?.ok && o.kind === 'value' && o.summary.mergedJumps > 0 && o.summary.steps > 0; })).toBe(true);

    // CHOICE rows: the switches the package references carry, and the tuples the helper writes from them
    const choices = [...targets.byLane].flatMap(([trackId, list]) => list.filter((t) => t.kind === 'choice').map((t) => ({ trackId, t })));
    expect(choices.map((c) => c.t.rowId)).toEqual(['r4', 'r5']);
    expect(pkg.references).toHaveLength(2);
    for (const { trackId, t } of choices) {
      const r = ROWS.find((x) => x.id === t.rowId)!;
      const ref = pkg.references.find((x) => x.variable_id === r.variableId && x.layer_id === t.layerId)!;
      const o = outcomes.get(`${trackId}|${t.id}`)!;
      if (!o.ok || o.kind !== 'choice') throw new Error(`${trackId} did not bake`);
      const enumerated = ref.kind === 'enum';
      expect(o.switches.map((s) => (enumerated ? [s.seconds, r.choices![s.band].id] : [s.seconds, r.choices![s.band].id, choiceHeight(s.band, r.choices!.length)]))).toEqual(ref.keys);
      expect([o.nativeKeys, o.nativeExact, o.enumError]).toEqual([enumerated ? 2 * ref.keys.length : ref.keys.length + 1, true, undefined]);
    }
    expect(pkg.references.map((x) => x.kind ?? 'object')).toEqual(['object', 'enum']);
  });

  it('a refused bake says where: the worker\'s refusal carries its time, and the batch puts it on the issue — the words unchanged', async () => {
    // through a worker: the error message's time comes back on the BakeError
    const worker = { onmessage: null as ((e: { data: unknown }) => void) | null, onerror: null, terminate: () => undefined, postMessage() { setTimeout(() => this.onmessage?.({ data: { type: 'error', code: 'RESOURCE_LIMIT', message: 'fade: more than 50 keys would be needed — raise the error target or simplify the lane', trackId: 'a', atSeconds: 12.5 } }), 0); } };
    const refused = bakeInWorker(() => worker as unknown as Worker)(snapshot, ['a'], bakeOptionsFor(preset(ROWS), layerOf(100)), () => undefined);
    await expect(refused).rejects.toBeInstanceOf(BakeError);
    await expect(refused).rejects.toMatchObject({ code: 'RESOURCE_LIMIT', trackId: 'a', atSeconds: 12.5, message: 'fade: more than 50 keys would be needed — raise the error target or simplify the lane' });
    // through the batch: a lane whose keys are out of order stops the export AT the key, on the issue it leaves
    const backwards = tracks.map((t) => (t.id === 's' ? { ...t, keys: [[0, 0.2], [6, 0.9], [4, 0.5]] as KfTrack['keys'] } : t));
    const snap2 = captureSnapshot({ songId: 'song', songTitle: 'Fathom', durationSeconds: 8, beatDur: 0.5, tracks: backwards, groups, moods: [] });
    const runner = { available: async () => ({ ok: true }), run: async () => { throw new Error('nothing is staged after a refusal'); }, readText: async () => '' } as HelperRunner;
    const out = await runLightActBatch({ runner, catalog, appVersion: 'test', projectName: 'Show', mode: 'package', songs: [{ snapshot: snap2, tracks: backwards, groups, reports: new Map(), preset: preset(ROWS), showOffset: '00:00:00:00', moods: [] }] });
    expect(out.state).toBe('failed');
    const issue = out.songs[0].issues.find((i) => i.code === 'INVALID_KEYS')!;
    expect(issue).toMatchObject({ severity: 'error', trackId: 's', rowId: 'r3', message: 'strobe: its keys are not in time order (beat 4) — re-sort or re-enter them' });
    expect(issue.atSeconds).toBe(2);                                                               // beat 4 at 120 BPM
    expect(out.error!.message).toBe(issue.message);
  });

  it('a row the check refuses is an issue in both — EXPORT is blocked by it, the preview names it — and a target in neither', async () => {
    const withError = preset([...ROWS, ERROR_ROW]);
    const blocked = await batch(withError);
    expect(blocked.result.state).toBe('failed');
    expect(blocked.recorded).toEqual([]);                                                               // nothing was baked for it, or at all
    expect(blocked.result.songs[0].issues.filter((i) => i.rowId === 'r6').map((i) => [i.code, i.severity])).toEqual([['UNSUPPORTED_NATIVE_TYPE', 'error']]);
    const t = songTargetsFrom({ catalog, preset: withError, report: null, reports: {}, tracks, groups, durationSeconds: 8, moods });
    expect(t.issues.filter((i) => i.rowId === 'r6').map((i) => [i.code, i.severity, i.trackId])).toEqual([['UNSUPPORTED_NATIVE_TYPE', 'error', 'e']]);
    expect([...t.byLane.values()].flat().some((x) => x.rowId === 'r6')).toBe(false);
    expect(t.byLane.get('e')).toEqual([]);
    // every other lane's targets are what they are without it
    const clean = songTargetsFrom({ catalog, preset: preset(ROWS), report: null, reports: {}, tracks, groups, durationSeconds: 8, moods });
    for (const id of ['a', 's', 'k', 'm']) expect(t.byLane.get(id)).toEqual(clean.byLane.get(id));
  });
});
