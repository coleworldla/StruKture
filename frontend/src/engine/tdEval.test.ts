import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TD_SCENE_PAD_SECONDS, fromTuples, makeTdEvaluator, tdEval, tdFrameValue, tdKeyX, tdSceneEnd, toTuples, type TdKey } from './tdEval';
import type { TdKeyTuple } from './tdProtocol';

// TouchDesigner's measured key maths (tests run in frontend/)
const golden = JSON.parse(readFileSync(resolve(process.cwd(), '..', 'touchdesigner', 'Struks_TD_kit', 'tests', 'fixtures', 'timeline', 'td_keys_golden.json'), 'utf8')) as {
  rate: number; cubicIsHermite: boolean; notes: string[];
  cases: { name: string; keys: TdKeyTuple[]; samples: [number, number][]; modelMaxErr: number }[];
};

describe('tdEval — TouchDesigner’s key curves', () => {
  it('matches TouchDesigner on every golden case', () => {
    expect(golden.cases.length).toBeGreaterThanOrEqual(7);
    for (const c of golden.cases) {
      if (!golden.cubicIsHermite && c.keys.some((k) => k[2] === 'cubic')) {
        console.warn(`tdEval: ${c.name} skipped — cubic() is not a Hermite in this golden table (${golden.notes.find((n) => /cubic/.test(n)) ?? 'see its notes'})`);
        continue;
      }
      const keys = fromTuples(c.keys);
      for (const [t, v] of c.samples) {
        const got = tdEval(keys, t, golden.rate);
        expect(Math.abs(got - v), `${c.name} @ ${t}`).toBeLessThanOrEqual(c.modelMaxErr + 1e-12);
        expect(Math.abs(got - v), `${c.name} @ ${t}`).toBeLessThanOrEqual(1e-6 * Math.max(1, Math.abs(v)));
      }
    }
  });

  it('the late case needs the index in double from the float32 time', () => {
    const c = golden.cases.find((x) => x.name === 'late')!;
    const keys = fromTuples(c.keys);
    const f32Index = (t: number) => { const x = Math.fround(1 + golden.rate * Math.fround(t)); const k = Math.floor(x); const f = x - k; return (1 - f) * tdFrameValue(keys, k - 1, golden.rate) + f * tdFrameValue(keys, k, golden.rate); };
    const worst = (fn: (t: number) => number) => Math.max(...c.samples.map(([t, v]) => Math.abs(fn(t) - v)));
    expect(worst((t) => tdEval(keys, t, golden.rate))).toBeLessThanOrEqual(c.modelMaxErr + 1e-12);
    expect(worst(f32Index)).toBeGreaterThan(1e-5);
  });

  it('holds before the first and after the last key', () => {
    const keys = fromTuples([[1, 2, 'linear'], [2, 6, 'linear']]);
    expect(tdEval(keys, 0, 60)).toBe(2);
    expect(tdEval(keys, -3, 60)).toBe(2);
    expect(tdEval(keys, 5, 60)).toBe(6);
    // a constant last segment holds the key before it: the last key's own value is never reached
    const steps = fromTuples([[0, 1, 'constant'], [1, 4, 'constant']]);
    expect(tdEval(steps, 0.5, 60)).toBe(1);
    expect(tdEval(steps, 3, 60)).toBe(1);
    expect(tdEval(fromTuples([[0, 7, 'cubic', 1, 1]]), 9, 60)).toBe(7);
  });

  it('samples whole frames and blends between them', () => {
    const keys = fromTuples([[0, 0, 'constant'], [1.5, 4, 'constant'], [3, 4, 'constant']]);
    expect(tdFrameValue(keys, 89, 60)).toBe(0);
    expect(tdFrameValue(keys, 90, 60)).toBe(4);
    // a quarter frame before the step: three quarters of the way from frame 89's value to frame 90's
    expect(tdEval(keys, 1.5 - 0.25 / 60, 60)).toBeCloseTo(3, 4);
    const ev = makeTdEvaluator(keys, 60);
    expect(ev.frame(90)).toBe(4);
    expect(ev.at(1.5 - 0.25 / 60)).toBe(tdEval(keys, 1.5 - 0.25 / 60, 60));
    expect(tdKeyX(1.5, 60)).toBe(91);
    expect(tdKeyX(600.0001, 60)).toBe(Math.fround(36001.006));
  });

  it('a scene range that is not a whole number of frames stretches the frames over it (measured live)', () => {
    // a ramp whose value is its own frame position minus one: what a frame shows says where TouchDesigner sampled it
    const ramp = fromTuples([[0, 0, 'linear'], [400, 24000, 'linear']]);
    const lag = (end: number, x: number) => x - 1 - makeTdEvaluator(ramp, 60, end).frame(x - 1);
    // the scene's range ends at its last key or its length, whichever is later, plus TD_SCENE_PAD_SECONDS
    expect(TD_SCENE_PAD_SECONDS).toBe(10);
    expect(tdSceneEnd([112.8, 191.13], 190.129875)).toBeCloseTo(201.13, 12);
    expect(tdSceneEnd([12], null)).toBe(22);
    // TouchDesigner 2025.33230, a scene ending at 200.129875 s (12007.7925 frames): frame position 6226 played the curve
    // 0.1079 frames late, 10876 0.1885 late; 314.7325 s (18883.95 frames): 18091 0.0469 late; 242.5 s (14550): exact
    expect(lag(200.129875, 6226)).toBeCloseTo(0.1079, 2);
    expect(lag(200.129875, 10876)).toBeCloseTo(0.1885, 2);
    expect(lag(314.7325038880249, 18091)).toBeCloseTo(0.0469, 2);
    expect(Math.abs(lag(242.5, 6226))).toBeLessThan(1e-9);
    expect(Math.abs(lag(242.5, 13681))).toBeLessThan(1e-9);
    // which is how a step played a frame late there: its key 0.065 frame before frame 6265's position held the old
    // value on frame 6265, while a key 0.21 frame before frame 6008's played on time
    const steps = fromTuples([[0, 0, 'constant'], [100.12987012987013, 1, 'constant'], [104.41558441558442, 0, 'constant'], [112.8, 0, 'constant']]);
    const late = makeTdEvaluator(steps, 60, 200.129875);
    expect([late.frame(6007), late.frame(6008), late.frame(6264), late.frame(6265), late.frame(6266)]).toEqual([0, 1, 1, 1, 0]);
    const whole = makeTdEvaluator(steps, 60, 202);
    expect([whole.frame(6264), whole.frame(6265)]).toEqual([1, 0]);
    // and with no range the frames sit on whole positions (the golden cases' 700 s is 42000 frames)
    expect(makeTdEvaluator(ramp, 60, 700).frame(6225)).toBe(makeTdEvaluator(ramp, 60).frame(6225));
    expect(makeTdEvaluator(ramp, 60).frame(6225)).toBeCloseTo(6225, 9);
  });

  it('round-trips tuples', () => {
    const t: TdKeyTuple[] = [[0, 0, 'constant'], [1, 2, 'linear'], [2, 5, 'cubic', 3, -2], [3.5, 1, 'linear']];
    const k: TdKey[] = fromTuples(t);
    expect(k[2]).toEqual({ t: 2, v: 5, fn: 'cubic', inSlope: 3, outSlope: -2 });
    expect(k[1]).toEqual({ t: 1, v: 2, fn: 'linear' });
    expect(toTuples(k)).toEqual(t);
  });
});
