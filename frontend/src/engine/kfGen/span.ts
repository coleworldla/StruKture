/**
 * Cut-safe spans [0.25.0] — the one kernel every write of a stretch of a lane goes through: range copy / paste / clear /
 * move, REPEAT, LOOP, FREEZE, STUTTER and CHASE. Pure over key arrays: no store, no `E`, no DOM.
 *
 * What it promises, whatever is written inside a stretch [F', T']:
 *  - OUTSIDE plays as it did. A key on the edge, a cut unit on the edge, or a STEPPED or flat segment crossing it:
 *    bit for bit. A straight segment crossing it: within 1e-12 (the edge value is the exact lerp, never rounded). An
 *    ease that keeps its own shape when cut (the head of an ease-in or a bend τ<0, the tail of an ease-out or a bend
 *    τ>0): within 1e-12, a bend re-spelled with the τ of the part kept in full digits. Any other ease with 0.1 beat or
 *    more outside is re-drawn within 1e-4 at every 1e-3 beat (fitSlice); where that misses, the lane keeps that whole
 *    segment and the edge moves onto its far key, INTO the stretch (keepEases) — never out of it because a re-draw
 *    missed [0.25.0 review] — and where that leaves less than a cut unit of the stretch, the lane is left as it was
 *    (easeHolds). With less than 0.1 beat outside, the edge widens onto that segment's key instead, so the outside
 *    stays bit for bit (a slice that short cannot be re-drawn well).
 *  - Edges never split a cut unit (keys closer than CUT_UNIT_BEATS): a write widens over it, a fill narrows inside it,
 *    a read starts on its leaving key and ends on its arriving key. A LINKed parameter's lanes share cut-unit widening
 *    only (unionEdges); a fill narrows in each lane's own units.
 *  - Keys sorted, on the 1e-3 grid, at most two on one beat, an explicit mode on every new key but a lane's last,
 *    values in 0..1 — and no two NEW keys closer than a cut unit, inside a write or outside it (a re-draw breaks only on
 *    a lattice at least that far apart), so nothing written reads as a cut nobody drew: cut units are read from key
 *    spacing alone (cutUnitAt, kfEdit.cutUnits), and CLEAR, FREEZE, QUANTIZE and DISTRIBUTE act on what they read
 *    [0.25.0 final review: finer lattices outside a write left keys 0.015 apart there, and a CLEAR HOLD from inside
 *    one held its leaving key's value].
 *  - Nothing passed in is mutated; keys kept are kept BY REFERENCE (the editor's selection and LINK find them again).
 *
 * `explicitKeys` and util.mapValues / reverseKeyArray round a bend to 3 decimals; nothing here does — a key keeps the
 * very digits playback plays (spellKeys).
 */
import { BEND_MIN, bendHeadTau, bendMode, bendTailTau, bendTau, easeHeadSlopes, easeSlopes, easeString, easeTailSlopes, mirrorEase, namedMode, sampleKeys, segmentMode } from '../parameterEvaluation';
import { CUT_UNIT_BEATS, r3, segValue } from './util';
import type { KfPoint } from '../state';

/** The shortest stretch a span read or write takes (beats): a cut unit's width. */
export const MIN_SPAN_BEATS = 0.02;
/** An ease cut with less than this (beats) outside the stretch is not re-drawn: the edge widens onto its key instead (that lane's own edge — never a LINKed sibling's). */
export const SHORT_SLICE_BEATS = 0.1;
/** The bound a re-drawn slice keeps at every 1e-3 beat. */
export const REDRAW_TOL = 1e-4;

/** A lane as the kernel reads it: its keys, its default mode, and what it plays with no key (a component's constant, else 0). */
export interface SpanLane { keys: readonly KfPoint[]; smooth: boolean; constant?: number }
/** Keys read from [from, to] of a lane, in its own beats and spelled; the first in [from, from+0.02), the last in (to−0.02, to]. */
/**
 * A clip read from a lane: `edgeError` the worst miss of the slices cut at its edges, and — where a slice missed at all —
 * each one's stretch and miss: `head` from the clip's start to the first key it keeps, `tail` from the last key to its
 * end (both the whole clip when one segment holds it) [0.25.0: a copy that holds only part of a clip holds only those].
 */
export interface SpanClip { from: number; to: number; keys: KfPoint[]; edgeError: number; head?: { to: number; err: number }; tail?: { from: number; err: number } }
/** A cut unit: keys i0…i1 (inclusive) of a lane, from beat `first` to beat `last`. */
export interface CutUnit { i0: number; i1: number; first: number; last: number }
/**
 * What a span write did (writeSpan, fillSpan). `kept` [0.25.0 review]: the edges where the lane kept its own eased
 * crossing whole — no re-draw of its outside part came within REDRAW_TOL — and the stretch starts (ends) on that
 * segment's far key instead, what came in cut there (keepEases). `easeHolds` [0.25.0 final review]: a kept ease left
 * less than MIN_SPAN_BEATS of the stretch — the lane is left as it was (`changed` false), nothing written, not even a
 * sliver. `cutError`: the worst miss, measured at every 1e-3 beat, of the incoming keys where a kept edge cut them
 * (inside the content, as SpanClip.edgeError; 0 or absent where the cut is exact).
 */
export interface SpanWrite { keys: KfPoint[]; written: KfPoint[]; from: number; to: number; redrawn: number; edgeError: number; dropped: number; changed: boolean; kept?: number; easeHolds?: boolean; cutError?: number }
export type TileMode = 'cycle' | 'pingpong' | 'climb';

const EPS = 1e-9;
/** A re-draw's breakpoints are at least this far apart: CUT_UNIT_BEATS, plus the hair a float of 0.02 on the grid reads as less. */
const LATTICE_BEATS = CUT_UNIT_BEATS + 5e-4;
/** The most samples a re-drawn slice is checked at (beyond 200 beats the step is a coarser on-grid one). */
const MAX_SAMPLES = 200_000;
const MAX_COPIES = 100_000;

const clamp01 = (v: number) => (v > 1 ? 1 : v < 0 ? 0 : v);
const copyKey = (k: KfPoint): KfPoint => (k.length > 2 && k[2] !== undefined ? [k[0], k[1], k[2]] : [k[0], k[1]]);
const byBeat = (a: KfPoint, b: KfPoint) => a[0] - b[0];
function append(out: KfPoint[], src: readonly KfPoint[]): void {
  for (let i = 0; i < src.length; i++) out.push(src[i]);
}

/**
 * The mode playback plays from `k`, spelled so it plays identically: a bend's or an ease's own string (its digits kept),
 * else the kind's name — a missing mode the lane's default, a malformed one 'linear'. spellKeys' rule for one key, for a
 * copy that lands anywhere (a duplicate: always an explicit mode, never segmentModeString's 3-decimal bend).
 */
export function spellMode(k: KfPoint, smooth: boolean): string {
  const kind = segmentMode(k, smooth);
  return kind === 'bend' || kind === 'ease' ? (k[2] as string) : kind;
}
const spelled = (k: KfPoint, smooth: boolean): KfPoint => [k[0], k[1], spellMode(k, smooth)];

/**
 * Each key with the mode playback plays, spelled so it plays identically: a bend keeps its own string (every digit —
 * segmentModeString would round it to 3 decimals), a missing mode becomes the lane's default, a malformed one
 * 'linear'. The last key keeps its raw mode. New arrays.
 */
export function spellKeys(lane: Pick<SpanLane, 'keys' | 'smooth'>): KfPoint[] {
  const ks = lane.keys, n = ks.length;
  const out = new Array<KfPoint>(n);
  for (let i = 0; i < n - 1; i++) out[i] = spelled(ks[i], lane.smooth);
  if (n) out[n - 1] = copyKey(ks[n - 1]);
  return out;
}

/**
 * Whether two key arrays play the same: the same beats and values, and per key the same kind of segment (a bend by
 * its τ, Object.is — 'bend:0.30' and 'bend:0.3' are one bend; an ease by its clamped pair, slope by slope, so a
 * slope-only edit is never a no-op); the last key's raw mode must match too (it is what the lane says once a key is
 * added after it).
 */
export function playsSame(a: readonly KfPoint[], b: readonly KfPoint[], smooth: boolean): boolean {
  if (a === b) return true;
  const n = a.length;
  if (n !== b.length) return false;
  for (let i = 0; i < n; i++) {
    const x = a[i], y = b[i];
    if (x === y) continue;
    if (x[0] !== y[0] || x[1] !== y[1]) return false;
    if (x[2] === y[2]) continue;
    if (i === n - 1) return false;
    const kx = segmentMode(x, smooth);
    if (kx !== segmentMode(y, smooth)) return false;
    if (kx === 'bend' && !Object.is(bendTau(x[2]), bendTau(y[2]))) return false;
    if (kx === 'ease') {
      const p = easeSlopes(x[2]), q = easeSlopes(y[2]);
      if (!p || !q || !Object.is(p[0], q[0]) || !Object.is(p[1], q[1])) return false;
    }
  }
  return true;
}

// ---------- positions ----------

/** The first index whose beat is at or after `b`. */
function lowerBound(keys: readonly KfPoint[], b: number): number {
  let lo = 0, hi = keys.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (keys[m][0] < b) lo = m + 1; else hi = m; }
  return lo;
}
/** The first index whose beat is past `b`. */
function upperBound(keys: readonly KfPoint[], b: number): number {
  let lo = 0, hi = keys.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (keys[m][0] <= b) lo = m + 1; else hi = m; }
  return lo;
}

/**
 * The run holding keys[i], laid from the left as KEYFRAMES lays them (kfEdit.cutUnits, parameterGroups' cutUnitAt): a
 * run's keys lie within CUT_UNIT_BEATS of its first, and a key a whole unit after the one before it starts a run.
 */
function runOf(keys: readonly KfPoint[], i: number): [number, number] {
  let s = i;
  while (s > 0 && keys[s][0] - keys[s - 1][0] < CUT_UNIT_BEATS) s--;
  let a = s;
  for (let j = s + 1; j < keys.length; j++) {
    if (keys[j][0] - keys[a][0] < CUT_UNIT_BEATS) continue;
    if (j > i) return [a, j - 1];
    a = j;
  }
  return [a, keys.length - 1];
}

/** The cut unit (two or more keys) holding keys[i], or null. */
export function unitOfKey(keys: readonly KfPoint[], i: number): CutUnit | null {
  if (!(i >= 0 && i < keys.length)) return null;
  const [i0, i1] = runOf(keys, i);
  return i1 > i0 ? { i0, i1, first: keys[i0][0], last: keys[i1][0] } : null;
}

/** The cut unit touching `beat` (first − 1e-9 ≤ beat ≤ last + 1e-9), or null. */
export function cutUnitAt(keys: readonly KfPoint[], beat: number): CutUnit | null {
  const j = upperBound(keys, beat + EPS) - 1;
  if (j < 0) return null;
  const u = unitOfKey(keys, j);
  return u && u.first - EPS <= beat && beat <= u.last + EPS ? u : null;
}

/** The index i of the segment keys[i−1] → keys[i] that `x` lies strictly inside, or −1 (on a key, before the first, after the last). */
function crossingAt(keys: readonly KfPoint[], x: number): number {
  const i = lowerBound(keys, x);
  return i === 0 || i >= keys.length || keys[i][0] === x ? -1 : i;
}

/**
 * The value arriving at `b` (sampleKeys: a jump AT b has not happened yet). On a key it is that key's own value — or,
 * after a STEPPED segment, the value held — never the lerp that lands an ulp off it, so a key written there keeps the
 * segment before it bit for bit. A keyless lane plays its constant.
 */
export function laneArriving(lane: SpanLane, b: number): number {
  const ks = lane.keys, n = ks.length;
  if (!n) return lane.constant ?? 0;
  const i = lowerBound(ks, b);
  if (i < n && ks[i][0] === b) {
    if (i === 0) return ks[0][1];
    return segmentMode(ks[i - 1], lane.smooth) === 'stepped' ? ks[i - 1][1] : ks[i][1];
  }
  return sampleKeys(ks as KfPoint[], b, lane.smooth);
}

/** The value leaving `b` — what a cut or a STEPPED jump at b lands on (the last key on b); elsewhere as sampleKeys. */
export function laneLeaving(lane: SpanLane, b: number): number {
  const ks = lane.keys, n = ks.length;
  if (!n) return lane.constant ?? 0;
  const j = upperBound(ks, b) - 1;
  if (j >= 0 && ks[j][0] === b) return ks[j][1];
  return sampleKeys(ks as KfPoint[], b, lane.smooth);
}

// ---------- slicing one segment ----------

/**
 * The part [k0, x] of the segment k0 → k1 as a segment of its own that plays exactly as it did: k0 itself when its
 * mode plays the same over the shorter segment (straight, STEPPED, flat, ease-in — the head of an ease-in is an
 * ease-in), k0 re-spelled for a bend τ<0 (τ' = τa²/((1+τ)−τa²), a the share kept, in full digits) or for an ease
 * whose head stays in the box (easeHeadSlopes, in full digits) [0.26.0], else null. Exported for the moves' edge test.
 */
export function exactHead(k0: KfPoint, k1: KfPoint, x: number, smooth: boolean): KfPoint | null {
  const kind = segmentMode(k0, smooth);
  if (kind === 'stepped' || kind === 'linear' || kind === 'easein' || k0[1] === k1[1]) return k0;
  if (kind === 'ease') {
    const s = easeSlopes(k0[2])!;
    const a = (x - k0[0]) / Math.max(1e-6, k1[0] - k0[0]);
    const h = easeHeadSlopes(s[0], s[1], a);
    return h ? [k0[0], k0[1], easeString(h[0], h[1])] : null;
  }
  if (kind !== 'bend') return null;
  const tau = bendTau(k0[2]);
  if (!(tau < 0)) return null;
  const a = (x - k0[0]) / Math.max(1e-6, k1[0] - k0[0]);
  const t2 = bendHeadTau(tau, a);
  return Math.abs(t2) >= BEND_MIN && Number.isFinite(t2) ? [k0[0], k0[1], `bend:${t2}`] : null;
}

/**
 * The key that starts the part [x, k1] of the segment k0 → k1 so it plays exactly as it did: STEPPED holds its value,
 * a flat or straight one carries on (the value the exact lerp), an ease-out stays one (the tail of an ease-out is an
 * ease-out), a bend τ>0 re-spelled (τ' = τ(1−a)²/((1−τ)+τ(1−a)²), a the share cut away, in full digits), an ease
 * whose tail stays in the box re-spelled (easeTailSlopes, in full digits) [0.26.0]; else null.
 */
function exactTail(k0: KfPoint, k1: KfPoint, x: number, smooth: boolean): KfPoint | null {
  const kind = segmentMode(k0, smooth);
  if (kind === 'stepped') return [x, k0[1], 'stepped'];
  if (k0[1] === k1[1]) return [x, k0[1], 'linear'];
  if (kind === 'linear' || kind === 'easeout') return [x, segValue(k0, k1, x, smooth), kind];
  if (kind === 'ease') {
    const s = easeSlopes(k0[2])!;
    const a = (x - k0[0]) / Math.max(1e-6, k1[0] - k0[0]);
    const t = easeTailSlopes(s[0], s[1], a);
    return t ? [x, segValue(k0, k1, x, smooth), easeString(t[0], t[1])] : null;
  }
  if (kind !== 'bend') return null;
  const tau = bendTau(k0[2]);
  if (!(tau > 0)) return null;
  const a = (x - k0[0]) / Math.max(1e-6, k1[0] - k0[0]);
  const t2 = bendTailTau(tau, a);
  return Math.abs(t2) >= BEND_MIN && Number.isFinite(t2) ? [x, segValue(k0, k1, x, smooth), `bend:${t2}`] : null;
}

/** The segment k0 → k1 sampled at every 1e-3 beat of [p, q], both ends included (at most MAX_SAMPLES: a coarser on-grid step beyond 200 beats). */
function segSamples(k0: KfPoint, k1: KfPoint, p: number, q: number, smooth: boolean): [number, number][] {
  const ip = Math.round(p * 1000), iq = Math.round(q * 1000);
  const span = iq - ip;
  const step = span > MAX_SAMPLES ? Math.ceil(span / (MAX_SAMPLES - 1)) : 1;
  const pts: [number, number][] = [[p, segValue(k0, k1, p, smooth)]];
  for (let i = ip + step; i < iq; i += step) { const x = i / 1000; pts.push([x, segValue(k0, k1, x, smooth)]); }
  if (q > p) pts.push([q, segValue(k0, k1, q, smooth)]);
  return pts;
}

/** How far `fitted` (spelled keys) plays from the samples at worst — each sample read as playback reads it. */
function maxDeviation(fitted: readonly KfPoint[], pts: readonly [number, number][]): number {
  const m = fitted.length;
  if (!m) return Infinity;
  let w = 0, s = 0;
  for (const [x, y] of pts) {
    let v: number;
    if (m === 1 || x <= fitted[0][0]) v = fitted[0][1];
    else {
      while (s + 2 < m && fitted[s + 1][0] < x) s++;
      v = x > fitted[m - 1][0] ? fitted[m - 1][1] : segValue(fitted[s], fitted[s + 1], x, false);
    }
    const d = Math.abs(v - y);
    if (d > w) w = d;
  }
  return w;
}

type Redraw = { keys: KfPoint[]; err: number };

/**
 * The part [p, q] of the segment k0 → k1 re-drawn from its samples at every 1e-3 beat: fitSlice within REDRAW_TOL, or —
 * `short` 'one' and the part under SHORT_SLICE_BEATS — as ONE segment (inside copied content: a slice that short
 * cannot be re-drawn within 1e-4 on the lattice anyway). The keys run from p to q (q's key last, 'linear'), and `err`
 * is the worst miss measured at every sample.
 */
function redrawSeg(k0: KfPoint, k1: KfPoint, p: number, q: number, smooth: boolean, short: 'one' | 'fit'): Redraw {
  const pts = segSamples(k0, k1, p, q, smooth);
  const keys = short === 'one' && q - p < SHORT_SLICE_BEATS - EPS ? oneSegment(pts) : fitSlice(pts, REDRAW_TOL);
  return { keys, err: maxDeviation(keys, pts) };
}

/**
 * The part [p, q] of k0 → k1 as keys inside copied content (p ≥ k0, q ≤ k1, not the whole segment): keys from p up to
 * q (exclusive), the value at q, and the worst miss (0 when exact — straight, STEPPED, flat, an ease cut on the side
 * that keeps its shape, or an EASE whose slice stays in the box: a middle slice is its tail's head [0.26.0]).
 */
function insideSlice(k0: KfPoint, k1: KfPoint, p: number, q: number, smooth: boolean): { keys: KfPoint[]; endV: number; err: number } {
  const kind = segmentMode(k0, smooth);
  const vq = segValue(k0, k1, q, smooth);
  if (kind === 'stepped') return { keys: [[p, k0[1], 'stepped']], endV: k0[1], err: 0 };
  if (k0[1] === k1[1]) return { keys: [[p, k0[1], 'linear']], endV: k0[1], err: 0 };
  if (kind === 'linear') return { keys: [[p, segValue(k0, k1, p, smooth), 'linear']], endV: vq, err: 0 };
  if (p <= k0[0]) {
    const h = exactHead(k0, k1, q, smooth);
    if (h) return { keys: [h === k0 ? spelled(k0, smooth) : h], endV: vq, err: 0 };
  } else if (q >= k1[0]) {
    const t = exactTail(k0, k1, p, smooth);
    if (t) return { keys: [t], endV: vq, err: 0 };
  } else if (kind === 'ease') {
    const t = exactTail(k0, k1, p, smooth);
    const h = t && exactHead(t, k1, q, smooth);
    if (h) return { keys: [h], endV: vq, err: 0 };
  }
  const r = redrawSeg(k0, k1, p, q, smooth, 'one');
  return { keys: r.keys.slice(0, -1), endV: r.keys[r.keys.length - 1][1], err: r.err };
}

// ---------- the fitter ----------

const NAMED_FIT = ['linear', 'smooth', 'easein', 'easeout'] as const;

/** Samples i…j as ONE segment of `mode` (from sample i to sample j): the worst miss, stopping once past `cap`. */
function segErr(pts: readonly [number, number][], i: number, j: number, mode: string, cap: number): number {
  const k0: KfPoint = [pts[i][0], pts[i][1], mode], k1: KfPoint = [pts[j][0], pts[j][1]];
  let w = 0;
  for (let k = i + 1; k < j; k++) {
    const d = Math.abs(segValue(k0, k1, pts[k][0], false) - pts[k][1]);
    if (d > w) { w = d; if (w > cap) return w; }
  }
  return w;
}

/**
 * The least-squares bend through samples i…j, one per side (τ>0: the curve above the line, s + τ(2s−3s²+s³); τ<0:
 * below it, s + τ(s−s³)), clamped and spelled to 3 decimals as KEYFRAMES writes a bend (bendMode) — a closed form each.
 */
function lsqBends(pts: readonly [number, number][], i: number, j: number): string[] {
  const [x0, y0] = pts[i], [x1, y1] = pts[j];
  const dy = y1 - y0;
  if (!(Math.abs(dy) > 1e-12)) return [];
  const dx = Math.max(1e-6, x1 - x0);
  let np = 0, dp = 0, nm = 0, dm = 0;
  for (let k = i + 1; k < j; k++) {
    const s = (pts[k][0] - x0) / dx, r = (pts[k][1] - y0) / dy - s;
    const gp = s * (2 - 3 * s + s * s), gm = s - s * s * s;
    np += gp * r; dp += gp * gp; nm += gm * r; dm += gm * gm;
  }
  const out: string[] = [];
  for (const tau of [dp > 0 ? Math.max(0, Math.min(1, np / dp)) : 0, dm > 0 ? Math.max(-1, Math.min(0, nm / dm)) : 0]) {
    const m = bendMode(tau);
    if (m !== 'linear' && !out.includes(m)) out.push(m);
  }
  return out;
}

/** The first mode (named ones first) that takes samples i…j within `tol`, or null. */
function fitMode(pts: readonly [number, number][], i: number, j: number, tol: number): string | null {
  for (const m of NAMED_FIT) if (segErr(pts, i, j, m, tol) <= tol) return m;
  for (const m of lsqBends(pts, i, j)) if (segErr(pts, i, j, m, tol) <= tol) return m;
  return null;
}

/** The mode that takes samples i…j closest at worst. */
function bestMode(pts: readonly [number, number][], i: number, j: number): string {
  let best = 'linear', err = segErr(pts, i, j, 'linear', Infinity);
  for (const m of [...NAMED_FIT.slice(1), ...lsqBends(pts, i, j)]) {
    const e = segErr(pts, i, j, m, err);
    if (e < err) { err = e; best = m; }
  }
  return best;
}

/** Samples as ONE segment in the mode that follows them best. */
function oneSegment(pts: readonly [number, number][]): KfPoint[] {
  const n = pts.length;
  if (n < 2) return pts.map(([x, y]): KfPoint => [x, y, 'linear']);
  return [[pts[0][0], pts[0][1], bestMode(pts, 0, n - 1)], [pts[n - 1][0], pts[n - 1][1], 'linear']];
}

/**
 * Keys that follow `pts` (samples on the 1e-3 grid, rising) within `tol`, checked at EVERY sample: each segment
 * reaches as far as a straight line, a smooth S, an ease or a least-squares bend can go (galloping out, then halving
 * back), and breaks only on samples at least CUT_UNIT_BEATS apart — the end included — so no re-draw makes a cut
 * nobody drew. Keys sit on the samples (the grid, the values exact), modes named or 3-decimal bends; the last key is
 * the last sample ('linear'). util.fitRun is left as it is. Where no mode takes even the shortest allowed stretch
 * within `tol`, the closest one does — the caller measures what it got. (A lane's own part OUTSIDE a write that it
 * cannot take within REDRAW_TOL is kept whole instead — keepEases; it is never re-drawn on a finer lattice [0.25.0 final
 * review: keys closer than a cut unit there read as cuts nobody drew].)
 */
export function fitSlice(pts: readonly [number, number][], tol: number): KfPoint[] {
  const n = pts.length;
  if (n <= 2) return pts.map(([x, y]): KfPoint => [x, y, 'linear']);
  const x = (k: number) => pts[k][0];
  const out: KfPoint[] = [];
  // the last sample a breakpoint may take: a cut unit's width before the end, or none
  let lastOk = n - 2;
  while (lastOk > 0 && x(n - 1) - x(lastOk) < LATTICE_BEATS) lastOk--;
  let i = 0;
  while (i < n - 1) {
    let jmin = i + 1;
    while (jmin < n - 1 && x(jmin) - x(i) < LATTICE_BEATS) jmin++;
    if (jmin > lastOk) jmin = n - 1;
    let mode = fitMode(pts, i, jmin, tol);
    if (!mode) { out.push([x(i), pts[i][1], bestMode(pts, i, jmin)]); i = jmin; continue; }
    let lo = jmin, hi = -1, step = Math.max(1, jmin - i);
    // gallop: twice as far each time it still fits (the end itself is a candidate; the samples just before it are not)
    while (lo < n - 1) {
      let j = lo + step;
      if (j > lastOk) j = n - 1;
      const m = fitMode(pts, i, j, tol);
      if (m) { lo = j; mode = m; step *= 2; } else { hi = j; break; }
    }
    // then halve back between the last fit and the first miss, among the samples a breakpoint may take
    if (hi > 0) {
      let h = Math.min(hi, lastOk + 1);
      while (h > lo + 1) {
        const mid = (lo + h) >> 1;
        const m = fitMode(pts, i, mid, tol);
        if (m) { lo = mid; mode = m; } else h = mid;
      }
    }
    out.push([x(i), pts[i][1], mode]);
    i = lo;
  }
  out.push([x(n - 1), pts[n - 1][1], 'linear']);
  return out;
}

// ---------- reading ----------

/**
 * The keys of [from, to] of a lane as a clip [0.25.0]: edges never split a cut unit (a unit touching `from` starts the
 * clip on its LEAVING key, one touching `to` ends it on its ARRIVING key — the offset from the nominal edge carries the
 * source's cut style), a key on an edge is copied, a segment crossing one is sliced (exact where the part kept keeps
 * its shape, else re-drawn — by fitSlice from 0.1 beat, as one segment under it — and the miss measured at every
 * 1e-3 beat as `edgeError`, inside the clip), and the held value stands in before the first key and after the last.
 * Keys spelled (a bend keeps its digits), the clip's last keeps its raw mode. Null for a keyless lane, a span under
 * MIN_SPAN_BEATS, or one unit touching both edges.
 */
export function readSpan(lane: SpanLane, from: number, to: number): SpanClip | null {
  const keys = lane.keys, n = keys.length, smooth = lane.smooth;
  if (!n) return null;
  const F = r3(from), T = r3(to);
  if (!(T - F >= MIN_SPAN_BEATS - EPS)) return null;
  const uF = cutUnitAt(keys, F), uT = cutUnitAt(keys, T);
  if (uF && uT && uF.i0 === uT.i0) return null;
  // where the clip starts: ON a key, or at F inside a segment / before the first key / after the last
  let startKey = -1;
  const jF = lowerBound(keys, F);
  if (uF) startKey = uF.i1;
  else if (jF < n && keys[jF][0] === F) startKey = jF;
  // where it ends
  let endKey = -1;
  const jT = lowerBound(keys, T);
  if (uT) endKey = uT.i0;
  else if (jT < n && keys[jT][0] === T) endKey = jT;
  const endCross = endKey < 0 && jT > 0 && jT < n ? jT : -1;       // T inside keys[jT−1] → keys[jT]
  const vLast = keys[n - 1][1];
  const out: KfPoint[] = [];
  let err = 0;
  let head: SpanClip['head'], tail: SpanClip['tail'];
  const withSlices = (c: SpanClip): SpanClip => (head || tail ? { ...c, ...(head && { head }), ...(tail && { tail }) } : c);
  let i: number;
  if (startKey >= 0) i = startKey;
  else if (jF === 0) { out.push([F, keys[0][1], 'linear']); i = 0; }
  else if (jF >= n) { out.push([F, vLast, 'linear'], [T, vLast]); return { from: F, to: T, keys: out, edgeError: 0 }; }
  else {
    const k0 = keys[jF - 1], k1 = keys[jF];
    if (endCross === jF) {                                          // both edges inside one segment: its middle
      const r = insideSlice(k0, k1, F, T, smooth);
      append(out, r.keys);
      out.push([T, r.endV]);
      return r.err > 0 ? { from: F, to: T, keys: out, edgeError: r.err, head: { to: T, err: r.err }, tail: { from: F, err: r.err } } : { from: F, to: T, keys: out, edgeError: 0 };
    }
    const r = insideSlice(k0, k1, F, k1[0], smooth);
    append(out, r.keys);
    err = r.err;
    if (r.err > 0) head = { to: k1[0], err: r.err };
    i = jF;
  }
  if (endKey < 0 && endCross < 0 && jT === 0) {                     // the whole clip before the first key: held
    out.push([T, keys[0][1]]);
    return withSlices({ from: F, to: T, keys: out, edgeError: err });
  }
  const lastIdx = endKey >= 0 ? endKey : endCross >= 0 ? endCross - 1 : n - 1;
  for (let k = i; k <= lastIdx; k++) {
    if (k === endCross - 1) {
      const r = insideSlice(keys[k], keys[endCross], keys[k][0], T, smooth);
      append(out, r.keys);
      out.push([T, r.endV]);
      err = Math.max(err, r.err);
      if (r.err > 0) tail = { from: keys[k][0], err: r.err };
      break;
    }
    if (k === endKey) { out.push(copyKey(keys[k])); break; }
    out.push(spelled(keys[k], smooth));
  }
  if (endKey < 0 && endCross < 0) out.push([T, vLast]);             // after the last key: its value held to T
  return withSlices({ from: F, to: T, keys: out, edgeError: err });
}

/**
 * A clip of keys that were COPIED (a key clip) over their musical span [from, to]: keys outside the edges go, and a
 * cut unit at an edge is cut by readSpan's rule (it starts on a unit's leaving key, ends on its arriving key). Copies;
 * null when no key is left.
 */
export function clipOfKeys(keys: readonly KfPoint[], from: number, to: number): SpanClip | null {
  const F = r3(from), T = r3(to);
  let ks = keys.filter((k) => k[0] >= F - EPS && k[0] <= T + EPS).map(copyKey);
  const uF = cutUnitAt(ks, F);
  if (uF) ks = ks.slice(uF.i1);
  const uT = cutUnitAt(ks, T);
  if (uT) ks = ks.slice(0, uT.i0 + 1);
  return ks.length ? { from: F, to: T, keys: ks, edgeError: 0 } : null;
}

/**
 * The musical span of a key selection [0.25.0]: per lane its first and last selected key (i0, i1), an edge key that
 * belongs to a cut unit standing for the unit key on the insert grid (`onGrid`, SNAP on) — else the unit's LEAVING key
 * at the start and its ARRIVING key at the end. Cole's cut is two keys a thousandth apart either way round, so a
 * marquee over a 2-bar move catches 63.999…72 or 64…72.001: both are 64…72. The minimum and maximum over the lanes;
 * null with no lane to read.
 */
export function musicalSpan(lanes: readonly { keys: readonly KfPoint[]; i0: number; i1: number }[], onGrid?: (b: number) => boolean): { from: number; to: number } | null {
  let from = Infinity, to = -Infinity;
  const edge = (keys: readonly KfPoint[], i: number, start: boolean): number => {
    const u = unitOfKey(keys, i);
    if (!u) return keys[i][0];
    if (onGrid) {
      if (start) { for (let j = u.i1; j >= u.i0; j--) if (onGrid(keys[j][0])) return keys[j][0]; }
      else for (let j = u.i0; j <= u.i1; j++) if (onGrid(keys[j][0])) return keys[j][0];
    }
    return start ? u.last : u.first;
  };
  for (const { keys, i0, i1 } of lanes) {
    if (!(i0 >= 0 && i1 < keys.length && i0 <= i1)) continue;
    from = Math.min(from, edge(keys, i0, true));
    to = Math.max(to, edge(keys, i1, false));
  }
  return Number.isFinite(from) && Number.isFinite(to) ? { from, to } : null;
}

// ---------- placing, tiling, cutting ----------

/** The clip's keys moved so its nominal start lands on `at`: the offset rounded ONCE, each beat on the grid (a 0.001 cut and a 1/32 pattern survive). New arrays. */
export function placeClip(clip: SpanClip, at: number): KfPoint[] {
  const off = r3(r3(at) - clip.from);
  return clip.keys.map((k): KfPoint => (k.length > 2 && k[2] !== undefined ? [r3(k[0] + off), k[1], k[2]] : [r3(k[0] + off), k[1]]));
}

/**
 * A mode played backwards, in full digits: a named mode its registry mirror (ease-in ↔ ease-out, the rest themselves), an
 * ease its slopes swapped (mirrorEase) [0.26.0], a bend τ becomes −τ (String(−τ) round-trips exactly), anything else itself.
 */
function mirrorSpelled(k: KfPoint): string | undefined {
  const m = k[2];
  const d = namedMode(m);
  if (d) return d.mirror;
  const e = mirrorEase(m);
  if (e) return e;
  const tau = bendTau(m);
  return Number.isNaN(tau) ? m : `bend:${-tau}`;
}

/**
 * The clip played backwards inside [from, to] — util.reverseKeyArray's structure (a STEPPED body, hold then jump,
 * becomes jump then hold: a cut then a hold) with every mirror in full digits: bend:0.12345678 becomes
 * bend:-0.12345678, exactly −τ. Keys are the clip's spelled ones (an explicit mode on all but the last).
 */
export function reverseClip(clip: SpanClip): SpanClip {
  const ks = clip.keys, n = ks.length;
  const mirror = (b: number) => r3(clip.from + clip.to - b);
  const out: KfPoint[] = [];
  for (let j = n - 1; j >= 0; j--) {
    const k = ks[j];
    const b = mirror(k[0]);
    if (j === 0) { const m = ks[n - 1][2]; out.push(m !== undefined ? [b, k[1], m] : [b, k[1]]); break; }
    const prev = ks[j - 1];
    if (segmentMode(prev, false) === 'stepped' && Math.abs(b - mirror(prev[0])) > EPS) {
      out.push([b, k[1], 'linear'], [b, prev[1], 'linear']);
      continue;
    }
    const m = mirrorSpelled(prev);
    out.push(m !== undefined ? [b, k[1], m] : [b, k[1]]);
  }
  return { from: clip.from, to: clip.to, keys: out, edgeError: clip.edgeError };
}

/**
 * Spelled keys cut to end at `at` — readSpan's slice of the segment it falls in (exact where the part kept keeps its
 * shape, else re-drawn, the miss as `edgeError`, inside the content); a cut unit touching `at` ends on its arriving
 * key. Keys after `at` go; copies.
 */
export function cutRun(keys: readonly KfPoint[], at: number): { keys: KfPoint[]; edgeError: number } {
  const n = keys.length;
  if (!n || at < keys[0][0]) return { keys: [], edgeError: 0 };
  if (at >= keys[n - 1][0]) return { keys: keys.map(copyKey), edgeError: 0 };
  const u = cutUnitAt(keys, at);
  if (u) return { keys: keys.slice(0, u.i0 + 1).map(copyKey), edgeError: 0 };
  const j = lowerBound(keys, at);
  if (keys[j][0] === at) return { keys: keys.slice(0, j + 1).map(copyKey), edgeError: 0 };
  const out = keys.slice(0, j - 1).map(copyKey);
  const r = insideSlice(keys[j - 1], keys[j], keys[j - 1][0], at, false);
  append(out, r.keys);
  out.push([at, r.endV]);
  return { keys: out, edgeError: r.err };
}

/**
 * CLIMB: every value raised by `delta`. A segment that stays inside 0..1 (or lies wholly past a bound: flat on it)
 * is exact, its mode kept; one that crosses 0 or 1 is re-drawn from its clamped samples (fitSlice at 1e-4, keys on the
 * grid) — where that misses, split on the 1e-3 grid where it reaches the bound and each side fitted on its own
 * (climbCorners), whichever follows closer — and its miss, measured at every sample, is the error returned [0.25.0
 * review: fitted whole only, the corner fell between breakpoints a cut unit apart, and a steep segment raised past 0
 * missed by 1.6e-3 — unreported, as LOOP / REPEAT read no edgeError off tileClip].
 */
function climbKeys(keys: readonly KfPoint[], delta: number): Redraw {
  const out: KfPoint[] = [];
  let err = 0;
  const inside = (v: number) => v >= 0 && v <= 1;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i], v = k[1] + delta, q = keys[i + 1];
    const put = () => out.push(k[2] !== undefined ? [k[0], clamp01(v), k[2]] : [k[0], clamp01(v)]);
    if (!q) { put(); break; }
    const w = q[1] + delta;
    if (segmentMode(k, false) === 'stepped' || (inside(v) && inside(w)) || (v >= 1 && w >= 1) || (v <= 0 && w <= 0) || !(q[0] - k[0] > EPS)) { put(); continue; }
    const k0: KfPoint = [k[0], v, k[2] ?? 'linear'], k1: KfPoint = [q[0], w];
    const raw = segSamples(k0, k1, k[0], q[0], false);
    const pts = raw.map(([x, y]): [number, number] => [x, clamp01(y)]);
    let fitted = fitSlice(pts, REDRAW_TOL), miss = maxDeviation(fitted, pts);
    if (miss > REDRAW_TOL) {
      const cuts = climbCorners(raw);
      if (cuts.length) {
        const split = fitPieces(pts, cuts);
        const m = maxDeviation(split, pts);
        if (m < miss) { fitted = split; miss = m; }
      }
    }
    err = Math.max(err, miss);
    for (let j = 0; j < fitted.length - 1; j++) out.push(fitted[j]);
  }
  return { keys: out, err };
}

/**
 * Where a raised segment's samples (`raw`, unclamped) reach 0 or 1: at each change between inside 0..1 and past a bound,
 * the sample of the two nearer that bound — the corner the clamp makes, on the grid. Only corners a cut unit's lattice
 * clear of the segment's ends and of each other: a split nearer would make a cut unit nobody drew.
 */
function climbCorners(raw: readonly [number, number][]): number[] {
  const side = (y: number) => (y < 0 ? -1 : y > 1 ? 1 : 0);
  const out: number[] = [];
  const n = raw.length;
  let prev = 0;
  for (let a = 0; a + 1 < n; a++) {
    const sa = side(raw[a][1]), sb = side(raw[a + 1][1]);
    if (sa === sb) continue;
    const bound = (sa || sb) > 0 ? 1 : 0;
    const c = Math.abs(raw[a][1] - bound) <= Math.abs(raw[a + 1][1] - bound) ? a : a + 1;
    if (raw[c][0] - raw[prev][0] < LATTICE_BEATS || raw[n - 1][0] - raw[c][0] < LATTICE_BEATS) continue;
    out.push(c);
    prev = c;
  }
  return out;
}

/** Samples fitted piece by piece (fitSlice at REDRAW_TOL), split at the sample indices `cuts`: each cut a key. */
function fitPieces(pts: readonly [number, number][], cuts: readonly number[]): KfPoint[] {
  const out: KfPoint[] = [];
  let s = 0;
  for (const c of [...cuts, pts.length - 1]) {
    const f = fitSlice(pts.slice(s, c + 1), REDRAW_TOL);
    for (let j = 0; j < f.length - 1; j++) out.push(f[j]);
    s = c;
  }
  const last = pts[pts.length - 1];
  out.push([last[0], last[1], 'linear']);
  return out;
}

/** At most two keys on one beat — a longer stack keeps its first and its last. */
function capRuns(keys: readonly KfPoint[]): { keys: KfPoint[]; dropped: number } {
  const out: KfPoint[] = [];
  let dropped = 0;
  for (let i = 0; i < keys.length;) {
    let j = i;
    while (j + 1 < keys.length && keys[j + 1][0] === keys[i][0]) j++;
    out.push(keys[i]);
    if (j > i) out.push(keys[j]);
    dropped += Math.max(0, j - i - 1);
    i = j + 1;
  }
  return { keys: out, dropped };
}

/**
 * Copies of the clip from `at` while each starts before `until` [0.25.0]: copy n at `o.starts[n]` (bar-phased starts),
 * else r3(at + n·P), P the clip's length; each copy cut where the next begins when they overlap. CYCLE as is,
 * PING-PONG every odd copy reversed (reverseClip), CLIMB each copy raised by n·(last − first value) (only segments that
 * reach 0 or 1 re-drawn). Seams: a copy's last key and the next one's first on one beat make a cut, or one key when
 * the values agree; a stack of three keeps its first and last. A copy that starts a cut unit or more after the one
 * before it ended (bar-phased starts across a bar longer than the clip) gets [start, that copy's last value, 'linear']
 * first: the value held flat across the gap, cut there. The last copy is cut at `until` (cutRun) — or, with
 * `o.whole`, tiling stops after the last copy that fits whole; with `o.minTail`, a remainder shorter than that is not
 * written. `to` is where the tiling ended; the caller writes over [at, to].
 */
export function tileClip(clip: SpanClip, at: number, until: number, mode: TileMode, o: { whole?: boolean; starts?: readonly number[]; minTail?: number } = {}): { keys: KfPoint[]; to: number; copies: number; edgeError: number } {
  const P = clip.to - clip.from;
  const start0 = r3(at);
  if (!(P > EPS) || !clip.keys.length) return { keys: [], to: start0, copies: 0, edgeError: 0 };
  const starts: number[] = [];
  for (let c = 0; c < MAX_COPIES; c++) {
    const s = o.starts ? o.starts[c] : r3(at + c * P);
    if (s === undefined || !Number.isFinite(s) || !(s < until - EPS)) break;
    if (starts.length && !(s > starts[starts.length - 1] + EPS)) break;
    starts.push(r3(s));
  }
  let count = starts.length;
  if (o.whole) while (count > 0 && starts[count - 1] + P > until + EPS) count--;
  else if (o.minTail && count > 0) {
    const s = starts[count - 1];
    if (s + P > until + EPS && until - s < o.minTail - EPS) count--;
  }
  if (!count) return { keys: [], to: start0, copies: 0, edgeError: 0 };
  const firstV = clip.keys[0][1], lastV = clip.keys[clip.keys.length - 1][1];
  const rev = mode === 'pingpong' ? reverseClip(clip) : null;
  const out: KfPoint[] = [];
  let err = 0, to = start0;
  for (let c = 0; c < count; c++) {
    const s = starts[c];
    let base = clip;
    if (rev && c % 2 === 1) base = rev;
    else if (mode === 'climb' && c > 0) {
      const cl = climbKeys(clip.keys, c * (lastV - firstV));
      err = Math.max(err, cl.err);
      base = { ...clip, keys: cl.keys };
    }
    let ks = placeClip(base, s);
    const whole = r3(s + P);
    const end = r3(Math.min(whole, c + 1 < count ? starts[c + 1] : until));
    if (end < whole) { const cut = cutRun(ks, end); ks = cut.keys; err = Math.max(err, cut.edgeError); }
    if (out.length && ks.length) {
      const last = out[out.length - 1];
      if (last[2] === undefined) last[2] = 'linear';               // no longer the last key: it says how it leaves
      // a copy that starts a cut unit or more after the one before it ended (a bar longer than the clip, across a
      // Beat-1 anchor): that copy's last value held flat to this start, and this copy cuts in there key on key — as
      // every other seam is cut on its start [0.25.0 final review: the two joined in a ramp across the gap]
      if (s - to >= MIN_SPAN_BEATS - EPS && ks[0][1] !== last[1]) out.push([s, last[1], 'linear']);
      const held = out[out.length - 1], first = ks[0];
      if (held[0] === first[0] && held[1] === first[1]) out.pop(); // one key where the values agree
    }
    to = end;
    append(out, ks);
  }
  return { keys: capRuns(out).keys, to, copies: count, edgeError: err };
}

// ---------- the edges of a write ----------

type RedrawCache = Map<string, Redraw>;

/**
 * The outside part [k0, x] of the segment keys[i−1] → keys[i], re-drawn by fitSlice — breakpoints a cut unit apart, so
 * nothing re-drawn outside a write reads as a cut nobody drew — its miss measured at every 1e-3 beat (over REDRAW_TOL:
 * the lane keeps the segment whole, keepEases). Cached per plan.
 */
function headRedraw(lane: SpanLane, i: number, x: number, cache: RedrawCache): Redraw {
  const id = `h${i}:${x}`;
  let r = cache.get(id);
  if (!r) { const k0 = lane.keys[i - 1]; r = redrawSeg(k0, lane.keys[i], k0[0], x, lane.smooth, 'fit'); cache.set(id, r); }
  return r;
}
/** headRedraw's mirror: the outside part [x, k1] of the segment keys[i−1] → keys[i]. */
function tailRedraw(lane: SpanLane, i: number, x: number, cache: RedrawCache): Redraw {
  const id = `t${i}:${x}`;
  let r = cache.get(id);
  if (!r) { r = redrawSeg(lane.keys[i - 1], lane.keys[i], x, lane.keys[i][0], lane.smooth, 'fit'); cache.set(id, r); }
  return r;
}

/** Whether the segment keys[i−1] → keys[i], cut at `x`, has its outside part (the head: before x) re-drawn — not exact, SHORT_SLICE_BEATS or more of it. */
function redrawnHead(lane: SpanLane, i: number, x: number): boolean {
  const k0 = lane.keys[i - 1];
  return !exactHead(k0, lane.keys[i], x, lane.smooth) && !(x - k0[0] < SHORT_SLICE_BEATS - EPS);
}
/** redrawnHead's mirror: the outside part after x, the tail. */
function redrawnTail(lane: SpanLane, i: number, x: number): boolean {
  const k1 = lane.keys[i];
  return !exactTail(lane.keys[i - 1], k1, x, lane.smooth) && !(k1[0] - x < SHORT_SLICE_BEATS - EPS);
}

/**
 * Where a write's start moves to: a cut unit touching it → the unit's first key; an ease crossing it that is not exact
 * outside (the head part) with less than SHORT_SLICE_BEATS outside → that segment's start key (a slice that short is
 * not re-drawn: the outside stays bit for bit). Otherwise it stays — a longer eased part is re-drawn (headPart), and
 * where no re-draw comes within REDRAW_TOL the lane keeps that whole segment (keepEases): a write never WIDENS because a
 * re-draw missed [0.25.0 review].
 */
function widenHead(lane: SpanLane, f: number): number {
  const keys = lane.keys;
  const u = cutUnitAt(keys, f);
  if (u) return Math.min(f, u.first);
  const i = crossingAt(keys, f);
  if (i < 0) return f;
  const k0 = keys[i - 1];
  if (exactHead(k0, keys[i], f, lane.smooth)) return f;
  return f - k0[0] < SHORT_SLICE_BEATS - EPS ? k0[0] : f;
}
/** widenHead's mirror for a write's end: a unit's last key, or a short crossing ease's end key. */
function widenTail(lane: SpanLane, t: number): number {
  const keys = lane.keys;
  const u = cutUnitAt(keys, t);
  if (u) return Math.max(t, u.last);
  const i = crossingAt(keys, t);
  if (i < 0) return t;
  const k1 = keys[i];
  if (exactTail(keys[i - 1], k1, t, lane.smooth)) return t;
  return k1[0] - t < SHORT_SLICE_BEATS - EPS ? k1[0] : t;
}

function planEdges(lane: SpanLane, F: number, T: number): { from: number; to: number } {
  let f = F, t = T;
  if (!lane.keys.length) return { from: f, to: t };
  for (let pass = 0; pass < 4; pass++) {
    const nf = widenHead(lane, f), nt = widenTail(lane, t);
    if (nf === f && nt === t) break;
    f = nf; t = nt;
  }
  return { from: f, to: t };
}

/**
 * The eased crossings a write keeps [0.25.0 review]: where the segment crossing F (or T, before the song's end) is to be
 * re-drawn outside but fitSlice does not take it within REDRAW_TOL (headRedraw / tailRedraw), the edge moves INTO the
 * stretch, onto that segment's far key — its end key for F, its start key for T: the lane plays the whole segment as it
 * did, and what is written starts (ends) there, cut there (writeSpan) or filled from there (fillSpan). No unit can touch
 * the key it moves to that widening would take back (a key a cut unit nearer the edge would itself be the segment's).
 * `kept` counts the edges moved; `from` past `to` when one segment holds both edges and the stretch is gone — and under
 * MIN_SPAN_BEATS of it left, the lane is left as it was (easeHolds).
 */
function keepEases(lane: SpanLane, F: number, T: number, songEnd: number, cache: RedrawCache): { from: number; to: number; kept: number } {
  const keys = lane.keys;
  let from = F, to = T, kept = 0;
  const i = crossingAt(keys, F);
  if (i > 0 && redrawnHead(lane, i, F) && headRedraw(lane, i, F, cache).err > REDRAW_TOL) { from = keys[i][0]; kept++; }
  const j = T < songEnd ? crossingAt(keys, T) : -1;
  if (j > 0 && redrawnTail(lane, j, T) && tailRedraw(lane, j, T, cache).err > REDRAW_TOL) { to = keys[j - 1][0]; kept++; }
  return { from, to, kept };
}

/**
 * F' and T' of a write over [from, to]: the start and end widened over cut units and short eased crossings until stable
 * (4 passes at most), then moved onto the far key of an eased crossing the lane keeps whole (keepEases).
 */
export function widenedEdges(lane: SpanLane, from: number, to: number, songEnd: number): { from: number; to: number } {
  const F = Math.max(0, r3(from));
  const w = planEdges(lane, F, Math.max(F, Math.min(r3(to), songEnd)));
  if (!lane.keys.length) return w;
  const k = keepEases(lane, w.from, w.to, songEnd, new Map());
  return { from: k.from, to: k.to };
}

/**
 * The edges a LINKed parameter's lanes share: [from, to] widened over every component's cut units — a vector's head and
 * tail keys on common beats — until no lane widens it further. ONLY cut units [0.25.0 review]: a short eased crossing
 * widens its own lane alone (writeSpan does that from here), and no re-draw widens anything — shared, one component's
 * ease took its siblings' keys around the edge with it (a strobe wiped 0.3 beat before a paste on the X of an XY
 * whose Y fell across the edge on a bend).
 */
export function unionEdges(lanes: readonly SpanLane[], from: number, to: number, songEnd: number): { from: number; to: number } {
  let f = Math.max(0, r3(from)), t = Math.max(f, Math.min(r3(to), songEnd));
  for (let pass = 0; pass < 8; pass++) {
    let nf = f, nt = t;
    for (const l of lanes) {
      const u = cutUnitAt(l.keys, f), v = cutUnitAt(l.keys, t);
      if (u && u.first < nf) nf = u.first;
      if (v && v.last > nt) nt = v.last;
    }
    if (nf === f && nt === t) break;
    f = nf; t = nt;
  }
  return { from: f, to: t };
}

/** The keys a write keeps before its start F' (by reference, the crossing segment's start key re-spelled or re-drawn when it must be), and the value arriving at F'. */
function headPart(lane: SpanLane, F: number, cache: RedrawCache): { before: KfPoint[]; v: number; redrawn: number; err: number } {
  const keys = lane.keys, n = keys.length;
  const a = lowerBound(keys, F);
  if (a > 0 && a < n && keys[a][0] > F) {
    const k0 = keys[a - 1], k1 = keys[a];
    const v = segValue(k0, k1, F, lane.smooth);
    const ex = exactHead(k0, k1, F, lane.smooth);
    if (ex === k0) return { before: keys.slice(0, a), v, redrawn: 0, err: 0 };
    const before = keys.slice(0, a - 1);
    if (ex) { before.push(ex); return { before, v, redrawn: 0, err: 0 }; }
    const r = headRedraw(lane, a, F, cache);
    append(before, r.keys.slice(0, -1));
    return { before, v, redrawn: 1, err: r.err };
  }
  if (a >= n) return { before: keys.slice(), v: keys[n - 1][1], redrawn: 0, err: 0 };
  return { before: keys.slice(0, a), v: a === 0 && keys[0][0] > F ? keys[0][1] : laneArriving(lane, F), redrawn: 0, err: 0 };
}

/**
 * What a write keeps from its end T' on: a key ON T' (the leaving key of a stack there) and everything after it by
 * reference; else the segment crossing T' cut — its tail key (exact) or its re-drawn keys — then the rest by reference;
 * past the last key the value held ([T', last], the lane's new last key — saying how it leaves, the lane's default
 * spelled: a later write after it, a REPEAT's next copy, left a mode-less key mid-lane [0.25.0 review]); before the
 * first, the first value flat to it. `tail` is false when nothing is written at T' (T' at or past the song's end).
 */
function tailPart(lane: SpanLane, T: number, songEnd: number, cache: RedrawCache): { keys: KfPoint[]; tail: boolean; redrawn: number; err: number } {
  const keys = lane.keys, n = keys.length;
  const z = upperBound(keys, T);
  if (z > 0 && keys[z - 1][0] === T) return { keys: keys.slice(z - 1), tail: true, redrawn: 0, err: 0 };
  const open = T < songEnd;
  if (z > 0 && z < n) {
    if (!open) return { keys: keys.slice(z), tail: false, redrawn: 0, err: 0 };
    const k0 = keys[z - 1], k1 = keys[z];
    const ex = exactTail(k0, k1, T, lane.smooth);
    if (ex) return { keys: [ex, ...keys.slice(z)], tail: true, redrawn: 0, err: 0 };
    const r = tailRedraw(lane, z, T, cache);
    const out = r.keys.slice(0, -1);
    append(out, keys.slice(z));
    return { keys: out, tail: true, redrawn: 1, err: r.err };
  }
  if (z >= n) return open ? { keys: [heldTail(T, keys[n - 1][1], lane.smooth)], tail: true, redrawn: 0, err: 0 } : { keys: [], tail: false, redrawn: 0, err: 0 };
  return open ? { keys: [[T, keys[0][1], 'linear'], ...keys], tail: true, redrawn: 0, err: 0 } : { keys: keys.slice(), tail: false, redrawn: 0, err: 0 };
}

/** A tail that holds a value past a lane's last key (or on a keyless lane): it says how it leaves — the kind a mode-less key plays on this lane, so it plays as it did when a key follows it. */
function heldTail(T: number, v: number, smooth: boolean): KfPoint {
  return [T, v, segmentMode([T, v], smooth)];
}

/**
 * Spelled keys cut to START at `at` — cutRun's mirror: a cut unit touching `at` starts on its leaving key, a key on
 * `at` starts there, a segment crossing it is sliced (insideSlice: exact where the part kept keeps its shape, else
 * re-drawn, the miss as `edgeError`, inside the content), past the last key its value is held from `at`. Keys before
 * `at` go; copies.
 */
function cutFrom(keys: readonly KfPoint[], at: number): { keys: KfPoint[]; edgeError: number } {
  const n = keys.length;
  if (!n || at <= keys[0][0]) return { keys: keys.map(copyKey), edgeError: 0 };
  const last = keys[n - 1];
  if (at > last[0]) return { keys: [last.length > 2 && last[2] !== undefined ? [at, last[1], last[2]] : [at, last[1]]], edgeError: 0 };
  const u = cutUnitAt(keys, at);
  if (u) return { keys: keys.slice(u.i1).map(copyKey), edgeError: 0 };
  const j = lowerBound(keys, at);
  if (keys[j][0] === at) return { keys: keys.slice(j).map(copyKey), edgeError: 0 };
  const r = insideSlice(keys[j - 1], keys[j], at, keys[j][0], false);
  const out = r.keys;
  append(out, keys.slice(j).map(copyKey));
  return { keys: out, edgeError: r.err };
}

/**
 * The incoming keys of a write whose edge moved into the stretch onto a kept ease's far key (keepEases): on the grid,
 * 0..1, sorted, at most two a beat, spelled for this lane — then cut to start at `from` and end at `to` as a clip is
 * (cutFrom, cutRun), so the lane plays its own ease up to that key and what came in from there. `dropped`: the keys
 * left out as writeSpan leaves them out (not finite, a third on one beat); those cut away are the kept edge's. `err`:
 * the worst the cuts re-drew inside the content, measured at every 1e-3 beat [0.25.0 final review: dropped, and a steep
 * ease cut there as one segment, 0.0174 off its source, went unreported].
 */
function cutIncoming(incoming: readonly KfPoint[], from: number, to: number, smooth: boolean): { keys: KfPoint[]; dropped: number; err: number } {
  const clean: KfPoint[] = [];
  for (const k of incoming) if (k && Number.isFinite(k[0]) && Number.isFinite(k[1])) clean.push(k.length > 2 && k[2] !== undefined ? [r3(k[0]), clamp01(k[1]), k[2]] : [r3(k[0]), clamp01(k[1])]);
  clean.sort(byBeat);
  const capped = capRuns(clean);
  let ks = spellKeys({ keys: capped.keys, smooth });
  let err = 0;
  if (Number.isFinite(from)) { const c = cutFrom(ks, from); ks = c.keys; err = c.edgeError; }
  if (Number.isFinite(to)) { const c = cutRun(ks, to); ks = c.keys; err = Math.max(err, c.edgeError); }
  return { keys: ks, dropped: incoming.length - clean.length + capped.dropped, err };
}

/**
 * REPLACE [from, to] of a lane with `incoming` [0.25.0]. The stretch widens over cut units and short eased crossings
 * (widenedEdges; `o.edges`, a LINKed parameter's unionEdges, starts it wider so a vector's edge keys share beats — over
 * cut units only). Keys before F' and after T' stay BY REFERENCE (the start key of a crossing segment whose outside part
 * is re-spelled or re-drawn excepted), and so does a key sitting ON T'. An eased crossing's outside part is re-drawn
 * within REDRAW_TOL (fitSlice, breakpoints a cut unit apart); where that misses, the lane keeps that whole segment —
 * F' (T') moves onto its far key, the incoming keys are cut there (the miss of that cut inside them is `cutError`), and
 * `kept` counts it (keepEases) — it never widens because a re-draw missed [0.25.0 review]; where that leaves less than
 * MIN_SPAN_BEATS of the stretch, the lane is left as it was, nothing written (`easeHolds`) [0.25.0 final review: a
 * sliver of the incoming 0.005 beat long went in]. A head key [F', arriving, 'linear'] keeps the lane arriving at F' (left out when the first
 * incoming key sits there with that value); a tail is ALWAYS written when T' is before the song's end — the key on T',
 * else [T', leaving, the crossing segment cut] — so the lane leaves T' as it did. The incoming last key gets 'linear'
 * when the tail follows on another beat, and merges with it on T' at the same value. Incoming keys are clamped to 0..1,
 * spelled for this lane (all but the last), and those outside [F', T'] or past the song's end dropped and counted, as is
 * every key a stack of more than two loses. A keyless lane plays its constant around the write; flat incoming at that
 * constant leaves it untouched. So does a stretch that stays under MIN_SPAN_BEATS (T' − F') with no incoming key left:
 * the lane's keys come back as they were (`changed` false) — and one kept whole by the ease both edges cut. Nothing is
 * mutated.
 */
export function writeSpan(lane: SpanLane, incoming: readonly KfPoint[], from: number, to: number, songEnd: number, o?: { edges?: { from: number; to: number } }): SpanWrite {
  const keys = lane.keys, n = keys.length, smooth = lane.smooth;
  let F = Math.max(0, r3(from)), T = Math.min(r3(to), songEnd);
  if (o?.edges) { F = Math.max(0, Math.min(F, r3(o.edges.from))); T = Math.max(T, Math.min(r3(o.edges.to), songEnd)); }
  if (T < F) T = F;
  const cache: RedrawCache = new Map();
  const wide = planEdges(lane, F, T);
  const keep = n ? keepEases(lane, wide.from, wide.to, songEnd, cache) : { ...wide, kept: 0 };
  const F2 = keep.from, T2 = keep.to;
  let dropped = 0, cutError = 0;
  let src: readonly KfPoint[] = incoming;
  if (keep.kept) {
    // (an ease kept whole holds the stretch — both edges on one, or less than a cut unit left past its key: the lane
    // stays as it was — a sliver of the incoming there would be two cuts under a unit apart)
    if (!(T2 - F2 >= MIN_SPAN_BEATS - EPS)) return { keys: keys.slice(), written: [], from: F2, to: T2, redrawn: 0, edgeError: 0, dropped: 0, changed: false, kept: keep.kept, easeHolds: true };
    const c = cutIncoming(incoming, F2 > wide.from ? F2 : -Infinity, T2 < wide.to ? T2 : Infinity, smooth);
    src = c.keys;
    dropped = c.dropped;
    cutError = c.err;
  }
  // the incoming keys: on the grid, 0..1, inside [F', T'] and the song, sorted, at most two a beat, spelled for this lane
  let inc: KfPoint[] = [];
  for (const k of src) {
    if (!k || !Number.isFinite(k[0]) || !Number.isFinite(k[1])) { dropped++; continue; }
    const b = r3(k[0]);
    if (b < F2 - EPS || b > T2 + EPS || b > songEnd + EPS) { dropped++; continue; }
    inc.push(k.length > 2 && k[2] !== undefined ? [b, clamp01(k[1]), k[2]] : [b, clamp01(k[1])]);
  }
  inc.sort(byBeat);
  const capped = capRuns(inc);
  inc = capped.keys;
  dropped += capped.dropped;
  for (let i = 0; i < inc.length - 1; i++) inc[i][2] = spellMode(inc[i], smooth);
  const base = { from: F2, to: T2, dropped, kept: keep.kept, cutError };
  // a stretch under a cut unit's width with nothing to write in it is no write: a head and a tail on (nearly) one beat
  // would only split a segment there — or re-draw an ease on both sides, or flatten a cut the edges sat on
  if (!inc.length && !(T2 - F2 >= MIN_SPAN_BEATS - EPS)) return { keys: keys.slice(), written: [], redrawn: 0, edgeError: 0, changed: false, ...base };
  if (!n) {
    const c = lane.constant ?? 0;
    if (inc.every((k) => k[1] === c)) return { keys: [], written: [], redrawn: 0, edgeError: 0, changed: false, ...base };
    const out: KfPoint[] = [];
    if (F2 > 0 && !(inc[0][0] === F2 && inc[0][1] === c)) out.push([F2, c, 'linear']);
    append(out, inc);
    const tail: KfPoint[] = T2 < songEnd ? [heldTail(T2, c, smooth)] : [];
    return finish(lane, out, inc, tail, 0, 0, base);
  }
  const head = headPart(lane, F2, cache);
  const out = head.before;
  if (F2 > 0 && !(inc.length && inc[0][0] === F2 && inc[0][1] === head.v)) out.push([F2, head.v, 'linear']);
  append(out, inc);
  const tail = tailPart(lane, T2, songEnd, cache);
  return finish(lane, out, inc, tail.keys, head.redrawn + tail.redrawn, Math.max(head.err, tail.err), base);
}

/** writeSpan's last step: the incoming last key against what follows it, the stacks capped, and what was written. */
function finish(lane: SpanLane, out: KfPoint[], inc: KfPoint[], after: readonly KfPoint[], redrawn: number, edgeError: number, base: { from: number; to: number; dropped: number; kept: number; cutError: number }): SpanWrite {
  let dropped = base.dropped;
  const L = inc.length ? inc[inc.length - 1] : null;
  const N = after.length ? after[0] : null;
  if (L && N && out[out.length - 1] === L) {
    if (N[0] === L[0] && N[1] === L[1]) out.pop();                   // on T' at the tail's value: one key, the tail
    else L[2] = 'linear';                                            // a tail follows: the incoming last says how it gets there
  }
  append(out, after);
  const capped = capRuns(out);
  dropped += capped.dropped;
  const kept = new Set(capped.keys);
  return { keys: capped.keys, written: inc.filter((k) => kept.has(k)), from: base.from, to: base.to, redrawn, edgeError: redrawn ? edgeError : 0, dropped, changed: !playsSame(lane.keys, capped.keys, lane.smooth), kept: base.kept, cutError: base.cutError };
}

// ---------- filling ----------

/** Where a fill starts: inside an entry unit on its leaving key (the section's boundary stays verbatim); a short eased crossing widens onto its start key. */
function fillHead(lane: SpanLane, f: number): number {
  const keys = lane.keys;
  const u = cutUnitAt(keys, f);
  if (u) return u.last;
  const i = crossingAt(keys, f);
  if (i < 0) return f;
  const k0 = keys[i - 1];
  if (exactHead(k0, keys[i], f, lane.smooth)) return f;
  return f - k0[0] < SHORT_SLICE_BEATS - EPS ? k0[0] : f;
}
/** Where a fill ends: an exit unit's arriving key; a short eased crossing widens onto its end key. */
function fillTail(lane: SpanLane, t: number): number {
  const keys = lane.keys;
  const u = cutUnitAt(keys, t);
  if (u) return u.first;
  const i = crossingAt(keys, t);
  if (i < 0) return t;
  const k1 = keys[i];
  if (exactTail(keys[i - 1], k1, t, lane.smooth)) return t;
  return k1[0] - t < SHORT_SLICE_BEATS - EPS ? k1[0] : t;
}

/**
 * CLEAR and FREEZE [0.25.0]: [from, to] filled — HOLD with the section's own first value h, LINE straight from it to the
 * value arriving at Ti. h is the value leaving the NOMINAL start — inside an entry unit its leaving key's — even where
 * the fill starts elsewhere [0.25.0 review]: a short eased crossing widens the fill onto its start key, as a write
 * does, and an ease no re-draw takes within REDRAW_TOL is kept whole, the fill starting on its end key (keepEases, counted
 * in `kept`); the key there keeps the lane arriving as it did, and the fill leaves it on h (a cut, unless they agree).
 * The cut units at the edges are the section's boundary and stay VERBATIM: the fill narrows inside them (Fi = the entry
 * unit's leaving key, Ti = the exit unit's arriving key) — each lane inside ITS OWN: `_o.edges` (a LINKed parameter's
 * unionEdges) is taken and left, a sibling's cut unit never moves a fill [0.25.0 review: it started a component on the
 * sibling's arriving key, before its own jump, and held the section before]. HOLD gives the exit unit's arriving key
 * the held value and leaves the rest of it, LINE makes no new cut there. Keys outside [Fi, Ti] by reference. A keyless
 * lane is untouched.
 */
export function fillSpan(lane: SpanLane, from: number, to: number, fill: 'line' | 'hold', songEnd: number, _o?: { edges?: { from: number; to: number } }): SpanWrite {
  const keys = lane.keys, n = keys.length, smooth = lane.smooth;
  const F = Math.max(0, r3(from)), T = Math.min(r3(to), songEnd);
  const same = (f: number, t: number, kept = 0): SpanWrite => ({ keys: keys.slice(), written: [], from: f, to: t, redrawn: 0, edgeError: 0, dropped: 0, changed: false, kept });
  if (!n || !(T > F)) return same(F, T);
  const cache: RedrawCache = new Map();
  let Fi = F, Ti = T, keptN = 0;
  for (let pass = 0; pass < 4; pass++) {
    const k = keepEases(lane, fillHead(lane, Fi), fillTail(lane, Ti), Infinity, cache);
    keptN += k.kept;
    if (k.from === Fi && k.to === Ti) break;
    Fi = k.from; Ti = k.to;
  }
  // (the edge units, or a kept ease, leave less than a unit's width: nothing to fill — an ease that did it holds the stretch)
  if (!(Ti - Fi >= MIN_SPAN_BEATS - EPS)) return keptN ? { ...same(Fi, Ti, keptN), easeHolds: true } : same(Fi, Ti);
  const uF = cutUnitAt(keys, F);
  const h = laneLeaving(lane, uF ? uF.last : F);
  let redrawn = 0, err = 0;
  // before Fi: the keys by reference — up to the LAST key on Fi (the leaving key, replaced by the fill's first; a lone
  // key whose value the fill does not take stays, the lane arriving on it); a segment crossing Fi keeps its head part
  // exactly (re-spelled or re-drawn when it must be)
  const out: KfPoint[] = [];
  const j = lowerBound(keys, Fi);
  if (j < n && keys[j][0] === Fi) {
    const last = upperBound(keys, Fi) - 1;
    append(out, keys.slice(0, last));
    if (last === j && keys[last][1] !== h && (j === 0 || segmentMode(keys[j - 1], smooth) !== 'stepped')) out.push(keys[last]);
  } else if (j > 0 && j < n) {
    const hp = headPart(lane, Fi, cache);
    append(out, hp.before);
    redrawn += hp.redrawn; err = Math.max(err, hp.err);
  } else append(out, keys.slice(0, j));
  const S: KfPoint = [Fi, h, 'linear'];
  out.push(S);
  const written: KfPoint[] = [S];
  // from Ti on
  const e0 = lowerBound(keys, Ti);
  if (e0 < n && keys[e0][0] === Ti) {
    const k = keys[e0];
    if (fill === 'line') append(out, keys.slice(e0));
    else if (unitOfKey(keys, e0)?.i0 === e0) {
      const E: KfPoint = e0 === n - 1 ? (k[2] !== undefined ? [Ti, h, k[2]] : [Ti, h]) : [Ti, h, spellMode(k, smooth)];
      out.push(E); written.push(E);
      append(out, keys.slice(e0 + 1));
    } else {
      if (h !== k[1]) { const E: KfPoint = [Ti, h, 'linear']; out.push(E); written.push(E); }
      append(out, keys.slice(e0));
    }
  } else if (e0 > 0 && e0 < n) {
    const tp = tailPart(lane, Ti, Infinity, cache);
    redrawn += tp.redrawn; err = Math.max(err, tp.err);
    if (fill === 'hold' && h !== tp.keys[0][1]) { const E: KfPoint = [Ti, h, 'linear']; out.push(E); written.push(E); }
    else if (fill === 'line') written.push(tp.keys[0]);
    append(out, tp.keys);
  } else {
    // past the last key (the value held) or before the first (the first value): the lane leaves Ti as it did — past
    // the last, the tail spelled as a held tail is (heldTail: a write after it left it mode-less mid-lane [0.25.0 final
    // review])
    const v = e0 >= n ? keys[n - 1][1] : keys[0][1];
    const endV = fill === 'hold' ? h : v;
    const open = Ti < songEnd || e0 < n;
    if (endV === v || !open) { const E: KfPoint = e0 < n ? [Ti, endV, 'linear'] : heldTail(Ti, endV, smooth); out.push(E); written.push(E); }
    else { const E: KfPoint = [Ti, endV, 'linear']; out.push(E, e0 < n ? [Ti, v, 'linear'] : heldTail(Ti, v, smooth)); written.push(E); }
    if (e0 < n) append(out, keys);
  }
  const capped = capRuns(out);
  const kept = new Set(capped.keys);
  return { keys: capped.keys, written: written.filter((k) => kept.has(k)), from: Fi, to: Ti, redrawn, edgeError: redrawn ? err : 0, dropped: capped.dropped, changed: !playsSame(keys, capped.keys, smooth), kept: keptN };
}

// ---------- run paste ----------

/**
 * Keys pasted as RUNS [0.25.0]: every lane key within `win` of a run — strictly: first − win < b < last + win, the very
 * arithmetic mergeIncoming uses for one key — goes, keys between runs stay, and every run key goes in (keys that
 * arrive together never erase each other). Runs sorted by beat and not overlapping; the result sorted and stable.
 */
export function mergeRuns(lane: readonly KfPoint[], runs: readonly (readonly KfPoint[])[], win = 0.05): KfPoint[] {
  const rs = runs.filter((r) => r.length).slice().sort((a, b) => a[0][0] - b[0][0]);
  if (!rs.length) return lane.slice();
  const firsts = rs.map((r) => r[0][0]);
  const gone = (b: number): boolean => {
    // the last run starting at or before b, and the next one
    let lo = 0, hi = rs.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (firsts[m] <= b) lo = m + 1; else hi = m; }
    const i = lo - 1;
    if (i >= 0) { const last = rs[i][rs[i].length - 1][0]; if (b <= last || Math.abs(b - last) < win) return true; }
    if (i + 1 < rs.length && Math.abs(firsts[i + 1] - b) < win) return true;
    return false;
  };
  const kept = lane.filter((k) => !gone(k[0]));
  const incoming: KfPoint[] = [];
  for (const r of rs) append(incoming, r);
  incoming.sort(byBeat);
  const out: KfPoint[] = [];
  let i = 0, j = 0;
  while (i < kept.length || j < incoming.length) {
    if (j >= incoming.length || (i < kept.length && kept[i][0] < incoming[j][0])) out.push(kept[i++]);
    else out.push(incoming[j++]);
  }
  return out;
}
