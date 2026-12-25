/**
 * BACKUP STRUKTURE [0.43.0] — songs, stems and analysis by file (§2.9, §2.10, G1, I10): the LIVE page's offer, the
 * STANDBY's plan (no song folder that existed before the copy is ever a destination: what it lacks goes to
 * <home>\Backup\…), the analysis mirror the STANDBY plays in preference to its own (backupHooks.analysisFor), the
 * library write rule (backupHooks.libraryWrite: queued or skipped for older folders on a STANDBY) and the STANDBY's
 * readiness, sent as `ready` at 1 Hz.
 *
 * Per song of the LIVE computer's manifest (planBackupFiles, pure):
 *
 *   file      this computer has a record of (id, sha)       the same audio under another record    nothing
 *   audio     its own; nothing copied                         read in place                          <new folder>\Source\<name>
 *   analysis  <home>\Backup\analysis\<id>-<sha12>.json        the same                               the same AND <new folder>\analysis.json
 *   stems     its folder's file at the same tail when its     <home>\Backup\stems\<id>-<sha12>\…     <new folder>\Stems\<tail>
 *             sha256 is equal, else <home>\Backup\stems\…
 *   capture   stays its own                                   stays its own                          <new folder>\AudioSlice\capture.json
 *
 * A record of (id, sha) whose audio is not on this computer (an unplugged drive, a home folder copied from another
 * computer) is the first column, except its audio: copied to <home>\Backup\audio\<id>-<sha12>\<name>.
 *
 * A new folder is made by the library's own rule (libraryStore.songFolderForCopy: the song's id and title, never a
 * second folder for a song a song.json the library cannot read may be the record of) and listed in
 * <home>\Backup\files.json, the copy's index: `made` (the folders the copy made — the only song folders BACKUP writes
 * into) and `analysis` (the LIVE computer's analysis per song). Native fetches the files beside and renames them into
 * place, and never overwrites one.
 *
 * The analysis mirror (G1 option b): while BACKUP is on a song plays the LIVE computer's analysis (the mirror cache, the
 * one the LIVE computer plays — X13) in preference to the library's own; a STANDBY never analyses a song itself. The
 * LIVE page offers the analysis it plays (the mirror's while BACKUP is on), so a returning MAIN copies the grid the
 * BACKUP played. song.json never travels (this computer writes its own record from the applied partition), nor does
 * spectro.bin (a view cache).
 */
import type { Analysis } from './analysis';
import { audioPathsOf, decodeAnalysis, ANALYSIS_CACHE_FILE, type AnalysisCache } from './library';
import {
  findBySha, flushQueuedLibraryWrites, libraryEntries, libraryIndex, onSongFolderMade, queuedLibraryWrites, readJsonFast, recordFor, songFolderForCopy,
  type LibraryEntry,
} from './libraryStore';
import { entryPart, stemTail } from './projectPackage';
import type { ProjectSong } from './project';
import type { BackupManifest, BackupFileKind, FetchItem, InboxFiles, InboxTp, PageOfferMsg, StandbyReadiness } from './backupProtocol';
import { hooks, onInbox, registerRoleStep } from './backupHooks';
import { backupOn, isStandbyNow, pageHz } from './backupGate';
import { setOwnReadiness, useBackup } from './backupStore';
import { emitBackup } from './backupNative';
import { E, songDataFor } from './state';
import { songChannel } from './channel';
import { applyTempoMap } from './tempoMap';
import { addDirtyListener, suppressDirty } from './projectStore';
import { useTransport } from './clock';
import { useApp } from '@/store/app';
import { resolveHome } from '@/persist/prefs';
import { basename, exists, fs, join, readJson, writeJson } from '@/persist/fs';
import { log, logOnce } from '@/log/log';

export type { FetchItem, StandbyReadiness };

/** where a song of the manifest lives on this computer, and whether the copy made its folder */
export interface SongPlace {
  songId: string; sha: string;
  /** the song folder ('' until one exists or is made) */
  folder: string;
  /** the copy made it (files.json `made`): only such a folder may be written */
  made: boolean;
  audioPath: string;
  /** the audio comes with the copy (into the folder it made, or <home>\Backup\audio\…): here once it arrived */
  audioCopied: boolean;
  /** the mirror analysis, <home>\Backup\analysis\<id>-<sha12>.json */
  analysisPath: string;
  /** stemTail → this computer's file */
  stems: Record<string, string>;
}

/** The copy's index, <home>\Backup\files.json. */
export interface FilesIndex {
  v: 1;
  /** `${id}|${sha}` → the folder the copy made for that song */
  made: Record<string, string>;
  /**
   * song id → the LIVE computer's analysis here: its file's sha256, where, and the audio (sha256) and channel it is an
   * analysis of — read from the file as it arrives, so the offer knows what a song would play without decoding it
   */
  analysis: Record<string, { asha256: string; path: string; sha?: string; channel?: string }>;
}

export const BACKUP_DIR = 'Backup';
export const FILES_INDEX = 'files.json';
const STEMS_REL = 'Stems/';

export const backupDirOf = (home: string): string => join(home, BACKUP_DIR);
/** the mirror analysis of a song: <home>\Backup\analysis\<id>-<first 12 of the analysis sha256>.json */
export const mirrorAnalysisPath = (home: string, id: string, asha: string): string => join(home, BACKUP_DIR, 'analysis', `${id}-${asha.slice(0, 12)}.json`);
/** a stem the song's own folder cannot take: <home>\Backup\stems\<id>-<sha12 of the song's audio>\<tail> */
export const mirrorStemPath = (home: string, id: string, sha: string, tail: string): string => join(home, BACKUP_DIR, 'stems', `${id}-${sha.slice(0, 12)}`, ...tail.split('/'));
/** the audio of a song whose folder is here without it (its record's file is not on this computer): <home>\Backup\audio\<id>-<sha12>\<name> */
export const mirrorAudioPath = (home: string, id: string, sha: string, rel: string): string =>
  join(home, BACKUP_DIR, 'audio', `${id}-${sha.slice(0, 12)}`, ...(rel.startsWith('Source/') ? rel.slice(7) : rel).split('/'));
const pairOf = (id: string, sha: string) => `${id}|${sha}`;
const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase();

// ---------- the plan (pure) ----------

export interface PlanEnv {
  /** files.json `made`: the folders the copy made, by `${id}|${sha}` */
  made?: Readonly<Record<string, string>>;
  /** the sha256 of a stem found at the same tail in a song's own folder (looked at before planning), by path */
  localSha?: ReadonlyMap<string, string>;
  /** destinations already here at the manifest's sha256 (native said done or have), by path */
  done?: ReadonlySet<string>;
}

/** What a plan says beyond its places and fetches: the songs that need a folder made first, and the stems that differ. */
export interface BackupPlan {
  places: Map<string, SongPlace>;
  fetch: FetchItem[];
  /** songs this computer has nothing of: their folder is made (songFolderForCopy) and the plan made again */
  needFolder: { id: string; sha: string; title: string }[];
  /** songs whose audio is read from another record's folder (the same bytes under another song: a second folder later) */
  secondFolder: string[];
  /** stems in a song's own folder at the same tail whose bytes differ from the LIVE computer's */
  stemsDiffer: string[];
}

/**
 * The STANDBY's plan for a manifest: where each song is, and what to fetch where. `library` entries with `audioMissing`
 * are records whose audio is not on this computer (the caller looks). Never names a song folder that existed before the
 * copy: only <home>\Backup\… and folders in `made`.
 */
export function planBackupFiles(manifest: BackupManifest, library: readonly LibraryEntry[], home: string, env: PlanEnv = {}): BackupPlan {
  const places = new Map<string, SongPlace>();
  const fetch: FetchItem[] = [];
  const needFolder: BackupPlan['needFolder'] = [];
  const secondFolder: string[] = [];
  const stemsDiffer: string[] = [];
  const done = new Set([...(env.done ?? [])].map(norm));
  const want = (songId: string, kind: BackupFileKind, rel: string, size: number, sha256: string, dst: string) => {
    if (!done.has(norm(dst))) fetch.push({ songId, kind, rel, size, sha256, dst, replace: false });
  };
  const firstByDir = (list: LibraryEntry[]) => list.reduce<LibraryEntry | null>((best, e) => (!best || e.dir.localeCompare(best.dir) < 0 ? e : best), null);
  for (const s of manifest?.songs ?? []) {
    if (!s || !s.id || !s.sha) continue;
    const made = env.made?.[pairOf(s.id, s.sha)] || '';
    const own = made ? null : firstByDir(library.filter((e) => e.record.id === s.id && e.record.fingerprint?.sha256 === s.sha && !e.audioMissing));
    const other = made || own ? null : firstByDir(library.filter((e) => e.record.fingerprint?.sha256 === s.sha && e.record.id !== s.id && !e.audioMissing));
    // a record of (id, sha) whose audio is not on this computer: its folder stays as it is, the audio comes beside the copy
    const gone = made || own || other ? null : firstByDir(library.filter((e) => e.record.id === s.id && e.record.fingerprint?.sha256 === s.sha));
    const files = Array.isArray(s.files) ? s.files : [];
    const place: SongPlace = { songId: s.id, sha: s.sha, folder: made || own?.dir || gone?.dir || '', made: !!made, audioPath: '', audioCopied: !!made || !!gone, analysisPath: '', stems: {} };
    if (!made && !own && !other && !gone) { needFolder.push({ id: s.id, sha: s.sha, title: s.title }); places.set(s.id, place); continue; }
    if (other) secondFolder.push(s.id);
    for (const f of files) {
      if (!f || typeof f.rel !== 'string') continue;
      if (f.kind === 'audio') {
        if (made || gone) { place.audioPath = made ? join(made, ...f.rel.split('/')) : mirrorAudioPath(home, s.id, s.sha, f.rel); want(s.id, 'audio', f.rel, f.size, f.sha256, place.audioPath); }
        else place.audioPath = (own ?? other)!.record.audio?.path || '';
      } else if (f.kind === 'analysis') {
        place.analysisPath = mirrorAnalysisPath(home, s.id, f.sha256);
        want(s.id, 'analysis', f.rel, f.size, f.sha256, place.analysisPath);
        // a folder the copy made keeps the LIVE computer's grid as its own (BACKUP switched off later)
        if (made) want(s.id, 'analysis', f.rel, f.size, f.sha256, join(made, ANALYSIS_CACHE_FILE));
      } else if (f.kind === 'stem') {
        const tail = f.rel.startsWith(STEMS_REL) ? f.rel.slice(STEMS_REL.length) : f.rel;
        if (made) { const dst = join(made, 'Stems', ...tail.split('/')); place.stems[tail] = dst; want(s.id, 'stem', f.rel, f.size, f.sha256, dst); continue; }
        const folder = own ?? gone;
        if (folder) {
          const local = join(folder.dir, 'Stems', ...tail.split('/'));
          const sha = env.localSha?.get(local);
          if (sha && sha === f.sha256) { place.stems[tail] = local; continue; }
          if (sha) stemsDiffer.push(`${s.id}|${tail}`);
        }
        const dst = mirrorStemPath(home, s.id, s.sha, tail);
        place.stems[tail] = dst;
        want(s.id, 'stem', f.rel, f.size, f.sha256, dst);
      } else if (f.kind === 'capture') {
        if (made) want(s.id, 'capture', f.rel, f.size, f.sha256, join(made, ...f.rel.split('/')));
      }
    }
    places.set(s.id, place);
  }
  return { places, fetch, needFolder, secondFolder, stemsDiffer };
}

/**
 * The order the files are asked for (§2.9): the LIVE computer's song, the next one, then the set list in order — every
 * song's audio and analysis before any stem.
 */
export function orderFetch(items: readonly FetchItem[], songOrder: readonly string[], liveId?: string | null, nextId?: string | null): FetchItem[] {
  const rank = (id: string) => (id === liveId ? -2 : id === nextId ? -1 : (() => { const i = songOrder.indexOf(id); return i < 0 ? songOrder.length : i; })());
  return items.map((f, i) => ({ f, i })).sort((a, b) => (a.f.kind === 'stem' ? 1 : 0) - (b.f.kind === 'stem' ? 1 : 0) || rank(a.f.songId) - rank(b.f.songId) || a.i - b.i).map((x) => x.f);
}

/**
 * A song's entry as this computer plays it: its audio and every pointed stem at this computer's file (a place the plan
 * found, else the library's record of the bytes, else no audio — listed without it until the copy brings it; never the
 * LIVE computer's path, where a file of other bytes may lie on this computer). The X31 relocate: no package, the copy's
 * own places.
 */
export function relocateSongTo(ps: ProjectSong, place: SongPlace | undefined, lib: readonly LibraryEntry[] = []): ProjectSong {
  const sha = ps.fingerprint?.sha256 || '';
  let audio = place?.audioPath || '';
  if (!audio && sha) {
    const e = lib.find((x) => x.record.id === ps.id && x.record.fingerprint?.sha256 === sha && !x.audioMissing) ?? lib.find((x) => x.record.fingerprint?.sha256 === sha && !x.audioMissing);
    audio = e?.record.audio?.path || '';
  }
  const out: ProjectSong = { ...ps, audio: { ...ps.audio, path: audio } };
  if (ps.stems?.files && place) {
    const files: Record<string, { path: string }> = {};
    let job = '';
    let here = 0;
    for (const [k, f] of Object.entries(ps.stems.files)) {
      const tail = stemTail(f.path, ps.stems.jobId);
      const local = place.stems[tail];
      files[k] = { ...f, path: local || f.path };
      if (local) { here++; if (!job) job = local.slice(0, Math.max(0, local.length - tail.length)) + tail.split('/')[0]; }
    }
    // as the app keeps them: `dir` the separation's own folder, `trackDir` the song's folder
    out.stems = { ...ps.stems, files, ...(here ? { dir: job.replace(/[\\/]+$/, ''), trackDir: place.folder || ps.stems.trackDir } : {}) };
  }
  return out;
}

// ---------- state ----------

let home = '';
let index: FilesIndex = { v: 1, made: {}, analysis: {} };
let indexLoaded = false;
let manifest: BackupManifest | null = null;
let plan: BackupPlan | null = null;
const doneDst = new Set<string>();
const failedDst = new Map<string, string>();
const analysisDiffers = new Set<string>();
let filesLeft = { left: 0, bytesLeft: 0 };
let lastTp: InboxTp | null = null;
let mirrorReadout: () => { showId: string; appliedRev: number; waitingFull: boolean } = () => ({ showId: '', appliedRev: 0, waitingFull: false });

/** backupMirror hands in what the readiness says of the show (this module never imports it). */
export function setMirrorReadout(fn: () => { showId: string; appliedRev: number; waitingFull: boolean }): void { mirrorReadout = fn; }
/** the latest transport the LIVE computer's heartbeat carried (the readiness' current song) */
export function liveTransport(): InboxTp | null { return lastTp; }
/** the copy's index as it stands (tests, the side copy) */
export function filesIndex(): Readonly<FilesIndex> { return index; }
/** the place of a song in the latest plan */
export function placeOf(songId: string): SongPlace | undefined { return plan?.places.get(songId); }

async function homeDir(): Promise<string> {
  if (!home) { try { home = (await resolveHome()) || ''; } catch { home = ''; } }
  return home;
}

async function loadIndex(): Promise<void> {
  if (indexLoaded) return;
  const h = await homeDir();
  if (!h) return;
  const r = await readJson<Partial<FilesIndex>>(join(backupDirOf(h), FILES_INDEX)).catch(() => null);
  if (indexLoaded) return;
  index = { v: 1, made: { ...(r?.made ?? {}), ...index.made }, analysis: { ...(r?.analysis ?? {}), ...index.analysis } };
  indexLoaded = true;
}

let indexTimer: ReturnType<typeof setTimeout> | null = null;
function saveIndexSoon(): void {
  if (indexTimer) return;
  indexTimer = setTimeout(() => {
    indexTimer = null;
    void homeDir().then(async (h) => {
      await fs().mkdir(backupDirOf(h)).catch(() => undefined);
      await writeJson(join(backupDirOf(h), FILES_INDEX), index);
    }).catch((e: Error) => logOnce('warn', 'backup', 'files-index', `BACKUP — the copy's index (${FILES_INDEX}) could not be written · ${e.message}`));
  }, 500);
}

const madeDirs = (): Set<string> => new Set(Object.values(index.made).map(norm));

// ---------- the analysis mirror ----------

const decoded = new Map<string, { path: string; channel: string; A: Analysis }>();

/**
 * The LIVE computer's analysis of a song from the mirror cache (registered as backupHooks.analysisFor): decoded once per
 * file and channel, the same object every time (an activation applies the tempo map to it in place, as to the
 * library's). Null when the copy has none, or for other bytes or another channel.
 */
export async function mirrorAnalysisFor(songId: string, sha: string, channel?: string): Promise<Analysis | null> {
  await loadIndex();
  const ent = index.analysis[songId];
  if (!ent?.path) return null;
  const ch = channel && channel !== 'stereo' ? channel : 'stereo';
  const hit = decoded.get(songId);
  if (hit && hit.path === ent.path && hit.channel === ch) return hit.A;
  const c = (await readJsonFast<AnalysisCache>(ent.path)) ?? (await readJson<AnalysisCache>(ent.path));
  const A = decodeAnalysis(c, sha, ch === 'stereo' ? undefined : ch);
  if (A) decoded.set(songId, { path: ent.path, channel: ch, A });
  return A;
}

/** the analysis in memory for a song is the LIVE computer's (the mirror's object) */
function playsMirror(songId: string): boolean {
  const hit = decoded.get(songId);
  return !!hit && songDataFor(songId).analysis === hit.A;
}

/**
 * A mirror analysis landed for a song (§2.9): the engine's song takes it in place (B's applyAnalysisInPlace: the tempo
 * map and the structure on it, the engine re-pointed, no reset, no seek), a song waiting for it is activated, a decoded
 * one keeps it for its activation.
 */
async function analysisArrived(songId: string): Promise<void> {
  const i = useApp.getState().songs.findIndex((s) => s.id === songId);
  const song = useApp.getState().songs[i];
  if (!song?.fingerprint) return;
  decoded.delete(songId);
  const A = await mirrorAnalysisFor(songId, song.fingerprint.sha256, songChannel(song));
  if (!A) return;
  const d = songDataFor(songId);
  if (E.songId === songId) {
    if (d.analysis === A) return;
    d.analysis = A;
    if (d.tempoMap) applyTempoMap(A, d.tempoMap);
    if (d.sections && d.sections !== A.sections) { A.sections.length = 0; A.sections.push(...d.sections); d.sections = A.sections; }
    const { setActiveSong } = await import('./state');
    const { refreshSections } = await import('./sections');
    setActiveSong(songId);
    useApp.getState().bumpAnalysis();
    refreshSections();
    await suppressDirty(async () => { useApp.getState().updateSong(i, { bpm: A.bpm, dur: A.dur, nEv: A.allEvents.length }); });
    log('info', 'backup', `BACKUP — "${song.name}" now plays ${backupHostWord()}'s analysis`);
    return;
  }
  if (useApp.getState().activeSong === i && d.buffer && !d.analysis) {
    // the song the follower picked waits for this analysis: it plays now
    const { activateSong } = await import('./songs');
    await suppressDirty(() => activateSong(i, { mirror: true }));
    if (E.songId === songId) log('info', 'backup', `BACKUP — "${song.name}" now plays ${backupHostWord()}'s analysis`);
    return;
  }
  if (d.buffer || d.analysis) d.analysis = A;
}

function backupHostWord(): string {
  return useBackup.getState().peer?.host?.trim() || 'the LIVE computer';
}

// ---------- the library rule (I10) ----------

/** folders made while this computer stood by (a record write for a song it had no folder of): the copy's own */
const madeWhileStandby = new Set<string>();

/**
 * backupHooks.libraryWrite: with BACKUP off, or into a folder the copy made, every write goes. On a STANDBY a folder
 * that existed before the copy is never written: a record or an audio cache waits (queue), an analysis that came from
 * the LIVE computer never goes into one (skip) — nor, LIVE or not, while that analysis plays here. A song with no
 * folder yet gets a new one (it is the copy's).
 */
export function libraryWriteRule(songId: string, kind: 'record' | 'analysis' | 'audioCache'): 'write' | 'queue' | 'skip' {
  if (!backupOn()) return 'write';
  const song = useApp.getState().songs.find((s) => s.id === songId);
  const own = song?.fingerprint ? recordFor(songId, song.fingerprint.sha256) : null;
  const made = !!own && (madeDirs().has(norm(own.dir)) || madeWhileStandby.has(norm(own.dir)));
  if (kind === 'analysis' && playsMirror(songId) && !made) return own ? 'skip' : 'write';
  if (!isStandbyNow() || !own || made) return 'write';
  return kind === 'analysis' ? 'skip' : 'queue';
}

let flushTimer: ReturnType<typeof setInterval> | null = null;
let stoppedSince: number | null = null;

/**
 * The 'library' role step: watch for the moment the queued writes may go — this computer LIVE (or BACKUP off) with its
 * transport stopped for 2 s; never in the burst right after a takeover. Stops once the queue is empty.
 */
export function startLibraryFlushWatch(nowMs: () => number = () => performance.now()): void {
  if (flushTimer || !queuedLibraryWrites().length) return;
  stoppedSince = null;
  flushTimer = setInterval(() => {
    if (isStandbyNow()) { stoppedSince = null; return; }
    if (useTransport.getState().playing) { stoppedSince = null; return; }
    const now = nowMs();
    stoppedSince ??= now;
    if (now - stoppedSince < 2000) return;
    if (flushTimer) { clearInterval(flushTimer); flushTimer = null; }
    void flushQueuedLibraryWrites().then((n) => { if (n) log('info', 'backup', `BACKUP — ${n} song librar${n === 1 ? 'y write' : 'y writes'} held while this computer stood by went through`); });
  }, 500);
}

// ---------- the LIVE page's offer ----------

/** The files of the set's songs the LIVE computer offers: audio, the analysis it plays, the pointed stems, the AS capture. */
export async function buildOffer(show: string): Promise<PageOfferMsg> {
  await libraryIndex().catch(() => undefined);
  await loadIndex();
  const files: PageOfferMsg['files'] = [];
  const sizeOf = async (p: string) => { try { const st = await fs().stat(p); return st.exists && st.isFile ? st.size : -1; } catch { return -1; } };
  for (const song of useApp.getState().songs) {
    const sha = song.fingerprint?.sha256;
    if (!sha) continue;
    const add = async (kind: BackupFileKind, rel: string, path: string) => {
      if (!path) return;
      const size = await sizeOf(path);
      if (size >= 0) files.push({ songId: song.id, sha, kind, rel, path, size });
    };
    if (song.source && !song.missing) await add('audio', `Source/${entryPart(basename(song.source), 'audio.wav')}`, song.source);
    // X13: the analysis this computer plays — the mirror's when that is the one in memory, or, with none in memory yet,
    // when the copy's index holds one of this song's bytes and channel (what loadSongAudio plays, X3); else its
    // library's. Named by its path only: nothing is decoded here, on the LIVE page, for an offer
    const ent = index.analysis[song.id];
    const willPlay = !songDataFor(song.id).analysis && ent?.sha === sha && ent.channel === songChannel(song);
    const mirror = backupOn() && ent?.path && (playsMirror(song.id) || willPlay) ? ent.path : '';
    const entry = recordFor(song.id, sha);
    const libAnalysis = entry?.record.analysisCache ? join(entry.dir, entry.record.analysisCache.file || ANALYSIS_CACHE_FILE) : '';
    await add('analysis', ANALYSIS_CACHE_FILE, mirror && (await exists(mirror)) ? mirror : libAnalysis);
    const st = songDataFor(song.id).stems;
    for (const f of Object.values(st?.files ?? {})) await add('stem', `${STEMS_REL}${stemTail(f.path, st?.jobId)}`, f.path);
    if (entry) await add('capture', 'AudioSlice/capture.json', join(entry.dir, 'AudioSlice', 'capture.json'));
  }
  return { kind: 'offer', show, files };
}

let lastOffer = '';
let lastSignature = '';
let offerTimer: ReturnType<typeof setTimeout> | null = null;

/** What the offer is made of, read from memory only (no file is looked at): the offer is built again only when it moves. */
function offerSignature(): string {
  return JSON.stringify([mirrorReadout().showId, useApp.getState().songs.map((s) => {
    const sha = s.fingerprint?.sha256 ?? '';
    const entry = sha ? recordFor(s.id, sha) : null;
    return [s.id, sha, s.source, !!s.missing, songChannel(s), !!songDataFor(s.id).analysis, playsMirror(s.id), index.analysis[s.id] ?? null, entry?.dir ?? '', entry?.record.analysisCache?.file ?? '', Object.values(songDataFor(s.id).stems?.files ?? {}).map((f) => f.path)];
  })]);
}

/** The offer goes when it changed (or `force`: the STANDBY asked for the manifest again). LIVE with a session only. */
export function offerSoon(force = false, delayMs = 1000): void {
  if (force) { lastOffer = ''; lastSignature = ''; }
  if (offerTimer) return;
  offerTimer = setTimeout(() => {
    offerTimer = null;
    if (!backupOn() || isStandbyNow() || !useBackup.getState().status?.session?.up) return;
    const signature = offerSignature();
    if (signature === lastSignature) return;
    lastSignature = signature;
    void buildOffer(mirrorReadout().showId).then((o) => {
      const text = JSON.stringify(o);
      if (text === lastOffer) return;
      lastOffer = text;
      emitBackup(o);
    }).catch((e: Error) => logOnce('warn', 'backup', 'offer', `BACKUP — the song files could not be listed for the other computer · ${e.message}`));
  }, delayMs);
}

// ---------- the STANDBY's plan ----------

/** the library as the plan reads it: a record whose file is gone plays the library's copy of it [0.66.1]; one with neither here is marked so */
async function libraryHere(shas: ReadonlySet<string>): Promise<LibraryEntry[]> {
  await libraryIndex().catch(() => undefined);
  const out: LibraryEntry[] = [];
  for (const e of libraryEntries()) {
    const sha = e.record.fingerprint?.sha256;
    if (!sha || !shas.has(sha)) { out.push(e); continue; }
    let here = '';
    for (const p of audioPathsOf(e)) if (!here && (await exists(p).catch(() => false))) here = p;
    out.push({ ...e, record: here && here !== e.record.audio?.path ? { ...e.record, audio: { ...e.record.audio, path: here } } : e.record, audioMissing: !here });
  }
  return out;
}

/**
 * A manifest from the LIVE computer: plan, make the folders the copy needs (and plan again), look at the stems a
 * song's own folder may already have, ask native for the rest, and put each song's files where it plays them.
 */
export async function onManifest(m: BackupManifest): Promise<BackupPlan> {
  manifest = m;
  await loadIndex();
  const h = await homeDir();
  if (!h) throw new Error('the StruKture home folder is not known yet');
  const shas = new Set((m.songs ?? []).map((s) => s.sha).filter(Boolean));
  let lib = await libraryHere(shas);
  let p = planBackupFiles(m, lib, h, { made: index.made, done: doneDst });
  if (p.needFolder.length) {
    for (const s of p.needFolder) {
      try {
        const dir = await songFolderForCopy({ id: s.id, sha: s.sha }, s.title);
        index.made[pairOf(s.id, s.sha)] = dir;
      } catch (e) {
        logOnce('warn', 'backup', `folder:${s.id}`, `BACKUP — "${s.title}" gets no song folder here yet · ${(e as Error).message}`);
      }
    }
    saveIndexSoon();
    lib = await libraryHere(shas);
  }
  // the stems a song's own folder has at the same tail: equal bytes are used where they lie
  const localSha = new Map<string, string>();
  for (const s of m.songs ?? []) {
    const own = recordFor(s.id, s.sha);
    if (!own || index.made[pairOf(s.id, s.sha)]) continue;
    for (const f of s.files ?? []) {
      if (f.kind !== 'stem') continue;
      const local = join(own.dir, 'Stems', ...(f.rel.startsWith(STEMS_REL) ? f.rel.slice(STEMS_REL.length) : f.rel).split('/'));
      if (await exists(local).catch(() => false)) localSha.set(local, await fs().sha256(local).catch(() => ''));
    }
    // the song's own analysis against the LIVE computer's (SHOW CHECK says where they differ; the mirror's plays)
    const an = (s.files ?? []).find((f) => f.kind === 'analysis');
    if (an && own.record.analysisCache) {
      const mine = await fs().sha256(join(own.dir, own.record.analysisCache.file || ANALYSIS_CACHE_FILE)).catch(() => '');
      if (mine && mine !== an.sha256) analysisDiffers.add(s.id); else analysisDiffers.delete(s.id);
    }
  }
  p = planBackupFiles(m, lib, h, { made: index.made, done: doneDst, localSha });
  plan = p;
  for (const id of p.secondFolder) {
    const title = m.songs.find((s) => s.id === id)?.title || id;
    logOnce('info', 'backup', `second-folder:${id}`, `BACKUP — "${title}" gets a second song folder here: this computer has the same audio under another song`);
  }
  // an analysis already in the mirror at the manifest's sha is there: nothing to fetch
  for (const s of m.songs ?? []) {
    const an = (s.files ?? []).find((f) => f.kind === 'analysis');
    const have = index.analysis[s.id];
    if (an && have && have.asha256 === an.sha256 && (await exists(have.path).catch(() => false))) doneDst.add(norm(have.path));
  }
  const inSet = useApp.getState().songs.map((s) => s.id);
  const order = [...inSet, ...(m.songs ?? []).map((s) => s.id).filter((id) => !inSet.includes(id))];
  const fetch = orderFetch(p.fetch.filter((f) => !doneDst.has(norm(f.dst))), order, lastTp?.sw || lastTp?.s, lastTp?.nx);
  filesLeft = { left: fetch.length, bytesLeft: fetch.reduce((n, f) => n + (f.size || 0), 0) };
  if (fetch.length) emitBackup({ kind: 'fetch', files: fetch });
  relocateAll();
  pushReadiness(true);
  return p;
}

/** Every set song's audio and stems at this computer's files (the plan's places, the library's record of the bytes). */
function relocateAll(): void {
  const app = useApp.getState();
  for (const [i, s] of app.songs.entries()) relocateOne(i, s.id);
}

function relocateOne(i: number, songId: string): void {
  const song = useApp.getState().songs[i];
  const place = plan?.places.get(songId);
  if (!song || !place) return;
  if (place.audioPath && audioHere(songId) && song.source !== place.audioPath) void suppressDirty(async () => { useApp.getState().updateSong(i, { source: place.audioPath, missing: false }); });
  const d = songDataFor(songId);
  if (d.stems?.files) {
    for (const f of Object.values(d.stems.files)) {
      const local = place.stems[stemTail(f.path, d.stems.jobId)];
      if (local && stemPresent(place, local)) f.path = local;
    }
  }
}

/** a stem of the plan is on this computer: it arrived, or it is the song's own folder's file of the same bytes */
function stemPresent(place: SongPlace, local: string): boolean {
  return doneDst.has(norm(local)) || (!place.made && !norm(local).includes('/backup/stems/'));
}

/**
 * A full sync opened another show: the mirror analyses no song of it names go (their files and their index entries).
 * Returns how many.
 */
export async function pruneMirrorAnalysis(songIds: readonly string[]): Promise<number> {
  await loadIndex();
  const keep = new Set(songIds);
  let n = 0;
  for (const [id, a] of Object.entries(index.analysis)) {
    if (keep.has(id)) continue;
    delete index.analysis[id];
    decoded.delete(id);
    doneDst.delete(norm(a.path));
    if (await exists(a.path).catch(() => false)) await fs().remove(a.path).catch(() => undefined);
    n++;
  }
  if (n) saveIndexSoon();
  return n;
}

/** backupMirror's relocate for an applied song partition: this computer's audio and stem paths (§2.9). */
export function relocateSong(ps: ProjectSong): ProjectSong {
  return relocateSongTo(ps, plan?.places.get(ps.id), libraryEntries());
}

/** a song's audio is on this computer (applySetlist: else it is listed without audio until the copy brings it) */
export function audioHere(songId: string): boolean {
  const place = plan?.places.get(songId);
  if (place?.audioPath) return !place.audioCopied || doneDst.has(norm(place.audioPath));
  const song = useApp.getState().songs.find((s) => s.id === songId);
  // a FILLER [0.58.0] has no audio to copy: it is here as soon as its entry is
  if (song?.filler) return true;
  const sha = song?.fingerprint?.sha256;
  return !!sha && !!(recordFor(songId, sha) ?? findBySha(sha));
}

/** Native's progress: each file that arrived is placed; an analysis is indexed and played; a song's audio decodes. */
export async function onFiles(f: InboxFiles): Promise<void> {
  await loadIndex();
  filesLeft = { left: Math.max(0, Number(f.queued) || 0), bytesLeft: Math.max(0, Number(f.bytesLeft) || 0) };
  const arrived = new Set<string>();
  for (const d of Array.isArray(f.done) ? f.done : []) {
    if (!d?.dst || doneDst.has(norm(d.dst))) continue;
    doneDst.add(norm(d.dst));
    failedDst.delete(norm(d.dst));
    arrived.add(d.songId);
    if (d.kind === 'analysis' && norm(d.dst).includes('/backup/analysis/')) {
      // the audio and channel it is an analysis of, read once as it arrives (the LIVE offer then needs no decode)
      const c = (await readJsonFast<AnalysisCache>(d.dst)) ?? (await readJson<AnalysisCache>(d.dst).catch(() => null));
      index.analysis[d.songId] = { asha256: d.sha256, path: d.dst, sha: c?.sha256 ?? '', channel: c?.channel || 'stereo' };
      saveIndexSoon();
      await analysisArrived(d.songId);
    }
  }
  for (const x of Array.isArray(f.failed) ? f.failed : []) {
    if (!x?.dst || failedDst.get(norm(x.dst)) === x.reason) continue;
    failedDst.set(norm(x.dst), x.reason);
    const title = useApp.getState().songs.find((s) => s.id === x.songId)?.name || x.songId;
    logOnce('warn', 'backup', `file:${norm(x.dst)}`, `BACKUP — "${title}" · its ${x.kind} could not be copied here (${x.reason})`);
  }
  for (const id of arrived) {
    const i = useApp.getState().songs.findIndex((s) => s.id === id);
    if (i < 0) continue;
    relocateOne(i, id);
    if (liveOrNext(id) && !songDataFor(id).buffer && audioHere(id)) {
      const { loadSongAudio } = await import('./songs');
      void loadSongAudio(i);
    }
  }
  pushReadiness(true);
}

/** the LIVE computer's song now, or the one it plays next */
function liveOrNext(id: string): boolean {
  return !!lastTp && (lastTp.s === id || lastTp.sw === id || lastTp.nx === id);
}

// ---------- readiness (§2.10) ----------

/** The STANDBY's readiness now: what it has of the show, the transport, its devices, its page. */
export async function computeReadiness(): Promise<StandbyReadiness> {
  const mr = mirrorReadout();
  const app = useApp.getState();
  const b = useBackup.getState();
  const bySong = new Map((manifest?.songs ?? []).map((s) => [s.id, s]));
  const missing: StandbyReadiness['missing'] = [];
  let ready = 0, stemsTotal = 0, stemsHere = 0;
  for (const s of app.songs) {
    // a FILLER [0.58.0] has no audio, analysis or stems to copy: its work comes with its partition
    if (s.filler) { ready++; continue; }
    const what: ('audio' | 'analysis' | 'stems')[] = [];
    const m = bySong.get(s.id);
    if (!audioHere(s.id)) what.push('audio');
    const an = m?.files?.find((f) => f.kind === 'analysis');
    const have = index.analysis[s.id];
    if (!m || (an && (!have || have.asha256 !== an.sha256 || !doneDst.has(norm(have.path))))) what.push('analysis');
    const stems = (m?.files ?? []).filter((f) => f.kind === 'stem');
    const place = plan?.places.get(s.id);
    let stemsOk = 0;
    for (const f of stems) {
      const local = place?.stems[f.rel.startsWith(STEMS_REL) ? f.rel.slice(STEMS_REL.length) : f.rel];
      if (local && place && stemPresent(place, local)) stemsOk++;
    }
    stemsTotal += stems.length;
    stemsHere += stemsOk;
    if (stemsOk < stems.length) what.push('stems');
    if (what.length) missing.push({ songId: s.id, title: s.name, what });
    else ready++;
  }
  const tp = lastTp;
  const cur = tp ? (tp.sw || tp.s) : null;
  const idx = cur ? app.songs.findIndex((s) => s.id === cur) : -1;
  let why = '';
  const curReady = !!cur && idx >= 0 && E.songId === cur && app.ready && !!songDataFor(cur).analysis;
  if (cur && !curReady) {
    if (idx < 0) why = 'unknown-song';
    else if (!audioHere(cur)) why = 'no-audio';
    else if (!songDataFor(cur).analysis && !index.analysis[cur]) why = 'no-analysis';
    else why = 'loading';
  }
  const { useSettings } = await import('@/settings/settings');
  const { useAudioOutput, normalizeSink } = await import('./audioOutput');
  const { useMidi } = await import('./midi');
  const { useDeckSync } = await import('./deckSync');
  const set = useSettings.getState().set;
  const out = useAudioOutput.getState();
  const has = (id: string) => normalizeSink(id) === 'default' || out.devices.some((d) => d.id === normalizeSink(id));
  const snap = useDeckSync.getState().snap;
  return {
    showId: mr.showId, appliedRev: mr.appliedRev,
    complete: !!manifest && !!mr.showId && manifest.show === mr.showId && missing.length === 0 && filesLeft.left === 0,
    locked: b.follower.locked, transportErrMs: b.follower.errMs,
    songs: app.songs.length, songsReady: ready,
    current: { songId: cur, ready: !cur || curReady, why },
    missing, analysisDiffers: [...analysisDiffers].filter((id) => app.songs.some((s) => s.id === id)),
    stemsDiffer: (plan?.stemsDiffer ?? []).map((x) => x.split('|')[0]).filter((id, i, a) => a.indexOf(id) === i),
    files: { ...filesLeft },
    devices: { audioOut: has(set.outDev), ltcOut: set.tcOutOn ? has(set.tcOutDev) : null, midiOut: set.midiOut && set.midiOut !== 'None' ? useMidi.getState().outputs.includes(set.midiOut) : null },
    deckSync: !snap?.running ? 'off' : snap.joined ? 'joined' : 'listening',
    waitingFull: mr.waitingFull, pageHz: pageHz(),
    stemsTotal, stemsHere,
  };
}

let lastReady = '';
let readyAt = -Infinity;
let readyBusy = false;

/** The readiness to native (`ready`) and to the store: at once on a change, else once a second. STANDBY only. */
export function pushReadiness(changed = false): void {
  if (readyBusy || !backupOn() || !isStandbyNow()) return;
  readyBusy = true;
  void computeReadiness().then((r) => {
    const text = JSON.stringify({ ...r, pageHz: 0 });
    const now = performance.now();
    if (text === lastReady && !changed && now - readyAt < 1000) return;
    if (text !== lastReady) setOwnReadiness(r);
    lastReady = text;
    readyAt = now;
    emitBackup({ kind: 'ready', ...r });
  }).catch(() => undefined).finally(() => { readyBusy = false; });
}

// ---------- start ----------

/** Start the offer, the plan, the hooks and the readiness (backupNative calls it once BACKUP is on). Returns the stop. */
export function startBackupFiles(): () => void {
  const offs: (() => void)[] = [];
  hooks.analysisFor = mirrorAnalysisFor;
  hooks.mayAnalyse = () => !isStandbyNow();
  hooks.libraryWrite = libraryWriteRule;
  void loadIndex().catch(() => undefined);
  // a folder made while this computer stands by (a record write for a song it had none of) is the copy's own: indexed
  offs.push(onSongFolderMade((who, dir) => {
    if (!backupOn() || !isStandbyNow()) return;
    madeWhileStandby.add(norm(dir));
    if (who.sha && !index.made[pairOf(who.id, who.sha)]) { index.made[pairOf(who.id, who.sha)] = dir; saveIndexSoon(); }
  }));
  offs.push(onInbox('tp', (m) => { const was = lastTp; lastTp = m; if (!was || was.s !== m.s || was.sw !== m.sw || was.nx !== m.nx) pushReadiness(true); }));
  offs.push(onInbox('manifest', (m) => {
    void readServed<BackupManifest>(m.url).then((man) => { if (man) return onManifest(man); return undefined; })
      .catch((e: Error) => logOnce('warn', 'backup', 'manifest', `BACKUP — the other computer's list of song files could not be read · ${e.message}`));
  }));
  offs.push(onInbox('files', (m) => { void onFiles(m); }));
  offs.push(onInbox('request', (m) => { if (m.request?.kind === 'manifest') offerSoon(true, 0); }));
  // the LIVE computer's offer follows its set list and its songs' files
  offs.push(useApp.subscribe((s, p) => { if (s.songs !== p.songs) offerSoon(); }));
  offs.push(useBackup.subscribe((s, p) => {
    const up = !!s.status?.session?.up, was = !!p.status?.session?.up;
    if (s.role === 'live' && (up !== was || s.role !== p.role)) offerSoon(true);
    if (s.role !== p.role || s.enabled !== p.enabled) pushReadiness(true);
  }));
  offs.push(registerRoleStep('library', () => { startLibraryFlushWatch(); }));
  // the song files change with the set list (above) and with a song's work (stems, a fresh analysis): looked at in memory first
  offs.push(addDirtyListener(() => { if (backupOn() && !isStandbyNow()) offerSoon(false, 3000); }));
  const tick = setInterval(() => { pushReadiness(false); }, 1000);
  offs.push(() => clearInterval(tick));
  offs.push(() => { if (flushTimer) { clearInterval(flushTimer); flushTimer = null; } if (offerTimer) { clearTimeout(offerTimer); offerTimer = null; } });
  return () => {
    for (const off of offs) { try { off(); } catch { /* the rest stop */ } }
    hooks.analysisFor = null;
    hooks.mayAnalyse = () => true;
    hooks.libraryWrite = () => 'write';
  };
}

/** A file native serves on its file route (a part, the manifest): read as JSON. */
export async function readServed<T>(url: string): Promise<T | null> {
  if (!url) return null;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** Tests: everything back to the start. */
export function resetBackupFilesForTest(): void {
  home = ''; index = { v: 1, made: {}, analysis: {} }; indexLoaded = false; manifest = null; plan = null;
  doneDst.clear(); failedDst.clear(); analysisDiffers.clear(); filesLeft = { left: 0, bytesLeft: 0 }; lastTp = null;
  decoded.clear(); madeWhileStandby.clear(); lastOffer = ''; lastSignature = ''; lastReady = ''; readyAt = -Infinity; readyBusy = false;
  if (indexTimer) { clearTimeout(indexTimer); indexTimer = null; }
  if (flushTimer) { clearInterval(flushTimer); flushTimer = null; }
  if (offerTimer) { clearTimeout(offerTimer); offerTimer = null; }
  mirrorReadout = () => ({ showId: '', appliedRev: 0, waitingFull: false });
}

/** Tests: the index as if read from disk. */
export function setFilesIndexForTest(i: Partial<FilesIndex>): void {
  index = { v: 1, made: { ...(i.made ?? {}) }, analysis: { ...(i.analysis ?? {}) } };
  indexLoaded = true;
}

/** Tests: a destination already here. */
export function markDoneForTest(dst: string): void { doneDst.add(norm(dst)); }
