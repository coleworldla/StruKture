/**
 * How generated keys go into a lane over a range — the one function APPLY writes with and the
 * PREVIEW draws from, so what is previewed is what is written.
 *
 *  - REPLACE: the lane's keys inside the range go, the new ones take their place;
 *  - ADD / MULTIPLY: the lane and the new keys combined everywhere in the range — both sampled on
 *    their own keys' beats and a 1/16-beat grid, the lane's own shape and its cuts kept;
 *  - MAX / MIN: the higher (lower) of the two curves, sampled the same way.
 * A corner between two samples (where MAX / MIN cross over, where ADD reaches 1) is found exactly.
 * The combined blends are then thinned (engine/kfGen/util thinKeyArray) against what they sampled.
 *
 * Outside the range the lane plays EXACTLY as it did (generator-1, integrity-1): the value it
 * arrives at `from` with is kept (a cut into the new first value when they differ), and after the new
 * keys a key on `to` holds the value the lane leaves `to` with, in the mode its segment had there —
 * whenever the lane has keys past `to` (with nothing keyed past it, the new last value holds on, as a
 * lane's last key always does). A segment the range cuts into part way through an ease is re-drawn up
 * to the edge (a slice of an ease is no ease; fitted on real eases, written to the 1e-3 grid — and never
 * a key within a cut unit of the edge, on any path [0.25.0 review H2], see redrawSlice — how far the
 * re-draw plays from the lane is measured: `edgeError`); a straight or held one is kept as it is. Every
 * key written says how it plays.
 *
 * Keys outside the range keep their identity (the editor's selection is by reference) — except a key
 * whose eased segment runs into the range, which is re-drawn, and a lane's last key without a mode
 * that the range starts after (a copy that says 'linear': it is no longer the last key).
 *
 * REPLACE at a cut [0.25.0]: where an edge splits a real cut of the lane (a value jump between two keys under
 * CUT_UNIT_BEATS apart), the value the lane has on the edge gives way to the new keys — see collapseEdgeUnits. REPLACE
 * with the same settings twice changes nothing the second time. ADD, MULTIPLY, MAX and MIN are unchanged.
 *
 * So a pair of keys closer than a cut unit at an edge is only ever the lane's own cut — two of its own keys, or the jump
 * a real cut's collapse handed to the new keys — or a key-on-key ON the edge, never a re-draw's [0.25.0 review H2], and
 * never the lane's own key beside an edge that holds one key: with a lane key that close outside, the head (the tail)
 * stays on the edge even at the new keys' value [the G2-GEN review]. The next REPLACE, with other settings, reads the edge
 * as it was meant.
 */
import { easeHeadSlopes, easeSlopes, easeString, easeTailSlopes, segmentMode, segmentModeString, type SegmentMode } from '../parameterEvaluation';
import type { KfPoint } from '../state';
import { cutUnitAt, fitSlice, REDRAW_TOL, spellMode } from './span';
import { clamp01, cleanMode, CUT_UNIT_BEATS, dropCollinear, fitRun, keyReader, normalizeKeys, r3, segValue, sliceSegment, thinKeyArray, valueAt } from './util';

export type GenBlend = 'replace' | 'add' | 'multiply' | 'max' | 'min';

/** A lane key this close to an edge of the range is ON it. */
const EPS = 1e-6;
/**
 * … and this close, ON it as the next REPLACE's cut reading has it (span.cutUnitAt, which splitsCut touches an edge with):
 * what the head's (the tail's) exception counts [0.25.0, the FR-UI review W1]. A lane key a hair off the 1e-3 grid, within
 * EPS of the edge but not this, is no key of the edge's own there — the edge keeps the head (the tail) beside it.
 */
const ON_CUT_EDGE = 1e-9;
/** A slice of an ease shorter than this (beats) is re-drawn from its samples at every 1e-3 beat — see redrawSlice. */
const FULL_REDRAW_BEATS = 4;
/**
 * The nearest a re-drawn key comes to the range's edge, on every path [0.25.0 review H2]: span.fitSlice's lattice (a cut
 * unit, plus the hair a float of 0.02 on the grid reads as less) up to the next 1e-3 beat — 0.021. Nearer, it and the key
 * on the edge are a cut unit, which the next REPLACE with other settings reads as a cut of the lane.
 */
const LATTICE_GRID = Math.ceil((CUT_UNIT_BEATS + 5e-4) * 1000 - 1e-9) / 1000;
/**
 * A lane key outside the range this close to an edge (a cut unit, plus the hair a float of 0.02 on the grid reads as
 * less) makes a pair with the key on the edge that the next REPLACE reads as a cut when the edge holds ONE key — so the
 * edge keeps the head (the tail) beside the new keys then, even at the same value [0.25.0, the G2-GEN review].
 */
const NEAR_EDGE = CUT_UNIT_BEATS + 5e-4;
/**
 * How far a re-drawn edge plays from the lane (at every 1e-3 beat, the key on the edge on the grid included) wherever the
 * ease the edge cuts is 1/4 beat or longer, cut anywhere: the one segment next to the edge keeps within it (blend.test and
 * blendReapply.test hold a re-drawn edge to it). A tighter ease turns more within LATTICE_GRID than one segment follows,
 * in any mode — a full-scale ease of 1/8 beat up to about 3e-3, of 1/16 about 1.1e-2; a ½-beat GENERATOR sine about 4e-3,
 * a ¼-beat one 1.7e-2, a ⅛-beat one 2.8e-2 (its keys 1/64 beat apart: every edge is within a cut unit of one). No re-draw
 * breaks LATTICE_GRID to follow closer [review H2] (0.24 missed a ¼-beat sine by 8.6e-3, with keys a few thousandths of a
 * beat from the edge); BlendResult.edgeError says what each APPLY came to.
 */
export const REDRAW_BOUND = 2e-3;
/** The most samples a re-drawn slice is measured at: a longer one on a coarser step on the grid that keeps to this. */
const MEASURE_MAX = 20000;
/** What the combined blends are thinned to (of 0–1). */
const BLEND_TOL = 0.002;
/** The grid the combined blends are sampled on, per beat. */
const GRID = 16;

type Combine = (lane: number, gen: number) => number;
const COMBINE: Record<Exclude<GenBlend, 'replace'>, Combine> = {
  add: (l, g) => l + g,
  multiply: (l, g) => l * g,
  max: (l, g) => (l > g ? l : g),
  min: (l, g) => (l < g ? l : g),
};
/**
 * Where the combined curve has a corner between two samples: MAX / MIN where the lane and the new
 * keys cross, ADD where the sum reaches 1 (it is held there). Zero on the corner — found exactly, so a
 * corner never waits for the next grid line.
 */
const CORNER: Partial<Record<Exclude<GenBlend, 'replace'>, Combine>> = {
  add: (l, g) => l + g - 1,
  max: (l, g) => l - g,
  min: (l, g) => l - g,
};

/**
 * The lane combined with the new keys over [from, to] as straight keys: both sampled (with cursors —
 * linear in the keys and the grid) on the union of their keys' beats and a 1/16-beat grid, a jump in
 * either kept as a cut, then the collinear samples dropped and the rest thinned against them. The
 * first key is the value leaving `from`, the last the value arriving at `to` (the edges are
 * blendKeys' business).
 */
export function combineKeys(lane: readonly KfPoint[], smooth: boolean, keys: readonly KfPoint[], from: number, to: number, how: Exclude<GenBlend, 'replace'>): KfPoint[] {
  const f = COMBINE[how];
  const beats = new Set<number>();
  const n = Math.max(1, Math.ceil((to - from) * GRID));
  for (let i = 0; i <= n; i++) beats.add(i === n ? to : r3(from + ((to - from) * i) / n));
  for (const k of lane) if (k[0] > from && k[0] < to) beats.add(k[0]);
  for (const k of keys) if (k[0] > from && k[0] < to) beats.add(k[0]);
  const sorted = Float64Array.from(beats).sort();
  const L = keyReader(lane, smooth), G = keyReader(keys, smooth);
  const corner = CORNER[how];
  const v3 = (v: number) => r3(clamp01(v));
  const out: KfPoint[] = [];
  let pb = NaN, pc = NaN;                                          // the last beat, and the corner function leaving it
  for (let i = 0; i < sorted.length; i++) {
    const b = sorted[i];
    if (b < from || b > to) continue;
    let l = NaN;
    if (b > from) {
      const la = L.at(b), ga = G.at(b);
      // (no key of either lies between two samples: each is one segment there, so a corner in between is found on those)
      if (corner && Number.isFinite(pc)) {
        const ca = corner(la, ga);
        if ((pc < 0 && ca > 0) || (pc > 0 && ca < 0)) {
          let lo = pb, hi = b, clo = pc;
          for (let it = 0; it < 40 && hi - lo > 1e-7; it++) {
            const mid = (lo + hi) / 2, cm = corner(L.inSeg(mid), G.inSeg(mid));
            if ((cm < 0) === (clo < 0)) { lo = mid; clo = cm; } else hi = mid;
          }
          const x = r3((lo + hi) / 2);
          if (x > pb && x < b) out.push([x, v3(f(L.inSeg(x), G.inSeg(x))), 'linear']);
        }
      }
      l = v3(f(la, ga));                                           // arriving (not at `from`: that is the lane's own)
    }
    let r = NaN;
    if (b < to) {
      const lr = L.after(b), gr = G.after(b);
      r = v3(f(lr, gr));                                           // leaving (not at `to`: that is the lane's own)
      pc = corner ? corner(lr, gr) : NaN;
    }
    pb = b;
    if (!Number.isNaN(l)) out.push([b, l, 'linear']);
    if (!Number.isNaN(r) && (Number.isNaN(l) || Math.abs(r - l) > 5e-4)) out.push([b, r, 'linear']);
  }
  return thinKeyArray(dropCollinear(out), BLEND_TOL);
}

/** The higher (max) or lower (min) of the lane and the new keys over [from, to], as straight keys. */
export function envelopeKeys(lane: readonly KfPoint[], smooth: boolean, keys: readonly KfPoint[], from: number, to: number, how: 'max' | 'min'): KfPoint[] {
  return combineKeys(lane, smooth, keys, from, to, how);
}

/** Keys of a re-drawn slice on the 1e-3 grid: beats rising, from `lo` up to but not including `hi`. */
function onGrid(keys: readonly KfPoint[], lo: number, hi: number): KfPoint[] {
  const out: KfPoint[] = [];
  for (const k of keys) {
    const b = out.length ? r3(k[0]) : lo;
    if (out.length && (b <= out[out.length - 1][0] || b >= hi - 1e-9)) continue;
    out.push([b, r3(clamp01(k[1])), cleanMode(k[2]) ?? 'linear']);
  }
  return out;
}

/**
 * The segment k0 → k1 (k0's mode spelled as it plays: a bend keeps every digit) sampled over [s, e] — at s, on every
 * `step`-th 1e-3 beat between, and at e.
 */
function segSamples(k0: KfPoint, k1: KfPoint, s: number, e: number, smooth: boolean, step = 1): [number, number][] {
  const pts: [number, number][] = [[s, segValue(k0, k1, s, smooth)]];
  for (let i = Math.round(s * 1000) + step, ie = Math.round(e * 1000); i < ie; i += step) pts.push([i / 1000, segValue(k0, k1, i / 1000, smooth)]);
  pts.push([e, segValue(k0, k1, e, smooth)]);
  return pts;
}

/**
 * How far `keys` (a re-drawn slice of k0 → k1 over [a, b], then `endV` on `b`: the head on the grid, or k1 itself) play
 * from the segment, at every 1e-3 beat of [a, b] — past MEASURE_MAX of them on a coarser step on the grid, the worst at
 * those samples. O(samples + keys).
 */
function sliceMiss(keys: readonly KfPoint[], endV: number, k0: KfPoint, k1: KfPoint, a: number, b: number, smooth: boolean): number {
  if (!keys.length) return 0;
  const step = Math.max(1, Math.ceil(Math.round((b - a) * 1000) / MEASURE_MAX));
  const all: KfPoint[] = [...keys, [b, endV]];
  let miss = 0, s = 0;
  for (const [x, y] of segSamples(k0, k1, a, b, smooth, step)) {
    while (s + 2 < all.length && all[s + 1][0] < x) s++;
    const d = Math.abs((x <= all[0][0] ? all[0][1] : segValue(all[s], all[s + 1], x, false)) - y);
    if (d > miss) miss = d;
  }
  return miss;
}

/**
 * The part [a, b] of the segment k0 → k1 re-drawn as keys on the 1e-3 grid, from `a` up to but not including `b`, fitted
 * on real eases — the range's edge at `b` (the head: the lane before `from`) or at `a` (the tail: after `to`) — and
 * `miss`, how far it plays from the lane there (sliceMiss: at every 1e-3 beat, the key on the edge on the grid included).
 *
 * No re-drawn key comes within LATTICE_GRID of the edge, on any path [0.25.0 review H2]: next to the edge the slice is
 * ONE segment in the mode that follows it best (span.fitSlice's lattice), and a slice no longer than that is one segment
 * from `a` — the lane's own key, re-spelled — to `b`. A key a re-draw put a few thousandths of a beat from the edge made a
 * cut unit with the key there; when the edge held one key (the new first value equal to the head, or the new last
 * merged with the tail) the next REPLACE with other settings read that pair as a cut of the lane and ramped the lane
 * OUTSIDE the range into its new value (0.25 off at 21.127 on a ½-beat sine). 0.25.0's review-H1 build kept the dense
 * keys wherever that one segment missed the lane by more than REDRAW_BOUND; it no longer does — a tight ease plays up to
 * the bound REDRAW_BOUND states instead, measured.
 *
 * Where the slice is under FULL_REDRAW_BEATS, the part away from the edge is fitted from its samples at every 1e-3 beat
 * (util.fitRun within REDRAW_TOL: keys ON the grid, their values the lane's). util.sliceSegment's 64 samples were closer
 * than a cut unit there, and its keys were moved onto the grid after the fit (up to 5e-4 beat — several thousandths of
 * value on a steep ease: 0.24 missed the lane by up to 0.13 on a short one). A longer slice keeps sliceSegment: its
 * samples are a sixteenth of a beat apart or more (no key nearer the edge than that), and its slope gentle.
 */
function redrawSlice(k0: KfPoint, k1: KfPoint, a: number, b: number, edgeAt: 'a' | 'b', smooth: boolean): { keys: KfPoint[]; miss: number } {
  // what follows the slice on `b`: the head, on the grid (the lane arriving at `from`), or the lane's own k1
  const endV = edgeAt === 'b' ? r3(clamp01(segValue(k0, k1, b, smooth))) : k1[1];
  let keys: KfPoint[];
  if (!(b - a < FULL_REDRAW_BEATS)) keys = onGrid(sliceSegment(k0, k1, a, b), a, b);
  else if (!(b - a > LATTICE_GRID + EPS)) keys = onGrid(fitSlice(segSamples(k0, k1, a, b, smooth), REDRAW_TOL), a, b);   // one segment
  else if (edgeAt === 'b') {
    const c = r3(b - LATTICE_GRID);
    const ks = fitRun(segSamples(k0, k1, a, c, smooth), REDRAW_TOL);              // its last key on c, then c → b as one segment
    ks[ks.length - 1] = fitSlice(segSamples(k0, k1, c, b, smooth), REDRAW_TOL)[0];
    keys = onGrid(ks, a, b);
  } else {
    const c = r3(a + LATTICE_GRID);                                                 // a → c as one segment, then on from c
    keys = onGrid([fitSlice(segSamples(k0, k1, a, c, smooth), REDRAW_TOL)[0], ...fitRun(segSamples(k0, k1, c, b, smooth), REDRAW_TOL)], a, b);
  }
  return { keys, miss: sliceMiss(keys, endV, k0, k1, a, b, smooth) };
}

/**
 * How many keys of `keys` sit on `edge` (within ON_CUT_EDGE: as splitsCut reads the edge), counted from index `i` in `dir`
 * (1: on up, −1: on down) while they do.
 */
function keysOn(keys: readonly KfPoint[], i: number, edge: number, dir: 1 | -1): number {
  let n = 0;
  for (let j = i; j >= 0 && j < keys.length && Math.abs(keys[j][0] - edge) <= ON_CUT_EDGE; j += dir) n++;
  return n;
}

/**
 * A segment the range cuts into can be kept as it is (the rest of it plays the same) — or must it be re-drawn? Read
 * by the registry's kind (segmentMode) [0.26.0]; exported for the reader table (modeReaders026.test), nothing else.
 */
export const keepsUnderCut = (kind: SegmentMode, k0: KfPoint, k1: KfPoint) => kind === 'linear' || kind === 'stepped' || k0[1] === k1[1];

export interface BlendResult {
  /** the lane's keys afterwards: a new array, sorted */
  keys: KfPoint[];
  /** how many keys went in (the new keys, or the blend of them with the lane) */
  inside: number;
  /** those keys, as they sit in `keys` (by reference) — what APPLY selects */
  written: KfPoint[];
  /**
   * How far the lane now plays from what it was OUTSIDE the range, where an edge re-drew an ease it cuts into (redrawSlice:
   * measured at every 1e-3 beat of each re-drawn slice, the key on the edge on the grid included) — within REDRAW_BOUND
   * wherever that ease is 1/4 beat or longer; 0 where nothing outside was re-drawn (a key on the edge, a straight, held or
   * flat segment across it, a slice a real cut's collapse gave to the new keys) [0.25.0 review H2].
   */
  edgeError: number;
}

/**
 * The lane's keys after writing `keys` over `range` with `blend` (see the header). The range and
 * the keys are put on the 1e-3 grid first, so what counts as inside and what is written agree.
 */
export function blendKeys(lane: { keys: readonly KfPoint[]; smooth: boolean }, keys: readonly KfPoint[], range: { from: number; to: number }, blend: GenBlend = 'replace'): BlendResult {
  const from = r3(Math.min(range.from, range.to));
  const to = r3(Math.max(range.from, range.to));
  const L = lane.keys;
  const smooth = lane.smooth !== false;
  // the new keys as a lane holds them, on [from, to] — a key without a mode plays as this lane's default does
  const dflt = smooth ? 'smooth' : 'linear';
  let ins = normalizeKeys(keys.map((k, i): KfPoint => (k[2] || i === keys.length - 1 ? k : [k[0], k[1], dflt])), from, to);
  if (!ins.length) return { keys: L.slice(), inside: 0, written: [], edgeError: 0 };
  if (blend !== 'replace' && L.length) {
    const c = combineKeys(L, smooth, ins, from, to, blend);
    if (c.length >= 2) ins = c;
  }

  // the lane before `from`, after `to` — and the keys around each edge
  let nb = 0;
  while (nb < L.length && L[nb][0] < from - EPS) nb++;                  // L[0 … nb-1] are before
  let na = nb;
  while (na < L.length && L[na][0] <= to + EPS) na++;                   // L[na …] are after
  const out: KfPoint[] = [];
  // how far each re-drawn edge plays from the lane (redrawSlice's miss)
  let headMiss = 0, tailMiss = 0;

  // ---- the head: the lane arrives at `from` as it always did ----
  let head: KfPoint | null = null;
  if (L.length && from > EPS) {
    const p = nb > 0 ? L[nb - 1] : null, q = L[nb];
    if (p && q && q[0] > from + EPS) {
      if (keepsUnderCut(segmentMode(p, smooth), p, q)) { for (let i = 0; i < nb; i++) out.push(L[i]); }
      else {
        // an ease the range cuts into: re-drawn up to `from`, so the part before it plays the same (read as it plays)
        for (let i = 0; i < nb - 1; i++) out.push(L[i]);
        const s = easeSlopes(p[2]);
        const h = s && easeHeadSlopes(s[0], s[1], (from - p[0]) / (q[0] - p[0]));
        if (h) out.push([p[0], p[1], easeString(h[0], h[1])]);
        else {
          const r = redrawSlice([p[0], p[1], spellMode(p, smooth)], q, p[0], from, 'b', smooth);
          for (const k of r.keys) out.push(k);
          headMiss = r.miss;
        }
      }
    } else if (p && !q && !cleanMode(p[2])) {
      // the lane's last key, held into the range: no longer the last key, so it says how it gets there (flat)
      for (let i = 0; i < nb - 1; i++) out.push(L[i]);
      out.push([p[0], p[1], 'linear']);
    } else for (let i = 0; i < nb; i++) out.push(L[i]);
    // where a lane key sits on `from` (within EPS: the range takes it), the head is that key's own value — the value
    // leaving the edge (with two keys there, the first: the one the lane arrives at). After a STEPPED segment the value
    // arriving is the one held, which plays up to the edge whatever the head holds; a head at it took a second undo step
    // on an unchanged re-APPLY once the first APPLY had put an off-grid key on the edge [0.25.0, the FR-UI review W2]
    const onFrom = q && q[0] <= from + EPS ? q : null;
    head = [from, r3(clamp01(onFrom ? onFrom[1] : valueAt(L, from, smooth))), 'linear'];
    // the new keys' own value arriving at `from` gives way to the lane's
    if (ins.length > 2 && ins[1][0] === from) ins = ins.slice(1);
    // a new first value equal to the head needs no head — unless the lane's own last key before `from` is within a cut
    // unit of it and the edge's ONE key would be a new pairing: that pair read as the lane's cut to the next REPLACE with
    // other settings, which ramped the lane before `from` into its new value (the G2-GEN review). The head stays then, a
    // key-on-key on the edge at one value (splitsCut: the lane cuts ON the edge — nothing to split). Where the lane holds
    // exactly one key of its own on `from` the pair is the lane's own already (its cut into the edge, or the jump a
    // collapse handed over): the head goes as ever — so REPLACE twice stays a no-op either way. ON it as splitsCut reads
    // the edge (keysOn, ON_CUT_EDGE): a key a hair off the grid is none, and the head stays beside it — counted within
    // EPS, the first APPLY put an on-grid key in its place without the head, and the next APPLY with other settings read
    // the two as a cut and ramped the lane outside [the FR-UI review W1]
    if (ins[0][1] === head[1] && !(nb > 0 && from - L[nb - 1][0] < NEAR_EDGE && keysOn(L, nb, from, 1) !== 1)) head = null;
  } else for (let i = 0; i < nb; i++) out.push(L[i]);
  if (head) out.push(head);

  // ---- the tail: the lane leaves `to` as it always did (when it has keys past it) ----
  const tail: KfPoint[] = [];
  if (na < L.length) {
    const q = L[na], pp = na > 0 ? L[na - 1] : null;
    if (!pp) tail.push([to, q[1], 'linear']);                               // before its first key the lane held that key's value
    else if (pp[0] >= to - EPS) tail.push([to, pp[1], segmentModeString(pp, smooth)]);   // the key on `to` (the leaving one of a cut)
    else {
      const m = segmentModeString(pp, smooth);                                // (the kind decides; the spelled string is what the key carries)
      if (keepsUnderCut(segmentMode(pp, smooth), pp, q)) tail.push([to, r3(clamp01(valueAt(L, to, smooth))), m]);
      else {
        const s = easeSlopes(pp[2]);
        const t = s && easeTailSlopes(s[0], s[1], (to - pp[0]) / (q[0] - pp[0]));
        if (t) tail.push([to, r3(clamp01(valueAt(L, to, smooth))), easeString(t[0], t[1])]);
        else {
          const r = redrawSlice([pp[0], pp[1], spellMode(pp, smooth)], q, to, q[0], 'a', smooth);
          for (const k of r.keys) tail.push(k);
          tailMiss = r.miss;
        }
      }
    }
    // the new keys' own value leaving `to` gives way to the lane's
    if (ins.length > 2 && ins[ins.length - 2][0] === to) ins = ins.slice(0, -1);
    const last = ins[ins.length - 1];
    // a new last value equal to the tail takes its place — unless the lane's own first key after `to` is within a cut
    // unit of it and the lane does not hold exactly one key of its own on `to` (the head's rule, mirrored, ON as splitsCut
    // reads it: the tail stays beside it, a key-on-key on the edge at one value)
    if (last[1] === tail[0][1] && !(q[0] - to < NEAR_EDGE && keysOn(L, na - 1, to, -1) !== 1)) { last[2] = tail[0][2]; tail.shift(); }
    else if (!cleanMode(last[2])) last[2] = 'linear';
  }
  for (const k of ins) out.push(k);
  for (const k of tail) out.push(k);
  for (let i = na; i < L.length; i++) out.push(L[i]);
  if (blend !== 'replace') return { keys: out, inside: ins.length, written: ins, edgeError: Math.max(headMiss, tailMiss) };
  // a real cut the edge splits gives its whole ramp to the new keys, the re-draw of it included: no miss of it is left
  const c = collapseEdgeUnits(L, smooth, out, ins, from, to);
  return { keys: c.keys, inside: ins.length, written: ins, edgeError: Math.max(c.head ? 0 : headMiss, c.tail ? 0 : tailMiss) };
}

/**
 * REPLACE at a cut [0.25.0]. Cole's cut is two keys 0.001 beat apart, and a section snapped to its bar starts on the
 * second one — so an edge splits the lane's cut: the part outside is kept, its value on the edge is written again (the
 * head, or the tail), and the new keys sit beside it. The replaced value was left as the middle of a three-key cut:
 * [54.399,.2][54.4,.8][54.4,.5], [70.4,.6][70.4,.8][70.401,.3]. Where an edge splits a real cut of the lane (splitsCut:
 * the jump k0 → k1 across it), what the blend wrote for that jump between k0 and the edge goes — the head or the tail on
 * the edge, and the keys a re-draw put in the jump's own ramp — so the jump lands on the new keys, in the lane's own
 * mode: [54.399,.2][54.4,.5] (k0 kept by reference, its mode with it) and [70.4,.6][70.401,.3] (the new last key taking
 * k0's mode). Every lane key outside stays as the lane has it, by reference (a stack at k1 included), so before k0 and
 * after k1 the lane plays bit for bit; no new key is dropped (`inside` and `written` stand).
 *
 * Only what the blend itself wrote between the jump's keys ever goes [0.25.0 review H1], so REPLACE twice is a no-op:
 * after a first REPLACE the edge holds either the new keys alone (a head or tail given way, or one equal to the new value)
 * — nothing to drop — or the head (tail) beside them, a key-on-key cut on the edge, which splitsCut reads as the lane's
 * own arrival (departure). The builder's pass swallowed every key of the unit between its far key and the edge: a key a
 * re-drawn ease had put a hair before the edge made such a 'unit' on the NEXT APPLY, and the second APPLY with nothing
 * changed took a step and moved the lane outside the range by up to 0.38. And since no re-drawn key comes within a cut
 * unit of an edge [review H2], a pair the NEXT APPLY finds there — with other settings too — is the lane's own. Returns
 * the keys, and whether the head's (the tail's) side gave a jump to the new keys. O(keys).
 */
function collapseEdgeUnits(lane: readonly KfPoint[], smooth: boolean, out: KfPoint[], ins: readonly KfPoint[], from: number, to: number): { keys: KfPoint[]; head: boolean; tail: boolean } {
  const head = splitsCut(lane, smooth, from, 'head'), tail = splitsCut(lane, smooth, to, 'tail');
  if (!head && !tail) return { keys: out, head: false, tail: false };
  // what the blend wrote: neither the lane's own keys (by reference) nor the new ones
  const own = new Set(lane), fresh = new Set(ins);
  const kept: KfPoint[] = [];
  let atHead = 0, atTail = 0;
  for (const k of out) {
    if (own.has(k) || fresh.has(k)) { kept.push(k); continue; }
    const b = k[0];
    // the head, and a re-draw of the jump's ramp — whose first key, a copy of k0, gives way to k0 itself
    if (head && b > head.k0[0] - EPS && b <= from + EPS) {
      if (Math.abs(b - head.k0[0]) <= EPS) kept.push(head.k0);
      atHead++;
      continue;
    }
    // the tail, and a re-draw of the jump's ramp after it — up to k1, which stays
    if (tail && b >= to - EPS && b < tail.k1[0] - EPS) { atTail++; continue; }
    kept.push(k);
  }
  if (!atHead && !atTail) return { keys: out, head: false, tail: false };
  // the new last key (on `to`) now runs into the lane's jump: in the mode the lane left the edge with
  const last = ins[ins.length - 1];
  if (tail && atTail && last && Math.abs(last[0] - to) <= EPS) last[2] = tail.mode;
  return { keys: kept, head: atHead > 0, tail: atTail > 0 };
}

/**
 * The real cut of the lane `edge` splits, as its jump k0 → k1 (with the mode it plays), or null [0.25.0 review H1]: a cut
 * unit of the lane touching the edge reaches past it (span.cutUnitAt); its segment across the edge — from the lane's last
 * key before it to the next (the head), from the key the lane leaves it with to the first key after it (the tail) — is a
 * value jump under CUT_UNIT_BEATS (a 0.001 cut, a STEPPED hold that jumps, a short ramp); and the lane does not cut ON the
 * edge (two keys on its beat: the lane arrives there, and leaves, with values of its own — the edge splits nothing). Keys
 * that follow the lane on either side of the edge are no jump: a flat stretch into it keeps its key there.
 */
function splitsCut(lane: readonly KfPoint[], smooth: boolean, edge: number, side: 'head' | 'tail'): { k0: KfPoint; k1: KfPoint; mode: string } | null {
  const u = cutUnitAt(lane, edge);
  if (!u || !(side === 'head' ? u.first < edge - EPS : u.last > edge + EPS)) return null;
  let on = 0;
  for (let i = u.i0; i <= u.i1; i++) if (Math.abs(lane[i][0] - edge) <= EPS) on++;
  if (on >= 2) return null;
  // the segment across the edge: lane[j] → lane[j + 1], both in the unit (it touches the edge and reaches past it)
  let j = u.i0;
  while (j < u.i1 && (side === 'head' ? lane[j + 1][0] < edge - EPS : lane[j + 1][0] <= edge + EPS)) j++;
  if (j >= u.i1) return null;
  const k0 = lane[j], k1 = lane[j + 1];
  if (!(k1[0] - k0[0] < CUT_UNIT_BEATS && k1[1] !== k0[1])) return null;
  return { k0, k1, mode: segmentModeString(k0, smooth) };
}
