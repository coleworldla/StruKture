/**
 * 0.23.1 C4 — cancelKfGestures(): every KEYFRAMES gesture under way taken back, saying whether there
 * was one. The undo shortcut needs it (an undo in the middle of a drag must not restore a snapshot
 * under a pointer that goes on writing into the lanes): the gesture's keys go back where they were,
 * its own undo snapshot is given back, and the press is let go. Nothing held: false, nothing changes.
 *
 * R2.3 — as if it never happened: Ctrl+Z mid-gesture treats true as "the undo was this", so true means
 * something the user did is being taken back — and the selection comes back with it. A stroke that never
 * wrote leaves its lane alone (0.23.1 round 1 swapped in copies, detaching the selection); one that wrote
 * gives the lane back its very keys; a marquee gives back the selection it cleared.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { cancelKfGestures, kfB2x, kfBoxGeom, kfGeom, kfUi, selectKey, selectKeys, type KfPlacedRow } from '@/engine/drawKf';
import { refreshKeyframes } from '@/engine/keyframes';
import { undoDepth } from '@/engine/notes';
import { isScrubbing, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';

// the harness of panels/kfGestures.test.tsx: 400 × 216, a 60-beat song, two lanes of 100 px under a 16 px ruler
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
function fire(el: Element, type: string, x: number, y: number, init: MouseEventInit = {}) {
  act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: Math.round(x), clientY: Math.round(y), button: 0, ...init })); });
}
const dim = () => E.kfTracks[0];
const hue = () => E.kfTracks[1];
function laneRow(id: string): KfPlacedRow { return kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === id)!; }
const X = (b: number) => kfB2x(b, kfGeom(canvas)!);
const Y = (id: string, v: number) => { const row = laneRow(id); return row.top + 6 + (1 - v) * (row.h - 12); };
const ORIGINAL: KfPoint[] = [[6, 0.2], [12, 0.8], [18, 0.4], [24, 0.6]];
const cancel = () => { let r = false; act(() => { r = cancelKfGestures(); }); return r; };

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  songDataFor('kf-cancel').analysis = analysis();
  setActiveSong('kf-cancel');
  E.kfTracks = [
    { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: JSON.parse(JSON.stringify(ORIGINAL)) as KfPoint[] },
    { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: true, keys: [[6, 0.5]] },
  ];
  songDataFor('kf-cancel').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('kf-cancel').paramGroups = E.paramGroups;
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfMenu: null, snSel: null, edMenu: null, kfDraw: false });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<div data-panel-key="keyframes"><KeyframesPanel /></div>); });
  act(() => { refreshKeyframes(); });
  canvas = host.querySelector('canvas')!;
});
afterEach(() => {
  if (isScrubbing()) scrubEnd();
  pause();
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('C4: cancelKfGestures', () => {
  it('a key held past its dead zone: the key goes back, exactly the drag\'s undo snapshot is given back, true — and the pointer writes nothing more', () => {
    const k = dim().keys[1];
    const p = { x: X(12), y: Y('dim', 0.8) };
    const depth = undoDepth();
    fire(canvas, 'pointerdown', p.x, p.y);
    fire(canvas, 'pointermove', p.x + 20, p.y - 10);
    expect(k[0]).not.toBe(12);                                        // under way
    expect(undoDepth()).toBe(depth + 1);
    expect(cancel()).toBe(true);
    expect(dim().keys).toEqual(ORIGINAL);
    expect(dim().keys[1]).toBe(k);                                    // the same key, back in its place
    expect(undoDepth()).toBe(depth);
    expect(kfUi.drag).toBeNull();
    fire(canvas, 'pointermove', p.x + 40, p.y - 20);                  // the pointer is still down: it is let go
    fire(canvas, 'pointerup', p.x + 40, p.y - 20);
    expect(dim().keys).toEqual(ORIGINAL);
    expect(undoDepth()).toBe(depth);
  });

  it('nothing held: false, and nothing changes', () => {
    const depth = undoDepth();
    expect(cancel()).toBe(false);
    expect(dim().keys).toEqual(ORIGINAL);
    expect(undoDepth()).toBe(depth);
  });

  it('a press that has not left its dead zone changed nothing: false — it is let go all the same', () => {
    const p = { x: X(12), y: Y('dim', 0.8) };
    const depth = undoDepth();
    fire(canvas, 'pointerdown', p.x, p.y);
    fire(canvas, 'pointermove', p.x + 1, p.y + 1);
    expect(cancel()).toBe(false);
    expect(undoDepth()).toBe(depth);
    fire(canvas, 'pointermove', p.x + 30, p.y);
    fire(canvas, 'pointerup', p.x + 30, p.y);
    expect(dim().keys).toEqual(ORIGINAL);
  });

  it('a transform-box stretch: back where it started, sorted, no undo step left, true', () => {
    act(() => { kfUi.multi = new Set(dim().keys.slice(0, 3)); refreshKeyframes(); });
    const box = kfBoxGeom(kfGeom(canvas)!)!;
    const hy = (box.y0 + box.y1) / 2;
    const depth = undoDepth();
    fire(canvas, 'pointerdown', box.x1, hy);
    fire(canvas, 'pointermove', X(21) + 9, hy);
    expect(dim().keys.map((k) => k[0])).toEqual([6, 13.5, 21, 24]);
    expect(cancel()).toBe(true);
    expect(dim().keys).toEqual(ORIGINAL);
    expect(undoDepth()).toBe(depth);
    expect(kfUi.boxDrag).toBeNull();
  });

  it('a pencil stroke: the lane as it was, no undo step left, true', () => {
    act(() => { useApp.getState().setKfDraw(true); });
    const depth = undoDepth();
    fire(canvas, 'pointerdown', X(30), Y('hue', 0.2));
    for (let b = 30.25; b <= 34; b += 0.25) fire(canvas, 'pointermove', X(b), Y('hue', 0.2));
    expect(hue().keys.length).toBeGreaterThan(1);
    expect(cancel()).toBe(true);
    expect(hue().keys).toEqual([[6, 0.5]]);
    expect(undoDepth()).toBe(depth);
    expect(kfUi.stroke).toBeNull();
  });

  it('an Alt-drag bend: the segment keeps its mode, no undo step left, true', () => {
    const depth = undoDepth();
    const y = Y('dim', 0.7);                                          // on the rising segment 6 → 12 at beat 10.5
    fire(canvas, 'pointerdown', X(10.5), y, { altKey: true });
    fire(canvas, 'pointermove', X(10.5), y + 20, { altKey: true });
    expect(dim().keys[0][2]).toBeDefined();                           // it is bending
    expect(cancel()).toBe(true);
    expect(JSON.stringify(dim().keys)).toBe(JSON.stringify(ORIGINAL));
    expect(undoDepth()).toBe(depth);
  });

  it('a lane resize: the height back, no undo step left, true', () => {
    const grip = host!.querySelector('[data-kf-lane="dim"] .kf-lrsz')!;
    const depth = undoDepth();
    fire(grip, 'pointerdown', 5, 110);
    fire(grip, 'pointermove', 5, 160);
    expect(dim().h).toBeGreaterThan(1);
    expect(cancel()).toBe(true);
    expect(dim().h).toBeUndefined();
    expect(undoDepth()).toBe(depth);
  });

  it('a marquee: the selection goes back to what it started from (an additive one keeps its base), true', () => {
    const k0 = dim().keys[0];
    act(() => { kfUi.multi = new Set([k0]); refreshKeyframes(); });
    fire(canvas, 'pointerdown', X(10), 20, { ctrlKey: true });
    fire(canvas, 'pointermove', X(20), 110, { ctrlKey: true });
    expect(kfUi.multi.size).toBeGreaterThan(1);
    expect(cancel()).toBe(true);
    expect([...kfUi.multi]).toEqual([k0]);
    expect(kfUi.marquee).toBeNull();
  });

  it('no editor mounted: false', () => {
    act(() => { root!.unmount(); });
    root = undefined;
    expect(kfUi.abortGestures).toBeNull();
    expect(cancelKfGestures()).toBe(false);
  });
});

describe('R2.3: taken back as if it never happened — the selection included', () => {
  it('a pencil stroke that never wrote: false, the lane keeps its very keys and the selection on them', () => {
    const k = hue().keys[0];
    act(() => { selectKey(hue(), k); useApp.getState().setKfDraw(true); });
    const depth = undoDepth();
    fire(canvas, 'pointerdown', X(30), Y('hue', 0.2));
    fire(canvas, 'pointermove', X(30), Y('hue', 0.2) + 10);         // past the dead zone, on the same beat: nothing laid yet
    expect(hue().keys[0]).toBe(k);
    expect(cancel()).toBe(false);
    expect(hue().keys[0]).toBe(k);
    expect(kfUi.keySel?.key).toBe(k);
    expect(undoDepth()).toBe(depth);
    expect(kfUi.stroke).toBeNull();
  });

  it('a pencil stroke that wrote: true, the lane gets back the very keys it had — the selection on them holds', () => {
    const k = hue().keys[0];
    act(() => { selectKey(hue(), k); useApp.getState().setKfDraw(true); });
    const depth = undoDepth();
    fire(canvas, 'pointerdown', X(30), Y('hue', 0.2));
    for (let b = 30.25; b <= 34; b += 0.25) fire(canvas, 'pointermove', X(b), Y('hue', 0.2));
    expect(hue().keys[0]).not.toBe(k);                                // the stroke re-laid the lane
    expect(cancel()).toBe(true);
    expect(hue().keys).toEqual([[6, 0.5]]);
    expect(hue().keys[0]).toBe(k);
    expect(kfUi.keySel?.key).toBe(k);
    expect(undoDepth()).toBe(depth);
  });

  it('a new marquee cleared the key selected before it: that key is selected again, true', () => {
    const k1 = dim().keys[1];
    act(() => { selectKey(dim(), k1); });
    fire(canvas, 'pointerdown', X(30), 20, { shiftKey: true });        // empty space: a new marquee starts from nothing
    fire(canvas, 'pointermove', X(40), 110, { shiftKey: true });
    expect(kfUi.keySel).toBeNull();
    expect(cancel()).toBe(true);
    expect(kfUi.keySel?.key).toBe(k1);
    expect(kfUi.marquee).toBeNull();
  });

  it('a new marquee cleared several selected keys: they are selected again, true', () => {
    const [a, b] = dim().keys;
    act(() => { selectKeys([a, b]); });
    fire(canvas, 'pointerdown', X(30), 20, { shiftKey: true });
    fire(canvas, 'pointermove', X(40), 110, { shiftKey: true });
    expect(kfUi.multi.size).toBe(0);
    expect(cancel()).toBe(true);
    expect([...kfUi.multi]).toEqual([a, b]);
  });

  it('a marquee that changed nothing (nothing was selected, nothing caught yet): false', () => {
    fire(canvas, 'pointerdown', X(30), 20, { shiftKey: true });
    fire(canvas, 'pointermove', X(40), 110, { shiftKey: true });
    expect(cancel()).toBe(false);
    expect(kfUi.marquee).toBeNull();
    expect(kfUi.multi.size).toBe(0);
  });

  it('a key dragged away and back to where it started: nothing to take back — false, no undo step left', () => {
    const k = dim().keys[1];
    const p = { x: X(12), y: Y('dim', 0.8) };
    const depth = undoDepth();
    fire(canvas, 'pointerdown', p.x, p.y);
    fire(canvas, 'pointermove', p.x + 20, p.y - 10);
    fire(canvas, 'pointermove', p.x, p.y);
    expect(k).toEqual([12, 0.8]);
    expect(cancel()).toBe(false);
    expect(undoDepth()).toBe(depth);
    expect(kfUi.drag).toBeNull();
  });

  it('an Alt-drag of a key (it moves nothing, it is no delete): false', () => {
    const p = { x: X(12), y: Y('dim', 0.8) };
    const depth = undoDepth();
    fire(canvas, 'pointerdown', p.x, p.y, { altKey: true });
    fire(canvas, 'pointermove', p.x + 20, p.y, { altKey: true });
    expect(cancel()).toBe(false);
    expect(dim().keys).toEqual(ORIGINAL);
    expect(undoDepth()).toBe(depth);
  });

  it('a key dragged: the selection it was part of still names the very keys, true', () => {
    const [a, b] = dim().keys;
    act(() => { selectKeys([a, b]); });
    const p = { x: X(12), y: Y('dim', 0.8) };
    fire(canvas, 'pointerdown', p.x, p.y);
    fire(canvas, 'pointermove', p.x + 20, p.y);
    expect(cancel()).toBe(true);
    expect(dim().keys).toEqual(ORIGINAL);
    expect([...kfUi.multi]).toEqual([a, b]);
  });
});
