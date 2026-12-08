import { beforeEach, describe, expect, it } from 'vitest';
import { clearHistory, discardLastUndo, pushUndo, redo, redoDepth, undo, undoDepth, UNDO_LEVELS } from './notes';
import { E, setActiveSong, setNotes, type SigNote } from './state';

/*
 * 0.24.0 — the budget of 60. At the cap pushUndo shifted the oldest step out, and a push given back (discardLastUndo:
 * the edit changed nothing) never returned it: every no-op push at 60 steps — BendSlider's press, a refused nudge —
 * destroyed one step of history. The budget is now shared by the undo steps and every song's redo entries; over it the
 * oldest item by creation order goes, held on the push that took it out and given back with it.
 */
const note = (id: string, start: number): SigNote => ({ id, lane: 0, start, dur: 1, label: id, velocity: 0.8, curve: 'hold' });
const ids = () => E.notes.map((n) => n.id);
/** `n` edits, each one step: after step i the song holds notes s0 … si */
function edits(prefix: string, n: number) {
  for (let i = 0; i < n; i++) { pushUndo(); setNotes([...E.notes, note(`${prefix}${i}`, i)]); }
}

beforeEach(() => {
  clearHistory();
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setActiveSong('budget-b'); setNotes([]);
  setActiveSong('budget-a'); setNotes([]);
});

describe('the undo budget', () => {
  it('60 steps, then a push given back (a BendSlider press that bent nothing): all 60 stay, down to the very first', () => {
    expect(UNDO_LEVELS).toBe(60);
    edits('s', 60);
    expect(undoDepth()).toBe(60);
    pushUndo();                                                      // the press…
    discardLastUndo();                                               // …and the release, with nothing bent
    expect(undoDepth()).toBe(60);
    for (let i = 0; i < 60; i++) expect(undo()).toBe(true);
    expect(ids()).toEqual([]);                                       // the first step was still there to take back
    expect(undo()).toBe(false);
  });

  it('a 61st real step takes out the oldest; given back, the oldest returns', () => {
    edits('s', 60);
    pushUndo(); setNotes([...E.notes, note('s60', 60)]);
    expect(undoDepth()).toBe(60);
    discardLastUndo();
    setNotes(E.notes.slice(0, 60));
    expect(undoDepth()).toBe(60);
    for (let i = 0; i < 60; i++) undo();
    expect(ids()).toEqual([]);
    // kept, the 61st costs the first
    edits('s', 60);
    edits('t', 1);
    for (let i = 0; i < 60; i++) expect(undo()).toBe(true);
    expect(ids()).toEqual(['s0']);                                   // the first step went for the 61st
  });

  it('redo entries count against the budget: the oldest item by creation goes — an old redo entry — and comes back on discard', () => {
    edits('a', 10);                                                  // A's steps 1–10
    for (let i = 0; i < 10; i++) undo();                             // A: 10 redo entries (the deepest, a9, is the oldest item)
    expect(redoDepth('budget-a')).toBe(10);
    setActiveSong('budget-b');
    edits('b', 50);                                                  // 50 + 10 = 60: at the budget
    expect(undoDepth()).toBe(50);
    expect(redoDepth('budget-a')).toBe(10);
    pushUndo();                                                      // one more: over it
    expect(undoDepth()).toBe(51);
    expect(redoDepth('budget-a')).toBe(9);                           // A's deepest redo entry was the oldest item
    discardLastUndo();                                               // the push changed nothing: it comes back
    expect(undoDepth()).toBe(50);
    expect(redoDepth('budget-a')).toBe(10);
    setActiveSong('budget-a');
    for (let i = 0; i < 10; i++) expect(redo()).toBe(true);
    expect(ids()).toEqual(['a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9']);
  });

  it('an undo moves a step to redo, a redo moves it back: neither costs an item', () => {
    edits('s', 60);
    for (let i = 0; i < 5; i++) undo();
    expect(undoDepth() + redoDepth()).toBe(60);
    for (let i = 0; i < 5; i++) redo();
    expect(undoDepth()).toBe(60);
    for (let i = 0; i < 60; i++) undo();
    expect(ids()).toEqual([]);
  });
});
