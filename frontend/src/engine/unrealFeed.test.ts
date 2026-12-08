import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** whether ROUTING streams, besides the transport playing (the test flips it) */
let streamingOn = false;
vi.mock('./routing', async (orig) => ({ ...(await orig<typeof import('./routing')>()), routingStreaming: (playing: boolean) => playing || streamingOn }));
/** an analysis on activation waits here until the test lets it finish */
let analysisDone: ((a: Analysis) => void) | null = null;
let analysisFails: ((e: Error) => void) | null = null;
vi.mock('./analysis', async (orig) => ({ ...(await orig<typeof import('./analysis')>()), analyzeBuffer: () => new Promise<Analysis>((r, j) => { analysisDone = r; analysisFails = j; }) }));

import { flushUnrealFeed, startUnrealFeed, unrealTransportState, TRANSPORT_TICK_MS } from './unrealFeed';
import { moodsBodyFor } from './lanesFeedSource';
import { now, pause, play, resetPosition, scrubEnd, scrubMove, scrubStart, seekTo, setBuffer, setRateLive, setRateV, togglePlay, useTransport } from './clock';
import { handleMcpRequest } from './mcp';
import { noteSongSwitch, transportReading } from './transportReading';
import { activateSong } from './songs';
import { E, setActiveSong, songDataFor, type KfPoint, type KfTrack } from './state';
import { bumpKeyframes } from './keyframes';
import { setMoodWeight, useMoods, type Mood } from './moods';
import { useApp } from '@/store/app';
import { logEntries } from '@/log/log';
import type { Analysis } from './analysis';
import type { UnrealTransportPush } from './unrealProtocol';

/**
 * 0.41.0 the page's one pusher to the UNREAL BRIDGE: the transport (the again fix, scrubs, DECK SYNC rates, ROUTING
 * streaming), the keys bodies (debounced, never for a fader), the moods message, flushUnrealFeed for BAKE.
 */
const STATUS = JSON.parse(readFileSync(resolve(process.cwd(), '..', 'scripts', 'tests', 'unreal_bridge_status.json'), 'utf8'));
const realNow = performance.now.bind(performance);

interface Call { name: string; args: unknown[] }
let calls: Call[] = [];
let holdTransport = false;
let held: (() => void)[] = [];
let lanesResult: (args: unknown[]) => unknown = () => ({ ok: true, bytes: 1 });
function host(): void {
  const fn = (name: string, answer: (args: unknown[]) => unknown) => (...args: unknown[]) => { calls.push({ name, args }); return answer(args); };
  window.__JUCE__ = { backend: {
    emitEvent: vi.fn(), addEventListener: vi.fn(),
    unrealBridgeClock: fn('unrealBridgeClock', (a) => ({ monoSec: 5000 + Number(a[0]) / 1000 })),
    unrealBridgeSetLanes: fn('unrealBridgeSetLanes', (a) => lanesResult(a)),
    unrealBridgeSetMoods: fn('unrealBridgeSetMoods', () => ({ ok: true, bytes: 1 })),
    unrealBridgeTransport: fn('unrealBridgeTransport', () => (holdTransport ? new Promise<boolean>((r) => held.push(() => r(true))) : true)),
    unrealBridgeStatus: fn('unrealBridgeStatus', () => STATUS),
  } };
}
const named = (name: string) => calls.filter((c) => c.name === name);
const pushes = () => named('unrealBridgeTransport').map((c) => c.args[0] as UnrealTransportPush);

function fakeAnalysis(dur = 200): Analysis {
  const n = 30;
  const flat = new Float32Array(n).fill(0.5);
  return { dur, sr: 44100, C: { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat }, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 400 } as unknown as Analysis;
}
const lane = (id: string, name: string, keys: KfPoint[]): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: true, keys });
const mood = (o: Partial<Mood> = {}): Mood => ({ id: 'moodA', name: 'Chaos', color: '#ff8a3d', weight: 0.2, mods: {}, ...o });

let A = '', B = '';
let stop: (() => void) | null = null;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  calls = []; holdTransport = false; held = []; streamingOn = false;
  lanesResult = () => ({ ok: true, bytes: 1 });
  host();
  pause(); setRateV(100); seekTo(0);
  useTransport.setState({ loopOn: false, loopA: null, loopB: null, dur: 200 });
  useApp.setState({ songs: [], activeSong: 0 });
  useMoods.setState({ moods: [] });
  const i = useApp.getState().addSong({ name: 'Glow', dur: 200, bpm: 120, nEv: 0, source: 'C:\\Music\\glow.wav' });
  const j = useApp.getState().addSong({ name: 'Dark Water', dur: 200, bpm: 120, nEv: 0, source: 'C:\\Music\\dark.wav' }, { activate: false });
  A = useApp.getState().songs[i].id; B = useApp.getState().songs[j].id;
  songDataFor(A).analysis = fakeAnalysis();
  songDataFor(A).kfTracks = [lane('kt1', 'Beam', [[0, 0], [8, 1]])];
  songDataFor(A).paramGroups = [];
  songDataFor(B).analysis = fakeAnalysis();
  songDataFor(B).kfTracks = [lane('kb1', 'Strobe', [[0, 1], [4, 0]])];
  songDataFor(B).paramGroups = [];
  setActiveSong(A);
  useApp.setState({ activeSong: i });
});
afterEach(() => {
  stop?.(); stop = null;
  pause();
  vi.useRealTimers();
  delete window.__JUCE__;
});
const start = async () => { stop = startUnrealFeed(); await vi.advanceTimersByTimeAsync(0); };

describe('startUnrealFeed [0.41.0]', () => {
  it('maps the clock, then pushes the keys body, the moods and the transport (start), in that order', async () => {
    await start();
    expect(calls.slice(0, 4).map((c) => c.name)).toEqual(['unrealBridgeClock', 'unrealBridgeSetLanes', 'unrealBridgeSetMoods', 'unrealBridgeTransport']);
    const lanes = named('unrealBridgeSetLanes')[0].args;
    expect(lanes.slice(2)).toEqual([A, 'keys']);
    expect(JSON.parse(String(lanes[0]))).toMatchObject({ kind: 'keys', version: lanes[1], song: { id: A } });
    expect(named('unrealBridgeSetMoods')[0].args).toEqual(['[]', expect.stringMatching(/^m[0-9a-f]{8}$/), A, lanes[1]]);
    expect(pushes()[0]).toMatchObject({ cause: 'start', playing: false, positionSec: 0, song: { id: A, name: 'Glow' }, streaming: false });
    expect(pushes()[0].pageMonoSec).toBeUndefined();                     // the clock map was not back yet
    expect(startUnrealFeed()).toBe(stop);                                 // idempotent
    // the next pushes carry the page's time on StruKture's steady clock (a change goes once the call that made it is done)
    seekTo(3);
    await Promise.resolve();
    const p = pushes().at(-1)!;
    expect(p.cause).toBe('seek');
    expect(p.pageMonoSec).toBeCloseTo(performance.now() / 1000 + 5000, 6);
  });

  it('a page on a host without the bridge pushes nothing', async () => {
    window.__JUCE__ = { backend: { emitEvent: vi.fn(), addEventListener: vi.fn() } };
    calls = [];
    await start();
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toEqual([]);
    await expect(flushUnrealFeed()).rejects.toThrow(/older build/);
  });
});

describe('the lanes [0.41.0]', () => {
  it('two edits within 100 ms are one push; a version the bridge has is none', async () => {
    await start();
    const before = named('unrealBridgeSetLanes').length;
    E.kfTracks[0].keys = [[0, 0.1], [8, 1]]; bumpKeyframes();
    await vi.advanceTimersByTimeAsync(40);
    E.kfTracks[0].keys = [[0, 0.2], [8, 1]]; bumpKeyframes();
    await vi.advanceTimersByTimeAsync(100);
    expect(named('unrealBridgeSetLanes')).toHaveLength(before + 1);
    expect(JSON.parse(String(named('unrealBridgeSetLanes').at(-1)!.args[0])).lanes[0].keys[0]).toEqual([0, 0.2, 'smooth']);
    bumpKeyframes();                                                      // nothing changed in the lanes
    await vi.advanceTimersByTimeAsync(200);
    expect(named('unrealBridgeSetLanes')).toHaveLength(before + 1);
  });

  it('an active-song change pushes its lanes at once, before the transport says song', async () => {
    await start();
    const n = calls.length;
    setActiveSong(B);
    useApp.setState({ activeSong: 1 });
    const after = calls.slice(n).map((c) => c.name);
    expect(after.indexOf('unrealBridgeSetLanes')).toBeGreaterThanOrEqual(0);
    expect(named('unrealBridgeSetLanes').at(-1)!.args.slice(2)).toEqual([B, 'keys']);
    expect(after.indexOf('unrealBridgeSetLanes')).toBeLessThan(after.indexOf('unrealBridgeTransport'));
    expect(pushes().at(-1)).toMatchObject({ cause: 'song', song: { id: B, name: 'Dark Water' } });
  });

  it('lanes over 4 MB are not handed over: Unreal plays the song\'s last lanes it was given, the LOG says so once', async () => {
    await start();
    const pushed = named('unrealBridgeSetLanes').length;
    const big = () => logEntries().filter((e) => e.src === 'unreal' && e.msg === 'UNREAL BRIDGE — the lanes of “Glow” are over 4 MB as JSON, so they do not go to Unreal — Unreal plays the last lanes of “Glow” it was given: fewer keys or fewer lanes');
    const before = big().length;
    E.kfTracks[0].keys = Array.from({ length: 200000 }, (_v, i) => [i * 0.001, (i % 1000) / 1000, 'smooth'] as KfPoint);
    bumpKeyframes();
    await vi.advanceTimersByTimeAsync(150);
    bumpKeyframes();
    await vi.advanceTimersByTimeAsync(600);
    expect(named('unrealBridgeSetLanes')).toHaveLength(pushed);
    expect(big()).toHaveLength(before + 1);
    E.kfTracks[0].keys = [[0, 0], [8, 1]];
    bumpKeyframes();
    await vi.advanceTimersByTimeAsync(600);
    expect(named('unrealBridgeSetLanes')).toHaveLength(pushed);         // back to the lanes the bridge has: nothing to send
  });

  it('a song whose lanes are over 4 MB: the transport goes on to it and Unreal holds its last pose through it — the LOG says so', async () => {
    songDataFor(B).kfTracks = [lane('kb1', 'Strobe', Array.from({ length: 200000 }, (_v, i) => [i * 0.001, (i % 1000) / 1000, 'smooth'] as KfPoint))];
    const held = () => logEntries().filter((e) => e.src === 'unreal' && e.msg === 'UNREAL BRIDGE — the lanes of “Dark Water” are over 4 MB as JSON, so they do not go to Unreal — Unreal holds its last pose while “Dark Water” is the song: fewer keys or fewer lanes');
    const before = held().length;
    await start();
    const pushed = named('unrealBridgeSetLanes').length;
    setActiveSong(B);
    useApp.setState({ activeSong: 1 });
    expect(named('unrealBridgeSetLanes')).toHaveLength(pushed);         // the bridge keeps Glow's body …
    expect(pushes().at(-1)).toMatchObject({ cause: 'song', song: { id: B } });   // … under Dark Water's transport: a keys body plays only under its own song
    expect(held()).toHaveLength(before + 1);
  });

  it('a rejected push says so once and goes again on the next change', async () => {
    lanesResult = () => Promise.reject(new Error('the host is busy'));
    const warns = () => logEntries().filter((e) => e.src === 'unreal' && e.msg.startsWith('UNREAL BRIDGE — the lanes could not be handed to the bridge'));
    const before = warns().length;
    await start();
    await vi.advanceTimersByTimeAsync(0);
    expect(warns()).toHaveLength(before + 1);
    expect(warns().at(-1)!.msg).toBe('UNREAL BRIDGE — the lanes could not be handed to the bridge (the host is busy); Unreal keeps the last lanes it had');
    lanesResult = () => ({ ok: true, bytes: 1 });
    const pushed = named('unrealBridgeSetLanes').length;
    bumpKeyframes();                                                      // the same lanes: the version the bridge never took goes again
    await vi.advanceTimersByTimeAsync(150);
    expect(named('unrealBridgeSetLanes')).toHaveLength(pushed + 1);
    expect(warns()).toHaveLength(before + 1);
  });
});

describe('the moods [0.41.0]', () => {
  it('a fader ride of 20 moves over 300 ms: at most 4 small moods messages, no lanes body, every build quick', async () => {
    // 64 lanes × 500 keys, a mood that clamps
    songDataFor(A).kfTracks = Array.from({ length: 64 }, (_v, n) => lane(`k${n}`, `Lane ${n}`, Array.from({ length: 500 }, (_w, i) => [i, (i + n) % 2] as KfPoint)));
    setActiveSong(null); setActiveSong(A);
    useMoods.setState({ moods: [mood({ mods: Object.fromEntries(Array.from({ length: 64 }, (_v, n) => [`name:lane ${n}`, { gain: 2, offset: 0, invert: false }])) })] });
    await start();
    const lanes0 = named('unrealBridgeSetLanes').length, moods0 = named('unrealBridgeSetMoods').length;
    for (let k = 0; k < 20; k++) {
      setMoodWeight('moodA', 0.2 + k * 0.03);
      await vi.advanceTimersByTimeAsync(15);
    }
    await vi.advanceTimersByTimeAsync(150);
    const moods = named('unrealBridgeSetMoods').slice(moods0);
    expect(moods.length).toBeGreaterThan(0);
    expect(moods.length).toBeLessThanOrEqual(4);
    expect(named('unrealBridgeSetLanes')).toHaveLength(lanes0);
    for (const m of moods) expect(String(m.args[0]).length).toBeLessThan(64 * 1024);
    expect(JSON.parse(String(moods.at(-1)!.args[0]))[0].weight).toBeCloseTo(0.2 + 19 * 0.03, 9);
    for (let k = 0; k < 5; k++) {
      setMoodWeight('moodA', 0.5 + k * 0.01);
      const t0 = realNow();
      moodsBodyFor(A);
      expect(realNow() - t0).toBeLessThan(20);
    }
  });
});

describe('the transport [0.41.0]', () => {
  it('a seek while playing is one push, playing at the target: its pause() never goes out as a paused frame', async () => {
    await start();
    play();
    await vi.advanceTimersByTimeAsync(400);
    const n = pushes().length;
    seekTo(42);                                                           // pause() then play(): two store changes in one call
    await vi.advanceTimersByTimeAsync(0);
    expect(pushes().slice(n).map((p) => [p.cause, p.playing])).toEqual([['seek', true]]);
    expect(pushes()[n].positionSec).toBeCloseTo(42, 3);
  });

  it('every page path that moves the playhead and plays in one call is one push, playing, at the target — never a paused frame between (V2)', async () => {
    await start();
    play();
    await vi.advanceTimersByTimeAsync(400);
    const sent = async (fn: () => unknown) => { const n = pushes().length; await fn(); await vi.advanceTimersByTimeAsync(0); return pushes().slice(n); };
    // the MCP transport tool's seek, while playing
    const mcp = await sent(() => handleMcpRequest('tools/call', { name: 'transport', arguments: { action: 'seek', t: 42 } }));
    expect(mcp.map((p) => [p.cause, p.playing])).toEqual([['seek', true]]);
    expect(mcp[0].positionSec).toBeCloseTo(42, 3);
    // Transport › Start (commands.ts: resetPosition, then togglePlay) — it went out as a paused frame at 0 s first
    const top = await sent(() => { resetPosition(); togglePlay(); });
    expect(top.map((p) => [p.cause, p.playing])).toEqual([['seek', true]]);
    expect(top[0].positionSec).toBeCloseTo(0, 3);
    // a TEMPO step pauses, plays and moves the readout: one push
    const tempo = await sent(() => setRateV(110));
    expect(tempo.map((p) => [p.cause, p.playing, p.rate])).toEqual([['seek', true, 1.1]]);
    // the MCP tool's stop: one push, paused at 0 s
    const stopped = await sent(() => handleMcpRequest('tools/call', { name: 'transport', arguments: { action: 'stop' } }));
    expect(stopped.map((p) => [p.cause, p.playing, p.positionSec])).toEqual([['seek', false, 0]]);
    // from pause, a playhead placed and played in one call (DECK SYNC and TC FOLLOW starting to follow, Lyrics ▶ PLAY):
    // it went out as a paused frame at the target, then the play
    const cue = await sent(() => { seekTo(30); play(); });
    expect(cue.map((p) => [p.cause, p.playing])).toEqual([['seek', true]]);
    expect(cue[0].positionSec).toBeCloseTo(30, 3);
  });

  it('a scrub of a playing transport pauses at its target, never at the old position, and plays on from there (V2)', async () => {
    await start();
    play();
    await vi.advanceTimersByTimeAsync(400);
    const n = pushes().length;
    const el = document.createElement('div');
    scrubStart({ currentTarget: el, clientX: 120, pointerId: 1 } as unknown as PointerEvent, (px) => px / 10);
    await vi.advanceTimersByTimeAsync(0);
    expect(pushes().slice(n).map((p) => [p.cause, p.playing, p.positionSec])).toEqual([['seek', false, 12]]);
    scrubEnd();
    await vi.advanceTimersByTimeAsync(0);
    expect(pushes().slice(n + 1).map((p) => [p.cause, p.playing])).toEqual([['play', true]]);
    expect(pushes().at(-1)!.positionSec).toBeCloseTo(12, 3);
  });

  it('a play while the pause push is still in flight goes right after it (the again fix)', async () => {
    await start();
    play();
    await vi.advanceTimersByTimeAsync(400);
    holdTransport = true;
    const n = pushes().length;
    pause();
    await Promise.resolve();                                              // the pause goes once the call that made it is done
    expect(pushes().slice(n).map((p) => p.cause)).toEqual(['pause']);
    play();                                                               // waits behind the push in flight
    expect(pushes().slice(n).map((p) => p.cause)).toEqual(['pause']);
    holdTransport = false;
    held.splice(0).forEach((r) => r());
    await vi.advanceTimersByTimeAsync(0);
    expect(pushes()[n + 1]).toMatchObject({ cause: 'play', playing: true });
  });

  it('a scrub while paused (the clock moved without a store change) goes out within a tick', async () => {
    await start();
    const el = document.createElement('div');
    scrubStart({ currentTarget: el, clientX: 10, pointerId: 1 } as unknown as PointerEvent, (px) => px / 10);
    await vi.advanceTimersByTimeAsync(TRANSPORT_TICK_MS);
    const n = pushes().length;
    scrubMove({ clientX: 30 } as PointerEvent);
    await vi.advanceTimersByTimeAsync(TRANSPORT_TICK_MS);
    expect(pushes().slice(n)[0]).toMatchObject({ cause: 'scrub', playing: false, positionSec: 3 });
  });

  it('a DECK SYNC rate under 0.5 % (no TEMPO step) goes out as the exact rate', async () => {
    await start();
    play();
    await vi.advanceTimersByTimeAsync(100);
    const n = pushes().length;
    setRateLive(1.002);
    expect(useTransport.getState().rateV).toBe(100);
    await vi.advanceTimersByTimeAsync(TRANSPORT_TICK_MS);
    expect(pushes().slice(n)[0]).toMatchObject({ cause: 'rate', rate: 1.002 });
  });

  it('a song playing with no decoded audio pushes the engine position', async () => {
    await start();
    play();
    await vi.advanceTimersByTimeAsync(600);
    const p = pushes().at(-1)!;
    expect(p.playing).toBe(true);
    expect(Math.abs(p.positionSec - now())).toBeLessThan(0.6);
    expect(unrealTransportState('tick').positionSec).toBe(now());
  });

  it('ROUTING starting to stream is a push of its own; a paused transport says so once a second', async () => {
    await start();
    await vi.advanceTimersByTimeAsync(TRANSPORT_TICK_MS);
    const n = pushes().length;
    streamingOn = true;
    await vi.advanceTimersByTimeAsync(TRANSPORT_TICK_MS);
    expect(pushes().slice(n)[0]).toMatchObject({ cause: 'streaming', streaming: true });
    const m = pushes().length;
    await vi.advanceTimersByTimeAsync(2050);
    expect(pushes().length - m).toBe(2);
    expect(pushes().at(-1)!.cause).toBe('tick');
  });

  it('a loop: on with both ends it is sent, with one end missing it is off', async () => {
    useTransport.setState({ loopOn: true, loopA: 4, loopB: null });
    expect(unrealTransportState('loop')).toMatchObject({ loopEnabled: false, loopStartSec: 0, loopEndSec: 200 });
    useTransport.setState({ loopB: 12 });
    expect(unrealTransportState('loop')).toMatchObject({ loopEnabled: true, loopStartSec: 4, loopEndSec: 12 });
    await start();
    useTransport.setState({ loopA: 6 });
    await Promise.resolve();
    expect(pushes().at(-1)).toMatchObject({ cause: 'loop', loopEnabled: true, loopStartSec: 6 });
  });
});

describe('a song switch [0.41.0]', () => {
  const buffer = (dur: number) => ({ duration: dur, numberOfChannels: 1, length: dur * 44100, sampleRate: 44100 }) as unknown as AudioBuffer;
  /** both songs decoded, Glow in the clock paused at 150 s */
  function decoded(): void {
    songDataFor(A).buffer = buffer(200);
    songDataFor(B).buffer = buffer(210);
    for (const id of [A, B]) { const d = songDataFor(id); d.seeded = true; d.notes = []; }
    setBuffer(songDataFor(A).buffer);
    seekTo(150);
  }
  afterEach(() => { setBuffer(null); analysisDone = null; analysisFails = null; });

  it('while playing: the pause goes out where the old song was, and every push after it holds there until the next song is in', async () => {
    await start();
    play();
    await vi.advanceTimersByTimeAsync(1000);
    const at = now();
    const n = pushes().length;
    noteSongSwitch(B);                                                    // what activateSong does: the clock is Dark Water's from here
    resetPosition();
    useTransport.setState({ dur: 210 });
    useApp.setState({ activeSong: 1 });
    await vi.advanceTimersByTimeAsync(1500);
    const during = pushes().slice(n);
    // resetPosition pauses and moves to 0 s in one call: that is one push (a pause waits for the rest of its call), the
    // move's — paused, held where the old song was
    expect(during[0]).toMatchObject({ cause: 'seek', playing: false, song: { id: A }, durationSec: 200 });
    expect(during[0].positionSec).toBeCloseTo(at, 3);
    for (const p of during) expect(p).toMatchObject({ playing: false, song: { id: A }, positionSec: during[0].positionSec, durationSec: 200 });
    expect(transportReading()).toMatchObject({ switching: true, songId: B, positionSec: 0, durationSec: 210 });
    setActiveSong(B);                                                     // the engine takes Dark Water: the switch is over
    useApp.getState().updateSong(1, { dur: 210 });
    expect(transportReading().switching).toBe(false);
    expect(pushes().at(-1)).toMatchObject({ cause: 'song', song: { id: B }, playing: false, positionSec: 0, durationSec: 210 });
  });

  it('activating the next song while paused: the old song where it was, then its lanes, then the next song at 0 s — never the old song at 0 s', async () => {
    songDataFor(B).analysis = fakeAnalysis(210);
    decoded();
    await start();
    const n = calls.length;
    await activateSong(1);
    await vi.advanceTimersByTimeAsync(TRANSPORT_TICK_MS);
    const after = calls.slice(n);
    const sent = after.filter((c) => c.name === 'unrealBridgeTransport').map((c) => c.args[0] as UnrealTransportPush);
    for (const p of sent) {
      if (p.song?.id === A) expect([p.positionSec, p.durationSec, p.playing]).toEqual([150, 200, false]);
      else expect(p).toMatchObject({ song: { id: B }, positionSec: 0, durationSec: 210, playing: false });
    }
    expect(sent.at(-1)).toMatchObject({ song: { id: B } });
    const lanesB = after.findIndex((c) => c.name === 'unrealBridgeSetLanes' && c.args[2] === B);
    const firstB = after.findIndex((c) => c.name === 'unrealBridgeTransport' && (c.args[0] as UnrealTransportPush).song?.id === B);
    expect(lanesB).toBeGreaterThanOrEqual(0);
    expect(lanesB).toBeLessThan(firstB);
  });

  it('a song analysed on activation: every push holds the old song where it was for the whole analysis, the reading names the next song', async () => {
    songDataFor(B).analysis = null;
    decoded();
    await start();
    const n = pushes().length;
    const done = activateSong(1);
    await vi.advanceTimersByTimeAsync(2500);                              // the analysis runs: 50 ticks, keep-alives
    expect(analysisDone).not.toBeNull();
    const during = pushes().slice(n);
    expect(during.length).toBeGreaterThan(0);
    for (const p of during) expect(p).toMatchObject({ song: { id: A }, positionSec: 150, durationSec: 200, playing: false });
    expect(transportReading()).toMatchObject({ switching: true, songId: B, songName: 'Dark Water', positionSec: 0, durationSec: 210 });
    analysisDone!(fakeAnalysis(210));
    await done;
    expect(transportReading()).toMatchObject({ switching: false, songId: B });
    expect(pushes().at(-1)).toMatchObject({ cause: 'song', song: { id: B }, positionSec: 0, durationSec: 210 });
  });

  it('a song whose analysis fails ends the switch: the reading names the engine\'s song again and Unreal follows what StruKture sends — the LOG says it held and why it follows again (W12)', async () => {
    songDataFor(B).analysis = null;
    decoded();
    await start();
    const lines = () => logEntries().filter((e) => e.src === 'unreal').map((e) => e.msg);
    const before = lines().length;
    const done = activateSong(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(transportReading()).toMatchObject({ switching: true, songId: B });
    expect(pushes().at(-1)).toMatchObject({ song: { id: A }, positionSec: 150, playing: false });
    analysisFails!(new Error('the band render failed'));
    await done;
    expect(E.songId).toBe(A);                                            // the engine kept Glow's lanes
    expect(transportReading()).toMatchObject({ switching: false, songId: A, positionSec: 0 });
    await vi.advanceTimersByTimeAsync(TRANSPORT_TICK_MS);
    // what StruKture sends (Glow's lanes at the clock's 0 s), no longer Glow held at 150 s for good
    expect(pushes().at(-1)).toMatchObject({ song: { id: A }, positionSec: 0, durationSec: 210, playing: false });
    expect(lines().slice(before)).toEqual([
      'UNREAL BRIDGE — Unreal holds its last pose (“Glow” at 150.0 s) while “Dark Water” loads',
      'UNREAL BRIDGE — “Dark Water” did not load, so Unreal follows StruKture again: the lanes of “Glow”',
    ]);
  });

  it('a switch the operator replaces before its song loads (Glow picked again while Dark Water is analysed) is no "did not load" — nor is that analysis ending later (X4)', async () => {
    songDataFor(B).analysis = null;
    decoded();
    await start();
    const lines = () => logEntries().filter((e) => e.src === 'unreal').map((e) => e.msg);
    const before = lines().length;
    const loadingB = activateSong(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(transportReading()).toMatchObject({ switching: true, songId: B });
    await activateSong(0);                                                // the operator moves on: the switch is over, Dark Water did not fail
    expect(transportReading()).toMatchObject({ switching: false, songId: A });
    await vi.advanceTimersByTimeAsync(1000);
    analysisFails!(new Error('the band render failed'));                  // Dark Water's own activation ends later: it ends no switch
    await loadingB;
    await vi.advanceTimersByTimeAsync(1000);
    expect(lines().slice(before)).toEqual(['UNREAL BRIDGE — Unreal holds its last pose (“Glow” at 150.0 s) while “Dark Water” loads']);
  });

  it('a song activated again (a re-analysis) is no switch: the reset to 0 s is that song\'s own', async () => {
    noteSongSwitch(A);
    expect(transportReading().switching).toBe(false);
    await start();
    seekTo(12);
    await vi.advanceTimersByTimeAsync(0);
    const n = pushes().length;
    resetPosition();
    await vi.advanceTimersByTimeAsync(0);
    expect(pushes().slice(n)[0]).toMatchObject({ cause: 'seek', song: { id: A }, positionSec: 0 });
  });
});

describe('flushUnrealFeed [0.41.0]', () => {
  it('with baked: the keys body, the moods and then the baked body, resolving with the baked version and its feed', async () => {
    useMoods.setState({ moods: [mood({ weight: 0.5, mods: { 'name:beam': { gain: 0.5, offset: 0, invert: false } } })] });
    const r = await flushUnrealFeed({ baked: true });
    expect(calls.map((c) => c.name)).toEqual(['unrealBridgeSetLanes', 'unrealBridgeSetMoods', 'unrealBridgeSetLanes']);
    const baked = named('unrealBridgeSetLanes')[1].args;
    expect(baked.slice(1)).toEqual([r.version, A, 'baked']);
    expect(r.version).toMatch(/^v[0-9a-f]{8}$/);
    expect(r.feed).toMatchObject({ kind: 'baked', version: r.version, keysVersion: r.keysVersion, moodsVersion: r.moodsVersion });
    expect(r.feed.lanes[0].keysMoodBaked).not.toBeNull();
    expect(named('unrealBridgeSetLanes')[0].args[1]).toBe(r.keysVersion);
    // without baked: the keys body and the moods, no de-dup
    const k = await flushUnrealFeed();
    expect(k.version).toBe(r.keysVersion);
    expect(named('unrealBridgeSetLanes')).toHaveLength(3);
  });

  it('refuses when the bridge did not take the lanes', async () => {
    lanesResult = () => ({ ok: false, bytes: 0, error: 'too-big' });
    await expect(flushUnrealFeed({ baked: true })).rejects.toThrow('the bridge did not take the lanes (too-big)');
  });
});

describe('the golden status [0.41.0]', () => {
  it('the host mock answers unrealBridgeStatus with scripts/tests/unreal_bridge_status.json', async () => {
    const { invoke } = await import('@/bridge/juce');
    expect(await invoke('unrealBridgeStatus', [0])).toMatchObject({ running: true, port: 47930, transport: { clockMapped: true } });
  });
});
