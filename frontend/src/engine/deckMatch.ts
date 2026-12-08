/**
 * DECK SYNC matching — pure. Which set-list song is the deck playing, and which deck drives
 * the show. Inputs are the native Pro DJ Link snapshot (engine/djLink.ts) and the set list.
 */
import type { RbTempo, RbTrack } from './rekordboxXml';

/** What a set-list song knows about its rekordbox track (Song.dj). */
export interface DjLink {
  title: string;
  artist?: string;
  durationSec?: number;
  bpm?: number;
  /** rekordbox collection TrackID (from the XML) */
  rbId?: string;
  /** how the link was made */
  via: 'xml' | 'deck' | 'name';
  /** decks this song was seen on: `<slot>:<rekordbox id>:<duration>` — the same USB export always reads the same */
  deckKeys?: string[];
  /** rekordbox cues from the collection (seconds): Num -1 a memory cue, 0-7 hot cue A-H; Type 4 a loop, with its End;
   *  the colour rekordbox shows it in, '#rrggbb' [0.40.0] */
  cues?: { name: string; start: number; num: number; type: number; end?: number; color?: string }[];
  /** rekordbox's beat grid from the collection (TEMPO markers) — USE REKORDBOX GRID turns it into the song's tempo map */
  grid?: RbTempo[];
}

export interface DjTrack {
  state: 'none' | 'fetching' | 'ok' | 'failed' | 'unavailable';
  error: string;
  sourcePlayer: number;
  slot: number;
  trackType: number;
  rekordboxId: number;
  title: string;
  artist: string;
  album: string;
  key: string;
  genre: string;
  durationSec: number;
  bpm: number;
  beats: number;
  firstBeatSec: number | null;
  /** the track's identity on the network (source · player · slot · type · id) */
  trackKey?: string;
  /** the waveform the player sent: '3band' · 'color' · 'mono' · '' */
  waveform?: string;
  /** how many of rekordbox's phrases the player sent, whether it has album art, and the audio file on its media [0.37.0] */
  phrases?: number;
  hasArt?: boolean;
  filePath?: string;
  /** rekordbox's hot cues and memory points the player sent [0.40.0]: how many; -1 = no cue list was read (TRACK DETAILS off,
   *  a file rekordbox has not analysed, a player that shares none, a read that failed or got no answer in time — never "no
   *  cues"); absent from an older host */
  cues?: number;
  /** 'ext' the player's cue list (names, colours, A–H) · 'std' its older one (A–C and memory points, no names) · 'anlz' the
   *  track's analysis file · '' none */
  cueSource?: '' | 'ext' | 'std' | 'anlz';
  /** '' not asked (or a re-read that was dropped, when a list is still held) · 'pending' the player is still sending them · 'done' */
  cueState?: '' | 'pending' | 'done';
  /** the cue lists this read did not ask (the player is no longer asked for them), and the ones that did not answer in time */
  cueSkipped?: CueTier[];
  cueUnanswered?: CueTier[];
  /** the cue lists the player answered with another reply type — "none" for this track (a file rekordbox has not analysed, or
   *  a player that does not share that list); the next track is asked for them again [0.40.0] */
  cueRefused?: CueTier[];
  /** why the read failed ('' = it did not) */
  cueError?: string;
}

/** a player's cue lists: 'ext' its full one · 'std' its older one · 'anlz' the cue tags of the track's analysis file */
export type CueTier = 'ext' | 'std' | 'anlz';
/** a cue list DECK SYNC no longer asks a player for [0.40.0]: nothing came back on several tracks in a row (silent) — asked
 *  again after a media change, and for a track loaded again. A list answered with another reply type is never skipped: that
 *  answer can be about the track (a file rekordbox has not analysed), not the player */
export interface CueSkip { tier: CueTier; why: 'silent' }

/**
 * A jump the native side saw between two of a CDJ-3000's position packets [0.42.0] (ProDjLinkService's Deck::Jump): a hot
 * cue, a loop wrap, a beat jump, CUE, a needle search — never a stop, a start or reverse play. `seq` counts them (0 = none
 * yet); the deck would have been at `fromSec` (run on only while its packets moved on) and the packet put it at `toSec`
 * (track seconds); that packet was `ageMs` old when the snapshot was taken (the same as `positionAgeMs`: no packet came
 * after it yet). The deck jumped at most one packet (30 ms) before it.
 */
export interface DjJump { seq: number; fromSec: number; toSec: number; ageMs: number | null }

export interface DjDeck {
  player: number;
  name: string;
  ip: string;
  playing: boolean;
  playState: number;
  onAir: boolean;
  onAirFromMixer: boolean;
  master: boolean;
  synced: boolean;
  pitchPercent: number;
  trackBpm: number;
  effectiveBpm: number;
  beat: number;
  beatInBar: number;
  /** the playhead (s into the track) when the snapshot was taken */
  positionSec: number;
  /** false: the player gives no playhead for this track (no position packets, no beat counter) — never seek on it */
  positionKnown?: boolean;
  /** ms since the last packet of any kind from this player: past a second the playhead is only extrapolated */
  seenAgeMs?: number | null;
  /** CDJ-3000 absolute position (ms-exact) */
  precise: boolean;
  /** a CDJ-3000's last jump between two of its position packets [0.42.0] (null or absent: a player without them) */
  jump?: DjJump | null;
  /** ms since the player's last position packet when the snapshot was taken (null or absent: it sends none) [0.42.0] */
  positionAgeMs?: number | null;
  /**
   * a CDJ-3000's position packets move on (ProDjLinkService's Deck::motion) [0.42.0]: each by at least three quarters of
   * the run at its pitch — false while they stand (a pause, a CUE: within one packet) or go back; a jump's packet keeps
   * what the one before said (null or absent: a player without them). BEAT GATES' deck clock reads it (deckClockPlays);
   * DECK· reads the status
   */
  moving?: boolean | null;
  /** ms since the packet that made `moving` what it is, when the snapshot was taken [0.42.0] */
  motionAgeMs?: number | null;
  /** ms since the status last changed between PLAYING and PAUSED, when the snapshot was taken (null: not since it was first heard; absent: an older host) [0.42.0] */
  playChangeAgeMs?: number | null;
  /** a deck DECK SYNC › MIX heard in the mix (no player behind it): the set-list song and how sure */
  mix?: { songId: string; score: number; margin: number; lead: boolean; /** its speed moved with the Ableton Link session tempo */ link?: boolean };
  /** a TEST DECK [0.59.6]: a set-list song loaded in DECK VIEWER onto an empty player slot, played as that player — no player behind it */
  test?: { songId: string };
  /**
   * DECK FADERS [0.59.11]: this player's channel fader on the mixer, 0-1, as the mixer sends it over the DJ network —
   * absent while the host reads no fader levels (DECK VIEWER's bar then shows ON AIR)
   */
  fader?: number | null;
  /** between beats from rekordbox's beat grid */
  gridTimed: boolean;
  trackLengthSec: number;
  playingForMs: number | null;
  onAirForMs: number | null;
  statusAgeMs: number | null;
  track: DjTrack;
}

/** a set-list entry as matching reads it — a FILLER [0.58.0] is never a deck's track (it has no audio): `filler` set, skipped */
export interface SongLike { id?: string; name: string; dur: number | null; missing?: boolean; source?: string; dj?: DjLink; filler?: unknown }

/** the decks DECK SYNC › MIX makes from what it hears: the song that leads the mix, and the other one of a blend */
export const MIX_PLAYER = 21;
export const MIX_NEXT_PLAYER = 22;
export const isMixPlayer = (player: number): boolean => player === MIX_PLAYER || player === MIX_NEXT_PLAYER;
/** what a deck is called on screen: its player number, or MIX / MIX 2 */
export const deckLabel = (player: number): string => (player === MIX_PLAYER ? 'MIX' : player === MIX_NEXT_PLAYER ? 'MIX 2' : String(player));

export type { DeckFollowMode } from '@/settings/deckSyncConfig';
import type { DeckFollowMode } from '@/settings/deckSyncConfig';

const SLOT_NAMES: Record<number, string> = { 1: 'CD', 2: 'SD', 3: 'USB', 4: 'rekordbox', 5: 'streaming', 6: 'streaming', 7: 'USB 2', 9: 'Beatport' };
export const slotName = (slot: number): string => SLOT_NAMES[slot] ?? (slot ? `slot ${slot}` : '');

/** a deck's stable track identity on its media: the same USB export always reports the same */
export function deckKey(deck: Pick<DjDeck, 'track' | 'trackLengthSec'>): string | null {
  const t = deck.track;
  if (!t.rekordboxId || !t.slot) return null;
  const dur = t.durationSec || Math.floor(deck.trackLengthSec || 0);
  return `${t.slot}:${t.rekordboxId}:${dur}`;
}

/** lower case, no accents, no file extension, no leading track number, no "(Original Mix)", words only */
export function normTitle(s: string): string {
  return s
    .normalize('NFKD').replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\.(wav|aiff?|mp3|flac|m4a|aac|ogg|alac)$/i, '')
    .replace(/^\s*\d{1,3}\s*[-._)]\s+/, '')
    .replace(/[([](original|extended|radio|club)( mix| edit| version)?[)\]]/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function bigrams(s: string): Map<string, number> {
  const out = new Map<string, number>();
  const t = s.replace(/ /g, '');
  for (let i = 0; i < t.length - 1; i++) {
    const g = t.slice(i, i + 2);
    out.set(g, (out.get(g) ?? 0) + 1);
  }
  return out;
}

/** Dice coefficient on letter pairs, 0-1 */
export function similarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const x = bigrams(a), y = bigrams(b);
  let shared = 0, total = 0;
  for (const [, n] of x) total += n;
  for (const [, n] of y) total += n;
  for (const [g, n] of x) shared += Math.min(n, y.get(g) ?? 0);
  return total ? (2 * shared) / total : 0;
}

const durOk = (a: number | null | undefined, b: number | null | undefined, tol: number): boolean | null =>
  a && b ? Math.abs(a - b) <= tol : null;

/** how: … 'armed' [0.59.10] — the song an ARM gave a track StruKture could not tell for sure */
export interface DeckMatch { i: number; score: number; how: 'linked' | 'title' | 'name' | 'length' | 'heard' | 'test' | 'armed' }

/**
 * The set-list song a deck's track is. Order of trust: a deck key this song was linked to · the
 * linked rekordbox title (+ artist) · the song's own name · the length alone (only when the
 * player could not tell the title, and only if exactly one song has that length). Ambiguous = null.
 */
export function matchDeckTrack(deck: Pick<DjDeck, 'track' | 'trackLengthSec'> & { mix?: DjDeck['mix']; test?: DjDeck['test'] }, songs: SongLike[], threshold = 0.82): DeckMatch | null {
  // a TEST DECK plays the set-list song it was loaded with [0.59.6]
  if (deck.test) {
    const i = songs.findIndex((s) => s.id === deck.test!.songId && !s.filler);
    return i >= 0 ? { i, score: 1, how: 'test' } : null;
  }
  // a deck heard in the mix already is a set-list song
  if (deck.mix) {
    const i = songs.findIndex((s) => s.id === deck.mix!.songId && !s.filler);
    return i >= 0 ? { i, score: deck.mix.score, how: 'heard' } : null;
  }
  const t = deck.track;
  const key = deckKey(deck);
  const dur = t.durationSec || deck.trackLengthSec || 0;
  const title = normTitle(t.title || '');
  const artist = normTitle(t.artist || '');
  const both = artist ? `${artist} ${title}` : title;
  const scored: DeckMatch[] = [];
  songs.forEach((s, i) => {
    if (s.missing || s.filler) return;
    if (key && s.dj?.deckKeys?.includes(key)) { scored.push({ i, score: 1, how: 'linked' }); return; }
    if (title && s.dj?.title) {
      const lt = normTitle(s.dj.title), la = normTitle(s.dj.artist || '');
      const sameTitle = lt === title || similarity(lt, title) >= 0.92;
      const sameArtist = !la || !artist || la === artist || similarity(la, artist) >= 0.85;
      const len = durOk(s.dj.durationSec || s.dur, dur, 2);
      if (sameTitle && sameArtist && len !== false) { scored.push({ i, score: len ? 0.97 : 0.93, how: 'title' }); return; }
    }
    if (title) {
      const name = normTitle(s.name);
      const sim = Math.max(similarity(name, title), similarity(name, both), name.includes(title) && title.length >= 6 ? 0.9 : 0);
      const len = durOk(s.dur, dur, 3);
      if (sim >= threshold && len !== false) scored.push({ i, score: sim * (len ? 0.95 : 0.88), how: 'name' });
    }
  });
  if (!scored.length && (!title || t.state !== 'ok') && dur > 0) {
    const byLength = songs.map((s, i) => ({ s, i })).filter(({ s }) => !s.missing && !s.filler && durOk(s.dur, dur, 1));
    if (byLength.length === 1) return { i: byLength[0].i, score: 0.6, how: 'length' };
  }
  if (!scored.length) return null;
  scored.sort((a, b) => b.score - a.score);
  // two songs about as likely: do not guess
  if (scored.length > 1 && scored[0].score - scored[1].score < 0.03 && scored[0].how !== 'linked') return null;
  return scored[0];
}

// ---- ARM [0.59.10]

export type { DeckArm } from '@/settings/deckSyncConfig';
import type { DeckArm } from '@/settings/deckSyncConfig';

/**
 * A deck's load: what changes when the player loads another track (its network identity: source player, slot, type,
 * rekordbox id), a TEST DECK's song; null while it holds none. Never the title or the length — they arrive after the load.
 */
export function deckLoadId(deck: Pick<DjDeck, 'track' | 'test'>): string | null {
  if (deck.test) return `test:${deck.test.songId}`;
  const t = deck.track;
  if (t.trackKey) return t.trackKey;
  return t.rekordboxId ? `${t.sourcePlayer}:${t.slot}:${t.trackType}:${t.rekordboxId}` : null;
}

export interface ArmEvent { kind: 'took' | 'spent'; songId: string }

/**
 * One read of a deck by its arm: the armed track leaving the deck (another load, an eject) spends `now`; a load other
 * than the one the deck held when it was armed takes `next` (an eject in between makes the same track loaded again a
 * new load). The same object back when nothing changed.
 */
export function stepArm(arm: DeckArm, load: string | null): { arm: DeckArm; events: ArmEvent[] } {
  let { next, now } = arm;
  const events: ArmEvent[] = [];
  if (now && load !== now.load) { events.push({ kind: 'spent', songId: now.songId }); now = undefined; }
  if (next) {
    if (load === null) { if (next.from !== null) next = { ...next, from: null }; }
    else if (load !== next.from) { events.push({ kind: 'took', songId: next.songId }); now = { songId: next.songId, load }; next = undefined; }
  }
  if (next === arm.next && now === arm.now) return { arm, events };
  return { arm: { ...(next && { next }), ...(now && { now }) }, events };
}

/** matches an ARM gives way to: a track linked to its song, its rekordbox title, a test deck's own song, what MIX hears */
const SURE: readonly DeckMatch['how'][] = ['linked', 'title', 'test', 'heard'];

/** 'agrees': the track is the armed song · 'decides': it could not be told for sure, the arm's song plays · 'overruled': it is clearly another song, which plays */
export type ArmVerdict = 'agrees' | 'decides' | 'overruled';

/** The song a deck plays with its arm's song `armed` (a set-list index): the armed one unless the track is clearly another. */
export function armedMatch(found: DeckMatch | null, armed: number): { match: DeckMatch | null; verdict: ArmVerdict } {
  if (found && found.i === armed) return { match: found, verdict: 'agrees' };
  if (found && SURE.includes(found.how)) return { match: found, verdict: 'overruled' };
  return { match: { i: armed, score: 0.9, how: 'armed' }, verdict: 'decides' };
}

/**
 * Where an ARM goes on a deck: onto the track it holds when StruKture cannot tell what that track is (DECK VIEWER shows
 * "not in the set list" — a track loaded before anyone armed it) unless an arm already took that track, else onto the
 * next track the deck loads. `playingToo` false: never onto a track that plays (ARM FROM SET LIST).
 */
export function armTarget(deck: Pick<DjDeck, 'track' | 'test' | 'playing'> | null, found: DeckMatch | null, arm: DeckArm, playingToo = true): 'this' | 'next' {
  const load = deck ? deckLoadId(deck) : null;
  if (!deck || !load || found || arm.now?.load === load) return 'next';
  return !playingToo && deck.playing ? 'next' : 'this';
}

/**
 * The deck that drives the show.
 * - player: that player, whatever it does.
 * - master: the tempo master (the DJ hands it over to the deck that takes the mix).
 * - onair: stays on the deck it follows while that deck plays on air; when it stops or goes off air,
 *   the deck that came on air most recently and plays. Without on-air information (no mixer on the
 *   network) it falls back to the tempo master, then to the only playing deck.
 * - mix: the song DECK SYNC › MIX hears leading the mix. ON AIR and MASTER fall back to it while no
 *   player on the network has a track loaded (Serato, Traktor: nothing speaks Pro DJ Link).
 */
export function pickDeck(decks: DjDeck[], mode: DeckFollowMode, player: number, current: number): DjDeck | null {
  const heard = decks.find((d) => d.mix?.lead) ?? null;
  if (mode === 'mix') return heard;
  // a designator A / B [0.59.6]: `player` is the deck it holds now (resolveDesignators), 0 = none
  if (mode === 'player' || mode === 'a' || mode === 'b') return player > 0 ? decks.find((d) => d.player === player && !d.mix) ?? null : null;
  const loaded = decks.filter((d) => !d.mix && (d.track.rekordboxId || d.trackLengthSec));
  // no player on the network has a track: the song heard in the mix (DECK SYNC › MIX) drives
  if (!loaded.length) return heard;
  const master = () => loaded.find((d) => d.master) ?? null;
  if (mode === 'master') return master() ?? (loaded.filter((d) => d.playing).length === 1 ? loaded.find((d) => d.playing)! : null);
  const onAirKnown = loaded.some((d) => d.onAirFromMixer || d.onAir);
  if (!onAirKnown) return master() ?? (loaded.filter((d) => d.playing).length === 1 ? loaded.find((d) => d.playing)! : null);
  const held = loaded.find((d) => d.player === current);
  if (held && held.onAir && held.playing) return held;
  const live = loaded.filter((d) => d.onAir && d.playing).sort((a, b) => (a.onAirForMs ?? 0) - (b.onAirForMs ?? 0));
  if (live.length) return live[0];
  // nothing on air plays: stay on the deck we had (paused there), else the on-air one
  return held ?? loaded.find((d) => d.onAir) ?? null;
}

/**
 * The decks the designators A and B hold [0.59.6]. A pinned designator (1-6) holds that player whatever the decks do. An
 * AUTO one (0) takes the first player that connects — by number, a TEST DECK counts, a deck MIX hears does not — that the
 * other designator does not hold, and then HOLDS it (`held`), connected or not: a player that drops off for a moment
 * never moves FOLLOW to another deck. Pressing AUTO again lets go (deckSync.setDesignator) and takes the first one again.
 */
export function resolveDesignators(decks: readonly Pick<DjDeck, 'player' | 'mix'>[], set: { a: number; b: number }, held: { a: number; b: number }): { a: number; b: number } {
  const connected = [...new Set(decks.filter((d) => !d.mix && !isMixPlayer(d.player) && d.player >= 1 && d.player <= 6).map((d) => d.player))].sort((x, y) => x - y);
  // the pinned ones first: an AUTO designator never takes the deck the other one holds
  let a = set.a, b = set.b;
  if (!a) a = held.a > 0 && held.a !== b ? held.a : connected.find((p) => p !== b) ?? 0;
  if (!b) b = held.b > 0 && held.b !== a ? held.b : connected.find((p) => p !== a) ?? 0;
  return { a, b };
}

/** A stored link from a project or library file, cleaned: undefined when it is not one. */
export function djLinkOf(v: unknown): DjLink | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o.title !== 'string') return undefined;
  const numOr = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
  const via = o.via === 'xml' || o.via === 'deck' || o.via === 'name' ? o.via : 'deck';
  const link: DjLink = { title: o.title, via };
  if (typeof o.artist === 'string' && o.artist) link.artist = o.artist;
  if (numOr(o.durationSec)) link.durationSec = numOr(o.durationSec);
  if (numOr(o.bpm)) link.bpm = numOr(o.bpm);
  if (typeof o.rbId === 'string' && o.rbId) link.rbId = o.rbId;
  if (Array.isArray(o.deckKeys)) link.deckKeys = o.deckKeys.filter((k): k is string => typeof k === 'string').slice(-8);
  if (Array.isArray(o.cues)) {
    link.cues = o.cues.flatMap((c) => {
      if (!c || typeof c !== 'object') return [];
      const r = c as Record<string, unknown>;
      const start = numOr(r.start);
      if (start === undefined) return [];
      const end = numOr(r.end);
      // a loop's end and the colour rekordbox shows the cue in (ADOPT CUES) [0.40.0]; anything else is not kept
      return [{
        name: typeof r.name === 'string' ? r.name : '', start, num: numOr(r.num) ?? -1, type: numOr(r.type) ?? 0,
        ...(end !== undefined && end > start && { end }),
        ...(typeof r.color === 'string' && /^#[0-9a-f]{6}$/i.test(r.color) && { color: r.color.toLowerCase() }),
      }];
    }).slice(0, 64);
  }
  if (Array.isArray(o.grid)) {
    link.grid = o.grid.flatMap((g) => {
      const r = g as Record<string, unknown>;
      return numOr(r.bpm) && numOr(r.inizio) !== undefined ? [{ inizio: numOr(r.inizio)!, bpm: numOr(r.bpm)!, metro: typeof r.metro === 'string' ? r.metro : '4/4', battito: numOr(r.battito) ?? 1 }] : [];
    }).slice(0, 512);
  }
  return link;
}

/** Link a song to a rekordbox collection track (from the XML). */
export function linkFromRekordbox(t: RbTrack, prev?: DjLink): DjLink {
  return {
    title: t.name,
    artist: t.artist || undefined,
    durationSec: t.totalTime || undefined,
    bpm: t.bpm || undefined,
    rbId: t.id || undefined,
    via: 'xml',
    deckKeys: prev?.deckKeys,
    cues: t.marks.slice(0, 64).map((m) => ({ name: m.name, start: m.start, num: m.num, type: m.type,
      ...(m.end != null && m.end > m.start && { end: m.end }), ...(m.color && { color: m.color }) })),
    grid: t.tempos.length ? t.tempos.slice(0, 512).map((g) => ({ ...g })) : undefined,
  };
}

/** Link a song to what a deck is playing now (LINK on a deck row). */
export function linkFromDeck(deck: Pick<DjDeck, 'track' | 'trackLengthSec'>, prev?: DjLink): DjLink {
  const key = deckKey(deck);
  const keys = [...(prev?.deckKeys ?? [])];
  if (key && !keys.includes(key)) keys.push(key);
  return {
    ...(prev ?? {}),
    title: deck.track.title || prev?.title || '',
    artist: deck.track.artist || prev?.artist || undefined,
    durationSec: deck.track.durationSec || Math.floor(deck.trackLengthSec) || prev?.durationSec || undefined,
    bpm: deck.track.bpm || prev?.bpm || undefined,
    via: prev?.via === 'xml' ? 'xml' : 'deck',
    deckKeys: keys.slice(-8),
  };
}

const normPath = (p: string): string => p.replace(/\\/g, '/').replace(/\/+/g, '/').toLowerCase();
const baseName = (p: string): string => normPath(p).replace(/^.*\//, '');

export interface CollectionMatch { i: number; track: RbTrack; how: 'path' | 'file' | 'title' }

/**
 * Each set-list song's track in a rekordbox collection: the same file path · the same file name
 * (and length) · the same title. A song with no match is left out.
 */
export function matchCollection(songs: SongLike[], tracks: RbTrack[]): CollectionMatch[] {
  const byPath = new Map<string, RbTrack>();
  const byFile = new Map<string, RbTrack[]>();
  for (const t of tracks) {
    if (!t.path) continue;
    byPath.set(normPath(t.path), t);
    const f = baseName(t.path);
    byFile.set(f, [...(byFile.get(f) ?? []), t]);
  }
  const out: CollectionMatch[] = [];
  songs.forEach((s, i) => {
    if (s.filler) return;   // a FILLER [0.58.0] is no track of anyone's collection
    const src = s.source ?? '';
    if (src && byPath.has(normPath(src))) { out.push({ i, track: byPath.get(normPath(src))!, how: 'path' }); return; }
    if (src) {
      const same = (byFile.get(baseName(src)) ?? []).filter((t) => durOk(t.totalTime, s.dur, 2) !== false);
      if (same.length === 1) { out.push({ i, track: same[0], how: 'file' }); return; }
    }
    const name = normTitle(s.name);
    let best: RbTrack | null = null, bestScore = 0, second = 0;
    for (const t of tracks) {
      if (durOk(t.totalTime, s.dur, 3) === false) continue;
      const score = Math.max(similarity(name, normTitle(t.name)), similarity(name, normTitle(`${t.artist} ${t.name}`)));
      if (score > bestScore) { second = bestScore; bestScore = score; best = t; } else if (score > second) second = score;
    }
    if (best && bestScore >= 0.88 && bestScore - second >= 0.03) out.push({ i, track: best, how: 'title' });
  });
  return out;
}
