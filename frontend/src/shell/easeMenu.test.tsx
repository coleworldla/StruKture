/**
 * 0.24.0 W2-MENUS — COPY EASE / PASTE EASE in the KEYFRAMES right-click dialog: a SEGMENT's "Copy ease (…)" holds its
 * interpolation exactly (a hand-made bend to every digit), and "Paste ease (…) onto N segments" — on the KEY body (the
 * selection) and the SEGMENT body — puts it on kfEdit.modeTargetsFor's segments, the cuts' jumps left alone and
 * counted, in one undo step. Off while nothing has been copied.
 *
 * The canvas is 400 × 216 px, the song 60 beats (120 BPM, 30 s): a beat is 6⅔ px. (The ease clipboard is module
 * state: the test with nothing copied runs first.)
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { KfMenu } from './KfMenus';
import { useKeyboard } from './useKeyboard';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfB2x, kfGeom, kfUi, selectKeys, type KfPlacedRow } from '@/engine/drawKf';
import { refreshKeyframes, trackBaseAt } from '@/engine/keyframes';
import { clearHistory, undoDepth } from '@/engine/notes';
import { easeClipboard } from '@/engine/easeClip';
import { logEntries } from '@/log/log';
import { isScrubbing, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';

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
  return (
    <>
      <div data-panel-key="keyframes"><KeyframesPanel /></div>
      <KfMenu />
    </>
  );
}

function fire(el: Element, type: string, x: number, y: number, init: MouseEventInit = {}) {
  act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: Math.round(x), clientY: Math.round(y), button: 0, ...init })); });
}
function rightClick(el: Element, x: number, y: number) {
  fire(el, 'pointerdown', x, y, { button: 2, buttons: 2 });
  fire(el, 'pointerup', x, y, { button: 2 });
  fire(el, 'contextmenu', x, y, { button: 2 });
}
function press(key: string, init: KeyboardEventInit = {}) {
  act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })); });
}
function click(el: Element) { act(() => { (el as HTMLElement).click(); }); }

const dim = () => E.kfTracks[0];
function laneRow(id: string): KfPlacedRow {
  return kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === id)!;
}
function keyXY(key: KfPoint) {
  const row = laneRow('dim');
  return { x: kfB2x(key[0], kfGeom(canvas)!), y: row.top + 6 + (1 - key[1]) * (row.h - 12) };
}
function curveXY(beat: number) {
  const row = laneRow('dim');
  return { x: kfB2x(beat, kfGeom(canvas)!), y: row.top + 6 + (1 - trackBaseAt(dim(), beat)) * (row.h - 12) };
}
function item(text: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('.kfmenu .item')].find((i) => (i.textContent ?? '').includes(text));
  if (!found) throw new Error(`no item "${text}" in the dialog: ${[...document.querySelectorAll('.kfmenu .item')].map((i) => i.textContent).join(' | ')}`);
  return found;
}
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const logSince = (mark: number) => logEntries().filter((e) => e.id > mark);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  clearHistory();
  songDataFor('kf-ease').analysis = analysis();
  setActiveSong('kf-ease');
  // a hand-made bend on 6 → 12; a cut 18 / 18.001 in the middle of the selection-to-be
  E.kfTracks = [
    { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[6, 0.2, 'bend:0.3456'], [12, 0.8], [18, 0.4], [18.001, 0.9], [24, 0.6], [30, 0.3]] },
    { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: true, keys: [[6, 0.5]] },
  ];
  songDataFor('kf-ease').kfTracks = E.kfTracks;
  E.paramGroups = [];
  songDataFor('kf-ease').paramGroups = E.paramGroups;
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfMenu: null, snSel: null, edMenu: null, kfDraw: false });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<Harness />); });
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

describe('COPY EASE / PASTE EASE in the dialog', () => {
  it('with nothing copied the paste item is there but off, on a KEY and on a SEGMENT', () => {
    expect(easeClipboard()).toBeNull();
    const p = keyXY(dim().keys[1]);
    rightClick(canvas, p.x, p.y);
    expect(useApp.getState().kfMenu?.target).toBe('key');
    const off = item('Paste ease (nothing copied) onto 1 segment');
    expect(off.classList.contains('off')).toBe(true);
    const depth = undoDepth();
    click(off);
    expect(undoDepth()).toBe(depth);
    expect(useApp.getState().kfMenu).not.toBeNull();                   // an off item does nothing, not even close
    press('Escape');
    const s = curveXY(26);
    rightClick(canvas, s.x, s.y);
    expect(useApp.getState().kfMenu?.target).toBe('segment');
    expect(item('Paste ease (nothing copied)').classList.contains('off')).toBe(true);
  });

  it('a hand-made bend copied from a segment and pasted onto three selected segments with a cut among them: two take the exact string, the cut is left alone — one undo step', () => {
    const [k6, k12, k18, k18b, k24, k30] = dim().keys;
    // copy: right-click the curve of 6 → 12
    const s = curveXY(9);
    rightClick(canvas, s.x, s.y);
    expect(useApp.getState().kfMenu).toMatchObject({ target: 'segment', key: k6 });
    let mark = lastLogId();
    click(item('Copy ease (Bend +0.35 out)'));
    expect(easeClipboard()).toBe('bend:0.3456');
    expect(useApp.getState().kfMenu).toBeNull();
    expect(logSince(mark).some((e) => e.msg === 'ease copied · Bend +0.35 out — PASTE EASE (Ctrl+Shift+V) puts it on the selected keys\' segments')).toBe(true);

    // paste: 12, 18, 18.001, 24 selected — the segments 12 → 18, 18 → 18.001 (the cut's jump) and 18.001 → 24
    act(() => { selectKeys([k12, k18, k18b, k24]); });
    const p = keyXY(k12);
    rightClick(canvas, p.x, p.y);
    expect(useApp.getState().kfMenu).toMatchObject({ target: 'key', key: k12 });
    expect(kfUi.multi.size).toBe(4);
    const depth = undoDepth();
    mark = lastLogId();
    const paste = item('Paste ease (Bend +0.35 out) onto 2 segments');
    expect(paste.classList.contains('off')).toBe(false);
    click(paste);
    expect(k12[2]).toBe('bend:0.3456');
    expect(k18b[2]).toBe('bend:0.3456');
    expect(k18[2]).toBeUndefined();                                   // the cut's jump: left alone
    expect(k24[2]).toBeUndefined();                                   // the segment after the selection
    expect(k6[2]).toBe('bend:0.3456');
    expect(k30).toHaveLength(2);
    expect(undoDepth()).toBe(depth + 1);
    expect(logSince(mark).some((e) => e.msg === 'ease pasted · Bend +0.35 out · 2 segments (1 cut left alone)')).toBe(true);
    expect(useApp.getState().kfMenu).toBeNull();

    // one Ctrl+Z takes the whole paste back
    press('z', { ctrlKey: true });
    expect(dim().keys.map((k) => k[2])).toEqual(['bend:0.3456', undefined, undefined, undefined, undefined, undefined]);
    expect(undoDepth()).toBe(depth);
  });

  it('the SEGMENT body pastes onto that one segment; a paste that changes nothing takes no step', () => {
    const [k6, , , , k24] = dim().keys;
    rightClick(canvas, curveXY(9).x, curveXY(9).y);
    click(item('Copy ease (Bend +0.35 out)'));
    const s = curveXY(27);
    rightClick(canvas, s.x, s.y);
    expect(useApp.getState().kfMenu).toMatchObject({ target: 'segment', key: k24 });
    const depth = undoDepth();
    click(item('Paste ease (Bend +0.35 out) onto 1 segment'));
    expect(k24[2]).toBe('bend:0.3456');
    expect(undoDepth()).toBe(depth + 1);
    // the segment it came from already plays it: nothing to do, no step
    rightClick(canvas, curveXY(9).x, curveXY(9).y);
    expect(useApp.getState().kfMenu?.key).toBe(k6);
    click(item('Paste ease (Bend +0.35 out) onto 1 segment'));
    expect(undoDepth()).toBe(depth + 1);
  });
});
