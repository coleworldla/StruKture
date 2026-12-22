import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startNotchLive, stopNotchLive } from './notchStore';
import { noteSongSwitch } from './transportReading';
import { seekTo, useTransport } from './clock';
import { E, allSongData, setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import type { Analysis } from './analysis';

/** TEST LIVE [0.34.0]: what the StruKture Link node in Notch is told about the transport. */
type Push = { positionSec: number; playing: boolean; durationSec: number; song: { id: string; name: string } | null };
let pushes: Push[] = [];
let ids: string[] = [];

beforeEach(async () => {
  vi.useFakeTimers();
  pushes = [];
  const link = { running: true, live: true, port: 47910, error: '' };
  window.__JUCE__ = { backend: {
    emitEvent: () => undefined, addEventListener: () => undefined,
    invoke: async (name: string, args: unknown[]) => { if (name === 'notchLinkTransport') pushes.push(args[0] as Push); return link; },
  } } as never;
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0 });
  ids = ['Night Signal', 'Low Tide'].map((name) => {
    const i = useApp.getState().addSong({ name, dur: 180, bpm: 120, nEv: 0, source: '' });
    const s = useApp.getState().songs[i];
    songDataFor(s.id).analysis = { beatDur: 0.5, dur: 180, totalBeats: 360, tempoMap: [{ start: 0, bpm: 120 }], beats: [], downbeats: [], sections: [] } as unknown as Analysis;
    return s.id;
  });
  setActiveSong(ids[0]);
  useTransport.setState({ dur: 180, playing: false });
  await startNotchLive();
});
afterEach(async () => {
  await stopNotchLive();
  seekTo(0);
  setActiveSong(null);
  vi.clearAllTimers(); vi.useRealTimers();
  delete window.__JUCE__;
});

describe('TEST LIVE › the transport', () => {
  it('a song switch holds Notch where the song before it was, until the next one is in [0.64.0]', async () => {
    seekTo(42);
    await vi.advanceTimersByTimeAsync(100);
    expect(pushes.at(-1)).toMatchObject({ positionSec: 42, durationSec: 180, song: { id: ids[0], name: 'Night Signal' } });
    // activateSong: the clock is the incoming song's from here, the lanes Notch has are still the previous song's
    noteSongSwitch(ids[1]);
    seekTo(0);
    useTransport.setState({ dur: 210, playing: true });
    pushes = [];
    await vi.advanceTimersByTimeAsync(500);
    expect(pushes.length).toBeGreaterThan(5);
    for (const p of pushes) expect(p).toMatchObject({ positionSec: 42, playing: false, durationSec: 180, song: { id: ids[0] } });
    // the engine has it: its lanes and its playhead go together
    setActiveSong(ids[1]);
    expect(E.songId).toBe(ids[1]);
    await vi.advanceTimersByTimeAsync(100);
    expect(pushes.at(-1)).toMatchObject({ playing: true, durationSec: 210, song: { id: ids[1], name: 'Low Tide' } });
    expect(pushes.at(-1)!.positionSec).toBeLessThan(1);
    useTransport.setState({ playing: false });
  });
});
