/**
 * CREATE NOTCH PROJECT: which messages a show sends to Notch, the list as a history, the project file, and the button's
 * work on an open show (through the MCP tool), with the host's zip writer standing in.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface Zip { dest: string; entries: { name: string; src: string; level: number }[]; script: Uint8Array }
const host = vi.hoisted(() => ({ zips: [] as Zip[], native: true }));
vi.mock('@/bridge/juce', async (orig) => ({
  ...(await orig<typeof import('@/bridge/juce')>()),
  isNative: () => host.native,
  invoke: vi.fn(async (name: string, args: unknown[]) => {
    const { fs: files } = await import('@/persist/fs');
    if (name === 'packageCreateStart') {
      const [dest, entries] = args as [string, Zip['entries']];
      host.zips.push({ dest, entries, script: await files().readBinary(entries[0].src) });
      await files().writeBinary(dest, new Uint8Array([0x50, 0x4b, 3, 4]));
      return { ok: true, jobId: 'job1' };
    }
    if (name === 'packageJobStatus') return { ok: true, state: 'done', bytes: 4 };
    return undefined;
  }),
}));

import { fs, setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { defaultSettings, mergeSavedSettings, useSettings, type OscDest } from '@/settings/settings';
import { logEntries } from '@/log/log';
import { handleMcpRequest } from './mcp';
import { destFor, mappings, setMappings, type Mapping } from './routing';
import { compileRouteResponse, responseValue, validateRouteResponse } from './routeResponse';
import { setActiveSong, songDataFor } from './state';
import { useProject } from './projectStore';
import { useNotch } from './notchStore';
import { nextNotchOscList, notchOscAddressOk, notchOscCsv, notchOscMessages, notchOscStamp, notchOscPathLine, INT_AS_FLOAT, oscDfxScript, lanesWithoutRoute, parseNotchOscCsv, routeKey, routesToCopy, type NotchOscMessage } from './notchOsc';
import { destsWithNotch, notchIsHere, useNotchOsc } from './notchOscStore';

const route = (id: string, o: Partial<Mapping> = {}): Mapping => ({ id, src: 'AN·KICK', curve: 'kick', color: '#fff', target: 'TouchDesigner', addr: `/strukture/TD/${id}`, kind: 'OSC', on: true, songId: null, ...o });
const SONGS = [{ id: 's1', name: 'Low Tide' }, { id: 's2', name: 'Paper Moons' }];
const toNotch = (m: Mapping) => m.target === 'Notch';

describe('the messages', () => {
  it('one receiver for each address: named by song and source, the songs in set-list order, a lane\'s range as scale and offset', () => {
    const { messages, skipped } = notchOscMessages({
      songs: SONGS, toNotch, routes: [
        route('b', { target: 'Notch', songId: 's2', src: 'KEY·Beam', curve: 'kf:1', addr: '/strukture/notch/paper_moons/key_beam' }),
        route('a', { target: 'Notch', songId: 's1', src: 'KEY·Lens › Zoom [2..8.5]', curve: 'kf:2', addr: '/n/zoom' }),
        route('k', { target: 'Notch', addr: '/strukture/notch/an_kick' }),
        route('td', {}), route('midi', { target: 'Notch', kind: 'MIDI', addr: 'MIDI CC 74 · ch 1' }),
        route('gone', { target: 'Notch', songId: 's9', addr: '/n/gone' }),
        route('odd', { target: 'Notch', addr: '/n/café' }),
      ],
    });
    expect(messages).toEqual([
      { routes: ['k~kick~'], name: 'AN KICK', address: '/strukture/notch/an_kick', scale: 1, offset: 0, group: 'EVERY SONG' },
      { routes: ['a~kf:2~s1'], name: 'Low Tide - KEY Lens › Zoom [2..8.5]', address: '/n/zoom', scale: 6.5, offset: 2, group: 'Low Tide' },
      { routes: ['b~kf:1~s2'], name: 'Paper Moons - KEY Beam', address: '/strukture/notch/paper_moons/key_beam', scale: 1, offset: 0, group: 'Paper Moons' }]);
    expect(skipped).toEqual(['/n/café']);
    expect(['/a', '/a b', '/1>x'].map(notchOscAddressOk)).toEqual([true, true, true]);
    expect(['a', '/', '/é', '/a ', '/a\n'].map(notchOscAddressOk)).toEqual([false, false, false, false, false]);
  });

  it('goes by the lane\'s name now, and its range now: a route keeps the name the lane had when it was picked', () => {
    const now: Record<string, string> = { a: 'KEY·Fog', z: 'KEY·Zoom [0..5]' };
    const { messages } = notchOscMessages({ songs: SONGS, toNotch, nameNow: (m) => now[m.id] ?? m.src, routes: [
      route('a', { target: 'Notch', songId: 's1', src: 'KEY·Haze', curve: 'kf:1', addr: '/n/key_haze' }), route('z', { target: 'Notch', songId: 's1', src: 'KEY·Zoom [0..10]', curve: 'kf:2', addr: '/n/zoom' })] });
    expect(messages.map((m) => [m.name, m.address, m.scale])).toEqual([['Low Tide - KEY Fog', '/n/key_haze', 1], ['Low Tide - KEY Zoom [0..5]', '/n/zoom', 5]]);
  });

  it('an address two songs share is one receiver, for every song; the same name twice is told apart', () => {
    const { messages } = notchOscMessages({ songs: SONGS, toNotch, routes: [
      route('1', { target: 'Notch', songId: 's1', src: 'KEY·Strobe', curve: 'kf:1', addr: '/rig/strobe' }), route('2', { target: 'Notch', songId: 's2', src: 'KEY·Strobe', curve: 'kf:2', addr: '/rig/strobe' }),
      route('3', { target: 'Notch', addr: '/a' }), route('4', { target: 'Notch', addr: '/b' })] });
    expect(messages[0].routes).toEqual(['1~kf:1~s1', '2~kf:2~s2']);
    expect(messages.map((m) => [m.name, m.address, m.group])).toEqual([['KEY Strobe', '/rig/strobe', 'EVERY SONG'], ['AN KICK', '/a', 'EVERY SONG'], ['AN KICK (2)', '/b', 'EVERY SONG']]);
  });

  it('a route that is off is no message: that is how one is left out', () => {
    expect(notchOscMessages({ songs: SONGS, toNotch, routes: [route('a', { target: 'Notch', addr: '/a', on: false }), route('b', { target: 'Notch', addr: '/b' })] }).messages.map((m) => m.address)).toEqual(['/b']);
  });

  it('copies each source once for its song, whatever app it goes to; one switched off, or with a Notch route on or off, is left', () => {
    const copy = (routes: Mapping[]) => routesToCopy({ routes, songs: SONGS, toNotch }).map((m) => m.id);
    expect(copy([route('td'), route('ue', { target: 'Unreal Engine' }), route('td1', { songId: 's1' }), route('int', { argType: 'i' }), route('off', { curve: 'bass', on: false }), route('dmx', { curve: 'low', kind: 'DMX' }), route('x', { songId: 's9' })])).toEqual(['td', 'td1', 'int']);
    expect(copy([route('td'), route('n', { target: 'Notch', on: false })])).toEqual([]);
    expect(copy([route('td'), route('n', { target: 'Notch', argType: 'i' })])).toEqual([]);                          // a copy you changed is still that copy
    expect(copy([route('td'), route('int', { argType: 'i' }), route('n', { target: 'Notch' })])).toEqual(['int']);   // sent in two ways: the second needs one too
    const made = { target: 'Notch', response: INT_AS_FLOAT };                                                           // what an INT route's copy is
    expect(copy([route('td', { argType: 'i' }), route('n', made)])).toEqual([]);
    expect(copy([route('float'), route('int', { argType: 'i' }), route('n', made)])).toEqual(['float']);
  });

  it('a source that went to Notch before and has no route there now was taken out: it is not copied again', () => {
    const wentBefore = (curve: string, songId: string | null) => curve === 'kick' && songId === null;
    const copy = (routes: Mapping[]) => routesToCopy({ routes, songs: SONGS, toNotch, wentBefore }).map((m) => m.id);
    expect(copy([route('td'), route('td1', { songId: 's1' }), route('bass', { curve: 'bass' })])).toEqual(['td1', 'bass']);
    // a route for Notch by its name is not one that was taken out, wherever it goes just now
    expect(copy([route('td'), route('n', { target: 'Notch wall' })])).toEqual(['td']);
    expect(copy([route('td'), route('int', { argType: 'i' }), route('n', { target: 'Notch' })])).toEqual(['int']);
  });

  it('a lane without a route is one no OSC route reads in its song, on or off; one taken out before is not', () => {
    const lanes = [1, 2, 3, 4, 5].map((n) => ({ curve: `kf:${n}`, songId: 's1' })).concat({ curve: 'kf:1', songId: 's2' }, { curve: 'kf:4', songId: 's2' });
    const without = (routes: Mapping[], wentBefore?: (curve: string, songId: string | null) => boolean) => lanesWithoutRoute({ routes, songs: SONGS, toNotch, wentBefore }, lanes).map((l) => `${l.songId} ${l.curve}`);
    expect(without([])).toHaveLength(7);
    expect(without([route('td', { curve: 'kf:1', songId: 's1' }), route('off', { curve: 'kf:2', songId: 's1', on: false }), route('midi', { curve: 'kf:3', songId: 's1', kind: 'MIDI' }), route('all', { curve: 'kf:4' })]))
      .toEqual(['s1 kf:3', 's1 kf:5', 's2 kf:1']);
    expect(without([], (curve, songId) => curve === 'kf:5' && songId === 's1')).not.toContain('s1 kf:5');
    expect(without([], (curve, songId) => curve === 'kf:4' && songId === null)).toEqual(['s1 kf:1', 's1 kf:2', 's1 kf:3', 's1 kf:5', 's2 kf:1']);     // a route for every song was taken out
  });
});

describe('the list', () => {
  const m = (route: string, address: string, o: Partial<NotchOscMessage> = {}): NotchOscMessage => ({ routes: [route], name: route, address, scale: 1, offset: 0, group: 'EVERY SONG', ...o });
  /** exports in a row: each one's messages; what each address is in the end */
  const after = (...exports: NotchOscMessage[][]) => { let l = nextNotchOscList([], [], 1); exports.forEach((e, i) => { l = nextNotchOscList(l.rows, e, 10 + i); }); return l; };
  const now = (l: { rows: { id: string; address: string; sent: boolean }[] }) => [...new Map(l.rows.map((r) => [r.id, `${r.id} ${r.address}${r.sent ? '' : ' gone'}`])).values()];
  it('keeps its history: a line for each change, none for a message that did not', () => {
    const a = nextNotchOscList([], [m('a', '/a'), m('b', '/b')], 100);
    expect([a.rev, a.added, a.rows.length]).toEqual([100, 2, 2]);
    const b = nextNotchOscList(a.rows, [m('a', '/a'), m('b', '/b2'), m('c', '/c')], 200);
    expect([b.added, b.changed, b.dropped, b.rows.slice(2).map((r) => [r.rev, r.id, r.address])]).toEqual([1, 1, 0, [[200, 'm2', '/b2'], [200, 'm3', '/c']]]);
    const c = nextNotchOscList(b.rows, [m('b', '/b2'), m('c', '/c')], 150);                       // a clock set back still counts up
    expect([c.rev, c.dropped, c.rows.at(-1)]).toEqual([201, 1, { ...m('a', '/a'), id: 'm1', rev: 201, sent: false }]);
    const same = nextNotchOscList(c.rows, [m('b', '/b2'), m('c', '/c')], 999);
    expect([same.rev, same.rows]).toEqual([201, c.rows]);
  });

  it('a route deleted and made again at its address is the same message', () => {
    const a = nextNotchOscList([], [m('map1', '/a', { name: 'KEY Glow' })], 1);
    const b = nextNotchOscList(a.rows, [m('map7', '/a', { name: 'KEY Glow' })], 2);
    expect([b.added, b.changed, b.dropped, now(b)]).toEqual([0, 0, 0, ['m1 /a']]);
  });

  it('a route id that a later route was given is not the old message: its receiver is not handed to another signal', () => {
    const kick = { ...m('', '/kick'), routes: [routeKey(route('map9', { curve: 'kick' }))] }, bass = { ...m('', '/bass'), routes: [routeKey(route('map9', { curve: 'bass' }))] };
    expect(now(after([kick], [bass]))).toEqual(['m1 /kick gone', 'm2 /bass']);
  });

  it('two songs that shared an address: the one that stays keeps the receiver, the one that leaves gets its own', () => {
    const both = m('a', '/strobe', { routes: ['a', 'b'] });
    expect(now(after([both], [m('b', '/strobe'), m('a', '/flash')]))).toEqual(['m1 /strobe', 'm2 /flash']);
    expect(now(after([m('a', '/strobe')], [both], [m('a', '/flash'), m('b', '/strobe')]))).toEqual(['m1 /strobe', 'm2 /flash']);
    expect(now(after([both], [m('a', '/flash'), m('b', '/flash2')]))).toEqual(['m1 /flash', 'm2 /flash2']);
  });

  it('a new message at the address one has just left is new, and messages that trade addresses stay themselves', () => {
    expect(now(after([m('a', '/a')], [m('new', '/a'), m('a', '/a2')]))).toEqual(['m1 /a2', 'm2 /a']);
    expect(now(after([m('a', '/a'), m('b', '/b')], [m('a', '/b'), m('b', '/a')]))).toEqual(['m1 /b', 'm2 /a']);
  });

  it('a route switched off and on again is the same message', () => {
    expect(now(after([m('a', '/a'), m('b', '/b')], [m('b', '/b')], [m('a', '/a'), m('b', '/b')]))).toEqual(['m1 /a', 'm2 /b']);
  });

  it('reads back what it wrote, commas, quotes, accents and empty names too — in plain ASCII with no empty cell', () => {
    const rows = nextNotchOscList([], [m('map1~kf:a+b~s 1', '/x, y', { name: 'Café, "Moons" 100% ', group: 'Café, "Moons"', scale: -0.5, offset: 1 }), m('-', '/b', { name: '', routes: ['x', 'y~é'] })], notchOscStamp(new Date(2026, 11, 21, 19, 43, 52))).rows;
    const csv = notchOscCsv(rows);
    expect(csv).toBe('rev,id,state,name,address,scale,offset,group,routes\n20261221194352,m1,sent,Caf%C3%A9%2C %22Moons%22 100%25%20,/x%2C y,-0.5,1,Caf%C3%A9%2C %22Moons%22,map1~kf%3Aa%2Bb~s%201\n20261221194352,m2,sent,-,/b,1,0,EVERY SONG,x+y~%C3%A9\nend,2\n');
    expect(parseNotchOscCsv(csv)).toEqual(rows);
    expect(parseNotchOscCsv(csv.slice(0, -4))).toBeNull();
    expect(parseNotchOscCsv('line,word\n')).toBeNull();
  });
});

describe('the project file', () => {
  const x = oscDfxScript({ title: 'Glass Harbor OSC', port: 9100, listPath: 'C:\\Shows\\list.csv', scriptPath: 'C:\\Shows\\osc.js' });
  it('is the template cut after its light, and nothing in it points at a node that is gone', () => {
    expect([...x.matchAll(/<Effect [^>]*name="([^"]*)"/g)].map((k) => k[1])).toEqual(['Root', 'StruKture OSC list (new)', 'Renderer', 'Camera', 'Light']);
    const guids = new Set([...x.matchAll(/<Effect [^>]*guid="([^"]+)"/g)].map((k) => k[1]));
    expect([...x.matchAll(/<ChildLink guid="([^"]+)"/g)].every((k) => guids.has(k[1]))).toBe(true);
    expect(x).not.toMatch(/Lyric|LYRIC|Low Tide|Song Audio/);
  });
  it('listens on the port, runs ten minutes, and holds the list and the script', () => {
    expect(x).toMatch(/<OscSettings enabled="1" [^>]*listenerport="9100"/);
    expect(x).toContain('<Layer name="Glass Harbor OSC"');
    expect(x.match(/<Segment start="0" end="3600000"/g)).toHaveLength(6);
    expect([...x.matchAll(/<PRP name="Filename" [^>]*value="([^"]*)"/g)].map((k) => k[1])).toEqual(['C:\\Shows\\list.csv', 'C:\\Shows\\osc.js']);
  });
});

describe('the button (notch_export_osc)', () => {
  const FOLDER = 'C:\\Shows\\Glass Harbor\\Notch OSC';
  const call = async (args: Record<string, unknown> = {}) => {
    const r = (await handleMcpRequest('tools/call', { name: 'notch_export_osc', arguments: args })) as { content: { text: string }[]; isError: boolean };
    return r.isError ? { error: r.content[0].text } : JSON.parse(r.content[0].text);
  };
  const dests = (...d: Partial<OscDest>[]) => useSettings.setState((s) => ({ set: { ...s.set, natOsc: false, dests: d.map((x) => ({ on: true, name: 'X', host: '127.0.0.1', port: '9000', ...x })) } }));
  let song = '';
  beforeEach(() => {
    host.zips = []; host.native = true;
    setFileStore(new MemoryFileStore());
    usePrefs.setState({ mcpFollow: false });
    useNotch.setState({ busy: null, reports: {}, error: '' });
    useNotchOsc.setState({ folder: '', dfx: '' });
    useSettings.setState((s) => ({ set: { ...s.set, notchOsc: defaultSettings().notchOsc } }));
    useProject.setState({ path: 'C:\\Shows\\Glass Harbor\\Glass Harbor.struk', name: 'Glass Harbor' });
    useApp.setState({ songs: [], activeSong: 0 });
    const i = useApp.getState().addSong({ name: 'Low Tide', dur: 20, bpm: 120, nEv: 0, source: 'test' });
    song = useApp.getState().songs[i].id;
    songDataFor(song).kfTracks = [{ id: 'kt1', name: 'Glow', addr: '', color: '#fff', smooth: true, keys: [[0, 0]] }];
    setActiveSong(song);
    dests({ name: 'TouchDesigner' }, { name: 'Notch', port: '9001', on: false });
    setMappings([route('map1'), route('map2', { src: 'KEY·Glow', curve: 'kf:kt1', songId: song, addr: '/strukture/TD/low_tide/key_glow', argType: 'i' })]);
  });

  const addPaperMoons = () => { const i = useApp.getState().addSong({ name: 'Paper Moons', dur: 20, bpm: 100, nEv: 0, source: 'test' }); return useApp.getState().songs[i].id; };

  it('preview counts and changes nothing', async () => {
    expect(await call({ preview: true })).toMatchObject({ messages: 2, copies: 2, port: 9001, destinationOn: false, wouldCreateProject: true, problem: '' });
    expect(mappings()).toHaveLength(2);
    expect(useSettings.getState().set.dests[1].on).toBe(false);
    expect(host.zips).toEqual([]);
  });

  it('copies the routes to Notch, switches its destination on, and writes the project, the list and the script beside the show', async () => {
    const r = await call();
    expect(r).toMatchObject({ created: true, project: `${FOLDER}\\Glass Harbor OSC.dfx`, port: 9001, messages: 2, copies: 2, added: 2, changed: 0, dropped: 0 });
    expect(mappings().slice(2).map((m) => [m.target, m.addr, m.songId, m.argType, m.on])).toEqual([['Notch', '/strukture/notch/an_kick', null, undefined, true], ['Notch', '/strukture/notch/lowtide/key_glow', song, undefined, true]]);
    expect(useSettings.getState().set.dests[1].on).toBe(true);
    expect(parseNotchOscCsv(await fs().readText(`${FOLDER}\\StruKture OSC list.csv`))!.map((x) => [x.name, x.address])).toEqual([['AN KICK', '/strukture/notch/an_kick'], ['Low Tide - KEY Glow', '/strukture/notch/lowtide/key_glow']]);
    expect(await fs().readText(`${FOLDER}\\StruKture OSC.js`)).toContain('var OSC_LIST_FILE = "C:\\\\Shows\\\\Glass Harbor\\\\Notch OSC\\\\StruKture OSC list.csv";');
    const [zip] = host.zips;
    expect(zip.entries.map((e) => e.name)).toEqual(['Demolition.script', 'shows/glass harbor/notch osc/strukture osc list.csv', 'shows/glass harbor/notch osc/strukture osc.js']);
    expect(new TextDecoder('latin1').decode(zip.script)).toMatch(/listenerport="9001"/);
    expect((await fs().list(FOLDER)).map((e) => e.name).sort()).toEqual(['Glass Harbor OSC.dfx', 'StruKture OSC list.csv', 'StruKture OSC.js']);
    expect(logEntries().some((l) => /OSC PROJECT — Glass Harbor OSC\.dfx — 2 messages on port 9001/.test(JSON.stringify(l)))).toBe(true);
  });

  it('sends Notch an INT route\'s 0 or 1 as a FLOAT: a Notch receiver reads an int32 as 0', async () => {
    await call();
    const [, , kick, glow] = mappings(), at = (m: Mapping, v: number) => responseValue(v, compileRouteResponse(m.response));
    expect([kick.response, glow.argType]).toEqual([undefined, undefined]);
    expect([0, 0.2, 0.4999, 0.5, 0.8, 1].map((v) => at(glow, v))).toEqual([0, 0, 0, 1, 1, 1]);
    const saved = validateRouteResponse(JSON.parse(JSON.stringify(glow.response)));
    expect(saved.ok && JSON.stringify(saved.response)).toBe(JSON.stringify(glow.response));                             // the show, opened again, needs no second copy
    expect(mappings()[1].argType).toBe('i');                                                                            // the other app's route is as it was
    expect(await call()).toMatchObject({ copies: 0, setToFloat: 0, changed: 0 });
  });

  it('an INT route that goes to Notch already is set to FLOAT, and the report says so; one with a RESPONSE keeps it', async () => {
    const response = { ...INT_AS_FLOAT, invert: true };
    setMappings([route('n1', { target: 'Notch', addr: '/n/1', argType: 'i' }), route('n2', { target: 'Notch', addr: '/n/2', argType: 'i', on: false }), route('n3', { target: 'Notch', addr: '/n/3', argType: 'i', response }), route('td', { curve: 'bass', argType: 'i' })]);
    expect(await call({ preview: true, lanes: false })).toMatchObject({ copies: 1, setToFloat: 3 });
    expect(mappings().map((m) => m.argType)).toEqual(['i', 'i', 'i', 'i']);
    const r = await call({ lanes: false });
    expect(r).toMatchObject({ copies: 1, setToFloat: 3 });
    expect(r.report.join('\n')).toMatch(/3 routes to Notch were INT, which Notch reads as 0: they are FLOAT now — 0 or 1, as before; 1 with a RESPONSE of its own is no longer rounded$/m);
    expect(mappings().map((m) => [m.id, m.argType ?? 'f', m.response])).toEqual([['n1', 'f', INT_AS_FLOAT], ['n2', 'f', INT_AS_FLOAT], ['n3', 'f', response], ['td', 'i', undefined], [expect.any(String), 'f', INT_AS_FLOAT]]);
    expect((await call({ lanes: false })).report.join()).not.toMatch(/FLOAT/);
  });

  it('a lane renamed in KEYFRAMES is renamed in Notch, its range too, in any song: same address, same receiver', async () => {
    const other = addPaperMoons();
    songDataFor(other).kfTracks = [{ id: 'kt7', name: 'Height [0..10]', addr: '', color: '#fff', smooth: true, keys: [[0, 0]] }];
    setMappings([...mappings(), route('map3', { src: 'KEY·Height [0..10]', curve: 'kf:kt7', songId: other }), route('map4', { src: 'KEY·Height [0..10]', curve: 'kf:kt7', target: 'Notch', addr: '/every' })]);
    await call();
    songDataFor(song).kfTracks[0].name = 'Fog';
    songDataFor(other).kfTracks[0].name = 'Height [0..5]';
    expect(await call()).toMatchObject({ copies: 0, added: 0, changed: 3, dropped: 0 });
    const last = new Map(parseNotchOscCsv(await fs().readText(`${FOLDER}\\StruKture OSC list.csv`))!.map((r) => [r.id, r]));
    expect([...last.values()].map((r) => [r.name, r.address, r.scale]).sort()).toEqual([
      ['AN KICK', '/strukture/notch/an_kick', 1], ['KEY Height [0..5]', '/every', 5],
      ['Low Tide - KEY Fog', '/strukture/notch/lowtide/key_glow', 1], ['Paper Moons - KEY Height [0..5]', '/strukture/notch/papermoons/key_height_0_10', 5]]);
  });

  it('a lane every song has under another name keeps the name its route was made with', async () => {
    const other = addPaperMoons();
    songDataFor(other).kfTracks = [{ id: 'kt1', name: 'Moon', addr: '', color: '#fff', smooth: true, keys: [[0, 0]] }];
    setMappings([route('map1', { src: 'KEY·Track 1', curve: 'kf:kt1' })]);
    await call();
    expect(parseNotchOscCsv(await fs().readText(`${FOLDER}\\StruKture OSC list.csv`))!.map((r) => r.name)).toEqual(['KEY Track 1']);
  });

  it('a new copy of a renamed lane\'s route has the lane\'s name now', async () => {
    songDataFor(song).kfTracks[0].name = 'Fog';
    await call();
    expect(mappings()[3]).toMatchObject({ src: 'KEY·Fog', addr: '/strukture/notch/lowtide/key_fog' });
    expect(mappings()[1].src).toBe('KEY·Glow');
  });

  it('the second time writes only the list: your project is never written, and no route is copied twice', async () => {
    await call();
    await fs().writeText(`${FOLDER}\\Glass Harbor OSC.dfx`, 'my work');
    setMappings(mappings().map((m) => (m.addr === '/strukture/notch/an_kick' ? { ...m, addr: '/strukture/notch/an_kick_hard', addrAuto: false } : m)));
    const r = await call();
    expect(r).toMatchObject({ created: false, copies: 0, added: 0, changed: 1, dropped: 0 });
    expect(r.report[0]).toMatch(/list updated — 1 changed: Glass Harbor OSC\.dfx follows/);
    expect(host.zips).toHaveLength(1);
    expect(await fs().readText(`${FOLDER}\\Glass Harbor OSC.dfx`)).toBe('my work');
    expect(parseNotchOscCsv(await fs().readText(`${FOLDER}\\StruKture OSC list.csv`))).toHaveLength(3);
    expect((await call()).report[0]).toMatch(/^nothing changed since the last export — 2 messages/);
  });

  it('a copy switched off leaves the list, is not made again, and comes back when it is switched on', async () => {
    await call();
    const kick = (on: boolean) => setMappings(mappings().map((m) => (m.addr === '/strukture/notch/an_kick' ? { ...m, on } : m)));
    kick(false);
    expect(await call()).toMatchObject({ messages: 1, copies: 0, dropped: 1 });
    kick(true);
    expect(await call()).toMatchObject({ messages: 2, copies: 0, added: 0, changed: 1 });
  });

  it('leaves the other apps\' data where it goes: Notch, switched on, is not the first destination, where routes without one of their own go', async () => {
    dests({ name: 'Notch', port: '9001', on: false }, { name: 'Lightact', port: '8010' }, { name: 'Resolume Arena', port: '7000' });
    useSettings.setState((s) => ({ set: { ...s.set, natOsc: true } }));
    expect(await call({ preview: true })).toMatchObject({ messages: 2 });
    expect(await call()).toMatchObject({ messages: 2 });
    expect(useSettings.getState().set.dests.map((d) => [d.name, d.on])).toEqual([['Lightact', true], ['Notch', true], ['Resolume Arena', true]]);
    expect(destFor('Custom app')?.name).toBe('Lightact');
    const names = (...on: boolean[]) => destsWithNotch(on.map((x, i) => ({ on: x, name: i === 1 ? 'Notch' : `App ${i}`, host: '127.0.0.1', port: `${9000 + i}` }))).dests.map((d) => d.name);
    expect([names(true, false), names(false, false, false), names(false, false, false, true)]).toEqual([['App 0', 'Notch'], ['App 0', 'Notch', 'App 2'], ['App 0', 'App 2', 'App 3', 'Notch']]);
  });

  it('when only Notch is on, the REALTIME lanes go there too: the preview counts them', async () => {
    dests({ name: 'TouchDesigner', on: false }, { name: 'Notch', port: '9001', on: false });
    useSettings.setState((s) => ({ set: { ...s.set, natOsc: true } }));
    const messages = (await call({ preview: true })).messages;
    expect(messages).toBeGreaterThan(2);
    expect(await call()).toMatchObject({ messages });
  });

  it('a copy of a DISGUISE BRIDGE LIVE route is not one of LIVE\'s, which it aims at Designer and switches off', async () => {
    setMappings([route('d', { src: 'DSG·Glow', curve: 'kf:kt1', songId: song, target: 'Disguise Bridge', addr: '/strukture/disguise/glow' })]);
    await call();
    expect(mappings()[1]).toMatchObject({ src: 'KEY·Glow', target: 'Notch' });
  });

  it('goes by where StruKture sends a route, not by its target\'s name: "Wall Notch" reaches the first destination called Notch', async () => {
    dests({ name: 'Notch', port: '9001' }, { name: 'Wall Notch', host: '10.0.0.9', port: '9002' });
    setMappings([route('w', { target: 'Wall Notch', addr: '/wall/kick' })]);
    await call({ lanes: false });
    expect(destFor('Wall Notch')).toMatchObject({ host: '127.0.0.1', port: 9001 });
    expect(mappings()).toHaveLength(1);
    expect(parseNotchOscCsv(await fs().readText(`${FOLDER}\\StruKture OSC list.csv`))!.map((r) => r.address)).toEqual(['/wall/kick']);
  });

  it('a folder that can\'t be looked at is not an empty one: nothing is written, no route is made', async () => {
    await call();
    const stat = vi.spyOn(fs(), 'stat').mockRejectedValue(new Error('offline'));
    setMappings([route('map1', { curve: 'bass' })]);
    expect((await call()).error).toMatch(/can't be read — nothing was changed/);
    stat.mockRestore();
    expect(host.zips).toHaveLength(1);
    expect(mappings()).toHaveLength(1);
  });

  it('says once that the show folder moved: the project in it still looks in the old place', async () => {
    await call();
    const js = `${FOLDER}\\StruKture OSC.js`, text = await fs().readText(js);
    await fs().writeText(js, text.replace(notchOscPathLine(`${FOLDER}\\StruKture OSC list.csv`), notchOscPathLine('D:\\Old\\StruKture OSC list.csv')));
    expect((await call()).report.join()).toMatch(/is not where Glass Harbor OSC\.dfx was made/);
    expect((await call()).report.join()).not.toMatch(/is not where/);
  });

  it('a Notch project saved under another name in that folder is yours too', async () => {
    await call();
    await fs().remove(`${FOLDER}\\Glass Harbor OSC.dfx`);
    await fs().writeText(`${FOLDER}\\wall v3.dfx`, 'my work');
    await fs().writeText(`${FOLDER}\\wall v3_WORK.dfx`, 'a copy PREPARE made');
    expect(await call()).toMatchObject({ created: false, project: `${FOLDER}\\wall v3.dfx` });
  });

  it('makes the Notch destination when there is none, and takes the REALTIME lanes only when they go to it', async () => {
    dests({ name: 'Notch', port: '9005' });
    useSettings.setState((s) => ({ set: { ...s.set, natOsc: true } }));
    expect(await call({ preview: true })).toMatchObject({ messages: 13, port: 9005 });
    dests({ name: 'TouchDesigner' });
    expect(await call()).toMatchObject({ messages: 2, port: 9001 });
    expect(useSettings.getState().set.dests[1]).toMatchObject({ on: true, name: 'Notch', host: '127.0.0.1', port: '9001' });
  });

  it('gives a source that is sent in two ways (here FLOAT and INT) two addresses', async () => {
    setMappings([route('map1'), route('map2', { argType: 'i' })]);
    await call({ lanes: false });
    expect(mappings().slice(2).map((m) => m.addr)).toEqual(['/strukture/notch/an_kick', '/strukture/notch/an_kick_2']);
  });

  it('refuses, changing nothing, an unsaved show, a show without OSC and a destination without an address', async () => {
    useProject.setState({ path: '' });
    expect((await call()).error).toMatch(/Save the project first/);
    useProject.setState({ path: 'C:\\Shows\\Glass Harbor\\Glass Harbor.struk' });
    dests({ name: 'Notch', host: '10.0.0' });
    expect((await call()).error).toMatch(/has no address OSC can go to/);
    dests({ name: 'Notch' });
    setMappings([route('m', { kind: 'DMX', addr: 'Art-Net U1 · Ch 1' })]);
    expect((await call({ lanes: false })).error).toMatch(/sends no OSC yet/);
    expect(mappings()).toHaveLength(1);
    expect(host.zips).toEqual([]);
  });

  it('waits while a show opens: its songs, routes and lanes come in one after the other', async () => {
    useSettings.setState((s) => ({ set: { ...s.set, natOsc: true } }));
    await call();
    const list = await fs().readText(`${FOLDER}\\StruKture OSC list.csv`), songs = useApp.getState().songs;
    useApp.setState({ songs: [] });
    useProject.setState({ loading: true });
    expect((await call()).error).toMatch(/^The show is still opening/);
    expect(await fs().readText(`${FOLDER}\\StruKture OSC list.csv`)).toBe(list);
    useProject.setState({ loading: false });
    useApp.setState({ songs });
    expect(await call()).toMatchObject({ added: 0, changed: 0, dropped: 0 });
  });

  it('says what to do when Notch runs on another computer', async () => {
    dests({ name: 'Notch', host: '10.0.0.20', port: '9001' });
    expect((await call()).report.at(-1)).toMatch(/^the messages go to 10\.0\.0\.20: copy the Notch OSC folder to that computer/);
    notchIsHere();
    expect(useSettings.getState().set.dests[0]).toMatchObject({ on: true, host: '127.0.0.1', port: '9001' });
    expect((await call()).report.join()).not.toMatch(/another computer|10\.0\.0\.20/);
  });

  describe('the lanes without a route', () => {
    let other = '';
    const lane = (id: string, name: string, keys: [number, number][] = [[0, 0], [4, 1]], addr = '') => ({ id, name, addr, color: '#7dd8ff', smooth: true, keys });
    const toNotchNow = () => mappings().filter((m) => m.target === 'Notch').map((m) => [m.src, m.addr, m.songId === song ? 'Low Tide' : m.songId === other ? 'Paper Moons' : m.songId, m.on]);
    const list = async () => parseNotchOscCsv(await fs().readText(`${FOLDER}\\StruKture OSC list.csv`))!;
    beforeEach(() => {
      other = addPaperMoons();
      songDataFor(song).kfTracks = [lane('kt1', 'Glow'), lane('kt2', 'Beam'), lane('kt3', '', []), lane('kt4', 'Beam'), lane('kt5', 'Lens › Zoom [2..8]', undefined, '/rig/zoom')];
      songDataFor(other).kfTracks = [lane('kt1', 'Haze')];
    });

    it('get a route to Notch each, in every song, whichever is open: the preview says how many first', async () => {
      expect(await call({ preview: true })).toMatchObject({ messages: 6, copies: 2, sendLanes: true, lanes: 4, leftOut: 0 });
      expect(mappings()).toHaveLength(2);
      expect(await call()).toMatchObject({ messages: 6, copies: 2, lanes: 4, added: 6 });
      expect(toNotchNow()).toEqual([
        ['AN·KICK', '/strukture/notch/an_kick', null, true], ['KEY·Glow', '/strukture/notch/lowtide/key_glow', 'Low Tide', true],
        ['KEY·Beam', '/strukture/notch/lowtide/key_beam', 'Low Tide', true], ['KEY·Beam', '/strukture/notch/lowtide/key_beam_2', 'Low Tide', true],
        ['KEY·Lens › Zoom [2..8]', '/rig/zoom', 'Low Tide', true], ['KEY·Haze', '/strukture/notch/papermoons/key_haze', 'Paper Moons', true]]);
      expect((await list()).at(-1)).toMatchObject({ name: 'Paper Moons - KEY Haze', group: 'Paper Moons' });
      expect((await list()).find((r) => r.address === '/rig/zoom')).toMatchObject({ scale: 6, offset: 2 });
      const { report } = useNotch.getState().reports.osc!.ok ? { report: useNotch.getState().reports.osc!.lines.join('\n') } : { report: '' };
      expect(report).toMatch(/4 KEYFRAMES lanes without a route have one to Notch now — ROUTING lists them, song by song; switch one off to leave it out/);
    });

    it('are not sent twice, and a new lane is taken by the next press; an empty one once it has a key', async () => {
      await call();
      const routes = mappings().length;
      expect(await call()).toMatchObject({ copies: 0, lanes: 0, added: 0, changed: 0, dropped: 0 });
      expect(mappings()).toHaveLength(routes);
      songDataFor(song).kfTracks[2].keys = [[0, 1]];
      songDataFor(other).kfTracks.push(lane('kt2', 'Fog'));
      expect(await call()).toMatchObject({ copies: 0, lanes: 2, added: 2 });
      expect(toNotchNow().slice(-2).map((r) => r[1])).toEqual(['/strukture/notch/lowtide/key_track_3', '/strukture/notch/papermoons/key_fog']);
    });

    it('one switched off or taken out of ROUTING stays out, also after the show was saved and opened; a route by hand brings it back', async () => {
      await call();
      setMappings(mappings().filter((m) => m.addr !== '/strukture/notch/lowtide/key_beam' && m.addr !== '/strukture/notch/lowtide/key_glow').map((m) => (m.addr === '/rig/zoom' ? { ...m, on: false } : m)));
      const saved = JSON.parse(JSON.stringify(useSettings.getState().set));
      useSettings.getState().replace(mergeSavedSettings(defaultSettings(), saved));
      expect(await call({ preview: true })).toMatchObject({ messages: 3, copies: 0, lanes: 0, leftOut: 2 });       // Beam, and Glow, which goes to TouchDesigner too
      const r = await call();
      expect(r).toMatchObject({ messages: 3, copies: 0, lanes: 0, dropped: 3, leftOut: 2 });
      expect(r.report.join('\n')).toMatch(/2 stay out: you took their routes to Notch out of ROUTING — make one there to bring it back/);
      setMappings([...mappings(), route('hand', { src: 'KEY·Beam', curve: 'kf:kt2', target: 'Notch', addr: '/by/hand', songId: song })]);
      expect(await call()).toMatchObject({ messages: 4, lanes: 0, leftOut: 1 });
      setMappings([]);
      expect((await call()).error).toMatch(/^Notch gets nothing: you took its 5 routes out of ROUTING — make one there to bring it back/);
    });

    it('a show closed without saving gets them again: what it sent is remembered in the show, not beside it', async () => {
      const before = { routes: [...mappings()], set: JSON.parse(JSON.stringify(useSettings.getState().set)) };
      await call();
      setMappings(before.routes);
      useSettings.getState().replace(mergeSavedSettings(useSettings.getState().set, before.set));
      expect(await call()).toMatchObject({ messages: 6, copies: 2, lanes: 4, leftOut: 0, added: 0, dropped: 0 });
    });

    it('a lane deleted in KEYFRAMES sends nothing more: its message is not sent, and its routes are not copied', async () => {
      await call();
      songDataFor(song).kfTracks = songDataFor(song).kfTracks.filter((tr) => tr.name !== 'Beam');
      setMappings([...mappings(), route('td', { src: 'KEY·Gone', curve: 'kf:kt9', songId: song }), route('every', { src: 'KEY·Haze', curve: 'kf:kt1', target: 'Notch', addr: '/haze' })]);
      expect(await call()).toMatchObject({ messages: 5, copies: 0, lanes: 0, dropped: 2, added: 1 });       // an every-song route sends in the songs that have its lane
      expect((await list()).filter((r) => !r.sent).map((r) => r.address)).toEqual(['/strukture/notch/lowtide/key_beam', '/strukture/notch/lowtide/key_beam_2']);
    });

    it('switched off, only ROUTING\'s routes go, as in a show routed by hand; the show keeps the switch', async () => {
      expect(await call({ preview: true, lanes: false })).toMatchObject({ messages: 2, copies: 2, sendLanes: false, lanes: 4 });
      expect(useSettings.getState().set.notchOsc.lanes).toBe(true);                                                  // a preview changes nothing
      expect(await call({ lanes: false })).toMatchObject({ messages: 2, copies: 2, lanes: 0 });
      expect(useSettings.getState().set.notchOsc.lanes).toBe(false);
      expect(await call()).toMatchObject({ messages: 2, copies: 0, lanes: 0 });
      expect(await call({ lanes: true })).toMatchObject({ messages: 6, copies: 0, lanes: 4 });
      expect((await call({ lanes: 'yes' })).error).toMatch(/lanes must be true or false/);
    });

    it('a new show starts with the switch on and nothing remembered: a song of the last show has its lanes sent there too', async () => {
      await call();
      await call({ lanes: false });
      const { createProject } = await import('./project');
      expect(await createProject('Night Signal')).toMatchObject({ ok: true });
      expect(useSettings.getState().set.notchOsc).toEqual({ lanes: true, sent: {} });
    });

    it('a show saved before this has the switch on and nothing remembered, whatever the last show had', () => {
      const { notchOsc: _none, ...older } = defaultSettings();
      const last = { ...defaultSettings(), notchOsc: { lanes: false, sent: { s1: ['kf:kt1'] } } };
      expect(mergeSavedSettings(last, older).notchOsc).toEqual({ lanes: true, sent: {} });
      useSettings.getState().replace({ ...last, notchOsc: { lanes: 'no', sent: { s1: ['kf:kt1', 3], s2: 'x' } } as never });
      expect(useSettings.getState().set.notchOsc).toEqual({ lanes: true, sent: { s1: ['kf:kt1'] } });
    });
  });
});
