/**
 * The curve maths — the prototype's `snCurveVal`, the AHEasing port, bezier, `sampleShape`, the recipe and note
 * shapes, a lane easing's value (`ease`) and a ★ preset's (`presetVal`, `bakeFrom`) — with nothing else.
 *
 * PURE: at run time it imports the mode registry (parameterEvaluation, itself pure) and nothing else, and reads no
 * store, no DOM, no `E`. engine/kfGen and a worker can take it [0.23.1]: it lived in curves.ts, which reaches zustand,
 * the log, localStorage and the live state, and the GENERATOR's registry reached all of that through it (waves.ts via
 * curveTypes.ts, audio.ts directly) — the first worker to run a generator would have failed the release build as
 * 0.22.9's aligner did. curves.ts re-exports everything here, so every other import stays as it was.
 * engine/workerPurity.test.ts pins it.
 */
import { namedMode } from './parameterEvaluation';
import type { KfPoint, LaneCfg } from './state';

export const RECIPES = ['Punch', 'Soft Pluck', 'Breath', 'Strobe', 'Bass Bloom', 'Section Rise', 'Ramp Down'] as const;

/** The 26 note curve presets, in inspector order. */
export const SN_CURVES = [
  'pluck', 'snap', 'ramp', 'pulse', 'hit', 'slow', 'bounce', 'hold',
  'Punch', 'Soft Pluck', 'Breath', 'Strobe', 'Bass Bloom', 'Section Rise', 'Ramp Down',
  'In Sine', 'Out Sine', 'In Out Sine', 'In Cubic', 'Out Cubic', 'In Out Cubic', 'In Expo', 'Out Expo',
  'Out Elastic', 'Out Bounce', 'In Out Bounce',
] as const;

export const BEHAVIORS = ['Envelope Follow', 'Beat Pulse', 'Transient Pulse', 'Section Ramp', 'Marker Ramp', 'Step Sequence', 'Manual Envelope'] as const;

export interface Easing { name: string; fn: ((p: number) => number) | null }

/** AHEasing port — 31 presets, same names/order as scripts/curve_eval.py PRESET_NAMES, then BEZIER and CUSTOM. */
export const EASINGS: Easing[] = (() => {
  const { sqrt, pow, sin, cos, PI } = Math;
  const H = PI / 2;
  function bOut(p: number) {
    if (p < 4 / 11) return (121 * p * p) / 16;
    if (p < 8 / 11) return (363 / 40) * p * p - (99 / 10) * p + 17 / 5;
    if (p < 9 / 10) return (4356 / 361) * p * p - (35442 / 1805) * p + 16061 / 1805;
    return (54 / 5) * p * p - (513 / 25) * p + 268 / 25;
  }
  function bIn(p: number) { return 1 - bOut(1 - p); }
  const F: Record<string, (p: number) => number> = {
    linear: (p) => p,
    easeInQuad: (p) => p * p, easeOutQuad: (p) => -(p * (p - 2)), easeInOutQuad: (p) => (p < 0.5 ? 2 * p * p : -2 * p * p + 4 * p - 1),
    easeInCubic: (p) => p * p * p, easeOutCubic: (p) => { const f = p - 1; return f * f * f + 1; }, easeInOutCubic: (p) => { if (p < 0.5) return 4 * p * p * p; const f = 2 * p - 2; return 0.5 * f * f * f + 1; },
    easeInQuart: (p) => p * p * p * p, easeOutQuart: (p) => { const f = p - 1; return f * f * f * (1 - p) + 1; }, easeInOutQuart: (p) => { if (p < 0.5) return 8 * p * p * p * p; const f = p - 1; return -8 * f * f * f * f + 1; },
    easeInQuint: (p) => p * p * p * p * p, easeOutQuint: (p) => { const f = p - 1; return f * f * f * f * f + 1; }, easeInOutQuint: (p) => { if (p < 0.5) return 16 * p * p * p * p * p; const f = 2 * p - 2; return 0.5 * f * f * f * f * f + 1; },
    easeInSine: (p) => sin((p - 1) * H) + 1, easeOutSine: (p) => sin(p * H), easeInOutSine: (p) => 0.5 * (1 - cos(p * PI)),
    easeInCirc: (p) => 1 - sqrt(1 - p * p), easeOutCirc: (p) => sqrt((2 - p) * p), easeInOutCirc: (p) => (p < 0.5 ? 0.5 * (1 - sqrt(1 - 4 * p * p)) : 0.5 * (sqrt(-(2 * p - 3) * (2 * p - 1)) + 1)),
    easeInExpo: (p) => (p === 0 ? p : pow(2, 10 * (p - 1))), easeOutExpo: (p) => (p === 1 ? p : 1 - pow(2, -10 * p)), easeInOutExpo: (p) => { if (p === 0 || p === 1) return p; if (p < 0.5) return 0.5 * pow(2, 20 * p - 10); return -0.5 * pow(2, -20 * p + 10) + 1; },
    easeInElastic: (p) => sin(13 * H * p) * pow(2, 10 * (p - 1)), easeOutElastic: (p) => sin(-13 * H * (p + 1)) * pow(2, -10 * p) + 1,
    easeInOutElastic: (p) => (p < 0.5 ? 0.5 * sin(13 * H * 2 * p) * pow(2, 10 * (2 * p - 1)) : 0.5 * (sin(-13 * H * (2 * p - 1 + 1)) * pow(2, -10 * (2 * p - 1)) + 2)),
    easeInBack: (p) => p * p * p - p * sin(p * PI), easeOutBack: (p) => { const f = 1 - p; return 1 - (f * f * f - f * sin(f * PI)); },
    easeInOutBack: (p) => { if (p < 0.5) { const f = 2 * p; return 0.5 * (f * f * f - f * sin(f * PI)); } const f = 1 - (2 * p - 1); return 0.5 * (1 - (f * f * f - f * sin(f * PI))) + 0.5; },
    easeInBounce: bIn, easeOutBounce: bOut, easeInOutBounce: (p) => (p < 0.5 ? 0.5 * bIn(p * 2) : 0.5 * bOut(p * 2 - 1) + 0.5),
  };
  const list: Easing[] = Object.keys(F).map((n) => ({ name: n, fn: F[n] }));
  list.push({ name: 'BEZIER', fn: null }, { name: 'CUSTOM', fn: null });
  return list;
})();

export function clamp01(v: number): number { return Math.max(0, Math.min(1, v)); }

/** CSS cubic-bezier x→y by bisection (28 iterations). */
export function bezY(x: number, c0x: number, c0y: number, c1x: number, c1y: number): number {
  x = clamp01(x);
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bx = (t: number) => 3 * (1 - t) * (1 - t) * t * c0x + 3 * (1 - t) * t * t * c1x + t * t * t;
  const by = (t: number) => 3 * (1 - t) * (1 - t) * t * c0y + 3 * (1 - t) * t * t * c1y + t * t * t;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 28; i++) { const m = (lo + hi) / 2; if (bx(m) < x) lo = m; else hi = m; }
  return clamp01(by((lo + hi) / 2));
}

/**
 * Sample a `[[t,v,mode]]` shape; mode on the segment start — one of the registry's NAMED modes (linear | smooth |
 * stepped | easein | easeout), read by name [0.26.0]: a bend (or any other string) plays straight here, as it always
 * did — no point of a SIGNAL NOTE or a CURVE LAB shape carries one. The three expressions and the divisor stay inline
 * (`(d || 1e-6)`, not segmentValueAt's `Math.max(1e-6, d)`): the note shapes play bit for bit as before.
 */
export function sampleShape(pts: KfPoint[] | null | undefined, x: number): number {
  if (!pts || !pts.length) return 0;
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (x <= pts[i][0]) {
      const p0 = pts[i - 1];
      const p1 = pts[i];
      const d = namedMode(p0[2] || 'linear');
      if (d?.kind === 'stepped') return p0[1];
      let t = (x - p0[0]) / ((p1[0] - p0[0]) || 1e-6);
      if (d?.kind === 'smooth') t = t * t * (3 - 2 * t); else if (d?.kind === 'easein') t = t * t * t; else if (d?.kind === 'easeout') t = 1 - Math.pow(1 - t, 3);
      return p0[1] + (p1[1] - p0[1]) * t;
    }
  }
  return pts[pts.length - 1][1];
}

const SHAPES: Record<string, (v: number) => number> = {
  ramp: (v) => v, slow: (v) => v * v, hold: (v) => (v < 0.82 ? 0.78 : 0.2),
  bounce: (v) => Math.abs(Math.sin(v * Math.PI * 2.5)) * (1 - v),
  hit: (v) => Math.max(0, 1 - v * 3.4),
  snap: (v) => (v < 0.18 ? 1 : Math.max(0, 1 - (v - 0.18) * 1.4)),
  pulse: (v) => Math.max(0, Math.sin(v * Math.PI)),
  pluck: (v) => Math.max(0, Math.sin(v * Math.PI)),
  'Punch': (v) => (v < 0.1 ? v / 0.1 : Math.max(0, 1 - (v - 0.1) * 2.2)),
  'Soft Pluck': (v) => Math.sin(Math.min(1, v * 1.3) * Math.PI) * (1 - v * 0.3),
  'Breath': (v) => (1 - Math.cos(Math.PI * 2 * v)) / 2,
  'Strobe': (v) => (Math.floor(v * 8) % 2 ? 0.12 : 1) * (1 - v * 0.25),
  'Bass Bloom': (v) => (v < 0.6 ? Math.pow(v / 0.6, 2) : 1 - ((v - 0.6) / 0.4) * 0.35),
  'Section Rise': (v) => v * v * (3 - 2 * v),
  'Ramp Down': (v) => 1 - v,
};

/** Value of a note curve preset (or its baked kf) at 0–1. */
export function snCurveVal(type: string, t: number, nn?: { kf?: KfPoint[] } | null): number {
  if (nn && nn.kf && nn.kf.length > 1) return clamp01(sampleShape(nn.kf, t));
  t = clamp01(t);
  const R = SHAPES[type];
  if (R) return clamp01(R(t));
  const key = type.replace(/ /g, '');
  // ('linear' is the one easing named without the "ease" prefix — CURVE LAB's linear tile used to play a sine hump)
  const e = EASINGS.find((x) => x.name === 'ease' + key) ?? EASINGS.find((x) => x.name === key);
  if (e && e.fn) return clamp01(e.fn(t) * 0.92);
  return Math.max(0, Math.sin(t * Math.PI));
}

/** 'OutCubic' → 'Out Cubic' (the inspector's preset names carry spaces). */
export function spacedCurveName(disp: string): string {
  const spaced = disp.replace(/([a-z])([A-Z])/g, '$1 $2');
  return (SN_CURVES as readonly string[]).includes(spaced) ? spaced : disp;
}

/** A lane easing's value at t: an AHEasing entry, a recipe, BEZIER's handles, else the lane's own points (CUSTOM, MANUAL). */
export function ease(name: string, t: number, c: LaneCfg): number {
  const e = EASINGS.find((x) => x.name === name);
  if (e && e.fn) return clamp01(e.fn(t));
  if ((RECIPES as readonly string[]).includes(name)) return snCurveVal(name, t);
  if (name === 'BEZIER') { const b = c.bez || [0.25, 0.1, 0.75, 0.9]; return bezY(t, b[0], b[1], b[2], b[3]); }
  return sampleShape(c.manual, t);
}

// ---------- ★ user presets (the shape; the device library and the project's are curves.ts') ----------

export interface CurvePreset {
  name: string;
  kind: 'note' | 'lane';
  curve?: string;
  kf?: KfPoint[] | null;
  easing?: string;
  bez?: number[] | null;
  manual?: KfPoint[] | null;
}

/**
 * A ★ preset's value at t — what its tile draws and what a drag of it writes (curveTypes.ts curveFn). A lane
 * preset is its lane as it played: CUSTOM (CURVE LAB's own-points tile) and MANUAL (a note preset put on a lane)
 * both play the lane's manual points, as ease() does. CUSTOM used to fall through to snCurveVal, whose last resort
 * is a sine hump, so a preset saved while the lane was CUSTOM drew and dragged as a sine although clicking it put
 * the right points back [0.23.1].
 */
export function presetVal(p: CurvePreset, t: number): number {
  if (p.kind === 'note') return clamp01(snCurveVal(p.curve || 'pluck', t, { kf: p.kf || undefined }));
  if (p.easing === 'BEZIER' && p.bez) return bezY(t, p.bez[0], p.bez[1], p.bez[2], p.bez[3]);
  if ((p.easing === 'MANUAL' || p.easing === 'CUSTOM') && p.manual) return sampleShape(p.manual, t);
  const e = EASINGS.find((x) => x.name === p.easing);
  if (e && e.fn) return clamp01(e.fn(t));
  return clamp01(snCurveVal(p.easing || 'ramp', t));
}

export function bakeFrom(p: CurvePreset): KfPoint[] {
  const kf: KfPoint[] = [];
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    const pt: KfPoint = [Math.round(t * 1000) / 1000, Math.round(presetVal(p, t) * 100) / 100];
    if (i < 8) pt.push('smooth');
    kf.push(pt);
  }
  return kf;
}
