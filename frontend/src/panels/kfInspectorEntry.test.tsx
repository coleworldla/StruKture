/**
 * 0.24.0 W2-MENUS — the key inspector with several keys selected: MOVE (a time for the first of them, or +x / −x beats
 * for all) moves them like the arrows — LINKed partners included, a third key on one beat refused — and VALUES sets,
 * adds, scales or inverts them all; each is one undo step. The field labels follow TIME ▾. And a Ctrl-A of a 200k-key
 * lane renders the inspector without throwing (0.23.1: segmentStartsFor spread 200k keys into push(), and a find per
 * segment over the lane was quadratic).
 *
 * A 60-beat song (120 BPM, 30 s) on a 400 px canvas.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { KfInspector } from './KfInspector';
import { edit, KfMenu } from '@/shell/KfMenus';
import { useKeyboard } from '@/shell/useKeyboard';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack, type ParameterGroup } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfUi, selectKey, selectKeys } from '@/engine/drawKf';
import { refreshKeyframes } from '@/engine/keyframes';
import { clearHistory, redo, redoDepth, undo, undoDepth } from '@/engine/notes';
import { logEntries } from '@/log/log';
import { isScrubbing, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';

const rect = { left: 0, top: 0, width: 400, height: 216, right: 400, bottom: 216, x: 0, y: 0, toJSON: () => ({}) };
let root: Root | undefined;
let host: HTMLDivElement | undefined;

function analysis(beats = 60): Analysis {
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

function mount(node = <Harness />) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(node); });
  act(() => { refreshKeyframes(); });
}

function field(label: string): HTMLInputElement {
  const f = [...document.querySelectorAll<HTMLElement>('.kf-insp .kfm-num')].find((l) => l.querySelector('span')?.textContent === label);
  if (!f) throw new Error(`no field ${label}: ${labels().join(', ')}`);
  return f.querySelector('input')!;
}
const labels = () => [...document.querySelectorAll('.kf-insp .kfm-num span')].map((s) => s.textContent ?? '');
function enter(input: HTMLInputElement, text: string) {
  act(() => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
}
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const logSince = (mark: number) => logEntries().filter((e) => e.id > mark);

const lane = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const beats = (keys: KfPoint[]) => keys.map((k) => k[0]);
function setLanes(tracks: KfTrack[], groups: ParameterGroup[] = []) {
  act(() => {
    E.kfTracks = tracks;
    songDataFor('kf-insp').kfTracks = tracks;
    E.paramGroups = groups;
    songDataFor('kf-insp').paramGroups = groups;
    refreshKeyframes();
  });
}

function start(beatsLong = 60) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  clearHistory();
  songDataFor('kf-insp').analysis = analysis(beatsLong);
  setActiveSong('kf-insp');
  E.kfTracks = [];
  E.paramGroups = [];
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: null, kfMenu: null, snSel: null, edMenu: null, kfDraw: false });
  setKfPrefs({ timeFormat: 'beats', kfGrid: '1/2' });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  useTransport.setState({ playing: false, dur: beatsLong / 2, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
}
function stop() {
  if (isScrubbing()) scrubEnd();
  pause();
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  setKfPrefs({ timeFormat: 'beats', kfGrid: '1/2' });
  vi.restoreAllMocks(); vi.unstubAllGlobals();
}

describe('several keys: MOVE and VALUES', () => {
  beforeEach(() => { start(); mount(); });
  afterEach(stop);

  /** A vec2 "Pos" over X and Y with LINK on: X keyed at 10, 20, 30, 40; Y at 20 (X's partner there) and 50. */
  function linkedPos() {
    setLanes([
      { id: 'x', name: 'X', addr: '', color: '#ff0000', smooth: false, keys: [[10, 0.2], [20, 0.8], [30, 0.4], [40, 0.6]] },
      { id: 'y', name: 'Y', addr: '', color: '#00ff00', smooth: false, keys: [[20, 0.5], [50, 0.9]] },
    ], [{
      id: 'pos', label: 'Pos', kind: 'vec2', linkKeyEdits: true,
      components: [
        { id: 'cx', label: 'X', scalarTrackId: 'x', units: '', authoredRange: [0, 1], constantValue: 0 },
        { id: 'cy', label: 'Y', scalarTrackId: 'y', units: '', authoredRange: [0, 1], constantValue: 0 },
      ],
    }]);
  }

  it('MOVE +4 moves the three keys and their LINKed partner by 4 beats — one undo step', () => {
    linkedPos();
    const [a, b, c] = lane('x').keys;
    act(() => { selectKeys([a, b, c]); });
    expect(field('MOVE BEAT').value).toBe('10');
    const depth = undoDepth();
    enter(field('MOVE BEAT'), '+4');
    expect(beats(lane('x').keys)).toEqual([14, 24, 34, 40]);
    expect(beats(lane('y').keys)).toEqual([24, 50]);                  // the partner came along; Y's own key at 50 stayed
    expect(undoDepth()).toBe(depth + 1);
    expect([...kfUi.multi]).toEqual(expect.arrayContaining([a, b, c]));
    // an absolute time moves the first of them there, the rest by as much
    enter(field('MOVE BEAT'), '12');
    expect(beats(lane('x').keys)).toEqual([12, 22, 32, 40]);
    expect(beats(lane('y').keys)).toEqual([22, 50]);
    act(() => { undo(); undo(); });
    expect(beats(lane('x').keys)).toEqual([10, 20, 30, 40]);
    expect(beats(lane('y').keys)).toEqual([20, 50]);
  });

  it('MOVE onto a cut — a third key on one beat — is refused: nothing moves, no undo step, the log says where', () => {
    setLanes([{ id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [[10, 0.2], [20, 0.8], [24, 0.1], [24, 0.9], [40, 0.5]] }]);
    const [a, b] = lane('dim').keys;
    act(() => { selectKeys([a, b]); });
    const depth = undoDepth();
    const mark = lastLogId();
    enter(field('MOVE BEAT'), '+4');
    expect(beats(lane('dim').keys)).toEqual([10, 20, 24, 24, 40]);
    expect(undoDepth()).toBe(depth);
    expect(logSince(mark).some((e) => e.msg === 'the 2 keys stay: that step would put a third key on beat 24 of Dimmer (a beat holds at most two — a cut)')).toBe(true);
  });

  it('MOVE past the song\'s end stops at it and says so', () => {
    setLanes([{ id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [[10, 0.2], [50, 0.8], [58, 0.1]] }]);
    const [, b, c] = lane('dim').keys;
    act(() => { selectKeys([b, c]); });
    const mark = lastLogId();
    enter(field('MOVE BEAT'), '+10');
    expect(beats(lane('dim').keys)).toEqual([10, 52, 60]);
    expect(logSince(mark).some((e) => e.msg === 'the keys move by +2 beats — +10 would carry them past the song\'s end')).toBe(true);
  });

  it('MOVE clamped at the end onto a cut is refused: the log names the refusal, never a move by the clamped step (0.24.0 review M4)', () => {
    setLanes([{ id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [[10, 0.2], [40, 0.8], [50, 0.4], [60, 0.1], [60, 0.9]] }]);
    const [, b, c] = lane('dim').keys;
    act(() => { selectKeys([b, c]); });
    const depth = undoDepth();
    const mark = lastLogId();
    enter(field('MOVE BEAT'), '+100');
    expect(beats(lane('dim').keys)).toEqual([10, 40, 50, 60, 60]);
    expect(undoDepth()).toBe(depth);
    const lines = logSince(mark).map((e) => e.msg);
    expect(lines).toContain('the 2 keys stay: that step would put a third key on beat 60 of Dimmer (a beat holds at most two — a cut)');
    expect(lines.some((m) => m.startsWith('the keys move by'))).toBe(false);
  });

  it('MOVE on keys already at the end: they stay, and the log does not say they move (0.24.0 review M4)', () => {
    setLanes([{ id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [[10, 0.2], [50, 0.8], [60, 0.1]] }]);
    const [, b, c] = lane('dim').keys;
    act(() => { selectKeys([b, c]); });
    const depth = undoDepth();
    const mark = lastLogId();
    enter(field('MOVE BEAT'), '+5');
    expect(beats(lane('dim').keys)).toEqual([10, 50, 60]);
    expect(undoDepth()).toBe(depth);
    const lines = logSince(mark).map((e) => e.msg);
    expect(lines.some((m) => m.startsWith('the keys move by'))).toBe(false);
    expect(lines).toContain('the 2 keys stay — +5 would carry them past the song\'s end');
  });

  it('a clamped MOVE that happens logs the move, then the clamp', () => {
    setLanes([{ id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [[10, 0.2], [50, 0.8], [58, 0.1]] }]);
    const [, b, c] = lane('dim').keys;
    act(() => { selectKeys([b, c]); });
    const mark = lastLogId();
    enter(field('MOVE BEAT'), '+10');
    const lines = logSince(mark).map((e) => e.msg);
    const move = lines.indexOf('moved 2 keys by +2 beats');
    expect(move).toBeGreaterThanOrEqual(0);
    expect(lines.indexOf('the keys move by +2 beats — +10 would carry them past the song\'s end')).toBeGreaterThan(move);
  });

  it('VALUES +0.1 adds to each key, clamped on its own; =0.5 sets them all — one undo step each', () => {
    setLanes([{ id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [[10, 0.2], [20, 0.95], [30, 0.5]] }]);
    act(() => { selectKeys([...lane('dim').keys]); });
    expect(field('VALUES').value).toBe('0.200–0.950');
    const depth = undoDepth();
    enter(field('VALUES'), '+0.1');
    expect(lane('dim').keys.map((k) => k[1])).toEqual([0.3, 1, 0.6]);
    expect(undoDepth()).toBe(depth + 1);
    enter(field('VALUES'), '=0.5');
    expect(lane('dim').keys.map((k) => k[1])).toEqual([0.5, 0.5, 0.5]);
    expect(field('VALUES').value).toBe('0.500');
    expect(undoDepth()).toBe(depth + 2);
    enter(field('VALUES'), '0.5');                                      // the same again: no step
    enter(field('VALUES'), '*1');
    expect(undoDepth()).toBe(depth + 2);
    enter(field('VALUES'), 'i');                                        // 1 − 0.5 is 0.5: no step either
    expect(undoDepth()).toBe(depth + 2);
    enter(field('VALUES'), '/2');
    expect(lane('dim').keys.map((k) => k[1])).toEqual([0.25, 0.25, 0.25]);
    expect(undoDepth()).toBe(depth + 3);
  });

  it('the time field\'s label follows TIME ▾ — BEAT / BAR.BEAT / TIME / TC, and MOVE with it', () => {
    setLanes([{ id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [[12, 0.2], [20, 0.8]] }]);
    const [a, b] = lane('dim').keys;
    act(() => { selectKey(lane('dim'), a); });
    const seen: string[] = [];
    for (const [f, label, text] of [['beats', 'BEAT', '12'], ['barbeat', 'BAR.BEAT', '4.1.000'], ['seconds', 'TIME', '0:06.000'], ['tc', 'TC', '00:00:06:00']] as const) {
      act(() => { setKfPrefs({ timeFormat: f }); });
      expect(labels()[0]).toBe(label);
      expect(field(label).value).toBe(text);
      seen.push(labels()[0]);
    }
    expect(seen).toEqual(['BEAT', 'BAR.BEAT', 'TIME', 'TC']);
    act(() => { selectKeys([a, b]); });
    expect(labels()).toEqual(['MOVE TC', 'VALUES', 'S0', 'S1']);
    act(() => { setKfPrefs({ timeFormat: 'barbeat' }); });
    expect(labels()).toEqual(['MOVE BAR.BEAT', 'VALUES', 'S0', 'S1']);
    expect(document.querySelector('.kf-insp-dim')!.textContent).toBe('bars 4.1.000–6.1.000');
  });

  it('the glyphs say their key: Linear · 1 … Ease Out · 5', () => {
    setLanes([{ id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [[12, 0.2], [20, 0.8]] }]);
    act(() => { selectKey(lane('dim'), lane('dim').keys[0]); });
    expect([...document.querySelectorAll('.kf-insp-g')].map((g) => g.getAttribute('title'))).toEqual(['Linear · 1', 'Smooth · 2', 'Stepped · 3', 'Ease In · 4', 'Ease Out · 5']);
  });
});

describe('a Ctrl-A of a 200k-key lane', () => {
  beforeEach(() => { start(200); });
  afterEach(stop);

  it('renders the inspector without throwing, fast, and names the selection', () => {
    const keys: KfPoint[] = [];
    for (let i = 0; i < 200_000; i++) keys.push([i / 1000, i % 2 ? 0.2 : 0.8]);
    E.kfTracks = [{ id: 'gen', name: 'Generated', addr: '', color: '#fff', smooth: true, keys }];
    songDataFor('kf-insp').kfTracks = E.kfTracks;
    kfUi.multi = new Set(keys);
    const t0 = performance.now();
    expect(() => mount(<KfInspector />)).not.toThrow();
    const ms = performance.now() - t0;
    expect(host!.querySelector('.kf-insp-lane')!.textContent).toBe('200000 KEYS · 1 LANE');
    expect(field('VALUES').value).toBe('0.200–0.800');
    expect(field('MOVE BEAT').value).toBe('0');
    expect(ms).toBeLessThan(3000);                                      // (quadratic, it was minutes)
  });
});

describe('a Ctrl-A of a 200k-key lane: MOVE and the KEY dialog (0.24.0 review M2, M5)', () => {
  beforeEach(() => { start(400); });
  afterEach(stop);

  function bigLane(): KfPoint[] {
    const keys: KfPoint[] = [];
    for (let i = 0; i < 200_000; i++) keys.push([i / 1000, i % 2 ? 0.2 : 0.8]);
    E.kfTracks = [{ id: 'gen', name: 'Generated', addr: '', color: '#fff', smooth: true, keys }];
    songDataFor('kf-insp').kfTracks = E.kfTracks;
    kfUi.multi = new Set(keys);
    return keys;
  }

  it('MOVE +1 moves all 200k keys in one undo step, without throwing', () => {
    const keys = bigLane();
    mount(<KfInspector />);
    const depth = undoDepth();
    expect(() => enter(field('MOVE BEAT'), '+1')).not.toThrow();
    expect(keys[0][0]).toBe(1);
    expect(keys[199_999][0]).toBe(200.999);
    expect(E.kfTracks[0].keys[0]).toBe(keys[0]);
    expect(undoDepth()).toBe(depth + 1);
  });

  it('the right-click KEY dialog renders fast and names the selection', () => {
    const keys = bigLane();
    mount(<KfMenu />);
    const t0 = performance.now();
    act(() => { useApp.setState({ kfMenu: { x: 10, y: 10, trId: 'gen', target: 'key', key: keys[5], from: 'canvas' } }); });
    const ms = performance.now() - t0;
    expect(document.querySelector('.kfmenu .cap')!.textContent).toBe('200000 KEYS · 1 LANE · BEATS 0–199.999');
    expect(document.querySelector('.kfmenu .kfs-row .kfm-rcap')!.textContent).toBe('SHAPE · 199999 SEGMENTS · like dropping it from CURVE LAB');
    // about 350 ms on its own (the full suite's parallel load triples it, hence the bound the inspector's test uses);
    // 14 s with a find, an includes and an indexOf per segment, and the body rendered twice
    expect(ms).toBeLessThan(3000);
  });
});

describe('a MOVE run of ↑ reads the block once, at its first press (0.24.0 prerelease L1)', () => {
  // (the field read the block — withLinked + keyStarts over the whole selection — at every ↑ / ↓: 50–60 ms a press on a
  // Ctrl-A of 200k keys, ~400 ms on a LINKed pair keyed every 1/64 beat, 10 s at 40k keys, where a press had cost a
  // millisecond. Nothing applies until Enter, so the keys cannot move under a run: its first press reads the block for
  // all of them, as the arrows keep a run's keys and starts)
  beforeEach(() => { start(400); });
  afterEach(stop);

  /** `n` presses of ↑ in MOVE as one run: the milliseconds each took. */
  function presses(n: number): number[] {
    const f = field('MOVE BEAT');
    act(() => { f.focus(); });
    const ms: number[] = [];
    for (let i = 0; i < n; i++) {
      const t0 = performance.now();
      act(() => { f.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })); });
      ms.push(performance.now() - t0);
    }
    return ms;
  }
  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  /** Esc: the text back as it was, nothing moved, no undo step. */
  function escape() {
    act(() => { field('MOVE BEAT').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
  }

  it('a Ctrl-A of the 200k-key lane: the presses after the first take a few ms, not what the first took', () => {
    const keys: KfPoint[] = [];
    for (let i = 0; i < 200_000; i++) keys.push([i / 1000, i % 2 ? 0.2 : 0.8]);
    E.kfTracks = [{ id: 'gen', name: 'Generated', addr: '', color: '#fff', smooth: true, keys }];
    songDataFor('kf-insp').kfTracks = E.kfTracks;
    kfUi.multi = new Set(keys);
    mount(<KfInspector />);
    const depth = undoDepth();
    const [first, ...later] = presses(10);
    expect(field('MOVE BEAT').value).toBe('5');
    // (the median: one garbage collection in the run must not fail it)
    expect(median(later)).toBeLessThan(Math.min(10, first / 4));
    escape();
    expect(field('MOVE BEAT').value).toBe('0');
    expect(keys[0][0]).toBe(0);
    expect(undoDepth()).toBe(depth);
  });

  it('a LINKed vec2 keyed every 1/64 beat, half of X selected: MOVE ↑ ↑ ↑ ↑ pays for the block at the first press only', () => {
    const x: KfPoint[] = [], y: KfPoint[] = [];
    for (let i = 0; i < 12_800; i++) { x.push([i / 64, 0.2]); y.push([i / 64, 0.8]); }
    E.kfTracks = [
      { id: 'x', name: 'X', addr: '', color: '#ff0000', smooth: false, keys: x },
      { id: 'y', name: 'Y', addr: '', color: '#00ff00', smooth: false, keys: y },
    ];
    songDataFor('kf-insp').kfTracks = E.kfTracks;
    E.paramGroups = [{
      id: 'pos', label: 'Pos', kind: 'vec2', linkKeyEdits: true,
      components: [
        { id: 'cx', label: 'X', scalarTrackId: 'x', units: '', authoredRange: [0, 1], constantValue: 0 },
        { id: 'cy', label: 'Y', scalarTrackId: 'y', units: '', authoredRange: [0, 1], constantValue: 0 },
      ],
    }];
    songDataFor('kf-insp').paramGroups = E.paramGroups;
    kfUi.multi = new Set(x.slice(0, 6400));
    useApp.setState({ kfSel: 'x' });
    mount(<KfInspector />);
    const depth = undoDepth();
    const [first, ...later] = presses(4);
    expect(field('MOVE BEAT').value).toBe('2');
    expect(median(later)).toBeLessThan(Math.min(10, first / 4));
    escape();
    expect(x[0][0]).toBe(0);
    expect(y[0][0]).toBe(0);
    expect(undoDepth()).toBe(depth);
  });
});

describe('an edit that throws (0.24.0 review M2)', () => {
  beforeEach(() => { start(); mount(); });
  afterEach(stop);

  it('gives its undo step back — the redo with it — and says so in the log', () => {
    setLanes([{ id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [[10, 0.2], [20, 0.8]] }]);
    act(() => { edit('lifted', () => { lane('dim').keys[0][1] = 0.5; return 1; }); });
    act(() => { undo(); });
    expect(lane('dim').keys[0][1]).toBe(0.2);
    const depth = undoDepth(), redos = redoDepth();
    expect(redos).toBe(1);
    const mark = lastLogId();
    let took = true;
    expect(() => act(() => { took = edit('boom', () => { throw new RangeError('Maximum call stack size exceeded'); }); })).not.toThrow();
    expect(took).toBe(false);
    expect(undoDepth()).toBe(depth);
    expect(redoDepth()).toBe(redos);
    expect(logSince(mark).some((e) => e.level === 'error' && e.msg === 'boom failed — Maximum call stack size exceeded')).toBe(true);
    act(() => { redo(); });
    expect(lane('dim').keys[0][1]).toBe(0.5);
  });
});
