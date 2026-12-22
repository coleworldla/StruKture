import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cancelImports, isAudioName, queueImports, useImport, type ImportDeps, type Loaded } from './importQueue';
import { E, allSongData, setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import { newProject } from './project';
import { clearLog, logEntries } from '@/log/log';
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
  setActiveSong(null);
  allSongData().clear();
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

  it('stops when another show opens: nothing of the closed show\'s import reaches it, and its own import runs [0.64.0]', async () => {
    let decoded: () => void = () => {}, analysed: () => void = () => {};
    const slow = deps({
      analyze: async () => { await new Promise<void>((r) => { analysed = r; }); return fakeAnalysis(); },
    });
    const files = ['song21', 'song22', 'song23'].map((name) => ({ name, path: `C:/in/${name}.wav` }));
    // closed while the first song is analysed (it is in the closed show), with two more to come
    const first = queueImports(files, slow);
    await vi.waitFor(() => expect(useApp.getState().songs[0]?.jobs.analyze).toBe('RUNNING…'));
    clearLog();
    await newProject();
    expect(useImport.getState()).toMatchObject({ running: false, current: '' });
    expect(logEntries().filter((e) => e.level === 'warn' && e.msg.includes('import stopped')).map((e) => e.msg)).toEqual(['import stopped — the show it was for was closed · 2 files not added']);
    // the next show holds the same song, and imports one of its own
    const id = `song_${sha(21).slice(0, 12)}`;
    useApp.getState().addSong({ id, name: 'Night Signal', dur: 10, bpm: 98, nEv: 3, source: 'C:/other/night.wav' }, { activate: true });
    const next = deps();
    const second = queueImports([{ name: 'song29', path: 'C:/in/song29.wav' }], next);
    analysed();
    await Promise.all([first, second]);
    expect(useApp.getState().songs.map((s) => [s.name, s.bpm, s.jobs.analyze])).toEqual([['Night Signal', 98, '—'], ['song29', 120, 'DONE']]);
    expect(slow.activated).toEqual([]);
    expect(useImport.getState()).toMatchObject({ running: false, total: 1, done: 1, failed: [], skipped: 0 });
    // closed while a file is still read
    const third = queueImports(files.slice(1), deps({ load: async () => { await new Promise<void>((r) => { decoded = r; }); return { buffer: buf(), fp: { sha256: sha(22), size: 1, durationSec: 10 }, source: 'C:/in/song22.wav' }; } }));
    await new Promise((r) => setTimeout(r, 0));
    await newProject();
    decoded();
    await third;
    expect(useApp.getState().songs).toEqual([]);
  });

  it('a set list reordered while a song is analysed: the results, and the active row, are the song\'s own [0.64.0]', async () => {
    useApp.getState().addSong({ id: 'song_glass', name: 'Glass Harbor', dur: 60, bpm: 98, nEv: 3, source: 'C:/in/glass.wav' }, { activate: true });
    let analysed: () => void = () => {};
    const run = queueImports([{ name: 'song4', path: 'C:/in/song4.wav' }], deps({ analyze: async () => { await new Promise<void>((r) => { analysed = r; }); return fakeAnalysis(); } }));
    await vi.waitFor(() => expect(useApp.getState().songs[1]?.jobs.analyze).toBe('RUNNING…'));
    useApp.getState().reorderSong(1, 0);
    analysed();
    await run;
    expect(useApp.getState().songs.map((s) => [s.name, s.bpm, s.jobs.analyze])).toEqual([['song4', 120, 'DONE'], ['Glass Harbor', 98, '—']]);
  });

  it('a song removed while its library record is read leaves the others alone [0.64.0]', async () => {
    const lib = await import('./libraryStore');
    const restore = vi.spyOn(lib, 'restoreFromLibrary');
    let record: () => void = () => {};
    restore.mockImplementationOnce(async () => { await new Promise<void>((r) => { record = r; }); return null; });
    try {
      const run = queueImports([{ name: 'song6', path: 'C:/in/song6.wav' }], deps());
      await vi.waitFor(() => expect(useApp.getState().songs).toHaveLength(1));
      useApp.getState().removeSong(0);
      useApp.getState().addSong({ id: 'song_glass', name: 'Glass Harbor', dur: 60, bpm: 98, nEv: 3, source: 'C:/in/glass.wav' }, { activate: true });
      record();
      await run;
      expect(useApp.getState().songs.map((s) => [s.name, s.bpm, s.jobs.analyze])).toEqual([['Glass Harbor', 98, '—']]);
      expect(useImport.getState().failed).toEqual([]);
    } finally { restore.mockRestore(); }
  });
});
