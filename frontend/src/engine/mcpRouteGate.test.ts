/**
 * BEAT GATES + LIVE OVERRIDE over MCP [0.42.0]: set_route and add_route take a GATE (validated, a GATE nothing would open
 * refused, one undo step with the other fields), add_route makes MIDI NOTE routes, set_route_override sets and releases an
 * OVERRIDE as a double-click does, get_routes and get_route_values report the gate and the override — get_route_values'
 * value is the row's meter, for every case the shared value function has (C1) — and OSC COMMANDS says what a gated route
 * carries.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleMcpRequest, toolList } from './mcp';
import { frameIndex, mappings, routeLive, setMappings, type Mapping } from './routing';
import { gateFrame, startGateEngine } from './gateRuntime';
import { gateViews, setGateViewForTest } from './gateState';
import { routeOverrides } from './routeOverride';
import { resetNotesForTest, setNotePortForTest } from './noteOut';
import { isValidatedGate, validateRouteGate, type RouteGate } from './routeGate';
import { defaultRouteResponse } from './routeResponse';
import { oscCommands } from './oscCommands';
import { registerRef, startTick } from './tick';
import { now, pause, seekTo, setBuffer, useTransport } from './clock';
import { allSongData, setActiveSong, songDataFor } from './state';
import { usePerform } from './perform';
import { clearHistory, undo, undoDepth } from './notes';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { useSettings } from '@/settings/settings';
import { logEntries } from '@/log/log';
import { fakeMidiPort, gateAnalysis, gateRoute, midiBytes, oscPackets, resetWire } from '@/test/gateTestKit';

vi.mock('@/bridge/juce', async (orig) => ({ ...(await orig<typeof import('@/bridge/juce')>()), isNative: () => true, invoke: (await import('@/test/gateTestKit')).fakeInvoke }));

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { isError: r.isError, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};
const refusal = async (name: string, args: Record<string, unknown>) => {
  const r = await call(name, args);
  expect(r.isError, JSON.stringify(args)).toBe(true);
  return r.value as string;
};
const routingLines = () => logEntries().filter((e) => e.src === 'routing');
const stored = (id: string) => mappings().find((m) => m.id === id)!;

/** the GATE editor's draft for a level source: every beat, ½ beat long */
const GATE = { version: 1, enabled: true, length: { n: 0.5, unit: 'beat' }, repeat: { every: { n: 1, unit: 'beat' }, offsetBeats: 0 }, send: 'stream' };
const gate = (over: Record<string, unknown> = {}): RouteGate => {
  const r = validateRouteGate({ ...GATE, ...over });
  if (!r.ok) throw new Error(r.error);
  return r.gate;
};

const SONG = 'gate-song';
const T = 2;                         // frame 60 of the song: AN·ENERGY 0.625
const notes = fakeMidiPort('Notes');
const settings0 = useSettings.getState().set;
beforeEach(() => {
  clearHistory();
  usePrefs.setState({ mcpDev: false, mcpFollow: false });
  useSettings.setState({ set: { ...settings0, oscMs: 66, natOsc: false, mirrorOn: false, midiOut: 'Notes', dests: [{ on: true, name: 'TouchDesigner', host: '127.0.0.1', port: '9000' }] } });
  allSongData().clear(); useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().addSong({ id: SONG, name: 'Gates', dur: 30, bpm: 120, nEv: 0, source: '' });
  const A = gateAnalysis();
  A.C.energy = new Float32Array(900).fill(0.625);
  songDataFor(SONG).analysis = A; setActiveSong(SONG); setBuffer(null);
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null }); seekTo(T);
  usePerform.setState({ blackout: false });
  gateViews.clear(); routeOverrides.clear();
  resetNotesForTest(); setNotePortForTest(notes); notes.sent.length = 0;
  setMappings([]);
  resetWire();
});
afterEach(() => {
  gateViews.clear(); routeOverrides.clear(); resetNotesForTest();
  usePerform.setState({ blackout: false }); useSettings.setState({ set: settings0 });
});

describe('set_route gate', () => {
  it('validates the GATE as APPLY does, reports it, logs it, and null takes it off', async () => {
    setMappings([gateRoute('r1')]);
    const row = (await call('set_route', { id: 'r1', gate: GATE })).value;
    expect(row).toMatchObject({ gate: GATE, gateLabel: 'every beat · ½ beat · STREAM', gateImplicit: false });
    expect(isValidatedGate(stored('r1').gate)).toBe(true);
    expect(Object.isFrozen(stored('r1').gate)).toBe(true);
    expect(routingLines().at(-1)!.msg).toBe('AN·ENERGY — route updated by MCP · GATE every beat · ½ beat · STREAM');
    // the same GATE again changes nothing
    const depth = undoDepth();
    expect((await call('set_route', { id: 'r1', gate: GATE })).value.gate).toEqual(GATE);
    expect(undoDepth()).toBe(depth);

    const off = (await call('set_route', { id: 'r1', gate: null })).value;
    expect(off).toMatchObject({ gate: null, gateLabel: null, gateImplicit: false });
    expect('gate' in stored('r1')).toBe(false);
    expect(routingLines().at(-1)!.msg).toBe('AN·ENERGY — route updated by MCP · GATE removed');
  });

  it('refuses a GATE that does not validate, and one nothing would open — the route stays as it was', async () => {
    setMappings([gateRoute('r1')]);
    expect(await refusal('set_route', { id: 'r1', gate: { ...GATE, version: 2 } })).toBe('Unsupported GATE version');
    expect(await refusal('set_route', { id: 'r1', gate: { ...GATE, length: { n: 0.01, unit: 'beat' } } })).toBe('GATE LENGTH runs from 1/16 beat to 64 bars, in steps of 1/16 beat');
    expect(await refusal('set_route', { id: 'r1', gate: { ...GATE, send: 'burst' } })).toBe('GATE SEND is stream or edges');
    expect(await refusal('set_route', { id: 'r1', gate: 'every beat' })).toBe('GATE needs an object');
    expect(await refusal('set_route', { id: 'r1', gate: { ...GATE, repeat: null } })).toBe('Nothing opens this GATE: AN·ENERGY has no beats or hits of its own — switch REPEAT on to open it every N beats or bars.');
    expect(await refusal('set_route', { id: 'r1', source: 'on:section', gate: GATE })).toBe('ON·SECTION opens at each section start and takes no REPEAT — ON·BEAT or ON·BAR with a REPEAT opens on the grid.');
    expect(await refusal('set_route', { id: 'r1', gate: { ...GATE, length: 'drawn' } })).toBe('AS DRAWN is each SIGNAL NOTE\'s own length — for a NOTE· lane with REPEAT off.');
    // ENABLED off keeps settings no source could open
    expect((await call('set_route', { id: 'r1', gate: { ...GATE, enabled: false, repeat: null } })).value).toMatchObject({ gateLabel: null, gate: { enabled: false } });
    expect(routingLines().at(-1)!.msg).toBe('AN·ENERGY — route updated by MCP · GATE disabled — it plays ungated');
    expect(stored('r1')).toMatchObject({ curve: 'energy', gate: { enabled: false } });
  });

  it('a new source under the route\'s own GATE is refused when nothing would open it; a GATE saved so is no reason to refuse anything else', async () => {
    setMappings([gateRoute('r1', { src: 'AN·KICK', curve: 'kick' })]);
    expect((await call('set_route', { id: 'r1', gate: { ...GATE, repeat: null, send: 'edges' } })).value.gateLabel).toBe('each kick · ½ beat · EDGES');
    expect(await refusal('set_route', { id: 'r1', source: 'AN·ENERGY' })).toBe('Nothing opens this GATE: AN·ENERGY has no beats or hits of its own — switch REPEAT on to open it every N beats or bars.');
    expect(stored('r1').curve).toBe('kick');
    // the source and a GATE that fits it, in one call
    expect((await call('set_route', { id: 'r1', source: 'AN·ENERGY', gate: GATE })).value).toMatchObject({ sourceKey: 'energy', gateLabel: 'every beat · ½ beat · STREAM' });
    // a GATE nothing opens, from an older edit: switching the route off is still allowed
    setMappings([gateRoute('r2', { gate: gate({ repeat: null }) })]);
    expect((await call('set_route', { id: 'r2', on: false })).value).toMatchObject({ on: false, gateLabel: 'never opens — Nothing opens this GATE: AN·ENERGY has no beats or hits of its own — switch REPEAT on to open it every N beats or bars.' });
  });

  it('a GATE with the other fields is one undo step; a source\'s own GATE comes back when its GATE is removed', async () => {
    setMappings([gateRoute('r1', { songId: SONG })]);
    clearHistory();
    await call('set_route', { id: 'r1', on: false, argType: 'i', gate: GATE });
    expect(stored('r1')).toMatchObject({ on: false, argType: 'i', gate: GATE });
    expect(undoDepth()).toBe(1);
    expect(undo()).toBe(true);
    expect(stored('r1').on).toBe(true);
    expect(stored('r1').argType).toBeUndefined();
    expect(stored('r1').gate).toBeUndefined();

    setMappings([gateRoute('on', { src: 'ON·BEAT', curve: 'on:beat' })]);
    const own = (await call('set_route', { id: 'on', gate: { ...GATE, length: { n: 2, unit: 'beat' }, repeat: { every: { n: 2, unit: 'beat' }, offsetBeats: 1 }, send: 'edges' } })).value;
    expect(own.gateLabel).toBe('every 2 beats — on the 2 and the 4 · 2 beats · EDGES');
    const back = (await call('set_route', { id: 'on', gate: null })).value;
    expect(back).toMatchObject({ gate: null, gateLabel: 'every beat · ¼ beat · EDGES', gateImplicit: true });
    expect(routingLines().at(-1)!.msg).toBe('ON·BEAT — route updated by MCP · GATE every beat · ¼ beat · EDGES');
  });
});

describe('add_route MIDI NOTE', () => {
  it('makes a MIDI NOTE route: the next free note from 36 on channel 10, a source\'s own GATE', async () => {
    const r = (await call('add_route', { kind: 'MIDI NOTE', source: 'kick' })).value;
    expect(r).toMatchObject({ kind: 'MIDI', kindChoice: 'MIDI NOTE', addr: 'MIDI NOTE 36 · ch 10', addrAuto: true, argType: null, midiNote: { note: 36, channel: 10 }, gate: null, gateLabel: 'each kick · ¼ beat · NOTES', gateImplicit: true, song: SONG });
    expect(r.note).toBeUndefined();                                      // the OSC destination note: not for a MIDI route
    expect(routingLines().at(-1)!.msg).toBe('route added · AN·KICK → MIDI NOTE 36 · ch 10 · this song only (mcp)');
    expect((await call('add_route', { kind: 'MIDI NOTE', source: 'kick' })).value.midiNote).toEqual({ note: 37, channel: 10 });
    const typed = (await call('add_route', { kind: 'MIDI NOTE', source: 'ON·BEAT', note: 60, channel: 1, scope: 'all' })).value;
    expect(typed).toMatchObject({ addr: 'MIDI NOTE 60 · ch 1', addrAuto: false, midiNote: { note: 60, channel: 1 }, gateLabel: 'every beat · ¼ beat · NOTES', scope: 'all' });
    expect((await call('get_routes')).value.map((x: { kindChoice: string }) => x.kindChoice)).toEqual(['MIDI NOTE', 'MIDI NOTE', 'MIDI NOTE']);
  });

  it('a source with no beats or hits of its own starts with a GATE every beat, ½ beat long — or the gate given', async () => {
    const r = (await call('add_route', { kind: 'MIDI NOTE' })).value;
    expect(r).toMatchObject({ source: 'AN·ENERGY', gate: GATE, gateLabel: 'every beat · ½ beat · NOTES', gateImplicit: false });
    const bars = { ...GATE, length: { n: 1, unit: 'bar' }, repeat: { every: { n: 2, unit: 'bar' }, offsetBeats: 0 } };
    expect((await call('add_route', { kind: 'MIDI NOTE', source: 'AN·BASS', gate: bars })).value.gateLabel).toBe('every 2 bars — bars 1, 3, 5 … · 1 bar · NOTES');
    expect(isValidatedGate(stored(r.id).gate)).toBe(true);
  });

  it('an OSC route takes a gate too', async () => {
    const r = (await call('add_route', { source: 'on:bar', gate: { ...GATE, length: { n: 2, unit: 'beat' }, repeat: null, send: 'edges' } })).value;
    expect(r).toMatchObject({ kind: 'OSC', kindChoice: 'OSC', sourceKey: 'on:bar', gateLabel: 'every bar · 2 beats · EDGES', midiNote: null });
  });

  it('refuses, with the exact words, and makes nothing', async () => {
    expect(await refusal('add_route', { kind: 'MIDI CC' })).toBe('add_route makes OSC and MIDI NOTE routes (asked for "MIDI CC") — a MIDI CC or DMX route is made in ROUTING: + ROUTE, then the kind on its row');
    expect(await refusal('add_route', { kind: 'DMX' })).toBe('add_route makes OSC and MIDI NOTE routes (asked for "DMX") — a MIDI CC or DMX route is made in ROUTING: + ROUTE, then the kind on its row');
    for (const note of [128, -1, 36.5, '36']) expect(await refusal('add_route', { kind: 'MIDI NOTE', note })).toBe('note must be a whole number 0–127');
    for (const channel of [0, 17, 1.5]) expect(await refusal('add_route', { kind: 'MIDI NOTE', channel })).toBe('channel must be a whole number 1–16');
    expect(await refusal('add_route', { note: 36 })).toBe('note and channel apply to MIDI NOTE routes only');
    expect(await refusal('add_route', { kind: 'OSC', channel: 2 })).toBe('note and channel apply to MIDI NOTE routes only');
    expect(await refusal('add_route', { kind: 'MIDI NOTE', addr: '/td/kick' })).toBe('addr applies to OSC routes — a MIDI NOTE route takes note and channel');
    expect(await refusal('add_route', { kind: 'MIDI NOTE', argType: 'i' })).toBe('argType applies to OSC routes only');
    expect(await refusal('add_route', { kind: 'MIDI NOTE', gate: { ...GATE, repeat: null } })).toBe('Nothing opens this GATE: AN·ENERGY has no beats or hits of its own — switch REPEAT on to open it every N beats or bars.');
    expect(await refusal('add_route', { gate: { ...GATE, version: 0 } })).toBe('Unsupported GATE version');
    expect(mappings()).toEqual([]);
  });
});

describe('set_route_override', () => {
  let stopGates: (() => void) | null = null;
  beforeEach(() => { stopGates = startGateEngine(); });
  afterEach(() => { stopGates?.(); stopGates = null; });

  it('sets, changes and releases an OVERRIDE as a double-click does — each sent at once, with nothing streaming', async () => {
    setMappings([gateRoute('r1')]);
    const depth = undoDepth();
    const set = (await call('set_route_override', { id: 'r1', value: 0.75 })).value;
    expect(set.override).toBe(0.75);
    expect(set).toEqual((await call('get_routes')).value[0]);           // the route as get_routes reports it
    expect(oscPackets()).toEqual([{ host: '127.0.0.1', port: 9000, address: '/g/r1', args: [{ f: 0.75 }] }]);
    expect(routingLines().at(-1)).toMatchObject({ level: 'warn', msg: 'AN·ENERGY → /g/r1 · OVERRIDE 0.750 — live only, never saved · double-click its value or ✕ RELEASE to release it (mcp)' });

    expect((await call('set_route_override', { id: 'r1', value: 0.5 })).value.override).toBe(0.5);
    gateFrame(now(), performance.now());                                 // a change goes out with the next frame
    expect(oscPackets().at(-1)!.args).toEqual([{ f: 0.5 }]);

    const released = (await call('set_route_override', { id: 'r1', value: null })).value;
    expect(released.override).toBeNull();
    expect(oscPackets().at(-1)!.args).toEqual([{ f: 0.625 }]);          // what the route carries again (N2)
    expect(routingLines().at(-1)).toMatchObject({ level: 'info', msg: 'AN·ENERGY → /g/r1 · OVERRIDE released (mcp)' });
    expect(undoDepth()).toBe(depth);                                     // no undo step
    expect(stored('r1')).not.toHaveProperty('override');
  });

  it('a MIDI NOTE route plays its note with the value as velocity; the release is its note-off', async () => {
    setMappings([gateRoute('n1', { src: 'AN·KICK', curve: 'kick', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10' })]);
    await call('set_route_override', { id: 'n1', value: 0.75 });
    await call('set_route_override', { id: 'n1', value: null });
    expect(midiBytes('Notes')).toEqual([[0x99, 36, 95], [0x89, 36, 0]]);
  });

  it('refuses, with setRouteOverride\'s words', async () => {
    setMappings([gateRoute('r1'), gateRoute('off', { on: false }), gateRoute('other', { songId: 'another-song' })]);
    expect(await refusal('set_route_override', { id: 'nope', value: 0.5 })).toBe('no route "nope"');
    expect(await refusal('set_route_override', { id: 'nope', value: null })).toBe('no route "nope"');
    expect(await refusal('set_route_override', { id: 'off', value: 0.5 })).toBe('the route is off — switch it on to OVERRIDE it');
    expect(await refusal('set_route_override', { id: 'other', value: 0.5 })).toBe('this route plays with another song — OVERRIDE works on the active song\'s routes');
    for (const value of [1.5, -0.1, '0.5']) expect(await refusal('set_route_override', { id: 'r1', value })).toBe('an OVERRIDE is a number from 0 to 1');
    expect(await refusal('set_route_override', { id: 'r1' })).toBe('an OVERRIDE is a number from 0 to 1');
    expect(await refusal('set_route_override', { id: 'r1', value: null })).toBe('no OVERRIDE on route "r1"');
    expect(await refusal('set_route_override', { id: 'r1', value: 0.5, by: 'me' })).toBe('unknown route argument: by');
    expect(routeOverrides.size).toBe(0);
    expect(oscPackets()).toEqual([]);
  });
});

describe('get_routes and get_route_values report the GATE and the OVERRIDE', () => {
  it('get_routes: gate, gateLabel, gateImplicit, override, midiNote, kindChoice — and its description names them', async () => {
    setMappings([
      gateRoute('plain'), gateRoute('cc', { kind: 'MIDI', addr: 'MIDI CC 20 · ch 1' }), gateRoute('dmx', { kind: 'DMX', addr: 'Art-Net U1 · Ch 5' }),
      gateRoute('stream', { gate: gate() }), gateRoute('note', { src: 'AN·KICK', curve: 'kick', kind: 'MIDI', addr: 'MIDI NOTE 38 · ch 2' }),
    ]);
    routeOverrides.set('plain', { value: 0.3, by: 'ui', at: 0, wire: null });
    const rows = Object.fromEntries(((await call('get_routes')).value as { id: string }[]).map((r) => [r.id, r]));
    expect(rows.plain).toMatchObject({ kindChoice: 'OSC', gate: null, gateLabel: null, gateImplicit: false, override: 0.3, midiNote: null });
    expect(rows.cc).toMatchObject({ kind: 'MIDI', kindChoice: 'MIDI CC', midiNote: null, gate: null });
    expect(rows.dmx).toMatchObject({ kindChoice: 'DMX', override: null });
    expect(rows.stream).toMatchObject({ gate: GATE, gateLabel: 'every beat · ½ beat · STREAM', gateImplicit: false });
    expect(rows.note).toMatchObject({ kindChoice: 'MIDI NOTE', midiNote: { note: 38, channel: 2 }, gate: null, gateLabel: 'each kick · ¼ beat · NOTES', gateImplicit: true });
    const d = toolList().find((t) => t.name === 'get_routes')!.description;
    expect(d).toContain('gate (its own GATE or null), gateLabel (what opens it, how long, how it sends — an ON· source\'s or a MIDI NOTE route\'s own included), override (a LIVE OVERRIDE value or null), midiNote ({note, channel} for MIDI NOTE routes).');
  });

  it('get_route_values: the gate open or closed and why, what opens it, the override; the description says what streams (G17)', async () => {
    setMappings([gateRoute('plain'), gateRoute('stream', { gate: gate() }), gateRoute('on', { src: 'ON·BEAT', curve: 'on:beat' }), gateRoute('ovr')]);
    routeOverrides.set('ovr', { value: 0.25, by: 'mcp', at: 0, wire: null });
    let rows = Object.fromEntries(((await call('get_route_values')).value.routes as { id: string }[]).map((r) => [r.id, r]));
    expect(rows.plain).toMatchObject({ input: 0.625, value: 0.625, gate: null, override: null });
    expect(rows.stream).toMatchObject({ input: 0.625, value: 0, gate: { open: false, why: 'between openings', label: 'every beat · ½ beat · STREAM', carries: 'stream', implicit: false, nextOpenInSec: null } });
    expect(rows.on).toMatchObject({ input: 0, value: 0, gate: { open: false, why: 'between openings', label: 'every beat · ¼ beat · EDGES', carries: 'edges', implicit: true } });
    expect(rows.ovr).toMatchObject({ input: 0.625, value: 0.25, gate: null, override: 0.25 });

    setGateViewForTest('stream', { open: false, value: null, why: 'stopped' });
    setGateViewForTest('on', { open: true, value: 1, why: null });
    rows = Object.fromEntries(((await call('get_route_values')).value.routes as { id: string }[]).map((r) => [r.id, r]));
    expect(rows.stream).toMatchObject({ value: 0, gate: { open: false, why: 'the song is stopped or paused' } });
    expect(rows.on).toMatchObject({ input: 1, value: 1, gate: { open: true, why: null } });

    const d = toolList().find((t) => t.name === 'get_route_values')!.description;
    expect(d).toContain('value (what it sends now — through RESPONSE, GATE, INT rounding, OVERRIDE and BLACKOUT, as the row\'s meter shows it)');
    expect(d).toContain('the song playing, capture live, LIVE ANALYSIS, a plugin, ESSENTIA LISTEN or a DJ deck playing; streaming says whether it does');
    expect(d).toContain('GATE openings and closings and an OVERRIDE\'s set or release go out at once, streaming or not.');
  });
});

describe('get_route_values\' value is the row\'s meter (C1)', () => {
  const ROUTES: Mapping[] = [
    gateRoute('plain'),
    gateRoute('stream', { gate: gate() }),
    gateRoute('edges', { gate: gate({ send: 'edges' }) }),
    gateRoute('note', { src: 'AN·KICK', curve: 'kick', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10' }),
    gateRoute('int', { argType: 'i' }),
    gateRoute('inv', { response: { ...defaultRouteResponse(), invert: true, min: 0.1, max: 0.9 }, gate: gate() }),
    gateRoute('ovr'),
    gateRoute('miss', { src: 'KEY·gone', curve: 'kf:gone' }),
    gateRoute('missOvr', { src: 'KEY·gone too', curve: 'kf:gone2' }),
    gateRoute('on', { src: 'ON·BEAT', curve: 'on:beat' }),
    gateRoute('off', { on: false }),
  ];
  let pending: FrameRequestCallback | null = null;
  let stop: (() => void) | null = null;
  const els = new Map<string, { el: HTMLElement; io: HTMLElement; g: HTMLElement }>();
  const frame = () => { const cb = pending; pending = null; cb?.(performance.now()); };
  const meterOut = (id: string) => Number(/OUT (\S+)/.exec(els.get(id)!.io.textContent ?? '')![1]);
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending = cb; return 1; });
    vi.stubGlobal('cancelAnimationFrame', () => { pending = null; });
    setMappings(ROUTES);
    for (const m of ROUTES) {
      const e = { el: document.createElement('div'), io: document.createElement('span'), g: document.createElement('span') };
      els.set(m.id, e);
      registerRef(`map_${m.id}`, e.el); registerRef(`mapio_${m.id}`, e.io); registerRef(`mapg_${m.id}`, e.g);
    }
    stop = startTick();
  });
  afterEach(() => {
    stop?.(); stop = null; pause();
    for (const m of ROUTES) { registerRef(`map_${m.id}`, null); registerRef(`mapio_${m.id}`, null); registerRef(`mapg_${m.id}`, null); }
    vi.unstubAllGlobals();
  });
  /** one frame, then every route: the MCP's value against the meter and against routeLive */
  async function agree(expected: Record<string, number | null>) {
    frame();
    const r = (await call('get_route_values')).value;
    expect(r.positionSec).toBe(T);
    for (const row of r.routes as { id: string; value: number | null }[]) {
      expect(Number((row.value ?? 0).toFixed(3)), `${row.id}: the meter`).toBe(meterOut(row.id));
      expect(row.value, `${row.id}: routeLive`).toBe(routeLive(ROUTES.find((m) => m.id === row.id)!, T, frameIndex(T)).value);
      if (row.id in expected) expect(row.value, row.id).toBe(expected[row.id]);
    }
  }

  it('ungated, INT, closed gates (STREAM, EDGES, NOTE, a RESPONSE INVERT = 0), a missing source, a route off', async () => {
    await agree({ plain: 0.625, int: 1, stream: 0, edges: 0, note: 0, inv: 0, on: 0, miss: null, off: null, ovr: 0.625 });
  });
  it('open gates: STREAM the live value, EDGES and NOTE the opening\'s, ON· 1', async () => {
    setGateViewForTest('stream', { open: true, value: 0.9, why: null });
    setGateViewForTest('edges', { open: true, value: 0.8, why: null });
    setGateViewForTest('note', { open: true, value: 0.7, why: null });
    setGateViewForTest('on', { open: true, value: 1, why: null });
    await agree({ stream: 0.625, edges: 0.8, note: 0.7, on: 1 });
  });
  it('an OVERRIDE — on a missing source too; BLACKOUT over it', async () => {
    routeOverrides.set('ovr', { value: 0.25, by: 'ui', at: 0, wire: null });
    routeOverrides.set('missOvr', { value: 0.4, by: 'ui', at: 0, wire: null });
    routeOverrides.set('int', { value: 0.4, by: 'ui', at: 0, wire: null });
    await agree({ ovr: 0.25, missOvr: 0.4, int: 0, miss: null });
    usePerform.setState({ blackout: true });
    await agree({ ovr: 0, missOvr: 0, plain: 0, int: 0 });
  });
});

describe('OSC COMMANDS: what a gated route carries', () => {
  it('STREAM and LEVEL gates add what opens them; EDGES says value then 0; MIDI NOTE says note-on, note-off', () => {
    setMappings([
      gateRoute('plain'), gateRoute('stream', { gate: gate() }), gateRoute('edges', { gate: gate({ send: 'edges' }) }),
      gateRoute('intEdges', { argType: 'i', gate: gate({ send: 'edges' }) }), gateRoute('on', { src: 'ON·BEAT', curve: 'on:beat' }),
      gateRoute('note', { src: 'AN·KICK', curve: 'kick', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10' }), gateRoute('bad', { kind: 'MIDI', addr: 'MIDI NOTE 200' }),
      gateRoute('dmx', { kind: 'DMX', addr: 'Art-Net U1 · Ch 5', gate: gate() }), gateRoute('cc', { kind: 'MIDI', addr: 'MIDI CC 20 · ch 1', gate: gate({ send: 'edges' }) }),
    ]);
    const hint = Object.fromEntries(oscCommands().filter((c) => c.group === 'route').map((c, i) => [mappings()[i].id, c.hint]));
    expect(hint).toEqual({
      plain: 'float 0–1',
      stream: 'float 0–1 · GATE every beat · ½ beat · STREAM',
      edges: 'float value as the GATE opens, 0 as it closes — every beat · ½ beat · EDGES',
      intEdges: 'int value as the GATE opens, 0 as it closes — every beat · ½ beat · EDGES',
      on: 'float value as the GATE opens, 0 as it closes — every beat · ¼ beat · EDGES',
      note: 'MIDI NOTE 36 ch 10: note-on as the GATE opens, note-off as it closes',
      bad: 'MIDI NOTE — address not understood',
      dmx: 'Art-Net channel 0–255 · GATE every beat · ½ beat · LEVEL',
      cc: 'MIDI CC value as the GATE opens, 0 as it closes — every beat · ½ beat · EDGES',
    });
  });
});
