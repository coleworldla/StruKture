/**
 * KEYFRAMES groups over MCP [0.49.0] — read the tree of a song's lane folders, and make, rename, colour, nest, move,
 * LOCK, MUTE, fold and ungroup them, file lanes into them, and copy them to other songs. Each write is what the panel's
 * own control does (kfGroupEdits.ts: one undo step and a LOG line, `(mcp)` at its end), and FOLLOW THE MODEL brings the
 * group into view in KEYFRAMES (mcp.ts FOLLOW, mcpView `kfGroup`). Groups only organise KEYFRAMES: no tool here changes a
 * lane's name, address, keys, routes or exports — MUTE alone changes what goes out (the routes reading a muted group's
 * lanes send nothing).
 */
import type { McpTool } from './mcp';
import { bool, obj, only, str } from './mcpArgs';
import { E, songDataFor, trackLabel, type KfGroup, type KfTrack } from './state';
import { groupAndBelow, groupFlaggedBy, groupName, groupPath, groupTree, lanesInGroup, resolvedParents, type KfGroupItem } from './kfGroups';
import {
  copyGroupsToSongs, createGroup, findKfGroup, groupByRef, moveGroupBy, renameGroup, setGroupCollapsed, setGroupColor,
  setGroupFlag, setGroupParent, setLanesGroup, ungroupGroup,
} from './kfGroupEdits';
import { resolveSongRef } from './songRef';
import { useApp } from '@/store/app';

const BY = 'mcp';

/** Writes go to the active song, as every KEYFRAMES write does (the panel shows it). */
function requireActiveSong(ref: unknown): void {
  if (!E.songId) throw new Error('no song is active — activate_song first');
  if (String(ref ?? '').trim()) {
    const r = resolveSongRef(ref);
    if (r.song.id !== E.songId) throw new Error(`"${r.song.name}" is not the active song — activate_song first (KEYFRAMES edits go to the active song so the panel shows them)`);
  }
}

function groupArg(ref: unknown, what = 'group'): KfGroup {
  if (typeof ref !== 'string' || !ref.trim()) throw new Error(`${what} must be a group id, its path ("LIGHTING › MOVERS") or a name only one group has — get_keyframe_groups lists them`);
  const g = groupByRef(ref);
  if (!g) {
    const twins = E.kfGroups.filter((x) => groupName(x).trim().toLowerCase() === ref.trim().toLowerCase()).length;
    throw new Error(twins > 1 ? `${twins} groups are called "${ref}" — name it by its id or its path (get_keyframe_groups)` : `no group "${ref}" on the active song — get_keyframe_groups lists them`);
  }
  return g;
}

/** '' or null = the top level; anything else a group. */
function homeArg(ref: unknown, what: string): string | null {
  if (ref === null || (typeof ref === 'string' && !ref.trim())) return null;
  return groupArg(ref, what).id;
}

function lanesArg(refs: unknown): KfTrack[] {
  if (!Array.isArray(refs) || !refs.length) throw new Error('lanes must be a list of lane ids or names (get_keyframes lists them)');
  return refs.map((ref) => {
    const q = String(ref ?? '').trim().toLowerCase();
    const tr = E.kfTracks.find((t) => t.id === ref) || E.kfTracks.find((t) => t.name.trim().toLowerCase() === q) || E.kfTracks.find((_t, k) => `track ${k + 1}` === q);
    if (!tr) throw new Error(`no lane "${String(ref)}" on the active song — get_keyframes lists them`);
    return tr;
  });
}

function colorArg(c: unknown): string | undefined {
  if (c === undefined) return undefined;
  if (typeof c !== 'string' || !/^#[0-9a-f]{6}$/i.test(c)) throw new Error('color must be #rrggbb (as it looks in the DARK skin)');
  return c;
}

/** Refused while a group, or one above it, is LOCKED — what it holds cannot change. */
function refuseIfLocked(id: string | null, what: string): void {
  const by = id ? groupFlaggedBy(id, 'locked') : undefined;
  if (by) throw new Error(`${what}: ${groupPath(id)} is LOCKED${by.id !== id ? ` (by ${groupPath(by.id)})` : ''} — set_keyframe_group {group, locked: false} first`);
}

/** One group as get_keyframe_groups reports it. */
function groupInfo(g: KfGroup, tracks: readonly KfTrack[], groups: readonly KfGroup[], tree: ReturnType<typeof groupTree>, depth: number, parent: string | null) {
  const lanes = lanesInGroup(g.id, tree);
  const own = (tree.groups.get(g.id)?.item.children ?? []).filter((it): it is Extract<KfGroupItem, { kind: 'block' }> => it.kind === 'block').flatMap((b) => b.ids);
  const byId = new Map(tracks.map((t, i) => [t.id, { t, i }]));
  const lock = groupFlaggedBy(g.id, 'locked', groups), mute = groupFlaggedBy(g.id, 'muted', groups);
  return {
    id: g.id, name: g.name, path: groupPath(g.id, groups), color: g.color, parent, depth,
    collapsed: !!g.collapsed, locked: !!g.locked, muted: !!g.muted,
    ...(lock && lock.id !== g.id ? { lockedBy: lock.id } : {}), ...(mute && mute.id !== g.id ? { mutedBy: mute.id } : {}),
    lanes: own.map((id) => { const x = byId.get(id); return { id, name: x ? trackLabel(x.t, x.i) : id }; }),
    laneCount: lanes.length,
  };
}

/** The song's groups in the order KEYFRAMES shows them (a group before the groups inside it), and its top-level lanes. */
function treeOf(songId: string) {
  const active = songId === E.songId;
  const d = songDataFor(songId);
  const tracks = active ? E.kfTracks : d.kfTracks;
  const groups = active ? E.kfGroups : d.kfGroups ?? [];
  const params = active ? E.paramGroups : d.paramGroups;
  const tree = groupTree(tracks, groups, params);
  const out: ReturnType<typeof groupInfo>[] = [];
  const walk = (items: readonly KfGroupItem[], depth: number, parent: string | null) => {
    for (const it of items) if (it.kind === 'group') { out.push(groupInfo(it.group, tracks, groups, tree, depth, parent)); walk(it.children, depth + 1, it.group.id); }
  };
  walk(tree.items, 0, null);
  const index = new Map(tracks.map((t, i) => [t.id, i]));
  const top = tree.items.filter((it): it is Extract<KfGroupItem, { kind: 'block' }> => it.kind === 'block').flatMap((b) => b.ids)
    .map((id) => ({ id, name: trackLabel(tracks[index.get(id)!], index.get(id)!) }));
  return { groups: out, topLevelLanes: top, ...(active && E.kfSoloGroup ? { shownAlone: E.kfSoloGroup } : {}) };
}

export const KF_GROUP_TOOLS: McpTool[] = [
  {
    name: 'get_keyframe_groups',
    description: 'The KEYFRAMES groups of a song (default: the active one) — folders of lanes, nested to any depth, that organise the KEYFRAMES graph (LIGHTING, VIDEO, one per app …). In the order KEYFRAMES shows them, a group before the groups inside it: id, name, path ("LIGHTING › MOVERS"), color, parent (null = top level), depth, collapsed, locked, muted (lockedBy / mutedBy: the group above whose flag reaches it), lanes (the lanes directly in it), laneCount (its sub-groups\' included); topLevelLanes are the lanes in no group. A LOCKED group\'s lanes take no edit (set_keyframes and every lane write are refused); a MUTED group\'s lanes send nothing on their routes. Groups never change a lane\'s name, address, routes or exports. get_keyframes gives each lane\'s group too.',
    inputSchema: obj({ song: str('song id or name; empty = the active song') }),
    run: (a) => {
      only(a, ['song']);
      const { song } = resolveSongRef(a.song);
      return { song: song.id, ...treeOf(song.id) };
    },
  },
  {
    name: 'add_keyframe_group',
    description: 'Make a KEYFRAMES group on the active song — empty, or with these lanes in it (each with the rest of its vec2 / vec3 / colour parameter), where the first of them is. parent: the group to make it inside (a sub-group); left out, the group the lanes all share, else the top level; "" the top level. color #rrggbb (default: the next of the group palette). One undo step and a LOG line; KEYFRAMES shows it. A lane in a LOCKED group, or a LOCKED parent, is refused. Names, addresses, routes and exports of the lanes stay as they are.',
    inputSchema: obj({ name: str('the group\'s name (LIGHTING, VIDEO, Notch …)'), parent: str('a group id or path to put it inside; "" = top level'), color: str('#rrggbb'), lanes: { type: 'array', items: { type: 'string' }, description: 'lane ids or names to put in it' }, song: str('must be the active song when given') }, ['name']),
    run: (a) => {
      only(a, ['name', 'parent', 'color', 'lanes', 'song']);
      requireActiveSong(a.song);
      if (typeof a.name !== 'string' || !a.name.trim() || a.name.length > 128) throw new Error('name must be a nonempty string');
      const color = colorArg(a.color);
      const parent = a.parent === undefined ? undefined : homeArg(a.parent, 'parent');
      const lanes = a.lanes === undefined ? [] : lanesArg(a.lanes);
      if (parent) refuseIfLocked(parent, 'add_keyframe_group');
      const g = createGroup({ name: a.name.trim(), color, parent, laneIds: lanes.map((t) => t.id), by: BY });
      if (!g) throw new Error('the group could not be made — the LOG says why (a LOCKED lane or group)');
      return { id: g.id, path: groupPath(g.id), ...treeOf(E.songId!).groups.find((x) => x.id === g.id) };
    },
  },
  {
    name: 'set_keyframe_group',
    description: 'Change a KEYFRAMES group of the active song: name, color (#rrggbb), parent (a group id / path to put it inside, "" = the top level — never into itself or a group inside it), move ("up" / "down" among what sits beside it), locked, muted, collapsed. Each change is what the group\'s header or dialog does: one undo step and a LOG line each (collapsed is view: saved, no undo step). locked: true — its lanes take no edit (keys, names, addresses, MCP writes) until it is unlocked; muted: true — every route reading one of its lanes sends nothing (ROUTING marks them MUTED), which changes what goes out live. A LOCKED group can still be renamed, coloured, folded, moved and unlocked; nothing goes into or out of it.',
    inputSchema: obj({
      group: str('group id, path ("LIGHTING › MOVERS") or a name only one group has'), name: str('a new name'), color: str('#rrggbb'),
      parent: str('group id / path to put it inside; "" = top level'), move: { type: 'string', enum: ['up', 'down'] },
      locked: bool('LOCK on / off'), muted: bool('MUTE on / off'), collapsed: bool('fold it (view)'), song: str('must be the active song when given'),
    }, ['group']),
    run: (a) => {
      only(a, ['group', 'name', 'color', 'parent', 'move', 'locked', 'muted', 'collapsed', 'song']);
      requireActiveSong(a.song);
      const g = groupArg(a.group);
      const changed: string[] = [];
      if (a.name !== undefined) {
        if (typeof a.name !== 'string' || !a.name.trim() || a.name.length > 128) throw new Error('name must be a nonempty string');
        if (renameGroup(g.id, a.name.trim(), true, BY)) changed.push('name');
      }
      const color = colorArg(a.color);
      if (color && setGroupColor(g.id, color, BY)) changed.push('color');
      if (a.parent !== undefined) {
        const p = homeArg(a.parent, 'parent');
        if (p && groupAndBelow(g.id).some((x) => x.id === p)) throw new Error(`${groupPath(p)} is inside ${groupPath(g.id)} — a group cannot go inside itself`);
        refuseIfLocked(p, 'move into');
        refuseIfLocked(resolvedParents(E.kfGroups).get(g.id) ?? null, 'move out of');
        if (setGroupParent(g.id, p, BY)) changed.push('parent');
      }
      if (a.move !== undefined) {
        if (a.move !== 'up' && a.move !== 'down') throw new Error('move is "up" or "down"');
        if (moveGroupBy(g.id, a.move === 'up' ? -1 : 1, BY)) changed.push('move');
        else changed.push(`move: already ${a.move === 'up' ? 'first' : 'last'} where it sits${lanesInGroup(g.id).length ? '' : ' (an empty group sits after the groups and lanes beside it)'}`);
      }
      for (const flag of ['locked', 'muted'] as const) {
        if (a[flag] === undefined) continue;
        if (typeof a[flag] !== 'boolean') throw new Error(`${flag} is true or false`);
        if (setGroupFlag(g.id, flag, a[flag] as boolean, BY)) changed.push(flag);
      }
      if (a.collapsed !== undefined) {
        if (typeof a.collapsed !== 'boolean') throw new Error('collapsed is true or false');
        if (setGroupCollapsed(g.id, a.collapsed)) changed.push('collapsed');
      }
      const now = findKfGroup(g.id)!;
      return { id: now.id, changed, ...(changed.length ? {} : { unchanged: true }), ...treeOf(E.songId!).groups.find((x) => x.id === now.id) };
    },
  },
  {
    name: 'move_lanes_to_group',
    description: 'File KEYFRAMES lanes of the active song into a group (at its end), or to the top level (group ""). A lane brings the rest of its vec2 / vec3 / colour parameter. One undo step and a LOG line. A lane in a LOCKED group, or a LOCKED target, is refused. Only the organisation changes: the lanes keep their ids, names, addresses, keys, routes and exports.',
    inputSchema: obj({ lanes: { type: 'array', items: { type: 'string' }, description: 'lane ids or names' }, group: str('group id / path; "" = top level'), song: str('must be the active song when given') }, ['lanes', 'group']),
    run: (a) => {
      only(a, ['lanes', 'group', 'song']);
      requireActiveSong(a.song);
      const lanes = lanesArg(a.lanes);
      const to = homeArg(a.group, 'group');
      refuseIfLocked(to, 'move_lanes_to_group');
      const tree = groupTree();
      for (const t of lanes) refuseIfLocked(tree.laneGroup.get(t.id) ?? null, `move ${t.name.trim() || t.id}`);
      const moved = setLanesGroup(lanes.map((t) => t.id), to, BY);
      return { moved, group: to, path: to ? groupPath(to) : '(top level)', ...(moved ? {} : { unchanged: true, note: 'those lanes are in that group already' }) };
    },
  },
  {
    name: 'ungroup_keyframe_group',
    description: 'Remove a KEYFRAMES group of the active song: its lanes, parameters and sub-groups stay where they are, in the group it sat in (or the top level), with everything on them. One undo step and a LOG line. Refused while it is LOCKED.',
    inputSchema: obj({ group: str('group id, path or a name only one group has'), song: str('must be the active song when given') }, ['group']),
    run: (a) => {
      only(a, ['group', 'song']);
      requireActiveSong(a.song);
      const g = groupArg(a.group);
      refuseIfLocked(g.id, 'ungroup_keyframe_group');
      const path = groupPath(g.id);
      if (!ungroupGroup(g.id, BY)) throw new Error('the group could not be ungrouped — the LOG says why');
      return { ungrouped: g.id, path };
    },
  },
  {
    name: 'copy_keyframe_groups',
    description: 'COPY GROUPS TO…: build the active song\'s KEYFRAMES groups in other songs (found there by path, case aside, or made — names, colours, nesting, folding; not LOCK or MUTE) and file each lane there that is named like a lane of a group here into that group. Lanes with no match, or in a group LOCKED there, stay where they are. ONE undo step for every song (Ctrl+Z here or in any of them). songs: ids or names; left out, every other song in the set.',
    inputSchema: obj({ songs: { type: 'array', items: { type: 'string' }, description: 'song ids or names; empty = every other song' } }),
    run: (a) => {
      only(a, ['songs']);
      requireActiveSong(undefined);
      if (!E.kfGroups.length) throw new Error('the active song has no KEYFRAMES group to copy — add_keyframe_group first');
      const all = useApp.getState().songs.filter((s) => s.id !== E.songId).map((s) => s.id);
      const ids = a.songs === undefined || (Array.isArray(a.songs) && !a.songs.length) ? all : (Array.isArray(a.songs) ? a.songs : [a.songs]).map((r) => resolveSongRef(r).song.id);
      const targets = ids.filter((id) => id !== E.songId);
      if (!targets.length) throw new Error('no other song to copy to');
      return { songs: copyGroupsToSongs(targets, BY) };
    },
  },
];
