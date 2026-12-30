/**
 * A plugin bridge's panel state and the actions behind its buttons, its Settings tab's and its tools' [0.41.0]. The rules
 * are engine/unrealBridge.ts (pure); the native calls and the one status poll are engine/bridgeLink.ts; the pushes of the
 * transport, the lanes and the moods are engine/bridgeFeed.ts.
 *
 * Made once for each bridge [0.72.0] — unrealStore.ts for UNREAL BRIDGE, blenderStore.ts for BLENDER BRIDGE. What differs
 * is in bridgeProduct.ts (the words, the ports, the tolerance) and in the store that makes it.
 *
 *   TEST LIVE     the program that drives the panel applies the lanes as StruKture plays them (off: it puts everything back)
 *   RE-READ       what the program has open: its things and their keyable number properties, the panel's CREATE LANES list
 *   CREATE LANES  KEYFRAMES lanes named "Actor › Property [lo..hi]", one key at the current value (one undo step)
 *   BAKE          a Level Sequence, or keyframes, of the active song's bound lanes, checked at every frame, stamped on the song
 *
 * Network LOG lines (pairings, refusals, timeouts) are the native host's; the store logs what the operator and a model
 * do here. No LOG line ever carries the bridge token.
 */
// these three come first, and stand on nothing of the engine: a store is made while its module loads, and the modules
// below import each other (settings.ts › this file › settings.ts), so only what is loaded before them can be read then
import { create } from 'zustand';
import { LS, readJSON, writeJSON } from '@/persist/local';
import { UNREAL_FPS_CHOICES } from './unrealProtocol';
import { basename, extname } from '@/persist/fs';
import { clearLogOnce, log, logOnce, logRepeat } from '@/log/log';
import { useApp, type Song } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { tcFps, tcToSec } from '@/time/smpte';
import { markProjectDirty, useProject } from './projectStore';
import { allSongData, E, onActiveSong, songDataFor, trackLabel, type KfPoint, type KfTrack } from './state';
import { SECCOLORS } from './analysis';
import { bumpKeyframes, trackValueAt, useKeyframes } from './keyframes';
import { pushUndo } from './notes';
import { useMoods } from './moods';
import { useTransport } from './clock';
import { exportLanes, moodAmount, moodReach, type MoodReach } from './lightactExport';
import { evaluateScalar, sampleKeys } from './parameterEvaluation';
import { secondsToBeat, type TempoRange } from './tempoMap';
import { songChannel } from './channel';
import { nameList } from './showChecks/util';
import { transportReading } from './transportReading';
import { currentLanesFeed } from './lanesFeedSource';
import type { LanesFeed } from './lanesFeedTypes';
import { BLENDER, UNREAL, bridgeAvailable, type BridgeProduct } from './bridgeProduct';
import { bridgePrefs, saveBridgePrefs, type BridgeLink } from './bridgeLink';
import type { BridgeFeed } from './bridgeFeed';
import {
  UNREAL_LIVE_NOT_DRAWING_MS, UNREAL_MAX_PROPERTIES, UNREAL_RETRY_START_CODES, UNREAL_START_RETRY_MS, UNREAL_TOKEN_CONFIRM_MS, UNREAL_TOKEN_SHOW_MS,
  normalizeBakeReport, normalizeBindings, normalizeInspect, bridgePortProblem, readUnrealBridgePrefs, unrealAssetName, unrealBakeLines, unrealClock, unrealFailText, unrealFps, unrealFpsText,
  unrealIdleLogLine, unrealIdleMs, unrealKeysVersion, unrealLaneName, unrealLanesKey, unrealLaneTarget, unrealLiveLine, unrealNormalizedValue, unrealPickKey, unrealReadsBack,
  unrealRefusalText, unrealStampAt, unrealSuggestedRange, unrealWhere, unrealWho,
  type UnrealBakeReportRead, type UnrealBakeStamp, type UnrealBindingsRead, type UnrealBridgePrefs, type UnrealFps, type UnrealFpsChoice, type UnrealLevelActor,
  type UnrealLevelProperty, type UnrealLevelRead, type UnrealSongRecord,
} from './unrealBridge';
import {
  isUnrealToken, normalizeUnrealToken, UNREAL_HEARD_SEC, unrealTokenHint,
  type UnrealBakeExisting, type UnrealBakeRequestBody, type UnrealBridgeStatus, type UnrealConnection, type UnrealRequestState,
} from './unrealProtocol';

// ---------- the shapes ----------

/**
 * How long the page waits on a RE-READ, a CANCEL or an OPEN IN UNREAL: the host settles each (its 20 s or 5 s deadline
 * runs from when the line goes out, and behind a BAKE's body still going out that can be seconds later), so this is only
 * a backstop — a page timeout of its own would say "did not answer" of a request still on its way [0.41.0].
 */
export const BRIDGE_ACK_WAIT_MS = 120000;

/** BAKE's choices on this device (LS.unreal, LS.blender). */
export interface BridgeBakeSettings { fps: UnrealFpsChoice; includeAudio: boolean; startAt: 'song' | 'timecode' }

/** A BAKE asked of the program: what was sent, and the feed it was flushed from (the stamp and the gap are made from it). */
export interface BridgeBakeRun {
  id: string; songId: string; songName: string; assetName: string; fps: UnrealFps; fpsChoice: UnrealFpsChoice; startAt: 'song' | 'timecode';
  includeAudio: boolean; replace: boolean; keysVersion: string; laneIds: string[]; lanesVersion: string; moods: { name: string; weight: number }[]; feed: LanesFeed; startedAt: number;
}
/** What a good bake's report says in numbers (unreal_bake and blender_bake answer it). */
export interface BridgeBakeResult {
  startTimecode: string; worstError: number; gapToPlayback: number | null; frames: number; fps: UnrealFps; moods: string;
  audio: { included: boolean; assetPath: string }; lanes: string[]; stamped: boolean; testClient: boolean;
}
/** The report the BAKE row shows for a song. */
export interface BridgePanelReport { songId: string; at: string; ok: boolean; lines: string[]; notes: string[]; assetPath: string; error?: string; result?: BridgeBakeResult }
export type BridgeBakeOutcome = { kind: 'report'; report: BridgePanelReport } | { kind: 'confirm'; assetPath: string } | { kind: 'started'; id: string };

export interface BridgeState extends BridgeBakeSettings {
  live: boolean;
  /** when TEST LIVE went on (Date.now() ms): a hello from before says nothing about it */
  liveAt: number;
  /** StruKture stopped unexpectedly last time with TEST LIVE on: the panel offers TEST LIVE AGAIN */
  liveAgain: boolean;
  inspect: UnrealLevelRead | null;
  /** the RE-READ request waiting for its answer */
  inspecting: string | null;
  bindings: UnrealBindingsRead | null;
  bake: BridgeBakeRun | null;
  /** REPLACE? — `message`: what the program said is there */
  confirm: { assetPath: string; existing: UnrealBakeExisting | null; run: BridgeBakeRun; message?: string } | null;
  reports: Record<string, BridgePanelReport>;
  /** properties ticked for CREATE LANES (unrealPickKey) with the range each lane will map onto */
  picked: Record<string, { lo: number; hi: number }>;
  filter: string;
  error: string;
  /** NEW TOKEN's second click confirms until then (Date.now() ms) */
  tokenConfirmUntil: number;
  /** 👁 SHOW TOKEN shows the token until then */
  tokenShownUntil: number;
  lastInspectAt: number;
  rev: number;
}

export interface CreatedBridgeLanes { created: { id: string; name: string; value: number }[]; skipped: { name: string; why: string }[] }

/** A song with a bake stamp (bakedSongs). */
export type BridgeBakedSong = { songId: string; stale: false | 'lanes' | 'fps'; at: string; bakedAt: string };

export type BridgeStore = ReturnType<typeof makeBridgeStore>;

/**
 * `link` and `loadFeed` come as functions: a store can be made while the modules it stands on are still loading (they
 * import each other in a circle), and nothing here reads them before somebody presses something. `onAsk`: the program
 * asked StruKture to do something (BLENDER BRIDGE).
 */
export function makeBridgeStore(P: BridgeProduct, link: () => BridgeLink, loadFeed: () => Promise<Pick<BridgeFeed, 'flushFeed'>>, opts: { onAsk?: () => void } = {}) {
  const BAKE_DEFAULTS: BridgeBakeSettings = { fps: 'project', includeAudio: true, startAt: 'song' };

  function readBakeSettings(): BridgeBakeSettings {
    const s = readJSON<Partial<Record<keyof BridgeBakeSettings, unknown>>>(LS[P.key], {});
    return {
      fps: (UNREAL_FPS_CHOICES as readonly unknown[]).includes(s.fps) ? s.fps as UnrealFpsChoice : BAKE_DEFAULTS.fps,
      includeAudio: s.includeAudio !== false,
      startAt: s.startAt === 'timecode' ? 'timecode' : 'song',
    };
  }

  const initial = (): BridgeState => ({
    ...readBakeSettings(), live: false, liveAt: 0, liveAgain: false, inspect: null, inspecting: null, bindings: null, bake: null, confirm: null, reports: {}, picked: {}, filter: '', error: '',
    tokenConfirmUntil: 0, tokenShownUntil: 0, lastInspectAt: 0, rev: 0,
  });
  const use = create<BridgeState>(initial);
  const set = (patch: Partial<BridgeState>) => use.setState((s) => ({ ...patch, rev: s.rev + 1 }));

  // ---------- small reads ----------

  const prefs = (): UnrealBridgePrefs => bridgePrefs(P);
  const primary = (): UnrealConnection | null => link().use.getState().status?.primary ?? null;
  const livePlaying = (): boolean => use.getState().live && useTransport.getState().playing;
  /** How long TEST LIVE has been on (ms; 0 while off) — the TEST LIVE line, SHOW CHECK and the status tool judge a quiet program by it. */
  function liveForMs(): number {
    const u = use.getState();
    return u.live ? Math.max(0, Date.now() - u.liveAt) : 0;
  }
  const activeSong = (): Song | undefined => (E.songId ? useApp.getState().songs.find((s) => s.id === E.songId) : undefined);
  function requireAvail(): void { const a = bridgeAvailable(P); if (!a.ok) throw new Error(a.reason); }
  function recordFor(songId: string): UnrealSongRecord {
    const d = songDataFor(songId);
    return (d[P.key] ??= { lanes: [] });
  }
  const NO_PROGRAM = `No ${P.app} drives the panel — connect StruKture Link first.`;
  const NOT_WHILE_LIVE = `Settings › ${P.bridge} — not changed while TEST LIVE plays: ${P.app} would drop for a moment. Pause, or switch TEST LIVE off, then change it.`;
  /** The music channel's other side: where a left / right song carries its timecode. */
  const tcSide = (s: Song): 'left' | 'right' => (songChannel(s) === 'left' ? 'right' : 'left');

  /** A lane's name as the panel shows it ("Track N" when unnamed), in its own song. */
  function laneNameIn(songId: string, id: string): string | null {
    const tracks = songId === E.songId ? E.kfTracks : allSongData().get(songId)?.kfTracks ?? [];
    const i = tracks.findIndex((t) => t.id === id);
    return i >= 0 ? trackLabel(tracks[i], i) : null;
  }

  // ---------- boot and the watchers ----------

  let watching = false;
  let liveAgainSaid = false;
  let lastRevs = { inspect: 0, bindings: 0, bake: 0, ask: 0 };
  let bindingsTimer: ReturnType<typeof setTimeout> | null = null;
  let bindingsAt = 0;

  /** Install the store's subscriptions once: the host's answers, the active song, the project. */
  function ensureWatchers(): void {
    if (watching) return;
    watching = true;
    link().use.subscribe((s) => onStatus(s.status));
    onActiveSong((id) => {
      const { bake: b, confirm: c } = use.getState();
      if (b && id !== b.songId) cancelForSongChange(b);
      // REPLACE? is a question about one song's Level Sequence: answered for another song it would bake that one with the
      // first one's expect
      if (c && id !== c.run.songId) {
        set({ confirm: null });
        log('info', P.key, `BAKE — REPLACE? for ${c.assetPath} dropped: the active song changed; nothing baked (BAKE ${c.run.songName} again to replace it)`);
      }
    });
    useProject.subscribe((s, p) => {
      if ((p.loading && !s.loading) || s.path !== p.path) set({ inspect: null, bindings: null, confirm: null, reports: {}, picked: {} });
      if (s.name !== p.name) void link().setInfo(s.name).catch(() => undefined);
    });
  }

  /** A bake is of the song BAKE was pressed for: another song active, the program is asked to stop it (its ack ends it). */
  function cancelForSongChange(b: BridgeBakeRun): void {
    void link().request('bakeCancel', { bake: b.id }).catch(() => undefined);
    log('info', P.key, 'BAKE — cancelled: the active song changed during the bake');
  }

  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retrying = false;

  /** A start that failed for a reason that can clear by itself (the adapter not up yet, the port still held), with the switch on. */
  function startWorthRetrying(st: ReturnType<BridgeLink['use']['getState']>['status']): boolean {
    return !!st && !st.running && prefs().on && UNREAL_RETRY_START_CODES.includes(st.errorCode ?? '') && bridgeAvailable(P).ok;
  }

  /**
   * Such a start is tried again every UNREAL_START_RETRY_MS while the switch is on — at boot the show switch may not have
   * power yet, the cable or the dongle may come later, a StruKture still closing may hold the port. Each try is in the LOG:
   * the host's failure line is one line, ×N as it comes back (unrealLink), and the host says when it listens.
   */
  function retryStartSoon(st: ReturnType<BridgeLink['use']['getState']>['status']): void {
    if (retryTimer || retrying || !startWorthRetrying(st)) return;
    retryTimer = setTimeout(() => { retryTimer = null; void retryStart(); }, UNREAL_START_RETRY_MS);
  }

  async function retryStart(): Promise<void> {
    if (!startWorthRetrying(link().use.getState().status)) return;
    retrying = true;
    try { await link().startBridge({ live: use.getState().live }); } catch (e) { logOnce('warn', P.key, `${P.key}-start-retry`, `${P.bridge} — ${(e as Error).message}`); }
    finally { retrying = false; }
    retryStartSoon(link().use.getState().status);
  }

  /** the program the LOG last said applies none of the lanes ('' = none said) */
  let idleSaid = '';

  /**
   * A following program that has applied none of the lanes for 3 s while TEST LIVE is on (its hello is not live): one LOG
   * warning a stretch, with why as far as StruKture can tell, and a line once it applies them again — as the host says "has
   * not drawn the lanes" of a busy editor. Follow off, TEST LIVE off or another program end it without a line.
   */
  function noteIdle(st: UnrealBridgeStatus): void {
    const p = st.primary;
    const heard = !!p && p.helloAgoSec != null && p.helloAgoSec <= UNREAL_HEARD_SEC;
    const live = use.getState().live && st.running;
    const idle = p && heard && live ? unrealIdleMs(p, liveForMs()) : null;
    if (p && idle != null && idle > UNREAL_LIVE_NOT_DRAWING_MS) {
      if (!idleSaid) { idleSaid = p.clientId || p.host; log('warn', P.key, unrealIdleLogLine(st, p, P)); }
      return;
    }
    if (idleSaid && p && live && p.live && (p.clientId || p.host) === idleSaid) log('info', P.key, `TEST LIVE — "${unrealWho(p)}" applies the lanes again`);
    idleSaid = '';
  }

  /** What a new status means for the store: TEST LIVE AGAIN, a new level read, new bindings, a bake from the program's own panel, a start to try again, a program that applies nothing. */
  function onStatus(st: ReturnType<BridgeLink['use']['getState']>['status']): void {
    if (!st) return;
    retryStartSoon(st);
    noteIdle(st);
    if (st.lastExit === 'unclean-live' && !liveAgainSaid) { liveAgainSaid = true; set({ liveAgain: true }); }
    const revs = st.revs ?? { inspect: 0, bindings: 0, bake: 0 };
    const u = use.getState();
    if (revs.inspect > lastRevs.inspect) {
      lastRevs.inspect = revs.inspect;
      const sum = st.summaries?.inspect;
      if (sum && (sum.origin === P.key || (!u.inspecting && !u.inspect))) void takeLevel(sum.origin === P.key).catch(() => undefined);
    }
    if ((revs.ask ?? 0) > lastRevs.ask) { lastRevs.ask = revs.ask ?? 0; opts.onAsk?.(); }
    if (revs.bindings > lastRevs.bindings) { lastRevs.bindings = revs.bindings; takeBindingsSoon(); }
    if (revs.bake > lastRevs.bake) {
      lastRevs.bake = revs.bake;
      const sum = st.summaries?.bake;
      if (sum?.origin === P.key) log('info', P.key, `BAKE — ${P.app} baked ${sum.assetPath || P.aBake} from its own panel${sum.fake ? ' (a TEST CLIENT; nothing is stamped)' : ''} — nothing is stamped on the song`);
    }
  }

  const levelLine = (prefix: string, r: UnrealLevelRead) => {
    const props = r.actors.reduce((n, a) => n + a.properties.length, 0);
    return `${prefix}${r.project} › ${r.level}: ${r.actors.length} ${r.actors.length === 1 ? P.thing : P.things}, ${props} keyable propert${props === 1 ? 'y' : 'ies'}${r.truncated ? ` (${P.app} listed the first ${r.propertiesListed} of ${r.propertiesMatching})` : ''}`;
  };

  /** An inspect the program sent unasked (a level change), or the last one of the host's when the panel has none. */
  async function takeLevel(unasked: boolean): Promise<void> {
    const t = await link().takeWithMeta<unknown>('inspect', 'latest');
    const r = normalizeInspect(t.data, Date.now(), { origin: t.origin, fake: t.fake });
    set({ inspect: r, picked: picksIn(r), lastInspectAt: Date.now() });
    if (unasked) log('info', P.key, levelLine(`${P.app}'s ${P.place} — `, r));
  }

  /** The CREATE LANES ticks (and the ranges typed) of the properties a new level read still has: a read never drops them. */
  function picksIn(read: UnrealLevelRead): BridgeState['picked'] {
    const have = new Set(read.actors.flatMap((a) => a.properties.map((p) => unrealPickKey(a, p))));
    return Object.fromEntries(Object.entries(use.getState().picked).filter(([k]) => have.has(k)));
  }

  function takeBindingsSoon(): void {
    if (bindingsTimer) return;
    const wait = Math.max(0, 500 - (Date.now() - bindingsAt));
    bindingsTimer = setTimeout(() => {
      bindingsTimer = null;
      bindingsAt = Date.now();
      void takeBindings().catch(() => undefined);
    }, wait);
  }

  async function takeBindings(): Promise<void> {
    const t = await link().takeWithMeta<unknown>('bindings', 'latest');
    const b = normalizeBindings(t.data, Date.now(), { fake: t.fake });
    set({ bindings: b });
    const songId = E.songId;
    if (!songId || b.song !== songId || b.fake || primary()?.fake) return;
    const rec = recordFor(songId);
    for (const r of b.rows) if (r.status === 'ok' && !rec.lanes.includes(r.laneId) && E.kfTracks.some((x) => x.id === r.laneId)) rec.lanes.push(r.laneId);
    const missing = missingLanes();
    if (missing.length) logOnce('warn', P.key, `${P.key}-missing-${songId}`, `${P.app} finds no ${P.thing} for ${nameList(missing.map((m) => m.name), 3)} in its ${P.place}`);
    else clearLogOnce(`${P.key}-missing-${songId}`);
  }

  /**
   * At start (App.tsx), in the desktop app: the store's watchers, the host's status, and the bridge started when Settings ›
   * the bridge says so (a network picked, the switch on). TEST LIVE always starts off.
   */
  function boot(): void {
    if (!bridgeAvailable(P).ok) return;
    ensureWatchers();
    // the saved prefs through the full rule once (a port another part of StruKture uses goes back to 47930)
    const full = readUnrealBridgePrefs(prefs(), P);
    if (full.port !== prefs().port) {
      log('warn', P.key, `${P.bridge} — its saved port ${prefs().port} cannot be its own (${bridgePortProblem(prefs().port, P) || 'not a port'}): it listens on ${full.port} now; type that port in ${P.app} too if you typed the old one there`);
      saveBridgePrefs(P, { port: full.port });
    }
    const pf = prefs();
    void link().refreshStatus();
    if (pf.on && pf.iface) void link().startBridge().catch((e: Error) => log('warn', P.key, `${P.bridge} — ${e.message}`));
  }

  // ---------- Settings › the bridge ----------

  /** The switch: on needs a network; off lets the program go (TEST LIVE off first, so it puts its actors back). */
  async function setOn(on: boolean): Promise<void> {
    if (on) {
      const a = bridgeAvailable(P);
      // one line however often the switch is clicked (a click is one try, counted ×N): nothing else calls it
      if (!a.ok) { logRepeat('warn', P.key, `${P.key}-switch-refused`, `Settings › ${P.bridge} — ${a.reason}`); return; }
      // no network picked yet: the suggested adapter, else this computer only — the switch never stays off for want of one
      if (!prefs().iface) prefillNetwork(await link().refreshInterfaces().catch(() => link().use.getState().interfaces));
      ensureWatchers();
      saveBridgePrefs(P, { on: true });
      try { await link().startBridge({ live: use.getState().live }); } catch (e) { log('warn', P.key, `${P.bridge} — ${(e as Error).message}`); }
      return;
    }
    // off at once, before the stop is awaited: a 5 s try due meanwhile would otherwise start the bridge behind the switch
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    saveBridgePrefs(P, { on: false });
    try {
      if (use.getState().live) await stopLive().catch(() => undefined);
      await link().stopBridge();
    } catch (e) { log('warn', P.key, `${P.bridge} — ${(e as Error).message}`); }
  }

  /** The network, the port, the beacon and routed computers: saved, and the bridge reconfigured or restarted when on. */
  async function setNet(patch: Partial<Pick<UnrealBridgePrefs, 'iface' | 'ifaceName' | 'port' | 'beacon' | 'allowRouted'>>): Promise<void> {
    const pf = prefs();
    if (patch.port !== undefined) {
      const other = P.key === 'unreal' ? BLENDER : UNREAL;
      const why = bridgePortProblem(patch.port, P) || (patch.port === bridgePrefs(other).port ? `the ${other.bridge} uses ${patch.port}` : '');
      if (why) { log('warn', P.key, `Settings › ${P.bridge} — port ${String(patch.port)} not taken: ${why}`); return; }
    }
    const moves = (patch.iface !== undefined && patch.iface !== pf.iface) || (patch.port !== undefined && patch.port !== pf.port);
    if (moves && livePlaying()) { log('warn', P.key, NOT_WHILE_LIVE); return; }
    const next: Partial<UnrealBridgePrefs> = { ...patch };
    if (patch.iface !== undefined && patch.ifaceName === undefined) next.ifaceName = link().use.getState().interfaces.find((n) => n.address === patch.iface)?.name ?? (patch.iface === pf.iface ? pf.ifaceName : '');
    const changed = (Object.keys(next) as (keyof UnrealBridgePrefs)[]).some((k) => next[k] !== pf[k]);
    // the same setting again changes nothing (a native select never even fires for the option it shows): ↻ REFRESH
    // NETWORKS is the try-now of a bridge that does not listen
    if (!changed) return;
    saveBridgePrefs(P, next);
    if (prefs().on) {
      try { await link().startBridge({ live: use.getState().live }); } catch (e) { log('warn', P.key, `${P.bridge} — ${(e as Error).message}`); }
    }
  }

  /**
   * ↻ REFRESH NETWORKS: this computer's adapters listed again (the show network suggested when none is picked) and, with
   * the switch on and the bridge not listening, a start tried now — after the cable goes in, nobody waits for the next 5 s
   * try. Its outcome is the host's LOG line: "on — listening", or the failure line counting one more try.
   */
  async function refreshNetworks(): Promise<void> {
    prefillNetwork(await link().refreshInterfaces());
    // a 5 s try already on its way is this one
    if (!prefs().on || retrying || link().use.getState().status?.running !== false) return;
    try { await link().startBridge({ live: use.getState().live }); } catch (e) { log('warn', P.key, `${P.bridge} — ${(e as Error).message}`); }
  }

  /**
   * When the tab opens (or the bridge is switched on) with no network picked: the suggested adapter (wired, no gateway),
   * else THIS COMPUTER ONLY — it opens nothing on any network, and a program on this computer connects at once. Most PCs'
   * wired adapter has a gateway (the house router), so no adapter is suggested there and the switch stayed off, its reason
   * only in the LOG. Said in the LOG either way.
   */
  function prefillNetwork(list = link().use.getState().interfaces): void {
    if (prefs().iface !== '') return;
    const n = P.firstNetwork === 'show' ? (list ?? []).find((x) => x.suggested) : undefined;
    if (!n) {
      saveBridgePrefs(P, { iface: '127.0.0.1', ifaceName: '' });
      if (P.firstNetwork === 'computer') {
        log('info', P.key, `Settings › ${P.bridge} — the bridge serves THIS COMPUTER ONLY; for ${P.an} on another computer, pick its network under Network`);
        return;
      }
      log('info', P.key, `Settings › ${P.bridge} — no wired show adapter without a gateway here, so the bridge serves THIS COMPUTER ONLY (${P.an} on this computer) — for ${P.app} on another computer, pick its network under Network`);
      return;
    }
    saveBridgePrefs(P, { iface: n.address, ifaceName: n.name });
    log('info', P.key, `Settings › ${P.bridge} — suggested the show network: ${n.name} ${n.address} (wired, no gateway) — change it under Network`);
  }

  /** NEW TOKEN: the first click asks, a second within 4 s makes it (the host's event says so; every program pairs again). */
  async function askNewToken(): Promise<void> {
    if (livePlaying()) { log('warn', P.key, `Settings › ${P.bridge} — no new token while TEST LIVE plays: ${P.app} would drop for a moment. Pause, or switch TEST LIVE off, then make it.`); return; }
    const now = Date.now();
    if (now >= use.getState().tokenConfirmUntil) { set({ tokenConfirmUntil: now + UNREAL_TOKEN_CONFIRM_MS }); return; }
    set({ tokenConfirmUntil: 0 });
    try { await link().newToken(); } catch (e) { log('warn', P.key, `Settings › ${P.bridge} — ${(e as Error).message}`); }
  }

  /** SET TOKEN: the token StruKture Link already holds (after a reinstall). The LOG never prints it. */
  async function setTokenText(text: string): Promise<void> {
    const norm = normalizeUnrealToken(text);
    if (!isUnrealToken(norm)) { log('warn', P.key, `Settings › ${P.bridge} — that is not a bridge token (20 letters and digits, like 7K3Q-9XWM-2PDA-H4TN-ZB8R)`); return; }
    if (livePlaying()) { log('warn', P.key, `Settings › ${P.bridge} — the token was not set while TEST LIVE plays: ${P.app} would drop for a moment. Pause, or switch TEST LIVE off, then set it.`); return; }
    try {
      const r = await link().setToken(norm);
      if (!r.ok) log('warn', P.key, `Settings › ${P.bridge} — ${r.error === 'not a bridge token' ? 'that is not a bridge token' : r.error}`);
    } catch (e) { log('warn', P.key, `Settings › ${P.bridge} — ${(e as Error).message}`); }
  }

  /** COPY TOKEN (the panel): the whole token onto the clipboard, never into the LOG; lifts every lockout. */
  async function copyToken(): Promise<void> {
    const token = link().use.getState().status?.token;
    if (!token) { log('warn', P.key, `${P.bridge} — the bridge token is made when the bridge first starts: switch it on in Settings › ${P.bridge}`); return; }
    try {
      if (!navigator.clipboard?.writeText) throw new Error('no clipboard');
      await navigator.clipboard.writeText(token);
      log('info', P.key, `Bridge token copied to the clipboard — paste it into StruKture Link on the ${P.app} computer`);
      void link().clearLockouts();
    } catch {
      log('warn', P.key, 'the clipboard is not available — press SHOW TOKEN and type it into StruKture Link');
    }
  }

  /** 👁 SHOW TOKEN: the whole token for 10 s; lifts every lockout. */
  function showToken(): void {
    set({ tokenShownUntil: Date.now() + UNREAL_TOKEN_SHOW_MS });
    void link().clearLockouts();
    log('info', P.key, `Settings › ${P.bridge} — the bridge token is shown for 10 s`);
  }

  // ---------- TEST LIVE ----------

  async function startLive(): Promise<void> {
    requireAvail();
    if (!prefs().on) throw new Error(`Switch the bridge on in Settings › ${P.bridge} first — it listens on the network.`);
    if (!link().use.getState().status?.running) throw new Error(`The bridge is not listening — Settings › ${P.bridge} says why.`);
    ensureWatchers();
    await link().setLiveNative(true, 'operator');
    set({ live: true, liveAt: Date.now(), liveAgain: false, error: '' });
    const p = primary();
    const song = activeSong();
    log('info', P.key, p ? `TEST LIVE on — "${p.host}" follows the playhead and plays the lanes of ${song ? song.name : 'no song (open one in the set list)'}` : `TEST LIVE on — waiting for ${P.app}: none drives the panel yet (Settings › ${P.bridge} has the token)`);
  }

  /** TEST LIVE off by the operator: the program lets go and puts back the actors it moved. */
  async function stopLive(): Promise<void> {
    if (bridgeAvailable(P).ok) await link().setLiveNative(false, 'operator');
    set({ live: false });
    log('info', P.key, `TEST LIVE off — ${P.app} lets go and puts back ${P.moved}`);
  }

  // ---------- RE-READ ----------


  /** RE-READ: the program's open level (refresh false: the last read, when there is one). */
  async function inspect({ refresh = true }: { refresh?: boolean } = {}): Promise<UnrealLevelRead> {
    requireAvail();
    const s = use.getState();
    if (!refresh && s.inspect) return s.inspect;
    if (!primary()) throw new Error(NO_PROGRAM);
    if (livePlaying()) throw new Error(`stop the transport first — reading the ${P.place} stalls ${P.app} for a moment`);
    if (s.inspecting) throw new Error(`${P.app} is reading its ${P.place} already — a moment`);
    ensureWatchers();
    const { id } = await link().request('inspectRequest', { filter: '', maxProperties: UNREAL_MAX_PROPERTIES });
    set({ inspecting: id, error: '' });
    try {
      const r = await link().waitRequest(id, BRIDGE_ACK_WAIT_MS);
      if (r.state === 'failed') {
        // the native event already said a timeout: the store adds no line
        throw new Error(r.code === 'timeout' ? `${P.app} did not answer RE-READ in 20 s — is StruKture Link running in ${P.host}?` : r.code === 'disconnected' ? `${P.app} disconnected during RE-READ` : r.error || `RE-READ did not finish (${r.code || 'failed'})`);
      }
      const t = await link().takeWithMeta<Record<string, unknown>>('inspect', id);
      if (t.data && t.data.ok === false) throw new Error(`${P.app} could not read its ${P.place}${typeof t.data.error === 'string' && t.data.error ? `: ${t.data.error}` : ''}`);
      const read = normalizeInspect(t.data, Date.now(), { origin: t.origin, fake: t.fake });
      // RE-READ (and the inspect tool, a read) keeps the operator's ticks and ranges of the properties the level still has
      set({ inspect: read, picked: picksIn(read), lastInspectAt: Date.now() });
      log('info', P.key, levelLine('RE-READ — ', read));
      return read;
    } catch (e) {
      set({ error: (e as Error).message });
      throw e;
    } finally {
      set({ inspecting: null });
    }
  }

  // ---------- CREATE LANES ----------

  /** What a binding row of the active song drives (any status but no-actor) matches this property. */
  function boundByRows(rows: UnrealBindingsRead['rows'], actor: UnrealLevelActor, p: UnrealLevelProperty): string | null {
    const low = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();
    for (const r of rows) {
      if (r.status === 'no-actor') continue;
      const a = low(r.actor);
      if ((a === low(actor.label) || a === low(actor.name)) && low(r.property) === low(p.name) && (r.component == null || low(r.component) === low(p.component))) return r.lane || laneNameIn(E.songId ?? '', r.laneId) || r.laneId;
    }
    return null;
  }

  /** The lane that drives each property of the last read already (by the program's bindings, or by its name reading back), keyed by unrealPickKey. */
  function lanesByProperty(): Map<string, string> {
    const out = new Map<string, string>();
    const u = use.getState();
    if (!u.inspect || !E.songId) return out;
    const rows = u.bindings && u.bindings.song === E.songId ? u.bindings.rows : [];
    for (const actor of u.inspect.actors) for (const p of actor.properties) { const lane = boundByRows(rows, actor, p); if (lane) out.set(unrealPickKey(actor, p), lane); }
    E.kfTracks.forEach((t, i) => {
      const hit = unrealLaneTarget(t.name, u.inspect!.actors);
      if (hit && !out.has(unrealPickKey(hit.actor, hit.prop))) out.set(unrealPickKey(hit.actor, hit.prop), trackLabel(t, i));
    });
    return out;
  }

  /** New lanes into the active song: one undo step, the song's record, one LOG line that starts with `what`. */
  function pushLanes(make: KfTrack[], what: string): void {
    pushUndo({ label: `${P.bridge} › ${what}` });
    E.kfTracks.push(...make);
    bumpKeyframes();
    const rec = recordFor(E.songId!);
    for (const t of make) if (!rec.lanes.includes(t.id)) rec.lanes.push(t.id);
    log('info', P.key, `${what} — ${make.length} lane${make.length === 1 ? '' : 's'}: ${make.map((t) => t.name).join(', ')}`);
  }

  /** A lane with one key at 0 s, in the next colour. */
  function freshLane(name: string, value: number, pending: readonly KfTrack[]): KfTrack {
    return { id: newLaneId(pending), name, addr: '', color: SECCOLORS[(E.kfTracks.length + pending.length) % SECCOLORS.length], smooth: false, keys: [[0, value, 'linear']] };
  }

  function newLaneId(pending: readonly KfTrack[]): string {
    let id = '';
    do id = 'kt' + Math.round(Math.random() * 1e6); while (E.kfTracks.some((t) => t.id === id) || pending.some((t) => t.id === id));
    return id;
  }

  /**
   * A KEYFRAMES lane in the active song for each property: named `Actor › Property [lo..hi]` (the component too when the
   * actor has two properties of that name), one linear key at beat 0 on the property's current value. A name a lane has,
   * a property a lane drives, an actor label that does not read back, a property with no number: skipped. One undo step.
   */
  function createLanes(props: readonly { actor: UnrealLevelActor; prop: UnrealLevelProperty; lo?: number; hi?: number }[]): CreatedBridgeLanes {
    const out: CreatedBridgeLanes = { created: [], skipped: [] };
    if (!E.songId) throw new Error('open a song first — the lanes are the song’s');
    const actors = use.getState().inspect?.actors ?? [];
    const taken = new Set(E.kfTracks.map((t) => t.name.trim().toLowerCase()));
    const bound = lanesByProperty();
    const make: KfTrack[] = [];
    for (const { actor, prop: p, lo: wantLo, hi: wantHi } of props) {
      const r = unrealSuggestedRange(p, P);
      const lo = wantLo ?? r.lo, hi = wantHi ?? r.hi;
      const name = unrealLaneName(actor.label, p, lo, hi);
      const label = `${actor.label} › ${p.ambiguous ? `${p.component} › ` : ''}${p.name}`;
      if (taken.has(name.trim().toLowerCase())) { out.skipped.push({ name, why: 'a lane of that name exists' }); continue; }
      if (bound.has(unrealPickKey(actor, p))) { out.skipped.push({ name: label, why: 'a lane drives it already' }); continue; }
      if (!unrealReadsBack(name, actors, actor, p)) { out.skipped.push({ name: label, why: `the ${P.thing}’s ${P.label} does not read back from a lane name (rename it in ${P.app}’s ${P.list} — no › > :: or /)` }); continue; }
      if (p.value == null || !Number.isFinite(p.value)) { out.skipped.push({ name: label, why: `${P.app} gave no number for it` }); continue; }
      const value = unrealNormalizedValue(p, lo, hi);
      make.push(freshLane(name, value, make));
      taken.add(name.trim().toLowerCase());
      bound.set(unrealPickKey(actor, p), name);
      out.created.push({ id: make[make.length - 1].id, name, value });
    }
    if (make.length) pushLanes(make, 'CREATE LANES');
    for (const s of out.skipped) log('info', P.key, `CREATE LANES — skipped ${s.name}: ${s.why}`);
    set({ picked: {} });
    return out;
  }

  /** CREATE LANES for the ticked properties. */
  function createPicked(): CreatedBridgeLanes {
    const u = use.getState();
    const list = (u.inspect?.actors ?? []).flatMap((actor) => actor.properties.filter((p) => u.picked[unrealPickKey(actor, p)]).map((prop) => ({ actor, prop, ...u.picked[unrealPickKey(actor, prop)] })));
    return createLanes(list);
  }

  /** Tick or untick a property for CREATE LANES; a ticked one starts on the range CREATE LANES would give it. */
  function togglePicked(actor: UnrealLevelActor, p: UnrealLevelProperty, on?: boolean): void {
    const key = unrealPickKey(actor, p);
    const picked = { ...use.getState().picked };
    if (on ?? !picked[key]) { const r = unrealSuggestedRange(p, P); picked[key] = { lo: r.lo, hi: r.hi }; } else delete picked[key];
    set({ picked });
  }

  /** A ticked property's range (lo may be above hi: the lane runs the property backwards). */
  function setPickedRange(key: string, patch: Partial<{ lo: number; hi: number }>): void {
    const cur = use.getState().picked[key];
    if (!cur) return;
    const next = { ...cur, ...patch };
    if (!Number.isFinite(next.lo) || !Number.isFinite(next.hi)) return;
    set({ picked: { ...use.getState().picked, [key]: next } });
  }

  function setFilter(filter: string): void { set({ filter }); }

  // ---------- reads for the panel, SHOW CHECK and the tools ----------

  /** The active song's lanes the program binds: its binding rows for the song (ok, no keys, a problem), else the lanes whose names read back to the last level read. */
  function boundLanes(): Set<string> {
    const songId = E.songId;
    if (!songId) return new Set();
    const u = use.getState();
    if (u.bindings && u.bindings.song === songId) return new Set(u.bindings.rows.filter((r) => r.status === 'ok' || r.status === 'no-keys' || r.status === 'problem').map((r) => r.laneId));
    if (!u.inspect) return new Set();
    return new Set(E.kfTracks.filter((t) => unrealLaneTarget(t.name, u.inspect!.actors)).map((t) => t.id));
  }

  /** The moods that are up and the bound lanes each reshapes (MOODS UP, the status tool). */
  function moodsUp(): MoodReach[] {
    const bound = boundLanes();
    return moodReach(useMoods.getState().moods, exportLanes(E.kfTracks, E.paramGroups).filter((l) => bound.has(l.track.id)));
  }

  /** The active song's lanes the program finds no actor for — only lanes the bridge made or the program bound before; never from a test client. */
  function missingLanes(): { id: string; name: string }[] {
    const songId = E.songId;
    const b = use.getState().bindings;
    if (!songId || !b || b.song !== songId || b.fake || primary()?.fake) return [];
    const rec = allSongData().get(songId)?.[P.key];
    if (!rec?.lanes.length) return [];
    const out: { id: string; name: string }[] = [];
    for (const r of b.rows) {
      if (r.status !== 'no-actor' || !rec.lanes.includes(r.laneId)) continue;
      const name = laneNameIn(songId, r.laneId);
      if (name && !out.some((x) => x.id === r.laneId)) out.push({ id: r.laneId, name });
    }
    return out;
  }

  const bakedCache = new Map<string, { key: string; songs: unknown; value: BridgeBakedSong }>();

  /**
   * Set-list songs with a bake stamp, and whether it is stale: `lanes` when a baked lane changed since (its keys, name,
   * address, default, constant or group range, or the song's timing — a MOODS fader never counts), `fps` when the bake
   * followed TIMECODE's rate and TIMECODE runs at another now. `at` = HH:MM today, else YYYY-MM-DD; `bakedAt` = the
   * stamp's own ISO time (SHOW CHECK tells one bake from the next by it).
   *
   * A song not opened this session (a project opens only its active song's audio and analysis) has no timing in memory:
   * its lanes are judged alone (the stamp's lanesKey), its timing once it is opened — never "changed" for that alone.
   */
  function bakedSongs(ids: readonly string[]): BridgeBakedSong[] {
    const fps = useSettings.getState().set.fps;
    const kfRev = useKeyframes.getState().rev;
    const app = useApp.getState();
    const today = new Date().toDateString();
    const out: BridgeBakedSong[] = [];
    for (const id of ids) {
      const bake = allSongData().get(id)?.[P.key]?.bake;
      if (!bake) continue;
      const key = `${id}|${kfRev}|${app.analysisRev}|${fps}|${bake.at}|${bake.keysVersion}|${today}`;
      let hit = bakedCache.get(id);
      if (!hit || hit.key !== key || hit.songs !== app.songs) {
        let stale: false | 'lanes' | 'fps' = false;
        if (!bake.keysVersion) stale = 'lanes';
        else {
          try {
            const feed = currentLanesFeed(id, { kind: 'keys' }).feed;
            if (feed.song && !feed.song.analysed) { if (bake.lanesKey && unrealLanesKey(feed, bake.lanes) !== bake.lanesKey) stale = 'lanes'; }
            else if (unrealKeysVersion(feed, bake.lanes) !== bake.keysVersion) stale = 'lanes';
          } catch { /* no feed for it: say nothing */ }
        }
        if (!stale && bake.fpsChoice === 'project' && unrealFps('project', fps).label !== bake.fps.label) stale = 'fps';
        hit = { key, songs: app.songs, value: { songId: id, stale, at: unrealStampAt(bake.at), bakedAt: bake.at } };
        bakedCache.set(id, hit);
      }
      out.push(hit.value);
    }
    return out;
  }

  // ---------- BAKE ----------

  function setBakeSettings(patch: Partial<BridgeBakeSettings>): void {
    const s = use.getState();
    const next: BridgeBakeSettings = {
      fps: patch.fps !== undefined && (UNREAL_FPS_CHOICES as readonly string[]).includes(patch.fps) ? patch.fps : s.fps,
      includeAudio: typeof patch.includeAudio === 'boolean' ? patch.includeAudio : s.includeAudio,
      startAt: patch.startAt === 'song' || patch.startAt === 'timecode' ? patch.startAt : s.startAt,
    };
    set(next);
    writeJSON(LS[P.key], next);
  }

  /** ASSET: the active song's Level Sequence name, kept in its record (the project). */
  function setAssetName(raw: string): void {
    const song = activeSong();
    if (!song) return;
    const rec = recordFor(song.id);
    const name = unrealAssetName(raw, song.name);
    if (rec.assetName === name) return;
    rec.assetName = name;
    markProjectDirty('project');
    set({});
  }

  /** The asset name BAKE uses for the active song. */
  function assetFor(song: Song | undefined = activeSong()): string {
    if (!song) return '';
    // Blender bakes into the scene that is open: there is no name to choose
    if (P.key === 'blender') return primary()?.level || 'the scene';
    return allSongData().get(song.id)?.[P.key]?.assetName || unrealAssetName('', song.name);
  }

  /** The active song's lanes a BAKE takes: the program's binding rows (ok, no keys, a problem), else the lanes whose names read back. */
  function bakeLaneIds(): string[] {
    return [...boundLanes()];
  }

  /** Why BAKE cannot run now ('' = it can), in the order the panel says it (INCLUDE AUDIO as given, else the panel's). */
  function bakeBlocked(includeAudio: boolean = use.getState().includeAudio): string {
    if (!primary()) return NO_PROGRAM;
    const song = activeSong();
    if (!song || !E.A) return 'open a song with its analysis first — the lanes and the timing are the song’s';
    const u = use.getState();
    if (u.bake) return `the ${P.bridge} is baking already (${bakePct()} %)`;
    if (livePlaying()) return `stop the transport first — a bake stalls ${P.app} for seconds`;
    if (!bakeLaneIds().length) return `${P.app} binds no lane of ${song.name} — ${P.bindHint}`;
    if (includeAudio) {
      if (songChannel(song) !== 'stereo') return `${song.name} carries timecode on its ${tcSide(song)} side — ${P.app} would play it with the music: switch INCLUDE AUDIO off and import the music side in ${P.app}`;
      if (song.missing || !song.source) return `${song.name}'s audio file is missing — Relink audio… in its ⋯ menu first`;
      if (!song.fingerprint?.sha256) return `${song.name} has no audio fingerprint yet — StruKture sends only the file the song was made from: switch INCLUDE AUDIO off, or let the song finish loading`;
    }
    return '';
  }

  /** The running bake's progress, 0–100. */
  function bakePct(): number {
    const b = use.getState().bake;
    if (!b) return 0;
    const r = link().use.getState().status?.requests?.find((x) => x.id === b.id);
    return Math.max(0, Math.min(100, Math.round((r?.progress ?? 0) * 100)));
  }

  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  /**
   * BAKE: the active song's bound lanes, flushed to the program as a baked body (the moods that are up included), asked for a
   * Level Sequence at the chosen rate and start. Resolves with the report, or `confirm` when a sequence of that name exists
   * (REPLACE? in the panel), or — with `waitMs` (MCP) — `started` when the bake takes longer. `expect` (REPLACE only) names
   * the asset and revision an `exists` answer reported: the request then carries replace: true — never without it.
   */
  async function bake({ expect = null, waitMs, includeAudio }: { expect?: { assetPath: string; revision: string } | null; waitMs?: number; includeAudio?: boolean } = {}): Promise<BridgeBakeOutcome> {
    requireAvail();
    const replace = expect !== null;
    const withAudio = includeAudio ?? use.getState().includeAudio;
    const blocked = bakeBlocked(withAudio);
    if (blocked) throw new Error(blocked);
    ensureWatchers();
    const song = activeSong()!;
    const u = { ...use.getState(), includeAudio: withAudio };
    const projectFps = useSettings.getState().set.fps;
    await link().offerAudio();
    const { flushFeed } = await loadFeed();
    const flushed = await flushFeed({ baked: true });
    // the flush is of the song active when it ran: a song activated during these waits would put its lanes under this
    // song's asset (and a REPLACE's expect) — nothing is asked then
    if (E.songId !== song.id || flushed.feed.song?.id !== song.id) {
      const text = `BAKE — nothing asked of ${P.app}: the active song changed while ${song.name}'s lanes were being sent (BAKE again for the song now active)`;
      log('warn', P.key, text);
      throw new Error(text);
    }
    const laneIds = bakeLaneIds();
    const keysVersion = unrealKeysVersion(flushed.feed, laneIds);
    const boundSet = new Set(laneIds);
    const moods = moodReach(useMoods.getState().moods, exportLanes(E.kfTracks, E.paramGroups).filter((l) => boundSet.has(l.track.id))).map((r) => ({ name: r.mood.name, weight: r.mood.weight }));
    const fps = unrealFps(u.fps, projectFps);
    const assetName = assetFor(song);
    const fs = flushed.feed.song;
    const tcOffset = fs?.tcOffset ?? song.tcOffset ?? '00:00:00:00';
    const tcOffsetSec = fs?.tcOffsetSec ?? tcToSec(song.tcOffset, tcFps(projectFps).fps);
    const ext = extname(song.source).replace(/^\./, '');
    const body: UnrealBakeRequestBody = {
      song: { id: song.id, name: song.name }, lanesVersion: flushed.version, keysVersion: flushed.keysVersion, moodsVersion: flushed.moodsVersion, assetName,
      fps: fps.num / fps.den, fpsRational: [fps.num, fps.den], dropFrame: fps.df, startAt: u.startAt, tcOffset, tcOffsetSec,
      includeAudio: u.includeAudio,
      audio: u.includeAudio && song.fingerprint ? { sha256: song.fingerprint.sha256, size: song.fingerprint.size, name: basename(song.source), ext, channel: 'stereo' } : null,
      replace, expect, tolerance: P.tolerance, moods: 'baked',
    };
    const { id } = await link().request('bakeRequest', body as unknown as Record<string, unknown>);
    const run: BridgeBakeRun = { id, songId: song.id, songName: song.name, assetName, fps, fpsChoice: u.fps, startAt: u.startAt, includeAudio: u.includeAudio, replace, keysVersion, laneIds, lanesVersion: flushed.version, moods, feed: flushed.feed, startedAt: Date.now() };
    log('info', P.key, `BAKE asked — ${assetName} at ${unrealFpsText(fps)}, starting ${u.startAt === 'song' ? 'at 00:00:00:00' : `at ${tcOffset}`}, ${u.includeAudio ? "with the song's audio" : 'without audio'}, lanes ${flushed.version}${moods.length ? ` · moods up: ${moods.map((m) => `${m.name} ${moodAmount(m.weight)}`).join(', ')}` : ''}`);
    set({ bake: run, confirm: null, error: '' });
    // a song activated while the request went out came before the bake was there to cancel
    if (E.songId !== run.songId) cancelForSongChange(run);
    const done = finishBake(run);
    if (waitMs === undefined) return done;
    done.catch(() => undefined);
    return Promise.race([done, sleep(waitMs).then((): BridgeBakeOutcome => ({ kind: 'started', id }))]);
  }

  /** The gap (#44): for each baked lane whose moods clamp inside a segment, how far its mood-baked keys are from what StruKture plays, at every frame. */
  async function bakeGap(run: BridgeBakeRun, laneIds: readonly string[]): Promise<{ worst: number; clampLanes: number } | null> {
    const song = run.feed.song;
    if (!song || !song.beatDur) return null;
    const timing = { beatDur: song.beatDur, tempoMap: (song.tempoMap ?? undefined) as TempoRange[] | undefined };
    const frames = Math.max(0, Math.floor((song.durationSec * run.fps.num) / run.fps.den));
    let worst = 0, clampLanes = 0;
    for (const id of laneIds) {
      const l = run.feed.lanes.find((x) => x.id === id);
      if (!l || l.moodsExact !== false || !l.keysMoodBaked) continue;
      // one lane a slice: a long song never stalls the page
      await sleep(0);
      clampLanes++;
      const baked = l.keysMoodBaked as KfPoint[];
      const tr = { id: l.id, name: l.storedName, moodKey: l.moodKey, smooth: l.smooth, keys: l.keys as KfPoint[] };
      for (let k = 0; k <= frames; k++) {
        const t = (k * run.fps.den) / run.fps.num;
        const a = baked.length ? sampleKeys(baked, secondsToBeat(timing, t), l.smooth) : (l.constantMoodBaked ?? 0);
        const d = Math.abs(a - evaluateScalar(tr, timing, run.feed.moods ?? [], t, l.constant));
        if (d > worst) worst = d;
      }
    }
    return clampLanes ? { worst, clampLanes } : null;
  }

  const FAILED: Record<string, string> = {
    timeout: `${P.app} said nothing about the BAKE for 30 s — it was given up; check ${P.lookAt} in ${P.app}`,
    disconnected: `${P.app} left during the BAKE — its outcome is unknown; check ${P.lookAt} in ${P.app}`,
    stopped: `the ${P.bridge} stopped during the BAKE — its outcome is unknown; check ${P.lookAt} in ${P.app}`,
    [P.noneCode]: NO_PROGRAM,
  };

  async function finishBake(run: BridgeBakeRun): Promise<BridgeBakeOutcome> {
    const st: UnrealRequestState = await link().waitRequest(run.id, 31 * 60000);
    if (st.state === 'failed' && st.code === 'cancelled') {
      // the program's ack of the CANCEL ended the bake (the host settles it): said like a bakeReport `cancelled`
      log('info', P.key, 'BAKE — cancelled');
      const report: BridgePanelReport = { songId: run.songId, at: new Date().toISOString(), ok: false, lines: [unrealFailText({ code: 'cancelled', message: '' }, P)], notes: [], assetPath: '', error: 'cancelled' };
      set({ bake: null, reports: { ...use.getState().reports, [run.songId]: report }, error: '' });
      return { kind: 'report', report };
    }
    if (st.state === 'failed') {
      // the native event already said a timeout or a lost primary
      const error = FAILED[st.code] ?? (st.error || `the BAKE did not finish (${st.code || 'failed'})`);
      set({ bake: null, error });
      throw new Error(error);
    }
    let r: UnrealBakeReportRead;
    try {
      const t = await link().takeWithMeta<unknown>('bake', run.id);
      r = normalizeBakeReport(t.data, { origin: t.origin, fake: t.fake });
    } catch (e) {
      set({ bake: null, error: (e as Error).message });
      throw e;
    }
    const at = new Date().toISOString();
    if (r.code === 'exists') {
      const assetPath = r.assetPath || run.assetName;
      const ex = r.existing;
      set({ bake: null, confirm: { assetPath, existing: ex, run, message: r.message } });
      log('info', P.key, P.key === 'blender' ? `BAKE — ${r.message || unrealFailText(r, P)}: REPLACE or KEEP`
        : `BAKE — ${assetPath} exists in ${P.app}${ex ? ` (it holds ${ex.songName} from ${ex.project}, baked ${ex.bakedAt ? unrealStampAt(ex.bakedAt) : 'before'}${ex.editedInSequencer ? `, ${P.editedSince}` : ''})` : ''}: REPLACE or KEEP IT`);
      return { kind: 'confirm', assetPath };
    }
    if (!r.ok) {
      const why = unrealFailText(r, P);
      if (r.code === 'cancelled') log('info', P.key, 'BAKE — cancelled');
      else log('warn', P.key, `BAKE — ${P.app} refused: ${why}`);
      const report: BridgePanelReport = { songId: run.songId, at, ok: false, lines: [why], notes: r.notes, assetPath: r.assetPath, error: why };
      set({ bake: null, reports: { ...use.getState().reports, [run.songId]: report }, error: r.code === 'cancelled' ? '' : why });
      return { kind: 'report', report };
    }
    const baked = r.lanes.map((l) => l.laneId);
    const gap = await bakeGap(run, baked);
    const lines = unrealBakeLines(r, { laneName: (id) => laneNameIn(run.songId, id), fpsText: unrealFpsText(run.fps), moodsWereUp: run.moods.length > 0, gap }, P);
    const fake = r.fake || !!primary()?.fake;
    let stamped = false;
    if (fake) log('info', P.key, 'BAKE — a TEST CLIENT answered; nothing is stamped');
    else {
      stamped = true;
      const stale = r.lanesVersion !== run.lanesVersion;
      if (stale) log('warn', P.key, `BAKE — ${P.app} baked other lanes than StruKture sent (${r.lanesVersion || 'none named'} instead of ${run.lanesVersion}) — the bake counts as stale; BAKE again`);
      const stamp: UnrealBakeStamp = {
        at, assetPath: r.assetPath, revision: r.revision, lanes: baked, keysVersion: stale ? '' : unrealKeysVersion(run.feed, baked),
        lanesKey: stale ? '' : unrealLanesKey(run.feed, baked), lanesVersion: run.lanesVersion,
        fps: run.fps, fpsChoice: run.fpsChoice, startAt: run.startAt, moods: run.moods, worstError: r.selfCheck.maxError,
        gapToPlayback: gap ? gap.worst : 0, frames: r.frames || r.selfCheck.frames, audio: r.audio.included,
      };
      recordFor(run.songId).bake = stamp;
      markProjectDirty('project');
    }
    const result: BridgeBakeResult = {
      startTimecode: r.startTimecode, worstError: r.selfCheck.maxError, gapToPlayback: gap ? gap.worst : 0, frames: r.frames || r.selfCheck.frames, fps: run.fps, moods: r.moods,
      audio: { included: r.audio.included, assetPath: r.audio.assetPath }, lanes: baked, stamped, testClient: fake,
    };
    const report: BridgePanelReport = { songId: run.songId, at, ok: true, lines, notes: r.notes, assetPath: r.assetPath, result };
    set({ bake: null, reports: { ...use.getState().reports, [run.songId]: report }, error: '' });
    log('info', P.key, `BAKE — ${lines[0]}`);
    for (const line of lines.slice(1)) log('info', P.key, `  ${line}`);
    for (const note of r.notes) log('warn', P.key, `  ${P.app}: ${note}`);
    return { kind: 'report', report };
  }

  /**
   * REPLACE? answered: KEEP IT bakes nothing; REPLACE sends a new request (the lanes flushed again) for that revision only —
   * of the song and the asset the question was about: with another song active, or the ASSET name changed since, nothing is
   * baked (a song change drops the question anyway). `revision` '' = the `exists` answer named none.
   */
  async function answerConfirm(yes: boolean, opts: { waitMs?: number } = {}): Promise<BridgeBakeOutcome | null> {
    const c = use.getState().confirm;
    set({ confirm: null });
    if (!c) return null;
    if (!yes) { log('info', P.key, `BAKE — kept ${c.assetPath}; nothing baked`); return null; }
    const song = activeSong();
    const why = !song || song.id !== c.run.songId ? `${song ? `${song.name} is the active song now` : 'no song is active now'}, not ${c.run.songName}`
      : assetFor(song) !== c.run.assetName ? `${P.key === 'unreal' ? 'the ASSET name' : `the ${P.place}`} is ${assetFor(song)} now, not ${c.run.assetName}` : '';
    if (why) {
      const text = `BAKE — REPLACE? was about ${c.assetPath} (${c.run.songName}); ${why} — nothing baked`;
      log('warn', P.key, text);
      throw new Error(text);
    }
    return bake({ expect: { assetPath: c.assetPath, revision: c.existing?.revision ?? '' }, includeAudio: c.run.includeAudio, waitMs: opts.waitMs });
  }

  /**
   * the bake tool with replace: true — the user agreed to replace the Level Sequence of that name. The REPLACE? the last BAKE
   * of this song and asset raised is answered (that revision only); with none pending, BAKE asks first, and an `exists`
   * answer is replaced at the revision the program named in it. A bakeRequest never carries replace without expect.
   */
  async function bakeReplacing({ waitMs, includeAudio }: { waitMs?: number; includeAudio?: boolean } = {}): Promise<BridgeBakeOutcome> {
    const c = use.getState().confirm;
    const song = activeSong();
    if (!(c && song && c.run.songId === song.id && c.run.assetName === assetFor(song))) {
      const first = await bake({ waitMs, includeAudio });
      if (first.kind !== 'confirm') return first;
    }
    const out = await answerConfirm(true, { waitMs });
    if (!out) throw new Error('REPLACE? was answered meanwhile — nothing baked');
    return out;
  }

  /** CANCEL: the program stops the bake and keeps nothing half-written; its ack ends the bake (the host settles it as cancelled). */
  async function cancelBake(): Promise<void> {
    const b = use.getState().bake;
    if (!b) return;
    const { id } = await link().request('bakeCancel', { bake: b.id });
    log('info', P.key, `BAKE — CANCEL asked for ${b.assetName}`);
    const r = await link().waitRequest(id, BRIDGE_ACK_WAIT_MS);
    // a timeout is the host's own LOG line
    if (r.state === 'failed' && r.code === 'refused') log('warn', P.key, `BAKE — ${P.app} did not cancel ${b.assetName}: ${r.error || 'it had no bake running'}`);
  }

  // ---------- the last bake ----------

  /** The Level Sequence the active song's last bake wrote (its report this session, else its stamp); '' when none. */
  function lastBakeAsset(song: Song | undefined = activeSong()): string {
    if (!song) return '';
    const report = use.getState().reports[song.id];
    return (report?.ok ? report.assetPath : '') || allSongData().get(song.id)?.[P.key]?.bake?.assetPath || '';
  }

  // ---------- the status tool ----------

  /** The BINDINGS VALUE column: what StruKture plays now on a lane, in the property's units. */
  function valueNow(laneId: string, lo: number, hi: number, integer: boolean): number | null {
    const tr = E.kfTracks.find((t) => t.id === laneId);
    if (!tr || !E.A) return null;
    const v = lo + trackValueAt(tr, transportReading().heardSec) * (hi - lo);
    return integer ? Math.round(v) : Math.round(v * 1000) / 1000;
  }

  /** Everything the status tool answers: the bridge, the program that drives the panel, TEST LIVE, the bindings, the level, the moods, BAKE. Never the token. */
  function statusForMcp(): Record<string, unknown> {
    const st = link().use.getState().status;
    const pf = prefs();
    const u = use.getState();
    const p = st?.primary ?? null;
    const song = activeSong();
    const live = unrealLiveLine(st, u.live, liveForMs(), P, P.key === 'unreal' ? undefined : missingLanes().length);
    const rows = u.bindings && song && u.bindings.song === song.id ? u.bindings.rows : [];
    const rec = song ? allSongData().get(song.id)?.[P.key] : undefined;
    const report = song ? u.reports[song.id] : undefined;
    const stamp = rec?.bake;
    const stale = song && stamp ? bakedSongs([song.id])[0]?.stale ?? false : false;
    const drift = p ? link().clockDrift() : null;
    const clock = p ? unrealClock(p, drift) : null;
    return {
      bridge: {
        on: pf.on, running: !!st?.running, network: pf.iface || null, adapter: st?.interfaceName || pf.ifaceName || null, port: st?.port ?? pf.port,
        where: st?.running ? unrealWhere(st) : null, listening: st?.listening ?? [],
        beacon: { on: pf.beacon, running: !!st?.beacon?.running, port: st?.beacon?.port ?? P.beaconPort },
        computer: st?.host ?? null, error: st?.error ?? '', errorCode: st?.errorCode ?? '', tokenHint: unrealTokenHint(st?.token ?? ''),
        // a start that failed for a reason that can clear by itself: StruKture tries again every 5 s while the switch is on
        retrying: startWorthRetrying(st),
      },
      [P.key]: {
        paired: !!p, computer: p?.host ?? null, from: p?.address ?? null, project: p?.project ?? null, [P.place]: p?.level ?? null, engine: p?.engine ?? null, plugin: p?.plugin ?? null,
        testClient: !!p?.fake, heardSecondsAgo: p?.helloAgoSec ?? null,
        // the sync quality is rttMs and the drift; offsetMs is where the two clocks started — for diagnosis only [0.41.0]
        clock: p?.clock ? { rttMs: p.clock.rttMs, driftMs: drift ? Math.round(drift.ms * 1000) / 1000 : null, driftOverSec: drift ? Math.round(drift.overSec) : null, offsetMs: p.clock.offsetMs, line: clock?.text } : null,
        watching: (st?.watchers ?? []).map((w) => ({ computer: w.host, from: w.address, testClient: w.fake })),
        lastRefused: st?.lastRefused ? { address: st.lastRefused.address, code: st.lastRefused.code, why: unrealRefusalText(st.lastRefused.code, P), secondsAgo: Math.round(st.lastRefused.agoSec), tries: st.lastRefused.count } : null,
      },
      song: song ? { id: song.id, name: song.name } : null,
      [`${P.key}HasSong`]: !!p && !!song && p.song === song.id,
      live: {
        on: u.live, line: live.text, tone: live.tone, applied: p?.applied ?? 0, missingLanes: missingLanes().map((m) => m.name), feedErrMs: p?.feedErrMs ?? null,
        appliedErrMs: p?.appliedErrMs ?? null, appliedAgoMs: p?.appliedAgoMs ?? null, fps: p?.fps ?? null, following: !!p?.following,
      },
      bindings: rows.map((r) => ({ laneId: r.laneId, lane: laneNameIn(song!.id, r.laneId) ?? r.lane, target: r.target, lo: r.lo, hi: r.hi, rangeFrom: r.rangeFrom, status: r.status, valueNow: valueNow(r.laneId, r.lo, r.hi, r.integer), [`${P.key}Value`]: r.value })),
      inspect: u.inspect ? { readSecondsAgo: Math.round((Date.now() - u.inspect.at) / 1000), project: u.inspect.project, [P.place]: u.inspect.level, [P.things]: u.inspect.actors.length, properties: u.inspect.actors.reduce((n, a) => n + a.properties.length, 0), testClient: u.inspect.fake } : null,
      moodsUp: moodsUp().map((r) => ({ mood: r.mood.name, amount: moodAmount(r.mood.weight), lanes: r.lanes.map((l) => l.label) })),
      requests: (st?.requests ?? []).map((r) => ({ id: r.id, type: r.type, state: r.state, code: r.code, error: r.error, progress: r.progress, stage: r.stage, secondsAgo: Math.round(r.agoSec * 10) / 10 })),
      bake: {
        running: u.bake ? { id: u.bake.id, assetName: u.bake.assetName, song: u.bake.songName, progress: bakePct() } : null,
        settings: { assetName: assetFor(song), fps: u.fps, fpsResolved: unrealFpsText(unrealFps(u.fps, useSettings.getState().set.fps)), startAt: u.startAt, includeAudio: u.includeAudio },
        confirm: u.confirm ? { assetPath: u.confirm.assetPath, existing: u.confirm.existing, ...(P.key === 'blender' ? { message: u.confirm.message } : {}) } : null,
        last: report || stamp ? {
          at: stamp?.at ?? report?.at ?? null, ok: report ? report.ok : true, assetPath: report?.assetPath || stamp?.assetPath || null,
          worstError: stamp?.worstError ?? null, gapToPlayback: stamp?.gapToPlayback ?? null, frames: stamp?.frames ?? null,
          moods: stamp?.moods ?? [], audio: stamp?.audio ?? null, lines: report?.lines ?? [], notes: report?.notes ?? [], stale,
        } : null,
      },
    };
  }

  // ---------- tests ----------

  /** The store as it starts, with its watchers' memory cleared (tests). The subscriptions stay installed. */
  function resetForTest(): void {
    if (bindingsTimer) clearTimeout(bindingsTimer);
    if (retryTimer) clearTimeout(retryTimer);
    bindingsTimer = null; retryTimer = null; retrying = false; bindingsAt = 0; liveAgainSaid = false; idleSaid = ''; lastRevs = { inspect: 0, bindings: 0, bake: 0, ask: 0 };
    bakedCache.clear();
    use.setState(initial());
  }

  return {
    use, boot, setOn, setNet, refreshNetworks, prefillNetwork, askNewToken, setTokenText, copyToken, showToken, startLive, stopLive, inspect, lanesByProperty, createLanes,
    createPicked, togglePicked, setPickedRange, setFilter, boundLanes, moodsUp, missingLanes, bakedSongs, setBakeSettings, setAssetName, assetFor, bakeBlocked,
    bakePct, bake, answerConfirm, bakeReplacing, cancelBake, lastBakeAsset, valueNow, statusForMcp, liveForMs, resetForTest, pushLanes, freshLane,
    ensureWatchers, livePlaying, activeSong,
  };
}
