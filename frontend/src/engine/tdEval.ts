/**
 * TOUCHDESIGNER BRIDGE — how TouchDesigner plays the keys StruKture bakes, as measured in TouchDesigner 2025.33230 and
 * kept in touchdesigner/Struks_TD_kit/tests/fixtures/timeline/td_keys_golden.json (tdEval.test holds this file to
 * every sample there):
 *
 *   - a key at t seconds sits at frame x = 1 + rate·t, held as float32 (rate = the scene COMP's time rate);
 *   - the function of the segment that STARTS at a key — constant, linear, or cubic: a Hermite whose start and end
 *     slopes are the key's inSlope and outSlope (value units per second; TouchDesigner's are per frame);
 *   - before the first key the first value; after the last key the last segment's END value (a constant last segment
 *     keeps the key before it — the last key's own value is never reached, which is why every bake ends on a closing
 *     key);
 *   - TouchDesigner samples that curve at whole frames only and blends linearly between two frames: a step spreads
 *     over one frame, and between frames the value is a straight line;
 *   - the time index passes through a float32 CHOP (and is clamped at 0); the frame index is computed in double from
 *     that float32 time;
 *   - the whole frames are those of the scene's range, 0 … rate·end (end: the Animation COMP's range end, which the
 *     Strukture Timeline component sets to the scene's last key or its length, whichever is later, plus
 *     TD_SCENE_PAD_SECONDS — tdSceneEnd). TouchDesigner cuts that range into a whole number of samples, ceil(rate·end):
 *     when rate·end is not a whole number the samples are spread over it, and frame position j is the curve at
 *     j·rate·end / ceil(rate·end) — a little before j, more and more through the scene. Measured live: a scene ending at
 *     200.129875 s (12007.7925 frames) played frame position 6226 0.108 frames late and 10876 0.188 late (a step whose key
 *     sat 0.065 frame before frame 6265 showed its old value on that frame); 314.7325 s, 18091 0.047 late (a smooth fade
 *     read 0.500314 at 300 s for 0.5); 242.5 s (14550 frames) exact. So every bake ends its channels where the range
 *     comes out whole (tdBake).
 *
 * Pure: no store, no DOM.
 */
import type { TdFn, TdKeyTuple } from './tdProtocol';

export interface TdKey { t: number; v: number; fn: TdFn; inSlope?: number; outSlope?: number }

/** the frame a scene's 0 s sits on (TouchDesigner's xOrigin) */
export const TD_X_ORIGIN = 1;

/** Where TouchDesigner puts a key at `t` seconds: its float32 frame. */
export const tdKeyX = (t: number, rate: number): number => Math.fround(TD_X_ORIGIN + rate * t);

/** the Strukture Timeline component's range end: this long after the scene's last key or its length (strukture_timeline.py) */
export const TD_SCENE_PAD_SECONDS = 10;

/** The range end (seconds) the component gives a scene whose channels end at `lastKeyTimes`, of `length` seconds. */
export function tdSceneEnd(lastKeyTimes: readonly number[], length: number | null | undefined): number {
  return Math.max(...lastKeyTimes, length ?? 0) + TD_SCENE_PAD_SECONDS;
}

export function fromTuples(k: readonly TdKeyTuple[]): TdKey[] {
  return k.map((x) => (x[2] === 'cubic' ? { t: x[0], v: x[1], fn: x[2], inSlope: x[3] ?? 0, outSlope: x[4] ?? 0 } : { t: x[0], v: x[1], fn: x[2] }));
}

export function toTuples(k: readonly TdKey[]): TdKeyTuple[] {
  return k.map((x) => (x.fn === 'cubic' ? [x.t, x.v, x.fn, x.inSlope ?? 0, x.outSlope ?? 0] : [x.t, x.v, x.fn]));
}

export interface TdEvaluator {
  /** TouchDesigner's output at scene time `t` seconds (float32 index, whole frames blended) */
  at(t: number): number;
  /** what TouchDesigner shows at frame k (k = 0 at the scene's 0 s): the curve where it samples that frame */
  frame(k: number): number;
  /** the curve itself at frame position x (x = 1 + rate·t, not snapped to a frame) */
  curve(x: number): number;
}

/**
 * The keys as TouchDesigner holds them at `rate`, ready to sample many times (a binary search per sample). With `end`
 * (the scene's range end, tdSceneEnd) the frames are spread over the range as TouchDesigner spreads them, and the index
 * stops at its end; without it every frame sits on its whole position (a range of a whole number of frames).
 */
export function makeTdEvaluator(keys: readonly TdKey[], rate: number, end?: number): TdEvaluator {
  const n = keys.length;
  const xs = keys.map((k) => tdKeyX(k.t, rate));
  const ys = keys.map((k) => k.v);
  // the last segment's function decides what is held after the last key
  const tailHold = n >= 2 && keys[n - 2].fn === 'constant' ? ys[n - 2] : n ? ys[n - 1] : 0;
  const curve = (x: number): number => {
    if (!n) return 0;
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return tailHold;
    let lo = 0, hi = n - 2;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (xs[mid] <= x) lo = mid; else hi = mid - 1; }
    const k = keys[lo];
    if (k.fn === 'constant') return ys[lo];
    const L = xs[lo + 1] - xs[lo];
    const u = (x - xs[lo]) / L;
    if (k.fn === 'linear') return ys[lo] + (ys[lo + 1] - ys[lo]) * u;
    const u2 = u * u, u3 = u2 * u;
    const m0 = (k.inSlope ?? 0) / rate, m1 = (k.outSlope ?? 0) / rate;
    return (2 * u3 - 3 * u2 + 1) * ys[lo] + (u3 - 2 * u2 + u) * L * m0 + (-2 * u3 + 3 * u2) * ys[lo + 1] + (u3 - u2) * L * m1;
  };
  // the range: rate·end frames in ceil(rate·end) samples — whole frame position j holds the curve at j·spread, the
  // spread and the position held as float32 (a key 0.0022 frame past a position stretched 0.048 frame back played on
  // it, live, as float32 has it and double does not)
  const span = end !== undefined && Number.isFinite(end) && end > 0 ? rate * end : null;
  const spread = span === null ? 1 : Math.fround(span / Math.ceil(span));
  const sample = spread === 1 ? curve : (j: number) => curve(Math.fround(j * spread));
  const at = (t: number): number => {
    let x = TD_X_ORIGIN + rate * Math.max(0, Math.fround(t));
    if (span !== null && x > span) x = span;
    const k = Math.floor(x);
    const f = x - k;
    return (1 - f) * sample(k) + f * sample(k + 1);
  };
  return { at, frame: (k) => sample(TD_X_ORIGIN + k), curve };
}

/** TouchDesigner's value of `keys` at scene time `t` seconds, keyed at `rate` frames per second. */
export function tdEval(keys: readonly TdKey[], t: number, rate: number): number {
  return makeTdEvaluator(keys, rate).at(t);
}

/** What TouchDesigner shows at frame k (k = 0 at the scene's 0 s). */
export function tdFrameValue(keys: readonly TdKey[], k: number, rate: number): number {
  return makeTdEvaluator(keys, rate).frame(k);
}
