import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let standby = false;
vi.mock('./backupGate', async (orig) => ({ ...(await orig<typeof import('./backupGate')>()), isStandbyNow: () => standby }));

import { clearLog, logEntries } from '@/log/log';
import { setFileStore, fs } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { useApp } from '@/store/app';
import { defaultSettings, useSettings } from '@/settings/settings';
import { installDisguiseHost, type FakeDisguise } from '@/test/disguiseHost';
import { E, setActiveSong, songDataFor } from './state';
import { bumpKeyframes } from './keyframes';
import { useRouting } from './routing';
import type { Analysis } from './analysis';
import { forgetModule, setDisguiseHttp } from './disguiseApi';
import { d3Eval } from './disguiseEval';
import {
  bakeDisguise, bakeIsStale, connectDisguise, createDisguiseLanes, disconnectDisguise, disguiseBindings, disguiseStatus, installDisguisePlugin, linkLane, openDisguisePlugin, pluginUrl, pollDisguiseNow,
  setDisguiseFollow, setDisguiseSettings, setSongTrack, setStartBeat, startDisguiseLive, stopDisguiseLive, syncDisguisePlugin, unlinkLane, useDisguise,
} from './disguiseStore';

const fakeAnalysis = (dur: number): Analysis => ({ dur, beatDur: 0.5, bpm: 120, beats: [0], downbeats: [0], sections: [], totalBeats: dur * 2 } as unknown as Analysis);
const dg = () => logEntries().filter((e) => e.src === 'disguise').map((e) => e.msg);
let host: FakeDisguise;
let songId = '';

function addSong(name: string): string {
  const i = useApp.getState().addSong({ name, dur: 20, bpm: 120, nEv: 0, source: `C:\\Music\\${name}.wav`, fingerprint: { sha256: name.padEnd(64, 'd').slice(0, 64), size: 1, durationSec: 20 } });
  const id = useApp.getState().songs[i].id;
  const d = songDataFor(id);
  d.analysis = fakeAnalysis(20);
  d.kfTracks = [
    { id: 'k1', name: 'Screen › brightness [0..1]', addr: '', color: '#fff', smooth: false, keys: [[0, 0, 'linear'], [8, 1, 'smooth'], [16, 0, 'stepped'], [24, 0.6, 'linear']] },
    { id: 'k2', name: 'Speed', addr: '', color: '#fff', smooth: false, keys: [[0, 0.5, 'linear'], [32, 1, 'linear']] },
    { id: 'k3', name: 'Blend', addr: '', color: '#fff', smooth: false, keys: [[0, 0, 'stepped'], [10, 0.6, 'stepped']] },
    { id: 'k4', name: 'Map', addr: '', color: '#fff', smooth: false, keys: [[0, 0.2, 'stepped'], [12, 0.8, 'stepped']] },
  ];
  d.paramGroups = [];
  return id;
}

beforeEach(async () => {
  standby = false;
  clearLog();
  setFileStore(new MemoryFileStore());
  useSettings.setState({ set: defaultSettings() });
  useRouting.setState({ mappings: [], rev: 0 });
  host = installDisguiseHost();
  setDisguiseHttp(host.http);
  forgetModule();
  setDisguiseSettings({ host: '127.0.0.1', port: 80, oscPort: 7401, follow: 'off', followCopy: true, autoPlugin: true });
  useDisguise.setState({ connected: false, hello: null, track: null, live: false, liveSongId: null, liveWaiting: '', liveAt: 0, error: '', busy: null, lastBake: null });
  songId = addSong('Fathom');
  setActiveSong(songId);
});
afterEach(() => { disconnectDisguise(); setDisguiseHttp(null); });

describe('DISGUISE BRIDGE store — CONNECT and the song’s track', () => {
  it('reads Designer, registers its helper, matches the song’s track by name and says so in the LOG', async () => {
    expect(await connectDisguise()).toBe(true);
    const s = useDisguise.getState();
    expect(s.connected).toBe(true);
    expect(host.registered).toBeGreaterThan(0);
    expect(s.track?.name).toBe('fathom');
    expect(dg()[0]).toMatch(/^CONNECT — Designer r32\.4\.22 Pro · project show · 2 tracks/);
  });

  it('a Designer that does not answer leaves it unconnected with the reason', async () => {
    host.down = true;
    expect(await connectDisguise()).toBe(false);
    expect(useDisguise.getState().error).toMatch(/did not answer/);
    expect(dg()[0]).toMatch(/^CONNECT — /);
  });

  it('a restarted Designer (its module gone) gets the module again and the call is retried', async () => {
    await connectDisguise();
    host.registered = 0;
    await pollDisguiseNow();
    expect(host.registered).toBeGreaterThan(0);
    expect(useDisguise.getState().connected).toBe(true);
  });

  it('START AT is the song’s, saved in its record', async () => {
    await connectDisguise();
    setStartBeat(16);
    expect(songDataFor(songId).disguise?.startBeat).toBe(16);
  });
});

describe('DISGUISE BRIDGE store — LINK', () => {
  it('binds by the lane’s name, and LINK saves VALUE (the field’s range) and CHOICE (its options) bindings', async () => {
    await connectDisguise();
    linkLane('k2', 'Screen', 'speed');
    linkLane('k3', 'Screen', 'blendMode');
    linkLane('k4', 'Screen', 'mapping');
    const rows = disguiseBindings().rows;
    expect(rows.map((r) => [r.lane.id, r.from, r.binding.kind, r.problem ?? null])).toEqual([
      ['k1', 'name', 'value', null], ['k2', 'saved', 'value', null], ['k3', 'saved', 'choice', null], ['k4', 'saved', 'choice', null],
    ]);
    expect(rows[1].binding).toMatchObject({ lo: -4, hi: 4 });
    expect(rows[2].binding.choices?.map((c) => c.label)).toEqual(['Over', 'Alpha', 'Add', 'Multiply']);
    expect(rows[3].binding.choices?.map((c) => c.value)).toEqual(['objects/projection/a.apx', 'objects/projection/b.apx']);
    unlinkLane('k2');
    expect(disguiseBindings().rows.map((r) => r.lane.id)).toEqual(['k1', 'k3', 'k4']);
    expect(dg().some((m) => m.startsWith('LINK — Blend → Screen › blendMode (a choice of 4)'))).toBe(true);
  });

  it('CREATE LANES makes lanes named “Layer › field [lo..hi]” at the field’s value, which bind by their names', async () => {
    await connectDisguise();
    const t = useDisguise.getState().track!;
    const wash = t.layerList.find((l) => l.name === 'Wash')!;
    const r = createDisguiseLanes([{ layer: wash, field: wash.fields.find((f) => f.name === 'tint.r')! }]);
    expect(r.created).toEqual(['Wash › tint.r [0..1]']);
    expect(E.kfTracks.at(-1)?.keys[0][1]).toBe(1);
    expect(disguiseBindings().rows.find((x) => x.lane.name === 'Wash › tint.r [0..1]')?.from).toBe('name');
  });
});

describe('DISGUISE BRIDGE store — BAKE', () => {
  it('bakes onto a copy of the track, never the track itself, and reads back what Designer plays', async () => {
    await connectDisguise();
    linkLane('k2', 'Screen', 'speed');
    linkLane('k3', 'Screen', 'blendMode', { choices: [{ label: 'Over', value: 0 }, { label: 'Add', value: 2 }] });
    linkLane('k4', 'Screen', 'mapping');
    const rep = await bakeDisguise();
    expect(rep.ok).toBe(true);
    expect(rep.lines[0]).toMatch(/^4 fields, \d+ keys on fathom - StruKture — read back through Designer$/);
    const copy = host.tracks.find((t) => t.path === 'objects/track/fathom - StruKture.apx')!;
    const own = host.tracks.find((t) => t.path === 'objects/track/fathom.apx')!;
    const field = (t: typeof copy, l: string, f: string) => t.layers.find((x) => x.name === l)!.fields.find((x) => x.name === f)!;
    expect(field(own, 'Screen', 'brightness').keys).toHaveLength(1);
    const bright = field(copy, 'Screen', 'brightness').keys;
    // linear, a smooth fall as ONE Designer cubic key (both its ends flat), the held 0, the step: five exact keys
    expect(bright.map((k) => k[2])).toEqual([1, 2, 0, 0, 0].slice(0, bright.length));
    expect(bright[1]).toEqual([8, 1, 2]);
    // the smooth fall ends on 0 at beat 16; the STEPPED hold jumps to 0.6 exactly at beat 24 (12 s on the 120 BPM track)
    expect(d3Eval(bright, 12)).toBeCloseTo(0.5, 6);
    expect(d3Eval(bright, 24 - 1e-9)).toBe(0);
    expect(d3Eval(bright, 24)).toBe(Math.fround(0.6));
    // speed: the lane's 0.5 → 1 onto -4..4
    expect(field(copy, 'Screen', 'speed').keys[0][1]).toBe(0);
    // blend: a switch from Over (0) to Add (2) at beat 10 (5 s → beat 10)
    expect(field(copy, 'Screen', 'blendMode').keys.map((k) => [k[0], k[1], k[2]])).toEqual([[0, 0, 0], [10, 2, 0]]);
    expect(field(copy, 'Screen', 'mapping').res).toEqual([[0, 'objects/projection/a.apx'], [12, 'objects/projection/b.apx']]);
    const stamp = songDataFor(songId).disguise?.bake;
    expect(stamp).toMatchObject({ copyName: 'fathom - StruKture', fields: 4, readback: 0 });
    expect(bakeIsStale()).toBe(false);
    E.kfTracks[1].keys.push([40, 0, 'linear']);
    bumpKeyframes();
    expect(bakeIsStale()).toBe(true);
    expect(dg().find((m) => m.startsWith('BAKE —'))).toBe(rep.lines[0].replace(/^/, 'BAKE — '));
  });

  it('START AT moves every key: song 0 s on track beat 8', async () => {
    await connectDisguise();
    setStartBeat(8);
    const rep = await bakeDisguise();
    expect(rep.ok).toBe(true);
    const keys = host.tracks.find((t) => t.path.endsWith(' - StruKture.apx'))!.layers[0].fields[0].keys;
    expect(keys[0][0]).toBe(8);
    expect(d3Eval(keys, 8 + 24 - 1e-9)).toBe(0);
    expect(d3Eval(keys, 8 + 24)).toBe(Math.fround(0.6));
  });

  it('says why nothing could be baked, and writes nothing', async () => {
    const off = await bakeDisguise();
    expect(off).toMatchObject({ ok: false, error: 'connect to Designer first' });
    await connectDisguise();
    E.kfTracks = E.kfTracks.filter((t) => t.id !== 'k1');
    songDataFor(songId).kfTracks = E.kfTracks;
    const none = await bakeDisguise();
    expect(none.ok).toBe(false);
    expect(none.error).toMatch(/LINK one first/);
    expect(host.tracks.some((t) => t.path.endsWith(' - StruKture.apx'))).toBe(false);
  });

  it('a lane the baker cannot certify stops the bake before anything is written', async () => {
    await connectDisguise();
    E.kfTracks[0].keys = [[0, 1.5, 'linear']];
    const r = await bakeDisguise();
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/outside 0…1/);
    expect(host.calls.some((c) => c === 'op copy_track')).toBe(false);
  });
});

describe('DISGUISE BRIDGE store — LIVE, FOLLOW, the plugin', () => {
  it('LIVE sets Designer’s OSC device up, an expression per VALUE field and a route per lane; OFF puts it all back', async () => {
    await connectDisguise();
    const own = host.tracks.find((t) => t.path === 'objects/track/fathom.apx')!;
    own.layers[0].fields[0].expression = 'self * 0.5';
    linkLane('k2', 'Screen', 'speed');
    const lines = await startDisguiseLive();
    expect(lines).toEqual([
      'Screen › brightness [0..1] → Screen › brightness = osc:strukture.screen_brightness',
      'Speed → Screen › speed = -4 + 8 * osc:strukture.speed',
    ]);
    // what Designer reads: the OSC address with dots for slashes (a "/" in an expression is a division there)
    expect(own.layers[0].fields.map((f) => f.expression)).toEqual(expect.arrayContaining(['osc:strukture.screen_brightness', '-4 + 8 * osc:strukture.speed']));
    expect(host.osc[0]).toMatchObject({ active: true, started: true });
    expect(useSettings.getState().set.dests.find((d) => d.name === 'Disguise Bridge')).toMatchObject({ on: true, host: '127.0.0.1', port: '7401' });
    const routes = useRouting.getState().mappings.filter((m) => m.src.startsWith('DSG·'));
    expect(routes.map((m) => [m.curve, m.addr, m.target, m.songId, m.on])).toEqual([
      ['kf:k1', '/strukture/screen_brightness', 'Disguise Bridge', songId, true],
      ['kf:k2', '/strukture/speed', 'Disguise Bridge', songId, true],
    ]);
    await stopDisguiseLive();
    expect(own.layers[0].fields[0].expression).toBe('self * 0.5');
    expect(own.layers[0].fields[1].expression).toBe('');
    expect(useRouting.getState().mappings.filter((m) => m.src.startsWith('DSG·')).every((m) => !m.on)).toBe(true);
    expect(dg().filter((m) => /^LIVE (on|off)/.test(m))).toHaveLength(2);
  });

  it('FOLLOW (API) puts Designer on the baked copy at the song’s time', async () => {
    await connectDisguise();
    await bakeDisguise();
    await (await import('./disguiseStore')).refreshDisguise();
    setDisguiseFollow('api');
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(host.transport.trackPath).toBe('objects/track/fathom - StruKture.apx');
    expect(dg()).toContain('FOLLOW — Designer’s transport follows StruKture through its web API');
  });

  it('a re-bake replaces the copy: a Designer still holding the old one is moved onto the new one', async () => {
    await connectDisguise();
    await bakeDisguise();
    setDisguiseFollow('api');
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    const first = host.tracks.find((t) => t.path === 'objects/track/fathom - StruKture.apx')!.uid;
    expect(host.transport.trackUid).toBe(first);
    expect((await bakeDisguise()).ok).toBe(true);
    const second = host.tracks.find((t) => t.path === 'objects/track/fathom - StruKture.apx')!.uid;
    expect(second).not.toBe(first);
    expect(host.transport.trackUid).toBe(second);
    expect(dg()).toContain('BAKE — Designer was on the last bake\'s fathom - StruKture: it now has the new one');
  });

  it('the plugin’s actions arrive through Designer on the next poll, and what StruKture pushes is what it shows', async () => {
    await connectDisguise();
    host.queue.push({ do: 'bake' });
    await pollDisguiseNow();
    await new Promise((r) => setTimeout(r, 0));
    for (let i = 0; i < 20 && useDisguise.getState().busy; i++) await new Promise((r) => setTimeout(r, 5));
    expect(dg()).toContain('StruKture Link (in Designer) asked: BAKE');
    expect(useDisguise.getState().lastBake?.ok).toBe(true);
    await pollDisguiseNow();
    expect(host.state).toMatchObject({ app: 'StruKture', song: { name: 'Fathom' }, track: { name: 'fathom' } });
  });

  it('INSTALL puts StruKture Link into d3 Projects › common › plugins', async () => {
    await connectDisguise();
    const dir = await installDisguisePlugin();
    expect(dir).toBe('C:\\Users\\me\\Documents\\d3 Projects\\common\\plugins\\StruKture Link');
    expect(JSON.parse(await fs().readText(`${dir}\\d3plugin.json`))).toEqual({ name: 'StruKture Link', requiresSession: true });
    expect(await fs().readText(`${dir}\\index.html`)).toMatch(/<title>StruKture Link<\/title>/);
  });

  it('CONNECT installs StruKture Link in a Designer on this computer, brings an old copy up to date, and writes nothing when it is current [0.50.1]', async () => {
    const dir = 'C:\\Users\\me\\Documents\\d3 Projects\\common\\plugins\\StruKture Link';
    const plugin = () => dg().filter((m) => m.startsWith('PLUGIN — '));
    expect(useDisguise.getState().autoPlugin).toBe(true);   // on unless unticked
    await connectDisguise();
    expect(await fs().readText(`${dir}\\index.html`)).toMatch(/<title>StruKture Link<\/title>/);
    expect(plugin()).toEqual([expect.stringMatching(/^PLUGIN — StruKture Link installed in .*StruKture Link: OPEN IN DESIGNER opens it now/)]);
    // the same plugin: nothing written, nothing said — also when Windows saved it with CRLF line ends
    disconnectDisguise();
    await connectDisguise();
    expect(plugin()).toHaveLength(1);
    await fs().writeText(`${dir}\\index.html`, (await fs().readText(`${dir}\\index.html`)).replace(/\n/g, '\r\n'));
    disconnectDisguise();
    await connectDisguise();
    expect(plugin()).toHaveLength(1);
    // a StruKture update changed the page: brought up to date
    await fs().writeText(`${dir}\\index.html`, '<html>an older StruKture Link</html>');
    disconnectDisguise();
    await connectDisguise();
    expect(plugin()[1]).toBe(`PLUGIN — StruKture Link brought up to date in ${dir}`);
    expect(await fs().readText(`${dir}\\index.html`)).toMatch(/<title>StruKture Link<\/title>/);
    expect(useDisguise.getState().pluginPath).toBe(dir);
  });

  it('INSTALL ON CONNECT unticked, or a Designer on another computer: CONNECT leaves the plugins folder alone', async () => {
    const dir = 'C:\\Users\\me\\Documents\\d3 Projects\\common\\plugins\\StruKture Link';
    setDisguiseSettings({ autoPlugin: false });
    await connectDisguise();
    await expect(fs().readText(`${dir}\\index.html`)).rejects.toBeTruthy();
    expect(await syncDisguisePlugin()).toBe('skipped');
    setDisguiseSettings({ autoPlugin: true, host: '10.0.0.5' });
    expect(await syncDisguisePlugin()).toBe('skipped');
    expect(dg().some((m) => m.startsWith('PLUGIN — '))).toBe(false);
  });

  it('OPEN IN DESIGNER installs the plugin and opens it in a window of Designer’s own, at the address Designer serves it', async () => {
    await expect(openDisguisePlugin()).rejects.toThrow(/connect to Designer first/);
    await connectDisguise();
    await openDisguisePlugin();
    expect(await fs().readText('C:\\Users\\me\\Documents\\d3 Projects\\common\\plugins\\StruKture Link\\d3plugin.json')).toMatch(/StruKture Link/);
    expect(host.opened).toEqual([{ name: 'StruKture Link', type: 'web', url: 'http://127.0.0.1/projects/common/plugins/StruKture%20Link/?director=127.0.0.1:80' }]);
    expect(pluginUrl(8080)).toBe('http://127.0.0.1:8080/projects/common/plugins/StruKture%20Link/?director=127.0.0.1:8080');
    expect(dg()).toContain('PLUGIN — StruKture Link opened in Designer');
    expect(useDisguise.getState().busy).toBeNull();
  });

  it('disguise_status carries the bindings, the bake and LIVE', async () => {
    await connectDisguise();
    const st = disguiseStatus() as { designer: { connected: boolean }; bindings: { lane: string }[]; live: { on: boolean } };
    expect(st.designer.connected).toBe(true);
    expect(st.bindings.map((b) => b.lane)).toEqual(['Screen › brightness [0..1]']);
    expect(st.live.on).toBe(false);
  });
});

describe('DISGUISE BRIDGE store — the review’s cases [0.50.0]', () => {
  it('a re-bake that stops half way forgets the last bake: FOLLOW no longer plays the half-written copy as baked', async () => {
    await connectDisguise();
    linkLane('k2', 'Screen', 'speed');
    expect((await bakeDisguise()).ok).toBe(true);
    expect(songDataFor(songId).disguise?.bake).toBeTruthy();
    host.failOp = { op: 'bake', nth: 2 };
    const r = await bakeDisguise();
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/only partly baked — BAKE again/);
    expect(songDataFor(songId).disguise?.bake).toBeUndefined();
    expect(useDisguise.getState().busy).toBeNull();
  });

  it('a call Designer’s one-second limit rolls back goes again in halves: a dense lane still bakes whole and reads back', async () => {
    songDataFor(songId).kfTracks.find((t) => t.id === 'k2')!.keys = Array.from({ length: 3000 }, (_, i) => [i * 0.01, i % 2 ? 1 : 0.2, 'stepped'] as [number, number, string]);
    bumpKeyframes();
    await connectDisguise();
    linkLane('k2', 'Screen', 'speed');
    host.limitKeys = 1000;
    host.limitBeats = 200;   // the read-back too: Designer's eval scans a long field's keys
    const r = await bakeDisguise();
    expect(r.ok).toBe(true);
    expect(host.calls.filter((c) => c === 'limit verify').length).toBe(2);   // 500 → 250 → 125, then 125 at a time
    expect(r.stamp?.readback).toBeLessThan(1e-5);
    const speed = host.tracks.find((t) => t.path === 'objects/track/fathom - StruKture.apx')!.layers[0].fields.find((f) => f.name === 'speed')!;
    expect(speed.keys.length).toBeGreaterThan(2900);
    expect(r.stamp?.keys).toBeGreaterThanOrEqual(speed.keys.length);
    expect(host.calls.filter((c) => c === 'limit bake').length).toBe(2);   // 3000 → 1500 → 750, then 750 at a time
    expect(host.calls.filter((c) => c === 'op bake').length).toBeGreaterThanOrEqual(6);
  });

  it('LIVE OFF puts back what is still there, says what is gone, and keeps everything when Designer cannot be reached', async () => {
    await connectDisguise();
    const own = host.tracks.find((t) => t.path === 'objects/track/fathom.apx')!;
    own.layers[0].fields[0].expression = 'self * 0.5';
    linkLane('k2', 'Screen', 'speed');
    await startDisguiseLive();
    // Designer cannot be reached: nothing is forgotten
    host.down = true;
    await stopDisguiseLive();
    expect(songDataFor(songId).disguise?.live?.prev).toMatchObject({ 'Screen|brightness': 'self * 0.5' });
    expect(dg().some((m) => /StruKture keeps them/.test(m))).toBe(true);
    // back, with the speed field removed in Designer: brightness goes back, speed is said
    host.down = false;
    own.layers[0].fields = own.layers[0].fields.filter((f) => f.name !== 'speed');
    await stopDisguiseLive();
    expect(own.layers[0].fields[0].expression).toBe('self * 0.5');
    expect(songDataFor(songId).disguise?.live).toBeUndefined();
    expect(dg().some((m) => m === 'LIVE off — Screen › speed is not on the track any more: nothing to put back')).toBe(true);
  });

  it('a STANDBY computer reads Designer only: the plugin’s queue and what it shows stay the LIVE computer’s, LIVE OFF writes nothing', async () => {
    await connectDisguise();
    await startDisguiseLive();
    host.state = { app: 'StruKture', from: 'the LIVE computer' };
    host.queue.push({ do: 'bake', at: 0 });
    standby = true;
    await pollDisguiseNow();
    expect(host.queue).toHaveLength(1);
    expect(host.state).toEqual({ app: 'StruKture', from: 'the LIVE computer' });
    const own = host.tracks.find((t) => t.path === 'objects/track/fathom.apx')!;
    const before = own.layers[0].fields[0].expression;
    await stopDisguiseLive();
    expect(own.layers[0].fields[0].expression).toBe(before);
    expect(useDisguise.getState().live).toBe(false);
  });

  it('LIVE refuses to start while a BAKE runs, and FOLLOW stays on the song’s own track while LIVE is on', async () => {
    await connectDisguise();
    await bakeDisguise();
    useDisguise.setState({ busy: 'bake' });
    await expect(startDisguiseLive()).rejects.toThrow(/busy \(BAKE\)/);
    useDisguise.setState({ busy: null });
    await (await import('./disguiseStore')).refreshDisguise();
    await startDisguiseLive();
    setDisguiseFollow('api');
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(host.transport.trackPath).toBe('objects/track/fathom.apx');
  });

  it('two lanes that would share a LIVE address get their own', async () => {
    const { liveAddresses } = await import('./disguiseBridge');
    const m = liveAddresses([{ id: 'k1', name: 'Video 1' }, { id: 'k2', name: 'video-1' }, { id: 'k3', name: 'Other' }]);
    expect([...m.values()]).toEqual(['/strukture/video_1_k1', '/strukture/video_1_k2', '/strukture/other']);
  });
});

describe('DISGUISE BRIDGE store — answers of a connection that ended [0.64.0]', () => {
  /** every request to Designer waits while `hold` is on; let() answers them (or, `host.down`, fails them) */
  let hold = false;
  let waiting: (() => void)[] = [];
  const letGo = () => { hold = false; for (const w of waiting.splice(0)) w(); };
  beforeEach(() => {
    vi.useFakeTimers();
    hold = false; waiting = [];
    setDisguiseHttp(async (req) => { if (hold) await new Promise<void>((r) => { waiting.push(r); }); return host.http(req); });
  });
  afterEach(() => { letGo(); vi.useRealTimers(); });

  it('DISCONNECT with a poll on its way stays disconnected, whether it answers or fails: AUTO CONNECT stays off and Designer is left alone', async () => {
    for (const late of ['answers', 'fails'] as const) {
      host.down = false;
      await connectDisguise();
      setDisguiseFollow('api');
      await vi.advanceTimersByTimeAsync(10);
      hold = true;
      await vi.advanceTimersByTimeAsync(2100);
      expect(waiting).toHaveLength(1);
      disconnectDisguise();
      host.queue.push({ do: 'live', value: true });
      const calls = host.calls.filter((c) => !c.startsWith('op poll')).length;
      if (late === 'fails') host.down = true;
      await vi.advanceTimersByTimeAsync(4000);
      // Designer answers again to whoever still asks
      letGo();
      await vi.advanceTimersByTimeAsync(1);
      host.down = false;
      await vi.advanceTimersByTimeAsync(10000);
      expect(useDisguise.getState()).toMatchObject({ connected: false, autoConnect: false, live: false, transport: null });
      expect(host.calls.filter((c) => c === 'op set_expr')).toEqual([]);
      // (the poll itself reaches Designer; nothing goes out after it)
      expect(host.calls.filter((c) => !c.startsWith('op poll')).length - calls).toBeLessThanOrEqual(2);
      host.queue.length = 0;
    }
  });

  it('DISCONNECT while CONNECT waits calls that CONNECT off', async () => {
    hold = true;
    const waits = connectDisguise();
    await vi.advanceTimersByTimeAsync(10);
    disconnectDisguise();
    letGo();
    await vi.advanceTimersByTimeAsync(8000);
    expect(await waits).toBe(false);
    expect(useDisguise.getState()).toMatchObject({ connected: false, autoConnect: false, busy: null, hello: null, error: '' });
    expect(dg().filter((m) => m.startsWith('CONNECT'))).toEqual([]);
    expect(host.calls.filter((c) => c === 'op poll')).toEqual([]);
  });

  it('another HOST while the old one owes an answer: that answer is dropped', async () => {
    await connectDisguise();
    hold = true;
    await vi.advanceTimersByTimeAsync(2100);
    setDisguiseSettings({ host: '10.0.0.5' });
    letGo();
    await vi.advanceTimersByTimeAsync(0);
    expect(useDisguise.getState()).toMatchObject({ connected: false, hello: null, track: null });
  });

  it('DISCONNECT and CONNECT again while a poll is on its way leaves one poll running', async () => {
    await connectDisguise();
    hold = true;
    await vi.advanceTimersByTimeAsync(2100);
    const old = waiting.splice(0);
    hold = false;
    disconnectDisguise();
    await connectDisguise();
    for (const w of old) w();
    await vi.advanceTimersByTimeAsync(0);
    const polls = () => host.calls.filter((c) => c === 'op poll').length;
    const n = polls();
    await vi.advanceTimersByTimeAsync(20000);
    expect(polls() - n).toBe(10);
  });
});

describe('DISGUISE BRIDGE store — LIVE goes with the song in view [0.64.0]', () => {
  // on the fake clock: 40 real 1 ms timers take 0.3 s and more on a busy runner, and one test here settles 18 times
  const pass = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); };
  const settle = () => pass(40);
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const liveLog = () => dg().filter((m) => /^LIVE (on|off|waits)/.test(m));
  const expr = () => host.tracks.find((t) => t.path === 'objects/track/fathom.apx')!.layers[0].fields[0].expression;
  const openSong = async (id: string | null) => { setActiveSong(id); await settle(); };

  it('a song that cannot run it puts the fields back and LIVE waits, said once; the next song that can starts it again', async () => {
    const calm = addSong('Night Signal'), low = addSong('Low Tide');
    setActiveSong(songId);
    await connectDisguise();
    await startDisguiseLive();
    await openSong(calm);
    expect(useDisguise.getState()).toMatchObject({ live: false, liveSongId: null });
    expect(useDisguise.getState().liveWaiting).toMatch(/^no Designer track for Night Signal/);
    expect(expr()).toBe('');
    expect(useRouting.getState().mappings.filter((m) => m.src.startsWith('DSG·')).every((m) => !m.on)).toBe(true);
    await openSong(low);
    expect(useDisguise.getState().liveWaiting).toMatch(/^no Designer track for Low Tide/);
    await openSong(songId);
    expect(useDisguise.getState()).toMatchObject({ live: true, liveSongId: songId, liveWaiting: '', error: '' });
    expect(expr()).toBe('osc:strukture.screen_brightness');
    expect(liveLog()).toEqual([
      expect.stringMatching(/^LIVE on — 1 field of fathom/),
      expect.stringMatching(/^LIVE waits — no Designer track for Night Signal.*: the fields play their own keys again, and LIVE goes on with the next song that can run it$/),
      expect.stringMatching(/^LIVE on — 1 field of fathom/),
    ]);
    expect((disguiseStatus() as { live: { waiting: string | null } }).live.waiting).toBeNull();
  });

  it('a song opened while a BAKE runs: LIVE goes on with it once the bake is through', async () => {
    const calm = addSong('Night Signal');
    setActiveSong(songId);
    await connectDisguise();
    await startDisguiseLive();
    await openSong(calm);
    expect(useDisguise.getState().live).toBe(false);
    useDisguise.setState({ busy: 'bake' });                          // another song's bake is still writing
    await openSong(songId);
    expect(useDisguise.getState().liveWaiting).toMatch(/busy \(BAKE\)/);
    useDisguise.setState({ busy: null });
    await settle();
    expect(useDisguise.getState()).toMatchObject({ live: true, liveSongId: songId, liveWaiting: '', error: '' });
  });

  it('a FILLER is said as one', async () => {
    const i = useApp.getState().addSong({ name: 'Interlude', dur: null, bpm: null, nEv: 0, source: '', filler: { bars: 8, bpm: 120 } as never });
    const filler = useApp.getState().songs[i].id;
    songDataFor(filler).analysis = fakeAnalysis(16);
    setActiveSong(songId);
    await connectDisguise();
    await startDisguiseLive();
    await openSong(filler);
    expect(useDisguise.getState().liveWaiting).toBe('Interlude is a FILLER');
    expect((disguiseStatus() as { live: { on: boolean; waiting: string | null } }).live).toMatchObject({ on: false, waiting: 'Interlude is a FILLER' });
  });

  it('LIVE OFF, DISCONNECT, no song in view (PANIC on a filler, a project closed) and a STANDBY end the wait', async () => {
    const calm = addSong('Night Signal');
    const wait = async () => { standby = false; if (!useDisguise.getState().connected) await connectDisguise(); await openSong(songId); if (!useDisguise.getState().live) await startDisguiseLive(); await openSong(calm); expect(useDisguise.getState().liveWaiting).not.toBe(''); };
    const ends: [string, () => Promise<void> | void][] = [
      ['LIVE OFF', () => stopDisguiseLive()], ['DISCONNECT', () => disconnectDisguise()], ['no song', () => openSong(null)], ['STANDBY', async () => { standby = true; await openSong(songId); }],
    ];
    for (const [why, end] of ends) {
      await wait();
      await end();
      expect(useDisguise.getState().liveWaiting, why).toBe('');
      standby = false;
      if (!useDisguise.getState().connected) await connectDisguise();
      await openSong(calm);
      await openSong(songId);
      expect(useDisguise.getState().live, why).toBe(false);
    }
  });

  it('songs switched faster than Designer takes LIVE: it ends on the song in view', async () => {
    const i = host.tracks.findIndex((t) => t.name === 'encore');
    host.tracks[i].layers = JSON.parse(JSON.stringify(host.tracks[0].layers)) as typeof host.tracks[0]['layers'];
    const encore = addSong('Encore');
    setActiveSong(songId);
    await connectDisguise();
    await startDisguiseLive();
    setDisguiseHttp(async (req) => { await new Promise((r) => setTimeout(r, 3)); return host.http(req); });
    setActiveSong(encore);
    await pass(12);
    setActiveSong(songId);
    await pass(12);
    setActiveSong(encore);
    await vi.waitFor(() => expect(useDisguise.getState()).toMatchObject({ live: true, liveSongId: encore, busy: null }), { timeout: 2000 });
    await settle();
    expect(useDisguise.getState()).toMatchObject({ live: true, liveSongId: encore, liveWaiting: '' });
    expect(host.tracks[i].layers[0].fields[0].expression).toBe('osc:strukture.screen_brightness');
    expect(expr()).toBe('');
  });

  it('a Designer that was away at the song change: LIVE moves once it answers again', async () => {
    const calm = addSong('Night Signal');
    for (const again of [() => connectDisguise(true), () => pollDisguiseNow()]) {
      setActiveSong(songId);
      await connectDisguise();
      await startDisguiseLive();
      useDisguise.setState({ connected: false });
      await openSong(calm);
      expect(useDisguise.getState()).toMatchObject({ live: true, liveSongId: songId });
      await again();
      await settle();
      expect(useDisguise.getState().live).toBe(false);
      expect(useDisguise.getState().liveWaiting).toMatch(/Night Signal/);
      expect(expr()).toBe('');
      disconnectDisguise();
    }
  });

  it('the TRACK picked for the song it waits on starts it there', async () => {
    const calm = addSong('Night Signal');
    setActiveSong(songId);
    await connectDisguise();
    await startDisguiseLive();
    await openSong(calm);
    expect(useDisguise.getState().liveWaiting).not.toBe('');
    await setSongTrack('objects/track/fathom.apx');
    await settle();
    expect(useDisguise.getState()).toMatchObject({ live: true, liveSongId: calm, liveWaiting: '' });
  });

  it('the first song opened after CONNECT gets its track read (no song was in view before it)', async () => {
    setActiveSong(null);
    await connectDisguise();
    expect(useDisguise.getState().track).toBeNull();
    await openSong(songId);
    expect(useDisguise.getState().track?.name).toBe('fathom');
  });
});
