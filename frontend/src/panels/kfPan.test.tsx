/**
 * 0.24.0 — the KEYFRAMES view by hand. A middle-button drag on the canvas or the ruler pans the song across and scrolls
 * the rows up and down, the content following the pointer; its press, mousedown and click are taken from WebView2 (no
 * autoscroll). It writes nothing, so an undo pressed mid-pan undoes the last step. The scroll bar along the bottom edge
 * drags when zoomed in — a key sitting on it still wins the press. A wheel, a pan or the bar moving the playhead out of
 * view while playing with view FOLLOW on pauses FOLLOW: the chip reads FOLLOW ‖.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { useKeyboard } from '@/shell/useKeyboard';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfTrack } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfB2x, kfGeom, kfUi, type KfPlacedRow } from '@/engine/drawKf';
import { refreshKeyframes } from '@/engine/keyframes';
import { clearHistory, undoDepth } from '@/engine/notes';
import { kfFollow, useKfFollowState } from '@/engine/kfView';
import { isScrubbing, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';

// 400 × 216, a 60-beat song: the lanes share the 200 px under a 16 px ruler (the BPM strip hidden)
const rect = { left: 0, top: 0, width: 400, height: 216, right: 400, bottom: 216, x: 0, y: 0, toJSON: () => ({}) };
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let canvas: HTMLCanvasElement;

function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [{ start: 0, end: 30, name: 'Verse', color: '#abcdef', e: 0.5 }] } as Analysis;
}
function Harness() {
  useKeyboard();
  return <div data-panel-key="keyframes"><KeyframesPanel /></div>;
}
function fire(el: Element, type: string, x: number, y: number, init: MouseEventInit = {}) {
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: Math.round(x), clientY: Math.round(y), button: 0, ...init });
  act(() => { el.dispatchEvent(ev); });
  return ev;
}
/** A mouse moving over the canvas with no button held (a hover: a PointerEvent says it is a mouse). */
function hover(x: number, y: number) {
  const ev = new MouseEvent('pointermove', { bubbles: true, cancelable: true, clientX: Math.round(x), clientY: Math.round(y), buttons: 0 });
  Object.defineProperty(ev, 'pointerType', { value: 'mouse' });
  act(() => { canvas.dispatchEvent(ev); });
}
/** A pointer event on the canvas at a given timeStamp (ms) — a press or a move a double-click apart, or not. */
function fireAt(type: string, x: number, y: number, t: number, init: MouseEventInit = {}) {
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...init });
  Object.defineProperty(ev, 'timeStamp', { value: t });
  if (type === 'pointermove') Object.defineProperty(ev, 'pointerType', { value: 'mouse' });
  act(() => { canvas.dispatchEvent(ev); });
}
/** What the hover says: its target, its ghost, the key it rings, its readout and the cursor. */
const said = () => ({ kind: kfUi.hover?.kind ?? null, ghost: kfUi.hover?.ghost ?? null, key: kfUi.hover?.key ?? null, readout: kfUi.readout?.text ?? null, cursor: canvas.style.cursor });
function press(key: string, init: KeyboardEventInit = {}) {
  act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })); });
}
const lane = (id: string) => E.kfTracks.find((t) => t.id === id)!;
function laneRow(id: string): KfPlacedRow { return kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === id)!; }
const X = (b: number) => kfB2x(b, kfGeom(canvas)!);
const Y = (id: string, v: number) => { const row = laneRow(id); return row.top + 6 + (1 - v) * (row.h - 12); };
const t = (id: string, keys: KfTrack['keys'] = []): KfTrack => ({ id, name: id.toUpperCase(), addr: '', color: '#ff4d8f', smooth: false, keys });
function setLanes(tracks: KfTrack[]) {
  act(() => { E.kfTracks = tracks; songDataFor('kf-pan').kfTracks = tracks; useApp.getState().setKfSel(tracks[0].id); refreshKeyframes(); });
}
const followChip = () => [...host!.querySelectorAll<HTMLElement>('.kf-footer .sn-zfit')].find((el) => (el.textContent ?? '').startsWith('FOLLOW'))!;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  clearHistory();
  songDataFor('kf-pan').analysis = analysis();
  setActiveSong('kf-pan');
  E.paramGroups = [];
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: null, kfMenu: null, snSel: null, edMenu: null, kfDraw: false, settingsOpen: false });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  setKfPrefs({ kfFollow: false, kfLayers: { waveform: false, hits: false, cues: false } });
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  kfFollow(0, false);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  E.kfTracks = [t('a', [[6, 0.5]]), t('b')];
  act(() => { root!.render(<Harness />); });
  act(() => { refreshKeyframes(); });
  canvas = host.querySelector('canvas')!;
});
afterEach(() => {
  if (isScrubbing()) scrubEnd();
  useTransport.setState({ playing: false });
  pause();
  kfFollow(0, false);
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  setKfPrefs({ kfFollow: false });
  vi.useRealTimers();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('a middle-button drag moves the view', () => {
  it('across it pans the song, up and down it scrolls the rows — and WebView2 never sees the middle press', () => {
    setLanes(Array.from({ length: 16 }, (_, i) => t('l' + i, [[10, 0.5]])));   // 16 lanes of 30 px: 480 px of rows in 200
    act(() => { E.kfZoom = 4; E.kfOff = 20; refreshKeyframes(); });
    expect(kfGeom(canvas)!.scrollMax).toBeGreaterThan(0);
    act(() => { E.kfScrollY = 100; refreshKeyframes(); });
    const depth = undoDepth();
    const down = fire(canvas, 'pointerdown', 200, 100, { button: 1, buttons: 4 });
    expect(down.defaultPrevented).toBe(true);
    expect(fire(canvas, 'mousedown', 200, 100, { button: 1, buttons: 4 }).defaultPrevented).toBe(true);
    expect(canvas.style.cursor).toBe('grabbing');
    fire(canvas, 'pointermove', 160, 80, { buttons: 4 });              // 40 px left, 20 px up
    expect(E.kfOff).toBeCloseTo(20 + (40 / (400 * 4)) * 60, 9);        // the song follows the pointer: later beats come in
    expect(E.kfScrollY).toBe(120);                                     // the rows follow it too: lower rows come up
    fire(canvas, 'pointermove', 240, 110, { buttons: 4 });
    expect(E.kfOff).toBeCloseTo(20 - (40 / (400 * 4)) * 60, 9);
    expect(E.kfScrollY).toBe(90);
    fire(canvas, 'pointerup', 240, 110, { button: 1 });
    expect(fire(canvas, 'auxclick', 240, 110, { button: 1 }).defaultPrevented).toBe(true);
    const off = E.kfOff;
    fire(canvas, 'pointermove', 100, 100);                             // released: moving pans nothing
    expect(E.kfOff).toBe(off);
    expect(undoDepth()).toBe(depth);                                   // the view is no edit
    expect(lane('l0').keys).toEqual([[10, 0.5]]);
  });

  it('Ctrl+Z during a pan undoes the last step (the pan wrote nothing) — and the pan is let go', () => {
    act(() => { E.kfZoom = 4; E.kfOff = 0; refreshKeyframes(); });
    fire(canvas, 'dblclick', X(8), Y('b', 0.5));
    expect(lane('b').keys.map((k) => k[0])).toEqual([8]);
    const depth = undoDepth();
    fire(canvas, 'pointerdown', 200, 100, { button: 1, buttons: 4 });
    fire(canvas, 'pointermove', 180, 100, { buttons: 4 });
    const off = E.kfOff;
    expect(off).toBeGreaterThan(0);
    press('z', { ctrlKey: true });
    expect(lane('b').keys).toEqual([]);                                // the double-click's key is undone
    expect(undoDepth()).toBe(depth - 1);
    fire(canvas, 'pointermove', 100, 100, { buttons: 4 });
    expect(E.kfOff).toBe(off);                                         // the pan was let go
    fire(canvas, 'pointerup', 100, 100, { button: 1 });
  });
});

describe('the scroll bar along the bottom edge', () => {
  it('zoomed ×4, its thumb drags the view along the song; a click beside it pages there on its release', () => {
    act(() => { E.kfZoom = 4; E.kfOff = 0; refreshKeyframes(); });   // the thumb: x 0–100
    const depth = undoDepth();
    fire(canvas, 'pointerdown', 50, 213);
    expect(canvas.style.cursor).toBe('grabbing');
    fire(canvas, 'pointermove', 150, 213);
    expect(E.kfOff).toBeCloseTo(15, 9);                                // 100 px of 400 is a quarter of 60 beats
    fire(canvas, 'pointerup', 150, 213);
    fire(canvas, 'pointerdown', 350, 214);
    expect(E.kfOff).toBeCloseTo(15, 9);                                // the press alone moves nothing yet
    fire(canvas, 'pointerup', 350, 214);
    expect(E.kfOff).toBeCloseTo(45, 9);                                // centred on the click, kept in the song
    expect(undoDepth()).toBe(depth);
    expect(isScrubbing()).toBe(false);
  });

  it('a press beside the thumb that drags past the 3 px dead zone jumps there, then the thumb follows the pointer', () => {
    act(() => { E.kfZoom = 4; E.kfOff = 0; refreshKeyframes(); });   // the thumb: x 0–100
    fire(canvas, 'pointerdown', 250, 213);                             // beside it: the thumb would centre at 250 = beat 30
    fire(canvas, 'pointermove', 252, 213);
    expect(E.kfOff).toBe(0);                                           // (inside the dead zone: nothing yet)
    fire(canvas, 'pointermove', 270, 213);
    expect(E.kfOff).toBeCloseTo(30 + (20 / 400) * 60, 9);              // jumped to 30, then 20 px on
    fire(canvas, 'pointerup', 270, 213);
    expect(E.kfOff).toBeCloseTo(33, 9);                                // (the release pages nothing more)
  });

  // 0.24.0 review (canvas-snap-view #1): the bar is its own target — the hover shows no ghost and says nothing, and a
  // double-click on it adds no key (it paged the view at its first press, then wrote a key at a beat under the moved
  // view: one the ghost had never promised)
  it('a double-click on the bar beside the thumb pages the view once and adds no key — no undo step, no ghost over it', () => {
    act(() => { E.kfZoom = 4; E.kfOff = 0; refreshKeyframes(); });   // the thumb: x 0–100
    const depth = undoDepth();
    hover(350, 214);
    expect(kfUi.hover?.kind).toBe('bar');
    expect(kfUi.hover?.ghost).toBeUndefined();
    expect(kfUi.readout).toBeNull();
    expect(canvas.style.cursor).toBe('default');                       // (a click there pages: no crosshair, no key promised)
    hover(50, 214);
    expect(kfUi.hover?.kind).toBe('bar');
    expect(canvas.style.cursor).toBe('ew-resize');                     // the thumb drags along the bar
    hover(350, 214);
    fire(canvas, 'pointerdown', 350, 214);
    expect(E.kfOff).toBe(0);
    fire(canvas, 'pointerup', 350, 214);
    expect(E.kfOff).toBeCloseTo(45, 9);                                // the first click paged there
    fire(canvas, 'pointerdown', 350, 214);                             // the second press: on the thumb now
    expect(E.kfOff).toBeCloseTo(45, 9);
    fire(canvas, 'pointerup', 350, 214);
    expect(E.kfOff).toBeCloseTo(45, 9);                                // it moves the view no further
    fire(canvas, 'dblclick', 350, 214, { detail: 2 });
    expect(lane('a').keys).toEqual([[6, 0.5]]);
    expect(lane('b').keys).toEqual([]);                                // (0.24.0: [[58, 0, 'linear']])
    expect(undoDepth()).toBe(depth);
    expect(E.kfOff).toBeCloseTo(45, 9);
    expect(isScrubbing()).toBe(false);
  });

  // 0.24.0 final review (R2): the first click's release paged the view, and the second press landed within reach
  // (KEY_HIT_PX) of a key the page brought under the pointer — it grabbed that key, and the double-click, judged by
  // kfPick in the paged view, deleted it: an edit at a beat nobody pointed at. The bar owns the click sequence it began.
  it('a double-click on the bar that pages a key under the pointer grabs no key and deletes none — no undo step', () => {
    act(() => { lane('b').keys = [[1, 0.5], [58.125, 0]]; E.kfZoom = 4; E.kfOff = 0; refreshKeyframes(); });   // (58.125 off screen)
    const depth = undoDepth();
    hover(350, 213);
    expect(kfUi.hover?.kind).toBe('bar');
    fire(canvas, 'pointerdown', 350, 213);
    fire(canvas, 'pointerup', 350, 213);
    expect(E.kfOff).toBeCloseTo(45, 9);                                // paged: x 350 is beat 58.125 now, its key 3 px up
    expect(X(58.125)).toBeCloseTo(350, 6);
    fire(canvas, 'pointerdown', 350, 213);                             // the second press of the double-click
    expect(kfUi.drag).toBeNull();                                      // no key grabbed…
    expect(kfUi.keySel).toBeNull();                                    // …nor selected
    expect(E.kfOff).toBeCloseTo(45, 9);                                // and the view pages nothing again
    fire(canvas, 'pointerup', 350, 213);
    expect(E.kfOff).toBeCloseTo(45, 9);
    fire(canvas, 'dblclick', 350, 213, { detail: 2 });
    expect(lane('b').keys).toEqual([[1, 0.5], [58.125, 0]]);
    expect(undoDepth()).toBe(depth);
    expect(isScrubbing()).toBe(false);
  });

  it('a press past the double-click interval is a press of its own — it grabs the key the page brought; a slower double-click the bar began still deletes nothing', () => {
    act(() => { lane('b').keys = [[1, 0.5], [58.125, 0]]; E.kfZoom = 4; E.kfOff = 0; refreshKeyframes(); });
    const depth = undoDepth();
    const at = (type: string, t: number, init: MouseEventInit = {}) => {
      const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 350, clientY: 213, button: 0, ...init });
      Object.defineProperty(ev, 'timeStamp', { value: t });
      act(() => { canvas.dispatchEvent(ev); });
    };
    at('pointerdown', 10_000); at('pointerup', 10_080);
    expect(E.kfOff).toBeCloseTo(45, 9);
    at('pointerdown', 10_700);                                         // 700 ms on: past 500 ms, a press of its own
    expect(kfUi.drag?.key).toBe(lane('b').keys[1]);
    at('pointerup', 10_760);
    at('dblclick', 10_780, { detail: 2 });                             // (a system set to a slower double-click)
    expect(lane('b').keys).toEqual([[1, 0.5], [58.125, 0]]);
    expect(undoDepth()).toBe(depth);
  });

  it('the double-click owned by the bar is only the one it began: a double-click on a visible key on the thumb still deletes it', () => {
    act(() => { lane('b').keys = [[1, 0.5], [2, 0]]; E.kfZoom = 4; E.kfOff = 0; refreshKeyframes(); });   // beat 2: x 53, on the thumb
    const depth = undoDepth();
    const x = X(2);
    fire(canvas, 'pointerdown', x, 213);
    expect(kfUi.drag?.key).toBe(lane('b').keys[1]);                    // a key sitting on the bar wins the press
    fire(canvas, 'pointerup', x, 213);
    fire(canvas, 'pointerdown', x, 213);
    fire(canvas, 'pointerup', x, 213);
    fire(canvas, 'dblclick', x, 213, { detail: 2 });
    expect(lane('b').keys).toEqual([[1, 0.5]]);
    expect(undoDepth()).toBe(depth + 1);
    expect(E.kfOff).toBe(0);
  });

  // 0.24.0 final review (B1): the bar owned the click sequence it began in the press and the double-click, not in the
  // hover — for a double-click interval after a click on the bar, a few px from it, the hover said the target kfPick found
  // in the paged view: a ghost promising a key the double-click there never wrote, or a ring and the grab cursor on a key
  // the press there did not take (it moved the view). The hover keeps the press rule: there, then, it is the bar.
  it('within a double-click of a click on the bar and a few px from it, the hover says the bar — no ghost, no readout, the ew-resize cursor — and the double-click there writes nothing', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    act(() => { E.kfZoom = 4; E.kfOff = 0; refreshKeyframes(); });   // the thumb: x 0–100
    const depth = undoDepth();
    fireAt('pointerdown', 350, 213, 1000); fireAt('pointerup', 350, 213, 1060);   // a click on the bar beside the thumb: pages
    expect(E.kfOff).toBeCloseTo(45, 9);
    fireAt('pointermove', 350, 209, 1150, { buttons: 0 });            // 4 px up, over lane b's empty space
    expect(said()).toEqual({ kind: 'bar', ghost: null, key: null, readout: null, cursor: 'ew-resize' });   // (0.24.0: a ghost at beat 58, crosshair)
    fireAt('pointerdown', 350, 209, 1300);                            // the press there takes the thumb, as the hover said
    expect(canvas.style.cursor).toBe('grabbing');
    expect(kfUi.drag).toBeNull();
    fireAt('pointerup', 350, 209, 1340);
    fireAt('pointerdown', 350, 209, 1450); fireAt('pointerup', 350, 209, 1490);
    fireAt('dblclick', 350, 209, 1500, { detail: 2 });
    expect(lane('b').keys).toEqual([]);                                // no key promised, none written
    expect(undoDepth()).toBe(depth);
    expect(E.kfOff).toBeCloseTo(45, 9);
  });

  it('the interval over, a still pointer is said anew — the real target, its ghost and readout — and the double-click there writes the key it promised', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    act(() => { E.kfZoom = 4; E.kfOff = 0; refreshKeyframes(); });
    const depth = undoDepth();
    fireAt('pointerdown', 350, 213, 1000); fireAt('pointerup', 350, 213, 1060);
    fireAt('pointermove', 350, 209, 1150, { buttons: 0 });
    expect(said().kind).toBe('bar');
    act(() => { refreshKeyframes(); });                               // a hover said anew under the still pointer, in the interval
    expect(said()).toEqual({ kind: 'bar', ghost: null, key: null, readout: null, cursor: 'ew-resize' });
    act(() => { vi.advanceTimersByTime(300); });                       // (1450: still within 500 ms of the bar click)
    expect(said().kind).toBe('bar');
    act(() => { vi.advanceTimersByTime(100); });                       // (1550: past it — the pointer never moved)
    const now = said();
    expect(now).toEqual({ kind: 'lane', ghost: { beat: 58, value: expect.any(Number) }, key: null, readout: expect.stringMatching(/^double-click: key at 58 /), cursor: 'crosshair' });
    fireAt('pointerdown', 350, 209, 1700); fireAt('pointerup', 350, 209, 1740);
    fireAt('pointerdown', 350, 209, 1850); fireAt('pointerup', 350, 209, 1890);
    fireAt('dblclick', 350, 209, 1900, { detail: 2 });
    expect(lane('b').keys).toEqual([[58, now.ghost!.value, 'linear']]);
    expect(undoDepth()).toBe(depth + 1);
  });

  it('a key the page brought within reach has no ring while the bar owns the press — ringed once the interval is over, and a press then grabs it', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    act(() => { lane('b').keys = [[1, 0.5], [58.125, 0]]; E.kfZoom = 4; E.kfOff = 0; refreshKeyframes(); });   // (58.125 off screen)
    fireAt('pointerdown', 350, 213, 1000); fireAt('pointerup', 350, 213, 1060);
    expect(X(58.125)).toBeCloseTo(350, 6);                             // paged: the key 2 px above the pointer
    fireAt('pointermove', 350, 212, 1100, { buttons: 0 });
    expect(said()).toEqual({ kind: 'bar', ghost: null, key: null, readout: null, cursor: 'ew-resize' });   // (0.24.0: its ring, grab)
    fireAt('pointerdown', 350, 212, 1250);
    expect(kfUi.drag).toBeNull();                                      // the press moves the view, as the hover said
    fireAt('pointerup', 350, 212, 1290);
    fireAt('pointermove', 350, 212, 1800, { buttons: 0 });            // past 500 ms of the last press on the bar
    expect(said()).toMatchObject({ kind: 'key', key: lane('b').keys[1], cursor: 'grab' });
    fireAt('pointerdown', 350, 212, 1900);
    expect(kfUi.drag?.key).toBe(lane('b').keys[1]);
    fireAt('pointerup', 350, 212, 1940);
    expect(lane('b').keys).toEqual([[1, 0.5], [58.125, 0]]);
  });

  it('out of the few px box around the bar click the hover says the real target at once — back in it, the bar again; the double-click out there writes its key', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    act(() => { E.kfZoom = 4; E.kfOff = 0; refreshKeyframes(); });
    const depth = undoDepth();
    fireAt('pointerdown', 350, 213, 1000); fireAt('pointerup', 350, 213, 1060);
    fireAt('pointermove', 350, 208, 1150, { buttons: 0 });            // 5 px up: a press here is its own
    const out = said();
    expect(out).toMatchObject({ kind: 'lane', ghost: { beat: 58 }, cursor: 'crosshair' });
    fireAt('pointermove', 353, 210, 1200, { buttons: 0 });
    expect(said()).toMatchObject({ kind: 'bar', cursor: 'ew-resize' });
    fireAt('pointermove', 355, 210, 1250, { buttons: 0 });            // 5 px across
    expect(said()).toMatchObject({ kind: 'lane', cursor: 'crosshair' });
    fireAt('pointermove', 350, 208, 1280, { buttons: 0 });
    expect(said()).toEqual(out);
    fireAt('pointerdown', 350, 208, 1300); fireAt('pointerup', 350, 208, 1340);
    fireAt('pointerdown', 350, 208, 1450); fireAt('pointerup', 350, 208, 1490);
    fireAt('dblclick', 350, 208, 1500, { detail: 2 });
    expect(lane('b').keys).toEqual([[58, out.ghost!.value, 'linear']]);
    expect(undoDepth()).toBe(depth + 1);
  });

  it('at FIT there is no bar: a double-click at the bottom edge still adds a key on the last lane', () => {
    const depth = undoDepth();
    hover(200, 214);
    expect(kfUi.hover?.kind).toBe('lane');
    fire(canvas, 'dblclick', 200, 214, { detail: 2 });
    expect(lane('b').keys.map((k) => k[0])).toEqual([30]);
    expect(undoDepth()).toBe(depth + 1);
  });

  it('a value-0 key on the last lane sits 6 px above the bottom: a press on it there grabs the key, not the bar', () => {
    act(() => { lane('b').keys = [[3, 0]]; E.kfZoom = 4; E.kfOff = 0; refreshKeyframes(); });   // x 80, on the thumb (0–100)
    expect(Y('b', 0)).toBe(210);
    const key = lane('b').keys[0];
    fire(canvas, 'pointerdown', X(3), 213);
    expect(kfUi.drag?.key).toBe(key);
    expect(E.kfOff).toBe(0);
    fire(canvas, 'pointerup', X(3), 213);
    fire(canvas, 'pointerdown', 30, 213);                              // beside it: the bar's thumb
    expect(kfUi.drag).toBeNull();
    fire(canvas, 'pointermove', 70, 213);
    expect(E.kfOff).toBeCloseTo(6, 9);
    fire(canvas, 'pointerup', 70, 213);
    expect(key).toEqual([3, 0]);
  });
});

describe('a hand-moved view pauses view FOLLOW while playing', () => {
  it('a wheel that takes the playhead out of view: the chip reads FOLLOW ‖', () => {
    act(() => { setKfPrefs({ kfFollow: true }); E.kfZoom = 4; E.kfOff = 0; refreshKeyframes(); });
    expect(followChip().textContent).toBe('FOLLOW');
    expect(followChip().classList.contains('on')).toBe(true);
    act(() => { useTransport.setState({ playing: true }); kfFollow(0.5, true); });   // playing, the playhead on beat 1 in view
    expect(useKfFollowState.getState().suspended).toBe(false);
    act(() => { canvas.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 400, shiftKey: true, clientX: 200, clientY: 100 })); });
    expect(E.kfOff).toBeCloseTo(15, 9);
    expect(useKfFollowState.getState().suspended).toBe(true);
    expect(followChip().textContent).toBe('FOLLOW ‖');
    let paged = true;
    act(() => { paged = kfFollow(4, true); });                         // beat 8, still out of view (15–30): paused, no page flip
    expect(paged).toBe(false);
    expect(E.kfOff).toBeCloseTo(15, 9);
    expect(followChip().textContent).toBe('FOLLOW ‖');
  });
});
