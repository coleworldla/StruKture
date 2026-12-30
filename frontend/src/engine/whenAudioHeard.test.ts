/**
 * When the music of a play is heard, for a follower that needs some time to start itself (STRUKTURE SYNC LOCK [0.72.0]): told
 * `leadMs` before that — and not while the sound card still wakes up, when nobody can say how long it takes yet.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pause, play, seekTo, setBuffer, useTransport, whenAudioHeard } from './clock';

let ms = 1000;
/** a device that plays LATENCY behind its render clock, and may still be asleep: then neither clock moves */
class FakeAudioContext {
  static last: FakeAudioContext | null = null;
  static stamps = true;
  t = 5; asleep = false; outputLatency = 0.15; destination = {}; state = 'running';
  stamp = { contextTime: 5 - 0.15, performanceTime: 1000 };
  get currentTime() { return this.t; }
  constructor() { FakeAudioContext.last = this; }
  resume() { return Promise.resolve(); }
  createBufferSource() { return { buffer: null, playbackRate: { value: 1, setValueAtTime() {} }, onended: null, connect: (n: unknown) => n, start() {}, stop() {} }; }
  getOutputTimestamp() { return FakeAudioContext.stamps ? this.stamp : {}; }
  run(by: number) { if (this.asleep) return; this.t += by / 1000; this.stamp = { contextTime: this.t - this.outputLatency, performanceTime: ms }; }
}
vi.stubGlobal('AudioContext', FakeAudioContext);

/** time goes by, in the page and on the device */
async function pass(by: number): Promise<void> {
  for (let left = by; left > 0; left -= 4) { ms += 4; FakeAudioContext.last!.run(4); await vi.advanceTimersByTimeAsync(4); }
}
function asked(leadMs: number): { at: number | null } {
  const from = ms, out: { at: number | null } = { at: null };
  void whenAudioHeard(1500, leadMs).then(() => { out.at = ms - from; });
  return out;
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  ms += 100_000; vi.spyOn(performance, 'now').mockImplementation(() => ms);
  FakeAudioContext.stamps = true;
  setBuffer({ duration: 60, numberOfChannels: 1, length: 60 * 44100, sampleRate: 44100 } as unknown as AudioBuffer);
  useTransport.setState({ playing: false, loopOn: false, loopA: null, loopB: null });
  seekTo(0); play(); pause();                          // there is a context now, and nothing was heard yet
  FakeAudioContext.last!.asleep = false; await pass(20);
  seekTo(0);
});
afterEach(() => { pause(); setBuffer(null); vi.useRealTimers(); vi.restoreAllMocks(); });
/** music that was heard, up to now */
async function music(): Promise<void> { play(); await pass(400); pause(); seekTo(0); }
const between = (v: number | null, a: number, b: number) => { expect(v).toBeGreaterThanOrEqual(a); expect(v).toBeLessThanOrEqual(b); };

describe('whenAudioHeard', () => {
  it('is over when the sound comes out, one output latency after the play', async () => {
    await music(); play(); const a = asked(0); await pass(400);
    between(a.at, 150, 160);
  });
  it('with a lead, that much earlier', async () => {
    await music(); play(); const a = asked(40); await pass(400);
    between(a.at, 104, 116);
  });
  it('a device that may be asleep has no lead: it looks awake at the press, and nobody knows how long it takes', async () => {
    await music(); await pass(25_000);
    play(); const a = asked(200); await pass(8); FakeAudioContext.last!.asleep = true; await pass(900);
    expect(a.at).toBeNull();
    FakeAudioContext.last!.asleep = false; await pass(300);
    between(a.at, 1048, 1064);
  });
  it('nor has one that never played: a play stopped before it was heard is no sound', async () => {
    play(); await pass(60); pause(); seekTo(0);
    play(); const a = asked(200); await pass(400);
    between(a.at, 150, 160);
  });
  it('and not longer than asked', async () => {
    FakeAudioContext.last!.asleep = true;
    play(); const a = asked(40); await pass(1600);
    between(a.at, 1500, 1512);
  });
  it('a host that cannot say what comes out of the device: when its own latency is over, without the lead', async () => {
    await music(); FakeAudioContext.stamps = false;
    play(); const a = asked(40); await pass(400);
    between(a.at, 150, 160);
  });
});
