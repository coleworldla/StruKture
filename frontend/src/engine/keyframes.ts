import { secondsToBeat, beatToSeconds, songBarCounter, tempoGridLines } from './tempoMap';
/**
 * KEYFRAMES — Vézér-style multi-track automation in song time (beats).
 * Tracks are per song; keys are `[beat, value, mode?]`.
 */
import { create } from 'zustand';
import { E, songDataFor, type KfPoint, type KfTrack } from './state';
import { SECCOLORS, FPS } from './analysis';
import { rawCurve } from './curves';
import { discardLastUndo, pushUndo, rollbackLastUndo, totalBeats, undoTop } from './notes';
import { useMoods } from './moods';
import { applyMoods, evaluateScalar, moodKeyOf, sampleKeys, segmentModeString } from './parameterEvaluation';
import { constantForTrack, dropGroupsOfTrack, kfRows, laneDeletion, linkedLaneIds, ownerOfTrack, KF_LANE_MAX_WEIGHT, KF_LANE_MIN_WEIGHT } from './parameterGroups';
import { capStacks, duplicateTrack as copyOfTrack, modeForNewKey, splitSegmentOneKey } from './kfEdit';
import { bumpGroupsRev, groupOfLane, laneLocked, moveInTree, refuseLocked } from './kfGroups';
import { markDirty } from './tick';
import { markProjectDirty } from './projectStore';
import { insertDiv, nearWindow, onKeyGrid, snapToGrid } from './kfSnap';
import { kfGridDiv } from './kfView';
import { kfTimeLog } from './kfTime';
import { clipOfKeys, cutRun, fillSpan, laneArriving, laneLeaving, mergeRuns, MIN_SPAN_BEATS, musicalSpan, placeClip, playsSame, readSpan, REDRAW_TOL, spellMode, tileClip, unionEdges, widenedEdges, writeSpan, type SpanClip, type SpanLane, type SpanWrite } from './kfGen/span';
import { downbeatsIn, placeInSection, sectionSpanAt, sectionSpans, songEndBeat, type SectionSpan } from './kfGen/anchors';
import { r3 } from './kfGen/util';
import { usePrefs } from '@/persist/prefs';
import { log } from '@/log/log';

export const useKeyframes = create<{ rev: number }>(() => ({ rev: 0 }));
export function bumpKeyframes(): void {
  bumpGroupsRev();
  useKeyframes.setState((s) => ({ rev: s.rev + 1 }));
  markDirty();
  markProjectDirty('song');
}

/** Sampling lives in the pure evaluator (parameterEvaluation.ts) so playback and the LightAct export share it. */
export { sampleKeys };

/** Redraw the editor after a VIEW change (a lane shown alone, a height being dragged) — the project is not touched. */
export function refreshKeyframes(): void {
  bumpGroupsRev();
  useKeyframes.setState((s) => ({ rev: s.rev + 1 }));
  markDirty();
}

export function findTrack(id: string | null): KfTrack | undefined {
  return id ? E.kfTracks.find((t) => t.id === id) : undefined;
}

/**
 * The lanes a color is being recorded into [0.65.0] (kfColorHand), and the value under the hand: what they play until it
 * lets go. Read from the keys instead, a send between two samples of the hand would find the old ones the playhead has
 * just come to, and flash the color that is being replaced.
 */
const underHand = new Map<KfTrack, number>();
export function playUnderHand(lanes: readonly KfTrack[], values: readonly number[]): void {
  underHand.clear();
  lanes.forEach((tr, i) => underHand.set(tr, Math.round(values[i] * 1000) / 1000));
}
export function playKeysAgain(): void { underHand.clear(); }

/** Track output at song time t: sampled keys reshaped by the active MOODS (meters, routing). */
export function trackValueAt(tr: KfTrack, t: number): number {
  const A = E.A;
  if (!A) return 0;
  const held = underHand.size ? underHand.get(tr) : undefined;
  if (held !== undefined) return applyMoods(moodKeyOf(tr), held, useMoods.getState().moods);
  // the same call the export bakes from: keys on the tempo map (or the component's explicit constant), then the moods
  return evaluateScalar(tr, A, useMoods.getState().moods, t, constantForTrack(tr.id));
}

/** The keys alone, without moods (drawing the base curve); a keyless component lane sits at its constant. */
export function trackBaseAt(tr: KfTrack, b: number): number {
  return tr.keys.length ? sampleKeys(tr.keys, b, tr.smooth) : (constantForTrack(tr.id) ?? 0);
}

/** A lane id no lane of this song has. */
export function newTrackId(): string {
  let id = '';
  do id = 'kt' + Math.round(Math.random() * 1e6); while (!id || E.kfTracks.some((t) => t.id === id));
  return id;
}

/** A new, empty lane at the bottom — `group`: at the end of that KEYFRAMES group instead [0.49.0] (the caller checks its LOCK). */
export function addTrack(group?: string): KfTrack {
  pushUndo();
  const i = E.kfTracks.length;
  const id = newTrackId();
  const tr: KfTrack = { id, name: '', addr: '', color: SECCOLORS[i % SECCOLORS.length], smooth: true, keys: [] };
  if (group && E.kfGroups.some((g) => g.id === group)) tr.group = group;
  E.kfTracks.push(tr);
  log('info', 'keyframes', `track ${i + 1} added · name it and give it an OSC address`);
  bumpKeyframes();
  return tr;
}

export function deleteTrack(id: string): string | null {
  const i = E.kfTracks.findIndex((t) => t.id === id);
  if (i < 0) return null;
  // a component of a vector cannot go alone (a vec3 with two lanes is not a parameter); a one-lane float takes its group along
  const verdict = laneDeletion(id);
  if (!verdict.allowed) { log('warn', 'keyframes', verdict.reason || 'this lane belongs to a parameter'); return id; }
  if (refuseLocked([id], 'delete lane')) return id;
  pushUndo();
  E.kfTracks.splice(i, 1);
  dropGroupsOfTrack(id);
  if (E.kfSolo === id) { E.kfSolo = null; E.kfScrollY = 0; }
  bumpKeyframes();
  return E.kfTracks[0] ? E.kfTracks[0].id : null;
}

/**
 * A lane's row height (weight: 1 = normal, 0.4–8). `commit` saves it with the project (the end of
 * a drag, a menu click); without it only the view redraws (while the edge is being dragged).
 * The caller takes the undo snapshot once, before the drag or click.
 */
export function setTrackHeight(tr: KfTrack, weight: number, commit = false): void {
  const w = Math.round(Math.max(KF_LANE_MIN_WEIGHT, Math.min(KF_LANE_MAX_WEIGHT, weight)) * 100) / 100;
  if (Math.abs(w - 1) < 0.01) delete tr.h; else tr.h = w;
  if (commit) bumpKeyframes(); else refreshKeyframes();
}

/** EXPAND: show one lane alone at the full height of the panel (null = every lane). View state only. */
export function setKfSolo(id: string | null): void {
  const next = id && E.kfTracks.some((t) => t.id === id) ? id : null;
  if (next === E.kfSolo) return;
  E.kfSolo = next;
  E.kfScrollY = 0;
  const tr = findTrack(next);
  log('info', 'keyframes', tr ? `showing only ${tr.name.trim() || 'this lane'} — ⤡, Esc or the lane menu brings the others back` : 'showing every lane');
  refreshKeyframes();
}

/** A copy of the lane right under it (keys, eases, colour, height — not its OSC address). Returns the copy. */
export function duplicateLane(tr: KfTrack): KfTrack | null {
  // (the copy sits in the lane's group: a LOCKED group takes no new lane)
  if (refuseLocked([tr], 'duplicate lane')) return null;
  pushUndo();
  const copy = copyOfTrack(tr, newTrackId());
  // right under it, in the KEYFRAMES group it is in [0.49.0] (a vector component's copy is a plain lane in the parameter's group)
  const home = groupOfLane(tr.id);
  if (home) copy.group = home;
  E.kfTracks.splice(E.kfTracks.indexOf(tr) + 1, 0, copy);
  log('info', 'keyframes', `lane duplicated · ${copy.name || 'copy'} · give it an OSC address to route it`);
  bumpKeyframes();
  return copy;
}

/**
 * Move a lane (a vector parameter moves as one) up or down the list — among the lanes, parameters and groups of its own
 * KEYFRAMES group [0.49.0] (the top level for a lane in none): it never leaves its group.
 */
export function moveTrack(id: string, dir: -1 | 1): boolean {
  const next = moveInTree({ lane: id }, dir);
  if (!next || !('order' in next)) return false;   // already at that end: no undo step, no unsaved mark
  pushUndo();
  setLaneOrder(next.order);
  bumpKeyframes();
  return true;
}

/** Put the active song's lanes in this order (ids; a lane the list leaves out keeps its place after them), in place. */
export function setLaneOrder(ids: readonly string[]): void {
  const byId = new Map(E.kfTracks.map((t) => [t.id, t]));
  const seen = new Set<string>();
  const next: KfTrack[] = [];
  for (const id of ids) { const t = byId.get(id); if (t && !seen.has(id)) { seen.add(id); next.push(t); } }
  for (const t of E.kfTracks) if (!seen.has(t.id)) next.push(t);
  E.kfTracks.splice(0, E.kfTracks.length, ...next);
  if (E.songId) songDataFor(E.songId).kfTracks = E.kfTracks;
}

/** Sample the analysis lane every two beats into the track. */
export function bakeFromAnalysis(tr: KfTrack, src: string): void {
  const A = E.A;
  if (!A || refuseLocked([tr], `bake ${src}`)) return;
  pushUndo();
  log('info', 'keyframes', `bake ${src} → ${tr.name}`);
  const raw = rawCurve(src) || A.C.energy;
  const nR = raw.length;
  tr.keys = [];
  for (const { beat } of tempoGridLines(A, 0, totalBeats(), 2)) {
    const v = raw[Math.min(nR - 1, Math.round(beatToSeconds(A, beat) * FPS))];
    tr.keys.push([beat, Math.round(v * 100) / 100]);
  }
  bumpKeyframes();
}

/**
 * A beat on the KEYFRAMES GRID (SNAP on: the tempo map's own line at the GRID division — ½ BEAT until a device picks
 * another, so every 0.23.1 result stands at the default) or only on the keys' 1/1000-beat grid (SNAP off), inside the
 * song. The signature 0.23.1's callers and tests use; engine/kfSnap.ts has the parts.
 */
export function snapKeyBeat(beat: number, snap = true): number {
  const limit = E.A ? totalBeats() : Infinity;
  return snap ? snapToGrid(E.A, beat, kfGridDiv(), limit) : onKeyGrid(beat, limit);
}

/**
 * Where a key put at the playhead lands — F, a parameter's KEY, PASTE, "Duplicate at the playhead": with SNAP the GRID
 * division but never coarser than a beat (kfSnap.insertDiv — a BAR grid must not throw a live F up to two beats
 * early), without it the keys' own 1/1000-beat grid. `div` is the division to snap to: the insert grid unless a caller
 * asks for the full GRID (the PARAMETER dialog's "Key every component here" at a clicked beat).
 */
export function insertBeat(beat: number, snap: boolean, div = insertDiv(kfGridDiv())): number {
  const limit = E.A ? totalBeats() : Infinity;
  return snap ? snapToGrid(E.A, beat, div, limit) : onKeyGrid(beat, limit);
}

/**
 * How near a key must already be for F / KEY to take it instead of adding one: a tenth of a beat without SNAP, and with
 * it never more than half the division (kfSnap.nearWindow) — at 1/16, F on the next line adds a key.
 */
export function insertNear(snap: boolean, div = insertDiv(kfGridDiv())): number {
  return snap ? nearWindow(div) : 0.1;
}

/**
 * F: ONE key at the playhead on the selected track, ON the track's curve (0.5 on an
 * empty track). With SNAP it lands on the GRID, never more than a beat off (insertBeat);
 * an existing key within the near window (insertNear) is selected instead of duplicated.
 * Returns the key.
 */
export function addKeyAtPlayhead(tr: KfTrack | undefined, t: number, snap: boolean): { key: KfPoint; index: number; added: boolean } | null {
  const A = E.A;
  if (!A || !tr) return null;
  const b = insertBeat(secondsToBeat(A, t), snap);
  const win = insertNear(snap);
  const near = tr.keys.findIndex((k) => Math.abs(k[0] - b) < win);
  if (near >= 0) return laneLocked(tr.id) ? null : { key: tr.keys[near], index: near, added: false };
  if (refuseLocked([tr], 'add a key')) return null;
  pushUndo();
  // inside a segment: one key on the curve, the two halves in the shapes that best keep it (splitSegmentOneKey — a linear,
  // stepped or flat segment splits exactly, an eased one within about 0.015 of its rise, a smooth S 0.075 near its ends).
  // Giving the key the segment's own ease made both halves play the WHOLE ease (0.23.0); re-laying it as fitted keys
  // (insertKeyOnCurve) left about 26 keys for one press, closer together than a cut.
  let key = splitSegmentOneKey(tr, b);
  if (!key) {
    // before the first key or after the last it holds that key's value (0.5 on an empty lane), with the lane's mode spelled out
    const v = tr.keys.length ? Math.round(sampleKeys(tr.keys, b, tr.smooth) * 1000) / 1000 : 0.5;
    key = [b, v, modeForNewKey(tr, b)];
    tr.keys.push(key);
    tr.keys.sort((a, c) => a[0] - c[0]);
  }
  bumpKeyframes();
  log('info', 'keyframes', `key @ ${kfTimeLog(b, usePrefs.getState().timeFormat)} · ${(tr.name.trim() || 'track')} = ${key[1].toFixed(2)}`);
  return { key, index: tr.keys.indexOf(key), added: true };
}

/** Remove a set of keys (references) from whichever tracks hold them. */
export function deleteKeys(keys: Iterable<KfPoint>): number {
  const set = new Set(keys);
  if (!set.size) return 0;
  pushUndo();
  let n = 0;
  // (a LOCKED group's lanes keep theirs — a selection never holds them, this is for any other caller)
  const locked = E.kfGroups.some((g) => g.locked);
  for (const tr of E.kfTracks) {
    if (locked && laneLocked(tr.id)) continue;
    const before = tr.keys.length;
    tr.keys = tr.keys.filter((k) => !set.has(k));
    n += before - tr.keys.length;
  }
  if (!n) { discardLastUndo(); return 0; }                          // keys no lane holds any more: nothing deleted, no undo step
  log('info', 'keyframes', `${n} key${n === 1 ? '' : 's'} deleted`);
  bumpKeyframes();
  return n;
}

// ---------- the one multi-lane writer ----------

/** One lane's planned keys: `base` is the keys array the plan was made from (the lane's own, by identity). */
export interface LaneWrite { id: string; base: readonly KfPoint[]; keys: KfPoint[] }

const laneName = (tr: KfTrack) => tr.name.trim() || '(unnamed)';
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/**
 * Write planned keys into lanes as ONE undo step [0.25.0]. Each lane is found by id NOW: one that is gone, or whose keys
 * are no longer the array the plan read (`base`), is skipped and named — the plan is stale there, and writing it would
 * undo whatever changed it. A lane whose new keys play the same is left alone; with nothing left no step is taken.
 * Otherwise edit()'s rules: the step is pushed and known by identity (none when no snapshot could be taken — the step
 * under it is someone else's), the lanes are assigned, and a throw rolls back this step only; then bumpKeyframes and
 * one log line (`opts.log`, else the label). It never touches the selection: callers that select their result call
 * drawKf.selectWrittenKeys, the others pruneKfSelection. Returns how many lanes it wrote and the names it skipped.
 */
export function writeLanes(label: string, writes: readonly LaneWrite[], opts: { log?: string } = {}): { changed: number; skipped: string[] } {
  const byId = new Map<string, KfTrack>(E.kfTracks.map((t) => [t.id, t]));
  const todo: { tr: KfTrack; keys: KfPoint[] }[] = [];
  const skipped: string[] = [];
  const locked: KfTrack[] = [];
  const anyLock = E.kfGroups.some((g) => g.locked);
  for (const w of writes) {
    const tr = byId.get(w.id);
    if (!tr || tr.keys !== w.base) { skipped.push(tr ? laneName(tr) : w.id); continue; }
    if (playsSame(tr.keys, w.keys, tr.smooth !== false)) continue;
    // a LOCKED group's lane is never written [0.49.0]: the rest of the plan still is, and the LOG names what was left
    if (anyLock && laneLocked(tr.id)) { locked.push(tr); continue; }
    todo.push({ tr, keys: w.keys });
  }
  if (skipped.length) log('warn', 'keyframes', `${plural(skipped.length, 'lane')} changed since the plan — nothing written there: ${skipped.join(', ')}`);
  if (locked.length) refuseLocked(locked, label);
  if (!todo.length) return { changed: 0, skipped };
  const below = undoTop();
  pushUndo({ label });
  const step = undoTop() !== below ? undoTop() : null;
  try {
    for (const { tr, keys } of todo) tr.keys = keys;
  } catch (err) {
    // the song as the step found it (restored only where the write got to), the step given back with its holds
    if (step) rollbackLastUndo(step);
    refreshKeyframes();
    const e = err as { message?: string; stack?: string } | undefined;
    log('error', 'keyframes', `${label} failed — ${e?.message ?? String(err)}`, e?.stack);
    return { changed: 0, skipped };
  }
  bumpKeyframes();
  log('info', 'keyframes', `${opts.log ?? label}${locked.length ? ` — ${plural(locked.length, 'LOCKED lane')} left as ${locked.length === 1 ? 'it was' : 'they were'}` : ''}`);
  return { changed: todo.length, skipped };
}

/** A lane as the span kernel reads it: its keys, its default mode, and the constant a keyless component plays (else 0). */
export function spanLaneOf(tr: KfTrack): SpanLane {
  return { keys: tr.keys, smooth: tr.smooth !== false, constant: constantForTrack(tr.id) ?? 0 };
}

/** The song's end on the keys' 1/1000 grid: nothing is written past it. */
export function songEnd(): number {
  return songEndBeat(totalBeats());
}

/** The lanes KEYFRAMES draws: its track rows and the lanes of a collapsed parameter (drawn overlaid in its header). */
function drawnLaneIds(): Set<string> {
  const ids = new Set<string>();
  for (const row of kfRows()) {
    if (row.kind === 'track') ids.add(row.track.id);
    // (a collapsed parameter's lanes are drawn overlaid; a folded KEYFRAMES group's are not drawn [0.49.0])
    else if (row.kind === 'group' && row.collapsed) for (const t of row.tracks) ids.add(t.id);
  }
  return ids;
}

/**
 * The lanes a KEYFRAMES range acts on [0.25.0]: the track rows, every lane of a collapsed parameter (it is drawn overlaid
 * inside the range), and every lane of a LINKed parameter one of whose lanes is among them — even one EXPAND hides: a
 * vector is never split. In the song's lane order. To act on one lane alone, EXPAND it (and switch its LINK off).
 */
export function visibleRangeLanes(): KfTrack[] {
  const all = linkedLaneIds(drawnLaneIds());
  return E.kfTracks.filter((t) => all.has(t.id));
}

/** The range's lanes as units: a LINKed parameter's lanes (among `lanes`) are one — they share their edges — and any other lane is its own. */
export function rangeUnits(lanes: readonly KfTrack[]): KfTrack[][] {
  const out: KfTrack[][] = [];
  const byGroup = new Map<string, KfTrack[]>();
  for (const tr of lanes) {
    const g = linkedUnit(tr);
    if (g) {
      let u = byGroup.get(g);
      if (!u) { u = []; byGroup.set(g, u); out.push(u); }
      u.push(tr);
    } else out.push([tr]);
  }
  return out;
}

/** The unit id of each lane: its LINKed parameter's id, else its own. */
function unitIds(lanes: readonly KfTrack[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const tr of lanes) out.set(tr.id, linkedUnit(tr) ?? tr.id);
  return out;
}

/** The LINKed parameter a lane is a component of (its group's id), else null. */
function linkedUnit(tr: KfTrack): string | null {
  const own = ownerOfTrack(tr.id);
  return own?.group.linkKeyEdits && own.group.components.length > 1 ? own.group.id : null;
}

/**
 * What span writes did, summed for a log line (`kept`: edges on an ease the lane kept whole — SpanWrite.kept; `cutError`:
 * the worst a kept edge's cut re-drew inside the written content — SpanWrite.cutError, reported as the clip's own
 * re-draw is; `held`: the lanes an ease they keep whole holds the stretch of, left as they were — SpanWrite.easeHolds,
 * with the REPEAT copy it was in).
 */
interface SpanSum { keys: number; lanes: number; redrawn: number; edgeError: number; dropped: number; kept: number; cutError: number; held: Held[] }
/** A lane left as it was because an ease it keeps whole holds the stretch (SpanWrite.easeHolds): its name, and the REPEAT copy (1-based) where it was one. */
type Held = { name: string; copy?: number };
const noSum = (): SpanSum => ({ keys: 0, lanes: 0, redrawn: 0, edgeError: 0, dropped: 0, kept: 0, cutError: 0, held: [] });

/**
 * One destination lane's keys for a span write: `lane` the lane as the plan reads it (else its own now), `from` / `to`
 * the stretch it is written over when it has one of its own (a key clip's lane: its own extent, placed), else the
 * plan's. `bare`: a LINKed component with nothing of the clip here, written beside a sibling that has — no keys, no
 * stretch of its own: it takes the unit's shared edges (its values there, a head and a tail — the head the value
 * LEAVING the edge where the lane jumps on it: bareKeys) and widens none of them.
 */
interface SpanItem { tr: KfTrack; keys: readonly KfPoint[]; lane?: SpanLane; from?: number; to?: number; bare?: boolean }

/**
 * The span writes of `items` (keys per destination lane) over [from, to] — or each item's own stretch: a LINKed
 * parameter's lanes on the edges they share (unionEdges over the union of their stretches, a `bare` lane's none, so a
 * vector's edge keys share beats), every other lane on its own. Only lanes that play differently are planned.
 */
function planSpanWrites(items: readonly SpanItem[], from: number, to: number, end: number): { writes: LaneWrite[]; sum: SpanSum; written: Map<string, KfPoint[]> } {
  const byId = new Map(items.map((i) => [i.tr.id, i]));
  const writes: LaneWrite[] = [];
  const written = new Map<string, KfPoint[]>();
  const sum = noSum();
  const laneOf = (tr: KfTrack) => byId.get(tr.id)!.lane ?? spanLaneOf(tr);
  const spanOf = (tr: KfTrack): { from: number; to: number } => { const i = byId.get(tr.id)!; return { from: i.from ?? from, to: i.to ?? to }; };
  for (const unit of rangeUnits(items.map((i) => i.tr))) {
    const ss = unit.filter((tr) => !byId.get(tr.id)!.bare).map(spanOf);
    if (!ss.length) continue;                                       // (bare lanes go in only beside a sibling written)
    let edges: { from: number; to: number } | undefined;
    if (unit.length > 1) edges = unionEdges(unit.map(laneOf), Math.min(...ss.map((s) => s.from)), Math.max(...ss.map((s) => s.to)), end);
    for (const tr of unit) {
      const lane = laneOf(tr), item = byId.get(tr.id)!;
      const s = item.bare ? edges! : spanOf(tr);
      const w = writeSpan(lane, item.bare ? bareKeys(lane, s, end) : item.keys, s.from, s.to, end, edges ? { edges } : undefined);
      sum.dropped += w.dropped;
      // (a held stretch's edges are the held note's, not kept edges: the moves count them the same way)
      if (!w.easeHolds) sum.kept += w.kept ?? 0;
      if (w.easeHolds) sum.held.push({ name: laneName(tr) });
      if (!w.changed) continue;
      // (a bare lane's key on its edge is its own value there, not a key of the clip: none counts as written)
      const mine = item.bare ? [] : w.written;
      writes.push({ id: tr.id, base: tr.keys, keys: w.keys });
      written.set(tr.id, mine);
      sum.keys += mine.length; sum.lanes++; sum.redrawn += w.redrawn; sum.edgeError = Math.max(sum.edgeError, w.edgeError);
      sum.cutError = Math.max(sum.cutError, w.cutError ?? 0);
    }
  }
  return { writes, sum, written };
}

/**
 * A bare lane's incoming keys over the unit's shared `edges` [0.25.0 review]: none where the lane plays on through the
 * edge; where it jumps there (a REPEAT seam's cut, copy n's value then the lane's own; a STEPPED key) the value LEAVING
 * it, on the edge the write takes — so the write keeps the jump (the head arriving, this key leaving) and plays the
 * lane's own value from there. With none, the head took the value arriving and ramped from it: a component with no key
 * in copy n+1 went on from copy n's value across that copy.
 */
function bareKeys(lane: SpanLane, edges: { from: number; to: number }, end: number): KfPoint[] {
  const F = widenedEdges(lane, edges.from, edges.to, end).from;
  const v = laneLeaving(lane, F);
  return v === laneArriving(lane, F) ? [] : [[F, v, 'linear']];
}

/**
 * The fills of [from, to] on `lanes` (CLEAR, CUT, a MOVE's source): each lane on its OWN edges [0.25.0 review] — a
 * fill narrows inside its own edge units, and a LINKed sibling's cut unit never moves it (shared, it started a component
 * on the sibling's arriving key, before its own jump, and held the section before).
 */
function planFills(lanes: readonly KfTrack[], from: number, to: number, fill: 'line' | 'hold', laneOf: (tr: KfTrack) => SpanLane = spanLaneOf): { tr: KfTrack; w: SpanWrite }[] {
  const end = songEnd();
  const out: { tr: KfTrack; w: SpanWrite }[] = [];
  for (const unit of rangeUnits(lanes)) for (const tr of unit) out.push({ tr, w: fillSpan(laneOf(tr), from, to, fill, end) });
  return out;
}

/** An error bound for the LOG, rounded UP to two digits: 2.74e-3 → '2.8e-3'. */
function boundText(err: number): string {
  let e = Math.floor(Math.log10(err));
  let m = Math.ceil((err / 10 ** e) * 10 - 1e-9) / 10;
  if (m >= 10) { m /= 10; e++; }
  return `${m.toFixed(1)}e${e}`;
}

/** '1 eased edge kept as the lane plays it — …': the edges a span write or fill left on an ease it could not re-draw (SpanWrite.kept). */
export function keptText(kept: number): string {
  return `${plural(kept, 'eased edge')} kept as the lane plays it — too steep to re-draw within 1e-4, the edge moves onto that ease's own key`;
}
/** keptText in brackets, for a fill's log line (or nothing). */
function keptNote(kept: number): string {
  return kept ? ` (${keptText(kept)})` : '';
}

/**
 * ' — an ease holds the whole of bars 13–14 on L — left as it was' (or nothing): the lanes a span write or fill left as
 * they were because an ease they keep whole holds the stretch (SpanWrite.easeHolds), each with where — `label`, or copy
 * n of it [0.25.0 final review: the LOG said the range already played the clip, or nothing].
 */
function heldNote(label: string, held: readonly Held[]): string {
  if (!held.length) return '';
  const by = new Map<string, string[]>();
  for (const h of held) {
    const where = h.copy ? `copy ${h.copy} of ${label}` : label;
    const names = by.get(where) ?? [];
    if (!names.includes(h.name)) names.push(h.name);
    by.set(where, names);
  }
  return ` — an ease holds the whole of ${[...by].map(([where, names]) => `${where} on ${names.join(', ')}`).join('; ')} — left as it was`;
}

/** The lanes of a plan's fills an ease holds the whole of (SpanWrite.easeHolds). */
function heldFills(plans: readonly { tr: KfTrack; w: SpanWrite }[]): Held[] {
  return plans.filter((p) => p.w.easeHolds).map((p) => ({ name: laneName(p.tr) }));
}

/**
 * ' · eases cut at the clip's edges re-drawn within 2.8e-3' (or nothing): readSpan's / cutRun's measured miss inside the
 * copied content, where it is over the REDRAW_TOL a re-draw keeps [0.25.0 review: a slice under 0.1 beat is ONE segment,
 * and a steep one missed by up to 2.8e-3 with nothing said]. Within it, the clip plays as its source did.
 */
function clipNote(err: number): string {
  return err > REDRAW_TOL ? ` · eases cut at the clip's edges re-drawn within ${boundText(err)}` : '';
}

/** '(2 edges re-drawn within 1e-4)', ' · 3 keys past the end left out' — the tail of a span write's log line. */
function spanNotes(sum: SpanSum): string {
  const notes: string[] = [];
  if (sum.redrawn) notes.push(`${plural(sum.redrawn, 'edge')} re-drawn within 1e-4`);
  if (sum.kept) notes.push(keptText(sum.kept));
  if (sum.dropped) notes.push(`${plural(sum.dropped, 'key')} left out — past the span or the song's end, or a third on one beat`);
  return notes.length ? ` (${notes.join(' · ')})` : '';
}

/** The lanes written while EXPAND (or a view) hides them, named for the log: a LINKed vector is written whole. */
function hiddenNote(ids: Iterable<string>): string {
  const drawn = drawnLaneIds();
  const hidden = [...ids].filter((id) => !drawn.has(id)).map((id) => findTrack(id)).filter((t): t is KfTrack => !!t).map(laneName);
  return hidden.length ? ` — also written, hidden: ${hidden.join(', ')} (LINK keeps a vector whole)` : '';
}

// ---------- clipboard: selected keys (or a whole track) pasted at the playhead, or a KEYFRAMES range ----------

/** A copied key: its lane, beat, value, spelled mode, and its index in the lane it came from (runs are found by it). */
interface KeyClipItem { trId: string; b: number; v: number; mode?: string; at: number }

interface KeyClip {
  kind: 'keys';
  keys: KeyClipItem[];
  origin: number;
  tracks: number;
  /**
   * the lanes the keys came from, in their order in the list they were copied from — a paste into another song finds
   * them by name — each with its own EXTENT: its musical span, an edge moved onto its copied edge key where the unit
   * key the span reads was not copied (so every copied key is inside, even one a cut unit outside the clip's frame). A
   * lane's copied keys may start later or end sooner than the clip's, and a paste into a range writes each lane over
   * its own extent, placed by the frame's one offset (nothing of a lane is replaced where none of its keys were)
   */
  lanes: { id: string; name: string; from: number; to: number }[];
  /**
   * the clip's FRAME — the copied keys' musical span (span.musicalSpan over every lane, §1.8: a cut at an edge read as
   * its unit key, so a copy starting on a bar or section edge keeps whole bars on it) — and how far it starts into its
   * home section (SAME PLACE). The frame places the clip, is its length and REPEAT's period and bar phasing.
   */
  from: number;
  to: number;
  offset: number;
}

interface RangeClip {
  kind: 'range';
  from: number;
  to: number;
  label: string;
  /** how far the range starts into its home section (the snapped section holding `from`): SAME PLACE in another */
  offset: number;
  /** every range lane, `clip` null for one with no keys there */
  lanes: { id: string; name: string; unit: string; clip: SpanClip | null }[];
}

type KfClip = KeyClip | RangeClip;
let clip: KfClip | null = null;

/** The home section of beat `b` (the snapped section holding it) and how far `b` is into it; 0 with no analysis or in the pickup. */
function sameOffset(b: number, snap: boolean): number {
  const A = E.A;
  const home = A ? sectionSpanAt(sectionSpans(A, snap), b) : null;
  return home ? r3(b - home.from) : 0;
}

/**
 * Copy keys (references from the editor's selection); with none, the whole `fallbackTrack`. Keys remember their track,
 * so a multi-track selection pastes back onto the same tracks (or, in another song, the lanes of the same names); a
 * single-track copy pastes onto the selected track. Each key keeps its index in its lane (Ctrl-V pastes a run of
 * neighbours as one) and the clip its musical span — a cut at an edge standing for its key on the insert grid with
 * `snap` — and how far that span starts into its section, for a paste into a range.
 */
export function copyKeys(keys: Iterable<KfPoint>, fallbackTrack?: KfTrack, snap = false): number {
  // where each key sits: its lane, the lane's place in the list, the key's place in the lane
  const where = new Map<KfPoint, { tr: KfTrack; ln: number; at: number }>();
  E.kfTracks.forEach((tr, ln) => tr.keys.forEach((k, at) => { if (!where.has(k)) where.set(k, { tr, ln, at }); }));
  const items: (KeyClipItem & { ln: number; name: string })[] = [];
  const laneOf = new Map<string, KfTrack>();
  for (const k of keys) {
    const w = where.get(k);
    if (!w) continue;
    items.push({ trId: w.tr.id, b: k[0], v: k[1], mode: segmentModeString(k, w.tr.smooth), ln: w.ln, at: w.at, name: w.tr.name });
    laneOf.set(w.tr.id, w.tr);
  }
  if (!items.length && fallbackTrack) {
    fallbackTrack.keys.forEach((k, at) => items.push({ trId: fallbackTrack.id, b: k[0], v: k[1], mode: segmentModeString(k, fallbackTrack.smooth), ln: 0, at, name: fallbackTrack.name }));
    laneOf.set(fallbackTrack.id, fallbackTrack);
  }
  if (!items.length) { log('warn', 'keyframes', 'nothing to copy — select keys (shift-drag) or a track'); return 0; }
  // in beat order — on one beat in the lanes' order, and a cut in its own (arriving, then leaving), whatever order the keys were picked in
  items.sort((a, b) => a.b - b.b || a.ln - b.ln || a.at - b.at);
  const lanes = new Map<string, { id: string; name: string; ln: number }>();
  for (const i of items) if (!lanes.has(i.trId)) lanes.set(i.trId, { id: i.trId, name: i.name, ln: i.ln });
  // the musical span: per lane its first and last copied key, a cut at an edge read as the key on the insert grid — the
  // clip's FRAME (over every lane) and each lane's own EXTENT
  const range = new Map<string, { i0: number; i1: number }>();
  const copiedAt = new Map<string, Set<number>>();                  // each lane's copied beats
  for (const i of items) {
    const r = range.get(i.trId);
    if (!r) range.set(i.trId, { i0: i.at, i1: i.at }); else { r.i0 = Math.min(r.i0, i.at); r.i1 = Math.max(r.i1, i.at); }
    let bs = copiedAt.get(i.trId);
    if (!bs) copiedAt.set(i.trId, (bs = new Set()));
    bs.add(i.b);
  }
  const onGrid = snap ? (b: number) => insertBeat(b, true) === b : undefined;
  // a lane's EXTENT is its musical span widened over what was copied: an edge stands for the unit key musicalSpan reads
  // it as only when that key was copied, or lies outside the copied keys (SNAP's grid key before the first, after the
  // last — it drops none of them); else it is the copied edge key's own beat. (Read as a unit key nobody copied — the
  // cut's leaving key after its copied arriving one — the edge sat past the copied key, clipOfKeys dropped it, and the
  // lane was written from the edge with a ramp nobody copied up to its first key left.) A cut whose keys were BOTH
  // copied enters by its unit key, as a range's edge does (§1.2: the outer key's value is the music outside).
  const own = new Map<string, { from: number; to: number }>();
  for (const [id, r] of range) {
    const ks = laneOf.get(id)!.keys, bs = copiedAt.get(id)!;
    const first = ks[r.i0][0], last = ks[r.i1][0];
    const m = musicalSpan([{ keys: ks, ...r }], onGrid) ?? { from: first, to: last };
    own.set(id, { from: m.from > first && !bs.has(m.from) ? first : m.from, to: m.to < last && !bs.has(m.to) ? last : m.to });
  }
  // the FRAME is the musical span over every lane (§1.8, the union of the lanes' musical spans), NOT of their extents: a
  // copied arriving key a cut unit before a bar or section edge leaves the clip on that edge, whole bars long — its
  // home section, SAME PLACE offset, length and REPEAT phasing those of the music copied (framed on the key, a paste
  // into the whole section was refused as starting a section's length in, and REPEAT drifted 0.001 a copy)
  const span = musicalSpan([...range].map(([id, r]) => ({ keys: laneOf.get(id)!.keys, ...r })), onGrid)
    ?? { from: items[0].b, to: items[items.length - 1].b };
  clip = {
    kind: 'keys', keys: items.map(({ trId, b, v, mode, at }) => ({ trId, b, v, mode, at })), origin: items[0].b, tracks: lanes.size,
    lanes: [...lanes.values()].sort((a, b) => a.ln - b.ln).map(({ id, name }) => ({ id, name, ...(own.get(id) ?? span) })),
    from: span.from, to: span.to, offset: sameOffset(span.from, snap),
  };
  log('info', 'keyframes', `${items.length} key${items.length === 1 ? '' : 's'} copied${clip.tracks > 1 ? ` from ${clip.tracks} tracks` : ''} · Ctrl-V pastes at the playhead`);
  refreshKeyframes();                                               // (a copy changes nothing in the project)
  return items.length;
}

const rangeKeys = (c: RangeClip) => c.lanes.reduce((n, l) => n + (l.clip ? l.clip.keys.length : 0), 0);
const rangeLanes = (c: RangeClip) => c.lanes.filter((l) => l.clip).length;

/** Anything to paste: copied keys, or a range clip with keys on at least one lane. */
export function hasClipKeys(): boolean {
  return clip != null && (clip.kind === 'keys' ? clip.keys.length > 0 : rangeLanes(clip) > 0);
}
/** The clipboard's keys and lanes (a range clip: its keys and the lanes that hold some) — the shape the Edit menu and the footer read. */
export function clipInfo(): { keys: number; tracks: number } | null {
  if (!clip) return null;
  return clip.kind === 'keys' ? { keys: clip.keys.length, tracks: clip.tracks } : { keys: rangeKeys(clip), tracks: rangeLanes(clip) };
}
export function hasRangeClip(): boolean { return clip?.kind === 'range' && rangeLanes(clip) > 0; }
/** A range clip's lanes with keys, its keys, its length in beats and the range it was copied from; null for copied keys. */
export function rangeClipInfo(): { lanes: number; keys: number; len: number; label: string } | null {
  return clip?.kind === 'range' ? { lanes: rangeLanes(clip), keys: rangeKeys(clip), len: clip.to - clip.from, label: clip.label } : null;
}

/**
 * Where each lane of a multi-lane clip goes: among `candidates` (this song's lanes, or a range's), the lane of the same
 * id (the song it was copied from), else the lane of the same name (trimmed, exact — lane ids are random per song, so in
 * any other song the name is what says which lane is which), else — for ONE source lane only, the first unmatched in
 * the clip's lane order — `target`, when it is a candidate. Each lane here takes at most one source lane: keys of
 * different lanes stacked on one lane made cuts between their values, a sawtooth that was neither. Returns the lanes
 * placed, the source lane that went onto `target` and the source lanes that found none.
 */
function clipDestinations<L extends { id: string; name: string }>(clipLanes: readonly L[], target: KfTrack | undefined, candidates: readonly KfTrack[] = E.kfTracks): { dest: Map<string, KfTrack>; onTarget: L | null; left: L[] } {
  const dest = new Map<string, KfTrack>();
  const taken = new Set<KfTrack>();
  const byId = new Map<string, KfTrack>(candidates.map((t) => [t.id, t]));
  for (const l of clipLanes) { const t = byId.get(l.id); if (t && !taken.has(t)) { dest.set(l.id, t); taken.add(t); } }
  const left: L[] = [];
  for (const l of clipLanes) {
    if (dest.has(l.id)) continue;
    const name = l.name.trim();
    const t = name ? candidates.find((x) => !taken.has(x) && x.name.trim() === name) : undefined;
    if (t) { dest.set(l.id, t); taken.add(t); } else left.push(l);
  }
  let onTarget: L | null = null;
  if (left.length && target && !taken.has(target) && candidates.includes(target)) { onTarget = left.shift()!; dest.set(onTarget.id, target); taken.add(target); }
  return { dest, onTarget, left };
}

/**
 * The clipboard as span clips per lane, with the clip's FRAME (from, to, offset) — a range clip as it is (every lane
 * over the range), copied keys each lane cut to its OWN extent (clipOfKeys): its first copied key starts its clip and
 * its last ends it, as SpanClip promises, even a cut unit outside the frame. (Cut to the clip's whole span, a lane
 * whose copied keys start later was written from the clip's start, and its own keys there went for a ramp to its first
 * copied key that nobody copied.) A lane whose extent is under MIN_SPAN_BEATS — one key, or one cut — has nothing a
 * span write of its own can take: it is `short`, its clip its copied keys (those clipOfKeys keeps over the frame and its
 * extent) from its first to its last. A paste writes it only beside a LINKed sibling it writes, over their shared edges
 * (a vector is never split); else it is left out and named.
 */
function clipSources(): { label: string; from: number; to: number; offset: number; lanes: { id: string; name: string; clip: SpanClip }[]; short: { id: string; name: string; clip: SpanClip | null }[] } | null {
  const c = clip;
  if (!c) return null;
  if (c.kind === 'range') {
    return { label: c.label, from: c.from, to: c.to, offset: c.offset, lanes: c.lanes.filter((l): l is typeof l & { clip: SpanClip } => !!l.clip).map(({ id, name, clip: sc }) => ({ id, name, clip: sc })), short: [] };
  }
  const lanes: { id: string; name: string; clip: SpanClip }[] = [];
  const short: { id: string; name: string; clip: SpanClip | null }[] = [];
  for (const l of c.lanes) {
    const ks = c.keys.filter((k) => k.trId === l.id).map((k): KfPoint => (k.mode ? [k.b, k.v, k.mode] : [k.b, k.v]));
    if (!(l.to - l.from >= MIN_SPAN_BEATS - 1e-9)) {
      // (its extent may read inverted — a cut whose two keys were both copied reads from its leaving to its arriving key)
      const kept = clipOfKeys(ks, Math.min(c.from, l.from), Math.max(c.to, l.to))?.keys ?? [];
      short.push({ id: l.id, name: l.name, clip: kept.length ? { from: kept[0][0], to: kept[kept.length - 1][0], keys: kept, edgeError: 0 } : null });
      continue;
    }
    const sc = clipOfKeys(ks, l.from, l.to);
    if (sc) lanes.push({ id: l.id, name: l.name, clip: sc });
  }
  return { label: plural(c.keys.length, 'copied key'), from: c.from, to: c.to, offset: c.offset, lanes, short };
}

/**
 * The lanes with no span write of their own here (a `short` lane from clipSources — one key, or one cut — or one whose
 * part starts at the range's end or the next copy's start) that a write takes in: those whose LINKed parameter has a
 * sibling among `written` — the lanes with a span write of their own. A LINKed unit is written together: each goes in
 * with its keys here, or none (`bare`, its values on the shared edges). The others are left out.
 */
function joinLinked<T extends { tr: KfTrack }>(rest: readonly T[], written: readonly { tr: KfTrack }[]): T[] {
  const units = new Set<string>();
  for (const w of written) { const u = linkedUnit(w.tr); if (u) units.add(u); }
  return rest.filter((s) => { const u = linkedUnit(s.tr); return !!u && units.has(u); });
}

/** ' — Y: its copied keys fall past bars 13–15's end — it takes only the vector's shared edges, …' (or nothing). */
function bareNote(names: readonly string[], label: string): string {
  if (!names.length) return '';
  const one = names.length === 1;
  return ` — ${names.map((n) => n.trim() || '(unnamed)').join(', ')}: ${one ? 'its' : 'their'} copied keys fall past ${label}'s end — ${one ? 'it takes' : 'they take'} only the vector's shared edges, at ${one ? 'its' : 'their'} own values there (LINK keeps a vector whole)`;
}

/** ' — 1 lane of the clip found no lane to go to here: X (left out …)' (or nothing). */
function leftNote(left: readonly { name: string }[]): string {
  if (!left.length) return '';
  const n = left.length;
  return ` — ${plural(n, 'lane')} of the clip found no lane to go to here: ${left.map((l) => l.name.trim() || '(unnamed)').join(', ')} (left out: a lane of the same name takes it; EXPAND shows one lane — ⤡ brings the others back)`;
}

/**
 * Placed keys that land before beat 0 — a copied arriving key a cut unit before a frame placed on the song's start —
 * put ON 0 [0.25.0 review]: the last of them there as the lane's head, so the lane starts on the copied value (writeSpan
 * left it out, as past the span, and the lane held the next copied key's value from 0). `moved`: how many.
 */
function onSongStart(ks: KfPoint[]): { keys: KfPoint[]; moved: number } {
  let i = 0;
  while (i < ks.length && ks[i][0] < 0) i++;
  if (!i) return { keys: ks, moved: 0 };
  const k = ks[i - 1];
  return { keys: [k.length > 2 && k[2] !== undefined ? [0, k[1], k[2]] : [0, k[1]], ...ks.slice(i)], moved: i };
}

/** ' — S: its copied key before beat 0 goes on 0, the lane starting on its value' (or nothing). */
function startNote(names: readonly string[]): string {
  if (!names.length) return '';
  const one = names.length === 1;
  return ` — ${names.map((n) => n.trim() || '(unnamed)').join(', ')}: ${one ? 'its' : 'their'} copied key before beat 0 goes on 0, the lane starting on its value`;
}

/** ' — HUE: its copied keys span less than 0.02 beat (one key, or one cut) — left out (…)' (or nothing). */
function shortNote(short: readonly { name: string }[]): string {
  if (!short.length) return '';
  const one = short.length === 1;
  return ` — ${short.map((l) => l.name.trim() || '(unnamed)').join(', ')}: ${one ? 'its' : 'their'} copied keys span less than ${MIN_SPAN_BEATS} beat (one key, or one cut) — left out, a span write needs more (Esc lets go of the range, then Ctrl-V pastes at the playhead)`;
}

/** '16 beats', '0.5 beat', '1 beat'. */
function beatsText(x: number): string {
  const b = r3(x);
  return `${b} beat${b > 1 ? 's' : ''}`;
}

/** A range as the operations take it: its beats, its label ('CHORUS 2'), and whether it is a whole section (SAME PLACE applies). */
export type RangeSpan = { from: number; to: number; label: string; section: boolean };

/**
 * COPY a range [0.25.0]: every range lane read with readSpan — cut units kept whole at the edges, crossing segments
 * sliced — into a range clip that replaces the clipboard. No undo step (nothing in the song changes). Returns how many
 * lanes had keys there; with none, the clipboard stays as it was.
 */
export function copyRange(span: RangeSpan, lanes: readonly KfTrack[], snap: boolean): number {
  const units = unitIds(lanes);
  const out: RangeClip['lanes'] = [];
  const empty: string[] = [];
  let keys = 0, err = 0;
  for (const tr of lanes) {
    const sc = readSpan(spanLaneOf(tr), span.from, span.to);
    if (sc) { keys += sc.keys.length; err = Math.max(err, sc.edgeError); } else empty.push(laneName(tr));
    out.push({ id: tr.id, name: tr.name, unit: units.get(tr.id) ?? tr.id, clip: sc });
  }
  const n = out.length - empty.length;
  if (!n) { log('warn', 'keyframes', `nothing to copy in ${span.label} — ${lanes.length ? 'no lane has keys there' : 'no lane is shown'}`); return 0; }
  const F = r3(span.from);
  clip = { kind: 'range', from: F, to: r3(span.to), label: span.label, offset: sameOffset(F, snap), lanes: out };
  const none = empty.length ? ` (${empty.join(', ')} ${empty.length === 1 ? 'has' : 'have'} no keys — left out of the clip)` : '';
  log('info', 'keyframes', `range copied · ${span.label} · ${plural(n, 'lane')} · ${plural(keys, 'key')}${clipNote(err)}${none}`);
  refreshKeyframes();                                               // (a copy changes nothing in the project)
  return n;
}

/**
 * Bar-phased starts for copies of length `P` from `at` [0.25.0]: with SNAP, a body of whole bars that starts on a drawn
 * downbeat puts copy n on the downbeat n·P/4 bars on — across a Beat-1 anchor still on the bar. Undefined otherwise.
 */
function barStarts(at: number, until: number, P: number, snap: boolean): number[] | undefined {
  const A = E.A;
  const bars = P / 4;
  if (!snap || !A || !(bars >= 1) || Math.abs(bars - Math.round(bars)) > 1e-9) return undefined;
  const db = downbeatsIn(A, at, until);
  if (db[0] !== at) return undefined;
  const step = Math.round(bars);
  return db.filter((_, i) => i % step === 0);
}

/**
 * REPEAT TO FILL of a key clip whose lanes' copied keys span less than the clip [0.25.0]: the copies start where the
 * clip's frame does (`starts`, else every `len` from `at`), and a lane's copy n is written over ITS OWN part of copy n
 * — its extent placed by copy n's offset, cut where the CLIP's copy n+1 starts (tileClip's seam: every lane leaves copy
 * n by one beat, even where bar-phased copies overlap; copy n+1, written after it, takes a copied arriving key a cut
 * unit before that) or at the range's end — one copy after another, on the lanes as the earlier copies left them. So
 * a lane's own keys between its copies stay (tiled whole and written in one go, its copies were joined by ramps over
 * them). A lane with less than MIN_SPAN_BEATS of its part left, or a `short` one (one key, or one cut), has no write of
 * its own in a copy. A LINKed parameter is written together, copy by copy: when any of its lanes writes in copy n,
 * every other goes in too over their shared edges — with its keys in copy n (down to one), or with none (`bare`, its
 * values on the edges); a lane of no parameter is left out of that copy. The keys counted written are those the lanes
 * still hold at the end; `bare` names the lanes that went in only bare, never with a key; `onZero` those whose copied
 * key before beat 0 went on 0 (onSongStart); `clipError` the worst a copy's cut re-drew inside the content (cutRun).
 */
function planCopies(placed: readonly { l: { name: string; clip: SpanClip }; tr: KfTrack; short?: boolean }[], from: number, len: number, at: number, copies: number, starts: readonly number[] | undefined, stop: number, end: number): { writes: LaneWrite[]; sum: SpanSum; written: Map<string, KfPoint[]>; bare: string[]; onZero: string[]; clipError: number } {
  const firsts = Array.from({ length: copies }, (_, c) => r3(starts ? starts[c] : at + c * len));
  const working = new Map<string, KfPoint[]>(placed.map(({ tr }) => [tr.id, tr.keys]));
  const laneNow = (tr: KfTrack): SpanLane => ({ ...spanLaneOf(tr), keys: working.get(tr.id)! });
  const wrote = new Map<string, KfPoint[]>();
  const keyed = new Set<string>(), bare = new Set<string>();       // lanes that went in with keys / bare
  const onZero = new Set<string>();                                   // lanes whose copied key before beat 0 went on 0
  const sum = noSum();
  let clipError = 0;
  for (let c = 0; c < copies; c++) {
    const own: SpanItem[] = [], rest: SpanItem[] = [];
    for (const { l, tr, short: one } of placed) {
      const d = r3(l.clip.from - r3(from));
      const s = r3(firsts[c] + d);
      const whole = r3(s + (l.clip.to - l.clip.from));
      // a lane whose extent ends on the clip's end, where the next copy starts a cut unit or more after this copy's
      // whole end (bar-phased starts across a bar longer than the clip, a Beat-1 anchor): its part runs to that start
      // and its last value is held flat there — tileClip's seam — so copy c + 1, written next over [that start, …],
      // replaces every key on its F' and cuts in key on key ([72, 0.1], [72.5, 0.1], [72.5, 0.2]) [0.26.0: the gap was
      // left to the lane's OLD keys — DIM played 0.3 across it while the one-lane path held 0.1]. A lane whose extent
      // ends before the clip's end keeps its own keys between its copies, as ever
      const hold = c + 1 < copies && Math.abs(r3(l.clip.to - l.clip.from) + d - r3(len)) < 1e-9 && firsts[c + 1] - whole >= MIN_SPAN_BEATS - 1e-9;
      const upTo = hold ? Math.min(firsts[c + 1], stop) : Math.min(whole, c + 1 < copies ? firsts[c + 1] : Infinity, stop);
      // its keys in this copy: the part from s cut at upTo — down to one (a short lane's, or at the seam), or none
      let ks = upTo >= s - 1e-9 ? placeClip(l.clip, s) : [];
      const z = onSongStart(ks);
      if (z.moved) { ks = z.keys; onZero.add(l.name); }
      if (ks.length && whole > upTo + 1e-9) { const cut = cutRun(ks, upTo); ks = cut.keys; clipError = Math.max(clipError, cut.edgeError); }
      if (hold && ks.length) {
        const last = ks[ks.length - 1];
        if (last[2] === undefined) last[2] = 'linear';                // no longer the last key: it says how it leaves
        ks.push([upTo, last[1], 'linear']);
      }
      if (!one && upTo - s >= MIN_SPAN_BEATS - 1e-9 && ks.length) own.push({ tr, keys: ks, lane: laneNow(tr), from: s, to: upTo });
      else rest.push(ks.length ? { tr, keys: ks, lane: laneNow(tr), from: s, to: ks[ks.length - 1][0] } : { tr, keys: [], lane: laneNow(tr), bare: true });
    }
    const items = own.concat(joinLinked(rest, own));
    if (!items.length) continue;
    for (const i of items) (i.bare ? bare : keyed).add(i.tr.id);
    const p = planSpanWrites(items, firsts[c], stop, end);
    for (const w of p.writes) working.set(w.id, w.keys);
    for (const [id, ks] of p.written) { const all = wrote.get(id); if (all) for (const k of ks) all.push(k); else wrote.set(id, ks.slice()); }
    sum.redrawn += p.sum.redrawn; sum.dropped += p.sum.dropped; sum.kept += p.sum.kept; sum.edgeError = Math.max(sum.edgeError, p.sum.edgeError);
    sum.cutError = Math.max(sum.cutError, p.sum.cutError);
    for (const h of p.sum.held) sum.held.push({ ...h, copy: c + 1 });
  }
  const writes: LaneWrite[] = [];
  const written = new Map<string, KfPoint[]>();
  const bareOnly: string[] = [];
  for (const { l, tr } of placed) {
    const keys = working.get(tr.id)!;
    if (keys === tr.keys) continue;
    writes.push({ id: tr.id, base: tr.keys, keys });
    const held = new Set(keys);
    const mine = (wrote.get(tr.id) ?? []).filter((k) => held.has(k));
    written.set(tr.id, mine);
    sum.lanes++; sum.keys += mine.length;
    if (bare.has(tr.id) && !keyed.has(tr.id)) bareOnly.push(l.name);
  }
  return { writes, sum, written, bare: bareOnly, onZero: [...onZero], clipError };
}

/**
 * PASTE into a range [0.25.0]: ONCE — the clip placed at the range's start (a whole section: as far in as it was copied
 * from, SAME PLACE) and cut at its end — or REPEAT TO FILL (tiled from the start, bar-phased with SNAP, a remainder
 * shorter than min(1 beat, a quarter of the clip) left as it was). Only `lanes` are written (the range's lanes): each
 * clip lane goes onto the lane of its id, else of its name, else one onto `target`; those left out are named. Each
 * lane is a span write (writeSpan), a LINKed parameter's lanes on shared edges. ONE undo step; nothing is selected.
 * Either kind of clip: a clip has ONE FRAME — copied keys their musical span (§1.8), which places the clip (SAME PLACE),
 * is its length and REPEAT's period and bar phasing — and each lane its own EXTENT, placed by the frame's one offset and
 * written over (cut at the range's end): a lane whose copied keys start later or end sooner keeps its own keys around
 * them, as Ctrl-V does; one whose copied arriving key (its leaving key not copied) lies a cut unit before the frame
 * writes it there — before beat 0, on 0, the lane starting on its value, named in the LOG [0.25.0 review]; in a REPEAT
 * each copy of it is written over its own part of that copy. The clip's own re-drawn edges (readSpan, a cut at the
 * range's end) are in the LOG with the bound they were measured at. A lane whose copied keys span
 * under 0.02 beat is left out and named — unless a LINKed sibling of it is written. A LINKed parameter is written
 * together (a vector is never split): beside a sibling that writes, each of its lanes goes in over their shared edges,
 * with its keys there, or with none — its values on the edges, named in the LOG when its keys fell past the end. With
 * no copy that fits — the clip longer than the range and the room under the remainder REPEAT leaves as it was —
 * nothing is pasted, no step, one LOG line. Returns the keys written and the lanes that changed.
 */
export function pasteRangeInto(span: RangeSpan, fit: 'once' | 'repeat', lanes: readonly KfTrack[], target: KfTrack | undefined, snap: boolean): { keys: number; lanes: number } {
  const src = clipSources();
  const none = { keys: 0, lanes: 0 };
  if (!src) return none;
  const len = src.to - src.from;
  if (!(len >= MIN_SPAN_BEATS - 1e-9)) {
    log('warn', 'keyframes', `the copied keys span less than ${MIN_SPAN_BEATS} beat — nothing to paste into ${span.label} (Esc lets go of the range, then Ctrl-V pastes at the playhead)`);
    return none;
  }
  if (!src.lanes.length) {
    if (src.short.length) log('warn', 'keyframes', `nothing pasted into ${span.label}${shortNote(src.short)}`);
    return none;
  }
  const end = songEnd();
  const S0 = r3(span.from), stop = Math.min(r3(span.to), end);
  const at = fit === 'once' && span.section ? r3(S0 + src.offset) : S0;
  if (!(stop - at >= MIN_SPAN_BEATS - 1e-9)) {
    log('warn', 'keyframes', `${src.label} would start ${at > S0 ? `${r3(at - S0)} beats into` : 'at'} ${span.label}, past its end — nothing pasted`);
    return none;
  }
  // (the short lanes find their lanes after the others: a lane with a span of its own goes onto `target` first)
  const { dest, left } = clipDestinations([...src.lanes, ...src.short], target, lanes);
  const placed = src.lanes.flatMap((l) => { const tr = dest.get(l.id); return tr ? [{ l, tr }] : []; });
  const shortPlaced = src.short.flatMap((l) => { const tr = dest.get(l.id); return tr ? [{ l, tr }] : []; });
  // the short lanes left out — those whose LINKed parameter has no sibling written (a lane of no parameter, always)
  let shortOut: { name: string }[] = shortPlaced.map(({ l }) => l);
  if (!placed.length) { log('warn', 'keyframes', `nothing pasted into ${span.label}${leftNote(left)}${shortNote(shortOut)}`); return none; }
  let to = at, cutAway = 0;
  let planned: ReturnType<typeof planSpanWrites>;
  let bare: string[] = [];                                          // LINKed lanes that took only the shared edges
  let onZero: string[] = [];                                        // lanes whose copied key before beat 0 went on 0
  // the content's own measured miss: eases the clip's edges cut (readSpan), and a cut at the range's end (cutRun)
  let clipError = Math.max(0, ...placed.map(({ l }) => l.clip.edgeError));
  if (fit === 'once') {
    // each lane's extent placed by the clip's ONE offset, the frame's (a range clip's lanes all span the range: at …
    // at + len; a key clip's copied arriving key may land a cut unit before `at`), cut at the range's end
    const off = r3(at - r3(src.from));
    const items: SpanItem[] = [];
    // a lane with no write of its own here — a short one (one key, or one cut), or one whose part starts at the range's
    // end — goes in beside a LINKed sibling written here, over their shared edges (planSpanWrites' unionEdges), with its
    // keys inside the range, or with none (`bare`: its values on those edges). Left out, the sibling alone had edge keys
    // its partner had not: a split vector.
    const rest: (SpanItem & { name: string; placed: number; past: number; short: boolean })[] = [];
    const lanesHere = [
      ...placed.map(({ l, tr }) => ({ l, tr, short: false })),
      ...shortPlaced.flatMap(({ l, tr }) => (l.clip ? [{ l: { name: l.name, clip: l.clip }, tr, short: true }] : [])),
    ];
    for (const { l, tr, short } of lanesHere) {
      const from = r3(l.clip.from + off), upTo = Math.min(r3(l.clip.to + off), stop);
      const z = onSongStart(placeClip(l.clip, from));
      if (z.moved) onZero.push(l.name);
      const all = z.keys;
      const past = all.filter((k) => k[0] > stop + 1e-9).length;
      let ks = all;
      if (past) { const cut = cutRun(all, stop); ks = cut.keys; clipError = Math.max(clipError, cut.edgeError); }
      if (!short && upTo - from >= MIN_SPAN_BEATS - 1e-9 && ks.length) {
        cutAway += past;
        items.push({ tr, keys: ks, from, to: upTo });
        to = Math.max(to, upTo);
      } else {
        const more = { name: l.name, placed: all.length, past, short };
        rest.push(ks.length ? { tr, keys: ks, from, to: ks[ks.length - 1][0], ...more } : { tr, keys: [], bare: true, ...more });
      }
    }
    const join = joinLinked(rest, items);
    for (const i of join) cutAway += i.past;
    for (const r of rest) if (!r.short && !join.includes(r)) cutAway += r.placed;   // (its keys start at the range's end)
    shortOut = shortPlaced.filter(({ tr }) => !join.some((i) => i.tr === tr)).map(({ l }) => l);
    if (!items.length) { log('warn', 'keyframes', `nothing pasted into ${span.label} — the copied keys start at its end${leftNote(left)}${shortNote(shortOut)}`); return none; }
    planned = planSpanWrites([...items, ...join], at, to, end);
    const wrote = planned.written;
    bare = join.filter((i) => i.bare && wrote.has(i.tr.id)).map((i) => i.name);
  } else {
    const minTail = Math.min(1, len / 4);
    const starts = barStarts(at, stop, len, snap);
    // the clip's copies as a whole, by tileClip's own rules on the clip's frame: how many, and where the tiling ends
    const frame = tileClip({ from: src.from, to: src.to, keys: [[src.from, 0, 'linear'], [src.to, 0]], edgeError: 0 }, at, stop, 'cycle', { minTail, starts });
    if (!frame.copies || !(frame.to - at >= MIN_SPAN_BEATS - 1e-9)) {
      // (a write over [at, at] with nothing in it took a step, and still put a head and a tail into every lane at `at`)
      log('warn', 'keyframes', `nothing pasted into ${span.label} — the clip (${src.label}) is ${beatsText(len)}, longer than the ${beatsText(stop - at)} there, and REPEAT TO FILL leaves a remainder under min(1 beat, a quarter of the clip) as it was (PASTE ONCE pastes its start)`);
      return none;
    }
    to = frame.to;
    // a short lane goes in beside a LINKed sibling, copy by copy (planCopies: a LINKed unit is written together in a copy)
    const join = joinLinked(shortPlaced.flatMap(({ l, tr }) => (l.clip ? [{ l: { name: l.name, clip: l.clip }, tr, short: true }] : [])), placed);
    shortOut = shortPlaced.filter(({ tr }) => !join.some((j) => j.tr === tr)).map(({ l }) => l);
    if (!join.length && placed.every(({ l }) => l.clip.from === r3(src.from) && l.clip.to === r3(src.to))) {
      // every lane spans the clip (a range clip always): each lane tiled, then ONE span write over [at, to]
      planned = planSpanWrites(placed.map(({ l, tr }) => {
        const t = tileClip(l.clip, at, stop, 'cycle', { minTail, starts });
        clipError = Math.max(clipError, t.edgeError);
        return { tr, keys: t.keys };
      }), at, to, end);
    } else {
      const p = planCopies([...placed, ...join], src.from, len, at, frame.copies, starts, stop, end);
      planned = p;
      bare = p.bare;
      onZero = p.onZero;
      clipError = Math.max(clipError, p.clipError);
    }
  }
  const { writes, sum, written } = planned;
  const what = fit === 'once' ? 'pasted into' : 'repeated to fill';
  const cut = cutAway ? ` · ${plural(cutAway, 'key')} past ${span.label}'s end left out` : '';
  const left2 = to < stop - 1e-9 && fit === 'repeat' ? ` · the last ${r3(stop - to)} beat left as it was` : '';
  // (the clip's own re-draw, and where a kept ease's key cut the content: SpanSum.cutError)
  const logLine = `range ${src.label} ${what} ${span.label} · ${plural(sum.lanes, 'lane')} · ${plural(sum.keys, 'key')}${spanNotes(sum)}${clipNote(Math.max(clipError, sum.cutError))}${cut}${left2}${startNote(onZero)}${bareNote(bare, span.label)}${heldNote(span.label, sum.held)}${hiddenNote(written.keys())}${leftNote(left)}${shortNote(shortOut)}`;
  const r = writeLanes(fit === 'once' ? `range paste · ${span.label}` : `range repeat · ${span.label}`, writes, { log: logLine });
  if (!r.changed) {
    if (!r.skipped.length) {
      log('info', 'keyframes', sum.held.length
        ? `nothing pasted into ${span.label}${heldNote(span.label, sum.held)}${leftNote(left)}${shortNote(shortOut)}`
        : `nothing changed — ${span.label} already plays ${src.label} there${leftNote(left)}${shortNote(shortOut)}`);
    }
    return none;
  }
  let keys = 0;
  for (const w of writes) if (findTrack(w.id)?.keys === w.keys) keys += written.get(w.id)?.length ?? 0;
  return { keys, lanes: r.changed };
}

/**
 * CLEAR a range [0.25.0]: each lane filled — LINE straight through, HOLD on the section's own first value — with the cut
 * units at its edges kept verbatim (fillSpan). ONE undo step 'range clear · <label>'; nothing selected. Returns the
 * lanes that changed.
 */
export function clearRange(span: RangeSpan, lanes: readonly KfTrack[], fill: 'line' | 'hold'): number {
  const all = planFills(lanes, span.from, span.to, fill);
  const plans = all.filter((p) => p.w.changed);
  const writes = plans.map(({ tr, w }) => ({ id: tr.id, base: tr.keys, keys: w.keys }));
  const held = heldFills(all);
  const r = writeLanes(`range clear · ${span.label}`, writes, { log: `range cleared (${fill === 'line' ? 'LINE' : 'HOLD'}) · ${span.label} · ${plural(writes.length, 'lane')}${keptNote(keptOf(all))}${heldNote(span.label, held)}${hiddenNote(writes.map((w) => w.id))}` });
  if (!r.changed && !r.skipped.length && held.length) log('info', 'keyframes', `nothing cleared${heldNote(span.label, held)}`);
  return r.changed;
}

/** The eased edges a plan's fills kept whole (SpanWrite.kept), summed. */
function keptOf(plans: readonly { w: SpanWrite }[]): number {
  return plans.reduce((n, p) => n + (p.w.easeHolds ? 0 : p.w.kept ?? 0), 0);
}

/** CUT a range: COPY, then CLEAR (LINE), in the clear's one step 'range cut · <label>'. Returns the lanes copied. */
export function cutRange(span: RangeSpan, lanes: readonly KfTrack[], snap: boolean): number {
  const n = copyRange(span, lanes, snap);
  if (!n) return 0;
  const all = planFills(lanes, span.from, span.to, 'line');
  const writes = all.filter((p) => p.w.changed).map(({ tr, w }) => ({ id: tr.id, base: tr.keys, keys: w.keys }));
  const held = heldFills(all);
  const r = writeLanes(`range cut · ${span.label}`, writes, { log: `range cut · ${span.label} · ${plural(n, 'lane')} copied, ${plural(writes.length, 'lane')} cleared (LINE)${keptNote(keptOf(all))}${heldNote(span.label, held)} — Ctrl-V pastes it` });
  if (!r.changed && !r.skipped.length && held.length) log('info', 'keyframes', `range cut · ${span.label} · ${plural(n, 'lane')} copied, nothing cleared${heldNote(span.label, held)} — Ctrl-V pastes it`);
  return n;
}

/**
 * MOVE TO / COPY TO [0.25.0]: every lane's clip read first, then — MOVE — the source filled with `fill`, and each clip
 * written WHOLE at X (a section: placeInSection SAME PLACE; else the beat given, the playhead's bar), cut at the song's
 * end. No ripple; an overlap is safe (the clips were read before anything was written). ONE undo step; nothing
 * selected. Returns the span it now covers (the range moves there), or null when refused.
 */
export function moveRange(span: RangeSpan, lanes: readonly KfTrack[], to: { section: SectionSpan } | { at: number }, how: 'move' | 'copy', fill: 'line' | 'hold', snap: boolean): { from: number; to: number } | null {
  const A = E.A;
  const end = songEnd();
  const F = r3(span.from), T = r3(span.to), len = T - F;
  let X: number, name: string;
  if ('section' in to) {
    const home = A ? sectionSpanAt(sectionSpans(A, snap), F) : null;
    const p = placeInSection({ from: F, to: T }, home, to.section, 'same');
    if ('skipped' in p) { log('warn', 'keyframes', `range ${how} → ${to.section.name} — ${p.skipped}`); return null; }
    X = p.at; name = p.label;
  } else {
    X = Math.max(0, Math.min(end, r3(to.at)));
    name = A ? `bar ${songBarCounter(A)(X)}` : `beat ${X}`;
  }
  const stop = Math.min(r3(X + len), end);
  if (!(stop - X >= MIN_SPAN_BEATS - 1e-9)) { log('warn', 'keyframes', `range ${how} → ${name} — past the song's end`); return null; }
  // every clip first
  const clips = new Map<string, SpanClip | null>(lanes.map((tr) => [tr.id, readSpan(spanLaneOf(tr), F, T)]));
  const withClip = lanes.filter((tr) => clips.get(tr.id));
  if (!withClip.length) { log('warn', 'keyframes', `nothing to ${how} in ${span.label} — no lane has keys there`); return null; }
  // the lanes as they go: the source filled (MOVE), then the clips written at X over what that left
  const working = new Map<string, KfPoint[]>(lanes.map((tr) => [tr.id, tr.keys]));
  const laneNow = (tr: KfTrack): SpanLane => ({ ...spanLaneOf(tr), keys: working.get(tr.id)! });
  let keptFill = 0;
  const fills = how === 'move' ? planFills(lanes, F, T, fill, laneNow) : [];
  for (const { tr, w } of fills) { if (!w.easeHolds) keptFill += w.kept ?? 0; if (w.changed) working.set(tr.id, w.keys); }
  let cutAway = 0, err = Math.max(0, ...withClip.map((tr) => clips.get(tr.id)!.edgeError));
  const items = withClip.map((tr) => {
    let ks = placeClip(clips.get(tr.id)!, X);
    if (X + len > stop + 1e-9) {
      cutAway += ks.filter((k) => k[0] > stop + 1e-9).length;
      const c = cutRun(ks, stop);
      ks = c.keys; err = Math.max(err, c.edgeError);
    }
    return { tr, keys: ks, lane: laneNow(tr) };
  });
  const planned = planSpanWrites(items, X, stop, end);
  for (const w of planned.writes) working.set(w.id, w.keys);
  const writes: LaneWrite[] = lanes.filter((tr) => working.get(tr.id) !== tr.keys).map((tr) => ({ id: tr.id, base: tr.keys, keys: working.get(tr.id)! }));
  const cut = cutAway ? ` · ${plural(cutAway, 'key')} past the song's end left out` : '';
  const held = `${heldNote(span.label, heldFills(fills))}${heldNote(name, planned.sum.held)}`;
  const r = writeLanes(`range ${how} → ${name}`, writes, { log: `range ${how === 'move' ? 'moved' : 'copied'} · ${span.label} → ${name} · ${plural(withClip.length, 'lane')} · ${plural(planned.sum.keys, 'key')}${spanNotes({ ...planned.sum, kept: planned.sum.kept + keptFill })}${clipNote(Math.max(err, planned.sum.cutError))}${cut}${held}${hiddenNote(writes.map((w) => w.id))}` });
  if (!r.changed && !r.skipped.length && held) log('info', 'keyframes', `nothing ${how === 'move' ? 'moved' : 'copied'} · ${span.label} → ${name}${held}`);
  return { from: X, to: stop };
}

/**
 * Split one destination lane's pasted keys (each with its index in the lane it came from) into RUNS — keys that were
 * neighbours there — after at most two keys a beat (capStacks' rule: a stack keeps its first and last).
 */
function runsOf(list: { key: KfPoint; at: number }[]): { runs: KfPoint[][]; keys: KfPoint[]; stacked: number } {
  const capped = capStacks(list.map((x) => x.key));
  const kept = new Set(capped.keys);
  const runs: KfPoint[][] = [];
  let prev = NaN;
  for (const { key, at } of list) {
    if (!kept.has(key)) continue;
    if (!runs.length || at !== prev + 1) runs.push([]);
    runs[runs.length - 1].push(key);
    prev = at;
  }
  return { runs, keys: capped.keys, stacked: capped.dropped };
}

/** Only the keys a lane holds now (a lane whose write played the same was left alone). */
function heldOf(writes: readonly LaneWrite[], keys: readonly KfPoint[]): KfPoint[] {
  const held = new Set<KfPoint>();
  for (const w of writes) { const tr = findTrack(w.id); if (tr && tr.keys === w.keys) for (const k of w.keys) held.add(k); }
  return keys.filter((k) => held.has(k));
}

/**
 * Paste the clipboard so its first key lands on `atBeat` (with `snap`, on the GRID and never more than a beat off —
 * insertBeat — else on the 1/1000-beat grid); a single-track copy goes onto `target`, a multi-track copy back onto the
 * tracks it came from — in another song the lanes of the same names, one lane with no such lane onto `target`, any
 * others left out and named in the log (never two source lanes onto one lane). A RUN paste [0.25.0]: keys that were
 * neighbours in their lane paste as one run, and every lane key from 0.05 beat before a run to 0.05 beat after it goes
 * (mergeRuns) — a copied phrase replaces what was under it instead of interleaving with it; picks with keys left out
 * between them paste as separate runs and nothing between those goes. A key that would land past the song's end is
 * left out (said in the log), and no beat gets more than two keys. ONE undo step 'paste · n keys' (none when nothing
 * plays differently). A RANGE clip pastes ONCE at the insert beat, as span writes. Returns the pasted keys — every one
 * held by a lane — so the editor can select them.
 */
export function pasteKeysAt(atBeat: number, target: KfTrack | undefined, snap = false): KfPoint[] {
  const c = clip;
  if (!c) return [];
  const b0 = insertBeat(atBeat, snap);
  if (c.kind === 'range') return pasteRangeClipAt(c, b0, target);
  if (!c.keys.length) return [];
  const delta = b0 - c.origin;
  const limit = E.A ? totalBeats() : Infinity;
  const byTrack = new Map<string, KfTrack>(E.kfTracks.map((t) => [t.id, t]));
  const multi = c.tracks > 1 ? clipDestinations(c.lanes, target) : null;
  // gathered per lane first, then merged in one go: pasting key by key let each one erase the keys pasted just before it
  const incoming = new Map<KfTrack, { key: KfPoint; at: number }[]>();
  let pastEnd = 0;
  for (const item of c.keys) {
    const tr = multi ? multi.dest.get(item.trId) : target || byTrack.get(item.trId);
    if (!tr) continue;
    if (item.b + delta > limit + 1e-9) { pastEnd++; continue; }
    const b = Math.max(0, Math.min(limit, Math.round((item.b + delta) * 1000) / 1000));
    const key: KfPoint = item.mode ? [b, item.v, item.mode] : [b, item.v];
    let list = incoming.get(tr);
    if (!list) incoming.set(tr, (list = []));
    list.push({ key, at: item.at });
  }
  const writes: LaneWrite[] = [];
  const out: KfPoint[] = [];
  let stacked = 0;
  for (const [tr, list] of incoming) {
    // (every list is ONE source lane's keys; stable: a cut keeps its order, and a beat keeps a cut's worth — the first and the last)
    list.sort((a, x) => a.key[0] - x.key[0]);
    const r = runsOf(list);
    stacked += r.stacked;
    writes.push({ id: tr.id, base: tr.keys, keys: mergeRuns(tr.keys, r.runs, 0.05) });
    for (const k of r.keys) out.push(k);
  }
  const lost = pastEnd + stacked;
  if (lost) log('warn', 'keyframes', [pastEnd ? `${pastEnd} key${pastEnd === 1 ? '' : 's'} past the song's end left out` : '', stacked ? `${stacked} key${stacked === 1 ? '' : 's'} left out — never more than two on one beat` : ''].filter(Boolean).join(' · '));
  if (multi?.left.length) {
    const n = multi.left.length;
    const onto = multi.onTarget && target ? ` · ${multi.onTarget.name.trim() || '(unnamed)'} went onto ${target.name.trim() || 'the selected lane'}` : '';
    log('warn', 'keyframes', `${n} lane${n === 1 ? '' : 's'} had no lane of the same name here: ${multi.left.map((l) => l.name.trim() || '(unnamed)').join(', ')} — ${n === 1 ? 'its' : 'their'} keys were left out${onto} (lanes of the same names take them all)`);
  }
  if (!out.length) return [];
  const r = writeLanes(`paste · ${plural(out.length, 'key')}`, writes, {
    log: `${out.length} key${out.length === 1 ? '' : 's'} pasted @ ${kfTimeLog(b0, usePrefs.getState().timeFormat)}${incoming.size > 1 ? ` on ${incoming.size} tracks` : target ? ` · ${target.name.trim() || 'track'}` : ''}`,
  });
  if (!r.changed && !r.skipped.length) log('info', 'keyframes', 'nothing pasted — the lanes already play those keys there');
  return r.changed ? heldOf(writes, out) : [];
}

/** Ctrl-V of a RANGE clip with no range: pasted ONCE at the insert beat `at`, as span writes onto the lanes of its ids / names (one onto `target`). */
function pasteRangeClipAt(c: RangeClip, at: number, target: KfTrack | undefined): KfPoint[] {
  const src = clipSources();
  if (!src || !src.lanes.length) return [];
  const end = songEnd();
  const len = c.to - c.from;
  const stop = Math.min(r3(at + len), end);
  if (!(stop - at >= MIN_SPAN_BEATS - 1e-9)) { log('warn', 'keyframes', `range ${c.label} would start at the song's end — nothing pasted`); return []; }
  const { dest, left } = clipDestinations(src.lanes, target);
  const items: { tr: KfTrack; keys: KfPoint[] }[] = [];
  let cutAway = 0, clipError = 0;
  for (const l of src.lanes) {
    const tr = dest.get(l.id);
    if (!tr) continue;
    let ks = placeClip(l.clip, at);
    clipError = Math.max(clipError, l.clip.edgeError);
    if (at + len > stop + 1e-9) {
      cutAway += ks.filter((k) => k[0] > stop + 1e-9).length;
      const cut = cutRun(ks, stop);
      ks = cut.keys; clipError = Math.max(clipError, cut.edgeError);
    }
    items.push({ tr, keys: ks });
  }
  if (!items.length) { log('warn', 'keyframes', `nothing pasted${leftNote(left)}`); return []; }
  const { writes, sum, written } = planSpanWrites(items, at, stop, end);
  const cut = cutAway ? ` · ${plural(cutAway, 'key')} past the song's end left out` : '';
  const held = heldNote('the paste', sum.held);
  const r = writeLanes(`paste · ${plural(sum.keys, 'key')}`, writes, { log: `range ${c.label} pasted @ ${kfTimeLog(at, usePrefs.getState().timeFormat)} · ${plural(sum.lanes, 'lane')} · ${plural(sum.keys, 'key')}${spanNotes(sum)}${clipNote(Math.max(clipError, sum.cutError))}${cut}${held}${leftNote(left)}` });
  if (!r.changed) {
    if (!r.skipped.length) log('info', 'keyframes', held ? `nothing pasted${held}` : `nothing pasted — the lanes already play range ${c.label} there`);
    return [];
  }
  const all: KfPoint[] = [];
  for (const w of writes) for (const k of written.get(w.id) ?? []) all.push(k);
  return heldOf(writes, all);
}

/**
 * "Duplicate at the playhead" [0.25.0]: copies of the keys with the earliest one at `at`, each onto the lane it came
 * from, pasted as RUNS (keys that are neighbours in their lane are one run, and every lane key from 0.05 beat before a
 * run to 0.05 beat after it goes — mergeRuns, as Ctrl-V). A copy that would land past the song's end is left out and
 * logged, never piled up on the last beat; no beat gets more than two keys. Each copy says how it plays, a bend with
 * every digit it had (span.spellMode — a duplicate plays exactly like its source, as 0.24's did). ONE undo step
 * 'duplicate · n keys'. Returns the keys written (held by their lanes); it does not select them.
 */
export function duplicateRunAt(keys: readonly KfPoint[], at: number): KfPoint[] {
  const want = new Set(keys);
  if (!want.size) return [];
  const per: { tr: KfTrack; picks: { k: KfPoint; i: number }[] }[] = [];
  let first = Infinity;
  for (const tr of E.kfTracks) {
    const picks: { k: KfPoint; i: number }[] = [];
    tr.keys.forEach((k, i) => { if (want.has(k)) picks.push({ k, i }); });
    if (picks.length) { per.push({ tr, picks }); if (picks[0].k[0] < first) first = picks[0].k[0]; }
  }
  if (!per.length) return [];
  const limit = E.A ? totalBeats() : Infinity;
  const writes: LaneWrite[] = [];
  const out: KfPoint[] = [];
  let pastEnd = 0, stacked = 0;
  for (const { tr, picks } of per) {
    const list: { key: KfPoint; at: number }[] = [];
    for (const { k, i } of picks) {
      const b = r3(at + (k[0] - first));
      if (b > limit + 1e-9) { pastEnd++; continue; }
      // spelled as it plays, every digit of a bend kept (spellMode — 0.24 copied the mode as it was; segmentModeString
      // would round a hand-typed bend to 3 decimals, and the duplicate would no longer play like its source)
      list.push({ key: [Math.max(0, Math.min(limit, b)), k[1], spellMode(k, tr.smooth !== false)], at: i });
    }
    if (!list.length) continue;
    const r = runsOf(list);
    stacked += r.stacked;
    writes.push({ id: tr.id, base: tr.keys, keys: mergeRuns(tr.keys, r.runs, 0.05) });
    for (const k of r.keys) out.push(k);
  }
  if (pastEnd || stacked) log('warn', 'keyframes', [pastEnd ? `${plural(pastEnd, 'key')} past the song's end left out` : '', stacked ? `${plural(stacked, 'key')} left out — never more than two on one beat` : ''].filter(Boolean).join(' · '));
  if (!out.length) return [];
  const r = writeLanes(`duplicate · ${plural(out.length, 'key')}`, writes, { log: `${plural(out.length, 'key')} duplicated @ ${kfTimeLog(r3(at), usePrefs.getState().timeFormat)}${writes.length > 1 ? ` on ${writes.length} tracks` : ''}` });
  if (!r.changed && !r.skipped.length) log('info', 'keyframes', 'nothing duplicated — the lanes already play those keys there');
  return r.changed ? heldOf(writes, out) : [];
}

/**
 * Copy then delete: the editor's cut. `snap` as copyKeys takes it [0.25.0 review]: the clip's musical span and SAME
 * PLACE offset read on the insert grid and the sections as the band draws them — without it a cut phrase pasted into a
 * section range landed off the bar by the distance from the section's raw start to its bar line.
 */
export function cutKeys(keys: Iterable<KfPoint>, snap?: boolean): number {
  const arr = [...keys];
  const n = copyKeys(arr, undefined, snap);
  if (n) deleteKeys(arr);
  return n;
}
export function clearKeys(tr: KfTrack): void { if (refuseLocked([tr], 'clear keys')) return; pushUndo(); tr.keys = []; bumpKeyframes(); }

/** Replace the active song's tracks (undo / project open). */
export function setTracks(tracks: KfTrack[]): void {
  E.kfTracks = tracks;
  if (E.songId) songDataFor(E.songId).kfTracks = tracks;
  bumpKeyframes();
}
