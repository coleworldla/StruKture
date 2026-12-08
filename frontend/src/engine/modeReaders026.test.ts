/**
 * 0.26.0 (W1-READERS) — every hand-written mode reader put on the MODE REGISTRY (parameterEvaluation's namedMode /
 * modeKindOf / segmentMode), each keeping its own policy, must answer bit for bit what it answered at e357446 (0.25.2).
 * The readers of that build are FROZEN below — pasted in with the bendTau / bendMode / easeUnit / segmentValueAt they
 * called, so the proof leans on nothing under test — and run against the live ones over modeRegistry.test's 45-string
 * corpus × both lane defaults × the points across a segment where a value is read (Object.is, deep equality for keys).
 * The corpus holds NO `ease:` string: the frozen copies have no answer for it, and `ease:` is tested where the mode is
 * added (ease.test, easeEdits.test). util.segProgress is not rewritten here but sits in the table too, so the ease arm
 * W2-EDITS adds to it is pinned against these answers. W2 intentionally replaces curved split/insert results with
 * exact Hermite halves: those cases now assert improved error; unchanged straight and held cases retain the frozen pins.
 *
 * The sites (spec §2): util.sliceSegment, mapValues, reverseKeyArray, thinKeyArray; fit.shapeOf (through thinWalk);
 * kfEdit.canBend, reverseKeys, insertKeyOnCurve, splitModes; blend.keepsUnderCut and its two callers; curveDrop's
 * exactUnderCut; songTransfer.remainder (through planTransfer); modifiers.quantizeKeys and the SMOOTH modifier;
 * envelopes.easeChips; curveMath.sampleShape; cost.estimateNativeKeys.
 */
import { describe, expect, it } from 'vitest';
import { applyMoods, moodKeyOf, sampleKeys, segmentMode, type EvalMood, type EvalTiming, type EvalTrack, type SegmentMode } from './parameterEvaluation';
import { beatToSeconds, secondsToBeat } from './tempoMap';
import { mapValues, normalizeKeys, reverseKeyArray, segProgress, sliceSegment, thinKeyArray } from './kfGen/util';
import { thinWalk } from './kfGen/fit';
import { canBend, insertKeyOnCurve, reverseKeys, splitModes } from './kfEdit';
import { blendKeys, keepsUnderCut } from './kfGen/blend';
import { exactUnderCut } from './curveDrop';
import { planTransfer, type TransferSide } from './songTransfer';
import { applyModifiers, quantizeKeys } from './kfGen/modifiers';
import { envelopeDefs } from './kfGen/envelopes';
import { sampleShape } from './curveMath';
import { estimateNativeKeys } from './kfGen/cost';
import type { KfPoint, KfTrack } from './state';

// ---------- e357446, frozen: parameterEvaluation ----------

function oldBendTau(mode: unknown): number {
  if (typeof mode !== 'string' || !mode.startsWith('bend:')) return NaN;
  const tau = Number(mode.slice(5));
  if (!Number.isFinite(tau)) return NaN;
  const t = Math.max(-1, Math.min(1, tau));
  return Math.abs(t) < 5e-4 ? NaN : t;
}
function oldBendMode(tau: number): string {
  if (!Number.isFinite(tau)) return 'linear';
  const t = Math.max(-1, Math.min(1, tau));
  if (Math.abs(t) < 5e-4) return 'linear';
  if (t >= 1 - 5e-4) return 'easeout';
  if (t <= -1 + 5e-4) return 'easein';
  const s = t.toFixed(3);
  return Number(s) === 0 ? 'linear' : `bend:${s}`;
}
function oldEaseUnit(mode: Exclude<SegmentMode, 'ease'>, tau: number, u: number): number {
  switch (mode) {
    case 'smooth': return u * u * (3 - 2 * u);
    case 'easein': return u * u * u;
    case 'easeout': return 1 - Math.pow(1 - u, 3);
    case 'bend': return tau > 0 ? (1 - tau) * u + tau * (1 - Math.pow(1 - u, 3)) : (1 + tau) * u - tau * (u * u * u);
    case 'linear': case 'stepped': return u;
  }
}
const oldIsNamed = (m: unknown) => m === 'linear' || m === 'smooth' || m === 'stepped' || m === 'easein' || m === 'easeout';
function oldSegmentMode(key: KfPoint, trackSmooth: boolean | undefined): Exclude<SegmentMode, 'ease'> {
  const m = key[2] || (trackSmooth !== false ? 'smooth' : 'linear');
  if (m === 'smooth' || m === 'stepped' || m === 'easein' || m === 'easeout') return m;
  return Number.isNaN(oldBendTau(m)) ? 'linear' : 'bend';
}
function oldSegmentBend(key: KfPoint): number { const t = oldBendTau(key[2]); return Number.isNaN(t) ? 0 : t; }
function oldSegmentModeString(key: KfPoint, trackSmooth: boolean | undefined): string {
  const mode = oldSegmentMode(key, trackSmooth);
  return mode === 'bend' ? oldBendMode(oldSegmentBend(key)) : mode;
}
function oldSegmentValueAt(k0: KfPoint, k1: KfPoint, b: number, smooth: boolean): number {
  const b0 = k0[0], v0 = k0[1];
  const m = k0[2] || (smooth !== false ? 'smooth' : 'linear');
  if (m === 'stepped') return v0;
  const b1 = k1[0], v1 = k1[1];
  let t = (b - b0) / Math.max(1e-6, b1 - b0);
  if (m === 'smooth') t = t * t * (3 - 2 * t); else if (m === 'easein') t = t * t * t; else if (m === 'easeout') t = 1 - Math.pow(1 - t, 3);
  else { const tau = oldBendTau(m); if (!Number.isNaN(tau)) t = oldEaseUnit('bend', tau, t); }
  return v0 + (v1 - v0) * t;
}
function oldSampleKeys(keys: KfPoint[] | undefined, b: number, smooth = true): number {
  if (!keys || !keys.length) return 0;
  if (b <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    if (b <= keys[i][0]) return oldSegmentValueAt(keys[i - 1], keys[i], b, smooth);
  }
  return keys[keys.length - 1][1];
}

// ---------- e357446, frozen: kfGen/util ----------

const oldR3 = (x: number) => Math.round(x * 1000) / 1000;
const oldClamp01 = (v: number) => (v > 1 ? 1 : v < 0 ? 0 : v);
const oldLerp = (a: number, b: number, t: number) => a + (b - a) * t;
const oldCopy = (k: KfPoint): KfPoint => (k.length > 2 && k[2] ? [k[0], k[1], k[2]] : [k[0], k[1]]);
const OLD_CUT_UNIT_BEATS = 0.02;
function oldCleanMode(m: unknown): string | null {
  if (oldIsNamed(m)) return m as string;
  if (typeof m !== 'string' || !m.startsWith('bend:')) return null;
  const tau = oldBendTau(m);
  return Number.isNaN(tau) ? 'linear' : oldBendMode(tau);
}
const oldModeOf = (k: KfPoint): string => oldCleanMode(k[2]) ?? 'linear';
function oldSegProgress(mode: string, u: number): number {
  if (mode === 'stepped') return 0;
  if (mode === 'smooth') return oldEaseUnit('smooth', 0, u);
  if (mode === 'easein') return oldEaseUnit('easein', 0, u);
  if (mode === 'easeout') return oldEaseUnit('easeout', 0, u);
  const tau = oldBendTau(mode);
  return Number.isNaN(tau) ? u : oldEaseUnit('bend', tau, u);
}
const oldValueAt = (keys: readonly KfPoint[], b: number, smooth = false) => oldSampleKeys(keys as KfPoint[], b, smooth);
function oldSegValue(k0: KfPoint, k1: KfPoint, b: number, smooth: boolean): number {
  if (b <= k0[0]) return k0[1];
  return oldSegmentValueAt(k0, k1, b, smooth);
}
function oldAppend(out: KfPoint[], src: readonly KfPoint[]): KfPoint[] {
  for (let i = 0; i < src.length; i++) out.push(src[i]);
  return out;
}
function oldBendThrough(u: number, p: number): number {
  const uu = Math.max(1e-6, Math.min(1 - 1e-6, u));
  const d = p - uu;
  const tau = d >= 0 ? d / (uu * (1 - uu) * (2 - uu)) : d / (uu * (1 - uu) * (1 + uu));
  return Math.max(-1, Math.min(1, tau));
}
function oldFitSegment(pts: readonly [number, number][], i: number, j: number, tol: number): string | null {
  const [x0, y0] = pts[i], [x1, y1] = pts[j];
  const dx = x1 - x0 || 1e-12, dy = y1 - y0;
  const fits = (mode: string) => {
    for (let k = i + 1; k < j; k++) if (Math.abs(y0 + dy * oldSegProgress(mode, (pts[k][0] - x0) / dx) - pts[k][1]) > tol) return false;
    return true;
  };
  if (fits('linear')) return 'linear';
  if (Math.abs(dy) < 1e-9) return null;
  let km = i + 1;
  const xm = (x0 + x1) / 2;
  for (let k = i + 1; k < j; k++) if (Math.abs(pts[k][0] - xm) < Math.abs(pts[km][0] - xm)) km = k;
  const bend = oldBendMode(oldBendThrough((pts[km][0] - x0) / dx, (pts[km][1] - y0) / dy));
  if (bend !== 'linear' && fits(bend)) return bend;
  return fits('smooth') ? 'smooth' : null;
}
function oldFitRun(pts: readonly [number, number][], tol: number): KfPoint[] {
  const n = pts.length;
  if (n <= 2) return pts.map(([x, y]) => [x, y, 'linear']);
  const out: KfPoint[] = [];
  let i = 0;
  while (i < n - 1) {
    let good = i + 1, mode = 'linear';
    let step = 1, bad = -1;
    for (;;) {
      const j = Math.min(n - 1, i + 1 + step);
      const m = oldFitSegment(pts, i, j, tol);
      if (m) { good = j; mode = m; if (j === n - 1) break; step *= 2; } else { bad = j; break; }
    }
    let lo = good, hi = bad;
    while (hi > lo + 1) {
      const mid = (lo + hi) >> 1;
      const m = oldFitSegment(pts, i, mid, tol);
      if (m) { lo = mid; good = mid; mode = m; } else hi = mid;
    }
    out.push([pts[i][0], pts[i][1], mode]);
    i = good;
  }
  out.push([pts[n - 1][0], pts[n - 1][1], 'linear']);
  return out;
}
function oldSliceSegment(k0: KfPoint, k1: KfPoint, a: number, b: number, tol = 1e-4): KfPoint[] {
  const d = k1[0] - k0[0];
  const mode = oldModeOf(k0);
  if (!(d > 1e-9) || !(b - a > 1e-9)) return [[a, mode === 'stepped' ? k0[1] : oldValueAt([k0, k1], a), mode]];
  const [, v0] = k0, [, v1] = k1;
  const ua = Math.max(0, (a - k0[0]) / d), ub = Math.min(1, (b - k0[0]) / d);
  if (mode === 'stepped') return [[a, v0, 'stepped']];
  if (mode === 'linear') return [[a, oldLerp(v0, v1, ua), 'linear']];
  if (ua <= 1e-9 && ub >= 1 - 1e-9) return [[a, v0, mode]];
  const n = 64;
  const pts: [number, number][] = [];
  for (let i = 0; i <= n; i++) { const u = ua + ((ub - ua) * i) / n; pts.push([k0[0] + u * d, v0 + (v1 - v0) * oldSegProgress(mode, u)]); }
  return oldFitRun(pts, tol).slice(0, -1);
}
function oldUtilMirrorMode(mode: string | undefined): string | undefined {
  if (mode === 'easein') return 'easeout';
  if (mode === 'easeout') return 'easein';
  const tau = oldBendTau(mode);
  if (!Number.isNaN(tau)) return oldBendMode(-tau);
  return mode;
}
const oldWithMode = (k: KfPoint, m: string | undefined) => { if (m) k[2] = m; else k.length = 2; };
function oldReverseKeyArray(keys: readonly KfPoint[], from: number, to: number): KfPoint[] {
  const span = keys.map(oldCopy);
  const n = span.length;
  if (n < 2) return span;
  const raw = span.map((k) => k[2]);
  const out: KfPoint[] = [];
  for (let j = n - 1; j >= 0; j--) {
    const k = span[j];
    k[0] = oldR3(from + to - k[0]);
    if (j === 0) { oldWithMode(k, raw[n - 1]); out.push(k); break; }
    const m = raw[j - 1];
    const prev = span[j - 1];
    if ((m ?? 'linear') === 'stepped' && Math.abs(k[0] - oldR3(from + to - prev[0])) > 1e-9) {
      oldWithMode(k, 'linear');
      out.push(k, [k[0], prev[1], 'linear']);
      continue;
    }
    oldWithMode(k, oldUtilMirrorMode(m));
    out.push(k);
  }
  return out;
}
function oldWorstKey(ks: readonly KfPoint[], lo: number, hi: number, smooth: boolean, tol: number): number {
  const p = ks[lo], q = ks[hi];
  let worst = 0, worstBeat = p[0], keyErr = 0, keyAt = -1;
  for (let j = lo; j < hi; j++) {
    const a = ks[j], b = ks[j + 1];
    const mid = (a[0] + b[0]) / 2;
    const em = Math.abs(oldSegValue(a, b, mid, smooth) - oldSegValue(p, q, mid, smooth));
    if (em > worst) { worst = em; worstBeat = mid; }
    if (j + 1 < hi) {
      const e = Math.abs(oldSegValue(a, b, b[0], smooth) - oldSegValue(p, q, b[0], smooth));
      if (e > worst) { worst = e; worstBeat = b[0]; }
      if (e > keyErr) { keyErr = e; keyAt = j + 1; }
    }
  }
  let c = lo;
  for (let s = 1; s < 64; s++) {
    const x = p[0] + ((q[0] - p[0]) * s) / 64;
    while (c + 1 < hi && ks[c + 1][0] < x) c++;
    const e = Math.abs(oldSegValue(ks[c], ks[c + 1], x, smooth) - oldSegValue(p, q, x, smooth));
    if (e > worst) { worst = e; worstBeat = x; }
  }
  if (worst <= tol) return -1;
  if (keyErr > tol && keyAt > lo) return keyAt;
  let best = lo + 1;
  for (let j = lo + 1; j < hi; j++) if (Math.abs(ks[j][0] - worstBeat) < Math.abs(ks[best][0] - worstBeat)) best = j;
  return best;
}
function oldThinKeyArray(keys: readonly KfPoint[], tol = 0.004, smooth = false): KfPoint[] {
  const ks = keys.map(oldCopy);
  const n = ks.length;
  if (n <= 2) return ks;
  const mode = (k: KfPoint) => k[2] || (smooth ? 'smooth' : 'linear');
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  for (let i = 0; i < n; i++) {
    if (mode(ks[i]) === 'stepped') { keep[i] = 1; if (i + 1 < n) keep[i + 1] = 1; }
    if (i > 0 && ks[i][0] - ks[i - 1][0] < OLD_CUT_UNIT_BEATS) { keep[i] = 1; keep[i - 1] = 1; }
  }
  const stack: number[] = [];
  for (let a = 0, b = 1; b < n; b++) {
    if (!keep[b]) continue;
    if (b - a >= 2) stack.push(a, b);
    a = b;
  }
  while (stack.length) {
    const hi = stack.pop()!, lo = stack.pop()!;
    const s = oldWorstKey(ks, lo, hi, smooth, tol);
    if (s < 0) continue;
    keep[s] = 1;
    if (s - lo >= 2) stack.push(lo, s);
    if (hi - s >= 2) stack.push(s, hi);
  }
  const out: KfPoint[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(ks[i]);
  return out;
}
function oldMapValues(keys: readonly KfPoint[], fn: (v: number) => number, lo = 0, hi = 1): KfPoint[] {
  const out: KfPoint[] = [];
  const clampTo = (v: number) => Math.max(lo, Math.min(hi, v));
  const inB = (v: number) => v >= lo - 1e-12 && v <= hi + 1e-12;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const m = oldCleanMode(k[2]);
    const v = fn(k[1]);
    out.push(m ? [k[0], clampTo(v), m] : [k[0], clampTo(v)]);
    const q = keys[i + 1];
    if (!q) continue;
    const w = fn(q[1]);
    const mode = m ?? 'linear';
    if ((inB(v) && inB(w)) || mode === 'stepped' || !(q[0] - k[0] > 1e-9)) continue;
    if ((v > hi && w > hi) || (v < lo && w < lo)) continue;
    if (mode === 'linear') {
      const cross: number[] = [];
      for (const bound of [lo, hi]) { const t = (bound - v) / (w - v); if (t > 1e-9 && t < 1 - 1e-9) cross.push(t); }
      cross.sort((x, y) => x - y);
      for (const t of cross) out.push([k[0] + (q[0] - k[0]) * t, clampTo(v + (w - v) * t), 'linear']);
      continue;
    }
    const us: number[] = [];
    for (let s = 0; s <= 64; s++) us.push(s / 64);
    for (const bound of [lo, hi]) {
      if (!((v - bound) * (w - bound) < 0)) continue;
      let a = 0, b = 1;
      for (let it = 0; it < 48; it++) { const m = (a + b) / 2; if ((v + (w - v) * oldSegProgress(mode, m) - bound) * (v - bound) > 0) a = m; else b = m; }
      us.push((a + b) / 2);
    }
    us.sort((x, y) => x - y);
    const pts: [number, number][] = us.map((u) => [k[0] + (q[0] - k[0]) * u, clampTo(v + (w - v) * oldSegProgress(mode, u))]);
    out.pop();
    oldAppend(out, oldFitRun(pts, 1e-4).slice(0, -1));
  }
  return out;
}

// ---------- e357446, frozen: kfGen/fit (thinWalk, with shapeOf and progress) ----------

const LINEAR = 0, BEND = 1, SMOOTH = 2, EASEIN = 3, EASEOUT = 4;
const OLD_GAP_READS = [0.21, 0.5, 0.79] as const;
const OLD_THIN_SPAN = 256;
function oldProgress(kind: number, tau: number, t: number): number {
  switch (kind) {
    case SMOOTH: return t * t * (3 - 2 * t);
    case EASEIN: return t * t * t;
    case EASEOUT: return 1 - Math.pow(1 - t, 3);
    case BEND: return oldEaseUnit('bend', tau, t);
    default: return t;
  }
}
function oldShapeOf(mode: string): [number, number] {
  switch (mode) {
    case 'smooth': return [SMOOTH, 0];
    case 'easein': return [EASEIN, 0];
    case 'easeout': return [EASEOUT, 0];
  }
  const tau = oldBendTau(mode);
  return Number.isNaN(tau) ? [LINEAR, 0] : [BEND, tau];
}
const oldIsJump = (keys: readonly KfPoint[], s: number, smooth: boolean) =>
  keys[s + 1][0] - keys[s][0] < OLD_CUT_UNIT_BEATS || oldSegmentMode(keys[s], smooth) === 'stepped';
function oldThinWalk(ks: readonly KfPoint[], tol: number, smooth: boolean): KfPoint[] {
  const n = ks.length;
  const kind = new Uint8Array(n), tau = new Float64Array(n), arrive = new Float64Array(n), jump = new Uint8Array(n);
  const line = new Uint8Array(n);
  for (let i = 0; i < n - 1; i++) {
    const [k, t] = oldShapeOf(ks[i][2] || (smooth ? 'smooth' : 'linear'));
    kind[i] = k; tau[i] = t;
    line[i] = k === LINEAR || ks[i][1] === ks[i + 1][1] ? 1 : 0;
    jump[i] = oldIsJump(ks, i, smooth) ? 1 : 0;
    arrive[i + 1] = oldSegValue(ks[i], ks[i + 1], ks[i + 1][0], smooth);
  }
  const segAt = (i: number, b: number) => {
    const x0 = ks[i][0], v0 = ks[i][1];
    return v0 + (ks[i + 1][1] - v0) * oldProgress(kind[i], tau[i], (b - x0) / Math.max(1e-6, ks[i + 1][0] - x0));
  };
  const fits = (p: number, q: number): boolean => {
    const xp = ks[p][0], vp = ks[p][1], span = ks[q][0] - xp, d = Math.max(1e-6, span), dv = ks[q][1] - vp, kp = kind[p], tp = tau[p];
    for (let s = 1, c = p; s < 64; s++) {
      const b = xp + (span * s) / 64;
      while (c < q && ks[c + 1][0] < b) c++;
      if (!(Math.abs(segAt(c, b) - (vp + dv * oldProgress(kp, tp, (b - xp) / d))) <= tol)) return false;
    }
    const straight = kp === LINEAR || dv === 0;
    let w0 = vp;
    for (let i = p + 1; i <= q; i++) {
      const w1 = vp + dv * oldProgress(kp, tp, (ks[i][0] - xp) / d);
      if (!(Math.abs(arrive[i] - w1) <= tol)) return false;
      const c = i - 1, ww0 = w0;
      w0 = w1;
      if (straight && line[c]) continue;
      const v0 = ks[c][1], v1 = ks[i][1];
      if (Math.max(Math.max(v0, v1) - Math.min(ww0, w1), Math.max(ww0, w1) - Math.min(v0, v1)) <= tol) continue;
      const x0 = ks[c][0], g = ks[i][0] - x0;
      for (let f = 0; f < OLD_GAP_READS.length; f++) {
        const b = x0 + OLD_GAP_READS[f] * g;
        if (!(Math.abs(segAt(c, b) - (vp + dv * oldProgress(kp, tp, (b - xp) / d))) <= tol)) return false;
      }
    }
    return true;
  };
  const out: KfPoint[] = [ks[0]];
  for (let j = 1, p = 0; j < n - 1; j++) {
    if (jump[j - 1] || jump[j] || j + 1 - p > OLD_THIN_SPAN || !fits(p, j + 1)) { out.push(ks[j]); p = j; }
  }
  out.push(ks[n - 1]);
  return out;
}

// ---------- e357446, frozen: kfEdit ----------

const oldClamp = (v: number) => Math.max(0, Math.min(1, v));
const byBeat = (a: KfPoint, b: KfPoint) => a[0] - b[0];
function oldKeyMode(key: KfPoint, tr: Pick<KfTrack, 'smooth'>): string {
  return key[2] || (tr.smooth !== false ? 'smooth' : 'linear');
}
function oldCanBend(tr: KfTrack, i: number): boolean {
  const k = tr.keys[i], q = tr.keys[i + 1];
  return !!k && !!q && oldKeyMode(k, tr) !== 'stepped' && q[0] - k[0] > 1e-6 && Math.abs(q[1] - k[1]) >= 1e-3;
}
function oldKfEditMirrorMode(mode: string | undefined): string | undefined {
  if (mode === 'easein') return 'easeout';
  if (mode === 'easeout') return 'easein';
  const tau = oldBendTau(mode);
  if (!Number.isNaN(tau)) {
    const canonical = oldBendMode(tau);
    const same = canonical === 'easeout' ? tau === 1 : canonical === 'easein' ? tau === -1 : oldBendTau(canonical) === tau;
    return same ? oldBendMode(-tau) : `bend:${-tau}`;
  }
  return mode;
}
function oldKeysByTrack(tracks: readonly KfTrack[], keys: Iterable<KfPoint>): { tr: KfTrack; keys: KfPoint[] }[] {
  const want = new Set(keys);
  const out: { tr: KfTrack; keys: KfPoint[] }[] = [];
  if (!want.size) return out;
  for (const tr of tracks) {
    const mine = tr.keys.filter((k) => want.has(k));
    if (mine.length) out.push({ tr, keys: mine.sort(byBeat) });
  }
  return out;
}
function oldReverseKeys(tracks: readonly KfTrack[], keys: Iterable<KfPoint>): number {
  let n = 0;
  for (const { tr, keys: mine } of oldKeysByTrack(tracks, keys)) {
    if (mine.length < 2) continue;
    const a = tr.keys.indexOf(mine[0]);
    const b = tr.keys.indexOf(mine[mine.length - 1]);
    if (a < 0 || b <= a) continue;
    const from = tr.keys[a][0];
    const to = tr.keys[b][0];
    const span = tr.keys.slice(a, b + 1);
    const raw = span.map((k) => k[2]);
    const out: KfPoint[] = [];
    for (let j = span.length - 1; j >= 0; j--) {
      const k = span[j];
      k[0] = oldR3(from + to - k[0]);
      if (j === 0) { oldWithMode(k, raw[span.length - 1]); out.push(k); break; }
      const m = raw[j - 1];
      const prev = span[j - 1];
      if ((m ?? (tr.smooth !== false ? 'smooth' : 'linear')) === 'stepped' && Math.abs(k[0] - oldR3(from + to - prev[0])) > 1e-9) {
        oldWithMode(k, 'linear');
        const last = out.length ? out[out.length - 1] : a > 0 ? tr.keys[a - 1] : undefined;
        if (last && Math.abs(last[0] - k[0]) < 1e-9) { k[1] = prev[1]; out.push(k); continue; }
        out.push(k, [k[0], prev[1], 'linear']);
        continue;
      }
      oldWithMode(k, oldKfEditMirrorMode(m));
      out.push(k);
    }
    const tail = tr.keys.slice(b + 1);
    tr.keys.length = a;
    for (const k of out) tr.keys.push(k);
    for (const k of tail) tr.keys.push(k);
    n += out.length;
    for (const edge of [from, to]) {
      const on = tr.keys.filter((k) => Math.abs(k[0] - edge) < 1e-9);
      if (on.length < 3) continue;
      const drop = new Set(on.slice(1, -1));
      for (let i = tr.keys.length - 1; i >= 0; i--) if (drop.has(tr.keys[i])) tr.keys.splice(i, 1);
      n -= drop.size;
    }
  }
  return n;
}
function oldHitSegment(keys: readonly KfPoint[], beat: number): number {
  for (let i = 0; i + 1 < keys.length; i++) if (beat >= keys[i][0] && beat < keys[i + 1][0]) return i;
  return -1;
}
function oldInsertKeyOnCurve(tr: KfTrack, beat: number): KfPoint | null {
  const i = oldHitSegment(tr.keys, beat);
  if (i < 0) return null;
  const k0 = tr.keys[i], k1 = tr.keys[i + 1];
  const b = oldR3(beat);
  if (!(b > k0[0] + 1e-9 && b < k1[0] - 1e-9)) return null;
  const mode = oldSegmentModeString(k0, tr.smooth);
  if (mode === 'linear' || mode === 'stepped') {
    const v = oldR3(oldClamp(oldSampleKeys([k0, k1], b, tr.smooth)));
    k0[2] = mode;
    const nk: KfPoint = [b, v, mode];
    tr.keys.splice(i + 1, 0, nk);
    return nk;
  }
  const whole: KfPoint = [k0[0], k0[1], mode];
  const head = oldSliceSegment(whole, k1, k0[0], b);
  const tail = oldSliceSegment(whole, k1, b, k1[0]);
  if (!head.length || !tail.length) return null;
  k0[2] = head[0][2] ?? mode;
  const made = [...head.slice(1), ...tail].map((k) => [oldR3(k[0]), oldR3(oldClamp(k[1])), k[2] ?? 'linear'] as KfPoint);
  tr.keys.splice(i + 1, 0, ...made);
  return made.find((k) => Math.abs(k[0] - b) < 1e-9) ?? made[head.length - 1] ?? null;
}
const OLD_SPLIT_SAMPLES = 64;
function oldSplitModes(mode: string, a: number): { head: string; tail: string; headMiss: number; tailMiss: number } {
  if (mode === 'linear' || mode === 'stepped' || !(a > 0 && a < 1)) return { head: mode, tail: mode, headMiss: 0, tailMiss: 0 };
  const E = (u: number) => oldSegProgress(mode, u);
  const ea = E(a);
  const n = OLD_SPLIT_SAMPLES - 1;
  const s = new Float64Array(n), up = new Float64Array(n), down = new Float64Array(n), head = new Float64Array(n), tail = new Float64Array(n);
  for (let j = 0; j < n; j++) {
    const x = (j + 1) / OLD_SPLIT_SAMPLES;
    s[j] = x; up[j] = oldEaseUnit('easeout', 0, x) - x; down[j] = x - x * x * x;
    head[j] = E(a * x); tail[j] = E(a + (1 - a) * x) - ea;
  }
  const pick = (target: Float64Array, share: number): { mode: string; miss: number } => {
    const miss = (f: (j: number) => number, best: number) => {
      let worst = 0;
      for (let j = 0; j < n; j++) { const d = Math.abs(target[j] - share * f(j)); if (d > worst) { worst = d; if (worst >= best) break; } }
      return worst;
    };
    let bestMode = mode;
    let best = miss((j) => oldSegProgress(mode, s[j]), Infinity);
    const consider = (m: string, f: (j: number) => number) => {
      if (m === bestMode) return;
      const d = miss(f, best - 1e-12);
      if (d < best - 1e-12) { best = d; bestMode = m; }
    };
    consider('linear', (j) => s[j]);
    consider('smooth', (j) => oldEaseUnit('smooth', 0, s[j]));
    consider('easein', (j) => oldEaseUnit('easein', 0, s[j]));
    consider('easeout', (j) => oldEaseUnit('easeout', 0, s[j]));
    for (let k = -999; k <= 999; k++) {
      if (!k) continue;
      const tau = k / 1000, D = tau > 0 ? up : down;
      consider(oldBendMode(tau), (j) => s[j] + tau * D[j]);
    }
    return { mode: bestMode, miss: best };
  };
  const h = pick(head, ea), t = pick(tail, 1 - ea);
  return { head: h.mode, tail: t.mode, headMiss: h.miss, tailMiss: t.miss };
}

// ---------- e357446, frozen: blend, curveDrop, songTransfer, modifiers, envelopes, curveMath, cost ----------

const oldKeepsUnderCut = (mode: string, k0: KfPoint, k1: KfPoint) => mode === 'linear' || mode === 'stepped' || k0[1] === k1[1];
const oldExactUnderCut = (m: string) => m === 'linear' || m === 'stepped';
const OLD_HEAD_FIT = 9e-4, OLD_EPS = 1e-6;
function oldRemainder(src: KfTrack, i: number, at: number): KfPoint[] {
  const k0 = src.keys[i], k1 = src.keys[i + 1];
  const mode = oldSegmentModeString(k0, src.smooth);
  const value = oldSampleKeys(src.keys as KfPoint[], at, src.smooth);
  if (!k1 || mode === 'stepped' || mode === 'linear' || k0[1] === k1[1] || k1[0] - at < OLD_EPS) return [[at, value, mode]];
  const tau = mode === 'easeout' ? 1 : oldBendTau(mode);
  if (tau > 0) {
    const c = tau * (1 - (at - k0[0]) / (k1[0] - k0[0])) ** 2;
    return [[at, value, oldBendMode(c / (1 - tau + c))]];
  }
  return oldSliceSegment([k0[0], k0[1], mode], k1, at, k1[0], OLD_HEAD_FIT);
}
function oldQuantizeKeys(keys: KfPoint[], levels: number): KfPoint[] {
  const L = Math.max(2, Math.round(levels));
  const q = (v: number) => Math.round(oldClamp01(v) * (L - 1)) / (L - 1);
  const out: KfPoint[] = [];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i], nx = keys[i + 1];
    out.push([k[0], q(k[1]), 'stepped']);
    if (!nx) continue;
    const mode = oldModeOf(k), d = nx[0] - k[0];
    if (mode === 'stepped' || !(d > 1e-9) || q(k[1]) === q(nx[1])) continue;
    const v0 = k[1], v1 = nx[1], up = v1 > v0;
    const lines: number[] = [];
    for (let j = 0; j < L - 1; j++) { const h = (j + 0.5) / (L - 1); if (h > Math.min(v0, v1) && h < Math.max(v0, v1)) lines.push(h); }
    if (!up) lines.reverse();
    for (const h of lines) {
      let lo = 0, hi = 1;
      for (let it = 0; it < 40; it++) { const m = (lo + hi) / 2; const v = v0 + (v1 - v0) * oldSegProgress(mode, m); if ((v < h) === up) lo = m; else hi = m; }
      out.push([k[0] + d * hi, q(up ? h + 1e-6 : h - 1e-6), 'stepped']);
    }
  }
  const merged: KfPoint[] = [];
  for (const k of out) { const p = merged[merged.length - 1]; if (p && p[1] === k[1] && k[0] > p[0]) continue; merged.push(k); }
  if (merged[merged.length - 1][0] < keys[keys.length - 1][0]) merged.push([keys[keys.length - 1][0], merged[merged.length - 1][1]]);
  return merged;
}
const oldSmoothMod = (k: KfPoint[]) => k.map((x, i): KfPoint => (i < k.length - 1 && oldModeOf(x) === 'linear' && k[i + 1][0] - x[0] > 1e-9 ? [x[0], x[1], 'smooth'] : x));
const OLD_EASE_OPTIONS = [['linear', 'LINEAR'], ['smooth', 'SMOOTH'], ['easein', 'EASE IN'], ['easeout', 'EASE OUT']];
function oldSampleShape(pts: KfPoint[] | null | undefined, x: number): number {
  if (!pts || !pts.length) return 0;
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (x <= pts[i][0]) {
      const p0 = pts[i - 1];
      const p1 = pts[i];
      const m = p0[2] || 'linear';
      if (m === 'stepped') return p0[1];
      let t = (x - p0[0]) / ((p1[0] - p0[0]) || 1e-6);
      if (m === 'smooth') t = t * t * (3 - 2 * t); else if (m === 'easein') t = t * t * t; else if (m === 'easeout') t = 1 - Math.pow(1 - t, 3);
      return p0[1] + (p1[1] - p0[1]) * t;
    }
  }
  return pts[pts.length - 1][1];
}
// (applyMoods, moodKeyOf and secondsToBeat read no mode: the live ones serve the frozen loop)
function oldEstimateNativeKeys(tr: EvalTrack, timing: EvalTiming, moods: readonly EvalMood[], o: { errorTarget?: number; constant?: number } = {}): number {
  const keys = tr.keys;
  if (!keys.length) return 2;
  const target = o.errorTarget && o.errorTarget > 0 ? o.errorTarget : 1e-4;
  const tolEff = (target / 2) * 0.9;
  const scale = (1.5 * ((2 * Math.sqrt(6)) / 3)) / Math.sqrt(8 * tolEff);
  const moodKey = moodKeyOf(tr);
  const reach = moods.filter((m) => m.weight > 0 && !!m.mods[moodKey]);
  const through = (v: number) => (reach.length ? applyMoods(moodKey, v, reach) : v);
  const changes: number[] = [];
  for (const r of timing.tempoMap ?? []) if (r.start > 0) changes.push(secondsToBeat(timing, r.start));
  const fallback = tr.smooth !== false ? 'smooth' : 'linear';
  let c = 0;
  let n = 2;
  let prev = through(keys[0][1]);
  let bendText: string | undefined, bendRoot = 0;
  for (let i = 0; i + 1 < keys.length; i++) {
    const k0 = keys[i], k1 = keys[i + 1];
    const v0 = prev;
    prev = through(k1[1]);
    if (k0[1] === k1[1]) { n += 1; continue; }
    const m = k0[2] || fallback;
    if (m === 'stepped' || k1[0] - k0[0] < 1e-6) { n += 2; continue; }
    let root = 1;
    if (m !== 'smooth' && m !== 'easein' && m !== 'easeout') {
      if (m !== bendText) { const tau = oldBendTau(m); bendText = m; bendRoot = Number.isNaN(tau) ? 0 : Math.sqrt(Math.abs(tau)); }
      root = bendRoot;
    }
    while (c < changes.length && changes[c] <= k0[0]) c++;
    while (c < changes.length && changes[c] < k1[0]) { n++; c++; }
    if (root === 0) { n += 1; continue; }
    const count = Math.ceil(scale * Math.sqrt(Math.abs(prev - v0)) * root);
    n += count > 1 ? count : 1;
  }
  return n;
}

// ---------- the corpus (modeRegistry.test.ts:171-177, verbatim) ----------

const CORPUS: unknown[] = [
  'bend:0.35', 'bend:-0.8', 'bend:0.0003', 'bend:0.0004999', 'bend:0.0005', 'bend:-0.0005', 'bend:1.5', 'bend:-7', 'bend:-0', 'bend:0', 'bend:',
  'bend:abc', 'bend:NaN', 'bend:Infinity', 'bend:-Infinity', 'BEND:0.5', ' bend:0.3', 'bend', 0.35, null, undefined, {}, '', 'linear', 'easein',
  'easeout', 'smooth', 'stepped', 'nonsense',
  'bend:0.3456', 'bend:0.9996', 'bend:1', 'bend:-1', 'bend:0.12345678', 'bend: 0.3', 'bend:0x1', 'bend:1e-1', 'foo', '', undefined, 0.35,
  'constructor', '__proto__', 'toString', 'hasOwnProperty',
];
const US = [0, 1e-9, 0.25, 0.5, 0.999, 1];
const keyOf = (m: unknown, b: number, v: number): KfPoint => [b, v, m] as unknown as KfPoint;
const show = (m: unknown) => (typeof m === 'string' ? JSON.stringify(m) : String(m));
const lane = (keys: KfPoint[], smooth: boolean): KfTrack => ({ id: 'kt', name: 'Wash', addr: '', color: '#fff', smooth, keys });
const copyKeys = (keys: readonly KfPoint[]): KfPoint[] => keys.map((k) => [...k] as KfPoint);

/** Object.is for numbers / strings / booleans / null / undefined, deep equality for arrays and objects — a failure names the reader and the input. */
function same(reader: string, input: string, got: unknown, want: unknown) {
  const ok = Array.isArray(want) || (want && typeof want === 'object') ? JSON.stringify(got) === JSON.stringify(want) : Object.is(got, want);
  if (!ok) expect({ reader, input, got }).toEqual({ reader, input, got: want });
}

describe('W1-READERS: every reader rewritten onto the registry answers what e357446 answered', () => {
  it('the corpus is modeRegistry.test\'s 45-string one, with no ease: string in it', () => {
    expect(CORPUS.length).toBe(45);
    expect(CORPUS.some((m) => typeof m === 'string' && m.startsWith('ease:'))).toBe(false);
  });

  it('util.segProgress (not rewritten in wave 1 — pinned here so the ease arm W2-EDITS adds is measured against it)', () => {
    let n = 0;
    for (const m of CORPUS) for (const u of US) { same('util.segProgress', `${show(m)} u=${u}`, segProgress(m as string, u), oldSegProgress(m as string, u)); n++; }
    expect(n).toBe(CORPUS.length * US.length);
  });

  it('util.sliceSegment: whole, head, tail, middle and sub-floor slices of a segment in every mode, at the default and the transfer tolerance', () => {
    const pairs: [number, number][] = [[0, 1], [0, 0.25], [0.25, 1], [0.25, 0.5], [0.5, 0.999], [0.999, 1], [1e-9, 0.25], [0, 1e-9]];
    let n = 0;
    for (const m of CORPUS) {
      const k0 = keyOf(m, 2, 0.2), k1: KfPoint = [6, 0.9], k1short: KfPoint = [2 + 1e-10, 0.9];
      for (const [ua, ub] of pairs) {
        for (const tol of [undefined, 9e-4]) {
          const a = 2 + 4 * ua, b = 2 + 4 * ub;
          same('util.sliceSegment', `${show(m)} [${a}, ${b}] tol ${tol}`, sliceSegment(k0, k1, a, b, tol), oldSliceSegment(k0, k1, a, b, tol));
          n++;
        }
      }
      same('util.sliceSegment', `${show(m)} sub-floor`, sliceSegment(k0, k1short, 2, 2 + 1e-10), oldSliceSegment(k0, k1short, 2, 2 + 1e-10));
    }
    expect(n).toBe(CORPUS.length * pairs.length * 2);
  });

  it('util.mapValues: a lane in every mode through an offset that crosses both bounds, an inversion, and a narrower band', () => {
    let n = 0;
    for (const m of CORPUS) {
      const keys: KfPoint[] = [keyOf(m, 0, 0.1), keyOf(m, 4, 0.95), [8, 0.4, 'linear'], keyOf(m, 12, 0.6), [16, 0.5]];
      const cases: [string, (v: number) => number, number, number][] = [
        ['offset', (v) => v * 1.4 - 0.1, 0, 1], ['invert', (v) => 1 - v, 0, 1], ['band', (v) => v, 0.2, 0.8], ['gain', (v) => v * 0.6 + 0.3, 0.35, 0.7],
      ];
      for (const [what, fn, lo, hi] of cases) { same('util.mapValues', `${show(m)} ${what}`, mapValues(keys, fn, lo, hi), oldMapValues(keys, fn, lo, hi)); n++; }
    }
    expect(n).toBe(CORPUS.length * 4);
  });

  it('util.reverseKeyArray: a span with a key of every mode, a hold and a cut inside', () => {
    for (const m of CORPUS) {
      const keys: KfPoint[] = [keyOf(m, 0, 0.1), [1, 0.4, 'linear'], keyOf(m, 2, 0.7), [2.5, 0.2, 'stepped'], keyOf(m, 3, 0.2), [3.001, 0.9, 'linear'], keyOf(m, 4, 0.9)];
      same('util.reverseKeyArray', show(m), reverseKeyArray(keys, 0, 4), oldReverseKeyArray(keys, 0, 4));
    }
  });

  for (const smooth of [true, false]) {
    const dflt = smooth ? 'smooth' : 'linear';

    it(`util.thinKeyArray, lane default ${dflt}: keys of every mode along a bowing line at three tolerances`, () => {
      for (const m of CORPUS) {
        const keys: KfPoint[] = [keyOf(m, 0, 0.1), keyOf(m, 1, 0.3), keyOf(m, 2, 0.5), [3, 0.7, 'linear'], keyOf(m, 4, 0.9), keyOf(m, 5, 0.95), [5.001, 0.5, 'stepped'], [6, 0.5], [7, 0.96]];
        for (const tol of [0.004, 0.05, 0.3]) same('util.thinKeyArray', `${show(m)} tol ${tol}`, thinKeyArray(keys, tol, smooth), oldThinKeyArray(keys, tol, smooth));
      }
    });

    it(`fit.thinWalk (fit.shapeOf behind it), lane default ${dflt}: the keys kept of a lane in every mode, the same arrays by reference`, () => {
      for (const m of CORPUS) {
        const keys: KfPoint[] = [keyOf(m, 0, 0.1), [1, 0.3, 'linear'], keyOf(m, 2, 0.5), [3, 0.62, 'smooth'], keyOf(m, 4, 0.9), [4.5, 0.2, 'stepped'], keyOf(m, 5, 0.2), keyOf(m, 6, 0.95), keyOf(m, 6.5, 0.9), [7, 1]];
        for (const tol of [0.001, 0.01, 0.05, 0.2]) {
          const was = oldThinWalk(keys, tol, smooth), now = thinWalk(keys, tol, smooth);
          same('fit.thinWalk', `${show(m)} tol ${tol}`, now, was);
          now.forEach((k, i) => { if (k !== was[i]) expect({ reader: 'fit.thinWalk', input: show(m), key: i }).toBe('the same array'); });
        }
      }
    });

    it(`kfEdit.canBend, lane default ${dflt}: a segment in every mode, flat, a cut, the last key`, () => {
      for (const m of CORPUS) {
        const rising = lane([keyOf(m, 0, 0.2), [1, 0.5]], smooth);
        const flat = lane([keyOf(m, 0, 0.5), [1, 0.5]], smooth);
        const cut = lane([keyOf(m, 0, 0.2), [0, 0.9]], smooth);
        for (const [what, tr] of [['rising', rising], ['flat', flat], ['cut', cut]] as const) {
          for (const i of [0, 1, 2]) same('kfEdit.canBend', `${show(m)} ${what} i=${i}`, canBend(tr, i), oldCanBend(tr, i));
        }
      }
    });

    it(`kfEdit.reverseKeys, lane default ${dflt}: a whole span with a key of every mode, a hold and a cut`, () => {
      for (const m of CORPUS) {
        const keys = (): KfPoint[] => [keyOf(m, 0, 0.1), [1, 0.4, 'linear'], keyOf(m, 2, 0.7), [3, 0.2, 'stepped'], keyOf(m, 4, 0.9), [4.001, 0.3, 'linear'], keyOf(m, 5, 0.3), [6, 0.8]];
        const a = lane(keys(), smooth), b = lane(keys(), smooth);
        same('kfEdit.reverseKeys', `${show(m)} n`, reverseKeys([a], a.keys), oldReverseKeys([b], b.keys));
        same('kfEdit.reverseKeys', `${show(m)} keys`, a.keys, b.keys);
        // a partial span, the stepped key's jump landing on the outside key
        const c = lane(keys(), smooth), d = lane(keys(), smooth);
        same('kfEdit.reverseKeys', `${show(m)} part n`, reverseKeys([c], [c.keys[1], c.keys[4]]), oldReverseKeys([d], [d.keys[1], d.keys[4]]));
        same('kfEdit.reverseKeys', `${show(m)} part keys`, c.keys, d.keys);
      }
    });

    it(`kfEdit.insertKeyOnCurve, lane default ${dflt}: unchanged legacy cases, exact single-key curved splits`, () => {
      let n = 0;
      for (const m of CORPUS) {
        for (const u of US) {
          const a = lane([keyOf(m, 2, 0.2), [6, 0.9], [8, 0.5]], smooth), b = lane(copyKeys(a.keys), smooth);
          const beat = 2 + 4 * u;
          const kind = oldSegmentMode(a.keys[0], smooth);
          if (kind === 'linear' || kind === 'stepped') {
            same('kfEdit.insertKeyOnCurve', `${show(m)} u=${u} key`, insertKeyOnCurve(a, beat), oldInsertKeyOnCurve(b, beat));
            same('kfEdit.insertKeyOnCurve', `${show(m)} u=${u} lane`, a.keys, b.keys);
          } else {
            const made = insertKeyOnCurve(a, beat);
            expect(a.keys.length).toBe(made ? 4 : 3);
            for (let j = 0; j <= 100; j++) {
              const x = 2 + 4 * j / 100;
              expect(Math.abs(oldSampleKeys(b.keys, x, smooth) - sampleKeys(a.keys, x, smooth))).toBeLessThanOrEqual(0.0005 + 1e-12);
            }
          }
          n++;
        }
      }
      expect(n).toBe(CORPUS.length * US.length);
    });

    it(`blend.keepsUnderCut and its two callers, lane default ${dflt}: the predicate on the kind, and REPLACE keeping (or re-drawing) the segment each edge cuts into`, () => {
      for (const m of CORPUS) {
        for (const q of [[4, 0.8], [4, 0.2]] as KfPoint[]) {
          const k = keyOf(m, 0, 0.2);
          same('blend.keepsUnderCut', `${show(m)} → ${q[1]}`, keepsUnderCut(segmentMode(k, smooth), k, q), oldKeepsUnderCut(oldSegmentModeString(k, smooth), k, q));
        }
        // the head: the lane's first key is kept BY REFERENCE exactly when the old predicate kept it, else re-drawn
        const L: KfPoint[] = [keyOf(m, 0, 0.2), [4, 0.8, 'linear'], [8, 0.5]];
        const r = blendKeys({ keys: L, smooth }, [[2, 0.5, 'linear'], [6, 0.5]], { from: 2, to: 6 });
        const keptHead = oldKeepsUnderCut(oldSegmentModeString(L[0], smooth), L[0], L[1]);
        same('blend head', show(m), r.keys[0] === L[0], keptHead);
        // the tail: one key on `to` in the spelled mode, then the lane's own key, when the old predicate kept the segment
        const T: KfPoint[] = [[0, 0.2, 'linear'], keyOf(m, 4, 0.8), [8, 0.5]];
        const t = blendKeys({ keys: T, smooth }, [[2, 0.5, 'linear'], [6, 0.5]], { from: 2, to: 6 });
        if (oldKeepsUnderCut(oldSegmentModeString(T[1], smooth), T[1], T[2])) {
          let at = -1;                                                              // the LAST key on 6: the new keys' own end sits there too
          t.keys.forEach((x, i) => { if (x[0] === 6) at = i; });
          same('blend tail', show(m), t.keys[at], [6, oldR3(oldClamp01(oldSampleKeys(T, 6, smooth))), oldSegmentModeString(T[1], smooth)]);
          same('blend tail next', show(m), t.keys[at + 1] === T[2], true);
        }
      }
    });

    it(`curveDrop.exactUnderCut, lane default ${dflt}: the key's raw mode with the default filled in`, () => {
      for (const m of CORPUS) {
        const raw = (m as string) || dflt;
        same('curveDrop.exactUnderCut', show(m), exactUnderCut(raw), oldExactUnderCut(raw));
      }
    });

    it(`songTransfer.remainder through planTransfer, lane default ${dflt}: the head a cut leaves of a segment in every mode`, () => {
      let seq = 0;
      const newId = (p: string) => `${p}_${++seq}`;
      const side = (o: Partial<TransferSide>): TransferSide => ({ name: 'S', timing: { beatDur: 0.5 }, duration: 60, tracks: [], groups: [], ...o });
      const round = (v: number) => Math.round(v * 1e6) / 1e6;
      let n = 0;
      for (const m of CORPUS) {
        // Below 0.01 beat the transfer deliberately treats the offset as the same instant.
        for (const startBeat of [0.012, 2, 4, 7.992]) {
          const src: KfTrack = { id: 's1', name: 'Wash', addr: '', color: '#fff', smooth, keys: [keyOf(m, 0, 0.1), [8, 0.9, 'linear'], [12, 0.4]] };
          const offset = beatToSeconds({ beatDur: 0.5 }, startBeat);
          const plan = planTransfer(side({ tracks: [src] }), side({ name: 'T', tracks: [{ id: 'kt1', name: '', addr: '', color: '#fff', smooth: true, keys: [] }] }), { offset, newId });
          const want = oldRemainder(src, 0, startBeat).map((k, i): KfPoint => [i ? Math.max(0, round(secondsToBeat({ beatDur: 0.5 }, beatToSeconds({ beatDur: 0.5 }, k[0]) - offset))) : 0, round(k[1]), k[2]!]);
          const out = plan.tracks.find((t) => t.name === 'Wash')!.keys;
          same('songTransfer.remainder', `${show(m)} at ${startBeat}`, out.slice(0, want.length), want);
          same('songTransfer.remainder', `${show(m)} at ${startBeat} then`, out[want.length][0], round(secondsToBeat({ beatDur: 0.5 }, beatToSeconds({ beatDur: 0.5 }, 8) - offset)));
          n++;
        }
      }
      expect(n).toBe(CORPUS.length * 4);
    });

    it(`cost.estimateNativeKeys, lane default ${dflt}: a lane of every mode with a cut and a flat, with and without a tempo change`, () => {
      for (const m of CORPUS) {
        const tr: EvalTrack = { id: 'c', name: 'c', smooth, keys: [keyOf(m, 0, 0.1), keyOf(m, 4, 0.95), keyOf(m, 4, 0.2), [8, 0.3, 'linear'], keyOf(m, 12, 0.3), keyOf(m, 16, 0.6), [20, 0.5]] };
        for (const timing of [{ beatDur: 0.5 }, { beatDur: 0.5, tempoMap: [{ start: 0, bpm: 120 }, { start: 3, bpm: 100 }] }] as EvalTiming[]) {
          same('cost.estimateNativeKeys', `${show(m)} ${timing.tempoMap ? 'tempo' : 'plain'}`, estimateNativeKeys(tr, timing, []), oldEstimateNativeKeys(tr, timing, []));
        }
      }
    });
  }

  it('kfEdit.splitModes: the halves of a segment in every mode at every split point (a in (0, 1) and outside it)', () => {
    let n = 0;
    for (const m of CORPUS) {
      for (const a of US) {
        const got = splitModes(m as string, a), old = oldSplitModes(m as string, a);
        const kind = oldSegmentMode(keyOf(m, 0, 0), false);
        if (kind === 'linear' || kind === 'stepped' || !(a > 0 && a < 1)) same('kfEdit.splitModes', `${show(m)} a=${a}`, got, old);
        else {
          expect(got.headMiss).toBeLessThanOrEqual(old.headMiss + 1e-12);
          expect(got.tailMiss).toBeLessThanOrEqual(old.tailMiss + 1e-12);
        }
        n++;
      }
    }
    expect(n).toBe(CORPUS.length * US.length);
  }, 30000);

  it('modifiers.quantizeKeys and the SMOOTH modifier: a lane of every mode', () => {
    for (const m of CORPUS) {
      const keys: KfPoint[] = [keyOf(m, 0, 0.1), keyOf(m, 4, 0.95), [8, 0.3, 'linear'], keyOf(m, 12, 0.6), [16, 0.5]];
      for (const levels of [4, 7]) same('modifiers.quantizeKeys', `${show(m)} levels ${levels}`, quantizeKeys(keys, levels), oldQuantizeKeys(keys, levels));
      const smoothed: KfPoint[] = [keyOf(m, 0, 0.1), [4, 0.95, 'linear'], keyOf(m, 8, 0.3), keyOf(m, 12, 0.6), [16, 0.5]];
      same('modifiers SMOOTH', show(m), applyModifiers(copyKeys(smoothed), [{ kind: 'smooth', on: true, p: {} }], { from: 0, to: 16 }), normalizeKeys(oldSmoothMod(copyKeys(smoothed)), 0, 16));
    }
  });

  it('envelopes.easeChips: the SHAPE chips of FADE IN and FADE OUT are the four named eases, in menu order, with their labels', () => {
    let n = 0;
    for (const d of envelopeDefs()) {
      for (const p of d.params) {
        if (p.key !== 'ease') continue;
        expect(p.type).toBe('chips');
        same('envelopes.easeChips', d.id, (p as { options: readonly (readonly [string, string])[] }).options.map((o) => [o[0], o[1]]), OLD_EASE_OPTIONS);
        n++;
      }
    }
    expect(n).toBe(2);
  });

  it('curveMath.sampleShape: a shape in every mode at every u, a zero-length segment, and past the ends', () => {
    let n = 0;
    for (const m of CORPUS) {
      const pts: KfPoint[] = [keyOf(m, 0, 0.2), [1, 0.9, 'linear'], keyOf(m, 2, 0.3)];
      for (const u of US) {
        for (const x of [u, 1 + u, -u, 2 + u]) { same('curveMath.sampleShape', `${show(m)} x=${x}`, sampleShape(pts, x), oldSampleShape(pts, x)); n++; }
      }
      const zero: KfPoint[] = [keyOf(m, 0, 0.2), [0, 0.9], [1, 0.3]];
      for (const x of [0, 0.5]) same('curveMath.sampleShape', `${show(m)} zero-length x=${x}`, sampleShape(zero, x), oldSampleShape(zero, x));
    }
    expect(n).toBe(CORPUS.length * US.length * 4);
  });
});
