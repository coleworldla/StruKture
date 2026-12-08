import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleMcpRequest, toolList } from './mcp';
import { E, setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import { syntheticContext } from './kfGen/registry';
import { generatorRequestState, previewKeys, useGenerator } from './generator';
import { blendKeys } from './kfGen/blend';
import { clearHistory, redo, undo, undoDepth } from './notes';
import { logEntries } from '@/log/log';
import { useMoods } from './moods';
import { defaultRouteResponse } from './routeResponse';
import { setMappings, useRouting, routeOutputValue } from './routing';
import { emptyReuseLibrary, getReuseLibrary, setDeviceReuseLibrary, setProjectReuseLibrary } from './reuseLibraryStore';
import { useProject } from './projectStore';

/** the show's own LOG lines: every MCP call also writes an `mcp` line of its own [0.29.0] */
const showLog = () => logEntries().filter((e) => e.src !== 'mcp');

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await handleMcpRequest('tools/call', { name, arguments: args }) as { content: { text: string }[]; isError?: boolean };
  return { error: r.isError === true, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};
beforeEach(() => {
  clearHistory();
  useApp.setState({ songs: [], activeSong: 0 });
  const i = useApp.getState().addSong({ name: 'MCP reuse fixture', dur: 8, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[i], d = songDataFor(song.id);
  d.analysis = syntheticContext().A;
  d.kfTracks = [{ id: 'dim', name: 'DIMMER', addr: '', color: '#fff', smooth: false, keys: [[0, 0.1], [18, 0.1]] }];
  setActiveSong(song.id);
  useApp.setState({ kfSel: 'dim' });
  useMoods.setState({ moods: [] });
  setDeviceReuseLibrary(emptyReuseLibrary());
  setProjectReuseLibrary(emptyReuseLibrary());
});

describe('MCP library reuse actions', () => {
  it('discovers factory presets and previews/applies them without populating user libraries', async () => {
    const listing = await call('get_moves', { libraryScope: 'builtin' });
    expect(listing.error).toBe(false); expect(listing.value.moves.length).toBeGreaterThanOrEqual(80);
    const preset = listing.value.moves.find((m: { lanes: unknown[] }) => m.lanes.length === 1);
    expect(preset.category).toBeTruthy(); expect(preset.description).toBeTruthy(); expect(preset.clip).toBeUndefined();
    const before = JSON.stringify(E.kfTracks);
    const p = await call('place_move', { libraryScope: 'builtin', moveId: preset.id, placement: { kind: 'playhead', beat: 2, trackMap: { [preset.lanes[0].id]: 'dim' } } });
    expect(p.error, JSON.stringify(p.value)).toBe(false); expect(p.value.unplaced).toEqual([]);
    expect(JSON.stringify(E.kfTracks)).toBe(before); expect(undoDepth()).toBe(0);
    const done = await call('place_move', { planId: p.value.planId }); expect(done.error, JSON.stringify(done.value)).toBe(false);
    expect(undoDepth()).toBe(1); expect(JSON.stringify(E.kfTracks)).not.toBe(before);
    undo(); expect(JSON.stringify(E.kfTracks)).toBe(before);
    expect((await call('get_moves')).value.moves).toEqual([]);
    expect((await call('get_moves', { libraryScope: 'device' })).value.moves).toEqual([]);
    expect((await call('get_templates', { libraryScope: 'builtin' })).error).toBe(true);
  });
  it('takes and previews/restores a snapshot without returning key arrays', async () => {
    const keys = JSON.stringify(E.kfTracks[0].keys), depth = undoDepth(), logs = showLog().length;
    const saved = await call('take_snapshot', { name: 'Before', scope: 'lane', trackId: 'dim' });
    expect(saved.error, JSON.stringify(saved.value)).toBe(false);
    expect(saved.value.snapshotId).toBeTruthy(); expect(saved.value.cost.estimate).toBe(true);
    expect(saved.value.snapshot).toBeUndefined(); expect(undoDepth()).toBe(depth + 1); expect(showLog()).toHaveLength(logs + 1);
    E.kfTracks[0].keys = [[0, 0.9], [18, 0.9]];
    const p = await call('restore_snapshot', { snapshotId: saved.value.snapshotId });
    expect(p.error, JSON.stringify(p.value)).toBe(false); expect(p.value.changed).toHaveLength(1);
    expect(E.kfTracks[0].keys[0][1]).toBe(0.9);
    expect((await call('get_moves', { libraryScope: 'device' })).error).toBe(false);
    expect((await call('get_templates', { libraryScope: 'device' })).error).toBe(false);
    expect(undoDepth()).toBe(depth + 1); expect(showLog()).toHaveLength(logs + 1);
    const done = await call('restore_snapshot', { planId: p.value.planId });
    expect(done.error, JSON.stringify(done.value)).toBe(false); expect(JSON.stringify(E.kfTracks[0].keys)).toBe(keys);
    expect((await call('get_snapshots')).value.snapshots[0].name).toBe('Before');
  });
  it('places a move through discovery, preview, and apply and reports skipped lanes', async () => {
    const { saveMoveToLibrary } = await import('./reuseLibraryActions');
    E.kfTracks[0].keys = [[0, 0, 'ease:1.23456789123,2.34567891234'], [2, 1], [18, 1]];
    const saved = saveMoveToLibrary(E.songId!, { kind: 'range', from: 0, to: 2, trackIds: ['dim'] }, 'Rise');
    expect(saved.error).toBeUndefined();
    const listing = await call('get_moves');
    const moveId = listing.value.moves[0].id;
    const before = JSON.stringify(E.kfTracks), depth = undoDepth();
    const p = await call('place_move', { moveId, placement: { kind: 'playhead', beat: 8 } });
    expect(p.error, JSON.stringify(p.value)).toBe(false); expect(p.value.cost.estimate).toBe(true);
    expect(JSON.stringify(E.kfTracks)).toBe(before);
    expect((await call('get_moves', { libraryScope: 'device' })).error).toBe(false);
    expect((await call('get_templates', { libraryScope: 'device' })).error).toBe(false);
    expect(undoDepth()).toBe(depth);
    const done = await call('place_move', { planId: p.value.planId });
    expect(done.error, JSON.stringify(done.value)).toBe(false); expect(done.value.changed).toBe(true); expect(undoDepth()).toBe(depth + 1);
    expect(E.kfTracks[0].keys.some(k => k[0] === 8 && k[1] === 0)).toBe(true);
    expect((await call('place_move', { moveId, placement: { kind: 'playhead', beat: 8, extra: true } })).error).toBe(true);
  });
  it('previews a layout template for the set, protects keyed lanes, and applies once', async () => {
    const { captureSongTemplate } = await import('./songTemplateStore');
    const template = captureSongTemplate(E.songId!, { name: 'Show layout', includeKeys: true });
    expect(setProjectReuseLibrary({ ...emptyReuseLibrary(), templates: [template] }).ok).toBe(true);
    const j = useApp.getState().addSong({ name: 'Second', dur: 8, bpm: 120, nEv: 0, source: '' });
    const other = useApp.getState().songs[j].id; songDataFor(other).analysis = syntheticContext().A; songDataFor(other).kfTracks = [];
    const p = await call('apply_template', { templateId: template.id, allSongs: true });
    expect(p.error, JSON.stringify(p.value)).toBe(false); expect(p.value.cost.estimate).toBe(true);
    expect(p.value.skipped.length).toBeGreaterThan(0); expect(songDataFor(other).kfTracks).toHaveLength(0);
    const depth = undoDepth(), logs = showLog().length;
    const done = await call('apply_template', { planId: p.value.planId });
    expect(done.error, JSON.stringify(done.value)).toBe(false); expect(done.value.changed).toBe(true);
    expect(undoDepth()).toBe(depth + 1); expect(showLog()).toHaveLength(logs + 1);
    expect(songDataFor(other).kfTracks).toHaveLength(1); expect(songDataFor(other).kfTracks[0].keys).toEqual([]);
    setActiveSong(other);
    expect(undo()).toBe(true); expect(songDataFor(other).kfTracks).toHaveLength(0);
  });
});

describe('MCP generator materialization', () => {
  it('advertises every generator through the real tools/list handler', async () => {
    expect(toolList().some(t => t.name === 'run_generator')).toBe(true);
    expect((await call('get_generators')).value).toHaveLength(54);
    const detail = await call('get_generators', { generator: 'sine' });
    expect(detail.error).toBe(false);
    expect(detail.value.params.some((p: { key: string }) => p.key === 'cycleBeats')).toBe(true);
  });
  it('previews without writing, then commits one undo step and one log with a detached recipe', async () => {
    const before = JSON.stringify(E.kfTracks), controls = JSON.stringify(useGenerator.getState());
    const depth = undoDepth();
    const preview = await call('run_generator', { generator: 'sine', track: 'dim', params: { cycleBeats: 2 }, from: 2, to: 10 });
    expect(preview.error, JSON.stringify(preview.value)).toBe(false);
    expect(preview.value.cost.estimate).toBe(true);
    // what it would write, to judge the setting without applying it [0.31.0]: the keys, and the lane before → after
    expect(preview.value.keys).toHaveLength(preview.value.generatedKeys);
    expect(preview.value.keys.every((k: number[]) => k[0] >= 2 - 1e-9 && k[0] <= 10 + 1e-9)).toBe(true);
    expect(preview.value.curve).toMatchObject({ from: 2, to: 10, columns: ['beat', 'before', 'after'] });
    expect(preview.value.curve.points).toHaveLength(128);
    expect(preview.value.curve.points[0][0]).toBe(2); expect(preview.value.curve.points[127][0]).toBe(10);
    expect(preview.value.curve.points.every((p: number[]) => p[1] === 0.1)).toBe(true);                // before: the flat lane
    expect(new Set(preview.value.curve.points.map((p: number[]) => p[2].toFixed(3))).size).toBeGreaterThan(5);   // after: the sine
    expect((await call('run_generator', { generator: 'sine', track: 'dim', from: 2, to: 10, previewPoints: 16 })).value.curve.points).toHaveLength(16);
    expect((await call('run_generator', { generator: 'sine', track: 'dim', from: 2, to: 10, previewPoints: 1 })).value).toMatch(/previewPoints/);
    expect(JSON.stringify(E.kfTracks)).toBe(before);
    expect(undoDepth()).toBe(depth);
    const logs = showLog().length;
    const done = await call('run_generator', { planId: preview.value.planId });
    expect(done.error, JSON.stringify(done.value)).toBe(false);
    expect(done.value.changed).toBe(true);
    expect(undoDepth()).toBe(depth + 1);
    expect(showLog()).toHaveLength(logs + 1);
    expect(songDataFor(E.songId!).reuse?.applications[0].source.id).toBe('sine');
    expect(JSON.stringify(useGenerator.getState())).toBe(controls);
    const after = JSON.stringify(E.kfTracks);
    expect(undo()).toBe(true); expect(JSON.stringify(E.kfTracks)).toBe(before);
    expect(songDataFor(E.songId!).reuse).toBeUndefined();
    expect(redo()).toBe(true); expect(JSON.stringify(E.kfTracks)).toBe(after);
    expect(songDataFor(E.songId!).reuse?.applications).toHaveLength(1);
  });
  it.each(['replace', 'add', 'multiply'] as const)('uses panel preview and blend for %s', async blend => {
    const range = { from: 2, to: 6 }, tr = E.kfTracks[0];
    const state = generatorRequestState('sine', { cycleBeats: 2 });
    const wanted = blendKeys(tr, previewKeys(state, range, tr), range, blend).keys;
    const p = await call('run_generator', { generator: 'sine', params: { cycleBeats: 2 }, from: 2, to: 6, blend });
    expect(p.error, JSON.stringify(p.value)).toBe(false);
    expect((await call('run_generator', { planId: p.value.planId })).error).toBe(false);
    expect(E.kfTracks[0].keys).toEqual(wanted);
  });
  it('refuses invalid arguments and stale lane or cost changes without writing', async () => {
    const before = JSON.stringify(E.kfTracks), depth = undoDepth();
    for (const bad of [{ generator: 'sine', params: { cycleBeats: 1e-30 } }, { generator: 'sine', from: NaN, to: 5 }, { generator: 'sine', blend: 'bogus' }, { generator: 'sine', typo: true }]) {
      expect((await call('run_generator', bad)).error).toBe(true);
    }
    expect(JSON.stringify(E.kfTracks)).toBe(before); expect(undoDepth()).toBe(depth);
    const p = await call('run_generator', { generator: 'sine', from: 2, to: 6 });
    useMoods.setState({ moods: [{ id: 'm', name: 'DIM', color: '#fff', weight: 1, mods: {} }] });
    const stale = await call('run_generator', { planId: p.value.planId });
    expect(stale.error).toBe(true); expect(stale.value).toContain('stale');
    expect(JSON.stringify(E.kfTracks)).toBe(before); expect(undoDepth()).toBe(depth);
  });
  it('refuses generator preparation or application under a held keyframe gesture', async () => {
    const view = await import('./kfView');
    const p = await call('run_generator', { generator: 'sine', from: 2, to: 6 });
    const before = JSON.stringify(E.kfTracks), depth = undoDepth();
    const held = vi.spyOn(view, 'kfGestureHeld').mockReturnValue(true);
    try {
      expect((await call('run_generator', { generator: 'sine', from: 2, to: 6 })).error).toBe(true);
      expect((await call('run_generator', { planId: p.value.planId })).error).toBe(true);
      expect(JSON.stringify(E.kfTracks)).toBe(before); expect(undoDepth()).toBe(depth);
    } finally { held.mockRestore(); }
  });
  it('invalidates a BEHAVIOR preview when CURVE LAB blend controls change', async () => {
    const p = await call('run_generator', { generator: 'behavior', from: 2, to: 6 });
    expect(p.error, JSON.stringify(p.value)).toBe(false);
    const before = JSON.stringify(E.kfTracks), depth = undoDepth();
    useApp.setState({ blendAmt: useApp.getState().blendAmt === 0.5 ? 0.7 : 0.5 });
    const done = await call('run_generator', { planId: p.value.planId });
    expect(done.error).toBe(true); expect(done.value).toContain('stale');
    expect(JSON.stringify(E.kfTracks)).toBe(before); expect(undoDepth()).toBe(depth);
  });
});

describe('MCP route response round trip', () => {
  it('keeps no-op route edits clean without a history step or log', async () => {
    setMappings([{ id: 'noop', src: 'ENERGY', curve: 'energy', kind: 'OSC', target: 'Custom', addr: '/energy', color: '#fff', on: true, songId: null, response: defaultRouteResponse() }]);
    useProject.setState({ dirty: false });
    const depth = undoDepth(), logs = showLog().length;
    for (const args of [{ id: 'noop' }, { id: 'noop', on: true }, { id: 'noop', response: defaultRouteResponse() }]) expect((await call('set_route', args)).error).toBe(false);
    expect(useProject.getState().dirty).toBe(false); expect(undoDepth()).toBe(depth); expect(showLog()).toHaveLength(logs);
  });
  it('validates the whole edit before writing and restores response processing on undo/redo', async () => {
    setMappings([{ id: 'response-route', src: 'ENERGY', curve: 'energy', kind: 'OSC', target: 'Custom', addr: '/energy', color: '#fff', on: true, songId: null }]);
    const response = { ...defaultRouteResponse(), min: 0.2, max: 0.8, invert: true };
    const depth = undoDepth(), logs = showLog().length;
    const bad = await call('set_route', { id: 'response-route', addr: '/changed', response: { ...response, max: 2 } });
    expect(bad.error).toBe(true); expect(useRouting.getState().mappings[0].addr).toBe('/energy'); expect(undoDepth()).toBe(depth);
    const ok = await call('set_route', { id: 'response-route', response });
    expect(ok.error).toBe(false); expect(ok.value.response).toEqual(response);
    expect(undoDepth()).toBe(depth + 1); expect(showLog()).toHaveLength(logs + 1);
    expect(routeOutputValue(useRouting.getState().mappings[0], 0)).toBe(0.8);
    expect(undo()).toBe(true); expect(routeOutputValue(useRouting.getState().mappings[0], 0)).toBe(0);
    expect(redo()).toBe(true); expect(routeOutputValue(useRouting.getState().mappings[0], 0)).toBe(0.8);
    expect((await call('get_routes')).value[0].response).toEqual(response);
    expect((await call('set_route', { id: 'response-route', response: null })).value.response).toBeNull();
  });
});

describe('MCP saves to MOVE LIBRARY [0.29.0]', () => {
  it('save_move keeps a beat range of lanes as SAVE MOVE does, one undo step and one LOG line, and place_move finds it', async () => {
    E.kfTracks[0].keys = [[0, 0], [2, 1], [18, 1]];
    const depth = undoDepth(), logs = showLog().length;
    const saved = await call('save_move', { name: 'Rise', from: 0, to: 2 });
    expect(saved.error, JSON.stringify(saved.value)).toBe(false);
    expect(saved.value).toMatchObject({ changed: true, libraryScope: 'project', name: 'Rise', frameBeats: 2 });
    expect(saved.value.lanes.map((l: { id: string }) => l.id)).toEqual(['dim']);
    expect(saved.value.move).toBeUndefined();
    expect(getReuseLibrary('project').moves.map((m) => m.id)).toEqual([saved.value.moveId]);
    expect(undoDepth()).toBe(depth + 1); expect(showLog()).toHaveLength(logs + 1);
    expect((await call('get_moves')).value.moves[0].id).toBe(saved.value.moveId);
    expect(undo()).toBe(true); expect(getReuseLibrary('project').moves).toEqual([]);
  });
  it('save_move refuses what the panel refuses and arguments of another kind', async () => {
    expect((await call('save_move', { name: 'x', from: 4, to: 2 })).error).toBe(true);
    expect((await call('save_move', { name: 'x', from: 0, to: 2, groupId: 'g' })).value).toMatch(/does not apply/);
    expect((await call('save_move', { name: 'x', kind: 'selection', keys: [] })).error).toBe(true);
    expect((await call('save_move', { name: '' , from: 0, to: 2 })).error).toBe(true);
    expect(getReuseLibrary('project').moves).toEqual([]);
  });
  it('update_move takes the re-keyed lanes into the same move — no "… v2" — and renames it; one undo step and one LOG line each [0.31.0]', async () => {
    E.kfTracks[0].keys = [[0, 0], [2, 1], [18, 1]];
    const saved = (await call('save_move', { name: 'Rise', from: 0, to: 2 })).value;
    const id = saved.moveId, first = JSON.stringify(getReuseLibrary('project').moves[0].clip);
    E.kfTracks[0].keys = [[0, 1], [2, 0], [18, 0]];                                                    // the lane re-keyed
    const depth = undoDepth(), logs = showLog().length;
    const updated = await call('update_move', { moveId: id, from: 0, to: 2 });
    expect(updated.error, JSON.stringify(updated.value)).toBe(false);
    expect(updated.value).toMatchObject({ changed: true, moveId: id, name: 'Rise', recaptured: true, frameBeats: 2 });
    expect(updated.value.lanes.map((l: { id: string }) => l.id)).toEqual(['dim']);           // the lanes it was saved from
    const lib = getReuseLibrary('project').moves;
    expect(lib.map((m) => m.id)).toEqual([id]);                                                        // still one move, same id
    expect(JSON.stringify(lib[0].clip)).not.toBe(first);
    expect(lib[0].clip.lanes[0].clip!.keys[0][1]).toBe(1);
    expect(undoDepth()).toBe(depth + 1); expect(showLog().at(-1)!.msg).toMatch(/update move · Rise/); expect(showLog()).toHaveLength(logs + 1);
    const renamed = await call('update_move', { moveId: id, name: 'Rise v1' });
    expect(renamed.value).toMatchObject({ changed: true, name: 'Rise v1', recaptured: false });
    expect(JSON.stringify(getReuseLibrary('project').moves[0].clip)).toBe(JSON.stringify(lib[0].clip));   // a rename keeps the keys
    expect((await call('update_move', { moveId: id, name: 'Rise v1' })).value).toMatchObject({ changed: false, unchanged: true });
    expect(undo()).toBe(true); expect(getReuseLibrary('project').moves[0].name).toBe('Rise');
    expect(undo()).toBe(true); expect(JSON.stringify(getReuseLibrary('project').moves[0].clip)).toBe(first);
    // refusals: nothing to change, an unknown id or argument, a capture that does not apply, a built-in preset
    expect((await call('update_move', { moveId: id })).value).toMatch(/nothing to change/);
    expect((await call('update_move', { moveId: 'move_nope', name: 'x' })).value).toMatch(/not found/);
    expect((await call('update_move', { moveId: id, name: 'x', colour: 'red' })).value).toMatch(/unknown argument: colour/);
    expect((await call('update_move', { moveId: id, from: 0, to: 2, groupId: 'g' })).value).toMatch(/does not apply/);
    expect((await call('update_move', { moveId: id, name: 'x', libraryScope: 'builtin' })).error).toBe(true);
  });
  it('delete_move removes a saved move as DELETE does, one undo step; a built-in preset cannot be deleted [0.31.0]', async () => {
    E.kfTracks[0].keys = [[0, 0], [2, 1], [18, 1]];
    const a = (await call('save_move', { name: 'A', from: 0, to: 2 })).value.moveId;
    const b = (await call('save_move', { name: 'B', from: 0, to: 2, libraryScope: 'device' })).value.moveId;
    const depth = undoDepth();
    const gone = await call('delete_move', { moveId: a });
    expect(gone.error, JSON.stringify(gone.value)).toBe(false);
    expect(gone.value).toMatchObject({ changed: true, libraryScope: 'project', deleted: { moveId: a, name: 'A' }, remaining: 0 });
    expect(getReuseLibrary('project').moves).toEqual([]);
    expect(undoDepth()).toBe(depth + 1); expect(showLog().at(-1)!.msg).toMatch(/delete move · A/);
    expect((await call('delete_move', { moveId: b })).error).toBe(true);                               // it is in the device library
    expect((await call('delete_move', { moveId: b, libraryScope: 'device' })).value.deleted.name).toBe('B');
    const builtin = (await call('get_moves', { libraryScope: 'builtin' })).value.moves[0].id;
    expect((await call('delete_move', { moveId: builtin, libraryScope: 'builtin' })).error).toBe(true);
    expect(undo()).toBe(true); expect(getReuseLibrary('device').moves.map((m) => m.id)).toEqual([b]);
  });
  it('save_template keeps the song layout as SAVE TEMPLATE does and get_templates lists it', async () => {
    const saved = await call('save_template', { name: 'Layout', includeKeys: true });
    expect(saved.error, JSON.stringify(saved.value)).toBe(false);
    expect(saved.value).toMatchObject({ changed: true, libraryScope: 'project', name: 'Layout', lanes: 1, includesKeys: true });
    expect(saved.value.template).toBeUndefined();
    expect((await call('get_templates')).value.templates.map((t: { id: string }) => t.id)).toEqual([saved.value.templateId]);
    expect((await call('save_template', { name: 'x', includeKeys: 'yes' })).error).toBe(true);
  });
});

describe('get_moves finds manimgx’s presets [0.58.0]', () => {
  it('filters the builtin presets by category and query as MOVE LIBRARY does, with each one’s manimgx source', async () => {
    const eases = await call('get_moves', { libraryScope: 'builtin', category: 'eases' });
    expect(eases.error, JSON.stringify(eases.value)).toBe(false); expect(eases.value.moves).toHaveLength(30);
    expect(eases.value.moves.every((m: { category: string }) => m.category === 'Eases')).toBe(true);
    const bounce = await call('get_moves', { libraryScope: 'builtin', query: 'easeOutBounce' });
    expect(bounce.value.moves.map((m: { name: string }) => m.name)).toEqual(['Ease out bounce']);
    expect(bounce.value.moves[0].source).toMatchObject({ library: 'manimgx', kind: 'rate function', name: 'ease_out_bounce', range: [0, 1] });
    expect(bounce.value.moves[0].source.within).toBeGreaterThan(0); expect(bounce.value.moves[0].source.accuracy).toMatch(/^within /);
    const quad = await call('get_moves', { libraryScope: 'builtin', query: 'ease_in_quad' });
    expect(quad.value.moves[0].source).toMatchObject({ within: 0, accuracy: 'exact' });
    const flash = (await call('get_moves', { libraryScope: 'builtin', category: 'Animations', query: 'flash' })).value.moves;
    expect(flash.map((m: { name: string }) => m.name)).toEqual(['Flash', 'Circumscribe', 'Show passing flash']);
    expect(flash[0].source).toMatchObject({ kind: 'animation', name: 'Flash' }); expect(flash[0].lanes.map((l: { name: string }) => l.name)).toEqual(['Head', 'Tail']);
    expect((await call('get_moves', { libraryScope: 'builtin' })).value.moves).toHaveLength(155);
    expect((await call('get_moves', { category: 'Eases' })).error).toBe(true);
    expect((await call('get_moves', { libraryScope: 'builtin', category: 'Nope' })).error).toBe(true);
    expect((await call('get_moves', { libraryScope: 'builtin', query: 7 })).error).toBe(true);
  });
  it('places an animation’s lanes on the lanes it is mapped to, in one undo step', async () => {
    const d = songDataFor(E.songId!);
    d.kfTracks.push({ id: 'tail', name: 'TAIL', addr: '', color: '#fff', smooth: false, keys: [[0, 0.1], [18, 0.1]] });
    const flash = (await call('get_moves', { libraryScope: 'builtin', query: 'ShowPassingFlash' })).value.moves[0];
    const [head, tail] = flash.lanes.map((l: { id: string }) => l.id);
    const p = await call('place_move', { libraryScope: 'builtin', moveId: flash.id, placement: { kind: 'playhead', beat: 4, trackMap: { [head]: 'dim', [tail]: 'tail' } } });
    expect(p.error, JSON.stringify(p.value)).toBe(false); expect(p.value.unplaced).toEqual([]);
    const depth = undoDepth(), done = await call('place_move', { planId: p.value.planId });
    expect(done.error, JSON.stringify(done.value)).toBe(false); expect(undoDepth()).toBe(depth + 1);
    const { sampleKeys } = await import('./parameterEvaluation');
    const dim = E.kfTracks.find((t) => t.id === 'dim')!, tl = E.kfTracks.find((t) => t.id === 'tail')!;
    expect(sampleKeys(dim.keys, 5.5, false)).toBe(1);                    // the head has left the path's end by 3/4 of the second
    expect(sampleKeys(tl.keys, 4.4, false)).toBe(0);                     // the tail has not yet entered it by a fifth
    expect(sampleKeys(dim.keys, 7, false)).toBeCloseTo(0.1, 9);          // after the move the lane is as it was
  });
});
