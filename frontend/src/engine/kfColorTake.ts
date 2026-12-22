/**
 * REC in the color picker [0.65.0]: while the song plays and the pointer is held, the color is written into the lanes at
 * the playhead, so what is picked goes out through every route that reads them, as it is picked. Let go, and the take is
 * thinned to the few color keys that say the same. The whole take, however often a loop went round, is one undo step.
 */
import { E, type KfPoint, type KfTrack } from './state';
import { alphaLane, colorLanes, giveBack, hasStrip, takeStep } from './kfColor';
import { constantForTrack, findGroup, LINK_BEAT_TOL } from './parameterGroups';
import { refuseLocked } from './kfGroups';
import { bumpKeyframes } from './keyframes';
import { splitSegmentOneKey } from './kfEdit';
import { sampleKeysSorted } from './parameterEvaluation';
import { markDirty } from './tick';
import { log } from '@/log/log';

/** A sample of the picker: the beat it was heard at, and one value (0–1) per channel recorded. */
export interface ColorSample { b: number; v: number[] }

/** How far (0–1, any channel) a thinned take may be from what the hand did. */
export const TAKE_TOL = 0.04;
/** Two colors this close are one: no jump is written into a take that starts on the color already playing. */
const SAME = 0.004;
/** A beat this far (beats) behind the last sample is another pass (a loop, a seek back); less is the clock's own jitter. */
const PASS_BACK = 0.25;
/** While a take runs its older samples are thinned this many at a time, so a long one stays as quick as a short one. */
const CHUNK = 120;

/**
 * A color held no longer than this (seconds) before the hand moved on was not a rest: the frame between two moves samples
 * the color of the first, and kept, each of them would be a step of a stair where the hand made a slope.
 */
const REST_SEC = 0.1;

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const unit = (v: number) => r3(v > 0 ? (v < 1 ? v : 1) : 0);

/**
 * The samples a straight blend between the ones kept does not already give within `tol`, on every channel at once — so
 * the keys written from them sit on beats the channels share (kfEdit.thinPolyline, for a color).
 */
export function thinSamples(samples: readonly ColorSample[], tol: number): ColorSample[] {
  const n = samples.length;
  if (n <= 2) return samples.slice();
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const todo: [number, number][] = [[0, n - 1]];
  while (todo.length) {
    const [i, j] = todo.pop()!;
    const a = samples[i], z = samples[j], len = z.b - a.b || 1;
    let worst = tol, at = -1;
    for (let k = i + 1; k < j; k++) {
      const u = (samples[k].b - a.b) / len;
      for (let c = 0; c < a.v.length; c++) {
        const d = Math.abs(a.v[c] + (z.v[c] - a.v[c]) * u - samples[k].v[c]);
        if (d > worst) { worst = d; at = k; }
      }
    }
    if (at < 0) continue;
    keep[at] = 1;
    todo.push([i, at], [at, j]);
  }
  return samples.filter((_, k) => keep[k]);
}

/** A lane as a take finds it: its keys, its default shape, and what it plays while it has none. */
export interface TakeLane { keys: readonly KfPoint[]; smooth: boolean; constant: number }

/**
 * The lanes' keys with a take laid over them. Up to the take's first beat they play as they did — a key on the curve
 * there, then the jump to the take's color, unless it is the color already playing — the keys under the take go, and
 * from its last color it blends on to the next key there was. `clearTo` is how far the playhead has got (keys up to it
 * are gone); `live`, while the take runs, holds the last color instead of blending on; `close`, where a loop goes round,
 * ends the take with a jump back to what the lanes play from there. The lanes are not touched.
 */
export function layTake(lanes: readonly TakeLane[], samples: readonly ColorSample[], clearTo: number, live = false, close = false): KfPoint[][] {
  if (!samples.length) return lanes.map((l) => [...l.keys]);
  const start = r3(samples[0].b), end = Math.max(clearTo, samples[samples.length - 1].b);
  const heads = lanes.map((l) => headOf(l, start));
  // a color that never had a key has nothing to keep before the take; at the song's start there is no before
  const keyed = start > 0 && lanes.some((l) => l.keys.length);
  const jump = keyed && heads.some((h, c) => Math.abs(h.value - samples[0].v[c]) > SAME);
  const last = samples[samples.length - 1];
  const tails = close && lanes.some((l) => l.keys.length) ? lanes.map((l) => tailOf(l, r3(end))) : null;
  const back = !!tails && tails.some((k, c) => Math.abs(k[1] - last.v[c]) > SAME);
  return lanes.map((l, c) => {
    const out = heads[c].keys;
    if (jump) out.push([start, r3(heads[c].value), 'linear']);
    for (const s of samples) {
      const b = r3(s.b), last = out[out.length - 1];
      // (two samples a thousandth of a beat apart are one key, the later one)
      if (last && s !== samples[0] && b - last[0] < 1e-3 - 1e-9) last[1] = unit(s.v[c]);
      else out.push([b, unit(s.v[c]), 'linear']);
    }
    if (live) out[out.length - 1][2] = 'stepped';
    if (back) out.push(tails![c]);
    for (const k of l.keys) if (k[0] > end + LINK_BEAT_TOL) out.push(k);
    return out;
  });
}

/** A lane's keys before a beat, playing exactly as they did up to it, and the value it has there. */
function headOf(l: TakeLane, start: number): { keys: KfPoint[]; value: number } {
  const keys = l.keys.filter((k) => k[0] < start - LINK_BEAT_TOL) as KfPoint[];
  const value = l.keys.length ? sampleKeysSorted(l.keys as KfPoint[], start, l.smooth) : l.constant;
  const i = keys.length - 1;
  if (i >= 0 && l.keys.length > keys.length && l.keys[i + 1][0] > start + LINK_BEAT_TOL) {
    // cut inside a blend: its first half keeps its shape (on a copy of its key: the lane's own keys stay as they are)
    const half = [[...keys[i]], [...l.keys[i + 1]]] as KfPoint[];
    if (splitSegmentOneKey({ keys: half, smooth: l.smooth } as KfTrack, start)) keys[i] = half[0];
  }
  return { keys, value };
}

/** What a lane plays from a beat on, as a key there: its own (a cut's far side), or one on the curve, the rest of its shape with it. */
function tailOf(l: TakeLane, end: number): KfPoint {
  let i = l.keys.length;
  while (i && l.keys[i - 1][0] > end + LINK_BEAT_TOL) i--;
  const at = l.keys[i - 1];
  if (at && end - at[0] <= LINK_BEAT_TOL) { const k = [...at] as KfPoint; k[0] = end; return k; }
  const half = at && l.keys[i] ? [[...at], [...l.keys[i]]] as KfPoint[] : null;
  return (half && splitSegmentOneKey({ keys: half, smooth: l.smooth } as KfTrack, end))
    || [end, r3(l.keys.length ? sampleKeysSorted(l.keys as KfPoint[], end, l.smooth) : l.constant), 'linear'];
}

export interface ColorTake {
  label: string;
  what: string;
  lanes: KfTrack[];
  /** each lane's keys array as the take found it (cancel gives these back) */
  found: KfPoint[][];
  /** the arrays this pass is laid over */
  base: KfPoint[][];
  /** the arrays the take last put in the lanes: anything else there is someone else's edit */
  laid: KfPoint[][];
  /** this pass's samples; `near` the same with the older ones thinned, what is laid while it runs */
  samples: ColorSample[];
  near: ColorSample[];
  fresh: number;
  reach: number;
  keys: number;
  step: object | null;
  begun: boolean;
}

/** Ready to record into a parameter's color (or its alpha alone); null when it has no strip, no such lane, or is LOCKED. */
export function beginColorTake(groupId: string, alpha = false): ColorTake | null {
  const g = findGroup(groupId);
  if (!g || !E.A || !hasStrip(g)) return null;
  const a = alpha ? alphaLane(g) : null;
  if (alpha && !a) return null;
  const lanes = a ? [a] : colorLanes(g);
  if (refuseLocked(lanes, `record ${g.label || 'the color'}`)) return null;
  const now = lanes.map((t) => t.keys);
  return { label: g.label || 'color', what: alpha ? 'alpha' : 'color', lanes, found: now, base: now, laid: now, samples: [], near: [], fresh: 0, reach: 0, keys: 0, step: null, begun: false };
}

const laneOf = (t: ColorTake, i: number): TakeLane => ({ keys: t.base[i], smooth: t.lanes[i].smooth, constant: constantForTrack(t.lanes[i].id) ?? 0 });

function lay(t: ColorTake, samples: readonly ColorSample[], live: boolean, close = false): void {
  t.laid = layTake(t.lanes.map((_, i) => laneOf(t, i)), samples, live ? t.reach : samples[samples.length - 1].b, live, close);
  t.lanes.forEach((tr, i) => { tr.keys = t.laid[i]; });
}

/** The pass under way becomes keys: thinned, laid, and what the next one goes over. `close`: a loop's OUT ended it. */
function endPass(t: ColorTake, close = false): void {
  if (!t.samples.length) return;
  const few = thinSamples(t.samples, TAKE_TOL);
  const had = t.base[0].filter((k) => k[0] < r3(few[0].b) - LINK_BEAT_TOL).length;
  lay(t, few, false, close);
  t.keys += few.length + (t.laid[0].length > had + few.length && t.laid[0][had]?.[0] === t.laid[0][had + 1]?.[0] ? 1 : 0);
  t.base = t.laid;
  t.samples = []; t.near = []; t.fresh = 0;
}

/**
 * One sample at `beat`: the color now, written there at once. A beat well behind the last one — or `jumped`, a seek
 * forward — ends the pass and starts another. `reach`: how far the playhead has got, when that is past the beat heard.
 */
export function takeSample(t: ColorTake, beat: number, values: readonly number[], jumped = false, reach = beat): void {
  // lanes that went away (a project opened, an undo from elsewhere) are not written to
  if (!t.lanes.every((tr) => E.kfTracks.includes(tr))) return;
  if (!t.begun) { t.step = takeStep(`record ${t.what} · ${t.label}`); t.begun = true; }
  if (t.lanes.some((tr, i) => tr.keys !== t.laid[i])) {
    // someone else wrote these lanes (an MCP edit): theirs stand, and this goes on over them
    t.base = t.lanes.map((tr) => tr.keys);
    t.samples = []; t.near = []; t.fresh = 0;
  }
  const last = t.samples[t.samples.length - 1];
  if (last && (jumped || beat < last.b - PASS_BACK)) endPass(t);
  const prev = t.samples[t.samples.length - 1], before = t.samples[t.samples.length - 2];
  const b = prev ? Math.max(prev.b, beat) : beat;
  const s: ColorSample = { b, v: [...values] };
  const same = (x: ColorSample | undefined) => !!x && x.v.every((v, i) => v === s.v[i]);
  if (same(prev) && same(before)) prev!.b = b;                        // (held still: its end moves on — the one object in both lists)
  else {
    if (prev && before && !same(prev) && prev.v.every((v, i) => v === before.v[i]) && prev.b - before.b < REST_SEC / (E.A?.beatDur || 0.5)) {
      t.samples.pop(); t.near.pop();
    }
    t.samples.push(s); t.near.push(s);
    if (++t.fresh >= CHUNK) {
      // (the last two stay as they are: a color held from here moves the end of them)
      const tail = t.near.slice(-2), head = t.near.slice(0, -2);
      const from = Math.max(0, head.length - CHUNK);
      t.near = [...head.slice(0, from), ...thinSamples(head.slice(from), TAKE_TOL), ...tail];
      t.fresh = 0;
    }
  }
  t.reach = t.samples.length === 1 ? Math.max(b, reach) : Math.max(t.reach, b, reach);
  lay(t, t.near, true);
  markDirty();
}

/**
 * A loop went round between two samples: the pass goes up to its OUT with the color it had, where what follows the loop
 * takes over again, and the next one starts at its IN — not at the frames either side, with slivers of the old color.
 */
export function wrapTake(t: ColorTake, out: number, back: number, values: readonly number[]): void {
  const last = t.samples[t.samples.length - 1];
  if (last && out > last.b) takeSample(t, out, last.v);
  // (at the song's end, or a FILLER's, nothing follows)
  if (t.lanes.every((tr, i) => E.kfTracks.includes(tr) && tr.keys === t.laid[i])) endPass(t, out < (E.A?.totalBeats ?? 0) - LINK_BEAT_TOL);
  takeSample(t, back, values);
}

/** The take is let go: thinned into keys. Returns how many color keys it wrote (0: nothing was recorded, no step). */
export function endColorTake(t: ColorTake): number {
  if (!t.begun) return 0;
  endPass(t);
  bumpKeyframes();
  log('info', 'keyframes', `${t.label} · ${t.what} recorded: ${t.keys} key${t.keys === 1 ? '' : 's'} · Ctrl+Z takes the take back`);
  return t.keys;
}

/** The take never happened: the lanes hold the arrays it found, and its step is given back. True when it had recorded. */
export function cancelColorTake(t: ColorTake): boolean {
  if (!t.begun) return false;
  t.lanes.forEach((tr, i) => { if (tr.keys === t.laid[i]) tr.keys = t.found[i]; });
  t.begun = false;
  giveBack(t.step);
  markDirty();
  return true;
}
