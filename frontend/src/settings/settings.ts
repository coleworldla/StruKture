/**
 * Settings model — the `SET` object of the prototype, grouped into the six
 * overlay tabs. Values are project-scoped (serialised under `strukture.settings`).
 */
import { create } from 'zustand';
import { waveSchemeNames } from '@/theme/tokens';
import { FPS_OPTIONS, tcFps, type FpsSel } from '@/time/smpte';
import { log } from '@/log/log';
import { useApp } from '@/store/app';
import { pickPath, useDevices } from './devices';
import { ltcLine, useLtcStatus } from '@/engine/ltcStatus';
import { mtcOutName, mtcOutOptions, openTcSetupGuide, OWN_MTC_PORT, outputEngineIndex, tcChaseLine, tcLoopbackLine, useTimecode, type TcOutStat } from '@/engine/timecode';
import { setRtSource, useRealtime } from '@/engine/realtime';
import { midiDevOpts, rehookMidi, useMidi } from '@/engine/midi';
import { cancelStemEngine, checkStemEngine, chooseStemsModel, deformerCanRun, deformerLine, earshotLine, installDeformer, installEarshot, installStemEngine, pickLyricsModel, STEM_MODELS, stemEngineLine, stemsDeviceText, useStemEngine } from '@/engine/stemEngine';
import { invoke, isNative } from '@/bridge/juce';
import { setUiScale, UI_SCALES, useUiScale } from '@/shell/uiScale';
import { wsSize } from '@/shell/wsRef';
import { setSkin, SKINS, skinNow, type Skin } from '@/theme/skin';
import { defaultTransportApps, lightactAddr, LIGHTACT_DEFAULT_TIMELINE, newTransportApp, SONG_TOKEN, TRANSPORT_PRESETS, type TransportApp, type TransportPreset } from './transportPresets';
import { mcpConfigSnippets, refreshMcpStatus, setEarshotOn, setMcpDev, setMcpEnabled, setMcpFollow, setMcpPort, useMcp } from '@/engine/mcpStore';
import { markProjectDirty, useProject } from '@/engine/projectStore';
import { migrateTransportApp, migrateUnrealApps, migrateUnrealDests } from './transportPresets';
import { setLyricsModel, setStemsOn, usePrefs } from '@/persist/prefs';
import { useLibrary } from '@/engine/libraryStore';
import { isTcCable, normalizeSink, OUTPUT_MODES, refreshOutputDevices, tcCableDevice, useAudioOutput } from '@/engine/audioOutput';
import { timecodeOutputState, useTransport, type OutputMode } from '@/engine/clock';
import { installTcDevice, nativeLtcLive, nativeLtcMode, nativeTcOut, rescanNativeLtc, TC_OUT_NAME, useNativeLtc } from '@/engine/nativeLtc';
import { audioSliceLanes, audioSliceManualSetup, audioSliceSettings, audioSliceStatusLine, configureAudioSlice, refreshAudioSliceStatus, setAudioSlice, useAudioSlice } from '@/engine/plugins/audioslice';
import { oscInRate, oscInStats } from '@/engine/oscIn';
import { openOwnProgram, openProgramsFolder, useOwnPrograms } from '@/engine/ownPrograms';
import { detectNetworks, networkLines, setOscViewerOn, setOscViewerPort, useOscViewer } from '@/engine/oscViewerStore';
import { openAbout, useAppInfo, versionLine } from '@/engine/appInfo';
import { ARTNET_MAX_UNIVERSES, artnetRangeText, artnetStatusLine, artnetUniverseCount } from '@/engine/artnet';
import { DECK_SYNC_DEFAULTS, normalizeDeckSync, type DeckSyncConfig } from './deckSyncConfig';
import { ABLETON_LINK_DEFAULTS, normalizeAbletonLink, type AbletonLinkConfig } from './abletonLinkConfig';
import { ESSENTIA_DEFAULTS, normalizeEssentia, type EssentiaConfig } from './essentiaConfig';
import { CUE_LEAD_BARS_DEFAULT, cueLeadBars } from '@/engine/cueCallerConfig';
import { CUE_MIDI_CH_DEFAULT, CUE_MIDI_NOTE_DEFAULT, cueMidiCh, cueMidiMapText, cueMidiNote } from '@/engine/cueMidi';
import { dirname, join } from '@/persist/fs';
import { askNewUnrealToken, refreshUnrealNetworks, setUnrealBridgeNet, setUnrealBridgeOn, setUnrealTokenText, showUnrealToken, useUnreal } from '@/engine/unrealStore';
import { clearUnrealLockouts, useUnrealLink } from '@/engine/unrealLink';
import { askNewBlenderToken, refreshBlenderNetworks, setBlenderBridgeNet, setBlenderBridgeOn, setBlenderTokenText, showBlenderToken, useBlender } from '@/engine/blenderStore';
import { clearBlenderLockouts, useBlenderLink } from '@/engine/blenderLink';
import { BLENDER, UNREAL, type BridgeProduct } from '@/engine/bridgeProduct';
import type { BridgeLinkState } from '@/engine/bridgeLink';
import { UNREAL_RETRY_START_CODES, unrealRefusalText, unrealWhere, type UnrealBridgePrefs } from '@/engine/unrealBridge';
import { maskUnrealToken, UNREAL_BEACON_PORT, UNREAL_BRIDGE_DEFAULT_PORT, type UnrealInterface } from '@/engine/unrealProtocol';
import { backupPairInUse, backupRows } from './backupSettings';
import { webRemoteRows } from './webRemoteSettings';
import { shotzBridgeRows } from './shotzBridgeSettings';
import { MACHINE_KEYS } from '@/engine/backupOverlay';
// SHOTZ plugin [0.52.0]: imported after the bridge rows, so every module it needs is loaded before it registers
import { setShotz, shotzLanes, shotzSettings, shotzStatusLine } from '@/engine/plugins/shotz';

/** BACKUP [0.43.0]: the settings that belong to a computer, not the show — their rows stay editable on a STANDBY */
const MACHINE_ROW_KEYS: ReadonlySet<keyof Settings> = new Set<keyof Settings>(MACHINE_KEYS);

export interface OscDest {
  on: boolean; name: string; host: string; port: string;
  /**
   * ALL LEVEL [0.31.0]: the level an every-song (ALL) route's automatic address gets in place of a song name, so ALL and
   * SONG routes to this destination have the same depth — `/strukture/TD/all/an_bass` beside `/strukture/TD/strata/an_bass`
   * (a receiver that strips three levels reads both). Empty / absent = the two levels every version before used.
   */
  allLevel?: string;
  /**
   * RATE [0.31.0]: how many times a second ROUTING sends to this destination, 1–120, on its own timer (not the screen's
   * frame); 0 / absent = the Send interval of Settings › OSC & NETWORK, as every version before.
   */
  rateHz?: number;
  /**
   * TIME [0.31.0]: every send tick to this destination is one OSC bundle that starts with `/strukture/time` — the song time
   * the values in it belong to, the lane beat, the bar, playing, a tick counter and the song time heard at the speakers —
   * so a receiver knows what song time each value is for. Off / absent = separate messages, as before.
   */
  timestamp?: boolean;
}

/** A destination's own rate (RATE), clamped to 1–120 Hz; 0 = it follows the Send interval [0.31.0]. */
export const DEST_RATE_MAX = 120;
export function destRateHz(d: Pick<OscDest, 'rateHz'>): number {
  const r = Number(d.rateHz);
  return Number.isFinite(r) && r > 0 ? Math.min(DEST_RATE_MAX, Math.max(1, r)) : 0;
}

export interface Settings {
  capture: 'system' | 'hardware' | 'default';
  inDev: string; inCh: string;
  /** output device id from Settings › AUDIO (enumerateDevices), 'default' = the system default */
  outDev: string;
  /** output channels: the song's music channel · the file's stereo · its left / right on both outputs */
  outCh: OutputMode;
  /** TIMECODE OUT › LTC: LTC on a second device (the file's timecode side, or generated from the show clock) */
  tcOutOn: boolean; tcOutDev: string; tcOutSide: 'auto' | 'left' | 'right';
  /** LTC OUT through StruKture's audio engine (a Mac): the output device by its name, '' = the default output [0.38.1] */
  tcOutNative: string;
  /** the lead of every timecode output (LTC, MTC, Art-Net) over the music as heard, ms */
  tcOutLeadMs: number;
  /** LTC OUT source: AUTO (the file's side when it has one, generated otherwise) · FILE · GENERATE [0.38.0] */
  tcOutSource: 'auto' | 'file' | 'generate';
  /** generated LTC level, dBFS peak */
  tcOutLevelDb: number;
  /** LTC OUT channel on its device: 'both' or '1' … '8' */
  tcOutCh: string;
  /** every timecode output while the transport stands: HOLD the stopped frame (true) or go silent */
  tcHold: boolean;
  /** TIMECODE OUT › ART-NET: send Art-Net timecode (to anHost:anPort) [0.38.0; before, Local generator + a host did] */
  anTcOut: boolean;
  oscMs: number; natOsc: boolean;
  /** CUE OUT [0.59.0]: a cue sends an OSC message to every enabled destination when CUE CALLER calls it GO */
  cueOutOn: boolean;
  /** CUE OUT's address: {dept} = the cue's type, {n} = its number in the song */
  cueOutAddr: string;
  /** CUE OUT's MIDI notes [0.64.0]: a cue called GO plays its type's note (engine/cueMidi.ts) — a switch apart from cueOutOn */
  cueMidiOn: boolean;
  /** … on this channel (1–16) */
  cueMidiCh: number;
  /** … the first cue type's note (0–127); every type after it is one note up */
  cueMidiNote: number;
  /** the show's own cue types, after the seven departments [0.59.0] (engine/cueTypes.ts) */
  cueTypes: { id: string; name: string; color: string }[];
  /** MIRROR TO A VIEWER: a copy of every outgoing OSC packet to this address (another StruKture's INCOMING) */
  mirrorOn: boolean; mirrorHost: string; mirrorPort: string;
  /** ART-NET DMX OUT: where ROUTING's DMX routes go as ArtDmx (255.255.255.255 = every Art-Net node on the network, this machine included) */
  dmxHost: string; dmxPort: string;
  /** ART-NET DMX OUT: how many universes go out (U1 … U<n>, 1–64) while the song has a DMX route */
  dmxUniverses: number;
  dests: OscDest[];
  scheme: string;
  tcGen: boolean; fps: FpsSel; startTc: string; showSmpte: boolean;
  mtcIn: string; mtcOut: string; anIn: string; anHost: string; anPort: string; anBc: boolean;
  /** 1-based capture input that carries LTC for the "LTC (audio in)" timecode source */
  ltcCh: string;
  /** every switched-on input engine chases the incoming clock (FOLLOW on all of them) */
  tcAutoPlay: boolean;
  /** CUE CALLER [0.45.0]: bars before a cue its STANDBY is called (1, 2, 4, 8 or 16) */
  cueStandbyBars: number;
  midiIn: string; midiOut: string;
  /** PulseNet: OFF (the DSP lanes, as before 0.17.48) · BUNDLED (the Seed 31 network shipped with the app) · FILE (pulsePath) */
  pulseModel: string; pulsePath: string; pulseModelEvents: boolean; stemEng: string;
  autosave: boolean; undoN: number;
  /** songs kept decoded in memory for instant switches: '2' | '4' | '8' | '12' | 'all' */
  keepDecoded: string;
  /** universal transport control: other apps driven over OSC (Settings › TRANSPORT) */
  transportApps: TransportApp[];
  /** DECK SYNC: follow the CDJs on the Pro DJ Link network */
  deckSync: DeckSyncConfig;
  /** Ableton Link: follow the session's tempo, or lead it from the playing song */
  abletonLink: AbletonLinkConfig;
  /** ESSENTIA: Essentia's audio features, live from the capture and per song */
  essentia: EssentiaConfig;
  /** TOUCHDESIGNER BRIDGE › TOUCHDESIGNER PROJECT: the .toe OPEN IN TOUCHDESIGNER starts, '' none (this project's own) */
  tdProject: string;
  /** NOTCH BRIDGE › CREATE NOTCH PROJECT, this project's own */
  notchOsc: NotchOscSettings;
}

/** `lanes`: KEYFRAMES lanes without a route get one to Notch. `sent`: the sources it has sent there, by song id ('' = every song) — one of them without a route to Notch now was taken out of ROUTING. */
export interface NotchOscSettings { lanes: boolean; sent: Record<string, string[]> }
/** A project saved before it has the lanes on and nothing sent. */
function normalizeNotchOsc(v: unknown): NotchOscSettings {
  const o = (v && typeof v === 'object' ? v : {}) as { lanes?: unknown; sent?: unknown }, sent = o.sent && typeof o.sent === 'object' ? Object.entries(o.sent) : [];
  return { lanes: o.lanes !== false, sent: Object.fromEntries(sent.filter(([, k]) => Array.isArray(k)).map(([song, k]) => [song, (k as unknown[]).filter((x): x is string => typeof x === 'string')])) };
}

export function defaultSettings(): Settings {
  return {
    capture: 'system', inDev: 'System audio output (Core Audio tap)', inCh: '2',
    outDev: 'default', outCh: 'music', tcOutOn: false, tcOutDev: 'default', tcOutNative: '', tcOutSide: 'auto', tcOutLeadMs: 0,
    tcOutSource: 'auto', tcOutLevelDb: -10, tcOutCh: 'both', tcHold: true, anTcOut: false,
    oscMs: 66, natOsc: false,
    cueOutOn: false, cueOutAddr: '/strukture/cue/{dept}', cueTypes: [],
    cueMidiOn: false, cueMidiCh: CUE_MIDI_CH_DEFAULT, cueMidiNote: CUE_MIDI_NOTE_DEFAULT,
    mirrorOn: false, mirrorHost: '', mirrorPort: '9010',
    dmxHost: '255.255.255.255', dmxPort: '6454', dmxUniverses: 1,
    dests: [
      { on: true, name: 'TouchDesigner', host: '127.0.0.1', port: '9000' },
      { on: true, name: 'Resolume Arena', host: '10.0.1.24', port: '7000' },
      // UNREAL BRIDGE [0.41.0]: off port 8000 (Unreal Editor's own MCP server uses it), and one for an Unreal on this computer
      { on: false, name: 'Unreal nDisplay', host: '10.0.1.30', port: '8100' },
      { on: false, name: 'Unreal Editor', host: '127.0.0.1', port: '8100' },
      { on: true, name: 'Notch', host: '10.0.1.40', port: '9001' },
      { on: true, name: 'Lightact', host: '10.0.1.50', port: '8010' },
      { on: true, name: 'Disguise', host: '10.0.1.60', port: '7401' },
    ],
    scheme: 'Rekordbox Classic', tcGen: true, fps: '30', startTc: '00:00:00:00', showSmpte: true,
    mtcIn: 'None', mtcOut: 'None', anIn: '6454', anHost: '127.0.0.1', anPort: '6454', anBc: true,
    ltcCh: 'auto',
    tcAutoPlay: false,
    cueStandbyBars: CUE_LEAD_BARS_DEFAULT,
    midiIn: 'No input — file analysis', midiOut: 'None',
    pulseModel: 'OFF', pulsePath: '', pulseModelEvents: false, stemEng: 'Native (bundled)',
    autosave: true, undoN: 60, keepDecoded: '8',
    transportApps: defaultTransportApps(),
    deckSync: { ...DECK_SYNC_DEFAULTS },
    abletonLink: { ...ABLETON_LINK_DEFAULTS },
    essentia: { ...ESSENTIA_DEFAULTS },
    tdProject: '',
    notchOsc: { lanes: true, sent: {} },
  };
}

/**
 * The settings with every output off, as a new project starts: timecode (LTC, MTC, Art-Net), CUE OUT and its MIDI notes,
 * and the transport apps. Where they go stays: devices, ports, hosts and addresses are the rig's, not the show's. The
 * same object back when nothing was on.
 */
export function outputsOff(s: Settings): Settings {
  const mtc = !!s.mtcOut && s.mtcOut !== 'None', apps = s.transportApps || [];
  if (!s.tcOutOn && !mtc && !s.anTcOut && !s.cueOutOn && !s.cueMidiOn && !apps.some((a) => a.on)) return s;
  return { ...s, tcOutOn: false, mtcOut: 'None', anTcOut: false, cueOutOn: false, cueMidiOn: false, transportApps: apps.map((a) => (a.on ? { ...a, on: false } : a)) };
}

interface SettingsStore {
  set: Settings;
  update: <K extends keyof Settings>(key: K, value: Settings[K], label?: string) => void;
  updateDest: (i: number, patch: Partial<OscDest>) => void;
  addDest: () => void;
  removeDest: (i: number) => void;
  reset: () => void;
  replace: (s: Settings) => void;
  updateTransportApp: (id: string, patch: Partial<TransportApp>) => void;
  setTransportPreset: (id: string, preset: TransportPreset) => void;
  /** PER-SONG: {song} in the addresses takes each song's value (LightAct: template the timeline addresses) */
  setTransportPerSong: (id: string, on: boolean) => void;
  addTransportApp: () => void;
  removeTransportApp: (id: string) => void;
}

/** the PulseNet path default of 0.17.47 and earlier — a placeholder that never named a file */
const LEGACY_PULSE_PATH = '~/StruKture/models/pulsenet_v7.skmodel';
export const PULSE_MODEL_OPTS = ['OFF', 'BUNDLED', 'FILE'] as const;
const absolutePath = (p?: string) => !!p && p !== LEGACY_PULSE_PATH && /^([a-zA-Z]:[\\/]|\/)/.test(p);
/**
 * The PulseNet mode a saved project means when its file has none (saved before 0.18.0): OFF — the
 * DSP lanes it was made with — unless it named a model file of its own, which was the only way a
 * model ran before 0.17.48.
 */
export function pulseModelFor(saved: { pulseModel?: string; pulsePath?: string }): string {
  if (saved.pulseModel && (PULSE_MODEL_OPTS as readonly string[]).includes(saved.pulseModel)) return saved.pulseModel;
  return absolutePath(saved.pulsePath) ? 'FILE' : 'OFF';
}

/**
 * A project's saved settings over the current ones (opening a project). Keys a file saved before they existed take
 * their defaults — never the previous project's: PulseNet's mode (pulseModelFor), and TIMECODE OUT [0.38.0], where
 * Art-Net timecode stays on where Local generator and a host sent it. The native LTC device [0.38.1] is this machine's:
 * a project that names none keeps the current one.
 */
export function mergeSavedSettings(current: Settings, saved: Partial<Settings>): Settings {
  const fresh = defaultSettings();
  const since038: Partial<Settings> = { anTcOut: !!saved.tcGen && !!saved.anHost, tcOutSource: fresh.tcOutSource, tcOutLevelDb: fresh.tcOutLevelDb, tcOutCh: fresh.tcOutCh, tcHold: fresh.tcHold,
    // CUE OUT, the show's own cue types [0.59.0] and the MIDI notes [0.64.0]: an older show opens with none, never sending what the last one did
    cueOutOn: fresh.cueOutOn, cueOutAddr: fresh.cueOutAddr, cueTypes: fresh.cueTypes, cueMidiOn: fresh.cueMidiOn, cueMidiCh: fresh.cueMidiCh, cueMidiNote: fresh.cueMidiNote,
    // LTC, MTC and the transport apps the same way [0.65.2]
    tcOutOn: fresh.tcOutOn, mtcOut: fresh.mtcOut, transportApps: outputsOff(current).transportApps };
  const missing = Object.fromEntries(Object.entries(since038).filter(([k]) => !(k in saved)));
  // the native LTC device is this machine's: a project that names none (older, or saved on Windows) keeps it
  // TOUCHDESIGNER PROJECT and CREATE NOTCH PROJECT's are the project's own: a project saved without them opens without them
  return { ...current, ...missing, ...saved, pulseModel: pulseModelFor(saved), tcOutNative: saved.tcOutNative || current.tcOutNative || '', tdProject: typeof saved.tdProject === 'string' ? saved.tdProject : '', notchOsc: normalizeNotchOsc(saved.notchOsc) } as Settings;
}

/**
 * Settings that were saved and shown but drove nothing, so their rows are gone: Noise gate, Sample rate and Buffer size
 * (AUDIO), Send MIDI clock (MIDI) and the DJ PROTOCOLS Pro DJ Link / StageLinQ switches (TIMECODE — DECK SYNC and the
 * TIMECODE engines are the real ones). An older project still carries them; opening it drops them, so they are never
 * saved again.
 */
export const RETIRED_SETTINGS = ['gateDb', 'sr', 'buf', 'midiClk', 'pdj', 'slq'] as const;
function withoutRetired(s: Settings): Settings {
  const out: Record<string, unknown> = { ...s };
  for (const k of RETIRED_SETTINGS) delete out[k];
  return out as unknown as Settings;
}

/** keys the native timecode manager consumes — a change re-sends the protocol settings */
const TIMECODE_KEYS = new Set<keyof Settings>(['mtcIn', 'mtcOut', 'anIn', 'anHost', 'anPort', 'anBc', 'ltcCh', 'fps', 'anTcOut', 'tcHold']);
/** All settings changed at once (a show opened, RESET DEFAULTS): the native timecode manager hears of it when one of its own did. */
function tellTimecode(was: Settings, now: Settings): void {
  for (const k of TIMECODE_KEYS) if (was[k] !== now[k]) { void import('@/engine/timecode').then((m) => m.syncNative()); return; }
}

export const useSettings = create<SettingsStore>((setState, get) => ({
  set: defaultSettings(),
  update: (key, value, label) => {
    setState({ set: { ...get().set, [key]: value } });
    markProjectDirty('project');
    if (label) log('info', 'settings', `${label} → ${typeof value === 'boolean' ? (value ? 'on' : 'off') : String(value)}`);
    if (TIMECODE_KEYS.has(key)) void import('@/engine/timecode').then((m) => m.syncNative());
    // the model and its onset / drums toggle are start options of the native capture: restart a running one
    if (key === 'pulseModel' || key === 'pulsePath' || key === 'pulseModelEvents') void import('@/engine/live').then((m) => { if (m.useLive.getState().running) void m.startLive(); });
  },
  updateDest: (i, patch) => {
    const dests = get().set.dests.map((d, j) => (j === i ? { ...d, ...patch } : d));
    setState({ set: { ...get().set, dests } });
    markProjectDirty('project');
  },
  addDest: () => {
    setState({ set: { ...get().set, dests: [...get().set.dests, { on: true, name: 'New destination', host: '127.0.0.1', port: '9000' }] } });
  },
  removeDest: (i) => {
    setState({ set: { ...get().set, dests: get().set.dests.filter((_, j) => j !== i) } });
    markProjectDirty('project');
  },
  reset: () => {
    const was = get().set;
    setState({ set: defaultSettings() });
    tellTimecode(was, get().set);
    log('warn', 'settings', 'reset to defaults');
    markProjectDirty('project');
  },
  // older projects have no transportApps block → the defaults (all off)
  replace: (s) => {
    const was = get().set;
    // the factory Unreal rows of a project made before 0.41.0 move off port 8000 (Unreal Editor's own MCP server) — untouched rows only
    const dests = migrateUnrealDests(Array.isArray(s.dests) ? s.dests : defaultSettings().dests);
    const apps = migrateUnrealApps((Array.isArray(s.transportApps) ? s.transportApps : defaultTransportApps()).map(migrateTransportApp));
    if (dests.changed || apps.changed) log('info', 'settings', 'the factory Unreal rows moved off port 8000 (Unreal Editor uses it for its own MCP server) to 8100, and an Unreal Editor row on 127.0.0.1 was added — all off');
    setState({ set: {
    ...withoutRetired(s),
    dests: dests.list,
    // projects saved before 0.17.48 carry the old placeholder default, never a real file: empty = the bundled model
    pulsePath: s.pulsePath === LEGACY_PULSE_PATH ? '' : (s.pulsePath ?? ''),
    pulseModel: pulseModelFor(s),
    pulseModelEvents: !!s.pulseModelEvents,
    // projects saved before Art-Net DMX output have no host / port: the broadcast default
    dmxHost: typeof s.dmxHost === 'string' ? s.dmxHost : '255.255.255.255',
    dmxPort: typeof s.dmxPort === 'string' ? s.dmxPort : '6454',
    dmxUniverses: artnetUniverseCount(s),
    transportApps: apps.list,
    // projects saved before DECK SYNC have none: off
    deckSync: normalizeDeckSync(s.deckSync),
    // projects saved before Ableton Link have none: disabled
    abletonLink: normalizeAbletonLink(s.abletonLink),
    // projects saved before ESSENTIA have none: not listening
    essentia: normalizeEssentia(s.essentia),
    // TIMECODE OUT [0.38.0]: before it, Art-Net timecode went out whenever Local generator was on and a host was set
    anTcOut: typeof s.anTcOut === 'boolean' ? s.anTcOut : !!s.tcGen && !!s.anHost,
    tcOutSource: s.tcOutSource === 'file' || s.tcOutSource === 'generate' ? s.tcOutSource : 'auto',
    tcOutLevelDb: Number.isFinite(s.tcOutLevelDb) ? Math.max(-40, Math.min(0, s.tcOutLevelDb)) : -10,
    tcOutCh: typeof s.tcOutCh === 'string' && /^(both|[1-8])$/.test(s.tcOutCh) ? s.tcOutCh : 'both',
    tcHold: s.tcHold !== false,
    tcOutNative: typeof s.tcOutNative === 'string' ? s.tcOutNative : '',
    // CUE CALLER [0.45.0]: projects saved before it call STANDBY 4 bars ahead
    cueStandbyBars: cueLeadBars(s.cueStandbyBars),
    // CUE OUT's MIDI notes [0.64.0]: only a saved true plays them
    cueMidiOn: s.cueMidiOn === true, cueMidiCh: cueMidiCh(s.cueMidiCh), cueMidiNote: cueMidiNote(s.cueMidiNote),
    // TOUCHDESIGNER PROJECT: projects saved before it have none
    tdProject: typeof s.tdProject === 'string' ? s.tdProject : '',
    notchOsc: normalizeNotchOsc(s.notchOsc),
  } });
    tellTimecode(was, get().set);
  },
  updateTransportApp: (id, patch) => {
    setState({ set: { ...get().set, transportApps: (get().set.transportApps || []).map((a) => (a.id === id ? { ...a, ...patch, addr: { ...a.addr, ...(patch.addr || {}) } } : a)) } });
    if (patch.on !== undefined) { const a = get().set.transportApps.find((x) => x.id === id); log('info', 'transport', `${a?.name || id} · transport control ${patch.on ? 'on' : 'off'}`); }
    markProjectDirty('project');
  },
  setTransportPerSong: (id, on) => {
    const a = (get().set.transportApps || []).find((x) => x.id === id);
    if (!a) return;
    const addr = a.preset === 'lightact' ? lightactAddr(on ? SONG_TOKEN : LIGHTACT_DEFAULT_TIMELINE) : a.addr;
    setState({ set: { ...get().set, transportApps: get().set.transportApps.map((x) => (x.id === id ? { ...x, perSong: on, addr } : x)) } });
    log('info', 'transport', `${a.name} · per-song addresses ${on ? 'on — the active song decides the target' : 'off'}`);
    markProjectDirty('project');
  },
  setTransportPreset: (id, preset) => {
    setState({ set: { ...get().set, transportApps: (get().set.transportApps || []).map((a) => (a.id === id ? { ...a, preset, via: undefined, addr: { ...TRANSPORT_PRESETS[preset].addr } } : a)) } });
    markProjectDirty('project');
  },
  addTransportApp: () => {
    setState({ set: { ...get().set, transportApps: [...(get().set.transportApps || []), newTransportApp('New app', 'generic', '127.0.0.1', '9000')] } });
    markProjectDirty('project');
  },
  removeTransportApp: (id) => {
    setState({ set: { ...get().set, transportApps: (get().set.transportApps || []).filter((a) => a.id !== id) } });
    markProjectDirty('project');
  },
}));

export const SETTINGS_TABS = [
  ['look', 'LOOK'], ['audio', 'AUDIO'], ['osc', 'OSC & NETWORK'], ['transport', 'TRANSPORT'], ['tc', 'TIMECODE'], ['midi', 'MIDI'], ['mcp', 'MCP'], ['unreal', 'UNREAL BRIDGE'], ['blender', 'BLENDER BRIDGE'], ['shotz', 'SHOTZ BRIDGE'], ['backup', 'BACKUP'], ['remote', 'WEB REMOTE'], ['plugins', 'PLUGINS'], ['models', 'MODELS & PROJECT'],
] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number][0];

export const SETTINGS_TITLES: Record<SettingsTab, [string, string]> = {
  look: ['Look', 'Skin, UI scale and the waveform colour scheme'],
  audio: ['Audio', 'Capture, input devices and native playback'],
  osc: ['OSC & Network', 'Destinations, send rate and realtime lanes'],
  transport: ['Transport control', 'Other apps follow play, pause, stop, seek and tempo over OSC'],
  tc: ['Timecode', 'Sync sources and protocol I/O'],
  midi: ['MIDI', 'Devices and channel maps'],
  mcp: ['MCP', 'Models read and build the show through a local MCP server'],
  unreal: ['Unreal Bridge', 'Unreal Engine on this or another computer follows the playhead, plays the lanes and bakes them'],
  blender: ['Blender Bridge', 'Blender on this or another computer follows the playhead, plays the lanes and takes them as keyframes'],
  shotz: ['SHOTZ Bridge', 'SHOTZ on this or another computer follows the playhead and the BACKUP role, and sends its camera cuts back'],
  backup: ['Backup', 'A second computer stands by with the show and takes over if this one goes quiet'],
  remote: ['Web Remote', 'A phone or tablet shows the show and presses the big buttons; alerts to your phone'],
  plugins: ['Plugins', 'Optional add-ons — your own programs, and external analyzers over OSC; StruKture runs the same without them'],
  models: ['Models & Project', 'Analysis engines, gates and project storage'],
};

/**
 * What every control row may carry [0.43.0]: `disabled` — the row is shown but does nothing, and this says why (its hover;
 * a STANDBY disables the rows the LIVE computer owns); `machine` — a THIS COMPUTER row (a device, a channel, a folder of
 * this computer), which a STANDBY keeps editable; `help` — the hover, when it is not the line under the label.
 */
interface RowOpts { disabled?: string; machine?: true; help?: string }

/** Row descriptors rendered by the settings overlay. */
export type SettingsRow =
  | { kind: 'head'; label: string }
  | { kind: 'note'; label: string }
  | ({ kind: 'seg'; label: string; desc?: string; badge?: string; opts: { v: string; name: string }[]; val: string; set: (v: string) => void } & RowOpts)
  /** an option with `disabled` shows greyed and cannot be picked (PulseNet BUNDLED in a build without the model [0.62.0]) */
  | ({ kind: 'select'; label: string; desc?: string; badge?: string; opts: { v: string; name: string; disabled?: boolean }[]; val: string; set: (v: string) => void } & RowOpts)
  | ({ kind: 'toggle'; label: string; desc?: string; badge?: string; val: boolean; set: () => void } & RowOpts)
  | ({ kind: 'slider'; label: string; desc?: string; badge?: string; min: number; max: number; step: number; val: number; valText: string; set: (v: number) => void } & RowOpts)
  /** `commit: 'blur'` [0.41.0]: the setter runs once, on Enter or leaving the field (a port or a token is never applied half typed) */
  | ({ kind: 'text'; label: string; desc?: string; badge?: string; val: string; w: string; set: (v: string) => void; commit?: 'blur' } & RowOpts)
  | ({ kind: 'path'; label: string; desc?: string; badge?: string; val: string; actName: string; act: () => void } & RowOpts)
  /** `help` [0.43.0]: what the line means, as its hover (the BACKUP readiness) */
  | { kind: 'status'; label: string; val: string; fg: string; help?: string }
  | ({ kind: 'dest'; index: number; dest: OscDest } & RowOpts)
  | ({ kind: 'tapp'; app: TransportApp } & RowOpts)
  /** `helpTitle`: the hover's title when the label is an icon; `line`: a grey line under the button; `keys`: Enter / Space press it [0.43.0] */
  | ({ kind: 'action'; label: string; help?: string; act: () => void; helpTitle?: string; line?: string; keys?: true } & RowOpts)
  /** COPY copies `copyText` when given (what is shown may be masked: the UNREAL BRIDGE token [0.41.0]) and calls onCopy after it */
  | { kind: 'code'; label: string; desc?: string; text: string; copyText?: string; onCopy?: () => void }
  | { kind: 'progress'; label: string; pct: number; text: string; desc?: string };

/** Settings › MODELS: where the loaded PulseNet model came from (the analyzer's modelSelectionSource). */
export function pulseSourceText(snap?: { modelLoaded?: boolean; modelSelectionSource?: string; modelFrontEnd?: boolean } | null): string {
  if (!snap?.modelLoaded) return '—';
  const src = snap.modelSelectionSource;
  const where = src === 'bundled_default' ? 'BUNDLED · shipped with this StruKture'
    : src === 'explicit_project_path' ? 'PROJECT PATH'
    : src === 'installed_default' ? 'INSTALLED BUNDLE'
    : src === 'installed_disabled' ? 'INSTALLED BUNDLE · disabled'
    : src || '—';
  return snap.modelFrontEnd ? `${where} · causal front end` : where;
}

/** The music would go into a virtual cable (the system default is one, or one is picked): nobody hears it. */
export function musicIntoCable(C: Pick<Settings, 'outDev'>): string {
  const a = useAudioOutput.getState();
  const music = normalizeSink(C.outDev) === 'default' ? a.defaultName : a.devices.find((d) => d.id === normalizeSink(C.outDev))?.name || '';
  if (!music || !isTcCable(music)) return '';
  return `the music goes into ${music} — a virtual cable, not your speakers${normalizeSink(C.outDev) === 'default' ? ' (installing VB-CABLE made it the Windows default: set Windows › Sound › Output back to your speakers, or pick them here)' : ': pick your speakers or interface here'}`;
}

/** Settings › TIMECODE › LTC OUT: the virtual cable that keeps LTC off the speakers — found, picked, or how to get one. */
export function tcCableLine(C: Pick<Settings, 'tcOutDev' | 'tcOutOn'>): string {
  const cable = tcCableDevice();
  if (!cable) return 'none on this computer · to keep LTC off the speakers and send it to an app here, install VB-CABLE (vb-audio.com) and rename its devices in Windows › Sound: the output to "Strukture TC Out", the input ("CABLE Output") to "Strukture TC In" — the follower\'s audio input';
  const picked = normalizeSink(C.tcOutDev) === cable.id;
  const renamed = /strukture tc out/i.test(cable.name);
  return `${picked ? (C.tcOutOn ? 'LTC goes into' : 'LTC out (off) is set to') : 'found'} ${cable.name}${renamed ? '' : ' (rename it "Strukture TC Out" in Windows › Sound to know it at a glance)'} · the follower reads the cable\'s input side${renamed ? ' (Strukture TC In)' : ' (CABLE Output)'}`;
}

/**
 * LTC on the music's own output is heard with the song (a laptop's one pair of speakers). Empty when it goes elsewhere:
 * another device, or a channel past the stereo pair the music plays on.
 */
export function ltcHeardWarning(C: Pick<Settings, 'tcOutOn' | 'tcOutDev' | 'outDev' | 'tcOutCh'>): string {
  if (!C.tcOutOn || normalizeSink(C.tcOutDev) !== normalizeSink(C.outDev)) return '';
  if (Number(C.tcOutCh) >= 3) return '';
  return 'you will hear it: LTC shares the music\'s output — pick another LTC device (an interface output, or a virtual cable such as VB-Audio\'s CABLE Input that LightAct reads as its audio input) or a spare channel (3 and up)';
}

/** LTC through StruKture's audio engine (a Mac): LTC on the music's own output is heard with the song. */
export function nativeLtcHeardWarning(C: Pick<Settings, 'tcOutOn' | 'tcOutNative' | 'tcOutCh'>): string {
  if (!C.tcOutOn || C.tcOutNative || Number(C.tcOutCh) >= 3) return '';
  return `you will hear it: LTC goes to the default output with the music — pick ${TC_OUT_NAME} (for an app on this Mac), an interface output or a spare channel (3 and up)`;
}

/** Settings › TIMECODE › LTC OUT, a Mac: StruKture TC Out found, picked, or how to install it. */
export function nativeTcOutLine(C: Pick<Settings, 'tcOutNative' | 'tcOutOn'>): string {
  const n = useNativeLtc.getState();
  const dev = nativeTcOut();
  if (dev) return `${C.tcOutNative === dev.name ? (C.tcOutOn ? 'LTC goes into' : 'LTC out (off) is set to') : 'installed ·'} ${dev.name} · the app that follows (LightAct: Devices › Audio Input) picks "${dev.name}" as its input — StruKture's own virtual cable, never the speakers`;
  if (n.installing) return 'installing… (macOS asks for an administrator password)';
  if (n.tcDevice?.installed) return 'installed, but Core Audio has not loaded it yet · ↻ RE-SCAN in a few seconds, or restart the Mac';
  if (n.tcDevice?.supported && n.tcDevice.bundled) return `not installed · ${TC_OUT_NAME} is StruKture's own virtual cable: LTC into it reaches an app on this Mac (LightAct) and never the speakers. INSTALL asks for your password once (it goes into /Library/Audio/Plug-Ins/HAL; sound stops for a second while Core Audio reloads)`;
  if (n.tcDevice?.supported) return `this StruKture carries no ${TC_OUT_NAME} — reinstall StruKture from its disk image`;
  return 'a Mac device · on Windows use VB-CABLE renamed "Strukture TC Out"';
}

function nativeLtcLine(C: Settings): string {
  const st = useNativeLtc.getState().status;
  const where = `${st?.device || C.tcOutNative || 'the default output'}${C.tcOutCh && C.tcOutCh !== 'both' ? ` · CH ${C.tcOutCh}` : ''}${nativeLtcHeardWarning(C) ? ` · ⚠ ${nativeLtcHeardWarning(C)}` : ''}`;
  if (!st || st.state === 'off') return `starting · ${where}`;
  if (st.state === 'error') return `⚠ ${st.error || 'the device did not open'} · ${C.tcOutNative || 'the default output'}`;
  if (outputEngineIndex() < 0) return `no clock · SWITCH ON on the TIMECODE panel's SHOW CLOCK tile · ${where}`;
  if (Number(C.tcOutCh) > (st.channels || 2)) return `⚠ ${st.device || C.tcOutNative} has ${st.channels || 2} outputs — LTC on CH ${C.tcOutCh} goes nowhere · pick BOTH or CH 1–${st.channels || 2}`;
  const what = useTransport.getState().playing ? 'GENERATING' : C.tcHold !== false ? 'HOLDING the stopped frame' : 'ready · silent while stopped';
  const lead = C.tcOutLeadMs ? ` · ${C.tcOutLeadMs} ms lead` : '';
  const dev = st.sampleRate > 0 ? ` (${Math.round(st.sampleRate)} Hz, ${Math.round(st.outputLatencyMs)} ms out)` : '';
  return `${what} · StruKture's audio engine · ${C.fps} · ${C.tcOutLevelDb ?? -10} dBFS → ${where}${dev}${lead}`;
}

/** Settings › TIMECODE / AUDIO: what LTC out is doing for the active song. */
export function ltcOutLine(C: Settings): string {
  if (!C.tcOutOn) return 'off';
  if (nativeLtcMode()) return nativeLtcLine(C);
  const ts = timecodeOutputState();
  const dev = useAudioOutput.getState().devices.find((d) => d.id === normalizeSink(C.tcOutDev))?.name || 'System default output';
  const where = `${dev}${C.tcOutCh && C.tcOutCh !== 'both' ? ` · CH ${C.tcOutCh}` : ''}${ltcHeardWarning(C) ? ` · ⚠ ${ltcHeardWarning(C)}` : ''}`;
  if (!useApp.getState().songs.length) return `armed · ${where} · load a song`;
  if (ts.mode === null) return 'FILE: the active song has no timecode side — set its music channel to L or R in the set list (⋯ › L / R), pick a side, or choose AUTO / GENERATE';
  const lead = C.tcOutLeadMs ? ` · ${C.tcOutLeadMs} ms lead` : '';
  if (ts.mode === 'file') {
    const state = !ts.hasTc ? 'the active song\'s timecode side is not loaded yet (the song cache, or the original file decodes once — the LOG says when)' : `the file's ${ts.side?.toUpperCase()} side`;
    return `${state} → ${where}${lead}${ts.holding ? ' · held' : ''}`;
  }
  const how = ts.generator === 'scheduled' ? ' (scheduled — no audio worklet here)' : '';
  const state = ts.generator ? `GENERATING${how}` : ts.holding ? 'HOLDING the stopped frame' : useTransport.getState().playing ? 'starting…' : C.tcHold !== false ? 'ready' : 'ready · silent while stopped';
  const loop = tcLoopbackLine();
  return `${state} · ${C.fps} · ${C.tcOutLevelDb ?? -10} dBFS → ${where}${lead}${ts.error ? ` · ${ts.error}` : ''}${loop ? ` · ${loop}` : ''}`;
}

/** Settings › TIMECODE › DJ PROTOCOLS: close Settings and bring the DECK SYNC panel into view */
export function openDeckSync(): void {
  const app = useApp.getState();
  app.openSettings(false);
  const { w, h } = wsSize();
  app.addPanel('decksync', w, h);
}

/** Settings › UNREAL BRIDGE [0.41.0] → close Settings and open the UNREAL BRIDGE panel. */
export function openUnrealBridge(): void {
  useApp.getState().openSettings(false);
  void import('@/engine/mcpView').then((m) => m.showInApp({ panel: 'unreal' }));
}

/** Settings › BLENDER BRIDGE [0.72.0] → close Settings and open the BLENDER BRIDGE panel. */
export function openBlenderBridge(): void {
  useApp.getState().openSettings(false);
  void import('@/engine/mcpView').then((m) => m.showInApp({ panel: 'blender' }));
}

const isMac = () => /mac/i.test((typeof navigator !== 'undefined' && navigator.platform) || '');

type StatRow = (l: string, v: string, fg?: string) => SettingsRow;

const heardText = (age: number | undefined | null) => (age == null || !Number.isFinite(age) ? '?' : age < 10 ? age.toFixed(1) : String(Math.round(age)));

/** What Settings › UNREAL BRIDGE and Settings › BLENDER BRIDGE say the same way: the networks to pick from, what listens, where it is reached, the beacon. */
function bridgeRowParts(P: BridgeProduct, pf: UnrealBridgePrefs, st: BridgeLinkState['status'], nets: readonly UnrealInterface[], stat: StatRow) {
  const paired = (st?.primary ? 1 : 0) + (st?.watchers.length ?? 0);
  const adapters = [...nets].sort((a, b) => Number(b.suggested) - Number(a.suggested) || Number(a.kind === 'virtual') - Number(b.kind === 'virtual'));
  const known = pf.iface === '' || pf.iface === 'all' || pf.iface === '127.0.0.1' || nets.some((n) => n.address === pf.iface);
  // the network a bridge takes by itself comes first: Blender's is this computer
  const here = { v: '127.0.0.1', name: 'THIS COMPUTER ONLY' };
  const opts = [
    ...(pf.iface === '' ? [{ v: '', name: P.firstNetwork === 'computer' ? '— THIS COMPUTER ONLY once it is on —' : '— pick the show network —' }] : []),
    ...(P.firstNetwork === 'computer' ? [here] : []),
    ...adapters.map((n) => ({ v: n.address, name: `${n.name || 'Adapter'} — ${n.address}${n.kind === 'wifi' ? ' (Wi-Fi)' : n.kind === 'virtual' ? ' (virtual)' : n.linkLocal ? ' (link-local)' : ''}${n.gateway ? ' · has a gateway' : ''}${n.suggested ? ' (suggested)' : ''}` })),
    { v: 'all', name: 'ALL ADAPTERS' },
    ...(P.firstNetwork === 'computer' ? [] : [here]),
    ...(known ? [] : [{ v: pf.iface, name: `${pf.iface} (not up)` }]),
  ];
  const status = st?.running
    ? stat('Status', `LISTENING · ${st.listening.join(' · ')}${pf.beacon ? (st.beacon?.running ? ` · beacon UDP ${st.beacon.port}` : ' · the beacon did not start') : ' · beacon off'} · ${paired} ${P.app} paired`, '#6ee7b7')
    : pf.on ? stat('Status', `NOT LISTENING · ${st?.error || (isNative() ? 'starting…' : 'runs in the desktop app')}${st && UNREAL_RETRY_START_CODES.includes(st.errorCode) ? ' · trying again every 5 s — ↻ REFRESH NETWORKS tries now' : ''}`, '#f36f7c') : stat('Status', 'OFF', '#8a90a0');
  const reach = st?.running ? [...st.addresses.filter((a) => a !== '127.0.0.1').map((a) => `${a}:${st.port}`), `127.0.0.1:${st.port} from this computer`].join(' · ') : '—';
  const beacon = !pf.beacon ? stat('Beacon', 'off')
    : st?.beacon?.running ? stat('Beacon', `sending to ${st.beacon.targets.join(' · ')}${st.beacon.error ? ` · ${st.beacon.error}` : ''}`, st.beacon.error ? '#ffc94d' : '#8a90a0')
    : stat('Beacon', st?.beacon?.error || 'not sending — the bridge is not listening', st?.beacon?.error ? '#ffc94d' : '#8a90a0');
  return { opts, status, reach, beacon };
}

/** Port: refused when the BACKUP pair in use has it (Settings › BACKUP refuses the other way) */
function bridgePortSet(P: BridgeProduct, port: number, apply: (n: number) => void): (v: string) => void {
  return (v) => {
    if (!v.trim() || Number(v) === port) return;
    // BACKUP STRUKTURE [0.43.0]: a pair it is set to beside its default one (that one is in the port table)
    const pair = backupPairInUse();
    if (pair && pair.includes(Number(v))) { log('warn', P.key, `Settings › ${P.bridge} — port ${v.trim()} not taken: the BACKUP uses ${pair[0]} and ${pair[1]}`); return; }
    apply(Number(v));
  };
}

/** Open the folder the installer puts a plugin in: Helpers\<folder>, beside the MCP script. */
/** 📁 REVEAL ADD-ON, here and in the BLENDER BRIDGE panel while no Blender is connected. */
export const revealBlenderAddon = (): void => revealHelper(BLENDER, 'StruKture_Link_Blender.zip', 'REVEAL ADD-ON');

function revealHelper(P: BridgeProduct, file: string, button: string): void {
  const script = useMcp.getState().scriptPath;
  if (!script) { log('warn', P.key, `Settings › ${P.bridge} — the Helpers folder is known once the MCP status has been read: open Settings › MCP once, then ${button}`); return; }
  void invoke('revealPath', [join(dirname(script), P.key, file)]).catch(() => undefined);
}

/**
 * Settings › UNREAL BRIDGE [0.41.0]: the switch, the network, the port, the beacon, routed computers, the bridge token
 * (masked; COPY copies it whole), what listens and who is paired. Every change goes through unrealStore, which refuses
 * a network or port change while TEST LIVE plays and says so in the LOG.
 */
function unrealRows(head: (l: string) => SettingsRow, note: (l: string) => SettingsRow, stat: (l: string, v: string, fg?: string) => SettingsRow): SettingsRow[] {
  const pf = usePrefs.getState().unrealBridge;
  const u = useUnreal.getState();
  const link = useUnrealLink.getState();
  const st = link.status;
  const nets = link.interfaces;
  const native = isNative();
  const paired = (st?.primary ? 1 : 0) + (st?.watchers.length ?? 0);
  const now = Date.now();
  const { opts, status, reach, beacon } = bridgeRowParts(UNREAL, pf, st, nets, stat);
  const p = st?.primary ?? null;
  const age = p?.helloAgoSec;
  const unreal = p
    ? stat('Unreal', `${p.host} · ${p.project} › ${p.level} · Unreal ${p.engine} · StruKture Link ${p.plugin} · heard ${heardText(age)} s ago${st!.watchers.length ? ` · +${st!.watchers.length} watching` : ''}${p.fake ? ' · TEST CLIENT' : ''}`, (age ?? Infinity) > 3 ? '#ffc94d' : '#6ee7b7')
    : stat('Unreal', `none paired yet${st?.lastRefused ? ` · last refused ${st.lastRefused.address}: ${unrealRefusalText(st.lastRefused.code)}` : ''}`, '#8a90a0');
  return [
    head('UNREAL BRIDGE — Unreal Engine follows StruKture over the network'),
    note('StruKture Link, the plugin in Unreal Engine 5, connects to this bridge from this computer or from another one on the show network: it follows the playhead, plays the lanes as StruKture plays them (the moods that are up included), shows what it binds in the UNREAL BRIDGE panel and bakes the lanes into a Level Sequence. Nothing listens until you pick the network and switch it on; Unreal connects to StruKture, never the other way.'),
    { kind: 'toggle', label: 'Unreal bridge', val: pf.on, set: () => { void setUnrealBridgeOn(!pf.on); },
      desc: !native ? 'runs in the desktop app' : pf.on ? `listening on ${unrealWhere(st)} · port ${pf.port} · ${paired} Unreal connected` : pf.iface ? 'off — nothing listens; StruKture Link can still use MCP on this computer' : 'off — switching it on takes the suggested show network, else THIS COMPUTER ONLY; pick another under Network' },
    { kind: 'select', label: 'Network', opts, val: pf.iface, set: (v) => { void setUnrealBridgeNet({ iface: v, ifaceName: nets.find((n) => n.address === v)?.name ?? '' }); },
      desc: 'the network the other computer reaches StruKture on — pick the show network\'s adapter (a wired one with no gateway is suggested). ALL ADAPTERS also listens on Wi-Fi and VPNs; THIS COMPUTER ONLY serves an Unreal on this computer. Changing it restarts the bridge; a paired Unreal reconnects by itself' },
    { kind: 'text', label: 'Port', w: '90px', val: String(pf.port), commit: 'blur', set: bridgePortSet(UNREAL, pf.port, (n) => { void setUnrealBridgeNet({ port: n }); }),
      desc: `TCP, ${UNREAL_BRIDGE_DEFAULT_PORT} unless another program has it — type the same port in StruKture Link (restarts the bridge)` },
    { kind: 'toggle', label: 'Beacon', val: pf.beacon, set: () => { void setUnrealBridgeNet({ beacon: !pf.beacon }); },
      desc: `says “StruKture is here” on UDP ${UNREAL_BEACON_PORT} — once a second, every 10 s while an Unreal drives the panel; computer name, project, version and port, never the token — so StruKture Link lists this computer. ALL ADAPTERS sends it only on wired adapters with no gateway; off: type the address in StruKture Link` },
    { kind: 'toggle', label: 'Allow routed computers', val: pf.allowRouted, set: () => { void setUnrealBridgeNet({ allowRouted: !pf.allowRouted }); },
      desc: 'accept an Unreal that is not on the chosen network\'s own subnet (one reached through a router or a VPN) — off, StruKture refuses it, and switching it off closes one already paired that way' },
    { kind: 'code', label: 'Bridge token', text: st?.token ? (now < u.tokenShownUntil ? st.token : maskUnrealToken(st.token)) : '(made when the bridge first starts)',
      copyText: st?.token || undefined, onCopy: () => { void clearUnrealLockouts(); },
      desc: 'StruKture Link asks for it once and keeps it; it stays the same across launches until you make or set another. COPY copies it without showing it' },
    { kind: 'action', label: '👁 SHOW TOKEN', act: showUnrealToken,
      help: 'Show the whole bridge token for 10 seconds, to type it into StruKture Link by hand. Keep it off screen shares and front-of-house monitors.' },
    { kind: 'action', label: now < u.tokenConfirmUntil ? '↻ NEW TOKEN — CLICK AGAIN TO CONFIRM' : '↻ NEW TOKEN', act: () => { void askNewUnrealToken(); },
      help: 'Make a new bridge token: every Unreal paired now is disconnected and pairs again only with the new one — do it after a guest computer was on the show network. Click twice — the second click within 4 s confirms.' },
    { kind: 'text', label: 'Set token', w: '260px', val: '', commit: 'blur', set: (v) => { if (v.trim()) void setUnrealTokenText(v); },
      desc: 'type the token StruKture Link already holds (after reinstalling StruKture) — every Unreal is disconnected and pairs again with it' },
    status,
    unreal,
    stat('Reach it at', reach),
    beacon,
    { kind: 'action', label: '→ UNREAL BRIDGE', act: openUnrealBridge,
      help: 'Close Settings and open the UNREAL BRIDGE panel: the connection, TEST LIVE, the bindings Unreal reports, CREATE LANES and BAKE.' },
    ...(native ? [
      { kind: 'action', label: '📁 REVEAL TEST KIT', act: () => revealHelper(UNREAL, 'unreal_bridge_fake.py', 'REVEAL TEST KIT'),
        help: 'Open Helpers\\unreal: StruKtureLink is the StruKture Link plugin — with Unreal closed, copy that folder into your Unreal project\'s Plugins folder (INSTALL.md beside it, and the USER GUIDE, say how); unreal_bridge_fake.py checks the network, the token and the protocol from the Unreal computer before the real plugin; UNREAL_BRIDGE_PROTOCOL.md is what StruKture Link needs.' } as SettingsRow,
      { kind: 'action', label: '↻ REFRESH NETWORKS', act: () => { void refreshUnrealNetworks().catch(() => undefined); },
        help: 'List this computer\'s network adapters again (after plugging in a cable or joining a network). With the bridge on but not listening, it also tries to start it now instead of at the next 5-second try.' } as SettingsRow,
    ] : []),
    isMac()
      ? note('macOS: the Mac version of the UNREAL BRIDGE is on hold — the Windows one is the tested one for now.')
      : note('Windows: an install for all users already lets StruKture through the firewall. Otherwise the first time the bridge listens Windows Defender Firewall asks whether StruKture may communicate — tick Private, and Public too when the show network shows as Public (a switch with no internet often does), then Allow access. Refused by mistake? Windows Security › Firewall & network protection › Allow an app through firewall › StruKture. On the Unreal computer allow Unreal Editor the same way, or its list of StruKture computers stays empty (typing the address still works).'),
    note('The show network carries the bridge\'s traffic in clear text, as it does OSC and Art-Net. The token itself never travels — the plugin proves it holds it — but anyone on the network can read the lanes and the playhead going by. Keep the show network to the show, and make a NEW TOKEN after a guest computer was on it.'),
  ];
}

/**
 * Settings › BLENDER BRIDGE [0.72.0]: the same switch, network, port and token for Blender, whose add-on needs none of
 * them on this computer: there the panel's SWITCH ON is all there is to it.
 */
function blenderRows(head: (l: string) => SettingsRow, note: (l: string) => SettingsRow, stat: StatRow): SettingsRow[] {
  const pf = usePrefs.getState().blenderBridge;
  const b = useBlender.getState();
  const { status: st, interfaces: nets } = useBlenderLink.getState();
  const native = isNative();
  const now = Date.now();
  const { opts, status, reach, beacon } = bridgeRowParts(BLENDER, pf, st, nets, stat);
  const p = st?.primary ?? null;
  const age = p?.helloAgoSec;
  const paired = (p ? 1 : 0) + (st?.watchers.length ?? 0);
  const elsewhere = !!pf.iface && pf.iface !== '127.0.0.1';
  return [
    head('BLENDER BRIDGE — Blender follows StruKture'),
    note('StruKture Link, the add-on in Blender, connects to this bridge: the scene follows the playhead and the lanes, right-clicking a value there makes a lane for it, and BAKE writes the lanes as Blender keyframes. A Blender on this computer connects by itself once the bridge is on. A Blender on another computer needs its network picked here and the token pasted there once.'),
    { kind: 'toggle', label: 'Blender bridge', val: pf.on, set: () => { void setBlenderBridgeOn(!pf.on); },
      desc: !native ? 'runs in the desktop app' : pf.on ? `on · ${paired} Blender connected` : elsewhere ? 'off — nothing listens' : 'off — switched on, it serves the Blender on this computer; pick another network below for one elsewhere' },
    { kind: 'action', label: '📁 REVEAL ADD-ON', act: revealBlenderAddon,
      help: 'Open Helpers\\blender with StruKture_Link_Blender.zip, the add-on. Install it once in Blender 5.2 or newer: Edit › Preferences › Get Extensions › the arrow at the top right › Install from Disk…, then pick the zip. Its StruKture tab is in the 3D view\'s sidebar (press N).' },
    { kind: 'action', label: '→ BLENDER BRIDGE', act: openBlenderBridge,
      help: 'Close Settings and open the BLENDER BRIDGE panel: the open file, TEST LIVE, what each lane drives, NEW LANES and BAKE.' },
    status,
    p ? stat('Blender', `${p.host} · ${p.project || 'not saved yet'} › ${p.level} · Blender ${p.engine} · StruKture Link ${p.plugin} · heard ${heardText(age)} s ago${st!.watchers.length ? ` · +${st!.watchers.length} watching` : ''}${p.fake ? ' · TEST CLIENT' : ''}`, (age ?? Infinity) > 3 ? '#ffc94d' : '#6ee7b7')
      : stat('Blender', `none connected yet${st?.lastRefused ? ` · last refused ${st.lastRefused.address}: ${unrealRefusalText(st.lastRefused.code, BLENDER)}` : ''}`, '#8a90a0'),
    head('A BLENDER ON ANOTHER COMPUTER'),
    { kind: 'select', label: 'Network', opts, val: pf.iface, set: (v) => { void setBlenderBridgeNet({ iface: v, ifaceName: nets.find((n) => n.address === v)?.name ?? '' }); },
      desc: 'the network that computer reaches StruKture on. THIS COMPUTER ONLY opens nothing on any network; ALL ADAPTERS also listens on Wi-Fi and VPNs. Changing it restarts the bridge, and a connected Blender comes back by itself' },
    { kind: 'code', label: 'Bridge token', text: st?.token ? (now < b.tokenShownUntil ? st.token : maskUnrealToken(st.token)) : '(made when the bridge first starts)',
      copyText: st?.token || undefined, onCopy: () => { void clearBlenderLockouts(); },
      desc: 'paste it in the other Blender: the 3D view\'s sidebar › StruKture › Connection. It stays the same until you make another. COPY copies it without showing it' },
    { kind: 'action', label: '👁 SHOW TOKEN', act: showBlenderToken,
      help: 'Show the whole Blender token for 10 seconds, to type it in by hand on the other computer. Keep it off screen shares and front-of-house monitors.' },
    { kind: 'action', label: now < b.tokenConfirmUntil ? '↻ NEW TOKEN — CLICK AGAIN TO CONFIRM' : '↻ NEW TOKEN', act: () => { void askNewBlenderToken(); },
      help: 'Make a new Blender token: every Blender on another computer is disconnected and needs the new one; the one on this computer finds it by itself. Click twice — the second click within 4 s confirms.' },
    { kind: 'text', label: 'Set token', w: '260px', val: '', commit: 'blur', set: (v) => { if (v.trim()) void setBlenderTokenText(v); },
      desc: 'type the token the other Blender already holds, after StruKture was installed again or moved to a new computer' },
    { kind: 'text', label: 'Port', w: '90px', val: String(pf.port), commit: 'blur', set: bridgePortSet(BLENDER, pf.port, (n) => { void setBlenderBridgeNet({ port: n }); }),
      desc: `TCP, ${BLENDER.port} unless another program has it (restarts the bridge). A Blender on this computer finds the port by itself; type it in on another one` },
    { kind: 'toggle', label: 'Beacon', val: pf.beacon, set: () => { void setBlenderBridgeNet({ beacon: !pf.beacon }); },
      desc: `says “StruKture is here” on UDP ${BLENDER.beaconPort} on the network above (computer name, project, version and port, never the token), so a Blender that has the token finds this computer without its address` },
    { kind: 'toggle', label: 'Allow routed computers', val: pf.allowRouted, set: () => { void setBlenderBridgeNet({ allowRouted: !pf.allowRouted }); },
      desc: 'accept a Blender that is not on the chosen network\'s own subnet, such as one reached through a VPN. Off, StruKture refuses it' },
    stat('Reach it at', reach),
    beacon,
    ...(native ? [
      { kind: 'action', label: '↻ REFRESH NETWORKS', act: () => { void refreshBlenderNetworks().catch(() => undefined); },
        help: 'List this computer\'s network adapters again, after plugging in a cable or joining a network. When the bridge is on but not listening, it also tries to start it now.' } as SettingsRow,
    ] : []),
    note('For a Blender on another computer Windows may ask once whether StruKture may communicate on that network: allow it. The lanes and the playhead travel in clear text there, as OSC and Art-Net do; the token itself never does.'),
  ];
}

/**
 * THIS COMPUTER rows of the tabs a STANDBY locks, by label [0.43.0] — beside the rows bound to a machine key: this
 * computer's devices and folders, settings kept on this device (NETWORK VIEWER, training, the lyrics model, the home) and
 * the buttons that only open another place. AUDIO and MIDI are this computer's whole.
 */
const MACHINE_ROW_LABELS: Partial<Record<SettingsTab, ReadonlySet<string>>> = {
  osc: new Set(['Network viewer', 'Port', '⌕ DETECT NETWORKS']),
  tc: new Set(['? STEP-BY-STEP SETUP', 'LTC device', 'LTC channel', 'File timecode side', 'MTC output', '↻ RE-SCAN AUDIO OUTPUTS', '→ DECK SYNC']),
  models: new Set(['✕ CANCEL', '↻ RE-CHECK ENGINE',
    '✓ CHECK ENGINE', '⬇ REINSTALL STEM ENGINE', '⬇ INSTALL STEM ENGINE', '⬇ REINSTALL DEFORMER', '⬇ INSTALL DEFORMER', 'Stems made by', 'Engine folder', 'Lyrics model', 'StruKture home', '📁 REVEAL HOME FOLDER',
    'Songs kept decoded', '📁 REVEAL PROJECT FOLDER', '📁 REVEAL SONG LIBRARY']),
};
const WHOLE_MACHINE_TABS: ReadonlySet<SettingsTab> = new Set<SettingsTab>(['audio', 'midi']);

function machineRow(tab: SettingsTab, r: SettingsRow): boolean {
  if (WHOLE_MACHINE_TABS.has(tab)) return true;
  const label = 'label' in r ? r.label : '';
  // the LTC device of a Mac, the virtual cable, the install: their buttons name the device
  return !!MACHINE_ROW_LABELS[tab]?.has(label) || (tab === 'tc' && (label.startsWith('→ SEND LTC TO ') || label.startsWith('⤓ INSTALL ')));
}

/**
 * The parts of Settings › TIMECODE the TIMECODE panel opens under its tiles [0.59.0], each named by the head it starts
 * at: one set of rows, shown in both places. A head renamed here without this map makes its tile's drawer empty —
 * engine/timecodeTiles.test.ts holds every part to its controls.
 */
export type TcSection = 'clock' | 'ltc' | 'mtc' | 'artnet' | 'follow' | 'mtcIn' | 'artnetIn' | 'ltcIn';
const TC_SECTION_HEAD: Record<TcSection, string> = {
  clock: 'TIMECODE OUT —', ltc: 'LTC OUT —', mtc: 'MTC OUT —', artnet: 'ART-NET TIMECODE OUT',
  follow: 'TIMECODE IN —', mtcIn: 'MIDI TIMECODE (MTC) IN', artnetIn: 'ART-NET TIMECODE IN', ltcIn: 'LTC (AUDIO IN)',
};

/** The rows of one part of Settings › TIMECODE (from its head to the next), without the head; `notes` keeps the long notes. */
export function tcSettingsSection(rows: SettingsRow[], id: TcSection, notes = false): SettingsRow[] {
  const at = rows.findIndex((r) => r.kind === 'head' && r.label.startsWith(TC_SECTION_HEAD[id]));
  if (at < 0) return [];
  const end = rows.findIndex((r, i) => i > at && r.kind === 'head');
  return rows.slice(at + 1, end < 0 ? rows.length : end).filter((r) => notes || r.kind !== 'note');
}

/**
 * The PulseNet row in a build with no bundled model (the public builds, 0.62.0): BUNDLED shows disabled, and the line says
 * why — a project saved with it keeps the choice and runs OFF (pulseNetStartOptions), and SHOW CHECK says so.
 */
function pulseModelRow(row: SettingsRow): SettingsRow {
  if (row.kind !== 'select' || useAppInfo.getState().bundledPulseNet !== false) return row;
  const why = 'No bundled model in this build — choose FILE.';
  return {
    ...row,
    desc: row.val === 'BUNDLED' ? `this project asks for the bundled model, so PulseNet runs OFF. ${why}` : `${row.desc ?? ''} — ${why}`,
    opts: row.opts.map((o) => (o.v === 'BUNDLED' ? { ...o, disabled: true } : o)),
  };
}

/** CUE OUT's MIDI notes [0.64.0]: where they go now, or why nowhere — notes only ever go to the port chosen by name (noteOut.ts). */
function cueMidiPortRow(C: Settings): SettingsRow {
  const m = useMidi.getState();
  const [val, fg] = !C.cueMidiOn ? ['off', '#8a90a0']
    : !C.midiOut || C.midiOut === 'None' ? ['⚠ nothing is sent — Settings › MIDI › Output device is None', '#fbbf24']
      : m.outputs.includes(C.midiOut) ? [`${C.midiOut} · channel ${cueMidiCh(C.cueMidiCh)}`, '#6ee7b7']
        : [`⚠ nothing is sent — ${C.midiOut} is not connected`, '#fbbf24'];
  return { kind: 'status', label: 'Cue MIDI port', val, fg, help: 'The port the cue notes play on: Settings › MIDI › Output device, by its name — never the first port when none is chosen. A STANDBY computer (BACKUP) holds them.' };
}

export function settingsRows(tab: SettingsTab, store: SettingsStore): SettingsRow[] {
  return tabRows(tab, store).map((r) => (r.kind !== 'head' && r.kind !== 'note' && r.kind !== 'status' && !('machine' in r && r.machine) && machineRow(tab, r) ? { ...r, machine: true } : r) as SettingsRow);
}

function tabRows(tab: SettingsTab, store: SettingsStore): SettingsRow[] {
  const C = store.set;
  const opts = (arr: readonly string[]) => arr.map((v) => ({ v, name: v }));
  // BACKUP [0.43.0]: a row bound to a machine key is THIS COMPUTER's (a STANDBY keeps it editable)
  const own = (key: keyof Settings): { machine?: true } => (MACHINE_ROW_KEYS.has(key) ? { machine: true } : {});
  const sel = (label: string, desc: string, key: keyof Settings, list: readonly string[], badge?: string): SettingsRow =>
    ({ kind: 'select', label, desc, badge, val: String(C[key]), opts: opts(list), set: (v) => store.update(key, v as never, label), ...own(key) });
  const tog = (label: string, desc: string, key: keyof Settings, badge?: string): SettingsRow =>
    ({ kind: 'toggle', label, desc, badge, val: !!C[key], set: () => store.update(key, !C[key] as never, label), ...own(key) });
  const sld = (label: string, desc: string, key: keyof Settings, min: number, max: number, step: number, f: (v: number) => string): SettingsRow =>
    ({ kind: 'slider', label, desc, min, max, step, val: Number(C[key]), valText: f(Number(C[key])), set: (v) => store.update(key, v as never), ...own(key) });
  const txt = (label: string, desc: string, key: keyof Settings, w = '110px'): SettingsRow =>
    ({ kind: 'text', label, desc, val: String(C[key]), w, set: (v) => store.update(key, v as never, label), ...own(key) });
  const head = (label: string): SettingsRow => ({ kind: 'head', label });
  const note = (label: string): SettingsRow => ({ kind: 'note', label });
  const stat = (label: string, val: string, fg = '#8a90a0'): SettingsRow => ({ kind: 'status', label, val, fg });
  const path = (label: string, desc: string, key: keyof Settings, actName: string, kind: 'file' | 'folder', filter = '*'): SettingsRow =>
    ({ kind: 'path', label, desc, val: String(C[key]), actName, act: () => { void pickPath(kind, label, String(C[key]), filter).then((p) => { if (p) store.update(key, p as never, label); }); }, ...own(key) });
  const rt = useRealtime.getState();
  const snap = rt.snapshot;
  const se = useStemEngine.getState();
  const dev = useDevices.getState();
  const mtc = (list: { name: string }[], cur: string) => ['None', ...new Set([...list.map((d) => d.name), ...(cur && cur !== 'None' ? [cur] : [])])];

  switch (tab) {
    case 'look':
      return [
        head('ABOUT'),
        stat('StruKture', versionLine(), '#7dd8ff'),
        { kind: 'action', label: 'ⓘ ABOUT STRUKTURE…', help: 'View the app version and build, release notes and user guide.', act: () => openAbout() },
        head('DISPLAY'),
        { kind: 'seg', label: 'Skin', desc: `${SKINS.find((k) => k.id === skinNow())?.title ?? ''} · the whole app, panels and canvases · per device`,
          opts: SKINS.map((k) => ({ v: k.id, name: k.label })), val: skinNow(), set: (v) => setSkin(v as Skin) },
        { kind: 'select', label: 'UI scale', desc: 'Fits the workspace to small laptops or dense screens · Ctrl + / Ctrl − / Ctrl 0 · per device',
          opts: UI_SCALES.map((p) => ({ v: String(p), name: `${p}%` })).concat(UI_SCALES.includes(useUiScale.getState().pct as typeof UI_SCALES[number]) ? [] : [{ v: String(useUiScale.getState().pct), name: `${useUiScale.getState().pct}%` }]),
          val: String(useUiScale.getState().pct), set: (v) => setUiScale(Number(v)) },
        head('WAVEFORM'),
        sel('Waveform colour scheme', 'Colours every waveform the same way — lows, mids and highs in the scheme\'s three colours: WAVEFORM, the timeline, the overview, KEYFRAMES, CUE LANES, STEMS, SHOTZ, DECK VIEWER and the BPM editor. SECTIONS paints each section in its own colour', 'scheme', waveSchemeNames()),
        note('The scheme colours every waveform (DECK VIEWER keeps Rekordbox Classic under SECTIONS). Accent, lane and department colours are the same on every rig and in every skin — LIGHT only darkens the pale ones on screen so they read on white; what a route or an export sends never changes.'),
      ];
    case 'audio':
      return [
        head('CAPTURE'),
        { kind: 'seg', label: 'Capture source', desc: 'Legacy inputs are explicit choices — never silent fallbacks',
          opts: [{ v: 'system', name: 'SYSTEM OUTPUT' }, { v: 'hardware', name: 'HARDWARE INPUT' }, { v: 'default', name: 'DEFAULT INPUT' }],
          val: C.capture, set: (v) => { store.update('capture', v as Settings['capture'], 'Capture source'); setRtSource(v === 'system' ? 'system_loopback' : v === 'hardware' ? 'hardware_input' : 'default_input'); } },
        { kind: 'select', label: 'Input device', desc: 'Core Audio process tap on macOS 14.2+ · WASAPI loopback on Windows',
          opts: [...['System audio output (Core Audio tap)', 'System audio output (WASAPI loopback)', 'Hardware input'].map((v) => ({ v, name: v })), ...rt.devices.map((d) => ({ v: d.v, name: d.nativeSystemAudio ? `${d.name} (native tap)` : `${d.name} · ${d.type}` }))],
          val: rt.devices.some((d) => d.v === C.inDev) ? C.inDev : C.inDev,
          set: (v) => { store.update('inDev', v, 'Input device'); if (v.startsWith('dev:')) setRtSource(v); } },
        sel('Input channels', '', 'inCh', ['1', '2', '4', '8']),
        stat('Capture backend', snap ? `${snap.captureBackend || 'native'} · ${snap.active ? 'running' : snap.status || 'stopped'}${snap.error ? ' · ' + snap.error : ''}` : isNative() ? 'not started · arm capture in the REALTIME panel' : 'browser · lanes follow the loaded song', snap?.active ? '#6ee7b7' : '#8a90a0'),
        head('PLAYBACK'),
        { kind: 'select', label: 'Output device',
          desc: useAudioOutput.getState().error ? `⚠ ${useAudioOutput.getState().error}` : musicIntoCable(C) ? `⚠ ${musicIntoCable(C)}` : normalizeSink(C.outDev) === 'default' ? `the system default output (Windows › Sound)${useAudioOutput.getState().defaultName ? `, now ${useAudioOutput.getState().defaultName}` : ''}; pick an interface output here` : 'playback goes to this device',
          opts: [...useAudioOutput.getState().devices.map((d) => ({ v: d.id, name: d.name })), ...(normalizeSink(C.outDev) !== 'default' && !useAudioOutput.getState().devices.some((d) => d.id === normalizeSink(C.outDev)) ? [{ v: normalizeSink(C.outDev), name: 'saved device (not found now)' }] : [])],
          val: normalizeSink(C.outDev), set: (v) => store.update('outDev', v, 'Output device') },
        { kind: 'action', label: '↻ REFRESH DEVICES', help: 'Read the available audio devices again after connecting or disconnecting hardware.', act: () => { void refreshOutputDevices(); } },
        { kind: 'seg', label: 'Output channels', desc: OUTPUT_MODES.find((m) => m.v === (C.outCh || 'music'))?.desc || '',
          opts: OUTPUT_MODES.map((m) => ({ v: m.v, name: m.name })), val: C.outCh || 'music', set: (v) => store.update('outCh', v as OutputMode, 'Output channels') },
        head('TIMECODE OUTPUT'),
        stat('LTC out', ltcOutLine(C)),
        { kind: 'action', label: '→ SETTINGS › TIMECODE · TIMECODE OUT', help: 'LTC out (generated from the show clock or the file\'s own timecode side), MTC out and Art-Net timecode out, with their devices, rate, level and lead, live in Settings › TIMECODE since 0.38.0.', act: () => useApp.getState().setSettingsTab('tc') },
      ];
    case 'osc': {
      const rows: SettingsRow[] = [head('DESTINATIONS')];
      C.dests.forEach((dest, index) => rows.push({ kind: 'dest', index, dest }));
      rows.push(
        { kind: 'action', label: '+ ADD DESTINATION', help: 'Add an OSC destination with its own name, host and port.', act: () => store.addDest() },
        head('SENDING'),
        sld('Send interval', 'Default 66 ms ≈ 15 Hz', 'oscMs', 16, 500, 1, (v) => `${v} ms`),
        tog('Publish all realtime lanes', 'Off: only ROUTING routes go out. On: also stream the eleven /strukture/realtime/* lanes to the first destination', 'natOsc'),
        head('CUE OUT — a cue sends when it is called'),
        tog('Cue out', 'The moment CUE CALLER calls a cue GO — the playhead ran into it while the song plays — one OSC message goes to every destination above that is switched on: the cue\'s number in the song (int), then its name (string). A seek past a cue sends nothing, and neither does a skipped cue', 'cueOutOn'),
        txt('Cue address', '{dept} = the cue\'s type (lighting, pyro, a type of your own as x-co2 …), {n} = its number in the song. /strukture/cue/{dept} sends a lighting cue on /strukture/cue/lighting', 'cueOutAddr', '220px'),
        // MIDI [0.64.0]: one note a cue type, for a lighting desk with one sequence a type (TO GRANDMA3)
        tog('Cue MIDI notes', 'The same GO plays one short MIDI note, a note for each cue type — so a lighting desk fires the next cue of that type\'s sequence. A switch of its own: the OSC message above can be on or off. A seek past a cue plays nothing, and neither does a skipped cue', 'cueMidiOn'),
        cueMidiPortRow(C),
        { kind: 'select', label: 'Cue MIDI channel', desc: 'the MIDI channel every cue note plays on — the one the desk listens to', val: String(cueMidiCh(C.cueMidiCh)), opts: opts(Array.from({ length: 16 }, (_, i) => String(i + 1))),
          set: (v) => store.update('cueMidiCh', cueMidiCh(Number(v)), 'Cue MIDI channel') },
        { kind: 'text', label: 'First cue note', desc: '0–127: the note VIDEO plays. LIGHTING plays the next one up, and so on through the list below — a type past 127 plays nothing', val: String(cueMidiNote(C.cueMidiNote)), w: '70px', commit: 'blur',
          set: (v) => { const n = Number(v); if (v.trim() && Number.isInteger(n) && n >= 0 && n <= 127) store.update('cueMidiNote', n, 'First cue note'); } },
        { kind: 'code', label: 'Cue type → note', desc: 'what to set the desk up with (60 = C3). The show\'s own types come after CAMERA in the order they were made: removing one moves those after it down a note', text: cueMidiMapText(C) },
        note('Route addresses default to /strukture/<destination>/<source> (e.g. /strukture/TD/an_bass) and follow source or destination changes until you type your own. OSC routes are project-scoped; a route pinned to a song (the SONG chip in ROUTING) sends only while that song is active.'),
        head('MIRROR TO A VIEWER'),
        tog('Mirror every outgoing message', 'a copy of everything this machine sends — routes, transport commands, realtime lanes — also goes to the address below, whatever its real destination. Point it at another StruKture\'s INCOMING (OSC COMMANDS › INCOMING, port 9010) to read and copy the addresses there while LightAct, Resolume … keep receiving on their own ports', 'mirrorOn'),
        txt('Mirror host', 'the machine that views (its StruKture runs INCOMING)', 'mirrorHost', '130px'),
        txt('Mirror port', 'that INCOMING port (9010 unless you changed it)', 'mirrorPort', '70px'),
        head('ART-NET DMX OUT'),
        note('ROUTING rows of kind DMX go out as Art-Net while the song plays: "Art-Net U1 · Ch 1" is universe 1, channel 1, the 0–1 value as 0–255. Universes count from 1 like a lighting console: U1 is Art-Net net 0 · subnet 0 · universe 0 (what TouchDesigner\'s DMX In CHOP receives at its defaults), U2 is universe 1, and so on. Every universe below goes out whole — 512 channels, the unrouted ones at 0 — at the send interval, at most 40 frames a second; with no DMX route nothing is sent.'),
        { kind: 'text', label: 'Universes', desc: `how many universes go out: ${artnetRangeText(artnetUniverseCount(C))} — each DMX row in ROUTING picks one of them; a route on a higher universe is not sent · 1–${ARTNET_MAX_UNIVERSES}`, val: String(artnetUniverseCount(C)), w: '70px',
          set: (v) => { const n = Number(v); if (Number.isInteger(n) && n >= 1 && n <= ARTNET_MAX_UNIVERSES) store.update('dmxUniverses', n, 'Art-Net universes'); } },
        txt('Art-Net host', '255.255.255.255 reaches every Art-Net node on this machine\'s network and this machine itself (TouchDesigner here); a node\'s own IP sends to it alone; 2.255.255.255 or 10.255.255.255 on a 2.x / 10.x Art-Net network', 'dmxHost', '130px'),
        txt('Art-Net port', '6454 — the Art-Net port; change it only for a receiver that listens elsewhere', 'dmxPort', '70px'),
        stat('Art-Net DMX', artnetStatusLine(C).text, artnetStatusLine(C).fg),
      );
      {
        // NETWORK VIEWER [0.17.35]: a page other machines open to read (and copy) what StruKture sends
        const ov = useOscViewer.getState();
        const pf = usePrefs.getState();
        const native = isNative();
        rows.push(
          head('NETWORK VIEWER'),
          note('A page any device on the network opens in a browser to see what StruKture sends: every active route with its live value and destination, the last transport command per app, the realtime lanes — with COPY on each line, so the TouchDesigner / Notch / Resolume operator pastes the exact address into their patch.'),
          { kind: 'toggle', label: 'Network viewer', desc: !native ? 'runs in the desktop app' : ov.running ? `serving on port ${ov.port} · ${ov.hits} page hit${ov.hits === 1 ? '' : 's'} · starts with the app while on` : ov.error ? `⚠ ${ov.error}` : `off · port ${pf.oscViewerPort} · starts with the app while on`, val: pf.oscViewerOn, set: () => { void setOscViewerOn(!pf.oscViewerOn); } },
          { kind: 'text', label: 'Port', desc: 'the page\'s port on every network interface of this machine (restarts the viewer; the next free port is taken when this one is busy)', val: String(pf.oscViewerPort), w: '90px', set: (v) => { const n = Number(v); if (Number.isFinite(n) && n >= 1024 && n <= 65535) void setOscViewerPort(n); } },
          ...(ov.running && ov.urls.length ? [{ kind: 'code', label: 'Open from another device', desc: 'one URL per network interface — share the one on the show network', text: ov.urls.join('\n') } as SettingsRow] : []),
          { kind: 'action', label: '⌕ DETECT NETWORKS', help: 'Find network addresses on this computer to help choose the interface for OSC output.', act: () => { void detectNetworks().then((list) => log('info', 'osc', `${list.length} network address${list.length === 1 ? '' : 'es'} on this machine — Settings › OSC & NETWORK lists them`)); } },
          ...(ov.networks.length ? [{ kind: 'code', label: 'Networks on this device', desc: 'every adapter and address, the ones worth sharing first — give other devices the address on your show network (the switch LightAct / Resolume sit on). Virtual adapters (Tailscale, Hyper-V, WSL, VPN) are listed but other devices on the LAN cannot reach them; link-local 169.254.x means that adapter has no network', text: networkLines(ov.networks, ov.running ? ov.port : pf.oscViewerPort).join('\n') } as SettingsRow] : []),
          note('Windows Firewall: the installer adds an inbound rule for StruKture when it installs for all users; otherwise allow StruKture on private networks when Windows asks (or Windows Security › Firewall › Allow an app).'),
        );
      }
      return rows;
    }
    case 'transport': {
      const rows: SettingsRow[] = [
        head('APPS THAT FOLLOW STRUKTURE'),
        note('Switch an app on and its transport mirrors StruKture: play, pause and stop go out the moment you press them, a seek follows every scrub, the tempo and song name are sent on play and on song change. A FILLER sends no play: when one starts, the song\'s pause or stop goes out first — an app an address is typed for in that filler gets only a stop aimed at the song\'s own target (LightAct always its timeline\'s pause or stop) — then each app\'s FILLER CUE (▾ ADDRESSES), and while it runs the tempo follows its live beat. Presets fill in the addresses; every field stays editable.'),
      ];
      for (const app of C.transportApps || []) rows.push({ kind: 'tapp', app });
      rows.push(
        { kind: 'action', label: '+ ADD APP', help: 'Add an application to control with transport OSC messages.', act: () => store.addTransportApp() },
        head('TEST'),
        { kind: 'action', label: '▶ SEND PLAY TO ENABLED APPS', help: 'Send song information and a play command to the enabled external transport applications.', act: () => { void import('@/engine/transportOut').then((m) => m.sendTestPlay()); } },
        { kind: 'action', label: '■ SEND STOP TO ENABLED APPS', help: 'Send a stop command to the enabled external transport applications.', act: () => { void import('@/engine/transportOut').then((m) => m.sendTestStop()); } },
        note('Generic schema for your own patches: /strukture/transport/play · pause · stop (int 1), /strukture/transport/seek and /time (seconds, float), /strukture/transport/bpm (float), /strukture/transport/song (string). "Stream position" sends /time at the OSC send interval while playing.'),
      );
      return rows;
    }
    case 'tc': {
      const out = useTimecode.getState().out;
      const lat = timecodeOutputState().latency;
      const frameMs = Math.round(1000 / tcFps(C.fps).fps);
      const nets = dev.nets.filter((n) => !n.loopback);
      const sendTo: { v: string; name: string }[] = [
        { v: '127.0.0.1', name: 'This computer · 127.0.0.1 (LightAct NIC: localhost)' },
        ...nets.map((n) => ({ v: n.ip, name: `This computer on ${n.name} · ${n.ip}` })),
        ...nets.filter((n) => n.broadcast && n.broadcast !== n.ip).map((n) => ({ v: n.broadcast, name: `Everyone on ${n.name} · ${n.broadcast}` })),
        { v: '255.255.255.255', name: 'Everyone · 255.255.255.255' },
        { v: '2.255.255.255', name: 'Art-Net 2.x network · 2.255.255.255' },
      ];
      if (C.anHost && !sendTo.some((o) => o.v === C.anHost)) sendTo.push({ v: C.anHost, name: `${C.anHost} (typed below)` });
      const outLine = (on: boolean, s: TcOutStat | null | undefined, off: string, where: string) => {
        if (!on) return off;
        if (outputEngineIndex() < 0) return 'no clock · SWITCH ON on the TIMECODE panel\'s SHOW CLOCK tile';
        if (!s) return `armed · ${where}`;
        if (s.state === 'error' || s.lastError) return `⚠ ${s.lastError || s.state} · ${where}`;
        return `${s.state === 'online' ? 'SENDING' : s.state.toUpperCase()} · ${where} · ${s.sentCount} messages`;
      };
      return [
        head('TIMECODE OUT — StruKture is the clock (LightAct, consoles, media servers)'),
        { kind: 'action', label: '? STEP-BY-STEP SETUP', help: 'Open the USER GUIDE at the timecode setup checklist: which output to use, Art-Net, MTC (loopMIDI on Windows), LTC (VB-CABLE on Windows, StruKture TC Out on a Mac), LightAct\'s side of each, how to check it works and what to do when it does not.', act: () => openTcSetupGuide() },
        note('Every timecode StruKture sends runs with the transport: the song position plus the song\'s TC offset (set list ⋯ › Set TC offset), at the frame rate below, lined up with the music as you hear it. Set the app that follows to the same rate. LightAct: a timeline group\'s Source picks the input, its timelines sync to it (USER GUIDE › Timecode › LightAct). Keep OSC play / pause away from a timeline that chases timecode — Settings › TRANSPORT › TC CHASE.'),
        sel('Frame rate', 'Every timecode StruKture sends (LTC, MTC, Art-Net) and reads its song TC offsets at; the transport readout too. The Generator engines run at it', 'fps', FPS_OPTIONS),
        { kind: 'seg', label: 'When the transport stops', desc: C.tcHold !== false ? 'HOLD: every output keeps sending the frame the playhead stands on — a follower holds that frame and follows a paused scrub' : 'SILENT: the outputs go quiet (one locate on a seek) — the follower does what it does when timecode stops (LightAct: its On no TC, after a 2 s grace)',
          opts: [{ v: 'hold', name: 'HOLD' }, { v: 'silent', name: 'SILENT' }], val: C.tcHold !== false ? 'hold' : 'silent', set: (v) => store.update('tcHold', v === 'hold', 'When the transport stops: HOLD') },
        sld('Timecode lead', 'Every output starts this much earlier than the music as heard — to cover the follower\'s decode and render time. Compare its reading with the SMPTE readout', 'tcOutLeadMs', 0, 250, 1, (v) => `${v} ms`),
        stat('Sending now', out && (out.mtc || out.artnet || C.tcOutOn) ? `${out.timecode || '—'} @ ${C.fps}${useTransport.getState().playing ? '' : C.tcHold !== false ? ' · held' : ' · stopped'}` : C.tcOutOn ? `LTC only · ${C.fps}` : 'nothing — switch on an output below', out?.mtc?.state === 'online' || out?.artnet?.state === 'online' || timecodeOutputState().generator || timecodeOutputState().holding || (nativeLtcMode() && C.tcOutOn && nativeLtcLive(useTransport.getState().playing, C.tcHold !== false)) ? '#6ee7b7' : '#8a90a0'),
        head('LTC OUT — audio, for an LTC input (LightAct: Devices › Audio Input › Parse LTC)'),
        tog('LTC out', 'LTC on an audio output of this computer, cabled (or looped back) to the follower\'s audio input', 'tcOutOn'),
        ...(nativeLtcMode() ? [
          stat(TC_OUT_NAME, nativeTcOutLine(C), nativeTcOut() ? (C.tcOutNative === nativeTcOut()!.name ? '#6ee7b7' : '#7dd8ff') : useNativeLtc.getState().tcDevice?.supported ? '#fbbf24' : '#8a90a0'),
          ...(nativeTcOut() && C.tcOutNative !== nativeTcOut()!.name ? [{ kind: 'action' as const, label: `→ SEND LTC TO ${TC_OUT_NAME.toUpperCase()}`, help: `Make ${TC_OUT_NAME} the LTC device (every channel): the LTC goes to the app that reads it as its audio input (LightAct) and never to the speakers.`, act: () => { store.update('tcOutNative', nativeTcOut()!.name, 'LTC device'); store.update('tcOutCh', 'both', 'LTC channel'); } }] : []),
          ...(!nativeTcOut() && useNativeLtc.getState().tcDevice?.supported && useNativeLtc.getState().tcDevice?.bundled && !useNativeLtc.getState().installing ? [{ kind: 'action' as const, label: `⤓ INSTALL ${TC_OUT_NAME.toUpperCase()}`, help: `Install StruKture's own virtual cable for LTC (macOS asks for an administrator password once), then send LTC to it.`, act: () => { void installTcDevice(); } }] : []),
          stat('LTC source', 'GENERATE · on a Mac LTC is made from the show clock for every song (the Generator MTC and Art-Net carry) — a song\'s own timecode side is not played out'),
          { kind: 'select' as const, label: 'LTC device',
            desc: useNativeLtc.getState().status?.state === 'error' ? `⚠ ${useNativeLtc.getState().status!.error}` : `any output of this Mac — ${TC_OUT_NAME} for an app here, an interface output to a cable; the default output only if the timecode may share the music's speakers (then pick its channel)`,
            opts: [{ v: '', name: 'Default output' }, ...useNativeLtc.getState().devices.map((d) => ({ v: d.name, name: d.name })), ...(C.tcOutNative && !useNativeLtc.getState().devices.some((d) => d.name === C.tcOutNative) ? [{ v: C.tcOutNative, name: `${C.tcOutNative} (not found now)` }] : [])],
            val: C.tcOutNative || '', set: (v: string) => store.update('tcOutNative', v, 'LTC device') },
          { kind: 'select' as const, label: 'LTC channel', desc: 'BOTH = the LTC on every channel of the device; a number = only that output (an interface\'s 3, say, while the music plays on 1–2)',
            opts: [{ v: 'both', name: 'BOTH' }, ...Array.from({ length: Math.min(8, Math.max(2, useNativeLtc.getState().status?.channels || 2)) }, (_, i) => ({ v: String(i + 1), name: `CH ${i + 1}` }))],
            val: C.tcOutCh || 'both', set: (v: string) => store.update('tcOutCh', v, 'LTC channel') },
          sld('LTC level', 'Generated LTC, peak. Loud enough to read, never clipping the follower\'s input (LightAct\'s Audio Input has its own volume)', 'tcOutLevelDb', -30, 0, 1, (v) => `${v} dBFS`),
          { kind: 'action' as const, label: '↻ RE-SCAN AUDIO OUTPUTS', help: 'List this Mac\'s outputs again (a device plugged in, StruKture TC Out just installed) and open the LTC device anew.', act: () => { void rescanNativeLtc(); } },
        ] as SettingsRow[] : [
          stat('Strukture TC Out', tcCableLine(C), tcCableDevice() ? (normalizeSink(C.tcOutDev) === tcCableDevice()!.id ? '#6ee7b7' : '#7dd8ff') : '#8a90a0'),
          ...(tcCableDevice() && normalizeSink(C.tcOutDev) !== tcCableDevice()!.id ? [{ kind: 'action' as const, label: `→ SEND LTC TO ${tcCableDevice()!.name.toUpperCase()}`, help: 'Make this virtual cable the LTC device (every channel): the LTC goes to the app that reads the cable\'s other side — LightAct\'s Audio Input on CABLE Output / Strukture TC In — and never to the speakers.', act: () => { store.update('tcOutDev', tcCableDevice()!.id, 'LTC device'); store.update('tcOutCh', 'both', 'LTC channel'); } }] : []),
          { kind: 'seg', label: 'LTC source', desc: C.tcOutSource === 'generate' ? 'GENERATE: LTC made from the show clock for every song' : C.tcOutSource === 'file' ? 'FILE: only a song whose file carries a timecode side (its music on L or R) — that side, as recorded' : 'AUTO: a song with a timecode side plays that side; every other song gets LTC generated from the show clock',
            opts: [{ v: 'auto', name: 'AUTO' }, { v: 'file', name: 'FILE' }, { v: 'generate', name: 'GENERATE' }], val: C.tcOutSource || 'auto', set: (v) => store.update('tcOutSource', v as Settings['tcOutSource'], 'LTC source') },
          { kind: 'select', label: 'LTC device',
            desc: useAudioOutput.getState().tcError ? `⚠ ${useAudioOutput.getState().tcError}` : 'any output of this machine; a different one from the music, or the same one if the timecode may share it (then pick its channel)',
            opts: [...useAudioOutput.getState().devices.map((d) => ({ v: d.id, name: d.name })), ...(normalizeSink(C.tcOutDev) !== 'default' && !useAudioOutput.getState().devices.some((d) => d.id === normalizeSink(C.tcOutDev)) ? [{ v: normalizeSink(C.tcOutDev), name: 'saved device (not found now)' }] : [])],
            val: normalizeSink(C.tcOutDev), set: (v) => store.update('tcOutDev', v, 'LTC device') },
          { kind: 'select', label: 'LTC channel', desc: 'BOTH = the LTC on every channel of the device; a number = only that output (an interface\'s 3, say, while the music plays on 1–2)',
            opts: [{ v: 'both', name: 'BOTH' }, ...Array.from({ length: Math.min(8, Math.max(2, timecodeOutputState().channels)) }, (_, i) => ({ v: String(i + 1), name: `CH ${i + 1}` }))],
            val: C.tcOutCh || 'both', set: (v) => store.update('tcOutCh', v, 'LTC channel') },
          sld('LTC level', 'Generated LTC, peak. Loud enough to read, never clipping the follower\'s input (LightAct\'s Audio Input has its own volume)', 'tcOutLevelDb', -30, 0, 1, (v) => `${v} dBFS`),
          { kind: 'seg', label: 'File timecode side', desc: 'AUTO = the side opposite the song\'s music channel (L / R in the set list); a song set to ST has no timecode side', opts: [{ v: 'auto', name: 'AUTO' }, { v: 'left', name: 'LEFT' }, { v: 'right', name: 'RIGHT' }],
            val: C.tcOutSide || 'auto', set: (v) => store.update('tcOutSide', v as Settings['tcOutSide'], 'Timecode side') },
        ] as SettingsRow[]),
        stat('LTC out', ltcOutLine(C)),
        stat('What a follower reads', !C.tcOutOn || lat.music == null ? 'switch LTC out on and play: the numbers appear here' : `the timecode lines up with the music as HEARD, ${lat.music} ms after the SMPTE readout; a follower decodes an LTC frame at its end (${frameMs} ms) and adds its input and render time, so its display reads 2–3 frames behind the readout while its output lands on the room. To match its display to the readout, lead by ${lat.music} ms (+${frameMs} ms if it shows the raw word); to land its visuals on the room, add its own output delay on top.`),
        { kind: 'action', label: `↧ LEAD = READOUT (${lat.music ?? 0} ms)`, help: 'Set the timecode lead to the measured music latency shown in the readout.', act: () => store.update('tcOutLeadMs', timecodeOutputState().latency.music ?? 0, 'Timecode lead') },
        { kind: 'action', label: `↧ LEAD = READOUT + 1 FRAME (${(lat.music ?? 0) + frameMs} ms)`, help: 'Set the timecode lead to the measured music latency plus one timecode frame.', act: () => store.update('tcOutLeadMs', (timecodeOutputState().latency.music ?? 0) + frameMs, 'Timecode lead') },
        head('MTC OUT — MIDI timecode (LightAct: Devices › MIDI Receiver)'),
        { kind: 'select', label: 'MTC output', desc: C.mtcOut === OWN_MTC_PORT ? (/mac/i.test(navigator.platform || '') ? 'StruKture MTC: StruKture\'s own MIDI port — any app on this Mac picks "StruKture MTC" as its MIDI input; nothing to install' : 'StruKture MTC: the loopMIDI port of that name (loopMIDI: New port-name "StruKture MTC", +, keep loopMIDI running; make it before LightAct starts — LightAct lists MIDI ports at launch). Windows will get StruKture\'s own port once Microsoft ships its new MIDI API in Windows') : 'The MIDI port MTC goes out on (None = off). StruKture MTC is StruKture\'s own port (on Windows a loopMIDI port of that name); or any port of this machine',
          opts: mtcOutOptions(dev.mtcOut, C.mtcOut), val: C.mtcOut || 'None', set: (v) => store.update('mtcOut', v, 'MTC output') },
        stat('MTC out', outLine(!!C.mtcOut && C.mtcOut !== 'None', out?.mtc, 'off · pick a MIDI output', mtcOutName(C.mtcOut))),
        note('MTC goes out as quarter frames, four a frame (what LightAct reads — its "MTC short messages"), with a Full Frame on every play, stop and seek for the apps that locate from it. In LightAct: a MIDI Receiver node on that port with Receive on; the timecode shows at the bottom of its Data section, and a timeline group picks it as its Source.'),
        head('ART-NET TIMECODE OUT (LightAct: Tools › DMX In › Art-Net)'),
        tog('Art-Net timecode out', 'ArtTimeCode packets, one a frame, to the address below (UDP)', 'anTcOut'),
        { kind: 'select', label: 'Send to', desc: 'LightAct hears Art-Net only on the network adapter its Project settings › DMX › NIC names: on this computer pick localhost there and send to 127.0.0.1; on another computer send to its IP on the show network (or that network\'s broadcast)',
          opts: sendTo, val: C.anHost, set: (v) => store.update('anHost', v, 'Art-Net timecode host') },
        txt('Output host', 'a follower\'s IP on another computer', 'anHost', '130px'), txt('Output port', '6454 unless the follower says otherwise', 'anPort', '70px'),
        stat('Art-Net out', outLine(!!C.anTcOut, out?.artnet, 'off', `${C.anHost || '(no host)'}:${C.anPort || '6454'}`)),
        note('In LightAct: Tools › DMX In › Art-Net › Enabled; the timecode appears under Timecode inputs (create a reference to keep it), and a timeline group picks it as its Source — "(Art-Net TC)". The packet\'s type tells the rate: 24 Film · 25 EBU · 29.97 DF · 30 SMPTE.'),
        head('TIMECODE IN — follow another clock'),
        tog('Auto-play songs from incoming timecode', 'Every input in the TIMECODE panel (LTC · MTC · Art-Net …) chases the incoming clock: when it enters a song\'s TC range the song starts and stays in sync, and the SET TRACKER shows what is playing and what is next. Give each song its TC offset (set list ⋯ › Set TC offset). FOLLOW on an input\'s tile does the same for that input', 'tcAutoPlay'),
        stat('Chasing now', tcChaseLine(), tcChaseLine().startsWith('ENG') ? '#6ee7b7' : '#8a90a0'),
        tog('SMPTE in transport', 'Show running timecode next to the clock', 'showSmpte'),
        head('MIDI TIMECODE (MTC) IN'),
        sel('MTC input', 'the MIDI port the MTC input reads (TIMECODE panel: + ADD INPUT › MTC)', 'mtcIn', mtc(dev.mtcIn, C.mtcIn)),
        head('ART-NET TIMECODE IN'),
        txt('Input port', 'the Art-Net input listens here (6454)', 'anIn', '70px'), tog('Accept broadcasts', 'the input also takes timecode broadcast to the whole network', 'anBc'),
        head('LTC (AUDIO IN)'),
        sel('LTC input channel', 'auto listens on every input of the capture device and locks to the one that carries timecode (the LTC line says which). Pick a number only to pin it. LTC is read from the Settings › AUDIO device while CAPTURE runs; adding the LTC input (TIMECODE panel: + ADD INPUT) arms it for you', 'ltcCh', ['auto', '1', '2', '3', '4', '5', '6', '7', '8']),
        stat('LTC', ltcLine(useLtcStatus.getState().ltc).text, ltcLine(useLtcStatus.getState().ltc).fg),
        note('In the TIMECODE panel, + ADD INPUT › LTC (audio in), pick the frame rate you expect on its tile (it follows the measured rate once locked) and switch FOLLOW on: the song whose TC offset range covers the incoming time is played in sync. Input channels in Settings › AUDIO must include the LTC channel.'),
        head('DJ PROTOCOLS'),
        note('The set list follows the decks of a Pro DJ Link network in the DECK SYNC panel: its NETWORK row joins the players, FOLLOW picks the deck. A single deck\'s playhead as a clock is a TIMECODE input: + ADD INPUT › Pro DJ Link or StageLinQ (BETA).'),
        { kind: 'action', label: '→ DECK SYNC', help: 'Close Settings and open the DECK SYNC panel, where StruKture joins the Pro DJ Link network and the set list follows the decks.', act: openDeckSync },
      ];
    }
    case 'midi':
      return [
        head('DEVICES'),
        { kind: 'select', label: 'Input device', desc: 'Shared with the MIDI panel', opts: opts(midiDevOpts()), val: C.midiIn, set: (v) => { store.update('midiIn', v, 'Input device'); rehookMidi(); } },
        sel('Output device', 'ROUTING\'s MIDI routes are sent here — CC routes go to the first port while this is None; MIDI NOTE routes send nothing then', 'midiOut', ['None', ...new Set([...useMidi.getState().outputs, ...(C.midiOut !== 'None' ? [C.midiOut] : [])])]),
        stat('Web MIDI', useMidi.getState().status, useMidi.getState().inputs.length ? '#6ee7b7' : '#8a90a0'),
        note('Per-stream output channels (BASS · KICK · SNARE · HAT) are mapped at the bottom of the MIDI panel.'),
      ];
    case 'mcp': {
      const m = useMcp.getState();
      const pf = usePrefs.getState();
      const snip = mcpConfigSnippets(false);
      const dev = mcpConfigSnippets(true);
      const native = isNative();
      return [
        head('SHOW MCP — models build the show with you'),
        note('An MCP server lets Codex, Claude Desktop, Claude Code or any other MCP client read this project (songs, analysis, lyrics, cues, notes, keyframes, routes, transport) and edit it through the same engine the panels use — several models at once, on the same show. Everything stays on this machine: the server listens on 127.0.0.1 only and every request carries a per-session token that the bundled helper reads from the discovery file.'),
        { kind: 'toggle', label: 'MCP server', desc: native ? `127.0.0.1:${pf.mcpPort} while the app runs · starts with the app when on` : 'runs in the desktop app', val: pf.mcpEnabled, set: () => { void setMcpEnabled(!pf.mcpEnabled); } },
        { kind: 'text', label: 'Port', desc: 'change it if another program uses it (restarts the server)', val: String(pf.mcpPort), w: '90px', set: (v) => { const n = Number(v); if (Number.isFinite(n) && n >= 1024 && n <= 65535) void setMcpPort(n); } },
        // [0.41.0] reads keep their first-read panel opens (Cole's rule: what the MCP does is visible), and never open the LOG
        { kind: 'toggle', label: 'Follow the model', desc: 'what a model writes is brought into view: its panel opened (floating) or brought forward, the lane, cue, route or move it made selected — and the LOG comes into view when a model writes (opened small in the bottom-right corner when it is closed). A read never opens the LOG: a model\'s first read of SHOW CHECK, the decks, the timecode health or a bridge\'s status opens that panel once, a client polling a read changes nothing on screen after that, and get_guide opens the USER GUIDE at the section a model reads. Every call is a LOG line under mcp — a client polling a read keeps one line, updated where it stands — and the MCP chip in the top bar shows the last one', val: pf.mcpFollow, set: () => setMcpFollow(!pf.mcpFollow) },
        stat('Status', m.running ? `RUNNING · port ${m.port} · ${m.clients} connected${m.clientList.length ? ` — ${m.clientList.map((c) => c.name || `client ${c.serial}`).join(', ')}` : ''} · ${m.requests} requests` : (m.error ? `NOT RUNNING · ${m.error}` : 'NOT RUNNING'), m.running ? '#6ee7b7' : '#8a90a0'),
        { kind: 'code', label: 'Claude Desktop', desc: 'paste into claude_desktop_config.json (Settings › Developer › Edit Config), then restart Claude Desktop', text: snip.desktopJson },
        { kind: 'code', label: 'Claude Code', desc: 'run once in a terminal; the tools then appear in every session', text: snip.claudeCode },
        { kind: 'code', label: 'Codex config.toml', desc: 'paste into ~/.codex/config.toml (%USERPROFILE%\\.codex\\config.toml on Windows), shared by Codex CLI and IDE extension; restart your Codex session', text: snip.codexToml },
        { kind: 'code', label: 'Codex CLI', desc: 'or run once in a terminal to add the same server to Codex; use codex mcp list to check it', text: snip.codexCli },
        { kind: 'code', label: 'Cursor · Windsurf · Cline · Roo · Gemini CLI · LM Studio', desc: 'the same mcpServers JSON — Cursor: %USERPROFILE%\\.cursor\\mcp.json (or .cursor/mcp.json in a project) · Windsurf: ~/.codeium/windsurf/mcp_config.json · Cline / Roo Code: MCP Servers › Configure · Gemini CLI: ~/.gemini/settings.json · LM Studio: Program › Install › Edit mcp.json · full steps in docs/MCP_SETUP.md', text: snip.genericJson },
        { kind: 'code', label: 'Environment (local models · scripts)', desc: 'for anything that launches the helper from its own environment or cannot read the discovery file: set both before starting the client. Set them before starting StruKture and the app itself uses this fixed port + token', text: snip.envPowershell },
        { kind: 'code', label: 'Raw TCP (agents without an MCP library)', desc: 'the server speaks newline-delimited JSON on 127.0.0.1 — methods ping, tools/list, tools/call; every line carries the token; one connection carries any number of requests', text: snip.rawTcp },
        stat('Discovery file', m.discoveryWritten.length ? `written · ${m.discoveryWritten.join(' · ')}${m.discoveryError ? ` · ${m.discoveryError}` : ''}` : m.discoveryError ? `NOT WRITTEN · ${m.discoveryError}` : m.running ? `pending · ${(m.discoveryPaths || []).join(' · ') || m.discoveryPath}` : 'written when the server starts', m.discoveryWritten.length && !m.discoveryError ? '#6ee7b7' : m.discoveryError ? '#f36f7c' : '#8a90a0'),
        note(`Tools: ${m.toolNames().join(' · ') || 'listed once the MCP module has loaded (desktop app)'}${m.devToolNames.length ? ` · developer: ${m.devToolNames.join(' · ')}` : ''}`),
        // EARSHOT [0.46.0]: the MCP server's ears — earshot in the stem engine, the operator's switch
        head('EARSHOT — models hear the music'),
        note('earshot (Leon Lin, MIT — github.com/Leonxlnx/earshot) gives a model ears: what a song, a stem, a section or any audio file sounds like in words, whether a description fits it, where the moments are, a listening transcript, an annotated picture and exact loudness — so it can tell you what is in a track and build cues and keys on what it heard. It runs on this computer\'s CPU, in a below-normal-priority process the MCP server above starts, from two open models; nothing is uploaded.'),
        { kind: 'toggle', label: 'Let models hear', desc: 'adds the earshot_* tools (describe · match · find · timeline · sheet · measure · ab · result) to what a model connected here may call; earshot_status is always there and says how to switch this on. A client that listed its tools before re-lists them on reconnecting (Claude Code: /mcp)', val: pf.earshot, set: () => setEarshotOn(!pf.earshot) },
        stat('EARSHOT', earshotLine(se).text, earshotLine(se).fg),
        ...(se.earshotState === 'installing' ? [{ kind: 'progress', label: 'Installing', pct: se.progress, text: `${Math.round(se.progress * 100)}% · ${se.stage || se.earshotMessage}`, desc: se.log.split('\n').filter(Boolean).slice(-1)[0] || '' } as SettingsRow] : []),
        ...(native && se.state === 'ready' ? [se.earshotState === 'installing'
          ? { kind: 'action', label: '✕ CANCEL', help: 'Cancel the EARSHOT install.', act: () => { void cancelStemEngine(); } } as SettingsRow
          : { kind: 'action', label: se.earshotState === 'ready' ? '⬇ REINSTALL EARSHOT' : '⬇ INSTALL EARSHOT', help: 'Add earshot 0.4.0 to the stem engine\'s Python and download its two listening models (CLAP and an AudioSet tagger): about 300 MB of packages and 1.1 GB of models, once. Needs the stem engine (Settings › MODELS).', act: () => { void installEarshot(); } } as SettingsRow] : []),
        note('The first listen of a session loads the models (20 to 60 s), later ones are quick; a whole song\'s timeline takes a minute or more, and comes back as a job the model collects. WAV, AIFF, FLAC, OGG and MP3 songs and every stem are heard as they are; m4a, aac and video need ffmpeg on PATH. A song with timecode on one channel is heard from its music side. Every listen is a LOG line under mcp (EARSHOT heard …).'),
        head('DEVELOPER MCP — work on StruKture itself'),
        { kind: 'toggle', label: 'Developer tools in the app', desc: 'adds dev_state, dev_log and dev_eval (runs JavaScript inside the running app) to the tool list', val: pf.mcpDev, set: () => setMcpDev(!pf.mcpDev) },
        { kind: 'code', label: 'Claude Code (dev)', desc: 'the --dev server adds repo_status, repo_tests, repo_typecheck, repo_build_frontend, repo_read and repo_search on the source tree — point --repo at your checkout', text: dev.claudeCode },
        { kind: 'code', label: 'Codex config.toml (dev)', desc: 'paste into the same Codex config.toml; replace C:\\path\\to\\STRUKTURE with your checkout (keep backslashes escaped in TOML)', text: dev.codexToml },
        { kind: 'code', label: 'Codex CLI (dev)', desc: 'or run once in a terminal; replace --repo with your checkout path and quote it if it contains spaces', text: dev.codexCli },
        ...(native ? [
          { kind: 'action', label: '📁 REVEAL MCP SCRIPT', help: 'Open the folder containing the Python MCP server script.', act: () => { if (m.scriptPath) void invoke('revealPath', [m.scriptPath]).catch(() => undefined); } } as SettingsRow,
          { kind: 'action', label: '↻ REFRESH STATUS', help: 'Read the current connection or engine status again for this settings category.', act: () => { void refreshMcpStatus(); } } as SettingsRow,
        ] : []),
        head('RECENT CALLS'),
        note('The newest 20 of this session; the LOG keeps every call (filter it on mcp, or click the MCP chip in the top bar).'),
        ...(m.recent.length ? m.recent.slice(0, 20).map((r) => stat(new Date(r.t).toLocaleTimeString(), `${r.tool} · ${r.ok ? 'ok' : 'error'} · ${r.ms} ms · ${r.detail}`, r.ok ? '#6ee7b7' : '#f36f7c')) : [note('no calls yet')]),
      ];
    }
    case 'unreal':
      return unrealRows(head, note, stat);
    case 'blender':
      return blenderRows(head, note, stat);
    case 'shotz':
      return shotzBridgeRows(head, note, stat);
    case 'backup':
      return backupRows(head, note, stat);
    case 'remote':
      return webRemoteRows(head, note, stat);
    case 'plugins': {
      const as = audioSliceSettings();
      const st = useAudioSlice.getState();
      const line = audioSliceStatusLine();
      const lanes = audioSliceLanes(as);
      const fresh = oscInStats.total > 0 && performance.now() - oscInStats.lastAt < 2000;
      const sz = shotzSettings();
      const szLine = shotzStatusLine();
      const programs = useOwnPrograms.getState();
      return [
        // YOUR PROGRAMS: the shortcuts in Documents\StruKture\Plugins, a row each — nothing is listed when the folder is not there
        head('YOUR PROGRAMS'),
        note(programs.items.length
          ? 'Every shortcut in the Plugins folder of your StruKture folder is a program you can open from here. The list belongs to this computer: no project carries it.'
          : 'Open your own tools from here: put a shortcut to a program into the Plugins folder of your StruKture folder, and it gets a row with an OPEN button. The list belongs to this computer: no project carries it.'),
        ...programs.items.map((p): SettingsRow => ({ kind: 'path', label: p.name, val: p.file, actName: 'OPEN', machine: true,
          help: `Open ${p.name}, as a double-click on its shortcut would. It runs on its own: closing StruKture does not close it.`, act: () => { void openOwnProgram(p); } })),
        { kind: 'action', label: '📁 OPEN PLUGINS FOLDER', machine: true, act: () => { void openProgramsFolder(); },
          help: `Show ${programs.dir || 'the Plugins folder of your StruKture folder'} in Explorer (made when it is not there yet). Add or remove shortcuts there; the list follows when you come back to StruKture.` },
        head('EXTERNAL ANALYZERS'),
        note('A plugin is another program\'s analysis arriving over OSC. StruKture never bundles, launches or reads a plugin\'s model — it opens a UDP port and listens. Switch a plugin off, or close the program, and its lanes read 0 while the native analysis, REALTIME, PulseNet and ROUTING carry on unchanged.'),
        head('AUDIOSLICE'),
        { kind: 'toggle', label: 'AudioSlice lanes', desc: `listen on UDP ${as.listenPort} for AudioSlice\'s per-stem signals — ${lanes.length} lanes (kick · snare · hihat · tom · perc · mix hits, every stem\'s loudness, vocal and bass pitch, beat, downbeat, is-music) in REALTIME and as ROUTING sources`, val: as.on, set: () => setAudioSlice({ on: !as.on }, 'AudioSlice lanes') },
        { kind: 'text', label: 'Listen port', desc: 'the UDP port AudioSlice sends to — StruKture opens it; change it if another program has it, then CONFIGURE again', val: as.listenPort, w: '90px', set: (v) => { if (/^\d{1,5}$/.test(v.trim())) setAudioSlice({ listenPort: v.trim() }, 'Listen port'); } },
        { kind: 'text', label: 'AudioSlice API port', desc: 'AudioSlice › Advanced settings › HTTP API (8722 by default) — used by CONFIGURE and the status line only; the lanes themselves are plain OSC', val: as.apiPort, w: '90px', set: (v) => { if (/^\d{1,5}$/.test(v.trim())) setAudioSlice({ apiPort: v.trim() }, 'AudioSlice API port'); } },
        { kind: 'text', label: 'API token', desc: 'only if AudioSlice has one set (Advanced settings); empty otherwise', val: as.token, w: '180px', set: (v) => setAudioSlice({ token: v }) },
        { kind: 'toggle', label: 'Stereo lanes', desc: 'also ask for pan and spread on vocals, other, snare and hihat (eight more modulators); CONFIGURE again after changing it', val: as.stereo, set: () => setAudioSlice({ stereo: !as.stereo }, 'Stereo lanes') },
        stat('AudioSlice', line.text, line.fg),
        stat('Engine', st.reachable ? `${st.hearing ? 'hearing audio' : 'hears no audio'} · ${st.bpm ? `${st.bpm.toFixed(1)} BPM` : 'no tempo'} · clock ${st.clock || '?'} · ${st.keepingUp ? 'keeping up' : 'FALLING BEHIND'}${st.ourOutput ? ` · ${st.ourOutput.packets} packets sent to StruKture` : ' · no StruKture output group yet'}` : st.reachable === false ? st.error : 'not checked yet — switch the lanes on or press REFRESH STATUS', st.reachable ? (st.hearing ? '#6ee7b7' : '#ffc94d') : '#8a90a0'),
        stat('Incoming OSC', oscInStats.total ? `${oscInRate()}/s · last ${oscInStats.lastAddress} · ${oscInStats.total} total${oscInStats.dropped ? ` · ${oscInStats.dropped} dropped` : ''}` : 'nothing yet', fresh ? '#6ee7b7' : '#8a90a0'),
        { kind: 'action', label: st.busy ? '… CONFIGURING AUDIOSLICE' : '⚙ CONFIGURE AUDIOSLICE', help: 'Configure the AudioSlice plugin integration and report its readiness here.', act: () => { if (!st.busy) void configureAudioSlice(); } },
        { kind: 'action', label: '↻ REFRESH STATUS', help: 'Read the current connection or engine status again for this settings category.', act: () => { void refreshAudioSliceStatus(true); } },
        note(st.lastAction ? `Last: ${st.lastAction}` : 'CONFIGURE talks to AudioSlice\'s own HTTP API on this machine: it adds an output group named StruKture pointing at the listen port and a modulator for every lane above, repairs any whose stem or stream drifted, and leaves everything else in AudioSlice alone (your other outputs, thresholds you tuned there). Every change briefly interrupts AudioSlice\'s OSC, so do it at setup, not mid-show.'),
        { kind: 'code', label: 'Manual setup', desc: 'the same thing by hand in AudioSlice › Outputs, if you would rather not use its API', text: audioSliceManualSetup(as) },
        note('Route the lanes in ROUTING (source group "audioslice plugin"); their default addresses are /strukture/<destination>/as_<stem>_<stream>. Hits arrive as short pulses (350 ms decay), beats as ticks. StruKture\'s own REALTIME lanes and PulseNet keep running alongside — nothing here replaces them.'),
        // SHOTZ plugin [0.52.0]: SHOTZ's camera cuts, program and standby as ext:shotz lanes, over UDP or the SHOTZ BRIDGE
        head('SHOTZ'),
        { kind: 'toggle', label: 'SHOTZ lanes', desc: `listen for SHOTZ's status — on UDP ${sz.listenPort}, and over the SHOTZ BRIDGE when it is on — and expose ${shotzLanes(sz).length} lanes (armed · held · same song · program · preview · cut · standby · next · CAM 1–${sz.maxCameras}${sz.previewLanes ? ` · PVW 1–${sz.maxCameras}` : ''}) in REALTIME and as ROUTING sources`, val: sz.on, set: () => setShotz({ on: !sz.on }, 'SHOTZ lanes') },
        { kind: 'text', label: 'Listen port', desc: 'the UDP port SHOTZ\'s StruKture Status Out sends to (9120 by default) — applied on Enter; a port another part of StruKture uses is refused, never shared', val: sz.listenPort, w: '90px', commit: 'blur', set: (v) => {
          const t = v.trim();
          if (!/^\d{1,5}$/.test(t) || t === sz.listenPort) return;
          // [0.52.0 review] out of range is said, never turned into the default port behind the user's back
          if (Number(t) < 1 || Number(t) > 65535) { log('warn', 'shotz', `SHOTZ plugin — ${t} is not a UDP port (1–65535): Listen port stays ${sz.listenPort}`); return; }
          setShotz({ listenPort: String(Number(t)) }, 'Listen port');
        } },
        { kind: 'slider', label: 'Camera lanes up to CAM', desc: 'CAM 1 … CAM n lanes, 1 on program — SHOTZ\'s own "Camera lanes up to CAM" must cover your highest camera number too', min: 1, max: 64, step: 1, val: sz.maxCameras, valText: `CAM ${sz.maxCameras}`, set: (v) => setShotz({ maxCameras: Math.round(v) }) },
        { kind: 'toggle', label: 'Preview lanes', desc: 'also PVW 1 … PVW n, 1 while that camera is on preview (SHOTZ sends them with its "Program and preview")', val: sz.previewLanes, set: () => setShotz({ previewLanes: !sz.previewLanes }, 'Preview lanes') },
        { kind: 'toggle', label: 'Same song only', desc: 'program, CAM, cut and next read 0 while SHOTZ is on another song, or on none', val: sz.sameSongOnly, set: () => setShotz({ sameSongOnly: !sz.sameSongOnly }, 'Same song only') },
        { kind: 'toggle', label: 'Live cuts only', desc: 'program, CAM, cut and next read 0 until SHOTZ says ARMED — REHEARSAL and SAFE send the planned cut; use this for show-critical looks', val: sz.liveOnly, set: () => setShotz({ liveOnly: !sz.liveOnly }, 'Live cuts only') },
        { kind: 'slider', label: 'Ramp before a cut (s)', desc: 'the next lane climbs 0 → 1 over this many seconds before the next cut — SHOTZ updates the countdown 10 times a second only in the last 4 s, so a longer ramp moves in steps at SHOTZ\'s Refresh rate (2 a second by default)', min: 0.5, max: 30, step: 0.5, val: sz.nearSec, valText: `${sz.nearSec} s`, set: (v) => setShotz({ nearSec: Math.round(v * 2) / 2 }) },
        { kind: 'toggle', label: 'Keep routes running while paused', desc: 'off: a paused show sends nothing for SHOTZ\'s refresh — on: every route keeps sending while SHOTZ talks', val: sz.keepStreaming, set: () => setShotz({ keepStreaming: !sz.keepStreaming }, 'Keep routes running while paused') },
        stat('SHOTZ', szLine.text, szLine.fg),
        note('Route the lanes in ROUTING (source group "shotz plugin"); their default addresses are /strukture/<destination>/shotz_<lane>. In SHOTZ add a StruKture Status Out aimed at this computer\'s port — or let SHOTZ send over the SHOTZ BRIDGE: then nothing else is needed here. With BACKUP switch the plugin on in both computers, with the same settings, and run SHOTZ on a third PC: with SHOTZ on one StruKture computer sending UDP to the other, BACKUP does not take over by itself after StruKture alone crashes there — be ready to press TAKE OVER ANYWAY.'),
      ];
    }
    case 'models':
    default:
      return [
        head('MODELS'),
        // the model is optional [0.18.0]: OFF is the DSP lanes every release before 0.17.48 had
        pulseModelRow(sel('PulseNet model', C.pulseModel === 'BUNDLED'
          ? 'the Seed 31 single network shipped with StruKture (7 features → causal front end → GRU 256) drives the low / mid / high / energy / bass / vocal / other lanes; its onset / drums did not pass acceptance and stay on the DSP detectors'
          : C.pulseModel === 'FILE'
            ? 'a native GRU .json of your own — pick it below; loading is fail-closed'
            : 'OFF = the DSP lanes, as every release before 0.17.48; the shipped model is optional', 'pulseModel', PULSE_MODEL_OPTS)),
        ...(C.pulseModel === 'FILE' ? [path('Model file', 'an absolute path to a native GRU .json', 'pulsePath', 'CHOOSE', 'file', '*.json;*.skmodel;*')] : []),
        stat('Status', C.pulseModel === 'OFF' ? 'OFF · DSP lanes'
          : snap?.modelLoaded ? `LOADED · ${snap.modelVersion || snap.modelId || 'pulsenet'}`
            : snap?.active ? 'NOT LOADED · model loading is fail-closed' : 'loads when a capture starts',
        C.pulseModel !== 'OFF' && snap?.modelLoaded ? '#6ee7b7' : '#8a90a0'),
        ...(C.pulseModel !== 'OFF' ? [
          stat('Source', pulseSourceText(snap)),
          stat('Artifact SHA-256', snap?.modelArtifactSha256 ? `${snap.modelArtifactSha256.slice(0, 16)}… (${snap.modelArtifactSha256.length === 64 ? 'full hash in the LOG' : snap.modelArtifactSha256})` : '—'),
          tog('Model onset / drums', 'off = StruKture\'s DSP onset / drums lanes and no events — the Seed 31 network\'s onset and drums lanes did not pass acceptance; on = the model\'s scores with the legacy .45 / .55 events, for review rather than shows', 'pulseModelEvents', 'EXPERIMENTAL'),
          stat('Onset / drums', snap?.modelEventSource === 'model' ? 'MODEL' : snap?.modelEventSource === 'dsp' ? 'DSP · model lanes off' : '—', snap?.modelEventSource === 'model' ? '#f6c453' : undefined),
        ] : []),
        note(C.pulseModel === 'OFF'
          ? 'REALTIME runs on the DSP lanes while the model is off. Switching a model on restarts a running capture.'
          : 'Model loading is fail-closed — a model path alone is not proof of readiness. A change here restarts the live capture.'),
        head('STEM ENGINE'),
        stat('Stem engine', stemEngineLine(se, usePrefs.getState().stemsOn).text, stemEngineLine(se, usePrefs.getState().stemsOn).fg),
        // GPU STEMS [0.52.2]: only when the engine has a GPU to choose
        ...(se.state === 'ready' && (se.stemsDevice === 'cuda' || se.stemsDevice === 'mps') ? [{
          kind: 'select', label: 'Stems run on',
          desc: `auto separates on the ${stemsDeviceText(se)} (seconds a song; a failed GPU run is redone on the CPU); CPU leaves the GPU to the show's video software and takes about a fifth of the song's length on a fast processor`,
          opts: [{ v: 'auto', name: `auto (${se.stemsDevice === 'mps' ? 'Apple GPU' : 'GPU'})` }, { v: 'cpu', name: 'CPU' }],
          val: usePrefs.getState().stemsOn,
          set: (v) => { setStemsOn(v === 'cpu' ? 'cpu' : 'auto'); log('info', 'stems', `stems run on → ${v === 'cpu' ? 'the CPU' : `the ${stemsDeviceText(se)}`} from the next Create stems`); },
        } as SettingsRow] : []),
        ...(se.state === 'installing' || (se.state === 'checking' && se.busy) ? [{ kind: 'progress', label: se.state === 'installing' ? 'Installing' : 'Checking',
          pct: se.state === 'installing' ? se.progress : 1, text: se.state === 'installing' ? `${Math.round(se.progress * 100)}% · ${se.stage || se.message}` : 'verifying the engine…',
          desc: se.log.split('\n').filter(Boolean).slice(-1)[0] || '' } as SettingsRow] : []),
        ...(se.state === 'installing' || se.state === 'checking'
          ? [{ kind: 'action', label: '✕ CANCEL', help: 'Cancel the current stem-engine setup operation.', act: () => { void cancelStemEngine(); } } as SettingsRow]
          : [
            { kind: 'action', label: se.state === 'ready' ? '↻ RE-CHECK ENGINE' : '✓ CHECK ENGINE', help: 'Check the private Python environment and required stem and lyric dependencies.', act: () => { void checkStemEngine(); } } as SettingsRow,
            { kind: 'action', label: se.state === 'ready' ? '⬇ REINSTALL STEM ENGINE' : '⬇ INSTALL STEM ENGINE', help: 'Install or repair the private Python environment used for stems and lyrics.', act: () => { void installStemEngine(); } } as SettingsRow,
          ]),
        { kind: 'path', label: 'Engine folder', desc: 'Private Python environment with Demucs (htdemucs) — PyTorch for CUDA when an NVIDIA GPU passes a test separation, else the CPU PyTorch. Needs Python 3.10–3.12 on this machine; downloads ≈ 300 MB, or ≈ 3 GB with the CUDA PyTorch.', val: se.root || '—', actName: 'REVEAL', act: () => { if (se.root) void invoke('revealPath', [se.root]).catch(() => undefined); } },
        note(se.state === 'installing' || se.state === 'error' ? (se.log.split('\n').filter(Boolean).slice(-4).join(' · ') || se.message) : 'Create stems (set list › ⋯) writes DRUMS · BASS · VOCALS · OTHER into the song\'s asset folder and the STEMS panel plays the real audio.'),
        stat('DeFormer', deformerLine(se).text, deformerLine(se).fg),
        ...(se.state === 'ready' && se.deformerState === 'ready' && deformerCanRun(se) ? [{
          kind: 'select', label: 'Stems made by',
          desc: 'the next Create stems. Demucs gives DRUMS, BASS, VOCALS and OTHER; DeFormer gives the same four and opens OTHER into electric and acoustic guitar, piano, keys, strings, wind, pitched percussion, sitar and sound effects — the ones the song has. The small model is the lighter one, the medium one scores higher in Meta\'s own test. DeFormer needs the NVIDIA GPU: with Stems run on › CPU, Demucs makes them',
          opts: [...STEM_MODELS],
          val: usePrefs.getState().stemsModel,
          set: chooseStemsModel,
        } as SettingsRow] : []),
        ...(se.deformerState === 'installing' ? [{ kind: 'progress', label: 'Installing', pct: se.progress, text: `${Math.round(se.progress * 100)}% · ${se.stage || se.deformerMessage}`, desc: se.log.split('\n').filter(Boolean).slice(-1)[0] || '' } as SettingsRow] : []),
        ...(se.state === 'ready' && (se.deformerState === 'installing' || deformerCanRun(se)) ? [se.deformerState === 'installing'
          ? { kind: 'action', label: '✕ CANCEL', help: 'Cancel the DeFormer download.', act: () => { void cancelStemEngine(); } } as SettingsRow
          : { kind: 'action', label: se.deformerState === 'ready' ? '⬇ REINSTALL DEFORMER' : '⬇ INSTALL DEFORMER', help: 'Download DeFormer\'s code and its two models (about 800 MB, once) from Meta\'s pages on GitHub and Hugging Face into the stem engine\'s folder. A model that is already there and undamaged is kept.', act: () => { void installDeformer(); } } as SettingsRow] : []),
        note('DeFormer (Meta — github.com/facebookresearch/DeFormer) is a second way to make stems. It is not part of StruKture: Meta gives its code and models out for non-commercial use (CC BY-NC 4.0), and that licence is between Meta and whoever runs it. After the download it runs on this computer, offline: nothing about a song leaves it.'),
        stat('Lyrics engine', se.state !== 'ready' ? '— (needs the stem engine)' : se.lyricsVersion ? `${se.lyricsVersion} · ${se.lyricsCuda > 0 ? `GPU (${se.lyricsCuda} CUDA)` : 'CPU'} · models: ${se.lyricsModels.length ? se.lyricsModels.map((m) => m.name.replace(/^faster-whisper-/, '')).join(', ') : 'none — REINSTALL STEM ENGINE'}` : 'not installed — REINSTALL STEM ENGINE adds faster-whisper + its models', se.state === 'ready' && se.lyricsVersion && se.lyricsModels.length ? '#6ee7b7' : '#8a90a0'),
        ...(se.state === 'ready' && se.lyricsModels.some((m) => !/^wav2vec2/.test(m.name)) ? [{
          kind: 'select', label: 'Lyrics model',
          desc: `auto picks the best installed model for this machine — now ${pickLyricsModel('auto')?.name.replace(/^faster-whisper-/, '') || '—'}; large-v3 is the most accurate (NVIDIA GPU), distil-large-v3 the CPU choice, small / base are fast but rough on singing`,
          opts: [{ v: 'auto', name: `auto (${pickLyricsModel('auto')?.name.replace(/^faster-whisper-/, '') || '—'})` }, ...se.lyricsModels.filter((m) => !/^wav2vec2/.test(m.name)).map((m) => ({ v: m.name, name: m.name.replace(/^faster-whisper-/, '') }))],
          val: usePrefs.getState().lyricsModel || 'auto',
          set: (v) => { setLyricsModel(v); log('info', 'lyrics', `model → ${v === 'auto' ? `auto (${pickLyricsModel('auto')?.name.replace(/^faster-whisper-/, '') || '—'})` : v.replace(/^faster-whisper-/, '')}`); },
        } as SettingsRow] : []),
        note('LYRICS transcribes only the isolated vocal stem (Create stems first), offline, with word timing. Models are verified by hash before every run and nothing is downloaded at transcription time. With an NVIDIA GPU the installer adds large-v3 (the most accurate); the Lyrics model row above (and the LYRICS panel) picks the best installed model automatically and lets you choose; the word-timing aligner (wav2vec2) is separate and automatic.'),
        head('PROJECT'),
        { kind: 'path', label: 'StruKture home', desc: 'Projects\\ and Songs\\ (the song library) live here · per device · default Documents\\StruKture', val: usePrefs.getState().home || '—', actName: 'CHOOSE',
          act: () => { void pickPath('folder', 'StruKture home folder', usePrefs.getState().home).then((p) => { if (p) void import('@/persist/prefs').then((m) => m.setHome(p)); }); } },
        { kind: 'action', label: '📁 REVEAL HOME FOLDER', help: 'Open the StruKture home folder containing projects, songs and app data.', act: () => { const h = usePrefs.getState().home; if (h && isNative()) void invoke('revealPath', [h]).catch(() => undefined); } },
        stat('Current project', useProject.getState().path ? `${useProject.getState().path}${useProject.getState().dirty ? ' · unsaved changes' : ' · saved'}` : 'no project location yet', useProject.getState().path ? (useProject.getState().dirty ? '#ffc94d' : '#6ee7b7') : '#8a90a0'),
        tog('Autosave', 'Write the .struk in place 2 s after each edit burst (a rolling .bak keeps the previous save)', 'autosave'),
        { kind: 'select', label: 'Songs kept decoded', desc: 'How many songs stay decoded in memory so a timecode jump lands on ready audio (≈50 MB each for a four-minute song). The set list is pre-loaded in TC order after the active song up to this count; each song folder also keeps a mono audio cache so a load takes well under a second', opts: [{ v: '2', name: '2' }, { v: '4', name: '4' }, { v: '8', name: '8' }, { v: '12', name: '12' }, { v: 'all', name: 'the whole set list' }], val: String(C.keepDecoded ?? '8'), set: (v) => { store.update('keepDecoded', v, 'Songs kept decoded'); void import('@/engine/songs').then((m) => m.warmSetList()); } },
        sld('Undo depth', '', 'undoN', 20, 200, 10, (v) => `${v} steps`),
        { kind: 'action', label: '💾 SAVE (Ctrl+S)', help: 'Save the current project and its latest changes.', act: () => { void import('@/engine/project').then((m) => m.saveProject()); } },
        { kind: 'action', label: '💾 SAVE AS… (Ctrl+Shift+S)', help: 'Save the current project under a new name or location.', act: () => { void import('@/engine/project').then((m) => m.saveProjectAs()); } },
        { kind: 'action', label: '📂 OPEN PROJECT… (Ctrl+O)', help: 'Choose an existing StruKture project to load.', act: () => { void import('@/engine/project').then((m) => m.openProject()); } },
        { kind: 'action', label: '✦ NEW PROJECT (Ctrl+N)', help: 'Start a new project for a show.', act: () => { void import('@/engine/project').then((m) => m.newProject()); } },
        ...(useProject.getState().path && isNative() ? [{ kind: 'action', label: '📁 REVEAL PROJECT FOLDER', help: 'Show the current project file in its folder.', act: () => { void invoke('revealPath', [useProject.getState().path]).catch(() => undefined); } } as SettingsRow] : []),
        note(usePrefs.getState().recent.length ? `Recent: ${usePrefs.getState().recent.slice(0, 4).map((p) => p.replace(/^.*[\\/]/, '')).join(' · ')}${usePrefs.getState().recent.length > 4 ? ' · …' : ''} — File › Open Recent` : 'Recent projects appear under File › Open Recent once you have saved one.'),
        head('SONG LIBRARY'),
        stat('Songs on this device', `${useLibrary.getState().entries.length} song${useLibrary.getState().entries.length === 1 ? '' : 's'} · notes, keyframes, cues, sections, stems and cached analysis per song`, '#8a90a0'),
        { kind: 'action', label: '📁 REVEAL SONG LIBRARY', help: 'Open the song library folder containing imported audio and analysis caches.', act: () => { const h = usePrefs.getState().home; if (h && isNative()) void import('@/persist/prefs').then((m) => invoke('revealPath', [m.songsDir(h)])).catch(() => undefined); } },
        note('Every song is identified by the fingerprint of its audio. Add the same file to any set (or use SET LIST › + FROM LIBRARY) and its work comes back without re-analysing; a moved file is fixed with Relink audio….'),
      ];
  }
}
