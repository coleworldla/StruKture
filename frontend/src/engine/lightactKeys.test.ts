/**
 * KEYS FROM LIGHTACT [0.57.0]: a LightAct control's keys as a lane — placed on the song's tempo map, and played back
 * by StruKture as LightAct plays them (straight lines, a Stepped key held to the next one).
 */
import { describe, expect, it } from 'vitest';
import { laneKeysFromLightAct, lightActKeysText, playsKeys, type LaControlKeys } from './lightactKeys';
import { evaluateScalar } from './parameterEvaluation';
import type { TempoRange } from './tempoMap';

const control = (keys: [number, number, number][], layer_seconds = 8, more: Partial<LaControlKeys> = {}): LaControlKeys =>
  ({ variable_id: 4001, curve_id: 4002, layer_id: 400, layer_start_seconds: 0, layer_seconds, plays: true, keys, unmeasured_modes: [], ...more });

/** how LightAct plays the keys, as measured and as the export assumes: straight lines; a Stepped (2) key holds to the next one */
function lightact(keys: [number, number, number][], size: number, sec: number): number {
  const x = sec / Math.fround(size);
  if (x <= keys[0][0]) return keys[0][1];
  for (let i = 0; i < keys.length - 1; i++) {
    const [x0, y0, m] = keys[i], [x1, y1] = keys[i + 1];
    if (x < x1) return m === 2 ? y0 : y0 + (y1 - y0) * ((x - x0) / (x1 - x0));
  }
  return keys[keys.length - 1][1];
}

// keyed by hand as LightAct writes it: endpoints mode 0, a Linear key, a Stepped key
const HAND: [number, number, number][] = [[0, 0.5, 0], [0.25, 0.8, 1], [0.5, 0.2, 2], [1, 0.9, 0]];
const STEADY = { beatDur: 0.5 };

describe('laneKeysFromLightAct', () => {
  it('places each key at its share of the layer, on the song\'s beats, with LightAct\'s modes', () => {
    const r = laneKeysFromLightAct(control(HAND), STEADY, 8);
    expect(r.keys).toEqual([[0, 0.5, 'linear'], [4, 0.8, 'linear'], [8, 0.2, 'stepped'], [16, 0.9, 'linear']]);
    expect(r).toMatchObject({ read: 4, stepped: 1, unknownModes: 0, pastEnd: 0 });
    expect(lightActKeysText(r)).toBe('4 keys · 1 stepped');
  });

  it('plays back what LightAct plays — through a tempo change, a ramp, a held step', () => {
    const map: TempoRange[] = [{ start: 0, bpm: 120 }, { start: 3, bpm: 90 }, { start: 5.5, bpm: 140 }];
    const timing = { beatDur: 0.5, tempoMap: map };
    const keys: [number, number, number][] = [[0, 0.1, 0], [0.1, 0.1, 1], [0.3, 0.95, 1], [0.42, 0.4, 2], [0.61, 0.7, 1], [0.8, 0.05, 1], [1, 0.6, 0]];
    const size = 9.37;
    const r = laneKeysFromLightAct(control(keys, size), timing, 20);
    const lane = { id: 'op', name: 'Opacity', smooth: false, keys: r.keys };
    let worst = 0;
    for (let i = 0; i <= 2000; i++) {
      const sec = (i / 2000) * Math.fround(size);
      // a held step jumps AT the next key: one instant either side is not compared
      if (keys.some(([x]) => Math.abs(x * Math.fround(size) - sec) < 1e-6)) continue;
      worst = Math.max(worst, Math.abs(evaluateScalar(lane, timing, [], sec) - lightact(keys, size, sec)));
    }
    expect(worst).toBeLessThan(1e-5);
    // the ramp from 0.3 (2.81 s) to 0.42 (3.94 s) crosses the change to 90 BPM at 3 s: one key there, on the ramp
    expect(r.tempoKeys).toBe(1);
    const at3 = 0.95 + (0.4 - 0.95) * ((3 - 0.3 * Math.fround(size)) / (0.12 * Math.fround(size)));
    expect(r.keys.find((k) => k[0] === 6)).toEqual([6, Math.round(at3 * 1e6) / 1e6, 'linear']);
  });

  it('a layer longer than the song ends at the song\'s end, on the value the curve has there', () => {
    // 6 s of song on an 8 s layer: the ramp from 0.8 (2 s) to 0.2 (4 s) is whole, the key at 8 s is past the end
    const linear = laneKeysFromLightAct(control([[0, 0.5, 0], [0.25, 0.8, 1], [0.5, 0.2, 1], [1, 0.9, 0]]), STEADY, 6);
    expect(linear.keys).toEqual([[0, 0.5, 'linear'], [4, 0.8, 'linear'], [8, 0.2, 'linear'], [12, 0.55, 'linear']]);
    expect(linear.pastEnd).toBe(1);
    expect(lightActKeysText(linear)).toBe('4 keys · 1 past the song\'s end (6.00 s) left out, its value there kept');
    // after a Stepped key the value held there is the step's
    const held = laneKeysFromLightAct(control(HAND), STEADY, 6);
    expect(held.keys.at(-1)).toEqual([12, 0.2, 'linear']);
    // a key exactly on the song's end is the end
    expect(laneKeysFromLightAct(control(HAND), STEADY, 8).pastEnd).toBe(0);
    // … and so is one a float32 layer as long as the song puts a few microseconds past it (213.3 → 213.30000305)
    const long = laneKeysFromLightAct(control([[0, 0, 0], [1, 1, 0]], 213.3), STEADY, 213.3);
    expect(long.pastEnd).toBe(0);
    expect(long.keys).toEqual([[0, 0, 'linear'], [426.6, 1, 'linear']]);
  });

  it('keeps at most two keys a beat — LightAct\'s cut, and never three', () => {
    const r = laneKeysFromLightAct(control([[0, 0, 0], [0.5, 0.2, 1], [0.5, 0.5, 1], [0.5, 1, 1], [1, 1, 0]]), STEADY, 8);
    expect(r.keys).toEqual([[0, 0, 'linear'], [8, 0.2, 'linear'], [8, 1, 'linear'], [16, 1, 'linear']]);
  });

  it('a mode no measured file has is read as linear and said', () => {
    const r = laneKeysFromLightAct(control([[0, 0, -2], [0.5, 1, 7], [1, 0, 0]], 8, { unmeasured_modes: [7] }), STEADY, 8);
    expect(r.keys.map((k) => k[2])).toEqual(['linear', 'linear', 'linear']);
    // -2 (found only on flat curves) and 7 (never found): neither was measured playing
    expect(r.unknownModes).toBe(2);
    expect(lightActKeysText(r)).toContain('2 with a mode whose playing was never measured, read as linear');
  });

  it('reads the layer\'s length as LightAct holds it (float32) and keeps values inside 0…1', () => {
    const r = laneKeysFromLightAct(control([[0, -0.2, 0], [1, 1.3, 0]], 109.565), { beatDur: 0.5 }, 200);
    expect(r.keys[1][0]).toBe(Math.round((Math.fround(109.565) / 0.5) * 1e6) / 1e6);
    expect(r.keys.map((k) => k[1])).toEqual([0, 1]);
  });
});

describe('playsKeys', () => {
  it('only a curve LightAct plays and that changes has keys worth bringing in', () => {
    expect(playsKeys({ lightact_keys: { keys: 4, plays: true, varies: true } })).toBe(true);
    expect(playsKeys({ lightact_keys: { keys: 4, plays: false, varies: true } })).toBe(false);
    expect(playsKeys({ lightact_keys: { keys: 2, plays: true, varies: false } })).toBe(false);
    expect(playsKeys({ lightact_keys: null })).toBe(false);
    expect(playsKeys(undefined)).toBe(false);
  });
});
