/**
 * TOUCHDESIGNER BRIDGE › MEASURE LATENCY and SET against the pretend component: TouchDesigner's show time read against
 * the song position StruKture's speakers play (a pretend transport here), the median, the refusals, and SET's POST.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearLog, logEntries } from '@/log/log';
import { useApp } from '@/store/app';
import { defaultSettings, useSettings } from '@/settings/settings';
import { allSongData, setActiveSong } from './state';
import { installTdHost, type FakeTd } from '@/test/tdHost';
import type { TransportReading } from './transportReading';
import { tdLatencySampleMs, tdLatencySummary, tdStartSec } from './tdBridge';

/** the pretend transport: playing song `songId` from `pos0` at `rate` since `t0` (performance.now ms) */
let standby = false;
vi.mock('./backupGate', async (orig) => ({ ...(await orig<typeof import('./backupGate')>()), isStandbyNow: () => standby }));

const tp = { playing: true, rate: 1, pos0: 12, t0: 0, songId: '' as string | null, switching: false };
const heardAt = (perfMs: number) => tp.pos0 + ((perfMs - tp.t0) / 1000) * tp.rate;
vi.mock('./transportReading', async (orig) => ({
  ...(await orig<typeof import('./transportReading')>()),
  transportReading: (perfMs = performance.now()): TransportReading => ({
    playing: tp.playing, positionSec: heardAt(perfMs) + 0.05, heardSec: tp.playing ? heardAt(perfMs) : tp.pos0, perfMs, wallSec: (performance.timeOrigin + perfMs) / 1000,
    rate: tp.rate, rateV: 100, durationSec: 200, loop: null, songId: tp.songId, songName: 'Night Signal', switching: tp.switching,
  }),
}));

const { measureTdLatency, setTdLatency, connectTd, disconnectTd, useTouchDesigner, tdMeasureRefusal } = await import('./tdStore');

let host: FakeTd;
let songId = '';
const TC = '01:05:00:00';
const tdLog = () => logEntries().filter((e) => e.src === 'touchdesigner').map((e) => e.msg);

/** TouchDesigner's show time: the heard position `trailMs` ago, on the song's Start TC, plus a reading's `jitter()` */
function follow(trailMs: number, jitter: () => number = () => 0): void {
  const start = tdStartSec(TC, useSettings.getState().set.fps);
  host.secondsNow = () => start + heardAt(performance.now()) - trailMs / 1000 + jitter() / 1000;
}

beforeEach(async () => {
  standby = false;
  clearLog();
  useSettings.setState({ set: { ...defaultSettings(), fps: '30' } });
  useApp.setState({ songs: [], activeSong: 0 });
  allSongData().clear();
  setActiveSong(null);
  const i = useApp.getState().addSong({ name: 'Night Signal', dur: 200, bpm: 120, nEv: 0, source: 'C:/Music/Night Signal.wav', tcOffset: TC }, { activate: false });
  songId = useApp.getState().songs[i].id;
  Object.assign(tp, { playing: true, rate: 1, pos0: 12, t0: performance.now(), songId, switching: false });
  host = installTdHost();
  host.clock = { source: 'timecode', state: 'LOCKED', held: false, tc: '01:05:12:00', fps: '30', seconds: 0, dropouts: 0, glitches: 0, latencyMs: 0 };
  useTouchDesigner.setState({ connected: false, status: null, error: '', actionError: null, busy: null, latency: null });
  await connectTd();
});
afterEach(() => { disconnectTd(); host.uninstall(); });

describe('MEASURE LATENCY — the reading and its summary', () => {
  it('a reading is the heard position at the status read\'s midpoint less TouchDesigner\'s song position', () => {
    // read at 1000 ms (heard 12.000), status asked at 990 and answered at 1010: midpoint 1000; TouchDesigner at 11.85 s of the song
    expect(tdLatencySampleMs({ heardSec: 12, perfMs: 1000, rate: 1, t0: 990, t1: 1010, tdSeconds: 3900 + 11.85, startSec: 3900 })).toBeCloseTo(150, 6);
    // the reading taken after the answer: the heard position runs back to the midpoint, at the playback rate
    expect(tdLatencySampleMs({ heardSec: 12.02, perfMs: 1020, rate: 1, t0: 990, t1: 1010, tdSeconds: 3911.85, startSec: 3900 })).toBeCloseTo(150, 6);
    expect(tdLatencySampleMs({ heardSec: 12.04, perfMs: 1020, rate: 2, t0: 990, t1: 1010, tdSeconds: 3911.85, startSec: 3900 })).toBeCloseTo(150, 6);
  });

  it('the median and the middle 80 % spread, an odd reading left out', () => {
    expect(tdLatencySummary([150, 152, 148, 151, 149, 150, 150, 151, 149, 400])).toMatchObject({ medianMs: 150 });
    expect(tdLatencySummary([150, 152, 148, 151, 149, 150, 150, 151, 149, 400]).spreadMs).toBeLessThan(30);
    expect(tdLatencySummary([100, 140, 180, 120, 160]).spreadMs).toBeGreaterThan(40);
  });
});

describe('MEASURE LATENCY and SET against the component', () => {
  it('measures how far TouchDesigner trails the sound, and SET makes its Latency that', async () => {
    follow(150);
    const r = await measureTdLatency({ durationMs: 700 });
    expect(r.samples).toBeGreaterThanOrEqual(5);
    expect(r.medianMs).toBeGreaterThan(145);
    expect(r.medianMs).toBeLessThan(155);
    expect(r).toMatchObject({ currentMs: 0, proposedMs: 150, clamped: false, source: 'timecode', songId });
    expect(useTouchDesigner.getState().latency).toEqual(r);
    expect(tdLog().some((m) => /^MEASURE LATENCY — TouchDesigner trails the sound by 1[45]\d(\.\d)? ms beyond its Latency of 0 ms · \d+ readings, spread [\d.]+ ms · LTC\/MTC · Night Signal · SET makes it 150 ms$/.test(m))).toBe(true);
    const st = await setTdLatency();
    expect(st.clock.latencyMs).toBe(150);
    expect(host.clock.latencyMs).toBe(150);
    expect(host.requests.filter((q) => q.url.endsWith('/latency')).map((q) => JSON.parse(q.body!))).toEqual([{ protocol: 'strukture.timeline.1', latencyMs: 150 }]);
    expect(useTouchDesigner.getState().latency).toBeNull();
    expect(tdLog()).toContain('LATENCY — TouchDesigner\'s Latency is 150 ms (was 0)');
  });

  it('adds to the Latency TouchDesigner has, and takes it back when TouchDesigner leads; held to 0…500', async () => {
    host.clock.latencyMs = 100;
    follow(40);
    expect((await measureTdLatency({ durationMs: 700 })).proposedMs).toBe(140);
    follow(-30);
    expect((await measureTdLatency({ durationMs: 700 })).proposedMs).toBe(70);
    expect(tdLog().some((m) => /^MEASURE LATENCY — TouchDesigner leads the sound by \d+(\.\d)? ms with its Latency of 100 ms/.test(m))).toBe(true);
    follow(-130);
    expect(await measureTdLatency({ durationMs: 700 })).toMatchObject({ proposedMs: 0, clamped: true });
    host.clock.latencyMs = 450;
    follow(120);
    expect(await measureTdLatency({ durationMs: 700 })).toMatchObject({ proposedMs: 500, clamped: true });
  });

  it('a drop-frame show measures on the song\'s Start TC as TIMECODE OUT counts it', async () => {
    useSettings.setState({ set: { ...useSettings.getState().set, fps: '29.97 DF' } });
    follow(21);
    const r = await measureTdLatency({ durationMs: 700 });
    expect(r.proposedMs).toBe(21);
  });

  it('refuses with the reason: StruKture stopped, TouchDesigner not LOCKED, held or on its own clock, TEMPO off 100 %', async () => {
    follow(150);
    const refused = async (why: RegExp) => {
      await expect(measureTdLatency({ durationMs: 700 })).rejects.toThrow(why);
      expect(useTouchDesigner.getState().actionError).toMatchObject({ action: 'MEASURE LATENCY' });
      expect(useTouchDesigner.getState().latency).toBeNull();
    };
    tp.playing = false;
    await refused(/StruKture is not playing/);
    tp.playing = true;
    tp.rate = 1.05;
    await refused(/plays at ×1\.050: measure at ×1\.00/);
    tp.rate = 1;
    tp.switching = true;
    await refused(/a song is being switched in/);
    tp.switching = false;
    host.clock.state = 'LOST';
    await refused(/timecode is LOST, not LOCKED/);
    host.clock.state = 'LOCKED';
    host.clock.held = true;
    await refused(/holds its timecode/);
    host.clock.held = false;
    host.clock.source = 'internal';
    await refused(/clock is INTERNAL: it does not follow StruKture's timecode/);
    host.clock.source = 'project';
    await refused(/clock is PROJECT/);
    host.clock.source = 'artnet';
    expect((await measureTdLatency({ durationMs: 700 })).source).toBe('artnet');
    expect(tdMeasureRefusal(null)).toMatch(/CONNECT/);
    expect(host.requests.some((q) => q.url.endsWith('/latency'))).toBe(false);
  });

  it('refuses readings that spread over more than 40 ms, and a TouchDesigner a second or more away', async () => {
    let k = 0;
    follow(150, () => ((k++ % 2) ? 45 : -45));
    await expect(measureTdLatency({ durationMs: 700 })).rejects.toThrow(/spread over 9\d ms \(more than 40\)/);
    follow(4000);
    await expect(measureTdLatency({ durationMs: 700 })).rejects.toThrow(/4\.0 s from the sound StruKture plays: is it reading StruKture's TIMECODE OUT/);
    expect(host.requests.some((q) => q.url.endsWith('/latency'))).toBe(false);
  });

  it('SET without a measurement, outside 0…500, or on a STANDBY is refused; TouchDesigner\'s own refusal comes back', async () => {
    await expect(setTdLatency()).rejects.toThrow(/MEASURE LATENCY first/);
    await expect(setTdLatency(501)).rejects.toThrow(/0 to 500 ms/);
    host.failNext('latency', 'BAD_REQUEST', 0, 'latencyMs must be from 0 to 500, got 600');
    await expect(setTdLatency(80)).rejects.toThrow(/latencyMs must be from 0 to 500/);
    expect(useTouchDesigner.getState().actionError).toMatchObject({ action: 'LATENCY' });
    expect((await setTdLatency(80)).clock.latencyMs).toBe(80);
    // a STANDBY measures (it only reads) but never sets
    follow(60);
    await measureTdLatency({ durationMs: 700 });
    standby = true;
    await expect(setTdLatency()).rejects.toThrow(/STANDBY/);
    expect(host.clock.latencyMs).toBe(80);
  });
});
