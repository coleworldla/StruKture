/**
 * RATE CURVES [0.58.0] — manimgx's rate functions and animation presets, played by a lane's own keys.
 *
 * manimgx (github.com/academa-labs/manimgx, MIT, © 2026 Academa, Inc.) times every animation with a rate function: a
 * curve from time 0…1 to progress, in src/manimgx/animation/easing.py — itself a port of Manim CE's
 * utils/rate_functions.py (MIT, © 2024 the Manim Community Developers, © 2018 3Blue1Brown LLC). The 44 below are
 * those functions, written again from their formulas with manimgx's default parameters (its normalised exponential
 * and elastic eases included, not Penner's originals, which jump by 2⁻¹⁰ at their ends). ANIMATION_CURVES are its
 * animation presets (motion.py: FadeIn, Indicate, Wiggle, Flash …) as the lanes they move, at their default run
 * times. The licence and the credit are in docs/THIRD_PARTY_NOTICES.md.
 *
 * fitRateCurve turns a curve into the keys of a MOVE LIBRARY preset: keys on the 1/1000-beat grid (what placeClip
 * lays), no two within a cut (KEY_GAP: 21 thousandths, CUT_UNIT_BEATS and the lattice's half-thousandth, as span.ts and
 * blend.ts keep — closer keys are a cut to KEYFRAMES), each segment an EASE whose end slopes are the curve's own there.
 * A piece of a cubic (smoothstep, the quad and cubic eases, back, the bounces' parabolas) is then the curve itself;
 * anything else is split — down to two KEY_GAPs a segment — until the lane plays the curve within `tol`. The error is
 * MEASURED against the lane as it plays (segmentValueAt — playback's own arithmetic), never claimed.
 */
import { easeMode, segmentValueAt } from './parameterEvaluation';
import type { KfPoint } from './state';
import { CUT_UNIT_BEATS, r3 } from './kfGen/util';

/**
 * The least gap between two keys, in thousandths of a beat: CUT_UNIT_BEATS (keys closer are one cut to KEYFRAMES, which
 * tests a strict `<` on the float beats) plus the half-thousandth the lattice keeps (span.ts LATTICE_BEATS, blend.ts
 * LATTICE_GRID) — two grid keys exactly 0.02 apart can subtract to 0.019999999999999997 wherever they are placed.
 */
const KEY_GAP_MILLI = Math.ceil((CUT_UNIT_BEATS + 5e-4) * 1000 - 1e-9);
/** KEY_GAP_MILLI as beats: 0.021. */
export const KEY_GAP = KEY_GAP_MILLI / 1000;
/** A gap in whole thousandths of a beat — the grid keys sit on, so the comparison never rounds. */
const milli = (a: number, b: number) => Math.round(b * 1000) - Math.round(a * 1000);

/** Time 0…1 → progress. Outside 0…1 a curve holds its ends, as manimgx's unit_interval / zero wrappers do. */
export type RateFunction = (t: number) => number;

/** A curve that runs 0 → 1: manimgx's unit_interval — exactly 0 up to 0 and 1 from 1 on, whatever its formula rounds to there. */
const unit = (f: RateFunction): RateFunction => (t) => (t > 0 && t < 1 ? f(t) : t <= 0 ? 0 : 1);
/** A curve that comes back to 0: manimgx's zero — exactly 0 outside the open interval. */
const zero = (f: RateFunction): RateFunction => (t) => (t > 0 && t < 1 ? f(t) : 0);

const PI = Math.PI;
/** smooth's default steepness, and the logistic curve's value at t = 0 that it subtracts so the curve starts at 0. */
const INFLECTION = 10;
const SIGMOID_0 = 1 / (1 + Math.exp(INFLECTION / 2));
/** Penner's back constants: c1, c2 = c1 · 1.525 (in-out), c3 = c1 + 1. */
const C1 = 1.70158, C2 = C1 * 1.525, C3 = C1 + 1;
/** The bounce parabolas: n1 = d1² — each lands on 1 exactly. */
const N1 = 7.5625, D1 = 2.75;

const smooth = unit((t) => Math.min(Math.max((1 / (1 + Math.exp(-INFLECTION * (t - 0.5))) - SIGMOID_0) / (1 - 2 * SIGMOID_0), 0), 1));
const thereAndBack = zero((t) => smooth(t < 0.5 ? 2 * t : 2 * (1 - t)));
const doubleSmooth = unit((t) => (t < 0.5 ? 0.5 * smooth(2 * t) : 0.5 * (1 + smooth(2 * t - 1))));
const easeOutBounce = unit((t) => {
  if (t < 1 / D1) return N1 * t * t;
  if (t < 2 / D1) return N1 * (t - 1.5 / D1) * (t - 1.5 / D1) + 0.75;
  if (t < 2.5 / D1) return N1 * (t - 2.25 / D1) * (t - 2.25 / D1) + 0.9375;
  return N1 * (t - 2.625 / D1) * (t - 2.625 / D1) + 0.984375;
});
const easeInElastic = unit((t) => -(2 ** (10 * t) - 1) / 1023 * Math.sin((t * 10 - 10.75) * 2 * PI / 3));

/** The 44 rate functions, by manimgx's own names (its combinators squish_rate_func and not_quite_there make curves of these; they are not curves). */
export const RATE_FUNCTIONS = Object.freeze({
  linear: unit((t) => t),
  smooth,
  smoothstep: unit((t) => 3 * t ** 2 - 2 * t ** 3),
  smootherstep: unit((t) => 6 * t ** 5 - 15 * t ** 4 + 10 * t ** 3),
  rush_into: unit((t) => 2 * smooth(t / 2)),
  rush_from: unit((t) => 2 * smooth(t / 2 + 0.5) - 1),
  slow_into: unit((t) => Math.sqrt(1 - (1 - t) * (1 - t))),
  double_smooth: doubleSmooth,
  there_and_back: thereAndBack,
  there_and_back_with_pause: zero((t) => {
    const pause = 1 / 3, a = 2 / (1 - pause);
    if (t < 0.5 - pause / 2) return smooth(a * t);
    if (t < 0.5 + pause / 2) return 1;
    return smooth(a - a * t);
  }),
  running_start: unit((t) => {
    const pull = -0.5, m = 1 - t;
    return 15 * t ** 2 * m ** 4 * pull + 20 * t ** 3 * m ** 3 * pull + 15 * t ** 4 * m ** 2 + 6 * t ** 5 * m + t ** 6;
  }),
  wiggle: zero((t) => thereAndBack(t) * Math.sin(2 * PI * t)),
  lingering: unit((t) => (t >= 0.8 ? 1 : t / 0.8)),
  exponential_decay: unit((t) => Math.expm1(-t / 0.1) / Math.expm1(-1 / 0.1)),
  ease_in_sine: unit((t) => 1 - Math.cos(t * PI / 2)),
  ease_out_sine: unit((t) => Math.sin(t * PI / 2)),
  ease_in_out_sine: unit((t) => -(Math.cos(PI * t) - 1) / 2),
  ease_in_quad: unit((t) => t * t),
  ease_out_quad: unit((t) => 1 - (1 - t) * (1 - t)),
  ease_in_out_quad: unit((t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2)),
  ease_in_cubic: unit((t) => t ** 3),
  ease_out_cubic: unit((t) => 1 - (1 - t) ** 3),
  ease_in_out_cubic: unit((t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2)),
  ease_in_quart: unit((t) => t ** 4),
  ease_out_quart: unit((t) => 1 - (1 - t) ** 4),
  ease_in_out_quart: unit((t) => (t < 0.5 ? 8 * t ** 4 : 1 - (-2 * t + 2) ** 4 / 2)),
  ease_in_quint: unit((t) => t ** 5),
  ease_out_quint: unit((t) => 1 - (1 - t) ** 5),
  ease_in_out_quint: unit((t) => (t < 0.5 ? 16 * t ** 5 : 1 - (-2 * t + 2) ** 5 / 2)),
  ease_in_expo: unit((t) => (2 ** (10 * t) - 1) / 1023),
  ease_out_expo: unit((t) => 1 - (2 ** (10 - 10 * t) - 1) / 1023),
  ease_in_out_expo: unit((t) => (t < 0.5 ? (2 ** (20 * t) - 1) / 2046 : 1 - (2 ** (20 - 20 * t) - 1) / 2046)),
  ease_in_circ: unit((t) => 1 - Math.sqrt(1 - t * t)),
  ease_out_circ: unit((t) => Math.sqrt(1 - (t - 1) * (t - 1))),
  ease_in_out_circ: unit((t) => (t < 0.5 ? (1 - Math.sqrt(1 - (2 * t) ** 2)) / 2 : (Math.sqrt(1 - (-2 * t + 2) ** 2) + 1) / 2)),
  ease_in_back: unit((t) => C3 * t ** 3 - C1 * t ** 2),
  ease_out_back: unit((t) => 1 + C3 * (t - 1) ** 3 + C1 * (t - 1) ** 2),
  ease_in_out_back: unit((t) => (t < 0.5 ? (2 * t) ** 2 * ((C2 + 1) * 2 * t - C2) / 2 : ((2 * t - 2) ** 2 * ((C2 + 1) * (t * 2 - 2) + C2) + 2) / 2)),
  ease_in_elastic: easeInElastic,
  ease_out_elastic: unit((t) => 1 - easeInElastic(1 - t)),
  ease_in_out_elastic: unit((t) => {
    const u = t < 0.5 ? 2 * t : 2 - 2 * t;
    const half = -(2 ** (10 * u) - 1) / 1023 * Math.sin((10 * u - 11.125) * 2 * PI / 4.5);
    return t < 0.5 ? half / 2 : 1 - half / 2;
  }),
  ease_in_bounce: unit((t) => 1 - easeOutBounce(1 - t)),
  ease_out_bounce: easeOutBounce,
  ease_in_out_bounce: unit((t) => (t < 0.5 ? (1 - easeOutBounce(1 - 2 * t)) / 2 : (1 + easeOutBounce(2 * t - 1)) / 2)),
} satisfies Record<string, RateFunction>);

export type RateName = keyof typeof RATE_FUNCTIONS;

/** Where ease_out_bounce lands on 1 (corners: the slope turns there) and where each bounce turns (its vertex). */
export const BOUNCE_LANDINGS: readonly number[] = Object.freeze([1 / D1, 2 / D1, 2.5 / D1]);
export const BOUNCE_VERTICES: readonly number[] = Object.freeze([1.5 / D1, 2.25 / D1, 2.625 / D1]);

/** The fit a preset is held to: what the LightAct export promises between a lane and what LightAct plays. */
export const RATE_CURVE_TOL = 1e-4;

export interface RateCurveFit {
  /** keys on the 1/1000-beat grid, 0 → `length`, values 0…1, every key but the last with its mode */
  keys: KfPoint[];
  /**
   * the largest |lane − curve| measured, on the lane's 0…1 (after the range is mapped): FIT_READS reads a segment, and
   * REPORT_READS on a segment above FIT_MARGIN · tol (a vertical end) or touching a corner (its key is off the curve's time)
   */
  maxError: number;
  /** the curve's own values that the lane's 0 and 1 stand for: [0, 1] for a curve that stays inside it */
  range: [number, number];
}

export interface RateCurveOptions {
  /** the move's length in beats */
  length: number;
  /** where the curve's pieces meet or turn between two grid lines: keyed on the nearest line but read at its own time (a bounce's landings and tops) */
  corners?: readonly number[];
  /** times the keys must include, read on the grid line nearest them (a piece's edge, a turning point) */
  marks?: readonly number[];
  /** add every turning point of the curve as a mark — it overshoots, swings or dips (back, elastic, wiggle, running start) */
  turns?: boolean;
  /** map the curve symmetrically about 0.5 (a swing either side of its rest: wiggle) instead of its lowest point to 0 and highest to 1 */
  centred?: boolean;
  /** the curve's own values ARE the lane's (an opacity of 0.2 stays 0.2): no mapping; they must lie in 0…1 */
  absolute?: boolean;
  /**
   * the error to fit within. A curve may stay above it where no split can mend it: where it turns vertical (no ease is
   * that steep), at a corner keyed between grid lines (its shift is measured, not fitted), or beside a turning point
   * keyed on its grid line when the segment there is already shorter than two KEY_GAPs
   */
  tol?: number;
}

/** Samples of the scan for turning points (an elastic's fastest swing is 300 of them). */
const SCAN = 1024;
/** Samples of the scan for a curve's lowest and highest points besides those named (its turns are found exactly). */
const RANGE_SCAN = 256;
/** A segment is split until its error, read at FIT_READS points, is under FIT_MARGIN · tol: denser reads (the test's) stay under tol. */
const FIT_READS = 32;
const FIT_MARGIN = 0.9;
/** The reads of each segment for the error a fit reports when a segment could not be split down to tol (a corner, a vertical end). */
const REPORT_READS = 128;
const clamp01 = (v: number) => (v > 1 ? 1 : v < 0 ? 0 : v);
const clampSlope = (x: number) => Math.max(0, Math.min(3, x));
/** A slope as the mode string spells it: six decimals (a slope error under 5e-7 moves a segment by under 1e-7 of its rise). */
const slope6 = (x: number) => { const s = Number(clampSlope(x).toFixed(6)); return s === 0 ? 0 : s; };

/** One-sided fourth-order derivatives: every sample on the side the segment is on, so a corner never leaks into it. */
const dRight = (f: RateFunction, t: number, h: number) => (-25 * f(t) + 48 * f(t + h) - 36 * f(t + 2 * h) + 16 * f(t + 3 * h) - 3 * f(t + 4 * h)) / (12 * h);
const dLeft = (f: RateFunction, t: number, h: number) => (25 * f(t) - 48 * f(t - h) + 36 * f(t - 2 * h) - 16 * f(t - 3 * h) + 3 * f(t - 4 * h)) / (12 * h);

/** Where f turns (its local minima and maxima inside 0…1): a scan for a change of direction, each refined by golden section. */
export function turningPoints(f: RateFunction): number[] {
  const out: number[] = [];
  let prev = f(0), cur = f(1 / SCAN);
  for (let i = 2; i <= SCAN; i++) {
    const next = f(i / SCAN);
    if ((cur - prev) * (next - cur) < 0) {
      const max = cur > prev;
      let a = (i - 2) / SCAN, b = i / SCAN;
      const g = (Math.sqrt(5) - 1) / 2;
      let x1 = b - g * (b - a), x2 = a + g * (b - a);
      for (let k = 0; k < 64; k++) {
        if (max ? f(x1) > f(x2) : f(x1) < f(x2)) { b = x2; x2 = x1; x1 = b - g * (b - a); } else { a = x1; x1 = x2; x2 = a + g * (b - a); }
      }
      out.push((a + b) / 2);
    }
    prev = cur; cur = next;
  }
  return out;
}

/** A key's time: `t` the curve's own (where it is read), `beat` its grid line (where it is keyed) — one and the same off a corner. */
interface Knot { t: number; beat: number }
/** A segment and its `shape` error: against the curve read at its keys' own times — what a split can mend. */
interface Seg { k0: KfPoint; k1: KfPoint; a: Knot; b: Knot; shape: number }

/**
 * The keys of a `length`-beat move that plays `f` (see the file header). Deterministic: the same curve and options
 * always give the same keys. Values are mapped so the whole curve fits 0…1 (or `centred`, or `absolute`), clamped
 * against round-off.
 *
 * A corner between two grid lines is keyed on the nearer one but read at its own time, so the segments either side of
 * it are the curve's own shape, a little stretched: a split never chases the up-to-half-a-thousandth-of-a-beat it
 * moved (the error of that shift is in maxError, measured, never fitted away).
 */
export function fitRateCurve(f: RateFunction, opts: RateCurveOptions): RateCurveFit {
  const L = opts.length, tol = opts.tol ?? RATE_CURVE_TOL;
  if (!(L >= 2 * KEY_GAP) || !Number.isFinite(L)) throw new Error('a rate curve needs a length of at least two key gaps');
  const turns = opts.turns ? turningPoints(f) : [];
  // the range: the curve's lowest and highest points — its ends, turns, marks and corners, and a coarse scan for a top
  // nothing names (a plateau: no turn is found on a flat), snapped to 0 / 1 within round-off
  let lo = Math.min(f(0), f(1)), hi = Math.max(f(0), f(1));
  const look = (v: number) => { if (v < lo) lo = v; if (v > hi) hi = v; };
  for (const t of [...turns, ...(opts.marks ?? []), ...(opts.corners ?? [])]) look(f(t));
  for (let i = 1; i < RANGE_SCAN; i++) look(f(i / RANGE_SCAN));
  if (lo > -1e-9 && lo < 1e-9) lo = 0;
  if (hi > 1 - 1e-9 && hi < 1 + 1e-9) hi = 1;
  if (opts.absolute) {
    if (lo < 0 || hi > 1) throw new Error('an absolute curve must stay inside 0…1');
    lo = 0; hi = 1;
  } else if (opts.centred) { const a = Math.max(Math.abs(lo), Math.abs(hi)); lo = -a; hi = a; }
  const span = hi - lo;
  if (!(span > 1e-12)) throw new Error('a flat curve is no rate curve');
  const g: RateFunction = (t) => (f(t) - lo) / span;

  // knots: a corner keeps its own time (read there, keyed on the nearest grid line); anything else — a turning point too:
  // flat there, so the grid line's half-thousandth of a beat costs it less than stretching its neighbours would — is read
  // on its grid line
  const onGrid = (t: number): Knot => { const beat = r3(L * t); return { t: beat / L, beat }; };
  const byBeat = new Map<number, Knot>();
  for (const t of [0, 1, ...(opts.marks ?? []), ...turns]) { const k = onGrid(t); byBeat.set(k.beat, k); }
  for (const t of opts.corners ?? []) byBeat.set(r3(L * t), { t, beat: r3(L * t) });
  const knots = [...byBeat.values()].sort((a, b) => a.beat - b.beat);
  for (let i = 1; i < knots.length; i++) {
    if (milli(knots[i - 1].beat, knots[i].beat) < KEY_GAP_MILLI) throw new Error(`two keys of a rate curve fall within a cut (${knots[i - 1].beat} and ${knots[i].beat} beats)`);
  }

  // a value within round-off of an end IS the end (a bounce lands on 1, not on 0.9999999999999999)
  const key = (k: Knot): KfPoint => { const v = clamp01(g(k.t)); return [k.beat, v < 1e-12 ? 0 : v > 1 - 1e-12 ? 1 : v]; };
  /** |lane − curve| at n + 1 reads: against the curve at the keys' own times (the shape) or at the beats themselves */
  const error = (s: Pick<Seg, 'k0' | 'k1' | 'a' | 'b'>, n: number, atBeats: boolean) => {
    let worst = 0;
    const read = (beat: number, t: number) => { worst = Math.max(worst, Math.abs(segmentValueAt(s.k0, s.k1, beat, false) - g(t))); };
    for (let j = 0; j <= n; j++) {
      const u = j / n, beat = s.k0[0] + (s.k1[0] - s.k0[0]) * u;
      read(beat, atBeats ? beat / L : s.a.t + (s.b.t - s.a.t) * u);
    }
    // at the beats, a corner keyed off its own time is furthest off AT that time (the curve turns there, the lane later or sooner)
    if (atBeats) for (const k of [s.a, s.b]) { const beat = k.t * L; if (beat > s.k0[0] && beat < s.k1[0]) read(beat, k.t); }
    return worst;
  };
  const segment = (a: Knot, b: Knot): Seg => {
    const k0 = key(a), k1 = key(b);
    const rise = g(b.t) - g(a.t), dt = b.t - a.t, h = Math.min(1e-5, dt / 8);
    if (Math.abs(rise) < 1e-12) k0[2] = 'linear';
    else k0[2] = easeMode(slope6(dRight(g, a.t, h) * dt / rise), slope6(dLeft(g, b.t, h) * dt / rise));
    const s = { k0, k1, a, b };
    return { ...s, shape: error(s, FIT_READS, false) };
  };

  const segs: Seg[] = [];
  for (let i = 1; i < knots.length; i++) segs.push(segment(knots[i - 1], knots[i]));
  // split the worst segment that can still be split (both halves at least KEY_GAP long) until every one is within tol
  for (;;) {
    let wi = -1;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (s.shape > FIT_MARGIN * tol && milli(s.k0[0], s.k1[0]) >= 2 * KEY_GAP_MILLI && (wi < 0 || s.shape > segs[wi].shape)) wi = i;
    }
    if (wi < 0) break;
    const { a, b } = segs[wi];
    const beat = Math.min(r3(b.beat - KEY_GAP), Math.max(r3(a.beat + KEY_GAP), r3((a.beat + b.beat) / 2)));
    const mid: Knot = { t: beat / L, beat };
    segs.splice(wi, 1, segment(a, mid), segment(mid, b));
  }

  const keys: KfPoint[] = segs.map((s) => s.k0);
  keys.push(segs[segs.length - 1].k1);
  const offGrid = (k: Knot) => k.t !== k.beat / L;
  const maxError = Math.max(...segs.map((s) => (s.shape <= FIT_MARGIN * tol && !offGrid(s.a) && !offGrid(s.b) ? s.shape : error(s, REPORT_READS, true))));
  return { keys, maxError, range: [lo, hi] };
}

/** The time manimgx's smooth reaches `y` (0 < y < 1): its logistic solved — where a flash's window meets an end of its path. */
export function smoothInverse(y: number): number {
  const logistic = SIGMOID_0 + y * (1 - 2 * SIGMOID_0);
  return 0.5 + Math.log(logistic / (1 - logistic)) / INFLECTION;
}

// ---------- the animations [0.58.0] ----------

/** One lane of an animation: what it carries, as a curve of the animation's own time 0…1, and how it is fitted. */
export interface AnimationLane { role: string; f: RateFunction; fit?: Omit<RateCurveOptions, 'length'> }
/** A manimgx animation (motion.py) as lanes: its class, its default run time in seconds, and each lane's curve. */
export interface AnimationCurve { cls: string; seconds: number; lanes: readonly AnimationLane[] }

/** ShowPassingFlash's window [a, b] = [(1 + w)·s − w, (1 + w)·s] of the path, clipped to it: the head is b, the tail a. */
const flashHead = (w: number): RateFunction => (t) => Math.min(1, (1 + w) * smooth(t));
const flashTail = (w: number): RateFunction => (t) => Math.max(0, (1 + w) * smooth(t) - w);
/** ApplyWave's bump at relative x = r (time_width 1, one ripple): there_and_back of how far the front, 2·s, has passed r. */
const waveAt = (r: number): RateFunction => (t) => { const q = 2 * smooth(t) - r; return q > 0 && q < 1 ? thereAndBack(q) : 0; };
/** Broadcast's ripple k of 5: a 1 s Restore at lag 0.2, the layout stretched to 3 s — each ripple's smooth over [k/9, (k + 5)/9]. */
const ripple = (k: number): RateFunction => (t) => smooth(Math.min(1, Math.max(0, (t - k / 9) * 9 / 5)));

/**
 * manimgx's animation presets that lanes can carry, at their default run times, each lane the scalar the animation
 * moves — normalised where manimgx's own value is no 0…1 (a scale, an angle, a distance: the preset's description
 * says what 0 and 1 stand for). Blink is a square wave of keys of its own (movePresets): a step is no curve to fit.
 */
export const ANIMATION_CURVES = Object.freeze({
  FadeIn: { cls: 'FadeIn', seconds: 1, lanes: [{ role: 'Value', f: smooth, fit: { marks: [0.5] } }] },
  FadeOut: { cls: 'FadeOut', seconds: 1, lanes: [{ role: 'Value', f: (t: number) => 1 - smooth(t), fit: { marks: [0.5] } }] },
  Indicate: { cls: 'Indicate', seconds: 1, lanes: [{ role: 'Value', f: thereAndBack, fit: { marks: [0.5] } }] },
  Wiggle: { cls: 'Wiggle', seconds: 2, lanes: [
    { role: 'Swell', f: (t: number) => thereAndBack(smooth(t)), fit: { marks: [0.5] } },
    { role: 'Rock', f: (t: number) => 0.5 + 0.5 * thereAndBack(smooth(t)) * Math.sin(6 * PI * smooth(t)), fit: { turns: true, absolute: true } },
  ] },
  Flash: { cls: 'Flash', seconds: 1, lanes: [
    { role: 'Head', f: flashHead(1), fit: { marks: [0.5] } },
    { role: 'Tail', f: flashTail(1), fit: { marks: [0.5] } },
  ] },
  Circumscribe: { cls: 'Circumscribe', seconds: 1, lanes: [
    { role: 'Head', f: flashHead(0.3), fit: { corners: [smoothInverse(1 / 1.3)] } },
    { role: 'Tail', f: flashTail(0.3), fit: { corners: [smoothInverse(0.3 / 1.3)] } },
  ] },
  ShowPassingFlash: { cls: 'ShowPassingFlash', seconds: 1, lanes: [
    { role: 'Head', f: flashHead(0.1), fit: { corners: [smoothInverse(1 / 1.1)] } },
    { role: 'Tail', f: flashTail(0.1), fit: { corners: [smoothInverse(0.1 / 1.1)] } },
  ] },
  DrawBorderThenFill: { cls: 'DrawBorderThenFill', seconds: 2, lanes: [
    { role: 'Border', f: (t: number) => Math.min(1, 2 * doubleSmooth(t)), fit: { marks: [0.25, 0.5] } },
    { role: 'Fill', f: (t: number) => Math.max(0, 2 * doubleSmooth(t) - 1), fit: { marks: [0.5, 0.75] } },
  ] },
  Write: { cls: 'Write', seconds: 1, lanes: [
    { role: 'Border', f: (t: number) => Math.min(1, 2 * t), fit: { marks: [0.5] } },
    { role: 'Fill', f: (t: number) => Math.max(0, 2 * t - 1), fit: { marks: [0.5] } },
  ] },
  SpiralIn: { cls: 'SpiralIn', seconds: 1, lanes: [
    { role: 'Radius', f: (t: number) => 1 - smooth(t), fit: { marks: [0.5] } },
    { role: 'Orbit', f: smooth, fit: { marks: [0.5] } },
    { role: 'Opacity', f: (t: number) => Math.min(1, smooth(t) / 0.3), fit: { corners: [smoothInverse(0.3)] } },
  ] },
  FocusOn: { cls: 'FocusOn', seconds: 2, lanes: [
    { role: 'Iris', f: (t: number) => 1 - smooth(t), fit: { marks: [0.5] } },
    { role: 'Dim', f: (t: number) => 0.2 * smooth(t), fit: { marks: [0.5], absolute: true } },
  ] },
  Broadcast: { cls: 'Broadcast', seconds: 3, lanes: [0, 1, 2, 3, 4].map((k) => ({
    role: `Ripple ${k + 1}`, f: ripple(k), fit: { corners: [k / 9, (k + 5) / 9].filter((t) => t > 0 && t < 1), marks: [(k + 2.5) / 9] },
  })) },
  ApplyWave: { cls: 'ApplyWave', seconds: 2, lanes: [0, 0.25, 0.5, 0.75, 1].map((r, i) => ({
    role: `Point ${i + 1}`, f: waveAt(r), fit: { corners: [r / 2, (r + 0.5) / 2, (r + 1) / 2].filter((x) => x > 0 && x < 1).map(smoothInverse) },
  })) },
  Rotating: { cls: 'Rotating', seconds: 5, lanes: [{ role: 'Value', f: (t: number) => t }] },
} satisfies Record<string, AnimationCurve>);

export type AnimationName = keyof typeof ANIMATION_CURVES;
/** manimgx's seconds as beats: at 120 BPM a second is two beats. */
export const BEATS_PER_SECOND = 2;
