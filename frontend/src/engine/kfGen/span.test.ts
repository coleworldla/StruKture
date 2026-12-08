/**
 * 0.25.0 F2 — the cut-safe span kernel (engine/kfGen/span.ts). Every write of a stretch of a lane goes through it, so
 * its promise is checked on 500+ seeded random lanes (every mode, mode-less keys, full-digit bends, 0.001 cuts both
 * ways round, key-on-key stacks, dense 1/64 runs, keyless lanes with a constant): OUTSIDE the stretch the lane plays
 * bit for bit where no segment crosses an edge or the one that does is STEPPED or flat, within 1e-12 where it is
 * straight or an ease that keeps its shape when cut, within 1e-4 at every 1e-3 beat where it was re-drawn; the keys
 * outside are the lane's own by reference; the result sorted, on the grid, 0..1, at most a cut a beat, every new key
 * saying how it plays, and no two new keys closer than a cut unit. Then the probe cases the spec pinned, one by one.
 */
import { describe, expect, it } from 'vitest';
import {
  clipOfKeys, cutRun, cutUnitAt, fillSpan, laneArriving, laneLeaving, mergeRuns, MIN_SPAN_BEATS, musicalSpan, placeClip, playsSame, readSpan, reverseClip,
  spellKeys, tileClip, unionEdges, unitOfKey, widenedEdges, writeSpan, type SpanClip, type SpanLane, type SpanWrite,
} from './span';
import { CUT_UNIT_BEATS, r3 } from './util';
import { BEND_MIN, bendTau, easeHeadSlopes, easeSlopes, easeString, easeTailSlopes, sampleKeys, segmentMode } from '../parameterEvaluation';
import { mergeIncoming } from '../kfEdit';
import type { KfPoint } from '../state';

const END = 64;

/** mulberry32: the same lanes every run. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MODES: (string | undefined)[] = [
  'linear', 'smooth', 'stepped', 'easein', 'easeout', undefined, undefined, 'bend:0.12345678', 'bend:-0.4', 'bend:0.4', 'bend:-0.87654321', 'foo', 'bend:1', 'bend:-1',
  // 0.26.0 — eases: in the box, on its (3,3) corner where slices leave it, a named point spelled as an ease, one past the box (clamped) and a malformed one (plays straight)
  'ease:2,0.5', 'ease:0.3,1.9', 'ease:1.2345678,0.5', 'ease:3,3', 'ease:1,1', 'ease:7,-2', 'ease:1,',
];

function genLane(rand: () => number): SpanLane {
  if (rand() < 0.06) return { keys: [], smooth: rand() < 0.5, constant: r3(rand()) };
  const smooth = rand() < 0.5;
  const mode = () => (rand() < 0.1 ? `bend:${(rand() * 2 - 1).toFixed(8)}` : MODES[Math.floor(rand() * MODES.length)]);
  const raw: KfPoint[] = [];
  const push = (b: number, v: number, m: string | undefined) => raw.push(m === undefined ? [b, v] : [b, v, m]);
  let b = r3(rand() * 4);
  const n = 2 + Math.floor(rand() * 30);
  for (let i = 0; i < n && b < END - 0.5; i++) {
    const r = rand();
    if (r < 0.08) { push(b, r3(rand()), mode()); push(b, r3(rand()), mode()); }
    else if (r < 0.14) { push(b, r3(rand()), mode()); push(r3(b + 0.001), r3(rand()), mode()); }
    else if (r < 0.18) { push(r3(b - 0.001), r3(rand()), mode()); push(b, r3(rand()), mode()); }
    else if (r < 0.23) {
      const m = 3 + Math.floor(rand() * 8);
      for (let j = 0; j < m; j++) push(r3(b + j / 64), r3(rand()), mode());
      b = r3(b + (m - 1) / 64);
    } else push(b, r3(rand()), mode());
    b = r3(b + [0.25, 0.5, 1, 2, 3, 0.125, 0.06, 4.5, 1.37][Math.floor(rand() * 9)]);
  }
  raw.sort((x, y) => x[0] - y[0]);
  const keys: KfPoint[] = [];
  for (const k of raw) {
    const n2 = keys.length;
    if (n2 >= 2 && keys[n2 - 1][0] === k[0] && keys[n2 - 2][0] === k[0]) continue;
    if (k[0] < 0) continue;
    keys.push(k);
  }
  return { keys, smooth };
}

function pickEdge(rand: () => number, lane: SpanLane): number {
  const r = rand(), ks = lane.keys;
  if (ks.length && r < 0.3) return ks[Math.floor(rand() * ks.length)][0];
  if (ks.length && r < 0.42) {
    const k = ks[Math.floor(rand() * ks.length)];
    return Math.max(0, r3(k[0] + (rand() < 0.5 ? 0.05 : 0.09) * (rand() < 0.5 ? 1 : -1)));
  }
  return r3(rand() * END);
}

/** The tolerance a crossing segment's outside part keeps (span.ts' exactness table): 0 = Object.is. */
function crossTol(k0: KfPoint, k1: KfPoint, edge: number, smooth: boolean, side: 'head' | 'tail'): number {
  const kind = segmentMode(k0, smooth);
  if (kind === 'stepped' || k0[1] === k1[1]) return 0;
  if (kind === 'linear') return 1e-12;
  const a = (edge - k0[0]) / (k1[0] - k0[0]);
  if (side === 'head') {
    if (kind === 'easein') return 1e-12;
    const tau = bendTau(k0[2]);
    if (kind === 'bend' && tau < 0 && Math.abs((tau * a * a) / ((1 + tau) - tau * a * a)) >= BEND_MIN) return 1e-12;
  } else {
    if (kind === 'easeout') return 1e-12;
    const tau = bendTau(k0[2]);
    const c = (1 - a) * (1 - a);
    if (kind === 'bend' && tau > 0 && Math.abs((tau * c) / ((1 - tau) + tau * c)) >= BEND_MIN) return 1e-12;
  }
  return 1e-4;
}

/** keys[i−1] < x < keys[i]: i, else −1. */
function crossing(keys: readonly KfPoint[], x: number): number {
  for (let i = 1; i < keys.length; i++) if (keys[i - 1][0] < x && x < keys[i][0]) return i;
  return -1;
}

const onGrid = (b: number) => r3(b) === b;

/** Where a check failed, as a line (the first twenty are kept and reported together). */
type Bad = string[];
const check = (bad: Bad, ok: boolean, msg: () => string) => { if (!ok && bad.length < 20) bad.push(msg()); };

/**
 * What every write's result must be (see the header). `incoming` are the keys it may take beats and values from besides
 * the lane's; `onT` checks that a lane key sitting ON the end is kept by reference (writeSpan).
 */
function expectSane(bad: Bad, lane: SpanLane, w: SpanWrite, incoming: readonly KfPoint[], what: string, onT: boolean) {
  const out = w.keys;
  const own = new Set(lane.keys);
  const from = new Set([...lane.keys, ...incoming].map((k) => `${k[0]}|${k[1]}`));
  let stack = 1;
  for (let i = 0; i < out.length; i++) {
    const [b, v, m] = out[i];
    check(bad, Number.isFinite(b) && Number.isFinite(v) && v >= 0 && v <= 1, () => `${what}: key ${i} finite and 0..1`);
    check(bad, onGrid(b), () => `${what}: key ${i} at ${b} on the 1e-3 grid`);
    if (i < out.length - 1 && !own.has(out[i])) check(bad, typeof m === 'string' && m.length > 0, () => `${what}: new key ${i} at ${b} says how it plays`);
    if (i) {
      check(bad, b >= out[i - 1][0], () => `${what}: sorted at ${i}`);
      stack = b === out[i - 1][0] ? stack + 1 : 1;
      check(bad, stack <= 2, () => `${what}: at most a cut on ${b}`);
      const newA = !from.has(`${out[i - 1][0]}|${out[i - 1][1]}`), newB = !from.has(`${b}|${v}`);
      const gap = b - out[i - 1][0];
      if (newA && newB && gap > 0) check(bad, gap >= CUT_UNIT_BEATS - 1e-6, () => `${what}: two new keys ${out[i - 1][0]} and ${b} closer than a cut unit`);
    }
  }
  const outSet = new Set(out);
  for (const k of w.written) check(bad, outSet.has(k), () => `${what}: written keys are the lane's`);
  if (!lane.keys.length) return;
  // the lane's own keys outside, by reference (the crossing start re-spelled or re-drawn at its own beat and value)
  const cross = crossing(lane.keys, w.from);
  for (let i = 0; i < lane.keys.length; i++) {
    const k = lane.keys[i];
    if (k[0] < w.from) {
      if (i === cross - 1 && !outSet.has(k)) check(bad, out.some((o) => o[0] === k[0] && o[1] === k[1]), () => `${what}: crossing start ${k[0]} replaced at its own beat and value`);
      else check(bad, outSet.has(k), () => `${what}: key ${i} at ${k[0]} before ${w.from} kept by reference`);
    } else if (k[0] > w.to) check(bad, outSet.has(k), () => `${what}: key ${i} at ${k[0]} after ${w.to} kept by reference`);
    else if (onT && k[0] === w.to && lane.keys[i + 1]?.[0] !== w.to) check(bad, outSet.has(k), () => `${what}: the key on T' ${w.to} kept by reference`);
  }
}

/** Outside [w.from, `after`] the lane plays as it did — by span.ts' exactness table. */
function expectOutside(bad: Bad, lane: SpanLane, w: SpanWrite, rand: () => number, what: string, after = w.to) {
  const keys = lane.keys, out = w.keys, smooth = lane.smooth;
  if (!keys.length) {
    if (!w.changed) { check(bad, out.length === 0, () => `${what}: an untouched keyless lane stays keyless`); return; }
    const c = lane.constant ?? 0;
    for (let s = 0; s < 200; s++) {
      const x = rand() * END;
      if (x < w.from || x > after) check(bad, Object.is(sampleKeys(out, x, smooth), c), () => `${what}: keyless lane plays ${c} at ${x}`);
    }
    return;
  }
  const hi = crossing(keys, w.from), ti = crossing(keys, after);
  const tolAt = (x: number): number => {
    if (hi > 0 && x > keys[hi - 1][0] && x < w.from) return crossTol(keys[hi - 1], keys[hi], w.from, smooth, 'head');
    if (ti > 0 && x > after && x <= keys[ti][0]) return crossTol(keys[ti - 1], keys[ti], after, smooth, 'tail');
    return 0;
  };
  const xs: number[] = [];
  for (let s = 0; s < 400; s++) xs.push(r3(rand() * END) + (rand() < 0.3 ? 0.0004 : 0));
  // every 1e-3 beat of a crossing segment's outside part (re-drawn slices are promised at every one of them)
  if (hi > 0) for (let b = Math.round(keys[hi - 1][0] * 1000) + 1; b < Math.round(w.from * 1000) && xs.length < 6000; b++) xs.push(b / 1000);
  if (ti > 0) for (let b = Math.round(after * 1000) + 1; b <= Math.round(keys[ti][0] * 1000) && xs.length < 12000; b++) xs.push(b / 1000);
  for (const x of xs) {
    if (!(x < w.from || x > after) || x > END) continue;
    const want = sampleKeys(keys as KfPoint[], x, smooth), got = sampleKeys(out, x, smooth);
    const tol = tolAt(x);
    if (tol === 0) check(bad, Object.is(got, want), () => `${what}: beat ${x} outside [${w.from}, ${after}] bit for bit (${got} vs ${want})`);
    else check(bad, Math.abs(got - want) <= tol, () => `${what}: beat ${x} within ${tol} (${Math.abs(got - want)})`);
  }
}

function randomIncoming(rand: () => number, F: number, T: number, other: SpanLane): KfPoint[] {
  if (rand() < 0.5) {
    const c = readSpan(other, r3(rand() * (END - 8)), r3(rand() * (END - 8)) + 8);
    if (c) return placeClip(c, F).filter((k) => k[0] <= T);
  }
  const n = 1 + Math.floor(rand() * 8);
  const ks: KfPoint[] = [];
  for (let i = 0; i < n; i++) { const m = MODES[Math.floor(rand() * MODES.length)]; const b = r3(F + rand() * (T - F)); ks.push(m ? [b, r3(rand()), m] : [b, r3(rand())]); }
  if (rand() < 0.4) ks.push([F, r3(rand()), 'linear']);
  return ks.sort((a, b) => a[0] - b[0]);
}

describe('the span kernel keeps what is outside the stretch — 520 seeded random lanes', () => {
  it('writeSpan, fillSpan LINE and HOLD: outside by the table, own keys by reference, a sane lane', () => {
    const rand = rng(250250);
    const bad: Bad = [];
    let redrawn = 0, widened = 0;
    for (let c = 0; c < 520; c++) {
      const lane = genLane(rand), other = genLane(rand);
      let F = pickEdge(rand, lane), T = pickEdge(rand, lane);
      if (T < F) [F, T] = [T, F];
      if (T - F < 0.03) T = Math.min(END, r3(F + 0.03 + rand() * 8));
      if (T - F < 0.03) F = r3(T - 1);
      const inc = randomIncoming(rand, F, T, other);
      const before = JSON.stringify(lane.keys);
      const w = writeSpan(lane, inc, F, T, END);
      check(bad, JSON.stringify(lane.keys) === before, () => `case ${c}: nothing mutated`);
      const what = `case ${c} write [${F}, ${T}]`;
      expectSane(bad, lane, w, inc, what, true);
      expectOutside(bad, lane, w, rand, what);
      check(bad, w.edgeError <= 1e-4, () => `${what}: edgeError ${w.edgeError}`);
      check(bad, w.changed === !playsSame(lane.keys, w.keys, lane.smooth), () => `${what}: changed`);
      if (w.from < F || w.to > T) widened++;
      redrawn += w.redrawn;
      for (const fill of ['line', 'hold'] as const) {
        const f = fillSpan(lane, F, T, fill, END);
        check(bad, JSON.stringify(lane.keys) === before, () => `case ${c} fill: nothing mutated`);
        const fw = `case ${c} fill ${fill} [${F}, ${T}]`;
        expectSane(bad, lane, f, [], fw, false);
        // HOLD gives the exit unit's arriving key the held value: its ramp to the unit's leaving key is the fill's
        const u = cutUnitAt(lane.keys, f.to);
        expectOutside(bad, lane, f, rand, fw, fill === 'hold' && u && u.first === f.to ? u.last : f.to);
      }
    }
    expect(bad).toEqual([]);
    // (the corpus reaches the cases it is meant to: widened edges and re-drawn eases)
    expect(widened).toBeGreaterThan(40);
    expect(redrawn).toBeGreaterThan(5);
  }, 120_000);

  it('readSpan: a clip that plays the lane inside, its first key within a unit of `from`, its last within a unit of `to`', () => {
    const rand = rng(77);
    const bad: Bad = [];
    let read = 0;
    for (let c = 0; c < 520; c++) {
      const lane = genLane(rand);
      let F = pickEdge(rand, lane), T = pickEdge(rand, lane);
      if (T < F) [F, T] = [T, F];
      const clip = readSpan(lane, F, T);
      if (!clip) continue;
      read++;
      const ks = clip.keys, what = `case ${c} read [${F}, ${T}]`;
      check(bad, ks[0][0] >= clip.from - 1e-9 && ks[0][0] < clip.from + MIN_SPAN_BEATS, () => `${what}: first key ${ks[0][0]}`);
      check(bad, ks[ks.length - 1][0] <= clip.to + 1e-9 && ks[ks.length - 1][0] > clip.to - MIN_SPAN_BEATS, () => `${what}: last key ${ks[ks.length - 1][0]}`);
      for (let i = 1; i < ks.length; i++) check(bad, ks[i][0] >= ks[i - 1][0], () => `${what}: sorted`);
      for (let i = 0; i < ks.length - 1; i++) check(bad, typeof ks[i][2] === 'string', () => `${what}: key ${i} spelled`);
      const a = ks[0][0], b = ks[ks.length - 1][0];
      // (edgeError is measured at every 1e-3 beat: so is this)
      for (let s = 1; s <= 300; s++) {
        const x = Math.min(b, r3(a + ((b - a) * s) / 300));
        if (x <= a) continue;                                           // (the first key may be a cut's leaving side)
        const d = Math.abs(sampleKeys(ks, x, false) - sampleKeys(lane.keys as KfPoint[], x, lane.smooth));
        check(bad, d <= clip.edgeError + 1e-12, () => `${what} at ${x}: ${d} over ${clip.edgeError}`);
      }
    }
    expect(bad).toEqual([]);
    expect(read).toBeGreaterThan(300);
  });
});

describe('the pinned probes', () => {
  const maxOff = (a: readonly KfPoint[], b: readonly KfPoint[], smooth: boolean, lo: number, hi: number, step = 0.001) => {
    let w = 0;
    for (let x = lo; x <= hi + 1e-9; x += step) w = Math.max(w, Math.abs(sampleKeys(a as KfPoint[], x, smooth) - sampleKeys(b as KfPoint[], x, smooth)));
    return w;
  };

  it('REPLACE [8, 16] over a straight segment crossing both edges: outside within 1e-12 (blendKeys gave 3.1e-4), the outer keys by reference', () => {
    const lane: SpanLane = { keys: [[0, 0.1, 'linear'], [13, 0.9, 'linear'], [29, 0.2]], smooth: false };
    const w = writeSpan(lane, [[8, 0.5, 'linear'], [16, 0.5]], 8, 16, 40);
    expect([w.from, w.to]).toEqual([8, 16]);
    expect(maxOff(lane.keys, w.keys, false, 0, 7.999)).toBeLessThanOrEqual(1e-12);
    expect(maxOff(lane.keys, w.keys, false, 16.001, 29)).toBeLessThanOrEqual(1e-12);
    expect(w.keys[0]).toBe(lane.keys[0]);
    expect(w.keys[w.keys.length - 1]).toBe(lane.keys[2]);
    // the edge values are the exact lerp, never rounded
    expect(w.keys.find((k) => k[0] === 16 && k[1] !== 0.5)![1]).toBe(sampleKeys(lane.keys as KfPoint[], 16, false));
  });

  it('a 0.001 cut 7.999 → 8 on F = 8: the write widens over it and makes ONE jump', () => {
    const lane: SpanLane = { keys: [[0, 0.2, 'linear'], [7.999, 0.2, 'linear'], [8, 0.9, 'linear'], [12, 0.9, 'linear'], [20, 0.4]], smooth: false };
    const w = writeSpan(lane, [[8, 0.5, 'linear'], [16, 0.5]], 8, 16, 40);
    expect(w.from).toBe(7.999);
    expect(w.keys.filter((k) => k[0] > 7.9 && k[0] < 8.1).map((k) => [k[0], k[1]])).toEqual([[7.999, 0.2], [8, 0.5]]);
    expect(w.keys.some((k) => k[1] === 0.9 && k[0] < 12)).toBe(false);
  });

  it('readSpan of a mode-less smooth lane plays the lane, bit for bit', () => {
    const lane: SpanLane = { keys: [[0, 0.1], [8, 0.9], [16, 0.2]], smooth: true };
    const c = readSpan(lane, 0, 16)!;
    expect(c.keys).toEqual([[0, 0.1, 'smooth'], [8, 0.9, 'smooth'], [16, 0.2]]);
    for (let x = 0; x <= 16; x += 0.013) expect(Object.is(sampleKeys(c.keys, x, false), sampleKeys(lane.keys as KfPoint[], x, true))).toBe(true);
    expect(spellKeys(lane)).toEqual(c.keys);
  });

  it('clipping 0..4 and 4..8 of a lane with a cut at 4: the first clip ends arriving, the next starts leaving — key-on-key and a thousandth apart', () => {
    const onBeat: SpanLane = { keys: [[0, 0, 'linear'], [4, 1, 'linear'], [4, 0.3, 'linear'], [8, 0.6]], smooth: false };
    expect(readSpan(onBeat, 0, 4)!.keys.at(-1)!.slice(0, 2)).toEqual([4, 1]);
    expect(readSpan(onBeat, 4, 8)!.keys[0].slice(0, 2)).toEqual([4, 0.3]);
    const apart: SpanLane = { keys: [[0, 0, 'linear'], [3.999, 1, 'linear'], [4, 0.3, 'linear'], [8, 0.6]], smooth: false };
    expect(readSpan(apart, 0, 4)!.keys.at(-1)!.slice(0, 2)).toEqual([3.999, 1]);
    expect(readSpan(apart, 4, 8)!.keys[0].slice(0, 2)).toEqual([4, 0.3]);
    const after: SpanLane = { keys: [[0, 0, 'linear'], [4, 1, 'linear'], [4.001, 0.3, 'linear'], [8, 0.6]], smooth: false };
    expect(readSpan(after, 0, 4)!.keys.at(-1)!.slice(0, 2)).toEqual([4, 1]);
    expect(readSpan(after, 4, 8)!.keys[0].slice(0, 2)).toEqual([4.001, 0.3]);
    // one unit touching both edges is no clip
    expect(readSpan(onBeat, 3.99, 4.005)).toBeNull();
  });

  it('an ease-in head, an ease-out tail and bends τ = ∓0.4 cut exactly (1e-12), each bend re-spelled with its τ\' in full digits', () => {
    // ease-in kept as the head of a write: its start key by reference
    const ein: SpanLane = { keys: [[0, 0, 'easein'], [10, 1, 'linear'], [20, 0]], smooth: false };
    let w = writeSpan(ein, [[6, 0.5, 'linear'], [14, 0.5]], 6, 14, 40);
    expect(w.keys[0]).toBe(ein.keys[0]);
    expect(maxOff(ein.keys, w.keys, false, 0, 5.999)).toBeLessThanOrEqual(1e-12);
    // ease-out kept as the tail
    const eout: SpanLane = { keys: [[0, 0, 'linear'], [10, 0.2, 'easeout'], [20, 1]], smooth: false };
    w = writeSpan(eout, [[4, 0.5, 'linear'], [14, 0.5]], 4, 14, 40);
    expect(w.keys.find((k) => k[0] === 14 && k[2] === 'easeout')).toBeTruthy();
    expect(maxOff(eout.keys, w.keys, false, 14.001, 20)).toBeLessThanOrEqual(1e-12);
    // bend τ = −0.4 as a head: τ' = τa²/((1+τ)−τa²), a = 0.6 kept
    const bneg: SpanLane = { keys: [[0, 0, 'bend:-0.4'], [10, 1, 'linear'], [20, 0]], smooth: false };
    w = writeSpan(bneg, [[6, 0.5, 'linear'], [14, 0.5]], 6, 14, 40);
    const a = 0.6, tn = -0.4;
    expect(w.keys[0]).toEqual([0, 0, `bend:${(tn * a * a) / ((1 + tn) - tn * a * a)}`]);
    expect(w.keys[0][2]!.length).toBeGreaterThan('bend:-0.194'.length);
    expect(maxOff(bneg.keys, w.keys, false, 0, 5.999)).toBeLessThanOrEqual(1e-12);
    // bend τ = +0.4 as a tail: τ' = τ(1−a)²/((1−τ)+τ(1−a)²), a = 0.4 cut away
    const bpos: SpanLane = { keys: [[0, 0, 'linear'], [10, 0.1, 'bend:0.4'], [20, 1]], smooth: false };
    w = writeSpan(bpos, [[2, 0.5, 'linear'], [14, 0.5]], 2, 14, 40);
    const c = 0.6 * 0.6, tp = 0.4;
    expect(w.keys.find((k) => k[0] === 14 && k[1] !== 0.5)![2]).toBe(`bend:${(tp * c) / ((1 - tp) + tp * c)}`);
    expect(maxOff(bpos.keys, w.keys, false, 14.001, 20)).toBeLessThanOrEqual(1e-12);
    expect(w.redrawn).toBe(0);
  });

  it('an EASE cut at 0.3 / 0.7 of it reads as ONE ease key per slice — head, tail and middle exact (edgeError 0, plays within 1e-12), the digits full (0.26.0)', () => {
    const lane: SpanLane = { keys: [[0, 0, 'ease:2,0.5'], [10, 1, 'linear'], [20, 0]], smooth: false };
    const isEase = (m: unknown) => typeof m === 'string' && easeSlopes(m) !== null;
    // the head [0, 3]: k0 re-spelled with the head slopes, the value at 3 the exact sample
    const head = readSpan(lane, 0, 3)!;
    expect(head.edgeError).toBe(0);
    expect(head.keys).toHaveLength(2);
    expect(head.keys[0].slice(0, 2)).toEqual([0, 0]);
    expect(isEase(head.keys[0][2])).toBe(true);
    expect(head.keys[0][2]).toBe(easeString(...easeHeadSlopes(2, 0.5, 0.3)!));
    expect(maxOff(lane.keys, head.keys, false, 0, 3)).toBeLessThanOrEqual(1e-12);
    // the tail [7, 10]: one ease key at 7 with the tail slopes, then the key at 10 by its own beat and value
    const tail = readSpan(lane, 7, 10)!;
    expect(tail.edgeError).toBe(0);
    expect(tail.keys.slice(0, 2).map((k) => k[0])).toEqual([7, 10]);
    expect(tail.keys[0][1]).toBe(sampleKeys(lane.keys as KfPoint[], 7, false));
    expect(tail.keys[0][2]).toBe(easeString(...easeTailSlopes(2, 0.5, 0.7)!));
    expect(maxOff(lane.keys, tail.keys, false, 7, 10)).toBeLessThanOrEqual(1e-12);
    // the middle [3, 7]: its tail's head — one key, exact
    const mid = readSpan(lane, 3, 7)!;
    expect(mid.edgeError).toBe(0);
    expect(mid.keys).toHaveLength(2);
    expect(isEase(mid.keys[0][2])).toBe(true);
    expect(mid.keys[0][2]!.length).toBeGreaterThan('ease:1.234,0.567'.length);       // full digits, never 3 decimals
    expect(maxOff(lane.keys, mid.keys, false, 3, 7)).toBeLessThanOrEqual(1e-12);
    // and a write over [3, 7] keeps both outside parts exactly through the same slices
    const w = writeSpan(lane, [[3, 0.5, 'linear'], [7, 0.5]], 3, 7, 40);
    expect(w.redrawn).toBe(0);
    expect(w.edgeError).toBe(0);
    expect(maxOff(lane.keys, w.keys, false, 0, 2.999)).toBeLessThanOrEqual(1e-12);
    expect(maxOff(lane.keys, w.keys, false, 7.001, 20)).toBeLessThanOrEqual(1e-12);
    expect(w.keys[0].slice(0, 2)).toEqual([0, 0]);
    expect(isEase(w.keys[0][2])).toBe(true);
  });

  it('a slice of an ease near the (3,3) corner leaves the box: re-drawn within 1e-4 at every 1e-3 beat, as a smooth is today (0.26.0)', () => {
    const lane: SpanLane = { keys: [[0, 0, 'ease:3,3'], [10, 1, 'linear'], [20, 0]], smooth: false };
    expect(easeHeadSlopes(3, 3, 0.6)).toBeNull();                                       // (3.571, 0.143): steeper than 3
    const head = readSpan(lane, 0, 6)!;
    expect(head.edgeError).toBeGreaterThan(0);
    expect(head.edgeError).toBeLessThanOrEqual(1e-4);
    expect(head.keys.length).toBeGreaterThan(2);
    expect(maxOff(lane.keys, head.keys, false, 0, 6)).toBeLessThanOrEqual(1e-4);
    const w = writeSpan(lane, [[6, 0.5, 'linear'], [14, 0.5]], 6, 14, 40);
    expect(w.redrawn).toBe(1);
    expect(maxOff(lane.keys, w.keys, false, 0, 5.999)).toBeLessThanOrEqual(1e-4);
    // the halves at a = 0.5 are exactly (3,0) / (0,3) — spelled ease:, an ease of kind ease, never the names
    const half = readSpan(lane, 0, 5)!;
    expect(half.edgeError).toBe(0);
    expect(half.keys[0][2]).toBe('ease:3,0');
    expect(readSpan(lane, 5, 10)!.keys[0][2]).toBe('ease:0,3');
  });

  it('playsSame tells two eases apart by their clamped slopes, and calls two spellings of one pair the same (0.26.0)', () => {
    const at = (m: string): KfPoint[] => [[0, 0, m], [4, 1]];
    expect(playsSame(at('ease:1,2'), at('ease:1,2.5'), false)).toBe(false);
    expect(playsSame(at('ease:1,2'), at('ease:1.5,2'), false)).toBe(false);
    expect(playsSame(at('ease:1,2'), at('ease:1.0,2'), false)).toBe(true);
    expect(playsSame(at('ease:7,-2'), at('ease:3,0'), false)).toBe(true);
    expect(playsSame(at('ease:1,1'), at('linear'), false)).toBe(false);                 // (kind ease is not kind linear)
    expect(playsSame(at('ease:1,'), at('linear'), false)).toBe(true);                   // (a malformed ease plays straight)
    expect(playsSame(at('ease:2,0.5'), at('bend:0.5'), false)).toBe(false);
  });

  it('short slices: a smooth 1-beat or ¼-beat segment cut 0.05 or 0.09 beat from a key widens onto it — outside bit for bit, where one re-drawn segment missed by up to 1.25e-2', () => {
    const one: SpanLane = { keys: [[0, 0.2], [8, 0.2], [9, 1], [10, 0.2], [20, 0.5]], smooth: true };
    let w = writeSpan(one, [[9.05, 0.5, 'linear'], [15, 0.5]], 9.05, 15, 40);
    expect(w.from).toBe(9);
    expect(maxOff(one.keys, w.keys, true, 0, 8.999)).toBe(0);
    w = writeSpan(one, [[2, 0.5, 'linear'], [9.91, 0.5]], 2, 9.91, 40);
    expect(w.to).toBe(10);
    expect(maxOff(one.keys, w.keys, true, 10.001, 20)).toBe(0);
    const quarter: SpanLane = { keys: [[8, 0], [8.25, 1], [8.5, 0], [8.75, 1], [9, 0]], smooth: true };
    w = writeSpan(quarter, [[8.3, 0.5, 'linear'], [8.41, 0.5]], 8.3, 8.41, 40);
    expect([w.from, w.to]).toEqual([8.25, 8.5]);
    expect(maxOff(quarter.keys, w.keys, true, 0, 8.249)).toBe(0);
    expect(maxOff(quarter.keys, w.keys, true, 8.501, 9)).toBe(0);
    expect(widenedEdges(quarter, 8.3, 8.41, 40)).toEqual({ from: 8.25, to: 8.5 });
    // a long outside part is re-drawn instead, within 1e-4 at every 1e-3 beat
    w = writeSpan(one, [[8.6, 0.5, 'linear'], [20, 0.5]], 8.6, 20, 40);
    expect(w.from).toBe(8.6);
    expect(w.redrawn).toBe(1);
    expect(w.edgeError).toBeLessThanOrEqual(1e-4);
    expect(maxOff(one.keys, w.keys, true, 8, 8.599)).toBeLessThanOrEqual(1e-4);
  });

  it('a key on the edge keeps the segment before it bit for bit: the value arriving is the key\'s own, never the lerp an ulp off it', () => {
    const lane: SpanLane = { keys: [[0, 0.035, 'linear'], [8, 0.286, 'linear'], [16, 0.9]], smooth: false };
    expect(0.035 + (0.286 - 0.035)).not.toBe(0.286);                 // (what sampleKeys lands on at the key)
    expect(laneArriving(lane, 8)).toBe(0.286);
    const w = writeSpan(lane, [[8.5, 0.6, 'linear'], [12, 0.6]], 8, 12, 40);
    for (let x = 0; x < 8; x += 0.0173) expect(Object.is(sampleKeys(w.keys, x, false), sampleKeys(lane.keys as KfPoint[], x, false))).toBe(true);
    expect(w.keys.slice(0, 2).map((k) => k.slice(0, 2))).toEqual([[0, 0.035], [8, 0.286]]);
    // after a STEPPED segment the value arriving is the one held
    expect(laneArriving({ keys: [[0, 0.2, 'stepped'], [8, 0.9]], smooth: true }, 8)).toBe(0.2);
    expect(laneLeaving({ keys: [[0, 0.2, 'stepped'], [8, 0.9], [8, 0.4, 'linear'], [9, 1]], smooth: true }, 8)).toBe(0.4);
  });

  it('a keyless component lane (constant 0.3) plays 0.3 before and after; flat incoming at 0.3 leaves it untouched', () => {
    const lane: SpanLane = { keys: [], smooth: true, constant: 0.3 };
    const w = writeSpan(lane, [[8, 0.7, 'linear'], [16, 0.5]], 8, 16, 40);
    expect(w.changed).toBe(true);
    for (const x of [0, 4, 7.999, 16.001, 20, 40]) expect(sampleKeys(w.keys, x, true)).toBe(0.3);
    expect(sampleKeys(w.keys, 8.001, true)).toBeCloseTo(0.7, 3);
    const flat = writeSpan(lane, [[8, 0.3, 'linear'], [16, 0.3]], 8, 16, 40);
    expect(flat.changed).toBe(false);
    expect(flat.keys).toEqual([]);
    expect(laneArriving(lane, 5)).toBe(0.3);
    expect(laneLeaving(lane, 5)).toBe(0.3);
  });

  it('a lane whose last key is before F goes back to its held value after T', () => {
    const lane: SpanLane = { keys: [[0, 0.2, 'linear'], [4, 0.7]], smooth: false };
    const w = writeSpan(lane, [[8, 0.1, 'linear'], [12, 0.9]], 8, 12, 40);
    expect(sampleKeys(w.keys, 7.9, false)).toBe(0.7);
    expect(sampleKeys(w.keys, 12.001, false)).toBe(0.7);
    expect(sampleKeys(w.keys, 30, false)).toBe(0.7);
    expect(w.keys[1]).toBe(lane.keys[1]);
  });

  it('a key sitting ON T′ is kept by reference and merges with an incoming last key of its value', () => {
    const lane: SpanLane = { keys: [[0, 0.2, 'linear'], [8, 0.4, 'linear'], [16, 0.6, 'linear'], [24, 0.1]], smooth: false };
    const w = writeSpan(lane, [[8, 0.4, 'linear'], [12, 0.9, 'linear'], [16, 0.6]], 8, 16, 40);
    expect(w.keys.filter((k) => k[0] === 16)).toHaveLength(1);
    expect(w.keys.find((k) => k[0] === 16)).toBe(lane.keys[2]);
    expect(w.keys.filter((k) => k[0] === 8)).toHaveLength(1);
    expect(w.keys[0]).toBe(lane.keys[0]);
  });

  it('LINK: unionEdges widens every component the way any one of them needs', () => {
    const x: SpanLane = { keys: [[0, 0, 'linear'], [7.999, 0.2, 'linear'], [8, 0.9, 'linear'], [20, 0.1]], smooth: false };
    const y: SpanLane = { keys: [[0, 0.5, 'linear'], [20, 0.5]], smooth: false };
    const e = unionEdges([x, y], 8, 16, 40);
    expect(e).toEqual({ from: 7.999, to: 16 });
    const wy = writeSpan(y, [[8, 0.3, 'linear'], [16, 0.3]], 8, 16, 40, { edges: e });
    expect(wy.keys.some((k) => k[0] === 7.999)).toBe(true);
  });
});

describe('a write over less than a cut unit with nothing to write is no write', () => {
  // (a REPEAT TO FILL whose copies do not fit asked writeSpan for [at, at] with no keys: a head and a tail went in at
  // `at`, and a smooth segment crossing it was re-drawn on both sides — the lane changed although nothing was pasted)
  const flat = (keys: readonly KfPoint[]) => JSON.stringify(keys);

  it('writeSpan(lane, [], 20, 20, 64) leaves a straight lane and a smooth lane as they were: nothing changed, every key by reference', () => {
    for (const lane of [
      { keys: [[0, 0.1, 'linear'], [40, 0.9, 'linear'], [80, 0.2]], smooth: false },
      { keys: [[0, 0.1, 'smooth'], [40, 0.9, 'smooth'], [80, 0.2]], smooth: true },
      { keys: [[0, 0.1], [40, 0.9], [80, 0.2]], smooth: true },
    ] as SpanLane[]) {
      const before = flat(lane.keys);
      const w = writeSpan(lane, [], 20, 20, 64);
      expect(w.changed, before).toBe(false);
      expect(w.keys).not.toBe(lane.keys);                           // (a new array, as every SpanWrite)
      expect(w.keys).toHaveLength(lane.keys.length);
      w.keys.forEach((k, i) => expect(k, `${before} key ${i}`).toBe(lane.keys[i]));
      expect(w.written).toEqual([]);
      expect(w.redrawn).toBe(0);
      expect(w.edgeError).toBe(0);
      expect(flat(lane.keys)).toBe(before);
    }
  });

  it('a stretch that widens only over a cut unit (under 0.02 beat) with nothing to write changes nothing; one of 0.02 beat still writes its edges', () => {
    const lane: SpanLane = { keys: [[0, 0.1, 'linear'], [19.999, 0.4, 'linear'], [20, 0.8, 'linear'], [40, 0.2]], smooth: false };
    const w = writeSpan(lane, [], 20, 20.005, 64);
    expect(w.to - w.from).toBeLessThan(MIN_SPAN_BEATS);
    expect(w.changed).toBe(false);
    w.keys.forEach((k, i) => expect(k).toBe(lane.keys[i]));
    // (the rule is only for a stretch too short to write: a real one with nothing in it is still a REPLACE)
    const straight: SpanLane = { keys: [[0, 0.1, 'linear'], [40, 0.9]], smooth: false };
    const w2 = writeSpan(straight, [], 20, 20.02, 64);
    expect(w2.changed).toBe(true);
    expect(w2.keys.map((k) => k[0])).toEqual([0, 20, 20.02, 40]);
  });

  it('incoming keys that survive still go in, however short the stretch', () => {
    const lane: SpanLane = { keys: [[0, 0.1, 'linear'], [40, 0.9]], smooth: false };
    const w = writeSpan(lane, [[20, 0.3, 'linear'], [20.01, 0.3]], 20, 20.01, 64);
    expect(w.changed).toBe(true);
    expect(w.written.length).toBeGreaterThan(0);
  });
});

describe('fillSpan: CLEAR and FREEZE keep the section\'s edge cuts verbatim', () => {
  const lane: SpanLane = {
    keys: [[50, 0.1, 'linear'], [54.399, 0.2, 'linear'], [54.4, 0.8, 'smooth'], [60, 0.3, 'easein'], [66, 0.9, 'linear'], [70.4, 0.4, 'linear'], [70.401, 0.6, 'linear'], [80, 0.2]],
    smooth: false,
  };

  it('FREEZE (HOLD) [54.4, 70.4] holds the section\'s own first value; both cuts keep their beats, the leaving values their keys; outside bit for bit', () => {
    const w = fillSpan(lane, 54.4, 70.4, 'hold', 100);
    expect([w.from, w.to]).toEqual([54.4, 70.4]);
    const ks = w.keys;
    expect(ks).toContain(lane.keys[1]);                              // 54.399, by reference
    expect(ks).toContain(lane.keys[6]);                              // 70.401, by reference
    expect(ks.find((k) => k[0] === 54.4)!.slice(0, 2)).toEqual([54.4, 0.8]);
    expect(ks.find((k) => k[0] === 70.4)!.slice(0, 2)).toEqual([70.4, 0.8]);   // the arriving key takes the held value
    expect(ks.map((k) => k[0])).toEqual([50, 54.399, 54.4, 70.4, 70.401, 80]);
    for (let x = 54.4; x <= 70.4; x += 0.1) expect(sampleKeys(ks, x, false)).toBe(0.8);
    for (let x = 0; x < 54.4; x += 0.0137) expect(Object.is(sampleKeys(ks, x, false), sampleKeys(lane.keys as KfPoint[], x, false))).toBe(true);
    for (let x = 70.401; x < 100; x += 0.0137) expect(Object.is(sampleKeys(ks, x, false), sampleKeys(lane.keys as KfPoint[], x, false))).toBe(true);
  });

  it('CLEAR (LINE) runs straight from the section\'s first value to the value arriving at its end: no new cut', () => {
    const w = fillSpan(lane, 54.4, 70.4, 'line', 100);
    expect(w.keys.map((k) => [k[0], k[1]])).toEqual([[50, 0.1], [54.399, 0.2], [54.4, 0.8], [70.4, 0.4], [70.401, 0.6], [80, 0.2]]);
    expect(w.keys[3]).toBe(lane.keys[5]);                            // the arriving key itself ends the line
    const units = (ks: readonly KfPoint[]) => ks.filter((k, i) => i && k[0] - ks[i - 1][0] < CUT_UNIT_BEATS).length;
    expect(units(w.keys)).toBe(units(lane.keys));
    expect(sampleKeys(w.keys, 62.4, false)).toBeCloseTo(0.6, 12);
  });

  it('a keyless lane is untouched; a fill inside one unit is nothing to fill', () => {
    expect(fillSpan({ keys: [], smooth: true, constant: 0.4 }, 0, 8, 'hold', 40).changed).toBe(false);
    expect(fillSpan(lane, 54.399, 54.4, 'hold', 100).changed).toBe(false);
  });
});

describe('musicalSpan: the span a selection stands for', () => {
  const grid = (b: number) => Math.abs(b * 2 - Math.round(b * 2)) < 1e-9;
  it('both cut styles at both ends of a 2-bar move give 64..72 on the grid, the leaving / arriving keys without it', () => {
    const early: KfPoint[] = [[60, 0.1, 'linear'], [63.999, 0.1, 'linear'], [64, 0.9, 'linear'], [68, 0.5, 'linear'], [71.999, 0.4, 'linear'], [72, 0.1, 'linear'], [80, 0]];
    const late: KfPoint[] = [[60, 0.1, 'linear'], [64, 0.1, 'linear'], [64.001, 0.9, 'linear'], [68, 0.5, 'linear'], [72, 0.4, 'linear'], [72.001, 0.1, 'linear'], [80, 0]];
    expect(musicalSpan([{ keys: early, i0: 1, i1: 5 }], grid)).toEqual({ from: 64, to: 72 });
    expect(musicalSpan([{ keys: late, i0: 1, i1: 5 }], grid)).toEqual({ from: 64, to: 72 });
    expect(musicalSpan([{ keys: early, i0: 1, i1: 5 }])).toEqual({ from: 64, to: 71.999 });
    expect(musicalSpan([{ keys: late, i0: 1, i1: 5 }])).toEqual({ from: 64.001, to: 72 });
    // a marquee that caught only one key of each cut reads the same
    expect(musicalSpan([{ keys: early, i0: 2, i1: 4 }], grid)).toEqual({ from: 64, to: 72 });
    // over lanes: the earliest start and the latest end
    expect(musicalSpan([{ keys: early, i0: 3, i1: 3 }, { keys: late, i0: 1, i1: 2 }], grid)).toEqual({ from: 64, to: 68 });
    expect(musicalSpan([])).toBeNull();
    expect(unitOfKey(early, 1)).toEqual({ i0: 1, i1: 2, first: 63.999, last: 64 });
    expect(unitOfKey(early, 3)).toBeNull();
  });
});

describe('placing and tiling clips', () => {
  const clip = (keys: KfPoint[], from: number, to: number): SpanClip => ({ from, to, keys, edgeError: 0 });

  it('a 1/32 strobe tiled 7 times keeps its 33 keys in every copy, on the grid', () => {
    const strobe: KfPoint[] = [];
    for (let i = 0; i <= 32; i++) strobe.push([r3(32 + i / 32), i % 2 ? 1 : 0, 'stepped']);
    const t = tileClip(clip(strobe, 32, 33), 65.337, 65.337 + 7, 'cycle');
    expect(t.copies).toBe(7);
    expect(t.to).toBe(72.337);
    for (let c = 0; c < 7; c++) {
      const s = r3(65.337 + c);
      expect(t.keys.filter((k) => k[0] >= s - 1e-9 && k[0] <= r3(s + 1) + 1e-9)).toHaveLength(33);
    }
    expect(t.keys.every((k) => onGrid(k[0]))).toBe(true);
    // the seams: last key of one copy and first of the next are one key (equal values)
    expect(t.keys).toHaveLength(7 * 33 - 6);
  });

  it('a 0.001 cut survives an offset of 1/3 beat — the offset is rounded once', () => {
    const c = clip([[0, 0.2, 'linear'], [2, 0.2, 'linear'], [2.001, 0.9, 'linear'], [4, 0.9]], 0, 4);
    const ks = placeClip(c, 1 / 3);
    expect(ks.map((k) => k[0])).toEqual([0.333, 2.333, 2.334, 4.333]);
    expect(c.keys[1][0]).toBe(2);                                    // (new arrays: the clip is untouched)
  });

  it('PING-PONG: seams continuous, a bend mirrored in full digits (bend:0.12345678 → bend:-0.12345678)', () => {
    const c = clip([[0, 0, 'bend:0.12345678'], [4, 1]], 0, 4);
    expect(reverseClip(c).keys).toEqual([[0, 1, 'bend:-0.12345678'], [4, 0]]);
    const t = tileClip(c, 0, 12, 'pingpong');
    expect(t.keys.map((k) => [k[0], k[1], k[2]])).toEqual([[0, 0, 'bend:0.12345678'], [4, 1, 'bend:-0.12345678'], [8, 0, 'bend:0.12345678'], [12, 1, undefined]]);
    for (const s of [4, 8]) expect(Math.abs(sampleKeys(t.keys, s - 1e-6, false) - sampleKeys(t.keys, s + 1e-6, false))).toBeLessThan(1e-5);
    // a STEPPED body (hold then jump) reversed is a jump then a hold
    const st = reverseClip(clip([[0, 0.2, 'stepped'], [4, 0.8]], 0, 4));
    expect(st.keys).toEqual([[0, 0.8, 'linear'], [0, 0.2, 'linear'], [4, 0.2]]);
  });

  it('PING-PONG: an ease mirrored swaps its slopes in full digits (ease:0.5,2 → ease:2,0.5), and spellKeys keeps every digit (0.26.0)', () => {
    const c = clip([[0, 0, 'ease:0.5,2'], [4, 1]], 0, 4);
    expect(reverseClip(c).keys).toEqual([[0, 1, 'ease:2,0.5'], [4, 0]]);
    const t = tileClip(c, 0, 12, 'pingpong');
    expect(t.keys.map((k) => [k[0], k[1], k[2]])).toEqual([[0, 0, 'ease:0.5,2'], [4, 1, 'ease:2,0.5'], [8, 0, 'ease:0.5,2'], [12, 1, undefined]]);
    for (const s of [4, 8]) expect(Math.abs(sampleKeys(t.keys, s - 1e-6, false) - sampleKeys(t.keys, s + 1e-6, false))).toBeLessThan(1e-5);
    // the mirror plays the clip backwards in time: R(b) = orig(4 − b), because 1 − P(1 − u) = P_mirror(u)
    const orig: KfPoint[] = [[0, 0, 'ease:1.2345678,0.5'], [4, 1]];
    const r = reverseClip(clip(orig, 0, 4));
    expect(r.keys[0][2]).toBe('ease:0.5,1.2345678');
    for (let u = 0; u <= 1; u += 1 / 64) expect(Math.abs(sampleKeys(r.keys, 4 * u, false) - sampleKeys(orig, 4 * (1 - u), false))).toBeLessThanOrEqual(2e-15);
    // a named point spelled as an ease mirrors as an ease; the named modes as themselves
    expect(reverseClip(clip([[0, 0, 'ease:0,3'], [4, 1]], 0, 4)).keys[0][2]).toBe('ease:3,0');
    expect(reverseClip(clip([[0, 0, 'smooth'], [4, 1]], 0, 4)).keys[0][2]).toBe('smooth');
    expect(reverseClip(clip([[0, 0, 'easein'], [4, 1]], 0, 4)).keys[0][2]).toBe('easeout');
    // spellKeys: an ease is its own string, every digit; a mode-less key the lane's default; the last key raw
    expect(spellKeys({ keys: [[0, 0, 'ease:1.2345678,0.5'], [2, 0.5], [4, 1, 'ease:7,-2'], [6, 0.2, 'ease:1,']], smooth: true })).toEqual([[0, 0, 'ease:1.2345678,0.5'], [2, 0.5, 'smooth'], [4, 1, 'ease:7,-2'], [6, 0.2, 'ease:1,']]);
    expect(spellKeys({ keys: [[0, 0, 'ease:1,'], [4, 1]], smooth: true })).toEqual([[0, 0, 'linear'], [4, 1]]);
  });

  it('CLIMB: on the grid, exact where a copy stays inside 0..1, within 1e-4 where it reaches 1', () => {
    const c = clip([[0, 0.1, 'smooth'], [4, 0.45]], 0, 4);
    const t = tileClip(c, 0, 16, 'climb');
    expect(t.copies).toBe(4);
    expect(t.keys.every((k) => onGrid(k[0]) && k[1] >= 0 && k[1] <= 1)).toBe(true);
    const rise = 0.45 - 0.1;
    const ideal = (x: number) => { const n = Math.min(3, Math.floor(x / 4)); return Math.min(1, sampleKeys(c.keys, x - 4 * n, false) + n * rise); };
    for (let x = 0; x < 8; x += 0.001) expect(Math.abs(sampleKeys(t.keys, x, false) - ideal(x))).toBeLessThanOrEqual(1e-12);
    let worst = 0;
    for (let x = 8; x <= 16; x += 0.001) worst = Math.max(worst, Math.abs(sampleKeys(t.keys, x, false) - ideal(x)));
    expect(worst).toBeLessThanOrEqual(1e-4);
    expect(t.edgeError).toBeLessThanOrEqual(1e-4);
    expect(t.edgeError).toBeGreaterThan(0);
  });

  it('WHOLE stops at the last whole copy; a remainder under minTail is not written and `to` says where it stopped', () => {
    const c = clip([[0, 0, 'linear'], [2, 1, 'linear'], [4, 0]], 0, 4);
    expect(tileClip(c, 0, 10, 'cycle', { whole: true })).toMatchObject({ copies: 2, to: 8 });
    expect(tileClip(c, 0, 8.5, 'cycle', { minTail: 1 })).toMatchObject({ copies: 2, to: 8 });
    const cut = tileClip(c, 0, 9.5, 'cycle', { minTail: 1 });
    expect(cut).toMatchObject({ copies: 3, to: 9.5 });
    expect(cut.keys.at(-1)!.slice(0, 2)).toEqual([9.5, 0.75]);
  });

  it('explicit starts phase the copies (bar lines across an anchor), each cut where the next begins', () => {
    const c = clip([[0, 0, 'linear'], [2, 1, 'linear'], [4, 0]], 0, 4);
    const t = tileClip(c, 0, 12, 'cycle', { starts: [0, 3.9, 8.2] });
    expect(t.copies).toBe(3);
    expect(t.keys.filter((k) => k[1] === 0 && k[0] > 0).map((k) => k[0])).toContain(3.9);
    expect(t.keys.some((k) => k[0] === 8.2 && k[1] === 0)).toBe(true);
    expect(t.keys.some((k) => k[0] === 4)).toBe(false);              // copy 0 cut at 3.9
  });

  it('seams never stack more than two keys on one beat', () => {
    const c = clip([[0, 0.5, 'linear'], [0, 1, 'linear'], [2, 0.3, 'linear'], [4, 0.2]], 0, 4);
    const t = tileClip(c, 0, 12, 'cycle');
    for (let i = 2; i < t.keys.length; i++) expect(t.keys[i][0] === t.keys[i - 1][0] && t.keys[i][0] === t.keys[i - 2][0]).toBe(false);
    expect(t.keys.filter((k) => k[0] === 4).map((k) => k[1])).toEqual([0.2, 1]);
  });

  it('cutRun ends on a unit\'s arriving key, or slices the segment `at` falls in', () => {
    const ks: KfPoint[] = [[0, 0, 'linear'], [4, 1, 'linear'], [4.001, 0.2, 'linear'], [8, 0.6]];
    expect(cutRun(ks, 4.0005).keys.map((k) => k[0])).toEqual([0, 4]);
    expect(cutRun(ks, 6).keys.map((k) => [k[0], k[1]])).toEqual([[0, 0], [4, 1], [4.001, 0.2], [6, 0.2 + (0.6 - 0.2) * ((6 - 4.001) / (8 - 4.001))]]);
    expect(clipOfKeys(ks, 4, 8)!.keys[0][0]).toBe(4.001);
  });
});

describe('mergeRuns: a run replaces what is under it, never what is between runs', () => {
  it('lane keys strictly inside a run go; a key exactly 0.05 away stays (as mergeIncoming); keys between runs stay; runs never erase each other', () => {
    const lane: KfPoint[] = [[0, 0.1], [9.95, 0.2], [9.97, 0.3], [11, 0.4], [12.03, 0.5], [12.05, 0.6], [16, 0.7], [20.02, 0.8], [30, 0.9]];
    const runs: KfPoint[][] = [[[10, 1, 'linear'], [10.001, 0, 'linear'], [12, 1, 'linear']], [[20, 0.5, 'linear']]];
    const out = mergeRuns(lane, runs);
    expect(out.map((k) => k[0])).toEqual([0, 9.95, 10, 10.001, 12, 12.05, 16, 20, 30]);
    // a one-key run behaves exactly as mergeIncoming, boundary included
    const one: KfPoint[] = [[20, 0.5, 'linear']];
    expect(mergeRuns(lane, [one])).toEqual(mergeIncoming(lane, one));
    expect(mergeRuns(lane, [])).toEqual(lane);
  });
});

describe('performance', () => {
  it('writeSpan on a 200k-key lane: under 300 ms', () => {
    const keys: KfPoint[] = [];
    const modes = ['linear', 'smooth', 'easein', 'stepped', 'bend:0.3'];
    for (let i = 0; i < 200_000; i++) keys.push([r3(i * 0.05), r3((Math.sin(i / 37) + 1) / 2), modes[i % modes.length]]);
    const lane: SpanLane = { keys, smooth: true };
    const inc: KfPoint[] = [];
    for (let i = 0; i < 2000; i++) inc.push([r3(3000.013 + i * 0.25), r3((i % 7) / 7), 'linear']);
    const t0 = performance.now();
    const w = writeSpan(lane, inc, 3000.013, 3500.013, 10_000);
    const ms = performance.now() - t0;
    expect(w.changed).toBe(true);
    expect(w.keys[0]).toBe(keys[0]);
    expect(ms).toBeLessThan(300);
  });

  it('writeSpan on a 200k-key lane with ease: keys in the cycle: under 300 ms (0.26.0 — the parse is cached per string, the pair a fresh array)', () => {
    const keys: KfPoint[] = [];
    const modes = ['linear', 'ease:2,0.5', 'smooth', 'ease:0.3,1.9', 'easein', 'ease:1.2345678,0.5', 'stepped', 'bend:0.3', 'ease:3,3'];
    for (let i = 0; i < 200_000; i++) keys.push([r3(i * 0.05), r3((Math.sin(i / 37) + 1) / 2), modes[i % modes.length]]);
    const lane: SpanLane = { keys, smooth: true };
    const inc: KfPoint[] = [];
    for (let i = 0; i < 2000; i++) inc.push([r3(3000.013 + i * 0.25), r3((i % 7) / 7), i % 3 ? 'linear' : 'ease:1.5,0.5']);
    const t0 = performance.now();
    const w = writeSpan(lane, inc, 3000.013, 3500.013, 10_000);
    const ms = performance.now() - t0;
    expect(w.changed).toBe(true);
    expect(w.keys[0]).toBe(keys[0]);
    expect(w.written.some((k) => k[2] === 'ease:1.5,0.5')).toBe(true);
    expect(ms).toBeLessThan(300);
  });
});
