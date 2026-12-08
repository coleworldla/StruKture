/**
 * KEYFRAMES' SNAP TO ▾ targets [0.24.0] — what a pointer gesture may be pulled to besides the grid line, gathered from
 * the live song at CALL time (this module imports the engine's cycle and reads nothing from it at load). Which targets
 * count is the caller's to say (prefs.kfMagnets, passed in): nothing here reads a pref. The competition itself is
 * kfSnap.pickSnap — the nearer of the grid line and a target within 8 px wins, the grid line a tie.
 *
 * Only pointer gestures that have a px scale snap to magnets (a key drag, the box's time edges, a double-click add,
 * DRAW's first and last point); arrows, typed beats, F, KEY, paste and the rest use the grid alone (kfSnap.snapToGrid).
 */
import { E, type KfPoint } from './state';
import { kfRows } from './parameterGroups';
import { now, useTransport } from './clock';
import { fillerRunning } from './fillers';
import { secondsToBeat, songBarCounter } from './tempoMap';
import { denseLane, gridSnapBeat, nearestDownbeat, onKeyGrid, pickSnap, type SnapCandidate, type SnapKind } from './kfSnap';

/** The six SNAP TO ticks — the very shape of prefs' KfMagnets (every one off by default there). */
export type MagnetKinds = { keys: boolean; playhead: boolean; section: boolean; loop: boolean; cues: boolean; hits: boolean };

/**
 * What a gesture must never be pulled to, and the view it looks in:
 *  - `exclude`: every moving key (a key is never its own magnet);
 *  - `excludeLanes`: the moving keys' lanes, and every lane of their parameter when its LINK is on (linkedLaneIds) —
 *    a key pulled onto another key of its own lane makes a silent cut, and a sibling key standing where the drag began
 *    pulls it back to its origin; for a double-click add, the clicked lane and its LINKed lanes;
 *  - `fromBeat` … `toBeat` and `widthPx`: the view (a lane with more than one key per 8 px of it is left out).
 */
export interface MagnetScope { exclude: ReadonlySet<KfPoint>; excludeLanes: ReadonlySet<string>; fromBeat: number; toBeat: number; widthPx: number }

/** These lanes, plus every lane of their parameter whose LINK is on — the one rule, kept in parameterGroups [0.25.0]. */
export { linkedLaneIds } from './parameterGroups';

/** The first index of sorted `keys` whose beat is at or after `b` (keys stay sorted: the 0.23.1 invariant). */
function lowerBound(keys: readonly KfPoint[], b: number): number {
  let lo = 0, hi = keys.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (keys[mid][0] < b) lo = mid + 1; else hi = mid; }
  return lo;
}

/** The first index of sorted `keys` whose beat is past `b`. */
function upperBound(keys: readonly KfPoint[], b: number): number {
  let lo = 0, hi = keys.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (keys[mid][0] <= b) lo = mid + 1; else hi = mid; }
  return lo;
}

/**
 * The ticked targets near the view (within a beat of either edge — a pointer dragged just past the canvas still
 * reaches the one on the edge):
 *  - KEYS: the keys of every lane KEYFRAMES draws (kfRows' lane rows — EXPAND and a collapsed parameter hide theirs),
 *    minus `scope.exclude` and `scope.excludeLanes`, minus a lane too dense to aim at (kfSnap.denseLane on the keys in
 *    the view) — found by binary search, so a 200k-key lane costs no scan per pointer move;
 *  - PLAYHEAD: only while paused (playing, it runs away under the pointer);
 *  - SECTIONS: each section's start moved to its nearest drawn downbeat (the analysis places a section approximately),
 *    labelled 'CHORUS 2 ▸ bar 33';
 *  - LOOP I/O and CUES: the point itself, on the keys' grid — placed by hand, often off the downbeat on a hit, so the
 *    magnet goes where they are ('LOOP I' / 'LOOP O' / the cue's name);
 *  - HITS: `extra`, the analysis hits the caller has gathered for the view (it knows which kinds and how many fit).
 */
export function magnetTargets(kinds: MagnetKinds, scope: MagnetScope, extra: readonly SnapCandidate[] = []): SnapCandidate[] {
  const out: SnapCandidate[] = [];
  const lo = scope.fromBeat - 1;
  const hi = scope.toBeat + 1;
  const near = (b: number) => b >= lo && b <= hi;
  const push = (beat: number, label: string, kind: SnapKind) => { if (near(beat)) out.push({ beat, label, kind }); };
  if (kinds.keys) {
    for (const row of kfRows()) {
      if (row.kind !== 'track' || scope.excludeLanes.has(row.track.id)) continue;
      const keys = row.track.keys;
      if (!keys.length) continue;
      // (the keys in the view, counted by two binary searches)
      if (denseLane(upperBound(keys, scope.toBeat) - lowerBound(keys, scope.fromBeat), scope.widthPx)) continue;
      const label = `key · ${row.track.name || 'lane'}`;
      let last = NaN;
      for (let i = lowerBound(keys, lo); i < keys.length && keys[i][0] <= hi; i++) {
        const k = keys[i];
        if (scope.exclude.has(k) || k[0] === last) continue;       // (two keys of a cut on one beat: one target)
        last = k[0];
        out.push({ beat: k[0], label, kind: 'keys' });
      }
    }
  }
  // the song's own points: none without an analysis to place them by
  const A = E.A;
  if (A) {
    // (a running FILLER's loop moves like a playing song: no magnet on it [0.58.0])
    if (kinds.playhead && !useTransport.getState().playing && !fillerRunning()) push(secondsToBeat(A, now()), 'PLAYHEAD', 'playhead');
    if (kinds.section) {
      let barOf: ((beat: number) => number) | null = null;
      for (const s of A.sections ?? []) {
        const at = secondsToBeat(A, s.start);
        if (!(at >= lo - 8 && at <= hi + 8)) continue;              // (its downbeat lies within 8 beats of it: this one cannot reach the view)
        const b = nearestDownbeat(A, at);
        if (near(b)) out.push({ beat: b, label: `${s.name || 'section'} ▸ bar ${(barOf ??= songBarCounter(A))(b)}`, kind: 'section' });
      }
    }
    if (kinds.loop) {
      const { loopA, loopB } = useTransport.getState();
      if (loopA != null && loopB != null && loopB > loopA) {
        push(onKeyGrid(secondsToBeat(A, loopA)), 'LOOP I', 'loop');
        push(onKeyGrid(secondsToBeat(A, loopB)), 'LOOP O', 'loop');
      }
    }
    if (kinds.cues) for (const c of E.cues) push(onKeyGrid(secondsToBeat(A, c.t)), c.name || 'cue', 'cue');
  }
  if (kinds.hits) for (const c of extra) if (near(c.beat)) out.push(c);
  return out;
}

/**
 * Where a pointer at `raw` places a key: kfSnap.pickSnap between the grid line at `div` (the tempo map's own) and,
 * with SNAP on and a scope given, the ticked targets — then kept inside [0, limit]. SNAP off is free placement with
 * no magnet at all (G switches the grid and SNAP TO together).
 */
export function snapPointer(raw: number, o: { snap: boolean; div: number; kinds: MagnetKinds; scope: MagnetScope | null; pxPerBeat: number; limit: number; extra?: readonly SnapCandidate[] }): { beat: number; kind: SnapKind | 'grid' | 'free'; label: string | null } {
  const r = pickSnap(raw, o.snap ? gridSnapBeat(E.A, raw, o.div) : null, o.snap && o.scope ? magnetTargets(o.kinds, o.scope, o.extra) : [], o.pxPerBeat);
  return { ...r, beat: onKeyGrid(r.beat, o.limit) };
}
