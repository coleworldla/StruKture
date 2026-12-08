/**
 * DISGUISE BRIDGE [0.50.0] — Designer's own keyframe evaluator, as measured in Designer r32.4.22 (2026-11-01, on a
 * scratch track: 96 random key sets read back through FieldSequence.eval agree with this file to float32, 6e-8).
 *
 * A Designer field is a list of keys `[beat, value, interpolation]`, time in TRACK BEATS (double), value float32:
 *
 *   select (0)  the key's value is held until the next key
 *   linear (1)  a straight line to the next key
 *   cubic  (2)  a Hermite segment whose tangents are Designer's own — nothing on the key sets them:
 *                 m_i = (v[i+1] − v[i−1]) / (t[i+1] − t[i−1])   (per beat, from the neighbours' values)
 *                 m_i = 0 at the first and the last key, and where key i is an extremum or a plateau
 *                       ((v_i − v_{i−1}) · (v_{i+1} − v_i) ≤ 0)
 *               the tangents never look at the neighbours' interpolation
 *
 * A segment follows its LEFT key's interpolation; before the first key and after the last the end key's value holds; the
 * field's range clamps the result. The baker (disguiseBake.ts) proves its keys with this file before they are written,
 * and reads them back through Designer itself after.
 */

/** Designer's interpolation codes (d3.Key.select / linear / cubic). */
export const D3_SELECT = 0;
export const D3_LINEAR = 1;
export const D3_CUBIC = 2;
export type D3Interp = typeof D3_SELECT | typeof D3_LINEAR | typeof D3_CUBIC;

/** One Designer key: [beat, value, interpolation]. */
export type D3Key = [number, number, D3Interp];

/** d3.Key.tEpsilon: keys closer than this to the first key move it (measured), so the baker keeps every key this far apart. */
export const D3_T_EPSILON = 1 / 1024;

/** Math.fround: Designer stores a key's value as float32. */
export const f32 = (v: number): number => Math.fround(v);

/** Designer's tangent at key i (per beat). */
export function d3Tangent(keys: readonly D3Key[], i: number): number {
  const n = keys.length;
  if (i <= 0 || i >= n - 1) return 0;
  const vp = keys[i - 1][1], v = keys[i][1], vn = keys[i + 1][1];
  if ((v - vp) * (vn - v) <= 0) return 0;
  return (vn - vp) / (keys[i + 1][0] - keys[i - 1][0]);
}

/** The segment index holding `beat` (keys[i][0] ≤ beat < keys[i+1][0]), by binary search; -1 before the first key. */
export function d3SegmentAt(keys: readonly D3Key[], beat: number): number {
  if (!keys.length || beat < keys[0][0]) return -1;
  let lo = 0, hi = keys.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (keys[mid][0] <= beat) lo = mid; else hi = mid - 1;
  }
  return lo;
}

/** The value of one segment (i, i+1) at `beat`, unclamped. */
export function d3SegmentValue(keys: readonly D3Key[], i: number, beat: number): number {
  const [t0, v0, mode] = keys[i];
  const [t1, v1] = keys[i + 1];
  if (mode === D3_SELECT) return v0;
  const h = t1 - t0;
  const u = h > 0 ? (beat - t0) / h : 1;
  if (mode === D3_LINEAR) return v0 + (v1 - v0) * u;
  const m0 = d3Tangent(keys, i), m1 = d3Tangent(keys, i + 1);
  const u2 = u * u, u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * v0 + (u3 - 2 * u2 + u) * h * m0 + (-2 * u3 + 3 * u2) * v1 + (u3 - u2) * h * m1;
}

/** A field's value at `beat`, as Designer plays it (keys sorted by time; `range` = the field's [min, max] when it has one). */
export function d3Eval(keys: readonly D3Key[], beat: number, range?: readonly [number, number] | null): number {
  if (!keys.length) return 0;
  const i = d3SegmentAt(keys, beat);
  const v = i < 0 ? keys[0][1] : i >= keys.length - 1 ? keys[keys.length - 1][1] : d3SegmentValue(keys, i, beat);
  return range ? Math.min(range[1], Math.max(range[0], v)) : v;
}

/** The keys as Designer stores them: value float32, interpolation an integer 0…2. */
export function d3Stored(keys: readonly D3Key[]): D3Key[] {
  return keys.map(([t, v, m]) => [t, f32(v), m]);
}
