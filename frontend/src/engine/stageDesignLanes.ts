/**
 * The lanes that program EZY Stage Design's fixture groups from KEYFRAMES. A lane's name says it all — `<group> › Colour R`,
 * `<group> › Level`, `<group> › Look` — and Stage Design reads the song's lanes and plays them on its own lights: no route,
 * no address. A colour is a real COLOR parameter with its strip on. Lanes made here are empty, and an empty lane says
 * nothing: the group keeps what its song in Stage Design does until the first key.
 *
 * Any other parameter of the fixtures has a plain lane under its own name: `<group> › Pan`, `<group> › Gobo 1`, 0 to 1 over
 * all the parameter can do. One fixture of a group: `<group> #3 › Pan`, counted from the audience's left; it lies over the
 * group's own lane. Stage Design sends such lanes here with keys, and says which parameters there are.
 */
import { E, type KfTrack } from './state';
import { bumpKeyframes, insertBeat, insertNear, newTrackId } from './keyframes';
import { secondsToBeat } from './tempoMap';
import { createParameters, ownerOfTrack } from './parameterGroups';
import { groupPath, KF_GROUP_COLORS, newGroupId, refuseLocked } from './kfGroups';
import { setKfGroups } from './kfGroupEdits';
import { pushUndo } from './notes';
import { SECCOLORS } from './analysis';
import { log } from '@/log/log';

export const STAGE_FOLDER = 'STAGE DESIGN';
/** Stage Design numbers a group's looks 1 to 99: a Look lane at n / 100 calls number n */
export const LOOK_STEPS = 100;

export type StageLane = 'Colour' | 'Level' | 'Look' | 'Speed' | 'Size' | 'Spread' | 'Side' | 'Out' | 'Zoom';
export const STAGE_LANES: readonly { what: StageLane; help: string }[] = [
  { what: 'Colour', help: 'The group\u2019s colour, keyed like any COLOR in KEYFRAMES: its strip, its picker, or the R, G and B lanes. A (alpha) is how much of it lies over the colour the look has: 1 is all of it.' },
  { what: 'Level', help: 'The group\u2019s brightness: 0 is dark, 1 is as bright as its light has it. A group that nothing lights is as bright as this lane.' },
  { what: 'Look', help: 'Which of the group\u2019s looks plays: 0.07 is look 7, 0 is none. Press a look below to key it at the playhead.' },
  { what: 'Speed', help: 'How fast the look that Look calls runs, in whole doublings so that it stays on the beat: 0.5 is as it was made, 0.75 twice, 1 four times, 0.25 half, 0 a quarter.' },
  { what: 'Size', help: 'How far the movements of the look that Look calls go: 0.5 is as they were made, 0 stands still, 1 is twice as far.' },
  { what: 'Spread', help: 'How far the fixtures of the group are apart in the look that Look calls: 0.5 is as it was made, 0 all together, 1 twice as far.' },
  { what: 'Side', help: 'Leans the whole group to one side: 0.5 is where it points by itself, 0 and 1 are 90\u00b0 to either side.' },
  { what: 'Out', help: 'Tilts the whole group over the audience or back: 0.5 is where it points by itself, 1 is 90\u00b0 further out, 0 is 90\u00b0 back.' },
  { what: 'Zoom', help: 'The width of its beams: 0 is the narrowest the fixture has, 1 the widest.' },
];

const flat = (s: string) => s.trim().split(/\s+/).join(' ').toLowerCase();
const spoken = (what: string) => { const w = flat(what); return w === 'color' ? 'colour' : w; };

/** What a lane or a parameter of this name says of which group — null for any other lane. */
export function stageLaneOf(name: string): { group: string; what: string } | null {
  const m = /^([\s\S]+)[›>]([^›>]+)$/.exec(name.trim());
  if (!m) return null;
  const group = flat(m[1]), what = spoken(m[2].replace(/^\s*(colou?r)\s+[rgba]\s*$/i, '$1'));
  return group && STAGE_LANES.some((l) => l.what.toLowerCase() === what) ? { group, what } : null;
}

/** The active song's lanes that say `what` of a group (four for a colour), in lane order. */
export function stageLanes(group: string, what: StageLane): KfTrack[] {
  const g = flat(group), w = what.toLowerCase();
  return E.kfTracks.filter((t) => {
    const said = stageLaneOf(ownerOfTrack(t.id)?.group.label ?? '') ?? stageLaneOf(t.name);
    return said?.group === g && said.what === w;
  });
}

const squeezed = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/** `Heads #3` → `Heads`: the group of a lane that is one fixture's */
export const stageGroupOf = (name: string) => name.replace(/\s*#\d+\s*$/, '');

/** The active song's lanes of one parameter of a group: the group's own, and those of single fixtures in it. */
export function stageParameterLanes(group: string, parameter: string): KfTrack[] {
  const g = flat(group), p = squeezed(parameter);
  return E.kfTracks.filter((t) => {
    const m = /^([\s\S]+)[›>]([^›>]+)$/.exec(t.name.trim());
    return !!m && squeezed(m[2]) === p && (flat(m[1]) === g || (/#\d+\s*$/.test(m[1]) && flat(stageGroupOf(m[1])) === g));
  });
}

/** The KEYFRAMES group STAGE DESIGN, or what to push when it is missing. Throws when it is LOCKED. */
function stageFolder(): { id: string; make: boolean } {
  const folder = E.kfGroups.find((g) => !g.parent && flat(g.name) === flat(STAGE_FOLDER));
  if (folder?.locked) throw new Error(`the KEYFRAMES group ${groupPath(folder.id)} is LOCKED — unlock it to put lanes in it`);
  return folder ? { id: folder.id, make: false } : { id: newGroupId(), make: true };
}
function makeFolder({ id, make }: { id: string; make: boolean }): string {
  if (make) setKfGroups([...E.kfGroups, { id, name: STAGE_FOLDER, color: KF_GROUP_COLORS[E.kfGroups.length % KF_GROUP_COLORS.length] }], false);
  return id;
}
const pushLane = (name: string, group: string, smooth: boolean) => E.kfTracks.push({ id: newTrackId(), name, addr: '', color: SECCOLORS[E.kfTracks.length % SECCOLORS.length], smooth, keys: [], group });

/** Make the plain lane of a parameter of a group, empty, unless it or one of its fixtures has one. One undo step; false when there was one. */
export function createParameterLane(group: string, parameter: string, stepped: boolean): boolean {
  if (!E.songId) throw new Error('open a song first — the lanes are the song’s');
  if (stageParameterLanes(group, parameter).length) return false;
  const folder = stageFolder(), name = `${group.trim()} › ${parameter.trim()}`;
  pushUndo({ label: 'STAGE DESIGN › lane' });
  pushLane(name, makeFolder(folder), !stepped);
  bumpKeyframes();
  log('info', 'keyframes', `STAGE DESIGN — lane made: ${name}`);
  return true;
}

/**
 * Make the lanes that are not there yet, empty, in the KEYFRAMES group STAGE DESIGN (made when missing). One undo step.
 * Returns the names made; none when all are there. Throws with the reason when they cannot be made.
 */
export function createStageLanes(groups: readonly string[], whats: readonly StageLane[]): string[] {
  if (!E.songId) throw new Error('open a song first — the lanes are the song’s');
  const wanted = groups.flatMap((g) => whats.map((what) => ({ group: g.trim(), what }))).filter(({ group, what }) => group && !stageLanes(group, what).length);
  if (!wanted.length) return [];
  const place = stageFolder();
  pushUndo({ label: 'STAGE DESIGN › lanes' });
  const folder = makeFolder(place);
  const made: string[] = [];
  for (const { group, what } of wanted) {
    const name = `${group} › ${what}`;
    if (what === 'Colour') {
      const { created } = createParameters([{
        label: name, kind: 'color', linkKeyEdits: true, colorStrip: true, colorSemantics: { space: 'sRGB', alpha: 'straight' }, folder,
        components: ['R', 'G', 'B', 'A'].map((c) => ({ label: c, constantValue: 1 })),
      }], { undo: false });
      if (created.length) made.push(name);
      continue;
    }
    pushLane(name, folder, what !== 'Look');
    made.push(name);
  }
  bumpKeyframes();
  log('info', 'keyframes', `STAGE DESIGN — ${made.length} lane${made.length === 1 ? '' : 's'} made: ${made.join(', ')}`);
  return made;
}

/** Key a look of a group at the playhead (0 = none), stepped, making its Look lane when it has none. A key already there takes the look. */
export function keyStageLook(group: string, number: number, seconds: number, snap: boolean): void {
  if (!E.songId || !E.A) throw new Error('open a song first — the look is keyed in it');
  const there = stageLanes(group, 'Look')[0];
  if (there && refuseLocked([there], 'key a look')) throw new Error('its Look lane is LOCKED');
  if (!there) createStageLanes([group], ['Look']); else pushUndo({ label: 'STAGE DESIGN › look' });
  keyStepped([stageLanes(group, 'Look')[0]], Math.max(0, Math.min(LOOK_STEPS - 1, Math.round(number))) / LOOK_STEPS, seconds, snap);
}

/** Key a value of a parameter at the playhead, stepped, on the group's lane and on those of its single fixtures; makes the group's lane when there is none. */
export function keyStageParameter(group: string, parameter: string, value: number, seconds: number, snap: boolean): void {
  if (!E.songId || !E.A) throw new Error('open a song first — the value is keyed in it');
  const there = stageParameterLanes(group, parameter);
  if (there.length && refuseLocked(there, 'key a value')) throw new Error(`${there.length > 1 ? 'one of its lanes' : 'its lane'} is LOCKED`);
  if (!there.length) createParameterLane(group, parameter, true); else pushUndo({ label: `STAGE DESIGN › ${parameter}` });
  keyStepped(stageParameterLanes(group, parameter), Math.max(0, Math.min(1, value)), seconds, snap);
}

function keyStepped(lanes: readonly KfTrack[], v: number, seconds: number, snap: boolean): void {
  const beat = insertBeat(secondsToBeat(E.A!, seconds), snap);
  for (const lane of lanes) {
    const near = lane.keys.find((k) => Math.abs(k[0] - beat) < insertNear(snap));
    if (near) { near[1] = v; near[2] = 'stepped'; } else { lane.keys.push([beat, v, 'stepped']); lane.keys.sort((a, b) => a[0] - b[0]); }
  }
  bumpKeyframes();
}
