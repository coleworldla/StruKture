/** Portable phrases: pure capture and plans over explicit song data. Never reads the editor clipboard or E. */
import type { Analysis } from './analysis';
import type { KfPoint, KfTrack, ParameterGroup } from './state';
import type { MoveClip, MoveClipLane, SavedMove } from './reuseTypes';
import { clipOfKeys, cutRun, laneArriving, laneLeaving, MIN_SPAN_BEATS, musicalSpan, placeClip, playsSame, readSpan, spellMode, tileClip, unionEdges, widenedEdges, writeSpan, type SpanClip, type SpanLane } from './kfGen/span';
import { downbeatsIn, familySpans, placeInSection, sectionSpanAt, sectionSpans, type SectionSpan } from './kfGen/anchors';
import { barPhasedStarts } from './kfGen/moves';
import { insertDiv, snapToGrid } from './kfSnap';
import { r3 } from './kfGen/util';

export const REUSE_MOVE_KEY_CAP = 200_000;
/** Aggregate allocation bound across every lane/section; each resulting lane still has the 200k key cap. */
export const REUSE_MOVE_WORK_KEY_CAP = 1_000_000;
/** Ragged writes preserve destination gaps, so they scan evolving lanes; bound that work before building keys. */
export const REUSE_MOVE_SCAN_CAP = 10_000_000;
export interface ReuseSongContext { songId: string; tracks: readonly KfTrack[]; groups: readonly ParameterGroup[]; songEnd: number; analysis?: Analysis | null; snap?: boolean; grid?: number }
export type ReuseRefusal = { refused: string };
export type MoveCaptureSource = { kind: 'range'; from: number; to: number; trackIds: readonly string[] } | { kind: 'selection'; keys: readonly { trackId: string; index: number }[] } | { kind: 'parameter'; groupId: string };
export type MovePlacement = (
  | { kind: 'playhead'; beat: number; targetTrackId?: string }
  | { kind: 'section'; sectionIndex: number; fit: 'once' | 'repeat'; align?: 'same' | 'end'; targetTrackId?: string }
  | { kind: 'family'; family: string; fit: 'once' | 'repeat'; align?: 'same' | 'end'; targetTrackId?: string }
) & { /** Source lane ID to existing destination lane ID. Omitted sources still auto-match. */ trackMap?: Record<string, string> };
export interface UnplacedMoveLane { id: string; name: string; reason: string }
export interface MoveMapping { trackMap: Record<string, string>; unplaced: UnplacedMoveLane[] }
export interface MoveCopy { from: number; to: number; at: number; readFrom: number; label: string; nextAt?: number; sectionIndex?: number }
export interface PreparedMove {
  songId: string; move: SavedMove; placement: MovePlacement; fingerprint: string;
  writes: { id: string; base: readonly KfPoint[]; keys: KfPoint[]; spans: { from: number; to: number }[] }[];
  tracks: KfTrack[]; groups: readonly ParameterGroup[]; trackMap: Record<string, string>;
  placements: MoveCopy[]; spans: { from: number; to: number }[]; unplaced: UnplacedMoveLane[]; warnings: string[];
  edgeError: number; redrawn: number; dropped: number;
}
const EPS = 1e-9;
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const label = (t: { name: string }) => t.name.trim() || '(unnamed)';
const owner = (c: ReuseSongContext, id: string) => c.groups.find((g) => g.components.some((p) => p.scalarTrackId === id));
const constant = (c: ReuseSongContext, id: string) => owner(c, id)?.components.find((p) => p.scalarTrackId === id)?.constantValue ?? 0;
const laneOf = (c: ReuseSongContext, t: KfTrack, keys: readonly KfPoint[] = t.keys): SpanLane => ({ keys, smooth: t.smooth !== false, constant: constant(c, t.id) });
const unitOf = (c: ReuseSongContext, id: string) => { const g = owner(c, id); return g?.linkKeyEdits ? `group:${g.id}` : `lane:${id}`; };

/** Covers every source of placement/matching decisions, including implicit defaults and section timing. */
export function reuseSongFingerprint(c: ReuseSongContext): string {
  return JSON.stringify([c.songId, c.tracks, c.groups, c.songEnd, !!c.snap, c.grid ?? 1, c.analysis ? [c.analysis.beatDur, c.analysis.totalBeats, c.analysis.tempoMap, c.analysis.sections, c.analysis.downbeats] : null]);
}

function relativeClip(sc: SpanClip | null, from: number): SpanClip | null {
  if (!sc) return null;
  return { ...sc, from: r3(sc.from - from), to: r3(sc.to - from), keys: sc.keys.map((k): KfPoint => k[2] === undefined ? [r3(k[0] - from), k[1]] : [r3(k[0] - from), k[1], k[2]]),
    ...(sc.head && { head: { ...sc.head, to: r3(sc.head.to - from) } }), ...(sc.tail && { tail: { ...sc.tail, from: r3(sc.tail.from - from) } }) };
}

export function captureMove(c: ReuseSongContext, source: MoveCaptureSource): MoveClip | ReuseRefusal {
  if (!(c.songEnd > 0) || !Number.isFinite(c.songEnd)) return { refused: 'The song has no musical span.' };
  const byId = new Map(c.tracks.map((t) => [t.id, t]));
  const selected = new Map<string, Set<number>>();
  const ids = new Set<string>();
  let frame: { from: number; to: number } | null = null;
  if (source.kind === 'range') {
    if (!Number.isFinite(source.from) || !Number.isFinite(source.to) || source.from < 0 || source.to > c.songEnd + EPS || source.to - source.from < MIN_SPAN_BEATS - EPS) return { refused: 'Choose a range of at least 0.02 beat inside the song.' };
    frame = { from: r3(source.from), to: r3(source.to) };
    for (const id of source.trackIds) { if (!byId.has(id)) return { refused: `Lane ${id} no longer exists.` }; ids.add(id); }
  } else if (source.kind === 'parameter') {
    const g = c.groups.find((p) => p.id === source.groupId);
    if (!g) return { refused: 'The parameter no longer exists.' };
    for (const part of g.components) {
      const t = byId.get(part.scalarTrackId); if (!t) return { refused: `Parameter lane ${part.label} is missing.` };
      ids.add(t.id); selected.set(t.id, new Set(t.keys.map((_, i) => i)));
    }
  } else {
    for (const pick of source.keys) {
      const t = byId.get(pick.trackId);
      if (!t || !Number.isInteger(pick.index) || pick.index < 0 || pick.index >= t.keys.length) return { refused: 'The key selection changed. Select it again.' };
      ids.add(t.id);
      let set = selected.get(t.id); if (!set) selected.set(t.id, set = new Set()); set.add(pick.index);
    }
  }
  // Preserve LINK membership even when a sibling has no copied keys.
  for (const g of c.groups) if (g.linkKeyEdits && g.components.some((p) => ids.has(p.scalarTrackId))) for (const p of g.components) if (byId.has(p.scalarTrackId)) ids.add(p.scalarTrackId);
  const ranges = [...selected].flatMap(([id, indices]) => { const at = [...indices].sort((a, b) => a - b); return at.length ? [{ id, keys: byId.get(id)!.keys, i0: at[0], i1: at[at.length - 1] }] : []; });
  const onGrid = c.snap ? (beat: number) => snapToGrid(c.analysis ?? null, beat, insertDiv(c.grid ?? 1), c.songEnd) === beat : undefined;
  frame ??= musicalSpan(ranges, onGrid);
  if (!frame || !(frame.to - frame.from >= MIN_SPAN_BEATS - EPS)) return { refused: 'The selected keys need a musical span of at least 0.02 beat.' };
  const lanes: MoveClipLane[] = [];
  let count = 0;
  for (const tr of c.tracks) {
    if (!ids.has(tr.id)) continue;
    let extent = frame;
    let sc: SpanClip | null = null;
    if (source.kind === 'range') sc = readSpan(laneOf(c, tr), frame.from, frame.to);
    else {
      const at = [...(selected.get(tr.id) ?? [])].sort((a, b) => a - b);
      if (at.length) {
        const first = tr.keys[at[0]][0], last = tr.keys[at[at.length - 1]][0];
        const copied = new Set(at.map((i) => tr.keys[i][0]));
        const musical = musicalSpan([{ keys: tr.keys, i0: at[0], i1: at[at.length - 1] }], onGrid) ?? { from: first, to: last };
        extent = { from: musical.from > first && !copied.has(musical.from) ? first : musical.from, to: musical.to < last && !copied.has(musical.to) ? last : musical.to };
        const keys: KfPoint[] = at.map((i) => [tr.keys[i][0], tr.keys[i][1], spellMode(tr.keys[i], tr.smooth)]);
        if (extent.to - extent.from >= MIN_SPAN_BEATS - EPS) sc = clipOfKeys(keys, extent.from, extent.to);
        else {
          const kept = clipOfKeys(keys, Math.min(frame.from, extent.from), Math.max(frame.to, extent.to))?.keys ?? [];
          if (kept.length) sc = { from: kept[0][0], to: kept[kept.length - 1][0], keys: kept, edgeError: 0 };
        }
      }
    }
    count += sc?.keys.length ?? 0;
    if (count > REUSE_MOVE_KEY_CAP) return { refused: `A saved move can contain at most ${REUSE_MOVE_KEY_CAP.toLocaleString()} keys.` };
    lanes.push({ id: tr.id, name: tr.name, color: tr.color, unit: unitOf(c, tr.id), extent: { from: r3(extent.from - frame.from), to: r3(extent.to - frame.from) }, clip: relativeClip(sc, frame.from) });
  }
  if (!count) return { refused: 'There are no keys to save in this phrase.' };
  const home = c.analysis ? sectionSpanAt(sectionSpans(c.analysis, !!c.snap), frame.from) : null;
  return { v: 1, source: source.kind, frame: { from: 0, to: r3(frame.to - frame.from), sectionOffset: home ? r3(frame.from - home.from) : 0 }, lanes,
    groups: c.groups.filter((g) => g.components.some((p) => ids.has(p.scalarTrackId))).map((g) => ({ id: g.id, label: g.label, kind: g.kind, linkKeyEdits: g.linkKeyEdits, components: g.components.flatMap((p, index) => ids.has(p.scalarTrackId) ? [{ laneId: p.scalarTrackId, label: p.label, index }] : []) })) };
}

export function matchMoveLanes(clip: MoveClip, c: ReuseSongContext, targetTrackId?: string, explicit: Readonly<Record<string, string>> = {}): MoveMapping {
  const trackMap: Record<string, string> = {}, reasons = new Map<string, string>(), taken = new Set<string>();
  const assign = (source: string, dest: string) => { trackMap[source] = dest; taken.add(dest); reasons.delete(source); };
  for (const [source, dest] of Object.entries(explicit)) {
    if (clip.lanes.some(l => l.id === source) && c.tracks.some(t => t.id === dest) && !taken.has(dest)) assign(source, dest);
  }
  if (clip.lanes.length === 1 && targetTrackId && !trackMap[clip.lanes[0].id]) {
    if (c.tracks.some((t) => t.id === targetTrackId)) assign(clip.lanes[0].id, targetTrackId);
    else reasons.set(clip.lanes[0].id, 'The dropped lane no longer exists.');
  }
  for (const l of clip.lanes) {
    if (trackMap[l.id]) continue;
    const name = l.name.trim();
    const src = name ? clip.lanes.filter((x) => x.name.trim() === name) : [];
    const dest = name ? c.tracks.filter((t) => t.name.trim() === name) : [];
    if (dest.length === 1 && src.length === 1 && !taken.has(dest[0].id)) assign(l.id, dest[0].id);
    else if (dest.length > 1 || (dest.length && src.length > 1)) reasons.set(l.id, 'Ambiguous lane name.');
    else if (dest.length === 1 && taken.has(dest[0].id)) reasons.set(l.id, 'The matching destination is already used by another move lane.');
  }
  for (const sg of clip.groups) {
    const matches = c.groups.filter((g) => g.label.trim() === sg.label.trim() && g.kind === sg.kind);
    const sourceMatches = clip.groups.filter((g) => g.label.trim() === sg.label.trim() && g.kind === sg.kind);
    if (matches.length !== 1 || sourceMatches.length !== 1) { if (matches.length > 1 || sourceMatches.length > 1) for (const p of sg.components) if (!trackMap[p.laneId]) reasons.set(p.laneId, 'Ambiguous parameter name.'); continue; }
    const dg = matches[0];
    for (const p of sg.components) {
      if (trackMap[p.laneId]) continue;
      const named = dg.components.filter((q) => q.label.trim() === p.label.trim());
      const q = named.length === 1 ? named[0] : named.length === 0 && sg.components.length === dg.components.length ? dg.components[p.index] : undefined;
      if (q && !taken.has(q.scalarTrackId) && c.tracks.some((t) => t.id === q.scalarTrackId)) assign(p.laneId, q.scalarTrackId);
      else reasons.set(p.laneId, 'The parameter component is missing, ambiguous, or already used.');
    }
  }
  return { trackMap, unplaced: clip.lanes.filter((l) => !trackMap[l.id]).map((l) => ({ id: l.id, name: label(l), reason: reasons.get(l.id) ?? 'No matching lane or parameter component.' })) };
}

function copiesFor(c: ReuseSongContext, clip: MoveClip, request: MovePlacement, work: { baseKeys: number; lanes: number }): { placements: MoveCopy[]; warnings: string[] } | ReuseRefusal {
  const len = clip.frame.to;
  if (!Number.isFinite(len) || len < MIN_SPAN_BEATS - EPS) return { refused: 'The saved phrase has no valid musical span.' };
  const warnings: string[] = [], placements: MoveCopy[] = [];
  const keys = clip.lanes.reduce((n, l) => n + (l.clip?.keys.length ?? 0), 0);
  const largest = Math.max(1, ...clip.lanes.map((l) => l.clip?.keys.length ?? 0));
  const unitCost = keys + 2 * work.lanes;
  const batchable = request.kind !== 'playhead' && request.fit === 'repeat' && clip.lanes.every((l) => !l.clip || l.clip.from === 0 && l.clip.to === len);
  const budget = (copies: number): ReuseRefusal | null => {
    if (copies * largest > REUSE_MOVE_KEY_CAP + largest) return { refused: 'This request would exceed the 200,000-key move limit on a lane. Choose fewer sections or a longer phrase.' };
    if (work.baseKeys + copies * unitCost > REUSE_MOVE_WORK_KEY_CAP) return { refused: 'This request exceeds the aggregate processing limit across its lanes and sections. Choose a smaller range or fewer sections.' };
    if (!batchable && copies * work.baseKeys + unitCost * copies * (copies + 1) / 2 > REUSE_MOVE_SCAN_CAP) return { refused: 'Preserving these separate lane extents exceeds the processing limit. Choose a smaller range or fewer sections.' };
    return null;
  };
  if (request.kind === 'playhead') {
    if (!Number.isFinite(request.beat) || request.beat < 0 || request.beat >= c.songEnd) return { refused: 'The placement must be inside the song.' };
    const at = c.snap ? snapToGrid(c.analysis ?? null, request.beat, insertDiv(c.grid ?? 1), c.songEnd) : r3(request.beat);
    const to = Math.min(c.songEnd, r3(at + len));
    if (to - at < MIN_SPAN_BEATS - EPS) return { refused: 'There is less than 0.02 beat left in the song.' };
    return budget(1) ?? { placements: [{ from: at, to, at, readFrom: 0, label: 'playhead' }], warnings };
  }
  if (!c.analysis) return { refused: 'Load the song analysis to place on sections.' };
  const spans = sectionSpans(c.analysis, !!c.snap);
  const members = request.kind === 'section' ? spans.filter((s) => s.index === request.sectionIndex) : familySpans(spans, request.family.trim().toUpperCase());
  if (!members.length) return { refused: 'No matching section exists in this song.' };
  // Reserve the whole request before expanding any cycles. A second check covers additional starts created by
  // bar rephasing, whose periods may be shorter than the phrase's nominal length.
  const expected = members.reduce((n, m) => n + (m.empty ? 0 : request.fit === 'once' ? 1 : Math.ceil((m.occTo - m.from) / len) + 1), 0);
  const tooLarge = budget(expected); if (tooLarge) return tooLarge;
  // a saved move keeps how far into its section it was, not the section's name: a skip names it by what it is
  // ("LOOP is too short for bar 5 of the section the move was saved from" — it read "of undefined") [0.58.0]
  const home = { from: -clip.frame.sectionOffset, name: 'the section the move was saved from' } as SectionSpan;
  const downs = c.snap ? downbeatsIn(c.analysis, 0, c.songEnd) : [];
  for (const member of members) {
    if (member.empty) { warnings.push(`${member.name}: section is merged away.`); continue; }
    const align = request.align ?? 'same';
    let first = placeInSection({ from: 0, to: len }, home, member, align);
    if ('skipped' in first) { warnings.push(first.skipped); continue; }
    if (request.fit === 'once') { placements.push({ ...first, sectionIndex: member.index }); continue; }
    const stop = Math.min(member.occTo, c.songEnd);
    // END loops occupy whole phrases ending on the occurrence end, as REPEAT does.
    if (align === 'end') {
      const whole = Math.floor((stop - member.from + EPS) / len);
      if (whole > 0) first = { ...first, at: r3(stop - whole * len), from: r3(stop - whole * len), readFrom: 0 };
    }
    const starts = align === 'end' ? undefined : barPhasedStarts(downs, first.at, len);
    const maximum = starts ? starts.length : Math.ceil((stop - first.at) / Math.max(MIN_SPAN_BEATS, len)) + 1;
    const begin = placements.length;
    for (let n = 0; n < maximum; n++) {
      const at = r3(starts ? starts[n] : first.at + n * len);
      if (at >= stop - EPS) break;
      const remaining = stop - at;
      if (remaining < Math.min(1, len / 4) - EPS) { warnings.push(`${member.name}: the last ${r3(remaining)} beat stays as it was.`); break; }
      const nextAt = starts?.[n + 1] ?? r3(at + len);
      const to = Math.min(stop, nextAt, r3(at + len));
      if (to - at >= MIN_SPAN_BEATS - EPS) {
        const over = budget(placements.length + 1); if (over) return over;
        placements.push({ from: at, to, at, readFrom: n === 0 ? first.readFrom : 0, label: member.name, nextAt: nextAt < stop - EPS ? nextAt : undefined, sectionIndex: member.index });
      }
    }
    if (placements.length === begin) warnings.push(`${member.name}: no copy fits.`);
  }
  return { placements, warnings };
}

interface Piece { tr: KfTrack; keys: KfPoint[]; from: number; to: number; short: boolean; name: string }
export function prepareMove(c: ReuseSongContext, move: SavedMove, request: MovePlacement): PreparedMove | ReuseRefusal {
  if (!Number.isFinite(c.songEnd) || c.songEnd <= 0) return { refused: 'The song has no musical span.' };
  if (request.trackMap !== undefined) {
    const explicit = request.trackMap;
    if (!explicit || typeof explicit !== 'object' || Array.isArray(explicit) || ![Object.prototype, null].includes(Object.getPrototypeOf(explicit))) return { refused: 'Lane mapping must be an object of source and destination lane IDs.' };
    const sources = new Set(move.clip.lanes.map(l => l.id)), destinations = new Set(c.tracks.map(t => t.id)), used = new Set<string>();
    for (const [source, dest] of Object.entries(explicit)) {
      if (!sources.has(source)) return { refused: `Mapped source lane ${source} is not in this move.` };
      if (typeof dest !== 'string' || !destinations.has(dest)) return { refused: `Mapped destination lane ${String(dest)} no longer exists.` };
      if (used.has(dest)) return { refused: 'Each mapped source needs a different destination lane.' };
      used.add(dest);
    }
    const single = move.clip.lanes.length === 1 ? move.clip.lanes[0].id : undefined;
    if (single && request.targetTrackId && Object.hasOwn(explicit, single) && explicit[single] !== request.targetTrackId) return { refused: 'The chosen lane conflicts with the explicit lane mapping.' };
  }
  const mapping = matchMoveLanes(move.clip, c, request.targetTrackId, request.trackMap);
  const affected = new Set(Object.values(mapping.trackMap));
  for (const g of c.groups) if (g.linkKeyEdits && g.components.some((p) => affected.has(p.scalarTrackId))) for (const p of g.components) affected.add(p.scalarTrackId);
  const baseKeys = c.tracks.reduce((n, t) => n + (affected.has(t.id) ? t.keys.length : 0), 0);
  const planned = copiesFor(c, move.clip, request, { baseKeys, lanes: affected.size }); if ('refused' in planned) return planned;
  const byId = new Map(c.tracks.map((t) => [t.id, t]));
  const working = new Map<string, KfPoint[]>(), stretches = new Map<string, { from: number; to: number }[]>();
  const now = (tr: KfTrack) => laneOf(c, tr, working.get(tr.id) ?? tr.keys);
  const warnings = [...planned.warnings], unplaced = [...mapping.unplaced];
  let edgeError = 0, redrawn = 0, dropped = 0;
  const note = (l: { id: string; name: string }, reason: string) => { if (!unplaced.some((x) => x.id === l.id && x.reason === reason)) unplaced.push({ id: l.id, name: label(l), reason }); };
  // Full-frame repeats can be tiled once, then written once per section. Rewriting a growing 200k-key lane for
  // every tiny cycle is quadratic. Ragged extents retain the per-copy path, which preserves their untouched gaps.
  const fullFrame = request.kind !== 'playhead' && request.fit === 'repeat'
    && move.clip.lanes.every((l) => !l.clip || l.clip.from === 0 && l.clip.to === move.clip.frame.to);
  const jobs: { copy: MoveCopy; tiles?: MoveCopy[] }[] = [];
  for (const copy of planned.placements) {
    const last = jobs[jobs.length - 1];
    if (fullFrame && copy.readFrom === 0 && last?.tiles && last.copy.sectionIndex === copy.sectionIndex) {
      last.tiles.push(copy); last.copy = { ...last.copy, to: copy.to, nextAt: undefined };
    } else jobs.push({ copy: { ...copy }, ...(fullFrame && copy.readFrom === 0 ? { tiles: [copy] } : {}) });
  }
  for (const job of jobs) {
    const copy = job.copy;
    const pieces = new Map<string, Piece>();
    for (const src of move.clip.lanes) {
      const tr = byId.get(mapping.trackMap[src.id]); if (!tr) continue;
      if (!src.clip) { pieces.set(tr.id, { tr, keys: [], from: copy.from, to: copy.to, short: true, name: src.name }); continue; }
      if (job.tiles && job.tiles.length > 1) {
        const tiled = tileClip(src.clip, copy.at, copy.to, 'cycle', { starts: job.tiles.map((p) => p.at), minTail: Math.min(1, move.clip.frame.to / 4) });
        edgeError = Math.max(edgeError, tiled.edgeError, src.clip.edgeError);
        pieces.set(tr.id, { tr, keys: tiled.keys, from: copy.at, to: tiled.to, short: !tiled.keys.length, name: src.name });
        continue;
      }
      const off = r3(copy.at - copy.readFrom);
      let from = r3(src.clip.from + off), whole = r3(src.clip.to + off);
      const reachesFrame = Math.abs(src.clip.to - move.clip.frame.to) < EPS;
      const hold = copy.nextAt !== undefined && reachesFrame && copy.nextAt - whole >= MIN_SPAN_BEATS - EPS;
      let to = Math.min(hold ? copy.nextAt! : whole, copy.nextAt ?? Infinity, hold ? c.songEnd : copy.to);
      let keys = placeClip(src.clip, from);
      if (copy.readFrom > EPS && from < copy.from) {
        const sliced = readSpan({ keys, smooth: false }, copy.from, Math.max(copy.from, Math.min(to, whole)));
        keys = sliced?.keys ?? keys.filter((k) => k[0] >= copy.from - EPS);
        edgeError = Math.max(edgeError, sliced?.edgeError ?? 0); from = copy.from;
      }
      if (from < 0) {
        let i = 0; while (i < keys.length && keys[i][0] < 0) i++;
        if (i) { const k = keys[i - 1]; keys = [[0, k[1], k[2] ?? 'linear'], ...keys.slice(i)]; warnings.push(`${label(src)}: the arriving key before beat 0 is placed on beat 0.`); }
        from = 0;
      }
      if (keys.length && whole > to + EPS) { const cut = cutRun(keys, to); keys = cut.keys; edgeError = Math.max(edgeError, cut.edgeError); }
      if (hold && keys.length) { const last = keys[keys.length - 1]; last[2] ??= 'linear'; keys.push([to, last[1], 'linear']); }
      if (to < from) keys = [];
      to = Math.max(from, to);
      edgeError = Math.max(edgeError, src.clip.edgeError);
      pieces.set(tr.id, { tr, keys, from, to, short: src.clip.to - src.clip.from < MIN_SPAN_BEATS - EPS || to - from < MIN_SPAN_BEATS - EPS || !keys.length, name: src.name });
    }
    // A destination LINK is an indivisible edit unit, including siblings absent from the saved phrase.
    for (const g of c.groups) if (g.linkKeyEdits && g.components.some((p) => pieces.has(p.scalarTrackId))) for (const part of g.components) {
      const tr = byId.get(part.scalarTrackId); if (tr && !pieces.has(tr.id)) pieces.set(tr.id, { tr, keys: [], from: copy.from, to: copy.to, short: true, name: tr.name });
    }
    const units = new Map<string, Piece[]>();
    for (const p of pieces.values()) { const id = unitOf(c, p.tr.id), list = units.get(id) ?? []; list.push(p); units.set(id, list); }
    for (const unit of units.values()) {
      const own = unit.filter((p) => !p.short);
      if (!own.length) { for (const p of unit) if (p.keys.length) note(p.tr, 'The copied keys span less than 0.02 beat and have no placed LINK sibling.'); continue; }
      const from = Math.min(...own.map((p) => p.from)), to = Math.max(...own.map((p) => p.to));
      const edges = unit.length > 1 ? unionEdges(unit.map((p) => now(p.tr)), from, to, c.songEnd) : undefined;
      for (const p of unit) {
        let keys = p.keys, a = p.from, b = p.to;
        if (p.short) {
          if (!edges) continue;
          a = edges.from; b = edges.to;
          if (!keys.length) {
            const lane = now(p.tr), F = widenedEdges(lane, a, b, c.songEnd).from, v = laneLeaving(lane, F);
            keys = v === laneArriving(lane, F) ? [] : [[F, v, 'linear']];
          }
        }
        const w = writeSpan(now(p.tr), keys, a, b, c.songEnd, edges ? { edges } : undefined);
        if (w.keys.length > REUSE_MOVE_KEY_CAP) return { refused: `${label(p.tr)} would exceed the 200,000-key move limit.` };
        redrawn += w.redrawn; edgeError = Math.max(edgeError, w.edgeError, w.cutError ?? 0); dropped += w.dropped;
        if (w.easeHolds) warnings.push(`${label(p.tr)}: an existing ease holds this stretch; it stays unchanged.`);
        if (w.changed) { working.set(p.tr.id, w.keys); const ss = stretches.get(p.tr.id) ?? []; ss.push({ from: w.from, to: w.to }); stretches.set(p.tr.id, ss); }
      }
    }
  }
  const writes: PreparedMove['writes'] = [];
  for (const tr of c.tracks) { const keys = working.get(tr.id); if (keys && !playsSame(tr.keys, keys, tr.smooth !== false)) writes.push({ id: tr.id, base: tr.keys, keys, spans: stretches.get(tr.id) ?? [] }); }
  const changed = new Map(writes.map((w) => [w.id, w.keys]));
  return { songId: c.songId, move: clone(move), placement: clone(request), fingerprint: reuseSongFingerprint(c), writes,
    tracks: c.tracks.map((t) => changed.has(t.id) ? { ...t, keys: changed.get(t.id)! } : t), groups: c.groups, trackMap: mapping.trackMap,
    placements: planned.placements, spans: writes.flatMap((w) => w.spans), unplaced, warnings: [...new Set(warnings)], edgeError, redrawn, dropped };
}
