/**
 * A CURVE LAB shape dropped on a KEYFRAMES lane — what it would write, PLANNED, never written here:
 * the canvas draws the plan as a ghost while the shape hovers (panels/kfCurveDrop.ts), the drop
 * writes exactly that plan, the right-click dialog's SHAPES row (shell/KfShapes.tsx) uses the same
 * segment planner. Pure: every key in a plan is a copy, the lanes it was given are not touched.
 *
 * Three ways a shape lands:
 *  - SEGMENT — dropped ON the curve between two keys (within 10 px of it). A transition (a rise or a
 *    fall) takes that segment's own two values and shapes the way between them: exactly, as the
 *    segment's interpolation, when the shape IS one (linear, ease-in, ease-out, smooth); otherwise
 *    baked into linear keys that follow it within 0.002, a hard jump in it kept as a cut (two keys
 *    on one beat). An envelope (a hit, a breath) or any other shape is stamped over the segment:
 *    it leaves the segment's line and comes back to it, the drop height as its peak.
 *  - SELECTION — dropped inside the span of two or more selected keys of that lane: every segment
 *    between two selected keys takes the transition. An envelope has no start and end to follow
 *    across several segments: refused.
 *  - STAMP — anywhere else (empty lane space, before the first key or after the last, a lane with
 *    no keys, or with Shift held): the shape over a few beats from the snapped drop point, from the
 *    lane's own value there to the drop height. The lane BEFORE the stamp does not change (a segment
 *    the stamp cuts into keeps its shape — an eased one re-drawn as linear keys up to the cut). A
 *    transition (a rise, a fall) ENDS on the drop height and the lane carries on from there: to its
 *    next key in the shape of the segment it landed in (a key ON its end takes its height, keeping
 *    its mode), or held after the last key [0.25.1: it jumped back to the lane's old value — 'to 0.45'
 *    must stay at 0.45]. An envelope comes back to the lane, so after it the lane is as it was: a
 *    key at its end holds the lane's original value there.
 *
 * Every key a plan WRITES: on the 1e-3 beat grid, its value 0…1 to 1e-3, an explicit mode unless it is
 * the lane's last; the lane sorted, nothing outside 0…totalBeats — what the LightAct export accepts.
 * The keys it does not write are copied as they are, to the last digit — a lane TRANSFER WORK moved
 * sits on a 1e-6 grid, and a drop must not re-grid (or merge) keys far from where it landed. The one
 * thing that may change on them is a missing mode, filled with the lane default it already played.
 */
import type { KfPoint, KfTrack } from './state';
import { namedMode, sampleKeys } from './parameterEvaluation';
import { curveClass, curveFn, curveName, curveProgress, nativeMode, type CurvePayload } from './curveTypes';

export interface DropPoint {
  trId: string;
  /** the beat under the pointer (not snapped: whether it is on a segment is judged where it really is) */
  beat: number;
  /** the height under the pointer, 0…1 */
  value: number;
  /** how close to the curve counts as ON it, in value units (10 px of the row — the caller converts) */
  valueTol: number;
  /** Shift held: always a stamp */
  shift: boolean;
}

export interface PlanOptions {
  totalBeats: number;
  /** the editor's snap (a stamp starts on it) */
  snap: (b: number) => number;
  /** how long a stamp is, in beats (4) */
  stampBeats?: number;
  /** the KEYFRAMES selection: two or more keys of the lane under the drop make it a SELECTION drop */
  selection?: readonly KfPoint[];
  /** the lane default for a lane that does not say (smooth) */
  smoothDefault?: boolean;
  /** what a keyless lane plays (a parameter component's explicit constant; 0 when there is none) */
  constantOf?: (trId: string) => number | undefined;
}

export interface DropPlan {
  target: 'segment' | 'stamp' | 'selection';
  /** each edited lane's WHOLE key array after the drop (new arrays of new keys) */
  edits: { trId: string; keys: KfPoint[] }[];
  /** the keys the drop wrote or reshaped — the editor selects them after the drop (references into `edits`) */
  stamped: KfPoint[];
  label: string;
  span: { from: number; to: number };
}

/** How many points a shape is sampled at before it is compressed to the keys it needs. */
export const DROP_SAMPLES = 256;
/** A key the curve does not need is one within this of the straight line between the keys around it. */
export const DROP_TOL = 0.002;
/** A step between neighbouring samples bigger than this (of the shape's own 0…1) is a hard jump: a cut, not a steep ramp. */
export const DROP_JUMP = 0.25;
/** A stamp's length when the caller does not say (beats). */
export const DEFAULT_STAMP_BEATS = 4;

const EPS = 1e-6;
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const clamp01 = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);
const v3 = (v: number) => r3(clamp01(v));
const fmtB = (b: number) => String(r3(b));
const copyKey = (k: KfPoint): KfPoint => [...k] as KfPoint;

/** A payload's name as a label says it: 'easeOutCubic' → 'Out Cubic'. */
export function shapeLabel(p: CurvePayload): string {
  const n = curveName(p);
  return p.kind === 'easing' ? n.replace(/([a-z])([A-Z])/g, '$1 $2') : n;
}

function segmentAt(keys: readonly KfPoint[], beat: number): number {
  for (let i = 0; i + 1 < keys.length; i++) if (beat >= keys[i][0] && beat < keys[i + 1][0]) return i;
  return -1;
}

// ---------- baking a function into keys ----------

interface Pt { b: number; v: number; fixed: boolean }

/**
 * `val` over [b0, b1] as points: sampled at DROP_SAMPLES beats ON the 1e-3 grid (each value computed at
 * its rounded beat, so rounding moves no value) and more finely wherever a stretch between two samples is
 * not straight (a corner lands on its beat), a jump in `raw` (the shape's own 0…1) found by bisection and
 * kept as a cut, then compressed so every sample stays within DROP_TOL of the straight lines that
 * remain. First point at b0, last at b1.
 */
function bakeRun(b0: number, b1: number, val: (u: number) => number, raw: (u: number) => number): Pt[] {
  const span = b1 - b0;
  if (!(span > EPS)) return [{ b: b0, v: clamp01(val(0)), fixed: true }, { b: b1, v: clamp01(val(1)), fixed: true }];
  const uOf = (b: number) => Math.max(0, Math.min(1, (b - b0) / span));
  const grid: number[] = [b0];
  for (let j = 1; j < DROP_SAMPLES; j++) {
    const b = Math.max(b0, Math.min(b1, r3(b0 + (span * j) / DROP_SAMPLES)));
    if (b - grid[grid.length - 1] > EPS && b1 - b > EPS) grid.push(b);
  }
  grid.push(b1);
  // a corner between two samples (a Punch's peak, a clamped overshoot) is found by halving that stretch until
  // its middle sits on the line again — down to the beat grid; a jump is left to the bisection below
  const beats: number[] = [b0];
  const refine = (ba: number, bb: number, depth: number) => {
    if (depth <= 0 || bb - ba < 0.0015) return;
    const bm = r3((ba + bb) / 2);
    if (!(bm - ba > EPS && bb - bm > EPS)) return;
    const ua = uOf(ba), ub = uOf(bb), um = uOf(bm);
    if (Math.abs(raw(ub) - raw(ua)) > DROP_JUMP) return;
    const va = clamp01(val(ua)), vb = clamp01(val(ub));
    if (Math.abs(clamp01(val(um)) - (va + (vb - va) * ((um - ua) / (ub - ua)))) <= DROP_TOL / 4) return;
    refine(ba, bm, depth - 1);
    beats.push(bm);
    refine(bm, bb, depth - 1);
  };
  for (let j = 1; j < grid.length; j++) { refine(grid[j - 1], grid[j], 10); beats.push(grid[j]); }
  const pts: Pt[] = [{ b: b0, v: clamp01(val(0)), fixed: true }];
  for (let j = 1; j < beats.length; j++) {
    const ba = beats[j - 1], bb = beats[j];
    const ua = uOf(ba), ub = uOf(bb);
    if (Math.abs(raw(ub) - raw(ua)) > DROP_JUMP) {
      // where it jumps: keep the half that holds the bigger change
      let lo = ua, hi = ub;
      for (let it = 0; it < 48 && hi - lo > 1e-13; it++) {
        const mid = (lo + hi) / 2;
        if (Math.abs(raw(mid) - raw(lo)) >= Math.abs(raw(hi) - raw(mid))) hi = mid; else lo = mid;
      }
      // a real jump is still there at a hair's width; a steep but smooth stretch is not — it stays a ramp
      if (Math.abs(raw(hi) - raw(lo)) > DROP_JUMP / 2) {
        const bc = Math.max(ba, Math.min(bb, r3(b0 + span * ((lo + hi) / 2))));
        pts.push({ b: bc, v: clamp01(val(lo)), fixed: true }, { b: bc, v: clamp01(val(hi)), fixed: true });
      }
    }
    pts.push({ b: bb, v: clamp01(val(ub)), fixed: j === beats.length - 1 });
  }
  return compressPts(pts, DROP_TOL);
}

/** Whether every point strictly between i and e lies within tol of the straight line from i to e. */
function chordFits(pts: readonly Pt[], i: number, e: number, tol: number): boolean {
  const a = pts[i], c = pts[e];
  const w = c.b - a.b;
  if (!(w > EPS)) return false;
  for (let k = i + 1; k < e; k++) {
    const t = (pts[k].b - a.b) / w;
    if (Math.abs(a.v + (c.v - a.v) * t - pts[k].v) > tol) return false;
  }
  return true;
}

/** The points the curve needs: each stretch runs as far as every point it skips stays within tol; a fixed point (an end, a cut) is never skipped. */
function compressPts(pts: Pt[], tol: number): Pt[] {
  if (pts.length <= 2) return pts;
  const out: Pt[] = [pts[0]];
  let i = 0;
  while (i < pts.length - 1) {
    let best = i + 1;
    for (let e = i + 2; e < pts.length; e++) {
      if (pts[e - 1].fixed || !chordFits(pts, i, e, tol)) break;
      best = e;
    }
    out.push(pts[best]);
    i = best;
  }
  return out;
}

/**
 * Baked points as linear keys. Their beats are left as bakeRun made them — on the grid, or exactly a
 * run's own end (a key the lane already has, perhaps off the grid): finishLane rounds the one and pins
 * the other to that key, so a cut at a segment's very start stays ON its key instead of slipping in front of it.
 */
const linearKeys = (pts: readonly Pt[]): KfPoint[] => pts.map((p) => [p.b, v3(p.v), 'linear'] as KfPoint);

// ---------- making a lane legal ----------

/** Half a step of the 1e-3 value grid: a written value this near one of the lane's own keys on its beat is that key, rounded. */
const HALF_STEP = 0.0005 + 1e-9;

/**
 * The lane put together: `own` are the lane's own keys the plan keeps (copies) — they stay exactly as they
 * are, beat and value, and are never merged with each other; every other key is one the plan WROTE:
 * rounded to the grid (or, on the very beat of one of the lane's own keys, pinned to it) and clamped.
 * Sorted (stable: a cut keeps its order); written keys on one beat collapse to what a jump needs — the
 * value arrived at and the value that leaves; an explicit mode on every key but the last (a key that had
 * none gets the lane default it played with — the only change a kept key can see, and it plays the same).
 */
function finishLane(keys: KfPoint[], smooth: boolean, own: ReadonlySet<KfPoint>): KfPoint[] {
  const ownBeats = keys.filter((k) => own.has(k)).map((k) => k[0]).sort((a, b) => a - b);
  const pin = (b: number) => {
    let lo = 0, hi = ownBeats.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (ownBeats[m] < b) lo = m + 1; else hi = m; }
    for (const c of [ownBeats[lo - 1], ownBeats[lo]]) if (c !== undefined && Math.abs(c - b) < EPS) return c;
    return r3(b);
  };
  const isNew = (k: KfPoint) => !own.has(k);
  const sorted = keys.map((k) => { if (own.has(k)) return k; const c: KfPoint = [pin(k[0]), v3(k[1])]; if (k[2]) c.push(k[2]); return c; }).sort((a, b) => a[0] - b[0]);
  const out: KfPoint[] = [];
  let i = 0;
  while (i < sorted.length) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1][0] - sorted[i][0] < EPS) j++;
    out.push(...collapse(sorted.slice(i, j + 1), isNew));
    i = j + 1;
  }
  const dflt = smooth ? 'smooth' : 'linear';
  for (let k = 0; k + 1 < out.length; k++) if (!out[k][2]) out[k][2] = dflt;
  return out;
}

/**
 * Keys on one beat as what plays there: the value arrived at and the value that leaves (one key when they
 * are the same). The lane's own keys alone on a beat stay as they are. Where a written key meets them, the
 * written key takes their beat, and a written key within half a grid step of one of them IS that key,
 * rounded: the lane's own stays (with the written key's mode when it is the one that leaves). A key of the
 * lane's own dropped here sits ON the plan's span (a segment's end, a key on a stamp's end) — never outside it.
 */
function collapse(g: KfPoint[], isNew: (k: KfPoint) => boolean): KfPoint[] {
  if (g.length === 1) return g;
  const own = g.filter((k) => !isNew(k));
  if (own.length === g.length) return g;
  const beat = own.length ? own[0][0] : g[0][0];
  for (const k of g) if (isNew(k)) k[0] = beat;
  const same = (a: KfPoint, b: KfPoint) => Math.abs(a[1] - b[1]) <= (isNew(a) !== isNew(b) ? HALF_STEP : 1e-9);
  let first = g[0], last = g[g.length - 1];
  if (isNew(first) && !isNew(g[1]) && same(first, g[1])) first = g[1];
  const pen = g[g.length - 2];
  if (isNew(last) && !isNew(pen) && same(last, pen)) { if (last[2]) pen[2] = last[2]; last = pen; }
  if (first === last) return [first];
  if (!isNew(first) && !isNew(last)) return [first, last];                          // the lane's own cut stays a cut
  if (same(first, last)) {                                                            // one key: its value, with the mode that leaves
    if (isNew(last) && !isNew(first)) { if (last[2]) first[2] = last[2]; return [first]; }
    return [last];
  }
  if (isNew(first) && !first[2]) first[2] = 'linear';                                 // a cut: arrive at one value, leave from the other
  return [first, last];
}

const smoothOf = (tr: KfTrack, o: { smoothDefault?: boolean }) => (tr.smooth ?? o.smoothDefault ?? true) !== false;
const keysIn = (keys: readonly KfPoint[], from: number, to: number) => keys.filter((k) => k[0] >= from - EPS && k[0] <= to + EPS);
/**
 * Whether a segment in this mode (the key's own, the lane default filled in) is cut exactly by a key on the cut — a
 * straight line or a hold, by the registry's NAME [0.26.0]: a malformed string, or a bend under BEND_MIN, is not exact
 * and is re-drawn from what it plays, as it always was (segmentMode would keep it by reference — different keys).
 * Exported for the reader table (modeReaders026.test), nothing else.
 */
export const exactUnderCut = (m: string): boolean => { const d = namedMode(m); return !!d && (d.kind === 'linear' || d.kind === 'stepped'); };

// ---------- a transition onto segments ----------

export interface SegmentOptions { smoothDefault?: boolean }

/**
 * A transition onto the segments that start at `starts` (keys of any lane in `tracks`): each takes its
 * own two values and follows the shape's PROGRESS between them — the segment's mode when the shape is one
 * exactly (only that key's mode changes — the lane's keys stay where they are, to the last digit), else
 * linear keys baked from it between the segment's own two keys. Cuts (keys on one beat) and a lane's
 * last key have no segment and are skipped. Null for anything that is not a transition, or when no
 * segment is left.
 */
export function planSegmentShape(tracks: readonly KfTrack[], payload: CurvePayload, starts: Iterable<KfPoint>, o: SegmentOptions = {}, target: 'segment' | 'selection' = 'segment'): DropPlan | null {
  if (payload.kind === 'behavior') return null;
  const prog = curveProgress(payload);
  if (!prog) return null;
  const native = nativeMode(payload);
  const want = new Set(starts);
  const edits: DropPlan['edits'] = [];
  const stamped: KfPoint[] = [];
  let count = 0, baked = 0, from = Infinity, to = -Infinity;
  for (const tr of tracks) {
    const idx: number[] = [];
    tr.keys.forEach((k, i) => { if (want.has(k) && i + 1 < tr.keys.length && tr.keys[i + 1][0] - k[0] > EPS) idx.push(i); });
    if (!idx.length) continue;
    const keys = tr.keys.map(copyKey);
    const own = new Set(keys);                                                  // every key the lane has stays; only baked keys are new
    const spans = idx.map((i) => [keys[i][0], keys[i + 1][0]] as const);
    // back to front: a segment's new keys never move the indices of the ones before it
    for (let q = idx.length - 1; q >= 0; q--) {
      const i = idx[q];
      const k0 = keys[i];
      if (native) { k0[2] = native; continue; }
      const [b0, v0] = k0, [b1, v1] = keys[i + 1];
      const inner = linearKeys(bakeRun(b0, b1, (u) => v0 + (v1 - v0) * prog(u), prog).slice(1, -1));
      k0[2] = 'linear';
      keys.splice(i + 1, 0, ...inner);
      baked += inner.length;
    }
    const final = finishLane(keys, smoothOf(tr, o), own);
    edits.push({ trId: tr.id, keys: final });
    from = Math.min(from, spans[0][0]); to = Math.max(to, spans[spans.length - 1][1]);
    // the keys on the spans, in one walk (both run forward): a walk of the lane a span took minutes on a 200k-key lane
    let s = 0;
    for (const k of final) {
      while (s < spans.length && spans[s][1] < k[0] - EPS) s++;
      if (s < spans.length && k[0] >= spans[s][0] - EPS) stamped.push(k);
    }
    count += idx.length;
  }
  if (!edits.length) return null;
  const what = `${shapeLabel(payload)}${native ? ' · exact' : ` · ${baked} key${baked === 1 ? '' : 's'} between`}`;
  const label = count === 1 ? `SHAPE SEGMENT · beats ${fmtB(from)}–${fmtB(to)} · ${what}` : `SHAPE ${count} SEGMENTS · beats ${fmtB(from)}–${fmtB(to)} · ${what}`;
  return { target: count === 1 && target === 'segment' ? 'segment' : target, edits, stamped, label, span: { from, to } };
}

// ---------- replacing a span ----------

export interface SpanOptions {
  smoothDefault?: boolean;
  constantOf?: (trId: string) => number | undefined;
  /**
   * The body ENDS the lane's value at `to` (a transition stamp): its last key leaves in the shape of what followed —
   * the key ON `to` (which it replaces), else the segment `to` cut into — so the lane carries on from it to its next
   * key; after the last key it holds. Without it, the lane after `to` plays as before (a key there holds its value).
   */
  carryOn?: boolean;
}

/**
 * The lane with [from, to] replaced by `body(base, endV)` — keys from `from` to `to`, where `base` is the
 * lane's value at `from` and `endV` the value it has right after `to`. With `carryOn` the body's end is the
 * lane's new value at `to` and the lane runs on from it (SpanOptions.carryOn); otherwise everything outside
 * the span stays what it was: the keys before and after are kept, a segment the span cuts into keeps its shape (a linear
 * one or a hold as it is, an eased one re-drawn as linear keys up to the cut), a key ON `to` stays (it is
 * what follows), and where the body starts or ends on another value the lane jumps there (a cut). The
 * keys before and after the span, and the one on `to`, are copied as they are (see finishLane).
 */
export function replaceSpan(tr: KfTrack, from0: number, to0: number, body: (base: number, endV: number) => KfPoint[], o: SpanOptions = {}): { keys: KfPoint[]; stamped: KfPoint[] } {
  const from = r3(from0), to = r3(to0);
  const smooth = smoothOf(tr, o);
  const src = tr.keys.map(copyKey);                                             // sampled, never changed
  const work = tr.keys.map(copyKey);                                            // assembled
  const constant = src.length ? 0 : o.constantOf?.(tr.id) ?? 0;
  const at = (b: number) => (src.length ? sampleKeys(src, b, smooth) : constant);
  const mode = (i: number) => src[i][2] || (smooth ? 'smooth' : 'linear');
  const base = at(from);
  const onTo = work.filter((k) => Math.abs(k[0] - to) < EPS);
  const endKey = to - from > EPS && onTo.length ? onTo[onTo.length - 1] : null;
  const endV = endKey ? endKey[1] : at(to);
  const before = work.filter((k) => k[0] < from - EPS);
  const after = work.filter((k) => k[0] > to + EPS);
  const out: KfPoint[] = [...before];
  // the head: the span starts INSIDE an eased segment — it is re-drawn up to `from` so the lane before it does not move
  const pi = before.length - 1;
  if (pi >= 0 && pi + 1 < src.length && src[pi + 1][0] > from + EPS && !exactUnderCut(mode(pi))) {
    const [pb, pv] = src[pi];
    // from the key's OWN value: on a cut's second key, the lane at that beat reads the value arriving there
    const g = (u: number) => (u <= 0 ? pv : at(pb + (from - pb) * u));
    out.push(...linearKeys(bakeRun(pb, from, g, g).slice(1, -1)));
    before[pi][2] = 'linear';
  }
  const bodyKeys = body(base, endV);
  out.push([from, base, 'linear'], ...bodyKeys);
  const last = bodyKeys[bodyKeys.length - 1];
  if (o.carryOn && last && Math.abs(last[0] - to) < EPS) {
    // the body's end is the lane at `to` now: it leaves as what followed left — the key ON `to` (replaced: a cut there
    // goes, its leaving key's mode stays), else the segment `to` cut into, else (before the first key) straight to it —
    // and the keys after run on as they are; with none after, it holds (a last key, no mode)
    const ti = src.findIndex((k) => k[0] > to + EPS);
    const leave = endKey ? endKey[2] ?? (smooth ? 'smooth' : 'linear') : ti > 0 ? mode(ti - 1) : 'linear';
    if (after.length) last[2] = leave; else last.length = 2;
  } else if (endKey) out.push(endKey);
  else {
    // the tail: the span ends INSIDE a segment — the key at `to` holds its value, and an eased one is re-drawn from there
    const ti = src.findIndex((k) => k[0] > to + EPS);
    if (ti > 0 && !exactUnderCut(mode(ti - 1))) {
      const qb = src[ti][0];
      const g = (u: number) => at(to + (qb - to) * u);
      out.push([to, endV, 'linear'], ...linearKeys(bakeRun(to, qb, g, g).slice(1, -1)));
    } else out.push([to, endV, ti > 0 ? mode(ti - 1) : 'linear']);
  }
  for (const k of after) out.push(k);                                           // (never a spread: a 200k-key lane overflows the stack)
  const own = new Set<KfPoint>([...before, ...after]);
  if (endKey) own.add(endKey);
  const keys = finishLane(out, smooth, own);
  return { keys, stamped: keysIn(keys, from, to) };
}

/** The same as a plan: one lane, its span replaced. */
export function planSpan(tr: KfTrack, from: number, to: number, body: (base: number, endV: number) => KfPoint[], label: string, o: SpanOptions = {}, target: DropPlan['target'] = 'stamp'): DropPlan {
  const { keys, stamped } = replaceSpan(tr, from, to, body, o);
  return { target, edits: [{ trId: tr.id, keys }], stamped, label, span: { from: r3(from), to: r3(to) } };
}

/**
 * A shape over [from, to] as keys: a transition goes from `base` to `peak` along its progress (as one
 * segment with its own mode when it is one exactly); an envelope or any other shape rides a line from
 * `base` to `endV`, lifted toward `peak` by the shape — so an envelope that ends where it began ends on
 * the lane's own value.
 */
function shapeBody(payload: CurvePayload, from: number, to: number, peak: number): ((base: number, endV: number) => KfPoint[]) | null {
  const f = curveFn(payload);
  if (!f) return null;
  const cls = curveClass(payload);
  const prog = curveProgress(payload);
  if ((cls === 'rise' || cls === 'fall') && prog) {
    const native = nativeMode(payload);
    if (native) return (base) => [[from, v3(base), native], [to, v3(peak), 'linear']];
    return (base) => linearKeys(bakeRun(from, to, (u) => base + (peak - base) * prog(u), prog));
  }
  return (base, endV) => linearKeys(bakeRun(from, to, (u) => { const line = base + (endV - base) * u; return line + (peak - line) * f(u); }, f));
}

/**
 * An envelope (or any shape that is not a transition) laid over the segment that starts at key `si`: it
 * rides the straight line between the segment's own two keys, lifted toward `peak` by the shape. Those two
 * keys stay where they are, to the last digit — the shape is baked between them, and where it starts or
 * ends off the line the lane jumps there (a cut on that key's beat).
 */
function planSegmentEnvelope(tr: KfTrack, si: number, payload: CurvePayload, peak: number, smooth: boolean, name: string): DropPlan | null {
  const f = curveFn(payload);
  if (!f) return null;
  const keys = tr.keys.map(copyKey);
  const own = new Set(keys);
  const k0 = keys[si];
  const [b0, v0] = k0, [b1, v1] = keys[si + 1];
  const body = linearKeys(bakeRun(b0, b1, (u) => { const line = v0 + (v1 - v0) * u; return line + (peak - line) * f(u); }, f));
  k0[2] = 'linear';
  keys.splice(si + 1, 0, ...body);
  const final = finishLane(keys, smooth, own);
  const label = `SHAPE SEGMENT · beats ${fmtB(b0)}–${fmtB(b1)} · ${name} · peak ${peak.toFixed(2)} off the segment's line`;
  return { target: 'segment', edits: [{ trId: tr.id, keys: final }], stamped: keysIn(final, b0, b1), label, span: { from: b0, to: b1 } };
}

// ---------- the drop ----------

/**
 * What dropping `payload` at `at` would write (see the header), or null when it cannot land there
 * (a behaviour — the drop target bakes those itself —, an envelope onto a selection, an unknown lane).
 */
export function planCurveDrop(tracks: readonly KfTrack[], payload: CurvePayload, at: DropPoint, o: PlanOptions): DropPlan | null {
  if (payload.kind === 'behavior') return null;
  const tr = tracks.find((t) => t.id === at.trId);
  if (!tr || !curveFn(payload)) return null;
  const cls = curveClass(payload);
  const transition = cls === 'rise' || cls === 'fall';
  const keys = tr.keys;
  const smooth = smoothOf(tr, o);
  const name = shapeLabel(payload);
  const peak = clamp01(at.value);
  if (!at.shift) {
    // SELECTION: two or more selected keys of this lane, and the drop inside their span
    if (o.selection?.length) {
      const sel = new Set(o.selection);
      const mine = keys.filter((k) => sel.has(k));
      if (mine.length >= 2 && at.beat >= mine[0][0] - EPS && at.beat <= mine[mine.length - 1][0] + EPS) {
        const starts = keys.filter((k, i) => i + 1 < keys.length && sel.has(k) && sel.has(keys[i + 1]) && keys[i + 1][0] - k[0] > EPS);
        if (starts.length) return transition ? planSegmentShape([tr], payload, starts, o, 'selection') : null;
      }
    }
    // SEGMENT: on the curve between two keys
    const si = segmentAt(keys, at.beat);
    if (si >= 0 && Math.abs(sampleKeys(keys, at.beat, smooth) - at.value) <= at.valueTol) {
      if (transition) return planSegmentShape([tr], payload, [keys[si]], o, 'segment');
      return planSegmentEnvelope(tr, si, payload, peak, smooth, name);
    }
  }
  // STAMP: a few beats from the snapped drop point, clamped to the song
  const tb = Math.max(0, o.totalBeats);
  const len = Math.max(0.001, o.stampBeats ?? DEFAULT_STAMP_BEATS);
  let from = r3(Math.max(0, Math.min(tb, o.snap(at.beat))));
  const to = r3(Math.min(tb, from + len));
  if (to - from < len - EPS) from = r3(Math.max(0, to - len));                  // at the song's end the stamp runs up to it
  if (!(to - from > EPS)) return null;
  const body = shapeBody(payload, from, to, peak);
  if (!body) return null;
  const how = transition ? `to ${peak.toFixed(2)}` : `peak ${peak.toFixed(2)}`;
  // a transition ends ON its height and the lane carries on from it (the card says how far: the band shows only the
  // stamp's beats); an envelope comes back to the lane as it was
  const next = transition ? keys.find((k) => k[0] > to + EPS) : undefined;
  const then = !transition ? '' : next ? ` · carries on to beat ${fmtB(next[0])}` : ' · holds from there';
  return planSpan(tr, from, to, body, `STAMP ${fmtB(to - from)} BEATS @ ${fmtB(from)} · ${name} · ${how}${then}`, { ...o, carryOn: transition }, 'stamp');
}
