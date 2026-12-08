import { beforeEach, describe, expect, it } from 'vitest';
import { emptyReuseLibrary, getReuseLibrary, loadDeviceReuseLibrary, parseReuseLibrary, retainApplications, setDeviceReuseLibrary, setProjectReuseLibrary, useReuseLibrary, validateSongReuse } from './reuseLibraryStore';
import type { ReuseApplication, SavedMove } from './reuseTypes';

export const move = (id = 'move'): SavedMove => ({ id, version: 1, name: id, createdAt: 1, updatedAt: 1,
  clip: { v: 1, source: 'range', frame: { from: 0, to: 4, sectionOffset: 0 }, groups: [],
    lanes: [{ id: 'a', name: 'Dimmer', unit: 'a', extent: { from: 0, to: 4 }, clip: { from: 0, to: 4, edgeError: 0, keys: [[0, 0, 'ease:0.12345678912345678,2.718281828459045'], [4, 1]] } }] } });

beforeEach(() => { localStorage.clear(); setDeviceReuseLibrary(emptyReuseLibrary()); setProjectReuseLibrary(emptyReuseLibrary()); });
describe('reuse libraries', () => {
  it('preserves device identity and revision on unchanged reloads, but observes external changes', () => {
    const library = { schema: 1, moves: [move('device')], templates: [] };
    expect(setDeviceReuseLibrary(library).ok).toBe(true);
    const before = useReuseLibrary.getState();
    localStorage.setItem('strukture-reuse-library-v1', JSON.stringify(library, null, 2));
    expect(loadDeviceReuseLibrary().ok).toBe(true);
    expect(loadDeviceReuseLibrary().ok).toBe(true);
    expect(useReuseLibrary.getState().rev).toBe(before.rev);
    expect(getReuseLibrary('device')).toBe(before.device);
    library.moves[0].name = 'Changed elsewhere';
    localStorage.setItem('strukture-reuse-library-v1', JSON.stringify(library));
    expect(loadDeviceReuseLibrary().ok).toBe(true);
    expect(useReuseLibrary.getState().rev).toBe(before.rev + 1);
    expect(getReuseLibrary('device').moves[0].name).toBe('Changed elsewhere');
    expect(getReuseLibrary('project')).toBe(before.project);
  });
  it('keeps device/project ownership separate across loading another project and exact ease strings', () => {
    setDeviceReuseLibrary({ schema: 1, moves: [move('device')], templates: [] });
    setProjectReuseLibrary({ schema: 1, moves: [move('project')], templates: [] });
    expect(getReuseLibrary('project').moves.map((x) => x.id)).toEqual(['project']);
    setProjectReuseLibrary(emptyReuseLibrary()); loadDeviceReuseLibrary();
    expect(getReuseLibrary('device').moves[0].clip.lanes[0].clip!.keys[0][2]).toBe('ease:0.12345678912345678,2.718281828459045');
    expect(getReuseLibrary('project').moves).toEqual([]);
  });
  it('validates before mutation, rejects nonfinite data, bad references, versions and huge key arrays', () => {
    const lib = { schema: 1, moves: [move()], templates: [] };
    expect(setProjectReuseLibrary(lib).ok).toBe(true);
    const bad = structuredClone(lib); bad.moves[0].clip.lanes[0].clip!.keys[0][0] = Infinity;
    expect(setProjectReuseLibrary(bad).ok).toBe(false);
    expect(getReuseLibrary('project')).toEqual(lib);
    expect(parseReuseLibrary(JSON.stringify({ ...lib, schema: 2 })).ok).toBe(false);
    const tooBig = move(); tooBig.clip.lanes[0].clip!.keys = Array.from({ length: 200001 }, (_, i) => [i, 0]);
    expect(setProjectReuseLibrary({ ...lib, moves: [tooBig] }).ok).toBe(false);
  });
  it('saves one component of an unlinked move with its original index, but never a partial LINK group', () => {
    const m = move(); m.clip.groups = [{ id: 'g', label: 'Position', kind: 'vec3', linkKeyEdits: false, components: [{ laneId: 'a', label: 'Y', index: 1 }] }];
    expect(setProjectReuseLibrary({ schema: 1, moves: [m], templates: [] }).ok).toBe(true);
    m.clip.groups[0].linkKeyEdits = true;
    expect(setProjectReuseLibrary({ schema: 1, moves: [m], templates: [] }).ok).toBe(false);
  });
  it('retains only 128 detached applications and reports the oldest names', () => {
    const apps: ReuseApplication[] = Array.from({ length: 130 }, (_, i) => ({ id: String(i), createdAt: i, source: { kind: 'move', version: 1, name: `move ${i}` }, trackMap: {}, recipe: { version: 1, kind: 'move', payload: {}, options: {} } }));
    const kept = retainApplications(apps); expect(kept.applications).toHaveLength(128); expect(kept.dropped).toEqual(['move 0', 'move 1']);
    expect(validateSongReuse({ snapshots: [], applications: kept.applications }).ok).toBe(true);
  });
  it('also bounds aggregate recipe bytes and refuses one recipe that cannot fit', () => {
    const app = (i: number): ReuseApplication => ({ id: String(i), createdAt: i, source: { kind: 'move', version: 1, name: `move ${i}` }, trackMap: {}, recipe: { version: 1, kind: 'move', payload: Array(9).fill('x'.repeat(500_000)), options: {} } });
    expect(retainApplications([app(0), app(1)]).dropped).toEqual(['move 0']);
    const huge = app(2); huge.recipe.payload = Array(18).fill('x'.repeat(500_000));
    expect(() => retainApplications([huge])).toThrow('larger than 8 MiB');
  });
  it('rejects malformed embedded profiles and route responses before accepting a template', () => {
    const t = { id: 't', version: 1, name: 'Template', createdAt: 1, updatedAt: 1, tracks: [], groups: [], profiles: [null], routes: [], bindings: [], includesKeys: false };
    expect(setProjectReuseLibrary({ schema: 1, moves: [], templates: [t] }).ok).toBe(false);
    const route = { id: 'r', sourceKey: 'energy', sourceName: 'Energy', route: { src: 'Energy', color: '#fff', target: 'app', addr: '/x', kind: 'OSC', on: true, response: { version: 5 } } };
    expect(setProjectReuseLibrary({ schema: 1, moves: [], templates: [{ ...t, profiles: [], routes: [route] }] }).ok).toBe(false);
  });
});
