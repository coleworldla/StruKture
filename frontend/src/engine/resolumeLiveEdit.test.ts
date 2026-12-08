import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addClipPlacement, addRow, getTimeline, moveClipPlacement, setResolumeCatalogForTesting, setResolumeLive, useResolumeTimeline } from './resolumeTimeline';
import { startResolumeRuntime } from './resolumeRuntime';
import { readResolumeCatalog } from './resolumeCatalog';
import { ARENA_STATIC, ARENA_TIMELINE } from './__fixtures__/resolumeTimeline';
import { allSongData, setActiveSong, songDataFor } from './state';
import type { Analysis } from './analysis';
import { clearHistory, undo } from './notes';
import { useApp } from '@/store/app';
import type { ResolumeNativeProgram, ResolumeNativeSnapshot } from './resolumeTimelineTypes';

const status: ResolumeNativeSnapshot = { connected: true, connecting: false, generation: 3, armed: false, positionSec: 0, playing: false, error: '', programReady: true };

/** a native side that arms, takes programs (refusing them when `refuse` says so) and reports what it holds */
function nativeBridge(refuse: (program: ResolumeNativeProgram) => string = () => '') {
  let armed = false;
  const programs: ResolumeNativeProgram[] = [];
  let finishArm: (() => void) | null = null;
  let holdArm = false;
  const invoke = vi.fn((name: string, args: unknown[]) => {
    if (name === 'resolumeTimelineProgram') {
      const program = args[0] as ResolumeNativeProgram, error = refuse(program);
      if (!error) programs.push(program);
      return { ...status, armed, error };
    }
    if (name === 'resolumeTimelineArm') {
      if (args[0] === true && holdArm) return new Promise<ResolumeNativeSnapshot>(resolve => { finishArm = () => { armed = true; resolve({ ...status, armed }); }; });
      armed = args[0] === true;
    }
    return { ...status, armed };
  });
  window.__JUCE__ = { backend: { emitEvent: vi.fn(), addEventListener: vi.fn(), invoke } };
  return { invoke, programs, hold: () => { holdArm = true; }, finish: () => finishArm?.() };
}
const disarms = (invoke: ReturnType<typeof vi.fn>) => invoke.mock.calls.filter(c => c[0] === 'resolumeTimelineArm' && (c[1] as unknown[])[0] === false).length;

let stop: (() => void) | null = null;
beforeEach(() => {
  delete window.__JUCE__;
  vi.useFakeTimers(); clearHistory(); allSongData().clear();
  const d = songDataFor('live-edit');
  d.analysis = { beatDur: 0.5, dur: 20, totalBeats: 30, tempoMap: [{ start: 0, bpm: 120 }], beats: [], downbeats: [], sections: [] } as unknown as Analysis;
  d.kfTracks = []; d.paramGroups = [];
  setActiveSong('live-edit');
  useApp.setState({ songs: [], activeSong: 0 });
  useResolumeTimeline.setState({ live: false, busy: false, error: '', selectedPlacementId: null, status, host: '127.0.0.1', port: 8080 });
  setResolumeCatalogForTesting(readResolumeCatalog(ARENA_TIMELINE, ARENA_STATIC));
});
afterEach(() => { stop?.(); stop = null; delete window.__JUCE__; vi.clearAllTimers(); vi.useRealTimers(); });

describe('editing the arrangement while LIVE', () => {
  it('a moved block goes to Arena as a new program and LIVE stays on — undo too', async () => {
    const row = addRow()!, clip = addClipPlacement('200', row, 2)!;
    const native = nativeBridge();
    const armed = setResolumeLive(true); await vi.advanceTimersByTimeAsync(100);
    expect(await armed).toBe(true);
    stop = startResolumeRuntime();
    await vi.advanceTimersByTimeAsync(400);
    expect(native.programs).toHaveLength(1);
    expect(moveClipPlacement(clip, 6)).toBe(true);
    expect(useResolumeTimeline.getState().live).toBe(true);
    await vi.advanceTimersByTimeAsync(400);
    expect(native.programs).toHaveLength(2);
    expect(native.programs[1].placements[0]).toMatchObject({ id: clip, startSec: 6 });
    expect(undo()).toBe(true);
    await vi.advanceTimersByTimeAsync(400);
    expect(native.programs.at(-1)!.placements[0].startSec).toBe(2);
    expect(disarms(native.invoke)).toBe(0);
    expect(useResolumeTimeline.getState()).toMatchObject({ live: true, error: '' });
  });
  it('an edit Arena cannot take turns LIVE off and says why', async () => {
    const row = addRow()!, clip = addClipPlacement('200', row, 2)!;
    const native = nativeBridge(program => program.placements[0]?.startSec === 6 ? 'The Resolume program uses a stale connection or deck. Refresh bindings.' : '');
    const armed = setResolumeLive(true); await vi.advanceTimersByTimeAsync(100);
    expect(await armed).toBe(true);
    stop = startResolumeRuntime();
    await vi.advanceTimersByTimeAsync(400);
    moveClipPlacement(clip, 6);
    await vi.advanceTimersByTimeAsync(400);
    expect(disarms(native.invoke)).toBe(1);
    expect(useResolumeTimeline.getState().live).toBe(false);
    expect(useResolumeTimeline.getState().error).toBe('LIVE is off — The Resolume program uses a stale connection or deck. Refresh bindings.');
  });
  it('an edit made while LIVE was arming is sent once it is on', async () => {
    const row = addRow()!, clip = addClipPlacement('200', row, 2)!;
    const native = nativeBridge();
    native.hold();
    stop = startResolumeRuntime();
    const armed = setResolumeLive(true); await vi.advanceTimersByTimeAsync(0);
    moveClipPlacement(clip, 8);
    native.finish();
    expect(await armed).toBe(true);
    expect(native.programs.map(p => p.placements[0].startSec)).toEqual([2]);
    await vi.advanceTimersByTimeAsync(400);
    expect(native.programs.map(p => p.placements[0].startSec)).toEqual([2, 8]);
    expect(getTimeline().placements[0].startSec).toBe(8);
    expect(useResolumeTimeline.getState().live).toBe(true);
  });
});
