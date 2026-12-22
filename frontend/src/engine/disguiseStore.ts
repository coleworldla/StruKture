/**
 * DISGUISE BRIDGE [0.50.0] — the panel's state and the actions behind its buttons; the rules are in disguiseBridge.ts,
 * Designer's side in disguisePython.ts, the HTTP in disguiseApi.ts.
 *
 *   CONNECT    Designer's web API (127.0.0.1:80 by default): its project, its tracks; StruKture registers its helper
 *              module and from then polls twice a second (the StruKture Link plugin reads what it pushes)
 *   TRACK      the Designer track the song plays on (matched by name), and START AT: the track beat its 0 s sits on
 *   LINK       a lane → layer › field: a VALUE (0…1 onto lo…hi) or a CHOICE (an enum's options, or resources)
 *   BAKE       the bound lanes as Designer's own keys on a COPY of the track (`<track> - StruKture`, replaced on a
 *              re-bake): proven against playback before writing, read back through Designer after
 *   LIVE       each VALUE field takes the expression `lo + span * osc:strukture.<lane>` (Designer's name for the OSC
 *              address /strukture/<lane>), a route per lane sends the lane there; OFF puts the old expressions back
 *   FOLLOW     API: Designer's transport follows StruKture's (track, play, stop, seek) through its HTTP API;
 *              TIMECODE: the bridge leaves the transport to Designer chasing TIMECODE OUT
 *   PLUGIN     StruKture Link, a web page in Designer's own window (d3 Projects › common › plugins)
 *
 * Everything the panel, the plugin and the MCP do goes through these functions and writes a LOG line.
 */
import { create } from 'zustand';
import { log, logRepeat } from '@/log/log';
import { LS, readJSON, writeJSON } from '@/persist/local';
import { fs, join } from '@/persist/fs';
import { isFillerEntry, useApp } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { E, onActiveSong, songDataFor, type KfTrack } from './state';
import { SECCOLORS } from './analysis';
import { bumpKeyframes } from './keyframes';
import { pushUndo } from './notes';
import { useMoods } from './moods';
import { now, useTransport } from './clock';
import { markProjectDirty } from './projectStore';
import { isStandbyNow } from './backupGate';
import { addRoutes, setMappings, useRouting, type Mapping } from './routing';
import { captureSnapshot } from './lightactExport';
import { BakeError } from './lightactBake';
import { snapshotConstant } from './parameterEvaluation';
import { d3Eval, f32, type D3Key } from './disguiseEval';
import { bakeDisguiseChoice, bakeDisguiseValue, beatToSong, choiceKeys, songToBeat, type DisguiseTrackTime } from './disguiseBake';
import {
  DisguiseError, d3Execute, d3GotoTime, d3GotoTrack, d3Op, d3ProjectStatus, d3Request, forgetModule, versionLabel, type D3ProjectStatus, type DisguiseEndpoint,
} from './disguiseApi';
import {
  COPY_SUFFIX, bakeVersion, copyNameOf, d3LaneName, defaultChoices, defaultRange, exprKey, isChoiceField, isLiveExpression, liveAddresses, liveExpression, matchTrack, normalizedOf,
  songBpmOf, tempoNote,
  resolveBindings, trackFromReply, type D3Field, type D3Hello, type D3Layer, type D3Track, type DisguiseBakeStamp, type DisguiseBinding, type DisguiseChoice,
  type DisguiseResolve, type DisguiseSongRecord, type ResolvedBinding,
} from './disguiseBridge';
import pluginHtml from '../../../disguise/StruKture Link/index.html?raw';

// ---------- settings (this device) ----------

export type DisguiseFollow = 'off' | 'api' | 'timecode';
export interface DisguiseSettings {
  host: string;
  port: number;
  /** the OSC port LIVE sends to (Designer's OSC device receives on it) */
  oscPort: number;
  follow: DisguiseFollow;
  /** FOLLOW plays the baked copy when the song has one (else the song's own track) */
  followCopy: boolean;
  /** CONNECT at start (set once a CONNECT has worked) */
  autoConnect: boolean;
  /** CONNECT puts StruKture Link into Designer's plugins, or brings it up to date, when Designer runs on this computer [0.50.1] */
  autoPlugin: boolean;
}
const DEFAULTS: DisguiseSettings = { host: '127.0.0.1', port: 80, oscPort: 7401, follow: 'off', followCopy: true, autoConnect: false, autoPlugin: true };

function readSettings(): DisguiseSettings {
  const s = readJSON<Partial<DisguiseSettings>>(LS.disguise, {});
  const port = (v: unknown, d: number) => (typeof v === 'number' && Number.isInteger(v) && v > 0 && v < 65536 ? v : d);
  return {
    host: typeof s.host === 'string' && s.host.trim() ? s.host.trim() : DEFAULTS.host,
    port: port(s.port, DEFAULTS.port), oscPort: port(s.oscPort, DEFAULTS.oscPort),
    follow: s.follow === 'api' || s.follow === 'timecode' ? s.follow : 'off',
    followCopy: s.followCopy !== false, autoConnect: s.autoConnect === true, autoPlugin: s.autoPlugin !== false,
  };
}

// ---------- state ----------

export type DisguiseBusy = 'connect' | 'read' | 'bake' | 'live' | 'plugin' | null;
export interface DisguiseBakeReport {
  at: string; ok: boolean; lines: string[]; error?: string;
  stamp?: DisguiseBakeStamp;
}
export interface DisguiseOscStatus { found: boolean; created?: boolean; path?: string; name?: string; port: number; active?: boolean; started?: boolean; receiving?: boolean }
export interface DisguiseTransport { transport?: string; beat: number; playing: boolean; track?: { path: string; uid?: string; name: string; bpm: number } }

export interface DisguiseState extends DisguiseSettings {
  connected: boolean;
  status: D3ProjectStatus | null;
  hello: D3Hello | null;
  /** the song's Designer track with its layers and fields, as last read */
  track: D3Track | null;
  /** Designer's transport, from the last poll */
  transport: DisguiseTransport | null;
  error: string;
  busy: DisguiseBusy;
  progress: { pct: number; text: string } | null;
  live: boolean;
  liveSongId: string | null;
  /** LIVE is wanted, but the song in view cannot run it: why ('' = it does not wait) — it goes on with the next song that can [0.64.0] */
  liveWaiting: string;
  /** Date.now() when LIVE went on (0 while off) */
  liveAt: number;
  osc: DisguiseOscStatus | null;
  lastBake: DisguiseBakeReport | null;
  /** where INSTALL put the plugin, and when the plugin last asked for something */
  pluginPath: string;
  pluginActionAt: number;
  /** the lane whose LINK picker is open */
  picking: string | null;
  filter: string;
  rev: number;
}

export const useDisguise = create<DisguiseState>(() => ({
  ...readSettings(), connected: false, status: null, hello: null, track: null, transport: null, error: '', busy: null, progress: null,
  live: false, liveSongId: null, liveWaiting: '', liveAt: 0, osc: null, lastBake: null, pluginPath: '', pluginActionAt: 0, picking: null, filter: '', rev: 0,
}));
/** [0.64.0] which connection an answer belongs to: counted up by DISCONNECT and another host or port. An answer, or a
 *  failure, asked for under an older one says nothing about this one and is dropped. */
let link = 0;
const set = (patch: Partial<DisguiseState>) => useDisguise.setState((s) => ({ ...patch, rev: s.rev + 1 }));

export function setDisguiseSettings(patch: Partial<DisguiseSettings>): void {
  const s = useDisguise.getState();
  const next: DisguiseSettings = {
    host: (patch.host ?? s.host).trim() || DEFAULTS.host, port: patch.port ?? s.port, oscPort: patch.oscPort ?? s.oscPort,
    follow: patch.follow ?? s.follow, followCopy: patch.followCopy ?? s.followCopy, autoConnect: patch.autoConnect ?? s.autoConnect,
    autoPlugin: patch.autoPlugin ?? s.autoPlugin,
  };
  if (next.host !== s.host || next.port !== s.port) {
    link++;
    forgetModule();
    set({ connected: false, hello: null, track: null });
    if (pollTimer) { stopPoll(); startPoll(); }
  }
  set(next);
  writeJSON(LS.disguise, next);
}
export function setDisguiseFilter(filter: string): void { set({ filter }); }
export function setDisguisePicking(laneId: string | null): void { set({ picking: laneId }); }

const ep = (): DisguiseEndpoint => { const s = useDisguise.getState(); return { host: s.host, port: s.port }; };
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---------- the song and its record ----------

export interface DisguiseSong { id: string; name: string; durationSec: number; beatDur: number; tempoMap?: import('./tempoMap').TempoRange[] }
/** The song in view with what a bake needs of it; null without one (or before its analysis). */
export function disguiseSong(): DisguiseSong | null {
  const A = E.A;
  const song = E.songId ? useApp.getState().songs.find((x) => x.id === E.songId) : undefined;
  if (!A || !song) return null;
  return { id: song.id, name: song.name, durationSec: A.dur || song.dur || 0, beatDur: A.beatDur, tempoMap: A.tempoMap };
}

export function disguiseRecord(songId: string | null = E.songId): DisguiseSongRecord | undefined {
  return songId ? songDataFor(songId).disguise : undefined;
}
function editRecord(songId: string, fn: (r: DisguiseSongRecord) => void): DisguiseSongRecord {
  const d = songDataFor(songId);
  const r: DisguiseSongRecord = d.disguise ?? { startBeat: 0, bindings: [] };
  fn(r);
  d.disguise = r;
  markProjectDirty('song');
  set({});
  return r;
}

/** The song's lanes against its Designer track. */
export function disguiseBindings(s: DisguiseState = useDisguise.getState(), lanes: readonly KfTrack[] = E.kfTracks): DisguiseResolve {
  return resolveBindings(disguiseRecord(), lanes, s.track);
}

/** The track the song plays on: the one the record names, else the one named like the song. */
export function songTrackPath(s: DisguiseState = useDisguise.getState()): { path: string; name: string } | null {
  const r = disguiseRecord();
  if (r?.track) return r.track;
  const song = disguiseSong();
  const t = song && s.hello ? matchTrack(song.name, s.hello.tracks) : null;
  return t ? { path: t.path, name: t.name } : null;
}

const trackTime = (r: DisguiseSongRecord | undefined, t: D3Track): DisguiseTrackTime => ({ bpm: t.bpm, startBeat: r?.startBeat ?? 0 });

// ---------- CONNECT, and the poll ----------

let pollTimer: ReturnType<typeof setTimeout> | null = null;
/** the connection a poll is on its way for (null: none) — another connection's poll does not wait for it */
let polling: number | null = null;
/** which run of the poll goes on (a poll that comes back after its run was stopped does not start the next) */
let pollRun = 0;
let lastPollOk = 0;
/** the plugin read Designer this many seconds ago (null: never) — the poll runs fast while it is open */
let pluginAgo: number | null = null;
/** every 2 s; every 0.5 s while the StruKture Link plugin is open in Designer */
const POLL_MS = 2000;
const POLL_FAST_MS = 500;

/** CONNECT: Designer's project, its tracks, the song's track; then the poll. */
export async function connectDisguise(quiet = false): Promise<boolean> {
  const busy0 = useDisguise.getState().busy;
  if (busy0 === 'connect') return useDisguise.getState().connected;
  // a reconnect while BAKE or LIVE runs leaves their busy as it is
  const mine = !busy0;
  const release = () => (mine && useDisguise.getState().busy === 'connect' ? { busy: null } : {});
  set({ ...(mine ? { busy: 'connect' as const } : {}), error: '' });
  const at = link;
  // DISCONNECT, or another host or port, while this CONNECT waited: nothing of it stays [0.64.0]
  const calledOff = () => { if (at === link) return false; set(release()); return true; };
  try {
    const status = await d3ProjectStatus(ep(), 2500);
    if (calledOff()) return false;
    const hello = await d3Op<D3Hello>(ep(), 'hello');
    if (calledOff()) return false;
    set({ connected: true, status, hello, ...release() });
    setDisguiseSettings({ autoConnect: true });
    log('info', 'disguise', `CONNECT — Designer ${versionLabel(status)} · project ${hello.project} · ${hello.tracks.length} track${hello.tracks.length === 1 ? '' : 's'}`);
    installSongWatch();
    startPoll();
    await readSongTrack(true);
    moveLiveToView();
    // StruKture Link in Designer's plugins, kept at this StruKture's version (a failure here does not undo the CONNECT)
    try { await syncDisguisePlugin(); } catch (e) {
      logRepeat('warn', 'disguise', 'disguise-plugin-sync', `PLUGIN — StruKture Link could not be put into Designer's plugins (${errText(e)}): INSTALL STRUKTURE LINK tries again`);
    }
    return true;
  } catch (e) {
    if (calledOff()) return false;
    set({ connected: false, ...release(), error: errText(e) });
    if (!quiet) log('warn', 'disguise', `CONNECT — ${errText(e)}`);
    return false;
  }
}

export function disconnectDisguise(): void {
  link++;
  stopPoll();
  set({ connected: false, transport: null, liveWaiting: '' });
  setDisguiseSettings({ autoConnect: false });
  log('info', 'disguise', 'DISCONNECT — StruKture no longer talks to Designer');
}

/** Re-read Designer's tracks (and the song's track's layers and fields). */
export async function refreshDisguise(): Promise<void> {
  if (!useDisguise.getState().connected) { await connectDisguise(); return; }
  const mine = link;
  try {
    const hello = await d3Op<D3Hello>(ep(), 'hello');
    if (mine !== link) return;
    set({ hello });
    await readSongTrack();
  } catch (e) { if (mine !== link) return; set({ error: errText(e) }); log('warn', 'disguise', `REFRESH — ${errText(e)}`); }
}

/** Read the song's Designer track with its layers and fields (null when the song has none). */
export async function readSongTrack(quiet = false): Promise<D3Track | null> {
  const where = songTrackPath();
  if (!where || !useDisguise.getState().connected) { set({ track: null }); return null; }
  const songId = E.songId;
  const mine = link;
  try {
    const t = trackFromReply(await d3Op<Record<string, unknown>>(ep(), 'track', { path: where.path, options: true }, 8000));
    if (mine !== link) return null;
    // the song changed while Designer answered: this track is another song's
    if (E.songId !== songId || songTrackPath()?.path !== where.path) return useDisguise.getState().track;
    set({ track: t, error: '' });
    if (!quiet) log('info', 'disguise', `TRACK — ${t.name}: ${t.layerList.length} layer${t.layerList.length === 1 ? '' : 's'}, ${t.bpm} BPM${t.steadyBpm ? '' : ' (its tempo changes — BAKE needs one BPM)'}`);
    return t;
  } catch (e) {
    if (mine !== link) return null;
    if (E.songId === songId) set({ track: null, error: errText(e) });
    log('warn', 'disguise', `TRACK — ${errText(e)}`);
    return null;
  }
}

function startPoll(): void {
  if (pollTimer) return;
  const run = ++pollRun;
  const next = () => {
    pollTimer = setTimeout(() => { void pollOnce().finally(() => { if (run === pollRun) next(); }); }, pluginAgo !== null && pluginAgo < 10 ? POLL_FAST_MS : POLL_MS);
  };
  next();
}
function stopPoll(): void {
  pollRun++;
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
}

/** While connected: push what the plugin shows, pick up what it asked for, read Designer's transport (a STANDBY computer only reads). */
export async function pollDisguiseNow(): Promise<void> { await pollOnce(); }
async function pollOnce(): Promise<void> {
  const mine = link;
  if (polling === mine) return;
  polling = mine;
  try {
    const live = useDisguise.getState().live;
    const standby = isStandbyNow();
    const sent = Date.now();
    const r = await d3Op<{ queue: Record<string, unknown>[]; transport: DisguiseTransport; osc?: DisguiseOscStatus; pluginAgo?: number | null }>(ep(), 'poll',
      standby ? { standby: true } : { state: pluginState(), ...(live ? { oscPort: useDisguise.getState().oscPort } : {}) }, 2000);
    if (mine !== link) return;
    lastPollOk = Date.now();
    pollRttMs = smoothRtt(pollRttMs, lastPollOk - sent);
    pluginAgo = typeof r.pluginAgo === 'number' ? r.pluginAgo : null;
    if (!useDisguise.getState().connected) {
      set({ connected: true, error: '' });
      // a song opened while Designer was away
      if (!useDisguise.getState().track) void readSongTrack(true).then(moveLiveToView);
    }
    set({ transport: r.transport, ...(r.osc ? { osc: r.osc } : {}) });
    if (!standby) for (const a of r.queue ?? []) void runPluginAction(a);
    followDrift(r.transport);
  } catch (e) {
    if (mine !== link) return;
    const s = useDisguise.getState();
    if (s.connected && Date.now() - lastPollOk > 3000) {
      set({ connected: false, error: errText(e) });
      logRepeat('warn', 'disguise', 'disguise-lost', `Designer stopped answering — ${errText(e)}`);
      forgetModule();
    }
    // a Designer that comes back (restarted) is found again, quietly
    if (!s.connected && Date.now() - lastPollOk > 2000) {
      try { await d3ProjectStatus(ep(), 800); if (mine === link) await connectDisguise(true); } catch { /* still away */ }
    }
  } finally { if (polling === mine) polling = null; }
}

/** At start, for anyone whose last CONNECT worked: connect again, quietly. */
export async function bootDisguise(): Promise<void> {
  if (useDisguise.getState().autoConnect) await connectDisguise(true);
}

// ---------- TRACK and START AT ----------

export async function setSongTrack(path: string | null): Promise<void> {
  const song = disguiseSong();
  if (!song) throw new Error('open a song first — the track is the song’s');
  const t = path ? useDisguise.getState().hello?.tracks.find((x) => x.path === path) : null;
  if (path && !t) throw new Error(`no Designer track at ${path} — REFRESH`);
  editRecord(song.id, (r) => { if (t) r.track = { path: t.path, name: t.name }; else delete r.track; });
  log('info', 'disguise', t ? `TRACK — ${song.name} plays on ${t.name}` : `TRACK — ${song.name}: matched by name again`);
  await readSongTrack(true);
  if (useDisguise.getState().liveWaiting) void moveLive();
}

export function setStartBeat(beat: number): void {
  const song = disguiseSong();
  if (!song || !Number.isFinite(beat)) return;
  editRecord(song.id, (r) => { r.startBeat = Math.max(0, beat); });
  log('info', 'disguise', `START AT — ${song.name} starts on beat ${beat} of its Designer track`);
}

// ---------- LINK ----------

const newBindingId = () => 'db' + Math.round(Math.random() * 1e9).toString(36);

/** LINK a lane to a layer's field: a VALUE on the field's own range, or a CHOICE between all its options. */
export function linkLane(laneId: string, layerName: string, fieldName: string, o: { lo?: number; hi?: number; choices?: DisguiseChoice[] } = {}): DisguiseBinding {
  const song = disguiseSong();
  if (!song) throw new Error('open a song first');
  const lane = E.kfTracks.find((t) => t.id === laneId);
  if (!lane) throw new Error(`no lane ${laneId} in ${song.name}`);
  const track = useDisguise.getState().track;
  const layer = track?.layerList.find((l) => l.name === layerName);
  const field = layer?.fields.find((f) => f.name === fieldName);
  if (!track || !layer || !field) throw new Error(`no field ${layerName} › ${fieldName} on the song’s Designer track — REFRESH`);
  const choice = isChoiceField(field);
  const [lo, hi] = defaultRange(field);
  const b: DisguiseBinding = {
    id: newBindingId(), laneId, layer: layer.name, field: field.name, kind: choice ? 'choice' : 'value',
    lo: o.lo ?? lo, hi: o.hi ?? hi, ...(choice ? { choices: o.choices?.length ? o.choices : defaultChoices(field) } : {}),
  };
  editRecord(song.id, (r) => { r.bindings = [...r.bindings.filter((x) => x.laneId !== laneId), b]; });
  log('info', 'disguise', `LINK — ${lane.name || laneId} → ${layer.name} › ${field.label}${choice ? ` (a choice of ${b.choices?.length ?? 0})` : ` [${b.lo}..${b.hi}]`}`);
  set({ picking: null });
  return b;
}

export function unlinkLane(laneId: string): void {
  const song = disguiseSong();
  if (!song) return;
  const lane = E.kfTracks.find((t) => t.id === laneId);
  editRecord(song.id, (r) => { r.bindings = r.bindings.filter((x) => x.laneId !== laneId); });
  log('info', 'disguise', `UNLINK — ${lane?.name ?? laneId}`);
}

export function setBindingRange(laneId: string, lo: number, hi: number): void {
  const song = disguiseSong();
  if (!song || !Number.isFinite(lo) || !Number.isFinite(hi)) return;
  const row = disguiseBindings().rows.find((x) => x.lane.id === laneId);
  if (!row) return;
  editRecord(song.id, (r) => {
    const saved = r.bindings.find((x) => x.laneId === laneId);
    if (saved) { saved.lo = lo; saved.hi = hi; } else r.bindings.push({ ...row.binding, id: newBindingId(), lo, hi });
  });
}

export function setBindingChoices(laneId: string, choices: DisguiseChoice[]): void {
  const song = disguiseSong();
  if (!song) return;
  const row = disguiseBindings().rows.find((x) => x.lane.id === laneId);
  if (!row) return;
  editRecord(song.id, (r) => {
    const saved = r.bindings.find((x) => x.laneId === laneId);
    if (saved) saved.choices = choices; else r.bindings.push({ ...row.binding, id: newBindingId(), choices });
  });
}

/** CREATE LANES: a lane per field, named `Layer › field [lo..hi]` (it binds by its name), one key at the field's value. One undo step. */
export function createDisguiseLanes(fields: readonly { layer: D3Layer; field: D3Field }[]): { created: string[]; skipped: { name: string; why: string }[] } {
  if (!E.songId) throw new Error('open a song first — the lanes are the song’s');
  const out = { created: [] as string[], skipped: [] as { name: string; why: string }[] };
  const taken = new Set(E.kfTracks.map((t) => t.name.trim().toLowerCase()));
  const make: KfTrack[] = [];
  for (const { layer, field } of fields) {
    const [lo, hi] = defaultRange(field);
    const name = d3LaneName(layer.name, field, lo, hi);
    if (taken.has(name.toLowerCase())) { out.skipped.push({ name, why: 'a lane of that name exists' }); continue; }
    const v = typeof field.value === 'number' ? normalizedOf(field.value, lo, hi) : 0;
    const i = E.kfTracks.length + make.length;
    let id = '';
    do id = 'kt' + Math.round(Math.random() * 1e6); while (E.kfTracks.some((t) => t.id === id) || make.some((t) => t.id === id));
    make.push({ id, name, addr: '', color: SECCOLORS[i % SECCOLORS.length], smooth: false, keys: [[0, isChoiceField(field) ? 0 : v, isChoiceField(field) ? 'stepped' : 'linear']] });
    taken.add(name.toLowerCase());
    out.created.push(name);
  }
  if (make.length) {
    pushUndo({ label: 'DISGUISE BRIDGE › CREATE LANES' });
    E.kfTracks.push(...make);
    bumpKeyframes();
    log('info', 'disguise', `CREATE LANES — ${make.length}: ${make.map((t) => t.name).join(', ')}`);
  }
  for (const s of out.skipped) log('info', 'disguise', `CREATE LANES — skipped ${s.name}: ${s.why}`);
  return out;
}

// ---------- BAKE ----------

/** keys a bake call starts with (~0.1 s inside an idle Designer), and read-back beats a verify call starts with */
export const BAKE_CHUNK = 4000;
export const BAKE_CHUNK_MIN = 250;
export const READBACK_CHUNK = 500;
const READBACK_CHUNK_MIN = 20;
const READBACK_MAX = 3000;

/**
 * Run an op over `items` in chunks. A call that runs past Designer's one-second limit is rolled back whole there, so the
 * same items go again in halves (down to `min`): a playing Designer has less time for Python, and its eval scans a
 * field's keys — about 1 ms a beat on 16 000 keys — so a long field takes fewer read-back beats a call.
 */
async function inChunks<T>(items: readonly T[], size: number, min: number, call: (part: T[], from: number) => Promise<void>): Promise<void> {
  for (let c = 0; c < items.length;) {
    const n = Math.min(size, items.length - c);
    try {
      await call(items.slice(c, c + n), c);
    } catch (e) {
      if (e instanceof DisguiseError && e.code === 'limit' && n > min) { size = Math.max(min, Math.floor(n / 2)); continue; }
      throw e;
    }
    c += n;
  }
}

/** Write a field's keys onto the copy. */
async function bakeKeys(at: { path: string; layer: string; field: string }, keys: readonly D3Key[], done: (n: number) => void): Promise<void> {
  await inChunks(keys, BAKE_CHUNK, BAKE_CHUNK_MIN, async (part, from) => {
    await d3Op(ep(), 'bake', { ...at, keys: part, first: from === 0, clearExpression: true }, 10000);
    done(from + part.length);
  });
}

/** Read a field back through Designer's own evaluator at these beats. */
async function readBack<V>(at: { path: string; layer: string; field: string }, beats: readonly number[]): Promise<{ values: V[]; keys: number }> {
  const values: V[] = [];
  let keys = 0;
  await inChunks(beats, READBACK_CHUNK, READBACK_CHUNK_MIN, async (part) => {
    const got = await d3Op<{ values: V[]; keys: number }>(ep(), 'verify', { ...at, beats: part }, 10000);
    values.push(...got.values);
    keys = got.keys;
  });
  return { values, keys };
}

function bakeInput(song: DisguiseSong, rows: readonly ResolvedBinding[], r: DisguiseSongRecord | undefined, t: D3Track): string {
  return bakeVersion({
    lanes: rows.map((x) => x.lane), bindings: rows.map((x) => x.binding), moods: useMoods.getState().moods.map((m) => ({ w: m.weight, mods: m.mods })),
    timing: { beatDur: song.beatDur, tempoMap: song.tempoMap ?? null }, startBeat: r?.startBeat ?? 0, bpm: t.bpm, durationSec: song.durationSec,
    track: t.path, ranges: rows.map((x) => (x.field?.range ? [x.field.range.min, x.field.range.max] : null)),
  });
}

/** Has anything the last bake read changed since? (null: never baked, or Designer not read yet) */
export function bakeIsStale(s: DisguiseState = useDisguise.getState()): boolean | null {
  const song = disguiseSong(); const r = disguiseRecord();
  if (!song || !r?.bake || !s.track) return null;
  const rows = disguiseBindings(s).rows.filter((x) => !x.problem);
  return bakeInput(song, rows, r, s.track) !== r.bake.keysVersion;
}

/**
 * BAKE the song's bound lanes as Designer keys on `<track> - StruKture` (a fresh copy of the song's track each time).
 * Every field is proven against playback first; nothing is written when a lane cannot be baked. After writing, each
 * field is read back through Designer's own evaluator.
 */
export async function bakeDisguise(): Promise<DisguiseBakeReport> {
  const s = useDisguise.getState();
  if (s.busy) throw new Error(`the DISGUISE BRIDGE is busy (${s.busy.toUpperCase()})`);
  if (isStandbyNow()) throw new Error('this computer is STANDBY — BAKE from the LIVE computer');
  const at = new Date().toISOString();
  const fail = (error: string): DisguiseBakeReport => {
    const rep = { at, ok: false, lines: [error], error };
    set({ busy: null, progress: null, lastBake: rep, error });
    log('warn', 'disguise', `BAKE — ${error}`);
    return rep;
  };
  const song = disguiseSong();
  if (!song) return fail('open the song first — BAKE takes its lanes and its tempo');
  if (!s.connected) return fail('connect to Designer first');
  set({ busy: 'bake', progress: { pct: 0, text: 'reading the track' }, error: '' });
  try {
    return await bakeSteps(song, at, fail);
  } catch (e) {
    return fail(`the bake stopped: ${errText(e)}`);
  } finally {
    if (useDisguise.getState().busy === 'bake') set({ busy: null, progress: null });
  }
}

async function bakeSteps(song: DisguiseSong, at: string, fail: (error: string) => DisguiseBakeReport): Promise<DisguiseBakeReport> {
  const track = await readSongTrack(true);
  if (!track) { set({ busy: 'bake' }); return fail(`no Designer track for ${song.name} — pick one under TRACK`); }
  if (!track.steadyBpm) return fail(`${track.name} changes tempo — BAKE places keys by one BPM; give the track one tempo in Designer`);
  const rec = disguiseRecord();
  const { rows: all } = resolveBindings(rec, E.kfTracks, track);
  const rows = all.filter((x) => !x.problem);
  if (!rows.length) return fail(all.length ? `nothing to bake — ${all.map((x) => `${x.lane.name}: ${x.problem}`).join('; ')}` : 'no lane is linked to a field of the track — LINK one first');

  // ---- prove every field before anything is written; what is baked is fingerprinted now (an edit during the writes is not part of it) ----
  const keysVersion = bakeInput(song, rows, rec, track);
  const snap = captureSnapshot({ songId: song.id, songTitle: song.name, durationSeconds: song.durationSec, beatDur: song.beatDur, tempoMap: song.tempoMap, tracks: E.kfTracks, groups: E.paramGroups, moods: useMoods.getState().moods });
  const time = trackTime(rec, track);
  interface Planned { row: ResolvedBinding; keys?: D3Key[]; switches?: [number, string][]; cubic: number; worst: number; timed: number; range: [number, number] | null }
  const plan: Planned[] = [];
  try {
    for (const row of rows) {
      const tr = snap.tracks.find((t) => t.id === row.lane.id)!;
      const constant = snapshotConstant(snap, row.lane.id);
      const field = row.field!;
      if (row.binding.kind === 'choice') {
        const choices = row.binding.choices ?? [];
        const baked = bakeDisguiseChoice(tr, snap.timing, snap.moods, constant, { ...time, count: choices.length, durationSec: song.durationSec });
        if (field.kind === 'resource') plan.push({ row, switches: baked.switches.map((w) => [w.beat, String(choices[w.band].value)]), cubic: 0, worst: 0, timed: 0, range: null });
        else plan.push({ row, keys: choiceKeys(baked, choices.map((c) => Number(c.value))), cubic: 0, worst: 0, timed: 0, range: null });
        continue;
      }
      const range = field.range ? [field.range.min, field.range.max] as [number, number] : null;
      const baked = bakeDisguiseValue(tr, snap.timing, snap.moods, constant, { ...time, lo: row.binding.lo, hi: row.binding.hi, range, durationSec: song.durationSec });
      plan.push({ row, keys: baked.keys, cubic: baked.cubicKeys, worst: baked.worstError, timed: baked.timed, range });
    }
  } catch (e) {
    return fail(e instanceof BakeError ? e.message : `the bake stopped: ${errText(e)}`);
  }

  // ---- the copy, then each field ----
  const total = plan.reduce((n, p) => n + (p.keys?.length ?? p.switches?.length ?? 0), 0);
  let written = 0, readback = 0;
  const lines: string[] = [];
  let copy: { path: string; uid?: string } | null = null;
  try {
    set({ progress: { pct: 2, text: `copying ${track.name}` } });
    copy = await d3Op<{ path: string; uid?: string }>(ep(), 'copy_track', { path: track.path }, 8000);
    for (const p of plan) {
      const { layer, field, lane } = { layer: p.row.layer!, field: p.row.field!, lane: p.row.lane };
      if (p.switches) {
        await d3Op(ep(), 'bake_resource', { path: copy.path, layer: layer.name, field: field.name, switches: p.switches, clearExpression: true }, 8000);
        written += p.switches.length;
        const beats = p.switches.map(([b]) => b + 1e-6);
        const got = await readBack<string | null>({ path: copy.path, layer: layer.name, field: field.name }, beats);
        const bad = got.values.filter((v, i) => v !== p.switches![i][1]).length;
        if (bad) throw new Error(`${layer.name} › ${field.label}: Designer reads back ${bad} switch${bad === 1 ? '' : 'es'} wrong`);
        lines.push(`${lane.name} → ${layer.name} › ${field.label}: ${p.switches.length} switch${p.switches.length === 1 ? '' : 'es'} between ${(p.row.binding.choices ?? []).length} ${field.resourceType ?? 'resource'}s`);
      } else {
        const keys = p.keys!;
        const before = written;
        await bakeKeys({ path: copy.path, layer: layer.name, field: field.name }, keys, (n) => {
          written = before + n;
          set({ progress: { pct: Math.round(5 + (90 * written) / Math.max(1, total)), text: `${lane.name}: ${n} of ${keys.length} keys` } });
        });
        // read back through Designer: at the keys and between them
        const beats: number[] = [];
        const step = Math.max(1, Math.ceil(keys.length / (READBACK_MAX / 2)));
        for (let i = 0; i < keys.length; i += step) { beats.push(keys[i][0]); if (i + 1 < keys.length) beats.push((keys[i][0] + keys[i + 1][0]) / 2); }
        const got = await readBack<number>({ path: copy.path, layer: layer.name, field: field.name }, beats);
        if (got.keys !== keys.length) throw new Error(`${layer.name} › ${field.label}: Designer holds ${got.keys} keys, ${keys.length} were written`);
        let worst = 0;
        got.values.forEach((v, i) => { worst = Math.max(worst, Math.abs(v - f32(d3Eval(keys, beats[i], p.range)))); });
        const scale = Math.abs(p.row.binding.hi - p.row.binding.lo) || 1;
        readback = Math.max(readback, worst / scale);
        if (worst / scale > 1e-5) throw new Error(`${layer.name} › ${field.label}: Designer plays the keys ${(100 * worst / scale).toPrecision(2)} % away from what was written — please report this`);
        lines.push(p.row.binding.kind === 'choice'
          ? `${lane.name} → ${layer.name} › ${field.label}: ${keys.length} switch${keys.length === 1 ? '' : 'es'} between ${(p.row.binding.choices ?? []).length} options`
          : `${lane.name} → ${layer.name} › ${field.label}: ${keys.length} keys${p.cubic ? ` (${p.cubic} Designer cubic)` : ''}, within ${(p.worst * 100).toPrecision(2)} % of the range${p.timed ? ` · ${p.timed} moments faster than Designer's keys can follow` : ''}`);
      }
    }
  } catch (e) {
    if (copy) {
      // the copy is half written now: the last bake's stamp no longer describes it (FOLLOW must not play it as baked)
      editRecord(song.id, (r) => { delete r.bake; });
      void refreshDisguise();
      return fail(`${copyNameOf(track.name)} is only partly baked — BAKE again: ${errText(e)}`);
    }
    return fail(errText(e));
  }
  const stamp: DisguiseBakeStamp = {
    at, copyPath: copy.path, copyName: copyNameOf(track.name), keysVersion,
    fields: plan.length, keys: written, cubicKeys: plan.reduce((n, p) => n + p.cubic, 0), worstError: plan.reduce((m, p) => Math.max(m, p.worst), 0), readback,
    timed: plan.reduce((n, p) => n + p.timed, 0),
  };
  editRecord(song.id, (r) => { r.bake = stamp; });
  const head = `${plan.length} field${plan.length === 1 ? '' : 's'}, ${written} keys on ${stamp.copyName} — read back through Designer`;
  const skipped = all.filter((x) => x.problem).map((x) => `skipped ${x.lane.name}: ${x.problem}`);
  const rep: DisguiseBakeReport = { at, ok: true, lines: [head, ...lines, ...skipped], stamp };
  set({ busy: null, progress: null, lastBake: rep });
  log('info', 'disguise', `BAKE — ${head}`);
  for (const l of rep.lines.slice(1)) log('info', 'disguise', `  ${l}`);
  await refreshDisguise();
  await moveOffOldCopy(copy, stamp.copyName);
  return rep;
}

/**
 * A BAKE replaces the copy with a new track at the same path, but Designer's transport keeps the track it had: one
 * still on the old copy would go on playing (and showing) the last bake. It goes to the new copy — with FOLLOW (API)
 * back to the song's time on the next poll.
 */
async function moveOffOldCopy(copy: { path: string; uid?: string }, name: string): Promise<void> {
  try {
    const tr = await d3Op<DisguiseTransport>(ep(), 'transport');
    set({ transport: tr });
    if (!copy.uid || tr.track?.path !== copy.path || !tr.track.uid || tr.track.uid === copy.uid) return;
    await d3GotoTrack(ep(), { uid: copy.uid }, tr.playing ? 'Play' : 'Stop');
    if (useDisguise.getState().follow === 'api') pendingSeek = copy.path;
    log('info', 'disguise', `BAKE — Designer was on the last bake's ${name}: it now has the new one`);
  } catch (e) { logRepeat('warn', 'disguise', 'disguise-copy-move', `BAKE — Designer is still on the last bake's ${name}: open the new one there (${errText(e)})`); }
}

// ---------- LIVE ----------

export const LIVE_DEST = 'Disguise Bridge';
const LIVE_SRC = 'DSG·';

/** the destination LIVE sends to: one named "Disguise Bridge" at Designer's host and the OSC port (made / updated here) */
function ensureLiveDest(): void {
  const st = useSettings.getState();
  const s = useDisguise.getState();
  const host = s.host, port = String(s.oscPort);
  const i = st.set.dests.findIndex((d) => d.name === LIVE_DEST);
  if (i < 0) {
    st.addDest();
    const j = useSettings.getState().set.dests.length - 1;
    useSettings.getState().updateDest(j, { on: true, name: LIVE_DEST, host, port });
    log('info', 'disguise', `LIVE — added the destination ${LIVE_DEST} (${host}:${port})`);
  } else {
    const d = st.set.dests[i];
    if (!d.on || d.host !== host || d.port !== port) st.updateDest(i, { on: true, host, port });
  }
}

/** LIVE on for the song in view: Designer's OSC device, an expression on every VALUE field, a route per lane. */
export async function startDisguiseLive(): Promise<string[]> {
  const s = useDisguise.getState();
  if (isStandbyNow()) throw new Error('this computer is STANDBY — LIVE runs on the LIVE computer');
  if (!s.connected) throw new Error('connect to Designer first');
  const song = disguiseSong();
  if (!song) throw new Error('open a song first');
  const track = s.track ?? await readSongTrack(true);
  if (E.songId !== song.id) throw new Error(`${song.name} is not the song in view any more`);
  if (!track) throw new Error(`no Designer track for ${song.name} — pick one under TRACK`);
  const rows = resolveBindings(disguiseRecord(), E.kfTracks, track).rows.filter((x) => !x.problem && x.binding.kind === 'value');
  if (!rows.length) throw new Error('LIVE drives VALUE bindings — LINK a lane to a number field first (a CHOICE is baked)');
  if (s.busy) throw new Error(`the DISGUISE BRIDGE is busy (${s.busy.toUpperCase()})`);
  if (s.live && s.liveSongId && s.liveSongId !== song.id) await stopDisguiseLive(true);
  set({ busy: 'live', error: '' });
  const mine = link;
  try {
    const osc = await d3Op<DisguiseOscStatus>(ep(), 'osc', { port: s.oscPort, create: true });
    if (mine !== link) throw new Error('DISCONNECT, or another host or port, while LIVE was starting');
    set({ osc });
    const addrs = liveAddresses(rows.map((x) => x.lane));
    const items = rows.map((x) => ({ path: track.path, layer: x.layer!.name, field: x.field!.name, expr: liveExpression(x.binding, addrs.get(x.lane.id)!) }));
    const rec = disguiseRecord(song.id);
    const keepPrev = rec?.live?.path === track.path ? rec.live.prev : {};
    const r = await d3Op<{ previous: (string | null)[]; missing?: number[] }>(ep(), 'set_expr', { items });
    const prev: Record<string, string> = { ...keepPrev };
    items.forEach((it, i) => {
      if (r.previous[i] === null) return;
      const k = exprKey(it.layer, it.field);
      // an expression LIVE wrote itself is not one to put back
      if (!(k in prev)) prev[k] = isLiveExpression(r.previous[i] ?? '') ? '' : r.previous[i] ?? '';
    });
    editRecord(song.id, (x) => { x.live = { path: track.path, prev }; });
    ensureLiveDest();
    const have = new Set(useRouting.getState().mappings.filter((m) => m.songId === song.id && m.src.startsWith(LIVE_SRC)).map((m) => m.curve));
    const fresh: Omit<Mapping, 'id'>[] = rows.filter((x) => !have.has(`kf:${x.lane.id}`)).map((x) => ({
      src: `${LIVE_SRC}${x.lane.name || x.lane.id}`, curve: `kf:${x.lane.id}`, color: x.lane.color, target: LIVE_DEST, addr: addrs.get(x.lane.id)!, kind: 'OSC', on: true, addrAuto: false, songId: song.id,
    }));
    if (fresh.length) addRoutes(fresh);
    // a lane renamed since: its route follows the address its expression now reads
    const byCurve = new Map(rows.map((x) => [`kf:${x.lane.id}`, x.lane]));
    setMappings(useRouting.getState().mappings.map((m) => {
      if (m.songId !== song.id || !m.src.startsWith(LIVE_SRC)) return m;
      const lane = byCurve.get(m.curve);
      return lane ? { ...m, on: true, target: LIVE_DEST, addr: addrs.get(lane.id)!, src: `${LIVE_SRC}${lane.name || lane.id}` } : m;
    }));
    set({ live: true, liveSongId: song.id, liveWaiting: '', liveAt: useDisguise.getState().liveAt || Date.now(), busy: null });
    const lines = items.map((it, i) => `${rows[i].lane.name} → ${it.layer} › ${rows[i].field!.label} = ${it.expr}${(r.missing ?? []).includes(i) ? ' — not on the track any more, skipped' : ''}`);
    log('info', 'disguise', `LIVE on — ${items.length} field${items.length === 1 ? '' : 's'} of ${track.name} follow OSC on ${s.host}:${s.oscPort} (${osc.name ?? 'OSC device'}${osc.created ? ', made by StruKture' : ''})`);
    for (const l of lines) log('info', 'disguise', `  ${l}`);
    return lines;
  } catch (e) {
    set({ busy: null, error: errText(e) });
    log('warn', 'disguise', `LIVE — ${errText(e)}`);
    throw e;
  }
}

/** LIVE off: the expressions LIVE replaced go back, its routes stop, and it waits for no song. */
export async function stopDisguiseLive(quiet = false): Promise<void> {
  const s = useDisguise.getState();
  const songId = s.liveSongId ?? E.songId;
  const rec = songId ? disguiseRecord(songId) : undefined;
  // a STANDBY computer leaves Designer to the LIVE one: its fields keep following the LIVE computer's OSC
  if (isStandbyNow()) { set({ live: false, liveSongId: null, liveWaiting: '', liveAt: 0 }); return; }
  if (songId) setMappings(useRouting.getState().mappings.map((m) => (m.songId === songId && m.src.startsWith(LIVE_SRC) ? { ...m, on: false } : m)));
  if (rec?.live && s.connected) {
    const items = Object.entries(rec.live.prev).map(([k, expr]) => { const cut = k.lastIndexOf('|'); return { path: rec.live!.path, layer: k.slice(0, cut), field: k.slice(cut + 1), expr }; });
    try {
      const r = items.length ? await d3Op<{ missing?: number[] }>(ep(), 'set_expr', { items }) : { missing: [] };
      for (const i of r.missing ?? []) log('warn', 'disguise', `LIVE off — ${items[i].layer} › ${items[i].field} is not on the track any more: nothing to put back`);
      editRecord(songId!, (x) => { delete x.live; });
    } catch (e) {
      // kept: the next LIVE OFF (or LIVE ON, which keeps the saved expressions) puts them back
      log('warn', 'disguise', `LIVE off — Designer did not take the old expressions back (${errText(e)}); StruKture keeps them and puts them back at the next LIVE OFF`);
    }
  }
  if (s.live && !quiet) log('info', 'disguise', 'LIVE off — the fields play their own keys again');
  else if (s.liveWaiting && !quiet) log('info', 'disguise', 'LIVE off — it waits for no song any more');
  set({ live: false, liveSongId: null, liveWaiting: '', liveAt: 0 });
}

let moving = false;
let moveAgain = false;
/**
 * LIVE goes with the song in view: a song that cannot run it (a FILLER, no Designer track, no number field linked) puts
 * the fields back and LIVE waits — the next song that can starts it again [0.64.0]. One move at a time: a song opened
 * while Designer takes the last one gets its own after it.
 */
async function moveLive(): Promise<void> {
  moveAgain = true;
  if (moving) return;
  moving = true;
  // said once for as long as it waits, and not for a song only passed on the way to another
  let said = !!useDisguise.getState().liveWaiting;
  try {
    while (moveAgain) {
      moveAgain = false;
      const s = useDisguise.getState();
      if ((!s.live && !s.liveWaiting) || !s.connected) return;
      if (!E.songId || isStandbyNow()) { await stopDisguiseLive(); return; }
      const mine = link;
      try { await startDisguiseLive(); said = false; } catch (e) {
        await stopDisguiseLive(true);
        if (mine !== link) return;
        const song = useApp.getState().songs.find((x) => x.id === E.songId);
        const why = song && isFillerEntry(song) ? `${song.name} is a FILLER` : song && !E.A ? `${song.name} has no analysis yet` : errText(e);
        set({ liveWaiting: why, error: '' });
        if (!said && !moveAgain) { said = true; log('info', 'disguise', `LIVE waits — ${why}: the fields play their own keys again, and LIVE goes on with the next song that can run it`); }
      }
    }
  } finally { moving = false; }
}
/** After a connection came (back): LIVE that is on another song, or waits, goes to the song in view. */
function moveLiveToView(): void {
  const s = useDisguise.getState();
  if (s.liveWaiting || (s.live && s.liveSongId !== E.songId)) void moveLive();
}

// ---------- FOLLOW ----------

let lastFollowAt = 0;
let followedSongId: string | null = null;
/** round trips to Designer in ms, smoothed: a poll reads Designer's playhead half a poll ago, a seek lands half a seek later */
let pollRttMs = 0, seekRttMs = 0;
const smoothRtt = (avg: number, ms: number) => Math.min(400, avg ? avg * 0.7 + ms * 0.3 : ms);
/** Designer moves to a track a moment after gototrack: the seek is sent again once a poll sees it there */
let pendingSeek: string | null = null;

function followTrackName(): { name: string; uid: string; path: string; bpm: number; startBeat: number } | null {
  const s = useDisguise.getState();
  const rec = disguiseRecord();
  const where = songTrackPath(s);
  if (!where) return null;
  // while LIVE plays the song's own track, FOLLOW stays on it (the copy's fields play their baked keys)
  const copy = s.followCopy && !s.live && rec?.bake ? s.hello?.tracks.find((t) => t.path === rec.bake!.copyPath) : undefined;
  const summary = copy ?? s.hello?.tracks.find((t) => t.path === where.path);
  return summary ? { name: summary.name, uid: summary.uid, path: summary.path, bpm: summary.bpm, startBeat: rec?.startBeat ?? 0 } : null;
}

/** Is Designer's transport on this track? By uid when both know it: a re-bake leaves the old copy at the same path. */
const onTrack = (tr: DisguiseTransport | null | undefined, t: { path: string; uid: string }): boolean =>
  tr?.track?.path === t.path && (!tr.track.uid || !t.uid || tr.track.uid === t.uid);

/** FOLLOW (API): put Designer where StruKture is — its track, START AT + the song's time, playing or stopped. */
export async function followNow(reason: string): Promise<void> {
  const s = useDisguise.getState();
  if (s.follow !== 'api' || !s.connected || isStandbyNow()) return;
  const t = followTrackName();
  if (!t) return;
  const playing = useTransport.getState().playing;
  const mine = link;
  try {
    if (followedSongId !== E.songId || !onTrack(s.transport, t)) {
      await d3GotoTrack(ep(), t.uid ? { uid: t.uid } : { name: t.name }, playing ? 'Play' : 'Stop');
      if (mine !== link) return;
      followedSongId = E.songId;
      pendingSeek = t.path;
    }
    // playing: aim where the song will be when Designer takes the seek, half a round trip from now
    const designerSec = now() + (playing ? seekRttMs / 2000 : 0) + (t.startBeat * 60) / t.bpm;
    const sent = Date.now();
    await d3GotoTime(ep(), designerSec, playing ? 'Play' : 'Stop');
    lastFollowAt = Date.now();
    seekRttMs = smoothRtt(seekRttMs, lastFollowAt - sent);
    logRepeat('info', 'disguise', 'disguise-follow', `FOLLOW — Designer ${playing ? 'plays' : 'stops'} ${t.name} at ${designerSec.toFixed(2)} s (${reason})`);
  } catch (e) { logRepeat('warn', 'disguise', 'disguise-follow-err', `FOLLOW — ${errText(e)}`); }
}

/** While both play: a Designer more than 80 ms off is put back (at most once a second). */
function followDrift(tr: DisguiseTransport): void {
  const s = useDisguise.getState();
  if (s.follow !== 'api' || !tr?.track) return;
  const t = followTrackName();
  if (!t || tr.track.path !== t.path) return;
  if (!onTrack(tr, t)) { if (Date.now() - lastFollowAt >= 1000) void followNow('Designer was on the last bake'); return; }
  if (pendingSeek === t.path) { pendingSeek = null; void followNow('on its track now'); return; }
  if (!useTransport.getState().playing || Date.now() - lastFollowAt < 1000) return;
  // the poll read Designer's playhead about half its round trip ago: compare it with where the song was then
  const want = now() - pollRttMs / 2000 + (t.startBeat * 60) / t.bpm;
  const have = (tr.beat * 60) / tr.track.bpm;
  if (!tr.playing || Math.abs(have - want) > 0.08) void followNow(tr.playing ? `${Math.round((have - want) * 1000)} ms off` : 'Designer had stopped');
}

export function setDisguiseFollow(mode: DisguiseFollow): void {
  setDisguiseSettings({ follow: mode });
  log('info', 'disguise', mode === 'api' ? 'FOLLOW — Designer’s transport follows StruKture through its web API'
    : mode === 'timecode' ? 'FOLLOW — TIMECODE: Designer chases StruKture’s TIMECODE OUT (set its transport to chase LTC or MTC)' : 'FOLLOW off — Designer’s transport is its own');
  if (mode === 'api') void followNow('FOLLOW on');
}

let watching = false;
/** Song changes (LIVE moves with the song in view), and the transport for FOLLOW — from the first CONNECT on. */
function installSongWatch(): void {
  if (watching) return;
  watching = true;
  onActiveSong(() => {
    set({ track: null });
    if (!useDisguise.getState().connected) return;
    // (once the switch is through: the song's own analysis and lanes are in place only then)
    void Promise.resolve().then(() => readSongTrack(true)).then(() => {
      void moveLive();
      void followNow('song changed');
    });
  });
  // a song opened while a BAKE or the plugin was being written: LIVE waited for that alone, and goes on with it now
  useDisguise.subscribe((s, prev) => { if (!s.busy && (prev.busy === 'bake' || prev.busy === 'plugin') && s.connected && s.liveWaiting) void moveLive(); });
  useTransport.subscribe((st, prev) => { if (st.playing !== prev.playing || st.posRev !== prev.posRev) void followNow(st.playing !== prev.playing ? (st.playing ? 'play' : 'stop') : 'seek'); });
}

// ---------- the StruKture Link plugin ----------

/** What the plugin shows (pushed on every poll). */
export function pluginState(): Record<string, unknown> {
  const s = useDisguise.getState();
  const song = disguiseSong();
  const rec = disguiseRecord();
  const rows = song ? disguiseBindings(s).rows : [];
  const t = s.track;
  return {
    app: 'StruKture', at: Date.now(),
    song: song ? { name: song.name, durationSec: song.durationSec, bpm: songBpmOf(song.beatDur) } : null,
    transport: { sec: now(), playing: useTransport.getState().playing },
    track: t ? { name: t.name, path: t.path, bpm: t.bpm, tempoNote: song ? tempoNote(t.bpm, songBpmOf(song.beatDur)) : '' } : null, startBeat: rec?.startBeat ?? 0,
    copy: rec?.bake ? { name: rec.bake.copyName, at: rec.bake.at, keys: rec.bake.keys, fields: rec.bake.fields, stale: bakeIsStale(s) } : null,
    bindings: rows.slice(0, 64).map((x) => ({ lane: x.lane.name, layer: x.binding.layer, field: x.field?.label ?? x.binding.field, kind: x.binding.kind, problem: x.problem ?? null, from: x.from })),
    live: s.live, follow: s.follow, busy: s.busy, progress: s.progress,
    lastBake: s.lastBake ? { ok: s.lastBake.ok, lines: s.lastBake.lines.slice(0, 8), at: s.lastBake.at } : null,
    error: s.error || null,
  };
}

/** Something the plugin asked for (it reaches StruKture through Designer on the next poll). */
async function runPluginAction(a: Record<string, unknown>): Promise<void> {
  set({ pluginActionAt: Date.now() });
  const what = String(a.do ?? '');
  log('info', 'disguise', `StruKture Link (in Designer) asked: ${what.toUpperCase()}${a.value !== undefined ? ` ${String(a.value)}` : ''}`);
  try {
    if (what === 'bake') await bakeDisguise();
    else if (what === 'live') await (a.value === false ? stopDisguiseLive() : startDisguiseLive());
    else if (what === 'follow' && (a.value === 'off' || a.value === 'api' || a.value === 'timecode')) setDisguiseFollow(a.value);
    else if (what === 'refresh') await refreshDisguise();
    else log('warn', 'disguise', `StruKture Link asked for "${what}" — not something this StruKture does`);
  } catch (e) { log('warn', 'disguise', `StruKture Link: ${what.toUpperCase()} — ${errText(e)}`); }
}

/** Designer's d3 Projects folder: from its own project list when it runs here, else Documents › d3 Projects. */
async function d3ProjectsRoot(): Promise<string> {
  try {
    const j = await d3Request(ep(), 'GET', '/api/service/system/projects', undefined, 2000);
    const first = ((j.result as { projects?: { path?: string }[] }[] | undefined)?.[0]?.projects ?? []).find((p) => typeof p.path === 'string')?.path;
    if (first && /^[A-Za-z]:\\/.test(first)) { const parts = first.split('\\'); if (parts.length > 2) return parts.slice(0, -2).join('\\'); }
  } catch { /* Designer not here: Documents */ }
  const sp = await fs().specialPaths();
  return join(sp.documents, 'd3 Projects');
}

/** INSTALL STRUKTURE LINK: the plugin into d3 Projects › common › plugins (every project shows it; no project is changed). */
const isLoopback = (host: string) => /^(127\.\d+\.\d+\.\d+|localhost|::1|\[::1\])$/i.test(host.trim());
const PLUGIN_FILES: readonly [string, string][] = [['d3plugin.json', JSON.stringify({ name: 'StruKture Link', requiresSession: true }, null, 2)], ['index.html', pluginHtml]];

/**
 * StruKture Link in the plugins of a Designer on this computer, as this StruKture has it: put there when missing, brought
 * up to date when it differs, left alone when it is the same (nothing is written then). CONNECT runs it while INSTALL
 * ON CONNECT is ticked [0.50.1]; OPEN IN DESIGNER always does. A Designer on another computer is skipped.
 */
export async function syncDisguisePlugin(force = false): Promise<'installed' | 'updated' | 'current' | 'skipped'> {
  const s = useDisguise.getState();
  if ((!force && !s.autoPlugin) || !isLoopback(s.host) || isStandbyNow()) return 'skipped';
  const dir = join(await d3ProjectsRoot(), 'common', 'plugins', 'StruKture Link');
  let had = 0, wrote = 0;
  // the app writes text with Windows line ends: a copy that differs only in those is the same page
  const lf = (t: string) => t.replace(/\r\n/g, '\n');
  for (const [name, text] of PLUGIN_FILES) {
    let current: string | null = null;
    try { current = await fs().readText(join(dir, name)); had++; } catch { /* not there yet */ }
    if (current !== null && lf(current) === lf(text)) continue;
    if (!wrote) await fs().mkdir(dir);
    await fs().writeText(join(dir, name), text);
    wrote++;
  }
  set({ pluginPath: dir });
  if (!wrote) return 'current';
  log('info', 'disguise', had ? `PLUGIN — StruKture Link brought up to date in ${dir}`
    : `PLUGIN — StruKture Link installed in ${dir}: OPEN IN DESIGNER opens it now; Designer's plugin launcher lists it once the project is opened again`);
  return had ? 'updated' : 'installed';
}

export async function installDisguisePlugin(): Promise<string> {
  set({ busy: 'plugin', error: '' });
  try {
    const here = isLoopback(useDisguise.getState().host);
    // Designer on another computer: its d3 Projects folder is not this computer's — the folder is written here to copy over
    const dir = here ? join(await d3ProjectsRoot(), 'common', 'plugins', 'StruKture Link') : join((await fs().specialPaths()).defaultHome, 'disguise', 'StruKture Link');
    await fs().mkdir(dir);
    for (const [name, text] of PLUGIN_FILES) await fs().writeText(join(dir, name), text);
    set({ pluginPath: dir, busy: null });
    log('info', 'disguise', here ? `PLUGIN — StruKture Link installed in ${dir}: OPEN IN DESIGNER, or open it from Designer's plugin launcher`
      : `PLUGIN — StruKture Link written to ${dir}: copy that folder into d3 Projects › common › plugins on the Designer computer`);
    return dir;
  } catch (e) {
    set({ busy: null, error: errText(e) });
    log('warn', 'disguise', `PLUGIN — ${errText(e)}`);
    throw e;
  }
}

/** Where Designer serves StruKture Link, seen from Designer itself (the window opens there, so 127.0.0.1 is Designer's own). */
export function pluginUrl(port: number): string {
  const p = port && port !== 80 ? `:${port}` : '';
  return `http://127.0.0.1${p}/projects/common/plugins/StruKture%20Link/?director=127.0.0.1:${port || 80}`;
}

/**
 * OPEN IN DESIGNER: StruKture Link in a window of Designer's own, the way its plugin launcher opens one — installed (or
 * brought up to date) first when Designer runs here. A launcher can list a newly installed plugin only after the
 * project is opened again; this opens it at once.
 */
export async function openDisguisePlugin(): Promise<void> {
  const s = useDisguise.getState();
  if (!s.connected) throw new Error('connect to Designer first');
  if (isStandbyNow()) throw new Error('this computer is STANDBY — open the plugin from the LIVE computer');
  set({ busy: 'plugin', error: '' });
  try { await syncDisguisePlugin(true); } catch (e) { set({ busy: null }); throw e; }
  try {
    // a Python dict literal: JSON strings are Python strings too
    const plugin = JSON.stringify({ name: 'StruKture Link', type: 'web', url: pluginUrl(s.port) });
    await d3Execute(ep(), `from plugin import plugins_launcher as pl\npl.openPlugin(${plugin})\nreturn 'opened'`);
    log('info', 'disguise', 'PLUGIN — StruKture Link opened in Designer');
  } catch (e) {
    set({ error: errText(e) });
    log('warn', 'disguise', `PLUGIN — Designer did not open StruKture Link: ${errText(e)}`);
    throw e;
  } finally { set({ busy: null }); }
}

// ---------- status (the panel's strip, disguise_status, SHOW CHECK) ----------

export function disguiseStatus(): Record<string, unknown> {
  const s = useDisguise.getState();
  const song = disguiseSong();
  const rec = disguiseRecord();
  const r = disguiseBindings(s);
  return {
    designer: { host: s.host, port: s.port, connected: s.connected, version: versionLabel(s.status), project: s.hello?.project ?? null, error: s.error || null },
    tracks: s.hello?.tracks.map((t) => ({ name: t.name, path: t.path, bpm: t.bpm, lengthSec: t.lengthSec, copy: t.name.endsWith(COPY_SUFFIX.toLowerCase()) })) ?? [],
    song: song ? { id: song.id, name: song.name } : null,
    track: s.track ? { name: s.track.name, path: s.track.path, bpm: s.track.bpm, steadyBpm: s.track.steadyBpm, layers: s.track.layerList.length } : null,
    trackFrom: rec?.track ? 'picked' : 'matched by name', startBeat: rec?.startBeat ?? 0,
    bindings: r.rows.map((x) => ({ lane: x.lane.name, laneId: x.lane.id, layer: x.binding.layer, field: x.binding.field, kind: x.binding.kind, lo: x.binding.lo, hi: x.binding.hi, choices: x.binding.choices?.map((c) => c.label), from: x.from, problem: x.problem ?? null })),
    unmatchedLanes: r.unmatched,
    bake: rec?.bake ? { ...rec.bake, stale: bakeIsStale(s) } : null,
    live: { on: s.live, waiting: s.liveWaiting || null, songId: s.liveSongId, oscPort: s.oscPort, osc: s.osc },
    follow: s.follow, followCopy: s.followCopy, transport: s.transport,
    plugin: { installed: s.pluginPath || null },
    busy: s.busy, progress: s.progress, lastBake: s.lastBake,
  };
}

/** One line for the status strip. */
export function disguiseLine(s: DisguiseState = useDisguise.getState()): { text: string; tone: 'off' | 'wait' | 'ok' | 'bad' } {
  if (!s.connected) return { text: s.error || `not connected — CONNECT to Designer at ${s.host}${s.port !== 80 ? `:${s.port}` : ''}`, tone: s.error ? 'bad' : 'off' };
  const proj = s.hello?.project ? ` · ${s.hello.project}` : '';
  const tr = s.transport?.track ? ` · ${s.transport.playing ? '▶' : '■'} ${s.transport.track.name} ${(s.transport.beat * 60 / (s.transport.track.bpm || 60)).toFixed(1)} s` : '';
  return { text: `Designer ${versionLabel(s.status)}${proj}${tr}`, tone: 'ok' };
}

export { beatToSong, songToBeat };
