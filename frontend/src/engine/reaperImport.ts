/**
 * REAPER round trip [0.40.0] — a REAPER file brought into a song (its markers as cues, its regions as the song's
 * sections, one undo step and one LOG line), and a song written out for REAPER (a .rpp with the song's audio and tempo,
 * a marker / region CSV and a .mid) into its library folder's Reaper subfolder. Nothing here creates, renames, moves or
 * merges a song folder, activates a song or imports tempo; the song that is playing is refused (its cues and sections do
 * not change mid-song). The parsing is engine/reaper.ts, the pairing engine/reaperPlan.ts.
 */
import { E, cueSigOf, songDataFor, type Cue } from './state';
import type { Analysis, Section } from './analysis';
import { bumpCues, cueNumbers, cueTint, isPlayingSong, keepExportLinks, lightactTriggerTwins, renumberNote, setCueNote, useCues } from './cues';
import { runUndoTransaction } from './notes';
import { refreshSections } from './sections';
import { markProjectDirty, useProject } from './projectStore';
import { heldBackFor, heldBackWhy, libraryIndex, scheduleSongRecordWrite, songEntry } from './libraryStore';
import { analysisForSong } from './songAnalysisLookup';
import { newParamId } from './parameterGroups';
import { useTransport } from './clock';
import { routingStreaming } from './routing';
import { buildMarkerMidi } from './midiFile';
import { isStruKtureRpp, parseReaperFile, reaperCsv, reaperTempoPoints, ReaperFileError, writeRpp, type ReaperFile } from './reaper';
import { planReaperExport, planReaperImport, songTimeMap, type ReaperPlan } from './reaperPlan';
import { useApp, type Song } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { usePrefs } from '@/persist/prefs';
import { basename, dirname, fs, join, safeFileName } from '@/persist/fs';
import { pickPath } from '@/settings/devices';
import { hasNativeFunction, invoke, isNative } from '@/bridge/juce';
import { log } from '@/log/log';
import { fmt } from '@/time/smpte';

export type ReaperBy = 'ui' | 'mcp';
const mcpTag = (by?: ReaperBy) => (by === 'mcp' ? ' (mcp)' : '');
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)) as T);
/** what a marker file can be read as — the pickers list exactly these (X26: no .tsv) */
export const REAPER_PICK_FILTER = '*.rpp;*.csv;*.txt;*.mid;*.midi';
export const REAPER_ACCEPT = '.rpp,.csv,.txt,.mid,.midi';
const MAX_BYTES = 64 * 1024 * 1024;

function songById(id: string): Song {
  const s = useApp.getState().songs.find((x) => x.id === id);
  if (!s) throw new Error(`no song "${id}" in the set list`);
  return s;
}

/** the song's audio file name, as an item in a REAPER project names it */
function songFileName(song: Song): string {
  if (song.source && !song.source.startsWith('blob:')) return basename(song.source);
  return songEntry(song.id)?.record.audio.name || song.name;
}

/** A refusal: one warn line under `reaper`, the CUE SHEET note, and the reason handed back (MCP reads it). */
function refuse(song: Song | null, file: string, reason: string, by?: ReaperBy): void {
  const text = `${song ? `"${song.name}" · ` : ''}${file} not imported — ${reason}${mcpTag(by)}`;
  log('warn', 'reaper', text);
  if (song) setCueNote({ songId: song.id, text, warn: true, lines: [] });
}

const R18 = 'it is on a network share and the show is streaming — copy it to this computer first (a share that answers slowly would hold up every output)';
/** how long the drive check may take while the show streams — no answer by then reads as a drive that answers slowly */
const DRIVE_CHECK_MS = 1500;
type DriveAnswer = { ok?: boolean; error?: string; volumes?: { present?: boolean; kind?: string; error?: string }[] } | null;
/**
 * The host's drive checks not answered yet, by folder: an import from that folder again waits on the same check — a
 * folder whose drive does not answer holds one of the host's two checks, never one per import (they stay blocked until
 * the drive answers, and SHOW CHECK reads the show's drives through the same two). A file in another folder is checked
 * on its own: the host checks the drive a folder is really on (through a link, a junction or a mounted folder), so two
 * folders on one letter can be on two drives.
 */
const driveChecks = new Map<string, Promise<DriveAnswer>>();
const folderOf = (path: string) => dirname(path) || path;

/**
 * While the show streams: a file on a network drive is refused (R18) — a \\server\share or //server path, and through
 * the host's drive check (fsVolumes, on its own thread) a mapped drive letter (Z:) or a Mac's network volume
 * (/Volumes/NAS). A drive that does not answer the check in time is refused too, one the host could not check (its
 * checks all wait on drives that do not answer) is refused saying so, and one that is not there is said so.
 */
export async function refuseSlowDrive(path: string): Promise<void> {
  if (!routingStreaming(useTransport.getState().playing)) return;
  if (/^(\\\\|\/\/)/.test(path)) throw new ReaperFileError('R18', R18);
  if (!isNative() || !hasNativeFunction('fsVolumes')) return;
  const folder = folderOf(path);
  let check = driveChecks.get(folder);
  if (!check) {
    const asked = invoke<DriveAnswer>('fsVolumes', [[path]]).catch(() => null);
    check = asked;
    driveChecks.set(folder, asked);
    const done = () => { if (driveChecks.get(folder) === asked) driveChecks.delete(folder); };
    void asked.then(done, done);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), DRIVE_CHECK_MS); });
  const r = await Promise.race([check, late]);
  clearTimeout(timer);
  if (r === 'late') throw new ReaperFileError('R18', `its drive did not answer the check in ${DRIVE_CHECK_MS / 1000} s and the show is streaming — copy it to this computer first (a drive that answers slowly would hold up every output)`);
  const v = r?.ok ? r.volumes?.[0] : undefined;
  if (!v) {
    const why = r?.error === 'busy' ? ' — StruKture\'s drive checks are all waiting on a drive that does not answer' : r?.error ? ` (${r.error})` : '';
    throw new ReaperFileError('R18', `its drive could not be checked${why}, and the show is streaming — import it when the show is stopped`);
  }
  if (v.kind === 'network') throw new ReaperFileError('R18', R18);
  if (!v.present) throw new Error(`there is no file at ${path} — its drive is not there${v.error ? ` (${v.error})` : ''}`);
}

/**
 * A marker file from disk: a .mid as bytes (through the host's file route), any other as text. A file on a network drive
 * is refused while the show streams (the host reads a file's details on its message thread, which also sends every
 * output), and nothing over 64 MB is read.
 */
export async function readReaperSource(path: string): Promise<string | Uint8Array> {
  await refuseSlowDrive(path);
  const st = await fs().stat(path);
  if (!st.exists || !st.isFile) throw new Error(`there is no file at ${path}`);
  if (st.size > MAX_BYTES) throw new ReaperFileError('R11', `it is ${(st.size / 1048576).toFixed(1)} MB — a marker file is never that large (64 MB at most)`);
  if (/\.(mid|midi)$/i.test(path)) {
    try { return await fs().readBinary(path); } catch (e) {
      if (/not a data file/i.test((e as Error).message)) throw new ReaperFileError('R15', 'this StruKture cannot read a .mid from disk — drop the file on the song\'s row in SET LIST instead');
      throw e;
    }
  }
  return fs().readText(path);
}

interface Prepared {
  song: Song;
  file: ReaperFile;
  dur: number;
  base: string;
  warnBase: boolean;
  plan: ReaperPlan;
  notes: string[];
  reaperCues: number;
  songBpm: number | null;
  /** the analysis the sections were planned on: in memory, else the song library's cache (its sections are the song's) */
  A: Analysis | null;
}

/** steps 2–8 of an import: the song, the refusals, the file read, the song time and the plan (no change made) */
async function prepare(songId: string, fileName: string, data: string | Uint8Array, o: { whilePlaying?: boolean; preview?: boolean }): Promise<Prepared> {
  const song = songById(songId);
  // FILLER [0.58.0]: a filler takes no cues (CUE CALLER calls the songs') and its one section is its LOOP — CUE SHEET's
  // FROM REAPER on a running filler, the MCP's import_reaper on one
  if (song.filler) throw new ReaperFileError('R19', `"${song.name}" is a FILLER — it takes no cues or sections from a file; import into a song`);
  const notes: string[] = [];
  const held = heldBackFor(songId);
  if (held.length) {
    const why = `${heldBackWhy(held)} — make it readable, then import again`;
    if (!o.preview) throw new ReaperFileError('R12', why);
    notes.push(`import_reaper would refuse: ${why}`);
  }
  const playing = () => isPlayingSong(songId) && !o.whilePlaying;
  const R17 = 'it is the song that is playing — stop first, or import into another song; the playing song\'s cues and sections do not change mid-song';
  if (playing()) { if (!o.preview) throw new ReaperFileError('R17', R17); notes.push(`import_reaper would refuse unless whilePlaying is true: ${R17}`); }
  const d = songDataFor(songId);
  const dur = song.dur ?? d.analysis?.dur ?? d.buffer?.duration;
  if (dur == null || !(dur > 0)) throw new ReaperFileError('R13', 'its audio is not decoded yet, so its length is not known — wait for LOADING… to clear in SET LIST');
  const fps = useSettings.getState().set.fps;
  const file = parseReaperFile(fileName, data, { fps, tcOffset: song.tcOffset });
  // sections need the analysis: in memory, else the song library's cache — the song is never loaded for it
  const A = file.regions.length ? await analysisForSong(songId) : null;
  await libraryIndex();
  // after the last wait (the library index can rescan every song.json): nothing waits between this and the change
  if (!o.preview && playing()) throw new ReaperFileError('R17', R17);
  // (the set list's other songs: where one of their items starts over this song's in the project, it is theirs)
  const others = useApp.getState().songs.filter((s) => s.id !== songId).map(songFileName);
  const tm = songTimeMap(file, songFileName(song), others);
  if (tm.note) notes.push(tm.note);
  const cues = songId === E.songId ? E.cues : d.cues;
  const plan = planReaperImport({
    cues, file, map: tm.map, dur, A, sectionsEdited: !!d.sectionsEdited, newId: () => newParamId('cue'),
    ...(tm.spans && { spans: tm.spans }), ...(tm.item && { item: tm.item }), ...(tm.next && { next: tm.next }), ...(tm.prev && { prev: tm.prev }),
    ...(!A && { regionsWhy: 'it is not analysed yet — load it in SET LIST, then import again' }),
  });
  const times = file.markers.length + file.regions.length;
  if (!plan.markersInside && !plan.regionsInside) {
    const suffix = file.format === 'csv' && file.songTime
      ? ` — check the song's TC offset (⋯ › Set TC offset): REAPER's times were read against ${song.tcOffset || '00:00:00:00'} at ${file.fps} fps`
      : file.format !== 'rpp' ? ' — if REAPER\'s project start is not 0:00, set Project Settings › Project start time to 0, or import the .rpp' : '';
    throw new ReaperFileError('R14', `none of its ${times} times falls inside the song (0:00.00 – ${fmt(dur)})${suffix}`);
  }
  const songBpm = d.tempoMap?.[0]?.bpm ?? d.analysis?.bpm ?? song.bpm ?? A?.bpm ?? null;
  return { song, file, dur, base: tm.base, warnBase: tm.warn, plan, notes: [...file.notes, ...notes], reaperCues: cues.filter((c) => c.src?.kind === 'reaper').length, songBpm, A };
}

const tempoOf = (p: Prepared) => ({ file: p.file.bpm != null ? Number(p.file.bpm.toFixed(3)) : null, song: p.songBpm != null ? Number(p.songBpm.toFixed(3)) : null });
const cueCounts = (plan: ReaperPlan) => ({ added: plan.added, updated: plan.updated, unchanged: plan.unchanged, removed: plan.removed, keptUser: plan.keptUser, keptLinked: plan.keptLinked, alreadyHere: plan.alreadyHere, outside: plan.outside, timesKept: plan.timesKept });
const sectionCounts = (plan: ReaperPlan) => (plan.sections ? { count: plan.sections.length, gaps: plan.gaps, overlapped: plan.overlapped } : null);
/** what of the file the import gives another song, and what it takes from one (get_reaper_file and import_reaper say it) */
const anotherSong = (plan: ReaperPlan) => ({ outsideItem: plan.outsideItem, toNext: plan.toNext, fromPrev: plan.fromPrev });

/**
 * What the import left as it is that the file has, and why — said on its LOG line also when nothing changed: cues the
 * .rpp placed that this file cannot move, markers and regions outside the song or another song's, those it takes in a
 * crossfade.
 */
function leftParts(plan: ReaperPlan): string[] {
  const parts: string[] = [];
  const n = plan.timesKept;
  if (n) parts.push(`${plural(n, 'cue')} placed by the .rpp left where ${n === 1 ? 'it is' : 'they are'} — this file cannot tell where the song's item is, and it does not start at REAPER's 0:00 (import the .rpp to move ${n === 1 ? 'it' : 'them'})`);
  const outside = plan.outside + plan.regionsOutside;
  const whose = [plan.outsideItem && `${plan.outsideItem} outside the item that plays it — another song's`, ...(plan.toNext ?? []).map((x) => `${x.n} where "${x.name}" plays over it — that song's, its item starts later`)].filter(Boolean);
  if (outside) parts.push(`${outside} outside the song left out${whose.length ? ` (${whose.join('; ')})` : ''}`);
  if (plan.fromPrev) parts.push(`${plan.fromPrev.n} where "${plan.fromPrev.name}" still plays taken as this song's — it starts later`);
  return parts;
}

/** The parts of the import's LOG line (§4.9), zero parts left out. */
function importParts(p: Prepared, fileName: string, renumber: string): string[] {
  const { plan, file } = p;
  const parts = [`"${p.song.name}" · from ${fileName}`];
  if (!file.markers.length) parts.push('no markers — the cues were left as they are');
  else {
    const n = plan.added + plan.updated + plan.unchanged;
    const inner = [plan.added && `${plan.added} new`, plan.updated && `${plan.updated} updated`, plan.removed && `${plan.removed} removed`, plan.unchanged && `${plan.unchanged} as they were`].filter(Boolean);
    parts.push(`${plural(n, 'cue')}${inner.length ? ` (${inner.join(', ')})` : ''}`);
    if (plan.keptUser) parts.push(`${plan.keptUser} of yours not in the file kept`);
    if (plan.keptLinked) parts.push(`${plan.keptLinked} linked at export kept`);
    if (plan.alreadyHere) parts.push(`${plan.alreadyHere} already here`);
  }
  if (plan.sections) {
    parts.push(`${plural(plan.sections.length, 'section')} from ${plural(file.regions.length, 'region')}${plan.gaps ? ` (${plan.gaps} gap${plan.gaps === 1 ? '' : 's'} filled as GAP)` : ''}${plan.overlapped ? `, ${plan.overlapped} overlapping cut` : ''}${plan.replacedEdited ? ' — your edited sections were replaced' : ''}`);
  } else if (plan.regionsLeft) parts.push(`regions left — ${plan.regionsLeft}`);
  else parts.push('no regions — the sections were left as they are');
  parts.push(...leftParts(plan));
  parts.push(p.base);
  const t = tempoOf(p);
  if (t.file != null && t.song != null && Math.abs(t.file - t.song) > 0.05) parts.push(`REAPER tempo ${t.file} BPM, the song's grid ${t.song} — the grid was left as it is`);
  if (renumber) parts.push(renumber);
  parts.push('Ctrl+Z undoes it');
  return parts;
}

export interface ReaperImportResult {
  songId: string; song: string; active: boolean; file: string; format: string; changed: boolean;
  cues: { total: number; added: number; updated: number; unchanged: number; removed: number; keptUser: number; keptLinked: number; alreadyHere: number; outside: number; timesKept: number };
  /** markers and regions another song's (outside the item, or from where the next song's item starts), and those taken in a crossfade */
  anotherSong: ReturnType<typeof anotherSong>;
  sections: { count: number; gaps: number; overlapped: number } | null; regionsLeft: string | null; timeBase: string;
  tempo: { file: number | null; song: number | null }; notes: string[]; firstCueId: string | null;
}

let busy = false;

/**
 * Bring a REAPER file's markers and regions into a song: one undo step (Ctrl+Z while that song is active), one LOG line
 * under `reaper`, the CUE SHEET note. A refusal is one warn line, the note, and a thrown error with the plain reason.
 */
export async function importReaper(songId: string, fileName: string, data: string | Uint8Array, o: { by?: ReaperBy; whilePlaying?: boolean } = {}): Promise<ReaperImportResult> {
  const song0 = useApp.getState().songs.find((x) => x.id === songId) ?? null;
  if (busy) { const why = 'a REAPER import is already running'; refuse(song0, fileName, why, o.by); throw new ReaperFileError('busy', why); }
  busy = true;
  try {
    let p: Prepared;
    try { p = await prepare(songId, fileName, data, { whilePlaying: o.whilePlaying }); } catch (e) {
      refuse(song0, fileName, (e as Error).message, o.by);
      throw e;
    }
    return apply(p, fileName, o.by);
  } finally { busy = false; }
}

function apply(p: Prepared, fileName: string, by?: ReaperBy): ReaperImportResult {
  const { song, plan } = p;
  const id = song.id;
  // the cue list is replaced only when a cue is new, gone or rewritten — never for the planner's sort alone
  const current = new Set(id === E.songId ? E.cues : songDataFor(id).cues);
  const cueChange = plan.cues.length !== current.size || plan.cues.some((c) => !current.has(c));
  // the song's sections: its analysis', else its own copy, else — a song whose analysis is only in the song library's
  // cache — the cache's, which loading the song lays out (an undo after that load puts them back on the loaded analysis)
  const read = () => {
    const d = songDataFor(id);
    return { cues: id === E.songId ? E.cues : d.cues, sections: (d.analysis ? d.analysis.sections : d.sections ?? p.A?.sections ?? null) as Section[] | null, own: d.sections !== undefined, edited: !!d.sectionsEdited };
  };
  type Snap = ReturnType<typeof read>;
  const beforeNumbers = cueNumbers(read().cues);
  let committed = false;
  const notify = () => {
    if (id === E.songId) { bumpCues(); refreshSections(); }
    markProjectDirty('song');
    scheduleSongRecordWrite(id);
    useCues.setState((s) => ({ rev: s.rev + 1 }));
  };
  const writeSections = (secs: Section[]) => {
    const d = songDataFor(id);
    // the analysis' own array keeps its identity (SECTIONS strips hold it); a cached analysis: the song's own copy, which
    // activating the song lays over its analysis (songs.ts)
    if (d.analysis) { d.analysis.sections.length = 0; d.analysis.sections.push(...clone(secs)); d.sections = d.analysis.sections; }
    else d.sections = clone(secs);
    d.sectionsEdited = true;
  };
  const restore = (s: Snap) => {
    const d = songDataFor(id);
    // an export since keeps the numbers it gave the cues (it took no step of its own)
    d.cues = keepExportLinks(clone(s.cues), id === E.songId ? E.cues : d.cues);
    if (id === E.songId) E.cues = d.cues;
    if (d.analysis && s.sections) { d.analysis.sections.length = 0; d.analysis.sections.push(...clone(s.sections)); }
    d.sections = s.own ? (d.analysis ? d.analysis.sections : clone(s.sections ?? [])) : undefined;
    d.sectionsEdited = s.edited;
    if (committed) notify();
  };
  const previous = useProject.getState();
  const result = runUndoTransaction<Snap>({
    label: `REAPER import "${fileName}"`, songIds: [id],
    capture: () => clone(read()),
    signature: () => { const r = read(); return JSON.stringify({ ...r, cues: r.cues.map(cueSigOf) }); },
    restore,
    apply: () => {
      const d = songDataFor(id);
      if (cueChange) { d.cues = plan.cues; if (id === E.songId) E.cues = d.cues; }
      if (plan.sections) writeSections(plan.sections);
    },
  });
  const counts = { total: plan.cues.length, ...cueCounts(plan) };
  const base = { songId: id, song: song.name, active: id === E.songId, file: fileName, format: p.file.format, cues: counts, anotherSong: anotherSong(plan), sections: sectionCounts(plan), regionsLeft: plan.regionsLeft, timeBase: p.base, tempo: tempoOf(p) };
  if (result.error) {
    log('error', 'reaper', `"${song.name}" · ${fileName} could not be imported — ${result.error}${mcpTag(by)}`);
    throw new Error(result.error);
  }
  if (!result.changed) {
    if (useProject.getState().savedAt === previous.savedAt) useProject.setState({ dirty: previous.dirty, rev: previous.rev });
    // (what the file has that the import left as it is, and why, is said here too)
    const left = leftParts(plan);
    const text = [`"${song.name}" · from ${fileName} · nothing changed — the song already has these cues and sections`, ...left].join(' · ') + mcpTag(by);
    log(left.length ? 'warn' : 'info', 'reaper', text);
    setCueNote({ songId: id, text, warn: left.length > 0, lines: p.notes });
    return { ...base, changed: false, notes: p.notes, firstCueId: null };
  }
  committed = true;
  notify();
  for (const rid of plan.removedIds) useApp.getState().closeCueCard(rid);
  if (E.cueSel && plan.removedIds.includes(E.cueSel)) E.cueSel = null;
  const renumber = renumberNote(beforeNumbers, cueNumbers(read().cues));
  const lines: string[] = [];
  if (p.file.format !== 'rpp') lines.push(...plan.firstThree);
  lines.push(...plan.numberRenamed);
  const removalWarn = plan.removed > 0 && (plan.removed >= 3 || plan.removed >= 0.25 * p.reaperCues);
  if (removalWarn) lines.push(`Removed: ${plan.removedNames.slice(0, 8).map((n) => `"${n}"`).join(', ')}${plan.removedNames.length > 8 ? `, and ${plan.removedNames.length - 8} more` : ''}`);
  const twins = lightactTriggerTwins(id, plan.moved);
  lines.push(...twins);
  if (renumber) lines.push(renumber);
  lines.push(...p.notes);
  const warn = !!plan.regionsLeft || leftParts(plan).length > 0 || p.warnBase || p.file.format !== 'rpp' || removalWarn || plan.numberRenamed.length > 0 || twins.length > 0;
  const text = importParts(p, fileName, renumber).join(' · ') + mcpTag(by);
  log(warn ? 'warn' : 'info', 'reaper', text);
  setCueNote({ songId: id, text, warn, lines });
  return { ...base, changed: true, notes: lines, firstCueId: plan.firstChangedId ?? null };
}

/** A marker file picked or named on disk into a song (SET LIST ⋯, CUE SHEET › FROM REAPER, import_reaper). */
export async function importReaperPath(songId: string, path: string, o: { by?: ReaperBy; whilePlaying?: boolean } = {}): Promise<ReaperImportResult> {
  const name = basename(path);
  let data: string | Uint8Array;
  try { data = await readReaperSource(path); } catch (e) {
    refuse(useApp.getState().songs.find((x) => x.id === songId) ?? null, name, (e as Error).message, o.by);
    throw e;
  }
  return importReaper(songId, name, data, o);
}

/** A dropped or browser-picked file into a song: a .mid as bytes, any other as text. */
export async function importReaperFile(songId: string, f: File, o: { by?: ReaperBy } = {}): Promise<ReaperImportResult> {
  if (f.size > MAX_BYTES) {
    const why = `it is ${(f.size / 1048576).toFixed(1)} MB — a marker file is never that large (64 MB at most)`;
    refuse(useApp.getState().songs.find((x) => x.id === songId) ?? null, f.name, why, o.by);
    throw new ReaperFileError('R11', why);
  }
  const data = /\.(mid|midi)$/i.test(f.name) ? new Uint8Array(await f.arrayBuffer()) : await f.text();
  return importReaper(songId, f.name, data, o);
}

/** get_reaper_file: what an import would do, nothing changed and no song loaded. */
export async function previewReaper(songId: string, path: string) {
  const data = await readReaperSource(path);
  const name = basename(path);
  const p = await prepare(songId, name, data, { preview: true });
  const { plan } = p;
  const d = songDataFor(songId);
  const nowSecs = d.analysis ? d.analysis.sections : d.sections ?? null;
  const sectionsChange = !!plan.sections && JSON.stringify(plan.sections) !== JSON.stringify(nowSecs);
  return {
    songId, song: p.song.name, file: name, format: p.file.format, timeBase: p.base, tempo: tempoOf(p),
    wouldChange: plan.added + plan.updated + plan.removed > 0 || sectionsChange,
    cues: cueCounts(plan), anotherSong: anotherSong(plan), sections: sectionCounts(plan), regionsLeft: plan.regionsLeft,
    markers: plan.marks.slice(0, 300),
    sectionsPreview: (plan.sections ?? []).slice(0, 100).map((s) => ({ name: s.name, start: Math.round(s.start * 1000) / 1000, end: Math.round(s.end * 1000) / 1000 })),
    // (what the import would leave as it is, and why — as its LOG line will say it)
    notes: [...p.notes, ...leftParts(plan)],
  };
}

// ---------- export ----------

export type ReaperExportFormat = 'rpp' | 'csv' | 'mid';
export interface ReaperExportResult {
  songId: string; song: string; folder: string; files: { format: ReaperExportFormat; path: string }[];
  markers: number; regions: number; bpm: number | null; leadInSec: number | null; linked: number;
  /** where the .rpp REAPER had saved over the export was kept ("<song> backup <n>.rpp"), null when there was none */
  reaperKept: string | null;
  /** where a marker CSV that was not the list StruKture's last export since it started wrote (REAPER's, the crew's, an earlier run's) was kept ("<song> markers backup <n>.csv"), null when there was none */
  csvKept: string | null;
}

/**
 * The marker CSV each export since StruKture started wrote, by path (as csvList reads it): the list there is StruKture's
 * own only while it is still that list — anything else (re-exported from REAPER, edited by the crew, or an export from
 * before StruKture started, which it cannot tell from those) is kept under its own number, never in the single .bak the
 * next export replaces.
 */
const csvWritten = new Map<string, string>();
/**
 * A CSV as the list it holds: no byte-order mark, LF line ends, no trailing whitespace on a line or at the end. The
 * host writes a text file with CRLF line ends (JUCE's replaceWithText) and an editor may add a BOM — neither is a change.
 */
export const csvList = (text: string): string => text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd()).join('\n').trimEnd();

/** the file there before this export, null when there is none — one that is there but cannot be read refuses the export */
async function previousText(path: string, name: string): Promise<string | null> {
  if (!(await fs().stat(path)).exists) return null;
  try { return await fs().readText(path); } catch (e) {
    throw new Error(`${name} is already in the folder and cannot be read (${(e as Error).message}) — nothing was written over it; close it in REAPER or copy it away, then export again`);
  }
}

/** '<stem> backup 1.rpp', 'backup 2' … — the first name not taken */
async function freeBackupPath(dir: string, stem: string, ext = 'rpp'): Promise<string> {
  for (let n = 1; ; n++) {
    const p = join(dir, `${stem} backup ${n}.${ext}`);
    if (!(await fs().stat(p)).exists) return p;
  }
}

function download(name: string, data: string | Uint8Array, type: string): void {
  const a = document.createElement('a');
  const part: BlobPart = typeof data === 'string' ? data : (data.slice().buffer as ArrayBuffer);
  a.href = URL.createObjectURL(new Blob([part], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/**
 * Write a song for REAPER: a .rpp (the song's audio at 0:00, its tempo with a lead-in bar so REAPER's bars meet the
 * song's downbeats, the cues as markers, the sections as regions), a marker / region CSV and a .mid, into the song
 * library folder's Reaper subfolder (an existing folder only — none is made). With no library folder: a save dialog when
 * a person asked (dialog), else refused (E1). Cues without a REAPER number get one (no undo step), so importing the file
 * back updates them. A .rpp REAPER saved over the export is kept as "<song> backup <n>.rpp" and a marker CSV that is not
 * the list StruKture's last export since it started wrote (csvList: line ends, a BOM and trailing spaces are no change)
 * as "<song> markers backup <n>.csv" (never written over); StruKture's own previous files as .rpp.bak and .csv.bak. Null
 * when the dialog was cancelled.
 */
export async function exportReaper(songId: string, o: { formats?: ReaperExportFormat[]; dialog?: boolean; reveal?: boolean; by?: ReaperBy; platform?: 'win' | 'swell'; now?: number } = {}): Promise<ReaperExportResult | null> {
  const song = songById(songId);
  const tag = mcpTag(o.by);
  const formats = o.formats?.length ? [...new Set(o.formats)] : (['rpp', 'csv', 'mid'] as ReaperExportFormat[]);
  try {
    const d = songDataFor(songId);
    const A = d.analysis ?? (await analysisForSong(songId));
    const dur = song.dur ?? A?.dur ?? d.buffer?.duration;
    if (dur == null) throw new Error('its length is not known yet — wait for LOADING… to clear in SET LIST');
    const cues: Cue[] = songId === E.songId ? E.cues : d.cues;
    const secs: Section[] = d.sections ?? A?.sections ?? [];
    const { markers, stamp } = planReaperExport(cues);
    await libraryIndex();
    const entry = songEntry(songId);
    let dir = '';
    let stem = safeFileName(song.name, 'song');
    let browser = false;
    if (entry) {
      dir = join(entry.dir, 'Reaper');
      await fs().mkdir(dir);
    } else if (o.dialog && isNative()) {
      const picked = String(await invoke<string>('pickSaveFile', [`Save the REAPER project for "${song.name}"`, '*.rpp', usePrefs.getState().home, `${stem}.rpp`]) || '').trim();
      if (!picked) { log('info', 'reaper', `"${song.name}" · REAPER export cancelled${tag}`); return null; }
      dir = dirname(picked);
      stem = basename(picked, true) || stem;
    } else if (o.dialog) browser = true;
    else {
      const why = `"${song.name}" has no song library folder yet — use Export for REAPER in its ⋯ menu (it asks where to save), or let the library write its record first`;
      log('warn', 'reaper', why + tag);
      throw new ReaperFileError('E1', why);
    }
    const platform = o.platform ?? (navigator.platform.toLowerCase().startsWith('win') ? 'win' : 'swell');
    const tempo = reaperTempoPoints({ tempoMap: d.tempoMap?.length ? d.tempoMap : A?.tempoMap, beatDur: A?.beatDur, firstDownbeat: A ? (A.downbeats[0] ?? A.beats[0] ?? 0) : null });
    const audioPath = song.source && !song.source.startsWith('blob:') ? song.source : entry?.record.audio.path || entry?.record.audio.name || '';
    const audioName = basename(audioPath) || entry?.record.audio.name || song.name;
    const mk = markers.map(({ cue, num }) => ({ num, t: cue.t, name: cue.name, color: cueTint(cue) }));
    const rg = secs.map((s, k) => ({ num: k + 1, start: s.start, end: s.end, name: s.name, ...(/^#[0-9a-f]{6}$/i.test(s.color) && { color: s.color }) }));
    const files: { format: ReaperExportFormat; path: string }[] = [];
    let bakKept = false;
    let reaperKept = '';
    let csvBak = false;
    let csvKept = '';
    for (const f of formats) {
      const name = f === 'rpp' ? `${stem}.rpp` : f === 'csv' ? `${stem} markers.csv` : `${stem} markers.mid`;
      const path = browser ? name : join(dir, name);
      if (f === 'rpp') {
        const text = writeRpp({ songName: song.name, audioName, audioPath, dur, ...(song.channel === 'left' || song.channel === 'right' ? { channel: song.channel } : {}), tempo, markers: mk, regions: rg, platform, ...(o.now != null && { now: o.now }) });
        if (browser) download(name, text, 'text/plain');
        else {
          const before = await previousText(path, name);
          if (before != null && !isStruKtureRpp(before)) {
            // the project REAPER saved (the programmer's tracks, FX and edits): kept under the next free number, never
            // written over — a .bak would be replaced by the next export
            const kept = await freeBackupPath(dir, stem);
            await fs().writeText(kept, before);
            reaperKept = basename(kept);
            await fs().writeText(path, text);
          } else { bakKept = before != null; await fs().writeText(path, text, true); }
        }
      } else if (f === 'csv') {
        const text = reaperCsv({ markers: mk, regions: rg });
        if (browser) download(name, text, 'text/csv');
        else {
          const before = await previousText(path, name);
          const was = before == null ? null : csvList(before);
          const list = csvList(text);
          if (was != null && was !== list && was !== csvWritten.get(path)) {
            // not the list an export since StruKture started wrote (REAPER's, the crew's, an earlier run's): kept under
            // the next free number, never written over — a .bak would be replaced by the next export
            const kept = await freeBackupPath(dir, `${stem} markers`, 'csv');
            await fs().writeText(kept, before!);
            csvKept = basename(kept);
            await fs().writeText(path, text);
          } else {
            // StruKture's own previous export: one .bak, as the .rpp (the same list again: nothing to keep)
            csvBak = was != null && was !== list;
            await fs().writeText(path, text, csvBak);
          }
          csvWritten.set(path, list);
        }
      } else {
        const bytes = buildMarkerMidi({ name: song.name, tempo: tempo.points, sections: secs.map((s) => ({ t: s.start, name: s.name })), cues: mk.map((m) => ({ t: m.t, name: m.name })) });
        if (browser) download(name, bytes, 'audio/midi'); else await fs().writeBinary(path, bytes);
      }
      files.push({ format: f, path });
    }
    // the export link: cues the file numbered carry their number, so importing it back updates them (no undo step)
    const linked = formats.includes('rpp') || formats.includes('csv') ? stamp : new Map<string, string>();
    if (linked.size) {
      // (an export link records the name the file gives the marker: a rename the user makes since stays theirs on import;
      // an imported cue keeps the key it came with and carries the number as its link — undo and redo keep both)
      const next = cues.map((c) => (linked.has(c.id) ? { ...c, src: c.src?.kind === 'reaper' && c.src.ms != null ? { ...c.src, link: linked.get(c.id)! } : { kind: 'reaper' as const, key: linked.get(c.id)!, name: c.name } } : c));
      d.cues = next;
      if (songId === E.songId) { E.cues = next; bumpCues(); }
      else { markProjectDirty('song'); useCues.setState((s) => ({ rev: s.rev + 1 })); }
      scheduleSongRecordWrite(songId);
    }
    const nums = [...linked.values()].map((k) => Number(k.slice(1))).sort((a, b) => a - b);
    const parts = [`"${song.name}" · REAPER files → ${browser ? 'your downloads' : dir} · ${files.map((f) => basename(f.path)).join(', ')} · ${plural(mk.length, 'marker')}, ${plural(rg.length, 'region')}`];
    if (tempo.bpm == null) parts.push('no tempo — the song is not analysed; REAPER opens it at 120 BPM');
    else if (tempo.leadIn != null) parts.push(`${tempo.bpm} BPM, bars lined up with the song's downbeats from bar 2 (a ${tempo.leadIn.toFixed(3)} s lead-in bar)`);
    else parts.push(`${tempo.bpm} BPM`);
    if (nums.length) parts.push(`${plural(nums.length, 'cue')} numbered M${nums[0]}${nums.length > 1 ? `–M${nums[nums.length - 1]}` : ''} so importing the file back updates them`);
    if (formats.includes('rpp')) parts.push(`marker colours in this computer's byte order (${platform === 'win' ? 'Windows' : 'macOS'}) — REAPER on the other system shows them swapped`);
    if (reaperKept) parts.push(`the ${stem}.rpp REAPER saved is kept as ${reaperKept} — open it in REAPER to go on with that work`);
    if (bakKept) parts.push(`the previous ${stem}.rpp kept as ${stem}.rpp.bak`);
    if (csvKept) parts.push(`the ${stem} markers.csv there is not one StruKture wrote since it started (REAPER's, the crew's, or an earlier run's export) — kept as ${csvKept}`);
    if (csvBak) parts.push(`the previous ${stem} markers.csv kept as ${stem} markers.csv.bak`);
    if (song.missing) parts.push('its audio file is not where it was — REAPER shows the item offline');
    log(song.missing ? 'warn' : 'info', 'reaper', parts.join(' · ') + tag);
    const rpp = files.find((f) => f.format === 'rpp')?.path;
    if (o.reveal && isNative() && !browser) void invoke('revealPath', [rpp ?? dir]).catch(() => undefined);
    return { songId, song: song.name, folder: browser ? '' : dir, files, markers: mk.length, regions: rg.length, bpm: tempo.bpm, leadInSec: tempo.leadIn, linked: linked.size, reaperKept: reaperKept ? join(dir, reaperKept) : null, csvKept: csvKept ? join(dir, csvKept) : null };
  } catch (e) {
    if (!(e instanceof ReaperFileError && e.code === 'E1')) log('error', 'reaper', `"${song.name}" · REAPER export failed — ${(e as Error).message}${tag}`);
    throw e;
  }
}

// ---------- the UI's entry points ----------

/** SET LIST ⋯ › Import from REAPER… / CUE SHEET › FROM REAPER (desktop): pick the file, then import it. */
export async function pickReaperImport(songId: string): Promise<void> {
  const song = useApp.getState().songs.find((x) => x.id === songId);
  if (!song) return;
  if (!isNative()) { browserPick(songId); return; }
  await libraryIndex().catch(() => []);
  const path = (await pickPath('file', `REAPER markers for "${song.name}" — a .rpp project, a marker / region CSV or a .mid`, songEntry(songId)?.dir || usePrefs.getState().home, REAPER_PICK_FILTER)).trim();
  if (!path) return;
  await importReaperPath(songId, path, { by: 'ui' }).catch(() => undefined);
}

/** the browser's file input (as Relink audio… makes one) */
function browserPick(songId: string): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = REAPER_ACCEPT;
  input.onchange = () => { const f = input.files?.[0]; if (f) void importReaperFile(songId, f, { by: 'ui' }).catch(() => undefined); };
  input.click();
}

/** SET LIST ⋯ › Export for REAPER / CUE SHEET › TO REAPER: write the files and show the folder. */
export async function exportReaperFor(songId: string): Promise<void> {
  await exportReaper(songId, { dialog: true, reveal: true, by: 'ui' }).catch(() => undefined);
}
