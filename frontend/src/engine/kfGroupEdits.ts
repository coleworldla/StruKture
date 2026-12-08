/**
 * KEYFRAMES groups [0.49.0] — the edits (the tree itself is kfGroups.ts). Each is one undo step and one LOG line, the
 * same from the panel, its right-click dialog and the MCP; folding a group open or shut is view (saved with the song, no
 * undo step), as it is for a parameter. Every edit leaves the song's lane order in tree order — a group's lanes, its
 * sub-groups' lanes and its parameters together, where the group sits — so Move up / Move down is a swap of neighbours.
 *
 * A LOCKed group's lanes take no edit, and neither does what it holds: no lane moves into or out of it, no group into
 * it, and it is not ungrouped until it is unlocked. The group itself may still be renamed, coloured, folded and moved.
 */
import { E, songDataFor, type KfGroup, type KfTrack, type ParameterGroup, type SongData } from './state';
import {
  groupAndBelow, groupChain, groupFlaggedBy, groupName, groupPath, groupTree, KF_GROUP_COLORS, laneBlocksInOrder, laneFlaggedBy,
  lanesInGroup, moveInTree, newGroupId, refuseLocked, resolvedParents, treeLaneOrder, type KfGroupItem, type KfGroupTree,
} from './kfGroups';
import { pushUndo, runUndoTransaction } from './notes';
import { bumpKeyframes, refreshKeyframes, setLaneOrder } from './keyframes';
import { pruneKfSelection } from './drawKf';
import { mappings } from './routing';
import { markProjectDirty } from './projectStore';
import { scheduleSongRecordWrite } from './libraryStore';
import { useApp } from '@/store/app';
import { log } from '@/log/log';

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export function findKfGroup(id: string | null | undefined): KfGroup | undefined {
  return id ? E.kfGroups.find((g) => g.id === id) : undefined;
}

/** Install the active song's groups — every edit below; a group shown alone (SHOW ONLY) that is gone lets go of it. */
export function setKfGroups(groups: KfGroup[], bump = true): void {
  E.kfGroups = groups;
  if (E.songId) songDataFor(E.songId).kfGroups = groups;
  if (E.kfSoloGroup && !groups.some((g) => g.id === E.kfSoloGroup)) E.kfSoloGroup = null;
  if (bump) bumpKeyframes();
}

/**
 * A group named by an MCP call or a search: its id, else its path ("LIGHTING › MOVERS", also with / or >), else its name
 * when exactly one group has it — case and spaces aside. Undefined when none (or a name two groups share) is found.
 */
export function groupByRef(ref: unknown): KfGroup | undefined {
  if (typeof ref !== 'string' || !ref.trim()) return undefined;
  const byId = E.kfGroups.find((g) => g.id === ref);
  if (byId) return byId;
  const norm = (s: string) => s.split(/\s*(?:›|\/|>)\s*/).map((p) => p.trim().toLowerCase()).filter(Boolean).join('/');
  const want = norm(ref);
  const byPath = E.kfGroups.filter((g) => norm(groupPath(g.id)) === want);
  if (byPath.length === 1) return byPath[0];
  const byName = E.kfGroups.filter((g) => groupName(g).trim().toLowerCase() === ref.trim().toLowerCase());
  return byName.length === 1 ? byName[0] : undefined;
}

/** These lanes with the rest of each one's parameter — the blocks they belong to, in the song's lane order. */
function blocksOf(ids: Iterable<string>): string[][] {
  const want = new Set(ids);
  return laneBlocksInOrder(E.kfTracks, E.paramGroups).filter((b) => b.ids.some((id) => want.has(id))).map((b) => b.ids);
}

function setLaneGroup(tr: KfTrack, groupId: string | null): void {
  if (groupId) tr.group = groupId; else delete tr.group;
}

/**
 * The song after a membership change: each parameter's lanes say the group of the block (its first component's), a lane
 * naming a group that is not there names none, and the lane order is the tree's.
 */
function tidy(): void {
  const tree = groupTree();
  const byId = new Map(E.kfTracks.map((t) => [t.id, t]));
  for (const [id, g] of tree.laneGroup) { const tr = byId.get(id); if (tr && (tr.group ?? null) !== g) setLaneGroup(tr, g); }
  setLaneOrder(treeLaneOrder(tree.items));
}

/** The item of `container`'s own list (the top level for null) that holds this lane, if any. */
function itemHolding(tree: KfGroupTree, container: string | null, laneId: string): KfGroupItem | undefined {
  const list = container ? tree.groups.get(container)?.item.children : tree.items;
  return list?.find((it) => (it.kind === 'block' ? it.ids.includes(laneId) : treeLaneOrder(it.children).includes(laneId)));
}

/**
 * Where lanes moving into `container` go in the lane order, as ids: out of a group inside it, right below that group
 * (they pop out where they were); from elsewhere, after the last lane the container holds; into a group with no other
 * lane, where they are (the group comes to them). The moving lanes keep their own order.
 */
function orderPlacing(moving: readonly string[], container: string | null, tree: KfGroupTree): string[] {
  const mv = new Set(moving);
  const order = treeLaneOrder(tree.items);
  const rest = order.filter((id) => !mv.has(id));
  const held = itemHolding(tree, container, moving[0]);
  const within = held && held.kind === 'group' ? treeLaneOrder(held.children).filter((id) => !mv.has(id)) : null;
  // out of a group that holds nothing else: they stay where they are (the group, empty now, moves after its siblings)
  if (within && !within.length) return order;
  const pool = within?.length ? within : (container ? lanesInGroup(container, tree) : order).filter((id) => !mv.has(id));
  if (!pool.length) return order;
  const anchor = pool[pool.length - 1];
  const at = rest.indexOf(anchor) + 1;
  return [...rest.slice(0, at), ...order.filter((id) => mv.has(id)), ...rest.slice(at)];
}

/** Refused while the group, or one above it, is LOCKED: what it holds cannot change. */
function refuseLockedGroup(groupId: string | null | undefined, what: string): boolean {
  const by = groupId ? groupFlaggedBy(groupId, 'locked') : undefined;
  if (!by) return false;
  log('warn', 'keyframes', `${what}: refused — ${groupPath(groupId)} is LOCKED${by.id !== groupId ? ` (by ${groupPath(by.id)})` : ''} · unlock it first`);
  return true;
}

/** The group every one of these lanes sits in, or null (the top level) when they sit in different ones. */
function commonGroup(ids: readonly string[]): string | null {
  if (!ids.length) return null;
  const tree = groupTree();
  const first = tree.laneGroup.get(ids[0]) ?? null;
  return ids.every((id) => (tree.laneGroup.get(id) ?? null) === first) ? first : null;
}

export interface NewGroupOptions { name?: string; color?: string; parent?: string | null; laneIds?: readonly string[]; by?: string }

/**
 * + GROUP: a new group — with these lanes in it (each with the rest of its parameter), where its first lane is; inside
 * `parent`, else inside the group they all share (grouping lanes of LIGHTING makes a sub-group of LIGHTING), else at the
 * top level; with no lanes at the end of where it goes. One undo step. Null (a LOG warning) when refused.
 */
export function createGroup(o: NewGroupOptions = {}): KfGroup | null {
  const lanes = blocksOf(o.laneIds ?? []).flat();
  if ((o.laneIds?.length ?? 0) && !lanes.length) { log('warn', 'keyframes', 'new group: none of those lanes is in this song'); return null; }
  if (refuseLocked(lanes, 'new group')) return null;
  const parent = o.parent !== undefined ? o.parent : commonGroup(lanes);
  if (parent && !findKfGroup(parent)) { log('warn', 'keyframes', 'new group: the group to put it in is not there'); return null; }
  if (refuseLockedGroup(parent, 'new group')) return null;
  const name = (o.name ?? '').trim() || `Group ${E.kfGroups.length + 1}`;
  const color = o.color && /^#[0-9a-f]{6}$/i.test(o.color) ? o.color : KF_GROUP_COLORS[E.kfGroups.length % KF_GROUP_COLORS.length];
  pushUndo({ label: `new group · ${name}` });
  const g: KfGroup = { id: newGroupId(), name, color, ...(parent ? { parent } : {}) };
  setKfGroups([...E.kfGroups, g], false);
  if (lanes.length) {
    const byId = new Map(E.kfTracks.map((t) => [t.id, t]));
    for (const id of lanes) { const tr = byId.get(id); if (tr) setLaneGroup(tr, g.id); }
    tidy();                                                            // (an empty group moves no lane)
  }
  bumpKeyframes();
  log('info', 'keyframes', `group ${groupPath(g.id)} made${lanes.length ? ` with ${plural(lanes.length, 'lane')}` : ''}${o.by ? ` (${o.by})` : ''}`);
  return g;
}

/**
 * Rename. From the list's name field `undoable` is false — a name typed takes no step, as a lane's never has; the menu
 * and the MCP take one. Unchanged: nothing.
 */
export function renameGroup(id: string, name: string, undoable = true, by?: string): boolean {
  const g = findKfGroup(id);
  if (!g || g.name === name) return false;
  if (undoable) pushUndo({ label: `rename group · ${name.trim() || 'GROUP'}` });
  const old = groupPath(id);
  setKfGroups(E.kfGroups.map((x) => (x.id === id ? { ...x, name } : x)));
  if (undoable) log('info', 'keyframes', `group ${old} renamed ${name.trim() || 'GROUP'}${by ? ` (${by})` : ''}`);
  return true;
}

export function setGroupColor(id: string, color: string, by?: string): boolean {
  const g = findKfGroup(id);
  if (!g || !/^#[0-9a-f]{6}$/i.test(color) || g.color.toLowerCase() === color.toLowerCase()) return false;
  pushUndo({ label: `group colour · ${groupName(g)}` });
  setKfGroups(E.kfGroups.map((x) => (x.id === id ? { ...x, color } : x)));
  log('info', 'keyframes', `group ${groupPath(id)} coloured ${color}${by ? ` (${by})` : ''}`);
  return true;
}

/** Routes, on or off, of any song, that read one of these lanes. */
function routesOn(laneIds: readonly string[]): { all: number; on: number } {
  const keys = new Set(laneIds.map((id) => 'kf:' + id));
  const hit = mappings().filter((m) => keys.has(m.curve));
  return { all: hit.length, on: hit.filter((m) => m.on).length };
}

/**
 * LOCK or MUTE on / off — one undo step and a LOG line that says what it means now: the lanes it holds, the routes that
 * read them (MUTE), and a group above that still locks or mutes them when this one is switched off.
 */
export function setGroupFlag(id: string, flag: 'locked' | 'muted', on: boolean, by?: string): boolean {
  const g = findKfGroup(id);
  if (!g || !!g[flag] === on) return false;
  pushUndo({ label: `${on ? '' : 'un'}${flag === 'locked' ? 'lock' : 'mute'} group · ${groupName(g)}` });
  setKfGroups(E.kfGroups.map((x) => { if (x.id !== id) return x; const n = { ...x }; if (on) n[flag] = true; else delete n[flag]; return n; }));
  const lanes = lanesInGroup(id);
  // a LOCK lets go of the keys it covers, wherever it came from (the panel, the dialog, the MCP)
  if (flag === 'locked' && on) pruneKfSelection();
  const above = groupChain(id).slice(0, -1).find((x) => x[flag]);
  const path = groupPath(id);
  const via = by ? ` (${by})` : '';
  if (flag === 'locked') {
    log('info', 'keyframes', on
      ? `group ${path} LOCKED — its ${plural(lanes.length, 'lane')} take${lanes.length === 1 ? 's' : ''} no edit until it is unlocked${via}`
      : `group ${path} unlocked${above ? ` — still LOCKED by ${groupPath(above.id)}` : ` — its ${plural(lanes.length, 'lane')} can be edited again`}${via}`);
  } else {
    const r = routesOn(lanes);
    const routes = r.all ? `${plural(r.all, 'route')} read${r.all === 1 ? 's' : ''} ${lanes.length === 1 ? 'its lane' : `its ${lanes.length} lanes`}${r.on !== r.all ? ` (${r.on} switched on)` : ''}` : 'no route reads its lanes';
    log(on ? 'warn' : 'info', 'keyframes', on
      ? `group ${path} MUTED — ${routes}${r.all ? ': nothing is sent on them until it is unmuted (ROUTING marks them MUTED)' : ''}${via}`
      : `group ${path} unmuted${above ? ` — still MUTED by ${groupPath(above.id)}` : ` — ${routes}${r.on ? ': they send again' : ''}`}${via}`);
  }
  return true;
}

/** Fold a group shut or open (`deep`: every group inside it too) — view: saved with the song, no undo step. */
export function setGroupCollapsed(id: string, collapsed: boolean, deep = false): boolean {
  const ids = new Set((deep ? groupAndBelow(id) : [findKfGroup(id)]).filter((g): g is KfGroup => !!g).map((g) => g.id));
  if (!ids.size || E.kfGroups.every((g) => !ids.has(g.id) || !!g.collapsed === collapsed)) return false;
  setKfGroups(E.kfGroups.map((g) => { if (!ids.has(g.id) || !!g.collapsed === collapsed) return g; const n = { ...g }; if (collapsed) n.collapsed = true; else delete n.collapsed; return n; }));
  // (a fold lets go of the keys it hides: a key is only ever selected where it is drawn)
  if (collapsed) pruneKfSelection();
  return true;
}

/** Every group above this lane (or group) opened, so its row is drawn — revealing a lane or a group (view, no step). */
export function openGroupsAbove(target: { lane: string } | { group: string }): boolean {
  const start = 'lane' in target ? groupTree().laneGroup.get(target.lane) ?? null : findKfGroup(target.group)?.parent ?? null;
  const chain = groupChain(start).filter((g) => g.collapsed);
  if (!chain.length) return false;
  const ids = new Set(chain.map((g) => g.id));
  setKfGroups(E.kfGroups.map((g) => { if (!ids.has(g.id)) return g; const n = { ...g }; delete n.collapsed; return n; }), false);
  refreshKeyframes();
  return true;
}

/** Move up (−1) / down (+1) among its siblings (kfGroups.moveInTree) — one undo step; false at either end. */
export function moveGroupBy(id: string, dir: -1 | 1, by?: string): boolean {
  const g = findKfGroup(id);
  if (!g) return false;
  const next = moveInTree({ group: id }, dir);
  if (!next) return false;
  pushUndo({ label: `move group · ${groupName(g)}` });
  if ('order' in next) setLaneOrder(next.order);
  else setKfGroups(next.groups, false);
  bumpKeyframes();
  log('info', 'keyframes', `group ${groupPath(id)} moved ${dir < 0 ? 'up' : 'down'}${by ? ` (${by})` : ''}`);
  return true;
}

/**
 * Put a group inside another (`parent`), or at the top level (null) — with everything inside it, at the end of where it
 * goes (out of a group: right below the group it left). Never into itself or a group inside it. One undo step.
 */
export function setGroupParent(id: string, parent: string | null, by?: string): boolean {
  const g = findKfGroup(id);
  if (!g) return false;
  const now = resolvedParents(E.kfGroups).get(id) ?? null;
  if (now === parent) return false;
  if (parent) {
    if (!findKfGroup(parent)) { log('warn', 'keyframes', 'move group: the group to put it in is not there'); return false; }
    if (groupAndBelow(id).some((x) => x.id === parent)) { log('warn', 'keyframes', `move group: ${groupPath(parent)} is inside ${groupPath(id)} — a group cannot go inside itself`); return false; }
  }
  if (refuseLockedGroup(parent, `move ${groupName(g)} in`) || refuseLockedGroup(now, `move ${groupName(g)} out`)) return false;
  pushUndo({ label: `move group · ${groupName(g)}` });
  const tree = groupTree();
  const lanes = lanesInGroup(id, tree);
  const order = lanes.length ? orderPlacing(lanes, parent, tree) : null;
  setKfGroups(E.kfGroups.map((x) => { if (x.id !== id) return x; const n = { ...x }; if (parent) n.parent = parent; else delete n.parent; return n; }), false);
  if (order) setLaneOrder(order);
  tidy();
  bumpKeyframes();
  log('info', 'keyframes', `group ${groupName(g)} moved into ${parent ? groupPath(parent) : 'the top level'}${by ? ` (${by})` : ''}`);
  return true;
}

/**
 * Move to group: these lanes (each with the rest of its parameter) into `groupId`, or to the top level (null) — at the end
 * of the group (out of a group inside it: right below that group). One undo step; how many lanes moved (0: refused or
 * nothing to do, said in the LOG).
 */
export function setLanesGroup(laneIds: readonly string[], groupId: string | null, by?: string): number {
  if (groupId && !findKfGroup(groupId)) { log('warn', 'keyframes', 'move to group: that group is not there'); return 0; }
  const tree = groupTree();
  const lanes = blocksOf(laneIds).flat().filter((id) => (tree.laneGroup.get(id) ?? null) !== groupId);
  if (!lanes.length) return 0;
  const to = groupId ? groupPath(groupId) : 'the top level';
  if (refuseLocked(lanes, `move to ${to}`) || refuseLockedGroup(groupId, `move to ${to}`)) return 0;
  pushUndo({ label: `move to group · ${groupId ? groupName(findKfGroup(groupId)) : 'top level'}` });
  const order = orderPlacing(lanes, groupId, tree);
  const byId = new Map(E.kfTracks.map((t) => [t.id, t]));
  for (const id of lanes) { const tr = byId.get(id); if (tr) setLaneGroup(tr, groupId); }
  setLaneOrder(order);
  tidy();
  bumpKeyframes();
  const names = lanes.slice(0, 3).map((id) => byId.get(id)?.name.trim() || '(unnamed)').join(', ') + (lanes.length > 3 ? `, +${lanes.length - 3}` : '');
  log('info', 'keyframes', `${names} → ${to}${by ? ` (${by})` : ''}`);
  return lanes.length;
}

/**
 * UNGROUP: the group goes; its lanes, parameters and sub-groups stay where they are, in the group it sat in (or the top
 * level). Refused while it is LOCKED. One undo step.
 */
export function ungroupGroup(id: string, by?: string): boolean {
  const g = findKfGroup(id);
  if (!g) return false;
  if (refuseLockedGroup(id, `ungroup ${groupName(g)}`)) return false;
  const parent = resolvedParents(E.kfGroups).get(id) ?? null;
  const tree = groupTree();
  const lanes = tree.groups.get(id)?.item.children ?? [];
  pushUndo({ label: `ungroup · ${groupName(g)}` });
  const path = groupPath(id);
  const byId = new Map(E.kfTracks.map((t) => [t.id, t]));
  for (const it of lanes) if (it.kind === 'block') for (const lid of it.ids) { const tr = byId.get(lid); if (tr) setLaneGroup(tr, parent); }
  setKfGroups(E.kfGroups.filter((x) => x.id !== id).map((x) => { if (x.parent !== id) return x; const n = { ...x }; if (parent) n.parent = parent; else delete n.parent; return n; }), false);
  tidy();
  bumpKeyframes();
  const nLanes = lanes.filter((it) => it.kind === 'block').length, nGroups = lanes.length - nLanes;
  log('info', 'keyframes', `group ${path} ungrouped — ${[nLanes ? plural(nLanes, nLanes === 1 ? 'lane or parameter' : 'lanes and parameters') : '', nGroups ? plural(nGroups, 'group') : ''].filter(Boolean).join(' and ') || 'it was empty'} now in ${parent ? groupPath(parent) : 'the top level'}${by ? ` (${by})` : ''}`);
  return true;
}

// ---------- COPY GROUPS TO… ----------

export interface CopyGroupsResult { songId: string; name: string; made: number; filed: number; lockedSkipped: number }

const key = (s: string) => s.trim().toLowerCase();

/**
 * The active song's groups built in another song's data, in place: each group found there by its path (names, case and
 * spaces aside) or made (name, colour, folded state — not LOCK or MUTE: what another song sends is its own), then every
 * lane there named like a lane of a group here filed into that group (a parameter with its first such lane). Lanes there
 * that match nothing, or sit in a group that song LOCKED, stay where they are.
 */
function copyInto(src: { tracks: readonly KfTrack[]; groups: readonly KfGroup[]; params: readonly ParameterGroup[] }, d: SongData): Omit<CopyGroupsResult, 'songId' | 'name'> {
  const srcTree = groupTree(src.tracks, src.groups, src.params);
  const groups = (d.kfGroups ?? []).map((g) => ({ ...g }));
  const parents = resolvedParents(groups);
  const map = new Map<string, string>();
  let made = 0;
  const walk = (items: readonly KfGroupItem[], under: string | null) => {
    for (const it of items) {
      if (it.kind !== 'group') continue;
      const name = key(groupName(it.group));
      let t = groups.find((g) => (parents.get(g.id) ?? null) === under && key(groupName(g)) === name);
      if (!t) {
        t = { id: newGroupId(), name: it.group.name, color: it.group.color, ...(under ? { parent: under } : {}), ...(it.group.collapsed ? { collapsed: true } : {}) };
        groups.push(t); parents.set(t.id, under); made++;
      }
      map.set(it.group.id, t.id);
      walk(it.children, t.id);
    }
  };
  walk(srcTree.items, null);
  const home = new Map<string, string>();
  for (const tr of src.tracks) {
    const g = srcTree.laneGroup.get(tr.id);
    const n = key(tr.name);
    if (g && n && !home.has(n)) home.set(n, map.get(g)!);
  }
  const tracks = d.kfTracks;
  const byId = new Map(tracks.map((t) => [t.id, t]));
  const before = groupTree(tracks, groups, d.paramGroups);
  let filed = 0, lockedSkipped = 0;
  for (const b of laneBlocksInOrder(tracks, d.paramGroups)) {
    const to = b.ids.map((id) => home.get(key(byId.get(id)?.name ?? ''))).find((x) => !!x);
    if (!to || (before.laneGroup.get(b.ids[0]) ?? null) === to) continue;
    if (laneFlaggedBy(b.ids[0], 'locked', tracks, groups, d.paramGroups) || groupChain(to, groups).some((g) => g.locked)) { lockedSkipped += b.ids.length; continue; }
    for (const id of b.ids) { const tr = byId.get(id); if (tr) tr.group = to; }
    filed += b.ids.length;
  }
  const after = groupTree(tracks, groups, d.paramGroups);
  for (const [id, g] of after.laneGroup) { const tr = byId.get(id); if (tr && (tr.group ?? null) !== g) { if (g) tr.group = g; else delete tr.group; } }
  const order = new Map(treeLaneOrder(after.items).map((id, i) => [id, i]));
  tracks.sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
  d.kfGroups = groups;
  return { made, filed, lockedSkipped };
}

/**
 * COPY GROUPS TO…: the active song's groups into each of these songs (not the active one), their lanes filed by name —
 * ONE undo step across all of them (Ctrl+Z here, or in any of them, takes it back). The result per song; [] with no
 * group here, no other song, or nothing that changed.
 */
export function copyGroupsToSongs(songIds: readonly string[], by?: string): CopyGroupsResult[] {
  if (!E.songId || !E.kfGroups.length) { log('warn', 'keyframes', 'copy groups: this song has no group to copy'); return []; }
  const songs = useApp.getState().songs;
  const targets = [...new Set(songIds)].filter((id) => id !== E.songId && songs.some((s) => s.id === id));
  if (!targets.length) { log('warn', 'keyframes', 'copy groups: pick at least one other song'); return []; }
  const src = { tracks: E.kfTracks.map((t) => ({ ...t, keys: [] })), groups: E.kfGroups.map((g) => ({ ...g })), params: E.paramGroups };
  // what a step holds per song: the lane order, each lane's group and the groups — never the keys
  type Saved = { id: string; order: string[]; lane: Record<string, string | null>; groups: KfGroup[] }[];
  const read = (): Saved => targets.map((id) => {
    const d = songDataFor(id);
    return { id, order: d.kfTracks.map((t) => t.id), lane: Object.fromEntries(d.kfTracks.map((t) => [t.id, t.group ?? null])), groups: (d.kfGroups ?? []).map((g) => ({ ...g })) };
  });
  // (a group folded or opened there since is view, as in a step's own signature: it never refuses the undo)
  const unfolded = (s: Saved) => s.map((p) => ({ ...p, groups: p.groups.map((g) => ({ ...g, collapsed: undefined })) }));
  const restore = (s: Saved) => {
    for (const part of s) {
      const d = songDataFor(part.id);
      const at = new Map(part.order.map((id, i) => [id, i]));
      d.kfTracks.sort((a, b) => (at.get(a.id) ?? Infinity) - (at.get(b.id) ?? Infinity));
      for (const t of d.kfTracks) { const g = part.lane[t.id]; if (g) t.group = g; else delete t.group; }
      // each group folded as it is now, where it is still there
      const folded = new Map((d.kfGroups ?? []).map((g) => [g.id, !!g.collapsed]));
      d.kfGroups = part.groups.map((g) => { const n = { ...g }; const f = folded.get(g.id); if (f !== undefined) { if (f) n.collapsed = true; else delete n.collapsed; } return n; });
      if (part.id === E.songId) {
        E.kfTracks = d.kfTracks; E.kfGroups = d.kfGroups;
        if (E.kfSoloGroup && !E.kfGroups.some((g) => g.id === E.kfSoloGroup)) E.kfSoloGroup = null;
      }
    }
    notify();
  };
  const notify = () => { refreshKeyframes(); markProjectDirty('project'); for (const id of targets) scheduleSongRecordWrite(id); };
  const results: CopyGroupsResult[] = [];
  const r = runUndoTransaction({
    label: `copy groups → ${plural(targets.length, 'song')}`, songIds: [E.songId, ...targets],
    capture: () => read(), signature: () => JSON.stringify(unfolded(read())), restore,
    apply: () => {
      for (const id of targets) {
        const out = copyInto(src, songDataFor(id));
        results.push({ songId: id, name: songs.find((s) => s.id === id)?.name ?? id, ...out });
      }
    },
  });
  if (r.error) { log('warn', 'keyframes', `copy groups: ${r.error}`); return []; }
  if (!r.changed) { log('info', 'keyframes', `copy groups: every one of those songs already has these groups, its lanes filed${by ? ` (${by})` : ''}`); return results; }
  notify();
  for (const x of results) log('info', 'keyframes', `copy groups → ${x.name}: ${plural(x.made, 'group')} made, ${plural(x.filed, 'lane')} filed by name${x.lockedSkipped ? `, ${plural(x.lockedSkipped, 'lane')} left (LOCKED there)` : ''}${by ? ` (${by})` : ''}`);
  return results;
}
