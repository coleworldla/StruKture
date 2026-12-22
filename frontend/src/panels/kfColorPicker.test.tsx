/**
 * The color picker over the lanes [0.65.0]: there while a parameter with its COLOR STRIP on is selected. What a press on
 * it writes is engine/kfColorHand.test.ts; here are the band, its controls, the STRIP switch and + COLOR.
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
import { kfB2x, kfGeom, kfUi, selectKeys } from '@/engine/drawKf';
import { colorKeys, hasStrip } from '@/engine/kfColor';
import { releaseColor, useColorRec } from '@/engine/kfColorHand';
import { refreshKeyframes } from '@/engine/keyframes';
import { undoDepth } from '@/engine/notes';
import { useFillers } from '@/engine/fillers';
import { isScrubbing, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';
import { auditHoverHelp } from '@/shell/hoverHelpContent';

const rect = { left: 0, top: 0, width: 400, height: 416, right: 400, bottom: 416, x: 0, y: 0, toJSON: () => ({}) };
// the picker's square and its bars: 100 px each way at 1000, 0
const pad = { left: 1000, top: 0, width: 100, height: 100, right: 1100, bottom: 100, x: 1000, y: 0, toJSON: () => ({}) };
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
  return (<><div data-panel-key="keyframes"><KeyframesPanel /></div><KfMenu /></>);
}
function fire(el: Element | Window, type: string, x: number, y: number, init: MouseEventInit = {}) {
  act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: Math.round(x), clientY: Math.round(y), button: 0, ...init })); });
}
const click = (el: Element) => fire(el, 'click', 0, 0);
function press(key: string, init: KeyboardEventInit = {}) {
  act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })); });
}
function typeIn(input: HTMLInputElement, text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
}
const $ = <T extends Element = HTMLElement>(q: string) => host!.querySelector<T>(q);
const picker = () => $('[data-kf-color]');
const button = (text: RegExp, within: ParentNode = host!) => [...within.querySelectorAll<HTMLElement>('.kf-cbtn, .sn-fbtn, .kf-gbtn, .item')].find((b) => text.test(b.textContent ?? ''))!;
const lane = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const wash = () => E.paramGroups.find((g) => g.id === 'wash')!;
const X = (b: number) => kfB2x(b, kfGeom(canvas)!);
const select = (id: string | null) => act(() => { useApp.getState().setKfSel(id); });
const pick = (beat: number) => act(() => { selectKeys(colorKeys(wash()).filter((k) => k.beat === beat).flatMap((k) => k.keys) as KfPoint[]); });

function song(group: Partial<ParameterGroup> = {}) {
  const keys: Record<string, KfPoint[]> = { r: [[10, 1, 'linear'], [20, 0, 'linear']], g: [[10, 0, 'linear'], [20, 1, 'linear']], b: [[10, 0, 'linear'], [20, 0, 'linear']], a: [] };
  const wash: KfTrack[] = ['r', 'g', 'b', 'a'].map((id, i) => ({ id, name: `Wash ${id.toUpperCase()}`, addr: '', color: ['#ff0000', '#00ff00', '#0000ff', '#ffffff'][i], smooth: false, keys: keys[id] }));
  const dim: KfTrack = { id: 'dim', name: 'Dimmer', addr: '', color: '#ffffff', smooth: true, keys: [] };
  const groups: ParameterGroup[] = [{ id: 'wash', label: 'Wash', kind: 'color', linkKeyEdits: true, colorStrip: true,
    components: wash.map((t, i) => ({ id: 'c' + t.id, label: 'RGBA'[i], scalarTrackId: t.id, units: '', authoredRange: [0, 1] as [number, number], constantValue: i === 3 ? 1 : 0 })), ...group }];
  act(() => {
    E.kfTracks = [dim, ...wash]; songDataFor('kf-pick').kfTracks = E.kfTracks;
    E.paramGroups = groups; songDataFor('kf-pick').paramGroups = groups;
    refreshKeyframes();
  });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) { return (/kf-color-(sv|hue|alpha)/.test(this.className?.toString?.() ?? '') ? pad : rect) as DOMRect; });
  songDataFor('kf-pick').analysis = analysis();
  setActiveSong('kf-pick');
  E.kfTracks = []; E.paramGroups = []; E.kfGroups = [];
  songDataFor('kf-pick').kfGroups = E.kfGroups;
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null; E.kfSoloGroup = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.color = null;
  useColorRec.setState({ on: false });
  useApp.setState({ ready: true, kfSnap: true, kfSel: null, kfMenu: null, snSel: null, edMenu: null, kfDraw: false });
  usePrefs.setState((s) => ({ kfGrid: '1', editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 } as never));
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<Harness />); });
  act(() => { refreshKeyframes(); });
  canvas = host.querySelector('canvas')!;
});
afterEach(() => {
  releaseColor();
  if (isScrubbing()) scrubEnd();
  pause();
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('the picker band', () => {
  it('is there while a parameter with its strip on is selected, and only then', () => {
    song();
    select('dim'); expect(picker()).toBeNull();
    select('g'); expect(picker()).not.toBeNull();
    select('dim'); expect(picker()).toBeNull();
  });

  it('is not there for a color whose strip is off: today\'s view is as it was', () => {
    song({ colorStrip: undefined });
    select('r');
    expect(picker()).toBeNull();
  });

  it('waits for the pointer that selected it: the lanes never move under a click, a double-click or a drag', () => {
    vi.useFakeTimers();
    song(); select('dim');
    const y = kfGeom(canvas)!.rows.find((r) => r.kind === 'group')!.top + 30;
    fire(canvas, 'pointerdown', X(10), y);
    act(() => { vi.advanceTimersByTime(3000); });
    expect(picker()).toBeNull();                                      // (held: a drag may be under way)
    fire(canvas, 'pointerup', X(10), y);
    act(() => { vi.advanceTimersByTime(250); });
    expect(picker()).toBeNull();                                      // (a second click may be coming)
    act(() => { vi.advanceTimersByTime(400); });
    expect(picker()).not.toBeNull();
    // and it goes the same way: a press on another lane leaves it up until the hand is off
    const row = kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === 'dim')!;
    fire(canvas, 'pointerdown', X(5), row.top + 10);
    expect(picker()).not.toBeNull();
    fire(canvas, 'pointerup', X(5), row.top + 10);
    act(() => { vi.advanceTimersByTime(700); });
    expect(picker()).toBeNull();
  });

  it('a text field losing the focus is not the pointer let go', () => {
    vi.useFakeTimers();
    song(); select('dim');
    const field = document.createElement('input'); host!.appendChild(field);
    act(() => { field.focus(); });
    const y = kfGeom(canvas)!.rows.find((r) => r.kind === 'group')!.top + 30;
    fire(canvas, 'pointerdown', X(10), y);
    act(() => { field.blur(); });
    act(() => { vi.advanceTimersByTime(3000); });
    expect(picker()).toBeNull();
    act(() => { window.dispatchEvent(new Event('blur')); });
    act(() => { vi.advanceTimersByTime(700); });
    expect(picker()).not.toBeNull();
  });

  it('while a FILLER runs, its loops are playing: with REC off a drag writes nothing', () => {
    song(); select('r'); pick(10);
    act(() => { useApp.setState({ songs: [{ id: 'kf-pick', title: 'Walk-in', filler: { bars: 8, bpm: 120 } }] as never }); useFillers.setState({ running: 'kf-pick' }); refreshKeyframes(); });
    try {
      expect(picker()!.textContent).toContain('playing with REC off');
      fire($('.kf-color-sv')!, 'pointerdown', 1050, 50); fire(window, 'pointerup', 1050, 50, { buttons: 0 });
      expect(lane('r').keys[0][1]).toBe(1);
    } finally { act(() => { useFillers.setState({ running: null }); useApp.setState({ songs: [] }); }); }
  });

  it('every control says what it does', () => {
    song(); select('r');
    expect(auditHoverHelp(picker()!).map((x) => x.control.outerHTML)).toEqual([]);
  });
});

describe('a hand on the picker', () => {
  it('the square sets saturation and brightness on the selected color key, the bar its hue — one step a drag', () => {
    song(); select('r'); pick(10);
    const depth = undoDepth();
    fire($('.kf-color-sv')!, 'pointerdown', 1050, 0);                 // half the saturation, full brightness
    expect([lane('r').keys[0][1], lane('g').keys[0][1], lane('b').keys[0][1]]).toEqual([1, 0.5, 0.5]);
    fire(window, 'pointermove', 1100, 50);                            // off the element: the drag goes on
    expect([lane('r').keys[0][1], lane('g').keys[0][1], lane('b').keys[0][1]]).toEqual([0.5, 0, 0]);
    fire(window, 'pointerup', 1100, 50);
    expect(undoDepth()).toBe(depth + 1);
    fire($('.kf-color-hue')!, 'pointerdown', 1050, 100 / 3);          // a third of the way round: green
    fire(window, 'pointerup', 1050, 100 / 3);
    expect(lane('g').keys[0][1]).toBeCloseTo(0.5, 2);
    expect(lane('r').keys[0][1]).toBeLessThan(0.02);
    expect(undoDepth()).toBe(depth + 2);
  });

  it('past the edges it stays on them', () => {
    song(); select('r'); pick(10);
    fire($('.kf-color-sv')!, 'pointerdown', 1050, 50);
    fire(window, 'pointermove', 1400, -80);
    fire(window, 'pointerup', 1400, -80);
    expect([lane('r').keys[0][1], lane('g').keys[0][1], lane('b').keys[0][1]]).toEqual([1, 0, 0]);
  });

  it('a right-button press picks nothing', () => {
    song(); select('r'); pick(10);
    fire($('.kf-color-sv')!, 'pointerdown', 1000, 100, { button: 2 });
    expect(lane('r').keys[0][1]).toBe(1);
  });

  it('Ctrl+Z under it takes the color back; the window losing the pointer lets go of it', () => {
    song(); select('r'); pick(10);
    const depth = undoDepth();
    fire($('.kf-color-sv')!, 'pointerdown', 1000, 100);
    expect(lane('r').keys[0][1]).toBe(0);
    press('z', { ctrlKey: true });
    expect(lane('r').keys[0][1]).toBe(1);
    expect(undoDepth()).toBe(depth);
    fire(window, 'pointerup', 1000, 100);
    fire($('.kf-color-sv')!, 'pointerdown', 1000, 100);
    act(() => { window.dispatchEvent(new Event('blur')); });
    expect(kfUi.color).toBeNull();
    expect(undoDepth()).toBe(depth + 1);
  });

  it('the panel closed under it keeps what was picked', () => {
    song(); select('r'); pick(10);
    fire($('.kf-color-sv')!, 'pointerdown', 1000, 100);
    act(() => { root!.unmount(); }); root = undefined;
    expect(kfUi.color).toBeNull();
    expect(lane('r').keys[0][1]).toBe(0);
  });

  it('alpha has its own bar and its own key', () => {
    song(); select('r'); pick(10);
    fire($('.kf-color-alpha')!, 'pointerdown', 1050, 75);
    fire(window, 'pointerup', 1050, 75);
    expect(lane('a').keys.map((k) => [k[0], k[1]])).toEqual([[10, 0.25]]);
    expect([lane('r').keys[0][1], lane('g').keys[0][1]]).toEqual([1, 0]);
  });

  it('a vec3 has no alpha bar', () => {
    song(); act(() => { E.paramGroups = [{ ...wash(), kind: 'vec3', components: wash().components.slice(0, 3) }]; refreshKeyframes(); });
    select('r');
    expect($('.kf-color-alpha')).toBeNull();
  });
});

describe('its fields and buttons', () => {
  it('a typed hex sets the selected color key; one that is no color changes nothing', () => {
    song(); select('r'); pick(10);
    const hex = $<HTMLInputElement>('.kf-color-hex input')!;
    expect(hex.value).toBe('#ff0000');
    typeIn(hex, '0af');
    expect([lane('r').keys[0][1], lane('g').keys[0][1], lane('b').keys[0][1]]).toEqual([0, 0.667, 1]);
    typeIn($<HTMLInputElement>('.kf-color-hex input')!, 'teal');
    expect(lane('b').keys[0][1]).toBe(1);
    expect($<HTMLInputElement>('.kf-color-hex input')!.value).toBe('#00aaff');
  });

  /** text typed and left there: the click that takes the focus away first does its own work, as it does in the app */
  function typeThen(input: HTMLInputElement, text: string, meanwhile: () => void) {
    act(() => { input.focus(); });
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(meanwhile);
    act(() => { input.blur(); });
  }
  const fields = () => [...host!.querySelectorAll<HTMLInputElement>('.kf-color .kfm-num input')];
  const all = () => ['r', 'g', 'b'].map((id) => lane(id).keys.map((k) => [k[0], k[1]]));

  it('text typed for one color key never lands on the next one clicked, nor where the playhead was sent', () => {
    song(); select('r');
    const was = all();
    for (const [n, text] of [[0, '#0000ff'], [1, '0.3']] as const) {
      pick(10); typeThen(fields()[n], text, () => { selectKeys(colorKeys(wash()).filter((k) => k.beat === 20).flatMap((k) => k.keys) as KfPoint[]); });
      expect(all()).toEqual(was);
      act(() => { selectKeys([]); });
      typeThen(fields()[n], text, () => { seekTo(7.5); });
      expect(all()).toEqual(was);
      expect(fields()[n].value).not.toBe(text);
      act(() => { seekTo(0); });
    }
    pick(10); typeThen(fields()[0], '#0000ff', () => {});                // (a click on nothing still sets it)
    expect(lane('b').keys[0][1]).toBe(1);
  });

  it('one channel typed with several color keys selected: each keeps its other two', () => {
    song(); select('r');
    act(() => { selectKeys(colorKeys(wash()).flatMap((k) => k.keys) as KfPoint[]); });
    typeIn(fields()[3], '0.5');
    expect(colorKeys(wash()).map((k) => k.rgb)).toEqual([[1, 0, 0.5], [0, 1, 0.5]]);
  });

  it('a typed R, G or B leaves the other two', () => {
    song(); select('r'); pick(10);
    typeIn(host!.querySelectorAll<HTMLInputElement>('.kf-color .kfm-num:not(.kf-color-hex) input')[1], '0.25');
    expect([lane('r').keys[0][1], lane('g').keys[0][1], lane('b').keys[0][1]]).toEqual([1, 0.25, 0]);
  });

  it('KEY adds the color playing at the playhead; DELETE removes the selected color key', () => {
    song(); select('r');
    act(() => { seekTo(7.5); });
    click(button(/^KEY$/, picker()!));
    expect(lane('r').keys.map((k) => k[0])).toEqual([10, 15, 20]);
    expect(lane('g').keys[1][1]).toBe(0.5);
    click(button(/^DELETE$/, picker()!));
    expect(lane('r').keys.map((k) => k[0])).toEqual([10, 20]);
    expect(lane('a').keys).toEqual([]);
  });

  it('BLEND / HOLD says how the selected color key goes on, and changes it', () => {
    song(); select('r'); pick(10);
    click(button(/^BLEND$/, picker()!));
    expect(['r', 'g', 'b'].map((id) => lane(id).keys[0][2])).toEqual(['stepped', 'stepped', 'stepped']);
    click(button(/^HOLD$/, picker()!));
    expect(lane('r').keys[0][2]).toBe('linear');
  });

  it('REC is a switch, off at the start, and turning it on writes nothing', () => {
    song(); select('r');
    const depth = undoDepth();
    click(button(/REC/, picker()!));
    expect(useColorRec.getState().on).toBe(true);
    expect(undoDepth()).toBe(depth);
    click(button(/REC/, picker()!));
    expect(useColorRec.getState().on).toBe(false);
  });
});

describe('the STRIP switch and + COLOR', () => {
  it('STRIP on a color\'s header turns it on, selects the parameter and opens the picker; again, and it is as before', () => {
    song({ colorStrip: undefined }); select('dim');
    const depth = undoDepth(), before = JSON.stringify(E.paramGroups);
    click($('[data-strip]')!);
    expect(hasStrip(wash())).toBe(true);
    expect(picker()).not.toBeNull();
    click($('[data-strip]')!);
    expect(JSON.stringify(E.paramGroups)).toBe(before);
    expect(picker()).toBeNull();
    expect(undoDepth()).toBe(depth);
  });

  it('off, it is the kind badge that was there: the narrow header has the same controls, and room for its name', () => {
    song({ colorStrip: undefined });
    expect([...host!.querySelectorAll('.kf-group .kf-gbtn')].map((b) => b.textContent)).toEqual(['KEY', 'LINK', '✕']);
    expect($('[data-strip]')!.textContent).toBe('color');
    expect(auditHoverHelp($('.kf-group')!).map((x) => x.control.outerHTML)).toEqual([]);
  });

  it('a vec2 has no STRIP', () => {
    song({ kind: 'vec2' }); act(() => { E.paramGroups = [{ ...wash(), components: wash().components.slice(0, 2) }]; refreshKeyframes(); });
    expect($('[data-strip]')).toBeNull();
  });

  it('the PARAMETER dialog has it too', () => {
    song({ colorStrip: undefined });
    act(() => { useApp.getState().setKfMenu({ x: 10, y: 10, trId: 'r', groupId: 'wash', target: 'parameter', from: 'list' }); });
    click(button(/COLOR STRIP/i, document));
    expect(hasStrip(wash())).toBe(true);
  });

  it('+ COLOR makes a color with its strip on, selected, the picker open — one undo step', () => {
    song(); select('dim');
    const depth = undoDepth();
    click(button(/^\+ COLOR$/));
    const made = E.paramGroups.at(-1)!;
    expect(made).toMatchObject({ label: 'Color', kind: 'color', colorStrip: true });
    expect(useApp.getState().kfSel).toBe(made.components[0].scalarTrackId);
    expect(picker()?.dataset.kfColor).toBe(made.id);
    expect(undoDepth()).toBe(depth + 1);
  });

  it('the strip is in view once the picker is there: a color added under a long list, a strip the band pushed out', () => {
    song();
    act(() => { for (let i = 0; i < 20; i++) E.kfTracks.unshift({ id: 'x' + i, name: 'Dimmer ' + i, addr: '', color: '#ffffff', smooth: true, keys: [] }); refreshKeyframes(); });
    const inView = (id: string) => { const g = kfGeom(canvas)!, r = g.rows.find((x) => x.kind === 'group' && x.group.id === id)!; return r.top >= g.TY && r.top + r.h <= g.h; };
    expect(inView('wash')).toBe(false);
    select('r');                                                       // (from the generator's list, say)
    expect(inView('wash')).toBe(true);
    click(button(/^\+ COLOR$/));                                       // the picker is up already, and the new one is below
    expect(inView(E.paramGroups.at(-1)!.id)).toBe(true);
  });

  it('KEY on the header of a collapsed strip keys it without opening it', () => {
    song({ collapsed: true }); select('r');
    act(() => { seekTo(7.5); });
    click([...host!.querySelectorAll('.kf-group .kf-gbtn')].find((b) => b.textContent === 'KEY')!);
    expect(lane('r').keys.map((k) => k[0])).toEqual([10, 15, 20]);
    expect(wash().collapsed).toBe(true);
  });

  it('F keys the whole color while its lanes are folded away, and the selected lane alone when they are open', () => {
    song({ collapsed: true }); select('r');
    act(() => { seekTo(7.5); });
    press('f');
    expect(['r', 'g', 'b'].map((id) => lane(id).keys.length)).toEqual([3, 3, 3]);
    song(); select('r');
    act(() => { seekTo(7.5); });
    press('f');
    expect(['r', 'g', 'b'].map((id) => lane(id).keys.length)).toEqual([3, 2, 2]);
  });
});
