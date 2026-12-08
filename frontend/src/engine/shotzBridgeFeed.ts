/**
 * The page's pusher to the SHOTZ BRIDGE [0.51.0]: the playhead (each change its own push, in order; a tick every 50 ms
 * that pushes on a change no store says, and a keep-alive every 200 ms playing, 1 s paused), the show notice (debounced
 * 250 ms) and whether a SHOTZ plugin is there (checked once a second). The native server builds the lines from them
 * (docs/SHOTZ_BRIDGE_PROTOCOL.md sections 9 and 10).
 *
 * The SHOTZ link starts it while the bridge runs and stops it with it, whatever the UNREAL BRIDGE does: this module has its
 * own state (its clock map, its last push) and imports nothing of the Unreal feed. Every call into the host is gated with
 * hasNativeFunction.
 *
 * Two things differ from the Unreal feed on purpose:
 *  - pushes are never merged across actions: each change's snapshot (with its own reading time) is queued in order and
 *    sent one invoke at a time, the next once the one before completed; only a waiting tick is replaced by a newer tick
 *    (a pause and a play made during one round trip reach the native side as two pushes);
 *  - a switch whose song never loads keeps the switch hold: `switching` stays true and `incoming` names that song with
 *    `failed`, until the next switch or activation — StruKture's clock then holds the new song's audio while its engine
 *    keeps the old song, so naming the engine's song would pair the old song's id and sha256 with the new song's audio.
 *
 * While StruKture hides its web view (a page load, a reload, a page error) no native call completes, so the queue stops
 * after the call in flight: by design, SHOTZ holds on pushAgeMs and the native side marks the playhead stale.
 */
import { hasNativeFunction, invoke, isNative } from '@/bridge/juce';
import { hasAudio, heardFollowAt, useTransport } from './clock';
import { E, onActiveSong } from './state';
import { useApp, type Song } from '@/store/app';
import { addDirtyListener, useProject } from './projectStore';
import { useSettings } from '@/settings/settings';
import { songSwitchingIn, songSwitchNotTaken, transportReading } from './transportReading';
import { analyzerPlugin } from './analyzers';
import { fpsRational, tcFps, tcToSec } from '@/time/smpte';
import { log } from '@/log/log';
import {
  SHOTZ_CLOCK_MAP_MS, SHOTZ_CLOCK_MAX_RTT_MS, SHOTZ_INFO_CHECK_MS, SHOTZ_KEEPALIVE_PAUSED_MS, SHOTZ_KEEPALIVE_PLAYING_MS, SHOTZ_MAX_QUEUED_CHANGES,
  SHOTZ_SHOW_DEBOUNCE_MS, SHOTZ_SHOW_MAX_SONGS, SHOTZ_TICK_MS,
  type ShotzCause, type ShotzIncomingRef, type ShotzInfoPush, type ShotzShowPush, type ShotzSongRef, type ShotzTransportPush,
} from './shotzBridgeProtocol';

const can = (name: string): boolean => isNative() && hasNativeFunction(name);

// ---------- the clock map: the page's performance.now() on StruKture's steady clock ----------

let clockSamples: { rtt: number; offset: number }[] = [];
/** StruKture's mono seconds − performance.now() / 1000, from the ping with the smallest round trip of the last six */
let clockOffset: number | null = null;

async function mapClock(): Promise<void> {
  if (!can('shotzBridgeClock')) return;
  const a = performance.now();
  let r: { monoSec?: unknown } | null;
  try { r = await invoke<{ monoSec?: unknown }>('shotzBridgeClock', [a]); } catch { return; }
  const b = performance.now();
  const mono = Number(r?.monoSec);
  if (stopped || !Number.isFinite(mono) || b - a > SHOTZ_CLOCK_MAX_RTT_MS) return;
  clockSamples = [...clockSamples, { rtt: b - a, offset: mono - (a + b) / 2000 }].slice(-6);
  clockOffset = clockSamples.reduce((m, s) => (s.rtt < m.rtt ? s : m)).offset;
}

// ---------- the output latency (info.outputLatencyMs) ----------

let latency: { at: number; ms: number }[] = [];
let latencyMs: number | null = null;

/** While playing with audio and the segment heard: the engine position minus the heard one, ÷ rate, over the last second. */
function sampleLatency(at: number): void {
  const r = transportReading(at);
  if (!r.playing || !hasAudio() || heardFollowAt(at).holdSec > 0 || !(r.rate > 0)) return;
  latency.push({ at, ms: ((r.positionSec - r.heardSec) / r.rate) * 1000 });
  latency = latency.filter((s) => at - s.at <= 1000);
  latencyMs = latency.reduce((sum, s) => sum + s.ms, 0) / latency.length;
}

// ---------- the playhead ----------

let stopped = true;
let feedId = '';
let pushSeq = 0;
/** the changes not sent yet, in order (each its own push) */
let queue: ShotzTransportPush[] = [];
/** the latest tick waiting for its turn (after every queued change) */
let tickWaiting: ShotzTransportPush | null = null;
let inFlight = false;
/** the last push built, and when (performance.now ms): the switch hold and the tick's own change checks start from it */
let last: ShotzTransportPush | null = null;
let lastAt = 0;
/** the push last sent, and when */
let sentAt = 0;
/** the weightiest cause of the changes the running call made: they go as one push once it is done */
let soon: ShotzCause | null = null;
let overflowSaid = false;
let failedSaid: string | null = null;

const RANK: ShotzCause[] = ['tick', 'scrub', 'play', 'pause', 'rate', 'loop', 'song', 'seek', 'start'];

function songRef(id: string | null): ShotzSongRef | null {
  if (!id) return null;
  // the set list as SHOTZ has it: no FILLER [0.58.0] in it, and while one runs no song plays
  const all = useApp.getState().songs;
  if (all.some((x) => x.id === id && x.filler)) return null;
  const songs = all.filter((x) => !x.filler);
  const i = songs.findIndex((x) => x.id === id);
  if (i < 0) return { id, name: '', sha256: null, setIndex: 0 };
  const s = songs[i];
  return { id: s.id, name: s.name, sha256: s.fingerprint?.sha256 || null, setIndex: i + 1 };
}
function incomingRef(id: string, failed: boolean): ShotzIncomingRef {
  const s = useApp.getState().songs.find((x) => x.id === id);
  return { id, name: s?.name ?? '', sha256: s?.fingerprint?.sha256 || null, failed };
}
const songNamed = (id: string): string => useApp.getState().songs.find((s) => s.id === id)?.name || id;

/** where the last push puts the playhead at `at` (performance.now ms): held for its holdSec, then running */
function expectedAt(p: ShotzTransportPush, at: number): number {
  return p.positionSec + Math.max(0, (at - lastAt) / 1000 - (p.holdSec ?? 0)) * p.rate;
}

/**
 * The playhead push for this instant (pushSeq is given as it is sent). Playing, the position is the heard one
 * (heardFollowAt), with `holdSec` while the target is not heard yet. While a song switch is under way — and after one
 * whose song never loaded, until the next switch or activation — it is the last push held: its song, paused where it
 * had got to, with `incoming` naming the song coming in.
 */
export function shotzTransportState(cause: ShotzCause): ShotzTransportPush {
  const r = transportReading();
  const mono = clockOffset !== null ? { pageMonoSec: r.perfMs / 1000 + clockOffset } : {};
  const notTaken = songSwitchNotTaken();
  const switchingIn = songSwitchingIn();
  const incomingId = switchingIn ?? notTaken;
  if (incomingId) {
    const h = last;
    let p = h?.positionSec ?? 0;
    if (h && h.playing) {
      p = expectedAt(h, r.perfMs);
      if (h.loopEnabled && h.loopEndSec > h.loopStartSec && h.positionSec < h.loopEndSec && p >= h.loopEndSec) p = h.loopStartSec + ((p - h.loopStartSec) % (h.loopEndSec - h.loopStartSec));
      p = Math.max(0, h.durationSec > 0 ? Math.min(h.durationSec, p) : p);
    }
    return {
      pushSeq: 0, feedId, positionSec: p, playing: false, rate: h?.rate ?? r.rate, rateV: h?.rateV ?? r.rateV, durationSec: h?.durationSec ?? 0,
      loopEnabled: h?.loopEnabled ?? false, loopStartSec: h?.loopStartSec ?? 0, loopEndSec: h?.loopEndSec ?? 0,
      // the song held is the one SHOTZ heard before the switch: never the engine's song after one that did not load
      song: h?.song && h.song.id !== incomingId ? h.song : null,
      incoming: incomingRef(incomingId, !switchingIn && notTaken === incomingId), switching: true,
      ...mono, pageWallMs: Math.round(r.wallSec * 1000), outputLatencyMs: latencyMs, cause,
    };
  }
  const heard = r.playing ? heardFollowAt(r.perfMs) : { pos: r.positionSec, holdSec: 0 };
  return {
    pushSeq: 0, feedId, positionSec: heard.pos, ...(heard.holdSec > 0 ? { holdSec: heard.holdSec } : {}), playing: r.playing, rate: r.rate, rateV: r.rateV,
    durationSec: r.durationSec, loopEnabled: !!r.loop, loopStartSec: r.loop?.a ?? 0, loopEndSec: r.loop?.b ?? r.durationSec,
    song: songRef(r.songId), incoming: null, switching: false,
    ...mono, pageWallMs: Math.round(r.wallSec * 1000), outputLatencyMs: latencyMs, cause,
  };
}

/** A switch whose song never loaded: said once (protocol 16), SHOTZ holds until another song is picked or it is activated again. */
function noteFailed(p: ShotzTransportPush): void {
  const failed = p.incoming?.failed ? p.incoming.id : null;
  if (failed && failed !== failedSaid) {
    const name = songNamed(failed);
    log('warn', 'shotz', `SHOTZ BRIDGE — “${name}” did not load: SHOTZ is told it is still loading, so it holds until another song is picked or “${name}” is activated again`);
  }
  failedSaid = failed;
}

/** Send the next push: every queued change first, in order; then the latest tick. One invoke at a time. */
function pump(): void {
  if (stopped || inFlight || !can('shotzBridgeTransport')) return;
  const next = queue.shift() ?? tickWaiting;
  if (!next) return;
  if (next === tickWaiting) tickWaiting = null;
  next.pushSeq = ++pushSeq;
  inFlight = true;
  sentAt = performance.now();
  void invoke('shotzBridgeTransport', [next]).catch(() => undefined).finally(() => { inFlight = false; pump(); });
}

/** A change: its snapshot now, after every change before it. More than 32 waiting (no call came back for a long time): the newest only. */
function queueChange(cause: ShotzCause): void {
  if (stopped) return;
  const st = shotzTransportState(cause);
  noteFailed(st);
  last = st; lastAt = performance.now();
  queue.push(st);
  tickWaiting = null;                                       // older than this change: it would only say less
  if (queue.length > SHOTZ_MAX_QUEUED_CHANGES) {
    queue = [queue[queue.length - 1]];
    if (!overflowSaid) { overflowSaid = true; log('warn', 'shotz', `SHOTZ BRIDGE — StruKture's host has not answered ${SHOTZ_MAX_QUEUED_CHANGES} playhead changes: only the newest goes (SHOTZ holds meanwhile)`); }
  }
  pump();
}

function queueTick(): void {
  const st = shotzTransportState('tick');
  noteFailed(st);
  last = st; lastAt = performance.now();
  tickWaiting = st;
  pump();
}

/**
 * The changes one call makes go as one push once the call is done (a seek is a pause and a play in one call; a TEMPO step
 * pauses and plays again; Transport › Start moves the playhead and plays) — never a paused frame between. A pause and a
 * play in one call are a seek. Two calls are two pushes.
 */
function pushSoon(cause: ShotzCause): void {
  if (soon === 'pause' && cause === 'play') cause = 'seek';
  if (soon && RANK.indexOf(soon) >= RANK.indexOf(cause)) return;
  const queued = soon !== null;
  soon = cause;
  if (!queued) queueMicrotask(() => { const c = soon; soon = null; if (c) queueChange(c); });
}

let lastSongId: string | null = null;
let lastSwitch: string | null = null;
let lastNotTaken: string | null = null;

/** another song in the engine, a switch starting or one that did not load: a song push */
function checkSong(): void {
  const sw = songSwitchingIn(), nt = songSwitchNotTaken();
  if (E.songId === lastSongId && sw === lastSwitch && nt === lastNotTaken) return;
  lastSongId = E.songId; lastSwitch = sw; lastNotTaken = nt;
  pushSoon('song');
}

/**
 * Every 50 ms: what no store change says — a song, a speed (DECK SYNC moves the rate without a TEMPO step), a scrub while
 * paused, the playing position off its extrapolation by more than 5 ms — and the keep-alive.
 */
function tick(): void {
  if (stopped) return;
  const at = performance.now();
  sampleLatency(at);
  checkSong();
  if (!last) { queueTick(); return; }
  const st = shotzTransportState('tick');
  let cause: ShotzCause | null = null;
  if ((st.song?.id ?? null) !== (last.song?.id ?? null) || (st.incoming?.id ?? null) !== (last.incoming?.id ?? null) || st.incoming?.failed !== last.incoming?.failed) cause = 'song';
  else if (st.playing !== last.playing) cause = st.playing ? 'play' : 'pause';
  else if (Math.abs(st.rate - last.rate) > 1e-6) cause = 'rate';
  else if (!st.playing && Math.abs(st.positionSec - last.positionSec) > 0.0005) cause = 'scrub';
  if (cause) { queueChange(cause); return; }
  if (st.playing && Math.abs(st.positionSec - expectedAt(last, at)) > 0.005) { queueTick(); return; }
  if (at - Math.max(sentAt, lastAt) >= (st.playing ? SHOTZ_KEEPALIVE_PLAYING_MS : SHOTZ_KEEPALIVE_PAUSED_MS)) queueTick();
}

// ---------- the show notice ----------

/** per song, for this run: its own work marked changed while it was the active song */
const songRevs = new Map<string, number>();
let showTimer: ReturnType<typeof setTimeout> | null = null;
let lastShowSent = '';

/** The show as protocol 10.2 names it (the native side adds `rev`); a set list over 500 songs is cut. */
export function shotzShowState(): ShotzShowPush {
  const p = useProject.getState();
  const set = useSettings.getState().set;
  const fps = tcFps(set.fps);
  const r = fpsRational(set.fps);
  // a FILLER [0.58.0] is no song SHOTZ can play: it is left out, and while one runs no song is active
  const all = useApp.getState().songs.filter((s) => !s.filler);
  const active = E.songId && all.some((s) => s.id === E.songId) ? E.songId : null;
  const songs = all.slice(0, SHOTZ_SHOW_MAX_SONGS).map((s: Song) => ({
    id: s.id, sha256: s.fingerprint?.sha256 || null, name: s.name.slice(0, 120), durationSec: s.dur != null && s.dur > 0 ? s.dur : null,
    tcOffset: s.tcOffset || '00:00:00:00', tcOffsetSec: tcToSec(s.tcOffset, fps.fps), rev: songRevs.get(s.id) ?? 0,
  }));
  return {
    name: p.name, path: p.path, dirty: p.dirty, savedAtMs: p.savedAt || 0,
    fps: fps.sel, fpsRational: r.fpsRational, df: r.df, tcLeadMs: Number(set.tcOutLeadMs) || 0, tcStop: set.tcHold !== false ? 'hold' : 'silent',
    active, songs, ...(all.length > SHOTZ_SHOW_MAX_SONGS ? { truncated: true as const } : {}),
  };
}

function pushShow(): void {
  if (showTimer) { clearTimeout(showTimer); showTimer = null; }
  if (stopped || !can('shotzBridgeSetShow')) return;
  const show = shotzShowState();
  const text = JSON.stringify(show);
  if (text === lastShowSent) return;
  lastShowSent = text;
  void invoke<{ ok?: boolean }>('shotzBridgeSetShow', [show]).then((r) => { if (!r?.ok && lastShowSent === text) lastShowSent = ''; }, () => { if (lastShowSent === text) lastShowSent = ''; });
}

function showSoon(): void {
  if (stopped || showTimer) return;
  showTimer = setTimeout(() => { showTimer = null; pushShow(); }, SHOTZ_SHOW_DEBOUNCE_MS);
}

// ---------- the info: is a SHOTZ plugin there ----------

let lastInfo = '';

/** The SHOTZ analyzer plugin's presence and switch, and the project's name. Nothing else of the plugin is read. */
export function shotzInfoState(): ShotzInfoPush {
  const plugin = analyzerPlugin('shotz');
  return { pluginPresent: !!plugin, pluginOn: !!plugin && plugin.enabled(), project: useProject.getState().name || 'Untitled show' };
}

function pushInfo(): void {
  if (stopped || !can('shotzBridgeSetInfo')) return;
  const info = shotzInfoState();
  const text = JSON.stringify(info);
  if (text === lastInfo) return;
  lastInfo = text;
  void invoke('shotzBridgeSetInfo', [info]).catch(() => { if (lastInfo === text) lastInfo = ''; });
}

// ---------- start and stop ----------

let stopFn: (() => void) | null = null;

/** Start pushing (idempotent: a second call returns the same stop); returns the function that stops it. */
export function startShotzFeed(): () => void {
  if (stopFn) return stopFn;
  stopped = false;
  feedId = Math.random().toString(16).slice(2, 10) + Date.now().toString(16).slice(-6);
  pushSeq = 0; queue = []; tickWaiting = null; inFlight = false; last = null; lastAt = 0; sentAt = 0; soon = null; overflowSaid = false; failedSaid = null;
  latency = []; latencyMs = null; lastShowSent = ''; lastInfo = '';
  lastSongId = E.songId; lastSwitch = songSwitchingIn(); lastNotTaken = songSwitchNotTaken();
  const unsubs = [
    useTransport.subscribe((s, p) => {
      checkSong();
      if (s.playing !== p.playing) pushSoon(s.playing ? 'play' : 'pause');
      else if (s.posRev !== p.posRev) pushSoon('seek');
      else if (s.loopOn !== p.loopOn || s.loopA !== p.loopA || s.loopB !== p.loopB) pushSoon('loop');
      else if (s.dur !== p.dur) pushSoon('song');
      else if (s.rateV !== p.rateV) pushSoon('rate');
    }),
    useApp.subscribe((s, p) => {
      if (s.activeSong !== p.activeSong || s.songs !== p.songs) { checkSong(); showSoon(); }
    }),
    useProject.subscribe((s, p) => { if (s.name !== p.name || s.path !== p.path || s.dirty !== p.dirty || s.savedAt !== p.savedAt) { showSoon(); pushInfo(); } }),
    useSettings.subscribe((s, p) => { if (s.set.fps !== p.set.fps || s.set.tcOutLeadMs !== p.set.tcOutLeadMs || s.set.tcHold !== p.set.tcHold) showSoon(); }),
    onActiveSong(() => { checkSong(); showSoon(); }),
    // a song's own work changed while it is the active song: its rev rises (a trigger for SHOTZ to read the files again)
    addDirtyListener((scope) => { if (scope === 'song' && E.songId) { songRevs.set(E.songId, (songRevs.get(E.songId) ?? 0) + 1); showSoon(); } }),
  ];
  const ticker = setInterval(tick, SHOTZ_TICK_MS);
  const clockTimer = setInterval(() => { void mapClock(); }, SHOTZ_CLOCK_MAP_MS);
  const infoTimer = setInterval(pushInfo, SHOTZ_INFO_CHECK_MS);
  void mapClock();
  pushInfo();
  pushShow();
  queueChange('start');
  const stop = () => {
    if (stopFn !== stop) return;
    stopFn = null;
    stopped = true;
    for (const u of unsubs) u();
    clearInterval(ticker); clearInterval(clockTimer); clearInterval(infoTimer);
    if (showTimer) { clearTimeout(showTimer); showTimer = null; }
    queue = []; tickWaiting = null; last = null; soon = null;
    clockSamples = []; clockOffset = null;
  };
  stopFn = stop;
  return stop;
}

/** Tests: forget the per-song revs of this run. */
export function resetShotzFeedForTest(): void {
  stopFn?.();
  songRevs.clear();
}
