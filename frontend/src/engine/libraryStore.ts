/**
 * Song library on disk: `Songs\<slug>\song.json` + `analysis.json` under the
 * StruKture home. Scans lazily, caches the index, and writes records without
 * blocking the UI (each write logs one line on failure).
 *
 * Every look into the library follows the identity rule (songIdentity.ts): a record is a song's only when its id AND
 * its fingerprint are the song's (recordFor / songEntry), its folder's files are reached only through it, and no
 * folder is made for a song whose record may be in a song.json the scan could not read (makeSongDir, heldBack) — every
 * other song gets its folder as before, and the file that holds a song back is named in the LOG and in SHOW CHECK. Two
 * folders holding the same record (a copy made in Explorer, a folder an older build made beside one it could not read)
 * are one song's: the one whose path sorts first is used, every time (recordFor). Every song.json write waits its turn
 * in one queue and looks its record up again when the turn comes (inRecordTurn): none writes back a record another
 * write replaced while it waited, and a scan that read a folder before a write changed it never puts the older record
 * back (libraryIndex).
 *
 * BACKUP [0.43.0] (I10): every write of a record or a cache asks backupHooks.libraryWrite first — on a STANDBY a song
 * folder that existed before the copy is never written: a record or audio cache write into one waits in a queue
 * (flushQueuedLibraryWrites, once this computer is LIVE and stopped, or BACKUP is off), an analysis that came from the
 * LIVE computer is never written into one. With BACKUP off every write goes as before.
 */
import { create } from 'zustand';
import { hooks as backupHooks } from './backupHooks';
import { ANALYSIS_CACHE_FILE, SONG_RECORD_FILE, SPECTRO_CACHE_FILE, SAME_LENGTH_SEC, applyRecordToSong, decodeAnalysis, encodeAnalysis, keepCaches, matchRecord, mergeSongRecords, recordFromSong, recordSummary, slugFor, type AnalysisCache, type Fingerprint, type MatchProbe, type SongRecord } from './library';
import type { Analysis } from './analysis';
import { E, allSongData, songDataFor, type SongData } from './state';
import { songChannel } from './channel';
import { kfGestureHeld } from './kfView';
import { markProjectDirty, workspaceGeneration } from './projectStore';
import { applyTempoMap, clearTempoMap, fitTempoMap } from './tempoMap';
import { invoke, isNative } from '@/bridge/juce';
import { basename, fs, join, probe, readJson, safeFileName, writeJson, type FsEntry, type FsStat } from '@/persist/fs';
import { resolveHome, songsDir } from '@/persist/prefs';
import { useApp, type Song } from '@/store/app';
import { log } from '@/log/log';

export interface LibraryEntry { record: SongRecord; dir: string; recordPath: string; audioMissing?: boolean }

/** A song as the library knows it (songIdentity.ts rule 1): its id and its audio's SHA-256 (null: not hashed yet). */
export interface SongIdentity { id: string; sha: string | null }

/**
 * A song.json the scan found but could not read — locked by a sync or a virus scan, an online-only file while the
 * computer is offline, an empty or damaged file — or, with `root`, the Songs folder itself. Whose record it is cannot
 * be told, so it holds back the songs it may be the record of (heldBack): no new folder is made for them, and their
 * record is not moved or re-keyed, until it reads. Every other song is not held back.
 */
export interface UnreadableRecord {
  /** the song.json — for the Songs folder itself, that folder */
  recordPath: string;
  /** its song folder (the Songs folder itself with `root`) */
  dir: string;
  /** the folder's name, as Explorer shows it */
  name: string;
  /** why, in plain words — shown by SHOW CHECK: locked by another program, access denied, online-only, empty, … */
  reason: string;
  /** what the computer answered — for the LOG only, never a SHOW CHECK finding */
  error?: string;
  /** whose record it may be, read from the folder's other files (song.json.bak, analysis.json, essentia.json) */
  hint?: { ids: string[]; shas: string[] };
  /** the Songs folder itself could not be read: it holds back every song the library has no record of */
  root?: boolean;
}

interface LibraryState {
  entries: LibraryEntry[];
  scannedAt: number;
  rev: number;
  /** false when the last scan could not read the Songs folder or a song.json in it (rootUnreadable, unreadable) */
  complete: boolean;
  /** the Songs folder itself could not be stat'ed or listed: whose records are there cannot be told at all */
  rootUnreadable: UnreadableRecord | null;
  /** the song.json files the last scan found but could not read */
  unreadable: UnreadableRecord[];
}
export const useLibrary = create<LibraryState>(() => ({ entries: [], scannedAt: 0, rev: 0, complete: true, rootUnreadable: null, unreadable: [] }));

const bump = () => useLibrary.setState((s) => ({ rev: s.rev + 1 }));
let scanning: Promise<LibraryEntry[]> | null = null;

/**
 * The index's write clock: putEntry and retireRecord stamp the folder they change (touchedAt). A scan that read a folder
 * before such a change — its read was older than the write — keeps the index's entry for it, not its own read: a scan
 * that read a folder a relink then retired once put its old record back into the index, and the activation's cache
 * stamp wrote song.json back into the retired folder.
 */
let writeSeq = 0;
const touchedAt = new Map<string, number>();
const touch = (dir: string) => { touchedAt.set(dir, ++writeSeq); };

/** Plain words for why a file could not be read (SHOW CHECK shows them; the computer's own text goes to the LOG). */
function plainReason(e: unknown): string {
  const m = String((e as Error)?.message ?? e);
  if (/EBUSY|in use|being used|locked|sharing violation/i.test(m)) return 'locked by another program (a sync or a virus scan)';
  if (/EACCES|EPERM|access is denied|permission/i.test(m)) return 'access denied';
  if (/cloud|online-only|not available offline|0x8007016a|offline/i.test(m)) return 'online-only — not downloaded to this computer';
  return 'it could not be read';
}

/** A song.json read for the scan: its record, nothing (no file there, or JSON that is no song record — as before), or why it could not be read. */
async function readRecord(path: string): Promise<{ rec?: SongRecord; reason?: string; error?: string }> {
  let text: string;
  try { text = await fs().readText(path); } catch (e) {
    // there (or not known to be absent: a stat that failed too), but not read — whose record it is, is unknown
    if ((await probe(path)) === false) return {};
    return { reason: plainReason(e), error: (e as Error)?.message || String(e) };
  }
  if (!text.trim()) return { reason: 'it is empty (0 bytes)' };
  let rec: SongRecord | null;
  try { rec = JSON.parse(text) as SongRecord | null; } catch { return { reason: 'it is not valid JSON (damaged, or written only in part)' }; }
  return rec && typeof rec === 'object' && typeof rec.id === 'string' && rec.fingerprint ? { rec } : {};
}

/**
 * What hintFor read for a folder this session: read once while its song.json stays unreadable (a library of online-only
 * folders offline would read three more files per folder on every scan), forgotten once the song.json reads.
 */
const hints = new Map<string, UnreadableRecord['hint']>();

/** Whose record an unreadable song.json may be: the ids and fingerprints its folder's other files name. */
async function hintFor(dir: string): Promise<UnreadableRecord['hint']> {
  if (hints.has(dir)) return hints.get(dir);
  const hint = await readHint(dir);
  hints.set(dir, hint);
  return hint;
}

async function readHint(dir: string): Promise<UnreadableRecord['hint']> {
  const ids: string[] = [];
  const shas: string[] = [];
  const add = (id: unknown, sha: unknown) => { if (typeof id === 'string' && id) ids.push(id); if (typeof sha === 'string' && sha) shas.push(sha); };
  const bak = await readJson<Partial<SongRecord>>(join(dir, `${SONG_RECORD_FILE}.bak`));
  if (bak) add(bak.id, bak.fingerprint?.sha256);
  const an = await readJson<Partial<AnalysisCache>>(join(dir, ANALYSIS_CACHE_FILE));
  if (an) add(an.id, an.sha256);
  const { ESS_FILE } = await import('./essentia');
  const ess = await readJson<{ tag?: unknown }>(join(dir, ESS_FILE));
  if (ess) add(undefined, ess.tag);
  return ids.length || shas.length ? { ids: [...new Set(ids)], shas: [...new Set(shas)] } : undefined;
}

/** The Songs folder itself, unreadable — `root` '' when not even the StruKture home it is in could be found. */
const rootRecord = (root: string, e: unknown): UnreadableRecord => ({ recordPath: root, dir: root, name: basename(root) || 'Songs', reason: root ? plainReason(e) : 'the StruKture home folder could not be found', error: (e as Error)?.message || String(e), root: true });

/** Scan Songs\*\song.json (cached for 5 s unless `force`). */
export function libraryIndex(force = false): Promise<LibraryEntry[]> {
  if (scanning) return scanning;
  const s = useLibrary.getState();
  if (!force && s.scannedAt && performance.now() - s.scannedAt < 5000) return Promise.resolve(s.entries);
  scanning = (async () => {
    const since = writeSeq;
    const entries: LibraryEntry[] = [];
    const unreadable: UnreadableRecord[] = [];
    let rootUnreadable: UnreadableRecord | null = null;
    let root = '';
    try {
      const home = await resolveHome();
      root = songsDir(home);
      const f = fs();
      let st: FsStat | null = null;
      try { st = await f.stat(root); } catch (e) { rootUnreadable = rootRecord(root, e); }
      if (st?.isDir) {
        let list: FsEntry[] = [];
        try { list = await f.list(root); } catch (e) { rootUnreadable = rootRecord(root, e); }
        for (const e of list) {
          if (!e.isDir) continue;
          const recordPath = join(e.path, SONG_RECORD_FILE);
          const read = await readRecord(recordPath);
          if (read.rec) { entries.push({ record: read.rec, dir: e.path, recordPath }); hints.delete(e.path); }
          else if (read.reason) unreadable.push({ recordPath, dir: e.path, name: e.name, reason: read.reason, error: read.error, hint: await hintFor(e.path) });
        }
      }
    } catch (e) {
      rootUnreadable = rootRecord(root, e);
      log('warn', 'library', `scan · ${(e as Error).message}`);
    }
    // a folder a write changed while this scan ran: the index's entry for it is newer than this read (or it was retired)
    const changed = (dir: string) => (touchedAt.get(dir) ?? 0) > since;
    const held = useLibrary.getState().entries.filter((e) => changed(e.dir));
    const listed = [...entries.filter((e) => !changed(e.dir)), ...held].sort(byTitleThenDir);
    for (const e of entries) if (!changed(e.dir)) retiredDirs.delete(e.dir); // a song.json there again (put back by hand): a folder like any other
    const unread = unreadable.filter((u) => !changed(u.dir));
    noteTwins(listed);
    noteUnreadable(rootUnreadable, unread);
    useLibrary.setState((st) => ({ entries: listed, scannedAt: performance.now(), complete: !rootUnreadable && !unread.length, rootUnreadable, unreadable: unread, rev: st.rev + 1 }));
    return listed;
  })().finally(() => { scanning = null; });
  return scanning;
}

export function libraryEntries(): LibraryEntry[] {
  return useLibrary.getState().entries;
}

/** The index order: by title, then by folder — the same order whatever was written last. */
const byTitleThenDir = (a: LibraryEntry, b: LibraryEntry) => a.record.title.localeCompare(b.record.title) || a.dir.localeCompare(b.dir);
/** Of the folders holding one record, the one used: the path that sorts first — not the title (it changes), not the write order. */
const firstByDir = (list: LibraryEntry[]): LibraryEntry | null => list.reduce<LibraryEntry | null>((best, e) => (!best || e.dir.localeCompare(best.dir) < 0 ? e : best), null);

/**
 * The record of a song identity (songIdentity.ts rule 3): under its id AND of its bytes. A song not hashed yet takes the
 * one record under its id — none when records of different audio share it (only a leftover of an older build does).
 * Two folders holding the same record (twins: an Explorer copy kept as a backup, a folder an older build made beside a
 * song.json it could not read) are one song's: always the one whose path sorts first (firstByDir), so every write, cache
 * and AS capture of the song stays in one folder — the index's order (it follows the titles) never decides it.
 */
export function recordFor(id: string, sha: string | null | undefined): LibraryEntry | null {
  const under = libraryEntries().filter((e) => e.record.id === id);
  if (sha) return firstByDir(under.filter((e) => e.record.fingerprint?.sha256 === sha));
  const shas = new Set(under.map((e) => e.record.fingerprint?.sha256 || ''));
  return shas.size === 1 && (under.length === 1 || !shas.has('')) ? firstByDir(under) : null;
}

/** Twin folders already named in the LOG: once per record and set of folders a session. */
const twinsSaid = new Set<string>();

/** One LOG line per record held by more than one folder (twins): the folder used, and the one(s) left alone. */
function noteTwins(entries: LibraryEntry[]): void {
  const byPair = new Map<string, LibraryEntry[]>();
  for (const e of entries) {
    const sha = e.record.fingerprint?.sha256;
    if (!sha) continue;
    const key = `${e.record.id}\n${sha}`;
    byPair.set(key, [...(byPair.get(key) ?? []), e]);
  }
  for (const [pair, list] of byPair) {
    if (list.length < 2) continue;
    const dirs = list.map((e) => e.dir).sort((a, b) => a.localeCompare(b));
    const said = `${pair}\n${dirs.join('\n')}`;
    if (twinsSaid.has(said)) continue;
    twinsSaid.add(said);
    const rest = dirs.slice(1);
    log('warn', 'library', `"${list[0].record.title}" · ${dirs.length} library folders hold the same song's record (${list[0].record.id}) — ${dirs[0]} is used, ${rest.join(', ')} ${rest.length === 1 ? 'is' : 'are'} left alone`);
  }
}

/** Unreadable files already named in the LOG: once per path and reason a session. */
const unreadableSaid = new Set<string>();

/** One LOG warn per song.json the scan could not read (or for the Songs folder itself): the full path, why, and what it holds back. */
function noteUnreadable(root: UnreadableRecord | null, list: readonly UnreadableRecord[]): void {
  for (const u of root ? [root, ...list] : list) {
    const said = `${u.recordPath}\n${u.reason}`;
    if (unreadableSaid.has(said)) continue;
    unreadableSaid.add(said);
    const why = `${u.reason}${u.error ? ` · ${u.error}` : ''}`;
    log('warn', 'library', u.root
      ? `the Songs folder cannot be read — ${u.recordPath || 'the StruKture home'} (${why}): until it can, no new song folder is made (a song's record, analysis and AS capture are not kept) and no record is moved or re-keyed, so no song gets a second folder`
      : `${u.recordPath} cannot be read (${why}) — until it can, a song whose record it may be (one titled like "${u.name}"${u.hint ? `, or of the id or audio its folder's other files name` : ''}) gets no new song folder, and its record is not moved or re-keyed; every other song is not held back`);
  }
}

/**
 * The unreadable song.json files that may be the record of a song with these titles, ids or fingerprints: a folder
 * named for one of the titles as slugFor names folders (its safeFileName, or `<that> (…)`, in any case), or one whose
 * other files name one of the ids or fingerprints (UnreadableRecord.hint). The Songs folder itself unreadable holds
 * back everything. Empty: nothing the library cannot read is this song's — it gets its folder, its relink and its
 * re-key as if the library were read in full.
 */
export function heldBack(titles: readonly (string | null | undefined)[], ids: readonly (string | null | undefined)[], shas: readonly (string | null | undefined)[] = []): UnreadableRecord[] {
  const L = useLibrary.getState();
  if (L.rootUnreadable) return [L.rootUnreadable];
  if (!L.unreadable.length) return [];
  const bases = [...new Set(titles.filter((t): t is string => !!t).map((t) => safeFileName(t, 'Untitled song').toLowerCase()))];
  const idSet = new Set(ids.filter((i): i is string => !!i));
  const shaSet = new Set(shas.filter((s): s is string => !!s));
  return L.unreadable.filter((u) => {
    const n = u.name.toLowerCase();
    if (bases.some((b) => n === b || (n.startsWith(`${b} (`) && n.endsWith(')')))) return true;
    return !!u.hint && (u.hint.ids.some((i) => idSet.has(i)) || u.hint.shas.some((s) => shaSet.has(s)));
  });
}

/**
 * What holds a song back, for a LOG line: each file with its reason (the computer's own text is in the scan's LOG
 * line). `whose`: what the file may be ('its record', 'this file\'s record').
 */
export function heldBackWhy(held: readonly UnreadableRecord[], whose = 'its record'): string {
  const root = held.find((u) => u.root);
  if (root) return `the song library could not be read in full — ${root.dir ? `the Songs folder itself (${root.dir}: ${root.reason})` : root.reason}`;
  const files = held.map((u) => `${u.recordPath} (${u.reason})`).join(', ');
  return held.length === 1 ? `a song.json in the song library that cannot be read may be ${whose} — ${files}` : `${held.length} song.json files in the song library that cannot be read may be ${whose} — ${files}`;
}

/**
 * The unreadable files that hold back the set song `id` — the ones makeSongDir would refuse its folder for (its title,
 * its id, its fingerprint); none for a song the library has a record of (it has its folder) or not in the set.
 */
export function heldBackFor(id: string): UnreadableRecord[] {
  const song = useApp.getState().songs.find((s) => s.id === id);
  if (!song) return [];
  const sha = song.fingerprint?.sha256 || null;
  if (recordFor(id, sha)) return [];
  return heldBack([song.name], [id], [sha]);
}

/** The files the last scan could not read (the Songs folder itself first, when it is one of them). */
export function unreadableRecords(): UnreadableRecord[] {
  const L = useLibrary.getState();
  return L.rootUnreadable ? [L.rootUnreadable, ...L.unreadable] : [...L.unreadable];
}

/** tests: forget what this session's LOG already said and when makeSongDir last forced a scan */
export function resetLibraryGateForTest(): void {
  unreadableSaid.clear();
  twinsSaid.clear();
  hints.clear();
  gateScanAt = -Infinity;
  keptElsewhere.clear();
  unrestored.clear();
  queued.clear();
}

/** The identity of the set song `id`; null when no song of the set has that id. */
export function identityOf(id: string): SongIdentity | null {
  const song = useApp.getState().songs.find((s) => s.id === id);
  return song ? { id, sha: song.fingerprint?.sha256 || null } : null;
}

/** The library record of the set song `id` — the one of its identity (recordFor); null for an id no song of the set has. */
export function songEntry(id: string): LibraryEntry | null {
  const who = identityOf(id);
  return who ? recordFor(who.id, who.sha) : null;
}

/** A record under `id` of other audio than `sha`: a leftover of an older build's relink, whose folder is never this song's. */
function otherAudioUnder(id: string, sha: string | null): LibraryEntry | null {
  return sha ? libraryEntries().find((e) => e.record.id === id && !!e.record.fingerprint?.sha256 && e.record.fingerprint.sha256 !== sha) || null : null;
}

/** A record of these bytes (under any id) — of twin folders, the one recordFor uses. */
export function findBySha(sha256: string): LibraryEntry | null {
  const hit = libraryEntries().find((e) => e.record.fingerprint?.sha256 === sha256);
  return hit ? recordFor(hit.record.id, sha256) : null;
}

export function findByPath(path: string): LibraryEntry | null {
  return matchRecord(libraryEntries(), { path });
}

export function findMatch(probe: MatchProbe): LibraryEntry | null {
  return matchRecord(libraryEntries(), probe);
}

/** Folders made for an identity whose record is not on disk yet (its analysis cache can be written before it): one per identity. */
const madeDirs = new Map<string, string>();
const pairKey = (who: SongIdentity) => `${who.id}\n${who.sha ?? ''}`;
let making: Promise<unknown> = Promise.resolve();
/** when makeSongDir last forced a full scan: at most one per GATE_SCAN_MS from that gate (a refusal is not a reason to read 300 files on every write) */
let gateScanAt = -Infinity;
const GATE_SCAN_MS = 10000;

/**
 * Songs of the set whose record is under another id the project open could not re-key it from (project.ts: the stored
 * id was another song's in the set, a damaged file): identity → where the record is. No folder is made for them this
 * session — the record is theirs, and a folder for the new id would be a second one.
 */
const keptElsewhere = new Map<string, { id: string; dir: string }>();

/** Project open: the songs whose record stays under another id this session (replaces the last open's list). */
export function noteRecordsKeptElsewhere(list: readonly { who: SongIdentity; from: string; dir: string }[]): void {
  keptElsewhere.clear();
  for (const k of list) keptElsewhere.set(pairKey(k.who), { id: k.from, dir: k.dir });
}

/**
 * A new folder for a song the library has no record of (rule 4) — never for one whose record may be in a song.json the
 * scan could not read (heldBack: its title, its id, its fingerprint; first one forced scan, at most one per
 * GATE_SCAN_MS from here), nor while the Songs folder itself cannot be read: a second folder would split the song's
 * files. Every other song gets its folder. One at a time, so two writes for the same song (the analysis cache and the
 * record) or two songs of the same title never race to the same name.
 */
function makeSongDir(who: SongIdentity, title: string): Promise<string> {
  const run = making.catch(() => undefined).then(async () => {
    const known = madeDirs.get(pairKey(who)) ?? recordFor(who.id, who.sha)?.dir;
    if (known) return known;
    const elsewhere = keptElsewhere.get(pairKey(who));
    if (elsewhere) throw new Error(`its library record is in ${elsewhere.dir} under the id ${elsewhere.id}, which the show's open could not re-key — no second folder is made for it; open the show again`);
    let held = heldBack([title], [who.id], [who.sha]);
    if (held.length && performance.now() - gateScanAt >= GATE_SCAN_MS) {
      gateScanAt = performance.now();
      await libraryIndex(true);
      const found = recordFor(who.id, who.sha)?.dir;
      if (found) return found;
      held = heldBack([title], [who.id], [who.sha]);
    }
    if (held.length) throw new Error(`${heldBackWhy(held)} — no folder is made for this song until ${held.length === 1 ? 'that file' : 'those files'} can be read, so it never gets a second one`);
    const home = await resolveHome();
    const root = songsDir(home);
    const f = fs();
    await f.mkdir(root).catch(() => undefined);
    const taken = (await f.list(root)).filter((e) => e.isDir).map((e) => e.name);
    const dir = join(root, slugFor(title, who.id, taken));
    await f.mkdir(dir);
    madeDirs.set(pairKey(who), dir);
    for (const fn of folderListeners) { try { fn(who, dir); } catch { /* a listener never blocks a folder */ } }
    const other = otherAudioUnder(who.id, who.sha);
    if (other) log('warn', 'library', `"${title}" · the library's record under its id ${who.id} is of other audio — left alone (${other.dir}); this song's record goes in its own folder (${dir})`);
    return dir;
  });
  making = run;
  return run;
}

const folderListeners = new Set<(who: SongIdentity, dir: string) => void>();
/** A new song folder was made (BACKUP [0.43.0]: a folder made while this computer stands by is the copy's own). */
export function onSongFolderMade(fn: (who: SongIdentity, dir: string) => void): () => void {
  folderListeners.add(fn);
  return () => { folderListeners.delete(fn); };
}

/**
 * BACKUP [0.43.0]: the folder of a song this computer has no record of, made for the copy now — by the same rule as any
 * new song folder (makeSongDir: the identity's own slug, never one a song.json the library cannot read may be the record
 * of). The copy names files inside it; a song with a record here keeps its own folder, which the copy never writes.
 */
export async function songFolderForCopy(who: SongIdentity, title: string): Promise<string> {
  await libraryIndex();
  if (recordFor(who.id, who.sha)) throw new Error('the song has a folder of its own on this computer');
  return makeSongDir(who, title);
}

// ---------- BACKUP's library rule [0.43.0] ----------

export type QueuedWrite = 'record' | 'analysis' | 'audioCache' | 'tcCache';
/** writes a STANDBY held back from a song folder that existed before the copy: song id → what */
const queued = new Map<string, Set<QueuedWrite>>();

/** May this write go into the song's library folder now (backupHooks.libraryWrite)? 'queue' remembers it for later. */
function mayWrite(id: string, kind: QueuedWrite): boolean {
  let w: 'write' | 'queue' | 'skip' = 'write';
  try { w = backupHooks.libraryWrite(id, kind === 'tcCache' ? 'audioCache' : kind); } catch { w = 'write'; }
  if (w === 'write') return true;
  if (w === 'queue') { const s = queued.get(id) ?? new Set<QueuedWrite>(); s.add(kind); queued.set(id, s); }
  return false;
}

/** The writes waiting (BACKUP's readiness and tests). */
export function queuedLibraryWrites(): { id: string; kinds: QueuedWrite[] }[] {
  return [...queued].map(([id, s]) => ({ id, kinds: [...s] }));
}

/**
 * Write what a STANDBY held back (backupFiles' watcher: LIVE and stopped for 2 s, or BACKUP off). Each write asks the
 * rule again, so one that still may not go waits again; a song no longer in the set is dropped. Returns how many went.
 */
export async function flushQueuedLibraryWrites(): Promise<number> {
  const list = [...queued];
  queued.clear();
  let n = 0;
  for (const [id, kinds] of list) {
    if (!useApp.getState().songs.some((s) => s.id === id)) continue;
    for (const k of kinds) {
      const ok = k === 'record' ? !!(await writeSongRecord(id)) : k === 'analysis' ? await writeAnalysisCache(id) : k === 'audioCache' ? await writeAudioCache(id) : await writeTimecodeCache(id);
      if (ok) n++;
    }
  }
  return n;
}

/**
 * The song's library folder: the one of its record (songEntry), else a fresh slug folder (makeSongDir — refused for a
 * song an unreadable song.json may be the record of).
 */
export async function songDirFor(id: string, title: string): Promise<string> {
  await libraryIndex();
  const who = identityOf(id) ?? { id, sha: null };
  const own = recordFor(who.id, who.sha);
  return own ? own.dir : makeSongDir(who, title);
}

function fingerprintFor(id: string): Fingerprint | null {
  const song = useApp.getState().songs.find((s) => s.id === id);
  if (song?.fingerprint) return song.fingerprint;
  const entry = recordFor(id, null);
  return entry ? entry.record.fingerprint : null;
}

/**
 * Songs whose relink could not merge into the library's record for their new audio (relinkSongRecord): that record
 * still holds another show's work, and the song's next record write keeps it as song.json.bak before replacing it.
 */
const unmerged = new Set<string>();

/**
 * Songs added to the set while song.json files could not be read (noteUnrestored): their record may be one of those,
 * so nothing of it was restored. Identity → the folders unreadable then ('*': the Songs folder itself). The first write
 * that finds the song's record in one of them merges the two (writeRecordNow) instead of writing the song's work over a
 * record it never read — another show's notes, keys and cues.
 */
const unrestored = new Map<string, Set<string>>();

/** A song was added and its record restored nothing while the library had unreadable song.json files (engine/songs.ts, importQueue). */
export function noteUnrestored(who: SongIdentity): void {
  const L = useLibrary.getState();
  if (!who.sha || (!L.rootUnreadable && !L.unreadable.length)) return;
  unrestored.set(pairKey(who), new Set(L.rootUnreadable ? ['*'] : L.unreadable.map((u) => u.dir)));
}

/**
 * The open show closes (project.ts resetWorkspace): the songs it added while their records could not be read leave
 * with it. Kept, the next show's song of the same identity — with its own work from its .struk — had the late record
 * merged into it at its first record write, mid-show, and was marked unsaved for work it never asked for.
 */
export function forgetUnrestored(): void {
  unrestored.clear();
}

/**
 * False when the set song under the record's id is of other audio than the record (true when either is unknown): a
 * guard for entries handed in from outside songEntry — the record's analysis is not of that song's bytes, and its
 * notes, lanes and cues are another song's.
 */
function ofSongsAudio(entry: LibraryEntry): boolean {
  const sha = useApp.getState().songs.find((s) => s.id === entry.record.id)?.fingerprint?.sha256;
  return !sha || !entry.record.fingerprint?.sha256 || entry.record.fingerprint.sha256 === sha;
}

/** The record queue: the last song.json write asked for (inRecordTurn). */
let recordTurn: Promise<unknown> = Promise.resolve();

/**
 * Every song.json write, one at a time: writeSongRecord's look-up-merge-write, relinkSongRecord, rekeySongRecord and
 * patchSongRecord (the audio, timecode and spectrogram stamps, after their long writes). Each looks its record up again
 * when its turn comes — so none writes a record object another write replaced while it waited (the spectrogram's stamp
 * after a multi-megabyte write once put the earlier notes back over the 3 s write's, or a song.json back into a folder a
 * relink had retired). An op never waits on this queue from inside its own turn (it would wait on itself: the ops call
 * each other's unqueued bodies, never the queued ones); makeSongDir keeps its own chain and never waits on this one.
 */
function inRecordTurn<T>(op: () => Promise<T>): Promise<T> {
  const run = recordTurn.catch(() => undefined).then(op);
  recordTurn = run;
  return run;
}

/**
 * Write (or refresh) `song.json` for a song in the set — into the folder of its own record (songEntry), never into one
 * holding another identity's, and into a new folder only when no song.json the library cannot read may be the song's
 * (makeSongDir). Skipped for songs without a fingerprint. The song, its fingerprint and its work are taken when it is
 * asked for, before its turn in the record queue: removeSong writes the record of the song it then takes out of the
 * set. Its record is looked up in the turn. `failed` hears why, when it is not written (removeSong says it).
 */
export function writeSongRecord(id: string, failed?: (why: string) => void): Promise<LibraryEntry | null> {
  const song = useApp.getState().songs.find((s) => s.id === id);
  if (!song) { failed?.('the song is not in the set'); return Promise.resolve(null); }
  const fp = fingerprintFor(id);
  if (!fp) { failed?.('the song has no fingerprint'); return Promise.resolve(null); }
  if (!mayWrite(id, 'record')) { failed?.('this computer is STANDBY (BACKUP): its song folder is written once it is LIVE'); return Promise.resolve(null); }
  const d = songDataFor(id);
  return inRecordTurn(() => writeRecordNow(song, d, fp, failed));
}

async function writeRecordNow(song: Song, d: SongData, fp: Fingerprint, failed?: (why: string) => void): Promise<LibraryEntry | null> {
  const id = song.id;
  const who: SongIdentity = { id, sha: fp.sha256 || null };
  try {
    await libraryIndex();
    const held = recordFor(who.id, who.sha);
    const dir = held?.dir ?? await makeSongDir(who, song.name);
    const prev = held ?? recordFor(who.id, who.sha); // makeSongDir's forced scan may have found it
    const recordPath = join(dir, SONG_RECORD_FILE);
    const own = recordFromSong(song, d, fp);
    // added while its record could not be read: this is the first look at it — merged, never written over unread
    const late = lateRecord(who, prev, dir);
    const rec = late ? mergeSongRecords(own, prev!.record) : keepCaches(own, prev?.dir === dir ? prev.record : undefined);
    const backup = late || unmerged.has(id);
    await writeJson(recordPath, rec, backup);
    if (late) restoreLate(song, rec, dir);
    else if (backup) log('info', 'library', `"${song.name}" · the library's earlier record for this audio kept as ${SONG_RECORD_FILE}.bak (${dir})`);
    unmerged.delete(id);
    const entry: LibraryEntry = { record: rec, dir, recordPath };
    putEntry(entry);
    return entry;
  } catch (e) {
    const why = (e as Error).message;
    log('warn', 'library', `"${song.name}" · record not written · ${why}`);
    failed?.(why);
    return null;
  }
}

/**
 * Whether `prev`, the record a write found for a song noted by noteUnrestored, is one of the records it could not read
 * when it was added: in a folder unreadable then. Folders that read now and hold another song's record are crossed off;
 * once none is left the song is an ordinary one again.
 */
function lateRecord(who: SongIdentity, prev: LibraryEntry | null, dir: string): boolean {
  const key = pairKey(who);
  const dirs = unrestored.get(key);
  if (!dirs) return false;
  const late = !!prev && prev.dir === dir && (dirs.has(prev.dir) || dirs.has('*'));
  const still = new Set(useLibrary.getState().unreadable.map((u) => u.dir));
  for (const d of [...dirs]) if (d === '*' ? !useLibrary.getState().rootUnreadable : !still.has(d)) dirs.delete(d);
  if (late || !dirs.size) unrestored.delete(key);
  return late;
}

/** The record a late write merged (lateRecord): its work comes back into the song, the LOG says so, the show is marked unsaved. */
function restoreLate(song: Song, rec: SongRecord, dir: string): void {
  log('info', 'library', `"${song.name}" · its library record could not be read when the song was added — now merged with the work since (that work wins where it has any), the record as it was kept as ${SONG_RECORD_FILE}.bak (${dir}) · ${recordSummary(rec)}`);
  if (!useApp.getState().songs.some((s) => s.id === song.id)) return;
  const d = songDataFor(song.id);
  applyRecordToSong(rec, d);
  markProjectDirty('project');
  if (E.songId !== song.id) return;
  // the engine holds the song's arrays themselves, and new ones came in: the panels edit those from here on
  E.notes = d.notes; E.kfTracks = d.kfTracks; E.paramGroups = d.paramGroups; E.kfGroups = d.kfGroups ??= []; E.cues = d.cues;
  if (E.kfSoloGroup && !E.kfGroups.some((g) => g.id === E.kfSoloGroup)) E.kfSoloGroup = null;
  if (d.analysis) {
    const map = fitTempoMap(d.tempoMap, d.analysis.dur);
    if (map) applyTempoMap(d.analysis, map); else clearTempoMap(d.analysis);
    if (d.sections && d.sections !== d.analysis.sections) { d.analysis.sections.length = 0; d.analysis.sections.push(...d.sections); d.sections = d.analysis.sections; }
    useApp.getState().bumpAnalysis();
  }
  void Promise.all([import('./notes'), import('./keyframes'), import('./cues')]).then(([n, k, c]) => { n.bumpNotes(); k.bumpKeyframes(); c.bumpCues(); }).catch(() => undefined);
}

/** Write `analysis.json` next to the record (≈1 MB; pitch data is never cached). */
export async function writeAnalysisCache(id: string): Promise<boolean> {
  const song = useApp.getState().songs.find((s) => s.id === id);
  const d = songDataFor(id);
  const fp = fingerprintFor(id);
  if (!song || !d.analysis || !fp) return false;
  if (!mayWrite(id, 'analysis')) return false;
  try {
    const dir = await songDirFor(id, song.name);
    await writeJson(join(dir, ANALYSIS_CACHE_FILE), encodeAnalysis(d.analysis, id, fp.sha256, song.channel));
    log('info', 'library', `"${song.name}" · analysis cached → ${dir}`);
    return true;
  } catch (e) {
    log('warn', 'library', `"${song.name}" · analysis cache not written · ${(e as Error).message}`);
    return false;
  }
}

/** Read and decode a song's cached analysis (null when absent, stale or for other bytes — the record's, or the song's: ofSongsAudio). */
export async function readAnalysisCache(entry: LibraryEntry, channel: string | undefined = entry.record.channel): Promise<Analysis | null> {
  if (!entry.record.analysisCache || !ofSongsAudio(entry)) return null;
  const path = join(entry.dir, entry.record.analysisCache.file || ANALYSIS_CACHE_FILE);
  const c = (await readJsonFast<AnalysisCache>(path)) ?? (await readJson<AnalysisCache>(path));
  return decodeAnalysis(c, entry.record.fingerprint?.sha256, channel);
}

/**
 * Restore a song's work (and cached analysis) from the library into its
 * engine data. Returns the entry when something was restored — only from the
 * record of the song's own identity (songEntry), never one of other audio.
 */
export async function restoreFromLibrary(id: string): Promise<LibraryEntry | null> {
  const show = workspaceGeneration();
  await libraryIndex();
  // (another show opened meanwhile: its song of that id came with its own work)
  if (workspaceGeneration() !== show) return null;
  const entry = songEntry(id);
  if (!entry) {
    const who = identityOf(id);
    const other = who && otherAudioUnder(id, who.sha);
    if (other) log('warn', 'library', `"${other.record.title}" · not restored into the song — the library's record under its id ${id} is of other audio (${other.dir})`);
    return null;
  }
  const d = songDataFor(id);
  applyRecordToSong(entry.record, d);
  if (!d.analysis) {
    const A = await readAnalysisCache(entry);
    if (A) d.analysis = A;
  }
  return entry;
}

const pending = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * How soon a record write held back by a KEYFRAMES gesture looks again for the pointer to have let go — the .struk
 * autosave's own look (project.ts AUTOSAVE_HELD_POLL_MS, which this module cannot import: project.ts sits outside the
 * engine's import cycle, and an import from here would pull it in).
 */
export const SONG_RECORD_HELD_POLL_MS = 300;

/**
 * Debounced record write after song edits (3 s). Not while a KEYFRAMES pointer gesture is held (kfView.kfGestureHeld —
 * a key drag, a marquee, a DRAW stroke, a bend, a box stretch, a lane resize, the BEND slider's thumb): it looks again
 * every SONG_RECORD_HELD_POLL_MS and writes once the pointer lets go, as the .struk autosave does. A gesture writes into
 * the keys as the hand moves and marks nothing unsaved until it lets go — let go where it began, or taken back by
 * Ctrl+Z, it gives its step back with no mark at all — so the record written under the hand kept the keys it was
 * passing through, the .struk saved after the release had nothing pending to rewrite it with, and restoreFromLibrary
 * (a relink, the same audio added again) brought those keys back into the song. flushSongRecords (a save, quit) still
 * writes at once. (kfGestureHeld is read when the timer fires: kfView is in the engine's import cycle.)
 */
export function scheduleSongRecordWrite(id: string, delayMs = 3000): void {
  const t = pending.get(id);
  if (t) clearTimeout(t);
  pending.set(id, setTimeout(() => {
    if (kfGestureHeld()) { scheduleSongRecordWrite(id, SONG_RECORD_HELD_POLL_MS); return; }
    pending.delete(id);
    void writeSongRecord(id);
  }, delayMs));
}

/** Flush every pending record write now (project save, quit). */
export async function flushSongRecords(): Promise<void> {
  const ids = [...pending.keys()];
  for (const t of pending.values()) clearTimeout(t);
  pending.clear();
  for (const id of ids) await writeSongRecord(id);
}

export function pendingSongRecords(): number {
  return pending.size;
}

/** A retired record (relinkSongRecord): a song that moved into another folder leaves its song.json under this name, which the scan does not read. */
export const RELINKED_RECORD_FILE = 'song.relinked.json';

/**
 * The song `toId` — until now the identity `from` — has a new identity (songIdentity.ts): Set list › Relink audio…
 * gave it new audio (engine/songs.ts relinkSong) — an explicit user action, the only one that may merge a folder into
 * another or retire it (a project open only re-keys a record in place: rekeySongRecord). The library finds a song's
 * folder by its identity, so the record follows the song:
 *  - the library has no record of the new identity: the folder of `from`'s record stays where it is (its name is the
 *    song's title, and the stems are recorded by their full path) and its song.json is written again under the new
 *    identity from the song's work in memory, the previous one kept as song.json.bak. Made from the same bytes (a legacy
 *    id taking its file's fingerprint), the caches stay; from other bytes, what was made of the old ones goes
 *    (removeAudioCaches).
 *  - it has one (these bytes are already in the library under this id): that folder becomes the song's — its caches
 *    are of these bytes — and its record merges with the song's (library.ts mergeSongRecords), the previous one kept as
 *    song.json.bak. The old folder is retired (retireRecord).
 * Only `from`'s own record moves (rule 3): a record of other audio under the old id or the new one is another identity's
 * and is not touched. The caller has already dropped from memory what does not survive the relink (stems of another
 * cut, the old spectrogram). Nothing moves while a song.json the library cannot read may be the record of either
 * identity (heldBack): it would end up beside a second one. Returns null when no record moved or merged — then nothing
 * in the library is the song's work, and relinkSong restores nothing over it. In the record queue's turn
 * (inRecordTurn): a stamp or record write asked for before it lands first, one asked for after finds the record where
 * it moved.
 */
export function relinkSongRecord(from: SongIdentity, toId: string): Promise<LibraryEntry | null> {
  const song = useApp.getState().songs.find((s) => s.id === toId);
  if (!song?.fingerprint) return Promise.resolve(null);
  const t = pending.get(from.id);
  if (t) { clearTimeout(t); pending.delete(from.id); } // a write waiting under the old id would find no song now; this one writes it
  return inRecordTurn(() => relinkRecordNow(from, toId));
}

/** The files that hold back a move of `from`'s record to (toId, sha): the song's title, both ids, both fingerprints. */
function moveHeldBack(title: string, from: SongIdentity, toId: string, sha: string | null): UnreadableRecord[] {
  return heldBack([title], [from.id, toId], [from.sha, sha]);
}

async function relinkRecordNow(from: SongIdentity, toId: string): Promise<LibraryEntry | null> {
  const song = useApp.getState().songs.find((s) => s.id === toId);
  const fp = song?.fingerprint;
  if (!song || !fp) return null;
  let merging: LibraryEntry | null = null;
  try {
    await libraryIndex();
    if (moveHeldBack(song.name, from, toId, fp.sha256).length) await libraryIndex(true);
    const held = moveHeldBack(song.name, from, toId, fp.sha256);
    if (held.length) { log('warn', 'library', `"${song.name}" · library record not moved — ${heldBackWhy(held)}`); return null; }
    const src = recordFor(from.id, from.sha);
    const has = recordFor(toId, fp.sha256);
    if (has && has === src) return has; // the same identity: nothing to move
    const into = has;
    if (!src && !into) return null;
    const own = recordFromSong(song, songDataFor(toId), fp);
    if (into) {
      merging = into;
      const rec = mergeSongRecords(own, into.record);
      await writeJson(into.recordPath, rec, true);
      const entry: LibraryEntry = { record: rec, dir: into.dir, recordPath: into.recordPath };
      putEntry(entry); // the merged record is on disk: the index has it, whatever the old folder does next
      merging = null;
      let retired = '';
      if (src) {
        try {
          await retireRecord(src, toId);
          putEntry(entry, src.dir);
          retired = ` · old folder retired (${src.dir})`;
        } catch (e) {
          log('warn', 'library', `"${song.name}" · old folder not retired — its song.json still lists the old id ${from.id} (${src.dir}) · ${(e as Error).message}`);
        }
      }
      log('info', 'library', `"${song.name}" · merged into the library's record for this audio (${into.dir}) · ${recordSummary(rec)}${retired}`);
      return entry;
    }
    const target = src!;
    const sameBytes = target.record.fingerprint?.sha256 === fp.sha256;
    const removed = sameBytes ? [] : await removeAudioCaches(target);
    const rec = keepCaches(own, target.record);
    await writeJson(target.recordPath, rec, true);
    const entry: LibraryEntry = { record: rec, dir: target.dir, recordPath: target.recordPath };
    putEntry(entry);
    log('info', 'library', `"${song.name}" · library record ${toId !== from.id ? `moved to the new id ${toId}` : 'updated for the new audio'} (${target.dir}) · ${sameBytes ? 'same audio: caches kept' : `other audio: ${removed.length ? `removed the old audio's ${removed.join(', ')}` : 'no caches of the old audio'}`}`);
    return entry;
  } catch (e) {
    log('warn', 'library', `"${song.name}" · library record not moved to the new audio — the song keeps its work, nothing is restored from the library · ${(e as Error).message}`);
    // the record it was to merge with still holds the other work: the song's next record write keeps it as song.json.bak
    if (merging) unmerged.add(toId);
    // the index lists what is on disk, not what a write that failed part-way left in memory (a record naming removed caches)
    await libraryIndex(true).catch(() => undefined);
    return null;
  }
}

/**
 * What became of a re-key (rekeySongRecord):
 *  - 'rekeyed': the record — and every copy of it in another folder — names the new id now (`entry`), or already did;
 *  - 'none': the library has no record of `from`: nothing to re-key, the song takes the new id with nothing behind it;
 *  - 'held': the library already has the new pair's record in another folder (`entry`) — an earlier open re-keyed the
 *    song there; nothing was written;
 *  - 'refused': a song.json the library cannot read may be the record of either pair (heldBack); nothing was written;
 *  - 'failed': the write did not go through (a locked or read-only song.json); the record is still under `from`.
 * After 'refused' or 'failed' the song's record is under its old id: project.ts gives it that id back.
 */
export interface Rekeyed { outcome: 'rekeyed' | 'none' | 'held' | 'refused' | 'failed'; entry: LibraryEntry | null; why?: string }

/**
 * A song of the same bytes takes a new id (songIdentity.ts settledIdFor): a project open settles a stored id that does
 * not name its bytes (project.ts loadProject), or + FROM LIBRARY adds a leftover record (engine/songs.ts
 * addFromLibrary). The record `from` names — under its id and of its bytes — is re-keyed where it is: only the `id`
 * field of its own song.json changes, and of a copy of it in another folder (twins: the copy stays a copy of the same
 * record, so recordFor keeps using the same folder and no copy is left behind under the old id). The previous song.json
 * is kept as song.json.bak only where no song.json.bak is there yet: an earlier build kept the record of other audio it
 * replaced there, and the re-key never writes over it. Nothing else of the folder is touched: its caches
 * (analysis.json, cache\, spectro.bin, essentia.json) are of the same bytes and are checked by the bytes and the
 * channel, never by the id; the AS capture takes the song's id when it loads; stems are recorded by their full path.
 * Never merges, retires or makes a folder. The copies go first and the folder used last: a copy that cannot be written
 * stops it before the song's own folder changes, and the copies already re-keyed are put back. In the record queue's
 * turn (inRecordTurn).
 */
export function rekeySongRecord(from: SongIdentity, toId: string): Promise<Rekeyed> {
  return inRecordTurn(() => rekeyRecordNow(from, toId));
}

/** Write a record under a new id into its own song.json (rekeyRecordNow): the .bak only when none is there. */
async function writeRekeyed(e: LibraryEntry, toId: string): Promise<LibraryEntry> {
  const rec: SongRecord = { ...e.record, id: toId };
  const bak = await probe(`${e.recordPath}.bak`);
  await writeJson(e.recordPath, rec, bak === false);
  const entry: LibraryEntry = { record: rec, dir: e.dir, recordPath: e.recordPath, audioMissing: e.audioMissing };
  putEntry(entry);
  return entry;
}

async function rekeyRecordNow(from: SongIdentity, toId: string): Promise<Rekeyed> {
  let title = from.id;
  try {
    await libraryIndex();
    const src = recordFor(from.id, from.sha);
    if (!src) return { outcome: 'none', entry: null };
    if (toId === from.id) return { outcome: 'rekeyed', entry: src };
    title = src.record.title || from.id;
    if (moveHeldBack(title, from, toId, from.sha).length) await libraryIndex(true);
    const held = moveHeldBack(title, from, toId, from.sha);
    if (held.length) {
      const why = heldBackWhy(held);
      log('warn', 'library', `"${title}" · library record not re-keyed to ${toId} — ${why} (${src.dir} is left as it is)`);
      return { outcome: 'refused', entry: null, why };
    }
    const now = recordFor(from.id, from.sha); // a forced scan made new entry objects
    if (!now) return { outcome: 'none', entry: null };
    const has = recordFor(toId, from.sha);
    if (has && has.dir !== now.dir) {
      log('warn', 'library', `"${title}" · library record not re-keyed to ${toId} — the library already has that song's record in another folder (${has.dir}); ${now.dir} is left as it is`);
      return { outcome: 'held', entry: has };
    }
    const copies = libraryEntries().filter((e) => e.record.id === from.id && e.record.fingerprint?.sha256 === from.sha && e.dir !== now.dir).sort((a, b) => a.dir.localeCompare(b.dir));
    const done: LibraryEntry[] = [];
    try {
      for (const c of copies) done.push(await writeRekeyed(c, toId));
      const entry = await writeRekeyed(now, toId);
      log('info', 'library', `"${title}" · library record re-keyed in its own folder: ${from.id} → ${toId} (${now.dir})${copies.length ? ` · and in ${copies.length === 1 ? 'its copy' : `its ${copies.length} copies`} (${copies.map((c) => c.dir).join(', ')})` : ''}`);
      return { outcome: 'rekeyed', entry };
    } catch (e) {
      // the song keeps its old id: the copies already re-keyed go back to it, so every folder still holds the record it finds
      for (const c of done) await writeRekeyed(c, from.id).catch((err: Error) => log('warn', 'library', `"${title}" · a copy of its library record could not be put back under ${from.id} (${c.dir}) · ${err.message}`));
      throw e;
    }
  } catch (e) {
    const why = (e as Error).message;
    log('warn', 'library', `"${title}" · library record not re-keyed to ${toId} · ${why}`);
    await libraryIndex(true).catch(() => undefined);
    return { outcome: 'failed', entry: null, why };
  }
}

/**
 * Name a cache in the song's record — the audio and timecode caches (writeAudioCache, writeTimecodeCache), the
 * spectrogram (spectroCache.ts) — once its file is down. In the record queue's turn the record of (id, sha) is looked up
 * again and gets `patch` only while it is still in `dir`, the folder the file was written into: gone, moved, re-keyed
 * or retired meanwhile, nothing is written (false). A record object taken before the cache's long write is never
 * written back — the record written is the one in the index when the turn comes, with `patch` on top.
 */
export function patchSongRecord(id: string, sha: string, dir: string, patch: Partial<SongRecord>): Promise<boolean> {
  // BACKUP [0.43.0]: a stamp is never queued (the cache is built again when next needed)
  let w: 'write' | 'queue' | 'skip' = 'write';
  try { w = backupHooks.libraryWrite(id, 'record'); } catch { w = 'write'; }
  if (w !== 'write') return Promise.resolve(false);
  return inRecordTurn(async () => {
    const entry = recordFor(id, sha);
    if (!entry || entry.dir !== dir || retiredDirs.has(dir)) return false;
    const rec: SongRecord = { ...entry.record, ...patch };
    await writeJson(entry.recordPath, rec);
    putEntry({ ...entry, record: rec });
    return true;
  });
}

// ---------- a long job's song (stems, lyrics) [0.64.0] ----------

/** A song as a job that takes minutes took it on: its identity, and its data in the show it was started in. */
export interface JobSong { id: string; sha: string | null; name: string; source: string; dur: number | null; data: SongData }
export function jobSong(song: Song): JobSong {
  return { id: song.id, sha: song.fingerprint?.sha256 ?? null, name: song.name, source: song.source, dur: song.dur, data: songDataFor(song.id) };
}

/**
 * The set-list row the results of a job go to, looked up when they are there: the song it was started for, under the id
 * it has by now, or the open show's own copy of it — the same audio (or the same cut relinked). -1: neither is there.
 */
export function rowOfJob(job: JobSong): number {
  return useApp.getState().songs.findIndex((s) => {
    const own = allSongData().get(s.id) === job.data;
    const sameFile = job.sha && s.fingerprint ? s.fingerprint.sha256 === job.sha : s.source === job.source;
    if (sameFile) return own || s.id === job.id;
    return own && s.dur != null && job.dur != null && Math.abs(s.dur - job.dur) <= SAME_LENGTH_SEC;
  });
}

/** Results for a song that is not in the open show any more: into its library record, where its show finds them. The open show is not touched. */
export async function keepInLibrary(job: JobSong, what: string, patch: Partial<SongRecord>): Promise<boolean> {
  let dir = '', why = 'the library has no record of it';
  try {
    const entry = job.sha ? recordFor(job.id, job.sha) : null;
    if (entry) {
      if (await patchSongRecord(job.id, job.sha!, entry.dir, patch)) dir = entry.dir;
      else why = `its record in ${entry.dir} could not be written now`;
    }
  } catch (e) { why = (e as Error).message; }
  log(dir ? 'info' : 'warn', 'library', `"${job.name}" · no longer in the open show — ${what} ${dir ? `are kept in its song library folder (${dir})` : `were not kept: ${why}`}`);
  return !!dir;
}

/**
 * Put an entry in the index in place of the one in its folder (and of the one in `retiredDir`). The folder now has a
 * record, so the index finds it by that record's identity: makeSongDir's note of having made it goes. Both folders are
 * stamped (touch): a scan under way keeps this, not what it read before.
 */
function putEntry(entry: LibraryEntry, retiredDir?: string): void {
  for (const [k, d] of madeDirs) if (d === entry.dir || d === retiredDir) madeDirs.delete(k);
  retiredDirs.delete(entry.dir);
  touch(entry.dir);
  if (retiredDir) touch(retiredDir);
  useLibrary.setState((s) => ({ entries: [...s.entries.filter((e) => e.dir !== entry.dir && e.dir !== retiredDir), entry].sort(byTitleThenDir), unreadable: s.unreadable.filter((u) => u.dir !== entry.dir), rev: s.rev + 1 }));
}

/**
 * Remove what a song folder holds made from its audio bytes — the analysis cache, the cached channels (cache\), the
 * spectrogram, the ESSENTIA analysis — when the song's bytes change (natively to the trash). Returns the names removed.
 */
async function removeAudioCaches(entry: LibraryEntry): Promise<string[]> {
  const { ESS_FILE } = await import('./essentia');
  const removed: string[] = [];
  for (const name of [entry.record.analysisCache?.file || ANALYSIS_CACHE_FILE, AUDIO_CACHE_DIR, entry.record.spectroCache?.file || SPECTRO_CACHE_FILE, ESS_FILE]) {
    const path = join(entry.dir, name);
    if ((await probe(path)) === false) continue;
    try { await fs().remove(path); removed.push(name); } catch (e) { log('warn', 'library', `${path} not removed · ${(e as Error).message}`); }
  }
  return removed;
}

/**
 * A record whose song now lives in another folder (relinkSongRecord): its song.json is set aside as
 * song.relinked.json, naming the id it went to, so the scan no longer lists it, and its caches go. The folder and the
 * rest of it stay: stems the song may still play, MIDI exports, an AS capture.
 */
async function retireRecord(entry: LibraryEntry, toId: string): Promise<void> {
  await removeAudioCaches(entry);
  await writeJson(join(entry.dir, RELINKED_RECORD_FILE), { ...entry.record, relinkedTo: toId });
  await fs().remove(entry.recordPath);
  retiredDirs.add(entry.dir);
  touch(entry.dir);
}

/**
 * Folders whose record was retired this session (retireRecord): patchSongRecord never writes a song.json into one —
 * a cache stamp whose file was still being written when the relink retired its folder. A scan that finds a song.json
 * there again, and read it after the retire (put back by hand), takes the folder off the list.
 */
const retiredDirs = new Set<string>();

export { bump as bumpLibrary };

/**
 * Read a JSON file through the host's file route — a fetch the browser streams and parses
 * itself — instead of a bridge call that hands a multi-megabyte string across the WebView
 * boundary (that path took seconds per song on a set list). Native only; null = fall back.
 */
export async function readJsonFast<T>(path: string): Promise<T | null> {
  if (!isNative()) return null;
  try {
    // registerDataFile, not registerAudioFile: the audio route needs an audio reader and refused
    // .json ("Unsupported audio format"), which silently sent every read down the bridge-string path
    const f = await invoke<{ ok?: boolean; url?: string }>('registerDataFile', [path]);
    if (!f?.ok || !f.url) return null;
    const res = await fetch(f.url);
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

// ── audio cache: the music channel as a 16-bit mono WAV in the song folder ──
export const AUDIO_CACHE_DIR = 'cache';

/** The cached mono file for the song's current channel, when the record has a matching one. */
export function audioCacheFor(song: Song): { path: string; entry: LibraryEntry } | null {
  const entry = recordFor(song.id, song.fingerprint?.sha256);
  const ac = entry?.record.audioCache;
  const ch = songChannel(song);
  if (!entry || !ac || ch === 'stereo' || ac.channel !== ch) return null;
  if (song.fingerprint?.sha256 && ac.sha256 && ac.sha256 !== song.fingerprint.sha256) return null;
  return { path: join(entry.dir, ac.file), entry };
}

/** Write the song's music channel as a 16-bit mono WAV into its folder (native, on a background thread) and record it. */
export async function writeAudioCache(id: string): Promise<boolean> {
  if (!isNative()) return false;
  const song = useApp.getState().songs.find((s) => s.id === id);
  if (!song || song.missing || !song.source || !song.fingerprint) return false;
  const ch = songChannel(song);
  if (ch === 'stereo') return false;
  if (cacheInflight.has(id)) return false;
  if (!mayWrite(id, 'audioCache')) return false;
  cacheInflight.add(id);
  try {
    await libraryIndex();
    const dir = await songDirFor(id, song.name);
    const file = `${AUDIO_CACHE_DIR}/music-${ch}-16.wav`;
    const t0 = performance.now();
    const r = await invoke<{ ok?: boolean; error?: string; bytes?: number }>('cacheSongAudio', [song.source, join(dir, file), ch === 'right' ? 1 : 0, 16]).catch((e: Error) => ({ ok: false, error: e.message, bytes: 0 }));
    if (!r?.ok) { log('warn', 'library', `"${song.name}" · audio cache not written · ${r?.error || 'unknown'}`); return false; }
    // only the stamp waits its turn (the file took seconds): into the record as it is now, while it is still in that folder
    const sha = song.fingerprint.sha256 || '';
    if (!(await patchSongRecord(id, sha, dir, { audioCache: { file, channel: ch, bits: 16, sha256: sha } }))) return false;
    log('info', 'library', `"${song.name}" · audio cached → ${join(dir, file)} (${Math.round((r.bytes || 0) / 1048576)} MB · ${((performance.now() - t0) / 1000).toFixed(1)} s)`);
    return true;
  } catch (e) {
    // no folder for a song an unreadable song.json may hold (songDirFor throws): the callers fire and forget, so it is said here
    log('warn', 'library', `"${song.name}" · audio cache not written · ${(e as Error).message}`);
    return false;
  } finally {
    cacheInflight.delete(id);
  }
}
const cacheInflight = new Set<string>();

/** The cached mono timecode side (the channel opposite the music) when the record has a matching one. */
export function tcCacheFor(song: Song): { path: string; entry: LibraryEntry; side: 'left' | 'right' } | null {
  const entry = recordFor(song.id, song.fingerprint?.sha256);
  const tc = entry?.record.tcCache;
  const ch = songChannel(song);
  if (!entry || !tc || ch === 'stereo') return null;
  const side: 'left' | 'right' = ch === 'left' ? 'right' : 'left';
  if (tc.channel !== side) return null;
  if (song.fingerprint?.sha256 && tc.sha256 && tc.sha256 !== song.fingerprint.sha256) return null;
  return { path: join(entry.dir, tc.file), entry, side };
}

/** Write the song's timecode side (the channel opposite the music) as a 16-bit mono WAV into its folder and record it. */
export async function writeTimecodeCache(id: string): Promise<boolean> {
  if (!isNative()) return false;
  const song = useApp.getState().songs.find((s) => s.id === id);
  if (!song || song.missing || !song.source || !song.fingerprint) return false;
  const ch = songChannel(song);
  if (ch === 'stereo') return false;
  const side: 'left' | 'right' = ch === 'left' ? 'right' : 'left';
  const key = `tc:${id}`;
  if (cacheInflight.has(key)) return false;
  if (!mayWrite(id, 'tcCache')) return false;
  cacheInflight.add(key);
  try {
    await libraryIndex();
    const dir = await songDirFor(id, song.name);
    const file = `${AUDIO_CACHE_DIR}/tc-${side}-16.wav`;
    const t0 = performance.now();
    const r = await invoke<{ ok?: boolean; error?: string; bytes?: number }>('cacheSongAudio', [song.source, join(dir, file), side === 'right' ? 1 : 0, 16]).catch((e: Error) => ({ ok: false, error: e.message, bytes: 0 }));
    if (!r?.ok) { log('warn', 'library', `"${song.name}" · timecode side not cached · ${r?.error || 'unknown'}`); return false; }
    const sha = song.fingerprint.sha256 || '';
    if (!(await patchSongRecord(id, sha, dir, { tcCache: { file, channel: side, bits: 16, sha256: sha } }))) return false;
    log('info', 'library', `"${song.name}" · timecode side cached → ${join(dir, file)} (${Math.round((r.bytes || 0) / 1048576)} MB · ${((performance.now() - t0) / 1000).toFixed(1)} s)`);
    return true;
  } catch (e) {
    log('warn', 'library', `"${song.name}" · timecode side not cached · ${(e as Error).message}`);
    return false;
  } finally {
    cacheInflight.delete(key);
  }
}
