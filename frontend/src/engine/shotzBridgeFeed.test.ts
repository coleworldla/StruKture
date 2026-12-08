import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** an analysis on activation waits here until the test lets it finish */
let analysisDone: ((a: Analysis) => void) | null = null;
let analysisFails: ((e: Error) => void) | null = null;
vi.mock('./analysis', async (orig) => ({ ...(await orig<typeof import('./analysis')>()), analyzeBuffer: () => new Promise<Analysis>((r, j) => { analysisDone = r; analysisFails = j; }) }));
/** the music output trails the engine by 42 ms while `audioOn` (the test has no AudioContext) */
let audioOn = false;
vi.mock('./clock', async (orig) => {
  const m = await orig<typeof import('./clock')>();
  return { ...m, hasAudio: () => audioOn || m.hasAudio(), heardPosAt: (w: number) => (audioOn ? m.now() - 0.042 : m.heardPosAt(w)) };
});

import { shotzShowState, shotzTransportState, startShotzFeed, resetShotzFeedForTest } from './shotzBridgeFeed';
import { startUnrealFeed, unrealTransportState } from './unrealFeed';
import { handleMcpRequest } from './mcp';
import { pause, play, resetPosition, seekTo, setBuffer, setRateV, togglePlay, useTransport } from './clock';
import { activateSong } from './songs';
import { noteSongSwitch, transportReading } from './transportReading';
import { E, setActiveSong, songDataFor } from './state';
import { markProjectDirty, useProject } from './projectStore';
import { registerAnalyzer, resetAnalyzers } from './analyzers';
import { useApp } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { logEntries } from '@/log/log';
import type { Analysis } from './analysis';
import type { ShotzShowPush, ShotzTransportPush } from './shotzBridgeProtocol';

/**
 * 0.51.0 the page's pusher to the SHOTZ BRIDGE: each change its own push, in order (never merged across actions), the
 * keep-alive, the song's id / sha256 / place in the set, a switch whose song never loads held as loading with
 * incoming.failed, the output latency, the show notice with per-song revs, the plugin's presence.
 */
interface Call { name: string; args: unknown[] }
let calls: Call[] = [];
let holdTransport = false;
let held: (() => void)[] = [];
function host(): void {
  const fn = (name: string, answer: (args: unknown[]) => unknown) => (...args: unknown[]) => { calls.push({ name, args }); return answer(args); };
  window.__JUCE__ = { backend: {
    emitEvent: vi.fn(), addEventListener: vi.fn(),
    shotzBridgeClock: fn('shotzBridgeClock', (a) => ({ monoSec: 7000 + Number(a[0]) / 1000 })),
    shotzBridgeTransport: fn('shotzBridgeTransport', () => (holdTransport ? new Promise<boolean>((r) => held.push(() => r(true))) : true)),
    shotzBridgeSetShow: fn('shotzBridgeSetShow', () => ({ ok: true, bytes: 1 })),
    shotzBridgeSetInfo: fn('shotzBridgeSetInfo', () => true),
    // the UNREAL BRIDGE's, for the parity test
    unrealBridgeClock: fn('unrealBridgeClock', (a) => ({ monoSec: 5000 + Number(a[0]) / 1000 })),
    unrealBridgeSetLanes: fn('unrealBridgeSetLanes', () => ({ ok: true, bytes: 1 })),
    unrealBridgeSetMoods: fn('unrealBridgeSetMoods', () => ({ ok: true, bytes: 1 })),
    unrealBridgeTransport: fn('unrealBridgeTransport', () => true),
  } };
}
const named = (name: string) => calls.filter((c) => c.name === name);
const pushes = () => named('shotzBridgeTransport').map((c) => c.args[0] as ShotzTransportPush);
const shows = () => named('shotzBridgeSetShow').map((c) => c.args[0] as ShotzShowPush);
const SHA_A = 'a'.repeat(64), SHA_B = 'b'.repeat(64);

function fakeAnalysis(dur = 200): Analysis {
  const n = 30;
  const flat = new Float32Array(n).fill(0.5);
  return { dur, sr: 44100, C: { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat }, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 400 } as unknown as Analysis;
}

let A = '', B = '';
let stop: (() => void) | null = null;
let stopUnreal: (() => void) | null = null;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  calls = []; holdTransport = false; held = []; audioOn = false;
  host();
  pause(); setRateV(100); seekTo(0);
  useTransport.setState({ loopOn: false, loopA: null, loopB: null, dur: 200 });
  useApp.setState({ songs: [], activeSong: 0 });
  const i = useApp.getState().addSong({ name: 'Glow', dur: 200, bpm: 120, nEv: 0, source: 'C:\\Music\\glow.wav', fingerprint: { sha256: SHA_A, size: 10, durationSec: 200 } });
  const j = useApp.getState().addSong({ name: 'Dark Water', dur: 210, bpm: 120, nEv: 0, source: 'C:\\Music\\dark.wav', fingerprint: { sha256: SHA_B, size: 10, durationSec: 210 } }, { activate: false });
  A = useApp.getState().songs[i].id; B = useApp.getState().songs[j].id;
  for (const id of [A, B]) { const d = songDataFor(id); d.analysis = fakeAnalysis(id === A ? 200 : 210); d.kfTracks = []; d.paramGroups = []; }
  setActiveSong(A);
  noteSongSwitch(A);                                                     // no switch left over from another test
  useApp.setState({ activeSong: i });
  resetAnalyzers();
});
afterEach(() => {
  stop?.(); stop = null;
  stopUnreal?.(); stopUnreal = null;
  resetShotzFeedForTest();
  pause();
  vi.useRealTimers();
  delete window.__JUCE__;
});
const start = async () => { stop = startShotzFeed(); await vi.advanceTimersByTimeAsync(0); };
/** the pushes one call made, once it is done */
const sent = async (fn: () => unknown) => { const n = pushes().length; await fn(); await vi.advanceTimersByTimeAsync(0); return pushes().slice(n); };

describe('startShotzFeed [0.51.0]', () => {
  it('maps the clock, says whether a SHOTZ plugin is there, sends the show, then the transport (start); idempotent', async () => {
    await start();
    expect(calls.slice(0, 4).map((c) => c.name)).toEqual(['shotzBridgeClock', 'shotzBridgeSetInfo', 'shotzBridgeSetShow', 'shotzBridgeTransport']);
    expect(named('shotzBridgeSetInfo')[0].args[0]).toEqual({ pluginPresent: false, pluginOn: false, project: expect.any(String) });
    expect(pushes()[0]).toMatchObject({ cause: 'start', pushSeq: 1, playing: false, positionSec: 0, switching: false, incoming: null,
      song: { id: A, name: 'Glow', sha256: SHA_A, setIndex: 1 }, outputLatencyMs: null });
    expect(pushes()[0].feedId).toMatch(/^[0-9a-f]{8,}$/);
    expect(pushes()[0].pageMonoSec).toBeUndefined();                     // the clock map was not back yet
    expect(startShotzFeed()).toBe(stop);
    seekTo(3);
    await vi.advanceTimersByTimeAsync(0);
    const p = pushes().at(-1)!;
    expect(p).toMatchObject({ cause: 'seek', pushSeq: 2, feedId: pushes()[0].feedId });
    expect(p.pageMonoSec).toBeCloseTo(performance.now() / 1000 + 7000, 6);
  });

  it('a page on a host without the bridge pushes nothing', async () => {
    window.__JUCE__ = { backend: { emitEvent: vi.fn(), addEventListener: vi.fn() } };
    calls = [];
    await start();
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toEqual([]);
  });

  it('a new feed is a new feedId, its pushSeq starting at 1 again', async () => {
    await start();
    const first = pushes()[0].feedId;
    stop!(); stop = null;
    calls = [];
    await start();
    expect(pushes()[0]).toMatchObject({ pushSeq: 1, cause: 'start' });
    expect(pushes()[0].feedId).not.toBe(first);
  });
});

describe('each change its own push (protocol 9) [0.51.0]', () => {
  it('play, pause, a seek while paused, a TEMPO step, stop and a cue-and-play: one push each, the state it leaves', async () => {
    await start();
    expect((await sent(() => play())).map((p) => [p.cause, p.playing])).toEqual([['play', true]]);
    await vi.advanceTimersByTimeAsync(400);
    // a seek while playing: pause() then play() in one call - one push, playing at the target, never a paused frame
    const seek = await sent(() => seekTo(42));
    expect(seek.map((p) => [p.cause, p.playing])).toEqual([['seek', true]]);
    expect(seek[0].positionSec).toBeCloseTo(42, 3);
    // a TEMPO step pauses, plays and moves the readout: one push at the new rate
    const tempo = await sent(() => setRateV(110));
    expect(tempo.map((p) => [p.playing, p.rate, p.rateV])).toEqual([[true, 1.1, 110]]);
    expect((await sent(() => pause())).map((p) => [p.cause, p.playing])).toEqual([['pause', false]]);
    const paused = await sent(() => seekTo(50));
    expect(paused.map((p) => [p.cause, p.playing, Math.round(p.positionSec)])).toEqual([['seek', false, 50]]);
    // Transport › Start (resetPosition, then togglePlay): one push, playing from 0 s
    const top = await sent(() => { resetPosition(); togglePlay(); });
    expect(top.map((p) => [p.playing, Math.round(p.positionSec * 1000)])).toEqual([[true, 0]]);
    // the MCP stop: one push, paused at 0 s
    const stopped = await sent(() => handleMcpRequest('tools/call', { name: 'transport', arguments: { action: 'stop' } }));
    expect(stopped.map((p) => [p.playing, p.positionSec])).toEqual([[false, 0]]);
    // a playhead placed and played in one call (DECK SYNC, TC FOLLOW, Lyrics ▶ PLAY)
    const cue = await sent(() => { seekTo(30); play(); });
    expect(cue.map((p) => [p.playing, Math.round(p.positionSec)])).toEqual([[true, 30]]);
  });

  it('a pause and a play made in two actions while a push is in flight are two pushes, in order, pushSeq rising by one; ticks never overtake a change', async () => {
    await start();
    play();
    await vi.advanceTimersByTimeAsync(400);
    holdTransport = true;
    await vi.advanceTimersByTimeAsync(300);                              // a keep-alive goes out and is held in flight
    const n = pushes().length;
    pause();
    await Promise.resolve();
    play();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(500);                              // ticks come due meanwhile
    expect(pushes().length).toBe(n);                                     // nothing overtakes the push in flight
    holdTransport = false;
    for (let k = 0; k < 10 && held.length; k++) { held.splice(0).forEach((r) => r()); await vi.advanceTimersByTimeAsync(0); }
    const after = pushes().slice(n);
    expect(after.slice(0, 2).map((p) => [p.cause, p.playing])).toEqual([['pause', false], ['play', true]]);
    const seqs = pushes().map((p) => p.pushSeq);
    expect(seqs).toEqual(seqs.map((_s, k) => k + 1));                    // rising by one, no gap, no repeat
    expect(after.slice(2).every((p) => p.cause === 'tick')).toBe(true);
    expect(after.length).toBeLessThanOrEqual(3);                         // the ticks waiting were latest-wins: one at most
  });

  it('the keep-alive: a push at least every 200 ms while playing, every second paused', async () => {
    await start();
    await vi.advanceTimersByTimeAsync(100);
    let n = pushes().length;
    await vi.advanceTimersByTimeAsync(3000);
    const paused = pushes().length - n;
    expect(paused).toBeGreaterThanOrEqual(2);
    expect(paused).toBeLessThanOrEqual(4);
    play();
    await vi.advanceTimersByTimeAsync(100);
    n = pushes().length;
    await vi.advanceTimersByTimeAsync(1000);
    const playing = pushes().slice(n);
    expect(playing.length).toBeGreaterThanOrEqual(5);
    const at = named('shotzBridgeTransport').length;
    expect(at).toBeGreaterThan(0);
  });

  it('names the song by id, sha256 and its place in the set; a song with no fingerprint has a null sha256', async () => {
    await start();
    setActiveSong(B);
    useApp.setState({ activeSong: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(pushes().at(-1)).toMatchObject({ cause: 'song', song: { id: B, name: 'Dark Water', sha256: SHA_B, setIndex: 2 } });
    useApp.getState().updateSong(1, { fingerprint: undefined });
    expect(shotzTransportState('tick').song).toEqual({ id: B, name: 'Dark Water', sha256: null, setIndex: 2 });
  });
});

describe('a song switch [0.51.0]', () => {
  const buffer = (dur: number) => ({ duration: dur, numberOfChannels: 1, length: dur * 44100, sampleRate: 44100 }) as unknown as AudioBuffer;
  function decoded(): void {
    songDataFor(A).buffer = buffer(200);
    songDataFor(B).buffer = buffer(210);
    for (const id of [A, B]) { const d = songDataFor(id); d.seeded = true; d.notes = []; }
    setBuffer(songDataFor(A).buffer);
    seekTo(150);
  }
  afterEach(() => { setBuffer(null); analysisDone = null; analysisFails = null; });

  it('a switch that loads: the old song held where it was with incoming named, then the new song at 0 s', async () => {
    songDataFor(B).analysis = null;
    decoded();
    await start();
    const n = pushes().length;
    const done = activateSong(1);
    await vi.advanceTimersByTimeAsync(400);
    const during = pushes().slice(n);
    expect(during.length).toBeGreaterThan(0);
    for (const p of during) expect(p).toMatchObject({ switching: true, playing: false, positionSec: 150, song: { id: A }, incoming: { id: B, name: 'Dark Water', sha256: SHA_B, failed: false } });
    analysisDone!(fakeAnalysis(210));
    await done;
    await vi.advanceTimersByTimeAsync(0);
    expect(pushes().at(-1)).toMatchObject({ switching: false, incoming: null, song: { id: B }, positionSec: 0, durationSec: 210 });
  });

  it('a switch whose song never loads: every push after it names that song as incoming with failed, the switch on, never the old song as playing or paused - until the next activation; the LOG says it once', async () => {
    songDataFor(B).analysis = null;
    decoded();
    await start();
    const lines = () => logEntries().filter((e) => e.src === 'shotz').map((e) => e.msg);
    const before = lines().length;
    const done = activateSong(1);
    await vi.advanceTimersByTimeAsync(200);
    analysisFails!(new Error('the band render failed'));
    await done;
    expect(E.songId).toBe(A);                                            // the engine kept Glow
    expect(transportReading()).toMatchObject({ switching: false, songId: A });   // the reading names the engine's song again …
    const n = pushes().length;
    seekTo(20);                                                          // the operator scrubs Dark Water's audio in the clock
    await vi.advanceTimersByTimeAsync(2500);                             // ticks and keep-alives
    const after = pushes().slice(n);
    expect(after.length).toBeGreaterThan(2);
    for (const p of after) expect(p).toMatchObject({ switching: true, playing: false, incoming: { id: B, failed: true } });   // … SHOTZ is told loading
    for (const p of after) expect(p.song?.id ?? A).toBe(A);
    expect(lines().slice(before)).toEqual(['SHOTZ BRIDGE — “Dark Water” did not load: SHOTZ is told it is still loading, so it holds until another song is picked or “Dark Water” is activated again']);
    noteSongSwitch(A);                                                   // the next activation (Glow again)
    await vi.advanceTimersByTimeAsync(TICK * 2);
    expect(pushes().at(-1)).toMatchObject({ switching: false, incoming: null, song: { id: A } });
  });
});
const TICK = 50;

describe('the same transport as the UNREAL BRIDGE\'s push [0.51.0]', () => {
  const same = (cause: 'tick' | 'seek' | 'loop' | 'song') => {
    const s = shotzTransportState(cause), u = unrealTransportState(cause);
    return [s.positionSec, s.holdSec ?? 0, s.playing, s.rate, s.song?.id ?? null, u.positionSec, u.holdSec ?? 0, u.playing, u.rate, u.song?.id ?? null];
  };
  const pairs = (v: unknown[]) => [v.slice(0, 5), v.slice(5)];

  it('paused, playing, after a seek, a loop, a switch that loads: positionSec, holdSec, playing, rate and song as unrealTransportState gives them', async () => {
    await start();
    stopUnreal = startUnrealFeed();
    await vi.advanceTimersByTimeAsync(0);
    const check = (cause: 'tick' | 'seek' | 'loop' | 'song') => { const [s, u] = pairs(same(cause)); expect(s[0]).toBeCloseTo(u[0] as number, 6); expect(s.slice(1)).toEqual(u.slice(1)); };
    check('tick');
    play(); await vi.advanceTimersByTimeAsync(300); check('tick');
    seekTo(80); await vi.advanceTimersByTimeAsync(0); check('seek');
    useTransport.setState({ loopOn: true, loopA: 80, loopB: 90 }); await vi.advanceTimersByTimeAsync(0); check('loop');
    pause(); await vi.advanceTimersByTimeAsync(100);
    noteSongSwitch(B);                                                   // a switch under way: both hold the old song where it was
    resetPosition();
    await vi.advanceTimersByTimeAsync(TICK);
    check('song');
    setActiveSong(B);
    useApp.setState({ activeSong: 1 });
    await vi.advanceTimersByTimeAsync(TICK);
    check('song');
  });
});

describe('the output latency [0.51.0]', () => {
  it('null until measured; the engine position minus the heard one while playing with audio, over the last second; kept while paused', async () => {
    await start();
    expect(pushes().at(-1)!.outputLatencyMs).toBeNull();
    audioOn = true;
    play();
    await vi.advanceTimersByTimeAsync(600);
    expect(pushes().at(-1)!.outputLatencyMs).toBeCloseTo(42, 1);
    pause();
    await vi.advanceTimersByTimeAsync(1500);
    expect(pushes().at(-1)!.outputLatencyMs).toBeCloseTo(42, 1);
  });
});

describe('the show notice [0.51.0]', () => {
  it('the set list in order with ids, sha256, TC offsets and the TIMECODE settings; debounced 250 ms; the active song\'s rev rises on its own edits only', async () => {
    useProject.setState({ name: 'Tour 26', path: 'D:/Shows/Tour 26.struk', dirty: false, savedAt: 1793628130000 });
    useApp.getState().updateSong(1, { tcOffset: '01:00:00:00' });
    await start();
    expect(shows()[0]).toMatchObject({ name: 'Tour 26', path: 'D:/Shows/Tour 26.struk', dirty: false, savedAtMs: 1793628130000, active: A,
      tcStop: expect.stringMatching(/^(hold|silent)$/), tcLeadMs: expect.any(Number) });
    expect(shows()[0].songs).toEqual([
      { id: A, sha256: SHA_A, name: 'Glow', durationSec: 200, tcOffset: expect.any(String), tcOffsetSec: expect.any(Number), rev: 0 },
      { id: B, sha256: SHA_B, name: 'Dark Water', durationSec: 210, tcOffset: '01:00:00:00', tcOffsetSec: 3600, rev: 0 },
    ]);
    const fps = useSettings.getState().set.fps;
    expect(shows()[0]).toMatchObject({ fps: expect.any(String), fpsRational: expect.any(Array), df: fps === '29.97 DF' });
    const n = shows().length;
    markProjectDirty('song');
    markProjectDirty('song');
    await vi.advanceTimersByTimeAsync(100);
    expect(shows().length).toBe(n);                                      // debounced
    await vi.advanceTimersByTimeAsync(300);
    expect(shows().length).toBe(n + 1);
    expect(shows().at(-1)!.songs.map((s) => s.rev)).toEqual([2, 0]);
    expect(shows().at(-1)!.dirty).toBe(true);
    markProjectDirty('project');                                         // a project mark is no song's own work
    await vi.advanceTimersByTimeAsync(400);
    expect(shotzShowState().songs.map((s) => s.rev)).toEqual([2, 0]);
  });

  it('a set list over 500 songs is cut to the first 500, said truncated', () => {
    const many = Array.from({ length: 502 }, (_v, k) => ({ id: `song_${k}`, name: `Song ${k}`, dur: 100, bpm: 120, nEv: 0, source: '', tcOffset: '00:00:00:00', jobs: useApp.getState().songs[0].jobs }));
    useApp.setState({ songs: many as never });
    const s = shotzShowState();
    expect(s.songs.length).toBe(500);
    expect(s.truncated).toBe(true);
  });
});

describe('the SHOTZ plugin\'s presence [0.51.0]', () => {
  it('checked once a second, pushed on a change only; nothing else of the plugin is read', async () => {
    await start();
    const info = () => named('shotzBridgeSetInfo').map((c) => c.args[0] as { pluginPresent: boolean; pluginOn: boolean });
    expect(info()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(info()).toHaveLength(1);
    let on = false;
    registerAnalyzer({ id: 'shotz', slug: 'shotz', name: 'SHOTZ', enabled: () => on, lanes: () => [], status: () => ({ text: '', fg: '' }), capture: false });
    await vi.advanceTimersByTimeAsync(1000);
    expect(info().at(-1)).toMatchObject({ pluginPresent: true, pluginOn: false });
    on = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(info().at(-1)).toMatchObject({ pluginPresent: true, pluginOn: true });
    expect(info()).toHaveLength(3);
  });
});
