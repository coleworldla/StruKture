import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { KfMenu } from '@/shell/KfMenus';
import { useKeyboard } from '@/shell/useKeyboard';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfB2x, kfBoxGeom, kfGeom, kfUi, selectKey, selectKeys, type KfPlacedRow } from '@/engine/drawKf';
import { refreshKeyframes, trackBaseAt } from '@/engine/keyframes';
import { undoDepth } from '@/engine/notes';
import { bendTau } from '@/engine/parameterEvaluation';
import { segmentTau } from '@/engine/kfEdit';
import { isScrubbing, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';

/*
 * The canvas is 400 × 216 px, the song 60 beats (120 BPM, 30 s): a beat is 6⅔ px, beat 6 sits at x 40.
 * The BPM strip is hidden, so the lanes start at y 16; two lanes share the 200 px below it (100 px each),
 * and a key of value v on a lane whose row starts at `top` is drawn at y = top + 6 + (1 − v)·(h − 12).
 */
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

/** The KEYFRAMES panel inside its dock slot, the dialog beside it, and the app's keyboard handler. */
function Harness() {
  useKeyboard();
  return (
    <>
      <div data-panel-key="keyframes"><KeyframesPanel /></div>
      <div data-panel-key="waveform"><div className="elsewhere">another panel</div></div>
      <KfMenu />
    </>
  );
}

function mount() {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<Harness />); });
  // the list rows follow the canvas rows: they appear once the canvas is known (the ResizeObserver does this in the app)
  act(() => { refreshKeyframes(); });
  canvas = host.querySelector('canvas')!;
}

function fire(el: Element, type: string, x: number, y: number, init: MouseEventInit = {}) {
  act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: Math.round(x), clientY: Math.round(y), button: 0, ...init })); });
}
function press(key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  act(() => { document.body.dispatchEvent(event); });
  return event;
}

const dim = () => E.kfTracks[0];
const hue = () => E.kfTracks[1];
function laneRow(id: string): KfPlacedRow {
  return kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === id)!;
}
/** Where a key is drawn on the canvas. */
function keyXY(trId: string, key: KfPoint) {
  const row = laneRow(trId);
  return { x: kfB2x(key[0], kfGeom(canvas)!), y: row.top + 6 + (1 - key[1]) * (row.h - 12) };
}


/** Shift-drag a marquee on the canvas between two points. */
function marquee(x0: number, y0: number, x1: number, y1: number) {
  fire(canvas, 'pointerdown', x0, y0, { shiftKey: true });
  fire(canvas, 'pointermove', x1, y1, { shiftKey: true });
  fire(canvas, 'pointerup', x1, y1, { shiftKey: true });
}
/** The first three keys of DIMMER, marquee-selected (the fourth, at beat 24, is left out). */
function selectFirstThree() {
  const k0 = keyXY('dim', dim().keys[0]);
  const k2 = keyXY('dim', dim().keys[2]);
  marquee(k0.x - 10, 20, k2.x + 5, 110);
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  songDataFor('kf-menus').analysis = analysis();
  setActiveSong('kf-menus');
  E.kfTracks = [
    { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[6, 0.2], [12, 0.8], [18, 0.4], [24, 0.6]] },
    { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: true, keys: [[6, 0.5]] },
  ];
  songDataFor('kf-menus').kfTracks = E.kfTracks;
  E.paramGroups = [];
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfMenu: null, snSel: null, edMenu: null });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  mount();
});
afterEach(() => {
  if (isScrubbing()) scrubEnd();
  pause();
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});


const Y = (trId: string, v: number) => { const row = laneRow(trId); return row.top + 6 + (1 - v) * (row.h - 12); };
const X = (b: number) => kfB2x(b, kfGeom(canvas)!);
/** make KEYFRAMES the active panel (the keyboard's nudges and D only act there) */
function activate() { fire(canvas, 'pointerdown', 395, 5, { button: 2 }); fire(canvas, 'pointerup', 395, 5, { button: 2 }); }

describe('the transform box stretches a selection', () => {
  it('its right edge stretches the keys in time from the left one, in one undo step, and stops at a key that is not selected', () => {
    selectFirstThree();
    const box = kfBoxGeom(kfGeom(canvas)!)!;
    expect(box.lane?.tr.id).toBe('dim');
    const depth = undoDepth();
    const hy = (box.y0 + box.y1) / 2;
    fire(canvas, 'pointerdown', box.x1, hy);
    fire(canvas, 'pointermove', X(21) + 9, hy);
    fire(canvas, 'pointerup', X(21) + 9, hy);
    expect(dim().keys.map((k) => k[0])).toEqual([6, 13.5, 21, 24]);
    expect(undoDepth()).toBe(depth + 1);
    // onto the key at 24 (not selected): two keys on one beat nobody drew — the box does not go there
    const box2 = kfBoxGeom(kfGeom(canvas)!)!;
    fire(canvas, 'pointerdown', box2.x1, hy);
    fire(canvas, 'pointermove', X(24) + 9, hy);
    fire(canvas, 'pointerup', X(24) + 9, hy);
    expect(dim().keys.map((k) => k[0])).toEqual([6, 13.5, 21, 24]);
    expect(undoDepth()).toBe(depth + 1);                                   // a refused stretch leaves no undo step
  });

  it('its top edge stretches the values of one lane from the bottom one', () => {
    selectFirstThree();                                                     // values .2 .8 .4
    const box = kfBoxGeom(kfGeom(canvas)!)!;
    const mx = (box.x0 + box.x1) / 2;
    fire(canvas, 'pointerdown', mx, box.y0);
    fire(canvas, 'pointermove', mx, Y('dim', 1) - 9);
    fire(canvas, 'pointerup', mx, Y('dim', 1) - 9);
    const vs = dim().keys.slice(0, 3).map((k) => k[1]);
    expect(vs[0]).toBe(0.2);
    expect(vs[1]).toBeCloseTo(1, 1);
    expect(vs[2]).toBeCloseTo(0.2 + (0.2 * (vs[1] - 0.2)) / 0.6, 2);
  });
});

describe('the arrows nudge the selected keys', () => {
  it('→ moves by the half-beat grid, a burst is one undo step, ↑ changes the value', () => {
    const k = dim().keys[1];
    act(() => { selectKey(dim(), k); });
    activate();
    const depth = undoDepth();
    press('ArrowRight'); press('ArrowRight'); press('ArrowRight');
    expect(k[0]).toBe(13.5);
    expect(undoDepth()).toBe(depth + 1);
    press('ArrowUp');
    expect(k[1]).toBe(0.81);
    press('ArrowLeft', { shiftKey: true });                                // a bar
    expect(k[0]).toBe(9.5);
  });

  it('does nothing unless KEYFRAMES is in front', () => {
    const k = dim().keys[1];
    act(() => { selectKey(dim(), k); });
    fire(host!.querySelector('.elsewhere')!, 'pointerdown', 5, 5);
    press('ArrowRight');
    expect(k[0]).toBe(12);
  });
});

describe('DRAW', () => {
  it('a stroke across a lane lays linear keys on the grid and selects them; a click draws nothing', () => {
    act(() => { useApp.getState().setKfDraw(true); });
    const depth = undoDepth();
    fire(canvas, 'pointerdown', X(30), Y('hue', 0.2));
    fire(canvas, 'pointerup', X(30), Y('hue', 0.2));
    expect(hue().keys).toEqual([[6, 0.5]]);
    expect(undoDepth()).toBe(depth);
    fire(canvas, 'pointerdown', X(30), Y('hue', 0.2));
    for (let b = 30; b <= 40; b += 0.25) fire(canvas, 'pointermove', X(b), Y('hue', b < 35 ? 0.2 : 0.9));
    fire(canvas, 'pointerup', X(40), Y('hue', 0.9));
    const drawn = hue().keys.filter((k) => k[0] >= 29);
    expect(drawn.length).toBeGreaterThanOrEqual(3);
    expect(drawn.every((k) => Math.abs(k[0] * 2 - Math.round(k[0] * 2)) < 1e-9)).toBe(true);   // on the half-beat grid
    expect(drawn.slice(0, -1).every((k) => k[2] === 'linear')).toBe(true);
    expect(hue().keys[0]).toEqual([6, 0.5]);                                  // what is outside the stroke stays
    expect(undoDepth()).toBe(depth + 1);
    expect([...kfUi.multi].length).toBe(drawn.length);
    press('Escape');                                                          // the selection first
    press('Escape');                                                          // then the pencil
    expect(useApp.getState().kfDraw).toBe(false);
  });
});

describe('bending a segment', () => {
  it('the handle on an expanded lane puts the middle of the curve under the pointer; a double-click straightens it', () => {
    act(() => { useApp.getState().setKfSel('dim'); refreshKeyframes(); });
    const hx = X(9), hy = Y('dim', trackBaseAt(dim(), 9));
    fire(canvas, 'pointerdown', hx, hy);
    fire(canvas, 'pointermove', hx, hy - 12);
    fire(canvas, 'pointerup', hx, hy - 12);
    const k = dim().keys[0];
    expect(Number.isNaN(bendTau(k[2]))).toBe(false);
    const row = laneRow('dim');
    const want = 1 - (Math.round(hy - 12) - row.top - 6) / (row.h - 12);
    expect(trackBaseAt(dim(), 9)).toBeCloseTo(want, 2);
    fire(canvas, 'dblclick', hx, Y('dim', trackBaseAt(dim(), 9)));
    expect(k[2]).toBe('linear');
  });

  it('Alt-drag down on a falling segment bulges it down (an ease-out bend); on a STEPPED one it does nothing', () => {
    const b = 15, y = Y('dim', trackBaseAt(dim(), b));
    fire(canvas, 'pointerdown', X(b), y, { altKey: true });
    fire(canvas, 'pointermove', X(b), y + 20, { altKey: true });
    fire(canvas, 'pointerup', X(b), y + 20, { altKey: true });
    expect(segmentTau(dim().keys[1], dim())).toBeGreaterThan(0);        // (20 px on a 100 px row is a full ease-out)
    expect(trackBaseAt(dim(), 15)).toBeLessThan(0.6);
    dim().keys[2][2] = 'stepped';
    const before = JSON.stringify(dim().keys);
    fire(canvas, 'pointerdown', X(21), Y('dim', 0.4), { altKey: true });
    fire(canvas, 'pointermove', X(21), Y('dim', 0.4) + 20, { altKey: true });
    fire(canvas, 'pointerup', X(21), Y('dim', 0.4) + 20, { altKey: true });
    expect(JSON.stringify(dim().keys)).toBe(before);
  });
});

describe('pressing keys', () => {
  it('Alt-click deletes a key on release — an Alt-drag of it deletes nothing', () => {
    const k3 = dim().keys[3];
    const p = keyXY('dim', k3);
    fire(canvas, 'pointerdown', p.x, p.y, { altKey: true });
    fire(canvas, 'pointermove', p.x + 10, p.y, { altKey: true });
    fire(canvas, 'pointerup', p.x + 10, p.y, { altKey: true });
    expect(dim().keys).toContain(k3);
    fire(canvas, 'pointerdown', p.x, p.y, { altKey: true });
    fire(canvas, 'pointerup', p.x, p.y, { altKey: true });
    expect(dim().keys).not.toContain(k3);
  });

  it('a press that moves under 3 px is a selection: the key stays and there is no undo step', () => {
    const k = dim().keys[1];
    const p = keyXY('dim', k);
    const depth = undoDepth();
    fire(canvas, 'pointerdown', p.x, p.y);
    fire(canvas, 'pointermove', p.x + 1, p.y + 2);
    fire(canvas, 'pointerup', p.x + 1, p.y + 2);
    expect(k).toEqual([12, 0.8]);
    expect(undoDepth()).toBe(depth);
    expect(kfUi.keySel?.key).toBe(k);
  });
});

describe('the key inspector', () => {
  it('shows the selected key and takes a typed value on Enter', () => {
    const k = dim().keys[1];
    act(() => { selectKey(dim(), k); });
    const insp = host!.querySelector('.kf-insp')!;
    expect(insp.textContent).toContain('DIMMER');
    const value = [...insp.querySelectorAll<HTMLInputElement>('.kfm-num input[type=text]')][1];
    act(() => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!; set.call(value, '0.55'); value.dispatchEvent(new Event('input', { bubbles: true })); });
    act(() => { value.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(k[1]).toBe(0.55);
    act(() => { selectKeys([]); });
    expect(host!.querySelector('.kf-insp')!.textContent).toContain('no key selected');
  });
});
