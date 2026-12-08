/**
 * 0.24.0 — the redo keys. Ctrl+Y, Ctrl+Shift+Z and Cmd+Shift+Z redo (they said "not available yet" in 0.23.1), a
 * text field keeps them, and an app dialog keeps them too. A redo key pressed mid-drag waits, as every edit key does
 * then (heldGestureKeys.test.tsx): the drag goes on and both stacks stay as they were. Edit › Redo is the same action
 * and closes the right-click dialog. Undo ends a
 * run of arrow nudges: the next press is a new step, laid from where the undo left the key.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { useKeyboard } from './useKeyboard';
import { runEditMenu } from './editCommands';
import { keyBursts } from './keyBursts';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfB2x, kfGeom, kfUi, selectKey, type KfPlacedRow } from '@/engine/drawKf';
import { refreshKeyframes } from '@/engine/keyframes';
import { clearHistory, pushUndo, redoDepth, undoDepth } from '@/engine/notes';
import { isScrubbing, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';
import { logEntries } from '@/log/log';

const rect = { left: 0, top: 0, width: 400, height: 216, right: 400, bottom: 216, x: 0, y: 0, toJSON: () => ({}) };
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let canvas: HTMLCanvasElement;

function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [], sections: [] } as Analysis;
}
const tracks = (): KfTrack[] => [
  { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[6, 0.2, 'linear'], [12, 0.8, 'linear'], [18, 0.4, 'linear']] as KfPoint[] },
  { id: 'hue', name: 'Hue', addr: '/hue', color: '#7dd8ff', smooth: false, keys: [[6, 0.5, 'linear']] as KfPoint[] },
];
function Harness() {
  useKeyboard();
  return (
    <>
      <div data-panel-key="keyframes"><KeyframesPanel /></div>
      <input data-field />
    </>
  );
}
function fire(el: Element, type: string, x: number, y: number, init: MouseEventInit = {}) {
  act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: Math.round(x), clientY: Math.round(y), button: 0, ...init })); });
}
function press(key: string, init: KeyboardEventInit = {}, target: Element = document.body) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  act(() => { target.dispatchEvent(event); });
  return event;
}
const dim = () => E.kfTracks.find((t) => t.id === 'dim')!;
const beats = () => dim().keys.map((k) => k[0]);
function laneRow(id: string): KfPlacedRow { return kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === id)!; }
function keyXY(trId: string, key: KfPoint) {
  const row = laneRow(trId);
  return { x: kfB2x(key[0], kfGeom(canvas)!), y: row.top + 6 + (1 - key[1]) * (row.h - 12) };
}
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const msgsSince = (mark: number) => logEntries().filter((e) => e.id > mark).map((e) => e.msg);
/** One edit on DIMMER's middle key (a step), then undone: a redo waits. */
function editThenUndo() {
  pushUndo({ label: 'lifted 1 key · Dimmer' });
  dim().keys[1][1] = 0.9;
  press('z', { ctrlKey: true });
  expect(dim().keys[1][1]).toBe(0.8);
  expect(redoDepth()).toBe(1);
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  clearHistory();
  songDataFor('redo-keys').analysis = analysis();
  setActiveSong('redo-keys');
  E.kfTracks = tracks();
  songDataFor('redo-keys').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('redo-keys').paramGroups = [];
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfSelAuto: false, kfMenu: null, kfDraw: false, snSel: null, settingsOpen: false });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<Harness />); });
  act(() => { refreshKeyframes(); });
  canvas = host.querySelector('canvas')!;
  act(() => { host!.querySelector('[data-panel-key="keyframes"]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
});
afterEach(() => {
  if (isScrubbing()) scrubEnd();
  pause();
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  document.querySelectorAll('.st-scrim').forEach((el) => el.remove());
  vi.restoreAllMocks();
});

describe('the redo chords redo', () => {
  it('Ctrl+Y, Ctrl+Shift+Z and Cmd+Shift+Z each redo the undone step, the key kept from the page', () => {
    for (const [key, init] of [['y', { ctrlKey: true }], ['Z', { ctrlKey: true, shiftKey: true }], ['Z', { metaKey: true, shiftKey: true }]] as [string, KeyboardEventInit][]) {
      editThenUndo();
      const ev = press(key, init);
      expect(ev.defaultPrevented).toBe(true);
      expect(dim().keys[1][1]).toBe(0.9);
      expect(redoDepth()).toBe(0);
      expect(undoDepth()).toBe(1);
      press('z', { ctrlKey: true });                                 // (back to where the next chord starts)
      clearHistory();
    }
  });

  it('in a text field they stay the field\'s own: nothing redone', () => {
    editThenUndo();
    const field = host!.querySelector('[data-field]')!;
    expect(press('y', { ctrlKey: true }, field).defaultPrevented).toBe(false);
    expect(press('Z', { ctrlKey: true, shiftKey: true }, field).defaultPrevented).toBe(false);
    expect(dim().keys[1][1]).toBe(0.8);
    expect(redoDepth()).toBe(1);
  });

  it('an app dialog up: the dialog\'s own — nothing is redone behind it', () => {
    editThenUndo();
    const scrim = document.createElement('div'); scrim.className = 'st-scrim'; document.body.appendChild(scrim);
    expect(press('y', { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(dim().keys[1][1]).toBe(0.8);
    expect(redoDepth()).toBe(1);
  });

  it('Ctrl+Y during a drag past its dead zone is refused, as every edit is then: the drag goes on, the log says so', () => {
    // (0.24.0 first took the drag back here, as Ctrl+Z does; the keys that edit under a held gesture now wait instead,
    // and redo with them — Ctrl+Z stays the one key that takes a gesture back)
    editThenUndo();
    const k = dim().keys[2];
    const p = keyXY('dim', k);
    fire(canvas, 'pointerdown', p.x, p.y);
    fire(canvas, 'pointermove', p.x + 40, p.y);                      // 6 beats right: the drag took its snapshot
    expect(k[0]).toBe(24);
    expect(undoDepth()).toBe(1);
    const mark = lastLogId();
    expect(press('y', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(k[0]).toBe(24);                                           // the drag is still under way…
    expect(dim().keys[1][1]).toBe(0.8);                              // …and nothing is redone
    expect(msgsSince(mark)).toContain('redo: not while the pointer holds a gesture — let go first (Ctrl+Z takes the gesture back)');
    fire(canvas, 'pointermove', p.x, p.y);
    fire(canvas, 'pointerup', p.x, p.y);                             // let go where it began: its step and the redo come back
    expect(undoDepth()).toBe(0);
    expect(redoDepth()).toBe(1);
    press('y', { ctrlKey: true });                                   // the next press is the redo
    expect(dim().keys[1][1]).toBe(0.9);
  });

  it('Edit › Redo redoes, and closes the right-click dialog', () => {
    editThenUndo();
    useApp.setState({ kfMenu: { x: 10, y: 10, target: 'key', trId: 'dim', key: dim().keys[1], from: 'canvas' } });
    act(() => { runEditMenu('redo'); });
    expect(dim().keys[1][1]).toBe(0.9);
    expect(useApp.getState().kfMenu).toBeNull();
    expect(undoDepth()).toBe(1);
    expect(redoDepth()).toBe(0);
  });
});

describe('undo ends a run of arrow nudges', () => {
  it('→ → then Ctrl+Z then → within 600 ms: a new step, one grid step from where the undo left the key; Ctrl+Z puts it back', () => {
    act(() => { selectKey(dim(), dim().keys[1]); });
    press('ArrowRight'); press('ArrowRight');                        // one run: one step, ½ beat a press
    expect(beats()).toEqual([6, 13, 18]);
    expect(undoDepth()).toBe(1);
    press('z', { ctrlKey: true });
    expect(beats()).toEqual([6, 12, 18]);
    expect(undoDepth()).toBe(0);
    expect(keyBursts.nudge).toBeNull();                              // the run is over
    expect(kfUi.keySel?.key).toBe(dim().keys[1]);                   // and the key is selected again
    press('ArrowRight');                                             // within the 600 ms of the run — a new one all the same
    expect(beats()).toEqual([6, 12.5, 18]);
    expect(undoDepth()).toBe(1);
    press('z', { ctrlKey: true });
    expect(beats()).toEqual([6, 12, 18]);
    expect(undoDepth()).toBe(0);
  });

  it('the nudge step is named in the log: nudge · 1 key · Dimmer', () => {
    act(() => { selectKey(dim(), dim().keys[1]); });
    press('ArrowRight');
    const mark = lastLogId();
    press('z', { ctrlKey: true });
    expect(msgsSince(mark)).toContain('undo · nudge · 1 key · Dimmer · 0 left');
  });
});
