import { describe, expect, it } from 'vitest';
import { entryPart, fmtBytes, PACKAGE_MANIFEST, PACKAGE_PROJECT, PACKAGE_SCHEMA, parseManifest, planImport, planPackage, rewriteProject, stemTail, travels, type PackSong } from './projectPackage';
import type { ProjectFile } from './project';

const SHA_A = 'a'.repeat(64), SHA_B = 'b'.repeat(64);
const LIB = 'C:\\Users\\a\\Documents\\StruKture\\Songs';
// stems as a real separation leaves them (measured on a show's library, not assumed): Stems/<job>/<model>/<job>_<channel>/<stem>.wav,
// `dir` the separation's own folder, `trackDir` the SONG's folder
const JOB = 'stem_separation_89b4e182bbe44d09b64f', DEEP = `${JOB}/htdemucs/${JOB}_right`;
const stemPath = (dir: string, stem: string) => `${dir}\\Stems\\${JOB}\\htdemucs\\${JOB}_right\\${stem}.wav`;
const stems = (dir: string) => ({ jobId: JOB, dir: `${dir}\\Stems\\${JOB}`, trackDir: dir, backend: 'Demucs', model: 'htdemucs', channel: 'right', files: { drums: { path: stemPath(dir, 'drums') }, vocals: { path: stemPath(dir, 'vocals') } } });
const project = (): ProjectFile => ({
  version: 1, name: 'Northline Tour', smpteRate: '30',
  setlist: [{ id: 'song_a', title: 'FATHOM_TC_01450000', startSec: 0, durationSec: 200, tcOffsetSec: 0, audioSourcePath: 'D:\\Show audio\\FATHOM_TC_01450000.wav' }, { id: 'song_b', title: 'GO', startSec: 0, durationSec: 180, tcOffsetSec: 0, audioSourcePath: 'D:\\Show audio\\GO.wav' }],
  cues: [], mappings: [],
  strukture: {
    schema: 4, savedAt: '', name: 'Northline Tour', activeSongId: 'song_a',
    songs: [
      { id: 'song_a', title: 'FATHOM_TC_01450000', audio: { path: 'D:\\Show audio\\FATHOM_TC_01450000.wav', durationSec: 200 }, tcOffset: '01:45:00:00', bpm: 140, stems: stems(`${LIB}\\FATHOM`) },
      { id: 'song_b', title: 'GO', audio: { path: 'D:\\Show audio\\GO.wav', durationSec: 180 }, tcOffset: '06:00:00:00', bpm: 120 },
    ],
  },
} as unknown as ProjectFile);
const songs = (): PackSong[] => [
  { id: 'song_a', title: 'FATHOM_TC_01450000', sha256: SHA_A, audioPath: 'D:\\Show audio\\FATHOM_TC_01450000.wav', audioExists: true, audioSize: 50_000_000, dir: `${LIB}\\FATHOM`,
    files: [{ rel: 'song.json', size: 9000 }, { rel: 'analysis.json', size: 1_000_000 }, { rel: 'spectro.bin', size: 3_700_000 }, { rel: 'Lyrics/lyrics.json', size: 4000 }, { rel: 'AudioSlice/capture.json', size: 500 },
      { rel: 'cache/music-left-16.wav', size: 23_000_000 }, { rel: 'Midi/FATHOM.mid', size: 900 }, { rel: 'song.json.bak', size: 9000 }],
    stems: [{ stem: 'drums', path: stemPath(`${LIB}\\FATHOM`, 'drums'), size: 40_000_000, exists: true }, { stem: 'vocals', path: stemPath(`${LIB}\\FATHOM`, 'vocals'), size: 41_000_000, exists: true }] },
  { id: 'song_b', title: 'GO', sha256: SHA_B, audioPath: 'D:\\Show audio\\GO.wav', audioExists: true, audioSize: 45_000_000, dir: null, files: [] },
];
const meta = { appVersion: '0.22.0', now: new Date('2026-09-20T12:00:00Z') };

describe('what a package carries', () => {
  it('takes the work and leaves the caches: song.json, lyrics and captures always, analysis and stems by choice, never cache / Midi / backups', () => {
    const lean = { analysis: false, stems: false }, full = { analysis: true, stems: true };
    for (const f of ['song.json', 'Lyrics/lyrics.json', 'AudioSlice/capture.json']) expect([travels(f, lean), travels(f, full)]).toEqual([true, true]);
    for (const f of ['analysis.json', 'spectro.bin']) expect([travels(f, lean), travels(f, { analysis: true, stems: false })]).toEqual([false, true]);
    // stems never travel because a folder holds them (a song folder keeps every separation ever run): they travel because the project points at them
    expect([travels(`Stems/${DEEP}/drums.wav`, full), travels('Stems/job1/drums.wav', full)]).toEqual([false, false]);
    for (const f of ['cache/music-left-16.wav', 'cache/tc-right-16.wav', 'Midi/x.mid', 'song.json.bak', '.song.json.tmp-1', 'Stems/job1/notes.txt', 'random.txt']) expect(travels(f, full)).toBe(false);
  });

  it('plans the entries: the manifest and the project first, each song under its own folder, the project pointing INTO the package', () => {
    const plan = planPackage(project(), songs(), { analysis: true, stems: false }, meta);
    expect(plan.problems).toEqual([]);
    expect(plan.entries.map((e) => e.name)).toEqual([
      PACKAGE_MANIFEST, PACKAGE_PROJECT,
      'Songs/FATHOM_TC_01450000_aaaaaaaa/Source/FATHOM_TC_01450000.wav', 'Songs/FATHOM_TC_01450000_aaaaaaaa/song.json', 'Songs/FATHOM_TC_01450000_aaaaaaaa/analysis.json',
      'Songs/FATHOM_TC_01450000_aaaaaaaa/spectro.bin', 'Songs/FATHOM_TC_01450000_aaaaaaaa/Lyrics/lyrics.json', 'Songs/FATHOM_TC_01450000_aaaaaaaa/AudioSlice/capture.json',
      'Songs/GO_bbbbbbbb/Source/GO.wav',
    ]);
    expect(plan.entries[2].src).toBe('D:\\Show audio\\FATHOM_TC_01450000.wav');                          // the audio from wherever it lives
    expect(plan.manifest).toMatchObject({ schema: PACKAGE_SCHEMA, name: 'Northline Tour', appVersion: '0.22.0', project: PACKAGE_PROJECT, options: { analysis: true, stems: false } });
    expect(plan.manifest.songs.map((s) => [s.id, s.sha256, s.folder, s.files.length])).toEqual([['song_a', SHA_A, 'FATHOM_TC_01450000_aaaaaaaa', 5], ['song_b', SHA_B, 'GO_bbbbbbbb', 0]]);
    const inside = JSON.parse(plan.entries[1].text!) as ProjectFile;
    expect(inside.strukture.songs.map((s) => s.audio.path)).toEqual(['pkg:Songs/FATHOM_TC_01450000_aaaaaaaa/Source/FATHOM_TC_01450000.wav', 'pkg:Songs/GO_bbbbbbbb/Source/GO.wav']);
    expect(inside.setlist.map((r) => r.audioSourcePath)).toEqual(inside.strukture.songs.map((s) => s.audio.path));
    expect(inside.strukture.songs[0].stems).toBeUndefined();                                             // stems stay home: the other machine is not shown stems it cannot play
    expect(JSON.stringify(inside)).not.toMatch(/D:\\\\Show audio|Users\\\\a/);                            // no path of this machine travels in the project's song pointers
    expect(plan.totalBytes).toBeGreaterThan(50_000_000 + 45_000_000);
    // the source project object is not touched
    expect(project().strukture.songs[0].audio.path).toBe('D:\\Show audio\\FATHOM_TC_01450000.wav');
  });

  it('with stems: the files the PROJECT points at travel — four folders deep, as a real separation leaves them — and the project points at them inside the package [0.22.5]', () => {
    // what 0.22.0 got wrong: it looked for Stems/<job>/<stem>.wav in a folder listing three levels deep, found nothing on a real show and said “no song has stems”
    const plan = planPackage(project(), songs(), { analysis: false, stems: true }, meta);
    const base = 'Songs/FATHOM_TC_01450000_aaaaaaaa';
    expect(plan.entries.filter((e) => e.name.includes('/Stems/')).map((e) => [e.name, e.src])).toEqual([[`${base}/Stems/${DEEP}/drums.wav`, stemPath(`${LIB}\\FATHOM`, 'drums')], [`${base}/Stems/${DEEP}/vocals.wav`, stemPath(`${LIB}\\FATHOM`, 'vocals')]]);
    expect(plan.entries.some((e) => e.name.endsWith('analysis.json'))).toBe(false);
    expect([plan.bytes.stems, plan.stemSongs, plan.stemsMissing, plan.bytes.analysis]).toEqual([81_000_000, 1, [], 0]);
    expect(plan.manifest.songs[0].files.filter((f) => f.includes('/Stems/'))).toHaveLength(2);                 // the manifest names them: the import lands what it names
    const inside = JSON.parse(plan.entries[1].text!) as ProjectFile;
    expect(inside.strukture.songs[0].stems).toMatchObject({ jobId: JOB, dir: `pkg:${base}/Stems/${JOB}`, trackDir: `pkg:${base}`, files: { drums: { path: `pkg:${base}/Stems/${DEEP}/drums.wav` } } });
    // the choice off: the same plan says what the stems WOULD add (the checkbox's figure), and nothing of them travels
    const off = planPackage(project(), songs(), { analysis: true, stems: false }, meta);
    expect([off.bytes.stems, off.stemSongs, off.bytes.analysis, off.entries.some((e) => e.name.includes('/Stems/'))]).toEqual([0, 0, 4_700_000, false]);
  });

  it('stems: only the separation the project uses, from wherever it is; a song with a stem missing goes without and is named', () => {
    // older separations lie in the same Stems folder (three or four per song on a real show): nothing of them is even listed
    const plan = planPackage(project(), songs(), { analysis: false, stems: true }, meta);
    expect(plan.entries.filter((e) => e.name.includes('/Stems/')).every((e) => e.name.includes(JOB))).toBe(true);
    // one stem is gone from the disk: all or none — the song travels without stems, the package is still made, the dialog can say which
    const torn = songs(); torn[0] = { ...torn[0], stems: [torn[0].stems![0], { ...torn[0].stems![1], exists: false, size: 0 }] };
    const lacking = planPackage(project(), torn, { analysis: false, stems: true }, meta);
    expect([lacking.problems, lacking.stemsMissing, lacking.stemSongs, lacking.bytes.stems, lacking.entries.some((e) => e.name.includes('/Stems/'))]).toEqual([[], ['FATHOM_TC_01450000'], 0, 0, false]);
    expect((JSON.parse(lacking.entries[1].text!) as ProjectFile).strukture.songs[0].stems).toBeUndefined();
    // stems the exporter was told nothing about (an older build's PackSong) are stems that are not there
    const blind = songs(); delete blind[0].stems;
    expect(planPackage(project(), blind, { analysis: false, stems: true }, meta).stemsMissing).toEqual(['FATHOM_TC_01450000']);
    // stems kept outside any Stems folder go under their job's name
    expect([stemTail(stemPath('C:\\x', 'bass')), stemTail('D:/renders/bass.wav', 'job9'), stemTail('D:/renders/bass.wav'), stemTail('C:/a/STEMS/j/b.wav')]).toEqual([`${DEEP}/bass.wav`, 'job9/bass.wav', 'stems/bass.wav', 'j/b.wav']);
    const elsewhere = project();
    elsewhere.strukture.songs[0].stems = { ...elsewhere.strukture.songs[0].stems!, files: { drums: { path: 'D:\\renders\\drums.wav' } } } as never;
    const moved = songs(); moved[0] = { ...moved[0], stems: [{ stem: 'drums', path: 'D:\\renders\\drums.wav', size: 5, exists: true }] };
    expect(planPackage(elsewhere, moved, { analysis: false, stems: true }, meta).entries.filter((e) => e.name.includes('/Stems/')).map((e) => [e.name, e.src])).toEqual([[`Songs/FATHOM_TC_01450000_aaaaaaaa/Stems/${JOB}/drums.wav`, 'D:\\renders\\drums.wav']]);
  });

  it('refuses by name: a song whose audio is gone stops the package; two songs of one title get folders of their own; odd names are made safe', () => {
    const gone = songs(); gone[1] = { ...gone[1], audioExists: false };
    expect(planPackage(project(), gone, { analysis: true, stems: false }, meta).problems).toEqual([expect.stringMatching(/^GO: its audio file is not there .*relink it first/)]);
    const twins = songs(); twins[1] = { ...twins[1], title: 'FATHOM_TC_01450000', sha256: SHA_A };
    const folders = planPackage(project(), twins, { analysis: false, stems: false }, meta).manifest.songs.map((s) => s.folder);
    expect(new Set(folders.map((f) => f.toLowerCase())).size).toBe(2);
    expect(entryPart('What? A/B: "show" *', 'x')).not.toMatch(/[\\/:*?"<>|]/);
    expect(entryPart(' .. ', 'Song')).toBe('Song');
    expect([fmtBytes(900), fmtBytes(50_000_000), fmtBytes(3 * 1024 ** 3)]).toEqual(['1 KB', '48 MB', '3.00 GB']);
  });
});

describe('importing on another computer', () => {
  const plan = planPackage(project(), songs(), { analysis: true, stems: true }, meta);
  const manifest = plan.manifest;
  const listing = plan.entries.map((e) => ({ name: e.name, size: 1, safe: true }));
  const HOME = 'E:\\StruKture';

  it('lands every entry in THIS machine\'s home: the project in its own folder, each new song in the library, nothing the archive names chooses a place', () => {
    const p = planImport(manifest, listing, { home: HOME, projectNames: [], songFolders: [], library: [] });
    expect(p.problems).toEqual([]);
    expect([p.name, p.projectPath, p.stagedProject]).toEqual(['Northline Tour', 'E:\\StruKture\\Projects\\Northline Tour\\Northline Tour.struk', 'E:\\StruKture\\Projects\\Northline Tour\\Northline Tour.package-project.json']);
    expect(p.mapping[0]).toEqual({ name: PACKAGE_PROJECT, dst: p.stagedProject });
    expect(p.mapping.find((m) => m.name.endsWith('/Source/GO.wav'))!.dst).toBe('E:\\StruKture\\Songs\\GO\\Source\\GO.wav');
    expect(p.mapping.find((m) => m.name.endsWith(`/Stems/${DEEP}/drums.wav`))!.dst).toBe(stemPath('E:\\StruKture\\Songs\\FATHOM_TC_01450000', 'drums'));
    expect(p.mapping.every((m) => m.dst.startsWith(HOME))).toBe(true);
    expect(p.mapping.some((m) => m.name === PACKAGE_MANIFEST)).toBe(false);
    expect(p.newRecords).toEqual([{ path: 'E:\\StruKture\\Songs\\FATHOM_TC_01450000\\song.json', audioPath: 'E:\\StruKture\\Songs\\FATHOM_TC_01450000\\Source\\FATHOM_TC_01450000.wav' }]);
    expect(p.songs.map((s) => s.reused)).toEqual([false, false]);
  });

  it('merges by the audio\'s fingerprint: a song this machine already has keeps its folder, its audio and its own record — nothing of it is copied', () => {
    const p = planImport(manifest, listing, { home: HOME, projectNames: ['northline tour', 'Other'], songFolders: ['GO'], library: [{ sha256: SHA_A, dir: 'E:\\StruKture\\Songs\\Fathom (mine)', audioPath: 'F:\\audio\\fathom.wav', audioExists: true }] });
    expect(p.name).toBe('Northline Tour (2)');                                                                  // a project of that name is there: never overwritten
    expect(p.songs[0]).toMatchObject({ reused: true, dir: 'E:\\StruKture\\Songs\\Fathom (mine)', audioPath: 'F:\\audio\\fathom.wav' });
    expect(p.mapping.some((m) => m.name.includes('FATHOM_TC_01450000_aaaaaaaa'))).toBe(false);
    expect(p.songs[1].dir).toBe('E:\\StruKture\\Songs\\GO (2)');                                          // a folder of that name belongs to another song
    expect(p.newRecords).toEqual([]);
    // a library record whose audio is gone is not a song this machine "has"
    const stale = planImport(manifest, listing, { home: HOME, projectNames: [], songFolders: [], library: [{ sha256: SHA_A, dir: 'x', audioPath: 'y', audioExists: false }] });
    expect(stale.songs[0].reused).toBe(false);
  });

  it('rewrites the project for this machine: every pkg: reference a real path, a reused song pointing at the audio already here, its stems not claimed', () => {
    const portable = JSON.parse(plan.entries[1].text!) as ProjectFile;
    const fresh = planImport(manifest, listing, { home: HOME, projectNames: [], songFolders: [], library: [] });
    const out = rewriteProject(portable, manifest, fresh);
    expect(out.strukture.songs.map((s) => s.audio.path)).toEqual(['E:\\StruKture\\Songs\\FATHOM_TC_01450000\\Source\\FATHOM_TC_01450000.wav', 'E:\\StruKture\\Songs\\GO\\Source\\GO.wav']);
    expect(out.setlist.map((r) => r.audioSourcePath)).toEqual(out.strukture.songs.map((s) => s.audio.path));
    // the stems as the app itself would have written them on this machine: same shape as the fixture, this machine's folder
    expect(out.strukture.songs[0].stems).toEqual(stems('E:\\StruKture\\Songs\\FATHOM_TC_01450000'));
    expect(JSON.stringify(out)).not.toContain('pkg:');
    const merged = planImport(manifest, listing, { home: HOME, projectNames: ['Northline Tour'], songFolders: [], library: [{ sha256: SHA_A, dir: 'E:\\StruKture\\Songs\\Fathom (mine)', audioPath: 'F:\\audio\\fathom.wav', audioExists: true }] });
    const kept = rewriteProject(portable, manifest, merged);
    expect([kept.name, kept.strukture.name, kept.strukture.songs[0].audio.path, kept.strukture.songs[0].stems]).toEqual(['Northline Tour (2)', 'Northline Tour (2)', 'F:\\audio\\fathom.wav', undefined]);
  });

  it('refuses what is not a package of this kind, an entry that is missing, and a name that tries to leave its folder', () => {
    expect(() => parseManifest('not json')).toThrow(/not a StruKture package/);
    expect(() => parseManifest('{"schema":"strukture.package.v9","songs":[],"project":"p","name":"n"}')).toThrow(/another version.*v9/);
    expect(() => parseManifest(`{"schema":"${PACKAGE_SCHEMA}"}`)).toThrow(/incomplete/);
    expect(parseManifest(JSON.stringify(manifest)).songs).toHaveLength(2);
    const short = planImport(manifest, listing.filter((e) => !e.name.endsWith('GO.wav')), { home: HOME, projectNames: [], songFolders: [], library: [] });
    expect(short.problems).toEqual([expect.stringMatching(/the package has no Songs\/GO_bbbbbbbb\/Source\/GO\.wav/)]);
    const unsafe = planImport(manifest, listing.map((e) => (e.name === PACKAGE_PROJECT ? { ...e, safe: false } : e)), { home: HOME, projectNames: [], songFolders: [], library: [] });
    expect(unsafe.problems[0]).toMatch(/not a name a package may carry/);
    const escaping = { ...manifest, songs: [{ ...manifest.songs[1], audio: 'Songs/other/Source/../../../evil.wav' }] };
    expect(planImport(escaping, listing, { home: HOME, projectNames: [], songFolders: [], library: [] }).problems[0]).toMatch(/not inside its own folder/);
  });
});
