import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectResolumeTimeline, getTimeline, relinkResolumeBindings, setResolumeLive, transferParameterToKeyframes, useResolumeTimeline } from './resolumeTimeline';
import { startResolumeRuntime } from './resolumeRuntime';
import { ARENA_STATIC, ARENA_TIMELINE } from './__fixtures__/resolumeTimeline';
import { allSongData, setActiveSong, songDataFor } from './state';
import type { Analysis } from './analysis';
import { clearHistory, undoDepth } from './notes';
import { useApp } from '@/store/app';
import { clearLog, logEntries } from '@/log/log';
import type { ResolumeNativeSnapshot } from './resolumeTimelineTypes';

/**
 * [0.64.0] Arena's phase sources: read in one go when the composition changes, the catalog rebuilt once with all of
 * them — and a lane is never moved off its dashboard dial because an answer is missing.
 */
const link = (id: number, value: number) => ({ id, valuetype: 'ParamRange', min: 0, max: 1, value });
/** the composition's Link 2 drives Exposure › Amount */
const COMPOSITION = { ...ARENA_TIMELINE, dashboard: { 'Link 1': link(401, 0.1), 'Link 2': link(402, 0.25) } };
const PHASES: Record<string, string> = { ...ARENA_STATIC, 401: 'static', 402: 'static', 302: 'dashboard' };

/** Arena behind the native side: its composition's generation, and its phase sources over the webserver */
function fakeArena() {
  const arena = {
    generation: 1, connected: true, armed: false, asked: [] as string[],
    /** the phase-source requests wait (hold) or fail (no answer) */
    hold: null as Promise<void> | null, fail: new Set<string>(),
  };
  const snapshot = (full: boolean): ResolumeNativeSnapshot => ({
    connected: arena.connected, connecting: false, armed: arena.armed, generation: arena.generation, positionSec: 0, playing: false, error: '', programReady: true,
    ...(full ? { composition: COMPOSITION, parameters: {}, phaseSources: {}, phaseMetadata: {} } : {}),
  } as ResolumeNativeSnapshot);
  const invoke = vi.fn(async (name: string, args: unknown[]) => {
    if (name === 'httpRequest') {
      const url = (args[0] as { url: string }).url;
      if (url.endsWith('/phase-source')) {
        const id = url.split('/').at(-2)!;
        arena.asked.push(id);
        if (arena.hold) await arena.hold;
        if (arena.fail.has(id)) return { ok: false, status: 0, body: '' };
        return { ok: true, status: 200, body: JSON.stringify(PHASES[id] === 'dashboard' ? { phase_source: 'dashboard', dial: 2 } : { phase_source: PHASES[id] ?? 'static', dial: null }) };
      }
      const id = url.split('/').at(-1)!;
      const p = useResolumeTimeline.getState().catalog?.parameters.find((q) => q.id === id);
      return { ok: !!p, status: p ? 200 : 404, body: p ? JSON.stringify({ id: p.id, valuetype: p.valueType, value: p.value, min: p.min, max: p.max }) : '' };
    }
    if (name === 'resolumeTimelineArm') { arena.armed = args[0] === true; return snapshot(false); }
    if (name === 'resolumeTimelineSnapshot') return snapshot(args[0] !== false);
    if (name === 'resolumeTimelineConnect') return snapshot(true);
    return snapshot(false);
  });
  window.__JUCE__ = { backend: { emitEvent: vi.fn(), addEventListener: vi.fn(), invoke } } as never;
  return arena;
}
const bound = () => { const b = getTimeline().bindings[0]; return `${b.owner.kind} ${b.propertyPath}`; };
const amount = () => useResolumeTimeline.getState().catalog?.parameters.find((p) => p.id === '302');
const rz = () => logEntries().filter((e) => e.src === 'resolume').map((e) => e.msg);

let arena: ReturnType<typeof fakeArena>;
let stop: (() => void) | null = null;
beforeEach(async () => {
  vi.useFakeTimers(); clearHistory(); allSongData().clear(); clearLog();
  for (const id of ['paper-moons', 'low-tide']) {
    const d = songDataFor(id);
    d.analysis = { beatDur: 0.5, dur: 20, totalBeats: 40, tempoMap: [{ start: 0, bpm: 120 }], beats: [], downbeats: [], sections: [] } as unknown as Analysis;
    d.kfTracks = []; d.paramGroups = [];
  }
  setActiveSong('paper-moons');
  useApp.setState({ songs: [], activeSong: 0 });
  useResolumeTimeline.setState({ live: false, busy: false, error: '', status: null, catalog: null, host: '127.0.0.1', port: 8080 });
  arena = fakeArena();
});
afterEach(() => { stop?.(); stop = null; vi.clearAllTimers(); vi.useRealTimers(); delete window.__JUCE__; });

describe('Arena phase sources', () => {
  it('CONNECT asks for each once and rebuilds the catalog once with all the answers', async () => {
    const catalogs = new Set<unknown>();
    const off = useResolumeTimeline.subscribe((s) => { if (s.catalog) catalogs.add(s.catalog); });
    await connectResolumeTimeline('127.0.0.1', 8080);
    off();
    expect(arena.asked.length).toBeGreaterThan(5);
    expect(new Set(arena.asked).size).toBe(arena.asked.length);
    expect(amount()).toMatchObject({ dashboardDialId: '402' });
    // the composition's, and the one with the phase sources
    expect(catalogs.size).toBe(2);
  });

  it('a changed composition is read again by itself: the dashboard links stay, the lane stays on its dial, LIVE goes on', async () => {
    await connectResolumeTimeline('127.0.0.1', 8080);
    await transferParameterToKeyframes('302');
    expect(bound()).toBe('composition dashboard/Link 2');
    stop = startResolumeRuntime();
    await vi.advanceTimersByTimeAsync(600);
    arena.asked.length = 0;
    const steps = undoDepth();
    // a clip added in Arena
    arena.generation = 2;
    await vi.advanceTimersByTimeAsync(1500);
    expect(new Set(arena.asked).size).toBe(arena.asked.length);
    expect(arena.asked).toContain('302');
    expect(amount()).toMatchObject({ dashboardDialId: '402' });
    // the song left and opened again relinks it
    setActiveSong('low-tide');
    await vi.advanceTimersByTimeAsync(100);
    setActiveSong('paper-moons');
    await vi.advanceTimersByTimeAsync(100);
    expect(bound()).toBe('composition dashboard/Link 2');
    expect(undoDepth()).toBe(steps);
    const on = setResolumeLive(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(await on).toBe(true);
    expect(rz().join('\n')).not.toMatch(/no longer follows|Checking/);
  });

  it('a composition change first seen by another call than the poll is read as well', async () => {
    await connectResolumeTimeline('127.0.0.1', 8080);
    stop = startResolumeRuntime();
    await vi.advanceTimersByTimeAsync(600);
    arena.generation = 2;
    arena.asked.length = 0;
    // LIVE OFF brings a short snapshot, with the new generation and no composition
    await setResolumeLive(false);
    expect(useResolumeTimeline.getState().status?.generation).toBe(2);
    await vi.advanceTimersByTimeAsync(1500);
    expect(arena.asked).toContain('302');
    expect(amount()).toMatchObject({ dashboardDialId: '402' });
  });

  it('a lane whose parameter gave no answer stays where it is, and is linked once the answer is in', async () => {
    await connectResolumeTimeline('127.0.0.1', 8080);
    await transferParameterToKeyframes('302');
    const steps = undoDepth();
    arena.fail.add('302');
    await connectResolumeTimeline('127.0.0.1', 8080);
    expect(amount()).toMatchObject({ static: false });
    expect(relinkResolumeBindings()).toBe(0);
    expect(bound()).toBe('composition dashboard/Link 2');
    expect(undoDepth()).toBe(steps);
    // the dial let go in Arena while the answer was missing: the next read says so, and the lane follows
    PHASES[302] = 'static';
    try {
      arena.fail.clear();
      stop = startResolumeRuntime();
      arena.generation = 2;
      await vi.advanceTimersByTimeAsync(1500);
      expect(bound()).toBe('effect params/Amount');
      expect(rz()).toContain('Exposure › Amount keys its parameter again — it no longer follows a dashboard dial');
    } finally { PHASES[302] = 'dashboard'; }
  });

  it('a composition that changes again while its phase sources are read: the older read ends, the newer one counts', async () => {
    await connectResolumeTimeline('127.0.0.1', 8080);
    stop = startResolumeRuntime();
    await vi.advanceTimersByTimeAsync(600);
    let release: () => void = () => undefined;
    arena.hold = new Promise<void>((r) => { release = r; });
    arena.asked.length = 0;
    arena.generation = 2;
    await vi.advanceTimersByTimeAsync(600);
    const waiting = arena.asked.length;
    expect(waiting).toBe(6);
    arena.hold = null;
    arena.generation = 3;
    await vi.advanceTimersByTimeAsync(600);
    const n = arena.asked.length;
    release();
    await vi.advanceTimersByTimeAsync(600);
    // the six that waited ask for nothing more
    expect(arena.asked.length).toBe(n);
    expect(amount()).toMatchObject({ dashboardDialId: '402' });
  });

  it('LIVE reads off when Arena goes away, also in the moment the native side still calls itself armed', async () => {
    await connectResolumeTimeline('127.0.0.1', 8080);
    await transferParameterToKeyframes('302');
    const on = setResolumeLive(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(await on).toBe(true);
    stop = startResolumeRuntime();
    arena.connected = false;
    await vi.advanceTimersByTimeAsync(600);
    arena.armed = false;
    await vi.advanceTimersByTimeAsync(2000);
    expect(useResolumeTimeline.getState().live).toBe(false);
    expect(rz().filter((m) => m.startsWith('LIVE OFF'))).toHaveLength(1);
  });
});
