/**
 * 0.23.1 G1 — the round-2 reviews' editor findings on LINK and the selection, each case the review's own:
 * S1 SPREAD moved a LINKed component's partners one at a time (each move re-sorted the lane: a component's stacked cut
 * came out reversed) and read only the selected keys as moving (a cut distributeKeys moves whole left its partner behind).
 * S2 REVERSE counted a component's cut partner just outside the span as one of its ends and refused the component.
 * S3 an undo in the middle of a drag gave the dragged key back but not the multi-selection its press had cleared.
 * S4 a double-click (and the LANE dialog's "Add a key here") on one side of a 0.001 cut set that side's value.
 * S5 the LANE dialog's "Delete lane" put the first lane in the selection as a pick: F from another panel keyed it.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { KfMenu } from '@/shell/KfMenus';
import { useKeyboard } from '@/shell/useKeyboard';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack, type ParameterGroup } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { cancelKfGestures, kfB2x, kfGeom, kfHit, kfUi, selectKey, selectKeys, type KfPlacedRow } from '@/engine/drawKf';
import { refreshKeyframes } from '@/engine/keyframes';
import { discardLastUndo, undoDepth } from '@/engine/notes';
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
    <div data-panel-key="waveform"><div data-wf>WAVEFORM</div></div>
    <KfMenu />
  </>;
}
function fire(el: Element, type: string, x: number, y: number, init: MouseEventInit = {}) {
  act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: Math.round(x), clientY: Math.round(y), button: 0, ...init })); });
}
/** A right-click as the WebView delivers it: the press, the release, then the context menu. */
function rightClick(el: Element, x: number, y: number) {
  fire(el, 'pointerdown', x, y, { button: 2, buttons: 2 });
  fire(el, 'pointerup', x, y, { button: 2 });
  fire(el, 'contextmenu', x, y, { button: 2 });
}
function press(key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  act(() => { document.body.dispatchEvent(event); });
  return event;
}
function activate(selector: string) { act(() => { host!.querySelector(selector)!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); }); }
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
function chip(label: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('.kfmenu .kfm-chip')].find((c) => {
    const glyph = c.querySelector('.kfm-glyph')?.textContent ?? '';
    return (c.textContent ?? '').slice(glyph.length) === label;
  });
  if (!found) throw new Error(`no chip "${label}" in the dialog`);
  return found;
}
function item(text: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('.kfmenu .item')].find((i) => (i.textContent ?? '').includes(text));
  if (!found) throw new Error(`no item "${text}" in the dialog`);
  return found;
}
const lane = (id: string) => E.kfTracks.find((t) => t.id === id)!;
function laneRow(id: string): KfPlacedRow { return kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === id)!; }
const X = (b: number) => kfB2x(b, kfGeom(canvas)!);
const Y = (id: string, v: number) => { const row = laneRow(id); return row.top + 6 + (1 - v) * (row.h - 12); };
function rightClickKey(id: string, key: KfPoint) { rightClick(canvas, X(key[0]), Y(id, key[1])); }
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const logSince = (mark: number) => logEntries().filter((e) => e.id > mark);

/** Lanes on the song (and in its data, as the app keeps them), optionally a LINKed vec2 "Pos" over x and y. */
function setLanes(tracks: KfTrack[], vec2 = false) {
  const groups: ParameterGroup[] = vec2 ? [{
    id: 'pos', label: 'Pos', kind: 'vec2', linkKeyEdits: true,
    components: (['x', 'y'] as const).map((id) => ({ id: 'c' + id, label: id.toUpperCase(), scalarTrackId: id, units: '', authoredRange: [0, 1] as [number, number], constantValue: 0 })),
  }] : [];
  act(() => {
    E.kfTracks = tracks; songDataFor('kf-g1').kfTracks = tracks;
    E.paramGroups = groups; songDataFor('kf-g1').paramGroups = groups;
    useApp.getState().setKfSel(tracks[0].id);
    refreshKeyframes();
  });
}
const t = (id: string, keys: KfPoint[], name = id.toUpperCase()): KfTrack => ({ id, name, addr: '', color: '#ff4d8f', smooth: false, keys });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  while (undoDepth()) discardLastUndo();
  songDataFor('kf-g1').analysis = analysis();
  setActiveSong('kf-g1');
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

describe('S1: SPREAD with LINK keeps a component\'s cut whole and in its order', () => {
  it('the review\'s case: every X key selected, SPREAD — Y\'s stacked cut on the moving beat lands on 4 in its order', () => {
    setLanes([t('x', [[0, 0.1], [3, 0.5], [8, 0.9]]), t('y', [[0, 0.2], [3, 0.6], [3, 0.95, 'stepped'], [8, 0.3]])], true);
    act(() => { selectKeys([...lane('x').keys]); });
    const [cutA, cutB] = [lane('y').keys[1], lane('y').keys[2]];
    const depth = undoDepth();
    rightClickKey('x', lane('x').keys[1]);
    expect(useApp.getState().kfMenu?.target).toBe('key');
    expect(kfUi.multi.size).toBe(3);
    click(chip('SPREAD'));
    expect(lane('x').keys).toEqual([[0, 0.1], [4, 0.5], [8, 0.9]]);
    expect(lane('y').keys).toEqual([[0, 0.2], [4, 0.6], [4, 0.95, 'stepped'], [8, 0.3]]);
    expect(lane('y').keys[1]).toBe(cutA);                            // the very keys, in their order
    expect(lane('y').keys[2]).toBe(cutB);
    expect(undoDepth()).toBe(depth + 1);                               // one step
  });

  it('X\'s own cut 3.99 / 4 with only X@4 selected: distributeKeys moves the cut whole, and Y\'s cut with it', () => {
    setLanes([t('x', [[0, 0.1], [3.99, 0.3], [4, 0.5], [8, 0.9]]), t('y', [[0, 0.2], [3.99, 0.35], [4, 0.6], [8, 0.7]])], true);
    const [x0, , x4, x8] = lane('x').keys;
    act(() => { selectKeys([x0, x4, x8]); });
    rightClickKey('x', x4);
    click(chip('SPREAD'));
    expect(lane('x').keys.map((k) => k[0])).toEqual([0, 4, 4.01, 8]);
    expect(lane('y').keys.map((k) => k[0])).toEqual([0, 4, 4.01, 8]);
    expect(lane('y').keys.map((k) => k[1])).toEqual([0.2, 0.35, 0.6, 0.7]);
  });

  it('a bigger move: X\'s cut 2.99 / 3 spread to 4 — every component key of it travels by the cut\'s move, on the 1e-3 grid', () => {
    setLanes([t('x', [[0, 0.1], [2.99, 0.3], [3, 0.5], [8, 0.9]]), t('y', [[0, 0.2], [2.99, 0.35], [3, 0.6], [8, 0.7]])], true);
    const [x0, , x3, x8] = lane('x').keys;
    act(() => { selectKeys([x0, x3, x8]); });
    rightClickKey('x', x3);
    click(chip('SPREAD'));
    expect(lane('x').keys.map((k) => k[0])).toEqual([0, 4, 4.01, 8]);
    expect(lane('y').keys.map((k) => k[0])).toEqual([0, 4, 4.01, 8]);
    for (const k of lane('y').keys) expect(Math.round(k[0] * 1000) / 1000).toBe(k[0]);
  });

  it('a lane SPREAD leaves as it was leaves its components as they were: no partner moves, no undo step', () => {
    // X's units are {0} {2} {3.99 4} {8} and the selection covers {0} {2} {8}: X@2 would go to 4, onto X's own cut —
    // distributeKeys refuses the lane, so no key of it moves and nothing tied to one does
    setLanes([t('x', [[0, 0.1], [2, 0.2], [3.99, 0.3], [4, 0.5], [8, 0.9]]), t('y', [[0, 0.2], [2, 0.25], [3.99, 0.35], [4, 0.6], [8, 0.7]])], true);
    const [x0, x2, , , x8] = lane('x').keys;
    act(() => { selectKeys([x0, x2, x8]); });
    const depth = undoDepth();
    rightClickKey('x', x2);
    click(chip('SPREAD'));
    expect(lane('x').keys.map((k) => k[0])).toEqual([0, 2, 3.99, 4, 8]);
    expect(lane('y').keys.map((k) => k[0])).toEqual([0, 2, 3.99, 4, 8]);
    expect(undoDepth()).toBe(depth);                                   // nothing changed: no step
  });

  it('with LINK off the other component stays', () => {
    setLanes([t('x', [[0, 0.1], [3, 0.5], [8, 0.9]]), t('y', [[0, 0.2], [3, 0.6], [3, 0.95, 'stepped'], [8, 0.3]])], true);
    act(() => { E.paramGroups[0].linkKeyEdits = false; selectKeys([...lane('x').keys]); });
    rightClickKey('x', lane('x').keys[1]);
    click(chip('SPREAD'));
    expect(lane('x').keys.map((k) => k[0])).toEqual([0, 4, 8]);
    expect(lane('y').keys).toEqual([[0, 0.2], [3, 0.6], [3, 0.95, 'stepped'], [8, 0.3]]);
  });
});

describe('S2: REVERSE with LINK takes a component whose cut partner lies just outside the span', () => {
  it('the review\'s case: X@4 and X@8 reversed — Y reverses over 4..8 with them (as 0.23.0 did), nothing refused', () => {
    setLanes([t('x', [[0, 0.1], [4, 0.5], [8, 0.9]]), t('y', [[0, 0.2], [3.99, 0.3], [4, 0.6], [8, 0.7]])], true);
    const [, x4, x8] = lane('x').keys;
    act(() => { selectKeys([x4, x8]); });
    const mark = lastLogId();
    const depth = undoDepth();
    rightClickKey('x', x4);
    click(chip('REVERSE'));
    expect(logSince(mark).some((e) => e.msg.includes('no keys at both ends'))).toBe(false);
    expect(lane('x').keys.map((k) => [k[0], k[1]])).toEqual([[0, 0.1], [4, 0.9], [8, 0.5]]);
    expect(lane('y').keys.map((k) => [k[0], k[1]])).toEqual([[0, 0.2], [3.99, 0.3], [4, 0.7], [8, 0.6]]);
    expect(undoDepth()).toBe(depth + 1);
  });

  it('a partner inside the span is mirrored with its matched key: Y\'s cut 4 / 4.01 lands on 7.99 / 8, still a cut', () => {
    setLanes([t('x', [[0, 0.1], [4, 0.5], [8, 0.9]]), t('y', [[0, 0.2], [4, 0.6], [4.01, 0.3], [8, 0.7]])], true);
    const [, x4, x8] = lane('x').keys;
    act(() => { selectKeys([x4, x8]); });
    rightClickKey('x', x4);
    click(chip('REVERSE'));
    expect(lane('y').keys.map((k) => [k[0], k[1]])).toEqual([[0, 0.2], [4, 0.7], [7.99, 0.3], [8, 0.6]]);
  });

  it('the selected lane\'s own cut at an end of the span (8 / 8.001): the component that keys that beat once still reverses', () => {
    setLanes([t('x', [[0, 0.1], [4, 0.5], [8, 0.9], [8.001, 0.2]]), t('y', [[0, 0.2], [4, 0.6], [8, 0.7]])], true);
    const [, x4, x8, x8b] = lane('x').keys;
    act(() => { selectKeys([x4, x8, x8b]); });
    const mark = lastLogId();
    rightClickKey('x', x4);
    click(chip('REVERSE'));
    expect(logSince(mark).some((e) => e.msg.includes('no keys at both ends'))).toBe(false);
    expect(lane('y').keys.map((k) => [k[0], k[1]])).toEqual([[0, 0.2], [4, 0.7], [8, 0.6]]);
  });

  it('the same cut at the start of the span (3.999 / 4)', () => {
    setLanes([t('x', [[0, 0.1], [3.999, 0.3], [4, 0.5], [8, 0.9]]), t('y', [[0, 0.2], [4, 0.6], [8, 0.7]])], true);
    const [, x3, x4, x8] = lane('x').keys;
    act(() => { selectKeys([x3, x4, x8]); });
    const mark = lastLogId();
    rightClickKey('x', x8);
    click(chip('REVERSE'));
    expect(logSince(mark).some((e) => e.msg.includes('no keys at both ends'))).toBe(false);
    expect(lane('y').keys.map((k) => [k[0], k[1]])).toEqual([[0, 0.2], [4, 0.7], [8, 0.6]]);
  });

  it('a component whose keys at the span\'s ends are missing is still left out, and named', () => {
    setLanes([t('x', [[0, 0.1], [4, 0.5], [8, 0.9]]), t('y', [[0, 0.2], [4, 0.6], [6, 0.7]])], true);
    const [, x4, x8] = lane('x').keys;
    act(() => { selectKeys([x4, x8]); });
    const mark = lastLogId();
    rightClickKey('x', x4);
    click(chip('REVERSE'));
    expect(logSince(mark).some((e) => e.msg.includes('Y has no keys at both ends'))).toBe(true);
    expect(lane('y').keys).toEqual([[0, 0.2], [4, 0.6], [6, 0.7]]);
  });
});

describe('S3: an undo in the middle of a drag gives back the selection its press cleared', () => {
  const ORIGINAL: KfPoint[] = [[6, 0.2], [12, 0.8], [18, 0.4], [24, 0.6]];
  beforeEach(() => { setLanes([t('dim', JSON.parse(JSON.stringify(ORIGINAL)) as KfPoint[], 'Dimmer'), t('hue', [[6, 0.5]], 'Hue')]); });

  it('the review\'s case: {dim@6, dim@12} selected, dim@18 pressed and dragged, cancelled — dim@18 back, {dim@6, dim@12} selected again', () => {
    const [a, b, c] = lane('dim').keys;
    act(() => { selectKeys([a, b]); });
    const depth = undoDepth();
    fire(canvas, 'pointerdown', X(18), Y('dim', 0.4));
    expect(kfUi.drag?.key).toBe(c);
    fire(canvas, 'pointermove', X(18) + 20, Y('dim', 0.4));
    expect(kfUi.multi.size).toBe(0);                                   // the press on a key outside the selection cleared it
    let r = false;
    act(() => { r = cancelKfGestures(); });
    expect(r).toBe(true);
    expect(lane('dim').keys).toEqual(ORIGINAL);
    expect(lane('dim').keys[2]).toBe(c);
    expect(new Set(kfUi.multi)).toEqual(new Set([a, b]));
    expect(kfUi.keySel).toBeNull();
    expect(undoDepth()).toBe(depth);
  });

  it('Ctrl+Z mid-drag: the same, through the keyboard', () => {
    const [a, b] = lane('dim').keys;
    act(() => { selectKeys([a, b]); });
    fire(canvas, 'pointerdown', X(18), Y('dim', 0.4));
    fire(canvas, 'pointermove', X(18) + 20, Y('dim', 0.4));
    press('z', { ctrlKey: true });
    expect(lane('dim').keys).toEqual(ORIGINAL);
    expect(new Set(kfUi.multi)).toEqual(new Set([a, b]));
    fire(canvas, 'pointerup', X(18) + 40, Y('dim', 0.4));
    expect(lane('dim').keys).toEqual(ORIGINAL);
    expect(new Set(kfUi.multi)).toEqual(new Set([a, b]));
  });

  it('dragged away and back, cancelled: nothing moved, but the cleared selection coming back is a change — true', () => {
    const [a, b] = lane('dim').keys;
    act(() => { selectKeys([a, b]); });
    fire(canvas, 'pointerdown', X(18), Y('dim', 0.4));
    fire(canvas, 'pointermove', X(18) + 20, Y('dim', 0.4));
    fire(canvas, 'pointermove', X(18), Y('dim', 0.4));
    let r = false;
    act(() => { r = cancelKfGestures(); });
    expect(r).toBe(true);
    expect(new Set(kfUi.multi)).toEqual(new Set([a, b]));
  });

  it('ONE selected key replaced by the press: cancelled, that key is selected again', () => {
    const [a, , c] = lane('dim').keys;
    act(() => { selectKey(lane('dim'), a); });
    fire(canvas, 'pointerdown', X(18), Y('dim', 0.4));
    expect(kfUi.keySel?.key).toBe(c);
    fire(canvas, 'pointermove', X(18) + 20, Y('dim', 0.4));
    let r = false;
    act(() => { r = cancelKfGestures(); });
    expect(r).toBe(true);
    expect(lane('dim').keys).toEqual(ORIGINAL);
    expect(kfUi.keySel?.key).toBe(a);
  });

  it('a completed drag keeps what the press made of the selection (the dragged key alone)', () => {
    const [a, b, c] = lane('dim').keys;
    act(() => { selectKeys([a, b]); });
    fire(canvas, 'pointerdown', X(18), Y('dim', 0.4));
    fire(canvas, 'pointermove', X(19), Y('dim', 0.4));
    fire(canvas, 'pointerup', X(19), Y('dim', 0.4));
    expect(kfUi.multi.size).toBe(0);
    expect(kfUi.keySel?.key).toBe(c);
  });

  it('a press that never left its dead zone is a click: the selection it made stays, false', () => {
    const [a, b, c] = lane('dim').keys;
    act(() => { selectKeys([a, b]); });
    fire(canvas, 'pointerdown', X(18), Y('dim', 0.4));
    fire(canvas, 'pointermove', X(18) + 1, Y('dim', 0.4));
    let r = true;
    act(() => { r = cancelKfGestures(); });
    expect(r).toBe(false);
    expect(kfUi.multi.size).toBe(0);
    expect(kfUi.keySel?.key).toBe(c);
  });
});

describe('S4: a 0.001 cut is a cut to a double-click and to the LANE dialog', () => {
  const CUT: KfPoint[] = [[4, 0.5], [7.999, 0.2, 'linear'], [8, 0.9, 'linear'], [12, 0.5]];
  beforeEach(() => { setLanes([t('dim', JSON.parse(JSON.stringify(CUT)) as KfPoint[], 'Dimmer'), t('hue', [[6, 0.5]], 'Hue')]); });

  it('the review\'s case: a double-click that snaps onto the cut\'s landing key adds nothing and sets nothing, the log says why', () => {
    const at = { x: X(8.1), y: Y('dim', 0.5) };
    expect(kfHit(at.x, at.y, canvas)?.bi).toBe(-1);                    // empty space: no key under the pointer
    const depth = undoDepth();
    const mark = lastLogId();
    fire(canvas, 'dblclick', at.x, at.y);
    expect(lane('dim').keys).toEqual(CUT);
    expect(undoDepth()).toBe(depth);
    expect(logSince(mark).some((e) => e.msg.includes('cut') && e.msg.includes('beat 8'))).toBe(true);
  });

  it('the same cut with its first key on the grid (8 / 8.001): refused too', () => {
    const cut: KfPoint[] = [[4, 0.5], [8, 0.2, 'linear'], [8.001, 0.9, 'linear'], [12, 0.5]];
    setLanes([t('dim', JSON.parse(JSON.stringify(cut)) as KfPoint[], 'Dimmer'), t('hue', [[6, 0.5]], 'Hue')]);
    fire(canvas, 'dblclick', X(7.9), Y('dim', 0.55));
    expect(lane('dim').keys).toEqual(cut);
  });

  it('SNAP off, a hair beside the cut: no third key in it; beside a lone key a new key makes a cut, as one is drawn', () => {
    act(() => { useApp.getState().setKfSnap(false); E.kfZoom = 60; E.kfOff = 7.5; refreshKeyframes(); });   // a beat is 400 px
    const depth = undoDepth();
    fire(canvas, 'dblclick', X(8.01), Y('dim', 0.55));
    expect(lane('dim').keys).toEqual(CUT);
    expect(undoDepth()).toBe(depth);
    act(() => { lane('dim').keys = [[4, 0.5], [8, 0.9, 'linear'], [12, 0.5]]; refreshKeyframes(); });
    fire(canvas, 'dblclick', X(8.01), Y('dim', 0.55));
    expect(lane('dim').keys.map((k) => k[0])).toEqual([4, 8, 8.01, 12]);
  });

  it('between two keys that are no cut (8 and 8.03, farther apart than a cut unit): an ordinary new key', () => {
    act(() => { useApp.getState().setKfSnap(false); E.kfZoom = 60; E.kfOff = 7.5; refreshKeyframes(); });
    act(() => { lane('dim').keys = [[4, 0.5], [8, 0.2, 'linear'], [8.03, 0.9, 'linear'], [12, 0.5]]; refreshKeyframes(); });
    const mark = lastLogId();
    fire(canvas, 'dblclick', X(8.015), Y('dim', 0.55));
    expect(lane('dim').keys.map((k) => k[0])).toEqual([4, 8, 8.015, 8.03, 12]);
    expect(logSince(mark).some((e) => e.msg.includes('a cut sits'))).toBe(false);
  });

  it('one lone key on the beat still takes the value', () => {
    const lone: KfPoint[] = [[4, 0.5], [8, 0.9, 'linear'], [12, 0.5]];
    setLanes([t('dim', JSON.parse(JSON.stringify(lone)) as KfPoint[], 'Dimmer'), t('hue', [[6, 0.5]], 'Hue')]);
    const k = lane('dim').keys[1];
    fire(canvas, 'dblclick', X(8.1), Y('dim', 0.5));
    expect(lane('dim').keys).toHaveLength(3);
    expect(k[1]).toBeLessThan(0.6);
  });

  it('the LANE dialog on that beat offers no key: "A cut sits at beat 8", and clicking it does nothing', () => {
    act(() => { useApp.getState().setKfMenu({ x: 40, y: 40, trId: 'dim', beat: 8.1, value: 0.5, target: 'lane', from: 'canvas' }); });
    const depth = undoDepth();
    const it = item('A cut sits at beat 8');
    expect(() => item('Set the key at beat 8')).toThrow();
    click(it);
    expect(lane('dim').keys).toEqual(CUT);
    expect(undoDepth()).toBe(depth);
  });

  it('the LANE dialog on a lone key\'s beat still sets it', () => {
    const lone: KfPoint[] = [[4, 0.5], [8, 0.9, 'linear'], [12, 0.5]];
    setLanes([t('dim', JSON.parse(JSON.stringify(lone)) as KfPoint[], 'Dimmer'), t('hue', [[6, 0.5]], 'Hue')]);
    act(() => { useApp.getState().setKfMenu({ x: 40, y: 40, trId: 'dim', beat: 8.1, value: 0.5, target: 'lane', from: 'canvas' }); });
    click(item('Set the key at beat 8 to 0.50'));
    expect(lane('dim').keys[1]).toEqual([8, 0.5, 'linear']);
  });
});

describe('S5: the LANE dialog\'s Delete lane is no pick', () => {
  beforeEach(() => { setLanes([t('dim', [[6, 0.2, 'linear'], [12, 0.8, 'linear']], 'Dimmer'), t('hue', [[6, 0.5]], 'Hue')]); });

  it('the review\'s case: HUE picked, deleted from its dialog — DIMMER takes over as an automatic selection, F from the WAVEFORM keys nothing', () => {
    act(() => { useApp.getState().setKfSel('hue'); });
    rightClick(host!.querySelector('[data-kf-lane="hue"]')!, 5, 150);
    expect(useApp.getState().kfMenu).toMatchObject({ target: 'lane', trId: 'hue' });
    click(item('Delete lane'));
    expect(E.kfTracks.map((tr) => tr.id)).toEqual(['dim']);
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: true });
    const depth = undoDepth();
    activate('[data-wf]');
    seekTo(15);
    press('f');
    expect(lane('dim').keys).toHaveLength(2);
    expect(undoDepth()).toBe(depth);
  });
});
