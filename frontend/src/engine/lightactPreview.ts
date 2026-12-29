/**
 * The export preview [0.25.0]: what EXPORT would do to a lane, said before anything is written — how many native keys
 * LightAct gets, where a bake would refuse and why, the steps and merged jumps, a CHOICE lane's switches — and, for
 * the whole show, how close EXPORT ALL comes to the 2,000,000 keys the helper takes in one export.
 *
 * It bakes what the export bakes. The targets are the batch's own (runLightActBatch): ONE checkTimeline per song
 * with the session the LIGHTACT BRIDGE panel read, the layers with a binding, one value bake per lane per layer
 * against that layer's float32 duration with bakeOptionsFor, one CHOICE bake per row with choiceBakeArgs and the row's
 * real entries. A row the check refuses (verdict 'error') is an issue, never a target. When the panel has not read the
 * project this session, the song's newest saved preset stands in and the targets are an ESTIMATE: the song's length
 * is the layer's, which a shorter layer can refuse — every such line says so. Its rows are the ones the batch would
 * write — the destination timeline's — whenever a read of the project this app session, or the preset itself (the
 * timeline's layers savePreset records from 0.25.0 on, with the id of the timeline and the project file they were read
 * from), says which layers that is; the rows the preset keeps for the project's OTHER timelines (savePreset's parked
 * ones) are not bound. A lane driving several controls of one layer is ONE bake there, which EXPORT writes once per
 * control: its target says how many (`controls`), and the totals count it that many times, as the helper does.
 *
 * The bakes run in ONE session worker (makeBakeWorker, the export's own), one `bakeEach` request per call, answered in
 * order; CANCEL terminates it and the next run makes a new one. Never on the UI thread: without a worker the preview
 * refuses. A lane's result is keyed by `laneHash` — the keys' exact bits, the moods that reach it, the tempo map and
 * the targets' options — so a result is known to be stale the moment any of them changes.
 *
 * Impure (the stores). Imported by shell/, panels/, engine/kfPreview.ts and engine/kfMoves.ts only; it reads nothing
 * at load, and its worker, its queue and its one listener on useLightAct (watchLayouts) are made on first use.
 */
import { batchSongs, makeBakeWorker, songContext, useLightAct } from './lightactStore';
import { captureSnapshot, checkTimeline, exportLanes, findTimeline, moodAmount, moodReach, optionLabel, rowLayerId, samePath, type CheckMood } from './lightactExport';
import { bakeOptionsFor, choiceBakeArgs, HelperError } from './lightactJob';
import type { BakeOptions } from './lightactBake';
import type { BakeEachJob, BakeEachOutcome, BakeEachRequest } from './lightactBakeEach';
import type { BakeEachMessage, BakeMessage } from './lightactBake.worker';
import { estimateNativeKeys } from './kfGen/cost';
import { moodKeyOf, snapshotConstant, type EvalSnapshot } from './parameterEvaluation';
import { useKeyframes } from './keyframes';
import { useMoods } from './moods';
import { useSections } from './sections';
import { routeActive, routeArgType, useRouting } from './routing';
import { E, songDataFor, type KfTrack, type ParameterGroup } from './state';
import { useApp } from '@/store/app';
import type { ExportIssue, LaBindingReport, LaCatalog, LightActExportPreset } from './lightactTypes';

/**
 * One bake of a lane: a value control of a layer, or a CHOICE row. `controls` (a value target of a bound lane) is how
 * many value rows of that layer the bake stands for — EXPORT writes its keys once per row, one package component each,
 * and the helper's 2,000,000 counts every copy [0.25.0].
 */
export interface LaneTarget { id: string; kind: 'value' | 'choice'; estimate: boolean; label: string; layerId?: number; rowId?: string; durationSeconds: number; options?: BakeOptions; count?: number; names?: string[]; entries?: { ids: number[]; enumRange?: { min: number; max: number; menu?: boolean } }; issues: ExportIssue[]; controls?: number }
export interface SongTargetsInput {
  catalog: LaCatalog | null; preset: LightActExportPreset | null; report: LaBindingReport | null; reports: Record<number, LaBindingReport | null>; tracks: readonly KfTrack[]; groups: readonly ParameterGroup[]; durationSeconds: number; moods?: readonly CheckMood[];
  /**
   * The ESTIMATE only (no `catalog`): a catalog of the preset's project read this app session, used for nothing but
   * which timeline a saved row is on — the rows on the destination timeline's layers are kept, as the batch keeps
   * them; a row on another timeline of it (parked) is not bound. Of another project file, or without the preset's
   * timeline, it places nothing. Unset (or placing nothing): the preset's own `destLayerIds` place the rows when they
   * were read from its destination timeline (`destLayerIdsFor`) of its own project file (`destLayerIdsProject`); a
   * preset saved before 0.25.0 has none, ids of another timeline or another file are not taken, and every saved row is
   * kept — without the project a parked row cannot be told from a row of the destination's second layer.
   */
  layout?: LaCatalog | null;
}
/**
 * `byLane` holds every lane a row binds — with an empty list when every row of it is refused by the check (the lane
 * IS bound, and nothing of it can be baked). `issues` are the check's, lane-less ones first, then lane by lane.
 */
export interface SongTargets { estimate: boolean; why?: string; byLane: Map<string, LaneTarget[]>; issues: ExportIssue[] }
export interface LaneTargetInfo { songId: string; trackId: string; bound: boolean; estimate: boolean; why?: string; targets: LaneTarget[]; moods: { name: string; amount: string }[]; routes: { id: string; address: string; type: 'f' | 'i' }[] }
export interface LanePreviewResult { songId: string; trackId: string; hash: string; estimate: boolean; sourceKeys: number; ms: number; targets: { target: LaneTarget; outcome: BakeEachOutcome }[] }

export const PREVIEW_ESTIMATE_WHY = 'ESTIMATE — LIGHTACT BRIDGE has not read the project: the song\'s length stands in for the layer\'s (a shorter layer can refuse what passes here)';
export const PREVIEW_NOT_BOUND = 'not bound — as a value control';
export const PREVIEW_NOT_BOUND_WHY = 'ESTIMATE — no LightAct control is bound to this lane: it is baked as a value control on a layer as long as the song';
export const PREVIEW_NEEDS_WORKER = 'the export preview needs its worker — reload the app';

// ---------- targets, as the batch picks them ----------

/** The check's issues with each lane's together, in the order of the lanes; what is about no lane comes first. */
function byLaneOrder(issues: readonly ExportIssue[], tracks: readonly KfTrack[]): ExportIssue[] {
  const order = new Map(tracks.map((t, i) => [t.id, i]));
  const rank = (i: ExportIssue) => (i.trackId === undefined ? -1 : order.get(i.trackId) ?? tracks.length);
  return issues.map((issue, i) => ({ issue, i })).sort((a, b) => rank(a.issue) - rank(b.issue) || a.i - b.i).map((x) => x.issue);
}

/**
 * Which saved rows the batch would write, as far as `layout` tells: a row on a layer of the preset's destination
 * timeline (checkTimeline's `here`), or on a layer that is nowhere in the project any more — chooseDestination lets
 * such a row follow its control onto the timeline, which only the node graphs can decide, so the estimate keeps it. A
 * row on a layer of the project's other timelines is parked there and never written. Without a layout of the
 * preset's own project file, or when its timeline is not in it, the preset's own word is taken: the destination
 * timeline's layers as savePreset recorded them from the catalog it saved against (`destLayerIds`, 0.25.0) — a row
 * on none of them was parked when it was saved — as long as they were read from the timeline that is its destination
 * now (`destLayerIdsFor`), in the project file that is its own now (`destLayerIdsProject`, samePath). A build before
 * 0.25.0 keeps every field through a save that moves the destination, or through a carry of the preset to another
 * .la (whose timeline may have the same group and timeline ids, and other layers), and ids of another timeline or
 * file would read the rows EXPORT writes as parked: such ids, and ids without their timeline or file, are not taken.
 * A preset saved before 0.25.0 has no such field, and nothing adds it on load: in each of these cases every one of
 * its rows is kept, as before — never an undercount (the ESTIMATE's label already says it is one) — until the
 * project is read.
 */
function onDestination(preset: LightActExportPreset, layout: LaCatalog | null): (row: LightActExportPreset['rows'][number]) => boolean {
  const timeline = layout && layout.project_path && samePath(layout.project_path, preset.projectPath) ? findTimeline(layout, preset.destination) : null;
  if (layout && timeline) {
    const here = new Set(timeline.layers.map((l) => l.layer.id));
    const anywhere = new Set(layout.groups.flatMap((g) => g.timelines.flatMap((t) => t.tracks.flatMap((k) => k.layers.map((l) => l.id)))));
    return (r) => { const id = rowLayerId(r, preset); return here.has(id) || !anywhere.has(id); };
  }
  const theirs = preset.destLayerIdsFor === preset.destination.timelineId && !!preset.destLayerIdsProject && samePath(preset.destLayerIdsProject, preset.projectPath);
  if (!preset.destLayerIds || !theirs) return () => true;
  const saved = new Set(preset.destLayerIds);
  return (r) => saved.has(rowLayerId(r, preset));
}

/**
 * The targets of one song's lanes. With a catalog and a preset: the batch's, from ONE checkTimeline. Without: an
 * ESTIMATE from the preset given (the newest saved one — songTargets picks it), every layer as long as the song, its
 * rows the destination timeline's when a `layout` or the preset's saved `destLayerIds` (of that timeline and file)
 * place them. Either way a value target of a layer stands for every value row of the lane on it (`controls`).
 */
export function songTargetsFrom(input: SongTargetsInput): SongTargets {
  const { catalog, preset } = input;
  const byLane = new Map<string, LaneTarget[]>();
  const bind = (trackId: string, t?: LaneTarget) => { const list = byLane.get(trackId) ?? []; if (t) list.push(t); byLane.set(trackId, list); };
  if (catalog && preset) {
    const reports = new Map(Object.entries(input.reports).map(([id, r]) => [Number(id), r]));
    const check = checkTimeline({ catalog, report: input.report, reports, preset, tracks: input.tracks, groups: input.groups, songDurationSeconds: input.durationSeconds, moods: input.moods });
    const aboutRows = (ids: readonly string[]) => check.issues.filter((i) => i.rowId !== undefined && ids.includes(i.rowId));
    // a lane with a row that goes out is bound, whatever the check says of the row
    for (const r of check.rows) if (!r.row.excluded) bind(r.row.sourceTrackId);
    // the batch's layers: those with a binding that is not left out
    for (const l of check.layers) {
      const layer = l.check.layer;
      if (!layer || !l.check.rows.some((r) => !r.row.excluded)) continue;
      // value rows: one bake per lane on this layer, against this layer's duration (a refused row is no target) — written
      // once per row, as buildPackage does: the target stands for each of them
      const values = l.check.rows.filter((r) => !r.row.excluded && r.verdict !== 'choice' && r.verdict !== 'error');
      for (const trackId of new Set(values.map((r) => r.row.sourceTrackId))) {
        const mine = values.filter((r) => r.row.sourceTrackId === trackId);
        bind(trackId, {
          id: `v:${l.layerId}:${trackId}`, kind: 'value', estimate: false, label: `${l.label} · ${mine.map((r) => r.variable?.name ?? r.row.variableName).join(' · ')}`,
          layerId: l.layerId, rowId: mine[0].row.id, durationSeconds: layer.runtime_duration_seconds, options: bakeOptionsFor(preset, layer), issues: aboutRows(mine.map((r) => r.row.id)),
          controls: mine.length,
        });
      }
      // CHOICE rows: one switch list each, with the control's real entries
      for (const r of l.check.rows) {
        if (r.row.excluded || r.verdict !== 'choice' || !r.variable?.reference || !r.row.choices) continue;
        const ref = r.variable.reference;
        const a = choiceBakeArgs(r.row, layer);
        bind(r.row.sourceTrackId, {
          id: `c:${r.row.id}`, kind: 'choice', estimate: false, label: `${l.label} · ${r.variable.name}`, layerId: l.layerId, rowId: r.row.id,
          durationSeconds: a.durationSeconds, count: a.count, names: r.row.choices.map((c) => optionLabel(r.variable!, ref.options.find((o) => o.id === c.id) ?? c)),
          entries: { ids: r.row.choices.map((c) => c.id), ...(ref.kind === 'enum' ? { enumRange: { min: ref.min ?? 0, max: ref.max ?? 1, ...(ref.menu ? { menu: true } : {}) } } : {}) },
          issues: aboutRows([r.row.id]),
        });
      }
    }
    return { estimate: false, byLane, issues: byLaneOrder(check.issues, input.tracks) };
  }
  if (!preset) return { estimate: true, why: PREVIEW_ESTIMATE_WHY, byLane, issues: [] };
  // ESTIMATE: the saved rows the batch would write, every layer as long as the song (float32, as the catalog gives a layer's)
  const lanes = new Set(input.tracks.map((t) => t.id));
  const written = onDestination(preset, input.layout ?? null);
  const layer = { runtime_duration_seconds: Math.fround(input.durationSeconds) };
  const named = (r: LightActExportPreset['rows'][number]) => `${r.variableGroup ? `${r.variableGroup} · ` : ''}${r.variableName || `control ${r.variableId}`}`;
  const values = new Map<string, LaneTarget>();
  for (const r of preset.rows) {
    if (r.excluded || !lanes.has(r.sourceTrackId) || !written(r)) continue;
    bind(r.sourceTrackId);
    const layerId = rowLayerId(r, preset);
    if (r.choices) {
      if (!r.choices.length) continue;                                                // nothing picked yet: the check refuses such a row
      const a = choiceBakeArgs(r, layer);
      bind(r.sourceTrackId, { id: `c:${r.id}`, kind: 'choice', estimate: true, label: named(r), layerId, rowId: r.id, durationSeconds: a.durationSeconds, count: a.count, names: r.choices.map((c) => optionLabel({ name: r.variableName }, c)), issues: [] });
      continue;
    }
    const key = `${layerId}:${r.sourceTrackId}`;
    const same = values.get(key);
    // one bake per lane per layer, as the batch — written once per row
    if (same) { same.label += ` · ${named(r)}`; same.controls = (same.controls ?? 1) + 1; continue; }
    const t: LaneTarget = { id: `v:${key}`, kind: 'value', estimate: true, label: named(r), layerId, rowId: r.id, durationSeconds: layer.runtime_duration_seconds, options: bakeOptionsFor(preset, layer), issues: [], controls: 1 };
    values.set(key, t);
    bind(r.sourceTrackId, t);
  }
  return { estimate: true, why: PREVIEW_ESTIMATE_WHY, byLane, issues: [] };
}

/** The song's newest saved preset — the one LIGHTACT BRIDGE opens with (openLightActExport's rule). */
function newestPreset(songId: string): LightActExportPreset | null {
  return [...(songDataFor(songId).lightactPresets ?? [])].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt)).pop() ?? null;
}

// eslint-disable-next-line no-var
var memo: Map<string, { key: string; value: SongTargets }> | undefined;
// the projects LIGHTACT BRIDGE read this app session, newest first, one per file, as their layout only (a layer's
// controls are left out): which timeline a layer is on stays known after the panel lets its catalog go (it does so
// each time it opens, on a failed read, and when ANOTHER PROJECT… reads a second file). Session state, never saved — a
// handful of files is plenty: the songs' newest presets point at one or two
// eslint-disable-next-line no-var
var layouts: LaCatalog[] | undefined;
// the catalog the newest layout was taken from, and a count that moves with every layout taken (the memo's key)
// eslint-disable-next-line no-var
var layoutFrom: LaCatalog | null | undefined;
// eslint-disable-next-line no-var
var layoutsRev: number | undefined;
// the one listener on useLightAct that feeds them, registered on the preview's first use (nothing runs at load)
// eslint-disable-next-line no-var
var layoutWatch: (() => void) | undefined;
const LAYOUTS_KEPT = 8;

function rememberLayout(catalog: LaCatalog | null): void {
  const path = catalog?.project_path;
  if (!catalog || !path || catalog === layoutFrom) return;
  layoutFrom = catalog;
  const layout: LaCatalog = { ...catalog, groups: catalog.groups.map((g) => ({ ...g, timelines: g.timelines.map((t) => ({ ...t, tracks: t.tracks.map((k) => ({ ...k, layers: k.layers.map((l) => ({ ...l, variables: [] })) })) })) })) };
  layouts = [layout, ...(layouts ?? []).filter((c) => !samePath(c.project_path ?? '', path))].slice(0, LAYOUTS_KEPT);
  layoutsRev = (layoutsRev ?? 0) + 1;
}
const layoutOf = (projectPath: string): LaCatalog | null => layouts?.find((c) => samePath(c.project_path ?? '', projectPath)) ?? null;

/**
 * Every catalog LIGHTACT BRIDGE holds is remembered the moment it arrives — not only one some preview call happens to
 * run beside (a panel that reads a project and lets it go before a lane asks would otherwise have placed nothing).
 * One listener, registered on the first use and kept for the app session. A catalog read before the preview's first
 * use is not seen; the read saved the song's preset with its timeline's layers (savePreset's destLayerIds), which
 * place its rows in its stead.
 */
function watchLayouts(): void {
  if (layoutWatch) return;
  rememberLayout(useLightAct.getState().catalog);
  layoutWatch = useLightAct.subscribe((s) => rememberLayout(s.catalog));
}

/**
 * One song's targets from what this session knows: the LIGHTACT BRIDGE session of the song (the panel's own when it is
 * the song in view) with the catalog it read — else the newest saved preset, as an ESTIMATE, its rows placed on their
 * timelines by the last read of its project this app session, or by the timeline layers the preset was saved with.
 * Memoised per song on the revs of what they depend on, so a panel full of lanes costs one check per song.
 */
export function songTargets(songId: string): SongTargets {
  watchLayouts();
  const s = useLightAct.getState();
  const key = `${s.rev}|${layoutsRev ?? 0}|${useKeyframes.getState().rev}|${useMoods.getState().rev}|${useSections.getState().rev}|${E.songId ?? ''}|${useApp.getState().songs.length}`;
  memo ??= new Map();
  const hit = memo.get(songId);
  if (hit && hit.key === key) return hit.value;
  const value = computeSongTargets(songId);
  memo.set(songId, { key, value });
  return value;
}

function computeSongTargets(songId: string): SongTargets {
  const c = songContext(songId);
  if (!c) return { estimate: true, why: 'the song is not in the set list', byLane: new Map(), issues: [] };
  const s = useLightAct.getState();
  const session = s.songId === songId ? { preset: s.preset, reports: s.reports } : s.sessions[songId];
  const common = { report: null, tracks: c.tracks, groups: c.groups, durationSeconds: c.duration, moods: useMoods.getState().moods };
  if (s.catalog && session?.preset) return songTargetsFrom({ ...common, catalog: s.catalog, preset: session.preset, reports: session.reports });
  const preset = newestPreset(songId);
  return songTargetsFrom({ ...common, catalog: null, preset, reports: {}, layout: preset ? layoutOf(preset.projectPath) : null });
}

/** Everything the preview says about one lane: its targets (or the 'not bound' estimate), the moods that reach it, the routes that read it. */
export function laneTargets(songId: string, trackId: string): LaneTargetInfo {
  const t = songTargets(songId);
  const c = songContext(songId);
  const list = t.byLane.get(trackId);
  const bound = list !== undefined;
  let targets = list ?? [];
  if (!bound) {
    // a lane no row binds is baked as a value control on a layer as long as the song, with the song's export options
    const layer = { runtime_duration_seconds: Math.fround(c?.duration ?? 0) };
    const s = useLightAct.getState();
    const preset = (s.songId === songId ? s.preset : s.sessions[songId]?.preset) ?? newestPreset(songId) ?? { errorTarget: 0 };
    targets = [{ id: `u:${trackId}`, kind: 'value', estimate: true, label: PREVIEW_NOT_BOUND, durationSeconds: layer.runtime_duration_seconds, options: bakeOptionsFor(preset, layer), issues: [] }];
  }
  const lane = c ? exportLanes(c.tracks, c.groups).find((l) => l.track.id === trackId) : undefined;
  const moods = moodReach(useMoods.getState().moods, lane ? [lane] : []).map((r) => ({ name: r.mood.name, amount: moodAmount(r.mood.weight) }));
  const routes = useRouting.getState().mappings.filter((m) => m.curve === `kf:${trackId}` && routeActive(m, songId)).map((m) => ({ id: m.id, address: m.addr, type: routeArgType(m) }));
  return { songId, trackId, bound, estimate: t.estimate || !bound, why: !bound ? PREVIEW_NOT_BOUND_WHY : t.estimate ? t.why : undefined, targets, moods, routes };
}

/** What an export of these lanes would freeze (runExport's captureSnapshot), trimmed to them and the parameters that own them. Null while the song's timing is unknown. */
export function previewSnapshot(songId: string, trackIds: readonly string[]): EvalSnapshot | null {
  const c = songContext(songId);
  if (!c?.timing) return null;
  const want = new Set(trackIds);
  return captureSnapshot({
    songId: c.id, songTitle: c.song.name, durationSeconds: c.duration, beatDur: c.timing.beatDur, tempoMap: c.timing.tempoMap,
    tracks: c.tracks.filter((t) => want.has(t.id)), groups: c.groups.filter((g) => g.components.some((x) => want.has(x.scalarTrackId))), moods: useMoods.getState().moods,
  });
}

// ---------- the hash a result is kept under ----------

/**
 * FNV-1a (two 32-bit streams, 64 bits) over everything a lane's bake depends on: every key's beat and value as their
 * float64 bits and its mode string, the lane's smoothing, its mood key and the moods that reshape it (weight and
 * shaping), its constant, the beat length and the tempo map, and each target's options, count, entries and the
 * controls it is written to (a second control on the layer is another export of it). Never keysSig: a key moved in
 * its 4th decimal is another bake.
 */
export function laneHash(snapshot: EvalSnapshot, trackId: string, targets: readonly LaneTarget[]): string {
  let a = 0x811c9dc5, b = 0x01000193 ^ 0x5bd1e995;
  const f64 = new Float64Array(1);
  const u8 = new Uint8Array(f64.buffer);
  const byte = (x: number) => { a = Math.imul(a ^ x, 0x01000193); b = Math.imul(b ^ x, 0x01000193); };
  const num = (x: number | undefined) => { if (x === undefined) { byte(0xfe); return; } f64[0] = x; for (let i = 0; i < 8; i++) byte(u8[i]); };
  const str = (s: string | undefined) => { if (s === undefined) { byte(0xfd); return; } for (let i = 0; i < s.length; i++) { const code = s.charCodeAt(i); byte(code & 0xff); byte(code >>> 8); } byte(0); };
  const tr = snapshot.tracks.find((t) => t.id === trackId);
  str(trackId);
  if (tr) {
    num(tr.keys.length);
    for (const k of tr.keys) { num(k[0]); num(k[1]); str(k[2]); }
    byte(tr.smooth ? 1 : 0);
    const key = moodKeyOf(tr);
    str(key);
    for (const m of snapshot.moods) { const mod = m.mods[key]; if (!mod) continue; num(m.weight); num(mod.gain); num(mod.offset); byte(mod.invert ? 1 : 0); }
  } else byte(0xff);
  num(snapshotConstant(snapshot, trackId));
  num(snapshot.timing.beatDur);
  for (const r of snapshot.timing.tempoMap ?? []) { num(r.start); num(r.bpm); num(r.anchor); }
  for (const t of targets) {
    str(t.id); str(t.kind); num(t.durationSeconds);
    num(t.options?.durationSeconds); num(t.options?.errorTarget); num(t.options?.stepRampSeconds); num(t.options?.maxPointsPerLane); num(t.options?.maxAttempts);
    num(t.count);
    num(t.controls);
    for (const id of t.entries?.ids ?? []) num(id);
    num(t.entries?.enumRange?.min); num(t.entries?.enumRange?.max); num(t.entries?.enumRange?.menu ? 1 : 0);
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

// ---------- the session worker ----------

interface Pending { resolve: (outcomes: BakeEachOutcome[]) => void; reject: (e: Error) => void; onProgress?: (done: number, total: number, id: string) => void; done?: () => void }
// (made on first use and replaced after CANCEL; `var`: nothing here may be read before the module has run)
// eslint-disable-next-line no-var
var previewWorker: Worker | null | undefined;
// eslint-disable-next-line no-var
var queue: Pending[] | undefined;

const cancelled = () => new HelperError('CANCELLED', 'the export preview was cancelled');

function settleAll(error: Error): void {
  const pending = queue ?? [];
  queue = [];
  for (const p of pending) { p.done?.(); p.reject(error); }
}

function sessionWorker(): Worker {
  if (previewWorker) return previewWorker;
  const w = makeBakeWorker();
  w.onmessage = (event: MessageEvent<BakeEachMessage | BakeMessage>) => {
    if (previewWorker !== w) return;                                                    // a worker that was let go says nothing any more
    const head = queue?.[0];
    const m = event.data;
    if (!head) return;
    if (m.type === 'eachProgress') { head.onProgress?.(m.done, m.total, m.id); return; }
    if (m.type === 'eachResult') { queue!.shift(); head.done?.(); head.resolve(m.outcomes); return; }
    if (m.type === 'error') { queue!.shift(); head.done?.(); head.reject(new HelperError('INTERNAL', m.message)); }
  };
  w.onerror = (e) => {
    if (previewWorker !== w) return;
    previewWorker = null;
    w.terminate();
    settleAll(new HelperError('INTERNAL', e.message || 'the export preview worker failed'));
  };
  previewWorker = w;
  return w;
}

/** Stop the preview: the session worker is terminated, every request waiting on it is cancelled; the next run makes a new one. */
export function cancelPreviewWorker(): void {
  const w = previewWorker;
  previewWorker = null;
  w?.terminate();
  settleAll(cancelled());
}

function send(req: BakeEachRequest, onProgress: (done: number, total: number, id: string) => void, signal?: AbortSignal): Promise<BakeEachOutcome[]> {
  return new Promise((resolve, reject) => {
    let w: Worker;
    try { w = sessionWorker(); } catch { reject(new Error(PREVIEW_NEEDS_WORKER)); return; }
    const entry: Pending = { resolve, reject, onProgress };
    if (signal) {
      const abort = () => cancelPreviewWorker();
      signal.addEventListener('abort', abort, { once: true });
      entry.done = () => signal.removeEventListener('abort', abort);
    }
    (queue ??= []).push(entry);
    w.postMessage(req);
  });
}

const jobId = (trackId: string, t: LaneTarget) => `${trackId}|${t.id}`;

/**
 * Bake these lanes of the song as the export would — ONE request on the session worker. Resolves with one result per
 * lane (each target with its outcome: a refusal is an outcome); rejects when there is no worker, the song's timing is
 * not known yet, or the preview is cancelled.
 */
export function runLanePreviews(songId: string, trackIds: readonly string[], o: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {}): Promise<LanePreviewResult[]> {
  if (typeof Worker === 'undefined') return Promise.reject(new Error(PREVIEW_NEEDS_WORKER));
  if (o.signal?.aborted) return Promise.reject(cancelled());
  const ids = [...new Set(trackIds)];
  const snapshot = previewSnapshot(songId, ids);
  if (!snapshot) return Promise.reject(new HelperError('UNSUPPORTED_EVALUATOR', `${songContext(songId)?.song.name ?? 'This song'}: its beat length is not known yet — open the song once (double-click it in the set list), then preview it`));
  const lanes = ids.map((trackId) => { const info = laneTargets(songId, trackId); return { trackId, info, hash: laneHash(snapshot, trackId, info.targets) }; });
  const jobs: BakeEachJob[] = lanes.flatMap((l) => l.info.targets.map((t): BakeEachJob => (t.kind === 'value'
    ? { id: jobId(l.trackId, t), kind: 'value', trackId: l.trackId, options: t.options! }
    : { id: jobId(l.trackId, t), kind: 'choice', trackId: l.trackId, durationSeconds: t.durationSeconds, count: t.count ?? 0, ...(t.entries ? { entries: t.entries } : {}) })));
  // how long each job took, from the progress lines (the first one also carries the snapshot's trip to the worker)
  const spent = new Map<string, number>();
  let last = performance.now();
  const finish = (outcomes: readonly BakeEachOutcome[]): LanePreviewResult[] => {
    const byId = new Map(outcomes.map((x) => [x.id, x]));
    return lanes.map((l) => ({
      songId, trackId: l.trackId, hash: l.hash, estimate: l.info.estimate, sourceKeys: snapshot.tracks.find((t) => t.id === l.trackId)?.keys.length ?? 0,
      ms: l.info.targets.reduce((n, t) => n + (spent.get(jobId(l.trackId, t)) ?? 0), 0),
      targets: l.info.targets.map((t) => ({ target: t, outcome: byId.get(jobId(l.trackId, t)) ?? { id: jobId(l.trackId, t), ok: false as const, code: 'INTERNAL', message: 'the preview worker gave no answer for this lane' } })),
    }));
  };
  if (!jobs.length) return Promise.resolve(finish([]));
  return send({ type: 'bakeEach', snapshot, jobs }, (done, total, id) => {
    const now = performance.now();
    spent.set(id, now - last);
    last = now;
    o.onProgress?.(done, total);
  }, o.signal).then(finish);
}

export function runLanePreview(songId: string, trackId: string, o: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {}): Promise<LanePreviewResult> {
  return runLanePreviews(songId, [trackId], o).then((r) => r[0]);
}

// ---------- the show ----------

/**
 * The native keys EXPORT ALL would send, estimated from the keys (kfGen/cost): every bound value target of every song
 * it takes — batchSongs() when LIGHTACT BRIDGE read the project, else every song with a saved preset — once per
 * control it is written to, as the helper counts them. CHOICE rows are not counted. A song whose timing is not known
 * without opening it is named, not counted.
 */
export function showNativeEstimate(): { total: number; songs: number; notCounted: string[] } {
  watchLayouts();
  const s = useLightAct.getState();
  const ids = s.catalog ? batchSongs(s).map((x) => x.id) : useApp.getState().songs.filter((x) => (songDataFor(x.id).lightactPresets ?? []).length > 0).map((x) => x.id);
  const moods = useMoods.getState().moods;
  let total = 0, songs = 0;
  const notCounted: string[] = [];
  for (const id of ids) {
    const c = songContext(id);
    if (!c?.timing) { notCounted.push(c?.song.name ?? id); continue; }
    const t = songTargets(id);
    for (const [trackId, targets] of t.byLane) {
      const tr = c.tracks.find((x) => x.id === trackId);
      if (!tr) continue;
      const lane = { id: tr.id, name: tr.name, moodKey: tr.moodKey, smooth: tr.smooth !== false, keys: tr.keys };
      const constant = c.groups.flatMap((g) => g.components).find((x) => x.scalarTrackId === tr.id)?.constantValue;
      for (const target of targets) if (target.kind === 'value' && target.options) total += estimateNativeKeys(lane, c.timing, moods, { errorTarget: target.options.errorTarget, constant }) * (target.controls ?? 1);
    }
    songs++;
  }
  return { total, songs, notCounted };
}
