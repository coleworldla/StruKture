/**
 * LIVE OVERRIDE [0.42.0] — a route's output set by hand (D9), through gateRuntime with the shipped edge engine: set,
 * change and release each send the route once at once even with nothing streaming (N2 for a release), BLACKOUT sends 0
 * over it and gives it back, and PANIC, a route switched off or removed, its song leaving, a kind change and a project
 * open release it. It is never a route field: not saved, not in undo, templates or DUPLICATE.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { duplicateRoute, mappings, removeMapping, restoreMappings, routeLive, frameIndex, routingStreaming, setMappings, setRouteKind, updateMapping, type Mapping } from './routing';
import { gateFrame, overrideDmxSharers, overrideText, releaseRouteOverride, resetRouteRuntime, routeOverrideOf, setRouteOverride, startGateEngine } from './gateRuntime';
import { routeOverrides, useRouteOverrides } from './routeOverride';
import { resetNotesForTest, setNotePortForTest, soundingNotes } from './noteOut';
import { validateRouteGate, type RouteGate } from './routeGate';
import { now, seekTo, useTransport } from './clock';
import { allSongData, setActiveSong, songDataFor } from './state';
import { panic, usePerform } from './perform';
import { serializeProject } from './project';
import { useProject } from './projectStore';
import { captureTemplate } from './songTemplate';
import { applyReuseTransaction } from './reuseTransactions';
import { clearHistory, undo, undoDepth } from './notes';
import { useApp } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { logEntries } from '@/log/log';
import { dmxChannel, dmxFrames, fakeMidiPort, gateAnalysis, gateRoute, midiBytes, noteInvariant, oscPackets, resetWire } from '@/test/gateTestKit';

vi.mock('@/bridge/juce', async (orig) => ({ ...(await orig<typeof import('@/bridge/juce')>()), isNative: () => true, invoke: (await import('@/test/gateTestKit')).fakeInvoke }));
vi.mock('./midi', async (orig) => {
  const m = await orig<typeof import('./midi')>();
  const kit = await import('@/test/gateTestKit');
  const cc = kit.fakeMidiPort('CC Out');
  return { ...m, midiOutput: () => cc };
});

const gate = (over: Record<string, unknown> = {}): RouteGate => {
  const r = validateRouteGate({ version: 1, enabled: true, length: { n: 0.5, unit: 'beat' }, repeat: { every: { n: 1, unit: 'beat' }, offsetBeats: 0 }, send: 'stream', ...over });
  if (!r.ok) throw new Error(r.error);
  return r.gate;
};
const ROUTES: Mapping[] = [
  gateRoute('osc'),
  gateRoute('cc', { kind: 'MIDI', addr: 'MIDI CC 20 · ch 1' }),
  gateRoute('note', { src: 'AN·KICK', curve: 'kick', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10' }),
  gateRoute('dmx', { kind: 'DMX', addr: 'Art-Net U1 · Ch 5' }),
  gateRoute('edges', { gate: gate({ send: 'edges' }) }),
  gateRoute('int', { argType: 'i' }),
  gateRoute('miss', { src: 'KEY·gone', curve: 'kf:gone' }),
  gateRoute('song', { songId: 'ovr-song' }),
];
const T = 2;
const notes = fakeMidiPort('Notes');
const frame = () => gateFrame(now(), performance.now());
let stopGates: (() => void) | null = null;

const settings0 = useSettings.getState().set;
beforeEach(() => {
  useSettings.setState({ set: { ...settings0, oscMs: 66, natOsc: false, mirrorOn: false, midiOut: 'Notes', dmxHost: '127.0.0.1', dmxUniverses: 1, dests: [{ on: true, name: 'TouchDesigner', host: '127.0.0.1', port: '9000' }] } });
  allSongData().clear(); useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().addSong({ id: 'ovr-song', name: 'Over', dur: 30, bpm: 120, nEv: 0, source: '' });
  const A = gateAnalysis(); A.C.energy = new Float32Array(900).fill(0.625);
  songDataFor('ovr-song').analysis = A; setActiveSong('ovr-song');
  useTransport.setState({ playing: false, dur: 30 }); seekTo(T);
  usePerform.setState({ blackout: false });
  routeOverrides.clear(); resetNotesForTest(); setNotePortForTest(notes); notes.sent.length = 0;
  setMappings(ROUTES);
  clearHistory();
  stopGates = startGateEngine();
  resetWire();
});
afterEach(() => { stopGates?.(); stopGates = null; routeOverrides.clear(); resetNotesForTest(); usePerform.setState({ blackout: false }); useSettings.setState({ set: settings0 }); });

describe('set: the value given, sent once at once — with nothing streaming', () => {
  it('OSC, MIDI CC, MIDI NOTE and DMX', () => {
    expect(routingStreaming(false)).toBe(false);
    const mark = logEntries().length;
    const lines = (re: RegExp) => logEntries().slice(mark).filter((e) => re.test(e.msg));
    expect(setRouteOverride('osc', 0.75)).toEqual({ ok: true, value: 0.75 });
    expect(oscPackets()).toEqual([{ host: '127.0.0.1', port: 9000, address: '/g/osc', args: [{ f: 0.75 }] }]);
    setRouteOverride('cc', 0.5);
    expect(midiBytes('CC Out')).toEqual([[0xb0, 20, 64]]);
    setRouteOverride('note', 0.75);
    expect(midiBytes('Notes')).toEqual([[0x99, 36, 95]]);
    expect(soundingNotes()).toMatchObject([{ owner: 'ovr:note', ch: 9, note: 36 }]);
    setRouteOverride('dmx', 0.5);
    expect(dmxFrames()).toHaveLength(1);                          // forced: no route streams
    expect(dmxChannel(dmxFrames()[0], 1, 5)).toBe(128);
    expect(routeOverrideOf('osc')).toBe(0.75);
    expect(useRouteOverrides.getState().rev).toBeGreaterThan(0);
    expect(lines(/OVERRIDE .* — live only, never saved · double-click its value or ✕ RELEASE to release it$/).map((e) => e.msg)).toEqual([
      'AN·ENERGY → /g/osc · OVERRIDE 0.750 — live only, never saved · double-click its value or ✕ RELEASE to release it',
      'AN·ENERGY → MIDI CC 20 · ch 1 · OVERRIDE CC 64 — live only, never saved · double-click its value or ✕ RELEASE to release it',
      'AN·KICK → MIDI NOTE 36 · ch 10 · OVERRIDE NOTE 36 vel 95 — live only, never saved · double-click its value or ✕ RELEASE to release it',
      'AN·ENERGY → Art-Net U1 · Ch 5 · OVERRIDE 0.500 = 128 — live only, never saved · double-click its value or ✕ RELEASE to release it',
    ]);
    expect(logEntries().at(-1)!.level).toBe('warn');
  });

  it('refuses, with the exact words', () => {
    expect(setRouteOverride('nope', 0.5)).toEqual({ ok: false, error: 'no route "nope"' });
    updateMapping('osc', { on: false });
    expect(setRouteOverride('osc', 0.5)).toEqual({ ok: false, error: 'the route is off — switch it on to OVERRIDE it' });
    setActiveSong('elsewhere');
    expect(setRouteOverride('song', 0.5)).toEqual({ ok: false, error: 'this route plays with another song — OVERRIDE works on the active song\'s routes' });
    for (const v of [-0.1, 1.5, NaN, '0.5' as unknown as number]) expect(setRouteOverride('int', v)).toEqual({ ok: false, error: 'an OVERRIDE is a number from 0 to 1' });
    expect(routeOverrides.size).toBe(0);
    expect(oscPackets()).toEqual([]);
  });

  it('an INT route rounds on the wire; the value is stored as given; a missing source is overridden too', () => {
    setRouteOverride('int', 0.75);
    expect(oscPackets().at(-1)!.args).toEqual([{ i: 1 }]);
    expect(routeOverrideOf('int')).toBe(0.75);
    setRouteOverride('miss', 0.3);
    expect(oscPackets().at(-1)).toMatchObject({ address: '/g/miss', args: [{ f: 0.3 }] });
    expect(routeLive(mappings().find((m) => m.id === 'miss')!, T, frameIndex(T)).value).toBe(0.3);
    expect(overrideText(mappings().find((m) => m.id === 'int')!, 0.75)).toBe('1 (INT)');
  });

  it('a change is one send per frame, and one LOG line that counts up', () => {
    setRouteOverride('osc', 0.2);
    resetWire();
    setRouteOverride('osc', 0.3); setRouteOverride('osc', 0.4); setRouteOverride('osc', 0.5);
    expect(oscPackets()).toEqual([]);
    frame();
    expect(oscPackets().map((p) => p.args)).toEqual([[{ f: 0.5 }]]);
    frame();
    expect(oscPackets()).toHaveLength(1);
    expect(logEntries().at(-1)!.msg).toBe('AN·ENERGY → /g/osc · OVERRIDE 0.500 ×3');
    // a MIDI NOTE change: its note off, then the new velocity's note on
    setRouteOverride('note', 0.5); setRouteOverride('note', 1);
    frame();
    expect(midiBytes('Notes')).toEqual([[0x99, 36, 64], [0x89, 36, 0], [0x99, 36, 127]]);
    expect(noteInvariant()).toBe('');
  });
});

describe('release — once, at once, never an opening (N2)', () => {
  it('a STREAM or ungated route sends what it carries now, an EDGES route a 0, a MIDI NOTE route its note-off', () => {
    setRouteOverride('osc', 0.9); setRouteOverride('edges', 0.9); setRouteOverride('note', 0.9);
    resetWire();
    const mark = logEntries().length;
    expect(releaseRouteOverride('osc', 'by hand')).toBe(true);
    expect(oscPackets().at(-1)).toMatchObject({ address: '/g/osc', args: [{ f: 0.625 }] });
    expect(releaseRouteOverride('edges', 'mcp')).toBe(true);
    expect(oscPackets().at(-1)).toMatchObject({ address: '/g/edges', args: [{ f: 0 }] });
    expect(releaseRouteOverride('note', 'by hand')).toBe(true);
    expect(midiBytes('Notes')).toEqual([[0x89, 36, 0]]);
    expect(releaseRouteOverride('note', 'by hand')).toBe(false);
    expect(logEntries().slice(mark).filter((e) => /OVERRIDE released/.test(e.msg)).map((e) => e.msg)).toEqual([
      'AN·ENERGY → /g/osc · OVERRIDE released (by hand)', 'AN·ENERGY → /g/edges · OVERRIDE released (mcp)', 'AN·KICK → MIDI NOTE 36 · ch 10 · OVERRIDE released (by hand)',
    ]);
    expect(routeOverrides.size).toBe(0);
  });
});

describe('BLACKOUT', () => {
  it('sends 0 over it once, and the value again once when released — the OVERRIDE stays', () => {
    // (nothing streams: every other route's 0 and value go out with it, panicBlackout.test.ts)
    const ovr = () => oscPackets().filter((p) => p.address === '/g/osc');
    setRouteOverride('osc', 0.75); setRouteOverride('note', 0.75);
    resetWire();
    usePerform.setState({ blackout: true });
    expect(ovr()).toEqual([{ host: '127.0.0.1', port: 9000, address: '/g/osc', args: [{ f: 0 }] }]);
    expect(midiBytes('Notes')).toEqual([[0x89, 36, 0]]);
    expect(logEntries().at(-1)!.msg).toBe('BLACKOUT · note-off for 1 sounding MIDI note — gates open again from their next beat once it is released');
    expect(routeOverrideOf('osc')).toBe(0.75);
    resetWire();
    usePerform.setState({ blackout: false });
    expect(ovr().map((p) => p.args)).toEqual([[{ f: 0.75 }]]);
    expect(midiBytes('Notes')).toEqual([[0x99, 36, 95]]);
    // set during BLACKOUT: 0 goes out, the value is kept for after
    usePerform.setState({ blackout: true });
    resetWire();
    setRouteOverride('int', 1);
    expect(oscPackets().at(-1)!.args).toEqual([{ i: 0 }]);
  });
});

describe('what releases it', () => {
  it('PANIC: every OVERRIDE, silently, one LOG line', () => {
    setRouteOverride('osc', 0.5); setRouteOverride('note', 0.5); setRouteOverride('cc', 0.5);
    const mark = logEntries().length;
    panic();
    expect(routeOverrides.size).toBe(0);
    expect(logEntries().slice(mark).filter((e) => /OVERRIDE/.test(e.msg)).map((e) => e.msg)).toEqual(['3 OVERRIDEs released (PANIC)']);
    expect(soundingNotes()).toEqual([]);
    expect(logEntries().some((e) => e.msg === 'PANIC · note-off for 1 sounding MIDI note')).toBe(true);
  });

  it('the route switched off, removed, its kind changed, its song leaving — an every-song route\'s stays', () => {
    setMappings([...ROUTES, gateRoute('all', { songId: null })]);
    for (const id of ['osc', 'cc', 'note', 'song', 'all']) setRouteOverride(id, 0.5);
    resetWire();
    const mark = logEntries().length;
    updateMapping('osc', { on: false });
    expect(routeOverrideOf('osc')).toBeNull();
    removeMapping('note');
    expect(routeOverrideOf('note')).toBeNull();
    expect(midiBytes('Notes')).toEqual([[0x89, 36, 0]]);          // a NOTE OVERRIDE's note off, to where it went
    setRouteKind('cc', 'MIDI NOTE');
    expect(routeOverrideOf('cc')).toBeNull();
    setActiveSong('another');
    expect(routeOverrideOf('song')).toBeNull();
    expect(routeOverrideOf('all')).toBe(0.5);
    expect(logEntries().slice(mark).filter((e) => /OVERRIDE released \((route switched off|route removed|its kind changed|its song is no longer active)\)/.test(e.msg))).toHaveLength(4);
    expect(oscPackets()).toEqual([]);                             // an off or gone route sends nothing
  });

  it('a template apply or an undo that takes the route away', () => {
    songDataFor('ovr-song');
    setRouteOverride('song', 0.5);
    const r = applyReuseTransaction({ label: 'template', scope: { songs: [{ songId: 'ovr-song' }], routeSongIds: ['ovr-song'] }, apply: () => restoreMappings(mappings().filter((m) => m.id !== 'song')) });
    expect(r.changed).toBe(true);
    expect(routeOverrideOf('song')).toBeNull();
    expect(undo()).toBe(true);
    setMappings([...mappings().filter((m) => m.id !== 'x'), gateRoute('x', { songId: 'ovr-song' })]);
    setRouteOverride('x', 0.4);
    expect(applyReuseTransaction({ label: 'add', scope: { songs: [{ songId: 'ovr-song' }], routeSongIds: ['ovr-song'] }, apply: () => restoreMappings(mappings().filter((m) => m.id !== 'x')) }).changed).toBe(true);
    expect(routeOverrideOf('x')).toBeNull();
  });

  it('a project open or New: every OVERRIDE and sounding note, one LOG line each', () => {
    setRouteOverride('osc', 0.5); setRouteOverride('note', 0.5);
    resetRouteRuntime();
    expect(routeOverrides.size).toBe(0);
    expect(soundingNotes()).toEqual([]);
    expect(logEntries().slice(-2).map((e) => e.msg)).toEqual(['2 OVERRIDEs released (the project closed)', 'note-off for 1 sounding MIDI note — the project closed']);
  });
});

describe('never a route field', () => {
  it('not saved, not in undo, not in a template, not copied by DUPLICATE — and the project is not marked unsaved', () => {
    const saved = JSON.stringify(serializeProject().strukture.mappings);
    useProject.setState({ dirty: false });
    setRouteOverride('osc', 0.37);
    expect(useProject.getState().dirty).toBe(false);
    expect(undoDepth()).toBe(0);
    expect(JSON.stringify(serializeProject().strukture.mappings)).toBe(saved);
    expect(JSON.stringify(mappings())).not.toMatch(/0\.37|override/i);
    const t = captureTemplate({ songId: 'ovr-song', name: 'Over', tracks: [], groups: [], profiles: [], presets: [], pendingBindings: [], mappings: mappings().map((m) => ({ ...m, songId: 'ovr-song' })), endBeat: 16, sourceKeys: ['energy'] }, { id: 't', name: 'T', now: 1 });
    expect(JSON.stringify(t)).not.toMatch(/0\.37|override/i);
    const [copy] = duplicateRoute('osc', 1);
    expect(routeOverrideOf(copy.id)).toBeNull();
  });

  it('a DMX channel another route shares is named', () => {
    setMappings([...ROUTES, gateRoute('dmx2', { kind: 'DMX', addr: 'Art-Net U1 · Ch 5' }), gateRoute('dmx3', { kind: 'DMX', addr: 'Art-Net U1 · Ch 6' })]);
    expect(overrideDmxSharers('dmx').map((m) => m.id)).toEqual(['dmx2']);
    expect(overrideDmxSharers('osc')).toEqual([]);
  });
});
