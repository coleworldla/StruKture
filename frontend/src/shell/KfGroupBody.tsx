/**
 * KEYFRAMES groups [0.49.0] in the right-click dialog: the GROUP body (a group's header, in the list or on the canvas),
 * its COPY GROUPS TO… sub-body, and the MOVE TO GROUP row the LANE and PARAMETER bodies carry. Every action is one ⌘Z
 * (folding is view) and a LOG line — kfGroupEdits.ts does the work, kfGroupView.ts the selection and SHOW ONLY.
 */
import { useMemo, useState } from 'react';
import { useApp, type KfMenuState } from '@/store/app';
import { E } from '@/engine/state';
import { SECCOLORS } from '@/engine/analysis';
import { groupAndBelow, groupFlaggedBy, groupName, groupPath, groupTree, KF_GROUP_COLORS, lanesInGroup, laneFlaggedBy, moveInTree, resolvedParents } from '@/engine/kfGroups';
import { copyGroupsToSongs, createGroup, findKfGroup, moveGroupBy, setGroupCollapsed, setGroupColor, setGroupFlag, setGroupParent, setLanesGroup, ungroupGroup } from '@/engine/kfGroupEdits';
import { selectGroupKeys, showOnlyGroup } from '@/engine/kfGroupView';
import { pruneKfSelection } from '@/engine/drawKf';
import { Chip, Item, Row } from './kfMenuParts';

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
/** the colours a group can take: the group palette, then the lane swatches it does not have */
export const GROUP_SWATCHES = [...new Set([...KF_GROUP_COLORS, ...SECCOLORS, '#e8eaf0', '#f36f7c'].map((c) => c.toLowerCase()))];

/** Focus a group's name field in the list, its text selected to type over (Rename…, a new group). */
export function focusGroupName(id: string): void {
  requestAnimationFrame(() => {
    const el = document.querySelector<HTMLInputElement>(`[data-kf-group="${id}"] .kf-fname`);
    el?.focus(); el?.select();
  });
}

/** The GROUP dialog: everything a group does. */
export function KfGroupBody({ m, groupId, close }: { m: KfMenuState; groupId: string; close: () => void }) {
  const g = findKfGroup(groupId)!;
  const tree = groupTree();
  const lanes = lanesInGroup(g.id, tree);
  const keys = E.kfTracks.filter((t) => lanes.includes(t.id)).reduce((n, t) => n + t.keys.length, 0);
  const path = groupPath(g.id);
  const inside = groupAndBelow(g.id, tree);
  const lock = groupFlaggedBy(g.id, 'locked');
  const muteAbove = groupFlaggedBy(g.id, 'muted');
  const lockAbove = lock && lock.id !== g.id ? lock : undefined;
  const parent = resolvedParents(E.kfGroups).get(g.id) ?? null;
  const solo = E.kfSoloGroup === g.id;
  const up = !!moveInTree({ group: g.id }, -1), down = !!moveInTree({ group: g.id }, 1);
  const anyFolded = inside.some((x) => x.collapsed);
  const below = new Set(inside.map((x) => x.id));
  const homes = E.kfGroups.filter((x) => !below.has(x.id) && x.id !== parent);
  const songs = useApp.getState().songs.filter((s) => s.id !== E.songId).length;
  return (
    <>
      <div className="cap" style={{ color: g.color }}>{`${path} · ${plural(lanes.length, 'lane')} · ${plural(keys, 'key')}${g.locked ? ' · LOCKED' : ''}${g.muted ? ' · MUTED' : ''}`.toUpperCase()}</div>
      <Item icon="▭" name={`Select its ${plural(keys, 'key')}${anyFolded ? ' (opens it)' : ''}`} off={!keys || !!lock}
        help={lock ? `${path} is LOCKED${lockAbove ? ` by ${groupPath(lockAbove.id)}` : ''}: its keys cannot be selected or edited — unlock it first.` : keys ? `Select every key on the ${plural(lanes.length, 'lane')} inside ${path} (its sub-groups' too), in place of the current selection — so a drag, the box, the arrows, BEND, COPY / CUT and the moves work on the whole group. Folded groups and parameters inside it open first.` : `No lane inside ${path} has a key yet.`}
        onClick={() => { selectGroupKeys(g.id); close(); }} />
      <Item icon={solo ? '⤡' : '⤢'} name={solo ? 'Show every lane again' : 'Show only this group'}
        help={solo ? 'Bring back every lane and group (Esc does the same). View only — nothing is saved.' : `Show ${path} alone at the top of KEYFRAMES — its lanes and sub-groups, nothing else — until you click again or press Esc. View only, never saved; a range then works on its lanes alone.`}
        onClick={() => { showOnlyGroup(solo ? null : g.id); close(); }} />
      <Item icon="L" name={g.locked ? 'Unlock — its lanes can be edited again' : 'Lock — its lanes take no edit'} fg={g.locked ? '#ffc94d' : undefined}
        help={g.locked
          ? `Unlock ${path}: its lanes take keys, drags, DRAW, GENERATOR and MCP writes again${lockAbove ? ` — they stay LOCKED by ${groupPath(lockAbove.id)}` : ''}. One undo step.`
          : `Lock ${path}: no key on its ${plural(lanes.length, 'lane')} (sub-groups included) can be added, moved or deleted — by a drag, the box, DRAW, a range, GENERATOR, CURVE LAB or the MCP — and no lane goes in or out until it is unlocked. Saved with the song; one undo step. Routes and exports keep reading the lanes.`}
        onClick={() => { setGroupFlag(g.id, 'locked', !g.locked); pruneKfSelection(); close(); }} />
      <Item icon="M" name={g.muted ? 'Unmute — its routes send again' : 'Mute — its routes send nothing'} fg={g.muted ? '#f36f7c' : undefined}
        help={g.muted
          ? `Unmute ${path}: the routes reading its lanes send again${muteAbove && muteAbove.id !== g.id ? ` — they stay MUTED by ${groupPath(muteAbove.id)}` : ''}. One undo step.`
          : `Mute ${path}: every route (OSC, MIDI, DMX) reading one of its ${plural(lanes.length, 'lane')} sends nothing while it is on — the receivers keep their last value, ROUTING marks the routes MUTED. This changes what goes out live; exports and the bridges are not touched. Saved with the song; one undo step.`}
        onClick={() => { setGroupFlag(g.id, 'muted', !g.muted); close(); }} />
      <Row cap="FOLD">
        <Chip on={!!g.collapsed} help={g.collapsed ? `Open ${path}: its lanes and sub-groups get their rows back. View — saved with the song, no undo step.` : `Fold ${path} into its header strip — the strip still ticks where its keys are. View — saved with the song, no undo step.`}
          onClick={() => { setGroupCollapsed(g.id, !g.collapsed); pruneKfSelection(); }}>{g.collapsed ? '▸ OPEN' : '▾ FOLD'}</Chip>
        <Chip off={inside.length < 2 && !g.collapsed} help={`Open ${path} and every group inside it.`} onClick={() => { setGroupCollapsed(g.id, false, true); pruneKfSelection(); }}>OPEN ALL</Chip>
        <Chip off={inside.length < 2 && !!g.collapsed} help={`Fold ${path} and every group inside it, so each opens folded.`} onClick={() => { setGroupCollapsed(g.id, true, true); pruneKfSelection(); }}>FOLD ALL</Chip>
      </Row>
      <Row cap="COLOUR">
        {GROUP_SWATCHES.map((c) => (
          <div key={c} className={`kfm-swatch${g.color.toLowerCase() === c ? ' on' : ''}`} style={{ background: c }} title={c}
            data-help-title="Group colour" data-help={g.color.toLowerCase() === c ? `${path} is ${c} now.` : `Colour ${path} ${c} — its header in the list and its strip on the lanes. One undo step.`}
            onClick={() => setGroupColor(g.id, c)} />
        ))}
      </Row>
      <div className="kfm-sep" />
      <Item icon="✎" name="Rename…" help={`Close this dialog and put the cursor in ${path}'s name field in the list, the name selected to type over.`}
        onClick={() => { close(); focusGroupName(g.id); }} />
      <Item icon="+" name="New group inside it" off={!!lock}
        help={lock ? `${path} is LOCKED: nothing goes into it until it is unlocked.` : `Make an empty group inside ${path} — a sub-group — and put the cursor in its name. Move lanes into it with their dialog's MOVE TO GROUP, or drag a lane's dot onto its header. One undo step.`}
        onClick={() => { const n = createGroup({ parent: g.id }); close(); if (n) focusGroupName(n.id); }} />
      <Item icon="▲" name="Move up" off={!up} help={up ? `Move ${path} one place up among what sits beside it — with everything inside it. One undo step.` : lanes.length ? 'Already the first in its group.' : 'An empty group sits after the groups and lanes beside it — put a lane in it to move it among them.'}
        onClick={() => { moveGroupBy(g.id, -1); close(); }} />
      <Item icon="▼" name="Move down" off={!down} help={down ? `Move ${path} one place down among what sits beside it — with everything inside it. One undo step.` : lanes.length ? 'Already the last in its group.' : 'An empty group sits after the groups and lanes beside it — put a lane in it to move it among them.'}
        onClick={() => { moveGroupBy(g.id, 1); close(); }} />
      {(parent || homes.length > 0) && (
        <Row cap="MOVE INTO">
          {parent && <Chip help={`Take ${path} out to the top level of KEYFRAMES, with everything inside it, right below where it sat. One undo step.`} onClick={() => { setGroupParent(g.id, null); close(); }}>TOP LEVEL</Chip>}
          {homes.map((x) => (
            <Chip key={x.id} off={!!groupFlaggedBy(x.id, 'locked')} title={groupPath(x.id)}
              help={groupFlaggedBy(x.id, 'locked') ? `${groupPath(x.id)} is LOCKED: nothing goes into it until it is unlocked.` : `Put ${path} inside ${groupPath(x.id)}, with everything inside it, at its end. One undo step.`}
              onClick={() => { setGroupParent(g.id, x.id); close(); }}>{groupPath(x.id).toUpperCase()}</Chip>
          ))}
        </Row>
      )}
      <div className="kfm-sep" />
      <Item icon="⇉" name="Copy groups to other songs…" off={!songs}
        help={songs ? "Build this song's groups in the songs you pick, and file their lanes into them by name — one undo step for all of them." : 'There is no other song in the set to copy to.'}
        onClick={() => useApp.getState().setKfMenu({ ...m, sub: 'copygroups' })} />
      <Item icon="⤫" name="Ungroup (what is inside stays)" off={!!lock}
        help={lock ? `${path} is LOCKED: unlock it before ungrouping.` : `Remove ${path}; its lanes, parameters and sub-groups stay where they are, ${parent ? `in ${groupPath(parent)}` : 'at the top level'}, with everything on them. One undo step.`}
        onClick={() => { ungroupGroup(g.id); close(); }} />
    </>
  );
}

/**
 * COPY GROUPS TO…: the songs to build this song's groups in (every other song ticked to begin with), then COPY — their
 * lanes filed by name, ONE undo step. What it copies: the groups' names, colours, nesting and folding; LOCK and MUTE
 * stay this song's.
 */
export function CopyGroupsBody({ close, back }: { close: () => void; back: () => void }) {
  const songs = useApp((s) => s.songs).filter((s) => s.id !== E.songId);
  const [pick, setPick] = useState<Set<string>>(() => new Set(songs.map((s) => s.id)));
  const groups = E.kfGroups.length;
  const named = useMemo(() => { const t = groupTree(); return E.kfTracks.filter((tr) => t.laneGroup.get(tr.id) && tr.name.trim()).length; }, []);
  const all = pick.size === songs.length;
  return (
    <>
      <div className="cap" style={{ color: '#7dd8ff' }}>{`COPY ${plural(groups, 'GROUP')} TO OTHER SONGS`}</div>
      <p className="kfm-note">Each song you tick gets these groups (found there by name, or made) and its lanes are filed into them by name — {plural(named, 'named lane')} here sit in a group. Lanes with no match stay where they are; LOCK and MUTE are not copied. One undo step for every song.</p>
      <Row cap="SONGS">
        <Chip on={all} help={all ? 'Untick every song.' : 'Tick every other song in the set.'} onClick={() => setPick(all ? new Set() : new Set(songs.map((s) => s.id)))}>{all ? 'NONE' : 'ALL'}</Chip>
      </Row>
      <div className="kfm-songs">
        {songs.map((s) => (
          <label key={s.id} className="kfm-song" data-help-title={s.name} data-help={`Copy the groups into ${s.name} and file its lanes by name.`}>
            <input type="checkbox" checked={pick.has(s.id)} onChange={(e) => { const n = new Set(pick); if (e.currentTarget.checked) n.add(s.id); else n.delete(s.id); setPick(n); }} />{s.name}
          </label>
        ))}
      </div>
      <div className="kfm-sep" />
      <Item icon="⇉" name={`Copy to ${plural(pick.size, 'song')}`} off={!pick.size || !groups} fg="#7dd8ff"
        help={pick.size ? `Build the groups in the ${plural(pick.size, 'ticked song')} and file their lanes — one undo step; the LOG says what each song got.` : 'Tick at least one song.'}
        onClick={() => { copyGroupsToSongs([...pick]); close(); }} />
      <Item icon="‹" name="back" help="Back to the group's dialog." onClick={back} />
    </>
  );
}

/**
 * MOVE TO GROUP in a lane's or a parameter's dialog: TOP LEVEL, every group, and NEW GROUP (one made around these lanes,
 * inside the group they are in). Nothing on a LOCKED lane — its dialog says why.
 */
export function MoveToGroupRow({ laneIds, what, close }: { laneIds: string[]; what: string; close: () => void }) {
  const t = groupTree();
  const at = t.laneGroup.get(laneIds[0]) ?? null;
  const locked = laneIds.some((id) => !!laneFlaggedBy(id, 'locked'));
  if (locked) return null;
  return (
    <Row cap="MOVE TO GROUP">
      {at && <Chip help={`Take ${what} out of ${groupPath(at)} to the top level, right below that group. One undo step.`} onClick={() => { setLanesGroup(laneIds, null); close(); }}>TOP LEVEL</Chip>}
      {E.kfGroups.filter((g) => g.id !== at).map((g) => {
        const lock = groupFlaggedBy(g.id, 'locked');
        return (
          <Chip key={g.id} off={!!lock} title={groupPath(g.id)}
            help={lock ? `${groupPath(g.id)} is LOCKED: nothing goes into it until it is unlocked.` : `Put ${what} into ${groupPath(g.id)}, at its end — names, addresses, routes and exports stay as they are. One undo step.`}
            onClick={() => { setLanesGroup(laneIds, g.id); close(); }}><span className="kfm-gdot" style={{ background: g.color }} />{groupName(g).toUpperCase()}</Chip>
        );
      })}
      <Chip help={`Make a new group with ${what} in it, where it is now${at ? ` (inside ${groupPath(at)})` : ''}, and put the cursor in its name. One undo step.`}
        onClick={() => { const n = createGroup({ laneIds }); close(); if (n) focusGroupName(n.id); }}>+ NEW GROUP</Chip>
    </Row>
  );
}

/** A LOCKED lane's or parameter's dialog says so, with UNLOCK one click away. */
export function LockedNote({ laneId, close }: { laneId: string; close: () => void }) {
  const by = laneFlaggedBy(laneId, 'locked');
  if (!by) return null;
  return (
    <Item icon="L" name={`LOCKED by ${groupPath(by.id)} — unlock it`} fg="#ffc94d"
      help={`This lane sits in ${groupPath(by.id)}, which is LOCKED: its keys, name and address take no edit. Click to unlock ${groupPath(by.id)} (one undo step).`}
      onClick={() => { setGroupFlag(by.id, 'locked', false); close(); }} />
  );
}
