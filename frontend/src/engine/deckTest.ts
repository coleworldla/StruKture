/**
 * TEST DECKS [0.59.6]: a set-list song loaded in DECK VIEWER onto an empty player slot (1-6) and played there as that
 * player — PLAY, PAUSE, CUE, a click to seek, ON AIR, MASTER, EJECT. DECK SYNC takes it into its snapshot beside the real
 * players and MIX's decks (deckSync.applySnapshot), so FOLLOW, the designators, DECK VIEWER, the deck's show clock, the
 * DECK· routes and TIMECODE OUT treat it as they would a CDJ: the whole chain to LightAct (or any app following
 * StruKture) can be rehearsed with no player on the network. A real player on that number takes the slot back. Nothing
 * is saved with the project.
 *
 * A leaf: it reads the set list and nothing else of the engine (deckSync imports it, never the other way round).
 */
import { create } from 'zustand';
import { useApp } from '@/store/app';
import { log } from '@/log/log';
import type { DjDeck } from './deckMatch';

export interface TestDeck {
  player: number;
  songId: string;
  playing: boolean;
  /** the playhead (s) at `at` */
  base: number;
  /** performance.now() when `base` was the playhead */
  at: number;
  onAir: boolean;
  master: boolean;
}

export const useTestDecks = create<{ decks: Record<number, TestDeck>; rev: number }>(() => ({ decks: {}, rev: 0 }));

/** DECK SYNC hears of every change to read the decks at once (deckSync.ts sets it) */
let changed: (() => void) | null = null;
export function onTestDecksChange(fn: (() => void) | null): void { changed = fn; }

function put(decks: Record<number, TestDeck>): void {
  useTestDecks.setState((s) => ({ decks, rev: s.rev + 1 }));
  changed?.();
}

const songOf = (id: string) => useApp.getState().songs.find((s) => s.id === id && !s.filler);
const label = (player: number) => `TEST DECK ${player}`;

/** Any test deck loaded. */
export function hasTestDecks(): boolean { return Object.keys(useTestDecks.getState().decks).length > 0; }

/** A test deck's playhead at `nowMs`, inside its song. */
export function testPosition(t: TestDeck, nowMs = performance.now()): number {
  const dur = songOf(t.songId)?.dur ?? Infinity;
  const p = t.playing ? t.base + Math.max(0, nowMs - t.at) / 1000 : t.base;
  return Math.max(0, Math.min(dur, p));
}

/**
 * Load a set-list song onto slot `player`: paused at its start, ON AIR, and MASTER when no other test deck is. `taken`: a
 * real player has that number (the slot is its own). Returns why not, or null.
 */
export function loadTestDeck(player: number, songId: string, taken = false): string | null {
  if (!(player >= 1 && player <= 6)) return 'a test deck goes on player 1-6';
  if (taken) return `player ${player} is on the network — that slot is the player's`;
  const song = songOf(songId);
  if (!song) return 'that song is not in the set list (or is a filler, which has no audio)';
  if (!(song.dur && song.dur > 0)) return `${song.name} has no length yet — open it once`;
  const decks = { ...useTestDecks.getState().decks };
  const master = !Object.values(decks).some((d) => d.master && d.player !== player);
  decks[player] = { player, songId, playing: false, base: 0, at: performance.now(), onAir: true, master };
  put(decks);
  log('info', 'deck sync', `${label(player)}: “${song.name}” loaded — PLAY it, and DECK SYNC reads it as player ${player}`);
  return null;
}

function patch(player: number, fn: (t: TestDeck, now: number) => Partial<TestDeck>): boolean {
  const cur = useTestDecks.getState().decks[player];
  if (!cur) return false;
  const now = performance.now();
  put({ ...useTestDecks.getState().decks, [player]: { ...cur, ...fn(cur, now) } });
  return true;
}

/** PLAY / PAUSE: the playhead carries on from where it is (PLAY at the song's end starts it again). */
export function playTestDeck(player: number, playing: boolean): boolean {
  return patch(player, (t, now) => {
    const pos = testPosition(t, now);
    const dur = songOf(t.songId)?.dur ?? Infinity;
    return { playing, base: playing && pos >= dur - 0.05 ? 0 : pos, at: now };
  });
}
/** CUE: back to the song's start, paused. */
export function cueTestDeck(player: number): boolean { return patch(player, (_t, now) => ({ playing: false, base: 0, at: now })); }
/** A needle drop: the playhead to `sec`, playing or paused as it was. */
export function seekTestDeck(player: number, sec: number): boolean { return patch(player, (_t, now) => ({ base: Math.max(0, sec), at: now })); }
export function setTestOnAir(player: number, onAir: boolean): boolean { return patch(player, () => ({ onAir })); }
/** MASTER: this test deck, and no other. */
export function setTestMaster(player: number): boolean {
  const all = useTestDecks.getState().decks;
  if (!all[player]) return false;
  const decks: Record<number, TestDeck> = {};
  for (const [k, t] of Object.entries(all)) decks[Number(k)] = { ...t, master: Number(k) === player };
  put(decks);
  return true;
}
export function ejectTestDeck(player: number): boolean {
  const all = { ...useTestDecks.getState().decks };
  const t = all[player];
  if (!t) return false;
  delete all[player];
  put(all);
  log('info', 'deck sync', `${label(player)}: “${songOf(t.songId)?.name ?? 'its song'}” ejected`);
  return true;
}
/** Every test deck off. Returns how many there were. */
export function clearTestDecks(): number {
  const n = Object.keys(useTestDecks.getState().decks).length;
  if (n) put({});
  return n;
}

/**
 * A real player joined on a test deck's number [0.59.8]: that test deck is ejected — the slot is the player's from now on,
 * and the test deck does not come back when the player leaves (the slot keeps the player's last track instead). Said in
 * the LOG. Returns the players whose test deck went.
 */
export function yieldTestDecks(live: ReadonlySet<number>): number[] {
  const all = useTestDecks.getState().decks;
  const gone = Object.values(all).filter((t) => live.has(t.player));
  if (!gone.length) return [];
  const next = { ...all };
  for (const t of gone) delete next[t.player];
  put(next);
  for (const t of gone) log('info', 'deck sync', `player ${t.player} joined the network — ${label(t.player)} (“${songOf(t.songId)?.name ?? 'its song'}”) ejected: the slot is the player's`);
  return gone.map((t) => t.player);
}

/** The test decks as DECK SYNC decks at `nowMs` — but not on a slot a real player holds (`live`), nor one whose song is gone. */
export function testDecks(nowMs: number, live: ReadonlySet<number>): DjDeck[] {
  const out: DjDeck[] = [];
  for (const t of Object.values(useTestDecks.getState().decks)) {
    if (live.has(t.player)) continue;
    const song = songOf(t.songId);
    if (!song) continue;
    const dur = song.dur ?? 0;
    const pos = testPosition(t, nowMs);
    // at the song's end it stops, as a player does
    const playing = t.playing && pos < dur;
    const bpm = song.bpm ?? 0;
    out.push({
      player: t.player, name: label(t.player), ip: '',
      playing, playState: playing ? 3 : 5,
      onAir: t.onAir, onAirFromMixer: false, master: t.master, synced: false,
      pitchPercent: 0, trackBpm: bpm, effectiveBpm: bpm, beat: 0, beatInBar: 0,
      positionSec: pos, positionKnown: true, seenAgeMs: 0, precise: true, gridTimed: false,
      trackLengthSec: dur, playingForMs: null, onAirForMs: null, statusAgeMs: 0,
      track: {
        state: 'ok', error: '', sourcePlayer: 0, slot: 0, trackType: 0, rekordboxId: 0,
        title: song.name, artist: '', album: '', key: '', genre: '', durationSec: dur, bpm, beats: 0, firstBeatSec: null, trackKey: '', waveform: '',
      },
      test: { songId: t.songId },
    });
  }
  return out.sort((a, b) => a.player - b.player);
}
