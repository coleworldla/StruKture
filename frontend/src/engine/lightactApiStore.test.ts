/** LIGHTACT API: the link is wanted while a LightAct row is on and points at this computer; the page only reads it. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const calls: [string, unknown[]][] = [];
let status: Record<string, unknown> = {};
let addresses: string[] = [];
let slow: Promise<void> | null = null;
vi.mock('@/bridge/juce', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/bridge/juce')>(),
  isNative: () => true,
  invoke: async (name: string, args: unknown[] = []) => {
    calls.push([name, args]);
    if (name === 'netAddresses') return addresses;
    if (name === 'lightactApiStop') return { state: 'off', revision: 0 };
    if (name === 'lightactApiStart') return { ...status, state: 'connecting', project: null, revision: 0, timelines: [], sections: [] };
    if (name === 'lightactApiStatus') {
      const answer = { ...status };
      if (args[0] === answer.revision) { delete answer.timelines; delete answer.sections; }
      if (slow) await slow;
      return answer;
    }
    return {};
  },
}));

const logged: string[] = [];
vi.mock('@/log/log', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/log/log')>(),
  log: (level: string, _src: string, msg: string) => { logged.push(`${level} ${msg}`); }, logRepeat: (level: string, _src: string, _key: string, msg: string) => { logged.push(`${level} ${msg}`); },
}));

const { useSettings, defaultSettings } = await import('@/settings/settings');
const { useApp } = await import('@/store/app');
const { songDataFor } = await import('./state');
const { chooseVia, fillerMatches, holdLightactApi, onApiFault, lightactApiTick, matchOf, pickTimeline, retryLightactApi, startLightactApi, stopLightactApi, songMatches, useLightactApi, useLightactReading, watchLightactTime } = await import('./lightactApiStore');

const la = () => useSettings.getState().set.transportApps.find((a) => a.id === 'tapp_lightact')!;
const row = (patch: object) => useSettings.getState().updateTransportApp('tapp_lightact', patch);
const names = () => calls.map(([n]) => n);
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const CONNECTED = { state: 'connected', reason: '', detail: '', stalled: false, version: '4.1.0', revision: 3, project: { path: 'C:/Shows/Northline.la', name: 'Northline' }, timelines: [{ id: 2, name: 'Glass Harbor', duration: 200 }, { id: 5, name: 'Low Tide Live', duration: 90 }], sections: [] };

beforeEach(async () => {
  vi.useFakeTimers();
  calls.length = 0; addresses = []; slow = null; status = { ...CONNECTED };
  useSettings.setState({ set: defaultSettings() });
  useApp.setState({ songs: [{ id: 'a', name: 'Glass Harbor' }, { id: 'b', name: 'Low Tide' }, { id: 'f', name: 'Changeover', filler: { loopBars: 4 } }] as never });
});
afterEach(async () => { stopLightactApi(); await settle(); vi.useRealTimers(); });

describe('when the link is wanted', () => {
  it('not while the row is off, or another computer\'s', async () => {
    startLightactApi(); await settle();
    row({ on: true }); await settle();              // the factory row: 10.0.1.50
    await vi.advanceTimersByTimeAsync(3000);
    expect(names()).not.toContain('lightactApiStart');
    expect(useLightactApi.getState().state).toBe('off');
  });
  it('while a LightAct row is on with this computer as its host, and no longer after', async () => {
    startLightactApi();
    row({ on: true, host: '127.0.0.1' }); await settle();
    expect(names().filter((n) => n === 'lightactApiStart')).toHaveLength(1);
    row({ name: 'LightAct FOH' }); await settle();
    expect(names().filter((n) => n === 'lightactApiStart')).toHaveLength(1);
    row({ on: false }); await settle();
    expect(names().at(-1)).toBe('lightactApiStop');
    expect(useLightactApi.getState()).toMatchObject({ state: 'off', project: null, timelines: [] });
  });
  it('a row on this computer\'s own network address counts', async () => {
    addresses = ['10.0.1.50'];
    startLightactApi(); row({ on: true }); await settle();
    expect(names()).toContain('lightactApiStart');
  });
  it('while the LIGHTACT BRIDGE panel holds it, with no row on; a row that is on keeps it after', async () => {
    startLightactApi(); await settle();
    const first = holdLightactApi(), second = holdLightactApi(); await settle();
    expect(names().filter((n) => n === 'lightactApiStart')).toHaveLength(1);
    first(); first(); await settle();
    expect(names()).not.toContain('lightactApiStop');
    second(); await settle();
    expect(names().at(-1)).toBe('lightactApiStop');
    const again = holdLightactApi();
    row({ on: true, host: '127.0.0.1' }); await settle();
    calls.length = 0; again(); await settle();
    expect(names()).not.toContain('lightactApiStop');
  });
  it('held by the panel only, a LightAct that is not there is not told in the LOG', async () => {
    logged.length = 0; status = { ...CONNECTED, state: 'down', reason: 'closed', project: null };
    startLightactApi(); const let_go = holdLightactApi(); await settle();
    await vi.advanceTimersByTimeAsync(3000);
    expect(useLightactApi.getState().state).toBe('down');
    expect(logged).toEqual([]);
    let_go();
  });
  it('another app\'s row on this computer does not', async () => {
    startLightactApi(); useSettings.getState().updateTransportApp('tapp_td', { on: true }); await settle();
    expect(names()).not.toContain('lightactApiStart');
  });
});

describe('reading it', () => {
  const connect = async () => { startLightactApi(); row({ on: true, host: '127.0.0.1' }); await settle(); await vi.advanceTimersByTimeAsync(1000); await settle(); };
  it('keeps the lists while the revision stands, and asks only for what changed', async () => {
    await connect();
    expect(useLightactApi.getState()).toMatchObject({ state: 'connected', revision: 3, project: { name: 'Northline' } });
    expect(useLightactApi.getState().timelines).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1000); await settle();
    expect(calls.filter(([n]) => n === 'lightactApiStatus').at(-1)![1]).toEqual([3]);
    expect(useLightactApi.getState().timelines).toHaveLength(2);
    status = { ...CONNECTED, revision: 4, timelines: [] };
    await vi.advanceTimersByTimeAsync(1000); await settle();
    expect(useLightactApi.getState().timelines).toHaveLength(0);
  });
  it('the same answer again redraws nothing', async () => {
    await connect();
    let changes = 0;
    const off = useLightactApi.subscribe(() => { changes++; });
    await vi.advanceTimersByTimeAsync(5000); await settle();
    off();
    expect(changes).toBe(0);
  });
  it('an answer that comes after the row went off is dropped', async () => {
    await connect();
    let go = () => {};
    slow = new Promise<void>((r) => { go = r; });
    void lightactApiTick(); await settle();
    row({ on: false }); await settle();
    go(); await settle();
    expect(useLightactApi.getState()).toMatchObject({ state: 'off', project: null });
  });
  it('by itself calls nothing but its own three functions and the address list', async () => {
    await connect();
    retryLightactApi(); await settle();
    row({ on: false }); await settle();
    expect(new Set(names().filter((n) => /lightact/i.test(n)))).toEqual(new Set(['lightactApiStart', 'lightactApiStatus', 'lightactApiStop']));
  });
  it('a command that went wrong is told once, in words; what went wrong before the link was up is no news', async () => {
    const lines = () => logged.filter((l) => l.startsWith('warn LIGHTACT API'));
    logged.length = 0;
    const old = { n: 4, do: 'play', id: 2, why: 'unanswered', detail: 'lost' };
    status = { ...CONNECTED, faults: [old] };
    await connect();
    expect(lines()).toEqual([]);
    status = { ...CONNECTED, faults: [old, { n: 5, do: 'seek', id: 2, why: 'refused', detail: 'Timeline not found' }, { n: 6, do: 'play', id: 5, why: 'unanswered', detail: 'no-answer' },
      { n: 7, do: 'stop', id: 99, why: 'unsent', detail: 'lost' }, { n: 8, do: 'play', id: 2, why: 'project', detail: 'C:/Shows/Low Tide.la' }, { n: 9, do: 'play', id: 2, why: 'standby', detail: '' }] };
    await vi.advanceTimersByTimeAsync(3000); await settle();
    expect(lines()).toEqual([
      'warn LIGHTACT API · LightAct refused seek "Glass Harbor": Timeline not found',
      'warn LIGHTACT API · LightAct gave no answer to play "Low Tide Live": it may not have done it, and it is not sent again',
      'warn LIGHTACT API · stop timeline 99 was not sent: LightAct closed the connection — trying again',
      'warn LIGHTACT API · play "Glass Harbor" was not sent: LightAct has another project open',
    ]);
  });
  it('what the link stopped because it stood on Pause is told once, by name; what it stopped before the link was up is no news', async () => {
    status = { ...CONNECTED, stopped: [{ n: 4, id: 2 }] };
    startLightactApi(); row({ on: true, host: '127.0.0.1' }); await settle(); await vi.advanceTimersByTimeAsync(1000);
    const of = () => logged.filter((l) => l.includes('stopped'));
    expect(of()).toEqual([]);
    status = { ...status, stopped: [{ n: 4, id: 2 }, { n: 5, id: 5 }] };
    await vi.advanceTimersByTimeAsync(3000);
    expect(of()).toEqual(['info LIGHTACT API · stopped "Low Tide Live": it was on Pause, and LightAct goes on drawing a paused timeline']);
    status = { ...status, stopped: [6, 7, 8, 9, 10].map((n) => ({ n, id: n % 2 ? 5 : 2 })) };
    await vi.advanceTimersByTimeAsync(3000);
    expect(of().slice(1)).toEqual(['info LIGHTACT API · stopped "Glass Harbor", "Low Tide Live", "Glass Harbor" and 2 more: they were on Pause, and LightAct goes on drawing a paused timeline']);
    status = { ...CONNECTED }; await vi.advanceTimersByTimeAsync(3000);
    expect(of()).toHaveLength(2);
  });
  it('LightAct\'s own time is asked for four times a second while somebody shows it, and only then', async () => {
    await connect();
    const asks = () => calls.filter(([n]) => n === 'lightactApiStatus').map(([, a]) => a);
    calls.length = 0;
    await vi.advanceTimersByTimeAsync(3000); await settle();
    expect(asks()).toEqual([[3], [3], [3]]);
    expect(useLightactReading.getState().reading).toBeNull();
    status = { ...CONNECTED, clock: { age: 40, timelines: [{ id: 2, state: 'playing', time: 12.5 }] } };
    calls.length = 0;
    const a = watchLightactTime(), b = watchLightactTime();
    await settle();
    expect(asks()).toEqual([[3, true]]);                               // at once
    const { reading } = useLightactReading.getState();
    expect(reading!.at).toBeCloseTo(performance.now() - 40, 0);
    expect(reading!.by.get(2)).toEqual({ state: 'playing', time: 12.5 });
    a(); calls.length = 0;
    await vi.advanceTimersByTimeAsync(1000); await settle();
    expect(asks().length).toBeGreaterThanOrEqual(4);
    expect(asks().every((x) => x[1] === true)).toBe(true);
    b(); b(); calls.length = 0;
    await vi.advanceTimersByTimeAsync(2000); await settle();
    expect(asks()).toEqual([[3], [3]]);
  });
  it('a time is not kept once the link is lost or switched off', async () => {
    status = { ...CONNECTED, clock: { age: 0, timelines: [{ id: 2, state: 'paused', time: 1 }] } };
    await connect();
    const stop = watchLightactTime(); await settle();
    expect(useLightactReading.getState().reading).not.toBeNull();
    status = { ...CONNECTED, state: 'down', reason: 'lost', project: null, revision: 5, timelines: [], sections: [] };
    await vi.advanceTimersByTimeAsync(300); await settle();
    expect(useLightactReading.getState().reading).toBeNull();
    status = { ...CONNECTED, clock: { age: 0, timelines: [{ id: 2, state: 'paused', time: 1 }] } };
    await vi.advanceTimersByTimeAsync(300); await settle();
    expect(useLightactReading.getState().reading).not.toBeNull();
    row({ on: false }); await settle();
    expect(useLightactReading.getState().reading).toBeNull();
    stop();
  });
  it('a cue that went wrong is told by its section\'s name', async () => {
    logged.length = 0;
    const sections = [{ id: 2, timelineId: 5, name: 'Drop', start: 1, end: 2, cueX: 1, cueY: 2, cueZ: 3 }];
    status = { ...CONNECTED, sections, faults: [] };
    await connect();
    status = { ...CONNECTED, sections, faults: [{ n: 1, do: 'trigger', id: 2, why: 'refused', detail: 'Section not found' }, { n: 2, do: 'trigger', id: 44, why: 'unsent', detail: 'lost' }, { n: 3, do: 'trigger', id: 2, why: 'late', detail: '' }] };
    await vi.advanceTimersByTimeAsync(3000); await settle();
    expect(logged.filter((l) => l.startsWith('warn LIGHTACT API'))).toEqual([
      'warn LIGHTACT API · LightAct refused cue "Drop": Section not found',
      'warn LIGHTACT API · cue of section 44 was not sent: LightAct closed the connection — trying again',
      'warn LIGHTACT API · cue "Drop" was not fired: LightAct did not answer when it was due, and by now it would jump back in the song',
    ]);
  });
  it('one meant for the project before is told by the name it had there; one taken back says so', async () => {
    logged.length = 0;
    status = { ...CONNECTED, faults: [] };
    const heard: string[] = [];
    onApiFault((f) => heard.push(`${f.do} ${f.id} ${f.why}`));
    await connect();
    status = { ...CONNECTED, revision: 9, project: { path: 'C:/Shows/Low Tide.la', name: 'Low Tide' }, timelines: [{ id: 2, name: 'Paper Moons', duration: 9 }],
      faults: [{ n: 1, do: 'play', id: 2, why: 'project', detail: 'C:/Shows/Low Tide.la' }, { n: 2, do: 'stop', id: 2, why: 'dropped', detail: '' }] };
    await vi.advanceTimersByTimeAsync(3000); await settle();
    expect(logged.filter((l) => l.startsWith('warn LIGHTACT API'))).toEqual([
      'warn LIGHTACT API · play "Glass Harbor" was not sent: LightAct has another project open',
      'warn LIGHTACT API · stop "Glass Harbor" was not sent: the row is no longer driven over the API',
    ]);
    expect(heard).toEqual(['play 2 project', 'stop 2 dropped']);
    onApiFault(() => {});
  });
  it('the LOG says a change once, not every second', async () => {
    const lines = () => logged.filter((l) => l.includes('LIGHTACT API ·'));
    logged.length = 0;
    await connect();
    await vi.advanceTimersByTimeAsync(5000); await settle();
    expect(lines()).toEqual(['info LIGHTACT API · connected · Northline']);
    status = { ...CONNECTED, state: 'down', reason: 'lost', project: null, revision: 5, timelines: [], sections: [] };
    await vi.advanceTimersByTimeAsync(4000); await settle();
    expect(lines()).toHaveLength(2);
    expect(lines()[1]).toBe('warn LIGHTACT API · not connected · LightAct closed the connection — trying again');
  });
});

describe('songs and timelines', () => {
  beforeEach(async () => { startLightactApi(); row({ on: true, host: '127.0.0.1' }); await settle(); await vi.advanceTimersByTimeAsync(1000); await settle(); });
  it('every song but the fillers, matched by name; a part of a name waits for the user', () => {
    expect(songMatches(la()).map((m) => [m.songId, m.how])).toEqual([['a', 'name'], ['b', 'confirm']]);
  });
  it('no song is matched while the project has no timelines yet: LightAct names a project before it has read it', async () => {
    status = { ...CONNECTED, revision: 20, timelines: [] };
    await vi.advanceTimersByTimeAsync(1000); await settle();
    expect(songMatches(la())).toEqual([]);
  });
  it('one song asked for by itself: the others of the set list still count for a name LightAct cut', () => {
    const cut = 'Mara Vell & Juno Hale - Paper M';
    const add = (id: string, name: string) => useApp.getState().addSong({ id, name, dur: 60, bpm: 120, nEv: 0, source: '' }, { activate: false });
    useLightactApi.setState({ timelines: [{ id: 31, name: cut, duration: 60 }] });
    add('song_long', `${cut}oons (Extended)`);
    expect(matchOf(la(), 'song_long')).toMatchObject({ how: 'name', timeline: { id: 31 } });
    add('song_live', `${cut}oons (Live)`);
    expect(matchOf(la(), 'song_long')).toMatchObject({ how: 'confirm', timeline: null });
  });
  it('a pick is saved on the row, for this project only', async () => {
    pickTimeline('tapp_lightact', 'b', { id: 5, name: 'Low Tide Live' });
    expect(songMatches(la()).map((m) => m.how)).toEqual(['name', 'pick']);
    status = { ...CONNECTED, revision: 9, project: { path: 'C:/Shows/Other.la', name: 'Other' } };
    await vi.advanceTimersByTimeAsync(1000); await settle();
    expect(songMatches(la()).map((m) => m.how)).toEqual(['name', 'confirm']);
    status = { ...CONNECTED, revision: 10 };
    await vi.advanceTimersByTimeAsync(1000); await settle();
    expect(songMatches(la()).map((m) => m.how)).toEqual(['name', 'pick']);
    pickTimeline('tapp_lightact', 'b', null);
    expect(songMatches(la()).map((m) => m.how)).toEqual(['name', 'confirm']);
  });
  it('a pick goes along into the project a LIGHTACT BRIDGE export wrote', async () => {
    pickTimeline('tapp_lightact', 'b', { id: 5, name: 'Low Tide Live' });
    status = { ...CONNECTED, revision: 12, project: { path: 'C:/Shows/Northline__curves_20260920T033434372Z_77d7a37b.la', name: 'Northline__curves' } };
    await vi.advanceTimersByTimeAsync(1000); await settle();
    expect(songMatches(la())[1]).toMatchObject({ how: 'pick', timeline: { id: 5 } });
  });
  it('a project not saved yet: matched by name, and no pick is kept for it', async () => {
    status = { ...CONNECTED, revision: 11, project: { path: '', name: '' } };
    await vi.advanceTimersByTimeAsync(1000); await settle();
    pickTimeline('tapp_lightact', 'b', { id: 5, name: 'Low Tide Live' });
    expect(la().songTimelines).toBeUndefined();
    expect(songMatches(la()).map((m) => m.how)).toEqual(['name', 'confirm']);
  });
  it('the timeline LIGHTACT BRIDGE writes the song to in this project counts as the user\'s choice', () => {
    songDataFor('b').lightactPresets = [{ projectPath: 'c:\\shows\\northline.la', destination: { timelineId: 2 } }] as never;
    expect(songMatches(la())[1]).toMatchObject({ how: 'binding', timeline: { id: 2 } });
    // … but not one the bridge may have found by itself, from a part of the name
    songDataFor('b').lightactPresets = [{ projectPath: 'c:\\shows\\northline.la', destination: { timelineId: 5 } }] as never;
    expect(songMatches(la())[1]).toMatchObject({ how: 'confirm', timeline: null });
    songDataFor('b').lightactPresets = [];
  });
});

describe('OSC or API, the row\'s choice', () => {
  beforeEach(() => { useLightactApi.setState({ ...CONNECTED, state: 'connected' as const, own: [] }); row({ on: true, host: '127.0.0.1' }); });
  it('is OSC until the user says API, is kept on the row, and goes back', () => {
    expect(la().via).toBeUndefined();
    expect(chooseVia('tapp_lightact', 'api')).toBe(true);
    expect(la().via).toBe('api');
    expect(chooseVia('tapp_lightact', 'osc')).toBe(true);
    expect(la().via).toBeUndefined();
  });
  it('cannot be API while the row\'s host is another computer, or on another app\'s row', () => {
    row({ host: '10.0.1.50' });
    expect(chooseVia('tapp_lightact', 'api')).toBe(false);
    expect(chooseVia('tapp_td', 'api')).toBe(false);
    expect(useSettings.getState().set.transportApps.some((a) => a.via)).toBe(false);
  });
  it('another preset takes the choice away', () => {
    chooseVia('tapp_lightact', 'api');
    useSettings.getState().setTransportPreset('tapp_lightact', 'generic');
    expect(la().via).toBeUndefined();
  });
  it('a filler has a timeline by its name too, apart from the songs', () => {
    useLightactApi.setState({ timelines: [...CONNECTED.timelines, { id: 9, name: 'Changeover', duration: 600 }] });
    expect(songMatches(la()).map((m) => m.songId)).toEqual(['a', 'b']);
    expect(fillerMatches(la())).toMatchObject([{ songId: 'f', how: 'name', timeline: { id: 9 } }]);
    expect(matchOf(la(), 'f')?.timeline?.id).toBe(9);
    expect(matchOf(la(), 'nobody')).toBeUndefined();
  });
});
