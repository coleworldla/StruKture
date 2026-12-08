import { describe, expect, it } from 'vitest';
import { parseTc, tcFps, tcToSec } from '@/time/smpte';
import { deckReseekEverySec, fmtRate, offsetProblem, tcStepEverySec } from './util';

/** 0.39.0 SHOW CHECK — what counts as a TC offset that is not a timecode (tc-offset-invalid reads offsetProblem). */
describe('offsetProblem', () => {
  it('a 29.97 DF label on a frame drop-frame skips reads as typed: whole minutes are no problem there', () => {
    for (const label of ['01:05:00:00', '01:12:00:00', '00:01:00:01', '01:05:00;00']) {
      expect(parseTc(label, '29.97 DF').ok, label).toBe(false);
      expect(offsetProblem(label, '29.97 DF'), label).toBeNull();
    }
    // read as typed: two frames before the house clock's first frame of that minute (01:05:00;02)
    expect(tcToSec('01:05:00:02', tcFps('29.97 DF').fps) - tcToSec('01:05:00:00', tcFps('29.97 DF').fps)).toBeCloseTo(2 / 29.97, 6);
    // every tenth minute keeps its frames 00 and 01: valid anyway
    expect(offsetProblem('01:10:00:00', '29.97 DF')).toBeNull();
    // at the other rates a whole minute is a timecode like any other
    for (const rate of ['23.976', '24', '25', '29.97 NDF', '30']) expect(offsetProblem('01:05:00:00', rate), rate).toBeNull();
  });

  it('a label that is not a timecode keeps parseTc\'s reason, at 29.97 DF too', () => {
    expect(offsetProblem('01:00:00:29', '25')).toBe('frames run 00–24 at 25');
    expect(offsetProblem('01:05:00:30', '29.97 DF')).toBe('frames run 00–29 at 29.97 DF');
    expect(offsetProblem('24:05:00:00', '29.97 DF')).toBe('hours run 00–23');
    expect(offsetProblem('01:65:00:00', '29.97 DF')).toBe('minutes run 00–59');
    expect(offsetProblem('soon', '29.97 DF')).toBe('a timecode reads HH:MM:SS:FF');
    // a dropped frame needs a whole minute: 01:05:01:00 exists, 01:05:00:02 too
    expect(offsetProblem('01:05:01:00', '29.97 DF')).toBeNull();
    expect(offsetProblem('01:05:00:02', '29.97 DF')).toBeNull();
  });
});

/** 0.40.0: one step-cadence formula for pb-tempo-off, tc-out-deck-pitch and the TIMECODE OUT dots (X13). */
describe('step cadences', () => {
  it('a Generator output re-seeks every 2 s from ±2 %, less often closer to ×1.00, never at ×1.00', () => {
    expect(tcStepEverySec(1.02)).toBe(2);
    expect(tcStepEverySec(0.97)).toBe(2);
    expect(tcStepEverySec(0.95)).toBe(2);
    expect(tcStepEverySec(0.99)).toBe(4);
    expect(tcStepEverySec(1.004)).toBe(10);
    expect(tcStepEverySec(1)).toBe(Infinity);
    expect(tcStepEverySec(1.0004)).toBe(Infinity);
  });

  it('DECK SYNC re-seeks a ×1.00 transport onto a deck off 0 % pitch, at most every half second', () => {
    expect(deckReseekEverySec(2)).toBe(2);
    expect(deckReseekEverySec(-2)).toBe(2);
    expect(deckReseekEverySec(0.5)).toBe(8);
    expect(deckReseekEverySec(16)).toBe(0.5);
    expect(deckReseekEverySec(0)).toBe(Infinity);
    expect(deckReseekEverySec(0.04)).toBe(Infinity);
  });

  it('fmtRate: two decimals when the rate is a whole percent, three otherwise', () => {
    expect(fmtRate(1.02)).toBe('1.02');
    expect(fmtRate(0.97)).toBe('0.97');
    expect(fmtRate(1)).toBe('1.00');
    expect(fmtRate(1.015)).toBe('1.015');
    expect(fmtRate(0.985)).toBe('0.985');
  });
});
