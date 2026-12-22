/**
 * BACKUP STRUKTURE [0.43.0] — the STANDBY's transport follower, pure (§2.4, the deckFollowTick shape): from the LIVE
 * computer's heard position (the heartbeat's `tp`, through the clock map) it activates the song, parks, starts, nudges
 * the rate within ±0.3 % and re-seeks past 40 ms under the jump cause 'mirror'. It freewheels on stale data and never
 * seeks on it. TEMPO is followed by the rate alone (X4: setRateLive, no setRateV — the clock has one rate, TEMPO × the
 * DJ's pitch, and a TEMPO restart would fight the nudge).
 *
 * The positions compared are the HEARD ones on both sides: the LIVE computer's music as its speakers play it, and this
 * computer's as its own would. A seek leads by the learned seek-to-heard latency, as DECK SYNC's does.
 *
 * Pure: backupFollow.ts builds the target and the io (clock.ts, songs.ts) and runs it inside asTransportMirror.
 */

export interface MirrorTarget {
  stale: boolean; showLost: boolean; playing: boolean; songId: string; switching: string;
  nextSongId: string; pos: number; holdSec: number; rate: number; rateV: number;
  loop: { on: boolean; a: number | null; b: number | null }; stampPerfMs: number;
}
export interface MirrorIo {
  nowMs: number; activeSongId: string | null; ready: boolean; playing: boolean; pos: number;
  heardAt(perfMs: number): number; rate: number; rateV: number; indexOf(songId: string): number;
  activate(i: number): void; prefetch(songId: string): void; seek(t: number): void; play(): void; pause(): void;
  setRateLive(r: number): void; setRateV(v: number): void; setLoop(l: MirrorTarget['loop']): void;
  /** this computer's loop as it stands (the tick copies the LIVE computer's only when they differ); absent: copied every tick */
  loop?: MirrorTarget['loop'];
  /** stops the FILLER that runs here; absent while none does — a song is never stopped by it [0.64.0] */
  stopFiller?(): void;
}
export interface MirrorMem {
  activating: string; activatingAtMs: number; lead: number; driftPolls: number; seekAtMs: number;
  prefetched: string; mainRate: number; nudged: boolean; locked: boolean; errMs: number;
}
export type MirrorAction = 'idle' | 'freewheel' | 'activate' | 'wait' | 'park' | 'start' | 'nudge' | 'seek';

export const MIRROR_SEEK_SEC = 0.04, MIRROR_SEEK_COOLDOWN_MS = 500, MIRROR_DRIFT_POLLS = 2, MIRROR_ACTIVATE_RETRY_MS = 4000;
/** the nudge: 2 × the error, at most ±0.3 % (clock.ts tcDriftAction's rule, kept here so this file stays pure) */
export const MIRROR_NUDGE_MAX = 0.003;
/** a rate this close to the one wanted is left alone (DECK SYNC's pitch step): each change cuts a segment and re-anchors LTC */
export const MIRROR_RATE_EPS = 0.0005;
/**
 * the learned seek lead is bounded (s), as DECK SYNC's is. Only what remains 1.5 s after this follower's own seek is the
 * rig's seek-to-heard latency: the first correction of a session measures the two computers apart, one soon after a
 * seek the seek itself — neither is learned
 */
export const MIRROR_LEAD_MAX = 0.25;
const SETTLE_MS = 1500;
const NEVER = -1e9;

export function newMirrorMem(): MirrorMem {
  return { activating: '', activatingAtMs: 0, lead: 0, driftPolls: 0, seekAtMs: NEVER, prefetched: '', mainRate: 1, nudged: false, locked: false, errMs: NaN };
}

/** Where the LIVE computer is heard at `nowMs`: its position run on past the hold at its rate, wrapped in its loop. */
export function expectedPos(t: MirrorTarget, nowMs: number): number {
  let p = t.pos;
  if (t.playing) p += Math.max(0, (nowMs - t.stampPerfMs) / 1000 - t.holdSec) * t.rate;
  const { on, a, b } = t.loop;
  if (on && a != null && b != null && b > a && t.pos < b && p >= b) p = a + ((p - a) % (b - a));
  return Math.max(0, p);
}

const sameLoop = (x: MirrorTarget['loop'], y: MirrorTarget['loop']): boolean => x.on === y.on && x.a === y.a && x.b === y.b;

/**
 * One poll of the follower. Rules, in order:
 *  1. no target, a stale one (the watch says late or worse) or the LIVE computer's show lost → freewheel: no seek, no
 *     play / pause; a nudge in progress snaps back to the LIVE computer's rate.
 *  2. the song (the one it switches to, else the one it plays) is not this computer's → activate it, once, again after
 *     4 s; a song this show does not have → wait. A switch's own pause at 0 is the switch's, never "the LIVE one stopped".
 *     The LIVE computer holds none (PANIC stopped its FILLER) → a filler running here stops too; a song stays.
 *  3. not ready (the song loads) → wait; the next song → prefetched once.
 *  4. the loop copied when it differs.
 *  5. (X4: no TEMPO rule — the rate rides in 6 to 8)
 *  6. the LIVE computer paused: pause, and park on its position when more than 40 ms off.
 *  7. it plays and this one does not: seek to where it is heard plus the lead, and play.
 *  8. both play: the heard positions compared — past 40 ms on two polls (and 500 ms after the last seek) a re-seek,
 *     learning the lead; inside it the rate nudged (2 × the error, ±0.3 %): continuous, no journal jump.
 */
export function mirrorFollowTick(t: MirrorTarget | null, io: MirrorIo, m: MirrorMem): MirrorAction {
  // 1. nothing to follow, or nothing that may be trusted: run on as it is
  if (!t || t.stale || t.showLost) {
    if (m.nudged) { io.setRateLive(m.mainRate); m.nudged = false; }
    m.locked = false;
    m.driftPolls = 0;
    return 'freewheel';
  }
  // 2. the song
  const want = t.switching || t.songId;
  if (want !== (io.activeSongId ?? '')) {
    m.locked = false;
    m.driftPolls = 0;
    m.errMs = NaN;
    if (!want && io.stopFiller) { io.stopFiller(); return 'park'; }
    const i = want ? io.indexOf(want) : -1;
    if (i < 0) return 'wait';
    if (m.activating !== want || io.nowMs - m.activatingAtMs > MIRROR_ACTIVATE_RETRY_MS) {
      m.activating = want;
      m.activatingAtMs = io.nowMs;
      io.activate(i);
    }
    return 'activate';
  }
  m.activating = '';
  // 3. loading; the next song decoded while this one plays
  if (!io.ready) { m.locked = false; m.driftPolls = 0; m.errMs = NaN; return 'wait'; }
  if (t.nextSongId && t.nextSongId !== m.prefetched) {
    m.prefetched = t.nextSongId;
    if (t.nextSongId !== io.activeSongId) io.prefetch(t.nextSongId);
  }
  // the LIVE computer switches to the song this one already holds: its pause at 0 is the switch's — wait for its play
  if (t.switching) { m.locked = false; m.driftPolls = 0; m.errMs = NaN; return 'wait'; }
  // 4. the loop
  if (!io.loop || !sameLoop(io.loop, t.loop)) io.setLoop({ ...t.loop });
  m.mainRate = t.rate;
  const exp = expectedPos(t, io.nowMs);

  // 6. the LIVE computer stands: so does this one, on its position
  if (!t.playing) {
    let acted = false;
    if (io.playing) { io.pause(); acted = true; }
    if (m.nudged || Math.abs(io.rate - t.rate) > MIRROR_RATE_EPS) { io.setRateLive(t.rate); m.nudged = false; }
    m.driftPolls = 0;
    const err = exp - io.pos;
    if (Math.abs(err) > MIRROR_SEEK_SEC) { io.seek(exp); acted = true; m.errMs = 0; } else m.errMs = err * 1000;
    m.locked = true;
    return acted ? 'park' : 'idle';
  }

  // 7. it plays, this one stands: start where it is heard, ahead by the learned lead
  if (!io.playing) {
    if (m.nudged || Math.abs(io.rate - t.rate) > MIRROR_RATE_EPS) { io.setRateLive(t.rate); m.nudged = false; }
    io.seek(exp + m.lead * t.rate);
    io.play();
    m.seekAtMs = io.nowMs;
    m.driftPolls = 0;
    m.locked = false;
    m.errMs = NaN;
    return 'start';
  }

  // 8. both play: the heard positions compared
  const err = exp - io.heardAt(io.nowMs);
  m.errMs = err * 1000;
  if (Math.abs(err) > MIRROR_SEEK_SEC) {
    m.locked = false;
    m.driftPolls++;
    if (m.driftPolls < MIRROR_DRIFT_POLLS || io.nowMs - m.seekAtMs <= MIRROR_SEEK_COOLDOWN_MS) return 'idle';
    // a small residual is this rig's seek-to-heard latency: learned into the lead; a large one is a jump: just seek
    const settled = m.seekAtMs > NEVER && io.nowMs - m.seekAtMs > SETTLE_MS;
    if (settled && Math.abs(err) < MIRROR_LEAD_MAX * 2) m.lead = Math.max(-MIRROR_LEAD_MAX, Math.min(MIRROR_LEAD_MAX, m.lead + 0.5 * err));
    if (m.nudged || Math.abs(io.rate - t.rate) > MIRROR_RATE_EPS) { io.setRateLive(t.rate); m.nudged = false; }
    io.seek(exp + m.lead * t.rate);
    m.seekAtMs = io.nowMs;
    m.driftPolls = 0;
    return 'seek';
  }
  m.driftPolls = 0;
  m.locked = true;
  const r = t.rate * (1 + Math.max(-MIRROR_NUDGE_MAX, Math.min(MIRROR_NUDGE_MAX, err * 2)));
  const change = Math.abs(io.rate - r) > MIRROR_RATE_EPS;
  if (change) io.setRateLive(r);
  const playsAt = change ? r : io.rate;
  // a nudge in progress: this computer plays off the LIVE computer's rate (a takeover snaps it back)
  m.nudged = Math.abs(playsAt - t.rate) > 1e-9;
  return 'nudge';
}
