/**
 * The song library's own copy of a song's original audio [0.66.1]: `Songs\<slug>\Source\<file name>`, under the name the
 * file had, named in song.json as `audioCopy`.
 *
 * The song goes on playing the file it was added from; the copy is there for when that file is moved, renamed or
 * deleted. Then the song's source becomes the copy (songs.ts: a project open, a song that loads, + FROM LIBRARY). A
 * file dropped from Explorer reaches the page with no path at all: its copy is the song's source from the start.
 *
 * A copy is made when a song is added or relinked (keepSourceCopy) and, for the songs of an import and those a show
 * already had, in the background while no show runs (keepSetCopies). Its bytes are checked against the song's fingerprint
 * before it takes its name, so a file bounced over since is never kept as the song's audio. Nothing here ever writes
 * over a file or deletes one: a relinked file of the same name is kept beside the old one, as `<name> (2)`.
 */
import { hooks as backupHooks } from './backupHooks';
import { useTransport } from './clock';
import { deckSyncEngaged } from './deckSyncState';
import { fillerRunning } from './fillers';
import { copyPathOf } from './library';
import type { LibraryEntry } from './libraryStore';
import { libraryIndex, patchSongRecord, recordFor, writeSongRecord } from './libraryStore';
import { markProjectDirty, suppressDirty, workspaceGeneration } from './projectStore';
import { tcChaseLocked } from './timecode';
import { basename, exists, extname, fs, join, safeFileName, type FsEntry } from '@/persist/fs';
import { useApp, type Song } from '@/store/app';
import { log } from '@/log/log';

export const SOURCE_DIR = 'Source';
/** Windows opens no path past 259 characters without the long-path prefix, and the host writes a slightly longer one first. */
const PATH_MAX = 250;
/** the name CREATE STEMS gives its own copy of a song's file, in the song's `source` folder */
const STEM_JOB_COPY = /^stem_separation_\w+_original\./i;
/** what a copy is called until it is whole and checked: one a quit cut short is no song's audio */
const CUT_SHORT = /^~[0-9a-f]{8}$|\.partial$/i;

/** One copy at a time: a folder of songs added at once never has the drive writing several. */
let turn: Promise<unknown> = Promise.resolve();
let sweep = 0;

/** May this computer write into the song's folder now? Not a STANDBY: the next open of the show makes the copy. */
function mayWrite(id: string): boolean {
  try { return backupHooks.libraryWrite(id, 'audioCache') === 'write'; } catch { return true; }
}

const stamp = (entry: LibraryEntry, file: string, sha: string) => patchSongRecord(entry.record.id, sha, entry.dir, { audioCopy: { file: `${SOURCE_DIR}/${file}`, sha256: sha } });

/** `name` as the copy's file name in `dir`: as it is, its stem shortened only when the whole path would be too long; `n` > 1 numbers it. */
function fileNameIn(dir: string, name: string, n: number): string {
  const ext = extname(name) ? name.slice(name.lastIndexOf('.')) : '';
  const stem = ext ? name.slice(0, -ext.length) : name;
  const tail = `${n > 1 ? ` (${n})` : ''}${ext}`;
  const room = Math.max(8, PATH_MAX - join(dir, SOURCE_DIR, 'x').length + 1 - tail.length);
  return (stem.length > room ? stem.slice(0, room).trimEnd() : stem) + tail;
}

/** Put the audio into the song's Source folder under `name`, or find it there already. A name other audio has is numbered. */
async function place(entry: LibraryEntry, name: string, sha: string, write: (dst: string) => Promise<number>): Promise<{ file: string; path: string; bytes: number }> {
  for (let n = 1; ; n++) {
    const file = fileNameIn(entry.dir, name, n);
    const path = join(entry.dir, SOURCE_DIR, file);
    const st = await fs().stat(path);
    if (st.exists && (!st.isFile || (await fs().sha256(path)) !== sha)) continue;
    return { file, path, bytes: st.exists ? 0 : await write(path) };
  }
}

/** A path inside the song's Source folder: its file name there, else null. */
function inSource(entry: LibraryEntry, path: string): string | null {
  const flat = (p: string) => p.replace(/\\/g, '/').toLowerCase();
  const name = basename(path);
  return name && flat(path) === flat(join(entry.dir, SOURCE_DIR, name)) ? name : null;
}

/**
 * Keep a copy of a set-list song's original audio in the song library — `file` for one that was dropped, with no path.
 * Resolves to whether the library has the copy; a copy that could not be made is one LOG line, never a failed add.
 */
export function keepSourceCopy(id: string, file?: File): Promise<boolean> {
  const run = turn.then(() => keepNow(id, file));
  turn = run;
  return run;
}

async function keepNow(id: string, file?: File): Promise<boolean> {
  const song = useApp.getState().songs.find((s) => s.id === id);
  const sha = song?.fingerprint?.sha256;
  if (!song || !sha || fs().kind === 'idb' || !mayWrite(id)) return false;
  const from = song.source;
  let path: string | null = null;
  try {
    const entry = recordFor(id, sha) ?? await writeSongRecord(id);
    if (!entry) return false; // (writeSongRecord said why)
    const t0 = performance.now();
    const kept = copyPathOf(entry);
    if (kept && (await exists(kept))) {
      path = kept;
      if (!file && from !== kept) await checkOriginal(song, sha, kept);
      if (file || STEM_JOB_COPY.test(basename(from))) await playFrom(id, sha, from, path);
      return true;
    }
    const there = !!from && (await exists(from));
    const own = there && !STEM_JOB_COPY.test(basename(from)) ? inSource(entry, from) : null;
    if (own) { path = from; await stamp(entry, own, sha); return true; } // a package's audio, or the copy itself
    if (!file && !there) return false;
    const made = await place(entry, file ? file.name : nameOf(entry, song), sha, (dst) => (file ? fs().writeBlob(dst, file, sha) : fs().copyFile(from, dst, sha)));
    path = made.path;
    if (made.bytes) log('info', 'library', `"${song.name}" · audio copied into the song library → ${path} (${Math.max(1, Math.round(made.bytes / 1048576))} MB · ${((performance.now() - t0) / 1000).toFixed(1)} s)`);
    // (first: the song has its file even when song.json cannot be written just now)
    if (file || STEM_JOB_COPY.test(basename(from))) await playFrom(id, sha, from, path);
    await stamp(entry, made.file, sha);
    return true;
  } catch (e) {
    const why = (e as Error).message;
    log('warn', 'library', path ? `"${song.name}" · its audio is in the song library (${path}), but song.json could not be written to say so · ${why}` : `"${song.name}" · audio not copied into the song library · ${why}`);
    return !!path;
  }
}

/** The name the song's file had: CREATE STEMS named its copy after the job, so then it is the one song.json knows, or the song's own. */
function nameOf(entry: LibraryEntry, song: Song): string {
  const now = basename(song.source);
  if (!STEM_JOB_COPY.test(now)) return now;
  const was = entry.record.audio?.name;
  return was && !STEM_JOB_COPY.test(was) ? was : safeFileName(song.name) + extname(now);
}

/** The song's file was saved over since it was added: its copy is the audio of before, and that is what would play if the file went. */
async function checkOriginal(song: Song, sha: string, copy: string): Promise<void> {
  const now = await fs().stat(song.source).catch(() => null);
  const kept = await fs().stat(copy);
  // (a copy keeps its original's time: the whole file is read only when something says it changed)
  if (!now?.isFile || (now.size === kept.size && now.mtimeMs <= kept.mtimeMs)) return;
  const is = await fs().sha256(song.source);
  if (is && is !== sha) log('warn', 'library', `"${song.name}" · ${song.source} was saved over since the song was added — its copy in the song library is the older audio, and that would play if the file went. Relink audio… (set list › ⋯) takes the new one`);
}

/** The song's file is `to` from now on, in the show and in its record — unless it was relinked meanwhile. A dropped song had none (''). */
async function playFrom(id: string, sha: string, from: string, to: string): Promise<void> {
  const j = useApp.getState().songs.findIndex((s) => s.id === id && s.fingerprint?.sha256 === sha && s.source === from);
  if (j < 0) return;
  await suppressDirty(async () => { useApp.getState().updateSong(j, { source: to, missing: false }); });
  if (!from) markProjectDirty('project');
  await writeSongRecord(id);
}

/**
 * The song library's copy of a song whose own file is gone; null when it has none. A song of an earlier build may have
 * the one CREATE STEMS works from (`source\<job>_original.wav`). Only looks: a song that loads waits for this, and a
 * STANDBY asks it too; keepSetCopies keeps that one again under the name the file had.
 */
export async function libraryAudio(entry: LibraryEntry): Promise<string | null> {
  const sha = entry.record.fingerprint?.sha256;
  if (!sha) return null;
  const kept = copyPathOf(entry);
  return kept && (await exists(kept)) ? kept : sameAudioIn(entry, sha);
}

/** A file of these very bytes in the song's Source folder (the stem engine writes `source`: another folder where case counts). */
async function sameAudioIn(entry: LibraryEntry, sha: string): Promise<string | null> {
  const size = entry.record.fingerprint.size;
  for (const dir of [SOURCE_DIR, SOURCE_DIR.toLowerCase()]) {
    const files: FsEntry[] = await fs().list(join(entry.dir, dir)).catch(() => []);
    for (const f of files) if (!f.isDir && !CUT_SHORT.test(f.name) && (!size || f.size === size) && (await fs().sha256(f.path)) === sha) return f.path;
  }
  return null;
}

/** A show runs: the transport plays, a filler does, or timecode or the DJ's decks drive it (between two songs, too). */
function showRuns(): boolean {
  return useTransport.getState().playing || fillerRunning() || deckSyncEngaged() || tcChaseLocked();
}

/**
 * The songs of the open show that have no copy yet, one after another in the background — none is begun while a show
 * runs (looked at every `waitMs`), and no more once another show opens.
 */
export async function keepSetCopies(waitMs = 2000): Promise<void> {
  const mine = ++sweep;
  const show = workspaceGeneration();
  const over = () => mine !== sweep || workspaceGeneration() !== show;
  await libraryIndex().catch(() => undefined);
  for (const { id } of [...useApp.getState().songs]) {
    while (!over() && showRuns()) await new Promise((r) => setTimeout(r, waitMs));
    if (over()) return;
    // (a song the library has no record of gets that when it is loaded, and its copy at the next open)
    const sha = useApp.getState().songs.find((s) => s.id === id)?.fingerprint?.sha256;
    if (sha && recordFor(id, sha)) await keepSourceCopy(id);
  }
}

export function resetSourceCopyForTest(): void {
  sweep++;
  turn = Promise.resolve();
}
