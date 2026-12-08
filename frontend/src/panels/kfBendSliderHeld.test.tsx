/**
 * 0.24.0 — the BEND slider's thumb held is a held KEYFRAMES gesture (kfUi.slider, kfView.kfGestureHeld), as a key drag and
 * a lane resize are: its press takes the undo step it judges when the thumb lets go. It was not one. Ctrl+S with the thumb
 * held saved the bend the hand was passing through, and the thumb let go where it began then gave its step back with the
 * project reading as saved — the file kept a bend nobody kept (0.23.1 kept a step and marked the project unsaved there).
 * Esc with the thumb held cleared the selection, or closed the KEY dialog, under it: the slider left the page, its release
 * never came, and the step its press took was never judged — an empty 'bend · 1 segment' step that had thrown away the
 * pending redo, or a bend never marked unsaved. Now Ctrl+S, Esc and the edit keys wait for the thumb (useKeyboard's
 * heldBack, with its line), and a drag ends however it ends — its release, a release off the slider, the window losing
 * the focus, the capture lost, the slider leaving the page — judged as a release judges it.
 *
 * The kfBendSliderSteps harness: a 60-beat song (120 BPM) on a 400 px canvas; DIM is [0, .2] [8, .9] [16, .3], all
 * linear, key 0 selected. saveProject is the app's Ctrl+S, recording what the file would hold and marking the project
 * saved as a save does.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const saved = vi.hoisted(() => ({ keys: null as string | null, calls: 0 }));
vi.mock('@/engine/project', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/engine/project')>();
  const { E: engine } = await import('@/engine/state');
  const { markProjectClean: clean } = await import('@/engine/projectStore');
  return {
    ...mod,
    saveProject: vi.fn(async () => {
      saved.keys = JSON.stringify(engine.kfTracks.map((t) => t.keys));
      saved.calls++;
      clean('C:/p/show.struk', 'show');
      return true;
    }),
  };
});

import { KeyframesPanel } from '@/panels/Keyframes';
import { KfMenu } from '@/shell/KfMenus';
import { useKeyboard } from '@/shell/useKeyboard';
import { editRedo, editUndo } from '@/shell/editCommands';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { keySelResolved, kfUi, selectKey } from '@/engine/drawKf';
import { kfGestureHeld } from '@/engine/kfView';
import { refreshKeyframes } from '@/engine/keyframes';
import { clearHistory, redoDepth, undoDepth } from '@/engine/notes';
import { markProjectClean, useProject } from '@/engine/projectStore';
import { logEntries } from '@/log/log';
import { isScrubbing, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';

const rect = { left: 0, top: 0, width: 400, height: 216, right: 400, bottom: 216, x: 0, y: 0, toJSON: () => ({}) };
let root: Root | undefined;
let host: HTMLDivElement | undefined;

function analysis(beats = 60): Analysis {
  const f = new Float32Array(Math.ceil(beats / 2) * 30).fill(0.5);
  return { dur: beats / 2, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: beats, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [{ start: 0, end: beats / 2, name: 'Verse', color: '#abcdef', e: 0.5 }] } as Analysis;
}

function Harness() {
  useKeyboard();
  return (
    <>
      <div data-panel-key="keyframes"><KeyframesPanel /></div>
      <KfMenu />
    </>
  );
}

const lane = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const msgsSince = (mark: number) => logEntries().filter((e) => e.id > mark).map((e) => e.msg);
const bendLines = (mark: number) => msgsSince(mark).filter((m) => m.startsWith('bend'));
const keysJson = () => JSON.stringify(E.kfTracks.map((t) => t.keys));
// (the slider's own line: Ctrl+Z takes nothing back under its thumb — shell/heldGestureKeys.test.tsx, S4)
const held = (what: string) => `${what}: not while the pointer holds a gesture — let go of the slider or the pad first (or move it back to where it began)`;
const dirty = () => useProject.getState().dirty;

const inspectorSlider = () => document.querySelector<HTMLInputElement>('.kf-insp .kf-insp-bend');
const dialogSlider = () => document.querySelector<HTMLInputElement>('.kfmenu .kfm-bend');
const setValue = (input: HTMLInputElement, pct: number) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, String(pct));
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
const pointerDown = (input: HTMLInputElement) => act(() => { input.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true })); });
const pointerUp = (input: Element) => act(() => { input.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, cancelable: true })); });
/** A drag through each value of `path` (−100 … 100), as a pointer does it: press, a move per value, release. */
function drag(input: HTMLInputElement, path: number[]) {
  pointerDown(input);
  for (const pct of path) act(() => { setValue(input, pct); });
  pointerUp(input);
}
/** A key pressed where a real browser sends it: on the focused element (the held slider), else on the page. */
function press(key: string, init: KeyboardEventInit = {}, target: Element = document.body) {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  act(() => { target.dispatchEvent(ev); });
  return ev;
}
/** A redo waiting: 4 eases the segment leaving key 8, and the undo takes it back. Key 0 is selected again after. */
function pendingRedo() {
  act(() => { selectKey(lane('dim'), lane('dim').keys[1]); });
  press('4');
  expect(lane('dim').keys[1][2]).toBe('easein');
  act(() => { editUndo(); });
  expect(redoDepth()).toBe(1);
  act(() => { selectKey(lane('dim'), lane('dim').keys[0]); });
}

function setLanes(tracks: KfTrack[]) {
  act(() => {
    E.kfTracks = tracks;
    songDataFor('kf-bend-held').kfTracks = tracks;
    refreshKeyframes();
  });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  saved.keys = null; saved.calls = 0;
  clearHistory();
  songDataFor('kf-bend-held').analysis = analysis();
  setActiveSong('kf-bend-held');
  E.kfTracks = [];
  E.paramGroups = [];
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: null, kfMenu: null, snSel: null, edMenu: null, kfDraw: false, settingsOpen: false });
  setKfPrefs({ timeFormat: 'beats', kfGrid: '1/2' });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<Harness />); });
  act(() => { refreshKeyframes(); });
  // KEYFRAMES in front
  act(() => { host!.querySelector('[data-panel-key="keyframes"]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
  setLanes([
    { id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [[0, 0.2, 'linear'], [8, 0.9, 'linear'], [16, 0.3, 'linear']] as KfPoint[] },
  ]);
  act(() => { selectKey(lane('dim'), lane('dim').keys[0]); });
  act(() => { markProjectClean('C:/p/show.struk', 'show'); });
});
afterEach(() => {
  if (isScrubbing()) scrubEnd();
  pause();
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  setKfPrefs({ timeFormat: 'beats', kfGrid: '1/2' });
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('Ctrl+S waits for the thumb: the file never holds the bend the hand passes through', () => {
  it('B2 — press, +0.40, Ctrl+S, back to 0, let go: nothing saved, no step, and the project reads saved with the file as the screen', () => {
    const s = inspectorSlider()!;
    const before = keysJson();
    const depth = undoDepth();
    pointerDown(s);
    expect(kfGestureHeld()).toBe(true);
    act(() => { setValue(s, 40); });
    expect(lane('dim').keys[0][2]).toBe('bend:0.400');
    const mark = lastLogId();
    const ev = press('s', { ctrlKey: true }, s);
    expect(ev.defaultPrevented).toBe(true);
    expect(saved.calls).toBe(0);
    expect(msgsSince(mark)).toEqual([held('save')]);
    act(() => { setValue(s, 0); });
    pointerUp(s);
    expect(kfGestureHeld()).toBe(false);
    expect(keysJson()).toBe(before);
    expect(undoDepth()).toBe(depth);
    expect(dirty()).toBe(false);
    press('s', { ctrlKey: true });                                    // let go: the save acts as ever
    expect(saved.calls).toBe(1);
    expect(saved.keys).toBe(keysJson());
  });

  it('Ctrl+S refused with the thumb held; let go at +0.40: one step, the project unsaved, and the next Ctrl+S saves the bend', () => {
    const s = inspectorSlider()!;
    const depth = undoDepth();
    pointerDown(s);
    act(() => { setValue(s, 40); });
    press('s', { ctrlKey: true }, s);
    expect(saved.calls).toBe(0);
    pointerUp(s);
    expect(undoDepth()).toBe(depth + 1);
    expect(dirty()).toBe(true);
    press('s', { ctrlKey: true });
    expect(saved.calls).toBe(1);
    expect(JSON.parse(saved.keys!)[0][0]).toEqual([0, 0.2, 'bend:0.400']);
    expect(dirty()).toBe(false);
  });

  it('the edit keys wait under the thumb as under a key drag: 4 on the page eases nothing and says so', () => {
    const s = inspectorSlider()!;
    const depth = undoDepth();
    pointerDown(s);
    const mark = lastLogId();
    expect(press('4').defaultPrevented).toBe(true);
    expect(msgsSince(mark)).toEqual([held('1–5')]);
    expect(lane('dim').keys[0][2]).toBe('linear');
    pointerUp(s);
    expect(undoDepth()).toBe(depth);                                  // the press moved nothing: its own step given back
    press('4');                                                        // let go: 4 eases as ever
    expect(lane('dim').keys[0][2]).toBe('easein');
  });
});

describe('Esc waits for the thumb: the step is judged at the release', () => {
  it('probe C — a redo waiting, press the thumb, Esc, let go: the slider stays, no step, and the redo is still there', () => {
    drag(inspectorSlider()!, [40]);
    act(() => { editUndo(); });
    expect(redoDepth()).toBe(1);
    expect(undoDepth()).toBe(0);
    act(() => { selectKey(lane('dim'), lane('dim').keys[0]); });
    const before = keysJson();
    const s = inspectorSlider()!;
    pointerDown(s);
    const mark = lastLogId();
    const ev = press('Escape', {}, s);
    expect(ev.defaultPrevented).toBe(true);
    expect(msgsSince(mark)).toEqual([held('Esc')]);
    expect(inspectorSlider()).toBe(s);                                // the selection stays, and the slider with it
    expect(keySelResolved()?.key).toBe(lane('dim').keys[0]);
    pointerUp(s);
    expect(keysJson()).toBe(before);
    expect(undoDepth()).toBe(0);
    expect(redoDepth()).toBe(1);
    act(() => { editRedo(); });
    expect(lane('dim').keys[0][2]).toBe('bend:0.400');
  });

  it('2a — a redo waiting, press, +0.50, Esc, let go: the release keeps one step for the bend, marked unsaved and logged', () => {
    pendingRedo();
    act(() => { markProjectClean('C:/p/show.struk', 'show'); });
    const depth = undoDepth();
    const s = inspectorSlider()!;
    pointerDown(s);
    act(() => { setValue(s, 50); });
    const mark = lastLogId();
    press('Escape', {}, s);
    expect(inspectorSlider()).toBe(s);
    expect(dirty()).toBe(false);                                      // (nothing judged yet: the thumb is still held)
    pointerUp(s);
    expect(lane('dim').keys[0][2]).toBe('bend:0.500');
    expect(undoDepth()).toBe(depth + 1);
    expect(dirty()).toBe(true);
    expect(bendLines(mark)).toEqual(['bend +0.50 out · 1 segment']);
    act(() => { editUndo(); });
    expect(lane('dim').keys[0][2]).toBe('linear');
  });

  it('2b — a redo waiting, press, Esc, let go with no move: no step, and the redo is still there', () => {
    pendingRedo();
    const depth = undoDepth();
    const s = inspectorSlider()!;
    pointerDown(s);
    press('Escape', {}, s);
    pointerUp(s);
    expect(undoDepth()).toBe(depth);
    expect(redoDepth()).toBe(1);
    act(() => { editRedo(); });
    expect(lane('dim').keys[1][2]).toBe('easein');
  });

  it('the KEY dialog: Esc with its slider held leaves the dialog open; let go, the next Esc closes it', () => {
    act(() => { useApp.setState({ kfMenu: { x: 10, y: 10, trId: 'dim', target: 'key', key: lane('dim').keys[0], from: 'canvas' } }); });
    const s = dialogSlider()!;
    const depth = undoDepth();
    pointerDown(s);
    act(() => { setValue(s, -30); });
    press('Escape', {}, s);
    expect(useApp.getState().kfMenu).not.toBeNull();
    expect(dialogSlider()).toBe(s);
    act(() => { setValue(s, 0); });
    pointerUp(s);
    expect(undoDepth()).toBe(depth);
    press('Escape');
    expect(useApp.getState().kfMenu).toBeNull();
  });
});

describe('the slider leaving the page with its thumb held ends the drag as a release would', () => {
  it('the KEY dialog closed by other means under a press that moved nothing: no empty step, the redo kept, the keys and the save act again', () => {
    pendingRedo();
    act(() => { useApp.setState({ kfMenu: { x: 10, y: 10, trId: 'dim', target: 'key', key: lane('dim').keys[0], from: 'canvas' } }); });
    const depth = undoDepth();
    const s = dialogSlider()!;
    pointerDown(s);
    expect(undoDepth()).toBe(depth + 1);                              // (the press took its step)
    act(() => { useApp.getState().setKfMenu(null); });
    expect(dialogSlider()).toBeNull();
    expect(kfGestureHeld()).toBe(false);
    expect(undoDepth()).toBe(depth);
    expect(redoDepth()).toBe(1);
    pointerUp(s);                                                     // (the release lands on a slider no longer in the page)
    expect(undoDepth()).toBe(depth);
    press('s', { ctrlKey: true });
    expect(saved.calls).toBe(1);
  });

  it('closed by other means mid-bend: the step stays with its bend, marked unsaved and logged once — one Ctrl+Z takes it back', () => {
    act(() => { useApp.setState({ kfMenu: { x: 10, y: 10, trId: 'dim', target: 'key', key: lane('dim').keys[0], from: 'canvas' } }); });
    const depth = undoDepth();
    const s = dialogSlider()!;
    pointerDown(s);
    act(() => { setValue(s, 40); });
    const mark = lastLogId();
    act(() => { useApp.getState().setKfMenu(null); });
    expect(kfGestureHeld()).toBe(false);
    expect(lane('dim').keys[0][2]).toBe('bend:0.400');
    expect(undoDepth()).toBe(depth + 1);
    expect(dirty()).toBe(true);
    pointerUp(s);
    expect(bendLines(mark)).toEqual(['bend +0.40 out · 1 segment']);
    act(() => { editUndo(); });
    expect(lane('dim').keys[0][2]).toBe('linear');
    expect(undoDepth()).toBe(depth);
  });

  it('the inspector slider gone with the selection it bends (let go by other means) mid-drag: judged the same way', () => {
    pendingRedo();
    const depth = undoDepth();
    const s = inspectorSlider()!;
    pointerDown(s);
    act(() => { setValue(s, 60); });
    act(() => { setValue(s, 0); });
    act(() => { kfUi.keySel = null; kfUi.multi = new Set(); refreshKeyframes(); });
    expect(inspectorSlider()).toBeNull();
    expect(kfGestureHeld()).toBe(false);
    expect(undoDepth()).toBe(depth);
    expect(redoDepth()).toBe(1);
  });
});

describe('a release the slider never received ends the drag too', () => {
  it('the window losing the focus: the drag is judged there, once, and the keys act again', () => {
    const s = inspectorSlider()!;
    const depth = undoDepth();
    pointerDown(s);
    act(() => { setValue(s, 40); });
    const mark = lastLogId();
    act(() => { window.dispatchEvent(new Event('blur')); });
    expect(kfGestureHeld()).toBe(false);
    expect(undoDepth()).toBe(depth + 1);
    expect(dirty()).toBe(true);
    pointerUp(s);                                                     // a late release judges nothing again
    expect(bendLines(mark)).toEqual(['bend +0.40 out · 1 segment']);
    expect(undoDepth()).toBe(depth + 1);
  });

  it('a release off the slider, a cancelled pointer and the capture lost each end it', () => {
    const depth = undoDepth();
    let s = inspectorSlider()!;
    pointerDown(s);
    act(() => { setValue(s, 40); });
    act(() => { setValue(s, 0); });
    pointerUp(document.body);                                         // let go over the lanes
    expect(kfGestureHeld()).toBe(false);
    expect(undoDepth()).toBe(depth);
    s = inspectorSlider()!;
    pointerDown(s);
    act(() => { window.dispatchEvent(new MouseEvent('pointercancel')); });
    expect(kfGestureHeld()).toBe(false);
    expect(undoDepth()).toBe(depth);
    s = inspectorSlider()!;
    pointerDown(s);
    act(() => { setValue(s, 20); });
    act(() => { s.dispatchEvent(new MouseEvent('lostpointercapture', { bubbles: true })); });
    expect(kfGestureHeld()).toBe(false);
    expect(lane('dim').keys[0][2]).toBe('bend:0.200');
    expect(undoDepth()).toBe(depth + 1);
  });
});
