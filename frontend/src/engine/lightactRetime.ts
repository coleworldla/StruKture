/**
 * TIMECODE & ORDER [0.59.12] — the set list re-ordered and its TC offsets changed, reflected in LightAct without touching
 * anything else (Cole: "rearrange the setlist in strukture and change timecode … I do not want to delete any of the contents
 * just rearrange the project"). Pure: the plan, the helper's bundle and the job; the store connects it to the set list.
 *
 *   - each song's timeline (found as CREATE TIMELINES finds it: its bindings, its name, a pick) gets its Start TC moved to
 *     the song's TC offset — LightAct keeps it on the timeline's FIRST section (measured, 4.16.5); every other section with
 *     a Start TC of its own moves by the same amount, so it keeps its place against the first. Nothing else of the timeline
 *     changes: its sections (made by hand or not), layers, tracks and keys stay as they are, so sections made by hand are
 *     never a reason to refuse it, as they are for CREATE TIMELINES;
 *   - the timelines of each group are put in the set list's order — the LAST song at the top (Cole: "with the last song
 *     being on the top it just helps with me following the show"), or the first, or left as they are. Timelines that are no
 *     song's stay below them, in the order they had. Only the order changes: every timeline is the record it was;
 *   - never a timeline made, renamed or deleted: a song with no timeline yet is listed, and CREATE TIMELINES makes it.
 *
 * The helper (scripts/lightact/la_timelines.py, `retime` entries and `timeline_order`) checks the same rules against the
 * saved project and writes through the transaction every LIGHTACT BRIDGE export uses: a verified backup, a new project
 * beside the original, a receipt — the show file itself is never written.
 */
import type { ExportArtifacts, ExportErrorCode, LaCatalog, LaCue } from './lightactTypes';
import { newJobId, type HelperError, type HelperProgress, type HelperRunner } from './lightactJob';
import { songTargets, toleranceOf, type SongTimelinePlan, type TimelineChoice, type TimelineSong } from './lightactTimelines';

const BUNDLE_SCHEMA = 'strukture.lightact-curve-bundle.v1';

/** Which end of each group the set list's songs start at: the LAST song on top (the default), the first, or no new order. */
export type OrderTop = 'last' | 'first' | 'off';

/** Where a timeline's Start TC is, as the helper reads it (la_timeline_format.synced_start). */
export function syncedStartOf(cues: readonly LaCue[] | null): { state: 'first' | 'none' | 'later' | 'unread'; seconds: number | null; later: LaCue[] } {
  if (!cues || !cues.length || cues[0].seconds !== 0 || cues.some((c) => c.tc_mode !== 0 && c.tc_mode !== 1)) return { state: 'unread', seconds: null, later: [] };
  const later = cues.slice(1).filter((c) => c.tc_mode === 1);
  if (cues[0].tc_mode === 1) return { state: 'first', seconds: cues[0].tc_seconds, later };
  return { state: later.length ? 'later' : 'none', seconds: null, later };
}

export interface SongRetimePlan {
  songId: string;
  song: string;
  /** RETIME (its Start TC moves) · SET (it had none: the first section gets it) · KEEP (already right) · SKIP · BLOCKED */
  action: 'retime' | 'set' | 'keep' | 'skip' | 'blocked';
  why: SongTimelinePlan['why'] | null;
  groupId: number | null;
  timelineId: number | null;
  timelineName: string;
  /** the timeline's Start TC now, in seconds (null = none) */
  fromSeconds: number | null;
  /** the song's TC offset, in seconds and as typed (0 / '' = none) */
  toSeconds: number;
  tcOffset: string;
  /** other sections with a Start TC of their own, which move by the same amount */
  alsoMoves: string[];
  reason?: string;
  notes: string[];
}

export interface GroupOrderPlan {
  groupId: number;
  group: string;
  before: { id: number; name: string }[];
  /** the new order, top first; `song` = the set-list song a timeline is */
  after: { id: number; name: string; song?: string }[];
  changes: boolean;
}

export interface RetimePlan {
  songs: SongRetimePlan[];
  groups: GroupOrderPlan[];
  top: OrderTop;
  writable: boolean;
  formatNote: string | null;
  /** timelines whose Start TC moves (RETIME + SET) and groups whose order changes */
  retimes: number;
  reorders: number;
}

export function planRetime(o: { catalog: LaCatalog; songs: readonly TimelineSong[]; choices?: Readonly<Record<string, TimelineChoice>>; top?: OrderTop }): RetimePlan {
  const { catalog, songs } = o;
  const top = o.top ?? 'last';
  const format = catalog.timeline_format;
  const tolerance = toleranceOf(catalog);
  const infos = new Map((catalog.timelines ?? []).map((t) => [t.timeline_id, t]));
  const { asked, owner } = songTargets(catalog, songs, o.choices);
  // the timeline each song HAS (for the order too, whatever happens to its Start TC)
  const has: (number | null)[] = songs.map((_s, i) => { const t = asked[i].target; return t && owner.get(t.id) === i ? t.id : null; });

  const plans = songs.map((song, i): SongRetimePlan => {
    const a = asked[i];
    const to = song.tcStartSeconds && song.tcStartSeconds > 0 ? song.tcStartSeconds : 0;
    const base: SongRetimePlan = { songId: song.id, song: song.name, action: 'skip', why: null, groupId: null, timelineId: null, timelineName: '', fromSeconds: null, toSeconds: to, tcOffset: to ? song.tcOffset ?? '' : '', alsoMoves: [], notes: [] };
    if (a.skip) return { ...base, reason: 'left out' };
    if (a.reason) return { ...base, action: 'blocked', reason: a.reason };
    const t = a.target;
    if (!t || has[i] === null) {
      const first = t ? songs[owner.get(t.id)!].name : null;
      return { ...base, action: 'blocked', reason: first && !t!.loose ? `${first} already goes into "${t!.name}" — a timeline takes one song: pick another timeline for one of them` : 'no timeline in LightAct carries it yet — CREATE TIMELINES makes one' };
    }
    const where = { why: t.why, groupId: t.groupId, timelineId: t.id, timelineName: t.name };
    const notes = t.loose ? [`"${t.name}" was found by part of its name — pick it to confirm`] : [];
    if (song.tcError) return { ...base, ...where, notes, action: 'blocked', reason: `${song.tcError} — fix it in the set list, or SKIP the song` };
    const read = syncedStartOf(infos.get(t.id)?.cues ?? null);
    const from = read.seconds;
    const withFrom = { ...base, ...where, notes, fromSeconds: from, alsoMoves: read.later.map((c) => c.name || '?') };
    if (!to) return { ...withFrom, action: 'skip', reason: 'the song has no TC offset — its timeline\'s Start TC is left as it is' };
    if (read.state === 'unread') return { ...withFrom, action: 'blocked', reason: `"${t.name}" does not store its sections or their Start TC the way LightAct's were measured — nothing is written to it` };
    if (read.state === 'later') return { ...withFrom, action: 'blocked', reason: `"${t.name}" has its Start TC on a later section (${read.later.map((c) => `"${c.name}"`).join(', ')}), not on its first — put it on the first section in LightAct` };
    if (from !== null && Math.abs(from - to) <= tolerance(to)) return { ...withFrom, action: 'keep' };
    return { ...withFrom, action: from === null ? 'set' : 'retime' };
  });

  // each group with a song's timeline in it: the songs' timelines in set-list order (the last on top), then the rest as they were
  const songOf = new Map<number, { i: number; name: string }>();
  has.forEach((id, i) => { if (id !== null) songOf.set(id, { i, name: songs[i].name }); });
  const groups: GroupOrderPlan[] = [];
  if (top !== 'off') {
    for (const g of catalog.groups) {
      const mine = g.timelines.filter((x) => songOf.has(x.id));
      if (!mine.length) continue;
      const sorted = [...mine].sort((x, y) => (top === 'last' ? -1 : 1) * (songOf.get(x.id)!.i - songOf.get(y.id)!.i));
      const rest = g.timelines.filter((x) => !songOf.has(x.id));
      const after = [...sorted.map((x) => ({ id: x.id, name: x.name, song: songOf.get(x.id)!.name })), ...rest.map((x) => ({ id: x.id, name: x.name }))];
      const before = g.timelines.map((x) => ({ id: x.id, name: x.name }));
      groups.push({ groupId: g.id, group: g.name, before, after, changes: after.some((x, k) => x.id !== before[k].id) });
    }
  }
  return {
    songs: plans, groups, top, writable: !!format?.writable, formatNote: format ? format.note : 'This helper does not read LightAct timelines.',
    retimes: plans.filter((p) => p.action === 'retime' || p.action === 'set').length,
    reorders: groups.filter((g) => g.changes).length,
  };
}

/** One song's part of the helper's bundle: its timeline's Start TC from → to. */
export interface RetimeEntry { song: string; song_id: string; action: 'retime'; group_id: number; timeline_id: number; timeline_name: string; tc_start_seconds: number; tc_from_seconds: number | null }
export interface OrderEntry { group_id: number; timeline_ids: number[] }

export function retimeBundle(plan: RetimePlan): { timelines: RetimeEntry[]; timeline_order: OrderEntry[] } {
  return {
    timelines: plan.songs.filter((p) => p.action === 'retime' || p.action === 'set').map((p) => ({
      song: p.song, song_id: p.songId, action: 'retime' as const, group_id: p.groupId!, timeline_id: p.timelineId!, timeline_name: p.timelineName, tc_start_seconds: p.toSeconds, tc_from_seconds: p.fromSeconds,
    })),
    timeline_order: plan.groups.filter((g) => g.changes).map((g) => ({ group_id: g.groupId, timeline_ids: g.after.map((x) => x.id) })),
  };
}

// ---------- the job ----------

/** What the helper did (its receipt's `timelines`): a timeline's Start TC moved, or a group put in order. */
export type HelperRetimeChange =
  | { kind: 'timeline'; action: 'retime'; song: string; song_id: string; group_id: number; timeline_id: number; name: string; tc_start_seconds: number; tc_from_seconds: number | null; moved: { cue_id: number; name: string; from: number | null; to: number }[] }
  | { kind: 'order'; group_id: number; group: string; before: number[]; after: number[]; names: string[] };

export type RetimeJobState = 'validating' | 'backing_up' | 'writing_copy' | 'complete' | 'failed' | 'stale' | 'cancelled' | 'recovery_required';

export interface RetimeResult {
  state: RetimeJobState;
  jobId: string;
  artifacts: ExportArtifacts | null;
  changes: HelperRetimeChange[];
  /** the receipt names exactly the plan: each timeline's new Start TC, each group's new order */
  asPlanned: boolean;
  error?: { code: ExportErrorCode; message: string; detail?: Record<string, unknown> };
}

interface HelperReport { job_id: string; source_path: string; source_sha256: string; backup_path: string; backup_sha256: string; output_path: string; output_sha256: string; package_path: string; package_sha256: string; native_keys_path: string; provenance_path: string; journal_path: string; report_path: string; timelines?: HelperRetimeChange[] }

/** Does the receipt say the helper did the plan: every timeline's Start TC (within what LightAct holds), every group's order? */
export function retimeReceiptMatches(bundle: ReturnType<typeof retimeBundle>, done: readonly HelperRetimeChange[], tolerance: (s: number) => number = () => 0): boolean {
  const retimes = done.filter((d): d is Extract<HelperRetimeChange, { kind: 'timeline' }> => d.kind === 'timeline');
  const orders = done.filter((d): d is Extract<HelperRetimeChange, { kind: 'order' }> => d.kind === 'order');
  if (retimes.length !== bundle.timelines.length || orders.length !== bundle.timeline_order.length) return false;
  return bundle.timelines.every((e, i) => retimes[i].action === 'retime' && retimes[i].timeline_id === e.timeline_id && Math.abs(retimes[i].tc_start_seconds - e.tc_start_seconds) <= tolerance(e.tc_start_seconds))
    && bundle.timeline_order.every((e, i) => orders[i].group_id === e.group_id && orders[i].after.join() === e.timeline_ids.join());
}

export async function runRetimeJob(o: { runner: HelperRunner; catalog: LaCatalog; plan: RetimePlan; appVersion: string; projectName: string; signal?: AbortSignal; onState?: (state: RetimeJobState, progress: number, message: string) => void }): Promise<RetimeResult> {
  const say = o.onState ?? (() => undefined);
  const jobId = newJobId();
  const result: RetimeResult = { state: 'failed', jobId, artifacts: null, changes: [], asPlanned: false };
  const fail = (state: RetimeJobState, code: ExportErrorCode, message: string, detail?: Record<string, unknown>): RetimeResult => {
    Object.assign(result, { state, error: { code, message, detail } });
    say(state, 1, message);
    return result;
  };
  const bundle = retimeBundle(o.plan);
  if (!bundle.timelines.length && !bundle.timeline_order.length) return fail('failed', 'INVALID_REQUEST', 'Nothing to write: every timeline already has its Start TC and its place.');
  if (!o.plan.writable) return fail('failed', 'UNMEASURED_FORMAT', o.plan.formatNote || 'LightAct\'s timeline format is not measured for this project\'s build.');
  const project = o.catalog.project_path;
  if (!project) return fail('failed', 'INVALID_REQUEST', 'The project was not read from a file.');
  const provenance = {
    generator: { app: 'StruKture', version: o.appVersion, feature: 'TIMECODE & ORDER' }, project: o.projectName, top: o.plan.top,
    songs: o.plan.songs.map((p) => ({ songId: p.songId, song: p.song, action: p.action, timeline: p.timelineName, timelineId: p.timelineId, fromSeconds: p.fromSeconds, toSeconds: p.toSeconds, reason: p.reason ?? null })),
    groups: o.plan.groups.map((g) => ({ groupId: g.groupId, group: g.group, before: g.before.map((x) => x.id), after: g.after.map((x) => x.id) })),
  };
  const files = { 'package.json': JSON.stringify({ schema: BUNDLE_SCHEMA, packages: [], timelines: bundle.timelines, timeline_order: bundle.timeline_order }), 'provenance.json': JSON.stringify(provenance) };
  const stageOf = (s: string): RetimeJobState => (s === 'backing_up' ? s : s === 'writing_copy' || s === 'complete' ? 'writing_copy' : 'validating');
  say('validating', 0.05, `${bundle.timelines.length} Start TC${bundle.timelines.length === 1 ? '' : 's'}, ${bundle.timeline_order.length} group${bundle.timeline_order.length === 1 ? '' : 's'} to re-order — checking against the project`);
  let report: HelperReport;
  try {
    report = await o.runner.run<HelperReport>({ command: 'export', project, package: { $file: 'package.json' }, provenance: { $file: 'provenance.json' }, job_id: jobId, expected_project_sha256: o.catalog.project_sha256 },
      { files, jobId, signal: o.signal, onProgress: (p: HelperProgress) => say(stageOf(p.stage), 0.05 + 0.9 * p.progress, p.message) });
  } catch (e) {
    const h = e as HelperError;
    const state: RetimeJobState = h.code === 'CANCELLED' ? 'cancelled' : h.code === 'STALE_PROJECT' ? 'stale' : h.code === 'RECOVERY_REQUIRED' ? 'recovery_required' : 'failed';
    return fail(state, h.code ?? 'INTERNAL', h.message ?? String(e), h.detail);
  }
  result.artifacts = { jobId: report.job_id, sourcePath: report.source_path, sourceSha256: report.source_sha256, backupPath: report.backup_path, backupSha256: report.backup_sha256, outputPath: report.output_path, outputSha256: report.output_sha256, packagePath: report.package_path, packageSha256: report.package_sha256, reportPath: report.report_path, provenancePath: report.provenance_path, nativeKeysPath: report.native_keys_path, journalPath: report.journal_path };
  result.changes = report.timelines ?? [];
  result.asPlanned = retimeReceiptMatches(bundle, result.changes, toleranceOf(o.catalog));
  if (!result.asPlanned) return fail('failed', 'OUTPUT_PUBLISH_FAILED', `The project copy was written, but its receipt does not list the planned Start TCs and order. Do not use ${report.output_path}; please report this (job ${jobId}).`);
  result.state = 'complete';
  say('complete', 1, 'project copy created');
  return result;
}
