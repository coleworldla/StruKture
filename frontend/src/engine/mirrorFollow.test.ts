/**
 * BACKUP STRUKTURE [0.43.0] — the STANDBY's transport follower (§2.4). Pure: 30 ms off nudges the rate within ±0.3 % and
 * never seeks; 60 ms once does nothing, twice re-seeks (after the cooldown; the lead learned only once settled after its
 * own seek); stale data and a lost show freewheel — no seek, no play, no pause; a switch activates once and again at 4 s;
 * a paused LIVE computer parks this one; a playing one starts it ahead by the lead; the loop and TEMPO (by the rate
 * alone, X4) are copied; the next song is prefetched once; `locked` says it is in step. The driver (backupFollow.ts): the
 * follower's seeks and plays run under 'mirror' and write no play @ / stop @ line, its song switch is the follower's own
 * (never refused), and a takeover snaps the nudge back without a seek and finishes a switch the LIVE computer died in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectedPos, mirrorFollowTick, MIRROR_NUDGE_MAX, newMirrorMem, type MirrorIo, type MirrorTarget } from './mirrorFollow';
import { hooks, resetBackupHooksForTest } from './backupHooks';
import { backupPartsReady, resetBackupNativeForTest, startBackup } from './backupNative';
import { resetBackupGateForTest } from './backupGate';
import { resetBackupStoreForTest, useBackup } from './backupStore';
import { currentJumpCause, now, pause, rate, setBuffer, setRateLive, setRateV, transportOwner, useTransport } from './clock';
import { E, setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import { addFiller } from './fillerEdits';
import { fillerRunning, resetFillersForTest } from './fillers';
import { logEntries } from '@/log/log';
import { gateAnalysis, perfClock } from '@/test/gateTestKit';
import { installBackupHost, settle, uninstallBackupHost, type FakeBackupHost } from '@/test/backupTestKit';
import type { InboxTp } from './backupProtocol';

const target = (o: Partial<MirrorTarget> = {}): MirrorTarget => ({
  stale: false, showLost: false, playing: true, songId: 'A', switching: '', nextSongId: '', pos: 10, holdSec: 0, rate: 1, rateV: 100,
  loop: { on: false, a: null, b: null }, stampPerfMs: 1000, ...o,
});

/** a fake transport the tick drives; records every action */
function rig(o: Partial<Pick<MirrorIo, 'nowMs' | 'activeSongId' | 'ready' | 'playing' | 'pos' | 'rate' | 'rateV' | 'loop'>> & { heard?: number } = {}) {
  const calls: string[] = [];
  const songs = ['A', 'B', 'C'];
  const { heard, ...rest } = o;
  const io: MirrorIo = {
    nowMs: 1000, activeSongId: 'A', ready: true, playing: true, pos: 10, rate: 1, rateV: 100, loop: { on: false, a: null, b: null }, ...rest,
    heardAt: () => heard ?? io.pos,
    indexOf: (id) => songs.indexOf(id),
    activate: (i) => { calls.push(`activate ${i}`); },
    prefetch: (id) => { calls.push(`prefetch ${id}`); },
    seek: (t) => { calls.push(`seek ${t.toFixed(3)}`); io.pos = t; },
    play: () => { calls.push('play'); io.playing = true; },
    pause: () => { calls.push('pause'); io.playing = false; },
    setRateLive: (r) => { calls.push(`rate ${r.toFixed(4)}`); io.rate = r; },
    setRateV: (v) => { calls.push(`tempo ${v}`); io.rateV = v; },
    setLoop: (l) => { calls.push(`loop ${l.on ? 'on' : 'off'} ${l.a}–${l.b}`); io.loop = { ...l }; },
  };
  return { io, calls };
}

describe('the follower (pure)', () => {
  it('30 ms off: a nudge within ±0.3 %, no seek, and in step', () => {
    const { io, calls } = rig({ heard: 9.97 });
    const m = newMirrorMem();
    expect(mirrorFollowTick(target(), io, m)).toBe('nudge');
    expect(calls).toEqual([`rate ${(1 + MIRROR_NUDGE_MAX).toFixed(4)}`]);
    expect([m.locked, m.nudged, Math.round(m.errMs)]).toEqual([true, true, 30]);
    io.heardAt = () => 10.0005;                                    // nearly on it: the rate goes back toward the LIVE one's
    calls.length = 0;
    expect(mirrorFollowTick(target(), io, m)).toBe('nudge');
    expect(calls).toEqual(['rate 0.9990']);
  });

  it('60 ms once does nothing; twice, after the cooldown, one re-seek ahead by the lead — the lead learned only once settled', () => {
    const { io, calls } = rig({ heard: 9.94 });
    const m = newMirrorMem();
    expect(mirrorFollowTick(target(), io, m)).toBe('idle');
    expect(calls).toEqual([]);
    expect(m.locked).toBe(false);
    io.nowMs = 1040;
    expect(mirrorFollowTick(target(), io, m)).toBe('seek');
    expect(calls).toEqual(['seek 10.040']);                        // the first correction measures the two computers apart: not learned
    expect(m.lead).toBe(0);
    calls.length = 0;
    // within the cooldown a drift waits; 1.5 s after this follower's own seek the residual is the rig's: learned
    io.heardAt = () => 10.0;
    io.nowMs = 1100; mirrorFollowTick(target({ pos: 10.15, stampPerfMs: 1100 }), io, m);
    io.nowMs = 1140; mirrorFollowTick(target({ pos: 10.15, stampPerfMs: 1140 }), io, m);
    expect(calls).toEqual([]);
    io.nowMs = 2600;
    expect(mirrorFollowTick(target({ pos: 10.1, stampPerfMs: 2600 }), io, m)).toBe('seek');
    expect(m.lead).toBeCloseTo(0.05, 6);
    expect(calls).toEqual(['seek 10.150']);
  });

  it('stale data or a lost show: freewheel — no seek, no play, no pause; a nudge snaps back to the LIVE rate', () => {
    const { io, calls } = rig({ heard: 9.98 });
    const m = newMirrorMem();
    mirrorFollowTick(target({ rate: 1.02 }), io, m);
    expect(m.nudged).toBe(true);
    calls.length = 0;
    expect(mirrorFollowTick(target({ stale: true, playing: false, pos: 50 }), io, m)).toBe('freewheel');
    expect(calls).toEqual(['rate 1.0200']);
    expect([m.locked, m.nudged]).toEqual([false, false]);
    calls.length = 0;
    expect(mirrorFollowTick(target({ showLost: true, playing: false, pos: 50 }), io, m)).toBe('freewheel');
    expect(mirrorFollowTick(null, io, m)).toBe('freewheel');
    io.playing = false;
    expect(mirrorFollowTick(target({ stale: true, pos: 50 }), io, m)).toBe('freewheel');
    expect(calls).toEqual([]);
  });

  it('a switch: the song activated once, again after 4 s; its pause at 0 is the switch\'s, never "the LIVE one stopped"', () => {
    const { io, calls } = rig();
    const m = newMirrorMem();
    const sw = target({ songId: 'A', switching: 'B', playing: false, pos: 0 });
    expect(mirrorFollowTick(sw, io, m)).toBe('activate');
    io.nowMs = 3000;
    expect(mirrorFollowTick(sw, io, m)).toBe('activate');
    expect(calls).toEqual(['activate 1']);
    io.nowMs = 5100;
    mirrorFollowTick(sw, io, m);
    expect(calls).toEqual(['activate 1', 'activate 1']);
    calls.length = 0;
    io.activeSongId = 'B'; io.playing = true; io.pos = 3;
    expect(mirrorFollowTick(sw, io, m)).toBe('wait');               // landed, the LIVE one still switching: nothing paused or parked
    expect(calls).toEqual([]);
    expect(mirrorFollowTick(target({ songId: 'Z' }), io, m)).toBe('wait');   // a song this show does not have
    expect(calls).toEqual([]);
  });

  it('the LIVE computer holds no song (PANIC stopped its FILLER): a filler here is stopped; a song never is; nothing on stale data [0.64.0]', () => {
    const { io, calls } = rig({ activeSongId: 'filler', playing: false });
    io.stopFiller = () => { calls.push('stop filler'); io.activeSongId = null; io.stopFiller = undefined; };
    const m = newMirrorMem();
    const none = target({ songId: '', playing: false, pos: 0 });
    expect(mirrorFollowTick({ ...none, stale: true }, io, m)).toBe('freewheel');
    expect(mirrorFollowTick({ ...none, switching: 'B' }, io, m)).toBe('activate');
    expect(calls).toEqual(['activate 1']);
    expect(mirrorFollowTick(none, io, m)).toBe('park');
    mirrorFollowTick(none, io, m);
    expect(calls.filter((c) => c === 'stop filler')).toHaveLength(1);
    const song = rig();                                            // a song here, no filler running: left as it is
    expect(mirrorFollowTick(none, song.io, newMirrorMem())).toBe('wait');
    expect(song.calls).toEqual([]);
  });

  it('loading: wait; the LIVE computer paused: pause and park on its position (in step there)', () => {
    const { io, calls } = rig({ ready: false });
    const m = newMirrorMem();
    expect(mirrorFollowTick(target({ playing: false, pos: 42 }), io, m)).toBe('wait');
    io.ready = true;
    expect(mirrorFollowTick(target({ playing: false, pos: 42 }), io, m)).toBe('park');
    expect(calls).toEqual(['pause', 'seek 42.000']);
    expect(m.locked).toBe(true);
    calls.length = 0;
    expect(mirrorFollowTick(target({ playing: false, pos: 42.02 }), io, m)).toBe('idle');   // within 40 ms: parked
    expect(calls).toEqual([]);
    expect(m.locked).toBe(true);
  });

  it('the LIVE computer plays, this one stands: seek where it is heard, ahead by the lead, and play', () => {
    const { io, calls } = rig({ playing: false, pos: 0 });
    const m = newMirrorMem();
    m.lead = 0.03;
    io.nowMs = 1500;
    expect(mirrorFollowTick(target({ pos: 20, stampPerfMs: 1000, holdSec: 0.1, rate: 1.05 }), io, m)).toBe('start');
    // heard at 20 s at 1000 ms, held 0.1 s: at 1500 ms it is heard at 20 + 0.4 × 1.05; the lead runs at its rate too
    expect(calls).toEqual(['rate 1.0500', `seek ${(20 + 0.4 * 1.05 + 0.03 * 1.05).toFixed(3)}`, 'play']);
    expect(expectedPos(target({ pos: 20, stampPerfMs: 1000, holdSec: 0.1, rate: 1.05 }), 1500)).toBeCloseTo(20.42, 9);
    expect(m.locked).toBe(false);
  });

  it('the loop and TEMPO copied — TEMPO by the rate alone (X4: never setRateV); the next song prefetched once', () => {
    const { io, calls } = rig();
    const m = newMirrorMem();
    const t = target({ rate: 1.1, rateV: 110, nextSongId: 'C', loop: { on: true, a: 4, b: 12 }, pos: 10 });
    mirrorFollowTick(t, io, m);
    mirrorFollowTick(t, io, m);
    expect(calls.filter((c) => c.startsWith('loop'))).toEqual(['loop on 4–12']);
    expect(calls.filter((c) => c.startsWith('prefetch'))).toEqual(['prefetch C']);
    expect(calls.some((c) => c.startsWith('tempo'))).toBe(false);
    expect(io.rate).toBeCloseTo(1.1, 9);
    expect(m.mainRate).toBe(1.1);
    // the LIVE computer's position wraps in its loop as it runs on
    expect(expectedPos(target({ pos: 11.5, stampPerfMs: 0, loop: { on: true, a: 4, b: 12 } }), 1000)).toBeCloseTo(4.5, 9);
  });
});

// ---------- the driver ----------

/** an AudioContext on the test's performance clock (its time is performance.now() in seconds) */
class PerfAudioContext {
  outputLatency = 0;
  state = 'running';
  destination = { channelCount: 2, maxChannelCount: 2, channelInterpretation: 'speakers' };
  get currentTime() { return performance.now() / 1000; }
  resume() { return Promise.resolve(); }
  createBufferSource() { return { buffer: null, playbackRate: { value: 1, setValueAtTime() {} }, onended: null, connect: (n: unknown) => n, start() {}, stop() {} }; }
}
vi.stubGlobal('AudioContext', PerfAudioContext);

describe('the driver (backupFollow)', () => {
  const buffer = (dur: number) => ({ duration: dur, numberOfChannels: 1, length: dur * 44100, sampleRate: 44100 }) as unknown as AudioBuffer;
  let perf: ReturnType<typeof perfClock>;
  let h: FakeBackupHost;
  let A = '', B = '';
  let causes: string[] = [];
  let unsub: () => void = () => undefined;

  const tp = (o: Partial<InboxTp> = {}): Partial<InboxTp> => ({ kind: 'tp', s: A, sw: '', nx: '', pl: 1, p: 10, g: 10, h: 0, r: 1, rv: 100, lo: 0, la: null, lb: null, d: 30, rd: 1, atMono: h.monoNow(), ...o });
  const frame = () => hooks.frame!(performance.now());
  const transportLines = () => logEntries().filter((e) => e.src === 'transport' && /^(play|stop) @|^TEMPO/.test(e.msg)).length;

  beforeEach(async () => {
    perf = perfClock(10000);
    useApp.setState({ songs: [], activeSong: 0 });
    const i = useApp.getState().addSong({ name: 'Glow', dur: 30, bpm: 120, nEv: 0, source: '' });
    const j = useApp.getState().addSong({ name: 'Dark Water', dur: 30, bpm: 120, nEv: 0, source: '' }, { activate: false });
    A = useApp.getState().songs[i].id; B = useApp.getState().songs[j].id;
    for (const id of [A, B]) { const d = songDataFor(id); d.buffer = buffer(30); d.analysis = gateAnalysis(30); d.seeded = true; d.notes = []; }
    setActiveSong(A);
    useApp.setState({ activeSong: i, ready: true });
    setBuffer(songDataFor(A).buffer);
    h = installBackupHost({ role: 'standby', epoch: 2, monoOffsetMs: 4000 });
    startBackup();
    await settle();
    await backupPartsReady();
    await settle();
    h.beat({ role: 'standby', epoch: 2 });                          // a delivery: the clock map (mono = (perf − 4000) / 1000)
    causes = [];
    unsub = useTransport.subscribe((s, p) => { if (s.posRev !== p.posRev || s.playing !== p.playing) causes.push(currentJumpCause()); });
  });
  afterEach(() => {
    unsub();
    resetBackupNativeForTest();
    resetBackupHooksForTest();
    resetBackupGateForTest();
    resetBackupStoreForTest();
    uninstallBackupHost();
    if (useTransport.getState().playing) pause();
    setRateLive(1);
    setRateV(100);
    setBuffer(null);
    setActiveSong(null);
    useApp.setState({ songs: [], activeSong: 0 });
    perf.restore();
  });

  it('starts, nudges and re-seeks as the LIVE computer plays — every move under \'mirror\', none in the LOG; stale: it runs on', () => {
    expect([transportOwner(), useTransport.getState().playing]).toEqual(['mirror', false]);
    const lines = transportLines();
    h.inbox([tp({ p: 10 })]);
    frame();
    expect(useTransport.getState().playing).toBe(true);
    expect(now()).toBeCloseTo(10, 3);
    perf.step(45); h.inbox([tp({ p: 10.045 })]); frame();
    const f = useBackup.getState().follower;
    expect(f.locked).toBe(true);
    expect(Math.abs(f.errMs ?? 99)).toBeLessThan(1);
    // the LIVE computer 70 ms ahead: once nothing, twice past the cooldown a re-seek
    perf.step(600); h.inbox([tp({ p: 10.715 })]); frame();
    expect(now()).toBeCloseTo(10.645, 3);
    perf.step(45); h.inbox([tp({ p: 10.76 })]); frame();
    expect(now()).toBeCloseTo(10.76, 3);
    expect(causes.length).toBeGreaterThan(0);
    expect(new Set(causes)).toEqual(new Set(['mirror']));
    expect(transportLines()).toBe(lines);
    // the watch says late: freewheel — whatever the stale reading says, the transport runs on
    h.inbox([{ kind: 'watch', watch: 'late', quietMs: 400, limitMs: 3000, cause: '', veto: '', armed: true }]);
    const n = causes.length;
    perf.step(45); h.inbox([tp({ p: 30, pl: 0 })]); frame();
    expect([causes.length, useTransport.getState().playing]).toEqual([n, true]);
    expect(useBackup.getState().follower.locked).toBe(false);
  });

  it('a switch on the LIVE computer: the follower\'s own activation (never refused), then it starts with it', async () => {
    h.inbox([tp({ s: A, sw: B, pl: 0, p: 0 })]);
    frame();
    await settle(12);
    expect(E.songId).toBe(B);
    expect(logEntries().some((e) => e.msg.includes('SONG not taken'))).toBe(false);
    perf.step(45); h.inbox([tp({ s: B, p: 0.2 })]); frame();
    expect(useTransport.getState().playing).toBe(true);
    expect(now()).toBeCloseTo(0.2, 3);
  });

  it('PANIC on the LIVE computer stops its FILLER: this one\'s stops with it, and a takeover brings none back [0.64.0]', async () => {
    const f = addFiller('FILLER CHILL');
    try {
      h.inbox([tp({ s: f.id, pl: 0, p: 0 })]); frame();
      await settle(12);
      expect([E.songId, fillerRunning()]).toEqual([f.id, true]);
      perf.step(45); h.inbox([tp({ s: '', pl: 0, p: 0 })]); frame();
      expect([E.songId, fillerRunning()]).toEqual([null, false]);
      // an empty answer over a song stops nothing
      perf.step(45); h.inbox([tp({ s: A, pl: 1, p: 3 })]); frame();
      await settle(12);
      perf.step(45); h.inbox([tp({ s: A, pl: 1, p: 3 })]); frame();
      expect(useTransport.getState().playing).toBe(true);
      perf.step(45); h.inbox([tp({ s: '', pl: 0, p: 0 })]); frame();
      expect([E.songId, useTransport.getState().playing]).toEqual([A, true]);
    } finally { resetFillersForTest(); }
  });

  it('a takeover snaps the nudge back to the LIVE computer\'s rate with no seek, and finishes a switch it died in', async () => {
    h.inbox([tp({ p: 10, r: 1.02 })]);
    frame();
    perf.step(45); h.inbox([tp({ p: 10.0459 + 0.02, r: 1.02 })]); frame();   // about 20 ms behind: nudged above 1.02
    expect(rate()).toBeGreaterThan(1.0205);
    const n = causes.length;
    h.role({ role: 'live', epoch: 3 });
    await settle();
    expect(transportOwner()).toBe('local');
    expect(rate()).toBeCloseTo(1.02, 9);
    expect(causes.length).toBe(n);                                 // no seek, no stop
    expect(useTransport.getState().playing).toBe(true);
    // standing by again, the LIVE computer dies switching to B (paused, as a switch is): the switch finishes, paused at 0
    h.role({ role: 'standby', epoch: 4 });
    await settle();
    h.inbox([tp({ s: A, sw: B, pl: 0, p: 0 })]);
    h.inbox([{ kind: 'watch', watch: 'quiet', quietMs: 2000, limitMs: 3000, cause: 'quiet', veto: '', armed: true }]);
    h.role({ role: 'live', epoch: 5, cause: 'quiet' });
    await settle(12);
    expect([E.songId, useTransport.getState().playing, now()]).toEqual([B, false, 0]);
  });

  it('a takeover before the LIVE computer\'s song was ready here: it plays once loaded, where the LIVE computer\'s would be', async () => {
    h.inbox([tp({ s: B, p: 5, pl: 1 })]);                          // (no follower frame ran: B is not this computer's yet)
    h.role({ role: 'live', epoch: 3, cause: 'quiet' });
    await settle(12);
    expect(E.songId).toBe(B);
    expect(useTransport.getState().playing).toBe(true);
    expect(now()).toBeCloseTo(5, 6);
  });
});
