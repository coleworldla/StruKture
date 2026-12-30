/**
 * SHOTZ BRIDGE [0.51.0] — the native glue and the one status poller. Every call into ShotzBridgeServer
 * (cpp/juce_app/src/ShotzBridgeServer.*) goes through here, gated with hasNativeFunction, and nothing else polls
 * `shotzBridgeStatus`: every 500 ms while the bridge runs or its switch is on.
 *
 * The network's LOG lines are the native host's (its event ring): each one is logged here once, under `shotz`; events that
 * fell out of the ring while the window was hidden are counted by the host and said in one warning. A start that failed
 * for a reason that can clear by itself (the port still held, the adapter not up) is tried again every 5 s while the
 * switch is on — the native side never retries. The pushes are engine/shotzBridgeFeed.ts's, started while the bridge runs.
 */
import { create } from 'zustand';
import { hasNativeFunction, invoke } from '@/bridge/juce';
import { setShotzBridgePrefs, usePrefs } from '@/persist/prefs';
import { log, logOnce, logPoll, type LogLevel } from '@/log/log';
import { useProject } from './projectStore';
import { useBackup } from './backupStore';
import { BACKUP_DEFAULT_TCP_PORT, BACKUP_UDP_OFFSET } from './backupProtocol';
import {
  SHOTZ_RETRY_START_CODES, SHOTZ_START_RETRY_MS, SHOTZ_STATUS_POLL_MS, shotzBridgeAvailable,
  type ShotzBridgeStatus, type ShotzInterface, type ShotzNativeFunction, type ShotzPortUse,
} from './shotzBridgeProtocol';

export interface ShotzLinkState {
  /** the host's last status (null before the first answer) */
  status: ShotzBridgeStatus | null;
  /** this computer's adapters (unrealBridgeInterfaces, which does not need the UNREAL BRIDGE running), loopback left out */
  interfaces: ShotzInterface[];
  /** the last native call that failed, in words */
  error: string;
  rev: number;
}

export const useShotzLink = create<ShotzLinkState>(() => ({ status: null, interfaces: [], error: '', rev: 0 }));
const setLink = (patch: Partial<ShotzLinkState>) => useShotzLink.setState((s) => ({ ...patch, rev: s.rev + 1 }));

const OLDER_HOST = 'This StruKture host has no SHOTZ BRIDGE — it is an older build; update StruKture.';

function gate(name: ShotzNativeFunction | 'unrealBridgeInterfaces'): void {
  const a = shotzBridgeAvailable();
  if (!a.ok) throw new Error(a.reason);
  if (!hasNativeFunction(name)) throw new Error(OLDER_HOST);
}
const can = (name: ShotzNativeFunction): boolean => shotzBridgeAvailable().ok && hasNativeFunction(name);

// ---------- the poll ----------

let timer: ReturnType<typeof setTimeout> | null = null;
let inFlight: Promise<ShotzBridgeStatus | null> | null = null;
let lastEventSeq = 0;
let lastDropped = 0;
let startedSession = '';
let startedIface = '';
let stopFeed: (() => void) | null = null;
let feedStarting: Promise<void> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retrying = false;
/** the warning about no SHOTZ plugin was said (once a run) */
let noPluginSaid = false;
/**
 * statusIn.lines at the previous status (-1: none yet) [0.52.1]: the warning is said only while status lines arrive —
 * the count is since the bridge started, so a plugin switched off after SHOTZ left would otherwise warn of a SHOTZ that
 * is not there.
 */
let lastStatusLines = -1;

const LEVELS: Record<string, LogLevel> = { info: 'info', warn: 'warn', error: 'error' };

function wanted(): boolean {
  return shotzBridgeAvailable().ok && (!!useShotzLink.getState().status?.running || usePrefs.getState().shotzBridge.on);
}

/** Keep polling while the bridge runs or its switch is on (idempotent). */
export function scheduleShotzPoll(): void {
  if (timer || !wanted()) return;
  timer = setTimeout(() => {
    timer = null;
    void refreshShotzStatus().finally(scheduleShotzPoll);
  }, SHOTZ_STATUS_POLL_MS);
}

/** Ask the host for its status now (events since the last one logged). */
export function refreshShotzStatus(): Promise<ShotzBridgeStatus | null> {
  if (!can('shotzBridgeStatus')) return Promise.resolve(useShotzLink.getState().status);
  if (inFlight) return inFlight;
  inFlight = invoke<ShotzBridgeStatus>('shotzBridgeStatus', [lastEventSeq])
    .then((st) => { applyStatus(st); return st ?? null; })
    .catch((e: Error) => { setLink({ error: e.message }); return null; })
    .finally(() => { inFlight = null; });
  return inFlight;
}

/**
 * One status from the host: its new events into the LOG (each once), a loss of events said once, the adapter's new
 * address written back to the prefs, the feed started or stopped with the bridge, a start worth trying again, and the
 * page's own warning when SHOTZ sends status while no SHOTZ plugin is on. `starting`: the answer of a start that failed —
 * its error line is one LOG line, ×N while the same failure comes back.
 */
function applyStatus(st: ShotzBridgeStatus | null | undefined, opts: { starting?: boolean } = {}): void {
  if (!st || typeof st !== 'object' || Array.isArray(st)) return;
  const seq = Number(st.eventSeq) || 0;
  if (seq < lastEventSeq) lastEventSeq = 0;               // StruKture's host restarted under this page
  const folding = !st.running && (opts.starting || retrying);
  for (const e of Array.isArray(st.events) ? st.events : []) {
    if (!(Number(e?.seq) > lastEventSeq)) continue;
    const level = LEVELS[e.level] ?? 'info';
    const text = String(e.text ?? '');
    if (folding && level === 'error') logPoll(level, 'shotz', `shotz-start|${text}`, text);
    else log(level, 'shotz', text);
    lastEventSeq = Number(e.seq);
  }
  const dropped = Number(st.eventsDropped) || 0;
  if (dropped > lastDropped) log('warn', 'shotz', `${dropped - lastDropped} SHOTZ BRIDGE events happened while the window was hidden and were not kept — Settings › SHOTZ BRIDGE shows the state now`);
  lastDropped = dropped;
  if (st.running && startedSession && st.session === startedSession && st.interface && st.interface !== startedIface && /^\d+\.\d+\.\d+\.\d+$/.test(st.interface) && st.interface !== '127.0.0.1') {
    startedIface = st.interface;
    const pf = usePrefs.getState().shotzBridge;
    if (pf.iface !== 'all' && pf.iface !== '127.0.0.1') setShotzBridgePrefs({ iface: st.interface, ifaceName: st.interfaceName || pf.ifaceName });
  }
  if (!st.running && stopFeed) { const s = stopFeed; stopFeed = null; s(); }
  const lines = Number(st.statusIn?.lines) || 0;
  if (lines < lastStatusLines) lastStatusLines = 0;       // the bridge started again: its counts start over
  const arriving = lastStatusLines >= 0 && lines > lastStatusLines;
  lastStatusLines = lines;
  if (st.running && arriving && !st.plugin?.on && !noPluginSaid) {
    noPluginSaid = true;
    logOnce('warn', 'shotz', 'shotz-no-plugin', 'SHOTZ BRIDGE — SHOTZ sends status but no SHOTZ plugin is on: its cuts reach no lane');
  }
  setLink({ status: st, error: '' });
  if (st.running && !stopFeed) void startFeed();
  retryStartSoon(st);
}

function startFeed(): Promise<void> {
  if (stopFeed) return Promise.resolve();
  if (feedStarting) return feedStarting;
  feedStarting = import('./shotzBridgeFeed').then((m) => {
    if (!stopFeed && useShotzLink.getState().status?.running) stopFeed = m.startShotzFeed();
  }).catch((e: Error) => { log('warn', 'shotz', `SHOTZ BRIDGE — the playhead feed did not start (${e.message})`); })
    .finally(() => { feedStarting = null; });
  return feedStarting;
}

// ---------- the start retry ----------

function startWorthRetrying(st: ShotzBridgeStatus | null | undefined): boolean {
  return !!st && !st.running && usePrefs.getState().shotzBridge.on && SHOTZ_RETRY_START_CODES.includes(st.errorCode ?? '') && shotzBridgeAvailable().ok;
}

function retryStartSoon(st: ShotzBridgeStatus | null | undefined): void {
  if (retryTimer || retrying || !startWorthRetrying(st)) return;
  retryTimer = setTimeout(() => { retryTimer = null; void retryStart(); }, SHOTZ_START_RETRY_MS);
}

async function retryStart(): Promise<void> {
  if (!startWorthRetrying(useShotzLink.getState().status)) return;
  retrying = true;
  try { await startShotzBridge(); } catch (e) { logOnce('warn', 'shotz', 'shotz-start-retry', `SHOTZ BRIDGE — ${(e as Error).message}`); }
  finally { retrying = false; }
  retryStartSoon(useShotzLink.getState().status);
}

export function cancelShotzRetry(): void {
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
}

// ---------- start, stop, settings ----------

/**
 * The ports the rest of StruKture is set to (protocol 3): the native side refuses them at start as Settings does when one
 * is typed. A SHOTZ port moved off 47970 is checked only here: the other tabs refuse 47970 and 47979, not a moved port.
 */
export function shotzPortsInUse(): ShotzPortUse[] {
  const pf = usePrefs.getState();
  const out: ShotzPortUse[] = [
    { port: pf.unrealBridge.port, owner: `the UNREAL BRIDGE is set to ${pf.unrealBridge.port}` },
    { port: pf.blenderBridge.port, owner: `the BLENDER BRIDGE is set to ${pf.blenderBridge.port}` },
    { port: pf.oscInPort, owner: `OSC INCOMING is set to ${pf.oscInPort}` },
    { port: pf.mcpPort, owner: `the MCP server is set to ${pf.mcpPort}` },
    { port: pf.oscViewerPort, owner: `the NETWORK VIEWER is set to ${pf.oscViewerPort}` },
  ];
  // the BACKUP pair as it is set, beside its default one (refused by the port table already)
  const b = useBackup.getState().status;
  if (b?.enabled && (b.tcpPort !== BACKUP_DEFAULT_TCP_PORT || b.udpPort !== BACKUP_DEFAULT_TCP_PORT + BACKUP_UDP_OFFSET))
    for (const p of [b.tcpPort, b.udpPort]) out.push({ port: p, owner: `the BACKUP is set to ${b.tcpPort} and ${b.udpPort}` });
  return out;
}

/** Start (or reconfigure) the bridge with the prefs: the network, its name, the port and routed computers. */
export async function startShotzBridge(): Promise<ShotzBridgeStatus | null> {
  gate('shotzBridgeStart');
  const pf = usePrefs.getState().shotzBridge;
  const cfg = { port: pf.port, interface: pf.iface, interfaceName: pf.ifaceName, allowRouted: pf.allowRouted, project: useProject.getState().name || 'Untitled show', inUse: shotzPortsInUse() };
  const st = await invoke<ShotzBridgeStatus>('shotzBridgeStart', [cfg]);
  if (st?.running) { startedSession = st.session; startedIface = cfg.interface; }
  applyStatus(st, { starting: true });
  scheduleShotzPoll();
  if (st?.running) await startFeed();
  return st ?? null;
}

/** Stop the bridge: every SHOTZ is told and let go (the host's event says how many). */
export async function stopShotzBridge(): Promise<void> {
  cancelShotzRetry();
  if (stopFeed) { const s = stopFeed; stopFeed = null; s(); }
  if (!can('shotzBridgeStop')) return;
  const st = await invoke<ShotzBridgeStatus>('shotzBridgeStop', []);
  startedSession = '';
  applyStatus(st);
}

export async function refreshShotzInterfaces(): Promise<ShotzInterface[]> {
  gate('unrealBridgeInterfaces');
  const raw = await invoke<ShotzInterface[]>('unrealBridgeInterfaces', []);
  const interfaces = Array.isArray(raw) ? raw.filter((n) => n && typeof n.address === 'string') : [];
  setLink({ interfaces });
  return interfaces;
}

// ---------- the token (the status never carries it) ----------

export async function shotzToken(): Promise<string> {
  gate('shotzBridgeToken');
  const r = await invoke<{ token?: string }>('shotzBridgeToken', []);
  return typeof r?.token === 'string' ? r.token : '';
}

export async function newShotzToken(): Promise<void> {
  gate('shotzBridgeNewToken');
  applyStatus(await invoke<ShotzBridgeStatus>('shotzBridgeNewToken', []));
}

export async function setShotzToken(text: string): Promise<{ ok: boolean; error?: string }> {
  gate('shotzBridgeSetToken');
  const r = await invoke<ShotzBridgeStatus | { ok: false; error: string }>('shotzBridgeSetToken', [text]);
  if (r && (r as { ok?: boolean }).ok === false) return { ok: false, error: (r as { error?: string }).error || 'not a SHOTZ BRIDGE token' };
  applyStatus(r as ShotzBridgeStatus);
  return { ok: true };
}

/** Lift every lockout (the operator copied, showed, made or set the token). */
export async function clearShotzLockouts(): Promise<void> {
  if (!can('shotzBridgeClearLockouts')) return;
  await invoke('shotzBridgeClearLockouts', []).catch(() => undefined);
}

// ---------- tests ----------

export function resetShotzLinkForTest(): void {
  if (timer) clearTimeout(timer);
  cancelShotzRetry();
  timer = null; inFlight = null; lastEventSeq = 0; lastDropped = 0; startedSession = ''; startedIface = ''; feedStarting = null; retrying = false; noPluginSaid = false; lastStatusLines = -1;
  if (stopFeed) { const s = stopFeed; stopFeed = null; s(); }
  useShotzLink.setState({ status: null, interfaces: [], error: '', rev: 0 });
}
