/**
 * Parameter groups — a float, or a vec2 / vec3 / vec4 / colour whose components are separate
 * keyframe lanes (state.ts ParameterGroup). Purely additive: a lane keeps its id, keys, OSC
 * address, route (`kf:<id>`) and mood shaping whether or not a group owns it, so every scalar
 * tool (generator, lyrics, clipboard, MCP, ROUTING) keeps working on a component lane.
 *
 * Groups are per song and travel with the song's lanes: undo (notes.ts), the project file and
 * `song.json` carry them in the same step as the tracks they point at.
 */
import { E, PARAMETER_ARITY, songDataFor, type KfGroup, type KfPoint, type KfTrack, type NotchComponentBinding, type ParameterComponent, type ParameterGroup, type ParameterKind } from './state';
import { activeGroupTree, groupChain, groupOfLane, groupPath, groupTree, laneFlaggedBy, refuseLocked, treeLaneOrder, type KfGroupItem } from './kfGroups';
import { SECCOLORS } from './analysis';
import { bumpKeyframes, insertBeat, insertNear } from './keyframes';
import { moodKeyOf, sampleKeys } from './parameterEvaluation';
import { modeForNewKey, splitSegmentOneKey } from './kfEdit';
import { pushUndo } from './notes';
import { secondsToBeat } from './tempoMap';
import { kfTimeLog } from './kfTime';
import { usePrefs } from '@/persist/prefs';
import { log } from '@/log/log';

/** X Y Z W — a suggestion for a new vector; every label stays editable and nothing is inferred from it. */
export const DEFAULT_COMPONENT_LABELS = ['X', 'Y', 'Z', 'W'];
/** distinct lane colours inside one group */
export const COMPONENT_COLORS = ['#ff6b6b', '#6ee7b7', '#7dd8ff', '#ffc94d'];

let seq = 0;
/** Collision-resistant id: group and component identities outlive renames, copies and other songs' ids. */
export function newParamId(prefix: string): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return `${prefix}_${c.randomUUID()}`;
  seq += 1;
  return `${prefix}_${Date.now().toString(36)}${Math.floor(Math.random() * 0xffffffff).toString(36)}${seq.toString(36)}`;
}

export function groupsOf(songId: string | null = E.songId): ParameterGroup[] {
  return songId && songId !== E.songId ? songDataFor(songId).paramGroups : E.paramGroups;
}

/** Replace the active song's groups (undo, project open, every edit below). */
export function setParamGroups(groups: ParameterGroup[]): void {
  E.paramGroups = groups;
  if (E.songId) songDataFor(E.songId).paramGroups = groups;
  bumpKeyframes();
}

export function findGroup(id: string | null | undefined, groups: readonly ParameterGroup[] = E.paramGroups): ParameterGroup | undefined {
  return id ? groups.find((g) => g.id === id) : undefined;
}

export function ownerOfTrack(trackId: string, groups: readonly ParameterGroup[] = E.paramGroups): { group: ParameterGroup; component: ParameterComponent; index: number } | undefined {
  for (const group of groups) {
    const index = group.components.findIndex((c) => c.scalarTrackId === trackId);
    if (index >= 0) return { group, component: group.components[index], index };
  }
  return undefined;
}

/** The explicit constant a lane plays (and exports) while it has no key; undefined for a lane no group owns. */
export function constantForTrack(trackId: string, groups: readonly ParameterGroup[] = E.paramGroups): number | undefined {
  return ownerOfTrack(trackId, groups)?.component.constantValue;
}

/**
 * These lanes, plus every lane of their parameter (ownerOfTrack) whose LINK is on — the lanes a LINKed edit moves
 * together. (Moved here from kfMagnets.ts [0.25.0], which re-exports it: keyframes.ts' range operations read it and
 * must not import kfMagnets.)
 */
export function linkedLaneIds(trackIds: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const id of trackIds) {
    out.add(id);
    const own = ownerOfTrack(id);
    if (own?.group.linkKeyEdits) for (const c of own.group.components) out.add(c.scalarTrackId);
  }
  return out;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));

// ---------- load-time repair ----------

/**
 * Groups as they may be installed for a set of lanes: a component must point at a lane that
 * exists, a lane belongs to one group at most (the first keeps it), ids are unique, and a group
 * whose component count no longer fits its kind is dissolved (its lanes stay, ungrouped).
 * Returns the same array when nothing had to change.
 */
export function sanitizeGroups(groups: ParameterGroup[] | undefined, tracks: readonly KfTrack[]): ParameterGroup[] {
  if (!Array.isArray(groups) || !groups.length) return [];
  const laneIds = new Set(tracks.map((t) => t.id));
  const owned = new Set<string>();
  const ids = new Set<string>();
  const out: ParameterGroup[] = [];
  for (const g of groups) {
    if (!g || typeof g !== 'object' || !Array.isArray(g.components)) continue;
    const kind: ParameterKind = g.kind in PARAMETER_ARITY ? g.kind : 'float';
    const components: ParameterComponent[] = [];
    for (const c of g.components) {
      if (!c || typeof c.scalarTrackId !== 'string' || !laneIds.has(c.scalarTrackId) || owned.has(c.scalarTrackId)) continue;
      let id = typeof c.id === 'string' && c.id ? c.id : newParamId('pc');
      if (ids.has(id)) id = newParamId('pc');
      ids.add(id);
      const range: [number, number] = Array.isArray(c.authoredRange) && c.authoredRange.length === 2 && c.authoredRange.every((n) => Number.isFinite(n)) ? [c.authoredRange[0], c.authoredRange[1]] : [0, 1];
      components.push({ ...c, id, label: String(c.label ?? ''), units: String(c.units ?? ''), authoredRange: range, constantValue: clamp01(Number(c.constantValue)) });
    }
    if (components.length !== PARAMETER_ARITY[kind]) continue;          // dissolved: the lanes stay as plain tracks
    for (const c of components) owned.add(c.scalarTrackId);
    let id = typeof g.id === 'string' && g.id ? g.id : newParamId('pg');
    if (ids.has(id)) id = newParamId('pg');
    ids.add(id);
    const clean: ParameterGroup = { ...g, id, kind, label: String(g.label ?? ''), components, linkKeyEdits: !!g.linkKeyEdits };
    if (clean.colorStrip !== true) delete clean.colorStrip;
    out.push(clean);
  }
  return out;
}

/**
 * A copy of lanes + groups with fresh identities (duplicating a song's work into another song):
 * every lane, group and component id is new and the components point at the new lanes.
 */
export function cloneWithFreshIds(tracks: readonly KfTrack[], groups: readonly ParameterGroup[]): { tracks: KfTrack[]; groups: ParameterGroup[]; trackIds: Map<string, string> } {
  const trackIds = new Map<string, string>();
  const outTracks = tracks.map((t) => {
    const id = newParamId('kt');
    trackIds.set(t.id, id);
    return { ...t, id, keys: t.keys.map((k) => [...k] as KfPoint) };
  });
  const outGroups = groups.map((g) => ({
    ...g, id: newParamId('pg'),
    notchBinding: g.notchBinding ? { ...g.notchBinding } : undefined,
    colorSemantics: g.colorSemantics ? { ...g.colorSemantics } : undefined,
    components: g.components.map((c) => ({ ...c, id: newParamId('pc'), scalarTrackId: trackIds.get(c.scalarTrackId) ?? c.scalarTrackId, authoredRange: [...c.authoredRange] as [number, number], notchBinding: c.notchBinding ? { ...c.notchBinding } : undefined })),
  }));
  return { tracks: outTracks, groups: sanitizeGroups(outGroups, outTracks), trackIds };
}

// ---------- grouping existing lanes ----------

export interface GroupLanesOptions { kind: ParameterKind; label: string; trackIds: string[]; labels?: string[]; linkKeyEdits?: boolean }

/**
 * GROUP AS vec2 / vec3 / vec4: the lanes in the order given become the components, with the
 * labels given. Nothing is inferred — two lanes are not "X and Y" until the user says so. The
 * lanes keep their ids (routes stay), names and keys; an empty lane keeps playing 0.
 */
export function groupLanes(o: GroupLanesOptions): ParameterGroup | null {
  const n = PARAMETER_ARITY[o.kind];
  const ids = [...new Set(o.trackIds)];
  if (ids.length !== n || o.trackIds.length !== n) { log('warn', 'keyframes', `a ${o.kind} needs ${n} different lane${n === 1 ? '' : 's'} · ${o.trackIds.length} given`); return null; }
  for (const id of ids) {
    if (!E.kfTracks.some((t) => t.id === id)) { log('warn', 'keyframes', 'group: a lane is no longer there'); return null; }
    const own = ownerOfTrack(id);
    if (own) { log('warn', 'keyframes', `"${E.kfTracks.find((t) => t.id === id)?.name || 'lane'}" already belongs to ${own.group.label || 'a parameter'} — ungroup it first`); return null; }
  }
  if (refuseLocked(ids, `GROUP AS ${o.kind.toUpperCase()}`)) return null;
  // KEYFRAMES groups [0.49.0]: a parameter is one block in its first component's group — lanes from other groups go there,
  // and a lane whose MUTE changes on the way is named (its routes start, or stop, sending)
  const home = E.kfGroups.length ? groupOfLane(ids[0]) : null;
  const mutedBefore = new Map(ids.map((id) => [id, laneFlaggedBy(id, 'muted')?.id ?? null]));
  pushUndo();
  if (E.kfGroups.length) for (const id of ids) { const tr = E.kfTracks.find((t) => t.id === id); if (tr) { if (home) tr.group = home; else delete tr.group; } }
  const group: ParameterGroup = {
    id: newParamId('pg'), label: o.label.trim() || `Parameter ${E.paramGroups.length + 1}`, kind: o.kind, linkKeyEdits: !!o.linkKeyEdits,
    components: ids.map((trackId, i) => ({ id: newParamId('pc'), label: (o.labels?.[i] ?? (n === 1 ? '' : DEFAULT_COMPONENT_LABELS[i])).trim(), scalarTrackId: trackId, units: '', authoredRange: [0, 1] as [number, number], constantValue: 0 })),
  };
  setParamGroups([...E.paramGroups, group]);
  log('info', 'keyframes', `${group.label} · ${o.kind} of ${group.components.map((c) => c.label || 'value').join(' · ')}${E.kfGroups.length ? ` · in ${home ? groupPath(home) : 'the top level'}` : ''}`);
  const changed = ids.filter((id) => (laneFlaggedBy(id, 'muted')?.id ?? null) !== mutedBefore.get(id));
  if (changed.length) log('warn', 'keyframes', `${group.label}: ${changed.map((id) => `${E.kfTracks.find((t) => t.id === id)?.name || 'lane'} is ${laneFlaggedBy(id, 'muted') ? 'MUTED now — its routes send nothing' : 'no longer MUTED — its routes send again'}`).join(' · ')}`);
  return group;
}

/** UNGROUP: the header goes, the lanes stay with everything on them. Bindings lived on the components and go with them. */
export function ungroup(groupId: string): boolean {
  const g = findGroup(groupId);
  if (!g) return false;
  if (refuseLocked(g.components.map((c) => c.scalarTrackId), `ungroup ${g.label || 'the parameter'}`)) return false;
  pushUndo();
  setParamGroups(E.paramGroups.filter((x) => x.id !== groupId));
  log('info', 'keyframes', `${g.label || 'parameter'} ungrouped · ${g.components.length} lane${g.components.length === 1 ? '' : 's'} kept`);
  return true;
}

/** Delete a parameter with its lanes. */
export function deleteParameter(groupId: string): boolean {
  const g = findGroup(groupId);
  if (!g) return false;
  if (refuseLocked(g.components.map((c) => c.scalarTrackId), `delete ${g.label || 'the parameter'}`)) return false;
  pushUndo();
  const gone = new Set(g.components.map((c) => c.scalarTrackId));
  const tracks = E.kfTracks.filter((t) => !gone.has(t.id));
  E.kfTracks = tracks;
  if (E.songId) songDataFor(E.songId).kfTracks = tracks;
  setParamGroups(E.paramGroups.filter((x) => x.id !== groupId));
  log('info', 'keyframes', `${g.label || 'parameter'} deleted with its ${gone.size} lane${gone.size === 1 ? '' : 's'}`);
  return true;
}

/**
 * What DEL TRACK may do to a lane: a plain lane or a one-lane float goes (the float with it); a
 * component of a vector is refused — a vec3 with two lanes is not a parameter.
 */
export function laneDeletion(trackId: string): { allowed: boolean; reason?: string; groupId?: string } {
  const own = ownerOfTrack(trackId);
  if (!own) return { allowed: true };
  if (own.group.components.length === 1) return { allowed: true, groupId: own.group.id };
  return { allowed: false, groupId: own.group.id, reason: `this lane is ${own.component.label || `component ${own.index + 1}`} of "${own.group.label}" — UNGROUP it first, or delete the whole parameter` };
}

/** Called by deleteTrack once the lane is gone: a one-lane group that pointed at it goes too. */
export function dropGroupsOfTrack(trackId: string): void {
  const own = ownerOfTrack(trackId);
  if (!own) return;
  E.paramGroups = E.paramGroups.filter((g) => g.id !== own.group.id);
  if (E.songId) songDataFor(E.songId).paramGroups = E.paramGroups;
}

// ---------- creating parameters (the Notch browser, + PARAMETER) ----------

export interface NewComponent { label: string; constantValue: number; units?: string; authoredRange?: [number, number]; notchBinding?: NotchComponentBinding }
export interface NewParameter {
  label: string;
  kind: ParameterKind;
  components: NewComponent[];
  linkKeyEdits?: boolean;
  notchBinding?: ParameterGroup['notchBinding'];
  colorSemantics?: ParameterGroup['colorSemantics'];
  /** shown as a COLOR STRIP [0.65.0] */
  colorStrip?: boolean;
  /** the KEYFRAMES group its lanes go in (the caller checks its LOCK) */
  folder?: string;
}

/** Lane name of a component: the parameter's label alone for a float, "label X" for a vector. */
export function componentLaneName(label: string, kind: ParameterKind, componentLabel: string): string {
  return PARAMETER_ARITY[kind] === 1 || !componentLabel.trim() ? label : `${label} ${componentLabel.trim()}`;
}

/**
 * New parameters with new, empty lanes, each playing its explicit constant until it is keyed.
 * One undo step for the batch. A label already used by a lane of this song gets no second lane:
 * that parameter is reported back in `skipped`.
 */
export function createParameters(list: NewParameter[], options: { undo?: boolean } = {}): { created: ParameterGroup[]; skipped: string[] } {
  const created: ParameterGroup[] = [];
  const skipped: string[] = [];
  const valid = list.filter((p) => {
    if (p.components.length !== PARAMETER_ARITY[p.kind]) { skipped.push(`${p.label} (needs ${PARAMETER_ARITY[p.kind]} components)`); return false; }
    return true;
  });
  if (!valid.length) return { created, skipped };
  if (options.undo !== false) pushUndo();
  const tracks = [...E.kfTracks];
  const groups = [...E.paramGroups];
  const names = new Set(tracks.map((t) => t.name.trim().toLowerCase()).filter(Boolean));
  for (const p of valid) {
    const label = p.label.trim();
    const laneNames = p.components.map((c) => componentLaneName(label, p.kind, c.label));
    if (!label || laneNames.some((n) => names.has(n.toLowerCase()))) { skipped.push(`${label || '(unnamed)'} (a lane with that name exists)`); continue; }
    const single = p.components.length === 1;
    const base = tracks.length;
    const components: ParameterComponent[] = p.components.map((c, i) => {
      const tr: KfTrack = { id: newParamId('kt'), name: laneNames[i], addr: '', color: single ? SECCOLORS[(base + i) % SECCOLORS.length] : COMPONENT_COLORS[i % COMPONENT_COLORS.length], smooth: true, keys: [] };
      if (p.folder && E.kfGroups.some((f) => f.id === p.folder)) tr.group = p.folder;
      tracks.push(tr);
      names.add(tr.name.toLowerCase());
      return { id: newParamId('pc'), label: c.label.trim(), scalarTrackId: tr.id, units: c.units ?? '', authoredRange: c.authoredRange ? [c.authoredRange[0], c.authoredRange[1]] : [0, 1], constantValue: clamp01(c.constantValue), notchBinding: c.notchBinding ? { ...c.notchBinding } : undefined };
    });
    const g: ParameterGroup = { id: newParamId('pg'), label, kind: p.kind, components, linkKeyEdits: !!p.linkKeyEdits, notchBinding: p.notchBinding ? { ...p.notchBinding } : undefined };
    if (p.colorSemantics) g.colorSemantics = { ...p.colorSemantics };
    if (p.colorStrip && canStrip(g)) g.colorStrip = true;
    groups.push(g);
    created.push(g);
  }
  E.kfTracks = tracks;
  if (E.songId) songDataFor(E.songId).kfTracks = tracks;
  setParamGroups(groups);
  if (created.length) log('info', 'keyframes', `${created.length} parameter${created.length === 1 ? '' : 's'} created · ${created.reduce((n, g) => n + g.components.length, 0)} lanes, each at its constant until it is keyed`);
  return { created, skipped };
}

/**
 * Bind an existing lane to a Notch export and, when asked, take the export's exact name. The
 * lane's MOODS identity is pinned first, so the rename neither drops the shaping it had nor picks
 * up the shaping of whatever was called that before.
 */
export function bindLaneToNotch(trackId: string, binding: NotchComponentBinding, opts: { renameTo?: string; constantValue?: number } = {}): ParameterGroup | null {
  const tr = E.kfTracks.find((t) => t.id === trackId);
  if (!tr || refuseLocked([tr], 'bind to Notch')) return null;
  pushUndo();
  const rename = opts.renameTo?.trim();
  if (rename && rename !== tr.name) {
    if (!tr.moodKey) tr.moodKey = moodKeyOf(tr);
    tr.name = rename;
  }
  const own = ownerOfTrack(trackId);
  if (own) {
    own.component.notchBinding = { ...binding };
    if (opts.constantValue != null) own.component.constantValue = clamp01(opts.constantValue);
    setParamGroups([...E.paramGroups]);
    return own.group;
  }
  const g: ParameterGroup = {
    id: newParamId('pg'), label: tr.name.trim() || 'parameter', kind: 'float', linkKeyEdits: false,
    components: [{ id: newParamId('pc'), label: '', scalarTrackId: tr.id, units: '', authoredRange: [0, 1], constantValue: clamp01(opts.constantValue ?? 0), notchBinding: { ...binding } }],
  };
  setParamGroups([...E.paramGroups, g]);
  return g;
}

// ---------- editing ----------

export function patchGroup(groupId: string, patch: Partial<Pick<ParameterGroup, 'label' | 'linkKeyEdits' | 'collapsed' | 'colorSemantics' | 'colorStrip'>>, undoable = true): void {
  const g = findGroup(groupId);
  if (!g) return;
  // a LOCKED KEYFRAMES group's parameter keeps its label, LINK and colour [0.49.0] — folding it, and its strip, are view, and allowed
  if (Object.keys(patch).some((k) => k !== 'collapsed' && k !== 'colorStrip') && refuseLocked(g.components.map((c) => c.scalarTrackId), `change ${g.label || 'the parameter'}`)) return;
  if (undoable) pushUndo();
  setParamGroups(E.paramGroups.map((x) => {
    if (x.id !== groupId) return x;
    const next = { ...x, ...patch };
    if (!next.colorStrip) delete next.colorStrip;                     // (off is absent: such a project saves as it always did)
    return next;
  }));
}

export function patchComponent(groupId: string, componentId: string, patch: Partial<Pick<ParameterComponent, 'label' | 'constantValue' | 'units' | 'authoredRange'>>): void {
  const g = findGroup(groupId);
  if (!g || !g.components.some((c) => c.id === componentId)) return;
  if (refuseLocked(g.components.filter((c) => c.id === componentId).map((c) => c.scalarTrackId), `change ${g.label || 'the parameter'}`)) return;
  pushUndo();
  const next = { ...patch };
  if (next.constantValue != null) next.constantValue = clamp01(next.constantValue);
  setParamGroups(E.paramGroups.map((x) => (x.id === groupId ? { ...x, components: x.components.map((c) => (c.id === componentId ? { ...c, ...next } : c)) } : x)));
}

// ---------- the color strip [0.65.0] (engine/kfColor.ts) ----------

/** A parameter whose first three lanes can be shown as one color: a color, a vec3 or a vec4. */
export function canStrip(g: ParameterGroup): boolean {
  return PARAMETER_ARITY[g.kind] >= 3;
}
export function hasStrip(g: ParameterGroup): boolean {
  return !!g.colorStrip && canStrip(g);
}
/** Its R, G and B lanes: the first three components, in their order. */
export function colorLanes(g: ParameterGroup): KfTrack[] {
  return g.components.slice(0, 3).map((c) => E.kfTracks.find((t) => t.id === c.scalarTrackId)).filter((t): t is KfTrack => !!t);
}
/** The fourth component's lane, alpha; null for a vec3. */
export function alphaLane(g: ParameterGroup): KfTrack | null {
  const c = g.components[3];
  return (c && E.kfTracks.find((t) => t.id === c.scalarTrackId)) ?? null;
}

/** The group's value now: one number per component, keys or constant, without moods (what the editor shows). */
export function groupTuple(g: ParameterGroup, beat: number): number[] {
  return g.components.map((c) => {
    const tr = E.kfTracks.find((t) => t.id === c.scalarTrackId);
    return tr && tr.keys.length ? sampleKeys(tr.keys, beat, tr.smooth) : c.constantValue;
  });
}

/**
 * KEY ALL: ONE key on every component at the playhead, each ON the curve that component plays
 * (kfEdit.splitSegmentOneKey: the two halves of the segment it lands in take the shapes that best
 * keep the lane as it was — a linear, stepped or flat segment exactly, an eased one within about
 * 0.015 of its rise, a smooth S 0.075 near its ends); before a lane's first key or after its last
 * the key holds that value, and every key written says its mode. It lands where F would (keyframes.insertBeat: with
 * SNAP on the GRID, never more than a beat off — `div` asks for another division, as the PARAMETER dialog's "Key
 * every component here" does for the full GRID at a clicked beat); a component that already has a key within F's
 * near window (a tenth of a beat, half the division at a fine GRID) keeps it; keys elsewhere on any lane are
 * untouched. Returns the keys at that beat, one per component.
 */
export function keyAllComponents(groupId: string, seconds: number, snap: boolean, div?: number): KfPoint[] {
  const g = findGroup(groupId);
  const A = E.A;
  if (!g || !A) return [];
  if (refuseLocked(g.components.map((c) => c.scalarTrackId), `key ${g.label || 'the parameter'}`)) return [];
  const b = insertBeat(secondsToBeat(A, seconds), snap, div);
  const win = insertNear(snap, div);
  const out: KfPoint[] = [];
  let pushed = false;
  for (const c of g.components) {
    const tr = E.kfTracks.find((t) => t.id === c.scalarTrackId);
    if (!tr) continue;
    const near = tr.keys.find((k) => Math.abs(k[0] - b) < win);
    if (near) { out.push(near); continue; }
    if (!pushed) { pushUndo(); pushed = true; }
    // (a mode-less key played the lane default after it — component lanes are smooth — so a LINEAR segment became an S, a STEPPED hold a ramp;
    // and one KEY re-laying an eased segment as fitted keys left about 26 of them per lane, closer together than a cut)
    let key = splitSegmentOneKey(tr, b);
    if (!key) {
      const v = tr.keys.length ? sampleKeys(tr.keys, b, tr.smooth) : c.constantValue;
      key = [b, Math.round(v * 1000) / 1000, modeForNewKey(tr, b)];
      tr.keys.push(key);
      tr.keys.sort((x, y) => x[0] - y[0]);
    }
    out.push(key);
  }
  if (pushed) { bumpKeyframes(); log('info', 'keyframes', `${g.label} keyed @ ${kfTimeLog(b, usePrefs.getState().timeFormat)} · ${out.map((k) => k[1].toFixed(2)).join(' · ')}`); }
  return out;
}

// (read inside the functions below, never at module level: kfEdit imports this module back)
import { CUT_UNIT_BEATS } from './kfEdit';

/**
 * Two keys this close (beats) sit on one beat for LINK: half the editor's 1e-3 grid, so the two keys of a cut
 * a thousandth of a beat wide are two beats, never one (8.001 − 8 is a hair UNDER 1e-3 in floating point: the
 * 0.23.0 tolerance of a thousandth took one key of such a pair for the other).
 */
export const LINK_BEAT_TOL = 5e-4;

/** The first index of `keys` (sorted by beat) whose beat is at least `b`. */
function firstAtOrAfter(keys: readonly KfPoint[], b: number): number {
  let lo = 0, hi = keys.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (keys[m][0] < b) lo = m + 1; else hi = m; }
  return lo;
}

/**
 * The keys of a sorted lane on the beat nearest `b` within LINK_BEAT_TOL — one key, or the keys stacked on
 * that beat (a cut's two), in lane order — as the index range [i0, i1); empty (i0 === i1) when none is that close.
 */
function stackAt(keys: readonly KfPoint[], b: number): [number, number] {
  let at = -1, best = LINK_BEAT_TOL;
  for (let i = firstAtOrAfter(keys, b - LINK_BEAT_TOL); i < keys.length && keys[i][0] < b + LINK_BEAT_TOL; i++) {
    const d = Math.abs(keys[i][0] - b);
    if (d < best) { best = d; at = i; }
  }
  if (at < 0) return [0, 0];
  let i0 = at, i1 = at + 1;
  while (i0 > 0 && Math.abs(keys[i0 - 1][0] - keys[at][0]) < 1e-6) i0--;
  while (i1 < keys.length && Math.abs(keys[i1][0] - keys[at][0]) < 1e-6) i1++;
  return [i0, i1];
}

/**
 * The cut unit holding keys[i] — kfEdit's: a run of keys within CUT_UNIT_BEATS of the run's first key, the runs
 * laid from the left. (A key a whole unit after the one before it always starts a run: the walk back stops there.)
 */
function cutUnitAt(keys: readonly KfPoint[], i: number): number[] {
  let s = i;
  while (s > 0 && keys[s][0] - keys[s - 1][0] < CUT_UNIT_BEATS) s--;
  let unit: number[] = [];
  for (let j = s; j < keys.length; j++) {
    if (unit.length && keys[j][0] - keys[unit[0]][0] < CUT_UNIT_BEATS) { unit.push(j); continue; }
    if (j > i) break;
    unit = [j];
  }
  return unit;
}

/**
 * LINK — the one rule every linked time edit follows: a drag, the transform box, the arrows, REVERSE, SPREAD,
 * QUANTIZE and the inspector's BEAT. `key`, on component L (`trackId`), moves — with the keys of `moving`, every
 * key of any lane that moves in the same edit (by default `key` alone). On each other component S of its
 * parameter it takes along:
 *  - the key at the same beat: the nearest within LINK_BEAT_TOL (a cut a thousandth of a beat wide never matches
 *    its partner); of keys stacked on that beat, the one of the same rank as `key` on L — first with first, second
 *    with second (S's last when it holds fewer there);
 *  - that key's cut partners (its cut unit on S) only where L has NO key at the partner's beat — S's cut travels
 *    whole — or where L's key there (of a stack, the one of the partner's rank) moves too. Where L keeps a key
 *    standing at that beat, S keeps its own there as well: a vector keyed with the same cut on every component,
 *    one key of it moved, stays one vector.
 * Keys of `moving` are never returned (they move already); independent keys elsewhere never move. Nothing while
 * the parameter does not LINK its edits.
 */
export function linkedKeys(trackId: string, key: KfPoint, moving: ReadonlySet<KfPoint> = new Set([key])): { tr: KfTrack; key: KfPoint }[] {
  const own = ownerOfTrack(trackId);
  if (!own || !own.group.linkKeyEdits) return [];
  const lane = E.kfTracks.find((t) => t.id === trackId);
  if (!lane) return [];
  const [m0, m1] = stackAt(lane.keys, key[0]);
  let rank = 0;
  for (let i = m0; i < m1; i++) if (lane.keys[i] === key) rank = i - m0;
  const out: { tr: KfTrack; key: KfPoint }[] = [];
  const seen = new Set<KfPoint>();
  for (const c of own.group.components) {
    if (c.scalarTrackId === trackId) continue;
    const tr = E.kfTracks.find((t) => t.id === c.scalarTrackId);
    if (!tr) continue;
    const [s0, s1] = stackAt(tr.keys, key[0]);
    if (s0 === s1) continue;
    const match = Math.min(s0 + rank, s1 - 1);
    for (const j of cutUnitAt(tr.keys, match)) {
      const k = tr.keys[j];
      if (moving.has(k) || seen.has(k)) continue;
      if (j !== match) {
        // a partner: L's own key at its beat, standing still, keeps it where it is
        const [p0] = stackAt(tr.keys, k[0]);
        const [l0, l1] = stackAt(lane.keys, k[0]);
        if (l0 < l1 && !moving.has(lane.keys[Math.min(l0 + (j - p0), l1 - 1)])) continue;
      }
      seen.add(k);
      out.push({ tr, key: k });
    }
  }
  return out;
}

/**
 * linkedKeys for keys moving together (a selection dragged, stretched, nudged, quantised): every other component
 * key that comes along, once, with its lane — none of `keys` themselves.
 */
export function linkedKeysOf(keys: Iterable<KfPoint>): { tr: KfTrack; key: KfPoint }[] {
  const moving = new Set(keys);
  const out: { tr: KfTrack; key: KfPoint }[] = [];
  if (!moving.size) return out;
  const seen = new Set<KfPoint>();
  for (const tr of E.kfTracks) {
    if (!tr.keys.some((k) => moving.has(k)) || !ownerOfTrack(tr.id)?.group.linkKeyEdits) continue;
    for (const k of tr.keys) {
      if (!moving.has(k)) continue;
      for (const l of linkedKeys(tr.id, k, moving)) if (!seen.has(l.key)) { seen.add(l.key); out.push(l); }
    }
  }
  return out;
}

// ---------- the row projection ----------

/**
 * A KEYFRAMES group's header [0.49.0] (kfGroups.ts): a slim strip, the lanes inside it (any depth) following unless it
 * is collapsed. `tracks` = every lane inside it, its sub-groups' too; `locked` / `muted` = its own flag or one above it.
 */
export type KfFolderRow = { kind: 'folder'; folder: KfGroup; depth: number; tracks: KfTrack[]; collapsed: boolean; locked: boolean; muted: boolean };

/**
 * `depth`: how many KEYFRAMES groups the row sits in (0 = the top level) — the list indents by it. `locked` / `muted`:
 * a group the row sits in, at any depth, LOCKs or MUTEs it (absent = neither).
 */
export type KfRow =
  | { kind: 'group'; group: ParameterGroup; tracks: KfTrack[]; collapsed: boolean; depth?: number; locked?: boolean; muted?: boolean }
  | { kind: 'track'; track: KfTrack; index: number; group?: ParameterGroup; component?: ParameterComponent; componentIndex?: number; depth?: number; locked?: boolean; muted?: boolean }
  | KfFolderRow;

/**
 * The rows KEYFRAMES shows, in order — the one list the sidebar, the canvas, scrolling, hit
 * testing and selection all read. Lanes appear in `kfTracks` order; a group's header sits where
 * its first lane is and its lanes follow in component order (none when collapsed). A one-lane
 * float has no header row of its own: the lane row carries the parameter.
 *
 * KEYFRAMES groups [0.49.0] wrap that list: a group's header (a `folder` row) sits where its first lane is, its lanes,
 * parameters and sub-groups follow (none when it is collapsed), and a song with no group gets exactly the rows it always
 * had. SHOW ONLY (`soloGroup`) keeps one group's header and what is inside it; EXPAND (`solo`, one lane) wins over it.
 */
export function kfRows(tracks: readonly KfTrack[] = E.kfTracks, groups: readonly ParameterGroup[] = E.paramGroups, solo: string | null = E.kfSolo, folders: readonly KfGroup[] = E.kfGroups, soloGroup: string | null = E.kfSoloGroup): KfRow[] {
  // EXPAND: one lane shown alone — its row only (a component keeps its group and label, the header stays out of the way)
  if (solo) {
    const one = tracks.findIndex((t) => t.id === solo);
    if (one >= 0) {
      const own = ownerOfTrack(solo, groups);
      const ci = own ? own.group.components.findIndex((c) => c.scalarTrackId === solo) : -1;
      const flags = folders.length ? laneFlags(solo, tracks, folders, groups) : {};
      return [own && ci >= 0 ? { kind: 'track', track: tracks[one], index: one, group: own.group, component: own.group.components[ci], componentIndex: ci, ...flags } : { kind: 'track', track: tracks[one], index: one, ...flags }];
    }
  }
  const indexOf = new Map(tracks.map((t, i) => [t.id, i]));
  const byId = new Map(tracks.map((t) => [t.id, t]));
  // a lane or a parameter's lanes: the rows they have always had, at a depth, with the flags of the groups above them
  const blockRows = (ids: readonly string[], rows: KfRow[], depth: number, locked: boolean, muted: boolean) => {
    const extra = { ...(depth ? { depth } : {}), ...(locked ? { locked } : {}), ...(muted ? { muted } : {}) };
    const first = byId.get(ids[0]);
    if (!first) return;
    const index = indexOf.get(first.id) ?? 0;
    const own = ownerOfTrack(first.id, groups);
    if (!own) { rows.push({ kind: 'track', track: first, index, ...extra }); return; }
    const lanes = own.group.components.map((c) => byId.get(c.scalarTrackId)).filter((t): t is KfTrack => !!t);
    if (own.group.components.length === 1) { rows.push({ kind: 'track', track: lanes[0], index: indexOf.get(lanes[0].id) ?? index, group: own.group, component: own.group.components[0], componentIndex: 0, ...extra }); return; }
    const collapsed = !!own.group.collapsed;
    rows.push({ kind: 'group', group: own.group, tracks: lanes, collapsed, ...extra });
    if (!collapsed) own.group.components.forEach((c, ci) => { const t = lanes.find((x) => x.id === c.scalarTrackId); if (t) rows.push({ kind: 'track', track: t, index: indexOf.get(t.id) ?? index, group: own.group, component: c, componentIndex: ci, ...extra }); });
  };
  // (the active song's tree is kept between changes once it has groups: kfRows runs for every hit test and frame)
  const tree = folders.length && tracks === E.kfTracks && folders === E.kfGroups && groups === E.paramGroups ? activeGroupTree().tree : groupTree(tracks, folders, groups);
  const rows: KfRow[] = [];
  const walk = (items: readonly KfGroupItem[], depth: number, locked: boolean, muted: boolean) => {
    for (const it of items) {
      if (it.kind === 'block') { blockRows(it.ids, rows, depth, locked, muted); continue; }
      const lock = locked || !!it.group.locked, mute = muted || !!it.group.muted;
      const collapsed = !!it.group.collapsed;
      rows.push({ kind: 'folder', folder: it.group, depth, tracks: treeLaneOrder(it.children).map((id) => byId.get(id)!).filter(Boolean), collapsed, locked: lock, muted: mute });
      if (!collapsed) walk(it.children, depth + 1, lock, mute);
    }
  };
  const alone = soloGroup ? tree.groups.get(soloGroup) : undefined;
  if (alone) {
    // SHOW ONLY: the group as the top of the list — its flags still those of every group above it
    const chain = groupChain(soloGroup, folders);
    const above = chain.slice(0, -1);
    walk([alone.item], 0, above.some((g) => g.locked), above.some((g) => g.muted));
    return rows;
  }
  walk(tree.items, 0, false, false);
  return rows;
}

/** A lane's LOCK / MUTE as a row carries it (EXPAND's one row). */
function laneFlags(trackId: string, tracks: readonly KfTrack[], folders: readonly KfGroup[], groups: readonly ParameterGroup[]): { depth?: number; locked?: boolean; muted?: boolean } {
  const locked = !!laneFlaggedBy(trackId, 'locked', tracks, folders, groups);
  const muted = !!laneFlaggedBy(trackId, 'muted', tracks, folders, groups);
  return { ...(locked ? { locked } : {}), ...(muted ? { muted } : {}) };
}

export const KF_GROUP_ROW_PX = 22;

/** A parameter's header with its COLOR STRIP on [0.65.0], open or collapsed: room for the header's line and the strip. */
export const KF_STRIP_ROW_PX = 44;

/** A row of a height of its own: an open parameter's header, one with its strip on, a KEYFRAMES group's header. */
export function isSlimRow(r: KfRow): boolean {
  return r.kind === 'folder' || (r.kind === 'group' && (!r.collapsed || hasStrip(r.group)));
}
/** That height, KF_GROUP_ROW_PX but for a strip. */
const slimPx = (r: KfRow) => (r.kind === 'group' && hasStrip(r.group) ? KF_STRIP_ROW_PX : KF_GROUP_ROW_PX);
const slimTotal = (rows: readonly KfRow[]) => rows.reduce((s, r) => s + (isSlimRow(r) ? slimPx(r) : 0), 0);
export const KF_MIN_ROW_PX = 46;
/** a lane made smaller than normal never goes under this (its name still fits on one line, a key still has room to move) */
export const KF_MIN_LANE_PX = 30;
/** the same range SIGNAL NOTES allows its rows */
export const KF_LANE_MIN_WEIGHT = 0.5;
export const KF_LANE_MAX_WEIGHT = 6;

/** A lane's row weight: 1 unless the user made it taller or shorter (KfTrack.h, 0.5–6). */
export function kfLaneWeight(tr: { h?: number } | undefined): number {
  const w = tr?.h ?? 1;
  return Number.isFinite(w) && w > 0 ? Math.max(KF_LANE_MIN_WEIGHT, Math.min(KF_LANE_MAX_WEIGHT, w)) : 1;
}

/**
 * The weight that gives one lane a row `targetH` px tall, the other rows keeping their weights —
 * so a dragged lower edge stays under the pointer although the other rows give way. Inverse of
 * layoutKfRows: while the rows fit the panel they share it (the others shrink as this one grows);
 * once a normal row would drop under KF_MIN_ROW_PX, a weight-1 row is that tall and the list scrolls.
 */
export function kfWeightForHeight(rows: readonly KfRow[], trackId: string, targetH: number, availH: number): number {
  const self = rows.find((r) => r.kind === 'track' && r.track.id === trackId);
  const current = self && self.kind === 'track' ? kfLaneWeight(self.track) : 1;
  if (rows.length === 1 && self) return current;                      // one lane laid out alone fills the panel whatever it weighs (layoutKfRows' `alone`)
  const others = rows.reduce((s, r) => s + (r === self || isSlimRow(r) ? 0 : r.kind === 'track' ? kfLaneWeight(r.track) : 1), 0);
  const avail = availH - slimTotal(rows);
  const clamp = (w: number) => Math.max(KF_LANE_MIN_WEIGHT, Math.min(KF_LANE_MAX_WEIGHT, w));
  // past the fit: a normal row is KF_MIN_ROW_PX, so the weight is simply the height over it
  const scrolled = targetH / KF_MIN_ROW_PX;
  if (avail / (others + scrolled) <= KF_MIN_ROW_PX) return clamp(scrolled);
  // inside the fit: h = avail · w / (others + w)
  if (others > 0 && targetH < avail) return clamp((targetH * others) / (avail - targetH));
  return current;                                                     // one lane on its own fills the panel whatever its weight
}

export interface KfRowLayout {
  rows: (KfRow & { y: number; h: number })[];
  contentH: number;
  scrollMax: number;
  /** the height of a weight-1 lane row */
  unit: number;
}

/**
 * Pixel layout of the rows inside `availH`: a group header is a slim strip (a collapsed one a
 * full row, since it draws its lanes overlaid), lane rows share what is left by their weight
 * (KfTrack.h) — a normal lane never goes under KF_MIN_ROW_PX, a smaller one never under
 * KF_MIN_LANE_PX — past that the list scrolls (E.kfScrollY).
 */
export function layoutKfRows(rows: readonly KfRow[], availH: number): KfRowLayout {
  const weight = (r: KfRow) => (r.kind === 'track' ? kfLaneWeight(r.track) : 1);
  const full = rows.reduce((s, r) => s + (isSlimRow(r) ? 0 : weight(r)), 0);
  const fit = full > 0 ? (availH - slimTotal(rows)) / full : 0;
  const rowH = Math.max(KF_MIN_ROW_PX, fit);
  // one lane on its own (EXPAND, or a song with one lane) fills the panel: its weight has nothing to share
  const alone = rows.length === 1 && rows[0].kind === 'track';
  let y = 0;
  const out = rows.map((r) => {
    const h = isSlimRow(r) ? slimPx(r) : alone ? Math.max(KF_MIN_ROW_PX, availH) : Math.max(KF_MIN_LANE_PX, rowH * weight(r));
    const placed = { ...r, y, h };
    y += h;
    return placed;
  });
  return { rows: out, contentH: y, scrollMax: Math.max(0, y - availH), unit: rowH };
}
