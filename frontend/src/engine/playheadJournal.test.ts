/**
 * BEAT GATES [0.42.0] — the playhead journal (D8): a pause and a play with no engine frame between are one restart,
 * compared on playheadOffset() — a seek is a 'locate', a follower's re-seek a 'deck' or 'chase', applyLoop's wrap a
 * 'loop', the TEMPO slider and a stem solo nothing at all, even with the audio clock moving between two reads; a play
 * after frames is a 'play' from where the pause stopped; a real pause runs the stop hook once, in its own task.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetPlayheadJournalForTest, startPlayheadJournal, takeJumps } from './playheadJournal';
import { applyLoop, now, pause, play, playheadOffset, seekTo, setBuffer, setRateV, setSoloBuffer, useTransport, withJumpCause } from './clock';
import { perfClock } from '@/test/gateTestKit';

/** an AudioContext whose clock moves one render quantum (2.7 ms) between any two reads — as Chromium's does */
class QuantumAudioContext {
  static last: QuantumAudioContext | null = null;
  t = 0;
  outputLatency = 0.02;
  destination = {};
  state = 'running';
  constructor() { QuantumAudioContext.last = this; }
  get currentTime() { this.t += 0.0027; return this.t; }
  resume() { return Promise.resolve(); }
  createBufferSource() { return { buffer: null, playbackRate: { value: 1, setValueAtTime() {} }, onended: null, connect: (n: unknown) => n, start() {}, stop() {} }; }
}
vi.stubGlobal('AudioContext', QuantumAudioContext);

const microtasks = () => new Promise<void>((r) => setTimeout(r, 0));
/** play, its own 'play' jump taken (a frame) */
const start = () => { play(); takeJumps(); };
let perf: ReturnType<typeof perfClock>;
let stops = 0;
let stopJournal: () => void;

beforeEach(() => {
  resetPlayheadJournalForTest();
  if (useTransport.getState().playing) pause();
  setBuffer(null);
  useTransport.setState({ loopOn: false, loopA: null, loopB: null, dur: 60 });
  setRateV(100);
  seekTo(3);
  perf = perfClock(1000);
  stops = 0;
  stopJournal = startPlayheadJournal(() => { stops++; });
  takeJumps();
});
afterEach(() => { stopJournal(); if (useTransport.getState().playing) pause(); setBuffer(null); perf.restore(); });

describe('a restart in one task', () => {
  it('a seek while playing is one locate, from where it was to where it went', () => {
    start();
    perf.step(500);
    const from = now();
    seekTo(10);
    const { jumps, overflow } = takeJumps();
    expect(overflow).toBe(false);
    expect(jumps).toEqual([{ from: expect.closeTo(from, 9), to: 10, why: 'locate', loopB: null }]);
    expect(takeJumps().jumps).toEqual([]);
  });

  it('a follower\'s re-seek is stamped with its cause: DECK SYNC \'deck\', TC FOLLOW \'chase\'', () => {
    start();
    withJumpCause('deck', () => seekTo(5.12));
    withJumpCause('chase', () => seekTo(5.0));
    expect(takeJumps().jumps.map((j) => [j.why, j.to])).toEqual([['deck', 5.12], ['chase', 5.0]]);
  });

  it('applyLoop\'s wrap is a loop, carrying the loop\'s end', () => {
    useTransport.setState({ loopOn: true, loopA: 2, loopB: 4 });
    seekTo(3.9);
    play();
    takeJumps();
    perf.step(200);
    applyLoop();
    const { jumps } = takeJumps();
    expect(jumps).toEqual([{ from: expect.closeTo(4.1, 9), to: 2, why: 'loop', loopB: 4 }]);
  });

  it('the TEMPO slider and a stem solo restart at the same place: no jump — with the audio clock moving 2.7 ms between reads', async () => {
    const buf = { duration: 60, numberOfChannels: 1, length: 60 * 44100, sampleRate: 44100 } as unknown as AudioBuffer;
    setBuffer(buf);
    seekTo(3);
    play();
    takeJumps();
    expect(QuantumAudioContext.last).not.toBeNull();
    setRateV(110);
    setRateV(90);
    setSoloBuffer({ ...buf } as AudioBuffer);
    setSoloBuffer(null);
    expect(takeJumps()).toEqual({ jumps: [], overflow: false });
    await microtasks();
    expect(stops).toBe(0);
    expect(playheadOffset()).toBeGreaterThan(3);                // the context clock moved: the restarts kept the position
  });
});

describe('a play after frames', () => {
  it('pause, a frame, play at the same place: a play from where it stopped, to the same place', () => {
    play();
    perf.step(400);
    pause();
    const at = playheadOffset();
    takeJumps();
    play();
    expect(takeJumps().jumps).toEqual([{ from: at, to: at, why: 'play', loopB: null }]);
  });

  it('a paused seek, then play: a play from where it stopped to where it starts', () => {
    play();
    perf.step(400);
    pause();
    const at = playheadOffset();
    takeJumps();
    seekTo(12);
    play();
    expect(takeJumps().jumps).toEqual([{ from: at, to: 12, why: 'play', loopB: null }]);
  });
});

describe('the stop hook', () => {
  it('a real pause runs it once, in a microtask of its own task', async () => {
    play();
    perf.step(300);
    pause();
    expect(stops).toBe(0);
    await Promise.resolve();
    expect(stops).toBe(1);
    await microtasks();
    expect(stops).toBe(1);
  });

  it('a seek and a TEMPO move never run it', async () => {
    play();
    seekTo(8);
    setRateV(120);
    withJumpCause('deck', () => seekTo(8.3));
    await microtasks();
    expect(stops).toBe(0);
  });

  it('a pause and a play in two tasks with no frame between, at the same place: no jump, and the hook ran', async () => {
    start();
    perf.step(250);
    pause();
    await microtasks();
    expect(stops).toBe(1);
    play();
    expect(takeJumps().jumps).toEqual([]);
  });
});

it('40 jumps without a frame: the last 32 and an overflow', () => {
  start();
  for (let i = 0; i < 40; i++) seekTo(i % 2 ? 5 : 10);
  const { jumps, overflow } = takeJumps();
  expect(jumps).toHaveLength(32);
  expect(overflow).toBe(true);
  expect(jumps.at(-1)!.to).toBe(5);
  expect(takeJumps().overflow).toBe(false);
});
