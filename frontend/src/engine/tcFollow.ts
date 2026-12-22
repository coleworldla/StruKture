/**
 * TIMECODE › FOLLOW: StruKture's transport chases an incoming timecode engine
 * (MTC or Art-Net locked in the native manager). The incoming show-clock value
 * picks the song whose TC offset range contains it, activates it, and keeps the
 * playhead on the incoming time — so the apps that follow StruKture (LightAct
 * timelines per song, Resolume, d3 …) follow the house timecode through it.
 * Pure: the polling loop in timecode.ts supplies the state and the actions.
 */
import { tcFps, tcToSec } from '@/time/smpte';
import type { NativeEngineState, TcEngine } from './timecode';

/** playhead may drift this far (s) from the incoming time before a re-seek — one frame at 25 fps */
export const FOLLOW_DRIFT = 0.04;
/** a re-seek needs the drift on this many consecutive polls (jitter guard) */
export const FOLLOW_DRIFT_POLLS = 2;
/** minimum time (ms) between re-seeks: the previous one must settle before it is judged */
export const FOLLOW_SEEK_COOLDOWN_MS = 500;
/** the learned seek lead is bounded (s) */
export const FOLLOW_LEAD_MAX = 0.25;
/** a stop shorter than this (ms) while playing is ridden through — a capture hiccup, not the operator */
export const FOLLOW_STOP_GRACE_MS = 250;
/** incoming time unchanged for this long (ms) = the source paused → we pause */
export const FOLLOW_FREEZE_MS = 600;

/** BACKUP [0.43.0]: how long a chasing slot proves itself after this computer took over (timecode.ts adoptTcFollow) */
export const TC_ADOPT_MS = 2000;

/**
 * BACKUP [0.43.0]: a chasing slot right after a takeover — 'peer': an Art-Net slot whose last sender was the other
 * computer (the old LIVE one: its timecode stopped with it, and the next this input hears is this computer's own);
 * 'wait': inside its 2 s (a lock lost meanwhile pauses nothing); then 'adopt' when it is still locked and, on Art-Net, not
 * on this computer's own timecode ('self'), else 'lost'. LTC, MTC and the DJ sources have only the 2 s rule: their
 * sender cannot be told.
 */
export type TcAdoptVerdict = 'wait' | 'adopt' | 'peer' | 'self' | 'lost';
export function tcAdoptVerdict(en: Pick<TcEngine, 'src'>, st: Pick<NativeEngineState, 'inputLocked'> | null, artnetTc: string, nowMs: number, untilMs: number): TcAdoptVerdict {
  const artnet = en.src === 'Art-Net';
  if (artnet && artnetTc === 'peer') return 'peer';
  if (nowMs < untilMs) return 'wait';
  if (!st?.inputLocked) return 'lost';
  if (artnet && artnetTc === 'self') return 'self';
  return 'adopt';
}

/** Engines that report someone else's clock (the generator mirrors our own transport). */
export function followable(en: Pick<TcEngine, 'on' | 'src' | 'follow'>): boolean {
  return !!en.on && !!en.follow && !/^(Generator|Off|External CHOP)$/.test(en.src);
}

/**
 * Real seconds per nominal timecode second. 29.97 NDF and 23.976 count 0.1 %
 * slower than the clock: their "01:00:00:00" arrives 3603.6 real seconds in.
 * The native engines report real seconds, so the song offsets (nominal TC
 * strings) are scaled into that domain before comparing.
 */
export function tcRealScale(fpsSel: string): number {
  return fpsSel === '29.97 NDF' || fpsSel === '23.976' ? 1.001 : 1;
}

/**
 * A song's TC offset as TIMECODE OUT places it: the show second (real seconds) its first sample goes out at — the
 * offset generatorShowSec adds to the song position before the generator labels the frame ⌊show second × real rate⌋.
 */
export function tcOffsetSec(tc: string | undefined | null, fpsSel: string): number {
  return tc ? tcToSec(tc, tcFps(fpsSel).fps) * tcRealScale(fpsSel) : 0;
}

export interface TcRange { i: number; start: number; end: number; dur: number | null; unset: boolean }

/**
 * Every song's show-clock range (real seconds at `fpsSel`): it starts at its TC offset and ends
 * at its duration or at the next song's offset, whichever comes first — a set list hands over
 * on the next offset even when a file runs long, and a song whose duration is still unknown
 * (not decoded yet in this project) reaches the next offset. Songs left at 00:00:00:00 are
 * "unset" and only match while nothing else does.
 */
export function tcRanges(songs: { tcOffset: string; dur: number | null; missing?: boolean }[], fpsSel: string): TcRange[] {
  const { fps } = tcFps(fpsSel);
  const scale = tcRealScale(fpsSel);
  const starts = songs.map((s) => tcToSec(s.tcOffset, fps) * scale);
  const sortedStarts = [...new Set(starts.filter((v) => v > 0))].sort((a, b) => a - b);
  return songs.map((s, i) => {
    const start = starts[i];
    const next = sortedStarts.find((v) => v > start);
    const byDur = s.dur != null ? start + s.dur : Infinity;
    const end = Math.min(byDur, next ?? Infinity);
    return { i, start, end, dur: s.dur, unset: !(start > 0) };
  });
}

/** The set-list song whose TC range covers show time `t` (real seconds at `fpsSel`); a song with a real offset beats one left at zero. */
export function songAtShowTime(songs: { tcOffset: string; dur: number | null; missing?: boolean; filler?: unknown }[], t: number, fpsSel: string): { i: number; local: number; dur: number | null } | null {
  const ranges = tcRanges(songs, fpsSel);
  let fallback: TcRange | null = null;
  for (const r of ranges) {
    // a FILLER [0.58.0] has no TC offset and no length: timecode never picks one
    if (songs[r.i].missing || songs[r.i].filler) continue;
    if (t >= r.start && t < r.end) {
      if (!r.unset) return { i: r.i, local: t - r.start, dur: r.dur };
      if (!fallback) fallback = r;
    }
  }
  return fallback ? { i: fallback.i, local: t - fallback.start, dur: fallback.dur } : null;
}

export interface FollowIo {
  songs: { tcOffset: string; dur: number | null; missing?: boolean; filler?: unknown }[];
  activeSong: number;
  ready: boolean;
  playing: boolean;
  /** current playhead (s) */
  pos: number;
  fpsSel: string;
  nowMs: number;
  activate: (i: number) => void;
  seek: (t: number) => void;
  play: () => void;
  pause: () => void;
  log: (msg: string) => void;
  /**
   * FILLER [0.58.0]: the filler running now — its name, whether the operator started it (FOLLOW holds for that) and which
   * start by hand it is (the hold is armed once per start), as DECK SYNC's FOLLOW gets it
   */
  filler?: { name: string; byHand: boolean; start?: number } | null;
}

export interface FollowMem {
  lastT: number; lastChangeMs: number; engaged: boolean; noSongWarned: boolean; activating: number;
  /** learned seek lead (s): the pipeline latency between a seek and the audio actually landing there */
  lead: number;
  /** io.nowMs of the last seek */
  seekAtMs: number;
  /** consecutive polls past FOLLOW_DRIFT */
  driftPolls: number;
  /** io.nowMs of the last engage (seek + play): corrections in its first 1.5 s are not learned */
  engagedAtMs: number;
  /** io.nowMs when the source first reported stopped while we were playing (-1 = not stopped) */
  stopSeenMs: number;
  /** locked polls in a row the clock moved on, -1 = not locked at the last one [0.64.0] */
  moved: number;
  /** the operator paused the transport while locked: hold the chase until play is pressed or the lock returns */
  held: boolean;
  /** FOLLOW itself started playback (a later pause with the lock still up is the operator's) */
  started: boolean;
  /**
   * FILLER [0.58.0]: the song the incoming timecode was in when FOLLOW first saw a filler the operator started (its set-list
   * index, -1 = none): FOLLOW holds while the clock stays there and takes over once it reaches another song. null = no hold.
   */
  fillerHold: number | null;
  /** FILLER [0.58.0]: the start by hand the hold was armed for (io.filler.start) — armed once per start */
  fillerStart: number;
}
export const newFollowMem = (): FollowMem => ({ lastT: NaN, lastChangeMs: 0, moved: -1, engaged: false, noSongWarned: false, activating: -1, lead: 0, seekAtMs: -1e9, driftPolls: 0, held: false, started: false, engagedAtMs: -1e9, stopSeenMs: -1, fillerHold: null, fillerStart: 0 });

/**
 * One poll for one engine slot. Timecode strings are interpreted at the ENGINE's
 * rate (the row's rate select) on both sides — the incoming clock natively and
 * the song TC offsets here — so "01:00:00:00" on the cable lands exactly on the
 * song whose offset is 01:00:00:00.
 */
export function followTick(slot: number, en: TcEngine, st: NativeEngineState | null, io: FollowIo, m: FollowMem): void {
  const tag = `ENG ${slot + 1}`;
  const rate = en.rate || io.fpsSel;
  // FILLER [0.58.0]: a filler the operator started holds FOLLOW until the incoming timecode reaches another song, as DECK
  // SYNC's hold does (deckFollow.ts) — armed once per start by hand on the song the clock is in then (or none). It lasts
  // while the set list's active row is a filler (running, or stopped by PANIC): a song started by hand lets go
  if (followable(en) && io.filler?.byHand && (io.filler.start ?? 0) !== m.fillerStart) {
    m.fillerStart = io.filler.start ?? 0;
    // the clock locked, or stopped where it stands (LTC) — else where it was last locked: an MTC or Art-Net input that
    // went quiet freewheels, then goes offline, and never says 'stopped'
    const t0 = st && (st.inputLocked || st.sourceState === 'stopped') ? st.currentSec : m.lastT;
    const at = Number.isFinite(t0) ? songAtShowTime(io.songs, t0, rate) : null;
    m.fillerHold = at ? at.i : -1;
    m.engaged = false;
    m.started = false;
    m.held = false;
    m.activating = -1;
    m.stopSeenMs = -1;
    io.log(`${tag} · FILLER "${io.filler.name}" was started by hand — FOLLOW waits for the timecode to reach another song`);
  }
  if (m.fillerHold !== null && !io.songs[io.activeSong]?.filler) m.fillerHold = null;
  if (!followable(en) || !st || !st.inputLocked) {
    const stopped = !!st && followable(en) && st.sourceState === 'stopped';
    // a stop while we play: wait FOLLOW_STOP_GRACE_MS before acting — a capture hiccup re-locks within
    // that time and playback never flinches; a real stop is still parked within a quarter second
    if (stopped && m.engaged && io.playing) {
      if (m.stopSeenMs < 0) { m.stopSeenMs = io.nowMs; return; }
      if (io.nowMs - m.stopSeenMs < FOLLOW_STOP_GRACE_MS) return;
    }
    m.stopSeenMs = -1;
    m.moved = -1;
    m.held = false;
    m.started = false;
    if (m.engaged) {
      m.engaged = false;
      m.activating = -1;
      if (io.playing) io.pause();
      if (stopped) {
        // the source stopped: park the playhead exactly on the frozen timecode
        const hit = songAtShowTime(io.songs, st.currentSec, rate);
        if (hit && hit.i === io.activeSong) io.seek(hit.local);
        io.log(`${tag} · timecode stopped${st.timecode ? ` at ${st.timecode}` : ''} — paused`);
      } else {
        io.log(`${tag} · timecode follow released (${!followable(en) ? 'follow off' : 'lock lost'}) — paused`);
      }
    }
    return;
  }
  m.stopSeenMs = -1;
  const t = st.currentSec;
  m.moved = m.moved < 0 ? 0 : t !== m.lastT ? m.moved + 1 : m.moved;
  if (t !== m.lastT) { m.lastT = t; m.lastChangeMs = io.nowMs; }
  const frozen = io.nowMs - m.lastChangeMs > FOLLOW_FREEZE_MS;
  const hit = songAtShowTime(io.songs, t, rate);
  // (the filler hold: the clock still in the song it was in at the punt, or in none)
  if (m.fillerHold !== null) {
    if (!hit || hit.i === m.fillerHold) return;
    m.fillerHold = null;   // another song: FOLLOW takes over again
  }
  if (!hit) {
    if (m.engaged && io.playing) { io.pause(); m.started = false; }
    if (!m.noSongWarned) { m.noSongWarned = true; io.log(`${tag} · incoming timecode ${t.toFixed(2)} s matches no song's TC range (set each song's TC offset)`); }
    return;
  }
  m.noSongWarned = false;
  if (io.activeSong !== hit.i) {
    // a switch: the transport stops while the next song loads — that is not a pause by hand
    m.started = false;
    m.held = false;
    if (m.activating !== hit.i) { m.activating = hit.i; m.engaged = true; io.log(`${tag} · incoming timecode → song ${hit.i + 1}`); io.activate(hit.i); }
    return; // activation is asynchronous; the next poll seeks
  }
  m.activating = -1;
  if (!io.ready) return;
  if (frozen) {
    if (io.playing) { io.pause(); m.started = false; io.log(`${tag} · incoming timecode stopped — paused`); }
    return;
  }
  if (!io.playing) {
    // the file ran out before the song's TC range did: the transport stopped at the end on its own
    if (hit.dur != null && hit.local >= hit.dur - 0.75) { m.started = false; return; }
    // The transport is paused while the timecode runs. If FOLLOW started it, the operator
    // paused it by hand (the transport button, the space bar, PANIC): hold the chase — no
    // seek, no play — until play is pressed again or the lock drops and returns.
    if (m.started) {
      m.started = false;
      m.held = true;
      io.log(`${tag} · transport paused by hand — FOLLOW holds (press play to chase again, or stop and restart the timecode)`);
      return;
    }
    if (m.held) return;
    io.seek(hit.local + m.lead);
    io.play();
    m.engaged = true;
    m.started = true;
    m.seekAtMs = io.nowMs;
    m.engagedAtMs = io.nowMs;
    m.driftPolls = 0;
    io.log(`${tag} · following timecode from ${hit.local.toFixed(2)} s${m.lead ? ` (lead ${Math.round(m.lead * 1000)} ms)` : ''}`);
    return;
  }
  if (m.held) {
    // play pressed again: chase from here (the drift logic below re-aligns within a poll or two)
    m.held = false;
    m.engaged = true;
    m.started = true;
    m.seekAtMs = -1e9;
    io.log(`${tag} · play pressed — chasing the timecode again`);
  } else if (!m.engaged && m.moved > 0) {
    // it played before the timecode rolled (PLAY by hand on a held master) and is chased from here on [0.64.0]: a stop of
    // the source, or a pause by hand, is FOLLOW's to act on, as when FOLLOW started it
    m.engaged = true;
    m.started = true;
    m.engagedAtMs = io.nowMs;
  }
  // Fine alignment: the error that remains after a seek is the seek→audio latency of this
  // rig. Learn it into the lead so the next seek lands on the frame, and only re-seek when
  // the drift is real (two polls in a row) and the previous seek has had time to settle.
  const err = hit.local - io.pos;
  m.driftPolls = Math.abs(err) > FOLLOW_DRIFT ? m.driftPolls + 1 : 0;
  if (m.driftPolls >= FOLLOW_DRIFT_POLLS && io.nowMs - m.seekAtMs > FOLLOW_SEEK_COOLDOWN_MS) {
    // a small residual is the rig's seek→audio latency: learn it. A large one is a positional
    // jump (play pressed by hand elsewhere, a timecode jump): just seek, the lead stays.
    const settled = io.nowMs - m.engagedAtMs > 1500; // the first correction after an engage measures the song switch, not the rig
    if (settled && Math.abs(err) < FOLLOW_LEAD_MAX * 2) m.lead = Math.max(-FOLLOW_LEAD_MAX, Math.min(FOLLOW_LEAD_MAX, m.lead + 0.5 * err));
    io.seek(hit.local + m.lead);
    m.seekAtMs = io.nowMs;
    m.driftPolls = 0;
    io.log(`${tag} · re-aligned · was ${Math.round(err * 1000)} ms off · lead now ${Math.round(m.lead * 1000)} ms`);
  }
}
