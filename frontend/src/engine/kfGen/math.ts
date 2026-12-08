/**
 * MATH — fractal noise, a chaotic map, a constant and a straight line.
 */
import { noise } from './legacy';
import { beatFmt, bool, num, pMax, pMin, pSeed } from './params';
import { clamp01, lerp, traceKeys } from './util';
import type { KfPoint } from '../state';
import type { GeneratorDef } from './types';

/** Value noise: a random level on every whole cell, smoothly joined — deterministic for a seed. */
export function valueNoise(seed: number, x: number): number {
  const i = Math.floor(x), f = x - i;
  const s = f * f * (3 - 2 * f);
  return lerp(noise(seed, i), noise(seed, i + 1), s);
}

/** Octaves of value noise, each twice as fine and `rough` times as strong as the one before, normalised to 0…1. */
export function fractalNoise(seed: number, x: number, octaves: number, rough: number): number {
  let sum = 0, amp = 1, norm = 0, freq = 1;
  for (let o = 0; o < octaves; o++) { sum += amp * valueNoise(seed + o * 1013, x * freq); norm += amp; amp *= rough; freq *= 2; }
  return norm > 0 ? sum / norm : 0;
}

export function mathDefs(): GeneratorDef[] {
  return [
    {
      id: 'fractal-noise', name: 'FRACTAL NOISE', category: 'MATH', blurb: 'natural-looking wander: slow moves with finer detail on top',
      params: [{ type: 'beats', key: 'scale', label: 'SCALE', default: 8, options: [1, 2, 4, 8, 16, 32, 64], fmt: beatFmt, hint: 'beats between the slowest moves' }, { type: 'int', key: 'octaves', label: 'DETAIL', default: 4, min: 1, max: 6, hint: 'layers of finer detail' }, { type: 'range', key: 'rough', label: 'ROUGHNESS', default: 0.5, min: 0.2, max: 0.9, step: 0.01, hint: 'how strong each finer layer is' }, pMin(), pMax(), pSeed()],
      run: ({ range }, p) => {
        const scale = Math.max(0.25, num(p, 'scale', 8)), oct = Math.max(1, Math.min(6, Math.round(num(p, 'octaves', 4)))), rough = num(p, 'rough', 0.5), seed = num(p, 'seed', 1);
        const lo = num(p, 'min'), hi = num(p, 'max', 1);
        // stretch the (bunched-up) sum back over 0…1 around its middle
        const f = (b: number) => lerp(lo, hi, clamp01(0.5 + (fractalNoise(seed, b / scale, oct, rough) - 0.5) * 1.8));
        return traceKeys(f, range.from, range.to, scale / Math.pow(2, oct) / 6, 0.003);
      },
    },
    {
      id: 'chaos', name: 'CHAOS', category: 'MATH', blurb: 'the logistic map — ordered at low R, wild near 4',
      params: [{ type: 'range', key: 'r', label: 'R', default: 3.9, min: 3.4, max: 4, step: 0.005, fmt: (v) => v.toFixed(3), hint: 'below 3.57 it settles into a cycle · above it is chaos' }, { type: 'range', key: 'x0', label: 'START', default: 0.4, min: 0.01, max: 0.99, step: 0.01 }, { type: 'beats', key: 'step', label: 'STEP', default: 0.5, options: [1 / 8, 1 / 4, 1 / 2, 1, 2, 4], fmt: beatFmt }, { type: 'toggle', key: 'glide', label: 'GLIDE', default: false, hint: 'slide between values instead of jumping' }, pMin(), pMax()],
      run: ({ range }, p) => {
        const r = Math.max(0, Math.min(4, num(p, 'r', 3.9))), step = Math.max(1 / 64, num(p, 'step', 0.5));
        const lo = num(p, 'min'), hi = num(p, 'max', 1), mode = bool(p, 'glide') ? 'linear' : 'stepped';
        let x = clamp01(num(p, 'x0', 0.4));
        const out: KfPoint[] = [];
        for (let j = 0; range.from + (j - 1) * step < range.to && j < 200000; j++) { out.push([range.from + j * step, lerp(lo, hi, x), mode]); x = clamp01(r * x * (1 - x)); }
        return out;
      },
    },
    {
      id: 'constant', name: 'CONSTANT', category: 'MATH', blurb: 'one level over the whole range',
      params: [{ type: 'range', key: 'value', label: 'VALUE', default: 0.5, min: 0, max: 1, step: 0.01 }],
      run: ({ range }, p) => [[range.from, num(p, 'value', 0.5), 'linear'], [range.to, num(p, 'value', 0.5)]],
    },
    {
      id: 'line', name: 'LINE', category: 'MATH', blurb: 'a straight line from one value to another',
      params: [{ type: 'range', key: 'a', label: 'FROM', default: 0, min: 0, max: 1, step: 0.01 }, { type: 'range', key: 'b', label: 'TO', default: 1, min: 0, max: 1, step: 0.01 }],
      run: ({ range }, p) => [[range.from, num(p, 'a'), 'linear'], [range.to, num(p, 'b', 1)]],
    },
  ];
}
