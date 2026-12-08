/**
 * 0.40.0 machine health from the frame loop: every tick — rAF, or the 50 ms fallback while frames stop (an occluded
 * window, a hidden web view) — hands machine health the gap since the last one, with whether the show streams and the
 * transport plays. A 400 ms frame while the song plays is a pause; the fallback's steady 50 ms ticks are none.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTick } from './tick';
import { pause, play, seekTo, setBuffer, useTransport } from './clock';
import { allSongData, setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import { machineWindow, resetMachineHealthForTest } from './machineHealth';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import type { Analysis } from './analysis';

function analysis(): Analysis {
  const c = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: Array.from({ length: 60 }, (_, i) => i / 2), downbeats: [0],
    C: { full: c, low: c, bass: c, mid: c, high: c, pitch: c, energy: c, brightness: c, vocal: c, density: c }, flux: c, wpk: c, pitchData: c,
    events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [{ start: 0, end: 30, name: 'Song', e: 0.5, color: '#fff' }], bassNotes: [] } as Analysis;
}

let pending: FrameRequestCallback | null = null;
let stop: (() => void) | null = null;
let wallMs = 1000;
/** one rAF frame `ms` after the last */
function frame(ms = 16) { wallMs += ms; const cb = pending; pending = null; cb?.(wallMs); }

beforeEach(() => {
  wallMs = 1000;
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  vi.spyOn(performance, 'now').mockImplementation(() => wallMs);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending = cb; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { pending = null; });
  setFileStore(new MemoryFileStore());
  allSongData().clear(); useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().addSong({ id: 'tick-machine', name: 'Machine', dur: 30, bpm: 120, nEv: 0, source: '' });
  songDataFor('tick-machine').analysis = analysis(); setActiveSong('tick-machine'); setBuffer(null);
  useApp.setState({ ready: true }); useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null }); seekTo(0);
  resetMachineHealthForTest();
});

afterEach(() => {
  stop?.(); stop = null; pause();
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
  resetMachineHealthForTest();
});

describe('the frame loop feeds machine health', () => {
  it('the song playing: frames of 16 ms, then one of 400 ms — one pause, while playing', () => {
    play();
    stop = startTick();                       // the first frame runs at once
    for (let k = 0; k < 10; k++) frame();
    frame(400);
    for (let k = 0; k < 3; k++) frame();
    const w = machineWindow(wallMs);
    expect(w.pauses).toEqual([{ at: wallMs - 48, ms: 400, playing: true, cause: '', label: '' }]);
    expect(w.longestMs).toBe(400);
    expect(w.streamedMs).toBeGreaterThanOrEqual(10 * 16 + 400);
  });

  it('stopped and nothing streaming: the same 400 ms frame is not the show\'s', () => {
    stop = startTick();
    for (let k = 0; k < 10; k++) frame();
    frame(400);
    frame();
    expect(machineWindow(wallMs)).toMatchObject({ pauses: [], streamedMs: 0 });
  });

  it('no rAF (an occluded window): the 50 ms fallback keeps ticking — no pause, and the streamed time grows', () => {
    play();
    stop = startTick();                       // one frame, then rAF never calls back
    for (let k = 0; k < 40; k++) { wallMs += 50; vi.advanceTimersByTime(50); }
    const w = machineWindow(wallMs);
    expect(w.pauses).toEqual([]);
    expect(w.streamedMs).toBeGreaterThanOrEqual(1800);
  });
});
