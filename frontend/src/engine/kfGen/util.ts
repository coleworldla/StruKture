/**
 * Key arithmetic the generators and modifiers share — pure over key arrays, never a lane or a store.
 *
 * The one promise everything here keeps: what `normalizeKeys` hands back is something a lane can
 * hold and the LightAct export accepts — sorted, finite, 0…1, on the 1e-3 beat grid, an explicit
 * mode on every key but the last, the first key on the range's start and the last on its end,
 * nothing outside it, and at most two keys on one beat (a cut).
 */
import { bendMode, bendTau, canonicalMode, easeHeadSlopes, easeSlope, easeSlopes, easeString, easeTailSlopes, easeUnit, mirrorEase, modeKindOf, namedMode, sampleKeys, segmentMode, segmentValueAt } from '../parameterEvaluation';
import type { KfPoint } from '../state';

export const r3 = (x: number) => Math.round(x * 1000) / 1000;
export const clamp01 = (v: number) => (v > 1 ? 1 : v < 0 ? 0 : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const byBeat = (a: KfPoint, b: KfPoint) => a[0] - b[0];
const copy = (k: KfPoint): KfPoint => (k.length > 2 && k[2] ? [k[0], k[1], k[2]] : [k[0], k[1]]);

/** A value this far or further from its neighbouring sample is a jump (a cut), not a slope. */
export const JUMP = 0.15;
/** Keys closer than this (beats) are one cut when thinning (as KEYFRAMES counts them). */
export const CUT_UNIT_BEATS = 0.02;

/**
 * A mode string a key can carry, canonical (a bend to 3 decimals), or null when it is none of them — the registry's
 * canonicalMode (parameterEvaluation), which this was until 0.25.0 moved it there.
 */
export function cleanMode(m: unknown): string | null {
  return canonicalMode(m);
}

/** The mode a generated key plays with: its own, else linear. */
export const modeOf = (k: KfPoint): string => canonicalMode(k[2]) ?? 'linear';

/**
 * How far (0…1) a segment of this mode is from its first value to its last at `u` of the way through it. A STEPPED
 * segment never gets there (0: it holds); a named ease is the registry's kind, a bend its curvature, anything else a
 * straight line (u).
 */
export function segProgress(mode: string, u: number): number {
  const d = namedMode(mode);
  if (d) return d.kind === 'stepped' ? 0 : easeUnit(d.kind, 0, u);
  const tau = bendTau(mode);
  if (!Number.isNaN(tau)) return easeUnit('bend', tau, u);
  const s = easeSlopes(mode);
  return s ? easeUnit('ease', 0, u, s[0], s[1]) : u;
}

/** The lane's value at `b` (arriving there: a jump AT b has not happened yet). */
export function valueAt(keys: readonly KfPoint[], b: number, smooth = false): number {
  return sampleKeys(keys as KfPoint[], b, smooth);
}

/** The lane's value just after `b` — the value a cut or a STEPPED jump at `b` lands on. */
export function valueAfter(keys: readonly KfPoint[], b: number, smooth = false): number {
  if (!keys.length) return 0;
  let j = -1;
  for (let i = 0; i < keys.length; i++) { if (keys[i][0] <= b + 1e-9) j = i; else break; }
  if (j < 0) return keys[0][1];
  if (j === keys.length - 1 || Math.abs(keys[j][0] - b) < 1e-9) return keys[j][1];
  return sampleKeys(keys as KfPoint[], b, smooth);
}

/** The segment k0 → k1 at beat b (k0 ≤ b ≤ k1) — sampleKeys' own arithmetic (segmentValueAt), for one segment; at or before k0, k0's value. */
export function segValue(k0: KfPoint, k1: KfPoint, b: number, smooth: boolean): number {
  if (b <= k0[0]) return k0[1];
  return segmentValueAt(k0, k1, b, smooth);
}

/**
 * valueAt and valueAfter for beats that only ever go forward — a cursor each, so reading a lane at
 * every one of n beats costs n + keys, not n × keys.
 */
export function keyReader(keys: readonly KfPoint[], smooth = false): { at(b: number): number; after(b: number): number; inSeg(b: number): number } {
  const n = keys.length;
  let i = 1, j = -1, seg = -1;
  const at = (b: number): number => {
    if (!n) return 0;
    if (b <= keys[0][0]) { seg = -1; return keys[0][1]; }
    while (i < n && keys[i][0] < b) i++;
    seg = i;
    return i >= n ? keys[n - 1][1] : segValue(keys[i - 1], keys[i], b, smooth);
  };
  /** the value at b on the segment the last `at` landed in (for a b between that read and the one before it) */
  const inSeg = (b: number): number => {
    if (!n) return 0;
    if (seg < 0) return keys[0][1];
    return seg >= n ? keys[n - 1][1] : segValue(keys[seg - 1], keys[seg], b, smooth);
  };
  const after = (b: number): number => {
    if (!n) return 0;
    while (j + 1 < n && keys[j + 1][0] <= b + 1e-9) j++;
    if (j < 0) return keys[0][1];
    if (j === n - 1 || Math.abs(keys[j][0] - b) < 1e-9) return keys[j][1];
    return at(b);
  };
  return { at, after, inSeg };
}

/**
 * A cheap fingerprint of a key array: changes when any key moves, changes value or changes mode —
 * the whole mode string ('linear' and 'smooth' are the same length; so are two bends).
 */
export function keysSig(keys: readonly KfPoint[]): string {
  let h = keys.length;
  for (const k of keys) {
    h = (h * 31 + Math.round(k[0] * 1000) * 7 + Math.round(k[1] * 1000) * 13) % 2147483647;
    h = (h * 31 + modeHash(k[2])) % 2147483647;
  }
  return `${keys.length}:${h}`;
}
const modeHashes = new Map<string, number>();
function modeHash(m: string | undefined): number {
  if (!m) return 0;
  let h = modeHashes.get(m);
  if (h == null) {
    h = 7;
    for (let i = 0; i < m.length; i++) h = (h * 131 + m.charCodeAt(i)) % 1000003;
    if (modeHashes.size < 4096) modeHashes.set(m, h);
  }
  return h;
}

/** Push every key of `src` onto `out` — a loop, never `push(...src)`, which runs out of stack on a big array. */
export function append(out: KfPoint[], src: readonly KfPoint[]): KfPoint[] {
  for (let i = 0; i < src.length; i++) out.push(src[i]);
  return out;
}

/**
 * The part of the segment k0 → k1 between beats a and b (k0 ≤ a < b ≤ k1), as keys from `a` up to
 * but not including `b`. A straight or held segment is cut exactly; an eased one is exact when it is
 * kept whole. Custom eases retain exact slopes where those fit the box and otherwise use bounded chords;
 * named curves and bends are fitted again within `tol` — 1e-4 unless
 * the caller states its own bound (TRANSFER fits a head at the 1e-3 its keys are promised to).
 */
/** Exact normalized slopes of a Hermite subinterval, or null when a half leaves the allowed box. */
function sliceEase(s: [number, number], a: number, b: number): [number, number] | null {
  if (a <= 1e-9) return b >= 1 - 1e-9 ? s : easeHeadSlopes(s[0], s[1], b);
  const tail = easeTailSlopes(s[0], s[1], a);
  return tail && (b >= 1 - 1e-9 ? tail : easeHeadSlopes(tail[0], tail[1], (b - a) / (1 - a)));
}

/** A custom ease slice outside the slope box: chords bounded continuously by max|f''| * width² / 8. */
function redrawEase(k0: KfPoint, k1: KfPoint, s: [number, number], a: number, b: number, tol: number): KfPoint[] {
  const [q2, q1] = easeSlope('ease', 0, s[0], s[1]);
  const curvature = Math.max(Math.abs(2 * q2 * a + q1), Math.abs(2 * q2 * b + q1));
  const rise = k1[1] - k0[1], width = b - a;
  const steps = Math.max(1, Math.ceil(Math.sqrt(Math.abs(rise) * curvature * width * width / (8 * Math.max(1e-12, tol)))));
  const out: KfPoint[] = [];
  for (let j = 0; j < steps; j++) {
    const u = a + width * j / steps;
    out.push([k0[0] + (k1[0] - k0[0]) * u, k0[1] + rise * easeUnit('ease', 0, u, s[0], s[1]), 'linear']);
  }
  return out;
}

export function sliceSegment(k0: KfPoint, k1: KfPoint, a: number, b: number, tol = 1e-4): KfPoint[] {
  const d = k1[0] - k0[0];
  const mode = modeOf(k0);
  const kind = modeKindOf(mode) ?? 'linear';                    // the registry's kind decides; the canonical string is what the keys carry
  if (!(d > 1e-9) || !(b - a > 1e-9)) return [[a, kind === 'stepped' ? k0[1] : valueAt([k0, k1], a), mode]];
  const [, v0] = k0, [, v1] = k1;
  const ua = Math.max(0, (a - k0[0]) / d), ub = Math.min(1, (b - k0[0]) / d);
  if (kind === 'stepped') return [[a, v0, 'stepped']];
  if (kind === 'linear') return [[a, lerp(v0, v1, ua), 'linear']];
  if (ua <= 1e-9 && ub >= 1 - 1e-9) return [[a, v0, mode]];
  if (kind === 'ease') {
    const parent = easeSlopes(mode)!;
    const s = sliceEase(parent, ua, ub);
    if (s) return [[a, segValue(k0, k1, a, false), easeString(s[0], s[1])]];
    return redrawEase(k0, k1, parent, ua, ub, tol);
  }
  // the slice, fitted again with real eases — by default to a fraction of the 1e-3 the keys are written to
  const n = 64;
  const pts: [number, number][] = [];
  for (let i = 0; i <= n; i++) { const u = ua + ((ub - ua) * i) / n; pts.push([k0[0] + u * d, v0 + (v1 - v0) * segProgress(mode, u)]); }
  return fitRun(pts, tol).slice(0, -1);
}

/**
 * The lane cut to exactly [from, to]: keys inside are kept (copied), a segment that crosses an end is
 * cut there, and the lane's held values stand in where it has no key (before its first key it holds
 * that key's value, after its last the last). The first key comes out on `from`, the last on `to`.
 */
export function clipKeys(keys: readonly KfPoint[], from: number, to: number): KfPoint[] {
  const n = keys.length;
  if (!n || !(to - from > 1e-9)) return [];
  const out: KfPoint[] = [];
  const inside = (b: number) => b >= from - 1e-9 && b <= to + 1e-9;
  for (let k = 0; k + 1 < n; k++) {
    const a = keys[k], q = keys[k + 1];
    if (inside(a[0])) {
      if (q[0] <= to + 1e-9 || a[0] >= to - 1e-9) out.push(copy(a));
      else append(out, sliceSegment(a, q, a[0], to));
    } else if (a[0] < from && q[0] > from + 1e-9) {
      append(out, sliceSegment(a, q, from, Math.min(to, q[0])));
    }
  }
  const last = keys[n - 1];
  if (inside(last[0])) out.push(copy(last));
  if (!out.length) {
    const v = keys[0][0] > to ? keys[0][1] : last[1];
    return [[from, v, 'linear'], [to, v]];
  }
  if (out[0][0] > from + 1e-9) out.unshift([from, out[0][1], 'linear']);
  const end = out[out.length - 1];
  if (end[0] < to - 1e-9) {
    // (the lane's last key, held to the end: no longer the last key, so it says how it gets there)
    if (!cleanMode(end[2])) end[2] = 'linear';
    out.push([to, valueAt(keys, to)]);
  }
  return out;
}

/**
 * Keys as the GENERATOR writes them (see the header): clipped to [from, to], rounded, stacks of
 * more than two keys on one beat cut down to the first and the last, a stack of equal values to one,
 * and every key but the last given its mode (linear when it had none).
 */
export function normalizeKeys(raw: readonly KfPoint[], from: number, to: number): KfPoint[] {
  const lo = Math.min(from, to), hi = Math.max(from, to);
  if (!(hi - lo > 1e-9)) return [];
  const ks: KfPoint[] = [];
  for (const k of raw) {
    if (!k || !Number.isFinite(k[0]) || !Number.isFinite(k[1])) continue;
    const m = cleanMode(k[2]);
    // on the grid BEFORE the (stable) sort: a boundary a generator computed two ways (one ulp apart)
    // is one beat, and its keys keep the order they were made in — arriving, then leaving
    ks.push(m ? [r3(k[0]), clamp01(k[1]), m] : [r3(k[0]), clamp01(k[1])]);
  }
  if (!ks.length) return [];
  ks.sort(byBeat);
  const F = r3(lo), T = r3(hi);
  if (!(T - F > 1e-9)) return [];
  const clipped = clipKeys(ks, F, T).map((k): KfPoint => {
    const b = Math.max(F, Math.min(T, r3(k[0])));
    return k[2] ? [b, r3(clamp01(k[1])), k[2]] : [b, r3(clamp01(k[1]))];
  });
  // stacks: at most a cut (the value arriving, the value leaving); equal values are one key
  const out: KfPoint[] = [];
  for (let i = 0; i < clipped.length;) {
    let j = i;
    while (j + 1 < clipped.length && clipped[j + 1][0] === clipped[i][0]) j++;
    const first = clipped[i], last = clipped[j];
    if (j > i && first[1] !== last[1]) out.push(first, last); else out.push(last);
    i = j + 1;
  }
  for (let i = 0; i < out.length; i++) {
    const m = cleanMode(out[i][2]);
    if (i < out.length - 1) out[i] = [out[i][0], out[i][1], m ?? 'linear'];
    else out[i] = m ? [out[i][0], out[i][1], m] : [out[i][0], out[i][1]];
  }
  return out;
}

/** The bend that passes through progress `p` at `u` of a segment (kfEdit's bendThrough, over plain numbers). */
function bendThrough(u: number, p: number): number {
  const uu = Math.max(1e-6, Math.min(1 - 1e-6, u));
  const d = p - uu;
  const tau = d >= 0 ? d / (uu * (1 - uu) * (2 - uu)) : d / (uu * (1 - uu) * (1 + uu));
  return Math.max(-1, Math.min(1, tau));
}

/** The ease (straight, a bend, smooth) that takes samples i…j within `tol` of every one of them, or null. */
function fitSegment(pts: readonly [number, number][], i: number, j: number, tol: number): string | null {
  const [x0, y0] = pts[i], [x1, y1] = pts[j];
  const dx = x1 - x0 || 1e-12, dy = y1 - y0;
  const fits = (mode: string) => {
    for (let k = i + 1; k < j; k++) if (Math.abs(y0 + dy * segProgress(mode, (pts[k][0] - x0) / dx) - pts[k][1]) > tol) return false;
    return true;
  };
  if (fits('linear')) return 'linear';
  if (Math.abs(dy) < 1e-9) return null;
  // the bend through the sample nearest the segment's middle, then checked against all of them
  let km = i + 1;
  const xm = (x0 + x1) / 2;
  for (let k = i + 1; k < j; k++) if (Math.abs(pts[k][0] - xm) < Math.abs(pts[km][0] - xm)) km = k;
  const bend = bendMode(bendThrough((pts[km][0] - x0) / dx, (pts[km][1] - y0) / dy));
  if (bend !== 'linear' && fits(bend)) return bend;
  return fits('smooth') ? 'smooth' : null;
}

/**
 * Keys on real eases through one continuous run of samples: each segment reaches as far as a
 * straight line, a bend or a smooth S can go while staying within `tol` of every sample it spans
 * (galloping out, then halving back) — a curve in a few keys the export takes exactly, not a
 * staircase of straight ones.
 */
export function fitRun(pts: readonly [number, number][], tol: number): KfPoint[] {
  const n = pts.length;
  if (n <= 2) return pts.map(([x, y]) => [x, y, 'linear']);
  const out: KfPoint[] = [];
  let i = 0;
  while (i < n - 1) {
    let good = i + 1, mode = 'linear';
    let step = 1, bad = -1;
    // gallop: twice as far each time it still fits
    for (;;) {
      const j = Math.min(n - 1, i + 1 + step);
      const m = fitSegment(pts, i, j, tol);
      if (m) { good = j; mode = m; if (j === n - 1) break; step *= 2; } else { bad = j; break; }
    }
    // then halve back between the last fit and the first miss
    let lo = good, hi = bad;
    while (hi > lo + 1) {
      const mid = (lo + hi) >> 1;
      const m = fitSegment(pts, i, mid, tol);
      if (m) { lo = mid; good = mid; mode = m; } else hi = mid;
    }
    out.push([pts[i][0], pts[i][1], mode]);
    i = good;
  }
  out.push([pts[n - 1][0], pts[n - 1][1], 'linear']);
  return out;
}

/**
 * Keys that follow f (0–1) over [a, b] within `tol`: sampled every `step` beats, a hard jump found
 * to a millionth of the span and kept as a cut (two keys on one beat), a steep stretch sampled
 * finer, the rest fitted with real eases (fitRun).
 */
export function traceKeys(f: (x: number) => number, a: number, b: number, step: number, tol = 0.003): KfPoint[] {
  if (!(b - a > 1e-9)) return [];
  const n = Math.max(2, Math.min(20000, Math.ceil((b - a) / Math.max(1e-4, step))));
  const at = (x: number) => { const v = f(x); return Number.isFinite(v) ? clamp01(v) : 0; };
  const keys: KfPoint[] = [];
  let run: [number, number][] = [];
  let px = a, py = at(a);
  run.push([px, py]);
  for (let i = 1; i <= n; i++) {
    const x = i === n ? b : a + ((b - a) * i) / n;
    const y = at(x);
    if (Math.abs(y - py) > JUMP) {
      let lo = px, hi = x, ylo = py, yhi = y;
      for (let it = 0; it < 48 && hi - lo > 1e-9; it++) {
        const mid = (lo + hi) / 2, ym = at(mid);
        if (Math.abs(ym - ylo) > Math.abs(yhi - ym)) { hi = mid; yhi = ym; } else { lo = mid; ylo = ym; }
      }
      if (Math.abs(yhi - ylo) > JUMP / 2) {
        const xc = (lo + hi) / 2;
        run.push([xc, ylo]);
        append(keys, fitRun(run, tol));
        run = [[xc, yhi]];
      } else {
        for (let j = 1; j < 16; j++) { const xx = px + ((x - px) * j) / 16; run.push([xx, at(xx)]); }
      }
    }
    run.push([x, y]);
    px = x; py = y;
  }
  append(keys, fitRun(run, tol));
  return keys;
}

/**
 * One key-set per cycle, for every cycle that touches [from, to]; cycle 0 starts `phase` of a cycle
 * before `from`. `fn` gets the cycle's start and the NEXT cycle's start — computed once, the same
 * number both cycles use, so the key that ends a cycle and the key that starts the next are on one
 * beat (never an ulp apart, which the sort would put in the wrong order). The normaliser cuts what
 * hangs over the ends.
 */
export function cycles(from: number, to: number, cyc: number, phase: number, fn: (b0: number, ci: number, b1: number) => KfPoint[]): KfPoint[] {
  const c = Math.max(1 / 64, cyc);
  const start = from - (((phase % 1) + 1) % 1) * c;
  const out: KfPoint[] = [];
  for (let ci = 0; ci < 100000; ci++) {
    const b0 = start + ci * c;
    if (b0 >= to - 1e-9) break;
    const b1 = start + (ci + 1) * c;
    if (b1 > from + 1e-9) append(out, fn(b0, ci, b1));
  }
  return out;
}

/** A hit: where, how strong (0–1 of MIN…MAX) and, when it has its own, how long it takes to fade (beats). */
export interface Hit { b: number; level: number; decay?: number }

/**
 * A pulse per hit: up to its level on the hit, falling back to `lo` over `decay` beats with `ease`
 * (a pulse), or held for `gate` beats and cut (a gate). A hit that comes before the last one has
 * finished cuts it where it is. Before the first hit and after the last the lane rests at `lo`.
 */
export function pulseTrain(hits: readonly Hit[], o: { from: number; lo: number; hi: number; decay?: number; gate?: number; ease?: string }): KfPoint[] {
  const hs = [...hits].filter((h) => Number.isFinite(h.b)).sort((a, b) => a.b - b.b);
  // hits on one beat are one hit, at the strongest level
  const merged: Hit[] = [];
  for (const h of hs) { const m = merged[merged.length - 1]; if (m && Math.abs(m.b - h.b) < 1e-6) m.level = Math.max(m.level, h.level); else merged.push({ ...h }); }
  const { lo, hi } = o;
  const out: KfPoint[] = [];
  if (!merged.length) return out;
  if (merged[0].b > o.from + 1e-9) out.push([o.from, lo, 'stepped']);
  const ease = o.ease ?? 'easeout';
  for (let i = 0; i < merged.length; i++) {
    const h = merged[i];
    const pk = lerp(lo, hi, clamp01(h.level));
    const next = merged[i + 1]?.b ?? Infinity;
    if (o.gate != null) {
      const end = h.b + Math.max(1e-3, o.gate);
      out.push([h.b, pk, 'stepped']);
      if (end < next - 1e-9) out.push([end, lo, 'stepped']);
      continue;
    }
    const dec = Math.max(1e-3, h.decay ?? o.decay ?? 0.5);
    out.push([h.b, pk, ease]);
    if (h.b + dec < next - 1e-9) out.push([h.b + dec, lo, 'stepped']);
    else out.push([next, pk + (lo - pk) * segProgress(ease, (next - h.b) / dec), 'linear']);
  }
  return out;
}

export interface Gate { b: number; e: number; v: number }

/** Gates: `v` from b to e, `lo` between them — held (stepped) keys, a jump at every edge. */
export function gateTrain(gates: readonly Gate[], o: { from: number; lo: number }): KfPoint[] {
  const gs = [...gates].filter((g) => g.e > g.b).sort((a, b) => a.b - b.b);
  const out: KfPoint[] = [];
  if (!gs.length) return out;
  if (gs[0].b > o.from + 1e-9) out.push([o.from, o.lo, 'stepped']);
  for (let i = 0; i < gs.length; i++) {
    const g = gs[i];
    const next = gs[i + 1]?.b ?? Infinity;
    out.push([g.b, g.v, 'stepped']);
    if (g.e < next - 1e-9) out.push([g.e, o.lo, 'stepped']);
  }
  return out;
}

/** Drop held keys that repeat the value already held (a sequencer's run of equal steps is one key). */
export function mergeHolds(keys: readonly KfPoint[]): KfPoint[] {
  const out: KfPoint[] = [];
  for (const k of keys) {
    const p = out[out.length - 1];
    if (p && p[2] === 'stepped' && k[2] === 'stepped' && p[1] === k[1] && k[0] > p[0]) continue;
    out.push(k);
  }
  return out;
}

// ---------- ports of the KEYFRAMES edits, over a plain key array ----------

/**
 * The mode a segment has played backwards: a named mode the registry's mirror (ease-in and ease-out trade places, the
 * symmetric ones stay), a bend the other way round (canonical, to 3 decimals), anything else as it was.
 */
export function mirrorMode(mode: string | undefined): string | undefined {
  const d = namedMode(mode);
  if (d) return d.mirror;
  const e = mirrorEase(mode);
  if (e) return e;
  const tau = bendTau(mode);
  if (!Number.isNaN(tau)) return bendMode(-tau);
  return mode;
}

const withMode = (k: KfPoint, m: string | undefined) => { if (m) k[2] = m; else k.length = 2; };

/**
 * The keys (which cover [from, to]) played backwards — kfEdit's reverseKeys over an array: the lane at
 * from + to − b afterwards is the lane at b before; ease-in and ease-out trade places, a STEPPED
 * segment (hold, then jump) becomes a jump (a cut) then a hold. Returns new keys.
 */
export function reverseKeyArray(keys: readonly KfPoint[], from: number, to: number): KfPoint[] {
  const span = keys.map(copy);
  const n = span.length;
  if (n < 2) return span;
  const raw = span.map((k) => k[2]);
  const out: KfPoint[] = [];
  for (let j = n - 1; j >= 0; j--) {
    const k = span[j];
    k[0] = r3(from + to - k[0]);
    if (j === 0) { withMode(k, raw[n - 1]); out.push(k); break; }
    const m = raw[j - 1];
    const prev = span[j - 1];
    if (modeKindOf(m ?? 'linear') === 'stepped' && Math.abs(k[0] - r3(from + to - prev[0])) > 1e-9) {
      withMode(k, 'linear');
      out.push(k, [k[0], prev[1], 'linear']);
      continue;
    }
    withMode(k, mirrorMode(m));
    out.push(k);
  }
  return out;
}

/**
 * Keys the curve does not need, dropped: without them the lane stays within `tol` of what it was
 * ORIGINALLY (measured on the real modes — a kept key's segment plays with its own ease — and always
 * against the original keys, never against a lane already thinned). The first and last key stay, and
 * so does every key of a jump (a STEPPED key and the key after it, keys closer than a cut). Returns
 * new keys.
 *
 * Douglas–Peucker between the keys that must stay: a stretch is tried as one segment (its first key's
 * ease to its last key), checked at every original key, every original segment's middle and 63 points
 * across it; when it misses, the key it misses most at stays and both halves are tried again. A
 * straight or flat stretch of any length costs one pass over it — thinning a whole song's 1/16-beat
 * grid is linear, not the cubic it was with a key-by-key search.
 */
export function thinKeyArray(keys: readonly KfPoint[], tol = 0.004, smooth = false): KfPoint[] {
  const ks = keys.map(copy);
  const n = ks.length;
  if (n <= 2) return ks;
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  for (let i = 0; i < n; i++) {
    if (segmentMode(ks[i], smooth) === 'stepped') { keep[i] = 1; if (i + 1 < n) keep[i + 1] = 1; }   // (the registry's kind: only the literal is a hold)
    if (i > 0 && ks[i][0] - ks[i - 1][0] < CUT_UNIT_BEATS) { keep[i] = 1; keep[i - 1] = 1; }
  }
  const stack: number[] = [];
  for (let a = 0, b = 1; b < n; b++) {
    if (!keep[b]) continue;
    if (b - a >= 2) stack.push(a, b);
    a = b;
  }
  while (stack.length) {
    const hi = stack.pop()!, lo = stack.pop()!;
    const s = worstKey(ks, lo, hi, smooth, tol);
    if (s < 0) continue;                                   // one segment does it: everything between goes
    keep[s] = 1;
    if (s - lo >= 2) stack.push(lo, s);
    if (hi - s >= 2) stack.push(s, hi);
  }
  const out: KfPoint[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(ks[i]);
  return out;
}

/**
 * Keys lo…hi as ONE segment (ks[lo]'s ease, ks[lo] → ks[hi]) against the original keys between them:
 * −1 when it stays within `tol` everywhere it is checked, else the key to keep (the one it misses most
 * at, or — when it misses only between keys — the key nearest that miss).
 */
function worstKey(ks: readonly KfPoint[], lo: number, hi: number, smooth: boolean, tol: number): number {
  const p = ks[lo], q = ks[hi];
  let worst = 0, worstBeat = p[0], keyErr = 0, keyAt = -1;
  // every original key (arriving) and the middle of every original segment
  for (let j = lo; j < hi; j++) {
    const a = ks[j], b = ks[j + 1];
    const mid = (a[0] + b[0]) / 2;
    const em = Math.abs(segValue(a, b, mid, smooth) - segValue(p, q, mid, smooth));
    if (em > worst) { worst = em; worstBeat = mid; }
    if (j + 1 < hi) {
      const e = Math.abs(segValue(a, b, b[0], smooth) - segValue(p, q, b[0], smooth));
      if (e > worst) { worst = e; worstBeat = b[0]; }
      if (e > keyErr) { keyErr = e; keyAt = j + 1; }
    }
  }
  // and 63 points across the whole stretch (a cursor walks the original)
  let c = lo;
  for (let s = 1; s < 64; s++) {
    const x = p[0] + ((q[0] - p[0]) * s) / 64;
    while (c + 1 < hi && ks[c + 1][0] < x) c++;
    const e = Math.abs(segValue(ks[c], ks[c + 1], x, smooth) - segValue(p, q, x, smooth));
    if (e > worst) { worst = e; worstBeat = x; }
  }
  if (worst <= tol) return -1;
  if (keyErr > tol && keyAt > lo) return keyAt;
  // it misses only between keys: keep the key nearest the miss
  let best = lo + 1;
  for (let j = lo + 1; j < hi; j++) if (Math.abs(ks[j][0] - worstBeat) < Math.abs(ks[best][0] - worstBeat)) best = j;
  return best;
}

/**
 * Straight keys (all linear) without the ones that sit exactly on the line between their ORIGINAL
 * neighbours — flat and straight stretches of a sampled grid down to their corners, before thinning.
 * Exact (never a drift: a run of dropped keys is one straight line), and a cut always stays.
 */
export function dropCollinear(pts: readonly KfPoint[]): KfPoint[] {
  const n = pts.length;
  if (n <= 2) return pts.slice();
  const out: KfPoint[] = [pts[0]];
  for (let i = 1; i < n - 1; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1];
    if (b[0] === a[0] || b[0] === c[0]) { out.push(b); continue; }
    const line = a[1] + ((c[1] - a[1]) * (b[0] - a[0])) / (c[0] - a[0]);
    if (Math.abs(line - b[1]) > 1e-9) out.push(b);
  }
  out.push(pts[n - 1]);
  return out;
}

/**
 * Every value through `fn` (monotonic: an offset, a gain, an inversion), then held inside [lo, hi].
 * Where a straight segment crosses a bound a key is put on the crossing, so the clamp is exact; an
 * custom ease keeps exact clipped shapes wherever their slopes fit, otherwise uses chords bounded by 1e-4.
 * Named eases and bends retain their existing fit.
 */
export function mapValues(keys: readonly KfPoint[], fn: (v: number) => number, lo = 0, hi = 1): KfPoint[] {
  const out: KfPoint[] = [];
  const clampTo = (v: number) => Math.max(lo, Math.min(hi, v));
  const inB = (v: number) => v >= lo - 1e-12 && v <= hi + 1e-12;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const m = cleanMode(k[2]);
    const v = fn(k[1]);
    out.push(m ? [k[0], clampTo(v), m] : [k[0], clampTo(v)]);
    const q = keys[i + 1];
    if (!q) continue;
    const w = fn(q[1]);
    const mode = m ?? 'linear';
    const kind = modeKindOf(mode) ?? 'linear';                    // the registry's kind decides; `mode` (canonical) is what the samples read
    if ((inB(v) && inB(w)) || kind === 'stepped' || !(q[0] - k[0] > 1e-9)) continue;
    if ((v > hi && w > hi) || (v < lo && w < lo)) continue;   // wholly beyond one bound: flat on it
    if (kind === 'linear') {
      const cross: number[] = [];
      for (const bound of [lo, hi]) { const t = (bound - v) / (w - v); if (t > 1e-9 && t < 1 - 1e-9) cross.push(t); }
      cross.sort((x, y) => x - y);
      for (const t of cross) out.push([k[0] + (q[0] - k[0]) * t, clampTo(v + (w - v) * t), 'linear']);
      continue;
    }
    // an eased segment across a bound: fitted again, clamped, within 1e-4 — with a sample right on each crossing, so the corner is kept
    const us: number[] = [];
    const crossings: number[] = [];
    for (let s = 0; s <= 64; s++) us.push(s / 64);
    for (const bound of [lo, hi]) {
      if (!((v - bound) * (w - bound) < 0)) continue;
      let a = 0, b = 1;
      for (let it = 0; it < 48; it++) { const m = (a + b) / 2; if ((v + (w - v) * segProgress(mode, m) - bound) * (v - bound) > 0) a = m; else b = m; }
      us.push((a + b) / 2);
      crossings.push((a + b) / 2);
    }
    if (kind === 'ease') {
      const slopes = easeSlopes(mode)!;
      const edges = [0, ...crossings.sort((a, b) => a - b), 1];
      const exact: KfPoint[] = [];
      for (let j = 0; j + 1 < edges.length; j++) {
        const a = edges[j], b = edges[j + 1];
        const mid = v + (w - v) * segProgress(mode, (a + b) / 2);
        let m = 'linear';
        if (mid > lo && mid < hi) {
          const s = sliceEase(slopes, a, b);
          if (!s) {
            for (const point of redrawEase([k[0], v], [q[0], w], slopes, a, b, 1e-4)) exact.push([point[0], clampTo(point[1]), point[2]!]);
            continue;
          }
          m = easeString(s[0], s[1]);
        }
        exact.push([k[0] + (q[0] - k[0]) * a, clampTo(v + (w - v) * segProgress(mode, a)), m]);
      }
      out.pop(); append(out, exact); continue;
    }
    us.sort((x, y) => x - y);
    const pts: [number, number][] = us.map((u) => [k[0] + (q[0] - k[0]) * u, clampTo(v + (w - v) * segProgress(mode, u))]);
    out.pop();
    append(out, fitRun(pts, 1e-4).slice(0, -1));
  }
  return out;
}

/** Keys with every beat moved by `d`. */
export function shiftKeys(keys: readonly KfPoint[], d: number): KfPoint[] {
  return keys.map((k) => (k[2] ? [k[0] + d, k[1], k[2]] : [k[0] + d, k[1]]));
}

/**
 * The lane re-sampled as straight keys over [a, b] every `step` beats plus at each of its own keys,
 * each value through `fn(v, beat)` — cuts and STEPPED jumps are kept as cuts.
 */
export function resampleKeys(keys: readonly KfPoint[], a: number, b: number, step: number, fn: (v: number, beat: number) => number): KfPoint[] {
  const beats = new Set<number>();
  const n = Math.max(1, Math.ceil((b - a) / step));
  for (let i = 0; i <= n; i++) beats.add(i === n ? b : a + ((b - a) * i) / n);
  for (const k of keys) if (k[0] > a && k[0] < b) beats.add(k[0]);
  const out: KfPoint[] = [];
  const read = keyReader(keys);
  for (const x of [...beats].sort((p, q) => p - q)) {
    const l = read.at(x), r = read.after(x);
    out.push([x, fn(l, x), 'linear']);
    if (Math.abs(r - l) > 1e-6 && x < b) out.push([x, fn(r, x), 'linear']);
  }
  return out;
}
