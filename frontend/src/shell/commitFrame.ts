import { useLayoutEffect, useRef } from 'react';
import { markDirty, markDirtyIfTimeStale } from '@/engine/tick';

/**
 * The frame an inline `ref={(el) => registerRef(…)}` gave every commit, asked for on purpose. Such a ref is a new function
 * every render, so React detaches it (null) and attaches the new one, and each registerRef marks every canvas of the app
 * dirty (~2 s a frame with a 200k-key KEYFRAMES lane on screen). The refs are made once now; this keeps the frame on every
 * commit, as the drawers that read the playhead time or step per call (the spectrum, the LYRICS word, LIVE) had it — but
 * on one where only `neutral` changed (state no drawer reads) it lets the next tick decide (tick.markDirtyIfTimeStale):
 * that frame is drawn unless the transport is playing or the time-painting canvases already show where the playhead
 * stands. seekTo and a scrub mark nothing dirty, so after one this frame is what brings them to the new time — and it is
 * decided at the frame, not here, because 0.24.0's frame drew wherever the playhead was by then. In the commit (a layout
 * effect), as the refs ran. `on` false: this commit handed no ref over, and asks for nothing.
 * SIGNAL NOTES and its cards, KEYFRAMES, CURVE LAB, TIMELINE, PERFORM, REALTIME, ROUTING, CUE SHEET, TIMECODE and the top
 * bar share it.
 */
export function useCommitFrame(inputs: unknown[], neutral: unknown[], on = true): void {
  const last = useRef<{ inputs: unknown[]; neutral: unknown[] } | null>(null);
  useLayoutEffect(() => {
    const prev = last.current;
    last.current = { inputs, neutral };
    if (!on) return;
    const same = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
    if (prev && same(inputs, prev.inputs) && !same(neutral, prev.neutral)) markDirtyIfTimeStale();
    else markDirty();
  });
}
