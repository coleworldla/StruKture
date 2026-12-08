/**
 * WAVES — a shape repeated every cycle, locked to the beat. The first eight are the GENERATOR's
 * original waves (picking one runs the old code exactly); the rest are new.
 */
import { bendMode, isNamedMode } from '../parameterEvaluation';
import { curveFn, nativeMode, type CurvePayload } from '../curveTypes';
import type { KfPoint } from '../state';
import { DEFAULT_SHAPE, noise, shapeKeys, type Wave } from './legacy';
import { bool, curveOf, num, pBend, pCycle, pMax, pMin, pPhase, pSeed, pctFmt, str } from './params';
import { clamp01, cycles, lerp, reverseKeyArray, traceKeys } from './util';
import type { GeneratorDef, GenParams, ParamDef } from './types';

const lohi = (p: GenParams): [number, number] => [num(p, 'min', 0), num(p, 'max', 1)];

/** The original waves, run through shapeKeys exactly as GENERATOR › SHAPE always did. */
function legacyWave(wave: Wave, name: string, blurb: string, extra: ParamDef[] = []): GeneratorDef {
  return {
    id: wave, name, category: 'WAVES', blurb, legacy: { source: 'shape', wave },
    params: [pCycle(4), pMin(), pMax(), pPhase(), ...extra],
    run: (ctx, p) => shapeKeys({ ...DEFAULT_SHAPE(), wave, cycleBeats: num(p, 'cycleBeats', 4), min: num(p, 'min', 0), max: num(p, 'max', 1), phase: num(p, 'phase', 0), pulseWidth: num(p, 'pulseWidth', 0.25), steps: num(p, 'steps', 4), seed: num(p, 'seed', 1) }, ctx.range),
  };
}

const pulseWidth: ParamDef = { type: 'range', key: 'pulseWidth', label: 'WIDTH', default: 0.25, min: 0.05, max: 0.95, step: 0.05, fmt: pctFmt, hint: 'how much of the cycle is high' };
const stepsParam = (d = 4): ParamDef => ({ type: 'int', key: 'steps', label: 'STEPS', default: d, min: 1, max: 16, hint: 'values per cycle' });

/** The keys of one cycle of a CURVE LAB shape, in cycle units (0…1 × 0…1). */
export function unitCurveKeys(shape: CurvePayload): KfPoint[] {
  if (shape.kind === 'points') {
    // exactly the points (CURVE LAB plays them with sampleShape: no bends, a missing mode is linear) — the named modes only
    const pts = shape.pts.filter((k) => Number.isFinite(k[0]) && Number.isFinite(k[1])).map((k): KfPoint => [clamp01(k[0]), clamp01(k[1]), isNamedMode(k[2]) ? k[2] : 'linear']).sort((a, b) => a[0] - b[0]);
    if (!pts.length) return [];
    if (pts[0][0] > 0) pts.unshift([0, pts[0][1], 'linear']);
    if (pts[pts.length - 1][0] < 1) pts.push([1, pts[pts.length - 1][1], 'linear']);
    return pts;
  }
  const f = curveFn(shape);
  if (!f) return [];
  const m = nativeMode(shape);
  if (m) return [[0, f(0), m], [1, f(1)]];
  return traceKeys(f, 0, 1, 1 / 96, 0.002);
}

export function waveDefs(): GeneratorDef[] {
  return [
    legacyWave('sine', 'SINE', 'a smooth rise and fall every cycle'),
    legacyWave('triangle', 'TRIANGLE', 'straight up, straight down'),
    legacyWave('saw', 'SAW', 'rises through the cycle, drops back at its end'),
    {
      id: 'ramp-down', name: 'RAMP DOWN', category: 'WAVES', blurb: 'jumps up at the start of every cycle, falls to the floor by its end',
      params: [pCycle(4), pMin(), pMax(), pPhase()],
      run: ({ range }, p) => { const [lo, hi] = lohi(p); const c = num(p, 'cycleBeats', 4); return cycles(range.from, range.to, c, num(p, 'phase'), (b0, _ci, b1) => [[b0, hi, 'linear'], [b1, lo, 'linear']]); },
    },
    legacyWave('square', 'SQUARE', 'high for half the cycle, low for the other half'),
    legacyWave('pulse', 'PULSE', 'a short high at the start of every cycle', [pulseWidth]),
    legacyWave('step', 'STEP', 'climbs in equal steps through the cycle', [stepsParam(4)]),
    legacyWave('random', 'RANDOM S&H', 'a new random level every step, held', [stepsParam(4), pSeed()]),
    {
      id: 'smooth-random', name: 'SMOOTH RANDOM', category: 'WAVES', blurb: 'random levels that glide into each other',
      params: [pCycle(4), stepsParam(4), pMin(), pMax(), pSeed(), pPhase()],
      run: ({ range }, p) => {
        const [lo, hi] = lohi(p);
        const c = num(p, 'cycleBeats', 4), n = Math.max(1, Math.round(num(p, 'steps', 4))), seed = num(p, 'seed', 1);
        return cycles(range.from, range.to, c, num(p, 'phase'), (b0, ci, b1) => Array.from({ length: n + 1 }, (_, i): KfPoint => [i < n ? b0 + (i * c) / n : b1, lerp(lo, hi, i < n ? noise(seed, ci * 1000 + i) : noise(seed, (ci + 1) * 1000)), 'smooth']));
      },
    },
    {
      id: 'random-walk', name: 'RANDOM WALK', category: 'WAVES', blurb: 'wanders up and down a random step at a time',
      params: [pCycle(4), stepsParam(8), { type: 'range', key: 'size', label: 'STEP SIZE', default: 0.15, min: 0.01, max: 0.5, step: 0.01, hint: 'the most one step moves' }, pMin(), pMax(), pSeed(), { type: 'chips', key: 'glide', label: 'MOVES', default: 'linear', options: [['linear', 'SLIDE'], ['smooth', 'SMOOTH'], ['stepped', 'JUMP']] }],
      run: ({ range }, p) => {
        const [lo, hi] = lohi(p);
        const c = num(p, 'cycleBeats', 4), n = Math.max(1, Math.round(num(p, 'steps', 8))), size = num(p, 'size', 0.15), seed = num(p, 'seed', 1);
        const mode = str(p, 'glide', 'linear');
        const s = c / n;
        const out: KfPoint[] = [];
        let x = 0.25 + 0.5 * noise(seed, 99991);
        for (let j = 0; range.from + (j - 1) * s < range.to && j < 200000; j++) {
          out.push([range.from + j * s, lerp(lo, hi, x), mode]);
          x += (2 * noise(seed, j) - 1) * size;
          if (x > 1) x = 2 - x;
          if (x < 0) x = -x;
          x = clamp01(x);
        }
        return out;
      },
    },
    legacyWave('bounce', 'BOUNCE', 'a ball dropped every cycle'),
    {
      id: 'exp-saw', name: 'EXPONENTIAL SAW', category: 'WAVES', blurb: 'a saw on a real curve — slow then fast, or fast then slow',
      params: [pCycle(4), pBend(-0.8, 'CURVE'), { type: 'chips', key: 'dir', label: 'DIRECTION', default: 'up', options: [['up', 'UP'], ['down', 'DOWN']] }, pMin(), pMax(), pPhase()],
      run: ({ range }, p) => {
        const [lo, hi] = lohi(p);
        const c = num(p, 'cycleBeats', 4), m = bendMode(num(p, 'bend', -0.8));
        const [a, b] = str(p, 'dir', 'up') === 'down' ? [hi, lo] : [lo, hi];
        return cycles(range.from, range.to, c, num(p, 'phase'), (b0, _ci, b1) => [[b0, a, m], [b1, b, 'linear']]);
      },
    },
    {
      id: 'half-sine', name: 'HALF SINE', category: 'WAVES', blurb: 'a rounded hump every cycle, resting on the floor between',
      params: [pCycle(2), pMin(), pMax(), pPhase()],
      run: ({ range }, p) => {
        const [lo, hi] = lohi(p);
        const c = Math.max(1 / 64, num(p, 'cycleBeats', 2)), ph = num(p, 'phase');
        return traceKeys((b) => { const u = (((b - range.from) / c + ph) % 1 + 1) % 1; return lerp(lo, hi, Math.sin(Math.PI * u)); }, range.from, range.to, c / 48, 0.002);
      },
    },
    {
      id: 'heartbeat', name: 'HEARTBEAT', category: 'WAVES', blurb: 'two beats close together — lub-dub — then rest',
      params: [pCycle(2), { type: 'range', key: 'gap', label: 'GAP', default: 0.28, min: 0.1, max: 0.6, step: 0.01, fmt: pctFmt, hint: 'where the second beat falls in the cycle' }, { type: 'range', key: 'second', label: '2ND BEAT', default: 0.65, min: 0, max: 1, step: 0.01, hint: 'how strong the second beat is' }, { type: 'range', key: 'decay', label: 'DECAY', default: 0.15, min: 0.04, max: 0.4, step: 0.01, fmt: pctFmt, hint: 'how long each beat takes to fade (of the cycle)' }, pMin(), pMax(), pPhase()],
      run: ({ range }, p) => {
        const [lo, hi] = lohi(p);
        const c = num(p, 'cycleBeats', 2);
        const att = 0.03, dec = Math.min(0.4, num(p, 'decay', 0.15));
        const g = Math.min(0.98 - att - dec, Math.max(att + dec + 0.01, num(p, 'gap', 0.28)));
        const v2 = lerp(lo, hi, clamp01(num(p, 'second', 0.65)));
        return cycles(range.from, range.to, c, num(p, 'phase'), (b0) => [
          [b0, lo, 'linear'], [b0 + att * c, hi, 'easeout'], [b0 + (att + dec) * c, lo, 'linear'],
          [b0 + g * c, lo, 'linear'], [b0 + (g + att) * c, v2, 'easeout'], [b0 + (g + att + dec) * c, lo, 'linear'],
        ]);
      },
    },
    {
      id: 'harmonic', name: 'HARMONIC', category: 'WAVES', blurb: 'a sine with a second, faster sine mixed in',
      params: [pCycle(4), { type: 'range', key: 'ratio', label: 'RATIO', default: 3, min: 1, max: 8, step: 0.5, fmt: (v) => `×${v}`, hint: 'how many times faster the second sine runs' }, { type: 'range', key: 'mix', label: 'MIX', default: 0.35, min: 0, max: 1, step: 0.01, fmt: pctFmt }, pMin(), pMax(), pPhase()],
      run: ({ range }, p) => {
        const [lo, hi] = lohi(p);
        const c = Math.max(1 / 64, num(p, 'cycleBeats', 4)), ratio = Math.max(1, num(p, 'ratio', 3)), mix = clamp01(num(p, 'mix', 0.35)), ph = num(p, 'phase');
        const s = (u: number) => 0.5 - 0.5 * Math.cos(2 * Math.PI * u);
        return traceKeys((b) => { const u = (b - range.from) / c + ph; return lerp(lo, hi, (1 - mix) * s(u) + mix * s(ratio * u)); }, range.from, range.to, c / (24 * ratio), 0.002);
      },
    },
    {
      id: 'curve', name: 'CURVE', category: 'WAVES', blurb: 'any CURVE LAB shape, once per cycle — drop one here from CURVE LAB',
      params: [{ type: 'curve', key: 'shape', label: 'SHAPE', default: { kind: 'easing', name: 'easeInOutSine' }, hint: 'pick one, or drag a tile from CURVE LAB onto the GENERATOR' }, pCycle(4), pMin(), pMax(), { type: 'toggle', key: 'mirror', label: 'BEND AND BREAK', default: false, hint: 'every other cycle plays the shape backwards' }, pPhase()],
      run: ({ range }, p) => {
        const shape = curveOf(p, 'shape');
        if (!shape) return [];
        const unit = unitCurveKeys(shape);
        if (!unit.length) return [];
        const back = reverseKeyArray(unit, 0, 1);
        const [lo, hi] = lohi(p);
        const c = num(p, 'cycleBeats', 4), mirror = bool(p, 'mirror');
        // (a key on the cycle's end sits on the next cycle's start, the very same number — see cycles())
        return cycles(range.from, range.to, c, num(p, 'phase'), (b0, ci, b1) => (mirror && ci % 2 ? back : unit).map((k): KfPoint => {
          const b = k[0] >= 1 ? b1 : b0 + k[0] * c;
          return k[2] ? [b, lerp(lo, hi, k[1]), k[2]] : [b, lerp(lo, hi, k[1])];
        }));
      },
    },
  ];
}

