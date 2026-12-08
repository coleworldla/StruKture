/**
 * Anchors [0.25.0] — where the song's own points are in beats, for the span kernel (span.ts) and every KEYFRAMES range
 * and move: section spans on the bar lines the ruler draws, section families and their B halves, SAME PLACE / END
 * placement in another section, bar and downbeat lookups, cue beats and the song's end on the key grid. Pure: the
 * tempo map, the snapper and plain numbers — no store, no `E`, no DOM.
 *
 * One snapping rule (G): with SNAP on, a section start goes to the NEAREST drawn downbeat (earlier on a tie) — the rule
 * Z, PgUp / PgDn and the SECTIONS magnet use — and with SNAP off it stays at its own time on the 1/1000 grid.
 */
import { secondsToBeat, songBarCounter, tempoGridLines } from '../tempoMap';
import { nearestDownbeat } from '../kfSnap';
import { r3 } from './util';
import type { Analysis } from '../analysis';

/** A section start as Z and PgUp / PgDn read it: on its bar line, with its name and that bar's number. */
export interface SectionEdge { beat: number; name: string; bar: number }

/** Two edges closer than this are one; a playhead this close to an edge is ON it (PgDn goes to the next one). */
export const SECTION_EDGE_EPS = 1e-3;

/** span.ts' MIN_SPAN_BEATS (kept here so this module reads no other kfGen module but util). */
const MIN_SPAN = 0.02;

/**
 * The song's section starts, each moved to the drawn downbeat nearest it (kfSnap.nearestDownbeat — the analysis puts
 * a start a few ms off the bar, and across a late marker the drawn line is not the section's own time): the same
 * edges the SECTIONS magnet, Z and PgUp / PgDn use. Sorted; two starts that land on one bar line are one edge, named
 * after the later start (the earlier one is a sliver that ends near that bar line: the music from it is the later
 * section's). An unnamed section reads 'section'. (Moved verbatim from kfView.ts, which re-exports it.)
 */
export function sectionStarts(A: Analysis): SectionEdge[] {
  const barOf = songBarCounter(A);
  const edges: (SectionEdge & { t: number })[] = [];
  for (const s of A.sections ?? []) {
    if (!Number.isFinite(s.start)) continue;
    const beat = nearestDownbeat(A, secondsToBeat(A, s.start));
    if (Number.isFinite(beat)) edges.push({ beat, name: s.name || 'section', bar: barOf(beat), t: s.start });
  }
  edges.sort((a, b) => a.beat - b.beat || a.t - b.t);
  const out: SectionEdge[] = [];
  for (const { beat, name, bar } of edges) {
    const last = out[out.length - 1];
    if (last && beat - last.beat < SECTION_EDGE_EPS) last.name = name;
    else out.push({ beat, name, bar });
  }
  return out;
}

/** The song's end on the keys' 1/1000 grid (rounded down: nothing is written past it). */
export function songEndBeat(totalBeats: number): number {
  return Math.max(0, Math.floor(totalBeats * 1000 + 1e-6) / 1000);
}

/**
 * The family a section belongs to: its name upper-cased and trimmed, less one number standing before any trailing B
 * words — CHORUS 2 → CHORUS, CHORUS 2 B → CHORUS B (the drop half of every chorus, a family of its own), CHORUS B →
 * CHORUS B. An unnamed section ('') is in no family.
 */
export function familyOf(name: string): string {
  return name.trim().toUpperCase().replace(/\s+\d+((?:\s+B)*)$/, '$1');
}

/**
 * One section as KEYFRAMES works with it, index-aligned with `A.sections`: `from` its start (on the bar with SNAP, on
 * the 1/1000 grid), `to` the next section's `from` (the last runs to the song's end), `rawFrom` / `rawTo` the same at
 * the sections' own times, `occTo` the end of its occurrence — its B halves included (`bHalves`: the indices of the
 * sections right after it named '<name> B', '<name> B B' …), `bar` the ruler's number of the bar it starts in, and
 * `empty` when it starts where the next one does (merged away: the later name wins, as in sectionStarts). Before the
 * first `from` is a pickup that belongs to no section.
 */
export interface SectionSpan { index: number; name: string; family: string; rawFrom: number; rawTo: number; from: number; to: number; occTo: number; bHalves: number[]; bar: number; empty: boolean }

const normName = (name: string) => name.trim().toUpperCase().replace(/\s+/g, ' ');

export function sectionSpans(A: Analysis, snap: boolean): SectionSpan[] {
  const secs = A.sections ?? [];
  const n = secs.length;
  const end = songEndBeat(A.totalBeats);
  const barOf = songBarCounter(A);
  const clampB = (b: number) => Math.max(0, Math.min(end, b));
  const raw: number[] = [], from: number[] = [], drawn: number[] = [];
  for (const s of secs) {
    const rb = Number.isFinite(s.start) ? secondsToBeat(A, s.start) : NaN;
    const db = Number.isFinite(rb) ? (snap ? nearestDownbeat(A, rb) : rb) : NaN;
    raw.push(Number.isFinite(rb) ? clampB(r3(rb)) : NaN);
    from.push(Number.isFinite(db) ? clampB(r3(db)) : NaN);
    drawn.push(db);
  }
  // each section runs to the next one that has a start (the last to the song's end)
  const to = new Array<number>(n), rawTo = new Array<number>(n);
  let nextF = end, nextR = end;
  for (let i = n - 1; i >= 0; i--) {
    if (!Number.isFinite(from[i])) { from[i] = nextF; raw[i] = nextR; }
    to[i] = nextF; rawTo[i] = nextR;
    nextF = from[i]; nextR = raw[i];
  }
  const spans: SectionSpan[] = secs.map((s, i) => ({
    index: i, name: s.name || 'section', family: familyOf(s.name || ''),
    rawFrom: raw[i], rawTo: rawTo[i], from: from[i], to: to[i], occTo: to[i], bHalves: [],
    bar: barOf(Number.isFinite(drawn[i]) ? drawn[i] : from[i]),
    // (one grid point is one edge: two starts on the same 1/1000 beat)
    empty: !(to[i] - from[i] > 5e-4),
  }));
  // B halves: the sections right after X named X B, X B B … (case and spacing aside) belong to X's occurrence
  for (let i = 0; i < n; i++) {
    const X = normName(secs[i].name || '');
    if (!X) continue;
    for (let j = i + 1; j < n; j++) {
      const nm = normName(secs[j].name || '');
      if (!(nm.length > X.length && nm.startsWith(X) && /^( B)+$/.test(nm.slice(X.length)))) break;
      spans[i].bHalves.push(j);
      spans[i].occTo = Math.max(spans[i].occTo, spans[j].to);
    }
  }
  return spans;
}

/** The index of the section holding `beat` at the sections' own times (the one with the latest start at or before it), or −1 before the first. */
export function sectionIndexAtRaw(A: Analysis, beat: number): number {
  let idx = -1, at = -Infinity;
  (A.sections ?? []).forEach((s, i) => {
    const b = Number.isFinite(s.start) ? secondsToBeat(A, s.start) : NaN;
    if (b <= beat + 1e-9 && b >= at) { idx = i; at = b; }
  });
  return idx;
}

/** The non-empty span holding `beat` (from ≤ beat < to), or null (the pickup, or past the end). */
export function sectionSpanAt(spans: readonly SectionSpan[], beat: number): SectionSpan | null {
  for (const s of spans) if (!s.empty && s.from <= beat && beat < s.to) return s;
  return null;
}

/** The non-empty sections of a family, in song order; none for '' (an unnamed section is in no family). */
export function familySpans(spans: readonly SectionSpan[], family: string): SectionSpan[] {
  if (!family) return [];
  return spans.filter((s) => !s.empty && s.family === family).slice().sort((a, b) => a.from - b.from);
}

/** A section edge, loop point or cue used as a range edge: on the nearest drawn downbeat with SNAP, else on the 1/1000 grid — inside the song. */
export function snapEdge(A: Analysis, beat: number, snap: boolean): number {
  const b = snap ? r3(nearestDownbeat(A, beat)) : r3(beat);
  return Math.max(0, Math.min(songEndBeat(A.totalBeats), b));
}

/** The drawn downbeat at or before `beat` (r3) with SNAP — the beat itself in the pickup before the first — else r3(beat). */
export function barBefore(A: Analysis, beat: number, snap: boolean): number {
  if (!snap) return r3(beat);
  for (const back of [8, 64, Infinity]) {
    const lo = Math.max(0, beat - back);
    const lines = tempoGridLines(A, lo, beat + 1e-6, 1);
    for (let i = lines.length - 1; i >= 0; i--) if (lines[i].downbeat && lines[i].beat <= beat + 1e-6) return r3(lines[i].beat);
    if (lo === 0) break;
  }
  return r3(beat);
}

/** The drawn downbeats in [from, to], on the 1/1000 grid, in order. */
export function downbeatsIn(A: Analysis, from: number, to: number): number[] {
  const out: number[] = [];
  for (const l of tempoGridLines(A, Math.max(0, from - 1e-3), to + 1e-3, 1)) {
    if (!l.downbeat) continue;
    const b = r3(l.beat);
    if (b >= from - 1e-9 && b <= to + 1e-9 && b !== out[out.length - 1]) out.push(b);
  }
  return out;
}

export type SectionPlacement = { at: number; from: number; to: number; readFrom: number; label: string };

/** A member's name as a placement names it: 'CHORUS 2 (+B)' when B halves belong to it. */
const memberLabel = (m: SectionSpan) => m.name + (m.bHalves.length ? ' (+B)' : '');

/**
 * Where a copy of `src` (read from its home section) goes in `member` [0.25.0]. SAME PLACE: as far into the member as it
 * was into its home (bars 5–8 of CHORUS land on bars 5–8 of CHORUS 3), cut at the member's occurrence end — a member
 * too short for that offset is skipped, with the reason. END: ending on the member's occurrence end; a source longer
 * than the member is read from its tail and starts on the member's start, never in the section before it.
 */
export function placeInSection(src: { from: number; to: number }, home: SectionSpan | null, member: SectionSpan, align: 'same' | 'end'): SectionPlacement | { skipped: string } {
  const len = src.to - src.from;
  const end = member.occTo;
  const label = memberLabel(member);
  if (align === 'same') {
    const at = r3(member.from + (home ? src.from - home.from : 0));
    if (at > end - MIN_SPAN) {
      const bar = home ? Math.floor((src.from - home.from) / 4 + 1e-9) + 1 : 1;
      return { skipped: home ? `${label} is too short for bar ${bar} of ${home.name}` : `${label} is too short` };
    }
    return { at, from: at, to: Math.min(r3(at + len), end), readFrom: src.from, label };
  }
  let at = r3(end - len);
  let readFrom = src.from;
  if (at < member.from) { readFrom = r3(src.from + member.from - at); at = member.from; }
  return { at, from: at, to: end, readFrom, label };
}

/**
 * ALIGN's default: END for a build into the next section — a source ending within 1 beat of its home's occurrence
 * end AND starting more than 1 beat after the home's start; SAME PLACE otherwise (a whole section is SAME PLACE).
 */
export function defaultAlign(src: { from: number; to: number }, home: SectionSpan | null): 'same' | 'end' {
  if (!home) return 'same';
  return Math.abs(src.to - home.occTo) <= 1 + 1e-9 && src.from - home.from > 1 + 1e-9 ? 'end' : 'same';
}

export interface CueBeat { id: string; name: string; dept: string; beat: number }

/** The cues inside the song at their beats (their own times on the tempo map), sorted. */
export function cueBeats(A: Analysis, cues: readonly { id: string; t: number; name: string; dept: string }[]): CueBeat[] {
  const end = songEndBeat(A.totalBeats);
  return cues
    .map((c) => ({ id: c.id, name: c.name, dept: c.dept, beat: secondsToBeat(A, c.t) }))
    .filter((c) => Number.isFinite(c.beat) && c.beat >= 0 && c.beat <= end + 1e-9)
    .sort((a, b) => a.beat - b.beat);
}
