/**
 * Export to LightAct — everything between the editor and the helper, as pure functions:
 * which control a lane goes to and whether that is proven (`checkExport`), what the identities
 * alone allow to be bound without asking (`autoBindRows`; a name is only ever a hint), the strict
 * package the native writer accepts (`buildPackage`) and the record of what was done
 * (`buildProvenance`). lightactJob.ts runs them against the live engine and the helper.
 *
 * A destination is any existing LightAct layer control the measured writer can take — a video
 * layer's Render › Opacity as much as a Notch parameter. Two kinds of claim (BindingKind):
 * `layer-variable`, validated for storage, ownership and timing with what it drives reported as
 * evidence; and `notch-exposed`, where the lane stands for an exact Notch property and the control
 * must be proven to feed that very property. A Notch profile is optional and only ever adds checks.
 *
 * Nothing here decides silently. A lane with keys that is neither bound nor excluded blocks the
 * export; so does a Notch claim the graph does not prove — it is proven, or withdrawn on its row
 * (`asVariable`) where the report shows it, never waved through.
 */
import { EVALUATOR_VERSION, moodKeyOf, type EvalGroup, type EvalSnapshot, type EvalTrack } from './parameterEvaluation';
import { PARAMETER_ARITY, type KfTrack, type ParameterComponent, type ParameterGroup } from './state';
import type { BakedComponent } from './lightactBake';
import type { Mood } from './moods';
import type { TempoRange } from './tempoMap';
import { DEFAULT_ERROR_TARGET, type BindingKind, type CurvePackage, type ExportIssue, type LaBindingReport, type LaBindingRow, type LaCatalog, type LaDestination, type LaLayer, type LaVariable, type LaVariableBinding, type LightActExportPreset, type PackageParameter } from './lightactTypes';

const clone = <T,>(o: T): T => JSON.parse(JSON.stringify(o)) as T;

// ---------- snapshot ----------

export interface SnapshotSource {
  songId: string;
  songTitle: string;
  durationSeconds: number;
  beatDur: number;
  tempoMap?: TempoRange[];
  tracks: readonly KfTrack[];
  groups: readonly ParameterGroup[];
  moods: readonly Mood[];
}

/** Freeze what an export evaluates. After this call nothing reads the live engine: a fader moved or a key dragged during the bake changes nothing. */
export function captureSnapshot(src: SnapshotSource): EvalSnapshot {
  const tracks: EvalTrack[] = src.tracks.map((t) => ({ id: t.id, name: t.name, moodKey: t.moodKey, smooth: t.smooth !== false, keys: t.keys.map((k) => (k[2] ? [k[0], k[1], k[2]] : [k[0], k[1]])) }));
  const groups: EvalGroup[] = src.groups.map((g) => ({ id: g.id, label: g.label, kind: g.kind, components: g.components.map((c) => ({ id: c.id, label: c.label, trackId: c.scalarTrackId, constantValue: c.constantValue })) }));
  return {
    evaluatorVersion: EVALUATOR_VERSION, songId: src.songId, songTitle: src.songTitle, durationSeconds: src.durationSeconds,
    timing: { beatDur: src.beatDur, tempoMap: src.tempoMap?.length ? clone(src.tempoMap) : undefined },
    tracks, groups,
    // the stack as it stands: order, faders and shaping. A fader ridden live later is not part of this export.
    moods: src.moods.map((m) => ({ weight: m.weight, mods: clone(m.mods) })),
    capturedAt: new Date().toISOString(),
  };
}

// ---------- destination lookup ----------

export interface ResolvedDestination { breadcrumb: string; layer: LaLayer }

export function findDestination(catalog: LaCatalog, d: LaDestination): ResolvedDestination | null {
  const group = catalog.groups.filter((g) => g.id === d.groupId);
  const timeline = group.length === 1 ? group[0].timelines.filter((t) => t.id === d.timelineId) : [];
  const track = timeline.length === 1 ? timeline[0].tracks.filter((t) => t.id === d.trackId) : [];
  const layer = track.length === 1 ? track[0].layers.filter((l) => l.id === d.layerId) : [];
  if (layer.length !== 1) return null;
  return { breadcrumb: `${group[0].name || group[0].id} › ${timeline[0].name || timeline[0].id} › ${track[0].name || `Track ${track[0].index + 1}`} › ${layer[0].name || layer[0].id}`, layer: layer[0] };
}

export interface TimelineLayer { trackId: number; trackName: string; /** 1-based, as LightAct numbers its tracks */ trackNumber: number; layer: LaLayer; breadcrumb: string; /** "Track 3 › Notch": the layer among its timeline's */ label: string }
export interface ResolvedTimeline { breadcrumb: string; layers: TimelineLayer[] }

/**
 * Group › Timeline by ids: every layer of every track of that timeline. An export writes any number of them —
 * one strict package per layer, applied by the helper in one transaction — so a lane may go to a control of
 * any layer of the timeline [0.19.2].
 */
export function findTimeline(catalog: LaCatalog, d: Pick<LaDestination, 'groupId' | 'timelineId'>): ResolvedTimeline | null {
  const group = catalog.groups.filter((g) => g.id === d.groupId);
  const timeline = group.length === 1 ? group[0].timelines.filter((t) => t.id === d.timelineId) : [];
  if (timeline.length !== 1) return null;
  const head = `${group[0].name || group[0].id} › ${timeline[0].name || timeline[0].id}`;
  const layers = timeline[0].tracks.flatMap((t) => t.layers.map((layer) => {
    const label = `${t.name || `Track ${t.index + 1}`} › ${layer.name || layer.id}`;
    return { trackId: t.id, trackName: t.name || `Track ${t.index + 1}`, trackNumber: t.index + 1, layer, breadcrumb: `${head} › ${label}`, label };
  }));
  return { breadcrumb: head, layers };
}

// ---------- which lanes are meant to go ----------

export interface LaneInfo { track: KfTrack; group?: ParameterGroup; component?: ParameterComponent; componentIndex?: number; label: string; intended: boolean }

/** Every lane with how it reads in the binding list. A lane is *intended* for export when it has keys or belongs to a parameter. */
export function exportLanes(tracks: readonly KfTrack[], groups: readonly ParameterGroup[]): LaneInfo[] {
  return tracks.map((track, i) => {
    for (const group of groups) {
      const componentIndex = group.components.findIndex((c) => c.scalarTrackId === track.id);
      if (componentIndex < 0) continue;
      const component = group.components[componentIndex];
      const label = group.components.length === 1 ? group.label : `${group.label} · ${component.label || componentIndex + 1}`;
      return { track, group, component, componentIndex, label, intended: true };
    }
    return { track, label: track.name.trim() || `Track ${i + 1}`, intended: track.keys.length > 0 };
  });
}

// ---------- automatic binding: identities only ----------

export interface BindingHint { sourceTrackId: string; variable: LaVariable; why: string }

/**
 * Rows that may be made without asking: a component that carries a Notch identity, and exactly
 * one importable variable wired directly into the input with that same identity (same block
 * bytes, same composition, same attribute id). Anything else — a name that matches, a range that
 * fits — comes back as a hint for the user to accept or not.
 */
export function autoBindRows(lanes: readonly LaneInfo[], layer: LaLayer, report: LaBindingReport | null, existing: readonly LaBindingRow[], newId: () => string): { rows: LaBindingRow[]; hints: BindingHint[] } {
  const rows: LaBindingRow[] = [];
  const hints: BindingHint[] = [];
  const taken = new Set(existing.map((r) => r.variableId));
  const bound = new Set(existing.map((r) => r.sourceTrackId));
  const importable = layer.variables.filter((v) => v.import_supported && v.curves.length === 1);
  for (const lane of lanes) {
    if (bound.has(lane.track.id)) continue;
    const want = lane.component?.notchBinding;
    if (want && report) {
      const matches = importable.filter((v) => !taken.has(v.id) && report.variables.some((b) => b.variable_id === v.id && b.status === 'direct' && b.targets.some((t) => {
        const node = report.notch_nodes.find((n) => n.node_id === t.node_id);
        return t.attribute_id === want.propertyUniqueId && node?.block_sha256 === want.blockSha256 && node.composition_guid === want.compositionGuid;
      })));
      if (matches.length === 1) {
        rows.push({ id: newId(), sourceTrackId: lane.track.id, variableId: matches[0].id, curveId: matches[0].curves[0].id, variableName: matches[0].name });
        taken.add(matches[0].id);
        continue;
      }
    }
    const name = lane.track.name.trim().toLowerCase();
    const byName = name ? importable.filter((v) => !taken.has(v.id) && v.name.trim().toLowerCase() === name) : [];
    if (byName.length === 1 && lane.intended) hints.push({ sourceTrackId: lane.track.id, variable: byName[0], why: 'same name — a suggestion, not a verified identity' });
  }
  return { rows, hints };
}

// ---------- stale rows ----------

/**
 * Why a saved row no longer points at its control, or '' when it still does. LightAct deletes and re-creates a
 * layer's Notch controls when the block is reloaded — new ids — and hands freed ids to unrelated objects, so an id
 * that still exists under another name is as stale as one that is gone.
 */
export function rowStaleReason(row: LaBindingRow, layer: LaLayer): string {
  const v = layer.variables.find((x) => x.id === row.variableId);
  if (!v) return `the control “${row.variableName || row.variableId}” (id ${row.variableId}) is not on this layer any more`;
  if (row.variableName && v.name.trim().toLowerCase() !== row.variableName.trim().toLowerCase()) return `id ${row.variableId} was “${row.variableName}” and is “${v.name}” now — LightAct gave the id to another control`;
  if (v.curves.length !== 1 || v.curves[0].id !== row.curveId) return `the curve of “${v.name}” changed since it was bound`;
  return '';
}

export interface HealNote { trackId: string; lane: string; was: string; how: 'name' | 'identity' | 'dropped'; now?: string }

/**
 * Rows follow their controls. A stale row (rowStaleReason) is re-pointed at the one free control of the same name —
 * a reloaded block keeps its names and changes its ids — or, for a lane with a Notch identity, at the one control
 * proven to feed that property; a row that finds neither is dropped, so the lane shows as unbound with its old
 * control named instead of staying red beside a working binding. What the new binding proves is the check's business.
 */
export function healRows(lanes: readonly LaneInfo[], layer: LaLayer, report: LaBindingReport | null, rows: readonly LaBindingRow[]): { rows: LaBindingRow[]; notes: HealNote[] } {
  const notes: HealNote[] = [];
  const laneOf = new Map(lanes.map((l) => [l.track.id, l]));
  const stale = new Set(rows.filter((r) => !r.excluded && rowStaleReason(r, layer)).map((r) => r.id));
  if (!stale.size) return { rows: [...rows], notes };
  const taken = new Set(rows.filter((r) => !stale.has(r.id)).map((r) => r.variableId));
  const importable = layer.variables.filter(isBindable);
  const out: LaBindingRow[] = [];
  for (const row of rows) {
    if (!stale.has(row.id)) { out.push(row); continue; }
    const lane = laneOf.get(row.sourceTrackId);
    const label = lane?.label ?? row.sourceTrackId;
    const was = row.variableName || String(row.variableId);
    const free = importable.filter((v) => !taken.has(v.id));
    const name = row.variableName.trim().toLowerCase();
    let byName = name ? free.filter((v) => v.name.trim().toLowerCase() === name) : [];
    if (byName.length > 1 && row.variableGroup) byName = byName.filter((v) => v.variable_group_name === row.variableGroup);
    let hit = byName.length === 1 ? byName[0] : undefined;
    let how: HealNote['how'] = 'name';
    const want = lane?.component?.notchBinding;
    if (!hit && want && report) {
      const proven = free.filter((v) => report.variables.some((b) => b.variable_id === v.id && b.status === 'direct' && b.targets.some((t) => t.attribute_id === want.propertyUniqueId)));
      if (proven.length === 1) { hit = proven[0]; how = 'identity'; }
    }
    if (!hit) { notes.push({ trackId: row.sourceTrackId, lane: label, was, how: 'dropped' }); continue; }
    if (!!row.choices !== !!hit.reference) { notes.push({ trackId: row.sourceTrackId, lane: label, was, how: 'dropped' }); continue; }   // a value lane does not follow onto a Mapping, nor the other way round
    taken.add(hit.id);
    out.push({ ...row, variableId: hit.id, curveId: hit.curves[0].id, variableName: hit.name, variableGroup: hit.variable_group_name || undefined });
    notes.push({ trackId: row.sourceTrackId, lane: label, was, how, now: `${hit.name} · ${hit.id}` });
  }
  return { rows: out, notes };
}

// ---------- the check ----------

/**
 * verified   notch-exposed: the control feeds the very Notch property the lane stands for
 * wired      layer-variable: the graph shows what the control drives (a Notch input, "Opacity" of "Render Texture" …)
 * custom     layer-variable: a valid control whose downstream effect is not certified (nothing reads it, it is
 *            overwritten, or the graph could not be read) — exported because the user picked it, and said so
 * choice     the control points at an object (a layer's Mapping): the lane switches it between the row's choices
 * remapped   the lane was made from one Notch property and goes to a control that feeds another (or another block
 *            revision, or another composition): the user's routing — exported, said on the row and in the report
 * unverified notch-exposed, and where the control goes is not proven: exported, with a warning that says so
 * error      the writer cannot take it (the control is gone, is not a float, is bound twice …): blocks the export
 *
 * A Notch identity is evidence, not a lock: any lane may go to any control the writer can take [0.19.2].
 */
export type RowVerdict = 'verified' | 'wired' | 'custom' | 'choice' | 'remapped' | 'unverified' | 'error';

export const MAX_BLOCK_CHOICES = 64;

/**
 * A whole number a Notch block exposes arrives in LightAct WITHOUT a range (Min / Max ±536870911), and a key of it is
 * a height over its range — so it could not be keyed until its user typed a Min and a Max in LightAct, and LightAct
 * forgets them again at every block reload (it makes the variable anew). The block's author already said what the
 * range is (the exposed property's min / max: 0…3 for a shader's blend mode); the wiring report carries it per Play
 * Notch input (`block_range`). Such a control is offered as a choice of the block's values, and the export sets the
 * range on the LightAct control (`reference.fromBlock`).
 *
 * Taken only when it can be trusted: whole numbers, 2…64 entries, the value stored in the block AND the control's
 * saved value inside it (a block whose author left the default 0…1 on a parameter that holds 2 has not said its
 * range). Otherwise the control's reason says what is wrong. Mutates the catalog's variables (the timeline's layer
 * objects are the catalog's) and returns how many controls it opened.
 */
export function applyBlockRanges(catalog: LaCatalog, reports: readonly (LaBindingReport | null | undefined)[]): number {
  let opened = 0;
  const layers = new Map<number, LaLayer>();
  for (const g of catalog.groups) for (const t of g.timelines) for (const tr of t.tracks) for (const l of tr.layers) layers.set(l.id, l);
  for (const report of reports) {
    const layer = report ? layers.get(report.layer_id) : undefined;
    if (!report || !layer || layer.start_seconds !== 0) continue;
    // a control feeding two inputs of different ranges has no one range
    const found = new Map<number, { min: number; max: number; stored: number | null }[]>();
    for (const node of report.notch_nodes) for (const input of node.inputs) {
      if (input.source !== 'variable' || input.variable_id === null || input.pin_type !== 2 || !input.block_range) continue;
      found.set(input.variable_id, [...(found.get(input.variable_id) ?? []), input.block_range]);
    }
    for (const v of layer.variables) {
      const ranges = found.get(v.id);
      if (!ranges || v.native_type !== 2 || v.reference || v.import_supported || v.curves.length !== 1) continue;
      const r = ranges[0];
      const whole = Number.isInteger(r.min) && Number.isInteger(r.max);
      const now = typeof v.current_value === 'number' ? v.current_value : null;
      const why = ranges.some((x) => x.min !== r.min || x.max !== r.max) ? 'it feeds Notch inputs with different ranges'
        : !whole || r.max - r.min < 1 || r.max - r.min > MAX_BLOCK_CHOICES - 1 ? `the block gives it ${r.min} to ${r.max}, not a short list of whole numbers`
          : r.stored !== null && (r.stored < r.min || r.stored > r.max) ? `the block gives it ${r.min} to ${r.max} but stores ${r.stored} — its author left the exposed range unset`
            : now !== null && (now < r.min || now > r.max) ? `the block gives it ${r.min} to ${r.max} but it is ${now} in LightAct`
              : '';
      if (why) { v.unsupported_reason = `A whole number with no range in LightAct, and the Notch block does not settle it: ${why}. Set the parameter's Range in Notch and re-export the block, or give the control a Min and a Max in LightAct, save and refresh.`; continue; }
      v.reference = { kind: 'enum', options: Array.from({ length: r.max - r.min + 1 }, (_, i) => ({ id: r.min + i, name: String(r.min + i) })), current: now, keyed: false, min: r.min, max: r.max, fromBlock: true };
      opened++;
    }
  }
  return opened;
}

/** How a choice reads: its name — or, for an entry of a numbered choice whose names LightAct keeps to itself, "Blend mode 17". */
export function optionLabel(v: Pick<LaVariable, 'name'>, o: { id: number; name: string }): string {
  return /^-?\d+$/.test(o.name.trim()) ? `${v.name} ${o.name.trim()}` : o.name;
}

// a control's range [0.71.0]: a lane holds a share of it, 0…1; LightAct plays Min + share × (Max − Min) (la_controls.py)

/** What a control is now, as a lane holds it: its share of the control's range. */
export function laneValueOf(v: Pick<LaVariable, 'current_value' | 'range'>): number {
  const now = v.current_value;
  if (typeof now !== 'number' || !Number.isFinite(now)) return 0;
  if (!v.range) return now >= 0 && now <= 1 ? now : 0;
  return Math.max(0, Math.min(1, (now - v.range.min) / (v.range.max - v.range.min)));
}
const numberText = (n: number) => String(Number(n.toFixed(Math.abs(n) >= 100 ? 1 : 3)));
/** What a control is now, as LightAct shows it: "90", "1920" — a 0…1 control as it has always read, "0.35". */
export function valueText(v: Pick<LaVariable, 'current_value' | 'range'>): string {
  return typeof v.current_value !== 'number' ? '—' : v.range ? numberText(v.current_value) : v.current_value.toFixed(2);
}
/** "-180 to 180" — '' for a control that is 0 to 1. */
export function rangeText(v: Pick<LaVariable, 'range'>): string {
  return v.range ? `${numberText(v.range.min)} to ${numberText(v.range.max)}` : '';
}

/** A control a lane can be bound to: one the Float writer takes, or a reference control (a Mapping) a CHOICE binding switches. */
export function isBindable(v: LaVariable): boolean {
  return (v.import_supported || !!v.reference) && v.curves.length === 1;
}

export interface CheckedRow {
  row: LaBindingRow;
  /** the layer the control is on, and how it reads among the timeline's layers */
  layerId?: number;
  layerLabel?: string;
  kind: BindingKind;
  lane?: LaneInfo;
  variable?: LaVariable;
  binding?: LaVariableBinding;
  verdict: RowVerdict;
  /** what the row proves, in a sentence */
  text: string;
}

export interface ExportCheck {
  ok: boolean;
  issues: ExportIssue[];
  rows: CheckedRow[];
  layer: LaLayer | null;
  breadcrumb: string;
  /** layer duration − song duration; positive = the lanes hold their last value that long */
  holdSeconds: number;
  /** the blocks whose bytes the verified rows depend on: the helper refuses the export if one changed */
  expectedBlocks: { path: string; sha256: string }[];
  excludedLanes: LaneInfo[];
  /** lanes with keys (or a parameter) that have neither a destination nor an exclusion: left out, and named */
  unboundLanes: LaneInfo[];
}

/** One layer of a timeline export: its own check, against its own duration, start and node graph. */
export interface LayerCheck { layerId: number; trackId: number; label: string; preset: LightActExportPreset; report: LaBindingReport | null; check: ExportCheck }
/** The whole export: every layer of the chosen timeline that has a binding. Shaped like one check so the dialog and the result read it the same way. */
export interface TimelineCheck extends ExportCheck { layers: LayerCheck[] }

export interface CheckInput {
  catalog: LaCatalog | null;
  report: LaBindingReport | null;
  preset: LightActExportPreset;
  tracks: readonly KfTrack[];
  groups: readonly ParameterGroup[];
  songDurationSeconds: number;
  /** false inside checkTimeline: whether every lane goes somewhere is a question for the whole export, not for one layer */
  laneCoverage?: boolean;
  /** the mood stack the export would bake in (the live faders): what is up and reshapes a lane going out is said (moodIssues) */
  moods?: readonly CheckMood[];
}

/** Everything that can be known before baking. `ok` means the bake may start; the writer still validates the package against the bytes of the project. */
export function checkExport(input: CheckInput): ExportCheck {
  const { catalog, report, preset } = input;
  const issues: ExportIssue[] = [];
  const err = (code: ExportIssue['code'], message: string, more: Partial<ExportIssue> = {}) => issues.push({ code, message, severity: 'error', ...more });
  const warn = (code: ExportIssue['code'], message: string, more: Partial<ExportIssue> = {}) => issues.push({ code, message, severity: 'warning', ...more });
  const lanes = exportLanes(input.tracks, input.groups);
  const laneOf = new Map(lanes.map((l) => [l.track.id, l]));
  const excluded = new Set(preset.excludedTrackIds);
  const out: ExportCheck = { ok: false, issues, rows: [], layer: null, breadcrumb: '', holdSeconds: 0, expectedBlocks: [], excludedLanes: lanes.filter((l) => excluded.has(l.track.id)), unboundLanes: [] };

  if (!catalog) { err('STALE_PROJECT', 'Choose a saved LightAct project and read its targets first.'); return out; }
  if (!catalog.writer_version || catalog.lightact_version !== catalog.writer_version) err('UNSUPPORTED_LIGHTACT_BUILD', `This project was saved by LightAct ${catalog.lightact_version ?? 'unknown'}; the native writer takes ${catalog.supported_writer_versions?.join(' and ') || 'other builds'} only. Nothing is written to a build it was not tested on.`);
  else if (catalog.writer_evidence === 'native_save_pending') warn('UNSUPPORTED_LIGHTACT_BUILD', `LightAct ${catalog.lightact_version} reads and writes like 4.16.0, but a Save in it has not yet been checked to keep exported keys. After this export, open the new project in LightAct, check it plays, and save it once.`);
  const dest = findDestination(catalog, preset.destination);
  if (!dest) { err('AMBIGUOUS_DESTINATION', 'The chosen group › timeline › track › layer is not in this project any more (a rebuilt layer gets new ids). Pick the destination again.'); return out; }
  out.layer = dest.layer;
  out.breadcrumb = dest.breadcrumb;
  const layer = dest.layer;
  if (layer.start_seconds !== 0) err('NONZERO_LAYER_START', `${dest.breadcrumb} starts at ${layer.start_seconds} s. Only a layer that starts at 0 is supported: nothing is shifted to fit.`);
  if (report && (report.project_sha256 !== catalog.project_sha256 || report.layer_id !== layer.id)) err('STALE_PROJECT', 'The wiring evidence belongs to another save of the project or another layer. Refresh the destination.');

  // timing: nothing is trimmed, shifted or stretched
  const D = layer.runtime_duration_seconds;
  out.holdSeconds = D - input.songDurationSeconds;
  if (out.holdSeconds > 1e-6 && !preset.holdToLayerEnd) err('DURATION_MISMATCH', `The layer is ${fmtGap(out.holdSeconds)} longer than the song. Switch on “Hold the last value to the layer end” to export (each lane keeps its final value for that long), or fit the layer in LightAct.`);
  if (out.holdSeconds < -1e-6) warn('DURATION_MISMATCH', `The song is ${fmtGap(-out.holdSeconds)} longer than the layer. Lanes are exported up to the layer end; keys after it are left out.`);

  // rows
  const variableOf = new Map(layer.variables.map((v) => [v.id, v]));
  const seenVariable = new Map<number, string>();
  const live = preset.rows.filter((r) => !r.excluded);
  for (const row of preset.rows) {
    const lane = laneOf.get(row.sourceTrackId);
    const variable = variableOf.get(row.variableId);
    const binding = report?.variables.find((b) => b.variable_id === row.variableId);
    const kind: BindingKind = lane?.component?.notchBinding && !row.asVariable ? 'notch-exposed' : 'layer-variable';
    const checked: CheckedRow = { row, kind, lane, variable, binding, verdict: 'error', text: '' };
    out.rows.push(checked);
    const who = lane?.label ?? row.sourceTrackId;
    const fail = (code: ExportIssue['code'], message: string) => { checked.text = message; if (!row.excluded) err(code, message, { rowId: row.id, trackId: row.sourceTrackId }); };
    if (row.excluded) { checked.verdict = 'unverified'; checked.text = 'left out of this export'; continue; }
    if (!lane) { fail('INVALID_KEYS', `A binding points at a lane that is no longer in this song (${row.variableName}). Remove the row.`); continue; }
    if (!variable) { fail('AMBIGUOUS_DESTINATION', `${who}: the control “${row.variableName}” (id ${row.variableId}) is not on this layer any more, and no free control of that name was found to follow it to — pick the control again.`); continue; }
    if (row.variableName && variable.name.trim().toLowerCase() !== row.variableName.trim().toLowerCase()) { fail('AMBIGUOUS_DESTINATION', `${who}: id ${row.variableId} was “${row.variableName}” when it was bound and is “${variable.name}” now — LightAct gave the id to another control. Pick the control again.`); continue; }
    if (variable.reference) {
      // a CHOICE binding: the control points at an object, the lane says which one by the band its value is in
      if (variable.curves.length !== 1 || variable.curves[0].id !== row.curveId) { fail('AMBIGUOUS_DESTINATION', `${who} → ${variable.name}: its curve changed since it was bound. Pick the control again.`); continue; }
      const first = seenVariable.get(variable.id);
      if (first) { fail('DUPLICATE_DESTINATION', `${variable.name} is bound twice (${first} and ${who}). One lane may drive several controls, but a control takes one lane.`); continue; }
      seenVariable.set(variable.id, who);
      const choices = row.choices ?? [];
      const gone = choices.filter((c) => !variable.reference!.options.some((o) => o.id === c.id));
      if (!choices.length) { fail('UNRESOLVED_NOTCH_BINDING', `${who} → ${variable.name}: pick what the lane switches between — ${variable.name} points at an object, it does not take a value.`); continue; }
      if (gone.length) { fail('AMBIGUOUS_DESTINATION', `${who} → ${variable.name}: ${gone.map((c) => `“${c.name}”`).join(', ')} ${gone.length === 1 ? 'is' : 'are'} not in this project any more. Pick the choice again.`); continue; }
      checked.kind = 'layer-variable';
      checked.verdict = 'choice';
      // by the name the project gives the choice NOW — a row saved when a blend was only a number, or before an object was renamed, reads right
      const label = (c: { id: number; name: string }) => optionLabel(variable, variable.reference!.options.find((o) => o.id === c.id) ?? c);
      checked.text = choices.length === 1
        ? `${variable.name} is set to ${label(choices[0])} for the whole layer`
        : `${variable.name} switches between ${choices.map(label).join(' · ')} — hard cuts where the lane's value moves from one of ${choices.length} equal bands to the next`;
      if (variable.reference.fromBlock) warn('UNRESOLVED_NOTCH_BINDING', `${who} → ${variable.name}: LightAct gave this Notch parameter no range; the block says ${variable.reference.min}–${variable.reference.max}, and the export sets that on the control in the new project.`, { rowId: row.id, trackId: row.sourceTrackId });
      if (variable.reference.keyed) warn('UNRESOLVED_NOTCH_BINDING', `${who} → ${variable.name}: LightAct already plays keys on this ${variable.name}; in the new project they are replaced by the lane's switches.`, { rowId: row.id, trackId: row.sourceTrackId });
      continue;
    }
    if (row.choices) { fail('UNSUPPORTED_NATIVE_TYPE', `${who} → ${variable.name}: a choice binding needs a control that points at an object (a Mapping); ${variable.name} takes a value. Pick the control again.`); continue; }
    if (!variable.import_supported) { fail('UNSUPPORTED_NATIVE_TYPE', `${who} → ${variable.name}: ${variable.unsupported_reason ?? 'this control cannot take imported curves'}`); continue; }
    if (variable.curves.length !== 1 || variable.curves[0].id !== row.curveId) { fail('AMBIGUOUS_DESTINATION', `${who} → ${variable.name}: its curve changed since it was bound. Pick the control again.`); continue; }
    const first = seenVariable.get(variable.id);
    if (first) { fail('DUPLICATE_DESTINATION', `${variable.name} is bound twice (${first} and ${who}). One lane may drive several controls, but a control takes one lane.`); continue; }
    seenVariable.set(variable.id, who);
    // (the channel order is not asked for: a colour's channels are its lanes, in their order — only what four numbers cannot say is)
    if (lane.group?.kind === 'color' && !lane.group.colorSemantics) { fail('UNSUPPORTED_NATIVE_TYPE', `${lane.group.label}: say what its colour values are before it is exported — right-click the parameter in KEYFRAMES › COLOUR and pick its SPACE (sRGB or LINEAR) and its ALPHA (STRAIGHT or PREMULTIPLIED). Its channels go out in the order of its lanes: ${lane.group.components.map((c, i) => c.label.trim() || String(i + 1)).join(' ')}.`); continue; }

    // what the graph proves
    const want = kind === 'notch-exposed' ? lane.component?.notchBinding : undefined;
    if (kind === 'layer-variable') {
      // an ordinary control: storage, ownership and timing are validated; what it drives is evidence, not a certificate
      const drives = (binding?.consumers ?? []).map((c) => `${c.input_name || 'an input'} of ${c.node_name || `node ${c.node_id}`}`);
      if (!report || !binding) { checked.verdict = 'custom'; checked.text = `${variable.name}: the layer's node graph could not be read — exported as a layer variable, what it drives is not certified`; }
      else if (binding.overwritten) {
        checked.verdict = 'custom';
        checked.text = `${variable.name} is also written by something else in the project (${binding.evidence || 'a setter or a layer connection'})`;
        warn('UNRESOLVED_NOTCH_BINDING', `${who} → ${variable.name}: something else in the project writes this control, so the curve may not be what plays. Check it in LightAct.`, { rowId: row.id, trackId: row.sourceTrackId });
      } else if (binding.status === 'direct' && binding.targets.length) {
        const node = report.notch_nodes.find((n) => n.node_id === binding.targets[0].node_id);
        checked.verdict = 'wired';
        checked.text = `${variable.name} is wired straight into Notch input ${binding.targets[0].input_name}${node?.composition_name ? ` of ${node.composition_name}` : ''}`;
      } else if (drives.length) { checked.verdict = 'wired'; checked.text = `${variable.name} drives ${[...new Set(drives)].join(' and ')}`; }
      else { checked.verdict = 'custom'; checked.text = `${variable.name}: nothing in the layer's graph reads this control — exported as a custom variable, its effect is not certified`; }
      if (row.asVariable && lane.component?.notchBinding) checked.text += ' · its Notch identity is NOT checked for this row';
      continue;
    }
    if (!report || !binding) {
      checked.verdict = 'unverified';
      checked.text = `${variable.name}: the layer's node graph could not be read, so where this control goes is unknown`;
    } else if (binding.status !== 'direct') {
      const drives = [...new Set((binding.consumers ?? []).filter((c) => c.node_type !== 19 && c.node_type !== 17 && c.input_name).map((c) => `${c.input_name} of ${c.node_name || `node ${c.node_id}`}`))];
      if (drives.length && !binding.overwritten) {
        // a Notch lane sent to an ordinary control (a video layer's Opacity …): the graph shows what it drives
        checked.verdict = 'remapped';
        checked.text = `${variable.name} drives ${drives.join(' and ')} · this lane was made from a Notch property and goes here instead`;
        warn('UNRESOLVED_NOTCH_BINDING', `${who} → ${variable.name}: a lane made from a Notch property, routed to a control that drives ${drives.join(' and ')}. It is exported as you routed it.`, { rowId: row.id, trackId: row.sourceTrackId });
      } else {
        checked.verdict = 'unverified';
        checked.text = `${variable.name} is not proven to reach Notch unchanged — ${binding.evidence || binding.status}`;
      }
    } else {
      const target = binding.targets[0];
      const node = report.notch_nodes.find((n) => n.node_id === target.node_id);
      const where = `${target.input_name}${node?.composition_name ? ` of ${node.composition_name}` : ''}`;
      // a Notch identity that does not match is the user's routing, said plainly — never a lock
      const remap = (code: ExportIssue['code'], why: string) => {
        checked.verdict = 'remapped';
        checked.text = `${variable.name} is wired straight into Notch input ${where} · ${why}`;
        warn(code, `${who} → ${variable.name}: ${why}. It is exported as you routed it.`, { rowId: row.id, trackId: row.sourceTrackId });
      };
      if (!want) { checked.verdict = 'wired'; checked.text = `${variable.name} is wired straight into Notch input ${where}`; }
      else if (!binding.targets.some((t) => t.attribute_id === want.propertyUniqueId)) remap('UNRESOLVED_NOTCH_BINDING', `this lane was made from the Notch property “${want.propertyUniqueId}”, and this control feeds “${target.attribute_id}”`);
      else if (node?.block_sha256 && node.block_sha256 !== want.blockSha256) remap('STALE_BLOCK', 'same property id, but the layer plays another revision of the block than the one this lane was made from (NOTCH PARAMETERS… reads the new one)');
      else if (!node?.composition_guid || node.composition_guid !== want.compositionGuid) remap('UNRESOLVED_NOTCH_BINDING', `the layer plays ${node?.composition_name ?? 'a composition that could not be identified'}, not the composition this lane was made from`);
      else {
        checked.verdict = 'verified';
        checked.text = `verified: ${variable.name} → Notch ${where}, same block, composition and property id`;
        if (node.block_resolved_path && node.block_sha256 && !out.expectedBlocks.some((b) => b.path === node.block_resolved_path)) out.expectedBlocks.push({ path: node.block_resolved_path, sha256: node.block_sha256 });
      }
    }
    // not proven is said, not refused: the curve is written to the control the user chose
    if (checked.verdict === 'unverified') warn('UNRESOLVED_NOTCH_BINDING', `${who} → ${checked.text}. The curve is written to this control all the same; check in LightAct that it moves what you expect.`, { rowId: row.id, trackId: row.sourceTrackId });
  }
  for (const r of out.rows) if (r.variable?.range && r.verdict !== 'error' && !r.row.excluded) r.text += ` · the lane's 0 to 1 is ${rangeText(r.variable)} there${r.variable.range.whole ? ', in whole numbers' : ''}`;
  if (!live.length && input.laneCoverage !== false) err('UNRESOLVED_NOTCH_BINDING', 'Nothing is bound yet. Pick a LightAct control for at least one lane.');

  // a lane with no destination is simply not exported — like a source with no route — and is named: here, in the
  // result and in the report. `exclude` is how to say that is on purpose.
  const boundLanes = new Set(live.map((r) => r.sourceTrackId));
  for (const lane of lanes) {
    if (input.laneCoverage === false || !lane.intended || boundLanes.has(lane.track.id) || excluded.has(lane.track.id)) continue;
    out.unboundLanes.push(lane);
    warn('UNRESOLVED_NOTCH_BINDING', `${lane.label} has no destination: it is left out of this export. Pick a control for it, or tick exclude to say that is on purpose.`, { trackId: lane.track.id });
  }
  // a vector is all or nothing, unless the rest is excluded on purpose
  for (const g of input.groups) {
    if (g.components.length < 2) continue;
    const n = g.components.filter((c) => boundLanes.has(c.scalarTrackId)).length;
    if (n > 0 && n < g.components.length) warn('UNRESOLVED_NOTCH_BINDING', `${g.label}: ${n} of its ${g.components.length} components are bound, so they go out as separate floats rather than as a ${g.kind}.`);
  }
  if (input.laneCoverage !== false) issues.push(...moodIssues(input.moods, lanes.filter((l) => boundLanes.has(l.track.id))));
  out.ok = !issues.some((i) => i.severity === 'error');
  return out;
}

export interface TimelineCheckInput extends Omit<CheckInput, 'report' | 'laneCoverage'> {
  /** the node-graph evidence of each layer, by layer id; `report` is the single-layer form (the preset's destination layer) */
  reports?: ReadonlyMap<number, LaBindingReport | null>;
  report?: LaBindingReport | null;
}

/** The layer a row is on: its own, or — for a row saved before rows knew — the preset's destination layer. */
export function rowLayerId(row: LaBindingRow, preset: LightActExportPreset): number {
  return row.layerId ?? preset.destination.layerId;
}

/**
 * The check of a whole export: the chosen timeline, and in it every layer that has a binding — each judged by
 * checkExport against its own duration, start and node graph. What is not about one layer (does every lane go
 * somewhere, is anything bound at all) is judged once, here.
 */
export function checkTimeline(input: TimelineCheckInput): TimelineCheck {
  const { catalog, preset } = input;
  const lanes = exportLanes(input.tracks, input.groups);
  const excluded = new Set(preset.excludedTrackIds);
  const issues: ExportIssue[] = [];
  const out: TimelineCheck = { ok: false, issues, rows: [], layer: null, breadcrumb: '', holdSeconds: 0, expectedBlocks: [], excludedLanes: lanes.filter((l) => excluded.has(l.track.id)), unboundLanes: [], layers: [] };
  if (!catalog) { issues.push({ code: 'STALE_PROJECT', message: 'Choose a saved LightAct project and read its targets first.', severity: 'error' }); return out; }
  const timeline = findTimeline(catalog, preset.destination);
  if (!timeline) { issues.push({ code: 'AMBIGUOUS_DESTINATION', message: 'The chosen group › timeline is not in this project any more. Pick the destination again.', severity: 'error' }); return out; }
  out.breadcrumb = timeline.breadcrumb;
  const reportOf = (layerId: number) => input.reports?.get(layerId) ?? (layerId === preset.destination.layerId ? input.report ?? null : null);
  const here = new Set(timeline.layers.map((l) => l.layer.id));
  const rows = preset.rows.filter((r) => here.has(rowLayerId(r, preset)));
  for (const tl of timeline.layers) {
    const mine = rows.filter((r) => rowLayerId(r, preset) === tl.layer.id);
    if (!mine.length) continue;
    const layerPreset: LightActExportPreset = { ...preset, destination: { groupId: preset.destination.groupId, timelineId: preset.destination.timelineId, trackId: tl.trackId, layerId: tl.layer.id }, rows: mine };
    const report = reportOf(tl.layer.id);
    const check = checkExport({ catalog, report, preset: layerPreset, tracks: input.tracks, groups: input.groups, songDurationSeconds: input.songDurationSeconds, laneCoverage: false });
    out.layers.push({ layerId: tl.layer.id, trackId: tl.trackId, label: tl.label, preset: layerPreset, report, check });
    for (const r of check.rows) out.rows.push({ ...r, layerId: tl.layer.id, layerLabel: tl.label });
    for (const i of check.issues) {
      // what is about the project (its build) is said once; what is about a layer names it
      const about = !i.rowId && !i.trackId;
      if (about && issues.some((x) => x.message === i.message)) continue;
      issues.push(about && i.code !== 'UNSUPPORTED_LIGHTACT_BUILD' && timeline.layers.length > 1 && !i.message.includes(tl.label) ? { ...i, layerId: tl.layer.id, message: `${tl.label}: ${i.message}` } : { ...i, layerId: tl.layer.id });
    }
    out.holdSeconds = Math.max(out.holdSeconds, check.holdSeconds);
    for (const b of check.expectedBlocks) if (!out.expectedBlocks.some((x) => x.path === b.path)) out.expectedBlocks.push(b);
  }
  out.layer = out.layers[0]?.check.layer ?? null;
  // rows in the order the preset keeps them (the order they were made in), not layer by layer
  const order = new Map(preset.rows.map((r, i) => [r.id, i]));
  out.rows.sort((a, b) => (order.get(a.row.id) ?? 0) - (order.get(b.row.id) ?? 0));
  const live = out.rows.filter((r) => !r.row.excluded);
  if (!live.length) issues.push({ code: 'UNRESOLVED_NOTCH_BINDING', message: 'Nothing is bound yet. Pick a LightAct control for at least one lane.', severity: 'error' });
  const bound = new Set(live.map((r) => r.row.sourceTrackId));
  for (const lane of lanes) {
    if (!lane.intended || bound.has(lane.track.id) || excluded.has(lane.track.id)) continue;
    out.unboundLanes.push(lane);
    issues.push({ code: 'UNRESOLVED_NOTCH_BINDING', message: `${lane.label} has no destination: it is left out of this export. Pick a control for it, or tick exclude to say that is on purpose.`, trackId: lane.track.id, severity: 'warning' });
  }
  issues.push(...moodIssues(input.moods, lanes.filter((l) => bound.has(l.track.id))));
  out.ok = !issues.some((i) => i.severity === 'error');
  return out;
}

function fmtGap(s: number): string {
  return s < 1 ? `${(s * 1000).toFixed(s < 0.01 ? 3 : 1)} ms` : `${s.toFixed(3)} s`;
}

// ---------- moods ----------

/** A mood as the check reads it: its name, its fader and its shaping (moods.ts' Mood is one). */
export type CheckMood = Pick<Mood, 'name' | 'weight' | 'mods'>;

/** A mood that is up, and the lanes going out that it reshapes. */
export interface MoodReach { mood: CheckMood; lanes: LaneInfo[] }

/**
 * Which of `lanes` each mood that is up reshapes: the lanes it has a row for that is not left as it started (gain 1,
 * offset 0, no invert — a row that changes nothing, as a new mood makes one for every lane). Matched as playback and
 * the export match them (moodKeyOf), in the order the moods apply.
 */
export function moodReach(moods: readonly CheckMood[] | undefined, lanes: readonly LaneInfo[]): MoodReach[] {
  const out: MoodReach[] = [];
  for (const mood of moods ?? []) {
    if (!(mood.weight > 0)) continue;
    const touched = lanes.filter((l) => { const m = mood.mods[moodKeyOf(l.track)]; return !!m && (m.gain !== 1 || m.offset !== 0 || !!m.invert); });
    if (touched.length) out.push({ mood, lanes: touched });
  }
  return out;
}

/** A fader as the panel shows it: whole percent, and never "0 %" for one that is up. */
export function moodAmount(weight: number): string {
  const p = Math.round(weight * 100);
  return p < 1 ? 'under 1 %' : `${p} %`;
}

/**
 * The moods an export bakes in, said [0.23.1]. What goes out is what StruKture plays — the lanes as the mood faders
 * reshape them, frozen by captureSnapshot — and that stays so. But a fader is live and MIDI-learnable, and easily left
 * up after a rehearsal: "Chaos" at 30 % would otherwise go into every song's curves with nothing on screen saying so.
 * Each mood that is up and reshapes a lane going out is a warning naming it, how far it is up and those lanes. Nothing
 * when no mood is up, or when the ones that are reshape nothing that goes out.
 */
export function moodIssues(moods: readonly CheckMood[] | undefined, lanes: readonly LaneInfo[]): ExportIssue[] {
  return moodReach(moods, lanes).map(({ mood, lanes: touched }) => {
    const names = touched.map((l) => l.label);
    const list = names.length > 6 ? `${names.slice(0, 5).join(', ')} and ${names.length - 5} more` : names.join(', ');
    // (a code of its own, MOODS_BAKED — until 0.23.1 it borrowed UNSUPPORTED_EVALUATOR, an error the bake raises)
    return {
      code: 'MOODS_BAKED' as const, severity: 'warning' as const,
      message: `The mood “${mood.name}” is up (${moodAmount(mood.weight)}) and is baked into this export: it reshapes ${list}. What goes out is what StruKture plays now, not the keys alone — pull its fader to 0 first to export the keys as they are.`,
    };
  });
}

// ---------- package ----------

/**
 * The strict `lightact.curve-import.v1` package. A group goes out as its own kind when each of
 * its components is bound exactly once (in component order); everything else — a fanned-out lane,
 * a plain lane, a partly bound vector — goes out as separate floats. Names are made unique
 * because the writer requires it, never because they identify anything.
 */
export function buildPackage(catalog: LaCatalog, check: ExportCheck, preset: LightActExportPreset, baked: ReadonlyMap<string, BakedComponent>): CurvePackage {
  if (!check.layer || !catalog.lightact_version) throw new Error('no destination');
  const rows = check.rows.filter((r) => !r.row.excluded && r.lane && r.variable && r.verdict !== 'choice');   // CHOICE rows travel as reference curves, not in the strict Float package
  const used = new Set<string>();
  const unique = (base: string, id: number) => { let n = base.trim() || `control ${id}`; if (used.has(n)) n = `${n} #${id}`; used.add(n); return n; };
  const keysOf = (trackId: string) => { const b = baked.get(trackId); if (!b) throw new Error(`lane ${trackId} was not baked`); return b.packageKeys; };
  const parameters: PackageParameter[] = [];
  const done = new Set<string>();
  const perLane = new Map<string, number>();
  for (const r of rows) perLane.set(r.row.sourceTrackId, (perLane.get(r.row.sourceTrackId) ?? 0) + 1);
  for (const r of rows) {
    if (done.has(r.row.id)) continue;
    const g = r.lane!.group;
    const whole = g && g.components.length > 1 && g.components.every((c) => perLane.get(c.scalarTrackId) === 1);
    if (g && whole) {
      const members = g.components.map((c) => rows.find((x) => x.row.sourceTrackId === c.scalarTrackId)!);
      const names = new Set<string>();
      parameters.push({
        name: unique(g.label, members[0].variable!.id), kind: g.kind,
        components: members.map((m, i) => {
          let name = g.components[i].label.trim() || `component ${i + 1}`;
          if (names.has(name)) name = `${name} ${i + 1}`;
          names.add(name);
          done.add(m.row.id);
          return { name, variable_id: m.variable!.id, curve_id: m.row.curveId, keys: keysOf(m.row.sourceTrackId) };
        }),
      });
      continue;
    }
    done.add(r.row.id);
    parameters.push({ name: unique(r.variable!.name || r.lane!.label, r.variable!.id), kind: 'float', components: [{ name: 'value', variable_id: r.variable!.id, curve_id: r.row.curveId, keys: keysOf(r.row.sourceTrackId) }] });
  }
  for (const p of parameters) if (p.components.length !== PARAMETER_ARITY[p.kind]) throw new Error(`${p.name}: ${p.components.length} components for a ${p.kind}`);
  return {
    schema: 'lightact.curve-import.v1',
    target: { project_sha256: catalog.project_sha256, lightact_version: catalog.lightact_version, group_id: preset.destination.groupId, timeline_id: preset.destination.timelineId, track_id: preset.destination.trackId, layer_id: preset.destination.layerId },
    duration_seconds: check.layer.runtime_duration_seconds,
    value_space: 'normalized_0_1',
    parameters,
  };
}

// ---------- provenance ----------

const fnv = (text: string): string => { let h = 0x811c9dc5; for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(16).padStart(8, '0'); };

export interface ProvenanceInput {
  appVersion: string;
  bakerVersion: string;
  projectName: string;
  snapshot: EvalSnapshot;
  showOffset: string;
  catalog: LaCatalog;
  check: ExportCheck;
  preset: LightActExportPreset;
  report: LaBindingReport | null;
  /** the graph evidence of every layer of a timeline export (the single `report` otherwise) */
  reports?: readonly (LaBindingReport | null)[];
  /** baked lanes by bakeKey(layerId, trackId) — a lane is baked once per layer it goes to, against that layer's duration — or by trackId alone */
  baked: ReadonlyMap<string, BakedComponent>;
  bakeMs: number;
}

/** A lane is baked against a layer's duration, so a lane that goes to two layers has two bakes. */
export function bakeKey(layerId: number | undefined, trackId: string): string {
  return layerId === undefined ? trackId : `${layerId}:${trackId}`;
}
const bakedFor = (baked: ReadonlyMap<string, BakedComponent>, r: CheckedRow) => baked.get(bakeKey(r.layerId, r.row.sourceTrackId)) ?? baked.get(r.row.sourceTrackId);

/** The companion record: what was evaluated, where it went and on what evidence. Source / Notch / job facts live here — the package's schema rejects them. */
export function buildProvenance(p: ProvenanceInput): Record<string, unknown> {
  const s = p.snapshot;
  const lanes = [...p.baked.values()];
  return {
    generator: { app: 'StruKture', version: p.appVersion, evaluator: s.evaluatorVersion, baker: p.bakerVersion },
    source: {
      project: p.projectName, songId: s.songId, song: s.songTitle, capturedAt: s.capturedAt,
      // song-local seconds: the show offset is recorded and never added to a key
      durationSeconds: s.durationSeconds, showOffset: p.showOffset, timeDomain: 'song-local seconds from 0',
      tempoFingerprint: fnv(JSON.stringify(s.timing)), tempoRanges: s.timing.tempoMap?.length ?? 0, beatDur: s.timing.beatDur,
      moodFingerprint: fnv(JSON.stringify(s.moods)), activeMoods: s.moods.filter((m) => m.weight > 0).length,
      moodPolicy: 'the mood stack as captured at export; a fader ridden live afterwards is not in this file',
      valueSpace: 'normalised 0–1 lane values, no unit conversion applied',
    },
    destination: { projectPath: p.preset.projectPath, projectSha256: p.catalog.project_sha256, lightactVersion: p.catalog.lightact_version, writerVersion: p.catalog.writer_version, ...p.preset.destination, breadcrumb: p.check.breadcrumb, runtimeDurationSeconds: p.check.layer?.runtime_duration_seconds ?? null, holdLastValueSeconds: Math.max(0, p.check.holdSeconds) },
    bindings: p.check.rows.map((r) => ({
      lane: r.lane?.label ?? r.row.sourceTrackId, trackId: r.row.sourceTrackId,
      group: r.lane?.group ? { id: r.lane.group.id, label: r.lane.group.label, kind: r.lane.group.kind, componentId: r.lane.component?.id, componentLabel: r.lane.component?.label, componentIndex: r.lane.componentIndex, constantValue: r.lane.component?.constantValue, units: r.lane.component?.units, authoredRange: r.lane.component?.authoredRange } : null,
      notch: r.lane?.component?.notchBinding ?? null,
      layerId: r.layerId ?? p.preset.destination.layerId, layer: r.layerLabel ?? null,
      variableId: r.row.variableId, curveId: r.row.curveId, variableName: r.variable?.name ?? r.row.variableName, variableGroup: r.variable?.variable_group_name ?? null,
      // layer-variable: an ordinary control, its downstream reported not certified · notch-exposed: proven against the block
      kind: r.kind, notchClaimWithdrawn: !!r.row.asVariable && !!r.lane?.component?.notchBinding,
      choices: r.row.choices ?? null,
      excluded: !!r.row.excluded, verdict: r.verdict, evidence: r.text, drives: r.binding?.consumers ?? [], graph: r.binding ?? null,
    })),
    excludedLanes: p.check.excludedLanes.map((l) => ({ trackId: l.track.id, lane: l.label, keys: l.track.keys.length })),
    unboundLanes: p.check.unboundLanes.map((l) => ({ trackId: l.track.id, lane: l.label, keys: l.track.keys.length })),
    layers: 'layers' in p.check ? (p.check as TimelineCheck).layers.map((l) => ({ layerId: l.layerId, trackId: l.trackId, layer: l.label, breadcrumb: l.check.breadcrumb, runtimeDurationSeconds: l.check.layer?.runtime_duration_seconds ?? null, holdSeconds: l.check.holdSeconds, bindings: l.check.rows.filter((r) => !r.row.excluded).length })) : undefined,
    notchNodes: (p.reports ?? [p.report]).flatMap((r) => r?.notch_nodes.map(({ inputs: _inputs, ...n }) => ({ layerId: r.layer_id, ...n })) ?? []),
    graphWarnings: (p.reports ?? [p.report]).flatMap((r) => r?.warnings ?? []),
    fidelity: {
      errorTarget: p.preset.errorTarget || DEFAULT_ERROR_TARGET,
      method: 'exact maximum of |lane − native chord| from the cubic critical points of every piece; audited as written and after one modelled native Save (float32 truncated to 8 decimals)',
      // LightAct stores a key's time as a float32 share of the layer: where the lane is steeper than that grid can place within the target, the bound is stated in time
      timing: {
        seconds: Math.max(0, ...lanes.map((b) => b.timingSeconds ?? 0)),
        stretches: lanes.reduce((n, b) => n + (b.timedChords ?? 0), 0),
        criterion: 'at every moment the exported value is within the error target of the lane\'s value at a moment no more than `seconds` (4e-7 of the layer) earlier or later. Used only for a stretch between two keys that cannot meet the target in value — the corner of a ramp steeper than about 20 / s lies between two points of LightAct\'s float32 time grid, and a Save moves a key by up to 1e-7 of the layer; `stretches` counts them. Everywhere else the shift is zero and the bound is the plain one.',
      },
      keysAfterLayerEnd: lanes.reduce((n, b) => n + (b.keysAfterEnd ?? 0), 0),
      notCovered: 'repeated Saves, and LightAct\'s own arithmetic between keys, are outside this bound',
      // a jump cannot come under a continuous bound: STEPPED segments go out under their own criterion, never presented as the one above
      steps: {
        count: lanes.reduce((n, b) => n + (b.steps ?? 0), 0),
        rampSeconds: Math.max(0, ...lanes.map((b) => b.stepRampSeconds ?? 0)),
        maxArrivalErrorSeconds: Math.max(0, ...lanes.map((b) => b.maxStepArrivalError ?? 0)),
        // jumps closer together than their ramp (keys stacked on one beat, a cut a hair after a cut) went out as ONE jump: from the value
        // before the first to the value after the last, arriving at the last; what lay between them lasted less than the ramp
        merged: lanes.reduce((n, b) => n + (b.mergedJumps ?? 0), 0),
        criterion: 'each STEPPED jump is a straight ramp of linear keys that ends at the step\'s time, its ends on the native time grid: the old value is held up to the window, the new value is reached at its end; inside the window and a guard of 1e-7 of the layer on either side the continuous error bound is NOT claimed. StruKture playback holds the old value AT the step\'s exact time and has the new one right after it; native Hold keys are not used (their boundary behaviour in playback was not measured).',
      },
      maxErrorAsWritten: Math.max(0, ...lanes.map((b) => b.maxErrorInitial)),
      maxErrorAfterOneSave: Math.max(0, ...lanes.map((b) => b.maxErrorAfterOneSave)),
      modelAgreement: Math.max(0, ...lanes.map((b) => b.modelMaxDifference)),
      lanes: lanes.map((b) => ({ trackId: b.trackId, lane: b.name, sourceKeys: b.sourceKeyCount, nativeKeys: b.nativeKeyCount, modes: [...new Set(b.modes)], constant: b.constant, tolerance: b.tolerance, attempts: b.attempts, maxErrorAsWritten: b.maxErrorInitial, maxErrorAfterOneSave: b.maxErrorAfterOneSave, timedStretches: b.timedChords ?? 0, keysAfterLayerEnd: b.keysAfterEnd ?? 0 })),
    },
    performance: { bakeMs: Math.round(p.bakeMs), sourceKeys: lanes.reduce((n, b) => n + b.sourceKeyCount, 0), nativeKeys: p.check.rows.filter((r) => !r.row.excluded).reduce((n, r) => n + (bakedFor(p.baked, r)?.nativeKeyCount ?? 0), 0) },
    issues: p.check.issues,
    options: { holdToLayerEnd: p.preset.holdToLayerEnd },
  };
}

// ---------- presets ----------

export function newPreset(projectPath: string, id: string): LightActExportPreset {
  return { id, projectPath, destination: { groupId: 0, timelineId: 0, trackId: 0, layerId: 0 }, breadcrumb: '', rows: [], excludedTrackIds: [], holdToLayerEnd: false, errorTarget: DEFAULT_ERROR_TARGET, updatedAt: new Date().toISOString() };
}

/** Same file, whatever the slashes or the case (Windows paths). */
export function samePath(a: string, b: string): boolean {
  const n = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return n(a) === n(b);
}

/**
 * A project's own identity: its folder, and its file name without the `__curves_<job>` tails the exports
 * add (`Show__curves_20260920T033434372Z_77d7a37b.la` → `show`). Lower case, forward slashes: Windows paths.
 */
export function projectLineage(path: string): { folder: string; stem: string } {
  const n = path.replace(/\\/g, '/').toLowerCase();
  const cut = n.lastIndexOf('/');
  const file = n.slice(cut + 1).replace(/\.la$/, '');
  return { folder: n.slice(0, cut + 1), stem: file.replace(/(?:__curves_\d{8}t\d{6,12}z_[0-9a-f]{8})+$/, '') || file };
}

/**
 * The bindings a song starts a project from when it has none of its own for it [0.22.8]. An export never writes
 * the project it read: it writes a new file beside it (`Show__curves_<job>.la`), and LightAct's own Save As makes
 * another — while a preset is kept per file. Pointing the panel at yesterday's copy of the same show would
 * otherwise open with nothing bound, and every lane would have to be linked again by hand.
 *
 * The newest preset that has rows is carried over — the one of the same file's export lineage first, then the
 * same folder's, then the newest anywhere, since a show is renamed as often as it is copied. Carrying claims
 * nothing: each row is re-pointed at the control of its name or its proven Notch identity (`healRows`) against
 * the project that was actually read, and judged by the check exactly as a saved row is.
 */
export function carryPreset(saved: readonly LightActExportPreset[], projectPath: string, id: string): { preset: LightActExportPreset; from: LightActExportPreset } | null {
  const want = projectLineage(projectPath);
  const rank = (p: LightActExportPreset) => {
    const x = projectLineage(p.projectPath);
    return (x.stem === want.stem ? 2 : 0) + (x.folder === want.folder ? 1 : 0);
  };
  let from: LightActExportPreset | null = null;
  for (const p of saved) {
    if (!p.rows.length || samePath(p.projectPath, projectPath)) continue;
    // on a tie the LAST saved wins: a song's presets are kept in the order they were made, and two saved in the same millisecond are one session
    if (!from || rank(p) > rank(from) || (rank(p) === rank(from) && p.updatedAt >= from.updatedAt)) from = p;
  }
  if (!from) return null;
  return { from, preset: { ...from, id, projectPath, rows: from.rows.map((r) => ({ ...r })), excludedTrackIds: [...from.excludedTrackIds], updatedAt: new Date().toISOString() } };
}

/** Rows whose lane is gone are dropped. Rows whose CONTROL is gone are healRows' business, once the layer is read. */
export function prunePreset(preset: LightActExportPreset, tracks: readonly KfTrack[]): LightActExportPreset {
  const ids = new Set(tracks.map((t) => t.id));
  return { ...preset, rows: preset.rows.filter((r) => ids.has(r.sourceTrackId)), excludedTrackIds: preset.excludedTrackIds.filter((id) => ids.has(id)) };
}
