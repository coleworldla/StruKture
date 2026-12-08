/**
 * CUE SHEET FOLLOW [0.61.4] (Cole, 2026-11-22: "during the show I'm doing like 20 things and can't scroll down to find
 * the next cue"): which of the cues shown is NEXT, and which row goes on top so NEXT is the second row, with the cue that
 * just went above it. `times` are the shown cues' times in list order (cueList sorts them by time). A cue at the playhead
 * has gone — cueProgress calls it DONE from `t >= c.t` — so NEXT is the first cue after the playhead.
 */

/** A hand scroll in the list pauses FOLLOW for this long after the last touch. */
export const FOLLOW_RESUME_MS = 8000;

/** The index of the NEXT cue: the first after the playhead; -1 once every cue has gone (or there are none). */
export function nextCueIndex(times: readonly number[], t: number): number {
  let lo = 0, hi = times.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (times[mid] > t) hi = mid; else lo = mid + 1; }
  return lo < times.length ? lo : -1;
}

/** The row to put on top: the cue before NEXT; NEXT itself when nothing has gone yet; the last once all have; -1 for none. */
export function followTopIndex(times: readonly number[], t: number): number {
  if (!times.length) return -1;
  const next = nextCueIndex(times, t);
  return next < 0 ? times.length - 1 : Math.max(0, next - 1);
}
