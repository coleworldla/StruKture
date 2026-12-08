/**
 * Move the work made on one recording of a track onto another recording of it [0.22.9].
 *
 * The audio team sends a re-cut of a song two days before the show: eight bars off the front, a
 * shorter outro, a new master. The lanes, the eases, the Notch parameters and everything keyed
 * against the old file still belong to the same music — so they travel by TIME, not by number.
 * `songAlign` measures where the new recording sits inside the old one; this turns that one
 * measurement into the new song's work:
 *
 *   old beat → old seconds (the old song's tempo) → minus the offset → new seconds → new beat
 *
 * so a key lands on the same instant of music however the two songs count their beats. Nothing is
 * invented and nothing is quietly dropped: a lane that was already moving when the new recording
 * starts begins on the value it had at that moment and plays the rest of that segment as it did,
 * keys that fall past the end of the new song are counted and named, and every lane says what
 * happened to it.
 *
 * Pure. songTransferStore.ts puts it in front of the user and applies what comes back.
 */
import { beatToSeconds, secondsToBeat, type TempoRange } from './tempoMap';
import { bendMode, bendTau, easeSlopes, easeString, easeTailSlopes, sampleKeys, segmentMode, segmentModeString } from './parameterEvaluation';
import { sliceSegment } from './kfGen/util';
import type { Cue, KfPoint, KfTrack, ParameterGroup } from './state';
import type { NotchProfile } from './notchProfiles';

/** What beats mean for a song: the analysis' beat length, and the tempo map when it has one. */
export interface TransferTiming { beatDur: number; tempoMap?: TempoRange[] }

export interface TransferSide {
  name: string;
  timing: TransferTiming;
  /** seconds */
  duration: number;
  tracks: readonly KfTrack[];
  groups: readonly ParameterGroup[];
  profiles?: readonly NotchProfile[];
  cues?: readonly Cue[];
}

export interface TransferOptions {
  /** seconds: `source_t = target_t + offset` (positive when the new recording starts later in the old one) */
  offset: number;
  /** the source lanes to take, by track id; everything when absent */
  trackIds?: readonly string[];
  /** give the target the source's tempo map, its beat-1 moved by the offset (whole bars) */
  takeTempoMap?: boolean;
  takeCues?: boolean;
  newId: (prefix: string) => string;
}

export interface TransferLane {
  sourceTrackId: string;
  targetTrackId: string;
  name: string;
  keysIn: number;
  keysOut: number;
  /** keys that lived before the new recording starts: gone, replaced by the rest of the segment they were in, from 0 */
  droppedBefore: number;
  /**
   * the keys that rest of the segment became (the head, from 0): one — a hold, a straight line, the tail of an
   * ease-out or of a bend toward one — or a few where an ease had to be laid again (an S, an ease-in, a bend toward
   * one); 0 when a key of the lane's own lands on the new start
   */
  headKeys: number;
  /** keys that land after the end of the new song — the lane's own and the head's: kept, and counted here */
  pastEnd: number;
  /** a lane of the same name was already there: it keeps its id (and its routes), its keys are replaced */
  replaced: boolean;
}

export interface TransferPlan {
  tracks: KfTrack[];
  groups: ParameterGroup[];
  profiles: NotchProfile[];
  cues: Cue[];
  tempoMap?: TempoRange[];
  lanes: TransferLane[];
  /** target lanes that were empty and unnamed: they make way for the transferred ones */
  removedEmpty: number;
  keys: number;
  /** seconds of the old song that are not in the new one (the head that was cut) */
  cutSeconds: number;
  droppedCues: number;
}

/** A shift this small is the same instant: the beats are kept exactly as they were. */
export const SAME_INSTANT_SECONDS = 0.005;
const EPS = 1e-6;
/**
 * How close a head laid again stays to the curve it replaces, at the samples it is fitted to [0.23.1]. The promise is
 * the transfer's 1e-3, not the editor's 1e-4 (sliceSegment's default, kept for its other callers, lays the rest of an
 * S in 13 to 28 keys). A fit is only checked at its samples (65 across the rest of the segment), and between them the
 * new keys stray further: fitted AT 1e-3, an S cut at beat 1.368 of 8 plays 1.09e-3 off. Fitted at 9e-4 the worst over
 * every cut point, ease and span measured is 9.3e-4 — inside the promise — and a head is still a few keys (mostly two
 * or three, at most nine).
 */
const HEAD_FIT = 9e-4;

const named = (t: { name: string }) => t.name.trim().toLowerCase();

/**
 * The plan, ready to apply: the target's lanes after the transfer, the parameter groups pointing at
 * them, and a line per lane saying what happened. Nothing here touches the app.
 */
export function planTransfer(source: TransferSide, target: TransferSide, options: TransferOptions): TransferPlan {
  const { offset, newId } = options;
  const exact = Math.abs(offset) < SAME_INSTANT_SECONDS;
  const wanted = options.trackIds ? new Set(options.trackIds) : null;
  const take = source.tracks.filter((t) => !wanted || wanted.has(t.id));

  // The target keeps its own tempo unless it is asked for the source's: then the beat scale becomes
  // the one the work was keyed against, with beat 1 moved by the cut — whole bars, so the bar the
  // user sees is the bar they keyed on.
  let tempoMap: TempoRange[] | undefined;
  const timing: TransferTiming = { ...target.timing };
  if (options.takeTempoMap && source.timing.tempoMap?.length) {
    tempoMap = source.timing.tempoMap.map((r) => {
      if (r.anchor === undefined) return { start: r.start, bpm: r.bpm };
      const bar = (4 * 60) / r.bpm;
      let anchor = r.anchor - offset;
      while (anchor < 0) anchor += bar;
      while (anchor >= bar) anchor -= bar;
      return { start: r.start, bpm: r.bpm, anchor: Math.round(anchor * 1e6) / 1e6 };
    });
    timing.tempoMap = tempoMap;
  }

  const toSeconds = (beat: number) => beatToSeconds(source.timing, beat);
  const toBeat = (seconds: number) => secondsToBeat(timing, seconds);
  const startBeat = secondsToBeat(source.timing, Math.max(0, offset));     // where the new song begins, in SOURCE beats
  const endBeat = toBeat(target.duration);

  const byName = new Map(target.tracks.filter((t) => named(t)).map((t) => [named(t), t] as const));
  const idMap = new Map<string, string>();
  const lanes: TransferLane[] = [];
  const made: KfTrack[] = [];
  let keys = 0;

  for (const src of take) {
    const existing = named(src) ? byName.get(named(src)) : undefined;
    const id = existing?.id ?? newId('kt');
    idMap.set(src.id, id);
    const out: KfPoint[] = [];
    let droppedBefore = 0;
    let headKeys = 0;
    let pastEnd = 0;

    if (!exact && src.keys.length && src.keys[0][0] < startBeat - EPS) {
      // the lane was already doing something when the new recording starts: its head is the exact rest
      // of the segment it was in, cut in SOURCE beats and then moved like every other key — so the new
      // song opens on the value the old one had at that instant and goes on the way it went on [0.23.1]
      const before = src.keys.filter((k) => k[0] < startBeat - EPS);
      droppedBefore = before.length;
      remainder(src, before.length - 1, startBeat).forEach((k, i) => {
        out.push([i ? Math.max(0, round(toBeat(toSeconds(k[0]) - offset))) : 0, round(k[1]), k[2]!]);
        // the head runs on to where its segment ends, and on a song shorter than that its keys land past the end
        // too: counted like the lane's own (an S from 0 to 200 cut at 4, onto 60 beats, put 8 there and said 2)
        if (out[out.length - 1][0] > endBeat + EPS) pastEnd++;
      });
      headKeys = out.length;
    }
    for (const k of src.keys) {
      if (!exact && k[0] < startBeat - EPS) continue;
      const beat = exact ? k[0] : Math.max(0, round(toBeat(toSeconds(k[0]) - offset)));
      const on = (p: KfPoint | undefined) => !!p && Math.abs(p[0] - beat) < EPS;
      if (out.length === headKeys && on(out[out.length - 1])) {
        // a real key replaces the head key made on its beat — only a head key, and only before any real key has landed.
        // Two real keys on one beat are a CUT (the value arriving, then the value leaving): popping whatever sat on the
        // beat (0.22.9) took the cut's first key, and 'hold 0, then jump to 1' came out as a ramp from 0 to 1.
        // (a head key past the end gives its count back: the real key is counted in its place)
        if (out[out.length - 1][0] > endBeat + EPS) pastEnd--;
        headKeys--;
        out.pop();
      } else if (on(out[out.length - 1]) && on(out[out.length - 2]) && out.length - 2 >= headKeys) {
        // a third real key on one beat (a lane from before the cap): the one in the middle goes — playback arrives at the
        // first and leaves from the last, and a beat holds at most two keys
        if (out[out.length - 1][0] > endBeat + EPS) pastEnd--;
        out.pop();
      }
      out.push(k.length > 2 && k[2] ? [beat, k[1], k[2]] : [beat, k[1]]);
      if (beat > endBeat + EPS) pastEnd++;
    }

    const track: KfTrack = {
      id, name: src.name, addr: existing?.addr ?? src.addr, color: src.color, smooth: src.smooth, keys: out,
      ...(src.moodKey ? { moodKey: src.moodKey } : {}),
      // the row height the lane had here stays (normal is a height too); a new lane arrives at the height it had there
      ...(existing ? (existing.h != null ? { h: existing.h } : {}) : (src.h != null ? { h: src.h } : {})),
      // its KEYFRAMES group [0.49.0]: a replaced lane stays in the group it was in here; a new lane arrives in the group it
      // was in there (applyTransfer brings that group along)
      ...(existing ? (existing.group ? { group: existing.group } : {}) : (src.group ? { group: src.group } : {})),
    };
    made.push(track);
    keys += out.length;
    lanes.push({ sourceTrackId: src.id, targetTrackId: id, name: src.name.trim() || '(unnamed)', keysIn: src.keys.length, keysOut: out.length, droppedBefore, headKeys, pastEnd, replaced: !!existing });
  }

  // The target's own lanes stay as they are and in their order; a lane the transfer replaced is
  // swapped in place (same id, so its routes and bindings still point at it), the new ones follow,
  // and the starter lanes a fresh song carries — empty and unnamed — make way for them.
  const replacedIds = new Set(made.map((m) => m.id));
  const survivors = target.tracks.filter((t) => !replacedIds.has(t.id) && (t.keys.length > 0 || named(t) || !made.length));
  const removedEmpty = target.tracks.length - survivors.length - target.tracks.filter((t) => replacedIds.has(t.id)).length;
  const order = new Map(target.tracks.map((t, i) => [t.id, i]));
  const tracks = [...survivors, ...made].sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));

  // parameter groups: new ids, pointing at the lanes that were made; a component whose lane was not
  // taken keeps the group out — half a vector is not a parameter
  const groups: ParameterGroup[] = [];
  for (const g of source.groups) {
    if (!g.components.every((c) => idMap.has(c.scalarTrackId))) continue;
    groups.push({
      ...g,
      id: newId('pg'),
      components: g.components.map((c) => ({ ...c, id: newId('pc'), scalarTrackId: idMap.get(c.scalarTrackId)! })),
    });
  }
  const kept = target.groups.filter((g) => g.components.every((c) => !groups.some((n) => n.components.some((x) => x.scalarTrackId === c.scalarTrackId))));

  let cues: Cue[] = [...(target.cues ?? [])];
  let droppedCues = 0;
  if (options.takeCues && source.cues?.length) {
    const moved: Cue[] = [];
    for (const c of source.cues) {
      const t = c.t - offset;
      if (t < -EPS || t > target.duration + EPS) { droppedCues++; continue; }
      // an adopted cue's rekordbox time moves with it: the re-cut's own rekordbox track has its cues `offset` earlier, and
      // ADOPT CUES pairs memory points by that time. A REAPER cue keeps its origin as it is: the REAPER file has not moved,
      // and the planner's "REAPER has not moved it → keep the cue's time" rule then keeps the transferred time [0.40.0]
      moved.push({ ...c, id: newId('cue'), t: Math.max(0, round(t)),
        ...(c.src?.kind === 'rb' && { src: { ...c.src,
          ...(c.src.ms != null && { ms: Math.round(c.src.ms - offset * 1000) }),
          ...(c.src.endMs != null && { endMs: Math.round(c.src.endMs - offset * 1000) }) } }) });
    }
    cues = [...cues, ...moved].sort((a, b) => a.t - b.t);
  }

  return {
    tracks, groups: [...kept, ...groups], cues, droppedCues,
    profiles: mergeProfiles(target.profiles ?? [], source.profiles ?? []),
    ...(tempoMap ? { tempoMap } : {}),
    lanes, removedEmpty, keys,
    cutSeconds: Math.max(0, offset),
  };
}

/**
 * What is left of the segment that starts at key `i` from source beat `at` up to (not including) the key
 * it ends on — the head of a lane whose recording was cut at `at`, still in SOURCE beats. Every key
 * carries its mode spelled out (a bend its curvature: a bare 'bend' would play as a straight line).
 *
 * A hold, a straight line and a lane that sits still are the same curve over any stretch of
 * themselves: one key, exact. An eased segment is not — the tail of an S or a bend is not that S or
 * that bend over a shorter span, and carrying the mode over (as 0.22.9 did) reshaped the rest of the
 * segment. The tail of an ease-out, or of a bend toward one, is a bend again, only flatter: one key,
 * its curvature worked out (exact but for the 3 decimals every bend is written to). Anything else —
 * an S, an ease-in, a bend toward one — is cut by sliceSegment, which lays the stretch again with
 * real eases within the transfer's 1e-3 (HEAD_FIT): a few keys, not the dozens a tighter fit makes.
 */
function remainder(src: KfTrack, i: number, at: number): KfPoint[] {
  const k0 = src.keys[i], k1 = src.keys[i + 1];
  const mode = segmentModeString(k0, src.smooth);
  const kind = segmentMode(k0, src.smooth);                        // the registry's kind decides; the spelled string is what the key carries
  const value = sampleKeys(src.keys as KfPoint[], at, src.smooth);
  // (past the last key the lane holds; an end key within EPS of the cut replaces the head anyway)
  if (!k1 || kind === 'stepped' || kind === 'linear' || k0[1] === k1[1] || k1[0] - at < EPS) return [[at, value, mode]];
  if (kind === 'ease') {
    const s = easeSlopes(mode)!;
    const tail = easeTailSlopes(s[0], s[1], (at - k0[0]) / (k1[0] - k0[0]));
    if (tail) return [[at, value, easeString(tail[0], tail[1])]];
  }
  // (1 − τ)·u + τ·(1 − (1 − u)³) from u = a on, stretched back to 0…1, is the same form with τ·(1 − a)² / (1 − τ + τ·(1 − a)²)
  // — τ read off the SPELLED string on purpose: the rounded one (a bend within BEND_MIN of 1 is spelled 'easeout' and
  // its tail stays an ease-out), what transferCutSegment.test pins
  const tau = mode === 'easeout' ? 1 : bendTau(mode);
  if (tau > 0) {
    const c = tau * (1 - (at - k0[0]) / (k1[0] - k0[0])) ** 2;
    return [[at, value, bendMode(c / (1 - tau + c))]];
  }
  return sliceSegment([k0[0], k0[1], mode], k1, at, k1[0], HEAD_FIT);
}

/** The target keeps what it knows and gains what the source knew; a block is one entry, by its bytes. */
function mergeProfiles(target: readonly NotchProfile[], source: readonly NotchProfile[]): NotchProfile[] {
  const out = [...target];
  for (const p of source) if (!out.some((x) => x.source.sha256 === p.source.sha256)) out.push(p);
  return out;
}

const round = (v: number) => Math.round(v * 1e6) / 1e6;
