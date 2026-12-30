/**
 * UNREAL BRIDGE [0.41.0] — the protocol's constants, types and pure helpers, shared by the page and read by the native
 * host's contract (docs/UNREAL_BRIDGE_PROTOCOL.md; the native side is cpp/juce_app/src/UnrealBridgeServer.*).
 *
 * StruKture listens (TCP 47930 by default), Unreal connects; a UDP beacon on 47939 lists every StruKture on the show
 * network. The page talks to the native server only through the functions of UNREAL_NATIVE, each gated with
 * hasNativeFunction, and polls `unrealBridgeStatus` (no WebView events: one is lost while the view is hidden).
 *
 * No store and no engine import in here: the panel, its store, the feed, SHOW CHECK and the MCP tools all code against
 * this file, never against each other.
 */
import { hasNativeFunction, isNative } from '@/bridge/juce';

/** BAKE's frame rates. Here, beside no import of the engine: the two bridges' stores read it while they are made (bridgeStore.ts). */
export const UNREAL_FPS_CHOICES = ['project', '23.976', '24', '25', '29.97', '29.97 DF', '30', '48', '50', '59.94', '60'] as const;

export const UNREAL_PROTOCOL = 1;
export const UNREAL_BRIDGE_DEFAULT_PORT = 47930;
export const UNREAL_BEACON_PORT = 47939;
/** an Unreal is `connected` while its last hello is this recent (seconds) */
export const UNREAL_HEARD_SEC = 3;
/** the page never builds a bigger lanes body (the native host refuses one over 16 MiB) */
export const UNREAL_LANES_BODY_MAX_BYTES = 4 * 1048576;
/** the panel's rows a model can point at (`show {unrealRow}`) */
export const UNREAL_ROWS = ['connection', 'live', 'bindings', 'create', 'bake'] as const;
export type UnrealRow = (typeof UNREAL_ROWS)[number];

// ---------- the token ----------

/** Crockford's base 32: no I, L, O or U. */
export const UNREAL_TOKEN_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const TOKEN_RE = /^[0-9A-HJKMNP-TV-Z]{20}$/;

/** The token's normalised form: upper-cased, `-`, space and `_` removed, O → 0, I and L → 1 (the native rule, byte for byte). */
export function normalizeUnrealToken(s: string): string {
  return String(s ?? '').toUpperCase().replace(/[- _]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
}

/** Exactly 20 characters of the alphabet (a normalised token). */
export function isUnrealToken(normalized: string): boolean {
  return TOKEN_RE.test(normalized);
}

/** `XXXX-XXXX-XXXX-XXXX-XXXX`: groups of four. */
export function formatUnrealToken(normalized: string): string {
  return (String(normalized ?? '').match(/.{1,4}/g) ?? []).join('-');
}

/** Every group but the last as bullets: `••••-••••-••••-••••-ZB8R` — what the panel shows until 👁 SHOW. */
export function maskUnrealToken(formatted: string): string {
  const groups = String(formatted ?? '').split('-');
  if (groups.length < 2) return groups[0] ? '•'.repeat(Math.max(0, groups[0].length - 4)) + groups[0].slice(-4) : '';
  return [...groups.slice(0, -1).map((g) => '•'.repeat(g.length)), groups[groups.length - 1]].join('-');
}

/** What MCP answers show of a token: `…` and its last four characters — never the token. */
export function unrealTokenHint(formatted: string): string {
  const s = String(formatted ?? '').replace(/-/g, '');
  return s ? `…${s.slice(-4)}` : '';
}

// ---------- the port ----------

/**
 * Why a bridge port cannot be used, said after `port <n> not taken: ` — '' when it is fine. Every port another part
 * of StruKture (or what runs beside it on a show computer) listens on is refused, and always the beacon's.
 */
export function unrealPortProblem(port: number): string {
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1024 || port > 65535) return 'a port is a whole number from 1024 to 65535';
  if (port >= 47410 && port <= 47419) return 'the MCP server uses 47410 to 47419';
  if (port >= 47420 && port <= 47429) return 'the NETWORK VIEWER uses 47420 to 47429';
  if (port >= 47440 && port <= 47449) return 'the WEB REMOTE uses 47440 to 47449';
  if (port === 47910) return 'the NOTCH BRIDGE uses 47910';
  if (port === UNREAL_BEACON_PORT) return "the bridge's beacon uses 47939";
  if (port === 47940) return 'the TouchDesigner link uses 47940';
  // BACKUP STRUKTURE [0.43.0]: its TCP port and the heartbeat's UDP port (Settings › UNREAL BRIDGE also refuses a pair set
  // elsewhere; backupPortProblem never refuses this one, the BACKUP's own)
  if (port === 47950 || port === 47959) return 'the BACKUP uses 47950 and 47959';
  // SHOTZ BRIDGE [0.51.0]: its TCP port and the one kept for its beacon (a SHOTZ port moved off 47970 is checked on its own side)
  if (port === 47970 || port === 47979) return 'the SHOTZ BRIDGE uses 47970 (47979 is kept for it)';
  // BLENDER BRIDGE [0.72.0]: its TCP port and its beacon's (bridgePortProblem lets that bridge itself take 47980)
  if (port === 47980 || port === 47989) return 'the BLENDER BRIDGE uses 47980 and 47989';
  if (port === 8000) return "Unreal Editor's own MCP server uses 8000";
  if (port === 30010 || port === 30020) return "Unreal's Remote Control uses 30010 and 30020";
  if (port >= 41000 && port <= 41003) return 'nDisplay uses 41000 to 41003';
  if (port === 6454) return 'Art-Net uses 6454';
  if ((port >= 50000 && port <= 50002) || port === 12523) return 'DECK SYNC (Pro DJ Link) uses 50000 to 50002 and 12523';
  if (port === 51337) return 'StageLinQ uses 51337';
  if (port === 8722) return "AudioSlice's API uses 8722";
  return '';
}

// ---------- the network ----------

/** The adapter the bridge listens on: '' = not chosen yet (the bridge cannot start), 'all', '127.0.0.1' or an IPv4 of this computer. */
export type UnrealIface = '' | 'all' | '127.0.0.1' | string;
export type UnrealInterfaceKind = 'ethernet' | 'wifi' | 'virtual' | 'other';
/** Windows' network category of the chosen adapter ('' elsewhere or unknown). */
export type UnrealNetworkCategory = '' | 'public' | 'private' | 'domain';
export type UnrealErrorCode = '' | 'port-in-use' | 'port-reserved' | 'interface-missing' | 'listen-failed' | 'no-interface';
export type UnrealRefusalCode = 'auth' | 'auth-timeout' | 'auth-wait' | 'auth-network' | 'version' | 'busy' | 'too-big' | 'bad-json';

/** One adapter of this computer, as `unrealBridgeInterfaces` lists it (loopback left out). */
export interface UnrealInterface {
  name: string;
  address: string;
  prefix: number;
  broadcast: string;
  kind: UnrealInterfaceKind;
  /** '' = no gateway (a show switch usually has none) */
  gateway: string;
  /** 169.254.x.x: a direct cable */
  linkLocal: boolean;
  /** wired, no gateway, not virtual: the one the bridge prefills */
  suggested: boolean;
}

// ---------- status (unrealBridgeStatus) ----------

export type UnrealLiveCause = 'operator' | 'startup' | 'bridge';
export type UnrealLastExit = 'first' | 'clean' | 'unclean' | 'unclean-live';
export type UnrealRole = 'primary' | 'watcher';
export type UnrealEventLevel = 'info' | 'warn' | 'error';

/** The client's clock fit (its heartbeat hello's `clock`). */
export interface UnrealClock { offsetMs: number; rttMs: number; samples: number }

/** One paired Unreal: what its latest heartbeat hello says, and how StruKture sees the connection. Host text is for the panel only. */
export interface UnrealConnection {
  /** the server's connection number */
  id: number;
  clientId: string;
  role: UnrealRole;
  /** a test client (scripts/unreal_bridge_fake.py): never promoted, counted or stamped; the panel says TEST CLIENT */
  fake: boolean;
  /** the peer's address */
  address: string;
  /** the adapter address it arrived on */
  via: string;
  host: string;
  app: string;
  plugin: string;
  engine: string;
  os: string;
  project: string;
  level: string;
  /** changes on a level load or edit (the panel then says RE-READ) */
  levelVersion: string;
  /** editor, pie, game or ndisplay */
  mode: string;
  pairedAgoSec: number;
  helloAgoSec: number;
  /** a hello in the last UNREAL_HEARD_SEC */
  connected: boolean;
  /** the plugin applies the lanes now */
  live: boolean;
  /** the plugin's Follow is on */
  following: boolean;
  playing: boolean;
  song: string;
  lanesVersion: string;
  moodsVersion: string;
  applied: number;
  /** StruKture lane ids whose actor is not in the level */
  missing: string[];
  problems: number;
  /** the health of the feed: each new transport against the plugin's own extrapolation (ms) */
  feedErrMs: number | null;
  /** how far what Unreal applied was from what StruKture's speakers played then (ms); null unless both play the same song */
  appliedErrMs: number | null;
  /** ms since the game thread last applied values */
  appliedAgoMs: number | null;
  fps: number | null;
  clock: UnrealClock | null;
  bindingsRev: number;
  /** bytes waiting to be written to it */
  queuedBytes: number;
}

export interface UnrealBeaconStatus {
  on: boolean;
  running: boolean;
  port: number;
  periodSec: number;
  sent: number;
  targets: string[];
  error: string;
  /** the Mac's first 10 s: macOS has not answered the Local Network prompt yet */
  waitingForPermission: boolean;
}

export interface UnrealLanesStatus {
  keysVersion: string;
  bakedVersion: string;
  moodsVersion: string;
  song: string;
  bytes: number;
  bakedBytes: number;
  error: string;
}

export interface UnrealTransportStatus {
  seq: number;
  playing: boolean;
  positionSec: number;
  rate: number;
  song: string;
  pushAgoSec: number;
  lastLagMs: number;
  /** the page's performance.now() is mapped onto StruKture's steady clock (unrealBridgeClock) */
  clockMapped: boolean;
  /** pushes whose page time was too old to back-date with */
  clockSkew: number;
  /** the page stopped pushing for 2.5 s while playing: Unreal holds */
  stale: boolean;
}

/** The last refused connection (refusals are one event per address and code). */
export interface UnrealRefusal { address: string; code: UnrealRefusalCode | string; agoSec: number; count: number }

export type UnrealRequestType = 'inspectRequest' | 'bakeRequest' | 'bakeCancel' | 'openAsset';
export type UnrealRequestStage = 'sent' | 'progress' | 'done' | 'failed';
/** `code` on failure: timeout, disconnected, no-unreal, cancelled, stopped. A bake is `done` once any bakeReport arrived. */
export interface UnrealRequestState { id: string; type: UnrealRequestType; state: UnrealRequestStage; code: string; error: string; progress: number; stage: string; agoSec: number; rev: number }

/** `ask` [0.72.0]: BLENDER BRIDGE only — rises with each thing Blender asks StruKture to do. */
export interface UnrealRevs { inspect: number; bindings: number; bake: number; ask?: number }

/** `request` = an answer to StruKture's request; `unreal` = sent unasked (a level change, a bake from the plugin's own UI). */
export type UnrealOrigin = 'request' | 'unreal' | 'blender';

/** `fake` in a summary: a TEST CLIENT sent it — SHOW CHECK never counts it and BAKE never stamps it. */
export interface UnrealInspectSummary { id: string | null; origin: UnrealOrigin; fake: boolean; ok: boolean; actors: number; properties: number; truncated: boolean; bytes: number; agoSec: number }
export interface UnrealBindingsSummary { rev: number; fake: boolean; rows: number; ok: number; noActor: number; problem: number; noKeys: number; unbound: number; lanesVersion: string; song: string; agoSec: number }
export interface UnrealBakeSummary { id: string | null; origin: UnrealOrigin; fake: boolean; ok: boolean; code: string; assetPath: string; worstError: number | null; notes: number; lanesVersion: string; moods: string; audioIncluded: boolean; agoSec: number }
export interface UnrealSummaries { inspect: UnrealInspectSummary | null; bindings: UnrealBindingsSummary | null; bake: UnrealBakeSummary | null }

export interface UnrealAudioOffered { song: string; name: string; size: number }
export interface UnrealAudioTransfer { id: string; song: string; sent: number; size: number; state: string }
export interface UnrealAudioStatus { offered: UnrealAudioOffered[]; transfer: UnrealAudioTransfer | null }

/** One native LOG event: the page logs each once under `unreal`. */
export interface UnrealEvent { seq: number; level: UnrealEventLevel; text: string }

export interface UnrealCounters {
  accepted: number; refused: number; badLines: number; transportSent: number; transportReplaced: number;
  timeReplies: number; timeDropped: number; lanesParts: number; bytesIn: number; bytesOut: number;
}

/** What `unrealBridgeStatus` (and start, stop, new token, set token) answers — scripts/tests/unreal_bridge_status.json holds one with every key. */
export interface UnrealBridgeStatus {
  running: boolean;
  port: number;
  interface: UnrealIface;
  interfaceName: string;
  interfaceKind: UnrealInterfaceKind | '';
  interfaceCategory: UnrealNetworkCategory;
  allowRouted: boolean;
  /** `address:port` of every listener */
  listening: string[];
  /** the addresses an Unreal can reach it at */
  addresses: string[];
  /** this computer's name */
  host: string;
  error: string;
  errorCode: UnrealErrorCode;
  session: string;
  /** the formatted token, for the page alone — MCP output drops it (unreal_status shows unrealTokenHint) */
  token: string;
  tokenId: string;
  tokenFiles: string[];
  tokenError: string;
  /** `unclean-live`: the last run stopped with TEST LIVE on — the panel offers TEST LIVE AGAIN */
  lastExit: UnrealLastExit;
  live: boolean;
  liveCause: UnrealLiveCause;
  /** audio is refused while this is on (ROUTING streams, a timecode output or Resolume arm is live, or the transport plays) */
  showRunning: boolean;
  project: string;
  pageStale: boolean;
  beacon: UnrealBeaconStatus;
  lanes: UnrealLanesStatus;
  transport: UnrealTransportStatus;
  /** the Unreal that drives the panel */
  primary: UnrealConnection | null;
  watchers: UnrealConnection[];
  /** connections that have not paired yet */
  pending: number;
  lastRefused: UnrealRefusal | null;
  requests: UnrealRequestState[];
  revs: UnrealRevs;
  summaries: UnrealSummaries;
  audio: UnrealAudioStatus;
  /** at most 200 with seq > the asked one, from a ring of 1000 */
  events: UnrealEvent[];
  eventSeq: number;
  /** events that fell out of the ring unread */
  eventsDropped: number;
  counters: UnrealCounters;
}

/**
 * Every key path of a status, top level and nested: `a.b` for an object's member, `a[].b` for a member of every
 * element of an array of objects (an array of strings or an empty array is just `a`). The golden test checks both
 * ways against scripts/tests/unreal_bridge_status.json; unrealStatusKeyPaths reads the same paths out of any object.
 */
export const UNREAL_STATUS_KEYS: readonly string[] = Object.freeze([
  'running', 'port', 'interface', 'interfaceName', 'interfaceKind', 'interfaceCategory', 'allowRouted',
  'listening', 'addresses', 'host', 'error', 'errorCode', 'session', 'token', 'tokenId', 'tokenFiles', 'tokenError',
  'lastExit', 'live', 'liveCause', 'showRunning', 'project', 'pageStale',
  'beacon', 'beacon.on', 'beacon.running', 'beacon.port', 'beacon.periodSec', 'beacon.sent', 'beacon.targets', 'beacon.error', 'beacon.waitingForPermission',
  'lanes', 'lanes.keysVersion', 'lanes.bakedVersion', 'lanes.moodsVersion', 'lanes.song', 'lanes.bytes', 'lanes.bakedBytes', 'lanes.error',
  'transport', 'transport.seq', 'transport.playing', 'transport.positionSec', 'transport.rate', 'transport.song', 'transport.pushAgoSec',
  'transport.lastLagMs', 'transport.clockMapped', 'transport.clockSkew', 'transport.stale',
  'primary', 'primary.id', 'primary.clientId', 'primary.role', 'primary.fake', 'primary.address', 'primary.via', 'primary.host', 'primary.app',
  'primary.plugin', 'primary.engine', 'primary.os', 'primary.project', 'primary.level', 'primary.levelVersion', 'primary.mode',
  'primary.pairedAgoSec', 'primary.helloAgoSec', 'primary.connected', 'primary.live', 'primary.following', 'primary.playing', 'primary.song',
  'primary.lanesVersion', 'primary.moodsVersion', 'primary.applied', 'primary.missing', 'primary.problems', 'primary.feedErrMs',
  'primary.appliedErrMs', 'primary.appliedAgoMs', 'primary.fps', 'primary.clock', 'primary.clock.offsetMs', 'primary.clock.rttMs',
  'primary.clock.samples', 'primary.bindingsRev', 'primary.queuedBytes',
  'watchers', 'pending',
  'lastRefused', 'lastRefused.address', 'lastRefused.code', 'lastRefused.agoSec', 'lastRefused.count',
  'requests', 'requests[].id', 'requests[].type', 'requests[].state', 'requests[].code', 'requests[].error', 'requests[].progress',
  'requests[].stage', 'requests[].agoSec', 'requests[].rev',
  'revs', 'revs.inspect', 'revs.bindings', 'revs.bake',
  'summaries', 'summaries.inspect', 'summaries.inspect.id', 'summaries.inspect.origin', 'summaries.inspect.fake', 'summaries.inspect.ok', 'summaries.inspect.actors',
  'summaries.inspect.properties', 'summaries.inspect.truncated', 'summaries.inspect.bytes', 'summaries.inspect.agoSec',
  'summaries.bindings', 'summaries.bindings.rev', 'summaries.bindings.fake', 'summaries.bindings.rows', 'summaries.bindings.ok', 'summaries.bindings.noActor',
  'summaries.bindings.problem', 'summaries.bindings.noKeys', 'summaries.bindings.unbound', 'summaries.bindings.lanesVersion',
  'summaries.bindings.song', 'summaries.bindings.agoSec',
  'summaries.bake', 'summaries.bake.id', 'summaries.bake.origin', 'summaries.bake.fake', 'summaries.bake.ok', 'summaries.bake.code', 'summaries.bake.assetPath',
  'summaries.bake.worstError', 'summaries.bake.notes', 'summaries.bake.lanesVersion', 'summaries.bake.moods', 'summaries.bake.audioIncluded',
  'summaries.bake.agoSec',
  'audio', 'audio.offered', 'audio.offered[].song', 'audio.offered[].name', 'audio.offered[].size',
  'audio.transfer', 'audio.transfer.id', 'audio.transfer.song', 'audio.transfer.sent', 'audio.transfer.size', 'audio.transfer.state',
  'events', 'events[].seq', 'events[].level', 'events[].text', 'eventSeq', 'eventsDropped',
  'counters', 'counters.accepted', 'counters.refused', 'counters.badLines', 'counters.transportSent', 'counters.transportReplaced',
  'counters.timeReplies', 'counters.timeDropped', 'counters.lanesParts', 'counters.bytesIn', 'counters.bytesOut',
]);

/** The key paths of any JSON value, spelled as UNREAL_STATUS_KEYS spells them (objects `a.b`, arrays of objects `a[].b`). */
export function unrealStatusKeyPaths(value: unknown, prefix = ''): string[] {
  const out: string[] = [];
  const walk = (v: unknown, at: string) => {
    if (Array.isArray(v)) {
      const seen = new Set<string>();
      for (const el of v) if (el && typeof el === 'object' && !Array.isArray(el)) for (const k of Object.keys(el)) if (!seen.has(k)) {
        seen.add(k);
        const p = `${at}[].${k}`;
        out.push(p);
        walk((el as Record<string, unknown>)[k], p);
      }
      return;
    }
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) {
      const p = at ? `${at}.${k}` : k;
      out.push(p);
      walk(x, p);
    }
  };
  walk(value, prefix);
  return out;
}

// ---------- what the page pushes and asks ----------

/** `unrealBridgeStart`'s one argument. */
export interface UnrealStartOptions { port: number; interface: UnrealIface; interfaceName: string; beacon: boolean; allowRouted: boolean; project: string; live: boolean }

/**
 * The transport push (`unrealBridgeTransport`): `positionSec` is the heard position while playing (the engine's while
 * paused); `holdSec` (playing, one output latency after a play, a seek or a loop wrap): `positionSec` is the target, heard
 * only that long after the reading — the native side holds there until then; `pageMonoSec` the reading's time on
 * StruKture's steady clock through the page's clock map (absent until mapped; a push read up to 2.5 s before it arrived
 * is back-dated by all of it); `streaming` = routingStreaming(playing); `cause` is information only (the native host
 * detects its own kicks).
 */
export interface UnrealTransportPush { positionSec: number; holdSec?: number; playing: boolean; rate: number; durationSec: number; loopEnabled: boolean; loopStartSec: number; loopEndSec: number; song: { id: string; name: string } | null; pageMonoSec?: number; pageWallMs: number; streaming: boolean; cause: string }

/** `unrealBridgeSetLanes` / `unrealBridgeSetMoods` answer. */
export interface UnrealSetResult { ok: boolean; bytes: number; error?: 'too-big' | 'newline' | 'empty' | string }

/** A song whose audio the primary may ask for (`unrealBridgeOfferAudio`, at most 8): the file is sent only when its size and SHA-256 are these. */
export interface UnrealOffer { song: string; path: string; sha256: string; size: number; name: string }

/** `unrealBridgeRequest` bodies, by type (ids are the server's: `u` + a counter). */
export interface UnrealInspectRequestBody { filter: string; maxProperties: number }
export type UnrealStartAt = 'song' | 'timecode';
export type UnrealBakeMoods = 'baked' | 'none-up' | 'raw';
export interface UnrealBakeAudio { sha256: string; size: number; name: string; ext: string; channel: 'stereo' }
export interface UnrealBakeRequestBody {
  song: { id: string; name: string };
  /** the baked body's `v…` version, flushed to the primary just before */
  lanesVersion: string;
  keysVersion: string;
  moodsVersion: string;
  /** ^[A-Za-z0-9_-]{1,64}$ */
  assetName: string;
  fps: number;
  fpsRational: [number, number];
  dropFrame: boolean;
  startAt: UnrealStartAt;
  tcOffset: string;
  tcOffsetSec: number;
  includeAudio: boolean;
  audio: UnrealBakeAudio | null;
  replace: boolean;
  expect: { assetPath: string; revision: string } | null;
  tolerance: number;
  moods: UnrealBakeMoods;
}
export interface UnrealBakeCancelBody { bake: string }
export interface UnrealOpenAssetBody { assetPath: string }
export type UnrealRequestBody = UnrealInspectRequestBody | UnrealBakeRequestBody | UnrealBakeCancelBody | UnrealOpenAssetBody;
export type UnrealRequestError = 'no-unreal' | 'busy' | 'unknown-type' | 'bad-body';
export type UnrealRequestResult = { ok: true; id: string } | { ok: false; code: UnrealRequestError | string; error: string };

/** `unrealBridgeTake`: the data inline (≤ 256 KiB), or the file route for a bigger one. */
export type UnrealTakeKind = 'inspect' | 'bindings' | 'bake';
export type UnrealTake<T> = { ok: true; kind: string; id: string; data: T } | { ok: true; kind: string; id: string; url: string; bytes: number } | { ok: false; error: string };

// ---------- what the primary answers (taken with unrealBridgeTake) ----------

export interface UnrealInspectProperty {
  name: string;
  path: string;
  type: 'float' | 'int' | 'bool' | 'enum' | string;
  value: unknown;
  /** Unreal's own slider limits, or null */
  lo: number | null;
  hi: number | null;
  /** the plugin's suggested range, or null */
  suggested: [number, number] | null;
  integer: boolean;
  keyable: boolean;
  units: string;
  /** the actor has this property name in two components: CREATE LANES names `Actor › Component › Property` */
  ambiguous: boolean;
  note: string;
}
export interface UnrealInspectComponent { name: string; class: string; root: boolean; properties: UnrealInspectProperty[] }
export interface UnrealInspectActor {
  name: string;
  /** the actor as the Outliner shows it — what lane names use */
  label: string;
  class: string;
  path: string;
  mobility: 'Static' | 'Stationary' | 'Movable' | string;
  hidden: boolean;
  components: UnrealInspectComponent[];
}
export interface UnrealInspect {
  id: string | null;
  ok: boolean;
  error?: string;
  project: string;
  level: string;
  levelVersion: string;
  truncated: boolean;
  propertiesListed: number;
  propertiesMatching: number;
  actors: UnrealInspectActor[];
  origin?: UnrealOrigin;
}

export type UnrealBindingStatus = 'ok' | 'no-actor' | 'problem' | 'no-keys' | 'unbound';
export type UnrealRangeFrom = 'name' | 'group' | 'explicit' | 'suggested' | 'default';
export interface UnrealBindingRow {
  laneId: string;
  lane: string;
  target: string;
  actor: string;
  component: string | null;
  property: string;
  lo: number;
  hi: number;
  rangeFrom: UnrealRangeFrom | string;
  integer: boolean;
  groupId: string | null;
  status: UnrealBindingStatus | string;
  /** the value applied, in the property's units, or null */
  value: number | null;
  note: string;
}
export interface UnrealBindings { rev: number; song: string; lanesVersion: string; rows: UnrealBindingRow[] }

export type UnrealBakeCode = 'exists' | 'cancelled' | 'no-lanes' | 'stale-lanes' | 'no-level' | 'busy' | 'audio-failed' | 'error';
export interface UnrealBakeExisting { songId: string; songName: string; project: string; bakedAt: string; lanesVersion: string; editedInSequencer: boolean; revision: string }
export interface UnrealBakeLane { laneId: string; lane: string; target: string; laneKeys: number; unrealKeys: number; maxError: number; atSec: number; selfCheck: string }
export interface UnrealBakeReport {
  id: string | null;
  ok: boolean;
  code?: UnrealBakeCode | string;
  message?: string;
  assetPath?: string;
  revision?: string;
  existing?: UnrealBakeExisting;
  lanesVersion?: string;
  fps?: [number, number];
  frames?: number;
  startTimecode?: string;
  seconds?: number;
  moods?: UnrealBakeMoods | string;
  audio?: { included: boolean; assetPath?: string; sha256?: string } | null;
  worst?: { laneId: string; maxError: number; atSec: number } | null;
  lanes?: UnrealBakeLane[];
  skipped?: { laneId: string; lane: string; why: string }[];
  selfCheck?: { frames: number; maxError: number; atSec: number; passed: boolean; reference: string } | null;
  notes?: string[];
  origin?: UnrealOrigin;
}

// ---------- the native functions ----------

/** The page ↔ native contract: every function the page may call, each gated with hasNativeFunction. */
export const UNREAL_NATIVE = ['unrealBridgeStart', 'unrealBridgeStop', 'unrealBridgeStatus', 'unrealBridgeSetLive', 'unrealBridgeSetInfo', 'unrealBridgeTransport', 'unrealBridgeSetLanes', 'unrealBridgeSetMoods', 'unrealBridgeOfferAudio', 'unrealBridgeRequest', 'unrealBridgeTake', 'unrealBridgeNewToken', 'unrealBridgeSetToken', 'unrealBridgeInterfaces', 'unrealBridgeClock', 'unrealBridgeClearLockouts'] as const;
export type UnrealNativeFunction = (typeof UNREAL_NATIVE)[number];

/** Whether this page can reach the bridge, and why not. */
export function unrealBridgeAvailable(): { ok: boolean; reason: string } {
  if (!isNative()) return { ok: false, reason: 'The UNREAL BRIDGE runs in the StruKture desktop app.' };
  if (!hasNativeFunction('unrealBridgeStart')) return { ok: false, reason: 'This StruKture host has no UNREAL BRIDGE — it is an older build; update StruKture.' };
  return { ok: true, reason: '' };
}
