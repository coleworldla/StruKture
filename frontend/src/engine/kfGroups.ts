/**
 * KEYFRAMES groups [0.49.0] — the tree of a song's lane folders (state.ts KfGroup), read-only and pure: who sits where,
 * in what order, and whether a lane is LOCKED or MUTED by a group it sits in. The edits (with their undo steps and LOG
 * lines) are kfGroupEdits.ts; the rows KEYFRAMES draws are parameterGroups.kfRows, which reads the tree from here.
 *
 * A lane names its group (KfTrack.group). A vec2 / vec3 / colour parameter is one BLOCK: it sits in the group of its
 * first component's lane, whatever its other lanes say (GROUP AS files them all there). An id no group has — a lane copied from another
 * song, a group removed by a build that did not know it — is the top level. A group whose parent is gone, or whose
 * parents loop back to it, sits at the top level too. Nothing here writes: a song saved by 0.48 opens exactly as it was.
 *
 * Order: everything sits where its first lane is in the song's lane order (as a parameter's header always has), so the
 * lane order alone orders the tree and a group needs no order field. A group with no lane in it, at any depth, sits
 * after its filled siblings, in the order the groups were made. The edits keep the lane order in tree order.
 *
 * Only this module, ./state and the LOG are imported: routing (MUTE), the row projection and the editor all read it.
 */
import { allSongData, E, type KfGroup, type KfPoint, type KfTrack, type ParameterGroup } from './state';
import { log } from '@/log/log';

/** The colours a new group takes in turn (as they look in DARK — the skin maps them). */
export const KF_GROUP_COLORS = ['#7dd8ff', '#ff8a3d', '#6ee7b7', '#b48cff', '#ffc94d', '#ff4d8f', '#e8a94e', '#9aa7ff'];

/** One item of a container (the top level or a group): a lane or a parameter's lanes (a block), or a group. */
export type KfGroupItem =
  | { kind: 'block'; ids: string[]; first: number }
  | { kind: 'group'; group: KfGroup; first: number; children: KfGroupItem[] };

export interface KfGroupTree {
  /** the top level, in order */
  items: KfGroupItem[];
  /** every group placed, by id — its item, its depth (0 = top level) and its resolved parent */
  groups: Map<string, { item: Extract<KfGroupItem, { kind: 'group' }>; depth: number; parent: string | null }>;
  /** each lane's group, resolved (null = top level) — a parameter's lanes all say its block's group */
  laneGroup: Map<string, string | null>;
}

/**
 * Each group's parent as it is placed: its own `parent` when that group exists and the chain up from it never comes
 * back round, else null (the top level). A loop is broken at the group the walk started from, so every group of a
 * loop lands at the top level and none is lost.
 */
export function resolvedParents(groups: readonly KfGroup[]): Map<string, string | null> {
  const byId = new Map<string, KfGroup>();
  for (const g of groups) if (g && typeof g.id === 'string' && !byId.has(g.id)) byId.set(g.id, g);
  const out = new Map<string, string | null>();
  for (const g of byId.values()) {
    let p = typeof g.parent === 'string' && byId.has(g.parent) && g.parent !== g.id ? g.parent : null;
    // walk up: a chain longer than the groups there are, or one that meets this group again, is a loop
    const seen = new Set<string>([g.id]);
    for (let at = p; at; ) {
      if (seen.has(at) || seen.size > byId.size) { p = null; break; }
      seen.add(at);
      const up = byId.get(at)!.parent;
      at = typeof up === 'string' && byId.has(up) ? up : null;
    }
    out.set(g.id, p);
  }
  return out;
}

/**
 * The song's lanes as BLOCKS in lane order: a lane on its own, or a parameter's lanes in component order, placed at
 * its first lane — the one rule kfRows and laneBlocks follow too.
 */
export function laneBlocksInOrder(tracks: readonly KfTrack[], params: readonly ParameterGroup[]): { ids: string[]; first: number }[] {
  const ownerOf = new Map<string, ParameterGroup>();
  for (const p of params) for (const c of p.components) if (!ownerOf.has(c.scalarTrackId)) ownerOf.set(c.scalarTrackId, p);
  const has = new Set(tracks.map((t) => t.id));
  const placed = new Set<string>();
  const out: { ids: string[]; first: number }[] = [];
  tracks.forEach((tr, i) => {
    if (placed.has(tr.id)) return;
    const own = ownerOf.get(tr.id);
    const ids = own ? own.components.map((c) => c.scalarTrackId).filter((id) => has.has(id) && !placed.has(id)) : [tr.id];
    if (!ids.includes(tr.id)) ids.unshift(tr.id);
    for (const id of ids) placed.add(id);
    out.push({ ids, first: i });
  });
  return out;
}

/** The tree of the song's groups and lanes, in the order KEYFRAMES shows them. */
export function groupTree(tracks: readonly KfTrack[] = E.kfTracks, groups: readonly KfGroup[] = E.kfGroups, params: readonly ParameterGroup[] = E.paramGroups): KfGroupTree {
  const parents = resolvedParents(groups);
  const nodes = new Map<string, Extract<KfGroupItem, { kind: 'group' }>>();
  const order: string[] = [];
  for (const g of groups) if (parents.has(g.id) && !nodes.has(g.id)) { nodes.set(g.id, { kind: 'group', group: g, first: Infinity, children: [] }); order.push(g.id); }
  const byId = new Map(tracks.map((t) => [t.id, t]));
  const laneGroup = new Map<string, string | null>();
  const top: KfGroupItem[] = [];
  for (const b of laneBlocksInOrder(tracks, params)) {
    const named = byId.get(b.ids[0])?.group;
    const at = typeof named === 'string' && nodes.has(named) ? named : null;
    for (const id of b.ids) laneGroup.set(id, at);
    const item: KfGroupItem = { kind: 'block', ids: b.ids, first: b.first };
    (at ? nodes.get(at)!.children : top).push(item);
    // the group sits where its first lane is — and so does every group above it
    for (let g: string | null = at; g; g = parents.get(g) ?? null) { const n = nodes.get(g)!; if (b.first < n.first) n.first = b.first; else break; }
  }
  // (the first lane of every ancestor was raised on the way up — a group is never earlier than one of its lanes)
  for (const id of order) {
    const p = parents.get(id) ?? null;
    (p ? nodes.get(p)!.children : top).push(nodes.get(id)!);
  }
  // a stable sort by the first lane: filled items by where they start, empty groups after them in the order they were made
  const sortItems = (list: KfGroupItem[]) => {
    const keyed = list.map((it, i) => ({ it, i }));
    keyed.sort((a, b) => (a.it.first === b.it.first ? a.i - b.i : a.it.first - b.it.first));
    list.length = 0;
    for (const k of keyed) list.push(k.it);
    for (const it of list) if (it.kind === 'group') sortItems(it.children);
  };
  sortItems(top);
  const placed = new Map<string, { item: Extract<KfGroupItem, { kind: 'group' }>; depth: number; parent: string | null }>();
  const walk = (list: KfGroupItem[], depth: number, parent: string | null) => {
    for (const it of list) if (it.kind === 'group') { placed.set(it.group.id, { item: it, depth, parent }); walk(it.children, depth + 1, it.group.id); }
  };
  walk(top, 0, null);
  return { items: top, groups: placed, laneGroup };
}

/** The lane ids of a tree's items in display order (depth first) — the lane order the edits keep. */
export function treeLaneOrder(items: readonly KfGroupItem[]): string[] {
  const out: string[] = [];
  const walk = (list: readonly KfGroupItem[]) => { for (const it of list) { if (it.kind === 'block') out.push(...it.ids); else walk(it.children); } };
  walk(items);
  return out;
}

/** Every lane id inside a group, its sub-groups' included, in display order. */
export function lanesInGroup(groupId: string, tree: KfGroupTree = groupTree()): string[] {
  const at = tree.groups.get(groupId);
  return at ? treeLaneOrder(at.item.children) : [];
}

/** The group and every group inside it, at any depth (the group first). */
export function groupAndBelow(groupId: string, tree: KfGroupTree = groupTree()): KfGroup[] {
  const at = tree.groups.get(groupId);
  if (!at) return [];
  const out: KfGroup[] = [];
  const walk = (it: Extract<KfGroupItem, { kind: 'group' }>) => { out.push(it.group); for (const c of it.children) if (c.kind === 'group') walk(c); };
  walk(at.item);
  return out;
}

/** The groups from the top level down to this one (itself last); [] for a group that is not there. */
export function groupChain(groupId: string | null | undefined, groups: readonly KfGroup[] = E.kfGroups): KfGroup[] {
  if (!groupId) return [];
  const parents = resolvedParents(groups);
  if (!parents.has(groupId)) return [];
  const byId = new Map(groups.map((g) => [g.id, g]));
  const out: KfGroup[] = [];
  for (let at: string | null = groupId; at; at = parents.get(at) ?? null) out.unshift(byId.get(at)!);
  return out;
}

/** "LIGHTING › MOVERS" — a group's path, as the menus and the LOG write it. */
export function groupPath(groupId: string | null | undefined, groups: readonly KfGroup[] = E.kfGroups): string {
  return groupChain(groupId, groups).map((g) => groupName(g)).join(' › ');
}

/** A group's name as shown: its own, else GROUP. */
export function groupName(g: Pick<KfGroup, 'name'> | undefined): string {
  return g?.name.trim() || 'GROUP';
}

/** The group a lane sits in, resolved (a parameter's lanes: its block's), or null at the top level. */
// ---------- the active song's tree, kept while nothing changes ----------

let rev = 0;
/**
 * Every lane or group change of the active song comes through here (keyframes.ts bumpKeyframes and refreshKeyframes): the
 * kept tree is built again on the next read. Installing other arrays (a song switch, an undo, a project opened) is seen
 * by their identity.
 */
export function bumpGroupsRev(): void { rev++; }

interface ActiveTree { rev: number; tracks: readonly KfTrack[]; groups: readonly KfGroup[]; params: readonly ParameterGroup[]; shape: string; tree: KfGroupTree; locked: Map<string, KfGroup>; muted: Map<string, KfGroup> }
/** a lane pushed or spliced in place, with no bump yet, changes this (the count and the lanes at either end) */
const shapeOf = (t: readonly KfTrack[]) => `${t.length}|${t[0]?.id ?? ''}|${t[t.length - 1]?.id ?? ''}`;
let kept: ActiveTree | null = null;

/**
 * The active song's tree and, per lane, the group that LOCKS or MUTES it — built once per change, not per question: the
 * routing tick asks about every lane route every frame, and a selection about every lane. Read only: never change it.
 */
export function activeGroupTree(): ActiveTree {
  if (kept && kept.rev === rev && kept.tracks === E.kfTracks && kept.groups === E.kfGroups && kept.params === E.paramGroups && kept.shape === shapeOf(E.kfTracks)) return kept;
  const tree = groupTree();
  const locked = new Map<string, KfGroup>(), muted = new Map<string, KfGroup>();
  if (E.kfGroups.some((g) => g.locked || g.muted)) {
    const parents = resolvedParents(E.kfGroups);
    const byId = new Map(E.kfGroups.map((g) => [g.id, g]));
    const top = new Map<string, { locked?: KfGroup; muted?: KfGroup }>();
    // the highest group on each group's chain with the flag on (a chain is walked once per group)
    const flagsOf = (id: string): { locked?: KfGroup; muted?: KfGroup } => {
      const have = top.get(id);
      if (have) return have;
      const up = parents.get(id) ?? null;
      const above = up ? flagsOf(up) : {};
      const g = byId.get(id)!;
      const out = { locked: above.locked ?? (g.locked ? g : undefined), muted: above.muted ?? (g.muted ? g : undefined) };
      top.set(id, out);
      return out;
    };
    for (const [lane, g] of tree.laneGroup) {
      if (!g) continue;
      const f = flagsOf(g);
      if (f.locked) locked.set(lane, f.locked);
      if (f.muted) muted.set(lane, f.muted);
    }
  }
  kept = { rev, tracks: E.kfTracks, groups: E.kfGroups, params: E.paramGroups, shape: shapeOf(E.kfTracks), tree, locked, muted };
  return kept;
}

const isActive = (tracks: readonly KfTrack[], groups: readonly KfGroup[], params: readonly ParameterGroup[]) => tracks === E.kfTracks && groups === E.kfGroups && params === E.paramGroups;

export function groupOfLane(trackId: string, tracks: readonly KfTrack[] = E.kfTracks, groups: readonly KfGroup[] = E.kfGroups, params: readonly ParameterGroup[] = E.paramGroups): string | null {
  if (!groups.length) return null;
  const tree = isActive(tracks, groups, params) ? activeGroupTree().tree : groupTree(tracks, groups, params);
  return tree.laneGroup.get(trackId) ?? null;
}

/**
 * The group that LOCKS (`flag` 'locked') or MUTES ('muted') a lane: the highest group on its chain with the flag on —
 * a lane in LIGHTING › MOVERS is locked by LIGHTING's lock as well as by MOVERS'. Undefined when none does. Fast with no
 * group carrying the flag (the routing tick asks for every lane route, every frame).
 */
export function laneFlaggedBy(trackId: string, flag: 'locked' | 'muted', tracks: readonly KfTrack[] = E.kfTracks, groups: readonly KfGroup[] = E.kfGroups, params: readonly ParameterGroup[] = E.paramGroups): KfGroup | undefined {
  if (!groups.length || !groups.some((g) => g[flag])) return undefined;
  if (isActive(tracks, groups, params)) return activeGroupTree()[flag].get(trackId);
  const at = groupOfLane(trackId, tracks, groups, params);
  return groupChain(at, groups).find((g) => g[flag]);
}

/** A lane a LOCKed group holds: it takes no edit. */
export function laneLocked(trackId: string): boolean {
  return !!laneFlaggedBy(trackId, 'locked');
}

/**
 * The guard every lane writer asks before it writes [0.49.0]: true — and one LOG warning naming the lanes and the group
 * that locks them — when any of these lanes sits in a LOCKed group; then nothing is written. `what` says what was
 * refused ("add a key", "GENERATOR APPLY").
 */
export function refuseLocked(lanes: Iterable<KfTrack | string>, what: string): boolean {
  if (!E.kfGroups.some((g) => g.locked)) return false;
  const hit: { name: string; by: KfGroup; home: string | null }[] = [];
  for (const l of lanes) {
    const tr = typeof l === 'string' ? E.kfTracks.find((t) => t.id === l) : l;
    if (!tr) continue;
    const by = laneFlaggedBy(tr.id, 'locked');
    if (by) hit.push({ name: tr.name.trim() || '(unnamed)', by, home: groupOfLane(tr.id) });
  }
  if (!hit.length) return false;
  const names = hit.slice(0, 3).map((h) => h.name).join(', ') + (hit.length > 3 ? `, +${hit.length - 3}` : '');
  // (the group the lane is in, and the group above it whose LOCK reaches it when that is another one)
  const { by, home } = hit[0];
  log('warn', 'keyframes', `${what}: refused — ${names} ${hit.length === 1 ? 'sits' : 'sit'} in ${groupPath(home)}, which is LOCKED${home !== by.id ? ` (by ${groupPath(by.id)})` : ''} · unlock it to edit`);
  return true;
}

/** A lane a MUTEd group holds: routes reading it send nothing. */
export function laneMuted(trackId: string): boolean {
  return !!laneFlaggedBy(trackId, 'muted');
}

/** A song's lanes, groups and parameters: the active song's as they are now, another's from its data. */
function songArrays(songId: string | null): { tracks: readonly KfTrack[]; groups: readonly KfGroup[]; params: readonly ParameterGroup[] } {
  const d = songId && songId !== E.songId ? allSongData().get(songId) : undefined;
  return d ? { tracks: d.kfTracks, groups: d.kfGroups ?? [], params: d.paramGroups } : { tracks: E.kfTracks, groups: E.kfGroups, params: E.paramGroups };
}

/**
 * The lanes of `songId` a LOCKED group there holds that `next` (the song's lanes as a whole-lane writer would leave them:
 * a template, a restored snapshot) changes or leaves out — by their names. [] when none: the writer may go ahead. A lane's
 * group is not compared (its place in the tree is the song's own).
 */
export function lockedLanesChanged(songId: string | null, next: readonly KfTrack[]): string[] {
  const s = songArrays(songId);
  if (!s.groups.some((g) => g.locked)) return [];
  const after = new Map(next.map((t) => [t.id, t]));
  const plain = (t: KfTrack) => JSON.stringify({ ...t, group: undefined });
  return s.tracks.filter((t) => laneFlaggedBy(t.id, 'locked', s.tracks, s.groups, s.params))
    .filter((t) => { const n = after.get(t.id); return !n || plain(n) !== plain(t); })
    .map((t) => t.name.trim() || '(unnamed)');
}

/** Of these lanes of `songId`, the names of those a LOCKED group there holds. */
export function lockedLaneNames(songId: string | null, ids: Iterable<string>): string[] {
  const s = songArrays(songId);
  if (!s.groups.some((g) => g.locked)) return [];
  const want = new Set(ids);
  return s.tracks.filter((t) => want.has(t.id) && laneFlaggedBy(t.id, 'locked', s.tracks, s.groups, s.params)).map((t) => t.name.trim() || '(unnamed)');
}

/** The lanes of the active song a LOCKed group holds (empty, at once, with no lock on). */
export function lockedLaneIds(): Set<string> {
  if (!E.kfGroups.some((g) => g.locked)) return new Set();
  return new Set(activeGroupTree().locked.keys());
}

/**
 * The keys of the active song's LOCKED lanes (an empty set, at once, with no lock on) — what a selection may never hold.
 */
export function lockedKeys(): Set<KfPoint> {
  const out = new Set<KfPoint>();
  if (!E.kfGroups.some((g) => g.locked)) return out;
  const ids = activeGroupTree().locked;
  for (const t of E.kfTracks) if (ids.has(t.id)) for (const k of t.keys) out.add(k);
  return out;
}

/** A group that is, or sits inside, a group with the flag on (a sub-group of a LOCKED group is locked too). */
export function groupFlaggedBy(groupId: string, flag: 'locked' | 'muted', groups: readonly KfGroup[] = E.kfGroups): KfGroup | undefined {
  return groupChain(groupId, groups).find((g) => g[flag]);
}

/** A group hidden by a collapsed group above it (its header is not drawn). */
export function groupHidden(groupId: string, groups: readonly KfGroup[] = E.kfGroups): boolean {
  return groupChain(groupId, groups).slice(0, -1).some((g) => g.collapsed);
}

/**
 * Groups as they may be installed for a set of lanes (a project or song record opened, a template applied): a group must
 * be an object with a string id, ids are unique (a later twin gets a fresh one), names and colours are strings, and the
 * flags are booleans or absent. A parent that is not there, or one that loops, is dropped (the group goes to the top
 * level). A lane naming a group that is not there loses the name (the top level). Returns the groups, and changes the
 * lanes' `group` in place — the lanes handed in are the song's own copies.
 */
export function sanitizeKfGroups(groups: unknown, tracks: KfTrack[]): KfGroup[] {
  const out: KfGroup[] = [];
  const ids = new Set<string>();
  if (Array.isArray(groups)) {
    for (const g of groups as Partial<KfGroup>[]) {
      if (!g || typeof g !== 'object' || typeof g.id !== 'string' || !g.id || ids.has(g.id)) continue;
      ids.add(g.id);
      const clean: KfGroup = { id: g.id, name: typeof g.name === 'string' ? g.name : '', color: typeof g.color === 'string' && /^#[0-9a-f]{6}$/i.test(g.color) ? g.color : KF_GROUP_COLORS[out.length % KF_GROUP_COLORS.length] };
      if (typeof g.parent === 'string' && g.parent) clean.parent = g.parent;
      if (g.collapsed === true) clean.collapsed = true;
      if (g.locked === true) clean.locked = true;
      if (g.muted === true) clean.muted = true;
      out.push(clean);
    }
  }
  const parents = resolvedParents(out);
  for (const g of out) { const p = parents.get(g.id); if (p) g.parent = p; else delete g.parent; }
  for (const t of tracks) if (t.group !== undefined && (typeof t.group !== 'string' || !ids.has(t.group))) delete t.group;
  return out;
}

/**
 * The groups a song keeps when lanes arrive from another song (TRANSFER WORK): `mine`, plus every group of `theirs` a
 * lane of `tracks` names that `mine` has not, with each group above it (by id, a copy each). The same array when
 * nothing arrives.
 */
export function carryKfGroups(mine: readonly KfGroup[], theirs: readonly KfGroup[], tracks: readonly KfTrack[]): KfGroup[] {
  const have = new Set(mine.map((g) => g.id));
  const add: KfGroup[] = [];
  for (const t of tracks) {
    if (!t.group || have.has(t.group)) continue;
    // (its name, colour, place and folding — not its LOCK or MUTE: what this song sends is its own, as COPY GROUPS does)
    for (const g of groupChain(t.group, theirs)) if (!have.has(g.id)) { have.add(g.id); const c = { ...g }; delete c.locked; delete c.muted; add.push(c); }
  }
  if (!add.length) return mine as KfGroup[];
  // (in the order they were made there: a group before the groups inside it)
  const order = new Map(theirs.map((g, i) => [g.id, i]));
  add.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  return [...mine, ...add];
}

/** A lane (a parameter's lanes come with it) or a group, as the moves name them. */
export type KfItemRef = { lane: string } | { group: string };

/** The list an item sits in (the top level, or its group's children) and where in it — undefined when it is not there. */
function containerOf(tree: KfGroupTree, ref: KfItemRef): { list: KfGroupItem[]; at: number } | undefined {
  const find = (list: KfGroupItem[]): { list: KfGroupItem[]; at: number } | undefined => {
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      if ('lane' in ref ? it.kind === 'block' && it.ids.includes(ref.lane) : it.kind === 'group' && it.group.id === ref.group) return { list, at: i };
      if (it.kind === 'group') { const r = find(it.children); if (r) return r; }
    }
    return undefined;
  };
  return find(tree.items);
}

/**
 * One place up (−1) or down (+1) among the item's siblings — what Move up / Move down do: a lane, a parameter or a group
 * with lanes trades places with the next filled item of its group (or the top level), and the result is the song's new
 * lane order; it never leaves its group (Move to group does that). A group with no lane in it moves among the other empty
 * groups there (they all sit after the filled ones) and the result is the groups in their new order. Null at either end.
 * With no group in the song, exactly the block move KEYFRAMES always made (kfEdit.moveLane).
 */
export function moveInTree(ref: KfItemRef, dir: -1 | 1, tracks: readonly KfTrack[] = E.kfTracks, groups: readonly KfGroup[] = E.kfGroups, params: readonly ParameterGroup[] = E.paramGroups): { order: string[] } | { groups: KfGroup[] } | null {
  const tree = groupTree(tracks, groups, params);
  const found = containerOf(tree, ref);
  if (!found) return null;
  const { list, at } = found;
  const item = list[at];
  const filled = (it: KfGroupItem) => it.first !== Infinity;
  if (filled(item)) {
    const peers = list.map((it, i) => ({ it, i })).filter((p) => filled(p.it));
    const k = peers.findIndex((p) => p.i === at);
    const to = peers[k + dir];
    if (!to) return null;
    [list[at], list[to.i]] = [list[to.i], list[at]];
    return { order: treeLaneOrder(tree.items) };
  }
  const empties = list.filter((it): it is Extract<KfGroupItem, { kind: 'group' }> => it.kind === 'group' && !filled(it));
  const k = empties.findIndex((it) => it === item);
  const other = empties[k + dir];
  if (!other) return null;
  const next = [...groups];
  const a = next.findIndex((g) => g.id === (item as Extract<KfGroupItem, { kind: 'group' }>).group.id), b = next.findIndex((g) => g.id === other.group.id);
  [next[a], next[b]] = [next[b], next[a]];
  return { groups: next };
}

/** A fresh group id (collision-resistant: a group's identity outlives renames and copies to other songs). */
let seq = 0;
export function newGroupId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return `kg_${c.randomUUID()}`;
  seq += 1;
  return `kg_${Date.now().toString(36)}${Math.floor(Math.random() * 0xffffffff).toString(36)}${seq.toString(36)}`;
}
