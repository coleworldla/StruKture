/**
 * External analyzers — the plugin layer for signals that another program
 * computes and sends to StruKture over OSC (an AudioSlice, a TouchDesigner
 * patch, a console). Each plugin declares lanes (a level, a hit or a pulse
 * per OSC address); this module keeps the latest value of every lane, turns
 * hits into short pulses and exposes them as `ext:<plugin>.<lane>` routing
 * sources and REALTIME meters.
 *
 * Independence rule: StruKture never depends on a plugin being present. A
 * plugin that is off or silent reads 0 everywhere, the native analysis, the
 * realtime lanes and every other source keep working, and nothing here
 * launches, bundles or reads another program's model. The only thing shared
 * is a UDP port and an address list. The same address list may also arrive
 * over the SHOTZ BRIDGE (TCP, its feeder's status), delivered into the same
 * inbound batch [0.51.0]: a plugin needs no code for it.
 */
import { create } from 'zustand';
import { onOscIn, type OscInMsg } from './oscIn';

export type AnalyzerLaneKind = 'level' | 'hit' | 'pulse';

export interface AnalyzerLane {
  /** stable id inside the plugin, e.g. `kick.onset` */
  key: string;
  /** short display name, e.g. `kick hit` */
  name: string;
  color: string;
  /** level = continuous 0..1 · hit = an onset with a strength · pulse = a beat tick */
  kind: AnalyzerLaneKind;
  /** the OSC address the plugin's program sends this lane on */
  addr: string;
  /** more addresses that mean the same lane (a tempo-group beat next to a beat modulator) */
  alsoAddr?: string[];
  hint?: string;
}

export interface AnalyzerPlugin {
  /** `audioslice` — the first segment of every `ext:` key */
  id: string;
  /** short slug for OSC addresses StruKture builds from these lanes: `as` → `/strukture/TD/as_kick_onset` */
  slug: string;
  name: string;
  enabled(): boolean;
  /** the current lane set (may depend on the plugin's settings) */
  lanes(): AnalyzerLane[];
  /**
   * value 0..1 from a message's args; null ignores the message (default: the first number, booleans as 0/1, a bare bang = 1).
   * `atMs` [0.52.0]: the message's page time, from the analyzer feed (lane capture passes none) — a plugin that keeps
   * state between messages (SHOTZ's gate) lets it lapse by it.
   */
  readValue?(lane: AnalyzerLane, args: unknown[], atMs?: number): number | null;
  /**
   * Whether ● AS CAPTURE (laneCapture.ts) records this plugin's messages [0.51.0]. Leave it out (or true) for lanes that
   * describe the music (AudioSlice); false for lanes that report another program's state (SHOTZ): its messages never
   * become capture rows, so they never replace another plugin's capture, and lane capture never calls its readValue.
   */
  capture?: boolean;
  /**
   * Whether this plugin's fresh messages keep ROUTING streaming while the transport is paused (analyzersLive →
   * routing.ts routingStreaming) [0.52.0]. Leave it out (or true) for lanes that follow the music (AudioSlice); SHOTZ
   * sets it from Settings › PLUGINS › SHOTZ › Keep routes running while paused, off by default.
   */
  drivesStreaming?: boolean;
  /** one-line state for the REALTIME block and Settings */
  status(): { text: string; fg: string };
}

/** a hit decays to 0 over this many ms; a beat pulse over PULSE_MS; a level older than STALE_MS reads 0 */
export const HIT_MS = 350;
export const PULSE_MS = 150;
export const STALE_MS = 2000;
export const EXT_PREFIX = 'ext:';

interface LaneState { v: number; at: number; hitAt: number; hitV: number; hits: number }

const plugins = new Map<string, AnalyzerPlugin>();
const state = new Map<string, LaneState>();
/** fullKey → lane, and per plugin address → lane; rebuilt on register / bump */
let laneIndex = new Map<string, AnalyzerLane>();
let addrIndex = new Map<string, Map<string, AnalyzerLane>>();
const lastMsgAt = new Map<string, number>();   // plugin id → its last ingested message (page ms) [0.52.0]
let feedUnsub: (() => void) | null = null;

export const useAnalyzers = create<{ rev: number }>(() => ({ rev: 0 }));

export function fullKey(pluginId: string, laneKey: string): string {
  return `${pluginId}.${laneKey}`;
}

/** `ext:audioslice.kick.onset` → `audioslice.kick.onset`. */
export function stripExt(key: string): string {
  return key.startsWith(EXT_PREFIX) ? key.slice(EXT_PREFIX.length) : key;
}

function rebuildIndex(): void {
  const li = new Map<string, AnalyzerLane>();
  const ai = new Map<string, Map<string, AnalyzerLane>>();
  for (const p of plugins.values()) {
    const byAddr = new Map<string, AnalyzerLane>();
    for (const lane of p.lanes()) {
      li.set(fullKey(p.id, lane.key), lane);
      byAddr.set(lane.addr, lane);
      for (const a of lane.alsoAddr || []) byAddr.set(a, lane);
    }
    ai.set(p.id, byAddr);
  }
  laneIndex = li;
  addrIndex = ai;
}

/** Re-index the lanes (a plugin's settings changed) and re-render the panels that list them. */
export function bumpAnalyzers(): void {
  rebuildIndex();
  useAnalyzers.setState((s) => ({ rev: s.rev + 1 }));
}

function defaultValue(args: unknown[]): number | null {
  for (const a of args) {
    if (typeof a === 'number' && Number.isFinite(a)) return a;
    if (typeof a === 'boolean') return a ? 1 : 0;
  }
  return args.length === 0 ? 1 : null;   // a bare bang is an event
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** Record one lane value at time `atMs` (page clock). */
export function ingest(pluginId: string, lane: AnalyzerLane, value: number, atMs: number): void {
  const k = fullKey(pluginId, lane.key);
  let s = state.get(k);
  if (!s) { s = { v: 0, at: 0, hitAt: -1e9, hitV: 0, hits: 0 }; state.set(k, s); }
  if (atMs > (lastMsgAt.get(pluginId) ?? -1e9)) lastMsgAt.set(pluginId, atMs);
  s.at = atMs;
  if (lane.kind === 'level') { s.v = clamp01(value); return; }
  // hit / pulse: a non-zero value is an event; the zero that follows it is the source going quiet
  if (value > 0) { s.hitAt = atMs; s.hitV = lane.kind === 'pulse' ? 1 : clamp01(value); s.hits += 1; }
}

function feed(msgs: OscInMsg[]): void {
  const on = new Map<string, boolean>();
  for (const m of msgs) {
    for (const [pid, byAddr] of addrIndex) {
      const lane = byAddr.get(m.address);
      if (!lane) continue;
      let en = on.get(pid);
      if (en == null) { en = !!plugins.get(pid)?.enabled(); on.set(pid, en); }
      if (!en) continue;
      const p = plugins.get(pid)!;
      const v = p.readValue ? p.readValue(lane, m.args, m.at) : defaultValue(m.args);
      if (v == null) continue;
      ingest(pid, lane, v, m.at);
    }
  }
}

function ensureFeed(): void {
  if (feedUnsub) return;
  feedUnsub = onOscIn(feed);
}

export function registerAnalyzer(p: AnalyzerPlugin): void {
  plugins.set(p.id, p);
  ensureFeed();
  bumpAnalyzers();
}

export function analyzerPlugins(): AnalyzerPlugin[] {
  return [...plugins.values()];
}

export function analyzerPlugin(id: string): AnalyzerPlugin | undefined {
  return plugins.get(id);
}

export function analyzerLane(key: string): AnalyzerLane | undefined {
  return laneIndex.get(stripExt(key));
}

/** The plugin and lane an OSC address belongs to (aliases included), whatever the plugin's on/off state. */
export function analyzerLaneForAddress(address: string): { plugin: AnalyzerPlugin; lane: AnalyzerLane } | null {
  for (const [pid, byAddr] of addrIndex) {
    const lane = byAddr.get(address);
    if (lane) { const plugin = plugins.get(pid); if (plugin) return { plugin, lane }; }
  }
  return null;
}

/** The value a message carries for a lane, by the plugin's reader or the default (first number, booleans, a bare bang = 1). */
export function analyzerValueFromArgs(plugin: AnalyzerPlugin, lane: AnalyzerLane, args: unknown[]): number | null {
  return plugin.readValue ? plugin.readValue(lane, args) : defaultValue(args);
}

/**
 * Value 0–1 of a lane at page time `nowMs`: a fresh level, a decaying hit,
 * a short beat pulse. Off plugins, unknown lanes and stale levels read 0.
 */
export function analyzerVal(key: string, nowMs = performance.now()): number {
  const k = stripExt(key);
  const s = state.get(k);
  if (!s) return 0;
  const dot = k.indexOf('.');
  const p = dot > 0 ? plugins.get(k.slice(0, dot)) : undefined;
  if (!p || !p.enabled()) return 0;
  const kind = laneIndex.get(k)?.kind ?? 'level';
  if (kind === 'level') return nowMs - s.at > STALE_MS ? 0 : s.v;
  const span = kind === 'pulse' ? PULSE_MS : HIT_MS;
  const age = nowMs - s.hitAt;
  if (age < 0 || age >= span) return 0;
  return (1 - age / span) * s.hitV;
}

/** Hit count and last message time of a lane (REALTIME readouts). */
export function analyzerLaneState(key: string): { hits: number; lastAt: number; hitAt: number } {
  const s = state.get(stripExt(key));
  return s ? { hits: s.hits, lastAt: s.at, hitAt: s.hitAt } : { hits: 0, lastAt: 0, hitAt: -1e9 };
}

/**
 * True while an enabled plugin that drives streaming (`drivesStreaming` not false) has delivered something in the last
 * STALE_MS — by its own last message [0.52.0], so one plugin's traffic never makes another, silent one live.
 */
export function analyzersLive(nowMs = performance.now()): boolean {
  for (const p of plugins.values()) {
    if (!p.enabled() || p.drivesStreaming === false) continue;
    if (nowMs - (lastMsgAt.get(p.id) ?? -1e9) <= STALE_MS) return true;
  }
  return false;
}

/** Route sources for every enabled plugin: `ext:<plugin>.<lane>` in one group per plugin. */
export function analyzerSources(): { v: string; name: string; color: string; group: string }[] {
  const out: { v: string; name: string; color: string; group: string }[] = [];
  for (const p of plugins.values()) {
    if (!p.enabled()) continue;
    for (const lane of p.lanes()) out.push({ v: EXT_PREFIX + fullKey(p.id, lane.key), name: `${p.name.toUpperCase()}·${lane.name}`, color: lane.color, group: `${p.name.toLowerCase()} plugin` });
  }
  return out;
}

/** OSC address slug for a plugin lane: `ext:audioslice.kick.onset` → `as_kick_onset`. */
export function analyzerSlug(curve: string): string {
  const k = stripExt(curve);
  const dot = k.indexOf('.');
  const pid = dot > 0 ? k.slice(0, dot) : k;
  const lane = dot > 0 ? k.slice(dot + 1) : '';
  const slug = plugins.get(pid)?.slug || pid;
  const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return `${clean(slug)}_${clean(lane)}`.replace(/_+$/, '');
}

/** Tests: drop every plugin and value. */
export function resetAnalyzers(): void {
  plugins.clear();
  state.clear();
  lastMsgAt.clear();
  feedUnsub?.();
  feedUnsub = null;   // re-subscribed by the next registerAnalyzer (tests reset the feed between cases)
  rebuildIndex();
}
