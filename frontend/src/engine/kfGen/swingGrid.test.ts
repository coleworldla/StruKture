/**
 * 0.23.1 C3 — SWING phases its pairs from the song's own grid. The SWING modifier and SWING PULSES
 * counted their pairs from absolute beat 0, while ACCENTS, BAR RAMPS and DOWNBEAT PULSES follow the
 * tempo map's Beat-1 anchors: after a marker that moves the half-beats to x.4 / x.9, the hit ON the
 * beat was pushed late and the off-beat barely moved. The report's map is engine/kfEditor.test.ts's:
 * 120 BPM with Beat 1 at 0, re-anchored at 10.2 s — beat 20.4 — so the half-beats fall on x.4 / x.9
 * from beat 20.4 on (before it they are still on x.0 / x.5, where nothing changes).
 */
import { describe, expect, it } from 'vitest';
import type { Analysis } from '../analysis';
import type { KfPoint } from '../state';
import { applyTempoMap, beatToSeconds, secondsToBeat, tempoGridLines, tempoGridSpans, type TempoRange } from '../tempoMap';
import { applyModifiers, swingWarp } from './modifiers';
import { generatorDef, runGenerator } from './registry';
import type { GenContext, ModifierSpec } from './types';

function song(map?: TempoRange[], dur = 20): Analysis {
  const f = new Float32Array(dur * 30).fill(0.5);
  const A = {
    dur, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: dur * 2, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [], sections: [],
  } as unknown as Analysis;
  if (map) applyTempoMap(A, map);
  return A;
}
const ANCHORED: TempoRange[] = [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.2, bpm: 120, anchor: 10.2 }];

function context(A: Analysis | null, range: { from: number; to: number }): GenContext {
  const timing = A ?? { beatDur: 0.5 };
  return {
    range, totalBeats: A?.totalBeats ?? 64, A, words: [], tracks: [], targetId: null, cues: [], bands: [],
    beatToSeconds: (b) => beatToSeconds(timing, b), secondsToBeat: (s) => secondsToBeat(timing, s),
  };
}
const swing = (amount: number, grid: '8' | '16' = '8'): ModifierSpec => ({ kind: 'swing', on: true, p: { amount, grid } });
/** where the hits start: the keys that go up (a gate's key on the hit is 'stepped' at the hit's level) */
const onsets = (keys: KfPoint[]) => keys.filter((k) => k[1] > 0).map((k) => k[0]);

describe('the SWING modifier swings on the song\'s anchored grid', () => {
  it('EUCLIDEAN 8 of 8 on ½ beats over 16.4 … 24.4, SWING 62 % 8THS: after the marker the hit on x.4 stays and the one on x.9 moves to x.4 + 0.62', () => {
    const A = song(ANCHORED);
    const range = { from: 16.4, to: 24.4 };
    const ctx = context(A, range);
    const hits = runGenerator(generatorDef('euclidean')!, ctx, { pulses: 8, steps: 8, step: 0.5, decay: 0 });
    expect(onsets(hits)).toEqual([16.4, 16.9, 17.4, 17.9, 18.4, 18.9, 19.4, 19.9, 20.4, 20.9, 21.4, 21.9, 22.4, 22.9, 23.4, 23.9]);
    const out = applyModifiers(hits, [swing(0.62)], range, ctx);
    // before the marker the grid is on whole beats: 17.4 and 17.9 sit inside the pair 17 … 18 and swing as they always did
    // (the first key stays on the range's start); from beat 20.4 the pairs are 20.4 … 21.4, 21.4 … 22.4 …
    expect(onsets(out)).toEqual([16.4, 16.924, 17.496, 17.924, 18.496, 18.924, 19.496, 19.924, 20.4, 21.02, 21.4, 22.02, 22.4, 23.02, 23.4, 24.02]);
    // the pair 20 … 21 of the old grid is cut by the marker (the new grid counts in another phase): it plays straight
    expect(out.some((k) => k[0] === 20.15)).toBe(true);
    // deterministic: the same settings make the same keys
    expect(applyModifiers(hits, [swing(0.62)], range, ctx)).toEqual(out);
  });

  it('without a song, or on a song with no anchor, the pairs count from beat 0 exactly as before', () => {
    const src: KfPoint[] = [[0, 0, 'linear'], [0.5, 1, 'linear'], [1, 0, 'linear'], [1.5, 1, 'linear'], [2.25, 0.5, 'linear'], [3, 0]];
    const plain = applyModifiers(src, [swing(0.66)], { from: 0, to: 3 });
    expect(plain.map((k) => k[0])).toEqual([0, 0.66, 1, 1.66, 2.33, 3]);
    for (const A of [song(), song([{ start: 0, bpm: 120 }, { start: 5.3, bpm: 97 }])]) {
      expect(applyModifiers(src, [swing(0.66)], { from: 0, to: 3 }, context(A, { from: 0, to: 3 }))).toEqual(plain);
    }
    // and the warp itself, key by key, across a tempo change that keeps the phase (no anchor)
    const A = song([{ start: 0, bpm: 120 }, { start: 5.3, bpm: 97 }]);
    const onGrid = swingWarp(0.6, 0.5, tempoGridSpans(A)), bare = swingWarp(0.6, 0.5);
    for (let b = 0; b < 25; b += 0.037) expect(onGrid(b)).toBe(bare(b));
  });

  it('the warp keeps every beat of the anchored grid where it is and never reorders keys, a cut pair included', () => {
    const A = song([{ start: 0, bpm: 120, anchor: 0.13 }, { start: 7.1, bpm: 133, anchor: 7.45 }, { start: 13, bpm: 90 }]);
    const warp = swingWarp(0.7, 0.5, tempoGridSpans(A));
    for (const l of tempoGridLines(A, 0, A.totalBeats, 0.5)) {
      const whole = Math.abs(l.index - Math.round(l.index)) < 1e-9;
      if (whole) expect(warp(l.beat)).toBeCloseTo(l.beat, 9);          // the beats stay
    }
    let last = -Infinity;
    for (let b = 0; b < A.totalBeats; b += 0.0131) { const w = warp(b); expect(w).toBeGreaterThanOrEqual(last - 1e-9); last = w; }
  });
});

describe('SWING PULSES swings on the song\'s anchored grid', () => {
  it('after the marker the beats land on x.4 and the off-beats at x.4 + 0.62; before it on whole beats, as before', () => {
    const A = song(ANCHORED);
    const range = { from: 16.4, to: 24.4 };
    const keys = runGenerator(generatorDef('swing-pulses')!, context(A, range), { grid: '8', swing: 0.62, off: 0.6, decay: 0 });
    const on = keys.filter((k) => k[1] === 1).map((k) => k[0]);
    const off = keys.filter((k) => k[1] === 0.6).map((k) => k[0]);
    expect(on).toEqual([17, 18, 19, 20, 20.4, 21.4, 22.4, 23.4]);
    // (the 20 … 21 pair of the whole-beat grid is cut by the marker: its off-beat, 20.5, is the new grid's — no line there)
    expect(off).toEqual([16.62, 17.62, 18.62, 19.62, 21.02, 22.02, 23.02, 24.02]);
  });

  it('with no anchor it makes exactly the hits it always did', () => {
    for (const A of [null, song(), song([{ start: 0, bpm: 120 }, { start: 5.3, bpm: 97 }])]) {
      for (const [grid, swingAmt, from, to] of [['8', 0.62, 16.4, 24.4], ['16', 0.7, 0, 9.3], ['8', 0.5, 3.2, 3.9]] as const) {
        const range = { from, to };
        const keys = runGenerator(generatorDef('swing-pulses')!, context(A, range), { grid, swing: swingAmt, off: 0.6, decay: 0 });
        // the old loop: pairs from floor(from / P) · P, the beat and the pushed off-beat of each
        const P = grid === '16' ? 0.5 : 1;
        const want: number[] = [];
        for (let c = Math.floor(from / P) * P; c < to; c += P) {
          if (c >= from - 1e-9) want.push(c);
          const o = c + P * swingAmt;
          if (o >= from - 1e-9 && o < to) want.push(o);
        }
        expect(keys.filter((k) => k[1] > 0).map((k) => k[0]), `${grid} ${swingAmt} ${from}-${to}`).toEqual(want.map((b) => Math.round(b * 1000) / 1000));
      }
    }
  });
});
