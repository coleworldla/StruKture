import { beforeEach, describe, expect, it } from 'vitest';
import { cancelImports, isAudioName, queueImports, useImport, type ImportDeps, type Loaded } from './importQueue';
import { E, songDataFor } from './state';
import { useApp } from '@/store/app';
import type { Analysis } from './analysis';

function fakeAnalysis(): Analysis {
  const n = 300;
  const C = {} as Analysis['C'];
  for (const k of ['full', 'low', 'bass', 'mid', 'high', 'pitch', 'energy', 'brightness', 'vocal', 'density'] as const) C[k] = new Float32Array(n).fill(0.5);
  return { dur: 10, sr: 48000, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 20 } as Analysis;
}

const buf = () => ({ duration: 10, numberOfChannels: 1, length: 480000, sampleRate: 48000, getChannelData: () => new Float32Array(4) }) as unknown as AudioBuffer;
const sha = (n: number) => n.toString(16).padEnd(64, 'b');

function deps(over: Partial<ImportDeps> = {}): ImportDeps & { activated: number[]; analysed: string[] } {
  const activated: number[] = [];
  const analysed: string[] = [];
  return {
    activated, analysed,
    load: async (item): Promise<Loaded | null> => {
      if (item.name === 'broken') return null;
      const n = Number(item.name.replace(/\D/g, '')) || 1;
      return { buffer: buf(), fp: { sha256: sha(n), size: 100, durationSec: 10 }, source: item.path || '' };
    },
    analyze: async (b) => { analysed.push(String(b.duration)); return fakeAnalysis(); },
    activate: async (i) => { activated.push(i); useApp.setState({ activeSong: i }); },
    ...over,
  };
}

beforeEach(() => {
  useApp.setState({ songs: [], activeSong: 0, drawer: true });
  useImport.setState({ running: false, total: 0, done: 0, current: '', failed: [], skipped: 0 });
});

describe('bulk import queue', () => {
  it('adds the songs in order, activates only the first, analyses the rest in the background and releases their audio', async () => {
    const d = deps();
    await queueImports([{ name: 'song1', path: 'C:/in/song1.wav' }, { name: 'song2', path: 'C:/in/song2.wav' }, { name: 'song3', path: 'C:/in/song3.wav' }], d);
    const songs = useApp.getState().songs;
    expect(songs.map((s) => s.name)).toEqual(['song1', 'song2', 'song3']);
    expect(songs.map((s) => s.id)).toEqual([`song_${sha(1).slice(0, 12)}`, `song_${sha(2).slice(0, 12)}`, `song_${sha(3).slice(0, 12)}`]);
    expect(d.activated).toEqual([0]);                                       // the others never switch the workspace
    expect(useApp.getState().activeSong).toBe(0);
    expect(useApp.getState().drawer).toBe(true);                              // the set list stays open while importing
    expect(d.analysed.length).toBe(3);
    expect(songs.every((s) => s.jobs.analyze === 'DONE' && s.bpm === 120)).toBe(true);
    expect(songDataFor(songs[0].id).analysis).toBeTruthy();
    expect(songDataFor(songs[0].id).buffer).toBeTruthy();                    // active song keeps its audio
    expect(songDataFor(songs[1].id).buffer).toBeNull();                      // lazy audio for the rest
    expect(songDataFor(songs[1].id).analysis).toBeTruthy();
    const st = useImport.getState();
    expect(st).toMatchObject({ running: false, total: 3, done: 3, skipped: 0 });
    expect(st.failed).toEqual([]);
  });

  it('skips audio already in the set, records failures, keeps path-less audio in memory and can be cancelled', async () => {
    const d = deps();
    await queueImports([{ name: 'song1', path: 'C:/in/song1.wav' }], d);
    await queueImports([{ name: 'song1 again', path: 'C:/in/dup.wav' }, { name: 'broken', path: 'C:/in/broken.wav' }, { name: 'song5', file: { arrayBuffer: async () => new ArrayBuffer(8) } as unknown as File }], d);
    const songs = useApp.getState().songs;
    expect(songs.map((s) => s.name)).toEqual(['song1', 'song5']);
    const st = useImport.getState();
    expect(st.skipped).toBe(1);
    expect(st.failed).toEqual([{ name: 'broken', error: 'could not read the audio' }]);
    expect(st.done).toBe(3);
    expect(songDataFor(songs[1].id).buffer).toBeTruthy();                    // no path → cannot be re-decoded later, so it stays
    // cancel: the worker stops after the current item
    let release: () => void = () => {};
    const slow = deps({ load: async (item) => { if (item.name === 'song7') await new Promise<void>((r) => { release = r; }); const n = Number(item.name.replace(/\D/g, '')); return { buffer: buf(), fp: { sha256: sha(n), size: 1, durationSec: 10 }, source: 'C:/x' }; } });
    const p = queueImports([{ name: 'song7', path: 'C:/in/7.wav' }, { name: 'song8', path: 'C:/in/8.wav' }], slow);
    await new Promise((r) => setTimeout(r, 0));
    cancelImports();
    release();
    await p;
    expect(useApp.getState().songs.map((s) => s.name)).toEqual(['song1', 'song5']);   // song7 was cancelled mid-load, song8 never started
    expect(useImport.getState().running).toBe(false);
    expect(isAudioName('a.AIF')).toBe(true);
    expect(isAudioName('notes.txt')).toBe(false);
    void E;
  });
});
