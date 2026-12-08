/**
 * DECK SYNC settings (project-scoped, under Settings.deckSync). A leaf module: settings.ts and
 * engine/deckSync.ts both read it, and it imports nothing, so neither load order can trip on it.
 */
/** 'a' / 'b' [0.59.6]: the deck designator A or B holds (DECK VIEWER's M) */
export type DeckFollowMode = 'master' | 'onair' | 'player' | 'mix' | 'a' | 'b';

export interface DeckSyncConfig {
  /** DECK SYNC on: StruKture is on the Pro DJ Link network and shows the decks */
  on: boolean;
  /** FOLLOW: the transport plays the song the chosen deck plays */
  follow: boolean;
  /** which deck drives the show */
  mode: DeckFollowMode;
  /** mode 'player': that player number */
  player: number;
  /** join the network as a player (needed for status and track details); off = listen only */
  join: boolean;
  /** StruKture's player number: 0 = auto (a free one) */
  linkId: number;
  /** the network adapter's IPv4; '' = the one on the players' subnet */
  iface: string;
  /** read each loaded track's title, artist, length and beat grid from the players */
  metadata: boolean;
  /** follow the DJ's pitch with the playback rate */
  pitch: boolean;
  /** added to the deck's playhead (ms): + = StruKture later in the song */
  trimMs: number;
  /** MIX: listen to the DJ's mix on the REALTIME capture and recognise the set-list song playing */
  mix: boolean;
  /** MIX: which capture inputs make the mix — bit n = input n + 1, 0 = all of them */
  mixChannels: number;
  /** DECK· routes read the waveform this far ahead of the playhead (ms): a projector's or LED processor's delay */
  waveAheadMs: number;
  /**
   * FILLER FALLBACK [0.58.0]: FOLLOW starts the DEFAULT filler when the followed deck plays a track that is not in the set
   * list, instead of pausing. Does nothing while the set list has no filler.
   */
  fillerFallback: boolean;
  /**
   * DESIGNATORS [0.59.6]: A and B each hold a deck. 0 = AUTO: A takes the first player that connects (a TEST DECK counts),
   * B the next, each kept while that player stays; 1-6 = that player, pinned, whatever the decks do. FOLLOW's output
   * (DECK VIEWER's M) picks A, B (mode 'a' / 'b'), MASTER, ON AIR or INTERNAL (FOLLOW off).
   */
  deckA: number;
  deckB: number;
  /** each deck slot's name (index 0 = player 1), '' = none — kept with the project whether a player is there or not */
  names: string[];
  /** ARM [0.59.10]: each deck slot's arm (index 0 = player 1), {} = none — kept with the project */
  arms: DeckArm[];
  /** AUTO ARM [0.59.10]: each time FOLLOW takes another song, the decks it does not follow are armed with the set list's next songs */
  armAuto: boolean;
}

/**
 * ARM [0.59.10]: a set-list song armed on a deck slot — one-shot. `next` waits for the next track the deck loads (any
 * track but `from`, the one it held when armed; null = it held none); it then becomes `now`: that track (`load`) plays
 * the song while the deck holds it, unless the track is clearly another set-list song. Loading another track or
 * ejecting spends it. A deck's load is deckMatch.deckLoadId.
 */
export interface DeckArm {
  next?: { songId: string; from: string | null };
  now?: { songId: string; load: string };
}

function armOf(v: unknown): DeckArm {
  if (!v || typeof v !== 'object') return {};
  const o = v as { next?: { songId?: unknown; from?: unknown }; now?: { songId?: unknown; load?: unknown } };
  const out: DeckArm = {};
  if (o.next && typeof o.next.songId === 'string' && o.next.songId) out.next = { songId: o.next.songId, from: typeof o.next.from === 'string' ? o.next.from : null };
  if (o.now && typeof o.now.songId === 'string' && o.now.songId && typeof o.now.load === 'string' && o.now.load) out.now = { songId: o.now.songId, load: o.now.load };
  return out;
}

/** the deck slots DECK VIEWER always shows: Pro DJ Link players 1-6 */
export const DECK_SLOTS = 6;

export const DECK_SYNC_DEFAULTS: DeckSyncConfig = {
  on: false, follow: true, mode: 'onair', player: 1, join: true, linkId: 0, iface: '', metadata: true, pitch: true, trimMs: 0,
  mix: false, mixChannels: 0, waveAheadMs: 0, fillerFallback: true, deckA: 0, deckB: 0, names: ['', '', '', '', '', ''],
  arms: [{}, {}, {}, {}, {}, {}], armAuto: false,
};

export function normalizeDeckSync(v: unknown): DeckSyncConfig {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<Record<keyof DeckSyncConfig, unknown>>;
  const d = DECK_SYNC_DEFAULTS;
  const bool = (x: unknown, f: boolean) => (typeof x === 'boolean' ? x : f);
  const int = (x: unknown, f: number, lo: number, hi: number) => (typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(lo, Math.round(x))) : f);
  return {
    on: bool(o.on, d.on),
    follow: bool(o.follow, d.follow),
    mode: o.mode === 'master' || o.mode === 'onair' || o.mode === 'player' || o.mode === 'mix' || o.mode === 'a' || o.mode === 'b' ? o.mode : d.mode,
    player: int(o.player, d.player, 1, 6),
    join: bool(o.join, d.join),
    linkId: int(o.linkId, d.linkId, 0, 6),
    iface: typeof o.iface === 'string' ? o.iface.trim() : d.iface,
    metadata: bool(o.metadata, d.metadata),
    pitch: bool(o.pitch, d.pitch),
    trimMs: int(o.trimMs, d.trimMs, -2000, 2000),
    mix: bool(o.mix, d.mix),
    mixChannels: int(o.mixChannels, d.mixChannels, 0, 0xffff),
    waveAheadMs: int(o.waveAheadMs, d.waveAheadMs, 0, 1000),
    fillerFallback: bool(o.fillerFallback, d.fillerFallback),
    deckA: int(o.deckA, d.deckA, 0, DECK_SLOTS),
    deckB: int(o.deckB, d.deckB, 0, DECK_SLOTS),
    names: Array.from({ length: DECK_SLOTS }, (_, i) => (Array.isArray(o.names) && typeof o.names[i] === 'string' ? (o.names[i] as string).trim().slice(0, 24) : '')),
    arms: Array.from({ length: DECK_SLOTS }, (_, i) => armOf(Array.isArray(o.arms) ? o.arms[i] : undefined)),
    armAuto: bool(o.armAuto, d.armAuto),
  };
}
