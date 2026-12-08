/**
 * BACKUP STRUKTURE [0.43.0] — the show's copy (§2.5, §2.13): on the LIVE computer the publisher (changed partitions,
 * chained on the dirty marks, debounced, a 3 s safety poll); on the STANDBY the applier (in place, in suppressDirty,
 * never loadProject while playing), the full sync at pairing or on a show change, the slip revert and the side copy.
 * It registers backupHooks.show (the show id, X2), onSerialized, afterMcpWrite and busy (X9).
 *
 * The publisher (LIVE, only while a session is up): a `song` mark marks that song's partition, a `project` mark the 11
 * project-wide keys, the set list and the meta; 250 ms after the last mark (at most 2 s under continuous marks, held
 * while a KEYFRAMES gesture runs) only the marked partitions are serialised and hashed, and the changed ones go as one
 * `publish` with the whole table. Nothing goes while a show opens or none is open (the opened show then goes whole).
 * A song's Notch profiles (about 280 KB each) are never on that path: they are cut from the autosave's own snapshot
 * (onSerialized) or re-hashed with the transport stopped (X38) — at a session's start too, while it plays; those a
 * STANDBY asks for while the transport runs are served one every 500 ms, never withheld. The
 * safety poll (3 s) re-hashes the project-wide keys, the set list, the meta, the active song and two others round-robin
 * — the edits no mark tells (CURVE LAB, ADD destination) — and four songs a poll after an MCP write. The table goes
 * every 5 s. A new show id (an open, a create, an import on the LIVE computer) sends every partition (`full`).
 *
 * The applier (STANDBY): the LIVE computer's table against what it applied — a difference asks for those parts; parts
 * of the same show apply in place in the spec's order, with `applied` (the hash received) after each batch and a quiet
 * save of this computer's show file 2 s after the last; parts of another show wait until the whole show is here and
 * this computer is stopped (unless the LIVE song is not in its show), then open it with loadProject (the full sync),
 * where the STANDBY keeps it (§2.13). Slips (X5): a partition this computer changed itself — found by its own re-cut's
 * hash, never by a dirty mark — is put back from the text received, and the undo history goes.
 */
import { addDirtyListener, suppressDirty, useProject, type DirtyScope } from './projectStore';
import { hooks, onInbox, registerRoleStep } from './backupHooks';
import { backupOn, backupRoleNow, isStandbyNow } from './backupGate';
import { emitBackup } from './backupNative';
import { backupHost, useBackup } from './backupStore';
import { backupLogLine } from './backupLog';
import {
  applyOrder, assemblePartitions, cutPartitions, hashText, isPartKey, notchKey, partText, PROJECT_WIDE_KEYS, songIdOfKey, songKey,
  type MetaPart, type NotchPart, type Part, type PartKey, type SetlistPart, type SongPart,
} from './backupPartitions';
import { applyProjectWide, applySetlist, applySongNotch, applySongWork, serializePartitions } from './projectApply';
import { currentOverlay, keepMachinePath, keepOwnLightactPaths, noteMachinePaths, whileApplying, withoutMachineKeys } from './backupOverlay';
import { audioHere, liveTransport, pruneMirrorAnalysis, pushReadiness, relocateSong, setMirrorReadout } from './backupFiles';
import { busyNow } from './machineHealth';
import { loadProject, onShowOpened, PROJECT_EXT, saveProjectTo, type ProjectFile, type ProjectSong } from './project';
import { scheduleSongRecordWrite } from './libraryStore';
import { bumpNotes, clearHistory } from './notes';
import { bumpKeyframes } from './keyframes';
import { bumpCues } from './cues';
import { bumpBands } from './bands';
import { refreshSections } from './sections';
import { kfGestureHeld } from './kfView';
import { asTransportMirror, useTransport } from './clock';
import { E, onActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import { useSettings, type Settings } from '@/settings/settings';
import { resolveHome, setBackupLastShow, usePrefs } from '@/persist/prefs';
import { basename, dirname, exists, fs, join, safeFileName } from '@/persist/fs';
import { log, logRepeat } from '@/log/log';
import type { AppliedPart, InboxParts, InboxTable } from './backupProtocol';

export const PUBLISH_DEBOUNCE_MS = 250;
export const PUBLISH_MAX_WAIT_MS = 2000;
export const HELD_RECHECK_MS = 300;
export const SAFETY_POLL_MS = 3000;
export const TABLE_EVERY_MS = 5000;
export const NOTCH_AFTER_MS = 2000;
/** X38 paced: a Notch partition a STANDBY asked for while the transport runs is serialised alone, one this often */
export const NOTCH_SERVE_MS = 500;
export const QUIET_SAVE_MS = 2000;
/** a part over this goes as consecutive `chunk` messages (and parts are grouped up to it) */
export const PUBLISH_CHUNK_CHARS = 512 * 1024;
const REQUEST_AGAIN_MS = 3000;
const FULL_AGAIN_MS = 10000;

const clone = <T,>(o: T): T => JSON.parse(JSON.stringify(o)) as T;

// ---------- the show id (X2) ----------

let showId = '';

/** hashText(path + '|' + 64 random bits), 16 hex: made when this computer opens, creates or imports a show while LIVE */
export function newShowId(path: string): string {
  const r = new Uint32Array(2);
  try { crypto.getRandomValues(r); } catch { r[0] = Math.floor(Math.random() * 2 ** 32); r[1] = Math.floor(Math.random() * 2 ** 32); }
  return hashText(`${path}|${r[0].toString(16)}${r[1].toString(16)}`).slice(0, 16);
}

/** The show this page holds: its id ('' with none open), name, path and revision (LIVE: made; STANDBY: applied). */
export function mirrorShow(): { id: string; name: string; path: string; rev: number } {
  const p = useProject.getState();
  return { id: showId, name: p.name, path: p.path, rev: isStandbyNow() ? ap.appliedRev : pub.rev };
}

// ---------- the publisher (LIVE) ----------

const pub = {
  rev: 0,
  hashes: new Map<PartKey, string>(),
  marked: new Set<PartKey>(),
  firstMarkAt: 0,
  lastMarkAt: 0,
  /** song id → its last `song` mark (its Notch profiles re-hash 2 s after, with the transport stopped) */
  notchMarks: new Map<string, number>(),
  /** songs whose Notch profiles may have changed since they were last hashed */
  notchDirty: new Set<string>(),
  /** the Notch partitions a STANDBY asked for while the transport ran, served one every 500 ms (serveAskedNotch) */
  notchAsked: new Set<PartKey>(),
  /** song ids to look at after an MCP write, four a poll */
  maybe: [] as string[],
  rr: 0,
  tableAt: -Infinity,
  sessionUp: false,
};
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let serveTimer: ReturnType<typeof setTimeout> | null = null;

const WIDE_AND_SET: readonly PartKey[] = [...PROJECT_WIDE_KEYS, 'setlist', 'meta'];

/**
 * this page publishes: BACKUP on, LIVE, a session up, a show open and not opening (D4: nothing of a show half loaded —
 * the workspace reset, the next show's id not made yet — goes out under the id of the show before)
 */
function publishing(): boolean {
  const p = useProject.getState();
  return backupOn() && backupRoleNow().role === 'live' && !!useBackup.getState().status?.session?.up && p.started && !p.loading;
}

/** every key of the open show */
function allKeys(): PartKey[] {
  const ids = useApp.getState().songs.map((s) => s.id);
  return ['meta', 'setlist', ...ids.map(songKey), ...ids.map(notchKey), ...PROJECT_WIDE_KEYS];
}

function onMark(scope: DirtyScope): void {
  if (!backupOn()) return;
  if (isStandbyNow()) {
    // a hint only (X5): the 3 s poll looks at these keys' own re-cut first
    if (scope === 'song') { if (E.songId) ap.slipCheck.add(songKey(E.songId)); } else for (const k of WIDE_AND_SET) ap.slipCheck.add(k);
    return;
  }
  if (!publishing()) return;
  const now = performance.now();
  if (scope === 'song') {
    if (!E.songId) return;
    pub.marked.add(songKey(E.songId));
    pub.notchMarks.set(E.songId, now);
    pub.notchDirty.add(E.songId);
  } else for (const k of WIDE_AND_SET) pub.marked.add(k);
  if (!pub.firstMarkAt) pub.firstMarkAt = now;
  pub.lastMarkAt = now;
  scheduleFlush();
}

function scheduleFlush(): void {
  if (flushTimer) clearTimeout(flushTimer);
  const now = performance.now();
  const at = Math.min(pub.lastMarkAt + PUBLISH_DEBOUNCE_MS, pub.firstMarkAt + PUBLISH_MAX_WAIT_MS);
  flushTimer = setTimeout(flushMarks, Math.max(0, at - now));
}

function flushMarks(): void {
  flushTimer = null;
  if (!publishing()) { pub.marked.clear(); pub.firstMarkAt = 0; return; }
  if (kfGestureHeld()) { flushTimer = setTimeout(flushMarks, HELD_RECHECK_MS); return; }
  const keys = new Set(pub.marked);
  pub.marked.clear();
  pub.firstMarkAt = 0;
  publishKeys(keys);
}

/**
 * Hash the keys given (serialised now, or cut from `snapshot`) and send the changed ones (all of them with `full`
 * or `force`). A set list that names a song not hashed yet brings its two partitions; a song that left the set leaves
 * the table. Returns how many went.
 */
export function publishKeys(keys: ReadonlySet<PartKey>, o: { full?: boolean; force?: boolean; snapshot?: ProjectFile } = {}): number {
  const ids = new Set(useApp.getState().songs.map((s) => s.id));
  for (const k of [...pub.hashes.keys()]) { const id = songIdOfKey(k); if (id !== null && !ids.has(id)) pub.hashes.delete(k); }
  const want = new Set(keys);
  if (want.has('setlist')) for (const id of ids) { if (!pub.hashes.has(songKey(id))) want.add(songKey(id)); if (!pub.hashes.has(notchKey(id))) want.add(notchKey(id)); }
  const values = o.snapshot ? cutPartitions(o.snapshot, want) : serializePartitions(want);
  const changed: Part[] = [];
  let moved = false;
  for (const [k, v] of values) {
    const text = partText(v);
    const hash = hashText(text);
    const was = pub.hashes.get(k);
    if (was !== hash) moved = true;
    if (o.full || o.force || was !== hash) changed.push({ key: k, hash, text });
    pub.hashes.set(k, hash);
    if (songIdOfKey(k) !== null && k.startsWith('notch:')) pub.notchDirty.delete(songIdOfKey(k)!);
  }
  if (!changed.length) return 0;
  if (moved || !pub.rev) pub.rev++;
  send(changed, !!o.full);
  return changed.length;
}

/** a text cut into pieces of at most `n` UTF-16 units, never inside a surrogate pair */
export function cutText(text: string, n: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length;) {
    let j = Math.min(text.length, i + n);
    if (j < text.length && j > i + 1) { const c = text.charCodeAt(j - 1); if (c >= 0xd800 && c <= 0xdbff) j--; }
    out.push(text.slice(i, j));
    i = j;
  }
  return out;
}

function tableNow(): Record<string, string> { return Object.fromEntries(pub.hashes); }

/** Parts to native: grouped up to 512 KiB a message, a bigger one as `chunk` messages; each message carries the table. */
function send(parts: Part[], full: boolean): void {
  if (!publishing() || !showId) return;
  const table = tableNow();
  let batch: Part[] = [];
  let size = 0;
  const flush = () => { if (batch.length) emitBackup({ kind: 'publish', show: showId, rev: pub.rev, full, parts: batch, table }); batch = []; size = 0; };
  for (const p of parts) {
    if (p.text.length > PUBLISH_CHUNK_CHARS) {
      flush();
      const pieces = cutText(p.text, PUBLISH_CHUNK_CHARS);
      pieces.forEach((data, i) => emitBackup({ kind: 'publish', show: showId, rev: pub.rev, full, parts: null, chunk: { key: p.key, hash: p.hash, i, n: pieces.length, data }, table }));
      continue;
    }
    if (size + p.text.length > PUBLISH_CHUNK_CHARS) flush();
    batch.push(p);
    size += p.text.length;
  }
  flush();
  pub.tableAt = performance.now();
}

function sendTable(): void {
  if (!publishing() || !showId) return;
  emitBackup({ kind: 'publish', show: showId, rev: pub.rev, full: false, parts: null, table: tableNow() });
  pub.tableAt = performance.now();
}

/**
 * The Notch partitions a STANDBY asked for while the transport ran: one serialised and sent every 500 ms (X38: never
 * all at the takeover instant, never withheld), so a returning MAIN or a demoted computer gets the whole show mid-song.
 */
function serveAskedNotch(): void {
  if (serveTimer || !pub.notchAsked.size) return;
  serveTimer = setTimeout(() => {
    serveTimer = null;
    const k = [...pub.notchAsked][0];
    if (k === undefined) return;
    pub.notchAsked.delete(k);
    if (publishing() && allKeys().includes(k)) publishKeys(new Set([k]), { force: true });
    serveAskedNotch();
  }, NOTCH_SERVE_MS);
}

/**
 * A session came up (or this computer became LIVE with one): every partition hashed once, the table out. With the
 * transport running no song's Notch profiles are serialised (X38: about 280 KB each, at the moment of a takeover): each
 * keeps the hash `known` (what this computer published, or applied as STANDBY), else it is hashed once it stops.
 */
function onSessionUp(known: ReadonlyMap<PartKey, string> = new Map(pub.hashes)): void {
  if (!publishing()) return;
  const before = new Map(pub.hashes);
  const playing = useTransport.getState().playing;
  const keys = allKeys();
  const values = serializePartitions(new Set(playing ? keys.filter((k) => !k.startsWith('notch:')) : keys));
  pub.hashes.clear();
  for (const [k, v] of values) pub.hashes.set(k, hashText(partText(v)));
  if (playing) {
    for (const k of keys) {
      if (!k.startsWith('notch:')) continue;
      const h = known.get(k);
      if (h) pub.hashes.set(k, h); else pub.notchMarks.set(songIdOfKey(k)!, -Infinity);
    }
  } else pub.notchDirty.clear();
  const moved = before.size !== pub.hashes.size || [...pub.hashes].some(([k, h]) => before.get(k) !== h);
  if (moved || !pub.rev) pub.rev++;
  sendTable();
}

/** The safety poll's keys this time: the project-wide keys, the set list, the meta, the active song, two others (or four after an MCP write). */
export function safetyKeys(playing: boolean, nowMs: number): Set<PartKey> {
  const keys = new Set<PartKey>(WIDE_AND_SET);
  const ids = useApp.getState().songs.map((s) => s.id);
  if (E.songId && ids.includes(E.songId)) keys.add(songKey(E.songId));
  const others = ids.filter((id) => id !== E.songId);
  const take: string[] = [];
  if (pub.maybe.length) take.push(...pub.maybe.splice(0, 4));
  else for (let k = 0; k < Math.min(2, others.length); k++) take.push(others[(pub.rr++) % others.length]);
  for (const id of take) {
    if (!ids.includes(id)) continue;
    keys.add(songKey(id));
    // X38: a song's Notch profiles only with the transport stopped
    if (!playing) keys.add(notchKey(id));
  }
  if (!playing) for (const [id, at] of pub.notchMarks) if (nowMs - at >= NOTCH_AFTER_MS && ids.includes(id)) { keys.add(notchKey(id)); pub.notchMarks.delete(id); }
  return keys;
}

function livePoll(): void {
  const p = useProject.getState();
  if (showId && p.path) setBackupLastShow({ showId, path: p.path });
  if (!publishing()) return;
  const now = performance.now();
  publishKeys(safetyKeys(useTransport.getState().playing, now));
  if (now - pub.tableAt >= TABLE_EVERY_MS) sendTable();
}

// ---------- the applier (STANDBY) ----------

interface Kept { text: string; hash: string; rev: number }
interface Incoming extends Kept { key: PartKey; full: boolean }

const ap = {
  /** what was applied, as received (the slip revert puts it back) */
  kept: new Map<PartKey, Kept>(),
  /** the hash of this computer's own re-cut right after each apply (slips are found by it, X5) */
  local: new Map<PartKey, string>(),
  table: null as InboxTable | null,
  appliedRev: 0,
  requested: new Map<string, number>(),
  /** a whole show of another id, gathering */
  pendingFull: new Map<PartKey, Kept>(),
  waitingFull: false,
  fullAskedAt: -Infinity,
  fullFor: '',
  fullRunning: false,
  slipCheck: new Set<PartKey>(),
  rr: 0,
  sideChecked: new Set<string>(),
  busy: Promise.resolve() as Promise<unknown>,
};
let quietTimer: ReturnType<typeof setTimeout> | null = null;

/** a partition as two computers compare it: no machine keys, no paths of this computer's files (they are relocated) */
export function comparableText(key: PartKey, v: unknown): string {
  if (key === 'settings') return partText(withoutMachineKeys(v as Parameters<typeof withoutMachineKeys>[0]));
  if (key.startsWith('song:') && v && typeof v === 'object') {
    const p = clone(v) as SongPart;
    if (p.song?.audio) p.song.audio.path = '';
    if (p.song?.stems) { p.song.stems = { ...p.song.stems, dir: '', trackDir: '', files: Object.fromEntries(Object.keys(p.song.stems.files ?? {}).map((k) => [k, { path: '' }])) }; }
    for (const x of p.lightactPresets ?? []) x.projectPath = '';
    return partText(p);
  }
  return partText(v);
}

function localHashes(keys: Iterable<PartKey>): Map<PartKey, string> {
  const out = new Map<PartKey, string>();
  for (const [k, v] of serializePartitions(new Set(keys))) out.set(k, hashText(comparableText(k, v)));
  return out;
}

function request(keys: string[]): void {
  const now = performance.now();
  const ask = keys.filter((k) => now - (ap.requested.get(k) ?? -Infinity) >= REQUEST_AGAIN_MS);
  if (!ask.length) return;
  for (const k of ask) ap.requested.set(k, now);
  emitBackup({ kind: 'request', request: { kind: 'parts', keys: ask } });
}

function askFull(show: string): void {
  const now = performance.now();
  if (ap.fullFor === show && now - ap.fullAskedAt < FULL_AGAIN_MS) return;
  ap.fullFor = show;
  ap.fullAskedAt = now;
  emitBackup({ kind: 'request', request: { kind: 'full' } });
}

/** the revision applied: the table's, once every key of it is here at its hash */
function updateAppliedRev(): void {
  const t = ap.table;
  if (!t || t.show !== showId) return;
  if (Object.entries(t.hashes).every(([k, h]) => !isPartKey(k) || ap.kept.get(k)?.hash === h)) ap.appliedRev = Math.max(ap.appliedRev, Number(t.rev) || 0);
}

/**
 * The LIVE computer's table: what differs is asked for; another show is gathered whole. Parts sent `full` that were
 * gathered ahead of it (native sends a publish's parts before its table) and turn out to be of the show this computer
 * has — a session's re-up, a takeover's `request full` — apply in place now, as any part of this show does.
 */
export function onTable(t: InboxTable): void {
  ap.table = t;
  if (!backupOn() || !isStandbyNow() || !t?.show) return;
  if (t.show !== showId) {
    if (![...ap.pendingFull.keys()].length || ap.fullFor !== t.show) askFull(t.show);
    void tryFullSync();
    return;
  }
  const held = [...ap.pendingFull].filter(([k, v]) => isPartKey(k) && t.hashes?.[k] === v.hash && ap.kept.get(k)?.hash !== v.hash);
  ap.pendingFull.clear();
  if (held.length) void queueApply(held.map(([key, v]) => ({ key, ...v, full: true })));
  const want = Object.entries(t.hashes ?? {}).filter(([k, h]) => isPartKey(k) && ap.kept.get(k)?.hash !== h && !held.some(([x]) => x === k)).map(([k]) => k);
  if (want.length) request(want);
  else if (!held.length) updateAppliedRev();
}

async function fetchPart(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

/** Parts from the LIVE computer (each a served file): checked against its hash, then applied or gathered. */
export async function onParts(m: InboxParts): Promise<void> {
  if (!backupOn() || !isStandbyNow()) return;
  const got: Incoming[] = [];
  const failed: AppliedPart[] = [];
  for (const p of Array.isArray(m.parts) ? m.parts : []) {
    if (!p || !isPartKey(p.key)) continue;
    try {
      const text = await fetchPart(p.url);
      if (hashText(text) !== p.hash) throw new Error('it arrived damaged (its hash differs)');
      got.push({ key: p.key, text, hash: p.hash, rev: Number(p.rev) || 0, full: !!p.full });
    } catch (e) {
      failed.push({ key: p.key, rev: Number(p.rev) || 0, hash: p.hash, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }
  if (failed.length) emitBackup({ kind: 'applied', parts: failed });
  if (!got.length) return;
  const show = ap.table?.show;
  const another = !!show && show !== showId;
  // another show, the first, or a whole show sent `full` (a new show's first parts land before its table): gathered
  // until the whole of it is here — never applied in place over the show this computer has; the table that follows
  // says whose they are (of this show, onTable applies them in place)
  if (another || !showId || got.some((g) => g.full)) {
    if (another && ap.fullFor !== show) { ap.pendingFull.clear(); ap.fullFor = show; }
    for (const g of got) ap.pendingFull.set(g.key, { text: g.text, hash: g.hash, rev: g.rev });
    await tryFullSync();
    return;
  }
  await queueApply(got);
}

/** applies run one after the other (a batch, a slip revert, a full sync) */
function queued<T>(fn: () => Promise<T>): Promise<T> {
  const run = ap.busy.catch(() => undefined).then(fn);
  ap.busy = run;
  return run;
}

function queueApply(got: Incoming[], o: { revert?: boolean } = {}): Promise<void> {
  return queued(() => applyBatch(got, o));
}

/** the project entries the batch or what was applied before knows (a song the set list adds comes with its entry) */
function metaFor(got: readonly Incoming[]): Record<string, ProjectSong> {
  const out: Record<string, ProjectSong> = {};
  for (const [k, v] of ap.kept) if (k.startsWith('song:')) { try { out[k.slice(5)] = (JSON.parse(v.text) as SongPart).song; } catch { /* a bad one is not used */ } }
  for (const g of got) if (g.key.startsWith('song:')) { try { out[g.key.slice(5)] = (JSON.parse(g.text) as SongPart).song; } catch { /* the apply says so */ } }
  return out;
}

const applyOpts = () => ({ relocate: relocateSong, keepMachinePath, audioHere });

/**
 * the LightAct presets of the open show as this computer has them (G7): before an apply replaces them, and of a show
 * this computer opened itself (`settings`: its own), so a MAIN that restarts with no show open and comes back STANDBY
 * still keeps its own .la — a preset set before 0.43.0 included
 */
function keepOwnPresets(settings?: Settings): Promise<void> {
  return keepOwnLightactPaths(useApp.getState().songs.flatMap((s) => (songDataFor(s.id).lightactPresets ?? []).map((x) => ({ songId: s.id, presetId: x.id, path: x.projectPath }))), settings);
}

/**
 * One batch of the same show, in place (§2.6): in the spec's order, in suppressDirty, no undo, bumps once, each touched
 * song's record written (by the library rule), `applied` with the hash received, the own re-cut's hash kept, the quiet
 * save 2 s on. A part that fails says so in `applied` and the rest apply.
 */
async function applyBatch(got: Incoming[], o: { revert?: boolean } = {}): Promise<void> {
  const by = new Map(got.map((g) => [g.key, g]));
  const order = applyOrder([...by.keys()]);
  if (!o.revert) await sideCopyOnce(useProject.getState().path, got);
  const results: AppliedPart[] = [];
  const touched = new Set<string>();
  const lightact: string[] = [];
  for (const g of got) if (g.key.startsWith('song:')) { try { for (const x of (JSON.parse(g.text) as SongPart).lightactPresets ?? []) lightact.push(x.projectPath); } catch { /* the apply says so */ } }
  await noteMachinePaths(lightact);
  await keepOwnPresets();
  const meta = metaFor(got);
  await whileApplying(() => suppressDirty(async () => {
    const overlay = by.has('settings') ? currentOverlay(useSettings.getState().set) : null;
    const inSet = () => new Set(useApp.getState().songs.map((s) => s.id));
    for (const key of order) {
      const g = by.get(key)!;
      try {
        const v = JSON.parse(g.text) as unknown;
        if (key === 'settings') applyProjectWide({ settings: v }, { overlay });
        else if (key === 'meta') { const name = (v as MetaPart)?.name; if (name && useProject.getState().name !== name) useProject.setState({ name }); }
        else if (key === 'setlist') {
          const r = applySetlist(v as SetlistPart, meta, applyOpts());
          // a song the set list adds takes its work from what is here (this batch's partition comes after)
          for (const id of r.added) {
            if (by.has(songKey(id))) continue;
            const kept = ap.kept.get(songKey(id));
            if (kept) applySongWork(id, JSON.parse(kept.text) as SongPart, applyOpts());
            const n = ap.kept.get(notchKey(id));
            if (n) applySongNotch(id, JSON.parse(n.text) as NotchPart);
          }
          for (const id of r.added) touched.add(id);
          // a song that left the set leaves what was kept of it
          for (const id of r.removed) for (const k of [songKey(id), notchKey(id)]) { ap.kept.delete(k); ap.local.delete(k); }
        } else if (key.startsWith('song:')) {
          const id = key.slice(5);
          if (inSet().has(id)) { applySongWork(id, v as SongPart, applyOpts()); touched.add(id); }
        } else if (key.startsWith('notch:')) {
          const id = key.slice(6);
          if (inSet().has(id)) { applySongNotch(id, v as NotchPart); touched.add(id); }
        } else applyProjectWide({ [key]: v });
        ap.kept.set(key, { text: g.text, hash: g.hash, rev: g.rev });
        results.push({ key, rev: g.rev, hash: g.hash, ok: true });
      } catch (e) {
        results.push({ key, rev: g.rev, hash: g.hash, ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }
    bumpNotes(); bumpKeyframes(); bumpCues(); bumpBands();
    // the active song's structure is read again where it shows
    if (E.songId && touched.has(E.songId)) refreshSections();
  }));
  if (by.has('settings') || by.has('timecode')) void import('./timecode').then((m) => m.syncNative()).catch(() => undefined);
  for (const id of touched) if (useApp.getState().songs.some((s) => s.id === id)) scheduleSongRecordWrite(id);
  // this computer's own re-cut of what changed here (a song the set list added brought its kept work with it)
  const recut = new Set<PartKey>(results.filter((r) => r.ok).map((r) => r.key as PartKey));
  for (const id of touched) for (const k of [songKey(id), notchKey(id)]) if (ap.kept.has(k)) recut.add(k);
  for (const [k, h] of localHashes(recut)) ap.local.set(k, h);
  if (!o.revert) emitBackup({ kind: 'applied', parts: results });
  updateAppliedRev();
  scheduleQuietSave();
  pushReadiness(true);
}

// ---------- the full sync (§2.13) ----------

/** a whole show of another id is here, and this computer may open it now (stopped, or the LIVE song is not in its show) */
async function tryFullSync(): Promise<void> {
  const t = ap.table;
  if (!t?.show || t.show === showId || ap.fullFor !== t.show) return;
  const keys = Object.keys(t.hashes ?? {}).filter(isPartKey);
  const lacking = keys.filter((k) => ap.pendingFull.get(k)?.hash !== t.hashes[k]);
  if (!keys.length || lacking.length) { if (lacking.length && lacking.length < keys.length) request(lacking); return; }
  const live = liveTransport();
  const liveSongHere = !!live?.s && useApp.getState().songs.some((s) => s.id === live.s);
  if (useTransport.getState().playing && liveSongHere) {
    if (!ap.waitingFull) { ap.waitingFull = true; pushReadiness(true); }
    return;
  }
  ap.waitingFull = false;
  if (ap.fullRunning) return;
  ap.fullRunning = true;
  const parts = new Map([...ap.pendingFull].filter(([k]) => keys.includes(k)));
  try { await queued(() => fullSync(t, parts)); } finally { ap.fullRunning = false; }
}

/** Where this computer keeps the LIVE computer's show (§2.13). */
export async function showPathFor(show: string, name: string): Promise<string> {
  const home = await resolveHome();
  const safe = safeFileName(name || 'Show', 'Show');
  if (useBackup.getState().designation === 'MAIN') {
    const last = usePrefs.getState().backupLastShow;
    if (last && last.showId === show) return last.path;
    return join(home, 'Projects', safe, safe + PROJECT_EXT);
  }
  return join(home, 'Backup', 'Show', safe, safe + PROJECT_EXT);
}

/** the folders down to a file (each level made: the host's mkdir makes one) */
async function makeFolders(path: string): Promise<void> {
  const chain: string[] = [];
  for (let d = dirname(path); d && !(await exists(d).catch(() => false)); d = dirname(d)) chain.unshift(d);
  for (const d of chain) await fs().mkdir(d).catch(() => undefined);
}

const stamp = (d = new Date()) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;

/**
 * The side copy (G2, R21): before the first write of this run over an existing show file whose content differs from
 * what arrives, the file is kept beside itself as <Name>.before-sync-<yyyyMMdd-HHmmss>.struk (once per file a run).
 * Compared partition by partition, without this computer's paths and machine keys.
 */
export async function sideCopyOnce(path: string, incoming: readonly { key: PartKey; text: string }[], now = new Date()): Promise<string | null> {
  if (!path || ap.sideChecked.has(path)) return null;
  ap.sideChecked.add(path);
  if (!(await exists(path).catch(() => false))) return null;
  let text = '';
  try { text = await fs().readText(path); } catch { return null; }
  let differs = true;
  try {
    const mine = cutPartitions(JSON.parse(text) as ProjectFile, new Set(incoming.map((g) => g.key)));
    differs = incoming.some((g) => { try { return !mine.has(g.key) || comparableText(g.key, mine.get(g.key)) !== comparableText(g.key, JSON.parse(g.text)); } catch { return true; } });
  } catch { differs = true; }
  if (!differs) return null;
  const copy = join(dirname(path), `${basename(path, true)}.before-sync-${stamp(now)}${PROJECT_EXT}`);
  try {
    await fs().writeText(copy, text);
    log('info', 'backup', `BACKUP — kept this computer's own copy as "${basename(copy)}" before the copy`);
    return copy;
  } catch (e) {
    log('warn', 'backup', `BACKUP — this computer's own copy of "${basename(path)}" could not be kept beside it · ${(e as Error).message}`);
    return null;
  }
}

/**
 * Open the LIVE computer's show here (at pairing, on a show change, while stopped — C8): its partitions assembled, the
 * side copy kept, then loadProject with this computer's machine keys, its own files and layouts and the show's id; the
 * undo history goes; every partition is `applied` with the hash received.
 */
async function fullSync(t: InboxTable, parts: Map<PartKey, Kept>): Promise<void> {
  const values = new Map<PartKey, unknown>();
  const incoming: { key: PartKey; text: string }[] = [];
  try {
    for (const [k, v] of parts) { values.set(k, JSON.parse(v.text)); incoming.push({ key: k, text: v.text }); }
  } catch (e) {
    log('warn', 'backup', `BACKUP — the other computer's show could not be read here · ${(e as Error).message}`);
    ap.pendingFull.clear();
    return;
  }
  const name = (values.get('meta') as MetaPart | undefined)?.name || 'Show';
  const file = assemblePartitions(values, name);
  {
    // the LOG's `copying` line (§4.3): how big the show is; its songs' files follow file by file (backupFiles)
    const b = useBackup.getState();
    const said = backupLogLine({ code: 'copying', level: 'info', songs: file.strukture.songs.length, projectBytes: incoming.reduce((n, g) => n + g.text.length, 0) },
      { host: backupHost(b), designation: b.designation });
    if (said) log(said.level, 'backup', said.msg);
  }
  const live = liveTransport();
  file.strukture.activeSongId = live?.s && file.strukture.songs.some((s) => s.id === live.s) ? live.s : null;
  const path = await showPathFor(t.show, name);
  await makeFolders(path);
  await sideCopyOnce(path, incoming);
  const lightact = [...values].filter(([k]) => k.startsWith('song:')).flatMap(([, v]) => ((v as SongPart).lightactPresets ?? []).map((x) => x.projectPath));
  await noteMachinePaths(lightact);
  // (the open show's presets go with the reset of the workspace: this computer's own .la are kept first)
  await keepOwnPresets();
  const { reattachFromLibrary } = await import('./songs');
  const results: AppliedPart[] = [];
  try {
    await whileApplying(() => asTransportMirror(() => loadProject(file, reattachFromLibrary, {
      path, overlay: currentOverlay(useSettings.getState().set), relocate: relocateSong, keepMachinePath, keepLayouts: true, showId: t.show, keepIds: true,
    })));
    clearHistory();
    showId = t.show;
    ap.kept = new Map(parts);
    ap.local = localHashes(parts.keys());
    for (const [k, v] of parts) results.push({ key: k, rev: v.rev, hash: v.hash, ok: true });
    // the mirror analyses of songs the new show does not have go (§2.9)
    void pruneMirrorAnalysis(file.strukture.songs.map((s) => s.id)).catch(() => undefined);
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    log('warn', 'backup', `BACKUP — the other computer's show did not open here · ${error}`);
    for (const [k, v] of parts) results.push({ key: k, rev: v.rev, hash: v.hash, ok: false, error });
  }
  ap.pendingFull.clear();
  ap.fullFor = '';
  ap.waitingFull = false;
  emitBackup({ kind: 'applied', parts: results });
  updateAppliedRev();
  scheduleQuietSave();
  pushReadiness(true);
}

/**
 * This computer's show file, 2 s after the last apply. Its path is read in the queue's turn, with the show it saves (a
 * full sync queued ahead of it opens another show at another path).
 */
function scheduleQuietSave(): void {
  if (quietTimer) clearTimeout(quietTimer);
  quietTimer = setTimeout(() => {
    quietTimer = null;
    void queued(async () => {
      const path = useProject.getState().path;
      if (!path || !isStandbyNow()) return;
      await sideCopyOnce(path, []);
      await saveProjectTo(path, { quiet: true });
    });
  }, QUIET_SAVE_MS);
}

// ---------- slips (X5) ----------

/** The STANDBY's poll: the keys a mark hinted at, the project-wide keys, the active song and two others — re-cut and compared. */
export async function checkSlips(): Promise<PartKey[]> {
  if (!backupOn() || !isStandbyNow() || !ap.kept.size) return [];
  // (not the meta: a show's name follows its file's on a save)
  const keys = new Set<PartKey>([...ap.slipCheck, ...PROJECT_WIDE_KEYS, 'setlist']);
  keys.delete('meta');
  ap.slipCheck.clear();
  const ids = useApp.getState().songs.map((s) => s.id);
  if (E.songId && ids.includes(E.songId)) keys.add(songKey(E.songId));
  const others = ids.filter((id) => id !== E.songId);
  for (let k = 0; k < Math.min(2, others.length); k++) keys.add(songKey(others[(ap.rr++) % others.length]));
  const look = [...keys].filter((k) => ap.kept.has(k) && ap.local.has(k));
  const now = localHashes(look);
  const slipped = look.filter((k) => now.get(k) !== undefined && now.get(k) !== ap.local.get(k));
  if (!slipped.length) return [];
  await queueApply(slipped.map((k) => ({ key: k, ...ap.kept.get(k)!, full: false })), { revert: true });
  clearHistory();
  logRepeat('info', 'backup', 'slip-reverted', 'BACKUP — an edit on this STANDBY computer was undone — the LIVE computer edits the show');
  return slipped;
}

// ---------- start ----------

let mode: 'live' | 'standby' | 'off' = 'off';

function modeNow(): 'live' | 'standby' | 'off' {
  if (!backupOn()) return 'off';
  return backupRoleNow().role === 'live' ? 'live' : 'standby';
}

/** Start the publisher and the applier (backupNative calls it once BACKUP is on). Returns the stop. */
export function startBackupMirror(): () => void {
  const offs: (() => void)[] = [];
  hooks.show = mirrorShow;
  hooks.busy = busyNow;
  hooks.onSerialized = (file) => {
    if (!publishing() || !pub.notchDirty.size) return;
    publishKeys(new Set([...pub.notchDirty].map(notchKey)), { snapshot: file });
  };
  hooks.afterMcpWrite = () => {
    if (!publishing()) return;
    pub.maybe = useApp.getState().songs.map((s) => s.id);
    for (const k of WIDE_AND_SET) pub.marked.add(k);
    if (!pub.firstMarkAt) pub.firstMarkAt = performance.now();
    pub.lastMarkAt = performance.now();
    scheduleFlush();
  };
  setMirrorReadout(() => ({ showId, appliedRev: ap.appliedRev, waitingFull: ap.waitingFull }));
  if (!showId && useProject.getState().started) showId = newShowId(useProject.getState().path);
  // BACKUP switched on with a show open: its LightAct presets' .la are this computer's own (G7)
  if (useProject.getState().started) void keepOwnPresets(useSettings.getState().set);
  mode = modeNow();
  pub.sessionUp = !!useBackup.getState().status?.session?.up;
  offs.push(addDirtyListener(onMark));
  offs.push(onShowOpened((s) => {
    // File › New: the operator's own act (Q-b), never a show lost — a page that had a show gets a new id ('' is only
    // a page that never pushed one: a reload, X2); nothing goes out until a show is open
    if (s.closed) showId = showId ? newShowId('') : '';
    else if (s.showId) showId = s.showId;
    else {
      // an open of this computer's own (a STANDBY's — booting, say — is another show than the LIVE one's: copied over it)
      showId = newShowId(s.path);
      void keepOwnPresets(useSettings.getState().set);
      if (publishing()) { pub.hashes.clear(); publishKeys(new Set(allKeys()), { full: true }); }
    }
  }));
  // a song switch re-hashes the song just left at once
  let lastSong = E.songId;
  offs.push(onActiveSong((id) => {
    const left = lastSong;
    lastSong = id;
    if (left && left !== id && publishing()) publishKeys(new Set([songKey(left)]));
  }));
  offs.push(useBackup.subscribe((s) => {
    const now = modeNow();
    const up = !!s.status?.session?.up;
    const was = mode;
    mode = now;
    if (now !== was) {
      pub.notchAsked.clear();
      if (now === 'live') {
        // a takeover keeps the show id and goes on from the revision applied; a show opened while booting gets its id now
        if (!showId && useProject.getState().started) showId = newShowId(useProject.getState().path);
        const applied = new Map([...ap.kept].map(([k, v]) => [k, v.hash] as const));
        pub.rev = Math.max(pub.rev, ap.appliedRev); pub.hashes.clear(); ap.kept.clear(); ap.local.clear(); pub.sessionUp = up; if (up) onSessionUp(applied);
      }
      else if (now === 'standby') { ap.kept.clear(); ap.local.clear(); ap.appliedRev = 0; ap.requested.clear(); pub.marked.clear(); }
      return;
    }
    if (up !== pub.sessionUp) { pub.sessionUp = up; if (up && now === 'live') onSessionUp(); }
  }));
  offs.push(onInbox('table', (m) => onTable(m)));
  offs.push(onInbox('parts', (m) => { void onParts(m); }));
  offs.push(onInbox('request', (m) => {
    if (!publishing()) return;
    const r = m.request;
    if (r?.kind !== 'parts' && r?.kind !== 'full') return;
    const asked = r.kind === 'full' ? allKeys() : (r.keys ?? []).filter(isPartKey);
    // X38: while the transport runs no two songs' Notch profiles are serialised at once — each one asked for goes on its
    // own, one every 500 ms (serveAskedNotch); the rest goes now
    const playing = useTransport.getState().playing;
    const now = new Set<PartKey>();
    for (const k of asked) {
      if (playing && k.startsWith('notch:')) pub.notchAsked.add(k);
      else { now.add(k); pub.notchAsked.delete(k); }
    }
    publishKeys(now, r.kind === 'full' ? { full: true } : { force: true });
    serveAskedNotch();
  }));
  // a full batch that waited for this computer to stop
  offs.push(useTransport.subscribe((s, p) => { if (p.playing && !s.playing && ap.waitingFull) void tryFullSync(); }));
  offs.push(registerRoleStep('undo', () => { clearHistory(); }));
  const poll = setInterval(() => {
    if (!backupOn()) return;
    if (isStandbyNow()) { void checkSlips(); if (ap.waitingFull) void tryFullSync(); } else livePoll();
  }, SAFETY_POLL_MS);
  offs.push(() => clearInterval(poll));
  offs.push(() => {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    if (quietTimer) { clearTimeout(quietTimer); quietTimer = null; }
    if (serveTimer) { clearTimeout(serveTimer); serveTimer = null; }
  });
  return () => {
    for (const off of offs) { try { off(); } catch { /* the rest stop */ } }
    hooks.show = null;
    hooks.busy = () => null;
    hooks.onSerialized = () => undefined;
    hooks.afterMcpWrite = () => undefined;
  };
}

/** Tests: what the publisher and the applier hold. */
export function mirrorStateForTest(): { showId: string; rev: number; hashes: Map<PartKey, string>; kept: Map<PartKey, Kept>; local: Map<PartKey, string>; appliedRev: number; waitingFull: boolean; pendingFull: number } {
  return { showId, rev: pub.rev, hashes: pub.hashes, kept: ap.kept, local: ap.local, appliedRev: ap.appliedRev, waitingFull: ap.waitingFull, pendingFull: ap.pendingFull.size };
}

/** Tests: a show id, as an open would make it. */
export function setShowIdForTest(id: string): void { showId = id; }

/** Tests: everything back to the start. */
export function resetBackupMirrorForTest(): void {
  showId = '';
  pub.rev = 0; pub.hashes.clear(); pub.marked.clear(); pub.firstMarkAt = 0; pub.lastMarkAt = 0; pub.notchMarks.clear(); pub.notchDirty.clear(); pub.notchAsked.clear(); pub.maybe = []; pub.rr = 0; pub.tableAt = -Infinity; pub.sessionUp = false;
  ap.kept.clear(); ap.local.clear(); ap.table = null; ap.appliedRev = 0; ap.requested.clear(); ap.pendingFull.clear(); ap.waitingFull = false; ap.fullAskedAt = -Infinity; ap.fullFor = ''; ap.fullRunning = false;
  ap.slipCheck.clear(); ap.rr = 0; ap.sideChecked.clear(); ap.busy = Promise.resolve();
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  if (quietTimer) { clearTimeout(quietTimer); quietTimer = null; }
  if (serveTimer) { clearTimeout(serveTimer); serveTimer = null; }
  mode = 'off';
}
