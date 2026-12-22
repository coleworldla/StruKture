import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ENGINES, generatorFastSampleAgeMs, generatorLeadPending, generatorRealigns, generatorShowAt, lastGeneratorJump, lastGeneratorSample, parseLtcOutHealth, resetGeneratorDriftForTest, setGeneratorSink, startGeneratorMirror, startTimecodePolling, useTimecode } from './timecode';
import { bridgeRtt, resetMachineHealthForTest } from './machineHealth';
import { useApp } from '@/store/app';
import { now, pause, play, seekTo, setRateLive, useTransport } from './clock';
import { logEntries } from '@/log/log';
import { defaultSettings, useSettings } from '@/settings/settings';

/**
 * TIMECODE OUT dots [0.40.0], CORE's part of the poll: the round trip stamped around the timecodeSnapshot invoke (one
 * t0 / t1 for machine health's ring and the Generator sample), the outputs' resyncs and the native LTC out's own reading.
 */
let calls = 0;
function host(snapshot: unknown): void {
  calls = 0;
  window.__JUCE__ = { backend: { emitEvent: vi.fn(), addEventListener: vi.fn(), invoke: vi.fn((name: string) => { if (name === 'timecodeSnapshot') { calls++; return snapshot; } return {}; }) } };
}

beforeEach(() => {
  resetMachineHealthForTest();
  useTimecode.setState({ engines: DEFAULT_ENGINES(), out: null, nltcHealth: null, nltcHealthAt: 0 });
  useTransport.setState({ playing: false });
  useApp.setState({ songs: [], activeSong: 0 });
});
afterEach(() => { delete window.__JUCE__; vi.restoreAllMocks(); });

describe('the timecode poll\'s stamps [0.40.0]', () => {
  it('a snapshot with a running Generator, resyncs and the LTC out\'s reading', async () => {
    host({
      engines: [{ id: 'eng_1', inputLocked: false, sourceState: 'running', timecode: '01:00:10:00', currentSec: 3610, generatorRunning: true, outputStats: { mtc: { enabled: true, state: 'online', sentCount: 40, resyncs: 2, lastResyncAgeMs: 150 } } }],
      ltcOutHealth: { clock: 'running', errMs: -3, speed: 1.001, jumps: 1, lastJumpAgeMs: 900, lastJumpErrMs: -5000, lastBlockAgeMs: 4 },
    });
    // a clock that only moves forward, 7 ms a read
    let t = 50_000;
    vi.spyOn(performance, 'now').mockImplementation(() => (t += 7));
    const stop = startTimecodePolling();
    try {
      await vi.waitFor(() => expect(lastGeneratorSample()).not.toBeNull());
    } finally { stop(); }
    const s = lastGeneratorSample()!;
    expect(s.rttMs).toBeGreaterThanOrEqual(0);
    expect(s.rttMs).toBe(s.t1 - s.t0);
    expect(s).toMatchObject({ currentSec: 3610, running: true, timecode: '01:00:10:00', playing: false });
    expect(s.wantSec).toBe(generatorShowAt((s.t0 + s.t1) / 2));
    const tc = useTimecode.getState();
    expect(tc.out?.mtc).toMatchObject({ resyncs: 2, lastResyncAgeMs: 150 });
    expect(tc.nltcHealth).toEqual({ clock: 'running', errMs: -3, speed: 1.001, jumps: 1, lastJumpAgeMs: 900, lastJumpErrMs: -5000, lastBlockAgeMs: 4 });
    expect(tc.nltcHealthAt).toBeGreaterThanOrEqual(s.t1);
    // every poll is one sample of the ring, under its own call
    const now = t + 1;
    expect(bridgeRtt(now, 60_000, 'timecodeSnapshot').samples).toBe(calls);
    expect(bridgeRtt(now, 60_000, 'djLinkSnapshot').samples).toBe(0);
    expect(calls).toBeGreaterThanOrEqual(1);
  });

  it('an older host\'s snapshot: no resyncs, no LTC reading', async () => {
    host({ engines: [{ id: 'eng_1', inputLocked: false, sourceState: 'running', timecode: '00:00:01:00', currentSec: 1, generatorRunning: false, outputStats: { mtc: { enabled: true, state: 'online', sentCount: 1 } } }] });
    const stop = startTimecodePolling();
    try {
      await vi.waitFor(() => expect(useTimecode.getState().out?.mtc).toBeTruthy());
    } finally { stop(); }
    const tc = useTimecode.getState();
    expect(tc.out?.mtc).toMatchObject({ resyncs: 0, lastResyncAgeMs: null });
    expect(tc.nltcHealth).toBeNull();
    expect(lastGeneratorSample()).toMatchObject({ running: false, currentSec: 1 });
  });

  it('an input engine the transport chases (FOLLOW, or Auto-play) is marked so: it reads the house clock, never StruKture\'s output [review 0.40.0 #5]', async () => {
    useTimecode.setState({ engines: DEFAULT_ENGINES().map((e, i) => (i === 1 ? { ...e, on: true, src: 'MTC (MIDI device)', follow: true } : i === 2 ? { ...e, on: true, src: 'LTC (audio in)', follow: false } : e)) });
    const eng = (id: string, gen: boolean) => ({ id, inputLocked: !gen, sourceState: gen ? 'running' : 'online', timecode: '', currentSec: 10, generatorRunning: gen });
    host({ engines: [eng('eng_1', true), eng('eng_2', false), eng('eng_3', false)] });
    const sampled = async () => {
      resetGeneratorDriftForTest();
      const stop = startTimecodePolling();
      try { await vi.waitFor(() => expect(lastGeneratorSample()?.inputs).toHaveLength(2)); } finally { stop(); }
      return lastGeneratorSample()!.inputs.map((x) => [x.src, x.chases]);
    };
    try {
      expect(await sampled()).toEqual([['MTC (MIDI device)', true], ['LTC (audio in)', false]]);
      // Auto-play: every switched-on input engine chases
      useSettings.setState((s) => ({ set: { ...s.set, tcAutoPlay: true } }));
      expect(await sampled()).toEqual([['MTC (MIDI device)', true], ['LTC (audio in)', true]]);
    } finally { useSettings.getState().replace(defaultSettings()); }
  });

  it('an Art-Net host that is not whole reads as that output\'s error — the engine is not asked to send there [0.64.0]', async () => {
    const seen = async (host_: string, anTcOut = true) => {
      useSettings.setState((s) => ({ set: { ...s.set, anTcOut, anHost: host_ } }));
      useTimecode.setState({ out: null });
      host({ engines: [{ id: 'eng_1', inputLocked: false, sourceState: 'running', timecode: '', currentSec: 1, generatorRunning: false, outputStats: { mtc: { enabled: true, state: 'online' }, artnetTimecode: { enabled: false } } }] });
      const stop = startTimecodePolling();
      try { await vi.waitFor(() => expect(useTimecode.getState().out).not.toBeNull()); } finally { stop(); }
      return useTimecode.getState().out!.artnet;
    };
    try {
      expect(await seen('192.168.1')).toEqual({ state: 'error', sentCount: 0, lastError: 'IP address incomplete — four numbers 0–255, like 192.168.1.50', lastSentAgeMs: null });
      expect(await seen('192.168.1.40')).toBeNull();
      expect(await seen('192.168.1', false)).toBeNull();
    } finally { useSettings.getState().replace(defaultSettings()); }
  });

  it('no Generator sends: no sample', async () => {
    useTimecode.setState({ engines: DEFAULT_ENGINES().map((e, i) => (i === 0 ? { ...e, on: false } : e)) });
    host({ engines: [] });
    const stop = startTimecodePolling();
    try {
      await vi.waitFor(() => expect(calls).toBeGreaterThanOrEqual(1));
      await vi.waitFor(() => expect(lastGeneratorSample()).toBeNull());
    } finally { stop(); }
  });

  it('parseLtcOutHealth: plain data from the host, null from an older one', () => {
    expect(parseLtcOutHealth(undefined)).toBeNull();
    expect(parseLtcOutHealth('running')).toBeNull();
    expect(parseLtcOutHealth([])).toBeNull();
    expect(parseLtcOutHealth({ clock: 'warp', errMs: 'x', jumps: -2 })).toEqual({ clock: '', errMs: 0, speed: 1, jumps: 0, lastJumpAgeMs: null, lastJumpErrMs: 0, lastBlockAgeMs: null });
    expect(parseLtcOutHealth({ clock: 'hold', lastBlockAgeMs: 3000 })).toMatchObject({ clock: 'hold', lastBlockAgeMs: 3000, lastJumpAgeMs: null });
  });
});

/**
 * The Generator's drift check [0.40.0] (X8, X45): the quickest answer of each 2 s window steers it; a quick one re-seeks a
 * Generator more than 40 ms off; slow answers skip one window, then correct past 40 ms plus half their round trip.
 */
describe('the Generator\'s drift check', () => {
  /** the host's Generator: `err` s ahead of the music when its answer arrives, `rtt` ms after it was asked; `running` */
  const gen = { err: 0, rtt: 0, running: true };
  let seeks: { seconds?: number }[] = [];
  let stop: () => void = () => {};
  /** the host answers as `gen` says, from here on; the poll starts */
  function begin(err: number, rtt: number, running = true): void {
    Object.assign(gen, { err, rtt, running });
    const snap = () => ({ engines: [{ id: 'eng_1', inputLocked: false, sourceState: 'running', timecode: '', currentSec: now() + gen.err, generatorRunning: gen.running }] });
    window.__JUCE__ = {
      backend: {
        emitEvent: vi.fn(), addEventListener: vi.fn(),
        // (no song: the frontend's want is the silent clock's now() when the answer lands)
        invoke: vi.fn((name: string) => (name !== 'timecodeSnapshot' ? {} : gen.rtt ? new Promise((r) => setTimeout(() => r(snap()), gen.rtt)) : snap())),
      },
    };
    stop = startTimecodePolling();
  }
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    seekTo(0);
    resetGeneratorDriftForTest();
    seeks = [];
    // a seek puts the Generator back on the music
    setGeneratorSink((c) => { if (c.action === 'seek') { seeks.push(c); gen.err = 0; } });
    play();
  });
  afterEach(() => { stop(); pause(); setGeneratorSink(null); vi.useRealTimers(); });
  const slowWarns = () => logEntries().filter((e) => /^timecode out drift correction works on slow answers/.test(e.msg));

  it('quick answers, 62 ms ahead: one seek, stamped a re-align', async () => {
    begin(0.062, 0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(seeks).toHaveLength(1);
    expect(lastGeneratorJump()).toMatchObject({ why: 'realign', errMs: 62 });
    // counted, so the LOG names every one even when the TIMECODE OUT sampler ran less often (a hidden window) [review 0.40.0 #22]
    expect(generatorRealigns()).toEqual({ count: 1, lastErrMs: 62, steps: 0, stepRate: 1 });
  });

  it('a re-align made while the music plays at ×1.02 is counted as a step, with that speed — whatever the speed is when the LOG names it [review 0.40.0 R5]', async () => {
    setRateLive(1.02);
    try {
      begin(0.062, 0);
      await vi.advanceTimersByTimeAsync(2300);
      expect(seeks).toHaveLength(1);
    } finally { setRateLive(1); }
    expect(generatorRealigns()).toEqual({ count: 0, lastErrMs: 0, steps: 1, stepRate: 1.02 });
  });

  it('a Timecode lead slider dragged for 3 s while the Generator still carries the old lead: no re-align — the mirror\'s one seek moves it [review 0.40.0 #25]', async () => {
    const stopMirror = startGeneratorMirror();
    try {
      begin(0, 0);
      await vi.advanceTimersByTimeAsync(2300);
      // the want carries the new lead at once, the Generator only once the slider rests: 120 ms behind meanwhile
      gen.err = -0.12;
      for (let v = 4; v <= 124; v += 4) {
        useSettings.setState((s) => ({ set: { ...s.set, tcOutLeadMs: v } }));
        expect(generatorLeadPending()).toBe(true);
        await vi.advanceTimersByTimeAsync(100);
      }
      expect(generatorRealigns().count).toBe(0);
      // it rests: the mirror's seek, stamped a locate, puts the Generator on the music
      await vi.advanceTimersByTimeAsync(200);
      expect(generatorLeadPending()).toBe(false);
      expect(lastGeneratorJump()?.why).toBe('locate');
      await vi.advanceTimersByTimeAsync(5000);
      expect(generatorRealigns().count).toBe(0);
    } finally {
      stopMirror();
      useSettings.getState().replace(defaultSettings());
    }
  });

  it('120 ms answers: 62 ms ahead is never corrected (62 < 40 + 60)', async () => {
    begin(0.062, 120);
    await vi.advanceTimersByTimeAsync(9000);
    expect(seeks).toHaveLength(0);
  });

  it('120 ms answers, 150 ms ahead: the first window is skipped, the second corrects, and the LOG says so once', async () => {
    const before = slowWarns().length;
    begin(0.15, 120);
    await vi.advanceTimersByTimeAsync(2300);
    expect(seeks).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2300);
    expect(seeks).toHaveLength(1);
    expect(lastGeneratorJump()).toMatchObject({ why: 'realign', errMs: 150 });
    await vi.advanceTimersByTimeAsync(4600);
    expect(seeks).toHaveLength(1);
    expect(slowWarns().length - before).toBe(1);
    expect(slowWarns().at(-1)?.msg).toContain('took 120 ms to answer (it needs under 60 ms) — the Generator is kept within 100 ms');
  });

  it('how long ago a quick answer came: it grows while the answers are slow and starts over with a quick one', async () => {
    expect(generatorFastSampleAgeMs()).toBe(Infinity);
    begin(0, 0);
    await vi.advanceTimersByTimeAsync(2300);
    expect(generatorFastSampleAgeMs()).toBeLessThan(400);
    gen.rtt = 120;
    await vi.advanceTimersByTimeAsync(4600);
    const slow = generatorFastSampleAgeMs();
    expect(slow).toBeGreaterThan(4000);
    gen.rtt = 0;
    await vi.advanceTimersByTimeAsync(2300);
    expect(generatorFastSampleAgeMs()).toBeLessThan(2300);
  });

  it('a Generator that stands answers as quickly as one that runs: the engine is not slow [review 0.40.0 R15]', async () => {
    begin(0, 0, false);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(generatorFastSampleAgeMs()).toBeLessThan(400);
    expect(seeks).toHaveLength(0);
  });
});
