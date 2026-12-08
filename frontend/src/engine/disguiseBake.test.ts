import { describe, expect, it } from 'vitest';
import { evaluateScalar, type EvalTiming, type EvalTrack } from './parameterEvaluation';
import type { KfPoint } from './state';
import { D3_CUBIC, D3_SELECT, D3_T_EPSILON, d3Eval } from './disguiseEval';
import { DISGUISE_TARGET, bakeDisguiseChoice, bakeDisguiseValue, beatToSong, choiceKeys, minKeySeconds, songToBeat, type DisguiseValueTarget } from './disguiseBake';

const timing = (bpm = 120): EvalTiming => ({ beatDur: 60 / bpm });
const lane = (keys: KfPoint[], smooth = false): EvalTrack => ({ id: 'kt1', name: 'Screen › brightness', smooth, keys });
const target = (o: Partial<DisguiseValueTarget> = {}): DisguiseValueTarget => ({ bpm: 120, startBeat: 0, lo: 0, hi: 1, durationSec: 20, ...o });

/** |Designer field − lane| over a dense grid, skipping `skip` seconds around each listed jump */
function worstOver(tr: EvalTrack, t: EvalTiming, keys: ReturnType<typeof bakeDisguiseValue>['keys'], o: DisguiseValueTarget, jumps: number[] = [], skip = 0.002): number {
  let worst = 0;
  for (let i = 0; i <= 4000; i++) {
    const sec = (o.durationSec * i) / 4000;
    if (jumps.some((j) => sec > j - skip && sec < j + 1e-6)) continue;
    const field = d3Eval(keys, songToBeat(o, sec), o.range ?? null);
    const want = o.lo + (o.hi - o.lo) * evaluateScalar(tr, t, [], sec);
    worst = Math.max(worst, Math.abs(field - want) / Math.abs(o.hi - o.lo || 1));
  }
  return worst;
}

describe('disguiseBake — value fields', () => {
  it('a lane with no key is one held value', () => {
    const r = bakeDisguiseValue(lane([]), timing(), [], 0.25, target());
    expect(r.keys.length).toBeLessThanOrEqual(2);
    expect(r.keys[0]).toEqual([0, Math.fround(0.25), D3_SELECT]);
    expect(r.worstError).toBe(0);
  });

  it('a STEPPED jump lands exactly on its own time (a Designer step is a true step)', () => {
    // 120 BPM song: beat 4 = 2.0 s; Designer track at 120 BPM too, START AT beat 0
    const tr = lane([[0, 0, 'stepped'], [4, 1, 'stepped'], [8, 0.5, 'stepped']]);
    const o = target();
    const r = bakeDisguiseValue(tr, timing(), [], undefined, o);
    expect(r.jumps).toBe(2);
    const b = songToBeat(o, 2.0);
    expect(d3Eval(r.keys, b - 1e-9)).toBe(0);
    expect(d3Eval(r.keys, b)).toBe(1);
    expect(d3Eval(r.keys, songToBeat(o, 4.0) - 1e-9)).toBe(1);
    expect(d3Eval(r.keys, songToBeat(o, 4.0))).toBe(0.5);
    expect(r.keys.every((k, i) => i === 0 || k[0] - r.keys[i - 1][0] >= D3_T_EPSILON - 1e-12)).toBe(true);
  });

  it('a linear lane is a handful of linear keys, exact', () => {
    const tr = lane([[0, 0, 'linear'], [8, 1, 'linear'], [16, 0, 'linear']]);
    const o = target();
    const r = bakeDisguiseValue(tr, timing(), [], undefined, o);
    expect(r.keys.length).toBeLessThanOrEqual(5);
    expect(worstOver(tr, timing(), r.keys, o)).toBeLessThan(1e-6);
  });

  it('a smooth pulse goes out as Designer’s own cubic keys', () => {
    const tr = lane([[0, 0, 'smooth'], [4, 1, 'smooth'], [8, 0, 'smooth'], [12, 1, 'smooth']]);
    const o = target();
    const r = bakeDisguiseValue(tr, timing(), [], undefined, o);
    expect(r.cubicKeys).toBeGreaterThanOrEqual(3);
    expect(r.keys.length).toBeLessThanOrEqual(6);
    expect(worstOver(tr, timing(), r.keys, o)).toBeLessThan(1e-6);
  });

  it('a smooth rise through a middle key (Designer would give it a slope) becomes linear keys within the target', () => {
    const tr = lane([[0, 0, 'smooth'], [4, 0.5, 'smooth'], [8, 1, 'smooth']]);
    const o = target();
    const r = bakeDisguiseValue(tr, timing(), [], undefined, o);
    expect(r.worstError).toBeLessThanOrEqual(DISGUISE_TARGET);
    expect(worstOver(tr, timing(), r.keys, o)).toBeLessThanOrEqual(DISGUISE_TARGET);
    expect(r.keys.length).toBeGreaterThan(10);
  });

  it('eases are subdivided within the target and the keys stay apart', () => {
    const tr = lane([[0, 0, 'easein'], [6, 1, 'easeout'], [12, 0.2, 'bend:0.6'], [20, 0.9, 'ease:2,0.5'], [30, 0.1, 'linear']]);
    const o = target();
    const r = bakeDisguiseValue(tr, timing(), [], undefined, o);
    expect(worstOver(tr, timing(), r.keys, o)).toBeLessThanOrEqual(DISGUISE_TARGET);
    for (let i = 1; i < r.keys.length; i++) expect(r.keys[i][0] - r.keys[i - 1][0]).toBeGreaterThanOrEqual(D3_T_EPSILON - 1e-12);
  });

  it('maps song seconds onto the Designer track’s own tempo and START AT', () => {
    // the song runs at 100 BPM, the Designer track at 120 BPM, the song starts on its beat 8
    const tr = lane([[0, 0, 'stepped'], [5, 1, 'stepped']]);        // beat 5 at 100 BPM = 3.0 s
    const o = target({ bpm: 120, startBeat: 8 });
    const r = bakeDisguiseValue(tr, timing(100), [], undefined, o);
    expect(r.keys[0][0]).toBe(8);
    const jump = songToBeat(o, 3.0);
    expect(jump).toBeCloseTo(14, 12);
    expect(d3Eval(r.keys, jump - 1e-9)).toBe(0);
    expect(d3Eval(r.keys, jump)).toBe(1);
    expect(beatToSong(o, jump)).toBeCloseTo(3, 12);
  });

  it('runs the lane onto the binding’s range, backwards too', () => {
    const tr = lane([[0, 0, 'linear'], [8, 1, 'linear']]);
    const o = target({ lo: 360, hi: -360 });
    const r = bakeDisguiseValue(tr, timing(), [], undefined, o);
    expect(r.keys[0][1]).toBe(360);
    expect(d3Eval(r.keys, songToBeat(o, 2))).toBeCloseTo(0, 3);
    expect(worstOver(tr, timing(), r.keys, o)).toBeLessThan(1e-6);
  });

  it('a cut drawn key-on-key after a ramp lands on its time; only the hold window differs', () => {
    const tr = lane([[0, 0, 'linear'], [4, 0.8, 'linear'], [4, 0.1, 'linear'], [8, 0.4, 'linear']]);
    const o = target();
    const r = bakeDisguiseValue(tr, timing(), [], undefined, o);
    expect(r.jumps).toBe(1);
    expect(d3Eval(r.keys, songToBeat(o, 2.0))).toBeCloseTo(0.1, 6);
    expect(r.holdMs).toBeLessThanOrEqual(Math.max(1, 2 * minKeySeconds(120) * 1000) + 1e-9);
    expect(worstOver(tr, timing(), r.keys, o, [2.0])).toBeLessThanOrEqual(DISGUISE_TARGET);
  });

  it('refuses a lane outside 0…1', () => {
    expect(() => bakeDisguiseValue(lane([[0, 1.5, 'linear']]), timing(), [], undefined, target())).toThrow(/outside 0…1/);
  });

  it('survives a seeded fuzz of nasty lanes (steps, stacked keys, every mode, odd tempos)', () => {
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const modes = ['linear', 'smooth', 'stepped', 'easein', 'easeout', 'bend:-0.7', 'ease:1.5,0'] as const;
    for (let n = 0; n < 40; n++) {
      const keys: KfPoint[] = [];
      let b = 0;
      for (let i = 0; i < 3 + Math.floor(rnd() * 12); i++) {
        b += [0, 0.0005, 0.25, 1, 2, 4][Math.floor(rnd() * 6)];
        keys.push([b, Math.round(rnd() * 1000) / 1000, modes[Math.floor(rnd() * modes.length)]]);
      }
      const songBpm = 70 + rnd() * 100, trackBpm = 60 + rnd() * 120;
      const o = target({ bpm: trackBpm, startBeat: Math.floor(rnd() * 16), durationSec: (b + 4) * 60 / songBpm });
      const tr = lane(keys);
      const r = bakeDisguiseValue(tr, timing(songBpm), [], undefined, o);
      expect(r.worstError).toBeLessThanOrEqual(DISGUISE_TARGET);
      for (let i = 1; i < r.keys.length; i++) expect(r.keys[i][0] - r.keys[i - 1][0]).toBeGreaterThanOrEqual(D3_T_EPSILON - 1e-9);
    }
  });
});

describe('disguiseBake — choices', () => {
  it('switches at the step and where an eased piece crosses a band edge', () => {
    const tr = lane([[0, 0, 'stepped'], [4, 0.9, 'linear'], [8, 0.1, 'linear']]);
    const r = bakeDisguiseChoice(tr, timing(), [], undefined, { bpm: 120, startBeat: 0, count: 3, durationSec: 6 });
    expect(r.switches[0]).toMatchObject({ beat: 0, band: 0 });
    expect(r.switches[1].seconds).toBeCloseTo(2, 9);
    expect(r.switches[1].band).toBe(2);
    // falling from 0.9 to 0.1 over beats 4…8: crosses 2/3 at 0.9 − 0.8u = 2/3 → u = 0.2917, then 1/3 at u = 0.7083
    expect(r.switches[2].seconds).toBeCloseTo(2 + 2 * ((0.9 - 2 / 3) / 0.8), 6);
    expect(r.switches[3].seconds).toBeCloseTo(2 + 2 * ((0.9 - 1 / 3) / 0.8), 6);
    const keys = choiceKeys(r, [4, 8, 15]);
    expect(keys.map((k) => k[1])).toEqual([4, 15, 8, 4]);
    expect(keys.every((k) => k[2] === D3_SELECT)).toBe(true);
  });
});

describe('disguiseBake — the measured interpolation the baker relies on', () => {
  it('D3_CUBIC is 2, select 0 (d3.Key)', () => {
    expect(D3_CUBIC).toBe(2);
    expect(D3_SELECT).toBe(0);
  });
});
