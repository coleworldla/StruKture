/**
 * Test-only: a SHOW CHECK context as a plain object [0.39.0]. `showCtx()` is a fresh show — the desktop app on
 * Windows, one analysed song that plays, the project defaults (settings, engines, the example routes marked
 * factory), every service idle, the slower reads answered and empty — and it reads OK. `showCtx(over, …)` deep-merges
 * the overrides on top in order (objects merge, arrays and anything else replace), then derives what the reader
 * derives (present, the highlighted song, activeOk, the engines' chase flags, mtcOn / genOut / rates …, userOn,
 * oscTargets …, the output sinks and the music output's name); a derived field an override sets itself stays as it set it.
 *
 *   showCtx({ S: { mtcOut: 'Port A' }, tc: { engines: engines({ 0: { on: true } }) } })
 *   showCtx({ songs: { list: [fxSong(), fxSong({ i: 1, id: 'song_b', name: 'Song B' })] } })
 *   showCtx({ routes: { all: [...factoryRoutes(), fxRoute({ kind: 'OSC', target: 'Wall' })] } })
 *
 * A new key in a record (songs.data, library.cached …) takes its value as given — use fxData() for song data. An OSC
 * route made with fxRoute and no `dest` gets destFor over S.dests, as the reader does; `fileModes` and `ltcModes`
 * follow the songs, S.tcOutSource and S.tcOutSide unless given (and what derives from them reads what is given).
 */
import { defaultSettings } from '@/settings/settings';
import { normalizeDeckSync } from '@/settings/deckSyncConfig';
import { normalizeAbletonLink } from '@/settings/abletonLinkConfig';
import { normalizeEssentia } from '@/settings/essentiaConfig';
import { DEFAULT_MAPPINGS, isFactoryRoute, parseDmxAddr, parseMidiAddr, routeArgType } from '../routing';
import { parseMidiNoteAddr } from '../routeGate';
import { DEFAULT_ENGINES, type TcEngine } from '../timecode';
import { tcBranchMode } from '../clock';
import { ARTNET_MAX_UNIVERSES } from '../artnet';
import { isTcCable, normalizeSink, tcCableDevice } from '../audioOutput';
import { deriveShowCtx, destForDests, emptyBackup, emptyDecks, emptyIntegrations, emptyMachine, emptyMcp, emptyMemo, emptyNeeds, emptyTimecode } from './derive';
import type { ShowBackup, ShowCtx, ShowEngine, ShowRoute, ShowSong, ShowSongData, ShowTransportApp, ShowVolume } from './types';
import type { TransportCmd } from '@/settings/transportPresets';

export type DeepPartial<T> = T extends readonly (infer U)[] ? U[] : T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T;

/** the fixture's clocks: a fixed Date and performance.now() */
export const FX_NOW = Date.UTC(2026, 9, 17, 19, 0, 0);
export const FX_PERF = 100_000;
export const FX_SONG_ID = 'song_fx0000000001';

/** A set-list song: the fixture's first one unless overridden (give `i`, `id` and `name` for another). */
export function fxSong(over: Partial<ShowSong> = {}): ShowSong {
  return { i: 0, id: FX_SONG_ID, name: 'Song One', dur: 200, tcOffset: '00:00:00:00', channel: 'stereo', tcSide: null, source: 'C:\\Music\\Song One.wav', fingerprint: true, missing: false, loading: false, analyzing: false, ...over };
}

/** A song's data in memory: decoded and analysed, three empty lanes. */
export function fxData(over: Partial<ShowSongData> = {}): ShowSongData {
  return { decoded: true, analysed: true, kfTrackIds: ['kt1', 'kt2', 'kt3'], lyricLines: 0, lyricTiming: null, arranged: false, ...over };
}

let routeSeq = 0;
/** A user route: on, every song, in the set, sending with the playing song; OSC to `target` unless overridden. */
export function fxRoute(over: Partial<ShowRoute> = {}): ShowRoute {
  const kind = over.kind ?? 'OSC';
  const addr = over.addr ?? (kind === 'MIDI' ? 'MIDI CC 20 · ch 1' : kind === 'DMX' ? 'Art-Net U1 · Ch 1' : '/strukture/wall/an_energy');
  const r: ShowRoute = {
    id: `fx_route_${++routeSeq}`, src: 'AN·ENERGY', curve: 'energy', kind, target: 'Wall', addr, on: true, songId: null, argType: 'f', response: false,
    factory: false, inSet: true, active: true, dest: null, sourceMissing: false,
    dmx: kind === 'DMX' ? parseDmxAddr(addr) : null, midi: kind === 'MIDI' ? parseMidiAddr(addr) : null, plugin: null,
    gate: null, override: null, midiNote: kind === 'MIDI' ? parseMidiNoteAddr(addr) : null, ...over,
  };
  if (!('dest' in over)) (r as { dest: ShowRoute['dest'] | undefined }).dest = undefined;
  return r;
}

/** The example routes of a new project (DEFAULT_MAPPINGS), as the reader sees them: the ones that ship on are factory. */
export function factoryRoutes(): ShowRoute[] {
  return DEFAULT_MAPPINGS().map((m) => {
    const r: ShowRoute = {
      id: m.id, src: m.src, curve: m.curve, kind: m.kind, target: m.target, addr: m.addr, on: m.on, songId: m.songId, argType: routeArgType(m), response: false,
      factory: isFactoryRoute(m), inSet: true, active: true, dest: null, sourceMissing: false,
      dmx: m.kind === 'DMX' ? parseDmxAddr(m.addr) : null, midi: m.kind === 'MIDI' ? parseMidiAddr(m.addr) : null, plugin: null,
      gate: null, override: null, midiNote: null,
    };
    (r as { dest: ShowRoute['dest'] | undefined }).dest = undefined;
    return r;
  });
}

/**
 * The eight engine slots of DEFAULT_ENGINES with `patch` per slot, every other one as it ships. `input` and `chases`
 * are left for showCtx to derive (from the source, FOLLOW and S.tcAutoPlay) unless the patch sets them.
 */
export function engines(patch: Record<number, Partial<TcEngine> & { native?: ShowEngine['native']; input?: boolean; chases?: boolean }> = {}): ShowEngine[] {
  return DEFAULT_ENGINES().map((en, i) => ({ i, on: en.on, src: en.src, rate: en.rate, follow: !!en.follow, native: null, ...patch[i] }) as ShowEngine);
}

/** A drive the show writes to: the fixture's C:\ (Windows), 400 GiB free of 953 GiB, holding the home, the show and the system [0.40.0]. */
export function fxVolume(over: Partial<ShowVolume> = {}): ShowVolume {
  return {
    root: 'C:\\', label: 'Windows', kind: 'fixed', present: true, freeBytes: 400 * 1024 ** 3, totalBytes: 953 * 1024 ** 3, roles: ['home', 'project', 'system'],
    paths: { home: 'C:\\Users\\fx\\Documents\\StruKture', project: 'C:\\Shows\\Fixture.struk', system: 'C:\\Users\\fx\\AppData\\Local' }, ...over,
  };
}

/**
 * BACKUP on [0.43.0]: this computer the BACKUP, STANDBY, ARMED and in step with the MAIN, which is LIVE, heard and
 * paired for five minutes — nothing to find but the STANDBY note. `fxBackup({ role: 'live', designation: 'MAIN',
 * peerRole: 'standby', peerArmed: true })` is the MAIN's side of the same pair.
 */
export function fxBackup(over: Partial<ShowBackup> = {}): ShowBackup {
  return {
    ...emptyBackup(), on: true, native: true, role: 'standby', designation: 'BACKUP', watch: 'ok', armed: true, inSync: true, inSyncForSec: 60,
    compat: 'same', versionHere: '0.43.0', versionThere: '0.43.0', buildHere: '160', buildThere: '160', schemaHere: 9, schemaThere: 9,
    paired: true, peerHeard: true, pairedThisSession: true, pairedForSec: 300, listening: true,
    peerRole: 'live', peerPageHz: 60, ownPageHz: 60, revLive: 482, revCopy: 482,
    held: { osc: 12044, dmx: 3120, timecode: 9400, midi: 88 }, ...over,
  };
}

const CMDS: TransportCmd[] = ['play', 'pause', 'stop', 'seek', 'time', 'bpm', 'song', 'layer'];
/** A TRANSPORT app: on, a generic app at 127.0.0.1:9000 sending /strukture/transport/<cmd> for the fixture's song. */
export function fxApp(over: Partial<ShowTransportApp> = {}): ShowTransportApp {
  const addresses = Object.fromEntries(CMDS.map((c) => [c, `/strukture/transport/${c}`])) as Record<TransportCmd, string>;
  return { id: 'fx_app', name: 'App', preset: 'generic', on: true, chase: false, host: '127.0.0.1', hostProblem: '', port: 9000, portText: '9000', perSong: false, streamTime: false, api: false, owned: false, sends: [{ songId: FX_SONG_ID, addresses }], ...over };
}

function freshShow(): ShowCtx {
  const S = defaultSettings();
  const song = fxSong();
  return {
    now: FX_NOW, perf: FX_PERF, deep: false, operator: false, hidden: false, pageStart: FX_NOW - FX_PERF,
    native: true, mac: false, platform: 'Windows', app: 'StruKture 0.39.0 (build 153)', bundledPulseNet: null, hostHas: { oscListSenders: true, fsVolumes: true, machineLoad: true }, failed: {},
    project: { started: true, booted: true, loading: false, path: 'C:\\Shows\\Fixture.struk', name: 'Fixture', dirty: false, savedAt: FX_NOW - 60_000, saveFailure: null },
    songs: { list: [song], present: [], active: 0, act: null, ready: true, playingId: song.id, importing: false, importPending: false, mismatch: null, activeOk: true, midiLearn: '', midiLearnName: '', data: { [song.id]: fxData() } },
    library: { scanned: true, cached: { [song.id]: true }, candidates: { [song.id]: [song.source] }, unreadable: [] },
    transport: { playing: false, rateV: 100, loopOn: false, loopA: null, loopB: null, dur: song.dur ?? 0, deckSyncEngaged: false, stemSolo: null, stemNote: 'full mix', blackout: false, rate: 1, followPitchPercent: null },
    S, ds: normalizeDeckSync(S.deckSync), lk: normalizeAbletonLink(S.abletonLink), es: normalizeEssentia(S.essentia),
    tc: { ...emptyTimecode(), engines: engines() },
    audio: {
      error: '', tcError: '', appliedSink: '', tcAppliedSink: '', canPick: true, devices: [{ id: 'default', name: 'System default output' }, { id: 'spk', name: 'Speakers' }], labelsUnlocked: true,
      outSink: 'default', tcSink: 'default', musicName: 'Speakers', musicIsCable: false, tcCable: null,
    },
    midi: { mapSize: 0, inputs: [], outputs: [], status: 'requesting MIDI access…', started: false, noInput: 'No input — file analysis', tempoBind: '' },
    routes: {
      all: factoryRoutes(), userOn: [], userActive: [], factoryOn: 0, fallbackDest: null, oscTargets: [], artnet: { host: S.dmxHost, port: 6454, problem: '' },
      artnetStats: { frames: 0, lastAt: 0, error: '' }, artnetErrorSeen: null, universes: 1, maxUniverses: ARTNET_MAX_UNIVERSES, streaming: false, apps: [],
    },
    decks: emptyDecks(), integrations: emptyIntegrations(), mcp: emptyMcp(),
    // a minute of readings, nothing found in it
    machine: { ...emptyMachine(), windowMs: 60_000 },
    // BACKUP off (as every show before 0.43.0): showChecks/backup.test.ts sets a pair up with fxBackup()
    backup: { ...emptyBackup(), native: true },
    needs: {
      ...emptyNeeds(), mtcPorts: { inputs: [], outputs: [] }, oscSenders: [], nets: [], peek: { devices: [{ id: 'default', name: 'System default output' }, { id: 'spk', name: 'Speakers' }], defaultName: 'Speakers', named: true }, files: { pass: true, exists: { [song.source]: true } },
      disk: { volumes: [fxVolume()] }, load: { now: 0.12, avg10: 0.15, avg60: 0.14, peak60: 0.4, seconds: 60, cores: 8 },
    },
    memo: emptyMemo(),
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function merge<T>(base: T, over: unknown): T {
  if (!isObj(over) || !isObj(base)) return (over === undefined ? base : over) as T;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = v === undefined ? out[k] : merge(out[k], v);
  return out as T;
}

/** The fields deriveShowCtx (and the fixture) compute: one `over` sets itself wins. */
const DERIVED: [keyof ShowCtx, string][] = [
  ['songs', 'present'], ['songs', 'act'], ['songs', 'importPending'], ['songs', 'mismatch'], ['songs', 'activeOk'],
  ['tc', 'gen'], ['tc', 'chasers'], ['tc', 'chasing'], ['tc', 'chaseRates'], ['tc', 'mtcOn'], ['tc', 'genOut'], ['tc', 'tcOutAny'], ['tc', 'offsetsRead'], ['tc', 'rates'], ['tc', 'deckFollow'], ['tc', 'autoChase'],
  ['tc', 'outSendsNow'], ['tc', 'mtcLoop'], ['tc', 'ltcFeed'],
  ['routes', 'userOn'], ['routes', 'userActive'], ['routes', 'factoryOn'], ['routes', 'fallbackDest'], ['routes', 'oscTargets'],
  ['audio', 'outSink'], ['audio', 'tcSink'], ['audio', 'musicName'], ['audio', 'musicIsCable'], ['audio', 'tcCable'],
];

/** What the host's own error texts are replaced with in nativeSentinels(): no finding may show it. */
export const NATIVE_SENTINEL = 'NATIVE_SENTINEL_X';

/**
 * Every native error / message text a check may read, set to NATIVE_SENTINEL (with the outputs, the LTC device and
 * the senders there to carry them): `showCtx(nativeSentinels(), over)`. Left out — the spec shows them on purpose:
 * the RESOLUME status error (arena-not-connected), useMcp.error (mcp-down) and the save failure's text.
 */
export function nativeSentinels(): DeepPartial<ShowCtx> {
  const x = NATIVE_SENTINEL;
  return {
    tc: {
      out: { engine: 0, timecode: '01:00:00:00', mtc: { state: 'error', sentCount: 0, lastError: x, lastSentAgeMs: null }, artnet: { state: 'error', sentCount: 0, lastError: x, lastSentAgeMs: null } },
      ltc: { message: x },
      nativeLtc: { status: { state: 'error', device: 'Out', deviceType: 'CoreAudio', sampleRate: 48000, outputLatencyMs: 5, channels: 2, channel: 0, error: x, renderedFrames: 0 }, tcDevice: { supported: true, installed: false, error: x } },
    },
    audio: { error: x, tcError: x },
    routes: { artnetStats: { error: x } },
    decks: { link: { error: x }, mix: { status: x }, ess: { status: x } },
    integrations: {
      notch: { live: true, link: { running: false, error: x, notchConnected: false } },
      // UNREAL BRIDGE's native error text [0.41.0]
      unreal: { on: true, live: true, running: false, errorCode: 'listen-failed', error: x },
    },
    mcp: { discoveryError: x },
    needs: { oscSenders: [{ host: '127.0.0.1', port: 9000, msgsSent: 1, lastError: x, lastErrorMs: FX_NOW - 1000 }] },
  };
}

/** A fresh show with the overrides on top, in order (see the module comment). */
export function showCtx(...overs: DeepPartial<ShowCtx>[]): ShowCtx {
  const over = overs.reduce<DeepPartial<ShowCtx>>((a, o) => merge(a, o), {});
  const c = merge(freshShow(), over);
  // the songs indexed as the set list is, the OSC routes given their destination, each song's LTC mode with source FILE
  // and with the LTC source as set — before deriving (tcOutAny reads ltcModes), unless `over` gives them
  c.songs.list = c.songs.list.map((s, i) => ({ ...s, i }));
  c.routes.all = c.routes.all.map((r) => (r.dest === undefined ? { ...r, dest: r.kind === 'OSC' ? destForDests(c.S.dests, r.target) : null } : r));
  const present = c.songs.list.filter((s) => !s.missing);
  const src = c.S.tcOutSource === 'file' || c.S.tcOutSource === 'generate' ? c.S.tcOutSource : 'auto';
  const side = c.S.tcOutSide === 'left' || c.S.tcOutSide === 'right' ? c.S.tcOutSide : 'auto';
  c.tc.fileModes = (over.tc?.fileModes as ShowCtx['tc']['fileModes'] | undefined) ?? Object.fromEntries(present.map((s) => [s.id, tcBranchMode({ source: 'file', side: c.S.tcOutSide }, s.tcSide, false)]));
  c.tc.ltcModes = (over.tc?.ltcModes as ShowCtx['tc']['ltcModes'] | undefined) ?? Object.fromEntries(present.map((s) => [s.id, tcBranchMode({ source: src, side }, s.tcSide, false)]));
  const engineFlags = (over.tc?.engines ?? []).map((en) => ({ input: en.input, chases: en.chases }));
  c.tc.engines = c.tc.engines.map((en) => ({ ...en }));
  deriveShowCtx(c);
  // the outputs as the reader settles them: the sinks from Settings, the music output's name from the peeked list (without
  // one, the system default keeps the name the fixture gives it — the store's), the cable LTC can go to
  const devices = c.needs.peek?.devices ?? c.audio.devices;
  c.audio.outSink = normalizeSink(c.S.outDev);
  c.audio.tcSink = normalizeSink(c.S.tcOutDev);
  c.audio.musicName = c.audio.outSink === 'default' ? (c.needs.peek ? c.needs.peek.defaultName : c.audio.musicName) : devices.find((d) => d.id === c.audio.outSink)?.name ?? '';
  c.audio.musicIsCable = !!c.audio.musicName && isTcCable(c.audio.musicName);
  const cable = c.tc.nltc ? null : tcCableDevice(devices);
  c.audio.tcCable = c.tc.nltc ? (c.tc.nativeTcOut ? { name: c.tc.nativeTcOut.name } : null) : cable ? { id: cable.id, name: cable.name } : null;
  // what `over` set of the derived fields, as it set it
  const o = over as Record<string, Record<string, unknown> | undefined>;
  for (const [slice, key] of DERIVED) {
    const v = o[slice]?.[key];
    if (v !== undefined) (c[slice] as unknown as Record<string, unknown>)[key] = v;
  }
  engineFlags.forEach((f, i) => { const en = c.tc.engines[i]; if (!en) return; if (f.input !== undefined) en.input = f.input; if (f.chases !== undefined) en.chases = f.chases; });
  return c;
}
