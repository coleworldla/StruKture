import { beforeEach, describe, expect, it } from 'vitest';
import { E, allSongData, setActiveSong, songDataFor, type SigNote } from './state';
import { undo } from './notes';
import { useMidi, type MidiBinding } from './midi';
import { useApp } from '@/store/app';
import { clearLaneNotes, deleteLane, moveLaneTo } from './lanes';

const note = (id: string, lane: number, start = 0): SigNote => ({ id, lane, start, dur: 1, label: id, velocity: 0.5, curve: 'hit' });
const byId = (notes: SigNote[]) => Object.fromEntries(notes.map((n) => [n.id, n.lane]));
const map = () => useMidi.getState().map;

beforeEach(() => {
  allSongData().clear();
  const a = songDataFor('a'); a.notes = [note('a0', 0), note('a1', 1), note('a2', 2)];
  const b = songDataFor('b'); b.notes = [note('b1', 1), note('b2', 2, 4)];
  setActiveSong('a');
  E.lanes.length = 0;
  E.lanes.push({ name: 'L0', color: '#000' }, { name: 'L1', color: '#111' }, { name: 'L2', color: '#222' });
  E.snSolo = null;
  useMidi.setState({ map: { 'lane:1': { type: 'note', note: 36, ch: 0 } as MidiBinding, 'lane:2': { type: 'cc', cc: 74, ch: 0 } as MidiBinding, vel: { type: 'cc', cc: 1, ch: 0 } as MidiBinding } });
  useApp.setState({ midiLearn: null, laneDragOver: null });
});

describe('lane operations reach every song', () => {
  it('deletes a lane with its notes in every song, renumbers the rest and the MIDI bindings, and undoes as one step', () => {
    expect(deleteLane(1)).toBe(true);
    expect(E.lanes.map((l) => l.name)).toEqual(['L0', 'L2']);
    expect(byId(songDataFor('a').notes)).toEqual({ a0: 0, a2: 1 });
    expect(byId(songDataFor('b').notes)).toEqual({ b2: 1 });
    expect(E.notes).toBe(songDataFor('a').notes);
    expect(Object.keys(map()).sort()).toEqual(['lane:1', 'vel']);
    expect(map()['lane:1']).toMatchObject({ type: 'cc', cc: 74 });   // the old lane 2's knob followed it
    expect(undo()).toBe(true);
    expect(E.lanes.map((l) => l.name)).toEqual(['L0', 'L1', 'L2']);
    expect(byId(songDataFor('a').notes)).toEqual({ a0: 0, a1: 1, a2: 2 });
    expect(byId(songDataFor('b').notes)).toEqual({ b1: 1, b2: 2 });
  });

  it('keeps the last lane and moves the solo and the learn target with the lanes', () => {
    E.snSolo = 2;
    useApp.setState({ midiLearn: 'lane:2' });
    deleteLane(0);
    expect(E.snSolo).toBe(1);
    expect(useApp.getState().midiLearn).toBe('lane:1');
    deleteLane(1);
    expect(E.snSolo).toBeNull();
    expect(useApp.getState().midiLearn).toBeNull();
    expect(E.lanes.length).toBe(1);
    expect(deleteLane(0)).toBe(false);
    expect(E.lanes.length).toBe(1);
  });

  it('moves a lane and renumbers the other songs and the bindings too', () => {
    moveLaneTo(0, 2);
    expect(E.lanes.map((l) => l.name)).toEqual(['L1', 'L2', 'L0']);
    expect(byId(songDataFor('a').notes)).toEqual({ a0: 2, a1: 0, a2: 1 });
    expect(byId(songDataFor('b').notes)).toEqual({ b1: 0, b2: 1 });
    expect(map()['lane:0']).toMatchObject({ type: 'note', note: 36 });
    expect(map()['lane:1']).toMatchObject({ type: 'cc', cc: 74 });
    expect(map()['lane:2']).toBeUndefined();
    undo();
    expect(byId(songDataFor('b').notes)).toEqual({ b1: 1, b2: 2 });
  });

  it('clears only the active song\'s notes on a lane', () => {
    expect(clearLaneNotes(1)).toBe(1);
    expect(byId(E.notes)).toEqual({ a0: 0, a2: 2 });
    expect(byId(songDataFor('b').notes)).toEqual({ b1: 1, b2: 2 });
    expect(clearLaneNotes(1)).toBe(0);
    undo();
    expect(byId(E.notes)).toEqual({ a0: 0, a1: 1, a2: 2 });
  });
});
