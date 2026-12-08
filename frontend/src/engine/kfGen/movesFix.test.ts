/**
 * 0.25.0 final-review fixes in the moves kernel (engine/kfGen/moves.ts): EVERY CUE names the cues it leaves out (M1), a
 * LOOP's bar phase across a Beat-1 anchor that makes a bar longer than the phrase holds the copy flat to the next
 * downbeat and cuts there (M3), CLIMB's re-draw inside the copies reaches plan.edgeError and plan.redrawn (M4), each
 * written lane carries its own stretches for the ghost (M2), and FREEZE on a LINKed vector fills every component on its
 * own nominal edges — a sibling's cut never starts a component before its own jump (M6).
 */
import { describe, expect, it } from 'vitest';
import { barPhasedStarts, chasePlan, cuePlacements, freezePlan, loopPlan, repeatPlan, type MoveLane, type MovePlan, type Placement, type Refusal } from './moves';
import { downbeatsIn, type CueBeat } from './anchors';
import { readSpan, tileClip } from './span';
import { sampleKeys } from '../parameterEvaluation';
import type { KfPoint } from '../state';
import type { Analysis } from '../analysis';

const lin = (ks: [number, number, string?][]): KfPoint[] => ks.map(([b, v, m], i): KfPoint => (i < ks.length - 1 ? [b, v, m ?? 'linear'] : [b, v]));
const ml = (id: string, keys: KfPoint[], unit = id): MoveLane => ({ id, name: id.toUpperCase(), lane: { keys, smooth: false, constant: 0 }, unit });
const play = (keys: readonly KfPoint[], x: number) => sampleKeys(keys as KfPoint[], x, false);
function ok(p: MovePlan | Refusal): MovePlan {
  if ('refused' in p) throw new Error(`refused: ${p.refused}`);
  return p;
}
const out = (p: MovePlan, id: string) => p.writes.find((w) => w.id === id)!.keys;
/** 120 BPM in beats, with a tempo map when given. */
function analysis(beats: number, tempoMap?: Analysis['tempoMap']): Analysis {
  const f = new Float32Array(10).fill(0.5);
  return {
    dur: beats / 2, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: beats, beats: [0], downbeats: [0], tempoMap,
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [], sections: [],
  } as Analysis;
}

describe('M1 — EVERY CUE names the cues it leaves out', () => {
  const cue = (name: string, beat: number): CueBeat => ({ id: name.toLowerCase(), name, dept: 'lighting', beat });

  it('a cue inside the phrase, one whose copy would run into it, one with no room before the next, one past the end: each named with why', () => {
    const cues = [cue('HIT', 20), cue('DROP', 40), cue('TWIN', 40.01), cue('RISE', 60), cue('EARLY', 10), cue('LATE', 70)];
    const skipped: { name: string; why: string }[] = [];
    const ps = cuePlacements(cues, { from: 16, to: 24 }, 8, 64, (b) => b, skipped);
    expect(ps.map((p) => [p.label, p.from, p.to])).toEqual([['TWIN', 40.01, 48.01], ['RISE', 60, 64]]);
    expect(skipped).toEqual([
      { name: 'LATE', why: 'LATE is past the song\'s end' },
      { name: 'EARLY', why: 'EARLY is too close before the phrase — its copy would run into it' },
      { name: 'HIT', why: 'HIT is inside the phrase' },
      { name: 'DROP', why: 'DROP leaves under 0.02 beat before TWIN' },
    ]);
    // (without a list the placements are the same: the contract's call)
    expect(cuePlacements(cues, { from: 16, to: 24 }, 8, 64, (b) => b)).toEqual(ps);
  });
});

describe('M3 — LOOP across a Beat-1 anchor that makes a bar longer than the phrase', () => {
  // a Beat-1 anchor at 36.25 s: the drawn downbeats run 64, 68, 72.5, 76.5, 80.5 — the bar 68–72.5 is 4.5 beats
  const A = analysis(200, [{ start: 0, bpm: 120 }, { start: 35, bpm: 120, anchor: 36.25 }]);
  const DIM = lin([[0, 0.1], [60, 0.2], [61, 0.9], [62, 0.3, 'smooth'], [63, 0.7], [64, 0.1], [80, 0.5], [200, 0.5]]);

  it('the copy before the long bar holds its last value to the next downbeat, and the next copy cuts in there key on key', () => {
    const db = downbeatsIn(A, 0, 200);
    expect(db.filter((b) => b >= 56 && b <= 84)).toEqual([56, 60, 64, 68, 72.5, 76.5, 80.5]);
    const starts = barPhasedStarts(db, 60, 4)!;
    const plan = ok(loopPlan([ml('dim', DIM.map((k) => [...k] as KfPoint))], { from: 60, to: 64 }, starts[5], { mode: 'cycle', whole: false, starts, minTail: 1 }, 200));
    const ks = out(plan, 'dim');
    // every seam a cut on its bar: 0.1 held into it, 0.2 leaving it — the long bar's too, after a flat half beat
    for (const b of [64, 68, 72.5, 76.5]) expect(ks.filter((k) => k[0] === b).map((k) => k[1]), `seam ${b}`).toEqual([0.1, 0.2]);
    expect(ks.filter((k) => k[0] > 72 && k[0] < 72.5)).toEqual([]);
    for (const x of [72.001, 72.125, 72.25, 72.4, 72.499]) expect(play(ks, x), `held at ${x}`).toBe(0.1);
    expect(play(ks, 72)).toBeCloseTo(0.1, 12);                              // (arriving on the copy's own last key)
    // the copies play the body exactly, each from its own downbeat
    for (const [s, to] of [[64, 68], [68, 72], [72.5, 76.5], [76.5, 80.5]]) for (let x = s + 0.125; x < to; x += 0.125) expect(play(ks, x), `copy at ${x}`).toBeCloseTo(play(DIM, 60 + x - s), 12);
    // the copy before the long bar is written up to its downbeat; the rest as before
    expect(plan.placements.map((p) => [p.from, p.to])).toEqual([[64, 68], [68, 72.5], [72.5, 76.5], [76.5, 80.5]]);
    for (let i = 0; i + 1 < ks.length; i++) expect(ks[i][0] <= ks[i + 1][0]).toBe(true);
  });

  it('with no anchor between the copies the bar phase is +n·P, as before: nothing held', () => {
    const plain = barPhasedStarts(downbeatsIn(analysis(200), 0, 200), 60, 4)!;
    const a = ok(loopPlan([ml('dim', DIM.map((k) => [...k] as KfPoint))], { from: 60, to: 64 }, 80, { mode: 'cycle', whole: false, starts: plain, minTail: 1 }, 200));
    const b = ok(loopPlan([ml('dim', DIM.map((k) => [...k] as KfPoint))], { from: 60, to: 64 }, 80, { mode: 'cycle', whole: false, minTail: 1 }, 200));
    expect(out(a, 'dim')).toEqual(out(b, 'dim'));
    expect(a.placements).toEqual(b.placements);
  });
});

describe('M4 — CLIMB re-drawn where a copy reaches 0 or 1 is reported', () => {
  // the review's steep phrase: its rise is −0.3, and copy 1 reaches 0 on a steep ease-out between two thousandths
  const L = lin([[0, 0.5], [16, 0.9], [16.25, 0.137], [20, 0.45, 'easeout'], [24, 0.6], [40, 0.5]]);

  it('LOOP: tileClip\'s own miss inside the copies is the plan\'s edgeError, the lane counted in redrawn', () => {
    const t = tileClip(readSpan({ keys: L, smooth: false }, 16, 24)!, 16, 56, 'climb', { whole: true });
    expect(t.edgeError).toBeGreaterThan(0);
    const plan = ok(loopPlan([ml('l', L)], { from: 16, to: 24 }, 56, { mode: 'climb', whole: true }, 60));
    expect(plan.edgeError).toBe(t.edgeError);
    expect(plan.redrawn).toBe(1);
    expect(plan.insideRedrawn).toBe(1);
  });

  it('REPEAT with FIT LOOP in CLIMB: the same miss reaches the plan', () => {
    const p: Placement = { from: 24, to: 40, at: 24, readFrom: 16, label: 'CHORUS 2' };
    const clip = readSpan({ keys: L, smooth: false }, 16, 24)!;
    const t = tileClip(clip, 24, 40, 'climb', { minTail: 1 });
    expect(t.edgeError).toBeGreaterThan(0);
    const plan = ok(repeatPlan([ml('l', L)], { from: 16, to: 24 }, [p], { fit: 'loop', mode: 'climb', minTail: 1 }, 60));
    expect(plan.edgeError).toBe(t.edgeError);
    expect(plan.redrawn).toBeGreaterThanOrEqual(1);
    expect(plan.insideRedrawn).toBe(1);
  });

  it('a CYCLE with nothing re-drawn inside says nothing', () => {
    const plan = ok(loopPlan([ml('l', L)], { from: 16, to: 24 }, 56, { mode: 'cycle', whole: true }, 60));
    expect([plan.redrawn, plan.insideRedrawn, plan.edgeError]).toEqual([0, 0, 0]);
  });
});

describe('M2 — each written lane carries its own stretches', () => {
  it('CHASE: target j inside its own delayed phrase only, never inside another target\'s', () => {
    const src = ml('a', lin([[0, 0.1], [32, 0.2], [36, 0.9], [40, 0.3], [44, 0.8], [48, 0.1], [100, 0.5]]));
    const tg = ['b', 'c', 'd'].map((id, i) => [ml(id, lin([[0, 0.4 + i / 10], [30, 0.5], [60, 0.2], [100, 0.6]]))]);
    const plan = ok(chasePlan([src], tg, { from: 32, to: 48 }, { step: 2, order: 'forward' }, 100));
    expect(plan.spans).toEqual([{ from: 34, to: 50 }, { from: 36, to: 52 }, { from: 38, to: 54 }]);
    expect(plan.writes.map((w) => [w.id, w.spans])).toEqual([['b', [{ from: 34, to: 50 }]], ['c', [{ from: 36, to: 52 }]], ['d', [{ from: 38, to: 54 }]]]);
  });

  it('REPEAT: a lane\'s stretches are its placements, adjacent ones joined', () => {
    const lane = ml('a', lin([[0, 0.1], [16, 0.2], [20, 0.9], [24, 0.3], [100, 0.5]]));
    const ps: Placement[] = [{ from: 40, to: 48, at: 40, readFrom: 16, label: 'X' }, { from: 48, to: 56, at: 48, readFrom: 16, label: 'Y' }, { from: 72, to: 80, at: 72, readFrom: 16, label: 'Z' }];
    const plan = ok(repeatPlan([lane], { from: 16, to: 24 }, ps, { fit: 'once', mode: 'cycle' }, 100));
    expect(plan.writes[0].spans).toEqual([{ from: 40, to: 56 }, { from: 72, to: 80 }]);
  });
});

describe('M6 — FREEZE on a LINKed vector: every component on its own edges', () => {
  // X jumps into CHORUS (16–32) with Cole's cut a thousandth before the bar (3.99 → 4); Y jumps on the bar its own way
  const X = lin([[0, 0.1], [8, 0.2], [15.999, 0.2], [16, 0.9], [24, 0.5], [32, 0.3], [40, 0.4]]);
  const Ys: [string, KfPoint[]][] = [
    ['a STEPPED jump', lin([[0, 0.3], [8, 0.3, 'stepped'], [16, 0.8], [24, 0.6], [32, 0.2], [40, 0.1]])],
    ['a key on a key', lin([[0, 0.3], [8, 0.3], [16, 0.3], [16, 0.8], [24, 0.6], [32, 0.2], [40, 0.1]])],
    ['a 16 / 16.001 cut', lin([[0, 0.3], [8, 0.3], [16, 0.3], [16.001, 0.8], [24, 0.6], [32, 0.2], [40, 0.1]])],
  ];

  for (const [name, Y] of Ys) {
    it(`Y with ${name} holds its own first value 0.8, its jump kept — LINKed as it is alone`, () => {
      for (const unit of ['pos', undefined]) {
        const x = ml('x', X.map((k) => [...k] as KfPoint), unit), y = ml('y', Y.map((k) => [...k] as KfPoint), unit);
        const plan = ok(freezePlan([x, y], { from: 16, to: 32 }, 60));
        const ys = out(plan, 'y'), xs = out(plan, 'x');
        for (const b of [16.001, 16.5, 20, 28, 31.99]) {
          expect(play(ys, b), `${name} Y at ${b} (${unit ?? 'alone'})`).toBe(0.8);
          expect(play(xs, b), `X at ${b} (${unit ?? 'alone'})`).toBe(0.9);
        }
        // the lane before the section plays as it did, every key before the jump the lane's own
        for (let b = 0; b < 16; b += 0.25) expect(play(ys, b), `${name} Y at ${b}`).toBe(play(Y, b));
        for (const k of y.lane.keys.filter((k) => k[0] < 16 || (k[0] === 16 && k[1] === 0.3))) expect(ys.includes(k), `${name} keeps [${k[0]}, ${k[1]}]`).toBe(true);
        expect(ys.some((k) => k[0] === 15.999)).toBe(false);
        // and X keeps its cut
        expect(xs.filter((k) => k[0] >= 15.999 && k[0] <= 16).map((k) => [k[0], k[1]])).toEqual([[15.999, 0.2], [16, 0.9]]);
      }
    });
  }
});
