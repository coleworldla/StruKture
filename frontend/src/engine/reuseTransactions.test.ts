import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('./libraryStore', () => ({ scheduleSongRecordWrite: vi.fn() }));
import { applyReuseTransaction } from './reuseTransactions';
import { clearHistory, redo, undo, undoDepth } from './notes';
import { allSongData, E, setActiveSong, songDataFor, type KfTrack } from './state';
import { restoreMappings, routeOutputValue, useRouting, type Mapping } from './routing';
import { defaultRouteResponse } from './routeResponse';
import { scheduleSongRecordWrite } from './libraryStore';
import { useProject } from './projectStore';
import { emptyReuseLibrary, getReuseLibrary, setDeviceReuseLibrary, setProjectReuseLibrary } from './reuseLibraryStore';

const lane = (id: string, v = 0): KfTrack => ({ id, name: id, addr: '', color: '#fff', smooth: true, keys: [[0, v], [4, 1]] });
const route = (id: string, songId: string | null): Mapping => ({ id, songId, curve: 'kf:x', src: 'KEY·x', color: '#fff', target: 'app', addr: '/x', kind: 'OSC', on: true });
beforeEach(() => {
  clearHistory(); allSongData().clear(); songDataFor('a').kfTracks = [lane('x'), lane('untouched')]; songDataFor('b').kfTracks = [lane('y')]; setActiveSong('a');
  useRouting.setState({ mappings: [route('global', null), route('a-route', 'a')] });
  useProject.setState({ dirty: false }); vi.mocked(scheduleSongRecordWrite).mockClear();
  localStorage.clear(); setProjectReuseLibrary(emptyReuseLibrary()); setDeviceReuseLibrary(emptyReuseLibrary());
});
describe('reuse transaction field scopes', () => {
  it('atomically restores both songs, new routes and recipes while leaving unrelated data alone', () => {
    const before = JSON.stringify({ a: E.kfTracks, b: songDataFor('b').kfTracks, routes: useRouting.getState().mappings });
    const result = applyReuseTransaction({ label: 'template', scope: { songs: [{ songId: 'a', trackIds: ['x'], reuse: true }, { songId: 'b', trackIds: ['y', 'new'] }], routeSongIds: ['a', 'b'] }, apply: () => {
      E.kfTracks[0].keys[0][1] = .4; songDataFor('b').kfTracks = [lane('y', .3), lane('new')];
      songDataFor('a').reuse = { snapshots: [], applications: [] };
      useRouting.setState({ mappings: [...useRouting.getState().mappings, route('b-route', 'b')] });
    } });
    expect(result).toEqual({ changed: true }); expect(undoDepth()).toBe(1);
    expect(scheduleSongRecordWrite).toHaveBeenCalledWith('a'); expect(scheduleSongRecordWrite).toHaveBeenCalledWith('b');
    E.kfTracks[1].name = 'later unrelated rename'; useRouting.getState().mappings[0].addr = '/global-later';
    expect(undo()).toBe(true); expect(E.kfTracks[1].name).toBe('later unrelated rename'); expect(useRouting.getState().mappings[0].addr).toBe('/global-later');
    expect(E.kfTracks[0].keys[0][1]).toBe(0); expect(songDataFor('b').kfTracks).toHaveLength(1); expect(songDataFor('a').reuse).toBeUndefined();
    expect(JSON.parse(before).b).toEqual(songDataFor('b').kfTracks); setActiveSong('b'); expect(redo()).toBe(true); expect(E.kfTracks).toHaveLength(2);
  });
  it('refuses stale off-song work and rolls back a callback that throws without dirtying or scheduling', () => {
    const failed = applyReuseTransaction({ label: 'failed', scope: { songs: [{ songId: 'a', trackIds: ['x'] }, { songId: 'b', trackIds: ['y'] }] }, apply: () => { E.kfTracks[0].name = 'changed'; songDataFor('b').kfTracks[0].keys[0][1] = .5; throw new Error('stop'); } });
    expect(failed).toEqual({ changed: false, error: 'stop' }); expect(E.kfTracks[0].name).toBe('x'); expect(songDataFor('b').kfTracks[0].keys[0][1]).toBe(0);
    expect(useProject.getState().dirty).toBe(false); expect(scheduleSongRecordWrite).not.toHaveBeenCalled(); expect(undoDepth()).toBe(0);
  });
  it('restores a device-only action and detects an external device-library edit before undo', () => {
    applyReuseTransaction({ label: 'library', scope: { songs: [], libraries: ['device'] }, apply: () => {
      const lib = emptyReuseLibrary(); lib.templates = [{ id: 't', version: 1, name: 'T', createdAt: 1, updatedAt: 1, tracks: [], groups: [], profiles: [], routes: [], bindings: [], includesKeys: false }];
      const r = setDeviceReuseLibrary(lib); if (!r.ok) throw new Error(r.error);
    } });
    expect(undo()).toBe(true); expect(getReuseLibrary('device').templates).toEqual([]); expect(redo()).toBe(true);
    localStorage.setItem('strukture-reuse-library-v1', JSON.stringify(emptyReuseLibrary()));
    expect(undo()).toBe(false); expect(getReuseLibrary('device').templates).toHaveLength(1);
  });
  it('recompiles route response data on scoped undo and redo', () => {
    restoreMappings([{ ...route('a-route', 'a'), response: { ...defaultRouteResponse(), invert: true } }]);
    const apply = () => restoreMappings([{ ...route('a-route', 'a'), response: { ...defaultRouteResponse(), min: .5, max: 1 } }]);
    applyReuseTransaction({ label: 'routes', scope: { songs: [], routeIds: ['a-route'] }, apply });
    expect(routeOutputValue(useRouting.getState().mappings[0], .2)).toBeCloseTo(.6);
    expect(undo()).toBe(true); expect(routeOutputValue(useRouting.getState().mappings[0], .2)).toBeCloseTo(.8);
    expect(redo()).toBe(true); expect(routeOutputValue(useRouting.getState().mappings[0], .2)).toBeCloseTo(.6);
  });
});
