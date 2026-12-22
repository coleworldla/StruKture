/**
 * Inbound OSC — the page side of docs/OSC.md Phase 4.
 *
 * The host owns the UDP receivers (`oscOpenReceiver`) and forwards what they
 * hear as `strukture_osc` events, one batch per tick:
 *
 *   { t, dropped, msgs: [{ src, address, args, t }, …] }
 *
 * This module opens / closes receivers, turns every batch into `OscInMsg`s on
 * the page clock and fans them out to subscribers (the external analyzer
 * plugins in `analyzers.ts`, the dev page). It knows nothing about who is
 * sending: an analyzer, a console, a TouchDesigner patch all arrive here the
 * same way. In the browser nothing listens, but `injectOscIn` feeds the same
 * path so the plugins can be exercised without the desktop host.
 */
import { invoke, isNative, onNativeEvent } from '@/bridge/juce';
import { log } from '@/log/log';
import { noteOscInDropped } from './machineHealth';

export interface OscInMsg {
  /** the local receiver's label ("incoming:9010", "audioslice", or "0.0.0.0:port") */
  src: string;
  address: string;
  args: unknown[];
  /** receive time on the page clock (performance.now() ms) */
  at: number;
  /** the sender: "ip:port" as the host saw it (0.17.38 hosts; absent or '' before) */
  from?: string;
}

type Listener = (msgs: OscInMsg[]) => void;
const listeners = new Set<Listener>();
let unsubEvent: (() => void) | null = null;
const openPorts = new Map<number, string>();

/** Running counters for status lines (REALTIME, Settings › PLUGINS). */
export const oscInStats = { total: 0, lastAt: 0, lastAddress: '', dropped: 0 };
// messages per second: the count of the last completed one-second bucket
let bucketStart = 0;
let bucketCount = 0;
let lastBucketCount = 0;

function ensureSubscribed(): void {
  if (unsubEvent || !isNative()) return;
  unsubEvent = onNativeEvent('strukture_osc', (payload) => { ingestOscEvent(payload); });
}

/** Subscribe to every inbound message. Returns the unsubscribe function. */
export function onOscIn(cb: Listener): () => void {
  listeners.add(cb);
  ensureSubscribed();
  return () => { listeners.delete(cb); };
}

function deliver(msgs: OscInMsg[], nowMs: number): void {
  if (nowMs - bucketStart >= 1000) {
    lastBucketCount = nowMs - bucketStart < 2000 ? bucketCount : 0;
    bucketStart = nowMs;
    bucketCount = 0;
  }
  bucketCount += msgs.length;
  oscInStats.total += msgs.length;
  oscInStats.lastAt = nowMs;
  oscInStats.lastAddress = msgs[msgs.length - 1].address;
  for (const cb of listeners) { try { cb(msgs); } catch (err) { console.error(err); } }
}

/**
 * Turn one `strukture_osc` payload into messages on the page clock. Accepts
 * the batched shape and the older single-message shape. A message's host
 * stamp is mapped onto our clock as an offset from the batch stamp, so hits
 * inside one batch keep their spacing instead of collapsing onto the tick.
 */
export function ingestOscEvent(payload: unknown, nowMs = performance.now()): OscInMsg[] {
  const p = payload as { msgs?: unknown[]; dropped?: unknown; t?: unknown; address?: unknown; src?: unknown; args?: unknown } | null;
  if (!p || typeof p !== 'object') return [];
  const out: OscInMsg[] = [];
  if (Array.isArray(p.msgs)) {
    const batchT = typeof p.t === 'number' ? p.t : NaN;
    for (const raw of p.msgs) {
      const m = raw as { src?: unknown; address?: unknown; args?: unknown; t?: unknown; from?: unknown } | null;
      if (!m || typeof m.address !== 'string') continue;
      const at = Number.isFinite(batchT) && typeof m.t === 'number' ? nowMs - Math.max(0, batchT - m.t) : nowMs;
      out.push({ src: typeof m.src === 'string' ? m.src : '', address: m.address, args: Array.isArray(m.args) ? m.args : [], at, from: typeof m.from === 'string' ? m.from : '' });
    }
    if (typeof p.dropped === 'number' && p.dropped > 0) { oscInStats.dropped += p.dropped; noteOscInDropped(p.dropped, nowMs); }
  } else if (typeof p.address === 'string') {
    out.push({ src: typeof p.src === 'string' ? p.src : '', address: p.address, args: Array.isArray(p.args) ? p.args : [], at: nowMs, from: '' });
  }
  if (out.length) deliver(out, nowMs);
  return out;
}

/** Tests and the dev page: feed messages as if a receiver had heard them. */
export function injectOscIn(msgs: { address: string; args?: unknown[]; src?: string; from?: string }[], nowMs = performance.now()): void {
  const out = msgs.map((m) => ({ src: m.src ?? 'inject', address: m.address, args: m.args ?? [], at: nowMs, from: m.from ?? '' }));
  if (out.length) deliver(out, nowMs);
}

/** Messages per second over the last completed second (0 once the feed is quiet). */
export function oscInRate(nowMs = performance.now()): number {
  if (nowMs - bucketStart >= 2000) return 0;
  return nowMs - bucketStart >= 1000 ? bucketCount : lastBucketCount;
}

export function oscReceiverOpen(port: number): boolean {
  return openPorts.has(port);
}

export function openOscReceivers(): { port: number; label: string }[] {
  return [...openPorts.entries()].map(([port, label]) => ({ port, label }));
}

/** A receiver's label as the panels name the part it belongs to. */
const holderName = (label: string): string => (label.startsWith('incoming:') ? 'OSC INCOMING' : label === 'audioslice' ? 'AudioSlice' : label === 'shotz' ? 'The SHOTZ plugin' : label);

/**
 * Open a UDP receiver on the host. In the browser nothing can listen, but the
 * port is still recorded so the plugin state reads the same on the dev page.
 * A port another part has open is refused, with who holds it (`held`): the host stamps
 * every message with the one label, so a second listener would hear nothing [0.64.0].
 */
export async function openOscReceiver(port: number, label: string): Promise<{ ok: boolean; error?: string; held?: boolean }> {
  if (!Number.isFinite(port) || port < 1 || port > 65535) return { ok: false, error: `port ${port} is out of range` };
  ensureSubscribed();
  const holder = openPorts.get(port);
  if (holder === label) return { ok: true };
  if (holder !== undefined) return { ok: false, held: true, error: `${holderName(holder)} already listens on UDP ${port}` };
  // taken before the host answers, so two parts asking at once cannot both get it
  openPorts.set(port, label);
  if (!isNative()) return { ok: true };
  let error: string;
  try {
    const r = await invoke<{ ok?: boolean; error?: string } | null>('oscOpenReceiver', [port, label]);
    if (r && r.ok !== false && !r.error) return { ok: true };
    error = r?.error || `could not open UDP ${port}`;
  } catch (e) { error = (e as Error).message; }
  if (openPorts.get(port) === label) openPorts.delete(port);
  return { ok: false, error };
}

/** Close a port; with `label`, only while that part is the one that has it open. */
export async function closeOscReceiver(port: number, label?: string): Promise<void> {
  if (!openPorts.has(port) || (label !== undefined && openPorts.get(port) !== label)) return;
  openPorts.delete(port);
  if (!isNative()) return;
  try { await invoke('oscCloseReceiver', [port]); } catch (e) { log('warn', 'osc', `close receiver ${port} · ${(e as Error).message}`); }
}

/** Tests: forget every subscriber and counter. */
export function resetOscIn(): void {
  listeners.clear();
  openPorts.clear();
  oscInStats.total = 0; oscInStats.lastAt = 0; oscInStats.lastAddress = ''; oscInStats.dropped = 0;
  bucketStart = 0; bucketCount = 0; lastBucketCount = 0;
}
