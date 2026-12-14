/**
 * TOUCHDESIGNER BRIDGE › BAKE — a KEYFRAMES lane as TouchDesigner's own keys, audited before they are sent.
 *
 * TouchDesigner samples a key curve at whole frames of the scene's rate and blends linearly between two frames
 * (tdEval.ts, measured). So what it shows is decided by the curve's value at each frame, and nothing else: a bake is
 * right when, at every frame k (time k / rate), the curve equals the lane there. This baker keys the lane on that grid,
 * from the LightAct baker's analytic model (lightactBake.buildLaneModel: pieces in song seconds — held values, eased
 * cubics split at keys, tempo changes and mood kinks, and a short window before every jump):
 *
 *   a held value   one CONSTANT key on the piece's first frame — exact
 *   linear         LINEAR keys on the piece's first and last frames — exact (corners fall between frames)
 *   an ease        every ease StruKture has is a cubic in time, so one CUBIC key on the first frame with the piece's own
 *                  slopes at both ends (TouchDesigner's cubic is a Hermite, TD_CUBIC_EXACT) reproduces it; checked at
 *                  every frame, else LINEAR keys on frames, halved until the exact chord error is inside the target
 *   a jump         the frames around it take the lane's own values, and a key between the last frame before the jump and
 *                  the first after it carries the new value after a CONSTANT key: on the jump's own time when that is a
 *                  quarter frame or more from both frames (JUMP_MARGIN), else a quarter frame inside — what TouchDesigner
 *                  shows does not depend on where between the two frames the key sits, and a key a hair before a frame
 *                  is one that anything moving TouchDesigner's frames a little would carry across it
 *
 * Keys on whole frames sit exactly where they were meant (an integer is exact in float32), so the float32 key
 * positions TouchDesigner holds move nothing that is sampled. Every channel ends with a closing key holding its value
 * (TouchDesigner holds the last segment's end after the keys, and a constant last segment would otherwise keep the key
 * before it), on the first whole second TD_CLOSING_SECONDS or more after the song's end (tdClosingTime): the component
 * ends the scene's range 10 s after its last key, and TouchDesigner spreads the frames of a range that is not a whole
 * number of frames over it — measured live, a scene ending at 200.129875 s played frame 6265 a frame late and one ending
 * at 314.7325 s read a fade 3e-4 off at 300 s (tdEval). A whole second makes the range whole, exactly.
 *
 * The audit: at every frame of the song, TouchDesigner's value (float32, clamped by the parameter's range when it has
 * one, its frames where the scene's range puts them) against the lane playback plays (evaluateScalarSorted, moods and
 * all, mapped the same way): the target is 1e-4 of the binding's range. A miss within 2 ms of one of the lane's own jumps is counted (`timed`) — where a jump falls
 * within a rounding of a frame the two cannot agree on which side that frame is — never hidden. What TouchDesigner
 * shows BETWEEN frames (a straight line from frame to frame) is reported as `betweenFrames`, information only.
 *
 * Pure: no store, no DOM, no engine globals.
 */
import { BakeError, buildLaneModel, chordError, evalPiece, verifyLaneModel, type LaneModel, type LanePiece } from './lightactBake';
import { easeSlope, evaluateScalarSorted, MIN_SEGMENT_BEATS, segmentMode, type EvalMood, type EvalTiming, type EvalTrack } from './parameterEvaluation';
import { beatToSeconds } from './tempoMap';
import { choiceSwitches, disguiseBand } from './disguiseBake';
import { makeTdEvaluator, tdSceneEnd, TD_SCENE_PAD_SECONDS, type TdKey } from './tdEval';
import type { TdFn, TdParKind, TdSceneReference } from './tdProtocol';

export const TD_BAKER_VERSION = 'strukture.td-bake.1';
/** the bound at every frame, as a share of the binding's range (the LightAct export's) */
export const TD_TARGET = 1e-4;
/** TouchDesigner's cubic() is a Hermite on the keys' slopes (td_keys_golden.json `cubicIsHermite`, measured) */
export const TD_CUBIC_EXACT = true;
/** the closing key sits on the first whole second at least this long after the song's end (and the channel's last key) */
export const TD_CLOSING_SECONDS = 1;
/** the window the lane model gives a jump (seconds): the frames inside it take the lane's own values */
const JUMP_WINDOW = 1e-4;
/** a jump's key keeps this far (frames) from the frames before and after it */
const JUMP_MARGIN = 0.25;
/** a miss this close to one of the lane's jumps is counted, not thrown (seconds) */
const NEAR_JUMP = 0.002;
/** the most integers an int parameter may bake as choices */
const MAX_INT_CHOICES = 10000;

export interface TdValueTarget {
  /** the lane as the app shows it, for messages (default: its name, else its id) */
  label?: string;
  /** the lane's 0 and 1 in the parameter's units (lo may be above hi: the parameter runs backwards) */
  lo: number;
  hi: number;
  /** the parameter's clamp (TouchDesigner holds it inside), when it has one */
  range?: readonly [number, number] | null;
  /** song seconds baked: 0 … durationSec */
  durationSec: number;
  /** frames per second TouchDesigner keys the scene at (its time rate) */
  rate: number;
  /** false: report a missed target in worstError / misses instead of throwing (diagnostics) */
  strict?: boolean;
  /** false: linear keys only, never TouchDesigner's cubic (default TD_CUBIC_EXACT) */
  cubic?: boolean;
}

export interface TdBakedValue {
  keys: TdKey[];
  /** keys that start a TouchDesigner cubic segment */
  cubicKeys: number;
  /** worst |TouchDesigner − lane| over the frames, as a share of |hi − lo| (timed frames left out) */
  worstError: number;
  /** song seconds where it is */
  worstAt: number;
  /** frames within 2 ms of one of the lane's jumps whose error is over the target */
  timed: number;
  /** frames anywhere else whose error is over the target (a strict bake throws on the first) */
  misses: number;
  /** the lane's jumps (and how many of them went out as part of the jump after them) */
  jumps: number;
  mergedJumps: number;
  sourceKeys: number;
  /** frames judged */
  samples: number;
  /** worst |TouchDesigner − lane| halfway between frames, away from jumps, as a share of the range — information only */
  betweenFrames: number;
}

interface Proto { t: number; x: number; v: number; fn: TdFn; inSlope?: number; outSlope?: number }

const f32buf = new Float32Array(1);
const i32buf = new Int32Array(f32buf.buffer);
/** the next float32 above a non-negative float32 */
function nextUp32(v: number): number {
  f32buf[0] = v;
  if (f32buf[0] === 0) { i32buf[0] = 1; return f32buf[0]; }
  i32buf[0] += 1;
  return f32buf[0];
}

/** the first frame after `at` seconds (a key's own time still plays the segment before it) */
function firstFrameAfter(at: number, rate: number): number {
  let k = Math.max(0, Math.floor(at * rate + 1e-6) + 1);
  while (k > 0 && (k - 1) / rate > at) k--;
  while (k / rate <= at) k++;
  return k;
}

/**
 * A key for a change at `at` seconds: its time, and the float32 frame position TouchDesigner will hold — after every
 * frame up to `at`, before the first frame after it (x = 1 + k is frame k), JUMP_MARGIN clear of both.
 */
function keyAt(at: number, rate: number): { t: number; x: number; kNew: number } {
  return keyInto(at, firstFrameAfter(at, rate), rate);
}

/**
 * A key as near `at` seconds as it may sit between frame kNew − 1 (x = kNew) and frame kNew (x = kNew + 1): on `at`
 * when that is JUMP_MARGIN or more from both, else JUMP_MARGIN inside (exact in float32 below 2^22 frames).
 */
function keyInto(at: number, kNew: number, rate: number): { t: number; x: number; kNew: number } {
  const natural = Math.fround(1 + rate * at);
  const lo = Math.fround(kNew + JUMP_MARGIN), hi = Math.fround(kNew + 1 - JUMP_MARGIN);
  const x = natural < lo ? lo : natural > hi ? hi : natural;
  return { t: x === natural ? at : tForX(x, rate), x, kNew };
}

/**
 * Where a channel's closing key goes: the first whole second TD_CLOSING_SECONDS or more after the later of its last key
 * and the song's end. The Strukture Timeline component ends the scene's range TD_SCENE_PAD_SECONDS after the scene's
 * last key (tdSceneEnd), so rate × that end is a whole number of frames, exactly; TouchDesigner spreads the frames of a
 * range that is not over it, and the scene plays late (tdEval). At a rate that is not a whole number the key goes where
 * rate × end comes out a whole number or a hair under it (TouchDesigner counts ceil(rate × end) samples).
 */
export function tdClosingTime(lastKeyT: number, durationSec: number, rate: number): number {
  const from = Math.max(lastKeyT, durationSec) + TD_CLOSING_SECONDS;
  if (Number.isInteger(rate)) return Math.ceil(from);
  const M = Math.ceil(rate * (from + TD_SCENE_PAD_SECONDS));
  const frames = (t: number) => rate * (t + TD_SCENE_PAD_SECONDS);
  // the doubles around M / rate − pad: one whose range is M frames exactly, else the nearest under it
  const t0 = M / rate - TD_SCENE_PAD_SECONDS, step = Math.max(1, Math.abs(t0)) * Number.EPSILON / 2;
  let best = NaN;
  for (let i = -64; i <= 64; i++) {
    const t = t0 + i * step;
    if (frames(t) === M) return t;
    if (frames(t) < M && !(frames(t) <= frames(best))) best = t;
  }
  return Number.isNaN(best) ? t0 : best;
}

/** a time TouchDesigner holds at exactly the float32 frame position x */
function tForX(x: number, rate: number): number {
  const t0 = (x - 1) / rate;
  let t = t0;
  for (let i = 1; i < 64 && Math.fround(1 + rate * t) !== x; i++) t = t0 + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * Number.EPSILON * Math.max(1, Math.abs(t0));
  return t;
}

function checkTarget(name: string, id: string, o: { durationSec: number; rate: number }): void {
  if (!(o.rate > 0) || !Number.isFinite(o.rate)) throw new BakeError('INVALID_REQUEST', `${name}: TouchDesigner's time rate is not usable (${o.rate})`, id);
  if (!(o.durationSec > 0) || !Number.isFinite(o.durationSec)) throw new BakeError('INVALID_REQUEST', `${name}: the song has no length to bake`, id);
}

/** the last frame inside 0 … D */
function lastFrame(D: number, rate: number): number {
  let K = Math.floor(D * rate + 1e-9);
  while (K > 0 && K / rate > D + 1e-12) K--;
  return K;
}

/** Where the lane jumps (a STEPPED segment between different values, or two keys on one beat), in song seconds. */
function laneJumps(tr: EvalTrack, timing: EvalTiming, D: number): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < tr.keys.length; i++) {
    const [b0, v0] = tr.keys[i], [b1, v1] = tr.keys[i + 1];
    if (v0 === v1) continue;
    if (segmentMode(tr.keys[i], tr.smooth) === 'stepped' || b1 - b0 < MIN_SEGMENT_BEATS) {
      const t = beatToSeconds(timing, b1);
      if (t <= D + 1e-9) out.push(t);
    }
  }
  return out.sort((a, b) => a - b);
}

/** Is `t` within `w` seconds of one of the sorted times? */
function near(sorted: readonly number[], t: number, w: number): boolean {
  let lo = 0, hi = sorted.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < t - w) lo = mid + 1; else hi = mid; }
  return lo < sorted.length && sorted[lo] <= t + w;
}

/** d lane / dt of a cubic piece at t (lane units per second) */
function pieceSlope(p: Extract<LanePiece, { kind: 'cubic' }>, t: number): number {
  const u = ((p.B + (t - p.r) * p.k) - p.b0) / p.den;
  const [q2, q1, q0] = easeSlope(p.mode, p.tau, p.s0, p.s1);
  return p.alpha * p.delta * (p.k / p.den) * (q2 * u * u + q1 * u + q0);
}

/** Linear keys on whole frames ka…kb along one piece, each chord within `tol` (lane units) of the lane. */
function framePolyline(model: LaneModel, p: LanePiece, ka: number, kb: number, rate: number, tol: number): number[] {
  const accepted: number[] = [];
  const stack: [number, number][] = [[ka, kb]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    if (b - a <= 1 || chordError(model, a / rate, evalPiece(p, a / rate), b / rate, evalPiece(p, b / rate)) <= tol) { accepted.push(a); continue; }
    const m = (a + b) >> 1;
    stack.push([m, b], [a, m]);
  }
  accepted.sort((x, y) => x - y);
  if (accepted[accepted.length - 1] !== kb) accepted.push(kb);
  return accepted;
}

/**
 * One lane, one TouchDesigner number parameter. Throws a BakeError for a lane this baker cannot certify (keys out of
 * order or outside 0…1, a model that differs from playback, a frame that misses the target with `strict` on).
 */
export function bakeTdValue(tr: EvalTrack, timing: EvalTiming, moods: readonly EvalMood[], constant: number | undefined, o: TdValueTarget): TdBakedValue {
  const name = o.label || tr.name.trim() || tr.id;
  checkTarget(name, tr.id, o);
  if (!Number.isFinite(o.lo) || !Number.isFinite(o.hi)) throw new BakeError('INVALID_REQUEST', `${name}: its range is not a pair of numbers`, tr.id);
  const D = o.durationSec, rate = o.rate;
  const model = buildLaneModel(tr, timing, moods, D, constant, JUMP_WINDOW);
  verifyLaneModel(model, tr, timing, moods, constant);
  const span = o.hi - o.lo;
  const toField = (v: number) => o.lo + span * v;
  const scale = Math.abs(span) > 0 ? Math.abs(span) : 1;
  const tolLane = TD_TARGET * 0.5;
  const tolField = TD_TARGET * scale * 0.5;
  const useCubic = (o.cubic ?? TD_CUBIC_EXACT) && TD_CUBIC_EXACT;
  const laneAt = (t: number) => evaluateScalarSorted(tr, timing, moods, Math.min(D, Math.max(0, t)), constant);
  const K = lastFrame(D, rate);
  const ft = (k: number) => k / rate;
  const pieces = model.pieces;

  // ---- 1. every frame to its piece, and keys for each piece ----
  const keys: Proto[] = [];
  let merged = 0;
  const frameKey = (k: number, v: number, fn: TdFn, slopes?: [number, number]) => keys.push({ t: ft(k), x: 1 + k, v, fn, ...(slopes ? { inSlope: slopes[0], outSlope: slopes[1] } : {}) });
  let kNext = 0;
  for (let pi = 0; pi < pieces.length; pi++) {
    const p = pieces[pi];
    const last = pi === pieces.length - 1;
    const tEnd = last ? Infinity : p.kind === 'ramp' ? Math.max(p.t1, p.at) : p.t1;
    const ka = kNext;
    // (a frame exactly at a jump plays the value before it: it is the jump's)
    while (kNext <= K && (ft(kNext) < tEnd || (p.kind === 'ramp' && ft(kNext) <= p.at))) kNext++;
    const kb = kNext - 1;
    if (p.kind === 'ramp') {
      // a jump: the frames in its window take the lane's own values, and a key on the jump carries the new value
      const j = keyAt(p.at, rate);
      const next = pieces[pi + 1];
      for (let k = ka; k <= kb && k < j.kNew; k++) frameKey(k, toField(laneAt(ft(k))), 'linear');
      // two jumps TouchDesigner cannot hold apart (no frame between them): the later one stands
      while (keys.length && keys[keys.length - 1].x >= j.x) { keys.pop(); merged++; }
      if (keys.length) keys[keys.length - 1].fn = 'constant';
      keys.push({ t: j.t, x: j.x, v: toField(p.v1), fn: next?.kind === 'const' ? 'constant' : 'linear' });
      for (let k = Math.max(ka, j.kNew); k <= kb; k++) frameKey(k, toField(laneAt(ft(k))), 'linear');
      continue;
    }
    if (ka > kb) continue;                                                       // a piece no frame samples
    if (p.kind === 'const') { frameKey(ka, toField(p.value), 'constant'); continue; }
    const at = (k: number) => toField(evalPiece(p, ft(k)));
    if (p.mode === 'linear' || kb - ka < 2) {
      frameKey(ka, at(ka), 'linear');
      if (kb > ka) frameKey(kb, at(kb), 'linear');
      continue;
    }
    if (useCubic) {
      const s0 = span * pieceSlope(p, ft(ka)), s1 = span * pieceSlope(p, ft(kb));
      const va = at(ka), vb = at(kb), L = kb - ka, m0 = s0 / rate, m1 = s1 / rate;
      let fits = Number.isFinite(s0) && Number.isFinite(s1);
      for (let k = ka + 1; fits && k < kb; k++) {
        const u = (k - ka) / L, u2 = u * u, u3 = u2 * u;
        const h = (2 * u3 - 3 * u2 + 1) * va + (u3 - 2 * u2 + u) * L * m0 + (-2 * u3 + 3 * u2) * vb + (u3 - u2) * L * m1;
        if (!(Math.abs(h - at(k)) <= tolField)) fits = false;
      }
      if (fits) { frameKey(ka, va, 'cubic', [s0, s1]); frameKey(kb, vb, 'linear'); continue; }
    }
    for (const k of framePolyline(model, p, ka, kb, rate, tolLane)) frameKey(k, at(k), 'linear');
  }

  // ---- 2. lean: equal held neighbours are one key; a linear key on the line through its neighbours goes ----
  const lean: Proto[] = [];
  for (const k of keys) {
    const prev = lean[lean.length - 1];
    if (prev && prev.fn === 'constant' && k.fn === 'constant' && Math.fround(prev.v) === Math.fround(k.v)) continue;
    lean.push(k);
  }
  for (let i = lean.length - 2; i >= 1; i--) {
    const a = lean[i - 1], k = lean[i], b = lean[i + 1];
    if (a.fn !== 'linear' || k.fn !== 'linear') continue;
    const onLine = a.v + (b.v - a.v) * (k.x - a.x) / (b.x - a.x);
    if (Math.abs(onLine - k.v) <= 1e-12 * scale && Number.isInteger(a.x) && Number.isInteger(k.x) && Number.isInteger(b.x)) lean.splice(i, 1);
  }
  for (let i = 1; i < lean.length; i++) {
    if (!(lean[i].x > lean[i - 1].x) || !(lean[i].t > lean[i - 1].t)) throw new BakeError('INTERNAL', `${name}: two keys landed on one place at ${lean[i].t.toFixed(6)} s — please report this lane`, tr.id, lean[i].t);
  }
  // ---- 3. the instant at 0 s plays the first key's value (keys stacked on its beat): frame 0 gets it, and the curve
  // after it starts one float32 step later ----
  const at0 = toField(laneAt(0));
  if (lean[0].x === 1 && Math.abs(at0 - lean[0].v) > tolField * 1e-3) {
    const x1 = nextUp32(1);
    if (lean.length > 1 && lean[1].x <= x1) lean[0] = { t: 0, x: 1, v: at0, fn: 'constant' };
    else lean.splice(0, 1, { t: 0, x: 1, v: at0, fn: 'constant' }, { ...lean[0], t: tForX(x1, rate), x: x1 });
  }
  // ---- 4. the closing key: the last value held, on a whole second after the song (the scene's range comes out whole) ----
  const tail = lean[lean.length - 1];
  lean[lean.length - 1] = { t: tail.t, x: tail.x, v: tail.v, fn: 'constant' };
  const close = tdClosingTime(tail.t, D, rate);
  lean.push({ t: close, x: Math.fround(1 + rate * close), v: tail.v, fn: 'constant' });
  const out: TdKey[] = lean.map((k) => (k.fn === 'cubic' ? { t: k.t, v: k.v, fn: k.fn, inSlope: k.inSlope, outSlope: k.outSlope } : { t: k.t, v: k.v, fn: k.fn }));

  // ---- 5. the audit: TouchDesigner at every frame (of the scene's range) against the lane playback plays ----
  const ev = makeTdEvaluator(out, rate, tdSceneEnd([close], D));
  const range = o.range ?? null;
  const rlo = range ? Math.min(range[0], range[1]) : -Infinity, rhi = range ? Math.max(range[0], range[1]) : Infinity;
  const clampF = (v: number) => Math.min(rhi, Math.max(rlo, v));
  const jumpTimes = laneJumps(tr, timing, D);
  let worst = 0, worstAt = 0, timed = 0, misses = 0, samples = 0;
  for (let k = 0; k <= K; k++) {
    const t = ft(k);
    const err = Math.abs(clampF(Math.fround(ev.frame(k))) - clampF(toField(laneAt(t)))) / scale;
    samples++;
    if (!(err <= TD_TARGET)) {
      if (near(jumpTimes, t, NEAR_JUMP)) { timed++; continue; }
      misses++;
    }
    if (!(err <= worst)) { worst = Number.isNaN(err) ? Infinity : err; worstAt = t; }
  }
  let between = 0;
  for (let k = 0; k < K; k++) {
    if (near(jumpTimes, (k + 0.5) / rate, 0.5 / rate + 1e-9)) continue;
    const tm = Math.fround((k + 0.5) / rate);
    const err = Math.abs(clampF(ev.at(tm)) - clampF(toField(laneAt(tm)))) / scale;
    if (err > between) between = err;
  }
  if (!(worst <= TD_TARGET) && o.strict !== false) {
    throw new BakeError('FIDELITY_LIMIT', `${name}: TouchDesigner's keys would differ from the lane by ${(worst * 100).toPrecision(2)} % of the range at ${worstAt.toFixed(3)} s — please report this lane`, tr.id, worstAt);
  }
  return {
    keys: out, cubicKeys: out.filter((k) => k.fn === 'cubic').length, worstError: worst, worstAt, timed, misses,
    jumps: model.steps.length, mergedJumps: model.mergedJumps + merged, sourceKeys: model.sourceKeys, samples, betweenFrames: between,
  };
}

// ---------- CHOICE: toggles, integers and menus ----------

export interface TdChoiceTarget {
  /** the lane as the app shows it, for messages (default: its name, else its id) */
  label?: string;
  /** the value TouchDesigner gets in each band (0…1 cut into values.length equal bands) */
  values: readonly number[];
  durationSec: number;
  rate: number;
}
export interface TdBakedChoice {
  keys: TdKey[];
  /** band changes TouchDesigner shows */
  switches: number;
  sourceKeys: number;
}

/**
 * The values a toggle, an integer or a menu parameter takes, band by band: a toggle 0 and 1, an integer every whole
 * number from lo to hi (either way round), a menu its entries' indices. null for a float (a value, not a choice).
 */
export function tdChoiceValues(kind: TdParKind, lo: number, hi: number, menu?: readonly string[]): number[] | null {
  if (kind === 'toggle') return [0, 1];
  if (kind === 'menu') return (menu ?? []).map((_, i) => i);
  if (kind === 'int') {
    const a = Math.round(lo), b = Math.round(hi);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return [];
    if (Math.abs(b - a) + 1 > MAX_INT_CHOICES) throw new BakeError('INVALID_REQUEST', `an integer range of ${Math.abs(b - a) + 1} whole numbers is too wide to bake step by step — set a narrower range (at most ${MAX_INT_CHOICES})`);
    const step = b >= a ? 1 : -1;
    const out: number[] = [];
    for (let v = a; step > 0 ? v <= b : v >= b; v += step) out.push(v);
    return out;
  }
  return null;
}

/**
 * When the lane changes band, as TouchDesigner shows it: the band at every frame decides, a CONSTANT key where it
 * changes from one frame to the next, the band's value on it. The key sits on the switch's own time (lightactBake's
 * model: a step AT the step, an eased piece where it crosses a band edge) when that falls a quarter frame or more inside
 * the two frames, else a quarter frame inside (halfway when the model has no switch there); switches with no frame
 * between them are one, the later wins — TouchDesigner never shows what lies between. After the last frame the lane's
 * band at the song's end is held, closed on a whole second after the song as bakeTdValue's.
 */
export function bakeTdChoice(tr: EvalTrack, timing: EvalTiming, moods: readonly EvalMood[], constant: number | undefined, o: TdChoiceTarget): TdBakedChoice {
  const name = o.label || tr.name.trim() || tr.id;
  checkTarget(name, tr.id, o);
  const count = o.values.length;
  if (!(count >= 1)) throw new BakeError('INVALID_REQUEST', `${name}: a choice needs at least one option`, tr.id);
  const D = o.durationSec, rate = o.rate;
  const model = buildLaneModel(tr, timing, moods, D, constant, JUMP_WINDOW);
  verifyLaneModel(model, tr, timing, moods, constant);
  const K = lastFrame(D, rate);
  const bandAt = (t: number) => disguiseBand(evaluateScalarSorted(tr, timing, moods, t, constant), count);
  const raw = choiceSwitches(model, count).filter((s) => s.seconds <= D);
  let r = 0;
  /** the last switch to `band` in [a, b] seconds (a step's band starts after its time, an edge's at it) */
  const switchIn = (a: number, b: number, band: number): number | null => {
    let found: number | null = null;
    while (r < raw.length && raw[r].seconds < a) r++;
    for (let i = r; i < raw.length && raw[i].seconds <= b; i++) if (raw[i].band === band) found = raw[i].seconds;
    return found;
  };
  const bands: number[] = [];
  for (let k = 0; k <= K; k++) bands.push(bandAt(k / rate));
  const keys: TdKey[] = [{ t: 0, v: o.values[bands[0]], fn: 'constant' }];
  for (let k = 1; k <= K; k++) {
    if (bands[k] === bands[k - 1]) continue;
    const s = switchIn((k - 1) / rate, k / rate, bands[k]);
    keys.push({ t: keyInto(s ?? (k - 0.5) / rate, k, rate).t, v: o.values[bands[k]], fn: 'constant' });
  }
  const endBand = bandAt(D);
  if (endBand !== bands[K]) {
    const s = switchIn(K / rate, D, endBand) ?? D;
    keys.push({ t: keyInto(s, K + 1, rate).t, v: o.values[endBand], fn: 'constant' });
  }
  const close = tdClosingTime(keys[keys.length - 1].t, D, rate);
  keys.push({ t: close, v: keys[keys.length - 1].v, fn: 'constant' });
  // what TouchDesigner shows at every frame is the lane's band (exact: whole numbers, constant keys)
  const ev = makeTdEvaluator(keys, rate, tdSceneEnd([close], D));
  for (let k = 0; k <= K; k++) {
    if (ev.frame(k) !== o.values[bands[k]]) {
      throw new BakeError('FIDELITY_LIMIT', `${name}: TouchDesigner would show ${ev.frame(k)} at ${(k / rate).toFixed(3)} s where the lane picks ${o.values[bands[k]]} — please report this lane`, tr.id, k / rate);
    }
  }
  return { keys, switches: keys.length - 2, sourceKeys: model.sourceKeys };
}

// ---------- what a bake sends beside the keys: the lanes' reference curves (tdProtocol.ts' TdSceneReference) ----------

/** the most base64 the reference curves of one scene may take before they are decimated */
export const TD_REFERENCE_MAX_B64 = 8 * 1024 * 1024;

/** Float32 values, little-endian, as base64. */
export function float32Base64(values: ArrayLike<number>): string {
  const bytes = new Uint8Array(values.length * 4);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < values.length; i++) view.setFloat32(i * 4, values[i], true);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** base64 of little-endian float32s back to numbers. */
export function base64Float32(b64: string): Float32Array {
  const bin = atob(b64);
  const view = new DataView(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) view.setUint8(i, bin.charCodeAt(i));
  const out = new Float32Array(bin.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

/**
 * The reference curves of a scene: `frame(k)` is a channel's value at frame k of the song (0 … its last frame inside
 * durationSec), `clamp` the parameter's own range; `closingTime` the scene's closing key (the latest of its channels').
 */
export function tdSceneReference(
  channels: readonly { id: string; frame: (k: number) => number; clamp: [number, number] | null }[],
  o: { rate: number; durationSec: number; closingTime: number; maxB64?: number },
): TdSceneReference {
  const K = lastFrame(o.durationSec, o.rate);
  const N = Math.max(K, Math.floor(o.rate * o.closingTime + 1e-9));
  const max = o.maxB64 ?? TD_REFERENCE_MAX_B64;
  const b64Len = (n: number) => 4 * Math.ceil((4 * n) / 3);
  let step = 1;
  while (step < N && channels.length * b64Len(Math.floor(N / step) + 1) > max) step *= 2;
  const n = Math.floor(N / step) + 1;
  const out: Record<string, string> = {};
  for (const c of channels) {
    const lo = c.clamp ? Math.min(c.clamp[0], c.clamp[1]) : -Infinity, hi = c.clamp ? Math.max(c.clamp[0], c.clamp[1]) : Infinity;
    const values = new Float32Array(n);
    for (let i = 0; i < n; i++) values[i] = Math.min(hi, Math.max(lo, c.frame(Math.min(K, i * step))));
    out[c.id] = float32Base64(values);
  }
  return { rate: o.rate, start: 0, ...(step > 1 ? { step } : {}), channels: out };
}
