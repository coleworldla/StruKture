import { describe, expect, it } from 'vitest';
import { generatorDef, runGenerator, syntheticContext } from './registry';
import { bjorklund, rotatePattern } from './rhythm';
import { clipKeys, normalizeKeys, traceKeys, valueAfter } from './util';
import { unitCurveKeys } from './waves';
import { sampleKeys } from '../parameterEvaluation';
import type { GenContext } from './types';
import type { KfPoint } from '../state';

const at = (keys: KfPoint[], b: number) => sampleKeys(keys, b, false);
const run = (id: string, p: Record<string, unknown>, ctx: GenContext = syntheticContext()) => runGenerator(generatorDef(id)!, ctx, p);

describe('normalising what a generator returns', () => {
  it('cuts a lane to the range exactly: the same curve inside, a key on each end', () => {
    const lane: KfPoint[] = [[-4, 0, 'linear'], [2, 0.6, 'stepped'], [5, 0.9, 'linear'], [9, 0.1, 'easeout'], [20, 1]];
    const cut = clipKeys(lane, 1, 12);
    expect(cut[0][0]).toBe(1);
    expect(cut[cut.length - 1][0]).toBe(12);
    for (let b = 1; b <= 12; b += 0.125) {
      // a slice of an eased segment is followed with straight pieces: within a hair
      expect(at(cut, b)).toBeCloseTo(at(lane, b), b > 9 ? 2 : 9);
    }
  });

  it('keeps a cut, drops the middle of a stack, merges equal stacked keys, and gives every key but the last a mode', () => {
    const keys = normalizeKeys([[0, 0.2], [4, 0.3], [4, 0.5], [4, 0.9], [6, 0.9], [6, 0.9, 'smooth'], [8, 2]], 0, 8);
    expect(keys).toEqual([[0, 0.2, 'linear'], [4, 0.3, 'linear'], [4, 0.9, 'linear'], [6, 0.9, 'smooth'], [8, 1]]);
    // nothing finite, nothing to write
    expect(normalizeKeys([[NaN, 0.5], [1, Infinity]], 0, 4)).toEqual([]);
    // hold keys so a REPLACE never leaves a gap
    expect(normalizeKeys([[2, 0.4, 'stepped'], [3, 0.8]], 0, 4)).toEqual([[0, 0.4, 'linear'], [2, 0.4, 'stepped'], [3, 0.8, 'linear'], [4, 0.8]]);
  });

  it('finds a hard jump in a traced shape and keeps it as a cut, not a steep ramp', () => {
    const keys = traceKeys((b) => (b < 2.3 ? 0.1 : 0.9), 0, 4, 0.25);
    const cut = keys.findIndex((k, i) => i > 0 && k[0] === keys[i - 1][0]);
    expect(cut).toBeGreaterThan(0);
    expect(keys[cut][0]).toBeCloseTo(2.3, 5);
    expect(valueAfter(keys, 2.31)).toBeCloseTo(0.9, 6);
    expect(at(keys, 2.29)).toBeCloseTo(0.1, 6);
    // a smooth shape takes real eases: a quarter of a sine in a few keys, within the tolerance
    const sine = traceKeys((b) => Math.sin((b / 4) * (Math.PI / 2)), 0, 4, 1 / 64, 0.002);
    expect(sine.length).toBeLessThan(8);
    for (let b = 0; b <= 4; b += 0.01) expect(Math.abs(at(sine, b) - Math.sin((b / 4) * (Math.PI / 2)))).toBeLessThan(0.003);
  });
});

describe('RHYTHM', () => {
  it('spreads k hits over n steps the Bjorklund way', () => {
    expect(bjorklund(3, 8)).toEqual([1, 0, 0, 1, 0, 0, 1, 0]);
    expect(bjorklund(5, 8)).toEqual([1, 0, 1, 1, 0, 1, 1, 0]);
    expect(bjorklund(4, 12)).toEqual([1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0]);
    expect(bjorklund(2, 5)).toEqual([1, 0, 1, 0, 0]);
    expect(bjorklund(0, 4)).toEqual([0, 0, 0, 0]);
    expect(bjorklund(4, 4)).toEqual([1, 1, 1, 1]);
    expect(rotatePattern([1, 0, 0, 1, 0, 0, 1, 0], 1)).toEqual([0, 1, 0, 0, 1, 0, 0, 1]);
  });

  it('EUCLIDEAN puts a gate on each hit of the pattern, half a step long, from the range start', () => {
    const keys = run('euclidean', { pulses: 3, steps: 8, step: 0.5, decay: 0, min: 0.1, max: 0.9 });
    const pat = [1, 0, 0, 1, 0, 0, 1, 0];
    for (let j = 0; j < 32; j++) {
      const b = j * 0.5;
      expect(valueAfter(keys, b + 0.01), `step ${j}`).toBeCloseTo(pat[j % 8] ? 0.9 : 0.1, 6);
      expect(valueAfter(keys, b + 0.3), `step ${j}, second half`).toBeCloseTo(0.1, 6);
    }
    // rotated by one step: the first hit moves one step later
    const rot = run('euclidean', { pulses: 3, steps: 8, step: 0.5, decay: 0, rotate: 1 });
    expect(valueAfter(rot, 0.01)).toBe(0);
    expect(valueAfter(rot, 0.51)).toBe(1);
    // with a decay the hit fades: full on the hit, down to the floor within its share of the step
    const fade = run('euclidean', { pulses: 3, steps: 8, step: 1, decay: 0.5 });
    expect(valueAfter(fade, 0)).toBe(1);
    expect(at(fade, 0.25)).toBeGreaterThan(0.05);
    expect(at(fade, 0.6)).toBe(0);
  });

  it('the 16-STEP SEQUENCER holds each drawn level for a step and loops; GLIDE slides between them', () => {
    const steps = [0, 0.25, 0.5, 0.75, 1, 0, 0, 0, 1, 1, 1, 1, 0.5, 0.5, 0.25, 0];
    const keys = run('sequencer', { steps, step: 0.25, min: 0, max: 1 });
    for (let j = 0; j < 64; j++) expect(valueAfter(keys, j * 0.25 + 0.1), `step ${j}`).toBeCloseTo(steps[j % 16], 6);
    // equal steps in a row are one key
    expect(keys.filter((k) => k[0] > 2 && k[0] < 3).length).toBe(0);
    const glide = run('sequencer', { steps, step: 0.25, glide: true });
    expect(at(glide, 0.125)).toBeCloseTo(0.125, 3);            // half way from step 0 (0) to step 1 (0.25)
    expect(glide.slice(0, -1).every((k) => k[2] === 'linear')).toBe(true);
  });

  it('a GATE PATTERN reads x as a hit, - as keep going, . as a rest', () => {
    const keys = run('gate-pattern', { pattern: 'x-..x...', step: 1, gate: 0.5 });
    expect(valueAfter(keys, 0.1)).toBe(1);
    expect(valueAfter(keys, 1.2)).toBe(1);    // held through the -
    expect(valueAfter(keys, 1.6)).toBe(0);    // … and let go half way through it
    expect(valueAfter(keys, 2.5)).toBe(0);
    expect(valueAfter(keys, 4.2)).toBe(1);
    expect(valueAfter(keys, 8.2)).toBe(1);    // the pattern loops
  });
});

describe('ENVELOPES', () => {
  it('ADSR: up to MAX over the attack, down to the sustain over the decay, holds, and releases to MIN at the end', () => {
    const ctx = syntheticContext({ from: 2, to: 14 });
    const keys = run('adsr', { a: 1, d: 2, s: 0.5, r: 3, min: 0.1, max: 0.9 }, ctx);
    const sus = 0.1 + 0.8 * 0.5;
    expect(at(keys, 2)).toBeCloseTo(0.1, 6);
    expect(at(keys, 3)).toBeCloseTo(0.9, 6);
    expect(at(keys, 5)).toBeCloseTo(sus, 6);
    expect(at(keys, 8)).toBeCloseTo(sus, 6);
    expect(at(keys, 11)).toBeCloseTo(sus, 6);
    expect(at(keys, 14)).toBeCloseTo(0.1, 6);
    expect(at(keys, 2.5)).toBeCloseTo(0.5, 6);                 // a straight attack
    expect(at(keys, 4)).toBeLessThan((0.9 + sus) / 2);         // an ease-out decay: most of the fall early
    // too short for all of it: each part keeps its share
    const short = run('adsr', { a: 4, d: 4, s: 0.5, r: 4 }, syntheticContext({ from: 0, to: 6 }));
    expect(at(short, 2)).toBeCloseTo(1, 6);
    expect(at(short, 6)).toBeCloseTo(0, 6);
  });

  it('an EXPONENTIAL SAW is two keys a cycle on a real bend', () => {
    const keys = run('exp-saw', { cycleBeats: 4, bend: -0.6 });
    expect(keys.filter((k) => k[2] === 'bend:-0.600').length).toBe(4);
    expect(at(keys, 2)).toBeLessThan(0.5);                     // slow, then fast
    expect(at(keys, 3.999)).toBeGreaterThan(0.99);
    expect(valueAfter(keys, 4)).toBe(0);                       // and back down with a cut
  });
});

describe('SONG', () => {
  it('SECTION LEVELS: one level per section by energy, alternating or from a list, crossfaded across the boundary', () => {
    // the synthetic song: section A (energy 0.3) beats 0–8, B (0.8) beats 8–18
    const cut = run('section-levels', { by: 'energy', xfade: 0, min: 0.2, max: 1 });
    expect(valueAfter(cut, 4)).toBe(0.2);
    expect(valueAfter(cut, 12)).toBe(1);
    expect(valueAfter(cut, 8)).toBe(1);                        // a cut on the boundary
    const alt = run('section-levels', { by: 'alternate', xfade: 0, min: 0, max: 1 });
    expect(valueAfter(alt, 4)).toBe(0);
    expect(valueAfter(alt, 12)).toBe(1);
    const list = run('section-levels', { by: 'manual', levels: [0.7, 0.4, 0, 0, 0, 0, 0, 0], xfade: 0, min: 0, max: 1 });
    expect(valueAfter(list, 4)).toBe(0.7);
    expect(valueAfter(list, 12)).toBe(0.4);
    const xf = run('section-levels', { by: 'energy', xfade: 4, min: 0.2, max: 1 });
    expect(at(xf, 8)).toBeCloseTo(0.6, 3);                     // half way across the boundary: half way between the levels
    expect(at(xf, 6)).toBeCloseTo(0.2, 6);
    expect(at(xf, 10)).toBeCloseTo(1, 6);
  });

  it('CUE RAMPS start again at every cue', () => {
    const ctx = syntheticContext();
    const keys = run('cue-ramps', { dir: 'up', min: 0, max: 1 }, ctx);
    const cueBeat = ctx.secondsToBeat(1);                        // the first cue, 1 s in
    expect(at(keys, cueBeat - 0.01)).toBeGreaterThan(0.95);
    expect(valueAfter(keys, Math.round(cueBeat * 1000) / 1000)).toBe(0);
  });
});

describe('WAVES › CURVE', () => {
  it('repeats a CURVE LAB shape every cycle: points exactly, a native ease as its own mode, anything else traced', () => {
    const pts: KfPoint[] = [[0, 0, 'stepped'], [0.5, 1, 'easeout'], [1, 0.25]];
    expect(unitCurveKeys({ kind: 'points', name: 'mine', pts })).toEqual([[0, 0, 'stepped'], [0.5, 1, 'easeout'], [1, 0.25, 'linear']]);
    const keys = run('curve', { shape: { kind: 'points', name: 'mine', pts }, cycleBeats: 4, min: 0, max: 1 });
    expect(valueAfter(keys, 1)).toBe(0);                       // held for half a cycle …
    expect(valueAfter(keys, 6)).toBe(1);                       // … then eased out, in every cycle
    expect(at(keys, 7.999)).toBeCloseTo(0.25, 2);
    expect(unitCurveKeys({ kind: 'easing', name: 'easeInCubic' })).toEqual([[0, 0, 'easein'], [1, 1]]);
    const strobe = unitCurveKeys({ kind: 'recipe', name: 'Strobe' });
    expect(strobe.some((k, i) => i > 0 && k[0] === strobe[i - 1][0])).toBe(true);   // its edges stay cuts
    // BEND AND BREAK plays every other cycle backwards
    const mirror = run('curve', { shape: { kind: 'easing', name: 'linear' }, cycleBeats: 4, mirror: true });
    expect(at(mirror, 2)).toBeCloseTo(0.5, 6);
    expect(at(mirror, 5)).toBeCloseTo(0.75, 6);
  });
});

describe('LANES', () => {
  it('COPY LANE with a delay is the source lane that many beats later — then inverted, scaled and offset exactly', () => {
    const ctx = syntheticContext({ from: 2, to: 16 });
    const src = ctx.tracks[0];
    const echo = run('copy-lane', { lane: src.id, delay: 1.5 }, ctx);
    // (values are written to 1e-3, so a copy agrees with its source to that)
    for (let b = 3.5; b <= 16; b += 0.0625) expect(at(echo, b), `beat ${b}`).toBeCloseTo(sampleKeys(src.keys, b - 1.5, src.smooth), 3);
    // before the source's first key (delayed) it holds its first value
    expect(at(echo, 2)).toBeCloseTo(sampleKeys(src.keys, 0.5, src.smooth), 3);
    const inv = run('copy-lane', { lane: src.id, invert: true, scale: 2, offset: -0.5 }, ctx);
    for (let b = 2; b <= 16; b += 0.0625) {
      const want = Math.max(0, Math.min(1, -0.5 + 2 * (1 - sampleKeys(src.keys, b, src.smooth))));
      expect(at(inv, b), `beat ${b}`).toBeCloseTo(want, b > 4 && b < 8 ? 3 : 2);
    }
    // never the lane it is applied to
    expect(run('copy-lane', { lane: 'syn-target' }, ctx)).toEqual(run('copy-lane', { lane: src.id }, ctx));
  });
});

// ---------- found in review ----------

import { cycles, keysSig } from './util';

/**
 * Every cycle-boundary cut (two keys on one beat, a big jump) of a saw-like shape must go from the
 * cycle's end value to its start value. (A step of a grid unit where a sliced ease meets the range
 * end is rounding, not a boundary.)
 */
function expectCutsGoFrom(keys: KfPoint[], arriving: number, leaving: number, what: string) {
  for (let i = 1; i < keys.length; i++) {
    if (keys[i][0] !== keys[i - 1][0] || Math.abs(keys[i][1] - keys[i - 1][1]) < 0.5) continue;
    expect([keys[i - 1][1], keys[i][1]], `${what}: the cut on beat ${keys[i][0]}`).toEqual([arriving, leaving]);
  }
}

describe('a boundary computed two ways never flips a cut (generator-3)', () => {
  it('normalizeKeys puts beats on the grid before it sorts, so keys on one beat keep the order they were made in', () => {
    // the end of one cycle arrives one ulp after the start of the next leaves
    const keys = normalizeKeys([[0, 1, 'linear'], [1 + 2.220446049250313e-16, 0, 'linear'], [1, 1, 'linear'], [2, 0]], 0, 2);
    expect(keys).toEqual([[0, 1, 'linear'], [1, 0, 'linear'], [1, 1, 'linear'], [2, 0]]);
    expect(at(keys, 1)).toBe(0);
    expect(valueAfter(keys, 1)).toBe(1);
  });

  it('cycles() hands each cycle the next one\'s start, computed once', () => {
    const seen: [number, number][] = [];
    cycles(0.211, 300.211, 0.5, 0, (b0, _ci, b1) => { seen.push([b0, b1]); return []; });
    for (let i = 0; i + 1 < seen.length; i++) expect(seen[i][1]).toBe(seen[i + 1][0]);
  });

  it('RAMP DOWN, EXPONENTIAL SAW and CURVE: every cut goes from the cycle\'s end to the next one\'s start, over hundreds of ranges', () => {
    // RAMP DOWN, cycle ½, over 0.211–300.211 had a reversed cut on beat 2.211
    const rd = run('ramp-down', { cycleBeats: 0.5 }, syntheticContext({ from: 0.211, to: 300.211 }));
    expectCutsGoFrom(rd, 0, 1, 'ramp down 0.211');
    expect(at(rd, 1.961)).toBeCloseTo(0.5, 3);                    // half way down its cycle (it sat flat at MAX)
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let n = 0; n < 300; n++) {
      const from = Math.round(rnd() * 64 * 1000) / 1000, to = Math.round((from + 1 + rnd() * 300) * 1000) / 1000;
      const ctx = syntheticContext({ from, to });
      const cyc = [0.25, 0.5, 1, 2][n % 4];
      expectCutsGoFrom(run('ramp-down', { cycleBeats: cyc }, ctx), 0, 1, `ramp down ${from}–${to} / ${cyc}`);
      expectCutsGoFrom(run('exp-saw', { cycleBeats: cyc }, ctx), 1, 0, `exp saw ${from}–${to} / ${cyc}`);
      expectCutsGoFrom(run('curve', { cycleBeats: cyc, shape: { kind: 'easing', name: 'easeOutCubic' } }, ctx), 1, 0, `curve ${from}–${to} / ${cyc}`);
    }
  }, 60_000);   // 900 generator runs: about 3 s on a desktop, 18 s on GitHub's Windows runner
});

describe('the preview\'s fingerprint of a lane (generator-6)', () => {
  it('changes with a mode edit of the same length, and with the bend amount', () => {
    const base: KfPoint[] = [[0, 0.2, 'linear'], [4, 0.8, 'stepped'], [8, 0.4]];
    const sig = (m0: string, m1 = 'stepped') => keysSig([[0, 0.2, m0], [4, 0.8, m1], [8, 0.4]]);
    expect(keysSig(base)).toBe(sig('linear'));
    expect(sig('smooth')).not.toBe(sig('linear'));
    expect(sig('easein')).not.toBe(sig('linear'));
    expect(sig('linear', 'easeout')).not.toBe(sig('linear', 'stepped'));
    expect(sig('bend:0.350')).not.toBe(sig('bend:0.420'));
    expect(keysSig([[0, 0.2], [8, 0.4]])).not.toBe(keysSig([[0, 0.2, 'smooth'], [8, 0.4]]));
  });
});

describe('DECAY 0 is the hard gate, and every other DECAY fades (generator-9)', () => {
  const stepped = (keys: KfPoint[]) => keys.slice(0, -1).every((k) => k[2] === 'stepped');
  it('EUCLIDEAN at 1/16 steps: 0% gates, 30% already fades', () => {
    const gate = run('euclidean', { step: 1 / 16, decay: 0 });
    const fade = run('euclidean', { step: 1 / 16, decay: 0.3 });
    expect(stepped(gate)).toBe(true);
    expect(fade).not.toEqual(gate);
    expect(fade.some((k) => k[2] === 'easeout')).toBe(true);
  });

  it('RATCHET with 16 hits in a ¼-beat burst: DECAY 0% and 100% are not the same', () => {
    const p = { count: 16, burst: 0.25, every: 4 };
    const gate = run('ratchet', { ...p, decay: 0 });
    const fade = run('ratchet', { ...p, decay: 1 });
    expect(stepped(gate)).toBe(true);
    expect(fade).not.toEqual(gate);
    expect(fade.some((k) => k[2] === 'easeout')).toBe(true);
  });

  it('SWING PULSES and POLYRHYTHM follow the setting the same way', () => {
    for (const id of ['swing-pulses', 'polyrhythm']) {
      expect(stepped(run(id, { decay: 0 })), id).toBe(true);
      expect(run(id, { decay: 0.05 }).some((k) => k[2] === 'easeout'), id).toBe(true);
    }
  });
});
