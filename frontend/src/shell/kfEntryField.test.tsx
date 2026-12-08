/**
 * 0.24.0 W2-MENUS — typed entry in KEYFRAMES (shell/KfEntryField.tsx): the key inspector's and the KEY dialog's time
 * and VALUE fields read and write the TIME ▾ format, take relative entries on Enter only, restore on Esc without the
 * window's Esc also dropping the selection or closing the dialog, give the focus back on Enter, and take no undo step
 * for an entry that changes nothing.
 *
 * The song is 200 beats (100 s at 120 BPM) on a 400 px canvas — 2 px a beat; DIMMER's keys sit at 10, 60, 110, 160.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { KfMenu } from './KfMenus';
import { TimeField, type TimeEntryOk } from './KfEntryField';
import { useKeyboard } from './useKeyboard';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { useApp, type Song } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfB2x, kfGeom, kfUi, selectKey, selectKeys, type KfPlacedRow } from '@/engine/drawKf';
import { keyBursts } from './keyBursts';
import { refreshKeyframes } from '@/engine/keyframes';
import { clearHistory, undo, undoDepth } from '@/engine/notes';
import { applyTempoMap, beatToSeconds, secondsToBeat, tempoGridLines } from '@/engine/tempoMap';
import { beatOfBarBeat, formatBarBeat } from '@/engine/songTime';
import { kfTimeText } from '@/engine/kfTime';
import { useProject } from '@/engine/projectStore';
import { logEntries } from '@/log/log';
import { isScrubbing, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';

const rect = { left: 0, top: 0, width: 400, height: 216, right: 400, bottom: 216, x: 0, y: 0, toJSON: () => ({}) };
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let canvas: HTMLCanvasElement;
let songsBefore: Song[] = [];
let fpsBefore = '30';

function analysis(beats = 200): Analysis {
  const f = new Float32Array(Math.ceil(beats / 2) * 30).fill(0.5);
  return { dur: beats / 2, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: beats, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [{ start: 0, end: beats / 2, name: 'Verse', color: '#abcdef', e: 0.5 }] } as Analysis;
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

const dim = () => E.kfTracks[0];
function laneRow(id: string): KfPlacedRow {
  return kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === id)!;
}
function keyXY(trId: string, key: KfPoint) {
  const row = laneRow(trId);
  return { x: kfB2x(key[0], kfGeom(canvas)!), y: row.top + 6 + (1 - key[1]) * (row.h - 12) };
}

/** The field labelled `label` in the inspector (or the dialog, `where` = '.kfmenu'). */
function field(label: string, where = '.kf-insp'): HTMLInputElement {
  const f = [...document.querySelectorAll<HTMLElement>(`${where} .kfm-num`)].find((l) => l.querySelector('span')?.textContent === label);
  if (!f) throw new Error(`no field ${label} in ${where}: ${[...document.querySelectorAll(`${where} .kfm-num span`)].map((s) => s.textContent).join(', ')}`);
  return f.querySelector('input')!;
}
const labels = (where = '.kf-insp') => [...document.querySelectorAll(`${where} .kfm-num span`)].map((s) => s.textContent);
/** Type the way a user does (React sees an input event), without committing. */
function typeInto(input: HTMLInputElement, text: string) {
  act(() => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
function key(input: HTMLInputElement, k: string, init: KeyboardEventInit = {}) {
  const ev = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });
  act(() => { input.dispatchEvent(ev); });
  return ev;
}
/** Type then Enter. */
function enter(input: HTMLInputElement, text: string) { typeInto(input, text); key(input, 'Enter'); }
/** A click elsewhere: the field loses the focus. */
function blurOut(input: HTMLInputElement) { act(() => { input.blur(); }); }

const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const logSince = (mark: number) => logEntries().filter((e) => e.id > mark);
const select = (i: number) => { const k = dim().keys[i]; act(() => { selectKey(dim(), k); }); return k; };
const fmt = (f: 'beats' | 'barbeat' | 'seconds' | 'tc') => act(() => { setKfPrefs({ timeFormat: f }); });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  clearHistory();
  songsBefore = useApp.getState().songs;
  fpsBefore = useSettings.getState().set.fps;
  songDataFor('kf-entry').analysis = analysis();
  setActiveSong('kf-entry');
  E.kfTracks = [
    { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[10, 0.2], [60, 0.8], [110, 0.4], [160, 0.6]] },
    { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: true, keys: [[10, 0.5]] },
  ];
  songDataFor('kf-entry').kfTracks = E.kfTracks;
  E.paramGroups = [];
  songDataFor('kf-entry').paramGroups = E.paramGroups;
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfMenu: null, snSel: null, edMenu: null, kfDraw: false });
  setKfPrefs({ timeFormat: 'beats', kfGrid: '1/2' });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  useTransport.setState({ playing: false, dur: 100, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  mount();
});
afterEach(() => {
  if (isScrubbing()) scrubEnd();
  pause();
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  setKfPrefs({ timeFormat: 'beats', kfGrid: '1/2' });
  useApp.setState({ songs: songsBefore, activeSong: 0 });
  useSettings.setState((s) => ({ set: { ...s.set, fps: fpsBefore as typeof s.set.fps } }));
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('a time typed in the format on screen', () => {
  it('BEATS: 130.5 moves the key to beat 130.5 — one undo step', () => {
    const k = select(1);
    expect(field('BEAT').value).toBe('60');
    const depth = undoDepth();
    enter(field('BEAT'), '130.5');
    expect(k[0]).toBe(130.5);
    expect(dim().keys.map((q) => q[0])).toEqual([10, 110, 130.5, 160]);
    expect(undoDepth()).toBe(depth + 1);
    expect(kfUi.keySel?.key).toBe(k);
    expect(field('BEAT').value).toBe('130.5');
  });

  it('BAR.BEAT: 33.2 goes to bar 33 beat 2 — on the line the ruler draws, in a song with a late marker', () => {
    act(() => { applyTempoMap(E.A!, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.2, bpm: 120, anchor: 10.2 }]); refreshKeyframes(); });
    fmt('barbeat');
    const k = select(1);
    expect(labels()).toContain('BAR.BEAT');
    expect(field('BAR.BEAT').value).toBe(formatBarBeat(E.A!, 60));
    enter(field('BAR.BEAT'), '33.2');
    const want = beatOfBarBeat(E.A!, { bar: 33, beat: 2, thou: 0 });
    expect(want.ok).toBe(true);
    expect(k[0]).toBe(Math.round((want as { beat: number }).beat * 1000) / 1000);
    expect(formatBarBeat(E.A!, k[0])).toBe('33.2.000');
    expect(tempoGridLines(E.A!, k[0] - 1, k[0] + 1, 1).some((l) => Math.abs(l.beat - k[0]) < 5e-4)).toBe(true);
    expect(k[0] % 1).not.toBe(0);                                     // the marker moved the grid off whole beats
    expect(field('BAR.BEAT').value).toBe('33.2.000');
  });

  it('33|2 is bar 33 beat 2 in either format', () => {
    const a = select(1);
    enter(field('BEAT'), '33|2');
    expect(formatBarBeat(E.A!, a[0])).toBe('33.2.000');
    expect(a[0]).toBe(129);
    fmt('barbeat');
    const b = select(3);
    enter(field('BAR.BEAT'), '40|3');
    expect(formatBarBeat(E.A!, b[0])).toBe('40.3.000');
    expect(b[0]).toBe(158);
  });

  it('+0.25 and −1 move the key by beats on Enter', () => {
    const k = select(1);
    enter(field('BEAT'), '+0.25');
    expect(k[0]).toBe(60.25);
    enter(field('BEAT'), '−1');
    expect(k[0]).toBe(59.25);
    expect(undoDepth()).toBe(2);
  });

  it('+1 then a click elsewhere: not applied, and the log says why', () => {
    const k = select(1);
    const depth = undoDepth();
    const mark = lastLogId();
    typeInto(field('BEAT'), '+1');
    blurOut(field('BEAT'));
    expect(k[0]).toBe(60);
    expect(undoDepth()).toBe(depth);
    expect(logSince(mark).some((e) => e.msg === '"+1" not applied — Enter applies an entry that starts with + − * / or i')).toBe(true);
    expect(field('BEAT').value).toBe('60');
    // an absolute entry is applied by the same click, as 0.23.1's field did
    typeInto(field('BEAT'), '70');
    blurOut(field('BEAT'));
    expect(k[0]).toBe(70);
  });

  it('1:02.35 is song seconds in any format', () => {
    const k = select(1);
    enter(field('BEAT'), '1:02.35');
    expect(k[0]).toBe(Math.round(secondsToBeat(E.A!, 62.35) * 1000) / 1000);
    expect(k[0]).toBe(124.7);
  });

  it('TC at 29.97 NDF with an offset: the timecode the field shows, typed back for another key, puts it on that frame', () => {
    useSettings.setState((s) => ({ set: { ...s.set, fps: '29.97 NDF' } }));
    act(() => { useApp.setState({ songs: [{ id: 'kf-entry', name: 'Entry', dur: 100, bpm: 120, nEv: 0, source: '', tcOffset: '01:00:00:00' } as unknown as Song], activeSong: 0 }); });
    fmt('tc');
    const label = kfTimeText(85.3, 'tc');
    expect(label.startsWith('01:00:')).toBe(true);
    const k = select(2);
    expect(labels()).toContain('TC');
    enter(field('TC'), label);
    expect(kfTimeText(k[0], 'tc')).toBe(label);
    expect(Math.abs(beatToSeconds(E.A!, k[0]) - beatToSeconds(E.A!, 85.3))).toBeLessThan(1 / 29.97);
  });

  it('a bar that has no such beat is refused with the reason, and nothing moves', () => {
    const k = select(1);
    const mark = lastLogId();
    enter(field('BEAT'), '33|7');
    expect(k[0]).toBe(60);
    expect(logSince(mark).some((e) => e.level === 'warn' && e.msg === 'BEAT: "33|7" — a bar has beats 1–4')).toBe(true);
    expect(field('BEAT').value).toBe('60');
  });

  it('past the song\'s end: the key goes to the end, and the log says so', () => {
    const k = select(1);
    const mark = lastLogId();
    enter(field('BEAT'), '250');
    expect(k[0]).toBe(200);
    expect(logSince(mark).some((e) => e.msg === 'the key goes to beat 200 — 250 is past the song\'s end')).toBe(true);
    enter(field('BEAT'), '-500');
    expect(k[0]).toBe(0);
    expect(logSince(mark).some((e) => e.msg === 'the key goes to beat 0 — -500 is before the song\'s start')).toBe(true);
  });
});

describe('the keys of a field', () => {
  it('Esc in BEAT restores the text and stops there: the key stays selected', () => {
    const k = select(1);
    const input = field('BEAT');
    typeInto(input, '99');
    expect(input.value).toBe('99');
    const ev = key(input, 'Escape');
    expect(ev.defaultPrevented).toBe(true);
    expect(field('BEAT').value).toBe('60');
    expect(k[0]).toBe(60);
    expect(kfUi.keySel?.key).toBe(k);                                 // the window's Esc would have dropped it
    expect(document.activeElement).not.toBe(input);
  });

  it('Esc in the KEY dialog\'s BEAT restores the text and does not close the dialog', () => {
    const k = dim().keys[1];
    const p = keyXY('dim', k);
    rightClick(canvas, p.x, p.y);
    expect(useApp.getState().kfMenu?.target).toBe('key');
    const input = field('BEAT', '.kfmenu');
    typeInto(input, '99');
    key(input, 'Escape');
    expect(useApp.getState().kfMenu).not.toBeNull();
    expect(field('BEAT', '.kfmenu').value).toBe('60');
    expect(kfUi.keySel?.key).toBe(k);
    // …and the same field applies on Enter, the dialog staying open to see the result
    enter(field('BEAT', '.kfmenu'), '64');
    expect(k[0]).toBe(64);
    expect(useApp.getState().kfMenu?.key).toBe(k);
  });

  it('Enter applies and gives the focus back: the next ↑ nudges the key\'s value, not the field', () => {
    const k = select(1);
    const input = field('BEAT');
    enter(input, '70');
    expect(k[0]).toBe(70);
    expect(document.activeElement).not.toBe(input);
    press('ArrowUp');
    expect(k[1]).toBe(0.81);
    expect(k[0]).toBe(70);
  });

  it('↑ / ↓ step the text being typed (by the GRID with SNAP, Shift ×10) and apply nothing until Enter', () => {
    const k = select(1);
    const input = field('BEAT');
    act(() => { input.focus(); });
    key(input, 'ArrowUp');
    expect(input.value).toBe('60.5');
    key(input, 'ArrowUp', { shiftKey: true });
    expect(input.value).toBe('65.5');
    expect(k[0]).toBe(60);
    act(() => { setKfPrefs({ kfGrid: '1/4' }); });
    key(input, 'ArrowDown');
    expect(input.value).toBe('65.25');
    typeInto(input, '+1');
    key(input, 'ArrowUp');
    expect(input.value).toBe('+1.25');
    key(input, 'Enter');
    expect(k[0]).toBe(61.25);
    // VALUE by 0.01, Shift 0.1
    const v = field('VALUE');
    act(() => { v.focus(); });
    key(v, 'ArrowUp');
    expect(v.value).toBe('0.810');
    key(v, 'ArrowDown', { shiftKey: true });
    expect(v.value).toBe('0.710');
    expect(k[1]).toBe(0.8);
    key(v, 'Enter');
    expect(k[1]).toBe(0.71);
  });

  it('+0, *1 and the value the key already has take no undo step and leave the project saved', () => {
    const k = select(1);
    act(() => { useProject.setState({ dirty: false }); });
    const depth = undoDepth();
    enter(field('BEAT'), '+0');
    enter(field('BEAT'), '60.0');
    enter(field('VALUE'), '*1');
    enter(field('VALUE'), '0.8');
    enter(field('VALUE'), '=0.8');
    enter(field('VALUE'), '80%');
    expect(k).toEqual([60, 0.8]);
    expect(undoDepth()).toBe(depth);
    expect(useProject.getState().dirty).toBe(false);
  });

  it('VALUE takes *2, 50% and i — each one undo step', () => {
    const k = select(2);                                               // [110, 0.4]
    enter(field('VALUE'), '*2');
    expect(k[1]).toBe(0.8);
    enter(field('VALUE'), 'i');
    expect(k[1]).toBe(0.2);
    enter(field('VALUE'), '50%');
    expect(k[1]).toBe(0.5);
    expect(undoDepth()).toBe(3);
    act(() => { undo(); });
    expect(dim().keys[2][1]).toBe(0.2);
    // a relative value dropped by a click elsewhere, like a relative time
    const mark = lastLogId();
    typeInto(field('VALUE'), '*3');
    blurOut(field('VALUE'));
    expect(dim().keys[2][1]).toBe(0.2);
    expect(logSince(mark).some((e) => e.msg === '"*3" not applied — Enter applies an entry that starts with + − * / or i')).toBe(true);
  });
});

describe('↑ / ↓ step from the exact position, not from the text read back (0.24.0 review M1)', () => {
  /** Focus the field, press ↑ `n` times, and return what it read after each press. */
  function up(label: string, n: number): string[] {
    act(() => { field(label).focus(); });
    const seen: string[] = [];
    for (let i = 0; i < n; i++) { key(field(label), 'ArrowUp'); seen.push(field(label).value); }
    return seen;
  }

  it('GRID ⅓ with SNAP: three ↑ from beat 60 put the key on 61, not on 60.999', () => {
    act(() => { setKfPrefs({ kfGrid: '1/3' }); });
    const k = select(1);
    expect(up('BEAT', 3)).toEqual(['60.333', '60.667', '61']);
    key(field('BEAT'), 'Enter');
    expect(k[0]).toBe(61);
    expect(undoDepth()).toBe(1);
  });

  it('at the song start with an anchored tempo map: ↓ ↓ stops at 0, and the next ↑ moves away at once', () => {
    act(() => { applyTempoMap(E.A!, [{ start: 0, bpm: 120, anchor: 0 }]); dim().keys[0][0] = 0.5; refreshKeyframes(); });
    select(0);
    act(() => { field('BEAT').focus(); });
    const seen: string[] = [];
    for (const k of ['ArrowDown', 'ArrowDown', 'ArrowUp']) { key(field('BEAT'), k); seen.push(field('BEAT').value); }
    expect(seen).toEqual(['0', '0', '0.5']);
  });

  it('SNAP off: four ↑ of 1/16 from beat 60 put the key on 60.25', () => {
    act(() => { useApp.setState({ kfSnap: false }); });
    const k = select(1);
    up('BEAT', 4);
    key(field('BEAT'), 'Enter');
    expect(k[0]).toBe(60.25);
  });

  it('TC at 30 fps: a step puts the key on the grid beat it stepped to, not on the frame the label rounds to', () => {
    useSettings.setState((s) => ({ set: { ...s.set, fps: '30' } }));
    fmt('tc');
    const k = select(1);
    expect(field('TC').value).toBe('00:00:30:00');
    up('TC', 1);
    key(field('TC'), 'Enter');
    expect(k[0]).toBe(60.5);                                           // the label read back said 60.533
    up('TC', 1);
    key(field('TC'), 'Enter');
    expect(k[0]).toBe(61);
    // down twice and up once: 60.5 again
    act(() => { field('TC').focus(); });
    key(field('TC'), 'ArrowDown'); key(field('TC'), 'ArrowDown'); key(field('TC'), 'ArrowUp');
    key(field('TC'), 'Enter');
    expect(k[0]).toBe(60.5);
  });

  it('a relative entry steps exactly too: +0 then ⅓ ×3 moves the key by 1', () => {
    act(() => { setKfPrefs({ kfGrid: '1/3' }); });
    const k = select(1);
    typeInto(field('BEAT'), '+0');
    key(field('BEAT'), 'ArrowUp'); key(field('BEAT'), 'ArrowUp'); key(field('BEAT'), 'ArrowUp');
    expect(field('BEAT').value).toBe('+1');
    key(field('BEAT'), 'Enter');
    expect(k[0]).toBe(61);
  });

  it('text typed over a step is read as typed; Esc after a step restores, and the next ↑ steps from the key', () => {
    act(() => { setKfPrefs({ kfGrid: '1/3' }); });
    const k = select(1);
    up('BEAT', 1);
    typeInto(field('BEAT'), '70');
    key(field('BEAT'), 'Enter');
    expect(k[0]).toBe(70);
    up('BEAT', 1);
    key(field('BEAT'), 'Escape');
    expect(field('BEAT').value).toBe('70');
    expect(up('BEAT', 1)).toEqual(['70.333']);
  });
});

describe('the log of a typed time (0.24.0 review M3, M4)', () => {
  it('BAR.BEAT 33|2: the log line carries the exact beat, the undo label the phrase', () => {
    fmt('barbeat');
    const k = select(1);
    const mark = lastLogId();
    enter(field('BAR.BEAT'), '33|2');
    expect(k[0]).toBe(129);
    expect(logSince(mark).map((e) => e.msg)).toContain('key → bar 33.2.000 [beat 129]');
    act(() => { undo(); });
    expect(logEntries().at(-1)!.msg.startsWith('undo · key → bar 33.2.000 · ')).toBe(true);
  });

  it('TC +1: the log line carries the exact beat', () => {
    useSettings.setState((s) => ({ set: { ...s.set, fps: '30' } }));
    fmt('tc');
    const k = select(1);
    const mark = lastLogId();
    enter(field('TC'), '+1');
    expect(k[0]).toBe(61);
    expect(logSince(mark).map((e) => e.msg)).toContain('key → TC 00:00:30:15 [beat 61]');
  });

  it('the LANE dialog\'s "Set the key at …": the log line carries the exact beat', () => {
    fmt('barbeat');
    const k = dim().keys[1];
    act(() => { useApp.setState({ kfMenu: { x: 10, y: 10, trId: 'dim', target: 'lane', from: 'canvas', beat: 60, value: 0.3 } }); });
    const item = [...document.querySelectorAll<HTMLElement>('.kfmenu .item')].find((el) => el.textContent?.includes('Set the key at'));
    expect(item?.textContent).toContain('Set the key at bar 16.1.000 to 0.30');
    const mark = lastLogId();
    act(() => { item!.click(); });
    expect(k[1]).toBe(0.3);
    expect(logSince(mark).map((e) => e.msg)).toContain('key @ bar 16.1.000 [beat 60] · Dimmer = 0.300');
  });

  it('no clamp line when a third-on-beat refusal then keeps the key where it is', () => {
    act(() => { dim().keys.push([200, 0.1], [200, 0.9]); refreshKeyframes(); });
    const k = select(3);                                               // the key at 160
    const mark = lastLogId();
    const depth = undoDepth();
    enter(field('BEAT'), '250');
    expect(k[0]).toBe(160);
    expect(undoDepth()).toBe(depth);
    const lines = logSince(mark).map((e) => e.msg);
    expect(lines.some((m) => m.startsWith('the key stays at beat 160: beat 200 would put a third key on beat 200 of Dimmer'))).toBe(true);
    expect(lines.some((m) => m.startsWith('the key goes to'))).toBe(false);
  });

  it('a key at the end typed past it stays, and the log does not say it goes there', () => {
    act(() => { dim().keys.push([200, 0.5]); refreshKeyframes(); });
    const k = select(4);
    const mark = lastLogId();
    const depth = undoDepth();
    enter(field('BEAT'), '+1');
    expect(k[0]).toBe(200);
    expect(undoDepth()).toBe(depth);
    const lines = logSince(mark).map((e) => e.msg);
    expect(lines.some((m) => m.startsWith('the key goes to'))).toBe(false);
    expect(lines).toContain('the key stays at beat 200 — +1 is past the song\'s end');
  });

  it('a clamped move that happens logs the move, then the clamp', () => {
    const k = select(3);
    const mark = lastLogId();
    enter(field('BEAT'), '250');
    expect(k[0]).toBe(200);
    const lines = logSince(mark).map((e) => e.msg);
    const move = lines.indexOf('key → beat 200');
    expect(move).toBeGreaterThanOrEqual(0);
    expect(lines.indexOf('the key goes to beat 200 — 250 is past the song\'s end')).toBeGreaterThan(move);
  });
});

describe('a step run that comes back where it began is no edit (0.24.0 review, Y-MENUS E2)', () => {
  /** An off-grid key (TRANSFER WORK leaves them so), selected: ↑ ↓ Enter in `label` must leave it where it is. */
  function upDownEnter(label: string, texts: [string, string, string]) {
    act(() => { dim().keys[1][0] = 60.0004; refreshKeyframes(); });
    const k = select(1);
    act(() => { field(label).focus(); });
    expect(field(label).value).toBe(texts[0]);
    key(field(label), 'ArrowUp');
    expect(field(label).value).toBe(texts[1]);
    key(field(label), 'ArrowDown');
    expect(field(label).value).toBe(texts[2]);
    const mark = lastLogId();
    key(field(label), 'Enter');
    expect(k[0]).toBe(60.0004);
    expect(undoDepth()).toBe(0);
    expect(logSince(mark).filter((e) => e.src === 'keyframes').map((e) => e.msg)).toEqual([]);
  }

  it('BEATS: 60 → 60.5 → 60, Enter — the key stays at 60.0004, no undo step, no log line', () => {
    upDownEnter('BEAT', ['60', '60.5', '60']);
  });

  it('TIME: 0:30.000 → 0:30.250 → 0:30.000, Enter — no step', () => {
    fmt('seconds');
    upDownEnter('TIME', ['0:30.000', '0:30.250', '0:30.000']);
  });

  it('TC at 30 fps: 00:00:30:00 → 00:00:30:08 → 00:00:30:00, Enter — no step', () => {
    useSettings.setState((s) => ({ set: { ...s.set, fps: '30' } }));
    fmt('tc');
    upDownEnter('TC', ['00:00:30:00', '00:00:30:08', '00:00:30:00']);
  });

  it('typed text stepped away and back is still what was typed: 70 ↑ ↓ Enter moves the key to 70', () => {
    const k = select(1);
    typeInto(field('BEAT'), '70');
    key(field('BEAT'), 'ArrowUp');
    key(field('BEAT'), 'ArrowDown');
    expect(field('BEAT').value).toBe('70');
    key(field('BEAT'), 'Enter');
    expect(k[0]).toBe(70);
    expect(undoDepth()).toBe(1);
  });
});

describe('↑ Enter, again and again, stays on a triplet GRID (0.24.0 review, Y-MENUS E3)', () => {
  /** (↑ or ↓, Enter) `n` times in BEAT: the key after each. */
  function stepEnter(n: number, arrow = 'ArrowUp'): number[] {
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
      act(() => { field('BEAT').focus(); });
      key(field('BEAT'), arrow);
      key(field('BEAT'), 'Enter');
      out.push(dim().keys[1][0]);
    }
    return out;
  }

  it('GRID ⅓ with SNAP: (↑ Enter) ×3 from 60 — 60.333, 60.667, 61 — three undo steps', () => {
    act(() => { setKfPrefs({ kfGrid: '1/3' }); });
    select(1);
    expect(stepEnter(3)).toEqual([60.333, 60.667, 61]);
    expect(undoDepth()).toBe(3);
  });

  it('GRID ⅙ with SNAP: (↑ Enter) ×6 from 60 ends on 61, every key on a line', () => {
    act(() => { setKfPrefs({ kfGrid: '1/6' }); });
    select(1);
    expect(stepEnter(6)).toEqual([60.167, 60.333, 60.5, 60.667, 60.833, 61]);
  });

  it('and back down: (↓ Enter) ×3 from 61 on ⅓ ends on 60', () => {
    act(() => { setKfPrefs({ kfGrid: '1/3' }); dim().keys[1][0] = 61; refreshKeyframes(); });
    select(1);
    expect(stepEnter(3, 'ArrowDown')).toEqual([60.667, 60.333, 60]);
  });

  it('a key off the grid keeps its thousandths from the stored line nearest it — as the arrows step it (60.1 to 60.433)', () => {
    act(() => { setKfPrefs({ kfGrid: '1/3' }); dim().keys[1][0] = 60.1; refreshKeyframes(); });
    select(1);
    expect(stepEnter(1)).toEqual([60.433]);
  });

  it('SNAP off: the 1/16 step starts where the key is, on no grid (60.0004 → 60.063)', () => {
    act(() => { useApp.setState({ kfSnap: false }); dim().keys[1][0] = 60.0004; refreshKeyframes(); });
    select(1);
    expect(stepEnter(1)).toEqual([60.063]);
  });
});

describe('BEAT ↑ / ↓ with SNAP step one key as ← → do — the stored lines (0.24.0 review G4)', () => {
  // (the field judged a start ON a line within half a thousandth of the exact line, the rule the arrows dropped: 12.062
  // on 1/16 went to 12.125 in the field and 12.124 by →, and 12.2 on ⅓ drifted 12.533, 12.866, 13.199 while → went
  // 12.534, 12.867, 13.2. Both now move by the difference of two lines as stored, from the line nearest the start)
  /** Key 1 of DIMMER put on `at` and selected. */
  function put(at: number) {
    act(() => { dim().keys[1][0] = at; refreshKeyframes(); });
    select(1);
  }
  /** (`arrow`, Enter) in BEAT, `n` times: the key after each. */
  function stepEnter(n: number, arrow = 'ArrowUp'): number[] {
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
      act(() => { field('BEAT').focus(); });
      key(field('BEAT'), arrow);
      key(field('BEAT'), 'Enter');
      out.push(dim().keys[1][0]);
    }
    return out;
  }
  /** KEYFRAMES in front for the window's arrows (a press in the panel, as a click on it would). */
  const activate = () => act(() => { host!.querySelector('[data-panel-key="keyframes"]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
  /** `n` taps of the window's `arrow` a second apart, the key selected: the key after each. */
  function taps(n: number, arrow = 'ArrowRight'): number[] {
    activate();
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
      if (keyBursts.nudge) keyBursts.nudge.at -= 1000;
      press(arrow);
      out.push(dim().keys[1][0]);
    }
    return out;
  }

  it('GRID 1/16, a key on 12.062: (↑ Enter) ×2 goes 12.124, 12.187 — where two taps of → put it', () => {
    act(() => { setKfPrefs({ kfGrid: '1/16' }); });
    put(12.062);
    const arrows = taps(2);
    put(12.062);
    const typed = stepEnter(2);
    expect(typed).toEqual([12.124, 12.187]);
    expect(typed).toEqual(arrows);
  });

  it('GRID ⅓, a key on 12.2: (↑ Enter) ×3 goes 12.534, 12.867, 13.2 and (↓ Enter) ×3 back to 12.2 — as → and ← taps', () => {
    act(() => { setKfPrefs({ kfGrid: '1/3' }); });
    put(12.2);
    const arrows = [...taps(3), ...taps(3, 'ArrowLeft')];
    put(12.2);
    const typed = [...stepEnter(3), ...stepEnter(3, 'ArrowDown')];
    expect(typed).toEqual([12.534, 12.867, 13.2, 12.867, 12.534, 12.2]);
    expect(typed).toEqual(arrows);
  });

  it('a run of ↑ in the field then Enter lands where a run of → does: 12.062 on 1/16, ↑ ↑ ↑ — 12.249', () => {
    act(() => { setKfPrefs({ kfGrid: '1/16' }); });
    put(12.062);
    activate();
    act(() => { keyBursts.nudge = null; });
    press('ArrowRight'); press('ArrowRight'); press('ArrowRight');     // one run
    const arrows = dim().keys[1][0];
    put(12.062);
    act(() => { field('BEAT').focus(); });
    key(field('BEAT'), 'ArrowUp'); key(field('BEAT'), 'ArrowUp'); key(field('BEAT'), 'ArrowUp');
    expect(field('BEAT').value).toBe('12.249');
    key(field('BEAT'), 'Enter');
    expect(dim().keys[1][0]).toBe(12.249);
    expect(arrows).toBe(12.249);
    expect(undoDepth()).toBe(2);                                        // the arrows' run and the field's Enter
  });

  it('near a song end off the beat: a stored-line place past the end takes the plain step, as → does — 199.4 on ⅓ to 199.733', () => {
    // (the field clamped the place past the end, 199.734, to the end and the key went a thousandth past the song, where
    // → — gridPlaced refusing a place past the end — takes the plain step 199.4 + ⅓)
    act(() => { setKfPrefs({ kfGrid: '1/3' }); E.A!.totalBeats = 199.7336; dim().keys[3][0] = 199.4; refreshKeyframes(); });
    select(3);
    activate();
    act(() => { keyBursts.nudge = null; });
    press('ArrowRight');
    const arrows = dim().keys[3][0];
    act(() => { dim().keys[3][0] = 199.4; refreshKeyframes(); });
    select(3);
    act(() => { field('BEAT').focus(); });
    key(field('BEAT'), 'ArrowUp');
    key(field('BEAT'), 'Enter');
    expect(dim().keys[3][0]).toBe(199.733);
    expect(arrows).toBe(199.733);
  });

  it('a key stored on a 1/16 line, 12.063, lands on the stored lines — 12.125, 12.188 — a regression guard', () => {
    act(() => { setKfPrefs({ kfGrid: '1/16' }); });
    put(12.063);
    expect(stepEnter(2)).toEqual([12.125, 12.188]);
    expect(stepEnter(2, 'ArrowDown')).toEqual([12.125, 12.063]);
  });

  it('the inspector MOVE with two keys: ↑ Enter moves them as → does — 8.2 and 8.999 on ⅓ to 8.534 and 9.333', () => {
    // (the field laid the first key by the plain step, 8.533, and the second went with it to 9.332)
    act(() => { setKfPrefs({ kfGrid: '1/3' }); dim().keys = [[8.2, 0.2], [8.999, 0.8], [110, 0.4]]; refreshKeyframes(); });
    const pick = () => act(() => { selectKeys(dim().keys.slice(0, 2)); });
    pick();
    activate();
    act(() => { keyBursts.nudge = null; });
    press('ArrowRight');
    const arrows = dim().keys.map((q) => q[0]);
    act(() => { dim().keys = [[8.2, 0.2], [8.999, 0.8], [110, 0.4]]; refreshKeyframes(); });
    pick();
    act(() => { field('MOVE BEAT').focus(); });
    key(field('MOVE BEAT'), 'ArrowUp');
    key(field('MOVE BEAT'), 'Enter');
    expect(dim().keys.map((q) => q[0])).toEqual([8.534, 9.333, 110]);
    expect(arrows).toEqual([8.534, 9.333, 110]);
  });

  it('the field still clamps to the song and restores on Esc: 199.9 ↑ on ⅓ — 200, Esc — the key stays; ↑ Enter — 200 (a regression guard)', () => {
    act(() => { setKfPrefs({ kfGrid: '1/3' }); dim().keys[3][0] = 199.9; refreshKeyframes(); });
    select(3);
    act(() => { field('BEAT').focus(); });
    key(field('BEAT'), 'ArrowUp');
    expect(field('BEAT').value).toBe('200');
    key(field('BEAT'), 'Escape');
    expect(field('BEAT').value).toBe('199.9');
    expect(dim().keys[3][0]).toBe(199.9);
    expect(undoDepth()).toBe(0);
    act(() => { field('BEAT').focus(); });
    key(field('BEAT'), 'ArrowUp');
    key(field('BEAT'), 'Enter');
    expect(dim().keys[3][0]).toBe(200);
    expect(undoDepth()).toBe(1);
  });
});

describe('MOVE ↑ / ↓ keep the whole block in the song, as the arrows do (0.24.0 review M5)', () => {
  // (the field clamped its run against the song for its own beat — the block's first key — alone: near the end a block
  // kept adding steps it could not take, the text showed places it never reached, moveKeysBy then clamped the entry, and
  // ↑ ↑ ↓ Enter landed a whole beat from where → → ← puts the block)
  /** KEYFRAMES in front for the window's arrows (a press in the panel, as a click on it would). */
  const activate = () => act(() => { host!.querySelector('[data-panel-key="keyframes"]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
  const beats = () => dim().keys.map((q) => q[0]);
  /** DIMMER keyed at `at` (fresh keys), the ones at the indices `pick` selected. */
  function block(at: number[], pick: number[]) {
    act(() => { dim().keys = at.map((b, i) => [b, 0.1 + 0.1 * i]); refreshKeyframes(); });
    act(() => { if (pick.length === 1) selectKey(dim(), dim().keys[pick[0]]); else selectKeys(pick.map((i) => dim().keys[i])); });
  }
  /** The window's `arrows` as one run. */
  function run(arrows: string[]) {
    activate();
    act(() => { keyBursts.nudge = null; });
    for (const a of arrows) press(a);
  }
  /** `arrows` in the field `label`, then Enter: what the field read after each press. */
  function typed(arrows: string[], label = 'MOVE BEAT'): string[] {
    act(() => { field(label).focus(); });
    const seen: string[] = [];
    for (const a of arrows) { key(field(label), a); seen.push(field(label).value); }
    key(field(label), 'Enter');
    return seen;
  }

  it('a block near the end: MOVE ↑ ↑ ↓ Enter lands where → → ← does — 190 and 199.2 on GRID 1 go to 189.8 and 199', () => {
    act(() => { setKfPrefs({ kfGrid: '1' }); });
    block([10, 190, 199.2], [1, 2]);
    run(['ArrowRight', 'ArrowRight', 'ArrowLeft']);
    const arrows = beats();
    block([10, 190, 199.2], [1, 2]);
    const depth = undoDepth();
    const mark = lastLogId();
    // the run stops where the LAST key reaches the end (190.8), and the press back moves at once
    expect(typed(['ArrowUp', 'ArrowUp', 'ArrowDown'])).toEqual(['190.8', '190.8', '189.8']);
    expect(beats()).toEqual([10, 189.8, 199]);
    expect(arrows).toEqual([10, 189.8, 199]);
    expect(undoDepth()).toBe(depth + 1);
    expect(logSince(mark).some((e) => e.msg.includes('past the song'))).toBe(false);
  });

  it('MOVE ↑ on a block near the end shows the place the block can take, 190.8, and Enter moves it there with no clamp line', () => {
    act(() => { setKfPrefs({ kfGrid: '1' }); });
    block([10, 190, 199.2], [1, 2]);
    const mark = lastLogId();
    expect(typed(['ArrowUp'])).toEqual(['190.8']);
    expect(beats()).toEqual([10, 190.8, 200]);
    const lines = logSince(mark).map((e) => e.msg);
    expect(lines).toContain('moved 2 keys by +0.8 beats');
    expect(lines.some((m) => m.includes('past the song'))).toBe(false);
  });

  it('a stored-line place that would carry the last key past the end takes the plain step, as → does — 190.4 and 199.4 on ⅓ to 190.733 and 199.733', () => {
    // (the field judged the place 190.734 against the song for the first key only: the block took it and its last key
    // went to 199.734, past the song's end at 199.7336 — → refuses that place in gridPlaced and takes the plain ⅓)
    act(() => { setKfPrefs({ kfGrid: '1/3' }); E.A!.totalBeats = 199.7336; });
    block([10, 190.4, 199.4], [1, 2]);
    run(['ArrowRight']);
    const arrows = beats();
    block([10, 190.4, 199.4], [1, 2]);
    expect(typed(['ArrowUp'])).toEqual(['190.733']);
    expect(beats()).toEqual([10, 190.733, 199.733]);
    expect(arrows).toEqual([10, 190.733, 199.733]);
    expect(beats().at(-1)!).toBeLessThanOrEqual(E.A!.totalBeats);
  });

  it('one key near the end is as it was: BEAT ↑ ↑ ↓ Enter from 199.2 reads 200, 200, 199 and lands where → → ← does (a regression guard)', () => {
    act(() => { setKfPrefs({ kfGrid: '1' }); });
    block([10, 199.2], [1]);
    run(['ArrowRight', 'ArrowRight', 'ArrowLeft']);
    const arrows = beats();
    block([10, 199.2], [1]);
    expect(typed(['ArrowUp', 'ArrowUp', 'ArrowDown'], 'BEAT')).toEqual(['200', '200', '199']);
    expect(beats()).toEqual([10, 199]);
    expect(arrows).toEqual([10, 199]);
  });

  it('a block near the start: MOVE ↓ ↓ ↑ Enter lands where ← ← → does — 0.8 and 10 on GRID 1 go to 1 and 10.2 (a regression guard)', () => {
    act(() => { setKfPrefs({ kfGrid: '1' }); });
    block([0.8, 10, 190], [0, 1]);
    run(['ArrowLeft', 'ArrowLeft', 'ArrowRight']);
    const arrows = beats();
    block([0.8, 10, 190], [0, 1]);
    expect(typed(['ArrowDown', 'ArrowDown', 'ArrowUp'])).toEqual(['0', '0', '1']);
    expect(beats()).toEqual([1, 10.2, 190]);
    expect(arrows).toEqual([1, 10.2, 190]);
  });

  it('a LINKed block near the start stops where its earliest key reaches the start: a partner a thousandth before the first key keeps MOVE at 0.001', () => {
    // (a vec2 "Pos" with LINK on: Y holds a cut 0.499 / 0.5 under X's 0.5, so moving X's 0.5 and 5 takes Y's cut along
    // and the block starts at 0.499. The field stopped at 0 for its own beat — a place the block cannot take — and its
    // ↑ back then read 0.5, where it began: Enter moved nothing while ← ← → moved the block)
    const lanes = () => act(() => {
      E.kfTracks = [
        { id: 'x', name: 'X', addr: '', color: '#ff0000', smooth: false, keys: [[0.5, 0.2], [5, 0.8], [30, 0.4]] },
        { id: 'y', name: 'Y', addr: '', color: '#00ff00', smooth: false, keys: [[0.499, 0.1], [0.5, 0.9], [40, 0.5]] },
      ];
      songDataFor('kf-entry').kfTracks = E.kfTracks;
      E.paramGroups = [{
        id: 'pos', label: 'Pos', kind: 'vec2', linkKeyEdits: true,
        components: [
          { id: 'cx', label: 'X', scalarTrackId: 'x', units: '', authoredRange: [0, 1], constantValue: 0 },
          { id: 'cy', label: 'Y', scalarTrackId: 'y', units: '', authoredRange: [0, 1], constantValue: 0 },
        ],
      }];
      songDataFor('kf-entry').paramGroups = E.paramGroups;
      useApp.setState({ kfSel: 'x' });
      refreshKeyframes();
    });
    const at = (id: string) => E.kfTracks.find((t) => t.id === id)!.keys.map((q) => q[0]);
    const pick = () => act(() => { selectKeys(E.kfTracks[0].keys.slice(0, 2)); });
    lanes(); pick();
    run(['ArrowLeft', 'ArrowLeft', 'ArrowRight']);
    const arrows = [at('x'), at('y')];
    lanes(); pick();
    expect(field('MOVE BEAT').value).toBe('0.5');
    const depth = undoDepth();
    expect(typed(['ArrowDown', 'ArrowDown', 'ArrowUp'])).toEqual(['0.001', '0.001', '0.501']);
    expect([at('x'), at('y')]).toEqual([[0.501, 5.001, 30], [0.5, 0.501, 40]]);
    expect(arrows).toEqual([[0.501, 5.001, 30], [0.5, 0.501, 40]]);
    expect(undoDepth()).toBe(depth + 1);
  });

  it('a block whose last key is less than a step from the end: MOVE ↑ ↓ ↓ Enter lands on 188.8 and 198, where → ← ← gives 189 and 198.2 — the trade-off, pinned (0.24.0 prerelease L2)', () => {
    // The field restarts its run where a press stopped it — here the block's reach, 190.8, off the GRID — and lays the
    // next SNAP steps from the line nearest that (191 → 190, 189: 189.8, 188.8). The arrows keep where their run began
    // and only clamp its total (→ ← ← is 190 + 0.8 then back to 190 − 1), so they land a step from the field. Kept so on
    // purpose: one key does exactly this (BEAT ↑ ↓ ↓ from 199.2 reads 200, 199, 198 where → ← ← gives 198.2) and that
    // single-key behaviour is pinned, so a block follows it. ↑ ↑ ↓ — the M5 case above — matches the arrows either way.
    act(() => { setKfPrefs({ kfGrid: '1' }); });
    block([10, 190, 199.2], [1, 2]);
    run(['ArrowRight', 'ArrowLeft', 'ArrowLeft']);
    const arrows = beats();
    block([10, 190, 199.2], [1, 2]);
    const depth = undoDepth();
    expect(typed(['ArrowUp', 'ArrowDown', 'ArrowDown'])).toEqual(['190.8', '189.8', '188.8']);
    expect(beats()).toEqual([10, 188.8, 198]);
    expect(arrows).toEqual([10, 189, 198.2]);
    expect(undoDepth()).toBe(depth + 1);
    // the one key it follows
    block([10, 199.2], [1]);
    run(['ArrowRight', 'ArrowLeft', 'ArrowLeft']);
    const one = beats();
    block([10, 199.2], [1]);
    expect(typed(['ArrowUp', 'ArrowDown', 'ArrowDown'], 'BEAT')).toEqual(['200', '199', '198']);
    expect(beats()).toEqual([10, 198]);
    expect(one).toEqual([10, 198.2]);
  });
});

describe('MOVE reads its block once a run of ↑ / ↓, not at every press (0.24.0 prerelease L1)', () => {
  // (read at every press, a run cost a whole withLinked + keyStarts over the selection per ↑ — 10 s a press on a LINKed
  // pair of 40k keys. Nothing applies until Enter, so the keys cannot move under a run: its first press reads the span
  // and the rest of the run keeps it; a run begins again — and reads it again — when the text is typed over, after Esc
  // or Enter)
  let drop: (() => void) | null = null;
  afterEach(() => { drop?.(); drop = null; });
  /** A TimeField of its own at beat 60 (step ½, the song 200 beats), its block [60, 199.2]: the input, the span reads. */
  function probe() {
    const at = document.createElement('div');
    document.body.appendChild(at);
    const r = createRoot(at);
    drop = () => { act(() => { r.unmount(); }); at.remove(); };
    const reads = { n: 0 };
    const span = () => { reads.n++; return [60, 199.2] as const; };
    const commits: TimeEntryOk[] = [];
    act(() => { r.render(<TimeField label="SPAN" beat={60} step={0.5} span={span} onCommit={(e) => { commits.push(e); }} />); });
    const input = at.querySelector('input')!;
    act(() => { input.focus(); });
    return { input, reads, commits };
  }

  it('↑ ↑ ↓ reads the span once — through the stop at the block reach — and lands where that span says', () => {
    const p = probe();
    const seen: string[] = [];
    for (const a of ['ArrowUp', 'ArrowUp', 'ArrowDown']) { key(p.input, a); seen.push(p.input.value); }
    // 60.5, then stopped at 60.8 (the last key reaches 200), then back from there
    expect(seen).toEqual(['60.5', '60.8', '60.3']);
    expect(p.reads.n).toBe(1);
    key(p.input, 'Enter');
    expect(p.commits).toEqual([{ ok: true, kind: 'abs', beat: 60.3 }]);
    expect(p.reads.n).toBe(1);
  });

  it('a run starts again, and reads the span again, when the text is typed over, after Esc and after Enter', () => {
    const p = probe();
    key(p.input, 'ArrowUp'); key(p.input, 'ArrowUp');
    expect(p.reads.n).toBe(1);
    typeInto(p.input, '61');
    key(p.input, 'ArrowUp'); key(p.input, 'ArrowUp');
    expect(p.input.value).toBe('60.8');                               // 61 is past the reach: stopped there
    expect(p.reads.n).toBe(2);
    key(p.input, 'Escape');
    act(() => { p.input.focus(); });
    key(p.input, 'ArrowUp');
    expect(p.reads.n).toBe(3);
    key(p.input, 'Enter');
    act(() => { p.input.focus(); });
    key(p.input, 'ArrowDown'); key(p.input, 'ArrowDown');
    expect(p.reads.n).toBe(4);
  });

  it('a relative run never reads it: +0 ↑ ↑ ↑ reads +1.5 and no span (a regression guard)', () => {
    // (read once when a run starts but only where a place needs it: a relative run adds its steps and has no use for it)
    const p = probe();
    typeInto(p.input, '+0');
    key(p.input, 'ArrowUp'); key(p.input, 'ArrowUp'); key(p.input, 'ArrowUp');
    expect(p.input.value).toBe('+1.5');
    expect(p.reads.n).toBe(0);
  });
});
