import { expect, it } from 'vitest';
import type { KfPoint } from './state';
import { sampleKeys } from './parameterEvaluation';
import { sliceSegment, mapValues } from './kfGen/util';
import { blendKeys } from './kfGen/blend';

it('independent edge audit: custom ease slices and clipped inversions stay bounded; replace re-applies without changing the result', () => {
  let seed = 260026;
  const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) | 0; return (seed >>> 0) / 4294967296; };
  const modes = ['ease:3,3', 'ease:0,0', 'ease:0,3', 'ease:3,0', 'ease:1.9,0.1', 'ease:1.000000000001,0.999999999999', 'ease:7,-2'];
  for (let n = 0; n < 120; n++) {
    const mode = n < modes.length ? modes[n] : `ease:${3 * rand()},${3 * rand()}`;
    const source: KfPoint[] = [[0, 0.05, mode], [12, 0.95]];
    const a = 0.05 + rand() * 3.9, b = 8.05 + rand() * 3.9;
    const sliced = [...sliceSegment(source[0], source[1], a, b), [b, sampleKeys(source, b, false)] as KfPoint];
    const gain = n % 2 ? 2.6 : -2.6, offset = gain < 0 ? 1.8 : -0.8;
    const mapped = mapValues(source, v => gain * v + offset);
    for (let j = 0; j <= 256; j++) {
      const x = a + (b - a) * j / 256, whole = 12 * j / 256;
      expect(Math.abs(sampleKeys(sliced, x, false) - sampleKeys(source, x, false)), `${mode}: slice`).toBeLessThanOrEqual(1.0001e-4);
      expect(Math.abs(sampleKeys(mapped, whole, false) - Math.max(0, Math.min(1, gain * sampleKeys(source, whole, false) + offset))), `${mode}: clamp`).toBeLessThanOrEqual(1.0001e-4);
    }
    const written: KfPoint[] = [[4, 0.3, mode], [8, 0.6]];
    const first = blendKeys({ keys: source, smooth: false }, written, { from: 4, to: 8 });
    const second = blendKeys({ keys: first.keys, smooth: false }, written, { from: 4, to: 8 });
    expect(second.keys, `${mode}: repeated replace`).toEqual(first.keys);
  }
});
