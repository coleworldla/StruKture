import { beforeEach, describe, expect, it } from 'vitest';
import { closeLightActExport, readProject, setLightActRunner, useLightAct } from './lightactStore';
import { currentTimelinesPlan, runCreateTimelines, setTimelineChoice, showTimelines, timelineSongs, useLightActTimelines } from './lightactTimelinesStore';
import { setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import { useLog } from '@/log/log';
import type { Analysis, Section } from './analysis';
import type { HelperRunner } from './lightactJob';
import type { LaCatalog, LightActExportPreset } from './lightactTypes';

const BUILD = '4.16.5-0-g99f45723d';
const LA = 'C:/Show/Show.la';
const sec = (name: string, start: number): Section => ({ name, start, end: start + 5, e: 0, color: '#fff' });
const CATALOG: LaCatalog = {
  schema: 'lightact.curve-targets.v1', project_path: LA, project_sha256: 'a'.repeat(64), lightact_version: BUILD, writer_version: BUILD, notes: [],
  groups: [{ id: 1, name: 'Show', timelines: [{ id: 10, name: 'Fathom', tracks: [] }, { id: 20, name: 'Encore', tracks: [] }] }],
  timelines: [
    // StruKture's Intro over the whole timeline; Encore: LightAct's untouched default section
    { group_id: 1, group: 'Show', timeline_id: 10, name: 'Fathom', length_seconds: 120, adoptable: null, cues: [{ id: 9001, osc_id: 9002, name: 'Intro', seconds: 0, length: 120, numbers: [-1, -1, -1], ours: true, tc_seconds: 0, tc_mode: 0 }] },
    { group_id: 1, group: 'Show', timeline_id: 20, name: 'Encore', length_seconds: 90, adoptable: 332, cues: [{ id: 332, osc_id: 333, name: 'Section 1', seconds: 0, length: 90, numbers: [-1, -1, -1], ours: false, tc_seconds: 0, tc_mode: 0 }] },
  ],
  timeline_format: { measured: true, evidence: 'test', builds: [BUILD], writable: true, time_tolerance: { relative: 2 ** -24, absolute: 1e-8 }, note: null },
} as LaCatalog;

let requests: Record<string, unknown>[] = [];
let packages: unknown[] = [];
const scripted: HelperRunner = {
  available: async () => ({ ok: true }),
  readText: async () => '',
  run: async <T,>(request: Record<string, unknown>, o?: { files?: Record<string, string> }) => {
    requests.push(request);
    if (request.command === 'catalog') return CATALOG as T;
    if (request.command === 'bindings') return { reports: [] } as T;
    const bundle = JSON.parse(o!.files!['package.json']);
    packages.push(bundle);
    const timelines = bundle.timelines.map((e: { action: string; song: string; song_id: string; group_id: number; timeline_id?: number; name?: string; timeline_name?: string; length_seconds?: number; tc_start_seconds: number; cues: { name: string; seconds: number; cue_id?: number }[]; remove?: number[] }, k: number) => ({
      action: e.action, song: e.song, song_id: e.song_id, group_id: e.group_id, timeline_id: e.timeline_id ?? 700 + k, name: e.name ?? e.timeline_name, length_seconds: e.length_seconds ?? 120, tc_start_seconds: e.tc_start_seconds,
      adopted: null, removed: (e.remove ?? []).map((id) => ({ cue_id: id, name: 'x', seconds: 0 })), max_error_seconds: 2e-7,
      cues: e.cues.map((c, i) => ({ ...c, stored_seconds: c.seconds, length_seconds: 1, error_seconds: 0, cue_id: c.cue_id ?? 800 + i, osc_id: 900 + i, action: c.cue_id ? (c.name === 'Intro' ? 'keep' : 'update') : 'add' })),
    }));
    return { job_id: 'j', source_path: LA, source_sha256: 'a'.repeat(64), backup_path: 'C:/Show/Curve Imports/Backups/Show__before_curves_j.la', backup_sha256: 'a'.repeat(64), output_path: 'C:/Show/Show__curves_j.la', output_sha256: 'o', package_path: 'p', package_sha256: 'p', native_keys_path: 'n', provenance_path: 'v', journal_path: 'l', report_path: 'r', timelines } as T;
  },
} as HelperRunner;

const tick = () => new Promise((r) => setTimeout(r, 60));

beforeEach(async () => {
  requests = [];
  packages = [];
  setLightActRunner(scripted);
  closeLightActExport();
  useLightActTimelines.setState({ open: false, choices: {}, groupId: null, expanded: null, job: null, result: null });
  useApp.setState({ songs: [], activeSong: 0 });
  const add = (name: string, dur: number, sections: Section[], bound?: number, tcOffset = '') => {
    const i = useApp.getState().addSong({ name, dur, bpm: 120, nEv: 0, source: '', ...(tcOffset ? { tcOffset } : {}) });
    const id = useApp.getState().songs[i].id;
    const d = songDataFor(id);
    d.analysis = { dur, beatDur: 0.5, bpm: 120, sections } as unknown as Analysis;
    d.kfTracks = [];
    d.paramGroups = [];
    d.lightactPresets = bound ? [{ id: 'lp', projectPath: LA, destination: { groupId: 1, timelineId: bound, trackId: 0, layerId: 0 }, rows: [], excludedTrackIds: [], holdToLayerEnd: false, errorTarget: 1e-4 } as unknown as LightActExportPreset] : [];
    return id;
  };
  const fathom = add('FATHOM_TC_01450000', 120, [sec('Intro', 0), sec('Verse', 12.5)]);
  add('Anchor', 200, [sec('Intro', 0), sec('Chorus', 61.25)], undefined, '01:15:00:00');
  add('Last one', 90, [sec('Outro', 4)], 20);
  setActiveSong(fathom);
  await readProject(LA);
});

describe('CREATE TIMELINES in the LIGHTACT BRIDGE panel', () => {
  it('plans every song of the set list against the project the panel read', () => {
    const songs = timelineSongs(CATALOG);
    // the song in view: the panel aimed its bindings at the timeline of its name when it read the project; the third
    // song's saved bindings for this project aim at Encore
    expect(songs.map((s) => [s.name, s.durationSeconds, s.sections.length, s.boundTimelineId, s.tcStartSeconds])).toEqual([['FATHOM_TC_01450000', 120, 2, 10, 0], ['Anchor', 200, 2, null, 4500], ['Last one', 90, 1, 20, 0]]);
    const plan = currentTimelinesPlan()!;
    expect(plan.songs.map((p) => [p.song, p.action, p.why, p.timelineName])).toEqual([['FATHOM_TC_01450000', 'update', 'binding', 'Fathom'], ['Anchor', 'create', 'new', 'Anchor'], ['Last one', 'update', 'binding', 'Encore']]);
    expect(plan.songs[0].cues.map((c) => [c.name, c.action])).toEqual([['Intro', 'update'], ['Verse', 'add']]);
    expect(plan.songs[2].cues.map((c) => [c.name, c.action, !!c.adopt])).toEqual([['Start', 'update', true], ['Outro', 'add', false]]);
  });

  it('writes the plan through one export and says in the LOG what it made and changed', async () => {
    showTimelines(true);
    setTimelineChoice(useApp.getState().songs[2].id, 'skip');
    await runCreateTimelines();
    const t = useLightActTimelines.getState();
    expect(t.result?.state).toBe('complete');
    expect(t.job?.state).toBe('complete');
    expect(requests.filter((r) => r.command === 'export')).toHaveLength(1);
    expect((packages[0] as { timelines: { action: string; song: string }[] }).timelines.map((e) => [e.action, e.song])).toEqual([['update', 'FATHOM_TC_01450000'], ['create', 'Anchor']]);
    await tick();
    const lines = useLog.getState().entries.map((e) => e.msg).filter((m) => m.startsWith('LightAct · '));
    expect(lines).toContain('LightAct · CREATE TIMELINES · 1 timeline made, 1 updated, 3 sections written → C:/Show/Show__curves_j.la · backup C:/Show/Curve Imports/Backups/Show__before_curves_j.la · every section within 0.0 µs of the song\'s');
    expect(lines).toContain('LightAct · Anchor → new timeline "Anchor" · 3:20.000 · 2 sections · Start TC 01:15:00');
    expect(lines).toContain('LightAct · FATHOM_TC_01450000 → "Fathom" · 1 section added, 0 changed, 1 kept, 0 removed');
    expect(useLightAct.getState().catalog?.project_path).toBe(LA);
  });
});
