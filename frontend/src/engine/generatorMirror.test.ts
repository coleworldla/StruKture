import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generatorLeadPending, generatorShowSec, lastGeneratorJump, resetGeneratorDriftForTest, setGeneratorSink, startGeneratorMirror, useTimecode } from './timecode';
import { pause, play, seekTo, withJumpCause } from './clock';
import { defaultSettings, useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';

const tick = () => new Promise((r) => setTimeout(r, 0));
let cmds: { id: string; action: string; seconds?: number }[] = [];

beforeEach(() => {
  useSettings.getState().replace(defaultSettings());
  cmds = [];
  setGeneratorSink((c) => cmds.push(c));
  useTimecode.setState((s) => ({ engines: s.engines.map((e, i) => (i === 0 ? { ...e, on: true, src: 'Generator' } : { ...e, on: false })) }));
});
afterEach(() => { setGeneratorSink(null); pause(); useApp.setState({ songs: [], activeSong: -1 }); });

describe('generator engines carry the show clock (MTC / Art-Net out)', () => {
  it('show seconds = song position + the TC offset, in real seconds', () => {
    expect(generatorShowSec(12.5, { tcOffset: '01:15:00:00' }, '30')).toBeCloseTo(4512.5, 6);
    expect(generatorShowSec(10, { tcOffset: '01:00:00:00' }, '29.97 NDF')).toBeCloseTo(3603.6 + 10, 3);
    expect(generatorShowSec(3, undefined, '30')).toBe(3);
    expect(generatorShowSec(3, { tcOffset: '00:00:00:00' }, '25')).toBe(3);
  });

  it('mirrors play / pause / seek and a song change with each song\'s offset, one seek per change', async () => {
    const a = useApp.getState().addSong({ name: 'A', dur: 100, bpm: 120, nEv: 0, source: '' });
    const b = useApp.getState().addSong({ name: 'B', dur: 100, bpm: 120, nEv: 0, source: '' });
    useApp.getState().updateSong(a, { tcOffset: '01:00:00:00' });
    useApp.getState().updateSong(b, { tcOffset: '02:00:00:00' });
    useApp.setState({ activeSong: a });
    const stop = startGeneratorMirror();
    play();
    await tick();
    expect(cmds.map((c) => c.action)).toEqual(['seek', 'play']);
    expect(cmds[0].id).toBe('eng_1');
    expect(cmds[0].seconds).toBeCloseTo(3600, 0);
    cmds = [];
    seekTo(5);                                            // pause + play inside one call → a single seek
    await tick();
    expect(cmds.map((c) => c.action)).toEqual(['seek']);
    expect(cmds[0].seconds).toBeCloseTo(3605, 0);
    cmds = [];
    useApp.setState({ activeSong: b });                   // the offset changed: re-seek into the new song's range
    await tick();
    expect(cmds.map((c) => c.action)).toEqual(['seek']);
    expect(cmds[0].seconds).toBeGreaterThan(7200);
    cmds = [];
    pause();
    await tick();
    expect(cmds.map((c) => c.action)).toEqual(['pause', 'seek']);
    stop();
    cmds = [];
    play();
    await tick();
    expect(cmds).toEqual([]);                             // unsubscribed
  });
});

describe('the mirror follows what moves the time the outputs carry [0.40.0]', () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const lead = (v: number) => useSettings.setState((s) => ({ set: { ...s.set, tcOutLeadMs: v } }));
  let stop: () => void = () => {};
  let a = -1;
  beforeEach(() => {
    resetGeneratorDriftForTest();
    seekTo(0);
    a = useApp.getState().addSong({ name: 'A', dur: 100, bpm: 120, nEv: 0, source: '' });
    useApp.setState({ activeSong: a });
    stop = startGeneratorMirror();
  });
  afterEach(() => stop());

  it('a TC offset edit seeks the Generator into the new range — stopped and playing — stamped a locate', async () => {
    useApp.getState().updateSong(a, { tcOffset: '01:30:00:00' });
    await tick();
    expect(cmds.map((c) => c.action)).toEqual(['seek']);
    expect(cmds[0].seconds).toBeCloseTo(5400, 0);
    expect(lastGeneratorJump()?.why).toBe('locate');
    play();
    await tick();
    cmds = [];
    useApp.getState().updateSong(a, { tcOffset: '02:00:00:00' });
    await tick();
    expect(cmds.map((c) => c.action)).toEqual(['seek']);
    expect(cmds[0].seconds).toBeGreaterThan(7200);
  });

  it('a Timecode lead slider dragged while playing: one seek once it rests 150 ms; stopped: none', async () => {
    play();
    await tick();
    cmds = [];
    for (const v of [10, 20, 30, 40, 50]) { lead(v); await wait(15); }
    await wait(60);
    expect(cmds).toEqual([]);
    // the change waits for its seek: the drift check holds off and the TIMECODE OUT dots read locating [review 0.40.0 #25]
    expect(generatorLeadPending()).toBe(true);
    await wait(150);
    expect(cmds.map((c) => c.action)).toEqual(['seek']);
    expect(generatorLeadPending()).toBe(false);
    pause();
    await tick();
    cmds = [];
    lead(80);
    await wait(250);
    expect(cmds).toEqual([]);
  });

  it('a frame-rate change seeks once', async () => {
    useSettings.setState((s) => ({ set: { ...s.set, fps: '25' } }));
    await tick();
    expect(cmds.map((c) => c.action)).toEqual(['seek']);
  });

  it('a seek DECK SYNC makes is stamped "deck"', async () => {
    play();
    await tick();
    cmds = [];
    withJumpCause('deck', () => seekTo(12));
    await tick();
    expect(cmds.map((c) => c.action)).toEqual(['seek']);
    expect(lastGeneratorJump()?.why).toBe('deck');
    seekTo(14);
    await tick();
    expect(lastGeneratorJump()?.why).toBe('locate');
  });
});
