/**
 * 0.24.0 — keys pressed while a KEYFRAMES pointer gesture is held (kfGestureHeld: a key drag, a marquee, a DRAW stroke,
 * a bend, a box stretch, a lane resize by its grip) wait for it. The gesture owns the top of the history until it lets go: a drag let go where it
 * began gives back the step on top, and Ctrl+Z mid-drag takes the gesture back by giving back the step on top — so a
 * mode, a bend, a paste or a nudge that pushed its own step on top of the drag's was given back in its place, the
 * drag's step stayed, and Ctrl+Z brought back a place the hand was only passing through. And what such a key reads is
 * that passing place: the dragged key sitting on its neighbour read as a cut. Now 1–5, Ctrl+↑ / Ctrl+↓, PASTE EASE,
 * the arrows, Delete, copy / cut / paste, F, M, save and redo are kept from the page, do nothing, and say so once;
 * Ctrl+Z mid-gesture still takes the gesture back. (Ctrl+Y mid-gesture is refused as the edits are: the gesture goes
 * on, and the redo is still there once a drag let go where it began gives its step back.)
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/engine/project', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/engine/project')>()),
  saveProject: vi.fn(async () => true),
  saveProjectAs: vi.fn(async () => true),
}));

import { KeyframesPanel } from '@/panels/Keyframes';
import { useKeyboard } from './useKeyboard';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { keySelResolved, kfB2x, kfGeom, kfUi, selectKey, type KfPlacedRow } from '@/engine/drawKf';
import { copyKeys, refreshKeyframes } from '@/engine/keyframes';
import { copyEase } from '@/engine/easeClip';
import { clearHistory, pushUndo, redoDepth, undoDepth } from '@/engine/notes';
import { isScrubbing, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';
import { saveProject, saveProjectAs } from '@/engine/project';
import { logEntries } from '@/log/log';
import { editRedo, runEditMenu } from './editCommands';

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
  { id: 'hue', name: 'Hue', addr: '/hue', color: '#7dd8ff', smooth: false, keys: [[6, 0.5, 'linear'], [40, 0.1, 'linear']] as KfPoint[] },
];
function Harness() {
  useKeyboard();
  return <div data-panel-key="keyframes"><KeyframesPanel /></div>;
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
const hue = () => E.kfTracks.find((t) => t.id === 'hue')!;
const beats = () => dim().keys.map((k) => k[0]);
const modes = () => dim().keys.map((k) => k[2]);
const LINEAR = ['linear', 'linear', 'linear'];
function laneRow(id: string): KfPlacedRow { return kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === id)!; }
function keyXY(trId: string, key: KfPoint) {
  const row = laneRow(trId);
  return { x: kfB2x(key[0], kfGeom(canvas)!), y: row.top + 6 + (1 - key[1]) * (row.h - 12) };
}
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const msgsSince = (mark: number) => logEntries().filter((e) => e.id > mark).map((e) => e.msg);
const held = (what: string) => `${what}: not while the pointer holds a gesture — let go first (Ctrl+Z takes the gesture back)`;
const TAKEN_BACK = 'undo · the gesture under way was taken back (the drag, stretch, bend or stroke) — nothing older';

/** Press DIMMER's key on 12 and drag it `dx` px right (40 px = 6 beats: onto 18, its neighbour). Returns where it began. */
function grab12(dx: number) {
  const p = keyXY('dim', dim().keys[1]);
  fire(canvas, 'pointerdown', p.x, p.y);
  fire(canvas, 'pointermove', p.x + dx, p.y);
  return p;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  vi.mocked(saveProject).mockClear(); vi.mocked(saveProjectAs).mockClear();
  clearHistory();
  songDataFor('held-keys').analysis = analysis();
  setActiveSong('held-keys');
  E.kfTracks = tracks();
  songDataFor('held-keys').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('held-keys').paramGroups = [];
  E.lanes = [{ name: 'Low', color: '#f00' }];
  E.cues = [];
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
  vi.restoreAllMocks();
});

describe('a mode, a bend or an ease pressed mid-drag waits: the history keeps the drag and nothing else', () => {
  it('drag 12 onto 18, 4, on to 21, let go, Ctrl+Z: the keys back where they were before the drag — never where the hand only passed', () => {
    const p = grab12(40);
    expect(beats()).toEqual([6, 18, 18]);                              // (on its neighbour: it reads as a cut here)
    const mark = lastLogId();
    const ev = press('4');
    expect(ev.defaultPrevented).toBe(true);
    expect(modes()).toEqual(LINEAR);                                   // no ease on the segment arriving at the dragged key
    expect(msgsSince(mark)).toContain(held('1–5'));
    fire(canvas, 'pointermove', p.x + 60, p.y);
    fire(canvas, 'pointerup', p.x + 60, p.y);
    expect(beats()).toEqual([6, 18, 21]);
    expect(undoDepth()).toBe(1);                                       // the drag's one step
    press('z', { ctrlKey: true });
    expect(beats()).toEqual([6, 12, 18]);
    expect(modes()).toEqual(LINEAR);
    expect(undoDepth()).toBe(0);
  });

  it('drag, 4, then Ctrl+Z mid-drag: the gesture is taken back and nothing is left behind it', () => {
    const p = grab12(40);
    press('4');
    const mark = lastLogId();
    press('z', { ctrlKey: true });
    expect(msgsSince(mark)).toContain(TAKEN_BACK);
    expect(beats()).toEqual([6, 12, 18]);
    expect(modes()).toEqual(LINEAR);
    expect(undoDepth()).toBe(0);
    fire(canvas, 'pointerup', p.x + 40, p.y);
    press('z', { ctrlKey: true });                                     // nothing older to take back
    expect(beats()).toEqual([6, 12, 18]);
    expect(modes()).toEqual(LINEAR);
    expect(undoDepth()).toBe(0);
  });

  it('Ctrl+↑ mid-drag, the drag back where it began and let go: no bend, no step', () => {
    const p = grab12(40);
    const mark = lastLogId();
    expect(press('ArrowUp', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(press('ArrowDown', { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true);
    expect(msgsSince(mark)).toContain(held('Ctrl+↑ / Ctrl+↓'));
    fire(canvas, 'pointermove', p.x, p.y);
    fire(canvas, 'pointerup', p.x, p.y);
    expect(beats()).toEqual([6, 12, 18]);
    expect(modes()).toEqual(LINEAR);
    expect(undoDepth()).toBe(0);
  });

  it('an ease copied, drag 12 to 15, Ctrl+Shift+V and Ctrl+Alt+V, let go on 21, Ctrl+Z: the keys back on 6, 12, 18 — not the mid-drag 15', () => {
    copyEase([0, 0, 'easein'] as KfPoint, { smooth: false });
    const p = grab12(20);
    expect(beats()).toEqual([6, 15, 18]);
    const mark = lastLogId();
    expect(press('V', { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true);
    expect(press('v', { ctrlKey: true, altKey: true }).defaultPrevented).toBe(true);
    expect(msgsSince(mark)).toContain(held('PASTE EASE'));
    expect(modes()).toEqual(LINEAR);
    fire(canvas, 'pointermove', p.x + 60, p.y);
    fire(canvas, 'pointerup', p.x + 60, p.y);
    expect(undoDepth()).toBe(1);
    press('z', { ctrlKey: true });
    expect(beats()).toEqual([6, 12, 18]);
    expect(modes()).toEqual(LINEAR);
    expect(undoDepth()).toBe(0);
  });

  it('the log says it once a press — an auto-repeat is kept from the page without a line', () => {
    grab12(40);
    const mark = lastLogId();
    press('4'); press('4', { repeat: true }); press('4', { repeat: true });
    expect(msgsSince(mark).filter((m) => m === held('1–5'))).toHaveLength(1);
    expect(press('5', { repeat: true }).defaultPrevented).toBe(true);
  });
});

describe('every other key that edits keys or takes a step waits too', () => {
  it('the arrows: no nudge in time or value under the drag, and the page does not scroll', () => {
    const p = grab12(40);
    const mark = lastLogId();
    for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown']) expect(press(key).defaultPrevented).toBe(true);
    expect(press('ArrowRight', { altKey: true }).defaultPrevented).toBe(true);
    expect(press('ArrowRight', { shiftKey: true }).defaultPrevented).toBe(true);
    expect(msgsSince(mark)).toContain(held('← → ↑ ↓'));
    expect(beats()).toEqual([6, 18, 18]);
    expect(dim().keys.map((k) => k[1])).toEqual([0.2, 0.8, 0.4]);
    fire(canvas, 'pointermove', p.x, p.y);
    fire(canvas, 'pointerup', p.x, p.y);
    expect(beats()).toEqual([6, 12, 18]);
    expect(undoDepth()).toBe(0);
  });

  it('Delete and Backspace: the dragged key and the selection stay', () => {
    act(() => { selectKey(dim(), dim().keys[0]); });
    const p = grab12(40);
    const mark = lastLogId();
    expect(press('Delete').defaultPrevented).toBe(true);
    expect(press('Backspace').defaultPrevented).toBe(true);
    expect(msgsSince(mark)).toContain(held('Delete'));
    expect(dim().keys).toHaveLength(3);
    fire(canvas, 'pointermove', p.x, p.y);
    fire(canvas, 'pointerup', p.x, p.y);
    expect(dim().keys).toHaveLength(3);
    expect(undoDepth()).toBe(0);
  });

  it('copy, cut and paste: nothing cut or pasted, and the clipboard keeps what it held — not the place the hand passed', () => {
    act(() => { copyKeys([dim().keys[0]]); });                         // [6, 0.2] held before the drag
    const p = grab12(40);
    const mark = lastLogId();
    expect(press('c', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(press('x', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(press('v', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(msgsSince(mark)).toEqual(expect.arrayContaining([held('copy'), held('cut'), held('paste')]));
    expect(beats()).toEqual([6, 18, 18]);
    fire(canvas, 'pointermove', p.x, p.y);
    fire(canvas, 'pointerup', p.x, p.y);
    expect(undoDepth()).toBe(0);
    press('v', { ctrlKey: true });                                     // let go: the paste is the one copied before
    expect(undoDepth()).toBe(1);
    expect(dim().keys.find((k) => k[0] === 0)?.[1]).toBe(0.2);
  });

  it('F and M: no key at the playhead, no cue', () => {
    seekTo(15);
    const p = grab12(40);
    const mark = lastLogId();
    expect(press('f').defaultPrevented).toBe(true);
    expect(press('m').defaultPrevented).toBe(true);
    expect(msgsSince(mark)).toEqual(expect.arrayContaining([held('F'), held('M')]));
    expect(dim().keys).toHaveLength(3);
    expect(E.cues).toHaveLength(0);
    fire(canvas, 'pointermove', p.x, p.y);
    fire(canvas, 'pointerup', p.x, p.y);
    expect(undoDepth()).toBe(0);
    press('m');                                                        // let go: M cues as ever
    expect(E.cues).toHaveLength(1);
  });

  it('Ctrl+S and Ctrl+Shift+S: nothing saved — the file never holds a place the hand was passing through', () => {
    const p = grab12(40);
    const mark = lastLogId();
    expect(press('s', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(press('S', { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true);
    expect(msgsSince(mark)).toContain(held('save'));
    expect(saveProject).not.toHaveBeenCalled();
    expect(saveProjectAs).not.toHaveBeenCalled();
    fire(canvas, 'pointerup', p.x + 40, p.y);
    press('s', { ctrlKey: true });
    expect(saveProject).toHaveBeenCalledTimes(1);
  });

  it('under a marquee too: 1–5 and Delete leave the keys it is selecting alone', () => {
    const row = laneRow('dim');
    act(() => { selectKey(dim(), dim().keys[0]); });
    fire(canvas, 'pointerdown', kfB2x(8, kfGeom(canvas)!), row.top + 4, { shiftKey: true });
    fire(canvas, 'pointermove', kfB2x(20, kfGeom(canvas)!), row.top + row.h - 4, { shiftKey: true });
    expect(kfUi.marquee).not.toBeNull();
    expect(press('4').defaultPrevented).toBe(true);
    expect(press('Delete').defaultPrevented).toBe(true);
    expect(dim().keys).toHaveLength(3);
    expect(modes()).toEqual(LINEAR);
    expect(undoDepth()).toBe(0);
    fire(canvas, 'pointerup', kfB2x(20, kfGeom(canvas)!), row.top + row.h - 4);
  });

  it('with no gesture held the same keys act as ever — 4 eases, → nudges', () => {
    act(() => { selectKey(dim(), dim().keys[1]); });
    press('4');
    expect(modes()).toEqual(['linear', 'easein', 'linear']);
    press('ArrowRight');
    expect(beats()).toEqual([6, 12.5, 18]);
    expect(undoDepth()).toBe(2);
  });
});

// 0.24.0 final review (R3): the lane-height resize (the .kf-lrsz grip) is a KEYFRAMES pointer gesture with its own undo
// step, but kfGestureHeld() left it out — 1–5, a bend, the arrows, Delete, F, M pushed their steps over it, the resize
// let go where it began gave back the ease's step and kept its own no-op 'height' step, and Ctrl+Y cancelled it with
// the button still down
describe('a lane-height resize held by its grip waits the same way', () => {
  const grip = () => host!.querySelector<HTMLElement>('[data-kf-lane="dim"] .kf-lrsz')!;
  const redoPending = () => {
    pushUndo({ label: 'lifted 1 key · Hue' });
    hue().keys[0][1] = 0.9;
    press('z', { ctrlKey: true });
    expect(hue().keys[0][1]).toBe(0.5);
    expect(redoDepth()).toBe(1);
  };

  it('4 mid-resize does nothing and says so; the resize back where it began and let go: no step at all', () => {
    act(() => { selectKey(dim(), dim().keys[1]); });
    fire(grip(), 'pointerdown', 5, 110);
    fire(grip(), 'pointermove', 5, 160);
    expect(dim().h).toBeGreaterThan(1);
    const mark = lastLogId();
    expect(press('4').defaultPrevented).toBe(true);
    expect(modes()).toEqual(LINEAR);
    expect(msgsSince(mark)).toContain(held('1–5'));
    fire(grip(), 'pointermove', 5, 110);
    fire(grip(), 'pointerup', 5, 110);
    expect(dim().h).toBeUndefined();
    expect(modes()).toEqual(LINEAR);
    expect(undoDepth()).toBe(0);
  });

  it('the arrows, Delete, Ctrl+↑, F, M and Z wait under it too', () => {
    act(() => { selectKey(dim(), dim().keys[1]); });
    seekTo(15);
    fire(grip(), 'pointerdown', 5, 110);
    fire(grip(), 'pointermove', 5, 160);
    const mark = lastLogId();
    for (const [key, init] of [['ArrowRight', {}], ['ArrowUp', {}], ['Delete', {}], ['ArrowUp', { ctrlKey: true }], ['f', {}], ['m', {}], ['z', {}]] as [string, KeyboardEventInit][]) {
      expect(press(key, init).defaultPrevented).toBe(true);
    }
    expect(msgsSince(mark)).toEqual(expect.arrayContaining([held('← → ↑ ↓'), held('Delete'), held('Ctrl+↑ / Ctrl+↓'), held('F'), held('M'), 'view stays while the pointer holds a gesture']));
    expect(beats()).toEqual([6, 12, 18]);
    expect(dim().keys.map((k) => k[1])).toEqual([0.2, 0.8, 0.4]);
    expect(modes()).toEqual(LINEAR);
    expect(E.cues).toHaveLength(0);
    fire(grip(), 'pointerup', 5, 160);
    expect(undoDepth()).toBe(1);                                       // the resize's one step
  });

  it('resize, 4, resize on, let go, Ctrl+Z: one height step, and it takes back the whole resize — never a height the hand passed', () => {
    act(() => { selectKey(dim(), dim().keys[1]); });
    fire(grip(), 'pointerdown', 5, 110);
    fire(grip(), 'pointermove', 5, 130);
    const passed = dim().h;
    expect(passed).toBeGreaterThan(1);
    press('4');
    fire(grip(), 'pointermove', 5, 180);
    expect(dim().h).toBeGreaterThan(passed!);
    fire(grip(), 'pointerup', 5, 180);
    expect(undoDepth()).toBe(1);
    const mark = lastLogId();
    press('z', { ctrlKey: true });
    expect(msgsSince(mark).some((m) => m.startsWith('undo · height · Dimmer'))).toBe(true);
    expect(dim().h).toBeUndefined();
    expect(modes()).toEqual(LINEAR);
    expect(undoDepth()).toBe(0);
  });

  it('resize, 4, then Ctrl+Z mid-resize: the resize is taken back and nothing else is left', () => {
    act(() => { selectKey(dim(), dim().keys[1]); });
    fire(grip(), 'pointerdown', 5, 110);
    fire(grip(), 'pointermove', 5, 160);
    press('4');
    const mark = lastLogId();
    press('z', { ctrlKey: true });
    expect(msgsSince(mark)).toContain(TAKEN_BACK);
    expect(dim().h).toBeUndefined();
    expect(modes()).toEqual(LINEAR);
    expect(undoDepth()).toBe(0);
    fire(grip(), 'pointermove', 5, 200);                               // the resize was let go: moving resizes nothing
    fire(grip(), 'pointerup', 5, 200);
    expect(dim().h).toBeUndefined();
    press('z', { ctrlKey: true });                                     // nothing older to take back
    expect(modes()).toEqual(LINEAR);
    expect(undoDepth()).toBe(0);
  });

  it('Ctrl+Y under the resize is refused: the resize goes on with the button down, and the redo is still there once it lets go where it began', () => {
    redoPending();
    fire(grip(), 'pointerdown', 5, 110);
    fire(grip(), 'pointermove', 5, 160);
    const h = dim().h;
    expect(h).toBeGreaterThan(1);
    const mark = lastLogId();
    expect(press('y', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(msgsSince(mark)).toContain(held('redo'));
    expect(dim().h).toBe(h);                                           // not reset under the hand
    expect(hue().keys[0][1]).toBe(0.5);                                // nothing redone
    fire(grip(), 'pointermove', 5, 180);
    expect(dim().h).toBeGreaterThan(h!);                               // the resize still under way
    fire(grip(), 'pointermove', 5, 110);
    fire(grip(), 'pointerup', 5, 110);
    expect(undoDepth()).toBe(0);
    expect(redoDepth()).toBe(1);
    press('y', { ctrlKey: true });
    expect(hue().keys[0][1]).toBe(0.9);
  });

  it('a release the WebView never delivered lets the resize go — the window losing the focus, the capture lost, a move with no button — and the keys act again', () => {
    act(() => { selectKey(dim(), dim().keys[1]); });
    fire(grip(), 'pointerdown', 5, 110);
    fire(grip(), 'pointermove', 5, 160);
    expect(kfUi.resize).not.toBeNull();
    act(() => { window.dispatchEvent(new Event('blur')); });
    expect(kfUi.resize).toBeNull();
    const h = dim().h;
    fire(grip(), 'pointermove', 5, 200);                               // let go: moving resizes nothing
    expect(dim().h).toBe(h);
    press('4');
    expect(modes()).toEqual(['linear', 'easein', 'linear']);
    expect(undoDepth()).toBe(2);                                       // the resize's step, then the ease's
    fire(grip(), 'pointerdown', 5, 160);
    act(() => { grip().dispatchEvent(new MouseEvent('lostpointercapture', { bubbles: true })); });
    expect(kfUi.resize).toBeNull();
    fire(grip(), 'pointerdown', 5, 160);
    const lost = new MouseEvent('pointermove', { bubbles: true, cancelable: true, clientX: 5, clientY: 200, buttons: 0 });
    Object.defineProperty(lost, 'pointerType', { value: 'mouse' });
    act(() => { grip().dispatchEvent(lost); });
    expect(kfUi.resize).toBeNull();
    expect(dim().h).toBe(h);
    expect(undoDepth()).toBe(2);
  });

  it('a KEYFRAMES panel unmounted with its grip held lets the resize go', () => {
    fire(grip(), 'pointerdown', 5, 110);
    fire(grip(), 'pointermove', 5, 160);
    expect(kfUi.resize).not.toBeNull();
    act(() => { root!.unmount(); });
    root = undefined;
    expect(kfUi.resize).toBeNull();
  });

  it('Edit › Redo (the native menu, the bridge) under a held gesture is refused as Ctrl+Y is — a resize or a key drag goes on', () => {
    redoPending();
    fire(grip(), 'pointerdown', 5, 110);
    fire(grip(), 'pointermove', 5, 160);
    const h = dim().h;
    let mark = lastLogId();
    let done = true;
    act(() => { done = editRedo(); });
    expect(done).toBe(false);
    act(() => { runEditMenu('redo'); });
    expect(msgsSince(mark).filter((m) => m === held('redo'))).toHaveLength(2);
    expect(dim().h).toBe(h);
    expect(hue().keys[0][1]).toBe(0.5);
    fire(grip(), 'pointermove', 5, 110);
    fire(grip(), 'pointerup', 5, 110);
    expect(redoDepth()).toBe(1);
    const p = grab12(40);
    mark = lastLogId();
    act(() => { runEditMenu('redo'); });
    expect(msgsSince(mark)).toContain(held('redo'));
    expect(beats()).toEqual([6, 18, 18]);                              // the drag still under way…
    fire(canvas, 'pointermove', p.x + 60, p.y);
    expect(beats()).toEqual([6, 18, 21]);                              // …and following the hand
    fire(canvas, 'pointermove', p.x, p.y);
    fire(canvas, 'pointerup', p.x, p.y);
    expect(undoDepth()).toBe(0);
    act(() => { runEditMenu('redo'); });                               // let go: the redo as ever
    expect(hue().keys[0][1]).toBe(0.9);
  });
});

describe('Ctrl+Y and Ctrl+Shift+Z mid-gesture are refused as the edits are', () => {
  it('the drag goes on, both stacks stay; let go where it began, the redo is still there', () => {
    pushUndo({ label: 'lifted 1 key · Hue' });
    hue().keys[0][1] = 0.9;
    press('z', { ctrlKey: true });
    expect(hue().keys[0][1]).toBe(0.5);
    expect(redoDepth()).toBe(1);
    const p = grab12(40);
    expect(undoDepth()).toBe(1);                                       // the drag's step (the redo set aside under it)
    const mark = lastLogId();
    expect(press('y', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(press('Z', { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true);
    expect(msgsSince(mark)).toContain(held('redo'));
    expect(hue().keys[0][1]).toBe(0.5);                                // nothing redone…
    expect(beats()).toEqual([6, 18, 18]);                              // …and the drag still under way
    fire(canvas, 'pointermove', p.x + 60, p.y);
    expect(beats()).toEqual([6, 18, 21]);
    fire(canvas, 'pointermove', p.x, p.y);
    fire(canvas, 'pointerup', p.x, p.y);                               // back where it began: its step goes
    expect(undoDepth()).toBe(0);
    expect(redoDepth()).toBe(1);
    press('y', { ctrlKey: true });
    expect(hue().keys[0][1]).toBe(0.9);
  });
});

// 0.24.0 integration (H3): Esc had no held-gesture gate — under a key drag it cleared the selection the drag was working
// on, under a DRAW stroke it put the pencil down mid-stroke, and with the BEND slider's thumb held it closed the dialog
// under it (panels/kfBendSliderHeld.test.tsx). It waits as the edit keys do, and says so once
describe('Esc under a held gesture waits too: no selection cleared, no dialog closed, no pencil put down', () => {
  it('Esc mid-drag: the dragged key stays selected and the drag goes on; let go where it began, the next Esc clears the selection', () => {
    const p = grab12(40);
    const sel = keySelResolved()?.key;
    expect(sel).toBe(dim().keys[1]);
    const mark = lastLogId();
    expect(press('Escape').defaultPrevented).toBe(true);
    press('Escape', { repeat: true });
    expect(msgsSince(mark)).toEqual([held('Esc')]);
    expect(keySelResolved()?.key).toBe(sel);
    expect(beats()).toEqual([6, 18, 18]);
    fire(canvas, 'pointermove', p.x, p.y);
    fire(canvas, 'pointerup', p.x, p.y);
    expect(beats()).toEqual([6, 12, 18]);
    expect(undoDepth()).toBe(0);
    expect(keySelResolved()?.key).toBe(sel);
    press('Escape');
    expect(keySelResolved()).toBeNull();
  });

  it('Esc under a marquee: the selection it is making stays', () => {
    const row = laneRow('dim');
    fire(canvas, 'pointerdown', kfB2x(8, kfGeom(canvas)!), row.top + 4, { shiftKey: true });
    fire(canvas, 'pointermove', kfB2x(20, kfGeom(canvas)!), row.top + row.h - 4, { shiftKey: true });
    expect(kfUi.marquee).not.toBeNull();
    const picked = [...kfUi.multi];
    expect(picked.length).toBeGreaterThan(0);
    const mark = lastLogId();
    expect(press('Escape').defaultPrevented).toBe(true);
    expect(msgsSince(mark)).toEqual([held('Esc')]);
    expect(kfUi.marquee).not.toBeNull();
    expect([...kfUi.multi]).toEqual(picked);
    fire(canvas, 'pointerup', kfB2x(20, kfGeom(canvas)!), row.top + row.h - 4);
    expect([...kfUi.multi]).toEqual(picked);
  });

  it('Esc mid-stroke leaves the pencil in the hand; let go, the next Esc puts it down', () => {
    act(() => { useApp.getState().setKfDraw(true); });
    const row = laneRow('hue');
    const y = row.top + row.h / 2;
    fire(canvas, 'pointerdown', kfB2x(20, kfGeom(canvas)!), y);
    fire(canvas, 'pointermove', kfB2x(22, kfGeom(canvas)!), y);
    expect(kfUi.stroke).not.toBeNull();
    const mark = lastLogId();
    expect(press('Escape').defaultPrevented).toBe(true);
    expect(msgsSince(mark)).toEqual([held('Esc')]);
    expect(useApp.getState().kfDraw).toBe(true);
    expect(kfUi.stroke).not.toBeNull();
    fire(canvas, 'pointerup', kfB2x(22, kfGeom(canvas)!), y);
    expect(kfUi.stroke).toBeNull();
    expect(useApp.getState().kfDraw).toBe(true);
    press('Escape');
    expect(useApp.getState().kfDraw).toBe(false);
  });

  it('Esc under a lane resize held by its grip: the selection stays', () => {
    act(() => { selectKey(dim(), dim().keys[1]); });
    const grip = host!.querySelector<HTMLElement>('[data-kf-lane="dim"] .kf-lrsz')!;
    fire(grip, 'pointerdown', 5, 110);
    fire(grip, 'pointermove', 5, 160);
    expect(press('Escape').defaultPrevented).toBe(true);
    expect(keySelResolved()?.key).toBe(dim().keys[1]);
    fire(grip, 'pointerup', 5, 160);
    expect(keySelResolved()?.key).toBe(dim().keys[1]);
  });
});

// 0.24.0 prerelease (S4): under the BEND slider's thumb the held line promised '(Ctrl+Z takes the gesture back)', and
// Ctrl+Z does nothing there — the pressed slider has the focus, so the key is typing, and the undo does not know the
// slider's gesture. With the slider the only gesture held the line says what does end it; a canvas gesture keeps its line
describe('under the BEND slider thumb the held line says what ends it', () => {
  const slider = () => host!.querySelector<HTMLInputElement>('.kf-insp .kf-insp-bend')!;
  const heldSlider = (what: string) => `${what}: not while the pointer holds a gesture — let go of the slider or the pad first (or move it back to where it began)`;
  const setValue = (input: HTMLInputElement, pct: number) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, String(pct));
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };

  it('Ctrl+S and Esc on the held slider log the slider line — and Ctrl+Z there takes nothing back, as the line no longer promises', () => {
    act(() => { selectKey(dim(), dim().keys[0]); });
    const s = slider();
    act(() => { s.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true })); s.focus(); });
    act(() => { setValue(s, 40); });
    expect(modes()[0]).toBe('bend:0.400');
    const mark = lastLogId();
    expect(press('s', { ctrlKey: true }, s).defaultPrevented).toBe(true);
    expect(press('Escape', {}, s).defaultPrevented).toBe(true);
    expect(msgsSince(mark)).toEqual([heldSlider('save'), heldSlider('Esc')]);
    expect(saveProject).not.toHaveBeenCalled();
    expect(press('z', { ctrlKey: true }, s).defaultPrevented).toBe(false);
    expect(modes()[0]).toBe('bend:0.400');                             // (nothing taken back under the thumb)
    act(() => { setValue(s, 0); });
    act(() => { s.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, cancelable: true })); });
    expect(modes()).toEqual(LINEAR);
    expect(undoDepth()).toBe(0);                                       // moved back to where it began: no step
  });

  it('the edit keys on the page under the thumb say the same; let go, a key drag says Ctrl+Z again', () => {
    act(() => { selectKey(dim(), dim().keys[0]); });
    const s = slider();
    act(() => { s.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true })); });
    let mark = lastLogId();
    expect(press('4').defaultPrevented).toBe(true);
    expect(msgsSince(mark)).toEqual([heldSlider('1–5')]);
    act(() => { s.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, cancelable: true })); });
    const p = grab12(40);
    mark = lastLogId();
    press('s', { ctrlKey: true });
    press('Escape');
    expect(msgsSince(mark)).toEqual([held('save'), held('Esc')]);
    fire(canvas, 'pointermove', p.x, p.y);
    fire(canvas, 'pointerup', p.x, p.y);
    expect(undoDepth()).toBe(0);
  });
});
