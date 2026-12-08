import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readShowContext, resetShowContextForTest } from './showCheckContext';
import { noteBridgeRtt, noteFrame, resetMachineHealthForTest } from './machineHealth';
import { useApp } from '@/store/app';
import { useSettings, defaultSettings } from '@/settings/settings';
import { useLyrics } from './lyrics';
import { useStemEngine } from './stemEngine';
import { useEssentia } from './essentia';
import { useImport } from './importQueue';
import { useRealtime } from './realtime';

/**
 * 0.40.0 SHOW CHECK's machine slice: machine health's window over the last minute, the heavy jobs StruKture itself runs
 * (each named in plain words) and the OSC send interval — read, never written.
 */
const broken = vi.hoisted(() => ({ on: false }));
vi.mock('./machineHealth', async (importOriginal) => {
  const real = await importOriginal<typeof import('./machineHealth')>();
  return { ...real, machineWindow: (now: number) => { if (broken.on) throw new Error('the ring could not be read'); return real.machineWindow(now); } };
});

const opts = { deep: false, operator: false, hidden: false };
const saved = { lyrics: useLyrics.getState(), engine: useStemEngine.getState(), ess: useEssentia.getState(), imp: useImport.getState(), rt: useRealtime.getState() };

beforeEach(() => {
  broken.on = false;
  resetShowContextForTest();
  resetMachineHealthForTest();
  useSettings.getState().replace({ ...defaultSettings(), oscMs: 40 });
  useApp.setState({ songs: [], activeSong: 0 });
  for (const name of ['Opener', 'Closer']) useApp.getState().addSong({ name, dur: 20, bpm: 120, nEv: 0, source: '' }, { activate: false });
});
afterEach(() => {
  vi.restoreAllMocks();
  useLyrics.setState(saved.lyrics, true); useStemEngine.setState(saved.engine, true); useEssentia.setState(saved.ess, true); useImport.setState(saved.imp, true); useRealtime.setState(saved.rt, true);
  useApp.setState({ songs: [], activeSong: 0 });
  resetMachineHealthForTest();
});

describe('readMachineSlice', () => {
  it('carries machine health\'s window: the pauses while the show streamed, the engine\'s answers', async () => {
    // the clock pinned: on a fresh runner the page can be under 3 s old, and a frame stamped before it started is outside the window
    const now = 120_000;
    vi.spyOn(performance, 'now').mockReturnValue(now);
    for (let t = now - 3000; t < now - 2000; t += 16) noteFrame(t, true, true);
    noteFrame(now - 1500, true, true);
    for (let k = 0; k < 3; k++) noteBridgeRtt('timecodeSnapshot', now - 1000 + k * 100, now - 995 + k * 100);
    const c = await readShowContext(opts);
    expect(c.failed.machine).toBeUndefined();
    expect(c.machine.pauses).toHaveLength(1);
    expect(c.machine.pauses[0]).toMatchObject({ playing: true, cause: '' });
    expect(c.machine.pauses[0].ms).toBeGreaterThanOrEqual(480);
    expect(c.machine.host.samples).toBe(3);
    expect(c.machine).toMatchObject({ heavy: [], sendIntervalMs: 40 });
  });

  it('the heavy jobs StruKture runs now, in plain words', async () => {
    const [a, b] = useApp.getState().songs;
    useApp.getState().setJob(0, 'stems', 'RUNNING…');
    useLyrics.setState({ busy: true });
    useEssentia.setState({ job: { songId: b.id, jobId: 'j1', progress: 0.2, state: 'running', error: '' }, batch: null });
    const c = await readShowContext(opts);
    expect(c.machine.heavy).toEqual([`separating "${a.name}" into stems`, 'transcribing lyrics', 'analysing "Closer" in ESSENTIA']);
    // ANALYZE ALL is the job then, not the song it is on; the stem engine being set up; an import
    useEssentia.setState({ batch: { running: true, again: false, total: 2, done: 0, current: 'Closer', skipped: 0, failed: [], cancelled: false } });
    useStemEngine.setState({ state: 'installing' });
    useImport.setState({ running: true });
    useLyrics.setState({ busy: false });
    useApp.getState().setJob(0, 'stems', 'DONE');
    expect((await readShowContext(opts)).machine.heavy).toEqual(['setting up the stem engine', 'analysing the set list in ESSENTIA', 'importing songs']);
  });

  it('the send interval falls back to 66 ms', async () => {
    useSettings.getState().update('oscMs', 0);
    expect((await readShowContext(opts)).machine.sendIntervalMs).toBe(66);
  });

  it('a window that cannot be read: the machine slice failed, its checks say NOT CHECKED, the rest is read', async () => {
    broken.on = true;
    const c = await readShowContext(opts);
    expect(c.failed.machine).toBe('the ring could not be read');
    expect(c.machine).toMatchObject({ windowMs: 0, pauses: [], heavy: [] });
    expect(c.failed.decks).toBeUndefined();
    expect(c.failed.integrations).toBeUndefined();
  });

  it('only reads: no store it looks at changes', async () => {
    useApp.getState().setJob(1, 'stems', 'RUNNING…');
    const before = JSON.stringify([useApp.getState().songs, useLyrics.getState(), useStemEngine.getState(), useEssentia.getState(), useImport.getState(), useRealtime.getState().snapshot]);
    await readShowContext(opts);
    expect(JSON.stringify([useApp.getState().songs, useLyrics.getState(), useStemEngine.getState(), useEssentia.getState(), useImport.getState(), useRealtime.getState().snapshot])).toBe(before);
  });
});
