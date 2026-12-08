/**
 * 0.24.0 — a step given back after a save leaves the project unsaved. A gesture or a key run takes its undo step as it
 * begins and, let go (or come back) where it began, gives that step back: nothing was done. But a save in between —
 * the 2 s autosave firing under a held drag or a held BEND slider, Ctrl+S in the middle of an arrow run or a Ctrl+↑
 * burst — wrote the place the hand was only passing through, and the give-back put the keys back without marking
 * anything: the project read as saved while the file held keys Cole never kept (key 12 stacked on its neighbour at 18,
 * a bend taken back), and nothing rewrote it until the next edit.
 * A give-back now marks the project unsaved when a save happened after its step was taken, so the autosave writes the
 * keys as they are on screen. And the autosave no longer writes under a held gesture at all (project.ts waits for the
 * hand to let go): the drag and the BEND slider below check the file never holds the passing place, and matches the
 * screen once let go; the arrow run and the Ctrl+↑ burst, whose Ctrl+S between presses is no held gesture, check the
 * give-back's unsaved mark.
 *
 * A project in the in-memory file store, one 60-beat song (120 BPM, 30 s) on a 400 × 216 canvas, GRID 1 and SNAP on;
 * the lane DIMMER is [6, .2] [12, .8] [18, .4] [24, .6].
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { useKeyboard } from './useKeyboard';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { allSongData, E, setActiveSong, setNotes, songDataFor, type KfPoint } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfB2x, kfGeom, kfUi, selectKey, type KfPlacedRow } from '@/engine/drawKf';
import { bumpKeyframes, refreshKeyframes } from '@/engine/keyframes';
import { bumpNotes, clearHistory, pushUndo, undoDepth } from '@/engine/notes';
import { AUTOSAVE_MS, createProject, flushAutosave, saveProject, useProject, type ProjectFile } from '@/engine/project';
import { fs, setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { useSettings, defaultSettings } from '@/settings/settings';
import { useLibrary } from '@/engine/libraryStore';
import { isScrubbing, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';

const rect = { left: 0, top: 0, width: 400, height: 216, right: 400, bottom: 216, x: 0, y: 0, toJSON: () => ({}) };
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let canvas: HTMLCanvasElement;
let path = '';
const SONG = 'song_givebacksav';

function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [{ start: 0, end: 30, name: 'Verse', color: '#abcdef', e: 0.5 }] } as Analysis;
}
function Harness() { useKeyboard(); return <div data-panel-key="keyframes"><KeyframesPanel /></div>; }
function fire(el: Element, type: string, x: number, y: number, init: MouseEventInit = {}) {
  act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: Math.round(x), clientY: Math.round(y), button: 0, ...init })); });
}
const keydown = (key: string, init: KeyboardEventInit = {}) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
function press(key: string, init: KeyboardEventInit = {}) { act(() => { keydown(key, init); }); }
const dim = () => E.kfTracks[0];
const screenKeys = () => dim().keys.map((k) => k[0]);
function laneRow(id: string): KfPlacedRow { return kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === id)!; }
const X = (b: number) => kfB2x(b, kfGeom(canvas)!);
const Y = (id: string, v: number) => { const row = laneRow(id); return row.top + 6 + (1 - v) * (row.h - 12); };
/** DIMMER's keys as the .struk on disk holds them. */
async function fileTrack(): Promise<KfPoint[]> {
  const f = JSON.parse(await fs().readText(path)) as ProjectFile;
  return f.strukture.keyframeTracks.find((t) => t.songId === SONG && t.id === 'dim')?.keys ?? [];
}
/** DIMMER's beats as the .struk on disk holds them. */
async function fileKeys(): Promise<number[]> {
  return (await fileTrack()).map((k) => k[0]);
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  setFileStore(new MemoryFileStore());
  usePrefs.setState({ home: '/Users/test/Documents/StruKture', recent: [], lastProject: '' });
  useLibrary.setState({ entries: [], scannedAt: 0 });
  useProject.setState({ path: '', name: '', dirty: false, started: false, loading: false });
  useSettings.getState().replace(defaultSettings());
  useApp.setState({ songs: [], activeSong: 0 });
  allSongData().clear();
  clearHistory();
  const r = await createProject('Show');
  path = r.path!;
  useApp.getState().addSong({ name: 'One', dur: 30, bpm: 120, nEv: 0, source: 'x.wav', id: SONG });
  songDataFor(SONG).analysis = analysis();
  songDataFor(SONG).kfTracks = [{ id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[6, 0.2, 'linear'], [12, 0.8, 'linear'], [18, 0.4, 'linear'], [24, 0.6, 'linear']] as KfPoint[] }];
  setActiveSong(SONG);
  E.paramGroups = []; songDataFor(SONG).paramGroups = E.paramGroups;
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfSelAuto: false, kfMenu: null, snSel: null, edMenu: null, kfDraw: false, settingsOpen: false });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  setKfPrefs({ kfGrid: '1' });
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<Harness />); });
  act(() => { refreshKeyframes(); });
  canvas = host.querySelector('canvas')!;
  // KEYFRAMES in front
  act(() => { host!.querySelector('[data-panel-key="keyframes"]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
  await act(async () => { await flushAutosave(); });
  expect(useProject.getState().dirty).toBe(false);
  expect(await fileKeys()).toEqual([6, 12, 18, 24]);
});
afterEach(() => {
  vi.useRealTimers();
  if (isScrubbing()) scrubEnd();
  pause();
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('a key drag held across the autosave', () => {
  /** An edit (the autosave is armed), then key 12 pressed and dragged 6 beats, onto its neighbour at 18, and held there past the autosave. */
  async function dragHeldPastTheAutosave() {
    vi.useFakeTimers();
    act(() => { dim().keys[3][1] = 0.7; bumpKeyframes(); });
    expect(useProject.getState().dirty).toBe(true);
    fire(canvas, 'pointerdown', X(12), Y('dim', 0.8));
    fire(canvas, 'pointermove', X(12) + 40, Y('dim', 0.8));
    expect(screenKeys()).toEqual([6, 18, 18, 24]);
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_MS + 100); });
    expect(await fileKeys()).toEqual([6, 12, 18, 24]);              // the autosave waits for the hand: never the passing place
    expect(useProject.getState().dirty).toBe(true);
  }

  it('released where it began: the project still reads unsaved, and 2 s later the file holds the keys on screen', async () => {
    await dragHeldPastTheAutosave();
    const depth = undoDepth();
    fire(canvas, 'pointermove', X(12), Y('dim', 0.8));
    fire(canvas, 'pointerup', X(12), Y('dim', 0.8));
    expect(screenKeys()).toEqual([6, 12, 18, 24]);
    expect(undoDepth()).toBe(depth - 1);                             // the drag gave its own step back
    expect(useProject.getState().dirty).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_MS + 100); });
    expect(await fileKeys()).toEqual(screenKeys());
    expect(useProject.getState().dirty).toBe(false);
  });

  it('taken back by Ctrl+Z: the project still reads unsaved, and 2 s later the file holds the keys on screen', async () => {
    await dragHeldPastTheAutosave();
    press('z', { ctrlKey: true });
    expect(screenKeys()).toEqual([6, 12, 18, 24]);
    expect(useProject.getState().dirty).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_MS + 100); });
    expect(await fileKeys()).toEqual(screenKeys());
    expect(useProject.getState().dirty).toBe(false);
  });
});

// 0.24.0 prerelease (S3): a step another action pushes on top of a held drag's own — a MIDI pad note (engine/midi.ts
// takes one at note-on) or an MCP edit — keeps the drag from giving its step back by identity. The keys went back all
// the same, but nothing marked the project unsaved: a save made under the hand the ways the held autosave does not
// wait for (an MCP save, the quit flush) left the file holding the passing place while the project read as saved
describe('a step pushed over a held drag, and a save under the hand', () => {
  /** Key 12 dragged onto 18; a pad note on top of the drag step; then a save the way an MCP save makes it (saveProject). */
  async function padNoteAndSaveUnderTheDrag() {
    vi.useFakeTimers();
    fire(canvas, 'pointerdown', X(12), Y('dim', 0.8));
    fire(canvas, 'pointermove', X(12) + 40, Y('dim', 0.8));
    expect(screenKeys()).toEqual([6, 18, 18, 24]);
    act(() => { pushUndo(); E.notes.push({ id: 'pad1', lane: 0, start: 40, dur: 2, label: 'pad', velocity: 0.8, curve: 'pluck' }); bumpNotes(); });
    expect(undoDepth()).toBe(2);                                     // the drag step, the note step on top of it
    await act(async () => { await saveProject(); });
    expect(await fileKeys()).toEqual([6, 18, 18, 24]);
    expect(useProject.getState().dirty).toBe(false);
  }

  it('H16 — let go where it began: the keys go back, the drag step stays under the note, the project reads unsaved and the autosave writes the screen', async () => {
    await padNoteAndSaveUnderTheDrag();
    fire(canvas, 'pointermove', X(12), Y('dim', 0.8));
    fire(canvas, 'pointerup', X(12), Y('dim', 0.8));
    expect(screenKeys()).toEqual([6, 12, 18, 24]);
    expect(undoDepth()).toBe(2);                                     // (the note step on top: the drag step cannot go)
    expect(useProject.getState().dirty).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_MS + 100); });
    expect(await fileKeys()).toEqual(screenKeys());
    expect(useProject.getState().dirty).toBe(false);
  });

  it('H16b — taken back by Ctrl+Z mid-drag: the keys go back, the note stays, the project reads unsaved and the autosave writes the screen', async () => {
    await padNoteAndSaveUnderTheDrag();
    press('z', { ctrlKey: true });
    expect(screenKeys()).toEqual([6, 12, 18, 24]);
    expect(E.notes.map((n) => n.id)).toContain('pad1');                // (the undo was the gesture, nothing older)
    expect(useProject.getState().dirty).toBe(true);
    fire(canvas, 'pointerup', X(12) + 40, Y('dim', 0.8));
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_MS + 100); });
    expect(await fileKeys()).toEqual(screenKeys());
    expect(useProject.getState().dirty).toBe(false);
  });

  it('a lane resize the same way: a pad note over its step, a save under the grip, let go where it began — the project reads unsaved and the autosave writes the height on screen', async () => {
    vi.useFakeTimers();
    const fileH = async () => (JSON.parse(await fs().readText(path)) as ProjectFile).strukture.keyframeTracks.find((t) => t.songId === SONG && t.id === 'dim')?.h;
    // (a second lane: a lane alone has no other row to take its height from)
    act(() => { E.kfTracks.push({ id: 'hue', name: 'Hue', addr: '/hue', color: '#7dd8ff', smooth: false, keys: [[6, 0.5, 'linear'], [40, 0.1, 'linear']] as KfPoint[] }); refreshKeyframes(); });
    const grip = host!.querySelector<HTMLElement>('[data-kf-lane="dim"] .kf-lrsz')!;
    fire(grip, 'pointerdown', 5, 110);
    fire(grip, 'pointermove', 5, 160);
    const passing = dim().h;
    expect(passing).toBeGreaterThan(1);
    act(() => { pushUndo(); E.notes.push({ id: 'pad1', lane: 0, start: 40, dur: 2, label: 'pad', velocity: 0.8, curve: 'pluck' }); bumpNotes(); });
    await act(async () => { await saveProject(); });
    expect(await fileH()).toBe(passing);
    fire(grip, 'pointermove', 5, 110);
    fire(grip, 'pointerup', 5, 110);
    expect(dim().h).toBeUndefined();
    expect(useProject.getState().dirty).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_MS + 100); });
    expect(await fileH()).toBeUndefined();
    expect(useProject.getState().dirty).toBe(false);
  });

  it('with no save under the hand the release marks nothing of its own: the note alone left the project unsaved', async () => {
    vi.useFakeTimers();
    fire(canvas, 'pointerdown', X(12), Y('dim', 0.8));
    fire(canvas, 'pointermove', X(12) + 40, Y('dim', 0.8));
    act(() => { pushUndo(); E.notes.push({ id: 'pad1', lane: 0, start: 40, dur: 2, label: 'pad', velocity: 0.8, curve: 'pluck' }); bumpNotes(); });
    fire(canvas, 'pointermove', X(12), Y('dim', 0.8));
    fire(canvas, 'pointerup', X(12), Y('dim', 0.8));
    expect(screenKeys()).toEqual([6, 12, 18, 24]);
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_MS + 100); });
    expect(await fileKeys()).toEqual([6, 12, 18, 24]);
    expect(useProject.getState().dirty).toBe(false);
  });
});

describe('the BEND slider held across the autosave', () => {
  const inspectorSlider = () => document.querySelector<HTMLInputElement>('.kf-insp .kf-insp-bend')!;
  const setValue = (input: HTMLInputElement, pct: number) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, String(pct));
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };

  it('bent out, the autosave, back to straight and let go: the file never holds the bend while the project reads saved', async () => {
    vi.useFakeTimers();
    act(() => { dim().keys[3][1] = 0.7; bumpKeyframes(); });            // an edit: the autosave in 2 s
    act(() => { selectKey(dim(), dim().keys[1]); });
    const before = JSON.stringify(dim().keys);
    const s = inspectorSlider();
    expect(s).toBeTruthy();
    act(() => { s.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true })); });
    act(() => { setValue(s, 50); });
    expect(dim().keys[1][2]).toMatch(/^bend:/);
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_MS + 100); });
    expect((await fileTrack())[1][2]).toBe('linear');               // the autosave waits for the thumb: never the bend under it
    expect(useProject.getState().dirty).toBe(true);
    act(() => { setValue(s, 0); });
    act(() => { s.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, cancelable: true })); });
    expect(JSON.stringify(dim().keys)).toBe(before);
    const file = JSON.stringify(await fileTrack());
    expect(useProject.getState().dirty || file === JSON.stringify(dim().keys), `reads as saved while the file holds ${file}`).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_MS + 100); });
    expect(JSON.stringify(await fileTrack())).toBe(JSON.stringify(dim().keys));
    expect(useProject.getState().dirty).toBe(false);
  });
});

describe('a Ctrl+↑ burst with a Ctrl+S in the middle', () => {
  it('Ctrl+↑ , Ctrl+S, Ctrl+↓ back to straight: the file never holds the bend while the project reads saved', async () => {
    act(() => { selectKey(dim(), dim().keys[1]); });
    const before = JSON.stringify(dim().keys);
    press('ArrowUp', { ctrlKey: true });
    expect(dim().keys[1][2]).toMatch(/^bend:/);
    await act(async () => { keydown('s', { ctrlKey: true }); await new Promise((r) => setTimeout(r, 0)); });
    press('ArrowDown', { ctrlKey: true });
    expect(JSON.stringify(dim().keys)).toBe(before);
    const file = JSON.stringify(await fileTrack());
    expect(useProject.getState().dirty || file === JSON.stringify(dim().keys), `reads as saved while the file holds ${file}`).toBe(true);
    await act(async () => { await flushAutosave(); });
    expect(JSON.stringify(await fileTrack())).toBe(JSON.stringify(dim().keys));
  });
});

describe('an arrow run with a Ctrl+S in the middle', () => {
  it('→ , Ctrl+S, ← back where it began: the project reads unsaved, and the next save writes the keys on screen', async () => {
    fire(canvas, 'pointerdown', X(12), Y('dim', 0.8)); fire(canvas, 'pointerup', X(12), Y('dim', 0.8));
    expect(kfUi.keySel?.key).toBe(dim().keys[1]);
    const depth = undoDepth();
    press('ArrowRight');
    expect(screenKeys()).toEqual([6, 13, 18, 24]);
    expect(useProject.getState().dirty).toBe(true);
    await act(async () => { keydown('s', { ctrlKey: true }); await new Promise((r) => setTimeout(r, 0)); });
    expect(await fileKeys()).toEqual([6, 13, 18, 24]);
    expect(useProject.getState().dirty).toBe(false);
    press('ArrowLeft');                                              // (the same run: its step is given back)
    expect(screenKeys()).toEqual([6, 12, 18, 24]);
    expect(undoDepth()).toBe(depth);
    expect(useProject.getState().dirty).toBe(true);
    await act(async () => { await flushAutosave(); });
    expect(await fileKeys()).toEqual(screenKeys());
    expect(useProject.getState().dirty).toBe(false);
  });
});

describe('the BEND slider given back under another step, after a save under the thumb', () => {
  const inspectorSlider = () => document.querySelector<HTMLInputElement>('.kf-insp .kf-insp-bend')!;
  const setValue = (input: HTMLInputElement, pct: number) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, String(pct));
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  it('a pad note over its step, a save, the thumb back where it began: the project reads unsaved and the autosave writes the screen', async () => {
    vi.useFakeTimers();
    act(() => { selectKey(dim(), dim().keys[1]); });
    const before = JSON.stringify(dim().keys);
    const s = inspectorSlider();
    act(() => { s.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true })); });
    act(() => { setValue(s, 50); });
    expect(dim().keys[1][2]).toMatch(/^bend:/);
    act(() => { pushUndo(); E.notes.push({ id: 'pad1', lane: 0, start: 40, dur: 2, label: 'pad', velocity: 0.8, curve: 'pluck' }); bumpNotes(); });
    expect(undoDepth()).toBe(2);
    await act(async () => { await saveProject(); });
    expect((await fileTrack())[1][2]).toMatch(/^bend:/);            // the save wrote the bend under the thumb
    expect(useProject.getState().dirty).toBe(false);
    act(() => { setValue(s, 0); });
    act(() => { s.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, cancelable: true })); });
    const screen = JSON.stringify(dim().keys);
    expect(screen).toBe(before);
    expect(useProject.getState().dirty).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_MS * 3); });
    const file2 = JSON.stringify(await fileTrack());
    expect(file2).toBe(screen);
    expect(useProject.getState().dirty).toBe(false);
  });
});
