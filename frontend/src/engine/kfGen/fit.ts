/**
 * FIT & FILTER [0.25.0] — the pure engine behind the KEY dialog's 'Filter…': a stretch of one lane's keys, taken by
 * INDEX (its first selected key to its last), drawn again as fewer keys on real eases (FIT CURVE), thinned (THIN, the
 * THIN chip's walk) or fitted down to a key budget (DECIMATE — a span already within it left as it is). The error is
 * MEASURED against the lane as it plays, never claimed.
 *
 * What every result (FitResult) promises:
 *  - its keys replace lane.keys[i0..i1] inclusive. i0 / i1 are widened first to swallow the cut unit touching either
 *    end (§1.1, span.unitOfKey: keys closer than CUT_UNIT_BEATS whose whole span stays under it — a key-on-key stack,
 *    Cole's 0.001 cut), so an edge cut is kept whole — that unit only, never a dense stretch of short gaps beyond it;
 *  - its first and last keys are the lane's own, BY REFERENCE, so the lane outside [keys[i0], keys[i1]] plays bit
 *    for bit as it did — the segment into i0 and the one out of i1 (a full-digit bend included) are untouched;
 *  - every jump inside keeps its beat and value: a STEPPED segment's two keys and every key of a cut (any segment
 *    shorter than CUT_UNIT_BEATS — a superset of the cut units, as THIN keeps them). The jumps split the
 *    span into continuous runs, and only the runs are fitted;
 *  - inside a run FIT picks which of the run's keys stay and draws every segment between them again: a key never
 *    moves in time (no false cut, no corner cut off a peak), its value r3'd in 0…1, its mode explicit (a bend spelled
 *    by bendMode — or, where a segment is still one of the lane's own, that segment's own mode, digits and all);
 *  - keys kept inside are spelled: the mode playback plays made explicit, a bend's own digits kept (never
 *    segmentModeString, which rounds a bend to 3 decimals);
 *  - maxError is spanMaxError's: every 1e-3 beat and every key of either lane — over 20 beats or more, at 20,000
 *    samples BETWEEN the keys and at 0.21, 0.5 and 0.79 of every key gap instead (and every key), and boundCapped
 *    says so.
 *
 * util.fitRun, fitSegment and thinKeyArray are not changed: fitRunLsq is FIT's own fitter, and THIN is thinWalk over the
 * span alone — the one walk the THIN chip (kfEdit.thinKeys) runs too since 0.26.0, reading each original segment inside
 * as well (see it for why not thinKeyArray).
 */
import { bendMode, bendTau, easeSlopes, easeUnit, namedMode, sampleKeys, segmentMode } from '../parameterEvaluation';
import type { KfPoint } from '../state';
import { unitOfKey } from './span';
import { clamp01, CUT_UNIT_BEATS, keyReader, r3, segValue } from './util';

export interface FitLane { keys: readonly KfPoint[]; smooth: boolean }
export interface FitResult {
  keys: KfPoint[]; i0: number; i1: number; before: number; after: number; maxError: number; tol: number;
  /**
   * [additive] maxError was measured at the CAPPED samples (a span of 20 beats or more: the middles of 20,000 equal
   * steps, every key gap at 0.21, 0.5 and 0.79 of it, and every key), not at every 1e-3 beat — the bound is stated at
   * those samples (§6), and the readout should say so. False for an unchanged span.
   */
  boundCapped: boolean;
  /**
   * [additive, 0.26.0] THIN only: how many lane values thinWalk read to plan this span (thinReadCount) — the work it
   * did, at most (4 · THIN_SPAN + 63) a key of the span. fit.test pins the work instead of a clock.
   */
  reads?: number;
}

/**
 * A run (and spanMaxError) is sampled at every 1e-3 beat up to this many samples. Beyond it (a span of 20 beats or
 * more): this many samples at the MIDDLES of as many equal steps (on the 1e-3 grid), every key gap at GAP_READS, and
 * the keys. On-grid samples from the span's first key landed ON the keys whenever the step came near the key spacing
 * (1/32 keys over 625 beats), so nothing between two keys was checked or measured — a whole-song fit moved the lane
 * several times its tolerance while the bound it stated stayed under it. Half a step off, the samples fall between
 * the keys; GAP_READS read each gap where its own segment and one ease drawn over several of them part most, however
 * the steps fall (keys at half the step, where every step middle lands on a key again; keys at 1.5 steps, where many
 * land a hair off a key; keys AT the step, where every step middle lands on a gap middle).
 */
const MAX_SAMPLES = 20000;
/**
 * Capped, every key gap is also read at these fractions of it — where each mode playback plays misses its own chord
 * most. A smooth S equals its chord at the middle and misses it most at 0.5 ∓ √3/6 (0.2113 / 0.7887: 0.096 of the
 * rise); an ease-in or a negative bend at 0.577, an ease-out or a positive bend at 0.423 (the middle reads 97% of
 * those). Read only at the middle, FIT merged the GENERATOR sine's smooth keys (cycle 0.25 over 625 beats) into
 * straight lines it never saw miss, stating 0.00157 while the lane moved 0.0352. Three reads a gap: the capped sample
 * count grows by three per key gap, not one (sampleRun sizes its arrays for it) — a 20,001-key whole-lane FIT takes
 * ~15 ms, not ~10.
 */
const GAP_READS = [0.21, 0.5, 0.79] as const;
/**
 * Sample j of a check grid starting at milli-beat mF over `span` milli-beats: every 1e-3 beat, or (capped) the 1e-3
 * multiple nearest the middle of the j-th of MAX_SAMPLES equal steps — inside the span and strictly ascending (a
 * capped step is at least 1 milli-beat).
 */
const gridBeat = (mF: number, span: number, capped: boolean, j: number) =>
  (capped ? mF + Math.round(((j + 0.5) * span) / MAX_SAMPLES) : mF + j) / 1000;
/**
 * After a gallop misses, the whole rest of the run is tried only while it is at most this many times the samples of
 * the stretch that missed (see gallop).
 */
const REST_REACH = 4;
/** Rounding a key's value to the 1e-3 grid moves the curve by at most this (every candidate ease is monotonic). */
const ROUND = 0.0005;
/** FIT retries at half the tolerance at most this many times when the measured error is over it. */
const RETRIES = 3;
/** DECIMATE searches FIT's tolerance in this bracket, in at most DECIMATE_STEPS halvings (geometric). */
const DECIMATE_LO = 1e-4;
const DECIMATE_HI = 0.1;
const DECIMATE_STEPS = 20;
/** Lattice points closer than this to CUT_UNIT_BEATS still count as that far apart (beats are m/1000 floats). */
const EPS = 1e-9;

// ---------- one segment ----------

const LINEAR = 0, BEND = 1, SMOOTH = 2, EASEIN = 3, EASEOUT = 4, EASE = 5;

/** How far (0…1) a segment of this shape is at t of the way through it — sampleKeys' own expressions. */
function progress(kind: number, p: number, q: number, t: number): number {
  switch (kind) {
    case SMOOTH: return t * t * (3 - 2 * t);
    case EASEIN: return t * t * t;
    case EASEOUT: return 1 - Math.pow(1 - t, 3);
    case BEND: return easeUnit('bend', p, t);
    case EASE: return easeUnit('ease', 0, t, p, q);
    default: return t;
  }
}

/**
 * A (non-stepped) mode string as [shape, parameter0, parameter1]: what playback makes of it — the registry's kind for a named mode (a
 * STEPPED one never arrives here: the walks keep a hold's keys; it reads as a straight line, as 'linear' does), a
 * bend's curvature, an ease's two slopes, and a malformed mode a straight line.
 */
function shapeOf(mode: string): [number, number, number] {
  const d = namedMode(mode);
  if (d) {
    switch (d.kind) {
      case 'smooth': return [SMOOTH, 0, 0];
      case 'easein': return [EASEIN, 0, 0];
      case 'easeout': return [EASEOUT, 0, 0];
      default: return [LINEAR, 0, 0];
    }
  }
  const s = easeSlopes(mode);
  if (s) return [EASE, s[0], s[1]];
  const tau = bendTau(mode);
  return Number.isNaN(tau) ? [LINEAR, 0, 0] : [BEND, tau, 0];
}

/**
 * The largest miss of the segment i → j (this shape, from sample i's value to sample j's) at every sample between,
 * measured the way playback evaluates it; stops early (returning it) once the miss passes `stop`.
 */
function missOf(xs: ArrayLike<number>, ys: ArrayLike<number>, i: number, j: number, kind: number, p: number, q: number, stop: number): number {
  const x0 = xs[i], y0 = ys[i], dy = ys[j] - y0, d = Math.max(1e-6, xs[j] - x0);
  let worst = 0;
  for (let k = i + 1; k < j; k++) {
    const e = Math.abs(y0 + dy * progress(kind, p, q, (xs[k] - x0) / d) - ys[k]);
    if (e > worst) { worst = e; if (worst > stop) return worst; }
  }
  return worst;
}

const fitsWith = (xs: ArrayLike<number>, ys: ArrayLike<number>, i: number, j: number, mode: string, tol: number) => {
  const [kind, p, q] = shapeOf(mode);
  return missOf(xs, ys, i, j, kind, p, q, tol) <= tol;
};

/**
 * The least-squares bend through samples i…j: P = u + τ·D(u), with D+ = 1 − (1 − u)³ − u for τ > 0 and D− = u − u³ for
 * τ < 0 (easeUnit's bend, rewritten about the straight line), τ = Σ r·D / Σ D² per branch (r = the normalised miss of
 * the straight line), the valid branch (the better one when both are), clamped to [−1, 1] and spelled by bendMode.
 * Null when there is no rise to bend, no branch is valid, or the bend spells as a straight line.
 */
function lsqBend(xs: ArrayLike<number>, ys: ArrayLike<number>, i: number, j: number): string | null {
  const x0 = xs[i], y0 = ys[i], dy = ys[j] - y0, d = xs[j] - x0;
  if (!(Math.abs(dy) > 1e-12) || !(d > 0)) return null;
  let sp = 0, spp = 0, sm = 0, smm = 0;
  for (let k = i + 1; k < j; k++) {
    const u = (xs[k] - x0) / d, w = u * (1 - u);
    const r = (ys[k] - y0) / dy - u;
    const dp = w * (2 - u), dm = w * (1 + u);
    sp += r * dp; spp += dp * dp;
    sm += r * dm; smm += dm * dm;
  }
  const tp = spp > 0 ? sp / spp : 0, tm = smm > 0 ? sm / smm : 0;
  const okP = tp > 0, okM = tm < 0;
  if (!okP && !okM) return null;
  const tau = okP && okM ? ((sp * sp) / spp >= (sm * sm) / smm ? tp : tm) : okP ? tp : tm;
  const m = bendMode(Math.max(-1, Math.min(1, tau)));
  return m === 'linear' ? null : m;
}

/**
 * The first candidate that takes samples i…j within `tol` of every one of them, in order: straight, the
 * least-squares bend, smooth, ease-in, ease-out — then `own`, the mode of the one original segment i → j (when it is
 * one: its exact curve, a full-digit bend included). `forced` allows that mode alone. Null when none does.
 */
function segmentFit(xs: ArrayLike<number>, ys: ArrayLike<number>, i: number, j: number, tol: number, forced: string | undefined, own: string | null): string | null {
  if (forced) return fitsWith(xs, ys, i, j, forced, tol) ? forced : null;
  if (missOf(xs, ys, i, j, LINEAR, 0, 0, tol) <= tol) return 'linear';
  const bend = lsqBend(xs, ys, i, j);
  if (bend && fitsWith(xs, ys, i, j, bend, tol)) return bend;
  if (missOf(xs, ys, i, j, SMOOTH, 0, 0, tol) <= tol) return 'smooth';
  if (missOf(xs, ys, i, j, EASEIN, 0, 0, tol) <= tol) return 'easein';
  if (missOf(xs, ys, i, j, EASEOUT, 0, 0, tol) <= tol) return 'easeout';
  if (own && fitsWith(xs, ys, i, j, own, tol)) return own;
  return null;
}

/** When not even one lattice step fits: the candidate that misses least there (the measured error then says so). */
function leastMiss(xs: ArrayLike<number>, ys: ArrayLike<number>, i: number, j: number, own: string | null): string {
  const modes = ['linear', 'smooth', 'easein', 'easeout'];
  const bend = lsqBend(xs, ys, i, j);
  if (bend) modes.push(bend);
  if (own) modes.push(own);
  let best = 'linear', bestMiss = Infinity;
  for (const m of modes) {
    const [kind, p, q] = shapeOf(m);
    const e = missOf(xs, ys, i, j, kind, p, q, Infinity);
    if (e < bestMiss) { bestMiss = e; best = m; }
  }
  return best;
}

/**
 * fitRun's gallop-and-halve over lattice NODES (sample indices, ascending, the first and the last sample among them):
 * from each breakpoint, twice as far each time a segment still fits, then halving back between the last fit and the
 * first miss. `first` is the only mode the first segment may take; `own(a, b)` is the original segment's mode when
 * nodes a → b are exactly one original segment (a fit that lands on one keeps its exact curve). Returns the
 * breakpoints (sample indices, the last sample last) and each segment's mode.
 */
function gallop(xs: ArrayLike<number>, ys: ArrayLike<number>, nodes: readonly number[], tol: number, first?: string, own?: (a: number, b: number) => string | null): { at: number[]; modes: string[] } {
  const at: number[] = [], modes: string[] = [];
  const last = nodes.length - 1;
  let a = 0;
  while (a < last) {
    const forced = a === 0 ? first : undefined;
    const test = (b: number) => segmentFit(xs, ys, nodes[a], nodes[b], tol, forced, own ? own(a, b) : null);
    let good = -1, bad = -1, mode: string | null = null;
    for (let step = 1; ; step *= 2) {
      const b = Math.min(last, a + step);
      const m = test(b);
      if (m) { good = b; mode = m; if (b === last) break; } else { bad = b; break; }
    }
    // a slice of an ease is no ease, so a stretch can miss where the whole rest of the run fits (one bend sampled
    // end to end): the rest is tried before halving back — but only while it is NEAR, at most REST_REACH times the
    // samples of the stretch that missed, so the try costs a constant factor of the gallop that led to it. Tried
    // from every breakpoint, the least-squares bend over the whole rest (it reads every sample, no early exit) made
    // FIT and DECIMATE O(breakpoints × run) — a ½-beat sine over 480 beats took 0.4 s a FIT and 2 s a DECIMATE, on
    // the synchronous re-plan of every TOLERANCE chip
    if (bad >= 0 && bad < last && nodes[last] - nodes[a] <= REST_REACH * (nodes[bad] - nodes[a])) {
      const m = test(last);
      if (m) { good = last; mode = m; bad = -1; }
    }
    if (good < 0) {
      good = a + 1;
      mode = forced ?? leastMiss(xs, ys, nodes[a], nodes[good], own ? own(a, good) : null);
    } else {
      let lo = good, hi = bad;
      while (hi > lo + 1) {
        const mid = (lo + hi) >> 1;
        const m = test(mid);
        if (m) { lo = mid; good = mid; mode = m; } else hi = mid;
      }
    }
    const exact = own ? own(a, good) : null;
    at.push(nodes[a]);
    modes.push(exact ?? mode!);
    a = good;
  }
  at.push(nodes[last]);
  return { at, modes };
}

/**
 * Keys on real eases through one continuous run of samples, each segment reaching as far as a straight line, the
 * least-squares bend, a smooth S, an ease-in or an ease-out can go while staying within `tol` of EVERY sample it spans
 * (minimax). Breakpoints lie on a lattice of samples at least CUT_UNIT_BEATS apart (the first and last sample
 * included), so no two keys it makes are a cut. Where samples change faster than one lattice step can follow, that
 * step takes the candidate that misses least. Beats and values are the samples'; the last key is 'linear', as
 * util.fitRun's. No allocation per sample beyond the output (the samples are read into two typed arrays once).
 */
export function fitRunLsq(pts: readonly [number, number][], tol: number): KfPoint[] {
  const n = pts.length;
  if (n <= 2) return pts.map(([x, y]): KfPoint => [x, y, 'linear']);
  const xs = new Float64Array(n), ys = new Float64Array(n);
  for (let k = 0; k < n; k++) { xs[k] = pts[k][0]; ys[k] = pts[k][1]; }
  const nodes = [0];
  for (let k = 1, lastX = xs[0]; k < n - 1; k++) {
    if (xs[k] - lastX >= CUT_UNIT_BEATS - EPS && xs[n - 1] - xs[k] >= CUT_UNIT_BEATS - EPS) { nodes.push(k); lastX = xs[k]; }
  }
  nodes.push(n - 1);
  const { at, modes } = gallop(xs, ys, nodes, tol);
  const out: KfPoint[] = [];
  for (let s = 0; s < modes.length; s++) out.push([xs[at[s]], ys[at[s]], modes[s]]);
  out.push([xs[n - 1], ys[n - 1], 'linear']);
  return out;
}

// ---------- the span ----------

/** The mode playback plays from keys[i] — its own bend or ease string (every digit), else the kind; the last key keeps its raw mode. */
function spelledMode(keys: readonly KfPoint[], i: number, smooth: boolean): string | undefined {
  if (i >= keys.length - 1) return keys[i][2];
  const kind = segmentMode(keys[i], smooth);
  return kind === 'bend' || kind === 'ease' ? keys[i][2]! : kind;
}
function spelledKey(keys: readonly KfPoint[], i: number, smooth: boolean): KfPoint {
  const m = spelledMode(keys, i, smooth);
  return m ? [keys[i][0], keys[i][1], m] : [keys[i][0], keys[i][1]];
}

/** The segment keys[s] → keys[s + 1] is a jump: STEPPED, or shorter than a cut (a key-on-key stack, a 0.001 cut). */
const isJump = (keys: readonly KfPoint[], s: number, smooth: boolean) =>
  keys[s + 1][0] - keys[s][0] < CUT_UNIT_BEATS || segmentMode(keys[s], smooth) === 'stepped';

/**
 * i0 / i1 clamped to the lane, then widened over the cut unit each end key sits in (it is kept whole) — the §1.1 unit,
 * span.unitOfKey's partition: keys laid from the left, a unit's whole span under CUT_UNIT_BEATS. That unit ONLY: a
 * dense stretch of short gaps (a 1/8-beat GENERATOR sine traced every 0.003–0.016 beat, 1/64-beat keys) is many units,
 * and walking every gap under CUT_UNIT_BEATS took i0 / i1 to the ends of the whole stretch — a 4-beat selection came
 * back as all 64 beats, and FILTER would have moved the selection there. Inside the span every segment shorter than
 * CUT_UNIT_BEATS is still a jump (isJump), so the keys of such a stretch stay verbatim. Null for an empty lane.
 */
function widened(keys: readonly KfPoint[], i0: number, i1: number): { i0: number; i1: number } | null {
  const n = keys.length;
  if (!n) return null;
  let a = Math.max(0, Math.min(n - 1, Math.floor(Number.isFinite(i0) ? i0 : 0)));
  let b = Math.max(a, Math.min(n - 1, Math.floor(Number.isFinite(i1) ? i1 : n - 1)));
  a = unitOfKey(keys, a)?.i0 ?? a;
  b = unitOfKey(keys, b)?.i1 ?? b;
  return { i0: a, i1: b };
}

/**
 * A continuous run keys[a] → keys[b], sampled through the lane's real modes. Its lattice is its own keys: they are at
 * least CUT_UNIT_BEATS apart (a closer pair is a jump, which ends the run), a fit through them never moves a key in
 * time or cuts a corner the lane has on a key, and one original segment is always a fit (its own curve), so the
 * gallop can never get stuck. A lattice every CUT_UNIT_BEATS from the run's start could not put a breakpoint on a
 * sharp peak between two of its points — a steep triangle would miss by far more than any tolerance.
 */
interface Run {
  a: number;
  b: number;
  xs: Float64Array;
  ys: Float64Array;
  /** the sample index of each key a..b (the lattice) */
  nodes: number[];
}

interface Prepared { lane: FitLane; i0: number; i1: number; runs: Map<number, Run> }

/**
 * The run keys[a] → keys[b] sampled at every 1e-3 beat plus at each of its keys — beyond MAX_SAMPLES, at the capped
 * grid's MAX_SAMPLES step middles, every key gap at GAP_READS and the keys — each segment read on its own pair as
 * playback reads it (the lane's default for a key with no mode). The gap reads are samples only: the lattice (nodes)
 * is the keys, so no key is ever made at one.
 */
function sampleRun(keys: readonly KfPoint[], a: number, b: number, smooth: boolean): Run {
  const A = keys[a][0], B = keys[b][0];
  const mA = Math.round(A * 1000), mB = Math.round(B * 1000);
  const span = Math.max(0, mB - mA);
  const capped = span + 1 > MAX_SAMPLES;
  const gridCount = capped ? MAX_SAMPLES : span + 1;
  const reads = capped ? GAP_READS.length : 0;
  const cap = gridCount + (1 + reads) * (b - a + 1);
  const xs = new Float64Array(cap), ys = new Float64Array(cap);
  const nodes: number[] = [];
  let n = 0, g = 0;
  for (let s = a; s <= b; s++) {
    const k = keys[s];
    xs[n] = k[0]; ys[n] = k[1];
    nodes.push(n++);
    if (s === b) break;
    const q = keys[s + 1];
    const pair = [k, q] as KfPoint[];
    const gap = q[0] - k[0];
    while (g < gridCount && gridBeat(mA, span, capped, g) <= k[0] + EPS) g++;
    // capped, the gap's reads go in among the step middles, in order — strictly inside it (a run's keys are
    // CUT_UNIT_BEATS apart or more, and a step middle within EPS of either key is not taken), a read ON a step middle once
    let f = 0;
    for (; g < gridCount; g++) {
      const x = gridBeat(mA, span, capped, g);
      if (x >= q[0] - EPS) break;
      for (; f < reads; f++) {
        const m = k[0] + GAP_READS[f] * gap;
        if (m > x) break;
        if (m < x) { xs[n] = m; ys[n++] = sampleKeys(pair, m, smooth); }
      }
      xs[n] = x;
      ys[n++] = sampleKeys(pair, x, smooth);
    }
    for (; f < reads; f++) { const m = k[0] + GAP_READS[f] * gap; xs[n] = m; ys[n++] = sampleKeys(pair, m, smooth); }
  }
  return { a, b, xs: xs.subarray(0, n), ys: ys.subarray(0, n), nodes };
}

function prepare(lane: FitLane, i0: number, i1: number): Prepared | null {
  const w = widened(lane.keys, i0, i1);
  if (!w) return null;
  const keys = lane.keys, smooth = lane.smooth !== false;
  const runs = new Map<number, Run>();
  for (let s = w.i0; s < w.i1;) {
    if (isJump(keys, s, smooth)) { s++; continue; }
    let e = s + 1;
    while (e < w.i1 && !isJump(keys, e, smooth)) e++;
    runs.set(s, sampleRun(keys, s, e, smooth));
    s = e;
  }
  return { lane, i0: w.i0, i1: w.i1, runs };
}

/** The span's new keys for one fit tolerance: jumps verbatim (spelled), each run fitted, the ends by reference. */
function fitKeys(p: Prepared, fitTol: number): KfPoint[] {
  const { keys } = p.lane, smooth = p.lane.smooth !== false;
  const out: KfPoint[] = [];
  for (let s = p.i0; s < p.i1;) {
    const run = p.runs.get(s);
    if (!run) { out.push(s === p.i0 ? keys[s] : spelledKey(keys, s, smooth)); s++; continue; }
    // the span's first key stays the lane's own: the first segment keeps the mode it plays with
    const first = s === p.i0 ? spelledMode(keys, s, smooth) : undefined;
    const own = (na: number, nb: number) => (nb === na + 1 ? spelledMode(keys, run.a + na, smooth) ?? null : null);
    const { at, modes } = gallop(run.xs, run.ys, run.nodes, fitTol, first, own);
    for (let q = 0; q < modes.length; q++) {
      if (q === 0) out.push(s === p.i0 ? keys[s] : [keys[s][0], keys[s][1], modes[0]]);
      else out.push([run.xs[at[q]], clamp01(r3(run.ys[at[q]])), modes[q]]);
    }
    s = run.b;
  }
  out.push(keys[p.i1]);
  return out;
}

/** The lane around the span (one key either side) before, and with `span` in place of keys[i0..i1]. */
function aroundSpan(p: Prepared, span: readonly KfPoint[]): { was: FitLane; now: FitLane } {
  const { keys } = p.lane, smooth = p.lane.smooth !== false;
  const lo = Math.max(0, p.i0 - 1), hi = Math.min(keys.length - 1, p.i1 + 1);
  const now: KfPoint[] = [];
  if (lo < p.i0) now.push(keys[lo]);
  for (let i = 0; i < span.length; i++) now.push(span[i]);
  if (hi > p.i1) now.push(keys[hi]);
  return { was: { keys: keys.slice(lo, hi + 1), smooth }, now: { keys: now, smooth } };
}

function resultOf(p: Prepared, span: KfPoint[], tol: number): FitResult {
  const { was, now } = aroundSpan(p, span);
  const m = measureSpan(was, now, p.lane.keys[p.i0][0], p.lane.keys[p.i1][0]);
  return { keys: span, i0: p.i0, i1: p.i1, before: p.i1 - p.i0 + 1, after: span.length, maxError: m.error, tol, boundCapped: m.capped };
}

/** Nothing to fit (an empty lane, or fewer than 3 keys in the span): the span's own keys, by reference. */
function unchanged(lane: FitLane, i0: number, i1: number, tol: number): FitResult {
  const keys = lane.keys.slice(i0, i1 + 1);
  return { keys, i0, i1, before: keys.length, after: keys.length, maxError: 0, tol, boundCapped: false };
}

const EMPTY = (tol: number): FitResult => ({ keys: [], i0: 0, i1: -1, before: 0, after: 0, maxError: 0, tol, boundCapped: false });

/**
 * FIT at `tol`: each run fitted by the lattice gallop at tol − 0.0005 (the rest is for rounding the new values to the
 * 1e-3 grid; under 0.001 the fit takes half the tolerance), then the error MEASURED; over `tol`, fitted again at half
 * the tolerance, at most RETRIES times. The result is the attempt that measured least; its `tol` is the one asked for.
 */
function fitPrepared(p: Prepared, tol: number): FitResult {
  let best: FitResult | null = null;
  let t = tol;
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    const fitTol = t > 2 * ROUND ? t - ROUND : t / 2;
    const r = resultOf(p, fitKeys(p, fitTol), tol);
    if (!best || r.maxError < best.maxError) best = r;
    if (r.maxError <= tol) break;
    t /= 2;
  }
  return best!;
}

/**
 * FIT CURVE: lane.keys[i0..i1] (widened over edge cuts) drawn again on real eases within `tol`, splicing by index.
 * Jumps inside are kept (spelled) and split it into runs; each run is sampled through the lane's modes and fitted by
 * fitRunLsq's gallop, checked minimax at every sample, over the lattice of the run's own keys (see Run); the values
 * of the keys it keeps are r3'd; the error is measured, and the fit retried at half the tolerance while it is over.
 * The first and last keys are the lane's own, by reference.
 */
export function fitSpan(lane: FitLane, i0: number, i1: number, tol: number): FitResult {
  const p = prepare(lane, i0, i1);
  if (!p) return EMPTY(tol);
  if (p.i1 - p.i0 < 2) return unchanged(lane, p.i0, p.i1, tol);
  return fitPrepared(p, tol);
}

/**
 * One stretch THIN leaves spans at most this many of the span's keys — the one home of the THIN bound [0.26.0]:
 * kfEdit.thinKeys (the KEY dialog's THIN chip) calls thinWalk and re-exports this (kfGen imports nothing of kfEdit),
 * so the chip and FILTER › THIN keep the same keys by construction. fit.test pins it on a long straight run, where a
 * key every THIN_SPAN is all either keeps.
 */
export const THIN_SPAN = 256;

/** How many lane values the last thinWalk read (thinReadCount): one per segment read and per arrival read inside `fits`. */
let thinReads = 0;

/** The reads of the most recent thinWalk — the work it did, which fit.test bounds instead of a clock [0.26.0]. */
export function thinReadCount(): number {
  return thinReads;
}

/**
 * The keys THIN leaves of `ks` at `tol` — the ONE rule [0.26.0]: kfEdit.thinKeys (the KEY dialog's THIN chip) calls
 * this over the lane's raw keys, thinSpan (FILTER › THIN) over the span's spelled keys, and both keep the same keys.
 * Left to right, a key goes when ONE segment from the last key kept to the key after it (the kept key's ease) stays
 * within `tol` of the ORIGINAL keys there — at each of their beats (arriving), at 63 beats across it (every 1/64), and
 * at GAP_READS of each original segment it spans (0.21 / 0.5 / 0.79, where an ease parts from a chord most). A key of
 * a jump stays (isJump either side: a STEPPED key and the key after it, both keys of a segment shorter than a cut), and
 * so does the key that would stretch a segment over more than THIN_SPAN original keys — so a long straight run keeps
 * one every THIN_SPAN, and the walk stays linear in the span: a key costs at most 4 · THIN_SPAN + 63 reads (counted
 * in thinReads, per SPAN key — a stretch of THIN_SPAN keys runs `fits` once per key of it, so a KEPT key on a straight
 * run costs about 49,000). A key `keep(i)` refuses (the chip's selection: a key not selected) is a SURVIVOR — the walk
 * moves onto it, never asks whether it fits, and judges its neighbours as usual; it is NOT a jump, which would keep
 * the neighbours too. The kept keys are the arrays given (`out.push(ks[j])`), so a caller's key identities hold; a
 * lane of fewer than three keys comes back as it is.
 *
 * The chip once read only the keys and the 63 beats: from a stretch of ~64 keys on they fall at s/64 of each segment,
 * so the newest segment was never read inside, and an ease-in key sitting on a straight run's line went though the
 * lane bowed 0.385 of its step off it (0.0046 at 0.001) — the chip kept 3 keys of a 4.5 → 4.55 ease-in with a 1.9e-3
 * miss where FILTER › THIN kept 4. This walk reads it, and keeps the key. A segment is not read inside when nothing
 * there can miss by more than its ends: it and the chord both straight (or flat), or — every ease monotonic, each
 * staying between its values at the segment's ends — those two ranges within `tol` of each other; so a straight run,
 * a flat one and a dense gentle one read no more than the keys and the 63 beats.
 *
 * It was util.thinKeyArray (Douglas–Peucker), whose split lands at one end of a stretch whenever every peak misses the
 * chord alike — a GENERATOR sine — so it walked the whole span once per key it kept: 20,001 keys took ~2.5 s a plan on
 * the synchronous re-plan of every TOLERANCE chip, to keep every one. Bounded by THIN_SPAN it still took ~75 ms there
 * (~130 ms on random eases, ~140 ms under a busy suite). The walk reads without an allocation a read: each key's ease
 * once (shapeOf), a segment as playback reads it (progress over segmentValueAt's own t — what sampleKeys on a pair
 * computes, the same float operations), the value arriving at each key once, and the max taken in any order (a max is
 * a max; a NaN read keeps the key). A whole THIN of that sine takes ~10 ms, of a straight 20,001-key run ~30 ms.
 */
export function thinWalk(ks: readonly KfPoint[], tol: number, smooth: boolean, keep?: (i: number) => boolean): KfPoint[] {
  const n = ks.length;
  thinReads = 0;
  if (n < 3) { const out: KfPoint[] = []; for (let i = 0; i < n; i++) out.push(ks[i]); return out; }
  const kind = new Uint8Array(n), param0 = new Float64Array(n), param1 = new Float64Array(n), arrive = new Float64Array(n), jump = new Uint8Array(n);
  // line[i]: keys[i] → keys[i + 1] is a straight line (straight, or flat)
  const line = new Uint8Array(n);
  for (let i = 0; i < n - 1; i++) {
    const [k, p, q] = shapeOf(ks[i][2] || (smooth ? 'smooth' : 'linear'));
    kind[i] = k; param0[i] = p; param1[i] = q;
    line[i] = k === LINEAR || ks[i][1] === ks[i + 1][1] ? 1 : 0;
    jump[i] = isJump(ks, i, smooth) ? 1 : 0;
    // what sampleKeys([ks[i], ks[i + 1]], ks[i + 1][0]) reads: the segment at its own end (a STEPPED one holds)
    arrive[i + 1] = segValue(ks[i], ks[i + 1], ks[i + 1][0], smooth);
  }
  // keys[i] → keys[i + 1] at b in (its start, its end]: segmentValueAt's arithmetic (never a STEPPED segment here)
  const segAt = (i: number, b: number) => {
    const x0 = ks[i][0], v0 = ks[i][1];
    return v0 + (ks[i + 1][1] - v0) * progress(kind[i], param0[i], param1[i], (b - x0) / Math.max(1e-6, ks[i + 1][0] - x0));
  };
  const fits = (p: number, q: number): boolean => {
    const xp = ks[p][0], vp = ks[p][1], span = ks[q][0] - xp, d = Math.max(1e-6, span), dv = ks[q][1] - vp, kp = kind[p], p0 = param0[p], p1 = param1[p];
    for (let s = 1, c = p; s < 64; s++) {
      const b = xp + (span * s) / 64;
      while (c < q && ks[c + 1][0] < b) c++;
      thinReads++;
      if (!(Math.abs(segAt(c, b) - (vp + dv * progress(kp, p0, p1, (b - xp) / d))) <= tol)) return false;
    }
    const straight = kp === LINEAR || dv === 0;
    let w0 = vp;                                                   // the chord at key i − 1
    for (let i = p + 1; i <= q; i++) {
      const w1 = vp + dv * progress(kp, p0, p1, (ks[i][0] - xp) / d);
      thinReads++;
      if (!(Math.abs(arrive[i] - w1) <= tol)) return false;
      // the original segment c = i − 1 → i inside, at GAP_READS — skipped when nothing inside can miss by more than
      // the ends allow: it and the chord both straight (or flat) there (their difference is a straight line, largest at
      // an end), or, every ease being monotonic (each stays between its values at the two ends), those two ranges
      // within tol of each other (a dense gentle run: its long stretches read no more than before)
      const c = i - 1, ww0 = w0;
      w0 = w1;
      if (straight && line[c]) continue;
      const v0 = ks[c][1], v1 = ks[i][1];
      if (Math.max(Math.max(v0, v1) - Math.min(ww0, w1), Math.max(ww0, w1) - Math.min(v0, v1)) <= tol) continue;
      const x0 = ks[c][0], g = ks[i][0] - x0;
      for (let f = 0; f < GAP_READS.length; f++) {
        const b = x0 + GAP_READS[f] * g;
        thinReads++;
        if (!(Math.abs(segAt(c, b) - (vp + dv * progress(kp, p0, p1, (b - xp) / d))) <= tol)) return false;
      }
    }
    return true;
  };
  const out: KfPoint[] = [ks[0]];
  // p: the last key kept; the candidate j goes when p → j + 1 does the job. A key `keep` refuses stays and becomes p
  // before anything is read. fits runs only when neither j − 1 → j nor j → j + 1 is a jump, and the keys after p up
  // to j − 1 were dropped (each needed the segment out of the key before it not to be a jump) — so every segment from
  // p to j + 1 eases: fits reads no STEPPED segment (shapeOf would read one as a straight line)
  for (let j = 1, p = 0; j < n - 1; j++) {
    if ((keep && !keep(j)) || jump[j - 1] || jump[j] || j + 1 - p > THIN_SPAN || !fits(p, j + 1)) { out.push(ks[j]); p = j; }
  }
  out.push(ks[n - 1]);
  return out;
}

/**
 * THIN: the one THIN walk (thinWalk — what kfEdit.thinKeys, the KEY dialog's THIN chip, runs too) over the span's
 * spelled keys at `tol`: it keeps both ends, every STEPPED key and the key after it, every key of a cut, and a key at
 * least every THIN_SPAN; the ends put back by reference, the error measured, the reads counted (FitResult.reads).
 * FILTER › THIN at 0.004 keeps exactly what the 0.004 chip keeps there.
 */
export function thinSpan(lane: FitLane, i0: number, i1: number, tol: number): FitResult {
  const p = prepare(lane, i0, i1);
  if (!p) return EMPTY(tol);
  if (p.i1 - p.i0 < 2) return unchanged(lane, p.i0, p.i1, tol);
  const keys = lane.keys, smooth = lane.smooth !== false;
  const spelled: KfPoint[] = [];
  for (let i = p.i0; i <= p.i1; i++) spelled.push(spelledKey(keys, i, smooth));
  const thin = thinWalk(spelled, tol, smooth);
  const reads = thinReadCount();
  thin[0] = keys[p.i0];
  thin[thin.length - 1] = keys[p.i1];
  return { ...resultOf(p, thin, tol), reads };
}

/**
 * DECIMATE: at most `maxKeys` keys over the span — FIT at the smallest tolerance in [1e-4, 0.1] that meets it, found
 * by a (geometric) binary search of at most 20 steps. The result's `tol` is the tolerance reached; when even 0.1
 * leaves more keys (the jumps inside are kept whole), the 0.1 fit is returned as it is. A span (widened) already
 * within the budget is left as it is — its own keys by reference, stated at 1e-4 as a span of two keys is — so
 * planFilter hands its lane back as it was and APPLY writes nothing there: the user asked for at most that many keys,
 * not for a fit. The 1e-4 fit it took instead deleted the keys of straight and flat stretches (bar handles on a ramp)
 * and respelled a smooth key linear — and with several lanes selected the default budget is half the widest, so every
 * smaller lane was rewritten.
 */
export function decimateSpan(lane: FitLane, i0: number, i1: number, maxKeys: number): FitResult {
  const p = prepare(lane, i0, i1);
  if (!p) return EMPTY(DECIMATE_LO);
  if (p.i1 - p.i0 < 2) return unchanged(lane, p.i0, p.i1, DECIMATE_LO);
  const cap = Math.max(2, Math.floor(Number.isFinite(maxKeys) ? maxKeys : 2));
  if (p.i1 - p.i0 + 1 <= cap) return unchanged(lane, p.i0, p.i1, DECIMATE_LO);
  const top = fitPrepared(p, DECIMATE_HI);
  if (top.keys.length > cap) return top;
  const bottom = fitPrepared(p, DECIMATE_LO);
  if (bottom.keys.length <= cap) return bottom;
  let lo = DECIMATE_LO, hi = DECIMATE_HI, best = top;
  for (let step = 0; step < DECIMATE_STEPS && hi / lo > 1.01; step++) {
    const mid = Math.sqrt(lo * hi);
    const r = fitPrepared(p, mid);
    if (r.keys.length <= cap) { hi = mid; best = r; } else lo = mid;
  }
  return best;
}

/**
 * The largest |a − b| over [from, to]: at every 1e-3 beat, at `from` and `to`, and at every key of either lane there
 * — arriving and leaving, so a cut one lane lost is seen. Past 20,000 samples (a span of 20 beats or more) the 1e-3
 * beats are the capped grid's instead (see MAX_SAMPLES): 20,000 step middles, and every gap between two neighbouring
 * keys of either lane at GAP_READS (each lane is one ease there, so the gap is read where a mode misses its chord
 * most). Each lane is read as playback reads it (a key with no mode takes the lane's default). O(samples + keys), no
 * allocation per sample.
 */
export function spanMaxError(a: FitLane, b: FitLane, from: number, to: number): number {
  return measureSpan(a, b, from, to).error;
}

/** spanMaxError, and whether its samples were the capped grid's (FitResult.boundCapped). */
function measureSpan(a: FitLane, b: FitLane, from: number, to: number): { error: number; capped: boolean } {
  if (!(to >= from)) return { error: 0, capped: false };
  const ra = keyReader(a.keys, a.smooth !== false), rb = keyReader(b.keys, b.smooth !== false);
  const mF = Math.ceil(from * 1000 - 1e-6), mT = Math.floor(to * 1000 + 1e-6);
  const span = Math.max(0, mT - mF);
  const capped = span + 1 > MAX_SAMPLES;
  const gridCount = mT < mF ? 0 : capped ? MAX_SAMPLES : span + 1;
  const firstAtOrAfter = (keys: readonly KfPoint[], x: number) => {
    let lo = 0, hi = keys.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (keys[mid][0] < x) lo = mid + 1; else hi = mid; }
    return lo;
  };
  let ia = firstAtOrAfter(a.keys, from), ib = firstAtOrAfter(b.keys, from), g = 0;
  let worst = 0;
  // every read ascends (keyReader reads forward only): a key gap's reads come before the key that ends it
  const read = (x: number) => { const e = Math.abs(ra.at(x) - rb.at(x)); if (e > worst) worst = e; };
  read(from);
  // capped: the last key read (`from` at first), and how many of the gap's GAP_READS after it have been read
  const reads = capped ? GAP_READS.length : 0;
  let lastKey = from, f = 0;
  for (;;) {
    const xa = ia < a.keys.length && a.keys[ia][0] <= to ? a.keys[ia][0] : Infinity;
    const xb = ib < b.keys.length && b.keys[ib][0] <= to ? b.keys[ib][0] : Infinity;
    const xg = g < gridCount ? Math.max(from, Math.min(to, gridBeat(mF, span, capped, g))) : Infinity;
    const xk = xa < xb ? xa : xb;
    const x = xk < xg ? xk : xg;
    if (x === Infinity) break;
    // the gap runs to the next key of either lane (or `to`): each lane is one ease there, read at GAP_READS as a
    // run's key gap is, in order before what passes them — a read ON x is x's own
    for (const end = xk < Infinity ? xk : to; f < reads; f++) {
      const m = lastKey + GAP_READS[f] * (end - lastKey);
      if (m > x) break;
      if (m > lastKey && m < x) read(m);
    }
    read(x);
    if (x === xk) {
      const d = Math.abs(ra.after(x) - rb.after(x));
      if (d > worst) worst = d;
      lastKey = x; f = 0;
    }
    if (x === xa) ia++;
    if (x === xb) ib++;
    if (x === xg) g++;
  }
  for (; f < reads; f++) { const m = lastKey + GAP_READS[f] * (to - lastKey); if (m > lastKey && m < to) read(m); }
  read(to);
  return { error: worst, capped };
}
