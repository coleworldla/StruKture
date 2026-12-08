import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bridgeRtt, machineWindow, markBusy, noteBridgeRtt, noteBusy, noteCapture, noteEssentia, noteExcluded, noteFrame, noteInput, noteLtcOut, noteOscInDropped,
  noteRateSkip, noteVisibility, recentPause, resetMachineHealthForTest, TC_SLOW_RTT_MS,
} from './machineHealth';
import { TC_MAX_RTT_MS } from './timecode';
import { log, logEntries } from '@/log/log';

/** Machine health [0.40.0], CORE's part: the host round-trip ring and the intervals that mask it. */
beforeEach(() => resetMachineHealthForTest());

/** `n` round trips of `ms` each, one every 100 ms from `from` */
function trips(call: 'timecodeSnapshot' | 'djLinkSnapshot', n: number, ms: number, from: number): number {
  let t = from;
  for (let k = 0; k < n; k++) { noteBridgeRtt(call, t, t + ms); t += 100; }
  return t;
}

describe('the round-trip ring', () => {
  it('median, p95, max and the share of slow answers', () => {
    // 20 answers: 1 … 20 ms, then one of 90 ms
    for (let k = 1; k <= 20; k++) noteBridgeRtt('timecodeSnapshot', 1000 + k * 100, 1000 + k * 100 + k);
    noteBridgeRtt('timecodeSnapshot', 3200, 3290);
    const s = bridgeRtt(4000);
    expect(s.samples).toBe(21);
    expect(s.medianMs).toBe(11);
    // sorted[ceil(0.95 · 21) − 1] = sorted[19] = 20
    expect(s.p95Ms).toBe(20);
    expect(s.maxMs).toBe(90);
    expect(s.lastMs).toBe(90);
    expect(s.slowShare).toBeCloseTo(1 / 21, 9);
    // an even count: the middle two
    resetMachineHealthForTest();
    for (const ms of [4, 8, 2, 6]) noteBridgeRtt('timecodeSnapshot', 100, 100 + ms);
    expect(bridgeRtt(1000)).toMatchObject({ samples: 4, medianMs: 5, p95Ms: 8, maxMs: 8 });
  });

  it('nothing in the window reads zeros', () => {
    expect(bridgeRtt(1000)).toEqual({ samples: 0, lastMs: 0, medianMs: 0, p95Ms: 0, maxMs: 0, slowShare: 0 });
  });

  it('a slow answer is one over the timecode limit, the same 60 ms timecode.ts keeps', () => {
    expect(TC_SLOW_RTT_MS).toBe(TC_MAX_RTT_MS);
    noteBridgeRtt('timecodeSnapshot', 0, TC_SLOW_RTT_MS);
    noteBridgeRtt('timecodeSnapshot', 100, 100 + TC_SLOW_RTT_MS + 1);
    expect(bridgeRtt(1000).slowShare).toBe(0.5);
  });

  it('a sample overlapping an excluded interval is left out — one recorded after the fact too', () => {
    trips('timecodeSnapshot', 10, 5, 0);
    noteBridgeRtt('timecodeSnapshot', 1500, 2400);   // 900 ms: SHOW CHECK's own file pass held the host up
    expect(bridgeRtt(3000).maxMs).toBe(900);
    noteExcluded(1600, 1900, 'SHOW CHECK file pass');
    const s = bridgeRtt(3000);
    expect(s).toMatchObject({ samples: 10, maxMs: 5, medianMs: 5 });
    // touching its edge is an overlap; one wholly before or after is not
    noteBridgeRtt('timecodeSnapshot', 1900, 1950);
    noteBridgeRtt('timecodeSnapshot', 2000, 2050);
    expect(bridgeRtt(3000)).toMatchObject({ samples: 11, maxMs: 50 });
  });

  it('samples older than the window drop out, and ones after now are not counted', () => {
    trips('timecodeSnapshot', 5, 10, 0);          // t1 at 10 … 410
    trips('timecodeSnapshot', 5, 20, 20_000);     // t1 at 20 020 … 20 420
    expect(bridgeRtt(25_000).samples).toBe(5);
    expect(bridgeRtt(25_000).medianMs).toBe(20);
    expect(bridgeRtt(25_000, 30_000).samples).toBe(10);
    expect(bridgeRtt(20_200, 30_000).samples).toBe(7);
  });

  it('the call filter', () => {
    trips('timecodeSnapshot', 4, 10, 0);
    trips('djLinkSnapshot', 6, 30, 0);
    expect(bridgeRtt(5000).samples).toBe(10);
    expect(bridgeRtt(5000, 10000, 'timecodeSnapshot')).toMatchObject({ samples: 4, maxMs: 10 });
    expect(bridgeRtt(5000, 10000, 'djLinkSnapshot')).toMatchObject({ samples: 6, maxMs: 30 });
  });

  it('the ring keeps the newest 2048', () => {
    trips('timecodeSnapshot', 100, 50, 0);
    trips('timecodeSnapshot', 2048, 1, 10_000);
    expect(bridgeRtt(1e9, 1e9)).toMatchObject({ samples: 2048, maxMs: 1 });
  });

  it('a stamp that cannot be one is not kept', () => {
    noteBridgeRtt('timecodeSnapshot', 100, 50);
    noteBridgeRtt('timecodeSnapshot', NaN, 50);
    expect(bridgeRtt(1000).samples).toBe(0);
  });

  it('recentPause reads no pause until machine health records them', () => {
    expect(recentPause(1000)).toBe(0);
  });
});

// ---------- machine health [0.40.0], the rest ----------

/** frames every `step` ms from `from` to `to` (the last one at `to`) */
function frames(from: number, to: number, streaming = true, playing = true, step = 16): void {
  for (let t = from; t < to; t += step) noteFrame(t, streaming, playing);
  noteFrame(to, streaming, playing);
}
const machineLines = () => logEntries().filter((e) => e.src === 'machine');

describe('the page\'s pauses', () => {
  it('a 400 ms gap while the show streams is a pause; while editing (nothing streams) it is not', () => {
    frames(1000, 2000);
    noteFrame(2400, true, true);
    frames(2400, 3000);
    let w = machineWindow(3000);
    expect(w.pauses).toEqual([{ at: 2400, ms: 400, playing: true, cause: '', label: '' }]);
    expect(w.longestMs).toBe(400);
    resetMachineHealthForTest();
    frames(1000, 2000, false, false);
    noteFrame(2400, false, false);
    w = machineWindow(3000);
    expect(w.pauses).toEqual([]);
    expect(w.streamedMs).toBe(0);
    // a gap that starts or ends while nothing streams is not the show's either
    resetMachineHealthForTest();
    frames(1000, 2000, true, true);
    noteFrame(2400, false, false);
    expect(machineWindow(3000).pauses).toEqual([]);
  });

  it('a pause while the transport is stopped (DECK SYNC or the capture streams) says so', () => {
    frames(1000, 2000, true, false);
    noteFrame(2600, true, false);
    expect(machineWindow(3000).pauses).toEqual([{ at: 2600, ms: 600, playing: false, cause: '', label: '' }]);
  });

  it('streamedMs adds the streamed frames up; windowMs is the minute since the window became visible, at most', () => {
    frames(1000, 6000);
    let w = machineWindow(6000);
    expect(w.streamedMs).toBeGreaterThanOrEqual(4900);
    expect(w.streamedMs).toBeLessThanOrEqual(5000);
    expect(w.windowMs).toBe(6000);
    expect(machineWindow(90_000).windowMs).toBe(60_000);
    // minimised at 6000, visible again at 8000: the window starts there
    noteVisibility(true, 6000);
    noteVisibility(false, 8000);
    w = machineWindow(10_000);
    expect(w.windowMs).toBe(2000);
    expect(w.streamedMs).toBe(0);
  });

  it('a gap across a visibility change and frames while minimised count for nothing', () => {
    const before = machineLines().length;
    frames(1000, 2000);
    noteVisibility(true, 2000);
    noteFrame(2500, true, true);          // minimised: not measured
    noteFrame(3500, true, true);
    expect(machineWindow(3500).windowMs).toBe(0);
    noteVisibility(false, 4000);
    noteFrame(5500, true, true);          // the first frame after it has no gap
    frames(5500, 6000);
    const w = machineWindow(6000);
    expect(w.pauses).toEqual([]);
    expect(w.streamedMs).toBeLessThanOrEqual(500);
    expect(machineLines()).toHaveLength(before);
  });

  it('a freeze of 30 s or more while the window is visible is a pause like any other: its LOG line, the RATE sends it skipped, and the answer it held up is still not the engine\'s [0.40.0]', () => {
    log('info', 'test', 'a line between: no fold into the last pause line');
    frames(1000, 2000, true, true, 50);
    for (let k = 0; k < 20; k++) noteBridgeRtt('timecodeSnapshot', 1000 + k * 50, 1002 + k * 50);
    noteBridgeRtt('timecodeSnapshot', 1990, 37_010);    // asked just before, answered as the page came back
    noteFrame(37_000, true, true);                      // 35 s without a frame: frozen, or the computer asleep — the show sent nothing either way
    noteRateSkip('Notch', 30, 35_000, 37_000);
    frames(37_000, 38_000, true, true, 50);
    for (let k = 0; k < 20; k++) noteBridgeRtt('timecodeSnapshot', 37_020 + k * 40, 37_022 + k * 40);
    const w = machineWindow(38_000);
    expect(w.pauses).toEqual([{ at: 37_000, ms: 35_000, playing: true, cause: '', label: '' }]);
    expect(w.longestMs).toBe(35_000);
    expect(w.rateSkips).toEqual([{ dest: 'Notch', hz: 30, skipped: 1050, longestMs: 35_000 }]);
    expect(w.host).toMatchObject({ samples: 40, maxMs: 2 });
    expect(machineLines().at(-1)).toMatchObject({ level: 'warn', msg: 'StruKture paused for 35.0 s while the show was running — OSC, MIDI and DMX routes without their own RATE sent nothing meanwhile' });
    // the TIMECODE OUT dots read it as well
    expect(recentPause(37_500)).toBe(35_000);
    log('info', 'test', 'a line between: the next test\'s pause line does not fold into this one');
  });

  it('readings older than 60 s leave the window', () => {
    frames(1000, 2000);
    noteFrame(2500, true, true);
    expect(machineWindow(3000).pauses).toHaveLength(1);
    expect(machineWindow(62_000).pauses).toHaveLength(1);
    expect(machineWindow(62_600).pauses).toEqual([]);
    // streamed time is kept per second: the second the window starts in counts whole
    expect(machineWindow(62_600).streamedMs).toBeGreaterThan(0);
    expect(machineWindow(63_000).streamedMs).toBe(0);
  });

  it('a 1.2 s pause while streaming writes one LOG line under machine; a second within 10 s folds into it', () => {
    const before = machineLines().length;
    frames(1000, 2000);
    noteFrame(3200, true, true);
    expect(machineLines()).toHaveLength(before + 1);
    expect(machineLines().at(-1)).toMatchObject({ level: 'warn', msg: 'StruKture paused for 1.2 s while the show was running — OSC, MIDI and DMX routes without their own RATE sent nothing meanwhile' });
    frames(3200, 4000);
    noteFrame(5200, true, true);
    expect(machineLines()).toHaveLength(before + 1);
    expect(machineLines().at(-1)!.msg).toMatch(/ ×2$/);
    // under a second, or not streaming: no line
    frames(5200, 6000);
    noteFrame(6900, true, true);
    frames(6900, 7000, false, false);
    noteFrame(9000, false, false);
    expect(machineLines()).toHaveLength(before + 1);
  });

  it('what a pause overlapped: the user\'s edit, a song loading, a SHOW CHECK run recorded after it', () => {
    frames(1000, 2000);
    noteInput(1900);
    noteFrame(2400, true, true);
    expect(machineWindow(2400).pauses[0]).toMatchObject({ cause: 'edit', label: 'your edit' });
    // an input long before is not the pause's
    resetMachineHealthForTest();
    frames(1000, 2000);
    noteInput(1500);
    noteFrame(2400, true, true);
    expect(machineWindow(2400).pauses[0].cause).toBe('');
    // inside markBusy: a song loading, named
    resetMachineHealthForTest();
    const now = vi.spyOn(performance, 'now');
    try {
      now.mockReturnValue(1500);
      const done = markBusy('load', 'loading "A"');
      frames(1000, 2000);
      noteFrame(2400, true, true);
      now.mockReturnValue(2500);
      done();
      noteInput(2300);
      const w = machineWindow(2500);
      expect(w.pauses[0]).toMatchObject({ cause: 'load', label: 'loading "A"' });
    } finally { now.mockRestore(); }
    // a SHOW CHECK run, recorded once it is over
    resetMachineHealthForTest();
    frames(1000, 2000);
    noteFrame(2400, true, true);
    expect(machineWindow(2400).pauses[0].cause).toBe('');
    noteBusy('check', 'SHOW CHECK run', 2100, 2450);
    expect(machineWindow(2500).pauses[0]).toMatchObject({ cause: 'check', label: 'SHOW CHECK run' });
    // a load and a check both: the load
    noteBusy('load', 'loading "B"', 2000, 2300);
    expect(machineWindow(2500).pauses[0]).toMatchObject({ cause: 'load', label: 'loading "B"' });
  });

  it('a pause keeps the tag it got when it happened: 64 more clicks and keys, or 40 more SHOW CHECK runs, later it still reads so [0.40.0]', () => {
    log('info', 'test', 'a line between: no fold into the last pause line');
    frames(1000, 2000);
    noteInput(1990);
    noteFrame(3200, true, true);                       // 1.2 s: the click's edit — and the LOG line says so
    expect(machineLines().at(-1)!.msg).toMatch(/\(your edit\)$/);
    frames(3200, 10_000);
    noteInput(9995);
    noteFrame(11_300, true, true);                     // 1.3 s: the next one's
    let t = 11_300;
    for (let k = 0; k < 64; k++) { noteInput(t + 5); t += 300; frames(t - 300, t); }   // the operator keeps editing
    expect(machineWindow(t).pauses.map((p) => [p.ms, p.cause, p.label])).toEqual([[1300, 'edit', 'your edit'], [1200, 'edit', 'your edit']]);
    // a SHOW CHECK run recorded after the fact tags what it overlapped, and many runs after it do not take that away
    noteFrame(t + 400, true, true);
    noteBusy('check', 'SHOW CHECK run', t + 100, t + 450);
    for (let k = 0; k < 40; k++) noteBusy('check', 'SHOW CHECK run', t + 1000 + k * 100, t + 1050 + k * 100);
    expect(machineWindow(t + 5000).pauses[0]).toMatchObject({ ms: 400, cause: 'check', label: 'SHOW CHECK run' });
  });

  it('a song still loading tags the pauses in it however many SHOW CHECK runs came since it began [0.40.0]', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(1500);
    try {
      const done = markBusy('load', 'loading "Long"');
      for (let k = 0; k < 40; k++) noteBusy('check', 'SHOW CHECK run', 100 + k * 30, 110 + k * 30);
      frames(1000, 2000, true, true, 50);
      noteBridgeRtt('timecodeSnapshot', 1800, 1890);    // the load held the host up as well: masked while it goes on
      noteBridgeRtt('timecodeSnapshot', 1300, 1310);    // before it began
      expect(bridgeRtt(2000)).toMatchObject({ samples: 1, maxMs: 10 });
      noteFrame(2600, true, true);
      now.mockReturnValue(2700);
      done();
    } finally { now.mockRestore(); }
    expect(machineWindow(3000).pauses[0]).toMatchObject({ cause: 'load', label: 'loading "Long"' });
  });

  it('two song loads still going on: a pause is put down to the newer one [0.40.0]', () => {
    log('info', 'test', 'a line between: no fold into the last pause line');
    const now = vi.spyOn(performance, 'now');
    try {
      now.mockReturnValue(1000);
      const a = markBusy('load', 'loading "A"');       // still waiting on its audio
      now.mockReturnValue(2000);
      const b = markBusy('load', 'loading "B"');       // the operator picked B meanwhile
      frames(1000, 2500);
      noteFrame(3600, true, true);                     // B's own activation pauses the page
      expect(machineWindow(3600).pauses.map((p) => [p.ms, p.cause, p.label])).toEqual([[1100, 'load', 'loading "B"']]);
      expect(machineLines().at(-1)!.msg).toMatch(/\(loading "B"\)$/);
      // a load that is over but began after one still going on is the newer one too
      now.mockReturnValue(3700);
      b();
      frames(3600, 4000);
      now.mockReturnValue(4000);
      const c = markBusy('load', 'loading "C"');
      now.mockReturnValue(4100);
      c();
      noteFrame(4900, true, true);
      expect(machineWindow(4900).pauses[0]).toMatchObject({ ms: 900, cause: 'load', label: 'loading "C"' });
      a();
    } finally { now.mockRestore(); }
  });

  it('a click or a key handled after the page already paused waited for the pause to end: it is not the pause\'s cause [0.40.0]', () => {
    log('info', 'test', 'a line between: no fold into the last pause line');
    frames(1000, 1992);
    noteInput(3495);                                   // made while frozen, handled as the freeze ended
    noteFrame(3500, true, true);
    expect(machineWindow(3500).pauses[0]).toMatchObject({ ms: 1508, cause: '', label: '' });
    expect(machineLines().at(-1)!.msg).not.toMatch(/your edit/);
    // one handled before the page had gone a pause's length without a frame can be what started it
    resetMachineHealthForTest();
    frames(1000, 2000);
    noteInput(2040);
    noteFrame(3500, true, true);
    expect(machineWindow(3500).pauses[0]).toMatchObject({ cause: 'edit', label: 'your edit' });
    resetMachineHealthForTest();
    frames(1000, 2000);
    noteInput(2260);
    noteFrame(3500, true, true);
    expect(machineWindow(3500).pauses[0].cause).toBe('');
  });

  it('back-to-back freezes: a click held through one is the cause of neither it nor the next [0.40.0]', () => {
    frames(1000, 1992);
    noteInput(3495);                                   // held through the first freeze, handled just before the next frame
    noteFrame(3500, true, true);
    noteInput(4995);                                   // and one held through the second
    noteFrame(5000, true, true);
    expect(machineWindow(5000).pauses.map((p) => [p.at, p.ms, p.cause])).toEqual([[5000, 1500, ''], [3500, 1508, '']]);
    // made during the first freeze but handled only after the frame that ended it, the stall going on 200 ms later: the same
    resetMachineHealthForTest();
    frames(1000, 1992);
    noteFrame(3500, true, true);
    noteInput(3502, 3300);
    frames(3500, 3700);
    noteFrame(5200, true, true);
    expect(machineWindow(5200).pauses.map((p) => [p.ms, p.cause])).toEqual([[1500, ''], [1508, '']]);
    // made after that frame, it can be the next one's cause
    resetMachineHealthForTest();
    frames(1000, 1992);
    noteFrame(3500, true, true);
    frames(3500, 3600);
    noteInput(3602, 3590);
    frames(3600, 3700);
    noteFrame(5200, true, true);
    expect(machineWindow(5200).pauses.map((p) => p.cause)).toEqual(['edit', '']);
    // a time stamp on another clock (after now): judged as it is handled
    resetMachineHealthForTest();
    frames(1000, 2000);
    noteInput(2040, 1e12);
    noteFrame(3500, true, true);
    expect(machineWindow(3500).pauses[0].cause).toBe('edit');
  });

  it('on a page drawing a frame every 120 ms, the click that freezes it is still its edit [0.40.0]', () => {
    frames(1000, 2000, true, true, 120);              // the last frame at 2000
    noteInput(2118, 2060);                             // made while that frame drew, handled once it was over
    noteFrame(3418, true, true);                       // its edit froze the page for 1.3 s
    noteInput(3536, 3480);
    noteFrame(4954, true, true);
    expect(machineWindow(4954).pauses.map((p) => [p.ms, p.cause, p.playing])).toEqual([[1536, 'edit', true], [1418, 'edit', true]]);
  });

  it('a press, a release, a key and its repeats, a wheel step and a drag\'s moves are the user\'s input; a hover is not [0.40.0]', () => {
    resetMachineHealthForTest(0, true);
    let clock = 0, end = 1000;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock);
    try {
      // frames up to `ms`, the input 20 ms before the last of them, then a 600 ms pause
      const at = (ms: number, ev: Event) => { frames(end, ms); clock = ms - 20; document.dispatchEvent(ev); end = ms + 600; noteFrame(end, true, true); };
      at(2000, new MouseEvent('pointerup'));
      at(5000, new Event('wheel'));
      at(8000, new MouseEvent('pointermove', { buttons: 1 }));
      at(11_000, new MouseEvent('pointermove', { buttons: 0 }));
      at(14_000, new KeyboardEvent('keydown', { key: 'a' }));
      at(17_000, new MouseEvent('pointerdown'));
      at(20_000, new KeyboardEvent('keydown', { key: 'ArrowRight', repeat: true }));
    } finally { now.mockRestore(); }
    expect(machineWindow(21_000).pauses.map((p) => p.cause).reverse()).toEqual(['edit', 'edit', 'edit', '', 'edit', 'edit', 'edit']);
  });

  it('a ctrl-wheel zoom, a drag stroke or a held arrow that redraws a heavy lane: its 1.8 s pauses are your edit, never NOT READY [0.40.0]', () => {
    resetMachineHealthForTest(0, true);
    let clock = 0, end = 1000;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock);
    try {
      // quick frames up to `ms`, the input handled 11 ms after the last of them, then the heavy frame it asked for
      const edit = (ms: number, ev: () => Event) => {
        frames(end, ms); clock = ms + 11; document.dispatchEvent(ev()); end = ms + 1800; clock = end; noteFrame(end, true, true);
      };
      edit(2000, () => new WheelEvent('wheel', { ctrlKey: true, deltaY: -100 }));
      edit(6000, () => new WheelEvent('wheel', { ctrlKey: true, deltaY: -100 }));
      edit(10_000, () => new MouseEvent('pointermove', { buttons: 1 }));
      edit(14_000, () => new KeyboardEvent('keydown', { key: 'ArrowRight', repeat: true }));
    } finally { now.mockRestore(); }
    const w = machineWindow(16_000);
    expect(w.pauses.map((p) => [p.ms, p.cause, p.label])).toEqual(Array.from({ length: 4 }, () => [1800, 'edit', 'your edit']));
    expect(machineLines().at(-1)!.msg).toMatch(/^StruKture paused for 1\.8 s while the show was running .* \(your edit\)/);
  });

  it('a zoom, drag or held arrow that goes on through its own back-to-back redraws: every pause of it is your edit; a freeze nobody caused, clicked through, is not [0.40.0]', () => {
    resetMachineHealthForTest(0, true);
    let clock = 0, end = 1000;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const press = (made: number, ev: Event) => { Object.defineProperty(ev, 'timeStamp', { value: made }); document.dispatchEvent(ev); };
    try {
      frames(end, 2000);
      // the first step, 11 ms after a quick frame, then 1.8 s redraws back to back with one 16 ms frame between; every
      // further step is made during a redraw and handled after it
      clock = 2011; press(2011, new WheelEvent('wheel', { ctrlKey: true, deltaY: -100 }));
      end = 3800; clock = end; noteFrame(end, true, true);
      for (let k = 0; k < 3; k++) {
        clock = end + 2; press(end - 900, new WheelEvent('wheel', { ctrlKey: true, deltaY: -100 }));
        clock = end + 16; noteFrame(end + 16, true, true);
        end += 16 + 1800; clock = end; noteFrame(end, true, true);
      }
      // later, quick frames, then a freeze with no input before it; the operator clicks through it
      frames(end, end + 2000);
      const s = end + 2000;
      clock = s + 1800; press(s + 600, new MouseEvent('pointerdown'));
      noteFrame(s + 1800, true, true);
      clock = s + 1816; noteFrame(s + 1816, true, true);
      clock = s + 3616; press(s + 2500, new MouseEvent('pointerdown'));
      noteFrame(s + 3616, true, true);
    } finally { now.mockRestore(); }
    expect(machineWindow(end + 6000).pauses.map((p) => p.cause).reverse()).toEqual(['edit', 'edit', 'edit', 'edit', '', '']);
  });

  it('a fader ride or a scroll during a stall of another cause: the stall is put down to the edit — the accepted cost, it stays a WARNING [0.40.0]', () => {
    resetMachineHealthForTest(0, true);
    let clock = 0;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock);
    try {
      // a move with the button held, or a wheel step, every 16 ms frame — and two stalls of their own
      const ride = (from: number, to: number, ev: () => Event) => { for (let t = from; t <= to; t += 16) { clock = t - 2; document.dispatchEvent(ev()); noteFrame(t, true, true); } };
      ride(1000, 3000, () => new MouseEvent('pointermove', { buttons: 1 }));
      clock = 4500; noteFrame(4500, true, true);           // 1.5 s stall
      ride(4516, 8004, () => new Event('wheel'));
      clock = 9404; noteFrame(9404, true, true);           // 1.4 s stall
    } finally { now.mockRestore(); }
    expect(machineWindow(9404).pauses.map((p) => [p.ms, p.cause])).toEqual([[1400, 'edit'], [1500, 'edit']]);
  });

  it('a 1 s pause while a song loads names it in the LOG line', () => {
    log('info', 'test', 'a line between: no fold into the last pause line');
    const now = vi.spyOn(performance, 'now').mockReturnValue(1500);
    try {
      const done = markBusy('load', 'loading "Opener"');
      frames(1000, 2000);
      noteFrame(3100, true, true);
      done();
    } finally { now.mockRestore(); }
    expect(machineLines().at(-1)!.msg).toBe('StruKture paused for 1.1 s while the show was running — OSC, MIDI and DMX routes without their own RATE sent nothing meanwhile (loading "Opener")');
  });

  it('recentPause: the longest frame gap of any state ending in the last 2 s', () => {
    frames(1000, 2000, false, false);
    noteFrame(2300, false, false);       // 300 ms, nothing streaming
    frames(2300, 3000, false, false);
    noteFrame(3150, false, false);       // 150 ms
    expect(recentPause(3200)).toBe(300);
    expect(recentPause(4400)).toBe(150);
    expect(recentPause(4400, 1000)).toBe(0);
    expect(recentPause(6000)).toBe(0);
  });
});

describe('the sends a destination with its own RATE skipped', () => {
  it('600 ms behind at 60 Hz: 36 sends; under 100 ms is not a pause', () => {
    noteRateSkip('Wall', 60, 600, 5000);
    noteRateSkip('Wall', 60, 50, 5100);
    noteRateSkip('Floor', 30, 200, 5200);
    expect(machineWindow(6000).rateSkips).toEqual([{ dest: 'Wall', hz: 60, skipped: 36, longestMs: 600 }, { dest: 'Floor', hz: 30, skipped: 6, longestMs: 200 }]);
    noteRateSkip('Wall', 60, 300, 5300);
    expect(machineWindow(6000).rateSkips[0]).toEqual({ dest: 'Wall', hz: 60, skipped: 54, longestMs: 600 });
  });

  it('not while minimised, nor one that began before the window came back', () => {
    noteVisibility(true, 1000);
    noteRateSkip('Wall', 60, 600, 1500);
    noteVisibility(false, 2000);
    noteRateSkip('Wall', 60, 600, 2400);      // from 1800: before it came back
    noteRateSkip('Wall', 60, 300, 2800);
    expect(machineWindow(3000).rateSkips).toEqual([{ dest: 'Wall', hz: 60, skipped: 18, longestMs: 300 }]);
  });

  it('however far behind: 35 s behind is 35 s of sends skipped, the page frozen or the computer asleep [0.40.0]', () => {
    noteRateSkip('Notch', 30, 35_000, 40_000);
    expect(machineWindow(42_000).rateSkips).toEqual([{ dest: 'Notch', hz: 30, skipped: 1050, longestMs: 35_000 }]);
  });
});

describe('the host\'s answers, masked by the page\'s own doing', () => {
  it('30 answers of 5 ms and one of 900 ms over a 300 ms frame gap: the slow one was the page\'s', () => {
    frames(1000, 2000, false, false);
    noteFrame(2300, false, false);
    frames(2300, 4000, false, false);
    for (let k = 0; k < 30; k++) noteBridgeRtt('timecodeSnapshot', 2500 + k * 40, 2505 + k * 40);
    noteBridgeRtt('timecodeSnapshot', 1800, 2700);
    const w = machineWindow(4000);
    expect(w.host).toEqual({ samples: 30, medianMs: 5, p95Ms: 5, maxMs: 5, tcSlowShare: 0 });
    // without the frame gap it would count
    resetMachineHealthForTest();
    for (let k = 0; k < 30; k++) noteBridgeRtt('timecodeSnapshot', 2500 + k * 40, 2505 + k * 40);
    noteBridgeRtt('timecodeSnapshot', 1800, 2700);
    expect(machineWindow(4000).host).toMatchObject({ samples: 31, medianMs: 5, maxMs: 900 });
  });

  it('a page drawing a frame every 190 ms for a minute holds every answer up: all of them are the page\'s, none the engine\'s [0.40.0]', () => {
    // the poll asks every 50 ms; the host answers in 2 ms, but the page reads the answer only when its frame is over
    let f = 1000;
    noteFrame(f, true, true);
    for (let ask = 1000; ask < 61_000; ask += 50) {
      while (f < ask + 2) { f += 190; noteFrame(f, true, true); }
      noteBridgeRtt('timecodeSnapshot', ask, f);
    }
    const w = machineWindow(f);
    expect(w.pauses).toEqual([]);
    expect(w.host).toEqual({ samples: 0, medianMs: 0, p95Ms: 0, maxMs: 0, tcSlowShare: 0 });
    // the TIMECODE OUT dots still read the last 2 s of frame gaps
    expect(recentPause(f)).toBe(190);
    // …and the engine not measured is said: the minute went in slow frames
    expect(w.slowMs).toBe(w.streamedMs);
    expect(w.streamedMs).toBeGreaterThan(55_000);
  });

  it('slowMs: the streamed time in frames 100 to 250 ms apart — not quick frames, not pauses, not while nothing streams [0.40.0]', () => {
    frames(1000, 3000);                                // quick frames: none of it
    let w = machineWindow(3000);
    expect(w.slowMs).toBe(0);
    for (let t = 3125; t <= 13_000; t += 125) noteFrame(t, true, true);   // 8 frames a second for ~10 s
    noteFrame(13_400, true, true);                     // a 400 ms pause: a pause, not a slow frame
    w = machineWindow(13_400);
    expect(w.slowMs).toBe(13_000 - 3000);
    expect(w.pauses).toHaveLength(1);
    for (let t = 13_525; t <= 15_000; t += 125) noteFrame(t, false, false);   // nothing streams
    expect(machineWindow(15_000).slowMs).toBe(10_000);
    // older than the window: gone
    expect(machineWindow(80_000).slowMs).toBe(0);
  });

  it('a song loading and a SHOW CHECK run mask the answers inside them', () => {
    noteBridgeRtt('timecodeSnapshot', 1000, 1400);
    noteBridgeRtt('djLinkSnapshot', 2000, 2600);
    noteBridgeRtt('timecodeSnapshot', 3000, 3010);
    noteBusy('load', 'loading "A"', 900, 1100);
    noteBusy('check', 'SHOW CHECK run', 2500, 2550);
    expect(machineWindow(4000).host).toMatchObject({ samples: 1, maxMs: 10 });
  });

  it('tcSlowShare: the share of the timecode answers over 60 ms (the DJ network\'s are not timecode)', () => {
    for (let k = 0; k < 8; k++) noteBridgeRtt('timecodeSnapshot', 1000 + k * 100, 1000 + k * 100 + 10);
    noteBridgeRtt('timecodeSnapshot', 2000, 2080);
    noteBridgeRtt('timecodeSnapshot', 2200, 2290);
    noteBridgeRtt('djLinkSnapshot', 2400, 2600);
    const w = machineWindow(3000);
    expect(w.host.samples).toBe(11);
    expect(w.host.tcSlowShare).toBeCloseTo(0.2, 9);
  });

  it('not kept while minimised, nor one that began before the window came back', () => {
    noteVisibility(true, 1000);
    noteBridgeRtt('timecodeSnapshot', 1100, 1110);
    noteVisibility(false, 2000);
    noteBridgeRtt('timecodeSnapshot', 1900, 2100);
    noteBridgeRtt('timecodeSnapshot', 2200, 2210);
    expect(bridgeRtt(3000, 10_000)).toMatchObject({ samples: 1, maxMs: 10 });
  });
});

describe('the capture\'s counters', () => {
  const snap = (over: Record<string, unknown> = {}) => ({ active: true, deviceName: 'Interface', levelDb: -20, analysisStreamGeneration: 1, discontinuities: 0, queueOverflowDroppedFrames: 0, xruns: 0, callbackLoad: 0.4, ...over });

  it('increments after the stream\'s first 5 s count; the device and its callback load are kept', () => {
    noteCapture(snap(), 1000);
    noteCapture(snap({ discontinuities: 2, xruns: 1 }), 3000);        // settling: not counted
    noteCapture(snap({ discontinuities: 4, xruns: 3, queueOverflowDroppedFrames: 10 }), 7000);
    const c = machineWindow(8000).capture;
    expect(c).toMatchObject({ running: true, juce: true, device: 'Interface', load: 0.4, gaps: 2, overflows: 10, xruns: 2 });
    expect(c.sinceMs).toBe(7000);
  });

  it('a new stream generation, or a counter lower than before, starts again without counting', () => {
    noteCapture(snap(), 1000);
    noteCapture(snap({ discontinuities: 5 }), 7000);
    noteCapture(snap({ analysisStreamGeneration: 2, discontinuities: 9 }), 8000);
    noteCapture(snap({ analysisStreamGeneration: 2, discontinuities: 12 }), 10_000);   // its own first 5 s
    expect(machineWindow(11_000).capture.gaps).toBe(5);
    noteCapture(snap({ analysisStreamGeneration: 2, discontinuities: 14 }), 14_000);
    noteCapture(snap({ analysisStreamGeneration: 2, discontinuities: 1 }), 15_000);    // reset: rebased
    noteCapture(snap({ analysisStreamGeneration: 2, discontinuities: 2 }), 16_000);
    expect(machineWindow(17_000).capture.gaps).toBe(5 + 2 + 1);
  });

  it('a gap after a silent snapshot is the stream starting again; frames dropped and lost buffers always count', () => {
    noteCapture(snap({ levelDb: -90 }), 1000);
    noteCapture(snap({ levelDb: -90 }), 6000);
    noteCapture(snap({ discontinuities: 1, queueOverflowDroppedFrames: 4, xruns: 1 }), 7000);
    expect(machineWindow(8000).capture).toMatchObject({ gaps: 0, overflows: 4, xruns: 1 });
    noteCapture(snap({ discontinuities: 2, queueOverflowDroppedFrames: 4, xruns: 1 }), 8000);
    expect(machineWindow(9000).capture.gaps).toBe(1);
  });

  it('no callback load (missing, or −1 for the Windows system-audio tap): not measured', () => {
    noteCapture(snap({ callbackLoad: undefined }), 1000);
    expect(machineWindow(2000).capture).toMatchObject({ juce: false, load: -1 });
    noteCapture(snap({ callbackLoad: -1, xruns: -1 }), 2000);
    expect(machineWindow(3000).capture).toMatchObject({ juce: false, load: -1 });
    noteCapture(null, 3000);
    expect(machineWindow(4000).capture).toMatchObject({ running: false, device: '', sinceMs: 0 });
  });

  it('what grew while minimised does not count', () => {
    noteCapture(snap(), 1000);
    noteCapture(snap(), 7000);
    noteVisibility(true, 8000);
    noteVisibility(false, 20_000);
    noteCapture(snap({ discontinuities: 6 }), 21_000);     // grew while minimised: the base
    noteCapture(snap({ discontinuities: 7 }), 22_000);
    expect(machineWindow(23_000).capture.gaps).toBe(1);
  });
});

describe('LTC OUT, ESSENTIA LISTEN and incoming OSC', () => {
  it('LTC OUT\'s xruns while it runs: deltas count, a reset or a stop starts again, a missing field counts nothing', () => {
    noteLtcOut({ state: 'running', xruns: 2, callbackLoad: 0.3 }, 1000);
    noteLtcOut({ state: 'running', xruns: 5, callbackLoad: 0.35 }, 3000);
    expect(machineWindow(4000).ltcOut).toEqual({ load: 0.35, xruns: 3 });
    noteLtcOut({ state: 'running', xruns: 1 }, 5000);          // the device restarted: rebased
    noteLtcOut({ state: 'running', xruns: 2 }, 7000);
    expect(machineWindow(8000).ltcOut).toEqual({ load: -1, xruns: 4 });
    noteLtcOut({ state: 'off', xruns: 9 }, 9000);
    noteLtcOut({ state: 'running' }, 10_000);
    noteLtcOut({ state: 'running', xruns: 12 }, 11_000);
    noteLtcOut({ state: 'running', xruns: 12 }, 12_000);
    expect(machineWindow(13_000).ltcOut.xruns).toBe(4);
    noteLtcOut(null, 14_000);
    expect(machineWindow(15_000).ltcOut.load).toBe(-1);
  });

  it('ESSENTIA\'s dropped samples in seconds; a new generation starts again', () => {
    noteEssentia({ dropped: 0, generation: 1, sampleRate: 44100 }, 1000);
    noteEssentia({ dropped: 22050, generation: 1, sampleRate: 44100 }, 2000);
    expect(machineWindow(3000).essDroppedSec).toBeCloseTo(0.5, 9);
    noteEssentia({ dropped: 88200, generation: 2, sampleRate: 44100 }, 4000);
    noteEssentia({ dropped: 132300, generation: 2, sampleRate: 44100 }, 5000);
    expect(machineWindow(6000).essDroppedSec).toBeCloseTo(1.5, 9);
    // no sample rate known: no seconds
    resetMachineHealthForTest();
    noteEssentia({ dropped: 0, generation: 1 }, 1000);
    noteEssentia({ dropped: 500, generation: 1 }, 2000);
    expect(machineWindow(3000).essDroppedSec).toBe(0);
  });

  it('incoming OSC dropped: summed over the window', () => {
    noteOscInDropped(3, 1000);
    noteOscInDropped(0, 1500);
    noteOscInDropped(9, 2000);
    expect(machineWindow(3000).oscInDropped).toBe(12);
    expect(machineWindow(62_000).oscInDropped).toBe(9);
  });
});

describe('the window while minimised', () => {
  it('reads nothing: windowMs 0, no pauses, no answers', () => {
    frames(1000, 2000);
    noteFrame(2400, true, true);
    noteBridgeRtt('timecodeSnapshot', 2500, 2510);
    noteVisibility(true, 3000);
    expect(machineWindow(4000)).toMatchObject({ windowMs: 0, streamedMs: 0, pauses: [], host: { samples: 0 } });
  });
});
