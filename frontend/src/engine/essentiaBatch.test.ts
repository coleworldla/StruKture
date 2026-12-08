/**
 * ANALYZE ALL [0.35.1] against a fake host: the set list's songs without a current ESSENTIA analysis, one after another
 * (AGAIN: all of them), a song without its audio named and skipped, a failing song named while the rest go on, CANCEL
 * stopping it, and every analysed song loaded for the decks and ESS· when it is done.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EssSongFile } from './essentia';

const files = new Map<string, EssSongFile>();
const started: string[] = [];
const failing = new Set<string>();
let slow = false;
const jobs = new Map<string, { out: string; path: string; polls: number; cancelled: boolean }>();

const fileFor = (path: string): EssSongFile => ({
  format: 'strukture-essentia', version: 1, essentia: 'test', tag: '', settings: {}, source: { path, channel: 'stereo', sampleRate: 44100, duration: 10 },
  bpm: 120, bpmConfidence: 0.9, beats: [0.5], onsets: [0.5], key: 'C', scale: 'major', keyStrength: 0.8, loudness: { integrated: -10, range: 4, peak: 0.9 },
  curves: { fps: 10, names: ['momentary'], values: [[-10, -10]] },
});

const native = {
  invoke: vi.fn(async (name: string, args: unknown[] = []) => {
    if (name === 'essentiaSongStart') {
      const o = args[0] as { path: string; out: string };
      const id = `ess-${jobs.size + 1}`;
      jobs.set(id, { out: o.out, path: o.path, polls: 0, cancelled: false });
      started.push(o.path);
      return { ok: true, jobId: id };
    }
    if (name === 'essentiaSongStatus') {
      const j = jobs.get(String(args[0]))!;
      j.polls++;
      if (j.cancelled) return { ok: true, state: 'cancelled', progress: 0.3, error: 'cancelled' };
      if (slow && j.polls < 4) return { ok: true, state: 'running', progress: 0.5, error: '' };
      if (failing.has(j.path)) return { ok: true, state: 'error', progress: 0.1, error: 'could not read it' };
      files.set(j.out, fileFor(j.path));
      return { ok: true, state: 'done', progress: 1, error: '', summary: { bpm: 120, key: 'C', scale: 'major', integrated: -10, onsets: 1 } };
    }
    if (name === 'essentiaSongCancel') { const j = jobs.get(String(args[0])); if (j) j.cancelled = true; return { ok: true }; }
    return { ok: true };
  }),
};

vi.mock('@/bridge/juce', async (importOriginal) => ({ ...await importOriginal<typeof import('@/bridge/juce')>(), isNative: () => true, invoke: native.invoke }));
vi.mock('./libraryStore', async (importOriginal) => ({
  ...await importOriginal<typeof import('./libraryStore')>(),
  libraryIndex: async () => [],
  songDirFor: async (id: string) => `C:/Songs/${id}`,
  songEntry: (id: string) => ({ dir: `C:/Songs/${id}`, record: {}, recordPath: '' }),
  readJsonFast: async (path: string) => files.get(path.replace(/\\/g, '/')) ?? null,
}));
vi.mock('@/persist/fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/persist/fs')>();
  return { ...real, exists: async (p: string) => files.has(p.replace(/\\/g, '/')), readJson: async (p: string) => files.get(p.replace(/\\/g, '/')) ?? null };
});

const { analyzeAllEss, cancelAllEss, essSong, resetEssentiaForTest, setEssSongForTest, songFromFile, useEssentia } = await import('./essentia');
const { useApp } = await import('@/store/app');

beforeEach(() => {
  files.clear(); started.length = 0; failing.clear(); jobs.clear(); slow = false;
  resetEssentiaForTest();
  useApp.setState({ songs: [], activeSong: 0 });
  for (const n of ['One', 'Two', 'Three']) useApp.getState().addSong({ name: n, dur: 10, bpm: 120, nEv: 0, source: `C:\\Show\\${n}.wav` });
  useApp.getState().addSong({ name: 'Lost', dur: 10, bpm: 120, nEv: 0, source: '' });
});
afterEach(() => resetEssentiaForTest());

const ids = () => useApp.getState().songs.map((s) => s.id);

describe('ANALYZE ALL', () => {
  it('analyses the songs without an analysis, one after another, skips one that has it and names one without audio', async () => {
    setEssSongForTest(ids()[1], songFromFile(fileFor('C:\\Show\\Two.wav')));
    const b = await analyzeAllEss();
    expect(started).toEqual(['C:\\Show\\One.wav', 'C:\\Show\\Three.wav']);
    expect(b).toMatchObject({ running: false, total: 2, done: 2, skipped: 1, cancelled: false });
    expect(b.failed).toEqual([{ name: 'Lost', error: 'no audio file' }]);
    expect(ids().slice(0, 3).every((id) => essSong(id))).toBe(true);   // loaded for the decks and ESS·
  });

  it('AGAIN analyses every song, the ones that had it too', async () => {
    setEssSongForTest(ids()[1], songFromFile(fileFor('C:\\Show\\Two.wav')));
    const b = await analyzeAllEss(true);
    expect(started).toHaveLength(3);
    expect(b).toMatchObject({ total: 3, done: 3, skipped: 0, again: true });
  });

  it('a song that fails is named and the rest go on', async () => {
    failing.add('C:\\Show\\Two.wav');
    const b = await analyzeAllEss();
    expect(started).toHaveLength(3);
    expect(b.done).toBe(2);
    expect(b.failed.map((f) => f.name)).toEqual(['Lost', 'Two']);
    expect(b.failed[1].error).toBe('could not read it');
  });

  it('CANCEL stops the song being analysed and starts no other', async () => {
    slow = true;
    const run = analyzeAllEss();
    await vi.waitFor(() => expect(useEssentia.getState().job?.state).toBe('running'), { timeout: 2000 });
    await cancelAllEss();
    const b = await run;
    expect(started).toHaveLength(1);
    expect(b).toMatchObject({ running: false, cancelled: true, done: 0 });
    expect(b.failed.map((f) => f.name)).toEqual(['Lost']);
  });

  it('runs once at a time', async () => {
    slow = true;
    const first = analyzeAllEss();
    await vi.waitFor(() => expect(useEssentia.getState().batch?.running && useEssentia.getState().batch?.total).toBe(3), { timeout: 2000 });
    const second = await analyzeAllEss();
    expect(second.running).toBe(true);               // the one already running, not a second
    await first;
    expect(started).toHaveLength(3);
  }, 15000);
});
