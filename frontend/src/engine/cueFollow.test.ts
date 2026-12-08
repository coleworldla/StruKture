/**
 * CUE SHEET FOLLOW: which cue is NEXT and which row goes on top so it is the second row (Cole, 2026-11-22: "during the
 * show I'm doing like 20 things and can't scroll down to find the next cue").
 */
import { describe, expect, it } from 'vitest';
import { FOLLOW_RESUME_MS, followTopIndex, nextCueIndex } from './cueFollow';

describe('CUE SHEET FOLLOW', () => {
  it('NEXT is the first cue after the playhead - a cue at the playhead has gone (DONE)', () => {
    const times = [0, 0, 0, 10, 20];                         // three notes at 0:00, then two cues
    expect(nextCueIndex(times, 0)).toBe(3);
    expect(nextCueIndex(times, -1)).toBe(0);
    expect(nextCueIndex(times, 9.99)).toBe(3);
    expect(nextCueIndex(times, 10)).toBe(4);
    expect(nextCueIndex(times, 25)).toBe(-1);
    expect(nextCueIndex([], 5)).toBe(-1);
  });

  it('the row on top is the cue that just went, so NEXT is the second row; the last row once every cue has gone', () => {
    const times = [0, 0, 0, 10, 20];
    expect(followTopIndex(times, 0)).toBe(2);
    expect(followTopIndex(times, 10)).toBe(3);
    expect(followTopIndex(times, -1)).toBe(0);                // nothing has gone yet: NEXT on top
    expect(followTopIndex(times, 25)).toBe(4);
    expect(followTopIndex([], 5)).toBe(-1);
  });

  it('a hand scroll pauses it for eight seconds', () => {
    expect(FOLLOW_RESUME_MS).toBe(8000);
  });
});
