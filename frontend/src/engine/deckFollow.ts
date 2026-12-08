/**
 * DECK SYNC › FOLLOW: StruKture's transport plays the set-list song the chosen deck is playing,
 * at the deck's playhead and the DJ's pitch. Whatever follows StruKture (the TIMECODE generator's
 * MTC / Art-Net / LTC at each song's TC offset, ROUTING, LightAct …) then follows the decks.
 * Pure: engine/deckSync.ts supplies the snapshot, the match and the transport actions.
 */
import { deckKey, type DjDeck } from './deckMatch';

/** re-seek past this error (s) on two polls in a row — one frame at 25 fps */
export const DECK_DRIFT = 0.04;
export const DECK_DRIFT_POLLS = 2;
export const DECK_SEEK_COOLDOWN_MS = 500;
export const DECK_LEAD_MAX = 0.25;
/** a paused deck that moves by more than this (s) was cued / scrubbed: move the playhead with it */
export const DECK_PARK_MOVE = 0.05;
/** follow the DJ's pitch only inside StruKture's rate range */
export const DECK_RATE_MIN = 0.5;
export const DECK_RATE_MAX = 1.5;
/** no packet from the deck for this long (ms): its playhead is a guess — hold, never seek on it */
export const DECK_STALE_MS = 1000;
/** an activation that has not landed after this long (ms) is asked for again */
export const DECK_ACTIVATE_RETRY_MS = 4000;
/**
 * BACKUP [0.43.0]: a takeover adopts the LIVE computer's FOLLOW while this computer joins the players (about 4 s): FOLLOW
 * holds until the adopted player's status is heard on a joined network — younger than this (ms) — at most DECK_HOLD_MAX_MS
 */
export const DECK_HOLD_STATUS_MS = 1000;
export const DECK_HOLD_MAX_MS = 10000;
/**
 * [0.59.9] a poll whose answer from the players took longer than this (ms) — a busy moment: a new song's waveform being
 * read, a project save — cannot tell drift: the deck's age is a guess. It neither counts towards a re-seek nor teaches the
 * lead (one such poll made a 70-100 ms "drift" the next ordinary poll undid: two re-seeks, two LTC jumps).
 */
export const DECK_RTT_TRUST_MS = 60;

/** Where a song FOLLOW switches to starts [0.59.9]: the deck's playhead at `atMs`, running on at `rate` (0 = it stands). */
export interface DeckStart { pos: number; atMs: number; rate: number }
/** The deck's playhead at `nowMs` from a DeckStart. */
export function deckStartAt(s: DeckStart, nowMs: number): number {
  return Math.max(0, s.pos + (Math.max(0, nowMs - s.atMs) / 1000) * s.rate);
}

export interface DeckFollowIo {
  activeSong: number;
  ready: boolean;
  playing: boolean;
  /** current playhead (s) */
  pos: number;
  /** current playback rate (1 = 100 %) */
  rate: number;
  /** the active song's length (s), null when unknown */
  dur: number | null;
  nowMs: number;
  /** switch to song i — at `start`, the deck's playhead [0.59.9], so no frame of the song's start goes out first */
  activate: (i: number, start?: DeckStart) => void;
  seek: (t: number) => void;
  play: () => void;
  pause: () => void;
  setRate: (rate: number) => void;
  log: (msg: string) => void;
  /** BACKUP [0.43.0]: the network is joined and this player's status is fresh (younger than DECK_HOLD_STATUS_MS) — what ends a takeover's hold */
  heard?: (player: number) => boolean;
  /** FILLER [0.58.0]: the DEFAULT filler (its set-list index and name) while FILLER FALLBACK is on and the set list has one */
  fallbackFiller?: () => { index: number; name: string } | null;
  /**
   * FILLER [0.58.0]: the filler running now — its name, whether the operator started it (FOLLOW holds for that) and which
   * start by hand it is (the hold is armed once per start)
   */
  filler?: { name: string; byHand: boolean; start?: number } | null;
  /** FILLER [0.58.0]: start the filler at set-list index i (FOLLOW's fallback) */
  startFiller?: (i: number) => void;
  /**
   * FILLER [0.58.0]: the set list's active row is a filler PANIC stopped (the engine holds no entry) — FOLLOW's PANIC hold
   * lasts while it is: a song or a filler started by hand ends it
   */
  fillerStopped?: boolean;
}

/** FILLER [0.58.0]: a deck whose player has not said what it plays yet gets this long (ms) before FOLLOW falls back */
export const FILLER_WAIT_MS = 1500;

/** What a deck plays, as FOLLOW tells one track from the next (the player, and the track's identity on it). */
export function deckTrackIdentity(deck: DjDeck): string {
  return `${deck.player}|${deck.mix?.songId ?? deckKey(deck) ?? deck.track.trackKey ?? ''}|${deck.track.title ?? ''}`;
}

/**
 * `held` was taken on that player before it told what its track is, and `now` is the same player telling it: `held` has
 * no title, and no key — or one naming the same player slot and rekordbox id, its length still unknown while the
 * rekordbox details were being read (`2|3:12:0|` → `2|3:12:245|Night Drive`).
 */
function sameDeckUntold(held: string, now: string): boolean {
  const [p, k, t] = held.split('|');
  const [np, nk] = now.split('|');
  if (np !== p || t) return false;
  const slotAndId = (key: string | undefined) => (key ?? '').split(':').slice(0, 2).join(':');
  return !k || (k.includes(':') && slotAndId(k) === slotAndId(nk));
}

export interface DeckFollowOpts {
  /** added to the deck's playhead: + = StruKture later in the song (s) */
  trim: number;
  /** follow the DJ's pitch with the playback rate */
  followPitch: boolean;
  /** false: this poll's deck position is not to be trusted for drift (its answer came late, DECK_RTT_TRUST_MS) [0.59.9] */
  measureOk?: boolean;
}

export interface DeckFollowMem {
  player: number;
  song: number;
  engaged: boolean;
  activating: number;
  activatingAtMs: number;
  lead: number;
  seekAtMs: number;
  driftPolls: number;
  engagedAtMs: number;
  /** FOLLOW started the transport (a later pause with the deck still playing is the operator's) */
  started: boolean;
  /** the operator paused while the deck plays: hold until play is pressed or the deck stops and restarts */
  held: boolean;
  /** FOLLOW changed the playback rate (restored to 100 % on release) */
  rateSet: boolean;
  lastParkPos: number;
  lastReason: string;
  /** the hold notice last logged (stale / unknown playhead), so it is said once */
  lastWarn: string;
  /**
   * BACKUP [0.43.0]: a takeover adopted the LIVE computer's FOLLOW — until this io.nowMs (0 = no hold) FOLLOW neither
   * parks on a listen-only "not playing" nor releases, unless the adopted player is heard first
   */
  holdUntilMs: number;
  /**
   * FILLER [0.58.0]: what the followed deck played when FOLLOW first saw a filler the operator started (deckTrackIdentity):
   * FOLLOW holds while it plays that, and takes over again once it plays another track. null = no such hold.
   */
  fillerHold: string | null;
  /** FILLER [0.58.0]: the start by hand the hold was armed for (io.filler.start) — armed once per start, never again after it let go */
  fillerStart: number;
  /** FILLER [0.58.0]: the track (deckTrackIdentity) FOLLOW last fell back to a filler on — left by hand, it is not started again for that track */
  fallbackFor: string | null;
  /** FILLER [0.58.0]: since when (io.nowMs) the deck plays a track not in the set list with no filler yet; -1 = not now */
  unknownSinceMs: number;
  /**
   * FILLER [0.58.0]: what the followed deck played when PANIC stopped a filler (deckTrackIdentity, armPanicHold): FOLLOW
   * starts and brings back nothing while it plays that. null = no such hold.
   */
  panicHold: string | null;
}
export const newDeckFollowMem = (): DeckFollowMem => ({
  player: 0, song: -1, engaged: false, activating: -1, activatingAtMs: -1e9, lead: 0, seekAtMs: -1e9, driftPolls: 0, engagedAtMs: -1e9,
  started: false, held: false, rateSet: false, lastParkPos: NaN, lastReason: '', lastWarn: '', holdUntilMs: 0, fillerHold: null, fillerStart: 0, fallbackFor: null, unknownSinceMs: -1,
  panicHold: null,
});

/**
 * FILLER [0.58.0]: PANIC stopped a filler and its row stays the active entry — FOLLOW holds on the track `deck` plays: it
 * starts and brings back nothing (no song, no DEFAULT filler) until that deck plays another track or a song or a filler
 * is started by hand (PLAY is refused while that filler's row is the active entry — a click on it starts it again). No
 * deck followed: nothing to hold.
 */
export function armPanicHold(m: DeckFollowMem, deck: DjDeck | null): void {
  if (!deck) return;
  m.panicHold = deckTrackIdentity(deck);
  // left on this track: the DEFAULT filler is not started again for it once the hold lets go
  m.fallbackFor = m.panicHold;
}

/** the DJ's effective speed as a playback rate */
export function deckRate(deck: Pick<DjDeck, 'pitchPercent'>): number {
  const r = 1 + (Number.isFinite(deck.pitchPercent) ? deck.pitchPercent : 0) / 100;
  return Math.max(DECK_RATE_MIN, Math.min(DECK_RATE_MAX, r));
}

function release(io: DeckFollowIo, m: DeckFollowMem, reason: string): void {
  if (m.engaged && io.playing) io.pause();
  if (m.rateSet) { io.setRate(1); m.rateSet = false; }
  if (m.engaged || reason !== m.lastReason) io.log(reason);
  m.engaged = false;
  m.started = false;
  m.held = false;
  m.activating = -1;
  m.lastReason = reason;
}

/**
 * One poll. `deck` = the deck that drives the show (pickDeck), `songIndex` = its set-list song
 * (matchDeckTrack) or -1.
 */
export function deckFollowTick(deck: DjDeck | null, songIndex: number, io: DeckFollowIo, opts: DeckFollowOpts, m: DeckFollowMem): void {
  // BACKUP [0.43.0]: right after a takeover the players send this computer no status until it has joined them — what a
  // listen-only snapshot says of play is nothing: hold (the transport runs on as the LIVE computer left it) until the
  // adopted player is heard, at most DECK_HOLD_MAX_MS
  if (m.holdUntilMs > 0) {
    const heard = !!io.heard?.(m.player);
    if (!heard && io.nowMs < m.holdUntilMs) { m.driftPolls = 0; return; }
    m.holdUntilMs = 0;
    // the first correction after the hold measures the freewheel through the join, not the rig: not learned into the lead
    m.seekAtMs = io.nowMs;
    m.engagedAtMs = io.nowMs;
    io.log(heard ? `DECK SYNC · player ${m.player} heard — FOLLOW goes on from here` : `DECK SYNC · player ${m.player} not heard ${DECK_HOLD_MAX_MS / 1000} s after the takeover — FOLLOW goes by what the network says`);
  }
  if (!deck) { m.unknownSinceMs = -1; release(io, m, 'DECK SYNC · no deck to follow — paused'); return; }
  const tag = `DECK SYNC · player ${deck.player}`;
  // FILLER [0.58.0]: PANIC stopped a filler (armPanicHold) — FOLLOW holds while the deck plays the track it played then,
  // the transport stays stopped and that filler's row is still the active entry
  if (m.panicHold !== null) {
    const ident = deckTrackIdentity(deck);
    // the player told what it plays after PANIC (its title, its rekordbox id): the same track
    if (m.panicHold !== ident && sameDeckUntold(m.panicHold, ident)) {
      if (m.fallbackFor === m.panicHold) m.fallbackFor = ident;
      m.panicHold = ident;
    }
    if (m.panicHold === ident && !io.playing && io.fillerStopped) {
      m.unknownSinceMs = -1;
      release(io, m, `${tag} · PANIC — FOLLOW holds until the deck's next track, or a song or filler you start`);
      return;
    }
    m.panicHold = null;   // another track, PLAY, or a start by hand: FOLLOW goes on
  }
  // FILLER [0.58.0]: a filler the operator started holds FOLLOW while the followed deck plays the track it played then —
  // armed once per start by hand (an activation FOLLOW asks for after the hold let go never re-arms it)
  if (io.filler?.byHand) {
    const ident = deckTrackIdentity(deck);
    const start = io.filler.start ?? 0;
    if (start !== m.fillerStart) {
      m.fillerStart = start;
      m.fillerHold = ident;
      release(io, m, `${tag} · FILLER "${io.filler.name}" was started by hand — FOLLOW waits for the deck's next track`);
    }
    // the player told what it plays after the punt (its title, its rekordbox id): the same track
    if (m.fillerHold !== null && m.fillerHold !== ident && sameDeckUntold(m.fillerHold, ident)) m.fillerHold = ident;
    if (m.fillerHold !== null && m.fillerHold === ident) return;
    m.fillerHold = null;   // another track: FOLLOW takes over again
  } else m.fillerHold = null;
  if (songIndex < 0) {
    const what = deck.track.title ? `“${deck.track.title}”` : 'its track';
    if (io.filler) {
      // a filler runs (FOLLOW's own or the operator's): it goes on — a track not in the set list never swaps it
      m.unknownSinceMs = -1;
      release(io, m, `${tag} plays ${what}, which is not in the set list — FILLER "${io.filler.name}" goes on`);
      return;
    }
    // left by hand on this track (SONG, a click on a song): FOLLOW does not start the default again until another track
    const fb = deck.playing && m.fallbackFor !== deckTrackIdentity(deck) ? io.fallbackFiller?.() ?? null : null;
    if (fb) {
      if (m.unknownSinceMs < 0) m.unknownSinceMs = io.nowMs;
      // a player says what it plays a moment after the load: no title yet, or its rekordbox details still being fetched
      // (the title a set-list match needs comes with them) — FOLLOW gives it FILLER_WAIT_MS
      const told = !!(deck.mix || deck.track.title || (deck.track.rekordboxId && deck.track.state !== 'fetching'));
      if (!told && io.nowMs - m.unknownSinceMs < FILLER_WAIT_MS) return;
      // asked once; again if it has not landed
      if (m.activating === fb.index && io.nowMs - m.activatingAtMs < DECK_ACTIVATE_RETRY_MS) return;
      release(io, m, `${tag} plays ${what}, which is not in the set list — the default FILLER "${fb.name}" takes over`);
      m.activating = fb.index;
      m.activatingAtMs = io.nowMs;
      m.fallbackFor = deckTrackIdentity(deck);
      io.startFiller?.(fb.index);
      // (the polls after it say nothing more of it: the filler going on is what was just said)
      m.lastReason = `${tag} plays ${what}, which is not in the set list — FILLER "${fb.name}" goes on`;
      return;
    }
    m.unknownSinceMs = -1;
    release(io, m, `${tag} plays ${what}, which is not in the set list — paused`);
    return;
  }
  m.unknownSinceMs = -1;
  m.fallbackFor = null;   // a set-list track: the next track not in the set list falls back again, even one played before
  m.lastReason = '';
  if (deck.player !== m.player || songIndex !== m.song) {
    m.player = deck.player;
    m.song = songIndex;
    m.started = false;
    m.held = false;
    m.lastParkPos = NaN;
  }
  if (io.activeSong !== songIndex) {
    m.started = false;
    m.held = false;
    // asked once; again if it has not landed (superseded by a click on another song, a decode that failed)
    if (m.activating !== songIndex || io.nowMs - m.activatingAtMs > DECK_ACTIVATE_RETRY_MS) {
      m.activating = songIndex;
      m.activatingAtMs = io.nowMs;
      m.engaged = true;
      io.log(`${tag} → song ${songIndex + 1}`);
      // the song comes in at the deck's playhead (run on to the moment it lands), never at its start: TIMECODE OUT goes
      // straight to the deck's frame [0.59.9]. Not on a playhead that is unknown or only extrapolated.
      const known = deck.positionKnown !== false && !(deck.seenAgeMs != null && deck.seenAgeMs > DECK_STALE_MS);
      const r = opts.followPitch ? deckRate(deck) : 1;
      io.activate(songIndex, known ? { pos: Math.max(0, deck.positionSec + opts.trim) + m.lead * r, atMs: io.nowMs, rate: deck.playing ? r : 0 } : undefined);
    }
    return; // activation is asynchronous: the next poll seeks
  }
  m.activating = -1;
  if (!io.ready) return;

  // a playhead that is unknown or only extrapolated must never move the show: StruKture runs on as it is
  const hold = deck.positionKnown === false
    ? `${tag} gives no playhead for this track (not analysed in rekordbox?) — DECK SYNC follows the song but cannot place it`
    : deck.seenAgeMs != null && deck.seenAgeMs > DECK_STALE_MS
      ? `${tag} went quiet — StruKture runs on until the deck is heard again`
      : '';
  if (hold) {
    if (hold !== m.lastWarn) { io.log(hold); m.lastWarn = hold; }
    m.driftPolls = 0;
    return;
  }
  if (m.lastWarn) { io.log(`${tag} heard again — following`); m.lastWarn = ''; }

  const rate = opts.followPitch ? deckRate(deck) : 1;
  const target = Math.max(0, deck.positionSec + opts.trim);
  if (opts.followPitch && deck.playing && Math.abs(io.rate - rate) > 0.0005) { io.setRate(rate); m.rateSet = true; }
  if (!opts.followPitch && m.rateSet) { io.setRate(1); m.rateSet = false; }

  if (!deck.playing) {
    m.started = false;
    m.held = false;
    if (io.playing && m.engaged) { io.pause(); io.log(`${tag} stopped — paused at ${target.toFixed(2)} s`); }
    // a stopped deck that is cued or scrubbed moves the playhead with it
    if (!Number.isFinite(m.lastParkPos) || Math.abs(target - m.lastParkPos) > DECK_PARK_MOVE) {
      if (Math.abs(io.pos - target) > DECK_DRIFT) io.seek(target);
      m.lastParkPos = target;
    }
    m.engaged = true;
    return;
  }
  m.lastParkPos = NaN;
  if (io.dur != null && target >= io.dur - 0.05) {
    if (io.playing) io.pause();
    // the end is not a pause by hand: if the deck jumps back (a hot cue, a loop across the end) FOLLOW starts again
    m.started = false;
    return; // the deck plays past the end of StruKture's file (a longer version): hold at the end
  }

  if (!io.playing) {
    if (m.started) {
      // FOLLOW started it and the transport stopped while the deck plays: the operator paused by hand
      m.started = false;
      m.held = true;
      io.log(`${tag} · transport paused by hand — DECK SYNC holds (press play to follow again)`);
      return;
    }
    if (m.held) return;
    io.seek(target + m.lead * rate);
    io.play();
    m.engaged = true;
    m.started = true;
    m.seekAtMs = io.nowMs;
    m.engagedAtMs = io.nowMs;
    m.driftPolls = 0;
    io.log(`${tag} · following from ${target.toFixed(2)} s${rate !== 1 ? ` at ${((rate - 1) * 100).toFixed(2)} %` : ''}`);
    return;
  }
  if (m.held) {
    m.held = false;
    m.started = true;
    m.engaged = true;
    m.seekAtMs = -1e9;
    io.log(`${tag} · play pressed — following the deck again`);
  }
  // fine alignment: learn the seek → audio latency into the lead, re-seek only on real drift — measured only on a poll
  // whose answer came in time: a late one's deck age is a guess (DECK_RTT_TRUST_MS)
  if (opts.measureOk === false) return;
  const err = target - io.pos;
  m.driftPolls = Math.abs(err) > DECK_DRIFT ? m.driftPolls + 1 : 0;
  if (m.driftPolls >= DECK_DRIFT_POLLS && io.nowMs - m.seekAtMs > DECK_SEEK_COOLDOWN_MS) {
    const settled = io.nowMs - m.engagedAtMs > 1500;
    if (settled && Math.abs(err) < DECK_LEAD_MAX * 2) m.lead = Math.max(-DECK_LEAD_MAX, Math.min(DECK_LEAD_MAX, m.lead + 0.5 * err));
    io.seek(target + m.lead * rate);
    m.seekAtMs = io.nowMs;
    m.driftPolls = 0;
    io.log(`${tag} · re-aligned · was ${Math.round(err * 1000)} ms off · lead now ${Math.round(m.lead * 1000)} ms`);
  }
}
