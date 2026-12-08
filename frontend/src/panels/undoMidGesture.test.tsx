/**
 * 0.23.1 round 3 — the KEYFRAMES editor and the keyboard together.
 * R3.3: Ctrl+Z (or Edit › Undo) while a key is held in a drag popped the DRAG's own snapshot, and the pointer
 * went on writing into keys the song no longer held. The undo now takes back the gesture under way — that IS the
 * undo, nothing older goes with it.
 * R3.1: the automatic fallbacks to the first lane (DEL TRACK, DEL PARAMETER, the PARAMETER dialog's delete) are
 * marked automatic, so F from another panel does not key a lane nobody picked.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { KfMenu } from '@/shell/KfMenus';
import { useKeyboard } from '@/shell/useKeyboard';
import { installNativeCommands } from '@/bridge/commands';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type SigNote } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfB2x, kfGeom, kfUi, type KfPlacedRow } from '@/engine/drawKf';
import { refreshKeyframes } from '@/engine/keyframes';
import { discardLastUndo, pushUndo, undoDepth } from '@/engine/notes';
import { isScrubbing, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';
import { logEntries } from '@/log/log';

// the harness of panels/kfCancelGestures.test.tsx: 400 × 216, a 60-beat song, lanes under a 16 px ruler
const rect = { left: 0, top: 0, width: 400, height: 216, right: 400, bottom: 216, x: 0, y: 0, toJSON: () => ({}) };
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let canvas: HTMLCanvasElement;
let listeners: Map<string, (payload: unknown) => void>;
let stopCommands: () => void;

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
function press(key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  act(() => { document.body.dispatchEvent(event); });
  return event;
}
function menu(command: string) { act(() => { listeners.get('strukture_native_command')!({ command }); }); }
function activate(selector: string) { act(() => { host!.querySelector(selector)!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); }); }
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const footer = (label: string) => [...host!.querySelectorAll<HTMLElement>('.kf-footer .sn-fbtn')].find((b) => b.textContent === label)!;
const dim = () => E.kfTracks.find((t) => t.id === 'dim')!;
function laneRow(id: string): KfPlacedRow { return kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === id)!; }
const X = (b: number) => kfB2x(b, kfGeom(canvas)!);
const Y = (id: string, v: number) => { const row = laneRow(id); return row.top + 6 + (1 - v) * (row.h - 12); };
const ORIGINAL: KfPoint[] = [[6, 0.2], [12, 0.8], [18, 0.4], [24, 0.6]];
const note = (id: string, start: number): SigNote => ({ id, lane: 0, start, dur: 1, label: id, velocity: 0.8, curve: 'hold' });
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const logSince = (mark: number) => logEntries().filter((e) => e.id > mark);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  listeners = new Map();
  vi.stubGlobal('__JUCE__', { backend: { emitEvent() {}, addEventListener: (name: string, cb: (p: unknown) => void) => { listeners.set(name, cb); return name; }, removeEventListener: (h: unknown) => { listeners.delete(String(h)); } } });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  while (undoDepth()) discardLastUndo();
  songDataFor('undo-mid').analysis = analysis();
  setActiveSong('undo-mid');
  E.kfTracks = [
    { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: JSON.parse(JSON.stringify(ORIGINAL)) as KfPoint[] },
    { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: true, keys: [[6, 0.5]] },
  ];
  songDataFor('undo-mid').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('undo-mid').paramGroups = E.paramGroups;
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([note('n1', 2)]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfSelAuto: false, kfMenu: null, snSel: null, edMenu: null, kfDraw: false, settingsOpen: false });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<Harness />); });
  act(() => { refreshKeyframes(); });
  canvas = host.querySelector('canvas')!;
  stopCommands = installNativeCommands();
});
afterEach(() => {
  stopCommands();
  if (isScrubbing()) scrubEnd();
  pause();
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('R3.3: an undo in the middle of a gesture takes back the gesture, and only it', () => {
  it('Ctrl+Z while a key is held in a drag: the key back, the edit before it kept, the pointer writes nothing more', () => {
    pushUndo(); setNotes([...E.notes, note('earlier', 8)]);          // an edit made before the drag
    const depth = undoDepth();
    const k = dim().keys[1];
    const p = { x: X(12), y: Y('dim', 0.8) };
    fire(canvas, 'pointerdown', p.x, p.y);
    fire(canvas, 'pointermove', p.x + 20, p.y - 10);
    expect(k[0]).not.toBe(12);                                        // under way
    const mark = lastLogId();
    press('z', { ctrlKey: true });
    expect(dim().keys).toEqual(ORIGINAL);
    expect(dim().keys[1]).toBe(k);
    expect(undoDepth()).toBe(depth);                                  // the drag's own snapshot is gone, the earlier step stays
    expect(E.notes.map((n) => n.id)).toEqual(['n1', 'earlier']);      // …and was not undone with it
    expect(logSince(mark).some((e) => /undo/.test(e.msg) && /drag|gesture/.test(e.msg))).toBe(true);
    fire(canvas, 'pointermove', p.x + 40, p.y - 20);                  // the button is still down: nothing is written
    fire(canvas, 'pointerup', p.x + 40, p.y - 20);
    expect(dim().keys).toEqual(ORIGINAL);
    expect(undoDepth()).toBe(depth);
    press('z', { ctrlKey: true });                                    // the next Ctrl+Z is an ordinary undo
    expect(E.notes.map((n) => n.id)).toEqual(['n1']);
  });

  it('Edit › Undo while a key is held in a drag: the same', () => {
    pushUndo(); setNotes([...E.notes, note('earlier', 8)]);
    const depth = undoDepth();
    const k = dim().keys[1];
    const p = { x: X(12), y: Y('dim', 0.8) };
    fire(canvas, 'pointerdown', p.x, p.y);
    fire(canvas, 'pointermove', p.x + 20, p.y - 10);
    menu('undo');
    expect(dim().keys).toEqual(ORIGINAL);
    expect(dim().keys[1]).toBe(k);                                    // the held key itself, back in place (not a copy under a live pointer)
    expect(kfUi.drag).toBeNull();
    expect(undoDepth()).toBe(depth);
    expect(E.notes.map((n) => n.id)).toEqual(['n1', 'earlier']);
    fire(canvas, 'pointermove', p.x + 40, p.y - 20);
    fire(canvas, 'pointerup', p.x + 40, p.y - 20);
    expect(dim().keys).toEqual(ORIGINAL);
  });

  it('nothing held: Ctrl+Z undoes the last step, as ever', () => {
    pushUndo(); setNotes([...E.notes, note('earlier', 8)]);
    press('z', { ctrlKey: true });
    expect(E.notes.map((n) => n.id)).toEqual(['n1']);
    expect(undoDepth()).toBe(0);
  });
});

describe('R3.1: the automatic fallbacks to the first lane are marked automatic', () => {
  it('DEL TRACK on the picked lane: the first lane takes over as an automatic selection — F from the WAVEFORM keys nothing', () => {
    act(() => { useApp.getState().setKfSel('hue'); });
    click(footer('DEL TRACK'));
    expect(E.kfTracks.map((t) => t.id)).toEqual(['dim']);
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: true });
    const depth = undoDepth();
    activate('[data-wf]');
    seekTo(15);
    press('f');
    expect(dim().keys).toHaveLength(4);
    expect(undoDepth()).toBe(depth);
  });

  it('DEL PARAMETER and the PARAMETER dialog\'s delete: the same', () => {
    E.kfTracks.push({ id: 'px', name: 'x', addr: '', color: '#fff', smooth: true, keys: [] }, { id: 'py', name: 'y', addr: '', color: '#fff', smooth: true, keys: [] });
    const vec = (id: string) => ({ id, label: 'Pos', kind: 'vec2' as const, linkKeyEdits: false, components: ['px', 'py'].map((t, i) => ({ id: `${id}c${i}`, label: 'XY'[i], scalarTrackId: t, units: '', authoredRange: [0, 1] as [number, number], constantValue: 0 })) });
    E.paramGroups = [vec('gp')]; songDataFor('undo-mid').paramGroups = E.paramGroups;
    act(() => { useApp.getState().setKfSel('px'); refreshKeyframes(); });
    click(footer('DEL PARAMETER'));
    expect(E.kfTracks.map((t) => t.id)).toEqual(['dim', 'hue']);
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: true });
    // the PARAMETER right-click dialog's Delete
    E.kfTracks.push({ id: 'px', name: 'x', addr: '', color: '#fff', smooth: true, keys: [] }, { id: 'py', name: 'y', addr: '', color: '#fff', smooth: true, keys: [] });
    E.paramGroups = [vec('gq')]; songDataFor('undo-mid').paramGroups = E.paramGroups;
    act(() => { useApp.getState().setKfSel('py'); refreshKeyframes(); });
    act(() => { useApp.getState().setKfMenu({ x: 10, y: 10, trId: 'px', groupId: 'gq', target: 'parameter', from: 'list' }); });
    const del = [...document.querySelectorAll<HTMLElement>('.kfmenu .item')].find((i) => (i.textContent ?? '').includes('Delete Pos'))!;
    click(del);
    expect(E.kfTracks.map((t) => t.id)).toEqual(['dim', 'hue']);
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: true });
  });

  it('a lane clicked in the list is a pick', () => {
    act(() => { useApp.getState().setKfSelAuto('dim'); });
    click(host!.querySelector('[data-kf-lane="hue"]')!);
    expect(useApp.getState()).toMatchObject({ kfSel: 'hue', kfSelAuto: false });
  });
});
