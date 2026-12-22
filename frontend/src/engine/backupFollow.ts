/**
 * BACKUP STRUKTURE [0.43.0] — the follower's driver (§2.4) and the role steps that hand the followers over (§2.12).
 *
 * - The follower: backupHooks.followerFrame (tick.ts calls it first each frame) builds the target from the latest inbox
 *   `tp` — the LIVE computer's transport, its stamp mapped from native mono to page perf through the clock map — and
 *   runs mirrorFollowTick inside asTransportMirror every 40 ms while this computer stands by (the owner is 'mirror'). Its
 *   song switches run in suppressDirty (X5: a copied switch is no edit). It publishes {locked, errMs} to the store.
 * - The steps. Demote: `audio` silences both exits (STANDBY AUDIO SILENT), `owner` hands the transport over — it keeps
 *   playing — and `follower` starts. Promote (and BACKUP off, X6): `owner` snaps a nudge back to the LIVE computer's
 *   rate (continuous, no seek), takes the transport back and finishes a switch the LIVE computer died in; `follower`
 *   stops; `decksync` adopts DECK SYNC's FOLLOW and holds it while this computer joins the players; `tcfollow` puts each
 *   chasing TC engine to its 2 s proof; `audio` opens the exits as the holds allow (a page that lags sends less, never
 *   more). Only a takeover adopts anything — LIVE after the host said STANDBY (RoleChange.stoodBy): a computer that was
 *   LIVE already, one that only booted or stood ambiguous before going LIVE, one that takes its show back after a
 *   hand-over failed (cause handoverFailed), and BACKUP switched off keep their own followers.
 */
import { activateSong, loadSongAudio } from './songs';
import {
  asTransportMirror, hasAudio, heardPosAt, now, pause, play, rate, seekTo, setRateLive, setRateV, setStandbyAudioGain, setTransportOwner,
  transportOwner, useTransport,
} from './clock';
import { E } from './state';
import { suppressDirty } from './projectStore';
import { fillerRunning, stopFiller } from './fillers';
import { useApp } from '@/store/app';
import { log, logOnce } from '@/log/log';
import { outputsHeld } from './backupGate';
import { hooks, onInbox, registerRoleStep, type RoleChange } from './backupHooks';
import { perfAt } from './backupNative';
import { backupHost, setBackupFollower, useBackup } from './backupStore';
import { expectedPos, mirrorFollowTick, newMirrorMem, type MirrorIo, type MirrorMem, type MirrorTarget } from './mirrorFollow';
import { adoptDeckFollow } from './deckSync';
import { adoptTcFollow, noteGeneratorTakeover } from './timecode';
import type { BackupLiveState, InboxTp } from './backupProtocol';

/** the follower's poll (ms): about DECK SYNC's while a deck plays — each `tp` arrives every 50 ms */
export const FOLLOW_EVERY_MS = 40;
/** a `tp` whose reading is older than this (ms, on this page's clock) is stale even before the watch says so */
export const TP_STALE_MS = 1000;
/** a takeover plays a song it finishes loading only on a reading of the LIVE computer's transport this recent (ms) */
export const TP_PLAY_AFTER_MS = 10000;
/** the watch states that make the LIVE computer's transport stale: it is not heard on time */
const STALE_WATCH: ReadonlySet<string> = new Set(['late', 'quiet', 'due', 'vetoed', 'unarmed']);

/**
 * The follower's target from the latest `tp` (null without one): stale when the watch says late or worse, when its stamp
 * cannot be mapped yet, or when it is older than TP_STALE_MS; the show lost when the watch's cause says so.
 */
export function mirrorTargetOf(tp: InboxTp | null, o: { watch: string; cause: string; stampPerfMs: number | null; nowMs: number }): MirrorTarget | null {
  if (!tp) return null;
  const stamp = o.stampPerfMs;
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  return {
    stale: STALE_WATCH.has(o.watch) || stamp === null || o.nowMs - stamp > TP_STALE_MS,
    showLost: o.cause === 'showLost',
    playing: tp.pl === 1, songId: tp.s || '', switching: tp.sw || '', nextSongId: tp.nx || '',
    pos: Math.max(0, num(tp.p, 0)), holdSec: Math.max(0, num(tp.h, 0)), rate: num(tp.r, 1) > 0 ? num(tp.r, 1) : 1, rateV: num(tp.rv, 100),
    loop: { on: tp.lo === 1, a: tp.la ?? null, b: tp.lb ?? null }, stampPerfMs: stamp ?? o.nowMs,
  };
}

let mem: MirrorMem = newMirrorMem();
let following = false;
let lastTp: InboxTp | null = null;
let lastLive: BackupLiveState | null = null;
let artnetTc = '';
let lastRunAt = -Infinity;
/** set by the promote's owner step: this computer stood by as a STANDBY until now (only then are the LIVE computer's followers adopted) */
let fromStandby = false;

/** the follower's song switch on its way (a takeover in the middle of it waits for it rather than starting another) */
let switching: { id: string; done: Promise<void> } | null = null;

/** a copied song switch: the follower's own (no refusal), and no edit of the show (X5) */
function activateMirrored(i: number): Promise<void> {
  const id = useApp.getState().songs[i]?.id ?? '';
  const done = suppressDirty(() => activateSong(i, { mirror: true })).catch(() => undefined)
    .finally(() => { if (switching?.done === done) switching = null; });
  switching = { id, done };
  return done;
}

function mirrorIo(perf: number): MirrorIo {
  const app = useApp.getState();
  const tr = useTransport.getState();
  const indexOf = (id: string) => useApp.getState().songs.findIndex((s) => s.id === id);
  return {
    nowMs: perf, activeSongId: E.songId ?? null, ready: app.ready, playing: tr.playing, pos: now(),
    // the music as this computer's speakers would play it (the silent clock has no output: its playhead)
    heardAt: (p) => (tr.playing && hasAudio() ? heardPosAt(p) : now()),
    rate: rate(), rateV: tr.rateV, loop: { on: tr.loopOn, a: tr.loopA, b: tr.loopB },
    indexOf,
    activate: (i) => { void activateMirrored(i); },
    prefetch: (id) => { const i = indexOf(id); if (i >= 0) void loadSongAudio(i).catch(() => false); },
    seek: seekTo, play, pause, setRateLive, setRateV,
    setLoop: (l) => useTransport.setState({ loopOn: l.on, loopA: l.a, loopB: l.b }),
    ...(fillerRunning() ? { stopFiller: () => { void suppressDirty(() => stopFiller('it stopped on the LIVE computer')); } } : {}),
  };
}

/** One poll of the follower (tick.ts, first each frame, through backupHooks.followerFrame): every 40 ms while standing by. */
function followerFrame(perf: number): void {
  if (!following || transportOwner() !== 'mirror') return;
  if (perf - lastRunAt < FOLLOW_EVERY_MS) return;
  lastRunAt = perf;
  const v = useBackup.getState();
  const t = mirrorTargetOf(lastTp, { watch: v.watch, cause: v.cause, stampPerfMs: lastTp ? perfAt(lastTp.atMono) : null, nowMs: perf });
  try {
    asTransportMirror(() => mirrorFollowTick(t, mirrorIo(perf), mem));
  } catch (e) {
    logOnce('warn', 'backup', 'follower', `BACKUP — following the LIVE computer's transport failed (${e instanceof Error ? e.message : String(e)}); it runs on as it is`);
  }
  setBackupFollower({ locked: mem.locked, errMs: mem.errMs });
}

// ---------- the role steps ----------

function ownerStep(c: RoleChange): void {
  if (c.role === 'standby') { setTransportOwner('mirror', c.cause); return; }
  // a takeover: LIVE after the host said STANDBY — never a boot or ambiguous hold that went LIVE, never BACKUP off, and
  // never the show taken back after a hand-over failed (the other computer never went LIVE: nothing of it to adopt)
  fromStandby = following && c.role === 'live' && !!c.stoodBy && c.cause !== 'handoverFailed';
  // the LIVE computer's own rate: a nudge in progress snaps back (continuous — no seek, no journal jump)
  if (mem.nudged) { asTransportMirror(() => setRateLive(mem.mainRate)); mem.nudged = false; }
  setTransportOwner('local', c.cause);
  if (!fromStandby) return;
  noteGeneratorTakeover();
  // the LIVE computer died switching songs: finish that switch — its pause at 0 stays, it plays only if the LIVE computer
  // played (an adopted DECK SYNC or TC FOLLOW starts it by itself). Or this computer had not caught up with its song yet
  // (took over before the song was ready here): it plays once decoded, where the LIVE computer's would be by then. Not
  // awaited: the outputs' steps must not wait on a decode
  const tp = lastTp;
  const want = tp ? tp.sw || tp.s : '';
  if (!tp || !want || E.songId === want) return;
  const i = useApp.getState().songs.findIndex((s) => s.id === want);
  if (i < 0) return;
  const stamp = perfAt(tp.atMono);
  // what the LIVE computer said is only as good as it is recent: an old reading (a TAKE OVER long after it went quiet)
  // finishes the switch and starts nothing
  const recent = stamp !== null && performance.now() - stamp <= TP_PLAY_AFTER_MS;
  const run = !tp.sw && tp.pl === 1 && recent ? mirrorTargetOf(tp, { watch: 'ok', cause: '', stampPerfMs: stamp, nowMs: performance.now() }) : null;
  const playAfter = tp.pl === 1 && recent;
  const lead = mem.lead;
  // the follower's own switch to it already on its way: its end; else the switch, this computer's own now (no suppressDirty)
  const done = switching?.id === want ? switching.done : activateSong(i, { mirror: true }).catch(() => undefined);
  void done.then(() => {
    if (!playAfter || transportOwner() !== 'local' || E.songId !== want || useTransport.getState().playing) return;
    if (run) {
      const at = expectedPos(run, performance.now()) + lead * run.rate;
      if (at >= useTransport.getState().dur - 0.05) return;        // the song would be over by now
      seekTo(at);
    }
    play();
  });
}

function followerStep(c: RoleChange): void {
  if (c.role === 'standby') {
    // a fresh follower; the seek-to-heard lead is this computer's own and is kept
    const lead = mem.lead;
    mem = newMirrorMem();
    mem.lead = lead;
    lastRunAt = -Infinity;
    following = true;
    return;
  }
  following = false;
  setBackupFollower({ locked: false, errMs: null });
}

function deckSyncStep(c: RoleChange): void {
  if (c.role === 'standby' || !fromStandby) return;
  const d = lastLive?.deck;
  if (!d || !d.engaged) return;
  if (adoptDeckFollow(d) === 'held') log('info', 'backup', `BACKUP — DECK SYNC holds FOLLOW until player ${d.player} is heard again (joining the players, about 4 s)`);
}

function tcFollowStep(c: RoleChange): void {
  if (c.role === 'standby' || !fromStandby) return;
  adoptTcFollow({
    live: lastLive?.tc ?? [],
    artnetTc: () => artnetTc || useBackup.getState().status?.witness?.artnetTc || '',
    said: (slot, why) => {
      const host = backupHost(useBackup.getState());
      const eng = `ENG ${slot + 1}`;
      if (why === 'adopted') log('info', 'backup', `BACKUP — ${eng} goes on following its timecode on this computer`);
      else if (why === 'peer') log('warn', 'backup', `BACKUP — ${eng} stops following: it followed ${host}'s own timecode`);
      else if (why === 'self') log('warn', 'backup', `BACKUP — ${eng} stops following: it hears this computer's own timecode`);
      else log('warn', 'backup', `BACKUP — ${eng} stops following: its timecode stopped when ${host} did — the transport runs on; switch FOLLOW off and on (TIMECODE) to chase again`);
    },
  });
}

function audioStep(c: RoleChange): void {
  if (c.role === 'standby') {
    // STANDBY AUDIO LIVE (a hardware A/B switch) keeps both exits open; SILENT closes them now, whatever the holds say yet
    const standbyAudio = useBackup.getState().status?.standbyAudio ?? window.__STRUKTURE_BACKUP_BOOT__?.standbyAudio ?? 'silent';
    if (standbyAudio !== 'live') setStandbyAudioGain(false, 10);
    return;
  }
  // native unmuted the window first; the exits open as far as the page's holds allow (a lagging page opens them on the holds)
  setStandbyAudioGain(!outputsHeld('audio'), 10);
}

/** Start the follower and register its role steps (backupNative calls it once BACKUP is on). Returns the stop. */
export function startBackupFollow(): () => void {
  const stops: (() => void)[] = [
    onInbox('tp', (m) => { lastTp = m; }),
    onInbox('live', (m) => { if (m.state) lastLive = m.state; }),
    onInbox('beat', (m) => { artnetTc = typeof m.artnetTc === 'string' ? m.artnetTc : ''; }),
    registerRoleStep('owner', ownerStep),
    registerRoleStep('follower', followerStep),
    registerRoleStep('decksync', deckSyncStep),
    registerRoleStep('tcfollow', tcFollowStep),
    registerRoleStep('audio', audioStep),
  ];
  hooks.followerFrame = followerFrame;
  return () => {
    for (const s of stops) s();
    if (hooks.followerFrame === followerFrame) hooks.followerFrame = null;
    following = false;
    fromStandby = false;
    switching = null;
    lastTp = null;
    lastLive = null;
    artnetTc = '';
    setBackupFollower({ locked: false, errMs: null });
  };
}
