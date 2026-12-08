/**
 * Where a HAND-TIMED event belongs in the song — M on a downbeat, F as a live "key it now", I / O, CUE SHEET's
 * + MARK, a MIDI pad hit in SIGNAL NOTES. now() is the RENDER position: it runs ahead of what comes out of the
 * speakers by the output latency, so a cue pressed exactly on a downbeat the user heard landed that much late
 * (0.15 s on an interface with a 0.15 s output latency). While the song plays, the event is stamped with the
 * position that was being HEARD when it happened — the clock AS CAPTURE stamps with, never before the segment the
 * clock is running (heardStampAt: for one latency after a play, a seek or a loop wrap, what was heard is the
 * previous segment's, or nothing). Paused, nothing is being heard and the playhead is where it is: now(), as before.
 */
import { duration, hasAudio, heardStampAt, useTransport } from './clock';
// paused (and while a FILLER runs, its place in its loop [0.58.0]): the playhead KEYFRAMES draws
import { engineNow as now } from './fillers';

/**
 * An event's timeStamp as a performance.now() wall time. In Chromium (the WebView) keyboard and Web MIDI
 * events carry exactly that — the moment the key went down or the message arrived, not the moment the
 * handler ran. Anything else (none, 0, an epoch time, a time in the future or long past) is replaced by now.
 */
export function eventWallTime(timeStamp?: number): number {
  const t = performance.now();
  return typeof timeStamp === 'number' && Number.isFinite(timeStamp) && timeStamp > 0 && timeStamp <= t + 1 && t - timeStamp < 1000 ? timeStamp : t;
}

/** The song position a hand-timed event at `timeStamp` (the event's own) belongs at: what was heard then, or the playhead when paused. */
export function handTimedPos(timeStamp?: number): number {
  // paused, or the silent clock of a song without audio (no output, so nothing runs ahead): the playhead
  if (!useTransport.getState().playing || !hasAudio()) return now();
  const p = heardStampAt(eventWallTime(timeStamp));
  return Number.isFinite(p) ? Math.max(0, Math.min(duration(), p)) : now();
}
