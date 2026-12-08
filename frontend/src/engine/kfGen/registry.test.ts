import { describe, expect, it } from 'vitest';
import { defaultParams, generatorDef, generatorDefs, keysPath, legacyDef, resolveParams, runGenerator, syntheticContext, thumbnailPath, unmetNeed } from './registry';
import { blendKeys } from './blend';
import { buildLaneModel, verifyLaneModel } from '../lightactBake';
import { sampleKeys, type EvalTrack } from '../parameterEvaluation';
import { GEN_CATEGORIES, type GenContext } from './types';
import type { KfPoint } from '../state';

/** What every key set the GENERATOR writes must be — the lane can hold it and the LightAct export takes it. */
function expectNormalised(keys: KfPoint[], from: number, to: number, what: string) {
  expect(keys.length, what).toBeGreaterThanOrEqual(2);
  expect(keys[0][0], `${what}: first key on the range start`).toBe(from);
  expect(keys[keys.length - 1][0], `${what}: last key on the range end`).toBe(to);
  let stack = 1;
  for (let i = 0; i < keys.length; i++) {
    const [b, v, m] = keys[i];
    expect(Number.isFinite(b) && Number.isFinite(v), `${what}: key ${i} finite`).toBe(true);
    expect(v >= 0 && v <= 1, `${what}: key ${i} = ${v} inside 0…1`).toBe(true);
    expect(b >= from && b <= to, `${what}: key ${i} at ${b} inside the range`).toBe(true);
    expect(Math.round(b * 1000) / 1000, `${what}: beat on the 1e-3 grid`).toBe(b);
    expect(Math.round(v * 1000) / 1000, `${what}: value on the 1e-3 grid`).toBe(v);
    if (i < keys.length - 1) expect(typeof m === 'string' && m.length > 0, `${what}: key ${i} carries its mode`).toBe(true);
    if (i) {
      expect(b >= keys[i - 1][0], `${what}: sorted at ${i}`).toBe(true);
      stack = b === keys[i - 1][0] ? stack + 1 : 1;
      expect(stack <= 2, `${what}: at most a cut on beat ${b}`).toBe(true);
    }
  }
}

/** The lane as the LightAct export would take it: built and proven against playback. */
function expectExportable(keys: KfPoint[], ctx: GenContext, what: string) {
  const A = ctx.A!;
  const tr: EvalTrack = { id: 'g', name: what, smooth: true, keys };
  const model = buildLaneModel(tr, A, [], A.dur);
  expect(verifyLaneModel(model, tr, A, []).maxDifference, what).toBeLessThan(1e-6);
}

/** A longer song for the range tests: the synthetic one, looked at over a stretch in the middle. */
const inner = () => syntheticContext({ from: 1.5, to: 14.25 });

describe('the gallery', () => {
  it('has about fifty real generators in every category, ids unique, and is built once', () => {
    const defs = generatorDefs();
    expect(defs.length).toBeGreaterThanOrEqual(45);
    expect(new Set(defs.map((d) => d.id)).size).toBe(defs.length);
    for (const c of GEN_CATEGORIES) expect(defs.some((d) => d.category === c), c).toBe(true);
    expect(generatorDefs()).toBe(defs);
    // the gallery order follows the category chips
    const order = defs.map((d) => GEN_CATEGORIES.indexOf(d.category));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('carries the original GENERATOR sources as legacy entries (the eight waves, drums, lyrics, analysis, behaviour)', () => {
    for (const w of ['sine', 'square', 'saw', 'triangle', 'pulse', 'random', 'bounce', 'step']) expect(legacyDef('shape', w)?.id).toBe(w);
    for (const s of ['drums', 'lyrics', 'analysis', 'behavior']) expect(legacyDef(s)?.legacy?.source).toBe(s);
    expect(generatorDefs().filter((d) => d.legacy).length).toBe(12);
  });

  it('fills settings from the defaults and keeps only what still fits', () => {
    const def = generatorDef('euclidean')!;
    const p = resolveParams(def, { pulses: 3, steps: 'eight', rotate: 99, nonsense: 1 });
    expect(p.pulses).toBe(3);
    expect(p.steps).toBe(8);            // a string is not a count: the default
    expect(p.rotate).toBe(31);          // clamped to what the control offers
    expect('nonsense' in p).toBe(false);
    const seq = resolveParams(generatorDef('sequencer')!, { steps: [2, -1, 0.5] });
    expect((seq.steps as number[]).length).toBe(16);
    expect((seq.steps as number[]).slice(0, 3)).toEqual([1, 0, 0.5]);
    // defaults are copies: changing one never changes the table
    const a = defaultParams(generatorDef('sequencer')!);
    (a.steps as number[])[0] = 0.123;
    expect((defaultParams(generatorDef('sequencer')!).steps as number[])[0]).not.toBe(0.123);
  });
});

describe('every generator, with its defaults', () => {
  for (const def of generatorDefs()) {
    it(`${def.id}: normalised, deterministic, and a lane the LightAct export accepts`, () => {
      for (const ctx of [syntheticContext(), inner()]) {
        const { from, to } = ctx.range;
        const keys = runGenerator(def, ctx, null);
        expectNormalised(keys, from, to, def.id);
        expect(runGenerator(def, ctx, null), `${def.id}: the same keys on a second run`).toEqual(keys);
        expectExportable(keys, ctx, def.id);
        // written into a lane that has keys on both sides (REPLACE): still a lane the export takes
        const lane = { keys: [[0, 0.4, 'linear'], [0.5, 0.9, 'stepped'], [17, 0.2]] as KfPoint[], smooth: true };
        const written = blendKeys(lane, keys, ctx.range, 'replace').keys;
        expectExportable(written, ctx, `${def.id} written`);
        expect(thumbnailPath(def.id).startsWith('M'), `${def.id}: a thumbnail`).toBe(true);
      }
    });
  }
});

describe('what a generator needs', () => {
  it('says why it cannot run, and makes nothing, when the song lacks it', () => {
    const bare: GenContext = { ...syntheticContext(), A: null, words: [], cues: [], bands: [], tracks: [] };
    expect(unmetNeed(generatorDef('drums')!, bare)).toMatch(/analysed song/);
    expect(unmetNeed(generatorDef('lyrics')!, { ...syntheticContext(), words: [] })).toMatch(/lyrics/);
    expect(unmetNeed(generatorDef('cue-ramps')!, bare)).toMatch(/CUE SHEET/);
    expect(unmetNeed(generatorDef('band-hits')!, { ...syntheticContext(), bands: [{ id: 'b', name: 'b', hits: [] }] })).toMatch(/band/);
    expect(unmetNeed(generatorDef('copy-lane')!, bare)).toMatch(/lane/);
    // the target lane is never a source
    const onlyTarget = syntheticContext();
    expect(unmetNeed(generatorDef('copy-lane')!, { ...onlyTarget, targetId: 'syn-src' })).toMatch(/lane/);
    expect(runGenerator(generatorDef('drums')!, bare, null)).toEqual([]);
    // the waves need nothing
    expect(unmetNeed(generatorDef('sine')!, bare)).toBeNull();
    expect(runGenerator(generatorDef('sine')!, bare, null).length).toBeGreaterThan(2);
  });
});

describe('thumbnails', () => {
  it('draw holds and cuts square, and are computed once per generator', () => {
    const d = keysPath([[0, 0, 'stepped'], [8, 1, 'linear'], [16, 1]], 0, 16, 64, 22);
    expect(d).toBe('M0.0 20.0H32.0V2.0L64.0 2.0');
    expect(thumbnailPath('strobe')).toBe(thumbnailPath('strobe'));
    expect(thumbnailPath('no-such-generator')).toBe('');
  });

  it('show the same curve the keys play', () => {
    const keys = runGenerator(generatorDef('swell')!, syntheticContext(), null);
    // the swell peaks where its setting says (half way) at MAX
    expect(sampleKeys(keys, 8, false)).toBeCloseTo(1, 3);
    expect(sampleKeys(keys, 0, false)).toBeCloseTo(0, 3);
  });
});
