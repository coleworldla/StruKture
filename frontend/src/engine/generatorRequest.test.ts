import { describe, expect, it } from 'vitest';
import { generatorDefs, syntheticContext } from './kfGen/registry';
import { generatorWorkEstimate, validatedGeneratorParams } from './generatorRequest';

describe('bounded MCP generator requests', () => {
  it('accepts every gallery generator with its defaults and normal song span', () => {
    const defs = generatorDefs();
    expect(defs).toHaveLength(54);
    for (const def of defs) {
      const p = validatedGeneratorParams(def, {}, syntheticContext());
      expect(generatorWorkEstimate(def, p, syntheticContext()), def.id).toBeLessThanOrEqual(200000);
    }
  });
  it('refuses invalid settings rather than silently clamping or taking defaults', () => {
    const sine = generatorDefs().find(d => d.id === 'sine')!;
    for (const p of [{ typo: 1 }, { cycleBeats: 0 }, { cycleBeats: 1e-50 }, { min: NaN }, { min: -1 }, { phase: '0' }, { max: Infinity }]) {
      expect(() => validatedGeneratorParams(sine, p, syntheticContext())).toThrow();
    }
  });
  it('bounds a huge shape before allocating keys, while constant remains cheap', () => {
    const ctx = syntheticContext({ from: 0, to: 10000000 });
    for (const id of ['sine', 'random', 'smooth-random', 'strobe', 'ratchet', 'drums']) {
      const d = generatorDefs().find(d => d.id === id)!;
      expect(generatorWorkEstimate(d, validatedGeneratorParams(d, {}, ctx), ctx), id).toBeGreaterThan(200000);
    }
    const d = generatorDefs().find(d => d.id === 'constant')!;
    expect(generatorWorkEstimate(d, validatedGeneratorParams(d, {}, ctx), ctx)).toBeLessThan(200000);
  });
  it('validates fixed lists, integers, seeds, and dynamic choices', () => {
    const ctx = syntheticContext();
    const get = (id: string) => generatorDefs().find(d => d.id === id)!;
    expect(() => validatedGeneratorParams(get('step'), { steps: 2.5 }, ctx)).toThrow();
    expect(() => validatedGeneratorParams(get('sequencer'), { steps: [0, 1] }, ctx)).toThrow();
    expect(() => validatedGeneratorParams(get('random'), { seed: 1e100 }, ctx)).toThrow();
    expect(() => validatedGeneratorParams(get('band-hits'), { band: 'missing' }, ctx)).toThrow();
    expect(validatedGeneratorParams(get('sine'), { cycleBeats: 0.3 }, ctx).cycleBeats).toBe(0.3);
    for (const id of ['analysis', 'sample-hold', 'envelope-follower']) for (const lane of ['FULL', 'PITCH', 'KICK', 'SNARE', 'HAT']) {
      expect(() => validatedGeneratorParams(get(id), { lane }, ctx)).toThrow();
    }
  });
});
