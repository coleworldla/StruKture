/**
 * 0.24.0 — a SIGNAL NOTES gesture let go where it began marks the project unsaved when a save came in under the hand and
 * its own step can no longer be given back (a MIDI pad note or an MCP edit took a step on top of it). The note drag and
 * the lane row grip give their step back by identity; a step on top kept it, the notes went back, and nothing marked the
 * project — it read as saved while the file held the note (or the row height) where the hand had passed.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SignalNotesPanel } from './SignalNotes';
import { E, allSongData, setActiveSong, setNotes, songDataFor } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { useTempo } from '@/engine/tempo';
import { b2x, snGeom, snRow } from '@/engine/drawNotes';
import { bumpNotes, clearHistory, pushUndo, refreshNotesView, undoDepth } from '@/engine/notes';
import { AUTOSAVE_MS, createProject, flushAutosave, useProject, type ProjectFile } from '@/engine/project';
import { scrubEnd, useTransport } from '@/engine/clock';
import { useUiScale } from '@/shell/uiScale';
import { MemoryFileStore } from '@/persist/fsMemory';
import { fs, setFileStore } from '@/persist/fs';
import { useSettings, defaultSettings } from '@/settings/settings';
import { useLibrary } from '@/engine/libraryStore';

let host: HTMLDivElement;
let root: Root;
let path = '';
const SONG = 'rev-sn';
const fire = async (el: Element, type: string, x: number, y: number) => act(async () => {
  el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }));
});
async function fileNotes() {
  const f = JSON.parse(await fs().readText(path)) as ProjectFile & { strukture: { notes?: unknown } };
  return JSON.stringify(f).match(/"id":"n1"[^}]*/)?.[0];
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 510, 200));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  setFileStore(new MemoryFileStore());
  const P = HTMLElement.prototype as unknown as Record<string, unknown>;
  if (!P.setPointerCapture) P.setPointerCapture = () => {};
  if (!P.releasePointerCapture) P.releasePointerCapture = () => {};
  if (!P.hasPointerCapture) P.hasPointerCapture = () => false;
  usePrefs.setState({ home: '/Users/test/Documents/StruKture', recent: [], lastProject: '' });
  useLibrary.setState({ entries: [], scannedAt: 0 });
  useProject.setState({ path: '', name: '', dirty: false, started: false, loading: false });
  useSettings.getState().replace(defaultSettings());
  clearHistory();
  allSongData().clear(); useApp.setState({ songs: [], activeSong: 0, ntMenu: null, snSel: null, ready: true });
  const r = await createProject('Show');
  path = r.path!;
  useApp.getState().addSong({ id: SONG, name: 'Click', dur: 20, bpm: 120, nEv: 0, source: 'x.wav' });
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
  useTempo.setState({ open: false, requestedTime: undefined });
  useTransport.setState({ playing: false, dur: 20 }); useUiScale.setState({ pct: 100 });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<SignalNotesPanel />));
  await act(async () => refreshNotesView());
  await act(async () => { await flushAutosave(); });
  expect(useProject.getState().dirty).toBe(false);
});
afterEach(async () => {
  vi.useRealTimers();
  scrubEnd();
  await act(async () => root.unmount());
  host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals();
  clearHistory();
});

describe('a SIGNAL NOTES gesture given back under another step, after a save under the hand', () => {
  it('a note dragged back and let go: the project reads unsaved and the next autosave writes the note where it is', async () => {
    vi.useFakeTimers();
    const canvas = host.querySelector('canvas')!;
    const g = snGeom(canvas)!; const row = snRow(0, g)!;
    const x = b2x(10, g), y = row.top + row.h / 2;
    await fire(canvas, 'pointerdown', x, y);
    await fire(canvas, 'pointermove', x + 30, y);
    expect(E.notes[0].start).toBe(11);
    act(() => { pushUndo(); E.notes.push({ id: 'pad1', lane: 1, start: 30, dur: 2, label: 'pad', velocity: 0.8, curve: 'pluck' }); bumpNotes(); });
    expect(undoDepth()).toBe(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_MS * 2); });
    await fire(canvas, 'pointermove', x, y);
    await fire(canvas, 'pointerup', x, y);
    expect(E.notes[0].start).toBe(8);
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_MS * 3); });
    const file = await fileNotes();
    expect(file, 'the autosave wrote the note where it is').toMatch(/"start":8/);
    expect(useProject.getState().dirty).toBe(false);
  });
});

describe('a SIGNAL NOTES row grip given back under another step, after a save under the hand', () => {
  it('the row dragged back and let go: the project reads unsaved and the next autosave writes the row as it is', async () => {
    vi.useFakeTimers();
    const grip = host.querySelector('.sn-lrsz')!;
    const fileLanes = async () => JSON.stringify(JSON.parse(await fs().readText(path)), null, 0).match(/"lanes":\[[^\]]*\]/)?.[0];
    await fire(grip, 'pointerdown', 50, 100);
    await fire(grip, 'pointermove', 50, 140);
    act(() => { pushUndo(); E.notes.push({ id: 'pad1', lane: 1, start: 30, dur: 2, label: 'pad', velocity: 0.8, curve: 'pluck' }); bumpNotes(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_MS * 2); });
    await fire(grip, 'pointermove', 50, 100);
    await fire(grip, 'pointerup', 50, 100);
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_MS * 3); });
    const file = await fileLanes();
    expect(E.lanes[0].h).toBeUndefined();
    expect(file, 'the autosave wrote the row as it is').not.toMatch(/"h":/);
    expect(useProject.getState().dirty).toBe(false);
  });
});
