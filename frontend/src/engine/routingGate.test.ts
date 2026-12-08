/**
 * BEAT GATES [0.42.0] in ROUTING's route list — the GATE written as one undo step with its LOG line, validated wherever a
 * route list is replaced, shared by DUPLICATE, part of a template's route signature; MIDI NOTE routes that stay NOTE
 * routes through ↺, a retarget and a template; the kind select; + ROUTE's kinds; and the route-list listener.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  addMapping, autoAddressForContext, DEFAULT_MAPPINGS, duplicatePlan, duplicateRoute, isFactoryRoute, mappings, onRoutesChanged, resetMappingAddress, restoreMappings,
  routeKindChoice, setMappings, setRouteGate, setRouteKind, setRouteSource, updateMapping, type Mapping,
} from './routing';
import { validateRouteGate, type RouteGate } from './routeGate';
import { captureTemplate, planTemplate, type TemplateTarget } from './songTemplate';
import { validateReuseLibrary, reuseCopy } from './reuseValidation';
import { applyReuseTransaction } from './reuseTransactions';
import { allSongData, setActiveSong, songDataFor } from './state';
import { clearHistory, redo, undo, undoDepth } from './notes';
import { defaultSettings, useSettings } from '@/settings/settings';
import { logEntries } from '@/log/log';

const route = (patch: Partial<Mapping> = {}): Mapping => ({ id: 'a', src: 'AN·ENERGY', curve: 'energy', color: '#fff', target: 'TouchDesigner', addr: '/a', kind: 'OSC', on: true, songId: null, ...patch });
const gate = (over: Record<string, unknown> = {}): RouteGate => {
  const r = validateRouteGate({ version: 1, enabled: true, length: { n: 0.5, unit: 'beat' }, repeat: { every: { n: 1, unit: 'beat' }, offsetBeats: 0 }, send: 'stream', ...over });
  if (!r.ok) throw new Error(r.error);
  return r.gate;
};
const lastLog = () => logEntries().at(-1)!.msg;
const row = (id: string) => mappings().find((m) => m.id === id)!;

beforeEach(() => {
  useSettings.getState().replace(defaultSettings());
  allSongData().clear();
  setActiveSong(null);
  setMappings([route()]);
  clearHistory();
});

describe('setRouteGate — APPLY in the GATE editor, set_route', () => {
  it('one undo step, undone and redone, its LOG line; the same GATE again changes nothing', () => {
    const logs = logEntries().length;
    expect(setRouteGate('a', gate())).toEqual({ changed: true });
    expect(undoDepth()).toBe(1);
    expect(logEntries().length - logs).toBe(1);
    expect(lastLog()).toBe('AN·ENERGY · GATE applied — every beat · ½ beat · STREAM');
    expect(Object.isFrozen(row('a').gate)).toBe(true);
    expect(setRouteGate('a', { ...gate() })).toEqual({ changed: false });
    expect(undoDepth()).toBe(1);
    updateMapping('a', { addr: '/moved' });
    expect(undo()).toBe(true);
    expect(row('a').gate).toBeUndefined();
    expect(row('a').addr).toBe('/moved');                       // other route edits stay
    expect(redo()).toBe(true);
    expect(row('a').gate).toEqual(gate());
  });

  it('refuses a GATE that does not validate, one nothing opens, and a route that is gone — nothing changes', () => {
    expect(setRouteGate('a', { ...gate(), send: 'burst' })).toEqual({ changed: false, error: 'GATE SEND is stream or edges' });
    expect(setRouteGate('a', gate({ repeat: null }))).toEqual({ changed: false, error: 'Nothing opens this GATE: AN·ENERGY has no beats or hits of its own — switch REPEAT on to open it every N beats or bars.' });
    expect(setRouteGate('gone', gate())).toEqual({ changed: false, error: 'Route no longer exists' });
    expect(undoDepth()).toBe(0);
    expect(row('a').gate).toBeUndefined();
    // switched off, the same settings are kept (ENABLED off: no source problem to refuse)
    expect(setRouteGate('a', gate({ repeat: null, enabled: false })).changed).toBe(true);
  });

  it('says what the route plays after: disabled, removed, or back to its source\'s own; (mcp) when the model did it', () => {
    setRouteGate('a', gate(), 'mcp');
    expect(lastLog()).toBe('AN·ENERGY · GATE applied — every beat · ½ beat · STREAM (mcp)');
    setRouteGate('a', gate({ enabled: false }));
    expect(lastLog()).toBe('AN·ENERGY · GATE disabled — it plays ungated');
    setRouteGate('a', null);
    expect(lastLog()).toBe('AN·ENERGY · GATE removed');
    setMappings([route({ id: 'on', src: 'ON·BEAT', curve: 'on:beat' })]);
    setRouteGate('on', gate({ length: { n: 1, unit: 'bar' }, repeat: null, send: 'edges' }));
    expect(lastLog()).toBe('ON·BEAT · GATE applied — every beat · 1 beat · EDGES (cut to the REPEAT)');
    setRouteGate('on', gate({ enabled: false, repeat: null }));
    expect(lastLog()).toBe('ON·BEAT · GATE disabled — it plays its own: every beat · ¼ beat · EDGES');
    setRouteGate('on', null);
    expect(lastLog()).toBe('ON·BEAT · GATE back to its own — every beat · ¼ beat · EDGES');
  });

  it('a source change its GATE no longer fits is a warning', () => {
    setMappings([route({ id: 'k', src: 'AN·KICK', curve: 'kick', gate: gate({ repeat: null, send: 'edges' }) })]);
    setRouteSource('k', { v: 'bass', name: 'AN·BASS', color: '#fff' });
    expect(logEntries().at(-1)).toMatchObject({ level: 'warn', msg: 'AN·BASS · its GATE never opens now — Nothing opens this GATE: AN·BASS has no beats or hits of its own — switch REPEAT on to open it every N beats or bars.' });
  });
});

describe('a GATE wherever a route list is replaced', () => {
  it('restoreMappings validates every GATE first: an invalid one replaces nothing', () => {
    const before = mappings();
    expect(() => setMappings([route({ id: 'b' }), route({ gate: { version: 2 } as never })])).toThrow('Unsupported GATE version');
    expect(mappings()).toBe(before);
  });

  it('a validated GATE passes as it is; a copy of one comes back validated and frozen', () => {
    const g = gate();
    setMappings([route({ gate: g })]);
    expect(row('a').gate).toBe(g);
    restoreMappings([route({ gate: JSON.parse(JSON.stringify(g)) })]);
    expect(row('a').gate).not.toBe(g);
    expect(row('a').gate).toEqual(g);
    expect(Object.isFrozen(row('a').gate)).toBe(true);
  });

  it('DUPLICATE shares the GATE; copies of a MIDI NOTE route take the next free notes after its own (X19)', () => {
    const g = gate();
    setMappings([route({ gate: g }), route({ id: 'n', kind: 'MIDI', addr: 'MIDI NOTE 60 · ch 10', curve: 'kick', src: 'AN·KICK' }), route({ id: 'x', kind: 'MIDI', addr: 'MIDI NOTE 61 · ch 10' })]);
    const copies = duplicateRoute('a', 2);
    expect(copies.every((c) => c.gate === g)).toBe(true);
    const notes = duplicateRoute('n', 3);
    expect(notes.map((c) => c.addr)).toEqual(['MIDI NOTE 62 · ch 10', 'MIDI NOTE 63 · ch 10', 'MIDI NOTE 64 · ch 10']);
    expect(notes.every((c) => routeKindChoice(c) === 'MIDI NOTE')).toBe(true);
  });

  it('a new project\'s example route with a GATE is the user\'s', () => {
    const m = DEFAULT_MAPPINGS().find((x) => x.on)!;
    expect(isFactoryRoute(m)).toBe(true);
    expect(isFactoryRoute({ ...m, gate: gate() })).toBe(false);
  });

  it('a template\'s route that differs only by its GATE is applied, not taken for one already there (C6)', () => {
    const target = (songId: string, mappings: Mapping[] = []): TemplateTarget => ({ songId, name: songId, tracks: [], groups: [], profiles: [], presets: [], pendingBindings: [], mappings, endBeat: 16, sourceKeys: ['energy'] });
    const plain = route({ id: 'p', songId: 's', addrAuto: false, addr: '/x' });
    const t = captureTemplate(target('s', [{ ...plain, gate: gate() }]), { id: 't', name: 'Gated', now: 1 });
    expect(t.routes[0].route.gate).toEqual(gate());
    let n = 0;
    const plan = planTemplate(t, [target('d', [{ ...plain, id: 'q', songId: 'd' }])], { includeKeys: false, overwrite: true, newId: (p) => `${p}_${++n}` });
    expect(plan.routes.filter((r) => r.songId === 'd').map((r) => !!r.gate)).toEqual([false, true]);
    const same = planTemplate(t, [target('d', [{ ...plain, id: 'q', songId: 'd', gate: gate() }])], { includeKeys: false, overwrite: true, newId: (p) => `${p}_${++n}` });
    expect(same.routes).toHaveLength(1);
  });

  it('a template with a GATE that does not validate is refused', () => {
    const lib = { schema: 1, moves: [], templates: [{ id: 't', version: 1, name: 'Bad', createdAt: 1, updatedAt: 1, includesKeys: false, tracks: [], groups: [], profiles: [], bindings: [],
      routes: [{ id: 'r', sourceKey: 'energy', sourceName: 'AN·ENERGY', route: { src: 'AN·ENERGY', color: '#fff', target: 'TD', addr: '/x', kind: 'OSC', on: true, gate: { version: 1, enabled: true, length: { n: 1, unit: 'beat' }, repeat: null, send: 'loud' } } }] }] };
    expect(validateReuseLibrary(lib)).toEqual({ ok: false, error: 'Invalid template gate: GATE SEND is stream or edges' });
  });
});

describe('MIDI NOTE routes stay MIDI NOTE routes', () => {
  it('↺ keeps its note while no other route plays it on its channel, else the next free from 36', () => {
    setMappings([route({ id: 'n', kind: 'MIDI', addr: 'MIDI NOTE 40 · ch 2', addrAuto: false })]);
    resetMappingAddress('n');
    expect(row('n')).toMatchObject({ addr: 'MIDI NOTE 40 · ch 2', addrAuto: true });
    setMappings([...mappings(), route({ id: 'o', kind: 'MIDI', addr: 'MIDI NOTE 40 · ch 2' }), route({ id: 'p', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 2' })]);
    resetMappingAddress('n');
    expect(row('n').addr).toBe('MIDI NOTE 37 · ch 2');
  });

  it('a retarget of an automatic address keeps the note; a template plans it as a NOTE route', () => {
    setMappings([route({ id: 'n', kind: 'MIDI', addr: 'MIDI NOTE 40 · ch 2', addrAuto: true })]);
    updateMapping('n', { curve: 'bass', src: 'AN·BASS' });
    expect(row('n').addr).toBe('MIDI NOTE 40 · ch 2');
    expect(autoAddressForContext({ ...row('n'), songId: 'd' }, { songName: 'D', tracks: [] }, [])).toBe('MIDI NOTE 40 · ch 2');
    expect(autoAddressForContext({ ...row('n'), songId: 'd' }, { songName: 'D', tracks: [] }, [route({ id: 'z', kind: 'MIDI', addr: 'MIDI NOTE 40 · ch 2' })])).toBe('MIDI NOTE 36 · ch 2');
    // a NOTE route never takes a CC from the CC routes, and a CC route never counts a note as a CC
    expect(autoAddressForContext(route({ kind: 'MIDI' }), { songName: 'D', tracks: [] }, [route({ kind: 'MIDI', addr: 'MIDI NOTE 1 · ch 1' })])).toBe('MIDI CC 1 · ch 1');
  });

  it('↺ and DUPLICATE keep a NOTE address that does not parse a MIDI NOTE route: the next free from 36 on the channel it names, else 10 (X4)', () => {
    const cases: [string, string, string[]][] = [
      ['MIDI NOTE C1 · ch 3', 'MIDI NOTE 37 · ch 3', ['MIDI NOTE 37 · ch 3', 'MIDI NOTE 38 · ch 3']],
      ['MIDI NOTE 36 · ch 17', 'MIDI NOTE 36 · ch 10', ['MIDI NOTE 36 · ch 10', 'MIDI NOTE 37 · ch 10']],
      ['MIDI NOTE 200 · ch 10', 'MIDI NOTE 36 · ch 10', ['MIDI NOTE 36 · ch 10', 'MIDI NOTE 37 · ch 10']],
    ];
    for (const [addr, reset, copies] of cases) {
      setMappings([route({ id: 'n', kind: 'MIDI', addr, addrAuto: false }), route({ id: 'o', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 3' })]);
      expect(routeKindChoice(row('n')), addr).toBe('MIDI NOTE');
      expect(duplicatePlan(row('n'), 2).addrs, addr).toEqual(copies);
      resetMappingAddress('n');
      expect(row('n'), addr).toMatchObject({ addr: reset, addrAuto: true });
    }
  });

  it('a MIDI CC route\'s automatic address keeps its channel — the one the kind select took from the NOTE (X28) — through a source change, ↺ and DUPLICATE', () => {
    setMappings([route({ id: 'n', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10', addrAuto: true }), route({ id: 'c', kind: 'MIDI', addr: 'MIDI CC 1 · ch 1' })]);
    setRouteKind('n', 'MIDI CC');
    expect(row('n')).toMatchObject({ addr: 'MIDI CC 1 · ch 10', addrAuto: true });   // CC 1 is taken on channel 1 only
    setRouteSource('n', { v: 'bass', name: 'AN·BASS', color: '#fff' });
    expect(row('n').addr).toBe('MIDI CC 1 · ch 10');
    updateMapping('n', { target: 'Notch' });
    expect(row('n').addr).toBe('MIDI CC 1 · ch 10');
    resetMappingAddress('n');
    expect(row('n').addr).toBe('MIDI CC 1 · ch 10');
    expect(duplicatePlan(row('n'), 2).addrs).toEqual(['MIDI CC 2 · ch 10', 'MIDI CC 3 · ch 10']);
    // a route with no CC address yet is on channel 1, past the CCs taken there
    setMappings([...mappings(), route({ id: 'x', addrAuto: true, addr: '/strukture/TD/an_energy' })]);
    updateMapping('x', { kind: 'MIDI' });
    expect(row('x').addr).toBe('MIDI CC 2 · ch 1');
  });

  it('a template keeps a NOTE route\'s note in every song it goes to: SONG routes of two songs never play together — an every-song route on the note still takes it', () => {
    const kick = route({ id: 'k', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10', addrAuto: true, songId: 'A', curve: 'kick', src: 'AN·KICK' });
    const target = (songId: string, maps: Mapping[] = []): TemplateTarget => ({ songId, name: songId, tracks: [], groups: [], profiles: [], presets: [], pendingBindings: [], mappings: maps, endBeat: 16, sourceKeys: ['kick'] });
    const t = captureTemplate(target('A', [kick]), { id: 't', name: 'Kick', now: 1 });
    let n = 0;
    const plan = planTemplate(t, [target('A', [kick]), target('B'), target('C'), target('D')], { includeKeys: false, overwrite: true, newId: (p) => `${p}_${++n}` });
    expect(plan.routes.filter((r) => r.songId !== 'A').map((r) => `${r.songId} ${r.addr}`)).toEqual(['B MIDI NOTE 36 · ch 10', 'C MIDI NOTE 36 · ch 10', 'D MIDI NOTE 36 · ch 10']);
    const inB = { ...kick, songId: 'B' };
    expect(autoAddressForContext(inB, { songName: 'B', tracks: [] }, [kick, route({ id: 'all', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10' })])).toBe('MIDI NOTE 37 · ch 10');
    expect(autoAddressForContext(inB, { songName: 'B', tracks: [] }, [kick, route({ id: 'b', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10', songId: 'B' })])).toBe('MIDI NOTE 37 · ch 10');
  });

  it('the kind select: OSC, MIDI CC, MIDI NOTE, DMX — the GATE stays; one LOG line each', () => {
    const g = gate();
    setMappings([route({ gate: g, addrAuto: true, addr: '/strukture/TD/an_energy' })]);
    setRouteKind('a', 'MIDI NOTE');
    expect(row('a')).toMatchObject({ kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10', addrAuto: true, gate: g });
    expect(lastLog()).toBe('AN·ENERGY → MIDI NOTE 36 · ch 10 · MIDI NOTE — one note per GATE opening');
    setRouteKind('a', 'MIDI CC');
    expect(row('a')).toMatchObject({ kind: 'MIDI', addr: 'MIDI CC 1 · ch 10' });   // the NOTE's channel (X28)
    expect(lastLog()).toBe('AN·ENERGY → MIDI CC 1 · ch 10 · MIDI CC — the value as a controller, 0–127');
    setRouteKind('a', 'DMX');
    expect(row('a')).toMatchObject({ kind: 'DMX', addr: 'Art-Net U1 · Ch 1' });
    expect(lastLog()).toBe('AN·ENERGY → Art-Net U1 · Ch 1 · DMX');
    setRouteKind('a', 'OSC');
    expect(row('a')).toMatchObject({ kind: 'OSC', addr: '/strukture/TD/an_energy', gate: g });
    expect(lastLog()).toBe('AN·ENERGY → /strukture/TD/an_energy · OSC');
    // from a CC on channel 3, a NOTE on channel 3; the same kind again does nothing
    setMappings([route({ kind: 'MIDI', addr: 'MIDI CC 7 · ch 3' }), route({ id: 'b', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 3' })]);
    setRouteKind('a', 'MIDI NOTE');
    expect(row('a').addr).toBe('MIDI NOTE 37 · ch 3');
    const logs = logEntries().length;
    setRouteKind('a', 'MIDI NOTE');
    expect(logEntries().length).toBe(logs);
  });
});

describe('+ ROUTE\'s kinds (addMapping)', () => {
  it('OSC as before; MIDI CC, MIDI NOTE (note, channel) and DMX at their automatic addresses; a GATE stored validated', () => {
    setMappings([route({ id: 'cc', kind: 'MIDI', addr: 'MIDI CC 1 · ch 1' }), route({ id: 'nt', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10' })]);
    const src = { v: 'kick', name: 'AN·KICK', color: '#ff5c33' };
    expect(addMapping(null, { source: src, target: 'TouchDesigner' })).toMatchObject({ kind: 'OSC', addr: '/strukture/TD/an_kick', addrAuto: true });
    expect(addMapping(null, { source: src, kind: 'MIDI CC' })).toMatchObject({ kind: 'MIDI', addr: 'MIDI CC 2 · ch 1', addrAuto: true });
    expect(addMapping(null, { source: src, kind: 'MIDI NOTE' })).toMatchObject({ kind: 'MIDI', addr: 'MIDI NOTE 37 · ch 10', addrAuto: true });
    expect(addMapping(null, { source: src, kind: 'MIDI NOTE', note: 50, channel: 2 })).toMatchObject({ addr: 'MIDI NOTE 50 · ch 2', addrAuto: false });
    expect(addMapping(null, { source: src, kind: 'MIDI NOTE', channel: 4 })).toMatchObject({ addr: 'MIDI NOTE 36 · ch 4', addrAuto: false });
    expect(addMapping(null, { source: src, kind: 'DMX' })).toMatchObject({ kind: 'DMX', addr: 'Art-Net U1 · Ch 1' });
    const loose = JSON.parse(JSON.stringify(gate())) as RouteGate;
    const m = addMapping(null, { source: { v: 'energy', name: 'AN·ENERGY', color: '#fff' }, kind: 'MIDI NOTE', gate: loose, all: true, by: 'from REALTIME' });
    expect(Object.isFrozen(m.gate)).toBe(true);
    expect(m).toMatchObject({ songId: null, addr: 'MIDI NOTE 38 · ch 10' });
    expect(lastLog()).toBe('route added · AN·ENERGY → MIDI NOTE 38 · ch 10 · every song (from REALTIME)');
  });
});

describe('onRoutesChanged', () => {
  it('is told of setMappings, a reuse transaction and its undo, and a template applied — until it is removed', () => {
    let n = 0;
    const off = onRoutesChanged(() => { n++; });
    setMappings([route()]);
    expect(n).toBe(1);
    songDataFor('d');
    setActiveSong('d');                                         // (its undo is the active song's)
    const before = n;
    const r = applyReuseTransaction({ label: 'test', scope: { songs: [{ songId: 'd' }], routeSongIds: ['d'] }, apply: () => restoreMappings([...mappings(), route({ id: 'r', songId: 'd' })]) });
    expect(r.changed).toBe(true);
    expect(n).toBeGreaterThan(before);
    const applied = n;
    expect(undo()).toBe(true);
    expect(n).toBeGreaterThan(applied);
    // a template applied: its plan's routes restored in a reuse transaction (songTemplateStore)
    const target: TemplateTarget = { songId: 'd', name: 'd', tracks: [], groups: [], profiles: [], presets: [], pendingBindings: [], mappings: mappings(), endBeat: 16, sourceKeys: ['energy'] };
    const t = captureTemplate({ ...target, mappings: [route({ id: 's', songId: 'd', addr: '/s', addrAuto: false, gate: gate() })] }, { id: 't', name: 'T', now: 1 });
    let k = 0;
    const plan = planTemplate(t, [target], { includeKeys: false, overwrite: true, newId: (p) => `${p}_${++k}` });
    const was = n;
    applyReuseTransaction({ label: 'template', scope: { songs: [{ songId: 'd', layout: true }], routeSongIds: ['d'] }, apply: () => restoreMappings(reuseCopy(plan.routes)) });
    expect(n).toBeGreaterThan(was);
    expect(mappings().find((m) => m.songId === 'd')!.gate).toEqual(gate());
    off();
    const last = n;
    setMappings([route()]);
    expect(n).toBe(last);
  });
});
