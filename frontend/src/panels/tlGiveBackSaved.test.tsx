/**
 * 0.24.0 — a TIMELINE section edge dragged back where it began marks the project unsaved when a save came in under the
 * hand and its own step can no longer be given back (a MIDI pad note or an MCP edit took a step on top of it).
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TimelinePanel } from './Timeline';
import { E, allSongData, setActiveSong, setNotes, songDataFor } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { useTempo } from '@/engine/tempo';
import { bumpNotes, clearHistory, pushUndo, refreshNotesView } from '@/engine/notes';
import { AUTOSAVE_MS, createProject, flushAutosave, useProject } from '@/engine/project';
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
    sections: [{ start: 0, end: 10, name: 'A', e: 0.5, color: '#ff8a3d' }, { start: 10, end: 20, name: 'B', e: 0.5, color: '#5b9bd5' }], bassNotes: [],
  } as Analysis;
  setActiveSong(SONG);
  E.lanes = [{ name: 'Notes', color: '#ff4d8f' }, { name: 'Two', color: '#5b9bd5' }]; E.snOff = 0; E.snZoom = 1; E.snSolo = null; E.snRowPx = 0; E.snScrollY = 0;
  setNotes([{ id: 'n1', lane: 0, start: 8, dur: 4, label: 'n1', velocity: 0.8, curve: 'hold' }]);
  usePrefs.setState((s) => ({ snSnap: true, snGrid: 0.5, editorVisibility: { ...s.editorVisibility, notes: { ...s.editorVisibility.notes, tempo: false } }, rev: s.rev + 1 }));
  useTempo.setState({ open: false, requestedTime: undefined });
  useTransport.setState({ playing: false, dur: 20 }); useUiScale.setState({ pct: 100 });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => { vi.spyOn(HTMLDivElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 20)); root.render(<TimelinePanel />); });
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

async function fileSections() {
  const t = await fs().readText(path);
  const m = t.match(/"name":"B"[^}]*|[^{]*"name":"B"/g);
  return m?.join(' | ') ?? `(no section B in the file) ${t.length}`;
}
describe('a TIMELINE section edge given back under another step, after a save under the hand', () => {
  it('the edge dragged back and let go: the file never keeps the passing edge while the project reads saved', async () => {
    vi.useFakeTimers();
    const handle = host.querySelector('.tl-sechandle')!;
    await fire(handle, 'pointerdown', 201, 5);
    await fire(handle, 'pointermove', 202, 5);
    await fire(handle, 'pointermove', 241, 5);
    expect(E.A!.sections[1].start).toBe(12);
    act(() => { pushUndo(); E.notes.push({ id: 'pad1', lane: 1, start: 30, dur: 2, label: 'pad', velocity: 0.8, curve: 'pluck' }); bumpNotes(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_MS * 2); });
    await fire(handle, 'pointermove', 201, 5);
    await fire(handle, 'pointerup', 201, 5);
    expect(E.A!.sections[1].start).toBe(10);
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_MS * 3); });
    const file = await fileSections();
    expect(file, 'the autosave wrote the edge where it is').not.toMatch(/"start":12/);
    expect(useProject.getState().dirty).toBe(false);
  });
});
