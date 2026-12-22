/**
 * KEYFRAMES groups [0.49.0] — what a group does to the view and the selection: SELECT its keys, SHOW ONLY it, and the
 * group a reveal must open. View state only (no undo step); the edits are kfGroupEdits.ts.
 */
import { E, songDataFor, type KfPoint } from './state';
import { groupAndBelow, groupFlaggedBy, groupPath, groupTree, lanesInGroup, laneLocked } from './kfGroups';
import { findKfGroup, setKfGroups } from './kfGroupEdits';
import { refreshKeyframes } from './keyframes';
import { ownerOfTrack, setParamGroups } from './parameterGroups';
import { expandLane, pruneKfSelection, selectKeys } from './drawKf';
import { useApp } from '@/store/app';
import { log } from '@/log/log';

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/**
 * SELECT: every key of every lane in the group, its sub-groups' included — so a drag, the box, the arrows, BEND, COPY / CUT
 * and the moves act on the group at once. The group and everything folded inside it (groups and parameters) open first:
 * a key is only ever selected where it is drawn. A lane EXPAND shows alone, or a group shown alone that this one is not
 * inside, lets go first. LOCKED lanes have no key to select: a LOCKED group selects nothing (said in the LOG).
 * Returns how many keys it selected.
 */
export function selectGroupKeys(groupId: string, by?: string): number {
  const g = findKfGroup(groupId);
  if (!g) return 0;
  const by_ = by ? ` (${by})` : '';
  const lock = groupFlaggedBy(groupId, 'locked');
  if (lock) { log('warn', 'keyframes', `select ${groupPath(groupId)}: it is LOCKED${lock.id !== groupId ? ` (by ${groupPath(lock.id)})` : ''} — its keys cannot be selected or edited · unlock it first${by_}`); return 0; }
  if (E.kfSolo) expandLane(null);
  if (E.kfSoloGroup && !groupAndBelow(E.kfSoloGroup).some((x) => x.id === groupId)) E.kfSoloGroup = null;
  // open it, everything folded inside it and every group above it (view: saved, no step)
  const tree = groupTree();
  const inside = new Set(groupAndBelow(groupId, tree).map((x) => x.id));
  const above = new Set<string>();
  for (let p = tree.groups.get(groupId)?.parent ?? null; p; p = tree.groups.get(p)?.parent ?? null) above.add(p);
  if (E.kfGroups.some((x) => (inside.has(x.id) || above.has(x.id)) && x.collapsed)) {
    setKfGroups(E.kfGroups.map((x) => { if (!(inside.has(x.id) || above.has(x.id)) || !x.collapsed) return x; const n = { ...x }; delete n.collapsed; return n; }), false);
  }
  const lanes = lanesInGroup(groupId, tree);
  const params = new Set(lanes.map((id) => ownerOfTrack(id)?.group).filter((p) => p && p.collapsed).map((p) => p!.id));
  if (params.size) setParamGroups(E.paramGroups.map((p) => (params.has(p.id) ? { ...p, collapsed: false } : p)));
  if (E.songId) songDataFor(E.songId).kfGroups = E.kfGroups;
  const ids = new Set(lanes.filter((id) => !laneLocked(id)));
  const keys: KfPoint[] = [];
  for (const tr of E.kfTracks) if (ids.has(tr.id)) for (const k of tr.keys) keys.push(k);   // (never a spread: a 200k-key lane overflows the stack)
  selectKeys(keys);
  pruneKfSelection();
  refreshKeyframes();
  log('info', 'keyframes', keys.length ? `${groupPath(groupId)}: ${plural(keys.length, 'key')} on ${plural(ids.size, 'lane')} selected${by_}` : `${groupPath(groupId)}: no key on its ${plural(ids.size, 'lane')} to select${by_}`);
  return keys.length;
}

/**
 * SHOW ONLY: one group (null = every lane again) at the top of the list, alone — EXPAND's twin for a group. View state,
 * never saved. The selected lane, when it is not in the group, becomes the group's first lane (F and paste act on what is
 * on screen); a lane EXPAND shows alone lets go.
 */
export function showOnlyGroup(groupId: string | null, by?: string): boolean {
  const next = groupId && findKfGroup(groupId) ? groupId : null;
  if (next === E.kfSoloGroup) return false;
  if (E.kfSolo) expandLane(null);
  E.kfSoloGroup = next;
  E.kfScrollY = 0;
  if (next) {
    const g = findKfGroup(next)!;
    if (g.collapsed) setKfGroups(E.kfGroups.map((x) => { if (x.id !== next) return x; const n = { ...x }; delete n.collapsed; return n; }), false);
    const lanes = lanesInGroup(next);
    const app = useApp.getState();
    if (!app.kfSel || !lanes.includes(app.kfSel)) app.setKfSelAuto(lanes.find((id) => !laneLocked(id)) ?? lanes[0] ?? null);
    log('info', 'keyframes', `showing only ${groupPath(next)} — ⤡, Esc or its menu brings the other lanes back${by ? ` (${by})` : ''}`);
  } else log('info', 'keyframes', `showing every lane${by ? ` (${by})` : ''}`);
  pruneKfSelection();
  refreshKeyframes();
  return true;
}
