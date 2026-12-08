/**
 * One-shot moves [0.25.0] — REPEAT ON EVERY <SECTION> (or every cue), LOOP, FREEZE, STUTTER ×N and CHASE, planned over
 * lanes as plain keys: what the KEYFRAMES moves write, before anything is written. Built on the span kernel (span.ts)
 * and the anchors (anchors.ts); pure over key arrays — no store, no `E`, no DOM.
 *
 * Every plan works the same way:
 *  - each lane's clip is read ONCE, from the lane as it is, before anything is written — so a placement over the source
 *    (an overlap, a chase delayed onto its own stretch) copies what was there, never what an earlier placement wrote;
 *  - placements are then written one after another on the EVOLVING lanes with writeSpan, each unit's lanes on the edges
 *    they share (unionEdges — a LINKed vector's edge keys on common beats), so adjacent sections swallow the previous
 *    seam's cut unit and leave ONE jump there; a fill (fillSpan) takes each lane's own nominal edges, as CLEAR does —
 *    it narrows inside the lane's own edge units, never a sibling's;
 *  - nothing passed in is mutated: each write carries the keys array it was planned from (`base`), which the one
 *    multi-lane writer (keyframes.writeLanes) checks before it writes, and `written` names the keys it put in (references
 *    into `keys`, the ones the lane still holds after the later placements) for a selection;
 *  - a lane that would end over MOVE_KEY_CAP keys refuses the whole plan, in plain words.
 * What a plan writes is exact where the kernel is: keys moved on the 1/1000 grid by one rounded offset (a 0.001 cut and a
 * 1/32 strobe survive every placement), edges on keys bit for bit, eased edges re-drawn within 1e-4 or widened.
 */
import { CUT_UNIT_BEATS, r3 } from './util';
import { cutRun, cutUnitAt, exactHead, fillSpan, MIN_SPAN_BEATS, placeClip, playsSame, readSpan, REDRAW_TOL, tileClip, unionEdges, writeSpan, type SpanClip, type SpanLane, type SpanWrite, type TileMode } from './span';
import { placeInSection, sectionSpanAt, type CueBeat, type SectionSpan } from './anchors';
import { sampleKeysSorted, segmentMode } from '../parameterEvaluation';
import type { KfPoint } from '../state';

/** The most keys a move may leave on one lane — the GENERATOR's cap (generator.GEN_KEY_CAP; a test holds the two together). */
export const MOVE_KEY_CAP = 200_000;
/** From here a lane's keys are 'a lot' — heavy to edit and to export (the GENERATOR's KEY_WARN). */
export const MOVE_KEY_WARN = 10_000;

/** A lane a move reads and writes: its id and name (for the log), the lane as the kernel reads it, and its unit — lanes sharing a unit id (a LINKed parameter) share their edges. */
export interface MoveLane { id: string; name: string; lane: SpanLane; unit: string }
/**
 * Where one copy goes: written over [from, to]; the clip's `readFrom` lands on `at` (a copy read from its tail — END in
 * a member shorter than the source — starts later than the clip); `label` names it (a section, 'CHORUS 2 (+B)', a cue).
 */
export interface Placement { from: number; to: number; at: number; readFrom: number; label: string }
/**
 * A move planned: per lane that changes, its new keys, the array they were planned from (`base`), the keys written
 * (references into `keys`) and the stretches it was written over (`spans`: its own [F', T'] per write, joined where they
 * meet — the ghost of that lane draws inside them only, never inside another lane's); the placements made and the spans
 * written (every lane's, once each); the keys written, the stretches re-drawn — the edges of the writes, and
 * (`insideRedrawn`, counted in `redrawn` too) the lanes whose copies tileClip re-drew inside: a CLIMB copy where it
 * reaches 0 or 1, a copy cut inside an ease — and their worst miss (`edgeError`: 1e-4 at most on an edge, what tileClip
 * measured inside the copies); the worst miss where the copies were CUT inside an ease (`cutError`: the phrase's own
 * slice, a copy cut at its placement's end or the song's, an edge kept on an ease cutting what came in — SpanClip /
 * cutRun / SpanWrite.cutError, on the lanes written); the eased edges kept whole as the lane plays them (`kept`:
 * SpanWrite.kept on the lanes written, `keptIdle` on the lanes left as they were) and the stretches an ease holds the
 * whole of on a lane, left as they were (`held`: SpanWrite.easeHolds, the stretch asked for) — each only where no other
 * write of the plan covers or re-draws it — and the lanes a write left as they were for no such reason (`unchanged`:
 * they already play it; `unchangedAlso` beside a held or kept one on the same lane); the incoming keys left out; the stretch LOOP / REPEAT left as it was (`left` — a remainder shorter than the
 * copy), and the members, cues or targets skipped, with why.
 */
export interface MovePlan {
  writes: { id: string; base: readonly KfPoint[]; keys: KfPoint[]; written: KfPoint[]; spans?: { from: number; to: number }[] }[];
  placements: Placement[];
  spans: { from: number; to: number }[];
  keysWritten: number;
  redrawn: number;
  insideRedrawn?: number;
  edgeError: number;
  cutError?: number;
  kept?: number;
  keptIdle?: number;
  held?: { name: string; from: number; to: number }[];
  unchanged?: number;
  unchangedAlso?: number;
  dropped: number;
  left: { from: number; to: number } | null;
  skipped: { id: string; name: string; why: string }[];
}
/** A move that cannot be planned, and why — shown instead of a summary, the button off. */
export type Refusal = { refused: string };

const EPS = 1e-9;
const fmtInt = (n: number) => Math.round(n).toLocaleString('en-US');
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** '16 beats', '1 beat', '0.5 beat' (keyframes' way of saying it). */
const beats = (x: number) => { const b = r3(x); return `${b} beat${b > 1 ? 's' : ''}`; };

// ---------- lengths, tiles, placements ----------

/**
 * A phrase's period for TILE: EXACT its own length; BEAT and BAR its length less a cut unit, rounded UP to whole beats
 * or bars of 4 — a 2-bar marquee reads 63.999…72 or 64…72.001 (a cut either way round), and both tile every 8 beats.
 */
export function tileLength(span: { from: number; to: number }, tile: 'exact' | 'beat' | 'bar'): number {
  const len = r3(span.to - span.from);
  if (tile === 'exact') return len;
  const unit = tile === 'bar' ? 4 : 1;
  return Math.max(1, Math.ceil((len - CUT_UNIT_BEATS) / unit - 1e-9)) * unit;
}

/** TILE AUTO: BAR for a phrase of 2 beats or more, BEAT from ¼ beat, else EXACT. */
export function defaultTile(span: { from: number; to: number }): 'exact' | 'beat' | 'bar' {
  const len = span.to - span.from;
  return len >= 2 - EPS ? 'bar' : len >= 0.25 - EPS ? 'beat' : 'exact';
}

const overlaps = (a: { from: number; to: number }, b: { from: number; to: number }) => a.from < b.to - EPS && b.from < a.to - EPS;

/**
 * REPEAT's placements in the ticked sections (`picked`: their indices): SAME PLACE — as far into each member as the
 * phrase is into its home (the section holding its start) — or END — ending on the member's occurrence end, a longer
 * phrase read from its tail and never written before the member's start (placeInSection). ONCE is cut at the member's
 * occurrence end; LOOP runs to it (with END, phased so the copies END on it: the stretch before the first whole copy is
 * left as it was). `len` is the phrase's length as tiled. A member merged away, too short for the offset, or holding the
 * phrase itself is skipped, with why. In song order.
 */
export function sectionPlacements(spans: readonly SectionSpan[], picked: ReadonlySet<number>, src: { from: number; to: number }, o: { len: number; align: 'same' | 'end'; fit: 'once' | 'loop' }): { placements: Placement[]; skipped: { name: string; why: string }[] } {
  const home = sectionSpanAt(spans, src.from);
  const s = { from: r3(src.from), to: r3(src.from + o.len) };
  const placements: Placement[] = [];
  const skipped: { name: string; why: string }[] = [];
  const members = spans.filter((m) => picked.has(m.index)).slice().sort((a, b) => a.from - b.from || a.index - b.index);
  for (const m of members) {
    const label = m.name + (m.bHalves.length ? ' (+B)' : '');
    if (m.empty) { skipped.push({ name: label, why: `${label} starts on the next section's bar — merged away` }); continue; }
    let pl: Placement;
    const whole = Math.floor((m.occTo - m.from + 1e-6) / o.len);
    if (o.fit === 'loop' && o.align === 'end' && whole >= 1) {
      // copies that END on the member's end: the first whole one as early as fits
      const at = r3(m.occTo - whole * o.len);
      pl = { from: at, to: m.occTo, at, readFrom: s.from, label };
    } else {
      const p = placeInSection(s, home, m, o.align);
      if ('skipped' in p) { skipped.push({ name: label, why: p.skipped }); continue; }
      pl = { from: p.from, to: o.fit === 'loop' ? m.occTo : p.to, at: p.at, readFrom: p.readFrom, label: p.label };
    }
    if (overlaps(pl, s)) { skipped.push({ name: label, why: `${label} holds the phrase itself` }); continue; }
    placements.push(pl);
  }
  return { placements, skipped };
}

/**
 * REPEAT › EVERY CUE: a copy on each cue's beat as `place` puts it (the insert grid with SNAP, as F does), ONCE, each
 * written over [cue, min(cue + len, the next cue's placement, the song's end)]. Two cues on one placed beat are one
 * placement. A cue placed past the song's end, one that would overlap the phrase itself, or one that leaves under 0.02
 * beat before the next is skipped — and, given `skipped`, named there with why ('HIT is inside the phrase'), as
 * sectionPlacements names a member: the summary and the LOG say what was left out, never a cue that just vanished.
 */
export function cuePlacements(cues: readonly CueBeat[], src: { from: number; to: number }, len: number, songEnd: number, place: (b: number) => number, skipped?: { name: string; why: string }[]): Placement[] {
  const at: { b: number; name: string }[] = [];
  for (const c of cues.slice().sort((a, b) => a.beat - b.beat)) {
    const b = r3(place(c.beat));
    const name = c.name.trim() || 'cue';
    if (!(b >= 0 && b < songEnd - EPS)) { skipped?.push({ name, why: `${name} is past the song's end` }); continue; }
    if (at.length && Math.abs(at[at.length - 1].b - b) < EPS) continue;
    at.push({ b, name });
  }
  const s = { from: r3(src.from), to: r3(src.from + len) };
  const out: Placement[] = [];
  at.forEach(({ b, name }, i) => {
    const next = i + 1 < at.length ? at[i + 1] : null;
    const to = r3(Math.min(b + len, next ? next.b : Infinity, songEnd));
    if (!(to - b >= MIN_SPAN_BEATS - EPS)) {
      skipped?.push({ name, why: `${name} leaves under ${MIN_SPAN_BEATS} beat before ${next ? next.name : "the song's end"}` });
      return;
    }
    const p: Placement = { from: b, to, at: b, readFrom: s.from, label: name };
    if (!overlaps(p, s)) { out.push(p); return; }
    // (a cue on the phrase, or one so close before it that its copy would run into it)
    skipped?.push({ name, why: b >= s.from - EPS ? `${name} is inside the phrase` : `${name} is too close before the phrase — its copy would run into it` });
  });
  return out;
}

/**
 * LOOP's bar phase: with SNAP, a body of whole bars (P a multiple of 4) that starts on a drawn downbeat and spans
 * exactly its bars on the drawn grid puts copy n on the downbeat n·P/4 bars after its start — across a Beat-1 anchor
 * still on the bar (the copy before it cut there). The starts as tileClip takes them, the body's own first; undefined
 * when the body is not such a phrase (then the copies go every P beats).
 */
export function barPhasedStarts(downbeats: readonly number[], from: number, P: number): number[] | undefined {
  const bars = P / 4;
  if (!(bars >= 1 - EPS) || Math.abs(bars - Math.round(bars)) > 1e-6) return undefined;
  const step = Math.round(bars);
  const F = r3(from);
  const i0 = downbeats.findIndex((b) => Math.abs(b - F) < EPS);
  if (i0 < 0 || i0 + step >= downbeats.length || Math.abs(downbeats[i0 + step] - r3(F + P)) > EPS) return undefined;
  const out: number[] = [];
  for (let i = i0; i < downbeats.length; i += step) out.push(downbeats[i]);
  return out;
}

/**
 * The bar phase across a Beat-1 anchor that makes a bar LONGER than the phrase: a copy ends before the next one's
 * downbeat, and tiled as they are the two would join in a ramp across the gap (a 4.5-beat bar after a 4-beat phrase
 * fades for half a beat). Each such copy's last value is held flat to the next copy's start instead, and the next copy
 * cuts in there key on key — as every other seam of the loop is cut on its bar. A gap under a cut unit's width is left
 * (a ramp that short is a cut already), and so is one the two copies meet across on one value. `keys` are tileClip's
 * (copy c starting on `starts[c]`, P long); a new array when anything is held, else `keys` itself.
 */
function holdGaps(keys: KfPoint[], starts: readonly number[] | undefined, P: number, copies: number): KfPoint[] {
  if (!starts) return keys;
  let out = keys;
  for (let c = 1; c < copies && c < starts.length; c++) {
    const s = starts[c];
    if (!(s - r3(starts[c - 1] + P) >= MIN_SPAN_BEATS - EPS)) continue;
    // the next copy's first key (on its start, or a cut's thousandth after it) and the copy before it's last
    const j = lowerBound(out, s - EPS);
    if (j === 0 || j >= out.length) continue;
    const v = out[j - 1][1];
    if (out[j][1] === v) continue;                                   // (flat across the gap already: any mode between one value is)
    if (out === keys) out = keys.slice();
    out.splice(j, 0, [s, v, 'linear']);
    // (a copy that starts on a key on a key: three on one beat keep their first and last, as a seam's stack does)
    if (j + 2 < out.length && out[j + 2][0] === s) out.splice(j + 1, 1);
  }
  return out;
}

// ---------- the evolving lanes ----------

/** One lane's part of one stretch: the keys to write and the stretch to write them over. */
/**
 * A lane's piece of a placement: its keys over [from, to] — and what the copies in it may have re-drawn: `probe` (a copy
 * that is its source moved, measured in finish) or `miss` (LOOP's tiled copies: copyMiss, an estimate from the slices).
 */
interface Piece { keys: readonly KfPoint[]; from: number; to: number; miss?: number; probe?: Probe }

/**
 * Where a copy moved from its source may play otherwise than the source: `src` the lane it copies (as it was), its copies
 * `parts` (each the source's [lo, hi] moved by `off`), and `windows` in source beats — a slice readSpan re-drew, the
 * segment a cut ends in. finish reads the written lane against the source there, on the 2.5e-4 grid [0.25.0 last
 * review: a bound summed from the slices over-said misses no copy has, and charged slices a kept edge had cut away].
 */
interface Probe { src: readonly KfPoint[]; smooth: boolean; parts: { off: number; lo: number; hi: number }[]; windows: { from: number; to: number }[] }

/** A clip's re-drawn slices, in its own beats (readSpan's head and tail). */
function sliceWindows(c: SpanClip): { from: number; to: number }[] {
  const w: { from: number; to: number }[] = [];
  if (c.head) w.push({ from: c.from, to: c.head.to });
  if (c.tail) w.push({ from: c.tail.from, to: c.to });
  return w;
}

/** The segment of `keys` a cut at b ends in, [the key before b, b] (none before the first key). */
function cutWindow(keys: readonly KfPoint[], b: number): { from: number; to: number }[] {
  const j = lowerBound(keys, b);
  return j > 0 ? [{ from: keys[j - 1][0], to: b }] : [];
}

/** The miss of clip `c`'s re-drawn slice that holds phrase beat x (readSpan's head / tail), 0 outside them. */
function sliceAt(c: SpanClip, x: number): number {
  let e = 0;
  if (c.head && x < c.head.to - EPS) e = c.head.err;
  if (c.tail && x > c.tail.from + EPS) e = Math.max(e, c.tail.err);
  return e;
}

/**
 * The worst miss, against the phrase, of a copy of clip `c`'s part [a, b]: the slices of `c` it holds — the head from a,
 * the tail when it reaches c's end — an END read's own cut at a (`readErr`) and a cut at b (`cutErr`), each stacked on the
 * slice it cuts into [0.25.0 last review: the clip's whole edgeError was charged to copies that hold neither slice].
 */
function copyMiss(c: SpanClip, a: number, b: number, readErr = 0, cutErr = 0): number {
  const head = readErr + sliceAt(c, a);
  const end = b < c.to - EPS ? cutErr + sliceAt(c, b) : sliceAt(c, c.to);
  return Math.max(head, end);
}

/** The lanes grouped by unit, in their order (a unit where its first lane is). */
function unitsOf(lanes: readonly MoveLane[]): MoveLane[][] {
  const out: MoveLane[][] = [];
  const by = new Map<string, MoveLane[]>();
  for (const l of lanes) {
    let u = by.get(l.unit);
    if (!u) { u = []; by.set(l.unit, u); out.push(u); }
    u.push(l);
  }
  return out;
}

/** The first index whose beat is at or after `b`. */
function lowerBound(keys: readonly KfPoint[], b: number): number {
  let lo = 0, hi = keys.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (keys[m][0] < b) lo = m + 1; else hi = m; }
  return lo;
}

/** Each lane's clip of [from, to], read once from the lane as it is (null for a keyless lane). */
function readClips(lanes: readonly MoveLane[], from: number, to: number): Map<string, SpanClip | null> {
  return new Map(lanes.map((l) => [l.id, readSpan(l.lane, from, to)]));
}

/** The plan under way: the lanes as the placements so far left them, and what was written. */
class Evolving {
  readonly working = new Map<string, readonly KfPoint[]>();
  readonly wrote = new Map<string, KfPoint[]>();
  redrawn = 0;
  edgeError = 0;
  dropped = 0;
  /** The lanes whose copies tileClip re-drew inside (a CLIMB copy at 0 or 1, a copy cut inside an ease), each with the worst miss it measured there. */
  private readonly insideMiss = new Map<string, number>();
  /** Each lane's estimated miss where LOOP's copies were cut inside an ease (copyMiss, a kept edge's cut), and the copies to measure. */
  private readonly cutMiss = new Map<string, number>();
  private readonly probes: { id: string; probe: Probe; stretch: { from: number; to: number } }[] = [];
  /**
   * The edges each write kept on an ease the lane plays whole (SpanWrite.kept), with the stretch between the edge asked
   * for and the one kept (`gaps`: where the ease plays on) — and the stretches an ease holds the whole of (easeHolds), by
   * lane — checked in finish against the plan's other writes; the lanes a write was tried on.
   */
  private readonly keeps: { id: string; n: number; gaps: { from: number; to: number }[] }[] = [];
  private readonly held: { id: string; name: string; from: number; to: number }[] = [];
  /** The lanes of the writes that left their lane as it was with no ease to say why (they already play it). */
  private readonly quiet: string[] = [];
  constructor(readonly lanes: readonly MoveLane[], readonly songEnd: number) {
    for (const l of lanes) this.working.set(l.id, l.lane.keys);
  }

  now(l: MoveLane): SpanLane {
    return { keys: this.working.get(l.id)!, smooth: l.lane.smooth, constant: l.lane.constant };
  }

  /** The edges a unit's lanes share over [from, to] (none for a lone lane). */
  edges(u: readonly MoveLane[], from: number, to: number): { from: number; to: number } | undefined {
    return u.length > 1 ? unionEdges(u.map((l) => this.now(l)), from, to, this.songEnd) : undefined;
  }

  /** Each lane's written stretches [F', T'] (the edges each write widened to), in the order they were written. */
  readonly stretches = new Map<string, { from: number; to: number }[]>();

  private took(l: MoveLane, w: SpanWrite): { from: number; to: number } {
    this.working.set(l.id, w.keys);
    const all = this.wrote.get(l.id);
    if (all) for (const k of w.written) all.push(k); else this.wrote.set(l.id, w.written.slice());
    const stretch = { from: w.from, to: w.to };
    const st = this.stretches.get(l.id);
    if (st) st.push(stretch); else this.stretches.set(l.id, [stretch]);
    this.redrawn += w.redrawn;
    this.edgeError = Math.max(this.edgeError, w.edgeError);
    return stretch;
  }

  /**
   * What a write over [from, to] kept of the lane's eases [0.25.0 last review: the moves said none of it, CLEAR and paste
   * did]: the edges it kept on an ease — not a held stretch's, which the held note says — the stretch an ease holds the
   * whole of (the lane left as it was there), and the miss where a kept edge cut the incoming keys (a cut of the copy).
   */
  private seen(l: MoveLane, w: SpanWrite, from: number, to: number, piece?: Pick<Piece, 'keys' | 'miss' | 'probe'>): void {
    const stretch = w.changed ? this.took(l, w) : null;
    if (w.easeHolds) {
      if (!this.held.some((h) => h.id === l.id && h.from === from && h.to === to)) this.held.push({ id: l.id, name: l.name, from, to });
    } else if (w.kept) {
      // (a head kept moves in onto the ease's far key, a tail back onto its near one: the ease plays on in between)
      const gaps: { from: number; to: number }[] = [];
      if (w.from > from + EPS) gaps.push({ from, to: w.from });
      if (w.to < to - EPS) gaps.push({ from: w.to, to });
      this.keeps.push({ id: l.id, n: w.kept, gaps });
    } else if (!w.changed) this.quiet.push(l.id);
    if (!stretch) return;
    // a copy moved from its source is measured where it was written (a kept edge's cut of it too: the segment it ends in);
    // LOOP's tiled copies carry their estimate, a kept edge's cut beside it
    if (piece?.probe) {
      const p = piece.probe, windows = p.windows.slice();
      // (a kept edge's cut: the segment of the incoming keys it lands in, in the beats of the part copy that holds it)
      const cuts: { from: number; to: number }[] = [];
      if (w.cutError && w.from > from + EPS) { const j = lowerBound(piece.keys, w.from + EPS); if (j < piece.keys.length) cuts.push({ from: w.from, to: piece.keys[j][0] }); }
      if (w.cutError && w.to < to - EPS) cuts.push(...cutWindow(piece.keys, w.to));
      for (const c of cuts) {
        const part = p.parts.find((q) => c.from >= q.lo + q.off - EPS && c.to <= q.hi + q.off + EPS);
        if (part) windows.push({ from: c.from - part.off, to: c.to - part.off });
        else this.cut(l, w.cutError!);
      }
      this.probes.push({ id: l.id, probe: { ...p, windows }, stretch });
    } else this.cut(l, Math.max(piece?.miss ?? 0, w.cutError ?? 0));
  }

  /**
   * The worst the written lane misses a probe's source over its windows — each part's, inside the stretch its write took
   * and outside every other write's — read on the 2.5e-4 grid (at most 8,000 reads a window).
   */
  private measure(id: string, smooth: boolean, { probe: p, stretch }: { probe: Probe; stretch: { from: number; to: number } }): number {
    const now = this.working.get(id)! as KfPoint[], src = p.src as KfPoint[];
    const others = (this.stretches.get(id) ?? []).filter((s) => s !== stretch);
    let worst = 0;
    for (const part of p.parts) {
      for (const win of p.windows) {
        const a = Math.max(win.from, part.lo) + part.off, b = Math.min(win.to, part.hi) + part.off;
        const lo = Math.max(a, stretch.from), hi = Math.min(b, stretch.to);
        if (!(hi - lo > EPS)) continue;
        const step = Math.max(2.5e-4, (hi - lo) / 8000);
        for (let k = Math.floor(lo / step) + 1; k * step < hi - EPS; k++) {
          const point = k * step, beat = r3(point), x = Math.abs(beat - point) < EPS ? beat : point;
          if (x <= lo + EPS || x >= hi - EPS) continue;
          if (others.some((s) => x > s.from && x < s.to)) continue;
          // Translation can leave a source beat an ulp before a key. Read its grid beat so the same
          // jump is compared with itself, rather than charging its full height as a redraw.
          const raw = x - part.off, grid = r3(raw), sourceBeat = Math.abs(grid - raw) < EPS ? grid : raw;
          worst = Math.max(worst, Math.abs(sampleKeysSorted(now, x, smooth) - sampleKeysSorted(src, sourceBeat, p.smooth)));
        }
      }
    }
    return worst;
  }

  /** A miss measured where a copy on the lane was cut inside an ease (its worst is kept). */
  cut(l: MoveLane, err: number): void {
    if (err > 0) this.cutMiss.set(l.id, Math.max(this.cutMiss.get(l.id) ?? 0, err));
  }

  /**
   * Whether the lane no longer plays [from, to] as it did: another write of the plan covers some of it, or re-drew into it
   * (a next copy's head re-drawn back over a kept ease) — read at 64 points inside, exactly.
   */
  private changedIn(l: MoveLane, from: number, to: number): boolean {
    if ((this.stretches.get(l.id) ?? []).some((s) => Math.min(s.to, to) - Math.max(s.from, from) > EPS)) return true;
    const now = this.working.get(l.id)! as KfPoint[], was = l.lane.keys as KfPoint[], smooth = l.lane.smooth;
    if (now === was) return false;
    for (let i = 0; i < 64; i++) {
      const x = from + ((to - from) * (i + 0.5)) / 64;
      if (Math.abs(sampleKeysSorted(now, x, smooth) - sampleKeysSorted(was, x, smooth)) > 1e-9) return true;
    }
    return false;
  }

  /**
   * Two writes whose edges cut ONE eased segment of the lane — the tail of the first and the head of the next, 0.1 beat
   * or more outside each — re-drew it twice: the second fitted the first one's fit, and the misses could add up past
   * 1e-4. Each such gap [T'ᵢ, F'ᵢ₊₁] is written again from the ORIGINAL lane, as its middle slice (readSpan: one re-draw
   * within 1e-4 of the segment itself), between the keys both writes left on its ends — so everything outside the
   * writes stays within 1e-4 of the lane as it was. A slice that would miss more is left as the writes drew it.
   */
  mend(): void {
    for (const l of this.lanes) {
      const st = (this.stretches.get(l.id) ?? []).slice().sort((a, b) => a.from - b.from);
      if (st.length < 2) continue;
      const orig = l.lane.keys, smooth = l.lane.smooth;
      let reach = st[0].to;
      for (let i = 1; i < st.length; i++) {
        const g0 = reach, g1 = st[i].from;
        reach = Math.max(reach, st[i].to);
        if (!(g1 - g0 >= MIN_SPAN_BEATS - EPS)) continue;
        // one segment of the lane as it was across the whole gap, and an eased one (a straight, stepped or flat one is cut exactly)
        const j = lowerBound(orig, g0);
        if (j === 0 || j >= orig.length || !(orig[j][0] > g1 + EPS) || !(orig[j - 1][0] < g0 - EPS)) continue;
        const k0 = orig[j - 1], k1 = orig[j];
        const kind = segmentMode(k0, smooth);
        if (kind === 'linear' || kind === 'stepped' || k0[1] === k1[1]) continue;
        const slice = readSpan(l.lane, g0, g1);
        if (!slice || slice.edgeError > REDRAW_TOL) continue;
        const w = writeSpan(this.now(l), slice.keys, g0, g1, this.songEnd);
        if (w.changed) this.working.set(l.id, w.keys);
      }
    }
  }

  /**
   * One stretch written (REPLACE): each lane's piece, a unit's lanes on the edges they share over their pieces' union.
   * The units are the lanes' own (MoveLane.unit) unless given.
   */
  put(pieces: ReadonlyMap<string, Piece>, units: readonly (readonly MoveLane[])[] = unitsOf(this.lanes)): void {
    for (const u of units) {
      const mine = u.filter((l) => pieces.has(l.id));
      if (!mine.length) continue;
      const ps = mine.map((l) => pieces.get(l.id)!);
      const edges = this.edges(u, Math.min(...ps.map((p) => p.from)), Math.max(...ps.map((p) => p.to)));
      for (const l of mine) {
        const p = pieces.get(l.id)!;
        const w = writeSpan(this.now(l), p.keys, p.from, p.to, this.songEnd, edges ? { edges } : undefined);
        this.dropped += w.dropped;
        this.seen(l, w, p.from, p.to, p);
      }
    }
  }

  /** A write made by the plan itself (LOOP's, from the phrase's end, over `span`, its copies holding `miss`), taken in as put takes its own. */
  take(l: MoveLane, w: SpanWrite, span: { from: number; to: number }, miss = 0): void {
    this.dropped += w.dropped;
    this.seen(l, w, span.from, span.to, { keys: w.written, miss });
  }

  /**
   * What tileClip measured INSIDE a lane's copies (its edgeError: a CLIMB copy re-drawn where it reaches 0 or 1, a copy
   * cut inside an ease) — never an edge of a write, but a re-draw all the same: finish counts the lane in `redrawn` and
   * the miss in `edgeError`, so the summary and the LOG say it, as they say an edge's. Nothing measured, nothing counted.
   */
  inside(l: MoveLane, err: number): void {
    if (!(err > 0)) return;
    this.insideMiss.set(l.id, Math.max(this.insideMiss.get(l.id) ?? 0, err));
  }

  /**
   * [from, to] filled (HOLD or LINE) on every lane over the fill's own NOMINAL edges — a LINKed unit's lanes too: a fill
   * narrows inside each lane's OWN edge units (its section's boundary, kept verbatim) and never takes a sibling's. The
   * write-style unionEdges would start a component on a sibling's cut (X's 15.999 of a 3.99 → 4 cut) before its own
   * jump into the section (a STEPPED key, a key on a key, a 16 / 16.001 cut the other way round): it would hold the
   * section BEFORE's value and delete its own cut. So FREEZE fills as CLEAR does, each lane on its own edges.
   */
  fill(from: number, to: number, how: 'line' | 'hold'): void {
    for (const l of this.lanes) {
      const w = fillSpan(this.now(l), from, to, how, this.songEnd);
      this.seen(l, w, from, to);
    }
  }

  /** A lane's written stretches, sorted and joined where they meet or overlap — where its ghost is drawn. */
  private spansOf(id: string): { from: number; to: number }[] {
    const st = (this.stretches.get(id) ?? []).slice().sort((a, b) => a.from - b.from || a.to - b.to);
    const out: { from: number; to: number }[] = [];
    for (const s of st) {
      const last = out[out.length - 1];
      if (last && s.from <= last.to + EPS) last.to = Math.max(last.to, s.to);
      else out.push({ from: s.from, to: s.to });
    }
    return out;
  }

  /** The plan: the lanes that play differently now (gaps mended), each with the written keys it still holds and the stretches it was written over — or the cap's refusal. */
  finish(placements: Placement[], spans: { from: number; to: number }[], left: { from: number; to: number } | null, skipped: MovePlan['skipped']): MovePlan | Refusal {
    this.mend();
    const writes: MovePlan['writes'] = [];
    let keysWritten = 0, insideRedrawn = 0, insideError = 0, cutError = 0;
    for (const l of this.lanes) {
      const keys = this.working.get(l.id)!;
      if (keys === l.lane.keys || playsSame(l.lane.keys, keys, l.lane.smooth)) continue;
      if (keys.length > MOVE_KEY_CAP) return { refused: `too many keys on ${l.name} (${fmtInt(keys.length)}, the most is ${fmtInt(MOVE_KEY_CAP)}) — fewer copies or a shorter phrase` };
      const held = new Set(keys);
      const written = (this.wrote.get(l.id) ?? []).filter((k) => held.has(k));
      writes.push({ id: l.id, base: l.lane.keys, keys: keys as KfPoint[], written, spans: this.spansOf(l.id) });
      keysWritten += written.length;
      const miss = this.insideMiss.get(l.id);
      if (miss !== undefined) { insideRedrawn++; insideError = Math.max(insideError, miss); }
      cutError = Math.max(cutError, this.cutMiss.get(l.id) ?? 0);
      for (const pr of this.probes) if (pr.id === l.id) cutError = Math.max(cutError, this.measure(l.id, l.lane.smooth, pr));
    }
    // (the edges' miss only when an edge was re-drawn, the copies' only on a lane the plan writes)
    const edgeError = Math.max(this.redrawn ? this.edgeError : 0, insideError);
    // what was kept or held and is still so: an ease another write of the plan took over (a REPEAT copy widened onto its
    // key, a copy written over a held stretch) is not said as kept — the lane plays that write there
    const written = new Set(writes.map((w) => w.id));
    const byId = new Map(this.lanes.map((l) => [l.id, l]));
    let kept = 0, keptIdle = 0;
    const why = new Set<string>();
    for (const k of this.keeps) {
      const l = byId.get(k.id)!;
      const n = Math.max(0, k.n - k.gaps.filter((g) => this.changedIn(l, g.from, g.to)).length);
      if (written.has(k.id)) kept += n;
      else if (n) { keptIdle += n; why.add(k.id); }
    }
    const held = this.held.filter((h) => !this.changedIn(byId.get(h.id)!, h.from, h.to));
    for (const h of held) why.add(h.id);
    // the writes that changed nothing for no other reason: on lanes with none ('the other lanes'), or beside one ('the rest')
    let unchanged = 0, unchangedAlso = 0;
    for (const id of new Set(this.quiet)) if (!written.has(id)) { if (why.has(id)) unchangedAlso++; else unchanged++; }
    return {
      writes, placements, spans, keysWritten, redrawn: this.redrawn + insideRedrawn, insideRedrawn, edgeError, cutError, kept, keptIdle,
      held: held.map(({ name, from, to }) => ({ name, from, to })), unchanged, unchangedAlso, dropped: this.dropped, left, skipped,
    };
  }
}

/** The common refusals: no lane, a phrase under a cut unit's width, no keys in it. */
function refuseSpan(lanes: readonly MoveLane[], from: number, to: number): Refusal | null {
  if (!lanes.length) return { refused: 'no lane to write — select keys, or make a range over lanes that are shown' };
  if (!(to - from >= MIN_SPAN_BEATS - EPS)) return { refused: `the phrase is shorter than ${MIN_SPAN_BEATS} beat — select keys that span more, or a longer range` };
  return null;
}

// ---------- the plans ----------

/**
 * REPEAT: the phrase [src] copied into every placement, one after another on the evolving lanes. ONCE: the clip (read
 * from `readFrom` — END with a longer phrase reads its tail) placed at `at` and cut at the placement's end; LOOP: tiled
 * from `at` to the placement's end in `mode` (CYCLE / PING-PONG / CLIMB), a remainder under `minTail` left as it was
 * (`left`: the first such stretch). A keyless lane has nothing to repeat and is left alone.
 */
export function repeatPlan(lanes: readonly MoveLane[], src: { from: number; to: number }, placements: readonly Placement[], o: { fit: 'once' | 'loop'; mode: TileMode; minTail?: number }, songEnd: number): MovePlan | Refusal {
  const F = r3(src.from), T = r3(src.to);
  const bad = refuseSpan(lanes, F, T);
  if (bad) return bad;
  if (!placements.length) return { refused: 'nowhere to repeat it — tick a section (or a cue) that does not hold the phrase itself' };
  const clips = readClips(lanes, F, T);
  if (![...clips.values()].some(Boolean)) return { refused: 'no lane has keys in the phrase' };
  const plan = new Evolving(lanes, songEnd);
  const made: Placement[] = [];
  const spans: { from: number; to: number }[] = [];
  let left: { from: number; to: number } | null = null;
  for (const p of placements) {
    const stop = Math.min(r3(p.to), songEnd);
    if (!(stop - p.from >= MIN_SPAN_BEATS - EPS)) continue;
    const pieces = new Map<string, Piece>();
    let end = p.from;
    for (const l of lanes) {
      const c = clips.get(l.id);
      if (!c) continue;
      const sub = p.readFrom > c.from + EPS ? readSpan({ keys: c.keys, smooth: l.lane.smooth }, p.readFrom, c.to) : c;
      if (!sub) continue;
      // (an END read cuts the phrase's clip at readFrom: that cut, stacked on the slice it cuts into, starts every copy)
      const readErr = sub === c ? 0 : sub.edgeError;
      if (o.fit === 'loop') {
        const t = tileClip(sub, p.at, stop, o.mode, { minTail: o.minTail });
        if (!t.copies) continue;
        plan.inside(l, t.edgeError);
        // (the clip's tail only where a whole copy holds it)
        const whole = t.to - p.at >= sub.to - sub.from - EPS;
        pieces.set(l.id, { keys: t.keys, from: p.at, to: t.to, miss: copyMiss(c, sub.from, whole ? c.to : sub.from + (t.to - p.at), readErr) });
        end = Math.max(end, t.to);
      } else {
        // ONCE: the phrase moved to `at`, cut at the placement's end — measured against the lane as it was
        let ks = placeClip(sub, p.at);
        const off = p.at - sub.from, b = Math.min(sub.to, sub.from + (stop - p.at));
        const windows = [...sliceWindows(c), ...(sub === c ? [] : sliceWindows(sub))];
        if (r3(p.at + (sub.to - sub.from)) > stop + EPS) {
          const cr = cutRun(ks, stop);
          ks = cr.keys;
          if (cr.edgeError > 0) windows.push(...cutWindow(sub.keys, b));
        }
        pieces.set(l.id, { keys: ks, from: p.from, to: stop, probe: { src: l.lane.keys, smooth: l.lane.smooth, parts: [{ off, lo: sub.from, hi: b }], windows } });
        end = stop;
      }
    }
    if (!pieces.size) continue;
    if (o.fit === 'loop' && !left && end < stop - EPS) left = { from: end, to: stop };
    plan.put(pieces);
    made.push(p);
    spans.push({ from: p.from, to: end });
  }
  if (!made.length) return { refused: 'no copy fits — each placement is shorter than the remainder a loop leaves as it was' };
  return plan.finish(made, spans, left, []);
}

/**
 * The segment of a lane that runs on past the phrase's end T in a shape a write from T cannot cut with its start key as
 * it is — its beats, else null. A key on T, a cut unit touching T (the seam: its keys are the phrase's own), no key on
 * one side, or a straight, STEPPED, flat or ease-in segment across T (the head of an ease-in is an ease-in: span.ts's
 * exactHead keeps that key BY REFERENCE) cut there exactly. Any other curve would have to be re-drawn inside the phrase
 * (or, 0.1 beat from T, the write would widen back onto its key), and a bend τ<0 re-spelled.
 */
function curvePastEnd(lane: SpanLane, T: number): { from: number; to: number } | null {
  const ks = lane.keys;
  if (!ks.length || cutUnitAt(ks, T)) return null;
  const i = lowerBound(ks, T);
  if (i === 0 || i >= ks.length || ks[i][0] === T) return null;
  const k0 = ks[i - 1], k1 = ks[i];
  // LOOP must leave the phrase's own key untouched. An exactly re-spelled ease head is
  // still a different key, so only the kernel returning this very key permits the loop.
  return exactHead(k0, k1, T, lane.smooth) === k0 ? null : { from: k0[0], to: k1[0] };
}

/**
 * A LOOP write with the phrase given back: the lane's own keys before T, BY REFERENCE, then the write from T on. Only a
 * cut unit at T widens a LOOP write back into the phrase (curvePastEnd leaves no other crossing that would): writeSpan
 * then puts a head key on the unit's first key and drops the unit's keys before T, and its keys from T on do not depend
 * on either. So the unit's own keys take their place — none of them a key the loop wrote — and the cut's ramp into the
 * seam goes to the next copy's first value, as every seam's cut does.
 */
function phraseKept(lane: SpanLane, w: SpanWrite, T: number): SpanWrite {
  const before = lane.keys;
  const n = lowerBound(before, T), m = lowerBound(w.keys, T);
  let same = n === m;
  for (let i = 0; same && i < n; i++) same = w.keys[i] === before[i];
  if (same) return w;
  const keys = before.slice(0, n).concat(w.keys.slice(m));
  const held = new Set(keys);
  return { ...w, keys, written: w.written.filter((k) => held.has(k)), changed: !playsSame(before, keys, lane.smooth) };
}

/**
 * LOOP: the body [body] played on after itself until `until`, in `mode` — copies every P beats, or on `starts` (the bar
 * phase: barPhasedStarts, the body's own start first; across a bar longer than the body, the copy before it held flat
 * to its downbeat and cut there: holdGaps). Tiled from the body's start (the body is copy 0, so PING-PONG's
 * first copy is reversed and CLIMB's first is raised: both continue from the body), and written over [body.to, to] per
 * lane — the body stays as it was, every key of it BY REFERENCE: each lane's write starts on the body's end with only
 * its own edges (a cut unit at the end, which widens it, comes back as the lane's own: phraseKept; a LINKed sibling is
 * never widened into its body by it — the unit shares its tail edge only). A unit with a curve that runs on past the
 * body's end in a shape the write could not cut there without re-drawing the body (curvePastEnd) is left as it was and
 * named in `skipped` — a vector whole; with no unit left the loop is refused, saying how to loop it.
 * WHOLE copies only, or LAST CROP — the last copy cut at `until`, a remainder under `minTail` left as it was (`left`).
 */
export function loopPlan(lanes: readonly MoveLane[], body: { from: number; to: number }, until: number, o: { mode: TileMode; whole: boolean; starts?: readonly number[]; minTail?: number }, songEnd: number): MovePlan | Refusal {
  const F = r3(body.from), T = r3(body.to), P = T - F;
  const bad = refuseSpan(lanes, F, T);
  if (bad) return bad;
  const U = Math.min(r3(until), songEnd);
  if (!(U > T + EPS)) return { refused: `the loop would stop where the phrase ends (${beats(Math.max(0, U - F))} from its start) — nothing to fill` };
  const clips = readClips(lanes, F, T);
  if (![...clips.values()].some(Boolean)) return { refused: 'no lane has keys in the phrase' };
  // the units the loop leaves as they were: a curve past the body's end on one of their lanes that holds the phrase
  const skipped: MovePlan['skipped'] = [];
  const blocked = new Set<string>();
  for (const u of unitsOf(lanes)) {
    for (const l of u) {
      const c = clips.get(l.id) ? curvePastEnd(l.lane, T) : null;
      if (!c) continue;
      const names = u.map((x) => x.name).join(' · ');
      skipped.push({ id: u[0].id, name: names, why: `${l.name}'s curve runs on past the phrase's end (${r3(c.from)} → ${r3(c.to)}) — key it on ${T} to loop ${u.length > 1 ? names : 'it'}` });
      for (const x of u) blocked.add(x.id);
      break;
    }
  }
  let starts = o.starts?.length ? o.starts.map(r3) : undefined;
  if (starts && Math.abs(starts[0] - F) > EPS) starts = [F, ...starts.filter((s) => s > F + EPS)];
  const tiled = new Map<string, KfPoint[]>();
  const miss = new Map<string, number>();
  let to = T, copies = 0;
  for (const l of lanes) {
    const c = clips.get(l.id);
    if (!c || blocked.has(l.id)) continue;
    const t = tileClip(c, F, U, o.mode, { whole: o.whole, starts, minTail: o.minTail });
    if (t.copies <= 1) continue;
    // (a bar longer than the phrase: the copy's last value held to the next downbeat, the next copy cut in on it)
    tiled.set(l.id, holdGaps(t.keys, starts, P, t.copies));
    miss.set(l.id, t.edgeError);
    to = Math.max(to, t.to);
    copies = Math.max(copies, t.copies - 1);
  }
  if (!tiled.size && skipped.length) return { refused: `LOOP leaves the phrase as it is: ${skipped.map((s) => s.why).join('; ')}` };
  if (!tiled.size || !(to > T + EPS)) {
    return { refused: o.whole ? `no whole copy fits in the ${beats(U - T)} after the phrase — LAST CROP writes a cut one` : `no copy fits in the ${beats(U - T)} after the phrase — a remainder under ${beats(o.minTail ?? 0)} is left as it was` };
  }
  const plan = new Evolving(lanes, songEnd);
  for (const u of unitsOf(lanes)) {
    const mine = u.filter((l) => tiled.has(l.id));
    if (!mine.length) continue;
    // a LINKed unit's lanes end on one edge (a vector's tail keys on common beats); each starts on the body's end
    const tail = u.length > 1 ? unionEdges(u.map((l) => l.lane), T, to, songEnd).to : to;
    for (const l of mine) {
      // the tiled keys from the body's end on: copy 0's key there (a key on the end, a segment cut on it) and the copies
      const w = writeSpan(l.lane, tiled.get(l.id)!.filter((k) => k[0] >= T - EPS), T, to, songEnd, { edges: { from: T, to: tail } });
      // (the body's slices: its head in every copy, its tail where a whole copy holds it — a lone part copy of PING-PONG is
      // the body backwards, holding its END part)
      const c = clips.get(l.id)!, kept = phraseKept(l.lane, w, T), len = Math.min(kept.to, to) - T;
      const copyErr = len >= P - EPS ? c.edgeError : o.mode === 'pingpong' ? copyMiss(c, c.to - len, c.to) : copyMiss(c, F, F + len);
      plan.take(l, kept, { from: T, to }, copyErr);
      plan.inside(l, miss.get(l.id) ?? 0);
    }
  }
  const firsts = starts ?? [];
  const placements: Placement[] = [];
  for (let n = 1; n <= copies; n++) {
    const s = r3(firsts[n] ?? F + n * P);
    const next = firsts[n + 1] ?? r3(F + (n + 1) * P);
    // a copy held on to the next downbeat (holdGaps) is written up to it
    const held = next - (s + P) >= MIN_SPAN_BEATS - EPS ? next : s + P;
    placements.push({ from: s, to: r3(Math.min(held, next, to)), at: s, readFrom: F, label: `copy ${n}` });
  }
  return plan.finish(placements, [{ from: T, to }], to < U - EPS ? { from: to, to: U } : null, skipped);
}

/**
 * FREEZE: [span] held on each lane's own first value there (fillSpan HOLD) — the cut units at both edges kept verbatim,
 * each lane's own: a LINKed vector's components are filled on their own edges (Evolving.fill), so a component that
 * jumps into the span its own way holds the value it jumps to, never the one a sibling's cut arrives with.
 */
export function freezePlan(lanes: readonly MoveLane[], span: { from: number; to: number }, songEnd: number): MovePlan | Refusal {
  const F = r3(span.from), T = Math.min(r3(span.to), songEnd);
  const bad = refuseSpan(lanes, F, T);
  if (bad) return bad;
  if (!lanes.some((l) => l.lane.keys.length)) return { refused: 'no lane has keys to freeze' };
  const plan = new Evolving(lanes, songEnd);
  plan.fill(F, T, 'hold');
  return plan.finish([{ from: F, to: T, at: F, readFrom: F, label: 'freeze' }], [{ from: F, to: T }], null, []);
}

/** '1/8' for a slice or a step that is a power-of-two fraction of a beat, else its beats. */
export function beatFraction(b: number): string {
  for (const d of [2, 4, 8, 16, 32]) if (Math.abs(b * d - 1) < 1e-9) return `1/${d}`;
  return String(r3(b));
}

/**
 * STUTTER ×N: the phrase's last slice [T − slice, T] played `times` times, ending on the phrase's end T — written over
 * [T − times·slice, T]. Each copy starts on the 1/1000 grid (a 1/16 slice is 0.0625 beat: its copies sit a thousandth
 * apart at worst). Refused when the stutter is longer than the phrase.
 */
export function stutterPlan(lanes: readonly MoveLane[], span: { from: number; to: number }, o: { slice: number; times: number }, songEnd: number): MovePlan | Refusal {
  const F = r3(span.from), T = Math.min(r3(span.to), songEnd);
  const bad = refuseSpan(lanes, F, T);
  if (bad) return bad;
  const n = Math.round(o.times), s = o.slice;
  if (!(n >= 1) || !(s >= MIN_SPAN_BEATS - EPS)) return { refused: 'a stutter takes a slice of 1/16 beat or more, played 2 times or more' };
  if (n * s > T - F + 1e-6) return { refused: `the stutter (${n} × ${beatFraction(s)} beat = ${beats(n * s)}) is longer than the ${beats(T - F)} phrase — fewer times or a shorter slice` };
  const starts = Array.from({ length: n }, (_, i) => r3(T - (n - i) * s));
  const clips = readClips(lanes, starts[n - 1], T);
  if (![...clips.values()].some(Boolean)) return { refused: 'no lane has keys in the phrase' };
  const plan = new Evolving(lanes, songEnd);
  const pieces = new Map<string, Piece>();
  for (const l of lanes) {
    const c = clips.get(l.id);
    if (!c) continue;
    const t = tileClip(c, starts[0], T, 'cycle', { starts });
    if (!t.copies) continue;
    pieces.set(l.id, { keys: t.keys, from: starts[0], to: T, probe: { src: l.lane.keys, smooth: l.lane.smooth, parts: starts.map((b) => ({ off: b - c.from, lo: c.from, hi: c.to })), windows: sliceWindows(c) } });
  }
  plan.put(pieces);
  const placements = starts.map((b, i): Placement => ({ from: b, to: i + 1 < n ? starts[i + 1] : T, at: b, readFrom: starts[n - 1], label: `slice ${i + 1}` }));
  return plan.finish(placements, [{ from: starts[0], to: T }], null, []);
}

/**
 * CHASE's delay ranks, one per target unit (≥ 1): FORWARD 1, 2, 3…; REVERSE the other way; CENTRE OUT by distance from
 * the middle of the targets, equal distances sharing a rank (4 targets: 2, 1, 1, 2).
 */
export function chaseRanks(order: 'forward' | 'reverse' | 'centre', m: number): number[] {
  if (order === 'forward') return Array.from({ length: m }, (_, i) => i + 1);
  if (order === 'reverse') return Array.from({ length: m }, (_, i) => m - i);
  const mid = (m - 1) / 2;
  const dist = Array.from({ length: m }, (_, i) => Math.abs(i - mid));
  const ranks = [...new Set(dist)].sort((a, b) => a - b);
  return dist.map((d) => ranks.indexOf(d) + 1);
}

/**
 * CHASE: the source unit's phrase [span] played again on each target unit, delayed d = r3(rank · step) beats — component
 * i of a target taking component i of the source (a vector is never phased against its own sibling), placed at F + d and
 * written over [F + d, min(T + d, the song's end)], a unit's lanes on shared edges. The source is untouched; a keyless
 * target keeps its constant outside the span (a keyless source component chases its constant). A target unit with
 * another component count, or delayed past the song's end, is skipped and named.
 */
export function chasePlan(source: readonly MoveLane[], targets: readonly (readonly MoveLane[])[], span: { from: number; to: number }, o: { step: number; order: 'forward' | 'reverse' | 'centre' }, songEnd: number): MovePlan | Refusal {
  const F = r3(span.from), T = Math.min(r3(span.to), songEnd);
  const bad = refuseSpan(source, F, T);
  if (bad) return bad;
  if (!targets.length) return { refused: 'CHASE needs two units or more — the source and at least one lane (or LINKed parameter) to delay' };
  if (!(o.step >= 0.001 - EPS && o.step <= 16 + EPS)) return { refused: 'the step is 0.001 to 16 beats' };
  const clips = source.map((l): SpanClip | null => readSpan(l.lane, F, T));
  if (!clips.some(Boolean)) return { refused: `${source.map((l) => l.name).join(' · ')} has no keys in the phrase — nothing to chase` };
  const flat = (l: MoveLane): SpanClip => { const c = l.lane.constant ?? 0; return { from: F, to: T, keys: [[F, c, 'linear'], [T, c]], edgeError: 0 }; };
  const all = targets.flat();
  const plan = new Evolving(all, songEnd);
  const ranks = chaseRanks(o.order, targets.length);
  const placements: Placement[] = [];
  const spans: { from: number; to: number }[] = [];
  const skipped: MovePlan['skipped'] = [];
  const len = T - F;
  targets.forEach((u, j) => {
    const name = u.map((l) => l.name).join(' · ');
    if (u.length !== source.length) {
      skipped.push({ id: u[0]?.id ?? '', name, why: `${name}: ${plural(u.length, 'component')}, the source ${source.length} — left as it was` });
      return;
    }
    const d = r3(ranks[j] * o.step);
    const at = r3(F + d), stop = Math.min(r3(T + d), songEnd);
    if (!(stop - at >= MIN_SPAN_BEATS - EPS)) { skipped.push({ id: u[0].id, name, why: `${name}: delayed ${beats(d)}, it starts past the song's end` }); return; }
    const pieces = new Map<string, Piece>();
    u.forEach((l, i) => {
      const c = clips[i] ?? flat(source[i]);
      let ks = placeClip(c, at);
      const b = Math.min(T, F + (stop - at)), windows = sliceWindows(c);
      if (at + len > stop + EPS) {
        const cr = cutRun(ks, stop);
        ks = cr.keys;
        if (cr.edgeError > 0) windows.push(...cutWindow(c.keys, b));
      }
      pieces.set(l.id, { keys: ks, from: at, to: stop, probe: clips[i] ? { src: source[i].lane.keys, smooth: source[i].lane.smooth, parts: [{ off: at - F, lo: F, hi: b }], windows } : undefined });
    });
    // (the target is one unit whatever its lanes say: its components are written together, on the edges they share)
    plan.put(pieces, [u]);
    placements.push({ from: at, to: stop, at, readFrom: F, label: name });
    spans.push({ from: at, to: stop });
  });
  if (!placements.length) return { refused: skipped.length ? `nothing to chase onto — ${skipped.map((s) => s.why).join('; ')}` : 'nothing to chase onto' };
  return plan.finish(placements, spans, null, skipped);
}
