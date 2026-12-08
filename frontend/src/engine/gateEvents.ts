/**
 * BEAT GATES [0.42.0] — the events that open a GATE of their own: each AN·KICK, each sung word (LYRIC·WORD), each hit of
 * a deck's waveform (DECK·HIT) and each SIGNAL NOTE of a NOTE· lane, as sorted start times with the level an opening
 * carries (the kick's intensity, the hit's weight, the note's velocity read live). The edge engine counts them by rank
 * (eventIndexAt), so a list carries a `key` that changes whenever its events do — the engine then takes the playhead's
 * rank as already fired, and an edit never fires a spurious edge.
 *
 * Notes are pushed, spliced and dragged in place and their velocity is set in place (a MIDI-learned ride): a lane's list
 * is rebuilt when laneSig — its notes' ids, starts and lengths — changes, never on a velocity edit or a global notes rev.
 */
import { makeBeatToSeconds } from './tempoMap';
import { waveHits } from './deckWave';
import type { Analysis } from './analysis';
import type { DeckVisual } from './deckVisual';
import type { SigNote } from './state';

export interface EventList {
  readonly key: string;
  /** start times (song or track seconds), sorted */
  readonly at: Float64Array;
  /** end times (a note's own end, for AS DRAWN); null for hits */
  readonly end: Float64Array | null;
  /** the level the i-th event's opening carries (0–1) */
  level(i: number): number;
}

let serial = 0;
const nextKey = (what: string) => `${what}#${++serial}`;

/** sorted copy of a list by its start (ties keep their order) */
function sortedBy<T>(list: readonly T[], start: (x: T) => number): T[] {
  return list.map((x, i) => ({ x, i, s: start(x) })).filter((e) => Number.isFinite(e.s)).sort((a, b) => a.s - b.s || a.i - b.i).map((e) => e.x);
}

/** A.events.KICK sorted by time; level = the kick's intensity. Cached by the array's identity. */
const kickCache = new WeakMap<readonly unknown[], EventList>();
export function kickEvents(A: Analysis): EventList {
  const kicks = A.events?.KICK ?? [];
  let list = kickCache.get(kicks);
  if (!list) {
    const sorted = sortedBy(kicks, (k) => k.t);
    list = { key: nextKey('kick'), at: Float64Array.from(sorted, (k) => k.t), end: null, level: (i) => clamp01(sorted[i]?.intensity ?? 1) };
    kickCache.set(kicks, list);
  }
  return list;
}

/** The song's sung words (allWords(songLyrics())) by start; level 1. Cached by the array's identity and length. */
const wordCache = new WeakMap<readonly unknown[], { n: number; list: EventList }>();
export function wordEvents(words: readonly { s: number }[]): EventList {
  const hit = wordCache.get(words);
  if (hit && hit.n === words.length) return hit.list;
  const sorted = sortedBy(words, (w) => w.s);
  const list: EventList = { key: nextKey('words'), at: Float64Array.from(sorted, (w) => w.s), end: null, level: () => 1 };
  wordCache.set(words, { n: words.length, list });
  return list;
}

/** A deck's hits (waveHits, deckWave.ts); level = the hit's weight. Cached per visual. */
const hitCache = new WeakMap<DeckVisual, EventList>();
export function deckHitEvents(v: DeckVisual): EventList {
  let list = hitCache.get(v);
  if (!list) {
    const hits = sortedBy(waveHits(v), (h) => h.t);
    list = { key: nextKey('hits'), at: Float64Array.from(hits, (h) => h.t), end: null, level: (i) => clamp01(hits[i]?.w ?? 1) };
    hitCache.set(v, list);
  }
  return list;
}

/**
 * Times as events, level 1 [0.45.0]: a deck's ESSENTIA beats or onsets, or the player's beat grid (the player's ONSET is the
 * waveform's hits: deckHitEvents, their weight).
 * Cached by the array's identity — a list read again (another song on the deck, an analysis that arrives) is a new key.
 */
const timesCache = new WeakMap<readonly number[], EventList>();
export function timeEvents(times: readonly number[], what: string): EventList {
  let list = timesCache.get(times);
  if (!list) {
    const at = Float64Array.from(times.filter((t) => Number.isFinite(t))).sort();
    list = { key: nextKey(what), at, end: null, level: () => 1 };
    timesCache.set(times, list);
  }
  return list;
}

/**
 * 32-bit FNV-1a over (id, round(start·1e6), round(dur·1e6)) of the lane's notes in array order — what the engine checks
 * every frame: a push, a splice, a drag and a length edit change it; a velocity edit does not.
 */
export function laneSig(notes: readonly SigNote[], lane: number): number {
  let h = 0x811c9dc5;
  const byte = (b: number) => { h ^= b & 0xff; h = Math.imul(h, 0x01000193); };
  const int = (x: number) => { byte(x); byte(x >>> 8); byte(x >>> 16); byte(x >>> 24); };
  for (const n of notes) {
    if (n.lane !== lane) continue;
    const id = String(n.id);
    for (let i = 0; i < id.length; i++) { const c = id.charCodeAt(i); byte(c); byte(c >>> 8); }
    int(Math.round(n.start * 1e6) | 0);
    int(Math.round(n.dur * 1e6) | 0);
    byte(0x1f);
  }
  return h >>> 0;
}

/** a timing's identity: the tempo map object (a new one each applyTempoMap / undo) or, without one, the beat length */
const timingIds = new WeakMap<object, number>();
function timingKey(A: Analysis): string {
  const map = A.tempoMap?.length ? A.tempoMap : null;
  if (!map) return `b${A.beatDur}`;
  let id = timingIds.get(map);
  if (id === undefined) { id = ++serial; timingIds.set(map, id); }
  return `m${id}`;
}

/**
 * A NOTE· lane's notes sorted by start (ties by id); end = the note's own end in seconds; level reads the note's
 * velocity live (an in-place edit is heard on its next opening). Rebuilt when the lane's laneSig or the song's timing
 * changes — and when the notes array is another one (an undo), with the same key while its sig is the same.
 */
const laneCache = new Map<number, { sig: number; timing: string; notes: readonly SigNote[]; list: EventList }>();
export function laneEvents(A: Analysis, notes: readonly SigNote[], lane: number): EventList {
  const sig = laneSig(notes, lane), timing = timingKey(A);
  const hit = laneCache.get(lane);
  if (hit && hit.sig === sig && hit.timing === timing && hit.notes === notes) return hit.list;
  const own = notes.filter((n) => n.lane === lane && Number.isFinite(n.start) && Number.isFinite(n.dur));
  const sorted = own.map((n, i) => ({ n, i })).sort((a, b) => a.n.start - b.n.start || (a.n.id < b.n.id ? -1 : a.n.id > b.n.id ? 1 : a.i - b.i)).map((e) => e.n);
  const toSec = makeBeatToSeconds(A);
  const key = hit && hit.sig === sig && hit.timing === timing ? hit.list.key : `lane${lane}:${sig}:${timing}#${++serial}`;
  const list: EventList = {
    key, at: Float64Array.from(sorted, (n) => toSec(n.start)), end: Float64Array.from(sorted, (n) => toSec(n.start + Math.max(0, n.dur))),
    level: (i) => clamp01(sorted[i]?.velocity ?? 1),
  };
  laneCache.set(lane, { sig, timing, notes, list });
  return list;
}

/** The 1-based rank of the last event at or before `sec` (a hair after counts); 0 = none yet. */
export function eventIndexAt(list: EventList, sec: number): number {
  const at = list.at, t = sec + 1e-9;
  let lo = 0, hi = at.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (at[mid] <= t) lo = mid + 1; else hi = mid; }
  return lo;
}

/** a list with nothing in it (no lyrics yet, no song) */
export const NO_EVENTS: EventList = Object.freeze({ key: 'none', at: new Float64Array(0), end: null, level: () => 0 });

function clamp01(x: number): number {
  return Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0;
}
