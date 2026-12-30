/**
 * A plugin bridge's native glue and its one status poller [0.41.0]. Every call into its server
 * (cpp/juce_app/src/UnrealBridgeServer.*) goes through here, gated with hasNativeFunction, and nothing else polls its
 * status: every 500 ms while the bridge runs (or its switch is on), every 250 ms while a request waits.
 *
 * Made once for each bridge [0.72.0] — unrealLink.ts for UNREAL BRIDGE, blenderLink.ts for BLENDER BRIDGE — each with
 * its own status, poll, clock and offers. The network's LOG lines are the native host's (its event ring): each one is
 * logged here once, under the bridge's word. Events that fell out of the ring while the window was hidden are counted by
 * the host and said in one warning. The pushes of the transport, the lanes and the moods are engine/bridgeFeed.ts's; the
 * panel's actions are engine/bridgeStore.ts's.
 */
import { create } from 'zustand';
import { hasNativeFunction, invoke } from '@/bridge/juce';
import { basename } from '@/persist/fs';
import { setBlenderBridgePrefs, setUnrealBridgePrefs, usePrefs } from '@/persist/prefs';
import { log, logPoll, type LogLevel } from '@/log/log';
import { useApp, type Song } from '@/store/app';
import { useProject } from './projectStore';
import { E, onActiveSong } from './state';
import { songChannel } from './channel';
import { bridgeAvailable, olderHost, type BridgeOp, type BridgeProduct } from './bridgeProduct';
import type { BridgeFeed } from './bridgeFeed';
import { UNREAL_STATUS_POLL_BUSY_MS, UNREAL_STATUS_POLL_MS, type UnrealBridgePrefs, type UnrealClockDrift } from './unrealBridge';
import type {
  UnrealBridgeStatus, UnrealInterface, UnrealOffer, UnrealRequestResult, UnrealRequestState, UnrealRequestType,
  UnrealStartOptions, UnrealTake, UnrealTakeKind, UnrealOrigin,
} from './unrealProtocol';

export interface BridgeLinkState {
  /** the host's last status (null before the first answer) */
  status: UnrealBridgeStatus | null;
  /** this computer's adapters (the host's Interfaces), loopback left out */
  interfaces: UnrealInterface[];
  /** the last native call that failed, in words */
  error: string;
  rev: number;
}

/** the CLOCK cell judges the offset over this long */
export const BRIDGE_DRIFT_WINDOW_MS = 60000;

/** Settings › <BRIDGE>'s saved prefs, and how they are saved. */
export const bridgePrefs = (P: BridgeProduct): UnrealBridgePrefs => usePrefs.getState()[P.key === 'unreal' ? 'unrealBridge' : 'blenderBridge'];
export const saveBridgePrefs = (P: BridgeProduct, patch: Partial<UnrealBridgePrefs>): void => (P.key === 'unreal' ? setUnrealBridgePrefs(patch) : setBlenderBridgePrefs(patch));

export type BridgeLink = ReturnType<typeof makeBridgeLink>;

/** `loadFeed`: the bridge's pusher, loaded when it first listens. */
export function makeBridgeLink(P: BridgeProduct, loadFeed: () => Promise<Pick<BridgeFeed, 'startFeed'>>) {
  const fn = (op: BridgeOp): string => P.native + op;
  const prefs = (): UnrealBridgePrefs => bridgePrefs(P);
  const savePrefs = (patch: Partial<UnrealBridgePrefs>): void => saveBridgePrefs(P, patch);

  const use = create<BridgeLinkState>(() => ({ status: null, interfaces: [], error: '', rev: 0 }));
  const setLink = (patch: Partial<BridgeLinkState>) => use.setState((s) => ({ ...patch, rev: s.rev + 1 }));

  /** Throws why this page cannot call `name` (a browser, an older host). */
  function gate(op: BridgeOp): void {
    const a = bridgeAvailable(P);
    if (!a.ok) throw new Error(a.reason);
    if (!hasNativeFunction(P.native + op)) throw new Error(olderHost(P));
  }
  const can = (op: BridgeOp): boolean => bridgeAvailable(P).ok && hasNativeFunction(P.native + op);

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
    if (!bridgeAvailable(P).ok) return false;
    return !!use.getState().status?.running || prefs().on || waiters > 0;
  }
  function busy(): boolean {
    return waiters > 0 || !!use.getState().status?.requests?.some((r) => r.state === 'sent' || r.state === 'progress');
  }

  /** Keep polling while the bridge runs, its switch is on or a request waits (idempotent). */
  function schedulePoll(): void {
    if (timer || !wanted()) return;
    timer = setTimeout(() => {
      timer = null;
      void refreshStatus().finally(schedulePoll);
    }, busy() ? UNREAL_STATUS_POLL_BUSY_MS : UNREAL_STATUS_POLL_MS);
  }

  /** Ask the host for its status now (events since the last one logged). */
  function refreshStatus(): Promise<UnrealBridgeStatus | null> {
    if (!can('Status')) return Promise.resolve(use.getState().status);
    if (inFlight) return inFlight;
    inFlight = invoke<UnrealBridgeStatus>(fn('Status'), [lastEventSeq])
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
      if (folding && level === 'error') logPoll(level, P.key, `${P.key}-start|${text}`, text);
      else log(level, P.key, text);
      lastEventSeq = Number(e.seq);
    }
    const dropped = Number(st.eventsDropped) || 0;
    if (dropped > lastDropped) log('warn', P.key, `${dropped - lastDropped} ${P.bridge} events happened while the window was hidden and were not kept — the panel shows the state now`);
    lastDropped = dropped;
    if (st.running && startedSession && st.session === startedSession && st.interface && st.interface !== startedIface && /^\d+\.\d+\.\d+\.\d+$/.test(st.interface) && st.interface !== '127.0.0.1') {
      startedIface = st.interface;
      const pf = prefs();
      if (pf.iface !== 'all' && pf.iface !== '127.0.0.1') savePrefs({ iface: st.interface, ifaceName: st.interfaceName || pf.ifaceName });
    }
    if (!st.running && stopFeed) { const s = stopFeed; stopFeed = null; s(); }
    noteClock(st);
    setLink({ status: st, error: '' });
    // the bridge listens (a page reloaded under a running host, too): the feed runs while it does
    if (st.running && !stopFeed) void startFeed();
  }

  // ---------- the clock's drift ----------

  /** the connection the offsets below are of (the session and the host's connection number: a new pairing starts over) */
  let clockOf = '';
  let offsets: { at: number; offsetMs: number }[] = [];

  /** Each status's clock offset of the program that drives the panel, the last minute of them [0.41.0]. */
  function noteClock(st: UnrealBridgeStatus): void {
    const p = st.primary;
    const c = p?.clock;
    if (!p || !c || !(c.samples > 0) || !Number.isFinite(c.offsetMs)) return;
    const key = `${st.session}|${p.id}`;
    if (key !== clockOf) { clockOf = key; offsets = []; }
    const at = Date.now();
    offsets.push({ at, offsetMs: c.offsetMs });
    while (offsets.length > 1 && at - offsets[0].at > BRIDGE_DRIFT_WINDOW_MS) offsets.shift();
  }

  /** How far that offset moved over the last minute (max − min) and over how long it was seen; null before two readings. */
  function clockDrift(): UnrealClockDrift | null {
    const p = use.getState().status?.primary;
    if (offsets.length < 2 || !p || clockOf !== `${use.getState().status?.session}|${p.id}`) return null;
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
    feedStarting = loadFeed().then((m) => {
      if (!stopFeed && use.getState().status?.running) stopFeed = m.startFeed();
    }).catch((e: Error) => { log('warn', P.key, `${P.bridge} — the lanes feed did not start (${e.message})`); })
      .finally(() => { feedStarting = null; });
    return feedStarting;
  }

  let songWatch = false;
  /** Offers follow the active song (installed once). */
  function watchSongs(): void {
    if (songWatch) return;
    songWatch = true;
    onActiveSong(() => { setTimeout(() => { void offerAudio(); }, 0); });
  }

  /**
   * Start (or reconfigure) the bridge with the prefs: the network, its name, the port, the beacon and routed computers.
   * `live` carries TEST LIVE through a restart (cause `bridge`); at boot it is off (cause `startup`).
   */
  async function startBridge(opts: { live?: boolean } = {}): Promise<UnrealBridgeStatus | null> {
    gate('Start');
    const pf = prefs();
    const cfg: UnrealStartOptions & { cause: string } = {
      port: pf.port, interface: pf.iface, interfaceName: pf.ifaceName, beacon: pf.beacon, allowRouted: pf.allowRouted,
      project: projectLabel(), live: opts.live === true, cause: opts.live === true ? 'bridge' : 'startup',
    };
    const st = await invoke<UnrealBridgeStatus>(fn('Start'), [cfg]);
    // the address asked for, not the one answered: when the host found the adapter by its name at another address (DHCP,
    // APIPA after a reboot), applyStatus writes that address back to the prefs — else a later Beacon or Allow routed
    // toggle would ask for the old address and restart the bridge, dropping every program
    if (st?.running) { startedSession = st.session; startedIface = cfg.interface; }
    applyStatus(st, { starting: true });
    watchSongs();
    schedulePoll();
    if (st?.running) { await startFeed(); void offerAudio(); }
    return st ?? null;
  }

  /** Stop the bridge: the program is told and let go (the host's event says how many). */
  async function stopBridge(): Promise<void> {
    if (stopFeed) { const s = stopFeed; stopFeed = null; s(); }
    if (!can('Stop')) return;
    const st = await invoke<UnrealBridgeStatus>(fn('Stop'), []);
    startedSession = '';
    applyStatus(st);
  }

  async function refreshInterfaces(): Promise<UnrealInterface[]> {
    gate('Interfaces');
    const raw = await invoke<UnrealInterface[]>(fn('Interfaces'), []);
    const interfaces = Array.isArray(raw) ? raw.filter((n) => n && typeof n.address === 'string') : [];
    setLink({ interfaces });
    return interfaces;
  }

  async function setLiveNative(on: boolean, cause: 'operator' | 'startup' | 'bridge'): Promise<void> {
    gate('SetLive');
    await invoke(fn('SetLive'), [on, cause]);
    void refreshStatus();
  }

  async function setInfo(project: string): Promise<void> {
    if (!can('SetInfo')) return;
    await invoke(fn('SetInfo'), [{ project: project || 'Untitled show' }]).catch(() => undefined);
  }

  let offers: UnrealOffer[] = [];
  const offerable = (s: Song | undefined): s is Song => !!s && !s.missing && !!s.source && !!s.fingerprint?.sha256 && songChannel(s) === 'stereo';
  const offerOf = (s: Song): UnrealOffer => ({ song: s.id, path: s.source, sha256: s.fingerprint!.sha256, size: s.fingerprint!.size, name: basename(s.source) });

  /**
   * The songs whose audio the program that drives the panel may ask for: the active song when its file is there, it has a
   * fingerprint and it plays stereo (a song with timecode on one side is never offered), then the 7 offered before it.
   */
  async function offerAudio(): Promise<void> {
    if (!can('OfferAudio')) return;
    const songs = useApp.getState().songs;
    const active = E.songId ? songs.find((x) => x.id === E.songId) : undefined;
    const kept = offers.map((o) => songs.find((x) => x.id === o.song)).filter((s): s is Song => offerable(s) && s.id !== active?.id).map(offerOf);
    offers = (offerable(active) ? [offerOf(active), ...kept] : kept).slice(0, 8);
    await invoke(fn('OfferAudio'), [offers]).catch(() => undefined);
  }

  /** What was offered last (tests, the MCP status). */
  const currentOffers = (): readonly UnrealOffer[] => offers;

  // ---------- requests ----------

  /** Ask the program that drives the panel (ids are the host's). Throws when there is none, or a bake runs. */
  async function request(type: UnrealRequestType, body: Record<string, unknown>): Promise<{ id: string }> {
    gate('Request');
    const r = await invoke<UnrealRequestResult>(fn('Request'), [type, body]);
    if (!r || !r.ok) {
      const code = (r as { code?: string } | undefined)?.code;
      if (code === P.noneCode) throw new Error(`No ${P.app} drives the panel — connect StruKture Link first.`);
      if (code === 'busy') throw new Error(`the ${P.bridge} is baking already`);
      throw new Error((r as { error?: string } | undefined)?.error || `the ${P.bridge} could not send ${type}`);
    }
    schedulePoll();
    void refreshStatus();
    return { id: r.id };
  }

  const settled = (r: UnrealRequestState | undefined) => !!r && (r.state === 'done' || r.state === 'failed');

  /** Resolves once the request is done or failed (as the host's status says), or failed with code `timeout` after timeoutMs. */
  function waitRequest(id: string, timeoutMs: number): Promise<UnrealRequestState> {
    const find = () => use.getState().status?.requests?.find((r) => r.id === id);
    const now = find();
    if (settled(now)) return Promise.resolve(now!);
    waiters++;
    schedulePoll();
    return new Promise((resolve) => {
      let done = false;
      const finish = (r: UnrealRequestState) => { if (done) return; done = true; waiters = Math.max(0, waiters - 1); unsub(); clearTimeout(t); resolve(r); };
      const unsub = use.subscribe(() => { const r = find(); if (settled(r)) finish(r!); });
      const t = setTimeout(() => finish({ ...(find() ?? { id, type: 'inspectRequest', progress: 0, stage: '', agoSec: 0, rev: 0 }), state: 'failed', code: 'timeout', error: 'no answer in time' } as UnrealRequestState), timeoutMs);
    });
  }

  /** A stored answer of the program's (`latest` or by id) with who sent it: inline, or read from the host's file route. */
  async function takeWithMeta<T>(kind: UnrealTakeKind, id: string): Promise<{ data: T; id: string; origin: UnrealOrigin; fake: boolean }> {
    gate('Take');
    const t = await invoke<UnrealTake<T> & { origin?: string; fake?: boolean }>(fn('Take'), [kind, id]);
    if (!t || !t.ok) throw new Error((t as { error?: string } | undefined)?.error || `nothing to take (${kind})`);
    const meta = { id: String(t.id ?? id), origin: (t.origin === P.key ? P.key : 'request') as UnrealOrigin, fake: t.fake === true };
    if ('data' in t) return { data: t.data, ...meta };
    const res = await fetch(t.url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`could not read ${P.app}'s ${kind} (${res.status})`);
    return { data: (await res.json()) as T, ...meta };
  }

  async function take<T>(kind: UnrealTakeKind, id: string): Promise<T> {
    return (await takeWithMeta<T>(kind, id)).data;
  }

  // ---------- the token ----------

  async function newToken(): Promise<void> {
    gate('NewToken');
    applyStatus(await invoke<UnrealBridgeStatus>(fn('NewToken'), []));
  }

  async function setToken(text: string): Promise<{ ok: boolean; error?: string }> {
    gate('SetToken');
    const r = await invoke<UnrealBridgeStatus | { ok: false; error: string }>(fn('SetToken'), [text]);
    if (r && (r as { ok?: boolean }).ok === false) return { ok: false, error: (r as { error?: string }).error || 'not a bridge token' };
    applyStatus(r as UnrealBridgeStatus);
    return { ok: true };
  }

  /** Lift every lockout (the operator copied, showed, made or set the token). */
  async function clearLockouts(): Promise<void> {
    if (!can('ClearLockouts')) return;
    await invoke(fn('ClearLockouts'), []).catch(() => undefined);
  }

  // ---------- tests ----------

  /** Forget the poll, the events logged, the offers and the status (tests). */
  function resetForTest(): void {
    if (timer) clearTimeout(timer);
    timer = null; inFlight = null; waiters = 0; lastEventSeq = 0; lastDropped = 0; startedSession = ''; startedIface = ''; offers = []; feedStarting = null; clockOf = ''; offsets = [];
    if (stopFeed) { const s = stopFeed; stopFeed = null; s(); }
    use.setState({ status: null, interfaces: [], error: '', rev: 0 });
  }

  return {
    use, schedulePoll, refreshStatus, clockDrift, startBridge, stopBridge, refreshInterfaces, setLiveNative, setInfo, offerAudio, currentOffers,
    request, waitRequest, takeWithMeta, take, newToken, setToken, clearLockouts, resetForTest,
  };
}
