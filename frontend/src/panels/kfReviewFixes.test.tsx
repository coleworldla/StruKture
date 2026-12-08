/**
 * The KEYFRAMES review findings, one test (or more) per fixed id — each reproduces the review's
 * SCENARIO and asserts the fixed behaviour, so it fails on the behaviour the review described.
 * Pure findings call the engine directly; the rest drive the real panel in jsdom (the harness of
 * shell/kfMenus.test.tsx and panels/kfGestures.test.tsx). editor-9 (a lost release: a pointermove
 * with buttons === 0) is not here — jsdom has no PointerEvent, so that path cannot be reached.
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
import { drawKf, expandLane, kfB2x, kfBendHandleAt, kfBoxGeom, kfGeom, kfUi, selectKey, selectKeys, type KfPlacedRow } from '@/engine/drawKf';
import { copyKeys, pasteKeysAt, refreshKeyframes, trackBaseAt } from '@/engine/keyframes';
import { undoDepth } from '@/engine/notes';
import { sampleKeys } from '@/engine/parameterEvaluation';
import { alignValues, distributeKeys, insertKeyOnCurve, invertValues, keyStarts, mirrorMode, modeForNewKey, normalizeValues, nudgeKeys, reverseKeys, setKeyBeat, setKeyValue, setTrackModes, strokeKeys, thinKeys, transformKeys } from '@/engine/kfEdit';
import { findGroup, kfRows } from '@/engine/parameterGroups';
import { useProject } from '@/engine/projectStore';
import { PROJECT_SCHEMA } from '@/engine/project';
import { handleMcpRequest } from '@/engine/mcp';
import { logEntries } from '@/log/log';
import { isScrubbing, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';

// ---------------------------------------------------------------------------------------------
// the harness: a 400 × 216 canvas, a 60-beat song (120 BPM, 30 s) — a beat is 6⅔ px, beat 6 at x 40.
// The BPM strip is hidden, so the lanes start at y 16; two lanes share the 200 px below it.
// ---------------------------------------------------------------------------------------------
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
      <div data-panel-key="waveform"><div className="elsewhere">another panel</div></div>
      <KfMenu />
    </>
  );
}

function mount() {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<Harness />); });
  act(() => { refreshKeyframes(); });
  canvas = host.querySelector('canvas')!;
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
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  act(() => { document.body.dispatchEvent(event); });
  return event;
}
function click(el: Element) { act(() => { (el as HTMLElement).click(); }); }

const lane = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const dim = () => lane('dim');
const hue = () => lane('hue');
function laneRow(id: string): KfPlacedRow {
  return kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === id)!;
}
const Y = (trId: string, v: number) => { const row = laneRow(trId); return row.top + 6 + (1 - v) * (row.h - 12); };
const X = (b: number) => kfB2x(b, kfGeom(canvas)!);
function keyXY(trId: string, key: KfPoint) { return { x: X(key[0]), y: Y(trId, key[1]) }; }
function curveXY(trId: string, beat: number) { return { x: X(beat), y: Y(trId, trackBaseAt(lane(trId), beat)) }; }
function rightClickKey(trId: string, key: KfPoint) { const p = keyXY(trId, key); rightClick(canvas, p.x, p.y); }
/** KEYFRAMES becomes the active panel (a right press in the ruler corner: no scrub, no menu) */
function activate() { fire(canvas, 'pointerdown', 395, 5, { button: 2 }); fire(canvas, 'pointerup', 395, 5, { button: 2 }); }

const dialog = () => document.querySelector<HTMLElement>('.kfmenu');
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
function marquee(x0: number, y0: number, x1: number, y1: number) {
  fire(canvas, 'pointerdown', x0, y0, { shiftKey: true });
  fire(canvas, 'pointermove', x1, y1, { shiftKey: true });
  fire(canvas, 'pointerup', x1, y1, { shiftKey: true });
}
/** Type into a number field the way a user does (React sees an input event), without committing. */
function typeInto(input: HTMLInputElement, text: string) {
  act(() => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const inspectorFields = () => [...host!.querySelectorAll<HTMLInputElement>('.kf-insp .kfm-num input[type=text]')];
/** The log lines written since `mark` (an entry id). */
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const logSince = (mark: number) => logEntries().filter((e) => e.id > mark);

/** Put these lanes on the song (and re-lay the canvas and the list). */
function setLanes(tracks: KfTrack[], groups: ParameterGroup[] = []) {
  act(() => {
    E.kfTracks = tracks;
    songDataFor('kf-review').kfTracks = tracks;
    E.paramGroups = groups;
    songDataFor('kf-review').paramGroups = groups;
    refreshKeyframes();
  });
}
/** A vec2 parameter "Pos" over lanes x and y. */
function vec2(xKeys: KfPoint[], yKeys: KfPoint[], o: { link?: boolean; collapsed?: boolean } = {}) {
  setLanes([
    { id: 'x', name: 'X', addr: '', color: '#ff0000', smooth: false, keys: xKeys },
    { id: 'y', name: 'Y', addr: '', color: '#00ff00', smooth: false, keys: yKeys },
  ], [{
    id: 'pos', label: 'Pos', kind: 'vec2', linkKeyEdits: !!o.link, collapsed: o.collapsed,
    components: [
      { id: 'cx', label: 'X', scalarTrackId: 'x', units: '', authoredRange: [0, 1], constantValue: 0 },
      { id: 'cy', label: 'Y', scalarTrackId: 'y', units: '', authoredRange: [0, 1], constantValue: 0 },
    ],
  }]);
  act(() => { useApp.getState().setKfSel('x'); refreshKeyframes(); });
}
const beats = (keys: KfPoint[]) => keys.map((k) => k[0]);
const copyOf = (keys: KfPoint[]) => JSON.parse(JSON.stringify(keys)) as KfPoint[];

const ORIGINAL_DIM: KfPoint[] = [[6, 0.2], [12, 0.8], [18, 0.4], [24, 0.6]];

describe('in the KEYFRAMES panel', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
    songDataFor('kf-review').analysis = analysis();
    setActiveSong('kf-review');
    E.kfTracks = [
      { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: copyOf(ORIGINAL_DIM) },
      { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: true, keys: [[6, 0.5]] },
    ];
    songDataFor('kf-review').kfTracks = E.kfTracks;
    E.paramGroups = [];
    songDataFor('kf-review').paramGroups = E.paramGroups;
    E.lanes = [{ name: 'Low', color: '#f00' }];
    setNotes([]);
    E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
    kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
    useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfMenu: null, snSel: null, edMenu: null, kfDraw: false });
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
    document.querySelectorAll('.st-scrim').forEach((el) => el.remove());
    vi.restoreAllMocks(); vi.unstubAllGlobals();
  });

  it('integrity-6: the wheel over the lane list scrolls the rows without marking the project unsaved', () => {
    act(() => {
      E.kfTracks.push(...[1, 2, 3, 4, 5].map((n) => ({ id: `extra${n}`, name: `Extra ${n}`, addr: '', color: '#fff', smooth: true, keys: [] as KfPoint[] })));
      refreshKeyframes();
    });
    act(() => { useProject.setState({ dirty: false }); });
    const list = document.querySelector('.kf-tracks')!;
    const before = E.kfScrollY;
    act(() => { list.dispatchEvent(new WheelEvent('wheel', { deltaY: 40, bubbles: true })); });
    expect(E.kfScrollY).toBeGreaterThan(before);
    expect(useProject.getState().dirty).toBe(false);
  });

  describe('dialog-ops-1 / editor-3: text typed in the inspector never lands on another key', () => {
    it('dialog-ops-1: a BEAT typed for key A, then a click on key B — B stays where it is, the field shows B', () => {
      const [, a, b] = dim().keys;                                     // A = [12, 0.8], B = [18, 0.4]
      act(() => { selectKey(dim(), a); });
      const typed = inspectorFields()[0];
      typeInto(typed, '32');
      const p = keyXY('dim', b);
      fire(canvas, 'pointerdown', p.x, p.y);                          // the selection moves to B on pointerdown …
      expect(kfUi.keySel?.key).toBe(b);
      // … and the field loses focus afterwards (mousedown's default action): the blur must not commit '32' to B
      act(() => { typed.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
      act(() => { inspectorFields()[0].dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
      fire(canvas, 'pointerup', p.x, p.y);
      expect(b).toEqual([18, 0.4]);
      expect(a).toEqual([12, 0.8]);
      expect(inspectorFields()[0].value).toBe('18');                  // the field now shows B's own beat, not the text typed for A
    });

    it('editor-3: a VALUE typed for key A, then a click on key B — B keeps its value', () => {
      const [, a, b] = dim().keys;
      act(() => { selectKey(dim(), a); });
      const typed = inspectorFields()[1];
      typeInto(typed, '0.9');
      const depth = undoDepth();
      const p = keyXY('dim', b);
      fire(canvas, 'pointerdown', p.x, p.y);
      act(() => { typed.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
      act(() => { inspectorFields()[1].dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
      fire(canvas, 'pointerup', p.x, p.y);
      expect(b[1]).toBe(0.4);
      expect(a[1]).toBe(0.8);
      expect(undoDepth()).toBe(depth);
      expect(inspectorFields()[1].value).toBe('0.400');                  // (0.24.0: a VALUE field shows three decimals)
    });
  });

  describe('dialog-ops-3: the LANE dialog\'s "Add a key here" never silently replaces keys', () => {
    beforeEach(() => {
      setLanes([
        { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: true, keys: [[6, 0.2, 'linear'], [16, 0.2, 'linear'], [16, 0.9, 'linear'], [24, 0.6, 'linear']] },
        { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: true, keys: [[6, 0.5]] },
      ]);
    });

    it('over a cut (right-click on its vertical jump) the item is off and changes nothing', () => {
      const before = JSON.stringify(dim().keys);
      rightClick(canvas, X(16.05), Y('dim', 0.55));
      expect(useApp.getState().kfMenu?.target).toBe('lane');
      const it0 = item('A cut sits at beat 16');
      expect(it0.classList.contains('off')).toBe(true);
      const depth = undoDepth();
      click(it0);
      expect(JSON.stringify(dim().keys)).toBe(before);
      expect(undoDepth()).toBe(depth);
    });

    it('over a single key it SETS that key\'s value, keeping the key and its mode (and says so in the log)', () => {
      const k = dim().keys[0];                                         // [6, 0.2, 'linear']
      rightClick(canvas, X(6.15), Y('dim', 0.8));
      expect(useApp.getState().kfMenu?.target).toBe('lane');
      const mark = lastLogId();
      click(item('Set the key at beat 6 to'));
      expect(dim().keys).toHaveLength(4);
      expect(dim().keys[0]).toBe(k);                                   // the same key, not a new one in its place
      expect(k[0]).toBe(6);
      expect(k[1]).toBeCloseTo(0.8, 1);
      expect(k[2]).toBe('linear');
      expect(logSince(mark).some((e) => e.msg.includes('key @ beat 6'))).toBe(true);
    });

    it('on empty space the new key carries the mode of the segment it lands in (integrity-7 / editor-12 too)', () => {
      rightClick(canvas, X(20), Y('dim', 0.1));
      expect(useApp.getState().kfMenu?.target).toBe('lane');
      click(item('Add a key here (beat 20'));
      const k = dim().keys.find((x) => x[0] === 20)!;
      expect(k).toBeDefined();
      expect(k[2]).toBe('linear');                                     // not mode-less (which would play SMOOTH on this lane)
    });
  });

  describe('dialog-ops-4: REVERSE and SPREAD honour LINK', () => {
    it('REVERSE: a component whose keys do not cover the same span is left as it was, with a warn line — never torn from its partner', () => {
      vec2([[0, 0.1], [4, 0.5], [8, 0.9]], [[0, 0.2], [4, 0.6], [12, 0.3]], { link: true });
      const X0 = lane('x').keys[0];
      act(() => { selectKeys([...lane('x').keys]); });
      rightClickKey('x', lane('x').keys[1]);
      expect(useApp.getState().kfMenu?.target).toBe('key');
      const mark = lastLogId();
      click(chip('REVERSE'));
      expect(X0[0]).toBe(8);                                           // X mirrored inside 0…8
      expect(beats(lane('y').keys)).toEqual([0, 4, 12]);               // Y not mirrored inside 0…4 (its partner's span is 0…8)
      expect(lane('y').keys.map((k) => k[1])).toEqual([0.2, 0.6, 0.3]);
      expect(logSince(mark).some((e) => e.level === 'warn' && e.msg.includes('REVERSE'))).toBe(true);
    });

    it('REVERSE: where the component covers the same span, it is reversed with its partner', () => {
      vec2([[0, 0.1], [4, 0.5], [8, 0.9]], [[0, 0.2], [4, 0.6], [8, 0.3]], { link: true });
      const [x0] = lane('x').keys;
      const [y0] = lane('y').keys;
      act(() => { selectKeys([...lane('x').keys]); });
      rightClickKey('x', lane('x').keys[1]);
      click(chip('REVERSE'));
      expect(x0[0]).toBe(8);
      expect(y0[0]).toBe(8);                                           // still keyed together with X's key
    });

    it('SPREAD: the LINKed components\' keys move with their partners by the same amount', () => {
      vec2([[0, 0.1], [1, 0.5], [2, 0.9], [8, 0.2]], [[0, 0.2], [1, 0.6], [2, 0.3]], { link: true });
      act(() => { selectKeys([...lane('x').keys]); });
      rightClickKey('x', lane('x').keys[3]);
      expect(useApp.getState().kfMenu?.target).toBe('key');
      click(chip('SPREAD'));
      expect(beats(lane('x').keys)).toEqual([0, 2.667, 5.333, 8]);
      expect(beats(lane('y').keys)).toEqual([0, 2.667, 5.333]);       // Y@1 stays with X@1, Y@2 with X@2
    });
  });

  describe('dialog-ops-6 / integrity-2: SEGMENT › Insert a key on the curve', () => {
    it('on a SMOOTH (mode-less, smooth lane) segment the curve does not change, every new key has a mode, the log says it', () => {
      setLanes([
        { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: copyOf(ORIGINAL_DIM) },
        { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: true, keys: [[30, 0], [50, 1]] },
      ]);
      const probe = Array.from({ length: 81 }, (_, i) => 30 + i * 0.25);
      const before = probe.map((b) => trackBaseAt(hue(), b));
      const at = curveXY('hue', 35);
      rightClick(canvas, at.x, at.y);
      expect(useApp.getState().kfMenu?.target).toBe('segment');
      const mark = lastLogId();
      click(item('Insert a key on the curve at beat 35'));
      expect(hue().keys.length).toBeGreaterThanOrEqual(3);
      expect(hue().keys.some((k) => Math.abs(k[0] - 35) < 1e-9)).toBe(true);
      probe.forEach((b, i) => expect(Math.abs(trackBaseAt(hue(), b) - before[i])).toBeLessThan(2e-3));
      expect(hue().keys.slice(0, -1).every((k) => typeof k[2] === 'string' && k[2].length > 0)).toBe(true);
      expect(logSince(mark).some((e) => e.msg.includes('key inserted on the curve'))).toBe(true);
    });
  });

  describe('dialog-ops-7: a chip or a field that changes nothing leaves no undo step', () => {
    it('TOP a second time, then AVG on keys already equal: no undo step', () => {
      const [k0, k1] = dim().keys;
      act(() => { selectKeys([k0, k1]); });
      rightClickKey('dim', k0);
      const depth = undoDepth();
      click(chip('TOP'));
      expect(undoDepth()).toBe(depth + 1);
      expect([k0[1], k1[1]]).toEqual([0.8, 0.8]);
      click(chip('TOP'));
      click(chip('AVG'));
      click(chip('BOTTOM'));
      expect(undoDepth()).toBe(depth + 1);
    });

    it('1.5 typed into VALUE on a key already at 1: clamped to what it is — no undo step, no unsaved mark', () => {
      const k = dim().keys[1];
      k[1] = 1;
      act(() => { selectKey(dim(), k); });
      const value = inspectorFields()[1];
      typeInto(value, '1.5');
      const depth = undoDepth();
      act(() => { useProject.setState({ dirty: false }); });
      act(() => { value.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
      expect(k).toEqual([12, 1]);
      expect(undoDepth()).toBe(depth);
      expect(useProject.getState().dirty).toBe(false);
    });
  });

  describe('dialog-ops-8: ALL SEGMENTS › LINEAR on a lane whose keys are all linear still flips the default — as an undoable edit', () => {
    it('takes an undo step and the lane default goes linear', () => {
      setLanes([
        { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: true, keys: [[6, 0.2, 'linear'], [12, 0.8, 'linear'], [18, 0.4, 'linear']] },
        { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: true, keys: [[6, 0.5]] },
      ]);
      rightClick(canvas, X(50), Y('dim', 0.5));
      expect(useApp.getState().kfMenu?.target).toBe('lane');
      const depth = undoDepth();
      click(chip('LINEAR'));
      expect(dim().smooth).toBe(false);
      expect(undoDepth()).toBe(depth + 1);
    });
  });

  describe('dialog-ops-9: QUANTIZE says in the log when it merged a key away', () => {
    it('a selected key landing on an unselected one is removed — with a warn line', () => {
      setLanes([
        { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[4, 0.2], [4.2, 0.9], [12, 0.8]] },
        { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: true, keys: [[6, 0.5]] },
      ]);
      rightClickKey('dim', dim().keys[1]);
      expect(useApp.getState().kfMenu?.key).toBe(dim().keys[1]);
      const mark = lastLogId();
      click(chip('QUANTIZE ½ BEAT'));                                  // (0.24.0: the chip names the GRID)
      expect(dim().keys).toEqual([[4, 0.2], [12, 0.8]]);
      expect(logSince(mark).some((e) => e.level === 'warn' && e.msg.includes('merged away'))).toBe(true);
    });
  });

  describe('dialog-ops-10: "at the playhead" means the playhead when the item is clicked', () => {
    it('Duplicate names no stale beat and lands at the playhead of the click', () => {
      seekTo(5);                                                       // beat 10 when the dialog opens
      const k1 = dim().keys[1];
      rightClickKey('dim', k1);
      const dup = item('Duplicate at the playhead');
      expect(dup.textContent).not.toMatch(/beat/);
      seekTo(10);                                                      // beat 20 when it is clicked
      click(dup);
      expect(dim().keys.some((k) => k[0] === 20 && k[1] === 0.8)).toBe(true);
      expect(dim().keys.some((k) => k[0] === 10 && k[1] === 0.8)).toBe(false);
    });

    it('the PARAMETER dialog opened from the list keys every component at the playhead of the click, not of the opening', () => {
      vec2([[0, 0.1], [40, 0.9]], [[0, 0.2], [40, 0.6]]);
      seekTo(5);
      const header = host!.querySelector('.kf-group')!;
      fire(header, 'contextmenu', 5, 20, { button: 2 });
      expect(useApp.getState().kfMenu?.target).toBe('parameter');
      const it0 = item('Key every component at the playhead');
      seekTo(10);
      click(it0);
      expect(beats(lane('x').keys)).toEqual([0, 20, 40]);
      expect(beats(lane('y').keys)).toEqual([0, 20, 40]);
    });
  });

  describe('dialog-ops-11: the dialog stays on screen when its body grows', () => {
    it('re-clamps when its size changes, and caps its height at what is left below its top', () => {
      const observers: { cb: () => void; els: Element[] }[] = [];
      vi.stubGlobal('ResizeObserver', class {
        els: Element[] = [];
        constructor(public cb: () => void) { observers.push(this); }
        observe(el: Element) { this.els.push(el); }
        disconnect() { this.els = []; }
      });
      let h = 450;
      vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) { return this.classList?.contains('kfmenu') ? h : 0; });
      const k = hue().keys[0];                                         // [6, 0.5] — drawn at y 166, low on the screen
      rightClickKey('hue', k);
      const box = dialog()!;
      expect(box.style.top).toBe('166px');                             // 166 + 450 fits in the 700 px workspace
      expect(box.style.maxHeight).toBe(`${700 - 166 - 4}px`);
      h = 600;                                                          // a row mounts (BEND …): the body is taller now
      const mine = observers.filter((o) => o.els.includes(box));
      expect(mine.length).toBeGreaterThan(0);
      act(() => { for (const o of mine) o.cb(); });
      expect(box.style.top).toBe(`${700 - 600 - 4}px`);
      expect(box.style.maxHeight).toBe(`${700 - 96 - 4}px`);
    });
  });

  describe('dialog-ops-12: a dialog whose key went away closes', () => {
    it('THIN removing the right-clicked key closes the dialog instead of turning it into the LANE dialog', () => {
      setLanes([
        { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[6, 0.2], [12, 0.4], [18, 0.6], [24, 0.8]] },
        { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: true, keys: [[6, 0.5]] },
      ]);
      act(() => { selectKeys([...dim().keys]); });
      const k1 = dim().keys[1];
      rightClickKey('dim', k1);
      expect(useApp.getState().kfMenu?.key).toBe(k1);
      click(chip('THIN'));
      expect(dim().keys).not.toContain(k1);
      expect(useApp.getState().kfMenu).toBeNull();
      expect(dialog()).toBeNull();
    });
  });

  describe('editor-1 / integrity-3: a song switch in the middle of a gesture leaves the old song exactly as it was', () => {
    function secondSong() {
      songDataFor('kf-review-next').analysis = analysis();
      songDataFor('kf-review-next').kfTracks = [{ id: 'dim', name: 'Other', addr: '', color: '#fff', smooth: true, keys: [[3, 0.5], [9, 0.1]] }];
      songDataFor('kf-review-next').paramGroups = [];
    }
    const oldLanes = () => songDataFor('kf-review').kfTracks;

    it('a transform-box stretch: the old lane is back where it started, sorted, and no undo step is left', () => {
      secondSong();
      const k0 = keyXY('dim', dim().keys[0]); const k2 = keyXY('dim', dim().keys[2]);
      marquee(k0.x - 10, 20, k2.x + 5, 110);
      expect(kfUi.multi.size).toBe(3);
      const box = kfBoxGeom(kfGeom(canvas)!)!;
      const hy = (box.y0 + box.y1) / 2;
      const depth = undoDepth();
      const far = X(30) + 9;
      fire(canvas, 'pointerdown', box.x1, hy);
      fire(canvas, 'pointermove', X(21) + 9, hy);
      expect(beats(dim().keys)).toEqual([6, 13.5, 21, 24]);           // the stretch is under way
      act(() => { setActiveSong('kf-review-next'); });
      fire(canvas, 'pointermove', far, hy);                            // past the key at 24 of the OLD lane
      fire(canvas, 'pointerup', far, hy);
      expect(oldLanes()[0].keys).toEqual(ORIGINAL_DIM);
      expect(undoDepth()).toBe(depth);
      expect(songDataFor('kf-review-next').kfTracks[0].keys).toEqual([[3, 0.5], [9, 0.1]]);
    });

    it('a pencil stroke: the old lane is as it was, nothing of it is selected, no undo step is left', () => {
      secondSong();
      act(() => { useApp.getState().setKfDraw(true); });
      const depth = undoDepth();
      fire(canvas, 'pointerdown', X(30), Y('hue', 0.2));
      for (let b = 30.25; b <= 33; b += 0.25) fire(canvas, 'pointermove', X(b), Y('hue', 0.2));
      expect(hue().keys.length).toBeGreaterThan(1);                    // it is drawing
      const xs = [34, 36, 38, 40].map(X); const y = Y('hue', 0.9);
      act(() => { setActiveSong('kf-review-next'); });
      for (const x of xs) fire(canvas, 'pointermove', x, y);
      fire(canvas, 'pointerup', xs[3], y);
      expect(oldLanes()[1].keys).toEqual([[6, 0.5]]);
      expect(kfUi.multi.size).toBe(0);
      expect(undoDepth()).toBe(depth);
      expect(songDataFor('kf-review-next').kfTracks[0].keys).toEqual([[3, 0.5], [9, 0.1]]);
    });

    it('an Alt-drag bend: the old segment keeps its mode', () => {
      secondSong();
      const depth = undoDepth();
      const b = 15, y = Y('dim', trackBaseAt(dim(), b));
      fire(canvas, 'pointerdown', X(b), y, { altKey: true });
      fire(canvas, 'pointermove', X(b), y + 20, { altKey: true });
      expect(dim().keys[1][2]).toBeDefined();                          // it is bending
      act(() => { setActiveSong('kf-review-next'); });
      fire(canvas, 'pointermove', X(b), y + 40, { altKey: true });
      fire(canvas, 'pointerup', X(b), y + 40, { altKey: true });
      expect(JSON.stringify(oldLanes()[0].keys)).toBe(JSON.stringify(ORIGINAL_DIM));
      expect(undoDepth()).toBe(depth);
    });

    it('an additive (ctrl) marquee: the old song\'s keys are not put back into the selection', () => {
      secondSong();
      const p0 = keyXY('dim', dim().keys[0]);
      fire(canvas, 'pointerdown', p0.x, p0.y, { ctrlKey: true }); fire(canvas, 'pointerup', p0.x, p0.y, { ctrlKey: true });
      expect(kfUi.multi.size).toBe(1);
      fire(canvas, 'pointerdown', X(10), 20, { ctrlKey: true });
      fire(canvas, 'pointermove', X(20), 110, { ctrlKey: true });
      expect(kfUi.multi.size).toBeGreaterThan(1);
      act(() => { setActiveSong('kf-review-next'); });
      fire(canvas, 'pointermove', X(26), 110, { ctrlKey: true });
      expect(kfUi.multi.size).toBe(0);
      fire(canvas, 'pointerup', X(26), 110, { ctrlKey: true });
      expect(kfUi.multi.size).toBe(0);
    });
  });

  describe('editor-2: a press that trembles bends, stretches and draws nothing', () => {
    beforeEach(() => {
      setLanes([
        { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[6.3, 0.2], [12.3, 0.8], [18.3, 0.4], [24, 0.6]] },
        { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: true, keys: [[30, 0], [50, 1]] },
      ]);
    });

    it('an Alt-press + a 1 px move on a SMOOTH segment changes nothing', () => {
      const before = JSON.stringify(hue().keys);
      const depth = undoDepth();
      fire(canvas, 'pointerdown', X(40), 150, { altKey: true });
      fire(canvas, 'pointermove', X(40) + 1, 150, { altKey: true });
      fire(canvas, 'pointerup', X(40) + 1, 150, { altKey: true });
      expect(JSON.stringify(hue().keys)).toBe(before);
      expect(undoDepth()).toBe(depth);
    });

    it('a press on the bend handle + a 1 px move changes nothing', () => {
      act(() => { useApp.getState().setKfSel('hue'); refreshKeyframes(); });
      const hx = X(40), hy = Y('hue', trackBaseAt(hue(), 40));
      expect(kfBendHandleAt(Math.round(hx), Math.round(hy), canvas)).not.toBeNull();
      const before = JSON.stringify(hue().keys);
      const depth = undoDepth();
      fire(canvas, 'pointerdown', hx, hy);
      fire(canvas, 'pointermove', hx + 1, hy);
      fire(canvas, 'pointerup', hx + 1, hy);
      expect(JSON.stringify(hue().keys)).toBe(before);
      expect(undoDepth()).toBe(depth);
    });

    it('with SNAP on and a box edge off the grid, a 1 px tremble on a handle does not snap (rescale) the selection', () => {
      act(() => { selectKeys(dim().keys.slice(0, 3)); });
      const box = kfBoxGeom(kfGeom(canvas)!)!;
      const hy = (box.y0 + box.y1) / 2;
      const before = JSON.stringify(dim().keys);
      const depth = undoDepth();
      fire(canvas, 'pointerdown', box.x1, hy);
      fire(canvas, 'pointermove', box.x1 + 1, hy);
      fire(canvas, 'pointerup', box.x1 + 1, hy);
      expect(JSON.stringify(dim().keys)).toBe(before);
      expect(undoDepth()).toBe(depth);
    });

    it('DRAW with SNAP: jitter inside a few px writes no key', () => {
      act(() => { useApp.getState().setKfDraw(true); });
      const before = JSON.stringify(hue().keys);
      const depth = undoDepth();
      const x = X(40), y = 190;
      fire(canvas, 'pointerdown', x, y);
      for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [1, 1], [0, -1]]) fire(canvas, 'pointermove', x + dx, y + dy);
      fire(canvas, 'pointerup', x, y);
      expect(JSON.stringify(hue().keys)).toBe(before);
      expect(undoDepth()).toBe(depth);
    });
  });

  describe('editor-4: a bend handle is drawn wherever one can be grabbed', () => {
    it('a 34 px segment draws its handle (and it can be grabbed); a 30 px one has neither', () => {
      setLanes([
        { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[10, 0.2], [15.1, 0.8], [19.6, 0.2]] },
        { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: true, keys: [[6, 0.5]] },
      ]);
      expect(X(15.1) - X(10)).toBeCloseTo(34, 6);
      expect(X(19.6) - X(15.1)).toBeCloseTo(30, 6);
      const arcs: number[][] = [];
      const store: Record<string | symbol, unknown> = {};
      const ctx = new Proxy(store, {
        get: (t, p) => (p === 'arc' ? (...a: number[]) => { arcs.push(a); } : p in t ? t[p] : () => undefined),
        set: (t, p, v) => { t[p] = v; return true; },
      });
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
      drawKf(canvas, 'dim');
      const mid1 = X(12.55), mid2 = X(17.35);
      expect(arcs.some((a) => Math.abs(a[0] - mid1) < 0.01)).toBe(true);
      expect(arcs.some((a) => Math.abs(a[0] - mid2) < 0.01)).toBe(false);
      expect(kfBendHandleAt(mid1, Y('dim', trackBaseAt(dim(), 12.55)), canvas)).not.toBeNull();
      expect(kfBendHandleAt(mid2, Y('dim', trackBaseAt(dim(), 17.35)), canvas)).toBeNull();
    });
  });

  describe('editor-5: Ctrl-A never selects keys that are not drawn', () => {
    it('on a lane of a collapsed parameter it opens the parameter first, then selects', () => {
      vec2([[0, 0.1], [8, 0.5], [16, 0.9]], [[0, 0.2], [8, 0.6]], { collapsed: true });
      act(() => { useApp.getState().setKfSel('x'); });
      expect(kfRows().some((r) => r.kind === 'track' && r.track.id === 'x')).toBe(false);
      activate();
      press('a', { ctrlKey: true });
      expect(findGroup('pos')!.collapsed).toBe(false);
      expect(kfUi.multi.size).toBe(3);
      const drawn = new Set(kfRows().flatMap((r) => (r.kind === 'track' ? r.track.keys : [])));
      expect([...kfUi.multi].every((k) => drawn.has(k))).toBe(true);
    });

    it('KEY on a collapsed parameter\'s header opens it before selecting the keys it made', () => {
      vec2([[0, 0.1], [40, 0.9]], [[0, 0.2], [40, 0.6]], { collapsed: true });
      seekTo(10);
      const key = [...host!.querySelectorAll<HTMLElement>('.kf-group .kf-gbtn')].find((b) => b.textContent === 'KEY')!;
      click(key);
      expect(findGroup('pos')!.collapsed).toBe(false);
      expect(kfUi.multi.size).toBe(2);
      const drawn = new Set(kfRows().flatMap((r) => (r.kind === 'track' ? r.track.keys : [])));
      expect([...kfUi.multi].every((k) => drawn.has(k))).toBe(true);
    });
  });

  describe('editor-7: the resize grip of a lane shown alone changes nothing', () => {
    it('EXPAND, then a drag on the grip: the weight stays, no undo step', () => {
      act(() => { expandLane('dim'); });
      expect(kfGeom(canvas)!.rows).toHaveLength(1);
      const grip = host!.querySelector('[data-kf-lane="dim"] .kf-lrsz')!;
      const depth = undoDepth();
      fire(grip, 'pointerdown', 5, 210);
      fire(grip, 'pointermove', 5, 215);
      fire(grip, 'pointermove', 5, 260);
      fire(grip, 'pointerup', 5, 260);
      expect(dim().h).toBeUndefined();
      expect(undoDepth()).toBe(depth);
      act(() => { expandLane(null); });
      expect(laneRow('dim').h).toBe(laneRow('hue').h);
    });
  });

  describe('editor-8: gestures that end where they began leave no undo step and no unsaved mark', () => {
    it('a key dragged away and back', () => {
      const k = dim().keys[1];
      const p = keyXY('dim', k);
      const depth = undoDepth();
      act(() => { useProject.setState({ dirty: false }); });
      fire(canvas, 'pointerdown', p.x, p.y);
      fire(canvas, 'pointermove', p.x, p.y - 10);
      expect(k[1]).toBeGreaterThan(0.8);                               // it moved
      fire(canvas, 'pointermove', p.x, p.y);
      fire(canvas, 'pointerup', p.x, p.y);
      expect(k).toEqual([12, 0.8]);
      expect(undoDepth()).toBe(depth);
      expect(useProject.getState().dirty).toBe(false);
    });

    it('an Alt-drag of a key (it deletes nothing, it moves nothing) does not mark the project unsaved', () => {
      const k = dim().keys[3];
      const p = keyXY('dim', k);
      act(() => { useProject.setState({ dirty: false }); });
      fire(canvas, 'pointerdown', p.x, p.y, { altKey: true });
      fire(canvas, 'pointermove', p.x + 10, p.y, { altKey: true });
      fire(canvas, 'pointerup', p.x + 10, p.y, { altKey: true });
      expect(dim().keys).toContain(k);
      expect(useProject.getState().dirty).toBe(false);
    });

    it('a bend dragged back to the mode it started with', () => {
      dim().keys[1][2] = 'linear';
      const depth = undoDepth();
      const b = 15, y = Y('dim', trackBaseAt(dim(), b));
      fire(canvas, 'pointerdown', X(b), y, { altKey: true });
      fire(canvas, 'pointermove', X(b), y + 20, { altKey: true });
      expect(dim().keys[1][2]).not.toBe('linear');
      fire(canvas, 'pointermove', X(b), y, { altKey: true });
      fire(canvas, 'pointerup', X(b), y, { altKey: true });
      expect(dim().keys[1][2]).toBe('linear');
      expect(undoDepth()).toBe(depth);
    });

    it('a lane height dragged away and back', () => {
      const grip = host!.querySelector('[data-kf-lane="dim"] .kf-lrsz')!;
      const depth = undoDepth();
      fire(grip, 'pointerdown', 5, 110);
      fire(grip, 'pointermove', 5, 160);
      expect(dim().h).toBeGreaterThan(1);
      fire(grip, 'pointermove', 5, 110);
      fire(grip, 'pointerup', 5, 110);
      expect(dim().h).toBeUndefined();
      expect(undoDepth()).toBe(depth);
    });
  });

  describe('editor-10: a press on a selected key\'s diamond grabs the key, not the box handle over it', () => {
    it('the peak of a 3-key selection, pressed just above its centre, moves the selection in time', () => {
      const k0 = keyXY('dim', dim().keys[0]); const k2 = keyXY('dim', dim().keys[2]);
      marquee(k0.x - 10, 20, k2.x + 5, 110);
      expect(kfUi.multi.size).toBe(3);
      const peak = dim().keys[1];                                      // [12, 0.8]: the box's top edge is 9 px above it
      const p = keyXY('dim', peak);
      fire(canvas, 'pointerdown', p.x, p.y - 3);
      expect(kfUi.boxDrag).toBeNull();
      expect(kfUi.drag?.key).toBe(peak);
      fire(canvas, 'pointermove', p.x + 20, p.y - 3);
      fire(canvas, 'pointerup', p.x + 20, p.y - 3);
      expect(beats(dim().keys)).toEqual([9, 15, 21, 24]);
    });
  });

  describe('editor-11: KEYFRAMES shortcuts stay out of an app dialog\'s way', () => {
    it('the arrows do nothing while a .st-scrim is up, and nudge again once it is gone', () => {
      const k = dim().keys[1];
      act(() => { selectKey(dim(), k); });
      activate();
      const scrim = document.createElement('div'); scrim.className = 'st-scrim'; document.body.appendChild(scrim);
      const depth = undoDepth();
      press('ArrowRight'); press('ArrowUp', { shiftKey: true });
      expect(k).toEqual([12, 0.8]);
      expect(undoDepth()).toBe(depth);
      scrim.remove();
      press('ArrowRight');
      expect(k[0]).toBe(12.5);
    });
  });

  describe('editor-12: the double-click add', () => {
    beforeEach(() => {
      setLanes([
        { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: copyOf(ORIGINAL_DIM) },
        { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: true, keys: [[30, 0, 'linear'], [50, 1, 'linear']] },
      ]);
    });

    it('in a linear run of a smooth lane the new key is linear (not mode-less, which would play an S)', () => {
      fire(canvas, 'dblclick', X(40), 130);
      const k = hue().keys.find((x) => x[0] === 40)!;
      expect(k).toBeDefined();
      expect(k[2]).toBe('linear');
      expect(hue().keys).toHaveLength(3);
    });

    it('F at the playhead does the same', () => {
      act(() => { useApp.getState().setKfSel('hue'); });
      seekTo(20);                                                      // beat 40
      press('f');
      const k = hue().keys.find((x) => x[0] === 40)!;
      expect(k).toEqual([40, 0.5, 'linear']);
    });

    it('with DRAW on, a double-click adds (and deletes) nothing', () => {
      act(() => { useApp.getState().setKfDraw(true); });
      const before = JSON.stringify(hue().keys);
      const depth = undoDepth();
      fire(canvas, 'dblclick', X(40), 130);
      const k = keyXY('hue', hue().keys[0]);
      fire(canvas, 'dblclick', k.x, k.y);
      expect(JSON.stringify(hue().keys)).toBe(before);
      expect(undoDepth()).toBe(depth);
    });
  });

  describe('integrity-6: view-only actions do not mark the project unsaved', () => {
    it('the wheel over the canvas (zoom) does not', () => {
      act(() => { useProject.setState({ dirty: false }); });
      const zoom = E.kfZoom;
      act(() => { canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, clientX: 200, clientY: 100, bubbles: true, cancelable: true })); });
      expect(E.kfZoom).toBeGreaterThan(zoom);                         // it zoomed
      expect(useProject.getState().dirty).toBe(false);
    });

    it('the wheel over the canvas (scrolling rows that outgrew the panel) does not', () => {
      setLanes(Array.from({ length: 6 }, (_, i) => ({ id: `l${i}`, name: `L${i}`, addr: '', color: '#fff', smooth: true, keys: [[6, 0.5]] as KfPoint[] })));
      expect(kfGeom(canvas)!.scrollMax).toBeGreaterThan(0);
      act(() => { useProject.setState({ dirty: false }); });
      act(() => { canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 40, clientX: 200, clientY: 100, bubbles: true, cancelable: true })); });
      expect(E.kfScrollY).toBeGreaterThan(0);
      expect(useProject.getState().dirty).toBe(false);
    });

    it('the zoom buttons and FIT do not', () => {
      act(() => { useProject.setState({ dirty: false }); });
      const plus = [...host!.querySelectorAll<HTMLElement>('.sn-zbtn')].find((b) => b.textContent === '+')!;
      click(plus);
      expect(E.kfZoom).toBeGreaterThan(1);
      click([...host!.querySelectorAll<HTMLElement>('.sn-zfit')].find((b) => b.textContent === 'FIT')!);
      expect(E.kfZoom).toBe(1);
      expect(useProject.getState().dirty).toBe(false);
    });

    it('copying keys (the footer, Ctrl-C, the dialog\'s Copy) does not', () => {
      const k = dim().keys[1];
      act(() => { selectKey(dim(), k); });
      activate();
      act(() => { useProject.setState({ dirty: false }); });
      click([...host!.querySelectorAll<HTMLElement>('.sn-fbtn')].find((b) => (b.textContent ?? '').startsWith('COPY'))!);
      press('c', { ctrlKey: true });
      rightClickKey('dim', k);
      click(item('Copy key'));
      expect(useProject.getState().dirty).toBe(false);
    });

    it('Delete with a stale single selection deletes nothing, takes no undo step and does not mark the project unsaved', () => {
      activate();
      act(() => { kfUi.keySel = { trId: 'dim', i: 1, key: [99, 0.5] }; });
      const depth = undoDepth();
      act(() => { useProject.setState({ dirty: false }); });
      press('Delete');
      expect(dim().keys).toEqual(ORIGINAL_DIM);
      expect(undoDepth()).toBe(depth);
      expect(useProject.getState().dirty).toBe(false);
    });
  });

  describe('integrity-7: keys carry their shape from one lane to another', () => {
    it('keys copied from a linear-default lane paste onto a smooth-default lane still linear', () => {
      const [k0, k1] = dim().keys;                                     // mode-less on a linear lane: they play linear
      act(() => { copyKeys([k0, k1]); });
      let pasted: KfPoint[] = [];
      act(() => { pasted = pasteKeysAt(30, hue(), false); });
      expect(pasted.map((k) => k[2])).toEqual(['linear', 'linear']);
      expect(trackBaseAt(hue(), 31.5)).toBeCloseTo(0.2 + 0.6 * 0.25, 6); // linear, not smoothstep (0.294)
    });
  });
});

// ---------------------------------------------------------------------------------------------
// pure findings
// ---------------------------------------------------------------------------------------------
const tr = (keys: KfPoint[], smooth = true): KfTrack => ({ id: 't', name: 'T', addr: '', color: '#fff', smooth, keys });

describe('dialog-ops-2: strokeKeys — a later pass really wins', () => {
  it('SNAP off: an overdraw leaves no comb of the earlier pass inside what the later pass covered', () => {
    const pts: [number, number][] = [];
    for (let b = 0; b <= 4 + 1e-9; b += 0.037) pts.push([b, 0.2]);
    pts.push([4, 0.2]);
    for (let b = 4; b >= 2 - 1e-9; b -= 0.023) pts.push([b, 0.8]);
    const keys = strokeKeys([], pts, 1 / 16);
    const inside = keys.filter((k) => k[0] > 2.05 && k[0] <= 4 + 1e-9);
    expect(inside.length).toBeGreaterThan(0);
    expect(inside.every((k) => k[1] === 0.8)).toBe(true);
    expect(keys.filter((k) => k[0] < 1.95).every((k) => k[1] === 0.2)).toBe(true);
    expect(keys.every((k, i) => i === 0 || k[0] >= keys[i - 1][0])).toBe(true);
  });

  it('SNAP on over an anchored tempo grid: every key is on the tempo grid, the overdraw included', () => {
    const origin = 0.212;
    const onGrid = (b: number) => Math.abs(((b - origin) / 0.5) - Math.round((b - origin) / 0.5)) < 1e-6;
    const grid = (lo: number, hi: number) => { const out: number[] = []; for (let b = origin; b <= hi + 1; b += 0.5) if (b >= lo - 1) out.push(Math.round(b * 1000) / 1000); return out; };
    const pts: [number, number][] = [];
    for (let b = origin; b <= 4.212 + 1e-9; b += 0.5) pts.push([Math.round(b * 1000) / 1000, 0.2]);
    for (let b = 4.212; b >= 2.212 - 1e-9; b -= 1) pts.push([Math.round(b * 1000) / 1000, 0.8]);   // back over it, skipping lines
    const keys = strokeKeys([], pts, 0.5, grid);
    expect(keys.every((k) => onGrid(k[0]))).toBe(true);
    expect(keys.filter((k) => k[0] >= 2.212 - 1e-9).every((k) => k[1] === 0.8)).toBe(true);
    expect(keys.filter((k) => k[0] < 2.2).every((k) => k[1] === 0.2)).toBe(true);
  });
});

describe('dialog-ops-5: SPREAD never tears a cut and never carries a key past, or onto, one that is not moving', () => {
  it('a key between the selected ones would be jumped over: the lane stays, blocked', () => {
    const t = tr([[0, 0], [1, 0.1], [2, 0.2], [2.5, 0.9], [10, 0.5]]);
    const before = JSON.stringify(t.keys);
    const r = distributeKeys([t], [t.keys[0], t.keys[1], t.keys[2], t.keys[4]]);
    expect(r).toEqual({ moved: 0, blocked: 1 });
    expect(JSON.stringify(t.keys)).toBe(before);
  });

  it('a key would land on an unselected key\'s beat (a cut nobody drew): blocked', () => {
    const t = tr([[0, 0], [1, 1], [3, 0.3], [6, 0.5]]);
    const before = JSON.stringify(t.keys);
    const r = distributeKeys([t], [t.keys[0], t.keys[1], t.keys[3]]);
    expect(r.blocked).toBe(1);
    expect(r.moved).toBe(0);
    expect(JSON.stringify(t.keys)).toBe(before);
  });

  it('a cut the marquee caught only half of moves whole and stays a cut', () => {
    const t = tr([[0, 0], [2, 0.2], [2, 0.9], [8, 0.5]]);
    const r = distributeKeys([t], [t.keys[0], t.keys[1], t.keys[3]]);
    expect(r.blocked).toBe(0);
    expect(t.keys).toEqual([[0, 0], [4, 0.2], [4, 0.9], [8, 0.5]]);
  });
});

describe('dialog-ops-6 / integrity-2: insertKeyOnCurve keeps the curve', () => {
  const cases: { name: string; k0: KfPoint; smooth: boolean }[] = [
    { name: 'smooth', k0: [0, 0, 'smooth'], smooth: true },
    { name: 'easein', k0: [0, 0, 'easein'], smooth: true },
    { name: 'easeout', k0: [0, 0, 'easeout'], smooth: true },
    { name: 'bend:0.500', k0: [0, 0, 'bend:0.500'], smooth: true },
    { name: 'bend:-0.350', k0: [0, 0, 'bend:-0.350'], smooth: true },
    { name: 'mode-less on a smooth lane', k0: [0, 0], smooth: true },
    { name: 'mode-less on a linear lane', k0: [0, 0], smooth: false },
    { name: 'linear', k0: [0, 0, 'linear'], smooth: true },
    { name: 'stepped', k0: [0, 0, 'stepped'], smooth: true },
  ];
  for (const c of cases) {
    it(`${c.name}: a key at beat 2 of [0 → 8], the curve within 2e-3 everywhere, every key it wrote with a mode`, () => {
      const t = tr([[...c.k0] as KfPoint, [8, 1], [12, 0.4, 'linear']], c.smooth);
      const k0 = t.keys[0];
      const probe = Array.from({ length: 121 }, (_, i) => i * 0.1);
      const before = probe.map((b) => sampleKeys(t.keys, b, t.smooth));
      const nk = insertKeyOnCurve(t, 2);
      expect(nk).not.toBeNull();
      expect(nk![0]).toBe(2);
      expect(t.keys[0]).toBe(k0);                                      // the start key keeps its identity
      expect(t.keys).toContain(nk);
      let worst = 0;
      probe.forEach((b, i) => { worst = Math.max(worst, Math.abs(sampleKeys(t.keys, b, t.smooth) - before[i])); });
      expect(worst).toBeLessThan(2e-3);
      // what the insert wrote (the start key and the keys it put inside the segment) carries a mode of its own
      expect(t.keys.filter((k) => k[0] < 8).every((k) => typeof k[2] === 'string' && k[2].length > 0)).toBe(true);
      expect(t.keys.every((k, i) => i === 0 || k[0] >= t.keys[i - 1][0])).toBe(true);
    });
  }

  it('a beat not strictly inside a segment gives null and changes nothing', () => {
    const t = tr([[0, 0], [8, 1]]);
    expect(insertKeyOnCurve(t, 0)).toBeNull();
    expect(insertKeyOnCurve(t, 9)).toBeNull();
    expect(t.keys).toEqual([[0, 0], [8, 1]]);
  });
});

describe('dialog-ops-7: edits count only real changes', () => {
  it('align / normalise / invert / spread on what is already so report 0', () => {
    expect(alignValues([[0, 0.5], [1, 0.5]] as KfPoint[], 'top')).toBe(0);
    expect(alignValues([[0, 0.5], [1, 0.5]] as KfPoint[], 'average')).toBe(0);
    expect(normalizeValues([[0, 0], [1, 1]] as KfPoint[])).toBe(0);
    expect(invertValues([[0, 0.5]] as KfPoint[])).toBe(0);
    const t = tr([[0, 0], [2, 1], [4, 0], [6, 1]]);
    expect(distributeKeys([t], t.keys)).toEqual({ moved: 0, blocked: 0 });
  });

  it('and the ones that do change still count', () => {
    expect(alignValues([[0, 0.2], [1, 0.5]] as KfPoint[], 'top')).toBe(1);
    expect(invertValues([[0, 0.2], [1, 0.5]] as KfPoint[])).toBe(1);
  });

  it('setKeyValue / setKeyBeat return false when the clamp leaves the key where it is', () => {
    const k: KfPoint = [60, 1];
    const t = tr([[0, 0], k]);
    expect(setKeyValue(k, 1.5)).toBe(false);
    expect(setKeyValue(k, 1)).toBe(false);
    expect(setKeyBeat(t, k, 999, 60)).toBe(false);
    expect(setKeyBeat(t, k, 60.0001, 60)).toBe(false);
    expect(k).toEqual([60, 1]);
    expect(setKeyValue(k, 0.5)).toBe(true);
    expect(setKeyBeat(t, k, 30, 60)).toBe(true);
    expect(k).toEqual([30, 0.5]);
  });
});

describe('dialog-ops-8: setTrackModes counts the lane default it flips', () => {
  it('every key already linear on a smooth lane: 1, and the default is linear', () => {
    const t = tr([[0, 0, 'linear'], [4, 1, 'linear']], true);
    expect(setTrackModes(t, 'linear')).toBe(1);
    expect(t.smooth).toBe(false);
    expect(setTrackModes(t, 'linear')).toBe(0);                        // a second time: nothing left to change
  });

  it('every key already smooth on a linear lane: 1, and the default is smooth', () => {
    const t = tr([[0, 0, 'smooth'], [4, 1, 'smooth']], false);
    expect(setTrackModes(t, 'smooth')).toBe(1);
    expect(t.smooth).toBe(true);
  });
});

describe('editor-1 / integrity-3 (defence): keys no lane holds are never written', () => {
  it('transformKeys refuses a start key held by no lane of `tracks`', () => {
    const other = tr([[0, 0], [4, 1], [8, 0.5]]);
    const mine = tr([[1, 0.2], [2, 0.3]]);
    const starts = keyStarts(other.keys.slice(0, 2));
    const before = JSON.stringify(other.keys);
    expect(transformKeys([mine], starts, { b0: 0, b1: 4, v0: 0, v1: 1 }, { b0: 0, b1: 20, v0: 0, v1: 1 }, 60)).toBe(false);
    expect(JSON.stringify(other.keys)).toBe(before);
  });

  it('nudgeKeys moves only keys a lane of `tracks` holds', () => {
    const other = tr([[0, 0], [4, 1]]);
    const mine = tr([[1, 0.2], [2, 0.3]]);
    expect(nudgeKeys([mine], keyStarts(other.keys), 1, 0, 60)).toBe(0);
    expect(other.keys).toEqual([[0, 0], [4, 1]]);
    expect(nudgeKeys([mine], keyStarts([...other.keys, mine.keys[0]]), 1, 0, 60)).toBe(1);
    expect(mine.keys[0]).toEqual([2, 0.2]);
    expect(other.keys).toEqual([[0, 0], [4, 1]]);
  });
});

describe('editor-12 / integrity-7: modeForNewKey spells out the mode a new key needs', () => {
  it('the mode of the segment it lands in, else the lane default spelled out', () => {
    const t = tr([[0, 0, 'bend:0.350'], [8, 1, 'stepped'], [12, 0], [16, 1]], true);
    expect(modeForNewKey(t, 4)).toBe('bend:0.350');
    expect(modeForNewKey(t, 10)).toBe('stepped');
    expect(modeForNewKey(t, 14)).toBe('smooth');                       // a mode-less key on a smooth lane plays smooth
    expect(modeForNewKey(t, 20)).toBe('smooth');                       // past the last key: the default, spelled out
    expect(modeForNewKey(tr([[0, 0], [8, 1]], false), 4)).toBe('linear');
    expect(modeForNewKey(tr([], false), 4)).toBe('linear');
  });
});

describe('dialog-ops-4 (support): REVERSE plays a segment backwards exactly', () => {
  it('mirrorMode trades ease-in and ease-out and turns a bend the other way', () => {
    expect(mirrorMode('easein')).toBe('easeout');
    expect(mirrorMode('easeout')).toBe('easein');
    expect(mirrorMode('bend:0.350')).toBe('bend:-0.350');
    expect(mirrorMode('bend:-0.35')).toBe('bend:0.350');
    expect(mirrorMode('bend:0.1234')).toBe('bend:-0.1234');            // hand-made: every digit kept
    expect(mirrorMode('smooth')).toBe('smooth');
    expect(mirrorMode(undefined)).toBeUndefined();
  });

  it('a lane with a bend and an ease reversed plays at from + to − b what it played at b', () => {
    const t = tr([[0, 0, 'bend:0.350'], [4, 1, 'easein'], [10, 0.3, 'linear'], [16, 0.8]], true);
    const before = (b: number) => sampleKeys(copy, b, true);
    const copy = copyOf(t.keys);
    expect(reverseKeys([t], t.keys)).toBe(4);
    for (let b = 0; b <= 16; b += 0.25) expect(sampleKeys(t.keys, 16 - b, true)).toBeCloseTo(before(b), 9);
  });
});

describe('generator-4 (kfEdit.thinKeys): thinning is measured against the original, and a long run is fast', () => {
  it('a 100-beat lane of 1600 collinear keys thins to its two ends fast (the cubic version took ~1 s here)', () => {
    const n = 1600;
    const t = tr(Array.from({ length: n }, (_, i) => [i / 16, i / (n - 1), 'linear'] as KfPoint), true);
    const t0 = performance.now();
    const removed = thinKeys(t, 0.004);
    const ms = performance.now() - t0;
    expect(removed).toBeGreaterThanOrEqual(n - 8);                    // a key every THIN_SPAN original keys stays on a long straight run
    expect(t.keys.length).toBeLessThanOrEqual(8);
    expect(ms).toBeLessThan(400);
  });

  it('what is left stays within the tolerance of the ORIGINAL lane everywhere (the error never adds up)', () => {
    const keys = Array.from({ length: 513 }, (_, i) => { const b = i / 16; return [b, Math.round((0.5 + 0.45 * Math.sin(b / 5)) * 1000) / 1000, 'linear'] as KfPoint; });
    const orig = copyOf(keys);
    const t = tr(keys, true);
    const removed = thinKeys(t, 0.004);
    expect(removed).toBeGreaterThan(300);
    let worst = 0;
    for (let b = 0; b <= 32; b += 1 / 64) worst = Math.max(worst, Math.abs(sampleKeys(t.keys, b, true) - sampleKeys(orig, b, true)));
    expect(worst).toBeLessThanOrEqual(0.004 + 1e-9);
    expect(t.keys[0]).toEqual(orig[0]);
    expect(t.keys[t.keys.length - 1]).toEqual(orig[orig.length - 1]);
  });
});

describe('integrity-4: a project with bends says it is newer to an older build', () => {
  it('PROJECT_SCHEMA is 5 or later', () => {
    expect(PROJECT_SCHEMA).toBeGreaterThanOrEqual(5);
  });
});

// ---------------------------------------------------------------------------------------------
// integrity-5: the MCP keyframe tools keep modes
// ---------------------------------------------------------------------------------------------
describe('integrity-5: MCP get_keyframes / set_keyframes keep every shape through a round trip', () => {
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
    return { ...r, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
  };
  beforeEach(() => {
    useApp.setState({ songs: [], activeSong: 0 });
    usePrefs.setState({ mcpDev: false });
    const i = useApp.getState().addSong({ name: 'Round Trip', dur: 30, bpm: 120, nEv: 0, source: '' });
    const song = useApp.getState().songs[i];
    const d = songDataFor(song.id);
    d.analysis = analysis();
    d.kfTracks = [{ id: 'kt1', name: 'Beam', addr: '', color: '#fff', smooth: true, keys: [[0, 0, 'bend:0.350'], [8, 1, 'stepped'], [16, 0.2], [24, 0.6]] }];
    d.paramGroups = [];
    setActiveSong(song.id);
  });

  it('get_keyframes spells every segment\'s mode out, bends whole', async () => {
    const got = (await call('get_keyframes')).value as { id: string; keys: unknown[][] }[];
    expect(got[0].keys).toEqual([[0, 0, 'bend:0.350'], [8, 1, 'stepped'], [16, 0.2, 'smooth'], [24, 0.6]]);
  });

  it('read, scale the values, write back with replace: the bend, the step and the rest are what they were', async () => {
    const got = (await call('get_keyframes')).value as { keys: [number, number, string?][] }[];
    const scaled = got[0].keys.map((k) => (k.length > 2 ? [k[0], k[1] * 0.5, k[2]] : [k[0], k[1] * 0.5]));
    const r = await call('set_keyframes', { track: 'Beam', keys: scaled, replace: true });
    expect(r.isError).toBe(false);
    const keys = E.kfTracks[0].keys;
    // the rest keep the spelling they had — none: replace=true once spelled out every mode the lane only had by default
    expect(keys.map((k) => k[2])).toEqual(['bend:0.350', 'stepped', undefined, undefined]);
    expect(keys.map((k) => k[1])).toEqual([0, 0.5, 0.1, 0.3]);
    const again = (await call('get_keyframes')).value as { keys: unknown[][] }[];
    expect(again[0].keys[0]).toEqual([0, 0, 'bend:0.350']);
  });

  it('a mode-less key written onto a bend key\'s beat keeps the bend; beats land on the 1e-3 grid', async () => {
    await call('set_keyframes', { track: 'Beam', keys: [[0, 0.3], [12.34567, 0.5]] });
    const keys = E.kfTracks[0].keys;
    expect(keys[0]).toEqual([0, 0.3, 'bend:0.350']);
    const mid = keys.find((k) => Math.abs(k[0] - 12.346) < 1e-9)!;
    expect(mid).toBeDefined();
    expect(mid[2]).toBe('stepped');                                     // it lands inside the stepped segment 8 → 16
  });

  it('a new lane made by set_keyframes is one undo step, and an unknown mode is refused', async () => {
    const depth = undoDepth();
    const made = await call('set_keyframes', { track: 'Strobe', keys: [[0, 1, 'bend:0.2'], [4, 0]] });
    expect(made.isError).toBe(false);
    expect(undoDepth()).toBe(depth + 1);
    const strobe = E.kfTracks.find((t) => t.name === 'Strobe')!;
    expect(strobe.keys[0]).toEqual([0, 1, 'bend:0.200']);
    const bad = await call('set_keyframes', { track: 'Beam', keys: [[1, 0.5, 'wobble']] });
    expect(bad.isError).toBe(true);
  });
});

describe('the last two review fixes', () => {
  it('generator-4 (kfEdit): THIN of a 400-beat lane of 6400 keys is linear — well under a second — and never adds error', () => {
    const keys: KfPoint[] = [];
    for (let i = 0; i < 6400; i++) keys.push([i / 16, Math.round((i / 6400) * 1000) / 1000, 'linear']);
    const tr: KfTrack = { id: 't', name: 'T', addr: '', color: '#fff', smooth: false, keys: keys.map((k) => [...k] as KfPoint) };
    const t0 = performance.now();
    thinKeys(tr, 0.004);
    expect(performance.now() - t0).toBeLessThan(600);
    expect(tr.keys.length).toBeLessThan(64);
    for (let b = 0; b <= 399.9; b += 0.37) expect(Math.abs(sampleKeys(tr.keys, b, false) - sampleKeys(keys, b, false))).toBeLessThanOrEqual(0.004 + 1e-9);
  });
});
