import { beforeEach, describe, expect, it } from 'vitest';
import { bakedMoods, batchSongs, bindRow, closeLightActExport, openLightActExport, prepareAll, readProject, runExport, runExportAll, selectSong, setLightActRunner, setSongSkipped, useLightAct } from './lightactStore';
import { float32 } from './lightactBake';
import { HelperError, type HelperRunner, type HelperRunOptions } from './lightactJob';
import { useMoods, type Mood } from './moods';
import { setActiveSong, songDataFor, type KfTrack } from './state';
import { useApp } from '@/store/app';
import type { Analysis } from './analysis';
import type { ExportIssue, LaBindingReport, LaCatalog, LaVariable } from './lightactTypes';

/*
 * 0.23.1 — the moods an export bakes in, said where the export is: the panel's line counts only the
 * songs that will go out, and the export's own record (its check, the per-song results of EXPORT ALL,
 * provenance.json) names the mood as the panel did — the job made its own check without the moods.
 */
const BUILD = '4.16.0-0-geeb329161';
const SHA = '5'.repeat(64);
const LA = 'C:/Show/Show.la';
const variable = (id: number, name: string): LaVariable => ({ id, name, variable_group_id: 102, variable_group_name: 'Notch', native_type: 1, curves: [{ id: id + 1, index: 0, native_type: 1 }], import_supported: true, unsupported_reason: null } as LaVariable);
const layer = (id: number, variables: LaVariable[]) => ({ id, name: 'Notch', start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: float32(8), variables });
const catalog = (project: string): LaCatalog => ({
  schema: 'lightact.curve-targets.v1', project_path: project, project_sha256: SHA, lightact_version: BUILD, writer_version: BUILD, notes: [],
  groups: [{ id: 1, name: 'Show', timelines: [
    { id: 10, name: 'Fathom', tracks: [{ id: 12, name: 'Track 1', index: 0, layers: [layer(100, [variable(1001, 'cut_threshold'), variable(1003, 'block_a_opacity')])] }] },
    { id: 20, name: 'Strata', tracks: [{ id: 22, name: 'Track 1', index: 0, layers: [layer(300, [variable(4001, 'Opacity')])] }] },
    { id: 30, name: 'Tonight', tracks: [{ id: 32, name: 'Track 1', index: 0, layers: [layer(500, [variable(5001, 'Opacity')])] }] },
  ] }],
} as LaCatalog);
const report = (layerId: number): LaBindingReport => ({ schema: 'strukture.lightact-bindings.v1', project_sha256: SHA, layer_id: layerId, warnings: [], notch_nodes: [], variables: [] } as LaBindingReport);

/** What the helper was handed: each call's command and the files staged for it. */
let calls: { command: string; files?: Record<string, string> }[] = [];
const scripted: HelperRunner = {
  available: async () => ({ ok: true }),
  run: async <T,>(request: Record<string, unknown>, options?: HelperRunOptions) => {
    calls.push({ command: String(request.command), files: options?.files });
    if (request.command === 'catalog') return catalog(String(request.project)) as T;
    if (request.command === 'bindings') return { reports: (request.layer_ids as number[]).map(report) } as T;
    if (request.command === 'validate') return {} as T;
    // the export stops at the helper's backup: what it was handed is what this test reads
    throw new HelperError('BACKUP_FAILED', 'no disk in a test');
  },
  readText: async () => '',
} as HelperRunner;

const lane = (id: string, name: string): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: true, keys: [[0, 0.2], [6, 0.8]] });
const chaos = (weight: number): Mood => ({ id: 'm1', name: 'Chaos', color: '#f36f7c', weight, mods: { 'name:cut_threshold': { gain: 0.5, offset: 0.2, invert: false }, 'name:opacity': { gain: 1, offset: 0, invert: true } } });
const ids: Record<string, string> = {};
const moodNotes = (issues: readonly ExportIssue[] | undefined) => (issues ?? []).filter((i) => i.message.startsWith('The mood'));
const staged = (command: string) => JSON.parse(calls.find((c) => c.command === command)!.files!['provenance.json']) as { issues?: ExportIssue[]; songs?: { source: { song: string }; issues: ExportIssue[] }[] };

beforeEach(async () => {
  calls = [];
  setLightActRunner(scripted);
  closeLightActExport();
  useLightAct.setState({ sessions: {}, songId: null, skipped: [], catalog: null, preset: null, check: null, result: null, batch: null, job: null });
  useMoods.setState({ moods: [chaos(0.3)], rev: 0 });
  useApp.setState({ songs: [], activeSong: 0 });
  // Tonight is two seconds shorter than its layer and is not set to hold: its check refuses it (DURATION_MISMATCH)
  for (const [name, dur, lanes] of [['Fathom', 8, [lane('cut', 'cut_threshold'), lane('aop', 'block_a_opacity')]], ['Strata', 8, [lane('op', 'Opacity')]], ['Tonight', 6, [lane('op2', 'Opacity')]]] as const) {
    const i = useApp.getState().addSong({ name, dur, bpm: 120, nEv: 0, source: '' });
    const id = useApp.getState().songs[i].id;
    ids[name] = id;
    const d = songDataFor(id);
    d.analysis = { dur, beatDur: 0.5, bpm: 120 } as Analysis;
    d.kfTracks = [...lanes];
    d.paramGroups = [];
    d.lightactPresets = [];
  }
  setActiveSong(ids.Fathom);
  openLightActExport();
  await readProject(LA);
  bindRow('cut', 1001); bindRow('aop', 1003);
  await selectSong(ids.Strata);
  bindRow('op', 4001);
  await selectSong(ids.Tonight);
  bindRow('op2', 5001);
  await selectSong(ids.Fathom);
  await prepareAll();
});

describe('the moods line counts only what goes out [0.23.1]', () => {
  it('a song whose check refuses it is not counted: EXPORT ALL leaves it out, and so does the line', () => {
    const s = useLightAct.getState();
    expect(s.sessions[ids.Tonight].check!.issues.filter((i) => i.severity === 'error').map((i) => i.code)).toEqual(['DURATION_MISMATCH']);
    expect(moodNotes(s.sessions[ids.Tonight].check!.issues)).toHaveLength(1);    // its own check still says it
    expect(batchSongs().map((x) => x.id)).toEqual([ids.Fathom, ids.Strata]);
    expect(bakedMoods()).toEqual([{ name: 'Chaos', amount: '30 %', lanes: 2, songs: ['Fathom', 'Strata'] }]);
  });

  it('the song in view left out of EXPORT ALL is its own clause while THIS SONG ONLY can take it — never added to EXPORT ALL\'s count; another song left out is not said at all', () => {
    setSongSkipped(ids.Fathom, true);
    expect(batchSongs().map((x) => x.id)).toEqual([ids.Strata]);
    // (updated for 0.23.1 U2: this read { lanes: 2, songs: ['Fathom', 'Strata'] } — the two exports are alternatives,
    // and no export takes Fathom and Strata together while Fathom is left out of EXPORT ALL)
    expect(bakedMoods()).toEqual([{ name: 'Chaos', amount: '30 %', lanes: 1, songs: ['Strata'], alone: { song: 'Fathom', lanes: 1 } }]);
    setSongSkipped(ids.Fathom, false);
    setSongSkipped(ids.Strata, true);
    expect(bakedMoods()).toEqual([{ name: 'Chaos', amount: '30 %', lanes: 1, songs: ['Fathom'] }]);
  });

  it('EXPORT ALL takes nothing and the song in view can go out alone: the line says THIS SONG ONLY and nothing for EXPORT ALL', () => {
    setSongSkipped(ids.Fathom, true);
    setSongSkipped(ids.Strata, true);
    expect(batchSongs()).toEqual([]);
    expect(bakedMoods()).toEqual([{ name: 'Chaos', amount: '30 %', lanes: 0, songs: [], alone: { song: 'Fathom', lanes: 1 } }]);
  });

  it('the song in view whose check refuses it gets no clause: neither export takes it', async () => {
    await selectSong(ids.Tonight);
    setSongSkipped(ids.Tonight, true);
    expect(bakedMoods()).toEqual([{ name: 'Chaos', amount: '30 %', lanes: 2, songs: ['Fathom', 'Strata'] }]);
  });
});

describe('the export\'s own record names the moods it baked in [0.23.1]', () => {
  it('THIS SONG ONLY: the result\'s check and provenance.json say the mood, under its own code', async () => {
    await runExport('package');
    const r = useLightAct.getState().result!;
    expect(r.state).toBe('ready');
    const said = moodNotes(r.check.issues);
    expect(said.map((i) => [i.code, i.severity])).toEqual([['MOODS_BAKED', 'warning']]);
    expect(said[0].message).toMatch(/^The mood “Chaos” is up \(30 %\) and is baked into this export: it reshapes cut_threshold\./);
    expect(moodNotes(r.issues)).toEqual(said);
    expect(moodNotes(staged('validate').issues)).toEqual(said);
  });

  it('EXPORT ALL: every song\'s result and its record in provenance.json say it about its own lanes', async () => {
    await runExportAll();
    const b = useLightAct.getState().batch!;
    expect(b.songs.map((x) => x.song)).toEqual(['Fathom', 'Strata']);
    for (const [song, lanes] of [['Fathom', 'cut_threshold'], ['Strata', 'Opacity']]) {
      const one = b.songs.find((x) => x.song === song)!;
      expect(moodNotes(one.check.issues).map((i) => i.message), song).toEqual([expect.stringContaining(`it reshapes ${lanes}.`)]);
      expect(moodNotes(one.issues), song).toHaveLength(1);
    }
    const record = staged('export');
    expect(record.songs!.map((x) => [x.source.song, moodNotes(x.issues).map((i) => i.code)])).toEqual([['Fathom', ['MOODS_BAKED']], ['Strata', ['MOODS_BAKED']]]);
  });

  it('no mood up: nothing is said, in the check or the record', async () => {
    useMoods.setState({ moods: [chaos(0)], rev: 1 });
    await runExport('package');
    expect(moodNotes(useLightAct.getState().result!.check.issues)).toEqual([]);
    expect(moodNotes(staged('validate').issues)).toEqual([]);
  });
});
