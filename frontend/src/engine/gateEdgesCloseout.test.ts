/**
 * BEAT GATES [0.42.0] — closing out (D2, D6, D9, §2.7.6): a sounding MIDI NOTE gets exactly one note-off, to the port,
 * channel and note it opened on, whatever ends it — a stop, a seek, a loop wrap, the route switched off, removed, moved or
 * edited, a song switch, its deck stopping or losing its grid, BLACKOUT, PANIC, an OVERRIDE, a project open, the MIDI
 * output changing, the page going. An OSC EDGES gate sends its one 0 to where it opened, a DMX gate its frame with the
 * channel at 0 — read closed everywhere in that same task (X2). With MIDI output None no note ever leaves.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { frameIndex, mappings, removeMapping, routeLive, setRouteGate, setRouteKind, setRouteScope, setRouteSource, updateMapping, type Mapping } from './routing';
import { resetRouteRuntime, setRouteOverride } from './gateRuntime';
import { routeOverrides } from './routeOverride';
import { gateReport } from './gateEdges';
import { gateViewOf } from './gateState';
import { setNotePortForTest, soundingNotes } from './noteOut';
import { now, pause, play, seekTo, useTransport } from './clock';
import { noteSongSwitch } from './transportReading';
import { panic, usePerform } from './perform';
import { deckPlayhead } from './deckWave';
import type { DjDeck } from './deckMatch';
import { useSettings } from '@/settings/settings';
import { logEntries } from '@/log/log';
import { bars, beatSec, beats, deckSnapshot, deckVisuals, edgeRoute, every, gateOf, liveRig, oscTo, resetDecks, type LiveRig } from '@/test/gateEdgesKit';
import { dmxChannel, midiBytes, noteInvariant, wire, type WireEvent } from '@/test/gateTestKit';

vi.mock('@/bridge/juce', async (orig) => ({ ...(await orig<typeof import('@/bridge/juce')>()), isNative: () => true, invoke: (await import('@/test/gateTestKit')).fakeInvoke }));
vi.mock('./midi', async (orig) => {
  const m = await orig<typeof import('./midi')>();
  const kit = await import('@/test/gateTestKit');
  const cc = kit.fakeMidiPort('CC Out');
  return { ...m, midiOutput: () => cc };
});

const ON_BAR = { src: 'ON·BAR', curve: 'on:bar' };
/** a MIDI NOTE route sounding its note a whole bar from each bar line: note 36 on channel 10 */
const BAR_NOTE = (over: Partial<Mapping> = {}) => edgeRoute('n', { ...ON_BAR, kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10', gate: gateOf({ length: bars(1) }), ...over });
const ON = [0x99, 36, 127], OFF = [0x89, 36, 0];
const flush = () => Promise.resolve();

let L: LiveRig | null = null;
afterEach(() => { L?.stop(); L = null; usePerform.setState({ blackout: false }); resetDecks(); });

/** liveRig with these routes, playing from 0 s, run past bar 1 — its note sounding */
function sounding(routes: Mapping[] = [BAR_NOTE()], set: Parameters<typeof liveRig>[1] = {}): LiveRig {
  L = liveRig(routes, set);
  L.frame();
  play();
  L.runTo(beatSec(1) + 0.1);
  expect(midiBytes('Notes')).toEqual([ON]);
  return L;
}
/** the note bytes since a mark (a count of midiBytes('Notes')) */
const notesSince = (mark: number) => midiBytes('Notes').slice(mark);

describe('each way a sounding note ends: one note-off, where it went (§2.7.6)', () => {
  const ROWS: [string, (r: LiveRig) => void | Promise<void>][] = [
    ['a stop — in the pause\'s own task', async () => { pause(); await flush(); }],
    ['a locate', (r) => { seekTo(5); r.frame(); }],
    ['the route switched off', (r) => { updateMapping('n', { on: false }); r.frame(); }],
    ['the route removed', (r) => { removeMapping('n'); r.frame(); }],
    ['the route moved to another song', (r) => { setRouteScope('n', 'another-song'); r.frame(); }],
    ['a song switching in', (r) => { noteSongSwitch('another-song'); r.frame(); }],
    ['its note edited', (r) => { updateMapping('n', { addr: 'MIDI NOTE 38 · ch 10' }); r.frame(); }],
    ['its kind set to MIDI CC', (r) => { setRouteKind('n', 'MIDI CC'); r.frame(); }],
    ['its destination edited', (r) => { updateMapping('n', { target: 'Notch' }); r.frame(); }],
    ['its GATE edited', (r) => { setRouteGate('n', { version: 1, enabled: true, length: { n: 2, unit: 'beat' }, repeat: null, send: 'edges' }); r.frame(); }],
    ['its source changed', (r) => { setRouteSource('n', { v: 'on:beat', name: 'ON·BEAT', color: '#6ee7b7' }, true); r.frame(); }],
    ['BLACKOUT', () => { usePerform.setState({ blackout: true }); }],
    ['a project open or New', () => { resetRouteRuntime(); }],
    ['the MIDI output changed', () => { useSettings.setState({ set: { ...useSettings.getState().set, midiOut: 'Another Port' } }); }],
    ['the page going (pagehide)', () => { window.dispatchEvent(new Event('pagehide')); }],
  ];
  it.each(ROWS)('%s', async (_, act) => {
    const r = sounding();
    const mark = midiBytes('Notes').length;
    await act(r);
    r.runTo(now() + 0.1);
    expect(notesSince(mark)).toEqual([OFF]);
    expect(soundingNotes().filter((n) => n.owner === 'gate:n')).toEqual([]);
    expect(noteInvariant()).toBe('');
  });

  it('a loop wrap: the cut note off, then loopA\'s on — every pass', () => {
    const r = sounding();
    useTransport.setState({ loopOn: true, loopA: beatSec(1), loopB: beatSec(5) });       // bar 1, one bar
    const mark = midiBytes('Notes').length;
    for (let i = 0; i < 120; i++) r.frame();                                            // a pass is 2 s: 120 frames
    expect(notesSince(mark)).toEqual([OFF, ON]);
    for (let i = 0; i < 3 * 120; i++) r.frame();                                        // three more passes
    expect(notesSince(mark)).toEqual([OFF, ON, OFF, ON, OFF, ON, OFF, ON]);
    expect(noteInvariant()).toBe('');
  });

  it.each([
    ['its deck stops', { playing: false }], ['its deck is not heard for a second', { seenAgeMs: 1200 }],
    ['its deck\'s track has no grid', { track: { trackKey: 'flat', waveform: '3band' } }], ['its deck changes track', { track: { trackKey: 'd2', waveform: '3band' } }],
  ] as [string, Partial<DjDeck>][])('a DECK· route: %s', (_, o) => {
    deckVisuals();
    L = liveRig([edgeRoute('n', { src: 'DECK 1·LEVEL', curve: 'deck:1:level', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10', gate: gateOf({ length: bars(1), repeat: every(1, 'bar') }) })]);
    deckSnapshot(L.perf.now(), { positionSec: 1.9 });
    const pos = () => deckPlayhead(1, L!.perf.now())!.pos;
    for (let i = 0; i < 100 && pos() < 2.05; i++) L.frame();
    const deckOn = [0x99, 36, 64];                                                       // the deck's LEVEL, 0.5
    expect(midiBytes('Notes')).toEqual([deckOn]);                                        // bar line 2.0 s
    deckSnapshot(L.perf.now(), { positionSec: pos(), ...o });
    for (let i = 0; i < 6; i++) L.frame();
    expect(midiBytes('Notes')).toEqual([deckOn, OFF]);
  });
});

describe('PANIC, BLACKOUT, OVERRIDE', () => {
  it('PANIC: the note off and CC 123 on its port\'s 16 channels, every OVERRIDE released, one LOG line — and nothing after PANIC\'s own zeros', async () => {
    const r = sounding([
      BAR_NOTE(),
      edgeRoute('d', { ...ON_BAR, kind: 'DMX', addr: 'Art-Net U1 · Ch 1', gate: gateOf({ length: bars(1) }) }),
      edgeRoute('o', { ...ON_BAR, gate: gateOf({ length: bars(1) }) }),
      edgeRoute('ov'),
    ]);
    setRouteOverride('ov', 0.5);
    const mark = wire.events.length, logMark = logEntries().length;
    panic();
    await flush();
    for (let i = 0; i < 10; i++) r.frame();
    const after = wire.events.slice(mark);
    expect(after.filter((e) => e.kind === 'midi' && e.port === 'Notes').map((e) => (e as Extract<WireEvent, { kind: 'midi' }>).bytes)).toEqual([OFF, ...Array.from({ length: 16 }, (_, ch) => [0xb0 | ch, 123, 0])]);
    expect(routeOverrides.size).toBe(0);
    expect(logEntries().slice(logMark).map((e) => e.msg)).toContain('PANIC · note-off for 1 sounding MIDI note');
    // PANIC's zeros: the DMX universes forced at 0, then every OSC route's 0 — and nothing after them
    const zeros = after.findIndex((e) => e.kind === 'osc');
    expect(oscTo([after[zeros]], '/e/o').map((p) => p.args)).toEqual([[{ f: 0 }]]);
    const dmx = after.slice(0, zeros).filter((e): e is Extract<WireEvent, { kind: 'dmx' }> => e.kind === 'dmx');
    expect(dmx.map((e) => dmxChannel(e.frames, 1, 1))).toEqual([0]);
    expect(after.slice(zeros + 1).filter((e) => e.kind !== 'midi')).toEqual([]);
    expect(noteInvariant()).toBe('');
  });

  it('BLACKOUT: closed at once, nothing opens while it is on, and after it nothing opens before the next edge', () => {
    const r = sounding();
    const mark = midiBytes('Notes').length;
    usePerform.setState({ blackout: true });
    expect(notesSince(mark)).toEqual([OFF]);
    r.runTo(beatSec(5) + 0.3);                                                           // bar 2 under BLACKOUT
    expect(gateViewOf('n')!.why).toBe('blackout');
    usePerform.setState({ blackout: false });
    r.runTo(beatSec(9) - 0.05);
    expect(notesSince(mark)).toEqual([OFF]);
    r.runTo(beatSec(9) + 0.05);                                                          // bar 3
    expect(notesSince(mark)).toEqual([OFF, ON]);
  });

  it('an OVERRIDE set on an open NOTE gate: the gate\'s note off, the OVERRIDE\'s on — and the gate opens no note while it stands', () => {
    const r = sounding();
    const mark = midiBytes('Notes').length;
    setRouteOverride('n', 0.5);
    expect(notesSince(mark)).toEqual([OFF, [0x99, 36, 64]]);
    expect(soundingNotes().map((n) => n.owner)).toEqual(['ovr:n']);
    r.runTo(beatSec(9) + 0.1);
    expect(notesSince(mark)).toEqual([OFF, [0x99, 36, 64]]);
    expect(gateViewOf('n')!.why).toBe('override');
    expect(noteInvariant()).toBe('');
  });
});

describe('the other wires', () => {
  it('two NOTE routes on one note: the second opening sends the off, then its on; the first route\'s close sends nothing', () => {
    const r = sounding([BAR_NOTE(), edgeRoute('b', { src: 'ON·BEAT', curve: 'on:beat', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10', gate: gateOf({ length: beats(0.25), repeat: every(2, 'beat', 1) }) })]);
    r.runTo(beatSec(5) + 0.05);
    expect(midiBytes('Notes')).toEqual([ON, OFF, ON, OFF, ON, OFF, ON]);                // 1: n · 2: b takes it · 4: b · 5: n again
    expect(noteInvariant()).toBe('');
  });

  it('an OSC EDGES gate open at a stop: one 0, to the host and address it opened on — after an address edit, to the old address', async () => {
    const r = sounding([BAR_NOTE(), edgeRoute('o', { ...ON_BAR, gate: gateOf({ length: bars(1) }) })]);
    let mark = wire.events.length;
    pause();
    await flush();
    expect(oscTo(wire.events.slice(mark), '/e/o').map((p) => p.args)).toEqual([[{ f: 0 }]]);
    for (let i = 0; i < 12; i++) r.frame();                                              // paused: nothing more
    expect(oscTo(wire.events.slice(mark), '/e/o')).toHaveLength(1);
    play();
    r.runTo(beatSec(5) + 0.1);                                                           // bar 2 opens it again
    mark = wire.events.length;
    updateMapping('o', { addr: '/e/moved' });
    r.frame();
    expect(oscTo(wire.events.slice(mark), '/e/o').map((p) => p.args)).toEqual([[{ f: 0 }]]);
    expect(oscTo(wire.events.slice(mark), '/e/moved')).toEqual([]);
    expect(oscTo(wire.events.slice(mark), '/e/o')[0]).toMatchObject({ host: '127.0.0.1', port: 9000 });
  });

  it('a STREAM gate closed by an edit or by leaving sends no 0 — the stream carries what it carries now (X23)', () => {
    const r = sounding([BAR_NOTE(), edgeRoute('s', { ...ON_BAR, gate: gateOf({ length: bars(1), send: 'stream' }) })], { oscMs: 1000 });
    expect(gateViewOf('s')!.open).toBe(true);
    const mark = wire.events.length;
    updateMapping('s', { addr: '/e/s2' });
    r.frame();
    updateMapping('s', { on: false });
    r.frame();
    expect(oscTo(wire.events.slice(mark), '/e/s')).toEqual([]);
    expect(oscTo(wire.events.slice(mark), '/e/s2')).toEqual([]);
    expect(gateViewOf('s')).toBeNull();
  });

  it('a DMX gate open at a stop: one forced frame with its channel at 0, nothing else streaming — and every reader reads it closed in that task (X2)', async () => {
    sounding([BAR_NOTE(), edgeRoute('d', { ...ON_BAR, kind: 'DMX', addr: 'Art-Net U1 · Ch 1', gate: gateOf({ length: bars(1) }) })]);
    expect(gateViewOf('d')!.open).toBe(true);
    const mark = wire.events.length;
    pause();
    await flush();
    const dmx = wire.events.slice(mark).filter((e): e is Extract<WireEvent, { kind: 'dmx' }> => e.kind === 'dmx');
    expect(dmx.map((e) => dmxChannel(e.frames, 1, 1))).toEqual([0]);
    const m = mappings().find((x) => x.id === 'd')!;
    expect(gateViewOf('d')).toEqual({ open: false, value: null, why: 'stopped' });
    expect(routeLive(m, now(), frameIndex(now())).value).toBe(0);
    expect(gateReport('d')).toMatchObject({ open: false, why: 'stopped' });
  });

  it('MIDI output None: no note-on ever, its LOG line once — MIDI CC routes still go out', () => {
    L = liveRig([edgeRoute('n', { src: 'ON·BEAT', curve: 'on:beat', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10' }), edgeRoute('cc', { kind: 'MIDI', addr: 'MIDI CC 20 · ch 1' })], { midiOut: '' });
    setNotePortForTest(undefined);                                                       // the real lookup: Settings › MIDI › Output device
    const logMark = logEntries().length;
    L.frame(); play();
    L.runTo(beatSec(5));
    expect(wire.events.some((e) => e.kind === 'midi' && (e.bytes[0] & 0xf0) === 0x90)).toBe(false);
    expect(soundingNotes()).toEqual([]);
    expect(gateViewOf('n')).toEqual({ open: false, value: null, why: 'no-output' });
    expect(logEntries().slice(logMark).filter((e) => e.msg === 'MIDI NOTE routes send nothing: Settings › MIDI › Output device is None — notes never go to a port you did not choose')).toHaveLength(1);
    expect(midiBytes('CC Out').some((b) => b[0] === 0xb0 && b[1] === 20)).toBe(true);
  });
});
