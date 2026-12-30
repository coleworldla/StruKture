/**
 * SHOW CHECK's registry types [0.39.0]. A check is a pure function over ShowCtx — plain data the context reader
 * (engine/showCheckContext.ts) gathered once per run, so a check never reads a store or calls the host, and a test
 * builds the context as a plain object (showChecks/fixtures.ts).
 */
import type { ShowArea, ShowFix, ShowSeverity, ShowSubject } from '../showCheckStore';
import type { Settings } from '@/settings/settings';
import type { DeckSyncConfig } from '@/settings/deckSyncConfig';
import type { AbletonLinkConfig } from '@/settings/abletonLinkConfig';
import type { EssentiaConfig } from '@/settings/essentiaConfig';
import type { MapKind, OscArgType } from '../routing';
import type { GateCarries } from '../routeGate';
import type { GateClosedWhy } from '../gateState';
import type { NativeEngineState, TcOutStat } from '../timecode';
import type { LtcStatus } from '../ltcStatus';
import type { NativeLtcStatus, TcDeviceStatus, NativeOut } from '../nativeLtc';
import type { SongChannel } from '../channel';
import type { TransportCmd, TransportPreset } from '@/settings/transportPresets';
import type { NetInterface } from '../oscViewerStore';
import type { UnrealErrorCode, UnrealNetworkCategory, UnrealRefusalCode } from '../unrealProtocol';
import type { TdClockState, TdStatus } from '../tdProtocol';
import type { TdClockElsewhere } from './tdTimecodeGap';

/** The parts of the context, each read on its own: one that throws is listed in `ShowCtx.failed` and filled with idle defaults. */
export type SliceKey = 'project' | 'songs' | 'library' | 'transport' | 'settings' | 'timecode' | 'audio' | 'midi' | 'routes' | 'decks' | 'integrations' | 'mcp' | 'machine';

/**
 * The slower reads a check needs (engine/showCheckContext.ts fetchNeeds): fetched only when its gate is true. `disk`:
 * the drives the show writes to (fsVolumes); `load`: this computer's processor load (machineLoad) [0.40.0].
 */
export type AsyncNeed = 'mtcPorts' | 'oscSenders' | 'nets' | 'outputsPeek' | 'outputsRefresh' | 'library' | 'essSongs' | 'files' | 'arenaCompile' | 'disk' | 'load';

// ---------- this computer [0.40.0] ----------

/** what the show writes on a drive: the StruKture home, the show's file, the system's own files */
export type DiskRole = 'home' | 'project' | 'system';
/** One drive the show writes to, as the host reads it (fsVolumes), its roles merged. */
export interface ShowVolume {
  /** 'C:\' · '\\server\share\' · '/Volumes/Stick' · '/' */
  root: string;
  label: string;
  kind: 'fixed' | 'removable' | 'network' | 'optical' | 'unknown';
  /** false: the drive is not connected (an unplugged stick, a lost share) */
  present: boolean;
  /** free to this user */
  freeBytes: number;
  totalBytes: number;
  roles: DiskRole[];
  /** paths.project = the .struk itself; the others the folder asked */
  paths: Partial<Record<DiskRole, string>>;
}
/** This computer's processor load (machineLoad): fractions 0..1; `seconds` the span read so far (≤ 60), `cores` the processor count. */
export interface ShowLoad { now: number; avg10: number; avg60: number; peak60: number; seconds: number; cores: number }
/** a gap of 250 ms or more between two frames while the show streamed */
export interface MachinePause {
  /** perf ms the gap ended */
  at: number;
  ms: number;
  /** StruKture's own transport played across it */
  playing: boolean;
  /** what it overlapped: the user's edit, a song loading, a SHOW CHECK run — '' nothing known */
  cause: '' | 'edit' | 'load' | 'check';
  label: string;
}
/** machine health's readings over the window the page was visible (≤ 60 s) — engine/machineHealth.ts machineWindow */
export interface MachineWindow {
  windowMs: number;
  /** how long of it the show streamed */
  streamedMs: number;
  /** how much of that went in slow frames — 100 to 250 ms apart, under 10 frames a second, no pause — while every answer of the engine is masked (not measured) */
  slowMs: number;
  /** newest first, ≤ 32 */
  pauses: MachinePause[];
  longestMs: number;
  /** destinations with their own RATE that skipped sends while the page paused */
  rateSkips: { dest: string; hz: number; skipped: number; longestMs: number }[];
  /** the host's answer times (bridgeRtt); tcSlowShare = the share of timecode answers over 60 ms */
  host: { samples: number; medianMs: number; p95Ms: number; maxMs: number; tcSlowShare: number };
  oscInDropped: number;
  capture: { running: boolean; juce: boolean; device: string; /** −1 = not measured */ load: number; sinceMs: number; gaps: number; overflows: number; xruns: number };
  ltcOut: { /** −1 = not measured */ load: number; xruns: number };
  essDroppedSec: number;
  /** BEAT GATES [0.42.0]: gate openings a stalled frame sent late, the openings it skipped, the longest such frame gap (ms) */
  gateEdges: { late: number; skipped: number; longestMs: number };
}
/** the machine slice: the window, the heavy jobs StruKture runs now, the OSC send interval */
export type ShowMachine = MachineWindow & { heavy: string[]; sendIntervalMs: number };
export type TcDotState = 'ok' | 'wait' | 'steps' | 'bad' | 'idle' | 'off';
/** One TIMECODE OUT output as its IN SYNC dot reads it (tcHealthSummary) — plain words only, never a host's text */
export interface ShowTcOut {
  id: 'ltc' | 'mtc' | 'artnet';
  name: 'LTC' | 'MTC' | 'ART-NET';
  what: 'LTC out' | 'MTC out' | 'Art-Net timecode out';
  on: boolean;
  hidden: boolean;
  clock: 'page' | 'generator';
  measured: 'model' | 'input';
  sync: TcDotState;
  label: string;
  /** the plain-words reason of a red dot, '' otherwise */
  reason: string;
  badForMs: number;
  /** jumps nobody asked for in the last 60 s, and what the last one was */
  realigns60: number;
  lastRealign: 're-aligned' | 'skipped ahead' | '';
  /** DECK SYNC / TC FOLLOW re-seeks in the last 60 s */
  reseeks60: number;
}

export interface CheckDef {
  id: string;
  area: ShowArea;
  /** the title when the finding gives none */
  title: string;
  /** base severity (a finding may raise or lower it) */
  severity: ShowSeverity;
  /** the slices it reads: one that could not be read makes the check NOT CHECKED ("could not read …") before its gate runs */
  reads: SliceKey[];
  /** feature in use? false → "not applicable", its memory dropped */
  gate(ctx: ShowCtx): boolean;
  /** null = passed */
  run(ctx: ShowCtx): RawFinding | Skip | null;
  /** fetched only when the gate is true */
  needs?: AsyncNeed[];
  /** how long a finding must hold before it counts (ms, default 0): BEING CONFIRMED meanwhile */
  graceMs?: number | ((f: RawFinding) => number);
  /** a counted finding that clears stays counted this long (ms, default 0) */
  holdMs?: number;
  /** reads a store fed by a poll / event that pauses while the window is hidden: skipped then, re-settled after */
  live?: boolean;
  /** dropped while one of these checks finds something */
  suppressedBy?: string[];
  /**
   * run again once the pass knows what the other checks found (`found`: their ids, as suppression reads them): its finding
   * replaces the run's — a check that stands down only for the subjects another check reports, never as a whole. null =
   * nothing left (counted as suppressed). `carried`: what it counts from memory while it cannot run (a live check while
   * minimised), refined again from its `basis`, so what another check reports now stands down from it too — with nothing
   * left, the carried finding is kept as it was (never an OK over a problem it carried). [0.40.0]
   */
  refine?(ctx: ShowCtx, found: ReadonlySet<string>, carried?: RawFinding): RawFinding | null;
  /** its memory (and so its grace) starts over whenever the playing song changes */
  resetOnSongChange?: boolean;
}

export interface RawFinding {
  /** default: the def's */
  severity?: ShowSeverity;
  /** default: the def's */
  title?: string;
  detail: string;
  /** which branch fired (a change keeps the first-seen time; never shown) */
  reason?: string;
  subjects?: ShowSubject[];
  fix: ShowFix | null;
  also?: ShowFix;
  /** what the check judged, for its refine of the finding carried from memory (never shown) [0.40.0] */
  basis?: unknown;
  /**
   * what it is about, each with a start of its own (a song's bake): its since counts from the oldest one still in it,
   * and one the finding last seen did not hold starts now — a bake, then an edit, between two runs is a new finding,
   * not the old one going on (never shown) [0.41.0]
   */
  episodes?: string[];
}

/** NOT CHECKED with this "why" (and an optional way to make it checkable). */
export interface Skip { skip: string; fix?: ShowFix }

// ---------- the context ----------

/** A set-list song. */
export interface ShowSong {
  /** its index in the set list */
  i: number;
  id: string;
  name: string;
  /** seconds; null until decoded */
  dur: number | null;
  /** HH:MM:SS:FF as typed ('' or 00:00:00:00 = unset) */
  tcOffset: string;
  /** music channel (songChannel) */
  channel: SongChannel;
  /** the timecode side opposite the music (tcSideFor), null for a stereo song */
  tcSide: 'left' | 'right' | null;
  /** file path (native) or object URL */
  source: string;
  /** the audio's fingerprint is known */
  fingerprint: boolean;
  /** ⚠ NO AUDIO: the file could not be read where the project points */
  missing: boolean;
  /** a FILLER slot [0.58.0]: no audio, no TC — never in `present`, never judged as a song */
  filler?: boolean;
  /** linked to the DJ's track [0.59.10]: a rekordbox title from IMPORT REKORDBOX XML or LINK (Song.dj) — DECK SYNC knows it for sure */
  djLinked?: boolean;
  /** still decoding in the background */
  loading: boolean;
  /**
   * the import queue analyses it now: its job reads RUNNING… while an import runs (only importQueue sets it — an import
   * that failed mid-analysis leaves RUNNING… behind, which counts only until that import is over)
   */
  analyzing: boolean;
}

/** What engine/state.ts holds for a song (allSongData — never songDataFor, which creates entries). */
export interface ShowSongData {
  /** decoded audio in memory */
  decoded: boolean;
  analysed: boolean;
  /** its KEYFRAMES lane ids */
  kfTrackIds: string[];
  /** lyric lines (0 = none) */
  lyricLines: number;
  /** [0.48.2] whether its lyrics are timed to the voice (lyricsVoiceTiming); null without lyrics */
  lyricTiming: 'timed' | 'edited' | 'untimed' | null;
  /** RESOLUME TIMELINE clips, effect windows or parameter bindings to its lanes */
  arranged: boolean;
}

export interface ShowProject {
  started: boolean;
  /** bootProject ran (the host handshake is done) */
  booted: boolean;
  loading: boolean;
  path: string;
  /** the show's name */
  name: string;
  dirty: boolean;
  /** Date ms of the last save (0 = never) */
  savedAt: number;
  /**
   * the last save that failed since the last good one (useProject.lastSaveError / lastSaveErrorAt, never the LOG — LOG ›
   * CLEAR or 500 newer lines must not lose it): when (Date ms) and what the computer answered (≤ 80 chars); null = none
   */
  saveFailure: { at: number; reason: string } | null;
}

/** A FILLER slot as SHOW CHECK reads it [0.58.0]: what starting it changes on the outputs. */
export interface ShowFiller {
  /** its index in the set list */
  i: number;
  id: string;
  name: string;
  isDefault: boolean;
  /** its own routes switched on */
  routesOn: number;
  /** its lanes that have keys and that a switched-on route reads (one of its own, or an every-song route) */
  lanesSending: number;
  /** the TRANSPORT apps (switched on) that get its cue */
  cueApps: string[];
  /** MOODS faders it moves when it starts */
  moods: number;
  /** its own routes gated on the song's beat grid (they stay closed while it runs) */
  songGates: number;
}

export interface ShowSongs {
  /** FILLER slots [0.58.0], in set order */
  fillers?: ShowFiller[];
  list: ShowSong[];
  /** the songs without ⚠ NO AUDIO (FILLER slots [0.58.0] are no songs: never here) */
  present: ShowSong[];
  /** the highlighted song's index (useApp.activeSong) */
  active: number;
  /** the highlighted song, null with an empty set list */
  act: ShowSong | null;
  /** useApp.ready (false while a song decodes or analyses) */
  ready: boolean;
  /** the song the transport holds (E.songId), null = none */
  playingId: string | null;
  /** the import queue runs (useImport.running): songs are being added in the background */
  importing: boolean;
  /**
   * the highlighted song is the import queue's first song into an empty set list, still being fingerprinted, restored
   * and analysed: importQueue makes it the active song only after that (importing, it is the only song, decoded, and E
   * holds no set-list song) — not a mismatch
   */
  importPending: boolean;
  /**
   * the highlighted song is not the one that plays (null = they agree, or it is still being imported). `reason`:
   * 'analysis' — its audio is decoded but it has no analysis (activateSong's analysis threw, or an import's did);
   * 'not-loaded' — it was never made the active song (the show opened with its active song gone, so the first one is
   * highlighted; a removal moved the highlight), with or without audio in memory: nothing tried and failed;
   * 'no-file' — no audio in memory and no file to load it from (a file dropped in without a path, released since).
   * A decode that is tried and fails marks the song ⚠ NO AUDIO (loadSongAudio), which song-no-audio reports: it is
   * never a mismatch.
   */
  mismatch: { reason: 'analysis' | 'not-loaded' | 'no-file'; songId: string; name: string; playingName: string } | null;
  /** !mismatch: E (lanes, routes' sources, the Arena song) is the highlighted song's */
  activeOk: boolean;
  /** MIDI learn is waiting on this target ('' = none) */
  midiLearn: string;
  /** its name (midiName) */
  midiLearnName: string;
  /** per set-list song id that has data in memory */
  data: Record<string, ShowSongData>;
}

export interface ShowLibrary {
  /** the song library was read this session (useLibrary.scannedAt > 0) */
  scanned: boolean;
  /** per song id: its library record has an analysis of the current AN_CACHE_V */
  cached: Record<string, boolean>;
  /** per song id: the paths loadSongAudio tries — the source, the audio cache, the library's last location (deduped) */
  candidates: Record<string, string[]>;
  /**
   * the song.json files the last library scan found but could not read (libraryStore.unreadableRecords), the Songs
   * folder itself first when it is one: the file, its folder, why in plain words (never the computer's own text), and
   * the ids of the set songs it holds back (libraryStore.heldBackFor) — songs the library has no record of, whose record
   * it may be: no song folder is made for them, so their analysis, AS capture and lyrics are not kept until it reads
   */
  unreadable: { path: string; dir: string; reason: string; root: boolean; songs: string[] }[];
}

export interface ShowTransport {
  playing: boolean;
  /** TEMPO, 50–150 (100 = ×1.00) */
  rateV: number;
  loopOn: boolean;
  loopA: number | null;
  loopB: number | null;
  /** the song's length (s) as the transport has it */
  dur: number;
  /** DECK SYNC drives the transport right now */
  deckSyncEngaged: boolean;
  /** STEMS ▶ LISTEN: the stem soloed, null = the mix */
  stemSolo: string | null;
  /** stemSoloNote(): "playing: DRUMS · separated" / "preview: … · filtered approximation" / … */
  stemNote: string;
  /** BLACKOUT is on */
  blackout: boolean;
  /** the exact transport rate (clock rate()) [0.40.0] */
  rate: number;
  /** the followed deck's pitch (%) while DECK SYNC drives the transport, else null [0.40.0] */
  followPitchPercent: number | null;
}

/** One TIMECODE engine slot. */
export interface ShowEngine {
  /** 0-based slot (ENG i + 1) */
  i: number;
  on: boolean;
  src: string;
  rate: string;
  /** its own FOLLOW chip */
  follow: boolean;
  /** reads someone else's clock (isInputEngine) */
  input: boolean;
  /** chases now: followable(effectiveEngine(en)) — its chip or Auto-play */
  chases: boolean;
  /** the host's last snapshot of it (null in the browser / before the first poll) */
  native: NativeEngineState | null;
}

export interface ShowTimecode {
  engines: ShowEngine[];
  /** the sending Generator (outputEngineIndex), -1 = none */
  gen: number;
  /** slots that chase */
  chasers: number[];
  /** native && chasers.length > 0 (= tcChasing() in the app) */
  chasing: boolean;
  /** unique rates FOLLOW reads offsets at: each chaser's rate, or S.fps */
  chaseRates: string[];
  /** incomingShowSec(): the first chasing engine's locked / stopped show time, null = none */
  incomingShowSec: number | null;
  /** tcChaseLine() */
  chaseLine: string;
  /** the sending Generator's MTC / Art-Net outputs as the host reports them, null = none sending */
  out: { engine: number; timecode: string; mtc: TcOutStat | null; artnet: TcOutStat | null } | null;
  /**
   * the MTC service's own output state (useTimecode outServices.mtc, '' = not reported): 'error' stands while the port
   * could not be opened or made — out.mtc is rewritten at every send ('online' on a tick with no quarter frame due,
   * 'idle' under SILENT while stopped), so it shows the failure only now and then
   */
  mtcOutState: string;
  /** LTC (audio in) decoder status */
  ltc: LtcStatus;
  /** LTC OUT plays through StruKture's audio engine (nativeLtcMode()) */
  nltc: boolean;
  /** the native LTC output: its status, StruKture TC Out on this machine, the native outputs already listed */
  nativeLtc: { status: NativeLtcStatus | null; tcDevice: TcDeviceStatus | null; devices: NativeOut[] };
  /** StruKture TC Out among the native outputs already listed (nativeTcOut()), null = none */
  nativeTcOut: NativeOut | null;
  /** LTC OUT goes out with the music (ltcHeardWarning / nativeLtcHeardWarning is not '') */
  ltcHeard: boolean;
  /** per present song id: tcBranchMode with LTC source FILE ('file' | 'generate' | null = silent) */
  fileModes: Record<string, 'file' | 'generate' | null>;
  /**
   * per present song id: what the page's LTC OUT plays for it with the LTC source and Timecode side as set (tcBranchMode
   * over S.tcOutSource / S.tcOutSide): 'file' its file's side — the forced LEFT / RIGHT one, else its timecode side —,
   * 'generate' LTC made from the show clock (its TC offset), null silence. Only the page path reads it (!nltc).
   */
  ltcModes: Record<string, 'file' | 'generate' | null>;
  /** Settings' value for StruKture's own MTC port (OWN_MTC_PORT) and the port's name (OWN_MTC_NAME) */
  ownMtcPort: string;
  ownMtcName: string;
  /** the USER GUIDE anchor of the timecode out setup (TC_SETUP_GUIDE) */
  setupGuide: string;
  /** MTC output is set (not None) */
  mtcOn: boolean;
  /** native && a Generator sends && (MTC on || Art-Net timecode with a complete host || native LTC on) */
  genOut: boolean;
  /**
   * timecode out carries the songs' TC offsets: genOut, or the page's LTC OUT generating LTC for at least one present
   * song (ltcModes 'generate'). Page LTC that plays each file's own side (source FILE, or AUTO with every song on L / R)
   * reads no TC offset.
   */
  tcOutAny: boolean;
  /**
   * per present song id: something reads its TC offset — FOLLOW while chasing, the Generator's timecode out (genOut),
   * or the page's LTC OUT generating its LTC (ltcModes 'generate')
   */
  offsetsRead: Record<string, boolean>;
  /** every rate offsets are read at: S.fps while timecode out carries them (tcOutAny), plus chaseRates while chasing */
  rates: string[];
  /** native && DECK SYNC FOLLOW with DECK SYNC or MIX on */
  deckFollow: boolean;
  /** chasing || deckFollow: something outside starts the songs */
  autoChase: boolean;
  /**
   * the sending Generator sends now (gen >= 0 and the transport plays, or HOLD repeats the stopped frame): under SILENT
   * while stopped nothing goes out, so out.mtc / out.artnet keep the state and error of the last send before the stop
   */
  outSendsNow: boolean;
  /** when SHOW CHECK first saw the MTC / Art-Net timecode output's standing error, and the port / host:port it was for */
  outErrorSeen: { mtc: ErrorSeen | null; artnet: ErrorSeen | null };
  /**
   * MTC output and MTC input name one port (null = different ports, or either is None). `kind`: 'own' — StruKture MTC
   * (the own port, by setting or by name); 'cable' — a virtual MIDI cable by its driver's name (loopMIDI, LoopBe, IAC,
   * MIDI Yoke, a "virtual" port): what goes out comes back in; 'unknown' — any other name: a hardware interface names its
   * MIDI IN and OUT jacks alike (separate wires unless cabled together), though a renamed loopMIDI port reads the same
   */
  mtcLoop: { port: string; kind: 'own' | 'cable' | 'unknown' } | null;
  /**
   * the LTC input as its decoder hears it (from ltc.message / state): 'reading' frames arrive; 'waiting' a signal above
   * 1 % but no LTC frame yet ("signal on channel N but no LTC frames yet": before the house clock rolls, or the input
   * carries something else); 'unreadable' frames came, then the feed went unreadable for 4 s (weak or noisy: "present
   * but unreadable"); 'silent' nothing on the channel; '' none of these (no capture, no status yet, another message)
   */
  ltcFeed: 'reading' | 'waiting' | 'unreadable' | 'silent' | '';
  /** each TIMECODE OUT output as its IN SYNC dot reads it (tcHealthSummary) [0.40.0] */
  health: ShowTcOut[];
}

/**
 * A send error that is still standing, as SHOW CHECK first saw it: where the sends went then (`target`; while sends go
 * out, where they go now — each send renews the error) and how long ago that first read was (ms). The error is a send's
 * from before that read and nothing but the next send clears it, so while nothing is sent another target now means the
 * address was changed since it failed: the new one is not tried until something is sent. `idleMs`: how long ago a read
 * last saw sends going out (0 while they do; ageMs when none did) — at least that long nothing was tried, give or take
 * one SHOW CHECK cycle.
 */
export interface ErrorSeen { target: string; ageMs: number; idleMs: number }

export interface ShowAudio {
  /**
   * the music output chosen now (Settings › AUDIO › Output device) could not be selected: applyOutputDevice's error, ''
   * when it applied — or when the choice is the system default and the music never left it (applyOutputDevice skips
   * that, so an error of an earlier choice, or of a host with no output picking, stays in the store: it is not this one's)
   */
  error: string;
  /** the same for the LTC output (applyTimecodeDevice): '' for the system default while the LTC context never left it */
  tcError: string;
  /** the device the music context was last moved to (useAudioOutput.sink): '' = never moved, it plays on the system default */
  appliedSink: string;
  /** the same for the LTC context (useAudioOutput.tcSink) */
  tcAppliedSink: string;
  /**
   * this page can send an AudioContext to a chosen output (AudioContext.setSinkId): false in Safari / Firefox and the
   * Mac's WebKit, where every choice but the system default fails and everything plays on the system default
   */
  canPick: boolean;
  /** the output list the store holds (may be the default only, or unnamed) */
  devices: { id: string; name: string }[];
  labelsUnlocked: boolean;
  /** normalizeSink(S.outDev): 'default' or a device id */
  outSink: string;
  /** normalizeSink(S.tcOutDev) */
  tcSink: string;
  /** the music output by name (the system default's own name for 'default'), '' = unknown; set once needs.peek is in */
  musicName: string;
  /** musicName is a virtual audio cable (isTcCable) */
  musicIsCable: boolean;
  /** the cable LTC can go to without reaching the speakers: page tcCableDevice (an id), native StruKture TC Out (a name) */
  tcCable: { id?: string; name: string } | null;
}

export interface ShowMidi {
  /** learned bindings on this computer (useMidi.map, per device) */
  mapSize: number;
  /** connected Web MIDI input / output names (empty until MIDI started) */
  inputs: string[];
  outputs: string[];
  /** useMidi.status ('Web MIDI unavailable in this browser', 'MIDI access denied', …) */
  status: string;
  /** initMidi ran this session (midiStarted()) */
  started: boolean;
  /** NO_MIDI_INPUT: Settings' "no MIDI input" value */
  noInput: string;
  /** midiBind('tempo'): the control learned to TEMPO ('CC74·1'), '' = none */
  tempoBind: string;
}

/** destFor(target): where an OSC route's target goes. */
export interface ShowDest { host: string; port: number; name: string; byName: boolean }

export interface ShowRoute {
  id: string;
  /** source display name (AN·BASS) */
  src: string;
  /** source key (kf:…, sn:…, rt:…, ext:…, deck:…, ess:…, lyric:word …) */
  curve: string;
  kind: MapKind;
  target: string;
  addr: string;
  on: boolean;
  /** the set-list song it belongs to; null = every song (ALL); undefined = no choice yet */
  songId: string | null | undefined;
  argType: OscArgType;
  /** a RESPONSE is applied */
  response: boolean;
  /** a new project's example route left as it shipped (isFactoryRoute) — never judged */
  factory: boolean;
  /** for every song, or pinned to a song in the set list */
  inSet: boolean;
  /** sends with the playing song (routeActive) */
  active: boolean;
  /** OSC: destFor(target); null = no destination (and for MIDI / DMX) */
  dest: ShowDest | null;
  /** active, E is the highlighted song's (activeOk) and its lane / notes lane / band is gone (routeSourceMissing) */
  sourceMissing: boolean;
  /** [0.49.0] as sourceMissing, but its lane sits in a MUTEd KEYFRAMES group: the MUTEd group's path; absent otherwise */
  sourceMuted?: string;
  /** parseDmxAddr(addr) */
  dmx: { universe: number; ch: number } | null;
  /** parseMidiAddr(addr) — null on a MIDI NOTE address */
  midi: { cc: number; ch: number } | null;
  /** an ext: route's analyzer plugin (null = unknown plugin, or not an ext: route) */
  plugin: { id: string; name: string; enabled: boolean } | null;
  /**
   * the effective GATE (an ON· source's or a MIDI NOTE route's own included); null = ungated [0.42.0]. `why`: the gate
   * engine's own word on why it is closed now (gateViewOf), null while open or before the engine has seen it
   */
  gate: { clock: 'song' | 'deck'; carries: GateCarries; label: string; implicit: boolean; canTrigger: boolean; problem: string | null; why: GateClosedWhy | null } | null;
  /** a LIVE OVERRIDE standing on it, or null [0.42.0] */
  override: number | null;
  /** parseMidiNoteAddr(addr) for MIDI routes (ch 0-based) [0.42.0] */
  midiNote: { note: number; ch: number } | null;
}

/** An OSC receiver the show sends to (deduped by host:port). */
export interface ShowOscTarget {
  /** host:port */
  key: string;
  /** the destination's or the app's name */
  name: string;
  host: string;
  /** the port packets go to (Number(port) || 9000) */
  port: number;
  /** the port as typed */
  portText: string;
  /** a Settings › OSC & NETWORK destination (else a TRANSPORT app) */
  dest: boolean;
  /** the TRANSPORT app's id when it is one */
  appId: string | null;
  /** user routes (userOn, OSC) that land on it */
  routes: number;
  /** the realtime lanes go to it (S.natOsc) */
  realtime: boolean;
}

/** A Settings › TRANSPORT app. */
export interface ShowTransportApp {
  id: string;
  name: string;
  preset: TransportPreset;
  on: boolean;
  /** TC CHASE: nothing is sent to it */
  chase: boolean;
  host: string;
  /** hostProblem(host), '' = sendable */
  hostProblem: string;
  /** the port packets go to (Number(port) || 9000) */
  port: number;
  portText: string;
  perSong: boolean;
  streamTime: boolean;
  /** a LightAct row set to API: no OSC goes to it (sendsOverApi) */
  api: boolean;
  /** a timeline owns its transport now (hasTransportOwner: RESOLUME TIMELINE LIVE) */
  owned: boolean;
  /** what it would be sent per song: the active song, or every set-list song with PER-SONG — transportAddress per command ('' = not sent) */
  sends: { songId: string | null; addresses: Record<TransportCmd, string> }[];
}

export interface ShowRoutes {
  /** every route */
  all: ShowRoute[];
  /** on, not factory, for every song or a set-list song */
  userOn: ShowRoute[];
  /** userOn that send with the playing song */
  userActive: ShowRoute[];
  /** factory routes that are on */
  factoryOn: number;
  /** destFor(''): where the realtime lanes and a target with no destination go; null = no enabled sendable destination */
  fallbackDest: ShowDest | null;
  /** user routes' destinations, the realtime lanes' one (S.natOsc), and the TRANSPORT apps that send (on, not CHASE, sendable host) */
  oscTargets: ShowOscTarget[];
  /** artnetTarget(S): where DMX goes ('' problem = sendable) */
  artnet: { host: string; port: number; problem: string };
  /** artnetStats (copied): frames sent this session, last send (perf ms), the native sender's last error */
  artnetStats: { frames: number; lastAt: number; error: string };
  /** when SHOW CHECK first saw artnetStats.error, and the DMX host:port it was for (null = no error) */
  artnetErrorSeen: ErrorSeen | null;
  /** artnetUniverseCount(S) */
  universes: number;
  /** the most universes Settings › ART-NET DMX OUT can send (ARTNET_MAX_UNIVERSES): U1 … U64; U0 is never sent */
  maxUniverses: number;
  /**
   * ROUTING sends now (routingStreaming): the song plays, or the capture, LIVE ANALYSIS, a plugin, ESSENTIA or a DJ deck
   * streams. While it does not, no OSC packet or DMX frame goes out — a send error stays as the last send left it
   */
  streaming: boolean;
  apps: ShowTransportApp[];
}

export interface ShowDecks {
  /** DECK SYNC's last snapshot (useDeckSync.snap), only what checks read */
  snap: { state: string; running: boolean; enabled: boolean; joined: boolean; devices: number; decks: { player: number; mix: boolean; /** a TEST DECK [0.59.6] */ test?: boolean }[] } | null;
  /** ms since that snapshot arrived (Infinity = never) */
  snapAgeMs: number;
  /** the REALTIME capture */
  capture: { capturing: boolean; active: boolean | null; status: string; inputChannels: number; source: string; devices: string[] };
  /** LIVE ANALYSIS runs */
  liveRunning: boolean;
  /** DECK SYNC › MIX's recogniser */
  mix: { listening: boolean; status: string };
  /** Ableton Link: built (null = no state yet), peers, the host's error */
  link: { built: boolean | null; peers: number; error: string };
  /** ESSENTIA LIVE; cpu = the share of real time its analysis takes (%, useEssentia.cpu) [0.40.0] */
  ess: { available: boolean | null; enabled: boolean; hearing: boolean; status: string; cpu: number };
  /** per set-list song id, only while an ess: / deckess: route is on: 'ok' analysed · 'none' no analysis (or of other audio) · 'unknown' not read yet */
  essSongs: Record<string, 'ok' | 'none' | 'unknown'>;
}

/** What a plugin bridge (UNREAL BRIDGE, BLENDER BRIDGE) says of itself, as ShowIntegrations.unreal explains */
export interface ShowBridge {
  on: boolean; running: boolean; errorCode: UnrealErrorCode; error: string; port: number; address: string; interfaceName: string;
  category: UnrealNetworkCategory;
  beaconOn: boolean; beaconRunning: boolean; beaconWaiting: boolean; beaconPort: number;
  live: boolean; paired: boolean; fake: boolean; heardAgoSec: number; following: boolean; applying: boolean; appliedAgoMs: number;
  idleMs: number; idleWhy: '' | 'no-song' | 'lanes' | 'unreal';
  refusedAgoSec: number; refusedCode: '' | UnrealRefusalCode;
  /** the active song's lanes Unreal finds no actor for — only lanes UNREAL BRIDGE made or Unreal bound before; never from a test client */
  missing: { id: string; name: string }[];
  /** set-list songs with a bake stamp; at = HH:MM today, else YYYY-MM-DD; bakedAt = the stamp's own time (ISO), which tells one bake from the next */
  baked: { songId: string; stale: false | 'lanes' | 'fps'; at: string; bakedAt?: string }[];
}

export interface ShowIntegrations {
  /** RESOLUME TIMELINE */
  arena: { host: string; connected: boolean; connecting: boolean; arming: boolean; statusError: string; live: boolean; busy: boolean; catalog: boolean;
    /** set-list song ids with Arena clips, effect windows or bindings */
    arranged: string[];
    /** resolumeDeckConflict for the playing song ('' = none) */
    deckConflict: string;
    /** with a conflict: the Arena deck the playing song's clips are on (its name, or 'another deck') */
    conflictDeck: string };
  /** NOTCH BRIDGE TEST LIVE */
  notch: { live: boolean; link: { running: boolean; error: string; notchConnected: boolean } | null };
  /** the AudioSlice plugin */
  audioSlice: { on: boolean; port: number; portOpen: boolean; reachable: boolean | null; lastOscAgeMs: number; keepingUp: boolean;
    ourOutput: { port: number; lanes: number; expected: number } | null };
  /** OSC COMMANDS › INCOMING */
  oscIn: { prefOn: boolean; on: boolean; port: number; portOpen: boolean };
  /** LightAct play addresses — only while a LightAct transport app is on (else null): `read` = a LightAct project was read this session, `mismatched` = song ids whose timeline listens elsewhere */
  lightact: { read: boolean; mismatched: string[] } | null;
  /** LIGHTACT API — only while the link has a project open (else null): the set-list songs with no timeline there, with several of their name, and with one that has only part of it (to confirm); `cues`: with a cue trigger that fires no section (on a row set to API); `drives` = the row is set to API, so such a song plays nothing in LightAct */
  lightactApi: { none: string[]; several: string[]; confirm: string[]; cues: string[]; drives: boolean } | null;
  /** LIGHTACT API — the rows set to API (on, no TC CHASE) that nothing can go to now, with why (apiBlocked) */
  lightactApiBlocked: { appId: string; name: string; why: string }[];
  /** STRUKTURE SYNC LOCK [0.72.0] — the LightAct rows it holds: how it stands ('' = nothing plays), LightAct's timeline and how far that is from the song (s) */
  lightactLock: { appId: string; name: string; phase: '' | 'starting' | 'in' | 'out' | 'lost' | 'still' | 'ended' | 'silent'; timeline: string; off: number | null }[];
  /**
   * UNREAL BRIDGE [0.41.0] — StruKture's own settings, codes and numbers; Unreal's names (host, project, level, actor text,
   * notes) and the native error text never enter a finding. `on` = the preference (Settings › UNREAL BRIDGE), `running` =
   * the native listener is up; `address` = the adapter it listens on (on every adapter, the first address an Unreal can
   * reach it at; '' = none); `category` =
   * Windows' network category of that adapter. `paired` = an Unreal drives the panel (the primary), `fake` = that one is
   * the test client (unreal_bridge_fake.py); `heardAgoSec` / `following` / `applying` / `appliedAgoMs` are its last
   * heartbeat hello's (`applying` = its hello's `live`: it says it applies the lanes now; `appliedAgoMs` with the hello's
   * age added). `idleMs` = how long it has applied none of the lanes while it follows and TEST LIVE is on (unrealIdleMs:
   * its hello not live; 0 when it applies or does not follow), `idleWhy` = why, as far as StruKture's side tells ('' when
   * not idle). `refused*` = the last refused connection (Infinity / '' when none).
   */
  unreal: ShowBridge;
  /** BLENDER BRIDGE [0.72.0] — the same for Blender; `idleWhy` 'unreal' = the add-on's own reason */
  blender: ShowBridge;
  /**
   * DISGUISE BRIDGE [0.50.0] — StruKture's own state; Designer's names and error text never enter a finding. `connected` =
   * Designer answered its last poll; LIVE (`live`, on for `liveForMs`, `oscReceiving` = what Designer's OSC device on the
   * LIVE port says — null before a poll told it); FOLLOW's mode; `bakeStale` = the active song's lanes changed after its
   * bake (null: not baked, or the track not read), `bakedSongId` = that song.
   */
  disguise: { connected: boolean; live: boolean; liveForMs: number; oscReceiving: boolean | null; follow: 'off' | 'api' | 'timecode'; bakeStale: boolean | null; bakedSongId: string | null };
  /**
   * TOUCHDESIGNER BRIDGE [Strukture Timeline] — read only once its store was used this session (`used`), and only
   * StruKture's own state: the song ids are set-list songs, in set-list order; TouchDesigner's names and sentences never
   * enter a finding (`what` names StruKture's own paths and lanes). `connected` = the component answered its last
   * polls; `clock` = its clock's state (null while not connected). The lists are filled only while connected: `stale` —
   * a scene TouchDesigner holds is another bake than the lanes make now (lanes, bindings or scene COMP changed — MOODS are
   * never baked), its read-back was not verified, or it was baked at another rate than TouchDesigner runs at (a moved
   * Start TC or length alone is `timesDiffer`); `incomplete` — its last bake left bound lanes out (StruKture's lane
   * labels; why is the panel's to say); `notBaked` — a song with a scene COMP that TouchDesigner does not hold (with
   * lanes, or with none: then its COMP never switches on); `missing` — its scene COMP, its TARGET or a bound parameter
   * is known not to be in TouchDesigner; `timesDiffer` — TouchDesigner's Start TC or length for a scene is not the set
   * list's (SEND TIMES); `strays` — scenes TouchDesigner holds of songs no longer in the set list (by count: their names
   * are TouchDesigner's), `overlaps` = the set-list song whose time one of them would play into (null: none).
   */
  touchdesigner: {
    used: boolean; connected: boolean; clock: TdClockState | null;
    /** where the component takes its time from (its Clock Source) while TouchDesigner answers, else null [0.63.1] */
    clockSource: TdStatus['clock']['source'] | null;
    /** the kinds of timecode another device was seen feeding it this session (the bridge's memory) [0.63.1] */
    clockElsewhere: TdClockElsewhere;
    stale: string[]; incomplete: { songId: string; lanes: string[] }[]; notBaked: string[];
    missing: { songId: string; what: string }[]; timesDiffer: string[]; strays: { id: string; overlaps: string | null }[];
    /** TouchDesigner's Show Rate when it is not the set list's timecode rate (both in frames per second), else null */
    showRate: { td: number; show: number } | null;
    /** set-list songs whose scene COMP holds other songs' scene COMPs (`inner`), by StruKture's own assignments —
     *  known with TouchDesigner away too — and, while it answers, what TouchDesigner reports */
    overlaps: { outer: string; inner: string[] }[];
    /** TouchDesigner's graphics card past a TD_GPU_HOT threshold, while it answers: why, in StruKture's words (load,
     *  VRAM, temperature — figures only); null when not hot, not connected or not reported */
    gpuHot: { why: string[] } | null;
    /** songs whose lanes drive operators outside the song's scene COMP: `lanes` by StruKture's own bindings (known with
     *  TouchDesigner away too, lane names), `td` how many channels TouchDesigner counts so while it answers (0: none,
     *  or a component that does not say) */
    bindingsOutside: { songId: string; lanes: string[]; td: number }[];
  };
  /**
   * SHOTZ BRIDGE [0.51.0] — StruKture's own settings, codes and numbers; SHOTZ's names and the native error text never
   * enter a finding. `on` = the preference (Settings › SHOTZ BRIDGE), `running` = the native listener is up, `errorCode`
   * = why it did not start ('' = no answer yet); `address` / `interfaceName` = the adapter it is set to ('' = THIS
   * COMPUTER ONLY or ALL ADAPTERS), `category` = Windows' network category of that adapter, `adapterDown` = it listens but
   * that adapter went down (only this computer reaches it until it is back).
   */
  shotz: { on: boolean; running: boolean; errorCode: '' | 'port-refused' | 'no-interface' | 'interface-missing' | 'port-in-use' | 'listen-failed';
    port: number; address: string; interfaceName: string; category: string; adapterDown: boolean };
}

export interface ShowMcp {
  /** Settings › MCP switched on (this device) */
  enabled: boolean;
  /** developer tools (usePrefs.mcpDev) */
  dev: boolean;
  running: boolean;
  error: string;
  port: number;
  /** a status has arrived (useMcp.rev) */
  rev: number;
  /** STRUKTURE_MCP_TOKEN / STRUKTURE_MCP_DEV in the environment */
  envConfigured: boolean;
  envDev: boolean;
  /** discovery copies written this session */
  discoveryWritten: number;
  discoveryError: string;
}

/**
 * BACKUP STRUKTURE [0.43.0] — this computer's side of the pair as the host and the page last told it (backupStore), in
 * StruKture's own words: never the token, no address. The other computer's name is not here at all — a finding says
 * "the MAIN", "the BACKUP" or "the other computer". What describes the copy (`revCopy`, `songsMissing`, `bytesToGo`,
 * `analysisDiffers`) is the STANDBY's copy, whichever computer reads it: its own on a STANDBY, what it reported on the
 * LIVE computer. `lastTakeover` only while this computer is still LIVE at the term it took over with, by itself (never a
 * TAKE OVER or a RECLAIM). The context reader reads it under the `machine` slice: one that throws is "this computer's
 * readings" not read.
 */
export interface ShowBackup {
  /** BACKUP is on for this computer (backup.json, as the host reported it) */
  on: boolean;
  /** the desktop app with a BACKUP host */
  native: boolean;
  role: 'off' | 'boot' | 'ambiguous' | 'standby' | 'live' | 'listen';
  designation: 'MAIN' | 'BACKUP';
  watch: string; veto: string; cause: string;
  armed: boolean;
  /** why this STANDBY is not armed (the host's code: never-live, not-in-sync, versions, show-changed, page, off) */
  armWhyNot: string;
  inSync: boolean; inSyncForSec: number;
  compat: 'same' | 'warn' | 'refused' | 'unknown';
  versionHere: string; versionThere: string; buildHere: string; buildThere: string;
  /** PROJECT_SCHEMA here and the other computer's (null until it said) */
  schemaHere: number; schemaThere: number | null;
  /** a session is up with the other computer, now */
  paired: boolean;
  peerHeard: boolean;
  /** how long the other computer has not been heard (s), null while it is or when it never was */
  peerSilentSec: number | null;
  /** the two were paired at some point of this run */
  pairedThisSession: boolean;
  /** how long the session that is up has been (s) */
  pairedForSec: number | null;
  /** the last pairing refusal: the tokens differ (`auth`), a third computer has the token (`busy`), two of one designation */
  refusal: '' | 'auth' | 'busy' | 'designation';
  /** listening on at least one adapter, and why not (`listenCode`: port-in-use, no-interface, interface-missing) */
  listening: boolean; listenCode: string;
  tcpPort: number;
  /**
   * path adapters Windows files as Public that keep the heartbeat out while the other computer is heard on another path
   * (their names only) — when it is heard on none, nothing says it is the Public one's doing
   */
  publicAdapters: string[];
  /** a path adapter Windows files as Public, whether or not the heartbeat comes through it (not paired names it as a possible cause) */
  publicNetwork: boolean;
  /** the other computer's role, whether it is armed, whether it plays, why it is not armed (on the LIVE computer, from its report) */
  peerRole: string; peerArmed: boolean; peerPlaying: boolean; peerNotArmedWhy: string;
  peerPageHz: number | null; peerPageHidden: boolean;
  /** this page's frame rate */
  ownPageHz: number;
  /** the LIVE computer's revision, and the one the STANDBY applied */
  revLive: number; revCopy: number;
  /** how long the copy has been behind (s, 0 = in step) — read on the STANDBY */
  behindSec: number;
  songsMissing: number; bytesToGo: number; analysisDiffers: number;
  twoLive: boolean;
  /** nobody is LIVE: this computer and the other one both stand by, or this one cannot tell (ambiguous) */
  nobodyLive: boolean;
  lastTakeover: { atWallMs: number; cause: string } | null;
  held: { osc: number; dmx: number; timecode: number; midi: number };
  /** armed, and nothing on the show network but the other computer heard in the last minute (X17's witnesses) */
  noWitness: boolean;
  /** what leaves this computer on its own cables: 'music' | 'ltc-card' | 'midi-usb' */
  localOutputs: string[];
  /** this computer's own DECK SYNC adapter (the machine-key overlay, usePrefs.backupMachine), null when none is kept */
  machineIface: string | null;
}

/** The slower reads, filled by fetchNeeds. null = not fetched, failed, or no answer in time — never a pass. */
export interface ShowNeeds {
  /** MTC ports by name (timecodeListMtcDevices) */
  mtcPorts: { inputs: string[]; outputs: string[] } | null;
  /** the native OSC senders (oscListSenders): lastErrorMs is epoch ms */
  oscSenders: { host: string; port: number; msgsSent: number; lastError: string; lastErrorMs: number }[] | null;
  /** this computer's network adapters (netInterfaces) */
  nets: NetInterface[] | null;
  /** the output devices as the system lists them (peekOutputDevices; after the CHECK NOW refresh when that ran) */
  peek: { devices: { id: string; name: string }[]; defaultName: string; named: boolean } | null;
  /** song files on disk (deep, stopped only): pass = a pass ran this project; exists per path statted (absent = not statted) */
  files: { pass: boolean; exists: Record<string, boolean> };
  /**
   * the issues of the last compile of the playing song's Arena program — the reasons LIVE would be refused ([] = none),
   * null = not compiled for this song. A deep run compiles (while connected, LIVE off and stopped), and any run that may
   * compile does once Arena's catalog changed since; every run, deep or not, gets the last result back while E holds the
   * song it was compiled for
   */
  arenaIssues: string[] | null;
  /** arenaIssues is from before the last KEYFRAMES change (an edit, or only a redraw): it may be gone — a deep run compiles again */
  arenaIssuesStale: boolean;
  /**
   * arenaIssues is from another Arena catalog than the one read now (a reconnect, a composition, deck or phase source
   * read again — a fix made in Arena): it may be gone. Compiled again on the next run while stopped; this one could not
   */
  arenaCatalogMoved: boolean;
  /** the drives the show writes to (fsVolumes), grouped by drive [0.40.0] */
  disk: { volumes: ShowVolume[] } | null;
  /** this computer's processor load (machineLoad) [0.40.0] */
  load: ShowLoad | null;
  /** needs that did not answer in time this run */
  timedOut: AsyncNeed[];
}

export interface ShowMemo {
  /** the native LTC output's rendered frames when they last changed (perf ms) */
  ltcFrames: { value: number; at: number } | null;
  /** how long they have not moved (ms; 0 = they moved, or no sample yet) */
  ltcStillMs: number;
}

export interface ShowCtx {
  /** Date.now() at the read */
  now: number;
  /** performance.now() at the read */
  perf: number;
  /** a deep run: the slower reads too (CHECK NOW, an MCP refresh, after a load) */
  deep: boolean;
  /** the operator asked (CHECK NOW): the one silent device-name unlock may run */
  operator: boolean;
  /** the window is minimised */
  hidden: boolean;
  /** Date ms this page started (LOG lines older than it are the previous session's) */
  pageStart: number;
  /** inside the desktop app (isNative()) */
  native: boolean;
  /** on a Mac (isMacHost()) */
  mac: boolean;
  /** useAppInfo.platform ('' until the host said) */
  platform: string;
  /** versionLine(): "StruKture 0.39.0 (build 153)" */
  app: string;
  /** this build carries the trained PulseNet model (useAppInfo.bundledPulseNet; null until the host said) [0.62.0] */
  bundledPulseNet: boolean | null;
  /** native functions this host has, of those a check depends on (hasNativeFunction) — fsVolumes and machineLoad from 0.40.0 */
  hostHas: { oscListSenders: boolean; fsVolumes: boolean; machineLoad: boolean };
  /** slices that could not be read, and why (their checks are NOT CHECKED) */
  failed: Partial<Record<SliceKey, string>>;
  project: ShowProject;
  songs: ShowSongs;
  library: ShowLibrary;
  transport: ShowTransport;
  /** the project's settings */
  S: Settings;
  /** normalizeDeckSync(S.deckSync) */
  ds: DeckSyncConfig;
  /** normalizeAbletonLink(S.abletonLink) */
  lk: AbletonLinkConfig;
  /** normalizeEssentia(S.essentia) */
  es: EssentiaConfig;
  tc: ShowTimecode;
  audio: ShowAudio;
  midi: ShowMidi;
  routes: ShowRoutes;
  decks: ShowDecks;
  integrations: ShowIntegrations;
  mcp: ShowMcp;
  /** this computer's readings (machine health) [0.40.0] */
  machine: ShowMachine;
  /** BACKUP STRUKTURE: this computer's side of the pair [0.43.0] */
  backup: ShowBackup;
  needs: ShowNeeds;
  memo: ShowMemo;
}
