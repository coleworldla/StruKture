/**
 * 0.25.0 FIT & FILTER — the pure engine behind the KEY dialog's 'Filter…' (engine/kfGen/fit.ts). A stretch of a lane,
 * taken by INDEX, is drawn again as fewer keys on real eases (FIT CURVE), thinned (THIN) or fitted down to a key
 * budget (DECIMATE). What is pinned here:
 *  - the error is MEASURED at every 1e-3 beat and every key — this file measures it again on its own, with a sampler of
 *    its own, and never takes the result's word for it;
 *  - the lane outside the span plays bit for bit as it did: the keys outside are the lane's own, the first and last
 *    keys of the result too (so a full-digit bend on either side keeps its digits), and a cut on either END is kept
 *    whole (the span is widened over it);
 *  - every jump inside (a STEPPED segment's two keys, a 0.001 cut, a key-on-key stack) keeps its beat and value;
 *  - new keys are never closer than CUT_UNIT_BEATS (a fit makes no false cut), sit on the 1e-3 grid, hold 0…1 and say
 *    their mode, and no beat holds more than two keys;
 *  - the widening takes the §1.1 cut unit at each end (span.unitOfKey's partition) and nothing past it;
 *  - past 20 beats the stated bound is the capped one (boundCapped) and still the true error, within 1.5x — smooth S
 *    keys included, which equal their chord at a gap's middle and miss it most near 0.21 and 0.79 of the gap;
 *  - FIT and DECIMATE stay fast on the spec's ½-beat sine (7,681 keys over 480 beats) — FILTER re-plans synchronously;
 *  - THIN keeps what the THIN chip (kfEdit.thinKeys) keeps of the span, key for key — THIN_SPAN keys a stretch at most
 *    — wherever the chip keeps its tolerance; it also reads each original segment inside, so it keeps the tolerance
 *    where the chip's 63 beats miss an ease, and stays fast on the GENERATOR's 20,001-key sine; DECIMATE leaves a span
 *    already within its budget as it is.
 */
import { describe, expect, it } from 'vitest';
import { bendTau, easeUnit, sampleKeys } from '../parameterEvaluation';
import type { KfPoint, KfTrack } from '../state';
import { THIN_SPAN, thinKeys } from '../kfEdit';
import { decimateSpan, fitRunLsq, fitSpan, spanMaxError, thinReadCount, thinSpan, thinWalk, type FitLane, type FitResult } from './fit';
import { DEFAULT_SHAPE, shapeKeys } from './legacy';
import { unitOfKey } from './span';
import { CUT_UNIT_BEATS, normalizeKeys, r3, thinKeyArray, traceKeys } from './util';

// ---------- an independent sampler and the checks ----------

/** The lane at beat b as playback plays it — sampleKeys on the segment a binary search finds (same arithmetic, no scan). */
function play(keys: readonly KfPoint[], b: number, smooth: boolean): number {
  const n = keys.length;
  if (!n) return 0;
  let lo = 0, hi = n;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (keys[mid][0] < b) lo = mid + 1; else hi = mid; }
  if (lo === 0) return keys[0][1];
  if (lo === n) return keys[n - 1][1];
  return sampleKeys([keys[lo - 1], keys[lo]], b, smooth);
}

/** The lane afterwards: the keys outside the (widened) index range as they were, the result between. */
const spliced = (lane: FitLane, r: FitResult): KfPoint[] => [...lane.keys.slice(0, r.i0), ...r.keys, ...lane.keys.slice(r.i1 + 1)];

/** The largest |before − after| at every 1e-3 beat of [from, to] and at every key of either lane there. */
function measure(before: FitLane, after: FitLane, from: number, to: number): number {
  let worst = 0;
  const at = (b: number) => { worst = Math.max(worst, Math.abs(play(before.keys, b, before.smooth) - play(after.keys, b, after.smooth))); };
  for (let m = Math.ceil(from * 1000 - 1e-6); m <= Math.floor(to * 1000 + 1e-6); m++) at(m / 1000);
  for (const k of [...before.keys, ...after.keys]) if (k[0] >= from && k[0] <= to) at(k[0]);
  return worst;
}

/** The lane plays Object.is-identically at every 1e-3 beat outside [from, to] (and a little past both ends of the lane). */
function outsideIdentical(before: FitLane, after: readonly KfPoint[], from: number, to: number) {
  const end = before.keys[before.keys.length - 1][0] + 1;
  let checked = 0;
  for (let m = -1000; m <= Math.round(end * 1000); m++) {
    const b = m / 1000;
    if (b >= from && b <= to) continue;
    const was = play(before.keys, b, before.smooth), now = play(after, b, before.smooth);
    if (!Object.is(was, now)) throw new Error(`outside the span at beat ${b}: ${was} became ${now}`);
    checked++;
  }
  return checked;
}

const onGrid = (b: number) => Math.abs(b * 1000 - Math.round(b * 1000)) < 1e-6;

/** kfEdit.thinKeys (the KEY dialog THIN chip) on a lane holding copies of `keys`: the keys it leaves */
function chipKeys(keys: readonly KfPoint[], smooth: boolean, tol: number): KfPoint[] {
  const tr: KfTrack = { id: 'chip', name: 'CHIP', addr: '', color: '#fff', smooth, keys: keys.map((k) => [...k] as KfPoint) };
  thinKeys(tr, tol);
  return tr.keys;
}

/** Everything a result keeps, whatever it was asked: see the header. The lane afterwards. */
const checkResult = (lane: FitLane, r: FitResult) => checkMeasured(lane, r).out;

/** checkResult, and the true error it measured over the span (every 1e-3 beat and every key). */
function checkMeasured(lane: FitLane, r: FitResult): { out: KfPoint[]; measured: number } {
  const out = spliced(lane, r);
  expect(r.keys[0]).toBe(lane.keys[r.i0]);                                      // the ends are the lane's own
  expect(r.keys[r.keys.length - 1]).toBe(lane.keys[r.i1]);
  expect(r.before).toBe(r.i1 - r.i0 + 1);
  expect(r.after).toBe(r.keys.length);
  // no cut unit left half out (§1.1): i0 opens the unit it sits in, i1 closes its own
  const u0 = unitOfKey(lane.keys, r.i0), u1 = unitOfKey(lane.keys, r.i1);
  if (u0) expect(u0.i0, `i0 ${r.i0} opens its cut unit`).toBe(r.i0);
  if (u1) expect(u1.i1, `i1 ${r.i1} closes its cut unit`).toBe(r.i1);
  // the bound is capped from 20 beats up (20,001 samples), for a span it fitted
  const spanMs = Math.round(lane.keys[r.i1][0] * 1000) - Math.round(lane.keys[r.i0][0] * 1000);
  expect(r.boundCapped).toBe(r.i1 - r.i0 >= 2 && spanMs + 1 > 20000);
  const own = new Set(lane.keys.slice(r.i0, r.i1 + 1).map((k) => `${k[0]}|${k[1]}`));
  for (let i = 0; i < r.keys.length; i++) {
    const k = r.keys[i];
    expect(onGrid(k[0]), `beat ${k[0]} on the 1e-3 grid`).toBe(true);
    expect(k[1]).toBeGreaterThanOrEqual(0); expect(k[1]).toBeLessThanOrEqual(1);
    if (i > 0) expect(k[0]).toBeGreaterThanOrEqual(r.keys[i - 1][0]);
    if (i > 1) expect(k[0] === r.keys[i - 1][0] && k[0] === r.keys[i - 2][0], `three keys on beat ${k[0]}`).toBe(false);
    const isOwn = k === lane.keys[r.i0] || k === lane.keys[r.i1];
    if (!isOwn) expect(typeof k[2] === 'string' && k[2].length > 0, `key ${i} says its mode`).toBe(true);
    // no false cut: two keys closer than a cut are both keys the lane already had there
    if (i > 0 && k[0] - r.keys[i - 1][0] < CUT_UNIT_BEATS - 1e-9) {
      expect(own.has(`${k[0]}|${k[1]}`) && own.has(`${r.keys[i - 1][0]}|${r.keys[i - 1][1]}`), `new keys ${r.keys[i - 1][0]} / ${k[0]} are a false cut`).toBe(true);
    }
  }
  for (let i = 0; i < r.i0; i++) expect(out[i]).toBe(lane.keys[i]);             // outside: by reference
  for (let i = r.i1 + 1; i < lane.keys.length; i++) expect(out[r.i0 + r.keys.length + (i - r.i1 - 1)]).toBe(lane.keys[i]);
  outsideIdentical(lane, out, lane.keys[r.i0][0], lane.keys[r.i1][0]);
  const measured = measure(lane, { keys: out, smooth: lane.smooth }, lane.keys[r.i0][0], lane.keys[r.i1][0]);
  if (!r.boundCapped) expect(Math.abs(measured - r.maxError), 'maxError is what the lane shows').toBeLessThan(1e-15);
  else {
    // capped: stated at the capped samples (key-gap middles included, off the 1e-3 grid) — still the true error
    expect(r.maxError, 'a capped maxError is the true error within 1.5x').toBeGreaterThanOrEqual(measured / 1.5);
    expect(r.maxError).toBeLessThanOrEqual(measured * 1.5 + 1e-12);
  }
  return { out, measured };
}

// ---------- fixtures ----------

/** a smooth S rising over 4 bars and falling over the next 4, sampled every 1/32 beat as straight keys: 2,048 keys, 64 beats */
const S = (b: number) => 0.5 - 0.5 * Math.cos((2 * Math.PI * b) / 32);
function sLane(): FitLane {
  return { smooth: false, keys: Array.from({ length: 2048 }, (_, i): KfPoint => [r3(i / 32), r3(S(i / 32)), 'linear']) };
}
const S_END = r3(2047 / 32);

/** a straight sampling of a gentle wave every `step` beats over [a, b) — something a fit can shorten */
const wave = (a: number, b: number, step: number, phase = 0): KfPoint[] => {
  const out: KfPoint[] = [];
  for (let x = a; x < b - 1e-9; x = r3(x + step)) out.push([x, r3(0.5 + 0.35 * Math.sin((x + phase) / 2)), 'linear']);
  return out;
};

// ---------- FIT CURVE ----------

describe('FIT CURVE', () => {
  it('a 2,048-key 1/32-beat sampling of a smooth S fits at 0.005 into fewer than 60 keys — the error measured, not claimed', () => {
    const lane = sLane();
    const r = fitSpan(lane, 0, 2047, 0.005);
    expect(r.keys.length).toBeLessThan(60);
    expect(r.before).toBe(2048);
    expect(r.tol).toBe(0.005);
    const out = checkResult(lane, r);
    const measured = measure(lane, { keys: out, smooth: false }, 0, S_END);
    expect(measured).toBeLessThanOrEqual(0.005);
    expect(r.maxError).toBeLessThanOrEqual(0.005);
    expect(r.keys.slice(1, -1).every((k) => k[2] !== 'linear')).toBe(false);   // (it is a curve fit: the modes vary)
    expect(new Set(r.keys.map((k) => k[2])).size).toBeGreaterThan(2);
  });

  it('rounds the values of the keys it keeps to the 1e-3 grid — and the bound still holds with the rounding', () => {
    const keys = Array.from({ length: 512 }, (_, i): KfPoint => [r3(i / 16), S(i / 16), 'linear']);   // values off the grid
    const lane: FitLane = { keys, smooth: false };
    for (const tol of [0.001, 0.005]) {
      const r = fitSpan(lane, 0, 511, tol);
      checkResult(lane, r);
      expect(r.maxError).toBeLessThanOrEqual(tol);
      expect(r.keys.length).toBeLessThan(tol === 0.005 ? 20 : 120);
      for (const k of r.keys.slice(1, -1)) expect(k[1]).toBe(r3(k[1]));
      expect(r.keys.slice(1, -1).some((k) => !keys.some((o) => o[1] === k[1]))).toBe(true);   // (rounded, not the lane's own values)
    }
  });

  it('the least-squares bend recovers τ = 0.4 (and −0.4) within 1e-3, as ONE segment', () => {
    for (const tau of [0.4, -0.4]) {
      const pts: [number, number][] = [];
      for (let i = 0; i <= 4000; i++) pts.push([i / 1000, 0.1 + 0.8 * easeUnit('bend', tau, i / 4000)]);
      const out = fitRunLsq(pts, 0.001);
      expect(out.length).toBe(2);
      expect(Math.abs(bendTau(out[0][2]) - tau)).toBeLessThanOrEqual(1e-3);
      expect(out[0]).toEqual([0, 0.1, tau > 0 ? 'bend:0.400' : 'bend:-0.400']);
      expect(out[1]).toEqual([4, 0.9, 'linear']);
    }
  });

  it('checks its candidates minimax at EVERY sample: 20,000 samples fit in under 500 ms, none missed by more than tol', () => {
    const pts: [number, number][] = [];
    for (let i = 0; i < 20000; i++) { const x = i / 1000; pts.push([x, 0.5 + 0.3 * Math.sin(x * 1.3) + 0.15 * Math.sin(x * 5.1)]); }
    const t0 = performance.now();
    const out = fitRunLsq(pts, 0.002);
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(500);
    expect(out.length).toBeLessThan(400);
    expect(out[0][0]).toBe(0); expect(out[out.length - 1][0]).toBe(19.999);
    for (let i = 1; i < out.length; i++) expect(out[i][0] - out[i - 1][0]).toBeGreaterThanOrEqual(CUT_UNIT_BEATS - 1e-9);
    // every sample against the keys, read as playback reads them
    let worst = 0;
    for (const [x, y] of pts) worst = Math.max(worst, Math.abs(play(out, x, false) - y));
    expect(worst).toBeLessThanOrEqual(0.002);
  });

  it('STEPPED jumps, 0.001 cuts and key-on-key stacks inside the span stay verbatim and split it into runs', () => {
    const keys: KfPoint[] = [
      ...wave(0, 8, 0.125),
      [8, 0.3, 'stepped'],
      ...wave(10, 15.999, 0.125).map((k, i): KfPoint => (i === 0 ? [10, 0.8, 'linear'] : k)),
      [15.999, 0.62, 'linear'], [16, 0.1, 'linear'],
      ...wave(16.125, 24, 0.125),
      [24, 0.9, 'linear'], [24, 0.2, 'linear'],
      ...wave(24.125, 32, 0.125), [32, 0.5],
    ];
    const lane: FitLane = { keys, smooth: false };
    const r = fitSpan(lane, 0, keys.length - 1, 0.005);
    checkResult(lane, r);
    expect(r.keys.length).toBeLessThan(keys.length / 3);
    expect(r.maxError).toBeLessThanOrEqual(0.005);
    const has = (b: number, v: number, mode?: string) => r.keys.some((k) => k[0] === b && k[1] === v && (mode === undefined || k[2] === mode));
    expect(has(8, 0.3, 'stepped')).toBe(true);                                // the held stretch and the jump at its end
    expect(has(10, 0.8)).toBe(true);
    expect(has(15.999, 0.62)).toBe(true);                                     // the 0.001 cut, both keys
    expect(has(16, 0.1)).toBe(true);
    expect(r.keys.filter((k) => k[0] === 24).map((k) => k[1])).toEqual([0.9, 0.2]);   // the key-on-key stack, in order
    // the jump starts keep the mode they play with, spelled
    expect(r.keys.find((k) => k[0] === 15.999)![2]).toBe('linear');
    expect(r.keys.find((k) => k[0] === 24 && k[1] === 0.9)![2]).toBe('linear');
  });

  it('a key-on-key cut and a 0.001 cut on each END are kept whole, and the outside is bit-identical', () => {
    for (const [startCut, endCut] of [['stack', 'thousandth'], ['thousandth', 'stack']] as const) {
      const keys: KfPoint[] = wave(0, 8, 0.25);
      if (startCut === 'stack') keys.push([8, 0.15, 'linear'], [8, 0.85, 'easeout']);
      else keys.push([7.999, 0.15, 'linear'], [8, 0.85, 'easeout']);
      keys.push(...wave(8.25, 20, 0.25, 3));
      if (endCut === 'thousandth') keys.push([20, 0.4, 'linear'], [20.001, 0.7, 'smooth']);
      else keys.push([20, 0.4, 'linear'], [20, 0.7, 'smooth']);
      keys.push(...wave(20.25, 30, 0.25, 1), [30, 0.5]);
      const lane: FitLane = { keys, smooth: false };
      const first = keys.findIndex((k) => k[1] === 0.15), second = first + 1;
      const endA = keys.findIndex((k) => k[1] === 0.4), endB = endA + 1;
      // the selection starts on the cut's leaving key and ends on the other cut's arriving key: both widen
      const r = fitSpan(lane, second, endA, 0.005);
      expect([r.i0, r.i1]).toEqual([first, endB]);
      checkResult(lane, r);
      expect(r.keys[0]).toBe(keys[first]);
      expect(r.keys[1][0]).toBe(keys[second][0]); expect(r.keys[1][1]).toBe(keys[second][1]);
      expect(r.keys[r.keys.length - 2][0]).toBe(keys[endA][0]); expect(r.keys[r.keys.length - 2][1]).toBe(keys[endA][1]);
      expect(r.keys[r.keys.length - 2][2]).toBe('linear');
      expect(r.keys[r.keys.length - 1]).toBe(keys[endB]);                     // its 'smooth' plays on outside
      expect(r.keys.length).toBeLessThan(endB - first + 1);
    }
  });

  it('a mode-less lane is read with its default: smooth on a smooth lane, straight on a straight one', () => {
    const bare: KfPoint[] = [[0, 0], [4, 1], [8, 0], [12, 1], [16, 0.5], [20, 0.5]];
    for (const smooth of [true, false]) {
      const lane: FitLane = { keys: bare, smooth };
      const r = fitSpan(lane, 0, 5, 0.005);
      checkResult(lane, r);
      expect(r.maxError).toBeLessThan(1e-12);
      expect(r.keys.map((k) => k[0])).toEqual([0, 4, 8, 12, 16, 20]);        // up, down, up, down: nothing merges
      expect(r.keys.slice(1, -1).map((k) => k[2])).toEqual(Array(4).fill(smooth ? 'smooth' : 'linear'));
      expect(r.keys[0]).toBe(bare[0]);                                         // and the first key stays the lane's own
    }
  });

  it('a full-digit bend just outside the span keeps its digits — and so does one inside that stays a segment of its own', () => {
    const keys: KfPoint[] = [
      [0, 0.1, 'linear'], [2, 0.2, 'bend:0.12345678'],
      ...wave(4, 6, 0.25),
      [6, 0.2, 'bend:0.33333333'], [8, 0.95, 'linear'],                        // a bend up, then straight down: it stays one segment
      ...wave(8.5, 12, 0.25, 7),
      [12, 0.5, 'bend:-0.87654321'], [14, 0.1, 'linear'], [16, 0.3],
    ];
    const lane: FitLane = { keys, smooth: false };
    const i0 = keys.findIndex((k) => k[0] === 4), i1 = keys.findIndex((k) => k[0] === 12);
    const r = fitSpan(lane, i0, i1, 0.005);
    const out = checkResult(lane, r);
    expect([r.i0, r.i1]).toEqual([i0, i1]);
    expect(out[1]).toBe(keys[1]); expect(out[1][2]).toBe('bend:0.12345678');   // the segment into the span
    expect(r.keys[r.keys.length - 1]).toBe(keys[i1]);
    expect(r.keys[r.keys.length - 1][2]).toBe('bend:-0.87654321');             // the segment out of it
    expect(r.keys.find((k) => k[0] === 6)?.[2]).toBe('bend:0.33333333');
  });

  it('keeps every invariant on seeded random lanes: every mode, cuts both ways, stacks, held jumps, mode-less keys', () => {
    let seed = 20250;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
    const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];
    const modes = [undefined, 'linear', 'smooth', 'stepped', 'easein', 'easeout', 'bend:0.12345678', 'bend:-0.4', 'bend:0.7'];
    const tols = [0.001, 0.002, 0.005, 0.01, 0.02];
    let fitted = 0, shortened = 0;
    for (let lane = 0; lane < 60; lane++) {
      const keys: KfPoint[] = [];
      let b = 0;
      const push = (v: number, m?: string) => keys.push(m ? [b, v, m] : [b, v]);
      while (keys.length < 40 + Math.floor(rnd() * 160)) {
        const r = rnd();
        if (r < 0.3) {                                                         // a sampled stretch a fit can shorten
          const step = pick([1 / 32, 0.0625, 0.125, 0.25]), len = 8 + Math.floor(rnd() * 40), ph = rnd() * 6;
          for (let j = 0; j < len; j++) { push(r3(0.5 + 0.4 * Math.sin((b + ph) / 1.7)), 'linear'); b = r3(b + step); }
        } else if (r < 0.4) {                                                  // a 0.001 cut
          push(r3(rnd()), 'linear'); b = r3(b + 0.001); push(r3(rnd()), pick(modes)); b = r3(b + pick([0.25, 0.5, 1]));
        } else if (r < 0.48) {                                                 // a key-on-key stack
          push(r3(rnd()), pick(modes)); push(r3(rnd()), pick(modes)); b = r3(b + pick([0.25, 0.5, 1]));
        } else {
          push(r3(rnd()), pick(modes)); b = r3(b + pick([0.125, 0.25, 0.5, 1, 2]));
        }
      }
      const L: FitLane = { keys, smooth: rnd() < 0.5 };
      const i0 = Math.floor(rnd() * (keys.length - 3)), i1 = Math.min(keys.length - 1, i0 + 2 + Math.floor(rnd() * (keys.length - i0)));
      const tol = pick(tols);
      const r = fitSpan(L, i0, i1, tol);
      expect(r.i0).toBe(unitOfKey(keys, i0)?.i0 ?? i0); expect(r.i1).toBe(unitOfKey(keys, i1)?.i1 ?? i1);   // widened over the edge units only
      checkResult(L, r);
      expect(r.maxError, `lane ${lane} at ${tol}`).toBeLessThanOrEqual(tol);
      // jumps inside keep their beats and values
      for (let s = r.i0; s < r.i1; s++) {
        const k = keys[s], q = keys[s + 1];
        const jump = q[0] - k[0] < CUT_UNIT_BEATS || (k[2] ?? (L.smooth ? 'smooth' : 'linear')) === 'stepped';
        if (!jump) continue;
        for (const j of [k, q]) expect(r.keys.some((x) => x[0] === j[0] && x[1] === j[1]), `lane ${lane}: jump key ${j[0]}`).toBe(true);
      }
      fitted++;
      if (r.keys.length < r.before) shortened++;
      const t = thinSpan(L, i0, i1, tol);
      checkResult(L, t);
      // THIN keeps what the THIN chip keeps of the (widened) span, key for key — every mode, jump and default here
      expect(t.keys.map((k) => [k[0], k[1]]), `lane ${lane}: THIN is the chip`).toEqual(chipKeys(keys.slice(t.i0, t.i1 + 1), L.smooth, tol).map((k) => [k[0], k[1]]));
    }
    expect(fitted).toBe(60);
    expect(shortened).toBeGreaterThan(30);
  });
});

// ---------- THIN ----------

describe('THIN', () => {
  it('thinSpan at 0.004 keeps what the THIN chip (kfEdit.thinKeys) keeps of the same keys, the ends put back by reference', () => {
    // [0.25.0 final review] THIN was util.thinKeyArray (Douglas–Peucker), about n² on a GENERATOR sine: it walks as the
    // chip does now, key for key — its bound, THIN_SPAN keys a stretch at most, included
    const lane = sLane();
    const r = thinSpan(lane, 100, 900, 0.004);
    expect(r.keys).toEqual(chipKeys(lane.keys.slice(100, 901), false, 0.004));
    expect(r.keys[0]).toBe(lane.keys[100]); expect(r.keys[r.keys.length - 1]).toBe(lane.keys[900]);
    expect(r.tol).toBe(0.004);
    checkResult(lane, r);
    expect(r.maxError).toBeLessThanOrEqual(0.004);
    expect(r.keys.length).toBeLessThan(801);
    // (a thinning of its own, no worse here: 16 keys within 0.004, where util.thinKeyArray kept 20)
    expect(r.keys.length).toBeLessThanOrEqual(thinKeyArray(lane.keys.slice(100, 901), 0.004, false).length);
  });

  it('spells the keys it thins: a mode-less smooth lane stays smooth, a full-digit bend keeps its digits', () => {
    const keys: KfPoint[] = [[0, 0], [1, 0.1], [2, 0.3, 'bend:0.12345678'], [3, 0.5], [4, 0.6], [5, 0.7], [6, 0.9]];
    const lane: FitLane = { keys, smooth: true };
    const r = thinSpan(lane, 0, 6, 0.004);
    checkResult(lane, r);
    expect(r.keys.find((k) => k[0] === 2)?.[2]).toBe('bend:0.12345678');
    for (const k of r.keys.slice(1, -1)) expect(k[2]).toBeTypeOf('string');
  });
});

// ---------- DECIMATE ----------

describe('DECIMATE', () => {
  it('decimateSpan(40) keeps at most 40 keys at a tolerance inside [1e-4, 0.1], in under 1 s on the 2,048-key S', () => {
    const lane = sLane();
    const t0 = performance.now();
    const r = decimateSpan(lane, 0, 2047, 40);
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(r.keys.length).toBeLessThanOrEqual(40);
    expect(r.tol).toBeGreaterThanOrEqual(1e-4); expect(r.tol).toBeLessThanOrEqual(0.1);
    expect(r.maxError).toBeLessThanOrEqual(r.tol);
    checkResult(lane, r);
    // the tolerance reached is FIT's: the same fit, and a clearly smaller tolerance needs more keys
    expect(fitSpan(lane, 0, 2047, r.tol).keys).toEqual(r.keys);
    expect(fitSpan(lane, 0, 2047, r.tol / 1.5).keys.length).toBeGreaterThan(40);
  });

  it('a span already within its budget is left as it is — the lane own keys, by reference, nothing fitted', () => {
    // [0.25.0 final review] DECIMATE returned the 1e-4 fit whenever that met the budget, so a hand lane with bar keys
    // on its ramps and flats went from 9 keys to 5 — the smooth key at 16 respelled linear — under a budget of 40
    const keys: KfPoint[] = [[0, 0.1, 'linear'], [4, 0.2, 'linear'], [8, 0.3, 'linear'], [12, 0.4, 'linear'], [16, 0.5, 'smooth'],
      [20, 0.5, 'linear'], [24, 0.5, 'easein'], [28, 0.3, 'linear'], [32, 0.5, 'linear']];
    const lane: FitLane = { keys, smooth: false };
    for (const budget of [40, 9]) {
      const r = decimateSpan(lane, 0, 8, budget);
      expect(r.keys, `budget ${budget}`).toHaveLength(9);
      r.keys.forEach((k, i) => expect(k).toBe(keys[i]));
      expect([r.i0, r.i1, r.before, r.after, r.maxError, r.tol, r.boundCapped]).toEqual([0, 8, 9, 9, 0, 1e-4, false]);
    }
    // one key over the budget: DECIMATE fits it down
    const under = decimateSpan(lane, 0, 8, 8);
    expect(under.keys.length).toBeLessThanOrEqual(8);
    expect(under.maxError).toBeLessThanOrEqual(under.tol);
    checkResult(lane, under);
    // the budget counts the WIDENED span: selected 0–3, a 0.001 cut on the end takes 3.001 in — five keys, over four
    const cut: FitLane = { smooth: false, keys: [[0, 0.1, 'linear'], [1, 0.2, 'linear'], [2, 0.3, 'linear'], [3, 0.4, 'linear'], [3.001, 0.9, 'linear'], [4, 0.9]] };
    const wide = decimateSpan(cut, 0, 3, 4);
    expect([wide.i0, wide.i1, wide.before]).toEqual([0, 4, 5]);
    expect(wide.keys.map((k) => k[0])).toEqual([0, 3, 3.001]);
    checkResult(cut, wide);
    const within = decimateSpan(cut, 0, 3, 5);
    expect([within.i0, within.i1, within.after]).toEqual([0, 4, 5]);
    within.keys.forEach((k, i) => expect(k).toBe(cut.keys[i]));
  });

  it('a budget the curve meets at 1e-4 is met there; one below the jumps it must keep gives the 0.1 fit', () => {
    const lane: FitLane = { smooth: false, keys: [[0, 0, 'linear'], [1, 0.25, 'linear'], [2, 0.5, 'linear'], [3, 0.75, 'linear'], [4, 1, 'linear']] };
    const flat = decimateSpan(lane, 0, 4, 3);
    expect(flat.tol).toBe(1e-4);
    expect(flat.keys.map((k) => k[0])).toEqual([0, 4]);
    const jumps: KfPoint[] = [[0, 0, 'stepped'], [1, 1, 'stepped'], [2, 0, 'stepped'], [3, 1, 'stepped'], [4, 0, 'stepped'], [5, 1]];
    const held = decimateSpan({ keys: jumps, smooth: false }, 0, 5, 2);
    expect(held.tol).toBe(0.1);
    expect(held.keys.length).toBe(6);
    expect(held.maxError).toBe(0);
  });
});

// ---------- spanMaxError ----------

describe('spanMaxError', () => {
  it('reads every 1e-3 beat and every key of either lane — a spike between two samples is seen', () => {
    const flat: FitLane = { keys: [[0, 0, 'linear'], [1, 0]], smooth: false };
    expect(spanMaxError(flat, flat, 0, 1)).toBe(0);
    const spike: FitLane = { keys: [[0, 0, 'linear'], [0.5003, 0, 'linear'], [0.5004, 1, 'linear'], [0.5005, 0, 'linear'], [1, 0]], smooth: false };
    expect(spanMaxError(flat, spike, 0, 1)).toBe(1);
    expect(spanMaxError(spike, flat, 0, 1)).toBe(1);
    expect(spanMaxError(flat, spike, 0.6, 1)).toBe(0);
  });

  it('sees a cut one lane lost, and reads a mode-less key with the lane\'s default', () => {
    const cut: FitLane = { keys: [[0, 0.2, 'linear'], [2, 0.2, 'linear'], [2, 0.9, 'linear'], [4, 0.9]], smooth: false };
    const ramp: FitLane = { keys: [[0, 0.2, 'linear'], [2, 0.2, 'linear'], [2.02, 0.9, 'linear'], [4, 0.9]], smooth: false };
    // at 2.001 the ramp is only 0.035 up (0.665 apart); ON the key, arriving the same, leaving 0.9 against 0.2
    expect(spanMaxError(cut, ramp, 0, 4)).toBeCloseTo(0.7, 12);
    const bare = [[0, 0], [4, 1]] as KfPoint[];
    expect(spanMaxError({ keys: bare, smooth: true }, { keys: [[0, 0, 'smooth'], [4, 1]], smooth: false }, 0, 4)).toBe(0);
    expect(spanMaxError({ keys: bare, smooth: true }, { keys: bare, smooth: false }, 0, 4)).toBeGreaterThan(0.09);
  });

  it('past 20 beats it reads BETWEEN the keys — keys on the old capped step, and keys at half the new one', () => {
    // over 399.98 beats the old capped grid stepped exactly 0.02 beat from the first key (span / 19,999), so keys every
    // 0.02 beat were all it read; over 400 beats the new grid's step middles fall exactly on keys every 0.01 beat, and
    // only the key-gap middles read between them. Straight against ease-in on the same keys differs only between
    // them, by up to 0.6 × 0.385 = 0.231.
    for (const [every, span] of [[20, 399980], [10, 400000]] as const) {
      const a: KfPoint[] = [], b: KfPoint[] = [];
      for (let i = 0; i * every <= span; i++) {
        const x = (i * every) / 1000, v = i % 2 ? 0.8 : 0.2;
        a.push([x, v, 'linear']); b.push([x, v, 'easein']);
      }
      const A: FitLane = { keys: a, smooth: false }, B: FitLane = { keys: b, smooth: false };
      const to = a[a.length - 1][0];
      const truth = measure(A, B, 0, to);
      expect(truth).toBeGreaterThan(0.2);
      const e = spanMaxError(A, B, 0, to);
      expect(e, `keys every ${every} milli-beats`).toBeGreaterThanOrEqual(truth / 1.5);
      expect(e).toBeLessThanOrEqual(truth * 1.5);
    }
  });
});

// ---------- the 0.25.0 wave-1 review ----------

/** The quickest of three runs: the guard is on the work, not on a busy moment of the full suite. */
function quickest<T>(f: () => T): { ms: number; r: T } {
  let ms = Infinity, r!: T;
  for (let k = 0; k < 3; k++) {
    const t0 = performance.now();
    r = f();
    ms = Math.min(ms, performance.now() - t0);
  }
  return { ms, r };
}

describe('speed — FILTER re-plans synchronously, on every TOLERANCE chip', () => {
  it('the spec reference ½-beat GENERATOR sine (7,681 keys over 480 beats) and its straight sampling: FIT at 0.005 under 60 ms, DECIMATE to half under 400 ms', () => {
    // the gallop tried the whole rest of the run after every miss — a least-squares bend over all of it, no early exit
    // — so FIT and DECIMATE grew as breakpoints × run: ~0.12 s and ~1 s here before, 0.4 s and 2.2 s on a slower machine
    const gen = shapeKeys({ ...DEFAULT_SHAPE(), wave: 'sine', cycleBeats: 0.5 }, { from: 0, to: 480 });
    expect(gen.length).toBe(7681);
    const straight = gen.map((k, i): KfPoint => (i < gen.length - 1 ? [k[0], k[1], 'linear'] : [k[0], k[1]]));
    for (const [keys, fitted] of [[gen, 7681], [straight, 5761]] as const) {
      const lane: FitLane = { keys, smooth: false };
      const last = keys.length - 1;
      const fit = quickest(() => fitSpan(lane, 0, last, 0.005));
      expect(fit.ms).toBeLessThan(60);
      expect(fit.r.keys.length).toBe(fitted);                                // the same fit as before the guard
      expect(fit.r.maxError).toBeLessThanOrEqual(0.005);
      const out = checkResult(lane, fit.r);
      expect(measure(lane, { keys: out, smooth: false }, 0, 480)).toBeLessThanOrEqual(0.005);
      const dec = quickest(() => decimateSpan(lane, 0, last, Math.floor(keys.length / 2)));
      expect(dec.ms).toBeLessThan(400);
      expect(dec.r.keys.length).toBeLessThanOrEqual(Math.floor(keys.length / 2));
      expect(dec.r.maxError).toBeLessThanOrEqual(dec.r.tol);
      checkResult(lane, dec.r);
    }
  });
});

describe('widening — the cut unit at each end (§1.1), and no further', () => {
  it('a dense 1/8-beat sine traced every 0.003 to 0.016 beat: a selection from beat 16 to 20 stays near beats 16 to 20', () => {
    // every gap is under CUT_UNIT_BEATS, so walking every short gap took the widening from beat 0 to beat 64
    const c = 1 / 8;
    const keys = normalizeKeys(traceKeys((x) => 0.5 - 0.5 * Math.cos((2 * Math.PI * x) / c), 0, 64, c / 48, 0.002), 0, 64);
    for (let i = 1; i < keys.length; i++) expect(keys[i][0] - keys[i - 1][0]).toBeLessThan(CUT_UNIT_BEATS);
    const lane: FitLane = { keys, smooth: false };
    const a = keys.findIndex((k) => k[0] >= 16), b = keys.findIndex((k) => k[0] >= 20);
    for (const r of [fitSpan(lane, a, b, 0.005), thinSpan(lane, a, b, 0.005), decimateSpan(lane, a, b, 100)]) {
      expect([r.i0, r.i1]).toEqual([unitOfKey(keys, a)?.i0 ?? a, unitOfKey(keys, b)?.i1 ?? b]);
      expect(keys[r.i0][0]).toBeGreaterThan(16 - CUT_UNIT_BEATS);
      expect(keys[r.i1][0]).toBeLessThan(20 + CUT_UNIT_BEATS);
      checkResult(lane, r);
      // every segment inside is shorter than a cut, so a jump: kept verbatim
      expect(r.keys.map((k) => [k[0], k[1]])).toEqual(keys.slice(r.i0, r.i1 + 1).map((k) => [k[0], k[1]]));
    }
  });

  it('1/64-beat keys then 1/4-beat keys: a selection from beat 4 stays there, one starting or ending inside a 1/64 pair takes that pair and no more', () => {
    // r3(i / 64) lays as pairs (2k, 2k + 1) from beat 0: 0 · 0.016 | 0.031 · 0.047 | … | 3.969 · 3.984 — and beat 4 is
    // 0.031 after 3.969, so it opens no unit although 3.984 → 4 is a 0.016 gap
    const keys: KfPoint[] = [];
    for (let i = 0; i < 256; i++) keys.push([r3(i / 64), r3(0.5 + 0.4 * Math.sin(i / 20)), 'linear']);
    for (let b = 4; b <= 8; b += 0.25) keys.push([b, r3(0.5 + 0.3 * Math.sin(b)), 'linear']);
    const last = keys.length - 1;
    const at4 = keys.findIndex((k) => k[0] === 4);
    expect(at4).toBe(256);
    const lane: FitLane = { keys, smooth: false };
    const cases: [number, number, number, number][] = [
      [at4, last, at4, last],                                                 // walking the short gaps went back to key 0
      [255, last, 254, last],                                                 // the second key of a pair: that pair
      [101, 200, 100, 201],                                                   // inside a pair at each end: those two pairs
    ];
    for (const [i0, i1, w0, w1] of cases) {
      const r = fitSpan(lane, i0, i1, 0.005);
      expect([r.i0, r.i1], `selection ${i0}–${i1}`).toEqual([w0, w1]);
      checkResult(lane, r);
    }
  });
});

describe('the capped bound — a span of 20 beats or more', () => {
  it('a whole-song FIT of 1/32-beat keys over 625 beats (and over 400) says boundCapped, states the true error within 1.5x, and keeps within tolerance', () => {
    // on-grid capped samples landed on the keys (625 beats: 0.03125-beat steps on 1/32 keys), so nothing between two
    // keys was checked: the fit merged across them and stated 0.0042 while the lane moved 0.039. Over 400 beats (keys
    // 1.5 steps apart) samples half a step off still sat a hair from the keys: 0.0044 stated, 0.0072 true.
    for (const [beats, cycle] of [[625, 0.25], [400, 0.5]] as const) {
      const n = 32 * beats + 1;
      const keys = Array.from({ length: n }, (_, i): KfPoint => [r3(i / 32), r3(0.5 - 0.5 * Math.cos((2 * Math.PI * (i / 32)) / cycle)), 'linear']);
      const lane: FitLane = { keys, smooth: false };
      const r = fitSpan(lane, 0, n - 1, 0.005);
      expect(r.boundCapped, `${beats} beats`).toBe(true);
      expect(r.keys.length).toBeLessThan(n);                                  // (it did fit)
      const truth = measure(lane, { keys: spliced(lane, r), smooth: false }, 0, beats);
      expect(r.maxError, `${beats} beats: the stated bound is the true error`).toBeGreaterThanOrEqual(truth / 1.5);
      expect(truth, `${beats} beats: the true error`).toBeLessThanOrEqual(0.005);
      checkResult(lane, r);
    }
    // a span under 20 beats is measured at every 1e-3 beat, and says so
    const short = fitSpan(sLane(), 0, 600, 0.005);
    expect(short.boundCapped).toBe(false);
  });

  // A smooth S equals its own chord at the middle and misses it most at t ≈ 0.21 and 0.79 (0.096 of the rise): read
  // only near the middle of each key gap, FIT merged smooth segments into straight lines without seeing the miss — the
  // GENERATOR sine's own keys, cycle 0.25 over 625 beats, stated 0.00157 while the lane moved 0.0352.

  /**
   * checkResult on a capped fit — boundCapped said, and the fitted lane's true error (every 1e-3 beat and every key,
   * measured once: a 625-beat lane is 625,001 reads) within `tol`, with the bound stated within 1.5x of it.
   */
  function cappedHolds(lane: FitLane, r: FitResult, tol: number, what: string) {
    expect(r.boundCapped, `${what}: capped`).toBe(true);
    const truth = checkMeasured(lane, r).measured;
    expect(truth, `${what}: the true error stays within ${tol}`).toBeLessThanOrEqual(tol);
    expect(r.maxError, `${what}: stated ${r.maxError}, true ${truth}`).toBeGreaterThanOrEqual(truth / 1.5);
    expect(r.maxError).toBeLessThanOrEqual(truth * 1.5 + 1e-12);
    return truth;
  }

  /** 1/32-beat 'smooth' keys of a 1-beat sine: [r3(i / 32), r3(0.5 − 0.5 cos(2π i / 32)), 'smooth'] over `beats` */
  const smoothSine = (beats: number): FitLane => ({
    smooth: true,
    keys: Array.from({ length: 32 * beats + 1 }, (_, i): KfPoint => [r3(i / 32), r3(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 32)), 'smooth']),
  });

  /** the independent measure reads every 1e-3 beat of up to 1,250 beats: seconds under a full parallel suite */
  const HEAVY = 30000;

  it('the GENERATOR sine of cycle 0.25 over 625 beats (and of cycle 0.5 over 1,250): FIT keeps the true error within tolerance, states it within 1.5x, and stays fast', () => {
    // (every key says 'smooth', so the lane default changes nothing: both are read, as the review read them)
    const cases = [[0.25, 625, true, 0.005], [0.25, 625, false, 0.005], [0.25, 625, true, 0.01], [0.5, 1250, true, 0.005]] as const;
    for (const [cycle, beats, smooth, tol] of cases) {
      const gen = shapeKeys({ ...DEFAULT_SHAPE(), wave: 'sine', cycleBeats: cycle }, { from: 0, to: beats });
      expect(gen.length).toBe(20001);
      expect(gen[1][2]).toBe('smooth');                                       // (the GENERATOR's own mode)
      const lane: FitLane = { keys: gen, smooth };
      const { ms, r } = quickest(() => fitSpan(lane, 0, gen.length - 1, tol));
      // three reads a key gap: a whole-lane FIT of 20,001 keys takes ~15 ms (it took ~10 ms reading one)
      expect(ms, `a 20,001-key FIT took ${ms} ms`).toBeLessThan(250);
      cappedHolds(lane, r, tol, `cycle ${cycle} × ${beats} beats, smooth ${smooth}, tol ${tol}`);
    }
  }, HEAVY);

  it('DECIMATE to half on the GENERATOR sine of cycle 0.25 over 625 beats: the tolerance reached is the true one', () => {
    const gen = shapeKeys({ ...DEFAULT_SHAPE(), wave: 'sine', cycleBeats: 0.25 }, { from: 0, to: 625 });
    const lane: FitLane = { keys: gen, smooth: true };
    const r = decimateSpan(lane, 0, gen.length - 1, Math.floor(gen.length / 2));
    expect(r.keys.length).toBeLessThanOrEqual(Math.floor(gen.length / 2));
    cappedHolds(lane, r, r.tol, 'decimate to half');
  }, HEAVY);

  it('1/32-beat smooth keys of a 1-beat sine over 300 beats (and over 625): FIT and DECIMATE state the true error within 1.5x', () => {
    for (const beats of [300, 625]) {
      const lane = smoothSine(beats);
      const r = fitSpan(lane, 0, lane.keys.length - 1, 0.005);
      expect(r.keys.length).toBeLessThan(lane.keys.length);                  // (it did fit)
      cappedHolds(lane, r, 0.005, `FIT over ${beats} beats`);
    }
    const lane = smoothSine(300);
    const d = decimateSpan(lane, 0, lane.keys.length - 1, 4800);
    expect(d.keys.length).toBeLessThanOrEqual(4800);
    cappedHolds(lane, d, d.tol, 'DECIMATE to 4,800 over 300 beats');
  }, HEAVY);

  it('spanMaxError past 20 beats sees a smooth S against its chord: straight against smooth keys every 1/32 beat over 625 beats', () => {
    // the capped reads fell near each gap's middle — where a smooth S equals its chord — so the two read the same there
    const a: KfPoint[] = [], b: KfPoint[] = [];
    for (let i = 0; i <= 20000; i++) {
      const x = r3((i * 31.25) / 1000), v = i % 2 ? 0.8 : 0.2;
      a.push([x, v, 'linear']); b.push([x, v, 'smooth']);
    }
    const A: FitLane = { keys: a, smooth: false }, B: FitLane = { keys: b, smooth: false };
    const truth = measure(A, B, 0, 625);
    expect(truth).toBeGreaterThan(0.05);                                      // 0.6 × 0.096
    const e = spanMaxError(A, B, 0, 625);
    expect(e, `stated ${e}, true ${truth}`).toBeGreaterThanOrEqual(truth / 1.5);
    expect(e).toBeLessThanOrEqual(truth * 1.5);
  });
});

// ---------- the 0.25.0 final review ----------

describe('THIN walks as the THIN chip does — bounded work on a GENERATOR sine, THIN_SPAN keys a stretch at most', () => {
  it('THIN on the GENERATOR sine of cycle 0.25 over 625 beats (20,001 keys) reads at most 80 times a key and keeps what the THIN chip keeps', () => {
    // util.thinKeyArray split a stretch at the key it missed most, and on this sine that key sat at one end of the
    // stretch every time: a plan walked the whole span once per key it kept — ~2.5 s on the UI thread, on every
    // TOLERANCE chip and again at APPLY, to keep all 20,001 keys. The chip walk takes a few ms here.
    // [0.26.0] the guard is on the WORK, never the clock (a wall-clock bound flaked under a busy suite): every key is
    // kept, so the walk runs one `fits` per key over a two-key stretch — 63 beats, two arrivals and at most six gap
    // reads — under 80 reads a key (FitResult.reads counts them)
    const gen = shapeKeys({ ...DEFAULT_SHAPE(), wave: 'sine', cycleBeats: 0.25 }, { from: 0, to: 625 });
    expect(gen.length).toBe(20001);
    for (const tol of [0.005, 0.001]) {
      const lane: FitLane = { keys: gen, smooth: true };
      const r = thinSpan(lane, 0, gen.length - 1, tol);
      expect(r.reads, `THIN ${tol} on 20,001 keys read ${r.reads} times`).toBeLessThanOrEqual(80 * gen.length);
      expect(r.reads).toBe(thinReadCount());
      expect(r.keys).toEqual(chipKeys(gen, true, tol));                        // (all 20,001: the sine needs every key)
      expect(r.maxError).toBeLessThanOrEqual(tol);
      expect(r.keys[0]).toBe(gen[0]); expect(r.keys[r.keys.length - 1]).toBe(gen[gen.length - 1]);
    }
  });

  it('a long straight run keeps a key every THIN_SPAN keys and the jumps restart the count — the keys the THIN chip keeps, within the read bound', () => {
    // a STEPPED key at 5000 and a 0.001 cut after key 12000, straight between: THIN keeps both jumps whole and a key
    // THIN_SPAN keys on from the last it kept, as kfEdit.thinKeys does — beat for beat. (A straight run is the chip
    // walk at its dearest: every stretch is read whole, once per key it drops.) [0.26.0] The bound is the header's,
    // per SPAN key (a stretch of 256 keys runs `fits` for each of them, 63 beats plus the arrivals each time — about
    // 49,000 reads a stretch, 192 a span key, but 49,000 per KEPT key): (4 · THIN_SPAN + 63) reads a key of the span
    expect(THIN_SPAN).toBe(256);
    const keys: KfPoint[] = [];
    for (let i = 0; i <= 20000; i++) {
      const b = i / 32, v = 0.2 + 0.5 * (i / 20000) + (i > 12000 ? 0.1 : 0);
      keys.push([b, v, i === 5000 ? 'stepped' : 'linear']);
      if (i === 12000) keys.push([b + 0.001, v + 0.1, 'linear']);
    }
    const lane: FitLane = { keys, smooth: false };
    const r = thinSpan(lane, 0, keys.length - 1, 0.005);
    expect(r.reads, `THIN on a 20,002-key straight run read ${r.reads} times`).toBeLessThanOrEqual((4 * THIN_SPAN + 63) * keys.length);
    expect(r.reads).toBeGreaterThan(keys.length);                             // (it did read: every stretch, whole)
    expect(r.keys).toEqual(chipKeys(keys, false, 0.005));
    expect(r.after).toBeGreaterThan(75);                                      // (a key every 256: ~80)
    const at = new Map(keys.map((k, i) => [`${k[0]}|${k[1]}`, i]));
    const kept = r.keys.map((k) => at.get(`${k[0]}|${k[1]}`)!);
    for (let q = 1; q < kept.length; q++) expect(kept[q] - kept[q - 1]).toBeLessThanOrEqual(THIN_SPAN);
    for (const i of [5000, 5001, 12000, 12001]) expect(kept).toContain(i);
    expect(r.maxError).toBeLessThanOrEqual(0.005);
    expect(r.keys[0]).toBe(keys[0]); expect(r.keys[r.keys.length - 1]).toBe(keys[keys.length - 1]);
  });

  it('seeded long lanes — straight runs past THIN_SPAN, noise, eases, jumps, stacks, both lane defaults: THIN is the chip, key for key, and both keep the tolerance', () => {
    let seed = 90125;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
    const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];
    const modes = [undefined, 'linear', 'smooth', 'stepped', 'easein', 'easeout', 'bend:0.12345678', 'bend:-0.4'];
    for (let lane = 0; lane < 12; lane++) {
      const keys: KfPoint[] = [];
      let b = 0, v = 0.5;
      const push = (m?: string) => { v = Math.max(0, Math.min(1, v)); keys.push(m ? [b, r3(v), m] : [b, r3(v)]); };
      while (keys.length < 1500) {
        const r = rnd();
        if (r < 0.25) {                                                        // a straight or gentle run, often past THIN_SPAN
          const len = 50 + Math.floor(rnd() * 500), slope = (rnd() - 0.5) * 0.002, m = pick(['linear', undefined]);
          for (let j = 0; j < len; j++) { v += slope; push(m); b = r3(b + 1 / 32); }
        } else if (r < 0.45) {                                                 // DRAW-like noise
          const len = 20 + Math.floor(rnd() * 200);
          for (let j = 0; j < len; j++) { v += (rnd() - 0.5) * 0.02; push('linear'); b = r3(b + 1 / 16); }
        } else if (r < 0.55) {                                                 // a 0.001 cut
          v = rnd(); push('linear'); b = r3(b + 0.001); v = rnd(); push(pick(modes)); b = r3(b + 0.5);
        } else if (r < 0.62) {                                                 // a key-on-key stack
          v = rnd(); push(pick(modes)); v = rnd(); push(pick(modes)); b = r3(b + 0.5);
        } else {
          v = rnd(); push(pick(modes)); b = r3(b + pick([0.125, 0.25, 0.5, 1]));
        }
      }
      const L: FitLane = { keys, smooth: rnd() < 0.5 };
      const tol = pick([0.001, 0.004, 0.005, 0.02]);
      const i0 = Math.floor(rnd() * 100), i1 = keys.length - 1 - Math.floor(rnd() * 100);
      const t = thinSpan(L, i0, i1, tol);
      checkResult(L, t);
      // [FR-FIT review Y1] the chip checked each stretch at its keys and 63 beats across it, so between them an eased
      // original sat past the tolerance (0.00507 at 0.005 on lane 1, 0.00401 at 0.004 on lane 11) and THIN, walking as
      // the chip walked, stated the same. THIN reads each original segment inside too, so it keeps its tolerance.
      // [0.26.0] ONE rule: the chip (kfEdit.thinKeys) IS thinWalk now, so THIN keeps the chip's keys on every lane and
      // the chip keeps the tolerance too — the branch that let THIN hold where the chip missed is unreachable, and gone
      expect(t.maxError, `lane ${lane} at ${tol}`).toBeLessThanOrEqual(tol);
      const chip = chipKeys(keys.slice(t.i0, t.i1 + 1), L.smooth, tol);
      const chipErr = spanMaxError(L, { keys: [...keys.slice(0, t.i0), ...chip, ...keys.slice(t.i1 + 1)], smooth: L.smooth }, keys[t.i0][0], keys[t.i1][0]);
      expect(chipErr, `lane ${lane}: the chip keeps its tolerance`).toBeLessThanOrEqual(tol);
      expect(t.keys.map((k) => [k[0], k[1]]), `lane ${lane}: THIN is the chip`).toEqual(chip.map((k) => [k[0], k[1]]));
      expect(t.reads, `lane ${lane}: the read bound`).toBeLessThanOrEqual((4 * THIN_SPAN + 63) * (t.i1 - t.i0 + 1));
      expect(t.after).toBeLessThan(t.before);
    }
  }, 30000);
});

describe('THIN reads every original segment inside, not only 63 beats across the stretch', () => {
  it('a straight run of 64 keys that turns eased on the same line: THIN keeps its tolerance (the eased keys the chip drops stay)', () => {
    // [0.25.0 FR-FIT review Y1] from 64 keys on, the 63 beats fall at s/64 of each segment, so the newest segment was
    // never read inside and the one before only near its end: an ease-in key on the chord went, the lane bowing ~0.385
    // of its 0.012 step off the line (0.0046 at 0.001). Each original segment is read at 0.21, 0.5 and 0.79 now
    for (const mode of ['easein', 'easeout', 'bend:0.9']) {
      const keys = Array.from({ length: 81 }, (_, i): KfPoint => [r3(i / 16), r3(0.005 + 0.012 * i), i < 64 ? 'linear' : mode]);
      const lane: FitLane = { keys, smooth: false };
      for (const tol of [0.001, 0.002]) {
        const r = thinSpan(lane, 0, 80, tol);
        const { measured } = checkMeasured(lane, r);
        expect(measured, `${mode} at ${tol}: the lane moved ${measured}`).toBeLessThanOrEqual(tol);
        expect(r.maxError, `${mode} at ${tol}`).toBeLessThanOrEqual(tol);
        // the eased keys the chip dropped are kept (every eased key bows its own step off the chord), the long
        // straight run still goes
        for (let i = 64; i <= 80; i++) expect(r.keys, `${mode} at ${tol}: key ${i}`).toContainEqual(keys[i]);
        expect(r.after).toBeLessThan(25);
      }
    }
  });

  it('the reads cost little: the 20,001-key sine reads at most 80 a key, and flat and gentle smooth runs read no more than a straight run', () => {
    const gen = shapeKeys({ ...DEFAULT_SHAPE(), wave: 'sine', cycleBeats: 0.25 }, { from: 0, to: 625 });
    const sine = thinSpan({ keys: gen, smooth: true }, 0, gen.length - 1, 0.005);
    expect(sine.reads, `THIN on the 20,001-key sine read ${sine.reads} times`).toBeLessThanOrEqual(80 * gen.length);
    expect(sine.after).toBe(20001);
    // every stretch of these 20,001-key runs reads THIN_SPAN keys whole, and no segment is read inside: straight keys
    // against a straight chord, or flat keys against a flat chord, miss most at an end; on a gentle smooth ramp each
    // segment and the chord stay within tol of each other's ranges. Read inside every time, the gentle run took ~4x the
    // straight one. [0.26.0] Counted, not timed: the reads of the flat and the gentle run are no more than the straight
    // run's (the same walk over the same stretches, no gap read on any of them) — the guard is on the work, and a busy
    // moment of the full suite cannot move it
    const lanes: Record<string, FitLane> = {
      straight: { smooth: false, keys: Array.from({ length: 20001 }, (_, i): KfPoint => [i / 32, 0.2 + 0.5 * (i / 20000), 'linear']) },
      flat: { smooth: true, keys: Array.from({ length: 20001 }, (_, i): KfPoint => [i / 32, 0.4, 'smooth']) },
      gentle: { smooth: true, keys: Array.from({ length: 20001 }, (_, i): KfPoint => [i / 32, r3(0.2 + 0.5 * (i / 20000)), 'smooth']) },
    };
    const reads: Record<string, number> = {};
    for (const what of Object.keys(lanes)) {
      const L = lanes[what];
      const r = thinSpan(L, 0, L.keys.length - 1, 0.005);
      expect(r.maxError, what).toBeLessThanOrEqual(0.005);
      expect(r.after, `${what}: a key every THIN_SPAN`).toBe(80);
      expect(r.reads, `${what}: the read bound`).toBeLessThanOrEqual((4 * THIN_SPAN + 63) * L.keys.length);
      reads[what] = r.reads!;
    }
    for (const what of ['flat', 'gentle']) {
      expect(reads[what], `THIN on a ${what} smooth run read ${reads[what]} times, on a straight run ${reads.straight}`).toBeLessThanOrEqual(reads.straight);
    }
  });
});

// ---------- 0.26.0: THIN is one rule (kfEdit.thinKeys calls thinWalk) ----------

describe('thinWalk — the one THIN rule the KEY dialog chip and FILTER › THIN share', () => {
  it('a key the keep predicate refuses is a SURVIVOR: the walk moves onto it, never asks whether it fits, and judges its neighbours as usual — not a jump, which would keep them too', () => {
    const ks: KfPoint[] = [[0, 0, 'linear'], [1, 0.1, 'linear'], [2, 0.2, 'linear'], [3, 0.3, 'linear'], [4, 0.4, 'linear'], [5, 0.5]];
    const asked: number[] = [];
    const out = thinWalk(ks, 0.004, false, (i) => { asked.push(i); return i !== 2; });
    expect(out.map((k) => k[0])).toEqual([0, 2, 5]);                             // a jump at key 2 would have kept 1 and 3 as well
    expect(out[0]).toBe(ks[0]); expect(out[1]).toBe(ks[2]); expect(out[2]).toBe(ks[5]);   // the same arrays, by reference
    expect(asked).toEqual([1, 2, 3, 4]);                                          // (asked once per inner key, in order)
    expect(thinReadCount()).toBeGreaterThan(0);
    expect(thinWalk(ks, 0.004, false).map((k) => k[0])).toEqual([0, 5]);         // with no predicate the straight line needs its ends alone
  });

  it('counts its reads per walk, and a lane of fewer than three keys is handed back as it is (the same arrays) with no read', () => {
    for (const ks of [[], [[0, 0.2]], [[0, 0.2, 'linear'], [1, 0.9]]] as KfPoint[][]) {
      const out = thinWalk(ks, 0.004, false);
      expect(out.length).toBe(ks.length);
      out.forEach((k, i) => expect(k).toBe(ks[i]));
      expect(thinReadCount()).toBe(0);
    }
    const lane: FitLane = { smooth: false, keys: [[0, 0, 'linear'], [1, 0.1, 'linear'], [2, 0.2, 'linear'], [3, 0.3]] };
    const r = thinSpan(lane, 0, 3, 0.004);
    expect(r.reads).toBe(thinReadCount());
    expect(r.reads).toBeGreaterThan(0);
    expect(r.reads).toBeLessThanOrEqual((4 * THIN_SPAN + 63) * 4);
  });

  it('THIN_SPAN has one home: the value kfEdit re-exports is the one in fit', async () => {
    const fit = await import('./fit');
    expect(fit.THIN_SPAN).toBe(THIN_SPAN);
    expect(THIN_SPAN).toBe(256);
  });
});

