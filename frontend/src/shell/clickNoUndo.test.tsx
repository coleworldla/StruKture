/**
 * 0.24.0 — a menu click that changes nothing is not an edit. The SIGNAL NOTES lane menu's Taller / Shorter row took an
 * undo step on a lane already at its limit (×6, ×0.5), a cue card's SET HERE took one on a cue already at the playhead,
 * and the note menu's Snap to grid one on notes already on the grid: an empty Ctrl+Z step — and since every push sets
 * the song's redo aside, the click also threw a pending Ctrl+Y away. The step is now taken only when the click changes
 * the lane, the cue or a note; a real change is still one step.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LaneMenu, NoteMenu } from './NoteOverlays';
import { CueCards } from './M5Overlays';
import { E, setActiveSong, setNotes, songDataFor } from '@/engine/state';
import { setCues } from '@/engine/cues';
import { clearHistory, pushUndo, redo, redoDepth, setMultiSel, undo, undoDepth } from '@/engine/notes';
import { seekTo, useTransport } from '@/engine/clock';
import { useApp } from '@/store/app';
import { useUiScale } from './uiScale';
import { setSnapPrefs } from '@/persist/prefs';

let host: HTMLDivElement | undefined;
let root: Root | undefined;
const SONG = 'shell-click-no-undo';

/** An edit taken back with Ctrl+Z: the song has one redo step, and nothing in it has changed since. */
function editThenUndo() {
  act(() => {
    pushUndo();
    setNotes([...E.notes, { id: 'n2', lane: 0, start: 30, dur: 2, label: 'n2', velocity: 0.8, curve: 'hold' }]);
    expect(undo()).toBe(true);
  });
  expect(E.notes.map((n) => n.id)).toEqual([]);
  expect(redoDepth()).toBe(1);
}

/** Nothing taken: the undo depth is where it was, and the redo still brings the edit back. */
function expectRedoIntact(depth0: number) {
  expect(undoDepth()).toBe(depth0);
  expect(redoDepth()).toBe(1);
  act(() => { expect(redo()).toBe(true); });
  expect(E.notes.map((n) => n.id)).toEqual(['n2']);
}

function mount(node: React.ReactNode) {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  act(() => { root!.render(node); });
}
function clickItem(label: RegExp) {
  const item = [...host!.querySelectorAll<HTMLElement>('.item')].find((el) => label.test(el.textContent ?? ''));
  expect(item, `menu item ${label}`).toBeTruthy();
  act(() => { item!.click(); });
}
function clickSetHere() {
  const btn = [...host!.querySelectorAll<HTMLElement>('.ccard-btn')].find((el) => el.textContent === 'SET HERE');
  expect(btn).toBeTruthy();
  act(() => { btn!.click(); });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  clearHistory();
  setActiveSong(SONG);
  E.lanes = [{ name: 'Kick', color: '#ff4d8f' }, { name: 'Snare', color: '#5b9bd5' }];
  setNotes([]);
  setCues([]);
  useTransport.setState({ playing: false, dur: 20 });
  useUiScale.setState({ pct: 100 });
  useApp.setState({ laneMenu: null, ntMenu: null, cueCards: [], songs: [], activeSong: 0 });
  setSnapPrefs({ snSnap: true, snGrid: 1 });
  setMultiSel([]);
  seekTo(0);
});
afterEach(() => {
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  vi.restoreAllMocks();
});

describe('SIGNAL NOTES lane menu: a row height at its limit takes no step', () => {
  it('Taller row on a lane already ×6: no step, the redo kept', () => {
    E.lanes[0].h = 6;
    editThenUndo();
    const depth = undoDepth();
    useApp.setState({ laneMenu: { x: 0, y: 0, lane: 0 } });
    mount(<LaneMenu />);
    clickItem(/Taller row/);
    expect(E.lanes[0].h).toBe(6);
    expect(useApp.getState().laneMenu).toBeNull();                   // the menu still closes
    expectRedoIntact(depth);
  });

  it('Shorter row on a lane already ×0.5: no step, the redo kept', () => {
    E.lanes[1].h = 0.5;
    editThenUndo();
    const depth = undoDepth();
    useApp.setState({ laneMenu: { x: 0, y: 0, lane: 1 } });
    mount(<LaneMenu />);
    clickItem(/Shorter row/);
    expect(E.lanes[1].h).toBe(0.5);
    expectRedoIntact(depth);
  });

  it('Taller row with room to grow: one step, and Ctrl+Z gives the height back', () => {
    E.lanes[0].h = 2;
    const depth = undoDepth();
    useApp.setState({ laneMenu: { x: 0, y: 0, lane: 0 } });
    mount(<LaneMenu />);
    clickItem(/Taller row/);
    expect(E.lanes[0].h).toBe(3);
    expect(undoDepth()).toBe(depth + 1);
    act(() => { expect(undo()).toBe(true); });
    expect(E.lanes[0].h).toBe(2);
  });
});

describe('cue card SET HERE: a cue already at the playhead takes no step', () => {
  it('SET HERE on a cue at the playhead: no step, the redo kept', () => {
    seekTo(4);
    setCues([{ id: 'c1', t: 4, name: 'Drop', dept: 'lighting', notes: '' }]);
    songDataFor(SONG).cues = E.cues;
    editThenUndo();
    const depth = undoDepth();
    useApp.setState({ cueCards: [{ id: 'c1', x: 0, y: 0, z: 1 }] });
    mount(<CueCards />);
    clickSetHere();
    expect(E.cues[0].t).toBe(4);
    expectRedoIntact(depth);
  });

  it('SET HERE on a cue elsewhere: one step, the cue moves, and Ctrl+Z puts it back', () => {
    seekTo(6);
    setCues([{ id: 'c1', t: 4, name: 'Drop', dept: 'lighting', notes: '' }]);
    const depth = undoDepth();
    useApp.setState({ cueCards: [{ id: 'c1', x: 0, y: 0, z: 1 }] });
    mount(<CueCards />);
    clickSetHere();
    expect(E.cues[0].t).toBe(6);
    expect(undoDepth()).toBe(depth + 1);
    act(() => { expect(undo()).toBe(true); });
    expect(E.cues[0].t).toBe(4);
  });
});

describe('note menu Snap to grid: notes already on the grid take no step', () => {
  // (the redo entry below is a note at 30, added and taken back around the notes the test keeps)
  const onGrid = (id: string, start: number) => ({ id, lane: 0, start, dur: 2, label: id, velocity: 0.8, curve: 'hold' as const });
  function withRedo(notes: ReturnType<typeof onGrid>[]) {
    setNotes(notes);
    act(() => {
      pushUndo();
      setNotes([...E.notes, onGrid('n2', 30)]);
      expect(undo()).toBe(true);
    });
    expect(redoDepth()).toBe(1);
  }
  const expectRedoOfN2 = (depth0: number) => {
    expect(undoDepth()).toBe(depth0);
    expect(redoDepth()).toBe(1);
    act(() => { expect(redo()).toBe(true); });
    expect(E.notes.map((n) => n.id)).toContain('n2');
  };

  it('Snap to grid on one note already on the grid: no step, the redo kept', () => {
    withRedo([onGrid('n1', 4)]);
    const before = JSON.stringify(E.notes);
    const depth = undoDepth();
    useApp.setState({ ntMenu: { x: 0, y: 0, noteId: 'n1', lane: 0, beat: 4 } });
    mount(<NoteMenu />);
    clickItem(/^.Snap to grid$/);
    expect(JSON.stringify(E.notes)).toBe(before);
    expect(useApp.getState().ntMenu).toBeNull();                     // the menu still closes
    expectRedoOfN2(depth);
  });

  it('Snap 2 notes to grid on two notes already on the grid: no step, the redo kept', () => {
    withRedo([onGrid('n1', 4), onGrid('n3', 10)]);
    act(() => { setMultiSel(['n1', 'n3']); });
    const before = JSON.stringify(E.notes);
    const depth = undoDepth();
    useApp.setState({ ntMenu: { x: 0, y: 0, noteId: 'n1', lane: 0, beat: 4 } });
    mount(<NoteMenu />);
    clickItem(/Snap 2 notes to grid/);
    expect(JSON.stringify(E.notes)).toBe(before);
    expectRedoOfN2(depth);
  });

  it('Snap to grid on a note off the grid: one step, the note on the grid, and Ctrl+Z puts it back', () => {
    setNotes([{ ...onGrid('n1', 4.13) }]);
    const depth = undoDepth();
    useApp.setState({ ntMenu: { x: 0, y: 0, noteId: 'n1', lane: 0, beat: 4 } });
    mount(<NoteMenu />);
    clickItem(/^.Snap to grid$/);
    expect(E.notes[0].start).toBe(4);
    expect(undoDepth()).toBe(depth + 1);
    act(() => { expect(undo()).toBe(true); });
    expect(E.notes[0].start).toBe(4.13);
  });
});
