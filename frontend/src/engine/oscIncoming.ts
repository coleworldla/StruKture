/**
 * OSC COMMANDS › INCOMING — what other devices send to StruKture.
 *
 * LightAct's OSC sender (or a console, TouchDesigner, a phone app) is given
 * this machine's address and a port; StruKture opens a UDP receiver on that
 * port and keeps one line per address it hears: the last value, how many
 * times, how long ago, and where from. The list is the truth of what the
 * other machine actually sends — copy an address out of it into a route or a
 * patch. The port is a device preference (`oscInPort`), the receiver is the
 * host's (`oscOpenReceiver`, the same path the AudioSlice plugin uses).
 */
import { create } from 'zustand';
import { invoke, isNative } from '@/bridge/juce';
import { setOscInPrefs, usePrefs } from '@/persist/prefs';
import { log } from '@/log/log';
import { closeOscReceiver, onOscIn, openOscReceiver, type OscInMsg } from './oscIn';

export interface IncomingAddress {
  address: string;
  /** the last arguments, as sent */
  args: unknown[];
  count: number;
  /** page clock (performance.now() ms) of the last message */
  lastAt: number;
  firstAt: number;
  /** the receiver label the host put on the message */
  src: string;
  /** the sender, "ip:port" ('' on a host older than 0.17.38); one line per address and sender */
  from: string;
}

export interface OscIncomingState {
  /** the receiver is open on `port` */
  on: boolean;
  port: number;
  error: string;
  /** this machine's IPv4 addresses — what the other device types as the destination */
  myAddresses: string[];
  addresses: IncomingAddress[];
  total: number;
  /** FROM: only senders whose address starts with this (an IP, or the start of one) */
  hostFilter: string;
  /** AUTO: lines not heard for INCOMING_STALE_MS drop by themselves */
  autoPrune: boolean;
  rev: number;
}

export const useOscIncoming = create<OscIncomingState>(() => ({ on: false, port: usePrefs.getState().oscInPort, error: '', myAddresses: [], addresses: [], total: 0, hostFilter: '', autoPrune: false, rev: 0 }));

/** REFRESH keeps what was heard within this long (the other device is still sending it) and drops the rest. */
export const INCOMING_STALE_MS = 10000;

/** REFRESH: drop the lines not heard for `maxAgeMs`; what is still talking stays. Returns how many went. */
export function pruneIncoming(maxAgeMs = INCOMING_STALE_MS, nowMs = performance.now()): number {
  const { addresses } = useOscIncoming.getState();
  const keep = addresses.filter((a) => nowMs - a.lastAt <= maxAgeMs);
  const gone = addresses.length - keep.length;
  if (gone) useOscIncoming.setState((s) => ({ addresses: keep, rev: s.rev + 1 }));
  return gone;
}

let pruneTimer: ReturnType<typeof setInterval> | null = null;

/** The AUTO chip: prune every second while on. */
export function setIncomingAutoPrune(on: boolean): void {
  useOscIncoming.setState((s) => ({ autoPrune: on, rev: s.rev + 1 }));
  if (on && !pruneTimer) pruneTimer = setInterval(() => { if (useOscIncoming.getState().autoPrune) pruneIncoming(); }, 1000);
  if (!on && pruneTimer) { clearInterval(pruneTimer); pruneTimer = null; }
}

/** "192.168.2.100:53000" → "192.168.2.100" */
export function hostOf(from: string): string {
  const i = from.lastIndexOf(':');
  return i > 0 ? from.slice(0, i) : from;
}

export function setIncomingHostFilter(hostFilter: string): void {
  useOscIncoming.setState((s) => ({ hostFilter: hostFilter.trim(), rev: s.rev + 1 }));
}

/** The senders heard so far, most messages first. */
export function incomingHosts(addresses: IncomingAddress[]): { host: string; count: number }[] {
  const by = new Map<string, number>();
  for (const a of addresses) { const h = hostOf(a.from); if (h) by.set(h, (by.get(h) || 0) + a.count); }
  return [...by.entries()].map(([host, count]) => ({ host, count })).sort((a, b) => b.count - a.count);
}

/** The rows the panel shows: newest first, from the FROM host (prefix match on the IP) and matching the text filter. */
export function filterIncoming(addresses: IncomingAddress[], hostFilter: string, needle = ''): IncomingAddress[] {
  const hf = hostFilter.trim();
  const q = needle.trim().toLowerCase();
  return [...addresses]
    .sort((a, b) => b.lastAt - a.lastAt)
    .filter((a) => (!hf || hostOf(a.from).startsWith(hf) || a.from.startsWith(hf))
      && (!q || a.address.toLowerCase().includes(q) || a.from.includes(q) || formatArgs(a.args).toLowerCase().includes(q)));
}

export const INCOMING_LABEL_PREFIX = 'incoming:';
export const INCOMING_MAX = 500;
const label = (port: number) => `${INCOMING_LABEL_PREFIX}${port}`;

/** Does a message belong to the incoming receiver on `port`? (the host stamps `src` with the receiver's label, or host:port) */
export function fromIncoming(m: Pick<OscInMsg, 'src'>, port: number): boolean {
  return m.src === label(port) || m.src.endsWith(`:${port}`);
}

let unsub: (() => void) | null = null;
let pending: OscInMsg[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;

/** Fold messages into the address table (pure over the table, exported for tests). */
export function foldIncoming(table: IncomingAddress[], msgs: OscInMsg[], max = INCOMING_MAX): IncomingAddress[] {
  const key = (address: string, from: string) => `${from}|${address}`;
  const by = new Map(table.map((a) => [key(a.address, a.from), a]));
  for (const m of msgs) {
    const from = m.from || '';
    const cur = by.get(key(m.address, from));
    if (cur) { cur.args = m.args; cur.count += 1; cur.lastAt = m.at; cur.src = m.src; }
    else by.set(key(m.address, from), { address: m.address, args: m.args, count: 1, lastAt: m.at, firstAt: m.at, src: m.src, from });
  }
  const out = [...by.values()];
  if (out.length > max) out.sort((a, b) => b.lastAt - a.lastAt).length = max;
  return out;
}

function flush(): void {
  flushTimer = null;
  if (!pending.length) return;
  const msgs = pending;
  pending = [];
  useOscIncoming.setState((s) => ({ addresses: foldIncoming(s.addresses.map((a) => ({ ...a })), msgs), total: s.total + msgs.length, rev: s.rev + 1 }));
}

function listen(): void {
  if (unsub) return;
  unsub = onOscIn((msgs) => {
    const port = useOscIncoming.getState().port;
    const mine = msgs.filter((m) => fromIncoming(m, port));
    if (!mine.length) return;
    pending.push(...mine);
    if (!flushTimer) flushTimer = setTimeout(flush, 120);   // one render per ~8 messages at 60 Hz, not one per message
  });
}

export async function refreshMyAddresses(): Promise<string[]> {
  if (!isNative()) return [];
  try {
    const r = await invoke<unknown>('netAddresses', []);
    const list = Array.isArray(r) ? r.map(String).filter(Boolean) : [];
    useOscIncoming.setState((s) => ({ myAddresses: list, rev: s.rev + 1 }));
    return list;
  } catch { return useOscIncoming.getState().myAddresses; }
}

/** Open the receiver on the preferred port (or `port`) and start collecting. */
export async function startIncoming(port = usePrefs.getState().oscInPort): Promise<boolean> {
  listen();
  const r = await openOscReceiver(port, label(port));
  if (!r.ok) {
    useOscIncoming.setState((s) => ({ on: false, port, error: r.error || `could not open UDP ${port}`, rev: s.rev + 1 }));
    log('error', 'osc', `INCOMING · ${r.error || `could not open UDP ${port}`} — ${r.held ? 'pick another port' : 'another program may hold the port; pick another'}`);
    return false;
  }
  useOscIncoming.setState((s) => ({ on: true, port, error: '', rev: s.rev + 1 }));
  const ips = await refreshMyAddresses();
  log('info', 'osc', `INCOMING · listening on UDP ${port}${ips.length ? ` — point the other device's OSC sender at ${ips[0]}:${port}` : ''}`);
  return true;
}

export async function stopIncoming(): Promise<void> {
  const { port, on } = useOscIncoming.getState();
  if (on) await closeOscReceiver(port, label(port));
  useOscIncoming.setState((s) => ({ on: false, error: '', rev: s.rev + 1 }));
}

/** The ON / OFF chip: remembered per device, applied now. */
export async function setIncomingOn(on: boolean): Promise<void> {
  setOscInPrefs({ oscInOn: on });
  if (on) await startIncoming(); else await stopIncoming();
}

/** The PORT field: reopens the receiver when it is on. */
export async function setIncomingPort(port: number): Promise<void> {
  setOscInPrefs({ oscInPort: port });
  const wasOn = useOscIncoming.getState().on;
  if (wasOn) await stopIncoming();
  useOscIncoming.setState((s) => ({ port: usePrefs.getState().oscInPort, rev: s.rev + 1 }));
  if (wasOn) await startIncoming(usePrefs.getState().oscInPort);
}

export function clearIncoming(): void {
  pending = [];
  useOscIncoming.setState((s) => ({ addresses: [], total: 0, rev: s.rev + 1 }));
}

/** Desktop boot: reopen the receiver when the device pref says so. */
export async function bootOscIncoming(): Promise<void> {
  if (!isNative()) return;
  void refreshMyAddresses();
  if (usePrefs.getState().oscInOn) await startIncoming();
}

/** Tests: drop the subscription and the table. */
export function resetIncoming(): void {
  if (unsub) { unsub(); unsub = null; }
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  if (pruneTimer) { clearInterval(pruneTimer); pruneTimer = null; }
  pending = [];
  useOscIncoming.setState({ on: false, port: usePrefs.getState().oscInPort, error: '', myAddresses: [], addresses: [], total: 0, hostFilter: '', autoPrune: false, rev: 0 });
}

/** Tests and the dev page: fold now instead of on the timer. */
export function flushIncomingNow(): void {
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  flush();
}

export function formatArgs(args: unknown[]): string {
  if (!args.length) return 'no arguments';
  return args.map((a) => (typeof a === 'number' ? (Number.isInteger(a) ? String(a) : a.toFixed(3)) : typeof a === 'boolean' ? (a ? 'true' : 'false') : typeof a === 'string' ? `"${a}"` : JSON.stringify(a))).join(' ');
}

export function ago(nowMs: number, at: number): string {
  const s = Math.max(0, (nowMs - at) / 1000);
  return s < 1 ? 'now' : s < 60 ? `${s.toFixed(0)} s ago` : `${Math.floor(s / 60)} min ago`;
}
