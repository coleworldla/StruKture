/**
 * A CURVE LAB shape as something that can travel: dragged onto a KEYFRAMES lane or the GENERATOR,
 * or picked from a palette. The payload is SNAPSHOTTED when it is taken (a BEZIER's handles, a
 * CUSTOM / manual envelope's points), so what lands is what the tile showed at that moment — never
 * what CURVE LAB's lane happens to say later.
 *
 * Pure: it reads only curveMath.ts' tables (never curves.ts, which reaches the stores, the log and the live
 * state — engine/kfGen's WAVES › CURVE runs this, and it once reached all of that through here [0.23.1]).
 * Nothing here writes a key.
 */
import { bezY, clamp01, EASINGS, presetVal, sampleShape, snCurveVal, type CurvePreset } from './curveMath';
import type { NamedMode } from './parameterEvaluation';
import type { KfPoint } from './state';

export type CurvePayload =
  /** an AHEasing entry by name (easeInCubic …) — never BEZIER / CUSTOM, which travel as their own kinds */
  | { kind: 'easing'; name: string }
  /** a recipe (Punch, Breath …) or a note shape (pluck, snap …): curves.ts SHAPES / RECIPES */
  | { kind: 'recipe'; name: string }
  | { kind: 'bezier'; name: string; bez: [number, number, number, number] }
  /** points 0–1 × 0–1 with their modes (CUSTOM, a manual envelope, the shape editor's current curve) */
  | { kind: 'points'; name: string; pts: KfPoint[] }
  /** a ★ user preset */
  | { kind: 'preset'; preset: CurvePreset }
  /** a CURVE LAB behaviour of an analysis lane: baked by the drop target over a span, not a 0–1 shape */
  | { kind: 'behavior'; lane: string };

/**
 * What a shape does over its span:
 *  - 'rise' / 'fall': a transition from one value to another (its PROGRESS is what is used);
 *  - 'envelope': leaves from a value and comes back near it (a hit, a breath) — stamped from a base to a peak;
 *  - 'shape': anything else (a strobe, a hold) — stamped, 0–1 mapped onto base…peak.
 */
export type CurveClass = 'rise' | 'fall' | 'envelope' | 'shape';

const CLASS_OF_RECIPE: Record<string, CurveClass> = {
  ramp: 'rise', slow: 'rise', 'Section Rise': 'rise',
  'Ramp Down': 'fall',
  // an attack that decays starts at its peak: a hit, not a fall — dropped, it comes back to the lane [0.25.1]
  hit: 'envelope', snap: 'envelope',
  pluck: 'envelope', pulse: 'envelope', bounce: 'envelope', Punch: 'envelope', 'Soft Pluck': 'envelope', Breath: 'envelope', 'Bass Bloom': 'envelope',
  hold: 'shape', Strobe: 'shape',
};

/** The name to show for a payload (tile, ghost, log). */
export function curveName(p: CurvePayload): string {
  if (p.kind === 'preset') return `★ ${p.preset.name}`;
  if (p.kind === 'behavior') return `${p.lane} behaviour`;
  if (p.kind === 'easing') return p.name.replace(/^ease/, '');
  return p.name;
}

/**
 * The shape as a function of u (0–1 through the span) → 0–1, clamped (Back and Elastic overshoot:
 * a lane cannot leave 0–1, the export refuses it). Easings are the raw AHEasing functions (not the
 * 0.92-scaled note-curve versions). Null for a behaviour, which is not a 0–1 shape.
 */
export function curveFn(p: CurvePayload): ((u: number) => number) | null {
  switch (p.kind) {
    case 'easing': {
      const e = EASINGS.find((x) => x.name === p.name);
      return e?.fn ? (u) => clamp01(e.fn!(clamp01(u))) : null;
    }
    case 'recipe': return (u) => clamp01(snCurveVal(p.name, u));
    case 'bezier': { const [a, b, c, d] = p.bez; return (u) => bezY(u, a, b, c, d); }
    case 'points': { const pts = p.pts.map((k) => [...k] as KfPoint); return (u) => clamp01(sampleShape(pts, clamp01(u))); }
    case 'preset': { const pr = p.preset; return (u) => clamp01(presetVal(pr, clamp01(u))); }
    case 'behavior': return null;
  }
}

/** Whether a shape never rises above where it starts (within 0.02), read at 64 points. */
function startsAtPeak(f: (u: number) => number, a: number): boolean {
  for (let i = 1; i <= 64; i++) if (f(i / 64) > a + 0.02) return false;
  return true;
}

/** Built-ins by table (their names say what they are); ★ presets and point shapes by what their ends do — a note ★ preset that starts at its peak is a hit. */
export function curveClass(p: CurvePayload): CurveClass {
  if (p.kind === 'easing' || p.kind === 'bezier') return 'rise';
  if (p.kind === 'recipe' && CLASS_OF_RECIPE[p.name]) return CLASS_OF_RECIPE[p.name];
  const f = curveFn(p);
  if (!f) return 'shape';
  const a = f(0), b = f(1);
  // a note ★ preset is a note's curve: one that starts at its peak and falls away is an attack that decays — a hit
  // (Cole's 'hit edit': 1, 0.32, 0.93, 0), not a fall to hold at [0.25.1]
  if (p.kind === 'preset' && p.preset.kind === 'note' && a - b > 0.25 && startsAtPeak(f, a)) return 'envelope';
  if (b - a > 0.5) return 'rise';
  if (a - b > 0.5) return 'fall';
  if (Math.abs(a - b) < 0.25) return 'envelope';
  return 'shape';
}

/**
 * A transition's PROGRESS at u: 0 at its start, 1 at its end, whichever way it runs (a fall's
 * progress rises too). What a segment dropped on takes: its own two values, this shape between them.
 * Null for an envelope or a shape (they have no start-to-end to follow).
 */
export function curveProgress(p: CurvePayload): ((u: number) => number) | null {
  const f = curveFn(p);
  const cls = curveClass(p);
  if (!f || (cls !== 'rise' && cls !== 'fall')) return null;
  const a = f(0), b = f(1);
  if (Math.abs(b - a) < 1e-9) return null;
  return (u) => (f(u) - a) / (b - a);
}

/**
 * The keyframe interpolation that IS this transition, exactly — so a drop onto a segment can set
 * its mode instead of writing keys: linear, ease-in (u³), ease-out (1 − (1 − u)³) and smooth
 * (smoothstep = the Section Rise recipe). Null for anything else (it is baked into keys). A writer of the registry's
 * NAMES — its type says so [0.26.0].
 */
export function nativeMode(p: CurvePayload): NamedMode | null {
  if (p.kind === 'easing') {
    if (p.name === 'linear') return 'linear';
    if (p.name === 'easeInCubic') return 'easein';
    if (p.name === 'easeOutCubic') return 'easeout';
    return null;
  }
  if (p.kind === 'recipe') {
    if (p.name === 'Section Rise') return 'smooth';
    if (p.name === 'ramp') return 'linear';
  }
  return null;
}
