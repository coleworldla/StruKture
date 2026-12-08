/**
 * BACKUP STRUKTURE [0.43.0] — a STANDBY's follower in the playhead journal and the edge engine: its re-seek is stamped
 * 'mirror' and is continuous like DECK SYNC's and TC FOLLOW's (≤ 0.5 s no break: an opening it crosses fires once, one
 * before it never again; past 0.5 s a landing), and 'takeover' — a stamp for the TIMECODE OUT dots and the LOG — never
 * makes a journal jump: a takeover moves no position.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetPlayheadJournalForTest, startPlayheadJournal, takeJumps } from './playheadJournal';
import { asTransportMirror, now, pause, play, seekTo, setBuffer, setRateLive, setRateV, useTransport, withJumpCause } from './clock';
import { beatSec, beats, edgeRig, edgeRoute, engineRoute, every, gateOf, openTimes, type EdgeRig } from '@/test/gateEdgesKit';
import { perfClock } from '@/test/gateTestKit';
import type { Mapping } from './routing';

class HandAudioContext {
  currentTime = 0;
  outputLatency = 0.02;
  destination = {};
  state = 'running';
  resume() { return Promise.resolve(); }
  createBufferSource() { return { buffer: null, playbackRate: { value: 1, setValueAtTime() {} }, onended: null, connect: (n: unknown) => n, start() {}, stop() {} }; }
}
vi.stubGlobal('AudioContext', HandAudioContext);

describe('the journal', () => {
  let perf: ReturnType<typeof perfClock>;
  let stop: () => void;
  beforeEach(() => {
    resetPlayheadJournalForTest();
    if (useTransport.getState().playing) pause();
    setBuffer(null);
    useTransport.setState({ loopOn: false, loopA: null, loopB: null, dur: 60 });
    setRateV(100);
    seekTo(3);
    perf = perfClock(1000);
    stop = startPlayheadJournal(() => undefined);
    takeJumps();
  });
  afterEach(() => { stop(); if (useTransport.getState().playing) pause(); perf.restore(); });

  it('the follower\'s re-seek is stamped \'mirror\'', () => {
    play();
    takeJumps();
    perf.step(300);
    asTransportMirror(() => seekTo(3.34));
    expect(takeJumps().jumps.map((j) => [j.why, j.to])).toEqual([['mirror', 3.34]]);
  });

  it('\'takeover\' never makes a journal jump: a rate snap and a restart in place under it record nothing', () => {
    play();
    takeJumps();
    perf.step(200);
    withJumpCause('takeover', () => { setRateLive(1.003); setRateLive(1); });
    withJumpCause('takeover', () => setRateV(100));
    expect(takeJumps()).toEqual({ jumps: [], overflow: false });
  });
});

describe('the edge engine', () => {
  let rig: EdgeRig | null = null;
  afterEach(() => { rig?.stop(); rig = null; setBuffer(null); });
  const HALF = gateOf({ length: beats(0.5), repeat: every(1) });
  const beatOf = (t: number) => Math.floor((t - 0.137) / 0.5 + 1e-6) + 1;
  function playing(routes: Mapping[]): EdgeRig {
    rig = edgeRig();
    rig.routes = routes.map((m) => engineRoute(m));
    rig.frame();
    play();
    return rig;
  }

  it('a \'mirror\' re-seek is continuous: +0.12 s across a beat fires it once, −0.12 s after a beat never again, +0.45 s is still a nudge, +0.8 s is a landing', () => {
    const r = playing([edgeRoute('g', { gate: HALF })]);
    const nudge = (d: number) => asTransportMirror(() => seekTo(now() + d));
    r.until(beatSec(4) - 0.05);
    nudge(0.12);
    r.until(beatSec(5) + 0.05);
    nudge(-0.12);
    r.until(beatSec(7) - 0.2);
    nudge(0.45);
    r.until(beatSec(9) - 0.2);
    nudge(0.8);                                                    // past 0.5 s: a landing — 9 and 10 jumped
    r.until(beatSec(12) + 0.05);
    expect(openTimes(r, 'g').map(beatOf)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 11, 12]);
    expect(r.of('g', 'close').filter((e) => e.why === 'seek')).toHaveLength(0);
  });
});
