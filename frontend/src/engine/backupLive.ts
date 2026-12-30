/**
 * BACKUP STRUKTURE [0.43.0] — the live-state channel (§2.8, G5): what the LIVE computer's show does beside the project —
 * BLACKOUT, OVERRIDEs, moods (latest wins), Resolume LIVE and its Arena (X7), Notch, Unreal and Blender TEST LIVE, the followers'
 * memory — collected on the LIVE page (backupHooks.liveState; backupNative sends it) and applied on the STANDBY as state
 * only: every send there is held.
 *
 * - Collect (LIVE): cheap at 20 Hz. `lv` bumps when anything but the cue cursor changes (the cursor moves every frame and
 *   is informational: the STANDBY plays, so its own cursor is right); backupNative sends the state on a change and every
 *   second. The followers' memory (DECK SYNC FOLLOW's and TC FOLLOW's, with their learned leads) is read from
 *   deckSync.ts and timecode.ts; a liveState registered before this one (a part's own) wins for `deck`, `tc` and `driver`.
 * - Apply (STANDBY): BLACKOUT through the store (the gate engine closes its latches as on the LIVE computer, held), the
 *   OVERRIDEs through gateRuntime.applyMirroredOverrides (no LOG line), the mood faders directly (never the project dirty
 *   mark setMoodWeight leaves behind it), and the rest kept as wishes for a takeover (backupTakeover reads them). The
 *   LIVE computer's Arena is connected to here read-only, so a takeover can arm Resolume with ADOPT at once (X7).
 */
import { log } from '@/log/log';
import { hasNativeFunction, isNative } from '@/bridge/juce';
import { useApp } from '@/store/app';
import { E } from './state';
import { useTransport } from './clock';
import { markDirty } from './tick';
import { usePerform } from './perform';
import { routeOverrides } from './routeOverride';
import { applyMirroredOverrides } from './gateRuntime';
import { useMoods } from './moods';
import { connectResolumeTimeline, useResolumeTimeline } from './resolumeTimeline';
import { useNotch } from './notchStore';
import { useUnrealLink } from './unrealLink';
import { useBlenderLink } from './blenderLink';
import { transportCueState } from './transportOut';
import { deckSyncEngaged } from './deckSyncState';
import { deckFollowMemory, deckSyncConfig, useDeckSync } from './deckSync';
import { isMixPlayer } from './deckMatch';
import { tcFollowMemory } from './timecode';
import { backupRoleNow, isStandbyNow } from './backupGate';
import { hooks, onInbox } from './backupHooks';
import { patchBackup, useBackup } from './backupStore';
import type { BackupLiveState } from './backupProtocol';

export type { BackupLiveState };

// ---------- collect (the LIVE page) ----------

let lv = 0;
let lastSig = '';
let moodsSig = '';
let moodsVersion = 0;

/** the followed deck: DECK SYNC FOLLOW's own memory (its learned lead) while it follows, else as DECK SYNC shows it */
function deckNow(): BackupLiveState['deck'] {
  const m = deckFollowMemory();
  if (m && m.engaged) return m;
  const player = useDeckSync.getState().following;
  const engaged = deckSyncEngaged();
  if (!player && !engaged) return null;
  const app = useApp.getState();
  return {
    player, songIndex: engaged ? app.activeSong : -1, songId: engaged ? E.songId ?? null : null, lead: 0, trimMs: deckSyncConfig().trimMs,
    engaged, started: engaged && useTransport.getState().playing,
  };
}

/** the TIMECODE engines that chase: TC FOLLOW's own memory of each (engaged, started, its learned lead) */
function tcNow(): BackupLiveState['tc'] {
  return tcFollowMemory();
}

/**
 * The LIVE page's live state now; `lv` bumps on a change. `from`: a liveState registered before this one — its deck, tc
 * and driver win over what is read here.
 */
export function collectLiveState(from?: (() => BackupLiveState) | null): BackupLiveState {
  const weights: Record<string, number> = {};
  for (const m of useMoods.getState().moods) weights[m.id] = m.weight;
  const ws = JSON.stringify(weights);
  // the faders' version: this computer's wall clock at their last change, never back (latest wins against the partition)
  if (ws !== moodsSig) { moodsSig = ws; moodsVersion = Math.max(moodsVersion + 1, Date.now()); }
  const rt = useResolumeTimeline.getState();
  const cue = transportCueState();
  let deck = deckNow();
  let tc = tcNow();
  const following = useDeckSync.getState().following;
  let driver: BackupLiveState['driver'] = deck?.engaged ? (isMixPlayer(following) ? 'mix' : 'deck') : tc.some((x) => x.engaged) ? 'tc' : 'manual';
  if (from) {
    try {
      const c = from();
      if (c) { if (c.deck !== undefined) deck = c.deck; if (Array.isArray(c.tc)) tc = c.tc; if (c.driver) driver = c.driver; }
    } catch { /* a part's own reading never stops the channel */ }
  }
  const body = {
    blackout: usePerform.getState().blackout,
    overrides: [...routeOverrides].map(([routeId, e]) => ({ routeId, value: e.value })),
    moods: { version: moodsVersion, weights },
    resolumeLive: rt.live,
    notchLive: useNotch.getState().live,
    unrealLive: !!useUnrealLink.getState().status?.live,
    blenderLive: !!useBlenderLink.getState().status?.live,
    arena: rt.host ? { connected: !!rt.status?.connected, host: rt.host, port: rt.port } : null,
    playedSong: cue.playedSong,
    driver, deck, tc,
  };
  const sig = JSON.stringify({ ...body, cueSong: cue.songId });
  if (sig !== lastSig) { lastSig = sig; lv++; }
  return { v: 1, lv, ...body, cue: { songId: cue.songId, cueT: Math.round(cue.cueT * 1000) / 1000 } };
}

// ---------- apply (the STANDBY page) ----------

let mirrored: BackupLiveState | null = null;
let moodsApplied = -Infinity;
let moodsEpoch = -1;
let arenaTry: { key: string; at: number } | null = null;
/** a read-only connection to the LIVE computer's Arena that did not come up is tried again this much later */
export const ARENA_RETRY_MS = 60000;

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const sameHost = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** the faders as the LIVE computer has them, when its version is not older than the one applied (within one LIVE term) */
function applyMoods(m: BackupLiveState['moods'] | undefined): void {
  if (!m || !m.weights || typeof m.weights !== 'object') return;
  const epoch = backupRoleNow().epoch;
  if (epoch !== moodsEpoch) { moodsEpoch = epoch; moodsApplied = -Infinity; }
  const version = Number(m.version) || 0;
  if (version < moodsApplied) return;
  moodsApplied = version;
  let changed = false;
  const next = useMoods.getState().moods.map((x) => {
    const w = m.weights[x.id];
    if (typeof w !== 'number' || !Number.isFinite(w) || clamp01(w) === x.weight) return x;
    changed = true;
    return { ...x, weight: clamp01(w) };
  });
  if (!changed) return;
  useMoods.setState((s) => ({ moods: next, rev: s.rev + 1 }));
  markDirty();
}

/**
 * X7: the LIVE computer's Arena, connected to here read-only (no relink, LIVE off) while it is connected there — so a
 * takeover arms with ADOPT at once. A connection that does not come up is tried again after ARENA_RETRY_MS.
 */
function followArena(a: BackupLiveState['arena']): void {
  if (!a || !a.connected || !a.host || !isNative() || !hasNativeFunction('resolumeTimelineConnect')) return;
  const rt = useResolumeTimeline.getState();
  if (rt.busy || rt.status?.connecting) return;
  if (rt.status?.connected && sameHost(rt.host, a.host) && rt.port === a.port) return;
  const key = `${a.host}:${a.port}`;
  const now = performance.now();
  if (arenaTry && arenaTry.key === key && now - arenaTry.at < ARENA_RETRY_MS) return;
  arenaTry = { key, at: now };
  log('info', 'resolume', `STANDBY — reading Arena at ${key} as the LIVE computer does; LIVE stays off here until this computer takes over`);
  void connectResolumeTimeline(a.host, a.port);
}

/** Apply the LIVE computer's live state on a STANDBY page (state only; a LIVE page ignores it). */
export function applyLiveState(s: BackupLiveState): void {
  if (!s || s.v !== 1 || !isStandbyNow()) return;
  mirrored = s;
  if (usePerform.getState().blackout !== !!s.blackout) usePerform.setState({ blackout: !!s.blackout });
  applyMirroredOverrides(Array.isArray(s.overrides) ? s.overrides : []);
  applyMoods(s.moods);
  followArena(s.arena);
  noteArena();
}

/** The last live state this STANDBY page applied — the takeover's wishes (Resolume, Notch, Unreal, Blender, the followers). */
export function mirroredLiveState(): BackupLiveState | null {
  return mirrored;
}

/** This page is LIVE (or BACKUP is off): what it kept of another computer's live state is history. */
export function forgetMirroredLiveState(): void {
  mirrored = null;
  moodsApplied = -Infinity;
  arenaTry = null;
  noteArena();
}

/**
 * The STANDBY's read-only Arena, for its readiness ("Arena connected here"): null while the LIVE computer has none
 * connected; else where it is and whether this computer reads it too.
 */
export function standbyArena(): { host: string; port: number; connected: boolean } | null {
  const a = mirrored?.arena;
  if (!a || !a.connected || !a.host) return null;
  const rt = useResolumeTimeline.getState();
  return { host: a.host, port: a.port, connected: !!rt.status?.connected && sameHost(rt.host, a.host) && rt.port === a.port };
}

/** X7: the readiness line of the STANDBY's read-only Arena (the leaf store's `local.arena`), when it changed */
function noteArena(): void {
  const a = standbyArena();
  const prev = useBackup.getState().local.arena;
  if ((prev ? prev.connected : null) === (a ? a.connected : null)) return;
  patchBackup({ local: { ...useBackup.getState().local, arena: a ? { connected: a.connected } : null } });
}

/** Register liveState and the inbox `live` (backupNative calls it once BACKUP is on). Returns the stop. */
export function startBackupLive(): () => void {
  const prior = hooks.liveState;
  const mine = (): BackupLiveState => collectLiveState(prior);
  hooks.liveState = mine;
  const off = onInbox('live', (m) => { if (m && m.state) applyLiveState(m.state); });
  const offArena = useResolumeTimeline.subscribe((s, was) => { if (s.status !== was.status || s.host !== was.host || s.port !== was.port) noteArena(); });
  return () => {
    off();
    offArena();
    if (hooks.liveState === mine) hooks.liveState = prior;
  };
}

/** Tests: nothing collected, nothing kept. */
export function resetBackupLiveForTest(): void {
  lv = 0; lastSig = ''; moodsSig = ''; moodsVersion = 0;
  mirrored = null; moodsApplied = -Infinity; moodsEpoch = -1; arenaTry = null;
}
