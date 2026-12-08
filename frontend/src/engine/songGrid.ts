/**
 * BEAT GATES [0.42.0] — the beat grids the edge engine counts on: every beat line of the active song (or of a DJ deck's
 * track) with its song-wide beat number and bar number, the way the rulers count them (D3, N1). Pure: built from an
 * Analysis or a DeckVisual and cached, no store, no clock.
 *
 *   With a BPM / BEAT GRID  the lines tempoGridLines draws, numbered by songBeatCounter / songBarCounter — an anchored
 *                           marker never starts the count again, a bar is 4 beats, bar 1 is the first downbeat.
 *   Without one (N1)        the beats the analysis detected (A.beats, the ones PHASE·BEAT follows), beat 1 = its first
 *                           downbeat — never the rulers' grid from 0 s, which sits anywhere in a beat of the music.
 *   A deck                  the player's beats (or the analysis'), beat 1 = its first bar line, its own bars (a non-4 bar
 *                           honoured).
 *
 * A position on a grid (gridPos) is a beat number plus how far it is to the next line, so a LENGTH in beats follows
 * every tempo change.
 */
import { makeBeatToSeconds, makeSecondsToBeat, songBarCounter, songBeatCounter, tempoGridLines } from './tempoMap';
import type { Analysis } from './analysis';
import type { DeckVisual } from './deckVisual';

export interface BeatGrid {
  /** line times (song or track seconds), strictly increasing */
  readonly sec: Float64Array;
  /** song-wide beat number: beat 1 = the first downbeat, a pickup ≤ 0, strictly increasing */
  readonly num: Int32Array;
  /** song-wide bar number of each line: bar 1 = the first downbeat's; pickup 0 */
  readonly bar: Int32Array;
  /** bar number → index of its first line */
  readonly barLine: ReadonlyMap<number, number>;
}

/** a detected downbeat is the beat within this of it (the analysis writes both from one list) */
const MATCH_SEC = 0.001;
/** a time this close past a line is on it (a tempo-map round trip lands a few ulps off) */
const ON_LINE_SEC = 1e-9;

/** The grid from candidate lines: non-finite times dropped, times and numbers strictly increasing — two lines with one
 *  number (the moved line a late marker draws, tempoMap.ts songBeatCounter) are one beat, and the later one is kept. */
function build(sec: ArrayLike<number>, num: ArrayLike<number>, bar: ArrayLike<number>): BeatGrid | null {
  const S: number[] = [], N: number[] = [], B: number[] = [];
  for (let i = 0; i < sec.length; i++) {
    const s = sec[i], n = num[i], b = bar[i];
    if (!Number.isFinite(s) || !Number.isFinite(n) || !Number.isFinite(b)) return null;
    const k = S.length - 1;
    if (k >= 0 && n === N[k]) { if (s > (S[k - 1] ?? -Infinity)) { S[k] = s; B[k] = b; } continue; }
    if (k >= 0 && (s <= S[k] || n < N[k])) continue;
    S.push(s); N.push(n); B.push(b);
  }
  if (S.length < 2) return null;
  const barLine = new Map<number, number>();
  B.forEach((b, i) => { if (!barLine.has(b)) barLine.set(b, i); });
  return Object.freeze({ sec: Float64Array.from(S), num: Int32Array.from(N), bar: Int32Array.from(B), barLine });
}

/** the index of the entry of `times` nearest `t` within MATCH_SEC, else -1 */
function nearestIndex(times: readonly number[], t: number | undefined): number {
  if (t === undefined || !Number.isFinite(t)) return -1;
  let lo = 0, hi = times.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (times[mid] < t) lo = mid + 1; else hi = mid; }
  let best = -1, d = MATCH_SEC;
  for (const i of [lo - 1, lo]) if (i >= 0 && i < times.length && Math.abs(times[i] - t) <= d) { best = i; d = Math.abs(times[i] - t); }
  return best;
}

/** A song with a BPM / BEAT GRID: the lines its rulers draw, numbered song-wide by the rulers' own counters. */
function mappedGrid(A: Analysis): BeatGrid | null {
  const end = makeSecondsToBeat(A)(A.dur);
  const lines = tempoGridLines(A, 0, end, 1);
  const toSec = makeBeatToSeconds(A), beatNo = songBeatCounter(A), barNo = songBarCounter(A);
  return build(lines.map((l) => toSec(l.beat)), lines.map((l) => beatNo(l.beat)), lines.map((l) => barNo(l.beat)));
}

/** N1: a song without one — its detected beats, beat 1 on the first detected downbeat. */
function detectedGrid(A: Analysis): BeatGrid | null {
  const beats = A.beats;
  const iDown = Math.max(0, nearestIndex(beats, A.downbeats?.[0]));
  return build(beats, beats.map((_, i) => i - iDown + 1), beats.map((_, i) => (i < iDown ? 0 : Math.floor((i - iDown) / 4) + 1)));
}

/**
 * Cached by the beat list's identity (applyTempoMap and undo put a new A.beats in place, tempoMap.ts applyTempoMap),
 * a hit needing the same map, downbeats, beatDur and length too (G14).
 */
const songCache = new WeakMap<readonly number[], { tempoMap: unknown; downbeats: unknown; beatDur: number; dur: number; grid: BeatGrid | null }>();
export function songBeatGrid(A: Analysis): BeatGrid | null {
  if (!A || !Array.isArray(A.beats)) return null;
  const tempoMap = A.tempoMap?.length ? A.tempoMap : null;
  const hit = songCache.get(A.beats);
  if (hit && hit.tempoMap === tempoMap && hit.downbeats === A.downbeats && Object.is(hit.beatDur, A.beatDur) && Object.is(hit.dur, A.dur)) return hit.grid;
  let grid: BeatGrid | null = null;
  try { grid = tempoMap ? mappedGrid(A) : detectedGrid(A); } catch { grid = null; }
  songCache.set(A.beats, { tempoMap, downbeats: A.downbeats, beatDur: A.beatDur, dur: A.dur, grid });
  return grid;
}

/** A deck's track: its beats, beat 1 on its first bar line (within 1 ms, X30), each line's bar the bar lines at or before it. */
const deckCache = new WeakMap<DeckVisual, { beats: unknown; bars: unknown; grid: BeatGrid | null }>();
export function deckBeatGrid(v: DeckVisual): BeatGrid | null {
  if (!v || !Array.isArray(v.beats)) return null;
  const hit = deckCache.get(v);
  if (hit && hit.beats === v.beats && hit.bars === v.bars) return hit.grid;
  const beats = v.beats, bars = Array.isArray(v.bars) ? v.bars : [];
  const iFirst = Math.max(0, nearestIndex(beats, bars[0]));
  let k = 0;
  const bar = beats.map((t) => { while (k < bars.length && bars[k] <= t + MATCH_SEC) k++; return k; });
  const grid = build(beats, beats.map((_, i) => i - iFirst + 1), bar);
  deckCache.set(v, { beats: v.beats, bars: v.bars, grid });
  return grid;
}

/** The last line at or before `sec`; -1 before the first. */
export function lineAt(g: BeatGrid, sec: number): number {
  const s = g.sec;
  let lo = 0, hi = s.length;
  const t = sec + ON_LINE_SEC;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (s[mid] <= t) lo = mid + 1; else hi = mid; }
  return lo - 1;
}

/** The line of beat number `n` (exact), else -1. */
export function lineOfNum(g: BeatGrid, n: number): number {
  const num = g.num;
  let lo = 0, hi = num.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (num[mid] < n) lo = mid + 1; else hi = mid; }
  return lo < num.length && num[lo] === n ? lo : -1;
}

/** The first line of bar `b` or, when that bar has no line, of the first bar after it that has one; -1 past the end. */
export function firstLineFromBar(g: BeatGrid, b: number): number {
  const at = g.barLine.get(b);
  if (at !== undefined) return at;
  const bar = g.bar;
  let lo = 0, hi = bar.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (bar[mid] < b) lo = mid + 1; else hi = mid; }
  return lo < bar.length ? lo : -1;
}

/** P: the beat number plus the fraction to the next line; extrapolated on the first or last interval outside the grid. */
export function gridPos(g: BeatGrid, sec: number): number {
  const s = g.sec, num = g.num, n = s.length;
  const i = lineAt(g, sec);
  const j = Math.max(0, Math.min(i, n - 2));
  const f = (sec - s[j]) / (s[j + 1] - s[j]);
  // (a time a hair before the line lineAt counted it on is that line)
  return num[j] + (i >= 0 ? Math.max(0, f) : f) * (num[j + 1] - num[j]);
}

/** The time of grid position P — gridPos's inverse. */
export function gridSec(g: BeatGrid, P: number): number {
  const s = g.sec, num = g.num, n = s.length;
  let lo = 0, hi = n;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (num[mid] <= P) lo = mid + 1; else hi = mid; }
  const j = Math.max(0, Math.min(lo - 1, n - 2));
  return s[j] + ((P - num[j]) / (num[j + 1] - num[j])) * (s[j + 1] - s[j]);
}

/** gridPos, remembered for the last time asked on each grid — the engine asks once per frame per clock (and again per route). */
const memo = new WeakMap<BeatGrid, { sec: number; P: number }>();
export function gridPosMemo(g: BeatGrid, sec: number): number {
  const m = memo.get(g);
  if (m && m.sec === sec) return m.P;
  const P = gridPos(g, sec);
  if (m) { m.sec = sec; m.P = P; } else memo.set(g, { sec, P });
  return P;
}
