/**
 * MIDI NOTE routes [0.42.0] — the address grammar beside the CC one, the sounding-note registry (who owns each note and
 * the port it went to), and the note output: Settings › MIDI › Output device by exact name, never the first port.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { allNotesOff, isMidiNoteAddr, midiNoteAddr, nextFreeNote, noteName, noteOff, noteOn, notePort, notesOffWhere, noteVelocity, openNoteOutput, parseMidiNoteAddr, resetNotesForTest, setNotePortForTest, soundingNotes } from './noteOut';
import { parseMidiAddr } from './routing';
import { useSettings } from '@/settings/settings';
import { logEntries } from '@/log/log';
import { fakeMidiPort, noteInvariant, resetWire, wire } from '@/test/gateTestKit';

const midi = vi.hoisted(() => ({ started: false, ready: false, ports: new Map<string, { name: string; send: (d: number[]) => void }>(), inits: 0 }));
vi.mock('./midi', async (importOriginal) => {
  const m = await importOriginal<typeof import('./midi')>();
  return {
    ...m,
    midiStarted: () => midi.started,
    initMidi: () => { midi.inits++; midi.started = true; },
    midiAccessReady: () => midi.ready,
    midiOutputExact: (name: string) => (midi.ready && name && name !== 'None' ? midi.ports.get(name) ?? null : null),
  };
});

const settings0 = useSettings.getState().set;
const setOut = (midiOut: string) => useSettings.setState({ set: { ...useSettings.getState().set, midiOut } });
beforeEach(() => { resetNotesForTest(); resetWire(); Object.assign(midi, { started: false, ready: false, inits: 0 }); midi.ports.clear(); });
afterEach(() => { resetNotesForTest(); useSettings.setState({ set: settings0 }); });

describe('the MIDI NOTE address', () => {
  it('parses the grammar beside the CC one, strictly', () => {
    expect(parseMidiNoteAddr('MIDI NOTE 36 · ch 10')).toEqual({ note: 36, ch: 9 });
    expect(parseMidiNoteAddr('midi note 0 ch 1')).toEqual({ note: 0, ch: 0 });
    expect(parseMidiNoteAddr('NOTE 127')).toEqual({ note: 127, ch: 0 });
    for (const a of ['MIDI NOTE 128 · ch 1', 'MIDI NOTE 36 · ch 17', 'MIDI NOTE 36 · ch 0', 'MIDI CC 74 · ch 1', '/strukture/TD/note']) expect(parseMidiNoteAddr(a), a).toBeNull();
    expect(midiNoteAddr(36, 10)).toBe('MIDI NOTE 36 · ch 10');
    expect(isMidiNoteAddr('MIDI NOTE 36 · ch 10')).toBe(true);
  });

  it('a NOTE address is never a CC — an older build parses it as nothing too (G19)', () => {
    for (const a of ['MIDI NOTE 36 · ch 10', 'midi note 0 ch 1', 'NOTE 127', 'MIDI NOTE 300 · ch 10', 'note cc 4']) expect(parseMidiAddr(a), a).toBeNull();
    expect(parseMidiAddr('MIDI CC 74 · ch 2')).toEqual({ cc: 74, ch: 1 });
    // what 0.41.3's parseMidiAddr made of it: a regex for "cc" — there is none, so no CC was ever sent
    expect(/cc\s*(\d+)(?:.*?ch\s*(\d+))?/i.exec('MIDI NOTE 36 · ch 10')).toBeNull();
  });

  it('the next free note on a channel, from 36 up to 127, then 0 up', () => {
    const r = (addr: string) => ({ kind: 'MIDI' as const, addr });
    expect(nextFreeNote([], 9)).toBe(36);
    expect(nextFreeNote([r('MIDI NOTE 36 · ch 10'), r('MIDI NOTE 37 · ch 10'), r('MIDI NOTE 38 · ch 1')], 9)).toBe(38);
    expect(nextFreeNote([r('MIDI NOTE 36 · ch 10'), { kind: 'OSC' as const, addr: 'MIDI NOTE 37 · ch 10' }], 9)).toBe(37);
    expect(nextFreeNote([r('MIDI NOTE 127 · ch 1')], 0, 127)).toBe(0);
    const all = Array.from({ length: 128 }, (_, n) => r(`MIDI NOTE ${n} · ch 1`));
    expect(nextFreeNote(all, 0, 60)).toBe(60);
  });

  it('names notes with 60 = C3, and maps a value to a velocity — 0 plays nothing (N6)', () => {
    expect(noteName(36)).toBe('C1'); expect(noteName(37)).toBe('C#1'); expect(noteName(60)).toBe('C3'); expect(noteName(0)).toBe('C-2');
    const cases: [number, number][] = [[0, 0], [-1, 0], [NaN, 0], [Infinity, 0], [0.001, 1], [0.5, 64], [1, 127], [2, 127]];
    for (const [v, vel] of cases) expect(noteVelocity(v), String(v)).toBe(vel);
  });
});

describe('the note output — the port by its exact name, never the first one', () => {
  it('None or nothing chosen: no port, and one LOG line that says so', () => {
    midi.started = true; midi.ready = true; midi.ports.set('Drums', fakeMidiPort('Drums'));
    for (const out of ['None', '']) { setOut(out); expect(notePort(), out).toBeNull(); }
    expect(logEntries().filter((e) => e.msg === 'MIDI NOTE routes send nothing: Settings › MIDI › Output device is None — notes never go to a port you did not choose')).toHaveLength(1);
  });

  it('MIDI not started: no port, MIDI starts, no LOG line while it opens', () => {
    setOut('Drums');
    const before = logEntries().length;
    expect(notePort()).toBeNull();
    expect(midi.inits).toBe(1);
    expect(notePort()).toBeNull();                       // started, still opening
    expect(logEntries().slice(before).filter((e) => e.src === 'midi')).toEqual([]);
  });

  it('opened ahead of the first note while the Output device names a port — never for None, nor with the test hook', () => {
    for (const out of ['None', '']) { setOut(out); openNoteOutput(); }
    expect(midi.inits).toBe(0);
    setOut('Drums');
    setNotePortForTest(fakeMidiPort('Hook'));
    openNoteOutput();
    expect(midi.inits).toBe(0);
    setNotePortForTest(undefined);
    openNoteOutput(); openNoteOutput();
    expect(midi.inits).toBe(1);
  });

  it('a name not connected: no port and its LOG line; connected: that port, the same object each time', () => {
    midi.started = true; midi.ready = true;
    setOut('Drums');
    expect(notePort()).toBeNull();
    expect(logEntries().at(-1)!.msg).toBe('MIDI NOTE routes send nothing: "Drums" is not connected');
    const drums = fakeMidiPort('Drums');
    midi.ports.set('Drums', drums);
    midi.ports.set('Another', fakeMidiPort('Another'));
    const p = notePort()!;
    expect(p.name).toBe('Drums');
    expect(notePort()).toBe(p);
    p.send([0x90, 36, 100]);
    expect(drums.sent).toEqual([[0x90, 36, 100]]);
  });
});

describe('the sounding notes', () => {
  it('belong to their owner: a second owner\'s note-on of a sounding key sends its note-off first, the first owner\'s off then sends nothing', () => {
    const port = fakeMidiPort('P');
    expect(noteOn('gate:A', port, 9, 36, 100)).toBe(true);
    expect(port.sent).toEqual([[0x99, 36, 100]]);
    expect(noteOn('gate:B', port, 9, 36, 90)).toBe(true);
    expect(port.sent.slice(1)).toEqual([[0x89, 36, 0], [0x99, 36, 90]]);
    expect(noteOff('gate:A', port, 9, 36)).toBe(false);
    expect(port.sent).toHaveLength(3);
    expect(noteOff('gate:B', port, 9, 36)).toBe(true);
    expect(port.sent.at(-1)).toEqual([0x89, 36, 0]);
    expect(soundingNotes()).toEqual([]);
    expect(noteInvariant()).toBe('');
  });

  it('velocity 0 sends nothing and owes no note-off', () => {
    const port = fakeMidiPort();
    expect(noteOn('gate:A', port, 0, 60, 0)).toBe(false);
    expect(port.sent).toEqual([]);
    expect(noteOff('gate:A', port, 0, 60)).toBe(false);
  });

  it('a note-off goes to the port object its note-on went to, after the output changed', () => {
    const one = fakeMidiPort('One'), two = fakeMidiPort('Two');
    noteOn('gate:A', one, 0, 40, 64);
    expect(noteOff('gate:A', two, 0, 40)).toBe(true);    // the route's wire now says Two: the note sounding on One goes off there
    expect(one.sent).toEqual([[0x90, 40, 64], [0x80, 40, 0]]);
    expect(two.sent).toEqual([]);
  });

  it('a send that throws drops the record', () => {
    const bad = { name: 'Bad', send: () => { throw new Error('gone'); } };
    expect(noteOn('gate:A', bad, 0, 36, 100)).toBe(false);
    expect(soundingNotes()).toEqual([]);
  });

  it('notesOffWhere lets go of the ones it picks; allNotesOff of all, then CC 123 on the 16 channels of each port that had one', () => {
    const a = fakeMidiPort('A'), b = fakeMidiPort('B'), idle = fakeMidiPort('Idle');
    noteOn('gate:1', a, 9, 36, 100); noteOn('ovr:2', a, 9, 38, 100); noteOn('gate:3', b, 0, 60, 80);
    expect(notesOffWhere((n) => n.owner.startsWith('ovr:'))).toBe(1);
    expect(a.sent.at(-1)).toEqual([0x89, 38, 0]);
    resetWire();
    expect(allNotesOff({ cc123: true })).toBe(2);
    expect(a.sent.slice(-17)).toEqual([[0x89, 36, 0], ...Array.from({ length: 16 }, (_, ch) => [0xb0 | ch, 123, 0])]);
    expect(b.sent.slice(-17)).toEqual([[0x80, 60, 0], ...Array.from({ length: 16 }, (_, ch) => [0xb0 | ch, 123, 0])]);
    expect(idle.sent).toEqual([]);
    expect(allNotesOff({ cc123: true })).toBe(0);
    expect(wire.events).toHaveLength(2 + 32);
  });

  it('the test hook stands in for the output (undefined = the real lookup)', () => {
    const p = fakeMidiPort('Hook');
    setNotePortForTest(p);
    expect(notePort()).toBe(p);
    setNotePortForTest(null);
    expect(notePort()).toBeNull();
    setNotePortForTest(undefined);
    setOut('None');
    expect(notePort()).toBeNull();
  });
});
