/**
 * 0.25.0 — the keys, the Edit menu and the view for the KEYFRAMES range (useKeyboard, editCommands, kfView).
 *  - With KEYFRAMES in front and the range on screen, Ctrl-C copies the range, Ctrl-X copies then clears it (LINE),
 *    Ctrl-V pastes the clipboard ONCE into it and Delete clears it (LINE), across its lanes — ONE undo step each for X, V
 *    and Delete (the copy none), nothing selected, the range kept. The Edit menu's Copy / Cut / Paste are the same calls.
 *  - Scrolled off screen, the range is not acted on unseen: one line ('the range CHORUS 2 is off screen — Z frames it'),
 *    nothing changes. From another panel Delete does not clear it.
 *  - Esc lets go of the range after the menus and the DRAW pencil, before the keys — with KEYFRAMES in front only: from
 *    SIGNAL NOTES it lets go of the notes selection, and the range stays.
 *  - Under a held gesture Edit › Cut / Copy / Paste are refused with the keyboard's own line.
 *  - With no range, Ctrl-V of a range clip pastes it once at the playhead.
 *  - A range survives Ctrl+Z / Ctrl+Y of a range write (they bring back no selection); an undo that brings back a key
 *    selection lets go of the range — a range and a key selection never exist together.
 *  - Shift+PgDn makes the next section the range; Z frames it.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeyboard } from './useKeyboard';
import { runEditMenu } from './editCommands';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack } from '@/engine/state';
import type { Analysis, Section } from '@/engine/analysis';
import { kfUi, selectKey, setKfRange } from '@/engine/drawKf';
import { clipInfo, hasRangeClip, rangeClipInfo } from '@/engine/keyframes';
import { clearHistory, redoDepth, undoDepth } from '@/engine/notes';
import { now, pause, seekTo, useTransport } from '@/engine/clock';
import { useProject } from '@/engine/projectStore';
import { useApp } from '@/store/app';
import { setKfPrefs } from '@/persist/prefs';
import { logEntries } from '@/log/log';

const sec = (name: string, start: number, end: number): Section => ({ name, start, end, e: 0.5, color: '#fff' });
/** 120 BPM, 30 s, 60 beats, sections on their bars: INTRO 0–16, CHORUS 16–32, VERSE 32–48, CHORUS 2 48–60. */
function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [sec('INTRO', 0, 8), sec('CHORUS', 8, 16), sec('VERSE', 16, 24), sec('CHORUS 2', 24, 30)] } as Analysis;
}
/** Straight keys from [beat, value] pairs: every key 'linear' but the last. */
const lin = (ks: [number, number][]): KfPoint[] => ks.map(([b, v], i): KfPoint => (i < ks.length - 1 ? [b, v, 'linear'] : [b, v]));
const tracks = (): KfTrack[] => [
  { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: lin([[0, 0.1], [16, 0.2], [20, 0.8], [24, 0.3], [28, 0.9], [32, 0.1], [40, 0.5], [48, 0.5], [56, 0.2], [60, 0.4]]) },
  { id: 'hue', name: 'Hue', addr: '/hue', color: '#7dd8ff', smooth: false, keys: lin([[0, 0.5], [16, 0.1], [24, 0.6], [32, 0.7], [44, 0.3], [48, 0.1], [60, 0.4]]) },
];

let host: HTMLDivElement, root: Root;
function Harness() {
  useKeyboard();
  return <>
    <div data-panel-key="keyframes"><div data-kf>KEYFRAMES</div></div>
    <div data-panel-key="lyrics"><div data-ly>LYRICS</div></div>
    <div data-panel-key="notes"><div data-sn>SIGNAL NOTES</div></div>
  </>;
}
function press(key: string, init: KeyboardEventInit = {}, target: Element = document.body) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  act(() => { target.dispatchEvent(event); });
  return event;
}
function activate(selector: string) { act(() => { host.querySelector(selector)!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); }); }
const lane = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const beats = (id: string) => lane(id).keys.map((k) => k[0]);
const snapshot = () => JSON.stringify(E.kfTracks.map((t) => t.keys));
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const msgsSince = (mark: number) => logEntries().filter((e) => e.id > mark).map((e) => e.msg);
const selected = () => kfUi.multi.size + (kfUi.keySel ? 1 : 0);
const range = () => kfUi.range && { from: kfUi.range.from, to: kfUi.range.to, label: kfUi.range.label };
const CHORUS = { from: 16, to: 32, label: 'CHORUS', source: 'section' as const };
const VERSE = { from: 32, to: 48, label: 'VERSE', source: 'section' as const };
const CHORUS2 = { from: 48, to: 60, label: 'CHORUS 2', source: 'section' as const };
const OFF_SCREEN = 'the range CHORUS 2 is off screen — Z frames it';

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  clearHistory();
  songDataFor('range-keys').analysis = analysis();
  setActiveSong('range-keys');
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfTracks = tracks();
  songDataFor('range-keys').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('range-keys').paramGroups = [];
  E.kfSolo = null; E.snMulti = new Set();
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.range = null; kfUi.rangePaint = null; kfUi.drag = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfSelAuto: false, kfMenu: null, kfDraw: false, midiLearn: null, snSel: null, settingsOpen: false });
  setKfPrefs({ kfGrid: '1/2', kfFollow: false });
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  useProject.setState({ dirty: false });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => { root.render(<Harness />); });
  activate('[data-kf]');
});
afterEach(() => {
  pause();
  kfUi.drag = null; kfUi.rangePaint = null; kfUi.range = null;
  act(() => { root.unmount(); });
  host.remove();
  vi.unstubAllGlobals();
});

describe('KEYFRAMES in front, the range on screen: Ctrl-C / X / V and Delete act on the range', () => {
  it('Ctrl-C copies the range (no step), Ctrl-X copies and clears it (one step), Ctrl-V pastes it once into another (one step), Delete clears (one step) — nothing selected, the range kept', () => {
    setKfRange(CHORUS);
    const d0 = undoDepth();
    let mark = lastLogId();
    expect(press('c', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(undoDepth()).toBe(d0);
    expect(hasRangeClip()).toBe(true);
    expect(rangeClipInfo()).toMatchObject({ lanes: 2, len: 16, label: 'CHORUS' });
    expect(msgsSince(mark)).toEqual([expect.stringMatching(/^range copied · CHORUS · 2 lanes · \d+ keys$/)]);
    expect(range()).toEqual({ from: 16, to: 32, label: 'CHORUS' });

    // Ctrl-X: copied, and CHORUS cleared (LINE) on both lanes — its edge keys stay, nothing strictly inside
    mark = lastLogId();
    expect(press('x', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(undoDepth()).toBe(d0 + 1);
    expect(beats('dim').filter((b) => b > 16 && b < 32)).toEqual([]);
    expect(beats('hue').filter((b) => b > 16 && b < 32)).toEqual([]);
    expect(beats('dim')).toEqual(expect.arrayContaining([16, 32]));
    expect(msgsSince(mark).at(-1)).toMatch(/^range cut · CHORUS · 2 lanes copied, 2 lanes cleared \(LINE\)/);
    expect(selected()).toBe(0);
    expect(range()).toEqual({ from: 16, to: 32, label: 'CHORUS' });

    // Ctrl-V into CHORUS 2 (48–60): the CHORUS copied before the clear, SAME PLACE, cut at the song's end
    setKfRange(CHORUS2);
    expect(press('v', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(undoDepth()).toBe(d0 + 2);
    const dim = lane('dim').keys;
    expect(dim.find((k) => k[0] === 52)?.[1]).toBe(0.8);                   // CHORUS's 20, 32 beats on
    expect(dim.find((k) => k[0] === 56)?.[1]).toBe(0.3);                   // its 24 (DIMMER's own 56 replaced)
    expect(lane('hue').keys.find((k) => k[0] === 56)?.[1]).toBe(0.6);
    expect(selected()).toBe(0);
    expect(range()).toEqual({ from: 48, to: 60, label: 'CHORUS 2' });

    // Delete / Backspace: VERSE cleared (LINE)
    setKfRange(VERSE);
    expect(press('Delete').defaultPrevented).toBe(true);
    expect(undoDepth()).toBe(d0 + 3);
    expect(beats('dim').filter((b) => b > 32 && b < 48)).toEqual([]);      // DIMMER's 40 gone
    expect(beats('hue').filter((b) => b > 32 && b < 48)).toEqual([]);      // HUE's 44 gone
    expect(selected()).toBe(0);
    expect(range()).toEqual({ from: 32, to: 48, label: 'VERSE' });
    // Backspace on what is already cleared: nothing plays differently — no step
    press('Backspace');
    expect(undoDepth()).toBe(d0 + 3);
  });

  it('Edit › Copy, Cut and Paste are the same calls', () => {
    setKfRange(CHORUS);
    const d0 = undoDepth();
    act(() => { runEditMenu('copy'); });
    expect(rangeClipInfo()).toMatchObject({ label: 'CHORUS', len: 16 });
    expect(undoDepth()).toBe(d0);
    act(() => { runEditMenu('cut'); });
    expect(undoDepth()).toBe(d0 + 1);
    expect(beats('dim').filter((b) => b > 16 && b < 32)).toEqual([]);
    setKfRange(CHORUS2);
    act(() => { runEditMenu('paste'); });
    expect(undoDepth()).toBe(d0 + 2);
    expect(lane('dim').keys.find((k) => k[0] === 52)?.[1]).toBe(0.8);
    expect(range()).toEqual({ from: 48, to: 60, label: 'CHORUS 2' });
    expect(selected()).toBe(0);
  });

  it('a painted range goes by its bars in the step and the log', () => {
    setKfRange({ from: 36, to: 46, label: '', source: 'paint' });
    const mark = lastLogId();
    press('Delete');
    expect(msgsSince(mark).at(-1)).toMatch(/^range cleared \(LINE\) · bars 10–12 · 2 lanes$/);
    expect(beats('dim').filter((b) => b > 36 && b < 46)).toEqual([]);
  });
});

describe('the range scrolled off screen: the keys say so and change nothing', () => {
  it('Ctrl-C, Ctrl-X, Ctrl-V and Delete — one line each, no step, the keys and the clipboard as they were', () => {
    setKfRange(CHORUS);
    press('c', { ctrlKey: true });                                         // (a clip to paste, copied while on screen)
    const clip = JSON.stringify(clipInfo());
    setKfRange(CHORUS2);
    E.kfZoom = 8; E.kfOff = 0;                                             // 7.5 beats in view: 0 … 7.5
    const before = snapshot();
    const d0 = undoDepth();
    const mark = lastLogId();
    for (const [key, init] of [['c', { ctrlKey: true }], ['x', { ctrlKey: true }], ['v', { ctrlKey: true }], ['Delete', {}]] as const) {
      expect(press(key, init).defaultPrevented).toBe(true);
    }
    expect(msgsSince(mark)).toEqual([OFF_SCREEN, OFF_SCREEN, OFF_SCREEN, OFF_SCREEN]);
    expect(snapshot()).toBe(before);
    expect(undoDepth()).toBe(d0);
    expect(JSON.stringify(clipInfo())).toBe(clip);
    expect(range()).toEqual({ from: 48, to: 60, label: 'CHORUS 2' });
    // Z frames it — and then the keys act on it
    press('z');
    press('Delete');
    expect(undoDepth()).toBe(d0 + 1);
  });
});

describe('another panel in front', () => {
  it('Delete and Ctrl-X do not touch the range, and it stays; back in KEYFRAMES, Delete clears it', () => {
    setKfRange(CHORUS);
    activate('[data-ly]');
    const before = snapshot();
    const d0 = undoDepth();
    expect(press('Delete').defaultPrevented).toBe(false);
    expect(press('x', { ctrlKey: true }).defaultPrevented).toBe(false);   // (no key selection beside a range: nothing to cut)
    expect(snapshot()).toBe(before);
    expect(undoDepth()).toBe(d0);
    expect(range()).toEqual({ from: 16, to: 32, label: 'CHORUS' });
    activate('[data-kf]');
    press('Delete');
    expect(undoDepth()).toBe(d0 + 1);
    expect(beats('dim').filter((b) => b > 16 && b < 32)).toEqual([]);
  });

  it('Ctrl-V takes the 0.24 key path — pasted at the playhead, the pasted keys selected, and so the range let go', () => {
    setKfRange(CHORUS);
    press('c', { ctrlKey: true });                                         // the range clip, copied in KEYFRAMES
    setKfRange(VERSE);
    activate('[data-ly]');
    seekTo(24);                                                            // beat 48
    const d0 = undoDepth();
    press('v', { ctrlKey: true });
    expect(undoDepth()).toBe(d0 + 1);
    expect(lane('dim').keys.find((k) => k[0] === 52)?.[1]).toBe(0.8);      // at the playhead, not into VERSE
    expect(beats('dim')).toContain(40);                                    // VERSE as it was
    expect(kfUi.multi.size).toBeGreaterThan(0);
    expect(kfUi.range).toBeNull();                                         // a range and a key selection never both
  });
});

describe('Esc: the menus and the DRAW pencil, then the range, then the keys', () => {
  it('the pencil goes first, then the range; a selection made afterwards goes on the next press', () => {
    setKfRange(CHORUS);
    useApp.setState({ kfDraw: true });
    press('Escape');
    expect(useApp.getState().kfDraw).toBe(false);
    expect(range()).toEqual({ from: 16, to: 32, label: 'CHORUS' });
    press('Escape');
    expect(kfUi.range).toBeNull();
    selectKey(lane('dim'), lane('dim').keys[2]);
    expect(kfUi.keySel).not.toBeNull();
    press('Escape');
    expect(kfUi.keySel).toBeNull();
    expect(useProject.getState().dirty).toBe(false);                       // view state: no unsaved mark
  });

  it('SIGNAL NOTES in front: Esc lets go of the notes selection and the range stays — back in KEYFRAMES, Esc lets go of the range', () => {
    setKfRange(CHORUS);
    setNotes([
      { id: 'n1', lane: 0, start: 4, dur: 2, label: '', velocity: 1, curve: 'flat' },
      { id: 'n2', lane: 0, start: 8, dur: 2, label: '', velocity: 1, curve: 'flat' },
    ]);
    activate('[data-sn]');
    E.snMulti = new Set(['n1', 'n2']);
    press('Escape');
    expect(E.snMulti.size).toBe(0);                                        // the first Esc is the notes selection's
    expect(range()).toEqual({ from: 16, to: 32, label: 'CHORUS' });
    press('Escape');                                                       // nothing of SIGNAL NOTES left: the range still stays
    expect(range()).toEqual({ from: 16, to: 32, label: 'CHORUS' });
    activate('[data-kf]');
    press('Escape');
    expect(kfUi.range).toBeNull();
  });

  it('LYRICS in front: Esc leaves the range to KEYFRAMES', () => {
    setKfRange(CHORUS);
    activate('[data-ly]');
    press('Escape');
    expect(range()).toEqual({ from: 16, to: 32, label: 'CHORUS' });
  });

  it('a menu open: Esc closes it and the range stays', () => {
    setKfRange(CHORUS);
    useApp.setState({ kfMenu: { target: 'range', trId: '', x: 0, y: 0, from: 'canvas' } as unknown as ReturnType<typeof useApp.getState>['kfMenu'] });
    press('Escape');
    expect(useApp.getState().kfMenu).toBeNull();
    expect(range()).toEqual({ from: 16, to: 32, label: 'CHORUS' });
  });
});

describe('under a held gesture', () => {
  it('Edit › Paste, Cut and Copy are refused with the keyboard\'s line, and nothing changes', () => {
    setKfRange(CHORUS);
    press('c', { ctrlKey: true });
    setKfRange(CHORUS2);
    kfUi.drag = {} as unknown as typeof kfUi.drag;                        // a key drag under way
    const before = snapshot();
    const d0 = undoDepth();
    let mark = lastLogId();
    act(() => { runEditMenu('paste'); });
    act(() => { runEditMenu('cut'); });
    act(() => { runEditMenu('copy'); });
    const menu = msgsSince(mark);
    expect(menu).toEqual([
      'paste: not while the pointer holds a gesture — let go first (Ctrl+Z takes the gesture back)',
      'cut: not while the pointer holds a gesture — let go first (Ctrl+Z takes the gesture back)',
      'copy: not while the pointer holds a gesture — let go first (Ctrl+Z takes the gesture back)',
    ]);
    // the keyboard's own line, word for word
    mark = lastLogId();
    press('v', { ctrlKey: true });
    expect(msgsSince(mark)).toEqual([menu[0]]);
    expect(snapshot()).toBe(before);
    expect(undoDepth()).toBe(d0);
    expect(rangeClipInfo()).toMatchObject({ label: 'CHORUS' });
    // a range being painted holds them the same
    kfUi.drag = null;
    kfUi.rangePaint = { b0: 4, b1: 8, free: false };
    mark = lastLogId();
    act(() => { runEditMenu('paste'); });
    press('Delete');
    expect(msgsSince(mark)).toEqual([menu[0], 'Delete: not while the pointer holds a gesture — let go first (Ctrl+Z takes the gesture back)']);
    expect(snapshot()).toBe(before);
    expect(range()).toEqual({ from: 48, to: 60, label: 'CHORUS 2' });
  });
});

describe('with no range, a range clip', () => {
  it('Ctrl-V pastes it once at the playhead — one step, the pasted keys selected, no range made', () => {
    setKfRange(CHORUS);
    press('c', { ctrlKey: true });
    press('Escape');
    expect(kfUi.range).toBeNull();
    seekTo(24);                                                            // beat 48
    const d0 = undoDepth();
    const mark = lastLogId();
    expect(press('v', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(undoDepth()).toBe(d0 + 1);
    expect(lane('dim').keys.find((k) => k[0] === 52)?.[1]).toBe(0.8);
    expect(lane('hue').keys.find((k) => k[0] === 56)?.[1]).toBe(0.6);
    expect(msgsSince(mark).some((m) => /^range CHORUS pasted @ /.test(m))).toBe(true);
    expect(kfUi.range).toBeNull();
    expect(kfUi.multi.size).toBeGreaterThan(0);
    for (const k of kfUi.multi) expect(lane('dim').keys.includes(k) || lane('hue').keys.includes(k)).toBe(true);
  });
});

describe('undo, redo and the range', () => {
  it('the range survives Ctrl+Z and Ctrl+Y of a range write — they bring back no selection', () => {
    setKfRange(VERSE);
    press('Delete');
    expect(beats('dim')).not.toContain(40);
    const d = undoDepth();
    press('z', { ctrlKey: true });
    expect(undoDepth()).toBe(d - 1);
    expect(beats('dim')).toContain(40);
    expect(selected()).toBe(0);
    expect(range()).toEqual({ from: 32, to: 48, label: 'VERSE' });
    expect(redoDepth()).toBe(1);
    press('y', { ctrlKey: true });
    expect(beats('dim')).not.toContain(40);
    expect(selected()).toBe(0);
    expect(range()).toEqual({ from: 32, to: 48, label: 'VERSE' });
  });

  it('undoing an older edit that brings back a key selection lets go of the range', () => {
    selectKey(lane('dim'), lane('dim').keys[2]);                         // the key on 20
    press('4');                                                           // Ease In on its segment: a step taken with it selected
    expect(lane('dim').keys[2][2]).toBe('easein');
    press('Escape');                                                      // the selection let go
    expect(selected()).toBe(0);
    setKfRange(CHORUS2);
    press('z', { ctrlKey: true });
    expect(lane('dim').keys[2][2]).toBe('linear');
    expect(selected()).toBe(1);                                            // the key the step carried, selected again
    expect(kfUi.range).toBeNull();                                         // and the range let go of: never both
  });
});

describe('Shift+Page Down and Z from the keyboard', () => {
  it('Shift+PgDn makes the next section the range and moves the playhead there; plain PgDn only jumps; Z frames the range', () => {
    const e1 = press('PageDown', { shiftKey: true });
    expect(e1.defaultPrevented).toBe(true);
    expect(range()).toEqual({ from: 16, to: 32, label: 'CHORUS' });
    expect(now()).toBeCloseTo(8, 9);
    press('PageDown', { shiftKey: true });
    expect(range()).toEqual({ from: 32, to: 48, label: 'VERSE' });
    press('PageDown');                                                    // PgDn: the playhead only, the range stays
    expect(now()).toBeCloseTo(24, 9);
    expect(range()).toEqual({ from: 32, to: 48, label: 'VERSE' });
    const mark = lastLogId();
    press('z');
    expect(msgsSince(mark)).toEqual(['view · framed the range VERSE (bars 9–12)']);
    // another panel in front: Shift+PgDn is not KEYFRAMES'
    activate('[data-ly]');
    press('PageDown', { shiftKey: true });
    expect(range()).toEqual({ from: 32, to: 48, label: 'VERSE' });
  });

  it('under a held gesture Shift+PgDn waits: the view stays and the log says why', () => {
    kfUi.rangePaint = { b0: 4, b1: 8, free: false };
    const mark = lastLogId();
    expect(press('PageDown', { shiftKey: true }).defaultPrevented).toBe(true);
    expect(kfUi.range).toBeNull();
    expect(now()).toBe(0);
    expect(msgsSince(mark)).toEqual(['view stays while the pointer holds a gesture']);
  });
});
