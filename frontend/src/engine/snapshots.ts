/** Named song lane state. Pure capture/compare/restore plans; history and persistence belong to the action adapter. */
import type { KfTrack, ParameterGroup } from './state';
import type { LaneSnapshot } from './reuseTypes';
import { reuseSongFingerprint, type ReuseRefusal, type ReuseSongContext } from './movesLibrary';

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const owner = (groups: readonly ParameterGroup[], id: string) => { for (const group of groups) { const component = group.components.find((p) => p.scalarTrackId === id); if (component) return { group, component }; } return null; };
export interface SnapshotLaneChange { id: string; name: string; fields: string[] }
export interface PreparedSnapshot {
  songId: string; snapshot: LaneSnapshot; fingerprint: string; tracks: KfTrack[]; groups: ParameterGroup[];
  added: SnapshotLaneChange[]; removed: SnapshotLaneChange[]; changed: SnapshotLaneChange[];
  skipped: { id: string; name: string; reason: string }[]; hasChanges: boolean; groupChanges: boolean; layout: boolean; trackIds: string[];
}

export function captureSnapshot(c: ReuseSongContext, scope: LaneSnapshot['scope'], meta: Pick<LaneSnapshot, 'id' | 'name' | 'createdAt'>): LaneSnapshot | ReuseRefusal {
  let tracks: readonly KfTrack[] = c.tracks, groups: readonly ParameterGroup[] = c.groups;
  const extra: Pick<LaneSnapshot, 'laneOwner' | 'constants'> = {};
  if (scope.kind === 'lane') {
    const tr = c.tracks.find((t) => t.id === scope.trackId);
    if (!tr) return { refused: 'The lane no longer exists.' };
    tracks = [tr]; groups = [];
    const own = owner(c.groups, tr.id);
    if (own) { extra.laneOwner = { groupId: own.group.id, componentId: own.component.id }; extra.constants = [{ trackId: tr.id, value: own.component.constantValue }]; }
  } else if (scope.kind === 'parameter') {
    const g = c.groups.find((p) => p.id === scope.groupId);
    if (!g) return { refused: 'The parameter no longer exists.' };
    const ids = new Set(g.components.map((p) => p.scalarTrackId));
    tracks = c.tracks.filter((t) => ids.has(t.id)); groups = [g];
    if (tracks.length !== ids.size) return { refused: 'The parameter has missing lanes.' };
  }
  return clone({ ...meta, scope, tracks: [...tracks], groups: [...groups], ...extra });
}

export function prepareSnapshot(c: ReuseSongContext, snapshot: LaneSnapshot): PreparedSnapshot | ReuseRefusal {
  let tracks = [...c.tracks], groups = [...c.groups];
  const skipped: PreparedSnapshot['skipped'] = [];
  const scope = snapshot.scope;
  if (scope.kind === 'song') { tracks = clone(snapshot.tracks); groups = clone(snapshot.groups); }
  else if (scope.kind === 'parameter') {
    const group = snapshot.groups.find((g) => g.id === scope.groupId);
    if (!group) return { refused: 'The snapshot has no complete parameter.' };
    const mine = new Set(group.components.map((p) => p.scalarTrackId));
    const old = c.groups.find((g) => g.id === group.id);
    // Stable IDs may now belong to a different parameter: do not steal its components.
    const conflict = c.groups.find((g) => g.id !== group.id && g.components.some((p) => mine.has(p.scalarTrackId)));
    if (conflict) return { refused: `A captured lane now belongs to ${conflict.label}; restore the song snapshot to replace the complete layout.` };
    const drop = new Set(old?.components.map((p) => p.scalarTrackId) ?? []);
    const captured = new Map(snapshot.tracks.map((t) => [t.id, t]));
    tracks = tracks.flatMap((t) => captured.has(t.id) ? [clone(captured.get(t.id)!)] : drop.has(t.id) ? [] : [t]);
    for (const tr of snapshot.tracks) if (!tracks.some((t) => t.id === tr.id)) tracks.push(clone(tr));
    groups = groups.map((g) => g.id === group.id ? clone(group) : g);
    if (!old) groups.push(clone(group));
  } else {
    const tr = snapshot.tracks.find((t) => t.id === scope.trackId);
    if (!tr) return { refused: 'The snapshot has no captured lane.' };
    const own = owner(c.groups, tr.id), expected = snapshot.laneOwner;
    const present = tracks.some((t) => t.id === tr.id);
    const incompatible = expected ? !present || own?.group.id !== expected.groupId || own.component.id !== expected.componentId : !!own;
    if (incompatible) skipped.push({ id: tr.id, name: tr.name, reason: 'Parameter membership changed. Restore a complete parameter snapshot instead.' });
    else {
      tracks = present ? tracks.map((t) => t.id === tr.id ? clone(tr) : t) : [...tracks, clone(tr)];
      const saved = snapshot.constants?.find((p) => p.trackId === tr.id);
      if (saved && own) groups = groups.map((g) => g.id === own.group.id ? { ...g, components: g.components.map((p) => p.id === own.component.id ? { ...p, constantValue: saved.value } : p) } : g);
    }
  }
  const before = new Map(c.tracks.map((t) => [t.id, t])), after = new Map(tracks.map((t) => [t.id, t]));
  const added: SnapshotLaneChange[] = [], removed: SnapshotLaneChange[] = [], changed: SnapshotLaneChange[] = [];
  for (const tr of tracks) {
    const was = before.get(tr.id);
    if (!was) { added.push({ id: tr.id, name: tr.name, fields: ['lane'] }); continue; }
    const fields = [...new Set([...Object.keys(was), ...Object.keys(tr)])].filter((k) => !same(was[k as keyof KfTrack], tr[k as keyof KfTrack]));
    const a = owner(c.groups, tr.id), b = owner(groups, tr.id);
    if (!same(a, b)) fields.push('parameter');
    if (fields.length) changed.push({ id: tr.id, name: tr.name, fields });
  }
  for (const tr of c.tracks) if (!after.has(tr.id)) removed.push({ id: tr.id, name: tr.name, fields: ['lane'] });
  const groupChanges = !same(c.groups, groups), layout = !same(c.tracks.map((t) => t.id), tracks.map((t) => t.id));
  return { songId: c.songId, snapshot: clone(snapshot), fingerprint: reuseSongFingerprint(c), tracks, groups, added, removed, changed, skipped,
    hasChanges: !!(added.length || removed.length || changed.length || groupChanges || layout), groupChanges, layout,
    trackIds: [...new Set([...added, ...removed, ...changed].map((x) => x.id))] };
}
