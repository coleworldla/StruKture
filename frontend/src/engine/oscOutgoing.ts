/**
 * OSC COMMANDS › OUTGOING — what this machine is sending right now.
 *
 * Every packet that leaves through the OSC batch — routes and realtime lanes
 * from routingTick, transport commands from transportOut — is noted here: one
 * line per address and destination with the last value, how many, how long
 * ago. The list is the truth of what left, with COPY on each line, so the
 * address can be pasted into LightAct or any media server without guessing.
 */
import { create } from 'zustand';

export interface OutgoingPacket { host: string; port: number; address: string; args: unknown[] }
export type OutgoingKind = 'route' | 'transport';
/** A send-time snapshot. Never attach this metadata to OSC packets or re-read a route in the viewer. */
export interface RouteProvenance {
  routeId: string; source: string; input: number; output: number; response: string; blackout: boolean;
  /** BEAT GATES [0.42.0]: a gated route's stream send, or a GATE's opening / closing sent at once */
  gate?: 'stream' | 'open' | 'close';
  /** a LIVE OVERRIDE was sent [0.42.0] */
  override?: boolean;
}

export interface OutgoingLine {
  address: string;
  host: string;
  port: number;
  args: unknown[];
  count: number;
  firstAt: number;
  lastAt: number;
  kind: OutgoingKind;
  provenance?: RouteProvenance;
}

export interface OscOutgoingState { lines: OutgoingLine[]; total: number; autoPrune: boolean; rev: number }
export const useOscOutgoing = create<OscOutgoingState>(() => ({ lines: [], total: 0, autoPrune: false, rev: 0 }));

export const OUTGOING_STALE_MS = 10000;
export const OUTGOING_MAX = 500;

const keyOf = (host: string, port: number, address: string) => `${host}:${port}|${address}`;

/** Fold sent packets into the line table (pure; exported for tests). */
export function foldOutgoing(table: OutgoingLine[], items: { p: OutgoingPacket; kind: OutgoingKind; at: number; provenance?: RouteProvenance }[], max = OUTGOING_MAX): OutgoingLine[] {
  const by = new Map(table.map((l) => [keyOf(l.host, l.port, l.address), l]));
  for (const { p, kind, at, provenance } of items) {
    const k = keyOf(p.host, p.port, p.address);
    const cur = by.get(k);
    if (cur) { cur.args = p.args; cur.count += 1; cur.lastAt = at; cur.kind = kind; cur.provenance = provenance; }
    else by.set(k, { address: p.address, host: p.host, port: p.port, args: p.args, count: 1, firstAt: at, lastAt: at, kind, ...(provenance ? { provenance } : {}) });
  }
  const out = [...by.values()];
  if (out.length > max) out.sort((a, b) => b.lastAt - a.lastAt).length = max;
  return out;
}

let pending: { p: OutgoingPacket; kind: OutgoingKind; at: number; provenance?: RouteProvenance }[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let pruneTimer: ReturnType<typeof setInterval> | null = null;

function flush(): void {
  flushTimer = null;
  if (!pending.length) return;
  const items = pending;
  pending = [];
  useOscOutgoing.setState((s) => ({ lines: foldOutgoing(s.lines.map((l) => ({ ...l })), items), total: s.total + items.length, rev: s.rev + 1 }));
}

/** Called where packets leave (routingTick, transportOut.send); folded a few times a second, not per packet. */
export function noteOutgoing(packets: OutgoingPacket[], kind: OutgoingKind, nowMs = performance.now(), provenance: readonly (RouteProvenance | undefined)[] = []): void {
  if (!packets.length) return;
  packets.forEach((p, i) => pending.push({ p, kind, at: nowMs, provenance: provenance[i] ? { ...provenance[i]! } : undefined }));
  if (!flushTimer) flushTimer = setTimeout(flush, 150);
}

/** withMirror copies packets but preserves each argument-array identity, even at duplicate addresses. */
export function mirrorOutgoingProvenance(source: readonly OutgoingPacket[], mirrored: readonly OutgoingPacket[], provenance: readonly (RouteProvenance | undefined)[]): (RouteProvenance | undefined)[] {
  const byArgs = new Map(source.map((p, i) => [p.args, provenance[i]]));
  return mirrored.map(p => byArgs.get(p.args));
}

export function formatRouteProvenance(p: RouteProvenance): string {
  return `${p.source} · IN ${p.input.toFixed(3)} → OUT ${p.output.toFixed(3)}${p.response ? ` · RESPONSE ${p.response}` : ''}${p.gate ? ` · GATE ${p.gate}` : ''}${p.override ? ' · OVERRIDE' : ''}${p.blackout ? ' · BLACKOUT' : ''}`;
}

export function flushOutgoingNow(): void {
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  flush();
}

/** REFRESH: drop the lines not sent for `maxAgeMs`; what is still streaming stays. Returns how many went. */
export function pruneOutgoing(maxAgeMs = OUTGOING_STALE_MS, nowMs = performance.now()): number {
  const { lines } = useOscOutgoing.getState();
  const keep = lines.filter((l) => nowMs - l.lastAt <= maxAgeMs);
  const gone = lines.length - keep.length;
  if (gone) useOscOutgoing.setState((s) => ({ lines: keep, rev: s.rev + 1 }));
  return gone;
}

export function setOutgoingAutoPrune(on: boolean): void {
  useOscOutgoing.setState((s) => ({ autoPrune: on, rev: s.rev + 1 }));
  if (on && !pruneTimer) pruneTimer = setInterval(() => { if (useOscOutgoing.getState().autoPrune) pruneOutgoing(); }, 1000);
  if (!on && pruneTimer) { clearInterval(pruneTimer); pruneTimer = null; }
}

export function clearOutgoing(): void {
  pending = [];
  useOscOutgoing.setState((s) => ({ lines: [], total: 0, rev: s.rev + 1 }));
}

/**
 * The OSC type tag an argument leaves with — what OscRouter writes: a typed `{ f }` / `{ i }` by its
 * choice, a bare number by its value (whole → int32, since the bridge hands it over as JSON), a
 * boolean as T / F, anything else as a string.
 */
export function oscTag(arg: unknown): 'f' | 'i' | 'T' | 'F' | 's' {
  if (arg && typeof arg === 'object') {
    if ('f' in arg) return 'f';
    if ('i' in arg) return 'i';
  }
  if (typeof arg === 'number') return Number.isInteger(arg) ? 'i' : 'f';
  if (typeof arg === 'boolean') return arg ? 'T' : 'F';
  return 's';
}

/** "f 0.500" / "i 1" / "T" / s "text": every value with its type tag, so an int never goes out unnoticed. */
export function formatOutgoingArgs(args: unknown[]): string {
  if (!args.length) return 'no arguments';
  return args.map((a) => {
    const tag = oscTag(a);
    if (tag === 'T' || tag === 'F') return tag;
    if (tag === 's') return `s ${typeof a === 'string' ? `"${a}"` : JSON.stringify(a)}`;
    const n = Number(typeof a === 'object' && a ? (a as { f?: unknown; i?: unknown })[tag] : a);
    return tag === 'i' ? `i ${Math.trunc(n)}` : `f ${n.toFixed(3)}`;
  }).join(' ');
}

/** The destinations sent to so far ("ip:port"), most messages first. */
export function outgoingHosts(lines: OutgoingLine[]): { host: string; count: number }[] {
  const by = new Map<string, number>();
  for (const l of lines) { const h = `${l.host}:${l.port}`; by.set(h, (by.get(h) || 0) + l.count); }
  return [...by.entries()].map(([host, count]) => ({ host, count })).sort((a, b) => b.count - a.count);
}

/** The rows the panel shows: newest first, to the TO destination (prefix on "ip:port") and matching the text filter. */
export function filterOutgoing(lines: OutgoingLine[], hostFilter = '', needle = ''): OutgoingLine[] {
  const hf = hostFilter.trim();
  const q = needle.trim().toLowerCase();
  return [...lines]
    .sort((a, b) => b.lastAt - a.lastAt)
    .filter((l) => (!hf || `${l.host}:${l.port}`.startsWith(hf)) && (!q || l.address.toLowerCase().includes(q) || `${l.host}:${l.port}`.includes(q) || l.kind.includes(q)));
}

/** Tests: forget everything. */
export function resetOutgoing(): void {
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  if (pruneTimer) { clearInterval(pruneTimer); pruneTimer = null; }
  pending = [];
  useOscOutgoing.setState({ lines: [], total: 0, autoPrune: false, rev: 0 });
}
