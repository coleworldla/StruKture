/**
 * BACKUP STRUKTURE [0.43.0] — the page ↔ native contract of the pair: its constants, every native answer, every inbox
 * message the host posts and every page message the page sends, and the pure helpers they need. The native side is
 * cpp/juce_app/src/backup/ and WebBridgeBackup.cpp.
 *
 * Native decides LIVE / STANDBY (backup.json, the OutputGate, the peer thread); the page follows. The host reaches the
 * page through the inbox — `window.__STRUKTURE_BACKUP_IN__({monoSec, msgs})`, run by evaluateJavascript, which JUCE does
 * not drop while the WebView is hidden — with the `backupStatus` poll as the fallback; the page answers on one event
 * channel, `strukture_backup_out`, with no completions. Shipped words never say MIRROR (Settings › OSC & NETWORK has a
 * mirror of its own): the BACKUP copies the show and follows the transport. Internal names may keep `mirror`.
 *
 * Types, constants and pure helpers only: the store, the gate, the hooks and every part code against this file, never
 * against each other.
 */
import { formatUnrealToken, isUnrealToken, maskUnrealToken, normalizeUnrealToken, unrealPortProblem, unrealStatusKeyPaths, unrealTokenHint } from './unrealProtocol';

export { formatUnrealToken, isUnrealToken, maskUnrealToken, normalizeUnrealToken, unrealTokenHint };

export const BACKUP_PROTOCOL = 1;
/** every HMAC message of the pair starts `strukture-backup-1|` (native only; here for the record) */
export const BACKUP_DOMAIN = 'strukture-backup-1';
export const BACKUP_DEFAULT_TCP_PORT = 47950;
/** the heartbeat's UDP port is the TCP port + 9; both are advertised */
export const BACKUP_UDP_OFFSET = 9;
export const BACKUP_DEFAULT_UDP_PORT = BACKUP_DEFAULT_TCP_PORT + BACKUP_UDP_OFFSET;
/** the page → native event channel */
export const BACKUP_OUT_EVENT = 'strukture_backup_out';

/** The native Limits the page reads too (ms), as BackupTypes.h has them. */
export const BACKUP_LIMITS = Object.freeze({
  heartbeatMs: 50, okMs: 250, lateMs: 1000, quietMs: 3000, pageStallMs: 3000, busyGraceMs: 10000, showLostMs: 3000,
  armMs: 10000, startGraceMs: 5000, bootWindowMs: 5000, handoverLeadMs: 300, ackTimeoutMs: 250, promoteAfterMs: 20,
  verifyAfterMs: 3000, handoverToleranceMs: 20, dmxTailMs: 11000, muteAfterHoldMs: 50, beatMs: 100, inboxFlushMs: 20,
});

/** the status poll: every 500 ms, every 100 ms while the watch is quiet, due or a handover, every 250 ms while Settings › BACKUP shows */
export const BACKUP_POLL_MS = 500;
export const BACKUP_POLL_FAST_MS = 100;
export const BACKUP_POLL_SETTINGS_MS = 250;
/** the page's push: 20 Hz, and at once on a change */
export const BACKUP_PUSH_MS = 50;
/** the LIVE page's live state: on a change (at most 20 Hz) and every second */
export const BACKUP_LIVE_EVERY_MS = 1000;
/** the clock map: the minimum of the last 20 deliveries; stale after 10 s without one */
export const BACKUP_CLOCK_SAMPLES = 20;
export const BACKUP_CLOCK_STALE_MS = 10000;
/** a frame gap this long on a LIVE page makes its MIDI suspect until a fresh beat confirms LIVE (H1) */
export const BACKUP_MIDI_SUSPECT_GAP_MS = 1000;
/** two-click confirms (TAKE OVER, RECLAIM, ↻ NEW TOKEN): the second click 0.6 to 4 s after the first */
export const BACKUP_CONFIRM_MIN_MS = 600;
export const BACKUP_CONFIRM_MAX_MS = 4000;
/** 👁 SHOW TOKEN shows the whole token this long */
export const BACKUP_TOKEN_SHOW_MS = 10000;

/** The page ↔ native functions (MainComponent.cpp, bodies in WebBridgeBackup.cpp), each gated with hasNativeFunction. */
export const BACKUP_NATIVE = ['backupStatus', 'backupConfigure', 'backupNewToken', 'backupSetToken', 'backupTakeOver', 'backupInterfaces', 'backupClock', 'backupServe'] as const;
export type BackupNativeFunction = (typeof BACKUP_NATIVE)[number];

// ---------- words ----------

export type BackupDesignation = 'MAIN' | 'BACKUP';
/** native's role: `boot` (held, finding the other computer), `ambiguous` (held: nobody is sure who is LIVE), `listen` (X19:
 *  the first switch-on's 3 s listen for a MAIN, every output as it was — the page stays as it stands) */
export type BackupRole = 'off' | 'boot' | 'ambiguous' | 'standby' | 'live' | 'listen';
export type BackupWatch = 'none' | 'ok' | 'late' | 'quiet' | 'due' | 'vetoed' | 'unarmed' | 'handover';
/** what the STANDBY's watch counts: no heartbeat, the LIVE page stopped while it played, its show closed, its show network lost */
export type BackupCause = '' | 'quiet' | 'page' | 'showLost' | 'link';
/** why a role changed (BackupTypes.h Cause) */
export type BackupRoleCause = 'boot' | 'enable' | 'quiet' | 'page' | 'showLost' | 'link' | 'bye' | 'forced' | 'handover' | 'handoverFailed' | 'fenced' | 'twoLive' | 'off';
export type BackupVeto = '' | 'main-heard' | 'deaf' | 'adapter-down' | 'public';
export type BackupCompat = 'same' | 'warn' | 'refused' | 'unknown';
export type StandbyAudio = 'silent' | 'live';
/** why a STANDBY is not armed */
export type BackupArmWhyNot = '' | 'never-live' | 'not-in-sync' | 'versions' | 'show-changed' | 'page' | 'off';
export type BackupListenCode = '' | 'port-in-use' | 'no-interface' | 'interface-missing';
/** whose Art-Net timecode the Art-Net input last heard: the peer's, this computer's own, another sender's, none */
export type BackupArtnetTc = 'peer' | 'self' | 'other' | '';

// ---------- the status (backupStatus) ----------

/**
 * One path between the two computers: a local adapter (its address, and its name as `publicAdapters` names it; on a
 * routed path the address is '' and the name 'routed') and the peer's address on it. A path that never carried a heartbeat (`ageMs` null) is left out after
 * 10 s (an unused cross pair) — except from an adapter Windows files as Public that passes nothing: that one stays QUIET
 * (R3-N2), so the Public warning names it.
 */
export interface BackupPath { local: string; adapter: string; peer: string; state: 'ok' | 'quiet'; ageMs: number | null }

export interface BackupPeerStatus {
  heard: boolean; paired: boolean; designation: BackupDesignation; host: string; version: string; build: string;
  proto: number; sch: number | null; anv: number | null; ev: string | null; lf: string | null;
  role: string; epoch: number; heardAgoMs: number | null; tcpAgoMs: number | null; heardYouMs: number | null;
  pageAgeMs: number; pageHz: number; pageHidden: boolean; busy: string; playing: boolean; armed: boolean; inSync: boolean;
  sn: 0 | 1 | null; paths: BackupPath[];
  /** on the LIVE computer: what the STANDBY last reported */
  readiness: StandbyReadiness | null;
}

export interface BackupStatusEvent { seq: number; atWallMs: number; level: 'info' | 'warn'; code: string; [k: string]: unknown }

/** What `backupStatus` (and configure, the tokens) answers — scripts/tests/backup_status.json holds one (C-N's golden). */
export interface BackupStatus {
  ok: true; native: true; enabled: boolean; corrupt: boolean;
  designation: BackupDesignation; designationSet: boolean;
  /** wall ms of the last role change */
  role: BackupRole; since: number | null;
  epoch: number; term: number;
  watch: BackupWatch; quietMs: number; limitMs: number; cause: BackupCause;
  veto: BackupVeto;
  armed: boolean; armedSinceMs: number | null; armWhyNot: BackupArmWhyNot | string;
  inSync: boolean; inSyncForMs: number;
  compat: BackupCompat; compatWhy: string;
  /** the formatted token, for Settings alone (masked there); MCP never carries it */
  token: string; tokenId: string; tokenError: string;
  tcpPort: number; udpPort: number; iface: string; ifaceName: string; peerAddress: string; allowRouted: boolean;
  standbyAudio: StandbyAudio; listening: string[]; listenError: string; listenCode: BackupListenCode;
  publicAdapters: string[]; muteAvailable: boolean | null; muted: boolean; windowSpeed: 'full' | 'restart' | 'off';
  peer: BackupPeerStatus | null;
  session: { up: boolean; sinceMs: number | null; rttMs: number | null; offsetMs: number | null };
  holds: { osc: boolean; dmx: boolean; timecode: boolean; ltcNative: boolean; roles: boolean; tail: boolean };
  /** the stamp of that holds state: monotonic, a new one at every change of the holds; every beat and `holds` message carries it too */
  holdsSeq: number;
  held: { osc: number; dmx: number; timecode: number; ltcBlocks: number; midi: number; refused: number; sinceMs: number | null };
  mirror: { showId: string; rev: number; appliedRev: number; lagParts: number; lastPartAgoMs: number | null };
  files: { queued: number; doneFiles: number; totalFiles: number; bytesLeft: number; rateBps: number; current: string; lastError: string };
  lastTakeover: null | { atWallMs: number; cause: string; fromHost: string; epoch: number };
  lastReclaim: null | { atWallMs: number; by: 'this' | 'peer'; epoch: number };
  bootDecision: string; lastExit: 'first' | 'clean' | 'unclean' | 'unclean-live';
  liveness: { selfStalls: number }; rejected: { mac: number; replay: number; session: number; size: number; json: number };
  witness: { sources: { kind: string; isPeer: boolean; ageMs: number }[]; artnetTc: BackupArtnetTc; showAdapters: string[]; sn: 0 | 1 | null };
  /** the ring's entries after the seq asked for (inbox messages and events, one seq space) */
  events: BackupStatusEvent[]; eventSeq: number; eventsDropped: number;
}

/**
 * Every key path of a status, spelled as unrealStatusKeyPaths spells them (`a.b` an object's member, `a[].b` a member of
 * every element of an array of objects). The type pins each level below (a key missing or extra fails the typecheck); the
 * golden test checks the list against scripts/tests/backup_status.json both ways.
 */
const TOP: Record<keyof BackupStatus, true> = {
  ok: true, native: true, enabled: true, corrupt: true, designation: true, designationSet: true, role: true, since: true, epoch: true, term: true,
  watch: true, quietMs: true, limitMs: true, cause: true, veto: true, armed: true, armedSinceMs: true, armWhyNot: true, inSync: true, inSyncForMs: true,
  compat: true, compatWhy: true, token: true, tokenId: true, tokenError: true, tcpPort: true, udpPort: true, iface: true, ifaceName: true, peerAddress: true,
  allowRouted: true, standbyAudio: true, listening: true, listenError: true, listenCode: true, publicAdapters: true, muteAvailable: true, muted: true,
  windowSpeed: true, peer: true, session: true, holds: true, holdsSeq: true, held: true, mirror: true, files: true, lastTakeover: true, lastReclaim: true,
  bootDecision: true, lastExit: true, liveness: true, rejected: true, witness: true, events: true, eventSeq: true, eventsDropped: true,
};
const PEER: Record<keyof BackupPeerStatus, true> = {
  heard: true, paired: true, designation: true, host: true, version: true, build: true, proto: true, sch: true, anv: true, ev: true, lf: true,
  role: true, epoch: true, heardAgoMs: true, tcpAgoMs: true, heardYouMs: true, pageAgeMs: true, pageHz: true, pageHidden: true, busy: true,
  playing: true, armed: true, inSync: true, sn: true, paths: true, readiness: true,
};
const keysOf = (prefix: string, o: object): string[] => Object.keys(o).map((k) => `${prefix}.${k}`);
type Sub<K extends keyof BackupStatus> = Record<keyof NonNullable<BackupStatus[K]>, true>;
const SESSION: Sub<'session'> = { up: true, sinceMs: true, rttMs: true, offsetMs: true };
const HOLDS: Sub<'holds'> = { osc: true, dmx: true, timecode: true, ltcNative: true, roles: true, tail: true };
const HELD: Sub<'held'> = { osc: true, dmx: true, timecode: true, ltcBlocks: true, midi: true, refused: true, sinceMs: true };
const MIRROR: Sub<'mirror'> = { showId: true, rev: true, appliedRev: true, lagParts: true, lastPartAgoMs: true };
const FILES: Sub<'files'> = { queued: true, doneFiles: true, totalFiles: true, bytesLeft: true, rateBps: true, current: true, lastError: true };
const TAKEOVER: Sub<'lastTakeover'> = { atWallMs: true, cause: true, fromHost: true, epoch: true };
const RECLAIM: Sub<'lastReclaim'> = { atWallMs: true, by: true, epoch: true };
const LIVENESS: Sub<'liveness'> = { selfStalls: true };
const REJECTED: Sub<'rejected'> = { mac: true, replay: true, session: true, size: true, json: true };
const WITNESS: Sub<'witness'> = { sources: true, artnetTc: true, showAdapters: true, sn: true };
const PATH: Record<keyof BackupPath, true> = { local: true, adapter: true, peer: true, state: true, ageMs: true };
const SOURCE: Record<keyof BackupStatus['witness']['sources'][number], true> = { kind: true, isPeer: true, ageMs: true };
const EVENT = { seq: true, atWallMs: true, level: true, code: true };

export const BACKUP_STATUS_KEYS: readonly string[] = Object.freeze([
  ...Object.keys(TOP),
  ...keysOf('peer', PEER), ...keysOf('peer.paths[]', PATH),
  ...keysOf('session', SESSION), ...keysOf('holds', HOLDS), ...keysOf('held', HELD), ...keysOf('mirror', MIRROR), ...keysOf('files', FILES),
  ...keysOf('lastTakeover', TAKEOVER), ...keysOf('lastReclaim', RECLAIM), ...keysOf('liveness', LIVENESS), ...keysOf('rejected', REJECTED),
  ...keysOf('witness', WITNESS), ...keysOf('witness.sources[]', SOURCE), ...keysOf('events[]', EVENT),
]);

/** The key paths of any JSON value (unrealProtocol's walker): the golden test reads a status file with it. */
export const backupStatusKeyPaths = unrealStatusKeyPaths;

// ---------- the native functions' answers ----------

/**
 * `backupConfigure`'s one argument: only the keys that change. `pageSending` (with `enabled: true`): the page sends the
 * show itself — playing, a Web MIDI byte in the last 2 s, or its LTC sounding through an open exit — which native's own
 * recent-output test cannot see; the host ORs it in, so switching BACKUP on there holds nothing.
 */
export interface BackupConfigurePatch {
  enabled?: boolean; designation?: BackupDesignation; iface?: string; ifaceName?: string; peerAddress?: string;
  tcpPort?: number; udpPort?: number; allowRouted?: boolean; standbyAudio?: StandbyAudio; pageSending?: boolean;
}
/** a refused configure: `peer-live` (BACKUP off on a STANDBY while the LIVE peer is heard), `designation-locked` (while paired) */
export interface BackupRefusal { ok: false; code: 'peer-live' | 'designation-locked' | 'port' | 'interface-missing' | 'armed-live' | 'not-built' | string; error: string }
export type BackupStatusAnswer = BackupStatus | BackupRefusal;

export type BackupTakeOverAnswer = { ok: true; phase: 'handover' | 'live'; atMono?: number } | { ok: false; code: string; reason: string };

/** One adapter of this computer (`backupInterfaces`: the UNREAL rule plus Windows' network category). */
export interface BackupInterface {
  name: string; address: string; prefix: number; broadcast: string; kind: 'ethernet' | 'wifi' | 'virtual' | 'other';
  gateway: string; linkLocal: boolean; suggested: boolean; category: '' | 'public' | 'private' | 'domain';
}
export interface BackupClockAnswer { monoSec: number }
export type BackupServeAnswer = { ok: true; url: string } | { ok: false; error?: string };

// ---------- what the page sends (strukture_backup_out) ----------

/** The page's versions (D12): PROJECT_SCHEMA, AN_CACHE_V, EVALUATOR_VERSION, LANES_FEED_SCHEMA, and the StruKture home. */
export interface PageVersionsMsg { kind: 'versions'; sch: number; anv: number; ev: string; lf: string; home: string }

/** The heartbeat's `tp` without `at`: the transport this page plays (song, switching, next, playing, heard and engine
 *  position, hold, rate, TEMPO %, loop, duration, ready). */
export interface PageTransport {
  s: string; sw: string; nx: string; pl: 0 | 1; p: number; g: number; h: number; r: number; rv: number;
  lo: 0 | 1; la: number | null; lb: number | null; d: number; rd: 0 | 1;
}
/** The show this page holds (X2): id '' with no show open — a LIVE page that reloads says so at once. */
export interface PageShow { id: string; name: string; path: string; rev: number }
/** The page's push, 20 Hz and at once on a change. `pageMonoSec` is the reading's time on the native clock (null before
 *  the clock map); `midiHeld` the MIDI bytes held since the last push; `bz` / `bzs` what the page is busy with and since how long. */
export interface PagePushMsg {
  kind: 'push'; pageMonoSec: number | null; hz: number; bz: '' | 'load' | 'project' | string; bzs: number; pl: boolean; str: boolean;
  midiHeld: number; tp: PageTransport | null; lv: number; show: PageShow;
}
export interface PageLiveMsg { kind: 'live'; lv: number; state: BackupLiveState }
export interface PublishPart { key: string; hash: string; text: string }
export interface PagePublishMsg {
  kind: 'publish'; show: string; rev: number; full: boolean; parts: PublishPart[] | null;
  chunk?: { key: string; hash: string; i: number; n: number; data: string }; table: Record<string, string>;
}
export type BackupFileKind = 'audio' | 'analysis' | 'stem' | 'capture';
export interface PageOfferMsg { kind: 'offer'; show: string; files: { songId: string; sha: string; kind: BackupFileKind; rel: string; path: string; size: number }[] }
export interface FetchItem { songId: string; kind: BackupFileKind; rel: string; size: number; sha256: string; dst: string; replace: false }
export interface PageFetchMsg { kind: 'fetch'; files: FetchItem[] }
export interface PageReadyMsg extends StandbyReadiness { kind: 'ready' }
export type BackupRequest = { kind: 'parts'; keys: string[] } | { kind: 'full' } | { kind: 'manifest' };
export interface PageRequestMsg { kind: 'request'; request: BackupRequest }
export interface AppliedPart { key: string; rev: number; hash: string; ok: boolean; error?: string }
export interface PageAppliedMsg { kind: 'applied'; parts: AppliedPart[] }
export interface PageStepMsg { kind: 'step'; step: 'prearmed' | 'demoted' | 'live'; atMono: number | null }
export type BackupOutMsg = PageVersionsMsg | PagePushMsg | PageLiveMsg | PagePublishMsg | PageOfferMsg | PageFetchMsg | PageReadyMsg | PageRequestMsg | PageAppliedMsg | PageStepMsg;

// ---------- the live state (G5) and the STANDBY's readiness ----------

/** The LIVE computer's show state beside the project (§2.8): applied on the STANDBY as state only — every send there is held. */
export interface BackupLiveState {
  v: 1; lv: number;
  blackout: boolean;
  /** routeOverrides (never saved) */
  overrides: { routeId: string; value: number }[];
  /** latest wins; also in the moods partition */
  moods: { version: number; weights: Record<string, number> };
  resolumeLive: boolean; notchLive: boolean; unrealLive: boolean;
  /** [0.72.0] absent from an older LIVE computer: off */
  blenderLive?: boolean;
  /** the LIVE computer's Arena (X7): the STANDBY connects to it read-only, so its arm at a takeover can adopt */
  arena: { connected: boolean; host: string; port: number } | null;
  /** informational: the STANDBY's own cursor and playedSong are warm (it really plays) */
  cue: { songId: string | null; cueT: number };
  playedSong: string | null;
  driver: 'manual' | 'deck' | 'tc' | 'link' | 'mix';
  deck: { player: number; songIndex: number; songId: string | null; lead: number; trimMs: number; engaged: boolean; started: boolean } | null;
  tc: { slot: number; engaged: boolean; started: boolean; lead: number }[];
}

/** What the STANDBY page reports at 1 Hz and on a change (§2.10): native computes IN SYNC from it. */
export interface StandbyReadiness {
  showId: string; appliedRev: number; complete: boolean; locked: boolean; transportErrMs: number | null;
  /** `why` when not ready: 'loading', 'no-audio', 'no-analysis' (waiting for the LIVE computer's), 'unknown-song' (not in this show) */
  songs: number; songsReady: number; current: { songId: string | null; ready: boolean; why: '' | 'loading' | 'no-audio' | 'no-analysis' | 'unknown-song' | string };
  missing: { songId: string; title: string; what: ('audio' | 'analysis' | 'stems')[] }[];
  analysisDiffers: string[]; stemsDiffer: string[];
  files: { left: number; bytesLeft: number };
  devices: { audioOut: boolean; ltcOut: boolean | null; midiOut: boolean | null };
  /** 'joined' on a STANDBY is a problem */
  deckSync: 'off' | 'listening' | 'joined';
  waitingFull: boolean; pageHz: number;
  /** the stems the show points at, and how many of them are here at the LIVE computer's sha256 (for "72 of 72 stems") */
  stemsTotal?: number; stemsHere?: number;
}

// ---------- what the host posts (the inbox) ----------

/** Page holds in the page's shape (H1–H3): true = held. `dmx` is false during a DMX tail, `audio` under STANDBY AUDIO LIVE. */
export interface PageHolds { osc: boolean; dmx: boolean; midi: boolean; audio: boolean }

interface InboxBase { seq?: number }
/** every 100 ms while BACKUP is on: the clock-map sample, the LIVE confirmation, and (X1) the holds — level-triggered,
 *  with their `holdsSeq` (a holds state no newer than one the page applied is not applied again) */
export interface InboxBeat extends InboxBase { kind: 'beat'; role: BackupRole; epoch: number; watch: BackupWatch; monoSec: number; artnetTc: BackupArtnetTc; holds?: PageHolds; holdsSeq?: number; standbyAudio?: StandbyAudio }
export interface InboxRole extends InboxBase {
  kind: 'role'; role: BackupRole; epoch: number; cause: BackupRoleCause | string; peerDesignation: BackupDesignation | ''; peerHost: string;
  atMono: number; fireFloor?: { songId: string; sec: number }; forced: boolean;
}
/** holdsSeq [35]: the gate's generation with these holds (also on every beat and status): only a newer one applies */
export interface InboxHolds extends InboxBase, PageHolds { kind: 'holds'; holdsSeq?: number }
export interface InboxHandover extends InboxBase {
  kind: 'handover'; phase: 'scheduled' | 'aborted' | 'done'; side: 'demote' | 'promote'; atMono: number; epoch: number; fireFloor?: { songId: string; sec: number };
}
export interface InboxWatch extends InboxBase { kind: 'watch'; watch: BackupWatch; quietMs: number; limitMs: number; cause: BackupCause; veto: BackupVeto; armed: boolean }
/** the LIVE peer's transport, `atMono` on THIS computer's native clock (STANDBY only) */
export interface InboxTp extends InboxBase, PageTransport { kind: 'tp'; atMono: number }
export interface InboxLive extends InboxBase { kind: 'live'; lv: number; state: BackupLiveState }
export interface InboxParts extends InboxBase { kind: 'parts'; parts: { key: string; hash: string; rev: number; full: boolean; url: string; bytes: number }[] }
export interface InboxTable extends InboxBase { kind: 'table'; show: string; rev: number; hashes: Record<string, string> }
export interface InboxManifest extends InboxBase { kind: 'manifest'; url: string }
/** the manifest JSON the inbox `manifest` serves: the LIVE computer's files per song, hashed natively */
export interface BackupManifest {
  show: string;
  songs: { id: string; sha: string; title: string; channel?: string; files: { kind: BackupFileKind; rel: string; size: number; sha256: string }[] }[];
}
export interface InboxFiles extends InboxBase {
  kind: 'files'; queued: number;
  done: { songId: string; kind: BackupFileKind; rel: string; dst: string; sha256: string }[];
  failed: { songId: string; kind: BackupFileKind; rel: string; dst: string; sha256: string; reason: string }[];
  bytesLeft: number; rateBps: number;
}
/** LIVE: the STANDBY asked */
export interface InboxRequest extends InboxBase { kind: 'request'; request: BackupRequest }
export interface InboxPeer extends InboxBase { kind: 'peer'; heard: boolean; designation: BackupDesignation | ''; host: string; versions: Record<string, unknown>; compat: BackupCompat; role: string; epoch: number }
/** a native event: backupLog.ts turns it into its LOG line (native composes no user text) */
export interface InboxEvent extends InboxBase { kind: 'event'; code: BackupEventCode | string; level: 'info' | 'warn'; atWallMs?: number; [k: string]: unknown }

export type BackupInMsg = InboxBeat | InboxRole | InboxHolds | InboxHandover | InboxWatch | InboxTp | InboxLive | InboxParts | InboxTable | InboxManifest | InboxFiles | InboxRequest | InboxPeer | InboxEvent;
export type BackupInKind = BackupInMsg['kind'];
export type InboxMsgOf<K extends BackupInKind> = Extract<BackupInMsg, { kind: K }>;
/** one inbox delivery: native mono seconds at the flush, and the messages in order */
export interface BackupInboxDelivery { monoSec: number; msgs: BackupInMsg[] }

/** The kinds where only the newest counts: one older than the last applied of its kind is dropped (a lost delivery the poll
 *  fills in later must never undo a newer hold). The others (parts, request, event) are each handled once. */
export const BACKUP_LEVEL_KINDS: ReadonlySet<BackupInKind> = new Set<BackupInKind>(['beat', 'role', 'holds', 'handover', 'watch', 'tp', 'live', 'table', 'manifest', 'files', 'peer']);

/** The native event codes (§4.3); each maps to one LOG line in backupLog.ts. */
export type BackupEventCode =
  | 'enabled' | 'disabled' | 'designation-auto' | 'listen-failed' | 'public-network' | 'found' | 'paired' | 'refused-token' | 'lockout'
  | 'refused-busy' | 'refused-designation' | 'refused-network' | 'compat-refused' | 'compat-warn' | 'boot-live' | 'boot-ambiguous' | 'standby' | 'copying'
  | 'in-sync' | 'armed' | 'disarmed' | 'peer-quiet' | 'peer-back' | 'took-over' | 'took-over-not-ready' | 'taken-over' | 'not-taking-over'
  | 'handover-done' | 'forced' | 'handover-failed' | 'handover-fallback' | 'fenced' | 'two-live' | 'stale-live' | 'peer-backup-off'
  | 'show-changed' | 'side-copy' | 'second-folder' | 'dmx-tail' | 'dmx-zero' | 'slip-reverted' | 'deck-hold' | 'tc-self'
  | 'analysis-applied' | 'midi-suspect' | 'page-slow' | 'rejected' | 'boot-unclean';

/** the boot user script's word (WebBridge::backupBootScript), before the page's first module runs */
export interface BackupBoot { enabled: boolean; designation?: BackupDesignation; holds?: PageHolds; standbyAudio?: StandbyAudio }

// ---------- pure helpers ----------

/** The page holds a status implies: the network paths as native holds them, MIDI and audio with the role hold (X1). */
export function holdsFromStatus(st: Pick<BackupStatus, 'enabled' | 'holds' | 'standbyAudio'>): PageHolds {
  if (!st.enabled) return { osc: false, dmx: false, midi: false, audio: false };
  const h = st.holds ?? { osc: true, dmx: true, roles: true };   // a status with no holds while on: held (fail-safe)
  return { osc: !!h.osc, dmx: !!h.dmx, midi: !!h.roles, audio: !!h.roles && st.standbyAudio !== 'live' };
}

/** The page's role word for a native role: boot and ambiguous hold like a STANDBY. */
export function pageRoleOf(role: BackupRole | string): 'live' | 'standby' | 'off' {
  return role === 'live' ? 'live' : role === 'off' || !role ? 'off' : 'standby';
}

/**
 * Why a BACKUP TCP port cannot be used, said after `port <n> not taken: ` — '' when it is fine. The heartbeat takes the
 * port 9 above it, so both are checked: the UNREAL BRIDGE's and the BLENDER BRIDGE's two ports, the MCP server, NETWORK VIEWER, NOTCH BRIDGE,
 * Unreal Engine's own ports and nDisplay, Art-Net, DECK SYNC, StageLinQ and AudioSlice are refused — never the BACKUP's
 * own default pair, 47950 and 47959 (X23).
 */
export function backupPortProblem(port: number): string {
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1024 || port > 65535 - BACKUP_UDP_OFFSET) return `a port is a whole number from 1024 to ${65535 - BACKUP_UDP_OFFSET} (the heartbeat takes the one 9 above it)`;
  for (const p of [port, port + BACKUP_UDP_OFFSET]) {
    if (p === BACKUP_DEFAULT_TCP_PORT || p === BACKUP_DEFAULT_UDP_PORT) continue;
    const why = p === 47930 || p === 47939 ? 'the UNREAL BRIDGE uses 47930 and 47939' : unrealPortProblem(p);
    if (why) return p === port ? why : `the heartbeat would take ${p}, and ${why}`;
  }
  return '';
}

/** A pair token typed or pasted: its normalised form when it is one (dashes, spaces and case do not matter), else ''. */
export function backupTokenFrom(text: string): string {
  const n = normalizeUnrealToken(text);
  return isUnrealToken(n) ? formatUnrealToken(n) : '';
}
