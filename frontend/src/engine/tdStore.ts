/**
 * TOUCHDESIGNER BRIDGE — the panel's state and the actions behind its buttons; the rules are in tdBridge.ts, the keys in
 * tdBake.ts, TouchDesigner's curves in tdEval.ts, the HTTP in tdApi.ts.
 *
 *   CONNECT     the Strukture Timeline component's link server (127.0.0.1:47940 by default; the PIN when it listens on
 *               all adapters — sent to this computer's TouchDesigner too); then its status twice a second, and the
 *               operators the songs reach on every (re)connect and after the set list changes
 *   SCENE       the song's scene COMP (its look) and the TARGET COMP bare operator names are under; ADD SCENES FOR ALL
 *               SONGS has TouchDesigner make one for every song without one
 *   SET LIST    the set list goes to the component on every connect and whenever it changes; a scene COMP someone gives
 *               a song in TouchDesigner comes back with its status and is taken when it is newer than StruKture's own
 *   START TC    the song's set-list TC offset: where its scene starts on show timecode
 *   LINK        a lane → operator › parameter, a value on lo…hi, or a toggle / integer / menu step by step
 *   BAKE        the bound lanes as TouchDesigner's own keys (as the song keeps them: MOODS are a live layer, never
 *               baked), audited at every frame of TouchDesigner's rate before anything is sent, read back through
 *               TouchDesigner after; BAKE ALL does every set-list song in order. A lane TouchDesigner cannot take is
 *               left out and the scene is INCOMPLETE; while TouchDesigner plays the show a bake waits for confirmLive
 *   TIMES       set-list order, Start TCs and lengths (to the next song's Start TC) only, without new keys
 *   THUMBNAIL   a frame of the scene, grabbed by TouchDesigner while show timecode is stopped
 *   OPEN        TouchDesigner started on this computer with the project's .toe (TOUCHDESIGNER PROJECT), then AUTO CONNECT
 *
 * With BACKUP on only the LIVE computer writes to TouchDesigner (a STANDBY computer reads). Everything the panel and
 * the MCP do goes through these functions and writes a LOG line.
 */
import { create } from 'zustand';
import { hasNativeFunction, invoke, isNative } from '@/bridge/juce';
import { log, logRepeat } from '@/log/log';
import { LS, readJSON, writeJSON } from '@/persist/local';
import { basename, dirname, isAbsolutePath, join } from '@/persist/paths';
import { useApp, type Song } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { tcFps } from '@/time/smpte';
import { E, songDataFor, trackLabel, type KfGroup, type KfTrack } from './state';
import { SECCOLORS } from './analysis';
import { bumpKeyframes } from './keyframes';
import { pushUndo, runUndoTransaction } from './notes';
import { markProjectDirty, useProject } from './projectStore';
import { isStandbyNow } from './backupGate';
import { useMcp } from './mcpStore';
import { captureSnapshot } from './lightactExport';
import { BakeError } from './lightactBake';
import { evaluateScalarSorted, MIN_SEGMENT_BEATS, segmentMode, snapshotConstant, type EvalSnapshot, type EvalTiming, type EvalTrack } from './parameterEvaluation';
import { beatToSeconds } from './tempoMap';
import { disguiseBand } from './disguiseBake';
import { songContextFor, type SongContext } from './songContext';
import { toTuples, type TdKey } from './tdEval';
import { transportReading, type TransportReading } from './transportReading';
import { rateIsUnity } from './clock';
import { TD_BAKER_VERSION, TD_REFERENCE_MAX_B64, TD_TARGET, bakeTdChoice, bakeTdValue, tdChoiceValues, tdSceneReference } from './tdBake';
import {
  TdApiError, tdDeleteScene, tdGrabThumb, tdInspect, tdMakeSceneComp, tdPostScene, tdPreview, tdSendSetlist, tdSendTimes, tdSetLatency, tdStatus, tdThumb, tdVerify, type TdEndpoint, type TdMadeSceneComp,
} from './tdApi';
import {
  parseTdLaneName, resolveOpPath, resolveTdBindings, resolveTdLaneName, tdBakeVersion, tdInsideComp, tdLaneLabel, tdLaneNameHead, tdLatencySampleMs, tdOpName, tdParLabel, tdRepointPlan, tdShortLaneName, tdLatencySummary, tdPreviewOf, tdReadsThroughClock, tdGpuSceneOf, tdMergeSceneOverlaps, tdSceneLayout, tdSceneLengths,
  tdSceneOverlaps, tdSceneState, tdShowRunning, tdSourceLabel, tdStartSec,
  type TdBinding, type TdRepointPlan, type TdResolvedBinding, type TdSceneState, type TdSongRecord,
} from './tdBridge';
import { fnv1a } from './disguiseBridge';
import { newTdClockMemory, noteTdClock, tdTcSent, type TdClockElsewhere } from './showChecks/tdTimecodeGap';
import { TD_DEFAULT_PORT, TD_PROTOCOL, type TdChannelPayload, type TdInspect, type TdPar, type TdScenePayload, type TdSceneTemplate, type TdSetlistSong, type TdStatus } from './tdProtocol';

// ---------- settings (this computer) ----------

/**
 * Kept per computer, like DISGUISE BRIDGE's: a project moves between the MAIN and BACKUP computers and travels in
 * packages, a PIN should not. The scene settings of each song are in the project (tdBridge.ts).
 */
export interface TdSettings { host: string; port: number; pin: string; autoConnect: boolean }
const DEFAULTS: TdSettings = { host: '127.0.0.1', port: TD_DEFAULT_PORT, pin: '', autoConnect: false };

function readSettings(): TdSettings {
  const s = readJSON<Partial<TdSettings>>(LS.touchdesigner, {});
  return {
    host: typeof s.host === 'string' && s.host.trim() ? s.host.trim() : DEFAULTS.host,
    port: typeof s.port === 'number' && Number.isInteger(s.port) && s.port > 0 && s.port < 65536 ? s.port : DEFAULTS.port,
    pin: typeof s.pin === 'string' ? s.pin.trim() : '', autoConnect: s.autoConnect === true,
  };
}

// ---------- state ----------

export interface TdBakeReport {
  songId: string;
  ok: boolean;
  channels: number;
  keys: number;
  /** worst audited difference at a frame, as a share of a binding's range */
  worstError: number;
  /** frames within 2 ms of a lane's jump that the audit counted */
  timed: number;
  /** TouchDesigner's own values read back: how many times, the worst difference as a share of a binding's range */
  verified: { samples: number; maxDifference: number } | null;
  /** bound lanes left out of the scene and why: the rest is sent, the scene is INCOMPLETE and `ok` false (a lane whose
   *  keys cannot be made refuses the whole bake: nothing is sent) */
  refused: { lane: string; reason: string }[];
  error?: string;
  /** the scene plays, but its backup file beside the project could not be written: why */
  sidecar?: string;
  /** what TouchDesigner noticed about the scene it took (it plays all the same), in its words; each is in the LOG */
  warnings?: string[];
  /** StruKture's own notes on the song's lanes (each in the LOG): lanes driving operators outside its scene COMP, a
   *  name that reads two ways, lanes named for another scene COMP that bind to nothing */
  notes?: string[];
}

/** What giving a song another scene COMP did to its lanes: moved to the same path under the new one (checked by
 *  TouchDesigner, or not: it did not answer), left on the old one and why, renamed (StruKture's own names) */
export interface TdRepointReport {
  songId: string;
  from: string;
  to: string;
  moved: { lane: string; from: string; to: string; par: string; checked: boolean }[];
  left: { lane: string; op: string; par: string; reason: string }[];
  renamed: { from: string; to: string }[];
  /** the TARGET, when it was the old scene COMP or inside it: moved along (checked, or not), or kept (`reason`) */
  target?: { from: string; to: string; checked: boolean; reason?: string };
}
/** `stopReason`: why it stopped at `stoppedAt` when TouchDesigner did answer (the show started); `timesError`: the songs
 *  baked, but the set list's order, Start TCs and lengths did not go over (SEND TIMES) */
export interface TdBakeAllReport { reports: TdBakeReport[]; removed: string[]; skipped: { songId: string; reason: string }[]; stoppedAt?: string; stopReason?: string; timesError?: string }

export type TdBusy = null | 'connect' | 'bake' | 'bakeAll' | 'times' | 'thumb' | 'scenecomp' | 'scenes' | 'preview' | 'remove' | 'measure' | 'latency';

/** ADD SCENES FOR ALL SONGS: the scene COMPs TouchDesigner made, the songs that had one, the songs it refused (in its
 *  words); `stoppedAt`: the song TouchDesigner stopped answering at (nothing after it was tried) */
export interface TdAddScenesReport {
  /** `template`: what TouchDesigner says it made it from; `warnings`: what it noticed (each in the LOG) */
  made: { songId: string; name: string; path: string; template?: TdSceneTemplate; warnings?: string[] }[];
  skipped: { songId: string; name: string; reason: string }[];
  failed: { songId: string; name: string; error: string }[];
  stoppedAt?: string;
}

/** MEASURE LATENCY's result: how much later TouchDesigner's show time is than the sound StruKture plays, and SET's value. */
export interface TdLatencyResult {
  /** when it was measured (ISO) */
  at: string;
  /** the readings taken, and their median and spread (the middle 80 %), ms */
  samples: number;
  medianMs: number;
  spreadMs: number;
  /** TouchDesigner's Latency (ms) while it measured */
  currentMs: number;
  /** what SET makes it: currentMs + the median rounded to the ms, held to 0…500 */
  proposedMs: number;
  /** the proposed Latency was held to 0…500 (TouchDesigner leads the sound, or trails it by more than 500 ms) */
  clamped: boolean;
  /** the clock source and the song it measured on */
  source: string;
  songId: string | null;
}
export interface TdState extends TdSettings {
  connected: boolean;
  status: TdStatus | null;
  /** the connection's trouble: CONNECT failed, TouchDesigner stopped answering ('' while it answers) */
  error: string;
  /** the last action TouchDesigner (or the bridge) refused or that failed — its result, shown in the panel and the LOG,
   *  never the connection's state */
  actionError: { action: string; text: string } | null;
  busy: TdBusy;
  progress: { pct: number; text: string } | null;
  /** the set-list song the panel shows */
  selected: string | null;
  /** operators as TouchDesigner listed them, by path */
  inspects: Record<string, TdInspect>;
  thumbs: Record<string, { at: number; dataUrl: string }>;
  lastBake: TdBakeReport | null;
  lastBakeAll: TdBakeAllReport | null;
  /** the .toe OPEN IN TOUCHDESIGNER started, until the component answers (then null) */
  opening: string | null;
  /** the last MEASURE LATENCY, until SET, a new measure or DISCONNECT */
  latency: TdLatencyResult | null;
  /** the component answered NOT_FOUND to the set list: too old for it (asked again on the next connect) */
  setlistTooOld: boolean;
  /** when TouchDesigner last took the set list (ISO), null before */
  setlistSentAt: string | null;
  lastAddScenes: TdAddScenesReport | null;
  /** the last scene COMP NEW SCENE COMP (or ADD SCENES) made: the song, its path, the template TouchDesigner says it
   *  used and what it noticed */
  lastNewScene: ({ songId: string } & TdMadeSceneComp) | null;
  /** the last scene COMP change that moved lanes (setSceneComp, an assignment from TouchDesigner, NEW SCENE COMP) */
  lastRepoint: TdRepointReport | null;
  /** [0.63.1] the kinds of timecode another device was seen feeding the component this session (LOCKED while StruKture
   *  sent none of it): then a stopped show clock is not StruKture's to send, and the panel and SHOW CHECK say nothing */
  clockElsewhere: TdClockElsewhere;
  rev: number;
}

export const useTouchDesigner = create<TdState>()(() => ({
  ...readSettings(), connected: false, status: null, error: '', actionError: null, busy: null, progress: null, selected: null, inspects: {}, thumbs: {}, lastBake: null, lastBakeAll: null, opening: null, latency: null,
  setlistTooOld: false, setlistSentAt: null, lastAddScenes: null, lastNewScene: null, lastRepoint: null, clockElsewhere: {}, rev: 0,
}));
const set = (patch: Partial<TdState>) => useTouchDesigner.setState((s) => ({ ...patch, rev: s.rev + 1 }));

// [0.63.1] every status reading, with what Settings › TIMECODE sends then (a Generator taken as running: the engines are
// not read here, so a reading only ever counts as someone else's when StruKture's own switch was off)
let clockMemory = newTdClockMemory();
/** another TouchDesigner (DISCONNECT, another host or port): what fed the last one says nothing of it */
function forgetClockElsewhere(): void {
  clockMemory = newTdClockMemory();
  if (Object.keys(useTouchDesigner.getState().clockElsewhere).length) useTouchDesigner.setState({ clockElsewhere: {} });
}
useTouchDesigner.subscribe((s, prev) => {
  if (s.status === prev.status || !s.status) return;
  if (noteTdClock(clockMemory, s.status.clock, tdTcSent(useSettings.getState().set, true), Date.now())) {
    useTouchDesigner.setState({ clockElsewhere: { ...clockMemory.elsewhere } });
    for (const k of ['artnet', 'timecode'] as const) if (clockMemory.elsewhere[k] && !prev.clockElsewhere[k]) log('info', 'touchdesigner', `the component locks to ${k === 'artnet' ? 'Art-Net' : 'LTC / MTC'} timecode StruKture does not send — another device is the show's clock`);
  }
});

/** [0.64.0] which connection an answer belongs to: counted up by DISCONNECT and another host or port. An answer, or a
 *  failure, asked for under an older one says nothing about this one and is dropped. */
let link = 0;
/** A CONNECT that DISCONNECT, or another HOST or PORT, ended while it waited: nothing of it stays. */
class TdCalledOffError extends Error {
  constructor() { super('CONNECT was called off — DISCONNECT was pressed, or the HOST or PORT changed, while it waited'); this.name = 'TdCalledOffError'; }
}

/** `192.0.2.5:47940` typed as the HOST: the host and its port (an IPv6 address has more than one colon) */
function splitHostPort(host: string): { host: string; port?: number } {
  const m = /^([^:[\]]+):(\d{1,5})$/.exec(host.trim());
  const port = m ? Number(m[2]) : NaN;
  return m && port > 0 && port < 65536 ? { host: m[1], port } : { host: host.trim() };
}

export function setTdSettings(patch: Partial<TdSettings>): void {
  const s = useTouchDesigner.getState();
  const typed = patch.host !== undefined ? splitHostPort(patch.host) : { host: s.host };
  const next: TdSettings = {
    host: typed.host || DEFAULTS.host, port: typed.port ?? patch.port ?? s.port, pin: (patch.pin ?? s.pin).trim(), autoConnect: patch.autoConnect ?? s.autoConnect,
  };
  if (next.host !== s.host || next.port !== s.port) {
    link++;
    forgetClockElsewhere();
    set({ connected: false, status: null, inspects: {} });
    if (pollTimer) { stopPoll(); startPoll(); }
  }
  set(next);
  writeJSON(LS.touchdesigner, next);
}

const ep = (): TdEndpoint => { const s = useTouchDesigner.getState(); return { host: s.host, port: s.port, pin: s.pin }; };
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const codeOf = (e: unknown) => (e instanceof TdApiError ? e.code : null);
const STANDBY = 'this computer is STANDBY — BAKE from the LIVE computer';
const STANDBY_WRITE = 'this computer is STANDBY — only the LIVE computer writes to TouchDesigner';

function claim(kind: Exclude<TdBusy, null>): void {
  const b = useTouchDesigner.getState().busy;
  if (b) throw new Error(`the TOUCHDESIGNER BRIDGE is busy (${b.toUpperCase()})`);
  set({ busy: kind, actionError: null });
}
/** An action TouchDesigner refused or that failed: its result in the panel and a LOG line — not the connection's error. */
function failed(action: string, e: unknown): void {
  set({ actionError: { action, text: errText(e) } });
  log('warn', 'touchdesigner', `${action} — ${errText(e)}`);
}

/** Thrown when TouchDesigner plays the show and the call did not say confirmLive: a bake would hold its main thread. */
export class TdLiveError extends Error {
  readonly code = 'LIVE';
  constructor(message: string) { super(message); this.name = 'TdLiveError'; }
}

const BAKE_HOLDS = "a bake holds TouchDesigner's main thread while it takes the scene";
/** what ADD SCENES FOR ALL SONGS does to a running show (tdLiveReason's `doing`) */
export const TD_ADD_SCENES_HOLDS = "making scene COMPs holds TouchDesigner's main thread while it copies the Scene Template";
/** what NEW SCENE COMP does to a running show */
export const TD_NEW_SCENE_HOLDS = "making a scene COMP holds TouchDesigner's main thread while it copies the template (a 3D one loads its camera too)";

/**
 * Why a bake (or `doing`) waits, or null: TouchDesigner plays the show (tdShowRunning). Taking a scene holds its main
 * thread for the upload and the build, which can drop frames on the show output.
 */
export function tdLiveReason(st: TdStatus | null | undefined = useTouchDesigner.getState().status, doing = BAKE_HOLDS): string | null {
  if (!st || !tdShowRunning(st)) return null;
  const c = st.clock;
  const what = String(c.source) === 'internal' ? 'its internal show clock is playing' : `show timecode runs (${c.state}${c.tc ? ` at ${c.tc}` : ''})`;
  return `TouchDesigner is playing the show — ${what}: ${doing}, which can drop frames on the show output`;
}
function liveGuard(st: TdStatus, confirmLive: boolean | undefined, action: string, o: { doing?: string; confirm?: string } = {}): void {
  const why = confirmLive ? null : tdLiveReason(st, o.doing);
  if (!why) return;
  failed(action, `${why} — ${o.confirm ?? 'confirm to bake now'}`);
  throw new TdLiveError(why);
}
function release(kind: Exclude<TdBusy, null>): void {
  if (useTouchDesigner.getState().busy === kind) set({ busy: null, progress: null });
}

// ---------- songs and their records ----------

const songOf = (id: string): Song | undefined => useApp.getState().songs.find((s) => s.id === id);
const songName = (id: string) => songOf(id)?.name ?? id;

export function selectTdSong(id: string | null): void { set({ selected: id }); }
export function tdRecord(songId: string): TdSongRecord | undefined { return songDataFor(songId).touchdesigner; }

function editRecord(songId: string, fn: (r: TdSongRecord) => void): TdSongRecord {
  if (!songOf(songId)) throw new Error(`no song ${songId} in the set list`);
  const d = songDataFor(songId);
  const r: TdSongRecord = d.touchdesigner ?? { bindings: [] };
  fn(r);
  d.touchdesigner = r;
  markProjectDirty('song');
  set({});
  return r;
}

/** the song's lanes: the engine's while it is the song in view, else its own data */
const lanesOf = (songId: string): KfTrack[] => songContextFor(songId)?.tracks ?? songDataFor(songId).kfTracks;

/** a TouchDesigner operator path from the root ('' clears) */
function absolutePath(what: string, path: string): string {
  const p = path.trim();
  if (p && !p.startsWith('/')) throw new Error(`${what} is a full TouchDesigner path from the root, such as /project1/scenes/night_signal — not ${p}`);
  return p;
}

const copyRecord = (r: TdSongRecord | undefined): TdSongRecord | undefined => (r ? JSON.parse(JSON.stringify(r)) as TdSongRecord : undefined);
/** what a scene COMP change changes in the record — and an undo gives back: the rest (a bake stamp, TARGET, `tdSeen`)
 *  stays as it is by then */
type SceneFields = Pick<TdSongRecord, 'sceneComp' | 'sceneAssignedAt' | 'sceneAssignedBy' | 'bindings' | 'target'>;
/** (`withTarget`: the change moves the TARGET too) */
const sceneFields = (r: TdSongRecord | undefined, withTarget = false): SceneFields => JSON.parse(JSON.stringify({
  sceneComp: r?.sceneComp, sceneAssignedAt: r?.sceneAssignedAt, sceneAssignedBy: r?.sceneAssignedBy, bindings: r?.bindings ?? [], ...(withTarget ? { target: r?.target ?? null } : {}),
})) as SceneFields;
/** the names of these lanes of the song, by lane id */
const laneNames = (songId: string, only: ReadonlySet<string>): Record<string, string> => Object.fromEntries(lanesOf(songId).filter((t) => only.has(t.id)).map((t) => [t.id, t.name]));
function renameLanes(songId: string, names: Record<string, string>): void {
  let changed = false;
  for (const t of lanesOf(songId)) if (names[t.id] !== undefined && t.name !== names[t.id]) { t.name = names[t.id]; changed = true; }
  if (changed) bumpKeyframes();
}
function writeRecord(songId: string, r: TdSongRecord | undefined): void {
  const d = songDataFor(songId);
  if (r) d.touchdesigner = r; else delete d.touchdesigner;
  markProjectDirty('song');
  set({});
  setlistSoon();
}

/** a re-point's bindings into the record: a moved lane's binding at its new operator, a lane left bound by name stored */
function applyRepoint(r: TdSongRecord, plan: TdRepointPlan): void {
  for (const x of [...plan.moves, ...plan.left]) {
    if (!x.bind) continue;
    // in its place (a lane bound by its name gets a new one)
    const at = r.bindings.findIndex((b) => b.laneId === x.laneId);
    if (at >= 0) r.bindings[at] = { id: r.bindings[at].id, ...x.bind };
    else r.bindings.push({ id: newBindingId(), ...x.bind });
  }
}

/**
 * A song's scene COMP changes (`change` edits a copy of its record) as one undo step, with its lanes: each one bound to
 * the old scene COMP or inside it moves to the same path under the new one (tdRepointPlan, from what TouchDesigner
 * listed and `missing`), StruKture's own lane names follow, a lane whose parameter TouchDesigner does not have there stays.
 * An undo keeps `tdSeen` (an assignment from TouchDesigner it gives back is not taken again).
 */
function changeScene(songId: string, label: string, to: string | null, change: (r: TdSongRecord) => void, missing: ReadonlySet<string>): { error?: string; plan: TdRepointPlan | null } {
  const before = tdRecord(songId);
  const from = before?.sceneComp ?? '';
  const plan = from && to ? tdRepointPlan(before, lanesOf(songId), from, to, inspectsMap(), missing) : null;
  const renames = Object.fromEntries([...(plan?.moves ?? []), ...(plan?.left ?? [])].filter((x) => x.rename).map((x) => [x.laneId, x.rename as string]));
  const renamed = new Set(Object.keys(renames));
  const withTarget = !!plan?.target && !plan.target.reason;
  const r = runUndoTransaction({
    label, songIds: [songId],
    capture: () => ({ fields: sceneFields(songDataFor(songId).touchdesigner, withTarget), names: laneNames(songId, renamed) }),
    signature: () => JSON.stringify([sceneFields(songDataFor(songId).touchdesigner, withTarget), laneNames(songId, renamed)]),
    restore: (s) => {
      const rec = copyRecord(songDataFor(songId).touchdesigner) ?? { bindings: [] };
      const f = JSON.parse(JSON.stringify(s.fields)) as SceneFields;
      for (const k of ['sceneComp', 'sceneAssignedAt', 'sceneAssignedBy'] as const) { if (f[k] === undefined) delete rec[k]; else (rec as unknown as Record<string, unknown>)[k] = f[k]; }
      if (withTarget) { if (f.target) rec.target = f.target; else delete rec.target; }
      rec.bindings = f.bindings;
      writeRecord(songId, rec);
      renameLanes(songId, s.names);
    },
    apply: () => {
      const next = copyRecord(songDataFor(songId).touchdesigner) ?? { bindings: [] };
      change(next);
      if (plan) applyRepoint(next, plan);
      if (withTarget && plan?.target) next.target = plan.target.to;
      writeRecord(songId, next);
      renameLanes(songId, renames);
    },
  });
  return { ...(r.error ? { error: r.error } : {}), plan: r.changed ? plan : null };
}

/** A re-point said: one LOG line for the lanes that moved, one for each left on the old scene COMP; the panel's result. */
function reportRepoint(songId: string, plan: TdRepointPlan | null): void {
  if (!plan || (!plan.moves.length && !plan.left.length && !plan.target)) return;
  const name = songName(songId);
  const unchecked = plan.moves.filter((m) => !m.checked).length;
  const n = plan.moves.length;
  const tg = plan.target && !plan.target.reason ? `TARGET now ${plan.target.to}${plan.target.checked ? '' : ' (unchecked)'}` : '';
  const lanes = n ? `${n} lane${n === 1 ? '' : 's'} now drive${n === 1 ? 's' : ''} ${plan.to}${unchecked ? ` (${unchecked} unchecked: TouchDesigner did not answer — BAKE reads them)` : ''}` : '';
  if (lanes || tg) log('info', 'touchdesigner', `SCENE — ${name}: ${[lanes, tg].filter(Boolean).join('; ')}`);
  if (plan.target?.reason) log('warn', 'touchdesigner', `SCENE — ${name}: TARGET stays ${plan.target.from} — ${plan.target.reason}`);
  for (const l of plan.left) log('warn', 'touchdesigner', `SCENE — ${name}: ${l.label} still drives ${l.op} › ${l.par} — ${l.reason}`);
  const all = [...plan.moves, ...plan.left];
  set({
    lastRepoint: {
      songId, from: plan.from, to: plan.to,
      moved: plan.moves.map((m) => ({ lane: m.rename ?? m.label, from: m.from, to: m.to, par: m.par, checked: m.checked })),
      left: plan.left.map((l) => ({ lane: l.rename ?? l.label, op: l.op, par: l.par, reason: l.reason })),
      renamed: all.filter((x) => x.rename).map((x) => ({ from: x.label, to: x.rename as string })),
      ...(plan.target ? { target: { ...plan.target } } : {}),
    },
  });
}

/**
 * SCENE COMP: StruKture gives the song its scene COMP (stamped). The lanes bound to the old scene COMP or inside it move
 * to the same paths under the new one, in the same undo step (changeScene): `missing` — paths TouchDesigner said it does
 * not have (assignSceneComp asks it first); a path it was not asked about moves unchecked. Returns the warnings when it
 * contains, or is inside, another song's scene COMP (taken all the same; also in the LOG).
 */
export function setSceneComp(songId: string, path: string, o: { missing?: ReadonlySet<string> } = {}): string[] {
  const p = absolutePath('SCENE COMP', path);
  const song = songOf(songId);
  if (!song) throw new Error(`no song ${songId} in the set list`);
  let plan: TdRepointPlan | null = null;
  if ((tdRecord(songId)?.sceneComp ?? '') !== p) {
    const r = changeScene(songId, `TOUCHDESIGNER BRIDGE › SCENE COMP · "${song.name}"`, p || null, (next) => {
      next.sceneAssignedAt = new Date().toISOString();
      delete next.sceneAssignedBy;
      if (p) next.sceneComp = p; else delete next.sceneComp;
    }, o.missing ?? new Set());
    if (r.error) throw new Error(r.error);
    plan = r.plan;
  }
  log('info', 'touchdesigner', p ? `SCENE — ${song.name} shows ${p}` : `SCENE — ${song.name} has no scene COMP`);
  reportRepoint(songId, plan);
  const warnings = tdSceneOverlapWarnings(songId);
  for (const w of warnings) log('warn', 'touchdesigner', `SCENE — ${w}`);
  return warnings;
}

/**
 * Before a song's scene COMP becomes `to`: TouchDesigner (when it answers) is asked for the operators its lanes would
 * move to, and those they drive now — what it lists is kept; returned, the paths it does not have. One it was not asked
 * about (it stopped answering) moves unchecked.
 */
async function readRepointTargets(songId: string, to: string): Promise<Set<string>> {
  const missing = new Set<string>();
  const record = tdRecord(songId);
  const from = record?.sceneComp?.trim().replace(/\/+$/, '');
  const dest = to.trim().replace(/\/+$/, '');
  if (!from || !dest.startsWith('/') || from === dest || !useTouchDesigner.getState().connected) return missing;
  const target = record?.target ?? null;
  const want = new Set<string>();
  // a TARGET in the old scene COMP: where it would move to
  const t0 = target?.trim().startsWith('/') ? target.trim().replace(/\/+$/, '') : null;
  if (t0 && tdInsideComp(t0, from)) { want.add(dest + t0.slice(from.length)); if (!useTouchDesigner.getState().inspects[t0]) want.add(t0); }
  for (const row of resolveTdBindings(record, lanesOf(songId), new Map()).rows) {
    const p = resolveOpPath(row.binding.op, target)?.replace(/\/+$/, '');
    if (!p || !tdInsideComp(p, from)) continue;
    want.add(dest + p.slice(from.length));
    if (!useTouchDesigner.getState().inspects[p]) want.add(p);
  }
  const got: Record<string, TdInspect> = {};
  for (const p of want) {
    try { const x = await tdInspect(ep(), p, true); got[x.path] = x; } catch (e) { if (codeOf(e) === 'NOT_FOUND') missing.add(p); else break; }
  }
  const inspects = { ...useTouchDesigner.getState().inspects, ...got };
  for (const p of missing) delete inspects[p];
  set({ inspects });
  return missing;
}

/** SCENE COMP from the panel and the MCP: asks TouchDesigner what the lanes would move to first (readRepointTargets), then setSceneComp. */
export async function assignSceneComp(songId: string, path: string): Promise<string[]> {
  const p = absolutePath('SCENE COMP', path);
  const missing = p ? await readRepointTargets(songId, p) : new Set<string>();
  return setSceneComp(songId, p, { missing });
}

/** The song's lanes bound to operators outside its scene COMP, by StruKture's own bindings: TouchDesigner cooks and shows
 *  the scene COMP, so what they drive may not cook or be on screen while the song plays. Nothing without a scene COMP. */
export function tdBindingsOutsideOf(songId: string): { lane: string; op: string }[] {
  const record = tdRecord(songId);
  const sc = record?.sceneComp?.trim();
  if (!sc?.startsWith('/')) return [];
  const target = record?.target ?? null;
  return tdBindings(songId).rows.flatMap((r) => {
    const op = resolveOpPath(r.binding.op, target);
    return op && op.startsWith('/') && !tdInsideComp(op, sc) ? [{ lane: r.label, op }] : [];
  });
}
/** How many of the song's scene's channels TouchDesigner says drive operators outside its scene COMP (status.scenes[]
 *  .bindingsOutside: a count or a list), while it answers; 0 from a component that does not say. */
export function tdBindingsOutsideInTd(songId: string): number {
  const s = useTouchDesigner.getState();
  const v = s.connected ? s.status?.scenes.find((x) => x.id === songId)?.bindingsOutside : undefined;
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : Array.isArray(v) ? v.length : 0;
}

/**
 * Lanes of the song that bind to nothing and are named for another scene COMP — another set-list song's, or one
 * TouchDesigner holds a scene in (`<its name> › …`): lanes copied from another song without their bindings. By display name.
 */
export function tdForeignLanes(songId: string): string[] {
  const names = new Set<string>();
  for (const s of useApp.getState().songs) { const c = tdRecord(s.id)?.sceneComp; if (s.id !== songId && c?.trim().startsWith('/')) names.add(tdOpName(c)); }
  for (const h of useTouchDesigner.getState().status?.scenes ?? []) if (h.id !== songId && h.sceneComp?.trim().startsWith('/')) names.add(tdOpName(h.sceneComp));
  const own = tdRecord(songId)?.sceneComp;
  if (own?.trim().startsWith('/')) names.delete(tdOpName(own));
  if (!names.size) return [];
  const bound = new Set(tdBindings(songId).rows.map((r) => r.lane.id));
  return lanesOf(songId).flatMap((t, i) => { const head = bound.has(t.id) ? null : tdLaneNameHead(t.name); return head && names.has(head) ? [trackLabel(t, i)] : []; });
}

const andList = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/**
 * Songs whose scene COMP holds other songs' scene COMPs, FILLER slots aside: by StruKture's own assignments
 * (tdSceneOverlaps) and, while connected, what TouchDesigner reports (status.sceneOverlaps), together. `withTd` false:
 * StruKture's own only (what an assignment just made does, before TouchDesigner hears of it).
 */
export function tdSceneOverlapsNow(withTd = true): { outer: string; inner: string[] }[] {
  const songs = useApp.getState().songs.filter((s) => !s.filler);
  const own = tdSceneOverlaps(songs.map((s) => ({ id: s.id, sceneComp: tdRecord(s.id)?.sceneComp ?? null })));
  const s = useTouchDesigner.getState();
  return withTd && s.connected ? tdMergeSceneOverlaps(own, s.status, new Set(songs.map((x) => x.id))) : own;
}

/** The song's scene COMP in TouchDesigner's GPU monitor (status.gpu.scenes) while connected: its state, memory and label. */
export function tdGpuSceneOfSong(songId: string): ReturnType<typeof tdGpuSceneOf> {
  const s = useTouchDesigner.getState();
  return s.connected ? tdGpuSceneOf(s.status, tdRecord(songId)?.sceneComp) : null;
}
/** The songs whose scene COMPs the song's own contains, and those whose scene COMP its own is inside (song ids). */
export function tdSceneOverlapOf(songId: string, withTd = true): { contains: string[]; inside: string[] } {
  const all = tdSceneOverlapsNow(withTd);
  return { contains: all.find((x) => x.outer === songId)?.inner ?? [], inside: all.filter((x) => x.inner.includes(songId)).map((x) => x.outer) };
}

/** The song's scene COMP overlaps, each said as a sentence (the LOG, the MCP's warnings). */
export function tdSceneOverlapWarnings(songId: string): string[] {
  const o = tdSceneOverlapOf(songId, false);
  const comp = (id: string) => tdRecord(id)?.sceneComp ?? '';
  const mine = `the scene COMP of ${songName(songId)}, ${comp(songId)},`;
  const fix = 'give each song a COMP of its own, side by side';
  const out: string[] = [];
  if (o.contains.length) {
    out.push(`${mine} contains the scene of ${andList(o.contains.map((id) => `${songName(id)} (${comp(id)})`))} — TouchDesigner switches a scene COMP off while its song does not play, which can black out the scene inside it: ${fix}`);
  }
  for (const id of o.inside) out.push(`${mine} is inside the scene of ${songName(id)} (${comp(id)}) — while ${songName(id)} does not play TouchDesigner can switch that COMP off, and this scene with it: ${fix}`);
  return out;
}

/** TARGET: the COMP bare names in lane names are under; read from TouchDesigner when connected. */
export async function setTarget(songId: string, path: string): Promise<void> {
  const p = absolutePath('TARGET', path);
  editRecord(songId, (r) => { if (p) r.target = p; else delete r.target; });
  log('info', 'touchdesigner', p ? `TARGET — ${songName(songId)}: bare names are under ${p}` : `TARGET — ${songName(songId)} has no target`);
  if (p && useTouchDesigner.getState().connected) await inspectTdOp(p).catch((e) => failed('TARGET', e));
}

/** Read an operator's parameters (every numeric, toggle and menu one) and children from TouchDesigner, and keep them. */
export async function inspectTdOp(path: string): Promise<TdInspect> {
  const got = await tdInspect(ep(), path, true);
  set({ inspects: { ...useTouchDesigner.getState().inspects, [got.path]: got } });
  return got;
}

/**
 * NEW SCENE: TouchDesigner makes a scene COMP named after the song (`/project1/scenes/<name>`); it becomes the song's.
 * `template`: what it is made from (TdSceneTemplate: '2d', '3d', 'custom', true — the Default Template —, false — empty);
 * not given, the component's default. Returns its path, the template TouchDesigner says it used and what it noticed
 * (each warning is in the LOG).
 */
export async function newSceneComp(songId: string, template?: TdSceneTemplate, o: { confirmLive?: boolean } = {}): Promise<TdMadeSceneComp> {
  if (isStandbyNow()) throw new Error(STANDBY_WRITE);
  const song = songOf(songId);
  if (!song) throw new Error(`no song ${songId} in the set list`);
  claim('scenecomp');
  try {
    // while TouchDesigner plays the show it waits for confirmLive, as ADD SCENES does
    const st = await tdStatus(ep(), 2500);
    set({ status: st, connected: true });
    liveGuard(st, o.confirmLive, 'NEW SCENE', { doing: TD_NEW_SCENE_HOLDS, confirm: 'confirm to make it now' });
    return await makeSceneComp(song, template);
  } catch (e) {
    if (!(e instanceof TdLiveError)) failed('NEW SCENE', e);
    throw e;
  } finally { release('scenecomp'); }
}

async function makeSceneComp(song: Song, template?: TdSceneTemplate): Promise<TdMadeSceneComp> {
  const made = await tdMakeSceneComp(ep(), song.name, { template });
  if (made.note) log('warn', 'touchdesigner', `NEW SCENE ${song.name} — ${made.note}`);
  for (const w of made.warnings ?? []) log('warn', 'touchdesigner', `NEW SCENE ${song.name} — TouchDesigner: ${w}`);
  // the lanes bound under its old scene COMP move with it, where the new COMP has their parameters
  const missing = await readRepointTargets(song.id, made.path);
  setSceneComp(song.id, made.path, { missing });
  set({ lastNewScene: { songId: song.id, ...made } });
  return made;
}

/**
 * ADD SCENES FOR ALL SONGS: every set-list song without a scene COMP (FILLER slots aside) gets a new one TouchDesigner
 * makes, named after the song — from `template` when given (TdSceneTemplate: the 2D or 3D template, the user's own, the
 * Default Template, or empty), else the component's default — one song at a time. A song with a scene COMP is skipped; a refusal is that song's and
 * the rest go on; TouchDesigner gone stops it. While TouchDesigner plays the show it waits for confirmLive (TdLiveError).
 */
export async function addTdScenesForAll(o: { confirmLive?: boolean; template?: TdSceneTemplate } = {}): Promise<TdAddScenesReport> {
  if (isStandbyNow()) throw new Error(STANDBY_WRITE);
  claim('scenes');
  const out: TdAddScenesReport = { made: [], skipped: [], failed: [] };
  try {
    let st: TdStatus;
    try { st = await tdStatus(ep(), 2500); } catch (e) { failed('ADD SCENES', e); throw e; }
    set({ status: st, connected: true });
    liveGuard(st, o.confirmLive, 'ADD SCENES', { doing: TD_ADD_SCENES_HOLDS, confirm: 'confirm to make them now' });
    const songs = useApp.getState().songs.filter((s) => !isFiller(s));
    for (const [i, song] of songs.entries()) {
      const has = tdRecord(song.id)?.sceneComp;
      if (has) { out.skipped.push({ songId: song.id, name: song.name, reason: `it has a scene COMP: ${has}` }); continue; }
      set({ progress: { pct: Math.round((i / songs.length) * 100), text: `${song.name} — a scene COMP` } });
      try {
        out.made.push({ songId: song.id, name: song.name, ...(await makeSceneComp(song, o.template)) });
      } catch (e) {
        out.failed.push({ songId: song.id, name: song.name, error: errText(e) });
        log('warn', 'touchdesigner', `ADD SCENES — ${song.name}: ${errText(e)}`);
        if (codeOf(e) === 'UNREACHABLE') { out.stoppedAt = song.id; break; }
      }
    }
    log(out.failed.length ? 'warn' : 'info', 'touchdesigner', `ADD SCENES — ${out.made.length} made · ${out.skipped.length} skipped · ${out.failed.length} failed${out.stoppedAt ? ` · TouchDesigner stopped answering at ${songName(out.stoppedAt)}` : ''}`);
    if (out.made.length) inspectSoon();
    set({ lastAddScenes: out });
    return out;
  } finally { release('scenes'); }
}

const p2 = (n: number) => String(n).padStart(2, '0');

/** START TC: the song's set-list TC offset (`HH:MM:SS:FF`, `;` allowed, frames within the project's rate). */
export function setStartTc(songId: string, tc: string): void {
  const { sel, df, fps } = tcFps(useSettings.getState().set.fps);
  const nom = Math.round(fps);
  const m = String(tc ?? '').trim().match(/^(\d{2})[:;](\d{2})[:;](\d{2})[:;](\d{2})$/);
  const bad = () => new Error(`START TC must be HH:MM:SS:FF at ${sel}`);
  if (!m) throw bad();
  const [h, mm, ss, ff] = [+m[1], +m[2], +m[3], +m[4]];
  if (h >= 24 || mm >= 60 || ss >= 60 || ff >= nom || (df && ff < 2 && ss === 0 && mm % 10 !== 0)) throw bad();
  const i = useApp.getState().songs.findIndex((s) => s.id === songId);
  if (i < 0) throw new Error(`no song ${songId} in the set list`);
  const text = `${p2(h)}:${p2(mm)}:${p2(ss)}${df ? ';' : ':'}${p2(ff)}`;
  useApp.getState().setSongTcOffset(i, text);
  set({});
  log('info', 'touchdesigner', `START TC — ${useApp.getState().songs[i].name} at ${text}`);
}

/** The moment (song seconds) the song's thumbnail is taken at, without grabbing one (THUMBNAIL grabs); null forgets it. */
export function setTdThumbAt(songId: string, at: number | null): void {
  if (at !== null && !(Number.isFinite(at) && at >= 0)) throw new Error('a thumbnail moment is 0 seconds or more into the song');
  editRecord(songId, (r) => { if (at === null) delete r.thumbAt; else r.thumbAt = at; });
  log('info', 'touchdesigner', at === null ? `THUMBNAIL — ${songName(songId)}: no moment set (5 s in)` : `THUMBNAIL — ${songName(songId)} is taken at ${at} s`);
}

// ---------- LINK ----------

const newBindingId = () => 'tb' + Math.round(Math.random() * 1e9).toString(36);

/** a parameter's own range for a lane: the slider's for a number, 0…1 a toggle, the entries' indices a menu */
function parRange(p: TdPar): [number, number] {
  if (p.kind === 'toggle') return [0, 1];
  if (p.kind === 'menu') return [0, Math.max(0, (p.menuNames?.length ?? 1) - 1)];
  if (p.kind === 'int') return [Math.round(p.normMin), Math.round(p.normMax)];
  return [p.normMin, p.normMax];
}

function findInspectedPar(songId: string, op: string, par: string): { path: string; inspect: TdInspect; p: TdPar } {
  const path = resolveOpPath(op, tdRecord(songId)?.target ?? null);
  if (!path) throw new Error(`${op} is a bare name and ${songName(songId)} has no TARGET — give the operator's full path, or set the TARGET`);
  const inspect = useTouchDesigner.getState().inspects[path];
  if (!inspect) throw new Error(`${path} has not been read from TouchDesigner — open it in the panel (or inspect it) first`);
  const p = inspect.pars.find((x) => x.name === par) ?? inspect.pars.find((x) => x.name.toLowerCase() === par.toLowerCase() || x.label.toLowerCase() === par.toLowerCase());
  if (!p) throw new Error(`${path} has no parameter ${par}`);
  return { path, inspect, p };
}

/** LINK a lane to an operator's parameter: a value on the parameter's range (or lo…hi), a toggle, integer or menu step by step. */
export function linkLane(songId: string, laneId: string, op: string, par: string, o: { lo?: number; hi?: number } = {}): TdBinding {
  const lanes = lanesOf(songId);
  if (!lanes.some((t) => t.id === laneId)) throw new Error(`no lane ${laneId} in ${songName(songId)}`);
  const { path, p } = findInspectedPar(songId, op, par);
  if (!p.drivable || !p.kind) throw new Error(`${path} › ${p.name}: ${p.reason || 'it cannot be driven'}`);
  const [lo, hi] = parRange(p);
  const b: TdBinding = {
    id: newBindingId(), laneId, op: path, par: p.name, kind: p.kind, lo: o.lo ?? lo, hi: o.hi ?? hi,
    ...(p.kind === 'menu' ? { menu: [...(p.menuNames ?? [])] } : {}),
  };
  editRecord(songId, (r) => { r.bindings = [...r.bindings.filter((x) => x.laneId !== laneId && !(x.op === path && x.par === p.name)), b]; });
  log('info', 'touchdesigner', `LINK — ${tdLaneLabel(lanes, laneId)} → ${path} › ${p.name}${p.kind === 'float' ? ` [${b.lo}..${b.hi}]` : ` (${p.kind})`}`);
  return b;
}

export function unlinkLane(songId: string, laneId: string): void {
  const label = tdLaneLabel(lanesOf(songId), laneId);
  editRecord(songId, (r) => { r.bindings = r.bindings.filter((x) => x.laneId !== laneId); });
  log('info', 'touchdesigner', `UNLINK — ${label}`);
}

function inspectsMap(): Map<string, TdInspect> { return new Map(Object.entries(useTouchDesigner.getState().inspects)); }

/** The song's lanes against what TouchDesigner listed: saved bindings, lanes bound by name, lanes that bind to nothing. */
export function tdBindings(songId: string): { rows: TdResolvedBinding[]; unmatched: string[] } {
  return resolveTdBindings(tdRecord(songId), lanesOf(songId), inspectsMap());
}

export function setBindingRange(songId: string, laneId: string, lo: number, hi: number): void {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) throw new Error('a range is two numbers');
  const row = tdBindings(songId).rows.find((x) => x.lane.id === laneId);
  if (!row) throw new Error(`no binding for lane ${laneId}`);
  editRecord(songId, (r) => {
    const saved = r.bindings.find((x) => x.laneId === laneId);
    if (saved) { saved.lo = lo; saved.hi = hi; } else r.bindings.push({ ...row.binding, id: newBindingId(), lo, hi });
  });
  log('info', 'touchdesigner', `RANGE — ${row.label} → ${row.binding.op} › ${row.binding.par} [${lo}..${hi}]`);
}

/** The middle of band `index` of `count` (a nudge either way stays on it) */
const bandMiddle = (index: number, count: number) => (count > 0 ? (Math.max(0, Math.min(count - 1, index)) + 0.5) / count : 0);

/** the lane bound to an operator's parameter now (saved or by its name), if one is */
function laneBoundTo(rows: readonly TdResolvedBinding[], path: string, p: TdPar, target: string | null): TdResolvedBinding | undefined {
  const low = (s: string) => s.toLowerCase();
  return rows.find((r) => (resolveOpPath(r.binding.op, target) ?? r.binding.op).replace(/\/+$/, '') === path.replace(/\/+$/, '')
    && (r.binding.par === p.name || low(r.binding.par) === low(p.name) || (!!p.label && low(r.binding.par) === low(p.label))));
}

/**
 * A short lane name no other lane of the song reads like (`taken`: the lanes' display names, lower case): the name; else
 * with the parameter's own name after its label (`Hue (hue)`); else numbered (`… 2`, `… 3`).
 */
function freeLaneName(name: string, parName: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name.toLowerCase())) return name;
  const named = name.endsWith(`(${parName})`) ? name : `${name} (${parName})`;
  if (!taken.has(named.toLowerCase())) return named;
  for (let n = 2; ; n++) if (!taken.has(`${named} ${n}`.toLowerCase())) return `${named} ${n}`;
}

export interface TdCreatedLanes {
  created: { laneId: string; name: string; op: string; par: string }[];
  skipped: { par: string; why: string }[];
}

/**
 * CREATE LANES: a lane for each parameter of an operator TouchDesigner listed, named short — `<scene COMP name> ›
 * <par label>`, `<scene COMP name> › <path under it> › <par label>` for an operator inside the scene COMP
 * (tdShortLaneName), never an absolute path or a range — with its binding (operator, parameter, kind, range, menu)
 * stored on it as LINK stores one, so nothing hangs on the name. A toggle, integer or menu is a CHOICE lane (stepped,
 * in the middle of its first band). A name another lane has gets the parameter's name, then a number, after it. One undo
 * step. A parameter that cannot be driven, or that a lane drives already, is left out with its reason.
 */
export function createTdLanes(songId: string, op: string, pars: string[]): TdCreatedLanes {
  const ctx = songContextFor(songId);
  if (!ctx) throw new Error(`no song ${songId} in the set list`);
  const record = tdRecord(songId);
  const target = record?.target ?? null;
  const tracks = ctx.tracks;
  const rows = tdBindings(songId).rows;
  // as the lanes show (an unnamed lane is "Track N"): no new lane reads like one that is there
  const taken = new Set(tracks.map((t, i) => trackLabel(t, i).toLowerCase()));
  const make: KfTrack[] = [];
  const binds: TdBinding[] = [];
  const created: TdCreatedLanes['created'] = [];
  const skipped: TdCreatedLanes['skipped'] = [];
  for (const par of pars) {
    let found: ReturnType<typeof findInspectedPar>;
    try { found = findInspectedPar(songId, op, par); } catch (e) { skipped.push({ par, why: errText(e) }); continue; }
    const { path, inspect, p } = found;
    if (!p.drivable || !p.kind) { skipped.push({ par, why: p.reason || 'it cannot be driven' }); continue; }
    const bound = laneBoundTo(rows, path, p, target);
    if (bound) { skipped.push({ par, why: `the lane ${bound.label} drives it already` }); continue; }
    if (binds.some((b) => b.op === path && b.par === p.name)) continue;
    const [lo, hi] = parRange(p);
    const name = freeLaneName(tdShortLaneName(path, tdParLabel(p, inspect.pars), record?.sceneComp, target), p.name, taken);
    const count = p.kind === 'float' ? 0 : tdChoiceValues(p.kind, lo, hi, p.menuNames)?.length ?? 0;
    let id = '';
    do id = 'kt' + Math.round(Math.random() * 1e6); while (tracks.some((x) => x.id === id) || make.some((x) => x.id === id));
    make.push({ id, name, addr: '', color: SECCOLORS[(tracks.length + make.length) % SECCOLORS.length], smooth: false, keys: [count ? [0, bandMiddle(0, count), 'stepped'] : [0, 0, 'linear']] });
    binds.push({ id: newBindingId(), laneId: id, op: path, par: p.name, kind: p.kind, lo, hi, ...(p.kind === 'menu' ? { menu: [...(p.menuNames ?? [])] } : {}) });
    created.push({ laneId: id, name, op: path, par: p.name });
    taken.add(name.toLowerCase());
  }
  for (const s of skipped) log('info', 'touchdesigner', `CREATE LANES — skipped ${s.par}: ${s.why}`);
  if (!make.length) throw new Error(`nothing to make — ${skipped.map((s) => `${s.par}: ${s.why}`).join('; ') || 'no parameter given'}`);
  pushUndo({ label: 'TOUCHDESIGNER BRIDGE › CREATE LANES', allSongs: songId !== E.songId });
  tracks.push(...make);
  bumpKeyframes();
  // the bindings, as LINK keeps them (one lane a parameter: a binding a lane no longer there left goes)
  editRecord(songId, (r) => { r.bindings = [...r.bindings.filter((x) => !binds.some((b) => b.op === x.op && b.par === x.par)), ...binds]; });
  log('info', 'touchdesigner', `CREATE LANES — ${make.length} in ${ctx.song.name}: ${created.map((c) => `${c.name} → ${c.op} › ${c.par}`).join(', ')}`);
  return { created, skipped };
}

export interface TdShortenPlan {
  /** lanes to rename (and, bound by their names, to LINK as they bind now) */
  lanes: { laneId: string; from: string; to: string; binding: TdBinding; byName: boolean }[];
  /** lanes bound by their names whose binding is stored without a new name (they are short already) */
  linkOnly: { laneId: string; label: string; binding: TdBinding }[];
  /** bound lanes left as they are, and why */
  skipped: { lane: string; reason: string }[];
}

/**
 * What SHORTEN LANE NAMES would do to the song's lanes, from what TouchDesigner listed: each lane bound by its name
 * (the long `<op> › <par> [lo..hi]` or a short one) keeps its binding as it binds now, stored on it, and takes the short
 * name; a LINKed lane whose name is the long form of its own binding takes the short name. A lane whose operator was not
 * read from TouchDesigner, or that binds with a problem, is left out (its binding is not known for sure). Other lanes —
 * not bound, or LINKed under a name of their own — are not touched.
 */
export function tdShortenPlan(songId: string): TdShortenPlan {
  const record = tdRecord(songId);
  const target = record?.target ?? null;
  const tracks = lanesOf(songId);
  const inspects = useTouchDesigner.getState().inspects;
  const out: TdShortenPlan = { lanes: [], linkOnly: [], skipped: [] };
  const taken = new Set(tracks.map((t, i) => trackLabel(t, i).toLowerCase()));
  for (const row of tdBindings(songId).rows) {
    const path = resolveOpPath(row.binding.op, target) ?? row.binding.op;
    const inspect = inspects[path];
    const byName = row.from === 'name';
    if (byName && row.problem) {
      out.skipped.push({ lane: row.label, reason: row.problem === 'no-op' ? `TouchDesigner has no operator ${path}` : row.problem === 'no-par' ? `${path} has no parameter ${row.binding.par}` : `${path} › ${row.binding.par} cannot be driven as it is — LINK it again first` });
      continue;
    }
    if (byName && !inspect) { out.skipped.push({ lane: row.label, reason: `${path} has not been read from TouchDesigner — CONNECT first` }); continue; }
    if (!byName) {
      // a LINKed lane: only a name that is the long form of its own binding
      const named = resolveTdLaneName(row.lane.name, record?.sceneComp, target);
      const same = named && named.path.replace(/\/+$/, '') === path.replace(/\/+$/, '') && (named.par === row.binding.par || named.par.toLowerCase() === row.binding.par.toLowerCase());
      if (!same || !parseTdLaneName(row.lane.name)) continue;
    }
    const par = inspect?.pars.find((p) => p.name === row.binding.par);
    const label = par && inspect ? tdParLabel(par, inspect.pars) : row.binding.par;
    const short = tdShortLaneName(path, label, record?.sceneComp, target);
    const binding: TdBinding = { ...row.binding, id: byName ? newBindingId() : row.binding.id, op: path, ...(row.binding.menu ? { menu: [...row.binding.menu] } : {}) };
    if (row.lane.name === short) { if (byName) out.linkOnly.push({ laneId: row.lane.id, label: row.label, binding }); continue; }
    taken.delete(row.label.toLowerCase());
    const to = freeLaneName(short, row.binding.par, taken);
    taken.add(to.toLowerCase());
    out.lanes.push({ laneId: row.lane.id, from: row.label, to, binding, byName });
  }
  return out;
}

export interface TdShortenReport { renamed: { laneId: string; from: string; to: string }[]; linked: string[]; skipped: { lane: string; reason: string }[] }

/**
 * SHORTEN LANE NAMES: the song's lanes bound by their names get their bindings stored on them, as they bind now, then
 * the short name (tdShortenPlan) — a bake after makes the same channels, keys and values, under the new names. Reads the
 * song's operators from TouchDesigner first. One undo step for the names; logged.
 */
export async function shortenTdLaneNames(songId: string): Promise<TdShortenReport> {
  const ctx = songContextFor(songId);
  if (!ctx) throw new Error(`no song ${songId} in the set list`);
  if (ctx.song.filler) throw new Error(`${ctx.song.name} is a filler — it has no lanes`);
  if (isStandbyNow()) throw new Error(STANDBY_WRITE);
  // what the lanes name, read now: a binding stored is the one a bake would make
  if (useTouchDesigner.getState().connected) await inspectSongOps(songId);
  const plan = tdShortenPlan(songId);
  const report: TdShortenReport = { renamed: plan.lanes.map((x) => ({ laneId: x.laneId, from: x.from, to: x.to })), linked: plan.linkOnly.map((x) => x.label), skipped: plan.skipped };
  for (const s of plan.skipped) log('info', 'touchdesigner', `SHORTEN LANE NAMES — left ${s.lane}: ${s.reason}`);
  if (!plan.lanes.length && !plan.linkOnly.length) {
    log('info', 'touchdesigner', `SHORTEN LANE NAMES — nothing to shorten in ${ctx.song.name}`);
    return report;
  }
  const store = [...plan.lanes.filter((x) => x.byName).map((x) => x.binding), ...plan.linkOnly.map((x) => x.binding)];
  if (plan.lanes.length) {
    pushUndo({ label: 'TOUCHDESIGNER BRIDGE › SHORTEN LANE NAMES', allSongs: songId !== E.songId });
    const tracks = ctx.tracks;
    for (const x of plan.lanes) { const t = tracks.find((y) => y.id === x.laneId); if (t) t.name = x.to; }
    bumpKeyframes();
  }
  if (store.length) {
    editRecord(songId, (r) => { r.bindings = [...r.bindings.filter((x) => !store.some((b) => b.laneId === x.laneId || (b.op === x.op && b.par === x.par))), ...store]; });
  }
  log('info', 'touchdesigner', `SHORTEN LANE NAMES — ${ctx.song.name}: ${plan.lanes.map((x) => `${x.from} → ${x.to}`).join(', ') || 'no name changed'}${plan.linkOnly.length ? ` · ${plan.linkOnly.length} kept their names, now LINKED` : ''}`);
  return report;
}

/** Read every operator the song's lanes, TARGET and scene COMP reach from TouchDesigner (one gone is forgotten). */
async function inspectSongOps(songId: string): Promise<void> {
  const record = tdRecord(songId);
  const target = record?.target ?? null;
  const want = new Set<string>();
  if (target) want.add(target);
  if (record?.sceneComp?.startsWith('/')) want.add(record.sceneComp);
  for (const row of resolveTdBindings(record, lanesOf(songId), new Map()).rows) { const p = resolveOpPath(row.binding.op, target); if (p) want.add(p); }
  const got: Record<string, TdInspect> = {};
  const gone: string[] = [];
  for (const p of want) {
    try { const x = await tdInspect(ep(), p, true); got[x.path] = x; } catch (e) { if (codeOf(e) === 'NOT_FOUND') gone.push(p); else throw e; }
  }
  const inspects = { ...useTouchDesigner.getState().inspects, ...got };
  for (const p of gone) delete inspects[p];
  set({ inspects });
}

// ---------- the scene's state ----------

const isFiller = (s: Song) => !!s.filler;

/**
 * What a bake of the song reads: its bound lanes as the song keeps them (with their groups' constants) and its timing.
 * Not MOODS: the component plays from timecode without StruKture, and a fader is performance — ridden live, moved by a
 * FILLER or a controller — so a bake never freezes a fader's state into the show, and no fader makes a scene STALE.
 */
function snapshotOf(ctx: SongContext, rows: readonly TdResolvedBinding[]): EvalSnapshot | null {
  if (!ctx.timing) return null;
  const bound = new Set(rows.map((r) => r.lane.id));
  const groups = ctx.groups.map((g) => ({ ...g, components: g.components.filter((c) => bound.has(c.scalarTrackId)) })).filter((g) => g.components.length);
  return captureSnapshot({
    songId: ctx.id, songTitle: ctx.song.name, durationSeconds: ctx.duration, beatDur: ctx.timing.beatDur, tempoMap: ctx.timing.tempoMap,
    tracks: ctx.tracks.filter((t) => bound.has(t.id)), groups, moods: [],
  });
}

function versionOf(record: TdSongRecord | undefined, rows: readonly TdResolvedBinding[], snap: EvalSnapshot): string {
  return tdBakeVersion({ snapshot: snap, bindings: rows.map((r) => r.binding), fps: useSettings.getState().set.fps, sceneComp: record?.sceneComp ?? '' });
}

/** a song's KEYFRAMES groups (the open song's are the editor's own) */
const kfGroupsOf = (ctx: SongContext): KfGroup[] => (ctx.active ? E.kfGroups : songDataFor(ctx.id).kfGroups ?? []);

/** the version of a scene with no lanes: it only switches its scene COMP on */
const emptyVersion = (record: TdSongRecord | undefined) => fnv1a(JSON.stringify(['no lanes', useSettings.getState().set.fps, record?.sceneComp ?? '']));

/** Every set-list song's scene length as the set list plays it (tdSceneLengths): to its end or the next song's Start TC. */
export function tdSetListLengths(): Record<string, number | null> {
  const songs = useApp.getState().songs.map((s) => ({ id: s.id, tcOffset: s.tcOffset, dur: songContextFor(s.id)?.duration || s.dur || null, missing: s.missing }));
  return tdSceneLengths(songs, useSettings.getState().set.fps);
}

/**
 * Every set-list song's scene state. A song not opened in this session (its beat length unknown) cannot have had its
 * lanes edited since the project was opened: its last bake's stamp stands for what the lanes make. `startTcAsSong`: as
 * if TouchDesigner held each scene at the song's own Start TC — what SEND TIMES alone would leave (SHOW CHECK tells a
 * moved Start TC from a bake to do again).
 */
export function tdSongStates(o: { startTcAsSong?: boolean } = {}): Record<string, TdSceneState> {
  const s = useTouchDesigner.getState();
  const inspects = inspectsMap();
  const lengths = tdSetListLengths();
  const out: Record<string, TdSceneState> = {};
  for (const song of useApp.getState().songs) {
    if (isFiller(song)) { out[song.id] = 'NO LANES'; continue; }
    const ctx = songContextFor(song.id);
    const record = tdRecord(song.id);
    const rows = ctx ? resolveTdBindings(record, ctx.tracks, inspects).rows : [];
    const snap = ctx && rows.length ? snapshotOf(ctx, rows) : null;
    const current = !ctx || !rows.length ? null : snap ? versionOf(record, rows, snap) : (record?.bake?.version ?? '?');
    const held = s.status?.scenes.find((x) => x.id === song.id);
    const length = lengths[song.id] ?? null;
    out[song.id] = tdSceneState(song, record, held && o.startTcAsSong ? { ...held, startTc: song.tcOffset, length } : held, current, s.status?.rate, length);
  }
  return out;
}

/**
 * Held scenes whose Start TC or length is not the set list's (SEND TIMES fixes both without a bake): the set-list
 * songs by id, with what differs.
 */
export function tdTimesDiffer(): Record<string, { startTc?: [string, string]; length?: [number | null, number | null] }> {
  const s = useTouchDesigner.getState();
  const lengths = tdSetListLengths();
  const out: Record<string, { startTc?: [string, string]; length?: [number | null, number | null] }> = {};
  for (const song of useApp.getState().songs) {
    const held = s.status?.scenes.find((x) => x.id === song.id);
    if (!held || isFiller(song)) continue;
    const want = lengths[song.id] ?? null;
    const d: { startTc?: [string, string]; length?: [number | null, number | null] } = {};
    if (held.startTc !== song.tcOffset) d.startTc = [held.startTc, song.tcOffset];
    if (want !== null && !(held.length !== null && Math.abs(held.length - want) <= 1e-6)) d.length = [held.length, want];
    if (d.startTc || d.length) out[song.id] = d;
  }
  return out;
}

/** Scenes TouchDesigner holds whose song is not in the set list (BAKE ALL removes them, after asking). */
export function plannedRemovals(): { id: string; name: string }[] {
  const songs = new Set(useApp.getState().songs.map((s) => s.id));
  return (useTouchDesigner.getState().status?.scenes ?? []).filter((x) => !songs.has(x.id)).map((x) => ({ id: x.id, name: x.name }));
}

// ---------- CONNECT, and the poll ----------

let pollTimer: ReturnType<typeof setTimeout> | null = null;
/** the connection a poll is on its way for (null: none) — another connection's poll does not wait for it */
let polling: number | null = null;
/** which run of the poll goes on (a poll that comes back after its run was stopped does not start the next) */
let pollRun = 0;
let misses = 0;
const POLL_MS = 500;

function startPoll(): void {
  if (pollTimer) return;
  const run = ++pollRun;
  const next = () => { pollTimer = setTimeout(() => { void pollOnce().finally(() => { if (run === pollRun) next(); }); }, POLL_MS); };
  next();
}
function stopPoll(): void {
  pollRun++;
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
  misses = 0;
}

async function pollOnce(): Promise<void> {
  const mine = link;
  if (polling === mine) return;
  polling = mine;
  try {
    const st = await tdStatus(ep());
    if (mine !== link) return;
    misses = 0;
    const was = useTouchDesigner.getState().status;
    if (!useTouchDesigner.getState().connected) {
      const opened = useTouchDesigner.getState().opening;
      set({ connected: true, error: '', opening: null, setlistTooOld: false });
      sentComps.clear();
      log('info', 'touchdesigner', opened ? `TouchDesigner answers — ${st.component} in ${st.project} · ${st.rate} fps` : `TouchDesigner answers again — ${st.component} · ${st.rate} fps`);
      // every (re)connect reads the operators the songs reach, as CONNECT does: the scenes' states are computed from them
      void inspectAll();
      void sendSetlist(true);
    } else {
      if (useTouchDesigner.getState().error) set({ error: '' });
      // another component answers (a new one loaded): it may take the set list
      if (was && was.component !== st.component) { set({ setlistTooOld: false }); sentComps.clear(); void sendSetlist(true); }
      // nothing sent this connection (a STANDBY computer become LIVE, a project loaded since): TouchDesigner gets the set
      // list, and what it then holds tells StruKture's choices from those made in TouchDesigner
      // [0.64.0] nor a set list it did not answer (setlistOwed): it may not have it
      else if ((!sentComps.size || setlistOwed) && !setlistRun && !useTouchDesigner.getState().setlistTooOld && !isStandbyNow() && projectReady()) void sendSetlist(true);
    }
    set({ status: st });
    await adoptTdScenes(st);
  } catch (e) {
    if (mine !== link) return;
    // TouchDesigner builds a scene on its main thread: while StruKture bakes, a slow answer is not a lost TouchDesigner
    const b = useTouchDesigner.getState().busy;
    if (b !== 'bake' && b !== 'bakeAll') misses++;
    if (misses >= 3 && useTouchDesigner.getState().connected) {
      set({ connected: false, error: 'TouchDesigner stopped answering' });
      logRepeat('warn', 'touchdesigner', 'td-lost', `TouchDesigner stopped answering — ${errText(e)}`);
    }
  } finally { if (polling === mine) polling = null; }
}

/** the COMP an operator is in */
const parentPath = (p: string) => p.slice(0, p.lastIndexOf('/')) || '/';

let inspectRun: Promise<void> | null = null;
let inspectAgain = false;
let inspectTimer: ReturnType<typeof setTimeout> | null = null;
const INSPECT_SOON_MS = 400;

/**
 * Fetch every operator the songs reach, quietly — what a scene's state and SHOW CHECK are computed from: each song's
 * TARGET, the operators its bindings and lane names name, and the COMPs those and its scene COMP are in (so one that is
 * gone shows as gone). An operator TouchDesigner no longer has is forgotten. One run at a time; a call during a run asks
 * for one more after it.
 */
async function inspectAll(): Promise<void> {
  if (inspectRun) { inspectAgain = true; return inspectRun; }
  inspectRun = (async () => {
    do { inspectAgain = false; await inspectOnce(); } while (inspectAgain && useTouchDesigner.getState().connected);
  })().finally(() => { inspectRun = null; });
  return inspectRun;
}

async function inspectOnce(): Promise<void> {
  const mine = link;
  const paths = new Set<string>();
  for (const song of useApp.getState().songs) {
    if (isFiller(song)) continue;
    const r = tdRecord(song.id);
    if (r?.target) paths.add(r.target);
    if (r?.sceneComp?.startsWith('/')) paths.add(parentPath(r.sceneComp));
    for (const row of resolveTdBindings(r, lanesOf(song.id), new Map()).rows) {
      const p = resolveOpPath(row.binding.op, r?.target ?? null);
      if (p) { paths.add(p); paths.add(parentPath(p)); }
    }
  }
  const got: Record<string, TdInspect> = {};
  const gone: string[] = [];
  for (const p of paths) {
    try { const x = await tdInspect(ep(), p, true); got[x.path] = x; } catch (e) {
      if (codeOf(e) === 'NOT_FOUND') gone.push(p);
      else break; // TouchDesigner away: the poll says so
    }
    if (mine !== link) return;
  }
  const inspects = { ...useTouchDesigner.getState().inspects, ...got };
  for (const p of gone) delete inspects[p];
  set({ inspects });
}

/** Read the operators again shortly (the set list or a project changed), once TouchDesigner answers. */
function inspectSoon(): void {
  if (inspectTimer) clearTimeout(inspectTimer);
  inspectTimer = setTimeout(() => { inspectTimer = null; if (useTouchDesigner.getState().connected) void inspectAll(); }, INSPECT_SOON_MS);
}

// ---------- SET LIST (TouchDesigner's own scene setup) ----------

/** how long after a set-list change it goes to TouchDesigner (a burst of changes sends once) */
export const TD_SETLIST_SOON_MS = 300;
let setlistRun: Promise<void> | null = null;
let setlistAgain = false;
let setlistForce = false;
/** the last set list got no answer: the next poll TouchDesigner answers sends it again [0.64.0] */
let setlistOwed = false;
let setlistTimer: ReturnType<typeof setTimeout> | null = null;
/** the set list TouchDesigner took last (its JSON): the same one again is not sent */
let setlistLast = '';

/**
 * The set list as TouchDesigner gets it: every set-list song but FILLER slots, in order, with its Start TC, its start in
 * show seconds as TIMECODE OUT counts it, its length as the set list plays it (as a bake's) and its scene COMP.
 */
export function tdSetlistRows(): TdSetlistSong[] {
  const fps = useSettings.getState().set.fps;
  const lengths = tdSetListLengths();
  return useApp.getState().songs.filter((s) => !isFiller(s)).map((s, order) => ({
    id: s.id, name: s.name, order, startTc: s.tcOffset, startSec: tdStartSec(s.tcOffset, fps),
    length: lengths[s.id] ?? (songContextFor(s.id)?.duration || s.dur || null), sceneComp: tdRecord(s.id)?.sceneComp ?? null,
  }));
}

/** Send the set list shortly (it changed). */
function setlistSoon(): void {
  if (setlistTimer) clearTimeout(setlistTimer);
  setlistTimer = setTimeout(() => { setlistTimer = null; void sendSetlist(); }, TD_SETLIST_SOON_MS);
}

/** Send the set list now, `force` even when TouchDesigner took this one last (a connect). One send at a time: a call
 *  during one asks for one more after it. Never throws. */
function sendSetlist(force = false): Promise<void> {
  if (force) setlistForce = true;
  if (setlistRun) { setlistAgain = true; return setlistRun; }
  setlistRun = (async () => {
    do { setlistAgain = false; await setlistOnce(); } while (setlistAgain);
  })().finally(() => { setlistRun = null; });
  return setlistRun;
}

/**
 * A project is open and loaded: its set list is the show's. Before one is (StruKture starting, the start screen) or while
 * one loads, the songs are not the show's — nothing goes to TouchDesigner and nothing is taken from it.
 */
const projectReady = () => { const p = useProject.getState(); return p.started && !p.loading; };

async function setlistOnce(): Promise<void> {
  const s = useTouchDesigner.getState();
  // (a STANDBY computer writes nothing to TouchDesigner; a component too old for it is asked again on the next connect)
  if (!s.connected || s.setlistTooOld || isStandbyNow() || !projectReady()) return;
  const songs = tdSetlistRows();
  // a set list of no songs (a project emptied, or only FILLER slots) is never sent: TouchDesigner keeps the last one
  if (!songs.length) return;
  const mine = link;
  const send = async (list: TdSetlistSong[]): Promise<boolean> => {
    await tdSendSetlist(ep(), list);
    if (mine !== link) return false;
    setlistOwed = false;
    setlistLast = JSON.stringify(list);
    sentComps.clear();
    for (const x of list) sentComps.set(x.id, x.sceneComp ?? null);
    set({ setlistSentAt: new Date().toISOString() });
    return true;
  };
  const acks = new Map(ackFirst);
  try {
    // an assignment made in TouchDesigner, taken and given back: TouchDesigner keeps its own while StruKture sends what
    // it sent before — so it hears StruKture take it, then StruKture's own (which then wins)
    if (ackFirst.size) {
      const ack = songs.map((x) => (ackFirst.has(x.id) ? { ...x, sceneComp: ackFirst.get(x.id) ?? null } : x));
      ackFirst.clear();
      if (!(await send(ack))) return;
      acks.clear();
    }
    const text = JSON.stringify(songs);
    if (text === setlistLast && !setlistForce) return;
    setlistForce = false;
    await send(songs);
  } catch (e) {
    if (mine !== link) return;
    if (codeOf(e) === 'UNREACHABLE') {
      setlistOwed = true;
      for (const [id, path] of acks) if (!ackFirst.has(id)) ackFirst.set(id, path);
    } else if (codeOf(e) === 'NOT_FOUND') {
      set({ setlistTooOld: true });
      log('warn', 'touchdesigner', 'SET LIST — the Strukture Timeline component in TouchDesigner is too old to take the set list (and to give StruKture the scene COMPs set there) — GET COMPONENT (⚙ CONNECTION) and load the new one into the project');
    } else logRepeat('warn', 'touchdesigner', 'td-setlist', `SET LIST — TouchDesigner did not take the set list: ${errText(e)}`);
  }
}

/** the scene COMP of each song in the set list TouchDesigner took last, this connection: what it knows of StruKture's
 *  choices (cleared on every connect: nothing is known before the first send) */
const sentComps = new Map<string, string | null>();
/** songs whose assignment from TouchDesigner was taken and given back, and its COMP: the next send acknowledges it first */
const ackFirst = new Map<string, string | null>();
/** assignments from TouchDesigner it was asked to drop, or that could not be taken (`<song>|<assignedAt>|<COMP>`): once */
const tdAsked = new Set<string>();
const seenKey = (assignedAt: string, path: string | null) => `${assignedAt}|${path ?? ''}`;

/**
 * Scene COMPs someone gave songs in TouchDesigner (the status's set list, assignedBy 'td'). The component keeps one only
 * while StruKture sends what it sent before (its merge), so it is newer than StruKture's choice once StruKture's choice
 * is the one TouchDesigner took last — then it is taken: one undo step in the song with its lanes re-pointed, saved with
 * the project, a LOG line, sent back. No clock is compared (TouchDesigner's and StruKture's need not agree): a change
 * StruKture has not sent yet is newer, and wins when it goes. One taken and given back with an undo (`tdSeen`, saved)
 * is never taken again — TouchDesigner is told to drop it. Never on a STANDBY computer (the LIVE one takes it), never
 * while a bake reads the scene COMPs (the next status brings it again).
 */
async function adoptTdScenes(st: TdStatus): Promise<void> {
  if (!Array.isArray(st.setlist) || !st.setlist.length || isStandbyNow() || !projectReady()) return;
  for (const e of st.setlist) {
    const b = useTouchDesigner.getState().busy;
    if (b === 'bake' || b === 'bakeAll') return;
    if (e?.assignedBy !== 'td' || typeof e.assignedAt !== 'string' || !e.assignedAt) continue;
    const song = songOf(e.id);
    if (!song || isFiller(song)) continue;
    const path = e.sceneComp === null ? null : typeof e.sceneComp === 'string' && e.sceneComp.startsWith('/') ? e.sceneComp : undefined;
    if (path === undefined) continue;
    const mine = tdRecord(song.id)?.sceneComp ?? null;
    if (mine === path) continue;
    const key = seenKey(e.assignedAt, path);
    const asked = `${song.id}|${key}`;
    if (tdAsked.has(asked)) continue;
    if (tdRecord(song.id)?.tdSeen === key) {
      tdAsked.add(asked);
      ackFirst.set(song.id, path);
      log('info', 'touchdesigner', `SET LIST — TouchDesigner still gives ${song.name} ${path ?? 'no scene COMP'}, taken once and given back: StruKture sends its own (${mine ?? 'none'})`);
      void sendSetlist(true);
      continue;
    }
    if (!sentComps.has(song.id) || (sentComps.get(song.id) ?? null) !== mine) continue;
    const missing = await readRepointTargets(song.id, path ?? '');
    // as it was before TouchDesigner was asked
    if ((tdRecord(song.id)?.sceneComp ?? null) !== mine || (sentComps.get(song.id) ?? null) !== mine || isStandbyNow()) continue;
    if (!adoptTdScene(song, path, e.assignedAt, missing)) tdAsked.add(asked);
  }
}

/** Take an assignment from TouchDesigner (adoptTdScenes): false when StruKture could not. */
function adoptTdScene(song: Song, path: string | null, assignedAt: string, missing: ReadonlySet<string>): boolean {
  const id = song.id;
  const r = changeScene(id, `TOUCHDESIGNER BRIDGE › scene COMP from TouchDesigner · "${song.name}"`, path, (next) => {
    if (path) next.sceneComp = path; else delete next.sceneComp;
    next.sceneAssignedAt = assignedAt;
    next.sceneAssignedBy = 'td';
    next.tdSeen = seenKey(assignedAt, path);
  }, missing);
  if (r.error) { log('warn', 'touchdesigner', `SCENE — TouchDesigner gave ${song.name} ${path ? `the scene ${path}` : 'no scene COMP'}, but StruKture could not take it: ${r.error}`); return false; }
  log('info', 'touchdesigner', path ? `TouchDesigner gave ${song.name} the scene ${path}` : `TouchDesigner took the scene COMP off ${song.name}`);
  reportRepoint(id, r.plan);
  for (const w of tdSceneOverlapWarnings(id)) log('warn', 'touchdesigner', `SCENE — ${w}`);
  return true;
}

/**
 * CONNECT: the component's status (protocol, rate, scenes, clock), then the operators the songs reach, then the poll.
 * `byModel`: a model's write connects — it never turns AUTO CONNECT on (the user's DISCONNECT stands for the next start).
 */
export async function connectTd(quiet = false, o: { byModel?: boolean } = {}): Promise<TdStatus> {
  const mine = !useTouchDesigner.getState().busy;
  if (mine) set({ busy: 'connect' });
  set({ error: '' });
  const at = link;
  try {
    const st = await tdStatus(ep(), 2500);
    if (at !== link) throw new TdCalledOffError();
    set({ connected: true, status: st, opening: null, setlistTooOld: false });
    if (!useTouchDesigner.getState().autoConnect && !o.byModel) setTdSettings({ autoConnect: true });
    log('info', 'touchdesigner', `CONNECT — ${st.component} in TouchDesigner ${st.td} · ${st.rate} fps · ${st.scenes.length} scene${st.scenes.length === 1 ? '' : 's'}${st.projectSaved ? '' : ' · its project was never saved: save it so bakes survive a restart'}`);
    misses = 0;
    // what TouchDesigner knows of StruKture's choices is known again once it takes the set list
    sentComps.clear();
    startPoll();
    await sendSetlist(true);
    // the scene COMPs given in TouchDesigner, as it holds them after taking StruKture's set list
    if (sentComps.size) {
      try { const now = await tdStatus(ep(), 2500); if (at === link) { set({ status: now }); await adoptTdScenes(now); } } catch { /* the poll brings them */ }
    }
    await inspectAll();
    return useTouchDesigner.getState().status ?? st;
  } catch (e) {
    if (at !== link) throw e instanceof TdCalledOffError ? e : new TdCalledOffError();
    set({ connected: false, error: errText(e) });
    if (!quiet) log('warn', 'touchdesigner', `CONNECT — ${errText(e)}`);
    throw e;
  } finally { if (mine) release('connect'); }
}

export function disconnectTd(): void {
  const was = useTouchDesigner.getState().connected || !!pollTimer;
  link++;
  stopPoll();
  forgetClockElsewhere();
  set({ connected: false, latency: null });
  if (useTouchDesigner.getState().autoConnect) setTdSettings({ autoConnect: false });
  if (was) log('info', 'touchdesigner', 'DISCONNECT — StruKture no longer talks to TouchDesigner');
}

let watching = false;

/**
 * At start: the operators are read again and the set list sent whenever the set list changes (a project opening, a song
 * added, a Start TC) while TouchDesigner answers; and for anyone whose last CONNECT worked, connect again, quietly (the poll finds TouchDesigner
 * when it comes, and reads the operators then).
 */
export function installTdWatch(): void {
  if (!watching) {
    watching = true;
    useApp.subscribe((a, b) => { if (a.songs !== b.songs) { inspectSoon(); setlistSoon(); } });
    // the songs' starts are counted at the set list's rate
    useSettings.subscribe((a, b) => { if (a.set.fps !== b.set.fps) setlistSoon(); });
    // a project opened or done loading: its set list is the show's now
    useProject.subscribe((a, b) => { if (a.started && !a.loading && !(b.started && !b.loading)) setlistSoon(); });
  }
  if (!useTouchDesigner.getState().autoConnect) return;
  void connectTd(true).catch(() => { if (useTouchDesigner.getState().autoConnect) startPoll(); });
}

async function refreshStatus(): Promise<void> {
  const mine = link;
  try { const st = await tdStatus(ep()); if (mine === link) set({ status: st }); } catch { /* the poll says so */ }
}

// ---------- BAKE ----------

/** song seconds where a lane jumps (verification keeps a millisecond away: a jump is a frame's business) */
function laneJumps(tr: EvalTrack, timing: EvalTiming): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < tr.keys.length; i++) {
    const [b0, v0] = tr.keys[i], [b1, v1] = tr.keys[i + 1];
    if (v0 !== v1 && (segmentMode(tr.keys[i], tr.smooth) === 'stepped' || b1 - b0 < MIN_SEGMENT_BEATS)) out.push(beatToSeconds(timing, b1));
  }
  return out;
}

const VERIFY_SEGMENT_POINTS = 7;
const VERIFY_GRID = 2000;
const VERIFY_MAX = 20000;
const PROBLEM_TEXT: Record<NonNullable<TdResolvedBinding['problem']>, (row: TdResolvedBinding, inspect?: TdInspect) => string> = {
  'no-op': (r) => `TouchDesigner has no operator ${r.binding.op}`,
  'no-par': (r) => `${r.binding.op} has no parameter ${r.binding.par}`,
  'not-drivable': (r, i) => i?.pars.find((p) => p.name === r.binding.par)?.reason || `${r.binding.op} › ${r.binding.par} cannot be driven`,
  kind: (r, i) => `${r.binding.op} › ${r.binding.par} is a ${i?.pars.find((p) => p.name === r.binding.par)?.kind ?? 'different'} parameter now — LINK it again`,
  menu: (r) => `${r.binding.op} › ${r.binding.par} lists other entries than when it was LINKed — LINK it again`,
};

interface Planned {
  row: TdResolvedBinding;
  path: string;
  keys: TdKey[];
  /** the value TouchDesigner should show at frame k */
  frame: (k: number) => number;
  scale: number;
  clamp: [number, number] | null;
  worst: number;
  timed: number;
}

/**
 * BAKE one song: its operators read, every bound lane baked and audited at every frame of TouchDesigner's rate, the
 * scene sent, TouchDesigner's own values read back and compared with the lanes as it samples them, the stamp saved. A
 * lane whose keys cannot be made refuses the whole bake (nothing is sent); a lane TouchDesigner cannot take (no such
 * operator or parameter, one in export or expression mode, another kind now) is left out — the rest is sent, and the
 * scene is INCOMPLETE (never verified, never BAKED) naming the lanes and why. A song with a scene and no bound lane bakes
 * a scene of no lanes: it switches its scene COMP on. While TouchDesigner plays the show the bake waits for
 * `confirmLive` (TdLiveError): taking a scene holds TouchDesigner's main thread.
 */
export async function bakeTdSong(songId: string, o: { confirmLive?: boolean } = {}): Promise<TdBakeReport> {
  if (isStandbyNow()) throw new Error(STANDBY);
  claim('bake');
  try {
    const r = await bakeOne(songId, o.confirmLive === true);
    return r.report;
  } finally { release('bake'); }
}

async function bakeOne(songId: string, confirmLive: boolean): Promise<{ report: TdBakeReport; code: string | null }> {
  const blank: TdBakeReport = { songId, ok: false, channels: 0, keys: 0, worstError: 0, timed: 0, verified: null, refused: [] };
  const fail = (error: string, code: string | null = null, extra: Partial<TdBakeReport> = {}) => {
    const report = { ...blank, ...extra, error };
    set({ lastBake: report, actionError: { action: `BAKE ${songName(songId)}`, text: error } });
    log('warn', 'touchdesigner', `BAKE ${songName(songId)} — ${error}`);
    return { report, code };
  };
  try {
    return await bakeSteps(songId, confirmLive, fail);
  } catch (e) {
    if (e instanceof TdLiveError) throw e;
    return fail(errText(e), codeOf(e));
  }
}

async function bakeSteps(songId: string, confirmLive: boolean, fail: (error: string, code?: string | null, extra?: Partial<TdBakeReport>) => { report: TdBakeReport; code: string | null }): Promise<{ report: TdBakeReport; code: string | null }> {
  const ctx = songContextFor(songId);
  if (!ctx) return fail(`no song ${songId} in the set list`);
  if (ctx.song.filler) return fail(`${ctx.song.name} is a filler — it has no lanes to bake`);
  const record = tdRecord(songId);
  if (!record?.sceneComp) return fail(`${ctx.song.name} has no scene in TouchDesigner — ADD SCENE first`);
  const name = ctx.song.name;
  const progress = (pct: number, text: string) => set({ progress: { pct, text: `${name}: ${text}` } });

  // ---- TouchDesigner's rate now (and whether it plays the show), and every operator the bindings reach ----
  progress(2, 'reading TouchDesigner');
  const status = await tdStatus(ep(), 2500);
  set({ status, connected: true });
  liveGuard(status, confirmLive, `BAKE ${name}`);
  const rate = status.rate;
  const target = record.target ?? null;
  const want = new Set<string>();
  if (target) want.add(target);
  for (const row of resolveTdBindings(record, ctx.tracks, new Map()).rows) { const p = resolveOpPath(row.binding.op, target); if (p) want.add(p); }
  const fetched: Record<string, TdInspect> = {};
  const missing = new Set<string>();
  for (const p of want) {
    try { const x = await tdInspect(ep(), p, true); fetched[x.path] = x; } catch (e) { if (codeOf(e) === 'NOT_FOUND') missing.add(p); else throw e; }
  }
  const inspects = { ...useTouchDesigner.getState().inspects, ...fetched };
  for (const p of missing) delete inspects[p];
  set({ inspects });
  const map = new Map(Object.entries(inspects));
  const { rows } = resolveTdBindings(record, ctx.tracks, map);
  // StruKture's own notes on the lanes (the scene is baked all the same)
  const notes: string[] = [];
  const outside = tdBindingsOutsideOf(songId);
  if (outside.length) notes.push(`${outside.length === 1 ? `the lane ${outside[0].lane} drives` : `${outside.length} lanes drive`} operators outside its scene COMP ${record.sceneComp} (${outside.map((x) => `${x.lane} → ${x.op}`).join(', ')}) — TouchDesigner cooks and shows the scene COMP, so they may not cook or be on screen: move them inside it, or LINK them again`);
  for (const r of rows) if (r.alt) notes.push(`${r.label} reads two ways — ${r.binding.op} under the TARGET and ${r.alt} in the scene COMP: it drives ${r.binding.op}, as before; LINK it to choose`);
  const foreign = tdForeignLanes(songId);
  if (foreign.length) notes.push(`not bound: ${foreign.join(', ')} — named for another song's scene COMP (copied without their bindings?): LINK them, or name them for this song's scene COMP`);
  for (const n of notes) log('warn', 'touchdesigner', `BAKE ${name} — ${n}`);
  const fps = useSettings.getState().set.fps;
  const order = useApp.getState().songs.filter((s) => !isFiller(s)).findIndex((s) => s.id === songId);
  const D = ctx.duration;
  const length = tdSetListLengths()[songId] ?? (D || null);
  const sceneOf = (version: string, worstError: number) => ({
    id: songId, name, order, startTc: ctx.song.tcOffset, startSec: tdStartSec(ctx.song.tcOffset, fps), fps, rate, length,
    sceneComp: record.sceneComp!, target, bakeVersion: version, bakedAt: new Date().toISOString(), baker: TD_BAKER_VERSION, worstError, thumbAt: record.thumbAt ?? null,
  });

  // ---- no bound lane: a scene of no lanes, which switches its scene COMP on at its Start TC ----
  if (!rows.length) {
    progress(40, 'sending a scene of no lanes');
    const payload: TdScenePayload = { protocol: TD_PROTOCOL, scene: sceneOf(emptyVersion(record), 0), channels: [] };
    const sent = await tdPostScene(ep(), payload);
    if (sent.sidecar) log('warn', 'touchdesigner', `BAKE ${name} — it plays, but ${sent.sidecar}`);
    for (const w of sent.warnings ?? []) log('warn', 'touchdesigner', `BAKE ${name} — TouchDesigner: ${w}`);
    editRecord(songId, (r) => { r.bake = { version: payload.scene.bakeVersion, at: payload.scene.bakedAt, channels: 0, keys: 0, worstError: 0, startTc: payload.scene.startTc, verified: true }; });
    const report: TdBakeReport = { songId, ok: true, channels: 0, keys: 0, worstError: 0, timed: 0, verified: null, refused: [], ...(sent.sidecar ? { sidecar: sent.sidecar } : {}), ...(sent.warnings ? { warnings: sent.warnings } : {}), ...(notes.length ? { notes } : {}) };
    set({ lastBake: report });
    log('info', 'touchdesigner', `baked ${name} — no lane is linked: its scene COMP ${record.sceneComp} switches on from its Start TC`);
    await refreshStatus();
    return { report, code: null };
  }
  if (!ctx.timing) return fail(`${name} has not been opened in this session and has no saved tempo map, so its beat length is not known yet. Open the song once (double-click it in the set list), then come back.`);

  // ---- what is baked is fingerprinted now: an edit during the upload is not part of it ----
  const snap = snapshotOf(ctx, rows)!;
  const version = versionOf(record, rows, snap);
  const refused: { lane: string; reason: string }[] = [];
  const failures: { lane: string; reason: string }[] = [];
  const plan: Planned[] = [];
  progress(8, 'baking the lanes');
  for (const row of rows) {
    const path = resolveOpPath(row.binding.op, target);
    const problem = path && missing.has(path) ? 'no-op' : row.problem;
    if (!path) { refused.push({ lane: row.label, reason: `${row.binding.op} is a bare name and the song has no TARGET` }); continue; }
    if (problem) { refused.push({ lane: row.label, reason: PROBLEM_TEXT[problem](row, map.get(path)) }); continue; }
    const tr = snap.tracks.find((t) => t.id === row.lane.id)!;
    const constant = snapshotConstant(snap, row.lane.id);
    const par = map.get(path)?.pars.find((p) => p.name === row.binding.par);
    const b = row.binding;
    try {
      if (b.kind === 'float') {
        const clamp: [number, number] | null = par && (par.clampMin || par.clampMax) ? [par.clampMin ? par.min : -Infinity, par.clampMax ? par.max : Infinity] : null;
        const baked = bakeTdValue(tr, snap.timing, snap.moods, constant, { lo: b.lo, hi: b.hi, range: clamp, durationSec: D, rate, label: row.label });
        plan.push({
          row, path, keys: baked.keys, scale: Math.abs(b.hi - b.lo) || 1, clamp, worst: baked.worstError, timed: baked.timed,
          frame: (k) => b.lo + (b.hi - b.lo) * evaluateScalarSorted(tr, snap.timing, snap.moods, k / rate, constant),
        });
      } else {
        const values = tdChoiceValues(b.kind, b.lo, b.hi, b.menu ?? par?.menuNames) ?? [];
        if (!values.length) throw new BakeError('INVALID_REQUEST', `${row.label}: ${b.op} › ${b.par} lists no options`, tr.id);
        const baked = bakeTdChoice(tr, snap.timing, snap.moods, constant, { values, durationSec: D, rate, label: row.label });
        plan.push({
          row, path, keys: baked.keys, scale: Math.max(1, Math.abs(Math.max(...values) - Math.min(...values))), clamp: null, worst: 0, timed: 0,
          frame: (k) => values[disguiseBand(evaluateScalarSorted(tr, snap.timing, snap.moods, k / rate, constant), values.length)],
        });
      }
    } catch (e) {
      failures.push({ lane: row.label, reason: errText(e) });
    }
  }
  if (failures.length) {
    return fail(failures.map((f) => f.reason).join('; '), null, { refused: [...failures, ...refused] });
  }

  // ---- the scene: every lane TouchDesigner can take (the ones left out are named in the stamp) ----
  const channels: TdChannelPayload[] = plan.map((p, i) => ({
    id: `c${i + 1}`, op: p.path, par: p.row.binding.par, kind: p.row.binding.kind, lane: p.row.label, keys: toTuples(p.keys),
    ...(p.row.binding.kind === 'menu' ? { menu: [...(p.row.binding.menu ?? map.get(p.path)?.pars.find((x) => x.name === p.row.binding.par)?.menuNames ?? [])] } : {}),
  }));
  const worst = plan.reduce((m, p) => Math.max(m, p.worst), 0);
  const keys = channels.reduce((n, c) => n + c.keys.length, 0);
  // beside the keys: the lanes as KEYFRAMES shows them, and each channel's value at every frame (what TouchDesigner shows)
  const layout = tdSceneLayout(ctx.tracks, kfGroupsOf(ctx), ctx.groups, channels.map((c, i) => ({ id: c.id, laneId: plan[i].row.lane.id, name: c.lane })));
  const reference = plan.length ? tdSceneReference(plan.map((p, i) => ({ id: `c${i + 1}`, frame: p.frame, clamp: p.clamp })), {
    rate, durationSec: D, closingTime: Math.max(...plan.map((p) => p.keys[p.keys.length - 1]?.t ?? D)),
  }) : undefined;
  if (reference?.step) log('info', 'touchdesigner', `BAKE ${name} — its reference curves go at every ${reference.step}${reference.step === 2 ? 'nd' : 'th'} frame (every frame would pass ${TD_REFERENCE_MAX_B64 / 1048576} MiB)`);
  const payload: TdScenePayload = { protocol: TD_PROTOCOL, scene: sceneOf(version, worst), channels, layout, ...(reference ? { reference } : {}) };
  progress(40, `sending ${keys} keys`);
  const sent = await tdPostScene(ep(), payload);
  if (sent.sidecar) log('warn', 'touchdesigner', `BAKE ${name} — it plays, but ${sent.sidecar}`);
  for (const w of sent.warnings ?? []) log('warn', 'touchdesigner', `BAKE ${name} — TouchDesigner: ${w}`);

  // ---- TouchDesigner's own values, at the keys, between them and across the song, against the lanes as it samples them ----
  let samples = 0;
  let maxDifference = 0;
  if (plan.length) {
    progress(70, 'reading back');
    const K = Math.floor(D * rate + 1e-9);
    const frameTime = (k: number) => Math.fround(Math.max(0, Math.min(K, k)) / rate);
    const times = new Set<number>();
    for (const p of plan) {
      for (let i = 0; i < p.keys.length; i++) {
        const t0 = p.keys[i].t;
        if (t0 <= D) times.add(Math.fround(t0));
        const t1 = p.keys[i + 1]?.t;
        if (t1 === undefined) continue;
        for (let j = 1; j <= VERIFY_SEGMENT_POINTS; j++) { const t = t0 + ((t1 - t0) * j) / (VERIFY_SEGMENT_POINTS + 1); if (t <= D) times.add(frameTime(Math.round(t * rate))); }
      }
    }
    for (let i = 0; i < VERIFY_GRID; i++) times.add(frameTime(Math.round((i * K) / (VERIFY_GRID - 1))));
    const jumps = snap.tracks.flatMap((t) => laneJumps(t, snap.timing)).sort((a, b) => a - b);
    let list = [...times].filter((t) => t >= 0 && t * rate <= K && !jumps.some((j) => Math.abs(j - t) < 0.001)).sort((a, b) => a - b);
    if (list.length > VERIFY_MAX) { const step = list.length / VERIFY_MAX; list = Array.from({ length: VERIFY_MAX }, (_, i) => list[Math.floor(i * step)]); }
    const values = await tdVerify(ep(), songId, list);
    samples = list.length;
    plan.forEach((p, i) => {
      const got = values[`c${i + 1}`];
      if (!got || got.length !== list.length) { maxDifference = Infinity; return; }
      const lo = p.clamp ? p.clamp[0] : -Infinity, hi = p.clamp ? p.clamp[1] : Infinity;
      const cl = (v: number) => Math.min(hi, Math.max(lo, v));
      const frame = (k: number) => p.frame(Math.max(0, Math.min(K, k)));
      list.forEach((t, j) => {
        const x = rate * t, k = Math.floor(x), f = x - k;
        const want = f === 0 ? frame(k) : (1 - f) * frame(k) + f * frame(k + 1);
        const d = Math.abs(cl(got[j]) - cl(want)) / p.scale;
        if (!(d <= maxDifference)) maxDifference = Number.isNaN(d) ? Infinity : d;
      });
    });
  }
  const readBack = maxDifference <= TD_TARGET;
  const verified = readBack && !refused.length;

  // ---- the stamp ----
  editRecord(songId, (r) => {
    r.bake = {
      version, at: payload.scene.bakedAt, channels: channels.length, keys, worstError: worst, startTc: payload.scene.startTc, verified,
      ...(refused.length ? { leftOut: refused.map((x) => ({ ...x })) } : {}), lanes: Object.fromEntries(channels.map((c) => [c.id, c.lane])),
    };
  });
  const leftOutText = refused.length ? `${refused.length} bound lane${refused.length === 1 ? ' was' : 's were'} left out, so TouchDesigner plays ${name} without ${refused.length === 1 ? 'it' : 'them'} (INCOMPLETE): ${refused.map((x) => `${x.lane}: ${x.reason}`).join('; ')}` : '';
  const error = !readBack ? `TouchDesigner plays ${name} ${(maxDifference * 100).toPrecision(2)} % away from the lanes — please report this${leftOutText ? `; and ${leftOutText}` : ''}` : leftOutText;
  const report: TdBakeReport = {
    songId, ok: verified, channels: channels.length, keys, worstError: worst, timed: plan.reduce((n, p) => n + p.timed, 0),
    verified: plan.length ? { samples, maxDifference } : null, refused, ...(sent.sidecar ? { sidecar: sent.sidecar } : {}), ...(sent.warnings ? { warnings: sent.warnings } : {}),
    ...(notes.length ? { notes } : {}), ...(error ? { error } : {}),
  };
  set({ lastBake: report, ...(error ? { actionError: { action: `BAKE ${name}`, text: error } } : {}) });
  if (verified) log('info', 'touchdesigner', `baked ${name} — ${channels.length} channels, ${keys} keys, worst ${worst.toExponential(1)}`);
  else log('warn', 'touchdesigner', `BAKE ${name} — ${error}`);
  await refreshStatus();
  return { report, code: null };
}

/**
 * BAKE ALL: every set-list song with a scene, in set-list order. Scenes TouchDesigner holds of songs no longer in the
 * set list are removed first — only with `confirmRemove` (without it nothing changes: `stoppedAt` 'confirm'). While
 * TouchDesigner plays the show it waits for `confirmLive` (TdLiveError), and should the show start during it, it stops
 * there (`stopReason`). Stops at the first song TouchDesigner does not answer for (nothing after it is baked, and that
 * song is not marked); then the set list's order, Start TCs and lengths go over (`timesError` when they could not).
 */
export async function bakeTdAll(o: { confirmRemove: boolean; confirmLive?: boolean }): Promise<TdBakeAllReport> {
  if (isStandbyNow()) throw new Error(STANDBY);
  claim('bakeAll');
  const out: TdBakeAllReport = { reports: [], removed: [], skipped: [] };
  const done = (r: TdBakeAllReport) => {
    set({ lastBakeAll: r });
    const bad = (r.stoppedAt && r.stoppedAt !== 'confirm') || r.timesError;
    log(bad ? 'warn' : 'info', 'touchdesigner',
      r.stoppedAt === 'confirm' ? `BAKE ALL — waits: ${plannedRemovals().length} scene(s) of songs no longer in the set list would be removed`
        : `BAKE ALL — ${r.reports.filter((x) => x.ok).length} of ${r.reports.length} baked, ${r.removed.length} removed, ${r.skipped.length} skipped${r.stoppedAt ? ` · stopped at ${songName(r.stoppedAt)}: ${r.stopReason ?? 'TouchDesigner did not answer'}` : ''}${r.timesError ? ` · the set list's times did not go over: ${r.timesError} — SEND TIMES` : ''}`);
    return r;
  };
  const bakeable = (s: Song) => !isFiller(s) && !s.missing && !!tdRecord(s.id)?.sceneComp;
  try {
    // TouchDesigner away from the start: it stops at the first song it would have baked
    let st: TdStatus;
    try { st = await tdStatus(ep(), 2500); set({ status: st, connected: true }); } catch (e) {
      failed('BAKE ALL', e);
      return done({ ...out, stoppedAt: useApp.getState().songs.find(bakeable)?.id ?? 'connect' });
    }
    liveGuard(st, o.confirmLive, 'BAKE ALL');
    const removals = plannedRemovals();
    if (removals.length && !o.confirmRemove) return done({ reports: [], removed: [], skipped: [], stoppedAt: 'confirm' });
    for (const x of removals) {
      try { await tdDeleteScene(ep(), x.id); out.removed.push(x.id); log('info', 'touchdesigner', `REMOVE — ${x.name}: its song is no longer in the set list`); } catch (e) {
        if (codeOf(e) === 'NOT_FOUND') continue;
        return done({ ...out, stoppedAt: x.id });
      }
    }
    const songs = useApp.getState().songs;
    const todo = songs.filter(bakeable);
    for (const s of songs) {
      if (isFiller(s)) out.skipped.push({ songId: s.id, reason: 'a filler has no lanes to bake' });
      else if (s.missing) out.skipped.push({ songId: s.id, reason: 'its audio is missing — relink it first' });
      else if (!tdRecord(s.id)?.sceneComp) out.skipped.push({ songId: s.id, reason: 'no scene: ADD SCENE' });
    }
    for (const [i, s] of todo.entries()) {
      set({ progress: { pct: Math.round((100 * i) / todo.length), text: `${s.name} (${i + 1} of ${todo.length})` } });
      let r: { report: TdBakeReport; code: string | null };
      try { r = await bakeOne(s.id, o.confirmLive === true); } catch (e) {
        if (e instanceof TdLiveError) return done({ ...out, stoppedAt: s.id, stopReason: e.message });
        throw e;
      }
      if (r.code === 'UNREACHABLE') return done({ ...out, stoppedAt: s.id });
      out.reports.push(r.report);
    }
    try { await timesNow(); } catch (e) {
      out.timesError = errText(e);
      set({ actionError: { action: 'BAKE ALL', text: `the songs baked, but the set list's order, Start TCs and lengths did not go over: ${errText(e)} — SEND TIMES` } });
    }
    return done(out);
  } finally { release('bakeAll'); }
}

// ---------- TIMES ----------

/** `sidecar`: scene id → why its backup file was not updated (the new Start TC plays, but would not survive a restart) */
export interface TdTimesResult { updated: string[]; unknown: string[]; sidecar?: Record<string, string> }

async function timesNow(): Promise<TdTimesResult> {
  const st = await tdStatus(ep(), 2500);
  set({ status: st, connected: true });
  const fps = useSettings.getState().set.fps;
  const held = new Set(st.scenes.map((x) => x.id));
  const songs = useApp.getState().songs.filter((s) => !isFiller(s));
  // each scene ends where the set list ends its song — at the next song's Start TC, whether that song has a scene or not
  const lengths = tdSetListLengths();
  const rows = songs.map((s, order) => ({ s, order })).filter(({ s }) => held.has(s.id)).map(({ s, order }) => ({
    id: s.id, order, startTc: s.tcOffset, startSec: tdStartSec(s.tcOffset, fps), fps, length: lengths[s.id] ?? (songContextFor(s.id)?.duration || s.dur || null),
  }));
  const r = await tdSendTimes(ep(), rows);
  for (const [id, why] of Object.entries(r.sidecar ?? {})) log('warn', 'touchdesigner', `TIMES — ${songName(id)}: the new Start TC plays, but ${why}`);
  log('info', 'touchdesigner', `TIMES — ${r.updated.length} scene${r.updated.length === 1 ? '' : 's'} took the set list's order, Start TCs and lengths${r.unknown.length ? ` · ${r.unknown.length} unknown` : ''}`);
  await refreshStatus();
  return { updated: r.updated, unknown: r.unknown, ...(r.sidecar ? { sidecar: r.sidecar } : {}) };
}

/**
 * SEND TIMES: the set list's order, Start TCs and lengths to the scenes TouchDesigner holds, without new keys. A length
 * runs to the next set-list song's Start TC at most, so TouchDesigner never plays a scene on into the next song.
 */
export async function sendTdTimes(): Promise<TdTimesResult> {
  if (isStandbyNow()) throw new Error(STANDBY_WRITE);
  claim('times');
  try { return await timesNow(); } catch (e) {
    failed('TIMES', e);
    throw e;
  } finally { release('times'); }
}

/** REMOVE: TouchDesigner forgets a scene (and its backup file). `sidecar`: removed, but its backup file could not be deleted. */
export async function removeTdScene(id: string): Promise<{ sidecar?: string }> {
  if (isStandbyNow()) throw new Error(STANDBY_WRITE);
  const name = useTouchDesigner.getState().status?.scenes.find((x) => x.id === id)?.name ?? songName(id);
  claim('remove');
  try {
    const r = await tdDeleteScene(ep(), id);
    log('info', 'touchdesigner', `REMOVE — ${name}${r.sidecar ? ` · but ${r.sidecar}` : ''}`);
    const { [id]: _gone, ...thumbs } = useTouchDesigner.getState().thumbs;
    void _gone;
    set({ thumbs });
    await refreshStatus();
    return r.sidecar ? { sidecar: r.sidecar } : {};
  } catch (e) {
    failed(`REMOVE ${name}`, e);
    throw e;
  } finally { release('remove'); }
}

// ---------- THUMBNAIL and PREVIEW ----------

const THUMB_POLL_MS = 250;
const THUMB_WAIT_MS = 5000;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** THUMBNAIL: TouchDesigner grabs the scene at `at` song seconds (only while show timecode is stopped); kept with the song. */
export async function setTdThumbnail(songId: string, at = 5): Promise<void> {
  if (isStandbyNow()) throw new Error(STANDBY_WRITE);
  claim('thumb');
  try {
    // TouchDesigner answers NOT_FOUND from the moment the grab is posted until the new still is saved (and after a grab
    // that failed), so the first still at this moment is the new one
    await tdGrabThumb(ep(), songId, at);
    const until = Date.now() + THUMB_WAIT_MS;
    for (;;) {
      await wait(THUMB_POLL_MS);
      const got = await tdThumb(ep(), songId);
      if (got && Math.abs(got.at - at) < 1e-6) {
        set({ thumbs: { ...useTouchDesigner.getState().thumbs, [songId]: got } });
        editRecord(songId, (r) => { r.thumbAt = at; });
        log('info', 'touchdesigner', `THUMBNAIL — ${songName(songId)} at ${at} s`);
        return;
      }
      if (Date.now() > until) throw new Error(`TouchDesigner made no thumbnail of ${songName(songId)} in ${THUMB_WAIT_MS / 1000} s`);
    }
  } catch (e) {
    failed(`THUMBNAIL ${songName(songId)}`, e);
    throw e;
  } finally { release('thumb'); }
}

/** The preview TouchDesigner plays now, from its last status (authoritative: it survives song switches and restarts). */
export function tdPreviewNow(): { id: string; time: number; playing: boolean } | null { return tdPreviewOf(useTouchDesigner.getState().status); }

/**
 * PREVIEW: TouchDesigner plays a scene on its own time at `at` seconds, apart from the show clock; null ends the preview
 * (the show clock drives again). Whether one runs is TouchDesigner's own status, read fresh: ending a preview that is
 * not running sends nothing (`ended` false) — it never touches TouchDesigner's clock.
 */
export async function previewInTd(songId: string | null, at?: number): Promise<{ ended?: boolean }> {
  if (isStandbyNow()) throw new Error(STANDBY_WRITE);
  claim('preview');
  try {
    if (songId === null) {
      set({ status: await tdStatus(ep(), 2500), connected: true });
      const was = tdPreviewNow();
      if (!was) { log('info', 'touchdesigner', 'PREVIEW — none is running: nothing to end'); return { ended: false }; }
      await tdPreview(ep(), null);
      log('info', 'touchdesigner', `PREVIEW — ${songName(was.id)} ended: TouchDesigner's show clock drives again`);
      await refreshStatus();
      return { ended: true };
    }
    await tdPreview(ep(), songId, at);
    log('info', 'touchdesigner', `PREVIEW — ${songName(songId)} at ${at ?? 0} s`);
    await refreshStatus();
    return {};
  } catch (e) {
    failed('PREVIEW', e);
    throw e;
  } finally { release('preview'); }
}

// ---------- MEASURE LATENCY and SET ----------

/** how long MEASURE LATENCY samples, how often it reads TouchDesigner, the fewest readings it takes, the widest spread */
export const TD_MEASURE_MS = 3000;
const TD_MEASURE_EVERY_MS = 100;
const TD_MEASURE_MIN_SAMPLES = 5;
export const TD_MEASURE_SPREAD_MS = 40;
/** the Latency (ms) TouchDesigner takes */
export const TD_LATENCY_MAX_MS = 500;
/** a measured offset this large is not a latency: TouchDesigner reads another timecode, or another Start TC */
const TD_MEASURE_FAR_MS = 1000;

const fmtMs = (ms: number) => String(Math.round(ms * 10) / 10);

/**
 * Why MEASURE LATENCY cannot measure now, or null: StruKture must play at ×1.00 (not switching songs) and TouchDesigner
 * follow its timecode — a source it reads through its clock, LOCKED, not held — so its show time can be set against the
 * sound StruKture plays.
 */
export function tdMeasureRefusal(st: TdStatus | null | undefined = useTouchDesigner.getState().status, r: TransportReading = transportReading()): string | null {
  if (!st) return 'CONNECT to TouchDesigner first';
  const c = st.clock;
  if (!tdReadsThroughClock(c.source)) return `TouchDesigner's clock is ${tdSourceLabel(c.source)}: it does not follow StruKture's timecode, so there is no latency to measure — set its Clock Source to LTC/MTC or Art-Net`;
  if (!r.playing) return 'StruKture is not playing: play a song and measure while TouchDesigner follows its timecode';
  if (r.switching) return 'a song is being switched in: measure once it plays';
  if (!rateIsUnity(r.rate)) return `StruKture plays at ×${r.rate.toFixed(3)}: measure at ×1.00 (TEMPO 100 %, no DECK SYNC pitch) — the latency is real time`;
  if (c.held) return 'TouchDesigner holds its timecode (StruKture stopped under HOLD): measure while the timecode runs';
  if (c.state !== 'LOCKED') return `TouchDesigner's timecode is ${c.state}, not LOCKED: measure once it locks to StruKture's TIMECODE OUT`;
  if (c.seconds === null || !Number.isFinite(c.seconds)) return 'TouchDesigner reports no show time';
  return null;
}

/**
 * MEASURE LATENCY: about 3 s of TouchDesigner's show time read against the song position StruKture's speakers play at
 * that moment (tdLatencySampleMs), while StruKture plays and TouchDesigner follows its timecode. The median is how much
 * later TouchDesigner is than the sound beyond what its Latency (ms) makes up already; SET makes its Latency that much
 * more. Refused with the reason when it cannot measure (tdMeasureRefusal), when the readings spread over more than
 * 40 ms, or when TouchDesigner is a second or more away (another timecode, or another Start TC). Only reads.
 */
export async function measureTdLatency(o: { durationMs?: number } = {}): Promise<TdLatencyResult> {
  claim('measure');
  set({ latency: null });
  try {
    const fps = useSettings.getState().set.fps;
    const dur = Math.max(200, o.durationMs ?? TD_MEASURE_MS);
    const samples: number[] = [];
    let last: TdStatus | null = null;
    let songId: string | null = null;
    const start = performance.now();
    for (;;) {
      const t0 = performance.now();
      const st = await tdStatus(ep(), 1500);
      const t1 = performance.now();
      const r = transportReading(t1);
      const why = tdMeasureRefusal(st, r);
      if (why) { set({ status: st, connected: true }); throw new Error(why); }
      if (songId !== null && r.songId !== songId) throw new Error('the song changed while it measured: measure again');
      songId = r.songId;
      const song = songId ? songOf(songId) : undefined;
      samples.push(tdLatencySampleMs({ heardSec: r.heardSec, perfMs: r.perfMs, rate: r.rate, t0, t1, tdSeconds: st.clock.seconds as number, startSec: tdStartSec(song?.tcOffset, fps) }));
      last = st;
      if (t1 - start >= dur) break;
      await wait(Math.max(0, t0 + TD_MEASURE_EVERY_MS - performance.now()));
    }
    set({ status: last, connected: true });
    if (samples.length < TD_MEASURE_MIN_SAMPLES) throw new Error(`only ${samples.length} readings in ${(dur / 1000).toFixed(1)} s: TouchDesigner answered too slowly to measure`);
    const { medianMs, spreadMs } = tdLatencySummary(samples);
    if (Math.abs(medianMs) >= TD_MEASURE_FAR_MS) {
      throw new Error(`TouchDesigner's show time is ${(medianMs / 1000).toFixed(1)} s from the sound StruKture plays: is it reading StruKture's TIMECODE OUT, and does it hold this song's Start TC (SEND TIMES)?`);
    }
    if (spreadMs > TD_MEASURE_SPREAD_MS) {
      throw new Error(`the readings spread over ${Math.round(spreadMs)} ms (more than ${TD_MEASURE_SPREAD_MS}): the timecode TouchDesigner reads is not steady — check its glitches and dropouts, then measure again`);
    }
    const currentMs = last!.clock.latencyMs ?? 0;
    const want = currentMs + Math.round(medianMs);
    const proposedMs = Math.min(TD_LATENCY_MAX_MS, Math.max(0, want));
    const result: TdLatencyResult = {
      at: new Date().toISOString(), samples: samples.length, medianMs, spreadMs, currentMs, proposedMs, clamped: proposedMs !== want, source: last!.clock.source, songId,
    };
    set({ latency: result });
    const ahead = medianMs < 0;
    log('info', 'touchdesigner', `MEASURE LATENCY — TouchDesigner ${ahead ? 'leads' : 'trails'} the sound by ${fmtMs(Math.abs(medianMs))} ms ${ahead ? 'with' : 'beyond'} its Latency of ${fmtMs(currentMs)} ms · ${samples.length} readings, spread ${fmtMs(spreadMs)} ms · ${tdSourceLabel(last!.clock.source)}${songId ? ` · ${songName(songId)}` : ''} · SET makes it ${proposedMs} ms${result.clamped ? ` (held to 0–${TD_LATENCY_MAX_MS})` : ''}`);
    return result;
  } catch (e) {
    failed('MEASURE LATENCY', e);
    throw e;
  } finally { release('measure'); }
}

/**
 * SET: TouchDesigner's Latency (ms) to `ms` (0 to 500) — by default what the last MEASURE LATENCY proposed. Answered
 * with TouchDesigner's status, its clock.latencyMs the new value.
 */
export async function setTdLatency(ms?: number): Promise<TdStatus> {
  if (isStandbyNow()) throw new Error(STANDBY_WRITE);
  const want = ms ?? useTouchDesigner.getState().latency?.proposedMs;
  if (want === undefined) throw new Error('MEASURE LATENCY first: SET sends what it measured');
  if (!Number.isFinite(want) || want < 0 || want > TD_LATENCY_MAX_MS) throw new Error(`a Latency is 0 to ${TD_LATENCY_MAX_MS} ms, not ${want}`);
  claim('latency');
  try {
    const was = useTouchDesigner.getState().status?.clock.latencyMs;
    const st = await tdSetLatency(ep(), want);
    set({ status: st, connected: true, latency: null });
    log('info', 'touchdesigner', `LATENCY — TouchDesigner's Latency is ${fmtMs(st.clock.latencyMs ?? want)} ms${was !== undefined ? ` (was ${fmtMs(was)})` : ''}`);
    return st;
  } catch (e) {
    failed('LATENCY', e);
    throw e;
  } finally { release('latency'); }
}

let thumbsLoading = false;

/**
 * The stills TouchDesigner holds that the panel has not got (a scene with a thumbnail, or one grabbed at another moment
 * since): fetched quietly, one after another. A scene still being grabbed, or one whose still has gone, is left for later.
 */
export async function loadTdThumbs(): Promise<number> {
  const s = useTouchDesigner.getState();
  if (thumbsLoading || !s.connected || !s.status) return 0;
  const want = s.status.scenes.filter((x) => x.thumb && (!s.thumbs[x.id] || (x.thumbAt !== null && Math.abs(s.thumbs[x.id].at - x.thumbAt) > 1e-6)));
  if (!want.length) return 0;
  thumbsLoading = true;
  let n = 0;
  try {
    for (const x of want) {
      try {
        const got = await tdThumb(ep(), x.id);
        if (got) { set({ thumbs: { ...useTouchDesigner.getState().thumbs, [x.id]: got } }); n++; }
      } catch { /* TouchDesigner gone: the poll says so */ return n; }
    }
    return n;
  } finally { thumbsLoading = false; }
}

// ---------- GET COMPONENT ----------

/** Where this StruKture carries the component: Helpers\touchdesigner, beside the MCP script in Helpers. */
export const TD_COMPONENT_FILE = 'strukture_timeline.tox';

/**
 * GET COMPONENT: show the Strukture Timeline component this StruKture carries (`Helpers\touchdesigner\strukture_timeline.tox`
 * in its install folder) in File Explorer, to drag into a TouchDesigner project or copy to the TouchDesigner computer. The
 * Helpers folder is known from the MCP status, read here when it was not yet. Writes nothing; the LOG says what it showed.
 */
export async function revealTdComponent(): Promise<void> {
  if (!isNative()) {
    log('warn', 'touchdesigner', `GET COMPONENT — the desktop app shows the component: it is Helpers\\touchdesigner\\${TD_COMPONENT_FILE} in StruKture's install folder (touchdesigner/Struks_TD_kit/kit/strukture_timeline in the repository)`);
    return;
  }
  let script = useMcp.getState().scriptPath;
  if (!script) {
    try { await (await import('./mcpStore')).refreshMcpStatus(); } catch { /* said below */ }
    script = useMcp.getState().scriptPath;
  }
  if (!script) {
    log('warn', 'touchdesigner', `GET COMPONENT — StruKture's Helpers folder is not known yet: open Settings › MCP once, then GET COMPONENT (the component is Helpers\\touchdesigner\\${TD_COMPONENT_FILE} in StruKture's install folder)`);
    return;
  }
  const path = join(dirname(script), 'touchdesigner', TD_COMPONENT_FILE);
  try {
    const r = await invoke<{ ok?: boolean; error?: string } | undefined>('revealPath', [path]);
    if (r && r.ok === false) { log('warn', 'touchdesigner', `GET COMPONENT — could not show ${path}: ${r.error || 'it is not there'}`); return; }
    log('info', 'touchdesigner', `GET COMPONENT — ${path} shown in File Explorer: drag it into the TouchDesigner project, save the project, and switch the component's Server on`);
  } catch (e) {
    log('warn', 'touchdesigner', `GET COMPONENT — could not show ${path}: ${(e as Error).message}`);
  }
}

// ---------- TOUCHDESIGNER PROJECT ----------

/** The .toe this StruKture project opens in TouchDesigner (kept with the project, in its settings); '' none. */
export function tdProjectPath(): string { return useSettings.getState().set.tdProject ?? ''; }

/** a .toe's name without its folder, `.toe` and TouchDesigner's save counter (`Night Signal.12.toe` → `night signal`) */
const toeStem = (name: string) => basename(name).replace(/\.toe$/i, '').replace(/\.\d+$/, '').toLowerCase();
const isThisComputer = (host: string) => ['127.0.0.1', 'localhost', '::1'].includes(host.trim().toLowerCase());

function checkToe(path: string): void {
  if (!/\.toe$/i.test(path)) throw new Error('a TouchDesigner project is a .toe file');
  if (!isAbsolutePath(path)) throw new Error('give the .toe\'s full path, such as D:\\Shows\\Night Signal.toe');
}

/** TOUCHDESIGNER PROJECT: the .toe OPEN IN TOUCHDESIGNER starts ('' forgets it); saved with the StruKture project. */
export function setTdProject(path: string): void {
  const p = path.trim();
  if (p) checkToe(p);
  if (p === tdProjectPath()) return;
  useSettings.getState().update('tdProject', p);
  set({});
  log('info', 'touchdesigner', p ? `TOUCHDESIGNER PROJECT — ${p}` : 'TOUCHDESIGNER PROJECT — none');
}

/** CHOOSE…: the host's file picker, .toe files, in the remembered project's folder; the chosen one is remembered. '' when cancelled. */
export async function chooseTdProject(): Promise<string> {
  if (!isNative()) throw new Error('choosing a TouchDesigner project works in the StruKture desktop app');
  const cur = tdProjectPath();
  let path = '';
  try { path = (await invoke<string>('pickFile', ['TouchDesigner project', '*.toe', cur ? dirname(cur) : ''])) || ''; } catch { path = ''; }
  if (path) setTdProject(path);
  return path;
}

export interface TdOpenResult { path: string; opened: boolean; alreadyOpen: boolean; program?: string }

/**
 * OPEN IN TOUCHDESIGNER: TouchDesigner starts on this computer with the .toe (`path`, else the remembered one; a path
 * given is remembered once it opens). The host finds TouchDesigner: the program Windows opens a .toe with, else
 * C:\Program Files\Derivative\TouchDesigner\bin\TouchDesigner.exe, and says so when it is not installed. Nothing starts
 * when the connected component already answers from that project. After a start AUTO CONNECT is on and StruKture asks
 * twice a second until the component answers (`opening` until then). Allowed on a STANDBY computer (and over MCP there):
 * nothing is written to TouchDesigner, and the backup's own TouchDesigner has to be open too — a path given is not
 * remembered there (the project's settings are the LIVE computer's).
 */
export async function openTdProject(path?: string): Promise<TdOpenResult> {
  const p = (path ?? tdProjectPath()).trim();
  if (!p) throw new Error('no TouchDesigner project — CHOOSE… one in ⚙ CONNECTION (or give its path)');
  checkToe(p);
  const s = useTouchDesigner.getState();
  // a STANDBY opens its own TouchDesigner, but the project setting is the LIVE computer's (BACKUP copies it)
  const remember = (path: string) => { if (!isStandbyNow()) setTdProject(path); };
  if (s.connected && s.status && isThisComputer(s.host) && toeStem(s.status.project) === toeStem(p)) {
    remember(p);
    log('info', 'touchdesigner', `OPEN — ${basename(p)} is already open in TouchDesigner (the Strukture Timeline component answers from ${s.status.project}): nothing started`);
    return { path: p, opened: false, alreadyOpen: true };
  }
  const refuse = (why: string): never => { failed('OPEN', why); throw new Error(why); };
  if (!isNative()) return refuse('opening TouchDesigner works in the StruKture desktop app');
  if (!hasNativeFunction('tdOpenProject')) return refuse('this StruKture cannot start TouchDesigner — it is an older build: update StruKture, or open the project in TouchDesigner yourself');
  let r: { ok?: boolean; error?: string; program?: string } | undefined;
  try { r = await invoke<typeof r>('tdOpenProject', [p]); } catch (e) { r = { ok: false, error: errText(e) }; }
  if (!r?.ok) return refuse(r?.error || 'TouchDesigner could not be started');
  remember(p);
  set({ opening: p, actionError: null });
  const elsewhere = isThisComputer(s.host) ? '' : ` — ⚙ CONNECTION points at ${s.host}, not this computer`;
  log('info', 'touchdesigner', `OPEN — TouchDesigner starts with ${p}${r.program ? ` (${r.program})` : ''}; StruKture connects once the Strukture Timeline component answers${elsewhere}`);
  if (!useTouchDesigner.getState().autoConnect) setTdSettings({ autoConnect: true });
  if (!useTouchDesigner.getState().connected) startPoll();
  return { path: p, opened: true, alreadyOpen: false, ...(r.program ? { program: r.program } : {}) };
}
