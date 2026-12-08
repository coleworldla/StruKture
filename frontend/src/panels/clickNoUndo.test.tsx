/**
 * 0.24.0 — a click is not an edit. A press on a SIGNAL NOTES note, on a lane's row-resize grip and on a TIMELINE section
 * handle took an undo step before anything moved, and the release never gave it back: an empty Ctrl+Z step (against
 * 'none for a no-op') — and since a push sets the song's redo aside, clicking a note to select it after Ctrl+Z threw the
 * redo away. The step now waits for the first real change, a gesture dragged back to where it started gives it back, and
 * a real drag is still exactly one step.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SignalNotesPanel } from './SignalNotes';
import { TimelinePanel } from './Timeline';
import { InterpMenu } from '@/shell/NoteOverlays';
import { addCue } from '@/engine/cues';
import { E, allSongData, setActiveSong, setNotes, songDataFor } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { useTempo } from '@/engine/tempo';
import { b2x, snGeom, snHit, snRow } from '@/engine/drawNotes';
import { clearHistory, pushUndo, redo, redoDepth, refreshNotesView, undo, undoDepth } from '@/engine/notes';
import { useProject } from '@/engine/projectStore';
import { scrubEnd, useTransport } from '@/engine/clock';
import { useUiScale } from '@/shell/uiScale';
import { MemoryFileStore } from '@/persist/fsMemory';
import { setFileStore } from '@/persist/fs';

let host: HTMLDivElement;
let root: Root;

const n1 = () => ({ id: 'n1', lane: 0, start: 8, dur: 4, label: 'n1', velocity: 0.8, curve: 'hold' });

function setup(sections: Analysis['sections']) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 510, 200));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  setFileStore(new MemoryFileStore());
  const P = HTMLElement.prototype as unknown as Record<string, unknown>;
  if (!P.setPointerCapture) P.setPointerCapture = () => {};
  if (!P.releasePointerCapture) P.releasePointerCapture = () => {};
  if (!P.hasPointerCapture) P.hasPointerCapture = () => false;
  clearHistory();
  allSongData().clear(); useApp.setState({ songs: [], activeSong: 0, ntMenu: null, snSel: null, ready: true });
  const i = useApp.getState().addSong({ id: 'click-no-undo', name: 'Click', dur: 20, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[i], curve = new Float32Array(600).fill(0.5);
  songDataFor(song.id).analysis = {
    dur: 20, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 40, beats: [0], downbeats: [0],
    C: { full: curve, low: curve, bass: curve, mid: curve, high: curve, pitch: curve, energy: curve, brightness: curve, vocal: curve, density: curve },
    flux: curve, wpk: curve, pitchData: curve, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [],
    sections, bassNotes: [],
  } as Analysis;
  setActiveSong(song.id);
  E.lanes = [{ name: 'Notes', color: '#ff4d8f' }, { name: 'Two', color: '#5b9bd5' }]; E.snOff = 0; E.snZoom = 1; E.snSolo = null; E.snRowPx = 0; E.snScrollY = 0;
  setNotes([n1()]);
  usePrefs.setState((s) => ({ snSnap: true, snGrid: 0.5, editorVisibility: { ...s.editorVisibility, notes: { ...s.editorVisibility.notes, tempo: false } }, rev: s.rev + 1 }));
  useTempo.setState({ open: false, requestedTime: undefined });
  useTransport.setState({ playing: false, dur: 20 }); useUiScale.setState({ pct: 100 });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
}

/** An edit taken back with Ctrl+Z: the song has one redo step, and nothing in it has changed since. */
function editThenUndo() {
  act(() => {
    pushUndo();
    setNotes([...E.notes, { id: 'n2', lane: 0, start: 30, dur: 2, label: 'n2', velocity: 0.8, curve: 'hold' }]);
    expect(undo()).toBe(true);
  });
  expect(E.notes.map((n) => n.id)).toEqual(['n1']);
  expect(redoDepth()).toBe(1);
  useProject.setState({ dirty: false });
}

/** Redo still brings the edit back — the click took nothing. */
function expectRedoIntact(depth0: number) {
  expect(undoDepth()).toBe(depth0);
  expect(redoDepth()).toBe(1);
  expect(useProject.getState().dirty).toBe(false);
  act(() => { expect(redo()).toBe(true); });
  expect(E.notes.map((n) => n.id)).toEqual(['n1', 'n2']);
}

/** An edit whose step stays on the stack, under the gesture's. */
function editKept() {
  act(() => {
    pushUndo();
    setNotes([...E.notes, { id: 'n2', lane: 0, start: 30, dur: 2, label: 'n2', velocity: 0.8, curve: 'hold' }]);
  });
}

/** The gesture's step went with the Ctrl+Z; the edit's step under it is still there, and Ctrl+Z still takes it back. */
function expectOlderStepKept(depth0: number) {
  expect(undoDepth()).toBe(depth0);
  act(() => { expect(undo()).toBe(true); });
  expect(E.notes.map((n) => n.id)).toEqual(['n1']);
}

const fire = async (el: Element, type: string, x: number, y: number, extra: MouseEventInit = {}) => act(async () => {
  el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...extra }));
});

afterEach(async () => {
  scrubEnd();
  await act(async () => root.unmount());
  host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals();
  clearHistory();
});

describe('SIGNAL NOTES: a press that changes nothing takes no undo step', () => {
  const canvas = () => host.querySelector('canvas')!;
  /** the middle of n1 (beats 8–12 on lane 0) */
  const noteBody = () => {
    const g = snGeom(canvas())!;
    const row = snRow(0, g)!;
    return { x: b2x(10, g), y: row.top + row.h / 2, g, row };
  };

  beforeEach(async () => {
    setup([{ start: 0, end: 20, name: 'Section', e: 0.5, color: '#ff8a3d' }]);
    await act(async () => root.render(<SignalNotesPanel />));
    await act(async () => refreshNotesView());      // the lane column reads the canvas rows from the second render on
  });

  it('a click on a note selects it — no step, and Ctrl+Y still brings back what Ctrl+Z took', async () => {
    editThenUndo();
    const depth0 = undoDepth();
    const { x, y } = noteBody();
    expect(snHit(x, y, canvas())?.nn.id).toBe('n1');
    await fire(canvas(), 'pointerdown', x, y);
    await fire(canvas(), 'pointerup', x, y);
    expect(useApp.getState().snSel).toBe('n1');
    expect(E.notes[0]).toEqual(n1());
    expectRedoIntact(depth0);
  });

  it('a hand that trembles on a note (1 px, magnet bypassed) is not a move', async () => {
    editThenUndo();
    const depth0 = undoDepth();
    const { x, y } = noteBody();
    await fire(canvas(), 'pointerdown', x, y, { altKey: true });
    await fire(canvas(), 'pointermove', x + 1, y + 1, { altKey: true });
    await fire(canvas(), 'pointerup', x + 1, y + 1, { altKey: true });
    expect(E.notes[0]).toEqual(n1());
    expectRedoIntact(depth0);
  });

  it('a note dragged away and back to where it was gives its step back', async () => {
    editThenUndo();
    const depth0 = undoDepth();
    const { x, y, row } = noteBody();
    await fire(canvas(), 'pointerdown', x, y);
    await fire(canvas(), 'pointermove', x + 30, y + row.h);   // 3 beats later, on the next lane
    expect(E.notes[0]).toMatchObject({ start: 11, lane: 1 });
    await fire(canvas(), 'pointermove', x, y);
    await fire(canvas(), 'pointerup', x, y);
    expect(E.notes[0]).toEqual(n1());
    expectRedoIntact(depth0);
  });

  it('a real drag of a note is one step, and Ctrl+Z puts it back', async () => {
    const depth0 = undoDepth();
    const { x, y } = noteBody();
    useProject.setState({ dirty: false });
    await fire(canvas(), 'pointerdown', x, y);
    for (let dx = 5; dx <= 20; dx += 5) await fire(canvas(), 'pointermove', x + dx, y);
    await fire(canvas(), 'pointerup', x + 20, y);
    expect(E.notes[0]).toMatchObject({ start: 10, dur: 4, lane: 0 });
    expect(undoDepth()).toBe(depth0 + 1);
    expect(useProject.getState().dirty).toBe(true);
    act(() => { expect(undo()).toBe(true); });
    expect(E.notes[0]).toEqual(n1());
  });

  it('an edge trim is one step', async () => {
    const depth0 = undoDepth();
    const { y, g } = noteBody();
    const x = b2x(12, g) - 2;                                   // the right edge of n1
    expect(snHit(x, y, canvas())?.zone).toBe('right');
    await fire(canvas(), 'pointerdown', x, y);
    await fire(canvas(), 'pointermove', x + 20, y);
    await fire(canvas(), 'pointerup', x + 20, y);
    expect(E.notes[0]).toMatchObject({ start: 8, dur: 6 });
    expect(undoDepth()).toBe(depth0 + 1);
    act(() => { expect(undo()).toBe(true); });
    expect(E.notes[0]).toEqual(n1());
  });

  it('a click on a lane\'s row-resize grip takes no step; a drag on it is one', async () => {
    const grip = () => host.querySelector('.sn-lrsz')!;
    editThenUndo();
    const depth0 = undoDepth();
    await fire(grip(), 'pointerdown', 50, 100);
    await fire(grip(), 'pointerup', 50, 100);
    expect(E.lanes[0].h).toBeUndefined();
    // a double-click on a row already at its normal height: nothing to bring back
    await fire(grip(), 'dblclick', 50, 100);
    expect(E.lanes[0].h).toBeUndefined();
    expectRedoIntact(depth0);

    await fire(grip(), 'pointerdown', 50, 100);
    await fire(grip(), 'pointermove', 50, 110);
    await fire(grip(), 'pointermove', 50, 130);
    await fire(grip(), 'pointerup', 50, 130);
    expect(E.lanes[0].h).toBeGreaterThan(1);
    expect(undoDepth()).toBe(depth0 + 2);                       // the redo, and the resize
    act(() => { expect(undo()).toBe(true); });                 // (the grip reads its row's height from the render after it)
    expect(E.lanes[0].h).toBeUndefined();

    // dragged taller and back: the row is as it was, and so is the history
    const depth1 = undoDepth();
    await fire(grip(), 'pointerdown', 50, 100);
    await fire(grip(), 'pointermove', 50, 130);
    await fire(grip(), 'pointermove', 50, 100);
    await fire(grip(), 'pointerup', 50, 100);
    expect(E.lanes[0].h).toBeUndefined();
    expect(undoDepth()).toBe(depth1);
    expect(redoDepth()).toBe(1);
  });

  it('a Ctrl+Z under a held note takes the drag\'s step — the release never gives back an older one', async () => {
    editKept();
    const depth0 = undoDepth();
    const { x, y } = noteBody();
    await fire(canvas(), 'pointerdown', x, y);
    await fire(canvas(), 'pointermove', x + 20, y);
    expect(undoDepth()).toBe(depth0 + 1);
    act(() => { expect(undo()).toBe(true); });
    expect(E.notes[0]).toEqual(n1());
    await fire(canvas(), 'pointermove', x, y);
    await fire(canvas(), 'pointerup', x, y);
    expectOlderStepKept(depth0);
  });

  it('a Ctrl+Z under a held row grip: the same', async () => {
    const grip = () => host.querySelector('.sn-lrsz')!;
    editKept();
    const depth0 = undoDepth();
    await fire(grip(), 'pointerdown', 50, 100);
    await fire(grip(), 'pointermove', 50, 130);
    expect(undoDepth()).toBe(depth0 + 1);
    act(() => { expect(undo()).toBe(true); });
    expect(E.lanes[0].h).toBeUndefined();
    await fire(grip(), 'pointermove', 50, 100);
    await fire(grip(), 'pointerup', 50, 100);
    expectOlderStepKept(depth0);
  });
});

describe('TIMELINE: a click on a section handle takes no undo step', () => {
  const handle = () => host.querySelector('.tl-sechandle')!;
  const edge = () => E.A!.sections[1].start;

  beforeEach(async () => {
    setup([
      { start: 0, end: 10, name: 'A', e: 0.5, color: '#ff8a3d' },
      { start: 10, end: 20, name: 'B', e: 0.5, color: '#5b9bd5' },
    ]);
    // the section strip is 400 px wide: 20 px a second
    vi.spyOn(HTMLDivElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 20));
    await act(async () => root.render(<TimelinePanel />));
  });

  it('press and release on the handle: no step, the edge stays, Ctrl+Y still works', async () => {
    editThenUndo();
    const depth0 = undoDepth();
    await fire(handle(), 'pointerdown', 201, 5);                 // a pixel off the edge — the handle is 7 px wide
    await fire(handle(), 'pointerup', 201, 5);
    expect(edge()).toBe(10);
    expectRedoIntact(depth0);
  });

  it('a tremble does not move the edge; dragged away and back gives the step back', async () => {
    editThenUndo();
    const depth0 = undoDepth();
    await fire(handle(), 'pointerdown', 201, 5);
    await fire(handle(), 'pointermove', 202, 5);
    expect(edge()).toBe(10);
    await fire(handle(), 'pointermove', 241, 5);
    expect(edge()).toBe(12);
    await fire(handle(), 'pointermove', 201, 5);
    await fire(handle(), 'pointerup', 201, 5);
    expect(edge()).toBe(10);
    expect(undoDepth()).toBe(depth0);
    expect(redoDepth()).toBe(1);
    act(() => { expect(redo()).toBe(true); });
  });

  it('a real drag of the edge is one step, and Ctrl+Z puts it back', async () => {
    const depth0 = undoDepth();
    await fire(handle(), 'pointerdown', 200, 5);
    for (let x = 210; x <= 260; x += 10) await fire(handle(), 'pointermove', x, 5);
    await fire(handle(), 'pointerup', 260, 5);
    expect(edge()).toBe(13);
    expect(E.A!.sections[0].end).toBe(13);
    expect(undoDepth()).toBe(depth0 + 1);
    act(() => { expect(undo()).toBe(true); });
    expect(edge()).toBe(10);
    expect(E.A!.sections[0].end).toBe(10);
  });

  it('a Ctrl+Z under a held handle takes the drag\'s step — the release never gives back an older one', async () => {
    editKept();
    const depth0 = undoDepth();
    await fire(handle(), 'pointerdown', 200, 5);
    await fire(handle(), 'pointermove', 240, 5);
    expect(edge()).toBe(12);
    expect(undoDepth()).toBe(depth0 + 1);
    act(() => { expect(undo()).toBe(true); });
    expect(edge()).toBe(10);
    await fire(handle(), 'pointermove', 200, 5);
    await fire(handle(), 'pointerup', 200, 5);
    expectOlderStepKept(depth0);
  });

  it('a Ctrl+Z under a held handle and then another edit (M adds a cue): the release gives back neither — the cue keeps its step', async () => {
    editKept();
    const depth0 = undoDepth();
    await fire(handle(), 'pointerdown', 200, 5);
    await fire(handle(), 'pointermove', 240, 5);
    act(() => { expect(undo()).toBe(true); });                      // the drag's step, under the held handle
    act(() => { addCue(5); });                                       // what M does: a new step (addCue takes it) at the same depth
    expect(undoDepth()).toBe(depth0 + 1);
    await fire(handle(), 'pointermove', 200, 5);
    await fire(handle(), 'pointerup', 200, 5);
    expect(undoDepth()).toBe(depth0 + 1);                            // the cue's step is still there
    expect(E.cues).toHaveLength(1);
    act(() => { expect(undo()).toBe(true); });
    expect(E.cues).toHaveLength(0);
    expect(E.notes.map((n) => n.id)).toEqual(['n1', 'n2']);           // and only the cue went
  });
});

describe('the INTERPOLATION menu of the shape editor takes a step only when it changes a note', () => {
  beforeEach(() => { setup([]); });
  const pick = async (name: string) => {
    const item = [...host.querySelectorAll('.menu .item')].find((i) => (i.textContent ?? '').includes(name))!;
    await act(async () => { (item as HTMLElement).click(); });
  };

  it('an unbaked note: the pick changes nothing — no step, and Ctrl+Y still works', async () => {
    editThenUndo();
    const depth0 = undoDepth();
    useApp.setState({ snSel: 'n1', selLane: 'NOTE', edMenu: { x: 10, y: 10, i: 0 } });
    await act(async () => root.render(<InterpMenu />));
    await pick('Linear');
    expectRedoIntact(depth0);
  });

  it('a baked note: picking the mode it already has is no step; another mode is one', async () => {
    const note = E.notes[0] as { kf?: unknown };
    note.kf = [[0, 0, 'smooth'], [1, 1]];
    editThenUndo();
    const depth0 = undoDepth();
    useApp.setState({ snSel: 'n1', selLane: 'NOTE', edMenu: { x: 10, y: 10, i: 0 } });
    await act(async () => root.render(<InterpMenu />));
    await pick('Bezier');                                            // (smooth is shown as Bezier)
    expect(undoDepth()).toBe(depth0);
    expect(redoDepth()).toBe(1);
    useApp.setState({ edMenu: { x: 10, y: 10, i: 0 } });
    await act(async () => root.render(<InterpMenu />));
    await pick('Linear');
    expect(undoDepth()).toBe(depth0 + 1);
    expect((E.notes[0] as { kf: [number, number, string?][] }).kf[0][2]).toBe('linear');
  });
});
