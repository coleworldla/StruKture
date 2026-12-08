/**
 * 0.24.0 — KEYFRAMES FOLLOW runs from the frame loop. engine/tick.ts hands kfFollow the playhead every frame, paused
 * frames included: a paused frame is how FOLLOW knows that the next playing frame is play starting again, which ends
 * a suspension. kfView.test.ts calls kfFollow by hand; this drives the real loop (startTick, with requestAnimationFrame
 * and the clock's performance.now stood in for), so a frame loop that stops calling it — or calls it only while
 * playing — fails here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTick } from './tick';
import { kfViewChangedByHand, useKfFollowState } from './kfView';
import { E, setActiveSong, songDataFor } from './state';
import { pause, play, seekTo, setBuffer, useTransport } from './clock';
import { setKfPrefs } from '@/persist/prefs';
import type { Analysis } from './analysis';

function fakeAnalysis(): Analysis {
  const n = 600;
  const flat = new Float32Array(n).fill(0.5);
  const C = { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat };
  // 64 beats at 120 BPM: beat = seconds × 2
  return { dur: 32, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 64 } as Analysis;
}

/** The clock's wall time (ms): with no buffer the transport runs on performance.now. */
let wallMs = 1000;
let pending: FrameRequestCallback | null = null;
let stop: (() => void) | null = null;

/** One animation frame, `ms` after the last. */
function frame(ms = 16) {
  wallMs += ms;
  const cb = pending;
  pending = null;
  cb?.(wallMs);
}

beforeEach(() => {
  wallMs = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => wallMs);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending = cb; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { pending = null; });
  songDataFor('tick-follow').analysis = fakeAnalysis();
  setActiveSong('tick-follow');
  setBuffer(null);
  useTransport.setState({ dur: 32 });
  seekTo(0);
  setKfPrefs({ kfFollow: true });
  E.kfZoom = 8; E.kfOff = 0;                                         // 8 beats of 64 in view
});

afterEach(() => {
  stop?.(); stop = null;
  pause();
  setKfPrefs({ kfFollow: false });
  E.kfZoom = 1; E.kfOff = 0;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the frame loop drives KEYFRAMES FOLLOW', () => {
  it('FOLLOW on, zoomed ×8, playing past the view: a frame turns the page (the playhead 10 % in)', () => {
    play();
    stop = startTick();                                               // the first frame runs at once: beat 0, in view
    expect(E.kfOff).toBe(0);
    frame(3000);                                                      // 3 s: beat 6, still in view
    expect(E.kfOff).toBe(0);
    frame(17_000);                                                    // 20 s: beat 40
    expect(E.kfOff).toBeCloseTo(40 - 0.8, 6);
  });

  it('a paused frame, then a playing frame, ends a suspension — play started again', () => {
    play();
    stop = startTick();
    frame(20_000);                                                    // beat 40: paged
    expect(E.kfOff).toBeCloseTo(39.2, 6);
    E.kfOff = 0;                                                      // the view moved by hand off the playhead
    kfViewChangedByHand();
    expect(useKfFollowState.getState().suspended).toBe(true);
    frame();
    frame();
    expect(E.kfOff).toBe(0);                                          // suspended: no page
    expect(useKfFollowState.getState().suspended).toBe(true);
    pause();
    frame();                                                          // a paused frame
    expect(useKfFollowState.getState().suspended).toBe(true);
    play();
    frame();                                                          // play started again: FOLLOW picks up at once
    expect(useKfFollowState.getState().suspended).toBe(false);
    expect(E.kfOff).toBeGreaterThan(39);
  });
});
