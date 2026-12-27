/**
 * ART-NET DMX OUT — ROUTING's DMX routes leave as ArtDmx packets (WebBridge::artnetDmx).
 *
 * "Art-Net U1 · Ch 1" is universe 1, channel 1, the route's 0–1 value as 0–255. Universes count
 * from 1 the way lighting consoles count them: U1 is Port-Address 0 (net 0 · subnet 0 · universe 0),
 * which TouchDesigner's DMX In CHOP receives at its defaults; U2 is Port-Address 1, and so on.
 * While the song has a DMX route, the universes U1 … U<n> of Settings › OSC & NETWORK › ART-NET DMX
 * OUT › Universes all go out whole — 512 channels each, the ones without a route at 0 — to its host
 * and port, at the send interval and at most 40 frames a second (Art-Net's ceiling is about 44). A
 * route on a universe above n is not sent. With no DMX route nothing is sent, so a project that
 * never routes DMX never puts zeros on someone else's rig. A bake that STAGE DESIGN plays (PLAY BAKE) counts as a route.
 *
 * No store imports: settings and routing both import this module, and routing registers its route
 * reader here at load — a settings import would close the cycle and run that before this module's
 * bindings exist. Callers hand in the settings.
 *
 * A STANDBY computer (BACKUP [0.43.0]) sends no frame: each one due is counted as held and the
 * host is not asked (its own hold, OutputGate G2, is the authority). The cadence runs on, so the
 * first frame after a takeover goes at the send interval.
 */
import type { Settings } from '@/settings/settings';
import { invoke, isNative } from '@/bridge/juce';
import { log } from '@/log/log';
import { hostProblem } from './oscHost';
import { noteHeld, outputsHeld } from './backupGate';

/** One universe as it is sent: StruKture's universe number (U1 = 1) and the channel values 0–255 from channel 1. */
export interface DmxFrame { universe: number; data: number[] }

export const ARTNET_PORT = 6454;
export const ARTNET_DEFAULT_HOST = '255.255.255.255';
/** at most 40 frames a second per universe */
export const DMX_MIN_INTERVAL_MS = 25;
/** the most universes Settings offers */
export const ARTNET_MAX_UNIVERSES = 64;

/** How many universes go out (Settings › ART-NET DMX OUT › Universes), 1–64; a project saved without it sends one. */
export function artnetUniverseCount(s: Partial<Pick<Settings, 'dmxUniverses'>>): number {
  const n = Number(s.dmxUniverses);
  return Number.isInteger(n) ? Math.max(1, Math.min(ARTNET_MAX_UNIVERSES, n)) : 1;
}

/** The Art-Net Port-Address of a StruKture universe: U1 = 0, U2 = 1 … (U0 is read as U1). */
export function artnetPortAddress(universe: number): number {
  return Math.max(0, Math.min(0x7fff, Math.round(universe) - 1));
}

/** net : subnet : universe of a Port-Address — the three fields an Art-Net receiver asks for. */
export function artnetPortLabel(portAddress: number): string {
  return `${(portAddress >> 8) & 0x7f}:${(portAddress >> 4) & 0x0f}:${portAddress & 0x0f}`;
}

/** "U1 = Art-Net 0:0:0" — what a DMX route's universe reaches. */
export function artnetUniverseText(universe: number): string {
  return `U${universe} = Art-Net ${artnetPortLabel(artnetPortAddress(universe))}`;
}

/** "U1 = Art-Net 0:0:0" for one universe, "U1 = Art-Net 0:0:0 … U4 = Art-Net 0:0:3" for U1 … U<count>. */
export function artnetRangeText(count: number): string {
  return count <= 1 ? artnetUniverseText(1) : `${artnetUniverseText(1)} ${count === 2 ? '·' : '…'} ${artnetUniverseText(count)}`;
}

/**
 * The frames one tick sends: U1 … U<count>, each with the channel values routed into it (from channel 1;
 * an empty array is a universe of zeros — the native sender pads every universe to 512). Levels on a
 * universe above count are dropped.
 */
export function artnetFrames(levels: ReadonlyMap<number, readonly number[]>, count: number): DmxFrame[] {
  return Array.from({ length: count }, (_, i) => {
    const ch = levels.get(i + 1) ?? [];
    return { universe: i + 1, data: Array.from({ length: ch.length }, (_, c) => ch[c] ?? 0) };
  });
}

/** A 0–1 route value as a DMX channel value. */
export function dmxLevel(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v * 255)));
}

export type ArtnetTarget = { host: string; port: number; problem: string };

/** Where DMX goes, or why it cannot go yet (a host still being typed is not tried — see oscHost). */
export function artnetTarget(s: Partial<Pick<Settings, 'dmxHost' | 'dmxPort'>>): ArtnetTarget {
  const host = (s.dmxHost ?? ARTNET_DEFAULT_HOST).trim();
  const n = Number(s.dmxPort);
  const port = Number.isInteger(n) && n > 0 && n < 65536 ? n : ARTNET_PORT;
  return { host, port, problem: hostProblem(host) };
}

/** What the sender has done this session — the Settings status line and the LOG read it. `error` is the native sender's last answer. */
export const artnetStats = { frames: 0, lastAt: 0, error: '' };
let lastSentAt = 0;
let announced = '';
let lastLoggedError = '';

/** A warning in the LOG once per distinct text ('' re-arms it). */
function logOnce(error: string): void {
  if (error && error !== lastLoggedError) log('warn', 'artnet', error);
  lastLoggedError = error;
}

function noteError(error: string): void {
  artnetStats.error = error;
  logOnce(error);
}

/**
 * Send the frames when DMX_MIN_INTERVAL_MS has passed since the last send (`force` skips the wait:
 * PANIC). The first frame to a new target, and every change of it, is a LOG line.
 */
export function sendDmxFrames(frames: DmxFrame[], nowMs: number, t: ArtnetTarget, force = false): boolean {
  if (!frames.length) return false;
  if (!force && nowMs - lastSentAt < DMX_MIN_INTERVAL_MS) return false;
  // the status line reads the host live; a host problem is only a LOG line, never a stale error after the fix
  if (t.problem) { logOnce(`DMX not sent: the Art-Net host — ${t.problem} (Settings › OSC & NETWORK › ART-NET DMX OUT)`); return false; }
  lastSentAt = nowMs;
  if (outputsHeld('dmx')) { noteHeld('dmx', frames.length); return false; }
  const where = `${t.host}:${t.port} · ${artnetRangeText(frames.length)}`;
  if (where !== announced) { announced = where; log('info', 'artnet', `DMX → ${where}`); }
  if (!isNative()) return false;
  const packets = frames.map((f) => ({ host: t.host, port: t.port, universe: artnetPortAddress(f.universe), data: f.data }));
  invoke<{ sent?: number; firstError?: string }>('artnetDmx', [packets])
    .then((r) => {
      artnetStats.frames += r?.sent ?? 0;
      artnetStats.lastAt = performance.now();
      noteError(r?.firstError ? `DMX: ${r.firstError}` : '');
    })
    .catch((e: unknown) => noteError(`DMX: ${e instanceof Error ? e.message : String(e)}`));
  return true;
}

/** What fills the universes: ROUTING's DMX routes, and the bake STAGE DESIGN plays for the song (`baked`). */
export interface DmxRouteInfo { routes: number; universes: number[]; baked?: boolean }

/** ROUTING tells the status line which DMX routes there are (set by engine/routing at load, as the PANIC hook is). */
let routeInfo: () => DmxRouteInfo = () => ({ routes: 0, universes: [] });
export function setDmxRouteInfo(fn: () => DmxRouteInfo): void {
  routeInfo = fn;
}

/** Settings › OSC & NETWORK › ART-NET DMX OUT: routes, universes, target and what was sent. */
export function artnetStatusLine(s: Partial<Pick<Settings, 'dmxHost' | 'dmxPort' | 'dmxUniverses'>>): { text: string; fg: string } {
  const { routes, universes, baked } = routeInfo();
  const t = artnetTarget(s);
  const count = artnetUniverseCount(s);
  if (!routes && !baked) return { text: 'no DMX routes for this song — set a ROUTING row\'s kind to DMX (its address reads "Art-Net U1 · Ch 1"); nothing is sent until there is one', fg: '#8a90a0' };
  if (t.problem) return { text: `⚠ host: ${t.problem} — nothing is sent`, fg: '#f36f7c' };
  const beyond = universes.filter((u) => u > count);
  const head = `${count} universe${count === 1 ? '' : 's'} (${artnetRangeText(count)}) · ${[routes > 0 && `${routes} route${routes === 1 ? '' : 's'}`, baked && 'the STAGE DESIGN bake'].filter(Boolean).join(' + ')} → ${t.host}:${t.port}`;
  if (artnetStats.error) return { text: `${head} · ⚠ ${artnetStats.error}`, fg: '#f36f7c' };
  if (beyond.length) return { text: `${head} · ⚠ ${baked ? 'levels' : 'routes'} on ${beyond.map((u) => `U${u}`).join(', ')} are not sent — raise Universes to ${Math.max(...beyond)}`, fg: '#ffc94d' };
  const live = artnetStats.lastAt > 0 && performance.now() - artnetStats.lastAt < 2000;
  if (live) return { text: `${head} · sending · ${artnetStats.frames} frames so far`, fg: '#6ee7b7' };
  return { text: `${head} · ${artnetStats.frames ? `idle after ${artnetStats.frames} frames` : 'idle'} — goes out while the song plays`, fg: '#8a90a0' };
}
