/**
 * The export → import flow end to end, with the host's package jobs played by a stand-in that keeps a "package" in
 * memory and copies entries between two in-memory disks. What is tested is the glue: what is asked of the host, in
 * which order, and what ends up written on the importing machine.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryFileStore } from '@/persist/fsMemory';
import { setFileStore } from '@/persist/fs';
import type { ProjectFile } from './project';

const SHA = 'c'.repeat(64);
const state = vi.hoisted(() => ({
  disk: null as unknown as { readText(p: string): Promise<string>; writeText(p: string, t: string): Promise<void>; stat(p: string): Promise<{ exists: boolean }>; mkdir(p: string): Promise<void> },
  packages: new Map<string, Map<string, string>>(),
  calls: [] as string[],
  home: '/home/a/StruKture',
  pick: '',
  library: [] as { record: { fingerprint: { sha256: string }; audio: { path: string; name: string }; audioCopy?: { file: string; sha256: string } }; dir: string; recordPath: string }[],
  unreadable: [] as { recordPath: string; reason: string }[],
  project: null as unknown,
  opened: [] as string[],
  /** openProjectPath was told the user already said the unsaved changes may go */
  asked: [] as boolean[],
}));

const fakeHost = {
  isNative: () => true,
  invoke: async (name: string, args: unknown[] = []): Promise<never> => (await answer(name, args)) as never,
};
async function answer(name: string, args: unknown[]): Promise<unknown> {
  {
    state.calls.push(name);
    if (name === 'pickSaveFile' || name === 'pickFile') return state.pick;
    if (name === 'packageCreateStart') {
      const [dest, entries] = args as [string, { name: string; src?: string; text?: string }[]];
      const held = new Map<string, string>();
      for (const e of entries) held.set(e.name, e.text ?? await state.disk.readText(e.src!));
      state.packages.set(dest, held);
      return { ok: true, jobId: `create:${dest}` };
    }
    if (name === 'packageExtractStart') {
      const [pkg, mapping] = args as [string, { name: string; dst: string }[]];
      let files = 0; const skipped: string[] = [];
      for (const m of mapping) {
        if ((await state.disk.stat(m.dst)).exists) { skipped.push(m.dst); continue; }
        await state.disk.mkdir(m.dst.slice(0, m.dst.lastIndexOf('/')));
        await state.disk.writeText(m.dst, state.packages.get(pkg)!.get(m.name)!);
        files++;
      }
      return { ok: true, jobId: `extract:${files}:${skipped.length}` };
    }
    if (name === 'packageJobStatus') {
      const [id] = args as [string];
      const [kind, a, b] = id.split(':');
      return kind === 'create' ? { ok: true, state: 'done', progress: 1, message: '', error: '', files: state.packages.get(id.slice(7))!.size, bytes: 1234, path: id.slice(7), skipped: [] }
        : { ok: true, state: 'done', progress: 1, message: '', error: '', files: Number(a), bytes: 99, path: '', skipped: Array.from({ length: Number(b) }, (_, i) => `s${i}`) };
    }
    if (name === 'packageList') { const held = state.packages.get(String(args[0])); return held ? { ok: true, entries: [...held.keys()].map((n) => ({ name: n, size: held.get(n)!.length, safe: true })) } : { ok: false, error: 'not a package' }; }
    if (name === 'packageReadText') return { ok: true, text: state.packages.get(String(args[0]))!.get(String(args[1])) };
    return { ok: true };
  }
}
vi.mock('@/persist/prefs', async (orig) => ({ ...(await orig<typeof import('@/persist/prefs')>()), ensureHomeLayout: async () => state.home }));
vi.mock('./libraryStore', () => ({
  flushSongRecords: async () => undefined,
  libraryIndex: async () => state.library,
  songEntry: () => state.library[0] ?? null,
  findBySha: () => state.library[0] ?? null,
  unreadableRecords: () => state.unreadable,
}));
vi.mock('./project', () => ({ serializeProject: () => state.project, openProjectPath: async (p: string, o?: { asked?: boolean }) => { state.opened.push(p); state.asked.push(!!o?.asked); return true; } }));

import { useApp } from '@/store/app';
import { useProject } from './projectStore';
import { optionBytes, packageReport, openPackageExport, openPackageImport, runPackageExport, runPackageImport, setPackageHost, setPackageOption, usePackage } from './projectPackageStore';

// stems as a real separation leaves them: Stems/<job>/<model>/<job>_<channel>/<stem>.wav, `dir` the job's folder, `trackDir` the SONG's folder
const JOB = 'stem_separation_b2d8d2a55d994820bbfd', DEEP = `${JOB}/htdemucs/${JOB}_right`;
const stemsAt = (songDir: string) => ({ jobId: JOB, dir: `${songDir}/Stems/${JOB}`, trackDir: songDir, backend: 'Demucs', model: 'htdemucs', channel: 'right', files: { drums: { path: `${songDir}/Stems/${DEEP}/drums.wav` }, bass: { path: `${songDir}/Stems/${DEEP}/bass.wav` } } });
const project = (audio: string, songDir?: string): ProjectFile => ({
  version: 1, name: 'Northline Tour', smpteRate: '30', cues: [], mappings: [],
  setlist: [{ id: 'song_c', title: 'STRATA', startSec: 0, durationSec: 119, tcOffsetSec: 0, audioSourcePath: audio }],
  strukture: { schema: 4, savedAt: '', name: 'Northline Tour', activeSongId: 'song_c', songs: [{ id: 'song_c', title: 'STRATA', audio: { path: audio, durationSec: 119 }, tcOffset: '01:15:00:00', bpm: 120, ...(songDir ? { stems: stemsAt(songDir) } : {}) }] },
} as unknown as ProjectFile);

describe('a show packaged on one computer and imported on another', () => {
  beforeEach(() => { setPackageHost(fakeHost); state.packages.clear(); state.calls.length = 0; state.opened.length = 0; usePackage.setState({ open: null, phase: 'idle', options: { analysis: true, stems: false } }); });

  it('packs the audio from where it lives and the song folder\'s work, then lands it all under the other home and opens the project', async () => {
    // ---- computer A
    const a = new MemoryFileStore();
    setFileStore(a); state.disk = a; state.home = '/home/a/StruKture';
    await a.mkdir('/media/show'); await a.writeText('/media/show/STRATA.wav', 'RIFF-strata-audio');
    const dir = '/home/a/StruKture/Songs/STRATA';
    await a.mkdir(`${dir}/Lyrics`); await a.mkdir(`${dir}/cache`); await a.mkdir(`${dir}/Stems/${DEEP}`); await a.mkdir(`${dir}/Stems/stem_separation_old/htdemucs/stem_separation_old_left`);
    await a.writeText(`${dir}/song.json`, JSON.stringify({ v: 1, id: 'song_c', title: 'STRATA', fingerprint: { sha256: SHA, size: 17, durationSec: 119 }, audio: { path: '/media/show/STRATA.wav', name: 'STRATA.wav' }, notes: ['the work'], stems: stemsAt(dir) }));
    await a.writeText(`${dir}/analysis.json`, '{"an":1}'); await a.writeText(`${dir}/Lyrics/lyrics.json`, '{"lines":[]}');
    await a.writeText(`${dir}/cache/music-left-16.wav`, 'cache'); await a.writeText(`${dir}/Stems/${DEEP}/drums.wav`, 'drums'); await a.writeText(`${dir}/Stems/${DEEP}/bass.wav`, 'bass!');
    await a.writeText(`${dir}/Stems/stem_separation_old/htdemucs/stem_separation_old_left/drums.wav`, 'an older separation the project no longer uses');
    state.library = [{ record: { fingerprint: { sha256: SHA }, audio: { path: '/media/show/STRATA.wav', name: 'STRATA.wav' } }, dir, recordPath: `${dir}/song.json` }];
    state.project = project('/media/show/STRATA.wav', dir);
    useApp.setState({ songs: [{ id: 'song_c', name: 'STRATA', source: '/media/show/STRATA.wav', fingerprint: { sha256: SHA, size: 17, durationSec: 119 } }] as never });

    await openPackageExport();
    expect(usePackage.getState()).toMatchObject({ open: 'export', phase: 'ready' });
    const names = usePackage.getState().plan!.entries.map((e) => e.name);
    expect(names).toContain('Songs/STRATA_cccccccc/Source/STRATA.wav');
    expect(names).toContain('Songs/STRATA_cccccccc/song.json');
    expect(names).toContain('Songs/STRATA_cccccccc/analysis.json');
    expect(names.some((n) => /cache|Stems/.test(n))).toBe(false);                                        // caches never; stems only by choice
    // the checkbox's figure BEFORE it is ticked: the stems were found where a separation really puts them, four folders deep [0.22.5]
    expect(optionBytes()).toMatchObject({ stems: 'drums'.length + 'bass!'.length, stemSongs: 1, stemsMissing: [] });
    setPackageOption({ stems: true });
    expect(usePackage.getState().plan!.entries.map((e) => e.name).filter((n) => n.includes('/Stems/'))).toEqual([`Songs/STRATA_cccccccc/Stems/${DEEP}/drums.wav`, `Songs/STRATA_cccccccc/Stems/${DEEP}/bass.wav`]);   // and not the older separation
    state.pick = '/usb/Northline Tour';                                                                          // typed without the extension
    await runPackageExport();
    expect(usePackage.getState()).toMatchObject({ phase: 'done', result: { path: '/usb/Northline Tour.strukpkg' } });
    const held = state.packages.get('/usb/Northline Tour.strukpkg')!;
    expect(held.get('Songs/STRATA_cccccccc/Source/STRATA.wav')).toBe('RIFF-strata-audio');

    // ---- computer B: another home, an empty library
    const b = new MemoryFileStore();
    setFileStore(b); state.disk = b; state.home = '/Users/b/Documents/StruKture'; state.library = [];
    await b.mkdir('/Users/b/Documents/StruKture/Projects'); await b.mkdir('/Users/b/Documents/StruKture/Songs');
    state.pick = '/usb/Northline Tour.strukpkg';
    await openPackageImport();
    expect(usePackage.getState()).toMatchObject({ open: 'import', phase: 'review' });
    expect(usePackage.getState().importPlan!.songs).toEqual([{ id: 'song_c', title: 'STRATA', dir: '/Users/b/Documents/StruKture/Songs/STRATA', audioPath: '/Users/b/Documents/StruKture/Songs/STRATA/Source/STRATA.wav', reused: false }]);
    await runPackageImport();
    expect(usePackage.getState().error).toBe('');
    expect(usePackage.getState().phase).toBe('done');
    // nothing of an import happens out of sight: every step from the chosen file to the opened project is done, with what it found [0.22.6]
    const steps = usePackage.getState().steps;
    expect(steps.map((x) => [x.key, x.state])).toEqual([['pick', 'done'], ['read', 'done'], ['library', 'done'], ['copy', 'done'], ['project', 'done'], ['records', 'done'], ['index', 'done'], ['open', 'done']]);
    expect(steps.find((x) => x.key === 'pick')!.detail).toBe('/usb/Northline Tour.strukpkg');
    expect(steps.find((x) => x.key === 'read')!.detail).toMatch(/^\d+ files · .* · made by StruKture /);
    expect(steps.find((x) => x.key === 'library')!.detail).toMatch(/0 songs here · 1 new, 0 already here · \d+ files to copy/);
    expect(steps.find((x) => x.key === 'copy')!.detail).toMatch(/^\d+ files · /);
    expect(usePackage.getState().progress).toBe(1);
    const report = packageReport();
    expect(report).toMatch(/^StruKture .*\npackage import · phase done\nfile: \/usb\/Northline Tour\.strukpkg\npackage: Northline Tour · made by StruKture /);
    expect(report.split('\n').filter((l) => l.startsWith('[done]'))).toHaveLength(8);
    expect(report).toMatch(/result: \/Users\/b\/Documents\/StruKture\/Projects\/Northline Tour\/Northline Tour\.struk/);
    expect(state.opened).toEqual(['/Users/b/Documents/StruKture/Projects/Northline Tour/Northline Tour.struk']);
    const opened = JSON.parse(await b.readText(state.opened[0])) as ProjectFile;
    expect(opened.strukture.songs[0].audio.path).toBe('/Users/b/Documents/StruKture/Songs/STRATA/Source/STRATA.wav');
    expect(opened.setlist[0].audioSourcePath).toBe(opened.strukture.songs[0].audio.path);
    expect(JSON.stringify(opened)).not.toMatch(/pkg:|\/media\/show|\/home\/a/);
    expect(await b.readText(opened.strukture.songs[0].audio.path)).toBe('RIFF-strata-audio');
    // the song's own record arrived with its work, and now names THIS machine's audio and stems — in the shape the app itself writes
    const B_SONG = '/Users/b/Documents/StruKture/Songs/STRATA';
    const rec = JSON.parse(await b.readText(`${B_SONG}/song.json`)) as { notes: string[]; audio: { path: string }; stems: unknown };
    expect([rec.notes, rec.audio.path]).toEqual([['the work'], `${B_SONG}/Source/STRATA.wav`]);
    expect(rec.stems).toEqual(stemsAt(B_SONG));
    expect(opened.strukture.songs[0].stems).toEqual(stemsAt(B_SONG));                                  // the project too
    expect([await b.readText(`${B_SONG}/Stems/${DEEP}/drums.wav`), await b.readText(`${B_SONG}/Stems/${DEEP}/bass.wav`)]).toEqual(['drums', 'bass!']);
    expect((await b.stat(`${B_SONG}/Stems/stem_separation_old`).catch(() => ({ exists: false }))).exists).toBe(false);
    expect(await b.readText('/Users/b/Documents/StruKture/Songs/STRATA/analysis.json')).toBe('{"an":1}');

    // ---- imported again on B: the song is in the library now → nothing of it is copied, the project gets a name of its own
    state.library = [{ record: { fingerprint: { sha256: SHA }, audio: { path: '/Users/b/Documents/StruKture/Songs/STRATA/Source/STRATA.wav', name: 'STRATA.wav' } }, dir: '/Users/b/Documents/StruKture/Songs/STRATA', recordPath: '' }];
    await openPackageImport();
    const again = usePackage.getState().importPlan!;
    expect([again.name, again.songs[0].reused, again.mapping.map((m) => m.name)]).toEqual(['Northline Tour (2)', true, ['project.json']]);

    // ---- a song.json on B that cannot be read: the library step names it before anything is copied (a song whose record it is would get a second folder)
    state.unreadable = [{ recordPath: '/Users/b/Documents/StruKture/Songs/Other/song.json', reason: 'locked by another program (a sync or a virus scan)' }];
    try {
      await openPackageImport();
      expect(usePackage.getState().steps.find((x) => x.key === 'library')!.detail).toMatch(/a song\.json here cannot be read \(\/Users\/b\/Documents\/StruKture\/Songs\/Other\/song\.json: locked by another program/);
    } finally { state.unreadable = []; }
  });

  it('a song whose own file is gone travels as the song library\'s copy of it, and is known as here by that copy [0.66.1]', async () => {
    const a = new MemoryFileStore();
    setFileStore(a); state.disk = a; state.home = '/home/a/StruKture';
    const dir = '/home/a/StruKture/Songs/STRATA';
    await a.writeText(`${dir}/song.json`, '{}');
    await a.writeText(`${dir}/Source/STRATA (Master).wav`, 'RIFF-strata-audio');
    state.library = [{ record: { fingerprint: { sha256: SHA }, audio: { path: '/media/show/STRATA (Master).wav', name: 'STRATA (Master).wav' }, audioCopy: { file: 'Source/STRATA (Master).wav', sha256: SHA } }, dir, recordPath: `${dir}/song.json` }];
    state.project = project('/media/show/STRATA (Master).wav', dir);
    useApp.setState({ songs: [{ id: 'song_c', name: 'STRATA', source: '/media/show/STRATA (Master).wav', fingerprint: { sha256: SHA, size: 17, durationSec: 119 } }] as never });
    await openPackageExport();
    expect(usePackage.getState().plan!.problems).toEqual([]);
    expect(usePackage.getState().plan!.entries.filter((e) => e.name.includes('/Source/'))).toEqual([{ name: 'Songs/STRATA_cccccccc/Source/STRATA (Master).wav', src: `${dir}/Source/STRATA (Master).wav` }]);
    state.pick = '/usb/Northline Tour';
    await runPackageExport();
    // imported where the song is, its own file still gone: no second folder of the same audio
    state.pick = '/usb/Northline Tour.strukpkg';
    await openPackageImport();
    expect(usePackage.getState().importPlan!.songs).toEqual([{ id: 'song_c', title: 'STRATA', dir, audioPath: `${dir}/Source/STRATA (Master).wav`, reused: true }]);
  });

  it('says what stops it: a song whose audio is gone, and a file that is not a package', async () => {
    const a = new MemoryFileStore();
    setFileStore(a); state.disk = a; state.library = [];
    state.project = project('/gone/STRATA.wav');
    useApp.setState({ songs: [{ id: 'song_c', name: 'STRATA', source: '/gone/STRATA.wav' }] as never });
    await openPackageExport();
    expect(usePackage.getState().plan!.problems).toEqual([expect.stringMatching(/STRATA: its audio file is not there/)]);
    await runPackageExport();
    expect(state.calls).not.toContain('packageCreateStart');                                              // nothing is written while a problem stands
    state.pick = '/usb/holiday.zip';
    await openPackageImport();
    expect(usePackage.getState()).toMatchObject({ phase: 'error', error: 'not a package' });
    // … and WHERE it stopped: the step is marked, the later ones never started, the report says it
    expect(usePackage.getState().steps.map((x) => x.state)).toEqual(['done', 'failed', 'waiting', 'waiting', 'waiting', 'waiting', 'waiting', 'waiting']);
    expect(packageReport()).toMatch(/\[FAILED\]\s+read the package ·\s\d+ ms · not a package\n[\s\S]*error: not a package/);
  });

  it('never just sits there: a host that does not answer is an error that names the call; a project that will not open says the import itself is complete', async () => {
    const b = new MemoryFileStore();
    setFileStore(b); state.disk = b; state.home = '/Users/b/Documents/StruKture'; state.library = [];
    state.packages.set('/usb/Show.strukpkg', new Map([['package.json', '{}']]));
    state.pick = '/usb/Show.strukpkg';
    setPackageHost({ isNative: () => true, patience: 0.05, invoke: (async (name: string, args: unknown[] = []) => (name === 'packageList' ? new Promise(() => undefined) : answer(name, args))) as never });
    await openPackageImport();
    expect(usePackage.getState().phase).toBe('error');
    expect(usePackage.getState().error).toMatch(/did not answer “packageList” within 0\.05 s/);
    expect(usePackage.getState().steps.find((x) => x.key === 'read')).toMatchObject({ state: 'failed' });
  });

  it('asks once about the open show\'s unsaved changes: the open at the end is told the answer [0.64.0]', async () => {
    const b = new MemoryFileStore();
    setFileStore(b); state.disk = b; state.home = '/Users/b/Documents/StruKture'; state.library = [];
    state.asked.length = 0;
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const manifest = { schema: 'strukture-package/1', name: 'Low Tide', createdAt: '', appVersion: 'dev', project: 'project.json', options: { analysis: false, stems: false }, songs: [], totalBytes: 0 };
    const { PACKAGE_MANIFEST, PACKAGE_PROJECT, PACKAGE_SCHEMA } = await import('./projectPackage');
    const show = project('');
    show.strukture.songs = [];
    state.packages.set('/usb/Show.strukpkg', new Map([[PACKAGE_MANIFEST, JSON.stringify({ ...manifest, schema: PACKAGE_SCHEMA, project: PACKAGE_PROJECT })], [PACKAGE_PROJECT, JSON.stringify(show)]]));
    try {
      for (const dirty of [true, false]) {
        useProject.setState({ dirty });
        await openPackageImport('/usb/Show.strukpkg');
        await runPackageImport();
        expect(usePackage.getState().error).toBe('');
      }
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(state.asked).toEqual([true, false]);
    } finally { confirm.mockRestore(); useProject.setState({ dirty: false }); }
  });
});
