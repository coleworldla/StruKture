/** fpsRational [0.41.0]: every TIMECODE rate as the exact ratio a Level Sequence takes. */
import { describe, expect, it } from 'vitest';
import { FPS_OPTIONS, fpsRational } from './smpte';

describe('fpsRational [0.41.0]', () => {
  it('gives each of the six TIMECODE rates its exact ratio', () => {
    const want: Record<(typeof FPS_OPTIONS)[number], { fpsRational: [number, number]; df: boolean; nominal: number }> = {
      '23.976': { fpsRational: [24000, 1001], df: false, nominal: 24 },
      '24': { fpsRational: [24, 1], df: false, nominal: 24 },
      '25': { fpsRational: [25, 1], df: false, nominal: 25 },
      '29.97 NDF': { fpsRational: [30000, 1001], df: false, nominal: 30 },
      '29.97 DF': { fpsRational: [30000, 1001], df: true, nominal: 30 },
      '30': { fpsRational: [30, 1], df: false, nominal: 30 },
    };
    for (const sel of FPS_OPTIONS) expect(fpsRational(sel), sel).toEqual(want[sel]);
    expect(Object.keys(want).sort()).toEqual([...FPS_OPTIONS].sort());
  });

  it('reads anything else as TIMECODE does: 30', () => {
    expect(fpsRational(undefined)).toEqual({ fpsRational: [30, 1], df: false, nominal: 30 });
    expect(fpsRational('29.97DF')).toEqual({ fpsRational: [30, 1], df: false, nominal: 30 });
  });
});
