/**
 * SHOW CHECK context: the idle defaults of every slice and the derived fields [0.39.0]. Pure — the context reader
 * fills the slices from the stores and calls deriveShowCtx; the test fixture (fixtures.ts) builds a show as a plain
 * object and derives the same way, so a check sees the same shape either way.
 */
import { hostProblem, isSendableHost } from '../oscHost';
import { followable } from '../tcFollow';
import type { OscDest } from '@/settings/settings';
import type { BackupView } from '../backupStore';
import type { BackupStatus } from '../backupProtocol';
import type { ShowAudio, ShowBackup, ShowCtx, ShowDecks, ShowDest, ShowIntegrations, ShowLibrary, ShowMachine, ShowMcp, ShowMemo, ShowMidi, ShowNeeds, ShowOscTarget, ShowProject, ShowRoutes, ShowSongs, ShowTimecode, ShowTransport } from './types';

export const emptyProject = (): ShowProject => ({ started: false, booted: false, loading: false, path: '', name: '', dirty: false, savedAt: 0, saveFailure: null });
export const emptySongs = (): ShowSongs => ({ list: [], present: [], active: 0, act: null, ready: true, playingId: null, importing: false, importPending: false, mismatch: null, activeOk: true, midiLearn: '', midiLearnName: '', data: {} });
export const emptyLibrary = (): ShowLibrary => ({ scanned: false, cached: {}, candidates: {}, unreadable: [] });
export const emptyTransport = (): ShowTransport => ({ playing: false, rateV: 100, loopOn: false, loopA: null, loopB: null, dur: 0, deckSyncEngaged: false, stemSolo: null, stemNote: 'full mix', blackout: false, rate: 1, followPitchPercent: null });
export const emptyTimecode = (): ShowTimecode => ({
  engines: [], gen: -1, chasers: [], chasing: false, chaseRates: [], incomingShowSec: null, chaseLine: '', out: null, mtcOutState: '',
  ltc: { state: '', message: '', captureActive: false, device: '', inputChannels: 0, channel: 1, frameCount: 0, measuredFps: 0, dropFrame: false, smpteRate: '', timecode: '', level: 0, lastPacketAgeMs: null, autoChannel: false, channelLevels: [] },
  nltc: false, nativeLtc: { status: null, tcDevice: null, devices: [] }, nativeTcOut: null, ltcHeard: false, fileModes: {}, ltcModes: {},
  ownMtcPort: '@strukture', ownMtcName: 'StruKture MTC', setupGuide: 'set-up-timecode-out-step-by-step',
  mtcOn: false, genOut: false, tcOutAny: false, offsetsRead: {}, rates: [], deckFollow: false, autoChase: false,
  outSendsNow: false, outErrorSeen: { mtc: null, artnet: null }, mtcLoop: null, ltcFeed: '', health: [],
});
export const emptyAudio = (): ShowAudio => ({
  error: '', tcError: '', appliedSink: '', tcAppliedSink: '', canPick: true, devices: [], labelsUnlocked: false, outSink: 'default', tcSink: 'default', musicName: '', musicIsCable: false, tcCable: null,
});
export const emptyMidi = (): ShowMidi => ({ mapSize: 0, inputs: [], outputs: [], status: '', started: false, noInput: 'No input — file analysis', tempoBind: '' });
// maxUniverses: ARTNET_MAX_UNIVERSES (artnet.ts, which this pure module does not import — the reader sets it from there)
export const emptyRoutes = (): ShowRoutes => ({
  all: [], userOn: [], userActive: [], factoryOn: 0, fallbackDest: null, oscTargets: [], artnet: { host: '', port: 6454, problem: '' },
  artnetStats: { frames: 0, lastAt: 0, error: '' }, artnetErrorSeen: null, universes: 1, maxUniverses: 64, streaming: false, apps: [],
});
export const emptyDecks = (): ShowDecks => ({
  snap: null, snapAgeMs: Infinity, capture: { capturing: false, active: null, status: '', inputChannels: 0, source: '', devices: [] }, liveRunning: false,
  mix: { listening: false, status: '' }, link: { built: null, peers: 0, error: '' }, ess: { available: null, enabled: false, hearing: false, status: '', cpu: 0 }, essSongs: {},
});
/** a plugin bridge that is off */
const emptyBridge = (port: number, beaconPort: number): ShowIntegrations['unreal'] => ({
  on: false, running: false, errorCode: '', error: '', port, address: '', interfaceName: '', category: '',
  beaconOn: false, beaconRunning: false, beaconWaiting: false, beaconPort,
  live: false, paired: false, fake: false, heardAgoSec: Infinity, following: false, applying: false, appliedAgoMs: Infinity, idleMs: 0, idleWhy: '', refusedAgoSec: Infinity, refusedCode: '', missing: [], baked: [],
});
export const emptyIntegrations = (): ShowIntegrations => ({
  arena: { host: '', connected: false, connecting: false, arming: false, statusError: '', live: false, busy: false, catalog: false, arranged: [], deckConflict: '', conflictDeck: '' },
  notch: { live: false, link: null },
  audioSlice: { on: false, port: 0, portOpen: false, reachable: null, lastOscAgeMs: Infinity, keepingUp: true, ourOutput: null },
  oscIn: { prefOn: false, on: false, port: 0, portOpen: false },
  lightact: null,
  lightactApi: null, lightactApiBlocked: [], lightactLock: [],
  // the ports: UNREAL_BRIDGE_DEFAULT_PORT and UNREAL_BEACON_PORT (unrealProtocol.ts, whose values this pure module does not import) [0.41.0]
  unreal: emptyBridge(47930, 47939),
  // BLENDER's (bridgeProduct.ts) [0.72.0]
  blender: emptyBridge(47980, 47989),
  disguise: { connected: false, live: false, liveForMs: 0, oscReceiving: null, follow: 'off', bakeStale: null, bakedSongId: null },
  touchdesigner: { used: false, connected: false, clock: null, clockSource: null, clockElsewhere: {}, stale: [], incomplete: [], notBaked: [], missing: [], timesDiffer: [], strays: [], showRate: null, overlaps: [], gpuHot: null, bindingsOutside: [] },
  // the port: SHOTZ_BRIDGE_DEFAULT_PORT (shotzBridgeProtocol.ts, which this pure module does not import) [0.51.0]
  shotz: { on: false, running: false, errorCode: '', port: 47970, address: '', interfaceName: '', category: '', adapterDown: false },
});
export const emptyMcp = (): ShowMcp => ({ enabled: false, dev: false, running: false, error: '', port: 0, rev: 0, envConfigured: false, envDev: false, discoveryWritten: 0, discoveryError: '' });
export const emptyNeeds = (): ShowNeeds => ({ mtcPorts: null, oscSenders: null, nets: null, peek: null, files: { pass: false, exists: {} }, arenaIssues: null, arenaIssuesStale: false, arenaCatalogMoved: false, disk: null, load: null, timedOut: [] });
export const emptyMemo = (): ShowMemo => ({ ltcFrames: null, ltcStillMs: 0 });
/** nothing measured: no window, no pauses, the capture and LTC out loads not measured (−1) [0.40.0] */
export const emptyMachine = (): ShowMachine => ({
  windowMs: 0, streamedMs: 0, slowMs: 0, pauses: [], longestMs: 0, rateSkips: [], host: { samples: 0, medianMs: 0, p95Ms: 0, maxMs: 0, tcSlowShare: 0 }, oscInDropped: 0,
  capture: { running: false, juce: false, device: '', load: -1, sinceMs: 0, gaps: 0, overflows: 0, xruns: 0 }, ltcOut: { load: -1, xruns: 0 }, essDroppedSec: 0,
  gateEdges: { late: 0, skipped: 0, longestMs: 0 },
  heavy: [], sendIntervalMs: 66,
});

/**
 * BACKUP off: every BACKUP check stands down, no other check stands down for it [0.43.0]. The port is
 * BACKUP_DEFAULT_TCP_PORT (backupProtocol.ts, whose values this pure module does not import).
 */
export const emptyBackup = (): ShowBackup => ({
  on: false, native: false, role: 'off', designation: 'MAIN', watch: 'none', veto: '', cause: '', armed: false, armWhyNot: '', inSync: false, inSyncForSec: 0,
  compat: 'unknown', versionHere: '', versionThere: '', buildHere: '', buildThere: '', schemaHere: 0, schemaThere: null,
  paired: false, peerHeard: false, peerSilentSec: null, pairedThisSession: false, pairedForSec: null, refusal: '',
  listening: false, listenCode: '', tcpPort: 47950, publicAdapters: [], publicNetwork: false,
  peerRole: '', peerArmed: false, peerPlaying: false, peerNotArmedWhy: '', peerPageHz: null, peerPageHidden: false, ownPageHz: 0,
  revLive: 0, revCopy: 0, behindSec: 0, songsMissing: 0, bytesToGo: 0, analysisDiffers: 0,
  twoLive: false, nobodyLive: false, lastTakeover: null, held: { osc: 0, dmx: 0, timecode: 0, midi: 0 },
  noWitness: false, localOutputs: [], machineIface: null,
});

/** what the reader adds to the BACKUP view: this app's versions, the page's frame rate, the machine overlay's adapter, the local outputs */
export interface BackupReadExtras {
  now: number; versionHere: string; buildHere: string; schemaHere: number; ownPageHz: number; machineIface: string | null; localOutputs: string[];
}

/** the takeovers a STANDBY makes by itself: SHOW CHECK asks for an ACKNOWLEDGE of these (a TAKE OVER or a RECLAIM is the operator's own) */
const SELF_TAKEOVER: ReadonlySet<string> = new Set(['quiet', 'page', 'showLost', 'link', 'bye']);
/** a witness counts when heard in the last minute [X17] */
const WITNESS_MS = 60000;
/** never an independent witness [X17]: the other computer's beacon, Ableton Link, and a StruKture's own DJ Link keep-alive */
const NOT_WITNESS: ReadonlySet<string> = new Set(['beacon', 'link', 'djlink-strukture']);

/**
 * The adapters Windows files as Public that keep the heartbeat out (SHOW CHECK's backup-not-listening, Settings ›
 * BACKUP › Listening): each one whose own paths to the other computer pass no heartbeat — all QUIET, one that never
 * carried included (native keeps that one in the list from a Public adapter only, R3-N2) — **while the other computer
 * is heard on another path** (one OK path on another adapter) **or through the pair's TCP session** [0.45.0]. Only then is the Public network the difference; when the
 * other computer is heard on no path at all (it is off, or its cable out), the Public one is not blamed: not paired and
 * peer-silent speak, and not paired names a Public network as a possible cause (publicNetwork). A Public network with
 * StruKture allowed on it passes the heartbeat and is never named, one that carries no path does not carry the pair, and
 * a path quiet on another network says nothing of it.
 */
export function publicBlocking(st: Pick<BackupStatus, 'publicAdapters' | 'peer' | 'session' | 'limitMs'>): string[] {
  const pub = new Set(st.publicAdapters ?? []);
  const nameOf = (p: { adapter?: string; local: string }) => p.adapter || p.local;
  const paths = st.peer?.paths ?? [];
  const own = paths.filter((p) => !!nameOf(p) && (pub.has(nameOf(p)) || pub.has(p.local)));
  // [0.45.0] the pair's TCP session heard within the limit is the other computer heard too: a lone Public network that
  // passes the session (it dials out) but keeps the heartbeat out is that network's fault — before, nothing was named
  const tcpHeard = !!st.session?.up && st.peer?.tcpAgoMs != null && st.peer.tcpAgoMs < (st.limitMs || 3000);
  return [...new Set(own.map(nameOf))].filter((n) => !own.some((p) => nameOf(p) === n && p.state === 'ok')
    // the session counts only while every path is a Public one's: a quiet path on a Private network says the Public one
    // is not the difference
    && ((tcpHeard && paths.every((p) => own.includes(p))) || paths.some((p) => p.state === 'ok' && nameOf(p) !== n)));
}

/**
 * Why the STANDBY the LIVE computer hears is not armed, from what it reported (its armWhyNot stays on its own side):
 * its page, the versions, the new show it waits to copy, the copy, its transport — else not in step for 10 s yet.
 */
function peerNotArmedWhy(st: NonNullable<BackupView['status']>): string {
  const p = st.peer;
  if (!p || p.armed) return '';
  const r = p.readiness;
  if (p.pageHz > 0 && p.pageHz < 10) return 'page';
  if (st.compat === 'refused') return 'versions';
  if (r?.waitingFull) return 'waiting';
  if (r && (r.files.left > 0 || !r.complete)) return 'copying';
  if (r && !r.locked) return 'transport';
  return 'not-in-sync';
}

/**
 * The BACKUP slice from the BACKUP view (backupStore), as plain data: no token, no address, no name of the other
 * computer. BACKUP off (or no status yet) reads as emptyBackup with only the versions and the frame rate filled.
 */
export function deriveBackup(v: Pick<BackupView, 'native' | 'enabled' | 'status' | 'ownReadiness' | 'refusal' | 'behindSinceMs' | 'held'>, x: BackupReadExtras): ShowBackup {
  const out: ShowBackup = { ...emptyBackup(), native: v.native, versionHere: x.versionHere, buildHere: x.buildHere, schemaHere: x.schemaHere, ownPageHz: x.ownPageHz, machineIface: x.machineIface };
  const st = v.status;
  // X19's listen (the first switch-on's 3 s, every output as it was) reads as BACKUP still off
  if (!st || !st.enabled || !v.enabled || st.role === 'listen') return out;
  const p = st.peer;
  const role = st.role;
  const standby = role !== 'live';
  const r = standby ? v.ownReadiness : p?.readiness ?? null;
  const t = st.lastTakeover;
  return {
    ...out, on: true, role, designation: st.designation,
    watch: st.watch, veto: st.veto, cause: st.cause, armed: st.armed, armWhyNot: String(st.armWhyNot ?? ''), inSync: st.inSync, inSyncForSec: Math.floor((st.inSyncForMs ?? 0) / 1000),
    compat: st.compat, versionThere: p?.version ?? '', buildThere: p?.build ?? '', schemaThere: p?.sch ?? null,
    paired: !!st.session?.up && !!p?.paired, peerHeard: !!p?.heard,
    peerSilentSec: p && !p.heard && p.heardAgoMs != null ? Math.round(p.heardAgoMs / 100) / 10 : null,
    pairedThisSession: !!p?.paired || !!st.session?.up || st.session?.sinceMs != null,
    pairedForSec: st.session?.up && st.session.sinceMs != null ? Math.max(0, (x.now - st.session.sinceMs) / 1000) : null,
    refusal: v.refusal, listening: (st.listening ?? []).length > 0 && !st.listenCode, listenCode: st.listenCode ?? '', tcpPort: st.tcpPort || 47950,
    publicAdapters: publicBlocking(st), publicNetwork: (st.publicAdapters ?? []).length > 0,
    peerRole: p?.role ?? '', peerArmed: !!p?.armed, peerPlaying: !!p?.playing, peerNotArmedWhy: standby ? '' : peerNotArmedWhy(st),
    peerPageHz: p?.heard ? p.pageHz : null, peerPageHidden: !!p?.pageHidden,
    revLive: st.mirror?.rev ?? 0, revCopy: standby ? st.mirror?.appliedRev ?? 0 : r?.appliedRev ?? 0,
    behindSec: standby && v.behindSinceMs != null ? Math.max(0, (x.now - v.behindSinceMs) / 1000) : 0,
    songsMissing: r ? Math.max(0, r.songs - r.songsReady) : 0, bytesToGo: r?.files.bytesLeft ?? 0, analysisDiffers: r?.analysisDiffers.length ?? 0,
    twoLive: role === 'live' && !!p?.heard && p.role === 'live',
    nobodyLive: standby && (role === 'ambiguous' || (!!p?.heard && p.role !== 'live')),
    lastTakeover: t && role === 'live' && t.epoch === st.epoch && SELF_TAKEOVER.has(t.cause) ? { atWallMs: t.atWallMs, cause: t.cause } : null,
    held: { osc: v.held.osc, dmx: v.held.dmx, timecode: v.held.timecode, midi: v.held.midi },
    noWitness: role === 'standby' && st.armed && !(st.witness?.sources ?? []).some((s) => !s.isPeer && !NOT_WITNESS.has(s.kind) && s.ageMs < WITNESS_MS),
    localOutputs: [...x.localOutputs],
  };
}

/**
 * What leaves this computer on its own cables (§4.2 backup-local-outputs): the music (a song with audio), LTC out on a
 * sound card, MIDI over USB (a MIDI route, CUE OUT's notes, or MTC out on a MIDI port). Software cannot silence them on a computer that
 * lost only its network.
 */
export function backupLocalOutputs(c: Pick<ShowCtx, 'native' | 'songs' | 'S' | 'routes' | 'tc'>): string[] {
  return [
    c.songs.present.length > 0 && 'music',
    !!c.S.tcOutOn && 'ltc-card',
    (c.routes.userOn.some((r) => r.kind === 'MIDI') || c.S.cueMidiOn || (c.native && c.tc.mtcOn)) && 'midi-usb',
  ].filter((x): x is string => typeof x === 'string');
}

/** destFor(target) over a destination list: the enabled, sendable destination whose name matches, else the first one (byName false). */
export function destForDests(dests: readonly OscDest[], target: string): ShowDest | null {
  const live = dests.filter((d) => d.on && isSendableHost(d.host));
  const t = target.toLowerCase();
  const byName = live.find((d) => d.name.toLowerCase().includes(t) || t.includes(d.name.toLowerCase().split(' ')[0]));
  const d = byName || live[0];
  return d ? { host: d.host, port: Number(d.port) || 9000, name: d.name, byName: !!byName } : null;
}

const unique = <T,>(xs: readonly T[]): T[] => [...new Set(xs)];
const INPUT = /^(Generator|Off|External CHOP)$/;

/** present, the highlighted song, and whether it is the one that plays (active-song-not-loaded's condition, computed first). */
export function deriveSongs(songs: ShowSongs): void {
  songs.present = songs.list.filter((s) => !s.missing && !s.filler);
  songs.act = songs.list[songs.active] ?? null;
  const act = songs.act;
  const held = songs.list.some((s) => s.id === songs.playingId);
  // the first song into an empty set list is highlighted at once and made active only after its fingerprint, library
  // restore and analysis (importQueue, with no overlay): until then E holds no song, and that is no failure
  songs.importPending = !!act && songs.importing && songs.list.length === 1 && !held && !!songs.data[act.id]?.decoded;
  songs.mismatch = null;
  // (a FILLER [0.58.0] highlighted and not running is idle, not a song that failed to load)
  if (songs.ready && act && !act.missing && !act.filler && !act.loading && !songs.importPending && songs.playingId !== act.id) {
    const d = songs.data[act.id];
    // a decode that is tried and fails marks the song ⚠ NO AUDIO (loadSongAudio): not decoded here means never tried
    const reason = d?.decoded ? (d.analysed ? 'not-loaded' : 'analysis') : act.source ? 'not-loaded' : 'no-file';
    songs.mismatch = { reason, songId: act.id, name: act.name, playingName: songs.list.find((s) => s.id === songs.playingId)?.name ?? 'no song' };
  }
  songs.activeOk = !songs.mismatch;
}

/** a virtual MIDI cable's port by its driver's name: what is sent out on it comes back in on the input of that name */
const MIDI_CABLE = /loopmidi|loopbe|\biac\b|midi ?yoke|virtual/i;

/** The LTC decoder's message as a state (TimecodeEngineManager.cpp's texts: frames read, none yet, unreadable, silent). */
function ltcFeedOf(ltc: ShowTimecode['ltc']): ShowTimecode['ltcFeed'] {
  if (/but no LTC frames yet/.test(ltc.message)) return 'waiting';
  if (/present but unreadable/.test(ltc.message)) return 'unreadable';
  if (/\(silent\)/.test(ltc.message)) return 'silent';
  return ltc.state === 'online' ? 'reading' : '';
}

/**
 * The engines' input / chase flags (isInputEngine, followable(effectiveEngine)) and every timecode switch the checks
 * share (§3.0). `tc.ltcModes` (the reader's tcBranchMode per song) is read, not made, here.
 */
export function deriveTimecode(c: Pick<ShowCtx, 'native' | 'S' | 'ds' | 'tc' | 'songs' | 'transport'>): void {
  const { S, ds, tc, native, songs } = c;
  for (const en of tc.engines) {
    en.input = !INPUT.test(en.src);
    en.chases = followable({ on: en.on, src: en.src, follow: en.follow || (!!S.tcAutoPlay && en.input) });
  }
  tc.gen = tc.engines.findIndex((en) => en.on && en.src === 'Generator');
  tc.chasers = tc.engines.filter((en) => en.chases).map((en) => en.i);
  tc.chasing = native && tc.chasers.length > 0;
  tc.chaseRates = unique(tc.chasers.map((i) => tc.engines.find((en) => en.i === i)?.rate || S.fps));
  tc.mtcOn = !!S.mtcOut && S.mtcOut !== 'None';
  tc.genOut = native && tc.gen >= 0 && (tc.mtcOn || (!!S.anTcOut && hostProblem(S.anHost) === '') || (tc.nltc && !!S.tcOutOn));
  // the page's LTC carries a song's TC offset only where it generates (clock.ts tcBranchMode): a file's own side does not
  const pageLtc = !!S.tcOutOn && !tc.nltc;
  const generated = (id: string) => pageLtc && tc.ltcModes[id] === 'generate';
  tc.offsetsRead = Object.fromEntries(songs.present.map((s) => [s.id, tc.chasing || tc.genOut || generated(s.id)]));
  tc.tcOutAny = tc.genOut || songs.present.some((s) => generated(s.id));
  tc.rates = unique([...(tc.tcOutAny ? [S.fps] : []), ...(tc.chasing ? tc.chaseRates : [])]);
  tc.deckFollow = native && ds.follow && (ds.on || ds.mix);
  tc.autoChase = tc.chasing || tc.deckFollow;
  // SILENT (tcHold false) sends nothing while stopped (TimecodeEngineManager.cpp, the outputs under HOLD / SILENT)
  tc.outSendsNow = native && tc.gen >= 0 && (c.transport.playing || S.tcHold !== false);
  // MTC in and out on one port: by name alone that is a loop only for a virtual cable — a hardware interface's IN and OUT share it
  const mtcIn = S.mtcIn && S.mtcIn !== 'None' ? S.mtcIn : '';
  const own = (name: string) => name.toLowerCase() === tc.ownMtcName.toLowerCase();
  const onePort = tc.mtcOn && !!mtcIn && (S.mtcOut === tc.ownMtcPort ? own(mtcIn) : mtcIn === S.mtcOut);
  tc.mtcLoop = onePort ? { port: mtcIn, kind: own(mtcIn) ? 'own' : MIDI_CABLE.test(mtcIn) ? 'cable' : 'unknown' } : null;
  tc.ltcFeed = ltcFeedOf(tc.ltc);
}

/** The user's routes (factory ones left out), the realtime lanes' destination and every OSC receiver the show sends to (§3.0 oscTargets). */
export function deriveRoutes(c: Pick<ShowCtx, 'S' | 'routes'>): void {
  const { S, routes } = c;
  routes.userOn = routes.all.filter((r) => r.on && !r.factory && r.inSet);
  routes.userActive = routes.userOn.filter((r) => r.active);
  routes.factoryOn = routes.all.filter((r) => r.on && r.factory).length;
  routes.fallbackDest = destForDests(S.dests, '');
  const targets = new Map<string, ShowOscTarget>();
  const destPort = (name: string, port: number) => S.dests.find((d) => d.on && d.name === name)?.port ?? String(port);
  const add = (t: Omit<ShowOscTarget, 'key' | 'routes' | 'realtime'> & { routes?: number; realtime?: boolean }) => {
    const key = `${t.host}:${t.port}`;
    const cur = targets.get(key);
    if (!cur) { targets.set(key, { key, routes: 0, realtime: false, ...t }); return targets.get(key)!; }
    if (t.dest) cur.dest = true;
    if (t.appId && !cur.appId) cur.appId = t.appId;
    return cur;
  };
  for (const r of routes.userOn) {
    if (r.kind !== 'OSC' || !r.dest) continue;
    add({ name: r.dest.name, host: r.dest.host, port: r.dest.port, portText: destPort(r.dest.name, r.dest.port), dest: true, appId: null }).routes += 1;
  }
  if (S.natOsc && routes.fallbackDest) {
    const d = routes.fallbackDest;
    add({ name: d.name, host: d.host, port: d.port, portText: destPort(d.name, d.port), dest: true, appId: null }).realtime = true;
  }
  for (const a of routes.apps) {
    if (!a.on || a.chase || a.api || a.hostProblem !== '') continue;
    add({ name: a.name, host: a.host.trim(), port: a.port, portText: a.portText, dest: false, appId: a.id });
  }
  routes.oscTargets = [...targets.values()];
}

/** Every derived field, from the slices as read. */
export function deriveShowCtx(c: ShowCtx): void {
  deriveSongs(c.songs);
  deriveTimecode(c);
  deriveRoutes(c);
}
