/**
 * 0.24.0 — ← → on a triplet GRID stay on the grid across runs. Every press of a run is laid from where the run began,
 * but a key on a triplet line is only the line rounded to 1/1000 beat (6.333, not 6⅓): taps more than 600 ms apart —
 * each a run of its own — laid from that rounding drifted a thousandth per tap (⅓ ×3 ended at 6.999, ⅙ ×6 at 7.002).
 * With SNAP on and no Alt, the grid lines are what a key stored on them is — their 1/1000-beat roundings (6.333 for 6⅓,
 * 8.063 for 8 1/16) — and a press moves the selection as one rigid block by the difference of two stored lines, laid
 * from its earliest key: that key, on a line, lands on the stored line its step reaches, a cut on the line (its other
 * key a thousandth off it) moves with it. A key off the grid keeps its thousandths from the stored line nearest it, so
 * ← takes back → exactly, and the other keys of a block keep their spacing from the earliest (on 1/16 and the triplet
 * grids a later key on a line of its own can be a thousandth off it until the block is back). Nothing is remembered
 * between runs: a key steps the same way however it got where it is — a tap, a drag, an undo or a redo, a cue or a
 * value step in between change nothing. Across a tempo marker with its own Beat 1 the block moves by its earliest key's
 * step. Alt and SNAP off keep the plain 1/16 laying. (shell/gridNudgeBlocks.test.tsx sweeps blocks.) And
 * a run is its own undo step: one that comes back to where it began gives back that step only — never the step of
 * something done in between. (A test named or marked "a regression guard" passed on the code before the fix it came
 * with too: it keeps what already worked from breaking, it does not pin that fix.)
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeyboard } from './useKeyboard';
import { keyBursts } from './keyBursts';
import { editUndo } from './editCommands';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfUi } from '@/engine/drawKf';
import { clearHistory, undoDepth, undoTop } from '@/engine/notes';
import { useApp } from '@/store/app';
import { setKfPrefs } from '@/persist/prefs';
import type { KfGridToken } from '@/engine/kfGrid';
import { applyTempoMap, tempoGridLines } from '@/engine/tempoMap';

let host: HTMLDivElement, root: Root;
function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [] } as Analysis;
}
function Harness() {
  useKeyboard();
  return <div data-panel-key="keyframes"><div data-kf>KEYFRAMES</div></div>;
}
function press(key: string, init: KeyboardEventInit = {}, target: Element = document.body) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  act(() => { target.dispatchEvent(event); });
  return event;
}
/** A tap of `key` a second after the last: a run of its own. */
function tap(key: string, init: KeyboardEventInit = {}) {
  if (keyBursts.nudge) keyBursts.nudge.at -= 1000;
  return press(key, init);
}
const lane = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const beats = (id: string) => lane(id).keys.map((k) => k[0]);
/** A key on a line the ruler draws at `div` — the line rounded to 1/1000 beat, as a key sits on it. */
const onDrawnLine = (b: number, div: number) =>
  tempoGridLines(E.A!, Math.max(0, b - 2), b + 2, div).some((l) => Math.round(l.beat * 1000) / 1000 === b);
/** 128 BPM, then 100 BPM from 10 s with Beat 1 there: its downbeat is drawn at 21.3333, a third of a beat after 21. */
const OFF_128 = [{ start: 0, bpm: 128, anchor: 0 }, { start: 10, bpm: 100, anchor: 10 }];

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  clearHistory();
  songDataFor('grid-nudge-runs').analysis = analysis();
  setActiveSong('grid-nudge-runs');
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  setNotes([]);
  E.cues = [];
  E.kfTracks = [
    { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[6, 0.2, 'linear'], [20, 0.8, 'linear']] as KfPoint[] },
    { id: 'hue', name: 'Hue', addr: '/hue', color: '#7dd8ff', smooth: false, keys: [[8.333, 0.5, 'linear'], [30, 0.1, 'linear']] as KfPoint[] },
  ] as KfTrack[];
  songDataFor('grid-nudge-runs').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('grid-nudge-runs').paramGroups = [];
  kfUi.multi = new Set(); kfUi.keySel = null;
  keyBursts.nudge = null; keyBursts.bend = null;
  setKfPrefs({ kfGrid: '1/2' });
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfSelAuto: false, kfMenu: null, kfDraw: false, settingsOpen: false });
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root.render(<Harness />); });
  act(() => { host.querySelector('[data-kf]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
});
afterEach(() => {
  setKfPrefs({ kfGrid: '1/2' });
  act(() => { root.unmount(); }); host.remove();
  vi.restoreAllMocks();
});

describe('taps on a triplet GRID, each a run of its own, stay on the grid', () => {
  const grids: [KfGridToken, number][] = [['1/3', 3], ['1/6', 6], ['1/12', 12]];
  for (const [grid, n] of grids) {
    it(`GRID ${grid}: ${n} taps of → from beat 6 end on beat 7 exactly, ${n} taps of ← back on beat 6 — a step each`, () => {
      setKfPrefs({ kfGrid: grid });
      kfUi.keySel = { trId: 'dim', i: 0, key: lane('dim').keys[0] };
      const trail: number[] = [];
      for (let i = 0; i < n; i++) { tap('ArrowRight'); trail.push(lane('dim').keys[0][0]); }
      expect(trail.at(-1)).toBe(7);
      for (let i = 1; i <= n; i++) expect(trail[i - 1]).toBe(Math.round((6 + i / n) * 1000) / 1000);   // every tap on a line
      expect(undoDepth()).toBe(n);
      for (let i = 0; i < n; i++) tap('ArrowLeft');
      expect(lane('dim').keys[0][0]).toBe(6);
    });
  }

  it('a run and then taps: ⅙ → → → in one run, then three taps a second apart — beat 7, not 7.001', () => {
    // (laid from the rounding, 6.5 → 6.667 → 6.834 → 7.001: the run's end is on a line, the taps after it drifted)
    setKfPrefs({ kfGrid: '1/6' });
    kfUi.keySel = { trId: 'dim', i: 0, key: lane('dim').keys[0] };
    press('ArrowRight'); press('ArrowRight'); press('ArrowRight');
    expect(lane('dim').keys[0][0]).toBe(6.5);
    const trail: number[] = [];
    for (let i = 0; i < 3; i++) { tap('ArrowRight'); trail.push(lane('dim').keys[0][0]); }
    expect(trail).toEqual([6.667, 6.833, 7]);
    expect(undoDepth()).toBe(4);
  });

  it('keys on different triplet lines, on two lanes: the later one keeps its spacing from the earliest, and both are on their lines again a beat on — a regression guard', () => {
    // (the block moves by the stored gaps of its earliest key, 6: 0.333, 0.334, 0.333 — 8.333 sits where those gaps
    // are 0.334, 0.333, 0.333, so it is a thousandth off its line on the way and back on it a beat on)
    setKfPrefs({ kfGrid: '1/3' });
    kfUi.multi = new Set([lane('dim').keys[0], lane('hue').keys[0]]);   // beats 6 and 8.333
    const trail: number[][] = [];
    for (let i = 0; i < 3; i++) { tap('ArrowRight'); trail.push([lane('dim').keys[0][0], lane('hue').keys[0][0]]); }
    expect(trail).toEqual([[6.333, 8.666], [6.667, 9], [7, 9.333]]);
    for (let i = 0; i < 3; i++) tap('ArrowLeft');
    expect([lane('dim').keys[0][0], lane('hue').keys[0][0]]).toEqual([6, 8.333]);
  });

  it('a cut on a triplet line moves as one: it stays a cut a thousandth wide, its first key on the line', () => {
    setKfPrefs({ kfGrid: '1/3' });
    lane('dim').keys = [[6.333, 0.2, 'linear'], [6.334, 0.9, 'linear'], [20, 0.8, 'linear']] as KfPoint[];
    kfUi.multi = new Set(lane('dim').keys.slice(0, 2));
    tap('ArrowRight');
    expect(beats('dim')).toEqual([6.667, 6.668, 20]);
    tap('ArrowRight');
    expect(beats('dim')).toEqual([7, 7.001, 20]);
    tap('ArrowLeft'); tap('ArrowLeft');
    expect(beats('dim')).toEqual([6.333, 6.334, 20]);
  });

  it('a cut arriving at the line (its first key a thousandth before it) moves as one too', () => {
    setKfPrefs({ kfGrid: '1/6' });
    lane('dim').keys = [[6.332, 0.2, 'linear'], [6.333, 0.9, 'linear'], [20, 0.8, 'linear']] as KfPoint[];
    kfUi.multi = new Set(lane('dim').keys.slice(0, 2));
    for (let i = 0; i < 4; i++) tap('ArrowRight');
    expect(beats('dim')).toEqual([6.999, 7, 20]);
  });

  it('a key off the grid steps by the division and keeps its place between the lines — a regression guard', () => {
    setKfPrefs({ kfGrid: '1/3' });
    lane('dim').keys[0][0] = 6.1;
    kfUi.keySel = { trId: 'dim', i: 0, key: lane('dim').keys[0] };
    tap('ArrowRight');
    expect(lane('dim').keys[0][0]).toBe(6.433);
    tap('ArrowLeft');
    expect(lane('dim').keys[0][0]).toBe(6.1);
  });

  it('Alt, and SNAP off, keep the plain 1/16 laying — a regression guard', () => {
    setKfPrefs({ kfGrid: '1/3' });
    kfUi.keySel = { trId: 'dim', i: 0, key: lane('dim').keys[0] };
    tap('ArrowRight', { altKey: true });
    tap('ArrowRight', { altKey: true });
    expect(lane('dim').keys[0][0]).toBe(6.126);
    useApp.setState({ kfSnap: false });
    tap('ArrowRight');
    expect(lane('dim').keys[0][0]).toBe(6.189);
  });

  it('SNAP on, Shift: a bar a press, and a key on the grid lands on the grid — a regression guard', () => {
    setKfPrefs({ kfGrid: '1/3' });
    lane('dim').keys[0][0] = 6.333;
    kfUi.keySel = { trId: 'dim', i: 0, key: lane('dim').keys[0] };
    tap('ArrowRight', { shiftKey: true });
    tap('ArrowRight', { shiftKey: true });
    tap('ArrowRight', { shiftKey: true });
    expect(lane('dim').keys[0][0]).toBe(18.333);
  });

  it('across a marker with its own Beat 1 off the 1/1000 grid: the lines the ruler draws, run after run', () => {
    // 128 BPM, then 100 BPM from 10 s with Beat 1 there: the marker's downbeat is drawn at 21.3333 and keyed at 21.333;
    // the ½ grid runs 20.5, 21 before it and 21.8333, 22.3333 after
    applyTempoMap(E.A!, OFF_128);
    lane('dim').keys = [[21.333, 0.2, 'linear'], [40, 0.8, 'linear']] as KfPoint[];
    kfUi.keySel = { trId: 'dim', i: 0, key: lane('dim').keys[0] };
    tap('ArrowRight');
    expect(lane('dim').keys[0][0]).toBe(21.833);
    tap('ArrowRight');
    expect(lane('dim').keys[0][0]).toBe(22.333);
    tap('ArrowLeft'); tap('ArrowLeft');
    expect(lane('dim').keys[0][0]).toBe(21.333);
    tap('ArrowLeft');
    expect(lane('dim').keys[0][0]).toBe(21);                          // the line before the marker, not 20.833
  });

  it('at the song\'s end the run stops on the last beat, as before — a regression guard', () => {
    setKfPrefs({ kfGrid: '1/3' });
    lane('dim').keys = [[6, 0.2, 'linear'], [59.8, 0.8, 'linear']] as KfPoint[];
    kfUi.keySel = { trId: 'dim', i: 1, key: lane('dim').keys[1] };
    tap('ArrowRight');
    expect(lane('dim').keys[1][0]).toBe(60);
  });
});

describe('across a tempo marker with its own Beat 1, the selection moves as one block', () => {
  // 0.24.0 decision: a SNAP-on arrow press moves the selection rigidly, by the step of its earliest key (as a DAW
  // nudges a selection) — spacing, cuts and LINKed partners always hold. Keys past a marker that re-phases the
  // grid move by that same step; nudging them on their own puts them back on their lines. (Laying every key on its own
  // line pulled LINKed partners onto different beats and needed a fall-back whenever two keys met.)
  it('←: keys on 21.333 (the downbeat), 25.333 and 29.833 move by the step of the downbeat, and → brings them back', () => {
    applyTempoMap(E.A!, OFF_128);
    lane('dim').keys = [[21.333, 0.2, 'linear'], [25.333, 0.5, 'linear'], [29.833, 0.8, 'linear']] as KfPoint[];
    expect(beats('dim').every((b) => onDrawnLine(b, 0.5))).toBe(true);
    kfUi.multi = new Set(lane('dim').keys);
    tap('ArrowLeft');
    expect(beats('dim')).toEqual([21, 25, 29.5]);                    // the first key onto the line before the marker
    expect(onDrawnLine(beats('dim')[0], 0.5)).toBe(true);
    tap('ArrowRight');
    expect(beats('dim')).toEqual([21.333, 25.333, 29.833]);
    expect(undoDepth()).toBe(2);
  });

  it('→: keys on 21 (the line before the downbeat), 25.333 and 29.833 keep their spacing — the first one lands on the downbeat', () => {
    applyTempoMap(E.A!, OFF_128);
    lane('dim').keys = [[21, 0.2, 'linear'], [25.333, 0.5, 'linear'], [29.833, 0.8, 'linear']] as KfPoint[];
    kfUi.multi = new Set(lane('dim').keys);
    tap('ArrowRight');
    expect(beats('dim')).toEqual([21.333, 25.666, 30.166]);
    expect(onDrawnLine(21.333, 0.5)).toBe(true);
  });

  it('→ on two lanes: both move by the step of the first key — 21 to the downbeat, 29.833 to 30.166, their spacing kept', () => {
    applyTempoMap(E.A!, OFF_128);
    lane('dim').keys = [[21, 0.2, 'linear'], [40, 0.8, 'linear']] as KfPoint[];
    lane('hue').keys = [[29.833, 0.5, 'linear'], [45, 0.1, 'linear']] as KfPoint[];
    kfUi.multi = new Set([lane('dim').keys[0], lane('hue').keys[0]]);
    tap('ArrowRight');
    expect(lane('dim').keys[0][0]).toBe(21.333);
    expect(lane('hue').keys[0][0]).toBe(30.166);
  });

  it('LINKed partners stay on one beat: a vec2 nudged on a triplet grid, run after run', () => {
    E.paramGroups = [{
      id: 'pos', label: 'Pos', kind: 'vec2', linkKeyEdits: true,
      components: (['dim', 'hue'] as const).map((id) => ({ id: 'c' + id, label: id, scalarTrackId: id, units: '', authoredRange: [0, 1] as [number, number], constantValue: 0 })),
    }];
    setKfPrefs({ kfGrid: '1/3' });
    lane('dim').keys = [[2, 0.2, 'linear'], [6.166, 0.3, 'linear'], [6.167, 0.9, 'linear'], [20, 0.5, 'linear']] as KfPoint[];
    lane('hue').keys = [[2, 0.2, 'linear'], [6.167, 0.4, 'linear'], [30, 0.5, 'linear']] as KfPoint[];
    kfUi.multi = new Set([lane('dim').keys[1], lane('dim').keys[2]]);
    for (let i = 0; i < 3; i++) tap('ArrowRight');
    const d = beats('dim'), h = beats('hue');
    expect(h[1]).toBe(d[2]);                                         // the partner is still on its component's beat
    expect(d[2] - d[1]).toBeCloseTo(0.001, 9);                       // and the cut is still a cut
    E.paramGroups = [];
  });

  it('two keys whose own lines would put them on one beat move together by one step instead', () => {
    // 120 BPM, then Beat 1 again a tenth of a beat after beat 20: lines at 20, 20.1 (the downbeat), 20.6, 21.1. Each on
    // its own next line, 20 and 20.1 would both land on 20.6 — they keep their order and spacing: 20.6 and 20.7. (A
    // regression guard for the fall-back: it passed before the per-key lines too, when one step was all there was.)
    applyTempoMap(E.A!, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.05, bpm: 120, anchor: 10.05 }]);
    lane('dim').keys = [[20, 0.2, 'linear'], [20.1, 0.5, 'linear'], [40, 0.8, 'linear']] as KfPoint[];
    kfUi.multi = new Set(lane('dim').keys.slice(0, 2));
    tap('ArrowRight');
    expect(beats('dim')).toEqual([20.6, 20.7, 40]);
  });
});

describe('a key off the grid keeps its thousandths from the stored line nearest it, run after run', () => {
  // (laid from its 1/1000 rounding each run, the key off the grid lost a thousandth every three taps while the one on
  // the grid kept to its lines: the spacing went 2.1, 2.099, 2.097)
  it('keys on 6 (on the ⅓ grid) and 8.1 (off it), on two lanes, nine taps a second apart: 9 and 11.1 — the spacing holds', () => {
    setKfPrefs({ kfGrid: '1/3' });
    lane('hue').keys[0][0] = 8.1;
    kfUi.multi = new Set([lane('dim').keys[0], lane('hue').keys[0]]);
    const spacing: number[] = [];
    for (let i = 0; i < 9; i++) {
      tap('ArrowRight');
      spacing.push(Math.round((lane('hue').keys[0][0] - lane('dim').keys[0][0]) * 1000) / 1000);
    }
    expect(lane('dim').keys[0][0]).toBe(9);
    expect(lane('hue').keys[0][0]).toBe(11.1);
    expect(new Set(spacing)).toEqual(new Set([2.1]));
    for (let i = 0; i < 9; i++) tap('ArrowLeft');
    expect(lane('dim').keys[0][0]).toBe(6);
    expect(lane('hue').keys[0][0]).toBe(8.1);
  });

  it('a key off the grid alone: 8.1, three taps of → on ⅓ — 9.1, not 9.099; three of ← — 8.1', () => {
    setKfPrefs({ kfGrid: '1/3' });
    lane('hue').keys[0][0] = 8.1;
    kfUi.keySel = { trId: 'hue', i: 0, key: lane('hue').keys[0] };
    const trail: number[] = [];
    for (let i = 0; i < 3; i++) { tap('ArrowRight'); trail.push(lane('hue').keys[0][0]); }
    expect(trail).toEqual([8.433, 8.767, 9.1]);
    for (let i = 0; i < 3; i++) tap('ArrowLeft');
    expect(lane('hue').keys[0][0]).toBe(8.1);
  });

  it('a key off the grid before a triplet line: 8.2, three taps of → on ⅓ — 8.534, 8.867, 9.2, and three of ← back through them to 8.2', () => {
    // (0.133 before the stored line 8.333, it stays 0.133 before each stored line the step reaches: 8.667, 9, 9.333.
    // Before this fix the first tap went to 8.533 — measured from the exact line 8⅓, the key's exact place 8.5333
    // remembered for the next run, and lost again by an undo)
    setKfPrefs({ kfGrid: '1/3' });
    lane('hue').keys[0][0] = 8.2;
    kfUi.keySel = { trId: 'hue', i: 0, key: lane('hue').keys[0] };
    const trail: number[] = [];
    for (let i = 0; i < 3; i++) { tap('ArrowRight'); trail.push(lane('hue').keys[0][0]); }
    expect(trail).toEqual([8.534, 8.867, 9.2]);
    const back: number[] = [];
    for (let i = 0; i < 3; i++) { tap('ArrowLeft'); back.push(lane('hue').keys[0][0]); }
    expect(back).toEqual([8.867, 8.534, 8.2]);
    expect(undoDepth()).toBe(6);                                        // a step a tap
  });

  it('nothing is remembered: 8.2, →, 4 (a step of its own), ↑ ↓ (a value run), → — 8.867; a key put by hand on 8.54 steps from where it is — 8.873', () => {
    setKfPrefs({ kfGrid: '1/3' });
    lane('hue').keys[0][0] = 8.2;
    kfUi.keySel = { trId: 'hue', i: 0, key: lane('hue').keys[0] };
    tap('ArrowRight');
    expect(lane('hue').keys[0][0]).toBe(8.534);
    press('4');
    press('ArrowUp'); press('ArrowDown');
    tap('ArrowRight');
    expect(lane('hue').keys[0][0]).toBe(8.867);
    lane('hue').keys[0][0] = 8.54;                                      // (0.127 before the stored line 8.667)
    tap('ArrowRight');
    expect(lane('hue').keys[0][0]).toBe(8.873);
  });

  it('a cut off the grid before a triplet line moves as one, run after run: 8.2 and 8.201 stay a thousandth apart', () => {
    setKfPrefs({ kfGrid: '1/3' });
    lane('hue').keys = [[8.2, 0.5, 'linear'], [8.201, 0.9, 'linear'], [30, 0.1, 'linear']] as KfPoint[];
    kfUi.multi = new Set(lane('hue').keys.slice(0, 2));
    tap('ArrowRight');
    expect(beats('hue')).toEqual([8.534, 8.535, 30]);
    tap('ArrowRight'); tap('ArrowRight');
    expect(beats('hue')).toEqual([9.2, 9.201, 30]);
    tap('ArrowLeft'); tap('ArrowLeft'); tap('ArrowLeft');
    expect(beats('hue')).toEqual([8.2, 8.201, 30]);
  });

  it('a cut on a 1/16 line moves as one, run after run: on 8 1/16 its two keys do not meet', () => {
    // (a 1/16 line is half a thousandth off the 1/1000 grid: each key rounded on its own from the exact line fell either
    // side of it — 8.0625 + 0.001 rounded to 8.063 too, and the cut became two keys on one beat)
    setKfPrefs({ kfGrid: '1/16' });
    lane('hue').keys = [[7.938, 0.5, 'linear'], [7.939, 0.9, 'linear'], [30, 0.1, 'linear']] as KfPoint[];
    kfUi.multi = new Set(lane('hue').keys.slice(0, 2));
    const trail: number[][] = [];
    for (let i = 0; i < 4; i++) { tap('ArrowRight'); trail.push(beats('hue').slice(0, 2)); }
    expect(trail).toEqual([[8, 8.001], [8.063, 8.064], [8.125, 8.126], [8.188, 8.189]]);
    for (let i = 0; i < 4; i++) tap('ArrowLeft');
    expect(beats('hue')).toEqual([7.938, 7.939, 30]);
  });
});

describe('SNAP-on arrows remember nothing: the same lanes take the same step, whatever came before (0.24.0 review G1)', () => {
  // 0.24.0 kept a key's exact place between the lines from one run to the next (keyBursts.exact). A key moved away and
  // put back on that beat by other means read it, an undo or a redo lost it, and a key a thousandth off a 1/16 line was
  // judged ON the line from its rounding (8.063 for 8.0635) — so a tap landed where the key's history said, not where
  // the lane said, and a key off the grid came back on the line, a cut on one beat. Nothing is kept now: a press moves
  // the block by the difference of two stored lines (8.063 − 8, 8.667 − 8.333), from where the keys are.
  const sel = (id: string, i: number) => { kfUi.multi = new Set(); kfUi.keySel = { trId: id, i, key: lane(id).keys[i] }; };
  /** Each press's beat of the `i`th key of `id`. */
  const walk = (id: string, i: number, keys: string[], go: (key: string) => void = tap) =>
    keys.map((key) => { go(key); return lane(id).keys[i][0]; });
  const R = 'ArrowRight', L = 'ArrowLeft';

  it('a key tapped onto a beat and a key put on that beat by hand take the same next step: 8.2, → (8.534), → — 8.867 both', () => {
    setKfPrefs({ kfGrid: '1/3' });
    lane('hue').keys[0][0] = 8.2;
    sel('hue', 0);
    const [tapped, next] = walk('hue', 0, [R, R]);
    lane('dim').keys = [[tapped, 0.2, 'linear'], [20, 0.8, 'linear']] as KfPoint[];   // the same beat, by hand
    sel('dim', 0);
    tap(R);
    expect(lane('dim').keys[0][0]).toBe(next);
    expect([tapped, next]).toEqual([8.534, 8.867]);
  });

  it('a key tapped off the grid and then moved by hand onto 8.533 steps as any key there: 8.866, and ← back to 8.533', () => {
    // (8.533 is 0.134 before the stored line 8.667: it goes 0.134 before 9. 0.24.0 read the place the tap had left on
    // the key, 8.5333, and went to 8.867 — and from a key put on 8.533 by hand, 8.866)
    setKfPrefs({ kfGrid: '1/3' });
    lane('hue').keys[0][0] = 8.2;
    sel('hue', 0);
    tap(R);
    const k = lane('hue').keys[0];
    k[0] = 12; k[0] = 8.533;                                            // dragged away, and back onto 8.533
    expect(walk('hue', 0, [R, L])).toEqual([8.866, 8.533]);
  });

  it('8.001 on 1/16 (a thousandth after the stored line 8): → → ← ← — 8.064, 8.126, 8.064 and back on 8.001', () => {
    setKfPrefs({ kfGrid: '1/16' });
    lane('hue').keys[0][0] = 8.001;
    sel('hue', 0);
    expect(walk('hue', 0, [R, R, L, L])).toEqual([8.064, 8.126, 8.064, 8.001]);
  });

  it('7.999 and 8.999 on 1/16 (a thousandth before a stored line): → and ← back — never onto the line', () => {
    setKfPrefs({ kfGrid: '1/16' });
    lane('hue').keys[0][0] = 7.999;
    sel('hue', 0);
    expect(walk('hue', 0, [R, L])).toEqual([8.062, 7.999]);
    lane('hue').keys[0][0] = 8.999;
    expect(walk('hue', 0, [R, R, R, R, L, L, L, L])).toEqual([9.062, 9.124, 9.187, 9.249, 9.187, 9.124, 9.062, 8.999]);
  });

  it('a cut 8 / 8.001 on 1/16 stays a cut: its leaving key alone → ×3, ← ×3; then both keys → ×3, ← ×3', () => {
    setKfPrefs({ kfGrid: '1/16' });
    lane('hue').keys = [[8, 0.5, 'linear'], [8.001, 0.9, 'linear'], [30, 0.1, 'linear']] as KfPoint[];
    sel('hue', 1);
    expect(walk('hue', 1, [R, R, R, L, L, L])).toEqual([8.064, 8.126, 8.189, 8.126, 8.064, 8.001]);
    expect(beats('hue')).toEqual([8, 8.001, 30]);
    kfUi.keySel = null; kfUi.multi = new Set(lane('hue').keys.slice(0, 2));
    const trail: number[][] = [];
    for (const key of [R, R, R, L, L, L]) { tap(key); trail.push(beats('hue').slice(0, 2)); }
    expect(trail).toEqual([[8.063, 8.064], [8.125, 8.126], [8.188, 8.189], [8.125, 8.126], [8.063, 8.064], [8, 8.001]]);
  });

  it('a key away from halfway between two lines: a run of n presses and n taps a second apart land on the same beats — the stored lines telescope', () => {
    // (within a thousandth of halfway they can land a thousandth apart — the known limit, gridNudgeBlocks.test.tsx)
    const cases: [KfGridToken, number, number, number[]][] = [
      ['1/16', 8.001, 4, [8.064, 8.126, 8.189, 8.251]],
      ['1/16', 7.999, 4, [8.062, 8.124, 8.187, 8.249]],
      ['1/3', 8.2, 3, [8.534, 8.867, 9.2]],
      ['1/6', 6, 6, [6.167, 6.333, 6.5, 6.667, 6.833, 7]],
    ];
    for (const [grid, from, n, want] of cases) {
      setKfPrefs({ kfGrid: grid });
      const keys = Array<string>(n).fill(R);
      lane('hue').keys = [[from, 0.5, 'linear'], [30, 0.1, 'linear']] as KfPoint[];
      sel('hue', 0); keyBursts.nudge = null;
      const run = walk('hue', 0, keys, (key) => press(key));
      expect(undoDepth(), `${grid} from ${from}: one run, one step`).toBe(1);
      clearHistory();
      lane('hue').keys = [[from, 0.5, 'linear'], [30, 0.1, 'linear']] as KfPoint[];
      sel('hue', 0); keyBursts.nudge = null;
      const taps = walk('hue', 0, keys);
      expect(run, `${grid} from ${from}: the run`).toEqual(want);
      expect(taps, `${grid} from ${from}: the taps`).toEqual(want);
      clearHistory();
    }
  });

  it('a cue taken and undone between two taps: the next taps land where they would without it — 8.867, 9.2', () => {
    setKfPrefs({ kfGrid: '1/3' });
    lane('hue').keys[0][0] = 8.2;
    sel('hue', 0);
    tap(R);
    expect(lane('hue').keys[0][0]).toBe(8.534);
    press('m');
    expect(E.cues.length).toBe(1);
    act(() => { editUndo(); });
    expect(E.cues.length).toBe(0);
    sel('hue', 0);                                                      // (the undo put copies of the keys back)
    expect(walk('hue', 0, [R, R])).toEqual([8.867, 9.2]);
  });

  it('the tap undone and redone: the next taps land where they would without it — 8.867, 9.2', () => {
    setKfPrefs({ kfGrid: '1/3' });
    lane('hue').keys[0][0] = 8.2;
    sel('hue', 0);
    tap(R);
    press('z', { ctrlKey: true });
    expect(lane('hue').keys[0][0]).toBe(8.2);
    press('y', { ctrlKey: true });
    expect(lane('hue').keys[0][0]).toBe(8.534);
    sel('hue', 0);
    expect(walk('hue', 0, [R, R])).toEqual([8.867, 9.2]);
  });

  it('a value step between two time runs (↑): the next taps land where they would without it — 8.867, 9.2', () => {
    setKfPrefs({ kfGrid: '1/3' });
    lane('hue').keys[0][0] = 8.2;
    sel('hue', 0);
    tap(R);
    tap('ArrowUp');
    expect(lane('hue').keys[0]).toEqual([8.534, 0.51, 'linear']);
    sel('hue', 0);
    expect(walk('hue', 0, [R, R])).toEqual([8.867, 9.2]);
  });

  it('a key a thousandth off a 1/16 line tapped and moved a bar on, another key brought onto the line by Alt+→ ×17: → ×3 lands on the lines', () => {
    // (the review's A4: a place filed for one key must never be read by another stored on the same beat later)
    setKfPrefs({ kfGrid: '1/16' });
    lane('hue').keys = [[7, 1, 'linear'], [8.001, 1, 'linear'], [30, 0.1, 'linear']] as KfPoint[];
    sel('hue', 1);
    tap(R); tap(R, { shiftKey: true });
    expect(beats('hue')).toEqual([7, 12.064, 30]);                     // a bar on, still a thousandth after the line
    sel('hue', 0);
    for (let i = 0; i < 17; i++) press(R, { altKey: true });           // one run of 1/16 steps: 7 + 17/16
    expect(beats('hue')).toEqual([8.063, 12.064, 30]);
    expect(walk('hue', 0, [R, R, R])).toEqual([8.125, 8.188, 8.25]);
  });
});

describe('a run of nudges is its own undo step, never another action\'s', () => {
  it('→, M (a cue — a step of its own), ← within 600 ms: the cue keeps its step; the nudge back is a step of its own', () => {
    kfUi.keySel = { trId: 'dim', i: 0, key: lane('dim').keys[0] };
    press('ArrowRight');
    expect(lane('dim').keys[0][0]).toBe(6.5);
    press('m');
    expect(E.cues.length).toBe(1);
    const cueStep = undoTop();
    press('ArrowLeft');                                                // within 600 ms, the same selection
    expect(lane('dim').keys[0][0]).toBe(6);
    expect(undoDepth()).toBe(3);                                       // the nudge, the cue, the nudge back
    act(() => { editUndo(); });
    expect(lane('dim').keys[0][0]).toBe(6.5);
    expect(undoTop()).toBe(cueStep);
    act(() => { editUndo(); });
    expect(E.cues.length).toBe(0);
    act(() => { editUndo(); });
    expect(lane('dim').keys[0][0]).toBe(6);
    expect(undoDepth()).toBe(0);
  });

  it('a run that comes back where it began gives back its own step, and only that — a regression guard', () => {
    kfUi.keySel = { trId: 'dim', i: 0, key: lane('dim').keys[0] };
    press('ArrowRight'); press('ArrowRight'); press('ArrowLeft'); press('ArrowLeft');
    expect(lane('dim').keys[0][0]).toBe(6);
    expect(undoDepth()).toBe(0);
    expect(keyBursts.nudge).toBeNull();
  });
});
