import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Analysis } from './analysis';
import { autoNotes, buildSpectro } from './bands';
import { clearHistory, undoDepth } from './notes';
import { E, allSongData, setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import { logEntries } from '@/log/log';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';

/** ⚡ AUTO pressed before the spectrogram is ready writes its notes to the song it was pressed on, or to none [0.64.0]. */
const SR = 8000, DUR = 2;
function buffer(): AudioBuffer {
  const data = new Float32Array(SR * DUR);
  for (let i = 0; i < data.length; i++) data[i] = i % (SR / 2) < SR / 10 ? Math.sin((2 * Math.PI * 1000 * i) / SR) : 0;   // four bursts
  return { numberOfChannels: 1, length: data.length, sampleRate: SR, duration: DUR, getChannelData: () => data } as unknown as AudioBuffer;
}
function analysis(): Analysis {
  const f = new Float32Array(60).fill(0.5);
  return { dur: DUR, sr: SR, bpm: 120, beatDur: 0.5, totalBeats: 4, beats: [0, 0.5, 1, 1.5], downbeats: [0], wpk: f, flux: f, pitchData: f,
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [], sections: [{ start: 0, end: DUR, name: 'Song', e: 0.5, color: '#fff' }] } as unknown as Analysis;
}
const ready = (id: string) => vi.waitFor(() => expect(songDataFor(id).spec).toBeTruthy(), { timeout: 10_000, interval: 10 });
const said = (from: number) => logEntries().filter((e) => e.id > from).map((e) => e.msg);
let mark = 0;

beforeEach(() => {
  setFileStore(new MemoryFileStore());
  allSongData().clear();
  clearHistory();
  useApp.setState({ songs: [], activeSong: 0 });
  for (const [id, name] of [['a', 'Paper Moons'], ['b', 'Low Tide']]) {
    useApp.getState().addSong({ id, name, dur: DUR, bpm: 120, nEv: 0, source: '' });
    Object.assign(songDataFor(id), { buffer: buffer(), analysis: analysis() });
  }
  setActiveSong('a');
  E.lanes = [{ name: 'Mid', color: '#5b9bd5' }];
  mark = logEntries().at(-1)?.id ?? 0;
});
afterEach(() => { allSongData().clear(); E.A = null; E.songId = null; });

describe('⚡ AUTO before the spectrogram is ready', () => {
  it('makes the song\'s notes once it is', async () => {
    autoNotes();
    expect(songDataFor('a').notes).toHaveLength(0);
    await ready('a');
    expect(songDataFor('a').notes.length).toBeGreaterThan(0);
  });

  it('another song active by then: no song gets the notes, the LOG says so, and the next song\'s spectrogram makes none', async () => {
    autoNotes();
    setActiveSong('b');
    await ready('a');
    expect(said(mark).some((m) => m.includes('"Paper Moons"') && m.includes('⚡ AUTO'))).toBe(true);
    buildSpectro();
    await ready('b');
    expect(songDataFor('b').notes).toHaveLength(0);
    expect(songDataFor('a').notes).toHaveLength(0);
    expect(undoDepth()).toBe(0);
    setActiveSong('a');
    autoNotes();
    expect(songDataFor('a').notes.length).toBeGreaterThan(0);
  });

  it('pressed on both songs: each gets its own', async () => {
    autoNotes();
    setActiveSong('b');
    autoNotes();
    setActiveSong('a');
    await ready('a');
    await ready('b');
    expect(songDataFor('a').notes.length).toBeGreaterThan(0);
    expect(songDataFor('b').notes).toHaveLength(0);              // not active when its own was ready: dropped, said
    expect(said(mark).some((m) => m.includes('"Low Tide"') && m.includes('⚡ AUTO'))).toBe(true);
  });
});
