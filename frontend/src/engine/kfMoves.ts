/**
 * The KEYFRAMES moves, wired to the editor [0.25.0]: REPEAT ON EVERY <SECTION>, LOOP, FREEZE, STUTTER ×N and CHASE read
 * what they act on from the editor (the KEYFRAMES range, the key selection, or a parameter's components), plan with the
 * pure kernel (kfGen/moves.ts) and write through the one multi-lane writer (keyframes.writeLanes: ONE undo step, none
 * when nothing plays differently, a lane changed since the plan skipped and named).
 *
 * What a source gives a move (moveContext):
 *  - a RANGE: its lanes (visibleRangeLanes — a LINKed vector whole), its beats; the result is never selected, so the range
 *    stays (a range and a key selection never exist together);
 *  - a SELECTION: the lanes of the selected keys, widened by LINK (a hidden sibling too), over their MUSICAL span (a cut
 *    at an edge standing for its key on the insert grid with SNAP); the keys written are selected;
 *  - a PARAMETER (CHASE across its components): its lanes, each a unit of its own, over the range when there is one, else
 *    component 1's keys.
 * The plan is made from the live lanes whenever it is asked for — the body re-plans at APPLY, so an MCP edit or an undo
 * between the preview and the button is written over as it now is, never over what the preview saw.
 *
 * Impure (the editor's state, the stores). Imported only by shell/ and panels/; it reads nothing at load.
 */
import { E, type KfPoint, type KfTrack } from './state';
import { findTrack, insertBeat, keptText, rangeUnits, songEnd, spanLaneOf, visibleRangeLanes, writeLanes } from './keyframes';
import { activeKfRange, pruneKfSelection, rangeLabelOf, selectedKeys, selectWrittenKeys } from './drawKf';
import { kfGestureHeld } from './kfView';
import { constantForTrack, findGroup, kfRows, linkedLaneIds, ownerOfTrack } from './parameterGroups';
import { cueBeats, defaultAlign, downbeatsIn, familySpans, sectionSpanAt, sectionSpans, snapEdge, type CueBeat, type SectionSpan } from './kfGen/anchors';
import { secondsToBeat } from './tempoMap';
import { useTransport } from './clock';
import { groupPath, laneFlaggedBy } from './kfGroups';
import { MIN_SPAN_BEATS, musicalSpan, REDRAW_TOL } from './kfGen/span';
import {
  barPhasedStarts, beatFraction, chasePlan, cuePlacements, defaultTile, freezePlan, loopPlan, repeatPlan, sectionPlacements, stutterPlan, tileLength,
  type MoveLane, type MovePlan, type Placement, type Refusal,
} from './kfGen/moves';
import { r3 } from './kfGen/util';
import { costLevel, estimateNativeKeys } from './kfGen/cost';
import { laneTargets } from './lightactPreview';
import { useMoods } from './moods';
import { useApp } from '@/store/app';
import type { KfMovesPrefs } from '@/persist/prefs';
import { log } from '@/log/log';

/**
 * What a move acts on: the KEYFRAMES range, the key selection, a parameter's components (CHASE across them), or one
 * lane's keys between the loop's I and O [0.49.1] (the KEY dialog's 'Loop I → O…': its lane, a LINKed parameter whole).
 */
export type MoveSource = { kind: 'range' } | { kind: 'selection' } | { kind: 'parameter'; groupId: string } | { kind: 'loopio'; trackId: string }
  /** named lanes over named beats [0.59.5]: what the MCP's keyframe_move acts on — the editor's range and selection untouched */
  | { kind: 'lanes'; trackIds: readonly string[]; from: number; to: number };
/**
 * A source read from the editor: its lanes (and as units — a LINKed parameter's lanes are one; the first unit is CHASE's
 * source), the tracks behind them, its span (the musical span for a selection), the snapped section holding its start
 * (`home`), the words the log names it by, the song's sections (on the bar with SNAP), cues and drawn downbeats (none
 * without SNAP), the song's end, and whether the keys written are selected (never for a range).
 */
export interface MoveContext { lanes: MoveLane[]; units: MoveLane[][]; tracks: KfTrack[]; span: { from: number; to: number }; home: SectionSpan | null; label: string; spans: SectionSpan[]; cues: CueBeat[]; downbeats: number[]; songEnd: number; selectResult: boolean }

const EPS = 1e-9;
const laneName = (tr: KfTrack) => tr.name.trim() || '(unnamed)';
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
/**
 * '16 beats', '1 beat', '0.5 beat' — keyframes' way of saying it, the LOG's and the body's: plural above one beat only.
 * With `fraction`, a power-of-two part of a beat as one ('1/4 beat', CHASE's step and STUTTER's slice), else its beats.
 */
export function beatsText(x: number, fraction = false): string {
  const b = r3(x);
  return `${fraction ? beatFraction(b) : b} beat${b > 1 ? 's' : ''}`;
}

/** A lane's unit: its LINKed parameter's id (two components or more), else its own. */
function unitOf(tr: KfTrack): string {
  const own = ownerOfTrack(tr.id);
  return own?.group.linkKeyEdits && own.group.components.length > 1 ? own.group.id : tr.id;
}
const moveLane = (tr: KfTrack, unit: string): MoveLane => ({ id: tr.id, name: laneName(tr), lane: spanLaneOf(tr), unit });

/** Lanes grouped by unit, units in the order given (a unit where its first lane is). */
function groupUnits(lanes: readonly MoveLane[]): MoveLane[][] {
  const out: MoveLane[][] = [];
  const by = new Map<string, MoveLane[]>();
  for (const l of lanes) {
    let u = by.get(l.unit);
    if (!u) { u = []; by.set(l.unit, u); out.push(u); }
    u.push(l);
  }
  return out;
}

/** Each lane's place in the rows KEYFRAMES shows (kfRows), a lane no row shows after them all in the song's order. */
function rowOrder(): (id: string) => number {
  const pos = new Map<string, number>();
  let i = 0;
  for (const row of kfRows()) {
    if (row.kind === 'track') { if (!pos.has(row.track.id)) pos.set(row.track.id, i++); }
    else for (const t of row.tracks) if (!pos.has(t.id)) pos.set(t.id, i++);
  }
  const lane = new Map(E.kfTracks.map((t, j) => [t.id, j]));
  return (id) => pos.get(id) ?? 1e6 + (lane.get(id) ?? 0);
}

/** The musical span of per-lane index ranges, a cut at an edge standing for its key on the insert grid with SNAP. */
function spanOf(list: readonly { keys: readonly KfPoint[]; i0: number; i1: number }[], snap: boolean): { from: number; to: number } | null {
  const onGrid = snap ? (b: number) => insertBeat(b, true) === b : undefined;
  return musicalSpan(list, onGrid);
}

/**
 * What a context keeps beside it (MoveContext is the contract's shape): the source it was read from — a selection's
 * phrase is tiled, a range's or a parameter's is not — and, for a selection, the musical span of the SOURCE unit's own
 * selected keys (CHASE plays the source's phrase, not the whole selection's: a target selected further than the source
 * would take the source's unselected keys and lose its own past the source's phrase).
 */
interface SourceNote { kind: MoveSource['kind']; unitSpan?: { from: number; to: number } }
// made on first use, nothing read at load
// eslint-disable-next-line no-var
var sourceOf: WeakMap<MoveContext, SourceNote> | undefined;

/** The editor's song context around a source's lanes and span: its home section, the sections, cues and downbeats. */
function around(kind: MoveSource['kind'] | SourceNote, lanes: MoveLane[], units: MoveLane[][], tracks: KfTrack[], span: { from: number; to: number }, label: string, selectResult: boolean): MoveContext {
  const A = E.A!;
  const snap = useApp.getState().kfSnap;
  const end = songEnd();
  const spans = sectionSpans(A, snap);
  const ctx: MoveContext = {
    lanes, units, tracks, span: { from: r3(span.from), to: r3(span.to) }, home: sectionSpanAt(spans, r3(span.from)), label, spans,
    cues: cueBeats(A, E.cues), downbeats: snap ? downbeatsIn(A, 0, end) : [], songEnd: end, selectResult,
  };
  (sourceOf ??= new WeakMap()).set(ctx, typeof kind === 'string' ? { kind } : kind);
  return ctx;
}

/**
 * The loop's I and O as beats [0.49.1]: on the nearest drawn downbeat with SNAP (snapEdge — what the RANGE dialog's
 * 'Select range: the loop' takes), else their own times; `raw` their own beats. Null with no song, without both points,
 * or with I at or past the song's end.
 */
export function loopIoSpan(): { from: number; to: number; raw: { a: number; b: number } } | null {
  const A = E.A;
  const { loopA, loopB } = useTransport.getState();
  if (!A || loopA == null || loopB == null || !(loopB > loopA)) return null;
  const raw = { a: secondsToBeat(A, loopA), b: secondsToBeat(A, loopB) };
  if (!(raw.a < songEnd())) return null;
  const snap = useApp.getState().kfSnap;
  return { from: snapEdge(A, raw.a, snap), to: snapEdge(A, raw.b, snap), raw };
}

/**
 * Whether a key at beat `b` is between the loop's I and O [0.49.1] — the points' own times or their bar lines with SNAP,
 * whichever reaches further, so a key just inside the drawn I still offers the loop when SNAP moves the phrase's edge.
 */
export function inLoopIo(io: { from: number; to: number; raw: { a: number; b: number } } | null, b: number): boolean {
  return !!io && b >= Math.min(io.from, io.raw.a) - EPS && b <= Math.max(io.to, io.raw.b) + EPS;
}

/**
 * What a move acts on, read from the editor now — or why it cannot act, in plain words (no song, no range, no keys
 * selected, a phrase under 0.02 beat, a parameter of one component, no loop points).
 */
export function moveContext(src: MoveSource): MoveContext | Refusal {
  const A = E.A;
  if (!A || !E.songId) return { refused: 'no song loaded' };
  const snap = useApp.getState().kfSnap;
  if (src.kind === 'loopio') {
    // one lane's keys between I and O — a LINKed parameter's lanes come along, as they do for a selection
    const tr = findTrack(src.trackId);
    if (!tr) return { refused: 'that lane is gone' };
    const io = loopIoSpan();
    if (!io) return { refused: 'set the loop first — I for its in point, O for its out point' };
    if (!(io.to - io.from >= MIN_SPAN_BEATS - EPS)) return { refused: `the loop is shorter than ${MIN_SPAN_BEATS} beat${snap ? ' on the bar — SNAP off (G) takes its own times' : ''}` };
    const ids = linkedLaneIds([tr.id]);
    // a lane LOCKED since the dialog opened (MCP, a BACKUP copy): refused up front, as writeLanes would at the button —
    // without its LOG line, which this read (on every re-plan) must not write
    for (const id of ids) {
      const by = laneFlaggedBy(id, 'locked');
      if (by) return { refused: `${laneName(findTrack(id)!)} sits in ${groupPath(by.id)}, which is LOCKED — unlock it to loop it` };
    }
    const lanes0 = E.kfTracks.filter((t) => ids.has(t.id)).map((t) => moveLane(t, unitOf(t)));
    const units = groupUnits(lanes0);
    const lanes = units.flat();
    return around('loopio', lanes, units, lanes.map((l) => findTrack(l.id)!), io, rangeLabelOf({ from: io.from, to: io.to, label: 'I → O' }), true);
  }
  if (src.kind === 'lanes') {
    // the lanes named, each widened by LINK (a vector whole), in the order named: the first unit is CHASE's source
    const missing = src.trackIds.filter((id) => !findTrack(id));
    if (missing.length) return { refused: `no lane ${missing.join(', ')} in this song` };
    if (!src.trackIds.length) return { refused: 'name the lanes to move' };
    const from = r3(Math.max(0, src.from)), to = r3(Math.min(songEnd(), src.to));
    if (!(to - from >= MIN_SPAN_BEATS - EPS)) return { refused: `the span ${from}–${to} is shorter than ${MIN_SPAN_BEATS} beat (or outside the song)` };
    const ids = linkedLaneIds(src.trackIds);
    for (const id of ids) {
      const by = laneFlaggedBy(id, 'locked');
      if (by) return { refused: `${laneName(findTrack(id)!)} sits in ${groupPath(by.id)}, which is LOCKED — unlock it to move it` };
    }
    const named = new Map(src.trackIds.map((id, i) => [id, i]));
    const lanes0 = E.kfTracks.filter((t) => ids.has(t.id)).map((t) => moveLane(t, unitOf(t)));
    const rank = (u: MoveLane[]) => Math.min(...u.map((l) => named.get(l.id) ?? Infinity));
    const units = groupUnits(lanes0).sort((a, b) => rank(a) - rank(b));
    const lanes = units.flat();
    return around('lanes', lanes, units, lanes.map((l) => findTrack(l.id)!), { from, to }, rangeLabelOf({ from, to, label: '' }), false);
  }
  if (src.kind === 'range') {
    const r = activeKfRange();
    if (!r) return { refused: 'no range in KEYFRAMES — double-click a section in the band' };
    const tracks = visibleRangeLanes();
    if (!tracks.length) return { refused: `no lane is shown in the range ${r.label.trim() || rangeLabelOf(r)}` };
    // (rangeUnits: a LINKed parameter's lanes are one unit — the range operations' own grouping)
    const units = rangeUnits(tracks).map((u) => u.map((t) => moveLane(t, u.length > 1 ? unitOf(t) : t.id)));
    const lanes = units.flat();
    return around('range', lanes, units, lanes.map((l) => findTrack(l.id)!), r, rangeLabelOf(r), false);
  }
  if (src.kind === 'selection') {
    const keys = selectedKeys();
    if (!keys.length) return { refused: 'select keys first — Shift-drag over the phrase, or a range' };
    const want = new Set(keys);
    const picked = new Map<string, { tr: KfTrack; i0: number; i1: number }>();
    for (const tr of E.kfTracks) {
      let i0 = -1, i1 = -1;
      const ks = tr.keys;
      for (let i = 0; i < ks.length; i++) if (want.has(ks[i])) { if (i0 < 0) i0 = i; i1 = i; }
      if (i0 >= 0) picked.set(tr.id, { tr, i0, i1 });
    }
    if (!picked.size) return { refused: 'select keys first — Shift-drag over the phrase, or a range' };
    const span = spanOf([...picked.values()].map(({ tr, i0, i1 }) => ({ keys: tr.keys, i0, i1 })), snap);
    if (!span || !(span.to - span.from >= MIN_SPAN_BEATS - EPS)) return { refused: `the selected keys span less than ${MIN_SPAN_BEATS} beat — select a phrase: keys from its start to its end` };
    // the selected lanes widened by LINK (a vector whole, EXPAND or not); units in the rows' order of their first selected lane
    const ids = linkedLaneIds(picked.keys());
    const order = rowOrder();
    const lanes0 = E.kfTracks.filter((t) => ids.has(t.id)).map((t) => moveLane(t, unitOf(t)));
    const rank = (u: MoveLane[]) => Math.min(...u.map((l) => (picked.has(l.id) ? order(l.id) : Infinity)));
    const units = groupUnits(lanes0).sort((a, b) => rank(a) - rank(b));
    const lanes = units.flat();
    // the source unit's own phrase (the first unit holds a selected lane: it ranks first), by the same rule as the span
    const own = spanOf(units[0].filter((l) => picked.has(l.id)).map((l) => picked.get(l.id)!).map(({ tr, i0, i1 }) => ({ keys: tr.keys, i0, i1 })), snap);
    const unitSpan = own ? { from: r3(own.from), to: r3(own.to) } : undefined;
    return around({ kind: 'selection', unitSpan }, lanes, units, lanes.map((l) => findTrack(l.id)!), span, rangeLabelOf({ ...span, label: '' }), true);
  }
  const group = findGroup(src.groupId);
  if (!group) return { refused: 'that parameter is gone' };
  const tracks = group.components.map((c) => findTrack(c.scalarTrackId)).filter((t): t is KfTrack => !!t);
  if (tracks.length < 2) return { refused: `${group.label || 'the parameter'} has one component — CHASE needs two or more` };
  // each component a unit of its own: CHASE phases them against each other
  const lanes = tracks.map((t) => moveLane(t, t.id));
  const units = lanes.map((l) => [l]);
  const r = activeKfRange();
  if (r) return around('parameter', lanes, units, tracks, r, rangeLabelOf(r), false);
  const first = tracks[0];
  if (!first.keys.length) return { refused: `${laneName(first)} has no keys — key it, or make a range` };
  const span = spanOf([{ keys: first.keys, i0: 0, i1: first.keys.length - 1 }], snap);
  if (!span || !(span.to - span.from >= MIN_SPAN_BEATS - EPS)) return { refused: `${laneName(first)}'s keys span less than ${MIN_SPAN_BEATS} beat — make a range` };
  return around('parameter', lanes, units, tracks, span, rangeLabelOf({ ...span, label: '' }), true);
}

// ---------- the cost of a plan ----------

/**
 * The densest planned lane a LightAct preset binds as a value (laneTargets: a row the batch would write, the song's own
 * session or its newest saved preset), with the native keys the export would give it (estimateNativeKeys at that row's
 * error target — the tightest of its layers — on the song's timing, through the moods now), its level, and the most
 * keys any planned lane will hold. Null when no planned lane is bound: an unbound lane shows no estimate.
 */
export function planCost(plan: Pick<MovePlan, 'writes'>): { lane: string; native: number; level: 'ok' | 'near' | 'over'; sourceKeys: number } | null {
  const A = E.A, songId = E.songId;
  if (!A || !songId || !plan.writes.length) return null;
  const moods = useMoods.getState().moods;
  let best: { lane: string; native: number } | null = null;
  let sourceKeys = 0;
  for (const w of plan.writes) {
    sourceKeys = Math.max(sourceKeys, w.keys.length);
    const tr = findTrack(w.id);
    if (!tr) continue;
    const info = laneTargets(songId, w.id);
    const values = info.bound ? info.targets.filter((t) => t.kind === 'value') : [];
    if (!values.length) continue;
    const targets = values.map((t) => t.options?.errorTarget).filter((x): x is number => typeof x === 'number' && x > 0);
    const errorTarget = targets.length ? Math.min(...targets) : undefined;
    const native = estimateNativeKeys({ ...tr, smooth: tr.smooth !== false, keys: w.keys }, A, moods, { errorTarget, constant: constantForTrack(tr.id) });
    if (!best || native > best.native) best = { lane: laneName(tr), native };
  }
  return best ? { ...best, level: costLevel(best.native), sourceKeys } : null;
}

// ---------- writing a plan ----------

/**
 * Write a plan: ONE undo step `label` through writeLanes (none when nothing plays differently; a lane whose keys changed
 * since the plan is skipped and named), `logLine` in the log. Then the keys it wrote are selected — only when
 * `selectResult` (a range source never selects: the range stays) — else the selection is pruned to what still exists.
 * Returns the lanes written.
 */
export function applyMovePlan(label: string, plan: MovePlan, logLine: string, selectResult: boolean, where?: Where): number {
  const r = writeLanes(label, plan.writes.map(({ id, base, keys }) => ({ id, base, keys })), { log: logLine });
  if (!r.changed) {
    if (!r.skipped.length) log('info', 'keyframes', `nothing changed — ${label}: ${unchangedWhy(plan, where)}${leftNote(plan)}${skippedNote(plan)}`);
    return 0;
  }
  if (selectResult) {
    const written: KfPoint[] = [];
    for (const w of plan.writes) if (findTrack(w.id)?.keys === w.keys) for (const k of w.written) written.push(k);
    selectWrittenKeys(written);
  } else pruneKfSelection();
  return r.changed;
}

// ---------- the moves, from their options ----------

/** The kinds of move a body plans (KfMovesBody's MoveKind). */
export type MoveKindName = 'loop' | 'repeat' | 'stutter' | 'chase';
/** REPEAT's choices that are not habits: EVERY <FAMILY> or EVERY CUE, the family, its ticked members (section indices), the cues' department. */
export interface RepeatChoice { on: 'family' | 'cue'; family: string; picked: ReadonlySet<number>; dept: string }
/** A move planned from its options: the plan, its undo label, its log line, the summary's head ('CHORUS ×4') and the ghost's label. */
export interface MovePlanned { plan: MovePlan; label: string; log: string; what: string; ghost: string }

const MODE_NAME = { cycle: 'cycle', pingpong: 'ping-pong', climb: 'climb' } as const;

/** Whether TILE applies: a key selection's phrase is tiled; a range, or a parameter's span, is taken as it is. */
export function tilesPhrase(ctx: MoveContext): boolean {
  return sourceOf?.get(ctx)?.kind === 'selection';
}

/**
 * The span CHASE plays (spec §5 'the source's musical span, or the range'): for a key selection the musical span of
 * the source unit's own selected keys; a range's, or a parameter's, span as it is (a context built by hand: its span).
 */
export function chaseSpanOf(ctx: MoveContext): { from: number; to: number } {
  return sourceOf?.get(ctx)?.unitSpan ?? ctx.span;
}

/** The phrase a move repeats: a selection's musical span tiled (TILE: AUTO / EXACT / BEAT / BAR), any other span as it is. */
export function phraseOf(ctx: MoveContext, tile: KfMovesPrefs['tile']): { from: number; to: number } {
  if (!tilesPhrase(ctx)) return ctx.span;
  const t = tile === 'auto' ? defaultTile(ctx.span) : tile;
  return { from: ctx.span.from, to: r3(ctx.span.from + tileLength(ctx.span, t)) };
}

/** The families of the song's sections, in song order, each with its members (non-empty, named). */
export function repeatFamilies(ctx: MoveContext): { family: string; members: SectionSpan[] }[] {
  const seen: string[] = [];
  for (const s of ctx.spans) if (!s.empty && s.family && !seen.includes(s.family)) seen.push(s.family);
  return seen.map((family) => ({ family, members: familySpans(ctx.spans, family) }));
}

/** The members of `family` REPEAT ticks by default: every one but a member the phrase overlaps (its own). */
export function defaultPicks(ctx: MoveContext, family: string): Set<number> {
  const s = ctx.span;
  return new Set(familySpans(ctx.spans, family).filter((m) => !(m.from < s.to - EPS && s.from < m.occTo - EPS)).map((m) => m.index));
}

/** REPEAT's starting choice: EVERY <the home section's family> (else the first family), its members ticked but the phrase's own, every cue. */
export function defaultRepeatChoice(ctx: MoveContext): RepeatChoice {
  const fams = repeatFamilies(ctx);
  const family = ctx.home?.family && fams.some((f) => f.family === ctx.home!.family) ? ctx.home.family : fams[0]?.family ?? '';
  return { on: 'family', family, picked: defaultPicks(ctx, family), dept: 'all' };
}

/**
 * What a plan re-drew, as the LOG and the body's summary both say it: '2 edges re-drawn within 1e-4' — the edges of its
 * writes — and the lanes whose copies were re-drawn inside ('the copies on 1 lane re-drawn within 1.6e-3': a CLIMB copy
 * where it reaches 0 or 1, a copy cut inside an ease), with the worst miss measured, rounded UP to two digits when it
 * is over 1e-4 (never a bound the keys do not keep). Null when nothing was re-drawn.
 */
export function redrawnNote(plan: Pick<MovePlan, 'redrawn' | 'insideRedrawn' | 'edgeError'>): string | null {
  if (!plan.redrawn) return null;
  const inside = Math.min(plan.redrawn, plan.insideRedrawn ?? 0), edges = plan.redrawn - inside;
  const what = [edges ? plural(edges, 'edge') : '', inside ? `the copies on ${plural(inside, 'lane')}` : ''].filter(Boolean).join(' and ');
  return `${what} re-drawn within ${missBound(plan.edgeError)}`;
}

/** '1e-4' for a miss within it, else the miss rounded UP to two digits, as keyframes' LOG says a bound: 1.5618e-3 → '1.6e-3', 5e-3 → '5.0e-3'. */
function missBound(e: number): string {
  if (!(e > REDRAW_TOL)) return '1e-4';
  let p = Math.floor(Math.log10(e));
  let m = Math.ceil((e / 10 ** p) * 10 - 1e-9) / 10;
  if (m >= 10) { m /= 10; p++; }
  return `${m.toFixed(1)}e${p}`;
}

/**
 * "eases cut at the copies' edges re-drawn within 9.3e-4" (keyframes' clipNote, said of the copies): where the copies a
 * plan wrote were cut inside an ease — the phrase's own slice, a copy cut at its placement's end or the song's, an edge
 * kept on an ease cutting what came in — over the 1e-4 a re-draw keeps (MovePlan.cutError). Null within it.
 */
export function cutNote(plan: Pick<MovePlan, 'cutError'>): string | null {
  return (plan.cutError ?? 0) > REDRAW_TOL ? `eases cut at the copies' edges re-drawn within ${missBound(plan.cutError!)}` : null;
}

/** '1 eased edge kept as the lane plays it — …' (keyframes' words, CLEAR's and paste's): the edges a plan kept on an ease it could not re-draw within 1e-4 (MovePlan.kept). Null for none. */
export function keptNote(plan: Pick<MovePlan, 'kept'>): string | null {
  return plan.kept ? keptText(plan.kept) : null;
}

/** Where a move acts — its span and how the LOG names it (MoveContext's) — for the stretches its notes name. */
type Where = Pick<MoveContext, 'span' | 'label'>;

/**
 * 'an ease holds the whole of bar 13 on L — left as it was' (keyframes' words): the stretches a plan left as they were on
 * a lane because an ease it keeps whole holds all of it (MovePlan.held) — the move's own span named as the move names
 * it (FREEZE's range, as CLEAR's), any other stretch (a copy, a slice, a delayed target) by its beats. Null for none.
 */
export function heldNote(plan: Pick<MovePlan, 'held'>, at?: Where): string | null {
  if (!plan.held?.length) return null;
  const by = new Map<string, string[]>();
  for (const h of plan.held) {
    const own = at && Math.abs(h.from - at.span.from) < 1e-6 && Math.abs(h.to - at.span.to) < 1e-6;
    const where = own ? at.label : `beats ${r3(h.from)}–${r3(h.to)}`;
    const names = by.get(where) ?? [];
    if (!names.includes(h.name)) names.push(h.name);
    by.set(where, names);
  }
  return `an ease holds the whole of ${[...by].map(([where, names]) => `${where} on ${names.join(', ')}`).join('; ')} — left as it was`;
}

/** ' (2 edges re-drawn within 1e-4 · 1 eased edge kept … · eases cut at the copies' edges …)' / ' · 3 keys left out …' / ' — an ease holds …' — the tail every move's log line carries. */
function planNotes(plan: MovePlan, at: Where): string {
  const notes: string[] = [];
  const redrawn = redrawnNote(plan);
  if (redrawn) notes.push(redrawn);
  const kept = keptNote(plan);
  if (kept) notes.push(kept);
  const cut = cutNote(plan);
  if (cut) notes.push(cut);
  if (plan.dropped) notes.push(`${plural(plan.dropped, 'key')} left out — past the span or the song's end, or a third on one beat`);
  const held = heldNote(plan, at);
  return `${notes.length ? ` (${notes.join(' · ')})` : ''}${held ? ` — ${held}` : ''}`;
}

/**
 * Why a plan changed nothing, every reason it has: an ease holding a stretch (heldNote), an edge kept on an ease that
 * took what the move would change (MovePlan.keptIdle), and the lanes that already play it — 'the lanes already play that
 * there' alone when nothing else is why.
 */
export function unchangedWhy(plan: MovePlan, at?: Where): string {
  const why: string[] = [];
  const held = heldNote(plan, at);
  if (held) why.push(held);
  if (plan.keptIdle) why.push(`${keptText(plan.keptIdle)} — past ${plan.keptIdle === 1 ? 'it' : 'them'} the lane already plays that`);
  if (!why.length) return 'the lanes already play that there';
  // (the rest: other copies on those lanes too; the other lanes: only lanes with nothing else to say)
  if (plan.unchangedAlso) why.push('the rest already plays that there');
  else if (plan.unchanged) why.push('the other lanes already play that there');
  return why.join('; ');
}
const skippedNote = (plan: MovePlan) => (plan.skipped.length ? ` — skipped: ${plan.skipped.map((s) => s.why).join('; ')}` : '');
const leftNote = (plan: MovePlan) => (plan.left ? ` · the last ${beatsText(plan.left.to - plan.left.from)} left as it was` : '');

/** The lanes KEYFRAMES draws: its track rows and a collapsed parameter's lanes (drawn overlaid) — keyframes' own rule. */
function drawnLaneIds(): Set<string> {
  const ids = new Set<string>();
  for (const row of kfRows()) {
    if (row.kind === 'track') ids.add(row.track.id);
    else if (row.kind === 'group' && row.collapsed) for (const t of row.tracks) ids.add(t.id);   // (not a folded KEYFRAMES group's: not drawn)
  }
  return ids;
}

/**
 * ' — also written, hidden: Y (LINK keeps a vector whole)': the lanes a move writes that EXPAND (or a view) hides, named
 * as the range operations name them (spec §2.4). A range or a selection writes a hidden sibling because LINK keeps a
 * vector whole; a CHASE across a parameter's components writes its hidden components because it runs across them.
 */
function hiddenNote(ctx: MoveContext, plan: MovePlan): string {
  const drawn = drawnLaneIds();
  const hidden = plan.writes.filter((w) => !drawn.has(w.id)).map((w) => findTrack(w.id)).filter((t): t is KfTrack => !!t).map(laneName);
  if (!hidden.length) return '';
  const group = sourceOf?.get(ctx)?.kind === 'parameter' ? ownerOfTrack(plan.writes[0].id)?.group : undefined;
  const why = group ? `a CHASE across the components of ${group.label?.trim() || 'the parameter'}` : 'LINK keeps a vector whole';
  return ` — also written, hidden: ${hidden.join(', ')} (${why})`;
}

function planRepeat(ctx: MoveContext, p: KfMovesPrefs, ch: RepeatChoice): MovePlanned | Refusal {
  const src = phraseOf(ctx, p.tile);
  const len = r3(src.to - src.from);
  let placements: Placement[];
  let skipped: { name: string; why: string }[] = [];
  let fit: 'once' | 'loop' = 'once';
  if (ch.on === 'family') {
    if (!ch.family) return { refused: 'the song has no named sections — name them in SECTIONS, or pick EVERY CUE' };
    const align = p.align === 'auto' ? defaultAlign(src, ctx.home) : p.align;
    fit = p.fit;
    const r = sectionPlacements(ctx.spans, ch.picked, src, { len, align, fit });
    placements = r.placements;
    skipped = r.skipped;
  } else {
    const cues = ch.dept === 'all' ? ctx.cues : ctx.cues.filter((c) => c.dept === ch.dept);
    if (!cues.length) return { refused: ch.dept === 'all' ? 'the song has no cues — add them in CUE SHEET' : `no ${ch.dept.toUpperCase()} cue in the song` };
    const snap = useApp.getState().kfSnap;
    // (a cue the phrase holds, or one with no room, is named as a section member is: 'HIT is inside the phrase')
    placements = cuePlacements(cues, src, len, ctx.songEnd, (b) => (snap ? insertBeat(b, true) : r3(b)), skipped);
  }
  if (!placements.length) {
    const why = skipped.length ? ` — ${skipped.map((s) => s.why).join('; ')}` : '';
    return { refused: ch.on === 'family' ? `nowhere to repeat it: tick a ${ch.family} other than the phrase's own${why}` : `no cue outside the phrase to repeat it on${why}` };
  }
  const plan = repeatPlan(ctx.lanes, src, placements, { fit, mode: p.loopMode, minTail: Math.min(1, len / 4) }, ctx.songEnd);
  if ('refused' in plan) return plan;
  plan.skipped.push(...skipped.map((s) => ({ id: '', name: s.name, why: s.why })));
  const n = plan.placements.length;
  const names = plan.placements.map((x) => x.label).join(', ');
  const on = ch.on === 'family' ? ch.family : ch.dept === 'all' ? 'every cue' : `every ${ch.dept.toUpperCase()} cue`;
  const log = `repeated ${ctx.label} on ${ch.on === 'cue' ? 'cues ' : ''}${names} (${plural(n, 'placement')} · ${plural(plan.writes.length, 'lane')} · ${plural(plan.keysWritten, 'key')})${planNotes(plan, ctx)}${hiddenNote(ctx, plan)}${leftNote(plan)}${skippedNote(plan)}`;
  return { plan, label: `repeat on ${on} ×${n}`, log, what: `${ch.on === 'family' ? ch.family : 'CUES'} ×${n}`, ghost: `REPEAT · ${(ch.on === 'family' ? ch.family : 'CUES').toUpperCase()} ×${n}` };
}

function planLoop(ctx: MoveContext, p: KfMovesPrefs): MovePlanned | Refusal {
  const body = phraseOf(ctx, p.tile);
  const P = r3(body.to - body.from);
  const starts = ctx.downbeats.length ? barPhasedStarts(ctx.downbeats, body.from, P) : undefined;
  let until: number, untilText: string;
  if (p.loopUntil === 'section') {
    const home = ctx.home;
    if (!home) return { refused: 'the phrase starts in no section — pick SONG END or N TIMES' };
    if (body.to > home.occTo + EPS) return { refused: `the phrase runs past the end of ${home.name} — pick SONG END or N TIMES` };
    if (body.to > home.occTo - EPS) return { refused: `the phrase ends where ${home.name} does — nothing to loop into: pick SONG END or N TIMES` };
    until = home.occTo;
    untilText = `to the end of ${home.name}${home.bHalves.length ? ' (+B)' : ''}`;
  } else if (p.loopUntil === 'song') {
    until = ctx.songEnd;
    untilText = "to the song's end";
  } else {
    const N = p.loopTimes;
    until = starts ? (starts[N + 1] ?? r3((starts[N] ?? body.from + N * P) + P)) : r3(body.from + (N + 1) * P);
    untilText = N === 1 ? 'once more' : `${N} times more`;
  }
  const plan = loopPlan(ctx.lanes, body, until, { mode: p.loopMode, whole: p.loopWhole, starts, minTail: Math.min(1, P / 4) }, ctx.songEnd);
  if ('refused' in plan) return plan;
  const mode = MODE_NAME[p.loopMode];
  const copies = plan.placements.length;
  const log = `looped (${mode}) ${ctx.label} ${untilText} · ${plural(copies, 'copy', 'copies')} · ${plural(plan.writes.length, 'lane')}${planNotes(plan, ctx)}${hiddenNote(ctx, plan)}${leftNote(plan)}${skippedNote(plan)}`;
  return { plan, label: `loop · ${mode}`, log, what: `LOOP ×${copies}`, ghost: `LOOP · ${mode.toUpperCase()} ×${copies}` };
}

function planStutter(ctx: MoveContext, p: KfMovesPrefs): MovePlanned | Refusal {
  const plan = stutterPlan(ctx.lanes, ctx.span, { slice: p.stutterSlice, times: p.stutterTimes }, ctx.songEnd);
  if ('refused' in plan) return plan;
  const log = `stutter · the last ${beatFraction(p.stutterSlice)} ×${p.stutterTimes} · ${plural(plan.writes.length, 'lane')}${planNotes(plan, ctx)}${hiddenNote(ctx, plan)}`;
  return { plan, label: `stutter ×${p.stutterTimes}`, log, what: `STUTTER ${beatFraction(p.stutterSlice)} ×${p.stutterTimes}`, ghost: `STUTTER ×${p.stutterTimes}` };
}

/** A unit as CHASE names it: a lone lane by its name, a LINKed parameter by its label. */
function unitName(u: readonly MoveLane[]): string {
  if (u.length === 1) return u[0].name;
  const g = ownerOfTrack(u[0].id)?.group;
  return g?.label?.trim() || u.map((l) => l.name).join(' · ');
}

function planChase(ctx: MoveContext, p: KfMovesPrefs): MovePlanned | Refusal {
  if (ctx.units.length < 2) return { refused: 'CHASE needs keys on two lanes or more (a LINKed parameter is one) — select keys on the lanes to chase' };
  const [source, ...targets] = ctx.units;
  // the source's own phrase (a selection: its unit's selected keys, not the whole selection's), or the range
  const span = chaseSpanOf(ctx);
  const plan = chasePlan(source, targets, span, { step: p.chaseStep, order: p.chaseOrder }, ctx.songEnd);
  if ('refused' in plan) return plan;
  const delays = plan.placements.map((x) => r3(x.at - span.from));
  const lo = Math.min(...delays), hi = Math.max(...delays);
  const unit = hi > 1 ? 'beats' : 'beat';
  const d = lo === hi ? `delay ${lo} ${unit}` : `delays ${lo}–${hi} ${unit}`;
  const n = plan.placements.length;
  const step = beatFraction(p.chaseStep);
  const log = `chase · ${unitName(source)} → ${plural(plan.writes.length, 'lane')} · step ${beatsText(p.chaseStep, true)} (${d})${planNotes(plan, ctx)}${hiddenNote(ctx, plan)}${skippedNote(plan)}`;
  return { plan, label: `chase ×${n}`, log, what: `CHASE ×${n} · step ${step}`, ghost: `CHASE ×${n}` };
}

/**
 * A move waits for a pointer gesture under way (kfView.kfGestureHeld — a key drag, a marquee, a stroke, a bend, a box
 * stretch, a lane's height, the BEND slider's thumb): that gesture owns the undo step on top until it lets go, and its
 * lanes hold a place the hand is only passing through. Said as the edit keys say it; the refusal, or null.
 */
function heldBack(what: string): Refusal | null {
  if (!kfGestureHeld()) return null;
  const refused = `${what}: not while the pointer holds a gesture — let go first`;
  log('info', 'keyframes', refused);
  return { refused };
}

/** Plan a move of `kind` over `ctx` with the options now (the device's habits and, for REPEAT, the body's choice). */
export function planMove(kind: MoveKindName, ctx: MoveContext, p: KfMovesPrefs, choice?: RepeatChoice | null): MovePlanned | Refusal {
  if (kind === 'repeat') return planRepeat(ctx, p, choice ?? defaultRepeatChoice(ctx));
  if (kind === 'loop') return planLoop(ctx, p);
  if (kind === 'stutter') return planStutter(ctx, p);
  return planChase(ctx, p);
}

/**
 * APPLY: the source read again from the editor NOW, the move re-planned on the live lanes and written — one undo step.
 * A refusal is logged and returned (nothing written).
 */
export function applyMove(kind: MoveKindName, src: MoveSource, p: KfMovesPrefs, choice?: RepeatChoice | null): { changed: number } | Refusal {
  const held = heldBack(kind);
  if (held) return held;
  const ctx = moveContext(src);
  if ('refused' in ctx) { log('warn', 'keyframes', `${kind} — ${ctx.refused}`); return ctx; }
  const r = planMove(kind, ctx, p, choice);
  if ('refused' in r) { log('warn', 'keyframes', `${kind} — ${r.refused}`); return r; }
  return { changed: applyMovePlan(r.label, r.plan, r.log, ctx.selectResult, ctx) };
}

/**
 * FREEZE (a TIME chip: it acts at once): the source's span held on each lane's own first value there, both edge cuts
 * kept (fillSpan HOLD) — ONE undo step 'freeze', 'frozen · 3 lanes · bars 33–34' in the log. Returns the lanes written.
 */
export function freezeNow(src: MoveSource): number {
  if (heldBack('freeze')) return 0;
  const ctx = moveContext(src);
  if ('refused' in ctx) { log('warn', 'keyframes', `freeze — ${ctx.refused}`); return 0; }
  const plan = freezePlan(ctx.lanes, ctx.span, ctx.songEnd);
  if ('refused' in plan) { log('warn', 'keyframes', `freeze — ${plan.refused}`); return 0; }
  return applyMovePlan('freeze', plan, `frozen · ${plural(plan.writes.length, 'lane')} · ${ctx.label}${planNotes(plan, ctx)}${hiddenNote(ctx, plan)}`, ctx.selectResult, ctx);
}
