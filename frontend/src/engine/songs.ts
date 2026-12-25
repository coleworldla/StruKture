import { applyTempoMap, clearTempoMap, fitTempoMap } from './tempoMap';
/**
 * Song lifecycle: fingerprint → (song library restore) → decode → analyse
 * (with the analyzing overlay) → activate. Analysis is cached per song in
 * memory and in the song library (`Songs\<slug>\analysis.json`), so a song
 * that was ever analysed on this machine loads without the ANALYZING pass.
 */
import { analyzeBuffer, AN_STEPS, secAt, type Analysis } from './analysis';
import { decodeAudio, resetPositionForActivation, setBuffer, tcSideFor, setTimecodeBuffer, timecodeOutputOn, transportRefused, useTransport } from './clock';
import { fillerAnalysis, fillerLoopSecOf, fillerSpecOf, noteFillerStart, type FillerBy } from './fillers';
import { hooks as backupHooks } from './backupHooks';
import { backupOn } from './backupGate';
import { E, renameSongData, setActiveSong, songDataFor, type SongData } from './state';
import { remapSongIds } from './songIdRemap';
import { markDirty } from './tick';
import { buildSigNotes, bumpNotes } from './notes';
import { bumpKeyframes } from './keyframes';
import { bumpCues } from './cues';
import { holdTimecodeForFiller, syncNative } from './timecode';
import { tcRanges } from './tcFollow';
import { refreshSections } from './sections';
import { recordSummary, SAME_LENGTH_SEC, type Fingerprint } from './library';
import { keepSetCopies, keepSourceCopy, libraryAudio } from './sourceCopy';
import { audioCacheFor, findMatch, heldBack, heldBackWhy, libraryIndex, noteUnrestored, readAnalysisCache, recordFor, rekeySongRecord, relinkSongRecord, restoreFromLibrary, songEntry, tcCacheFor, unreadableRecords, writeAnalysisCache, writeAudioCache, writeSongRecord, writeTimecodeCache, type LibraryEntry } from './libraryStore';
import { holdLaneCapture, relinkLaneCapture } from './laneCapture';
import { fileId, idFits, settledIdFor, songIdFor } from './songIdentity';
import { markProjectDirty, suppressDirty, workspaceGeneration } from './projectStore';
import type { ProjectSong, ReattachResult } from './project';
import { basename, exists, fs } from '@/persist/fs';
import { sha256Hex } from '@/persist/hash';
import { invoke, isNative } from '@/bridge/juce';
import { isFillerEntry, useApp, type Song } from '@/store/app';
import { log, logOnce } from '@/log/log';
import { applySongChannel, channelLabel, monoFromChannel, setDecoded, songChannel, timecodeChannels, type SongChannel } from './channel';
import { decodeLtc, describeLtc, ltcOffsetAtZero } from './ltc';
import { djLinkOf } from './deckMatch';
import { markBusy } from './machineHealth';
import { endSongSwitch, noteSongSwitch, songSwitchingIn } from './transportReading';

let anT0 = 0;

/** The set-list row of a song, -1 when it left the set: whatever waited looks its song up again, never by the row it had. */
const rowOf = (id: string): number => useApp.getState().songs.findIndex((s) => s.id === id);

function step(i: number): Promise<void> {
  log('info', 'analysis', `step ${i + 1}/${AN_STEPS.length} · ${AN_STEPS[i]}`);
  return new Promise((resolve) => { useApp.getState().setAnStep(i); setTimeout(resolve, 60); });
}

/** Decode a file (browser File or raw bytes) into an AudioBuffer. */
export async function decodeSong(data: File | ArrayBuffer): Promise<AudioBuffer> {
  const bytes = data instanceof ArrayBuffer ? data : await data.arrayBuffer();
  return decodeAudio(bytes);
}

/** Fingerprint of in-memory audio bytes (browser adds, dev song). */
export async function fingerprintBytes(bytes: ArrayBuffer, durationSec: number | null = null): Promise<Fingerprint> {
  return { sha256: await sha256Hex(bytes), size: bytes.byteLength, durationSec };
}

/** Fingerprint of a file on disk through the host (native background hash). */
export async function fingerprintPath(path: string, durationSec: number | null = null): Promise<Fingerprint | null> {
  try {
    const f = fs();
    const sha = await f.sha256(path);
    if (!sha) return null;
    const st = await f.stat(path).catch(() => null);
    return { sha256: sha, size: st?.size ?? 0, durationSec };
  } catch { return null; }
}

/**
 * Why a new song of bytes `sha` cannot be added to the set (null: it can): a song of OTHER bytes in the set has these
 * bytes' file id — a stored id the project open kept because its record could not be re-keyed (a song.json the library
 * could not read held it back, or the re-key's write failed) — while the library holds these bytes' own record under
 * that id (recordFor(fileId, sha)), or may hold it in a song.json it cannot read: a holder is only ever kept because of
 * such a file, and the file's own record may be that very one (its folder named for another title than the import's).
 * Added under an alternate, the song would miss that record and its work, and its next write would make a second folder
 * for it. Call with the library index read.
 */
export function fileIdHeldBack(sha: string): string | null {
  const f = fileId(sha);
  const holder = useApp.getState().songs.find((s) => s.id === f && s.fingerprint?.sha256 !== sha);
  if (!holder) return null;
  const own = recordFor(f, sha);
  if (own) return `its file's id ${f} is held in this set by "${holder.name}", a song of other audio (an id the show's open could not re-key) — the library's record of this file (${own.dir}) is reached only under that id; open the show again (its open re-keys that song's record once it can), then add it`;
  const unread = unreadableRecords();
  if (unread.length) return `its file's id ${f} is held in this set by "${holder.name}", a song of other audio (an id the show's open could not re-key), and ${heldBackWhy(unread, 'this file\'s record')} — added under another id it would miss that record and get a second folder; add it once the song library reads in full and the show is opened again`;
  return null;
}

/**
 * Add a decoded song to the set list, make it active and analyse it. With a
 * fingerprint the song gets its library id (songIdentity.ts: the file id — or
 * `preferId`, the id of the library record it is added from, when that id names
 * these bytes and no song of the set has it) and the work + cached analysis of
 * its library record (its id and its bytes) is restored first. The same audio
 * twice in one set is refused (the existing entry is loaded instead) — looked for
 * after the last wait, right before the song goes in: two adds of one file at
 * once (two DECK HISTORY plays, an MCP add beside the import queue) land once —
 * and so is a file whose own record a song of other audio holds the id of
 * (fileIdHeldBack: LOG error, -1). A song added while song.json files could not
 * be read, its record found in none of the others, is noted (noteUnrestored): its
 * record may be one of them, and is merged, not written over, once it reads.
 * Returns its row (-1: not added, or gone again); `show`: the workspace it was
 * asked for (workspaceGeneration) — another show open by now does not get it.
 */
export async function addAndAnalyze(name: string, buffer: AudioBuffer, source = '', fp: Fingerprint | null = null, preferId?: string, show = workspaceGeneration()): Promise<number> {
  if (fp) await libraryIndex().catch(() => undefined);
  if (workspaceGeneration() !== show) { log('warn', 'set list', `"${name}" not added — the show it was picked for was closed`); return -1; }
  // no wait from here to addSong: what the set holds is what it holds when the song goes in
  const app = useApp.getState();
  if (fp) {
    const dup = app.songs.findIndex((s) => s.fingerprint?.sha256 === fp.sha256);
    if (dup >= 0) {
      log('warn', 'set list', `"${app.songs[dup].name}" is already in the set (same audio) — loading it`);
      if (!songDataFor(app.songs[dup].id).buffer) songDataFor(app.songs[dup].id).buffer = buffer;
      useApp.getState().updateSong(dup, { missing: false, source: source || app.songs[dup].source });
      await activateSong(dup);
      return dup;
    }
  }
  const taken = app.songs.map((s) => s.id);
  const prefer = !!fp && !!preferId && idFits(preferId, fp.sha256) && !taken.includes(preferId);
  if (fp && !prefer) {
    const held = fileIdHeldBack(fp.sha256);
    if (held) { log('error', 'set list', `"${name}" not added — ${held}`); return -1; }
  }
  const id = fp ? (prefer ? preferId : songIdFor(fp.sha256, taken)) : undefined;
  const fpFull = fp ? { ...fp, durationSec: fp.durationSec ?? buffer.duration } : undefined;
  const i = app.addSong({ name, dur: buffer.duration, bpm: null, nEv: null, source, id, fingerprint: fpFull });
  const song = useApp.getState().songs[i];
  const d = songDataFor(song.id);
  setDecoded(d, buffer);
  if (id) {
    const entry = await restoreFromLibrary(id).catch(() => null);
    if (entry) {
      const j = rowOf(song.id);
      if (entry.record.title && entry.record.title !== name) useApp.getState().updateSong(j, { name: entry.record.title });
      if (entry.record.tcOffset && entry.record.tcOffset !== '00:00:00:00') useApp.getState().updateSong(j, { tcOffset: entry.record.tcOffset });
      if (songChannel(entry.record) !== 'stereo') useApp.getState().updateSong(j, { channel: songChannel(entry.record) });
      if (entry.record.dj && !useApp.getState().songs[j]?.dj) useApp.getState().updateSong(j, { dj: djLinkOf(entry.record.dj) });
      log('info', 'library', `"${entry.record.title || name}" restored from the song library · ${recordSummary(entry.record)}`);
    } else if (fp) noteAddedUnread(name, { id, sha: fp.sha256 });
  }
  await activateSong(rowOf(song.id));
  if (fp && source) void keepSourceCopy(song.id);
  return rowOf(song.id);
}

/**
 * A song added with nothing restored while the library has song.json files it cannot read: one of them may be its
 * record (noteUnrestored — merged once it reads); when one is known to be (heldBack), the LOG says which.
 */
export function noteAddedUnread(name: string, who: { id: string; sha: string }): void {
  noteUnrestored(who);
  const held = heldBack([name], [who.id], [who.sha]);
  if (held.length) log('warn', 'library', `"${name}" · nothing restored from the song library — ${heldBackWhy(held)}; once it can be read, the two are merged`);
}

/**
 * Make song `i` the active one: cached analysis is instant, otherwise run it. While it loads, machine health knows a
 * song is loading [0.40.0]: a pause meanwhile is that song's, and the host's answers then are not the engine's.
 * On a STANDBY the LIVE computer picks the song [0.43.0]: refused (SONG) unless `mirror` — the follower's switch, the
 * copy's re-activation when a song's analysis arrives.
 */
export async function activateSong(i: number, opts: ActivateOpts = {}): Promise<void> {
  if (!opts.mirror && transportRefused('SONG')) return;
  const song = useApp.getState().songs[i];
  if (!song) return;
  // FILLER [0.58.0]: no audio to load or analyse — its own switch, at once
  if (song.filler) { activateFillerNow(i, opts.by ?? (opts.mirror ? 'backup' : 'ui')); return; }
  const data = songDataFor(song.id);
  // asked for again while it loads (DECK SYNC, TC FOLLOW, a second click): that load goes on, once
  if (landing && landing.turn === activation && landing.id === song.id && landing.data === data && !opts.mirror && !opts.again) {
    if (opts.at) landing.at = opts.at;
    return landing.done;
  }
  newest = { id: song.id, name: song.name };
  const load: Landing = { turn: ++activation, id: song.id, name: song.name, data, at: opts.at, done: Promise.resolve() };
  landing = load;
  load.done = runActivation(load);
  return load.done;
}

export interface ActivateOpts {
  mirror?: boolean;
  /** FILLER [0.58.0]: who starts a filler entry */
  by?: FillerBy;
  /** DECK SYNC [0.59.9]: where the song comes in (s), asked when it lands — a deck's playhead run on to that moment; default its start */
  at?: () => number;
  /** its audio or its channel is another one now: loaded from the beginning, also while it is loading */
  again?: boolean;
}

/**
 * Bumped by every activation, a song's or a filler's, and by the show closing [0.64.0]. A song activation that waits (a
 * decode, the library, BACKUP's copy, an analysis) and finds it moved was overtaken: the newer pick stays — the song is
 * not made active over it, and its audio is not put under it. What it decoded and analysed is kept for its next start.
 */
let activation = 0;
/** what the newest activation started, for the LOG (null: the show closed) */
let newest: { id: string; name: string; filler?: boolean } | null = null;
interface Landing { turn: number; id: string; name: string; data: SongData; at?: () => number; done: Promise<void> }
/** the newest song activation while it is under way */
let landing: Landing | null = null;

async function runActivation(load: Landing): Promise<void> {
  const busyDone = markBusy('load', `loading "${load.name}"`);
  try { await activateSongNow(load); } finally {
    busyDone();
    if (landing === load) landing = null;
    // (a decode that threw left the row's LOADING… on)
    const j = rowOf(load.id);
    if (j >= 0 && useApp.getState().songs[j].loading && !inflight.has(load.id)) void suppressDirty(async () => { useApp.getState().updateSong(j, { loading: false }); });
    // (overtaken: the switch, the row and the flags are the newer one's)
    if (load.turn === activation) endActivation(load.id);
  }
}

/** The newest activation is over, whether the engine took its song or not (no audio, a failed analysis, gone from the set). */
function endActivation(id: string): void {
  const switching = songSwitchingIn();
  // the clock was given a song the engine never took — one this activation overtook, or its own, removed since: the
  // engine's song gets it back. (An analysis that failed leaves its song's audio in the clock [W12].)
  if (switching !== null && (switching !== id || rowOf(id) < 0)) {
    noteSongSwitch(id);
    const j = E.songId ? rowOf(E.songId) : -1;
    resetPositionForActivation();
    if (j >= 0 && !useApp.getState().songs[j].filler) giveClock(useApp.getState().songs[j], songDataFor(E.songId!));
    else setBuffer(null);
  }
  endSongSwitch(id);
  // (removed while it loaded: its row is another song's now, which nothing loaded)
  const j = rowOf(id) < 0 && E.songId ? rowOf(E.songId) : -1;
  if (j >= 0) useApp.setState({ activeSong: j });
  if (!useApp.getState().ready) useApp.setState({ ready: true });
}

/** A song's audio into the clock — the original decode too (Settings › AUDIO can play the file's stereo or one side), which side carries timecode, and that side when it is loaded. */
function giveClock(song: Song, data: SongData): void {
  const side = tcSideFor(songChannel(song));
  setBuffer(data.buffer, data.stereo ?? data.buffer, side, data.tcBuffer && data.tcBufferSide === side ? data.tcBuffer : null);
}

async function activateSongNow(load: Landing): Promise<void> {
  const { data, id } = load;
  let i = rowOf(id);
  const song = useApp.getState().songs[i];
  if (!song) return;
  /** After a wait: false, and `i` the song's row as it is now — or true, and the song is not to be made active. */
  const overtaken = (): boolean => {
    i = rowOf(id);
    if (load.turn === activation) return i < 0;
    lastUsed.set(id, performance.now());
    if (newest && newest.id !== id) log('info', 'set list', `"${song.name}" was not made active — ${newest.filler ? 'a filler started' : `"${newest.name}" was picked`} while it loaded`);
    return true;
  };
  if (!data.buffer && !song.missing && song.source) {
    // on disk, not decoded yet (project open only decodes the active song): decode it now
    useApp.setState({ activeSong: i, drawer: false, songMenu: -1, ready: false, anStep: 0 });
    await suppressDirty(async () => { useApp.getState().updateSong(i, { loading: true }); });
    const ok = await loadSongAudio(i);
    if (!ok) log('warn', 'set list', `"${song.name}" · audio could not be decoded from ${song.source}`);
    if (overtaken()) return;
  }
  if (!data.buffer) { log('warn', 'set list', `"${song.name}" has no decoded audio${song.missing ? ' — Relink audio… (set list › ⋯)' : ''}`); useApp.setState({ activeSong: i, drawer: false, songMenu: -1, ready: true }); return; }
  // keep the most recently used songs decoded (Settings › MODELS & PROJECT › Songs kept decoded)
  const ri = recentActive.indexOf(song.id); if (ri >= 0) recentActive.splice(ri, 1);
  recentActive.unshift(song.id);
  const keep = await keepDecodedCount();
  if (overtaken()) return;
  if (recentActive.length > keep) recentActive.length = keep;
  const freed = trimDecodedAudio(recentActive, keep);
  if (!data.stereo && song.fingerprint && songChannel(song) !== 'stereo' && !audioCacheFor(song)) void writeAudioCache(song.id);
  if (freed) log('info', 'set list', `released the audio of ${freed} inactive song${freed === 1 ? '' : 's'}`);
  lastUsed.set(song.id, performance.now());
  autoDetectLtc(i, data);
  applySongChannel(useApp.getState().songs[i] ?? song, data); // L / R choice: play and analyse that side only
  // BACKUP [0.43.0]: while BACKUP is on the LIVE computer's analysis of the song (the mirror cache) plays here — over a
  // library analysis already in memory too (X3) — so keys land at the same times on both computers
  if (backupOn() && backupHooks.analysisFor && song.fingerprint) {
    const mirrored = await backupHooks.analysisFor(song.id, song.fingerprint.sha256, songChannel(useApp.getState().songs[i] ?? song)).catch(() => null);
    if (mirrored && mirrored !== data.analysis) data.analysis = mirrored;
    if (overtaken()) return;
  }
  // a STANDBY never analyses a song itself: without the LIVE computer's analysis it waits, as a song with no audio does
  // (the analysis' arrival activates it again)
  if (!data.analysis && !backupHooks.mayAnalyse(song.id)) {
    logOnce('info', 'backup', `wait-analysis:${song.id}`, `BACKUP — "${song.name}" waits for the LIVE computer's analysis: a STANDBY never analyses a song itself`);
    useApp.setState({ activeSong: i, drawer: false, songMenu: -1, ready: true });
    return;
  }
  // from the reset on the clock is this song's while the engine still holds the previous one until setActiveSong below:
  // the transport readings say so, and the UNREAL BRIDGE holds Unreal's last pose instead of the old song at 0 s
  noteSongSwitch(song.id);
  // (unguarded: the activation is past its own refusal, and this runs after its awaits, outside any synchronous mirror scope)
  // DECK SYNC's switch [0.59.9]: at the deck's playhead as it is now — asked here, after the decode, not when it was asked for
  resetPositionForActivation(load.at ? load.at() : 0);
  giveClock(useApp.getState().songs[i] ?? song, data);
  if (timecodeOutputOn()) void ensureTimecodeBuffer(i); // TIMECODE OUTPUT: the timecode side from the song cache (or derived / decoded once)
  useApp.setState({ activeSong: i, drawer: false, songMenu: -1, tcEditSong: -1 });
  let analysed = false;
  if (!data.analysis) {
    useApp.setState({ ready: false, anStep: 0 });
    anT0 = performance.now();
    const buffer = data.buffer;
    const channel = songChannel(useApp.getState().songs[i] ?? song);
    let A: Analysis;
    // (given up for another song it goes on without the ANALYZING steps: they are the newer one's to show)
    try {
      A = await analyzeBuffer(buffer, (k) => (load.turn === activation ? step(k) : new Promise((r) => setTimeout(r, 60))));
    } catch (err) {
      const e = err as Error;
      log('error', 'analysis', e.message || String(e), e.stack);
      if (!overtaken()) useApp.setState({ ready: true, err: String(e) });
      return;
    }
    const gone = overtaken();
    // the analysis of the audio the song has: not of a file relinked or a channel chosen since (then once more, on that)
    const now = useApp.getState().songs[i];
    const same = !!now && songDataFor(id) === data && (data.buffer === buffer || !data.buffer) && songChannel(now) === channel;
    if (same) data.analysis = A;
    // (the analysis is kept for the song's next activation)
    if (gone) { if (same && song.fingerprint) void writeAnalysisCache(song.id); return; }
    if (!same) return activateSongNow(load);
    analysed = true;
    log('info', 'analysis', `complete in ${((performance.now() - anT0) / 1000).toFixed(1)}s · ${Math.round(60 / A.beatDur)} BPM · ${A.beats.length} beats · ${A.sections.length} sections`);
    log('warn', 'stems', 'VOCALS and OTHER stems are derived from band analysis — no separation model loaded (fail-closed)');
  }
  const A = data.analysis!;
  if (data.tempoMap) {
    // tempo changes past the end of this audio (a map made on a longer cut) are left out: applyTempoMap refuses them [0.64.0]
    const fitted = fitTempoMap(data.tempoMap, A.dur);
    const past = data.tempoMap.length - (fitted?.length ?? 0);
    if (past) {
      data.tempoMap = fitted;
      log('warn', 'set list', `"${song.name}" · ${past} tempo change${past === 1 ? '' : 's'} past the song's end left out — check TEMPO`);
    }
    if (fitted) applyTempoMap(A, fitted); else clearTempoMap(A);
  }
  // user-edited / restored structure wins over the analysis' own segmentation
  if (data.sections && data.sections !== A.sections) { A.sections.length = 0; A.sections.push(...data.sections); data.sections = A.sections; }
  if (!data.seeded) {
    data.notes = buildSigNotes(A);
    data.seeded = true;
    log('info', 'analysis', `seeded ${data.notes.length} signal notes from the analysis`);
  }
  setActiveSong(song.id);
  // the active analysis changed: panels that render sections / events from E.A re-read it now, not on the next edit
  useApp.getState().bumpAnalysis();
  refreshSections();
  useApp.getState().updateSong(i, { bpm: A.bpm, dur: A.dur, nEv: A.allEvents.length, missing: false });
  // (the first lane is selected BY THE LOAD — kfSelAuto: F from another panel keys only a lane the user picked)
  useApp.setState({ ready: true, secIdx: secAt(A.sections, 0), selEv: 0, snSel: data.notes[0] ? data.notes[0].id : null, snCards: [], cueCards: [], ntMenu: null, edMenu: null, kfMenu: null, kfSel: data.kfTracks[0] ? data.kfTracks[0].id : null, kfSelAuto: true, selNote: null });
  bumpNotes();
  bumpKeyframes();
  bumpCues();
  void syncNative();
  markDirty();
  void import('./timecode').then((m) => prefetchNextSong(m.incomingShowSec(), m.currentFps())).catch(() => undefined);
  void warmSetList();
  // song library: a fresh analysis is cached and the record refreshed right away
  if (song.fingerprint) {
    if (analysed) { void writeAnalysisCache(song.id); markProjectDirty('song'); }
    void writeSongRecord(song.id);
  }
}

/**
 * FILLER [0.58.0]: make filler entry `i` the active one. It has no audio: the song before it stops (the transport holds no
 * buffer), the timecode outputs hold where that song stood, and the engine takes the filler with its silent loop timing
 * (fillers.ts fillerAnalysis) — its lanes, notes and routes are the active ones, and its clock starts on the live beat
 * (fillers.ts begins it on the switch). Synchronous: nothing to wait for, so a punt is a cut.
 */
function activateFillerNow(i: number, by: FillerBy): void {
  const song = useApp.getState().songs[i];
  if (!song?.filler) return;
  activation++;
  newest = { id: song.id, name: song.name, filler: true };
  const data = songDataFor(song.id);
  const spec = fillerSpecOf(song);
  // (built again on every start: its bars or BPM may have changed)
  data.analysis = fillerAnalysis(spec);
  data.tempoMap = undefined;
  data.seeded = true;   // no SIGNAL NOTES are seeded from a silent loop
  holdTimecodeForFiller();
  noteFillerStart(song.id, by, E.songId);
  setBuffer(null);
  resetPositionForActivation();
  useTransport.setState({ dur: Math.max(1, fillerLoopSecOf(spec)) });
  setActiveSong(song.id);
  useApp.getState().bumpAnalysis();
  refreshSections();
  useApp.setState({ activeSong: i, ready: true, drawer: false, songMenu: -1, tcEditSong: -1, secIdx: 0, selEv: 0, snSel: data.notes[0] ? data.notes[0].id : null, snCards: [], cueCards: [], ntMenu: null, edMenu: null, kfMenu: null, kfSel: data.kfTracks[0] ? data.kfTracks[0].id : null, kfSelAuto: true, selNote: null });
  bumpNotes();
  bumpKeyframes();
  bumpCues();
  markDirty();
}

interface AnalysisStatus { state: string; result?: { audioFile?: { audioUrl?: string } } }

/**
 * Inside the JUCE host, read a song's audio from a path: start a native
 * analysis job for the file (which also serves the bytes through the
 * resource provider) and decode the served audio.
 */
export async function reattachNative(song: { id: string; title: string; audio: { path: string } }): Promise<AudioBuffer | null> {
  if (!isNative() || !song.audio?.path) return null;
  try {
    const job = await invoke<{ jobId?: string; error?: string }>('startAudioAnalysis', [song.audio.path, { deepAnalysis: false }]);
    if (!job?.jobId) { log('warn', 'project', `"${song.title}" · ${job?.error || 'cannot open audio'}`); return null; }
    for (let i = 0; i < 600; i++) {
      const st = await invoke<AnalysisStatus>('getAudioAnalysisStatus', [job.jobId]);
      if (st.state === 'error' || st.state === 'cancelled' || st.state === 'missing') { log('warn', 'project', `"${song.title}" · native audio job ${st.state}`); return null; }
      if (st.state === 'complete' || st.result?.audioFile?.audioUrl) {
        const url = st.result?.audioFile?.audioUrl || `native-audio/${job.jobId}/audio`;
        const res = await fetch(url);
        if (!res.ok) return null;
        return await decodeAudio(await res.arrayBuffer());
      }
      await new Promise((r) => setTimeout(r, 140));
    }
  } catch (e) {
    log('warn', 'project', `"${song.title}" · ${(e as Error).message}`);
  }
  return null;
}

/**
 * Fast native path: the host registers the file and serves its bytes through the
 * resource provider (no analysis job — the old path ran a full native analysis
 * per song just to get the bytes, which made a set list open take minutes).
 * Older hosts do not have the call; that rejects and the job path is used.
 */
async function decodeNativeFile(path: string, title: string): Promise<AudioBuffer | null> {
  try {
    const f = await invoke<{ ok?: boolean; url?: string; error?: string }>('registerAudioFile', [path]);
    if (!f?.ok || !f.url) { if (f?.error) log('warn', 'project', `"${title}" · ${f.error}`); return null; }
    const res = await fetch(f.url);
    if (!res.ok) return null;
    return await decodeAudio(await res.arrayBuffer());
  } catch { return null; }
}

/** Decode audio at a path: native file route (job as a fallback), or (dev server) a fetch of the served song. */
export async function decodePath(path: string, title: string): Promise<AudioBuffer | null> {
  if (isNative()) return (await decodeNativeFile(path, title)) || reattachNative({ id: '', title, audio: { path } });
  if (path.startsWith('/__dev/') || path.startsWith('blob:') || path.startsWith('http')) {
    try { const res = await fetch(path); if (res.ok) return await decodeAudio(await res.arrayBuffer()); } catch { /* unavailable */ }
  }
  return null;
}

/**
 * The song library's record of a listed song's audio, for where its file is now: the record of its fingerprint, else
 * the one under its id (or at its stored path) — only one of the song's own bytes. A song that kept its id when its
 * audio changed (Relink audio…) left a record of other audio under that id: its file, decoded under this song's
 * fingerprint, would give the song that audio and cache that audio's analysis as the song's. A song with no
 * fingerprint yet (schema ≤ 2) cannot tell: it takes the record found, and the file it gives is hashed.
 */
function ownLibraryEntry(song: { id: string; fingerprint?: Fingerprint | null }, stored = ''): LibraryEntry | null {
  const sha = song.fingerprint?.sha256;
  const own = (e: LibraryEntry | null) => (e && (!sha || e.record.fingerprint?.sha256 === sha) ? e : null);
  return (sha && findMatch({ sha256: sha })) || recordFor(song.id, sha) || (stored ? own(findMatch({ path: stored, name: basename(stored) })) : null);
}

/**
 * Project open: audio for a stored song. Tries the stored path, then the song
 * library's last known location for those bytes, then the library's own copy
 * of them (sourceCopy.ts); hashes the file so schema ≤ 2 songs migrate to
 * fingerprint ids.
 */
export async function reattachFromLibrary(song: ProjectSong): Promise<ReattachResult> {
  const stored = song.audio?.path || '';
  const candidates: string[] = [];
  let own: LibraryEntry | null = null;
  if (stored) candidates.push(stored);
  if (isNative() || fs().kind !== 'native') {
    await libraryIndex().catch(() => undefined);
    own = ownLibraryEntry(song, stored);
    if (own?.record.audio?.path && !candidates.includes(own.record.audio.path)) candidates.push(own.record.audio.path);
  }
  // one after another: the library's own copy is looked for only when none of the others plays
  for (const next of [...candidates.map((p) => async () => (isNative() && !(await exists(p)) ? null : p)), async () => (own ? libraryAudio(own) : null)]) {
    const path = await next();
    const buffer = path ? await decodePath(path, song.title) : null;
    if (!path || !buffer) continue;
    let fingerprint: Fingerprint | null = song.fingerprint || null;
    if (!fingerprint && isNative()) fingerprint = await fingerprintPath(path, buffer.duration);
    if (path !== stored) log('info', 'project', `"${song.title}" · audio found at ${path} (stored path ${stored || '—'} unavailable)`);
    return { buffer, fingerprint, path };
  }
  if (stored) log('warn', 'project', `"${song.title}" · audio not found · ${stored} — Relink audio… in the set list`);
  return { buffer: null, fingerprint: song.fingerprint || null, path: stored };
}

// ---------- background audio loading (project open) ----------

const inflight = new Map<string, Promise<boolean>>();
let loadGen = 0;
let loopPromise: Promise<void> | null = null;
type Reattach = (song: ProjectSong) => Promise<ReattachResult | AudioBuffer | null>;
let backgroundReattach: Reattach = reattachFromLibrary;
const asReattachResult = (r: ReattachResult | AudioBuffer | null, path: string): ReattachResult | null => (r && 'buffer' in r ? r : r ? { buffer: r, fingerprint: null, path } : null);

/** how the last load of a song went — for the LOG lines that report pre-loads */
export const lastLoadStats = new Map<string, { audio: number; analysis: number; cache: boolean }>();

/**
 * Decode a listed song's audio now (project open defers every song but the active one).
 * The song folder's audio cache (its music channel as a mono WAV) is used when it matches;
 * otherwise the original file decodes, the timecode side is checked once, the channel is
 * applied, and the cache is written in the background for next time. A song that is not
 * active keeps only its music channel in memory. Idempotent per song.
 */
export function loadSongAudio(i: number, reattach: Reattach = backgroundReattach, opts: { original?: boolean } = {}): Promise<boolean> {
  const song = useApp.getState().songs[i];
  if (!song) return Promise.resolve(false);
  const d = songDataFor(song.id);
  if (d.buffer) return Promise.resolve(true);
  const running = inflight.get(song.id);
  if (running) return running;
  const p = (async () => {
    const t0 = performance.now();
    let buffer: AudioBuffer | null = null;
    let path = song.source;
    let viaCache = false;
    const cache = opts.original ? null : audioCacheFor(song);
    if (cache) { buffer = await decodePath(cache.path, song.name).catch(() => null); viaCache = !!buffer; }
    if (!buffer) {
      const r = asReattachResult(await reattach({ id: song.id, title: song.name, audio: { path: song.source, durationSec: song.dur }, tcOffset: song.tcOffset, bpm: song.bpm, fingerprint: song.fingerprint } as ProjectSong).catch(() => null), song.source);
      if (r?.buffer) { buffer = r.buffer; path = r.path || song.source; }
    }
    const tAudio = performance.now() - t0;
    const j = rowOf(song.id);
    // removed meanwhile, or another show opened that has the song too: this decode was the closed one's
    if (j < 0 || songDataFor(song.id) !== d) return false;
    if (!buffer) {
      await suppressDirty(async () => { useApp.getState().updateSong(j, { loading: false, missing: true }); });
      return false;
    }
    setDecoded(d, buffer);
    if (viaCache) {
      d.channelApplied = songChannel(song); // the cache IS the music channel
      d.ltcChecked = true;                  // the timecode side was read when the cache was made
    } else {
      autoDetectLtc(j, d);
      applySongChannel(useApp.getState().songs[j] ?? song, d);
    }
    const t1 = performance.now();
    // BACKUP [0.43.0]: while BACKUP is on the LIVE computer's analysis (the mirror cache) instead of the library's own
    // (X3: prefetch and the set list's warm-up decode here, before any activation); a STANDBY takes no analysis of its own
    const mirrored = backupOn() && backupHooks.analysisFor && song.fingerprint
      ? await backupHooks.analysisFor(song.id, song.fingerprint.sha256, songChannel(useApp.getState().songs[j] ?? song)).catch(() => null) : null;
    if (mirrored) d.analysis = mirrored;
    else if (!d.analysis && song.fingerprint && backupHooks.mayAnalyse(song.id)) {
      const entry = songEntry(song.id);
      if (entry) d.analysis = (await readAnalysisCache(entry, songChannel(useApp.getState().songs[j] ?? song)).catch(() => null)) || null;
    }
    lastLoadStats.set(song.id, { audio: tAudio, analysis: performance.now() - t1, cache: viaCache });
    // memory: a song that is not active keeps only its music channel
    if (useApp.getState().activeSong !== j && !opts.original) d.stereo = undefined;
    // the cache is written once, in the background, when the song plays one channel of its file
    if (!viaCache && !opts.original && song.fingerprint && songChannel(useApp.getState().songs[j] ?? song) !== 'stereo') { void writeAudioCache(song.id); void writeTimecodeCache(song.id); }
    const buf = buffer;
    await suppressDirty(async () => { useApp.getState().updateSong(j, { loading: false, missing: false, source: viaCache ? song.source : path, dur: song.dur ?? buf.duration }); });
    return true;
  })().finally(() => { if (inflight.get(song.id) === p) inflight.delete(song.id); });
  inflight.set(song.id, p);
  return p;
}

/**
 * TIMECODE OUTPUT: make a song's timecode side (the channel opposite its music channel) available —
 * from the stereo kept in memory, from the song folder's `cache/tc-<side>-16.wav`, or by decoding
 * the original file once (caching the side for next time). Hands it to the clock when the song is
 * active (a playing song gets its timecode branch started at the current position). Nothing for a
 * song set to ST.
 */
export async function ensureTimecodeBuffer(i: number): Promise<void> {
  const song = useApp.getState().songs[i];
  if (!song) return;
  const d = songDataFor(song.id);
  const side = tcSideFor(songChannel(song));
  if (!side) return;
  const stillActive = () => useApp.getState().songs[useApp.getState().activeSong]?.id === song.id;
  if (d.tcBuffer && d.tcBufferSide === side) { if (stillActive()) setTimecodeBuffer(d.tcBuffer, side); return; }
  if (d.stereo && d.stereo.numberOfChannels >= 2 && typeof d.stereo.getChannelData === 'function') {
    d.tcBuffer = monoFromChannel(d.stereo, side);
    d.tcBufferSide = side;
    if (stillActive()) setTimecodeBuffer(d.tcBuffer, side);
    return;
  }
  const key = `tc:${song.id}`;
  const running = inflight.get(key);
  if (running) { await running; return; }
  const p = (async () => {
    const t0 = performance.now();
    const cache = tcCacheFor(song);
    let buf: AudioBuffer | null = null;
    let how = 'from the song cache';
    if (cache) buf = await decodePath(cache.path, song.name).catch(() => null);
    if (!buf && song.source && !song.missing) {
      how = 'decoded from the original file (cached for next time)';
      const full = await decodePath(song.source, song.name).catch(() => null);
      if (full && full.numberOfChannels >= 2) { buf = monoFromChannel(full, side); void writeTimecodeCache(song.id); }
    }
    if (!buf) { log('warn', 'audio', `"${song.name}" · no timecode side to send (${cache ? 'the cached side could not be read' : 'the file has one channel or could not be decoded'})`); return false; }
    d.tcBuffer = buf;
    d.tcBufferSide = side;
    if (stillActive()) setTimecodeBuffer(buf, side);
    log('info', 'audio', `"${song.name}" · timecode side (${side}) ready ${how} · ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    return true;
  })().finally(() => { if (inflight.get(key) === p) inflight.delete(key); });
  inflight.set(key, p);
  await p;
}

/**
 * The show closes (another replaces the set list): the background passes stop, and a song still loading for it lands
 * nowhere — the next show's song of that id (the same audio) loads its own.
 */
export function cancelBackgroundLoading(): void {
  loadGen++;
  warmGen++;
  activation++;
  newest = null;
  inflight.clear();
}

/** Resolves when the current background pass is done (tests, diagnostics). */
export function backgroundLoading(): Promise<void> { return loopPromise || Promise.resolve(); }

/**
 * After a project opens: remember how to decode the songs that stayed on disk
 * and, on the desktop, check that their files still exist so a moved file shows
 * ⚠ NO AUDIO right away. Nothing is decoded here — a song decodes when it is
 * activated, and only the last two activated songs keep their audio in memory.
 * A song whose file is gone plays from the library's copy of it (sourceCopy.ts);
 * the songs that have no copy yet get one after that, in the background.
 */
export function prepareRemainingAudio(reattach: Reattach = reattachFromLibrary): Promise<void> {
  backgroundReattach = reattach;
  const gen = ++loadGen;
  loopPromise = (async () => {
    if (!isNative()) return;
    let gone = 0;
    for (const song of [...useApp.getState().songs]) {
      if (gen !== loadGen) return;
      if (songDataFor(song.id).buffer || song.missing || isFillerEntry(song)) continue;
      // (no path at all: dropped from Explorer before the library kept such a file, 0.65.4)
      const ok = !!song.source && (await exists(song.source).catch(() => false));
      if (gen !== loadGen) return;
      if (ok) continue;
      // the stored path is gone: the library may know a newer location (of the song's own bytes: ownLibraryEntry)
      const entry = ownLibraryEntry(song);
      const alt = entry?.record.audio?.path;
      const moved = alt && alt !== song.source && (await exists(alt).catch(() => false)) ? alt : null;
      if (moved && song.source) continue;
      const found = moved ?? (entry ? await libraryAudio(entry).catch(() => null) : null);
      if (gen !== loadGen) return;
      const j = useApp.getState().songs.findIndex((s) => s.id === song.id);
      if (j < 0 || useApp.getState().songs[j].source !== song.source) continue; // removed, or relinked meanwhile
      await suppressDirty(async () => { useApp.getState().updateSong(j, found ? { source: found } : { missing: true }); });
      if (!found) gone++;
      else if (song.source) log('warn', 'project', `"${song.name}" · ${song.source} is gone — the song plays from the copy in the song library, the audio it was added with (${found})`);
      else log('info', 'project', `"${song.name}" · saved with no file path — it plays from ${found}`);
    }
    if (gone) log('warn', 'project', `${gone} song${gone === 1 ? '' : 's'} not found at their stored path — Relink audio… in the set list`);
    if (gen === loadGen && warmOnOpen) void warmSetList().finally(() => { if (gen === loadGen) void keepSetCopies(); });
  })();
  return loopPromise;
}

/** Settings › MODELS & PROJECT › Songs kept decoded ('all' = the whole set list) */
export async function keepDecodedCount(): Promise<number> {
  const { useSettings } = await import('@/settings/settings');
  const v = String(useSettings.getState().set.keepDecoded ?? '8');
  return v === 'all' ? 9999 : Math.max(2, Number(v) || 8);
}
/** when a song's audio was last used (activated or pre-loaded): the oldest go first when the budget is full */
const lastUsed = new Map<string, number>();
/** the song pre-loaded for the next switch: its audio survives the trim until it is active itself */
let prefetchedId: string | null = null;
/**
 * Release decoded audio (and stem audio) beyond the budget: the songs in `keepIds` and the
 * pre-loaded next song stay, then the least recently used go first until `limit` remain.
 */
export function trimDecodedAudio(keepIds: string[], limit = 2): number {
  const songs = useApp.getState().songs;
  const decoded = songs.filter((s) => { const d = songDataFor(s.id); return !!(d.buffer || d.stereo); });
  let excess = decoded.length - limit;
  let freed = 0;
  const candidates = decoded.filter((s) => !keepIds.includes(s.id) && s.id !== prefetchedId).sort((a, b) => (lastUsed.get(a.id) ?? 0) - (lastUsed.get(b.id) ?? 0));
  for (const s of candidates) {
    if (excess <= 0) break;
    const d = songDataFor(s.id);
    if (d.buffer || d.stereo) { d.buffer = null; d.stereo = undefined; d.tcBuffer = undefined; d.tcBufferSide = undefined; d.channelApplied = undefined; freed++; excess--; }
    if (d.stems?.buffers && Object.keys(d.stems.buffers).length) d.stems.buffers = {};
  }
  return freed;
}
let warmGen = 0;
let warmOnOpen = true;
/** tests: keep a project open from pre-loading the rest of the set list */
export function setWarmOnOpen(on: boolean): void { warmOnOpen = on; }

/**
 * Pre-load the set list in the background — in TC order after the active song, then the
 * rest — up to the keep budget, one song at a time with a pause between, so any jump the
 * timecode makes lands on decoded audio. Restarted by every activation.
 */
export async function warmSetList(): Promise<void> {
  if (!isNative()) return;
  const gen = ++warmGen;
  const keep = await keepDecodedCount();
  const { useSettings } = await import('@/settings/settings');
  const { songs, activeSong } = useApp.getState();
  const ranges = tcRanges(songs, useSettings.getState().set.fps);
  const timed = ranges.filter((r) => !r.unset).sort((a, b) => a.start - b.start).map((r) => r.i);
  const at = timed.indexOf(activeSong);
  const after = at >= 0 ? timed.slice(at + 1) : timed;
  const before = at >= 0 ? timed.slice(0, at) : [];
  const unset = ranges.filter((r) => r.unset).map((r) => r.i).filter((i) => i !== activeSong);
  const plan = [...after, ...before, ...unset];
  let decoded = songs.filter((s) => !!songDataFor(s.id).buffer).length;
  let loaded = 0;
  for (const i of plan) {
    if (gen !== warmGen) return;
    if (decoded >= keep) break;
    const s = useApp.getState().songs[i];
    if (!s || s.missing || !s.source || songDataFor(s.id).buffer || inflight.has(s.id)) continue;
    const t0 = performance.now();
    const ok = await loadSongAudio(i);
    if (gen !== warmGen) return;
    if (ok) {
      decoded++; loaded++;
      lastUsed.set(s.id, performance.now());
      const st = lastLoadStats.get(s.id);
      log('info', 'set list', `pre-loaded "${s.name}" (${((performance.now() - t0) / 1000).toFixed(1)} s${st ? ` · audio ${(st.audio / 1000).toFixed(1)} s${st.cache ? ' from the song cache' : ''} · analysis ${(st.analysis / 1000).toFixed(1)} s` : ''})`);
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  if (loaded) log('info', 'set list', `${decoded} of ${songs.length} songs decoded and ready (Settings › MODELS & PROJECT › Songs kept decoded: ${keep >= 9999 ? 'all' : keep})`);
}
const recentActive: string[] = [];

/**
 * The song that will play after the active one: the next TC offset after the
 * incoming show time when a clock runs, else the next in set order.
 */
export function nextSongIndex(showSec: number | null, fpsSel: string): number {
  const { songs, activeSong } = useApp.getState();
  if (showSec != null) {
    const ranges = tcRanges(songs, fpsSel);
    let best = -1;
    for (const r of ranges) {
      if (songs[r.i].missing || r.unset || r.start <= showSec) continue;
      if (best < 0 || r.start < ranges[best].start) best = r.i;
    }
    if (best >= 0) return best;
  }
  for (let k = 1; k < songs.length; k++) {
    const j = (activeSong + k) % songs.length;
    if (!songs[j].missing && songs[j].source) return j;
  }
  return -1;
}

/**
 * Pre-load the next song — decode its audio and restore its cached analysis now, while the
 * current one plays — so activating it is instant. One song at a time; idempotent.
 */
export async function prefetchNextSong(showSec: number | null, fpsSel: string): Promise<void> {
  const i = nextSongIndex(showSec, fpsSel);
  const song = i >= 0 ? useApp.getState().songs[i] : undefined;
  if (!song) return;
  prefetchedId = song.id;
  if (songDataFor(song.id).buffer) return;
  if (inflight.has(song.id)) return; // already decoding (loadSongAudio dedupes; the log line should not double)
  const t0 = performance.now();
  const ok = await loadSongAudio(i);
  if (ok) lastUsed.set(song.id, performance.now());
  if (ok && timecodeOutputOn()) void ensureTimecodeBuffer(i); // its timecode side too, so the switch keeps the timecode running
  if (ok && prefetchedId === song.id) { const st = lastLoadStats.get(song.id); log('info', 'set list', `pre-loaded "${song.name}" for an instant switch (${((performance.now() - t0) / 1000).toFixed(1)} s${st ? ` · audio ${(st.audio / 1000).toFixed(1)} s${st.cache ? ' from the song cache' : ''} · analysis ${(st.analysis / 1000).toFixed(1)} s` : ''}${songDataFor(song.id).analysis ? '' : ' · no cached analysis: its first activation analyses'})`); }
}

/** Native File › Add song / drawer on the desktop: fingerprint the path, then load it through the analysis job. */
export async function importSongByPath(path: string): Promise<void> {
  const name = basename(path, true);
  const show = workspaceGeneration();
  log('info', 'set list', `adding "${basename(path)}"`);
  const [fp, buffer] = await Promise.all([fingerprintPath(path), decodePath(path, name)]);
  if (!buffer) { log('error', 'set list', `could not load "${path}"`); return; }
  await addAndAnalyze(name, buffer, path, fp ? { ...fp, durationSec: buffer.duration } : null, undefined, show);
}

/**
 * Drawer › FROM LIBRARY: add a library song to the set (audio from its last known path, else the library's own copy of
 * it), under the record's own id — the song is that record's (songIdentity.ts rule 3). Audio already in the set is loaded instead. A leftover record —
 * its id names other bytes than its own (an older build kept a song's id over a relink) — first takes the id a project
 * open would give it (settledIdFor) and is re-keyed in its own folder (rekeySongRecord): added under the id of other
 * bytes, it would hold that id against the song whose bytes it names, and that song's next add would miss its own
 * record and make it a second folder. A re-key that is refused adds nothing. A record whose id fits but a song of other
 * audio in the set has is not added either.
 */
export async function addFromLibrary(entry: LibraryEntry): Promise<void> {
  let rec = entry.record;
  let at = entry;
  const show = workspaceGeneration();
  const app = useApp.getState();
  const sha = rec.fingerprint?.sha256;
  const dup = app.songs.findIndex((s) => (sha && s.fingerprint?.sha256 === sha) || (s.id === rec.id && (!sha || !s.fingerprint?.sha256)));
  if (dup >= 0) { log('info', 'set list', `"${rec.title}" is already in the set`); void activateSong(dup); return; }
  let id = rec.id;
  if (sha && !idFits(rec.id, sha)) {
    await libraryIndex().catch(() => undefined);
    const has = (i: string, s: string) => !!recordFor(i, s);
    id = settledIdFor({ id: rec.id, sha, own: has(rec.id, sha) }, new Set(useApp.getState().songs.map((s) => s.id)), has);
    const r = await rekeySongRecord({ id: rec.id, sha }, id);
    if (r.outcome !== 'rekeyed' || !r.entry) { log('error', 'set list', `"${rec.title}" not added — its library record's id ${rec.id} names other audio, and the record could not be re-keyed to ${id} in its folder (${entry.dir})${r.why ? ` — ${r.why}` : r.outcome === 'held' && r.entry ? ` — another folder already holds that record (${r.entry.dir})` : ''}; nothing was changed`); return; }
    at = r.entry;
    rec = at.record;
  } else if (app.songs.some((s) => s.id === rec.id)) { log('warn', 'set list', `"${rec.title}" not added — its library record's id ${rec.id} is another song's in this set, of other audio (${entry.dir}); add its audio file instead`); return; }
  let path = rec.audio?.path || '';
  let buffer = path && (!isNative() || (await exists(path))) ? await decodePath(path, rec.title) : null;
  if (!buffer) {
    // its file is gone: the library's own copy of it (sourceCopy.ts)
    const kept = await libraryAudio(at).catch(() => null);
    buffer = kept ? await decodePath(kept, rec.title) : null;
    if (kept && buffer) { log('info', 'set list', `"${rec.title}" · ${path || 'its file'} is gone — added from the copy in the song library (${kept})`); path = kept; }
  }
  if (buffer) { await addAndAnalyze(rec.title, buffer, path, rec.fingerprint, id, show); return; }
  if (workspaceGeneration() !== show) { log('warn', 'set list', `"${rec.title}" not added — the show it was picked for was closed`); return; }
  // audio unavailable: list the song with its work so the user can Relink audio… — unless it came in meanwhile
  const again = useApp.getState().songs.findIndex((s) => (sha && s.fingerprint?.sha256 === sha) || s.id === id);
  if (again >= 0) { log('info', 'set list', `"${rec.title}" is already in the set`); void activateSong(again); return; }
  useApp.getState().addSong({ name: rec.title, dur: rec.fingerprint?.durationSec ?? null, bpm: rec.bpm, nEv: null, source: path, id, fingerprint: rec.fingerprint, missing: true, tcOffset: rec.tcOffset, channel: rec.channel, dj: djLinkOf(rec.dj) });
  await restoreFromLibrary(id);
  if (rowOf(id) >= 0) useApp.setState({ activeSong: rowOf(id) });
  log('warn', 'set list', `"${rec.title}" added without audio (${path || 'no path on record'}) — Relink audio… (set list › ⋯) · ${recordSummary(rec)}`);
}

/**
 * Set list › Relink audio…: point a song at a file again. The fingerprint is
 * checked — different bytes are accepted with a warning and the work is kept.
 * What was made from the old bytes is not: the spectrogram, the analysis' own
 * sections, the library's caches, the ESSENTIA analysis; and from another cut
 * (not the same length) the stems, the AS capture and tempo changes past the
 * new end. The song takes the id of its new bytes (songIdentity.ts: the file
 * id, or an alternate when another song of the set has it) and its library
 * record follows it (libraryStore.ts relinkSongRecord). Refused, when the record
 * would have to move, while a song.json the library cannot read may be the
 * record of the song or of the new file (libraryStore.heldBack: the song's
 * title, the title an import of the file would get, the ids, the fingerprints):
 * nothing is half-done, and the LOG names the file. Any other song relinks as if
 * the library were read in full.
 */
export async function relinkSong(i: number, path: string): Promise<boolean> {
  const app = useApp.getState();
  const song = app.songs[i];
  if (!song || !path) return false;
  const show = workspaceGeneration();
  // after every wait: is it still this show, with the song in it — and on which row
  const gone = (): boolean => {
    if (workspaceGeneration() === show && rowOf(song.id) >= 0) return false;
    log('warn', 'set list', `"${song.name}" · not relinked — it left the set while the file was read`);
    return true;
  };
  const buffer = await decodePath(path, song.name);
  if (!buffer) { log('error', 'set list', `"${song.name}" · could not read ${path}`); return false; }
  const fp = isNative() ? await fingerprintPath(path, buffer.duration) : null;
  // the bytes the song's work was last made against: its own fingerprint (not hashed yet: its library record's) — and
  // its record is the one of that identity, never one under its id of other audio
  await libraryIndex(true).catch(() => undefined);
  if (gone()) return false;
  const fromEntry = recordFor(song.id, song.fingerprint?.sha256);
  const before = song.fingerprint ?? fromEntry?.record.fingerprint;
  const sameAudio = !!fp && !!before && before.sha256 === fp.sha256;
  const beforeSec = before?.durationSec ?? song.dur;
  const sameCut = sameAudio || (beforeSec != null && Math.abs(beforeSec - buffer.duration) <= SAME_LENGTH_SEC);
  // the id names the bytes: kept when it already does, else the file's id — or an alternate, when another song of the set has that
  const id = fp ? songIdFor(fp.sha256, useApp.getState().songs.filter((s) => s.id !== song.id).map((s) => s.id), song.id) : song.id;
  const moves = !!fp && (id !== song.id || !sameAudio);
  const held = moves && fp ? heldBack([song.name, basename(path, true)], [song.id, id, fileId(fp.sha256)], [before?.sha256, fp.sha256]) : [];
  if (held.length) { log('error', 'set list', `"${song.name}" · not relinked — ${heldBackWhy(held, 'the record of the song or of the new file')}; nothing was changed. Make ${held.length === 1 ? 'that file' : 'those files'} readable (close the program holding ${held.length === 1 ? 'it' : 'them'}, make ${held.length === 1 ? 'it' : 'them'} available offline, or restore ${held.length === 1 ? 'its' : 'their'} song.json.bak — SHOW CHECK › SHOW FOLDER opens ${held.length === 1 ? 'the folder' : 'each folder'}), then relink`); return false; }
  if (fp && song.fingerprint && song.fingerprint.sha256 !== fp.sha256) log('warn', 'set list', `"${song.name}" · the relinked file has different audio (fingerprint changed) — notes, keyframes and cues were kept`);
  if (fp && id !== song.id && id !== fileId(fp.sha256)) log('info', 'set list', `"${song.name}" · another song in the set has this file's id — this one is ${id}`);
  // no AS capture is recorded or saved for the song until its record and capture have moved (laneCapture.ts holdLaneCapture)
  const release = await holdLaneCapture([song.id, id]);
  try {
    if (gone()) return false;
    const row = rowOf(song.id);
    // the song's work, its SONG routes and its per-song transport values all follow the new id — and the set list says
    // who the song is now in the same step: nothing in between finds the new id with the old audio's identity
    if (id !== song.id) { renameSongData(song.id, id); remapSongIds(new Map([[song.id, id]])); }
    useApp.getState().updateSong(row, { id, source: path, fingerprint: fp || song.fingerprint, missing: false, dur: buffer.duration });
    const d = songDataFor(id);
    setDecoded(d, buffer);
    d.analysis = null;
    if (!sameAudio) {
      d.spec = null;
      if (!d.sectionsEdited) d.sections = undefined; // the old analysis' own segmentation: the new analysis makes its own
      if (!sameCut && d.stems) {
        d.stems = undefined;
        d.stemsDir = undefined;
        log('warn', 'stems', `"${song.name}" · the relinked file is not the same length — its stems were separated from another cut and are detached (Create stems again; their files stay in the song folder)`);
      }
      // the ESSENTIA analysis in memory is of the old bytes (its essentia.json goes with the library's caches): read again
      const { forgetEssSong } = await import('./essentia');
      forgetEssSong(song.id);
      forgetEssSong(id);
    }
    // tempo changes past the relinked file's end (another, shorter cut): validateTempoMap refuses them, so the
    // activation, the project's next open and a restore from the library would all fail on them
    if (d.tempoMap) {
      const n = d.tempoMap.length;
      const fitted = fitTempoMap(d.tempoMap, buffer.duration);
      if (!fitted || fitted.length !== n) {
        d.tempoMap = fitted;
        const gone = n - (fitted?.length ?? 0);
        log('warn', 'set list', `"${song.name}" · ${fitted ? `${gone} tempo change${gone === 1 ? '' : 's'} past the relinked file's end dropped` : 'its tempo map does not fit the relinked file and was dropped'} — check TEMPO`);
      }
    }
    // the library's record is restored over the song's work only where it is that work: a record that did not move or
    // merge (a locked song.json, a full disk) is another song's, or the work as it was last written
    let restore = !!fp;
    if (moves) restore = !!(await relinkSongRecord({ id: song.id, sha: before?.sha256 ?? null }, id));
    await relinkLaneCapture(id, fromEntry?.dir ?? null, songEntry(id)?.dir ?? null, sameCut);
    if (restore) {
      const entry = await restoreFromLibrary(id).catch(() => null);
      if (entry && !d.notes.length && !d.cues.length) log('info', 'library', `"${song.name}" · ${recordSummary(entry.record)} from the song library`);
    }
  } finally {
    release();
  }
  log('info', 'set list', `"${song.name}" · audio relinked → ${path}`);
  markProjectDirty('project');
  await activateSong(rowOf(id), { again: true });
  if (fp) void keepSourceCopy(id);
  return true;
}

/** Switch to song `i` (set-list click). */
export function loadSong(i: number): void {
  const app = useApp.getState();
  if (i === app.activeSong || !app.songs[i]) return;
  log('info', 'set list', `load "${app.songs[i].name}"`);
  void activateSong(i);
}

/**
 * Set list › Remove from set. A fingerprinted song's work is written into its library record first — it is what
 * + FROM LIBRARY brings back — and the song leaves the set only once that write went through: when it cannot be kept
 * (a song.json the library cannot read may be the song's, a locked or full disk) the song stays in the set, with a LOG
 * error saying why, so its work is still in the show. Returns whether it was removed.
 */
export async function removeSong(i: number): Promise<boolean> {
  const song = useApp.getState().songs[i];
  if (!song) return false;
  if (song.fingerprint) {
    let why = '';
    const kept = await writeSongRecord(song.id, (w) => { why = w; });
    if (!kept) { log('error', 'set list', `"${song.name}" not removed from the set — its work could not be kept in the song library (${why || 'the record was not written'}); it stays in the set, and in the show`); return false; }
  }
  // the set may have changed while the record was written: the song by its id, not by the index it had
  const j = useApp.getState().songs.findIndex((s) => s.id === song.id);
  if (j < 0) return false;
  useApp.getState().removeSong(j);
  const next = useApp.getState();
  if (E.songId === song.id) {
    // FILLER [0.58.0]: the entry after a removed song is never started when it is a filler (its cue, its MOODS) — the
    // next song is loaded instead, and with none nothing is
    const k = next.songs[next.activeSong] && !next.songs[next.activeSong].filler ? next.activeSong : next.songs.findIndex((s) => !s.filler);
    if (k >= 0) void activateSong(k);
    else { setBuffer(null); setActiveSong(null); useApp.setState({ ready: true }); useApp.getState().bumpAnalysis(); refreshSections(); }
  }
  return true;
}

// ---------- channel (L / R) and the timecode on the other side ----------

/**
 * Set list › L · ST · R: play and analyse one channel only (clients deliver
 * music on one side and LTC on the other). The analysis is per channel, so the
 * song is analysed again; its work (notes, keys, cues, sections) is kept.
 */
export async function setSongChannel(i: number, ch: SongChannel): Promise<void> {
  const app = useApp.getState();
  const song = app.songs[i];
  if (!song || songChannel(song) === ch) return;
  useApp.getState().updateSong(i, { channel: ch === 'stereo' ? undefined : ch });
  const d = songDataFor(song.id);
  d.analysis = null;
  d.tcBuffer = undefined; d.tcBufferSide = undefined; // the timecode side moved with the music channel
  if (!(d.stereo && d.stereo.numberOfChannels > 1)) { d.buffer = null; d.stereo = undefined; d.channelApplied = undefined; } // only the old music channel in memory: decode the file again
  markProjectDirty('song');
  log('info', 'set list', `"${song.name}" · music channel → ${channelLabel(ch)}${ch === 'stereo' ? '' : ' (mono)'} · analysing again`);
  if (app.activeSong === i) {
    const drawer = useApp.getState().drawer;
    await activateSong(i, { again: true });
    if (drawer) useApp.setState({ drawer: true });
  } else if (d.buffer) {
    applySongChannel(useApp.getState().songs[i], d);
  }
  if (song.fingerprint) void writeSongRecord(song.id);
}

/**
 * Set list › Read timecode (LTC): decode the timecode channel (the side that is
 * not the music) and set the song's TC offset to the show-clock value at the
 * file's first sample.
 */
export async function readSongTimecode(i: number): Promise<boolean> {
  const song = useApp.getState().songs[i];
  if (!song) return false;
  const d = songDataFor(song.id);
  if (d.buffer && !(d.stereo && d.stereo.numberOfChannels > 1) && d.buffer.numberOfChannels < 2 && songChannel(song) !== 'stereo') { d.buffer = null; d.channelApplied = undefined; } // only the music channel in memory: decode the file again
  if (!d.buffer && !song.missing && song.source) await loadSongAudio(i, backgroundReattach, { original: true });
  const cands = timecodeChannels(song, d);
  if (!cands.length) { log('warn', 'set list', `"${song.name}" · no decoded audio to read timecode from`); return false; }
  for (const c of cands) {
    const r = decodeLtc(c.data, c.sampleRate);
    if (!r || r.frames.length < 4) continue;
    const offset = ltcOffsetAtZero(r);
    const j = rowOf(song.id);
    if (j < 0) return false;   // removed while its audio was read
    useApp.getState().setSongTcOffset(j, offset);
    log('info', 'set list', `"${song.name}" · ${describeLtc(r)} on the ${c.ch} channel → TC offset ${offset}`);
    const { useSettings } = await import('@/settings/settings');
    const fps = useSettings.getState().set.fps;
    if (fps !== r.rate) log('warn', 'timecode', `"${song.name}" · the LTC runs at ${r.rate} but Settings › TIMECODE frame rate is ${fps} — match it for exact show-clock values`);
    if (song.fingerprint) void writeSongRecord(song.id);
    return true;
  }
  log('warn', 'set list', `"${song.name}" · no LTC found on the ${cands.map((c) => c.ch).join(' or ')} channel (first 20 s)`);
  return false;
}

/**
 * First look at a stereo song (activation, import): when one side carries LTC
 * timecode, the other side is the music. Sets the channel unless the user
 * chose one, and reads the TC offset unless one is set. Runs once per decode.
 */
export function autoDetectLtc(i: number, d: SongData): boolean {
  const song = useApp.getState().songs[i];
  if (!song || d.ltcChecked) return false;
  d.ltcChecked = true;
  const base = d.stereo && d.stereo.numberOfChannels > 1 ? d.stereo : d.buffer;
  if (!base || !(base.numberOfChannels >= 2) || typeof base.getChannelData !== 'function') return false;
  const chosen = songChannel(song);
  const tcUnset = !song.tcOffset || song.tcOffset === '00:00:00:00';
  if (chosen !== 'stereo' && !tcUnset) return false;
  const sides: ('left' | 'right')[] = chosen === 'left' ? ['right'] : chosen === 'right' ? ['left'] : ['left', 'right'];
  for (const side of sides) {
    const r = decodeLtc(base.getChannelData(side === 'right' ? 1 : 0), base.sampleRate);
    if (!r || r.frames.length < 4) continue;
    const patch: Partial<Song> = {};
    if (chosen === 'stereo') { patch.channel = side === 'left' ? 'right' : 'left'; d.analysis = null; }
    if (tcUnset) patch.tcOffset = ltcOffsetAtZero(r);
    useApp.getState().updateSong(i, patch);
    log('info', 'set list', `"${song.name}" · ${describeLtc(r)} on the ${side} channel${patch.channel ? ` → music = ${patch.channel} channel (mono), analysing that side` : ''}${patch.tcOffset ? ` · TC offset ${patch.tcOffset}` : ''}`);
    markProjectDirty('song');
    if (song.fingerprint) void writeSongRecord(song.id);
    return true;
  }
  return false;
}
