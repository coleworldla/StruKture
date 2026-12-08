/**
 * The one evaluator of a keyframe lane — pure, so playback (keyframes.ts →
 * meters, ROUTING) and the LightAct export (lightactBake.ts, in a worker) read
 * the same function and can never disagree about what a track is worth at a
 * song time.
 *
 * No store, no DOM and no engine globals in here: everything a value depends on
 * arrives as an argument or inside a frozen `EvalSnapshot`. `sampleKeys`,
 * `moodKeyOf` and `applyMoods` moved here unchanged from keyframes.ts / moods.ts,
 * which re-export them.
 *
 * The MODE REGISTRY [0.25.0] lives here too: what each of the five named modes is
 * (kind, curvature, mirror), so the readers that used to spell them out by hand ask
 * one table — bit for bit what they answered before, and no new mode.
 */
import { secondsToBeat, type TempoRange } from './tempoMap';
import type { KfPoint } from './state';

/**
 * Bump when a change here alters the value of an existing project's track (reports carry it).
 * eval.2 [0.23.0]: a segment can BEND (`bend:<tau>`) — a build before it plays a bend as a straight line.
 * eval.3 [0.26.0]: a segment can be any EASE (`ease:<s0>,<s1>`, end slopes 0…3) — a build before it plays an ease as a straight line.
 */
export const EVALUATOR_VERSION = 'strukture.eval.3';

/** Two keys closer than this (beats) do not ramp: `sampleKeys` divides by at least this, so the segment ends in a jump. */
export const MIN_SEGMENT_BEATS = 1e-6;

export type SegmentMode = 'linear' | 'smooth' | 'stepped' | 'easein' | 'easeout' | 'bend' | 'ease';

/** A curvature smaller than this is a straight line — the one threshold every reader of a bend uses. */
export const BEND_MIN = 5e-4;

/** The steepest end slope an EASE may name, as a share of its chord's slope (the box [0, EASE_MAX]² is monotone and no steeper than 3). */
export const EASE_MAX = 3;
/** A slice of an EASE whose slopes leave the box by no more than this is still exact (the round-off of `1 − P(a)` at a ≥ 0.995 on a parent with s1 = 0). */
export const EASE_SLICE_EPS = 1e-7;

/** One half of `ease:<s0>,<s1>`: a plain decimal with an optional sign and exponent — what easeString writes. No blank, hex, Infinity or NaN. */
const EASE_HALF = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const clampSlope = (x: number) => Math.max(0, Math.min(EASE_MAX, x));

// The one-entry parse cache of easeSlopes: a lane's repeated string is parsed once per run of samples (cost.ts's pattern —
// two scalars, never a shared array; NaN marks the last text as malformed). Invisible to every caller: the results are Object.is-equal.
let lastEaseText = '';
let lastEase0 = NaN;
let lastEase1 = NaN;

/** Parse `ease:<s0>,<s1>` into the cache: the raw pair (before the clamp), or NaN for a string that is no ease. */
function parseEase(mode: string): void {
  lastEaseText = mode;
  lastEase0 = NaN; lastEase1 = NaN;
  const i = mode.indexOf(',', 5);
  if (i < 0 || mode.indexOf(',', i + 1) >= 0) return;
  const a = mode.slice(5, i), b = mode.slice(i + 1);
  if (!EASE_HALF.test(a) || !EASE_HALF.test(b)) return;
  lastEase0 = Number(a); lastEase1 = Number(b);
}

/**
 * The end slopes (s0, s1) of an EASE mode string `ease:<s0>,<s1>` — each a share of the chord's slope, clamped into
 * [0, EASE_MAX] as bendTau clamps τ into ±1; null when the string is not an ease (any other mode, a malformed or
 * non-numeric half, anything that is not a string). THE classifier, the sibling of bendTau: playback, the export baker
 * and every copy of a key read an ease through it. A fresh two-element array each call (the parse is cached, §1.1).
 */
export function easeSlopes(mode: unknown): [number, number] | null {
  if (typeof mode !== 'string' || !mode.startsWith('ease:')) return null;
  if (mode !== lastEaseText) parseEase(mode);
  return Number.isNaN(lastEase0) ? null : [clampSlope(lastEase0), clampSlope(lastEase1)];
}

/** The mode string of a pair of end slopes, clamped into the box, in JavaScript's shortest round-trip digits: `easeSlopes(easeString(a, b))` is the clamped pair, Object.is. */
export function easeString(s0: number, s1: number): string {
  return `ease:${clampSlope(s0)},${clampSlope(s1)}`;
}

/**
 * The mode string a POINTED writer (the EASE pad, the tangent handles, SPLINE) spells for a pair: the name at exactly a named
 * point — (1,1) linear, (0,0) smooth, (0,3) ease-in, (3,0) ease-out — else easeString. The kernel's slices, the split and the
 * mirrors never come through here: they spell easeString even at a named point (a slice of a named segment is not that mode).
 */
export function easeMode(s0: number, s1: number): string {
  const a = clampSlope(s0), b = clampSlope(s1);
  if (a === 1 && b === 1) return 'linear';
  if (a === 0 && b === 0) return 'smooth';
  if (a === 0 && b === 3) return 'easein';
  if (a === 3 && b === 0) return 'easeout';
  return easeString(a, b);
}

/**
 * The end slopes of any playable, non-hold mode — for the pad and the handles: linear [1,1], smooth [0,0], ease-in [0,3],
 * ease-out [3,0], a bend on its arm (τ > 0: [1 + 2τ, 1 − τ]; τ < 0: [1 + τ, 1 − 2τ]), an ease its own pair; STEPPED null (a
 * hold has no slope). A missing mode is the lane's default, a malformed one plays straight: [1,1].
 */
export function slopesOfMode(mode: string | undefined, trackSmooth: boolean | undefined): [number, number] | null {
  const m = mode || (trackSmooth !== false ? 'smooth' : 'linear');
  const kind = modeKindOf(m) ?? 'linear';
  switch (kind) {
    case 'stepped': return null;
    case 'linear': return [1, 1];
    case 'smooth': return [0, 0];
    case 'easein': return [0, 3];
    case 'easeout': return [3, 0];
    case 'bend': { const tau = bendTau(m); return tau > 0 ? [1 + 2 * tau, 1 - tau] : [1 + tau, 1 - 2 * tau]; }
    case 'ease': return easeSlopes(m);
  }
}

/**
 * The curvature τ of a BEND mode string `bend:<τ>` — −1…1, +1 = ease-out, −1 = ease-in —
 * clamped to that range; NaN when the string is not a bend (any other mode, a malformed or
 * non-finite number, a curvature under BEND_MIN, anything that is not a string). THE classifier:
 * playback, the export baker and every copy of a key read a bend through it, so they can never
 * disagree about what a lane is. Returns a number (no allocation: it runs per drawn pixel).
 */
export function bendTau(mode: unknown): number {
  if (typeof mode !== 'string' || !mode.startsWith('bend:')) return NaN;
  const tau = Number(mode.slice(5));
  if (!Number.isFinite(tau)) return NaN;
  const t = Math.max(-1, Math.min(1, tau));
  return Math.abs(t) < BEND_MIN ? NaN : t;
}

/**
 * The canonical mode string for a curvature τ: a straight line is 'linear', ±1 are 'easeout' /
 * 'easein' (the same curve, bit for bit), anything between is `bend:<τ to 3 decimals>`.
 */
export function bendMode(tau: number): string {
  if (!Number.isFinite(tau)) return 'linear';
  const t = Math.max(-1, Math.min(1, tau));
  if (Math.abs(t) < BEND_MIN) return 'linear';
  if (t >= 1 - BEND_MIN) return 'easeout';
  if (t <= -1 + BEND_MIN) return 'easein';
  const s = t.toFixed(3);
  return Number(s) === 0 ? 'linear' : `bend:${s}`;
}

// ---------- the mode registry [0.25.0] ----------

/** The five modes a key names outright, in menu order. A bend is not one of them: it is `bend:<τ>`, read by bendTau. */
export type NamedMode = 'linear' | 'smooth' | 'stepped' | 'easein' | 'easeout';

/**
 * What a named mode IS, in one place: the kind playback plays it as, its curvature on the bend scale (linear 0, ease-in
 * −1, ease-out +1 — smooth is an S and stepped a hold, so they have none), the mode it becomes played backwards, and the
 * steepest slope of its progress (informational — linear 1, smooth 1.5, ease-in / ease-out 3, stepped 0 because it holds;
 * easeSlope's [0, 0, 1] for stepped is the progress a caller never plays).
 */
export interface ModeDef {
  readonly name: NamedMode;
  readonly kind: Exclude<SegmentMode, 'bend' | 'ease'>;
  readonly tau: number | null;
  readonly mirror: NamedMode;
  readonly maxSlope: number;
}

const LINEAR: ModeDef = Object.freeze({ name: 'linear', kind: 'linear', tau: 0, mirror: 'linear', maxSlope: 1 });
const SMOOTH: ModeDef = Object.freeze({ name: 'smooth', kind: 'smooth', tau: null, mirror: 'smooth', maxSlope: 1.5 });
const STEPPED: ModeDef = Object.freeze({ name: 'stepped', kind: 'stepped', tau: null, mirror: 'stepped', maxSlope: 0 });
const EASE_IN: ModeDef = Object.freeze({ name: 'easein', kind: 'easein', tau: -1, mirror: 'easeout', maxSlope: 3 });
const EASE_OUT: ModeDef = Object.freeze({ name: 'easeout', kind: 'easeout', tau: 1, mirror: 'easein', maxSlope: 3 });

/** The named modes in menu order (the order 1–5 set them in and every menu lists them). No new mode in 0.25.0. */
export const MODE_REGISTRY: readonly ModeDef[] = Object.freeze([LINEAR, SMOOTH, STEPPED, EASE_IN, EASE_OUT]);

/**
 * The registry entry of a named mode, or undefined. A switch, never an object lookup: 'constructor', '__proto__',
 * 'toString' and 'hasOwnProperty' are not modes (a lookup in an object literal hands back its prototype's members).
 * No allocation — it runs per drawn segment.
 */
export function namedMode(m: unknown): ModeDef | undefined {
  switch (m) {
    case 'linear': return LINEAR;
    case 'smooth': return SMOOTH;
    case 'stepped': return STEPPED;
    case 'easein': return EASE_IN;
    case 'easeout': return EASE_OUT;
    default: return undefined;
  }
}

/** Whether `m` is one of the five named modes (a bend is not). */
export function isNamedMode(m: unknown): m is NamedMode {
  return namedMode(m) !== undefined;
}

/** The kind a mode string plays as: a named mode its own, a valid bend 'bend', a well-formed ease 'ease' [0.26.0], anything else (no mode, a malformed one) null. */
export function modeKindOf(m: unknown): SegmentMode | null {
  const d = namedMode(m);
  if (d) return d.kind;
  if (!Number.isNaN(bendTau(m))) return 'bend';
  return easeSlopes(m) !== null ? 'ease' : null;
}

/**
 * A mode string a key can carry, canonical (a bend to 3 decimals), or null when it is none of them — a malformed bend
 * (`bend:abc`, a curvature under BEND_MIN) is 'linear', which is what playback makes of it. kfGen's cleanMode, moved here.
 * An ease [0.26.0] is the user's own digits, verbatim, while both its halves lie in the box; one the clamp moved is re-spelled
 * as the clamped pair (`ease:7,-2` → `ease:3,0`), as `bend:1.5` is 'easeout' — no stored string names a slope that does not play.
 */
export function canonicalMode(m: unknown): string | null {
  if (isNamedMode(m)) return m;
  if (easeSlopes(m) !== null) {
    // (the cache holds the parsed halves of m now: the in-box test is on the numbers before the clamp)
    const a = lastEase0, b = lastEase1;
    return a >= 0 && a <= EASE_MAX && b >= 0 && b <= EASE_MAX ? (m as string) : easeString(a, b);
  }
  if (typeof m !== 'string' || !m.startsWith('bend:')) return null;
  const tau = bendTau(m);
  return Number.isNaN(tau) ? 'linear' : bendMode(tau);
}

/**
 * A bend a writer may store [0.41.0]: `bend:` and a plain ASCII decimal (EASE_HALF) that is finite. Playback reads more
 * (bendTau takes whatever Number() takes) and nothing stored plays differently; set_keyframes stores only this.
 */
export function wellFormedBend(m: unknown): boolean {
  if (typeof m !== 'string' || !m.startsWith('bend:')) return false;
  const s = m.slice(5);
  return EASE_HALF.test(s) && Number.isFinite(Number(s));
}

/** Whether set_keyframes takes `m` as a key's mode [0.41.0]: none, a named mode, a well-formed ease (clamped on write) or bend. */
export function modeWritable(m: unknown): boolean {
  if (m == null) return true;
  if (typeof m === 'string' && m.startsWith('bend:')) return wellFormedBend(m);
  return canonicalMode(m) !== null;
}

/**
 * The segment's mode as a string that plays it exactly [0.41.0] — the lanes feed, the bridge and BAKE's job: a named mode
 * as is, a bend as `bend:` + τ in shortest round-trip digits (never rounded, unlike segmentModeString), an ease as
 * easeString of its clamped pair, a missing mode the lane default, anything else 'linear'. segmentValueAt plays it
 * Object.is-identically.
 */
export function exactModeString(key: KfPoint, trackSmooth: boolean | undefined): string {
  const m = key[2] || (trackSmooth !== false ? 'smooth' : 'linear');
  const d = namedMode(m);
  if (d) return d.name;
  const tau = bendTau(m);
  if (!Number.isNaN(tau)) return `bend:${tau}`;
  const s = easeSlopes(m);
  return s ? easeString(s[0], s[1]) : 'linear';
}

/** The mode of the segment that starts at `key`: its own, else the track's default (smooth unless the track says linear). */
export function segmentMode(key: KfPoint, trackSmooth: boolean | undefined): SegmentMode {
  return modeKindOf(key[2] || (trackSmooth !== false ? 'smooth' : 'linear')) ?? 'linear';
}

/** The curvature of the segment that starts at `key` (0 when it is not a bend). */
export function segmentBend(key: KfPoint): number {
  const t = bendTau(key[2]);
  return Number.isNaN(t) ? 0 : t;
}

/** The end slopes of the segment that starts at `key` when it is an EASE, else null — segmentBend's sibling, for the baker [0.26.0]. */
export function segmentEase(key: KfPoint): [number, number] | null {
  return easeSlopes(key[2]);
}

/**
 * The segment's mode as a string a copy of the key can carry: its bend in full (`bend:0.350`), an ease as the key
 * spells it (every digit) [0.26.0], else what segmentMode says — never a bare 'bend' or 'ease', which would lose the shape.
 */
export function segmentModeString(key: KfPoint, trackSmooth: boolean | undefined): string {
  const mode = segmentMode(key, trackSmooth);
  return mode === 'bend' ? bendMode(segmentBend(key)) : mode === 'ease' ? (key[2] as string) : mode;
}

/**
 * How far (0…1) from its first value to its last a segment is at `u` (0…1) of the way through it
 * in time — the very expressions playback samples with, and the function the export baker models
 * its cubic pieces with. A BEND blends the straight line with ease-out (τ > 0) or ease-in (τ < 0):
 * a cubic through 0 and 1, monotonic for |τ| ≤ 1, no steeper than 3, and exactly ease-out / ease-in
 * at ±1. An EASE [0.26.0] is the cubic Hermite through 0 and 1 with end slopes s0 and s1 (each 0…3, a
 * share of the chord's slope: 1 the chord, 0 flat) — monotone and no steeper than 3 on that box; the
 * ONE Hermite expression of the program, and the only kind that takes it: every named mode and every
 * bend keeps its own expression above, bit for bit (they are points of the Hermite in the maths, not in
 * float). A STEPPED segment never ramps (callers hold its first value); it is `u` here.
 */
export function easeUnit(mode: SegmentMode, tau: number, u: number, s0 = 0, s1 = 0): number {
  switch (mode) {
    case 'smooth': return u * u * (3 - 2 * u);
    case 'easein': return u * u * u;
    case 'easeout': return 1 - Math.pow(1 - u, 3);
    case 'bend': return tau > 0 ? (1 - tau) * u + tau * (1 - Math.pow(1 - u, 3)) : (1 + tau) * u - tau * (u * u * u);
    case 'linear': case 'stepped': return u;
    case 'ease': return u * u * (3 - 2 * u) + s0 * (u * (1 - u) * (1 - u)) + s1 * (u * u * (u - 1));
  }
}

/** easeUnit's slope, d/du = q2·u² + q1·u + q0, as [q2, q1, q0] — kept beside it so the two cannot drift apart. */
export function easeSlope(mode: SegmentMode, tau: number, s0 = 0, s1 = 0): [number, number, number] {
  switch (mode) {
    case 'smooth': return [-6, 6, 0];
    case 'easein': return [3, 0, 0];
    case 'easeout': return [3, -6, 3];
    case 'bend': return tau > 0 ? [3 * tau, -6 * tau, 1 + 2 * tau] : [-3 * tau, 0, 1 + tau];
    case 'linear': case 'stepped': return [0, 0, 1];
    case 'ease': return [3 * s0 + 3 * s1 - 6, 6 - 4 * s0 - 2 * s1, s0];
  }
}

/**
 * The segment k0 → k1 at beat b — sampleKeys' per-segment arithmetic, the same expressions in the same order, so the
 * two can never disagree by a bit. No guard (the caller knows k0 ≤ b ≤ k1, or wants the formula anyway) and no
 * allocation. A segment shorter than MIN_SEGMENT_BEATS divides by that floor instead: it ends in a jump. An EASE
 * [0.26.0] is read inside the last else, after the bend test: every string that reached that point before leaves `t`
 * untouched unless it is a well-formed `ease:`.
 */
export function segmentValueAt(k0: KfPoint, k1: KfPoint, b: number, smooth: boolean): number {
  const b0 = k0[0], v0 = k0[1];
  const m = k0[2] || (smooth !== false ? 'smooth' : 'linear');
  if (m === 'stepped') return v0;
  const b1 = k1[0], v1 = k1[1];
  let t = (b - b0) / Math.max(1e-6, b1 - b0);
  if (m === 'smooth') t = t * t * (3 - 2 * t); else if (m === 'easein') t = t * t * t; else if (m === 'easeout') t = 1 - Math.pow(1 - t, 3);
  else { const tau = bendTau(m); if (!Number.isNaN(tau)) t = easeUnit('bend', tau, t); else { const s = easeSlopes(m); if (s) t = easeUnit('ease', 0, t, s[0], s[1]); } }
  return v0 + (v1 - v0) * t;
}

// ---------- slices and mirrors of a shape [0.26.0] ----------

/** An ease played backwards: the slopes swapped (1 − P_{s0,s1}(1 − u) = P_{s1,s0}(u)), in full digits; null for anything that is not an ease. */
export function mirrorEase(mode: unknown): string | null {
  const s = easeSlopes(mode);
  return s ? easeString(s[1], s[0]) : null;
}

/** The τ of the head [0, a] of a bend τ < 0 (a the share kept) — span.ts's expression of 0.25.0, text for text: bit-identical to the keys it wrote. */
export function bendHeadTau(tau: number, a: number): number {
  return (tau * a * a) / ((1 + tau) - tau * a * a);
}

/** The τ of the tail [a, 1] of a bend τ > 0 (a the share cut away) — span.ts's expression of 0.25.0, text for text. */
export function bendTailTau(tau: number, a: number): number {
  const c = (1 - a) * (1 - a);
  return (tau * c) / ((1 - tau) + tau * c);
}

const inSliceBox = (x: number) => x >= -EASE_SLICE_EPS && x <= EASE_MAX + EASE_SLICE_EPS;

/**
 * The end slopes of the head [0, a] of an ease (s0, s1) as an ease of its own: a sub-interval of a Hermite is a Hermite,
 * (a·s0 / P(a), a·P'(a) / P(a)). Null unless 0 < a < 1, 0 < P(a) < 1 and both slopes lie within EASE_SLICE_EPS of the box
 * (about 5 % of slices, near the (3,3) corner, are steeper than 3 — the caller re-draws those as it does today); the pair
 * comes back clamped into the box (an overshoot that size moves the curve by 1.5e-8 of the rise at most).
 */
export function easeHeadSlopes(s0: number, s1: number, a: number): [number, number] | null {
  if (!(a > 0 && a < 1)) return null;
  const Pa = easeUnit('ease', 0, a, s0, s1);
  if (!(Pa > 0 && Pa < 1)) return null;
  const [q2, q1, q0] = easeSlope('ease', 0, s0, s1);
  const dPa = q2 * a * a + q1 * a + q0;
  const h0 = a * s0 / Pa, h1 = a * dPa / Pa;
  return inSliceBox(h0) && inSliceBox(h1) ? [clampSlope(h0), clampSlope(h1)] : null;
}

/** The end slopes of the tail [a, 1] of an ease (s0, s1): ((1 − a)·P'(a) / (1 − P(a)), (1 − a)·s1 / (1 − P(a))) — easeHeadSlopes' rules. */
export function easeTailSlopes(s0: number, s1: number, a: number): [number, number] | null {
  if (!(a > 0 && a < 1)) return null;
  const Pa = easeUnit('ease', 0, a, s0, s1);
  if (!(Pa > 0 && Pa < 1)) return null;
  const [q2, q1, q0] = easeSlope('ease', 0, s0, s1);
  const dPa = q2 * a * a + q1 * a + q0;
  const t0 = (1 - a) * dPa / (1 - Pa), t1 = (1 - a) * s1 / (1 - Pa);
  return inSliceBox(t0) && inSliceBox(t1) ? [clampSlope(t0), clampSlope(t1)] : null;
}

/** Sample a track at beat `b` (prototype sampleKeys). An empty track is 0; outside the keyed span the first / last value holds. */
export function sampleKeys(keys: KfPoint[] | undefined, b: number, smooth = true): number {
  if (!keys || !keys.length) return 0;
  if (b <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    if (b <= keys[i][0]) return segmentValueAt(keys[i - 1], keys[i], b, smooth);
  }
  return keys[keys.length - 1][1];
}

/**
 * sampleKeys for keys KNOWN to be sorted by beat — a binary search where sampleKeys scans, and Object.is-equal to it on
 * every sorted lane (NaN and ±Infinity included): the same guards first, then the first i ≥ 1 with b ≤ keys[i][0] (the
 * key sampleKeys' scan stops at: on sorted keys that test is false, then true, so the search lands on the same one),
 * then the same segment arithmetic. Unsorted keys (a loaded lane is never sort-checked) must keep the scan.
 */
export function sampleKeysSorted(keys: KfPoint[] | undefined, b: number, smooth = true): number {
  if (!keys || !keys.length) return 0;
  const n = keys.length;
  if (b <= keys[0][0]) return keys[0][1];
  if (!(b <= keys[n - 1][0])) return keys[n - 1][1];                  // past the last key — and NaN, which no key is ≥
  let lo = 1, hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (b <= keys[mid][0]) hi = mid; else lo = mid + 1;
  }
  return segmentValueAt(keys[lo - 1], keys[lo], b, smooth);
}

// ---------- moods ----------

export interface EvalMoodMod { gain: number; offset: number; invert: boolean }
/** What the evaluator needs of a mood (moods.ts' Mood is one). */
export interface EvalMood { weight: number; mods: Record<string, EvalMoodMod> }

export interface MoodIdentity {
  id: string;
  name: string;
  /**
   * The mood key this lane keeps whatever it is called now. Set when a lane is renamed to a Notch
   * parameter's exact label, so the rename does not silently detach (or attach) a mood's shaping.
   */
  moodKey?: string;
}

/** Named tracks match by name (portable across songs and projects); unnamed ones by id; a pinned `moodKey` wins. */
export function moodKeyOf(tr: MoodIdentity): string {
  if (tr.moodKey) return tr.moodKey;
  const n = tr.name.trim().toLowerCase();
  return n ? 'name:' + n : 'id:' + tr.id;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** Reshape one sampled value through every active mood, in order. */
export function applyMoods(key: string, v: number, list: readonly EvalMood[]): number {
  let out = v;
  for (const m of list) {
    if (m.weight <= 0) continue;
    const mod = m.mods[key];
    if (!mod) continue;
    const base = mod.invert ? 1 - out : out;
    const target = clamp01(base * mod.gain + mod.offset);
    out += (target - out) * clamp01(m.weight);
  }
  return out;
}

// ---------- one scalar lane ----------

export interface EvalTiming { beatDur: number; tempoMap?: TempoRange[] }
export interface EvalTrack extends MoodIdentity { smooth: boolean; keys: KfPoint[] }

/**
 * A lane's output at `seconds` of song time: its keys sampled on the tempo map (or, with no key,
 * the component's explicit constant — 0 for a lane that has none, as it always was), reshaped by
 * the moods.
 */
export function evaluateScalar(tr: EvalTrack, timing: EvalTiming, moods: readonly EvalMood[], seconds: number, constant?: number): number {
  const base = tr.keys.length ? sampleKeys(tr.keys, secondsToBeat(timing, seconds), tr.smooth) : (constant ?? 0);
  return applyMoods(moodKeyOf(tr), base, moods);
}

/** evaluateScalar through sampleKeysSorted — for a lane whose keys are known to be sorted (the baker proves it). Object.is-equal to it. */
export function evaluateScalarSorted(tr: EvalTrack, timing: EvalTiming, moods: readonly EvalMood[], seconds: number, constant?: number): number {
  const base = tr.keys.length ? sampleKeysSorted(tr.keys, secondsToBeat(timing, seconds), tr.smooth) : (constant ?? 0);
  return applyMoods(moodKeyOf(tr), base, moods);
}

// ---------- frozen snapshot (export) ----------

export interface EvalComponent {
  id: string;
  label: string;
  trackId: string;
  /** the explicit value while the lane has no key */
  constantValue: number;
}

export interface EvalGroup { id: string; label: string; kind: string; components: EvalComponent[] }

/**
 * Everything an export evaluates, copied out of the live engine once: a worker (or a later
 * retry) never reads `E`, another song, or a mood fader somebody is moving.
 */
export interface EvalSnapshot {
  evaluatorVersion: string;
  songId: string;
  songTitle: string;
  /** song-local seconds; a show offset (tcOffset) is never part of curve time */
  durationSeconds: number;
  timing: EvalTiming;
  tracks: EvalTrack[];
  groups: EvalGroup[];
  /** the mood stack as captured: order, faders and per-lane shaping */
  moods: EvalMood[];
  capturedAt: string;
}

export function snapshotTrack(s: EvalSnapshot, trackId: string): EvalTrack | undefined {
  return s.tracks.find((t) => t.id === trackId);
}

export function snapshotComponent(s: EvalSnapshot, componentId: string): { group: EvalGroup; component: EvalComponent } | undefined {
  for (const g of s.groups) { const c = g.components.find((x) => x.id === componentId); if (c) return { group: g, component: c }; }
  return undefined;
}

/** The explicit constant of the component that owns a lane, if any. */
export function snapshotConstant(s: EvalSnapshot, trackId: string): number | undefined {
  for (const g of s.groups) for (const c of g.components) if (c.trackId === trackId) return c.constantValue;
  return undefined;
}

export function evaluateTrack(s: EvalSnapshot, trackId: string, songSeconds: number): number {
  const tr = snapshotTrack(s, trackId);
  if (!tr) throw new Error(`no lane ${trackId} in the snapshot`);
  return evaluateScalar(tr, s.timing, s.moods, songSeconds, snapshotConstant(s, trackId));
}

export function evaluateComponent(s: EvalSnapshot, componentId: string, songSeconds: number): number {
  const hit = snapshotComponent(s, componentId);
  if (!hit) throw new Error(`no component ${componentId} in the snapshot`);
  const tr = snapshotTrack(s, hit.component.trackId);
  if (!tr) throw new Error(`component ${hit.component.label} points at a lane that is not in the snapshot`);
  return evaluateScalar(tr, s.timing, s.moods, songSeconds, hit.component.constantValue);
}
