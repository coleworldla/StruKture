import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addClipPlacement, addEffectWindow, addRow, deleteRow, moveRow, duplicateClipPlacement, getTimeline, moveClipPlacement, resizeClipPlacement, setResolumeCatalogForTesting, setResolumeLive, transferParameterToKeyframes, useResolumeTimeline } from './resolumeTimeline';
import { readResolumeCatalog } from './resolumeCatalog';
import { ARENA_STATIC, ARENA_TIMELINE } from './__fixtures__/resolumeTimeline';
import { allSongData, E, setActiveSong, songDataFor } from './state';
import type { Analysis } from './analysis';
import { clearHistory, redo, undo } from './notes';
import { useApp } from '@/store/app';
import { registerMock } from '@/bridge/juce';
import { beatToSeconds, secondsToBeat } from './tempoMap';
import { emptyResolumeTimeline, sanitizeResolumeTimeline } from './resolumeTimelineTypes';
import type { ResolumeNativeSnapshot } from './resolumeTimelineTypes';

beforeEach(() => {
  delete window.__JUCE__;
  vi.useFakeTimers(); clearHistory(); allSongData().clear();
  const d = songDataFor('resolume-test');
  d.analysis = { beatDur: 0.5, dur: 20, totalBeats: 30, tempoMap: [{ start: 0, bpm: 120 }, { start: 5, bpm: 60 }], beats: [], downbeats: [], sections: [] } as unknown as Analysis;
  d.kfTracks = []; d.paramGroups = [];
  setActiveSong('resolume-test');
  useApp.setState({ songs: [], activeSong: 0 });
  useResolumeTimeline.setState({ live: false, selectedPlacementId: null, status: null, host: '127.0.0.1', port: 8080 });
  setResolumeCatalogForTesting(readResolumeCatalog(ARENA_TIMELINE, ARENA_STATIC));
  registerMock('httpRequest', async args => {
    const url = (args[0] as { url: string }).url;
    if (url.endsWith('/phase-source')) return { status: 200, body: '{"phase_source":"static"}' };
    const p = useResolumeTimeline.getState().catalog?.parameters.find(parameter => parameter.id === url.split('/').at(-1));
    return { status: p ? 200 : 404, body: p ? JSON.stringify({ id: p.id, valuetype: p.valueType, value: p.value, min: p.min, max: p.max, options: p.options }) : '' };
  });
});
afterEach(() => { delete window.__JUCE__; void setResolumeLive(false); vi.clearAllTimers(); vi.useRealTimers(); });

describe('Resolume timeline editing and transfer', () => {
  it('rows are free lanes: any clip on any row, moved between rows, one undo a drop', () => {
    const row = addRow()!, other = addRow()!, clip = addClipPlacement('200', row, 2)!;
    expect(getTimeline().placements[0]).toMatchObject({ id: clip, rowId: row, layerId: '100' });
    expect(undo()).toBe(true); expect(getTimeline().placements).toEqual([]);
    expect(redo()).toBe(true); expect(getTimeline().placements[0].id).toBe(clip);
    // the same clip on another row, later: fine
    const later = addClipPlacement('200', other, 8)!;
    expect(later).toBeTruthy();
    // moved into the other row
    expect(moveClipPlacement(clip, 2, other)).toBe(true);
    expect(getTimeline().placements.find((p) => p.id === clip)?.rowId).toBe(other);
  });

  it('never plays two clips on one Arena layer at once, whatever rows they sit on', () => {
    const a = addRow()!, b = addRow()!;
    expect(addClipPlacement('200', a, 2)).toBeTruthy();
    expect(addClipPlacement('200', b, 3)).toBeNull();
    expect(useResolumeTimeline.getState().error).toContain('Arena plays one clip per layer');
    expect(addClipPlacement('200', a, 3)).toBeNull();
    expect(useResolumeTimeline.getState().error).toContain('cannot overlap in one row');
  });

  it('reorders the layers, in one undo', () => {
    const a = addRow('A')!, b = addRow('B')!, c = addRow('C')!;
    expect(moveRow(c, 0)).toBe(true);
    expect(getTimeline().rows.map((r) => r.id)).toEqual([c, a, b]);
    expect(moveRow(c, 99)).toBe(true);
    expect(getTimeline().rows.map((r) => r.id)).toEqual([a, b, c]);
    expect(undo()).toBe(true);
    expect(getTimeline().rows.map((r) => r.id)).toEqual([c, a, b]);
  });
  it('transfers ordinary parameter lanes once per placement and preserves seconds when moving across a tempo change', async () => {
    const row = addRow()!, p = addClipPlacement('200', row, 2)!;
    const lane = await transferParameterToKeyframes('204', p);
    expect(lane).toBeTruthy(); expect(E.paramGroups[0].components[0].constantValue).toBe(0.5);
    expect(await transferParameterToKeyframes('204', p)).toBe(lane);
    expect(E.kfTracks).toHaveLength(1);
    E.kfTracks[0].keys = [[secondsToBeat(E.A!, 3), 0.4], [secondsToBeat(E.A!, 3.5), 0.9]];
    expect(moveClipPlacement(p, 8)).toBe(true);
    expect(E.kfTracks[0].keys.map(k => beatToSeconds(E.A!, k[0]))).toEqual([9, 9.5]);
    expect(undo()).toBe(true); expect(E.kfTracks[0].keys.map(k => beatToSeconds(E.A!, k[0]))).toEqual([3, 3.5]);
    expect(redo()).toBe(true); expect(getTimeline().placements[0].startSec).toBe(8);
  });
  it('keeps trimmed automation and duplicates independent group/lane identities', async () => {
    const row = addRow()!, p = addClipPlacement('200', row, 2)!;
    await transferParameterToKeyframes('204', p);
    E.kfTracks[0].keys = [[6, 0.25]];
    expect(resizeClipPlacement(p, 2.5, 4)).toBe(true);
    expect(E.kfTracks[0].keys).toEqual([[6, 0.25]]);
    const duplicate = duplicateClipPlacement(p, 7)!;
    expect(duplicate).toBeTruthy(); expect(E.kfTracks).toHaveLength(2); expect(E.paramGroups).toHaveLength(2);
    const b = getTimeline().bindings.find(x => x.scopeId === duplicate)!;
    expect(b.trackIds[0]).not.toBe(getTimeline().bindings[0].trackIds[0]);
    E.kfTracks[1].keys[0][1] = 0.99;
    expect(E.kfTracks[0].keys[0][1]).toBe(0.25);
  });
  it('deletes a local row and its owned automation in one reversible operation, without native mutation', async () => {
    const row = addRow()!, p = addClipPlacement('200', row, 2)!;
    await transferParameterToKeyframes('204', p);
    expect(deleteRow(row)).toBe(true);
    expect(getTimeline().rows).toEqual([]); expect(getTimeline().placements).toEqual([]); expect(E.kfTracks).toEqual([]);
    expect(undo()).toBe(true); expect(getTimeline().placements[0].id).toBe(p); expect(E.kfTracks).toHaveLength(1);
    expect(redo()).toBe(true); expect(E.kfTracks).toEqual([]);
  });
  it('rejects nonstatic transfers and reserved transport/effect-bypass controls', async () => {
    const row = addRow()!, p = addClipPlacement('200', row, 2)!;
    registerMock('httpRequest', async () => ({ status: 200, body: '{"phase_source":"bpm"}' }));
    expect(await transferParameterToKeyframes('204', p)).toBeNull();
    expect(await transferParameterToKeyframes('202', p)).toBeNull();
    expect(await transferParameterToKeyframes('301')).toBeNull();
    expect(E.kfTracks).toEqual([]);
    expect(addEffectWindow('220', 1)).toBeNull();
    expect(addEffectWindow('300', 1)).toBeTruthy();
  });
  it('keeps unresolved native identities in the additive codec, while pruning missing lane references', () => {
    const t = emptyResolumeTimeline(); t.rows = [{ id: 'row', name: 'Row', layerId: 'missing-native-layer' }];
    t.bindings = [{ id: 'b', scopeId: 'composition:missing-native', owner: { kind: 'composition', id: 'missing-native' }, propertyPath: 'video/opacity', label: 'Opacity', valueType: 'ParamRange', trackIds: ['gone'], groupId: 'gone', staticGuard: true }];
    const result = sanitizeResolumeTimeline(t, [], [])!;
    expect(result.rows[0].layerId).toBe('missing-native-layer'); expect(result.bindings).toEqual([]);
    expect(sanitizeResolumeTimeline(undefined, [])).toBeUndefined();
  });
  it('never arms a previous native program after the replacement is rejected', async () => {
    const row = addRow()!; addClipPlacement('200', row, 2);
    const status: ResolumeNativeSnapshot = { connected: true, connecting: false, generation: 3, armed: false, positionSec: 0, playing: false, error: '', programReady: true };
    useResolumeTimeline.setState({ status });
    const bridge = vi.fn((name: string) => ({ ...status, error: name === 'resolumeTimelineProgram' ? 'Program rejected' : '' }));
    window.__JUCE__ = { backend: { emitEvent: vi.fn(), addEventListener: vi.fn(), invoke: bridge } };
    expect(await setResolumeLive(true)).toBe(false);
    expect(bridge.mock.calls.map(c => c[0])).toEqual(['resolumeTimelineProgram']);
    expect(useResolumeTimeline.getState()).toMatchObject({ live: false, busy: false, error: 'Program rejected' });
  });
  it('waits for baseline restoration to finish before replacing and arming the program', async () => {
    const row = addRow()!; addClipPlacement('200', row, 2);
    const status: ResolumeNativeSnapshot = { connected: true, connecting: false, generation: 3, armed: true, positionSec: 0, playing: false, error: '', programReady: true };
    useResolumeTimeline.setState({ status });
    const bridge = vi.fn((name: string, args: unknown[]) => name === 'resolumeTimelineArm' ? { ...status, armed: args[0] === true, disarming: args[0] === false } : { ...status, armed: false, disarming: false });
    window.__JUCE__ = { backend: { emitEvent: vi.fn(), addEventListener: vi.fn(), invoke: bridge } };
    const result = setResolumeLive(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(await result).toBe(true);
    expect(bridge.mock.calls.map(c => c[0])).toEqual(['resolumeTimelineArm', 'resolumeTimelineSnapshot', 'resolumeTimelineProgram', 'resolumeTimelineTransport', 'resolumeTimelineArm']);
    expect(bridge.mock.calls[1][1]).toEqual([false]);
    expect(useResolumeTimeline.getState()).toMatchObject({ live: true, busy: false });
  });
  it('uses Arena display percentages in ordinary KEYFRAMES groups without changing normalized values', async () => {
    const catalog = readResolumeCatalog(ARENA_TIMELINE, ARENA_STATIC)!;
    const opacity = catalog.parameters.find(p => p.id === '204')!;
    opacity.value = 0.65; opacity.units = '%'; opacity.displayMultiplier = 100;
    setResolumeCatalogForTesting(catalog);
    const row = addRow()!, placement = addClipPlacement('200', row, 2)!;
    expect(await transferParameterToKeyframes('204', placement)).toBeTruthy();
    expect(E.paramGroups[0].components[0]).toMatchObject({ authoredRange: [0, 100], constantValue: 0.65, units: '%' });
  });
  it('cancels pending arming when the active song changes', async () => {
    const row = addRow()!; addClipPlacement('200', row, 2);
    const status: ResolumeNativeSnapshot = { connected: true, connecting: false, generation: 3, armed: false, positionSec: 0, playing: false, error: '', programReady: true };
    useResolumeTimeline.setState({ status });
    let finishArm!: (value: ResolumeNativeSnapshot) => void;
    const bridge = vi.fn((name: string, args: unknown[]) => name === 'resolumeTimelineArm' && args[0] === true ? new Promise<ResolumeNativeSnapshot>(resolve => { finishArm = resolve; }) : status);
    window.__JUCE__ = { backend: { emitEvent: vi.fn(), addEventListener: vi.fn(), invoke: bridge } };
    const pending = setResolumeLive(true);
    await vi.advanceTimersByTimeAsync(0);
    setActiveSong('another-song');
    finishArm({ ...status, armed: true });
    expect(await pending).toBe(false);
    expect(bridge.mock.calls.at(-1)).toEqual(['resolumeTimelineArm', [false]]);
    expect(useResolumeTimeline.getState()).toMatchObject({ live: false, busy: false });
  });
  it('initializes new lanes from the current Arena value rather than the cached catalog value', async () => {
    const catalog = readResolumeCatalog(ARENA_TIMELINE, ARENA_STATIC)!;
    catalog.parameters.find(p => p.id === '204')!.value = 0.65;
    setResolumeCatalogForTesting(catalog);
    registerMock('httpRequest', async args => ({ status: 200, body: (args[0] as { url: string }).url.endsWith('/phase-source') ? '{"phase_source":"static"}' : '{"id":204,"valuetype":"ParamRange","min":0,"max":1,"value":0.25}' }));
    const row = addRow()!, placement = addClipPlacement('200', row, 2)!;
    expect(await transferParameterToKeyframes('204', placement)).toBeTruthy();
    expect(E.paramGroups[0].components[0].constantValue).toBe(0.25);
  });
  it('creates no lanes when the song changes while the current Arena value is loading', async () => {
    let finishGet!: (value: { status: number; body: string }) => void;
    registerMock('httpRequest', args => (args[0] as { url: string }).url.endsWith('/phase-source') ? { status: 200, body: '{"phase_source":"static"}' } : new Promise(resolve => { finishGet = resolve; }));
    const row = addRow()!, placement = addClipPlacement('200', row, 2)!;
    const pending = transferParameterToKeyframes('204', placement);
    await vi.advanceTimersByTimeAsync(0);
    songDataFor('another-song').kfTracks = [];
    songDataFor('another-song').paramGroups = [];
    setActiveSong('another-song');
    finishGet({ status: 200, body: '{"id":204,"valuetype":"ParamRange","min":0,"max":1,"value":0.25}' });
    expect(await pending).toBeNull();
    expect(E.kfTracks).toEqual([]);
    expect(songDataFor('resolume-test').kfTracks).toEqual([]);
  });
});
