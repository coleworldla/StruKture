import { describe, expect, it } from 'vitest';
import { FOLLOW_FREEZE_MS, FOLLOW_STOP_GRACE_MS, followTick, followable, newFollowMem, songAtShowTime, tcRanges, type FollowIo } from './tcFollow';

const songs = [
  { tcOffset: '01:00:00:00', dur: 200 },                 // 3600 – 3800
  { tcOffset: '01:04:00:00', dur: 100 },                 // 3840 – 3940
  { tcOffset: '02:00:00:00', dur: 100, missing: true },  // never picked
];

function io(over: Partial<FollowIo> = {}): FollowIo & { calls: string[] } {
  const calls: string[] = [];
  return {
    songs, activeSong: 0, ready: true, playing: false, pos: 0, fpsSel: '25', nowMs: 1000,
    activate: (i) => calls.push(`activate ${i}`), seek: (t) => calls.push(`seek ${t.toFixed(2)}`), play: () => calls.push('play'), pause: () => calls.push('pause'), log: (m) => calls.push(`log ${m}`),
    calls, ...over,
  };
}
const locked = (t: number) => ({ inputLocked: true, sourceState: 'online', timecode: '', currentSec: t, generatorRunning: false });
const mtc = { on: true, src: 'MTC (MIDI device)', rate: '25', follow: true };

describe('timecode follow', () => {
  it('maps a show time onto the song whose TC range covers it', () => {
    expect(songAtShowTime(songs, 3600, '25')).toEqual({ i: 0, local: 0, dur: 200 });
    expect(songAtShowTime(songs, 3700.5, '25')).toEqual({ i: 0, local: 100.5, dur: 200 });
    expect(songAtShowTime(songs, 3800, '25')).toBeNull();                    // gap between songs
    expect(songAtShowTime(songs, 3900, '25')!.i).toBe(1);
    expect(songAtShowTime(songs, 7250, '25')).toBeNull();                    // missing audio is skipped
    // a set list: a long file hands over at the next song's offset; an undecoded song reaches the next offset;
    // songs left at 00:00:00:00 only match while nothing else does
    const set = [
      { tcOffset: '00:00:00:00', dur: 100 },          // unset
      { tcOffset: '01:00:00:00', dur: 5000 },         // runs long: cut at 01:45
      { tcOffset: '01:45:00:00', dur: null },         // not decoded: until 02:00
      { tcOffset: '02:00:00:00', dur: 60 },
    ];
    const r = tcRanges(set, '30');
    expect(r[1]).toMatchObject({ start: 3600, end: 6300 });
    expect(r[2]).toMatchObject({ start: 6300, end: 7200, dur: null });
    expect(r[0].unset).toBe(true);
    expect(songAtShowTime(set, 6000, '30')!.i).toBe(1);
    expect(songAtShowTime(set, 6500, '30')).toEqual({ i: 2, local: 200, dur: null });
    expect(songAtShowTime(set, 50, '30')!.i).toBe(0);                      // the unset song, while nothing else matches
    expect(songAtShowTime(set, 7300, '30')).toBeNull();                     // after the last song
    expect(followable(mtc)).toBe(true);
    expect(followable({ ...mtc, src: 'Generator' })).toBe(false);
    expect(followable({ ...mtc, follow: false })).toBe(false);
  });

  it('activates the song, then seeks and plays; re-seeks only past the drift tolerance', () => {
    const m = newFollowMem();
    const a = io({ activeSong: 1 });
    followTick(1, mtc, locked(3610), a, m);
    expect(a.calls.filter((c) => c.startsWith('activate'))).toEqual(['activate 0']);
    expect(a.calls.some((c) => c.startsWith('seek'))).toBe(false);          // waits for the activation
    followTick(1, mtc, locked(3610.1), a, m);                                // still activating: no second activate
    expect(a.calls.filter((c) => c.startsWith('activate'))).toEqual(['activate 0']);
    const b = io({ activeSong: 0, playing: false, nowMs: 1200 });
    followTick(1, mtc, locked(3610.2), b, m);
    expect(b.calls.slice(0, 2)).toEqual(['seek 10.20', 'play']);
    const c = io({ activeSong: 0, playing: true, pos: 10.28, nowMs: 1300 });
    followTick(1, mtc, locked(3610.3), c, m);
    expect(c.calls.some((x) => x.startsWith('seek'))).toBe(false);          // within FOLLOW_DRIFT
    // a steady 50 ms lag: one poll is jitter, the second confirms it, but the last seek must settle first
    const d1 = io({ activeSong: 0, playing: true, pos: 10.35, nowMs: 1400 });
    followTick(1, mtc, locked(3610.4), d1, m);
    const d2 = io({ activeSong: 0, playing: true, pos: 10.45, nowMs: 1500 });
    followTick(1, mtc, locked(3610.5), d2, m);
    expect(d1.calls.concat(d2.calls).some((x) => x.startsWith('seek'))).toBe(false); // cooldown
    const d3 = io({ activeSong: 0, playing: true, pos: 10.75, nowMs: 2800 });
    followTick(1, mtc, locked(3610.8), d3, m);
    expect(d3.calls[0]).toBe('seek 10.83');                                  // local 10.80 + half the 50 ms error learned
    expect(m.lead).toBeCloseTo(0.025, 5);
    // now aligned: no further seeks
    const e = io({ activeSong: 0, playing: true, pos: 11.4, nowMs: 3400 });
    followTick(1, mtc, locked(3611.4), e, m);
    expect(e.calls.some((x) => x.startsWith('seek'))).toBe(false);
    // a positional jump (4 s) is corrected by a seek but does not pollute the lead
    const j1 = io({ activeSong: 0, playing: true, pos: 7.5, nowMs: 3450 });
    followTick(1, mtc, locked(3611.5), j1, m);
    const j2 = io({ activeSong: 0, playing: true, pos: 7.6, nowMs: 3550 });
    followTick(1, mtc, locked(3611.6), j2, m);
    expect(j2.calls[0]).toBe('seek 11.63');                                 // local 11.60 + lead 0.025, lead unchanged
    expect(m.lead).toBeCloseTo(0.025, 5);
    // the timecode stops and restarts: the re-engage uses the learned lead
    const stoppedAt = { inputLocked: false, sourceState: 'stopped', timecode: '', currentSec: 3611.5, generatorRunning: false };
    followTick(1, mtc, stoppedAt, io({ activeSong: 0, playing: true, pos: 11.5, nowMs: 3600 }), m);            // grace starts
    followTick(1, mtc, stoppedAt, io({ activeSong: 0, playing: true, pos: 11.8, nowMs: 3900 }), m);            // grace over: parked
    const f = io({ activeSong: 0, playing: false, nowMs: 4000 });
    followTick(1, mtc, locked(3620), f, m);
    expect(f.calls.slice(0, 2)).toEqual(['seek 20.03', 'play']);
  });

  it('parks the playhead on the frozen timecode when the source reports stopped', () => {
    const m = newFollowMem();
    const run = io({ playing: false, pos: 0, activeSong: 0 });
    followTick(0, mtc, locked(3650), run, m);                             // engaged: seek 50, play
    expect(run.calls).toEqual(['seek 50.00', 'play', expect.stringContaining('following')]);
    const stoppedSt = { inputLocked: false, sourceState: 'stopped', timecode: '01:00:52:00', currentSec: 3652, generatorRunning: false };
    // a stop shorter than the grace is ridden through: no pause, no seek
    const blip = io({ playing: true, pos: 52.0, activeSong: 0, nowMs: 5000 });
    followTick(0, mtc, stoppedSt, blip, m);
    followTick(0, mtc, stoppedSt, io({ playing: true, pos: 52.1, activeSong: 0, nowMs: 5100 }), m);
    followTick(0, mtc, locked(3652.2), io({ playing: true, pos: 52.2, activeSong: 0, nowMs: 5200 }), m);
    expect(blip.calls).toEqual([]);
    expect(m.engaged).toBe(true);
    // a real stop: parked once the grace has passed
    const stop = io({ playing: true, pos: 52.3, activeSong: 0, nowMs: 6000 });
    followTick(0, mtc, stoppedSt, stop, m);
    expect(stop.calls).toEqual([]);
    const stop2 = io({ playing: true, pos: 52.6, activeSong: 0, nowMs: 6000 + FOLLOW_STOP_GRACE_MS + 10 });
    followTick(0, mtc, stoppedSt, stop2, m);
    expect(stop2.calls).toEqual(['pause', 'seek 52.00', expect.stringContaining('stopped at 01:00:52:00')]); // parked exactly, no lead
    expect(m.engaged).toBe(false);
    // the offsets follow the engine's own rate, in real seconds: at 29.97 NDF, 01:00:00:00 arrives 3603.6 s in
    const ndf = { ...mtc, rate: '29.97 NDF' };
    const m2 = newFollowMem();
    const run2 = io({ playing: false, pos: 0, activeSong: 0 });
    followTick(0, ndf, locked(3603.6 + 10), run2, m2);
    expect(run2.calls[0]).toBe('seek 10.00');
  });

  it('does not mistake a song switch or a song ending for a pause by hand', () => {
    const m = newFollowMem();
    // playing song 0 near its end (dur 200 s); the timecode crosses into song 1 (offset 01:04:00:00 = 3840 s)
    followTick(0, mtc, locked(3650), io({ playing: false, activeSong: 0 }), m);
    expect(m.started).toBe(true);
    const sw = io({ playing: true, pos: 190, activeSong: 0, nowMs: 2000 });
    followTick(0, mtc, locked(3841), sw, m);                                 // → activate song 1
    expect(sw.calls).toContain('activate 1');
    expect(m.started).toBe(false);
    const loaded = io({ playing: false, pos: 0, activeSong: 1, nowMs: 2500 });
    followTick(0, mtc, locked(3841.5), loaded, m);                           // loaded and stopped: not a pause by hand
    expect(loaded.calls.slice(0, 2)).toEqual(['seek 1.50', 'play']);
    expect(m.held).toBe(false);
    // the file ends before the range does: the transport stops at the end on its own
    const m2 = newFollowMem();
    followTick(0, mtc, locked(3650), io({ playing: false, activeSong: 0 }), m2);
    const ended = io({ playing: false, pos: 200, activeSong: 0, nowMs: 3000 });
    followTick(0, mtc, locked(3799.9), ended, m2);
    expect(ended.calls).toEqual([]);
    expect(m2.held).toBe(false);
  });

  it('lets the operator pause: a pause by hand holds the chase until play or a fresh lock', () => {
    const m = newFollowMem();
    const start = io({ playing: false, activeSong: 0, nowMs: 1000 });
    followTick(0, mtc, locked(3650), start, m);
    expect(start.calls.slice(0, 2)).toEqual(['seek 50.00', 'play']);
    // the operator pauses at 52 s: FOLLOW must not restart playback
    const paused = io({ playing: false, pos: 52, activeSong: 0, nowMs: 3000 });
    followTick(0, mtc, locked(3652.1), paused, m);
    expect(paused.calls.filter((c) => /^(seek|play)/.test(c))).toEqual([]);
    expect(paused.calls.some((c) => c.includes('paused by hand'))).toBe(true);
    expect(m.held).toBe(true);
    const still = io({ playing: false, pos: 52, activeSong: 0, nowMs: 4000 });
    followTick(0, mtc, locked(3653.1), still, m);
    expect(still.calls).toEqual([]);                                        // stays held, silently
    // play pressed again (the transport is playing from 52 while the timecode is at 60): re-align
    const play1 = io({ playing: true, pos: 52.0, activeSong: 0, nowMs: 5000 });
    followTick(0, mtc, locked(3660), play1, m);
    expect(m.held).toBe(false);
    const play2 = io({ playing: true, pos: 52.1, activeSong: 0, nowMs: 5100 });
    followTick(0, mtc, locked(3660.1), play2, m);
    expect(play2.calls.some((c) => c.startsWith('seek'))).toBe(true);        // second drift poll re-seeks
    // a stop + restart of the timecode also clears a hold
    const m2 = newFollowMem();
    followTick(0, mtc, locked(3650), io({ playing: false, activeSong: 0 }), m2);
    followTick(0, mtc, locked(3651), io({ playing: false, pos: 51, activeSong: 0, nowMs: 2000 }), m2);
    expect(m2.held).toBe(true);
    followTick(0, mtc, { inputLocked: false, sourceState: 'stopped', timecode: '', currentSec: 3651, generatorRunning: false }, io({ playing: false, activeSong: 0, nowMs: 2500 }), m2);
    expect(m2.held).toBe(false);
    const back = io({ playing: false, activeSong: 0, nowMs: 3000 });
    followTick(0, mtc, locked(3655), back, m2);
    expect(back.calls.slice(0, 2)).toEqual(['seek 55.00', 'play']);
  });

  it('pauses when the incoming timecode freezes, leaves the song range, or the lock is lost', () => {
    const m = newFollowMem();
    const a = io({ playing: false, nowMs: 0 });
    followTick(0, mtc, locked(3650), a, m);
    expect(a.calls).toContain('play');
    const frozen = io({ playing: true, pos: 50.7, nowMs: FOLLOW_FREEZE_MS + 50 });
    followTick(0, mtc, locked(3650), frozen, m);                             // same currentSec for too long
    expect(frozen.calls).toContain('pause');
    const gap = io({ playing: true, pos: 199, nowMs: FOLLOW_FREEZE_MS + 100 });
    followTick(0, mtc, locked(3805), gap, m);
    expect(gap.calls).toContain('pause');
    expect(gap.calls.some((c) => c.includes('matches no song'))).toBe(true);
    const lost = io({ playing: true, nowMs: FOLLOW_FREEZE_MS + 200 });
    followTick(0, mtc, { ...locked(3806), inputLocked: false }, lost, m);
    expect(lost.calls).toContain('pause');
    expect(lost.calls.some((c) => c.includes('lock lost'))).toBe(true);
    const idle = io({ playing: false });
    followTick(0, { ...mtc, follow: false }, locked(3650), idle, m);        // released engines do nothing
    expect(idle.calls).toEqual([]);
  });
});

describe('a filler started by hand [0.58.0]', () => {
  // the set list with a filler at index 3 (no TC offset, no length: timecode never picks it)
  const set = [...songs, { tcOffset: '00:00:00:00', dur: null, filler: { bars: 4, bpm: 120 } }];
  /** a poll while the operator's filler runs: its row is the active one, the transport is stopped */
  const punted = (over: Partial<FollowIo> = {}) => io({ songs: set, activeSong: 3, playing: false, filler: { name: 'FILLER CHILL', byHand: true, start: 1 }, ...over });
  const noLog = (calls: string[]) => calls.filter((c) => !c.startsWith('log'));

  it('holds FOLLOW while the timecode stays in the song it was in, and lets go when it reaches another', () => {
    const m = newFollowMem();
    followTick(0, mtc, locked(3650), io({ songs: set, activeSong: 0, playing: false }), m);   // FOLLOW chases song 1
    expect(m.started).toBe(true);
    const a = punted({ nowMs: 2000 });
    followTick(0, mtc, locked(3651), a, m);
    expect(noLog(a.calls)).toEqual([]);
    expect(a.calls).toEqual(['log ENG 1 · FILLER "FILLER CHILL" was started by hand — FOLLOW waits for the timecode to reach another song']);
    const b = punted({ nowMs: 2100 });
    followTick(0, mtc, locked(3700), b, m);
    expect(b.calls).toEqual([]);
    // the clock reaches song 2: FOLLOW takes over
    const c = punted({ nowMs: 2200 });
    followTick(0, mtc, locked(3841), c, m);
    expect(noLog(c.calls)).toEqual(['activate 1']);
    expect(m.fillerHold).toBeNull();
    // armed once per start: while that activation lands, the same filler running holds nothing again
    const d = punted({ nowMs: 2300 });
    followTick(0, mtc, locked(3841.1), d, m);
    expect(d.calls).toEqual([]);
  });

  it('lasts through PANIC (the filler\'s row still active, no filler running); a song started by hand lets go', () => {
    const m = newFollowMem();
    followTick(0, mtc, locked(3650), punted(), m);
    const panicked = punted({ filler: null, nowMs: 1100 });
    followTick(0, mtc, locked(3650.1), panicked, m);
    followTick(0, mtc, { inputLocked: false, sourceState: 'stopped', timecode: '', currentSec: 3650.2, generatorRunning: false }, punted({ filler: null, nowMs: 1200 }), m);
    const again = punted({ filler: null, nowMs: 1300 });
    followTick(0, mtc, locked(3650.3), again, m);
    expect(panicked.calls.concat(again.calls)).toEqual([]);
    // the operator starts song 1 by hand (its row active, stopped): FOLLOW chases again
    const song = io({ songs: set, activeSong: 0, playing: false, nowMs: 1400 });
    followTick(0, mtc, locked(3650.4), song, m);
    expect(song.calls.slice(0, 2)).toEqual(['seek 50.40', 'play']);
  });

  it('a punt while the clock is in no song: any song it reaches lets go — a stopped clock counts where it stands', () => {
    const m = newFollowMem();
    followTick(0, mtc, locked(3805), punted(), m);                            // the gap between songs 1 and 2
    const gap = punted({ nowMs: 1100 });
    followTick(0, mtc, locked(3806), gap, m);
    expect(gap.calls).toEqual([]);
    const next = punted({ nowMs: 1200 });
    followTick(0, mtc, locked(3841), next, m);
    expect(noLog(next.calls)).toEqual(['activate 1']);
    // stopped inside song 1 at the punt: the clock running on in song 1 is still held
    const m2 = newFollowMem();
    followTick(0, mtc, { inputLocked: false, sourceState: 'stopped', timecode: '', currentSec: 3650, generatorRunning: false }, punted(), m2);
    const runs = punted({ nowMs: 1100 });
    followTick(0, mtc, locked(3650.5), runs, m2);
    expect(runs.calls).toEqual([]);
    expect(m2.fillerHold).toBe(0);
  });

  it('an MTC or Art-Net clock gone quiet at the punt (offline, never \'stopped\'): the hold is on the song it was last locked in', () => {
    for (const quiet of ['freewheel', 'offline']) {
      const m = newFollowMem();
      followTick(0, mtc, locked(3690), io({ songs: set, activeSong: 0, playing: false }), m);   // FOLLOW chases song 1
      followTick(0, mtc, { inputLocked: false, sourceState: quiet, timecode: '', currentSec: 0, generatorRunning: false }, punted({ nowMs: 2000 }), m);
      expect([quiet, m.fillerHold]).toEqual([quiet, 0]);
      // the playback resumes song 1: the filler stays
      const resumed = punted({ nowMs: 2100 });
      followTick(0, mtc, locked(3700.04), resumed, m);
      expect([quiet, resumed.calls]).toEqual([quiet, []]);
      // it reaches song 2: FOLLOW takes over
      const next = punted({ nowMs: 2200 });
      followTick(0, mtc, locked(3841), next, m);
      expect([quiet, noLog(next.calls)]).toEqual([quiet, ['activate 1']]);
    }
    // a slot never locked arms on no song, as before: any song the clock reaches lets go
    const m = newFollowMem();
    followTick(0, mtc, { inputLocked: false, sourceState: 'offline', timecode: '', currentSec: 0, generatorRunning: false }, punted(), m);
    expect(m.fillerHold).toBe(-1);
  });

  it('FOLLOW\'s own filler (byHand false) holds nothing; an engine that does not chase arms nothing and says nothing', () => {
    const m = newFollowMem();
    const own = punted({ filler: { name: 'FILLER CHILL', byHand: false } });
    followTick(0, mtc, locked(3650), own, m);
    expect(noLog(own.calls)).toEqual(['activate 0']);
    const m2 = newFollowMem();
    const off = punted();
    followTick(0, { ...mtc, follow: false }, locked(3650), off, m2);
    expect(off.calls).toEqual([]);
    expect(m2.fillerHold).toBeNull();
  });
});
