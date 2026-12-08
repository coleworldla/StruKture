/**
 * UNREAL BRIDGE [0.41.0] — the native glue and the one status poller. Every call into UnrealBridgeServer
 * (cpp/juce_app/src/UnrealBridgeServer.*) goes through here, gated with hasNativeFunction, and nothing else polls
 * `unrealBridgeStatus`: every 500 ms while the bridge runs (or its switch is on), every 250 ms while a request waits.
 *
 * The network's LOG lines are the native host's (its event ring): each one is logged here once, under `unreal`. Events
 * that fell out of the ring while the window was hidden are counted by the host and said in one warning. The pushes of
 * the transport, the lanes and the moods are engine/unrealFeed.ts's; the panel's actions are engine/unrealStore.ts's.
 */
import { create } from 'zustand';
import { hasNativeFunction, invoke } from '@/bridge/juce';
import { basename } from '@/persist/fs';
import { setUnrealBridgePrefs, usePrefs } from '@/persist/prefs';
import { log, logPoll, type LogLevel } from '@/log/log';
import { useApp, type Song } from '@/store/app';
import { useProject } from './projectStore';
import { E, onActiveSong } from './state';
import { songChannel } from './channel';
import { UNREAL_STATUS_POLL_BUSY_MS, UNREAL_STATUS_POLL_MS, type UnrealClockDrift } from './unrealBridge';
import {
  unrealBridgeAvailable,
  type UnrealBridgeStatus, type UnrealInterface, type UnrealNativeFunction, type UnrealOffer, type UnrealRequestResult, type UnrealRequestState, type UnrealRequestType,
  type UnrealStartOptions, type UnrealTake, type UnrealTakeKind, type UnrealOrigin,
} from './unrealProtocol';

export interface UnrealLinkState {
  /** the host's last status (null before the first answer) */
  status: UnrealBridgeStatus | null;
  /** this computer's adapters (unrealBridgeInterfaces), loopback left out */
  interfaces: UnrealInterface[];
  /** the last native call that failed, in words */
  error: string;
  rev: number;
}

export const useUnrealLink = create<UnrealLinkState>(() => ({ status: null, interfaces: [], error: '', rev: 0 }));
const setLink = (patch: Partial<UnrealLinkState>) => useUnrealLink.setState((s) => ({ ...patch, rev: s.rev + 1 }));

const OLDER_HOST = 'This StruKture host has no UNREAL BRIDGE — it is an older build; update StruKture.';

/** Throws why this page cannot call `name` (a browser, an older host). */
function gate(name: UnrealNativeFunction): void {
  const a = unrealBridgeAvailable();
  if (!a.ok) throw new Error(a.reason);
  if (!hasNativeFunction(name)) throw new Error(OLDER_HOST);
}
const can = (name: UnrealNativeFunction): boolean => unrealBridgeAvailable().ok && hasNativeFunction(name);

// ---------- the poll ----------

let timer: ReturnType<typeof setTimeout> | null = null;
let inFlight: Promise<UnrealBridgeStatus | null> | null = null;
let waiters = 0;
let lastEventSeq = 0;
let lastDropped = 0;
/** the session and the adapter address the last start answered with: a later status of that session on another address is the DHCP follow */
let startedSession = '';
let startedIface = '';
let stopFeed: (() => void) | null = null;

const LEVELS: Record<string, LogLevel> = { info: 'info', warn: 'warn', error: 'error' };

function wanted(): boolean {
  if (!unrealBridgeAvailable().ok) return false;
  return !!useUnrealLink.getState().status?.running || usePrefs.getState().unrealBridge.on || waiters > 0;
}
function busy(): boolean {
  return waiters > 0 || !!useUnrealLink.getState().status?.requests?.some((r) => r.state === 'sent' || r.state === 'progress');
}

/** Keep polling while the bridge runs, its switch is on or a request waits (idempotent). */
export function scheduleUnrealPoll(): void {
  if (timer || !wanted()) return;
  timer = setTimeout(() => {
    timer = null;
    void refreshUnrealStatus().finally(scheduleUnrealPoll);
  }, busy() ? UNREAL_STATUS_POLL_BUSY_MS : UNREAL_STATUS_POLL_MS);
}

/** Ask the host for its status now (events since the last one logged). */
export function refreshUnrealStatus(): Promise<UnrealBridgeStatus | null> {
  if (!can('unrealBridgeStatus')) return Promise.resolve(useUnrealLink.getState().status);
  if (inFlight) return inFlight;
  inFlight = invoke<UnrealBridgeStatus>('unrealBridgeStatus', [lastEventSeq])
    .then((st) => { applyStatus(st); return st ?? null; })
    .catch((e: Error) => { setLink({ error: e.message }); return null; })
    .finally(() => { inFlight = null; });
  return inFlight;
}

/**
 * One status from the host: its new events into the LOG (each once), a loss of events said once, the adapter's new
 * address written back to the prefs (quietly: the host's event says it), the feed stopped once the bridge stopped.
 * `starting`: the answer of a start that failed — its error lines are one LOG line each, updated with ×N while the same
 * failure comes back (the store tries a start that can clear by itself again every 5 s; the LOG keeps every try visible).
 */
function applyStatus(st: UnrealBridgeStatus | null | undefined, opts: { starting?: boolean } = {}): void {
  if (!st || typeof st !== 'object' || Array.isArray(st)) return;
  const seq = Number(st.eventSeq) || 0;
  // the host's ring started again (StruKture restarted under this page): its events are new to the LOG
  if (seq < lastEventSeq) lastEventSeq = 0;
  const folding = !!opts.starting && !st.running;
  for (const e of Array.isArray(st.events) ? st.events : []) {
    if (!(Number(e?.seq) > lastEventSeq)) continue;
    const level = LEVELS[e.level] ?? 'info';
    const text = String(e.text ?? '');
    if (folding && level === 'error') logPoll(level, 'unreal', `unreal-start|${text}`, text);
    else log(level, 'unreal', text);
    lastEventSeq = Number(e.seq);
  }
  const dropped = Number(st.eventsDropped) || 0;
  if (dropped > lastDropped) log('warn', 'unreal', `${dropped - lastDropped} UNREAL BRIDGE events happened while the window was hidden and were not kept — the panel shows the state now`);
  lastDropped = dropped;
  if (st.running && startedSession && st.session === startedSession && st.interface && st.interface !== startedIface && /^\d+\.\d+\.\d+\.\d+$/.test(st.interface) && st.interface !== '127.0.0.1') {
    startedIface = st.interface;
    const pf = usePrefs.getState().unrealBridge;
    if (pf.iface !== 'all' && pf.iface !== '127.0.0.1') setUnrealBridgePrefs({ iface: st.interface, ifaceName: st.interfaceName || pf.ifaceName });
  }
  if (!st.running && stopFeed) { const s = stopFeed; stopFeed = null; s(); }
  noteClock(st);
  setLink({ status: st, error: '' });
  // the bridge listens (a page reloaded under a running host, too): the feed runs while it does
  if (st.running && !stopFeed) void startFeed();
}

// ---------- the clock's drift ----------

/** the CLOCK cell judges the offset over this long */
export const UNREAL_DRIFT_WINDOW_MS = 60000;
/** the connection the offsets below are of (the session and the host's connection number: a new pairing starts over) */
let clockOf = '';
let offsets: { at: number; offsetMs: number }[] = [];

/** Each status's clock offset of the Unreal that drives the panel, the last minute of them [0.41.0]. */
function noteClock(st: UnrealBridgeStatus): void {
  const p = st.primary;
  const c = p?.clock;
  if (!p || !c || !(c.samples > 0) || !Number.isFinite(c.offsetMs)) return;
  const key = `${st.session}|${p.id}`;
  if (key !== clockOf) { clockOf = key; offsets = []; }
  const at = Date.now();
  offsets.push({ at, offsetMs: c.offsetMs });
  while (offsets.length > 1 && at - offsets[0].at > UNREAL_DRIFT_WINDOW_MS) offsets.shift();
}

/** How far that offset moved over the last minute (max − min) and over how long it was seen; null before two readings. */
export function unrealClockDrift(): UnrealClockDrift | null {
  const p = useUnrealLink.getState().status?.primary;
  if (offsets.length < 2 || !p || clockOf !== `${useUnrealLink.getState().status?.session}|${p.id}`) return null;
  let lo = Infinity, hi = -Infinity;
  for (const o of offsets) { lo = Math.min(lo, o.offsetMs); hi = Math.max(hi, o.offsetMs); }
  return { ms: hi - lo, overSec: (offsets[offsets.length - 1].at - offsets[0].at) / 1000 };
}

// ---------- start, stop, settings ----------

function projectLabel(): string {
  return useProject.getState().name || 'Untitled show';
}

let feedStarting: Promise<void> | null = null;
function startFeed(): Promise<void> {
  if (stopFeed) return Promise.resolve();
  if (feedStarting) return feedStarting;
  feedStarting = import('./unrealFeed').then((m) => {
    if (!stopFeed && useUnrealLink.getState().status?.running) stopFeed = m.startUnrealFeed();
  }).catch((e: Error) => { log('warn', 'unreal', `UNREAL BRIDGE — the lanes feed did not start (${e.message})`); })
    .finally(() => { feedStarting = null; });
  return feedStarting;
}

let songWatch = false;
/** Offers follow the active song (installed once). */
function watchSongs(): void {
  if (songWatch) return;
  songWatch = true;
  onActiveSong(() => { setTimeout(() => { void offerUnrealAudio(); }, 0); });
}

/**
 * Start (or reconfigure) the bridge with the prefs: the network, its name, the port, the beacon and routed computers.
 * `live` carries TEST LIVE through a restart (cause `bridge`); at boot it is off (cause `startup`).
 */
export async function startUnrealBridge(opts: { live?: boolean } = {}): Promise<UnrealBridgeStatus | null> {
  gate('unrealBridgeStart');
  const pf = usePrefs.getState().unrealBridge;
  const cfg: UnrealStartOptions & { cause: string } = {
    port: pf.port, interface: pf.iface, interfaceName: pf.ifaceName, beacon: pf.beacon, allowRouted: pf.allowRouted,
    project: projectLabel(), live: opts.live === true, cause: opts.live === true ? 'bridge' : 'startup',
  };
  const st = await invoke<UnrealBridgeStatus>('unrealBridgeStart', [cfg]);
  // the address asked for, not the one answered: when the host found the adapter by its name at another address (DHCP,
  // APIPA after a reboot), applyStatus writes that address back to the prefs — else a later Beacon or Allow routed
  // toggle would ask for the old address and restart the bridge, dropping every Unreal
  if (st?.running) { startedSession = st.session; startedIface = cfg.interface; }
  applyStatus(st, { starting: true });
  watchSongs();
  scheduleUnrealPoll();
  if (st?.running) { await startFeed(); void offerUnrealAudio(); }
  return st ?? null;
}

/** Stop the bridge: Unreal is told and let go (the host's event says how many). */
export async function stopUnrealBridge(): Promise<void> {
  if (stopFeed) { const s = stopFeed; stopFeed = null; s(); }
  if (!can('unrealBridgeStop')) return;
  const st = await invoke<UnrealBridgeStatus>('unrealBridgeStop', []);
  startedSession = '';
  applyStatus(st);
}

export async function refreshUnrealInterfaces(): Promise<UnrealInterface[]> {
  gate('unrealBridgeInterfaces');
  const raw = await invoke<UnrealInterface[]>('unrealBridgeInterfaces', []);
  const interfaces = Array.isArray(raw) ? raw.filter((n) => n && typeof n.address === 'string') : [];
  setLink({ interfaces });
  return interfaces;
}

export async function setUnrealLiveNative(on: boolean, cause: 'operator' | 'startup' | 'bridge'): Promise<void> {
  gate('unrealBridgeSetLive');
  await invoke('unrealBridgeSetLive', [on, cause]);
  void refreshUnrealStatus();
}

export async function setUnrealInfo(project: string): Promise<void> {
  if (!can('unrealBridgeSetInfo')) return;
  await invoke('unrealBridgeSetInfo', [{ project: project || 'Untitled show' }]).catch(() => undefined);
}

let offers: UnrealOffer[] = [];
const offerable = (s: Song | undefined): s is Song => !!s && !s.missing && !!s.source && !!s.fingerprint?.sha256 && songChannel(s) === 'stereo';
const offerOf = (s: Song): UnrealOffer => ({ song: s.id, path: s.source, sha256: s.fingerprint!.sha256, size: s.fingerprint!.size, name: basename(s.source) });

/**
 * The songs whose audio the Unreal that drives the panel may ask for: the active song when its file is there, it has a
 * fingerprint and it plays stereo (a song with timecode on one side is never offered), then the 7 offered before it.
 */
export async function offerUnrealAudio(): Promise<void> {
  if (!can('unrealBridgeOfferAudio')) return;
  const songs = useApp.getState().songs;
  const active = E.songId ? songs.find((x) => x.id === E.songId) : undefined;
  const kept = offers.map((o) => songs.find((x) => x.id === o.song)).filter((s): s is Song => offerable(s) && s.id !== active?.id).map(offerOf);
  offers = (offerable(active) ? [offerOf(active), ...kept] : kept).slice(0, 8);
  await invoke('unrealBridgeOfferAudio', [offers]).catch(() => undefined);
}

/** What was offered last (tests, the MCP status). */
export const unrealOffers = (): readonly UnrealOffer[] => offers;

// ---------- requests ----------

/** Ask the Unreal that drives the panel (ids are the host's). Throws when there is none, or a bake runs. */
export async function unrealRequest(type: UnrealRequestType, body: Record<string, unknown>): Promise<{ id: string }> {
  gate('unrealBridgeRequest');
  const r = await invoke<UnrealRequestResult>('unrealBridgeRequest', [type, body]);
  if (!r || !r.ok) {
    const code = (r as { code?: string } | undefined)?.code;
    if (code === 'no-unreal') throw new Error('No Unreal drives the panel — connect StruKture Link first.');
    if (code === 'busy') throw new Error('the UNREAL BRIDGE is baking already');
    throw new Error((r as { error?: string } | undefined)?.error || `the UNREAL BRIDGE could not send ${type}`);
  }
  scheduleUnrealPoll();
  void refreshUnrealStatus();
  return { id: r.id };
}

const settled = (r: UnrealRequestState | undefined) => !!r && (r.state === 'done' || r.state === 'failed');

/** Resolves once the request is done or failed (as the host's status says), or failed with code `timeout` after timeoutMs. */
export function waitUnrealRequest(id: string, timeoutMs: number): Promise<UnrealRequestState> {
  const find = () => useUnrealLink.getState().status?.requests?.find((r) => r.id === id);
  const now = find();
  if (settled(now)) return Promise.resolve(now!);
  waiters++;
  scheduleUnrealPoll();
  return new Promise((resolve) => {
    let done = false;
    const finish = (r: UnrealRequestState) => { if (done) return; done = true; waiters = Math.max(0, waiters - 1); unsub(); clearTimeout(t); resolve(r); };
    const unsub = useUnrealLink.subscribe(() => { const r = find(); if (settled(r)) finish(r!); });
    const t = setTimeout(() => finish({ ...(find() ?? { id, type: 'inspectRequest', progress: 0, stage: '', agoSec: 0, rev: 0 }), state: 'failed', code: 'timeout', error: 'no answer in time' } as UnrealRequestState), timeoutMs);
  });
}

/** A stored answer of Unreal's (`latest` or by id) with who sent it: inline, or read from the host's file route. */
export async function takeUnrealWithMeta<T>(kind: UnrealTakeKind, id: string): Promise<{ data: T; id: string; origin: UnrealOrigin; fake: boolean }> {
  gate('unrealBridgeTake');
  const t = await invoke<UnrealTake<T> & { origin?: string; fake?: boolean }>('unrealBridgeTake', [kind, id]);
  if (!t || !t.ok) throw new Error((t as { error?: string } | undefined)?.error || `nothing to take (${kind})`);
  const meta = { id: String(t.id ?? id), origin: (t.origin === 'unreal' ? 'unreal' : 'request') as UnrealOrigin, fake: t.fake === true };
  if ('data' in t) return { data: t.data, ...meta };
  const res = await fetch(t.url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`could not read Unreal's ${kind} (${res.status})`);
  return { data: (await res.json()) as T, ...meta };
}

export async function takeUnreal<T>(kind: UnrealTakeKind, id: string): Promise<T> {
  return (await takeUnrealWithMeta<T>(kind, id)).data;
}

// ---------- the token ----------

export async function newUnrealToken(): Promise<void> {
  gate('unrealBridgeNewToken');
  applyStatus(await invoke<UnrealBridgeStatus>('unrealBridgeNewToken', []));
}

export async function setUnrealToken(text: string): Promise<{ ok: boolean; error?: string }> {
  gate('unrealBridgeSetToken');
  const r = await invoke<UnrealBridgeStatus | { ok: false; error: string }>('unrealBridgeSetToken', [text]);
  if (r && (r as { ok?: boolean }).ok === false) return { ok: false, error: (r as { error?: string }).error || 'not a bridge token' };
  applyStatus(r as UnrealBridgeStatus);
  return { ok: true };
}

/** Lift every lockout (the operator copied, showed, made or set the token). */
export async function clearUnrealLockouts(): Promise<void> {
  if (!can('unrealBridgeClearLockouts')) return;
  await invoke('unrealBridgeClearLockouts', []).catch(() => undefined);
}

// ---------- tests ----------

/** Forget the poll, the events logged, the offers and the status (tests). */
export function resetUnrealLinkForTest(): void {
  if (timer) clearTimeout(timer);
  timer = null; inFlight = null; waiters = 0; lastEventSeq = 0; lastDropped = 0; startedSession = ''; startedIface = ''; offers = []; feedStarting = null; clockOf = ''; offsets = [];
  if (stopFeed) { const s = stopFeed; stopFeed = null; s(); }
  useUnrealLink.setState({ status: null, interfaces: [], error: '', rev: 0 });
}
