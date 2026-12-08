/**
 * FILLER [0.58.0] — the beat a filler's loops run on. Pure: engine/fillerSources.ts reads the live sources into a
 * BeatReading, engine/fillers.ts steps the clock every frame and samples the filler's lanes at clockLoopBeat.
 *
 * The clock is a follower, not a copy: its beat count runs on at the tempo it last had, and each step takes the
 * source's tempo and pulls the count onto the source's beat — and, when the source knows its bars, onto its place in
 * the loop (a deck's rekordbox bar grid, Link's session beat), so a 4-bar loop restarts with the track's phrases. A big
 * error (a new source, a jump on the deck) is taken at once; a small one (jitter) is eased in. A change of source never
 * stops the loop or sends it back to bar 1 unless the new source says where bar 1 is.
 */

export type FillerClockSource = 'deck' | 'link' | 'essentia' | 'capture' | 'free';

/** What a live source says now. */
export interface BeatReading {
  source: FillerClockSource;
  /** what the panels call it: 'DECK 2', 'LINK', 'ESSENTIA', 'CAPTURE', 'FREE' */
  label: string;
  /** beats a minute (a deck's at its pitch) */
  bpm: number;
  /** 0..1 within the beat, when the source knows where its beats fall */
  phase?: number;
  /**
   * the source's own beat count, continuous, with a downbeat on every multiple of 4 — when it knows where its bars are:
   * the loop then sits on the source's bars and phrases (its position is this count mod the loop's beats)
   */
  barBeat?: number;
}

export interface FillerClock {
  /** the loop's beat count since the filler started (continuous); the place in the loop is this mod the loop's beats */
  beat: number;
  /** the tempo the count runs at now */
  bpm: number;
  /** performance.now() of the last step */
  at: number;
  source: FillerClockSource;
  label: string;
  /** a step has run since the start (the first one places the count where the source is) */
  started: boolean;
}

/** BPMs a filler takes (the BPM / BEAT GRID's own range) */
export const FILLER_BPM_MIN = 30;
export const FILLER_BPM_MAX = 300;
/** a beat-phase error past this (beats) is taken at once — a new source, a jump — smaller ones are eased in */
export const PHASE_SNAP = 0.25;
/** a loop-position error past this (beats) is taken at once */
export const LOOP_SNAP = 0.5;
/** the share of a small error taken per step (a step every frame: about 200 ms to settle) */
export const EASE = 0.2;
/**
 * a step after a stall (the page paused, the window hidden) runs the count on for the time that passed — the music played
 * on — up to this long (ms): past it the count only keeps its place and the source places it again
 */
export const STEP_MAX_MS = 10_000;

export const clampFillerBpm = (bpm: number): number => (Number.isFinite(bpm) ? Math.max(FILLER_BPM_MIN, Math.min(FILLER_BPM_MAX, bpm)) : 120);

/** x mod m, always 0 ≤ r < m */
export function mod(x: number, m: number): number {
  const r = x % m;
  return r < 0 ? r + m : r;
}

/** x brought into (−m/2, m/2] around 0: the shortest way round a circle of m */
export function wrapSigned(x: number, m: number): number {
  const y = mod(x, m);
  return y > m / 2 ? y - m : y;
}

export function newFillerClock(nowMs: number, bpm: number): FillerClock {
  return { beat: 0, bpm: clampFillerBpm(bpm), at: nowMs, source: 'free', label: 'FREE', started: false };
}

/** One step: the count run on to `nowMs`, then pulled onto what the source says. A new clock object (the old one is left). */
export function stepFillerClock(c: FillerClock, r: BeatReading, nowMs: number, loopBeats: number): FillerClock {
  const loop = loopBeats > 0 ? loopBeats : 16;
  const dt = Math.max(0, Math.min(STEP_MAX_MS, nowMs - c.at));
  const bpm = clampFillerBpm(r.bpm);
  // the time since the last step ran at the tempo it had then
  let beat = c.beat + (dt / 60000) * (c.started ? c.bpm : bpm);
  const fresh = !c.started || r.source !== c.source || r.label !== c.label;
  if (r.barBeat !== undefined && Number.isFinite(r.barBeat)) {
    const err = wrapSigned(mod(r.barBeat, loop) - mod(beat, loop), loop);
    beat += fresh || Math.abs(err) > LOOP_SNAP ? err : err * EASE;
  } else if (r.phase !== undefined && Number.isFinite(r.phase)) {
    const err = wrapSigned(r.phase - mod(beat, 1), 1);
    beat += fresh || Math.abs(err) > PHASE_SNAP ? err : err * EASE;
  }
  return { beat, bpm, at: nowMs, source: r.source, label: r.label, started: true };
}

/** The count at `nowMs`: run on from the last step at its tempo (between steps nothing is pulled). */
export function clockBeatAt(c: FillerClock, nowMs: number): number {
  return c.beat + (Math.max(0, Math.min(STEP_MAX_MS, nowMs - c.at)) / 60000) * c.bpm;
}

/** Where in the loop the clock is at `nowMs` (beats, 0 ≤ b < loopBeats). */
export function clockLoopBeat(c: FillerClock, nowMs: number, loopBeats: number): number {
  return mod(clockBeatAt(c, nowMs), loopBeats > 0 ? loopBeats : 16);
}

/**
 * A deck's place on its beat grid at `pos` (track seconds): the beat lines `beats`, the downbeats `bars` (a subset of the
 * beat lines). The count runs from the first downbeat (0 there, 4 on the next bar …) and the phase within the beat;
 * null before the grid's second line or past its end, where the grid says nothing.
 */
export function gridBeatCount(beats: readonly number[], bars: readonly number[], pos: number): { barBeat: number; phase: number } | null {
  const n = beats.length;
  if (n < 2 || !Number.isFinite(pos)) return null;
  let lo = 0, hi = n;
  while (lo < hi) { const m = (lo + hi) >> 1; if (beats[m] <= pos) lo = m + 1; else hi = m; }
  const i = lo - 1;
  if (i < 0 || i >= n - 1) return null;
  const a = beats[i], b = beats[i + 1];
  if (!(b > a)) return null;
  const phase = (pos - a) / (b - a);
  // the first downbeat's beat line (bars are beat lines; the nearest one, so a float's last digit cannot miss it)
  let b0 = 0;
  if (bars.length) {
    const first = bars[0];
    let best = Infinity;
    for (let k = 0; k < Math.min(n, 64); k++) { const d = Math.abs(beats[k] - first); if (d < best) { best = d; b0 = k; } }
  }
  return { barBeat: i - b0 + phase, phase };
}

/** The grid's tempo around `pos` (from the spacing of the beat lines), 0 when it has none there. */
export function gridBpmAt(beats: readonly number[], pos: number): number {
  const n = beats.length;
  if (n < 2) return 0;
  let lo = 0, hi = n;
  while (lo < hi) { const m = (lo + hi) >> 1; if (beats[m] <= pos) lo = m + 1; else hi = m; }
  const i = Math.max(0, Math.min(n - 2, lo - 1));
  const span = beats[i + 1] - beats[i];
  return span > 0 ? 60 / span : 0;
}
