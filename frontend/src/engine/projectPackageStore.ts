/**
 * EXPORT PACKAGE… / IMPORT PACKAGE… — the actions behind the dialog. The plan is projectPackage.ts (pure); this
 * file gathers what the plan needs from the live project, the song library and the disk, hands the bytes to the
 * host's package jobs (zip / unzip, with progress and cancel), and on import writes the rewritten project and
 * opens it. Native only: a browser session has no file paths to package.
 */
import { create } from 'zustand';
import { invoke as bridgeInvoke, isNative as bridgeIsNative } from '@/bridge/juce';
import { fs, join, readJson, writeJson, type FsEntry } from '@/persist/fs';
import { ensureHomeLayout, projectsDir, songsDir } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { log } from '@/log/log';
import { fetchAppInfo, useAppInfo, versionLine } from './appInfo';
import { findBySha, flushSongRecords, libraryIndex, songEntry, unreadableRecords } from './libraryStore';
import { audioPathsOf, copyPathOf, type SongRecord } from './library';
import { openProjectPath, serializeProject, type ProjectFile } from './project';
import { useProject } from './projectStore';
import { fmtBytes, PACKAGE_EXT, PACKAGE_MANIFEST, parseManifest, planImport, planPackage, rewriteProject, stemTail, type ImportPlan, type PackageManifest, type PackageOptions, type PackagePlan, type PackSong } from './projectPackage';

/** The host's package jobs and dialogs. Tests put a stand-in here (a package kept in memory) instead of the JUCE bridge. */
export interface PackageHost { isNative(): boolean; invoke<T = unknown>(name: string, args?: unknown[]): Promise<T>; /** seconds a quick call may take before it counts as unanswered (tests shorten it) */ patience?: number }
let host: PackageHost = { isNative: bridgeIsNative, invoke: bridgeInvoke };
export function setPackageHost(h: PackageHost | null): void { host = h ?? { isNative: bridgeIsNative, invoke: bridgeInvoke }; }
const isNative = () => host.isNative();
const invoke = <T = unknown>(name: string, args: unknown[] = []) => host.invoke<T>(name, args);

export type PackagePhase = 'idle' | 'gathering' | 'ready' | 'writing' | 'reading' | 'review' | 'importing' | 'done' | 'error';
/** One step of an import, as the dialog shows it and the report tells it: what it is, how it went, how long it took. */
export interface PackageStep { key: string; label: string; state: 'waiting' | 'running' | 'done' | 'failed'; startedAt: number; ms: number; detail: string }
export interface PackageUiState {
  open: null | 'export' | 'import';
  phase: PackagePhase;
  options: PackageOptions;
  progress: number;
  message: string;
  error: string;
  /** export: the plan as it stands (sizes, problems); import: the manifest and where things will land */
  plan: PackagePlan | null;
  packagePath: string;
  manifest: PackageManifest | null;
  importPlan: ImportPlan | null;
  result: { path: string; bytes: number; files: number; skipped: number } | null;
  /** import: every step from choosing the file to the opened project — nothing of an import happens out of sight [0.22.6] */
  steps: PackageStep[];
}
const INITIAL: PackageUiState = { open: null, phase: 'idle', options: { analysis: true, stems: false }, progress: 0, message: '', error: '', plan: null, packagePath: '', manifest: null, importPlan: null, result: null, steps: [] };
export const usePackage = create<PackageUiState>(() => ({ ...INITIAL }));
const set = (p: Partial<PackageUiState>) => usePackage.setState(p);

let jobId = '';
let songsCache: PackSong[] = [];
let fileCache: ProjectFile | null = null;
let extraCache = { analysis: 0, stems: 0, stemSongs: 0, stemsMissing: [] as string[] };

interface JobStatus { ok: boolean; state: 'running' | 'done' | 'failed' | 'cancelled'; progress: number; message: string; error: string; files: number; bytes: number; path: string; skipped: string[] }

/** A call the host answers at once (a listing, a status): when no answer comes, that is said — an import never just sits there. */
async function answer<T>(name: string, args: unknown[], wait = 30): Promise<T> {
  const seconds = host.patience ?? wait;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`StruKture's host did not answer “${name}” within ${seconds} s. Close the dialog and try again; if it happens again, COPY REPORT says where it stopped.`)), seconds * 1000); });
  try { return await Promise.race([invoke<T>(name, args), late]); } finally { if (timer) clearTimeout(timer); }
}

async function runJob(command: 'packageCreateStart' | 'packageExtractStart', args: unknown[], onStatus?: (st: JobStatus) => void): Promise<JobStatus> {
  const started = await answer<{ ok: boolean; jobId?: string; error?: string }>(command, args, 60);
  if (!started?.ok || !started.jobId) throw new Error(started?.error || 'The package job did not start.');
  jobId = started.jobId;
  for (;;) {
    await new Promise((r) => setTimeout(r, 250));
    const st = await answer<JobStatus>('packageJobStatus', [jobId], 20);
    if (!st?.ok) throw new Error(st?.error || 'The package job was lost.');
    if (onStatus) onStatus(st); else set({ progress: st.progress, message: st.message });
    if (st.state !== 'running') { jobId = ''; return st; }
  }
}

// ---------- the steps of an import ----------

const IMPORT_STEPS: readonly (readonly [string, string])[] = [['pick', 'choose the package file'], ['read', 'read the package'], ['library', 'look at this computer\'s song library'],
  ['copy', 'copy the files'], ['project', 'write the project'], ['records', 'point the songs at this computer'], ['index', 're-index the song library'], ['open', 'open the project']];
const freshSteps = (): PackageStep[] => IMPORT_STEPS.map(([key, label]) => ({ key, label, state: 'waiting', startedAt: 0, ms: 0, detail: '' }));
const patchStep = (key: string, p: Partial<PackageStep>) => set({ steps: usePackage.getState().steps.map((s) => (s.key === key ? { ...s, ...p } : s)) });
const clock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** Runs one step in the open: running → done with its time, or failed with the reason — in the dialog, in the LOG, in the report. */
async function step<T>(key: string, run: (note: (detail: string) => void) => Promise<T>): Promise<T> {
  const label = IMPORT_STEPS.find((s) => s[0] === key)?.[1] ?? key;
  const t0 = clock();
  patchStep(key, { state: 'running', startedAt: Date.now(), ms: 0, detail: '' });
  try {
    const out = await run((detail) => patchStep(key, { detail }));
    const ms = Math.round(clock() - t0);
    patchStep(key, { state: 'done', ms });
    const detail = usePackage.getState().steps.find((s) => s.key === key)?.detail;
    log('info', 'project', `package import · ${label} · ${ms} ms${detail ? ` · ${detail}` : ''}`);
    return out;
  } catch (e) {
    const message = (e as Error)?.message || String(e);
    patchStep(key, { state: 'failed', ms: Math.round(clock() - t0), detail: message });
    log('warn', 'project', `package import · ${label} · FAILED · ${message}`);
    throw e;
  }
}

/** What happened, as text to paste: the app, the package, every step with its time, the error. */
export function packageReport(): string {
  const st = usePackage.getState();
  const lines = [`${versionLine()} · ${useAppInfo.getState().platform || 'platform unknown'} · ${new Date().toISOString()}`, `package import · phase ${st.phase}`, `file: ${st.packagePath || '(none chosen)'}`];
  if (st.manifest) lines.push(`package: ${st.manifest.name} · made by StruKture ${st.manifest.appVersion} on ${st.manifest.createdAt} · ${st.manifest.songs.length} songs · ${fmtBytes(st.manifest.totalBytes)} · analysis ${st.manifest.options.analysis ? 'yes' : 'no'} · stems ${st.manifest.options.stems ? 'yes' : 'no'}`);
  if (st.importPlan) lines.push(`lands as: ${st.importPlan.projectPath} · ${st.importPlan.songs.filter((s) => !s.reused).length} new songs, ${st.importPlan.songs.filter((s) => s.reused).length} already here · ${st.importPlan.mapping.length} files to copy`);
  for (const s of st.steps) lines.push(`${s.state === 'done' ? '[done]   ' : s.state === 'failed' ? '[FAILED] ' : s.state === 'running' ? '[running]' : '[ -- ]   '} ${s.label}${s.state === 'waiting' ? '' : ` · ${s.state === 'running' ? `${Math.round((Date.now() - s.startedAt) / 1000)} s so far` : `${s.ms} ms`}`}${s.detail ? ` · ${s.detail}` : ''}`);
  if (st.error) lines.push(`error: ${st.error}`);
  if (st.result) lines.push(`result: ${st.result.path} · ${st.result.files} files · ${fmtBytes(st.result.bytes)} · ${st.result.skipped} already there`);
  return lines.join(String.fromCharCode(10));
}

export function cancelPackage(): void { if (jobId) void invoke('packageJobCancel', [jobId]).catch(() => undefined); }
export function closePackage(): void { cancelPackage(); set({ ...INITIAL, options: usePackage.getState().options }); }

/** Every file of a song folder, relative, skipping what never travels so a big cache folder is not even listed. */
async function listSongFolder(dir: string): Promise<{ rel: string; size: number }[]> {
  const out: { rel: string; size: number }[] = [];
  const walk = async (path: string, rel: string, depth: number): Promise<void> => {
    let entries: FsEntry[] = [];
    try { entries = await fs().list(path); } catch { return; }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      // Stems/ is not walked: the stems that travel are the ones the project points at, looked at one by one (gatherStems)
      if (e.isDir) { if (depth < 3 && !/^(cache|Midi|Stems)$/i.test(e.name)) await walk(e.path, r, depth + 1); } else out.push({ rel: r, size: e.size });
    }
  };
  await walk(dir, '', 0);
  return out;
}

/** The stem files the project points at for one song, as they are on disk — wherever they are, however deep. */
async function gatherStems(file: ProjectFile, songId: string): Promise<NonNullable<PackSong['stems']>> {
  const out: NonNullable<PackSong['stems']> = [];
  const files = file.strukture.songs.find((x) => x.id === songId)?.stems?.files ?? {};
  for (const [stem, f] of Object.entries(files)) {
    let stat = { exists: false, isFile: false, size: 0 };
    try { stat = await fs().stat(f.path); } catch { /* counted as missing */ }
    out.push({ stem, path: f.path, size: stat.size, exists: stat.exists && stat.isFile });
  }
  return out;
}

// ---------- export ----------

/** A file's size; null when there is no such file (or it cannot be looked at). */
async function fileSize(path: string): Promise<number | null> {
  try { const st = await fs().stat(path); return st.exists && st.isFile ? st.size : null; } catch { return null; }
}

export async function openPackageExport(): Promise<void> {
  set({ ...INITIAL, options: usePackage.getState().options, open: 'export', phase: 'gathering', message: 'reading the set list' });
  if (!isNative()) { set({ phase: 'error', error: 'Packages are made by the desktop app: a browser session has no files to pack.' }); return; }
  try {
    await fetchAppInfo().catch(() => undefined);                       // the manifest names the version that made it
    await flushSongRecords();                                          // song.json on disk is the work as it is now
    fileCache = serializeProject();                                    // one snapshot: autosave may rewrite the .struk meanwhile
    await libraryIndex(true);
    const songs: PackSong[] = [];
    for (const s of useApp.getState().songs) {
      // a FILLER [0.58.0] has no audio or song folder to pack: it travels in the show file itself
      if (s.filler) continue;
      const sha = s.fingerprint?.sha256 ?? null;
      const entry = songEntry(s.id) ?? (sha ? findBySha(sha) : null);
      // its file, else the song library's copy of the same audio [0.66.1]
      const copy = entry && sha && entry.record.fingerprint?.sha256 === sha ? copyPathOf(entry) : null;
      const size = await fileSize(s.source);
      const copySize = size === null && copy ? await fileSize(copy) : null;
      songs.push({ id: s.id, title: s.name, sha256: sha, audioPath: copySize === null ? s.source : copy!, audioExists: (size ?? copySize) !== null, audioSize: size ?? copySize ?? 0, dir: entry?.dir ?? null, files: entry ? await listSongFolder(entry.dir) : [], stems: await gatherStems(fileCache, s.id) });
    }
    songsCache = songs;
    replan();
  } catch (e) { set({ phase: 'error', error: (e as Error).message }); }
}

function replan(): void {
  if (!fileCache) return;
  const meta = { appVersion: useAppInfo.getState().version || 'dev', now: new Date() };
  const plan = planPackage(fileCache, songsCache, usePackage.getState().options, meta);
  const full = planPackage(fileCache, songsCache, { analysis: true, stems: true }, meta);        // what each choice WOULD add, for the checkboxes
  extraCache = { ...full.bytes, stemSongs: full.stemSongs, stemsMissing: full.stemsMissing };
  set({ plan, phase: 'ready', message: '', error: '' });
}
export function setPackageOption(patch: Partial<PackageOptions>): void { set({ options: { ...usePackage.getState().options, ...patch } }); if (usePackage.getState().phase === 'ready') replan(); }

/** What the stems / the analysis would add, for the checkboxes — and how many songs have stems to send, which have them on paper only. */
export function optionBytes(): { analysis: number; stems: number; stemSongs: number; stemsMissing: string[] } { return extraCache; }

export async function runPackageExport(): Promise<void> {
  const st = usePackage.getState();
  if (!st.plan || st.plan.problems.length) return;
  const home = await ensureHomeLayout();
  const suggested = `${st.plan.manifest.name.replace(/[\\/:*?"<>|]/g, '_')}${PACKAGE_EXT}`;
  let dest = '';
  try { dest = String(await invoke<string>('pickSaveFile', ['Export project package', `*${PACKAGE_EXT}`, home, suggested]) || '').trim(); } catch (e) { set({ phase: 'error', error: (e as Error).message }); return; }
  if (!dest) return;
  if (!dest.toLowerCase().endsWith(PACKAGE_EXT)) dest += PACKAGE_EXT;
  set({ phase: 'writing', progress: 0, message: 'starting', error: '', packagePath: dest });
  try {
    const done = await runJob('packageCreateStart', [dest, st.plan.entries]);
    if (done.state === 'cancelled') { set({ phase: 'ready', message: 'cancelled — nothing was written' }); return; }
    if (done.state !== 'done') throw new Error(done.error || 'The package could not be written.');
    set({ phase: 'done', progress: 1, result: { path: done.path, bytes: done.bytes, files: done.files, skipped: 0 }, message: '' });
    log('info', 'project', `package written · ${done.path} · ${done.files} files · ${fmtBytes(done.bytes)}`);
  } catch (e) { set({ phase: 'error', error: (e as Error).message }); }
}

// ---------- import ----------

/** what the copy has to move, for the bar's "1.2 GB of 2.9 GB" */
let importBytes = 0;

export async function openPackageImport(path?: string): Promise<void> {
  set({ ...INITIAL, options: usePackage.getState().options, open: 'import', phase: 'reading', message: '', steps: freshSteps() });
  if (!isNative()) { set({ phase: 'error', error: 'Packages are imported by the desktop app.' }); return; }
  void fetchAppInfo().catch(() => undefined);                           // the report names the version that did the import
  try {
    const home = await ensureHomeLayout();
    const pkg = await step('pick', async (note) => {
      const picked = path || String(await invoke<string>('pickFile', ['Import project package', `*${PACKAGE_EXT}`, home]) || '').trim();
      note(picked || 'nothing chosen');
      return picked;
    });
    if (!pkg) { set({ ...INITIAL, options: usePackage.getState().options }); return; }
    set({ packagePath: pkg });
    const { manifest, entries } = await step('read', async (note) => {
      const listed = await answer<{ ok: boolean; error?: string; entries: { name: string; size: number; safe: boolean }[] }>('packageList', [pkg]);
      if (!listed?.ok) throw new Error(listed?.error || 'The package could not be read.');
      const text = await answer<{ ok: boolean; error?: string; text: string }>('packageReadText', [pkg, PACKAGE_MANIFEST]);
      if (!text?.ok) throw new Error(text?.error || 'The package has no manifest.');
      const m = parseManifest(text.text);
      note(`${listed.entries.length} files · ${fmtBytes(listed.entries.reduce((n, e) => n + (e.size || 0), 0))} · made by StruKture ${m.appVersion}`);
      return { manifest: m, entries: listed.entries };
    });
    set({ manifest });
    const importPlan = await step('library', async (note) => {
      const names = async (dir: string) => { try { return (await fs().list(dir)).filter((e) => e.isDir).map((e) => e.name); } catch { return []; } };
      const library = [];
      for (const e of await libraryIndex(true)) {
        const sha = e.record.fingerprint?.sha256;
        if (!sha) continue;
        let here: string | null = null;
        for (const p of audioPathsOf(e)) if (here === null && (await fileSize(p)) !== null) here = p;
        library.push({ sha256: sha, dir: e.dir, audioPath: here ?? e.record.audio.path, audioExists: here !== null });
      }
      const plan = planImport(manifest, entries, { home, projectNames: await names(projectsDir(home)), songFolders: await names(songsDir(home)), library });
      // a song.json this computer's library cannot read may be one of the package's songs: it is planned as new, beside it
      const unread = unreadableRecords();
      const unreadNote = unread.length ? ` · ${unread.length === 1 ? 'a song.json here cannot be read' : `${unread.length} song.json files here cannot be read`} (${unread.map((u) => `${u.recordPath}: ${u.reason}`).join('; ')}) — a song whose record it is gets a second folder; cancel and make it readable first` : '';
      note(`${library.length} song${library.length === 1 ? '' : 's'} here · ${plan.songs.filter((x) => !x.reused).length} new, ${plan.songs.filter((x) => x.reused).length} already here · ${plan.mapping.length} files to copy${unreadNote}`);
      if (unread.length) log('warn', 'project', `package import · ${unreadNote.slice(3)}`);
      return plan;
    });
    const sizes = new Map(entries.map((e) => [e.name, e.size || 0]));
    importBytes = importPlan.mapping.reduce((n, m) => n + (sizes.get(m.name) ?? 0), 0);
    set({ importPlan, phase: importPlan.problems.length ? 'error' : 'review', error: importPlan.problems.join(' · '), message: '' });
  } catch (e) { set({ phase: 'error', error: (e as Error).message, message: '' }); }
}

export async function runPackageImport(): Promise<void> {
  const st = usePackage.getState();
  const plan = st.importPlan, manifest = st.manifest;
  if (!plan || !manifest || plan.problems.length) return;
  const asked = useProject.getState().dirty;
  if (asked && !window.confirm('The open project has changes that are not saved. Import the package and open it anyway?')) return;
  // the bar runs over the WHOLE import: the copy is its first nine tenths, then the project, the songs, the library, the opening
  set({ phase: 'importing', progress: 0, message: '', error: '', result: null });
  try {
    const done = await step('copy', async (note) => {
      await fs().mkdir(plan.projectDir);
      const t0 = clock();
      const out = await runJob('packageExtractStart', [st.packagePath, plan.mapping], (job) => {
        const moved = job.progress * importBytes, seconds = Math.max(0.25, (clock() - t0) / 1000);
        set({ progress: job.progress * 0.9 });
        note(`${fmtBytes(moved)} of ${fmtBytes(importBytes)} · ${(moved / 1048576 / seconds).toFixed(0)} MB/s · ${job.message.split('/').pop() ?? ''}`);
      });
      if (out.state === 'failed') throw new Error(out.error || 'The package could not be taken apart.');
      if (out.state === 'done') note(`${out.files} files · ${fmtBytes(out.bytes)}${out.skipped.length ? ` · ${out.skipped.length} already there, left alone` : ''}`);
      return out;
    });
    if (done.state === 'cancelled') { patchStep('copy', { state: 'waiting', detail: 'cancelled' }); set({ phase: 'review', progress: 0, message: 'cancelled — what was already copied stays and is skipped next time' }); return; }
    await step('project', async (note) => {
      const portable = await readJson<ProjectFile>(plan.stagedProject);
      if (!portable?.strukture) throw new Error('The project inside the package cannot be read.');
      await writeJson(plan.projectPath, rewriteProject(portable, manifest, plan));
      note(plan.projectPath);
    });
    set({ progress: 0.92 });
    await step('records', async (note) => {
      // a song that arrived new: its own record still names the other machine's audio path (and stems, where they travelled)
      const arrived = new Set(plan.mapping.map((m) => slashed(m.dst).toLowerCase()));
      let n = 0;
      for (const r of plan.newRecords) {
        const rec = await readJson<SongRecord>(r.path).catch(() => null);
        if (!rec) continue;
        await writeJson(r.path, { ...rec, audio: { ...rec.audio, path: r.audioPath }, stems: rec.stems ? relocateStems(rec.stems, r.path, arrived) : undefined });
        note(`${++n} of ${plan.newRecords.length}`);
      }
    });
    set({ progress: 0.94 });
    await step('index', async (note) => { note(`${(await libraryIndex(true)).length} songs in the library`); });
    set({ progress: 0.96, result: { path: plan.projectPath, bytes: done.bytes, files: done.files, skipped: done.skipped.length } });
    log('info', 'project', `package imported · ${plan.projectPath} · ${done.files} files · ${plan.songs.filter((s) => s.reused).length} song(s) already in the library`);
    // everything is on the disk from here on: a project that will not open is its own, smaller, problem
    try {
      await step('open', async (note) => {
        // the project's own loading stages (reading the file, the songs, the audio) show here and move the last of the bar
        const off = useProject.subscribe((p) => { if (p.loading) { note(`${p.stage || 'loading'} · ${Math.round((p.progress || 0) * 100)}%`); set({ progress: 0.96 + 0.04 * Math.min(1, p.progress || 0) }); } });
        try { if (!(await openProjectPath(plan.projectPath, { asked }))) throw new Error('it could not be read — the LOG panel says why.'); } finally { off(); }
        note(plan.projectPath);
      });
    }
    catch (e) { throw new Error(`The import is complete — ${plan.projectPath} and its songs are on this computer — but the project did not open: ${(e as Error).message} Open it from the start screen.`); }
    set({ phase: 'done', progress: 1, message: '' });
  } catch (e) { set({ phase: 'error', error: (e as Error).message, message: '' }); }
}

/** A song record's stems, pointed at the folder the record now lives in — or none, when they did not travel. */
function relocateStems<T extends { jobId?: string; dir?: string; trackDir?: string; files?: Record<string, { path: string }> }>(stems: T, recordPath: string, arrived: ReadonlySet<string>): T | undefined {
  const dir = parentOf(recordPath);
  const files: Record<string, { path: string }> = {};
  let job = '';
  for (const [k, f] of Object.entries(stems.files ?? {})) {
    const tail = stemTail(f.path, stems.jobId).split('/');                 // the same place the package put it
    const path = join(dir, 'Stems', ...tail);
    if (!arrived.has(slashed(path).toLowerCase())) return undefined;
    files[k] = { ...f, path };
    if (tail.length > 1) job = tail[0];
  }
  // as the app keeps them: `trackDir` is the song's folder, `dir` the separation's own folder under Stems/
  return Object.keys(files).length ? { ...stems, dir: job ? join(dir, 'Stems', job) : join(dir, 'Stems'), trackDir: dir, files } : undefined;
}

const slashed = (p: string) => p.split('\\').join('/');
const parentOf = (p: string) => { const s = slashed(p); const cut = s.lastIndexOf('/'); return cut > 0 ? p.slice(0, cut) : p; };

export async function revealPackage(): Promise<void> { const p = usePackage.getState().result?.path; if (p && isNative()) await invoke('revealPath', [p]).catch(() => undefined); }
