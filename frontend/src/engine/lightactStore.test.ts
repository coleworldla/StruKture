import { beforeEach, describe, expect, it } from 'vitest';
import { batchSongs, bindRow, chooseDestination, clearCarried, closeLightActExport, matchTimeline, openLightActExport, prepareAll, readProject, selectSong, setLightActRunner, setRowChoices, setSongSkipped, songContext, unbindRow, useLightAct } from './lightactStore';
import { float32 } from './lightactBake';
import { E, setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import type { Analysis } from './analysis';
import type { LaBindingReport, LaCatalog, LaVariable } from './lightactTypes';
import type { HelperRunner } from './lightactJob';
import { keepMachinePath, noteMachinePaths, resetBackupOverlayForTest } from './backupOverlay';
import { usePrefs } from '@/persist/prefs';

const BUILD = '4.16.0-0-geeb329161';
const BLOCK = 'b'.repeat(64);
const GUID = '1B8FDD6A-0000';
const ATTR = { cut: 'Value::Attributes::C1', aop: 'Value::Attributes::C2' };
const LA = 'C:/Show/Show.la';

const MAPPINGS = [{ id: 7001, name: 'Stage centre' }, { id: 7002, name: 'IMAG left' }, { id: 7003, name: 'IMAG right' }];
const variable = (id: number, name: string, o: Partial<LaVariable> = {}): LaVariable => ({ id, name, variable_group_id: 102, variable_group_name: 'Notch', native_type: 1, curves: [{ id: id + 1, index: 0, native_type: 1 }], import_supported: true, unsupported_reason: null, ...o } as LaVariable);
// the helper always answers with the path it read, in ITS spelling (forward slashes)
const catalogOf = (sha: string, variables: LaVariable[], project = LA): LaCatalog => ({
  schema: 'lightact.curve-targets.v1', project_path: project.split(String.fromCharCode(92)).join('/'), project_sha256: sha, lightact_version: BUILD, writer_version: BUILD, notes: [],
  groups: [{ id: 1, name: 'Show', timelines: [{ id: 10, name: 'Fathom', tracks: [{ id: 12, name: 'Track 3', index: 0, layers: [{ id: 100, name: 'Notch', start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: float32(8), variables }] },
    { id: 13, name: 'Track 1', index: 1, layers: [{ id: 200, name: 'Clip', start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: float32(8), variables: [variable(3001, 'Opacity', { variable_group_name: 'Render' }),
      variable(3003, 'Mapping', { variable_group_name: 'Render', native_type: 89, import_supported: false, unsupported_reason: 'Only existing Float variables are validated', reference: { options: MAPPINGS, current: 7002, keyed: false } })] }] }] },
    { id: 20, name: 'Strata', tracks: [{ id: 22, name: 'Track 1', index: 0, layers: [{ id: 300, name: 'Clip', start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: float32(8), variables: [variable(4001, 'Opacity', { variable_group_name: 'Render' })] }] }] }] }],
} as LaCatalog);
const reportOf = (sha: string, feeds: [number, string, string][]): LaBindingReport => ({
  schema: 'strukture.lightact-bindings.v1', project_sha256: sha, layer_id: 100, warnings: [],
  notch_nodes: [{ node_id: 150, name: 'Play Notch Block', asset_id: 300, block_path: 'Block.dfxdll', block_resolved_path: 'C:/Show/Block.dfxdll', block_exists: true, block_sha256: BLOCK, block_size: 9, composition_index: 1, composition_guid: GUID, composition_name: 'Fathom', evidence: '', inputs: [] }],
  variables: feeds.map(([id, name, attr]) => ({ variable_id: id, variable_name: name, status: 'direct' as const, targets: [{ node_id: 150, attribute_id: attr, input_name: name }], evidence: `node 150 ${name}` })),
} as LaBindingReport);

// two saves of one project: before and after LightAct re-created the Notch controls (a reloaded block)
const SAVES = {
  before: { sha: '1'.repeat(64), variables: [variable(1001, 'cut_threshold'), variable(1003, 'block_a_opacity'), variable(1005, 'Contrast'), variable(1007, 'Gamma')], feeds: [[1001, 'cut_threshold', ATTR.cut], [1003, 'block_a_opacity', ATTR.aop], [1005, 'Contrast', 'Value::Attributes::K1'], [1007, 'Gamma', 'Value::Attributes::K2']] as [number, string, string][] },
  // new ids; 1003 now belongs to another control
  after: { sha: '2'.repeat(64), variables: [variable(2001, 'cut_threshold'), variable(2003, 'block_a_opacity'), variable(2005, 'Contrast'), variable(1003, 'Gamma')], feeds: [[2001, 'cut_threshold', ATTR.cut], [2003, 'block_a_opacity', ATTR.aop], [2005, 'Contrast', 'Value::Attributes::K1'], [1003, 'Gamma', 'Value::Attributes::K2']] as [number, string, string][] },
};
let save: keyof typeof SAVES = 'before';
const scripted: HelperRunner = {
  available: async () => ({ ok: true }),
  run: async <T,>(request: Record<string, unknown>) => {
    if (request.command === 'catalog') return catalogOf(SAVES[save].sha, SAVES[save].variables, String(request.project)) as T;
    // the graphs of every layer of the timeline, in one call
    const one = (id: number) => (id === 100 ? reportOf(SAVES[save].sha, SAVES[save].feeds) : { ...reportOf(SAVES[save].sha, []), layer_id: id, notch_nodes: [] });
    return { reports: (request.layer_ids as number[]).map(one) } as T;
  },
} as HelperRunner;

const notch = (propertyUniqueId: string) => ({ blockSha256: BLOCK, compositionGuid: GUID, propertyUniqueId, componentIndex: 0 });
const rowsNow = () => useLightAct.getState().preset!.rows.map((r) => [E.kfTracks.find((t) => t.id === r.sourceTrackId)!.name, r.variableId, r.variableName]);
const verdicts = () => Object.fromEntries(useLightAct.getState().check!.rows.map((r) => [`${r.lane!.label}→${r.row.variableId}`, r.verdict]));

beforeEach(async () => {
  save = 'before';
  setLightActRunner(scripted);
  closeLightActExport();
  useApp.setState({ songs: [], activeSong: 0 });
  const i = useApp.getState().addSong({ name: 'Fathom', dur: 8, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[i];
  const d = songDataFor(song.id);
  d.analysis = { dur: 8, beatDur: 0.5, bpm: 120 } as Analysis;
  const lane = (id: string, name: string) => ({ id, name, addr: '', color: '#fff', smooth: true, keys: [[0, 0.2], [8, 0.8]] as [number, number][] });
  d.kfTracks = [lane('cut', 'cut_threshold'), lane('aop', 'block_a_opacity'), lane('con', 'contrast')];
  d.paramGroups = [
    { id: 'g1', label: 'cut_threshold', kind: 'float', linkKeyEdits: false, components: [{ id: 'c1', label: '', scalarTrackId: 'cut', units: '', authoredRange: [0, 1], constantValue: 1, notchBinding: notch(ATTR.cut) }] },
    { id: 'g2', label: 'block_a_opacity', kind: 'float', linkKeyEdits: false, components: [{ id: 'c2', label: '', scalarTrackId: 'aop', units: '', authoredRange: [0, 1], constantValue: 1, notchBinding: notch(ATTR.aop) }] },
  ];
  d.lightactPresets = [];
  setActiveSong(song.id);
  await readProject(LA);
  // choose the layer: the two Notch lanes bind by identity, the plain lane is sent to Contrast by hand
  await chooseDestination({ groupId: 1, timelineId: 10, trackId: 12, layerId: 100 });
  bindRow('con', 1005);
});

describe('EXPORT TO LIGHTACT — bindings as routes [0.19.2]', () => {
  it('starts from a working setup', () => {
    expect(rowsNow()).toEqual([['cut_threshold', 1001, 'cut_threshold'], ['block_a_opacity', 1003, 'block_a_opacity'], ['contrast', 1005, 'Contrast']]);
    expect(useLightAct.getState().check!.ok).toBe(true);
  });

  it('REFRESH after LightAct re-created the controls: every row follows its control, nothing stays red, and it says so', async () => {
    save = 'after';
    openLightActExport();                                    // the saved preset, read again — what re-opening the dialog and ↻ REFRESH do
    for (let i = 0; i < 50 && !useLightAct.getState().check?.layer; i++) await new Promise((r) => setTimeout(r, 1));
    expect(rowsNow()).toEqual([['cut_threshold', 2001, 'cut_threshold'], ['block_a_opacity', 2003, 'block_a_opacity'], ['contrast', 2005, 'Contrast']]);
    const s = useLightAct.getState();
    expect(s.check!.ok).toBe(true);
    expect(s.check!.issues).toEqual([]);
    expect(verdicts()).toEqual({ 'cut_threshold→2001': 'verified', 'block_a_opacity→2003': 'verified', 'contrast→2005': 'wired' });
    expect(s.healed.map((n) => [n.lane, n.how])).toEqual([['cut_threshold', 'name'], ['block_a_opacity', 'name'], ['contrast', 'name']]);
    // the healed preset is what the song keeps
    expect(songDataFor(E.songId!).lightactPresets![0].rows.map((r) => r.variableId)).toEqual([2001, 2003, 2005]);
  });

  it('BACKUP G7: a preset saved here keeps its .la as this computer\'s own, LIVE too — a MAIN back as STANDBY keeps it where the LIVE one\'s is not here', async () => {
    usePrefs.setState({ backupMachine: null });
    try {
      bindRow('con', 1007);                                    // a save of the preset on this computer (no overlay kept yet)
      const preset = useLightAct.getState().preset!;
      expect(usePrefs.getState().backupMachine?.lightactPaths[`${E.songId}|${preset.id}`]).toBe(LA);
      // the app restarts (nothing looked at yet) and the full sync brings the other computer's .la, which is not here
      resetBackupOverlayForTest();
      await noteMachinePaths(['E:/BackupOnly/show.la']);
      expect(keepMachinePath(E.songId!, preset.id, 'E:/BackupOnly/show.la')).toBe(LA);
    } finally { usePrefs.setState({ backupMachine: null }); resetBackupOverlayForTest(); }
  });

  it('any lane to any control: a remap re-points the row in place and is REMAPPED, not refused', () => {
    const row = useLightAct.getState().preset!.rows.find((r) => r.sourceTrackId === 'aop')!;
    bindRow('aop', 1007, row.id);                            // the opacity lane sent to Gamma
    expect(rowsNow()).toEqual([['cut_threshold', 1001, 'cut_threshold'], ['block_a_opacity', 1007, 'Gamma'], ['contrast', 1005, 'Contrast']]);
    expect(useLightAct.getState().preset!.rows.find((r) => r.sourceTrackId === 'aop')!.id).toBe(row.id);
    const s = useLightAct.getState();
    expect(s.check!.ok).toBe(true);
    expect(verdicts()['block_a_opacity→1007']).toBe('remapped');
    expect(s.check!.issues).toEqual([expect.objectContaining({ severity: 'warning', message: expect.stringMatching(/block_a_opacity → Gamma.*exported as you routed it/) })]);
  });

  it('a control takes one lane: picking one another lane holds moves it; without a row to replace it is a fan-out', () => {
    bindRow('cut', 1005);                                    // Contrast, held by the contrast lane
    expect(rowsNow()).toEqual([['cut_threshold', 1001, 'cut_threshold'], ['block_a_opacity', 1003, 'block_a_opacity'], ['cut_threshold', 1005, 'Contrast']]);
    const s = useLightAct.getState();
    expect(s.check!.ok).toBe(true);                          // the contrast lane is now unbound: left out and named, not a block
    expect(s.check!.unboundLanes.map((l) => l.label)).toEqual(['contrast']);
    bindRow('cut', 1005);                                    // again: it is already there
    expect(rowsNow()).toHaveLength(3);
  });

  it('one timeline, several layers: a lane goes to a control of whichever layer has it, and each layer is checked on its own', () => {
    expect(useLightAct.getState().check!.layers.map((l) => l.label)).toEqual(['Track 3 › Notch']);
    bindRow('con', 3001);                                    // the contrast lane ALSO drives the clip's Opacity on another track
    expect(rowsNow()).toEqual([['cut_threshold', 1001, 'cut_threshold'], ['block_a_opacity', 1003, 'block_a_opacity'], ['contrast', 1005, 'Contrast'], ['contrast', 3001, 'Opacity']]);
    const s = useLightAct.getState();
    expect(s.check!.ok).toBe(true);
    expect(s.check!.layers.map((l) => [l.label, l.check.rows.length])).toEqual([['Track 3 › Notch', 3], ['Track 1 › Clip', 1]]);
    expect(s.check!.rows.map((r) => [r.layerLabel, r.verdict])).toEqual([['Track 3 › Notch', 'verified'], ['Track 3 › Notch', 'verified'], ['Track 3 › Notch', 'wired'], ['Track 1 › Clip', 'custom']]);
    expect(songDataFor(E.songId!).lightactPresets![0].rows.map((r) => [r.layerId, r.variableId])).toEqual([[100, 1001], [100, 1003], [100, 1005], [200, 3001]]);
    expect(Object.keys(s.reports).map(Number).sort()).toEqual([100, 200]);                   // every layer's graph was read, in one call
  });

  it('looking at another timeline costs nothing: its bindings are parked, not healed, dropped or reddened', async () => {
    bindRow('con', 3001);
    await chooseDestination({ groupId: 1, timelineId: 20, trackId: 0, layerId: 0 });
    let s = useLightAct.getState();
    expect(s.preset!.rows).toEqual([]);
    expect(s.parked.map((r) => r.variableId)).toEqual([1001, 1003, 1005, 3001]);
    expect(s.healed).toEqual([]);
    bindRow('con', 4001);
    expect(songDataFor(E.songId!).lightactPresets![0].rows.map((r) => r.variableId)).toEqual([1001, 1003, 1005, 3001, 4001]);
    await chooseDestination({ groupId: 1, timelineId: 10, trackId: 0, layerId: 0 });       // back
    s = useLightAct.getState();
    expect(rowsNow().map((r) => r[1])).toEqual([1001, 1003, 1005, 3001]);
    expect(s.parked.map((r) => r.variableId)).toEqual([4001]);
    expect(s.check!.ok).toBe(true);
  });

  it('a preset from before 0.19.2 (one layer, rows without a layer) opens on its timeline with every row in place', async () => {
    const d = songDataFor(E.songId!);
    d.lightactPresets = [{ ...d.lightactPresets![0], destination: { groupId: 1, timelineId: 10, trackId: 12, layerId: 100 }, rows: d.lightactPresets![0].rows.map(({ layerId: _layerId, ...r }) => r) }];
    openLightActExport();
    for (let i = 0; i < 50 && !useLightAct.getState().check?.layer; i++) await new Promise((r) => setTimeout(r, 1));
    expect(useLightAct.getState().preset!.rows.map((r) => [r.layerId, r.variableId])).toEqual([[100, 1001], [100, 1003], [100, 1005]]);
    expect(useLightAct.getState().check!.ok).toBe(true);
  });

  it('a Mapping is bound as a CHOICE: it starts on the mapping the layer has now, and the row says what else the lane switches to', () => {
    bindRow('con', 3003);
    const row = () => useLightAct.getState().preset!.rows.find((r) => r.variableId === 3003)!;
    expect(row()).toMatchObject({ sourceTrackId: 'con', layerId: 200, variableName: 'Mapping', choices: [{ id: 7002, name: 'IMAG left' }] });
    expect(verdicts()['contrast→3003']).toBe('choice');
    expect(useLightAct.getState().check!.ok).toBe(true);
    setRowChoices(row().id, [MAPPINGS[1], MAPPINGS[0], MAPPINGS[2]]);
    expect(row().choices!.map((c) => c.id)).toEqual([7002, 7001, 7003]);
    expect(useLightAct.getState().check!.rows.find((r) => r.row.variableId === 3003)!.text).toMatch(/switches between IMAG left · Stage centre · IMAG right.*3 equal bands/);
    expect(songDataFor(E.songId!).lightactPresets![0].rows.find((r) => r.variableId === 3003)!.choices).toHaveLength(3);   // kept with the song
    // re-pointing the same row at the same control keeps its choices; sending it to a value control drops them
    bindRow('con', 3003, row().id);
    expect(row().choices).toHaveLength(3);
    const id = row().id;
    bindRow('con', 3001, id);
    expect(useLightAct.getState().preset!.rows.find((r) => r.id === id)).toMatchObject({ variableId: 3001 });
    expect(useLightAct.getState().preset!.rows.find((r) => r.id === id)!.choices).toBeUndefined();
    setRowChoices('nope', []);                                   // an unknown row changes nothing
    expect(useLightAct.getState().check!.ok).toBe(true);
  });

  it('binding a lane whose row is in error replaces the red row instead of sitting beside it', () => {
    const p = useLightAct.getState().preset!;
    // a row the heal could not place (no control of that name): stale on purpose
    useLightAct.setState({ preset: { ...p, rows: p.rows.map((r) => (r.sourceTrackId === 'con' ? { ...r, variableId: 9999, curveId: 10000, variableName: 'Vanished' } : r)) } });
    unbindRow('nope');                                       // any patch re-runs the check
    expect(verdicts()['contrast→9999']).toBe('error');
    expect(useLightAct.getState().check!.ok).toBe(false);
    bindRow('con', 1007);
    expect(rowsNow()).toEqual([['cut_threshold', 1001, 'cut_threshold'], ['block_a_opacity', 1003, 'block_a_opacity'], ['contrast', 1007, 'Gamma']]);
    expect(useLightAct.getState().check!.ok).toBe(true);
  });

  it('finds a song\'s timeline by name: the timecode tail and the punctuation do not count; two candidates are no match', () => {
    const c = catalogOf('1'.repeat(64), []);
    expect(matchTimeline(c, 'FATHOM_TC_01450000')).toMatchObject({ timelineId: 10, name: 'Fathom' });
    expect(matchTimeline(c, 'Strata')).toMatchObject({ timelineId: 20 });
    expect(matchTimeline(c, 'STRATA TC 01150000 v2')).toMatchObject({ timelineId: 20 });
    expect(matchTimeline(c, 'Something else')).toBeNull();
    const twins = catalogOf('1'.repeat(64), []);
    twins.groups[0].timelines.push({ ...twins.groups[0].timelines[1], id: 21 });
    expect(matchTimeline(twins, 'STRATA_TC_01150000')).toBeNull();
  });

  it('several songs: each has its own bindings for its own timeline, read from the project — the song need not be open', async () => {
    // a second song that was never opened: it has a saved tempo map, lanes, and a name that is a timeline's
    const i = useApp.getState().addSong({ name: 'STRATA_TC_01150000', dur: 8, bpm: 140, nEv: 0, source: '' });
    const strata = useApp.getState().songs[i];
    const d = songDataFor(strata.id);
    d.tempoMap = [{ start: 0, bpm: 140 }];
    d.kfTracks = [{ id: 'sop', name: 'Opacity', addr: '', color: '#fff', smooth: true, keys: [[0, 0], [8, 1]] }];
    d.paramGroups = [];
    // … and a third with lanes but neither an analysis nor a tempo map
    const k = useApp.getState().addSong({ name: 'Unknown tempo', dur: 8, bpm: 120, nEv: 0, source: '' });
    const lost = useApp.getState().songs[k];
    songDataFor(lost.id).kfTracks = [{ id: 'x', name: 'x', addr: '', color: '#fff', smooth: true, keys: [[0, 0], [8, 1]] }];
    const fathom = E.songId!;

    await selectSong(strata.id);
    let s = useLightAct.getState();
    expect(s.songId).toBe(strata.id);
    expect(E.songId).toBe(fathom);                                        // nothing about playback changed
    expect(songContext()).toMatchObject({ active: false, duration: 8, timing: { beatDur: 60 / 140 } });
    expect(s.preset!.destination).toMatchObject({ groupId: 1, timelineId: 20 });   // found by name
    expect(s.check!.breadcrumb).toBe('Show › Strata');
    expect(s.sessions[fathom].preset!.rows.map((r) => r.variableId)).toEqual([1001, 1003, 1005]);   // the first song's bindings wait, untouched
    bindRow('sop', 4001);
    expect(useLightAct.getState().check!.ok).toBe(true);
    expect(songDataFor(strata.id).lightactPresets![0].rows.map((r) => r.variableId)).toEqual([4001]);   // saved with ITS song
    expect(songDataFor(fathom).lightactPresets![0].rows.map((r) => r.variableId)).toEqual([1001, 1003, 1005]);

    await prepareAll();                                                   // every other song with lanes gets its session; the view comes back
    s = useLightAct.getState();
    expect(s.songId).toBe(strata.id);
    expect(s.sessions[lost.id].check!.issues[0].message).toMatch(/has not been opened in this session and has no saved tempo map/);
    expect(batchSongs().map((x) => x.id)).toEqual([fathom, strata.id]);   // what EXPORT ALL takes: ready songs, in set-list order
    setSongSkipped(fathom, true);
    expect(batchSongs().map((x) => x.id)).toEqual([strata.id]);
    setSongSkipped(fathom, false);

    await selectSong(fathom);
    expect(rowsNow().map((r) => r[1])).toEqual([1001, 1003, 1005]);
    expect(useLightAct.getState().sessions[strata.id].preset!.rows.map((r) => r.variableId)).toEqual([4001]);
  });

  it('keeps the project path in ONE spelling: picked with backslashes, or saved that way before, it is stored as the catalog has it [0.22.1]', async () => {
    const picked = LA.split('/').join(String.fromCharCode(92));                        // what the file dialog gives: C:\Show\Show.la
    const d = songDataFor(E.songId!);
    d.lightactPresets = [{ ...d.lightactPresets![0], projectPath: picked }];           // and what an earlier pick saved with the song
    await readProject(picked);
    expect(useLightAct.getState().preset!.projectPath).toBe(LA);                        // the song in view …
    expect(useLightAct.getState().preset!.rows.length).toBeGreaterThan(0);              // … with its bindings, found under the other spelling
    expect(songDataFor(E.songId!).lightactPresets!.map((p) => p.projectPath)).toEqual([LA]);
  });

  it('the project the export WROTE: the song opens it with its bindings carried over, not empty [0.22.8]', async () => {
    const COPY = 'C:/Show/Show__curves_20260920T033434372Z_77d7a37b.la';               // what an export writes beside the original
    await readProject(COPY);
    let s = useLightAct.getState();
    expect(rowsNow()).toEqual([['cut_threshold', 1001, 'cut_threshold'], ['block_a_opacity', 1003, 'block_a_opacity'], ['contrast', 1005, 'Contrast']]);
    expect(s.carried).toEqual({ from: LA, rows: 3 });
    expect(s.check!.ok).toBe(true);
    expect(s.preset!.destination).toMatchObject({ groupId: 1, timelineId: 10, layerId: 100 });   // and the timeline it was working in
    // the song now has a preset of its own for the new file, beside the one it came from — that one is untouched
    const saved = songDataFor(E.songId!).lightactPresets!;
    expect(saved.map((p) => [p.projectPath, p.rows.length])).toEqual([[LA, 3], [COPY, 3]]);
    expect(saved[0].id).not.toBe(saved[1].id);

    // a lane added since the last export comes along as itself: carried rows stay, the new one is AUTO-LINKed here
    songDataFor(E.songId!).kfTracks.push({ id: 'gam', name: 'Gamma', addr: '', color: '#fff', smooth: true, keys: [[0, 0], [8, 1]] });
    save = 'after';                                                                     // …and LightAct re-created the block's controls meanwhile
    const NEXT = 'C:/Show/Show__curves_20260920T041000000Z_aa11bb22.la';
    await readProject(NEXT);
    s = useLightAct.getState();
    expect(rowsNow()).toEqual([['cut_threshold', 2001, 'cut_threshold'], ['block_a_opacity', 2003, 'block_a_opacity'], ['contrast', 2005, 'Contrast'], ['Gamma', 1003, 'Gamma']]);
    expect(s.carried).toEqual({ from: COPY, rows: 3 });                                 // three carried and followed to their new ids; Gamma is this project's own link
    expect(s.healed.map((n) => [n.lane, n.how])).toEqual([['cut_threshold', 'name'], ['block_a_opacity', 'name'], ['contrast', 'name']]);
    expect(s.check!.ok).toBe(true);
  });

  it('carried bindings the song does not want: START FRESH drops them and leaves the project they came from alone [0.22.8]', async () => {
    const COPY = 'C:/Show/Show__curves_20260920T033434372Z_77d7a37b.la';
    await readProject(COPY);
    expect(useLightAct.getState().carried!.rows).toBe(3);
    clearCarried();
    const s = useLightAct.getState();
    expect(s.preset!.rows).toEqual([]);
    expect(s.carried).toBeNull();
    expect(s.check!.ok).toBe(false);                                                    // an export of nothing is nothing
    expect(songDataFor(E.songId!).lightactPresets!.map((p) => [p.projectPath, p.rows.length])).toEqual([[LA, 3], [COPY, 0]]);
    await readProject(COPY);                                                            // read again: the song has a preset for this file now, so nothing is carried back in
    expect(useLightAct.getState().carried).toBeNull();
    // only what this project proves on its own: the two Notch identities, and Contrast by AUTO-LINK
    expect(useLightAct.getState().preset!.rows.map((r) => r.variableId)).toEqual([1001, 1003, 1005]);
  });

  it('every song of the set list is carried over, each into its own timeline [0.22.8]', async () => {
    const i = useApp.getState().addSong({ name: 'STRATA_TC_01150000', dur: 8, bpm: 140, nEv: 0, source: '' });
    const strata = useApp.getState().songs[i];
    const d = songDataFor(strata.id);
    d.tempoMap = [{ start: 0, bpm: 140 }];
    d.kfTracks = [{ id: 'sop', name: 'Clip opacity', addr: '', color: '#fff', smooth: true, keys: [[0, 0], [8, 1]] }];
    await selectSong(strata.id);
    bindRow('sop', 4001);
    await selectSong(E.songId!);
    const COPY = 'C:/Show/Show__curves_20260920T033434372Z_77d7a37b.la';
    await readProject(COPY);
    await prepareAll();
    const s = useLightAct.getState();
    expect(s.sessions[strata.id].preset!.rows.map((r) => r.variableId)).toEqual([4001]);
    expect(s.sessions[strata.id].carried).toEqual({ from: LA, rows: 1 });
    expect(s.sessions[strata.id].check!.breadcrumb).toBe('Show › Strata');
    expect(batchSongs().map((x) => x.id)).toEqual([E.songId!, strata.id]);              // the whole show is ready to export again, with nothing re-linked
  });

  it('AUTO-LINK: a lane named like the one control that is wired into a Play Notch input is bound without asking; any other same name stays a suggestion', async () => {
    const d = songDataFor(E.songId!);
    d.kfTracks.push({ id: 'gam', name: 'Gamma', addr: '', color: '#fff', smooth: true, keys: [[0, 0.1], [8, 0.9]] }, { id: 'opa', name: 'Opacity', addr: '', color: '#fff', smooth: true, keys: [[0, 0.1], [8, 0.9]] });
    d.lightactPresets = [];
    openLightActExport();
    await readProject(LA);
    const s = useLightAct.getState();
    expect(s.preset!.rows.map((r) => [r.sourceTrackId, r.variableId])).toEqual([['cut', 1001], ['aop', 1003], ['con', 1005], ['gam', 1007]]);   // two by Notch identity, contrast and Gamma by their names (case does not count)
    expect(s.check!.rows.find((r) => r.row.sourceTrackId === 'gam')!.verdict).toBe('wired');
    expect(s.hints.map((h) => [h.sourceTrackId, h.variable.id])).toEqual([['opa', 3001]]);   // the clip's Opacity is not a Notch input: offered, not taken
  });
});
