import { describe, expect, it } from 'vitest';
import { laneCursor } from './drawKf';
import { sampleKeys } from './parameterEvaluation';
import type { KfPoint, KfTrack } from './state';

describe('the canvas samples a lane left to right with a cursor', () => {
  it('and draws exactly what the evaluator plays — every mode, stacked keys, a hair apart, before and after the keys', () => {
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    const modes = [undefined, 'linear', 'smooth', 'stepped', 'easein', 'easeout', 'bend:0.350', 'bend:-0.800'];
    for (let lane = 0; lane < 40; lane++) {
      const keys: KfPoint[] = [];
      let b = rnd() * 4;
      for (let i = 0; i < 60; i++) {
        const m = modes[Math.floor(rnd() * modes.length)];
        keys.push(m ? [Math.round(b * 1000) / 1000, Math.round(rnd() * 1000) / 1000, m] : [Math.round(b * 1000) / 1000, Math.round(rnd() * 1000) / 1000]);
        const r = rnd();
        b += r < 0.1 ? 0 : r < 0.2 ? 0.001 : rnd() * 3;              // stacked keys and cuts a hair apart
      }
      const tr: KfTrack = { id: 't', name: 'T', addr: '', color: '#fff', smooth: lane % 2 === 0, keys };
      const at = laneCursor(tr);
      for (let x = -2; x <= b + 2; x += 0.0137) expect(at(x)).toBe(sampleKeys(keys, x, tr.smooth));
      for (const k of keys) expect(laneCursor(tr)(k[0])).toBe(sampleKeys(keys, k[0], tr.smooth));
    }
  });
});
