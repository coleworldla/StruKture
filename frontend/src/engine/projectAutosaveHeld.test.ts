/**
 * 0.24.0 — the autosave waits for a held KEYFRAMES gesture (kfView.kfGestureHeld: a key drag, a marquee, a DRAW stroke, a
 * bend, a box stretch, a lane resize, the BEND slider's thumb). A gesture writes into the keys as the hand moves and marks
 * nothing unsaved until it lets go — let go where it began, or taken back by Ctrl+Z, it gives its step back with no unsaved
 * mark at all. So an edit and then a drag held past the 2 s wrote the place the hand was passing through (key 12 stacked
 * on its neighbour at 18) and marked the project saved; the drag let go where it began, the app read as saved while the
 * file kept keys nobody kept, and closing it asked nothing. Ctrl+S under a held gesture was refused for that reason — the
 * timer was not. Now the timer looks again every AUTOSAVE_HELD_POLL_MS and writes once the pointer lets go, when the
 * project is still dirty; flushAutosave (quit) still writes what is dirty, and nothing when nothing is.
 *
 * A project in the in-memory file store with one 60-beat song (120 BPM) on a 400 px canvas; DIMMER is [6, 12, 18, 24].
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { useKeyboard } from '@/shell/useKeyboard';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { allSongData, E, setActiveSong, setNotes, songDataFor, type KfPoint } from './state';
import type { Analysis } from './analysis';
import { kfB2x, kfGeom, kfUi, selectKey, type KfPlacedRow } from './drawKf';
import { kfGestureHeld } from './kfView';
import { bumpKeyframes, refreshKeyframes } from './keyframes';
import { clearHistory, undoDepth } from './notes';
import { AUTOSAVE_HELD_POLL_MS, AUTOSAVE_MS, createProject, flushAutosave, useProject, type ProjectFile } from './project';
import { fs, setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { useSettings, defaultSettings } from '@/settings/settings';
import { restoreFromLibrary, SONG_RECORD_HELD_POLL_MS, songEntry, useLibrary } from './libraryStore';
import { SONG_RECORD_FILE } from './library';
import { isScrubbing, pause, scrubEnd, seekTo, useTransport } from './clock';

const rect = { left: 0, top: 0, width: 400, height: 216, right: 400, bottom: 216, x: 0, y: 0, toJSON: () => ({}) };
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let canvas: HTMLCanvasElement;
let store: MemoryFileStore;
let path = '';
const SONG = 'song_aaaaaaaaaaaa';

function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [{ start: 0, end: 30, name: 'Verse', color: '#abcdef', e: 0.5 }] } as Analysis;
}
function Harness() {
  useKeyboard();
  return createElement('div', { 'data-panel-key': 'keyframes' }, createElement(KeyframesPanel));
}
function fire(el: Element, type: string, x: number, y: number, init: MouseEventInit = {}) {
  act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: Math.round(x), clientY: Math.round(y), button: 0, ...init })); });
}
function press(key: string, init: KeyboardEventInit = {}) {
  act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })); });
}
const dim = () => E.kfTracks[0];
const live = () => JSON.stringify(dim().keys);
function laneRow(id: string): KfPlacedRow { return kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === id)!; }
const X = (b: number) => kfB2x(b, kfGeom(canvas)!);
const Y = (id: string, v: number) => { const row = laneRow(id); return row.top + 6 + (1 - v) * (row.h - 12); };
/** DIMMER's keys as the .struk on disk holds them. */
async function fileDim(): Promise<string> {
  const f = JSON.parse(await fs().readText(path)) as ProjectFile;
  return JSON.stringify(f.strukture.keyframeTracks.find((t) => t.id === 'dim')?.keys ?? null);
}
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
/** An edit: key 24 lifted to 0.7 — the project unsaved, the autosave AUTOSAVE_MS away. */
function edit() {
  act(() => { dim().keys[3][1] = 0.7; bumpKeyframes(); });
  expect(useProject.getState().dirty).toBe(true);
}
/** Press DIMMER's key on 12 and hold it 3 s with the hand moving on (a move every 300 ms), onto 18 and past it. */
async function holdDrag12() {
  const p = { x: X(12), y: Y('dim', 0.8) };
  fire(canvas, 'pointerdown', p.x, p.y);
  for (let i = 1; i <= 10; i++) {
    fire(canvas, 'pointermove', p.x + 5 * i, p.y);
    await wait(300);
  }
  expect(kfGestureHeld()).toBe(true);
  return p;
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  store = new MemoryFileStore();
  setFileStore(store);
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
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfMenu: null, snSel: null, edMenu: null, kfDraw: false, settingsOpen: false });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  setKfPrefs({ kfGrid: '1', kfLayers: { waveform: false, hits: false, cues: false } });
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(createElement(Harness)); });
  act(() => { refreshKeyframes(); });
  canvas = host.querySelector('canvas')!;
  act(() => { host!.querySelector('[data-panel-key="keyframes"]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
  await act(async () => { await flushAutosave(); });
  expect(useProject.getState().dirty).toBe(false);
  expect(await fileDim()).toBe(live());
});
afterEach(() => {
  vi.useRealTimers();
  if (isScrubbing()) scrubEnd();
  pause();
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('the autosave waits for a held key drag', () => {
  for (const end of ['let go where it began', 'taken back by Ctrl+Z'] as const) {
    it(`an edit, then a drag held 3 s and ${end}: nothing written under the hand, the file as the screen after — the project saved`, async () => {
      vi.useFakeTimers();
      const before = await fileDim();
      edit();
      const p = await holdDrag12();
      expect(dim().keys.map((k) => k[0])).not.toEqual([6, 12, 18, 24]); // (the hand is somewhere else by now)
      expect(await fileDim()).toBe(before);                             // not written under the hand, 3 s after the edit
      expect(useProject.getState().dirty).toBe(true);
      if (end === 'let go where it began') { fire(canvas, 'pointermove', p.x, p.y); fire(canvas, 'pointerup', p.x, p.y); }
      else press('z', { ctrlKey: true });
      expect(kfGestureHeld()).toBe(false);
      expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 18, 24]);
      await wait(AUTOSAVE_HELD_POLL_MS + 50);                          // the pointer let go: written at the next look
      expect(await fileDim()).toBe(live());
      expect(JSON.parse(await fileDim())[3]).toEqual([24, 0.7, 'linear']);
      expect(useProject.getState().dirty).toBe(false);
      await wait(AUTOSAVE_MS * 3);
      await act(async () => { await flushAutosave(); });              // what quit does
      expect(await fileDim()).toBe(live());
    });
  }

  it('a drag kept where it was let go: written after the release with the drag in it', async () => {
    vi.useFakeTimers();
    edit();
    const p = await holdDrag12();
    fire(canvas, 'pointermove', p.x + 20, p.y);
    fire(canvas, 'pointerup', p.x + 20, p.y);
    expect(undoDepth()).toBe(1);
    const moved = live();
    await wait(AUTOSAVE_MS + 50);
    expect(await fileDim()).toBe(moved);
    expect(useProject.getState().dirty).toBe(false);
  });

  it('with nothing unsaved the drag held and let go where it began writes nothing at all', async () => {
    vi.useFakeTimers();
    const writes = vi.spyOn(store, 'writeText');
    const p = await holdDrag12();
    fire(canvas, 'pointermove', p.x, p.y);
    fire(canvas, 'pointerup', p.x, p.y);
    await wait(AUTOSAVE_MS * 2);
    expect(writes).not.toHaveBeenCalled();
    expect(useProject.getState().dirty).toBe(false);
  });
});

describe('the autosave waits for the BEND slider thumb held', () => {
  it('an edit, then the thumb held 3 s out at +0.40 and back to 0, let go: nothing written under it, the file as the screen after', async () => {
    vi.useFakeTimers();
    act(() => { selectKey(dim(), dim().keys[0]); });
    const s = host!.querySelector<HTMLInputElement>('.kf-insp .kf-insp-bend')!;
    const before = await fileDim();
    edit();
    act(() => { s.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true })); });
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(s, '40');
      s.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(dim().keys[0][2]).toBe('bend:0.400');
    await wait(3000);
    expect(await fileDim()).toBe(before);
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(s, '0');
      s.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => { s.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, cancelable: true })); });
    expect(kfGestureHeld()).toBe(false);
    await wait(AUTOSAVE_HELD_POLL_MS + 50);
    expect(await fileDim()).toBe(live());
    expect(JSON.parse(await fileDim())[0]).toEqual([6, 0.2, 'linear']);
    expect(useProject.getState().dirty).toBe(false);
  });
});

describe('flushAutosave (quit) is not held back', () => {
  it('under a held drag it writes what is unsaved; with nothing unsaved it writes nothing', async () => {
    vi.useFakeTimers();
    const p = await holdDrag12();
    const writes = vi.spyOn(store, 'writeText');
    await act(async () => { await flushAutosave(); });
    expect(writes).not.toHaveBeenCalled();                            // nothing unsaved: nothing written
    edit();
    await act(async () => { await flushAutosave(); });
    expect(writes).toHaveBeenCalledTimes(1);
    expect(JSON.parse(await fileDim())[3]).toEqual([24, 0.7, 'linear']);
    fire(canvas, 'pointerup', p.x, p.y);
  });
});

// 0.24.0 prerelease (S5): a song edit arms two timers — the 2 s .struk autosave and libraryStore's 3 s write of the
// song's library record (song.json). The autosave waited for the hand; the record did not: it wrote the keys the drag
// was passing through, the drag let go where it began gave its step back with no mark, and the .struk saved after the
// release had nothing pending to rewrite the record with. song.json kept keys nobody kept — and restoreFromLibrary (a
// relink, the same audio added again) brought them back into the song
describe('the song record waits for a held key drag too', () => {
  /** DIMMER's keys in one song.json text as written. */
  const recordKeys = (text: string) => JSON.stringify((JSON.parse(text) as { kfTracks: { id: string; keys: unknown }[] }).kfTracks.find((t) => t.id === 'dim')?.keys ?? null);
  /** The song with a fingerprint (only such a song has a record), and every song.json write collected as DIMMER's keys. */
  function recordWrites(): string[] {
    act(() => { useApp.setState((s) => ({ songs: s.songs.map((x) => (x.id === SONG ? { ...x, fingerprint: { sha256: 'aaaaaaaaaaaa0000', size: 1, durationSec: 30 } } : x)) })); });
    const out: string[] = [];
    const write = store.writeText.bind(store);
    vi.spyOn(store, 'writeText').mockImplementation(async (p, text, backup) => {
      if (p.endsWith(SONG_RECORD_FILE)) out.push(recordKeys(text));
      return write(p, text, backup);
    });
    return out;
  }
  /** An edit, then key 12 pressed and held 3.6 s (a move every 300 ms, onto 18 and past it) — past the record timer. */
  async function editThenHold12() {
    edit();
    const p = { x: X(12), y: Y('dim', 0.8) };
    fire(canvas, 'pointerdown', p.x, p.y);
    for (let i = 1; i <= 12; i++) { fire(canvas, 'pointermove', p.x + 5 * i, p.y); await wait(300); }
    expect(kfGestureHeld()).toBe(true);
    expect(dim().keys.map((k) => k[0])).not.toEqual([6, 12, 18, 24]);  // (the hand is somewhere else by now)
    return p;
  }

  it('recordProbe — an edit, a drag held 3.6 s and let go where it began: song.json never holds the passing keys, and matches the screen after', async () => {
    vi.useFakeTimers();
    const records = recordWrites();
    const p = await editThenHold12();
    expect(records).toEqual([]);                                      // 3.6 s after the edit: nothing written under the hand
    fire(canvas, 'pointermove', p.x, p.y);
    fire(canvas, 'pointerup', p.x, p.y);
    await wait(AUTOSAVE_HELD_POLL_MS + 50);
    await wait(AUTOSAVE_MS * 3);
    expect(records.length).toBeGreaterThan(0);
    for (const r of records) expect(r).toBe(live());
    expect(JSON.parse(live())[3]).toEqual([24, 0.7, 'linear']);
    expect(useProject.getState().dirty).toBe(false);
    // what the library hands back (a relink, the same audio added again): the keys on screen
    await act(async () => { await restoreFromLibrary(SONG); });
    expect(JSON.stringify(songDataFor(SONG).kfTracks[0].keys)).toBe(live());
  });

  it('with the autosave off the record looks again as the autosave does, and writes the screen at its first look after the pointer lets go', async () => {
    vi.useFakeTimers();
    expect(SONG_RECORD_HELD_POLL_MS).toBe(AUTOSAVE_HELD_POLL_MS);
    act(() => { useSettings.getState().update('autosave', false); });
    const records = recordWrites();
    const p = await editThenHold12();
    expect(records).toEqual([]);
    fire(canvas, 'pointermove', p.x, p.y);
    fire(canvas, 'pointerup', p.x, p.y);
    expect(records).toEqual([]);                                      // (not on the release itself: at the next look)
    await wait(SONG_RECORD_HELD_POLL_MS + 50);
    expect(records).toEqual([live()]);
    expect(JSON.parse(live())[1]).toEqual([12, 0.8, 'linear']);
    expect(JSON.parse(live())[3]).toEqual([24, 0.7, 'linear']);
    expect(await fs().readText(songEntry(SONG)!.recordPath).then(recordKeys)).toBe(live());
    expect(useProject.getState().dirty).toBe(true);                   // (nothing wrote the .struk: the autosave is off)
  });
});
