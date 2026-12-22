/**
 * TC FOLLOW and a master that pauses and keeps sending its frame [0.64.0]: the input stays locked, its clock stands. To
 * FOLLOW that is a stopped clock, as LTC going flat is — the transport pauses once and parks on that frame, with no
 * re-seek and no lead learned on the way, the operator may play or pick another song meanwhile, and it is chased again
 * when it rolls.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultSettings, useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';
import { allSongData, setActiveSong, songDataFor } from './state';
import { now, pause, play, seekTo, useTransport } from './clock';
import * as songs from './songs';
import { DEFAULT_ENGINES, resetTcFollowForTest, runFollow, tcFollowMemForTest, useTimecode, type NativeEngineState } from './timecode';
import { clearLog, logEntries } from '@/log/log';
import { gateAnalysis, perfClock } from '@/test/gateTestKit';

const MTC = 1, H = 3600;
let perf: ReturnType<typeof perfClock>;
/** the master: rolling from `at` since `sinceMs`, or held on `at` — read as the host reads it (a held frame counts as one after 160 ms) */
const master = { at: H, rolling: false, sinceMs: 0 };
const roll = (at = master.at) => Object.assign(master, { at, rolling: true, sinceMs: performance.now() });
const hold = (at = master.at + (performance.now() - master.sinceMs) / 1000) => Object.assign(master, { at, rolling: false, sinceMs: performance.now() });
const clockNow = () => { const ms = performance.now() - master.sinceMs; return master.at + (master.rolling || ms < 160 ? ms / 1000 : 0); };
const nat = (): (NativeEngineState | null)[] => DEFAULT_ENGINES().map((_, i) => (i === MTC ? { inputLocked: true, sourceState: 'online', timecode: '01:00:xx:xx', currentSec: clockNow(), generatorRunning: false } : null));
/** polls every 50 ms, as an engaged input is polled */
function polls(sec: number): void { for (let i = 0; i < Math.round(sec * 20); i++) { perf.step(50); runFollow(nat()); } }
const settle = () => new Promise((r) => setTimeout(r, 30));
const lines = () => logEntries().filter((e) => e.src === 'timecode').map((e) => e.msg);
const playing = () => useTransport.getState().playing;
const follow = (on: boolean) => useTimecode.setState({ engines: DEFAULT_ENGINES().map((en, i) => (i === MTC ? { ...en, on: true, src: 'MTC', rate: '25', follow: on } : { ...en, on: false })) });

let plays = 0;
let off: () => void;
beforeEach(() => {
  perf = perfClock(1000);
  useSettings.getState().replace({ ...defaultSettings(), fps: '25' });
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().addSong({ id: 'song_glow', name: 'Glow', dur: 200, bpm: 120, nEv: 0, source: '' });
  useApp.getState().addSong({ id: 'song_dark', name: 'Dark Water', dur: 100, bpm: 120, nEv: 0, source: '' }, { activate: false });
  useApp.getState().updateSong(0, { tcOffset: '01:00:00:00' });
  useApp.getState().updateSong(1, { tcOffset: '01:04:00:00' });
  songDataFor('song_glow').analysis = gateAnalysis(200);
  setActiveSong('song_glow');
  useApp.setState({ ready: true, activeSong: 0 });
  if (playing()) pause();
  useTransport.setState({ dur: 200, loopOn: false });
  seekTo(0);
  resetTcFollowForTest();
  follow(true);
  clearLog();
  plays = 0;
  off = useTransport.subscribe((s, was) => { if (s.playing && !was.playing) plays++; });
});
afterEach(() => {
  off(); vi.restoreAllMocks(); perf.restore();
  if (playing()) pause();
  resetTcFollowForTest();
  useTimecode.setState({ engines: DEFAULT_ENGINES() });
  setActiveSong(null); useApp.setState({ songs: [], activeSong: 0 });
});

describe('TC FOLLOW: the master pauses and holds its frame', () => {
  it('PLAY pressed before the master rolled: FOLLOW chases it, so the next hold pauses it too', () => {
    hold(H + 10);
    polls(1);
    play();
    polls(0.5);
    expect(playing()).toBe(true);                                    // held: the operator plays
    roll();
    polls(5);
    expect(playing()).toBe(true);
    expect(now()).toBeCloseTo(clockNow() - H, 1);
    hold();
    const frame = master.at - H;
    polls(1);
    expect(playing()).toBe(false);
    expect(now()).toBeCloseTo(frame, 6);
  });

  it('FOLLOW switched on over a song that plays: a master that never moves leaves it alone', () => {
    follow(false);
    hold(H + 10);
    seekTo(40); play();
    polls(0.5);
    follow(true);
    polls(2);
    expect(playing()).toBe(true);
  });

  it('pauses once, parked on the frame, nothing re-seeked or learned — and chases on when it rolls', () => {
    roll(H + 10);
    polls(5);
    expect(playing()).toBe(true);
    const started = lines().length;
    hold();
    const frame = master.at - H;
    const seen: boolean[] = [];
    for (let i = 0; i < 60; i++) { polls(0.05); seen.push(playing()); }
    expect(seen.indexOf(false) * 50).toBeLessThanOrEqual(500);       // 160 ms until the host says so, a 250 ms grace
    expect(seen.lastIndexOf(true)).toBe(seen.indexOf(false) - 1);
    expect(now()).toBeCloseTo(frame, 6);
    expect(tcFollowMemForTest(MTC).lead).toBe(0);
    expect(lines().slice(started)).toEqual(['ENG 2 · timecode stopped at 01:00:xx:xx — paused']);
    roll();
    polls(1);
    expect(playing()).toBe(true);
    expect(now()).toBeCloseTo(clockNow() - H, 1);
    expect(lines().slice(started + 1)).toEqual([`ENG 2 · following timecode from ${(frame + 0.05).toFixed(2)} s`]);
  });

  it('while it holds, PLAY and a song picked by hand are the operator\'s', async () => {
    const activate = vi.spyOn(songs, 'activateSong').mockImplementation(async () => {});
    roll(H + 10); polls(2); hold(); polls(2);
    play(); polls(1);
    expect(playing()).toBe(true);
    pause();
    useApp.setState({ activeSong: 1, ready: false }); polls(0.5);    // (its audio decodes)
    useApp.setState({ ready: true }); polls(0.5);
    await settle();
    expect(activate).not.toHaveBeenCalled();
    roll(); polls(0.1);
    await vi.waitFor(() => expect(activate).toHaveBeenCalledWith(0));
  });

  it('parked in another song: that song is picked, once, and parked on the frame', async () => {
    const activate = vi.spyOn(songs, 'activateSong').mockImplementation(async () => {});
    hold(H + 240 + 12); polls(0.5);
    await settle();
    expect(activate.mock.calls).toEqual([[1]]);
    useApp.setState({ activeSong: 1, ready: false }); polls(0.5);
    useTransport.setState({ dur: 100 }); useApp.setState({ ready: true }); polls(1);
    await settle();
    expect(activate).toHaveBeenCalledTimes(1);
    expect(playing()).toBe(false);
    expect(now()).toBeCloseTo(12, 6);
  });

  it('FOLLOW switched on while it holds: nothing plays until it rolls', () => {
    follow(false);
    hold(H + 10); polls(1);
    follow(true); polls(1);
    expect(plays).toBe(0);
    roll(); polls(0.1);
    expect(playing()).toBe(true);
  });
});
