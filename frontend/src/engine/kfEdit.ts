/**
 * KEYFRAMES editing operations — pure over tracks and key references (the editor's selection is
 * a Set of key arrays, so every operation keeps a key's identity: it moves or reshapes the key
 * array it was given, it does not swap in a new one). No undo, no store, no log in here: the
 * caller (the right-click menu, the footer, a shortcut) takes the undo snapshot before and bumps
 * after, so each of these is one ⌘Z.
 *
 * Every value stays in 0…1 and every beat on the 1e-3 grid the editor already writes.
 */
import type { KfPoint, KfTrack, ParameterGroup } from './state';
import { BEND_MIN, bendHeadTau, bendMode, bendTailTau, bendTau, easeHeadSlopes, easeString, easeTailSlopes, easeUnit, mirrorEase, modeKindOf, namedMode, sampleKeys, segmentMode, segmentModeString, slopesOfMode, type NamedMode } from './parameterEvaluation';
import { MODE_UI, type ModeLabel } from './modeUi';
import { segProgress, sliceSegment } from './kfGen/util';
import { thinWalk } from './kfGen/fit';
import { spellMode } from './kfGen/span';
import { laneBlocksInOrder } from './kfGroups';

/** The most original keys one thinned stretch may replace — fit's, the one home of the bound (thinWalk is the one THIN walk) [0.26.0]. */
export { THIN_SPAN } from './kfGen/fit';

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const byBeat = (a: KfPoint, b: KfPoint) => a[0] - b[0];

/**
 * The interpolations a segment can have, in menu order, with the glyphs the menus draw — modeUi's MODE_UI without its
 * key. Read at load: safe ONLY because modeUi is a leaf outside the import cycle this module is in (always evaluated
 * before it); never build this from a cycle module's binding.
 */
export const INTERP_MODES: readonly { readonly mode: NamedMode; readonly label: ModeLabel; readonly glyph: string }[] = MODE_UI.map(({ mode, label, glyph }) => ({ mode, label, glyph }));
export type InterpMode = (typeof INTERP_MODES)[number]['mode'];

/**
 * The mode a key's segment plays with, as the key spells it: its own string, else the lane's default (smooth unless the
 * lane says linear). Raw on purpose — a malformed mode comes back as written (segmentMode says what it PLAYS as).
 */
export function keyMode(key: KfPoint, tr: Pick<KfTrack, 'smooth'>): string {
  return key[2] || (tr.smooth !== false ? 'smooth' : 'linear');
}

/** Each key's place in its lane and its beat, taken when a gesture starts (a drag's press, the first of a run of nudges). */
export type KeyOrder = ReadonlyMap<KfPoint, { i: number; b: number }>;
export function keyOrder(lanes: Iterable<KfTrack>): KeyOrder {
  const order = new Map<KfPoint, { i: number; b: number }>();
  for (const t of lanes) t.keys.forEach((k, i) => order.set(k, { i, b: k[0] }));
  return order;
}

/**
 * Sort lanes by beat after a drag or a run of arrow nudges. Two keys on one beat sit in the order the lane had them at
 * the press (`order`: each key's index and beat then) when they are BOTH back on the beat they had, or when they were
 * one cut then (within CUT_UNIT_BEATS — Cole's cut is two keys a thousandth of a beat apart, and SNAP brings the one
 * dragged back onto the grid beat, not onto its own): dragged past its cut partner and back, or put back by a cancel, a
 * cut is never swapped. Any other tie keeps the order it has now: a key dragged onto a lone key arrives or leaves by the
 * side it came from, as a cut has always been drawn.
 */
export function sortKeepingOrder(lanes: Iterable<KfTrack>, order: KeyOrder | undefined) {
  for (const tr of lanes) tr.keys.sort((a, c) => {
    if (a[0] !== c[0]) return a[0] - c[0];
    const oa = order?.get(a), oc = order?.get(c);
    if (!oa || !oc) return 0;
    const home = oa.b === a[0] && oc.b === c[0];
    return home || Math.abs(oa.b - oc.b) < CUT_UNIT_BEATS ? oa.i - oc.i : 0;
  });
}

/** The selected keys grouped by the lane that holds them, each group in beat order. Keys no lane holds are left out. */
export function keysByTrack(tracks: readonly KfTrack[], keys: Iterable<KfPoint>): { tr: KfTrack; keys: KfPoint[] }[] {
  const want = new Set(keys);
  const out: { tr: KfTrack; keys: KfPoint[] }[] = [];
  if (!want.size) return out;
  for (const tr of tracks) {
    const mine = tr.keys.filter((k) => want.has(k));
    if (mine.length) out.push({ tr, keys: mine.sort(byBeat) });
  }
  return out;
}

/** Index of the segment under `beat`: keys[i][0] ≤ beat < keys[i+1][0] (−1 before the first key, after the last, or with < 2 keys). */
export function hitSegment(keys: readonly KfPoint[], beat: number): number {
  for (let i = 0; i + 1 < keys.length; i++) if (beat >= keys[i][0] && beat < keys[i + 1][0]) return i;
  return -1;
}

/**
 * The segments a selection means, as the keys they start at. With several neighbouring keys on a
 * lane: the segments between two selected keys (a marquee's stretch). With one key — or keys picked
 * here and there, no two of them neighbours — each key's own segment: the one leaving it, or on
 * the lane's last key the one arriving at it. Linear in the lane's length: a Ctrl-A of a 200k-key GENERATOR lane is
 * pushed key by key (a spread of that many arguments overflows the call stack — the KfInspector threw on it) and
 * each key's place is read from one map, never an indexOf per key.
 */
export function segmentStartsFor(tracks: readonly KfTrack[], keys: Iterable<KfPoint>): KfPoint[] {
  const out: KfPoint[] = [];
  const taken = new Set<KfPoint>();
  for (const { tr, keys: mine } of keysByTrack(tracks, keys)) {
    const sel = new Set(mine);
    const between: KfPoint[] = [];
    for (let i = 0; i + 1 < tr.keys.length; i++) if (sel.has(tr.keys[i]) && sel.has(tr.keys[i + 1])) between.push(tr.keys[i]);
    if (between.length) { for (const k of between) { out.push(k); taken.add(k); } continue; }
    const at = new Map<KfPoint, number>();
    tr.keys.forEach((k, i) => { if (sel.has(k) && !at.has(k)) at.set(k, i); });
    for (const k of mine) {
      const i = at.get(k) ?? -1;
      const s = i + 1 < tr.keys.length ? k : i > 0 ? tr.keys[i - 1] : undefined;
      if (s && !taken.has(s)) { out.push(s); taken.add(s); }
    }
  }
  return out;
}

/** Set the interpolation of the segment that starts at each key. Returns how many keys changed. */
export function setSegmentModes(keys: Iterable<KfPoint>, mode: string): number {
  let n = 0;
  for (const k of keys) { if (k[2] !== mode) { k[2] = mode; n++; } }
  return n;
}

/** Every key of the lane gets `mode`; the lane's default follows when the mode is smooth or linear. */
export function setTrackModes(tr: KfTrack, mode: string): number {
  let flipped = 0;
  if (mode === 'smooth' || mode === 'linear') { const want = mode === 'smooth'; if ((tr.smooth !== false) !== want) { tr.smooth = want; flipped = 1; } }
  return setSegmentModes(tr.keys, mode) + flipped;             // the lane's default is a change too (keys added later follow it)
}

/** v → 1 − v. */
export function invertValues(keys: Iterable<KfPoint>): number {
  let n = 0;
  for (const k of keys) { const v = r3(1 - k[1]); if (v !== k[1]) { k[1] = v; n++; } }
  return n;
}

/** Every key to the highest, the lowest or the average value of the set. */
export function alignValues(keys: Iterable<KfPoint>, how: 'top' | 'bottom' | 'average'): number {
  const ks = [...keys];
  if (!ks.length) return 0;
  const vs = ks.map((k) => k[1]);
  let v = vs[0];
  if (how === 'top') for (const x of vs) v = Math.max(v, x);
  else if (how === 'bottom') for (const x of vs) v = Math.min(v, x);
  else v = vs.reduce((s, x) => s + x, 0) / vs.length;
  let n = 0;
  for (const k of ks) { const nv = r3(v); if (nv !== k[1]) { k[1] = nv; n++; } }
  return n;
}

/** Stretch the set's values so its lowest is 0 and its highest 1 (nothing to do when they are all equal). */
export function normalizeValues(keys: Iterable<KfPoint>): number {
  const ks = [...keys];
  if (ks.length < 2) return 0;
  let lo = Infinity, hi = -Infinity;
  for (const k of ks) { lo = Math.min(lo, k[1]); hi = Math.max(hi, k[1]); }
  if (!(hi - lo > 1e-9)) return 0;
  let n = 0;
  for (const k of ks) { const v = r3(clamp01((k[1] - lo) / (hi - lo))); if (v !== k[1]) { k[1] = v; n++; } }
  return n;
}

/** Add `d` to every value (clamped to 0…1). */
export function offsetValues(keys: Iterable<KfPoint>, d: number): number {
  let n = 0;
  for (const k of keys) { const v = r3(clamp01(k[1] + d)); if (v !== k[1]) { k[1] = v; n++; } }
  return n;
}

/**
 * The mode a segment has once it is played backwards: ease-in and ease-out trade places, a bend
 * bends the other way (1 − P_τ(1 − u) is exactly P_−τ(u)), the symmetric ones stay.
 */
export function mirrorMode(mode: string | undefined): string | undefined {
  const d = namedMode(mode);
  if (d) return d.mirror;                                          // the registry's mirror: ease-in ↔ ease-out, the rest stay
  const e = mirrorEase(mode);
  if (e) return e;
  const tau = bendTau(mode);
  if (!Number.isNaN(tau)) {
    // the canonical string when τ is one (everything the app writes); a hand-made one keeps every digit, so REVERSE stays exact
    const canonical = bendMode(tau);
    const same = canonical === 'easeout' ? tau === 1 : canonical === 'easein' ? tau === -1 : bendTau(canonical) === tau;   // ±1 IS the ease, bit for bit
    return same ? bendMode(-tau) : `bend:${-tau}`;
  }
  return mode;
}

/**
 * The curvature a segment plays with, on the bend scale: linear 0, ease-in −1, ease-out +1, a bend
 * its own τ. Smooth (an S, not a bend) and stepped (a hold) have none: null.
 */
export function segmentTau(key: KfPoint, tr: Pick<KfTrack, 'smooth'>): number | null {
  const m = keyMode(key, tr);
  const d = namedMode(m);
  if (d) return d.tau;                                             // the registry's curvature (null for smooth and stepped)
  const tau = bendTau(m);
  return Number.isNaN(tau) ? null : tau;
}

/**
 * Whether a bend handle / an Alt-drag can bend the segment starting at keys[i]: there is a next
 * key, the segment is not a hold (STEPPED) or a cut (keys on one beat), and it is not flat
 * (a bend of a flat segment changes nothing).
 */
export function canBend(tr: KfTrack, i: number): boolean {
  const k = tr.keys[i], q = tr.keys[i + 1];
  return !!k && !!q && segmentMode(k, tr.smooth) !== 'stepped' && q[0] - k[0] > 1e-6 && Math.abs(q[1] - k[1]) >= 1e-3;
}

/**
 * The bend that makes a segment pass through progress `p` (0…1 of the way from its first value to
 * its last) at `u` (0…1 of the way through it in time) — what a dragged bend handle asks for.
 * Exact: P_τ(u) − u is τ·u(1−u)(2−u) for τ ≥ 0 and τ·u(1−u)(1+u) for τ < 0. Clamped to −1…1.
 */
export function bendThrough(u: number, p: number): number {
  const uu = Math.max(1e-6, Math.min(1 - 1e-6, u));
  const d = p - uu;
  const tau = d >= 0 ? d / (uu * (1 - uu) * (2 - uu)) : d / (uu * (1 - uu) * (1 + uu));
  return Math.max(-1, Math.min(1, tau));
}

// ---------- mode keys (1–5), bend keys (Ctrl+↑ / Ctrl+↓) ----------

/**
 * The segments 1–5, Ctrl+↑ / Ctrl+↓ and PASTE EASE act on for a selection, as the keys they start at: segmentStartsFor's
 * segments without the cuts — a segment shorter than CUT_UNIT_BEATS is a cut's jump (Cole's cut is two keys a thousandth
 * of a beat apart), and an ease on it changes nothing anyone sees; they are left alone and counted in `cuts`. A click on
 * a cut grabs ONE of its keys, so a lone selected key of a cut (the run of keys around it each less than CUT_UNIT_BEATS
 * from the next, spanning less than that in all) means the segment LEAVING the cut — or, when the cut ends the lane,
 * the one arriving at it — whichever of the cut's keys it is. A run of keys packed closer than that over a longer
 * stretch (a dense GENERATOR lane) is not a cut: each of its keys is a key on its own, whose segments are too short to
 * take a mode. Several selected neighbours on a lane mean the segments between them, as a marquee's stretch does, the
 * cuts among them left alone. Deduped, in lane order; one pass over each lane (a 200k-key selection stays linear).
 */
export function modeTargetsFor(tracks: readonly KfTrack[], keys: Iterable<KfPoint>): { segs: KfPoint[]; cuts: number } {
  const want = new Set(keys);
  const segs: KfPoint[] = [];
  let cuts = 0;
  if (!want.size) return { segs, cuts };
  for (const tr of tracks) {
    const ks = tr.keys;
    const at: number[] = [];
    for (let i = 0; i < ks.length; i++) if (want.has(ks[i])) at.push(i);
    if (!at.length) continue;
    /** whether the segment starting at ks[i] is a cut's jump */
    const short = (i: number) => ks[i + 1][0] - ks[i][0] < CUT_UNIT_BEATS;
    const take = new Set<number>();
    const cut = new Set<number>();
    // several selected neighbours: the segments between them (a marquee's stretch)
    for (let j = 0; j + 1 < at.length; j++) if (at[j + 1] === at[j] + 1) (short(at[j]) ? cut : take).add(at[j]);
    if (!take.size && !cut.size) {
      for (const i of at) {
        // the run of keys a hair apart around it — a cut while it spans less than CUT_UNIT_BEATS (the walk stops there, so a
        // dense lane costs a few steps per key)
        let a = i, b = i, dense = false;
        while (a > 0 && short(a - 1)) { a--; if (ks[i][0] - ks[a][0] >= CUT_UNIT_BEATS) { dense = true; break; } }
        while (!dense && b + 1 < ks.length && short(b)) { b++; if (ks[b][0] - ks[a][0] >= CUT_UNIT_BEATS) dense = true; }
        if (b > a && !dense) {
          // (both are a whole segment long: the run stops where the next key is CUT_UNIT_BEATS away or more)
          if (b + 1 < ks.length) take.add(b);
          else if (a > 0) take.add(a - 1);
          else cut.add(a);                                       // the lane is this cut and nothing else
          continue;
        }
        const s = i + 1 < ks.length ? i : i > 0 ? i - 1 : -1;    // the segment leaving it, or on the lane's last key the one arriving
        if (s >= 0) (short(s) ? cut : take).add(s);
      }
    }
    cuts += cut.size;
    for (const s of [...take].sort((x, y) => x - y)) segs.push(ks[s]);
  }
  return { segs, cuts };
}

/** How far one Ctrl+↑ / Ctrl+↓ bends, and with Shift. */
export const BEND_KEY_STEP = 0.1;
export const BEND_KEY_STEP_SHIFT = 0.25;

/**
 * A segment as a bend-key burst found it: the key it starts at, its lane, the curvature it had (a SMOOTH segment — an
 * S, not a bend — starts from a straight line, 0), the mode the key carried (undefined: the lane's default) and which
 * way it runs (+1 rising, −1 falling), so a bend bulges the curve UP on screen whichever way it runs — the Alt-drag rule.
 */
export interface BendStart { key: KfPoint; tr: KfTrack; tau0: number; mode0: string | undefined; dir: 1 | -1 }

/** The segments of `segs` (the keys they start at) a bend changes (canBend: not a hold, a cut or flat), each as it is now. */
export function bendStartsFor(tracks: readonly KfTrack[], segs: readonly KfPoint[]): BendStart[] {
  const want = new Set(segs);
  const out: BendStart[] = [];
  if (!want.size) return out;
  for (const tr of tracks) {
    for (let i = 0; i < tr.keys.length; i++) {
      const key = tr.keys[i];
      if (!want.has(key) || !canBend(tr, i)) continue;
      want.delete(key);
      out.push({ key, tr, tau0: segmentTau(key, tr) ?? 0, mode0: key[2], dir: tr.keys[i + 1][1] >= key[1] ? 1 : -1 });
    }
  }
  return out;
}

/**
 * Bend each segment by `total` from where it started (the whole run of presses, laid from the burst's start, so nothing
 * accumulates): τ = τ0 + total·dir, clamped to −1…1, spelled through bendMode (±1 are ease-out / ease-in). A segment back
 * where it started — `total` 0, or a curve the key already played — gets its key exactly as it was, a mode it never
 * spelled out left unspelled. Returns how many keys now differ from their start.
 */
export function bendBy(starts: readonly BendStart[], total: number): number {
  let n = 0;
  for (const s of starts) {
    const mode = bendMode(Math.max(-1, Math.min(1, s.tau0 + total * s.dir)));
    if (Math.abs(total) < 1e-9 || mode === (s.mode0 || (s.tr.smooth !== false ? 'smooth' : 'linear'))) putMode0(s);
    else s.key[2] = mode;
    if (s.key[2] !== s.mode0) n++;
  }
  return n;
}

/** Whether every segment of the burst plays as it did before it (each key's mode what it started with, none spelled out that was not). */
export function bendsAtStart(starts: readonly BendStart[]): boolean {
  return starts.every((s) => s.key[2] === s.mode0);
}

/** Put each segment's mode back as the burst found it (a key that had none has none again). */
export function restoreBends(starts: readonly BendStart[]): void {
  for (const s of starts) putMode0(s);
}

const putMode0 = (s: BendStart) => { if (s.mode0 === undefined) s.key.length = 2; else s.key[2] = s.mode0; };

const withMode = (k: KfPoint, m: string | undefined) => { if (m) k[2] = m; else k.length = 2; };

/**
 * Play the span the keys cover backwards, lane by lane: every key of the lane between the set's
 * first and last key is mirrored inside that span (keys between them that are not in the set too —
 * the span is what is reversed), exactly: the lane at `from + to − b` afterwards is the lane at `b`
 * before. Each segment keeps its shape played backwards — ease-in becomes ease-out, linear and
 * smooth stay; a STEPPED segment (hold, then jump) becomes a jump at its new start (a cut: two keys
 * on one beat) and a hold; keys stacked on one beat swap order, so a cut still cuts the right way.
 * The keys keep their identity (a selection stays on them); a stepped segment adds the one key of
 * its cut — unless its jump landed on a cut: that beat already holds the value arriving, so the
 * jump's own key (the middle of three, never heard) takes the held value instead and a beat keeps
 * two keys. Returns how many keys the lanes' spans hold now.
 */
export function reverseKeys(tracks: readonly KfTrack[], keys: Iterable<KfPoint>): number {
  let n = 0;
  for (const { tr, keys: mine } of keysByTrack(tracks, keys)) {
    if (mine.length < 2) continue;
    const a = tr.keys.indexOf(mine[0]);
    const b = tr.keys.indexOf(mine[mine.length - 1]);
    if (a < 0 || b <= a) continue;
    const from = tr.keys[a][0];
    const to = tr.keys[b][0];
    const span = tr.keys.slice(a, b + 1);
    const raw = span.map((k) => k[2]);
    const out: KfPoint[] = [];
    // walk from the last key to the first: the segment that now LEAVES span[j] is the one that used to ARRIVE at it
    for (let j = span.length - 1; j >= 0; j--) {
      const k = span[j];
      k[0] = r3(from + to - k[0]);
      if (j === 0) { withMode(k, raw[span.length - 1]); out.push(k); break; }   // the segment after the span is still the one after it
      const m = raw[j - 1];
      const prev = span[j - 1];
      if (modeKindOf(m || (tr.smooth !== false ? 'smooth' : 'linear')) === 'stepped' && Math.abs(k[0] - r3(from + to - prev[0])) > 1e-9) {
        // a hold, then a jump — backwards: the jump first (a cut at this beat to the held value), then the hold. When the
        // jump landed on a cut, its other key came out first and already brings the value arriving here: this key's own
        // value is a zero-length middle nobody hears, so it takes the held value itself — no third key on the beat
        withMode(k, 'linear');
        // (the key already on this beat may come from just before the span: a span that starts on a cut's leaving key)
        const last = out.length ? out[out.length - 1] : a > 0 ? tr.keys[a - 1] : undefined;
        if (last && Math.abs(last[0] - k[0]) < 1e-9) { k[1] = prev[1]; out.push(k); continue; }
        out.push(k, [k[0], prev[1], 'linear']);
        continue;
      }
      withMode(k, mirrorMode(m));
      out.push(k);
    }
    // the span put back in place — the lane's own array, by a loop: splice(a, n, ...out) spread every key of the span
    // as an argument, and a 200k-key lane overflowed the stack after every beat above had been mirrored
    const tail = tr.keys.slice(b + 1);
    tr.keys.length = a;
    for (const k of out) tr.keys.push(k);
    for (const k of tail) tr.keys.push(k);
    n += out.length;
    // a span that starts or ends inside a cut (one of its keys selected, the other left outside) mirrors a cut onto a
    // beat that still holds the outside key: a beat keeps its first key (the value arriving) and its last (the value
    // leaving) — what lay between them lasted no time and is never heard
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

/** The keys in runs that are one cut: each run's keys lie within CUT_UNIT_BEATS of its first key. */
function cutUnits(keys: readonly KfPoint[]): KfPoint[][] {
  const units: KfPoint[][] = [];
  for (const k of keys) {
    const u = units[units.length - 1];
    if (u && k[0] - u[0][0] < CUT_UNIT_BEATS) u.push(k); else units.push([k]);
  }
  return units;
}

/**
 * Space each lane's selected keys evenly in time between that lane's first and last selected key
 * (3 units or more). A cut (keys on one beat, or a hair apart) is ONE unit — the whole cut, even
 * when a marquee caught only one of its keys: it moves by its first key and stays a cut. Nothing is
 * carried past, or onto, a key that is not moving: such a lane is left as it was and `blocked`
 * says so. Returns how many keys moved.
 */
export function distributeKeys(tracks: readonly KfTrack[], keys: Iterable<KfPoint>, moves?: Map<KfPoint, number>): { moved: number; blocked: number } {
  let moved = 0, blocked = 0;
  for (const { tr, keys: mine } of keysByTrack(tracks, keys)) {
    const sel = new Set(mine);
    const all = cutUnits(tr.keys);
    const units = all.filter((u) => u.some((k) => sel.has(k)));
    if (units.length < 3) continue;
    const b0 = units[0][0][0];
    const b1 = units[units.length - 1][0][0];
    const target = new Map<KfPoint[], number>();
    units.forEach((u, i) => { if (i > 0 && i < units.length - 1) target.set(u, r3(b0 + ((b1 - b0) * i) / (units.length - 1)) - u[0][0]); });
    // the lane's units in their order afterwards must be the same order, none landing on another
    const beatOf = (u: KfPoint[]) => u[0][0] + (target.get(u) ?? 0);
    let ok = true;
    for (let i = 1; i < all.length; i++) if (beatOf(all[i]) - beatOf(all[i - 1]) < 1e-3) { ok = false; break; }
    if (!ok) { blocked++; continue; }
    for (const [u, d] of target) {
      if (Math.abs(d) < 1e-9) continue;
      for (const k of u) { const was = k[0]; k[0] = r3(k[0] + d); if (k[0] !== was) { moved++; moves?.set(k, k[0] - was); } }
    }
    // (stable: a cut keeps its order)
    tr.keys.sort(byBeat);
  }
  return { moved, blocked };
}

/** Keys closer than this (beats) are one unit: a cut drawn key-on-key or as two keys a hair apart moves and stays as one. */
export const CUT_UNIT_BEATS = 0.02;

/**
 * Move each key to `snap(beat)`. A cut — keys on one beat, or a hair apart — is one unit: it
 * snaps by its first key and stays a cut (its keys land on the grid point together, in their
 * order). A beat holds at most two keys, so a unit of more than two (the fitted keys of a short
 * eased stretch, keys packed a hair apart) keeps its first — the value arriving — and its last —
 * the value leaving — and the rest go. Two DIFFERENT units landing on one grid point would make a
 * cut nobody drew, so only the unit that was closest to it stays (keys that were not selected
 * always stay). Returns how many keys moved and how many were merged away (a unit's middle keys
 * among them).
 */
export function quantizeKeys(tracks: readonly KfTrack[], keys: Iterable<KfPoint>, snap: (beat: number) => number): { moved: number; merged: number } {
  let moved = 0;
  let merged = 0;
  for (const { tr, keys: mine } of keysByTrack(tracks, keys)) {
    const sel = new Set(mine);
    // units in lane order: runs of keys within CUT_UNIT_BEATS of the run's first key
    const units = cutUnits(tr.keys);
    const dist = new Map<KfPoint[], number>();
    for (const u of units) {
      if (!u.some((k) => sel.has(k))) continue;
      const b = r3(snap(u[0][0]));
      dist.set(u, Math.abs(b - u[0][0]));
      for (const k of u) { if (k[0] !== b) { k[0] = b; moved++; } }
      // now on one beat: a cut's worth — snapping a unit of three or more whole stacked them all there
      if (u.length > 2) { merged += u.length - 2; u.splice(1, u.length - 2); }
    }
    // (a unit keeps its internal order: the sort is stable and every key of a unit now shares one beat)
    units.sort((x, y) => x[0][0] - y[0][0]);
    const kept: KfPoint[][] = [];
    for (const u of units) {
      const last = kept[kept.length - 1];
      if (last && Math.abs(last[0][0] - u[0][0]) < 1e-6 && (dist.has(u) || dist.has(last))) {
        // a unit that was not asked to move ranks first (−1), then the one that moved least
        const du = dist.get(u) ?? -1;
        const dl = dist.get(last) ?? -1;
        if (du < dl) { merged += last.length; kept[kept.length - 1] = u; } else merged += u.length;
        continue;
      }
      kept.push(u);
    }
    tr.keys.length = 0;                                                         // (never a spread: a 200k-key lane overflows the stack)
    for (const u of kept) for (const k of u) tr.keys.push(k);
  }
  return { moved, merged };
}

/**
 * Drop keys the curve does not need: a key goes when, without it, the lane stays within `tol` of
 * what it was ORIGINALLY everywhere between the keys that remain around it (measured on the lane's
 * real eases, and against the original — never against a lane already thinned, so the error cannot
 * add up). The first and last key stay, and so does every key of a jump (a STEPPED segment on
 * either side, or keys a hair apart). `only` limits it to a set. Returns how many keys were removed.
 *
 * ONE rule [0.26.0]: the walk is kfGen/fit's thinWalk — what FILTER › THIN runs — so the KEY dialog's THIN chip keeps
 * exactly what FILTER › THIN keeps (the chip's own walk read the original keys and 63 beats across a stretch, never the
 * inside of the newest segment, and dropped a short ease-in key on a straight line that FILTER › THIN kept). A key not
 * in `only` is a survivor the walk moves onto, not a jump. The lane keeps its array (writeLanes tells a written lane
 * from an untouched one by identity): emptied and refilled by a loop, never `splice(0, n, ...out)` — a spread of a
 * 200k-key lane overflows the stack (util.append's rule); the kept keys are the lane's own arrays.
 */
export function thinKeys(tr: KfTrack, tol = 0.004, only?: Iterable<KfPoint>): number {
  const allowed = only ? new Set(only) : null;
  const keys = tr.keys;
  const n = keys.length;
  const out = thinWalk(keys, tol, tr.smooth !== false, allowed ? (i) => allowed.has(keys[i]) : undefined);
  keys.length = 0;
  for (const k of out) keys.push(k);
  return n - out.length;
}

/** A copy of a lane under a new id: the same keys, eases, colour and height; no OSC address, so a route never sends it twice. */
export function duplicateTrack(tr: KfTrack, id: string): KfTrack {
  const copy: KfTrack = { id, name: tr.name.trim() ? `${tr.name.trim()} copy` : '', addr: '', color: tr.color, smooth: tr.smooth, keys: tr.keys.map((k) => [...k] as KfPoint) };
  if (tr.h != null) copy.h = tr.h;
  return copy;
}

/**
 * The lanes as the list shows them, in blocks: a lane on its own, or every lane of a vector
 * parameter (its components move together — their order is the parameter's).
 */
export function laneBlocks(tracks: readonly KfTrack[], groups: readonly ParameterGroup[]): string[][] {
  // (the song's lane order, a parameter at its first lane — KEYFRAMES groups [0.49.0] and a collapsed one hide no block here)
  return laneBlocksInOrder(tracks, groups).map((b) => b.ids);
}

/**
 * Move a lane (with its parameter's other lanes) one block up or down the list, in place.
 * Returns false when it is already at that end.
 */
export function moveLane(tracks: KfTrack[], groups: readonly ParameterGroup[], id: string, dir: -1 | 1): boolean {
  const blocks = laneBlocks(tracks, groups);
  const at = blocks.findIndex((b) => b.includes(id));
  const to = at + dir;
  if (at < 0 || to < 0 || to >= blocks.length) return false;
  [blocks[at], blocks[to]] = [blocks[to], blocks[at]];
  const byId = new Map(tracks.map((t) => [t.id, t]));
  const next = blocks.flat().map((x) => byId.get(x)!).filter(Boolean);
  tracks.splice(0, tracks.length, ...next);
  return true;
}

/**
 * At most two keys on one beat — a cut: the value arriving, then the value leaving. `keys` sorted
 * (a stable sort keeps a cut's order); a longer stack keeps its first and its last key. Returns the
 * keys kept (the same arrays) and how many went.
 */
export function capStacks(keys: readonly KfPoint[]): { keys: KfPoint[]; dropped: number } {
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
 * Keys written into a lane together — a paste, an MCP write: every key the lane already has within
 * `win` beats of ANY of them goes, once, and then they all go in. Keys that arrive together never
 * erase each other, so a cut, a hold then a cut a thousandth of a beat later, or a 1/32-beat strobe
 * lands whole (erasing around each key in turn left only the last of such a run). `incoming` must
 * be sorted by beat. Returns the lane's keys afterwards, sorted — `incoming`'s own arrays among them.
 */
export function mergeIncoming(lane: readonly KfPoint[], incoming: readonly KfPoint[], win = 0.05): KfPoint[] {
  if (!incoming.length) return lane.slice();
  // (the incoming key nearest a lane key, by binary search: a paste of thousands of keys stays cheap)
  const near = (b: number) => {
    let lo = 0, hi = incoming.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (incoming[mid][0] < b) lo = mid + 1; else hi = mid; }
    let d = Math.abs(incoming[lo][0] - b);
    if (lo > 0) d = Math.min(d, Math.abs(incoming[lo - 1][0] - b));
    return d;
  };
  const kept = lane.filter((k) => near(k[0]) >= win);
  const out: KfPoint[] = [];
  let i = 0, j = 0;
  while (i < kept.length || j < incoming.length) {
    if (j >= incoming.length || (i < kept.length && kept[i][0] < incoming[j][0])) out.push(kept[i++]);
    else out.push(incoming[j++]);
  }
  return out;
}

/** Set a key's value (0…1). Returns whether it changed. */
export function setKeyValue(key: KfPoint, v: number): boolean {
  const nv = r3(clamp01(v));
  if (nv === key[1]) return false;
  key[1] = nv;
  return true;
}

/** Move a key to `beat` (0…limit), keeping the lane in beat order. Returns whether it moved. */
export function setKeyBeat(tr: KfTrack, key: KfPoint, beat: number, limit = Infinity): boolean {
  const nb = r3(Math.max(0, Math.min(limit, beat)));
  if (nb === key[0]) return false;
  key[0] = nb;
  tr.keys.sort(byBeat);
  return true;
}

/**
 * The mode a key written at `beat` should carry so the lane keeps playing as it did around it: the
 * mode of the segment it lands in (spelled out — a bend in full), else the lane's default spelled out.
 */
export function modeForNewKey(tr: KfTrack, beat: number): string {
  const si = hitSegment(tr.keys, beat);
  if (si >= 0) return segmentModeString(tr.keys[si], tr.smooth);
  return tr.smooth !== false ? 'smooth' : 'linear';
}

/**
 * A key ON the curve at `beat`: exact Hermite halves need just one new key (the value rounded to 1e-3).
 * A half whose normalized slope leaves [0,3] is re-drawn with fitted keys. The start key keeps its identity.
 */
export function insertKeyOnCurve(tr: KfTrack, beat: number): KfPoint | null {
  const i = hitSegment(tr.keys, beat);
  if (i < 0) return null;
  const k0 = tr.keys[i], k1 = tr.keys[i + 1];
  const b = r3(beat);
  if (!(b > k0[0] + 1e-9 && b < k1[0] - 1e-9)) return null;
  const mode = spellMode(k0, tr.smooth !== false);
  const kind = segmentMode(k0, tr.smooth);                          // the registry's kind decides; the spelled string is what the keys carry
  if (kind === 'linear' || kind === 'stepped') {
    const v = r3(clamp01(sampleKeys([k0, k1], b, tr.smooth)));
    k0[2] = mode;
    const nk: KfPoint = [b, v, mode];
    tr.keys.splice(i + 1, 0, nk);
    return nk;
  }
  const halves = splitModes(mode, (b - k0[0]) / (k1[0] - k0[0]));
  if (k0[1] === k1[1] || (halves.headMiss === 0 && halves.tailMiss === 0)) {
    const v = r3(clamp01(sampleKeys([k0, k1], b, tr.smooth)));
    k0[2] = k0[1] === k1[1] ? mode : halves.head;
    const nk: KfPoint = [b, v, k0[1] === k1[1] ? mode : halves.tail];
    tr.keys.splice(i + 1, 0, nk);
    return nk;
  }
  const whole: KfPoint = [k0[0], k0[1], mode];
  const head = sliceSegment(whole, k1, k0[0], b);
  const tail = sliceSegment(whole, k1, b, k1[0]);
  if (!head.length || !tail.length) return null;
  k0[2] = head[0][2] ?? mode;
  const made = [...head.slice(1), ...tail].map((k) => [r3(k[0]), r3(clamp01(k[1])), k[2] ?? 'linear'] as KfPoint);
  tr.keys.splice(i + 1, 0, ...made);
  return made.find((k) => Math.abs(k[0] - b) < 1e-9) ?? made[head.length - 1] ?? null;
}

/** Samples per half a one-key split is judged at (see splitModes). */
const SPLIT_SAMPLES = 64;

/**
 * Split a segment's shape at normalized time `a`. Each half stays exact when its normalized Hermite slopes
 * fit in [0,3]; named halves and a bend's on-arm half keep their own expression, with full digits.
 * Only a half outside that box uses the existing family search. Misses measure shape in units of the
 * original rise, before the new key's value is rounded to 1e-3. Exact halves report zero.
 */
export function splitModes(mode: string, a: number): { head: string; tail: string; headMiss: number; tailMiss: number } {
  // the registry's kind decides the exact split; a string of no kind (nothing a spelled mode is) runs the search as it
  // always did — the parent, a straight line, wins it with a miss of rounding, exactly what e357446 answered
  const kind = modeKindOf(mode);
  if (kind === 'linear' || kind === 'stepped' || !(a > 0 && a < 1)) return { head: mode, tail: mode, headMiss: 0, tailMiss: 0 };
  let exactHead: string | null = null, exactTail: string | null = null;
  const slopes = kind ? slopesOfMode(mode, false) : null;
  if (slopes) {
    const h = easeHeadSlopes(slopes[0], slopes[1], a), t = easeTailSlopes(slopes[0], slopes[1], a);
    if (h) exactHead = easeString(h[0], h[1]);
    if (t) exactTail = easeString(t[0], t[1]);
    if (kind === 'easein') exactHead = 'easein';
    if (kind === 'easeout') exactTail = 'easeout';
    if (kind === 'bend') {
      const tau = bendTau(mode);
      if (tau < 0) { const t = bendHeadTau(tau, a); if (Number.isFinite(t) && Math.abs(t) >= BEND_MIN) exactHead = `bend:${t}`; }
      else { const t = bendTailTau(tau, a); if (Number.isFinite(t) && Math.abs(t) >= BEND_MIN) exactTail = `bend:${t}`; }
    }
    if (exactHead && exactTail) return { head: exactHead, tail: exactTail, headMiss: 0, tailMiss: 0 };
  }
  const E = (u: number) => segProgress(mode, u);
  const ea = E(a);
  const n = SPLIT_SAMPLES - 1;
  // at s = j/SPLIT_SAMPLES: each half's own progress (in the segment's rise), and what a bend adds to a straight line —
  // P_τ(s) = s + τ·(ease-out(s) − s) for τ > 0, s + τ·(s − s³) for τ < 0 (easeUnit's bend, term by term)
  const s = new Float64Array(n), up = new Float64Array(n), down = new Float64Array(n), head = new Float64Array(n), tail = new Float64Array(n);
  for (let j = 0; j < n; j++) {
    const x = (j + 1) / SPLIT_SAMPLES;
    s[j] = x; up[j] = easeUnit('easeout', 0, x) - x; down[j] = x - x * x * x;
    head[j] = E(a * x); tail[j] = E(a + (1 - a) * x) - ea;
  }
  /** the family member that misses `target` (a half's progress, `share` of the rise) least, the parent's mode first */
  const pick = (target: Float64Array, share: number): { mode: string; miss: number } => {
    // the largest miss of a shape, stopping as soon as it is no better than `best`
    const miss = (f: (j: number) => number, best: number) => {
      let worst = 0;
      for (let j = 0; j < n; j++) { const d = Math.abs(target[j] - share * f(j)); if (d > worst) { worst = d; if (worst >= best) break; } }
      return worst;
    };
    let bestMode = mode;
    let best = miss((j) => segProgress(mode, s[j]), Infinity);
    // (a candidate has to be better by more than rounding to take the parent's place, or an earlier candidate's)
    const consider = (m: string, f: (j: number) => number) => {
      if (m === bestMode) return;
      const d = miss(f, best - 1e-12);
      if (d < best - 1e-12) { best = d; bestMode = m; }
    };
    consider('linear', (j) => s[j]);
    consider('smooth', (j) => easeUnit('smooth', 0, s[j]));
    consider('easein', (j) => easeUnit('easein', 0, s[j]));
    consider('easeout', (j) => easeUnit('easeout', 0, s[j]));
    for (let k = -999; k <= 999; k++) {
      if (!k) continue;
      const tau = k / 1000, D = tau > 0 ? up : down;
      consider(bendMode(tau), (j) => s[j] + tau * D[j]);
    }
    return { mode: bestMode, miss: best };
  };
  const h = exactHead ? { mode: exactHead, miss: 0 } : pick(head, ea);
  const t = exactTail ? { mode: exactTail, miss: 0 } : pick(tail, 1 - ea);
  return { head: h.mode, tail: t.mode, headMiss: h.miss, tailMiss: t.miss };
}

/**
 * ONE key at `beat` (strictly inside a segment), on the curve's value there (to 1e-3, like every
 * writer): F, the lane dialog's "Add a key at the playhead" and a parameter's KEY. The segment's two
 * halves use exact shapes through splitModes wherever their slopes fit in [0,3]. A half outside the
 * box takes the nearest existing shape; insertKeyOnCurve redraws that rare half instead. The start key
 * keeps its identity (its mode set in place to its half's); the new key
 * says its mode. Returns the new key, or null when `beat` is not inside a segment.
 */
export function splitSegmentOneKey(tr: KfTrack, beat: number): KfPoint | null {
  const i = hitSegment(tr.keys, beat);
  if (i < 0) return null;
  const k0 = tr.keys[i], k1 = tr.keys[i + 1];
  const b = r3(beat);
  if (!(b > k0[0] + 1e-9 && b < k1[0] - 1e-9)) return null;
  const mode = spellMode(k0, tr.smooth !== false);
  const v = r3(clamp01(sampleKeys([k0, k1], b, tr.smooth)));
  // (a flat segment is the same line in any shape: both halves keep the parent's)
  const { head, tail } = k0[1] === k1[1] ? { head: mode, tail: mode } : splitModes(mode, (b - k0[0]) / (k1[0] - k0[0]));
  k0[2] = head;
  const nk: KfPoint = [b, v, tail];
  tr.keys.splice(i + 1, 0, nk);
  return nk;
}

// ---------- transform box, nudge, pencil ----------

/** The beats and values a set of keys spans. */
export interface KeyBox { b0: number; b1: number; v0: number; v1: number }

export function keyBox(keys: Iterable<KfPoint>): KeyBox | null {
  let b0 = Infinity, b1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const k of keys) { b0 = Math.min(b0, k[0]); b1 = Math.max(b1, k[0]); v0 = Math.min(v0, k[1]); v1 = Math.max(v1, k[1]); }
  return Number.isFinite(b0) ? { b0, b1, v0, v1 } : null;
}

/** A key's place before a gesture, so every step of it is computed from where it started (nothing accumulates). */
export interface KeyStart { key: KfPoint; b: number; v: number }
export const keyStarts = (keys: Iterable<KfPoint>): KeyStart[] => [...keys].map((key) => ({ key, b: key[0], v: key[1] }));

/**
 * Stretch the keys from the box they started in (`from`) to `to` — in time (b0…b1), in value
 * (v0…v1), or both — each key keeping its place inside the box. Refused (false, nothing written)
 * when it would carry a key past a key that is not being moved, or stack two keys that were apart
 * onto one beat (a cut nobody drew): the box stops at a neighbour instead of reordering the lane.
 */
export function transformKeys(tracks: readonly KfTrack[], starts: readonly KeyStart[], from: KeyBox, to: KeyBox, limit = Infinity): boolean {
  // (a key no lane of `tracks` holds — another song's, after a switch mid-gesture — is never written)
  const held = new Set<KfPoint>();
  for (const tr of tracks) for (const k of tr.keys) held.add(k);
  if (starts.some((s) => !held.has(s.key))) return false;
  const sb = from.b1 - from.b0, sv = from.v1 - from.v0;
  const nb = (b: number) => (sb > 1e-9 ? to.b0 + ((b - from.b0) * (to.b1 - to.b0)) / sb : b + (to.b0 - from.b0));
  const nv = (v: number) => (sv > 1e-9 ? to.v0 + ((v - from.v0) * (to.v1 - to.v0)) / sv : v + (to.v0 - from.v0));
  const next = new Map<KfPoint, [number, number]>();
  for (const s of starts) next.set(s.key, [r3(Math.max(0, Math.min(limit, nb(s.b)))), r3(clamp01(nv(s.v)))]);
  // the lanes stay in the order they had, and nothing that was apart ends up on one beat
  const origin = new Map(starts.map((s) => [s.key, s.b] as const));
  for (const tr of tracks) {
    if (!tr.keys.some((k) => next.has(k))) continue;
    const beatNow = (k: KfPoint) => next.get(k)?.[0] ?? k[0];
    const beatThen = (k: KfPoint) => origin.get(k) ?? k[0];
    const byThen = [...tr.keys].sort((a, b) => beatThen(a) - beatThen(b));
    for (let i = 1; i < byThen.length; i++) {
      const a = byThen[i - 1], b = byThen[i];
      const was = beatThen(b) - beatThen(a), is = beatNow(b) - beatNow(a);
      if (is < -1e-9 || (was >= 1e-3 && is < 1e-3)) return false;
    }
  }
  for (const [k, [b, v]] of next) { k[0] = b; k[1] = v; }
  for (const tr of tracks) if (tr.keys.some((k) => next.has(k))) tr.keys.sort(byBeat);
  return true;
}

/**
 * Where putting keys on new beats (`to`: a key → its beat afterwards; every other key stays) would
 * stack a third key on one beat of `lanes` — a key that stays where it is with two others within
 * 1e-3 of it, one of them moved there: that lane and beat, else null. A key landing on a lone key
 * makes a cut (that is how one is drawn); on a cut, or a cut landing on a key, it is a stack nobody
 * can read. Keys that all move by one amount keep their places among themselves, so a stack only
 * they make was there before. The rule of the drag, the arrows and a key's BEAT (the box keeps
 * transformKeys' stricter one).
 */
export function thirdOnBeat(lanes: Iterable<KfTrack>, to: ReadonlyMap<KfPoint, number>): { tr: KfTrack; beat: number } | null {
  for (const tr of lanes) {
    if (!tr.keys.some((k) => to.has(k))) continue;
    const at = tr.keys.map((k) => ({ b: to.get(k) ?? k[0], moved: to.has(k) })).sort((a, c) => a.b - c.b);
    for (let i = 0; i < at.length; i++) {
      if (at[i].moved) continue;
      let n = 1, moved = false;
      for (let j = i - 1; j >= 0 && at[i].b - at[j].b < 1e-3; j--) { n++; moved ||= at[j].moved; }
      for (let j = i + 1; j < at.length && at[j].b - at[i].b < 1e-3; j++) { n++; moved ||= at[j].moved; }
      if (n > 2 && moved) return { tr, beat: at[i].b };
    }
  }
  return null;
}

/**
 * Whether a lane's keys (sorted), each of `to` on its beat there and the others where they are,
 * keep the order they have and nothing that was apart ends up on one beat — distributeKeys' rule
 * (nothing carried past, or onto, a key), key by key: a cut moved whole stays a cut, a key landing
 * on a key — a lone one, or a cut, which would make three — does not.
 */
export function keepsOrder(tr: KfTrack, to: ReadonlyMap<KfPoint, number>): boolean {
  const now = (k: KfPoint) => to.get(k) ?? k[0];
  for (let i = 1; i < tr.keys.length; i++) {
    const a = tr.keys[i - 1], b = tr.keys[i];
    const was = b[0] - a[0], is = now(b) - now(a);
    if (is < -1e-9 || (was >= 1e-3 && is < 1e-3)) return false;
  }
  return true;
}

/**
 * Move the keys by `dBeat` and `dValue` from where they started. The set moves as a block in time
 * (it stops at the song's start or end rather than squeezing), values are clamped one by one. A
 * move in time that would stack a third key on one beat (thirdOnBeat — the drag's rule) moves
 * nothing: `refused` is told the lane and the beat. Returns how many keys actually changed. The block's first and
 * last beat are read in one loop — never Math.min(...starts): a spread of a 200k-key Ctrl-A overflows the call stack,
 * and the inspector's MOVE threw on it inside its undo step.
 */
export function nudgeKeys(tracks: readonly KfTrack[], allStarts: readonly KeyStart[], dBeat: number, dValue: number, limit = Infinity, refused?: (tr: KfTrack, beat: number) => void): number {
  const held = new Set<KfPoint>();
  for (const tr of tracks) for (const k of tr.keys) held.add(k);
  const starts = allStarts.filter((s) => held.has(s.key));        // keys no lane holds (another song's) are never moved
  if (!starts.length) return 0;
  let lo = Infinity, hi = -Infinity;
  for (const s of starts) { if (s.b < lo) lo = s.b; if (s.b > hi) hi = s.b; }
  const d = Math.max(-lo, Math.min(limit - hi, dBeat));
  if (d) {
    const third = thirdOnBeat(tracks, new Map(starts.map((s) => [s.key, r3(s.b + d)])));
    if (third) { refused?.(third.tr, third.beat); return 0; }
  }
  let n = 0;
  for (const s of starts) {
    const b = r3(s.b + d), v = r3(clamp01(s.v + dValue));
    if (b !== s.key[0] || v !== s.key[1]) { s.key[0] = b; s.key[1] = v; n++; }
  }
  const moved = new Set(starts.map((s) => s.key));
  for (const tr of tracks) if (tr.keys.some((k) => moved.has(k))) tr.keys.sort(byBeat);
  return n;
}

/** How far (in value) the keys DRAW leaves may stray from what was drawn. */
export const STROKE_TOL = 0.01;

/**
 * The points of a polyline (sorted, one per beat) a straight line between the ones kept does not
 * already give within `tol`, measured in value at every point's beat — Ramer–Douglas–Peucker: a
 * stretch keeps the point farthest from its chord and is split there, until no point of any
 * stretch is farther than `tol` from the chord that replaces it. So EVERY dropped point is within
 * `tol` of the result, and the error cannot pile up (0.23.0 tested each point only against the line
 * from the last kept point to the next one: a slow parabola lost everything but its ends). The first
 * and last point are always kept; the kept points are the same arrays, in order.
 */
export function thinPolyline(pts: readonly KfPoint[], tol: number): KfPoint[] {
  const n = pts.length;
  if (n <= 2) return pts.slice();
  const keep = new Uint8Array(n);
  keep[0] = 1; keep[n - 1] = 1;
  // (a stack of stretches, not recursion: a stroke of thousands of points never runs out of stack)
  const todo: number[] = [0, n - 1];
  while (todo.length) {
    const j = todo.pop()!, i = todo.pop()!;
    if (j - i < 2) continue;
    const bi = pts[i][0], vi = pts[i][1];
    const slope = (pts[j][1] - vi) / (pts[j][0] - bi || 1);
    let worst = tol, at = -1;
    for (let k = i + 1; k < j; k++) {
      const d = Math.abs(vi + slope * (pts[k][0] - bi) - pts[k][1]);
      if (d > worst) { worst = d; at = k; }
    }
    if (at < 0) continue;
    keep[at] = 1;
    todo.push(i, at, at, j);
  }
  const out: KfPoint[] = [];
  for (let k = 0; k < n; k++) if (keep[k]) out.push(pts[k]);
  return out;
}

/**
 * DRAW: the keys a pencil stroke leaves on a lane. `stroke` is where the pointer went, in order
 * ([beat, value]); a later pass over a beat wins, as a pencil does. The lane's keys between the
 * stroke's first and last beat are replaced by the stroke sampled every `step` beats (at both ends
 * exactly), the points the drawing does not need dropped — every drawn point stays within
 * STROKE_TOL (0.01) of the keys kept. Keys outside stay. `original` is the lane as it was when the
 * stroke began (the stroke is re-laid from it on every move, so this stays fast for a few thousand
 * points). Every written key is 'linear' — what was drawn is what plays.
 */
export function strokeKeys(original: readonly KfPoint[], stroke: readonly [number, number][], step: number, grid?: (lo: number, hi: number) => number[]): KfPoint[] {
  if (stroke.length < 2) return original.map((k) => [...k] as KfPoint);
  // the drawn points, kept in beat order as they come (a binary search each, no re-sort, no walk over every point per move)
  const bs: number[] = [], vs: number[] = [];
  /** the first index whose beat is above x (`past`) or at least x */
  const index = (x: number, past: boolean) => {
    let lo = 0, hi = bs.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (past ? bs[m] <= x : bs[m] < x) lo = m + 1; else hi = m; }
    return lo;
  };
  const put = (b: number, v: number) => {
    const rb = r3(b), rv = r3(clamp01(v));
    const i = index(rb, false);
    if (bs[i] === rb) vs[i] = rv; else { bs.splice(i, 0, rb); vs.splice(i, 0, rv); }
  };
  for (let i = 1; i < stroke.length; i++) {
    const [ba, va] = stroke[i - 1], [bb, vb] = stroke[i];
    const lo = Math.min(ba, bb), hi = Math.max(ba, bb);
    // a later pass over a stretch replaces everything an earlier pass left strictly inside it
    const i0 = index(lo + 1e-9, true), i1 = index(hi - 1e-9, false);
    if (i1 > i0) { bs.splice(i0, i1 - i0); vs.splice(i0, i1 - i0); }
    put(ba, va); put(bb, vb);
    const lines = grid ? grid(lo, hi) : (() => { const g: number[] = []; for (let x = Math.ceil(lo / step) * step; x < hi - 1e-9; x += step) g.push(x); return g; })();
    for (const g of lines) if (g > lo + 1e-9 && g < hi - 1e-9) put(g, va + ((vb - va) * (g - ba)) / (bb - ba || 1));
  }
  const pts = bs.map((b, i) => [b, vs[i], 'linear'] as KfPoint);
  const kept = thinPolyline(pts, STROKE_TOL);
  const from = kept[0][0], to = kept[kept.length - 1][0];
  const before = original.filter((k) => k[0] < from - 1e-9).map((k) => [...k] as KfPoint);
  const after = original.filter((k) => k[0] > to + 1e-9).map((k) => [...k] as KfPoint);
  return [...before, ...kept, ...after];
}
