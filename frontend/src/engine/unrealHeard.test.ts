/**
 * 0.41.0 the UNREAL BRIDGE follows what is HEARD (U13): one output latency after a play, a seek or a loop wrap the target
 * is not heard yet. heardPosAt ran the new segment backwards past its start (a loop wrap pushed the last 150 ms before
 * the loop's start, never heard inside the loop), and seekTo's pause() went out as a paused frame at the old position
 * first. Now the push is one, playing, at the target, with holdSec = how long until it is heard. The context below
 * plays 0.15 s behind its render clock, as a real device does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyLoop, heardFollowAt, heardPosAt, heardStampAt, pause, play, seekTo, setBuffer, setRateLive, setRateV, useTransport } from './clock';
import { startUnrealFeed, TRANSPORT_TICK_MS, unrealTransportState } from './unrealFeed';
import type { UnrealTransportPush } from './unrealProtocol';
import { noteSongSwitch } from './transportReading';
import { E, setActiveSong } from './state';

class FakeAudioContext {
  static last: FakeAudioContext | null = null;
  static LATENCY = 0.15;
  /** how far the render thread moves the clock on between two readings of currentTime (0: it stands still) — X2 */
  static perRead = 0;
  private t = 0;
  get currentTime(): number { const v = this.t; this.t += FakeAudioContext.perRead; return v; }
  set currentTime(v: number) { this.t = v; }
  outputLatency = FakeAudioContext.LATENCY;
  destination = {};
  state = 'running';
  constructor() { FakeAudioContext.last = this; }
  resume() { return Promise.resolve(); }
  createBufferSource() { return { buffer: null, playbackRate: { value: 1, setValueAtTime() {} }, onended: null, connect: (n: unknown) => n, start() {}, stop() {} }; }
  getOutputTimestamp() { return { contextTime: this.currentTime - this.outputLatency, performanceTime: performance.now() }; }
}
vi.stubGlobal('AudioContext', FakeAudioContext);

const L = FakeAudioContext.LATENCY;
const advance = (s: number) => { FakeAudioContext.last!.currentTime += s; };
const song = () => setBuffer({ duration: 60, numberOfChannels: 1, length: 60 * 44100, sampleRate: 44100 } as unknown as AudioBuffer);

let pushes: UnrealTransportPush[] = [];
let stop: (() => void) | null = null;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  pushes = [];
  window.__JUCE__ = { backend: {
    emitEvent: vi.fn(), addEventListener: vi.fn(),
    unrealBridgeClock: (a: unknown) => ({ monoSec: 5000 + Number(a) / 1000 }),
    unrealBridgeSetLanes: () => ({ ok: true, bytes: 1 }),
    unrealBridgeSetMoods: () => ({ ok: true, bytes: 1 }),
    unrealBridgeTransport: (p: unknown) => { pushes.push(p as UnrealTransportPush); return true; },
  } };
  song();
  useTransport.setState({ playing: false, loopOn: false, loopA: null, loopB: null });
  seekTo(0);
});
afterEach(() => {
  stop?.(); stop = null;
  pause();
  setBuffer(null);
  vi.useRealTimers();
  delete window.__JUCE__;
});
/** the pushes in flight answered and what waits behind them sent; no tick (50 ms) runs */
const settle = async () => { await vi.advanceTimersByTimeAsync(0); };

describe('heardFollowAt [0.41.0]', () => {
  it('a play from pause: the target is held for one output latency, then it runs', () => {
    seekTo(10);
    play();
    const t0 = heardFollowAt(performance.now());
    expect(t0.pos).toBeCloseTo(10, 6);
    expect(t0.holdSec).toBeCloseTo(L, 3);
    expect(heardPosAt(performance.now())).toBeCloseTo(10 - L, 3);           // what went out before: 9.85 s, before the target
    advance(0.1);
    expect(heardFollowAt(performance.now()).holdSec).toBeCloseTo(L - 0.1, 3);
    advance(0.1);
    const run = heardFollowAt(performance.now());
    expect(run.holdSec).toBe(0);
    expect(run.pos).toBeCloseTo(10 + 0.2 - L, 3);
  });

  it('a loop wrap: the loop start is held until it is heard - never the 150 ms before it', () => {
    seekTo(10);
    play();
    advance(10.2);                                                         // render 20.2 s, heard 20.05 s
    useTransport.setState({ loopOn: true, loopA: 10, loopB: 20 });
    applyLoop();                                                           // seekTo(10): pause + play in one call
    const h = heardFollowAt(performance.now());
    expect(h.pos).toBeCloseTo(10, 6);
    expect(h.holdSec).toBeCloseTo(L, 3);
    expect(heardPosAt(performance.now())).toBeLessThan(10);                // the old reading: before the loop's start
  });

  it('a DECK SYNC rate change: the audio goes on seamlessly - the old segment is what is heard, no hold', () => {
    seekTo(10);
    play();
    advance(2);                                                            // render 12 s, heard 11.85 s
    setRateLive(1.02);
    const h = heardFollowAt(performance.now());
    expect(h.holdSec).toBe(0);
    expect(h.pos).toBeCloseTo(12 - L, 3);
  });

  it('two DECK SYNC rate changes inside one output latency (a pitch ride, polled every 40 ms): still what is heard, no hold, no jump (W9)', () => {
    setRateLive(1);                                                        // (paused: the rate the test before left)
    seekTo(10);
    play();
    advance(2);                                                            // render 12 s, heard 11.85 s
    setRateLive(1.01);
    advance(0.04);
    setRateLive(1.02);
    advance(0.005);                                                        // heard: 1.895 s into the first segment
    const h = heardFollowAt(performance.now());
    expect(h.holdSec).toBe(0);
    expect(h.pos).toBeCloseTo(10 + 2.045 - L, 3);                          // 11.895 s — it was 12.04 s held for 0.145 s
    expect(heardStampAt(performance.now())).toBeCloseTo(10 + 2.045 - L, 3);
    // the push carries it: no hold, so the native side sees no jump to kick a seek with
    const p = unrealTransportState('tick');
    expect(p.holdSec).toBeUndefined();
    expect(p.positionSec).toBeCloseTo(10 + 2.045 - L, 3);
    // a seek after the pitch ride is still held at its target until heard
    seekTo(30);
    expect(heardFollowAt(performance.now())).toMatchObject({ pos: 30 });
    expect(heardFollowAt(performance.now()).holdSec).toBeCloseTo(L, 3);
  });

  it('a play right before a rate change, both inside one output latency: held at the play\'s target until it is heard, then run (W9)', () => {
    setRateLive(1);
    seekTo(10);
    play();
    advance(0.05);
    setRateLive(1.02);                                                     // the play's target is heard only 0.1 s from now
    const h = heardFollowAt(performance.now());
    expect(h.pos).toBeCloseTo(10, 6);
    expect(h.holdSec).toBeCloseTo(L - 0.05, 3);
  });

  // Chromium reads currentTime live and the render thread moves it on a render quantum at a time: a call that read it
  // twice could take the segment's end and the new position 128 frames apart — a seam the walk took for a jump (X2)
  const QUANTUM = 128 / 48000;
  it('a DECK SYNC rate change while the render thread moves the context clock on between two readings: no seam, so no hold (X2)', () => {
    setRateLive(1);
    seekTo(10);
    play();
    const t0 = FakeAudioContext.last!.currentTime;
    advance(2);                                                            // render 12 s, heard 11.85 s
    FakeAudioContext.perRead = QUANTUM;
    try { setRateLive(1.01); } finally { FakeAudioContext.perRead = 0; }
    const h = heardFollowAt(performance.now());
    expect(h.holdSec).toBe(0);
    expect(h.pos).toBeCloseTo(10 + (FakeAudioContext.last!.currentTime - L - t0), 3); // still the segment at ×1.00 that is heard
  });

  it('a TEMPO step (a pause and a play in one call) while the render thread moves the context clock on: no hold either (X2)', () => {
    setRateLive(1);
    seekTo(10);
    play();
    const t0 = FakeAudioContext.last!.currentTime;
    advance(2);
    FakeAudioContext.perRead = QUANTUM;
    try { setRateV(102); } finally { FakeAudioContext.perRead = 0; }
    const h = heardFollowAt(performance.now());
    expect(h.holdSec).toBe(0);
    expect(h.pos).toBeCloseTo(10 + (FakeAudioContext.last!.currentTime - L - t0), 3);
  });
});

describe('the UNREAL BRIDGE push [0.41.0]', () => {
  it('carries holdSec while the target is not heard yet', () => {
    seekTo(30);
    play();
    const p = unrealTransportState('play');
    expect(p).toMatchObject({ playing: true });
    expect(p.positionSec).toBeCloseTo(30, 6);
    expect(p.holdSec).toBeCloseTo(L, 3);
    advance(0.5);
    expect(unrealTransportState('tick').holdSec).toBeUndefined();
  });

  it('a seek while playing is one push - playing, at the target, with its hold - never a paused frame at the old position', async () => {
    stop = startUnrealFeed();
    await settle();
    play();
    await settle();
    advance(5);
    const n = pushes.length;
    seekTo(42);                                                            // pause() then play(): two store changes in one call
    await settle();
    const after = pushes.slice(n);
    expect(after.filter((p) => !p.playing)).toEqual([]);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ cause: 'seek', playing: true });
    expect(after[0].positionSec).toBeCloseTo(42, 6);
    expect(after[0].holdSec).toBeCloseTo(L, 3);
  });

  it('a song switch inside a seek\'s hold holds Unreal at the target, never past it; after the hold, where it had run to', async () => {
    stop = startUnrealFeed();
    await settle();
    play();
    await settle();
    advance(5);
    const t = performance.now();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(t);        // the seek's push is read at t
    try {
      seekTo(42);
      await settle();
      const seek = pushes.at(-1)!;
      expect(seek).toMatchObject({ cause: 'seek', playing: true });
      expect(seek.holdSec).toBeCloseTo(L, 3);
      noteSongSwitch('song_next_unheard');                                 // the clock is the next song's from here
      clock.mockReturnValue(t + 400);                                      // past the hold: 0.4 s less the hold run on
      expect(unrealTransportState('tick').positionSec).toBeCloseTo(42 + (0.4 - seek.holdSec!) * seek.rate, 6);
      clock.mockReturnValue(t + 100);                                      // inside the hold: 42 s not heard yet
      const n = pushes.length;
      await vi.advanceTimersByTimeAsync(TRANSPORT_TICK_MS);
      const held = pushes.slice(n);
      expect(held).toHaveLength(1);
      expect(held[0]).toMatchObject({ cause: 'pause', playing: false });
      expect(held[0].positionSec).toBeCloseTo(42, 6);
      expect(held[0].holdSec).toBeUndefined();
    } finally {
      clock.mockRestore();
      setActiveSong(E.songId);                                             // the engine takes a song: the switch is over
    }
  });

  it('a pause still goes, once the call that made it is done', async () => {
    stop = startUnrealFeed();
    await settle();
    play();
    await settle();
    advance(1);
    const n = pushes.length;
    pause();
    expect(pushes.slice(n)).toHaveLength(0);                               // after this call, not inside it
    await settle();
    expect(pushes.slice(n)).toHaveLength(1);
    expect(pushes.slice(n)[0]).toMatchObject({ cause: 'pause', playing: false });
  });
});
