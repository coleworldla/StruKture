import { beforeEach, describe, expect, it } from 'vitest';
import { bindLaneToNotch, cloneWithFreshIds, constantForTrack, createParameters, deleteParameter, groupLanes, groupTuple, keyAllComponents, kfRows, laneDeletion, layoutKfRows, linkedKeys, ownerOfTrack, patchComponent, patchGroup, sanitizeGroups, setParamGroups, ungroup, KF_GROUP_ROW_PX, KF_MIN_ROW_PX } from './parameterGroups';
import { deleteTrack, trackValueAt } from './keyframes';
import { sampleKeys } from './parameterEvaluation';
import { addMood, moodOutput, setMoodMod, setMoods, setMoodWeight, trackKey } from './moods';
import { undo } from './notes';
import { loadProject, serializeProject, useProject, PROJECT_SCHEMA, type ProjectFile } from './project';
import { applyRecordToSong, recordFromSong, type SongRecord } from './library';
import { allSongData, E, setActiveSong, songDataFor, type KfTrack, type ParameterComponent, type ParameterGroup, type SongData } from './state';
import { mappings, routeVal, setMappings, addMapping, updateMapping } from './routing';
import { useApp } from '@/store/app';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { usePrefs } from '@/persist/prefs';
import { useSettings, defaultSettings } from '@/settings/settings';
import { useLibrary } from './libraryStore';
import type { Analysis } from './analysis';

const SHA = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const A = () => ({ beatDur: 0.5, dur: 60, totalBeats: 120, beats: [], downbeats: [], sections: [] }) as unknown as Analysis;
const lane = (id: string, name: string, keys: KfTrack['keys'] = []): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: true, keys });

function startSong(id = 'song_a', tracks: KfTrack[] = [lane('x', 'pos x', [[0, 0.2], [8, 0.8]]), lane('y', 'pos y', [[4, 0.5]]), lane('z', 'pos z'), lane('solo', 'Beam', [[0, 1]])]) {
  const d = songDataFor(id);
  d.kfTracks = tracks;
  d.paramGroups = [];
  d.analysis = A();
  setActiveSong(id);
}

beforeEach(() => {
  setFileStore(new MemoryFileStore());
  usePrefs.setState({ home: '/Users/test/Documents/StruKture', recent: [], lastProject: '' });
  useLibrary.setState({ entries: [], scannedAt: 0 });
  useProject.setState({ path: '', name: '', dirty: false, started: false, loading: false });
  useSettings.getState().replace(defaultSettings());
  useApp.setState({ songs: [], activeSong: 0 });
  allSongData().clear();
  setMoods([]);
  setActiveSong(null);
});

describe('grouping lanes into a vector', () => {
  it('GROUP AS vec3 keeps every lane as it was — id, keys, name — in the order and with the labels given', () => {
    startSong();
    const before = JSON.stringify(E.kfTracks);
    const g = groupLanes({ kind: 'vec3', label: 'Card position', trackIds: ['y', 'x', 'z'], labels: ['Up', 'Across', 'Depth'] })!;
    expect(g.kind).toBe('vec3');
    expect(g.components.map((c) => [c.scalarTrackId, c.label])).toEqual([['y', 'Up'], ['x', 'Across'], ['z', 'Depth']]);   // nothing inferred: the order is the user's
    expect(new Set([g.id, ...g.components.map((c) => c.id)]).size).toBe(4);
    expect(JSON.stringify(E.kfTracks)).toBe(before);
    expect(songDataFor('song_a').paramGroups).toBe(E.paramGroups);
    expect(ownerOfTrack('x')).toMatchObject({ index: 1, component: { label: 'Across' } });
    expect(constantForTrack('z')).toBe(0);                                       // an empty lane that existed keeps playing 0
    expect(constantForTrack('solo')).toBeUndefined();
  });

  it('refuses the wrong lane count, a repeated lane, a missing lane and a lane another group owns', () => {
    startSong();
    expect(groupLanes({ kind: 'vec2', label: 'P', trackIds: ['x'] })).toBeNull();
    expect(groupLanes({ kind: 'vec2', label: 'P', trackIds: ['x', 'x'] })).toBeNull();
    expect(groupLanes({ kind: 'vec2', label: 'P', trackIds: ['x', 'gone'] })).toBeNull();
    expect(groupLanes({ kind: 'vec2', label: 'P', trackIds: ['x', 'y'] })).not.toBeNull();
    expect(groupLanes({ kind: 'vec2', label: 'Q', trackIds: ['y', 'z'] })).toBeNull();   // y is taken
    expect(E.paramGroups).toHaveLength(1);
  });

  it('undo takes the group and the lanes back in one step; ungroup leaves the lanes alone', () => {
    startSong();
    const g = groupLanes({ kind: 'vec2', label: 'P', trackIds: ['x', 'y'] })!;
    expect(undo()).toBe(true);
    expect(E.paramGroups).toEqual([]);
    expect(E.kfTracks.map((t) => t.id)).toEqual(['x', 'y', 'z', 'solo']);
    groupLanes({ kind: 'vec2', label: 'P', trackIds: ['x', 'y'] });
    expect(ungroup(E.paramGroups[0].id)).toBe(true);
    expect(E.paramGroups).toEqual([]);
    expect(E.kfTracks.find((t) => t.id === 'x')!.keys).toEqual([[0, 0.2], [8, 0.8]]);
    expect(undo()).toBe(true);                                                   // the ungroup comes back as a group
    expect(E.paramGroups.map((x) => x.label)).toEqual(['P']);
    expect(ungroup(g.id)).toBe(false);                                           // a stale id is a no-op
  });

  it('DEL TRACK refuses one component of a vector, takes a one-lane float with its lane, and deleteParameter takes all of it', () => {
    startSong();
    const v = groupLanes({ kind: 'vec2', label: 'P', trackIds: ['x', 'y'] })!;
    const f = groupLanes({ kind: 'float', label: 'Beam', trackIds: ['solo'] })!;
    expect(laneDeletion('x')).toMatchObject({ allowed: false, groupId: v.id });
    expect(deleteTrack('x')).toBe('x');                                          // refused: still selected, still there
    expect(E.kfTracks.some((t) => t.id === 'x')).toBe(true);
    expect(laneDeletion('solo')).toEqual({ allowed: true, groupId: f.id });
    deleteTrack('solo');
    expect(E.paramGroups.map((g) => g.id)).toEqual([v.id]);                      // no dangling float
    expect(deleteParameter(v.id)).toBe(true);
    expect(E.kfTracks.map((t) => t.id)).toEqual(['z']);
    expect(E.paramGroups).toEqual([]);
    expect(undo()).toBe(true);                                                   // lanes and group return together
    expect(E.kfTracks.map((t) => t.id)).toEqual(['x', 'y', 'z']);
    expect(E.paramGroups.map((g) => g.id)).toEqual([v.id]);
  });
});

describe('new parameters and explicit constants', () => {
  it('creates named lanes that play their constant until keyed, through the same evaluator as playback', () => {
    startSong('song_a', [lane('old', 'Beam')]);
    const { created, skipped } = createParameters([
      { label: 'block_a_opacity', kind: 'float', components: [{ label: '', constantValue: 0.75 }] },
      { label: 'Card position', kind: 'vec2', components: [{ label: 'X', constantValue: 0.25 }, { label: 'Y', constantValue: 0.5 }] },
      { label: 'Beam', kind: 'float', components: [{ label: '', constantValue: 1 }] },             // a lane called Beam exists
      { label: 'Broken', kind: 'vec3', components: [{ label: 'X', constantValue: 0 }] },
    ]);
    expect(created.map((g) => g.label)).toEqual(['block_a_opacity', 'Card position']);
    expect(skipped).toHaveLength(2);
    expect(E.kfTracks.map((t) => t.name)).toEqual(['Beam', 'block_a_opacity', 'Card position X', 'Card position Y']);
    const op = E.kfTracks[1];
    expect(op.keys).toEqual([]);
    expect(trackValueAt(op, 3)).toBe(0.75);
    expect(trackValueAt(E.kfTracks[0], 3)).toBe(0);                              // the lane no group owns is untouched: 0
    expect(groupTuple(created[1], 0)).toEqual([0.25, 0.5]);
    expect(new Set(E.kfTracks.map((t) => t.id)).size).toBe(4);
    expect(undo()).toBe(true);                                                   // the batch is one step
    expect(E.kfTracks.map((t) => t.name)).toEqual(['Beam']);
    expect(E.paramGroups).toEqual([]);
  });

  it('a constant is editable and clamped; a keyed lane ignores it', () => {
    startSong('song_a', []);
    const g = createParameters([{ label: 'cut', kind: 'float', components: [{ label: '', constantValue: 0.4 }] }]).created[0];
    patchComponent(g.id, g.components[0].id, { constantValue: 7 });
    expect(constantForTrack(E.kfTracks[0].id)).toBe(1);
    E.kfTracks[0].keys.push([0, 0.1]);
    expect(trackValueAt(E.kfTracks[0], 2)).toBe(0.1);
    patchGroup(g.id, { label: 'cut_threshold' });
    expect(E.paramGroups[0].label).toBe('cut_threshold');
  });

  it('routes keep reading a component lane as the scalar it is', () => {
    startSong('song_a', []);
    useSettings.getState().replace(defaultSettings());
    const g = createParameters([{ label: 'Pos', kind: 'vec2', components: [{ label: 'X', constantValue: 0.3 }, { label: 'Y', constantValue: 0.6 }] }]).created[0];
    setMappings([]);
    const m = addMapping(null);
    updateMapping(m.id, { curve: 'kf:' + g.components[1].scalarTrackId, src: 'KEY·Pos Y' });
    expect(routeVal(mappings()[0].curve, 1, 0)).toBe(0.6);
  });
});

describe('mood identity across a Notch rename', () => {
  it('binding a lane under the export\'s exact name keeps the shaping it had and does not pick up another lane\'s', () => {
    startSong('song_a', [lane('a', 'Beam', [[0, 0.8]]), lane('b', 'other', [[0, 0.8]])]);
    const calm = addMood('Calm');
    setMoodMod(calm.id, trackKey(E.kfTracks[0]), { gain: 0.5 });
    setMoodMod(calm.id, 'name:block_a_opacity', { gain: 0 });                    // shaping that belongs to some other project's lane
    setMoodWeight(calm.id, 1);
    expect(moodOutput(E.kfTracks[0], 0.8)).toBeCloseTo(0.4);
    const binding = { blockSha256: 'f'.repeat(64), compositionGuid: 'GUID', propertyUniqueId: 'Current Value::Attributes::X', componentIndex: 0 };
    const g = bindLaneToNotch('a', binding, { renameTo: 'block_a_opacity', constantValue: 0.2 })!;
    expect(E.kfTracks[0].name).toBe('block_a_opacity');
    expect(E.kfTracks[0].moodKey).toBe('name:beam');
    expect(moodOutput(E.kfTracks[0], 0.8)).toBeCloseTo(0.4);                     // still Calm's Beam shaping, not gain 0
    expect(g.components[0].notchBinding).toEqual(binding);
    expect(trackValueAt(E.kfTracks[0], 1)).toBeCloseTo(0.4);
    expect(undo()).toBe(true);
    expect(E.kfTracks[0]).toMatchObject({ name: 'Beam' });
    expect(E.kfTracks[0].moodKey).toBeUndefined();
  });
});

describe('group edits preserve independent keys', () => {
  it('KEY ALL adds one key per component at the playhead value and leaves every other key alone', () => {
    startSong();
    const g = groupLanes({ kind: 'vec3', label: 'P', trackIds: ['x', 'y', 'z'] })!;
    patchComponent(g.id, g.components[2].id, { constantValue: 0.9 });
    const keys = keyAllComponents(g.id, 2, false);                               // 2 s = beat 4: y already has a key there
    expect(keys.map((k) => k[0])).toEqual([4, 4, 4]);
    // x's smooth segment is split by ONE key ON its curve, the halves in the shapes that best keep the S
    // (0.23.1: within 0.025 of its rise, 0.6, keyed in the middle)
    const x = E.kfTracks.find((t) => t.id === 'x')!;
    expect(x.keys.map((k) => k[0])).toEqual([0, 4, 8]);
    expect(x.keys[1]).toBe(keys[0]);
    expect(keys[0][1]).toBeCloseTo(0.5, 3);                                        // smoothstep midpoint of 0.2 → 0.8
    for (let b = 0; b <= 8; b += 0.25) expect(Math.abs(sampleKeys(x.keys, b, x.smooth) - sampleKeys([[0, 0.2], [8, 0.8]], b, true))).toBeLessThanOrEqual(0.025 * 0.6);
    expect(E.kfTracks.find((t) => t.id === 'y')!.keys).toEqual([[4, 0.5]]);      // the existing key is kept, not duplicated
    expect(E.kfTracks.find((t) => t.id === 'z')!.keys).toEqual([[4, 0.9, 'smooth']]);   // a keyless component is keyed at its constant, its mode spelled out
    expect(undo()).toBe(true);
    expect(E.kfTracks.find((t) => t.id === 'z')!.keys).toEqual([]);
  });

  it('linked keys are the siblings at the same beat, and only while the group links its edits', () => {
    startSong('song_a', [lane('x', 'x', [[0, 0], [4, 1]]), lane('y', 'y', [[4, 0.5], [6, 0.2]])]);
    const g = groupLanes({ kind: 'vec2', label: 'P', trackIds: ['x', 'y'] })!;
    const k = E.kfTracks[0].keys[1];
    expect(linkedKeys('x', k)).toEqual([]);
    patchGroup(g.id, { linkKeyEdits: true });
    expect(linkedKeys('x', k).map((l) => l.key)).toEqual([E.kfTracks[1].keys[0]]);
    expect(linkedKeys('x', E.kfTracks[0].keys[0])).toEqual([]);                  // y has no key at beat 0
  });
});

describe('the row projection', () => {
  it('puts a header where the group\'s first lane is, its lanes under it in component order, and nothing for a collapsed group', () => {
    startSong();
    const g = groupLanes({ kind: 'vec2', label: 'P', trackIds: ['z', 'x'] })!;
    groupLanes({ kind: 'float', label: 'Beam', trackIds: ['solo'] });
    const rows = kfRows();
    expect(rows.map((r) => (r.kind === 'group' ? `G:${r.group.label}` : r.kind === 'track' ? `T:${r.track.id}` : r.folder.id))).toEqual(['G:P', 'T:z', 'T:x', 'T:y', 'T:solo']);
    expect(rows[1]).toMatchObject({ componentIndex: 0 });
    expect(rows[4]).toMatchObject({ kind: 'track', group: { label: 'Beam' } });  // a one-lane float has no header of its own
    patchGroup(g.id, { collapsed: true }, false);
    expect(kfRows().map((r) => (r.kind === 'group' ? `G:${r.group.label}` : r.kind === 'track' ? `T:${r.track.id}` : r.folder.id))).toEqual(['G:P', 'T:y', 'T:solo']);
  });

  it('lays rows out to fit, never under the minimum height, and reports the scroll range', () => {
    startSong();
    groupLanes({ kind: 'vec2', label: 'P', trackIds: ['x', 'y'] });
    const fit = layoutKfRows(kfRows(), 400);
    expect(fit.rows.map((r) => r.h)).toEqual([KF_GROUP_ROW_PX, 94.5, 94.5, 94.5, 94.5]);
    expect(fit.scrollMax).toBe(0);
    expect(fit.rows[2].y).toBe(KF_GROUP_ROW_PX + 94.5);
    const tight = layoutKfRows(kfRows(), 120);
    expect(tight.rows[1].h).toBe(KF_MIN_ROW_PX);
    expect(tight.scrollMax).toBe(KF_GROUP_ROW_PX + 4 * KF_MIN_ROW_PX - 120);
    const legacy = layoutKfRows(kfRows([lane('a', ''), lane('b', '')], []), 300);  // no groups: the panel splits as it always did
    expect(legacy.rows.map((r) => [r.y, r.h])).toEqual([[0, 150], [150, 150]]);
  });
});

describe('load-time repair and copies', () => {
  const tracks = [lane('a', 'a'), lane('b', 'b'), lane('c', 'c')];
  const comp = (id: string, t: string): ParameterComponent => ({ id, label: id, scalarTrackId: t, units: '', authoredRange: [0, 1], constantValue: 0.5 });
  const grp = (id: string, kind: ParameterGroup['kind'], comps: ParameterComponent[]): ParameterGroup => ({ id, label: id, kind, linkKeyEdits: false, components: comps });

  it('drops a group whose lane is gone, keeps a lane in one group only, and repairs duplicate ids', () => {
    const out = sanitizeGroups([
      grp('g1', 'vec2', [comp('p1', 'a'), comp('p2', 'gone')]),                 // dangling → dissolved
      grp('g2', 'float', [comp('p3', 'a')]),
      grp('g2', 'float', [comp('p3', 'b')]),                                     // duplicate ids → fresh ones
      grp('g4', 'float', [comp('p5', 'a')]),                                     // a is taken → dissolved
      { id: 'junk' } as unknown as ParameterGroup,
    ], tracks);
    expect(out.map((g) => g.components[0].scalarTrackId)).toEqual(['a', 'b']);
    expect(new Set(out.map((g) => g.id)).size).toBe(2);
    expect(new Set(out.map((g) => g.components[0].id)).size).toBe(2);
    expect(sanitizeGroups(undefined, tracks)).toEqual([]);
  });

  it('a copy has fresh identities everywhere and points at its own lanes', () => {
    const groups = [grp('g1', 'vec2', [{ ...comp('p1', 'a'), notchBinding: { blockSha256: 'f'.repeat(64), compositionGuid: 'G', propertyUniqueId: 'U', componentIndex: 0 } }, comp('p2', 'b')])];
    const copy = cloneWithFreshIds(tracks, groups);
    expect(copy.tracks.map((t) => t.name)).toEqual(['a', 'b', 'c']);
    expect(copy.tracks.some((t) => ['a', 'b', 'c'].includes(t.id))).toBe(false);
    expect(copy.groups[0].id).not.toBe('g1');
    expect(copy.groups[0].components.map((c) => c.scalarTrackId)).toEqual([copy.trackIds.get('a'), copy.trackIds.get('b')]);
    expect(copy.groups[0].components[0].notchBinding).toEqual(groups[0].components[0].notchBinding);
    expect(copy.groups[0].components[0].notchBinding).not.toBe(groups[0].components[0].notchBinding);
  });
});

describe('persistence: a vec3 with distinct curves, independent key times and an explicit constant', () => {
  function buildVec3() {
    const app = useApp.getState();
    const i = app.addSong({ name: 'Fathom', dur: 60, bpm: 120, nEv: 0, source: 'C:/music/fathom.wav', id: 'song_ba7816bf8f01', fingerprint: { sha256: SHA, size: 9, durationSec: 60 } });
    const song = useApp.getState().songs[i];
    const d = songDataFor(song.id);
    d.analysis = A();
    d.kfTracks = [lane('x', 'pos X', [[0, 0.1], [8, 0.9, 'easeout']]), lane('y', 'pos Y', [[2, 0.5, 'linear'], [5, 0.25], [11, 1]]), lane('z', 'pos Z')];
    d.paramGroups = [];
    setActiveSong(song.id);
    const g = groupLanes({ kind: 'vec3', label: 'Card position', trackIds: ['x', 'y', 'z'], labels: ['X', 'Y', 'Z'] })!;
    patchComponent(g.id, g.components[2].id, { constantValue: 0.42 });
    d.notchProfiles = [{ schema: 'strukture.notch-profile.v1', source: { fileName: 'Mara_Vell.dfxdll', byteSize: 1, sha256: 'a'.repeat(64), inspectionMethod: 'static-zip-xml', parserVersion: '1', notchBuild: '', projectGuid: '', timeBase: '', xmlMember: 'Demolition.script', xmlSha256: 'b'.repeat(64) }, compositions: [], inspectedAt: '2026-09-18T00:00:00Z', warnings: [] }];
    d.lightactPresets = [{ id: 'lp1', projectPath: 'C:/Shows/Show.la', destination: { groupId: 1, timelineId: 2, trackId: 3, layerId: 4 }, breadcrumb: 'G › T › Track 3 › Notch', rows: [{ id: 'r1', sourceTrackId: 'x', variableId: 11, curveId: 12, variableName: 'block_a_x' }], excludedTrackIds: ['z'], holdToLayerEnd: true, errorTarget: 1e-4, allowUnverified: false, updatedAt: '2026-09-18T00:00:00Z' }];
    return { song, d };
  }

  it('round-trips through the project file, and the constant still plays after the load', async () => {
    const { song } = buildVec3();
    useProject.setState({ name: 'Show', started: true });
    const file = serializeProject();
    expect(file.strukture.schema).toBe(PROJECT_SCHEMA);
    expect(file.strukture.parameterGroups).toHaveLength(1);
    expect(file.strukture.parameterGroups![0]).toMatchObject({ songId: song.id, kind: 'vec3', label: 'Card position' });
    const json = JSON.parse(JSON.stringify(file)) as ProjectFile;
    setParamGroups([]);
    songDataFor(song.id).kfTracks = [];
    await loadProject(json);
    const d2 = songDataFor(useApp.getState().songs[0].id);
    expect(d2.paramGroups).toHaveLength(1);
    expect(d2.paramGroups[0].components.map((c) => [c.label, c.scalarTrackId, c.constantValue])).toEqual([['X', 'x', 0], ['Y', 'y', 0], ['Z', 'z', 0.42]]);
    expect(d2.kfTracks[0].keys).toEqual([[0, 0.1], [8, 0.9, 'easeout']]);
    expect(d2.kfTracks[1].keys.map((k) => k[0])).toEqual([2, 5, 11]);            // independent key times survive
    expect(d2.notchProfiles![0].source.sha256).toBe('a'.repeat(64));
    expect(d2.lightactPresets![0].rows[0]).toMatchObject({ sourceTrackId: 'x', variableId: 11, curveId: 12 });
    expect(useProject.getState().dirty).toBe(false);
  });

  it('a schema-3 project (no groups anywhere) opens as the plain scalar lanes it was', async () => {
    buildVec3();
    useProject.setState({ name: 'Show', started: true });
    const old = JSON.parse(JSON.stringify(serializeProject())) as ProjectFile;
    old.strukture.schema = 3;
    delete old.strukture.parameterGroups; delete old.strukture.notchProfiles; delete old.strukture.lightactPresets;
    await loadProject(old);
    const d2 = songDataFor(useApp.getState().songs[0].id);
    expect(d2.paramGroups).toEqual([]);
    expect(d2.kfTracks.map((t) => t.id)).toEqual(['x', 'y', 'z']);
    expect(d2.kfTracks[1].keys).toEqual([[2, 0.5, 'linear'], [5, 0.25], [11, 1]]);
  });

  it('round-trips through song.json, so a song added to another set keeps its groups and bindings', () => {
    const { song, d } = buildVec3();
    const rec = JSON.parse(JSON.stringify(recordFromSong(song, d, { sha256: SHA, size: 9, durationSec: 60 }))) as SongRecord;
    expect(rec.paramGroups).toHaveLength(1);
    const d2: SongData = { buffer: null, analysis: null, cues: [], notes: [], kfTracks: [], paramGroups: [], seeded: false, spec: null, specBuilding: false, specProg: 0 };
    applyRecordToSong(rec, d2);
    expect(d2.paramGroups[0].components[2]).toMatchObject({ label: 'Z', scalarTrackId: 'z', constantValue: 0.42 });
    expect(d2.lightactPresets![0].excludedTrackIds).toEqual(['z']);
    expect(d2.notchProfiles).toHaveLength(1);
    // a record from before groups existed restores none, and a group pointing at a lane the record does not carry is dropped
    const legacy = { ...rec, paramGroups: undefined } as SongRecord;
    applyRecordToSong(legacy, d2);
    expect(d2.paramGroups).toEqual([]);
    applyRecordToSong({ ...rec, kfTracks: rec.kfTracks.filter((t) => t.id !== 'y') }, d2);
    expect(d2.paramGroups).toEqual([]);
  });

  it('switching songs swaps the groups with the lanes', () => {
    const { song } = buildVec3();
    const other = songDataFor('song_other');
    other.analysis = A();
    setActiveSong('song_other');
    expect(E.paramGroups).toEqual([]);
    expect(E.paramGroups).toBe(other.paramGroups);
    setActiveSong(song.id);
    expect(E.paramGroups.map((g) => g.label)).toEqual(['Card position']);
    expect(trackValueAt(E.kfTracks[2], 1)).toBe(0.42);
  });
});
