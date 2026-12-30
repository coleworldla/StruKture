/**
 * SHOW CHECK's context reader [0.39.0] — the only code of SHOW CHECK that reads stores or asks the host. Every module
 * is imported inside its slice, and every slice runs in its own try/catch: one that throws is listed in `failed` and
 * left at its idle defaults, and the checks that read it say NOT CHECKED. It only reads: no settings write, nothing
 * marked unsaved, no song data created (allSongData, never songDataFor), MIDI never started, no device opened. The one
 * thing it keeps is SHOW CHECK's own link to the BACKUP store [0.43.0] (linkBackup).
 *
 * fetchNeeds does the slower reads the gated-in checks asked for — each with its own timeout, a TTL cache (a deep run
 * bypasses it) and in-flight reuse (a call still pending from an earlier run is awaited, never sent again) — under one
 * budget for the run. A read that fails or does not answer in time stays null: NOT CHECKED, never a pass.
 */
import type { BridgeLinkState } from './bridgeLink';
import type { UnrealBridgePrefs } from './unrealBridge';
import type { AsyncNeed, ErrorSeen, ShowBridge, ShowCtx, ShowDest, ShowRoute, ShowTransportApp, SliceKey } from './showChecks/types';
import type { TransportCmd } from '@/settings/transportPresets';

/** Date ms this page started: a LOG line older than it was restored from the previous session */
const PAGE_START = Date.now() - (typeof performance !== 'undefined' ? performance.now() : 0);

export interface ReadOpts { deep: boolean; operator: boolean; hidden: boolean }

const CMDS: TransportCmd[] = ['play', 'pause', 'stop', 'seek', 'time', 'bpm', 'song', 'layer'];
const ESS_CURVE = /^(ess|deckess):/;
/** Settings' LTC source and Timecode side as tcConfig (audioOutput.ts) hands them to the clock */
const ltcSource = (v: string | undefined): 'auto' | 'file' | 'generate' => (v === 'file' || v === 'generate' ? v : 'auto');
const ltcSide = (v: string | undefined): 'auto' | 'left' | 'right' => (v === 'left' || v === 'right' ? v : 'auto');

/** Read every slice. `memo` = the runner's samples from the runs before (the native LTC frame counter). */
export async function readShowContext(opts: ReadOpts, memo: ShowCtx['memo']['ltcFrames'] = null): Promise<ShowCtx> {
  const derive = await import('./showChecks/derive');
  const { isNative, hasNativeFunction } = await import('@/bridge/juce');
  const { defaultSettings } = await import('@/settings/settings');
  const { normalizeDeckSync } = await import('@/settings/deckSyncConfig');
  const { normalizeAbletonLink } = await import('@/settings/abletonLinkConfig');
  const { normalizeEssentia } = await import('@/settings/essentiaConfig');
  const S0 = defaultSettings();
  const c: ShowCtx = {
    now: Date.now(), perf: performance.now(), deep: opts.deep, operator: opts.operator, hidden: opts.hidden, pageStart: PAGE_START,
    native: isNative(), mac: false, platform: '', app: '', bundledPulseNet: null,
    // an older host has neither fsVolumes nor machineLoad: the drive and load checks are not applicable there [0.40.0]
    hostHas: { oscListSenders: isNative() && hasNativeFunction('oscListSenders'), fsVolumes: isNative() && hasNativeFunction('fsVolumes'), machineLoad: isNative() && hasNativeFunction('machineLoad') },
    failed: {},
    project: derive.emptyProject(), songs: derive.emptySongs(), library: derive.emptyLibrary(), transport: derive.emptyTransport(),
    S: S0, ds: normalizeDeckSync(S0.deckSync), lk: normalizeAbletonLink(S0.abletonLink), es: normalizeEssentia(S0.essentia),
    tc: derive.emptyTimecode(), audio: derive.emptyAudio(), midi: derive.emptyMidi(), routes: derive.emptyRoutes(), decks: derive.emptyDecks(),
    integrations: derive.emptyIntegrations(), mcp: derive.emptyMcp(), machine: derive.emptyMachine(), backup: derive.emptyBackup(), needs: derive.emptyNeeds(), memo: { ltcFrames: memo, ltcStillMs: 0 },
  };
  try {
    const [{ versionLine, useAppInfo }, { isMacHost }] = await Promise.all([import('./appInfo'), import('./timecode')]);
    c.app = versionLine(); c.platform = useAppInfo.getState().platform; c.mac = isMacHost();
    c.bundledPulseNet = useAppInfo.getState().bundledPulseNet;
  } catch { /* the About fields are for the report only */ }
  // in this order: the songs' activeOk feeds the routes' sourceMissing, the routes decide what the decks slice reads
  await slice(c, 'settings', () => readSettings(c));
  await slice(c, 'project', () => readProject(c));
  await slice(c, 'songs', () => readSongs(c));
  await slice(c, 'library', () => readLibrary(c));
  await slice(c, 'transport', () => readTransport(c));
  await slice(c, 'timecode', () => readTimecode(c));
  await slice(c, 'audio', () => readAudio(c));
  await slice(c, 'midi', () => readMidi(c));
  await slice(c, 'routes', () => readRoutes(c));
  await slice(c, 'decks', () => readDecks(c));
  // this computer's readings (machine health) [0.40.0]
  await slice(c, 'machine', async () => { const m = await import('./machineContext'); await m.readMachineSlice(c); });
  await slice(c, 'integrations', () => readIntegrations(c));
  await slice(c, 'mcp', () => readMcp(c));
  // BACKUP STRUKTURE [0.43.0]: last (its local outputs read the songs, settings, routes and timecode), as one of this
  // computer's readings — a BACKUP read that throws leaves the BACKUP checks NOT CHECKED with the machine ones
  await slice(c, 'machine', () => readBackup(c));
  return c;
}

async function slice(c: ShowCtx, key: SliceKey, read: () => Promise<void>): Promise<void> {
  try { await read(); } catch (e) { c.failed[key] = (e as Error)?.message || String(e); }
}

async function readSettings(c: ShowCtx): Promise<void> {
  const [{ useSettings }, { normalizeDeckSync }, { normalizeAbletonLink }, { normalizeEssentia }] = await Promise.all([
    import('@/settings/settings'), import('@/settings/deckSyncConfig'), import('@/settings/abletonLinkConfig'), import('@/settings/essentiaConfig'),
  ]);
  const S = useSettings.getState().set;
  c.S = S;
  c.ds = normalizeDeckSync(S.deckSync);
  c.lk = normalizeAbletonLink(S.abletonLink);
  c.es = normalizeEssentia(S.essentia);
}

async function readProject(c: ShowCtx): Promise<void> {
  const { useProject } = await import('./projectStore');
  const P = useProject.getState();
  // the store keeps the failure until a good save: LOG › CLEAR, or 500 newer LOG lines, must not make a failed save pass
  const saveFailure = P.lastSaveErrorAt > 0 ? { at: P.lastSaveErrorAt, reason: P.lastSaveError.slice(0, 80) } : null;
  c.project = { started: P.started, booted: P.booted, loading: P.loading, path: P.path, name: P.name, dirty: P.dirty, savedAt: P.savedAt, saveFailure };
}

async function readSongs(c: ShowCtx): Promise<void> {
  const [{ useApp }, { E, allSongData }, { songChannel }, { tcSideFor }, { midiName }, { useImport }, derive, { lyricsVoiceTiming }] = await Promise.all([
    import('@/store/app'), import('./state'), import('./channel'), import('./clock'), import('./midi'), import('./importQueue'), import('./showChecks/derive'), import('./lyricsTypes'),
  ]);
  const A = useApp.getState();
  const importing = useImport.getState().running;
  const all = allSongData();
  const data: ShowCtx['songs']['data'] = {};
  const list = A.songs.map((s, i) => {
    const d = all.get(s.id);
    if (d) {
      const r = d.resolume;
      data[s.id] = {
        decoded: !!d.buffer, analysed: !!d.analysis, kfTrackIds: d.kfTracks.map((t) => t.id), lyricLines: d.lyrics?.lines?.length ?? 0,
        lyricTiming: d.lyrics?.lines?.length ? lyricsVoiceTiming(d.lyrics) : null,
        arranged: !!r && (r.placements.length > 0 || r.effectWindows.length > 0 || r.bindings.some((b) => b.trackIds.some((t) => d.kfTracks.some((k) => k.id === t)))),
      };
    }
    const channel = songChannel(s);
    // only the import queue sets RUNNING…, and an import that failed mid-analysis leaves it behind: it holds while one runs
    const analyzing = importing && s.jobs?.analyze === 'RUNNING…';
    return { i, id: s.id, name: s.name, dur: s.dur, tcOffset: s.tcOffset || '', channel, tcSide: tcSideFor(channel), source: s.source || '', fingerprint: !!s.fingerprint, missing: !!s.missing, loading: !!s.loading, analyzing, ...(s.filler ? { filler: true } : {}), ...(s.dj?.title ? { djLinked: true } : {}) };
  });
  c.songs = { ...derive.emptySongs(), list, active: A.activeSong, ready: A.ready, playingId: E.songId || null, importing, midiLearn: A.midiLearn ?? '', midiLearnName: A.midiLearn ? midiName(A.midiLearn) : '', data, fillers: await readFillers() };
  derive.deriveSongs(c.songs);
}

/** FILLER slots [0.58.0]: what starting each one changes on the outputs (its routes, its keyed lanes a route reads, its cue, its moods). */
async function readFillers(): Promise<NonNullable<ShowCtx['songs']['fillers']>> {
  const [{ useApp }, { allSongData }, { mappings, compiledGateOf }, { useSettings }, { fillerCueAddress }, { sendsOverApi, songAddressToken }, { defaultFillerIndex }, { matchOf }] = await Promise.all([
    import('@/store/app'), import('./state'), import('./routing'), import('@/settings/settings'), import('./transportOut'), import('@/settings/transportPresets'), import('./fillers'), import('./lightactApiStore'),
  ]);
  const songs = useApp.getState().songs;
  const all = allSongData();
  const routes = mappings().filter((m) => m.on);
  const apps = (useSettings.getState().set.transportApps || []).filter((a) => a.on);
  const def = defaultFillerIndex(songs);
  return songs.flatMap((s, i) => {
    if (!s.filler) return [];
    const own = routes.filter((m) => m.songId === s.id);
    const keyed = new Set((all.get(s.id)?.kfTracks ?? []).filter((t) => t.keys.length > 0).map((t) => `kf:${t.id}`));
    const sending = new Set(routes.filter((m) => keyed.has(m.curve) && (m.songId === s.id || !m.songId)).map((m) => m.curve));
    const token = songAddressToken(s.name);
    // a LightAct row set to API plays the filler's own timeline: with no project open there it is not known whether it has one
    const apiPlays = (a: (typeof apps)[number]) => { const m = matchOf(a, s.id); return !a.chase && (!m || !!m.timeline); };
    const cueApps = apps.filter((a) => sendsOverApi(a) ? apiPlays(a) : (!a.chase || a.songAddr?.[s.id]?.play !== undefined) && fillerCueAddress(a, s.id, 'play', token).startsWith('/')).map((a) => a.name.trim() || 'an app');
    return [{
      i, id: s.id, name: s.name, isDefault: i === def, routesOn: own.length, lanesSending: sending.size, cueApps,
      // (BEAT GATES on the song's grid: a filler has no song clock — its DECK· gates keep their deck)
      moods: Object.keys(s.filler.moods ?? {}).length, songGates: own.filter((m) => { const cg = compiledGateOf(m); return !!cg?.trigger && cg.clock.kind === 'song'; }).length,
    }];
  });
}

export async function readLibrary(c: ShowCtx): Promise<void> {
  const [{ useLibrary, audioCacheFor, songEntry, heldBackFor, unreadableRecords }, { AN_CACHE_V, audioPathsOf }, { useApp }] = await Promise.all([import('./libraryStore'), import('./library'), import('@/store/app')]);
  const L = useLibrary.getState();
  const cached: Record<string, boolean> = {};
  const candidates: Record<string, string[]> = {};
  const songs = useApp.getState().songs;
  for (const s of songs) {
    // the song's own record — its id and its fingerprint (songIdentity.ts rule 3): one of other audio under the same id
    // (an older build's relink) has neither its analysis nor its file
    const e = songEntry(s.id);
    cached[s.id] = e?.record.analysisCache?.v === AN_CACHE_V;
    // the paths loadSongAudio tries: the song's own, its music-channel cache, the library's last known location and its copy
    candidates[s.id] = [...new Set([s.source, audioCacheFor(s)?.path, ...(e ? audioPathsOf(e) : [])].filter((p): p is string => !!p))];
  }
  // each file the scan could not read, and the set songs it holds back (heldBackFor: no record, and it may be theirs)
  const held = new Map(songs.filter((s) => s.fingerprint).map((s) => [s.id, heldBackFor(s.id)] as const));
  const unreadable = unreadableRecords().map((u) => ({ path: u.recordPath, dir: u.dir, reason: u.reason, root: !!u.root, songs: songs.filter((s) => held.get(s.id)?.includes(u)).map((s) => s.id) }));
  c.library = { scanned: L.scannedAt > 0, cached, candidates, unreadable };
}

async function readTransport(c: ShowCtx): Promise<void> {
  const [{ useTransport, rate }, { deckSyncEngaged }, { useStems, stemSoloNote }, { isBlackout }, { E, allSongData }, { useDeckSync }] = await Promise.all([
    import('./clock'), import('./deckSyncState'), import('./stems'), import('./perform'), import('./state'), import('./deckSync'),
  ]);
  const T = useTransport.getState();
  const solo = useStems.getState().solo;
  // stemSoloNote looks the playing song's stems up with songDataFor: only where its data exists, so nothing is made
  const stemNote = !E.songId || allSongData().has(E.songId) ? stemSoloNote() : solo ? `preview: ${solo} · filtered approximation` : 'full mix';
  const engaged = deckSyncEngaged();
  // the followed deck's pitch while DECK SYNC drives the transport (DECK SYNC's re-seeks follow from it) [0.40.0]
  const D = useDeckSync.getState();
  const followPitchPercent = engaged ? (D.snap?.decks?.find((d) => d.player === D.following)?.pitchPercent ?? null) : null;
  c.transport = {
    playing: T.playing, rateV: T.rateV, loopOn: T.loopOn, loopA: T.loopA, loopB: T.loopB, dur: T.dur, deckSyncEngaged: engaged, stemSolo: solo, stemNote, blackout: isBlackout(),
    rate: rate(), followPitchPercent,
  };
}

async function readTimecode(c: ShowCtx): Promise<void> {
  const [tcm, { useLtcStatus }, nl, { ltcHeardWarning, nativeLtcHeardWarning }, { tcBranchMode }, derive, tch] = await Promise.all([
    import('./timecode'), import('./ltcStatus'), import('./nativeLtc'), import('@/settings/settings'), import('./clock'), import('./showChecks/derive'), import('./tcHealth'),
  ]);
  const T = tcm.useTimecode.getState();
  const S = c.S;
  const N = nl.useNativeLtc.getState();
  const ltc = useLtcStatus.getState().ltc;
  const nltc = c.native && nl.nativeLtcMode();
  c.tc = {
    ...derive.emptyTimecode(),
    engines: T.engines.slice(0, tcm.TC_ENGINE_COUNT).map((en, i) => ({ i, on: !!en.on, src: en.src, rate: en.rate, follow: !!en.follow, input: false, chases: false, native: T.native[i] ? { ...T.native[i]! } : null })),
    out: T.out ? { engine: T.out.engine, timecode: T.out.timecode, mtc: T.out.mtc ? { ...T.out.mtc } : null, artnet: T.out.artnet ? { ...T.out.artnet } : null } : null,
    mtcOutState: T.outServices?.mtc ?? '',
    incomingShowSec: tcm.incomingShowSec(),
    chaseLine: tcm.tcChaseLine(),
    ltc: { ...ltc, channelLevels: [...ltc.channelLevels] },
    nltc,
    nativeLtc: { status: N.status ? { ...N.status } : null, tcDevice: N.tcDevice ? { ...N.tcDevice } : null, devices: N.devices.map((d) => ({ ...d })) },
    nativeTcOut: nl.nativeTcOut(),
    ltcHeard: !!S.tcOutOn && (nltc ? nativeLtcHeardWarning(S) !== '' : ltcHeardWarning(S) !== ''),
    fileModes: Object.fromEntries(c.songs.present.map((s) => [s.id, tcBranchMode({ source: 'file', side: S.tcOutSide }, s.tcSide, false)])),
    // as tcConfig hands them to the clock (audioOutput.ts)
    ltcModes: Object.fromEntries(c.songs.present.map((s) => [s.id, tcBranchMode({ source: ltcSource(S.tcOutSource), side: ltcSide(S.tcOutSide) }, s.tcSide, false)])),
    ownMtcPort: tcm.OWN_MTC_PORT, ownMtcName: tcm.OWN_MTC_NAME, setupGuide: tcm.TC_SETUP_GUIDE,
  };
  derive.deriveTimecode(c);
  // each output's IN SYNC dot, read passively (never moves the dots' own memory) [0.40.0]
  c.tc.health = tch.tcHealthSummary(c.perf);
  const out = c.tc.gen >= 0 ? c.tc.out : null;
  const anTarget = `${(S.anHost ?? '').trim()}:${Number(S.anPort) || 6454}`;
  // where the Art-Net service sends now (its configure rounds and clamps the port): the target set here once a configure
  // applied it — that configure sent a locate there, even under SILENT — else the one it still sends to
  const an = T.outServices?.artnet;
  const anPort = Math.min(65535, Math.max(1, Math.round(Number(S.anPort) || 6454)));
  const anSentTo = !an ? null : an.host.trim() === (S.anHost ?? '').trim() && an.port === anPort ? anTarget : `${an.host.trim()}:${an.port}`;
  c.tc.outErrorSeen = {
    mtc: errorSeen('mtcOut', out?.mtc?.lastError ?? '', S.mtcOut, c.perf, c.tc.outSendsNow),
    artnet: errorSeen('artnetTc', out?.artnet?.lastError ?? '', anTarget, c.perf, c.tc.outSendsNow, anSentTo),
  };
  // the native LTC output's frame counter: how long it has stood still (two samples ≥ 20 s apart make a stall)
  const frames = c.tc.nativeLtc.status?.renderedFrames;
  const m = c.memo.ltcFrames;
  c.memo.ltcStillMs = frames != null && m && m.value === frames ? Math.max(0, c.perf - m.at) : 0;
}

async function readAudio(c: ShowCtx): Promise<void> {
  const ao = await import('./audioOutput');
  const s = ao.useAudioOutput.getState();
  const outSink = ao.normalizeSink(c.S.outDev);
  const tcSink = ao.normalizeSink(c.S.tcOutDev);
  // the store keeps the last apply's error: it is the current choice's unless that is the system default and the context
  // never left it — applyOutputDevice skips that apply, and a host with no output picking fails it while playing there
  const current = (error: string, choice: string, applied: string) => (error !== '' && !(choice === 'default' && applied === '') ? error : '');
  const proto = typeof AudioContext !== 'undefined' ? (AudioContext.prototype as unknown as { setSinkId?: unknown }) : null;
  c.audio = {
    ...c.audio, error: current(s.error, outSink, s.sink), tcError: current(s.tcError, tcSink, s.tcSink), appliedSink: s.sink, tcAppliedSink: s.tcSink,
    canPick: typeof proto?.setSinkId === 'function', devices: s.devices.map((d) => ({ ...d })), labelsUnlocked: s.labelsUnlocked, outSink, tcSink,
  };
  await settleAudio(c);
}

/** The music output's name and the LTC cable, from the device list fetchNeeds peeked (the store's list until then). */
async function settleAudio(c: ShowCtx): Promise<void> {
  const ao = await import('./audioOutput');
  const s = ao.useAudioOutput.getState();
  const peek = c.needs.peek;
  const devices = peek?.devices ?? s.devices;
  c.audio.musicName = c.audio.outSink === 'default' ? (peek ? peek.defaultName : s.defaultName) : devices.find((d) => d.id === c.audio.outSink)?.name ?? '';
  c.audio.musicIsCable = !!c.audio.musicName && ao.isTcCable(c.audio.musicName);
  const cable = c.tc.nltc ? null : ao.tcCableDevice(devices);
  c.audio.tcCable = c.tc.nltc ? (c.tc.nativeTcOut ? { name: c.tc.nativeTcOut.name } : null) : cable ? { id: cable.id, name: cable.name } : null;
}

async function readMidi(c: ShowCtx): Promise<void> {
  const mm = await import('./midi');
  const M = mm.useMidi.getState();
  c.midi = { mapSize: Object.keys(M.map).length, inputs: [...M.inputs], outputs: [...M.outputs], status: M.status, started: mm.midiStarted(), noInput: mm.NO_MIDI_INPUT, tempoBind: mm.midiBind('tempo') };
}

async function readRoutes(c: ShowCtx): Promise<void> {
  const [routing, analyzers, artnet, { hostProblem }, transportOut, { sendsOverApi, songAddressToken }, { useApp }, derive, { parseMidiNoteAddr }, { routeOverrideOf }, { gateViewOf }, { groupPath, laneFlaggedBy }] = await Promise.all([
    import('./routing'), import('./analyzers'), import('./artnet'), import('./oscHost'), import('./transportOut'), import('@/settings/transportPresets'), import('@/store/app'), import('./showChecks/derive'),
    import('./routeGate'), import('./routeOverride'), import('./gateState'), import('./kfGroups'),
  ]);
  // [0.49.0] the MUTEd KEYFRAMES group a lane route reads from, by its path (absent when none mutes it)
  const mutedBy = (curve: string): string | undefined => {
    const g = curve.startsWith('kf:') ? laneFlaggedBy(curve.slice(3), 'muted') : undefined;
    return g ? groupPath(g.id) : undefined;
  };
  const A = useApp.getState();
  const setIds = new Set(A.songs.map((s) => s.id));
  const dests = new Map<string, ShowDest | null>();
  const destOf = (target: string) => { if (!dests.has(target)) dests.set(target, routing.destFor(target)); return dests.get(target)!; };
  const plugins = new Map<string, ShowRoute['plugin']>();
  const pluginOf = (curve: string) => {
    const id = analyzers.stripExt(curve).split('.')[0];
    if (!plugins.has(id)) { const p = analyzers.analyzerPlugin(id); plugins.set(id, p ? { id: p.id, name: p.name, enabled: p.enabled() } : null); }
    return plugins.get(id)!;
  };
  const all: ShowRoute[] = routing.mappings().map((m) => {
    const active = routing.routeActive(m);
    const cg = routing.compiledGateOf(m);
    return {
      id: m.id, src: m.src, curve: m.curve, kind: m.kind, target: m.target, addr: m.addr, on: m.on, songId: m.songId, argType: routing.routeArgType(m), response: !!m.response?.enabled,
      factory: routing.isFactoryRoute(m), inSet: !m.songId || setIds.has(m.songId), active,
      dest: m.kind === 'OSC' ? destOf(m.target) : null,
      // E holds another song while the highlighted one did not load: its lanes say nothing about this song's routes
      sourceMissing: m.on && active && c.songs.activeOk && routing.routeSourceMissing(m.curve),
      ...(m.on && active && c.songs.activeOk && mutedBy(m.curve) ? { sourceMuted: mutedBy(m.curve) } : {}),
      dmx: m.kind === 'DMX' ? routing.parseDmxAddr(m.addr) : null, midi: m.kind === 'MIDI' ? routing.parseMidiAddr(m.addr) : null,
      plugin: m.curve.startsWith(analyzers.EXT_PREFIX) ? pluginOf(m.curve) : null,
      // BEAT GATES [0.42.0]: the GATE it plays (its own, an ON· source's, a MIDI NOTE route's), an OVERRIDE, its MIDI NOTE
      gate: cg ? { clock: cg.clock.kind, carries: cg.carries, label: cg.label, implicit: cg.implicit, canTrigger: !!cg.trigger, problem: cg.problem, why: gateViewOf(m.id)?.why ?? null } : null,
      override: routeOverrideOf(m.id),
      midiNote: m.kind === 'MIDI' ? parseMidiNoteAddr(m.addr) : null,
    };
  });
  const tokens = new Map(A.songs.map((s) => [s.id, songAddressToken(s.name)]));
  const activeId = A.songs[A.activeSong]?.id ?? null;
  const apps: ShowTransportApp[] = (c.S.transportApps || []).map((a) => {
    const api = sendsOverApi(a);
    const sends = !a.on || a.chase || api ? [] : (a.perSong ? A.songs.map((s) => s.id) : [activeId]).map((sid) => ({
      songId: sid, addresses: Object.fromEntries(CMDS.map((cmd) => [cmd, transportOut.transportAddress(a, cmd, sid, sid ? tokens.get(sid) ?? '' : '')])) as Record<TransportCmd, string>,
    }));
    return { id: a.id, name: a.name, preset: a.preset, on: !!a.on, chase: !!a.chase, host: a.host, hostProblem: hostProblem(a.host), port: Number(a.port) || 9000, portText: String(a.port ?? ''), perSong: !!a.perSong, streamTime: !!a.streamTime, api, owned: transportOut.hasTransportOwner(a), sends };
  });
  const target = artnet.artnetTarget(c.S);
  const streaming = routing.routingStreaming(c.transport.playing);
  c.routes = {
    ...derive.emptyRoutes(), all, apps,
    artnet: { ...target }, artnetStats: { ...artnet.artnetStats }, universes: artnet.artnetUniverseCount(c.S), maxUniverses: artnet.ARTNET_MAX_UNIVERSES,
    artnetErrorSeen: errorSeen('dmx', artnet.artnetStats.error, `${target.host}:${target.port}`, c.perf, streaming), streaming,
  };
  derive.deriveRoutes(c);
}

async function readDecks(c: ShowCtx): Promise<void> {
  if (!c.native) return;
  const [{ useDeckSync }, { useRealtime }, { useLive }, { useMixListen }, { useAbletonLink }, ess] = await Promise.all([
    import('./deckSync'), import('./realtime'), import('./live'), import('./mixListen'), import('./abletonLink'), import('./essentia'),
  ]);
  const D = useDeckSync.getState();
  const R = useRealtime.getState();
  const L = useAbletonLink.getState();
  const X = useMixListen.getState();
  const Es = ess.useEssentia.getState();
  const essSongs: ShowCtx['decks']['essSongs'] = {};
  if (c.routes.userOn.some((r) => ESS_CURVE.test(r.curve))) {
    for (const s of c.songs.list) essSongs[s.id] = !ess.essSongKnown(s.id) ? 'unknown' : ess.essSong(s.id) ? 'ok' : 'none';
  }
  c.decks = {
    snap: D.snap ? { state: D.snap.state, running: !!D.snap.running, enabled: !!D.snap.enabled, joined: !!D.snap.joined, devices: (D.snap.devices ?? []).length, decks: (D.snap.decks ?? []).map((d) => ({ player: d.player, mix: !!d.mix, test: !!d.test })) } : null,
    snapAgeMs: D.snapAt ? Math.max(0, c.perf - D.snapAt) : Infinity,
    capture: { capturing: R.capturing, active: R.snapshot ? !!R.snapshot.active : null, status: R.snapshot?.status ?? '', inputChannels: R.snapshot?.inputChannels ?? 0, source: R.source, devices: R.devices.map((d) => d.v) },
    liveRunning: useLive.getState().running,
    mix: { listening: X.listening, status: X.status },
    link: { built: L.state ? !!L.state.built : null, peers: L.state?.peers ?? 0, error: L.error },
    ess: { available: Es.available, enabled: Es.enabled, hearing: Es.hearing, status: Es.status, cpu: Es.cpu },
    essSongs,
  };
}

async function readIntegrations(c: ShowCtx): Promise<void> {
  const derive = await import('./showChecks/derive');
  const out = derive.emptyIntegrations();
  out.arena.arranged = c.songs.list.filter((s) => c.songs.data[s.id]?.arranged).map((s) => s.id);
  if (c.native) {
    const [{ useResolumeTimeline, resolumeDeckConflict }, { allSongData }, { useNotch }, as, { oscReceiverOpen }, { usePrefs }, { useOscIncoming }] = await Promise.all([
      import('./resolumeTimeline'), import('./state'), import('./notchStore'), import('./plugins/audioslice'), import('./oscIn'), import('@/persist/prefs'), import('./oscIncoming'),
    ]);
    const R = useResolumeTimeline.getState();
    const t = c.songs.playingId ? allSongData().get(c.songs.playingId)?.resolume : undefined;
    const deckConflict = t ? resolumeDeckConflict(t, R.catalog) : '';
    out.arena = {
      ...out.arena, host: R.host, connected: !!R.status?.connected, connecting: !!R.status?.connecting, arming: !!R.status?.arming, statusError: R.status?.error ?? '',
      live: R.live, busy: R.busy, catalog: !!R.catalog, deckConflict,
      conflictDeck: deckConflict && t ? R.catalog?.decks.find((d) => d.id === t.deckId)?.name || 'another deck' : '',
    };
    const N = useNotch.getState();
    out.notch = { live: N.live, link: N.link ? { running: !!N.link.running, error: N.link.error ?? '', notchConnected: !!N.link.notch?.connected } : null };
    const cfg = as.audioSliceSettings();
    const a = as.useAudioSlice.getState();
    const port = Number(cfg.listenPort);
    out.audioSlice = { on: cfg.on, port, portOpen: oscReceiverOpen(port), reachable: a.reachable, lastOscAgeMs: Math.max(0, c.perf - a.lastOscAt), keepingUp: a.keepingUp,
      ourOutput: a.ourOutput ? { port: a.ourOutput.port, lanes: a.ourOutput.lanes, expected: a.ourOutput.expected } : null };
    const inc = useOscIncoming.getState();
    out.oscIn = { prefOn: usePrefs.getState().oscInOn, on: inc.on, port: inc.port, portOpen: oscReceiverOpen(inc.port) };
    // UNREAL BRIDGE [0.41.0] and BLENDER BRIDGE [0.72.0]: the one status poller's last answer (their link), the prefs and the
    // store's per-song record. The program's own text (host, project, level, notes) and the native error text are read here
    // only to be left out of findings.
    const [un, unLink, bl, blLink, { UNREAL_BEACON_PORT }, { BLENDER }, { unrealIdleMs, unrealIdleWhy }] = await Promise.all([
      import('./unrealStore'), import('./unrealLink'), import('./blenderStore'), import('./blenderLink'), import('./unrealProtocol'), import('./bridgeProduct'), import('./unrealBridge'),
    ]);
    const ids = c.songs.list.map((s) => s.id);
    const bridge = (st: BridgeLinkState['status'], pf: UnrealBridgePrefs, beaconPort: number, live: boolean, liveForMs: () => number, missing: ShowBridge['missing'], baked: ShowBridge['baked']): ShowBridge => {
      const p = st?.primary;
      const idle = p && st && live ? unrealIdleMs(p, liveForMs()) : null;
      return {
        on: pf.on, running: !!st?.running, errorCode: st?.errorCode ?? '', error: st?.error ?? '', port: pf.port,
        address: st?.interface && st.interface !== 'all' ? st.interface : (st?.addresses[0] ?? ''),
        interfaceName: st?.interfaceName ?? '', category: st?.interfaceCategory ?? '',
        beaconOn: pf.beacon, beaconRunning: !!st?.beacon.running, beaconWaiting: !!st?.beacon.waitingForPermission, beaconPort: st?.beacon.port ?? beaconPort,
        live, paired: !!p, fake: !!p?.fake, heardAgoSec: p?.helloAgoSec ?? Infinity, following: !!p?.following,
        applying: !!p?.live, appliedAgoMs: p?.appliedAgoMs ?? Infinity,
        idleMs: idle ?? 0, idleWhy: idle != null && st ? unrealIdleWhy(st) : '', refusedAgoSec: st?.lastRefused?.agoSec ?? Infinity,
        // native may name a code this page does not know: the check then says only "refused" and points at the LOG
        refusedCode: (st?.lastRefused?.code ?? '') as ShowBridge['refusedCode'],
        missing, baked,
      };
    };
    const prefs = usePrefs.getState();
    out.unreal = bridge(unLink.useUnrealLink.getState().status, prefs.unrealBridge, UNREAL_BEACON_PORT, un.useUnreal.getState().live, un.unrealLiveForMs, un.unrealMissingLanes(), un.unrealBakedSongs(ids));
    out.blender = bridge(blLink.useBlenderLink.getState().status, prefs.blenderBridge, BLENDER.beaconPort, bl.useBlender.getState().live, bl.blenderLiveForMs, bl.blenderMissingLanes(), bl.blenderBakedSongs(ids));
    // SHOTZ BRIDGE [0.51.0]: the link's last status and the prefs — the native error text is left out of findings
    const { useShotzLink } = await import('./shotzBridgeLink');
    const z = useShotzLink.getState().status;
    const zp = usePrefs.getState().shotzBridge;
    const zif = z?.interface ?? zp.iface;
    out.shotz = {
      on: zp.on, running: !!z?.running, errorCode: (z?.errorCode ?? '') as ShowCtx['integrations']['shotz']['errorCode'], port: z?.port || zp.port,
      address: zif && zif !== 'all' && zif !== '127.0.0.1' ? zif : '', interfaceName: z?.interfaceName ?? '', category: z?.interfaceCategory ?? '', adapterDown: !!z?.adapterDown,
    };
  }
  // DISGUISE BRIDGE [0.50.0]: only once its store was used this session (a bridge never opened has nothing to say)
  if (c.native) {
    const [{ useDisguise, bakeIsStale }, { E }] = await Promise.all([import('./disguiseStore'), import('./state')]);
    const d = useDisguise.getState();
    if (d.rev > 0) {
      out.disguise = {
        connected: d.connected, live: d.live || d.liveWaiting !== '', liveForMs: d.live && d.liveAt ? Math.max(0, Date.now() - d.liveAt) : 0,
        oscReceiving: d.live && d.osc ? !!d.osc.receiving : null, follow: d.follow, bakeStale: bakeIsStale(d), bakedSongId: E.songId,
      };
    }
  }
  // TOUCHDESIGNER BRIDGE: once its store was used this session, or once the project gives a song a scene
  if (c.native) {
    const td = await import('./tdStore');
    // used this session, or the project gives a set-list song a scene (a show opened and not yet connected is seen too)
    if (td.useTouchDesigner.getState().rev > 0 || c.songs.list.some((s) => !s.filler && !!td.tdRecord(s.id)?.sceneComp)) out.touchdesigner = readTouchDesigner(c, td, await import('./tdBridge'), (await import('./tcFollow')).tcRanges);
  }
  const { sendsOverApi } = await import('@/settings/transportPresets');
  // LightAct's project is read only where a LightAct app is on and sent OSC: its store may not have been touched this session
  if ((c.S.transportApps || []).some((a) => a.on && !a.chase && a.preset === 'lightact' && !sendsOverApi(a))) {
    const [{ useLightAct, useLightActOsc, addressIssues, matchTimeline }, { samePath }, { allSongData }] = await Promise.all([import('./lightactStore'), import('./lightactExport'), import('./state')]);
    const catalog = useLightAct.getState().catalog ?? useLightActOsc.getState().catalog;
    const mismatched: string[] = [];
    if (catalog) {
      for (const s of c.songs.list) {
        const preset = allSongData().get(s.id)?.lightactPresets?.find((p) => samePath(p.projectPath, catalog.project_path ?? ''));
        const timelineId = preset?.destination.timelineId ?? matchTimeline(catalog, s.name)?.timelineId;
        if (timelineId != null && addressIssues(s.id, catalog, timelineId, c.S.transportApps).length > 0) mismatched.push(s.id);
      }
    }
    out.lightact = { read: !!catalog, mismatched };
  }
  // LIGHTACT API: the timelines of the project LightAct has open, as the link last read them, and the rows set to API that cannot reach it
  if (c.native) {
    const { cueMatch, rowIsHere, songMatches, useLightactApi } = await import('./lightactApiStore');
    const { apiBlocked, lockedTo } = await import('./lightactApiTransport');
    const here = (c.S.transportApps || []).filter((a) => a.on && a.preset === 'lightact' && rowIsHere(a));
    const row = here.find((a) => sendsOverApi(a) && !a.chase) ?? here[0];
    out.lightactApiBlocked = (c.S.transportApps || []).filter((a) => a.on && !a.chase && sendsOverApi(a)).map((a) => ({ appId: a.id, name: a.name.trim() || 'LightAct', why: apiBlocked(a) })).filter((x) => x.why);
    const { locksSync } = await import('@/settings/transportPresets');
    const { useSyncLock } = await import('./lightactSync');
    out.lightactLock = (c.S.transportApps || []).filter(locksSync).map((a) => {
      const s = useSyncLock.getState().rows[a.id], held = lockedTo(a);
      return { appId: a.id, name: a.name.trim() || 'LightAct', phase: s?.phase ?? '', timeline: held && held !== 'starting' ? held.name : '', off: s?.off ?? null };
    });
    const link = useLightactApi.getState();
    if (row && link.state === 'connected' && link.project && link.timelines.length) {
      const drives = sendsOverApi(row) && !row.chase;
      const cues = drives ? c.songs.list.filter((s) => row.songCues?.[s.id]?.some((x) => x.cue.trim() && !cueMatch(row, s.id, x.cue).section)).map((s) => s.id) : [];
      const matches = songMatches(row), of = (how: string) => matches.filter((m) => m.how === how).map((m) => m.songId);
      out.lightactApi = { none: of('none'), several: of('several'), confirm: of('confirm'), cues, drives };
    }
  }
  c.integrations = out;
}

/**
 * TOUCHDESIGNER BRIDGE: the store's last status of the component, what StruKture read of its operators and each song's
 * record — no request goes out. The lists only while TouchDesigner answers (what it holds is not known otherwise), in
 * set-list order; `overlaps` (scene COMPs inside each other) from the records, with TouchDesigner's own report while it answers; `bindingsOutside` (lanes driving operators outside their song's scene COMP) likewise; `gpuHot` the card past TD_GPU_HOT. A moved Start TC alone is `timesDiffer`, not `stale`: SEND TIMES fixes it without a bake.
 */
function readTouchDesigner(c: ShowCtx, td: typeof import('./tdStore'), bridge: typeof import('./tdBridge'), tcRanges: typeof import('./tcFollow').tcRanges): ShowCtx['integrations']['touchdesigner'] {
  const s = td.useTouchDesigner.getState();
  const out: ShowCtx['integrations']['touchdesigner'] = { used: true, connected: s.connected, clock: null, clockSource: null, clockElsewhere: { ...s.clockElsewhere }, stale: [], incomplete: [], notBaked: [], missing: [], timesDiffer: [], strays: [], showRate: null, overlaps: [], gpuHot: null, bindingsOutside: [] };
  // scene COMPs inside each other: the songs' own assignments, whatever TouchDesigner answers, and what it reports
  out.overlaps = td.tdSceneOverlapsNow();
  // lanes driving operators outside their song's scene COMP: StruKture's own bindings, and TouchDesigner's count
  for (const song of c.songs.list) {
    if (song.filler) continue;
    const lanes = td.tdBindingsOutsideOf(song.id).map((x) => x.lane);
    const n = td.tdBindingsOutsideInTd(song.id);
    if (lanes.length || n) out.bindingsOutside.push({ songId: song.id, lanes, td: n });
  }
  if (!s.connected || !s.status) return out;
  out.clock = s.status.clock.state;
  out.clockSource = s.status.clock.source;
  const gpu = bridge.tdGpuOf(s.status);
  if (gpu?.hot) out.gpuHot = { why: gpu.why };
  out.showRate = bridge.tdShowRateMismatch(s.status, c.S.fps);
  const states = td.tdSongStates({ startTcAsSong: true });
  const differ = td.tdTimesDiffer();
  // scenes of songs no longer in the set list, and the set-list song whose time each would play into
  const ranges = tcRanges(c.songs.list.map((x) => ({ tcOffset: x.tcOffset, dur: x.dur, missing: x.missing })), c.S.fps);
  for (const x of td.plannedRemovals()) {
    const held = s.status.scenes.find((h) => h.id === x.id);
    const a = held?.startSec ?? NaN, b = a + (held?.length ?? 0);
    // the same start: TouchDesigner's startSec for that song's Start TC (tdStartSec, on the frame TIMECODE OUT sends)
    const hit = Number.isFinite(a) ? ranges.find((r) => !c.songs.list[r.i].filler && !r.unset && (Math.abs(bridge.tdStartSec(c.songs.list[r.i].tcOffset, c.S.fps) - a) < 1e-6 || (a < r.end && b > r.start) || (a >= r.start && a < r.end))) : undefined;
    out.strays.push({ id: x.id, overlaps: hit ? c.songs.list[hit.i].id : null });
  }
  /** known not to be there: its parent was read from TouchDesigner and does not list it */
  const gone = (path: string) => { const p = s.inspects[path.slice(0, path.lastIndexOf('/')) || '/']; return !!p && !s.inspects[path] && !p.children.some((x) => x.path === path); };
  for (const song of c.songs.list) {
    if (song.filler) continue;
    const record = td.tdRecord(song.id);
    const held = s.status.scenes.find((x) => x.id === song.id);
    if (states[song.id] === 'STALE') out.stale.push(song.id);
    if (states[song.id] === 'INCOMPLETE') out.incomplete.push({ songId: song.id, lanes: (record?.bake?.leftOut ?? []).map((x) => x.lane) });
    if (record?.sceneComp && !held && (states[song.id] === 'NOT BAKED' || states[song.id] === 'NO LANES')) out.notBaked.push(song.id);
    if (held && differ[song.id]) out.timesDiffer.push(song.id);
    if (!record?.sceneComp) continue;
    const what: string[] = [];
    if (gone(record.sceneComp)) what.push(`the scene COMP ${record.sceneComp}`);
    if (record.target && gone(record.target)) what.push(`the TARGET ${record.target}`);
    for (const r of td.tdBindings(song.id).rows) {
      if (r.problem === 'no-op') what.push(`the operator ${r.binding.op} (lane ${r.label})`);
      else if (r.problem === 'no-par') what.push(`the parameter ${r.binding.op} › ${r.binding.par} (lane ${r.label})`);
    }
    // TouchDesigner's own count, when StruKture's last read of the operators names nothing
    const n = held?.missing.length ?? 0;
    if (!what.length && n) what.push(n === 1 ? 'a bound parameter of its scene' : `${n} bound parameters of its scene`);
    for (const w of what) out.missing.push({ songId: song.id, what: w });
  }
  return out;
}

async function readMcp(c: ShowCtx): Promise<void> {
  if (!c.native) return;
  const [{ usePrefs }, { useMcp }] = await Promise.all([import('@/persist/prefs'), import('./mcpStore')]);
  const p = usePrefs.getState();
  const m = useMcp.getState();
  c.mcp = { enabled: p.mcpEnabled, dev: p.mcpDev, running: m.running, error: m.error, port: m.port, rev: m.rev, envConfigured: m.envConfigured, envDev: m.envDev, discoveryWritten: m.discoveryWritten.length, discoveryError: m.discoveryError };
}

/**
 * BACKUP STRUKTURE [0.43.0]: this computer's side of the pair as the BACKUP store holds it (deriveBackup), with this
 * app's version, the page's frame rate and the DECK SYNC adapter the machine overlay keeps for this computer. The first
 * read links SHOW CHECK to the BACKUP store (linkBackup).
 */
async function readBackup(c: ShowCtx): Promise<void> {
  if (!c.native) return;
  const [derive, { useBackup }, gate, { useAppInfo }, { usePrefs }] = await Promise.all([
    import('./showChecks/derive'), import('./backupStore'), import('./backupGate'), import('./appInfo'), import('@/persist/prefs'),
  ]);
  await linkBackup();
  const v = useBackup.getState();
  const info = useAppInfo.getState();
  // PROJECT_SCHEMA only for the words of a refused pair (project.ts is loaded by then: the page's versions read it)
  const schemaHere = v.compat === 'refused' ? (await import('./project')).PROJECT_SCHEMA : 0;
  // this computer's own DECK SYNC adapter, kept beside the copied show (backupOverlay's machine keys)
  const kept = usePrefs.getState().backupMachine?.deckSync?.iface ?? null;
  c.backup = derive.deriveBackup(v, {
    now: c.now, versionHere: info.version, buildHere: info.build, schemaHere, ownPageHz: gate.backupOn() ? gate.pageHz() : 0,
    machineIface: kept, localOutputs: derive.backupLocalOutputs(c),
  });
}

let backupLinks: (() => void) | null = null;
let backupLinking: Promise<void> | null = null;

/**
 * SHOW CHECK in step with the BACKUP store between runs, linked once by the first BACKUP read [0.43.0]: its fixes held
 * while this computer is STANDBY (X20, setShowCheckStandby), a check soon after the role changes (which computer is
 * LIVE leads the report, and a STANDBY's held outputs stand down), and an ACKNOWLEDGE of backup-took-over passed on to
 * the top bar's chip (its subject names the takeover: a later one is new). These are SHOW CHECK's own state, never the show.
 */
function linkBackup(): Promise<void> {
  if (backupLinks) return Promise.resolve();
  backupLinking ??= Promise.all([import('./backupStore'), import('./showCheckStore')]).then(([bs, store]) => {
    if (backupLinks) return;
    const standbyOf = (s: { native: boolean; enabled: boolean; role: string }) => s.native && s.enabled && s.role !== 'live' && s.role !== 'off';
    store.setShowCheckStandby(standbyOf(bs.useBackup.getState()));
    const offBackup = bs.useBackup.subscribe((s, p) => {
      store.setShowCheckStandby(standbyOf(s));
      if (s.role !== p.role || s.enabled !== p.enabled) void import('./showCheck').then((m) => m.showCheckSoon(1500, 'project')).catch(() => undefined);
    });
    const offAcks = store.useShowCheck.subscribe((s, p) => {
      if (s.acks === p.acks) return;
      for (const key of Object.keys(s.acks)) {
        const m = !p.acks[key] && /^backup-took-over\|[^|]*\|takeover:(\d+)$/.exec(key);
        if (m) bs.ackBackupTakeover(Number(m[1]));
      }
    });
    backupLinks = () => { offBackup(); offAcks(); };
  }).finally(() => { backupLinking = null; });
  return backupLinking;
}

// ---------- the slower reads ----------

interface Cached { value: unknown; at: number }
const cache = new Map<string, Cached>();
const inflight = new Map<string, Promise<unknown>>();
/** song files on disk: per path, whether it was there and when it was looked at (perf ms) */
const fileStats = new Map<string, { exists: boolean; at: number }>();
let filesPass = false;
/** the last compile of the playing song's Arena program: the song, the KEYFRAMES revision and Arena catalog it was made with, when (perf ms) */
let arenaCache: { songId: string; rev: number; catalog: number; at: number; issues: string[] } | null = null;
/** a deep run compiles again after this long, even at the same revision (Arena's own composition may have changed) */
const ARENA_FRESH_MS = 30000;
/** Arena's catalog as the compile reads it, by object: every read of Arena (a connect, a composition or phase read) makes a new one */
const catalogIds = new WeakMap<object, number>();
let catalogSeq = 0;
function catalogId(catalog: object | null | undefined): number {
  if (!catalog) return 0;
  let id = catalogIds.get(catalog);
  if (id === undefined) { id = ++catalogSeq; catalogIds.set(catalog, id); }
  return id;
}
/** per send error SHOW CHECK watches: the text, the target it was for, when it was first seen and when a read last saw sends going out (perf ms) */
const seenErrors = new Map<string, { error: string; target: string; at: number; sentAt: number | null }>();

const TTL: Partial<Record<AsyncNeed, number>> = { mtcPorts: 20000, nets: 60000, outputsPeek: 10000, disk: 30000 };

/**
 * The host's special folders (fsSpecialPaths): the default StruKture home and the system's own application data, asked
 * once — a failure is not kept, so the next run asks again. Never resolveHome(): it writes the prefs [0.40.0].
 */
let specialPathsCache: { defaultHome: string; localAppData: string } | null = null;
async function specialPathsOnce(
  invoke: <T>(name: string, args: unknown[]) => Promise<T>,
  timed: <T>(p: Promise<T>, ms: number) => Promise<T | typeof TIMEOUT>,
): Promise<{ defaultHome: string; localAppData: string } | null> {
  if (specialPathsCache) return specialPathsCache;
  const r = await timed(invoke<{ ok?: boolean; defaultHome?: unknown; localAppData?: unknown }>('fsSpecialPaths', []).catch(() => null), 1500);
  if (r === TIMEOUT || !r || r.ok === false) return null;
  specialPathsCache = { defaultHome: typeof r.defaultHome === 'string' ? r.defaultHome : '', localAppData: typeof r.localAppData === 'string' ? r.localAppData : '' };
  return specialPathsCache;
}
const MAX_STATS = 30;
const UNC = /^\\\\/;

/**
 * A standing send error as SHOW CHECK first saw it (ShowCtx ErrorSeen): a new text starts it over, no error forgets it.
 * The target is the one set when it was first seen — the error came from a send before that read — and, while sends
 * go out (`sending`), the one set now: each send renews the error for where it went. Its idle time counts from the last
 * read that saw sends going out, else from the first sight. `sentTo`: where the host says it sends now (null = it does
 * not say) — the error is a send's to there, so the same text standing for another target than before is that target's,
 * seen now (the configure that moved it sent one there).
 */
function errorSeen(key: string, error: string, target: string, perf: number, sending: boolean, sentTo: string | null = null): ErrorSeen | null {
  if (!error) { seenErrors.delete(key); return null; }
  let s = seenErrors.get(key);
  if (!s || s.error !== error || (sentTo !== null && s.target !== sentTo)) { s = { error, target: sentTo ?? target, at: perf, sentAt: sending ? perf : null }; seenErrors.set(key, s); } else if (sending) { s.target = sentTo ?? target; s.sentAt = perf; }
  return { target: s.target, ageMs: Math.max(0, perf - s.at), idleMs: sending ? 0 : Math.max(0, perf - (s.sentAt ?? s.at)) };
}

/** A project path change: what was read of the previous show goes (in-flight calls settle on their own). */
export function resetShowContextCaches(): void {
  cache.clear();
  fileStats.clear();
  filesPass = false;
  arenaCache = null;
  seenErrors.clear();
}

/** Test hook: the caches and the calls still pending too. */
export function resetShowContextForTest(): void {
  resetShowContextCaches();
  inflight.clear();
  specialPathsCache = null;
  backupLinks?.();
  backupLinks = null;
}

/** One call per need at a time: a call still pending is awaited again, never re-issued; a fresh answer within its TTL is reused unless `bypass`. */
function shared<T>(key: string, ttl: number, bypass: boolean, call: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && !bypass && ttl > 0 && performance.now() - hit.at < ttl) return Promise.resolve(hit.value as T);
  const pending = inflight.get(key);
  if (pending) return pending as Promise<T>;
  const p = (async () => call())().then((v) => { cache.set(key, { value: v, at: performance.now() }); return v; });
  inflight.set(key, p);
  const clear = () => { if (inflight.get(key) === p) inflight.delete(key); };
  p.then(clear, clear);
  return p;
}

const TIMEOUT = Symbol('timeout');

/**
 * Fill `c.needs` for the needs the gated-in checks asked for (deep-only needs only on a deep run), then settle what
 * depends on them (the music output's name, the library, the ESSENTIA analyses). Never longer than `budgetMs`.
 */
export async function fetchNeeds(c: ShowCtx, needs: ReadonlySet<AsyncNeed>, opts: { budgetMs: number }): Promise<void> {
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const timed = <T,>(p: Promise<T>, ms: number): Promise<T | typeof TIMEOUT> => new Promise((resolve) => {
    const t = setTimeout(() => { timers.delete(t); resolve(TIMEOUT); }, ms);
    timers.add(t);
    p.then((v) => { clearTimeout(t); timers.delete(t); resolve(v); }, () => { clearTimeout(t); timers.delete(t); resolve(TIMEOUT); });
  });
  let closed = false;
  const pending = new Set<AsyncNeed>();
  const ran = new Set<AsyncNeed>();
  const tasks: Promise<void>[] = [];
  const task = (need: AsyncNeed, fn: () => Promise<void>) => {
    pending.add(need);
    tasks.push(fn().catch(() => undefined).finally(() => { pending.delete(need); }));
  };
  const late = (need: AsyncNeed) => { if (!c.needs.timedOut.includes(need)) c.needs.timedOut.push(need); };
  const want = (n: AsyncNeed) => needs.has(n);
  const deep = c.deep;
  const { invoke } = await import('@/bridge/juce');

  if (c.native && want('mtcPorts')) task('mtcPorts', async () => {
    type Port = { name?: string };
    const r = await timed(shared('mtcPorts', TTL.mtcPorts!, deep, () => invoke<{ inputs?: Port[]; outputs?: Port[] }>('timecodeListMtcDevices', [])), 1500);
    if (r === TIMEOUT) { late('mtcPorts'); return; }
    if (!closed) c.needs.mtcPorts = { inputs: (r?.inputs ?? []).map((p) => String(p.name ?? '')).filter(Boolean), outputs: (r?.outputs ?? []).map((p) => String(p.name ?? '')).filter(Boolean) };
  });
  if (c.native && want('oscSenders') && c.hostHas.oscListSenders) task('oscSenders', async () => {
    type Row = { host?: string; port?: number; msgsSent?: number; lastError?: string; lastErrorMs?: number };
    const r = await timed(shared('oscSenders', 0, deep, () => invoke<Row[]>('oscListSenders', [])), 1500);
    if (r === TIMEOUT) { late('oscSenders'); return; }
    if (!closed) c.needs.oscSenders = (Array.isArray(r) ? r : []).map((s) => ({ host: String(s.host ?? ''), port: Number(s.port) || 0, msgsSent: Number(s.msgsSent) || 0, lastError: String(s.lastError ?? ''), lastErrorMs: Number(s.lastErrorMs) || 0 }));
  });
  if (c.native && want('nets')) task('nets', async () => {
    const { normalizeInterface } = await import('./oscViewerStore');
    const r = await timed(shared('nets', TTL.nets!, deep, () => invoke<unknown>('netInterfaces', [])), 1500);
    if (r === TIMEOUT) { late('nets'); return; }
    if (!closed) c.needs.nets = (Array.isArray(r) ? r : []).map(normalizeInterface).filter((n): n is NonNullable<typeof n> => !!n);
  });
  // this computer's processor load: the host samples it once a second; an older host has no machineLoad [0.40.0]
  if (c.native && want('load') && c.hostHas.machineLoad) task('load', async () => {
    type Cpu = { now?: unknown; avg10?: unknown; avg60?: unknown; peak60?: unknown; seconds?: unknown };
    const r = await timed(shared('load', 0, deep, () => invoke<{ ok?: boolean; cpu?: Cpu; cores?: unknown }>('machineLoad', [])), 1500);
    if (r === TIMEOUT) { late('load'); return; }
    const frac = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
    const whole = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0);
    if (!closed) c.needs.load = r?.ok && r.cpu && typeof r.cpu === 'object'
      ? { now: frac(r.cpu.now), avg10: frac(r.cpu.avg10), avg60: frac(r.cpu.avg60), peak60: frac(r.cpu.peak60), seconds: whole(r.cpu.seconds), cores: whole(r.cores) }
      : null;
  });
  // the drives the show writes to: the StruKture home, the show's folder, the system's own files [0.40.0]
  if (c.native && want('disk') && c.hostHas.fsVolumes) task('disk', async () => {
    const [{ usePrefs }, { diskRows, groupVolumes }] = await Promise.all([import('@/persist/prefs'), import('./showChecks/machine')]);
    const sp = await specialPathsOnce(invoke, timed);
    // the home as the prefs hold it, else the one resolveHome would pick — read, never written
    const home = usePrefs.getState().home || sp?.defaultHome || '';
    const rows = diskRows({ home, projectPath: c.project.path, system: sp?.localAppData ?? '' });
    if (!rows.length) { if (!closed) c.needs.disk = { volumes: [] }; return; }
    const r = await timed(shared(`disk:${rows.map((x) => x.path).join('|')}`, TTL.disk!, deep, () => invoke<{ ok?: boolean; volumes?: unknown }>('fsVolumes', [rows.map((x) => x.path)])), 1500);
    if (r === TIMEOUT) { late('disk'); return; }
    if (!closed) c.needs.disk = r?.ok ? { volumes: groupVolumes(rows, r.volumes) } : null;
  });
  if (want('outputsPeek') || want('outputsRefresh')) task('outputsPeek', async () => {
    const ao = await import('./audioOutput');
    let r = await timed(shared('outputsPeek', TTL.outputsPeek!, deep, () => ao.peekOutputDevices()), 1500);
    if (r === TIMEOUT) { late('outputsPeek'); return; }
    // CHECK NOW only: the one silent media permission that names the outputs (refreshOutputDevices asks for it once)
    if (deep && c.operator && want('outputsRefresh') && !r?.named && !closed) {
      ran.add('outputsRefresh');
      if ((await timed(ao.refreshOutputDevices(), 4000)) === TIMEOUT) late('outputsRefresh');
      else r = await timed(shared('outputsPeek', 0, true, () => ao.peekOutputDevices()), 1500);
      if (r === TIMEOUT) { late('outputsPeek'); return; }
    }
    if (!closed) c.needs.peek = r ? { devices: r.devices.map((d) => ({ ...d })), defaultName: r.defaultName, named: r.named } : null;
  });
  if (deep && want('library') && c.songs.list.some((s) => s.fingerprint)) task('library', async () => {
    const lib = await import('./libraryStore');
    // read once a session — and again while the last read could not read every song.json, so a file made readable clears
    const L = lib.useLibrary.getState();
    if (L.scannedAt > 0 && L.complete) return;
    if ((await timed(shared('library', 0, true, () => lib.libraryIndex()), 5000)) === TIMEOUT) { late('library'); return; }
    ran.add('library');
  });
  if (deep && c.native && want('essSongs')) task('essSongs', async () => {
    const ess = await import('./essentia');
    for (const s of c.songs.list) {
      if (closed) return;
      if (s.missing || ess.essSongKnown(s.id)) continue;
      if ((await timed(shared(`ess:${s.id}`, 0, true, () => ess.ensureEssSong(s.id)), 1500)) === TIMEOUT) { late('essSongs'); return; }
      ran.add('essSongs');
    }
  });
  // song files on disk: only while nothing plays or chases — a stat on a sleeping drive can hold the host up
  const lockedChase = c.tc.engines.some((en) => en.chases && !!en.native?.inputLocked);
  if (deep && c.native && want('files') && !c.transport.playing && !c.transport.deckSyncEngaged && !lockedChase) task('files', async () => {
    // the host's answers while the file pass runs are SHOW CHECK's own doing, not a slow engine (X43) [0.40.0]
    const filesFrom = performance.now();
    try {
      const { fs } = await import('@/persist/fs');
      const paths = [...new Set(c.songs.list.filter((s) => !s.missing && s.source).flatMap((s) => c.library.candidates[s.id] ?? [s.source]))].filter((p) => !UNC.test(p));
      // the ones never looked at first, then the oldest
      const queue = paths.sort((a, b) => (fileStats.get(a)?.at ?? -1) - (fileStats.get(b)?.at ?? -1)).slice(0, MAX_STATS);
      const worker = async () => {
        for (let p = queue.shift(); p !== undefined && !closed; p = queue.shift()) {
          const path = p;
          const r = await timed(shared(`stat:${path}`, 0, true, () => fs().stat(path)), 1500);
          if (r === TIMEOUT) { late('files'); continue; }
          fileStats.set(path, { exists: r.exists, at: performance.now() });
        }
      };
      await Promise.all([worker(), worker()]);
      if (!closed) filesPass = true;
    } finally {
      const filesTo = performance.now();
      void import('./machineHealth').then((m) => m.noteExcluded(filesFrom, filesTo, 'SHOW CHECK file pass')).catch(() => undefined);
    }
  });
  // the Arena program LIVE would send: compiled on a deep run while stopped — again once the KEYFRAMES revision or Arena's
  // catalog moved, or 30 s went by — and handed back to every run while E holds the song it was compiled for (below). A
  // catalog that moved since (a fix made in Arena: a deck selected, a clip's transport, a phase source) is compiled again
  // on any run that may compile, deep or not
  const songId = c.songs.playingId;
  const arranged = c.native && !!songId && !!c.songs.data[songId]?.arranged;
  let rev: number | null = null;
  let catalog = 0;
  if (arranged) {
    try { const { useKeyframes } = await import('./keyframes'); rev = useKeyframes.getState().rev; } catch { rev = null; }
    try { const { useResolumeTimeline } = await import('./resolumeTimeline'); catalog = catalogId(useResolumeTimeline.getState().catalog); } catch { catalog = 0; }
  }
  const mine = !!arenaCache && arenaCache.songId === songId;
  const arenaFresh = mine && arenaCache!.rev === rev && arenaCache!.catalog === catalog && performance.now() - arenaCache!.at < ARENA_FRESH_MS;
  const mayCompile = !!songId && rev !== null && c.integrations.arena.connected && !c.integrations.arena.live && !c.transport.playing;
  if (mayCompile && !arenaFresh && ((deep && want('arenaCompile')) || (mine && arenaCache!.catalog !== catalog))) task('arenaCompile', async () => {
    const { compileActiveResolumeProgram } = await import('./resolumeRuntime');
    arenaCache = { songId: songId!, rev: rev!, catalog, at: performance.now(), issues: [...compileActiveResolumeProgram().issues] };
  });

  if (tasks.length) {
    let budget: ReturnType<typeof setTimeout> | null = null;
    await Promise.race([Promise.allSettled(tasks), new Promise<void>((resolve) => { budget = setTimeout(resolve, opts.budgetMs); })]);
    if (budget) clearTimeout(budget);
  }
  closed = true;
  for (const t of timers) clearTimeout(t);
  for (const n of pending) late(n);
  // what earlier passes found stays good between them
  c.needs.files = { pass: filesPass, exists: Object.fromEntries([...fileStats].map(([p, s]) => [p, s.exists])) };
  // every run, deep or not: a refusal a deep run found must not turn into "switch LIVE on" on the next timer run. After a
  // KEYFRAMES change (an edit — or only a redraw: it bumps the same revision) it may be gone: stale until compiled again;
  // after Arena's catalog moved, until the next run that may compile
  if (arranged && arenaCache && arenaCache.songId === songId) {
    c.needs.arenaIssues = [...arenaCache.issues];
    c.needs.arenaIssuesStale = arenaCache.rev !== rev;
    c.needs.arenaCatalogMoved = arenaCache.catalog !== catalog;
  }
  // the slices the reads changed
  if (ran.has('library')) await slice(c, 'library', () => readLibrary(c));
  if (ran.has('essSongs')) await slice(c, 'decks', () => readDecks(c));
  await slice(c, 'audio', () => settleAudio(c));
}
