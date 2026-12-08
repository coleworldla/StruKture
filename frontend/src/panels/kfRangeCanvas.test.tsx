/**
 * 0.25.0 — making a KEYFRAMES range on the canvas, on a FATHOM-like song (180 BPM, Beat 1 at 2.1333 s: bar lines at
 * 2.4 + 4n; CHORUS 2 starts at 54 beats, its bar line is 54.4):
 *  - the band's double-click is its SECOND press: the section DRAWN under the pointer becomes the range (its snapped span
 *    with SNAP, its own times without), Shift grows the range; that press never seeks — and while the show plays no band
 *    press seeks at all;
 *  - Shift-drag on the band paints a range, its ends on the bar (Alt: off it); a held gesture with no undo step, that
 *    Ctrl+Z lets go of — and nothing older;
 *  - right-click in the band, or on a lane's empty space inside the range, opens the RANGE dialog;
 *  - the footer's range buttons (one undo step each, nothing selected), and a range and a key selection never together.
 * The wave-2 fixes pinned here too:
 *  - a Shift press that stays inside the 3 px dead zone the key drags use is a CLICK, not a paint: a hand that trembles on
 *    the first press of a Shift+double-click still grows the range it had (the review's P1, P4 and P5 wobbles);
 *  - with VIEW ▾ Section markers off the band's press keeps its scrub, but no range gesture starts there (the double-click,
 *    the Shift-paint, the right-click RANGE) — the music strip keeps its paint and its RANGE dialog;
 *  - the plain footer PASTE selects through selectWrittenKeys, and the plain footer COPY records its span with SNAP;
 *  - Ctrl+Z mid-paint logs one line, the paint's own — a drag taken back keeps the generic one.
 * And the wave-3 fix of that dead zone: the Shift press is HELD from the press on, as a key press is (kfUi.rangePaint set
 * at the press, pending: nothing drawn) — Z, PgUp / PgDn and redo wait under it even inside the zone, so the paint its
 * release makes lies under the pointer.
 * The final review's fixes: the band refuses to seek only while the song plays or timecode is locked and chased (FOLLOW
 * merely armed seeks the stopped playhead, as 0.24.2 did); a song switch mid-paint writes no undo line; the footer CUT
 * records its span with SNAP, as COPY does.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack } from '@/engine/state';
import type { Analysis, Section } from '@/engine/analysis';
import { expandLane, kfB2x, kfGeom, kfUi, selectedKeys, selectKeys, useKfSelection, type KfPlacedRow } from '@/engine/drawKf';
import { bumpKeyframes, clipInfo, hasRangeClip, refreshKeyframes, sampleKeys } from '@/engine/keyframes';
import { clearHistory, pushUndo, undoDepth } from '@/engine/notes';
import { isScrubbing, now, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';
import { editRedo, editUndo } from '@/shell/editCommands';
import { kfFrameSelection, kfGestureHeld, kfJumpSection } from '@/engine/kfView';
import { logEntries } from '@/log/log';
import { useProject } from '@/engine/projectStore';
import { DEFAULT_ENGINES, tcChasing, useTimecode, type NativeEngineState } from '@/engine/timecode';

// 400 × 216: the BPM strip and the music strip hidden, so the section band is y 0–16 and the lanes start at 16
const rect = { left: 0, top: 0, width: 400, height: 216, right: 400, bottom: 216, x: 0, y: 0, toJSON: () => ({}) };
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let canvas: HTMLCanvasElement;

const sec = (name: string, start: number, end: number): Section => ({ name, start, end, e: 0.5, color: '#abcdef' });
/** FATHOM-like: 180 BPM, 30 s (90 beats), a section every 6 s and a sliver just before DROP that merges onto its bar line. */
function fathom(): Analysis {
  const f = new Float32Array(10).fill(0.5);
  return {
    dur: 30, sr: 44100, bpm: 180, beatDur: 60 / 180, totalBeats: 90, beats: [0], downbeats: [0], tempoMap: [{ start: 0, bpm: 180, anchor: 2.1333 }],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [sec('INTRO', 0, 6), sec('VERSE', 6, 11.9), sec('SLIVER', 11.9, 12), sec('DROP', 12, 18), sec('CHORUS 2', 18, 24), sec('CHORUS 2 B', 24, 30)],
  } as Analysis;
}

/** DIMMER: a shape in CHORUS 2 (54.4–70.4) and a plain ramp through DROP (34.4–54.4); HUE flat at 0.5 (its top is empty space). */
const DIM: KfPoint[] = [[0, 0.1, 'linear'], [54.4, 0.2, 'linear'], [58.4, 0.9, 'linear'], [62.4, 0.3, 'linear'], [70.4, 0.5, 'linear'], [90, 0.5]];
const lanes = (): KfTrack[] => [
  { id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: DIM.map((k) => [...k] as KfPoint) },
  { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: false, keys: [[0, 0.5, 'linear'], [90, 0.5]] },
];
const dim = () => E.kfTracks[0];

function fire(el: Element, type: string, x: number, y: number, init: MouseEventInit = {}) {
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: Math.round(x), clientY: Math.round(y), button: type === 'contextmenu' ? 2 : 0, ...init });
  act(() => { el.dispatchEvent(ev); });
  return ev;
}
/** A pointer event on the canvas at a given timeStamp (ms): two presses a double-click apart, or not. */
function fireAt(type: string, x: number, y: number, t: number, init: MouseEventInit = {}) {
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: Math.round(x), clientY: Math.round(y), button: 0, ...init });
  Object.defineProperty(ev, 'timeStamp', { value: t });
  act(() => { canvas.dispatchEvent(ev); });
}
/** A mouse moving over the canvas with no button held (a hover). */
function hover(x: number, y: number) {
  const ev = new MouseEvent('pointermove', { bubbles: true, cancelable: true, clientX: Math.round(x), clientY: Math.round(y), buttons: 0 });
  Object.defineProperty(ev, 'pointerType', { value: 'mouse' });
  act(() => { canvas.dispatchEvent(ev); });
}
let clock = 10_000;
/**
 * A double-click on the band at beat `b`: two presses (and releases) 120 ms apart, then the dblclick — the scrub the first
 * one began let go of, as the window's pointerup does.
 */
function bandDouble(b: number, init: MouseEventInit = {}) {
  const x = X(b);
  clock += 2000;
  fireAt('pointerdown', x, BAND, clock, init); fireAt('pointerup', x, BAND, clock + 60, init);
  endScrub();
  fireAt('pointerdown', x, BAND, clock + 120, init); fireAt('pointerup', x, BAND, clock + 180, init);
  endScrub();
  fire(canvas, 'dblclick', x, BAND, init);
}
const BAND = 8;
/** The window's pointerup lets go of a scrub (App.tsx) — no App here. */
const endScrub = () => act(() => { if (isScrubbing()) scrubEnd(); });
function laneRow(id: string): KfPlacedRow { return kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === id)!; }
const X = (b: number) => kfB2x(b, kfGeom(canvas)!);
const Y = (id: string, v: number) => { const row = laneRow(id); return row.top + 6 + (1 - v) * (row.h - 12); };
const footer = (label: string) => [...host!.querySelectorAll<HTMLElement>('.kf-footer .sn-fbtn')].find((b) => b.textContent === label);
const footerLabels = () => [...host!.querySelectorAll<HTMLElement>('.kf-footer .sn-fbtn')].map((b) => b.textContent);
const click = (el: HTMLElement) => act(() => { el.click(); });
const logsSince = (n: number) => logEntries().slice(n).map((e) => e.msg);
function visibility(v: Partial<{ tempo: boolean; sections: boolean }>) {
  act(() => { usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, ...v } }, rev: s.rev + 1 })); });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  clearHistory();
  songDataFor('kf-range-canvas').analysis = fathom();
  setActiveSong('kf-range-canvas');
  E.kfTracks = lanes();
  songDataFor('kf-range-canvas').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('kf-range-canvas').paramGroups = E.paramGroups;
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null; kfUi.range = null; kfUi.rangePaint = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfMenu: null, snSel: null, edMenu: null, kfDraw: false, settingsOpen: false });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false, sections: true } }, rev: s.rev + 1 }));
  setKfPrefs({ kfFollow: false, kfLayers: { waveform: false, hits: false, cues: false } });
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  useTimecode.setState({ engines: DEFAULT_ENGINES(), native: [null, null, null, null] });
  seekTo(0);
  useProject.setState({ dirty: false });
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<div data-panel-key="keyframes"><KeyframesPanel /></div>); });
  act(() => { refreshKeyframes(); });
  canvas = host.querySelector('canvas')!;
});
afterEach(() => {
  endScrub();
  act(() => { useTransport.setState({ playing: false }); pause(); });
  useTimecode.setState({ engines: DEFAULT_ENGINES(), native: [null, null, null, null] });
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  kfUi.range = null; kfUi.rangePaint = null;
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('the band\'s double-click makes the drawn section the range', () => {
  it('SNAP on: CHORUS 2 on its bar lines, 54.4–70.4, and the log says what SNAP did; SNAP off (G): its own times', () => {
    const n = logEntries().length;
    bandDouble(60);
    expect(kfUi.range).toMatchObject({ from: 54.4, to: 70.4, label: 'CHORUS 2', source: 'section' });
    expect(logsSince(n)).toContain('range · CHORUS 2 · bars 14–17 (beats 54.4–70.4) — CHORUS 2 starts 0.4 beats before its bar line and ends 1.6 beats after its bar line; SNAP put the range on the bar (G: the section\'s own time)');
    expect(useProject.getState().dirty).toBe(false);                   // the view, not the project
    expect(undoDepth()).toBe(0);
    act(() => { useApp.setState({ kfSnap: false }); });
    const m = logEntries().length;
    bandDouble(54.2);                                                   // drawn at 54 with SNAP off: CHORUS 2 there
    expect(kfUi.range).toMatchObject({ from: 54, to: 72, label: 'CHORUS 2', source: 'section' });
    expect(logsSince(m)).toContain('range · CHORUS 2 · bars 13–18 (beats 54–72)');
  });

  it('hits what is drawn: between CHORUS 2\'s own start and its bar line the band is DROP\'s with SNAP', () => {
    bandDouble(54.2);
    expect(kfUi.range).toMatchObject({ from: 34.4, to: 54.4, label: 'DROP' });
  });

  it('paused, the first press seeks and the second does not; while playing no press seeks — the hover says why', () => {
    const x = X(60);
    const rev0 = useTransport.getState().posRev;
    fireAt('pointerdown', x, BAND, 1000);
    expect(isScrubbing()).toBe(true);                                   // the first press: a scrub, as ever
    fireAt('pointerup', x, BAND, 1060);
    endScrub();
    const rev1 = useTransport.getState().posRev;
    expect(rev1).toBeGreaterThan(rev0);
    fireAt('pointerdown', x, BAND, 1150);                               // the second: the range, no seek
    expect(isScrubbing()).toBe(false);
    expect(useTransport.getState().posRev).toBe(rev1);
    expect(kfUi.range).toMatchObject({ from: 54.4, to: 70.4 });
    fireAt('pointerup', x, BAND, 1200);
    act(() => { kfUi.range = null; useTransport.setState({ playing: true }); });
    const rev2 = useTransport.getState().posRev;
    fireAt('pointerdown', X(40), BAND, 5000);
    expect(isScrubbing()).toBe(false);
    expect(kfUi.readout?.text).toContain('playing — the band does not seek (PgUp/PgDn move the view)');
    fireAt('pointerup', X(40), BAND, 5050);
    fireAt('pointerdown', X(40), BAND, 5120);
    fireAt('pointerup', X(40), BAND, 5170);
    expect(isScrubbing()).toBe(false);
    expect(useTransport.getState().posRev).toBe(rev2);
    expect(kfUi.range).toMatchObject({ from: 34.4, to: 54.4, label: 'DROP' });
    // (the music strip keeps its scrub while playing: 'the music strip paints too' below)
    act(() => { useTransport.setState({ playing: false }); });
  });

  it('FOLLOW armed with no timecode arriving is no chase (the final review): stopped, a band press seeks as 0.24.2 did; playing, or locked and chased, it does not — the hover says which', () => {
    const engines = DEFAULT_ENGINES();
    engines[2] = { ...engines[2], on: true, follow: true };            // LTC with its FOLLOW chip on, nothing locked
    act(() => { useTimecode.setState({ engines, native: [null, null, null, null] }); });
    expect(tcChasing()).toBe(true);                                     // armed
    expect(useTransport.getState().playing).toBe(false);
    const rev0 = useTransport.getState().posRev;
    fireAt('pointerdown', X(40), BAND, 1000);
    expect(isScrubbing()).toBe(true);                                   // the stopped playhead seeks
    fireAt('pointerup', X(40), BAND, 1060);
    endScrub();
    expect(useTransport.getState().posRev).toBeGreaterThan(rev0);
    hover(X(40), BAND);
    expect(kfUi.readout?.text).toBe('DROP · bars 9–13 — double-click: range · Shift-drag: paint a range (Alt: off the bar) · right-click: RANGE');
    // playing: no seek, and the hover says it plays
    act(() => { useTransport.setState({ playing: true }); });
    const rev1 = useTransport.getState().posRev;
    fireAt('pointerdown', X(60), BAND, 5000);
    expect(isScrubbing()).toBe(false);
    expect(kfUi.readout?.text).toContain('— playing — the band does not seek (PgUp/PgDn move the view)');
    fireAt('pointerup', X(60), BAND, 5050);
    expect(useTransport.getState().posRev).toBe(rev1);
    // stopped, the engine locked and chased (FOLLOW holding a pause by hand while the clock arrives): no seek either
    const locked: NativeEngineState = { inputLocked: true, sourceState: 'running', timecode: '01:00:04:00', currentSec: 3604, generatorRunning: false };
    act(() => { useTransport.setState({ playing: false }); useTimecode.setState({ native: [null, null, locked, null] }); });
    fireAt('pointerdown', X(60), BAND, 9000);
    expect(isScrubbing()).toBe(false);
    expect(kfUi.readout?.text).toContain('— chasing timecode — the band does not seek (PgUp/PgDn move the view)');
    fireAt('pointerup', X(60), BAND, 9050);
    expect(useTransport.getState().posRev).toBe(rev1);
  });

  it('two presses more than a double-click apart, or a few px apart, are two first presses: no range', () => {
    fireAt('pointerdown', X(60), BAND, 1000); fireAt('pointerup', X(60), BAND, 1050); endScrub();
    fireAt('pointerdown', X(60), BAND, 1600); fireAt('pointerup', X(60), BAND, 1650); endScrub();
    expect(kfUi.range).toBeNull();
    fireAt('pointerdown', X(60), BAND, 3000); fireAt('pointerup', X(60), BAND, 3050); endScrub();
    fireAt('pointerdown', X(60) + 8, BAND, 3100); fireAt('pointerup', X(60) + 8, BAND, 3150); endScrub();
    expect(kfUi.range).toBeNull();
    // a lane press then a band press: not the band's double-click
    fireAt('pointerdown', X(60), 17, 4000); fireAt('pointerup', X(60), 17, 4050); endScrub();
    fireAt('pointerdown', X(60), 14, 4100); fireAt('pointerup', X(60), 14, 4150); endScrub();
    expect(kfUi.range).toBeNull();
  });

  it('Shift on the second press grows the range to take the section in', () => {
    bandDouble(60);
    const n = logEntries().length;
    bandDouble(40, { shiftKey: true });                                 // DROP, before it
    expect(kfUi.range).toMatchObject({ from: 34.4, to: 70.4, label: 'DROP → CHORUS 2', source: 'section' });
    expect(logsSince(n).some((l) => l.startsWith('range · DROP → CHORUS 2 · bars 9–17 (beats 34.4–70.4)'))).toBe(true);
    bandDouble(80, { shiftKey: true });                                 // CHORUS 2 B, after
    expect(kfUi.range).toMatchObject({ from: 34.4, to: 90, label: 'DROP → CHORUS 2 B' });
    bandDouble(20, { shiftKey: true });                                 // VERSE: inside no more, before it
    expect(kfUi.range).toMatchObject({ from: 18.4, to: 90, label: 'VERSE → CHORUS 2 B' });
    // with no range, Shift is a plain double-click
    act(() => { kfUi.range = null; });
    bandDouble(60, { shiftKey: true });
    expect(kfUi.range).toMatchObject({ from: 54.4, to: 70.4, label: 'CHORUS 2' });
  });

  it('with VIEW ▾ Section markers off the band\'s double-click does nothing, and the hover says why', () => {
    visibility({ sections: false });
    const keys = JSON.stringify(E.kfTracks);
    bandDouble(60);
    expect(kfUi.range).toBeNull();
    expect(JSON.stringify(E.kfTracks)).toBe(keys);
    hover(X(60), BAND);
    expect(kfUi.readout?.text).toBe('sections are hidden — VIEW ▾ Section markers');
  });

  it('the band hover names the section drawn there, its bars and what the band does', () => {
    hover(X(60), BAND);
    expect(kfUi.readout?.text).toBe('CHORUS 2 · bars 14–17 — double-click: range · Shift-drag: paint a range (Alt: off the bar) · right-click: RANGE');
    act(() => { useApp.setState({ kfSnap: false }); });
    hover(X(54.2), BAND);
    expect(kfUi.readout?.text).toBe('CHORUS 2 · bars 13–18 — double-click: range · Shift-drag: paint a range (Alt: off the bar) · right-click: RANGE');
  });

  it('a new range lets go of the key selection, and a key clicked lets go of the range', () => {
    const k = dim().keys[2];
    fire(canvas, 'pointerdown', X(58.4), Y('dim', 0.9)); fire(canvas, 'pointerup', X(58.4), Y('dim', 0.9));
    expect(kfUi.keySel?.key).toBe(k);
    bandDouble(60);
    expect(kfUi.range).not.toBeNull();
    expect(kfUi.keySel).toBeNull();
    expect(kfUi.multi.size).toBe(0);
    fire(canvas, 'pointerdown', X(58.4), Y('dim', 0.9)); fire(canvas, 'pointerup', X(58.4), Y('dim', 0.9));
    expect(kfUi.keySel?.key).toBe(k);
    expect(kfUi.range).toBeNull();
  });

  it('a marquee\'s first key lets go of the range, and Ctrl+Z mid-marquee gives it back with the empty selection', () => {
    bandDouble(60);
    const r = kfUi.range;
    fire(canvas, 'pointerdown', X(56), 18, { shiftKey: true });         // empty lane space: a marquee
    expect(kfUi.range).toBe(r);                                         // nothing caught yet
    fire(canvas, 'pointermove', X(64), 200, { shiftKey: true });
    expect(kfUi.multi.size).toBeGreaterThan(0);
    expect(kfUi.range).toBeNull();
    let undone = false;
    act(() => { undone = editUndo(); });
    expect(undone).toBe(true);
    expect(kfUi.multi.size).toBe(0);
    expect(kfUi.range).toBe(r);
  });
});

describe('Shift-drag paints a range', () => {
  it('on the bar with SNAP; the paint is a held gesture drawn on the hover layer, no scrub, no undo step', () => {
    const n = logEntries().length;
    fire(canvas, 'pointerdown', X(20), BAND, { shiftKey: true });       // beat 20.025
    expect(isScrubbing()).toBe(false);
    expect(kfUi.rangePaint).toMatchObject({ pending: true });           // (held from the press — a click, drawn as nothing, until it leaves the 3 px dead zone)
    fire(canvas, 'pointermove', X(45), 60, { shiftKey: true });         // (the pointer may wander over the lanes)
    expect(kfUi.rangePaint).toMatchObject({ free: false });
    expect(kfUi.rangePaint!.pending).toBeFalsy();
    expect(kfUi.rangePaint!.b0).toBeCloseTo(20.025, 9);                 // from the press, not from where it left the zone
    expect(kfUi.rangePaint!.b1).toBeCloseTo(45, 9);
    expect(kfUi.readout?.text).toBe('range · bars 5–11 (beats 18.4–46.4)');
    expect(kfUi.range).toBeNull();                                      // nothing until the release
    fire(canvas, 'pointerup', X(45), 60, { shiftKey: true });
    expect(kfUi.rangePaint).toBeNull();
    expect(kfUi.range).toMatchObject({ from: 18.4, to: 46.4, label: '', source: 'paint' });
    expect(logsSince(n)).toContain('range · bars 5–11 (beats 18.4–46.4)');
    expect(undoDepth()).toBe(0);
    expect(useProject.getState().dirty).toBe(false);
  });

  it('Alt held frees its ends onto the 1/1000 grid; with SNAP off they are there anyway', () => {
    fire(canvas, 'pointerdown', X(20), BAND, { shiftKey: true, altKey: true });
    fire(canvas, 'pointermove', X(45), BAND, { shiftKey: true, altKey: true });
    expect(kfUi.rangePaint!.free).toBe(true);
    fire(canvas, 'pointerup', X(45), BAND, { shiftKey: true, altKey: true });
    expect(kfUi.range).toMatchObject({ from: 20.025, to: 45, source: 'paint' });
    act(() => { useApp.setState({ kfSnap: false }); });
    fire(canvas, 'pointerdown', X(30), BAND, { shiftKey: true });
    fire(canvas, 'pointermove', X(10), BAND, { shiftKey: true });       // painted leftwards
    fire(canvas, 'pointerup', X(10), BAND, { shiftKey: true });
    expect(kfUi.range).toMatchObject({ from: 9.9, to: 29.925 });              // (the px under X(10) and X(30), on the grid)
  });

  it('a paint under 0.02 beat makes no range', () => {
    act(() => { E.kfZoom = 100; E.kfOff = 40; refreshKeyframes(); });  // 0.00225 beat a px
    fire(canvas, 'pointerdown', 200, BAND, { shiftKey: true, altKey: true });
    fire(canvas, 'pointermove', 204, BAND, { shiftKey: true, altKey: true });
    fire(canvas, 'pointerup', 204, BAND, { shiftKey: true, altKey: true });
    expect(kfUi.rangePaint).toBeNull();
    expect(kfUi.range).toBeNull();
    // on the bar, both ends on one bar line: none either, and the log says why
    act(() => { E.kfZoom = 1; E.kfOff = 0; refreshKeyframes(); });
    const n = logEntries().length;
    fire(canvas, 'pointerdown', X(19), BAND, { shiftKey: true });       // 18.9 → 20.025: both nearest 18.4
    fire(canvas, 'pointermove', X(20), BAND, { shiftKey: true });
    fire(canvas, 'pointerup', X(20), BAND, { shiftKey: true });
    expect(kfUi.range).toBeNull();
    expect(logsSince(n)).toContain('no range — SNAP put both ends of the paint on one bar line (hold Alt: off the bar)');
  });

  it('Ctrl+Z mid-paint lets go of it — and nothing older: the step under it stays', () => {
    act(() => { pushUndo({ label: 'older' }); dim().keys[0][1] = 0.33; bumpKeyframes(); });
    const depth = undoDepth();
    fire(canvas, 'pointerdown', X(20), BAND, { shiftKey: true });
    fire(canvas, 'pointermove', X(45), BAND, { shiftKey: true });
    expect(kfUi.rangePaint).not.toBeNull();
    const n = logEntries().length;
    let r = false;
    act(() => { r = editUndo(); });
    expect(r).toBe(true);
    expect(kfUi.rangePaint).toBeNull();
    expect(logsSince(n)).toContain('undo · the range paint was let go — nothing older');
    expect(undoDepth()).toBe(depth);
    expect(dim().keys[0][1]).toBe(0.33);                                // the older step was not popped
    fire(canvas, 'pointermove', X(50), BAND, { shiftKey: true });       // the pointer, still down, paints nothing more
    fire(canvas, 'pointerup', X(50), BAND, { shiftKey: true });
    expect(kfUi.range).toBeNull();
    expect(kfUi.rangePaint).toBeNull();
  });

  it('a lost release, a cancel or the window losing focus lets the paint go: no range', () => {
    fire(canvas, 'pointerdown', X(20), BAND, { shiftKey: true });
    fire(canvas, 'pointermove', X(45), BAND, { shiftKey: true });
    fire(canvas, 'pointercancel', X(45), BAND);
    expect(kfUi.rangePaint).toBeNull();
    expect(kfUi.range).toBeNull();
    fire(canvas, 'pointerdown', X(25), BAND, { shiftKey: true });       // (not where the last press was: no double-click)
    fire(canvas, 'pointermove', X(45), BAND, { shiftKey: true });
    act(() => { window.dispatchEvent(new Event('blur')); });
    expect(kfUi.rangePaint).toBeNull();
    expect(kfUi.range).toBeNull();
  });

  it('the music strip paints too, and its plain press still scrubs while playing', () => {
    act(() => { setKfPrefs({ kfLayers: { waveform: true, hits: false, cues: false } }); refreshKeyframes(); });
    const strip = 16 + 8;                                               // (the music strip under the band)
    fire(canvas, 'pointerdown', X(20), strip, { shiftKey: true });
    fire(canvas, 'pointermove', X(45), strip, { shiftKey: true });
    fire(canvas, 'pointerup', X(45), strip, { shiftKey: true });
    expect(kfUi.range).toMatchObject({ from: 18.4, to: 46.4, source: 'paint' });
    act(() => { useTransport.setState({ playing: true }); });
    fire(canvas, 'pointerdown', X(30), strip);
    expect(isScrubbing()).toBe(true);
    endScrub();
    act(() => { useTransport.setState({ playing: false }); });
  });

  it('Ctrl+Z mid-paint logs one line, the paint\'s own; a key drag taken back keeps the generic line', () => {
    fire(canvas, 'pointerdown', X(20), BAND, { shiftKey: true });
    fire(canvas, 'pointermove', X(45), BAND, { shiftKey: true, buttons: 1 });
    expect(kfUi.rangePaint).not.toBeNull();
    const n = logEntries().length;
    act(() => { editUndo(); });
    expect(logsSince(n).filter((l) => l.startsWith('undo ·'))).toEqual(['undo · the range paint was let go — nothing older']);
    fire(canvas, 'pointerup', X(45), BAND, { shiftKey: true });
    // a key dragged past its dead zone, then Ctrl+Z: the drag says nothing of its own — the generic line, once
    fire(canvas, 'pointerdown', X(58.4), Y('dim', 0.9));
    fire(canvas, 'pointermove', X(60), Y('dim', 0.5), { buttons: 1 });
    expect(kfUi.drag).not.toBeNull();
    const m = logEntries().length;
    let r = false;
    act(() => { r = editUndo(); });
    expect(r).toBe(true);
    expect(logsSince(m).filter((l) => l.startsWith('undo ·'))).toEqual(['undo · the gesture under way was taken back (the drag, stretch, bend or stroke) — nothing older']);
    fire(canvas, 'pointerup', X(60), Y('dim', 0.5));
    expect(dim().keys).toEqual(DIM);
  });

  it('a song switch mid-paint (a set-list advance, FOLLOW) lets it go without a line — nothing was undone (the final review); Ctrl+Z mid-paint still says its own', () => {
    const other = songDataFor('kf-range-canvas-other');
    other.analysis = fathom(); other.kfTracks = lanes(); other.paramGroups = [];
    act(() => { pushUndo({ label: 'older' }); dim().keys[0][1] = 0.33; bumpKeyframes(); });
    const depth = undoDepth();
    fire(canvas, 'pointerdown', X(20), BAND, { shiftKey: true });
    fire(canvas, 'pointermove', X(45), BAND, { shiftKey: true, buttons: 1 });
    expect(kfUi.rangePaint).not.toBeNull();
    expect(kfUi.rangePaint!.pending).toBeFalsy();                       // painting, past its dead zone
    const n = logEntries().length;
    act(() => { setActiveSong('kf-range-canvas-other'); });
    expect(kfUi.rangePaint).toBeNull();
    expect(logsSince(n).filter((l) => l.startsWith('undo ·'))).toEqual([]);
    fire(canvas, 'pointerup', X(45), BAND, { shiftKey: true });
    expect(kfUi.range).toBeNull();
    // back on the first song its step is where it was — nothing was popped — and an undo mid-paint still says so itself
    act(() => { setActiveSong('kf-range-canvas'); });
    expect(undoDepth()).toBe(depth);
    expect(dim().keys[0][1]).toBe(0.33);
    fire(canvas, 'pointerdown', X(25), BAND, { shiftKey: true });
    fire(canvas, 'pointermove', X(50), BAND, { shiftKey: true, buttons: 1 });
    expect(kfUi.rangePaint).not.toBeNull();
    const m = logEntries().length;
    act(() => { editUndo(); });
    expect(logsSince(m).filter((l) => l.startsWith('undo ·'))).toEqual(['undo · the range paint was let go — nothing older']);
    expect(undoDepth()).toBe(depth);
    fire(canvas, 'pointerup', X(50), BAND, { shiftKey: true });
  });
});

describe('a Shift press that stays inside the 3 px dead zone is a click, not a paint', () => {
  /**
   * A Shift+double-click on the band at canvas x `x` whose FIRST press trembles `dx` px before its release (the review's
   * wobble), then a still second press 120 ms later and the dblclick. Returns the paint the tremble left under way —
   * still pending: the press held, nothing painted, nothing drawn.
   */
  function wobbledShiftDouble(x: number, dx = 1): typeof kfUi.rangePaint {
    clock += 2000;
    const s = { shiftKey: true };
    fireAt('pointerdown', x, BAND, clock, s);
    fireAt('pointermove', x + dx, BAND, clock + 20, { ...s, buttons: 1 });
    const painted = kfUi.rangePaint && { ...kfUi.rangePaint };
    fireAt('pointerup', x + dx, BAND, clock + 60, s);
    fireAt('pointerdown', x, BAND, clock + 120, s); fireAt('pointerup', x, BAND, clock + 180, s);
    fire(canvas, 'dblclick', x, BAND, s);
    return painted;
  }
  /** The range lines the log gained since `n`: made ('range · …') or refused ('no range …'). */
  const rangeLines = (n: number) => logsSince(n).filter((l) => l.startsWith('range ·') || l.startsWith('no range'));

  it('SNAP off (P4): a 1 px wobble on the first press still grows CHORUS 2 to DROP → CHORUS 2', () => {
    act(() => { useApp.setState({ kfSnap: false }); });
    bandDouble(60);
    expect(kfUi.range).toMatchObject({ from: 54, to: 72, label: 'CHORUS 2', source: 'section' });
    const n = logEntries().length;
    const painted = wobbledShiftDouble(X(40));
    expect(kfUi.range).toMatchObject({ from: 36, to: 72, label: 'DROP → CHORUS 2', source: 'section' });
    expect(rangeLines(n)).toEqual(['range · DROP → CHORUS 2 · bars 9–18 (beats 36–72)']);
    expect(painted).toMatchObject({ pending: true });
  });

  it('SNAP on (P5): a wobble across a half-bar point makes no bar range of its own — the union is kept', () => {
    bandDouble(60);
    expect(kfUi.range).toMatchObject({ from: 54.4, to: 70.4, label: 'CHORUS 2' });
    const n = logEntries().length;
    const painted = wobbledShiftDouble(X(44.4) - 0.6);                  // 197 → 198 px: across 44.4, halfway between bar lines
    expect(kfUi.range).toMatchObject({ from: 34.4, to: 70.4, label: 'DROP → CHORUS 2', source: 'section' });
    expect(rangeLines(n)).toHaveLength(1);
    expect(rangeLines(n)[0].startsWith('range · DROP → CHORUS 2 · bars 9–17 (beats 34.4–70.4)')).toBe(true);
    expect(painted).toMatchObject({ pending: true });
  });

  it('SNAP on (P1): a wobble on one bar says no false no-range line', () => {
    bandDouble(60);
    const n = logEntries().length;
    wobbledShiftDouble(X(40));
    expect(logsSince(n).some((l) => l.startsWith('no range'))).toBe(false);
    expect(kfUi.range).toMatchObject({ from: 34.4, to: 70.4, label: 'DROP → CHORUS 2' });
  });

  it('a Shift click alone makes no range and leaves the one there; Ctrl+Z inside the dead zone undoes the step before it', () => {
    bandDouble(60);
    const r = kfUi.range;
    const n = logEntries().length;
    fire(canvas, 'pointerdown', X(20), BAND, { shiftKey: true });
    fire(canvas, 'pointermove', X(20) + 2, BAND + 1, { shiftKey: true, buttons: 1 });   // (2.2 px: still inside)
    fire(canvas, 'pointerup', X(20) + 2, BAND + 1, { shiftKey: true });
    expect(kfUi.range).toBe(r);
    expect(logsSince(n)).toEqual([]);
    // no paint under way: an undo is the undo of the step before, and the press is let go
    act(() => { pushUndo({ label: 'older' }); dim().keys[0][1] = 0.33; bumpKeyframes(); });
    fire(canvas, 'pointerdown', X(25), BAND, { shiftKey: true });
    fire(canvas, 'pointermove', X(25) + 1, BAND, { shiftKey: true, buttons: 1 });
    let undone = false;
    act(() => { undone = editUndo(); });
    expect(undone).toBe(true);
    expect(dim().keys[0][1]).toBe(0.1);
    expect(logsSince(n).some((l) => l.includes('range paint'))).toBe(false);
    fire(canvas, 'pointermove', X(45), BAND, { shiftKey: true, buttons: 1 });   // the press was let go: nothing paints
    expect(kfUi.rangePaint).toBeNull();
    fire(canvas, 'pointerup', X(45), BAND, { shiftKey: true });
    expect(kfUi.range?.from).toBe(54.4);
  });
});

describe('a Shift press is held from the press on — inside its dead zone too', () => {
  const HELD = 'view stays while the pointer holds a gesture';

  it('Z under it: the view stays, and the paint the release makes lies under the pointer', () => {
    act(() => { useApp.setState({ kfSnap: false }); E.kfZoom = 3; E.kfOff = 45; refreshKeyframes(); });
    const x0 = X(50);                                                   // (67 px: beat 50.025 in this view)
    fire(canvas, 'pointerdown', x0, BAND, { shiftKey: true });
    expect(kfGestureHeld()).toBe(true);                                 // held at the press, as a key press is
    expect(kfUi.rangePaint).toMatchObject({ pending: true });
    const n = logEntries().length;
    let said = '';
    act(() => { said = kfFrameSelection(); });
    expect(said).toBe(HELD);
    expect(logsSince(n)).toEqual([HELD]);
    expect([E.kfZoom, E.kfOff]).toEqual([3, 45]);                       // not the whole song under the held press
    fire(canvas, 'pointermove', x0 + 60, BAND, { shiftKey: true, buttons: 1 });
    fire(canvas, 'pointerup', x0 + 60, BAND, { shiftKey: true });
    // from the press to the release, in the view the hand saw (not 28.575–50.025, left of everything it crossed)
    expect(kfUi.range).toMatchObject({ from: 50.025, to: 54.525, source: 'paint' });
  });

  it('PgDn under it: refused, the paused playhead stays — and the release inside the zone is a click', () => {
    act(() => { E.kfZoom = 3; E.kfOff = 0; refreshKeyframes(); });
    fire(canvas, 'pointerdown', X(10), BAND, { shiftKey: true });
    const n = logEntries().length;
    let jumped = true;
    act(() => { jumped = kfJumpSection(1); });
    expect(jumped).toBe(false);
    expect(logsSince(n)).toEqual([HELD]);
    expect(now()).toBe(0);
    fire(canvas, 'pointerup', X(10), BAND, { shiftKey: true });
    expect(kfGestureHeld()).toBe(false);
    expect(kfUi.rangePaint).toBeNull();
    expect(kfUi.range).toBeNull();
  });

  it('redo under it (Ctrl+Z with Shift still down is Ctrl+Shift+Z): refused with the held line — the drag then paints', () => {
    act(() => { pushUndo({ label: 'dim' }); dim().keys[1][1] = 0.7; bumpKeyframes(); });
    act(() => { editUndo(); });
    expect(dim().keys[1][1]).toBe(0.2);
    fire(canvas, 'pointerdown', X(40), BAND, { shiftKey: true });
    const n = logEntries().length;
    let redone = true;
    act(() => { redone = editRedo(); });
    expect(redone).toBe(false);
    expect(logsSince(n)).toEqual(['redo: not while the pointer holds a gesture — let go first (Ctrl+Z takes the gesture back)']);
    expect(dim().keys[1][1]).toBe(0.2);                                 // nothing redone under the hand
    fire(canvas, 'pointermove', X(40) + 60, BAND, { shiftKey: true, buttons: 1 });
    fire(canvas, 'pointerup', X(40) + 60, BAND, { shiftKey: true });
    expect(kfUi.range).toMatchObject({ from: 38.4, to: 54.4, source: 'paint' });
  });
});

describe('with VIEW ▾ Section markers off the band makes no range', () => {
  it('its press still scrubs; Shift-drag and right-click there do nothing and the hover says why — the music strip keeps both', () => {
    visibility({ sections: false });
    // the two presses of a double-click: each scrubs, as the ruler always did — no range
    const rev0 = useTransport.getState().posRev;
    fireAt('pointerdown', X(60), BAND, 1000);
    expect(isScrubbing()).toBe(true);
    fireAt('pointerup', X(60), BAND, 1060); endScrub();
    fireAt('pointerdown', X(60), BAND, 1120);
    expect(isScrubbing()).toBe(true);
    fireAt('pointerup', X(60), BAND, 1180); endScrub();
    fire(canvas, 'dblclick', X(60), BAND);
    expect(useTransport.getState().posRev).toBeGreaterThan(rev0);
    expect(kfUi.range).toBeNull();
    // Shift-drag on the band: no paint, no scrub, no range — the readout says why
    const n = logEntries().length;
    fire(canvas, 'pointerdown', X(20), BAND, { shiftKey: true });
    const said = kfUi.readout?.text;
    fire(canvas, 'pointermove', X(45), BAND, { shiftKey: true, buttons: 1 });
    const painted = kfUi.rangePaint;
    fire(canvas, 'pointerup', X(45), BAND, { shiftKey: true });
    expect(kfUi.range).toBeNull();
    expect(painted).toBeNull();
    expect(logsSince(n).some((l) => l.startsWith('range') || l.startsWith('no range'))).toBe(false);
    expect(isScrubbing()).toBe(false);
    expect(said).toBe('sections are hidden — VIEW ▾ Section markers');
    // right-click in the band: no RANGE dialog
    fire(canvas, 'contextmenu', X(60), BAND);
    expect(useApp.getState().kfMenu).toBeNull();
    // the music strip under it: Shift-drag paints, right-click opens RANGE
    act(() => { setKfPrefs({ kfLayers: { waveform: true, hits: false, cues: false } }); refreshKeyframes(); });
    const strip = 16 + 8;
    fire(canvas, 'pointerdown', X(20), strip, { shiftKey: true });
    fire(canvas, 'pointermove', X(45), strip, { shiftKey: true, buttons: 1 });
    fire(canvas, 'pointerup', X(45), strip, { shiftKey: true });
    expect(kfUi.range).toMatchObject({ from: 18.4, to: 46.4, source: 'paint' });
    fire(canvas, 'contextmenu', X(60), strip);
    expect(useApp.getState().kfMenu).toMatchObject({ target: 'range', trId: '', from: 'canvas' });
  });
});

describe('right-click: the RANGE dialog', () => {
  it('in the band — no lane — and on a lane\'s empty space inside the range, with that lane; outside it the LANE dialog', () => {
    fire(canvas, 'contextmenu', X(60), BAND);
    expect(useApp.getState().kfMenu).toMatchObject({ target: 'range', trId: '', from: 'canvas' });
    expect(useApp.getState().kfMenu!.beat!).toBeCloseTo(60, 0);
    act(() => { useApp.getState().setKfMenu(null); });
    bandDouble(60);
    fire(canvas, 'contextmenu', X(60), Y('hue', 0.95));                 // HUE's empty space, inside CHORUS 2
    expect(useApp.getState().kfMenu).toMatchObject({ target: 'range', trId: 'hue', from: 'canvas' });
    act(() => { useApp.getState().setKfMenu(null); });
    fire(canvas, 'contextmenu', X(20), Y('hue', 0.95));                 // outside it
    expect(useApp.getState().kfMenu).toMatchObject({ target: 'lane', trId: 'hue' });
    act(() => { useApp.getState().setKfMenu(null); });
    fire(canvas, 'contextmenu', X(58.4), Y('dim', 0.9));                // a key: its own dialog, and the range goes
    expect(useApp.getState().kfMenu).toMatchObject({ target: 'key', trId: 'dim' });
    expect(kfUi.range).toBeNull();
  });
});

describe('the footer while a range exists', () => {
  it('its buttons and hint switch to the range; COPY RANGE takes no step, PASTE INTO RANGE and CLEAR RANGE one each — nothing selected, the range stays', () => {
    expect(footerLabels()).toEqual(expect.arrayContaining(['COPY', 'CUT', 'PASTE', 'CLEAR']));
    bandDouble(60);
    expect(footerLabels()).toEqual(expect.arrayContaining(['COPY RANGE', 'CUT RANGE', 'PASTE INTO RANGE', 'CLEAR RANGE']));
    expect(footer('COPY')).toBeUndefined();
    expect(host!.querySelector('.kf-footer .sn-out')!.textContent).toBe('range CHORUS 2 · Ctrl-C/X copy/cut · Ctrl-V pastes into it · Delete clears it · Esc lets go');
    const n = logEntries().length;
    click(footer('COPY RANGE')!);
    expect(hasRangeClip()).toBe(true);
    expect(logsSince(n).some((l) => l.startsWith('range copied · CHORUS 2 · 2 lanes'))).toBe(true);
    expect(undoDepth()).toBe(0);
    // DROP: its own ramp until the paste puts CHORUS 2's shape on its first four bars
    bandDouble(40);
    expect(kfUi.range).toMatchObject({ from: 34.4, to: 54.4, label: 'DROP' });
    expect(sampleKeys(dim().keys, 38.4, false)).not.toBeCloseTo(0.9, 6);
    click(footer('PASTE INTO RANGE')!);
    expect(undoDepth()).toBe(1);
    expect(sampleKeys(dim().keys, 38.4, false)).toBeCloseTo(0.9, 12);
    expect(sampleKeys(dim().keys, 42.4, false)).toBeCloseTo(0.3, 12);
    expect(sampleKeys(dim().keys, 60, false)).toBeCloseTo(sampleKeys(DIM, 60, false), 12);   // CHORUS 2 itself untouched
    expect(kfUi.multi.size).toBe(0);
    expect(kfUi.keySel).toBeNull();
    expect(kfUi.range).toMatchObject({ from: 34.4, to: 54.4 });
    click(footer('CLEAR RANGE')!);
    expect(undoDepth()).toBe(2);
    expect(kfUi.range).toMatchObject({ from: 34.4, to: 54.4 });
    // undo gives back the paste, then the lanes as they were
    act(() => { editUndo(); });
    expect(sampleKeys(dim().keys, 38.4, false)).toBeCloseTo(0.9, 12);
    act(() => { editUndo(); });
    expect(dim().keys).toEqual(DIM);
  });

  it('CUT RANGE copies and clears in one step; with no range the plain buttons come back', () => {
    bandDouble(60);
    click(footer('CUT RANGE')!);
    expect(undoDepth()).toBe(1);
    expect(hasRangeClip()).toBe(true);
    expect(sampleKeys(dim().keys, 58.4, false)).not.toBeCloseTo(0.9, 3);
    act(() => { kfUi.range = null; refreshKeyframes(); });
    expect(footerLabels()).toEqual(expect.arrayContaining(['COPY', 'CUT', 'PASTE', 'CLEAR']));
    expect(footer('PASTE')!.title).toContain('once, its start at the playhead');
  });
});

describe('the plain footer buttons with no range', () => {
  it('PASTE selects what it wrote through selectWrittenKeys: keys pasted onto a lane EXPAND hides stay unselected, and the selection rev moves', () => {
    // HUE gets two keys of its own in CHORUS 2, so the copy takes both lanes and pastes back onto both
    act(() => { E.kfTracks[1].keys = [[0, 0.5, 'linear'], [58.4, 0.7, 'linear'], [62.4, 0.2, 'linear'], [90, 0.5]]; refreshKeyframes(); });
    const hue = () => E.kfTracks[1];
    act(() => { selectKeys([dim().keys[2], dim().keys[3], hue().keys[1], hue().keys[2]]); });
    click(footer('COPY 4')!);
    expect(clipInfo()).toEqual({ keys: 4, tracks: 2 });
    act(() => { expandLane('dim'); seekTo(5); });                       // HUE hidden; the playhead at beat 15
    expect(E.kfSolo).toBe('dim');
    const rev = useKfSelection.getState().rev;
    const hueBefore = hue().keys.length;
    click(footer('PASTE')!);
    expect(hue().keys.length).toBeGreaterThan(hueBefore);             // pasted onto HUE too, unseen
    const selected = selectedKeys();
    expect(selected.length).toBeGreaterThan(0);
    expect(selected.every((k) => dim().keys.includes(k))).toBe(true);
    expect(selected.some((k) => hue().keys.includes(k))).toBe(false);
    expect(kfUi.multi.size + (kfUi.keySel ? 1 : 0)).toBe(selected.length);
    expect(useKfSelection.getState().rev).toBeGreaterThan(rev);
  });

  it('COPY records the span with SNAP: pasted into DROP it lands as far in as it was copied from CHORUS 2 on the bar', () => {
    // 58.4 → 62.4: four beats into CHORUS 2 on its bar line (54.4) — 4.4 into its own time (54)
    act(() => { selectKeys([dim().keys[2], dim().keys[3]]); });
    click(footer('COPY 2')!);
    bandDouble(40);                                                     // DROP, 34.4–54.4 on the bar
    expect(kfUi.range).toMatchObject({ from: 34.4, to: 54.4, label: 'DROP' });
    click(footer('PASTE INTO RANGE')!);
    // on DROP's fifth bar line and the next — cut in at both edges (the ramp arrives, the copy leaves) — not 0.4 later
    expect(dim().keys).toContainEqual([38.4, 0.9, 'linear']);
    expect(dim().keys).toContainEqual([42.4, 0.3, 'linear']);
    expect(sampleKeys(dim().keys, 40.4, false)).toBeCloseTo(0.6, 12);
  });

  it('CUT records the span with SNAP too (the final review): the phrase cut from CHORUS 2 pastes into DROP on the bar, not 0.4 beat late', () => {
    act(() => { selectKeys([dim().keys[2], dim().keys[3]]); });
    const depth = undoDepth();
    click(footer('CUT')!);
    expect(undoDepth()).toBe(depth + 1);
    expect(dim().keys.some((k) => k[0] === 58.4 || k[0] === 62.4)).toBe(false);
    expect(kfUi.multi.size + (kfUi.keySel ? 1 : 0)).toBe(0);
    bandDouble(40);                                                     // DROP, 34.4–54.4 on the bar
    click(footer('PASTE INTO RANGE')!);
    expect(dim().keys).toContainEqual([38.4, 0.9, 'linear']);
    expect(dim().keys).toContainEqual([42.4, 0.3, 'linear']);
    expect(dim().keys.some((k) => k[0] === 38.8 || k[0] === 42.8)).toBe(false);
  });
});
