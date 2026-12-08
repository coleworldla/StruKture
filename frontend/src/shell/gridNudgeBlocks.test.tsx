/**
 * 0.24.0 review G2 / G3 — a SNAP-on ← → block is laid from its earliest key, the same key every run. The anchor used
 * to be re-chosen at every run (the earliest key stored ON a line, else the earliest key), and a rigid step moves every
 * key by the anchor's stored gap (0.333 or 0.334 on ⅓, 0.062 or 0.063 on 1/16): a key at another place in the rounding
 * pattern could land on a stored line and become the anchor of the next run. The block then moved by that key's gaps —
 * a round trip came back a thousandth off, a key on the grid left it, and a run of presses and the same number of taps
 * ended on different beats. The earliest key stays the earliest under a rigid move, so the block now telescopes as a
 * single key does: exact round trips and run == taps, except where the earliest key is within a thousandth of halfway
 * between two lines whose stored gaps differ (the known limit, pinned here). The trade-off, decided: on 1/16 and the
 * triplet grids a later key of a block keeps its spacing from the earliest key, not its own line.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeyboard } from './useKeyboard';
import { keyBursts } from './keyBursts';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfUi } from '@/engine/drawKf';
import { clearHistory, undoDepth } from '@/engine/notes';
import { useApp } from '@/store/app';
import { setKfPrefs } from '@/persist/prefs';
import { kfGridOf, type KfGridToken } from '@/engine/kfGrid';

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
function press(key: string, init: KeyboardEventInit = {}) {
  act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })); });
}
/** A tap of `key` a second after the last: a run of its own. */
function tap(key: string) {
  if (keyBursts.nudge) keyBursts.nudge.at -= 1000;
  press(key);
}
const R = 'ArrowRight', L = 'ArrowLeft';
const lane = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** Lay the lanes afresh — `dim` and `hue` get the beats given, each key at 0.5 — and select `picked` of them (all by default). */
function lay(dim: number[], hue: number[], picked?: (b: number, id: string) => boolean) {
  const mk = (bs: number[]) => [...bs].sort((a, b) => a - b).map((b) => [b, 0.5, 'linear'] as KfPoint);
  lane('dim').keys = mk(dim);
  lane('hue').keys = mk(hue);
  kfUi.keySel = null;
  kfUi.multi = new Set(E.kfTracks.flatMap((t) => t.keys.filter((k) => !picked || picked(k[0], t.id))));
  keyBursts.nudge = null;
  clearHistory();
}
/** The beats of both lanes, as one list: dim's, then hue's. */
const all = () => [...lane('dim').keys.map((k) => k[0]), ...lane('hue').keys.map((k) => k[0])];
/** The same key presses as taps a second apart, or as one run: the beats after the last. */
function go(keys: string[], asRun: boolean): number[] {
  keyBursts.nudge = null;
  for (const k of keys) { if (asRun) press(k); else tap(k); }
  return all();
}
/** How far `b` is from the nearest halfway point between two lines at `div` (no tempo map: the plain multiples). */
function fromHalfway(b: number, div: number): number {
  const m = (Math.floor(b / div) + 0.5) * div;
  return Math.min(Math.abs(b - m), Math.abs(b - (m - div)), Math.abs(b - (m + div)));
}
/** Within a thousandth of halfway — the known limit's keys. */
const nearHalfway = (b: number, div: number) => fromHalfway(b, div) <= 0.001 + 1e-9;
/** A seeded random 0 … 1 (mulberry32): the same blocks every run. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  clearHistory();
  songDataFor('grid-nudge-blocks').analysis = analysis();
  setActiveSong('grid-nudge-blocks');
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  setNotes([]);
  E.cues = [];
  E.kfTracks = [
    { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [] as KfPoint[] },
    { id: 'hue', name: 'Hue', addr: '/hue', color: '#7dd8ff', smooth: false, keys: [] as KfPoint[] },
  ] as KfTrack[];
  songDataFor('grid-nudge-blocks').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('grid-nudge-blocks').paramGroups = [];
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

describe('a block is laid from its earliest key, the same key every run (0.24.0 review G2)', () => {
  it('P1, GRID ⅓: 8.2 and 8.999 on one lane, → then ← — back on 8.2 and 8.999, not 8.201 and 9', () => {
    // (→ put 8.999 on the stored line 9.333, which became the anchor, and ← moved the block by its gap back to 9)
    setKfPrefs({ kfGrid: '1/3' });
    lay([], [8.2, 8.999, 30], (b) => b < 30);
    tap(R);
    expect(all()).toEqual([8.534, 9.333, 30]);
    tap(L);
    expect(all()).toEqual([8.2, 8.999, 30]);
    expect(undoDepth()).toBe(2);
  });

  it('P3, GRID ⅓: the same block, one run of → → and two taps end on the same beats — 8.867 and 9.666', () => {
    setKfPrefs({ kfGrid: '1/3' });
    lay([], [8.2, 8.999, 30], (b) => b < 30);
    const run = go([R, R], true);
    expect(undoDepth()).toBe(1);
    lay([], [8.2, 8.999, 30], (b) => b < 30);
    const taps = go([R, R], false);
    expect(run).toEqual([8.867, 9.666, 30]);
    expect(taps).toEqual(run);
  });

  it('P2, GRID 1/16: 8.062 on HUE and 9 on DIMMER, → then ← — 9 comes back on its line, not on 9.001', () => {
    // (→ put 8.062 on the stored line 8.125, which became the anchor; ← moved the block by 0.062 back and left 9.001)
    setKfPrefs({ kfGrid: '1/16' });
    lay([9], [8.062]);
    tap(R);
    expect(all()).toEqual([9.062, 8.124]);                             // the later key keeps its spacing, off its line
    tap(L);
    expect(all()).toEqual([9, 8.062]);
  });

  it('P4, GRID 1/16: 8.062 and 9 on one lane, → ×3 and ← ×3 — back on 8.062 and 9, and a run of three lands where three taps do', () => {
    setKfPrefs({ kfGrid: '1/16' });
    lay([8.062, 9], []);
    const trail: number[][] = [];
    for (const k of [R, R, R, L, L, L]) { tap(k); trail.push(all()); }
    expect(trail).toEqual([[8.124, 9.062], [8.187, 9.125], [8.249, 9.187], [8.187, 9.125], [8.124, 9.062], [8.062, 9]]);
    lay([8.062, 9], []);
    expect(go([R, R, R], true)).toEqual([8.249, 9.187]);
  });

  it('a single key steps as before — every seventh thousandth of [8, 9) on 1/16, ⅓ and ⅙: → by the gap of the stored lines from the line nearest it — a regression guard', () => {
    // (a lone key was its own anchor under the old rule too)
    for (const token of ['1/16', '1/3', '1/6'] as KfGridToken[]) {
      setKfPrefs({ kfGrid: token });
      const div = kfGridOf(token).div;
      const wrong: string[] = [];
      for (let t = 8000; t < 9000; t += 7) {
        const b = t / 1000;
        lay([], [b]);
        tap(R);
        const ref = Math.round(b / div) * div;
        const want = r3(b + (r3(ref + div) - r3(ref)));
        if (all()[0] !== want) wrong.push(`${b} → ${all()[0]}, not ${want}`);
      }
      expect(wrong, token).toEqual([]);
    }
  });
});

describe('the sweep: a key on 9 and a key at each thousandth of [8, 9), both selected, come back exactly (0.24.0 review G2)', () => {
  // (16 of them failed on 1/16, 4 on ⅙ and 2 on ⅓, every failure leaving 9 on 9.001 or 8.999; keys within a thousandth
  // of halfway between two lines are the known limit, left out)
  for (const token of ['1/16', '1/6', '1/3'] as KfGridToken[]) {
    it(`GRID ${token}: → ← and ← →`, () => {
      setKfPrefs({ kfGrid: token });
      const div = kfGridOf(token).div;
      const wrong: string[] = [];
      let checked = 0;
      for (let t = 8000; t < 9000; t++) {
        const b = t / 1000;
        if (nearHalfway(b, div)) continue;
        checked++;
        for (const keys of [[R, L], [L, R]]) {
          lay([9], [b]);
          const end = go(keys, false);
          if (end[0] !== 9 || end[1] !== b) wrong.push(`${b} ${keys.join(' ')}: ${end.join(', ')}`);
        }
      }
      expect(checked).toBeGreaterThan(960);
      expect(wrong).toEqual([]);
    }, 60_000);
  }
});

describe('a seeded random sweep of blocks: → then ← comes back, and a run of three lands where three taps do (0.24.0 review G2)', () => {
  // (200 blocks each, every key on the 1/1000 grid in [8, 12) on one of two lanes, all selected. The reviewer measured on
  // the old rule, out of 200: 17 and 30 round trips not back on 1/16 with 10 and 30 keys, 5 and 15 on ⅓ and ⅙ with 30;
  // a run and taps apart in 1 to 19. Blocks whose earliest key is within a thousandth of halfway are the known limit)
  const cases: [KfGridToken, number, number][] = [['1/16', 10, 1], ['1/16', 30, 2], ['1/3', 10, 3], ['1/3', 30, 4], ['1/6', 10, 5], ['1/6', 30, 6]];
  for (const [token, n, seed] of cases) {
    it(`GRID ${token}, ${n} keys`, () => {
      setKfPrefs({ kfGrid: token });
      const div = kfGridOf(token).div;
      const next = rng(seed);
      const wrong: string[] = [];
      let checked = 0;
      for (let trial = 0; trial < 200; trial++) {
        const picked = new Set<number>();
        while (picked.size < n) picked.add(8000 + Math.floor(next() * 4000));
        const bs = [...picked].map((t) => t / 1000);
        const dim = bs.filter((_, i) => i % 2 === 0), hue = bs.filter((_, i) => i % 2 === 1);
        const earliest = Math.min(...bs);
        if (nearHalfway(earliest, div)) continue;
        checked++;
        lay(dim, hue);
        const start = all();
        const back = go([R, L], false);
        if (back.some((b, i) => b !== start[i])) wrong.push(`#${trial} → ←: ${start.join(',')} became ${back.join(',')}`);
        lay(dim, hue);
        const run = go([R, R, R], true);
        lay(dim, hue);
        const taps = go([R, R, R], false);
        if (run.some((b, i) => b !== taps[i])) wrong.push(`#${trial} run ${run.join(',')} taps ${taps.join(',')}`);
      }
      expect(checked).toBeGreaterThan(180);
      expect(wrong).toEqual([]);
    }, 60_000);
  }
});

describe('the known limit: a key within a thousandth of halfway between two lines whose stored gaps differ (0.24.0 review G3)', () => {
  // (regression guards that pin the limit gridPlaced's comment states: such a key can take the other line as its
  // nearest as it moves — a round trip can come back a thousandth off, and a run and taps can land a thousandth apart)
  it('8.5 on ⅓: → ← comes back on 8.499 — a regression guard', () => {
    setKfPrefs({ kfGrid: '1/3' });
    lay([], [8.5]);
    tap(R);
    expect(all()).toEqual([8.833]);
    tap(L);
    expect(all()).toEqual([8.499]);
  });

  it('four presses as one run and as four taps: 8.031 on 1/16, 8.083 on ⅙, 8.125 on 1/12, 8.5 on ⅓ land a thousandth apart — a regression guard', () => {
    const cases: [KfGridToken, number, number[], number[]][] = [
      ['1/16', 8.031, [8.094, 8.156, 8.219, 8.281], [8.094, 8.157, 8.219, 8.282]],
      ['1/6', 8.083, [8.25, 8.416, 8.583, 8.75], [8.25, 8.417, 8.584, 8.75]],
      ['1/12', 8.125, [8.208, 8.291, 8.375, 8.458], [8.208, 8.291, 8.374, 8.458]],
      ['1/3', 8.5, [8.833, 9.166, 9.5, 9.833], [8.833, 9.166, 9.499, 9.833]],
    ];
    for (const [token, from, wantRun, wantTaps] of cases) {
      setKfPrefs({ kfGrid: token });
      const walk = (asRun: boolean) => {
        lay([], [from]);
        return [R, R, R, R].map((k) => { if (asRun) press(k); else tap(k); return all()[0]; });
      };
      expect(walk(true), `${token} from ${from}: the run`).toEqual(wantRun);
      expect(walk(false), `${token} from ${from}: the taps`).toEqual(wantTaps);
    }
  });
});
