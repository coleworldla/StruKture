/**
 * Export to LightAct — the job: check → bake (off the UI thread) → stage the package → the
 * helper's backup-then-copy transaction → verify what it wrote against what was predicted.
 *
 * The helper is reached through a `HelperRunner`: the native bridge in the desktop app
 * (lightactHelper.ts), a child process in the end-to-end test. Nothing in here touches the live
 * engine: the caller hands in a frozen snapshot, and every later step works from it.
 *
 * The job's claims stay separate. `complete` means a verified backup and a new sibling project
 * exist and the keys in it are the audited ones. It does not mean the copy was opened, played or
 * looked at — those are recorded by the user, never inferred from a file write.
 */
import { auditKeys, auditNativeKeys, auditSteps, bakeChoiceLane, bakeLane, BakeError, BAKER_VERSION, buildLaneModel, choiceHeight, choiceNativeKeys, enumNativeKeys, DEFAULT_STEP_RAMP_SECONDS, nativeKeysMatch, savedKeys, type BakedChoice, type BakedComponent, type BakeOptions, type NativeKey } from './lightactBake';
import { bakeKey, buildPackage, buildProvenance, checkTimeline, samePath, type CheckMood, type TimelineCheck } from './lightactExport';
import { snapshotConstant, type EvalSnapshot } from './parameterEvaluation';
import type { KfTrack, ParameterGroup } from './state';
import { DEFAULT_ERROR_TARGET, type ExportArtifacts, type ExportErrorCode, type ExportIssue, type ExportJobState, type ExportMilestones, type LaBindingReport, type LaBindingRow, type LaCatalog, type LaLayer, type LightActExportPreset } from './lightactTypes';
import type { BakeMessage, BakeRequest } from './lightactBake.worker';

// ---------- the bake's options: one derivation [0.25.0] ----------
// The export and the export preview (lightactPreview.ts) ask these four — never their own copy of the rules — so what the
// preview bakes is what EXPORT bakes (lightactOptions.test holds the two together).

/** The error a preset's lanes must stay under: its own, or the default when unset (0 included). */
export function errorTargetOf(preset: Pick<LightActExportPreset, 'errorTarget'>): number {
  return preset.errorTarget || DEFAULT_ERROR_TARGET;
}
/** How long a STEPPED jump's ramp is, in seconds: the preset's milliseconds when they are set and positive, else the default. */
export function stepRampSecondsOf(preset: Pick<LightActExportPreset, 'stepRampMs'>): number {
  return preset.stepRampMs && preset.stepRampMs > 0 ? preset.stepRampMs / 1000 : DEFAULT_STEP_RAMP_SECONDS;
}
/** A value lane's bake against one layer: the layer's float32 runtime duration, the preset's error target and step ramp. */
export function bakeOptionsFor(preset: Pick<LightActExportPreset, 'errorTarget' | 'stepRampMs'>, layer: Pick<LaLayer, 'runtime_duration_seconds'>): BakeOptions {
  return { durationSeconds: layer.runtime_duration_seconds, errorTarget: errorTargetOf(preset), stepRampSeconds: stepRampSecondsOf(preset) };
}
/** A CHOICE row's bake against one layer: the layer's duration, and as many bands as the row has choices. */
export function choiceBakeArgs(row: Pick<LaBindingRow, 'choices'>, layer: Pick<LaLayer, 'runtime_duration_seconds'>): { durationSeconds: number; count: number } {
  return { durationSeconds: layer.runtime_duration_seconds, count: row.choices?.length ?? 0 };
}

export interface HelperProgress { progress: number; stage: string; message: string }

export class HelperError extends Error {
  constructor(public code: ExportErrorCode, message: string, public detail: Record<string, unknown> = {}) { super(message); this.name = 'HelperError'; }
}

export interface HelperRunOptions {
  /** files to place in the job folder before the helper starts; a request value `{ $file: name }` becomes that file's path */
  files?: Record<string, string>;
  jobId?: string;
  onProgress?: (p: HelperProgress) => void;
  signal?: AbortSignal;
}

export interface HelperRunner {
  available(): Promise<{ ok: boolean; reason?: string }>;
  /** Runs one helper command; resolves with its `result`, rejects with a HelperError carrying the helper's code. */
  run<T>(request: Record<string, unknown>, options?: HelperRunOptions): Promise<T>;
  /** Large results are files: read one back as text. */
  readText(path: string): Promise<string>;
}

export function newJobId(now = new Date()): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  const stamp = `${now.getUTCFullYear()}${p(now.getUTCMonth() + 1)}${p(now.getUTCDate())}T${p(now.getUTCHours())}${p(now.getUTCMinutes())}${p(now.getUTCSeconds())}${p(now.getUTCMilliseconds(), 3)}Z`;
  const rnd = Array.from({ length: 8 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  return `${stamp}_${rnd}`;
}

// ---------- baking off the UI thread ----------

export type BakeRunner = (snapshot: EvalSnapshot, trackIds: string[], options: BakeOptions, onProgress: (done: number, total: number, lane: string) => void, signal?: AbortSignal) => Promise<BakedComponent[]>;

/** In-thread bake, yielding between lanes (tests, and the fallback when a worker cannot start). */
export const bakeInline: BakeRunner = async (snapshot, trackIds, options, onProgress, signal) => {
  const out: BakedComponent[] = [];
  for (let i = 0; i < trackIds.length; i++) {
    if (signal?.aborted) throw new HelperError('CANCELLED', 'Cancelled while evaluating.');
    out.push(bakeLane(snapshot, trackIds[i], options));
    onProgress(i + 1, trackIds.length, out[i].name);
    await new Promise((r) => setTimeout(r, 0));
  }
  return out;
};

/** The bake in a worker: the UI, playback and Cancel stay responsive on a dense export. */
export function bakeInWorker(makeWorker: () => Worker): BakeRunner {
  return (snapshot, trackIds, options, onProgress, signal) => new Promise<BakedComponent[]>((resolve, reject) => {
    let worker: Worker;
    try { worker = makeWorker(); } catch { bakeInline(snapshot, trackIds, options, onProgress, signal).then(resolve, reject); return; }
    const stop = () => { worker.terminate(); signal?.removeEventListener('abort', abort); };
    const abort = () => { stop(); reject(new HelperError('CANCELLED', 'Cancelled while evaluating.')); };
    signal?.addEventListener('abort', abort);
    worker.onerror = (e) => { stop(); reject(new HelperError('INTERNAL', e.message || 'The bake worker failed.')); };
    worker.onmessage = (event: MessageEvent<BakeMessage>) => {
      const m = event.data;
      if (m.type === 'progress') onProgress(m.done, m.total, m.lane);
      else if (m.type === 'result') { stop(); resolve(m.lanes); }
      else { stop(); reject(new BakeError(m.code as ExportErrorCode, m.message, m.trackId, m.atSeconds)); }
    };
    const request: BakeRequest = { type: 'bake', snapshot, trackIds, options };
    worker.postMessage(request);
  });
}

// ---------- the job ----------

export interface LaneAudit { trackId: string; lane: string; nativeKeys: number; written: boolean; maxErrorAsWritten: number; maxErrorAfterOneSave: number; /** STEPPED jumps that went out as ramps, and how far from the step's own time the new value arrives at worst (seconds) */ steps: number; maxStepArrivalError: number; /** stretches between two keys that are inside the bound in TIME, not in value (the lane is steeper there than LightAct's time grid can place), and what that bound allows (seconds) */ timedChords?: number; timingSeconds?: number; /** keys of the lane that lie after the layer's end and were left out */ keysAfterEnd?: number; /** jumps closer together than the ramp, exported as one with the jump after them */ mergedJumps?: number; /** a CHOICE row: how many times the object is set (the first key included) */ switches?: number }

export interface ExportResult {
  state: ExportJobState;
  jobId: string;
  /** the whole export: every layer of the timeline that has a binding (`check.layers`) */
  check: TimelineCheck;
  issues: ExportIssue[];
  artifacts: ExportArtifacts | null;
  milestones: ExportMilestones;
  audits: LaneAudit[];
  /** every lane's keys in the new project are the predicted ones and stay under the target, as written and after one Save */
  auditPassed: boolean;
  bakeMs: number;
  nativeKeys: number;
  error?: { code: ExportErrorCode; message: string; detail?: Record<string, unknown> };
}

export interface ExportJobInput {
  runner: HelperRunner;
  bake?: BakeRunner;
  snapshot: EvalSnapshot;
  tracks: readonly KfTrack[];
  groups: readonly ParameterGroup[];
  catalog: LaCatalog;
  /** the node graph of the preset's destination layer (a one-layer export) … */
  report?: LaBindingReport | null;
  /** … or of every layer of the timeline, by layer id */
  reports?: ReadonlyMap<number, LaBindingReport | null>;
  preset: LightActExportPreset;
  /** the mood stack the snapshot froze, by name: the check says what it bakes in (the snapshot keeps the faders, not the names) */
  moods?: readonly CheckMood[];
  appVersion: string;
  projectName: string;
  showOffset: string;
  /** 'package' stages and validates the package only: the result says Import pending, no project is written */
  mode?: 'export' | 'package';
  onState?: (state: ExportJobState, progress: number, message: string) => void;
  signal?: AbortSignal;
}

const NO_MILESTONES: ExportMilestones = { packageStaged: false, projectCopyCreated: false, opened: false, playbackChecked: false, visualResultAccepted: false };

interface HelperReport { status: string; job_id: string; source_path: string; source_sha256: string; backup_path: string; backup_sha256: string; output_path: string; output_sha256: string; package_path: string; package_sha256: string; native_keys_path: string; provenance_path: string; journal_path: string; report_path: string }
interface NativeKeysDoc { duration_seconds: number; components: { variable_id: number; curve_id: number; keys: number[][]; keys_after_one_save: number[][] }[] }
/** Several layers go to the helper as one bundle of strict packages — one per layer, one transaction, one new project. */
const BUNDLE_SCHEMA = 'strukture.lightact-curve-bundle.v1';

/** One song of an export: its frozen lanes, its bindings, the graphs of its timeline's layers. */
export interface ExportSongInput {
  snapshot: EvalSnapshot;
  tracks: readonly KfTrack[];
  groups: readonly ParameterGroup[];
  report?: LaBindingReport | null;
  reports?: ReadonlyMap<number, LaBindingReport | null>;
  preset: LightActExportPreset;
  showOffset: string;
  /**
   * the mood stack the snapshot froze, by name [0.23.1]: the job's own check names each mood that is up and reshapes a
   * lane going out, so the result, EXPORT ALL's per-song results and provenance.json say what the panel said
   */
  moods?: readonly CheckMood[];
}

/** Several songs — each into its own timeline — in ONE helper transaction: one backup, one new project [0.20.0]. */
export interface BatchJobInput extends Omit<ExportJobInput, 'snapshot' | 'tracks' | 'groups' | 'report' | 'reports' | 'preset' | 'showOffset' | 'moods'> {
  songs: ExportSongInput[];
}

export interface SongExportResult { songId: string; song: string; check: TimelineCheck; issues: ExportIssue[]; audits: LaneAudit[]; nativeKeys: number; bakeMs: number }

export interface BatchResult {
  state: ExportJobState;
  jobId: string;
  songs: SongExportResult[];
  artifacts: ExportArtifacts | null;
  milestones: ExportMilestones;
  auditPassed: boolean;
  bakeMs: number;
  nativeKeys: number;
  error?: { code: ExportErrorCode; message: string; detail?: Record<string, unknown>; songId?: string };
}

/** One song into one timeline: the batch of one. */
export async function runLightActExport(input: ExportJobInput): Promise<ExportResult> {
  const { snapshot, tracks, groups, report, reports, preset, showOffset, moods, ...rest } = input;
  const b = await runLightActBatch({ ...rest, songs: [{ snapshot, tracks, groups, report, reports, preset, showOffset, moods }] });
  const one = b.songs[0];
  return { state: b.state, jobId: b.jobId, check: one.check, issues: one.issues, artifacts: b.artifacts, milestones: b.milestones, audits: one.audits, auditPassed: b.auditPassed, bakeMs: b.bakeMs, nativeKeys: b.nativeKeys, error: b.error ? { code: b.error.code, message: b.error.message, detail: b.error.detail } : undefined };
}

export async function runLightActBatch(input: BatchJobInput): Promise<BatchResult> {
  const { runner, catalog } = input;
  const say = input.onState ?? (() => undefined);
  const jobId = newJobId();
  const many = input.songs.length > 1;
  const prepared = input.songs.map((song) => {
    // (with the moods it bakes in: the check the panel showed named them, the record of what was done names them too)
    const check = checkTimeline({ catalog, report: song.report, reports: song.reports, preset: song.preset, tracks: song.tracks, groups: song.groups, songDurationSeconds: song.snapshot.durationSeconds, moods: song.moods });
    const out: SongExportResult = { songId: song.snapshot.songId, song: song.snapshot.songTitle, check, issues: [...check.issues], audits: [], nativeKeys: 0, bakeMs: 0 };
    return { song, check, out, layers: check.layers.filter((l) => l.check.layer && l.check.rows.some((r) => !r.row.excluded)), rows: check.rows.filter((r) => !r.row.excluded),
      errorTarget: errorTargetOf(song.preset), stepRampSeconds: stepRampSecondsOf(song.preset),
      baked: new Map<string, BakedComponent>(), perLayer: new Map<number, Map<string, BakedComponent>>(), choices: new Map<string, BakedChoice>() };
  });
  const result: BatchResult = { state: 'failed', jobId, songs: prepared.map((p) => p.out), artifacts: null, milestones: { ...NO_MILESTONES }, auditPassed: false, bakeMs: 0, nativeKeys: 0 };
  const fail = (state: ExportJobState, code: ExportErrorCode, message: string, detail?: Record<string, unknown>, issue: Partial<ExportIssue> = {}, at = 0): BatchResult => {
    result.state = state;
    result.error = { code, message, detail, songId: prepared[at]?.out.songId };
    (prepared[at] ?? prepared[0])?.out.issues.push({ code, message, severity: 'error', ...issue });
    say(state, 1, message);
    return result;
  };
  if (!prepared.length) return fail('failed', 'INVALID_REQUEST', 'Nothing to export.');
  const blocked = prepared.findIndex((p) => !p.check.ok || !p.layers.length);
  if (blocked >= 0) return fail('failed', prepared[blocked].check.issues.find((i) => i.severity === 'error')?.code ?? 'INVALID_REQUEST', many ? `The export is blocked — see the binding list of ${prepared[blocked].out.song}.` : 'The export is blocked — see the binding list.', undefined, {}, blocked);
  // (one file may be spelled two ways - the file dialog gives backslashes, the helper's catalog forward slashes: samePath, never ===)
  if (prepared.some((p) => !samePath(p.song.preset.projectPath, prepared[0].song.preset.projectPath))) return fail('failed', 'INVALID_REQUEST', 'The songs of one export must go into one LightAct project.');
  // a layer takes one song: two songs mapped to one timeline would write the same curves twice
  const owner = new Map<number, number>();
  for (const [n, p] of prepared.entries()) for (const l of p.layers) {
    const first = owner.get(l.layerId);
    if (first !== undefined && first !== n) return fail('failed', 'DUPLICATE_DESTINATION', `${prepared[first].out.song} and ${p.out.song} both write ${l.label}. A timeline takes one song — map one of them to another timeline.`, undefined, {}, n);
    owner.set(l.layerId, n);
  }

  // evaluate: a lane is baked against the duration of the layer it goes to — once per layer
  say('evaluating', 0.02, 'evaluating the lanes');
  const started = performance.now();
  for (const [k, p] of prepared.entries()) {
    const t0 = performance.now();
    try {
      for (const [n, l] of p.layers.entries()) {
        for (const r of l.check.rows) if (!r.row.excluded && r.verdict === 'choice') { const a = choiceBakeArgs(r.row, l.check.layer!); p.choices.set(r.row.id, bakeChoiceLane(p.song.snapshot, r.row.sourceTrackId, a.durationSeconds, a.count)); }
        const laneIds = [...new Set(l.check.rows.filter((r) => !r.row.excluded && r.verdict !== 'choice').map((r) => r.row.sourceTrackId))];
        const options: BakeOptions = bakeOptionsFor(p.song.preset, l.check.layer!);
        const lanes = !laneIds.length ? [] : await (input.bake ?? bakeInline)(p.song.snapshot, laneIds, options, (done, total, lane) => say('evaluating', 0.02 + 0.4 * ((k + (n + done / total) / p.layers.length) / prepared.length), `${many ? `${p.out.song} · ` : ''}${p.layers.length > 1 ? `${l.label} · ` : ''}${lane} · ${done} of ${total}`), input.signal);
        const mine = new Map<string, BakedComponent>();
        for (const b of lanes) { mine.set(b.trackId, b); p.baked.set(bakeKey(l.layerId, b.trackId), b); }
        p.perLayer.set(l.layerId, mine);
      }
    } catch (e) {
      if (e instanceof HelperError && e.code === 'CANCELLED') return fail('cancelled', 'CANCELLED', e.message, undefined, {}, k);
      const b = e as BakeError;
      const row = p.rows.find((r) => r.row.sourceTrackId === b.trackId);
      // (where in the layer it stopped travels with the issue [0.25.0] — the message stays the baker's own)
      return fail('failed', b.code ?? 'INTERNAL', `${many ? `${p.out.song} · ` : ''}${b.message ?? String(e)}`, undefined, { trackId: b.trackId, rowId: row?.row.id, ...(typeof b.atSeconds === 'number' ? { atSeconds: b.atSeconds } : {}) }, k);
    }
    p.out.bakeMs = performance.now() - t0;
    p.out.nativeKeys = p.rows.reduce((n, r) => n + (r.verdict === 'choice' ? (p.choices.get(r.row.id)?.switches.length ?? 0) + 1 : p.baked.get(bakeKey(r.layerId, r.row.sourceTrackId))?.nativeKeyCount ?? 0), 0);
  }
  result.bakeMs = performance.now() - started;
  result.nativeKeys = prepared.reduce((n, p) => n + p.out.nativeKeys, 0);

  // stage + the helper's transaction: one strict package per layer — of every song — travel as one bundle
  const layerCount = prepared.reduce((n, p) => n + p.layers.length, 0);
  say('validating', 0.45, layerCount > 1 ? `staging ${layerCount} layers${many ? ` of ${prepared.length} songs` : ''} — one package each` : 'staging the package');
  const packages = prepared.flatMap((p) => p.layers.filter((l) => l.check.rows.some((r) => !r.row.excluded && r.verdict !== 'choice')).map((l) => buildPackage(catalog, l.check, l.preset, p.perLayer.get(l.layerId)!)));
  // reference curves: [seconds, object id, editor height] — written by the helper's la_reference, not the vendored Float writer
  const references = prepared.flatMap((p) => p.rows.filter((r) => r.verdict === 'choice').map((r) => {
    const b = p.choices.get(r.row.id)!;
    const n = r.row.choices!.length;
    const base = { name: `${r.lane?.label ?? r.row.sourceTrackId} → ${r.variable!.name}`, layer_id: r.layerId!, variable_id: r.row.variableId, curve_id: r.row.curveId, duration_seconds: p.layers.find((l) => l.layerId === r.layerId)!.check.layer!.runtime_duration_seconds };
    // a numbered choice (a Blend mode): [seconds, entry] — the helper turns the entry into the key's height; an object (a Mapping): [seconds, object id, editor height]
    return r.variable!.reference?.kind === 'enum'
      ? { ...base, kind: 'enum', keys: b.switches.map((s) => [s.seconds, r.row.choices![s.band].id]),
        // a Notch block's whole number LightAct left rangeless: the helper sets the block's range on the control
        ...(r.variable!.reference.fromBlock ? { range: [r.variable!.reference.min ?? 0, r.variable!.reference.max ?? 1] } : {}) }
      : { ...base, keys: b.switches.map((s) => [s.seconds, r.row.choices![s.band].id, choiceHeight(s.band, n)]) };
  }));
  const pkg = packages.length === 1 && !references.length ? packages[0] : { schema: BUNDLE_SCHEMA, packages, ...(references.length ? { references } : {}) };
  const provenances = prepared.map((p) => buildProvenance({ appVersion: input.appVersion, bakerVersion: BAKER_VERSION, projectName: input.projectName, snapshot: p.song.snapshot, showOffset: p.song.showOffset, catalog, check: p.check, preset: p.song.preset, report: p.layers[0].report, reports: p.layers.map((l) => l.report), baked: p.baked, bakeMs: p.out.bakeMs }));
  // one song: its record as it always was · several: one record per song under `songs`
  const provenance = many ? { generator: provenances[0].generator, batch: { songs: prepared.length, layers: layerCount }, songs: provenances } : provenances[0];
  const files = { 'package.json': JSON.stringify(pkg), 'provenance.json': JSON.stringify(provenance) };
  const projectPath = prepared[0].song.preset.projectPath;
  const expectedBlocks: { path: string; sha256: string }[] = [];
  for (const p of prepared) for (const b of p.check.expectedBlocks) if (!expectedBlocks.some((x) => x.path === b.path)) expectedBlocks.push(b);
  // the helper's own "complete" is not the job's: the keys it wrote are audited first
  const stageOf = (s: string): ExportJobState => (s === 'backing_up' ? s : s === 'writing_copy' || s === 'complete' ? 'writing_copy' : 'validating');
  const onProgress = (p: HelperProgress) => say(stageOf(p.stage), 0.45 + 0.45 * p.progress, p.message);
  try {
    if (input.mode === 'package') {
      await runner.run({ command: 'validate', project: projectPath, package: { $file: 'package.json' } }, { files, jobId, onProgress, signal: input.signal });
      result.milestones.packageStaged = true;
      result.state = 'ready';
      say('ready', 1, 'package validated — import pending: no project was written');
      return result;
    }
    const report = await runner.run<HelperReport>({ command: 'export', project: projectPath, package: { $file: 'package.json' }, provenance: { $file: 'provenance.json' }, job_id: jobId, expected_project_sha256: catalog.project_sha256, expected_blocks: expectedBlocks }, { files, jobId, onProgress, signal: input.signal });
    result.artifacts = { jobId: report.job_id, sourcePath: report.source_path, sourceSha256: report.source_sha256, backupPath: report.backup_path, backupSha256: report.backup_sha256, outputPath: report.output_path, outputSha256: report.output_sha256, packagePath: report.package_path, packageSha256: report.package_sha256, reportPath: report.report_path, provenancePath: report.provenance_path, nativeKeysPath: report.native_keys_path, journalPath: report.journal_path };
    result.milestones = { ...NO_MILESTONES, packageStaged: true, projectCopyCreated: true };
  } catch (e) {
    const h = e as HelperError;
    const state: ExportJobState = h.code === 'CANCELLED' ? 'cancelled' : h.code === 'STALE_PROJECT' || h.code === 'STALE_BLOCK' ? 'stale' : h.code === 'RECOVERY_REQUIRED' ? 'recovery_required' : 'failed';
    return fail(state, h.code ?? 'INTERNAL', h.message ?? String(e), h.detail);
  }

  // what was written is what was audited
  say('writing_copy', 0.93, 'checking the keys in the new project');
  try {
    const doc = JSON.parse(await runner.readText(result.artifacts.nativeKeysPath)) as NativeKeysDoc;
    for (const p of prepared) {
      const snapshot = p.song.snapshot;
      const durationOf = new Map(p.layers.map((l) => [l.layerId, l.check.layer!.runtime_duration_seconds]));
      for (const r of p.rows) {
        if (r.verdict === 'choice') {
          // a switch list has no error to bound: what was written is the predicted tuples, object ids and all, or it is not
          const ref = r.variable!.reference!;
          const want = ref.kind === 'enum' ? enumNativeKeys(p.choices.get(r.row.id)!, r.row.choices!.map((c) => c.id), ref.min ?? 0, ref.max ?? 1, ref.menu) : choiceNativeKeys(p.choices.get(r.row.id)!, r.row.choices!.map((c) => c.id));
          const got = doc.components.find((c) => c.variable_id === r.row.variableId && c.curve_id === r.row.curveId);
          const same = !!got && nativeKeysMatch(want, got.keys) && nativeKeysMatch(savedKeys(want), got.keys_after_one_save);
          p.out.audits.push({ trackId: r.row.sourceTrackId, lane: r.variable?.name ?? r.row.variableName, nativeKeys: got?.keys.length ?? 0, written: same, maxErrorAsWritten: 0, maxErrorAfterOneSave: 0, steps: 0, maxStepArrivalError: 0, switches: p.choices.get(r.row.id)!.switches.length });
          continue;
        }
        const b = p.baked.get(bakeKey(r.layerId, r.row.sourceTrackId))!;
        const D = durationOf.get(r.layerId!)!;
        const written = doc.components.find((c) => c.variable_id === r.row.variableId && c.curve_id === r.row.curveId);
        const tr = snapshot.tracks.find((t) => t.id === r.row.sourceTrackId)!;
        const model = buildLaneModel(tr, snapshot.timing, snapshot.moods, D, snapshotConstant(snapshot, tr.id), p.stepRampSeconds);
        const same = !!written && nativeKeysMatch(b.nativeKeys, written.keys) && nativeKeysMatch(savedKeys(b.nativeKeys), written.keys_after_one_save);
        // audited again from the writer's own numbers, not from the prediction
        // (in value — or, where the lane is steeper than LightAct's time grid can place, in time: see lightactBake's header)
        const audit = written ? auditKeys(model, written.keys, D, { target: p.errorTarget }) : null;
        const asWritten = audit ? audit.maxError : Infinity;
        const afterSave = written ? auditNativeKeys(model, written.keys_after_one_save as NativeKey[], D, { target: p.errorTarget, original: written.keys }) : Infinity;
        // the step criterion, again from what was written
        const arrival = written && model.steps.length ? Math.max(auditSteps(model, written.keys, D), auditSteps(model, written.keys_after_one_save, D)) : 0;
        p.out.audits.push({ trackId: tr.id, lane: r.variable?.name ?? b.name, nativeKeys: written?.keys.length ?? 0, written: same, maxErrorAsWritten: asWritten, maxErrorAfterOneSave: afterSave, steps: model.steps.length, maxStepArrivalError: arrival, timedChords: audit?.timedChords ?? 0, timingSeconds: b.timingSeconds, keysAfterEnd: model.keysAfterEnd, mergedJumps: model.mergedJumps });
      }
    }
    result.auditPassed = prepared.every((p) => p.out.audits.length > 0 && p.out.audits.every((a) => a.written && a.maxErrorAsWritten <= p.errorTarget && a.maxErrorAfterOneSave <= p.errorTarget));
  } catch (e) {
    return fail('failed', 'FIDELITY_LIMIT', `The project copy was written, but its keys could not be audited (${(e as Error).message}). Do not use ${result.artifacts.outputPath} until an export audits clean.`);
  }
  if (!result.auditPassed) return fail('failed', 'FIDELITY_LIMIT', `The project copy was written, but its keys are not the audited ones. Do not use ${result.artifacts.outputPath}; please report this export (job ${jobId}).`);
  result.state = 'complete';
  say('complete', 1, 'project copy created');
  return result;
}
