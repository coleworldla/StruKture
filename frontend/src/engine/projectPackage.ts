/**
 * Project packages — a whole show in one file (`<Show>.strukpkg`) that another computer imports.
 *
 * A project is a `.struk` that POINTS at its songs: the audio stays wherever it was picked, each song's work and
 * caches live in this machine's song library (`<home>/Songs/<title>/`). Copying the project folder therefore moves
 * nothing but pointers. A package carries the project and, per song, the original audio and the song folder's
 * files that cannot be made again (song.json, lyrics, captured performance data) — plus, by choice, the analysis
 * (small, saves the long ANALYZING pass) and the stems (large). Caches that rebuild in seconds stay home.
 *
 * This module is the PLAN, pure: which file goes under which name (`planPackage`), and where each entry lands on
 * the importing machine (`planImport`), with every path of the project rewritten both ways. The bytes are the
 * host's (ProjectPackageService: zip / unzip as jobs). Inside a package a path is `pkg:<entry name>`.
 *
 *   package.json                          the manifest (schema strukture.package.v1)
 *   project.json                          the project, its paths as pkg: references
 *   Songs/<folder>/Source/<audio file>
 *   Songs/<folder>/song.json · Lyrics/lyrics.json · AudioSlice/capture.json · analysis.json · spectro.bin
 *   Songs/<folder>/Stems/<job>/<model>/<job>_<channel>/<stem>.wav     the stems the PROJECT points at, as they lie under Stems/
 *
 * Import merges into the other machine's library BY THE AUDIO'S FINGERPRINT: a song it already has keeps its
 * folder, its audio and its own song.json — nothing of it is copied or overwritten, the project simply points at
 * it. Nothing is ever overwritten anywhere; a project of the same name becomes "Name (2)".
 */
import { basename, join, safeFileName } from '@/persist/paths';
import type { ProjectFile } from './project';

export const PACKAGE_SCHEMA = 'strukture.package.v1';
export const PACKAGE_EXT = '.strukpkg';
export const PACKAGE_MANIFEST = 'package.json';
export const PACKAGE_PROJECT = 'project.json';
export const PKG = 'pkg:';

export interface PackageOptions { analysis: boolean; stems: boolean }

/** What the exporter knows about one song of the set list. */
export interface PackSong {
  id: string;
  title: string;
  sha256: string | null;
  /** the audio file as the project has it; '' or missing → the package cannot be made */
  audioPath: string;
  audioExists: boolean;
  audioSize: number;
  /** the song's folder in this machine's library, and the files in it (paths relative to the folder, '/' separated, with sizes) */
  dir: string | null;
  files: { rel: string; size: number }[];
  /** the stem files the project points at for this song, looked at on disk — wherever they are, however deep [0.22.5] */
  stems?: { stem: string; path: string; size: number; exists: boolean }[];
}

export interface PackageEntry { name: string; src?: string; text?: string }
export interface ManifestSong { id: string; title: string; sha256: string | null; folder: string; audio: string; audioSize: number; files: string[] }
export interface PackageManifest {
  schema: typeof PACKAGE_SCHEMA;
  name: string;
  createdAt: string;
  appVersion: string;
  project: string;
  options: PackageOptions;
  songs: ManifestSong[];
  totalBytes: number;
}
export interface PackagePlan {
  manifest: PackageManifest; entries: PackageEntry[]; problems: string[]; totalBytes: number;
  /** what each choice adds to this plan (0 when it is off) */
  bytes: { analysis: number; stems: number };
  /** songs whose stems travel, and songs whose project points at stems that are not on disk (they go without) */
  stemSongs: number;
  stemsMissing: string[];
}

/**
 * Files of a song folder that travel. Caches (`cache/`), exports (`Midi/`), backups and staged files never do.
 * Stems are NOT taken from the folder: a song folder keeps every separation ever run (three or four jobs on a real
 * show, 12 GB in all) and a separation lies four folders deep — the ones that travel are the files the project
 * points at (`PackSong.stems`), nothing else.
 */
export function travels(rel: string, o: PackageOptions): boolean {
  const r = rel.replace(/\\/g, '/');
  if (/(^|\/)\.|\.bak$|\.tmp(-|$)/i.test(r)) return false;
  if (r === 'song.json' || r === 'Lyrics/lyrics.json' || r === 'AudioSlice/capture.json') return true;
  if (r === 'analysis.json' || r === 'spectro.bin') return o.analysis;
  return false;
}

/**
 * Where a stem file goes under its song's `Stems/` in a package, and so on the other machine: what follows the
 * last `Stems` folder of its path, as it is (`<job>/<model>/<job>_<channel>/bass.wav`); a stem kept anywhere else goes
 * under its job's name.
 */
export function stemTail(path: string, jobId?: string): string {
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean);
  const at = parts.map((p) => p.toLowerCase()).lastIndexOf('stems');
  const tail = at >= 0 && at < parts.length - 1 ? parts.slice(at + 1) : [jobId || 'stems', parts[parts.length - 1] ?? 'stem.wav'];
  return tail.map((p) => entryPart(p, 'file')).join('/');
}

/** A name a package entry may carry (the host checks the same): one path part, nothing Windows refuses. */
export function entryPart(name: string, fallback: string): string {
  const cleaned = safeFileName(name, fallback).replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').replace(/^[ .]+|[ .]+$/g, '');
  return (cleaned || fallback).slice(0, 80);
}

const pkgRef = (name: string) => `${PKG}${name}`;
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/**
 * The entries of a package and its manifest. `problems` names what stops it (a song without audio); a plan with
 * problems is not written.
 */
export function planPackage(file: ProjectFile, songs: readonly PackSong[], o: PackageOptions, meta: { appVersion: string; now: Date }): PackagePlan {
  const problems: string[] = [];
  const entries: PackageEntry[] = [];
  const manifestSongs: ManifestSong[] = [];
  const taken = new Set<string>();
  const project = clone(file);
  let total = 0, analysisBytes = 0, stemsBytes = 0, stemSongs = 0;
  const stemsMissing: string[] = [];
  const names = new Set<string>();
  for (const s of songs) {
    if (!s.audioPath || !s.audioExists) { problems.push(`${s.title}: its audio file is not there (${s.audioPath || 'no path'}) — relink it first`); continue; }
    let folder = entryPart(s.title, 'Song');
    const tag = (s.sha256 ?? s.id).replace(/^song_/, '').slice(0, 8);
    folder = `${folder}_${tag}`;
    while (taken.has(folder.toLowerCase())) folder += '_';
    taken.add(folder.toLowerCase());
    const base = `Songs/${folder}`;
    const audio = `${base}/Source/${entryPart(basename(s.audioPath), 'audio.wav')}`;
    entries.push({ name: audio, src: s.audioPath });
    total += s.audioSize;
    const carried: string[] = [];
    for (const f of s.dir ? s.files : []) {
      if (!travels(f.rel, o)) continue;
      const rel = f.rel.replace(/\\/g, '/');
      const name = `${base}/${rel.split('/').map((p) => entryPart(p, 'file')).join('/')}`;
      entries.push({ name, src: join(s.dir!, rel) });
      carried.push(name);
      names.add(name.toLowerCase());
      total += f.size;
      if (rel === 'analysis.json' || rel === 'spectro.bin') analysisBytes += f.size;
    }
    manifestSongs.push({ id: s.id, title: s.title, sha256: s.sha256, folder, audio, audioSize: s.audioSize, files: carried });
    // the project's pointers at this song, as package references
    for (const ps of project.strukture.songs) {
      if (ps.id !== s.id) continue;
      ps.audio.path = pkgRef(audio);
      if (ps.stems) {
        // the stems that travel are the files THIS PROJECT points at — all of them or none: a song with half its stems is a song without
        const files: Record<string, { path: string }> = {};
        const add: { name: string; src: string; size: number }[] = [];
        const pointed = Object.entries(ps.stems.files ?? {});
        let all = pointed.length > 0;
        for (const [stem, f] of pointed) {
          const on = (s.stems ?? []).find((x) => x.stem === stem && normPath(x.path) === normPath(f.path));
          const name = `${base}/Stems/${stemTail(f.path, ps.stems.jobId)}`;
          if (!on?.exists || names.has(name.toLowerCase()) || add.some((x) => x.name.toLowerCase() === name.toLowerCase())) { all = false; continue; }
          files[stem] = { ...f, path: pkgRef(name) };
          add.push({ name, src: f.path, size: on.size });
        }
        if (pointed.length && !all) stemsMissing.push(s.title);
        // stems that stay home are not pointed at: the other machine would show stems it cannot play
        if (o.stems && all) {
          for (const x of add) { entries.push({ name: x.name, src: x.src }); carried.push(x.name); names.add(x.name.toLowerCase()); total += x.size; stemsBytes += x.size; }
          stemSongs++;
          const first = add[0].name.slice(`${base}/Stems/`.length).split('/');
          // as the app keeps them: `trackDir` is the SONG's folder, `dir` the separation's own (Stems/<job>)
          ps.stems = { ...ps.stems, dir: pkgRef(first.length > 1 ? `${base}/Stems/${first[0]}` : `${base}/Stems`), trackDir: pkgRef(base), files } as typeof ps.stems;
        } else delete ps.stems;
      }
    }
    for (const row of project.setlist ?? []) if ((row as { id?: string }).id === s.id) row.audioSourcePath = pkgRef(audio);
  }
  const manifest: PackageManifest = { schema: PACKAGE_SCHEMA, name: project.name || project.strukture.name || 'Show', createdAt: meta.now.toISOString(), appVersion: meta.appVersion, project: PACKAGE_PROJECT, options: o, songs: manifestSongs, totalBytes: total };
  const projectText = JSON.stringify(project);
  entries.unshift({ name: PACKAGE_MANIFEST, text: JSON.stringify(manifest, null, 1) }, { name: PACKAGE_PROJECT, text: projectText });
  return { manifest, entries, problems, totalBytes: total + projectText.length, bytes: { analysis: analysisBytes, stems: stemsBytes }, stemSongs, stemsMissing };
}

const normPath = (p: string) => p.replace(/\\/g, '/').toLowerCase();

// ---------- import ----------

export interface LibrarySong { sha256: string; dir: string; audioPath: string; audioExists: boolean }
export interface ImportSongTarget { id: string; title: string; dir: string; audioPath: string; reused: boolean }
export interface ImportPlan {
  name: string;
  projectDir: string;
  projectPath: string;
  /** where the package's project.json is put to be read (beside the new project — it stays as the record of the import) */
  stagedProject: string;
  mapping: { name: string; dst: string }[];
  songs: ImportSongTarget[];
  /** song.json files that arrive new and whose own audio path has to be pointed at this machine */
  newRecords: { path: string; audioPath: string }[];
  problems: string[];
}

/** Reads a manifest; throws with a sentence for the user when it is not one this build understands. */
export function parseManifest(text: string): PackageManifest {
  let m: PackageManifest;
  try { m = JSON.parse(text) as PackageManifest; } catch { throw new Error('This file is not a StruKture package (its manifest cannot be read).'); }
  if (!m || m.schema !== PACKAGE_SCHEMA) throw new Error(`This package was made by another version of StruKture (${String((m as { schema?: string })?.schema ?? 'no schema')}); this one reads ${PACKAGE_SCHEMA}.`);
  if (!Array.isArray(m.songs) || typeof m.project !== 'string' || typeof m.name !== 'string') throw new Error('This package\'s manifest is incomplete.');
  return m;
}

/**
 * Where everything lands. `listing` is what the package really holds (the host's list): an entry the manifest names
 * that is not there, or is not a safe name, is a problem — the archive's own names never choose a location.
 */
export function planImport(manifest: PackageManifest, listing: readonly { name: string; size: number; safe: boolean }[], env: { home: string; projectNames: readonly string[]; songFolders: readonly string[]; library: readonly LibrarySong[] }): ImportPlan {
  const problems: string[] = [];
  const have = new Map(listing.map((e) => [e.name, e]));
  const need = (name: string) => {
    const e = have.get(name);
    const safe = !!e && e.safe && !name.split('/').some((part) => part === '' || part === '.' || part === '..');
    if (!e) problems.push(`the package has no ${name}`); else if (!safe) problems.push(`${name} is not a name a package may carry`);
    return safe;
  };
  const names = new Set(env.projectNames.map((n) => n.toLowerCase()));
  let name = entryPart(manifest.name, 'Imported show');
  for (let i = 2; names.has(name.toLowerCase()); i++) name = `${entryPart(manifest.name, 'Imported show')} (${i})`;
  const projectDir = join(env.home, 'Projects', name);
  const stagedProject = join(projectDir, `${name}.package-project.json`);
  const mapping: { name: string; dst: string }[] = [];
  if (need(manifest.project)) mapping.push({ name: manifest.project, dst: stagedProject });
  const folders = new Set(env.songFolders.map((f) => f.toLowerCase()));
  const songs: ImportSongTarget[] = [];
  const newRecords: { path: string; audioPath: string }[] = [];
  for (const s of manifest.songs) {
    const known = s.sha256 ? env.library.find((l) => l.sha256 === s.sha256 && l.audioExists) : undefined;
    if (known) { songs.push({ id: s.id, title: s.title, dir: known.dir, audioPath: known.audioPath, reused: true }); continue; }
    let folder = entryPart(s.title, 'Song');
    for (let i = 2; folders.has(folder.toLowerCase()); i++) folder = `${entryPart(s.title, 'Song')} (${i})`;
    folders.add(folder.toLowerCase());
    const dir = join(env.home, 'Songs', folder);
    const prefix = `Songs/${s.folder}/`;
    if (!s.audio.startsWith(prefix)) { problems.push(`${s.title}: its audio is not inside its own folder of the package`); continue; }
    const audioPath = join(dir, ...s.audio.slice(prefix.length).split('/'));
    if (need(s.audio)) mapping.push({ name: s.audio, dst: audioPath });
    for (const f of s.files) {
      if (!f.startsWith(prefix)) { problems.push(`${s.title}: ${f} is not inside its own folder of the package`); continue; }
      if (!need(f)) continue;
      const dst = join(dir, ...f.slice(prefix.length).split('/'));
      mapping.push({ name: f, dst });
      if (f === `${prefix}song.json`) newRecords.push({ path: dst, audioPath });
    }
    songs.push({ id: s.id, title: s.title, dir, audioPath, reused: false });
  }
  return { name, projectDir, projectPath: join(projectDir, `${name}.struk`), stagedProject, mapping, songs, newRecords, problems };
}

/** The package's project with every `pkg:` reference turned into this machine's path. A song the library already had points at its audio there. */
export function rewriteProject(portable: ProjectFile, manifest: PackageManifest, plan: ImportPlan): ProjectFile {
  const project = clone(portable);
  const target = new Map(plan.songs.map((s) => [s.id, s]));
  const folderOf = new Map(manifest.songs.map((s) => [s.id, s.folder]));
  const local = (ref: string, id: string): string | null => {
    const t = target.get(id), folder = folderOf.get(id);
    if (!t || !folder || !ref.startsWith(`${PKG}Songs/${folder}/`)) return null;
    return join(t.dir, ...ref.slice(`${PKG}Songs/${folder}/`.length).split('/'));
  };
  project.name = plan.name;
  if (project.strukture) project.strukture.name = plan.name;
  for (const ps of project.strukture.songs) {
    const t = target.get(ps.id);
    if (!t) continue;
    ps.audio.path = t.audioPath;
    if (ps.stems) {
      // stems travel with a NEW song only; a song this machine already had keeps whatever it has (the project does not point at files that did not arrive)
      const files: Record<string, { path: string }> = {};
      for (const [stem, f] of Object.entries(ps.stems.files ?? {})) { const p = f.path.startsWith(PKG) && !t.reused ? local(f.path, ps.id) : null; if (p) files[stem] = { ...f, path: p }; }
      // as the app keeps them: `trackDir` is the song's folder, `dir` the separation's own folder under Stems/
      if (Object.keys(files).length) ps.stems = { ...ps.stems, dir: (ps.stems.dir?.startsWith(PKG) ? local(ps.stems.dir, ps.id) : null) ?? join(t.dir, 'Stems'), trackDir: t.dir, files } as typeof ps.stems;
      else delete ps.stems;
    }
  }
  for (const row of project.setlist ?? []) { const t = target.get((row as { id?: string }).id ?? ''); if (t) row.audioSourcePath = t.audioPath; }
  return project;
}

/** "1.2 GB" */
export function fmtBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(0)} MB`;
  return n > 0 ? `${Math.max(1, Math.round(n / 1024))} KB` : '0 KB';
}
