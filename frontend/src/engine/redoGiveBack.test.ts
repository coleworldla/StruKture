import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearHistory, discardLastUndo, markUnsavedSince, pushUndo, redo, redoDepth, undo, undoDepth, undoTop, UNDO_LEVELS } from './notes';
import { E, setActiveSong, setNotes, type SigNote } from './state';
import { markProjectClean, markProjectDirty, useProject } from './projectStore';

/*
 * 0.24.0 — what a give-back gives back. A step pushed and given back on top of another step still under way (a key
 * run's, a Ctrl+↑ burst's) took that step's holds with it: pushUndo ends the edit of the step below, and dropped the redo
 * it had set aside and the item the budget had evicted for it — so when the run came back to where it began and gave
 * its own step back, a pending Ctrl+Y was gone and, at 60 steps, the oldest step with it. The push now keeps what it
 * takes from the step below, and a give-back puts it back there; a step that stays drops it for good.
 *
 * And a give-back after a save: the keys go back to where the step found them, but the file holds the place the edit
 * had reached when the save wrote it — the project must read as unsaved again, or it says saved while the file and the
 * screen disagree.
 */
const note = (id: string, start: number): SigNote => ({ id, lane: 0, start, dur: 1, label: id, velocity: 0.8, curve: 'hold' });
const ids = () => E.notes.map((n) => n.id);
/** `n` edits, each one step: after step i the song holds notes s0 … si */
function edits(prefix: string, n: number) {
  for (let i = 0; i < n; i++) { pushUndo(); setNotes([...E.notes, note(`${prefix}${i}`, i)]); }
}
/** An edit taken back with Ctrl+Z: one redo pending. */
function pendingRedo() {
  pushUndo({ label: 'real' });
  setNotes([note('r', 30)]);
  expect(undo()).toBe(true);
  expect(ids()).toEqual([]);
  expect(redoDepth()).toBe(1);
}

beforeEach(() => {
  clearHistory();
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setActiveSong('give-back'); setNotes([]);
  useProject.setState({ dirty: false, savedAt: 0, rev: 0 });
});
afterEach(() => { vi.restoreAllMocks(); });

describe('a step given back on top of a run keeps the run whole', () => {
  it('a pending redo: the run, a no-op on top given back, the run given back — the redo is still there and redoes', () => {
    pendingRedo();
    pushUndo({ label: 'run' });                                      // a key run's step: sets the redo aside
    const run = undoTop();
    expect(redoDepth()).toBe(0);
    pushUndo({ label: 'no-op click' });                              // a slider press that changes nothing…
    discardLastUndo();                                               // …given back by identity
    expect(undoTop()).toBe(run);
    discardLastUndo();                                               // the run back where it began: its own step goes
    expect(undoDepth()).toBe(0);
    expect(redoDepth()).toBe(1);
    expect(redo()).toBe(true);
    expect(ids()).toEqual(['r']);
  });

  it('at the budget: the run, a no-op on top given back, the run given back — all 60 steps stay, down to the very first', () => {
    edits('s', UNDO_LEVELS);
    expect(undoDepth()).toBe(UNDO_LEVELS);
    pushUndo({ label: 'run' });                                      // (evicts the oldest)
    pushUndo({ label: 'no-op click' });
    discardLastUndo();
    discardLastUndo();
    expect(undoDepth()).toBe(UNDO_LEVELS);
    for (let i = 0; i < UNDO_LEVELS; i++) expect(undo()).toBe(true);
    expect(ids()).toEqual([]);                                       // the first step was still there to take back
  });

  it('two no-ops pushed and given back in turn on top of the run: the run still gives back its redo', () => {
    pendingRedo();
    pushUndo({ label: 'run' });
    pushUndo({ label: 'no-op 1' }); discardLastUndo();
    pushUndo({ label: 'no-op 2' }); discardLastUndo();
    discardLastUndo();
    expect(undoDepth()).toBe(0);
    expect(redoDepth()).toBe(1);
  });
});

describe('a give-back after a save marks the project unsaved', () => {
  it('a step pushed, the project saved, the step given back: unsaved', () => {
    markProjectClean('show.struk', 'show');
    pushUndo({ label: 'run' });
    markProjectDirty('song');
    markProjectClean('show.struk', 'show');                          // Ctrl+S, or the autosave, mid-run
    expect(useProject.getState().dirty).toBe(false);
    discardLastUndo();
    expect(useProject.getState().dirty).toBe(true);
  });

  it('the save in the very millisecond of the push still counts', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    markProjectClean('show.struk', 'show');
    pushUndo({ label: 'drag' });
    markProjectClean('show.struk', 'show');                          // (the same savedAt)
    discardLastUndo();
    expect(useProject.getState().dirty).toBe(true);
  });

  it('no save since the push: a give-back leaves the saved state alone (no unsaved mark for a no-op)', () => {
    markProjectClean('show.struk', 'show');
    pushUndo({ label: 'no-op click' });
    discardLastUndo();
    expect(useProject.getState().dirty).toBe(false);
  });

  it('a step whose keys were put back without giving it back (another step on top): markUnsavedSince marks it only after a save', () => {
    markProjectClean('show.struk', 'show');
    pushUndo({ label: 'drag' });
    const drag = undoTop();
    expect(markUnsavedSince(drag)).toBe(false);
    expect(useProject.getState().dirty).toBe(false);
    markProjectClean('show.struk', 'show');
    expect(markUnsavedSince(drag)).toBe(true);
    expect(useProject.getState().dirty).toBe(true);
    expect(markUnsavedSince(null)).toBe(false);
  });
});
