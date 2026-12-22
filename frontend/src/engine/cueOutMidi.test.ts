/**
 * CUE OUT's MIDI notes [0.64.0]: one note a cue TYPE, so a desk fires the next cue of that type's sequence — the map
 * (first note + the type's place), a GO that plays its note and always lets go of it, the port of Settings › MIDI ›
 * Output device through the held port a STANDBY silences, and the settings: apart from the OSC switch, saved with the
 * show, off in a project made before them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CUE_NOTE_MS, startCueOut, setCueOutSender } from './cueOut';
import { cueMidiMapText, cueNoteOf, cueNotes } from './cueMidi';
import { cueCallerTick, resetCueCallerForTest } from './cueCaller';
import { addCueType, removeCueType } from './cueLanes';
import { setCustomCueTypes } from './cueTypes';
import { allNotesOff, resetNotesForTest, setNotePortForTest, soundingNotes } from './noteOut';
import { E, type Cue } from './state';
import type { Analysis } from './analysis';
import type { OutPacket } from './transportOut';
import { defaultSettings, mergeSavedSettings, settingsRows, useSettings, type Settings, type SettingsRow } from '@/settings/settings';
import { clearLog, logEntries } from '@/log/log';
import { fakeMidiPort, midiBytes, noteInvariant, pageRole, resetWire } from '@/test/gateTestKit';

const midi = vi.hoisted(() => ({ started: false, inits: 0 }));
vi.mock('./midi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./midi')>()),
  midiStarted: () => midi.started,
  initMidi: () => { midi.inits++; midi.started = true; },
}));

const cue = (id: string, t: number, dept = 'lighting'): Cue => ({ id, t, name: id, dept, notes: '' });
const set = (patch: Partial<Settings>) => useSettings.setState({ set: { ...useSettings.getState().set, ...patch } });
/** the playhead runs into the cue at `t` */
let run = 0;
const go = (t: number) => { run++; cueCallerTick(t - 0.05, true, { id: run, start: t - 0.05 }, 1000 * run); cueCallerTick(t, true, { id: run, start: t - 0.05 }, 1000 * run + 50); };
const lines = () => logEntries().map((e) => e.msg);
const row = (label: string) => settingsRows('osc', useSettings.getState()).find((r) => 'label' in r && r.label === label) as SettingsRow | undefined;

let stop: () => void = () => undefined;
beforeEach(() => {
  vi.useFakeTimers();
  clearLog();
  resetWire();
  resetNotesForTest();
  Object.assign(midi, { started: false, inits: 0 });
  useSettings.setState({ set: defaultSettings() });
  setCustomCueTypes([]);
  resetCueCallerForTest();
  E.songId = 'song-1';
  E.A = { dur: 100, beatDur: 0.5 } as Analysis;
  E.cues = [cue('a', 10), cue('b', 20, 'pyro'), cue('c', 40, 'video')];
  stop = startCueOut();
});
afterEach(() => {
  stop();
  vi.useRealTimers();
  pageRole('off');
  resetNotesForTest();
  setCueOutSender(null);
  setCustomCueTypes([]);
  resetCueCallerForTest();
  E.cues = []; E.A = null; E.songId = null;
  useSettings.setState({ set: defaultSettings() });
});

describe('the map: one note a cue type', () => {
  it('the first note is VIDEO\'s, then one up a type in lane order — the show\'s own types after CAMERA', () => {
    addCueType('CO2');
    expect(cueNotes({ cueMidiNote: 36 }).map((n) => `${n.name} ${n.note}`)).toEqual(
      ['VIDEO 36', 'LIGHTING 37', 'AUDIO 38', 'PYRO 39', 'LASER 40', 'STAGE 41', 'GENERAL 42', 'CAMERA 43', 'CO2 44']);
    expect(cueNoteOf('pyro', { cueMidiNote: 60 })).toBe(63);
    expect(cueNoteOf('x-co2', { cueMidiNote: 60 })).toBe(68);
  });

  it('a type past note 127, or one the show no longer has, has no note', () => {
    expect(cueNotes({ cueMidiNote: 122 }).map((n) => n.note)).toEqual([122, 123, 124, 125, 126, 127, null, null]);
    expect(cueNoteOf('camera', { cueMidiNote: 122 })).toBeNull();
    expect(cueNoteOf('x-gone', { cueMidiNote: 36 })).toBeNull();
  });
});

describe('a cue called GO plays its type\'s note', () => {
  it('note-on at full velocity on the channel, note-off a moment later — with the OSC switch off, and nothing over OSC', () => {
    const port = fakeMidiPort();
    setNotePortForTest(port);
    const sent: OutPacket[] = [];
    setCueOutSender((p) => sent.push(...p));
    set({ cueMidiOn: true, cueMidiCh: 3, cueMidiNote: 60 });
    go(10);
    expect(port.sent).toEqual([[0x92, 61, 127]]);
    vi.advanceTimersByTime(CUE_NOTE_MS - 1);
    expect(port.sent).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(port.sent).toEqual([[0x92, 61, 127], [0x82, 61, 0]]);
    expect(soundingNotes()).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('off by default; with only the OSC switch on, no note', () => {
    const port = fakeMidiPort();
    setNotePortForTest(port);
    setCueOutSender(() => undefined);
    go(10);
    set({ cueOutOn: true });
    go(20);
    expect(port.sent).toEqual([]);
  });

  it('a seek past a cue plays nothing', () => {
    const port = fakeMidiPort();
    setNotePortForTest(port);
    set({ cueMidiOn: true });
    cueCallerTick(5, true, { id: 1, start: 5 }, 1000);
    cueCallerTick(45, true, { id: 2, start: 45 }, 1100);
    cueCallerTick(45.1, true, { id: 2, start: 45 }, 1150);
    expect(port.sent).toEqual([]);
  });

  it('two cues of a type at one moment are two presses: off before on again, and the first one\'s timer never cuts the second', () => {
    const port = fakeMidiPort();
    setNotePortForTest(port);
    set({ cueMidiOn: true, cueMidiCh: 1, cueMidiNote: 36 });
    E.cues = [cue('a', 10), cue('a2', 10.04)];
    cueCallerTick(9.95, true, { id: 1, start: 9.95 }, 1000);
    cueCallerTick(10, true, { id: 1, start: 9.95 }, 1050);
    vi.advanceTimersByTime(40);
    cueCallerTick(10.05, true, { id: 1, start: 9.95 }, 1090);
    expect(port.sent).toEqual([[0x90, 37, 127], [0x80, 37, 0], [0x90, 37, 127]]);
    vi.advanceTimersByTime(CUE_NOTE_MS - 40);                                  // the first note's end
    expect(port.sent).toHaveLength(3);
    vi.advanceTimersByTime(40);
    expect(port.sent.at(-1)).toEqual([0x80, 37, 0]);
    expect(port.sent).toHaveLength(4);
    expect(noteInvariant()).toBe('');
  });

  it('the note is let go of whatever comes in between: the song stopped, another song, the switch turned off, PANIC — once', () => {
    const port = fakeMidiPort();
    setNotePortForTest(port);
    set({ cueMidiOn: true, cueMidiCh: 1, cueMidiNote: 36 });
    go(10);
    cueCallerTick(10, false, { id: run, start: 9.95 }, 1200);
    E.songId = 'song-2'; E.cues = [];
    set({ cueMidiOn: false, cueMidiNote: 80 });
    vi.advanceTimersByTime(CUE_NOTE_MS);
    expect(port.sent).toEqual([[0x90, 37, 127], [0x80, 37, 0]]);
    // PANIC lets go of every note at once; the timer then finds nothing to end
    E.songId = 'song-1'; E.cues = [cue('b', 20, 'pyro')];
    set({ cueMidiOn: true, cueMidiNote: 36 });
    go(20);
    allNotesOff({ cc123: false });
    vi.advanceTimersByTime(CUE_NOTE_MS * 2);
    expect(port.sent.slice(2)).toEqual([[0x90, 39, 127], [0x80, 39, 0]]);
  });

  it('a type past note 127 plays nothing and says so once', () => {
    const port = fakeMidiPort();
    setNotePortForTest(port);
    set({ cueMidiOn: true, cueMidiNote: 126 });
    go(20); go(20);
    expect(port.sent).toEqual([]);
    expect(lines().filter((l) => l.includes('PYRO') && l.includes('127'))).toHaveLength(1);
  });

  it('no port chosen: nothing goes out and one LOG line says why, however many cues are called', () => {
    set({ cueMidiOn: true, midiOut: 'None' });
    go(10); go(20); go(40);
    const why = lines().filter((l) => l.includes('Output device is None'));
    expect(why).toHaveLength(1);
    expect(why[0]).toContain('CUE OUT');
  });

  it('a STANDBY computer holds it; LIVE, it goes out', () => {
    const port = fakeMidiPort('Desk', { held: true });
    setNotePortForTest(port);
    set({ cueMidiOn: true, cueMidiCh: 1, cueMidiNote: 36 });
    pageRole('standby');
    go(10);
    vi.advanceTimersByTime(CUE_NOTE_MS);
    expect(midiBytes('Desk')).toEqual([]);
    pageRole('live');
    go(20);
    vi.advanceTimersByTime(CUE_NOTE_MS);
    expect(midiBytes('Desk')).toEqual([[0x90, 39, 127], [0x80, 39, 0]]);
  });

  it('Web MIDI opens ahead of the first cue: at the start when the switch is on, and when it is turned on', () => {
    expect(midi.inits).toBe(0);
    set({ midiOut: 'Desk' });
    expect(midi.inits).toBe(0);                                               // the notes are off: nothing is opened for them
    set({ cueMidiOn: true });
    expect(midi.inits).toBe(1);
    stop();
    Object.assign(midi, { started: false, inits: 0 });
    stop = startCueOut();
    expect(midi.inits).toBe(1);
  });
});

describe('Settings › OSC & NETWORK › CUE OUT', () => {
  it('its own rows under the OSC ones: the switch, the channel, the first note, and the map a desk is set up from', () => {
    set({ cueMidiCh: 2, cueMidiNote: 122 });
    const labels = settingsRows('osc', useSettings.getState()).map((r) => ('label' in r ? r.label : ''));
    const at = labels.indexOf('Cue address');
    expect(labels.slice(at + 1, at + 6)).toEqual(['Cue MIDI notes', 'Cue MIDI port', 'Cue MIDI channel', 'First cue note', 'Cue type → note']);
    const map = row('Cue type → note') as Extract<SettingsRow, { kind: 'code' }>;
    expect(map.text).toBe(cueMidiMapText({ cueMidiCh: 2, cueMidiNote: 122 }));
    expect(map.text.split('\n')).toEqual([
      'VIDEO     note 122 (D8) · channel 2', 'LIGHTING  note 123 (D#8) · channel 2', 'AUDIO     note 124 (E8) · channel 2', 'PYRO      note 125 (F8) · channel 2',
      'LASER     note 126 (F#8) · channel 2', 'STAGE     note 127 (G8) · channel 2', 'GENERAL   no note — past 127', 'CAMERA    no note — past 127']);
    // a type added or removed changes the map
    set({ cueMidiNote: 36 });
    const t = addCueType('CO2') as { id: string };
    expect((row('Cue type → note') as { text: string }).text.split('\n').at(-1)).toBe('CO2       note 44 (G#1) · channel 2');
    removeCueType(t.id);
    expect((row('Cue type → note') as { text: string }).text).not.toContain('CO2');
  });

  it('the channel is 1–16 and the first note 0–127, a whole number — anything else is not taken', () => {
    const ch = row('Cue MIDI channel') as Extract<SettingsRow, { kind: 'select' }>;
    expect(ch.opts.map((o) => o.v)).toEqual(Array.from({ length: 16 }, (_, i) => String(i + 1)));
    ch.set('11');
    expect(useSettings.getState().set.cueMidiCh).toBe(11);
    const first = row('First cue note') as Extract<SettingsRow, { kind: 'text' }>;
    expect(first.commit).toBe('blur');                                        // '4' on the way to '48' is never applied
    first.set('48');
    expect(useSettings.getState().set.cueMidiNote).toBe(48);
    for (const bad of ['', '-1', '128', '4.5', 'C3']) first.set(bad);
    expect(useSettings.getState().set.cueMidiNote).toBe(48);
  });

  it('the port row says the truth: off, no device chosen, not connected', () => {
    const val = () => (row('Cue MIDI port') as Extract<SettingsRow, { kind: 'status' }>).val;
    expect(val()).toBe('off');
    set({ cueMidiOn: true, midiOut: 'None' });
    expect(val()).toContain('Settings › MIDI › Output device');
    set({ midiOut: 'Desk' });
    expect(val()).toContain('Desk');
    expect(val()).toContain('not connected');
  });

  it('saved with the show; a project made before it opens with the notes off, never the last project\'s', () => {
    const open: Settings = { ...defaultSettings(), cueMidiOn: true, cueMidiCh: 9, cueMidiNote: 70 };
    const older = { ...defaultSettings() } as Partial<Settings>;
    delete older.cueMidiOn; delete older.cueMidiCh; delete older.cueMidiNote;
    expect(mergeSavedSettings(open, older)).toMatchObject({ cueMidiOn: false, cueMidiCh: 1, cueMidiNote: 36 });
    expect(mergeSavedSettings(defaultSettings(), { ...open })).toMatchObject({ cueMidiOn: true, cueMidiCh: 9, cueMidiNote: 70 });
    // … nor the last show's CUE OUT and cue types, in a project from before those
    const before059 = { ...older };
    delete before059.cueOutOn; delete before059.cueOutAddr; delete before059.cueTypes;
    const last = { ...open, cueOutOn: true, cueOutAddr: '/desk/{n}', cueTypes: [{ id: 'x-co2', name: 'CO2', color: '#ff4d8f' }] };
    expect(mergeSavedSettings(last, before059)).toMatchObject({ cueOutOn: false, cueOutAddr: '/strukture/cue/{dept}', cueTypes: [] });
    // a hand-edited file: what is no channel or note takes the default
    useSettings.getState().replace({ ...defaultSettings(), cueMidiOn: 'yes', cueMidiCh: 40, cueMidiNote: -3 } as unknown as Settings);
    expect(useSettings.getState().set).toMatchObject({ cueMidiOn: false, cueMidiCh: 1, cueMidiNote: 36 });
  });
});
