/**
 * BACKUP STRUKTURE [0.43.0] — the page's side of the native peer: the inbox, the status poll, the clock map, the 20 Hz
 * push, the role and handover dispatch, and the start of the parts. Native decides LIVE / STANDBY; this file only carries
 * its word to the page and the page's word back.
 *
 * - The inbox: the host evaluates `window.__STRUKTURE_BACKUP_IN__({monoSec, msgs})` (delivered even while the WebView is
 *   hidden); what arrived before this module ran waits in `__STRUKTURE_BACKUP_Q__` and is drained at the start. Every
 *   message has a `seq` in one space with the status's ring: each is taken once, and of the kinds where only the newest
 *   counts (holds, role, beat …) one older than the last applied is dropped — the poll fills what a lost delivery missed
 *   without ever undoing a newer hold.
 * - Holds are level-triggered (X1): every `beat`, every `holds` message and every status sets them unless the host's
 *   stamp of that holds state (holdsSeq) is no newer than one applied, so a page that reloads under a LIVE host opens its
 *   holds within one beat, and a status whose holds were read before a hold never reopens it.
 * - The status poll: 500 ms, 100 ms while the watch is quiet, due or a handover, 250 ms while Settings › BACKUP shows;
 *   none while BACKUP is off. A host whose `eventSeq` went backwards restarted: every cursor starts over.
 * - The clock map: each delivery carries native mono seconds at its flush; the offset is the minimum over the last 20 of
 *   (performance.now() at receipt − monoSec × 1000), so ExecuteScript latency is filtered out. Without a delivery for
 *   10 s (BACKUP on, the window visible) `backupClock` gives a sample.
 * - The push (`strukture_backup_out`, no completion): 20 Hz from tick.ts and a 50 ms timer, at once on a play or stop.
 * - Role steps run when the host's word moves the page to the other side, STANDBY or not (a page that boots under a LIVE
 *   host is LIVE already: nothing runs), after the parts registered theirs; a scheduled handover runs them at its instant
 *   (demote at T; promote at T + 20 ms when the schedule carries the fire floor, else on the host's `role`); a word the
 *   host sent before that instant (an older epoch) is not taken — unless the host calls the handover off, when its word
 *   applies again.
 *
 * With no native backup (a browser, an older host, BACKUP never switched on) nothing here sends, polls or holds.
 */
import { emitNative, hasNativeFunction, invoke, isNative } from '@/bridge/juce';
import { log, logOnce } from '@/log/log';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { heardFollowAt, setTransportOwner, timecodeOutputState, useTransport } from './clock';
import { songSwitchingIn, transportReading } from './transportReading';
import { E } from './state';
import { useProject } from './projectStore';
import { backupOn, backupRoleNow, confirmBeat, heldTotals, lastMidiSentAt, noteFrame, outputsHeld, pageHolds, pageHz, setBackupEnabled, setMonoMap, setPageHolds, takeHeldCounts } from './backupGate';
import { emitInbox, hooks, registerRoleStep, runRoleSteps, setRoleStepSink, type RoleChange } from './backupHooks';
import { applyBackupStatus, backupHost, patchBackup, useBackup, type BackupLocal } from './backupStore';
import { backupLogLine } from './backupLog';
import {
  BACKUP_CLOCK_SAMPLES, BACKUP_CLOCK_STALE_MS, BACKUP_LEVEL_KINDS, BACKUP_OUT_EVENT, BACKUP_POLL_FAST_MS, BACKUP_POLL_MS, BACKUP_POLL_SETTINGS_MS,
  BACKUP_PUSH_MS, BACKUP_LIMITS, holdsFromStatus, pageRoleOf,
  type BackupConfigurePatch, type BackupInboxDelivery, type BackupInKind, type BackupInMsg, type BackupInterface, type BackupNativeFunction,
  type BackupOutMsg, type BackupRefusal, type BackupServeAnswer, type BackupStatus, type BackupStatusAnswer, type BackupTakeOverAnswer,
  type InboxEvent, type InboxHandover, type PageHolds, type PageShow, type PageTransport, type PageVersionsMsg,
} from './backupProtocol';

// ---------- the page → native channel ----------

/** One page message to the native peer (no completion: it goes while the WebView is hidden too). */
export function emitBackup(msg: BackupOutMsg | { kind: string; [k: string]: unknown }): void {
  emitNative(BACKUP_OUT_EVENT, msg);
}

// ---------- the clock map ----------

let samples: number[] = [];
let offsetMs: number | null = null;
let lastDeliveryAt = -Infinity;

function noteClockSample(offset: number): void {
  if (!Number.isFinite(offset)) return;
  samples = [...samples, offset].slice(-BACKUP_CLOCK_SAMPLES);
  offsetMs = Math.min(...samples);
}

/** Native mono seconds of a page time (performance.now ms); null before the first sample. */
export function monoAt(perfMs: number): number | null {
  return offsetMs === null ? null : (perfMs - offsetMs) / 1000;
}

/** The page time (performance.now ms) of a native mono time; null before the first sample. */
export function perfAt(monoSec: number): number | null {
  return offsetMs === null || !Number.isFinite(monoSec) ? null : monoSec * 1000 + offsetMs;
}

let clockPing: Promise<void> | null = null;
/** The fallback sample: a backupClock round trip, its midpoint (a slow one says too little). */
function pingClock(): Promise<void> {
  if (clockPing || !hasNativeFunction('backupClock')) return clockPing ?? Promise.resolve();
  const a = performance.now();
  clockPing = invoke<{ monoSec?: unknown }>('backupClock', [a]).then((r) => {
    const b = performance.now();
    const mono = Number(r?.monoSec);
    if (Number.isFinite(mono) && b - a <= 50) noteClockSample((a + b) / 2 - mono * 1000);
  }).catch(() => undefined).finally(() => { clockPing = null; });
  return clockPing;
}

// ---------- the inbox ----------

const seen = new Set<number>();
const kindSeq = new Map<BackupInKind, number>();
/** the seq the poll asks after (it advances by the status's own eventSeq, never by the inbox: a lost delivery comes back) */
let pollCursor = 0;
/** the host's eventSeq last seen: one that goes backwards is a restarted host */
let lastEventSeq = 0;
/** the newest seq of a role, holds or beat applied: a status older than it never sets the role */
let lastLevelSeq = 0;
/** the newest holds stamp (holdsSeq) applied: a holds state the host stamped no newer is not applied again */
let lastHoldsSeq = -1;

function resetSeqs(): void {
  seen.clear();
  kindSeq.clear();
  pollCursor = 0;
  lastLevelSeq = 0;
  lastHoldsSeq = -1;
  handoverRan = null;   // a restarted host's word is new whatever its epoch
}

/** Take a message once; of a newest-wins kind, never one older than the last applied. */
function take(m: BackupInMsg): boolean {
  const seq = Number(m.seq);
  if (!Number.isFinite(seq) || seq <= 0) return true;
  if (seen.has(seq)) return false;
  seen.add(seq);
  if (seen.size > 4000) { const floor = Math.max(...seen) - 3000; for (const s of seen) if (s < floor) seen.delete(s); }
  if (BACKUP_LEVEL_KINDS.has(m.kind)) {
    if (seq < (kindSeq.get(m.kind) ?? 0)) return false;
    kindSeq.set(m.kind, seq);
    if (m.kind === 'role' || m.kind === 'holds' || m.kind === 'beat') lastLevelSeq = Math.max(lastLevelSeq, seq);
  }
  return true;
}

function deliver(d: unknown): void {
  const del = d as BackupInboxDelivery | null;
  if (!del || typeof del !== 'object') return;
  if (Number.isFinite(Number(del.monoSec))) { noteClockSample(performance.now() - Number(del.monoSec) * 1000); lastDeliveryAt = performance.now(); }
  for (const m of Array.isArray(del.msgs) ? del.msgs : []) dispatch(m);
}

/** One inbox message (from a delivery or the status's ring): handled here, then handed to the parts' listeners. */
function dispatch(raw: BackupInMsg): void {
  if (!raw || typeof raw !== 'object') return;
  const m = (typeof (raw as { kind?: unknown }).kind === 'string' ? raw : { ...(raw as object), kind: 'event' }) as BackupInMsg;
  if (!take(m)) return;
  try { handle(m); } catch (e) { logOnce('warn', 'backup', `inbox-${m.kind}`, `BACKUP — a ${m.kind} message from the host could not be applied (${e instanceof Error ? e.message : String(e)})`); }
  for (const e of emitInbox(m)) logOnce('warn', 'backup', `inbox-listener-${m.kind}`, `BACKUP — a part failed on a ${m.kind} message (${e instanceof Error ? e.message : String(e)})`);
}

/** the holds as the host last stated them (a scheduled demotion holds MIDI ahead of them; one called off goes back to them) */
let hostHolds: PageHolds | null = null;

/**
 * The host's holds — a beat's, a `holds` message's, a status's — applied unless their stamp is no newer than one applied:
 * a status may carry holds read before a hold whose message its own ring brings (X1 stays level-triggered: every newer
 * state applies, whatever the page missed). A state without a stamp applies.
 */
function applyHostHolds(h: Partial<PageHolds> | undefined, holdsSeq: unknown): void {
  if (!h) return;
  if (typeof holdsSeq === 'number' && Number.isFinite(holdsSeq)) {
    if (holdsSeq <= lastHoldsSeq) return;
    lastHoldsSeq = holdsSeq;
  }
  setPageHolds(h);
  // the host's own word: a state that arrives while the page is off (a switch-on: the hold, then boot) is kept HELD, as
  // the gate keeps it — never pageHolds()' all-open reading of an off page, which an aborted promotion would re-apply
  hostHolds = { ...pageHolds(), ...h };
}

function handle(m: BackupInMsg): void {
  switch (m.kind) {
    case 'beat': {
      setPageHolds({}, m.role, m.epoch);
      applyHostHolds(m.holds, m.holdsSeq);
      const ms = confirmBeat({ role: m.role, monoSec: m.monoSec });
      if (ms !== null) logEvent({ kind: 'event', code: 'midi-suspect', level: 'info', ms });
      const v = useBackup.getState();
      const h = pageHolds();
      const holdsMoved = (['osc', 'dmx', 'midi', 'audio'] as const).some((k) => v.holds[k] !== h[k]);
      const role = m.role === 'listen' ? v.role : m.role;   // X19's listen: the view keeps its word too
      if (v.role !== role || v.epoch !== m.epoch || v.watch !== m.watch || holdsMoved) {
        patchBackup({ role, epoch: m.epoch, watch: m.watch, holds: { ...h } });
        if (v.watch !== m.watch) reschedulePoll();
      }
      applyRole(m.role, m.epoch, 'beat', false);
      return;
    }
    case 'role':
      setPageHolds({}, m.role, m.epoch);
      patchBackup({ role: m.role === 'listen' ? useBackup.getState().role : m.role, epoch: m.epoch });
      applyRole(m.role, m.epoch, String(m.cause || 'role'), !!m.forced, m.fireFloor);
      void refreshBackupStatus();
      return;
    case 'holds':
      applyHostHolds({ osc: !!m.osc, dmx: !!m.dmx, midi: !!m.midi, audio: !!m.audio }, m.holdsSeq);
      patchBackup({ holds: { ...pageHolds() } });
      return;
    case 'handover':
      onHandover(m);
      return;
    case 'watch': {
      const was = useBackup.getState().watch;
      patchBackup({ watch: m.watch, quietMs: m.quietMs, limitMs: m.limitMs || BACKUP_LIMITS.quietMs, cause: m.cause, veto: m.veto, armed: m.armed });
      if (was !== m.watch) reschedulePoll();
      return;
    }
    case 'event':
      logEvent(m);
      return;
    default:
      return;   // tp, live, parts, table, manifest, files, request, peer: the parts' (backupHooks.onInbox)
  }
}

const REFUSALS: Record<string, '' | 'auth' | 'busy' | 'designation'> = { 'refused-token': 'auth', lockout: 'auth', 'refused-busy': 'busy', 'refused-designation': 'designation', paired: '' };

/** A native event's LOG line (backupLog.ts words it; never `error`), and what the readiness keeps of it. */
function logEvent(ev: InboxEvent): void {
  const v = useBackup.getState();
  if (ev.code in REFUSALS) patchBackup({ refusal: REFUSALS[ev.code] });
  // the host names a song by its id: the LOG says its title
  const songId = typeof ev.songId === 'string' ? ev.songId : '';
  const named = songId && typeof ev.title !== 'string' ? { ...ev, title: useApp.getState().songs.find((s) => s.id === songId)?.name ?? '' } : ev;
  const line = backupLogLine(named, { host: backupHost(v), designation: v.designation });
  if (!line) return;
  const level = line.level === 'warn' ? 'warn' : 'info';
  if (line.once) logOnce(level, 'backup', line.once, line.msg);
  else log(level, 'backup', line.msg);
}

/**
 * Take the inbox over from the boot script. What waited in its queue is history, like the ring: each message handled
 * once, of the newest-wins kinds only the newest (a role change made before this page existed is not replayed), and no
 * clock sample (the wait says nothing of the latency now).
 */
function installInbox(): void {
  const q = window.__STRUKTURE_BACKUP_Q__;
  window.__STRUKTURE_BACKUP_IN__ = (d: unknown) => { try { deliver(d); } catch { /* a delivery never throws into the host */ } };
  if (!Array.isArray(q)) return;
  const waited: unknown[] = [];
  for (const d of q.splice(0)) { const del = d as BackupInboxDelivery | null; if (del && Array.isArray(del.msgs)) waited.push(...del.msgs); }
  for (const m of ringBatch(waited)) { try { dispatch(m); } catch { /* the next one */ } }
}

// ---------- role steps and the handover ----------

/** the side the page's role steps stand at (a fresh page stands LIVE: nothing demoted) */
let stepsAt: RoleChange['role'] = 'live';
/** the host said STANDBY (not boot or ambiguous) since the page last came up: the promotion after it is a takeover */
let stoodBy = false;
/** a scheduled handover's instant the page's own timer stepped at, ahead of the host's word (the epoch it proposed) */
let handoverRan: { epoch: number } | null = null;
let partsReady: Promise<void> = Promise.resolve();

/**
 * The host's word on the role. The steps run when a word moves the page to the other side — STANDBY (boot and ambiguous
 * hold like it) or not (LIVE, BACKUP off) — after the parts registered theirs: a first word of LIVE runs nothing, and
 * STANDBY → off → STANDBY at one epoch demotes again. After the page stepped at a scheduled handover's instant, a word
 * the host sent before it (an older epoch) is not taken until the host's word catches up or the handover is called off.
 */
function applyRole(role: string, epoch: number, cause: string, forced: boolean, fireFloor?: { songId: string; sec: number }, handover?: RoleChange['handover']): void {
  if (role === 'listen') return;   // X19's first switch-on: the host listens with every output as it was — so does the page
  const pr = pageRoleOf(role);
  const c: RoleChange = { role: pr, epoch: Number(epoch) || 0, cause, forced, ...(fireFloor ? { fireFloor } : {}), ...(handover ? { handover } : {}) };
  if (handoverRan && !handover) {
    if (c.epoch < handoverRan.epoch) return;
    handoverRan = null;
  }
  if (role === 'standby' && !handover) stoodBy = true;
  const moved = (pr === 'standby') !== (stepsAt === 'standby');
  stepsAt = pr;
  if (!moved) return;
  if (pr !== 'standby') { c.stoodBy = stoodBy; stoodBy = false; }
  void partsReady.then(() => runRoleSteps(c));
}

let handoverTimer: ReturnType<typeof setTimeout> | null = null;
let handoverEpoch = -1;

function onHandover(m: InboxHandover): void {
  if (m.phase === 'aborted') {
    if (handoverTimer && handoverEpoch === m.epoch) { clearTimeout(handoverTimer); handoverTimer = null; }
    else if (handoverRan?.epoch === m.epoch) {
      // the page stepped at T and the host called the handover off before its own: nothing changed there, so the host's
      // word (its holds, its role) takes the page back
      handoverRan = null;
      if (hostHolds) setPageHolds(hostHolds);
      void refreshBackupStatus();
    }
    reschedulePoll();
    return;
  }
  if (m.phase !== 'scheduled') return;
  patchBackup({ watch: 'handover' });
  reschedulePoll();
  // the promotion needs the fire floor: without it in the schedule, the host's own `role` at T + 20 ms carries it
  if (m.side === 'promote' && !m.fireFloor) return;
  const at = perfAt(m.atMono);
  const delay = Math.max(0, (at ?? performance.now()) - performance.now() + (m.side === 'promote' ? BACKUP_LIMITS.promoteAfterMs : 0));
  if (handoverTimer) clearTimeout(handoverTimer);
  handoverEpoch = m.epoch;
  const atPerfMs = performance.now() + delay;
  handoverTimer = setTimeout(() => {
    handoverTimer = null;
    handoverRan = { epoch: m.epoch };
    // the old LIVE page's Web MIDI stops at T (native holds its own paths then; its holds reach the page a delivery later)
    if (m.side === 'demote') setPageHolds({ midi: true });
    applyRole(m.side === 'promote' ? 'live' : 'standby', m.epoch, 'handover', false, m.fireFloor, { side: m.side, atPerfMs });
  }, delay);
}

// ---------- the status ----------

const isStatus = (x: unknown): x is BackupStatus => !!x && typeof x === 'object' && (x as { ok?: unknown }).ok !== false && 'enabled' in (x as object) && 'role' in (x as object);

let versionsSent = false;

function localNow(): BackupLocal {
  const songs = useApp.getState().songs;
  const titles: Record<string, string> = {};
  for (const s of songs) titles[s.id] = s.name;
  // (the Arena line is backupLive's: kept as it is)
  return { showName: useProject.getState().name, pageHz: pageHz(), pageHidden: false, playing: useTransport.getState().playing, heldPage: heldTotals(), titles, arena: useBackup.getState().local.arena };
}

/**
 * The ring's entries as one batch: every one of the kinds handled once, but of the newest-wins kinds only the newest —
 * the ring is history (a fresh page's first poll returns up to 1000 messages), never a role change to replay.
 */
function ringBatch(events: unknown[]): BackupInMsg[] {
  const list = events.filter((e): e is BackupInMsg => !!e && typeof e === 'object');
  const newest = new Map<string, number>();
  list.forEach((m, i) => { const k = typeof m.kind === 'string' ? m.kind : 'event'; if (BACKUP_LEVEL_KINDS.has(k as BackupInKind)) newest.set(k, i); });
  return list.filter((m, i) => { const k = typeof m.kind === 'string' ? m.kind : 'event'; return !BACKUP_LEVEL_KINDS.has(k as BackupInKind) || newest.get(k) === i; });
}

/**
 * A status from the host — the poll (`poll`: in order, one at a time) or the answer of a Settings call: the ring's new
 * entries first, then, unless the inbox already applied something newer, its holds and its role (X1), then the store.
 * Only the poll moves the ring's cursor and tells a restarted host (its eventSeq went backwards): a call's answer may
 * cross a poll in flight.
 */
export function applyStatus(st: BackupStatus, from: 'poll' | 'call' = 'call'): void {
  if (!isStatus(st)) return;
  const seq = Number(st.eventSeq) || 0;
  let restarted = false;
  if (from === 'poll') {
    if (seq < lastEventSeq) { resetSeqs(); restarted = true; }
    lastEventSeq = seq;
  }
  for (const e of ringBatch(Array.isArray(st.events) ? st.events : [])) dispatch(e);
  // a restarted host's ring was read after the old cursor: the next poll reads it from the start
  if (from === 'poll' && !restarted) pollCursor = Math.max(pollCursor, seq);
  if (restarted) setTimeout(() => { void refreshBackupStatus(); }, 0);
  const wasOn = useBackup.getState().enabled;
  if (st.role !== 'listen') setBackupEnabled(!!st.enabled);   // X19's listen: the page stays as it stands
  if (seq >= lastLevelSeq) {
    setPageHolds({}, st.enabled ? st.role : 'off', st.epoch);
    applyRole(st.enabled ? st.role : 'off', st.epoch, 'status', false);
  }
  applyHostHolds(holdsFromStatus(st), st.holdsSeq);
  patchBackup({ local: localNow(), holds: { ...pageHolds() } });
  applyBackupStatus(st);
  if (st.enabled) onEnabled();
  else if (wasOn) reschedulePoll();
}

let pollTimer: ReturnType<typeof setTimeout> | null = null;
let pollDue = 0;
let inFlight: Promise<BackupStatus | null> | null = null;
let settingsOpen = 0;
let started = false;

function pollMs(): number {
  const w = useBackup.getState().watch;
  if (w === 'quiet' || w === 'due' || w === 'handover') return BACKUP_POLL_FAST_MS;
  return settingsOpen > 0 ? BACKUP_POLL_SETTINGS_MS : BACKUP_POLL_MS;
}

function wanted(): boolean {
  return started && (useBackup.getState().enabled || backupOn() || settingsOpen > 0);
}

function schedulePoll(): void {
  if (!wanted()) return;
  const ms = pollMs();
  if (pollTimer) {
    if (performance.now() + ms >= pollDue) return;   // the poll already due sooner stands
    clearTimeout(pollTimer);
  }
  pollDue = performance.now() + ms;
  pollTimer = setTimeout(() => {
    pollTimer = null;
    if (backupOn() && performance.now() - lastDeliveryAt > BACKUP_CLOCK_STALE_MS && (typeof document === 'undefined' || document.visibilityState !== 'hidden')) void pingClock();
    void refreshBackupStatus().finally(schedulePoll);
  }, ms);
}

function reschedulePoll(): void {
  if (pollTimer && !wanted()) { clearTimeout(pollTimer); pollTimer = null; return; }
  schedulePoll();
}

/** Ask the host for its status now (the ring after the poll's cursor with it). */
export function refreshBackupStatus(): Promise<BackupStatus | null> {
  if (!isNative() || !hasNativeFunction('backupStatus')) return Promise.resolve(null);
  if (inFlight) return inFlight;
  inFlight = invoke<BackupStatusAnswer>('backupStatus', [pollCursor])
    .then((st) => { if (!isStatus(st)) return null; applyStatus(st, 'poll'); return st; })
    .catch(() => null)
    .finally(() => { inFlight = null; });
  return inFlight;
}

/** Settings › BACKUP shows (true) or closed (false): the status every 250 ms meanwhile. */
export function setBackupSettingsOpen(open: boolean): void {
  settingsOpen = Math.max(0, settingsOpen + (open ? 1 : -1));
  if (open) void refreshBackupStatus();
  reschedulePoll();
}

// ---------- the parts ----------

let partsStarted = false;
let partStops: (() => void)[] = [];

/** BACKUP is on: the parts start once (each registers its hooks and role steps), the poll runs, the host has the versions. */
function onEnabled(): void {
  schedulePoll();
  if (!versionsSent) sendVersions();
  if (partsStarted) return;
  partsStarted = true;
  // one after the other (the parts import much of the engine: two loads racing through one cycle can stall a module runner)
  const starts: (() => Promise<() => void>)[] = [
    () => import('./backupFollow').then((m) => m.startBackupFollow()),
    () => import('./backupMirror').then((m) => m.startBackupMirror()),
    () => import('./backupFiles').then((m) => m.startBackupFiles()),
    () => import('./backupLive').then((m) => m.startBackupLive()),
    () => import('./backupTakeover').then((m) => m.startBackupTakeover()),
  ];
  partsReady = (async () => {
    for (const start of starts) {
      try {
        const stop = await start();
        if (started) partStops.push(stop); else stop();
      } catch (e) {
        log('warn', 'backup', `BACKUP — a part of the BACKUP did not start (${e instanceof Error ? e.message : String(e)})`);
      }
    }
  })();
}

// ---------- the push ----------

interface Lazy {
  routingStreaming?: (playing: boolean) => boolean;
  nextSongIndex?: (showSec: number | null, fps: string) => number;
  incomingShowSec?: () => number | null;
  currentFps?: () => string;
  versions?: Omit<PageVersionsMsg, 'kind' | 'home'>;
}
const lazy: Lazy = {};
let lazyLoad: Promise<void> | null = null;

/** The modules the push and the versions read, loaded after the boot (so this file stays out of the settings import cycle). */
function loadLazy(): Promise<void> {
  if (lazyLoad) return lazyLoad;
  // one after the other: these modules import each other, and two loads racing through one cycle can stall a module runner
  lazyLoad = (async () => {
    const routing = await import('./routing');
    const songs = await import('./songs');
    const timecode = await import('./timecode');
    const project = await import('./project');
    const library = await import('./library');
    const evaluation = await import('./parameterEvaluation');
    const lanes = await import('./lanesFeedTypes');
    return [routing, songs, timecode, project, library, evaluation, lanes] as const;
  })()
    .then(([routing, songs, timecode, project, library, evaluation, lanes]) => {
      lazy.routingStreaming = routing.routingStreaming;
      lazy.nextSongIndex = songs.nextSongIndex;
      lazy.incomingShowSec = timecode.incomingShowSec;
      lazy.currentFps = timecode.currentFps;
      lazy.versions = { sch: project.PROJECT_SCHEMA, anv: library.AN_CACHE_V, ev: evaluation.EVALUATOR_VERSION, lf: lanes.LANES_FEED_SCHEMA };
    })
    .catch((e: unknown) => { log('warn', 'backup', `BACKUP — the page could not read its versions (${e instanceof Error ? e.message : String(e)})`); });
  return lazyLoad;
}

/** The page's versions and home: at the start, when BACKUP comes on, when the home changes (the host re-posts the role and holds on each, X1). */
function sendVersions(): void {
  if (!lazy.versions) { void loadLazy().then(() => { if (lazy.versions) sendVersions(); }); return; }
  versionsSent = true;
  emitBackup({ kind: 'versions', ...lazy.versions, home: usePrefs.getState().home || '' });
}

let nextId = '';
let nextAt = -Infinity;
function nextSongId(perf: number): string {
  if (perf - nextAt < 1000) return nextId;
  nextAt = perf;
  try {
    const i = lazy.nextSongIndex ? lazy.nextSongIndex(lazy.incomingShowSec?.() ?? null, lazy.currentFps?.() ?? '30') : -1;
    nextId = i >= 0 ? useApp.getState().songs[i]?.id ?? '' : '';
  } catch { nextId = ''; }
  return nextId;
}

/** The transport this page plays, in the heartbeat's words (null with no song at all). */
function pageTransport(perf: number): PageTransport | null {
  if (!useApp.getState().songs.length && !E.songId) return null;
  const r = transportReading(perf);
  const heard = r.playing ? heardFollowAt(perf) : { pos: r.positionSec, holdSec: 0 };
  const t = useTransport.getState();
  return {
    s: E.songId ?? '', sw: songSwitchingIn() ?? '', nx: nextSongId(perf), pl: r.playing ? 1 : 0, p: heard.pos, g: r.positionSec, h: heard.holdSec,
    r: r.rate, rv: r.rateV, lo: t.loopOn ? 1 : 0, la: t.loopA, lb: t.loopB, d: r.durationSec, rd: useApp.getState().ready && !r.switching ? 1 : 0,
  };
}

/** The show this page holds: the copy's own word (X2), else the open project's path ('' with none open). */
function pageShow(): PageShow {
  if (hooks.show) { try { return hooks.show(); } catch { /* the fallback */ } }
  const p = useProject.getState();
  return { id: p.started ? p.path || p.name || 'untitled' : '', name: p.name, path: p.path, rev: p.rev };
}

let lastPushAt = -Infinity;
let lastLiveLv = -1;
let lastLiveAt = -Infinity;

function pushNow(perf = performance.now()): void {
  lastPushAt = perf;
  const playing = useTransport.getState().playing;
  let busy: { kind: string; sinceMs: number } | null = null;
  try { busy = hooks.busy(); } catch { busy = null; }
  let live: ReturnType<NonNullable<typeof hooks.liveState>> | null = null;
  if (hooks.liveState && backupRoleNow().role === 'live') { try { live = hooks.liveState(); } catch { live = null; } }
  let str = false;
  try { str = lazy.routingStreaming ? lazy.routingStreaming(playing) : false; } catch { str = false; }
  emitBackup({
    kind: 'push', pageMonoSec: monoAt(perf), hz: pageHz(perf), bz: busy?.kind ?? '', bzs: busy ? Math.max(0, Math.round(perf - busy.sinceMs)) : 0,
    pl: playing, str, midiHeld: takeHeldCounts().midi, tp: pageTransport(perf), lv: live?.lv ?? Math.max(0, lastLiveLv), show: pageShow(),
  });
  // the LIVE page's live state rides its own message: on a change (at most at the push's rate) and every second
  if (live && (live.lv !== lastLiveLv || perf - lastLiveAt >= 1000)) {
    lastLiveLv = live.lv;
    lastLiveAt = perf;
    emitBackup({ kind: 'live', lv: live.lv, state: live });
  }
}

/** tick.ts's hook (backupHooks.pushFrame): the push at 20 Hz. */
function pushFrame(perf: number): void {
  if (!started || !backupOn()) return;
  if (perf - lastPushAt >= BACKUP_PUSH_MS - 4) pushNow(perf);
}

// ---------- the native functions Settings calls (P4) ----------

const OLDER_HOST: BackupRefusal = { ok: false, code: 'not-built', error: 'This StruKture host has no BACKUP — it is an older build; update StruKture.' };
const can = (name: BackupNativeFunction): boolean => isNative() && hasNativeFunction(name);

async function callStatus(name: BackupNativeFunction, args: unknown[]): Promise<BackupStatusAnswer> {
  if (!can(name)) return OLDER_HOST;
  try {
    const r = await invoke<BackupStatusAnswer>(name, args);
    if (isStatus(r)) applyStatus(r);
    return r ?? OLDER_HOST;
  } catch (e) { return { ok: false, code: 'call', error: e instanceof Error ? e.message : String(e) }; }
}

/** Settings › BACKUP: change this computer's BACKUP (only the keys given). */
export function backupConfigure(patch: BackupConfigurePatch): Promise<BackupStatusAnswer> { return callStatus('backupConfigure', [patch]); }

/** a Web MIDI byte this recent makes the page one that sends (ms) */
const PAGE_SENDING_MIDI_MS = 2000;

/**
 * BACKUP switched on (the patch's `pageSending`): does this page send the show itself — playing, a Web MIDI byte in the
 * last 2 s, or its LTC's HOLD frame sounding through an open exit? Native's own test sees only OSC, DMX and its timecode
 * outputs; with this it keeps a computer whose show is music, MIDI or page LTC LIVE (nothing held).
 */
export function pageSendingNow(nowPerf = performance.now()): boolean {
  if (useTransport.getState().playing || nowPerf - lastMidiSentAt() <= PAGE_SENDING_MIDI_MS) return true;
  const ltc = timecodeOutputState();
  return ltc.on && ltc.holding && !outputsHeld('audio');
}
/** ↻ NEW TOKEN (after its two clicks). */
export function backupNewToken(): Promise<BackupStatusAnswer> { return callStatus('backupNewToken', []); }
/** SET TOKEN: the text as typed (the host normalises it; never applied half typed). */
export function backupSetToken(text: string): Promise<BackupStatusAnswer> { return callStatus('backupSetToken', [text]); }

/** TAKE OVER / RECLAIM (after its two clicks); `force` is the ANYWAY form. The model can never call it. */
export async function backupTakeOver(force: boolean, problem = ''): Promise<BackupTakeOverAnswer> {
  if (!can('backupTakeOver')) return { ok: false, code: 'not-built', reason: OLDER_HOST.error };
  try {
    // `problem`: the ANYWAY form's code, which the host's `forced` event carries to the LOG
    const r = await invoke<BackupTakeOverAnswer>('backupTakeOver', [problem ? { force, problem } : { force }]);
    void refreshBackupStatus();
    return r ?? { ok: false, code: 'no-answer', reason: 'the host did not answer' };
  } catch (e) { return { ok: false, code: 'call', reason: e instanceof Error ? e.message : String(e) }; }
}

/** This computer's adapters with Windows' network category. */
export async function backupInterfaces(): Promise<BackupInterface[]> {
  if (!can('backupInterfaces')) return [];
  try { const r = await invoke<BackupInterface[]>('backupInterfaces', []); return Array.isArray(r) ? r : []; } catch { return []; }
}

/** The file route url of a file under <home>\Backup\ (to read a mirror file while visible). */
export async function backupServe(path: string): Promise<BackupServeAnswer> {
  if (!can('backupServe')) return { ok: false, error: OLDER_HOST.error };
  try { return (await invoke<BackupServeAnswer>('backupServe', [path])) ?? { ok: false }; } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

// ---------- start ----------

let unsubs: (() => void)[] = [];
let pushTimer: ReturnType<typeof setInterval> | null = null;

function stopBackup(): void {
  if (!started) return;
  started = false;
  if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
  if (pushTimer) { clearInterval(pushTimer); pushTimer = null; }
  if (handoverTimer) { clearTimeout(handoverTimer); handoverTimer = null; }
  for (const u of unsubs) u();
  unsubs = [];
  for (const s of partStops) { try { s(); } catch { /* the rest stop */ } }
  partStops = [];
  partsStarted = false;
  hooks.frame = null;
  hooks.pushFrame = null;
  setMonoMap(null);
  setRoleStepSink(null);
  setTransportOwner('local', 'stop');
  window.__STRUKTURE_BACKUP_IN__ = (m: unknown) => { (window.__STRUKTURE_BACKUP_Q__ ??= []).push(m); };
}

/**
 * App.tsx, right after bootReady (before the project boots): install the inbox and drain what waited, hand the gate its
 * clock map, hook the frame and the push, report the versions, follow this computer's machine keys (the overlay's
 * capture), ask the status once (X1: a page that reloads under a LIVE host learns its role and holds at once) and, while
 * BACKUP is on, poll and start the parts. Returns the stop.
 */
export function startBackup(): () => void {
  if (started) return stopBackup;
  if (!isNative()) return () => undefined;
  started = true;
  stepsAt = 'live';
  stoodBy = false;
  setMonoMap(monoAt);
  setRoleStepSink({
    failed: (step, err, c) => log('warn', 'backup', `BACKUP — the ${step} step of becoming ${c.role === 'standby' ? 'STANDBY' : c.role === 'off' ? 'BACKUP off' : 'LIVE'} failed (${err instanceof Error ? err.message : String(err)}); the other steps ran`),
    done: (c) => { if (c.role !== 'off') emitBackup({ kind: 'step', step: c.role === 'standby' ? 'demoted' : 'live', atMono: monoAt(performance.now()) }); },
  });
  hooks.frame = (p: number) => { noteFrame(p); hooks.followerFrame?.(p); };
  hooks.pushFrame = pushFrame;
  // the core's own owner step, first in its slot: the flag alone, so a STANDBY never drives the transport whatever a
  // part's step does (P1's step after it snaps a nudged rate and hands DECK SYNC / TC FOLLOW over)
  unsubs.push(registerRoleStep('owner', (c) => { setTransportOwner(c.role === 'standby' ? 'mirror' : 'local', c.cause); }));
  installInbox();
  const boot = window.__STRUKTURE_BACKUP_BOOT__;
  patchBackup({ native: hasNativeFunction('backupStatus'), ...(boot?.enabled ? { enabled: true, role: 'boot' as const, designation: boot.designation ?? 'MAIN', holds: { ...pageHolds() } } : {}) });
  void loadLazy().then(() => { if (started) sendVersions(); });
  // the machine-key overlay follows this computer's own device changes whenever the app runs, BACKUP on or off (a device
  // picked while it is off is this computer's; the defaults of a boot with no show open never are) — after the lazy
  // loads, one module load at a time
  void loadLazy().then(() => import('./backupOverlay')).then((m) => { if (started) unsubs.push(m.startOverlayCapture()); }).catch(() => undefined);
  if (boot?.enabled) onEnabled();
  void refreshBackupStatus().finally(schedulePoll);
  unsubs.push(usePrefs.subscribe((s, p) => { if (s.home !== p.home && started) sendVersions(); }));
  // a play or a stop goes at once, not at the next frame
  unsubs.push(useTransport.subscribe((s, p) => { if (s.playing !== p.playing && started && backupOn()) pushNow(); }));
  pushTimer = setInterval(() => { if (started && backupOn() && performance.now() - lastPushAt > 120) pushNow(); }, BACKUP_PUSH_MS);
  return stopBackup;
}

/** Tests: everything back to before the start. */
export function resetBackupNativeForTest(): void {
  stopBackup();
  samples = []; offsetMs = null; lastDeliveryAt = -Infinity;
  resetSeqs(); lastEventSeq = 0;
  stepsAt = 'live'; stoodBy = false; partsReady = Promise.resolve();
  versionsSent = false; inFlight = null; settingsOpen = 0; pollDue = 0;
  lastPushAt = -Infinity; lastLiveLv = -1; lastLiveAt = -Infinity; nextId = ''; nextAt = -Infinity;
  handoverEpoch = -1; handoverRan = null; hostHolds = null;
}

/** Tests: the parts have started and registered their steps. */
export function backupPartsReady(): Promise<void> { return partsReady; }
