/**
 * LIGHTACT API as the way a LightAct row is driven: the running song's timeline gets play, pause, stop and seek by its id,
 * the song that ran is stopped on its own timeline, fillers the same — and the row sends no OSC. The other rows send what
 * they always did.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Step = { do: string; id: number; time?: number; rate?: number };
const calls: { project: string; steps: Step[] }[] = [];
/** the commands as `told` writes them, and between them the timelines the link may stop: "others 7 9 in <project>" */
const order: string[] = [];
const words = (steps: Step[]) => steps.map((s) => `${s.do} ${s.id}${s.time === undefined ? '' : ` ${Math.round(s.time * 100) / 100}`}`).join(', ');
let answer: unknown = { ok: true };
let drops = 0;
vi.mock('@/bridge/juce', async (orig) => ({
  ...await orig<typeof import('@/bridge/juce')>(), isNative: () => true,
  invoke: async (name: string, args: unknown[] = []) => {
    if (name === 'lightactApiDrop') { drops++; return { ok: true }; }
    if (name === 'lightactApiCommand') { calls.push({ project: args[0] as string, steps: args[1] as Step[] }); order.push(words(args[1] as Step[])); return answer; }
    if (name === 'lightactApiStopPaused') { order.push(`others ${(args[1] as number[]).join(' ')} in ${args[0]}`); return answer; }
    return {};
  },
}));
const lines: string[] = [];
vi.mock('@/log/log', async (orig) => {
  const m = await orig<typeof import('@/log/log')>();
  return { ...m, log: (level: string, _src: string, msg: string) => { lines.push(`${level} ${msg}`); }, logRepeat: (level: string, _src: string, _key: string, msg: string) => { lines.push(`${level} ${msg}`); } };
});

const { defaultSettings, useSettings } = await import('@/settings/settings');
const { lightactAddr, newTransportApp, SONG_TOKEN } = await import('@/settings/transportPresets');
const { useApp } = await import('@/store/app');
const { allSongData, setActiveSong, songDataFor } = await import('./state');
const { applyLoop, asTransportMirror, now, onReachedEnd, pause, play, resetPositionForActivation, seekTo, setLoopRange, setRateV, useTransport, withJumpCause } = await import('./clock');
const { endSongSwitch, noteSongSwitch } = await import('./transportReading');
const { fillerCuePackets, sendTestPlay, sendTestStop, setTransportSender, startTransportOut, transportOutTick, transportPackets, cueTriggerPackets, setCueFloor } = await import('./transportOut');
const { useLightactApi, useLightactReading } = await import('./lightactApiStore');
const { timelineTime, timeDifference } = await import('./lightactApiClock');
const { apiFault } = await import('./lightactApiTransport');
const { useFillers } = await import('./fillers');
const { gateAnalysis, pageRole, perfClock } = await import('@/test/gateTestKit');
type OutPacket = import('./transportOut').OutPacket;
type TransportApp = import('@/settings/transportPresets').TransportApp;

const A = 'song_glass', B = 'song_night', F = 'song_filler';
const SHOW = 'C:/Shows/Northline.la';
const TIMELINES = [{ id: 2, name: 'Glass Harbor', duration: 60 }, { id: 7, name: 'Night Signal', duration: 60 }, { id: 9, name: 'Changeover', duration: 600 }];
const LINK = { state: 'connected' as const, reason: '', detail: '', stalled: false, revision: 1, project: { path: SHOW, name: 'Northline' }, timelines: TIMELINES, sections: [], own: [] };
let sent: OutPacket[] = [];
let perf: ReturnType<typeof perfClock>;
let stop: () => void;
const settle = () => new Promise<void>((r) => setTimeout(r, 0));
/** the commands since the last look, "seek 2 12.5, play 2" a group */
const told = () => { const out = calls.map((c) => words(c.steps)); calls.length = 0; return out; };
const osc = () => { const out = sent.map((p) => `${p.host}:${p.port}${p.address}`); sent = []; return out; };
const step = (ms = 20) => { perf.step(ms); transportOutTick(now(), useTransport.getState().playing); };
const la = (patch: Partial<TransportApp> = {}): TransportApp => ({ ...newTransportApp('LightAct', 'lightact', '127.0.0.1', '8010', true), id: 'la', perSong: true, addr: lightactAddr(SONG_TOKEN), via: 'api', ...patch });
const td = (): TransportApp => ({ ...newTransportApp('TouchDesigner', 'generic', '127.0.0.1', '9000', true), id: 'td' });
const rows = (...apps: TransportApp[]) => useSettings.getState().update('transportApps', apps);
function switchTo(id: string, i: number): void { noteSongSwitch(id); resetPositionForActivation(); useApp.setState({ activeSong: i }); setActiveSong(id); }

beforeEach(async () => {
  sent = []; calls.length = 0; order.length = 0; lines.length = 0; answer = { ok: true };
  perf = perfClock(1000);
  useSettings.getState().replace(defaultSettings());
  allSongData().clear();
  useFillers.setState({ running: null });
  useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().addSong({ id: A, name: 'Glass Harbor', dur: 60, bpm: 120, nEv: 0, source: 'C:\\Music\\Glass Harbor.wav' }, { activate: false });
  useApp.getState().addSong({ id: B, name: 'Night Signal', dur: 60, bpm: 90, nEv: 0, source: 'C:\\Music\\Night Signal.wav' }, { activate: false });
  songDataFor(A).analysis = gateAnalysis(60);
  songDataFor(B).analysis = gateAnalysis(60);
  setActiveSong(A); useApp.setState({ activeSong: 0 });
  useTransport.setState({ dur: 60 });
  seekTo(0);
  useLightactApi.setState(LINK);
  rows(la());
  setTransportSender((p) => sent.push(...p));
  stop = startTransportOut();
});
afterEach(() => {
  stop(); setTransportSender(null); pageRole('off'); endSongSwitch(B);
  if (useTransport.getState().playing) pause();
  setRateV(100); useTransport.setState({ loopOn: false, loopA: null, loopB: null }); setActiveSong(null); useFillers.setState({ running: null }); useApp.setState({ songs: [], activeSong: 0 }); useLightactApi.setState({ state: 'off', project: null, timelines: [], revision: -1 });
  perf.restore(); vi.restoreAllMocks();
});

describe('play, pause, stop and seek of the running song\'s timeline', () => {
  it('play goes to the position, then plays; pause is a pause; no OSC goes out', async () => {
    seekTo(12.5); await settle();
    expect(told()).toEqual(['seek 2 12.5']);
    play(); await settle();
    expect(calls[0]).toMatchObject({ project: SHOW, steps: [{ do: 'seek', id: 2, rate: 1 }, { do: 'play', id: 2 }] });
    expect(told()).toEqual(['seek 2 12.5, play 2']);
    step(1000); pause(); await settle();
    expect(told()).toEqual(['pause 2']);
    expect(osc()).toEqual([]);
    expect(lines.filter((l) => l.includes('LightAct') && l.startsWith('info →'))).toEqual(['info → LightAct · play "Glass Harbor" @ 0:12.50 (API)', 'info → LightAct · pause "Glass Harbor" (API)']);
  });
  it('a stop is a stop, then back to 0', async () => {
    play(); await settle(); told();
    pause(); resetPositionForActivation(); await settle();      // at the start of the song a halt is a stop
    expect(told()).toEqual(['stop 2, seek 2 0']);
    expect(osc()).toEqual([]);
  });
  it('a jump while it plays is one seek, with the position running on; paused, it stands', async () => {
    play(); await settle(); told();
    step(1000);
    seekTo(30); await settle();
    expect(calls).toEqual([{ project: SHOW, steps: [{ do: 'seek', id: 2, time: 30, rate: 1 }] }]);
    told(); pause(); await settle(); told();
    seekTo(5); await settle();
    expect(calls).toEqual([{ project: SHOW, steps: [{ do: 'seek', id: 2, time: 5, rate: 0 }] }]);
  });
  it('a fast scrub ends on the last position', async () => {
    for (let i = 1; i <= 50; i++) { seekTo(i / 2); if (i % 7 === 0) await settle(); }
    await settle();
    expect(told().at(-1)).toBe('seek 2 25');
  });
  it('a loop\'s return is a seek', async () => {
    play(); await settle(); told();
    setLoopRange(1, 3); step(3100); applyLoop(); await settle();
    expect(told()).toEqual(['seek 2 1']);
  });
});

describe('a follower that corrects StruKture by a little', () => {
  it('moves nothing in LightAct until the two are half a second apart', async () => {
    seekTo(10); play(); await settle(); told();
    for (let i = 0; i < 4; i++) { step(1000); withJumpCause('deck', () => seekTo(now() + 0.1)); await settle(); }
    expect(told()).toEqual([]);                                       // 0.4 s apart by now
    step(1000); withJumpCause('deck', () => seekTo(now() + 0.15)); await settle();
    expect(told()).toEqual(['seek 2 15.55']);                         // ... and set right in one jump
    step(1000); withJumpCause('deck', () => seekTo(now() + 0.1)); await settle();
    expect(told()).toEqual([]);
    step(1000); withJumpCause('deck', () => seekTo(now() + 3)); await settle();
    expect(told()).toHaveLength(1);                                   // the DJ jumped
  });
  it('nor when LightAct never got the play: it is not chased with a seek for every correction', async () => {
    useLightactApi.setState({ state: 'down', reason: 'closed', project: null, timelines: [] });
    play(); await settle();
    useLightactApi.setState(LINK);
    for (let i = 0; i < 5; i++) { step(1000); withJumpCause('deck', () => seekTo(now() + 0.05)); await settle(); }
    expect(told()).toEqual([]);
    seekTo(30); await settle();
    expect(told()).toEqual(['seek 2 30']);
  });
  it('nor does the TEMPO slider, which restarts StruKture\'s source where it is', async () => {
    seekTo(10); play(); await settle(); told();
    for (const v of [101, 102, 103]) { setRateV(v); await settle(); }
    expect(told()).toEqual([]);
  });
});

describe('a song change', () => {
  it('stops the timeline that was playing, by its id, and plays the new song\'s', async () => {
    play(); await settle(); told();
    step(4000); switchTo(B, 1); play(); await settle();
    expect(told()).toEqual(['stop 2, seek 2 0', 'seek 7 0, play 7']);
    pause(); await settle();
    expect(told().filter((t) => / 2\b/.test(t))).toEqual([]);         // the old one is left alone from here on
  });
  it('a paused song is stopped when another one plays, and not before: LightAct goes on drawing a paused timeline', async () => {
    play(); await settle(); step(4000); pause(); await settle(); told();
    switchTo(B, 1); await settle();
    expect(told().filter((t) => / 2\b/.test(t))).toEqual([]);         // only chosen: the paused picture stays
    play(); await settle();
    expect(told()).toEqual(['stop 2, seek 2 0', 'seek 7 0, play 7']);
    step(1000); pause(); await settle(); switchTo(A, 0); await settle(); told();
    play(); await settle();
    expect(told()).toEqual(['stop 7, seek 7 0', 'seek 2 0, play 2']);
  });
  it('a paused song that plays again itself gets no stop', async () => {
    play(); await settle(); step(4000); pause(); await settle(); switchTo(B, 1); await settle(); switchTo(A, 0); await settle(); told();
    play(); await settle();
    expect(told()).toEqual(['seek 2 0, play 2']);
  });
  it('a paused song is stopped for a filler, and for a song with no timeline of its own', async () => {
    useApp.getState().addSong({ id: F, name: 'Changeover', dur: 600, bpm: 120, nEv: 0, source: '', filler: { tempo: null, note: '' } } as never, { activate: false });
    play(); await settle(); step(4000); pause(); await settle(); told();
    useFillers.setState({ running: F }); await settle();
    expect(told()).toEqual(['stop 2, seek 2 0', 'seek 9 0, play 9']);
    useFillers.setState({ running: null }); await settle();
    useApp.setState((s) => ({ songs: s.songs.map((x) => (x.id === B ? { ...x, name: 'Paper Moons' } : x)) }));
    play(); await settle(); step(4000); pause(); await settle(); switchTo(B, 1); await settle(); told();
    play(); await settle();
    expect(told()).toEqual(['stop 2, seek 2 0']);
  });
  it('a paused song whose stop could not go out gets it at the next play', async () => {
    play(); await settle(); step(4000); pause(); await settle(); switchTo(B, 1); await settle(); told();
    useLightactApi.setState({ state: 'down', reason: 'closed', project: null, timelines: [] });
    play(); await settle();
    expect(told()).toEqual([]);
    useLightactApi.setState(LINK);
    step(1000); pause(); await settle();
    expect(told()).toEqual([]);
    play(); await settle();
    expect(told()).toEqual(['stop 2, seek 2 0', 'seek 7 1, play 7']);
  });
  it('the timeline that received play is the one that is stopped, also when the song was given another one since', async () => {
    play(); await settle(); told();
    useSettings.getState().updateTransportApp('la', { songTimelines: { [A]: { 'c:/shows/northline.la': { id: 9, name: 'Changeover' } } } });
    step(4000); pause(); await settle();
    expect(told()).toEqual(['pause 2']);
    play(); await settle();
    expect(told()).toEqual(['stop 2, seek 2 0', expect.stringMatching(/^seek 9 [\d.]+, play 9$/)]);
  });
  it('a song with no sure timeline: nothing goes out, and the LOG says so — the one before it still stops', async () => {
    useApp.setState((s) => ({ songs: s.songs.map((x) => (x.id === B ? { ...x, name: 'Paper Moons' } : x)) }));
    play(); await settle(); told();
    step(4000); switchTo(B, 1); play(); await settle();
    expect(told()).toEqual(['stop 2, seek 2 0']);
    expect(lines.filter((l) => l.startsWith('warn'))).toEqual(['warn LightAct · "Paper Moons" is not played there: no timeline of this name in Northline — pick one under the row › ▾ SONGS (Settings › TRANSPORT)']);
    step(1000); pause(); await settle();
    expect(told()).toEqual([]);
  });
  it('a name that fits only in part is never played', async () => {
    useLightactApi.setState({ timelines: [{ id: 3, name: 'Glass Harbor Live', duration: 60 }] });
    play(); await settle();
    expect(told()).toEqual([]);
    expect(lines.some((l) => l.startsWith('warn') && l.includes('Glass Harbor Live'))).toBe(true);
  });
});

describe('the other songs\' timelines: LightAct goes on drawing those that stand on Pause [0.72.2]', () => {
  const C = 'song_paper', D = 'song_tide';
  const filler = () => useApp.getState().addSong({ id: F, name: 'Changeover', dur: 600, bpm: 120, nEv: 0, source: '', filler: { tempo: null, note: '' } } as never, { activate: false });
  const more = () => {
    useApp.getState().addSong({ id: C, name: 'Paper Moons', dur: 60, bpm: 90, nEv: 0, source: 'C:\\Music\\Paper Moons.wav' }, { activate: false });
    useApp.getState().addSong({ id: D, name: 'Low Tide', dur: 60, bpm: 90, nEv: 0, source: 'C:\\Music\\Low Tide.wav' }, { activate: false });
    useLightactApi.setState({ timelines: [...TIMELINES, { id: 11, name: 'Paper Moons', duration: 60 }, { id: 12, name: 'Low Tide Live', duration: 60 }, { id: 13, name: 'Walk-in loop', duration: 60 }] });
  };

  it('are given to the link after the play: the sure ones of every other song and filler, and no others', async () => {
    more(); filler();
    play(); await settle();
    expect(order).toEqual(['seek 2 0, play 2', `others 7 11 9 in ${SHOW}`]);          // 12 has only a part of a song's name, 13 is no song's
    expect(osc()).toEqual([]);
  });
  it('at every play, for the song that plays then; not at a pause, a seek, a cue or a song that is only chosen', async () => {
    rows(la({ songCues: { [A]: [{ id: 'c1', at: 3, cue: '1.2.3' }] } }));
    useLightactApi.setState({ sections: [{ id: 31, timelineId: 2, name: 'Verse', start: 3, end: 8, cueX: 1, cueY: 2, cueZ: 3 }] });
    play(); await settle(); order.length = 0;
    seekTo(2.9); await settle(); step(200); await settle(); pause(); await settle(); switchTo(B, 1); await settle();
    expect(order.filter((o) => o.startsWith('others'))).toEqual([]);
    expect(order.length).toBeGreaterThan(2);
    order.length = 0; play(); await settle();
    expect(order).toEqual(['stop 2, seek 2 0', 'seek 7 0, play 7', `others 2 in ${SHOW}`]);
  });
  it('for a filler too, and for a song that has no timeline of its own', async () => {
    filler(); useFillers.setState({ running: F }); await settle();
    expect(order).toEqual(['seek 9 0, play 9', `others 2 7 in ${SHOW}`]);
    useFillers.setState({ running: null }); await settle(); order.length = 0;
    useApp.setState((s) => ({ songs: s.songs.map((x) => (x.id === B ? { ...x, name: 'Paper Moons' } : x)) }));
    switchTo(B, 1); play(); await settle();
    expect(order).toEqual([`others 2 9 in ${SHOW}`]);
  });
  it('a timeline two songs share is not among them while one of the two plays', async () => {
    rows(la({ songTimelines: { [B]: { 'c:/shows/northline.la': { id: 2, name: 'Glass Harbor' } } } }));
    play(); await settle();
    expect(order).toEqual(['seek 2 0, play 2']);
  });
  it('two rows on the API: what plays for either is not among them, and the last word is for both', async () => {
    more();
    rows(la(), la({ id: 'la2', songTimelines: { [A]: { 'c:/shows/northline.la': { id: 13, name: 'Walk-in loop' } } } }));
    play(); await settle();
    expect(order.filter((o) => !o.startsWith('others'))).toEqual(['seek 2 0, play 2', 'seek 13 0, play 13']);
    expect(order.at(-1)).toBe(`others 7 11 in ${SHOW}`);
    order.length = 0; step(1000); switchTo(B, 1); play(); await settle();
    expect(order.at(-1)).toBe(`others 2 11 13 in ${SHOW}`);
  });
  it('one the link did not take is nothing to send again', async () => {
    answer = { ok: false, error: 'not-connected' };
    play(); await settle(); answer = { ok: true }; order.length = 0; lines.length = 0;
    pause(); await settle();
    expect(order).toEqual([]);
    expect(lines.filter((l) => l.startsWith('warn'))).toEqual([]);
  });
  it('none with TC CHASE on, over OSC, without a project, with LightAct gone or from a STANDBY, and nothing by itself at the takeover', async () => {
    for (const patch of [{ chase: true }, { via: undefined }, { on: false }, { host: '10.0.1.50' }]) { rows(la(patch)); play(); await settle(); pause(); await settle(); }
    rows(la());
    for (const link of [{ state: 'down' as const, reason: 'closed', project: null, timelines: [] }, { project: { path: '', name: '' } }]) {
      useLightactApi.setState(link); play(); await settle(); pause(); await settle(); useLightactApi.setState(LINK);
    }
    pageRole('standby'); asTransportMirror(() => play()); await settle();
    pageRole('live'); step(1000); await settle();
    expect(order).toEqual([]);
  });
});

describe('nothing goes out', () => {
  it('with TC CHASE on: no play, pause, stop, seek, and no filler', async () => {
    rows(la({ chase: true }));
    play(); await settle(); step(1000); seekTo(20); await settle(); switchTo(B, 1); play(); await settle(); pause(); await settle();
    useFillers.setState({ running: F }); await settle(); useFillers.setState({ running: null }); await settle();
    expect(told()).toEqual([]);
    expect(osc()).toEqual([]);
  });
  it('TC CHASE switched on while it plays: the clock owns it from then on', async () => {
    play(); await settle(); told();
    useSettings.getState().updateTransportApp('la', { chase: true });
    step(1000); pause(); await settle();
    useSettings.getState().updateTransportApp('la', { chase: false }); await settle();
    expect(told()).toEqual([]);
  });
  it('while the row\'s host is another computer — not over OSC either, and it is said', async () => {
    rows(la({ host: '10.0.1.50' }));
    play(); await settle();
    expect(told()).toEqual([]);
    expect(osc()).toEqual([]);
    expect(lines.some((l) => l.startsWith('warn') && l.includes('another computer'))).toBe(true);
  });
  it('while LightAct is not connected — not over OSC either, and it is said once', async () => {
    useLightactApi.setState({ state: 'down', reason: 'closed', project: null, timelines: [] });
    play(); await settle(); step(1000); seekTo(20); await settle(); pause(); await settle();
    expect(told()).toEqual([]);
    expect(osc()).toEqual([]);
    expect(lines.filter((l) => l.startsWith('warn') && l.includes('not connected')).length).toBeGreaterThan(0);
  });
  it('after a reconnect, by itself; the next press goes out', async () => {
    play(); await settle(); told();
    useLightactApi.setState({ state: 'down', reason: 'lost', project: null, timelines: [] });
    step(1000);
    useLightactApi.setState(LINK); await settle(); step(1000); await settle();
    expect(told()).toEqual([]);
    pause(); await settle();
    expect(told()).toEqual(['pause 2']);
  });
  it('no pause to a timeline whose play never went out: not connected at the play, or not taken', async () => {
    useLightactApi.setState({ state: 'down', reason: 'closed', project: null, timelines: [] });
    play(); await settle();
    useLightactApi.setState(LINK); step(1000); await settle();
    pause(); await settle();
    expect(told()).toEqual([]);
    answer = { ok: false, error: 'not-connected' };
    play(); await settle(); told();
    answer = { ok: true };
    step(1000); pause(); await settle();
    expect(told()).toEqual([]);
  });
  it('no pause to a timeline picked for the song only after its play had nowhere to go', async () => {
    useLightactApi.setState({ timelines: [{ id: 3, name: 'Glass Harbor Live', duration: 60 }] });
    play(); await settle();
    useSettings.getState().updateTransportApp('la', { songTimelines: { [A]: { 'c:/shows/northline.la': { id: 3, name: 'Glass Harbor Live' } } } });
    step(1000); pause(); await settle();
    expect(told()).toEqual([]);
    play(); await settle();
    expect(told()).toEqual([expect.stringMatching(/^seek 3 [\d.]+, play 3$/)]);
  });
  it('to a timeline of the project LightAct had open before', async () => {
    play(); await settle(); told();
    useLightactApi.setState({ revision: 2, project: { path: 'C:/Shows/Low Tide.la', name: 'Low Tide' }, timelines: [{ id: 2, name: 'Something else', duration: 9 }, { id: 4, name: 'Glass Harbor', duration: 60 }] });
    step(1000); pause(); await settle();
    expect(told()).toEqual([]);                                       // nothing of that project ever received play
    play(); await settle();
    expect(calls[0]?.project).toBe('C:/Shows/Low Tide.la');
    expect(told()).toEqual([expect.stringMatching(/^seek 4 [\d.]+, play 4$/)]);
  });
  it('in a LightAct project that was never saved, which has no path to know it by', async () => {
    useLightactApi.setState({ project: { path: '', name: '' } });
    play(); await settle();
    expect(told()).toEqual([]);
    expect(lines.some((l) => l.startsWith('warn') && l.includes('save'))).toBe(true);
  });
  it('from a STANDBY computer, and nothing by itself at the takeover', async () => {
    pageRole('standby');
    asTransportMirror(() => play()); await settle(); step(1000); asTransportMirror(() => seekTo(20)); await settle();
    expect(told()).toEqual([]);
    expect(lines.filter((l) => /LightAct/.test(l))).toEqual([]);
    pageRole('live'); step(1000); await settle();
    expect(told()).toEqual([]);
    pause(); await settle();
    expect(told()).toEqual(['pause 2']);
  });
  it('that still waits, once the row is on OSC, on TC CHASE or off: it is taken back', async () => {
    for (const patch of [{ via: undefined }, { chase: true }, { on: false }]) {
      rows(la()); await settle();
      play(); await settle(); told(); drops = 0;
      useSettings.getState().updateTransportApp('la', patch); await settle();
      expect(drops).toBe(1);
      pause(); await settle();
      expect(told()).toEqual([]);
    }
    rows(la()); await settle(); drops = 0;
    useSettings.getState().updateTransportApp('la', { name: 'LightAct 2' }); await settle();
    expect(drops).toBe(0);
  });
  it('a command the link does not take is said', async () => {
    answer = { ok: false, error: 'not-connected' };
    play(); await settle();
    expect(lines.some((l) => l.startsWith('warn') && l.includes('not sent'))).toBe(true);
  });
});

describe('a row set from OSC to API while the song plays', () => {
  it('pauses the song\'s timeline over the API: it received its play over OSC', async () => {
    rows(la({ via: undefined }));
    play(); await settle();
    expect(osc().length).toBeGreaterThan(0);
    useSettings.getState().updateTransportApp('la', { via: 'api' }); sent.length = 0;
    step(1000); pause(); await settle();
    expect(told()).toEqual(['pause 2']);
    expect(osc()).toEqual([]);
  });
});

describe('a stop that did not get through', () => {
  it('goes out at the next press, before the next song plays: two timelines never run at once', async () => {
    play(); await settle(); told();
    answer = { ok: false, error: 'not-connected' };                      // the link is gone, the page has not heard yet
    step(4000); switchTo(B, 1); await settle(); told();
    useLightactApi.setState({ state: 'down', reason: 'lost', project: null, timelines: [] });
    answer = { ok: true };
    useLightactApi.setState(LINK); await settle();
    expect(told()).toEqual([]);                                          // nothing by itself
    play(); await settle();
    expect(told()).toEqual(['stop 2, seek 2 0', 'seek 7 0, play 7']);
    pause(); await settle(); told(); play(); await settle();
    expect(told().filter((t) => / 2\b/.test(t))).toEqual([]);            // once
  });
  it('nor one the link took and could not send; its own song played again needs no stop first', async () => {
    play(); await settle(); told();
    step(4000); pause(); await settle(); told();
    apiFault({ do: 'pause', id: 2, why: 'unsent' });
    switchTo(B, 1); play(); await settle();
    expect(told()).toEqual(['stop 2, seek 2 0', 'seek 7 0, play 7']);
    apiFault({ do: 'play', id: 7, why: 'unsent' });
    step(1000); pause(); await settle();
    expect(told()).toEqual([]);                                          // 7 never received its play
    apiFault({ do: 'stop', id: 7, why: 'unsent' });
    play(); await settle();
    expect(told()).toEqual([expect.stringMatching(/^seek 7 [\d.]+, play 7$/)]);
  });
  it('one LightAct did not answer may have been done: it is not sent again', async () => {
    play(); await settle(); step(4000); pause(); await settle(); told();
    apiFault({ do: 'pause', id: 2, why: 'unanswered' });
    switchTo(B, 1); play(); await settle();
    expect(told()).toEqual(['stop 2, seek 2 0', 'seek 7 0, play 7']);     // as for any paused song
    apiFault({ do: 'stop', id: 2, why: 'unanswered' });
    step(1000); pause(); await settle(); play(); await settle();
    expect(told().filter((t) => / 2\b/.test(t))).toEqual([]);
  });
});

describe('the project is saved under another name while the song plays', () => {
  it('the timeline is the same one: it still gets its pause, and its stop at a song change', async () => {
    play(); await settle(); told();
    useLightactApi.setState({ revision: 2, project: { path: 'C:/Shows/Northline v2.la', name: 'Northline v2' } });
    step(1000); pause(); await settle();
    expect(calls[0].project).toBe('C:/Shows/Northline v2.la');
    expect(told()).toEqual(['pause 2']);
    play(); await settle(); told();
    useLightactApi.setState({ revision: 3, project: { path: 'C:/Shows/Northline v3.la', name: 'Northline v3' } });
    step(1000); switchTo(B, 1); play(); await settle();
    expect(told()).toEqual(['stop 2, seek 2 0', 'seek 7 0, play 7']);
  });
  it('another project gets nothing, and the LOG says so', async () => {
    play(); await settle(); told(); lines.length = 0;
    useLightactApi.setState({ revision: 2, project: { path: 'C:/Shows/Low Tide.la', name: 'Low Tide' }, timelines: [{ id: 2, name: 'Something else', duration: 9 }] });
    step(1000); pause(); await settle();
    expect(told()).toEqual([]);
    expect(lines.filter((l) => l.startsWith('warn'))).toEqual(['warn LightAct · pause not sent: LightAct has another project open than the one "Glass Harbor" was played in']);
  });
});

describe('a steady TEMPO', () => {
  it('sends nothing by itself: LightAct plays at its own speed until the next press', async () => {
    setRateV(110); play(); await settle(); told();
    for (let i = 0; i < 20; i++) { step(1000); await settle(); }
    expect(told()).toEqual([]);
  });
});

describe('a filler', () => {
  beforeEach(() => { useApp.getState().addSong({ id: F, name: 'Changeover', dur: 8, bpm: 120, nEv: 0, source: '', filler: { bars: 4, bpm: 120 } } as never, { activate: false }); });
  it('plays its own timeline from 0, after the song\'s has stopped, and is stopped when it ends', async () => {
    play(); await settle(); told();
    step(3000); pause(); useFillers.setState({ running: F }); await settle();
    expect(told()).toEqual(['pause 2', 'stop 2, seek 2 0', 'seek 9 0, play 9']);
    useFillers.setState({ running: null }); await settle();
    expect(told()).toEqual(['stop 9, seek 9 0']);
    expect(osc()).toEqual([]);
  });
  it('the OSC address typed for it is not used, and a filler without a timeline is no fault', async () => {
    rows(la({ songAddr: { [F]: { play: '/la/playctrl/timeline/9/play' } } }));
    useLightactApi.setState({ timelines: TIMELINES.slice(0, 2) });
    useFillers.setState({ running: F }); await settle(); useFillers.setState({ running: null }); await settle();
    expect(told()).toEqual([]);
    expect(osc()).toEqual([]);
    expect(lines.filter((l) => l.startsWith('warn'))).toEqual([]);
  });
});

describe('cue triggers', () => {
  const sec = (id: number, timelineId: number, name: string, start: number, cue: [number, number, number]) => ({ id, timelineId, name, start, end: start + 5, cueX: cue[0], cueY: cue[1], cueZ: cue[2] });
  const SECTIONS = [sec(31, 2, 'Verse', 3, [1, 2, 3]), sec(32, 2, 'Drop', 20, [1, 2, 4]), sec(33, 7, 'Verse', 0, [1, 2, 3]), sec(34, 9, 'House lights', 0, [9, 0, 0]), sec(35, 7, 'Twice', 1, [5, 5, 5]), sec(36, 9, 'Twice', 1, [5, 5, 5]), sec(37, 2, 'No number', 40, [-1, -1, -1])];
  const cue = (at: number, id: string, name?: string) => ({ id: `c${at}`, at, cue: id, ...(name && { name }) });
  const cues = (...list: ReturnType<typeof cue>[]) => rows(la({ songCues: { [A]: list } }));
  const run = async (ms: number) => { for (; ms > 0; ms -= 100) step(Math.min(ms, 100)); await settle(); };
  const warned = () => lines.filter((l) => l.startsWith('warn'));
  beforeEach(() => { useLightactApi.setState({ ...LINK, sections: SECTIONS }); });

  it('fires the section with its cue number, in the song\'s own timeline, by its id — once, and no OSC', async () => {
    cues(cue(3, '1.2.3', 'Verse'));
    play(); await settle(); await run(2000); told();
    await run(1100);
    expect(calls).toEqual([{ project: SHOW, steps: [{ do: 'trigger', id: 31 }] }]);
    told(); step(1000); step(1000); await settle();
    expect(told()).toEqual([]);
    expect(osc()).toEqual([]);
    expect(lines).toContain('info → LightAct · cue 1.2.3 (Verse) @ 0:03.00 (API)');
  });
  it('one at the start of the song fires after its play', async () => {
    cues(cue(0, '1.2.3'));
    play(); await settle(); step(); await settle();
    expect(told()).toEqual(['seek 2 0, play 2', 'trigger 31']);
  });
  it('the full OSC address of a cue is the same cue', async () => {
    cues(cue(3, ' /la/playctrl/cue/1.2.4 '));
    play(); await settle(); told(); await run(3100);
    expect(told()).toEqual(['trigger 32']);
  });
  it('a seek past one does not fire it', async () => {
    cues(cue(3, '1.2.3'));
    play(); await settle(); step(1000); seekTo(10); await settle(); told(); step(1000); await settle();
    expect(told()).toEqual([]);
  });
  it('a cue in another timeline is fired there; the song\'s own still gets its pause', async () => {
    cues(cue(3, '9.0.0'));
    play(); await settle(); told(); await run(3100);
    expect(told()).toEqual(['trigger 34']);
    step(1000); pause(); await settle();
    expect(told()).toEqual(['pause 2']);
  });
  it('no section of that number, several of it, or an address of its own: nothing is fired, and the LOG says why', async () => {
    cues(cue(1, '8.8.8'), cue(2, '5.5.5'), cue(3, '/my/cue'), cue(4, ''), cue(5, '-1.-1.-1'));
    play(); await settle(); told();
    for (let i = 0; i < 6; i++) { step(1000); await settle(); }
    expect(told()).toEqual([]);
    expect(warned()).toEqual([
      'warn LightAct · cue 8.8.8 not fired: no section has this cue number in Northline',
      'warn LightAct · cue 5.5.5 not fired: 2 sections have this cue number in Northline (Twice, Twice), and none is in the song\'s own timeline',
      'warn LightAct · cue /my/cue not fired: over the API a cue goes by its section\'s cue number (1.2.3), not by an address of your own',
      'warn LightAct · cue -1.-1.-1 not fired: no section has this cue number in Northline',
    ]);
  });
  it('two of one number in the song\'s own timeline: neither', async () => {
    useLightactApi.setState({ sections: [...SECTIONS, sec(38, 2, 'Verse 2', 30, [1, 2, 3])] });
    cues(cue(1, '1.2.3'));
    play(); await settle(); told(); await run(1100);
    expect(told()).toEqual([]);
    expect(warned()).toEqual(['warn LightAct · cue 1.2.3 not fired: 2 sections of the song\'s timeline have this cue number (Verse, Verse 2)']);
  });
  it('while the link is down: not fired, not later either, and said', async () => {
    cues(cue(3, '1.2.3'));
    play(); await settle(); told();
    useLightactApi.setState({ state: 'down', reason: 'lost', project: null, timelines: [], sections: [] });
    await run(3100);
    useLightactApi.setState({ ...LINK, sections: SECTIONS }); step(1000); await settle();
    expect(told()).toEqual([]);
    expect(warned().some((l) => l.includes('cue 1.2.3 not fired: not connected'))).toBe(true);
  });
  it('with TC CHASE on, on a row that is off, and from a STANDBY computer: none', async () => {
    for (const patch of [{ chase: true }, { on: false }]) {
      rows(la({ songCues: { [A]: [cue(3, '1.2.3')] }, ...patch }));
      seekTo(0); play(); await settle(); await run(3100); pause(); await settle();
      expect(told()).toEqual([]);
    }
    cues(cue(3, '1.2.3')); seekTo(0); await settle(); told();
    pageRole('standby');
    asTransportMirror(() => play()); await settle(); await run(3100);
    expect(told()).toEqual([]);
    expect(warned()).toEqual([]);
  });
  it('at a handover the old LIVE computer\'s cues are not fired again; the next one is', async () => {
    cues(cue(3, '1.2.3'), cue(6, '1.2.4'));
    pageRole('standby');
    asTransportMirror(() => { seekTo(2.9); play(); }); await settle(); step(20); await settle();
    setCueFloor({ songId: A, sec: 3.2 }); pageRole('live');
    step(200); await settle();
    expect(told()).toEqual([]);
    await run(3000);
    expect(told()).toEqual(['trigger 32']);
  });
  it('it is the song\'s play too: a timeline whose play had nowhere to go gets its pause', async () => {
    cues(cue(3, '1.2.3'));
    useLightactApi.setState({ state: 'down', reason: 'closed', project: null, timelines: [], sections: [] });
    play(); await settle();
    useLightactApi.setState({ ...LINK, sections: SECTIONS });
    await run(3100); step(1000); pause(); await settle();
    expect(told()).toEqual(['trigger 31', 'pause 2']);
  });
  it('one LightAct refused is no play', async () => {
    cues(cue(3, '1.2.3'));
    useLightactApi.setState({ state: 'down', reason: 'closed', project: null, timelines: [], sections: [] });
    play(); await settle();
    useLightactApi.setState({ ...LINK, sections: SECTIONS });
    await run(3100); told();
    apiFault({ do: 'trigger', id: 31, why: 'refused' });
    step(1000); pause(); await settle();
    expect(told()).toEqual([]);
  });
  it('a follower\'s small correction does not undo a cue that put LightAct elsewhere than the song; a jump does', async () => {
    cues(cue(3, '1.2.4'));                                            // the section starts at 20 s
    play(); await settle(); await run(3100); told();
    for (let i = 0; i < 4; i++) { step(1000); withJumpCause('deck', () => seekTo(now() + 0.1)); await settle(); }
    expect(told()).toEqual([]);
    for (let i = 0; i < 2; i++) { step(1000); withJumpCause('deck', () => seekTo(now() + 0.1)); await settle(); }
    const [fix] = told();                                             // half a second apart: set right, 17 s ahead of the song as the cue put it
    expect(Number(fix?.split(' ')[2]) - now()).toBeCloseTo(16.9, 0);
    seekTo(10); await settle();
    expect(told()).toEqual(['seek 2 10']);
  });
  it('a play and a cue that both came to nothing: no pause; a cue refused in a song that plays: its pause', async () => {
    cues(cue(1, '1.2.3'), cue(3, '1.2.4'));
    play(); await settle(); await run(1100); told();
    apiFault({ do: 'play', id: 2, why: 'unsent' }); apiFault({ do: 'trigger', id: 31, why: 'unsent' });
    pause(); await settle();
    expect(told()).toEqual([]);
    seekTo(0); play(); await settle(); await run(3100); told();
    apiFault({ do: 'trigger', id: 32, why: 'late' });
    pause(); await settle();
    expect(told()).toEqual(['pause 2']);
  });
  it('a row set from OSC to API while the song plays: a cue LightAct refused does not cost the timeline its pause', async () => {
    const songCues = { [A]: [cue(3, '1.2.3')] };
    rows(la({ via: undefined, songCues }));
    play(); await settle(); await run(1000);
    useSettings.getState().updateTransportApp('la', { via: 'api' }); told();
    await run(2100);
    expect(told()).toEqual(['trigger 31']);
    apiFault({ do: 'trigger', id: 31, why: 'refused' });
    pause(); await settle();
    expect(told()).toEqual(['pause 2']);
  });
  it('a timeline a cue plays again is not stopped for a pause that failed before', async () => {
    cues(cue(3, '1.2.3'));
    play(); await settle(); await run(2000); pause(); await settle();
    useLightactApi.setState({ state: 'down', reason: 'lost', project: null, timelines: [], sections: [] });
    play(); await settle(); told();
    useLightactApi.setState({ ...LINK, sections: SECTIONS });
    await run(1100);
    expect(told()).toEqual(['trigger 31']);
    apiFault({ do: 'pause', id: 2, why: 'unsent' });                  // told only now
    pause(); await settle();
    expect(told()).toEqual(['pause 2']);
  });
  it('one in the very last moment of the song, or of a loop at its end, does not come after the stop or the jump back', async () => {
    cues(cue(59.99, '1.2.3'), cue(59.99, '9.0.0'));
    seekTo(59); play(); await settle(); await run(900); told();
    // the audio ends between two frames: the stop goes out first, the frame after it finds what the run still had
    perf.step(200); onReachedEnd(); await settle();
    const first = told();
    transportOutTick(now(), useTransport.getState().playing); await settle();
    expect(first).toEqual(['stop 2, seek 2 0']);
    expect(told()).toEqual(['trigger 34']);                           // the one in another timeline still fires
  });
  it('a timeline still owed its stop gets it before a cue plays the next song\'s', async () => {
    rows(la({ songCues: { [B]: [cue(3, '1.2.3')] } }));
    play(); await settle(); step(4000); told();
    useLightactApi.setState({ state: 'down', reason: 'lost', project: null, timelines: [], sections: [] });
    switchTo(B, 1); play(); await settle();
    useLightactApi.setState({ ...LINK, sections: SECTIONS });
    await run(3100);
    expect(told()).toEqual(['stop 2, seek 2 0', 'trigger 33']);
  });
});

describe('LightAct\'s own time beside StruKture\'s', () => {
  const heard = (time: number, state = 'playing', age = 0) => useLightactReading.setState({ reading: { at: performance.now() - age, by: new Map([[2, { state, time }]]) } });
  afterEach(() => useLightactReading.setState({ reading: null }));

  it('runs on from the last reading while it plays, stands while it does not, and stops when LightAct says nothing for a second', () => {
    heard(12.5, 'playing', 100);
    expect(timelineTime(2)).toMatchObject({ state: 'playing' });
    expect(timelineTime(2)!.time).toBeCloseTo(12.6, 5);
    perf.step(300);
    expect(timelineTime(2)!.time).toBeCloseTo(12.9, 5);
    perf.step(5000);
    expect(timelineTime(2)!.time).toBe(12.5);
    expect(timeDifference(2)).toBe('…');
    heard(3, 'paused'); perf.step(500);
    expect(timelineTime(2)!.time).toBe(3);
    expect(timelineTime(99)).toBeNull();
  });
  it('the difference is LightAct less StruKture, in words', async () => {
    seekTo(10); play(); await settle(); step(1000);
    heard(10.97); expect(timeDifference(2)).toBe('0.03 s behind');
    perf.step(200); expect(timeDifference(2)).toBe('0.03 s behind');
    heard(now() + 0.25); expect(timeDifference(2)).toBe('0.25 s ahead');
    heard(now() + 0.003); expect(timeDifference(2)).toBe('in step');
    heard(now() - 75.26); expect(timeDifference(2)).toBe('75.3 s behind');
    heard(5, 'paused'); expect(timeDifference(2)).toBe('LightAct stands still');
    step(1000); pause(); await settle(); perf.step(500);
    heard(5); expect(timeDifference(2)).toBe('LightAct plays on');
    heard(now(), 'paused'); expect(timeDifference(2)).toBe('in step');
  });
  it('right after a play, a jump or a cue there is none: what LightAct said is from before it', async () => {
    rows(la({ via: undefined, songCues: { [A]: [{ id: 'c1', at: 31, cue: '1.2.3' }] } }));      // an OSC row the same
    play(); await settle(); step(1000); heard(1); expect(timeDifference(2)).toBe('in step');
    seekTo(30); await settle();
    expect(timeDifference(2)).toBe('…');
    step(50); heard(1.05); expect(timeDifference(2)).toBe('…');
    step(200); heard(30.2); expect(timeDifference(2)).toBe('0.05 s behind');
    for (let i = 0; i < 8; i++) step(100);
    heard(31.05); expect(timeDifference(2)).toBe('…');                // the cue at 31
    perf.step(300); heard(now() - 0.02); expect(timeDifference(2)).toBe('0.02 s behind');
    withJumpCause('deck', () => seekTo(now() + 0.1)); await settle();
    expect(timeDifference(2)).toBe('0.12 s behind');                  // a follower's small correction is no jump
  });
});

describe('OSC', () => {
  const run = async () => {
    play(); await settle(); step(1000); seekTo(20); await settle(); switchTo(B, 1); play(); await settle(); step(20); step(6000); pause(); await settle();
    useFillers.setState({ running: F }); await settle(); useFillers.setState({ running: null }); await settle();
    const out = JSON.stringify(sent); sent = [];
    switchTo(A, 0); seekTo(0); await settle(); sent = [];
    return out;
  };
  it('the other rows send exactly what they send without an API row; an OSC LightAct row too', async () => {
    const cues = { songCues: { [B]: [{ id: 'c1', at: 3, cue: '1.2.3', name: 'Verse' }] }, songAddr: { [F]: { play: '/la/playctrl/timeline/9/play' } } };
    const byOsc = la({ id: 'la2', port: '8011', via: undefined, ...cues });
    rows(td(), byOsc);
    const before = await run();
    expect(before).toContain('/la/playctrl/timeline/nightsignal/play');
    expect(before).toContain('/la/playctrl/cue/1.2.3');
    expect(told()).toEqual([]);                                       // and nothing over the API
    rows(td(), byOsc, la(cues));
    expect(await run()).toBe(before);
    expect(told().length).toBeGreaterThan(4);
  });
  it('an API row builds no packet of any kind', () => {
    const app = la({ streamTime: true, songCues: { [A]: [{ id: 'c1', at: 3, cue: '1.2.3' }] }, songAddr: { [F]: { play: '/x/play' } } });
    for (const cmd of ['play', 'pause', 'stop', 'seek', 'time', 'bpm', 'song', 'layer'] as const) expect(transportPackets(cmd, 1, [app], A)).toEqual([]);
    expect(fillerCuePackets('play', F, [app])).toEqual([]);
    expect(cueTriggerPackets(2, 4, [app], A)).toEqual({ packets: [], fired: [] });
    expect(transportPackets('play', undefined, [{ ...app, via: undefined }], A)).toHaveLength(1);
    // only a LightAct row has the choice
    expect(transportPackets('play', undefined, [{ ...td(), via: 'api' }], A)).toHaveLength(1);
  });
});

it('the TEST buttons reach an API row', async () => {
  sendTestPlay(); await settle();
  expect(told()).toEqual(['seek 2 0, play 2']);
  sendTestStop(); await settle();
  expect(told()).toEqual(['stop 2, seek 2 0']);
});
