/**
 * DECK SYNC — StruKture follows the DJ's decks on a Pro DJ Link network (CDJ-3000s, NXS2s, XDJs,
 * a DJM, rekordbox in LINK mode). The native ProDjLinkService joins the network and reports every
 * deck: its track (title, artist, length and beat grid from rekordbox's analysis on the player),
 * playhead, pitch, play / on-air / master. This module polls it, picks the deck that drives the
 * show, matches that deck's track to a set-list song and keeps the transport on it
 * (engine/deckFollow.ts) — so the TIMECODE generator's MTC / Art-Net / LTC, ROUTING and every app
 * that follows StruKture follow the decks. A rekordbox XML export links the set list to the DJ's
 * collection (and its beat grids) before any player is switched on.
 */
import { create } from 'zustand';
import { invoke, isNative } from '@/bridge/juce';
import { useSettings } from '@/settings/settings';
import { DECK_SLOTS, normalizeDeckSync, type DeckSyncConfig } from '@/settings/deckSyncConfig';
import { useApp } from '@/store/app';
import { duration, now, pause, play, rate as clockRate, seekTo, setRateLive, transportOwner, useTransport, withJumpCause } from './clock';
import { clearLogOnce, log, logOnce } from '@/log/log';
import { armedMatch, armTarget, deckKey, deckLoadId, isMixPlayer, linkFromDeck, linkFromRekordbox, matchCollection, matchDeckTrack, pickDeck, resolveDesignators, stepArm, type ArmVerdict, type CueSkip, type DeckArm, type DeckMatch, type DjDeck, type SongLike } from './deckMatch';
import { clearTestDecks, hasTestDecks, onTestDecksChange, testDecks, yieldTestDecks } from './deckTest';
import { cueReadLine, cueSkipLine } from './deckCuePlan';
import { armPanicHold, DECK_HOLD_MAX_MS, DECK_HOLD_STATUS_MS, DECK_LEAD_MAX, DECK_RTT_TRUST_MS, deckFollowTick, deckRate, deckStartAt, newDeckFollowMem, type DeckFollowIo } from './deckFollow';
import { backupOn } from './backupGate';
import { setDeckSyncEngaged } from './deckSyncState';
import { parseRekordboxXml, rekordboxTempoMap } from './rekordboxXml';
import { mixDecks, startMixListen } from './mixListen';
import { defaultFillerIndex, runningFiller, useFillers } from './fillers';
import { noteBridgeRtt } from './machineHealth';
import { onPanic } from './perform';
import { E } from './state';

/** a device on the network; cueSkip: the cue lists DECK SYNC no longer asks it for, and why [0.40.0] */
export interface DjDevice { player: number; name: string; ip: string; type: number; ageMs: number | null; cueSkip?: CueSkip[] }

export interface DjSnapshot {
  ok: boolean;
  enabled: boolean;
  running: boolean;
  state: string;
  message: string;
  error: string;
  joined: boolean;
  ourDevice: number;
  interfaceIp: string;
  interfaceName: string;
  mixerPresent: boolean;
  mixerName: string;
  lastPacketAgeMs: number | null;
  statusPackets: number;
  beatPackets: number;
  positionPackets: number;
  interfaces?: { name: string; ip: string }[];
  devices: DjDevice[];
  decks: DjDeck[];
}

interface DeckSyncState {
  snap: DjSnapshot | null;
  /** performance.now() when `snap` arrived: DECK VIEWER runs the playheads on from it */
  snapAt: number;
  /** the player DECK SYNC follows (0 = none) */
  following: number;
  /** each player's set-list song */
  matches: Record<number, DeckMatch | null>;
  interfaces: { name: string; ip: string }[];
  /** the last rekordbox XML read: its name, track count and how many set-list songs it linked */
  collection: { file: string; tracks: number; linked: number } | null;
  /** DESIGNATORS [0.59.6]: the player A and B hold now (0 = none) — a pinned one, or AUTO's pick */
  designated: { a: number; b: number };
  /** HOLD THE LAST TRACK [0.59.6]: each player slot's deck as it was last heard, and when (Date.now()) — shown greyed while the player is gone */
  lastSeen: Record<number, { deck: DjDeck; at: number }>;
  /** ARM [0.59.10]: each deck whose loaded track an arm took — the armed song (set-list index) and what it did */
  armed: Record<number, { i: number; verdict: ArmVerdict }>;
}

export const useDeckSync = create<DeckSyncState>(() => ({ snap: null, snapAt: 0, following: 0, matches: {}, interfaces: [], collection: null, designated: { a: 0, b: 0 }, lastSeen: {}, armed: {} }));

export function deckSyncConfig(): DeckSyncConfig { return normalizeDeckSync(useSettings.getState().set.deckSync); }

/** Change DECK SYNC settings (project-scoped) and tell the native service. */
export function setDeckSync(patch: Partial<DeckSyncConfig>, label?: string): void {
  // the LOG line says what changed [0.59.9]: the settings store would print the whole DECK SYNC object ("[object Object]")
  useSettings.getState().update('deckSync', { ...deckSyncConfig(), ...patch });
  if (label) log('info', 'settings', label.includes('→') ? label : `${label} → ${deckPatchText(patch)}`);
  void pushConfig();
  kick();
}

const FOLLOWS_TEXT: Record<string, string> = { a: 'A', b: 'B', master: 'MASTER', onair: 'ON AIR', mix: 'MIX', player: 'a player' };
/** What a DECK SYNC settings change set, for its LOG line: on / off, the value, AUTO for an empty adapter. */
export function deckPatchText(patch: Partial<DeckSyncConfig>): string {
  if (patch.follow === false) return 'off — INTERNAL';
  if (patch.mode) return FOLLOWS_TEXT[patch.mode] ?? patch.mode;
  if ('deckA' in patch || 'deckB' in patch) { const p = patch.deckA ?? patch.deckB ?? 0; return p ? `deck ${p}` : 'AUTO'; }
  return Object.values(patch).map((v) => (typeof v === 'boolean' ? (v ? 'on' : 'off') : v === '' ? 'AUTO' : String(v))).join(' · ');
}

let lastPushed = '';

/** Send the network settings to the native service (no-op in the browser build). */
export async function pushConfig(force = false): Promise<void> {
  if (!isNative()) return;
  const c = deckSyncConfig();
  const payload = { enabled: c.on, join: c.join, deviceNumber: c.linkId, interfaceIp: c.iface, metadata: c.metadata };
  const key = JSON.stringify(payload);
  if (!force && key === lastPushed) return;
  try {
    const snap = await invoke<DjSnapshot>('djLinkConfigure', [payload]);
    lastPushed = key;
    applySnapshot(snap);
    if (Array.isArray(snap.interfaces)) useDeckSync.setState({ interfaces: snap.interfaces });
  } catch (e) {
    log('warn', 'deck sync', `could not configure Pro DJ Link · ${(e as Error).message}`);
  }
}

/** Ask the host for the network adapters (Settings picker). */
export async function refreshInterfaces(): Promise<void> {
  if (!isNative()) return;
  try {
    const snap = await invoke<DjSnapshot>('djLinkSnapshot', [{ interfaces: true }]);
    if (Array.isArray(snap.interfaces)) useDeckSync.setState({ interfaces: snap.interfaces });
  } catch { /* bridge missing */ }
}

/** DECK SYNC with the Pro DJ Link network off: only what MIX hears */
const NO_NETWORK: DjSnapshot = {
  ok: true, enabled: false, running: false, state: 'off', message: '', error: '', joined: false, ourDevice: 0, interfaceIp: '', interfaceName: '',
  mixerPresent: false, mixerName: '', lastPacketAgeMs: null, statusPackets: 0, beatPackets: 0, positionPackets: 0, devices: [], decks: [],
};

/**
 * The players on the network, the TEST DECKS on the slots no player holds [0.59.6], then the decks DECK SYNC › MIX hears in
 * the mix. The designators are resolved on it, and each player's deck is kept for HOLD THE LAST TRACK.
 */
function applySnapshot(snap: DjSnapshot): DjSnapshot {
  const songs = useApp.getState().songs;
  const real = snap.decks ?? [];
  const t = performance.now();
  const live = new Set(real.map((d) => d.player));
  // a player that joins on a test deck's number takes the slot for good: that test deck is ejected [0.59.8]
  yieldTestDecks(live);
  const decks = [...real, ...testDecks(t, live), ...mixDecks()];
  // ARM [0.59.10]: each slot's arm follows its deck's loads — on the LIVE computer (a project write: the copy brings it to a STANDBY)
  if (!standingBy()) stepArms(decks);
  const arms = deckSyncConfig().arms;
  const matches: Record<number, DeckMatch | null> = {};
  const armed: DeckSyncState['armed'] = {};
  for (const d of decks) {
    const r = deckMatchFor(d, songs, arms);
    matches[d.player] = r.match;
    if (r.armed) {
      armed[d.player] = r.armed;
      if (r.armed.verdict === 'overruled' && r.match) {
        const a = songs[r.armed.i], m = songs[r.match.i];
        logOnce('warn', 'deck sync', `arm-overruled:${d.player}:${deckLoadId(d)}`, `ARM · deck ${d.player} is armed with “${a?.name ?? '?'}”, but its track is “${m?.name ?? '?'}” (${MATCH_HOW[r.match.how]}) — “${m?.name ?? '?'}” plays`);
      }
    }
  }
  const merged = { ...snap, decks, devices: snap.devices ?? [] };
  const c = deckSyncConfig();
  const prev = useDeckSync.getState();
  const designated = resolveDesignators(decks, { a: c.deckA, b: c.deckB }, prev.designated);
  // a player's deck as it was last heard: its slot keeps it, greyed, while the player is gone
  let lastSeen = prev.lastSeen;
  const heard = real.filter((d) => d.player >= 1 && d.player <= DECK_SLOTS && !d.mix);
  if (heard.length) {
    lastSeen = { ...lastSeen };
    const at = Date.now();
    for (const d of heard) lastSeen[d.player] = { deck: d, at };
  }
  const same = designated.a === prev.designated.a && designated.b === prev.designated.b;
  useDeckSync.setState({ snap: merged, snapAt: t, matches, lastSeen, armed, ...(same ? {} : { designated }) });
  noteDeckCueReads(merged);
  return merged;
}

/** how a deck's track was matched to its song, as the LOG and the panels say it [0.59.10] */
export const MATCH_HOW: Record<DeckMatch['how'], string> = {
  linked: 'linked', title: 'its rekordbox title', name: 'its title like the song\'s name', length: 'its length only', heard: 'its sound in the mix', test: 'a test deck', armed: 'ARM',
};

/**
 * The set-list song a deck plays [0.59.10]: matchDeckTrack's, unless the deck holds the track its slot's arm took — then
 * the armed song, unless the track is clearly another set-list song (deckMatch.armedMatch). `armed`: the arm's song and
 * what it did, when an arm took the deck's track.
 */
export function deckMatchFor(d: DjDeck, songs: readonly SongLike[], arms: readonly DeckArm[]): { match: DeckMatch | null; armed: { i: number; verdict: ArmVerdict } | null } {
  const found = matchDeckTrack(d, songs as SongLike[]);
  const now = !d.mix && d.player >= 1 && d.player <= DECK_SLOTS ? arms[d.player - 1]?.now : undefined;
  if (!now || now.load !== deckLoadId(d)) return { match: found, armed: null };
  const i = songs.findIndex((s) => s.id === now.songId && !s.filler && !s.missing);
  if (i < 0) return { match: found, armed: null };
  const r = armedMatch(found, i);
  return { match: r.match, armed: { i, verdict: r.verdict } };
}

const songNameOf = (id: string): string => useApp.getState().songs.find((s) => s.id === id)?.name ?? 'a song no longer in the set list';

/** ARM: each slot's arm read against its deck's load — a new load takes NEXT, the armed track leaving spends it — said in the LOG */
function stepArms(decks: readonly DjDeck[]): void {
  const c = deckSyncConfig();
  let arms: DeckArm[] | null = null;
  for (const d of decks) {
    if (d.mix || d.player < 1 || d.player > DECK_SLOTS) continue;
    const arm = c.arms[d.player - 1];
    if (!arm?.next && !arm?.now) continue;
    const r = stepArm(arm, deckLoadId(d));
    if (r.arm === arm) continue;
    (arms ??= [...c.arms])[d.player - 1] = r.arm;
    for (const e of r.events) {
      log('info', 'deck sync', e.kind === 'took'
        ? `ARM · deck ${d.player} loaded its next track — it plays “${songNameOf(e.songId)}” unless the track is clearly another set-list song`
        : `ARM · deck ${d.player}'s armed track (“${songNameOf(e.songId)}”) left the deck — that arm is spent`);
    }
  }
  if (arms) writeArms(arms);
}

/** the arms into the project's DECK SYNC settings — no settings line in the LOG: each change says its own */
function writeArms(arms: DeckArm[]): void {
  useSettings.getState().update('deckSync', { ...deckSyncConfig(), arms });
}

/** the logOnce keys of the cue states the LOG has said and that still hold */
const cueNoted = new Set<string>();
/**
 * What the host decided about the players' cues goes into the LOG [0.40.0], once while it lasts: a cue list a player is no
 * longer asked for (once a player, again when it changes), and a track whose cues could not be read, got no list, or came
 * without the full list in time. The snapshot is polled every 40-150 ms; logOnce keeps it to one line.
 */
export function noteDeckCueReads(snap: Pick<DjSnapshot, 'devices' | 'decks'>): void {
  const live = new Set<string>();
  for (const dev of snap.devices ?? []) {
    const line = cueSkipLine(dev);
    if (!line) continue;
    const key = `deck-cue-skip:${dev.player}:${dev.name}`;
    live.add(key);
    logOnce('warn', 'deck sync', key, line);
  }
  for (const d of snap.decks ?? []) {
    if (d.mix || isMixPlayer(d.player) || !d.track.trackKey) continue;
    const line = cueReadLine(d);
    if (!line) continue;
    const key = `deck-cue-read:${d.player}:${d.track.trackKey}`;
    live.add(key);
    logOnce('info', 'deck sync', key, line);
  }
  // a state that is over is said again when it comes back (a skip after a media change, a read that fails again)
  for (const key of cueNoted) if (!live.has(key)) clearLogOnce(key);
  cueNoted.clear();
  for (const key of live) cueNoted.add(key);
}

// ---- follow

const mem = newDeckFollowMem();
/** AUTO ARM [0.59.10]: the deck and song FOLLOW last took ('player:songId') — a new pair arms the other decks */
let autoArmedFor = '';

/** FILLER [0.58.0]: the set list's active row is a filler and the engine holds no entry — as PANIC leaves a filler it stopped */
function fillerStoppedNow(): boolean {
  const app = useApp.getState();
  return !!app.songs[app.activeSong]?.filler && !E.songId;
}

// FILLER [0.58.0]: PANIC stops a running filler (fillers.ts) and leaves its row the active entry — FOLLOW must not bring
// the song, or the DEFAULT filler, back on its next poll: it holds on the followed deck's track (deckFollow.ts
// armPanicHold). Whichever of the two listeners runs first, the active row is the filler's.
onPanic(() => {
  const c = deckSyncConfig();
  const app = useApp.getState();
  if (!c.follow || !(c.on || c.mix) || !app.songs[app.activeSong]?.filler) return;
  const { snap, following } = useDeckSync.getState();
  armPanicHold(mem, (snap?.decks ?? []).find((d) => d.player === following) ?? null);
});

/** BACKUP [0.43.0]: this computer stands by — the LIVE computer's transport is followed, nothing here drives it */
const standingBy = (): boolean => transportOwner() === 'mirror' && backupOn();

function followIo(snap: DjSnapshot | null = null): DeckFollowIo {
  const app = useApp.getState();
  return {
    activeSong: app.activeSong,
    ready: app.ready,
    playing: useTransport.getState().playing,
    pos: now(),
    rate: clockRate(),
    dur: app.songs[app.activeSong]?.dur ?? duration(),
    nowMs: performance.now(),
    // FOLLOW's song comes in at the deck's playhead as it is when the song lands, not at 0 [0.59.9]
    activate: (i, start) => { void import('./songs').then((m) => m.activateSong(i, start ? { at: () => deckStartAt(start, performance.now()) } : {})); },
    // DECK SYNC's re-seeks are stamped 'deck': the TIMECODE OUT dots tell them from the operator's own [0.40.0]
    seek: (t: number) => withJumpCause('deck', () => seekTo(t)),
    play,
    pause,
    setRate: setRateLive,
    log: (msg) => log('info', 'deck sync', msg),
    // a takeover's hold ends when the players talk to this computer: joined, and the player's status fresh
    heard: (player) => !!snap?.joined && (snap.decks ?? []).some((d) => d.player === player && d.statusAgeMs != null && d.statusAgeMs < DECK_HOLD_STATUS_MS),
    // FILLER [0.58.0]: the default filler to fall back to (FILLER FALLBACK on), the one running, and how to start one
    fallbackFiller: () => {
      if (!deckSyncConfig().fillerFallback) return null;
      const i = defaultFillerIndex();
      const s = i >= 0 ? useApp.getState().songs[i] : undefined;
      return s ? { index: i, name: s.name } : null;
    },
    filler: (() => { const f = runningFiller(); const s = useFillers.getState(); return f ? { name: f.name, byHand: s.byHand, start: s.handStarts } : null; })(),
    startFiller: (i) => { void import('./songs').then((m) => m.activateSong(i, { by: 'follow' })); },
    fillerStopped: fillerStoppedNow(),
  };
}

function runFollow(snap: DjSnapshot, c: DeckSyncConfig, rttMs: number): DjDeck | null {
  const app = useApp.getState();
  const deck = pickDeck(snap.decks ?? [], c.mode, followPlayer(c), mem.player);
  // the arms as applySnapshot just stepped them (`c` was read before it) [0.59.10]
  const match = deck ? deckMatchFor(deck, app.songs, deckSyncConfig().arms).match : null;
  // BACKUP [0.43.0]: on a STANDBY FOLLOW only shadows — the panel still shows the deck and its song, FOLLOW's memory (the
  // player, the song, the learned lead) waits for a takeover, nothing moves the transport and no deck key is learned (a
  // project write: the LIVE computer learns it, and the copy brings it here)
  if (standingBy()) {
    setDeckSyncEngaged(false);
    if (useDeckSync.getState().following !== (deck?.player ?? 0)) useDeckSync.setState({ following: deck?.player ?? 0 });
    return deck;
  }
  // the playhead moved on while the answer travelled back from the host — a player's only: a TEST DECK's and MIX's decks
  // are placed when the answer is in (applySnapshot), so half the trip again would put them ahead [0.59.9]
  const fromHost = !!deck && !deck.test && !deck.mix;
  const view = deck && deck.playing && fromHost ? { ...deck, positionSec: deck.positionSec + (rttMs / 2000) * deckRate(deck) } : deck;
  // a late answer (a busy moment) tells no drift: FOLLOW neither re-seeks on it nor learns from it [0.59.9]
  deckFollowTick(view, match?.i ?? -1, followIo(snap), { trim: c.trimMs / 1000, followPitch: c.pitch, measureOk: !fromHost || rttMs <= DECK_RTT_TRUST_MS }, mem);
  // the deck's pitch rides along: the TIMECODE OUT dots say whether DECK SYNC's re-seeks are PITCH off or the deck's own jumps
  setDeckSyncEngaged(mem.engaged, deck?.pitchPercent ?? null);
  // (a takeover's hold follows its adopted player while the network has none to show yet)
  const following = deck?.player ?? (mem.holdUntilMs > 0 ? mem.player : 0);
  if (useDeckSync.getState().following !== following) useDeckSync.setState({ following });
  // AUTO ARM [0.59.10]: FOLLOW took another song — the decks it does not follow are armed with the set list's next songs
  const took = deck && match && app.songs[match.i] ? `${deck.player}:${app.songs[match.i].id}` : '';
  if (took && took !== autoArmedFor) {
    autoArmedFor = took;
    if (deckSyncConfig().armAuto) armFromSetList('auto');
  }
  // a song linked by its rekordbox title learns the deck key, so it still matches when a player cannot tell the title
  if (deck && match?.how === 'title') {
    const key = deckKey(deck);
    const song = app.songs[match.i];
    if (key && song && !song.dj?.deckKeys?.includes(key)) app.setSongDj(match.i, linkFromDeck(deck, song.dj));
  }
  return deck;
}

function stopFollowing(): void {
  if (!mem.engaged && !mem.rateSet) return;
  // BACKUP [0.43.0]: FOLLOW switched off on the LIVE computer reaches a STANDBY with the copy — its memory goes, quietly:
  // the rate and the transport are the LIVE computer's here, and nothing was this computer's to give back
  const standby = standingBy();
  if (mem.rateSet && !standby) setRateLive(1);
  mem.rateSet = false;
  mem.engaged = false;
  mem.started = false;
  mem.held = false;
  mem.activating = -1;
  mem.lastWarn = '';
  mem.holdUntilMs = 0;
  setDeckSyncEngaged(false);
  useDeckSync.setState({ following: 0 });
  if (!standby) log('info', 'deck sync', 'FOLLOW off — the transport is yours again');
}

/**
 * BACKUP [0.43.0]: a takeover adopts the LIVE computer's FOLLOW (its live state): the player, the song, the learned lead,
 * engaged and started — so the first poll neither re-seeks the running transport nor ignores the deck's next stop — and
 * holds while this computer joins the players (deckFollowTick: until the player is heard, at most 10 s) — a deck MIX
 * hears needs no join, and is not held. DECK SYNC drives meanwhile, so TC FOLLOW stands down. 'held' or 'adopted'; null
 * when FOLLOW is off here (nothing adopted).
 */
export function adoptDeckFollow(live: { player: number; songIndex: number; songId: string | null; lead: number }, nowMs = performance.now()): 'held' | 'adopted' | null {
  const c = deckSyncConfig();
  if (!c.follow || !(c.on || c.mix) || !(live.player > 0)) return null;
  const songs = useApp.getState().songs;
  const byId = live.songId ? songs.findIndex((s) => s.id === live.songId) : -1;
  mem.player = live.player;
  mem.song = byId >= 0 ? byId : live.songIndex;
  if (Number.isFinite(live.lead)) mem.lead = Math.max(-DECK_LEAD_MAX, Math.min(DECK_LEAD_MAX, live.lead));
  mem.engaged = true;
  mem.started = true;
  mem.held = false;
  mem.activating = -1;
  mem.driftPolls = 0;
  mem.seekAtMs = nowMs;
  mem.engagedAtMs = nowMs;
  mem.lastParkPos = NaN;
  mem.lastReason = '';
  mem.lastWarn = '';
  // (a filler running here is the LIVE computer's: FOLLOW sees it afresh)
  // (a filler started by hand there arms this computer's hold on its first poll: fillerStart is left as it is)
  mem.fillerHold = null;
  mem.fallbackFor = null;
  mem.unknownSinceMs = -1;
  mem.panicHold = null;
  // the pitch the LIVE computer followed is the rate this one plays at (the takeover snapped it): given back on release
  mem.rateSet = c.pitch && Math.abs(clockRate() - 1) > 0.0005;
  const hold = c.on && !isMixPlayer(live.player);
  mem.holdUntilMs = hold ? nowMs + DECK_HOLD_MAX_MS : 0;
  setDeckSyncEngaged(true, null);
  if (useDeckSync.getState().following !== live.player) useDeckSync.setState({ following: live.player });
  kick();
  return hold ? 'held' : 'adopted';
}

/**
 * BACKUP [0.43.0]: DECK SYNC FOLLOW's memory as the LIVE computer's live state carries it — the player it follows, that
 * player's set-list song, the learned lead, the trim, engaged / started — null while it follows no player.
 */
export function deckFollowMemory(): { player: number; songIndex: number; songId: string | null; lead: number; trimMs: number; engaged: boolean; started: boolean } | null {
  if (!(mem.player > 0)) return null;
  const song = mem.song >= 0 ? useApp.getState().songs[mem.song] : undefined;
  return { player: mem.player, songIndex: mem.song, songId: song?.id ?? null, lead: mem.lead, trimMs: deckSyncConfig().trimMs, engaged: mem.engaged, started: mem.started };
}

/** Tests: FOLLOW's memory starts over. */
export function resetDeckFollowForTest(): void {
  Object.assign(mem, newDeckFollowMem());
  setDeckSyncEngaged(false);
  autoArmedFor = '';
}

/** Tests: what the poll does when FOLLOW is off. */
export function stopDeckFollowForTest(): void { stopFollowing(); }

/** Tests: one poll of FOLLOW on a snapshot, as the poll loop runs it. */
export function runDeckFollowForTest(snap: DjSnapshot, rttMs = 0): DjDeck | null {
  return runFollow(applySnapshot(snap), deckSyncConfig(), rttMs);
}

let timer: ReturnType<typeof setTimeout> | null = null;
let polling = false;
let running = false;

/** a change came while a poll ran: the next poll goes at once when it ends */
let kickedWhilePolling = false;

function kick(): void {
  if (!running) return;
  // never a second poll beside the one running (an ARM written mid-poll kicks through the settings) [0.59.10]: it ran
  // on with its own timer, and two poll loops then read the decks
  if (polling) { kickedWhilePolling = true; return; }
  if (timer) clearTimeout(timer);
  timer = setTimeout(poll, 0);
}

async function poll(): Promise<void> {
  if (polling) return;
  polling = true;
  const c = deckSyncConfig();
  let next = 500;
  try {
    // a TEST DECK [0.59.6] is read with the network off as well: it is DECK SYNC's deck like a player's
    if (c.on || c.mix || hasTestDecks()) {
      const t0 = performance.now();
      const network = c.on && isNative();
      const raw = network ? await invoke<DjSnapshot>('djLinkSnapshot', [{}]) : NO_NETWORK;
      // machine health: how long StruKture's engine took to answer [0.40.0]
      if (network) noteBridgeRtt('djLinkSnapshot', t0, performance.now());
      const snap = applySnapshot(raw);
      const rtt = network ? performance.now() - t0 : 0;
      if (c.follow) {
        const deck = runFollow(snap, c, rtt);
        next = deck?.playing ? 40 : 100;
      } else {
        stopFollowing();
        next = 150;
      }
    } else {
      stopFollowing();
      if (useDeckSync.getState().snap) useDeckSync.setState({ snap: null, matches: {} });
    }
  } catch {
    next = 1000;
  }
  polling = false;
  if (running) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(poll, kickedWhilePolling ? 0 : next);
  }
  kickedWhilePolling = false;
}

/**
 * TEST DECKS [0.59.6]: a change is read at once — and starts the poll where DECK SYNC never started it (the browser
 * build: no network there, the test decks only).
 */
export function ensureDeckPolling(): void {
  if (!running) running = true;
  kick();
}
onTestDecksChange(() => ensureDeckPolling());

// ---- designators [0.59.6]

/** The player FOLLOW's mode names: A's or B's deck now, the PLAYER setting's (the other modes pick their own). */
export function followPlayer(c: DeckSyncConfig = deckSyncConfig()): number {
  const { designated } = useDeckSync.getState();
  return c.mode === 'a' ? designated.a : c.mode === 'b' ? designated.b : c.player;
}

/** DECK VIEWER's M: what FOLLOW follows — A, B, MASTER, ON AIR, MIX, a PLAYER, or INTERNAL (FOLLOW off: the transport is yours). */
export type FollowOutput = 'a' | 'b' | 'master' | 'onair' | 'mix' | 'player' | 'internal';
export function followOutput(c: DeckSyncConfig = deckSyncConfig()): FollowOutput { return c.follow ? c.mode : 'internal'; }
export function setFollowOutput(o: Exclude<FollowOutput, 'player'>): void {
  if (o === 'internal') setDeckSync({ follow: false }, 'DECK SYNC follow');
  else setDeckSync({ follow: true, mode: o }, 'DECK SYNC follow');
  kick();
}
/** A or B holds `player` (1-6), or 0 = AUTO. */
export function setDesignator(which: 'a' | 'b', player: number): void {
  const p = Math.max(0, Math.min(DECK_SLOTS, Math.round(player)));
  // AUTO pressed: let go of the deck AUTO held, so the next read takes the first connected one again
  if (!p) useDeckSync.setState((s) => ({ designated: { ...s.designated, [which]: 0 } }));
  setDeckSync(which === 'a' ? { deckA: p } : { deckB: p }, `DECK ${which.toUpperCase()}`);
  log('info', 'deck sync', `designator ${which.toUpperCase()} → ${p ? `deck ${p}, held whatever the decks do` : 'AUTO: the first deck that connects'}`);
  kick();
}
/** A deck slot's name (DJ A, Booth …), '' for none. */
export function setDeckName(player: number, name: string): void {
  if (!(player >= 1 && player <= DECK_SLOTS)) return;
  const names = [...deckSyncConfig().names];
  names[player - 1] = name.trim().slice(0, 24);
  setDeckSync({ names }, `DECK ${player} name → ${names[player - 1] ? `"${names[player - 1]}"` : 'none'}`);
}
/** Forget the deck a slot held for a player that is gone. */
export function clearLastSeen(player: number): void {
  const lastSeen = { ...useDeckSync.getState().lastSeen };
  if (!lastSeen[player]) return;
  delete lastSeen[player];
  useDeckSync.setState({ lastSeen });
}

/** What CLEAR DECKS would take away: the test decks loaded, and the slots that keep a player's last track. */
export function clearableDecks(): { tests: number; held: number } {
  const { snap, lastSeen } = useDeckSync.getState();
  const live = new Set((snap?.decks ?? []).filter((d) => !d.test && !d.mix).map((d) => d.player));
  return { tests: (snap?.decks ?? []).filter((d) => d.test).length, held: Object.keys(lastSeen).filter((p) => !live.has(Number(p))).length };
}

/**
 * CLEAR DECKS [0.59.8]: every test deck ejected and every slot's last-heard track forgotten, in one press — for when the
 * real players are on the network. The players themselves stay as they are. Said in the LOG.
 */
export function clearDecks(): { tests: number; held: number } {
  const was = clearableDecks();
  const tests = clearTestDecks();
  // only the slots whose player is gone: a player on the network refreshes its own on the next read anyway
  const live = new Set((useDeckSync.getState().snap?.decks ?? []).filter((d) => !d.test && !d.mix).map((d) => d.player));
  const kept: Record<number, { deck: DjDeck; at: number }> = {};
  for (const [p, v] of Object.entries(useDeckSync.getState().lastSeen)) if (live.has(Number(p))) kept[Number(p)] = v;
  useDeckSync.setState({ lastSeen: kept });
  if (tests || was.held) log('info', 'deck sync', `CLEAR DECKS — ${tests} test deck${tests === 1 ? '' : 's'} ejected, ${was.held} last-heard slot${was.held === 1 ? '' : 's'} cleared`);
  kick();
  return { tests, held: was.held };
}

// ---- ARM [0.59.10]

/** A slot's arm as it stands. */
export function deckArm(player: number, c: DeckSyncConfig = deckSyncConfig()): DeckArm {
  return c.arms[player - 1] ?? {};
}

export type ArmResult = { ok: true; target: 'this' | 'next' | 'none' } | { ok: false; why: string };

/**
 * ARM a set-list song on deck slot `player` (1-6), or disarm it (songId null): onto the track the deck holds when
 * StruKture cannot tell what that track is, else onto the next track the deck loads (deckMatch.armTarget; `playingToo`
 * false: never onto a track that plays). One-shot: the armed track leaving the deck spends it. Refused, with the reason:
 * a slot out of 1-6, a song not in the set list, a filler, a song with no audio. Said in the LOG unless `quiet`.
 */
export function armDeck(player: number, songId: string | null, opts: { by?: 'mcp'; playingToo?: boolean; quiet?: boolean } = {}): ArmResult {
  if (!(Number.isInteger(player) && player >= 1 && player <= DECK_SLOTS)) return { ok: false, why: `deck slots are 1-${DECK_SLOTS}` };
  const arms = [...deckSyncConfig().arms];
  const was = arms[player - 1] ?? {};
  const tag = opts.by === 'mcp' ? ' (mcp)' : '';
  if (!songId) {
    if (!was.next && !was.now) return { ok: true, target: 'none' };
    arms[player - 1] = {};
    writeArms(arms);
    if (!opts.quiet) log('info', 'deck sync', `ARM · deck ${player} disarmed${tag}`);
    kick();
    return { ok: true, target: 'none' };
  }
  const songs = useApp.getState().songs;
  const song = songs.find((s) => s.id === songId);
  if (!song) return { ok: false, why: 'that song is not in the set list' };
  if (song.filler) return { ok: false, why: `"${song.name}" is a filler — FILLER FALLBACK starts it when a track is not in the set list` };
  if (song.missing) return { ok: false, why: `"${song.name}" has no audio — relink it first` };
  const deck = (useDeckSync.getState().snap?.decks ?? []).find((d) => d.player === player && !d.mix) ?? null;
  const load = deck ? deckLoadId(deck) : null;
  const target = armTarget(deck, deck ? matchDeckTrack(deck, songs) : null, was, opts.playingToo !== false);
  arms[player - 1] = target === 'this' && load
    // (a NEXT already waiting waits for a load after this one)
    ? { ...(was.next && { next: { ...was.next, from: load } }), now: { songId, load } }
    : { ...(was.now && { now: was.now }), next: { songId, from: load } };
  writeArms(arms);
  if (!opts.quiet) {
    log('info', 'deck sync', target === 'this'
      ? `ARM · deck ${player}'s track is “${song.name}” until it leaves the deck${tag}`
      : `ARM · the next track deck ${player} loads plays “${song.name}”, unless it is clearly another set-list song${tag}`);
  }
  kick();
  return { ok: true, target };
}

/**
 * ARM FROM SET LIST: the set list's next songs, one a deck, onto the decks FOLLOW does not follow — in turn from the deck
 * after the followed one (two decks: the other one), starting after the song the followed deck plays. With no song
 * followed (before the show): every deck, lowest number first, from the set list's active song. Never onto a track that
 * plays. AUTO ARM runs it each time FOLLOW takes another song. One LOG line.
 */
export function armFromSetList(by: 'ui' | 'auto' | 'mcp' = 'ui'): { player: number; songId: string; song: string; target: 'this' | 'next' }[] {
  const app = useApp.getState();
  const { snap, following, matches } = useDeckSync.getState();
  const decks = (snap?.decks ?? []).filter((d) => !d.mix && d.player >= 1 && d.player <= DECK_SLOTS);
  const fm = following ? matches[following] ?? null : null;
  const players = decks.map((d) => d.player).sort((a, b) => a - b);
  const order = fm ? [...players.filter((p) => p > following), ...players.filter((p) => p < following)] : players;
  let i = fm ? fm.i + 1 : app.activeSong;
  const out: { player: number; songId: string; song: string; target: 'this' | 'next' }[] = [];
  for (const p of order) {
    while (i < app.songs.length && (app.songs[i].filler || app.songs[i].missing)) i++;
    const s = app.songs[i++];
    if (!s) break;
    const r = armDeck(p, s.id, { playingToo: false, quiet: true, ...(by === 'mcp' && { by: 'mcp' as const }) });
    if (r.ok && r.target !== 'none') out.push({ player: p, songId: s.id, song: s.name, target: r.target });
  }
  const what = by === 'auto' ? 'AUTO ARM' : 'ARM FROM SET LIST';
  const tag = by === 'mcp' ? ' (mcp)' : '';
  if (out.length) log('info', 'deck sync', `${what} — ${out.map((x) => `deck ${x.player}${x.target === 'this' ? '\'s track is' : ' next:'} “${x.song}”`).join(' · ')}${tag}`);
  else if (by !== 'auto') log('info', 'deck sync', `${what} — nothing armed: ${decks.length ? 'the set list has no song after the one playing' : 'no deck on the network yet'}${tag}`);
  return out;
}

/** AUTO ARM on / off — on arms the decks at once when FOLLOW plays a set-list song. */
export function setArmAuto(on: boolean): void {
  setDeckSync({ armAuto: on }, 'AUTO ARM');
  if (on) autoArmedFor = '';
}

/** Boot: push the project's DECK SYNC settings to the host and start polling. Returns the stop. */
export function startDeckSync(): () => void {
  if (!isNative() || running) return () => {};
  running = true;
  void pushConfig(true);
  kick();
  const stopMix = startMixListen();
  // a project load replaces the settings: re-send when its DECK SYNC block differs
  const unsub = useSettings.subscribe((s, prev) => {
    if (s.set.deckSync !== prev.set.deckSync) { void pushConfig(); kick(); }
  });
  return () => {
    running = false;
    if (timer) clearTimeout(timer);
    unsub();
    stopMix();
  };
}

// ---- links

/** LINK on a deck row: the song is the track that deck has loaded. */
export function linkSongToDeck(songIndex: number, player: number): void {
  const deck = useDeckSync.getState().snap?.decks.find((d) => d.player === player);
  const app = useApp.getState();
  const song = app.songs[songIndex];
  if (!deck || !song) return;
  // one track, one song: a key linked to another song before (a wrong LINK) moves here
  const key = deckKey(deck);
  if (key) app.songs.forEach((s, i) => {
    if (i !== songIndex && s.dj?.deckKeys?.includes(key)) app.setSongDj(i, { ...s.dj, deckKeys: s.dj.deckKeys.filter((k) => k !== key) });
  });
  app.setSongDj(songIndex, linkFromDeck(deck, song.dj));
  log('info', 'deck sync', `"${song.name}" linked to player ${player}'s ${deck.track.title ? `“${deck.track.title}”` : 'track'}`);
}

export function unlinkSong(songIndex: number): void {
  const song = useApp.getState().songs[songIndex];
  if (!song?.dj) return;
  useApp.getState().setSongDj(songIndex, undefined);
  log('info', 'deck sync', `"${song.name}" unlinked from rekordbox`);
}

/**
 * Read a rekordbox collection XML and link every set-list song it holds (same file, same file
 * name and length, or same title). Returns a one-line summary for the panel.
 */
export function importRekordboxXmlText(text: string, file: string): string {
  const collection = parseRekordboxXml(text);
  const app = useApp.getState();
  const found = matchCollection(app.songs, collection.tracks);
  for (const m of found) app.setSongDj(m.i, linkFromRekordbox(m.track, app.songs[m.i]?.dj));
  const name = file.replace(/^.*[\\/]/, '') || 'rekordbox.xml';
  useDeckSync.setState({ collection: { file: name, tracks: collection.tracks.length, linked: found.length } });
  const byHow = (h: string) => found.filter((m) => m.how === h).length;
  const line = `${name} · ${collection.tracks.length} tracks · ${found.length} of ${app.songs.length} set-list song${app.songs.length === 1 ? '' : 's'} linked`
    + (found.length ? ` (${byHow('path')} by file, ${byHow('file')} by file name, ${byHow('title')} by title)` : '');
  log('info', 'deck sync', `rekordbox XML · ${line}`);
  return line;
}

/** Native: pick a rekordbox XML file and import it. */
export async function importRekordboxXml(): Promise<string> {
  const { pickPath } = await import('@/settings/devices');
  const path = await pickPath('file', 'rekordbox collection XML (rekordbox › File › Export Collection in xml format)', '', '*.xml');
  if (!path) return '';
  const { fs } = await import('@/persist/fs');
  return importRekordboxXmlText(await fs().readText(path), path);
}

/** USE REKORDBOX GRID: the active song's tempo map from its linked rekordbox beat grid. */
export async function applyRekordboxGrid(): Promise<string> {
  const app = useApp.getState();
  const song = app.songs[app.activeSong];
  if (!song?.dj?.grid?.length) return 'this song has no rekordbox beat grid — import the rekordbox XML first';
  const { E } = await import('./state');
  if (!E.A) return 'load and analyse the song first';
  const map = rekordboxTempoMap(song.dj.grid, E.A.dur);
  if (!map) return 'the rekordbox beat grid is empty';
  const { setSongTempoMap } = await import('./tempo');
  setSongTempoMap(map, { label: 'rekordbox grid', log: `BPM / BEAT GRID from rekordbox · ${map.length === 1 ? `${map[0].bpm} BPM, beat 1 at ${(map[0].anchor ?? 0).toFixed(3)} s` : `${map.length} tempo ranges`}` });
  return `grid from rekordbox · ${map.length} range${map.length === 1 ? '' : 's'}`;
}
