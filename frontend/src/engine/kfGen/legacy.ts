/**
 * The GENERATOR's first shapes, exactly as they always were: the eight tempo-locked waves, the
 * envelope per drum hit (and per sung word), and the CURVE LAB behaviour sampler. Moved here from
 * generator.ts unchanged so the gallery (engine/kfGen) can run them without importing the app —
 * generator.ts re-exports every name, so nothing that used them notices.
 */
import { beatToSeconds, secondsToBeat, type TempoRange } from '../tempoMap';
import { FPS, type Analysis, type EventKind } from '../analysis';
import type { KfPoint } from '../state';

export interface GenRange { from: number; to: number }

/** What turns beats into song seconds: an analysis, or anything with its beat length and tempo map. */
export interface GenTiming { beatDur: number; tempoMap?: TempoRange[] }

export type Wave = 'sine' | 'square' | 'saw' | 'triangle' | 'pulse' | 'random' | 'bounce' | 'step';
export const WAVES: [Wave, string][] = [['sine', 'SINE'], ['square', 'SQUARE'], ['saw', 'SAW'], ['triangle', 'TRIANGLE'], ['pulse', 'PULSE'], ['random', 'RANDOM'], ['bounce', 'BOUNCE'], ['step', 'STEP']];

export interface ShapeSpec {
  wave: Wave;
  /** beats per cycle (0.25 – 64) */
  cycleBeats: number;
  min: number;
  max: number;
  /** 0–1 of a cycle */
  phase: number;
  /** pulse: high fraction of the cycle */
  pulseWidth: number;
  /** step / random: values per cycle */
  steps: number;
  seed: number;
}

export interface DrumSpec {
  source: EventKind | 'ALL';
  /** beats before the hit to rise from min */
  attack: number;
  /** beats held at max */
  hold: number;
  /** beats to fall back to min */
  release: number;
  min: number;
  max: number;
  /** scale the peak by the hit's intensity */
  byIntensity: boolean;
}

export const DEFAULT_SHAPE = (): ShapeSpec => ({ wave: 'sine', cycleBeats: 4, min: 0, max: 1, phase: 0, pulseWidth: 0.25, steps: 4, seed: 1 });
export const DEFAULT_DRUMS = (): DrumSpec => ({ source: 'KICK', attack: 0, hold: 0.25, release: 1, min: 0, max: 1, byIntensity: true });

// ---------- shapes ----------

/** Deterministic 0–1 noise for step `i` of `seed` (same seed → same random shape on every apply). */
export function noise(seed: number, i: number): number {
  let h = (Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(i | 0, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

/** Raw 0–1 shape value at cycle position `u` (0–1) — before min/max mapping. */
export function waveValue(spec: ShapeSpec, u: number, cycleIndex = 0): number {
  const p = ((u % 1) + 1) % 1;
  switch (spec.wave) {
    case 'sine': return 0.5 - 0.5 * Math.cos(p * Math.PI * 2);
    case 'square': return p < 0.5 ? 1 : 0;
    case 'saw': return p;
    case 'triangle': return p < 0.5 ? p * 2 : 2 - p * 2;
    case 'pulse': return p < Math.max(0.02, Math.min(0.98, spec.pulseWidth)) ? 1 : 0;
    case 'bounce': { const t = p; return Math.abs(Math.sin(t * Math.PI)) * (1 - t) + (1 - Math.pow(1 - t, 2)) * 0.15; }
    case 'step': { const n = Math.max(1, Math.round(spec.steps)); const i = Math.floor(p * n); return n === 1 ? 1 : i / (n - 1); }
    case 'random': { const n = Math.max(1, Math.round(spec.steps)); const i = Math.floor(p * n); return noise(spec.seed, cycleIndex * 1000 + i); }
    default: return 0;
  }
}

const map01 = (v: number, lo: number, hi: number) => Math.round((lo + (hi - lo) * Math.max(0, Math.min(1, v))) * 1000) / 1000;
const r3 = (b: number) => Math.round(b * 1000) / 1000;

/**
 * Keys for a shape over `[from, to)` beats. Continuous shapes are sampled a
 * few times per cycle with smooth / linear interpolation; stepped shapes get
 * one stepped key per level plus a closing key so they hold their last value.
 */
export function shapeKeys(spec: ShapeSpec, range: GenRange): KfPoint[] {
  const out: KfPoint[] = [];
  const from = Math.min(range.from, range.to);
  const to = Math.max(range.from, range.to);
  const cyc = Math.max(0.125, spec.cycleBeats);
  if (to - from <= 0) return out;
  const stepped = spec.wave === 'square' || spec.wave === 'pulse' || spec.wave === 'step' || spec.wave === 'random';
  const push = (b: number, u: number, ci: number, mode?: string) => {
    const v = map01(waveValue(spec, u, ci), spec.min, spec.max);
    out.push(mode ? [r3(b), v, mode] : [r3(b), v]);
  };
  if (stepped) {
    const n = spec.wave === 'square' ? 2 : spec.wave === 'pulse' ? 2 : Math.max(1, Math.round(spec.steps));
    for (let b = from, ci = 0; b < to - 1e-6; b += cyc, ci++) {
      for (let i = 0; i < n; i++) {
        let u = spec.wave === 'pulse' ? (i === 0 ? 0 : Math.max(0.02, Math.min(0.98, spec.pulseWidth))) : i / n;
        const bb = b + u * cyc;
        if (bb >= to) break;
        u = (u + spec.phase) % 1;
        push(bb, u, ci, 'stepped');
      }
    }
    // closing key holds the value that is live at the end of the range
    const lastCi = Math.floor((to - from - 1e-6) / cyc);
    push(to, (((to - from) / cyc) + spec.phase) % 1, lastCi, 'stepped');
    return dedupe(out);
  }
  const per = spec.wave === 'sine' ? 8 : spec.wave === 'bounce' ? 12 : spec.wave === 'saw' ? 2 : 4;
  const mode = spec.wave === 'sine' ? 'smooth' : 'linear';
  for (let b = from, ci = 0; b < to - 1e-6; b += cyc, ci++) {
    for (let i = 0; i < per; i++) {
      const bb = b + (i / per) * cyc;
      if (bb >= to) break;
      if (spec.wave === 'saw' && i === 0 && ci > 0) push(bb - 0.001, 1 - 1e-9 + spec.phase, ci - 1, 'linear'); // ramp top just before the reset
      push(bb, i / per + spec.phase, ci, mode);
    }
  }
  push(to, ((to - from) / cyc + spec.phase) % 1, Math.floor((to - from - 1e-6) / cyc), mode);
  return dedupe(out);
}

/** Sort, and keep one key per beat (the last one written there). */
export function dedupe(keys: KfPoint[]): KfPoint[] {
  keys.sort((a, b) => a[0] - b[0]);
  const out: KfPoint[] = [];
  for (const k of keys) { const last = out[out.length - 1]; if (last && Math.abs(last[0] - k[0]) < 1e-6) out[out.length - 1] = k; else out.push(k); }
  return out;
}

// ---------- drums ----------

/** Envelope-per-hit keys for the analysed drums in `[from, to)` beats. */
export function drumKeys(A: Analysis, spec: DrumSpec, range: GenRange): KfPoint[] {
  const from = Math.min(range.from, range.to);
  const to = Math.max(range.from, range.to);
  const kinds: EventKind[] = spec.source === 'ALL' ? ['KICK', 'SNARE', 'HAT'] : [spec.source];
  const hits = kinds.flatMap((k) => A.events[k].map((e) => ({ b: secondsToBeat(A, e.t), i: e.intensity }))).filter((h) => h.b >= from && h.b < to).sort((a, b) => a.b - b.b);
  if (!hits.length) return [];
  const att = Math.max(0, spec.attack);
  const hold = Math.max(0, spec.hold);
  const rel = Math.max(0.05, spec.release);
  const peakOf = (i: number) => spec.min + (spec.max - spec.min) * (spec.byIntensity ? Math.max(0.15, Math.min(1, i)) : 1);
  // envelope = max over hits, sampled finely then compressed to keys
  const env = (b: number) => {
    let v = spec.min;
    for (const h of hits) {
      const pk = peakOf(h.i);
      let e = spec.min;
      if (att > 0 && b >= h.b - att && b < h.b) e = spec.min + (pk - spec.min) * ((b - (h.b - att)) / att);
      else if (b >= h.b && b < h.b + hold) e = pk;
      else if (b >= h.b + hold && b < h.b + hold + rel) e = pk + (spec.min - pk) * ((b - h.b - hold) / rel);
      if (e > v) v = e;
    }
    return v;
  };
  // sample a 1/16-beat grid plus every envelope corner (attack start, hit, hold end, release end) so peaks land exactly on the hits
  const step = 1 / 16;
  const beats = new Set<number>();
  for (let b = from; b <= to + 1e-9; b += step) beats.add(r3(Math.min(b, to)));
  beats.add(r3(to));   // the grid always ends ON the range's end (from off the 1/16 grid it stopped short of it)
  for (const h of hits) for (const c of [h.b - att, h.b, h.b + hold, h.b + hold + rel]) if (c >= from && c <= to) beats.add(r3(c));
  const pts: KfPoint[] = [...beats].sort((a, b) => a - b).map((b) => [b, Math.round(env(b) * 1000) / 1000, 'linear'] as KfPoint);
  return compress(pts);
}

/** Drop points that sit on the straight line between their neighbours (keeps corners). */
export function compress(pts: KfPoint[], tol = 0.004): KfPoint[] {
  if (pts.length <= 2) return pts;
  const out: KfPoint[] = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = out[out.length - 1];
    const b = pts[i];
    const c = pts[i + 1];
    const t = (b[0] - a[0]) / Math.max(1e-9, c[0] - a[0]);
    const lin = a[1] + (c[1] - a[1]) * t;
    if (Math.abs(lin - b[1]) > tol) out.push(b);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/** An envelope per sung word (drum shaping: attack / hold / release), from the words' song times. */
export function wordEnvelopeKeys(words: readonly { s: number; e: number; p?: number }[], spec: DrumSpec, range: GenRange, timing: number | GenTiming): KfPoint[] {
  const fake = { events: { KICK: words.map((w) => ({ t: w.s, dur: Math.max(0.05, w.e - w.s), intensity: w.p ?? 1, curve: [] })), SNARE: [], HAT: [] }, ...(typeof timing === 'number' ? { beatDur: timing } : { beatDur: timing.beatDur, tempoMap: timing.tempoMap }) } as unknown as Analysis;
  return drumKeys(fake, { ...spec, source: 'KICK' }, range);
}

/**
 * Keys for a curve at analysis FPS over `[from, to]` beats: every frame in the range is sampled,
 * mapped into min–max and compressed to its corners (`detail` = the tolerance), so pulses keep their
 * peaks and flat stretches cost one key. Stepped (a step sequence) or linear. What BEHAVIOR bakes.
 */
export function frameCurveKeys(A: GenTiming, curve: Float32Array, spec: { min: number; max: number; detail: number }, range: GenRange, stepped: boolean): KfPoint[] {
  const from = Math.min(range.from, range.to);
  const to = Math.max(range.from, range.to);
  if (to - from <= 0 || !curve.length) return [];
  const mode = stepped ? 'stepped' : 'linear';
  const lo = Math.min(spec.min, spec.max);
  const hi = Math.max(spec.min, spec.max);
  const at = (b: number) => { const v = curve[Math.max(0, Math.min(curve.length - 1, Math.round(beatToSeconds(A, b) * FPS)))]; return Math.round((lo + (hi - lo) * Math.max(0, Math.min(1, v))) * 1000) / 1000; };
  const pts: KfPoint[] = [[r3(from), at(from), mode]];
  const i0 = Math.floor(beatToSeconds(A, from) * FPS) + 1;
  const i1 = Math.ceil(beatToSeconds(A, to) * FPS) - 1;
  for (let i = i0; i <= i1; i++) { const b = secondsToBeat(A, i / FPS); if (b > from && b < to) pts.push([r3(b), at(b), mode]); }
  pts.push([r3(to), at(to), mode]);
  return compress(dedupe(pts), Math.max(0.0005, spec.detail));
}
