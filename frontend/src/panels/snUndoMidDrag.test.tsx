/**
 * 0.64.0 — Ctrl+Z while a SIGNAL NOTES gesture is held. The undo takes the gesture's own step and puts the note (or the
 * lane row's height) back, and the gesture is over: the pointer went on writing, and what it left had no step to undo.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SignalNotesPanel } from './SignalNotes';
import { editUndo } from '@/shell/editCommands';
import { E, allSongData, setActiveSong, setNotes, songDataFor } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { b2x, snGeom, snRow } from '@/engine/drawNotes';
import { bumpNotes, clearHistory, pushUndo, refreshNotesView, undoDepth } from '@/engine/notes';
import { scrubEnd, useTransport } from '@/engine/clock';
import { useUiScale } from '@/shell/uiScale';
import { MemoryFileStore } from '@/persist/fsMemory';
import { setFileStore } from '@/persist/fs';

let host: HTMLDivElement;
let root: Root;
const SONG = 'undo-mid-drag';
const fire = async (el: Element, type: string, x: number, y: number) => act(async () => {
  el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }));
});

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 510, 200));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  setFileStore(new MemoryFileStore());
  const P = HTMLElement.prototype as unknown as Record<string, unknown>;
  if (!P.setPointerCapture) P.setPointerCapture = () => {};
  clearHistory();
  allSongData().clear(); useApp.setState({ songs: [], activeSong: 0, ntMenu: null, snSel: null, ready: true });
  useApp.getState().addSong({ id: SONG, name: 'Low Tide', dur: 20, bpm: 120, nEv: 0, source: '' });
  const curve = new Float32Array(600).fill(0.5);
  songDataFor(SONG).analysis = {
    dur: 20, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 40, beats: [0], downbeats: [0],
    C: { full: curve, low: curve, bass: curve, mid: curve, high: curve, pitch: curve, energy: curve, brightness: curve, vocal: curve, density: curve },
    flux: curve, wpk: curve, pitchData: curve, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [],
    sections: [{ start: 0, end: 20, name: 'Section', e: 0.5, color: '#ff8a3d' }], bassNotes: [],
  } as Analysis;
  setActiveSong(SONG);
  E.lanes = [{ name: 'Notes', color: '#ff4d8f' }, { name: 'Two', color: '#5b9bd5' }]; E.snOff = 0; E.snZoom = 1; E.snSolo = null; E.snRowPx = 0; E.snScrollY = 0;
  setNotes([{ id: 'n1', lane: 0, start: 8, dur: 4, label: 'n1', velocity: 0.8, curve: 'hold' }]);
  usePrefs.setState((s) => ({ snSnap: true, snGrid: 0.5, editorVisibility: { ...s.editorVisibility, notes: { ...s.editorVisibility.notes, tempo: false } }, rev: s.rev + 1 }));
  useTransport.setState({ playing: false, dur: 20 }); useUiScale.setState({ pct: 100 });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<SignalNotesPanel />));
  await act(async () => refreshNotesView());
});
afterEach(async () => {
  scrubEnd();
  await act(async () => root.unmount());
  host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals();
  clearHistory();
});

const note = () => E.notes.find((n) => n.id === 'n1')!;
const place = () => {
  const canvas = host.querySelector('canvas')!;
  const g = snGeom(canvas)!; const row = snRow(0, g)!;
  return { canvas, x: b2x(10, g), y: row.top + row.h / 2 };
};

describe('Ctrl+Z while a SIGNAL NOTES gesture is held', () => {
  it('a note drag: the note stays where the undo put it, and the next drag is a new one', async () => {
    const { canvas, x, y } = place();
    await fire(canvas, 'pointerdown', x, y);
    await fire(canvas, 'pointermove', x + 30, y);
    expect(note().start).toBe(11);
    await act(async () => { editUndo(); });
    expect(note().start).toBe(8);
    await fire(canvas, 'pointermove', x + 60, y);
    expect(note().start).toBe(8);
    await fire(canvas, 'pointerup', x + 60, y);
    expect(note().start).toBe(8);
    expect(undoDepth()).toBe(0);
    await fire(canvas, 'pointerdown', x, y);
    await fire(canvas, 'pointermove', x + 30, y);
    await fire(canvas, 'pointerup', x + 30, y);
    expect(note().start).toBe(11);
    expect(undoDepth()).toBe(1);
  });

  it('a note recorded from a MIDI pad under the hand: Ctrl+Z takes the pad note, and the drag goes on', async () => {
    const { canvas, x, y } = place();
    await fire(canvas, 'pointerdown', x, y);
    await fire(canvas, 'pointermove', x + 30, y);
    act(() => { pushUndo(); E.notes.push({ id: 'pad1', lane: 1, start: 30, dur: 2, label: 'pad', velocity: 0.8, curve: 'pluck' }); bumpNotes(); });
    await act(async () => { editUndo(); });
    expect(E.notes.map((n) => n.id)).toEqual(['n1']);
    await fire(canvas, 'pointermove', x + 60, y);
    await fire(canvas, 'pointerup', x + 60, y);
    expect(note().start).toBe(14);
    expect(undoDepth()).toBe(1);
  });

  it('a lane row grip: the row keeps the height the undo gave it', async () => {
    const grip = host.querySelector('.sn-lrsz')!;
    await fire(grip, 'pointerdown', 50, 100);
    await fire(grip, 'pointermove', 50, 140);
    expect(E.lanes[0].h).toBeGreaterThan(1);
    await act(async () => { editUndo(); });
    const back = E.lanes[0].h;
    await fire(grip, 'pointermove', 50, 160);
    await fire(grip, 'pointerup', 50, 160);
    expect(E.lanes[0].h).toBe(back);
    expect(undoDepth()).toBe(0);
  });
});
