/**
 * A loop whose OUT is at the song's end, or closer to it than a frame [0.64.0]: it wraps — in the tick loop's order (the
 * end first, then the wrap), at 60 fps, on the 50 ms fallback and after a stall — and in the source's own `onended`,
 * which can come before the frame. With LOOP off, or an OUT past the end, the song ends as before.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyLoop, duration, now, onReachedEnd, pause, play, seekTo, setBuffer, setRateV, useTransport } from './clock';
import { resetPlayheadJournalForTest, startPlayheadJournal, takeJumps } from './playheadJournal';
import { perfClock } from '@/test/gateTestKit';

interface FakeSource { onended: (() => void) | null }
let sources: FakeSource[] = [];
class FakeAudioContext {
  state = 'running'; outputLatency = 0.02; destination = {};
  get currentTime() { return performance.now() / 1000; }
  resume() { return Promise.resolve(); }
  createBufferSource() { const s = { buffer: null, playbackRate: { value: 1, setValueAtTime() {} }, onended: null, connect: (n: unknown) => n, start() {}, stop() {} }; sources.push(s); return s; }
}
vi.stubGlobal('AudioContext', FakeAudioContext);

let perf: ReturnType<typeof perfClock>;
const DUR = 30;
beforeEach(() => {
  perf = perfClock(1000);
  sources = [];
  if (useTransport.getState().playing) pause();
  setBuffer(null);
  useTransport.setState({ dur: DUR, loopOn: false, loopA: null, loopB: null });
  setRateV(100);
});
afterEach(() => { if (useTransport.getState().playing) pause(); setBuffer(null); useTransport.setState({ loopOn: false, loopA: null, loopB: null }); perf.restore(); });

/** tick.ts's order: the end, then the wrap */
function frame(ms: number): void {
  perf.step(ms);
  if (useTransport.getState().playing && now() >= duration() - 0.001) onReachedEnd();
  applyLoop();
}
const loop = (a: number, b: number) => useTransport.setState({ loopOn: true, loopA: a, loopB: b });
/** the highest second reached and how often the playhead came back, over `sec` seconds from 27 s */
function run(ms: number, sec = 8): { wraps: number; top: number; playing: boolean } {
  seekTo(27); play();
  let wraps = 0, top = 0, last = now();
  for (let i = 0; i < (sec * 1000) / ms; i++) { frame(ms); const t = now(); if (t < last) wraps++; top = Math.max(top, t); last = t; }
  return { wraps, top, playing: useTransport.getState().playing };
}

describe('a loop out at the song\'s end', () => {
  it.each([[30, 1000 / 60], [30, 50], [29.9995, 1000 / 60], [29.99, 50], [29.98, 50], [29.8, 50], [29.5, 900]])('OUT %f s, a frame every %f ms: it wraps every pass', (out, ms) => {
    loop(28, out);
    const r = run(ms);
    expect(r.playing).toBe(true);
    expect(r.wraps).toBeGreaterThanOrEqual(2);
    expect(r.top).toBeLessThanOrEqual(DUR);
  });

  it('the wrap is a loop to BEAT GATES, not a seek', () => {
    resetPlayheadJournalForTest();
    const stop = startPlayheadJournal(() => undefined);
    loop(28, 30);
    seekTo(29.5); play(); takeJumps();
    for (let i = 0; i < 12; i++) frame(50);
    expect(takeJumps().jumps).toEqual([{ from: 30, to: 28, why: 'loop', loopB: 30 }]);
    stop();
  });

  it('the source ending before the next frame wraps too', () => {
    setBuffer({ duration: DUR, numberOfChannels: 1, length: DUR * 1000, sampleRate: 1000 } as unknown as AudioBuffer);
    loop(28, 30);
    seekTo(29.9); play();
    perf.step(110);
    sources.at(-1)!.onended!();
    expect(useTransport.getState().playing).toBe(true);
    expect(now()).toBeCloseTo(28, 6);
  });
});

describe('the end of the song, as before', () => {
  it.each([['LOOP off', () => useTransport.setState({ loopOn: false, loopA: 28, loopB: 30 })], ['a loop out past the end (another song\'s)', () => loop(28, 45)], ['no loop', () => undefined]])('%s: it stops there', (_, set) => {
    set();
    expect(run(50)).toEqual({ wraps: 0, top: DUR, playing: false });
    expect(now()).toBe(DUR);
  });

  it('LOOP off, the source ends: it stops at the end', () => {
    setBuffer({ duration: DUR, numberOfChannels: 1, length: DUR * 1000, sampleRate: 1000 } as unknown as AudioBuffer);
    seekTo(29.9); play();
    perf.step(110);
    sources.at(-1)!.onended!();
    expect(useTransport.getState().playing).toBe(false);
    expect(now()).toBe(DUR);
  });
});
