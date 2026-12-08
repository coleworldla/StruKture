/**
 * 0.23.1 H1 — the final review's editing findings, each case the review's own.
 * V1 an undo in the middle of a drag (abortGestures) put the beats back and re-sorted with a stable sort: two keys
 * back on one beat kept their MID-DRAG order, so the leaving key of a cut dragged past its partner came back as the
 * arriving one — and the drag's snapshot was gone. A key dragged across its partner and back, then released, left
 * the cut swapped the same way with no undo step. LINKed components went through the same code.
 * V2 the arrows and the key's BEAT (dialog, inspector) stacked a third key on one beat, which the drag and the box refuse.
 * V3 SPREAD moved a LINKed component's tied key onto the component's own cut: three keys on one beat.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { edit, KfMenu, setKeyBeatLinked } from '@/shell/KfMenus';
import { useKeyboard } from '@/shell/useKeyboard';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack, type ParameterGroup } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfB2x, kfGeom, kfUi, selectKeys, type KfPlacedRow } from '@/engine/drawKf';
import { refreshKeyframes } from '@/engine/keyframes';
import { discardLastUndo, undo, undoDepth } from '@/engine/notes';
import { logEntries } from '@/log/log';
import { isScrubbing, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';

// 400 × 416, a 60-beat song (120 BPM, 30 s): a beat is 6⅔ px. The BPM strip is hidden: the rows start at y 16.
const rect = { left: 0, top: 0, width: 400, height: 416, right: 400, bottom: 416, x: 0, y: 0, toJSON: () => ({}) };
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
  return <>
    <div data-panel-key="keyframes"><KeyframesPanel /></div>
    <KfMenu />
  </>;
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
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
function chip(label: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('.kfmenu .kfm-chip')].find((c) => {
    const glyph = c.querySelector('.kfm-glyph')?.textContent ?? '';
    return (c.textContent ?? '').slice(glyph.length) === label;
  });
  if (!found) throw new Error(`no chip "${label}" in the dialog`);
  return found;
}
const lane = (id: string) => E.kfTracks.find((t) => t.id === id)!;
function laneRow(id: string): KfPlacedRow { return kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === id)!; }
const X = (b: number) => kfB2x(b, kfGeom(canvas)!);
const Y = (id: string, v: number) => { const row = laneRow(id); return row.top + 6 + (1 - v) * (row.h - 12); };
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const logSince = (mark: number) => logEntries().filter((e) => e.id > mark);
const copy = (keys: readonly KfPoint[]) => keys.map((k) => [...k] as KfPoint);

/** Lanes on the song (and in its data, as the app keeps them), optionally a LINKed vec2 "Pos" over x and y. */
function setLanes(tracks: KfTrack[], vec2 = false) {
  const groups: ParameterGroup[] = vec2 ? [{
    id: 'pos', label: 'Pos', kind: 'vec2', linkKeyEdits: true,
    components: (['x', 'y'] as const).map((id) => ({ id: 'c' + id, label: id.toUpperCase(), scalarTrackId: id, units: '', authoredRange: [0, 1] as [number, number], constantValue: 0 })),
  }] : [];
  act(() => {
    E.kfTracks = tracks; songDataFor('kf-h1').kfTracks = tracks;
    E.paramGroups = groups; songDataFor('kf-h1').paramGroups = groups;
    useApp.getState().setKfSel(tracks[0].id);
    refreshKeyframes();
  });
}
const t = (id: string, keys: KfPoint[], name = id.toUpperCase()): KfTrack => ({ id, name, addr: '', color: '#ff4d8f', smooth: false, keys });
/** A press on a key and a drag of it through the beats given (SNAP puts it on each), its value held. */
function dragKey(id: string, key: KfPoint, ...through: number[]) {
  const y = Y(id, key[1]);
  fire(canvas, 'pointerdown', X(key[0]), y);
  for (const b of through) fire(canvas, 'pointermove', X(b), y);
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  while (undoDepth()) discardLastUndo();
  songDataFor('kf-h1').analysis = analysis();
  setActiveSong('kf-h1');
  E.kfTracks = []; E.paramGroups = [];
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: null, kfSelAuto: false, kfMenu: null, snSel: null, edMenu: null, kfDraw: false, settingsOpen: false });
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

describe('V1: a drag taken back gives a cut back in its order', () => {
  const CUT: KfPoint[] = [[0, 0.2], [8, 0.9], [8, 0.1, 'linear'], [12, 0.5]];

  it('a cut drawn 0.001 apart: its leaving key dragged across and back (SNAP puts it on 8, not 8.001) is still the leaving key', () => {
    setLanes([t('x', [[0, 0.2], [8, 0.9], [8.001, 0.1, 'linear'], [12, 0.5]])]);
    const leaving = lane('x').keys[2];
    dragKey('x', leaving, 6, 8.001);
    fire(canvas, 'pointerup', X(8.001), Y('x', 0.1));
    expect(lane('x').keys.filter((k) => k[0] === 8).map((k) => k[1])).toEqual([0.9, 0.1]);
    expect(lane('x').keys[2]).toBe(leaving);
  });

  it('the review\'s case: the leaving key of a cut dragged past its partner, Ctrl+Z — the cut as it was, the very keys', () => {
    setLanes([t('x', copy(CUT))]);
    const refs = [...lane('x').keys];
    const depth = undoDepth();
    dragKey('x', refs[2], 6);
    expect(lane('x').keys.map((k) => k[0])).toEqual([0, 6, 8, 12]);   // under way: past its partner
    press('z', { ctrlKey: true });
    expect(lane('x').keys).toEqual(CUT);
    lane('x').keys.forEach((k, i) => expect(k).toBe(refs[i]));
    expect(undoDepth()).toBe(depth);
    fire(canvas, 'pointerup', X(6), Y('x', 0.1));
    expect(lane('x').keys).toEqual(CUT);
  });

  it('a key dragged onto a lone key arrives or leaves by the side it came from, as a cut has always been drawn', () => {
    setLanes([t('x', [[0, 0.2], [6, 0.5], [8, 0.9], [12, 0.3]])]);
    const k6 = lane('x').keys[1];
    dragKey('x', k6, 10, 8);                                           // started left, came back from the right
    fire(canvas, 'pointerup', X(8), Y('x', 0.5));
    expect(lane('x').keys.map((k) => [k[0], k[1]])).toEqual([[0, 0.2], [8, 0.9], [8, 0.5], [12, 0.3]]);
    setLanes([t('x', [[0, 0.2], [8, 0.9], [10, 0.5], [12, 0.3]])]);
    const k10 = lane('x').keys[2];
    dragKey('x', k10, 6, 8);                                            // started right, came back from the left
    fire(canvas, 'pointerup', X(8), Y('x', 0.5));
    expect(lane('x').keys.map((k) => [k[0], k[1]])).toEqual([[0, 0.2], [8, 0.5], [8, 0.9], [12, 0.3]]);
  });

  it('the arriving key dragged past the leaving one, Ctrl+Z: the same', () => {
    setLanes([t('x', copy(CUT))]);
    const refs = [...lane('x').keys];
    dragKey('x', refs[1], 10);
    expect(lane('x').keys.map((k) => k[1])).toEqual([0.2, 0.1, 0.9, 0.5]);
    press('z', { ctrlKey: true });
    lane('x').keys.forEach((k, i) => expect(k).toBe(refs[i]));
  });

  it('a key dragged across its partner and back, then released: the cut in its order, no undo step', () => {
    setLanes([t('x', copy(CUT))]);
    const refs = [...lane('x').keys];
    const depth = undoDepth();
    dragKey('x', refs[2], 6, 8);
    lane('x').keys.forEach((k, i) => expect(k).toBe(refs[i]));      // back on its beat: back in its place, already mid-drag
    fire(canvas, 'pointerup', X(8), Y('x', 0.1));
    expect(lane('x').keys).toEqual(CUT);
    lane('x').keys.forEach((k, i) => expect(k).toBe(refs[i]));
    expect(undoDepth()).toBe(depth);                                   // not an edit
  });

  it('a key dropped on the far side of its partner and released is a real edit, and undo gives the cut back', () => {
    setLanes([t('x', copy(CUT))]);
    const refs = [...lane('x').keys];
    const depth = undoDepth();
    dragKey('x', refs[2], 6);
    fire(canvas, 'pointerup', X(6), Y('x', 0.1));
    expect(undoDepth()).toBe(depth + 1);
    act(() => { undo(); });
    expect(lane('x').keys).toEqual(CUT);
  });

  describe('LINK', () => {
    const XS: KfPoint[] = [[0, 0.1], [8, 0.9], [8, 0.2, 'linear'], [12, 0.5]];
    const YS: KfPoint[] = [[0, 0.3], [8, 0.8], [8, 0.4, 'linear'], [12, 0.6]];

    it('the review\'s case: X\'s leaving key to 6 takes Y\'s along; Ctrl+Z gives both cuts back in their order', () => {
      setLanes([t('x', copy(XS)), t('y', copy(YS))], true);
      const xr = [...lane('x').keys], yr = [...lane('y').keys];
      const depth = undoDepth();
      dragKey('x', xr[2], 6);
      expect(lane('x').keys.map((k) => k[0])).toEqual([0, 6, 8, 12]);
      expect(lane('y').keys.map((k) => k[0])).toEqual([0, 6, 8, 12]);
      press('z', { ctrlKey: true });
      expect(lane('x').keys).toEqual(XS);
      expect(lane('y').keys).toEqual(YS);
      lane('x').keys.forEach((k, i) => expect(k).toBe(xr[i]));
      lane('y').keys.forEach((k, i) => expect(k).toBe(yr[i]));
      expect(undoDepth()).toBe(depth);
    });

    it('dragged across and back, released: both cuts in their order, no undo step', () => {
      setLanes([t('x', copy(XS)), t('y', copy(YS))], true);
      const xr = [...lane('x').keys], yr = [...lane('y').keys];
      const depth = undoDepth();
      dragKey('x', xr[2], 6, 8);
      fire(canvas, 'pointerup', X(8), Y('x', 0.2));
      lane('x').keys.forEach((k, i) => expect(k).toBe(xr[i]));
      lane('y').keys.forEach((k, i) => expect(k).toBe(yr[i]));
      expect(undoDepth()).toBe(depth);
    });

    it('a selection dragged past the cuts, its LINKed keys with it, Ctrl+Z: every lane in its order', () => {
      setLanes([t('x', copy(XS)), t('y', copy(YS))], true);
      const xr = [...lane('x').keys], yr = [...lane('y').keys];
      act(() => { selectKeys([xr[2], xr[3]]); });
      dragKey('x', xr[2], 6);
      expect(lane('y').keys.map((k) => k[0])).toEqual([0, 6, 8, 10]);
      press('z', { ctrlKey: true });
      lane('x').keys.forEach((k, i) => expect(k).toBe(xr[i]));
      lane('y').keys.forEach((k, i) => expect(k).toBe(yr[i]));
    });

    it('a selection dragged past the cuts and back, released: every lane in its order, no undo step', () => {
      setLanes([t('x', copy(XS)), t('y', copy(YS))], true);
      const xr = [...lane('x').keys], yr = [...lane('y').keys];
      act(() => { selectKeys([xr[2], xr[3]]); });
      const depth = undoDepth();
      dragKey('x', xr[2], 6, 8);
      fire(canvas, 'pointerup', X(8), Y('x', 0.2));
      lane('x').keys.forEach((k, i) => expect(k).toBe(xr[i]));
      lane('y').keys.forEach((k, i) => expect(k).toBe(yr[i]));
      expect(undoDepth()).toBe(depth);
    });
  });
});

describe('V2: the arrows and the BEAT field never stack a third key on one beat', () => {
  it('with LINK, a run of presses there and back leaves the cut of the other component whole (its keys taken once, when the run began)', () => {
    const X0: KfPoint[] = [[0, 0.4], [1, 0.22], [2, 0.83], [4, 0.1]];
    const Y0: KfPoint[] = [[0, 0.7], [1, 0.46], [1, 0.76, 'linear'], [4, 0.2]];
    setLanes([t('x', copy(X0)), t('y', copy(Y0))], true);
    fire(canvas, 'pointerdown', X(1), Y('x', 0.22));
    fire(canvas, 'pointerup', X(1), Y('x', 0.22));
    const depth = undoDepth();
    press('ArrowRight'); press('ArrowRight');
    expect(lane('y').keys.map((k) => k[0])).toEqual([0, 2, 2, 4]);
    press('ArrowLeft'); press('ArrowLeft');
    expect(lane('x').keys).toEqual(X0);
    expect(lane('y').keys).toEqual(Y0);
    expect(undoDepth()).toBe(depth);
  });

  it('the 1/16 step (Alt) there and back returns exactly: no drift off the grid, the cut in its order', () => {
    const CUT: KfPoint[] = [[0, 0.2], [9, 0.9], [9, 0.1, 'linear'], [12, 0.5]];
    setLanes([t('x', copy(CUT))]);
    const refs = [...lane('x').keys];
    fire(canvas, 'pointerdown', X(9), Y('x', 0.9));
    fire(canvas, 'pointerup', X(9), Y('x', 0.9));
    expect(kfUi.keySel?.key).toBe(refs[1]);
    press('ArrowRight', { altKey: true });
    expect(refs[1][0]).toBe(9.063);
    press('ArrowLeft', { altKey: true });
    expect(lane('x').keys).toEqual(CUT);
    lane('x').keys.forEach((k, i) => expect(k).toBe(refs[i]));
  });

  const LANE: KfPoint[] = [[0, 0.2], [8, 0.9], [8, 0.1, 'linear'], [8.5, 0.5], [12, 0.3]];

  it('a cut\'s leaving key nudged off its beat and back in one run of presses is the leaving key again', () => {
    const CUT: KfPoint[] = [[0, 0.2], [8, 0.9], [8, 0.1, 'linear'], [12, 0.5]];
    setLanes([t('x', copy(CUT))]);
    const refs = [...lane('x').keys];
    fire(canvas, 'pointerdown', X(8), Y('x', 0.1));
    fire(canvas, 'pointerup', X(8), Y('x', 0.1));
    expect(kfUi.keySel?.key).toBe(refs[2]);
    const depth = undoDepth();
    press('ArrowLeft');
    expect(lane('x').keys.map((k) => k[0])).toEqual([0, 7.5, 8, 12]);
    press('ArrowRight');
    expect(lane('x').keys).toEqual(CUT);
    lane('x').keys.forEach((k, i) => expect(k).toBe(refs[i]));
    expect(undoDepth()).toBe(depth);                                   // back where it began: no edit, no step left
  });

  it('the review\'s case: the 8.5 key, ArrowLeft onto the cut at 8 — refused, no undo step, the log says why', () => {
    setLanes([t('x', copy(LANE))]);
    const k = lane('x').keys[3];
    fire(canvas, 'pointerdown', X(8.5), Y('x', 0.5));
    fire(canvas, 'pointerup', X(8.5), Y('x', 0.5));
    expect(kfUi.keySel?.key).toBe(k);
    const depth = undoDepth();
    const mark = lastLogId();
    press('ArrowLeft');
    expect(lane('x').keys).toEqual(LANE);
    expect(undoDepth()).toBe(depth);
    expect(logSince(mark).some((e) => /third key/.test(e.msg) && /beat 8\b/.test(e.msg))).toBe(true);
    press('ArrowRight');                                                // the other way is free
    expect(k[0]).toBe(9);
    expect(undoDepth()).toBe(depth + 1);
  });

  it('a burst that reaches the cut stops at the last beat it could take — one undo step', () => {
    setLanes([t('x', [[0, 0.2], [8, 0.9], [8, 0.1, 'linear'], [9.5, 0.5], [12, 0.3]])]);
    const k = lane('x').keys[3];
    fire(canvas, 'pointerdown', X(9.5), Y('x', 0.5));
    fire(canvas, 'pointerup', X(9.5), Y('x', 0.5));
    const depth = undoDepth();
    press('ArrowLeft'); press('ArrowLeft'); press('ArrowLeft'); press('ArrowLeft');
    expect(k[0]).toBe(8.5);
    expect(lane('x').keys.filter((q) => q[0] === 8)).toHaveLength(2);
    expect(undoDepth()).toBe(depth + 1);
  });

  it('a key nudged onto a lone key still makes a cut (that is how one is drawn)', () => {
    setLanes([t('x', [[0, 0.2], [8, 0.9], [8.5, 0.5], [12, 0.3]])]);
    fire(canvas, 'pointerdown', X(8.5), Y('x', 0.5));
    fire(canvas, 'pointerup', X(8.5), Y('x', 0.5));
    press('ArrowLeft');
    expect(lane('x').keys).toEqual([[0, 0.2], [8, 0.9], [8, 0.5], [12, 0.3]]);
  });

  it('LINK: X@8.5 nudged left would put Y@8.5 on Y\'s cut at 8 — refused for both', () => {
    const XS: KfPoint[] = [[0, 0.2], [8, 0.9], [8.5, 0.5], [12, 0.3]];
    const YS: KfPoint[] = [[0, 0.3], [8, 0.8], [8, 0.4, 'linear'], [8.5, 0.6], [12, 0.6]];
    setLanes([t('x', copy(XS)), t('y', copy(YS))], true);
    fire(canvas, 'pointerdown', X(8.5), Y('x', 0.5));
    fire(canvas, 'pointerup', X(8.5), Y('x', 0.5));
    const depth = undoDepth();
    const mark = lastLogId();
    press('ArrowLeft');
    expect(lane('x').keys).toEqual(XS);
    expect(lane('y').keys).toEqual(YS);
    expect(undoDepth()).toBe(depth);
    expect(logSince(mark).some((e) => /third key/.test(e.msg) && e.msg.includes('Y'))).toBe(true);
  });

  it('↑ ↓ move values only: a key on a cut still nudges', () => {
    setLanes([t('x', copy(LANE))]);
    const k = lane('x').keys[2];
    fire(canvas, 'pointerdown', X(8), Y('x', 0.1));
    fire(canvas, 'pointerup', X(8), Y('x', 0.1));
    expect(kfUi.keySel?.key).toBe(k);
    press('ArrowUp');
    expect(k[1]).toBe(0.11);
  });

  it('the review\'s case through setKeyBeatLinked (the key dialog\'s and the inspector\'s BEAT): refused, no undo step', () => {
    setLanes([t('x', copy(LANE))]);
    const k = lane('x').keys[3];
    const depth = undoDepth();
    const mark = lastLogId();
    let moved = true;
    act(() => { edit('', () => (moved = setKeyBeatLinked(lane('x'), k, 8, 60))); });
    expect(moved).toBe(false);
    expect(lane('x').keys).toEqual(LANE);
    expect(undoDepth()).toBe(depth);
    expect(logSince(mark).some((e) => /third key/.test(e.msg))).toBe(true);
    act(() => { edit('', () => setKeyBeatLinked(lane('x'), k, 10, 60)); });   // elsewhere: moves, one step
    expect(k[0]).toBe(10);
    expect(undoDepth()).toBe(depth + 1);
  });

  it('setKeyBeatLinked with LINK: the component\'s key would land on its own cut — refused for both', () => {
    const XS: KfPoint[] = [[0, 0.2], [8, 0.9], [8.5, 0.5], [12, 0.3]];
    const YS: KfPoint[] = [[0, 0.3], [4, 0.8], [4, 0.4, 'linear'], [8.5, 0.6], [12, 0.6]];
    setLanes([t('x', copy(XS)), t('y', copy(YS))], true);
    const depth = undoDepth();
    act(() => { edit('', () => setKeyBeatLinked(lane('x'), lane('x').keys[2], 4, 60)); });
    expect(lane('x').keys).toEqual(XS);
    expect(lane('y').keys).toEqual(YS);
    expect(undoDepth()).toBe(depth);
  });
});

describe('V3: SPREAD never stacks a LINKed component\'s key on the component\'s own cut', () => {
  it('the review\'s case: every X key selected, SPREAD — X spreads, Y is left as it was and named', () => {
    setLanes([t('x', [[0, 0.1], [1, 0.5], [8, 0.9]]), t('y', [[0, 0.2], [1, 0.6], [4, 0.4], [4, 0.9, 'stepped'], [8, 0.3]])], true);
    const YS = copy(lane('y').keys);
    act(() => { selectKeys([...lane('x').keys]); });
    const depth = undoDepth();
    const mark = lastLogId();
    rightClick(canvas, X(1), Y('x', 0.5));
    click(chip('SPREAD'));
    expect(lane('x').keys).toEqual([[0, 0.1], [4, 0.5], [8, 0.9]]);
    expect(lane('y').keys).toEqual(YS);
    expect(lane('y').keys.filter((k) => k[0] === 4)).toHaveLength(2);
    expect(undoDepth()).toBe(depth + 1);
    expect(logSince(mark).some((e) => e.level === 'warn' && e.msg.includes('SPREAD') && e.msg.includes('Y'))).toBe(true);
  });

  it('a component key carried past one of its own is left too', () => {
    // X@1 → 4 brings Y@1 along; Y has a key at 3 in between
    setLanes([t('x', [[0, 0.1], [1, 0.5], [8, 0.9]]), t('y', [[0, 0.2], [1, 0.6], [3, 0.4], [8, 0.3]])], true);
    const YS = copy(lane('y').keys);
    act(() => { selectKeys([...lane('x').keys]); });
    rightClick(canvas, X(1), Y('x', 0.5));
    click(chip('SPREAD'));
    expect(lane('x').keys.map((k) => k[0])).toEqual([0, 4, 8]);
    expect(lane('y').keys).toEqual(YS);
  });

  it('a component key landing on a lone key of its own is left too (distributeKeys\' rule: nothing carried onto a key)', () => {
    setLanes([t('x', [[0, 0.1], [1, 0.5], [8, 0.9]]), t('y', [[0, 0.2], [1, 0.6], [4, 0.4], [8, 0.3]])], true);
    const YS = copy(lane('y').keys);
    act(() => { selectKeys([...lane('x').keys]); });
    rightClick(canvas, X(1), Y('x', 0.5));
    click(chip('SPREAD'));
    expect(lane('x').keys.map((k) => k[0])).toEqual([0, 4, 8]);
    expect(lane('y').keys).toEqual(YS);
  });

  it('a component whose keys land clear of its own still spreads with its partner', () => {
    setLanes([t('x', [[0, 0.1], [1, 0.5], [8, 0.9]]), t('y', [[0, 0.2], [1, 0.6], [6, 0.4], [8, 0.3]])], true);
    act(() => { selectKeys([...lane('x').keys]); });
    const mark = lastLogId();
    rightClick(canvas, X(1), Y('x', 0.5));
    click(chip('SPREAD'));
    expect(lane('y').keys.map((k) => k[0])).toEqual([0, 4, 6, 8]);
    expect(logSince(mark).some((e) => e.level === 'warn')).toBe(false);
  });
});
