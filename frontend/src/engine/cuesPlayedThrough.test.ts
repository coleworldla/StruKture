/**
 * Every cue the playhead plays through is called, once [0.64.0] — by CUE CALLER (a 50 ms ticker) and by TRANSPORT OUT's
 * LightAct cues (the frame loop): the last ones before the song's end and before a loop's OUT, which end a run between
 * two ticks, and the ones under a follower's small correction, which starts a new run without jumping anything. A cue ON
 * a loop's OUT belongs to what comes after the loop; what a real seek jumps over is never called.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultSettings, useSettings } from '@/settings/settings';
import { lightactAddr, newTransportApp, SONG_TOKEN } from '@/settings/transportPresets';
import { useApp } from '@/store/app';
import { applyLoop, duration, now, onReachedEnd, pause, play, seekTo, setRateV, useTransport, withJumpCause } from './clock';
import { cueCallerTick, resetCueCallerForTest, setCueGoHook } from './cueCaller';
import { allSongData, E, setActiveSong, songDataFor, type Cue } from './state';
import { setTransportSender, startTransportOut, transportOutTick } from './transportOut';
import { gateAnalysis, perfClock } from '@/test/gateTestKit';

const SONG = 'song_glow', DUR = 30;
let perf: ReturnType<typeof perfClock>;
let stop: () => void;
/** the cues called (by their time), and LightAct's, in order */
let go: number[] = [], sent: number[] = [];
let ticks = 0;

function setup(times: number[]): void {
  E.cues = times.map((t, i): Cue => ({ id: `c${i}`, t, name: '', dept: 'lighting', notes: '' }));
  const la = { ...newTransportApp('LightAct', 'lightact', '127.0.0.1', '8010', true), id: 'la', perSong: true, addr: lightactAddr(SONG_TOKEN),
    songCues: { [SONG]: times.map((at, i) => ({ id: `t${i}`, at, cue: `${i + 1}.1`, name: '' })) } };
  useSettings.getState().update('transportApps', [la]);
  setTransportSender((ps) => { for (const p of ps) { const m = /\/cue\/(\d+)\.1$/.exec(p.address); if (m) sent.push(times[Number(m[1]) - 1]); } });
}
/** a frame as tick.ts runs it — TRANSPORT OUT gets the playhead from before the wrap — and CUE CALLER every third one */
async function frame(ms = 1000 / 60): Promise<void> {
  perf.step(ms);
  const t = now(), playing = useTransport.getState().playing;
  if (playing && t >= duration() - 0.001) onReachedEnd();
  applyLoop();
  transportOutTick(t, playing);
  await Promise.resolve();
  if (++ticks % 3 === 0) cueCallerTick();
}
const run = async (sec: number) => { for (let i = 0; i < sec * 60; i++) await frame(); };
const both = () => ({ go, sent });

beforeEach(() => {
  perf = perfClock(1000);
  resetCueCallerForTest();
  useSettings.getState().replace(defaultSettings());
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().addSong({ id: SONG, name: 'Glow', dur: DUR, bpm: 120, nEv: 0, source: '' });
  songDataFor(SONG).analysis = gateAnalysis(DUR);
  setActiveSong(SONG);
  if (useTransport.getState().playing) pause();
  useTransport.setState({ dur: DUR, loopOn: false, loopA: null, loopB: null });
  setRateV(100); seekTo(0);
  go = []; sent = []; ticks = 0;
  setCueGoHook((c) => go.push(c.t));
  stop = startTransportOut();
});
afterEach(() => {
  stop(); setTransportSender(null); setCueGoHook(null);
  if (useTransport.getState().playing) pause();
  useTransport.setState({ loopOn: false, loopA: null, loopB: null });
  E.cues = []; setActiveSong(null); useApp.setState({ songs: [], activeSong: 0 });
  resetCueCallerForTest(); perf.restore();
});

describe('the end of a run', () => {
  it('a cue in the song\'s last 50 ms, and one on its last second', async () => {
    setup([29.98, 30]);
    seekTo(29); await frame(); play(); await run(1.5);
    expect(both()).toEqual({ go: [29.98, 30], sent: [29.98, 30] });
  });

  it('a cue right before a loop\'s OUT on every pass, one right after its IN too — the cue on the OUT never', async () => {
    setup([10, 11.99, 12]);
    useTransport.setState({ loopOn: true, loopA: 10, loopB: 12 });
    seekTo(11); await frame(); play();
    await run(5.5);                                               // 11 → 12, 10 → 12, 10 → 12, 10 → 10.5
    expect(both()).toEqual({ go: [11.99, 10, 11.99, 10, 11.99, 10], sent: [11.99, 10, 11.99, 10, 11.99, 10] });
  });

  it('a wrap that comes between two frames (another caller\'s, the source\'s own end) loses none either', async () => {
    setup([10, 11.99]);
    useTransport.setState({ loopOn: true, loopA: 10, loopB: 12 });
    seekTo(11.9); await frame(); play();
    for (let i = 0; i < 4; i++) await frame();                    // 11.967 s
    perf.step(40); applyLoop(); await Promise.resolve();          // 12.007 s: wrapped, no tick has run
    await run(0.2);
    expect(both()).toEqual({ go: [11.99, 10], sent: [11.99, 10] });
  });
});

describe('a follower\'s correction', () => {
  it.each(['deck', 'chase', 'mirror'] as const)('%s, a little forward over a cue: called, once', async (why) => {
    setup([10]);
    seekTo(9.5); await frame(); play();
    while (now() < 9.97) await frame();
    withJumpCause(why, () => seekTo(now() + 0.045)); await Promise.resolve();
    await run(0.5);
    expect(both()).toEqual({ go: [10], sent: [10] });
  });

  it('back over a cue just called: not called again, however it is spread', async () => {
    setup([10]);
    seekTo(9.5); await frame(); play();
    while (now() < 10.05) await frame();
    withJumpCause('chase', () => seekTo(now() - 0.12)); await Promise.resolve();
    await run(0.5);
    expect(both()).toEqual({ go: [10], sent: [10] });
  });

  it('a jump of the DJ\'s (a long one), and the operator\'s seek: what is jumped over is not called, what is landed on is', async () => {
    setup([10, 15, 20]);
    seekTo(9.5); await frame(); play();
    await run(0.2);
    withJumpCause('deck', () => seekTo(15)); await Promise.resolve();
    await run(0.2);
    seekTo(21); await Promise.resolve();
    await run(0.2);
    expect(both()).toEqual({ go: [15], sent: [15] });
  });

  it('TEMPO moved right on a cue: called, once', async () => {
    setup([10]);
    seekTo(9.5); await frame(); play();
    while (now() < 9.99) await frame();
    perf.step(12); setRateV(110); await Promise.resolve();
    await run(0.3);
    expect(both()).toEqual({ go: [10], sent: [10] });
  });

  it('a TEMPO slider or knob on the move, several steps between two looks: every cue is called, once', async () => {
    const at = Array.from({ length: 12 }, (_, i) => 10.013 + i * 0.37);
    setup(at);
    seekTo(9.5); await frame(); play();
    let v = 100;
    for (let k = 0; now() < 15; k++) {
      for (let s = 0; s < 3; s++) { perf.step(5); v = 96 + ((k * 3 + s) % 9); setRateV(v); }
      await Promise.resolve();
      await frame();
      if (k % 2) await run(0.02);
    }
    expect(both()).toEqual({ go: at, sent: at });
  });

  it('TEMPO in the song\'s last moment does not start the song again', async () => {
    setup([]);
    seekTo(duration() - 1); play();
    while (now() < duration() - 0.03) perf.step(10);
    setRateV(110);
    expect(now()).toBeGreaterThan(duration() - 0.05);
  });
});

describe('a new run', () => {
  it('a cue at the top of the song when PLAY starts between two frames', async () => {
    setup([0]);
    await frame(); perf.step(9); play(); await run(0.2);
    expect(both()).toEqual({ go: [0], sent: [0] });
  });

  it('played, stopped, moved back and played again: the cue is called again', async () => {
    setup([10]);
    seekTo(9.8); await frame(); play(); await run(1);
    pause(); await run(0.2);
    seekTo(9.5); await run(0.2);
    play(); await run(1);
    expect(both()).toEqual({ go: [10, 10], sent: [10, 10] });
  });

  it('a stop calls nothing', async () => {
    setup([10]);
    seekTo(9.95); await frame(); play(); await frame(); pause(); await run(0.5);
    expect(both()).toEqual({ go: [], sent: [] });
  });
});
