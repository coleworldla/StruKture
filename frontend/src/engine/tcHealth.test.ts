import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readTcInputs, resetTcHealthForTest, sampleTcHealth, tcHealthOut, tcHealthSummary, useTcHealth, type TcHealthInput, type TcOutHealth, type TcOutId } from './tcHealth';
import { setDeckSyncEngaged } from './deckSyncState';
import type { PageLtcHealth } from './clock';
import type { GeneratorJump, GeneratorRealigns, GeneratorSample, NativeLtcHealth, TcOutStat } from './timecode';
import { log, logEntries } from '@/log/log';
import { defaultSettings, useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';

/**
 * 0.40.0 TIMECODE OUT dots: IN SYNC and 100 % SPEED per output, judged from plain inputs (TcHealthInput) by the sampler.
 * Every input is built here by hand; the sampler's memory starts over in each test.
 */
const T0 = 100_000;
/** the page's LTC at wall time t: generating, 10 ms ahead, its context running on time */
const page = (t: number, over: Partial<PageLtcHealth> = {}): PageLtcHealth => ({
  on: true, branch: 'generate', errMs: 10, holdFrame: null, wantHoldFrame: 300, jump: null, ctxState: 'running', ctxTime: t / 1000, sinkId: 'default', wantSink: 'default', ...over,
});
/** a quick Generator sample taken just before t: 10 ms ahead of the music, running */
const sample = (t: number, over: Partial<GeneratorSample> = {}): GeneratorSample => ({ t0: t - 15, t1: t - 5, rttMs: 10, currentSec: 10.01, running: true, timecode: '00:00:10:00', wantSec: 10, playing: true, inputs: [], ...over });
const sent = (over: Partial<TcOutStat> = {}): TcOutStat => ({ state: 'online', sentCount: 100, lastError: '', lastSentAgeMs: 20, resyncs: 0, lastResyncAgeMs: null, ...over });
const ltcHealth = (over: Partial<NativeLtcHealth> = {}): NativeLtcHealth => ({ clock: 'running', errMs: 0, speed: 1, jumps: 0, lastJumpAgeMs: null, lastJumpErrMs: 0, lastBlockAgeMs: 5, ...over });
/** the Generator's drift re-aligns so far: `count` at ×1.00, `steps` off it */
const realigns = (over: Partial<GeneratorRealigns> = {}): GeneratorRealigns => ({ count: 0, lastErrMs: 0, steps: 0, stepRate: 1, ...over });

function inp(t: number, over: Partial<TcHealthInput> = {}): TcHealthInput {
  return {
    native: true, nltc: false, hidden: false, playing: true, musicHeard: true, hasSong: true, scrubbing: false,
    rate: 1, rateCause: 'tempo', deckPitch: true, deckPitchPct: null, hold: true, fps: '30',
    outs: { ltc: false, mtc: false, artnet: false }, gen: 0,
    page: page(t), pageMode: 'generate', pageHasTc: false, pageError: '', pageTcSink: 'default', pageDeviceGone: false, pageDeviceName: 'Speakers', deviceNames: { abc: 'LTC Interface' },
    genSample: sample(t), genJump: null, genRealigns: realigns(), leadPending: false, fastAgeMs: 100,
    mtc: sent(), artnet: sent(), mtcService: 'online',
    nltcStatus: null, nltcHealth: null, nltcHealthAt: 0,
    recentPauseMs: 0, playheadSec: 10, wantStoppedSec: 10, playheadTc: '00:00:10:00', heldTc: '00:00:10:00', pageHeldTc: '', ltcDevice: 'the default output',
    ...over,
  };
}
const LTC = { outs: { ltc: true, mtc: false, artnet: false } };
const MTC = { outs: { ltc: false, mtc: true, artnet: false } };
const MAC = (t: number, over: Partial<NativeLtcHealth> = {}): Partial<TcHealthInput> => ({ nltc: true, page: null, outs: { ltc: true, mtc: false, artnet: false }, nltcStatus: { state: 'running', device: 'Out', deviceType: 'CoreAudio', sampleRate: 48000, outputLatencyMs: 5, channels: 2, channel: 0, error: '', renderedFrames: 1 }, nltcHealth: ltcHealth(over), nltcHealthAt: t - 5 });

const out = (id: TcOutId): TcOutHealth => useTcHealth.getState().outputs[id];
/** sample at each time (ms after T0), with the input made for that time; the outputs after the last */
function run(steps: number[], mk: (t: number) => TcHealthInput): Record<TcOutId, TcOutHealth> {
  for (const s of steps) sampleTcHealth(T0 + s, mk(T0 + s));
  return useTcHealth.getState().outputs;
}
const once = (mk: (t: number) => TcHealthInput) => run([0], mk);
const tcLines = () => logEntries().filter((e) => e.src === 'timecode' || e.src === 'audio');

/** the LOG's own clock (logOnce and logRepeat fold a line within 10 s): a minute on for each test, so none folds into another's */
let logClock = Date.UTC(2026, 9, 20, 20);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  logClock += 60_000;
  vi.setSystemTime(logClock);
  resetTcHealthForTest();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('100 % SPEED', () => {
  it('×1.00 is green, a hair off it too; TEMPO ×1.02 is red and says so', () => {
    expect(once((t) => inp(t, MTC)).mtc.speed).toMatchObject({ state: 'ok', label: '×1.00' });
    resetTcHealthForTest();
    expect(once((t) => inp(t, { ...MTC, rate: 1.0004 })).mtc.speed).toMatchObject({ state: 'ok', label: '×1.00' });
    resetTcHealthForTest();
    const s = once((t) => inp(t, { ...MTC, rate: 1.02 })).mtc.speed;
    expect(s).toMatchObject({ state: 'bad', label: '×1.02', rate: 1.02 });
    expect(s.help).toContain('TEMPO is at ×1.02');
    expect(s.help).toContain('Set TEMPO back to ×1.00.');
  });
  it('the DJ\'s pitch: red on the Generator\'s outputs (never "switch PITCH off"), a half ring on the page\'s LTC', () => {
    const s = once((t) => inp(t, { ...MTC, rate: 1.02, rateCause: 'deck' })).mtc.speed;
    expect(s.state).toBe('bad');
    expect(s.help).toContain('DECK SYNC follows the DJ\'s pitch (+2.00 %)');
    expect(s.help).not.toMatch(/PITCH off/);
    resetTcHealthForTest();
    const p = once((t) => inp(t, { ...LTC, rate: 1.02, rateCause: 'deck', deckPitch: true })).ltc.speed;
    expect(p).toMatchObject({ state: 'steps', label: '×1.02 — the DJ\'s pitch' });
    expect(p.help).toContain('drifts 2.00 % faster');
  });
  it('29.97 NDF counts slow by definition — still real time; stopped is idle; off is off', () => {
    expect(once((t) => inp(t, { ...MTC, fps: '29.97 NDF' })).mtc.speed.help).toContain('counts 0.1 % slow');
    resetTcHealthForTest();
    expect(once((t) => inp(t, { ...MTC, playing: false, genSample: sample(t, { playing: false, running: false }) })).mtc.speed).toMatchObject({ state: 'idle', label: 'stopped' });
    resetTcHealthForTest();
    expect(once((t) => inp(t)).mtc.speed).toMatchObject({ state: 'off', label: 'off' });
  });
});

describe('IN SYNC — the page\'s LTC (Windows)', () => {
  it('10 ms ahead: in step', () => {
    const s = once((t) => inp(t, LTC)).ltc.sync;
    expect(s).toMatchObject({ state: 'ok', label: 'in step', errMs: 10, measured: 'model' });
    expect(s.help).toMatch(/^In step — 10 ms ahead of the music\. It turns red past 40 ms/);
  });
  it('55 ms once is still in step, twice is red; back to 5 ms the red stands a second', () => {
    const mk = (err: number) => (t: number) => inp(t, { ...LTC, page: page(t, { errMs: err }) });
    expect(run([0], mk(55)).ltc.sync.state).toBe('ok');
    const bad = run([250], mk(55)).ltc.sync;
    expect(bad).toMatchObject({ state: 'bad', label: '55 ms off' });
    expect(bad.help).toContain('Its drift correction re-aligns it within a second.');
    expect(run([500], mk(5)).ltc.sync.state).toBe('bad');
    expect(run([1300], mk(5)).ltc.sync).toMatchObject({ state: 'ok', label: 'in step' });
  });
  it('the operator\'s locate is amber "locating", DECK SYNC\'s too; three DECK SYNC re-seeks in 20 s are a steady amber', () => {
    const loc = once((t) => inp(t, { ...LTC, page: page(t, { jump: { at: t - 300, why: 'locate', errMs: 0 } }) })).ltc.sync;
    expect(loc).toMatchObject({ state: 'wait', label: 'locating' });
    expect(loc.help).toContain('the playhead or a timecode setting moved 300 ms ago');
    resetTcHealthForTest();
    const deck = once((t) => inp(t, { ...LTC, page: page(t, { jump: { at: t - 200, why: 'deck', errMs: 0 } }) })).ltc.sync;
    expect(deck.help).toContain('DECK SYNC moved the playhead');
    resetTcHealthForTest();
    const jumps = [T0, T0 + 8000, T0 + 16000];
    // PITCH off while the DJ's deck plays at +2 %
    const mk = (t: number) => { const last = jumps.filter((j) => j <= t).at(-1)!; return inp(t, { ...LTC, deckPitch: false, deckPitchPct: 2, page: page(t, { jump: { at: last, why: 'deck', errMs: 0 } }) }); };
    const steady = run([0, 8000, 16000], mk).ltc;
    expect(steady.sync).toMatchObject({ state: 'steps', label: 'DECK SYNC re-seeks every 8 s' });
    expect(steady.sync.help).toContain('Switch PITCH on in DECK SYNC');
    expect(steady.sync.help).not.toMatch(/PITCH off/);
    expect(steady.reseeks).toHaveLength(3);
  });
  it('BACKUP [0.43.0]: a STANDBY\'s follow re-seek and a takeover\'s stamp are amber "locating" with their cause, never a red jump', () => {
    const mirror = once((t) => inp(t, { ...LTC, page: page(t, { jump: { at: t - 250, why: 'mirror', errMs: 0 } }) })).ltc.sync;
    expect(mirror).toMatchObject({ state: 'wait', label: 'locating' });
    expect(mirror.help).toContain('this STANDBY computer followed the LIVE computer\'s playhead 250 ms ago');
    resetTcHealthForTest();
    const took = once((t) => inp(t, { ...MTC, genJump: { at: t - 150, why: 'takeover', errMs: 0 } })).mtc.sync;
    expect(took).toMatchObject({ state: 'wait', label: 'locating' });
    expect(took.help).toContain('this computer took the show over 150 ms ago');
  });
  it('a re-align is red; a stall is red "skipped ahead", with StruKture\'s own pause named', () => {
    const re = once((t) => inp(t, { ...LTC, page: page(t, { jump: { at: t - 100, why: 'realign', errMs: 62 } }) })).ltc;
    expect(re.sync).toMatchObject({ state: 'bad', label: 're-aligned' });
    expect(re.sync.help).toContain('it was 62 ms ahead of it');
    expect(re.realigns).toHaveLength(1);
    expect(re.lastRealign).toBe('re-aligned');
    resetTcHealthForTest();
    const st = once((t) => inp(t, { ...LTC, recentPauseMs: 400, page: page(t, { jump: { at: t - 100, why: 'stall', errMs: 380 } }) })).ltc;
    expect(st.sync).toMatchObject({ state: 'bad', label: 'skipped ahead' });
    expect(st.sync.help).toContain('started again 380 ms ahead');
    expect(st.sync.help).toContain('StruKture itself paused 400 ms just before');
    expect(st.lastRealign).toBe('skipped ahead');
  });
  it('heard, no branch after 600 ms: not playing, saying the timecode side is not loaded; before the music is heard: starting', () => {
    const mk = (t: number) => inp(t, { ...LTC, pageMode: 'file', pageHasTc: false, page: page(t, { branch: null, errMs: null }) });
    expect(run([0], mk).ltc.sync).toMatchObject({ state: 'wait', label: 'starting' });
    const np = run([600], mk).ltc.sync;
    expect(np).toMatchObject({ state: 'bad', label: 'not playing' });
    expect(np.help).toContain('the song\'s timecode side is not loaded yet');
    resetTcHealthForTest();
    expect(run([0, 400], (t) => inp(t, { ...LTC, musicHeard: false })).ltc.sync).toMatchObject({ state: 'wait', label: 'starting' });
  });
  it('no timecode side, a device gone, the wrong device, a stopped device', () => {
    expect(once((t) => inp(t, { ...LTC, pageMode: null })).ltc.sync).toMatchObject({ state: 'bad', label: 'no timecode side' });
    resetTcHealthForTest();
    const gone = once((t) => inp(t, { ...LTC, pageDeviceGone: true, pageDeviceName: 'LTC Interface' })).ltc.sync;
    expect(gone).toMatchObject({ state: 'bad', label: 'device gone' });
    expect(gone.help).toMatch(/^LTC Interface is not connected/);
    resetTcHealthForTest();
    const wrong = once((t) => inp(t, { ...LTC, pageTcSink: 'abc', page: page(t, { sinkId: 'default', wantSink: 'abc' }) })).ltc.sync;
    expect(wrong).toMatchObject({ state: 'bad', label: 'wrong device' });
    expect(wrong.help).toContain('The LTC plays to the default output, not to LTC Interface');
    resetTcHealthForTest();
    const susp = run([0, 300], (t) => inp(t, { ...LTC, page: page(t, { ctxState: 'suspended' }) })).ltc.sync;
    expect(susp).toMatchObject({ state: 'bad', label: 'device stopped' });
    expect(susp.help).toContain('its audio context is suspended');
    resetTcHealthForTest();
    const frozen = run([0, 300], (t) => inp(t, { ...LTC, page: page(t, { ctxTime: 50 }) })).ltc.sync;
    expect(frozen).toMatchObject({ state: 'bad', label: 'device stopped' });
    expect(frozen.help).toContain('its clock stands still');
    // a pick still on its way is no wrong device
    resetTcHealthForTest();
    expect(once((t) => inp(t, { ...LTC, pageTcSink: '', page: page(t, { sinkId: 'default', wantSink: 'abc' }) })).ltc.sync.state).toBe('ok');
  });
  it('stopped: SILENT is idle, HOLD on the playhead\'s frame is green, another frame red, file LTC idle', () => {
    const stopped = (t: number, over: Partial<PageLtcHealth>, more: Partial<TcHealthInput> = {}) => inp(t, { ...LTC, playing: false, musicHeard: false, page: page(t, { branch: null, errMs: null, ...over }), ...more });
    expect(once((t) => stopped(t, {}, { hold: false })).ltc.sync).toMatchObject({ state: 'idle', label: 'silent while stopped' });
    resetTcHealthForTest();
    expect(once((t) => stopped(t, { holdFrame: 300, wantHoldFrame: 300 })).ltc.sync).toMatchObject({ state: 'ok', label: 'holding' });
    resetTcHealthForTest();
    const other = once((t) => stopped(t, { holdFrame: 290, wantHoldFrame: 300 }, { pageHeldTc: '00:00:09:20' })).ltc.sync;
    expect(other).toMatchObject({ state: 'bad', label: 'holds another frame' });
    expect(other.help).toContain('Holding 00:00:09:20 while the playhead stands at 00:00:10:00');
    resetTcHealthForTest();
    expect(once((t) => stopped(t, {}, { pageMode: 'file' })).ltc.sync).toMatchObject({ state: 'idle', label: 'file LTC does not hold' });
    // a scrub moves the playhead before the held frame follows it
    resetTcHealthForTest();
    expect(once((t) => stopped(t, { holdFrame: 290, wantHoldFrame: 300 }, { scrubbing: true })).ltc.sync).toMatchObject({ state: 'wait', label: 'locating' });
  });
  it('TEMPO ×1.02: the page\'s LTC follows the music, so IN SYNC is judged as usual and only SPEED is red', () => {
    const o = once((t) => inp(t, { ...LTC, rate: 1.02 })).ltc;
    expect(o.sync).toMatchObject({ state: 'ok', label: 'in step' });
    expect(o.speed).toMatchObject({ state: 'bad', label: '×1.02' });
    expect(o.speed.help).toContain('a follower playing its own timeline runs 2.00 % faster');
  });
});

describe('IN SYNC — MTC and Art-Net timecode (the Generator)', () => {
  it('off, no Generator, and the browser (hidden)', () => {
    expect(once((t) => inp(t)).mtc.sync).toMatchObject({ state: 'off', label: 'off' });
    resetTcHealthForTest();
    const ng = once((t) => inp(t, { ...MTC, gen: -1 })).mtc;
    expect(ng.sync).toMatchObject({ state: 'off', label: 'no Generator' });
    expect(ng.speed).toMatchObject({ state: 'off', label: 'no Generator' });
    resetTcHealthForTest();
    const br = once((t) => inp(t, { ...MTC, native: false, outs: { ltc: true, mtc: true, artnet: true } }));
    expect(br.mtc.hidden).toBe(true);
    expect(br.artnet.hidden).toBe(true);
    expect(br.ltc.hidden).toBe(false);
  });
  it('a TEMPO off ×1.00 makes the Generator step — every 2 s at ×1.02 even 90 ms off with a fresh re-align, every 4 s at ×0.99, every 10 s at ×1.004', () => {
    const o = once((t) => inp(t, { ...MTC, rate: 1.02, genSample: sample(t, { currentSec: 9.91 }), genJump: { at: t - 100, why: 'realign', errMs: -90 } })).mtc;
    expect(o.sync).toMatchObject({ state: 'steps', label: 'steps every 2 s' });
    expect(o.sync.help).toContain('falls behind and jumps about every 2 s');
    expect(o.sync.help).toContain('Set TEMPO back to ×1.00.');
    expect(o.sync.help).toContain('LTC from this page follows the music\'s speed smoothly.');
    expect(o.realigns).toHaveLength(0);      // the steps of a speed off ×1.00 are no unasked jumps
    resetTcHealthForTest();
    expect(once((t) => inp(t, { ...MTC, rate: 0.99 })).mtc.sync.label).toBe('steps every 4 s');
    resetTcHealthForTest();
    expect(once((t) => inp(t, { ...MTC, rate: 1.004 })).mtc.sync.label).toBe('steps every 10 s');
  });
  it('a resync 300 ms ago is red "skipped ahead"; not running 600 ms after the music is heard is red', () => {
    const r = once((t) => inp(t, { ...MTC, mtc: sent({ resyncs: 1, lastResyncAgeMs: 300 }) })).mtc.sync;
    expect(r).toMatchObject({ state: 'bad', label: 'skipped ahead' });
    expect(r.help).toMatch(/^MTC skipped ahead 30\d ms ago to catch up/);
    resetTcHealthForTest();
    const mk = (t: number) => inp(t, { ...MTC, genSample: sample(t, { running: false }) });
    expect(run([0], mk).mtc.sync.label).toBe('starting');
    expect(run([600], mk).mtc.sync).toMatchObject({ state: 'bad', label: 'not running' });
  });
  it('nothing sent for 900 ms is red once the output has been on a second; an error is red and SPEED stands down', () => {
    const mk = (age: number) => (t: number) => inp(t, { ...MTC, mtc: sent({ lastSentAgeMs: age }) });
    expect(run([0], mk(900)).mtc.sync.state).toBe('ok');
    const ns = run([1100], mk(900)).mtc;
    expect(ns.sync).toMatchObject({ state: 'bad', label: 'nothing sent' });
    expect(ns.sync.help).toContain('StruKture\'s timer or the MIDI port stalled');
    expect(ns.speed).toMatchObject({ state: 'idle', label: '—' });
    resetTcHealthForTest();
    const er = once((t) => inp(t, { ...MTC, mtc: sent({ lastError: 'port busy' }) })).mtc;
    expect(er.sync).toMatchObject({ state: 'bad', label: 'error' });
    expect(er.speed).toMatchObject({ state: 'idle', label: '—' });
    expect(er.reason).toBe('fails to send');
  });
  it('slow answers: not measured for 2 s, engine slow after 10 s; 55 ms off with a 40 ms round trip is still in step (X46)', () => {
    const slow = (t: number) => inp(t, { ...MTC, genSample: sample(t, { rttMs: 120, t0: t - 125 }) });
    expect(run([0, 2100], slow).mtc.sync).toMatchObject({ state: 'wait', label: 'not measured' });
    resetTcHealthForTest();
    const es = run([0, 11000], (t) => ({ ...slow(t), fastAgeMs: 12000 })).mtc.sync;
    expect(es).toMatchObject({ state: 'bad', label: 'engine slow' });
    expect(es.help).toContain('the last answer took 120 ms');
    resetTcHealthForTest();
    const ok = run([0, 250, 500], (t) => inp(t, { ...MTC, genSample: sample(t, { rttMs: 40, t0: t - 45, currentSec: 10.055 }) })).mtc.sync;
    expect(ok).toMatchObject({ state: 'ok', label: 'in step', rttMs: 40 });
    expect(ok.help).toContain('±20 ms');
  });
  it('stopped with HOLD: within a frame is holding, 2 s off holds another frame; a stale reading is waiting', () => {
    const st = (t: number, cur: number) => inp(t, { ...MTC, playing: false, musicHeard: false, genSample: sample(t, { playing: false, running: false, currentSec: cur }) });
    expect(once((t) => st(t, 10.01)).mtc.sync).toMatchObject({ state: 'ok', label: 'holding' });
    resetTcHealthForTest();
    const other = once((t) => st(t, 12)).mtc.sync;
    expect(other).toMatchObject({ state: 'bad', label: 'holds another frame' });
    resetTcHealthForTest();
    expect(once((t) => inp(t, { ...MTC, genSample: sample(t - 2500) })).mtc.sync).toMatchObject({ state: 'wait', label: 'waiting' });
  });
  it('an input engine locked on StruKture\'s own MTC, 12 ms behind: in sync at the input', () => {
    const s = once((t) => inp(t, { ...MTC, genSample: sample(t, { inputs: [{ src: 'MTC (MIDI device)', locked: true, currentSec: 9.988 }] }) })).mtc.sync;
    expect(s).toMatchObject({ state: 'ok', label: 'in sync · at the input', measured: 'input' });
    expect(Math.round(s.errMs!)).toBe(-12);
    expect(s.help).toContain('Measured at the input');
  });
});

describe('IN SYNC — StruKture\'s own LTC on a Mac', () => {
  it('the device gone (fallback) is silent; a device that stopped asking for audio is red', () => {
    expect(once((t) => inp(t, MAC(t, { clock: 'fallback' }))).ltc.sync).toMatchObject({ state: 'bad', label: 'silent' });
    resetTcHealthForTest();
    const ds = once((t) => inp(t, MAC(t, { lastBlockAgeMs: 2000 }))).ltc.sync;
    expect(ds).toMatchObject({ state: 'bad', label: 'device stopped' });
    expect(ds.help).toMatch(/^The default output stopped asking for audio 2 s ago/);
  });
  it('its own jump: with a Generator locate 150 ms before it, locating; with no stamp, re-aligned', () => {
    const mk = (stamp: GeneratorJump | null) => (t: number) => inp(t, { ...MAC(t, { jumps: 1, lastJumpAgeMs: 195, lastJumpErrMs: -70 }), genJump: stamp });
    expect(once((t) => mk({ at: t - 350, why: 'locate', errMs: 0 })(t)).ltc.sync).toMatchObject({ state: 'wait', label: 'locating' });
    resetTcHealthForTest();
    const re = once(mk(null)).ltc.sync;
    expect(re).toMatchObject({ state: 'bad', label: 're-aligned' });
    expect(re.help).toContain('it was 70 ms off');
  });
  it('the error is the Generator\'s plus the LTC\'s own; an older host follows the Generator alone', () => {
    const s = once((t) => inp(t, MAC(t, { errMs: 7 }))).ltc.sync;
    expect(s).toMatchObject({ state: 'ok', label: 'in step' });
    expect(Math.round(s.errMs!)).toBe(17);
    resetTcHealthForTest();
    const old = once((t) => inp(t, { ...MAC(t), nltcHealth: null })).ltc.sync;
    expect(old.state).toBe('ok');
    expect(old.help).toContain('does not report LTC\'s own position');
  });
});

describe('the store and the LOG', () => {
  it('rev moves when a reading changes, not when it stays', () => {
    run([0], (t) => inp(t, MTC));
    const rev = useTcHealth.getState().rev;
    run([250], (t) => inp(t, MTC));
    expect(useTcHealth.getState().rev).toBe(rev);
    run([500], (t) => inp(t, { ...MTC, rate: 1.02 }));
    expect(useTcHealth.getState().rev).toBe(rev + 1);
  });
  it('steps: one warning when they start, one line when they end', () => {
    const before = tcLines().length;
    // (a rate of its own: logOnce keeps a line another test just logged from coming back within 10 s)
    run([0, 250, 500], (t) => inp(t, { ...MTC, rate: 1.025 }));
    const lines = tcLines().slice(before);
    expect(lines.filter((l) => /^timecode out steps every 2 s · the music plays at ×1\.025 \(TEMPO\) and MTC run at ×1\.00/.test(l.msg))).toHaveLength(1);
    run([750], (t) => inp(t, MTC));
    expect(tcLines().at(-1)?.msg).toBe('timecode out runs with the music again · ×1.00');
  });
  it('a resync, a Generator re-align at ×1.00 (and none for a step made at ×1.02: L2 says those while the window shows)', () => {
    run([0], (t) => inp(t, MTC));
    run([250], (t) => inp(t, { ...MTC, mtc: sent({ resyncs: 1, lastResyncAgeMs: 100 }) }));
    expect(tcLines().at(-1)).toMatchObject({ level: 'warn', msg: 'MTC skipped ahead to catch up · StruKture\'s timer stalled for more than two frames' });
    resetTcHealthForTest();
    run([0], (t) => inp(t, { ...MTC, genJump: { at: t - 50, why: 'realign', errMs: 62 }, genRealigns: realigns({ count: 1, lastErrMs: 62 }) }));
    expect(tcLines().at(-1)?.msg).toBe('timecode out re-aligned to the music · MTC · was 62 ms ahead');
    resetTcHealthForTest();
    const before = tcLines().length;
    run([0], (t) => inp(t, { ...MTC, rate: 1.02, genJump: { at: t - 50, why: 'realign', errMs: 62 }, genRealigns: realigns({ steps: 1, stepRate: 1.02 }) }));
    expect(tcLines().slice(before).filter((l) => /re-aligned to the music|stepped to catch up/.test(l.msg))).toHaveLength(0);
  });
  it('nothing sent for 2 s: one warning; back in sync: one line', () => {
    const mk = (age: number) => (t: number) => inp(t, { ...MTC, mtc: sent({ lastSentAgeMs: age }) });
    run([0], mk(20));
    run([1100, 1350, 1600, 2000, 2500, 3200, 3500], mk(2000));
    const warns = tcLines().filter((l) => l.msg.startsWith('MTC out is not in sync with the music · nothing sent — Nothing has gone out on MTC'));
    expect(warns).toHaveLength(1);
    run([4800], mk(20));
    expect(tcLines().at(-1)?.msg).toBe('MTC out is in sync with the music again');
  });
  it('the Windows LTC device gone: a warning; and nothing at all while the window is hidden', () => {
    run([0], (t) => inp(t, { ...LTC, pageDeviceGone: true, pageDeviceName: 'LTC Interface' }));
    expect(tcLines().some((l) => l.msg === 'LTC out · LTC Interface is not connected — the LTC goes nowhere, or to the default output')).toBe(true);
    resetTcHealthForTest();
    const before = logEntries().length;
    const rev = useTcHealth.getState().rev;
    run([0, 250], (t) => inp(t, { ...MTC, hidden: true, rate: 1.02, mtc: sent({ resyncs: 3 }) }));
    expect(logEntries().length).toBe(before);
    expect(useTcHealth.getState().rev).toBe(rev);
  });
});

describe('passive reads (MCP, SHOW CHECK)', () => {
  it('a stale store is judged on a copy of the memory: each read is the one sample it measured, and logs nothing', () => {
    const bad = (t: number) => inp(t, { ...LTC, page: page(t, { errMs: 55 }), genJump: { at: t - 10, why: 'realign', errMs: 62 }, genRealigns: realigns({ count: 1, lastErrMs: 62 }) });
    const before = logEntries().length;
    for (const s of [0, 250]) {
      const h = tcHealthOut(T0 + s, bad(T0 + s));
      expect(h.outputs.find((o) => o.output === 'LTC')?.inSync).toMatchObject({ state: 'bad', label: '55 ms off', errMs: 55 });
    }
    expect(logEntries().length).toBe(before);
    // the sampler's own count starts from nothing: its second sample is the first red
    run([500], bad);
    expect(out('ltc').sync.state).toBe('ok');
    run([750], bad);
    expect(out('ltc').sync.state).toBe('bad');
  });
  it('a hidden window (the sampler skips): MTC 90 ms ahead reads red over MCP and SHOW CHECK, never "in step" [review 0.40.0 #23]', () => {
    // the sampler last saw MTC in step, then the window was minimised
    run([0], (t) => inp(t, MTC));
    const off = (t: number) => inp(t, { ...MTC, hidden: true, genSample: sample(t, { currentSec: 10.09 }) });
    for (const s of [2000, 2500]) {
      const h = tcHealthOut(T0 + s, off(T0 + s));
      expect(h.outputs.find((o) => o.output === 'MTC')?.inSync).toMatchObject({ state: 'bad', label: '90 ms off', errMs: 90 });
      expect(tcHealthSummary(T0 + s, off(T0 + s)).find((o) => o.id === 'mtc')).toMatchObject({ sync: 'bad', reason: 'is 90 ms ahead of the music' });
    }
    // 30 ms ahead stays in step
    expect(tcHealthOut(T0 + 3000, inp(T0 + 3000, { ...MTC, hidden: true, genSample: sample(T0 + 3000, { currentSec: 10.03 }) })).outputs[1].inSync.state).toBe('ok');
  });
  it('get_timecode_health\'s shape; a fresh store is read as it is', () => {
    run([0], (t) => inp(t, { ...MTC, rate: 1.02 }));
    const h = tcHealthOut(T0 + 100);
    expect(h).toMatchObject({ playing: true, rate: 1.02, fps: '30', hold: true, generatorEngine: 'ENG 1', thresholdMs: 40 });
    expect(h.outputs.map((o) => o.output)).toEqual(['LTC', 'MTC', 'ART-NET']);
    expect(h.outputs[1]).toMatchObject({ on: true, clock: 'generator', inSync: { state: 'steps', label: 'steps every 2 s' }, speed: { state: 'bad', label: '×1.02', rate: 1.02 } });
    expect(h).not.toHaveProperty('note');
  });
  it('a never-sampled store: tcHealthSummary judges the stores now', () => {
    useSettings.getState().replace({ ...defaultSettings(), tcOutOn: true });
    useApp.setState({ songs: [], activeSong: 0 });
    const s = tcHealthSummary();
    expect(s.map((o) => o.id)).toEqual(['ltc', 'mtc', 'artnet']);
    expect(s[0]).toMatchObject({ on: true, what: 'LTC out', clock: 'page' });
    expect(s[0].sync).not.toBe('off');
    useSettings.getState().replace(defaultSettings());
  });
});

describe('a dot never reads in step or amber for an output that is dead, silent or unmeasured — and says the real why [review 0.40.0]', () => {
  /** DECK SYNC / TC FOLLOW re-seeks at T0, +4 s and +8 s, `why` */
  const reseeking = (why: 'deck' | 'chase', over: (t: number) => Partial<TcHealthInput> = () => ({})) => {
    const jumps = [T0, T0 + 4000, T0 + 8000];
    return (t: number) => {
      const last = jumps.filter((j) => j <= t).at(-1)!;
      return inp(t, { ...MTC, genJump: { at: last, why, errMs: 0 }, ...over(t) });
    };
  };
  it('#3 PITCH on: DECK SYNC\'s re-seeks are the deck\'s own jumps — never "PITCH is off", in the dot or the LOG', () => {
    const before = tcLines().length;
    const o = run([0, 4000, 8000], reseeking('deck', () => ({ deckPitch: true, deckPitchPct: 1.5, rate: 1 }))).mtc;
    expect(o.sync).toMatchObject({ state: 'steps', label: 'DECK SYNC re-seeks every 4 s' });
    expect(o.sync.help).toContain('the deck jumped (a loop, a hot cue, a search) or the music drifted 40 ms off it (PITCH is on');
    expect(o.sync.help).not.toMatch(/PITCH is off|Switch PITCH on/);
    const lines = tcLines().slice(before).map((l) => l.msg);
    expect(lines).toContain('timecode out jumps with every DECK SYNC re-seek · the deck jumps (a loop, a hot cue) or drifts');
    expect(lines.some((l) => /PITCH is off/.test(l))).toBe(false);
  });
  it('#3 PITCH off with the deck at +1.50 %: PITCH off is the reason, and the deck\'s pitch is named; at 0 % it is not', () => {
    const off = run([0, 4000, 8000], reseeking('deck', () => ({ deckPitch: false, deckPitchPct: 1.5 }))).mtc.sync;
    expect(off.help).toContain('PITCH is off, so the music plays at ×1.00 while the deck plays at +1.50 %');
    expect(off.help).toContain('Switch PITCH on in DECK SYNC');
    resetTcHealthForTest();
    const zero = run([0, 4000, 8000], reseeking('deck', () => ({ deckPitch: false, deckPitchPct: 0 }))).mtc.sync;
    expect(zero.help).toContain('the deck jumped (a loop, a hot cue, a search)');
    expect(zero.help).not.toMatch(/PITCH is off|Switch PITCH on/);
  });
  it('#3 the deck\'s pitch reaches the dots only while DECK SYNC drives', () => {
    setDeckSyncEngaged(true, 1.5);
    expect(readTcInputs(T0).deckPitchPct).toBe(1.5);
    setDeckSyncEngaged(true, Number.NaN);
    expect(readTcInputs(T0).deckPitchPct).toBeNull();
    setDeckSyncEngaged(false, 1.5);
    expect(readTcInputs(T0).deckPitchPct).toBeNull();
  });
  it('#3 TC FOLLOW at TEMPO ×1.00: the incoming clock jumped — never "TEMPO is off"; the page\'s LTC at ×1.02 says TEMPO', () => {
    const before = tcLines().length;
    const unity = run([0, 4000, 8000], reseeking('chase')).mtc.sync;
    expect(unity).toMatchObject({ state: 'steps', label: 'TC FOLLOW re-seeks every 4 s' });
    expect(unity.help).toContain('the incoming clock jumped (its sender located or looped)');
    expect(unity.help).not.toMatch(/TEMPO/);
    expect(tcLines().slice(before).map((l) => l.msg)).toContain('timecode out jumps with every TC FOLLOW re-seek · the incoming clock jumps or drifts');
    resetTcHealthForTest();
    const jumps = [T0, T0 + 4000, T0 + 8000];
    const tempo = run([0, 4000, 8000], (t) => inp(t, { ...LTC, rate: 1.02, page: page(t, { jump: { at: jumps.filter((j) => j <= t).at(-1)!, why: 'chase', errMs: 0 } }) })).ltc.sync;
    expect(tempo.help).toContain('TEMPO is off ×1.00 (×1.02)');
  });
  it('#4 the Generator stands while the music plays at the DJ\'s +1.5 %: red "not running", not amber "steps"', () => {
    const mk = (t: number) => inp(t, { ...MTC, rate: 1.015, rateCause: 'deck', genSample: sample(t, { running: false }) });
    expect(run([0], mk).mtc.sync.label).toBe('starting');
    const o = run([600], mk).mtc;
    expect(o.sync).toMatchObject({ state: 'bad', label: 'not running' });
    expect(o.speed).toMatchObject({ state: 'idle', label: '—' });
    // a pause and play quicker than a sample: within a second of its own jump the Generator is starting again
    resetTcHealthForTest();
    const quick = (t: number) => inp(t, { ...MTC, genJump: { at: T0 + 1000, why: 'locate', errMs: 0 }, genSample: sample(t, { running: t < T0 + 1000 || t > T0 + 1600 }) });
    expect(run([0, 600, 1200], quick).mtc.sync).toMatchObject({ state: 'wait', label: 'locating' });
    expect(run([2100], quick).mtc.sync).toMatchObject({ state: 'ok', label: 'in step' });
    resetTcHealthForTest();
    const stays = (t: number) => inp(t, { ...MTC, genJump: { at: T0 + 1000, why: 'locate', errMs: 0 }, genSample: sample(t, { running: t < T0 + 1000 }) });
    expect(run([0, 600, 1200, 2100], stays).mtc.sync).toMatchObject({ state: 'bad', label: 'not running' });
  });
  it('#4 the page\'s LTC with no branch after two DECK SYNC re-seeks: red "not playing", not amber "re-seeks"', () => {
    const jumps = [T0, T0 + 4000];
    const mk = (t: number) => inp(t, { ...LTC, page: page(t, { branch: null, errMs: null, jump: { at: jumps.filter((j) => j <= t).at(-1)!, why: 'deck', errMs: 0 } }) });
    run([0, 600, 4000], mk);
    // within a second of its own jump the branch may be starting again: the jump's own reading — never the re-seeks
    expect(out('ltc').sync).toMatchObject({ state: 'wait', label: 'locating' });
    const o = run([5200], mk).ltc;
    expect(o.sync).toMatchObject({ state: 'bad', label: 'not playing' });
    expect(o.speed).toMatchObject({ state: 'idle', label: '—' });
  });
  /** every 250 ms, as the sampler runs, from `from` to `to` ms after T0 */
  const every = (from: number, to: number) => Array.from({ length: Math.floor((to - from) / 250) + 1 }, (_, k) => from + k * 250);
  it('#4 R4 the page\'s LTC with no branch while DECK SYNC re-seeks every 4 s, sampled every 250 ms: red "not playing" through every re-seek, SPEED idle, no re-seek lines', () => {
    const before = tcLines().length;
    const jumps = [0, 4000, 8000, 12000, 16000].map((j) => T0 + j);
    const mk = (t: number) => inp(t, { ...LTC, page: page(t, { branch: null, errMs: null, jump: { at: jumps.filter((j) => j <= t).at(-1)!, why: 'deck', errMs: 0 } }) });
    const seen: [number, string, string, string][] = [];
    for (const s of every(0, 20000)) { const o = run([s], mk).ltc; seen.push([s, o.sync.state, o.sync.label, o.speed.label]); }
    // from the first second on (a jump never starts a dead output by itself)
    expect(seen.filter(([s]) => s >= 1000).filter(([, st, label, speed]) => st !== 'bad' || label !== 'not playing' || speed !== '—')).toEqual([]);
    const lines = tcLines().slice(before).map((l) => l.msg);
    expect(lines.some((l) => /jumps with every DECK SYNC re-seek|no longer jumps with the re-seeks/.test(l))).toBe(false);
    expect(lines.filter((l) => l.startsWith('LTC out is not in sync with the music · not playing'))).toHaveLength(1);
    expect(lines.some((l) => /not in sync with the music · not playing.*×\d/.test(l))).toBe(false);
  });
  it('#4 R4 the Generator never runs at the DJ\'s +1.5 %: through the play\'s own seek it reads locating, then red "not running" — never "steps", nothing logged as steps', () => {
    const before = tcLines().length;
    // the play's seek + play when the music is heard, 300 ms in
    const mk = (t: number) => inp(t, { ...MTC, rate: 1.015, rateCause: 'deck', genJump: t >= T0 + 300 ? { at: T0 + 300, why: 'locate', errMs: 0 } : null, genSample: sample(t, { running: false }) });
    const seen = every(0, 3000).map((s) => { const o = run([s], mk).mtc; return [s, o.sync.state, o.sync.label] as const; });
    expect(seen.filter(([, st]) => st === 'steps')).toEqual([]);
    expect(seen.find(([s]) => s === 750)).toEqual([750, 'wait', 'locating']);
    expect(seen.filter(([s]) => s >= 1500).every(([, st, label]) => st === 'bad' && label === 'not running')).toBe(true);
    expect(tcLines().slice(before).some((l) => /steps every/.test(l.msg))).toBe(false);
    // it runs again: IN SYNC holds its red a second, and SPEED stands down beside what IN SYNC shows
    const back = run([3100], (t) => inp(t, { ...MTC, rate: 1.015, rateCause: 'deck', genSample: sample(t) })).mtc;
    expect(back.sync).toMatchObject({ state: 'bad', label: 'not running' });
    expect(back.speed).toMatchObject({ state: 'idle', label: '—' });
  });
  it('#4 R15 a Generator that stood 10 s with quick answers is never "engine slow" after a seek: "not running" stands through it', () => {
    const before = tcLines().length;
    // its drift check has had no running Generator to time for 15 s; the engine answers in 10 ms
    const mk = (t: number) => inp(t, { ...MTC, fastAgeMs: 15000, genJump: t >= T0 + 11000 ? { at: T0 + 11000, why: 'locate', errMs: 0 } : null, genSample: sample(t, { running: false }) });
    const seen = every(0, 12500).map((s) => [s, run([s], mk).mtc.sync.label] as const);
    expect(seen.filter(([s]) => s >= 500).filter(([, label]) => label !== 'not running')).toEqual([]);
    expect(tcLines().slice(before).some((l) => /engine slow/.test(l.msg))).toBe(false);
    // sampled again only after a gap (a throttled timer): within a second of a seek, a quick answer is no slow engine either
    resetTcHealthForTest();
    run([0, 600], mk);
    expect(run([11200], mk).mtc.sync).toMatchObject({ state: 'wait', label: 'locating' });
    // the engine really answers slowly: engine slow, as before
    resetTcHealthForTest();
    run([0, 600], (t) => ({ ...mk(t), genSample: sample(t, { running: false, rttMs: 120, t0: t - 125 }) }));
    expect(run([11200], (t) => ({ ...mk(t), genSample: sample(t, { running: false, rttMs: 120, t0: t - 125 }) })).mtc.sync.label).toBe('engine slow');
  });
  it('#3 R17 PITCH off with the deck at +0.10 % and DECK SYNC re-seeking every 2 s: the deck\'s own jumps — drift that slow cannot do it, so never "Switch PITCH on"', () => {
    const before = tcLines().length;
    const jumps = [T0, T0 + 2000, T0 + 4000];
    const mk = (p: number) => (t: number) => inp(t, { ...MTC, deckPitch: false, deckPitchPct: p, genJump: { at: jumps.filter((j) => j <= t).at(-1)!, why: 'deck', errMs: 0 } });
    // (drift at +0.10 % takes 40 s to reach 40 ms; the re-seeks come every 2 s)
    const o = run([0, 2000, 4000], mk(0.1)).mtc.sync;
    expect(o).toMatchObject({ state: 'steps', label: 'DECK SYNC re-seeks every 2 s' });
    expect(o.help).toContain('the deck jumped (a loop, a hot cue, a search)');
    expect(o.help).not.toMatch(/PITCH is off|Switch PITCH on/);
    const lines = tcLines().slice(before).map((l) => l.msg);
    expect(lines).toContain('timecode out jumps with every DECK SYNC re-seek · the deck jumps (a loop, a hot cue) or drifts');
    expect(lines.some((l) => /PITCH is off/.test(l))).toBe(false);
    // at +2.00 % the drift itself re-seeks every 2 s: PITCH off is the reason
    resetTcHealthForTest();
    const drift = run([0, 2000, 4000], mk(2)).mtc.sync;
    expect(drift.help).toContain('PITCH is off, so the music plays at ×1.00 while the deck plays at +2.00 %');
  });
  it('#3 S13 PITCH off with the deck at +1.00 %, a hot cue a second after the first re-seek: the LOG\'s one line names PITCH off — never the first two re-seeks\' gap', () => {
    const before = tcLines().length;
    // DECK SYNC re-seeks at 0 s, the DJ's hot cue at 1 s, then the drift every 4 s (deckReseekEverySec(1) = 4)
    const jumps = [0, 1000, ...Array.from({ length: 11 }, (_, k) => 5000 + 4000 * k)].map((j) => T0 + j);
    const mk = (t: number) => inp(t, { ...MTC, deckPitch: false, deckPitchPct: 1, genJump: { at: jumps.filter((j) => j <= t).at(-1)!, why: 'deck', errMs: 0 } });
    const o = run(every(0, 46000), mk).mtc.sync;
    expect(o.help).toContain('PITCH is off, so the music plays at ×1.00 while the deck plays at +1.00 %');
    const lines = tcLines().slice(before).map((l) => l.msg).filter((l) => /jumps with every/.test(l));
    expect(lines).toEqual(['timecode out jumps with every DECK SYNC re-seek · PITCH is off and the deck plays at +1.00 %, which alone re-seeks about every 4 s — a loop or a hot cue on the deck re-seeks too']);
  });
  it('#4 the Mac\'s LTC plays silence at TEMPO ×1.02: red "silent"; engine slow at ×1.02: red "engine slow"', () => {
    const mac = run([0, 600], (t) => inp(t, { ...MAC(t, { clock: 'silent' }), rate: 1.02 })).ltc.sync;
    expect(mac).toMatchObject({ state: 'bad', label: 'silent' });
    resetTcHealthForTest();
    const slow = run([0, 11000], (t) => inp(t, { ...MTC, rate: 1.02, fastAgeMs: 12000, genSample: sample(t, { rttMs: 120, t0: t - 125 }) })).mtc.sync;
    expect(slow).toMatchObject({ state: 'bad', label: 'engine slow' });
    // a quick answer now: the steps, as before
    resetTcHealthForTest();
    expect(run([0, 11000], (t) => inp(t, { ...MTC, rate: 1.02, fastAgeMs: 12000 })).mtc.sync.label).toBe('steps every 2 s');
  });
  it('#5 an input engine TC FOLLOW chases reads the house clock: it never measures the output, and the Generator\'s own 200 ms stands', () => {
    const mk = (t: number) => inp(t, { ...MTC, genSample: sample(t, { currentSec: 10.2, inputs: [{ src: 'MTC (MIDI device)', locked: true, currentSec: 10.01, chases: true }] }) });
    const o = run([0, 250], mk).mtc.sync;
    expect(o).toMatchObject({ state: 'bad', label: '200 ms off', measured: 'model' });
    expect(o.help).not.toContain('Measured at the input');
  });
  it('#5 an input reading closer than StruKture\'s own error past 40 ms never hides it', () => {
    const mk = (t: number) => inp(t, { ...MTC, genSample: sample(t, { currentSec: 10.2, inputs: [{ src: 'MTC (MIDI device)', locked: true, currentSec: 10.01 }] }) });
    expect(run([0, 250], mk).mtc.sync).toMatchObject({ state: 'bad', label: '200 ms off', measured: 'model' });
    // the input reading further off than the model is what the receiver gets
    resetTcHealthForTest();
    const worse = (t: number) => inp(t, { ...MTC, genSample: sample(t, { inputs: [{ src: 'MTC (MIDI device)', locked: true, currentSec: 10.09 }] }) });
    expect(run([0, 250], worse).mtc.sync).toMatchObject({ state: 'bad', label: '90 ms off', measured: 'input' });
  });
  it('#24 an input reading 70 ms ahead at 30 fps is red past 40 ms like any other — the decoders already add back their frame', () => {
    const mk = (t: number) => inp(t, { ...MTC, genSample: sample(t, { rttMs: 30, t0: t - 35, inputs: [{ src: 'MTC (MIDI device)', locked: true, currentSec: 10.07 }] }) });
    expect(run([0], mk).mtc.sync.state).toBe('ok');
    const o = run([250], mk).mtc.sync;
    expect(o).toMatchObject({ state: 'bad', label: '70 ms off', measured: 'input' });
    // 50 ms with a 30 ms round trip (±15 ms) is inside it
    resetTcHealthForTest();
    const near = (t: number) => inp(t, { ...MTC, genSample: sample(t, { rttMs: 30, t0: t - 35, inputs: [{ src: 'MTC (MIDI device)', locked: true, currentSec: 10.05 }] }) });
    expect(run([0, 250, 500], near).mtc.sync).toMatchObject({ state: 'ok', label: 'in sync · at the input' });
  });
  it('#25 a Timecode lead slider still moving: the Generator outputs read "locating", not red, and nothing is logged as out of sync', () => {
    const before = tcLines().length;
    // the lead moved 120 ms, the Generator follows only once the slider rests
    const o = run([0, 250, 500, 750, 1000, 1250, 1500, 1750, 2000, 2250, 2500], (t) => inp(t, { ...MTC, leadPending: true, genSample: sample(t, { currentSec: 9.88 }) })).mtc.sync;
    expect(o).toMatchObject({ state: 'wait', label: 'locating' });
    expect(o.help).toContain('the Timecode lead is moving');
    expect(tcLines().slice(before).some((l) => /not in sync|re-aligned/.test(l.msg))).toBe(false);
  });
  it('#22 the Generator re-aligned twice while the window was hidden: the LOG names both then, and not again when it shows', () => {
    run([0], (t) => inp(t, MTC));
    const before = tcLines().length;
    run([1000], (t) => inp(t, { ...MTC, hidden: true, genRealigns: realigns({ count: 2, lastErrMs: -55 }) }));
    const lines = tcLines().slice(before).map((l) => l.msg);
    expect(lines).toEqual(['timecode out re-aligned to the music 2 times · MTC · the last was 55 ms behind']);
    // nothing else is judged while hidden: the store stands
    expect(useTcHealth.getState().sampledAt).toBe(T0);
    run([30_000], (t) => inp(t, { ...MTC, genRealigns: realigns({ count: 2, lastErrMs: -55 }) }));
    expect(tcLines().slice(before).filter((l) => /re-aligned to the music/.test(l.msg))).toHaveLength(1);
  });
  it('#22 R5 the Generator stepped 30 times at the DJ\'s +2 % while the window was hidden: the LOG names them then — the speed each was made at, not the one the window comes back to', () => {
    run([0], (t) => inp(t, MTC));
    const before = tcLines().length;
    log('info', 'timecode', 'R5');   // (a line of its own: the next is never folded into an earlier test's ×N)
    // (a throttled timer: one hidden pass a minute; the DJ is back at 0 % by then)
    run([60_000], (t) => inp(t, { ...MTC, hidden: true, genRealigns: realigns({ count: 4, lastErrMs: 45, steps: 30, stepRate: 1.02 }) }));
    expect(tcLines().slice(before).map((l) => l.msg)).toEqual([
      'R5',
      'timecode out re-aligned to the music 4 times · MTC · the last was 45 ms ahead',
      'timecode out stepped to catch up with the music 30 times · MTC · it runs at ×1.00, the music played at ×1.02 the last time — the window is hidden: the LOG names these steps once, not each one or when they stop',
    ]);
    // shown again: nothing named twice, and the steps are over
    run([61_000], (t) => inp(t, { ...MTC, genRealigns: realigns({ count: 4, lastErrMs: 45, steps: 30, stepRate: 1.02 }) }));
    expect(tcLines().slice(before).filter((l) => /re-aligned to the music|stepped to catch up/.test(l.msg))).toHaveLength(2);
    expect(tcLines().at(-1)?.msg).toBe('timecode out runs with the music again · ×1.00');
  });
  it('#22 S3 steps made after a hidden window\'s last pass, the DJ back at 0 % when it shows: named by count — never lost', () => {
    run([0], (t) => inp(t, MTC));
    // a hidden pass at 1 s saw no step; 25 steps at ×1.02 follow, all before the next hidden pass
    run([1000], (t) => inp(t, { ...MTC, hidden: true }));
    const before = tcLines().length;
    run([55_000], (t) => inp(t, { ...MTC, genRealigns: realigns({ steps: 25, stepRate: 1.02 }) }));
    expect(tcLines().slice(before).map((l) => l.msg)).toEqual(['timecode out stepped to catch up with the music 25 times · MTC · it runs at ×1.00, the music played at ×1.02 the last time']);
    // not again
    run([55_250], (t) => inp(t, { ...MTC, genRealigns: realigns({ steps: 25, stepRate: 1.02 }) }));
    expect(tcLines().slice(before).filter((l) => /stepped to catch up/.test(l.msg))).toHaveLength(1);
  });
  it('#22 S3 a hidden pass a second while stepping, the last step after the last pass: one line for them all, and it ends when the window shows', () => {
    run([0], (t) => inp(t, MTC));
    const before = tcLines().length;
    for (let k = 1; k <= 9; k++) run([k * 1000], (t) => inp(t, { ...MTC, hidden: true, rate: 1.02, rateCause: 'deck', genRealigns: realigns({ steps: k, stepRate: 1.02 }) }));
    // the tenth step, then the window shows with the DJ back at 0 %
    run([9500], (t) => inp(t, { ...MTC, genRealigns: realigns({ steps: 10, stepRate: 1.02 }) }));
    expect(tcLines().slice(before).map((l) => l.msg)).toEqual([
      'timecode out stepped to catch up with the music · MTC · it runs at ×1.00, the music played at ×1.02 — the window is hidden: the LOG names these steps once, not each one or when they stop',
      'timecode out runs with the music again · ×1.00',
    ]);
  });
  it('#22 S12 an hour minimised with the DJ at +0.15 %: one LOG line for its 128 steps, not one a step', () => {
    run([0], (t) => inp(t, MTC));
    const before = tcLines().length;
    const start = Date.now();
    // a step every 28 s (tcStepEverySec(1.0015)), a hidden pass every second; the LOG's clock moves with them
    for (let s = 1; s <= 3600; s++) {
      vi.setSystemTime(start + s * 1000);
      run([s * 1000], (t) => inp(t, { ...MTC, hidden: true, rate: 1.0015, rateCause: 'deck', genRealigns: realigns({ steps: Math.floor(s / 28), stepRate: 1.0015 }) }));
    }
    const lines = tcLines().slice(before).map((l) => l.msg);
    expect(lines).toEqual(['timecode out stepped to catch up with the music · MTC · it runs at ×1.00, the music played at ×1.002 — the window is hidden: the LOG names these steps once, not each one or when they stop']);
    // shown while the DJ still rides +0.15 %: the line stands — no second one
    run([3_600_250], (t) => inp(t, { ...MTC, rate: 1.0015, rateCause: 'deck', genRealigns: realigns({ steps: 129, stepRate: 1.0015 }) }));
    expect(tcLines().slice(before).filter((l) => /stepped to catch up|steps every/.test(l.msg))).toHaveLength(1);
  });
  it('#22 R14 re-aligns made while every timecode output was off are never named later against the output switched on since', () => {
    const off = (t: number, over: Partial<TcHealthInput> = {}) => inp(t, { genRealigns: realigns({ count: 5, lastErrMs: 60, steps: 300, stepRate: 0.9 }), ...over });
    run([0], (t) => inp(t));
    const before = tcLines().length;
    log('info', 'timecode', 'R14');   // (a line of its own: the next is never folded into an earlier test's ×N)
    // ten minutes of rehearsal with every output off: the drift check kept re-aligning the Generator
    run([250, 600_000], (t) => off(t));
    // MTC on, TEMPO back at ×1.00 — visible, and again after a hidden pass
    run([600_250, 600_500], (t) => off(t, MTC));
    run([600_750], (t) => off(t, { ...MTC, hidden: true }));
    expect(tcLines().slice(before).filter((l) => /re-aligned to the music|stepped to catch up/.test(l.msg))).toEqual([]);
  });
});

describe('every hover text', () => {
  it('says the dots see StruKture\'s side only (or what reads it back), and never advises PITCH off', () => {
    const shows: ((t: number) => TcHealthInput)[] = [
      (t) => inp(t, { outs: { ltc: true, mtc: true, artnet: true } }),
      (t) => inp(t, { outs: { ltc: true, mtc: true, artnet: true }, rate: 1.02, rateCause: 'deck' }),
      (t) => inp(t, { ...MAC(t, { clock: 'fallback' }), outs: { ltc: true, mtc: true, artnet: true }, playing: false }),
      (t) => inp(t, { outs: { ltc: true, mtc: true, artnet: true }, gen: -1, hold: false, playing: false }),
      (t) => inp(t, { ...MTC, genSample: sample(t, { inputs: [{ src: 'MTC', locked: true, currentSec: 10 }] }) }),
    ];
    for (const mk of shows) {
      resetTcHealthForTest();
      const o = once(mk);
      for (const id of ['ltc', 'mtc', 'artnet'] as const) {
        for (const d of [o[id].sync, o[id].speed]) {
          expect([id, d.label, /StruKture's side only|Measured at the input/.test(d.help)]).toEqual([id, d.label, true]);
          expect(d.help).not.toMatch(/switch PITCH off|PITCH off\b(?! —)/i);
        }
      }
    }
  });
});
