/**
 * Lane capture — record an external analyzer's lanes against the song while it
 * plays, then turn them into Signal Notes (`lanesToNotes.ts`).
 *
 * Arm it in SIGNAL NOTES (● AS CAPTURE), play the song: every message from an
 * enabled plugin that records (`capture` not `false`; the AudioSlice plugin
 * listening to this machine's output) is stamped with the song position that
 * was being HEARD when it arrived (`heardPosAt`, so the output latency is
 * already accounted for) and kept per song. ⚡ AS → NOTES converts the active
 * song's capture. Nothing here touches the notes until that button is pressed;
 * the capture is kept per song and saved in the song's folder under AudioSlice
 * (capture.json) — the notes are the product.
 */
import { create } from 'zustand';
import { onOscIn, type OscInMsg } from './oscIn';
import { analyzerLaneForAddress, analyzerValueFromArgs, type AnalyzerLane, type AnalyzerPlugin } from './analyzers';
import { heardPosAt, rate, useTransport } from './clock';
import { E, setNotes } from './state';
import { bumpNotes, newNoteId, pushUndo } from './notes';
import { captureToNotes, estimateCaptureOffsets, type CapEvent, type CapLane, type ConvertResult, type ToNotesOptions } from './lanesToNotes';
import { songEntry } from './libraryStore';
import { hooks as backupHooks } from './backupHooks';
import { dirname, fs, join, probe } from '@/persist/fs';
import { log, logOnce } from '@/log/log';

export interface LaneCapture {
  songId: string;
  pluginId: string;
  pluginName: string;
  lanes: Record<string, CapLane>;
  events: CapEvent[];
  counts: Record<string, number>;
  firstT: number;
  lastT: number;
  /** page clock of the last event, for the REC indicator */
  lastWall: number;
  dropped: number;
  /**
   * the capture file whose events this capture holds (read by ensureLaneCaptureLoaded, or written by saveLaneCapture);
   * unset for one recording began before its song's file was read — the file's events are added before a save
   */
  file?: string;
}

interface State { armed: boolean; captures: Record<string, LaneCapture>; rev: number }
export const useLaneCapture = create<State>(() => ({ armed: false, captures: {}, rev: 0 }));

/** level lanes are kept at most this often per lane (hits and pulses always) */
export const LEVEL_SAMPLE_MS = 40;
export const CAPTURE_MAX_EVENTS = 600000;

export interface CaptureContext {
  playing: boolean;
  rate: number;
  songId: string | null;
  heardPos: (wallMs: number) => number;
  laneFor: (address: string) => { plugin: AnalyzerPlugin; lane: AnalyzerLane } | null;
  readValue: (plugin: AnalyzerPlugin, lane: AnalyzerLane, args: unknown[]) => number | null;
  /** per lane key: page clock of the last level sample kept */
  lastLevelAt: Map<string, number>;
}

export interface CapturedRow { songId: string; plugin: AnalyzerPlugin; lane: CapLane; event: CapEvent; wall: number }

/** Pure: the events one inbound batch contributes, given the transport context (tested). */
export function eventsFromBatch(msgs: OscInMsg[], ctx: CaptureContext): CapturedRow[] {
  if (!ctx.playing || !ctx.songId) return [];
  const out: CapturedRow[] = [];
  for (const m of msgs) {
    const hit = ctx.laneFor(m.address);
    if (!hit || hit.plugin.capture === false || !hit.plugin.enabled()) continue;   // [0.51.0] a plugin that opts out is never recorded
    const v = ctx.readValue(hit.plugin, hit.lane, m.args);
    if (v == null) continue;
    if (hit.lane.kind === 'level') {
      const last = ctx.lastLevelAt.get(hit.lane.key) ?? -1e9;
      if (m.at - last < LEVEL_SAMPLE_MS) continue;
      ctx.lastLevelAt.set(hit.lane.key, m.at);
    } else if (v <= 0) {
      continue;   // the zero that follows a hit / tick is the source going quiet
    }
    const t = ctx.heardPos(m.at);
    if (!Number.isFinite(t) || t < 0) continue;
    out.push({ songId: ctx.songId, plugin: hit.plugin, lane: { key: hit.lane.key, name: hit.lane.name, color: hit.lane.color, kind: hit.lane.kind }, event: { t: Math.round(t * 10000) / 10000, key: hit.lane.key, v: Math.max(0, Math.min(1, v)) }, wall: m.at });
  }
  return out;
}

// ---------- the capture file: <song folder>/AudioSlice/capture.json ----------

export const CAPTURE_DIR = 'AudioSlice';
export const CAPTURE_FILE = 'capture.json';
export const CAPTURE_SCHEMA = 'strukture.audioslice.capture.v1';
/** while recording, the file is refreshed this often; always on stop and on clear */
export const CAPTURE_SAVE_MS = 15000;

export interface CaptureFile {
  schema: string;
  songId: string;
  pluginId: string;
  pluginName: string;
  savedAt: string;
  lanes: Record<string, CapLane>;
  /** [song seconds, lane key, value] */
  events: [number, string, number][];
  dropped: number;
}

/** Pure: the on-disk form (compact rows; ~25 bytes per event). */
export function encodeCapture(cap: LaneCapture, savedAt = new Date().toISOString()): CaptureFile {
  return {
    schema: CAPTURE_SCHEMA, songId: cap.songId, pluginId: cap.pluginId, pluginName: cap.pluginName, savedAt,
    lanes: cap.lanes, events: cap.events.map((e) => [e.t, e.key, e.v]), dropped: cap.dropped,
  };
}

/** Pure: a file back into a capture (counts and span rebuilt); null when it is not one of ours. */
export function decodeCapture(raw: unknown): LaneCapture | null {
  const f = raw as Partial<CaptureFile> | null;
  if (!f || typeof f !== 'object' || f.schema !== CAPTURE_SCHEMA || typeof f.songId !== 'string' || !Array.isArray(f.events) || !f.lanes || typeof f.lanes !== 'object') return null;
  const lanes: Record<string, CapLane> = {};
  for (const [k, l] of Object.entries(f.lanes as Record<string, Partial<CapLane>>)) {
    if (l && typeof l.key === 'string' && typeof l.name === 'string' && (l.kind === 'level' || l.kind === 'hit' || l.kind === 'pulse')) lanes[k] = { key: l.key, name: l.name, color: typeof l.color === 'string' ? l.color : '#8a90a0', kind: l.kind };
  }
  const events: CapEvent[] = [];
  const counts: Record<string, number> = {};
  let firstT = Infinity;
  let lastT = -Infinity;
  for (const row of f.events) {
    if (!Array.isArray(row) || row.length < 3) continue;
    const [t, key, v] = row as [unknown, unknown, unknown];
    if (typeof t !== 'number' || !Number.isFinite(t) || typeof key !== 'string' || typeof v !== 'number' || !lanes[key]) continue;
    events.push({ t, key, v: Math.max(0, Math.min(1, v)) });
    counts[key] = (counts[key] || 0) + 1;
    if (t < firstT) firstT = t;
    if (t > lastT) lastT = t;
  }
  return {
    songId: f.songId, pluginId: typeof f.pluginId === 'string' ? f.pluginId : 'audioslice', pluginName: typeof f.pluginName === 'string' ? f.pluginName : 'AudioSlice',
    lanes, events, counts, firstT: events.length ? firstT : 0, lastT: events.length ? lastT : 0, lastWall: 0, dropped: typeof f.dropped === 'number' ? f.dropped : 0,
  };
}

/**
 * `<song folder>/AudioSlice/capture.json` — the folder of the song's own library record (libraryStore.ts songEntry: its
 * id and its fingerprint), never one under its id of other audio — or null for a song the library has no record of.
 */
export function captureFilePath(songId: string): string | null {
  const entry = songEntry(songId);
  return entry ? join(entry.dir, CAPTURE_DIR, CAPTURE_FILE) : null;
}

let lastSaveAt = 0;
/** the saves, one after another: each finds its file when its turn comes */
let saving: Promise<unknown> = Promise.resolve();
/** capture files that are there (or may be) but were not read as one: the next save keeps the file as capture.json.bak */
const unread = new Set<string>();
/** capture files of another cut a relink could not set aside: never loaded, kept as capture.json.bak by the next save */
const stuck = new Set<string>();
/** songs whose Relink audio… is in flight (holdLaneCapture): nothing is recorded or saved for them until it is done */
const held = new Set<string>();

/**
 * Relink audio… (engine/songs.ts relinkSong) is about to give these song ids new audio, and maybe another folder:
 * from now until the returned release, no event is recorded for them (the audio heard is being replaced) and no save
 * is written — a save in that window found the folder the capture was moving into and merged the old audio's events
 * into its capture.json. Resolves once the saves already under way are written.
 */
export async function holdLaneCapture(ids: readonly string[]): Promise<() => void> {
  const mine = ids.filter((id) => !held.has(id));
  for (const id of mine) held.add(id);
  await saving.catch(() => undefined);
  return () => { for (const id of mine) held.delete(id); };
}

/**
 * Write the song's capture into its folder (atomic). Returns false when there is nothing or nowhere to write, or while
 * the song's relink is in flight (holdLaneCapture). A capture.json whose events the capture does not hold yet —
 * recording began before the song's file was read (SIGNAL NOTES closed, a relink) — is read first and its events kept
 * ahead of the new ones: a save never writes over a capture it has not read, and one it cannot read is kept as
 * capture.json.bak.
 */
export function saveLaneCapture(songId: string | null = E.songId, reason = ''): Promise<boolean> {
  if (!songId) return Promise.resolve(false);
  const first = useLaneCapture.getState().captures[songId];
  if (!first || !first.events.length || held.has(songId)) return Promise.resolve(false);
  const run = saving.catch(() => undefined).then(() => writeCapture(songId, reason));
  saving = run;
  return run;
}

async function writeCapture(songId: string, reason: string): Promise<boolean> {
  if (held.has(songId)) return false; // a relink began while this save waited its turn
  // the file is found now, not when the save was asked for: the song's record may have moved meanwhile
  const path = captureFilePath(songId);
  if (!path) { log('warn', 'notes', 'AS capture not saved — this song has no library folder yet (it is kept in memory for this session)'); return false; }
  // BACKUP [0.43.0] (I10): a STANDBY never writes into a song folder it had before the copy
  let w: 'write' | 'queue' | 'skip' = 'write';
  try { w = backupHooks.libraryWrite(songId, 'record'); } catch { w = 'write'; }
  if (w !== 'write') { logOnce('info', 'notes', `backup-capture:${songId}`, 'AS capture kept in memory on this STANDBY computer — its song folder is never written while BACKUP copies the show'); return false; }
  try {
    const t0 = performance.now();
    const f = fs();
    await ensureLaneCaptureLoaded(songId);
    const cap = useLaneCapture.getState().captures[songId];
    if (!cap || !cap.events.length) return false; // cleared meanwhile
    const backup = unread.has(path) || stuck.has(path);
    await f.mkdir(dirname(path)).catch(() => undefined);
    await f.writeText(path, JSON.stringify(encodeCapture(cap)), backup);
    cap.file = path;
    unread.delete(path);
    stuck.delete(path);
    lastSaveAt = performance.now();
    log('info', 'notes', `AS capture saved${reason ? ` (${reason})` : ''} · ${cap.events.length.toLocaleString()} events → ${path}${backup ? ` · the file there it could not read kept as ${CAPTURE_FILE}.bak` : ''} (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
    return true;
  } catch (e) {
    log('warn', 'notes', `AS capture not saved · ${(e as Error).message}`);
    return false;
  }
}

/**
 * The open show closes (project.ts resetWorkspace: another project opens, a new one starts): every capture recorded
 * this session (an event came in live: lastWall) is saved into its song's folder first — its song is still in the set —
 * then all of them leave memory. One left in memory was renamed by the next show's open onto its song of that id (a
 * song whose stored id a re-key changed) and, read from another file, took the place of that song's own capture.json at
 * its next save; each show's songs read their captures from their own folders. One that cannot be saved (its song has
 * no folder yet, a capture.json it cannot write) goes too: the LOG says so, it is not "kept for this session".
 */
export async function closeLaneCaptures(): Promise<void> {
  for (const [id, cap] of Object.entries(useLaneCapture.getState().captures)) {
    if (!cap.events.length || cap.lastWall <= 0) continue;
    const saved = await saveLaneCapture(id, 'the show closes').catch(() => false);
    if (!saved) log('warn', 'notes', `AS capture not kept — ${cap.events.length.toLocaleString()} events recorded on ${id} could not be saved into its song folder (see the line above) and leave memory with the show`);
  }
  if (Object.keys(useLaneCapture.getState().captures).length) useLaneCapture.setState((s) => ({ captures: {}, rev: s.rev + 1 }));
}

/** Songs whose id changed (songIdRemap): their captures in memory, and the file each holds, follow them. */
export function renameLaneCaptures(ids: ReadonlyMap<string, string>): void {
  const caps = useLaneCapture.getState().captures;
  if (!Object.keys(caps).some((k) => ids.has(k))) return;
  const next: Record<string, LaneCapture> = {};
  for (const [k, cap] of Object.entries(caps)) if (!ids.has(k)) next[k] = cap;
  for (const [k, cap] of Object.entries(caps)) if (ids.has(k)) { cap.songId = ids.get(k)!; next[cap.songId] = cap; }
  useLaneCapture.setState((s) => ({ captures: next, rev: s.rev + 1 }));
}

/**
 * A capture set aside by a relink to another cut (relinkLaneCapture): next to capture.json, never loaded. A later
 * relink sets its own aside as capture.before-relink-2.json, -3 … — one never replaces another.
 */
export const CAPTURE_ASIDE_FILE = 'capture.before-relink.json';

/** The first set-aside name known not to be taken in `dir` (CAPTURE_ASIDE_FILE, then numbered; a name it cannot stat is passed over). */
async function asidePath(dir: string): Promise<string> {
  const first = join(dir, CAPTURE_ASIDE_FILE);
  if ((await probe(first)) === false) return first;
  for (let n = 2; n < 1000; n++) {
    const p = join(dir, CAPTURE_ASIDE_FILE.replace(/\.json$/, `-${n}.json`));
    if ((await probe(p)) === false) return p;
  }
  return join(dir, CAPTURE_ASIDE_FILE.replace(/\.json$/, `-${Date.now()}.json`));
}

/** Drop a song's capture from memory (its file stays; the one in the song's folder is read again when it is looked for). */
function dropCapture(songId: string): boolean {
  const s = useLaneCapture.getState();
  if (!s.captures[songId]) return false;
  const captures = { ...s.captures };
  delete captures[songId];
  useLaneCapture.setState({ captures, rev: s.rev + 1 });
  return true;
}

/**
 * Relink audio… (engine/songs.ts relinkSong) gave the song new audio; its record may have moved from `fromDir` to
 * another song folder, `toDir` (libraryStore.ts relinkSongRecord). A capture recorded against another cut (`keep`
 * false: the new file is not the same length) is dropped from memory and its file set aside as
 * capture.before-relink.json (numbered when an earlier relink set one aside), so ⚡ AS → NOTES never turns it into
 * notes and a new capture does not add to it. A kept one follows the record into its new folder, unless that folder
 * has a capture of its own — one of these very bytes: that one wins, and the one in memory, recorded against the old
 * bytes, is dropped so it neither shadows it nor is saved over it (its file stays in the old folder). The capture of
 * the song's folder is then read into memory, before ● AS CAPTURE can record: nothing else looks for it on a relink
 * (SIGNAL NOTES does on a song switch), and a capture begun empty was saved over it. `fromDir` and `toDir` are the
 * folders of the song's own records before and after (songEntry), never one under its id of other audio. A file it
 * cannot tell is there or not is not moved over; a move that copied but could not remove the old file counts as done
 * (the capture holds the copy, so it is not read in again on top of itself).
 */
export async function relinkLaneCapture(songId: string, fromDir: string | null, toDir: string | null, keep: boolean): Promise<void> {
  const f = fs();
  const fromPath = fromDir ? join(fromDir, CAPTURE_DIR, CAPTURE_FILE) : null;
  const copy = async (from: string, to: string) => { await f.mkdir(dirname(to)).catch(() => undefined); await f.writeText(to, await f.readText(from)); };
  try {
    if (!keep) {
      const had = dropCapture(songId); // a capture in the song's new folder is of these bytes: it loads below
      const there = fromPath ? await probe(fromPath) : false;
      let aside = '';
      if (there !== false) {
        try {
          aside = await asidePath(join(fromDir!, CAPTURE_DIR));
          await copy(fromPath!, aside);
          await f.remove(fromPath!);
        } catch (e) {
          // still there (or it cannot be told): it must not load as the new cut's capture, nor be saved over unkept
          stuck.add(fromPath!);
          log('warn', 'notes', `AS capture recorded against another cut not set aside — it is not loaded, and is kept as ${CAPTURE_FILE}.bak when this song's capture is next saved (${fromPath}) · ${(e as Error).message}`);
          aside = '';
        }
      }
      if (had || aside) log('warn', 'notes', `AS capture set aside — it was recorded against another cut (the relinked file is not the same length)${aside ? ` · ${aside}` : ''}`);
      return;
    }
    if (!toDir || fromDir === toDir) return; // the same folder (or none yet): the capture stays where it is
    const toPath = join(toDir, CAPTURE_DIR, CAPTURE_FILE);
    const target = await probe(toPath);
    if (target === null) { log('warn', 'notes', `AS capture not moved with the relink — it cannot be told whether the song's library folder has one (${toPath}); the old one stays at ${fromPath ?? '—'}`); return; }
    if (target) {
      if (dropCapture(songId)) log('info', 'notes', `AS capture of the old audio left out — the song's library folder has one recorded against this audio (${toPath})${fromPath && (await probe(fromPath)) ? `; the old one stays at ${fromPath}` : ''}`);
      return;
    }
    const source = fromPath ? await probe(fromPath) : false;
    if (source === false) return;
    if (source === null) { log('warn', 'notes', `AS capture not moved with the relink — its file cannot be read now (${fromPath})`); return; }
    await copy(fromPath!, toPath);
    // the capture in memory holds the moved file's events only when it held them where the file was
    const cap = useLaneCapture.getState().captures[songId];
    if (cap) cap.file = cap.file === fromPath ? toPath : undefined;
    try { await f.remove(fromPath!); } catch (e) { log('warn', 'notes', `AS capture copied to ${toPath} — the old file could not be removed (${fromPath}; its folder no longer reads as this song's) · ${(e as Error).message}`); }
    log('info', 'notes', `AS capture moved with the song's library record → ${toPath}`);
  } catch (e) {
    log('warn', 'notes', `AS capture not moved with the relink · ${(e as Error).message}`);
  } finally {
    // a capture that cannot be loaded never stops the relink: the song's record is restored and it activates all the same
    await ensureLaneCaptureLoaded(songId).catch((e) => log('warn', 'notes', `AS capture not loaded with the relink · ${(e as Error).message}`));
  }
}

/**
 * The capture in memory holds another file's events (`cap.file`, not `path`): since it was read, the song's record is
 * found in another folder — twin folders of one record (libraryStore.ts recordFor), the one it now uses unreadable at
 * the first look. It is never added to the file at `path`: the two may well be copies of one capture, and ⚡ AS → NOTES
 * would make every note twice. Memory stays as it is; a file there is kept as capture.json.bak by the next save, which
 * writes the capture in memory to `path` (one warn per file).
 */
async function heldFromOtherFile(cap: LaneCapture, path: string): Promise<LaneCapture> {
  if ((await probe(path)) !== false && !unread.has(path)) {
    unread.add(path);
    log('warn', 'notes', `AS capture in memory came from another file (${cap.file}) — not added to the one in this song's library folder, which is kept as ${CAPTURE_FILE}.bak when the capture is next saved · ${path}`);
  }
  return cap;
}

/**
 * Bring a song's saved capture into memory (song activation, before ⚡ AS → NOTES, before a save): read once — a
 * capture holds the file it came from. One recording before the file was read (it holds no file yet) keeps its events
 * after the file's; a capture that came from another file is never added to this one (heldFromOtherFile).
 */
export async function ensureLaneCaptureLoaded(songId: string | null = E.songId): Promise<LaneCapture | undefined> {
  if (!songId) return undefined;
  const path = captureFilePath(songId);
  const have = useLaneCapture.getState().captures[songId];
  if (!path || have?.file === path) return have;
  if (stuck.has(path)) { unread.add(path); return have; } // another cut's capture a relink could not set aside
  if (have?.file) return heldFromOtherFile(have, path);
  let text: string;
  try { text = await fs().readText(path); } catch {
    if ((await probe(path)) === false) {
      // no file: nothing recorded yet — the capture in memory holds all there is
      const now = useLaneCapture.getState().captures[songId];
      if (now && !now.file) now.file = path;
    } else unread.add(path); // there, or a stat that failed too (locked, offline): never taken as absent — the next save keeps it as capture.json.bak
    return useLaneCapture.getState().captures[songId];
  }
  let cap: LaneCapture | null = null;
  try { cap = decodeCapture(JSON.parse(text)); } catch { cap = null; }
  if (!cap) {
    if (!unread.has(path)) { unread.add(path); log('warn', 'notes', `AS capture file not readable — kept as ${CAPTURE_FILE}.bak when this song's capture is next saved · ${path}`); }
    return useLaneCapture.getState().captures[songId];
  }
  unread.delete(path);
  cap.songId = songId;
  cap.file = path;
  const s = useLaneCapture.getState();
  const arrived = s.captures[songId];
  if (arrived?.file === path) return arrived; // another look read it meanwhile
  if (arrived?.file) return heldFromOtherFile(arrived, path); // one from another file came in meanwhile
  if (arrived && arrived.events.length) {
    // events came in before the file was read: the file's events go first (no spread: a capture holds up to
    // CAPTURE_MAX_EVENTS, and V8 throws a RangeError on a call spread of more than ~125k)
    arrived.events = cap.events.concat(arrived.events);
    for (const [k, n] of Object.entries(cap.counts)) arrived.counts[k] = (arrived.counts[k] || 0) + n;
    for (const [k, l] of Object.entries(cap.lanes)) if (!arrived.lanes[k]) arrived.lanes[k] = l;
    arrived.firstT = Math.min(arrived.firstT, cap.firstT);
    arrived.lastT = Math.max(arrived.lastT, cap.lastT);
    arrived.file = path;
  } else {
    s.captures[songId] = cap;
  }
  useLaneCapture.setState((st) => ({ rev: st.rev + 1 }));
  log('info', 'notes', `AS capture loaded · ${cap.events.length.toLocaleString()} events over ${Object.keys(cap.lanes).length} lanes from ${path}`);
  return useLaneCapture.getState().captures[songId];
}

async function forgetSavedCapture(songId: string): Promise<void> {
  const path = captureFilePath(songId);
  if (!path) return;
  try { await fs().remove(path); } catch { /* nothing saved */ }
}

const lastLevelAt = new Map<string, number>();
let unsub: (() => void) | null = null;
let warnedRate = false;
let lastBump = 0;

function ctx(): CaptureContext {
  const tr = useTransport.getState();
  return { playing: tr.playing, rate: rate(), songId: E.songId, heardPos: heardPosAt, laneFor: analyzerLaneForAddress, readValue: analyzerValueFromArgs, lastLevelAt };
}

function onBatch(msgs: OscInMsg[]): void {
  const s = useLaneCapture.getState();
  if (!s.armed) return;
  const c = ctx();
  if (c.playing && Math.abs(c.rate - 1) > 0.01 && !warnedRate) { warnedRate = true; log('warn', 'notes', `AS capture: the transport runs at ×${c.rate.toFixed(2)} — capture at ×1.00 so the notes land where the music is`); }
  const rows = eventsFromBatch(msgs, c);
  if (!rows.length) return;
  const captures = s.captures;
  let touched = false;
  for (const r of rows) {
    if (held.has(r.songId)) continue; // Relink audio… in flight: the audio being heard is being replaced
    let cap = captures[r.songId];
    if (!cap || cap.pluginId !== r.plugin.id) {
      // a capture of another plugin gives way to this one, which takes over the file it held
      cap = { songId: r.songId, pluginId: r.plugin.id, pluginName: r.plugin.name, lanes: {}, events: [], counts: {}, firstT: r.event.t, lastT: r.event.t, lastWall: r.wall, dropped: 0, file: cap?.file };
      captures[r.songId] = cap;
    }
    if (cap.events.length >= CAPTURE_MAX_EVENTS) { cap.dropped += 1; continue; }
    if (!cap.lanes[r.lane.key]) cap.lanes[r.lane.key] = r.lane;
    cap.events.push(r.event);
    cap.counts[r.lane.key] = (cap.counts[r.lane.key] || 0) + 1;
    if (r.event.t < cap.firstT) cap.firstT = r.event.t;
    if (r.event.t > cap.lastT) cap.lastT = r.event.t;
    cap.lastWall = r.wall;
    touched = true;
  }
  if (touched && performance.now() - lastBump > 250) { lastBump = performance.now(); useLaneCapture.setState((st) => ({ rev: st.rev + 1 })); }
  if (touched && performance.now() - lastSaveAt > CAPTURE_SAVE_MS) { lastSaveAt = performance.now(); void saveLaneCapture(rows[0].songId, 'recording'); }
}

/** ● AS CAPTURE: start / stop recording plugin lanes while the song plays. Stopping writes the song's capture file. */
export function armLaneCapture(on: boolean): void {
  if (on && !unsub) unsub = onOscIn(onBatch);
  warnedRate = false;
  useLaneCapture.setState((s) => ({ armed: on, rev: s.rev + 1 }));
  const cap = E.songId ? useLaneCapture.getState().captures[E.songId] : undefined;
  log('info', 'notes', on
    ? `AS capture armed — play the song; the plugin's lanes are recorded against the song time${cap ? ` (adding to ${cap.events.length} recorded events)` : ''}`
    : `AS capture stopped${cap ? ` · ${cap.events.length} events over ${Object.keys(cap.lanes).length} lanes — ⚡ AS → NOTES converts them` : ''}`);
  if (!on) void saveLaneCapture(E.songId, 'stopped');
}

export function laneCaptureFor(songId: string | null = E.songId): LaneCapture | undefined {
  return songId ? useLaneCapture.getState().captures[songId] : undefined;
}

export function clearLaneCapture(songId: string | null = E.songId): void {
  if (!songId) return;
  const captures = { ...useLaneCapture.getState().captures };
  delete captures[songId];
  useLaneCapture.setState((s) => ({ captures, rev: s.rev + 1 }));
  void forgetSavedCapture(songId);
  log('info', 'notes', 'AS capture cleared for this song (its AudioSlice/capture.json too)');
}

/** Chip state for SIGNAL NOTES. */
export function laneCaptureStatus(nowMs = performance.now()): { text: string; armed: boolean; recording: boolean; count: number } {
  const s = useLaneCapture.getState();
  const cap = laneCaptureFor();
  const count = cap?.events.length ?? 0;
  const recording = s.armed && useTransport.getState().playing && !!cap && nowMs - cap.lastWall < 2000;
  if (recording) return { text: `■ REC ${count.toLocaleString()}`, armed: true, recording: true, count };
  if (s.armed) return { text: count ? `● ARMED · ${count.toLocaleString()}` : '● ARMED', armed: true, recording: false, count };
  return { text: count ? `● AS CAPTURE · ${count.toLocaleString()}` : '● AS CAPTURE', armed: false, recording: false, count };
}

/**
 * ⚡ AS → NOTES: the active song's capture becomes notes on `AS·` lanes. The
 * analyzer's reporting delay is measured against the song's own KICK analysis
 * when enough hits line up, otherwise the given / zero offset is used.
 */
export function laneCaptureToNotes(options: Partial<ToNotesOptions> = {}): ConvertResult | null {
  const cap = laneCaptureFor();
  const A = E.A;
  if (!cap || !cap.events.length) { log('warn', 'notes', 'AS → NOTES: nothing captured for this song — arm ● AS CAPTURE and play it with the AudioSlice plugin live'); return null; }
  if (!A) { log('warn', 'notes', 'AS → NOTES: the song has no analysis yet'); return null; }
  // each hit lane's own delay against the song's analysis; lanes without one are placed where they were heard
  const ms = (s: number) => `${s > 0 ? '+' : ''}${Math.round(s * 1000)} ms`;
  let laneOffsets = options.laneOffsets;
  let offsetNote = options.offsetSec != null ? `offset ${ms(options.offsetSec)} on every lane (given)` : '';
  if (options.offsetSec == null && !laneOffsets) {
    const t = (evs: { t: number }[]) => evs.map((e) => e.t);
    const est = estimateCaptureOffsets(cap.events, { KICK: t(A.events.KICK), SNARE: t(A.events.SNARE), HAT: t(A.events.HAT) });
    laneOffsets = est.laneOffsets;
    offsetNote = est.measured.length
      ? `delays measured against the analysis: ${est.measured.map((m) => `${m.lane.split('.')[0]} ${ms(m.offsetSec)} (${m.pairs} pairs)`).join(' · ')} · other lanes as heard`
      : `no delay measured (${est.short ? `only ${est.short.pairs} ${est.short.lane.split('.')[0]} hits lined up with the analysis, 8 needed` : 'no kick, snare or hi-hat hits'}) · every lane as heard`;
  }
  pushUndo();
  const res = captureToNotes(cap.events, Object.values(cap.lanes), A, { notes: E.notes, lanes: E.lanes }, { ...options, offsetSec: options.offsetSec ?? 0, laneOffsets }, newNoteId);
  const before = E.lanes.length;
  E.lanes.push(...res.lanes.slice(before));
  setNotes(res.notes);
  bumpNotes();
  const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const lanesTxt = Object.entries(res.perLane).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(' · ');
  log('info', 'notes', `AS → NOTES: ${res.made} notes on ${Object.keys(res.perLane).length} lanes (${res.lanesAdded} new) from ${cap.events.length.toLocaleString()} events over ${mmss(cap.firstT)}–${mmss(cap.lastT)} · ${offsetNote}${res.skipped ? ` · ${res.skipped} skipped (before the song start, past its end, or a hand note in the way)` : ''}${cap.dropped ? ` · ${cap.dropped} events dropped (capture full)` : ''}`, lanesTxt);
  return res;
}
