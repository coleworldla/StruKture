/**
 * Captured plugin lanes → Signal Notes (pure).
 *
 * `laneCapture.ts` records an external analyzer's lanes (AudioSlice today)
 * against the song's timeline while it plays. This module turns that record
 * into notes the SIGNAL NOTES panel edits like any other:
 *
 *   hit lanes    one note per hit (merged within a few ms), velocity = strength
 *   level lanes  one note per stretch above a threshold (with hysteresis),
 *                velocity = the peak, the envelope baked into the note's curve
 *   pulse lanes  beats / downbeats as short ticks — off by default
 *
 * Every plugin lane lands on its own note lane (`AS·KICK HIT`, `AS·BASS`…),
 * created on demand; notes this converter made earlier on that lane are
 * replaced, hand-placed notes stay. The analyzer reports a hit a few tens of
 * milliseconds after the sound, so `estimateOffsetSec` measures that against
 * the song's own onset analysis and the caller subtracts it.
 */
import { secondsToBeat, type TempoRange } from './tempoMap';
import { snLegal } from './notes';
import { autoCurveFor } from './bands';
import type { KfPoint, SigNote, SnLane } from './state';

export type CapLaneKind = 'level' | 'hit' | 'pulse';
export interface CapLane { key: string; name: string; color: string; kind: CapLaneKind }
/** one recorded value: song seconds (as heard, before the offset), lane key, value 0..1 */
export interface CapEvent { t: number; key: string; v: number }
export interface Timing { beatDur: number; tempoMap?: TempoRange[]; totalBeats: number }

export interface ToNotesOptions {
  /** the analyzer's reporting delay, subtracted from every event time (s) of lanes without their own entry in `laneOffsets` */
  offsetSec: number;
  /** per lane key: that lane's own delay (s) — AudioSlice's kick detector can run ~100 ms behind its snare and mix detectors */
  laneOffsets?: Record<string, number>;
  hitMinStrength: number;
  hitDurBeats: number;
  /** hits of one lane closer than this merge into the strongest */
  mergeHitSec: number;
  levelThreshold: number;
  /** a level stretch ends when the value drops below this (hysteresis) */
  levelRelease: number;
  minSegmentSec: number;
  /** a level stretch longer than this is cut at its deepest dips (phrase-sized notes instead of one long one) */
  maxSegmentBeats: number;
  includeLevels: boolean;
  includePulses: boolean;
  skipKeys: string[];
  /** lane streams never converted: stereo position (pan / spread) is not an intensity */
  skipStreams: string[];
  lanePrefix: string;
}

export const TO_NOTES_DEFAULTS: ToNotesOptions = {
  offsetSec: 0, hitMinStrength: 0.05, hitDurBeats: 0.5, mergeHitSec: 0.06,
  levelThreshold: 0.2, levelRelease: 0.12, minSegmentSec: 0.15, maxSegmentBeats: 16,
  includeLevels: true, includePulses: false, skipKeys: ['is_music', 'bpm'], skipStreams: ['pan', 'spread'], lanePrefix: 'AS·',
};

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const r2 = (v: number) => Math.round(v * 100) / 100;

/**
 * How late the analyzer reports, from its hits against reference onset times
 * (the song's own KICK events): the median of hit − nearest reference over the
 * pairs closer than `maxDeltaSec`. `ok` is false with too few pairs to trust.
 */
export function estimateOffsetSec(hits: number[], refs: number[], maxDeltaSec = 0.15, minPairs = 8): { offsetSec: number; pairs: number; ok: boolean } {
  if (!hits.length || !refs.length) return { offsetSec: 0, pairs: 0, ok: false };
  const sorted = [...refs].sort((a, b) => a - b);
  const deltas: number[] = [];
  for (const h of hits) {
    // nearest reference by binary search
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < h) lo = mid + 1; else hi = mid; }
    let best = Infinity;
    for (const j of [lo - 1, lo]) if (j >= 0 && j < sorted.length && Math.abs(h - sorted[j]) < Math.abs(best)) best = h - sorted[j];
    if (Math.abs(best) <= maxDeltaSec) deltas.push(best);
  }
  if (deltas.length < minPairs) return { offsetSec: 0, pairs: deltas.length, ok: false };
  deltas.sort((a, b) => a - b);
  const mid = deltas.length >> 1;
  const median = deltas.length % 2 ? deltas[mid] : (deltas[mid - 1] + deltas[mid]) / 2;
  return { offsetSec: Math.round(median * 1000) / 1000, pairs: deltas.length, ok: true };
}

export interface OffsetRefs { KICK: number[]; SNARE: number[]; HAT: number[] }
export interface CaptureOffsets {
  /** lane key → its measured delay (s); lanes not listed are taken as heard */
  laneOffsets: Record<string, number>;
  measured: { lane: string; offsetSec: number; pairs: number }[];
  /** the lane that came closest to enough pairs when one did not make it */
  short: { lane: string; pairs: number } | null;
}

/**
 * Each hit lane's own reporting delay against the song's analysis: kick hits
 * against KICK, snare against SNARE, hihat against HAT. Per lane, because the
 * detectors differ — on a real track AudioSlice's kick onset ran ~100 ms behind
 * while its snare, hi-hat and mix onsets sat on the grid; one shared offset
 * would have pushed the on-time lanes early. Lanes without a reference (toms,
 * percussion, the mix, every level lane) keep the time they were heard at.
 */
export function estimateCaptureOffsets(events: CapEvent[], refs: OffsetRefs): CaptureOffsets {
  const hitsOf = (key: string) => events.filter((e) => e.v > 0 && e.key === key).map((e) => e.t);
  const out: CaptureOffsets = { laneOffsets: {}, measured: [], short: null };
  for (const [lane, ref] of [['kick.onset', refs.KICK], ['snare.onset', refs.SNARE], ['hihat.onset', refs.HAT]] as [string, number[]][]) {
    const est = estimateOffsetSec(hitsOf(lane), ref);
    if (est.ok) { out.laneOffsets[lane] = est.offsetSec; out.measured.push({ lane, offsetSec: est.offsetSec, pairs: est.pairs }); }
    else if (!out.short || est.pairs > out.short.pairs) out.short = { lane, pairs: est.pairs };
  }
  return out;
}

/**
 * A note length that ends before the next note on the lane: `full` when the
 * gap allows it, otherwise the gap floored to 1/16 beat (never under 1/8), so
 * dense hits shorten instead of being dropped for lack of room.
 */
export function fitDur(full: number, gapBeats: number): number {
  if (!(gapBeats < full)) return full;
  return Math.max(0.125, Math.floor(gapBeats * 16 + 1e-6) / 16);   // the epsilon keeps 0.2499999 a quarter
}

/** Hits of one lane closer than `gapSec` collapse into the strongest (keeps its time). */
export function mergeHits(hits: { t: number; v: number }[], gapSec: number): { t: number; v: number }[] {
  const out: { t: number; v: number }[] = [];
  for (const h of [...hits].sort((a, b) => a.t - b.t)) {
    const last = out[out.length - 1];
    if (last && h.t - last.t < gapSec) { if (h.v > last.v) { last.v = h.v; last.t = h.t; } continue; }
    out.push({ t: h.t, v: h.v });
  }
  return out;
}

export interface Segment { start: number; end: number; peak: number; peakT: number; env: [number, number][] }

/**
 * Stretches of a level lane above `thr`: a stretch opens at ≥ thr, closes when
 * the value drops below `release` (or the samples end), and is kept when it
 * lasts at least `minSec`. `env` holds the (t, v) samples inside it.
 */
export function levelSegments(samples: { t: number; v: number }[], thr: number, release: number, minSec: number): Segment[] {
  const out: Segment[] = [];
  let cur: Segment | null = null;
  const close = (endT: number) => {
    if (cur && endT - cur.start >= minSec) { cur.end = endT; out.push(cur); }
    cur = null;
  };
  for (const s of [...samples].sort((a, b) => a.t - b.t)) {
    if (!cur) {
      if (s.v >= thr) cur = { start: s.t, end: s.t, peak: s.v, peakT: s.t, env: [[s.t, s.v]] };
      continue;
    }
    if (s.v < release) { close(s.t); if (s.v >= thr) cur = { start: s.t, end: s.t, peak: s.v, peakT: s.t, env: [[s.t, s.v]] }; continue; }
    cur.env.push([s.t, s.v]);
    if (s.v > cur.peak) { cur.peak = s.v; cur.peakT = s.t; }
    cur.end = s.t;
  }
  if (cur) close(cur.end);
  return out;
}

function segmentOf(env: [number, number][], end: number): Segment {
  let peak = -1;
  let peakT = env[0][0];
  for (const [t, v] of env) if (v > peak) { peak = v; peakT = t; }
  return { start: env[0][0], end, peak, peakT, env };
}

/**
 * Stretches longer than `maxSec` are cut at their deepest dip — the lowest
 * sample in the second half of each `maxSec` window — so a bass line that never
 * drops out becomes phrase-sized notes rather than one note the length of the
 * song. Each piece ends where the next begins.
 */
export function splitLongSegments(segs: Segment[], maxSec: number): Segment[] {
  if (!(maxSec > 0)) return segs;
  const out: Segment[] = [];
  for (const seg of segs) {
    let env = seg.env.length ? seg.env : [[seg.start, seg.peak] as [number, number]];
    let start = env[0][0];
    while (seg.end - start > maxSec && env.length > 2) {
      let cut = -1;
      let low = Infinity;
      for (let i = 1; i < env.length; i++) {
        const t = env[i][0];
        if (t < start + maxSec / 2) continue;
        if (t > start + maxSec) break;
        if (env[i][1] < low) { low = env[i][1]; cut = i; }
      }
      if (cut < 1) cut = env.findIndex((p) => p[0] > start + maxSec);   // sparse samples: cut at the first one past the window
      if (cut < 1) break;
      out.push(segmentOf(env.slice(0, cut), env[cut][0]));
      env = env.slice(cut);
      start = env[0][0];
    }
    out.push(segmentOf(env, seg.end));
  }
  return out;
}

/** The segment's envelope as a note curve: up to `maxPoints` points on 0..1, values relative to the peak. */
export function envelopeKf(seg: Segment, maxPoints = 12): KfPoint[] {
  const span = Math.max(1e-6, seg.end - seg.start);
  const peak = Math.max(1e-6, seg.peak);
  const env = seg.env.length ? seg.env : [[seg.start, seg.peak] as [number, number]];
  const n = Math.min(maxPoints, Math.max(2, env.length));
  const pts: KfPoint[] = [];
  for (let i = 0; i < n; i++) {
    const x = n === 1 ? 0 : i / (n - 1);
    const t = seg.start + x * span;
    // nearest sample at or before t
    let v = env[0][1];
    for (const [et, ev] of env) { if (et <= t + 1e-9) v = ev; else break; }
    pts.push([Math.round(x * 1000) / 1000, clamp(v / peak, 0, 1)]);
  }
  // the sampled points rarely land on the peak sample: rescale so the curve reaches 1 (the note's velocity carries the level)
  const top = Math.max(1e-6, ...pts.map((p) => p[1]));
  return pts.map(([x, v]) => [x, Math.round((v / top) * 100) / 100] as KfPoint);
}

export function laneTitle(prefix: string, name: string): string {
  return `${prefix}${name.toUpperCase()}`;
}

export interface ConvertResult {
  notes: SigNote[];
  /** the lane list after the conversion (new lanes appended) */
  lanes: SnLane[];
  made: number;
  skipped: number;
  lanesAdded: number;
  perLane: Record<string, number>;
}

let seq = 0;
const defaultId = () => `as${Date.now().toString(36)}${(seq++).toString(36)}`;

/**
 * Convert a capture to notes. `existing.notes` / `existing.lanes` are not
 * mutated; the result carries the full new lists. Lanes come in plugin order,
 * notes never overlap on a lane (`snLegal`), and a note whose legal slot is
 * more than its length away from where it belongs is skipped rather than
 * placed wrongly.
 */
export function captureToNotes(events: CapEvent[], lanes: CapLane[], A: Timing, existing: { notes: SigNote[]; lanes: SnLane[] }, options: Partial<ToNotesOptions> = {}, newId: () => string = defaultId): ConvertResult {
  const o = { ...TO_NOTES_DEFAULTS, ...options };
  const tb = A.totalBeats;
  const outLanes: SnLane[] = existing.lanes.map((l) => ({ ...l }));
  let notes: SigNote[] = existing.notes.map((n) => ({ ...n }));
  const byKey = new Map<string, CapEvent[]>();
  for (const e of events) { let arr = byKey.get(e.key); if (!arr) { arr = []; byKey.set(e.key, arr); } arr.push(e); }
  const perLane: Record<string, number> = {};
  let made = 0;
  let skipped = 0;
  let lanesAdded = 0;

  const laneIndexFor = (lane: CapLane): number => {
    const title = laneTitle(o.lanePrefix, lane.name);
    let idx = outLanes.findIndex((l) => l.name.toLowerCase() === title.toLowerCase());
    if (idx < 0) { outLanes.push({ name: title, color: lane.color }); idx = outLanes.length - 1; lanesAdded++; }
    return idx;
  };
  // `laneNotes` holds just this lane's notes so the legal-slot search stays O(lane) per note, not O(all notes)
  const place = (idx: number, laneNotes: SigNote[], wantBeat: number, durB: number, label: string, velocity: number, curve: string, kf?: KfPoint[]): boolean => {
    if (wantBeat < 0 || wantBeat >= tb) { skipped++; return false; }
    const dur = Math.min(durB, Math.max(0.25, tb - wantBeat));
    const start = snLegal(idx, '', wantBeat, dur, laneNotes, tb);
    if (Math.abs(start - wantBeat) > dur) { skipped++; return false; }
    const nn: SigNote = { id: newId(), lane: idx, start: Math.round(start * 1000) / 1000, dur: Math.round(dur * 1000) / 1000, label, velocity: r2(clamp(velocity, 0.15, 1)), curve, auto: true };
    if (kf && kf.length > 1) nn.kf = kf;
    notes.push(nn);
    laneNotes.push(nn);
    made++;
    return true;
  };

  const offsetOf = (lane: CapLane): number => o.laneOffsets?.[lane.key] ?? o.offsetSec;
  const skipLane = (lane: CapLane): boolean =>
    o.skipKeys.includes(lane.key)
    || o.skipStreams.some((s) => lane.key.endsWith(`.${s}`))
    || (lane.kind === 'level' && !o.includeLevels)
    || (lane.kind === 'pulse' && !o.includePulses);

  for (const lane of lanes) {
    if (skipLane(lane)) {
      // a lane that is out this time (pan / spread, pulses off): the converter's earlier notes on it go too; the lane itself stays
      const title = laneTitle(o.lanePrefix, lane.name);
      const idx = outLanes.findIndex((l) => l.name.toLowerCase() === title.toLowerCase());
      if (idx >= 0) notes = notes.filter((n) => !(n.lane === idx && n.auto));
      continue;
    }
    const evts = byKey.get(lane.key);
    if (!evts || !evts.length) continue;
    const idx = laneIndexFor(lane);
    // this converter's earlier notes on the lane go; hand-placed notes (no auto flag) stay
    notes = notes.filter((n) => !(n.lane === idx && n.auto));
    const laneNotes = notes.filter((n) => n.lane === idx);
    const title = outLanes[idx].name;
    let count = 0;

    if (lane.kind === 'hit' || lane.kind === 'pulse') {
      // hits closer than the merge gap (60 ms, or an eighth of a beat when that is longer) are one hit
      const mergeSec = lane.kind === 'pulse' ? 0.05 : Math.max(o.mergeHitSec, 0.125 * A.beatDur);
      const off = offsetOf(lane);
      const hits = mergeHits(evts.filter((e) => e.v > 0 && (lane.kind === 'pulse' || e.v >= o.hitMinStrength)).map((e) => ({ t: e.t - off, v: e.v })), mergeSec);
      const beats = hits.map((h) => secondsToBeat(A, Math.max(0, h.t)));
      hits.forEach((h, i) => {
        if (h.t < 0) { skipped++; return; }
        const want = beats[i];
        const full = lane.kind === 'pulse' ? 0.25 : o.hitDurBeats;
        const durB = fitDur(full, i + 1 < beats.length ? beats[i + 1] - want : Infinity);
        if (place(idx, laneNotes, want, durB, `${lane.name} ${i + 1}`, lane.kind === 'pulse' ? 1 : h.v, lane.kind === 'pulse' ? 'pulse' : 'hit')) count++;
      });
    } else {
      const thr = lane.key.endsWith('.pitch') ? Math.min(o.levelThreshold, 0.05) : o.levelThreshold;
      const release = Math.min(thr, o.levelRelease);
      const off = offsetOf(lane);
      const segs = splitLongSegments(levelSegments(evts.map((e) => ({ t: e.t - off, v: e.v })), thr, release, o.minSegmentSec), o.maxSegmentBeats * A.beatDur);
      const starts = segs.map((seg) => secondsToBeat(A, Math.max(0, seg.start)));
      segs.forEach((seg, i) => {
        if (seg.end <= 0) { skipped++; return; }
        const b0 = starts[i];
        const b1 = secondsToBeat(A, seg.end);
        const sus = b1 - b0;
        let durB = clamp(Math.round(sus * 2) / 2, 0.5, Math.max(0.5, o.maxSegmentBeats));
        if (i + 1 < segs.length) durB = fitDur(durB, starts[i + 1] - b0);
        const rise = secondsToBeat(A, Math.max(0, seg.peakT)) - b0;
        if (place(idx, laneNotes, b0, durB, `${lane.name} ${i + 1}`, seg.peak, autoCurveFor(rise, durB, sus), envelopeKf(seg))) count++;
      });
    }
    perLane[title] = count;
  }
  return { notes, lanes: outLanes, made, skipped, lanesAdded, perLane };
}
