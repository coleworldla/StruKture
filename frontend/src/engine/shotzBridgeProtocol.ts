/**
 * SHOTZ BRIDGE [0.51.0] — the protocol's constants, types and pure helpers on the page (docs/SHOTZ_BRIDGE_PROTOCOL.md; the
 * native side is cpp/juce_app/src/ShotzBridgeServer.*). StruKture listens (TCP 47970, THIS COMPUTER ONLY by default),
 * SHOTZ connects. The page talks to the native server only through the functions of SHOTZ_NATIVE, each gated with
 * hasNativeFunction, and polls `shotzBridgeStatus`.
 *
 * No store and no engine import in here (the UNREAL BRIDGE's port table aside, itself import-free): the feed, the link,
 * Settings › SHOTZ BRIDGE and SHOW CHECK code against this file, never against each other.
 */
import { hasNativeFunction, isNative } from '@/bridge/juce';
import { unrealPortProblem } from './unrealProtocol';

export const SHOTZ_PROTOCOL = 1;
export const SHOTZ_BRIDGE_DEFAULT_PORT = 47970;
/** kept for a beacon one day (protocol 1 has none): refused as a bridge port */
export const SHOTZ_RESERVED_PORT = 47979;
/** the status poll while the switch is on or the bridge runs */
export const SHOTZ_STATUS_POLL_MS = 500;
/** a start that can clear by itself is tried again this often while the switch is on (the native side never retries) */
export const SHOTZ_START_RETRY_MS = 5000;
export const SHOTZ_RETRY_START_CODES: readonly string[] = ['interface-missing', 'port-in-use', 'listen-failed'];
/** the feed's tick, and its keep-alive: a push at least this often while playing (SHOTZ holds on pushAgeMs at 800 ms), paused */
export const SHOTZ_TICK_MS = 50;
export const SHOTZ_KEEPALIVE_PLAYING_MS = 200;
export const SHOTZ_KEEPALIVE_PAUSED_MS = 1000;
/** changes waiting for their turn beyond this (no call has completed for a long time): only the newest is kept */
export const SHOTZ_MAX_QUEUED_CHANGES = 32;
export const SHOTZ_SHOW_DEBOUNCE_MS = 250;
export const SHOTZ_SHOW_MAX_SONGS = 500;
export const SHOTZ_INFO_CHECK_MS = 1000;
/** a SHOTZ is `connected` while its last hello is this recent (seconds) */
export const SHOTZ_HEARD_SEC = 3;
/** the clock map: a ping slower than this says too little about when the host read it */
export const SHOTZ_CLOCK_MAX_RTT_MS = 50;
export const SHOTZ_CLOCK_MAP_MS = 10000;

export const SHOTZ_NATIVE = ['shotzBridgeStart', 'shotzBridgeStop', 'shotzBridgeStatus', 'shotzBridgeTransport', 'shotzBridgeSetShow', 'shotzBridgeSetInfo',
  'shotzBridgeNewToken', 'shotzBridgeSetToken', 'shotzBridgeToken', 'shotzBridgeClearLockouts', 'shotzBridgeClock'] as const;
export type ShotzNativeFunction = (typeof SHOTZ_NATIVE)[number];

// ---------- device prefs (persist/prefs.ts keeps them; never in a .struk, BACKUP copies none) ----------

/** Settings › SHOTZ BRIDGE on this device: the switch, the port, the network ('127.0.0.1', 'all' or an adapter's address), its name, routed computers. */
export interface ShotzBridgePrefs { on: boolean; port: number; iface: string; ifaceName: string; allowRouted: boolean }

// ---------- the pushes (the page -> native contract, WebBridge.h) ----------

export type ShotzCause = 'start' | 'tick' | 'play' | 'pause' | 'seek' | 'scrub' | 'loop' | 'song' | 'rate';
export interface ShotzSongRef { id: string; name: string; sha256: string | null; setIndex: number }
export interface ShotzIncomingRef { id: string; name: string; sha256: string | null; failed: boolean }

/** one playhead push: each change its own, in order (pushSeq rising by one; feedId new at every feed start) */
export interface ShotzTransportPush {
  pushSeq: number;
  feedId: string;
  positionSec: number;
  /** the target is heard only this long after the reading (a play, a seek, a loop wrap): monoSec is then, ahead */
  holdSec?: number;
  playing: boolean;
  rate: number;
  rateV: number;
  durationSec: number;
  loopEnabled: boolean;
  loopStartSec: number;
  loopEndSec: number;
  song: ShotzSongRef | null;
  /** the song being switched in (and whether its activation ended without the engine taking it) */
  incoming: ShotzIncomingRef | null;
  switching: boolean;
  /** the reading's time on StruKture's steady clock (left out until the clock is mapped) */
  pageMonoSec?: number;
  pageWallMs: number;
  /** the music output's latency as the page measures it (engine position − heard position, ÷ rate), null until measured */
  outputLatencyMs: number | null;
  cause: ShotzCause;
}

export interface ShotzShowSong { id: string; sha256: string | null; name: string; durationSec: number | null; tcOffset: string; tcOffsetSec: number; rev: number }
/** protocol 10.2 without `rev` (the native side numbers it) */
export interface ShotzShowPush {
  name: string; path: string; dirty: boolean; savedAtMs: number;
  fps: string; fpsRational: [number, number]; df: boolean; tcLeadMs: number; tcStop: 'hold' | 'silent';
  active: string | null; songs: ShotzShowSong[]; truncated?: true;
}
export interface ShotzInfoPush { pluginPresent: boolean; pluginOn: boolean; project: string }

// ---------- the host's status (ShotzBridgeServer::status) ----------

export interface ShotzInterface { name: string; address: string; prefix: number; broadcast: string; kind: string; gateway: string; linkLocal: boolean; suggested: boolean }
export interface ShotzConnection {
  id: number; clientId: string; address: string; via: string; port: number; host: string; app: string; version: string; show: string;
  fake: boolean; feeder: boolean; asksFeed: boolean; pairedAgoSec: number; helloAgoSec: number | null; connected: boolean;
  follow: { state: string; thisComputer: boolean; why: string; songId: string; errMs: number | null } | null;
  clock: { offsetMs: number | null; rttMs: number | null; samples: number | null };
  statusPerSec: number; statusIn: number; cuts: number; noDelay: boolean; queuedBytes: number;
}
export interface ShotzStatusIn { lines: number; msgs: number; dropped: number; notFeeder: number; bad: number; overCap: number }
export interface ShotzBridgeStatus {
  running: boolean; port: number; interface: string; interfaceName: string; interfaceKind: string; interfaceCategory: string; adapterDown: boolean;
  allowRouted: boolean; listening: string[]; addresses: string[]; host: string; error: string; errorCode: string; session: string;
  tokenTail: string; tokenId: string; tokenFiles: string[]; tokenError: string; computerId: string; project: string;
  role: { role: string; from: string; epoch: number; claimsTerm: boolean; held: boolean; serves: 'transport' | 'mirror'; cause: string; designation: string | null };
  transport: { seq: number; state: string; playing: boolean; positionSec: number; song: string | null; sha256: string | null; incoming: string | null; failed: boolean;
    pushAgoSec: number | null; lagMs: number | null; outputLatencyMs: number | null; clockSkew: number; pushesDropped: number; pushGaps: number; stale: boolean };
  show: { rev: number; bytes: number; error: string };
  plugin: { present: boolean; on: boolean };
  connections: ShotzConnection[];
  pending: number;
  feeder: { id: number; host: string; fake: boolean } | null;
  lastRefused: { address: string; code: string; agoSec: number; count: number } | null;
  statusIn: ShotzStatusIn;
  events: { seq: number; level: string; text: string }[];
  eventSeq: number;
  eventsDropped: number;
  counters: Record<string, number>;
}

/** The desktop app with a host that has the bridge — else why not. */
export function shotzBridgeAvailable(): { ok: boolean; reason: string } {
  if (!isNative()) return { ok: false, reason: 'The SHOTZ BRIDGE runs in the StruKture desktop app.' };
  if (!hasNativeFunction('shotzBridgeStart')) return { ok: false, reason: 'This StruKture host has no SHOTZ BRIDGE — it is an older build; update StruKture.' };
  return { ok: true, reason: '' };
}

/** A port another part of StruKture is set to, and who: refused as well (the native side refuses the same list at start). */
export interface ShotzPortUse { port: number; owner: string }

/**
 * Why the bridge cannot use a port, said after `port <n> not taken: ` — '' when it is fine (protocol 3): every port the
 * UNREAL BRIDGE refuses but this bridge's own 47970, the UNREAL BRIDGE's 47930 and 47939, 47979, OSC INCOMING's 9010,
 * the ports SHOTZ itself uses on a shared computer, then the ports the rest of StruKture is set to (`inUse`).
 */
export function shotzBridgePortProblem(port: number, inUse: readonly ShotzPortUse[] = []): string {
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1024 || port > 65535) return 'a port is a whole number from 1024 to 65535';
  if (port === 47930 || port === 47939) return 'the UNREAL BRIDGE uses 47930 and 47939';
  if (port === SHOTZ_RESERVED_PORT) return 'the SHOTZ BRIDGE keeps 47979 for a beacon';
  if (port !== SHOTZ_BRIDGE_DEFAULT_PORT) {
    const other = unrealPortProblem(port);
    if (other) return other;
  }
  if (port === 9010) return 'OSC INCOMING uses 9010';
  if (port >= 7420 && port <= 7430) return 'SHOTZ\'s operator server uses 7420 to 7430';
  if (port === 31004) return 'SHOTZ uses 31004 for Panasonic camera notifications';
  if (port === 9110) return 'SHOTZ listens for StruKture\'s TIME stream on 9110';
  if (port === 9120) return 'StruKture\'s SHOTZ plugin listens on 9120';
  const used = inUse.find((u) => u.port === port);
  return used ? used.owner : '';
}

/** What Settings shows of the token: bullets and its last four characters. */
export function maskShotzToken(tail: string): string {
  return tail ? `••••-••••-••••-••••-${tail}` : '';
}

/** A refusal code as the status line says it. */
export function shotzRefusalText(code: string): string {
  switch (code) {
    case 'auth': return 'wrong token';
    case 'auth-wait': return 'too many wrong tokens — ignored for 60 s';
    case 'auth-network': return 'not on the show network';
    case 'auth-timeout': return 'did not finish pairing';
    case 'busy': return '4 SHOTZ connected already';
    case 'version': return 'another protocol';
    case 'too-big': return 'a line too long';
    case 'bad-json': return 'not JSON StruKture can read';
    default: return code;
  }
}
