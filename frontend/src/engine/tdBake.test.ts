import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BakeError } from './lightactBake';
import { evaluateScalarSorted, moodKeyOf, type EvalMood, type EvalTiming, type EvalTrack } from './parameterEvaluation';
import type { KfPoint } from './state';
import { disguiseBand } from './disguiseBake';
import { makeTdEvaluator, tdKeyX, tdSceneEnd, type TdKey } from './tdEval';
import { TD_BAKER_VERSION, TD_CLOSING_SECONDS, TD_CUBIC_EXACT, TD_TARGET, bakeTdChoice, bakeTdValue, tdChoiceValues, type TdValueTarget } from './tdBake';

const golden = JSON.parse(readFileSync(resolve(process.cwd(), '..', 'touchdesigner', 'Struks_TD_kit', 'tests', 'fixtures', 'timeline', 'td_keys_golden.json'), 'utf8')) as { cubicIsHermite: boolean };

const timing = (bpm = 120): EvalTiming => ({ beatDur: 60 / bpm });
const lane = (keys: KfPoint[], name = 'geo1 › Tx [0..1]'): EvalTrack => ({ id: 'kt1', name, smooth: false, keys });
const target = (o: Partial<TdValueTarget> = {}): TdValueTarget => ({ lo: 0, hi: 1, durationSec: 20, rate: 60, ...o });
const beatsToSec = (b: number, bpm: number) => (b * 60) / bpm;
/** TouchDesigner playing one channel as the only one of its scene: over the range the component gives it */
const sceneEv = (keys: TdKey[], o: { rate: number; durationSec: number }) => makeTdEvaluator(keys, o.rate, tdSceneEnd([keys[keys.length - 1].t], o.durationSec));

/** worst |TouchDesigner at frame k − lane at k/rate| over every frame, a share of the range (float32 out, as TouchDesigner) */
function frameWorst(tr: EvalTrack, t: EvalTiming, keys: TdKey[], o: TdValueTarget, moods: EvalMood[] = [], skip: number[] = []): number {
  const ev = sceneEv(keys, o);
  let worst = 0;
  for (let k = 0; k / o.rate <= o.durationSec; k++) {
    const sec = k / o.rate;
    if (skip.some((j) => Math.abs(sec - j) < 0.002)) continue;
    const want = o.lo + (o.hi - o.lo) * evaluateScalarSorted(tr, t, moods, sec);
    worst = Math.max(worst, Math.abs(Math.fround(ev.frame(k)) - want) / Math.abs(o.hi - o.lo || 1));
  }
  return worst;
}

describe('tdBake — value parameters', () => {
  it('TD_CUBIC_EXACT is what TouchDesigner was measured to do', () => {
    expect(TD_CUBIC_EXACT).toBe(golden.cubicIsHermite);
    expect(TD_CUBIC_EXACT).toBe(true);
    expect(TD_BAKER_VERSION).toBe('strukture.td-bake.1');
    expect(TD_TARGET).toBe(1e-4);
  });

  it('a flat lane is one constant key (and the closing key that holds it)', () => {
    const r = bakeTdValue(lane([]), timing(), [], 0.25, target());
    // (the closing key: the first whole second TD_CLOSING_SECONDS after the 20 s song)
    expect(r.keys).toEqual([{ t: 0, v: 0.25, fn: 'constant' }, { t: 20 + TD_CLOSING_SECONDS, v: 0.25, fn: 'constant' }]);
    expect(r.worstError).toBe(0);
    expect(r.misses).toBe(0);
  });

  it('a linear lane bakes linear keys and audits under target', () => {
    const tr = lane([[0, 0, 'linear'], [8, 1, 'linear'], [16, 0, 'linear']]);
    const o = target();
    const r = bakeTdValue(tr, timing(), [], undefined, o);
    // 0 → 1 over 4 s, back to 0 at 8 s, held: three keys on the frames of the corners, then the closing key
    expect(r.keys.map((k) => [k.t, k.v, k.fn])).toEqual([[0, 0, 'linear'], [4, 1, 'linear'], [8, 0, 'constant'], [20 + TD_CLOSING_SECONDS, 0, 'constant']]);
    expect(r.worstError).toBeLessThan(1e-7);
    expect(frameWorst(tr, timing(), r.keys, o)).toBeLessThan(1e-7);
    expect(r.samples).toBe(20 * 60 + 1);
  });

  it('a jump lands on the first frame after its time, its key at the jump when a quarter frame clear of both frames', () => {
    // 125 BPM: beat 4 = 1.92 s = frame 115.2 at 60 fps — between frames 115 and 116, 0.2 frame after 115: its key goes
    // a quarter frame after frame 115 (x 116.25)
    const tr = lane([[0, 0, 'stepped'], [4, 1, 'stepped'], [8, 0.5, 'stepped']]);
    const o = target();
    const r = bakeTdValue(tr, timing(125), [], undefined, o);
    const ev = makeTdEvaluator(r.keys, 60);
    expect(r.jumps).toBe(2);
    expect(ev.frame(115)).toBe(0);
    expect(ev.frame(116)).toBe(1);
    const i = r.keys.findIndex((k) => tdKeyX(k.t, 60) === 116.25);
    expect(i).toBeGreaterThan(0);
    expect(r.keys[i].v).toBe(1);
    expect(r.keys[i - 1].fn).toBe('constant');
    // 135 BPM: beat 4 = 16/9 s = frame 106.67, beat 8 = frame 213.33 — both keys on their jumps
    const r135 = bakeTdValue(tr, timing(135), [], undefined, o);
    expect(r135.keys.filter((k) => k.t === 16 / 9 || k.t === 32 / 9).map((k) => k.v)).toEqual([1, 0.5]);
    expect(r135.worstError).toBe(0);
    // on a frame: 120 BPM, beat 4 = 2 s = frame 120 exactly — playback holds the old value AT a key's time
    const r2 = bakeTdValue(tr, timing(120), [], undefined, o);
    const ev2 = makeTdEvaluator(r2.keys, 60);
    expect([evaluateScalarSorted(tr, timing(120), [], 2), evaluateScalarSorted(tr, timing(120), [], 2 + 1e-9)]).toEqual([0, 1]);
    expect([ev2.frame(119), ev2.frame(120), ev2.frame(121), ev2.frame(240), ev2.frame(241)]).toEqual([0, 0, 1, 1, 0.5]);
    expect(r2.worstError).toBe(0);
    // what TouchDesigner shows between frames is reported, not judged: a step spreads over one frame
    expect(r.betweenFrames).toBeLessThan(1e-3);
  });

  it('a jump a hair after a frame still shows the old value on that frame', () => {
    // 2.0000001 s: TouchDesigner's float32 x for it rounds onto frame 120 itself — the key must stay after the frame
    const at = 2 + 1e-7;
    const bpm = 120 * 2 / at;                                   // beat 4 lands at 2.0000001 s
    const r = bakeTdValue(lane([[0, 0, 'stepped'], [4, 1, 'stepped']]), timing(bpm), [], undefined, target());
    const ev = makeTdEvaluator(r.keys, 60);
    expect(ev.frame(120)).toBe(0);
    expect(ev.frame(121)).toBe(1);
    expect(r.worstError).toBe(0);
  });

  it('an ease lane bakes cubic keys exactly', () => {
    const tr = lane([[0, 0, 'smooth'], [4, 1, 'easein'], [8, 0.2, 'easeout'], [12, 0.9, 'bend:0.6'], [16, 0.1, 'ease:2,0.5'], [24, 0.7, 'linear']]);
    const o = target();
    const r = bakeTdValue(tr, timing(), [], undefined, o);
    expect(r.cubicKeys).toBe(5);
    expect(r.keys.filter((k) => k.fn === 'cubic').every((k) => Number.isFinite(k.inSlope) && Number.isFinite(k.outSlope))).toBe(true);
    expect(r.worstError).toBeLessThan(1e-7);
    expect(frameWorst(tr, timing(), r.keys, o)).toBeLessThan(1e-6);
  });

  it('an ease lane subdivides until under target when cubic keys are off', () => {
    const tr = lane([[0, 0, 'smooth'], [4, 1, 'easein'], [8, 0.2, 'bend:-0.8'], [16, 0.9, 'linear']]);
    const o = target({ cubic: false });
    const r = bakeTdValue(tr, timing(), [], undefined, o);
    expect(r.cubicKeys).toBe(0);
    expect(r.keys.every((k) => k.fn !== 'cubic')).toBe(true);
    expect(r.keys.length).toBeGreaterThan(20);
    expect(r.worstError).toBeLessThanOrEqual(TD_TARGET);
    expect(frameWorst(tr, timing(), r.keys, o)).toBeLessThanOrEqual(TD_TARGET);
  });

  it('lo > hi runs backwards', () => {
    const tr = lane([[0, 0, 'linear'], [8, 1, 'linear']]);
    const o = target({ lo: 10, hi: -10 });
    const r = bakeTdValue(tr, timing(), [], undefined, o);
    const ev = makeTdEvaluator(r.keys, 60);
    expect(ev.frame(0)).toBe(10);
    expect(ev.frame(120)).toBeCloseTo(0, 9);
    expect(ev.frame(240)).toBe(-10);
    expect(r.worstError).toBeLessThan(1e-7);
  });

  it('values outside 0..1 throw INVALID_KEYS', () => {
    const e = (() => { try { bakeTdValue(lane([[0, 0, 'linear'], [4, 1.5, 'linear']]), timing(), [], undefined, target()); } catch (x) { return x; } return null; })();
    expect(e).toBeInstanceOf(BakeError);
    expect((e as BakeError).code).toBe('INVALID_KEYS');
  });

  it('a binding range clamps only in the audit', () => {
    const tr = lane([[0, 0, 'linear'], [8, 1, 'linear']]);
    const r = bakeTdValue(tr, timing(), [], undefined, target({ lo: -1, hi: 2, range: [0, 1] }));
    expect(r.keys[0].v).toBe(-1);
    expect(Math.max(...r.keys.map((k) => k.v))).toBe(2);
    expect(r.worstError).toBeLessThan(1e-7);
  });

  it('strict:false reports instead of throwing', () => {
    // a range TouchDesigner's float32 output cannot resolve: 1 unit at a million is 0.0625 per step
    const tr = lane([[0, 0, 'linear'], [8, 1, 'linear']], 'geo1 › Seed [1000000..1000001]');
    const o = target({ lo: 1e6, hi: 1e6 + 1 });
    let err: unknown = null;
    try { bakeTdValue(tr, timing(), [], undefined, o); } catch (x) { err = x; }
    expect(err).toBeInstanceOf(BakeError);
    expect((err as BakeError).code).toBe('FIDELITY_LIMIT');
    expect((err as BakeError).message).toMatch(/^geo1 › Seed \[1000000\.\.1000001\]: TouchDesigner/);
    expect((err as BakeError).trackId).toBe('kt1');
    const r = bakeTdValue(tr, timing(), [], undefined, { ...o, strict: false });
    expect(r.worstError).toBeGreaterThan(TD_TARGET);
    expect(r.misses).toBeGreaterThan(0);
  });

  it('bakes at the rate it is given', () => {
    const tr = lane([[0, 0, 'smooth'], [8, 1, 'linear']]);
    const at30 = bakeTdValue(tr, timing(), [], undefined, target({ rate: 30 }));
    const at60 = bakeTdValue(tr, timing(), [], undefined, target({ rate: 60 }));
    expect(at30.samples).toBe(20 * 30 + 1);
    expect(at60.samples).toBe(20 * 60 + 1);
    expect(at30.worstError).toBeLessThan(1e-7);
    expect(frameWorst(tr, timing(), at30.keys, target({ rate: 30 }))).toBeLessThan(1e-6);
  });

  it('keys strictly increase as TouchDesigner holds them, and the last one is closed', () => {
    const tr = lane([[0, 0, 'stepped'], [0, 1, 'stepped'], [0.0001, 0, 'smooth'], [3, 1, 'stepped'], [3, 0.4, 'linear'], [3.001, 0.6, 'easein'], [9, 0]]);
    const r = bakeTdValue(tr, timing(), [], undefined, target({ durationSec: 600 }));
    for (let i = 1; i < r.keys.length; i++) {
      expect(r.keys[i].t).toBeGreaterThan(r.keys[i - 1].t);
      expect(tdKeyX(r.keys[i].t, 60)).toBeGreaterThan(tdKeyX(r.keys[i - 1].t, 60));
    }
    const [a, b] = r.keys.slice(-2);
    expect(a.fn).toBe('constant');
    expect(b).toEqual({ t: 600 + TD_CLOSING_SECONDS, v: a.v, fn: 'constant' });
  });

  it('moods are baked in', () => {
    const tr = lane([[0, 0, 'linear'], [8, 1, 'linear']]);
    const moods: EvalMood[] = [{ weight: 1, mods: { [moodKeyOf(tr)]: { gain: 0.5, offset: 0.1, invert: false } } }];
    const plain = bakeTdValue(tr, timing(), [], undefined, target());
    const moody = bakeTdValue(tr, timing(), moods, undefined, target());
    expect(moody.worstError).toBeLessThan(1e-7);
    expect(frameWorst(tr, timing(), moody.keys, target(), moods)).toBeLessThan(1e-7);
    const ev = makeTdEvaluator(moody.keys, 60), ev0 = makeTdEvaluator(plain.keys, 60);
    expect(ev.frame(240)).toBeCloseTo(evaluateScalarSorted(tr, timing(), moods, 4), 9);
    expect(Math.abs(ev.frame(240) - ev0.frame(240))).toBeGreaterThan(0.01);
  });
});

describe('tdBake — toggles, integers and menus', () => {
  it('a toggle bakes stepped 0/1 at the band switch', () => {
    // 125 BPM: the switch at beat 4 = 1.92 s, between frames 115 and 116
    const tr = lane([[0, 0.2, 'stepped'], [4, 0.8, 'stepped']], 'geo1 › Display');
    const r = bakeTdChoice(tr, timing(125), [], undefined, { values: tdChoiceValues('toggle', 0, 1)!, durationSec: 20, rate: 60 });
    // (its key a quarter frame after frame 115: the switch is only 0.2 frame after it)
    expect(r.keys.map((k) => [k.t, k.v, k.fn])).toEqual([[0, 0, 'constant'], [115.25 / 60, 1, 'constant'], [20 + TD_CLOSING_SECONDS, 1, 'constant']]);
    expect(r.switches).toBe(1);
    const ev = makeTdEvaluator(r.keys, 60);
    expect([ev.frame(115), ev.frame(116)]).toEqual([0, 1]);
    // on a frame (120 BPM, 2 s = frame 120): the frame AT the switch still shows the old band, as playback
    const r2 = bakeTdChoice(tr, timing(120), [], undefined, { values: [0, 1], durationSec: 20, rate: 60 });
    const ev2 = makeTdEvaluator(r2.keys, 60);
    expect([ev2.frame(120), ev2.frame(121)]).toEqual([0, 1]);
    expect(tdKeyX(r2.keys[1].t, 60)).toBe(121.25);
  });

  it('a menu bakes indices', () => {
    const tr = lane([[0, 0, 'linear'], [6, 1, 'linear']], 'geo1 › Mode');
    const values = tdChoiceValues('menu', 0, 1, ['calm', 'build', 'drop'])!;
    expect(values).toEqual([0, 1, 2]);
    const r = bakeTdChoice(tr, timing(), [], undefined, { values, durationSec: 20, rate: 60 });
    expect(r.keys.slice(0, -1).map((k) => k.v)).toEqual([0, 1, 2]);
    // 0 → 1 over 3 s crosses 1/3 at 1 s and 2/3 at 2 s
    expect(Math.abs(r.keys[1].t - 1)).toBeLessThan(1 / 60);
    expect(Math.abs(r.keys[2].t - 2)).toBeLessThan(1 / 60);
    expect(r.keys.every((k) => k.fn === 'constant')).toBe(true);
  });

  it('an integer parameter takes every integer of its range', () => {
    expect(tdChoiceValues('int', 2, 5)).toEqual([2, 3, 4, 5]);
    expect(tdChoiceValues('int', 3, 1)).toEqual([3, 2, 1]);
    expect(tdChoiceValues('float', 0, 1)).toBeNull();
    expect(() => tdChoiceValues('int', 0, 1e6)).toThrow(/narrower/);
  });

  it('two switches inside one frame are one (the later wins)', () => {
    // 0.8 → 0.2 at 2.005 s, back to 0.8 a millisecond later: no frame sees the 0.2
    const tr = lane([[0, 0.8, 'stepped'], [4.01, 0.2, 'stepped'], [4.012, 0.8, 'stepped']], 'geo1 › Display');
    const r = bakeTdChoice(tr, timing(), [], undefined, { values: [0, 1], durationSec: 20, rate: 60 });
    const ev = makeTdEvaluator(r.keys, 60);
    expect([ev.frame(119), ev.frame(120), ev.frame(121)]).toEqual([1, 1, 1]);
    expect(r.keys.slice(0, -1).map((k) => k.v)).toEqual([1]);
  });
});

// ---------- the scene TouchDesigner plays (cases measured in TouchDesigner 2025.33230) ----------

type Bound = { tr: EvalTrack; kind: 'float'; lo: number; hi: number } | { tr: EvalTrack; kind: 'choice'; values: number[] };
const smoothKeys = (pairs: [number, number][]): KfPoint[] => pairs.map(([b, v]) => [b, v, 'smooth']);
const steppedKeys = (pairs: [number, number][]): KfPoint[] => pairs.map(([b, v]) => [b, v, 'stepped']);
/** a strobe: 1 on every beat, 0 on every half beat, from `from` up to (not including) `to` */
const strobe = (from: number, to: number): [number, number][] => Array.from({ length: (to - from) * 2 }, (_, i) => [from + i / 2, i % 2 ? 0 : 1]);
/** a size pulse: 0.25, 0.45, 0.65 again and again, a key every 16 beats up to `last` */
const pulse = (last: number): [number, number][] => Array.from({ length: last / 16 + 1 }, (_, i) => [i * 16, [0.25, 0.45, 0.65][i % 3]]);
const named = (name: string, keys: KfPoint[], id: string): EvalTrack => ({ id, name, smooth: false, keys });

/** a scene of five lanes, as the TOUCHDESIGNER BRIDGE test scenes are: Hue, Size, Opacity, a Mode menu, a Strobe toggle */
function testScene(hue: [number, number][], size: [number, number][], opacity: KfPoint[], mode: [number, number][], strobes: [number, number][]): Bound[] {
  return [
    { tr: named('scene › Hue [0..1]', smoothKeys(hue), 'k1'), kind: 'float', lo: 0, hi: 1 },
    { tr: named('scene › Size [0.1..4]', smoothKeys(size), 'k2'), kind: 'float', lo: 0.1, hi: 4 },
    { tr: named('scene › Opacity [0..1]', opacity, 'k3'), kind: 'float', lo: 0, hi: 1 },
    { tr: named('scene › Mode [0..2]', steppedKeys(mode), 'k4'), kind: 'choice', values: [0, 1, 2] },
    { tr: named('scene › Strobe [0..1]', steppedKeys(strobes), 'k5'), kind: 'choice', values: [0, 1] },
  ];
}

/**
 * Bake every lane of a scene and play it as TouchDesigner does: each channel over the range the Strukture Timeline
 * component gives the scene (tdSceneEnd: its last key or its length, whichever is later, plus 10 s). Returns the
 * worst difference at a frame (share of the range) and the frames that differ, per lane.
 */
function playScene(lanes: Bound[], t: EvalTiming, D: number, rate = 60) {
  const baked = lanes.map((b) => (b.kind === 'float'
    ? bakeTdValue(b.tr, t, [], undefined, { lo: b.lo, hi: b.hi, durationSec: D, rate, strict: false }).keys
    : bakeTdChoice(b.tr, t, [], undefined, { values: b.values, durationSec: D, rate }).keys));
  const end = tdSceneEnd(baked.map((k) => k[k.length - 1].t), D);
  const evs = baked.map((k) => makeTdEvaluator(k, rate, end));
  const want = (b: Bound, k: number) => {
    const v = evaluateScalarSorted(b.tr, t, [], k / rate);
    return b.kind === 'float' ? b.lo + (b.hi - b.lo) * v : b.values[disguiseBand(v, b.values.length)];
  };
  const out = lanes.map((b, i) => {
    let worst = 0, worstAt = -1;
    const wrong: number[] = [];
    const scale = b.kind === 'float' ? Math.abs(b.hi - b.lo) : 1;
    for (let k = 0; k / rate <= D; k++) {
      const err = Math.abs(Math.fround(evs[i].frame(k)) - want(b, k)) / scale;
      if (err > worst) { worst = err; worstAt = k; }
      if (!(err <= TD_TARGET)) wrong.push(k);
    }
    return { name: b.tr.name, worst, worstAt, wrong: wrong.slice(0, 5) };
  });
  return { baked, end, evs, out, want };
}

describe('tdBake — the scene TouchDesigner plays', () => {
  const at77 = timing(77);
  const scene77 = () => testScene(
    [[0, 0.33], [32, 0.449], [64, 0.515], [96, 0.509], [128, 0.453], [160, 0.402], [192, 0.406], [224, 0.482]],
    pulse(240),
    smoothKeys([[0, 0], [8, 1], [64, 1], [128, 1], [192, 0.45]]),
    [[0, 0], [64, 0.5], [128, 1], [192, 0.5]],
    strobe(128, 144),
  );
  const at1286 = timing(128.6);
  const D6 = 303.78115646258505;
  const scene6 = () => testScene(
    [[0, 0], [32, 0.111], [64, 0.169], [96, 0.155], [128, 0.092], [160, 0.033], [192, 0.029], [224, 0.097], [256, 0.212], [288, 0.318], [320, 0.366],
      [352, 0.342], [384, 0.276], [416, 0.222], [448, 0.229], [480, 0.307], [512, 0.424], [544, 0.524], [576, 0.561], [608, 0.528], [640, 0.46]],
    pulse(640),
    [...smoothKeys([[0, 0], [8, 1], [64, 1], [128, 1], [192, 0.45], [256, 1], [320, 1], [384, 1], [448, 0.45], [512, 1], [576, 1], [639, 1]]), [647, 0]],
    [[0, 0], [64, 0.5], [128, 1], [192, 0.5], [256, 0], [320, 0.5], [384, 1], [448, 0.5], [512, 0], [576, 0.5], [640, 1]],
    [...strobe(128, 144), ...strobe(384, 400), ...strobe(640, 651), [651, 1]],
  );

  it('a 77 BPM strobe plays every frame on its band — the jump 1.08 ms before frame 6265 too', () => {
    // live: TouchDesigner showed 0 on frame 6265 (104.4167 s), one frame after the lane went to 1 at beat 134
    const D = 190.129875;
    const s = playScene(scene77(), at77, D);
    const strobeAt = (k: number) => s.evs[4].frame(k);
    expect(beatsToSec(134, 77)).toBeCloseTo(104.41558, 5);
    expect([strobeAt(6264), strobeAt(6265)]).toEqual([0, 1]);
    for (const lane of s.out) expect(lane, lane.name).toMatchObject({ wrong: [] });
  });

  it('a 128.6 BPM song of 303.8 s plays exactly to its end: the opacity fade, the last strobes', () => {
    // live: Opacity 0.500314 at 300 s where the lane is 0.5 (its 1 → 0 fade over beats 639 … 647), the strobe 0.0006
    // at 302.333 s where the lane is 1
    const s = playScene(scene6(), at1286, D6);
    const op = scene6()[2].tr;
    expect(evaluateScalarSorted(op, at1286, [], 300)).toBeCloseTo(0.5, 12);
    expect(Math.abs(Math.fround(s.evs[2].frame(18000)) - 0.5)).toBeLessThanOrEqual(1e-6);
    expect(s.evs[4].frame(18140)).toBe(s.want(scene6()[4], 18140));
    for (const lane of s.out) expect(lane, lane.name).toMatchObject({ wrong: [] });
    for (const lane of s.out.slice(0, 3)) expect(lane.worst, lane.name).toBeLessThan(1e-6);
  });

  it('every channel closes on the same whole second after the song, so the scene’s range is a whole number of frames', () => {
    for (const [lanes, t, D] of [[scene77(), at77, 190.129875], [scene6(), at1286, D6]] as const) {
      const s = playScene(lanes, t, D);
      const closes = s.baked.map((k) => k[k.length - 1].t);
      expect(new Set(closes).size).toBe(1);
      expect(Number.isInteger(closes[0])).toBe(true);
      expect(closes[0]).toBeGreaterThanOrEqual(D + TD_CLOSING_SECONDS);
      expect(closes[0]).toBeLessThan(D + TD_CLOSING_SECONDS + 1);
      expect(Number.isInteger(60 * s.end)).toBe(true);
    }
    // a flat lane too, at 30 fps
    const flat = bakeTdValue(lane([]), timing(), [], 0.5, target({ durationSec: 12.34, rate: 30 }));
    expect(flat.keys).toEqual([{ t: 0, v: 0.5, fn: 'constant' }, { t: 14, v: 0.5, fn: 'constant' }]);
  });

  it('a jump key keeps a quarter frame clear of both frames around it', () => {
    for (const [lanes, t, D] of [[scene77(), at77, 190.129875], [scene6(), at1286, D6]] as const) {
      const s = playScene(lanes, t, D);
      for (const keys of s.baked.slice(3)) {
        for (const k of keys.slice(1, -1)) {
          const x = tdKeyX(k.t, 60), f = x - Math.floor(x);
          expect(f, `${k.t} s`).toBeGreaterThanOrEqual(0.25);
          expect(f, `${k.t} s`).toBeLessThanOrEqual(0.75);
        }
      }
    }
  });

  it('a stepped value lane jumps on its frame at 77 BPM — just before a frame, exactly on one, late in a long song', () => {
    // beat 134 = 104.41558 s, 1.08 ms before frame 6265; beat 154 = 120 s = frame 7200 exactly (the instant itself
    // still plays the old value, frame 7201 the new); beat 380 = 296.10390 s, late in a 300 s song
    const tr = lane([[0, 0.25, 'stepped'], [134, 0.75, 'stepped'], [154, 0.125, 'stepped'], [380, 0.625, 'stepped'], [381, 0.375, 'linear'], [384, 0.5, 'stepped']]);
    const o = target({ durationSec: 300.4123 });
    const r = bakeTdValue(tr, at77, [], undefined, o);
    expect(r.worstError).toBeLessThan(1e-7);
    expect(r.timed).toBe(0);
    const ev = sceneEv(r.keys, o);
    const f = (k: number) => Math.fround(ev.frame(k));
    const lv = (k: number) => evaluateScalarSorted(tr, at77, [], k / 60);
    expect([f(6264), f(6265)]).toEqual([0.25, 0.75]);
    expect([lv(7199), lv(7201)]).toEqual([0.75, 0.125]);
    expect([f(7199), f(7200), f(7201)]).toEqual([lv(7199), lv(7200), lv(7201)]);
    const k380 = Math.ceil(beatsToSec(380, 77) * 60);
    expect([f(k380 - 1), f(k380)]).toEqual([0.125, 0.625]);
    expect(frameWorst(tr, at77, r.keys, o)).toBeLessThan(1e-7);
  });
});
