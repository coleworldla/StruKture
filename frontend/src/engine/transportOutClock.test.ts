/**
 * TRANSPORT OUT follows the song the clock is on [0.64.0], not the set-list row: a row picked while its audio still
 * decodes (or that has none) moves nothing — the song that plays keeps its LightAct timeline and its cues — and from its
 * playhead reset on the new song is the one. An ordinary switch still stops and starts each target once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultSettings, useSettings } from '@/settings/settings';
import { lightactAddr, newTransportApp, SONG_TOKEN } from '@/settings/transportPresets';
import { useApp } from '@/store/app';
import { allSongData, setActiveSong, songDataFor } from './state';
import { now, pause, play, resetPositionForActivation, seekTo, useTransport } from './clock';
import { endSongSwitch, noteSongSwitch } from './transportReading';
import { setTransportSender, startTransportOut, transportOutTick, type OutPacket } from './transportOut';
import { gateAnalysis, perfClock } from '@/test/gateTestKit';

const A = 'song_glow', B = 'song_dark';
let sent: OutPacket[] = [];
let perf: ReturnType<typeof perfClock>;
let stop: () => void;
const settle = () => new Promise<void>((r) => setTimeout(r, 0));
const addrs = () => { const out = sent.map((p) => p.address); sent = []; return out; };
const bpms = () => sent.filter((p) => p.address.endsWith('/bpm')).map((p) => p.args[0]);
const row = (i: number) => useApp.setState({ activeSong: i });
const step = (ms = 20) => { perf.step(ms); transportOutTick(now(), useTransport.getState().playing); };

/** songs.ts's switch from the reset on, in one task; `analysed` false: the engine takes the song later (engineTakes) */
function switchTo(id: string, i: number, analysed = true): void {
  noteSongSwitch(id);
  resetPositionForActivation();
  row(i);
  if (analysed) setActiveSong(id);
}

beforeEach(async () => {
  sent = [];
  perf = perfClock(1000);
  useSettings.getState().replace(defaultSettings());
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().addSong({ id: A, name: 'Glow', dur: 60, bpm: 120, nEv: 0, source: 'C:\\Music\\Glow.wav' }, { activate: false });
  useApp.getState().addSong({ id: B, name: 'Dark Water', dur: 60, bpm: 90, nEv: 0, source: 'C:\\Music\\Dark Water.wav' }, { activate: false });
  songDataFor(A).analysis = gateAnalysis(60);
  songDataFor(B).analysis = Object.assign(gateAnalysis(60), { bpm: 90, beatDur: 60 / 90 });
  setActiveSong(A); row(0);
  useTransport.setState({ dur: 60 });
  seekTo(0);
  const la = { ...newTransportApp('LightAct', 'lightact', '127.0.0.1', '8010', true), id: 'la', perSong: true, addr: lightactAddr(SONG_TOKEN),
    songCues: { [A]: [{ id: 'a1', at: 6, cue: '1.1', name: 'Verse' }], [B]: [{ id: 'b1', at: 5.5, cue: '5.1', name: 'Intro' }] } };
  useSettings.getState().update('transportApps', [la]);
  setTransportSender((p) => sent.push(...p));
  stop = startTransportOut();
  play(); await settle();
  perf.step(5000); transportOutTick(now(), true);
  expect(addrs()).toEqual(['/la/playctrl/timeline/glow/play']);
});
afterEach(() => { stop(); setTransportSender(null); endSongSwitch(B); if (useTransport.getState().playing) pause(); setActiveSong(null); useApp.setState({ songs: [], activeSong: 0 }); perf.restore(); vi.restoreAllMocks(); });

describe('a row picked while another song plays', () => {
  it('sends nothing while its audio decodes: the playing song keeps its timeline and fires its own cue', async () => {
    row(1); await settle();
    for (let i = 0; i < 60; i++) step();                          // 5.0 s → 6.2 s of Glow
    await settle();
    expect(addrs()).toEqual(['/la/playctrl/cue/1.1']);
    switchTo(B, 1); await settle();
    expect(addrs()).toEqual(['/la/playctrl/timeline/glow/stop']);
    play(); await settle();
    for (let i = 0; i < 300; i++) step();
    expect(addrs()).toEqual(['/la/playctrl/timeline/darkwater/play', '/la/playctrl/cue/5.1']);
  });

  it('with no audio at all: PAUSE and PLAY still go to the song that plays', async () => {
    row(1); await settle();
    pause(); await settle();
    play(); await settle();
    expect(addrs()).toEqual(['/la/playctrl/timeline/glow/pause', '/la/playctrl/timeline/glow/play']);
  });
});

describe('a switch', () => {
  it('between two decoded songs: one stop, one play', async () => {
    switchTo(B, 1);
    play(); await settle();
    step();
    expect(addrs()).toEqual(['/la/playctrl/timeline/glow/stop', '/la/playctrl/timeline/darkwater/play']);
  });

  it('to a song that is analysed first: the clock is its own from the reset on, and the engine taking it sends no second play', async () => {
    switchTo(B, 1, false); await settle();
    expect(addrs()).toEqual(['/la/playctrl/timeline/glow/stop']);
    play(); await settle();
    setActiveSong(B); await settle();
    step();
    expect(addrs()).toEqual(['/la/playctrl/timeline/darkwater/play']);
  });

  it('the engine takes a song with no set-list change (its row was there already)', async () => {
    row(1); await settle();
    pause(); await settle(); addrs();
    setActiveSong(B); await settle();
    play(); await settle();
    expect(addrs()).toEqual(['/la/playctrl/timeline/glow/stop', '/la/playctrl/timeline/darkwater/play']);   // the paused song's stops [0.69.1]
  });

  it('the tempo that goes with a switch is the new song\'s, not the one before it', async () => {
    const td = { ...newTransportApp('TouchDesigner', 'generic', '127.0.0.1', '9000', true), id: 'td' };
    useSettings.getState().update('transportApps', [td]);
    switchTo(B, 1, false); await settle();
    expect(bpms().every((v) => v === 90)).toBe(true);
    expect(sent.filter((p) => p.address.endsWith('/song')).map((p) => p.args[0])).toEqual(['Dark Water']);
  });

  it('before the engine holds a song the set-list row is the one', async () => {
    pause(); setActiveSong(null); await settle(); addrs();
    row(1); play(); await settle();
    expect(addrs()).toEqual(['/la/playctrl/timeline/glow/stop', '/la/playctrl/timeline/darkwater/play']);   // the paused song's stops [0.69.1]
  });
});
