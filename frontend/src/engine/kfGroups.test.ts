/**
 * KEYFRAMES groups [0.49.0]: folders of lanes nested to any depth — the tree and the rows KEYFRAMES draws, every edit
 * with its undo step, LOCK and MUTE, the project file and the song library, COPY GROUPS TO… and the MCP tools.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { carryKfGroups, groupChain, groupOfLane, groupPath, groupTree, laneLocked, laneMuted, lanesInGroup, lockedLaneNames, lockedLanesChanged, moveInTree, resolvedParents, sanitizeKfGroups, treeLaneOrder } from './kfGroups';
import { copyGroupsToSongs, createGroup, groupByRef, moveGroupBy, renameGroup, setGroupCollapsed, setGroupFlag, setGroupParent, setLanesGroup, ungroupGroup } from './kfGroupEdits';
import { selectGroupKeys, showOnlyGroup } from './kfGroupView';
import { deleteParameter, groupLanes, kfRows, layoutKfRows, patchComponent, patchGroup, ungroup, KF_GROUP_ROW_PX, type KfRow } from './parameterGroups';
import { cutPartitions, songKey } from './backupPartitions';
import { songWorkOf } from './projectApply';
import { addKeyAtPlayhead, addTrack, clearKeys, deleteKeys, deleteTrack, duplicateLane, moveTrack, writeLanes } from './keyframes';
import { kfUi, selectKeys } from './drawKf';
import { clearHistory, redo, undo } from './notes';
import { loadProject, serializeProject, useProject, PROJECT_SCHEMA, type ProjectFile } from './project';
import { applyRecordToSong, recordFromSong, type SongRecord } from './library';
import { allSongData, E, setActiveSong, songDataFor, type KfGroup, type KfTrack } from './state';
import { routeLive, setMappings, type Mapping } from './routing';
import { handleMcpRequest } from './mcp';
import { useApp } from '@/store/app';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { usePrefs } from '@/persist/prefs';
import { useSettings, defaultSettings } from '@/settings/settings';
import { useLibrary } from './libraryStore';
import { clearLog, logEntries } from '@/log/log';
import type { Analysis } from './analysis';

const SHA = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const A = () => ({ beatDur: 0.5, dur: 60, totalBeats: 120, beats: [], downbeats: [], sections: [] }) as unknown as Analysis;
const lane = (id: string, name: string, keys: KfTrack['keys'] = [], group?: string): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: true, keys, ...(group ? { group } : {}) });
const kg = (id: string, name: string, extra: Partial<KfGroup> = {}): KfGroup => ({ id, name, color: '#7dd8ff', ...extra });

/** the rows as text: [GROUP] for a group's header, <P> for a parameter's, the lane's id — each indented by its depth */
const rowText = (rows: readonly KfRow[] = kfRows()) => rows.map((r) => {
  const pad = '  '.repeat(r.kind === 'folder' ? r.depth : r.depth ?? 0);
  return pad + (r.kind === 'folder' ? `[${r.folder.name}]` : r.kind === 'group' ? `<${r.group.label}>` : r.track.id);
});

function addSong(name: string, id: string): string {
  const i = useApp.getState().addSong({ name, dur: 60, bpm: 120, nEv: 0, source: `C:/music/${name}.wav`, id, fingerprint: { sha256: SHA, size: 9, durationSec: 60 } });
  return useApp.getState().songs[i].id;
}

/** an active song with lanes a b c d e (and the groups given) */
function startSong(tracks: KfTrack[] = ['a', 'b', 'c', 'd', 'e'].map((x) => lane(x, x.toUpperCase(), [[0, 0.2], [8, 0.8]])), groups: KfGroup[] = [], id = 'song_a'): void {
  const sid = useApp.getState().songs.some((s) => s.id === id) ? id : addSong(id, id);
  const d = songDataFor(sid);
  d.kfTracks = tracks;
  d.paramGroups = [];
  d.kfGroups = groups;
  d.analysis = A();
  setActiveSong(sid);
}

beforeEach(() => {
  setFileStore(new MemoryFileStore());
  usePrefs.setState({ home: '/Users/test/Documents/StruKture', recent: [], lastProject: '', mcpFollow: false, mcpDev: false });
  useLibrary.setState({ entries: [], scannedAt: 0 });
  useProject.setState({ path: '', name: '', dirty: false, started: false, loading: false });
  useSettings.getState().replace(defaultSettings());
  useApp.setState({ songs: [], activeSong: 0, kfSel: null });
  allSongData().clear();
  setActiveSong(null);
  setMappings([]);
  clearHistory();
  clearLog();
  kfUi.multi = new Set();
  kfUi.keySel = null;
});

describe('the tree and the rows KEYFRAMES draws', () => {
  it('a song with no group draws exactly the rows it always had', () => {
    startSong();
    groupLanes({ kind: 'vec2', label: 'P', trackIds: ['d', 'b'] });
    expect(rowText()).toEqual(['a', '<P>', 'd', 'b', 'c', 'e']);
    expect(kfRows().every((r) => r.kind === 'folder' || !('depth' in r) || r.depth === undefined)).toBe(true);
  });

  it('nests to any depth: a group sits where its first lane is, its lanes and sub-groups follow, an empty group last', () => {
    startSong([lane('a', 'A'), lane('b', 'B', [], 'g1'), lane('c', 'C', [], 'g2'), lane('d', 'D', [], 'g3'), lane('e', 'E')],
      [kg('g1', 'LIGHTING'), kg('g2', 'MOVERS', { parent: 'g1' }), kg('g3', 'WASH', { parent: 'g2' }), kg('g4', 'EMPTY', { parent: 'g1' })]);
    expect(rowText()).toEqual(['a', '[LIGHTING]', '  b', '  [MOVERS]', '    c', '    [WASH]', '      d', '  [EMPTY]', 'e']);
    expect(groupPath('g3')).toBe('LIGHTING › MOVERS › WASH');
    expect(lanesInGroup('g1')).toEqual(['b', 'c', 'd']);
  });

  it('a folded group is its header alone; SHOW ONLY keeps one group at the top; EXPAND (a lane) wins', () => {
    startSong([lane('a', 'A'), lane('b', 'B', [], 'g1'), lane('c', 'C', [], 'g2')], [kg('g1', 'LIGHTING'), kg('g2', 'MOVERS', { parent: 'g1' })]);
    setGroupCollapsed('g2', true);
    expect(rowText()).toEqual(['a', '[LIGHTING]', '  b', '  [MOVERS]']);
    expect(clearHistoryCount()).toBe(0);                                         // folding is view: no undo step
    setGroupCollapsed('g2', false);
    showOnlyGroup('g2');
    expect(rowText()).toEqual(['[MOVERS]', '  c']);
    E.kfSolo = 'a';
    expect(rowText()).toEqual(['a']);
    E.kfSolo = null;
    showOnlyGroup(null);
    expect(rowText()).toHaveLength(5);
  });

  it('a group header is a slim strip, folded or not', () => {
    startSong([lane('a', 'A', [], 'g1'), lane('b', 'B')], [kg('g1', 'G', { collapsed: true })]);
    const layout = layoutKfRows(kfRows(), 400);
    expect(layout.rows.map((r) => r.h)).toEqual([KF_GROUP_ROW_PX, 400 - KF_GROUP_ROW_PX]);
  });

  it('a parameter is one block, in the group of its first component; a group that is not there, or a loop, is the top level', () => {
    startSong([lane('a', 'A', [], 'g1'), lane('b', 'B', [], 'gone'), lane('c', 'C', [], 'g2')], [kg('g1', 'ONE', { parent: 'g2' }), kg('g2', 'TWO', { parent: 'g1' })]);
    expect(resolvedParents(E.kfGroups)).toEqual(new Map([['g1', null], ['g2', null]]));
    expect(groupOfLane('b')).toBeNull();
    groupLanes({ kind: 'vec2', label: 'P', trackIds: ['c', 'a'] });
    expect(groupOfLane('a')).toBe('g2');                                         // the block goes where its first component is
    // (a's own group ONE is left empty: a went with its parameter — ONE sits after the filled items)
    expect(rowText()).toEqual(['[TWO]', '  <P>', '  c', '  a', 'b', '[ONE]']);
  });
});

/** how many undo steps there are (the LOG names each undo) */
function clearHistoryCount(): number {
  let n = 0;
  while (undo()) n++;
  for (let i = 0; i < n; i++) redo();
  return n;
}

describe('the edits — one undo step each', () => {
  it('+ GROUP of lanes: where the first of them is, the lane order in tree order; undo takes it back', () => {
    startSong();
    const g = createGroup({ name: 'LIGHTING', laneIds: ['d', 'b'] })!;
    expect(rowText()).toEqual(['a', '[LIGHTING]', '  b', '  d', 'c', 'e']);
    expect(E.kfTracks.map((t) => t.id)).toEqual(['a', 'b', 'd', 'c', 'e']);
    expect(songDataFor('song_a').kfGroups).toBe(E.kfGroups);
    expect(logEntries().at(-1)!.msg).toBe('group LIGHTING made with 2 lanes');
    // grouping lanes that share a group makes a sub-group of it
    const sub = createGroup({ name: 'MOVERS', laneIds: ['d'] })!;
    expect(sub.parent).toBe(g.id);
    undo(); undo();
    expect(E.kfGroups).toEqual([]);
    expect(E.kfTracks.map((t) => [t.id, t.group])).toEqual(['a', 'b', 'c', 'd', 'e'].map((x) => [x, undefined]));
  });

  it('move to group: at the end of it; out to the top level, right below the group it left', () => {
    startSong([lane('a', 'A'), lane('b', 'B', [], 'g1'), lane('c', 'C', [], 'g1'), lane('d', 'D'), lane('e', 'E')], [kg('g1', 'G')]);
    expect(setLanesGroup(['e'], 'g1')).toBe(1);
    expect(rowText()).toEqual(['a', '[G]', '  b', '  c', '  e', 'd']);
    expect(setLanesGroup(['b'], null)).toBe(1);
    expect(rowText()).toEqual(['a', '[G]', '  c', '  e', 'b', 'd']);
    expect(setLanesGroup(['b'], null)).toBe(0);                                  // already there: nothing, no step
  });

  it('a vector parameter moves whole, from any of its lanes', () => {
    startSong([lane('a', 'A'), lane('x', 'X'), lane('y', 'Y'), lane('b', 'B', [], 'g1')], [kg('g1', 'G')]);
    groupLanes({ kind: 'vec2', label: 'P', trackIds: ['x', 'y'] });
    setLanesGroup(['y'], 'g1');
    expect(rowText()).toEqual(['a', '[G]', '  b', '  <P>', '  x', '  y']);
    expect(E.kfTracks.filter((t) => t.group === 'g1').map((t) => t.id)).toEqual(['b', 'x', 'y']);
  });

  it('Move up / down stay among the siblings; an empty group moves among the empty ones', () => {
    startSong([lane('a', 'A', [], 'g1'), lane('b', 'B', [], 'g2'), lane('c', 'C')], [kg('g1', 'ONE'), kg('g2', 'TWO'), kg('g3', 'E1'), kg('g4', 'E2')]);
    expect(rowText()).toEqual(['[ONE]', '  a', '[TWO]', '  b', 'c', '[E1]', '[E2]']);
    expect(moveGroupBy('g2', -1)).toBe(true);
    expect(rowText()).toEqual(['[TWO]', '  b', '[ONE]', '  a', 'c', '[E1]', '[E2]']);
    expect(moveGroupBy('g2', -1)).toBe(false);                                   // the first already
    expect(moveTrack('c', -1)).toBe(true);                                       // a lane trades places with a whole group
    expect(rowText()).toEqual(['[TWO]', '  b', 'c', '[ONE]', '  a', '[E1]', '[E2]']);
    expect(moveTrack('a', -1)).toBe(false);                                      // never out of its group
    expect(moveGroupBy('g4', -1)).toBe(true);
    expect(rowText().slice(-2)).toEqual(['[E2]', '[E1]']);
    expect(moveInTree({ group: 'g4' }, -1)).toBeNull();                          // an empty group never goes above a filled one
  });

  it('with no group in the song, Move up / down is the block move it always was', () => {
    startSong();
    expect(moveTrack('c', -1)).toBe(true);
    expect(E.kfTracks.map((t) => t.id)).toEqual(['a', 'c', 'b', 'd', 'e']);
    expect(moveTrack('a', -1)).toBe(false);
  });

  it('a group goes inside another with everything in it — never inside itself', () => {
    startSong([lane('a', 'A', [], 'g1'), lane('b', 'B', [], 'g2'), lane('c', 'C', [], 'g3')], [kg('g1', 'ONE'), kg('g2', 'TWO', { parent: 'g1' }), kg('g3', 'THREE')]);
    expect(setGroupParent('g1', 'g2')).toBe(false);
    expect(setGroupParent('g3', 'g2')).toBe(true);
    expect(rowText()).toEqual(['[ONE]', '  a', '  [TWO]', '    b', '    [THREE]', '      c']);
    expect(setGroupParent('g3', null)).toBe(true);
    expect(rowText()).toEqual(['[ONE]', '  a', '  [TWO]', '    b', '[THREE]', '  c']);
  });

  it('UNGROUP: what was inside stays where it is, in the group above', () => {
    startSong([lane('a', 'A', [], 'g2'), lane('b', 'B', [], 'g3'), lane('c', 'C', [], 'g1')], [kg('g1', 'TOP'), kg('g2', 'MID', { parent: 'g1' }), kg('g3', 'LOW', { parent: 'g2' })]);
    expect(rowText()).toEqual(['[TOP]', '  [MID]', '    a', '    [LOW]', '      b', '  c']);
    ungroupGroup('g2');
    expect(rowText()).toEqual(['[TOP]', '  a', '  [LOW]', '    b', '  c']);
    expect(E.kfGroups.find((g) => g.id === 'g3')!.parent).toBe('g1');
  });

  it('a name typed in the list takes no step; the menu\'s and the MCP\'s take one', () => {
    startSong([lane('a', 'A', [], 'g1')], [kg('g1', 'G')]);
    renameGroup('g1', 'LIGHT', false);
    renameGroup('g1', 'LIGHTING');
    expect(E.kfGroups[0].name).toBe('LIGHTING');
    undo();
    expect(E.kfGroups[0].name).toBe('LIGHT');
  });

  it('a lane added with a group, a duplicate and a delete keep the tree whole', () => {
    startSong([lane('a', 'A', [[0, 1]], 'g1'), lane('b', 'B')], [kg('g1', 'G')]);
    const t = addTrack('g1');
    expect(groupOfLane(t.id)).toBe('g1');
    const copy = duplicateLane(E.kfTracks[0])!;
    expect(copy.group).toBe('g1');
    deleteTrack('a');
    expect(lanesInGroup('g1')).toEqual([copy.id, t.id]);
  });
});

describe('LOCK — a group\'s lanes take no edit', () => {
  const locked = () => startSong([lane('a', 'A', [[0, 0.2], [8, 0.8]], 'g2'), lane('b', 'B', [[0, 0.5], [8, 0.5]])], [kg('g1', 'TOP', { locked: true }), kg('g2', 'SUB', { parent: 'g1' })]);

  it('a sub-group of a LOCKED group is locked too; its rows say so', () => {
    locked();
    expect(laneLocked('a')).toBe(true);
    expect(laneLocked('b')).toBe(false);
    expect(kfRows().find((r) => r.kind === 'track' && r.track.id === 'a')).toMatchObject({ locked: true });
  });

  it('F, CLEAR, delete, duplicate and the keys of a selection leave it as it was — said in the LOG', () => {
    locked();
    const before = JSON.stringify(E.kfTracks[0].keys);
    expect(addKeyAtPlayhead(E.kfTracks[0], 1, false)).toBeNull();
    clearKeys(E.kfTracks[0]);
    expect(deleteTrack('a')).toBe('a');
    expect(duplicateLane(E.kfTracks[0])).toBeNull();
    expect(deleteKeys(E.kfTracks[0].keys)).toBe(0);
    selectKeys(E.kfTracks.flatMap((t) => t.keys));
    expect([...kfUi.multi].every((k) => E.kfTracks[1].keys.includes(k))).toBe(true);
    expect(JSON.stringify(E.kfTracks[0].keys)).toBe(before);
    expect(logEntries().filter((e) => e.level === 'warn' && /A sits in TOP › SUB, which is LOCKED \(by TOP\)/.test(e.msg))).toHaveLength(4);
  });

  it('a write across lanes (a range, a paste, a move) writes the others and leaves the LOCKED lane alone', () => {
    locked();
    const [a, b] = E.kfTracks;
    const r = writeLanes('range clear · test', [{ id: a.id, base: a.keys, keys: [] }, { id: b.id, base: b.keys, keys: [[0, 1], [8, 1]] }]);
    expect(r.changed).toBe(1);
    expect(a.keys).toHaveLength(2);
    expect(b.keys).toEqual([[0, 1], [8, 1]]);
    expect(logEntries().at(-1)!.msg).toBe('range clear · test — 1 LOCKED lane left as it was');
  });

  it('nothing goes in or out of it, and it is not ungrouped — until it is unlocked', () => {
    locked();
    expect(setLanesGroup(['b'], 'g2')).toBe(0);
    expect(setLanesGroup(['a'], null)).toBe(0);
    expect(ungroupGroup('g1')).toBe(false);
    expect(createGroup({ name: 'X', parent: 'g2' })).toBeNull();
    setGroupFlag('g1', 'locked', false);
    expect(setLanesGroup(['b'], 'g2')).toBe(1);
  });

  it('SELECT takes a group with a 200,000-key lane [0.64.0]', () => {
    startSong();
    E.kfGroups = [kg('g1', 'BIG')]; songDataFor(E.songId!).kfGroups = E.kfGroups;
    E.kfTracks[0].group = 'g1';
    E.kfTracks[0].keys = Array.from({ length: 200_000 }, (_, k) => [k / 1000, 0.5] as KfTrack['keys'][number]);
    expect(selectGroupKeys('g1')).toBe(200_000);
  });

  it('SELECT on a LOCKED group selects nothing; on another, every key of its lanes (sub-groups opened)', () => {
    locked();
    expect(selectGroupKeys('g2')).toBe(0);
    setGroupFlag('g1', 'locked', false);
    setGroupCollapsed('g2', true);
    expect(selectGroupKeys('g1')).toBe(2);
    expect(E.kfGroups.find((g) => g.id === 'g2')!.collapsed).toBeUndefined();
  });
});

describe('MUTE — the routes reading a group\'s lanes send nothing', () => {
  it('a route on a lane of a MUTED group (or one inside it) sends nothing until it is unmuted', () => {
    startSong([lane('a', 'A', [[0, 0.25], [120, 0.25]], 'g2'), lane('b', 'B', [[0, 0.5], [120, 0.5]])], [kg('g1', 'TOP'), kg('g2', 'SUB', { parent: 'g1' })]);
    const route = (id: string, src: string): Mapping => ({ id, src, curve: 'kf:' + src, color: '#fff', target: 'TouchDesigner', kind: 'OSC', addr: '/' + src, on: true, songId: null, addrAuto: false });
    setMappings([route('ra', 'a'), route('rb', 'b')]);
    const [ra, rb] = [route('ra', 'a'), route('rb', 'b')];
    expect(routeLive(ra, 2, 60).value).toBeCloseTo(0.25);
    setGroupFlag('g1', 'muted', true);
    expect(laneMuted('a')).toBe(true);
    expect(routeLive(ra, 2, 60)).toMatchObject({ value: null, input: null, muted: true });
    expect(routeLive(rb, 2, 60)).toMatchObject({ muted: false });
    expect(routeLive(rb, 2, 60).value).toBeCloseTo(0.5);
    expect(logEntries().at(-1)!.msg).toBe('group TOP MUTED — 1 route reads its lane: nothing is sent on them until it is unmuted (ROUTING marks them MUTED)');
    undo();
    expect(routeLive(ra, 2, 60).value).toBeCloseTo(0.25);
  });
});

describe('saved with the song', () => {
  function buildShow() {
    const id = addSong('Fathom', 'song_ba7816bf8f01');
    startSong([lane('a', 'Wash', [[0, 0.1], [8, 0.9]]), lane('b', 'Spot'), lane('c', 'Layer')], [], id);
    const L = createGroup({ name: 'LIGHTING', laneIds: ['a', 'b'] })!;
    const M = createGroup({ name: 'MOVERS', laneIds: ['b'] })!;
    setGroupFlag(M.id, 'muted', true);
    setGroupCollapsed(L.id, true);
    return { id, L, M };
  }

  it('round-trips through the project file (schema 10), folded, muted and nested', async () => {
    const { L, M } = buildShow();
    useProject.setState({ name: 'Show', started: true });
    const file = JSON.parse(JSON.stringify(serializeProject())) as ProjectFile;
    expect(file.strukture.schema).toBe(PROJECT_SCHEMA);
    // groups came with schema 10; FILLER slots made it 11 [0.58.0]
    expect(PROJECT_SCHEMA).toBeGreaterThanOrEqual(10);
    expect(file.strukture.keyframeGroups!.map((g) => [g.name, g.parent ?? null, !!g.collapsed, !!g.muted])).toEqual([['LIGHTING', null, true, false], ['MOVERS', L.id, false, true]]);
    E.kfGroups = [];
    await loadProject(file);
    const d = songDataFor(useApp.getState().songs[0].id);
    expect(d.kfGroups!.map((g) => g.id)).toEqual([L.id, M.id]);
    expect(d.kfTracks.map((t) => [t.id, t.group ?? null])).toEqual([['a', L.id], ['b', M.id], ['c', null]]);
    expect(d.kfTracks[0].keys).toEqual([[0, 0.1], [8, 0.9]]);
  });

  it('a song with no group writes no keyframeGroups and no lane group at all — what 0.48 wrote', () => {
    startSong([lane('a', 'A')], [], addSong('Plain', 'song_plain'));
    useProject.setState({ name: 'Show', started: true });
    const file = serializeProject();
    expect('keyframeGroups' in file.strukture).toBe(false);
    expect(file.strukture.keyframeTracks.every((t) => !('group' in t))).toBe(true);
  });

  it('a schema-9 file opens with every lane at the top level', async () => {
    buildShow();
    useProject.setState({ name: 'Show', started: true });
    const old = JSON.parse(JSON.stringify(serializeProject())) as ProjectFile;
    old.strukture.schema = 9;
    delete old.strukture.keyframeGroups;
    await loadProject(old);
    const d = songDataFor(useApp.getState().songs[0].id);
    expect(d.kfGroups).toEqual([]);
    expect(d.kfTracks.every((t) => t.group === undefined)).toBe(true);           // a lane naming a group that is not there names none
  });

  it('round-trips through the song library (song.json)', () => {
    const { id, L, M } = buildShow();
    const song = useApp.getState().songs.find((s) => s.id === id)!;
    const rec = JSON.parse(JSON.stringify(recordFromSong(song, songDataFor(id), { sha256: SHA, size: 9, durationSec: 60 }))) as SongRecord;
    expect(rec.kfGroups).toHaveLength(2);
    const d2 = songDataFor('song_other');
    applyRecordToSong(rec, d2);
    expect(d2.kfGroups!.map((g) => g.id)).toEqual([L.id, M.id]);
    expect(d2.kfTracks.map((t) => t.group ?? null)).toEqual([L.id, M.id, null]);
  });

  it('sanitizeKfGroups: bad entries out, a twin id, a loop broken, a lane naming no group cleared', () => {
    const tracks = [lane('a', 'A', [], 'g1'), lane('b', 'B', [], 'nope')];
    const out = sanitizeKfGroups([kg('g1', 'ONE', { parent: 'g2' }), kg('g2', 'TWO', { parent: 'g1' }), kg('g1', 'TWIN'), { id: 3 }, null, { ...kg('g4', 'BAD COLOUR'), color: 'red' }], tracks);
    expect(out.map((g) => [g.id, g.name, g.parent ?? null])).toEqual([['g1', 'ONE', null], ['g2', 'TWO', null], ['g4', 'BAD COLOUR', null]]);
    expect(out[2].color).toMatch(/^#[0-9a-f]{6}$/);
    expect(tracks.map((t) => t.group ?? null)).toEqual(['g1', null]);
  });

  it('undo and redo carry the groups with the lanes', () => {
    startSong();
    const g = createGroup({ name: 'G', laneIds: ['c'] })!;
    setGroupFlag(g.id, 'locked', true);
    undo();
    expect(E.kfGroups[0].locked).toBeUndefined();
    undo();
    expect(E.kfGroups).toEqual([]);
    redo(); redo();
    expect(E.kfGroups[0]).toMatchObject({ name: 'G', locked: true });
    expect(groupOfLane('c')).toBe(g.id);
  });
});

describe('COPY GROUPS TO… and TRANSFER WORK', () => {
  it('builds the groups in the other songs, files their lanes by name — one undo step for all of them', () => {
    const b = addSong('Two', 'song_b');
    songDataFor(b).kfTracks = [lane('p', 'spot'), lane('q', 'WASH'), lane('r', 'other')];
    songDataFor(b).kfGroups = [kg('mine', 'LIGHTING')];
    startSong([lane('a', 'Wash'), lane('s', 'Spot'), lane('v', 'Video')]);
    const L = createGroup({ name: 'LIGHTING', laneIds: ['a'] })!;
    createGroup({ name: 'MOVERS', parent: L.id, laneIds: ['s'] });
    setGroupFlag(L.id, 'muted', true);
    const res = copyGroupsToSongs([b]);
    expect(res).toEqual([{ songId: b, name: 'Two', made: 1, filed: 2, lockedSkipped: 0 }]);
    const d = songDataFor(b);
    expect(d.kfGroups!.map((g) => [g.name, g.parent ?? null, !!g.muted])).toEqual([['LIGHTING', null, false], ['MOVERS', 'mine', false]]);
    const tree = groupTree(d.kfTracks, d.kfGroups!, d.paramGroups);
    // (each song keeps its own lane order: MOVERS sits where spot is, before WASH)
    expect(d.kfTracks.map((t) => [t.name, groupPath(tree.laneGroup.get(t.id), d.kfGroups)])).toEqual([['spot', 'LIGHTING › MOVERS'], ['WASH', 'LIGHTING'], ['other', '']]);
    undo();
    expect(songDataFor(b).kfGroups).toEqual([kg('mine', 'LIGHTING')]);
    expect(songDataFor(b).kfTracks.map((t) => [t.id, t.group ?? null])).toEqual([['p', null], ['q', null], ['r', null]]);
  });

  it('TRANSFER WORK: a lane arriving from another song brings the groups it sits in there', () => {
    const theirs = [kg('t1', 'VIDEO'), kg('t2', 'NOTCH', { parent: 't1' }), kg('t3', 'UNUSED')];
    const mine = [kg('m1', 'MINE')];
    const next = carryKfGroups(mine, theirs, [lane('x', 'X', [], 't2'), lane('y', 'Y', [], 'm1')]);
    expect(next.map((g) => g.id)).toEqual(['m1', 't1', 't2']);
    expect(carryKfGroups(mine, theirs, [lane('y', 'Y', [], 'm1')])).toBe(mine);
    expect(groupChain('t2', next).map((g) => g.name)).toEqual(['VIDEO', 'NOTCH']);
    expect(treeLaneOrder(groupTree([lane('x', 'X', [], 't2')], next, []).items)).toEqual(['x']);
  });
});

describe('the MCP tools', () => {
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
    return { isError: r.isError, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
  };

  it('read, make, change, file, ungroup — each a LOG line, as the panel makes it', async () => {
    startSong([lane('a', 'Wash', [[0, 0.5]]), lane('b', 'Spot'), lane('c', 'Layer')]);
    const made = await call('add_keyframe_group', { name: 'LIGHTING', lanes: ['Wash', 'Spot'], color: '#ff8a3d' });
    expect(made.isError).toBe(false);
    expect(made.value).toMatchObject({ path: 'LIGHTING', color: '#ff8a3d', laneCount: 2 });
    const sub = await call('add_keyframe_group', { name: 'MOVERS', parent: 'LIGHTING', lanes: ['b'] });
    expect(sub.value.path).toBe('LIGHTING › MOVERS');
    expect((await call('set_keyframe_group', { group: 'LIGHTING › MOVERS', locked: true, name: 'SPOTS' })).value.changed).toEqual(['name', 'locked']);
    const refused = await call('set_keyframes', { track: 'Spot', keys: [[4, 0.5]] });
    expect(refused).toMatchObject({ isError: true });
    expect(refused.value).toMatch(/LIGHTING › SPOTS, which is LOCKED/);
    expect((await call('move_lanes_to_group', { lanes: ['c'], group: 'LIGHTING' })).value).toMatchObject({ moved: 1, path: 'LIGHTING' });
    const read = await call('get_keyframe_groups');
    expect(read.value.groups.map((g: { path: string; laneCount: number; locked: boolean }) => [g.path, g.laneCount, g.locked])).toEqual([['LIGHTING', 3, false], ['LIGHTING › SPOTS', 1, true]]);
    const lanes = (await call('get_keyframes')).value as { name: string; groupPath?: string; locked?: boolean }[];
    expect(lanes.map((l) => [l.name, l.groupPath ?? null, !!l.locked])).toEqual([['Wash', 'LIGHTING', false], ['Spot', 'LIGHTING › SPOTS', true], ['Layer', 'LIGHTING', false]]);
    expect((await call('ungroup_keyframe_group', { group: 'SPOTS' })).isError).toBe(true);   // LOCKED
    expect((await call('set_keyframe_group', { group: 'LIGHTING', parent: 'SPOTS' })).value).toMatch(/cannot go inside itself/);
    expect(logEntries().filter((e) => e.src === 'keyframes' && e.msg.endsWith('(mcp)')).map((e) => e.msg)).toEqual([
      'group LIGHTING made with 2 lanes (mcp)', 'group LIGHTING › MOVERS made with 1 lane (mcp)', 'group LIGHTING › MOVERS renamed SPOTS (mcp)',
      'group LIGHTING › SPOTS LOCKED — its 1 lane takes no edit until it is unlocked (mcp)', 'Layer → LIGHTING (mcp)',
    ]);
    expect(logEntries().filter((e) => e.src === 'mcp')).toHaveLength(9);
    expect(groupByRef('lighting › spots')!.name).toBe('SPOTS');
  });
});

describe('the review fixes', () => {
  it('MUTE: the kept tree follows every change — a lane moved out of a MUTED group sends again, its undo mutes it again', () => {
    startSong([lane('a', 'A', [[0, 0.25], [120, 0.25]], 'g1'), lane('b', 'B')], [kg('g1', 'G', { muted: true })]);
    expect(laneMuted('a')).toBe(true);
    setLanesGroup(['a'], null);
    expect(laneMuted('a')).toBe(false);
    undo();
    expect(laneMuted('a')).toBe(true);
    setGroupFlag('g1', 'muted', false);
    expect(laneMuted('a')).toBe(false);
  });

  it('LOCK from anywhere (the MCP set_keyframe_group too) lets go of the keys it covers; a fold of the keys it hides', () => {
    startSong([lane('a', 'A', [[0, 0.2], [8, 0.8]], 'g1'), lane('b', 'B', [[0, 0.5]])], [kg('g1', 'G')]);
    selectKeys(E.kfTracks.flatMap((t) => t.keys));
    expect(kfUi.multi.size).toBe(3);
    setGroupFlag('g1', 'locked', true);
    expect(kfUi.multi.size).toBe(1);
    setGroupFlag('g1', 'locked', false);
    selectKeys(E.kfTracks.flatMap((t) => t.keys));
    setGroupCollapsed('g1', true);
    expect(kfUi.multi.size).toBe(1);
  });

  it('a LOCKED parameter is neither deleted, ungrouped nor relabelled — folding it still is', () => {
    startSong([lane('x', 'X', [], 'g1'), lane('y', 'Y', [], 'g1'), lane('b', 'B')], [kg('g1', 'G')]);
    const p = groupLanes({ kind: 'vec2', label: 'P', trackIds: ['x', 'y'] })!;
    setGroupFlag('g1', 'locked', true);
    expect(deleteParameter(p.id)).toBe(false);
    expect(ungroup(p.id)).toBe(false);
    patchGroup(p.id, { label: 'Q', linkKeyEdits: true });
    patchComponent(p.id, p.components[0].id, { label: 'Z' });
    patchGroup(p.id, { collapsed: true }, false);
    expect(E.paramGroups[0]).toMatchObject({ label: 'P', linkKeyEdits: false, collapsed: true });
    expect(E.paramGroups[0].components[0].label).toBe('X');
    expect(E.kfTracks.map((t) => t.id)).toEqual(['x', 'y', 'b']);
  });

  it('GROUP AS files every lane into the group of its first component and says when a MUTE changes', () => {
    startSong([lane('a', 'A'), lane('b', 'B', [], 'g1')], [kg('g1', 'G', { muted: true })]);
    expect(laneMuted('b')).toBe(true);
    groupLanes({ kind: 'vec2', label: 'P', trackIds: ['a', 'b'] });
    expect(E.kfTracks.map((t) => t.group ?? null)).toEqual([null, null]);
    expect(laneMuted('b')).toBe(false);
    expect(logEntries().at(-1)!.msg).toBe('P: B is no longer MUTED — its routes send again');
    undo();
    groupLanes({ kind: 'vec2', label: 'P', trackIds: ['b', 'a'] });
    expect(E.kfTracks.map((t) => t.group ?? null)).toEqual(['g1', 'g1']);
    expect(logEntries().at(-1)!.msg).toBe('P: A is MUTED now — its routes send nothing');
    undo();
    setGroupFlag('g1', 'locked', true);
    expect(groupLanes({ kind: 'vec2', label: 'R', trackIds: ['a', 'b'] })).toBeNull();   // b is LOCKED
  });

  it('a whole-lane writer (a template, a snapshot) is told which LOCKED lanes it would change — by the groups of that song', () => {
    const other = addSong('Other', 'song_o');
    songDataFor(other).kfTracks = [lane('p', 'P', [[0, 1]], 'k1'), lane('q', 'Q')];
    songDataFor(other).kfGroups = [kg('k1', 'K', { locked: true })];
    songDataFor(other).paramGroups = [];
    startSong();
    const d = songDataFor(other);
    expect(lockedLanesChanged(other, d.kfTracks.map((t) => ({ ...t, group: undefined })))).toEqual([]);   // its group is not compared
    expect(lockedLanesChanged(other, [{ ...d.kfTracks[0], keys: [] }, d.kfTracks[1]])).toEqual(['P']);
    expect(lockedLanesChanged(other, [d.kfTracks[1]])).toEqual(['P']);                                  // removed
    expect(lockedLaneNames(other, ['p', 'q'])).toEqual(['P']);
    expect(lockedLaneNames('song_a', ['a'])).toEqual([]);
  });

  it('TRANSFER WORK brings a group without its LOCK or MUTE', () => {
    const next = carryKfGroups([], [kg('t1', 'VIDEO', { locked: true, muted: true, collapsed: true })], [lane('x', 'X', [], 't1')]);
    expect(next).toEqual([kg('t1', 'VIDEO', { collapsed: true })]);
  });

  it('COPY GROUPS undo is not refused by a fold there since', () => {
    const b = addSong('Two', 'song_b');
    songDataFor(b).kfTracks = [lane('p', 'Wash')];
    songDataFor(b).paramGroups = [];
    startSong([lane('a', 'Wash')]);
    createGroup({ name: 'LIGHTING', laneIds: ['a'] });
    copyGroupsToSongs([b]);
    const made = songDataFor(b).kfGroups![0];
    songDataFor(b).kfGroups = [{ ...made, collapsed: true }];
    expect(undo()).toBe(true);
    expect(songDataFor(b).kfGroups).toEqual([]);
  });

  it('the only lane of a group taken out stays where it is; an empty + GROUP moves no lane', () => {
    startSong([lane('a', 'A'), lane('b', 'B', [], 'g1'), lane('c', 'C'), lane('d', 'D')], [kg('g1', 'G')]);
    setLanesGroup(['b'], null);
    expect(E.kfTracks.map((t) => t.id)).toEqual(['a', 'b', 'c', 'd']);
    startSong([lane('a', 'A'), lane('b', 'B'), lane('c', 'C')], [], 'song_c');
    groupLanes({ kind: 'vec2', label: 'P', trackIds: ['a', 'c'] });
    createGroup({ name: 'EMPTY' });
    expect(E.kfTracks.map((t) => t.id)).toEqual(['a', 'b', 'c']);
  });

  it('the BACKUP partition of a song with groups is written in one field order on both paths', () => {
    startSong([lane('a', 'A')], [], addSong('Fathom', 'song_f'));
    createGroup({ name: 'G', laneIds: ['a'] });
    useProject.setState({ name: 'Show', started: true });
    const cut = cutPartitions(serializeProject()).get(songKey('song_f')) as Record<string, unknown>;
    const own = { song: cut.song, ...songWorkOf('song_f') };
    expect(Object.keys(cut)).toEqual(Object.keys(own));
    expect(JSON.stringify(cut)).toBe(JSON.stringify(own));
  });
});

describe('the kept tree', () => {
  it('sees a lane pushed in place before any bump, and a LOCK read right after a move', () => {
    startSong([lane('a', 'A', [], 'g1'), lane('b', 'B')], [kg('g1', 'G', { locked: true })]);
    expect(rowText()).toEqual(['[G]', '  a', 'b']);
    E.kfTracks.push(lane('c', 'C', [], 'g1'));
    expect(rowText()).toEqual(['[G]', '  a', '  c', 'b']);
    expect(laneLocked('c')).toBe(true);
  });
});
