import { beforeEach, describe, expect, it } from 'vitest';
import { discardLastUndo, pushUndo, undo, undoDepth } from './notes';
import { E, setActiveSong, setNotes, type SigNote } from './state';

// 0.23.1 — a refused undo ('the change belongs to another song') used to pop the step before refusing it,
// so three Ctrl+Z presses in another song threw away three edits of the first one
const note = (id: string, start: number): SigNote => ({ id, lane: 0, start, dur: 1, label: id, velocity: 0.8, curve: 'hold' });

beforeEach(() => {
  while (undoDepth()) discardLastUndo();
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setActiveSong('undo-b'); setNotes([]);
  setActiveSong('undo-a'); setNotes([]);
});

describe('undo refused in another song keeps the step', () => {
  it('three edits on A, three refused undos on B, back on A the three steps are all still there', () => {
    for (let i = 0; i < 3; i++) { pushUndo(); setNotes([...E.notes, note(`n${i}`, i * 2)]); }
    expect(E.notes).toHaveLength(3);
    expect(undoDepth()).toBe(3);
    setActiveSong('undo-b');
    for (let i = 0; i < 3; i++) expect(undo()).toBe(false);
    expect(undoDepth()).toBe(3);                                    // nothing was thrown away
    setActiveSong('undo-a');
    expect(E.notes).toHaveLength(3);
    expect(undo()).toBe(true); expect(E.notes.map((n) => n.id)).toEqual(['n0', 'n1']);
    expect(undo()).toBe(true); expect(E.notes.map((n) => n.id)).toEqual(['n0']);
    expect(undo()).toBe(true); expect(E.notes).toEqual([]);
    expect(undo()).toBe(false);                                      // and only then: nothing to undo
  });

  it('a refused undo changes nothing in the song it was pressed in', () => {
    pushUndo(); setNotes([note('a1', 0)]);
    setActiveSong('undo-b'); setNotes([note('b-own', 4)]);
    expect(undo()).toBe(false);
    expect(E.notes.map((n) => n.id)).toEqual(['b-own']);
  });
});
