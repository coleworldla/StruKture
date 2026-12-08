import { beforeEach, describe, expect, it } from 'vitest';
import { bindRow, checkLightActProject, closeLightActExport, openLightActExport, readProject, setLightActRunner, useLightAct } from './lightactStore';
import { float32 } from './lightactBake';
import { setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import { setFileStore, type FsEntry, type FsStat } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { clearLog, logEntries } from '@/log/log';
import type { Analysis } from './analysis';
import type { LaCatalog, LaVariable } from './lightactTypes';
import type { HelperRunner } from './lightactJob';

// 0.25.2 [Cole]: "when I renamed a timeline in LightAct the app didn't detect it". He renamed BEND AND BREAK's timeline
// (id 763) to "Anchor" and saved — in the copy the 09-26 export wrote (…_9afed38c.la), which LightAct had open; the panel
// read the project that export came FROM (…_3411e458.la, Sep 20) and never looked at the copy. While the panel is open it
// now watches the file it read AND the show's newer copies beside it, and says so with one button to read it — it never
// reads by itself (a read walks every song: it must not start under an export, a file dialog or a result on screen).
// 0.26.0: reading the rename names the songs it concerns — the song whose bindings aim at the renamed timeline (they
// are intact: ids do not change on a rename, and nothing is re-aimed) and the song that now carries its new name.

const DIR = 'C:/Show';
const SRC = `${DIR}/mara_vell_northline_tour__v3__curves_20260920T222014506Z_3411e458.la`;
const COPY = `${DIR}/mara_vell_northline_tour__v3__curves_20260926T042800063Z_9afed38c.la`;
const OLDER = `${DIR}/mara_vell_northline_tour__v3.la`;
const OTHER_SHOW = `${DIR}/juno_hale.la`;
let names: Record<string, string> = {};
let catalogReads: string[] = [];
const variable = (id: number, name: string): LaVariable => ({ id, name, variable_group_id: 102, variable_group_name: 'Render', native_type: 1, curves: [{ id: id + 1, index: 0, native_type: 1 }], import_supported: true, unsupported_reason: null } as LaVariable);
const catalogOf = (project: string): LaCatalog => ({
  schema: 'lightact.curve-targets.v1', project_path: project, project_sha256: String(catalogReads.length).padStart(64, '0'), lightact_version: '4.16.0', writer_version: '4.16.0', notes: [],
  groups: [{ id: 749, name: 'Northline Tour', timelines: [
    { id: 763, name: names[project] ?? 'Bend and Break', tracks: [{ id: 7630, name: 'Track 1', index: 0, layers: [{ id: 7631, name: 'Clip', start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: float32(8), variables: [variable(7641, 'fade'), variable(7643, 'glow')] }] }] },
    { id: 10, name: 'Fathom', tracks: [] },
  ] }],
} as unknown as LaCatalog);
const RENAMED = 'LightAct · renamed in LightAct: timeline "Bend and Break" is now "Anchor" — bound to it: BEND AND BREAK_TC_06150000 (1 binding)';
const NOW_NAMED = 'LightAct · "Anchor" now carries the name of song Anchor — it has no binding for this project; pick it on the right';
const scripted: HelperRunner = {
  available: async () => ({ ok: true }),
  run: async <T,>(request: Record<string, unknown>) => {
    if (request.command === 'catalog') { catalogReads.push(String(request.project)); return catalogOf(String(request.project)) as T; }
    return { reports: [] } as T;
  },
} as HelperRunner;

/** The show folder on disk: each file's size and time (LightAct saving one = another size or time). */
let disk: Record<string, { size: number; mtimeMs: number }> = {};
class ShowFolder extends MemoryFileStore {
  override async stat(path: string): Promise<FsStat> {
    const f = disk[path];
    return f ? { exists: true, isDir: false, isFile: true, ...f } : { exists: false, isDir: false, isFile: false, size: 0, mtimeMs: 0 };
  }
  override async list(dir: string): Promise<FsEntry[]> {
    if (dir.replace(/[\\/]+$/, '') !== DIR) return [];
    return [
      ...Object.entries(disk).map(([path, f]) => ({ name: path.slice(DIR.length + 1), path, isDir: false, ...f })),
      { name: 'Curve Imports', path: `${DIR}/Curve Imports`, isDir: true, size: 0, mtimeMs: 9e12 },
    ];
  }
}
const msgs = () => logEntries().filter((e) => e.src === 'keyframes').map((e) => e.msg);
const shown = () => useLightAct.getState().catalog?.groups[0].timelines.find((t) => t.id === 763)?.name;

beforeEach(async () => {
  setLightActRunner(scripted);
  setFileStore(new ShowFolder());
  closeLightActExport();
  clearLog();
  names = {};
  catalogReads = [];
  disk = {
    [OLDER]: { size: 11_753_254, mtimeMs: Date.parse('2026-09-20T19:53:00Z') },
    [SRC]: { size: 16_453_568, mtimeMs: Date.parse('2026-09-21T01:15:00Z') },
    [OTHER_SHOW]: { size: 9_000_000, mtimeMs: Date.parse('2026-09-29T16:00:00Z') },
  };
  useApp.setState({ songs: [], activeSong: 0 });
  // two songs: BEND AND BREAK, bound to timeline 763 (one lane → its Clip › fade), and Anchor, whose name no timeline carries yet
  let first = '';
  for (const name of ['BEND AND BREAK_TC_06150000', 'Anchor']) {
    const i = useApp.getState().addSong({ name, dur: 8, bpm: 120, nEv: 0, source: '' });
    const id = useApp.getState().songs[i].id;
    first ||= id;
    const d = songDataFor(id);
    d.analysis = { dur: 8, beatDur: 0.5, bpm: 120 } as Analysis;
    d.kfTracks = [{ id: 'fade', name: 'fade', addr: '', color: '#fff', smooth: true, keys: [[0, 0.2], [8, 0.8]] }];
    d.paramGroups = [];
    d.lightactPresets = [];
  }
  setActiveSong(first);
  openLightActExport();
  await readProject(SRC);
  bindRow('fade', 7641);
  catalogReads = [];
});

/** the view song's bindings: which timeline they aim at, and the rows they hold */
const aim = () => { const p = useLightAct.getState().preset!; return { timelineId: p.destination.timelineId, rows: p.rows.map((r) => r.variableId) }; };

describe('the LIGHTACT panel sees what LightAct saved — and offers it, never reads it by itself [0.25.2]', () => {
  it('Cole\'s case: the export\'s copy, opened and saved in LightAct with 763 renamed — named, with READ IT; reading it says the rename', async () => {
    expect(await checkLightActProject()).toBe('same');                       // the other show's newer file is not this show
    expect(useLightAct.getState().saved).toBeNull();
    // the 09-26 export writes the copy; LightAct opens it, renames 763 and saves at 09:29
    disk[COPY] = { size: 17_155_508, mtimeMs: Date.parse('2026-09-29T16:29:30Z') };
    names[COPY] = 'Anchor';
    expect(await checkLightActProject()).toBe('copy');
    expect(useLightAct.getState().saved).toMatchObject({ path: COPY, copy: true });
    expect(catalogReads).toEqual([]);                                         // said, not read
    expect(await checkLightActProject()).toBe('copy');
    expect(catalogReads).toEqual([]);
    expect(msgs().filter((m) => m.includes('newer copy'))).toHaveLength(1);   // said once, not every look
    // READ IT
    expect(aim()).toEqual({ timelineId: 763, rows: [7641] });
    await readProject(COPY);
    expect(catalogReads).toEqual([COPY]);
    expect(shown()).toBe('Anchor');
    // the rename names the song bound to the timeline (its bindings intact) and the song that now carries its new name
    expect(msgs().filter((m) => m.startsWith('LightAct · renamed'))).toEqual([RENAMED]);
    expect(msgs()).toContain(NOW_NAMED);
    // nothing re-aims: BEND AND BREAK still goes to 763 with its row
    expect(aim()).toEqual({ timelineId: 763, rows: [7641] });
    expect(useLightAct.getState().saved).toBeNull();
    expect(await checkLightActProject()).toBe('same');                       // the copy is the newest of this show now
  });

  it('the file it read, saved again in LightAct: said, with ↻ REFRESH; not read until asked', async () => {
    names[SRC] = 'Anchor';
    disk[SRC] = { size: 16_460_000, mtimeMs: Date.parse('2026-09-29T16:29:30Z') };
    expect(await checkLightActProject()).toBe('saved');
    expect(useLightAct.getState().saved).toMatchObject({ path: SRC, copy: false });
    expect(catalogReads).toEqual([]);
    await readProject(SRC);
    expect(shown()).toBe('Anchor');
    expect(msgs().filter((m) => m.startsWith('LightAct · renamed'))).toEqual([RENAMED]);
    expect(msgs()).toContain(NOW_NAMED);
    expect(aim()).toEqual({ timelineId: 763, rows: [7641] });
    expect(await checkLightActProject()).toBe('same');
  });

  it('a song already bound to the timeline that now carries its name is named once, as bound — not told to pick it', async () => {
    // Anchor bound to 763 by hand before the rename (its preset for this project aims there); BEND AND BREAK too
    const anchor = useApp.getState().songs[1].id;
    const d = songDataFor(anchor);
    d.lightactPresets = [{ ...useLightAct.getState().preset!, id: 'lp_anchor', rows: [] }];
    names[SRC] = 'Anchor';
    disk[SRC] = { size: 16_460_000, mtimeMs: Date.parse('2026-09-29T16:29:30Z') };
    await readProject(SRC);
    expect(msgs().filter((m) => m.startsWith('LightAct · renamed'))).toEqual([`${RENAMED}, Anchor (0 bindings)`]);
    expect(msgs().some((m) => m.startsWith('LightAct · "Anchor" now carries'))).toBe(false);
  });

  it('a song that now matches the new name while its bindings aim elsewhere is told where they aim', async () => {
    const anchor = useApp.getState().songs[1].id;
    const d = songDataFor(anchor);
    d.lightactPresets = [{ ...useLightAct.getState().preset!, id: 'lp_anchor', destination: { groupId: 749, timelineId: 10, trackId: 0, layerId: 0 }, rows: [] }];
    names[SRC] = 'Anchor';
    disk[SRC] = { size: 16_460_000, mtimeMs: Date.parse('2026-09-29T16:29:30Z') };
    await readProject(SRC);
    expect(msgs()).toContain('LightAct · "Anchor" now carries the name of song Anchor — its bindings aim at "Fathom"');
    expect(useLightAct.getState().sessions[anchor].preset!.destination.timelineId).toBe(10);           // said, not moved
  });

  it('the newest of several copies wins; an older copy, another show and a folder are not it', async () => {
    disk[`${DIR}/mara_vell_northline_tour__v3__curves_20260925T015110461Z_b50fb635.la`] = { size: 68_443_824, mtimeMs: Date.parse('2026-09-25T01:51:00Z') };
    disk[COPY] = { size: 17_155_508, mtimeMs: Date.parse('2026-09-26T04:28:00Z') };
    expect(await checkLightActProject()).toBe('copy');
    expect(useLightAct.getState().saved?.path).toBe(COPY);
  });

  it('nothing to look at: the panel closed, or no project read', async () => {
    disk[COPY] = { size: 1, mtimeMs: Date.parse('2026-09-29T16:29:30Z') };
    closeLightActExport();
    expect(await checkLightActProject()).toBe('none');
    expect(catalogReads).toEqual([]);
  });

  it('↻ REFRESH of an unchanged project says no rename', async () => {
    await readProject(SRC);
    expect(msgs().some((m) => m.includes('renamed in LightAct'))).toBe(false);
  });
});
