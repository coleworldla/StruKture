/**
 * Bake a keyframe lane into the piecewise-linear keys LightAct stores — with a proven bound.
 *
 * LightAct's native curve keys are `[normalised time, normalised value, sentinel, mode]` joined by
 * straight lines. A StruKture lane is smoothstep / ease-in / ease-out / linear segments in BEATS,
 * on a piecewise tempo map, reshaped by the captured mood stack. This module
 *
 *  1. derives an analytic model of the lane from the frozen snapshot: pieces in song seconds, each
 *     a constant or `alpha * (v0 + delta * P(u(t))) + beta` with P a cubic in u and u affine in t.
 *     Pieces split at source keys, tempo changes and the times a mood's clamp engages, so inside a
 *     piece the lane IS one cubic;
 *  2. proves the model against the evaluator playback uses (`evaluateScalar`) — a lane whose
 *     model disagrees is refused instead of approximated;
 *  2b. a STEPPED jump is a discontinuity, and the continuous error bound cannot cover one (a time
 *     grid shifts the boundary, and for that instant the error is the whole jump). It is exported
 *     under a SEPARATE, stated criterion [0.19.3]: a straight ramp `stepRampSeconds` long that ends
 *     at the step's time, its ends on LightAct's own time grid — all linear keys, the one native
 *     mode whose playback was measured (native Hold is stored, but how it plays at the boundary
 *     was not). Inside that window (plus a guard of a few grid steps) the value goes from the old
 *     to the new one and the 1e-4 bound is NOT claimed; everywhere else it is, unchanged;
 *  2c. LightAct stores a key's TIME as a float32 share of the layer, so a key can only sit on a grid
 *     of ~6e-8 of the layer (10 µs on a 170 s layer), and a Save moves it by about as much again. A
 *     corner of the lane lies BETWEEN two grid points, and on a ramp steeper than ~20 / s (0 → 1 in
 *     under 50 ms) that alone is more than 1e-4 in VALUE for those few microseconds — whatever keys
 *     are chosen. Such a lane used to be refused; it is exported under the bound stated in TIME
 *     [0.20.4]: at every moment the exported value is within the error target of the lane's value at
 *     a moment no more than `timingSeconds` (4e-7 of the layer: 68 µs on 170 s) earlier or later.
 *     Where the lane is gentle that is the old statement (the shift is zero); it is only ever used
 *     where the value bound cannot be met, and how often is counted (`timedChords`);
 *  3. subdivides in the native coordinate grid (quantise x first, re-evaluate the source at that
 *     representable time, then quantise y) until the exact maximum of |source − chord|, found
 *     from the cubic's critical points, is inside the budget — end points or mid points alone miss
 *     a smoothstep's maximum error entirely;
 *  4. audits the final tuples twice: as written, and after one modelled native Save (LightAct
 *     truncates float32 coordinates to eight decimals when it saves, which shifts steep ramps).
 *
 * Pure: no store, no DOM, no engine globals. It runs in lightactBake.worker.ts and in the tests.
 * `serializeCoordinate` / `savedCoordinate` port the measured transforms of the vendored Python
 * adapter and are pinned to it by golden values (JavaScript's toFixed rounds ties the other way).
 */
import { applyMoods, easeSlope, easeUnit, evaluateScalar, evaluateScalarSorted, moodKeyOf, MIN_SEGMENT_BEATS, segmentBend, segmentEase, segmentMode, snapshotConstant, type EvalMood, type EvalSnapshot, type EvalTiming, type EvalTrack, type SegmentMode } from './parameterEvaluation';
import { beatToSeconds, secondsToBeat } from './tempoMap';
import type { ExportErrorCode, PackageKey } from './lightactTypes';

export const NATIVE_SENTINEL = 4294967294;
export const BAKER_VERSION = 'strukture.lightact-bake.1';
/** share of the tolerance the subdivision may use; the rest is headroom for round-off outside this model (as the reference baker) */
const BUDGET_SHARE = 0.9;
const MODEL_AGREEMENT = 1e-9;
/** how far apart two ways of computing a beat from a time may land in double precision (beats): picoseconds */
const BEAT_ROUNDOFF = 1e-11;

/**
 * A refusal. `atSeconds` [0.25.0] is where in the layer it happened, in seconds from the layer start (= song seconds) —
 * for the export preview's JUMP; it is never written to LightAct and never part of the message, which stays word for word.
 */
export class BakeError extends Error {
  constructor(public code: ExportErrorCode, message: string, public trackId?: string, public atSeconds?: number) { super(message); this.name = 'BakeError'; }
}

// ---------- measured native serialisation ----------

export function float32(value: number): number {
  const f = Math.fround(value);
  if (!Number.isFinite(f)) throw new BakeError('INVALID_KEYS', 'a value cannot be represented as float32');
  return f;
}

/** float32 → eight decimals, round-half-even on the exact binary value → float32. `f * 1e8` is exact in a double (24 × 27 bits), so the tie test is exact. */
export function serializeCoordinate(value: number): number {
  const f = float32(value);
  const sign = f < 0 ? -1 : 1;
  const scaled = Math.abs(f) * 1e8;
  const floor = Math.floor(scaled);
  const frac = scaled - floor;
  const n = frac > 0.5 ? floor + 1 : frac < 0.5 ? floor : floor % 2 === 0 ? floor : floor + 1;
  return float32((sign * n) / 1e8);
}

/** One native Save: the float32 coordinate truncated to eight decimals. */
export function savedCoordinate(value: number): number {
  const f = float32(value);
  return float32(Math.trunc(f * 1e8) / 1e8);
}

// ---------- the mood stack as a piecewise-linear map of the sampled value ----------

export interface MoodSegment { from: number; to: number; alpha: number; beta: number }

/**
 * `applyMoods(key, v, moods)` for v in 0…1 as linear segments `alpha * v + beta`. Each mood is
 * `out + (clamp01(±gain * out + offset) − out) * weight`: linear except where its clamp engages,
 * so the stack is piecewise linear in v and its kinks are found exactly, stage by stage.
 */
export function moodMap(key: string, moods: readonly EvalMood[]): MoodSegment[] {
  let segs: MoodSegment[] = [{ from: 0, to: 1, alpha: 1, beta: 0 }];
  for (const m of moods) {
    if (m.weight <= 0) continue;
    const mod = m.mods[key];
    if (!mod) continue;
    const w = Math.max(0, Math.min(1, m.weight));
    // inner(out) = s * out + c is what the clamp sees
    const s = mod.invert ? -mod.gain : mod.gain;
    const c = mod.invert ? mod.gain + mod.offset : mod.offset;
    const next: MoodSegment[] = [];
    for (const seg of segs) {
      // inner as a function of v on this segment: s * (alpha v + beta) + c
      const ia = s * seg.alpha;
      const ib = s * seg.beta + c;
      const cuts = [seg.from, seg.to];
      if (ia !== 0) for (const edge of [0, 1]) { const v = (edge - ib) / ia; if (v > seg.from && v < seg.to) cuts.push(v); }
      cuts.sort((x, y) => x - y);
      for (let i = 0; i + 1 < cuts.length; i++) {
        const lo = cuts[i], hi = cuts[i + 1];
        if (!(hi > lo)) continue;
        const inner = ia * ((lo + hi) / 2) + ib;
        // clamp01(inner) is 0, inner or 1 on the whole sub-interval
        const ta = inner <= 0 || inner >= 1 ? 0 : ia;
        const tb = inner <= 0 ? 0 : inner >= 1 ? 1 : ib;
        next.push({ from: lo, to: hi, alpha: seg.alpha + (ta - seg.alpha) * w, beta: seg.beta + (tb - seg.beta) * w });
      }
    }
    segs = next;
  }
  return segs;
}

function moodSegmentAt(map: MoodSegment[], v: number): MoodSegment {
  for (const s of map) if (v <= s.to) return s;
  return map[map.length - 1];
}

// ---------- the analytic model of one lane ----------

type Ease = Exclude<SegmentMode, 'stepped'>;

/** a step's ramp when the lane does not say otherwise: shorter than a frame at any show rate, ~150 native grid steps on a 110 s layer */
export const DEFAULT_STEP_RAMP_SECONDS = 0.001;
/** the guard around a step window, as a share of the layer: one native Save moves a key's time by up to ~4e-8 of it */
const STEP_GUARD_SHARE = 1e-7;

/**
 * The bound in TIME, as shares of the layer. TIMING_SHARE is what is claimed; the subdivision stops at TIMING_STOP_SHARE
 * (so its halves stay far enough apart to remain two keys through a Save, which needs ~7e-8), and the rest is the room a
 * Save's shift of a key may take (SAVE_SHIFT_SHARE; measured: under 4e-8). Seeds closer than SEED_MIN_SHARE are one seed.
 */
const TIMING_SHARE = 4e-7;
const TIMING_STOP_SHARE = 3e-7;
const SAVE_SHIFT_SHARE = 1e-7;
const SEED_MIN_SHARE = 1e-7;
/** how far from the lane's own time a value may sit where LightAct's time grid cannot place it any closer (seconds) */
export const timingSeconds = (D: number) => TIMING_SHARE * D;

interface ConstPiece { kind: 'const'; t0: number; t1: number; value: number }
/** a STEPPED jump as it is exported: linear in seconds from v0 to v1, arriving at the step (`at` = its time in the lane) */
interface RampPiece { kind: 'ramp'; t0: number; t1: number; v0: number; v1: number; at: number }
interface CubicPiece {
  kind: 'cubic'; t0: number; t1: number;
  v0: number; delta: number; mode: Ease;
  /** the BEND curvature (−1…1) when mode is 'bend'; 0 otherwise */
  tau: number;
  /** Present only for custom eases, so existing lane models keep their exact shape. */
  s0?: number; s1?: number;
  /** beat(t) = B + (t − r) * k inside this tempo range; u = (beat − b0) / den */
  B: number; r: number; k: number; b0: number; den: number;
  alpha: number; beta: number;
}
export type LanePiece = ConstPiece | CubicPiece | RampPiece;

export interface LaneModel {
  trackId: string;
  name: string;
  pieces: LanePiece[];
  /** interior piece boundaries in seconds: source keys, tempo changes, mood kinks */
  breaks: number[];
  sourceKeys: number;
  modes: SegmentMode[];
  constant: boolean;
  /** the step windows: outside them (and their guard) the continuous bound holds; inside, the separate step criterion */
  steps: { t0: number; t1: number; at: number }[];
  /** seconds on either side of a step window that the continuous bound does not claim */
  guard: number;
  stepRampSeconds: number;
  /** keys that lie after the layer's end: the lane is exported up to the end, they are left out */
  keysAfterEnd: number;
  /** jumps that went out as part of the jump after them: closer to it than the ramp a jump is exported as */
  mergedJumps: number;
  /** where each of those jumps was, in seconds (the preview marks them on the lane) [0.25.0] — internal, never written */
  mergedAt: number[];
}

// The shape of an eased piece and its slope are the evaluator's own (parameterEvaluation easeUnit / easeSlope): playback
// samples with the very function the model is built from, and a BEND carries its curvature on the piece.

export function evalPiece(p: LanePiece, t: number): number {
  if (p.kind === 'const') return p.value;
  if (p.kind === 'ramp') return p.v0 + (p.v1 - p.v0) * Math.min(1, Math.max(0, (t - p.t0) / (p.t1 - p.t0)));
  const u = ((p.B + (t - p.r) * p.k) - p.b0) / p.den;
  return p.alpha * (p.v0 + p.delta * easeUnit(p.mode, p.tau, u, p.s0, p.s1)) + p.beta;
}

export function pieceAt(model: LaneModel, t: number): LanePiece {
  const ps = model.pieces;
  let lo = 0, hi = ps.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (t < ps[mid].t1) hi = mid; else lo = mid + 1; }
  return ps[lo];
}

export function evalModel(model: LaneModel, t: number): number {
  return evalPiece(pieceAt(model, t), t);
}

const laneName = (tr: EvalTrack) => tr.name.trim() || tr.id;

/**
 * The lane as pieces over 0…`duration` seconds. Throws a BakeError for anything this exporter
 * does not certify: keys out of order or out of range. Jumps closer together than their ramp go out as one.
 * A lane that runs past the layer's end is exported up to the end (`keysAfterEnd` says how much is left out). A jump — a STEPPED segment, or two keys on one beat — becomes a ramp
 * piece (see the header): its boundary timing is a separate guarantee from the continuous bound.
 */
export function buildLaneModel(tr: EvalTrack, timing: EvalTiming, moods: readonly EvalMood[], duration: number, constant?: number, stepRampSeconds: number = DEFAULT_STEP_RAMP_SECONDS): LaneModel {
  const name = laneName(tr);
  const map = moodMap(moodKeyOf(tr), moods);
  const through = (v: number) => { const s = moodSegmentAt(map, v); return s.alpha * v + s.beta; };
  const keys = tr.keys;
  const modes: SegmentMode[] = [];
  const pieces: LanePiece[] = [];
  const push = (p: LanePiece) => {
    const t0 = Math.max(0, p.t0), t1 = Math.min(duration, p.t1);
    if (t1 > t0) pieces.push({ ...p, t0, t1 });
  };
  if (!keys.length) {
    const v = constant ?? 0;
    if (!Number.isFinite(v) || v < 0 || v > 1) throw new BakeError('INVALID_KEYS', `${name}: its constant ${v} is outside 0…1`, tr.id);
    pieces.push({ kind: 'const', t0: 0, t1: duration, value: through(v) });
    return { trackId: tr.id, name, pieces, breaks: [], sourceKeys: 0, modes, constant: true, steps: [], guard: 0, stepRampSeconds, keysAfterEnd: 0, mergedJumps: 0, mergedAt: [] };
  }
  let previous = -Infinity;
  for (const k of keys) {
    if (!Number.isFinite(k[0]) || !Number.isFinite(k[1])) throw new BakeError('INVALID_KEYS', `${name}: a key is not a finite number`, tr.id);
    if (k[0] < 0 || k[0] < previous) throw new BakeError('INVALID_KEYS', `${name}: its keys are not in time order (beat ${k[0]}) — re-sort or re-enter them`, tr.id, beatToSeconds(timing, k[0]));
    if (k[1] < 0 || k[1] > 1) throw new BakeError('INVALID_KEYS', `${name}: the key at beat ${k[0]} is ${k[1]}, outside 0…1`, tr.id, beatToSeconds(timing, k[0]));
    previous = k[0];
  }
  const times = keys.map((k) => beatToSeconds(timing, k[0]));
  const last = times[times.length - 1];
  // a lane that runs past the layer's end is exported up to the end — what the check's note about a longer song says.
  // Nothing is moved or stretched: the keys after the end are simply not part of this layer
  const keysAfterEnd = times.filter((t) => t > duration + 1e-9).length;
  const rangeStarts = (timing.tempoMap ?? []).map((r) => r.start).filter((s) => s > 0);

  const guard = STEP_GUARD_SHARE * duration;
  const steps: LaneModel['steps'] = [];
  let merged = 0;
  const mergedAt: number[] = [];
  // where the next piece starts: a key's own time, or — after a step — the grid point its ramp ended on
  let carry: number | null = null;
  push({ kind: 'const', t0: 0, t1: times[0], value: through(keys[0][1]) });
  for (let i = 0; i + 1 < keys.length; i++) {
    const [b0, v0] = keys[i];
    const [b1, v1] = keys[i + 1];
    const mode = segmentMode(keys[i], tr.smooth);
    modes.push(mode);
    if (times[i] >= duration) break;                                              // the rest of the lane is after the layer
    const ta: number = carry ?? times[i], tb = times[i + 1];
    carry = null;
    // a jump after the layer's end never happens in it: the old value is held to the end
    if (tb > duration + 1e-9 && (mode === 'stepped' || b1 - b0 < MIN_SEGMENT_BEATS)) { push({ kind: 'const', t0: ta, t1: duration, value: through(v0) }); continue; }
    if (v0 === v1) { push({ kind: 'const', t0: ta, t1: tb, value: through(v0) }); continue; }
    if (mode === 'stepped' || b1 - b0 < MIN_SEGMENT_BEATS) {
      // A JUMP — a STEPPED segment (the old value is held, then the new one), or two keys on one beat (a cut drawn
      // key-on-key: no held segment at all). Both go out the same way: a straight ramp `width` long that ENDS at the
      // jump, its ends on the native time grid. The ramp takes the last `width` of whatever comes before it: the pieces
      // already laid down are cut back to the window's start, and the ramp runs from the lane's value THERE to the new
      // value. Inside the window only the step criterion is claimed.
      if (mode === 'stepped') push({ kind: 'const', t0: ta, t1: tb, value: through(v0) });   // the held value; the window is cut out of its end
      // a jump within the layer's first few grid steps: the lane simply BEGINS on the new value (a piece of its own — the
      // segment that follows is not stretched back over it)
      if (tb <= 6 * guard) { pieces.length = 0; steps.length = 0; pieces.push({ kind: 'const', t0: 0, t1: tb, value: through(v1) }); carry = tb; continue; }
      const width = Math.max(stepRampSeconds, 6 * guard);
      const r1 = serializeCoordinate(Math.min(1, tb / duration)) * duration;
      let r0 = serializeCoordinate(Math.max(0, (tb - width) / duration)) * duration;
      if (r0 <= 6 * guard) r0 = 0;                                                  // a window that would start a few grid steps into the layer starts WITH it: no sliver of a piece before it
      // JUMPS CLOSER TOGETHER THAN THEIR RAMP ARE ONE JUMP [0.22.3]: three keys stacked on one beat, a cut a hair after
      // a cut, a STEPPED value held for less than the ramp. What lies between them lasts less than the ramp — it cannot
      // be shown and would not be seen — so the ramp before is taken back and ONE ramp runs from the value before the
      // first jump to the value after the last, arriving at the last. (They used to stop the export.)
      const before = steps[steps.length - 1];
      if (before && r0 - before.t1 <= 2 * guard) {
        while (pieces.length && pieces[pieces.length - 1].t0 >= before.t0) pieces.pop();
        steps.pop();
        merged++;
        mergedAt.push(before.at);                                                   // the jump that went out as part of this one, where it was
        // the one ramp starts where the FIRST jump's ramp started — the old value is the lane's up to there and not a moment
        // longer (a chain of close jumps may span several ramp widths: starting later would hold the old value past the first jump)
        r0 = before.t0;
      }
      if (!(r1 > r0)) throw new BakeError('INTERNAL', `${name}: the jump at beat ${b1} has no room on LightAct's time grid — please report this lane`, tr.id, tb);
      while (pieces.length && pieces[pieces.length - 1].t0 >= r0) pieces.pop();
      const tail = pieces[pieces.length - 1];
      // (no piece before the window: it starts at the layer's start, and what the lane has THERE is its first key's value —
      // not this jump's own old value, which after a chain of jumps is already a later one)
      const from = tail ? evalPiece(tail, r0) : through(keys[0][1]);
      if (tail) tail.t1 = r0;
      push({ kind: 'ramp', t0: r0, t1: r1, v0: from, v1: through(v1), at: tb });
      steps.push({ t0: r0, t1: r1, at: tb });
      carry = r1;
      continue;
    }
    const den = Math.max(MIN_SEGMENT_BEATS, b1 - b0);
    const cuts = [ta, ...rangeStarts.filter((s) => s > ta && s < tb), tb];
    for (let c = 0; c + 1 < cuts.length; c++) {
      const sa = cuts[c], sb = cuts[c + 1];
      const mid = (sa + sb) / 2;
      // the tempo range this sub-interval lies in: beat(t) = B + (t − r) * k
      const map0 = timing.tempoMap;
      let r = 0, k = 1 / timing.beatDur;
      if (map0?.length) { let range = map0[0]; for (const x of map0) if (x.start <= mid) range = x; r = range.start; k = range.bpm / 60; }
      const B = secondsToBeat(timing, r);
      const tau = mode === 'bend' ? segmentBend(keys[i]) : 0;
      const ease = mode === 'ease' ? segmentEase(keys[i]) : null;
      const base = { kind: 'cubic' as const, v0, delta: v1 - v0, mode: mode as Ease, tau, ...(ease ? { s0: ease[0], s1: ease[1] } : {}), B, r, k, b0, den };
      const baseAt = (t: number) => v0 + (v1 - v0) * easeUnit(mode as Ease, tau, ((B + (t - r) * k) - b0) / den, ease?.[0], ease?.[1]);
      // the mood stack is linear between its kinks; the lane is monotonic inside a segment, so each kink value is crossed at most once
      const va = baseAt(sa), vb = baseAt(sb);
      const lo = Math.min(va, vb), hi = Math.max(va, vb);
      const kinkTimes: number[] = [];
      for (const seg of map.slice(1)) {
        const kv = seg.from;
        if (!(kv > lo && kv < hi)) continue;
        let x0 = sa, x1 = sb;
        const rising = vb > va;
        for (let it = 0; it < 200 && x1 - x0 > 0; it++) {
          const xm = (x0 + x1) / 2;
          if (xm <= x0 || xm >= x1) break;
          if ((baseAt(xm) < kv) === rising) x0 = xm; else x1 = xm;
        }
        kinkTimes.push((x0 + x1) / 2);
      }
      kinkTimes.sort((x, y) => x - y);
      const sub = [sa, ...kinkTimes.filter((t) => t > sa && t < sb), sb];
      for (let j = 0; j + 1 < sub.length; j++) {
        if (!(sub[j + 1] > sub[j])) continue;
        const seg = moodSegmentAt(map, baseAt((sub[j] + sub[j + 1]) / 2));
        push({ ...base, t0: sub[j], t1: sub[j + 1], alpha: seg.alpha, beta: seg.beta });
      }
    }
  }
  if (!keysAfterEnd) push({ kind: 'const', t0: carry ?? last, t1: duration, value: through(keys[keys.length - 1][1]) });
  if (!pieces.length) throw new BakeError('INVALID_KEYS', `${name}: nothing of this lane lies inside the layer`, tr.id);
  pieces[0].t0 = 0;
  pieces[pieces.length - 1].t1 = duration;
  const breaks = pieces.slice(1).map((p) => p.t0);
  return { trackId: tr.id, name, pieces, breaks, sourceKeys: keys.length, modes, constant: false, steps, guard, stepRampSeconds, keysAfterEnd, mergedJumps: merged, mergedAt };
}

/**
 * Proof that the model is the lane: compared, inside every piece, with the evaluator playback
 * uses. A disagreement is a bug in this file, not the user's — the lane is refused either way.
 *
 * `sampler` says how playback is read [0.25.0]. 'sorted' (the default) is evaluateScalarSorted — a binary search for the
 * segment — and it is sound here because buildLaneModel has just refused keys out of time order or not finite: on such a
 * lane it is Object.is-equal to 'scan', the evaluator playback itself runs (evaluateScalar, a scan from the first key).
 * The scan made the proof O(pieces × keys) — about 10 s on a 50k-key lane, minutes on 200k — for the same numbers.
 * 'scan' stays for the proof of that equality (lightactVerifySorted.test, the baker's fuzz). The comparison, the
 * slope-3 allowance, the samples and every refusal are the same either way.
 */
export function verifyLaneModel(model: LaneModel, tr: EvalTrack, timing: EvalTiming, moods: readonly EvalMood[], constant?: number, sampler: 'sorted' | 'scan' = 'sorted'): { samples: number; maxDifference: number } {
  let worst = 0, n = 0, zone = 0;
  const playback = sampler === 'scan' ? evaluateScalar : evaluateScalarSorted;
  // how far the model is from playback at t — less what a time error of BEAT_ROUNDOFF explains on a piece that steep
  // (3 = the steepest an ease gets: ease-in / ease-out at their ends)
  const apart = (q: LanePiece, t: number) => Math.max(0, Math.abs(evalPiece(q, t) - playback(tr, timing, moods, t, constant)) - (q.kind === 'cubic' ? Math.abs(q.alpha * q.delta) * 3 * (BEAT_ROUNDOFF / q.den) : 0));
  for (const p of model.pieces) {
    // a step window is not the lane — it is how the lane's jump is exported — so it is proven at its ends instead:
    // playback holds the old value before it, and has the new one after it
    if (p.kind === 'ramp') {
      // (the model, not the ramp's own end value, is compared after it: an eased segment that follows has already moved a little)
      // (a window that starts with the layer has no "before", one that ends with it no "after")
      const tb = p.t0 - model.guard, ta = Math.max(p.t1, p.at) + model.guard, end = model.pieces[model.pieces.length - 1].t1;
      const before = tb >= 0 ? apart(pieceAt(model, tb), tb) : 0;
      const after = ta <= end ? apart(pieceAt(model, ta), ta) : 0;
      worst = Math.max(worst, before, after);
      n += 2;
      continue;
    }
    for (const f of [0.02, 0.25, 0.5, 0.75, 0.98]) {
      const t = p.t0 + (p.t1 - p.t0) * f;
      // a step window and its guard are the step criterion's, not this proof's: the window ENDS on a grid point, which may
      // lie a hair before the jump itself, and a piece can fit into that hair (a second key on the jump's own beat makes
      // one) — the model already has the new value there, playback has it a fraction of a microsecond later [0.22.4]
      while (zone < model.steps.length && Math.max(model.steps[zone].t1, model.steps[zone].at) + model.guard < t) zone++;
      if (zone < model.steps.length && t >= model.steps[zone].t0 - model.guard) continue;
      if (t <= 6 * model.guard) continue;                                          // a jump inside the layer's first grid steps makes the lane begin on its new value
      // a very short eased segment is as steep as it is short: the model and playback reach the same beat by different
      // arithmetic, a few 1e-12 of a beat apart, and over a segment a millionth of a beat long that alone is 1e-8 in value.
      // What is compared is the lane, so a difference a time error of 1e-11 beat explains is not one [0.22.4]
      const d = apart(p, t);
      if (!(d <= worst)) worst = Number.isNaN(d) ? Infinity : d;
      n++;
    }
  }
  // (not "worst > …": a NaN anywhere in the model must refuse the lane, not slip past every comparison)
  if (!(worst <= MODEL_AGREEMENT)) throw new BakeError('UNSUPPORTED_EVALUATOR', `${model.name}: the export model differs from playback by ${worst.toExponential(2)} — this lane uses something the exporter does not cover, so it is not exported`, model.trackId);
  return { samples: n, maxDifference: worst };
}

// ---------- exact chord error ----------

/**
 * max |lane(t) − line(t)| for t in [tL, tR], the line through (tL, yL) and (tR, yR). Exact for this model: every
 * piece is a cubic. Step windows and their guard are left out — the separate step criterion (auditSteps) covers them.
 */
export function chordError(model: LaneModel, tL: number, yL: number, tR: number, yR: number): number {
  const slope = (yR - yL) / (tR - tL);
  let worst = 0;
  const probe = (p: LanePiece, t: number) => { const e = Math.abs(evalPiece(p, t) - (yL + slope * (t - tL))); if (e > worst) worst = e; };
  let l = tL;
  // pieces are contiguous and sorted: walk the ones the chord spans
  const ps = model.pieces;
  let lo = 0, hi = ps.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (tL < ps[mid].t1) hi = mid; else lo = mid + 1; }
  for (let i = lo; i < ps.length && l < tR; i++) {
    const p = ps[i];
    const r = Math.min(tR, p.t1);
    if (!(r > l)) { l = Math.max(l, r); continue; }
    if (p.kind === 'ramp') { l = r; continue; }
    // beside a step window the bound starts / stops a guard away from it
    const from = i > 0 && ps[i - 1].kind === 'ramp' ? Math.max(l, p.t0 + model.guard) : l;
    const to = i + 1 < ps.length && ps[i + 1].kind === 'ramp' ? Math.min(r, p.t1 - model.guard) : r;
    if (!(to > from)) { l = r; continue; }
    const rr = r;
    l = from;
    const r2 = to;
    probe(p, l); probe(p, r2);
    if (p.kind === 'cubic') {
      const gain = p.alpha * p.delta * (p.k / p.den);               // d lane / dt = gain * P'(u)
      if (gain !== 0) {
        const [q2, q1, q0] = easeSlope(p.mode, p.tau, p.s0, p.s1);
        const target = slope / gain;
        const c = q0 - target;
        const roots: number[] = [];
        // Slopes summing to two give a linear derivative. Decimal round-off must not turn it into an
        // ill-conditioned quadratic whose root cancellation hides the actual maximum chord error.
        if (Math.abs(q2) < 1e-9) { if (q1 !== 0) roots.push(-c / q1); }
        else { const disc = q1 * q1 - 4 * q2 * c; if (disc >= 0) { const s = Math.sqrt(disc); roots.push((-q1 - s) / (2 * q2), (-q1 + s) / (2 * q2)); } }
        for (const u of roots) { const t = p.r + ((u * p.den + p.b0) - p.B) / p.k; if (t > l && t < r2) probe(p, t); }
      }
    }
    l = rr;
  }
  return worst;
}

/**
 * The separate criterion for STEPPED jumps, checked on a set of native keys: every step has one key at the start
 * of its window holding the old value and the very next key at its end holding the new one, each within the guard
 * of where the model put it. Returns how far from the step's own time the new value arrives, at worst (seconds).
 */
export function auditSteps(model: LaneModel, keys: readonly (readonly number[])[], D: number): number {
  let worst = 0;
  let k = 0;
  for (const p of model.pieces) {
    if (p.kind !== 'ramp') continue;
    while (k < keys.length && keys[k][0] * D < p.t0 - model.guard) k++;
    const a = keys[k], b = keys[k + 1];
    const near = (key: readonly number[] | undefined, t: number, v: number) => !!key && Math.abs(key[0] * D - t) <= model.guard && Math.abs(key[1] - Math.max(0, Math.min(1, v))) <= 1e-6;
    // (what the key at the window's end holds is the LANE's value at that grid point — the ramp's own v1 only when
    // nothing moves after the jump: a linear rise that follows a cut has already moved a few millionths by then)
    if (!near(a, p.t0, evalModel(model, p.t0)) || !near(b, p.t1, evalModel(model, p.t1))) throw new BakeError('FIDELITY_LIMIT', `${model.name}: the step at ${p.at.toFixed(4)} s did not come out as one ramp between its two values — please report this lane`, model.trackId, p.at);
    worst = Math.max(worst, Math.abs(b[0] * D - p.at));
  }
  return worst;
}

// ---------- bake ----------

export type NativeKey = [number, number, number, number];

export interface BakedComponent {
  trackId: string;
  name: string;
  /** what goes into the package: seconds since the layer start, value, outgoing interpolation */
  packageKeys: PackageKey[];
  /** the tuples the native writer will produce from them (it is checked against what it did produce) */
  nativeKeys: NativeKey[];
  sourceKeyCount: number;
  nativeKeyCount: number;
  modes: SegmentMode[];
  tolerance: number;
  /** exact maxima over every native chord */
  maxErrorInitial: number;
  maxErrorAfterOneSave: number;
  modelSamples: number;
  modelMaxDifference: number;
  attempts: number;
  constant: boolean;
  /** STEPPED jumps exported as ramps — the separate criterion: how many, how long each ramp is, and how far from the step's own time the new value arrives at worst, after one Save */
  steps: number;
  stepRampSeconds: number;
  maxStepArrivalError: number;
  /** the bound in TIME: how many stretches between two keys needed it (the lane is steeper there than LightAct's time grid can place within the error target), and what it allows */
  timedChords: number;
  timingSeconds: number;
  /** keys after the layer's end, left out */
  keysAfterEnd: number;
  /** jumps closer together than the ramp, exported as one with the jump after them */
  mergedJumps: number;
}

export interface BakeOptions {
  /** the layer's float32 runtime duration, exactly as the catalog gives it */
  durationSeconds: number;
  /** final normalised error the lane must stay under, as written AND after one native Save */
  errorTarget: number;
  maxPointsPerLane?: number;
  maxAttempts?: number;
  /** how long the straight ramp is that a STEPPED jump is exported as (default 1 ms) */
  stepRampSeconds?: number;
}

function bakeOnce(model: LaneModel, D: number, tolerance: number, maxPoints: number): NativeKey[] {
  const budget = tolerance * BUDGET_SHARE;
  const xs = new Set<number>([0, 1]);
  for (const t of model.breaks) { const x = serializeCoordinate(t / D); if (x > 0 && x < 1) xs.add(x); }   // two breaks on one grid point are one seed: the audit, not the seeds, carries the guarantee
  // a step window's two ends are keys whatever happens; any other seed closer than a Save can keep apart from its
  // neighbour is dropped — the subdivision finds the corner it marked again, as far as the time grid allows
  const must = new Set<number>([0, 1]);
  for (const s of model.steps) { must.add(serializeCoordinate(s.t0 / D)); must.add(serializeCoordinate(s.t1 / D)); }
  const sorted = [...xs].sort((a, b) => a - b);
  const mustSorted = sorted.filter((x) => must.has(x));
  const seeds: number[] = [];
  let m = 0;
  for (const x of sorted) {
    if (must.has(x)) { while (seeds.length && !must.has(seeds[seeds.length - 1]) && x - seeds[seeds.length - 1] < SEED_MIN_SHARE) seeds.pop(); seeds.push(x); continue; }
    while (m < mustSorted.length && mustSorted[m] < x) m++;
    if (x - seeds[seeds.length - 1] < SEED_MIN_SHARE || (m < mustSorted.length && mustSorted[m] - x < SEED_MIN_SHARE)) continue;
    seeds.push(x);
  }
  if (seeds.length > maxPoints) throw new BakeError('RESOURCE_LIMIT', `${model.name}: ${seeds.length} source checkpoints exceed the limit of ${maxPoints} keys for one lane`, model.trackId);
  const value = new Map<number, number>();
  const y = (x: number) => { let v = value.get(x); if (v === undefined) { v = serializeCoordinate(Math.max(0, Math.min(1, evalModel(model, x * D)))); value.set(x, v); } return v; };
  const pending: [number, number][] = [];
  for (let i = seeds.length - 2; i >= 0; i--) pending.push([seeds[i], seeds[i + 1]]);
  const accepted: [number, number][] = [];
  while (pending.length) {
    const [left, right] = pending.pop()!;
    const error = chordError(model, left * D, y(left), right * D, y(right));
    // inside the budget in VALUE — or so short that it is inside the bound in TIME: both ends are on the lane, the lane
    // is continuous between them, so every value of the chord is the lane's own value at a moment within the chord
    if (error <= budget || right - left <= TIMING_STOP_SHARE) { accepted.push([left, y(left)]); continue; }
    const middle = serializeCoordinate((left + right) / 2);
    if (!(middle > left && middle < right)) throw new BakeError('FIDELITY_LIMIT', `${model.name}: the curve changes faster than LightAct's time grid can follow at ${(left * D).toFixed(4)} s (error ${error.toExponential(2)}) — widen that ramp or raise the error target`, model.trackId, left * D);
    if (value.size >= maxPoints) throw new BakeError('RESOURCE_LIMIT', `${model.name}: more than ${maxPoints} keys would be needed — raise the error target or simplify the lane`, model.trackId, left * D);
    pending.push([middle, right]);
    pending.push([left, middle]);
  }
  accepted.push([1, y(1)]);
  return accepted.map(([x, v], i) => [x, v, NATIVE_SENTINEL, i === accepted.length - 1 ? 0 : 1] as NativeKey);
}

export interface AuditOptions {
  /** with a target, a stretch over it in VALUE is judged by the bound in TIME (see the header); without one the audit is the plain value bound */
  target: number;
  /** the keys as written, when `keys` are those keys after a Save: a Save moves a key in time, and the lane is compared at the time the key was written for */
  original?: readonly (readonly number[])[];
}
export interface KeyAudit { maxError: number; timedChords: number }

/**
 * Exact maximum error of a set of native linear keys against the lane. Throws when the keys are not a valid, ordered,
 * whole-layer curve. With `o.target`, a stretch between two keys that is over the target in VALUE is judged in TIME:
 *  - a stretch no longer than `timingSeconds`: both its ends are (checked) on the lane, the lane is continuous, so every
 *    value on the chord is the lane's value at a moment inside the stretch — its error is how far its ends are off the lane;
 *  - keys a Save has moved (by no more than SAVE_SHIFT_SHARE, checked): the chord is compared with the lane at the times
 *    the keys were written for — the curve is the written one, played that little earlier or later.
 * Either way the number returned is a bound on |exported value − the lane's value at a moment within timingSeconds|.
 */
export function auditKeys(model: LaneModel, keys: readonly (readonly number[])[], D: number, o?: AuditOptions): KeyAudit {
  if (keys.length < 2 || keys[0][0] !== 0 || keys[keys.length - 1][0] !== 1) throw new BakeError('INVALID_KEYS', `${model.name}: the native keys do not span the whole layer`, model.trackId);
  const from = o?.original && o.original.length === keys.length ? o.original : null;
  const onLane = (x: number, y: number) => Math.abs(y - Math.max(0, Math.min(1, evalModel(model, Math.min(x * D, D)))));
  let worst = 0, timed = 0;
  for (let i = 0; i + 1 < keys.length; i++) {
    const [x0, y0] = keys[i], [x1, y1] = keys[i + 1];
    if (!(x1 > x0)) throw new BakeError('TIME_QUANTIZATION_COLLISION', `${model.name}: two keys land on the same native time (${(x0 * D).toFixed(5)} s)`, model.trackId, x0 * D);
    let e = chordError(model, x0 * D, y0, x1 * D, y1);
    if (o && e > o.target) {
      const w0 = from ? from[i][0] : x0, w1 = from ? from[i + 1][0] : x1;                 // the times the two keys were written for
      const moved = Math.max(Math.abs(w0 - x0), Math.abs(w1 - x1));
      if (moved <= SAVE_SHIFT_SHARE && w1 > w0) {
        // (a stretch written no longer than the subdivision's stop, plus what a Save moved its ends, is inside TIMING_SHARE)
        const inTime = w1 - w0 <= TIMING_STOP_SHARE && !spansStep(model, w0 * D, w1 * D)
          ? Math.max(onLane(w0, y0), onLane(w1, y1))
          : from ? chordError(model, w0 * D, y0, w1 * D, y1) : e;
        if (inTime < e) { e = inTime; timed++; }
      }
    }
    if (e > worst) worst = e;
  }
  return { maxError: worst, timedChords: timed };
}

/** a step window is a jump, not a continuous stretch: the bound in time does not reach across one */
function spansStep(model: LaneModel, tL: number, tR: number): boolean {
  for (const s of model.steps) if (s.t0 < tR && s.t1 > tL) return true;
  return false;
}

export function auditNativeKeys(model: LaneModel, keys: readonly (readonly number[])[], D: number, o?: AuditOptions): number {
  return auditKeys(model, keys, D, o).maxError;
}

export function savedKeys(keys: readonly NativeKey[]): NativeKey[] {
  return keys.map((k) => [savedCoordinate(k[0]), savedCoordinate(k[1]), k[2], k[3]] as NativeKey);
}

/** Bake one lane of the snapshot. Refuses rather than approximates what it cannot bound. */
export function bakeLane(snapshot: EvalSnapshot, trackId: string, o: BakeOptions): BakedComponent {
  return bakeLaneDetailed(snapshot, trackId, o).baked;
}

/**
 * bakeLane, and the model it baked from [0.25.0]: the export preview reads the step windows and the merged jumps off the
 * model to mark them on the lane. The bake itself is the one bakeLane returns, number for number.
 */
export function bakeLaneDetailed(snapshot: EvalSnapshot, trackId: string, o: BakeOptions): { baked: BakedComponent; model: LaneModel } {
  const tr = snapshot.tracks.find((t) => t.id === trackId);
  if (!tr) throw new BakeError('INVALID_REQUEST', `the lane ${trackId} is not in the snapshot`, trackId);
  const D = o.durationSeconds;
  if (!(D > 0) || float32(D) !== D) throw new BakeError('DURATION_MISMATCH', 'the layer duration must be the catalog\'s float32 runtime duration', trackId);
  if (!(o.errorTarget > 0)) throw new BakeError('INVALID_REQUEST', 'the error target must be positive', trackId);
  const constant = snapshotConstant(snapshot, trackId);
  const model = buildLaneModel(tr, snapshot.timing, snapshot.moods, D, constant, o.stepRampSeconds);
  const proof = verifyLaneModel(model, tr, snapshot.timing, snapshot.moods, constant);
  const maxPoints = o.maxPointsPerLane ?? 400_000;
  const maxAttempts = o.maxAttempts ?? 5;
  // start at half the target: one native Save truncates coordinates and takes its share of the error
  let tolerance = o.errorTarget / 2;
  let lastSaved = Infinity;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const nativeKeys = bakeOnce(model, D, tolerance, maxPoints);
    const written = auditKeys(model, nativeKeys, D, { target: o.errorTarget });
    const initial = written.maxError;
    let afterSave: number;
    let arrival = 0;
    try { afterSave = auditNativeKeys(model, savedKeys(nativeKeys), D, { target: o.errorTarget, original: nativeKeys }); arrival = Math.max(auditSteps(model, nativeKeys, D), auditSteps(model, savedKeys(nativeKeys), D)); }
    catch (e) { if (e instanceof BakeError && e.code === 'TIME_QUANTIZATION_COLLISION') throw new BakeError('TIME_QUANTIZATION_COLLISION', `${model.name}: two keys would collapse onto one time when LightAct saves the project — widen the steepest ramp or raise the error target`, trackId, e.atSeconds); throw e; }
    lastSaved = afterSave;
    if (initial <= o.errorTarget && afterSave <= o.errorTarget) {
      const packageKeys: PackageKey[] = nativeKeys.map((k, i) => [i === nativeKeys.length - 1 ? D : k[0] * D, k[1], 'linear']);
      // the native writer recomputes each tuple from the package (x = serialise(seconds / D), y = serialise(value)): the prediction must survive that
      for (let i = 0; i < nativeKeys.length; i++) {
        if (serializeCoordinate(packageKeys[i][0] / D) !== nativeKeys[i][0] || serializeCoordinate(packageKeys[i][1]) !== nativeKeys[i][1]) throw new BakeError('INTERNAL', `${model.name}: a key does not survive the native writer's own serialisation (key ${i}) — please report this lane`, trackId, packageKeys[i][0]);
      }
      const baked: BakedComponent = { trackId, name: model.name, packageKeys, nativeKeys, sourceKeyCount: model.sourceKeys, nativeKeyCount: nativeKeys.length, modes: model.modes, tolerance, maxErrorInitial: initial, maxErrorAfterOneSave: afterSave, modelSamples: proof.samples, modelMaxDifference: proof.maxDifference, attempts: attempt, constant: model.constant, steps: model.steps.length, stepRampSeconds: model.steps.length ? model.steps.reduce((w, x) => Math.max(w, x.t1 - x.t0), 0) : 0, maxStepArrivalError: arrival, timedChords: written.timedChords, timingSeconds: timingSeconds(D), keysAfterEnd: model.keysAfterEnd, mergedJumps: model.mergedJumps };
      return { baked, model };
    }
    tolerance /= 2;
  }
  throw new BakeError('FIDELITY_LIMIT', `${model.name}: after one native Save the error stays at ${lastSaved.toExponential(2)}, over the target ${o.errorTarget.toExponential(1)} — raise the error target or soften the steepest ramp`, trackId);
}

/** The tuples the native writer reported for a lane must be the ones predicted here, number for number. */
export function nativeKeysMatch(predicted: readonly NativeKey[], written: readonly (readonly number[])[]): boolean {
  if (predicted.length !== written.length) return false;
  for (let i = 0; i < predicted.length; i++) for (let j = 0; j < 4; j++) if (predicted[i][j] !== written[i][j]) return false;
  return true;
}

export { applyMoods };

// ---------- choice lanes: a control that points at an object (a layer's Mapping) ----------

/**
 * A reference control cannot take a value — it takes one of N objects. A lane drives it by BANDS: 0…1 is cut
 * into N equal parts, and the part the lane's value is in says which object is on (`choiceBand`). So a lane at
 * 0 / 1 switches between two mappings, a STEPPED lane from the GENERATOR shuffles them, a slow ramp walks
 * through them in order. The export is the list of times the band changes — hard cuts, because an object
 * cannot be interpolated: a STEPPED jump switches AT the step, an eased segment where it crosses a band edge.
 */
export function choiceBand(value: number, count: number): number {
  return Math.min(count - 1, Math.max(0, Math.floor(Math.max(0, Math.min(1, value)) * count)));
}

export interface ChoiceSwitch { seconds: number; band: number }
export interface BakedChoice {
  trackId: string;
  name: string;
  /** from each time on, this band is on; the first is always at 0 */
  switches: ChoiceSwitch[];
  /** the tuples the helper will write: [x, editor height, band → object id filled in by the caller, mode] */
  nativeTimes: number[];
  sourceKeyCount: number;
}

/** The switch list of one lane for a control with `count` choices. Exact: taken from the lane's analytic model, not sampled. */
export function bakeChoiceLane(snapshot: EvalSnapshot, trackId: string, durationSeconds: number, count: number): BakedChoice {
  const tr = snapshot.tracks.find((t) => t.id === trackId);
  if (!tr) throw new BakeError('INVALID_REQUEST', `the lane ${trackId} is not in the snapshot`, trackId);
  const D = durationSeconds;
  if (!(D > 0) || float32(D) !== D) throw new BakeError('DURATION_MISMATCH', 'the layer duration must be the catalog\'s float32 runtime duration', trackId);
  if (!(count >= 1)) throw new BakeError('INVALID_REQUEST', `${tr.name}: a choice needs at least one option`, trackId);
  const constant = snapshotConstant(snapshot, trackId);
  const model = buildLaneModel(tr, snapshot.timing, snapshot.moods, D, constant);
  verifyLaneModel(model, tr, snapshot.timing, snapshot.moods, constant);
  const raw: ChoiceSwitch[] = [];
  const at = (seconds: number, band: number) => { if (!raw.length || raw[raw.length - 1].band !== band) raw.push({ seconds: Math.max(0, seconds), band }); };
  for (const p of model.pieces) {
    if (p.kind === 'const') { at(p.t0, choiceBand(p.value, count)); continue; }
    // a step switches at the step, not along its export ramp (what is on before it is said first: a window that starts with the layer has no piece before it)
    if (p.kind === 'ramp') { at(p.t0, choiceBand(p.v0, count)); at(p.at, choiceBand(p.v1, count)); continue; }
    // an eased piece is monotonic: every band edge between its end values is crossed exactly once
    const v0 = evalPiece(p, p.t0), v1 = evalPiece(p, p.t1);
    at(p.t0, choiceBand(v0, count));
    const rising = v1 > v0;
    const edges: number[] = [];
    for (let k = 1; k < count; k++) { const e = k / count; if (e > Math.min(v0, v1) && e <= Math.max(v0, v1)) edges.push(e); }
    edges.sort((a, b) => (rising ? a - b : b - a));
    for (const e of edges) {
      let lo = p.t0, hi = p.t1;
      for (let i = 0; i < 80 && hi - lo > 1e-9; i++) { const mid = (lo + hi) / 2; if ((evalPiece(p, mid) >= e) === rising) hi = mid; else lo = mid; }
      at(hi, choiceBand(evalPiece(p, hi), count));
    }
    at(p.t1, choiceBand(v1, count));
  }
  // onto the native time grid; two switches on one grid point are one (the later wins), one at the very end is past the layer
  const switches: ChoiceSwitch[] = [];
  const nativeTimes: number[] = [];
  for (const s of raw) {
    const x = serializeCoordinate(Math.min(1, s.seconds / D));
    if (!(x < 1)) continue;
    if (nativeTimes.length && nativeTimes[nativeTimes.length - 1] === x) { switches[switches.length - 1] = { seconds: x * D, band: s.band }; continue; }
    if (switches.length && switches[switches.length - 1].band === s.band) continue;
    nativeTimes.push(x);
    switches.push({ seconds: x * D, band: s.band });
  }
  // merging on the grid can leave two equal neighbours
  for (let i = switches.length - 1; i > 0; i--) if (switches[i].band === switches[i - 1].band) { switches.splice(i, 1); nativeTimes.splice(i, 1); }
  if (!switches.length || nativeTimes[0] !== 0) throw new BakeError('INTERNAL', `${model.name}: the choice lane does not start at the layer start — please report this lane`, trackId);
  for (let i = 0; i < switches.length; i++) if (serializeCoordinate(switches[i].seconds / D) !== nativeTimes[i]) throw new BakeError('INTERNAL', `${model.name}: a switch does not survive the native writer's own serialisation — please report this lane`, trackId);
  return { trackId, name: model.name, switches, nativeTimes, sourceKeyCount: model.sourceKeys };
}

/** Where a choice key sits in LightAct's curve editor: the middle of its band (cosmetic — the object id is what plays). */
export function choiceHeight(band: number, count: number): number {
  return serializeCoordinate((band + 0.5) / count);
}

/** The native tuples of a choice lane, exactly as the helper writes them (la_reference.py): hold on the first key, 1 on the rest, LightAct's own end key kept. */
export function choiceNativeKeys(baked: BakedChoice, objectIds: readonly number[]): NativeKey[] {
  const keys = baked.switches.map((s, i) => [baked.nativeTimes[i], choiceHeight(s.band, objectIds.length), objectIds[s.band], i === 0 ? 2 : 1] as NativeKey);
  keys.push([1, 0.5, NATIVE_SENTINEL, 2]);
  return keys;
}

/** How far before a switch an enum's old value is pinned, as a share of the layer — la_reference.py's ENUM_GAP: a few native grid steps, so the two keys stay two through a native Save. */
export const ENUM_GAP = 2e-7;

/**
 * The native tuples of a choice lane on a NUMBERED-CHOICE control (a Blend mode), exactly as the helper writes them:
 * the entry is the key's height, (entry − min) / (max − min) — measured from a Blend mode keyed by hand — and every
 * switch is TWO keys a hair apart (the old value just before, the new one at the switch), so every stretch between
 * switches is flat whatever LightAct does between two keys; the end key holds the last value. A `menu` with written names
 * counts them instead: entry i sits at i / names (measured in LightAct 4.18.0, la_reference.py) [0.71.0].
 */
export function enumNativeKeys(baked: BakedChoice, entries: readonly number[], min: number, max: number, menu = false): NativeKey[] {
  const whole = menu ? max - min + 1 : max - min;
  const height = (entry: number) => serializeCoordinate((entry - min) / whole);
  const keys: NativeKey[] = [];
  let lastX = -1, lastY = 0;
  baked.switches.forEach((s, i) => {
    const x = baked.nativeTimes[i], y = height(entries[s.band]);
    if (i === 0) keys.push([x, y, NATIVE_SENTINEL, 2]);
    else {
      const before = serializeCoordinate(x - ENUM_GAP);
      if (!(before > lastX) || !(x > before)) throw new BakeError('TIME_QUANTIZATION_COLLISION', `${baked.name}: two switches land too close on LightAct's time grid (${s.seconds.toFixed(5)} s) — move them apart`, baked.trackId, s.seconds);
      keys.push([before, lastY, NATIVE_SENTINEL, 1], [x, y, NATIVE_SENTINEL, 1]);
    }
    lastX = x; lastY = y;
  });
  keys.push([1, lastY, NATIVE_SENTINEL, 2]);
  return keys;
}
