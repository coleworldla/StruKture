/**
 * KEYFRAMES' one snapper [0.24.0] — the rule every pointer gesture places a key by, configured wholly by its
 * arguments: no `E`, no store, no prefs (engine/kfMagnets.ts gathers the SNAP TO targets from the live state and
 * the KEYFRAMES panel passes the GRID division in). Pure: it imports the tempo map and types, nothing else.
 *
 * The competition: with SNAP off a key is placed freely on the 1/1000-beat grid and nothing pulls it — G switches the
 * grid and the magnets together, like SIGNAL NOTES' single magnet. With SNAP on the nearest grid line at the division
 * (the tempo map's own lines, so anchored ranges and triplets land on lines the ruler draws) competes with every ticked
 * target within 8 px of the pointer, and the nearest to the pointer wins — the grid line on a tie. A magnet only wins
 * when it is nearer than the grid line: it never beats a bar line under the pointer.
 */
import type { Analysis } from './analysis';
import { snapTempoBeat, tempoGridLines } from './tempoMap';

/** What a SNAP TO target is — the six ticks of SNAP TO ▾ (KEYS, PLAYHEAD, SECTIONS, LOOP I/O, CUES, HITS). */
export type SnapKind = 'keys' | 'playhead' | 'section' | 'loop' | 'cue' | 'hit';
/** One magnet target: the beat it pulls to and what the snap hint says when it wins ('CHORUS 2 ▸ bar 33'). */
export interface SnapCandidate { beat: number; label: string; kind: SnapKind }

/** The magnets' reach: a target further from the pointer than this (canvas px) never pulls. */
export const SNAP_TOL_PX = 8;

/**
 * A beat on the keys' own grid: rounded to 1/1000 beat and kept inside [0, limit] — exactly what
 * keyframes.snapKeyBeat(b, false) does with the song's length as the limit (a NaN limit is no limit, never a NaN key).
 */
export function onKeyGrid(beat: number, limit = Infinity): number {
  return Math.max(0, Math.min(Number.isNaN(limit) ? Infinity : limit, Math.round(beat * 1000) / 1000));
}

/**
 * The grid line nearest `beat` at `div` beats, raw (not yet on the 1/1000 grid): the tempo map's own line when the
 * song has one — across a marker with its own Beat 1 that is a line the ruler draws, triplets included — else the
 * plain multiple of `div`. A division that is not a positive number snaps nothing.
 */
export function gridSnapBeat(A: Analysis | null, beat: number, div: number): number {
  if (!(div > 0) || !Number.isFinite(div)) return beat;
  return A ? snapTempoBeat(A, beat, div) : Math.round(beat / div) * div;
}

/** The grid line nearest `beat`, on the keys' grid and inside [0, limit]. */
export function snapToGrid(A: Analysis | null, beat: number, div: number, limit?: number): number {
  return onKeyGrid(gridSnapBeat(A, beat, div), limit);
}

/**
 * The division a key put at the playhead snaps to (F, group KEY, PASTE, "Duplicate at the playhead"): the GRID
 * division, never coarser than a beat — a BAR grid must not throw a live F up to two beats early.
 */
export function insertDiv(div: number): number {
  return Math.min(div, 1);
}

/**
 * How near an existing key must be for F / KEY to select it instead of adding one: a tenth of a beat, and never
 * more than half the division — at 1/16, F on the next line adds a key rather than selecting the neighbour.
 */
export function nearWindow(div: number): number {
  return Math.min(0.1, div / 2);
}

/**
 * The drawn downbeat nearest `beat` — a line of tempoGridLines at division 1 that the ruler draws as a bar line —
 * within 8 beats either side (a bar is four); the earlier of two equally near. `beat` itself when there is none.
 * A section's start sits where the analysis put it, a few ms off the bar: the SECTIONS magnet, Z and PgUp / PgDn
 * take the bar line instead — across a late marker the one drawn, never the section's own time.
 */
export function nearestDownbeat(A: Analysis, beat: number): number {
  const lines = tempoGridLines(A, Math.max(0, beat - 8), Math.min(A.totalBeats, beat + 8), 1);
  let best = NaN;
  for (const l of lines) {
    if (!l.downbeat) continue;
    // (the lines come in order: a strictly nearer one replaces, so the earlier keeps a tie)
    if (Number.isNaN(best) || Math.abs(l.beat - beat) < Math.abs(best - beat)) best = l.beat;
  }
  return Number.isNaN(best) ? beat : best;
}

/**
 * The one competition rule. `gridBeat` null is SNAP off: free placement on the 1/1000-beat grid, no magnet. Otherwise
 * the grid line (`gridBeat`, raw) and every candidate within `tolPx` of the pointer compete by their distance to
 * `raw`: a candidate wins only when it is STRICTLY nearer than the best so far, so the grid line wins a tie (and the
 * first of two equally near targets). The winning beat comes back on the keys' grid (not yet clamped to the song —
 * the caller's limit does that); `label` is the winning target's, null for the grid or free placement.
 */
export function pickSnap(raw: number, gridBeat: number | null, cands: readonly SnapCandidate[], pxPerBeat: number, tolPx = SNAP_TOL_PX): { beat: number; kind: SnapKind | 'grid' | 'free'; label: string | null } {
  if (gridBeat === null) return { beat: onKeyGrid(raw), kind: 'free', label: null };
  let best = Number.isFinite(gridBeat) ? gridBeat : raw;
  let dist = Math.abs(best - raw);
  let won: SnapCandidate | null = null;
  // (a scale that is no positive number measures no pixel: nothing is within reach)
  if (pxPerBeat > 0 && Number.isFinite(pxPerBeat)) {
    for (const c of cands) {
      const d = Math.abs(c.beat - raw);
      if (d * pxPerBeat <= tolPx && d < dist) { best = c.beat; dist = d; won = c; }
    }
  }
  return { beat: onKeyGrid(best), kind: won ? won.kind : 'grid', label: won ? won.label : null };
}

/**
 * A lane too dense to snap to: more than one key per 8 px of the view. Its keys would pull the pointer to whatever
 * lies under it — no aim left — so the KEYS magnet leaves it out.
 */
export function denseLane(keysInView: number, viewPx: number): boolean {
  return keysInView > viewPx / SNAP_TOL_PX;
}
