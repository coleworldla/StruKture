import { beforeEach, describe, expect, it } from 'vitest';
import { autoAddressForContext, collectOutputs, mappings, restoreMappings, routeOutputValue, setMappings, setRouteResponse, updateMapping, zeroPackets, type Mapping } from './routing';
import { defaultRouteResponse } from './routeResponse';
import { E } from './state';
import { defaultSettings, useSettings } from '@/settings/settings';
import { foldOutgoing, mirrorOutgoingProvenance } from './oscOutgoing';
import { withMirror } from './oscMirror';
import type { Analysis } from './analysis';
import { clearHistory, redo, undo, undoDepth } from './notes';
import { useProject } from './projectStore';
import { logEntries } from '@/log/log';

const route = (patch: Partial<Mapping> = {}): Mapping => ({ id: 'a', src: 'KEY·Level', curve: 'kf:level', color: '#fff', target: 'LightAct', addr: '/level', kind: 'OSC', on: true, songId: null, ...patch });
beforeEach(() => {
  E.songId = null;
  E.A = { dur: 10, bpm: 120, beatDur: 0.5, totalBeats: 20, beats: [0, 0.5, 1], downbeats: [0] } as Analysis;
  E.kfTracks = [{ id: 'level', name: 'Level', addr: '', color: '#fff', smooth: false, keys: [[0, 0.6]] }];
  useSettings.getState().replace(defaultSettings());
  setMappings([route()]);
  clearHistory();
});
describe('route response integration', () => {
  it('keeps old packets/MIDI and default realtime outputs byte-for-byte when absent or disabled', () => {
    const old = [route(), route({ id: 'b', kind: 'MIDI', addr: 'MIDI CC 12 · ch 2' })];
    setMappings(old);
    const opts = { natOsc: true, blackout: false };
    const before = collectOutputs(0, 0, opts);
    // Frozen 0.26.0 route values/type tags (the realtime packets are checked independently below).
    expect(before.packets[0].args).toEqual([{ f: 0.6 }]);
    expect(before.midi).toEqual([[0xb1, 12, 76]]);
    setMappings(old.map(m => ({ ...m, response: { ...defaultRouteResponse(), enabled: false, min: 0.9, max: 1, invert: true } })));
    const after = collectOutputs(0, 0, opts);
    expect(JSON.stringify(after.packets)).toBe(JSON.stringify(before.packets));
    expect(after.midi).toEqual(before.midi);
    expect(after.shown).toEqual(before.shown);
    expect(after.provenance.every(p => p === undefined)).toBe(true);
  });
  it('processes routes before OSC rounding and MIDI bytes; blackout/panic win over min and inversion', () => {
    const response = { ...defaultRouteResponse(), shape: { kind: 'ease' as const, mode: 'easein' }, min: 0.2, max: 0.8 };
    setMappings([route({ response }), route({ id: 'b', argType: 'i', response }), route({ id: 'c', kind: 'MIDI', addr: 'MIDI CC 12 · ch 2', response })]);
    const out = collectOutputs(0, 0, { natOsc: true, blackout: false });
    expect(out.packets[0].args).toEqual([{ f: 0.3296 }]);
    expect(out.packets[1].args).toEqual([{ i: 0 }]);
    expect(out.midi).toEqual([[0xb1, 12, 42]]);
    expect(out.packets.filter(p => p.address.includes('/realtime/')).every(p => p.args[0] && 'f' in p.args[0])).toBe(true);
    expect(routeOutputValue(mappings()[0], 0.6, true)).toBe(0);
    expect(collectOutputs(0, 0, { natOsc: false, blackout: true }).packets.map(p => p.args)).toEqual([[{ f: 0 }], [{ i: 0 }]]);
    expect(zeroPackets(false).map(p => p.args)).toEqual([[{ f: 0 }], [{ i: 0 }]]);
  });
  it('freezes sent provenance through later edits, duplicate addresses and mirrored copies without adding packet fields', () => {
    setMappings([route({ response: defaultRouteResponse() }), route({ id: 'b', response: { ...defaultRouteResponse(), invert: true } })]);
    const out = collectOutputs(0, 0, { natOsc: false, blackout: false });
    updateMapping('b', { response: { ...defaultRouteResponse(), min: 0.8, max: 1 } });
    const mirrored = withMirror(out.packets, { host: '127.0.0.2', port: 9010 });
    const provenance = mirrorOutgoingProvenance(out.packets, mirrored, out.provenance);
    const rows = foldOutgoing([], mirrored.map((p, i) => ({ p, provenance: provenance[i], at: 1, kind: 'route' as const })));
    expect(rows).toHaveLength(2);
    for (const r of rows) { expect(r.count).toBe(2); expect(r.provenance).toMatchObject({ routeId: 'b', input: 0.6, output: 0.4 }); }
    expect(Object.keys(mirrored[0]).sort()).toEqual(['address', 'args', 'host', 'port']);
    const cleared = foldOutgoing(rows, [{ p: out.packets[0], kind: 'transport', at: 2 }]);
    expect(cleared[0].provenance).toBeUndefined();
  });
  it('plans addresses from destination context without reading the active song or its tracks', () => {
    const m = route({ songId: 'other' });
    E.kfTracks[0].addr = '/wrong-active';
    expect(autoAddressForContext(m, { songName: 'Face Card', tracks: [] })).toBe('/strukture/lightact/facecard/key_level');
    expect(autoAddressForContext(m, { songName: 'Face Card', tracks: [{ id: 'level', addr: '/destination' }] })).toBe('/destination');
    expect(autoAddressForContext({ ...m, kind: 'MIDI' }, { songName: 'Other', tracks: [] }, [{ kind: 'MIDI', addr: 'MIDI CC 1 · ch 1' }])).toBe('MIDI CC 2 · ch 1');
    expect(autoAddressForContext({ ...m, curve: 'ext:audioslice.kick.onset' }, { songName: 'Other', tracks: [], sourceSlug: 'as_kick_onset' })).toBe('/strukture/lightact/other/as_kick_onset');
  });
  it('applies once, keeps other route edits on undo/redo, and does not dirty a no-op or invalid request', () => {
    useProject.setState({ dirty: false });
    expect(setRouteResponse('a', null)).toEqual({ changed: false });
    expect(setRouteResponse('a', { ...defaultRouteResponse(), min: 0.9, max: 0.1 }).changed).toBe(false);
    expect(undoDepth()).toBe(0);
    expect(useProject.getState().dirty).toBe(false);
    const logs = logEntries().length;
    expect(setRouteResponse('a', defaultRouteResponse())).toEqual({ changed: true });
    expect(undoDepth()).toBe(1);
    expect(logEntries().length - logs).toBe(1);
    updateMapping('a', { addr: '/new-address' });
    expect(undo()).toBe(true);
    expect(mappings()[0].response).toBeUndefined();
    expect(mappings()[0].addr).toBe('/new-address');
    expect(redo()).toBe(true);
    expect(mappings()[0].response).toEqual(defaultRouteResponse());
    useProject.setState({ dirty: false });
    expect(setRouteResponse('a', defaultRouteResponse())).toEqual({ changed: false });
    expect(undoDepth()).toBe(1);
    expect(useProject.getState().dirty).toBe(false);
  });
  it('refuses stale response undo and validates a complete list before replacing any route', () => {
    expect(setRouteResponse('a', defaultRouteResponse()).changed).toBe(true);
    updateMapping('a', { response: { ...defaultRouteResponse(), invert: true } });
    expect(undo()).toBe(false);
    expect(mappings()[0].response?.invert).toBe(true);
    expect(undoDepth()).toBe(1);
    const before = mappings();
    expect(() => setMappings([route({ id: 'replacement' }), route({ response: { ...defaultRouteResponse(), min: NaN } })])).toThrow();
    expect(mappings()).toBe(before);
  });
  it('restores detached response data with compilation but leaves transaction notifications to its caller', () => {
    useProject.setState({ dirty: false });
    restoreMappings(JSON.parse(JSON.stringify([route({ response: { ...defaultRouteResponse(), invert: true } })])));
    expect(routeOutputValue(mappings()[0], 0.6)).toBe(0.4);
    expect(useProject.getState().dirty).toBe(false);
    expect(undoDepth()).toBe(0);
  });
});
