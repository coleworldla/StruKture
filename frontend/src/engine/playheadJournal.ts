/**
 * BEAT GATES [0.42.0] — the playhead journal: every jump of the song's playhead, recorded the moment it happens and handed
 * to the edge engine at its next frame (takeJumps), so the engine knows a seek from continuous play without guessing
 * from positions (D8).
 *
 * Every jump of a playing transport is a pause and a play in one task (seekTo, applyLoop's wrap, DECK SYNC's and TC
 * FOLLOW's re-seeks, setRateV, setSoloBuffer): the journal pairs them by ENGINE FRAMES — no frame between the two is one
 * restart — and compares positions on playheadOffset() (exact), never now(), whose audio clock moves between two reads.
 * A restart at the same place (the TEMPO slider, a stem solo) is no jump; one elsewhere is a 'loop' (applyLoop's wrap), a
 * 'deck' / 'chase' re-seek (a follower's, inside withJumpCause) or a 'locate'. A play after frames ran is a 'play' from
 * where the pause stopped. A real pause runs the stop hook in a microtask of its own task, so gates close at once — and a
 * pause that the same task plays again never does. Nothing is timed by the wall clock.
 */
import { currentJumpCause, playheadOffset, useTransport } from './clock';

/** a restart this close to where the pause stopped is no jump (the TEMPO slider, a stem solo) */
export const SAME_POS_SEC = 0.005;
/** 'mirror' [0.43.0]: a STANDBY's follower re-seeking onto the LIVE computer's heard position — continuous like 'deck' / 'chase' */
export type JumpWhy = 'play' | 'locate' | 'loop' | 'deck' | 'chase' | 'mirror';
export interface PlayheadJump { from: number; to: number; why: JumpWhy; loopB: number | null }

/** the jumps the engine keeps between two frames; more is an overflow (the engine re-arms where it is) */
const RING = 32;
let jumps: PlayheadJump[] = [];
let overflow = false;
/** engine frames (takeJumps calls) */
let frame = 0;
/** where and in which frame the transport last stopped, until it plays */
let stopped: { pos: number; frame: number } | null = null;
let unsubscribe: (() => void) | null = null;

function push(j: PlayheadJump): void {
  if (jumps.length >= RING) { jumps.shift(); overflow = true; }
  jumps.push(j);
}

/** what a restart in one task was: applyLoop's wrap, a follower's re-seek, or the operator's locate */
function restartWhy(from: number, to: number): { why: JumpWhy; loopB: number | null } {
  const s = useTransport.getState();
  if (s.loopOn && s.loopA != null && s.loopB != null && Math.abs(to - s.loopA) <= 1e-6 && from >= s.loopB - 1e-6) return { why: 'loop', loopB: s.loopB };
  const cause = currentJumpCause();                     // read now: inside the follower's withJumpCause
  return { why: cause === 'deck' || cause === 'chase' || cause === 'mirror' ? cause : 'locate', loopB: null };
}

/**
 * Start recording (startGateEdges): a synchronous transport listener reacting to `playing` alone. `onStop` runs in a
 * microtask of a real pause's own task — not when the same task plays again. Returns the stop.
 */
export function startPlayheadJournal(onStop: () => void): () => void {
  unsubscribe?.();
  stopped = null;
  jumps = [];
  overflow = false;
  const off = useTransport.subscribe((s, p) => {
    if (s.playing === p.playing) return;
    if (!s.playing) {
      const mark = { pos: playheadOffset(), frame };
      stopped = mark;
      queueMicrotask(() => { if (!useTransport.getState().playing && stopped === mark) onStop(); });
      return;
    }
    const to = playheadOffset();
    const st = stopped;
    stopped = null;
    if (st && st.frame === frame) {
      // one restart: no engine frame between the pause and the play
      if (Math.abs(to - st.pos) <= SAME_POS_SEC) return;
      push({ from: st.pos, to, ...restartWhy(st.pos, to) });
    } else push({ from: st?.pos ?? to, to, why: 'play', loopB: null });
  });
  unsubscribe = off;
  return () => { off(); if (unsubscribe === off) unsubscribe = null; };
}

/** The engine's first act each frame: the jumps since the last call, and a frame boundary. */
export function takeJumps(): { jumps: PlayheadJump[]; overflow: boolean } {
  frame++;
  if (!jumps.length && !overflow) return EMPTY;
  const out = { jumps, overflow };
  jumps = [];
  overflow = false;
  return out;
}
const EMPTY: { jumps: PlayheadJump[]; overflow: boolean } = Object.freeze({ jumps: Object.freeze([]) as unknown as PlayheadJump[], overflow: false });

export function resetPlayheadJournalForTest(): void {
  unsubscribe?.();
  unsubscribe = null;
  jumps = [];
  overflow = false;
  stopped = null;
  frame = 0;
}
