// @vitest-environment jsdom
/** [0.64.0] Building a spectrogram asks for no redraw of the whole app per step (ANALYZE ran at 25 fps until it was done) and leaves the project saved: it is a cache, not work. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Analysis } from './analysis';

const full = vi.hoisted(() => ({ asks: 0 }));
vi.mock('./tick', async (orig) => { const m = await orig<typeof import('./tick')>(); return { ...m, markDirty: () => { full.asks++; m.markDirty(); } }; });
import { buildSpectro, bumpBands, useBands } from './bands';
import { E, allSongData, setActiveSong, songDataFor } from './state';
import { useProject } from './projectStore';
import { useApp } from '@/store/app';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';

const SR = 8000, DUR = 8;
beforeEach(() => {
  setFileStore(new MemoryFileStore()); allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().addSong({ id: 'a', name: 'Paper Moons', dur: DUR, bpm: 120, nEv: 0, source: '' });
  const data = Float32Array.from({ length: SR * DUR }, (_, i) => Math.sin(i / 3));
  const f = new Float32Array(DUR * 30).fill(0.5);
  Object.assign(songDataFor('a'), {
    buffer: { numberOfChannels: 1, length: data.length, sampleRate: SR, duration: DUR, getChannelData: () => data } as unknown as AudioBuffer,
    analysis: { dur: DUR, sr: SR, bpm: 120, beatDur: 0.5, totalBeats: 16, beats: [0], downbeats: [0], C: { full: f }, events: {}, allEvents: [], bassNotes: [], sections: [] } as unknown as Analysis,
  });
  setActiveSong('a');
});
afterEach(() => { allSongData().clear(); E.A = null; E.songId = null; });

it('builds without a full redraw per step or an unsaved mark, and still tells the header', async () => {
  useProject.setState({ dirty: false });
  const rev = useBands.getState().rev;
  full.asks = 0;
  buildSpectro();
  expect(useBands.getState().rev).toBeGreaterThan(rev);
  await vi.waitFor(() => expect(songDataFor('a').spec).toBeTruthy(), { timeout: 10_000, interval: 5 });
  expect(full.asks).toBeLessThanOrEqual(1);           // the end's own frame: the band curves are new
  expect(useProject.getState().dirty).toBe(false);
  bumpBands();
  expect(useProject.getState().dirty).toBe(true);
});
