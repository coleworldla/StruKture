import { describe, expect, it } from 'vitest';
import { loopPlan, type MoveLane } from './moves';
import { exactHead } from './span';
import type { KfPoint } from '../state';

describe('LOOP keeps the phrase head by identity for every segment kind', () => {
  it('uses the span kernel decision, including exact ease heads that need a new spelling', () => {
    for (const mode of ['linear', 'smooth', 'stepped', 'easein', 'easeout', 'bend:-0.5', 'bend:0.5', 'ease:2,0.5', 'ease:0,3', 'ease:3,3']) {
      for (const flat of [false, true]) {
        const keys: KfPoint[] = [[0, 0.1, 'linear'], [4, 0.2, 'linear'], [6, 0.3, mode], [10, flat ? 0.3 : 0.9, 'linear'], [20, 0.1]];
        const lane: MoveLane = { id: 'a', name: 'A', unit: 'a', lane: { keys, smooth: false } };
        const plan = loopPlan([lane], { from: 4, to: 8 }, 16, { mode: 'cycle', whole: false }, 20);
        const allowed = exactHead(keys[2], keys[3], 8, false) === keys[2];
        expect('refused' in plan, `${mode} ${flat ? 'flat' : 'moving'}`).toBe(!allowed);
        if (!('refused' in plan)) {
          const written = plan.writes[0]?.keys ?? keys;
          keys.filter((k) => k[0] < 8).forEach((k) => expect(written).toContain(k));
        }
      }
    }
  });
});
