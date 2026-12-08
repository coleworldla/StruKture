/**
 * SHOTZ plugin [0.52.0] — SHOTZ's status protocol 1 (`/shotz/status/*`) as an external analyzer: its program camera, a
 * hit on every cut, a pulse before one, the next camera's ramp, armed, held and its song become `ext:shotz.*` lanes for
 * ROUTING (camera cuts drive StruKture's looks). They arrive over UDP (a StruKture Status Out in SHOTZ, 9120 by default)
 * or over the SHOTZ BRIDGE (its feeder's status, the same messages; docs/SHOTZ_BRIDGE_PROTOCOL.md 11.2–11.4): the
 * analyzer feed matches by address, so the plugin has no path-specific code and never filters on `src` — only its
 * status line says which path feeds it. The spec is SHOTZ's docs/build/wave10-strukture-plugin.md (docs/PLUGINS.md).
 *
 * Receive only: off or silent, every lane reads 0 and nothing else changes; it never moves the playhead, the song, the
 * set list or a setting, writes no file and sends nothing to SHOTZ. `capture: false`: ● AS CAPTURE never records it.
 */
import { create } from 'zustand';
import { log } from '@/log/log';
import { setShotzPrefs, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { songAddressToken } from '@/settings/transportPresets';
import { E } from '../state';
import { unrealPortProblem } from '../unrealProtocol';
import { shotzPortsInUse } from '../shotzBridgeLink';
import { bumpAnalyzers, registerAnalyzer, STALE_MS, type AnalyzerLane, type AnalyzerPlugin } from '../analyzers';
import { closeOscReceiver, onOscIn, openOscReceiver, openOscReceivers, oscReceiverOpen, type OscInMsg } from '../oscIn';
import { useBackup } from '../backupStore';
import { readShotzSettings, type ShotzSettings } from './shotzSettings';

export { SHOTZ_DEFAULTS, readShotzSettings, type ShotzSettings } from './shotzSettings';

export const SHOTZ_PREFIX = '/shotz/status/';
/** the receiver label of the plugin's own UDP port */
export const SHOTZ_RX_LABEL = 'shotz';
/** the status line's "the last 2 s": a SHOTZ that stopped turns to LISTENING within it */
const QUIET_MS = 2000;
/** the two-senders line counts the session alternations of this long (more than twice SHOTZ's 5 s hello) */
const SESSION_MS = 12000;
const MAX_SESSIONS = 8;

const HINT = '#575d6d';
const MUTED = '#8a90a0';
const OK = '#6ee7b7';
const WARN = '#ffc94d';
const ERROR = '#f36f7c';

// ---------- settings ----------

let cachedRaw: unknown = Symbol('none');
let cached: ShotzSettings = readShotzSettings(undefined);

/** Current settings, normalised; cached per prefs object. Switching the plugin on starts its gate and status afresh. */
export function shotzSettings(): ShotzSettings {
  const raw = usePrefs.getState().shotz;
  if (raw !== cachedRaw) {
    const was = cached.on;
    cachedRaw = raw;
    cached = readShotzSettings(raw);
    if (!was && cached.on) resetState();
  }
  return cached;
}

export function setShotz(patch: Partial<ShotzSettings>, label?: string): void {
  setShotzPrefs({ ...shotzSettings(), ...patch });
  if (label) {
    const v = Object.values(patch)[0];
    log('info', 'shotz', `SHOTZ plugin — ${label} → ${typeof v === 'boolean' ? (v ? 'on' : 'off') : String(v)}`);
  }
}

// ---------- lanes ----------

const CAM_COLORS = ['#ff5c33', '#ffc94d', '#6ee7b7', '#7dd8ff', '#b48cff', '#ff4d8f', '#e8a94e', '#a8aec0'];

const mkLane = (key: string, name: string, color: string, kind: AnalyzerLane['kind'], addr: string, hint: string): AnalyzerLane => ({ key, name, color, kind, addr, hint });

let lanesFor: ShotzSettings | null = null;
let lanesCache: AnalyzerLane[] = [];

/** armed, held, same song, program, preview, cut, standby, next, CAM 1…n and (with preview lanes) PVW 1…n — one address each. */
export function shotzLanes(cfg: ShotzSettings): AnalyzerLane[] {
  if (cfg === lanesFor) return lanesCache;
  const out: AnalyzerLane[] = [
    mkLane('armed', 'armed', '#f36f7c', 'level', `${SHOTZ_PREFIX}armed`, '1 while SHOTZ is ARMED (real cuts); 0 in SAFE and rehearsal (planned cuts)'),
    mkLane('held', 'held', '#ffc94d', 'level', `${SHOTZ_PREFIX}held`, "1 while SHOTZ's auto-cut is held (OVERRIDE, DIVERGED, song check, PANIC)"),
    mkLane('same', 'same song', '#8a90a0', 'level', `${SHOTZ_PREFIX}song`, 'SHOTZ is on the song StruKture plays: 1, else 0'),
    mkLane('program', 'program', '#e8eaf0', 'level', `${SHOTZ_PREFIX}program`, "the program camera as camera ÷ SHOTZ's camera lanes (0 = none)"),
    mkLane('preview', 'preview', '#7dd8ff', 'level', `${SHOTZ_PREFIX}preview`, "the preview camera as camera ÷ SHOTZ's camera lanes (0 = none)"),
    mkLane('cut', 'cut', '#ff5c33', 'hit', `${SHOTZ_PREFIX}cut`, 'a hit on every program change, with the picture'),
    mkLane('standby', 'standby', '#b48cff', 'pulse', `${SHOTZ_PREFIX}standby`, 'a pulse before an automatic cue (and on a step prepare)'),
    mkLane('next', 'next', '#6ee7b7', 'level', `${SHOTZ_PREFIX}next`, `ramps 0 → 1 over the last ${cfg.nearSec} s before the next cut`),
  ];
  for (let c = 1; c <= cfg.maxCameras; c++) out.push(mkLane(`cam${c}`, `CAM ${c}`, CAM_COLORS[(c - 1) % CAM_COLORS.length], 'level', `${SHOTZ_PREFIX}cam/${c}`, `1 while CAM ${c} is on program`));
  if (cfg.previewLanes) for (let c = 1; c <= cfg.maxCameras; c++) out.push(mkLane(`pvw${c}`, `PVW ${c}`, CAM_COLORS[(c - 1) % CAM_COLORS.length], 'level', `${SHOTZ_PREFIX}pvw/${c}`, `1 while CAM ${c} is on preview`));
  lanesFor = cfg;
  lanesCache = out;
  return out;
}

// ---------- readValue: the gate, the cut rule, the song ----------

type SongState = 'unknown' | 'same' | 'other' | 'none';
interface SongInfo { s: SongState; at: number | null; title: string; id: string; idUnknown: boolean; noActive: boolean }
interface ArmedInfo { s: 'unknown' | 'armed' | 'not'; at: number | null }

const NO_SONG: SongInfo = { s: 'unknown', at: null, title: '', id: '', idUnknown: false, noActive: false };
let song: SongInfo = NO_SONG;
let armed: ArmedInfo = { s: 'unknown', at: null };
/** session → the last cutSeq taken from it (insertion order = least recently taken first), at most 8 */
const cutSeqs = new Map<string, number>();
/** each message's answer (keyed by its args array): a second read returns the first, whatever came after */
let answers = new WeakMap<unknown[], number | null>();

/** A state reads "unknown" again once it was set more than STALE_MS before the message being read (no time: no lapse). */
const lapsed = (at: number | null, atMs?: number): boolean => atMs != null && at != null && atMs - at > STALE_MS;
const songNow = (atMs?: number): SongState => (lapsed(song.at, atMs) ? 'unknown' : song.s);
const armedNow = (atMs?: number): ArmedInfo['s'] => (lapsed(armed.at, atMs) ? 'unknown' : armed.s);

function gated(cfg: ShotzSettings, atMs?: number): boolean {
  const s = songNow(atMs);
  return (cfg.sameSongOnly && (s === 'other' || s === 'none')) || (cfg.liveOnly && armedNow(atMs) !== 'armed');
}

const n = (x: unknown): number => (typeof x === 'number' ? x : typeof x === 'string' && x.trim() ? Number(x) : NaN);
const s = (x: unknown): string => (typeof x === 'string' ? x : x == null ? '' : String(x));

function readSong(args: unknown[], atMs?: number): number {
  const title = s(args[0]), id = s(args[1]);
  const at = atMs ?? null;
  const set = (st: SongState, extra: Partial<SongInfo> = {}) => { song = { s: st, at, title, id, idUnknown: false, noActive: false, ...extra }; };
  if (title === '' && id === '') { set('none'); return 0; }             // SHOTZ has no active song
  const active = E.songId;
  if (!active) { set('other', { noActive: true }); return 0; }
  if (id === active) { set('same'); return 1; }
  const songs = useApp.getState().songs;
  if (id !== '' && songs.some((x) => x.id === id)) { set('other'); return 0; }
  // unlinked, or an id of no song in this show (re-keyed, another show): the title rule
  const token = songAddressToken(title);
  const same = token !== '' && token === songAddressToken(songs.find((x) => x.id === active)?.name ?? '');
  set(same ? 'same' : 'other', { idUnknown: id !== '' });
  return same ? 1 : 0;
}

function readCut(args: unknown[]): number | null {
  const seq = n(args[1]);
  if (!Number.isFinite(seq)) return null;
  const session = s(args[4]);
  if (seq <= (cutSeqs.get(session) ?? 0)) return null;               // a copy from the other path, or a late reordered cut
  cutSeqs.delete(session);
  cutSeqs.set(session, seq);
  if (cutSeqs.size > MAX_SESSIONS) cutSeqs.delete(cutSeqs.keys().next().value as string);
  return 1;
}

function value(lane: AnalyzerLane, args: unknown[], cfg: ShotzSettings, atMs?: number): number | null {
  const k = lane.key;
  switch (k) {
    case 'armed': {
      const v = n(args[0]) > 0 ? 1 : 0;
      armed = { s: v ? 'armed' : 'not', at: atMs ?? null };
      return v;
    }
    case 'held': return n(args[0]) > 0 ? 1 : 0;
    case 'same': return readSong(args, atMs);
    case 'standby': return 1;
    case 'cut': return gated(cfg, atMs) ? null : readCut(args);
    case 'next': {
      const cam = n(args[0]), sec = n(args[2]);
      if (!(cam > 0) || !(sec >= 0) || gated(cfg, atMs)) return 0;
      return Math.max(0, Math.min(1, 1 - sec / cfg.nearSec));
    }
    case 'program':
    case 'preview': {
      const cam = n(args[0]), count = n(args[1]);
      const max = count > 0 ? count : cfg.maxCameras;
      const v = cam >= 1 ? Math.min(1, cam / max) : 0;
      return k === 'program' && gated(cfg, atMs) ? 0 : v;
    }
  }
  if (k.startsWith('cam')) return gated(cfg, atMs) ? 0 : n(args[0]) > 0 ? 1 : 0;
  if (k.startsWith('pvw')) return n(args[0]) > 0 ? 1 : 0;
  return null;
}

/** The plugin's readValue: spec 5's table, every number through Number() (OSC `i` and `f` read alike), answered once per message. */
export function readShotzValue(lane: AnalyzerLane, args: unknown[], atMs?: number): number | null {
  if (answers.has(args)) return answers.get(args) ?? null;
  const v = value(lane, args, shotzSettings(), atMs);
  answers.set(args, v);
  return v;
}

// ---------- what the status line reads (the plugin's own subscriber; it never feeds a lane) ----------

const BRIDGE = 'bridge';
const UDP = 'udp';
/** source → the newest message from it */
const sources = new Map<string, number>();
let newest: { source: string; at: number } | null = null;
let hello: { proto: number; at: number } | null = null;
let state: { proto: number; mode: string; armed: boolean; held: boolean; at: number } | null = null;
let program = 0;
let next: { cam: number; sec: number; at: number } | null = null;
/**
 * The session heard last (in a hello or a cut), and each change of it: when it changed and when the session before it
 * was last heard — the last 8 changes, so a flood of sessions costs O(1) per message [0.52.0 review, agreed with SHOTZ].
 */
let lastSession: { id: string; at: number } | null = null;
const switches: { prevAt: number; at: number }[] = [];

const sourceOf = (src: string): string => (src === 'shotz-bridge' ? BRIDGE : src === SHOTZ_RX_LABEL || src === 'inject' || src === '' ? UDP : src);

function noteSession(id: string, at: number): void {
  if (lastSession && lastSession.id !== id) {
    switches.push({ prevAt: lastSession.at, at });
    if (switches.length > MAX_SESSIONS) switches.shift();
  }
  lastSession = { id, at };
}

function onMessages(msgs: OscInMsg[]): void {
  shotzSettings();                                     // a switch-on resets the state before this batch is recorded
  let seen = -Infinity;
  for (const m of msgs) {
    if (!m.address.startsWith(SHOTZ_PREFIX)) continue;
    const at = m.at;
    const source = sourceOf(m.src);
    sources.set(source, Math.max(sources.get(source) ?? -Infinity, at));
    if (!newest || at >= newest.at) newest = { source, at };
    seen = Math.max(seen, at);
    const a = m.args;
    switch (m.address.slice(SHOTZ_PREFIX.length)) {
      case 'hello': hello = { proto: n(a[2]), at }; if (a[3] != null) noteSession(s(a[3]), at); break;
      case 'state': state = { proto: n(a[0]), mode: s(a[1]), armed: n(a[2]) > 0, held: n(a[3]) > 0, at }; break;
      case 'program': program = n(a[0]) > 0 ? n(a[0]) : 0; break;
      case 'next': next = { cam: n(a[0]), sec: n(a[2]), at }; break;
      case 'cut': if (a[4] != null) noteSession(s(a[4]), at); break;
    }
  }
  if (seen > -Infinity) shotzLineTick(seen);
}

/**
 * Two senders: 3 alternations of the session heard (A → B → A → B) within the last 12 s, counted from when the session
 * before each change was last heard. A feed the SHOTZ BRIDGE hands back (A → B → A) or a restart (A → B) is never
 * flagged — the bridge delivers only the feeder's lines, so no cut counts twice; two senders, each with its hello every
 * 5 s, are flagged within 7.5 s [0.52.0 review, agreed with SHOTZ].
 */
function twoSenders(nowMs: number): boolean {
  let alternations = 0;
  for (const w of switches) if (nowMs - w.prevAt <= SESSION_MS) alternations++;
  return alternations >= 3;
}

// ---------- the receiver ----------

/** the port this plugin opened itself (null: none) */
let opened: number | null = null;
let rxError = '';
let rxRefused = '';

/** A port other parts of StruKture name now: the bridge's list (UNREAL BRIDGE, OSC INCOMING, MCP, NETWORK VIEWER, a moved BACKUP pair), AudioSlice's listen port, every receiver open under another label. */
function portUses(): { port: number; owner: string }[] {
  const out: { port: number; owner: string }[] = [...shotzPortsInUse()];
  const as = usePrefs.getState().audioslice.listenPort;
  out.push({ port: Number(as), owner: `AudioSlice listens on ${as}` });
  for (const r of openOscReceivers()) if (r.label !== SHOTZ_RX_LABEL) out.push({ port: r.port, owner: `${r.label} has it open` });
  return out;
}

/**
 * Who shares the plugin's own receiver on `port` now (null: nobody): only a page receiver can — OSC INCOMING, AudioSlice
 * or one open under another label (openOscReceiver hands them the open port). A TCP port or BACKUP's native heartbeat
 * socket never shares it, so for those the plugin closes its receiver instead of leaving it open [0.52.0 review].
 */
function sharerOf(port: number): string | null {
  const pf = usePrefs.getState();
  if (pf.oscInPort === port) return `OSC INCOMING is set to ${port}`;
  if (Number(pf.audioslice.listenPort) === port) return `AudioSlice listens on ${port}`;
  const r = openOscReceivers().find((x) => x.port === port && x.label !== SHOTZ_RX_LABEL);
  return r ? `${r.label} has it open` : null;
}

/**
 * Why the plugin cannot listen on a UDP port ('' when it can): every port the UNREAL BRIDGE's table refuses (1024–65535,
 * MCP, NETWORK VIEWER, WEB REMOTE, NOTCH BRIDGE, BACKUP, the SHOTZ BRIDGE, nDisplay, Art-Net, DECK SYNC, StageLinQ,
 * AudioSlice's API), SHOTZ's own ports on a shared computer, then the ports `uses` names. Never shared: a port another
 * part has open is opened by none and closed for all (oscIn.ts), and a native socket such as BACKUP's can share a port
 * on Windows.
 */
export function shotzPortProblem(port: number, uses: readonly { port: number; owner: string }[]): string {
  const u = unrealPortProblem(port);
  if (u) return u;
  if (port >= 7420 && port <= 7430) return 'SHOTZ\'s operator server uses 7420 to 7430';
  if (port === 31004) return 'SHOTZ uses 31004 for Panasonic camera notifications';
  if (port === 9110) return 'SHOTZ listens for StruKture\'s TIME stream on 9110';
  return uses.find((x) => x.port === port)?.owner ?? '';
}

// ---------- the status line ----------

export const useShotz = create<{ rev: number }>(() => ({ rev: 0 }));
let lastLine = '';

/** One line for the REALTIME block and Settings › PLUGINS (first match wins; every row below LISTENING is the last 2 s). */
export function shotzStatusLine(nowMs = performance.now()): { text: string; fg: string } {
  const cfg = shotzSettings();
  if (!cfg.on) return { text: 'OFF', fg: HINT };
  const p = cfg.listenPort;
  const fresh = (at: number | undefined | null) => at != null && nowMs - at <= QUIET_MS;
  if (!newest || !fresh(newest.at)) {
    if (rxRefused) return { text: `UDP ${p} cannot be used (${rxRefused}): pick another port`, fg: ERROR };
    if (rxError) return { text: `could not listen on UDP ${p} · ${rxError}: pick another port`, fg: ERROR };
    const bridge = usePrefs.getState().shotzBridge.on ? ' — or let SHOTZ feed it over the SHOTZ BRIDGE' : '';
    return { text: `LISTENING on UDP ${p} · in SHOTZ add StruKture Status Out (this computer, port ${p})${bridge}`, fg: MUTED };
  }
  const st = state && fresh(state.at) ? state : null;
  const proto = Math.max(hello && fresh(hello.at) && Number.isFinite(hello.proto) ? hello.proto : 1, st && Number.isFinite(st.proto) ? st.proto : 1);
  if (proto > 1) return { text: `SHOTZ sends protocol v${proto}: update the SHOTZ plugin`, fg: WARN };
  const via = (source: string) => (source === BRIDGE ? 'SHOTZ BRIDGE' : source === UDP ? `UDP ${p}` : source);
  const other = [...sources].filter(([k, at]) => k !== BRIDGE && fresh(at)).sort((a, b) => b[1] - a[1])[0];
  if (fresh(sources.get(BRIDGE)) && other) return { text: `SHOTZ status arrives over ${via(other[0])} and the SHOTZ BRIDGE: in SHOTZ send to this computer one way only`, fg: WARN };
  if (twoSenders(nowMs)) return { text: 'two SHOTZ senders: each cut counts twice — one StruKture Status Out per computer', fg: WARN };
  const sNow = songNow(nowMs);
  if (sNow !== 'unknown' && song.idUnknown) return { text: 'SHOTZ\'s song id is not in this show: Re-sync in SHOTZ', fg: WARN };
  const songs = useApp.getState().songs;
  const title = song.title || songs.find((x) => x.id === song.id)?.name || song.id;
  if (cfg.sameSongOnly && sNow === 'none') return { text: 'SHOTZ has no song active: camera lanes read 0', fg: WARN };
  if (cfg.sameSongOnly && sNow === 'other' && song.noActive) return { text: 'no song is active here: camera lanes read 0', fg: WARN };
  if (cfg.sameSongOnly && sNow === 'other') return { text: `SHOTZ is on another song (“${title}”): camera lanes read 0`, fg: WARN };
  // the live line
  const mode = st ? st.mode.toUpperCase() : '';
  const head = !st ? '' : st.mode === 'rehearsal' ? 'REHEARSAL (planned)' : !st.armed ? `${mode} · SAFE (planned)` : st.held ? `${mode} · ARMED · HELD` : `${mode} · ARMED`;
  const parts = [`SHOTZ${head ? ` ${head}` : ''} · ${program > 0 ? `CAM ${program}` : 'no camera'}`];
  if (sNow === 'same' || sNow === 'other') parts.push(`“${title}”`);
  else parts.push(sNow === 'none' ? 'no song' : 'no song named');
  if (next && fresh(next.at) && next.cam > 0) parts.push(`next CAM ${next.cam}${next.sec >= 0 ? ` in ${next.sec.toFixed(1)} s` : ''}`);
  const liveCuts = cfg.liveOnly && armedNow(nowMs) !== 'armed';
  if (liveCuts) parts.push('Live cuts only: camera lanes read 0 until SHOTZ sends armed');
  if (rxError) parts.push(`UDP ${p} not open`);
  else if (rxRefused) parts.push(`UDP ${p} refused`);
  parts.push(`via ${via(newest.source)}`);
  return { text: parts.join(' · '), fg: st && st.armed && !st.held && !liveCuts ? OK : WARN };
}

/** Bump useShotz when the status line's text or colour changed (Settings › PLUGINS redraws on it). */
export function shotzLineTick(nowMs = performance.now()): void {
  const l = shotzStatusLine(nowMs);
  const key = `${l.text}|${l.fg}`;
  if (key === lastLine) return;
  lastLine = key;
  useShotz.setState((st) => ({ rev: st.rev + 1 }));
}

const bumpLine = () => { lastLine = ''; shotzLineTick(); };

// ---------- the plugin ----------

export const shotzPlugin: AnalyzerPlugin = {
  id: 'shotz',
  slug: 'shotz',
  name: 'SHOTZ',
  enabled: () => shotzSettings().on,
  lanes: () => shotzLanes(shotzSettings()),
  readValue: readShotzValue,
  status: () => shotzStatusLine(),
  // SHOTZ reports another program's state, not what the song sounds like: never an AS CAPTURE take [0.51.0]
  capture: false,
  // Keep routes running while paused, off by default: SHOTZ's 2 Hz refresh never streams every route of a paused show
  get drivesStreaming() { return shotzSettings().keepStreaming; },
};

// registered at load, switched off: the SHOTZ BRIDGE asks "is there a SHOTZ plugin" and "is it on" (shotzBridgeFeed.ts)
registerAnalyzer(shotzPlugin);

let feedUnsub: (() => void) | null = null;
const ensureListener = () => { if (!feedUnsub) feedUnsub = onOscIn(onMessages); };

function resetState(): void {
  song = NO_SONG;
  armed = { s: 'unknown', at: null };
  cutSeqs.clear();
  answers = new WeakMap();
  sources.clear();
  lastSession = null;
  switches.length = 0;
  newest = null; hello = null; state = null; program = 0; next = null;
}

// ---------- lifecycle ----------

let settled: { on: boolean; port: number; problem: string; error: string; lanes: string } | null = null;
let running: Promise<void> | null = null;
let again = false;
let lineTimer: ReturnType<typeof setInterval> | null = null;

function setLineTimer(on: boolean): void {
  if (on && !lineTimer) lineTimer = setInterval(() => { checkShotzReceiver(); shotzLineTick(); }, 1000);
  if (!on && lineTimer) { clearInterval(lineTimer); lineTimer = null; }
}

/**
 * The plugin's port was closed under it — a part that shared it closed it for everyone (OSC INCOMING moving off a port
 * the plugin had just taken back): forget it and open it again. Run every second while the plugin is on [0.52.0 review].
 */
export function checkShotzReceiver(): void {
  if (opened != null && !oscReceiverOpen(opened)) { opened = null; void syncShotz(); }
}

async function syncOnce(): Promise<void> {
  const cfg = shotzSettings();
  const port = Number(cfg.listenPort);
  ensureListener();
  const problem = cfg.on ? shotzPortProblem(port, portUses()) : '';
  let leftFor = -1;
  // close the port this plugin opened when it is off, moved or refused now — unless a part that shares it names it now
  if (opened != null && (!cfg.on || opened !== port || problem)) {
    const was = opened;
    opened = null;
    const owner = sharerOf(was);
    if (owner) {
      leftFor = was;
      log('warn', 'shotz', `SHOTZ plugin — UDP ${was} is now used elsewhere (${owner}): left open for it — pick another port in Settings › PLUGINS`);
    } else await closeOscReceiver(was);
  }
  let error = '';
  if (cfg.on && !problem && opened !== port) {
    const r = await openOscReceiver(port, SHOTZ_RX_LABEL);
    if (r.ok) opened = port;
    else error = r.error || `could not open UDP ${port}`;
  }
  rxRefused = problem;
  rxError = error;
  const lanes = cfg.on ? `${cfg.maxCameras}|${cfg.previewLanes}` : '';
  const now = { on: cfg.on, port, problem, error, lanes };
  if (!settled || settled.on !== now.on || settled.port !== now.port || settled.problem !== now.problem || settled.error !== now.error) {
    if (cfg.on && problem) { if (leftFor !== port) log('warn', 'shotz', `SHOTZ plugin — UDP ${port} cannot be used (${problem}) — pick another port in Settings › PLUGINS`); }
    else if (cfg.on && error) log('error', 'shotz', `SHOTZ plugin — could not listen on UDP ${port} · ${error} — pick another port in Settings › PLUGINS`);
    else if (cfg.on) log('info', 'shotz', `SHOTZ plugin — listening on UDP ${port} · ${shotzLanes(cfg).length} lanes`);
    else if (settled?.on) log('info', 'shotz', 'SHOTZ plugin — lanes off');
  }
  const lanesChanged = !settled || settled.lanes !== lanes;
  settled = now;
  setLineTimer(cfg.on);
  if (lanesChanged) bumpAnalyzers();
  bumpLine();
}

/**
 * Apply the settings: open, move or close the receiver. One run at a time: a call made meanwhile marks "again", and the
 * running call runs once more with the latest settings when it is done (so a port typed 9121, 9122, 9123 in a row opens
 * 9123 only); every caller gets that run's promise.
 */
export function syncShotz(): Promise<void> {
  if (running) { again = true; return running; }
  running = (async () => {
    try {
      do { again = false; await syncOnce(); } while (again);
    } finally {
      running = null;
    }
  })();
  return running;
}

/**
 * App boot: follow the prefs — the plugin's, and every port the refusal reads (OSC INCOMING, AudioSlice, the UNREAL
 * BRIDGE, MCP, NETWORK VIEWER) — and BACKUP's pair as it is set, so a refusal works both ways [0.52.0 review].
 */
export function bootShotz(): () => void {
  const pick = (st: ReturnType<typeof usePrefs.getState>) => [st.shotz, st.oscInPort, st.audioslice.listenPort, st.unrealBridge.port, st.mcpPort, st.oscViewerPort];
  let last = pick(usePrefs.getState());
  const unsub = usePrefs.subscribe((st) => {
    const k = pick(st);
    if (k.some((v, i) => v !== last[i])) { last = k; void syncShotz(); }
  });
  const pair = (b: ReturnType<typeof useBackup.getState>['status']) => (b ? `${b.enabled}|${b.tcpPort}|${b.udpPort}` : '');
  const unsubBackup = useBackup.subscribe((s, p) => { if (pair(s.status) !== pair(p.status)) void syncShotz(); });
  void syncShotz();
  return () => { unsub(); unsubBackup(); setLineTimer(false); };
}

/** Tests: register the plugin and its listener again (resetAnalyzers / resetOscIn drop them), stop the timer, forget every state. */
export function resetShotzForTests(): void {
  setLineTimer(false);
  resetState();
  feedUnsub = null;
  // production's order: the analyzer feed subscribes at load (registerAnalyzer), the status listener at the first sync
  registerAnalyzer(shotzPlugin);
  ensureListener();
  opened = null; rxError = ''; rxRefused = ''; settled = null; running = null; again = false; lastLine = '';
  cachedRaw = Symbol('none'); cached = readShotzSettings(undefined); lanesFor = null;
}

/** Tests: how many session changes the two-senders memory holds. */
export function shotzSessionsForTests(): number {
  return switches.length;
}
