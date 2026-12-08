/**
 * KEYFRAMES' side of the export preview [0.25.0]: what LightAct will make of each lane, kept for the session and drawn
 * on the lanes — LANE / PARAMETER › PREVIEW EXPORT, the EXPORT COST chips and the lane marks (the native keys as ticks,
 * the step ramps, the part after the layer's end, the merged jumps, a CHOICE lane's named blocks).
 *
 * The bakes are lightactPreview's: ONE request per run on its session worker, every lane of it at once. A result is kept
 * per lane under the hash of what it was baked from (laneHash — the keys' bits, the moods that reach the lane, the tempo
 * map, the targets' options), so a lane that changed since is known at once: its marks go STALE (dashed) until it runs
 * again. Some lanes run again by themselves (the scheduler, mounted by the KEYFRAMES panel): 600 ms after a change, each
 * lane that was previewed by hand this session, every lane bound to a CHOICE row (its blocks stay drawn) and every
 * lane a value row binds whose estimate is 200,000 native keys or more — each only while its estimate is at most
 * 1,000,000 (a bake that size takes seconds; above it a lane runs on request and its marks stay STALE). The bakes
 * wait while the song plays or timecode is actually chased (a chasing engine's input locked — FOLLOW or Auto-play
 * merely armed, with nothing arriving, holds nothing) and run on the stop; the STALE marks never wait. A song switch
 * lets every result and mark go; the lanes previewed by hand are kept per song, so coming back re-runs them.
 *
 * Only the ACTIVE song is previewed, and only its lanes are marked. Results, marks and the schedule are session state:
 * nothing here is saved, undoable, or marks the project unsaved.
 *
 * Impure (the stores, the worker). Imported by shell/ and panels/ only; it reads nothing of another module at load —
 * its song-switch listener, its subscriptions and its timers are made on first use, and every piece of module state
 * is a `var` read at call time.
 */
import { useEffect } from 'react';
import { create, type StoreApi, type UseBoundStore } from 'zustand';
import { cancelPreviewWorker, laneHash, laneTargets, previewSnapshot, runLanePreviews, songTargets, type LanePreviewResult, type LaneTargetInfo } from './lightactPreview';
import { songContext, useLightAct } from './lightactStore';
import { DEFAULT_ERROR_TARGET } from './lightactTypes';
import { COST_NEAR, costLevel, estimateNativeKeys, formatCost } from './kfGen/cost';
import { setKfLaneMarksMany, type KfLaneMarks } from './drawKf';
import { E, onActiveSong, type KfTrack, type ParameterGroup } from './state';
import { makeSecondsToBeat } from './tempoMap';
import { useKeyframes } from './keyframes';
import { useMoods } from './moods';
import { useRouting } from './routing';
import { useSections } from './sections';
import { useTempo } from './tempo';
import { useTransport } from './clock';
import { effectiveEngine, useTimecode } from './timecode';
import { followable } from './tcFollow';
import { useApp } from '@/store/app';
import { log } from '@/log/log';
import type { EvalMood, EvalTiming } from './parameterEvaluation';

/** A lane re-runs by itself only while its estimate is at most this: a bake that size already takes seconds in the worker. */
export const AUTO_PREVIEW_MAX_NATIVE = 1_000_000;
/** How long the scheduler waits after the last change (a key edit, a mood fader, a tempo edit) before it bakes. */
export const AUTO_PREVIEW_DEBOUNCE_MS = 600;
/**
 * laneCost's answer is counted again only once what it reads — the keys, the moods, the bindings, the tempo map, the
 * sections — has been still this long (a drag re-renders every frame, a MIDI fader sends many messages a second).
 */
export const COST_DEBOUNCE_MS = 300;

/**
 * One lane's preview: `status` of its last run, the `result` kept (with the `hash` it was baked from — kept through a
 * later run's error or CANCEL), the run's `error` text, `auto` once it was previewed by hand this session (it then
 * re-runs by itself), and `stale` once the scheduler found the lane changed since its result.
 */
export interface LanePreviewState { status: 'idle' | 'running' | 'done' | 'error'; hash?: string; result?: LanePreviewResult; error?: string; auto: boolean; stale: boolean }
export const useKfPreview: UseBoundStore<StoreApi<{ rev: number; lanes: Record<string, LanePreviewState> }>> = create<{ rev: number; lanes: Record<string, LanePreviewState> }>(() => ({ rev: 0, lanes: {} }));
/** The run under way, for the spinner: its lanes and the worker's progress (jobs done of the jobs sent); null when none runs. */
export const useKfPreviewProgress = create<{ run: { trackIds: string[]; done: number; total: number } | null }>(() => ({ run: null }));

/**
 * What a lane costs LightAct, as a chip says it: see laneCost. `controls` (only when more than one): how many controls
 * the counted bake goes out to — EXPORT writes the lane's keys once per control of a layer [0.25.0].
 */
export interface LaneCost { native: number; exact: boolean; level: 'ok' | 'near' | 'over'; bound: boolean; choiceSwitches?: number; controls?: number }

interface Run { token: number; ctl: AbortController; songId: string; ids: string[]; byHand: boolean; hashes?: Map<string, string> }
interface Schedule { mounts: number; unsub: (() => void)[]; timer: ReturnType<typeof setTimeout> | null; waiting: boolean; again: boolean }
/**
 * A lane's targets as of `key`, and — worked out only when asked — its estimate (laneEstimateNow: never for a lane no
 * value row binds unless the scheduler must weigh it) and its hash (laneHashNow). The lane, its song's timing, groups
 * and the moods are the ones of `key`.
 */
interface Facts { songId: string; key: string; info: LaneTargetInfo; tr: KfTrack; timing: EvalTiming | null; groups: readonly ParameterGroup[]; moods: readonly EvalMood[]; estimate?: number | null; hash?: string | null }

// (all `var`, all made on first use: nothing here may be read before the module has run)
// eslint-disable-next-line no-var
var wired: boolean | undefined;
// eslint-disable-next-line no-var
var current: Run | null | undefined;
// eslint-disable-next-line no-var
var seq: number | undefined;
/** lane → the run it is in: a run that is let go touches only the lanes no later run took */
// eslint-disable-next-line no-var
var laneRun: Map<string, number> | undefined;
/** lane → the marks its result draws (null: nothing to draw), so a STALE copy can be made and taken back */
// eslint-disable-next-line no-var
var fresh: Map<string, KfLaneMarks | null> | undefined;
/** lane → the hash an automatic run failed on: the same lane is not tried again until it changes */
// eslint-disable-next-line no-var
var failedAt: Map<string, string> | undefined;
// eslint-disable-next-line no-var
var factsMemo: Map<string, Facts> | undefined;
// eslint-disable-next-line no-var
var costMemo: Map<string, { songId: string; key: string; rev: number; value: LaneCost | null }> | undefined;
/** what laneCost reads (inputsKey) as last seen, and when it moved (laneCost's debounce) */
// eslint-disable-next-line no-var
var inputsSeen: { key: string; at: number } | undefined;
// eslint-disable-next-line no-var
var costTimer: ReturnType<typeof setTimeout> | null | undefined;
// eslint-disable-next-line no-var
var sched: Schedule | undefined;
/** song → the lanes previewed by hand in it this session: a song switch lets their results go, not this — they re-run when the song is back */
// eslint-disable-next-line no-var
var handRun: Map<string, Set<string>> | undefined;

const blank = (): LanePreviewState => ({ status: 'idle', auto: false, stale: false });

function patchLanes(fn: (lanes: Record<string, LanePreviewState>) => Record<string, LanePreviewState> | null): void {
  const next = fn(useKfPreview.getState().lanes);
  if (next) useKfPreview.setState((s) => ({ rev: s.rev + 1, lanes: next }));
}

/**
 * On first use: a song switch lets everything go, and the last change of what laneCost reads — the keys, the moods,
 * the bindings, the tempo map, the sections — is timed for its debounce, the moment it happens.
 */
function wire(): void {
  if (wired) return;
  wired = true;
  onActiveSong(() => songSwitched());
  const moved = (a: { rev: number }, b: { rev: number }) => { if (a.rev !== b.rev) inputsSeen = { key: inputsKey(), at: Date.now() }; };
  useKeyframes.subscribe(moved); useMoods.subscribe(moved); useLightAct.subscribe(moved); useTempo.subscribe(moved); useSections.subscribe(moved);
}

/**
 * Another song: the run under way is let go, and every result, mark and memo with it — the new song's lanes run afresh.
 * The lanes previewed by hand (handRun, per song) are kept: back on their song they are due again, with no result.
 */
function songSwitched(): void {
  const r = current;
  current = null;
  r?.ctl.abort();
  laneRun = new Map(); fresh = new Map(); failedAt = new Map(); factsMemo = new Map(); costMemo = new Map();
  if (costTimer) clearTimeout(costTimer);
  costTimer = null;
  useKfPreview.setState((s) => ({ rev: s.rev + 1, lanes: {} }));
  useKfPreviewProgress.setState({ run: null });
  // (drawKf's own onActiveSong has taken the marks away; the new song's lanes are looked at once it is in place)
  poke();
}

// ---------- what a lane is, as the preview sees it ----------

const evalTrack = (tr: KfTrack) => ({ id: tr.id, name: tr.name, moodKey: tr.moodKey, smooth: tr.smooth !== false, keys: tr.keys });
const constantOf = (groups: readonly ParameterGroup[], trackId: string) => groups.flatMap((g) => g.components).find((x) => x.scalarTrackId === trackId)?.constantValue;

/**
 * The native keys a lane is estimated at: kfGen/cost over its keys and the moods that reach it, with the error target
 * of its densest value target (the smallest target — the preset's own), or the export's default for a lane with none.
 */
function laneEstimate(tr: KfTrack, info: LaneTargetInfo, timing: EvalTiming, moods: readonly EvalMood[], groups: readonly ParameterGroup[]): number {
  let errorTarget = Infinity;
  for (const t of info.targets) if (t.kind === 'value' && t.options) errorTarget = Math.min(errorTarget, t.options.errorTarget);
  return estimateNativeKeys(evalTrack(tr), timing, moods, { errorTarget: Number.isFinite(errorTarget) ? errorTarget : DEFAULT_ERROR_TARGET, constant: constantOf(groups, tr.id) });
}

/** The revs of every store a lane's targets, estimate and hash read. */
function inputsKey(): string {
  return `${useKeyframes.getState().rev}|${useMoods.getState().rev}|${useLightAct.getState().rev}|${useTempo.getState().rev}|${useSections.getState().rev}|${useApp.getState().songs.length}`;
}
/** Everything a lane's targets, estimate and hash depend on — the song, and the revs of the stores they read. */
function contentKey(songId: string): string {
  return `${songId}|${inputsKey()}`;
}

/**
 * A lane's targets, memoised on contentKey — the binding first: its estimate and its hash are worked out only when
 * asked (laneEstimateNow, laneHashNow), so a lane no value row binds is never estimated for a chip.
 */
function laneFacts(songId: string, trackId: string, key = contentKey(songId)): Facts | null {
  const memo = (factsMemo ??= new Map());
  const hit = memo.get(trackId);
  if (hit && hit.songId === songId && hit.key === key) return hit;
  const c = songContext(songId);
  const tr = c?.tracks.find((t) => t.id === trackId);
  if (!c || !tr) { memo.delete(trackId); return null; }
  const facts: Facts = { songId, key, info: laneTargets(songId, trackId), tr, timing: c.timing, groups: c.groups, moods: useMoods.getState().moods };
  memo.set(trackId, facts);
  return facts;
}

/** The lane's estimate (null while the song's timing is unknown), worked out on the first ask and kept with its facts. */
function laneEstimateNow(facts: Facts): number | null {
  if (facts.estimate !== undefined) return facts.estimate;
  facts.estimate = facts.timing ? laneEstimate(facts.tr, facts.info, facts.timing, facts.moods, facts.groups) : null;
  return facts.estimate;
}

/** A value row binds the lane: the one kind of lane a chip counts, and the one the estimate is for. */
const valueBound = (info: LaneTargetInfo) => info.bound && info.targets.some((t) => t.kind === 'value');

/** The hash a bake of the lane now would be kept under (null while the song's timing is unknown). */
function laneHashNow(songId: string, trackId: string, facts: Facts): string | null {
  if (facts.hash !== undefined) return facts.hash;
  const snap = previewSnapshot(songId, [trackId]);
  facts.hash = snap ? laneHash(snap, trackId, facts.info.targets) : null;
  return facts.hash;
}

// ---------- the marks a result draws ----------

/** Beat order, no overlap: a window starting inside the one before it is joined to it. */
function joined(list: { from: number; to: number }[]): { from: number; to: number }[] {
  list.sort((a, b) => a.from - b.from);
  const out: { from: number; to: number }[] = [];
  for (const w of list) {
    if (!(w.to > w.from)) continue;
    const last = out[out.length - 1];
    if (last && w.from <= last.to) last.to = Math.max(last.to, w.to); else out.push({ ...w });
  }
  return out;
}

/**
 * What a result draws on its lane, in beats of the song's tempo map: the first value target's native keys as ticks
 * (sorted), its step windows, the beat of the layer's end when keys lie after it, its merged jumps — and the first
 * CHOICE target's switches as blocks named by the control's entries. An ESTIMATE target's marks are 'estimate'. Null
 * when there is nothing to draw (a refusal, a lane with no target).
 */
export function marksOfResult(r: LanePreviewResult, toBeat: (seconds: number) => number): KfLaneMarks | null {
  const value = r.targets.find((x) => x.target.kind === 'value');
  const choice = r.targets.find((x) => x.target.kind === 'choice' && x.outcome.ok);
  const lead = value ?? choice;
  if (!lead) return null;
  const m: KfLaneMarks = { state: lead.target.estimate ? 'estimate' : 'exact' };
  let any = false;
  const o = value?.outcome;
  if (value && o && o.ok && o.kind === 'value') {
    const t = o.ticks;
    const ticks = new Float64Array(t.length);
    let prev = -Infinity;
    for (let i = 0; i < t.length; i++) {
      const b = toBeat(t[i]);
      prev = b >= prev ? b : prev;                                                       // (never out of order, whatever the rounding at a tempo change)
      ticks[i] = prev;
    }
    m.ticks = ticks;
    const windows = joined(o.summary.stepWindows.map((w) => ({ from: toBeat(w.t0), to: toBeat(w.t1) })));
    if (windows.length) m.windows = windows;
    if (o.summary.keysAfterEnd > 0) m.afterEnd = toBeat(value.target.durationSeconds);
    if (o.summary.mergedAt.length) m.merged = o.summary.mergedAt.map(toBeat).sort((a, b) => a - b);
    any = true;
  }
  const c = choice?.outcome;
  if (choice && c && c.ok && c.kind === 'choice') {
    const sw = c.switches;
    const names = choice.target.names ?? [];
    const count = choice.target.count ?? names.length;
    const blocks: NonNullable<KfLaneMarks['blocks']> = [];
    for (let i = 0; i < sw.length; i++) {
      const from = toBeat(sw[i].seconds);
      const to = toBeat(i + 1 < sw.length ? sw[i + 1].seconds : choice.target.durationSeconds);
      if (to > from) blocks.push({ from, to, band: sw[i].band, count, label: names[sw[i].band] ?? `${sw[i].band + 1}` });
    }
    if (blocks.length) { m.blocks = blocks; any = true; }
  }
  return any ? m : null;
}

// ---------- runs ----------

/** Let a run go: its signal cancels the worker (lightactPreview), its lanes still running go back to idle. */
function letGo(r: Run): void {
  if (current === r) current = null;
  r.ctl.abort();
  const own = laneRun;
  patchLanes((lanes) => {
    let next: Record<string, LanePreviewState> | null = null;
    for (const id of r.ids) {
      const s = lanes[id];
      if (!s || s.status !== 'running' || own?.get(id) !== r.token) continue;
      (next ??= { ...lanes })[id] = { ...s, status: 'idle' };
    }
    return next;
  });
}

/** The lanes of a song previewed by hand this session (made on first use). */
function handOf(songId: string): Set<string> {
  const all = (handRun ??= new Map());
  let set = all.get(songId);
  if (!set) all.set(songId, (set = new Set()));
  return set;
}

function run(songId: string, ids: string[], byHand: boolean, hashes?: Map<string, string>): Promise<void> {
  const token = (seq = (seq ?? 0) + 1);
  const r: Run = { token, ctl: new AbortController(), songId, ids, byHand, hashes };
  current = r;
  const own = (laneRun ??= new Map());
  for (const id of ids) own.set(id, token);
  const hand = handOf(songId);
  if (byHand) for (const id of ids) hand.add(id);
  patchLanes((lanes) => {
    const next = { ...lanes };
    // auto: previewed by hand this session — this run, or one before a song switch away and back
    for (const id of ids) { const s = next[id] ?? blank(); next[id] = { ...s, status: 'running', error: undefined, auto: s.auto || hand.has(id) }; }
    return next;
  });
  useKfPreviewProgress.setState({ run: { trackIds: ids, done: 0, total: 0 } });
  let asked: Promise<LanePreviewResult[]>;
  try {
    asked = runLanePreviews(songId, ids, { signal: r.ctl.signal, onProgress: (done, total) => { if (current === r) useKfPreviewProgress.setState({ run: { trackIds: ids, done, total } }); } });
  } catch (e) { asked = Promise.reject(e); }
  return asked.then((results) => landed(r, results), (e) => failed(r, e)).finally(() => ended(r));
}

/** A run's results: kept per lane (the lanes a later run took are left to it), their marks set in ONE burst. */
function landed(r: Run, results: readonly LanePreviewResult[]): void {
  if (r.songId !== E.songId) return;                                                   // the song it was for is not the one shown
  const own = laneRun;
  const timing = songContext(r.songId)?.timing;
  const toBeat = timing ? makeSecondsToBeat(timing) : null;
  const marks = new Map<string, KfLaneMarks | null>();
  const kept = (fresh ??= new Map());
  const mine = results.filter((x) => own?.get(x.trackId) === r.token);
  if (!mine.length) return;
  patchLanes((lanes) => {
    const next = { ...lanes };
    for (const x of mine) {
      const m = toBeat ? marksOfResult(x, toBeat) : null;
      kept.set(x.trackId, m);
      marks.set(x.trackId, m);
      failedAt?.delete(x.trackId);
      next[x.trackId] = { status: 'done', hash: x.hash, result: x, auto: next[x.trackId]?.auto ?? r.byHand, stale: false };
    }
    return next;
  });
  setKfLaneMarksMany(marks);
  if (r.byHand) log('info', 'keyframes', resultLine(mine));
}

/** A run that did not come back: CANCEL leaves its lanes as they were (idle), anything else is the lanes' error, with its text. */
function failed(r: Run, e: unknown): void {
  if (r.songId !== E.songId) return;
  const cancelled = r.ctl.signal.aborted || (e as { code?: string } | null)?.code === 'CANCELLED';
  const text = e instanceof Error ? e.message : String(e);
  const own = laneRun;
  patchLanes((lanes) => {
    let next: Record<string, LanePreviewState> | null = null;
    for (const id of r.ids) {
      if (own?.get(id) !== r.token) continue;
      const s = lanes[id] ?? blank();
      (next ??= { ...lanes })[id] = cancelled ? { ...s, status: 'idle' } : { ...s, status: 'error', error: text };
      const h = r.hashes?.get(id);
      if (!cancelled && h) (failedAt ??= new Map()).set(id, h);
    }
    return next;
  });
  if (!cancelled && r.byHand) log('warn', 'keyframes', `PREVIEW EXPORT — ${text}`);
}

function ended(r: Run): void {
  if (current !== r) return;
  current = null;
  useKfPreviewProgress.setState({ run: null });
  // a change that came while it ran is looked at now
  const s = sched;
  if (s?.mounts && s.again) { s.again = false; check(); }
}

const laneName = (id: string) => (E.kfTracks.find((t) => t.id === id)?.name.trim() || id).toUpperCase();

/** 'PREVIEW EXPORT · DIMMER — 60,481 native keys' · 'PREVIEW EXPORT · DIMMER · HUE — 60,481 native keys on the densest (DIMMER) · 1 refused (RESOURCE_LIMIT on HUE)' */
function resultLine(results: readonly LanePreviewResult[]): string {
  let densest = 0, who = '';
  const refused: string[] = [];
  for (const r of results) {
    for (const { outcome } of r.targets) {
      if (!outcome.ok) refused.push(`${outcome.code} on ${laneName(r.trackId)}`);
      else if (outcome.kind === 'value' && outcome.summary.nativeKeyCount > densest) { densest = outcome.summary.nativeKeyCount; who = laneName(r.trackId); }
    }
  }
  const names = results.map((r) => laneName(r.trackId)).join(' · ');
  return `PREVIEW EXPORT · ${names}${densest ? ` — ${formatCost(densest, true)} native keys${results.length > 1 ? ` on the densest (${who})` : ''}` : ''}${refused.length ? ` · ${refused.length} refused (${refused.join(', ')})` : ''}`;
}

/**
 * Preview these lanes of the active song NOW — ONE request for all of them, whatever ran before is let go (a run under
 * way is cancelled: the worker is replaced). The lanes are marked auto: from now on they re-run by themselves after a
 * change (the scheduler). Resolves once the run is over, whatever its outcome — refusals and errors are in the lanes.
 */
export function previewLanes(trackIds: readonly string[]): Promise<void> {
  wire();
  const songId = E.songId;
  if (!songId) return Promise.resolve();
  const ids = [...new Set(trackIds)].filter((id) => E.kfTracks.some((t) => t.id === id));
  if (!ids.length) return Promise.resolve();
  if (current) {
    // an automatic run let go for this one: the scheduler looks at its lanes again once this one is over
    if (!current.byHand && sched) sched.again = true;
    letGo(current);
  }
  return run(songId, ids, true);
}

/** CANCEL: the run under way is let go (lightactPreview's worker terminated, the next run makes a new one); its lanes go back to idle, their last results kept. */
export function cancelPreview(): void {
  const r = current;
  if (r) letGo(r);
  cancelPreviewWorker();
  useKfPreviewProgress.setState({ run: null });
  if (r) log('info', 'keyframes', `PREVIEW EXPORT cancelled — ${r.ids.map(laneName).join(' · ')} kept what they had`);
}

// ---------- the scheduler ----------

/**
 * Timecode is chased NOW: an engine that chases (its FOLLOW chip, or Auto-play) has its input locked — the clock is
 * arriving (tcFollow runs the transport off it, or holds it after a pause by hand). tcChasing() is only the ARMED
 * state: a rig that keeps FOLLOW or Auto-play on with nothing arriving would hold the bakes for the whole session.
 * A lock that drops (the source stopped, the cable out) lets them go; the next snapshot calls resume().
 */
function tcLocked(): boolean {
  const { engines, native } = useTimecode.getState();
  for (let i = 0; i < 4; i++) if (engines[i] && native[i]?.inputLocked && followable(effectiveEngine(engines[i]))) return true;
  return false;
}

/** The automatic bakes wait while the song plays or timecode is actually chased — the STALE pass never waits. */
const bakesPaused = () => useTransport.getState().playing || tcLocked();

/** A change: the lanes are looked at once things have been still for AUTO_PREVIEW_DEBOUNCE_MS. */
function poke(): void {
  const s = sched;
  if (!s?.mounts) return;
  if (s.timer) clearTimeout(s.timer);
  s.timer = setTimeout(() => { s.timer = null; check(); }, AUTO_PREVIEW_DEBOUNCE_MS);
}

/** The transport stopped, or timecode is no longer chased: what waited runs now. */
function resume(): void {
  const s = sched;
  if (!s?.waiting || bakesPaused()) return;
  s.waiting = false;
  check();
}

/**
 * Look at every lane of the active song: a lane whose result no longer matches it gets STALE marks (and loses them when
 * it matches again — an undo); the lanes due — previewed by hand in this song this session, CHOICE-bound, or value-bound
 * at COST_NEAR or more — whose hash is not their result's and whose estimate is within AUTO_PREVIEW_MAX_NATIVE go out
 * in ONE request. The STALE pass runs whatever the transport does (the marks are dashed while the song plays); only
 * the bake waits while the song plays or timecode is chased (bakesPaused). While it waits only the lanes with a result
 * are looked at — nothing else has marks to dash, and the song is playing — and resume() makes the full look on the
 * stop. The whole look waits while a run is under way (it looks again when that one is over).
 */
function check(): void {
  const s = sched;
  if (!s?.mounts) return;
  const songId = E.songId;
  if (!songId) return;
  if (current) { s.again = true; return; }
  const hold = bakesPaused();
  const hand = handRun?.get(songId);
  const lanes = useKfPreview.getState().lanes;
  const key = contentKey(songId);
  const due: string[] = [];
  const hashes = new Map<string, string>();
  const marks = new Map<string, KfLaneMarks | null>();
  const flips: [string, boolean][] = [];
  for (const tr of E.kfTracks) {
    const st = lanes[tr.id];
    if (hold && !st?.result) continue;
    const facts = laneFacts(songId, tr.id, key);
    if (!facts) continue;
    const { info } = facts;
    const choice = info.bound && info.targets.some((t) => t.kind === 'choice');
    // (the estimate only where it decides something: a value-bound lane's weight, or a lane due to run)
    const costly = () => { const e = valueBound(info) ? laneEstimateNow(facts) : null; return e !== null && e >= COST_NEAR; };
    const wants = !!st?.auto || !!hand?.has(tr.id) || choice || costly();
    if (!st?.result && !wants) continue;
    const hash = laneHashNow(songId, tr.id, facts);
    if (hash === null) continue;
    const same = st?.result?.hash === hash;
    if (st?.result && same === st.stale) {
      // changed since its result: its marks dashed until it runs again — or back as they were (an undo)
      flips.push([tr.id, !same]);
      const f = fresh?.get(tr.id) ?? null;
      marks.set(tr.id, f && !same ? { ...f, state: 'stale' } : f);
    }
    if (wants && !same && failedAt?.get(tr.id) !== hash) {
      const estimate = laneEstimateNow(facts);
      if (estimate !== null && estimate <= AUTO_PREVIEW_MAX_NATIVE) { due.push(tr.id); hashes.set(tr.id, hash); }
    }
  }
  if (flips.length) patchLanes((l) => { const next = { ...l }; for (const [id, stale] of flips) if (next[id]) next[id] = { ...next[id], stale }; return next; });
  if (marks.size) setKfLaneMarksMany(marks);
  if (hold) { s.waiting = true; return; }                                                  // the bake waits for the stop; the marks above did not
  if (due.length) void run(songId, due, false, hashes);
}

function startScheduler(): () => void {
  wire();
  const s = (sched ??= { mounts: 0, unsub: [], timer: null, waiting: false, again: false });
  if (s.mounts++ === 0) {
    const onRev = (a: { rev: number }, b: { rev: number }) => { if (a.rev !== b.rev) poke(); };
    s.unsub = [
      useKeyframes.subscribe(onRev), useMoods.subscribe(onRev), useLightAct.subscribe(onRev), useRouting.subscribe(onRev), useSections.subscribe(onRev), useTempo.subscribe(onRev),
      useTransport.subscribe((a, b) => { if (a.playing !== b.playing) resume(); }),
      useTimecode.subscribe(() => resume()),
    ];
    poke();                                                                               // the lanes as the panel opens on them
  }
  return () => {
    if (--s.mounts > 0) return;
    for (const u of s.unsub) u();
    s.unsub = [];
    if (s.timer) clearTimeout(s.timer);
    s.timer = null; s.waiting = false; s.again = false;
  };
}

/** The scheduler, as a hook: the KEYFRAMES panel mounts it, and while it is mounted the lanes due re-run by themselves. */
export function useKfPreviewScheduler(): void {
  useEffect(() => startScheduler(), []);
}

// ---------- what a lane costs ----------

/**
 * What laneCost reads — the keys, the moods, the bindings, the tempo map, the sections (inputsKey) — changed less than
 * COST_DEBOUNCE_MS ago. wire() times each change the moment it happens; a change it did not see (before the first use)
 * is timed when it is first noticed here.
 */
function changedLately(): boolean {
  const key = inputsKey();
  const seen = (inputsSeen ??= { key, at: -Infinity });
  if (seen.key !== key) { seen.key = key; seen.at = Date.now(); }
  return Date.now() - seen.at < COST_DEBOUNCE_MS;
}

/** Ask the chips to count again once what they read is still (they re-render on the preview's rev). */
function recountSoon(): void {
  if (costTimer) return;
  const wait = Math.max(0, (inputsSeen?.at ?? 0) + COST_DEBOUNCE_MS - Date.now());
  costTimer = setTimeout(() => { costTimer = null; useKfPreview.setState((s) => ({ rev: s.rev + 1 })); }, wait + 1);
}

/** `controls` beside a count, only when the bake it is of goes out to more than one control. */
const withControls = (c: LaneCost, controls: number | undefined): LaneCost => ((controls ?? 1) > 1 ? { ...c, controls } : c);

function computeCost(songId: string, trackId: string, key: string): LaneCost | null {
  const facts = laneFacts(songId, trackId, key);
  if (!facts?.info.bound) return null;
  const { info } = facts;
  const values = info.targets.some((t) => t.kind === 'value');
  const res = useKfPreview.getState().lanes[trackId]?.result;
  if (res && res.hash === laneHashNow(songId, trackId, facts)) {
    // exact only when it is the batch's own bake (the project read): a baked ESTIMATE target — the song's length for
    // the layer's — is still a guess, outlined and marked ≈ like the estimate from the keys
    const exact = !res.estimate;
    let best: { native: number; controls?: number } | null = null;
    for (const { target, outcome } of res.targets) if (outcome.ok && outcome.kind === 'value' && (!best || outcome.summary.nativeKeyCount > best.native)) best = { native: outcome.summary.nativeKeyCount, controls: target.controls };
    if (best) return withControls({ native: best.native, exact, level: costLevel(best.native), bound: true }, best.controls);
    if (!values) {
      let most: { switches: number; native: number; exact: boolean } | null = null;
      for (const { outcome } of res.targets) if (outcome.ok && outcome.kind === 'choice' && (!most || outcome.switches.length > most.switches)) most = { switches: outcome.switches.length, native: outcome.nativeKeys, exact: outcome.nativeExact && exact };
      if (most) return { native: most.native, exact: most.exact, level: 'ok', bound: true, choiceSwitches: most.switches };
    }
  }
  // no result for the lane as it is: the estimate — only a value control has one (a CHOICE-only lane, or one whose every row is refused, shows nothing yet)
  const estimate = values ? laneEstimateNow(facts) : null;
  if (estimate === null) return { native: 0, exact: false, level: 'ok', bound: true };
  // (the estimate is each control's, on every layer: the most controls one layer's bake goes out to)
  const controls = Math.max(...info.targets.map((t) => (t.kind === 'value' ? t.controls ?? 1 : 1)));
  return withControls({ native: estimate, exact: false, level: costLevel(estimate), bound: true }, controls);
}

/**
 * What a lane costs LightAct, for its chip. Null for a lane no row binds (and while no song is open). Otherwise the
 * EXACT native keys of its densest value target when a preview result of the batch's own targets exists for the lane
 * as it is now (its hash) — a previewed ESTIMATE target stays an estimate; else the estimate (kfGen/cost, with that
 * target's error target). With `controls` when that count goes out to more than one control of a layer. A CHOICE-only
 * lane with a result gives its switches — how many times the object is set, the first included (the export audit's
 * count). Memoised per lane on the revs it reads; while any of them moves — a key drag, a MOODS fader (MIDI sends
 * many messages a second), a binding, a tempo or a section edit — it keeps its last answer until they have all been
 * still for COST_DEBOUNCE_MS, then the chips are asked to count again. A preview result landing is counted at once.
 */
export function laneCost(trackId: string): LaneCost | null {
  wire();
  const songId = E.songId;
  if (!songId) return null;
  const key = contentKey(songId);
  const rev = useKfPreview.getState().rev;
  const memo = (costMemo ??= new Map());
  const hit = memo.get(trackId);
  if (hit && hit.songId === songId) {
    if (hit.key === key && hit.rev === rev) return hit.value;
    if (hit.key !== key && changedLately()) { recountSoon(); return hit.value; }
  }
  const value = computeCost(songId, trackId, key);
  memo.set(trackId, { songId, key, rev, value });
  return value;
}

/**
 * The native keys a song's bound value controls are estimated at, all of them (kfGen/cost, each with its target's
 * error target, once per control the target is written to) — PREVIEW EXPORT's 'this song ≈ n'. 0 while the song's
 * timing is unknown.
 */
export function songNativeEstimate(songId: string): number {
  const c = songContext(songId);
  if (!c?.timing) return 0;
  const moods = useMoods.getState().moods;
  let total = 0;
  for (const [trackId, targets] of songTargets(songId).byLane) {
    const tr = c.tracks.find((x) => x.id === trackId);
    if (!tr) continue;
    for (const t of targets) if (t.kind === 'value' && t.options) total += estimateNativeKeys(evalTrack(tr), c.timing, moods, { errorTarget: t.options.errorTarget, constant: constantOf(c.groups, tr.id) }) * (t.controls ?? 1);
  }
  return total;
}
