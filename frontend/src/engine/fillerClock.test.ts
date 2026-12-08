import { describe, expect, it } from 'vitest';
import { clockBeatAt, clockLoopBeat, EASE, gridBeatCount, gridBpmAt, mod, newFillerClock, stepFillerClock, STEP_MAX_MS, wrapSigned, type BeatReading, type FillerClock } from './fillerClock';

/** FILLER [0.58.0]: the beat a filler's loops run on — a follower of the live beat, never a copy of it. */
const FREE = (bpm = 120): BeatReading => ({ source: 'free', label: 'FREE', bpm });
const run = (c: FillerClock, r: (ms: number) => BeatReading, fromMs: number, toMs: number, stepMs: number, loop: number): FillerClock => {
  let out = c;
  for (let t = fromMs + stepMs; t <= toMs + 1e-9; t += stepMs) out = stepFillerClock(out, r(t), t, loop);
  return out;
};

describe('the math', () => {
  it('mod is never negative; wrapSigned takes the short way round', () => {
    expect(mod(-1, 16)).toBe(15);
    expect(mod(17, 16)).toBe(1);
    expect(wrapSigned(15, 16)).toBe(-1);
    expect(wrapSigned(0.75, 1)).toBe(-0.25);
    expect(wrapSigned(0.5, 1)).toBe(0.5);
  });

  it('a deck grid: the count from the first downbeat and the phase in the beat; nothing before the grid or past its end', () => {
    // beats every 0.5 s from 1.0 s; the first downbeat on the second beat line (1.5 s)
    const beats = Array.from({ length: 40 }, (_, k) => 1 + k * 0.5);
    const bars = beats.filter((_, k) => k % 4 === 1);
    expect(gridBeatCount(beats, bars, 1.5)).toEqual({ barBeat: 0, phase: 0 });
    expect(gridBeatCount(beats, bars, 3.75)!.barBeat).toBeCloseTo(4.5, 9);
    expect(gridBeatCount(beats, bars, 1.25)!.barBeat).toBeCloseTo(-0.5, 9);
    expect(gridBeatCount(beats, bars, 0.5)).toBeNull();
    expect(gridBeatCount(beats, bars, 1 + 39 * 0.5 + 0.1)).toBeNull();
    expect(gridBpmAt(beats, 5)).toBeCloseTo(120, 9);
  });
});

describe('the clock', () => {
  it('free: it starts at 0 and runs at its own BPM — 4 bars at 120 BPM loop every 8 s', () => {
    let c = stepFillerClock(newFillerClock(0, 120), FREE(), 0, 16);
    expect(c.beat).toBe(0);
    c = run(c, () => FREE(), 0, 3000, 50, 16);
    expect(clockBeatAt(c, 3000)).toBeCloseTo(6, 6);
    // between steps it runs on (STEP_MAX_MS at most)
    expect(clockBeatAt(c, 3500)).toBeCloseTo(7, 6);
    c = run(c, () => FREE(), 3000, 9000, 50, 16);
    expect(clockLoopBeat(c, 9000, 16)).toBeCloseTo(2, 6);   // 18 beats → bar 1 beat 3 of the next pass
  });

  it('a beat-phase source: the first step takes its phase at once, small errors after it are eased in, a big one taken', () => {
    const r = (phase: number): BeatReading => ({ source: 'essentia', label: 'ESSENTIA', bpm: 120, phase });
    let c = stepFillerClock(newFillerClock(0, 120), r(0.3), 0, 16);
    expect(mod(c.beat, 1)).toBeCloseTo(0.3, 9);
    // 100 ms on at 120 BPM is 0.2 beat: the source says 0.55 (0.05 ahead) — a fifth of it is taken
    c = stepFillerClock(c, r(0.55), 100, 16);
    expect(mod(c.beat, 1)).toBeCloseTo(0.5 + 0.05 * EASE, 9);
    // a jump of half a beat (the source re-locked): taken at once
    c = stepFillerClock(c, r(0.0), 100, 16);
    expect(mod(c.beat, 1)).toBeCloseTo(0, 9);
  });

  it('it starts on the beat: a phase just before the beat puts the loop a hair before its start, so its bar 1 lands on that beat', () => {
    const c = stepFillerClock(newFillerClock(0, 120), { source: 'essentia', label: 'ESSENTIA', bpm: 120, phase: 0.9 }, 0, 16);
    expect(c.beat).toBeCloseTo(-0.1, 9);
    expect(clockLoopBeat(c, 0, 16)).toBeCloseTo(15.9, 9);
    expect(clockLoopBeat(c, 50, 16)).toBeCloseTo(0, 9);
  });

  it('a source that knows its bars (a deck grid, Link): the loop sits on its phrases — bar 9 of the track is bar 1 of a 4-bar loop', () => {
    const r = (barBeat: number): BeatReading => ({ source: 'deck', label: 'DECK 2', bpm: 126, phase: mod(barBeat, 1), barBeat });
    let c = stepFillerClock(newFillerClock(0, 120), r(32 + 1.25), 0, 16);
    expect(clockLoopBeat(c, 0, 16)).toBeCloseTo(1.25, 9);
    // it follows the deck as it plays: 126 BPM for 2 s is 4.2 beats
    c = run(c, (ms) => r(33.25 + (ms / 60000) * 126), 0, 2000, 40, 16);
    expect(clockLoopBeat(c, 2000, 16)).toBeCloseTo(mod(33.25 + 4.2, 16), 3);
    expect(c.bpm).toBe(126);
    expect(c.label).toBe('DECK 2');
  });

  it('a change of source keeps the loop going: from FREE to a phase-only source moves the beat by under half a beat, never to bar 1', () => {
    let c = run(stepFillerClock(newFillerClock(0, 120), FREE(), 0, 16), () => FREE(), 0, 5200, 50, 16);
    const before = clockLoopBeat(c, 5200, 16);
    c = stepFillerClock(c, { source: 'link', label: 'LINK', bpm: 124, phase: 0.1 }, 5200, 16);
    const moved = wrapSigned(clockLoopBeat(c, 5200, 16) - before, 16);
    expect(Math.abs(moved)).toBeLessThanOrEqual(0.5);
    expect(mod(c.beat, 1)).toBeCloseTo(0.1, 9);
    expect(c.source).toBe('link');
  });

  it('a stall (the page paused) runs the count on for the time that passed — the music played on — up to STEP_MAX_MS', () => {
    const c0 = stepFillerClock(newFillerClock(0, 120), FREE(), 0, 16);
    expect(stepFillerClock(c0, FREE(), 1500, 16).beat).toBeCloseTo(3, 9);
    expect(stepFillerClock(c0, FREE(), STEP_MAX_MS * 3, 16).beat).toBeCloseTo((STEP_MAX_MS / 60000) * 120, 9);
  });

  it('BPMs outside 30–300 are clamped', () => {
    expect(newFillerClock(0, 1000).bpm).toBe(300);
    expect(stepFillerClock(newFillerClock(0, 120), FREE(5), 0, 16).bpm).toBe(30);
  });
});
