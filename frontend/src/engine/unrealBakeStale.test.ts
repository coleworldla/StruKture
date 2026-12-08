/**
 * UNREAL BRIDGE [0.41.0] — a bake stamp read against the real lanes feed (engine/lanesFeedSource.ts, not the stand-in):
 * a song not opened this session (a project opens only its active song's audio and analysis) has no timing in memory, so
 * its stamp is judged by its lanes alone — SHOW CHECK never calls every other baked song "changed after its bake" after
 * an open, and a lane edit on such a song is still seen.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { useApp } from '@/store/app';
import { defaultSettings, useSettings } from '@/settings/settings';
import { allSongData, E, setActiveSong, songDataFor } from './state';
import { bumpKeyframes } from './keyframes';
import { useMoods } from './moods';
import { currentLanesFeed } from './lanesFeedSource';
import { unrealKeysVersion, unrealLanesKey, type UnrealBakeStamp } from './unrealBridge';
import { resetUnrealStoreForTest, unrealBakedSongs } from './unrealStore';
import type { Analysis } from './analysis';

function fakeAnalysis(beatDur = 0.5): Analysis {
  const n = 600;
  const flat = new Float32Array(n).fill(0.5);
  const C = { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat };
  return { dur: 20, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 60 / beatDur, beatDur, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 40 } as unknown as Analysis;
}

function addSong(name: string): string {
  const i = useApp.getState().addSong({ name, dur: 20, bpm: 120, nEv: 0, source: `C:\\Music\\${name}.wav`, fingerprint: { sha256: name.padEnd(64, 'a'), size: 10, durationSec: 20 } }, { activate: false });
  const id = useApp.getState().songs[i].id;
  const d = songDataFor(id);
  d.analysis = fakeAnalysis();
  d.kfTracks = [{ id: 'kt1', name: 'Cube 8 › Location Z [0..300]', addr: '', color: '#fff', smooth: false, keys: [[0, 0.2, 'linear'], [8, 0.9, 'linear']] }];
  d.paramGroups = [];
  return id;
}

/** The stamp a good BAKE of `id` leaves (finishBake), made from the feed as it is now. */
function stampOf(id: string, o: Partial<UnrealBakeStamp> = {}): UnrealBakeStamp {
  const feed = currentLanesFeed(id, { kind: 'keys' }).feed;
  return {
    at: new Date().toISOString(), assetPath: '/Game/StruKture/X', revision: '1', lanes: ['kt1'], keysVersion: unrealKeysVersion(feed, ['kt1']), lanesKey: unrealLanesKey(feed, ['kt1']),
    lanesVersion: 'v1', fps: { num: 30, den: 1, df: false, label: '30' }, fpsChoice: '30', startAt: 'song', moods: [], worstError: 0, gapToPlayback: 0, frames: 600, audio: false, ...o,
  };
}

let active = '';
let other = '';
beforeEach(() => {
  resetUnrealStoreForTest();
  useSettings.setState({ set: defaultSettings() });
  useMoods.setState({ moods: [] });
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0 });
  active = addSong('Opener');
  other = addSong('Closer');
  setActiveSong(active);
});

describe('a bake stamp of a song whose analysis is not in memory', () => {
  it('is judged by its lanes alone: not stale for the missing timing, stale for a lane edit', () => {
    songDataFor(other).unreal = { lanes: ['kt1'], bake: stampOf(other) };
    expect(unrealBakedSongs([other])).toEqual([{ songId: other, stale: false, at: expect.any(String), bakedAt: expect.any(String) }]);
    // the project opened again: Closer is deferred — its audio and analysis load only when it is activated
    songDataFor(other).analysis = null;
    useApp.getState().bumpAnalysis();
    expect(currentLanesFeed(other, { kind: 'keys' }).feed.song?.analysed).toBe(false);
    expect(unrealBakedSongs([other])[0].stale).toBe(false);
    // a lane edit on it is still seen
    songDataFor(other).kfTracks[0].keys[1][1] = 0.7;
    bumpKeyframes();
    expect(unrealBakedSongs([other])[0].stale).toBe('lanes');
  });

  it('a stamp saved without its lanes key says nothing until the song is opened; then the timing counts again', () => {
    songDataFor(other).unreal = { lanes: ['kt1'], bake: stampOf(other, { lanesKey: '' }) };
    songDataFor(other).analysis = null;
    useApp.getState().bumpAnalysis();
    expect(unrealBakedSongs([other])[0].stale).toBe(false);
    // opened at another tempo: the timing moved
    songDataFor(other).analysis = fakeAnalysis(0.48);
    setActiveSong(other);
    useApp.getState().bumpAnalysis();
    expect(unrealBakedSongs([other])[0].stale).toBe('lanes');
  });

  it('the active song (analysed) is judged with its timing, as before', () => {
    songDataFor(active).unreal = { lanes: ['kt1'], bake: stampOf(active) };
    expect(unrealBakedSongs([active])[0].stale).toBe(false);
    E.A = fakeAnalysis(0.48);
    useApp.getState().bumpAnalysis();
    expect(unrealBakedSongs([active])[0].stale).toBe('lanes');
  });
});
