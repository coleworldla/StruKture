/**
 * STRUKTURE SYNC LOCK [0.72.0] on a LightAct row set to API: LightAct starts when the song is heard, its own position is
 * compared with the song's all the way through, and it is put right with one seek when the two are too far apart.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Step = { do: string; id: number; time?: number; rate?: number };
const calls: { steps: Step[] }[] = [];
/** the other songs' timelines as the link was given them, after how many commands */
const others: { after: number; ids: number[] }[] = [];
let asks = 0;
vi.mock('@/bridge/juce', async (orig) => ({
  ...await orig<typeof import('@/bridge/juce')>(), isNative: () => true,
  invoke: async (name: string, args: unknown[] = []) => {
    if (name === 'lightactApiCommand') { calls.push({ steps: args[1] as Step[] }); return { ok: true }; }
    if (name === 'lightactApiStopPaused') { others.push({ after: calls.length, ids: args[1] as number[] }); return { ok: true }; }
    if (name === 'lightactApiStatus') { if (args[1]) asks++; throw new Error('the test gives the readings'); }
    return {};
  },
}));
const lines: string[] = [];
vi.mock('@/log/log', async (orig) => {
  const m = await orig<typeof import('@/log/log')>();
  return { ...m, log: (level: string, _src: string, msg: string) => { lines.push(`${level} ${msg}`); }, logRepeat: (level: string, _src: string, _key: string, msg: string) => { lines.push(`${level} ${msg}`); } };
});
/** the sound of the last play comes out when the test says so; `late`: what is heard is that far behind the clock; `hold`: a jump is heard that much later */
let sound: (() => void)[] = [], cold = false, late = 0, hold = 0;
vi.mock('./clock', async (orig) => {
  const m = await orig<typeof import('./clock')>();
  return { ...m, whenAudioHeard: () => (cold ? new Promise<void>((r) => { sound.push(r); }) : Promise.resolve()), heardFollowAt: () => ({ pos: m.now() - late, holdSec: hold }) };
});

const { defaultSettings, useSettings } = await import('@/settings/settings');
const { lightactAddr, newTransportApp, SONG_TOKEN } = await import('@/settings/transportPresets');
const { useApp } = await import('@/store/app');
const { allSongData, setActiveSong, songDataFor } = await import('./state');
const { now, pause, play, resetPositionForActivation, seekTo, setRateV, useTransport, withJumpCause } = await import('./clock');
const { endSongSwitch, noteSongSwitch } = await import('./transportReading');
const { sendTestPlay, setTransportSender, startTransportOut, transportOutTick } = await import('./transportOut');
const { startLightactApi, stopLightactApi, useLightactApi, useLightactReading } = await import('./lightactApiStore');
const { lockReading, lockWords, setSyncLock, useSyncLock } = await import('./lightactSync');
const { buildRemoteSnapshot } = await import('./webRemoteSnapshot');
const { handleMcpRequest } = await import('./mcp');
const { useFillers } = await import('./fillers');
const { gateAnalysis, pageRole, perfClock } = await import('@/test/gateTestKit');
type TransportApp = import('@/settings/transportPresets').TransportApp;

const A = 'song_glass', B = 'song_night', F = 'song_filler';
const TIMELINES = [{ id: 2, name: 'Glass Harbor', duration: 60 }, { id: 7, name: 'Night Signal', duration: 60 }, { id: 9, name: 'Changeover', duration: 600 }];
const SECTIONS = [{ id: 21, timelineId: 2, name: 'Drop', start: 30, end: 60, cueX: 1, cueY: 2, cueZ: 3 }, { id: 20, timelineId: 2, name: 'Intro', start: 0, end: 30, cueX: 1, cueY: 1, cueZ: 1 }, { id: 90, timelineId: 9, name: 'Haze', start: 0, end: 30, cueX: 9, cueY: 9, cueZ: 9 }];
const LINK = { state: 'connected' as const, reason: '', detail: '', stalled: false, revision: 1, project: { path: 'C:/Shows/Northline.la', name: 'Northline' }, timelines: TIMELINES, sections: SECTIONS, own: [] };
let perf: ReturnType<typeof perfClock>, stop: () => void;
const settle = () => new Promise<void>((r) => setTimeout(r, 0));
const told = () => { const out = calls.map((c) => c.steps.map((s) => `${s.do} ${s.id}${s.time === undefined ? '' : ` ${Math.round(s.time * 100) / 100}`}`).join(', ')); calls.length = 0; return out; };
const la = (patch: Partial<TransportApp> = {}): TransportApp => ({ ...newTransportApp('LightAct', 'lightact', '127.0.0.1', '8010', true), id: 'la', perSong: true, addr: lightactAddr(SONG_TOKEN), via: 'api', syncLock: true, ...patch });
const rows = (...apps: TransportApp[]) => useSettings.getState().update('transportApps', apps);
const heard = async () => { const all = sound; sound = []; all.forEach((r) => r()); await settle(); };
/** `ms` go by, and then LightAct says its timeline stands `off` s from the song (or at `at`) */
function look(off: number, o: { ms?: number; at?: number; state?: string; id?: number; age?: number; slack?: number } = {}): void {
  perf.step(o.ms ?? 250); transportOutTick(now(), useTransport.getState().playing);
  useLightactReading.setState({ reading: { at: performance.now() - (o.age ?? 0), slack: o.slack ?? 2, by: new Map([[o.id ?? 2, { state: o.state ?? 'playing', time: o.at ?? now() - late - (o.age ?? 0) / 1000 + off }]]) } });
}
const phase = () => useSyncLock.getState().rows.la?.phase;
function switchTo(id: string, i: number): void { noteSongSwitch(id); resetPositionForActivation(); useApp.setState({ activeSong: i }); setActiveSong(id); }

beforeEach(() => {
  calls.length = 0; others.length = 0; lines.length = 0; asks = 0; sound = []; cold = false; late = 0; hold = 0;
  perf = perfClock(1000);
  useSettings.getState().replace(defaultSettings());
  allSongData().clear();
  useFillers.setState({ running: null });
  useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().addSong({ id: A, name: 'Glass Harbor', dur: 60, bpm: 120, nEv: 0, source: 'C:\\Music\\Glass Harbor.wav' }, { activate: false });
  useApp.getState().addSong({ id: B, name: 'Night Signal', dur: 60, bpm: 90, nEv: 0, source: 'C:\\Music\\Night Signal.wav' }, { activate: false });
  songDataFor(A).analysis = gateAnalysis(60); songDataFor(B).analysis = gateAnalysis(60);
  setActiveSong(A); useApp.setState({ activeSong: 0 }); useTransport.setState({ dur: 60 });
  seekTo(1); seekTo(0);                            // a run of its own: the cues of the test before are not this one's
  useLightactApi.setState(LINK);
  rows(la());
  setTransportSender(() => {});
  stop = startTransportOut();
});
afterEach(() => {
  stop(); setTransportSender(null); pageRole('off'); endSongSwitch(B);
  if (useTransport.getState().playing) pause();
  setRateV(100); setActiveSong(null); useFillers.setState({ running: null }); useApp.setState({ songs: [], activeSong: 0 });
  useLightactApi.setState({ state: 'off', project: null, timelines: [], sections: [], revision: -1 }); useLightactReading.setState({ reading: null });
  perf.restore(); vi.restoreAllMocks();
});

describe('LightAct starts with the sound', () => {
  it('nothing goes out before the song is heard, then one play at where the song is', async () => {
    cold = true; seekTo(12.5); await settle(); told();
    play(); await settle();
    expect(told()).toEqual([]);
    expect(phase()).toBe('starting');
    late = 0.9; perf.step(900); await heard();
    expect(told()).toEqual(['seek 2 12.54, play 2']);                  // ... when LightAct has done it
  });
  it('the row without the lock plays at the press, as ever', async () => {
    rows(la({ syncLock: undefined })); cold = true;
    play(); await settle();
    expect(told()).toEqual(['seek 2 0, play 2']);
  });
  it('the other songs\' timelines are given to the link with that play, not at the press', async () => {
    cold = true; play(); await settle();
    expect(others).toEqual([]);
    await heard();
    expect(others).toEqual([{ after: 1, ids: [7] }]);
  });
  it('two rows, one of them without the lock: what the locked one is about to play is not among them, in either order', async () => {
    const own = { [A]: { 'c:/shows/northline.la': { id: 9, name: 'Changeover' } } };
    for (const both of [[la(), la({ id: 'free', syncLock: undefined, songTimelines: own })], [la({ id: 'free', syncLock: undefined, songTimelines: own }), la()]]) {
      rows(...both); cold = true; others.length = 0; calls.length = 0;
      play(); await settle();
      expect(told()).toEqual(['seek 9 0, play 9']);
      expect(others.map((o) => o.ids)).toEqual([[7]]);                 // not 2, which plays once the song is heard
      await heard(); pause(); seekTo(0); await settle();
    }
  });
  it('stopped again before it was heard: LightAct hears nothing of it', async () => {
    cold = true; play(); await settle(); perf.step(300); pause(); await settle();
    await heard();
    expect(told()).toEqual([]);
  });
  it('a jump meanwhile: the play goes to where the song is by then, and nothing before', async () => {
    cold = true; play(); await settle(); perf.step(200); seekTo(40); await settle();
    expect(told()).toEqual([]);
    await heard();
    expect(told()).toEqual(['seek 2 40.04, play 2']);
  });
  it('another song meanwhile: only that one plays', async () => {
    cold = true; play(); await settle();
    pause(); switchTo(B, 1); play(); await settle();
    await heard();
    expect(told().at(-1)).toMatch(/^seek 7 0(\.04)?, play 7$/);
    expect(calls).toEqual([]);
  });
  it('the song before it is stopped in LightAct at the switch, and the next one starts with its sound', async () => {
    play(); await settle(); look(0); expect(told()).toEqual(['seek 2 0.04, play 2']);
    cold = true; pause(); switchTo(B, 1); play(); await settle();
    expect(told().join()).not.toContain('play 7');
    await heard();
    expect(told().at(-1)).toContain('play 7');
  });
  it('a cue at the very start waits for the play', async () => {
    rows(la({ songCues: { [A]: [{ id: 'c', at: 0, cue: '1.1.1' }] } }));
    cold = true; play(); await settle(); transportOutTick(now(), true); await settle();
    expect(told()).toEqual([]);
    await heard();
    expect(told()).toEqual(['seek 2 0.04, play 2', 'trigger 20']);
  });
  const cueAtStart = (cue: string) => rows(la({ songCues: { [A]: [{ id: 'c', at: 0, cue }] } }));
  const press = async () => { play(); await settle(); transportOutTick(now(), true); await settle(); };
  it('a jump after such a cue: the jump counts in the song\'s own timeline, a cue in another one still starts that', async () => {
    cueAtStart('1.1.1'); cold = true; await press(); seekTo(40); await settle(); await heard();
    expect(told()).toEqual(['seek 2 40.04, play 2']);
    pause(); seekTo(0); await settle(); told();
    cueAtStart('9.9.9'); await press(); seekTo(40); await settle(); await heard();
    expect(told()).toEqual(['seek 2 40.04, play 2', 'trigger 90']);
  });
  it('paused before it was heard and played on: a cue in another timeline is not lost, and fires once', async () => {
    cueAtStart('9.9.9'); cold = true; await press(); perf.step(200); pause(); await settle(); await heard();
    expect(told()).toEqual([]);
    await press(); await heard();
    expect(told()).toEqual([expect.stringMatching(/^seek 2 0\.24, play 2$/), 'trigger 90']);
    pause(); await settle(); told(); await press(); await heard();
    expect(told().join()).not.toContain('trigger');
  });
  it('... nor does it fire twice when the song is played from the top again, or for another song', async () => {
    cueAtStart('9.9.9'); cold = true; await press(); pause(); await settle(); await heard();
    seekTo(0); await settle(); told(); await press(); await heard();
    expect(told().filter((x) => x.includes('trigger'))).toEqual(['trigger 90']);
    pause(); seekTo(0); await settle(); await press(); pause(); await settle(); await heard(); told();
    switchTo(B, 1); await press(); await heard();
    expect(told().join()).not.toContain('trigger');
  });
  it('LightAct gone when the song is heard: the row does not go on waiting', async () => {
    cold = true; play(); await settle(); expect(phase()).toBe('starting');
    useLightactApi.setState({ state: 'down', reason: 'closed', project: null }); await heard();
    expect(phase()).toBeUndefined();
  });
  it('the row switched to OSC meanwhile: nothing goes over the API', async () => {
    cold = true; play(); await settle();
    rows(la({ via: undefined })); await heard();
    expect(told()).toEqual([]);
  });
  it('a filler and the TEST button have no sound to wait for', async () => {
    useApp.getState().addSong({ id: F, name: 'Changeover', dur: 0, bpm: 120, nEv: 0, source: '', filler: { loopBars: 4 } } as never, { activate: false });
    cold = true; useFillers.setState({ running: F }); await settle();
    expect(told()).toEqual(['seek 9 0, play 9']);
    useFillers.setState({ running: null }); await settle(); told();
    sendTestPlay(); await settle();
    expect(told().join()).toContain('play 2');
  });
});

describe('LightAct is kept in step', () => {
  const start = async () => { play(); await settle(); look(0); told(); lines.length = 0; };

  it('small differences are left alone: every seek shows in the picture', async () => {
    await start();
    for (const off of [0.03, -0.05, 0.08, -0.09, 0.02]) look(off);
    expect(told()).toEqual([]);
    expect(phase()).toBe('in');
  });
  it('too far apart twice in a row: one seek to where the song is heard, and the LOG says so', async () => {
    late = 0.06; await start();
    look(-0.34); expect(told()).toEqual([]);
    look(-0.34);
    expect(calls).toHaveLength(1);
    const [s] = calls[0].steps;
    expect(s).toMatchObject({ do: 'seek', id: 2, rate: 1 });
    expect(s.time).toBeCloseTo(now() - 0.06 + 0.012, 3);
    expect(lines.filter((l) => l.includes('SYNC LOCK'))).toEqual([expect.stringMatching(/^info LightAct · STRUKTURE SYNC LOCK · "Glass Harbor" was 0\.34 s behind: put right @ 0:00\.\d\d$/)]);
    told();
    look(0.01, { ms: 200 }); look(0.01);
    expect(told()).toEqual([]);
    expect(phase()).toBe('in');
    expect(useSyncLock.getState().rows.la.fixes).toBe(1);
  });
  it('one odd reading moves nothing, nor two that point different ways', async () => {
    await start();
    look(0.4); look(0.01); look(0.4); look(-0.4); look(0);
    expect(told()).toEqual([]);
  });
  it('nor the same reading seen twice', async () => {
    await start(); look(-0.5); look(-0.5, { ms: 10, age: 10 }); expect(told()).toEqual([]);
  });
  it('a reading the page got late counts for what it is worth', async () => {
    await start();
    look(-0.18, { slack: 120 }); look(-0.18, { slack: 120 });
    expect(told()).toEqual([]);
    look(-0.18); look(-0.18);
    expect(told()).toHaveLength(1);
  });
  it('what LightAct said before the seek was done is no news', async () => {
    await start();
    look(-0.4); look(-0.4); told();
    look(-0.4, { ms: 60 }); look(-0.4, { ms: 40 });
    expect(told()).toEqual([]);
  });
  it('a difference that comes back at once three times: it is left, and said once; the next play tries again', async () => {
    await start();
    for (let i = 0; i < 20; i++) look(-0.5);
    expect(told()).toHaveLength(3);
    expect(phase()).toBe('lost');
    expect(lines.filter((l) => l.startsWith('warn'))).toEqual([expect.stringContaining('does not stay in step')]);
    pause(); await settle(); play(); await settle(); told();
    look(0); expect(phase()).toBe('in');
    look(-0.5); look(-0.5);
    expect(told()).toHaveLength(1);
  });
  it('one that comes back minutes later is put right each time', async () => {
    await start();
    for (let i = 0; i < 5; i++) { look(-0.2); look(-0.2); for (let k = 0; k < 40; k++) look(0.01); }
    expect(told()).toHaveLength(5);
    expect(phase()).toBe('in');
  });
  it('with TEMPO away from 100 % LightAct cannot run as fast: it is put right only half a second apart', async () => {
    setRateV(105); await start();
    look(-0.3); look(-0.32); look(-0.34);
    expect(told()).toEqual([]);
    look(-0.52); look(-0.53);
    expect(told()).toHaveLength(1);
  });
  it('a TEMPO it cannot follow is given up on, and taken up again when the TEMPO is back', async () => {
    setRateV(130); await start();
    for (let i = 0; i < 20; i++) look(-0.6);
    expect(told()).toHaveLength(3); expect(phase()).toBe('lost');
    setRateV(100); await settle(); look(-0.6); look(-0.6);
    expect(told()).toHaveLength(1);
    look(0); expect(phase()).toBe('in');
  });
  it('a follower\'s correction of StruKture is LightAct\'s too, by what LightAct says, not at once', async () => {
    await start();
    withJumpCause('deck', () => seekTo(now() + 0.3)); await settle();
    expect(told()).toEqual([]);
    look(-0.3); look(-0.3);
    expect(told()).toHaveLength(1);
  });
  it('a jump is one seek, as ever', async () => {
    await start(); seekTo(20); await settle();
    expect(told()).toEqual(['seek 2 20.01']);
  });
  it('on a slow sound output a jump is aimed at when it is heard: no second one after it', async () => {
    await start(); hold = 0.3; seekTo(20); await settle();
    expect(told()).toEqual(['seek 2 19.71']);
    seekTo(0.1); await settle();
    expect(told()).toEqual(['seek 2 0']);
  });
  it('a jump without the lock, or while the song stands, goes to the place itself', async () => {
    await start(); hold = 0.3; pause(); await settle(); told();
    seekTo(20); await settle(); expect(told()).toEqual(['seek 2 20']);
    rows(la({ syncLock: undefined })); play(); await settle(); told();
    seekTo(30); await settle(); expect(told()).toEqual(['seek 2 30']);
  });
  it('a cue that put LightAct elsewhere in its timeline: it is held to that place', async () => {
    rows(la({ songCues: { [A]: [{ id: 'c', at: 2, cue: '1.2.3' }] } }));
    await start(); while (now() < 2.1) look(0);
    expect(told()).toEqual(['trigger 21']);
    look(28, { ms: 300 }); look(28); expect(told()).toEqual([]);
    look(27.6); look(27.6);
    expect(calls).toHaveLength(1);
    expect(calls[0].steps[0].time).toBeCloseTo(now() + 28 + 0.012, 3);
  });
  it('a timeline somebody paused in LightAct is left alone, and said once', async () => {
    await start();
    for (let i = 0; i < 6; i++) look(0, { at: 5, state: 'paused' });
    expect(told()).toEqual([]);
    expect(phase()).toBe('still');
    expect(lines.filter((l) => l.startsWith('warn'))).toHaveLength(1);
    look(0); expect(phase()).toBe('in');
  });
  it('a timeline shorter than the song: over is over', async () => {
    useLightactApi.setState({ timelines: [{ id: 2, name: 'Glass Harbor', duration: 1 }] });
    await start(); while (now() < 1.5) look(0, { at: 1, state: 'paused' });
    expect(told()).toEqual([]);
    expect(phase()).toBe('ended');
    expect(lines.filter((l) => l.startsWith('warn'))).toEqual([]);
  });
  it('LightAct says nothing for a second: told, and nothing is sent; it goes on by itself after', async () => {
    await start();
    for (let i = 0; i < 6; i++) look(0, { age: 1200 + i * 250 });
    expect(phase()).toBe('silent'); expect(told()).toEqual([]);
    look(0.02); expect(phase()).toBe('in');
  });
});

describe('the lock sends nothing', () => {
  const far = () => { for (let i = 0; i < 6; i++) look(-0.6); };
  it('without the switch, with TC CHASE on, on a row that is off or on OSC', async () => {
    for (const patch of [{ syncLock: undefined }, { chase: true }, { on: false }, { via: undefined }] as Partial<TransportApp>[]) {
      rows(la(patch)); seekTo(0); play(); await settle(); told();
      far(); expect(told()).toEqual([]);
      expect(phase()).toBeUndefined();
      pause(); await settle(); told();
    }
  });
  it('from a STANDBY computer', async () => {
    play(); await settle(); look(0); told(); pageRole('standby');
    far(); expect(told()).toEqual([]);
  });
  it('while StruKture stands, or before LightAct was told to play', async () => {
    far(); expect(told()).toEqual([]);
    useLightactApi.setState({ state: 'down', reason: 'closed', project: null }); play(); await settle();
    useLightactApi.setState(LINK); far();
    expect(told()).toEqual([]);
  });
});

describe('the switch', () => {
  it('LightAct\'s position is asked for only while a locked song plays', async () => {
    startLightactApi(); await settle(); expect(asks).toBe(0);
    play(); await settle(); expect(asks).toBeGreaterThan(0);
    pause(); await settle(); asks = 0;
    await new Promise((r) => setTimeout(r, 400)); expect(asks).toBe(0);
    stopLightactApi();
  });
  it('is for a row on the API, and is kept with it', () => {
    rows(la({ syncLock: undefined }));
    expect(setSyncLock('la', true)).toBe(true);
    expect(useSettings.getState().set.transportApps[0].syncLock).toBe(true);
    expect(lines.at(-1)).toContain('STRUKTURE SYNC LOCK on');
    expect(setSyncLock('la', false)).toBe(true);
    expect(useSettings.getState().set.transportApps[0].syncLock).toBeUndefined();
    rows(la({ via: undefined, syncLock: undefined }));
    expect(setSyncLock('la', true)).toBe(false);
  });
  it('says in words how it stands', async () => {
    expect(lockWords('la')).toBe('on, waits for PLAY');
    cold = true; play(); await settle(); expect(lockWords('la')).toBe('waits for the sound');
    await heard(); look(0.012, { ms: 300 }); expect(lockWords('la')).toBe('IN STEP · 12 ms ahead');
    look(0.001); expect(lockWords('la')).toBe('IN STEP · 1 ms ahead');
    look(-0.3); look(-0.3); expect(lockWords('la')).toBe('0.30 s behind, being put right');
  });
});

describe('the reading for other programs [0.72.1]', () => {
  const overMcp = async () => {
    const r = (await handleMcpRequest('tools/call', { name: 'get_transport', arguments: {} })) as { content: { text: string }[] };
    return JSON.parse(r.content[0].text).lightact;
  };

  it('says how far LightAct is from the song, and what the lock does about it', async () => {
    expect(lockReading()).toEqual({ phase: 'waiting', offSec: null, fixes: 0, timeline: null, words: 'on, waits for PLAY' });
    cold = true; play(); await settle();
    expect(lockReading()).toEqual({ phase: 'starting', offSec: null, fixes: 0, timeline: null, words: 'waits for the sound' });
    await heard(); look(0.0123456, { ms: 300 });
    expect(lockReading()).toEqual({ phase: 'in', offSec: 0.012, fixes: 0, timeline: 'Glass Harbor', words: 'IN STEP · 12 ms ahead' });
    look(-0.3); look(-0.3);
    expect(lockReading()).toMatchObject({ phase: 'out', offSec: -0.3, fixes: 1 });
  });

  it('is the same in the WEB REMOTE\'s state and in get_transport', async () => {
    play(); await settle(); look(0.02, { ms: 300 });
    expect(lockReading()).toMatchObject({ phase: 'in', offSec: 0.02 });
    expect(buildRemoteSnapshot().lightact).toEqual(lockReading());
    expect(await overMcp()).toEqual(lockReading());
  });

  it('the lock off, or TC CHASE on: no distance, and which of the two', async () => {
    rows(la({ syncLock: undefined }));
    expect(lockReading()).toEqual({ phase: 'off', offSec: null, fixes: 0, timeline: null, words: 'off' });
    rows(la({ chase: true }));
    expect(lockReading()).toMatchObject({ phase: 'chase', offSec: null, words: 'not needed: TC CHASE is on, and the timecode holds LightAct' });
  });

  it('nothing drives LightAct over its API: null', async () => {
    rows(la({ via: undefined, syncLock: undefined }));
    expect(lockReading()).toBeNull();
    rows(la({ on: false }));
    expect(lockReading()).toBeNull();
    rows();
    expect(buildRemoteSnapshot().lightact).toBeNull();
    expect(await overMcp()).toBeNull();
  });

  it('the song plays and nothing of it runs in LightAct: that is not "waits for PLAY"', async () => {
    useLightactApi.setState({ ...LINK, timelines: TIMELINES.filter((t) => t.id !== 2) });
    play(); await settle();
    expect(lockReading()).toEqual({ phase: 'idle', offSec: null, fixes: 0, timeline: null, words: 'on, but nothing of this song plays in LightAct' });
    pause(); await settle();
    expect(lockReading()).toMatchObject({ phase: 'waiting', words: 'on, waits for PLAY' });
  });

  it('two rows: the one the lock holds', () => {
    rows(la({ id: 'free', syncLock: undefined }), la());
    expect(lockReading()).toMatchObject({ phase: 'waiting' });
  });
});
