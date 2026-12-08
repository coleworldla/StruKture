import { beforeEach, describe, expect, it } from 'vitest';
import { clearHistory, discardLastUndo, pushUndo, redo, redoDepth, runUndoTransaction, undo, undoDepth } from './notes';
import { E, setActiveSong, songDataFor } from './state';

beforeEach(() => { clearHistory(); setActiveSong('reuse-a'); E.notes = []; E.kfTracks = []; E.paramGroups = []; });

describe('bounded scoped undo', () => {
  const scope = (state: { a: number; b: number }, apply: () => void, songIds = ['reuse-a', 'reuse-b']) => runUndoTransaction({
    label: 'reuse', songIds, capture: () => ({ ...state }), restore: (s) => Object.assign(state, s), signature: () => JSON.stringify(state), apply,
  });
  it('is one physical step, reachable and redoable from either song', () => {
    const state = { a: 0, b: 0 };
    expect(scope(state, () => { state.a = 1; state.b = 2; })).toEqual({ changed: true });
    expect(undoDepth()).toBe(1);
    setActiveSong('reuse-b'); expect(undo()).toBe(true); expect(state).toEqual({ a: 0, b: 0 });
    expect(undoDepth()).toBe(0);
    setActiveSong('reuse-a'); expect(redoDepth()).toBe(1); expect(redo()).toBe(true);
    expect(state).toEqual({ a: 1, b: 2 }); expect(undoDepth()).toBe(1); expect(redoDepth('reuse-b')).toBe(0);
  });
  it('refuses a stale other-song edit without popping the shared step', () => {
    const state = { a: 0, b: 0 }; scope(state, () => { state.a = state.b = 1; });
    state.b = 7; expect(undo()).toBe(false); expect(state).toEqual({ a: 1, b: 7 }); expect(undoDepth()).toBe(1);
    state.b = 1; expect(undo()).toBe(true); state.a = 9;
    expect(redo()).toBe(false); expect(state.a).toBe(9); expect(redoDepth('reuse-b')).toBe(0);
  });
  it('keeps redo and history on no-op and restores a partial throw', () => {
    const state = { a: 0, b: 0 }; scope(state, () => { state.a = 1; }); undo();
    expect(scope(state, () => {})).toEqual({ changed: false }); expect(redoDepth()).toBe(1);
    expect(scope(state, () => { state.b = 5; throw new Error('failed'); })).toEqual({ changed: false, error: 'failed' });
    expect(state).toEqual({ a: 0, b: 0 }); expect(undoDepth()).toBe(0); expect(redo()).toBe(true);
  });
  it('invalidates shared redo on an involved ordinary edit, and gives it back on a no-op push', () => {
    const state = { a: 0, b: 0 }; scope(state, () => { state.a = 1; }); undo();
    setActiveSong('reuse-b'); pushUndo(); expect(redoDepth('reuse-a')).toBe(0);
    discardLastUndo(); expect(redoDepth('reuse-a')).toBe(1);
    pushUndo(); E.kfTracks.push({ id: 'new', name: '', addr: '', color: '#fff', smooth: true, keys: [] });
    expect(redoDepth('reuse-a')).toBe(0);
  });
  it('preserves unrelated song edits and supports project scope with no active song', () => {
    const state = { a: 0, b: 0 }; scope(state, () => { state.a = 1; });
    setActiveSong('reuse-c'); pushUndo(); E.notes = [{ id: 'n', lane: 0, start: 1, dur: 1, label: '', velocity: 1, curve: 'hold' }];
    songDataFor('reuse-c').notes = E.notes;
    setActiveSong('reuse-a'); expect(undo()).toBe(true); expect(songDataFor('reuse-c').notes).toHaveLength(1);
    clearHistory(); setActiveSong(null); expect(scope(state, () => { state.b = 2; }, [])).toEqual({ changed: true });
    setActiveSong('reuse-c'); expect(undo()).toBe(true); expect(state.b).toBe(0);
  });
  it('shares the history budget and leaves it unchanged after a failed transaction', () => {
    const state = { a: 0, b: 0 };
    for (let i = 1; i <= 60; i++) scope(state, () => { state.a = i; });
    expect(undoDepth()).toBe(60);
    scope(state, () => { state.b = 9; throw new Error('stop'); }); expect(undoDepth()).toBe(60);
    for (let i = 0; i < 60; i++) expect(undo()).toBe(true);
    expect(state).toEqual({ a: 0, b: 0 }); expect(redoDepth()).toBe(60);
  });
});
