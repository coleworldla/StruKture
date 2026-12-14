/**
 * TOUCHDESIGNER BRIDGE over MCP — the touchdesigner_ tools against the pretend Strukture Timeline component: they are
 * listed in order, they do what the panel does through the same store (LOG lines included), FOLLOW THE MODEL opens the
 * panel (a read by the first read only), BAKE ALL asks before it removes, and TouchDesigner's refusals come back as
 * the call's error in its own words.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** a pretend transport for MEASURE LATENCY: playing from `pos0` since `t0` (performance.now ms) */
const tp = { playing: false, pos0: 3, t0: 0, songId: null as string | null };
const heardAt = (perfMs: number) => tp.pos0 + (perfMs - tp.t0) / 1000;
vi.mock('./transportReading', async (orig) => ({
  ...(await orig<typeof import('./transportReading')>()),
  transportReading: (perfMs = performance.now()) => ({
    playing: tp.playing, positionSec: heardAt(perfMs), heardSec: heardAt(perfMs), perfMs, wallSec: (performance.timeOrigin + perfMs) / 1000,
    rate: 1, rateV: 100, durationSec: 20, loop: null, songId: tp.songId, songName: null, switching: false,
  }),
}));
import { handleMcpRequest, isReadCall, resetFollowReads } from './mcp';
import { useProject } from './projectStore';
import { allSongData, setActiveSong, songDataFor, type KfTrack } from './state';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { defaultSettings, useSettings } from '@/settings/settings';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { hasPanel } from '@/dock/tree';
import { clearLog, logEntries } from '@/log/log';
import type { Analysis } from './analysis';
import { fakeComp, fakeFloat, installTdHost, type FakeTd } from '@/test/tdHost';
import { setTdHttp } from './tdApi';
import { TD_PROTOCOL, type TdPar, type TdScenePayload } from './tdProtocol';
import { disconnectTd, setTdSettings, tdRecord, useTouchDesigner } from './tdStore';

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { isError: r.isError, text: r.content[0].text, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};
const isOpen = (key: Parameters<typeof hasPanel>[1]) => { const d = useApp.getState().dock; return !!d.floats[key] || hasPanel(d.layout, key); };
const settle = () => new Promise((r) => setTimeout(r, 30));
const lines = () => logEntries().map((e) => `${e.src}: ${e.msg}`);
const fakeAnalysis = (dur: number): Analysis => ({ dur, beatDur: 0.5, bpm: 120, beats: [0], downbeats: [0], sections: [], totalBeats: dur * 2 } as unknown as Analysis);
const lanes = (): KfTrack[] => [
  { id: 'k1', name: 'geo1 › tx [-2..2]', addr: '', color: '#fff', smooth: false, keys: [[0, 0, 'linear'], [8, 1, 'smooth'], [16, 0.25, 'linear']] },
  { id: 'k3', name: 'Speed', addr: '', color: '#fff', smooth: false, keys: [[0, 0.5, 'linear'], [16, 1, 'linear']] },
];
const stray = (): TdScenePayload => ({
  protocol: TD_PROTOCOL, channels: [],
  scene: { id: 'song_gone', name: 'Low Tide', order: 9, startTc: '02:00:00:00', startSec: 7200, fps: '30', rate: 60, length: 10, sceneComp: '/project1/scenes/low_tide', target: null, bakeVersion: 'x', bakedAt: '', baker: '', worstError: 0, thumbAt: null },
});

let host: FakeTd;
const ids: string[] = [];

function addSong(name: string, sha: string, tc: string): string {
  const i = useApp.getState().addSong({ name, dur: 20, bpm: 120, nEv: 0, source: `C:/Music/${name}.wav`, tcOffset: tc, fingerprint: { sha256: sha.repeat(64), size: 1, durationSec: 20 } }, { activate: false });
  const id = useApp.getState().songs[i].id;
  const d = songDataFor(id);
  d.analysis = fakeAnalysis(20);
  d.kfTracks = lanes();
  d.paramGroups = [];
  d.touchdesigner = { sceneComp: `/project1/scenes/${name.toLowerCase().replace(/ /g, '_')}`, target: '/project1/scene', bindings: [] };
  return id;
}

beforeEach(() => {
  clearLog();
  setFileStore(new MemoryFileStore());
  useSettings.setState({ set: { ...defaultSettings(), fps: '30' } });
  useApp.setState({ songs: [], activeSong: 0 });
  allSongData().clear();
  setActiveSong(null);
  host = installTdHost();
  const menu: TdPar = { ...fakeFloat('mode'), style: 'Menu', kind: 'menu', menuNames: ['calm', 'build', 'drop'], menuLabels: ['Calm', 'Build', 'Drop'] };
  const text: TdPar = { ...fakeFloat('label'), style: 'Str', kind: null, drivable: false, reason: 'a text parameter takes words, not a number' };
  host.ops.set('/project1/scene', fakeComp('/project1/scene', [fakeFloat('opacity')], [{ path: '/project1/scene/geo1', name: 'geo1', type: 'geometryCOMP' }]));
  host.ops.set('/project1/scene/geo1', fakeComp('/project1/scene/geo1', [fakeFloat('tx', { normMin: -5, normMax: 5 }), menu, text], []));
  host.ops.set('/project1/scenes/paper_moons', fakeComp('/project1/scenes/paper_moons'));
  host.ops.set('/project1/scenes/night_signal', fakeComp('/project1/scenes/night_signal'));
  setTdSettings({ host: '127.0.0.1', port: 47940, pin: '', autoConnect: false });
  useTouchDesigner.setState({ connected: false, status: null, error: '', busy: null, progress: null, selected: null, inspects: {}, thumbs: {}, lastBake: null, lastBakeAll: null });
  ids.length = 0;
  ids.push(addSong('Paper Moons', 'a', '01:00:00:00'), addSong('Night Signal', 'b', '01:05:00:00'));
  setActiveSong(ids[0]);
  usePrefs.setState({ mcpFollow: false });
  // a project open and loaded: the set list goes to TouchDesigner and scene COMPs set there come back
  useProject.setState({ started: true, loading: false });
});
afterEach(() => { disconnectTd(); host.uninstall(); usePrefs.setState({ mcpFollow: false }); });

describe('touchdesigner_ tools', () => {
  it('tool names in order', async () => {
    const r = (await handleMcpRequest('tools/list', {})) as { tools: { name: string }[] };
    expect(r.tools.map((t) => t.name).filter((n) => n.startsWith('touchdesigner_'))).toEqual([
      'touchdesigner_status', 'touchdesigner_open', 'touchdesigner_inspect', 'touchdesigner_scene', 'touchdesigner_add_scenes', 'touchdesigner_bind', 'touchdesigner_create_lanes',
      'touchdesigner_shorten_lanes', 'touchdesigner_bake', 'touchdesigner_send_times', 'touchdesigner_thumbnail', 'touchdesigner_preview', 'touchdesigner_measure_latency', 'touchdesigner_remove_scene',
    ]);
  });

  it('status is a read and does not open the panel after the first read', async () => {
    expect(isReadCall('touchdesigner_status', {})).toBe(true);
    expect(isReadCall('touchdesigner_inspect', { op: '/project1' })).toBe(true);
    expect(isReadCall('touchdesigner_bake', { all: true })).toBe(false);
    resetFollowReads();
    usePrefs.setState({ mcpFollow: true });
    expect(isOpen('touchdesigner')).toBe(false);
    const st = await call('touchdesigner_status');
    expect(st.isError).toBe(false);
    expect(st.value.connection).toMatchObject({ host: '127.0.0.1', port: 47940, pinSet: false, connected: false });
    expect(st.value.touchdesigner).toBeNull();
    expect(st.value.songs.map((s: { name: string; state: string; startTc: string }) => [s.name, s.state, s.startTc])).toEqual([['Paper Moons', 'NOT BAKED', '01:00:00:00'], ['Night Signal', 'NOT BAKED', '01:05:00:00']]);
    expect(st.value.songs[0].lanes.map((l: { lane: string; from: string }) => [l.lane, l.from])).toEqual([['geo1 › tx [-2..2]', 'lane name']]);
    expect(st.value.songs[0].unmatched).toEqual(['Speed']);
    expect(st.value.plannedRemovals).toEqual([]);
    // FOLLOW opens the panel through a dynamic import: give a busy machine more than one settle
    for (let i = 0; i < 50 && !isOpen('touchdesigner'); i++) await settle();
    expect(isOpen('touchdesigner')).toBe(true);
    expect(isOpen('log')).toBe(false);
    // closed by the operator: polling the reads leaves it closed
    useApp.getState().closePanel('touchdesigner');
    for (let k = 0; k < 2; k++) await call('touchdesigner_status');
    await settle();
    expect(isOpen('touchdesigner')).toBe(false);
  });

  it('a write opens the panel with FOLLOW THE MODEL on', async () => {
    resetFollowReads();
    usePrefs.setState({ mcpFollow: true });
    const r = await call('touchdesigner_scene', { songId: 'Night Signal', startTc: '01:06:00:00', thumbAt: 12 });
    expect(r.isError).toBe(false);
    expect(r.value.song).toMatchObject({ id: ids[1], startTc: '01:06:00:00', thumbAt: 12 });
    await settle();
    expect(isOpen('touchdesigner')).toBe(true);
    expect(useTouchDesigner.getState().selected).toBe(ids[1]);
    expect(lines()).toEqual(expect.arrayContaining(['touchdesigner: START TC — Night Signal at 01:06:00:00', 'touchdesigner: THUMBNAIL — Night Signal is taken at 12 s']));
    expect(lines().some((m) => m.startsWith('mcp: touchdesigner_scene'))).toBe(true);
    expect(r.value.warnings).toBeUndefined();
  });

  it('a scene COMP holding another song\'s is taken, with warnings in the result and sceneOverlap on both songs', async () => {
    host.ops.set('/project1/scenes', fakeComp('/project1/scenes'));
    const r = await call('touchdesigner_scene', { songId: 'Night Signal', sceneComp: '/project1/scenes' });
    expect(r.isError).toBe(false);
    expect(r.value.song).toMatchObject({ id: ids[1], sceneComp: '/project1/scenes', sceneOverlap: { contains: ['Paper Moons'], inside: [] } });
    expect(r.value.warnings).toEqual([expect.stringMatching(/^the scene COMP of Night Signal, \/project1\/scenes, contains the scene of Paper Moons \(\/project1\/scenes\/paper_moons\) — .*black out the scene inside it/)]);
    expect(lines()).toContain(`touchdesigner: SCENE — ${r.value.warnings[0]}`);
    const st = await call('touchdesigner_status');
    expect(st.value.songs[0].sceneOverlap).toEqual({ contains: [], inside: ['Night Signal'] });
    // its own COMP again: no warning, no sceneOverlap
    const back = await call('touchdesigner_scene', { songId: 'Night Signal', sceneComp: '/project1/scenes/night_signal' });
    expect(back.value.warnings).toBeUndefined();
    expect(back.value.song.sceneOverlap).toBeUndefined();
  });

  it('bake all without confirmRemove returns the planned removals and changes nothing', async () => {
    host.scenes.set('song_gone', stray());
    const r = await call('touchdesigner_bake', { all: true });
    expect(r.isError).toBe(false);
    expect(r.value.done).toBe(false);
    expect(r.value.plannedRemovals).toEqual([{ id: 'song_gone', name: 'Low Tide' }]);
    expect(r.value.message).toMatch(/^Nothing changed\./);
    expect([...host.scenes.keys()]).toEqual(['song_gone']);
    // (only the set list, which every connect sends)
    expect(host.requests.filter((q) => q.method !== 'GET' && !q.url.endsWith('/setlist'))).toEqual([]);
    expect(lines()).toContain('touchdesigner: BAKE ALL — waits: 1 scene(s) of songs no longer in the set list would be removed');
    // told, the model confirms: TouchDesigner then matches the set list
    const ok = await call('touchdesigner_bake', { all: true, confirmRemove: true });
    expect(ok.isError).toBe(false);
    expect(ok.value.removed).toEqual([{ id: 'song_gone', name: 'Low Tide' }]);
    expect(ok.value.baked.map((x: { song: string; ok: boolean }) => [x.song, x.ok])).toEqual([['Paper Moons', true], ['Night Signal', true]]);
    expect(ok.value.done).toBe(true);
    expect([...host.scenes.keys()].sort()).toEqual([...ids].sort());
  });

  it('confirmRemove on the first call removes nothing the user was not told of', async () => {
    host.scenes.set('song_unseen', { ...stray(), scene: { ...stray().scene, id: 'song_unseen', name: 'Glass Harbor' } });
    const r = await call('touchdesigner_bake', { all: true, confirmRemove: true });
    expect(r.value).toMatchObject({ done: false, plannedRemovals: [{ id: 'song_unseen', name: 'Glass Harbor' }] });
    expect(r.value.message).toMatch(/were not shown before/);
    expect(host.scenes.has('song_unseen')).toBe(true);
    expect((await call('touchdesigner_bake', { all: true, confirmRemove: true })).value.removed).toEqual([{ id: 'song_unseen', name: 'Glass Harbor' }]);
  });

  it('a bake while TouchDesigner plays the show is refused without confirmLive, saying why; INCOMPLETE names the lanes', async () => {
    await call('touchdesigner_status');
    host.clock = { ...host.clock, state: 'LOCKED', held: false, tc: '01:00:03:00' };
    const no = await call('touchdesigner_bake', { songId: ids[0] });
    expect(no.isError).toBe(true);
    expect(no.text).toMatch(/^TouchDesigner is playing the show — show timecode runs \(LOCKED at 01:00:03:00\): .*drop frames on the show output\. Nothing was baked\. Tell the user; call again with confirmLive: true/);
    expect(host.scenes.size).toBe(0);
    expect((await call('touchdesigner_bake', { all: true })).text).toMatch(/^TouchDesigner is playing the show/);
    const st = await call('touchdesigner_status');
    expect(st.value.touchdesigner.showRunning).toBe(true);
    const yes = await call('touchdesigner_bake', { songId: ids[0], confirmLive: true });
    expect(yes.value).toMatchObject({ ok: true });
    // a lane bound to a parameter TouchDesigner does not have
    songDataFor(ids[1]).kfTracks.push({ id: 'k9', name: 'geo1 › ty', addr: '', color: '#fff', smooth: false, keys: [[0, 0, 'linear'], [8, 1, 'linear']] });
    const inc = await call('touchdesigner_bake', { songId: ids[1], confirmLive: true });
    expect(inc.isError).toBe(true);
    expect(inc.text).toMatch(/left out, so TouchDesigner plays Night Signal without it \(INCOMPLETE\): geo1 › ty: \/project1\/scene\/geo1 has no parameter ty$/);
    const row = (await call('touchdesigner_status')).value.songs.find((x: { id: string }) => x.id === ids[1]);
    expect(row).toMatchObject({ state: 'INCOMPLETE', leftOut: [{ lane: 'geo1 › ty' }] });
  });

  it('bake rejects songId and all together', async () => {
    const both = await call('touchdesigner_bake', { songId: ids[0], all: true });
    expect([both.isError, both.text]).toEqual([true, 'give songId or all, not both']);
    const neither = await call('touchdesigner_bake');
    expect([neither.isError, neither.text]).toEqual([true, 'give songId (one song) or all: true (BAKE ALL)']);
    const stray1 = await call('touchdesigner_bake', { songId: ids[0], confirmRemove: true });
    expect([stray1.isError, stray1.text]).toEqual([true, 'confirmRemove goes with all: true']);
    expect(host.requests).toEqual([]);
  });

  it('unknown arguments are refused', async () => {
    expect(await call('touchdesigner_status', { extra: 1 })).toMatchObject({ isError: true, text: 'unknown argument: extra' });
    expect(await call('touchdesigner_bake', { songId: ids[0], when: 'now' })).toMatchObject({ isError: true, text: 'unknown argument: when' });
    expect(await call('touchdesigner_preview', { songId: null, play: true })).toMatchObject({ isError: true, text: 'unknown argument: play' });
    expect(host.requests).toEqual([]);
  });
});

describe('touchdesigner_ tools against the pretend component', () => {
  it('inspect → bind → bake: connects, LINKs, bakes BAKED, every step in the LOG', async () => {
    const ins = await call('touchdesigner_inspect', { op: '/project1/scene/geo1' });
    expect(ins.isError).toBe(false);
    expect(useTouchDesigner.getState().connected).toBe(true);
    expect(ins.value.pars.map((p: { name: string; kind: string | null }) => [p.name, p.kind])).toEqual([['tx', 'float'], ['mode', 'menu'], ['label', null]]);
    expect(ins.value.pars[0]).toMatchObject({ range: [-5, 5], drivable: true });
    expect(host.requests.filter((q) => q.url.includes('/inspect')).map((q) => new URL(q.url).searchParams.get('all'))).toContain(null);
    expect((await call('touchdesigner_inspect', { op: 'project1/scene' })).text).toMatch(/is not an absolute path/);
    expect((await call('touchdesigner_inspect', { op: '/project1/nope' })).text).toBe('TouchDesigner has no operator at /project1/nope — touchdesigner_inspect lists a COMP\'s children');

    const link = await call('touchdesigner_bind', { songId: ids[0], laneId: 'Speed', op: 'geo1', par: 'Mode' });
    expect(link.isError).toBe(false);
    expect(link.value.linked).toBe('Speed → /project1/scene/geo1 › mode');
    expect(link.value.binding).toMatchObject({ kind: 'menu', lo: 0, hi: 2, menu: ['calm', 'build', 'drop'] });
    expect(link.value.song.unmatched).toEqual([]);
    const range = await call('touchdesigner_bind', { songId: ids[0], laneId: 'k1', lo: -1, hi: 1 });
    expect(range.value.range).toEqual([-1, 1]);
    expect(tdRecord(ids[0])!.bindings.find((b) => b.laneId === 'k1')).toMatchObject({ lo: -1, hi: 1 });
    expect((await call('touchdesigner_bind', { songId: ids[0], laneId: 'Nope', op: 'geo1', par: 'tx' })).text).toBe('no lane "Nope" in Paper Moons');

    const bake = await call('touchdesigner_bake', { songId: 'Paper Moons' });
    expect(bake.isError).toBe(false);
    expect(bake.value).toMatchObject({ ok: true, channels: 2, song: { state: 'BAKED' } });
    expect(host.scenes.get(ids[0])!.channels.map((c) => c.par)).toEqual(['tx', 'mode']);
    const st = await call('touchdesigner_status');
    expect(st.value.songs[0]).toMatchObject({ state: 'BAKED', inTouchDesigner: { channels: 2, rate: 60 } });
    expect(st.value.touchdesigner).toMatchObject({ rate: 60, setListFps: '30', clock: { state: 'LOST' }, showRunning: false, preview: null });
    expect(lines()).toEqual(expect.arrayContaining([
      expect.stringMatching(/^touchdesigner: CONNECT — Strukture Timeline 1\.0/),
      'touchdesigner: LINK — Speed → /project1/scene/geo1 › mode (menu)',
      expect.stringMatching(/^touchdesigner: baked Paper Moons — 2 channels/),
      expect.stringMatching(/^mcp: touchdesigner_bake/),
    ]));
  });

  it('create_lanes makes named lanes and says what it skipped', async () => {
    songDataFor(ids[0]).kfTracks.length = 0;
    const r = await call('touchdesigner_create_lanes', { songId: ids[0], op: 'geo1', pars: ['tx', 'label', 'nope'] });
    expect(r.isError).toBe(false);
    expect(r.value.created).toEqual(['geo1 › tx']);
    expect(r.value.lanes).toEqual([{ laneId: expect.any(String), name: 'geo1 › tx', op: '/project1/scene/geo1', par: 'tx' }]);
    expect(r.value.skipped).toEqual([{ par: 'label', reason: 'a text parameter takes words, not a number' }, { par: 'nope', reason: '/project1/scene/geo1 has no parameter nope' }]);
    expect(r.value.song.lanes.map((l: { lane: string; from: string }) => [l.lane, l.from])).toEqual([['geo1 › tx', 'LINK']]);
  });

  it('shorten_lanes: the long names become short, each lane LINKED as it bound; visible (FOLLOW, LOG); again, nothing to do', async () => {
    resetFollowReads();
    usePrefs.setState({ mcpFollow: true });
    expect(isReadCall('touchdesigner_shorten_lanes', { songId: ids[0] })).toBe(false);
    const r = await call('touchdesigner_shorten_lanes', { songId: 'Paper Moons' });
    expect(r.isError).toBe(false);
    expect(r.value.renamed).toEqual([{ laneId: 'k1', from: 'geo1 › tx [-2..2]', to: 'geo1 › tx' }]);
    expect(r.value.song.lanes.map((l: { lane: string; from: string; lo: number; hi: number }) => [l.lane, l.from, l.lo, l.hi])).toEqual([['geo1 › tx', 'LINK', -2, 2]]);
    for (let i = 0; i < 50 && !isOpen('touchdesigner'); i++) await settle();
    expect(isOpen('touchdesigner')).toBe(true);
    expect(lines()).toEqual(expect.arrayContaining(['touchdesigner: SHORTEN LANE NAMES — Paper Moons: geo1 › tx [-2..2] → geo1 › tx', expect.stringMatching(/^mcp: touchdesigner_shorten_lanes/)]));
    const again = await call('touchdesigner_shorten_lanes', { songId: ids[0] });
    expect(again.value).toMatchObject({ renamed: [], linked: [], skipped: [], hint: 'no lane of this song needed a shorter name' });
  });

  it('unnamed lanes go by their display name: listed, bound, baked and logged as "Track N", two never alike', async () => {
    const tr = (id: string, name: string): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: false, keys: [[0, 0, 'linear'], [16, 1, 'linear']] });
    const kf = songDataFor(ids[0]).kfTracks;
    kf.splice(0, kf.length, tr('u1', ''), tr('n1', 'Speed'), tr('u2', ''));
    const st = await call('touchdesigner_status');
    expect(st.value.songs[0].unmatched).toEqual(['Track 1', 'Speed', 'Track 3']);
    // by the display name, as KEYFRAMES and get_keyframes show it
    const a = await call('touchdesigner_bind', { songId: ids[0], laneId: 'Track 1', op: 'geo1', par: 'tx' });
    expect(a.isError).toBe(false);
    expect(a.value.linked).toBe('Track 1 → /project1/scene/geo1 › tx');
    const b = await call('touchdesigner_bind', { songId: ids[0], laneId: 'track 3', op: '/project1/scene', par: 'opacity' });
    expect(b.value.linked).toBe('Track 3 → /project1/scene › opacity');
    expect(tdRecord(ids[0])!.bindings.map((x) => x.laneId)).toEqual(['u1', 'u2']);
    expect(b.value.song.lanes.map((l: { laneId: string; lane: string }) => [l.laneId, l.lane])).toEqual([['u1', 'Track 1'], ['u2', 'Track 3']]);
    expect(b.value.song.unmatched).toEqual(['Speed']);
    const range = await call('touchdesigner_bind', { songId: ids[0], laneId: 'u1', lo: -1, hi: 1 });
    expect(range.value.lane).toBe('Track 1');
    const bake = await call('touchdesigner_bake', { songId: ids[0] });
    expect(bake.isError).toBe(false);
    expect(host.scenes.get(ids[0])!.channels.map((c) => c.lane)).toEqual(['Track 1', 'Track 3']);
    // a named lane that reads like an unnamed one's display name: the call asks for the id
    kf.push(tr('n2', 'Track 3'));
    expect((await call('touchdesigner_bind', { songId: ids[0], laneId: 'Track 3', unlink: true })).text).toBe('no lane "Track 3" in Paper Moons (several match — pass its id)');
    const un = await call('touchdesigner_bind', { songId: ids[0], laneId: 'u2', unlink: true });
    expect(un.value.unlinked).toBe('Track 3');
    expect(lines()).toEqual(expect.arrayContaining([
      'touchdesigner: LINK — Track 1 → /project1/scene/geo1 › tx [-5..5]', 'touchdesigner: LINK — Track 3 → /project1/scene › opacity [0..1]',
      'touchdesigner: RANGE — Track 1 → /project1/scene/geo1 › tx [-1..1]', 'touchdesigner: UNLINK — Track 3',
    ]));
  });

  it('scene: a path TouchDesigner does not have is refused, NEW SCENE COMP makes one', async () => {
    await call('touchdesigner_inspect', { op: '/project1/scene' });
    const bad = await call('touchdesigner_scene', { songId: ids[1], sceneComp: '/project1/scenes/nope' });
    expect(bad.text).toBe('TouchDesigner has no operator at /project1/scenes/nope — touchdesigner_inspect lists a COMP\'s children');
    expect(tdRecord(ids[1])!.sceneComp).toBe('/project1/scenes/night_signal');
    const made = await call('touchdesigner_scene', { songId: ids[1], newSceneComp: true });
    expect(made.isError).toBe(false);
    expect(made.value.song.sceneComp).toBe('/project1/scenes/Night_Signal');
    // no template given: none sent (the component's default); one given goes as it is
    const sent = () => JSON.parse(host.requests.filter((q) => q.url.endsWith('/scenecomp')).pop()!.body!) as { template?: unknown };
    expect(sent().template).toBeUndefined();
    for (const template of ['3d', '2d', 'custom', true, false] as const) {
      expect((await call('touchdesigner_scene', { songId: ids[1], newSceneComp: true, template })).isError).toBe(false);
      expect(sent().template).toBe(template);
    }
    expect((await call('touchdesigner_scene', { songId: ids[1], newSceneComp: true, template: '4d' })).text).toBe('template: "2d", "3d", "custom", true (the Default Template) or false (an empty COMP)');
    expect((await call('touchdesigner_scene', { songId: ids[1], sceneComp: '/project1/scene', template: '2d' })).text).toBe('template goes with newSceneComp: true');
    expect((await call('touchdesigner_scene', { songId: ids[1] })).text).toBe('nothing to change — give sceneComp, newSceneComp, target, startTc or thumbAt');
    expect((await call('touchdesigner_scene', { songId: ids[1], startTc: '1:2:3' })).text).toBe('START TC must be HH:MM:SS:FF at 30');
  });

  it('scene: NEW SCENE COMP waits for confirmLive while the show runs; another scene COMP moves the lanes and says which (repointed, warnings); the song row names lanes outside the scene COMP and lanes named for another one', async () => {
    const d = songDataFor(ids[1]);
    d.kfTracks.push({ id: 'k4', name: 'night_signal › opacity', addr: '', color: '#fff', smooth: false, keys: [[0, 0, 'linear'], [8, 1, 'linear']] });
    d.kfTracks.push({ id: 'k5', name: 'Glow', addr: '', color: '#fff', smooth: false, keys: [[0, 0, 'linear'], [8, 1, 'linear']] });
    d.kfTracks.push({ id: 'k6', name: 'paper_moons › geo1 › tx', addr: '', color: '#fff', smooth: false, keys: [[0, 0, 'linear'], [8, 1, 'linear']] });
    d.touchdesigner!.bindings = [{ id: 'b5', laneId: 'k5', op: '/project1/scenes/night_signal/glow1', par: 'amount', kind: 'float', lo: 0, hi: 1 }];
    host.ops.set('/project1/scenes/night_signal', fakeComp('/project1/scenes/night_signal', [fakeFloat('opacity')]));
    host.clock = { ...host.clock, state: 'FREEWHEEL', tc: '01:05:02:00' };
    await call('touchdesigner_inspect', { op: '/project1/scene' });
    const live = await call('touchdesigner_scene', { songId: ids[1], newSceneComp: true });
    expect(live.isError).toBe(true);
    expect(live.text).toMatch(/^TouchDesigner is playing the show — show timecode runs \(FREEWHEEL at 01:05:02:00\): making a scene COMP .* Nothing was made\. Tell the user; call again with confirmLive: true/);
    expect(host.requests.some((q) => q.url.endsWith('/scenecomp'))).toBe(false);
    expect((await call('touchdesigner_scene', { songId: ids[1], sceneComp: '/project1/scenes/night_signal', confirmLive: true })).text).toBe('confirmLive goes with newSceneComp: true');
    // the made COMP has opacity, no glow1: the short-named lane moves, the LINKed one stays
    const real = host.http;
    setTdHttp(async (req) => {
      const r = await real(req);
      if (req.url.endsWith('/scenecomp') && r.ok) { const p = (JSON.parse(r.body) as { path: string }).path; host.ops.set(p, fakeComp(p, [fakeFloat('opacity')])); }
      return r;
    });
    const made = await call('touchdesigner_scene', { songId: ids[1], newSceneComp: true, confirmLive: true });
    setTdHttp(real);
    expect(made.isError).toBe(false);
    expect(made.value.repointed).toMatchObject({
      from: '/project1/scenes/night_signal', to: '/project1/scenes/Night_Signal',
      moved: [{ lane: 'Night_Signal › opacity', par: 'opacity', checked: true }],
      left: [{ lane: 'Glow', op: '/project1/scenes/night_signal/glow1', par: 'amount', reason: 'TouchDesigner has no operator /project1/scenes/Night_Signal/glow1' }],
      renamed: [{ from: 'night_signal › opacity', to: 'Night_Signal › opacity' }],
    });
    expect(made.value.warnings).toContain('Glow still drives /project1/scenes/night_signal/glow1 › amount — TouchDesigner has no operator /project1/scenes/Night_Signal/glow1');
    // the song row: geo1 › tx (under the TARGET) and Glow are outside its scene COMP; paper_moons › geo1 › tx is Paper Moons'
    expect(made.value.song.bindingsOutsideScene).toEqual({ lanes: [{ lane: 'geo1 › tx [-2..2]', op: '/project1/scene/geo1' }, { lane: 'Glow', op: '/project1/scenes/night_signal/glow1' }] });
    expect(made.value.song.namedForAnotherScene).toEqual(['paper_moons › geo1 › tx']);
    // a call that changes no scene COMP says nothing of lanes moved
    expect((await call('touchdesigner_scene', { songId: ids[1], startTc: '01:05:10:00' })).value.repointed).toBeUndefined();
  });

  it('add_scenes: a COMP for every song without one, visible (FOLLOW, LOG); waits for confirmLive while the show runs; status names a scene from TouchDesigner', async () => {
    resetFollowReads();
    usePrefs.setState({ mcpFollow: true });
    expect(isReadCall('touchdesigner_add_scenes', {})).toBe(false);
    delete songDataFor(ids[1]).touchdesigner!.sceneComp;
    host.clock = { ...host.clock, state: 'FREEWHEEL', tc: '01:05:02:00' };
    const live = await call('touchdesigner_add_scenes', {});
    expect(live.isError).toBe(true);
    expect(live.text).toMatch(/^TouchDesigner is playing the show — show timecode runs \(FREEWHEEL at 01:05:02:00\): making scene COMPs .* Nothing was made\. Tell the user; call again with confirmLive: true/);
    expect(host.requests.some((q) => q.url.endsWith('/scenecomp'))).toBe(false);
    host.clock = { ...host.clock, state: 'LOST', tc: null };
    const r = await call('touchdesigner_add_scenes', { template: false });
    expect(r.isError).toBe(false);
    expect(r.value).toMatchObject({
      done: true, made: [{ songId: ids[1], name: 'Night Signal', path: '/project1/scenes/Night_Signal' }],
      skipped: [{ songId: ids[0], name: 'Paper Moons', reason: 'it has a scene COMP: /project1/scenes/paper_moons' }], failed: [],
    });
    expect(JSON.parse(host.requests.filter((q) => q.url.endsWith('/scenecomp')).pop()!.body!)).toMatchObject({ name: 'Night Signal', template: false });
    for (let i = 0; i < 50 && !isOpen('touchdesigner'); i++) await settle();
    expect(isOpen('touchdesigner')).toBe(true);
    expect(lines()).toEqual(expect.arrayContaining([
      'touchdesigner: SCENE — Night Signal shows /project1/scenes/Night_Signal', 'touchdesigner: ADD SCENES — 1 made · 1 skipped · 0 failed', expect.stringMatching(/^mcp: touchdesigner_add_scenes/),
    ]));
    expect((await call('touchdesigner_add_scenes', { template: 'yes' })).text).toBe('template: "2d", "3d", "custom", true (the Default Template) or false (an empty COMP)');
    delete songDataFor(ids[1]).touchdesigner!.sceneComp;
    expect((await call('touchdesigner_add_scenes', { template: '3d' })).value.made).toHaveLength(1);
    expect(JSON.parse(host.requests.filter((q) => q.url.endsWith('/scenecomp')).pop()!.body!)).toMatchObject({ name: 'Night Signal', template: '3d' });
    // a scene COMP given in TouchDesigner, newer than StruKture's: taken, and status says where it came from
    const at = new Date(Date.now() + 1000).toISOString();
    host.setlist = [{ id: ids[0], name: 'Paper Moons', order: 0, startTc: '01:00:00:00', sceneComp: '/project1/scenes/paper_alt', assignedBy: 'td', assignedAt: at }];
    await vi.waitFor(() => expect(tdRecord(ids[0])!.sceneComp).toBe('/project1/scenes/paper_alt'), { timeout: 3000 });
    const st = await call('touchdesigner_status');
    expect(st.value.songs[0]).toMatchObject({ sceneComp: '/project1/scenes/paper_alt', sceneFrom: 'TouchDesigner', sceneAssignedAt: at });
    expect(st.value.songs[1].sceneFrom).toBeUndefined();
    expect(st.value.setList).toMatchObject({ sentAt: expect.any(String), componentTooOld: false });
    expect(st.value.lastAddScenes.made).toHaveLength(1);
  });

  it('thumbnails and previews while show timecode runs come back as TouchDesigner’s refusal, BUSY too', async () => {
    await call('touchdesigner_bake', { songId: ids[0] });
    host.clock = { ...host.clock, state: 'FREEWHEEL' };
    const thumb = await call('touchdesigner_thumbnail', { songId: ids[0] });
    expect(thumb.isError).toBe(true);
    expect(thumb.text).toMatch(/^TouchDesigner refused: show timecode is running: a thumbnail waits until StruKture stops — thumbnails and previews wait until show timecode stops/);
    const prev = await call('touchdesigner_preview', { songId: ids[0], at: 3 });
    expect(prev.text).toMatch(/^TouchDesigner refused: show timecode is running: a preview waits until StruKture stops/);
    expect(useTouchDesigner.getState().busy).toBeNull();
    // StruKture stopped under HOLD: allowed
    host.clock = { ...host.clock, state: 'LOCKED', held: true };
    const ok = await call('touchdesigner_thumbnail', { songId: ids[0], at: 7 });
    expect(ok.value).toEqual({ songId: ids[0], song: 'Paper Moons', at: 7, thumb: true });
    expect(tdRecord(ids[0])!.thumbAt).toBe(7);
    const on = await call('touchdesigner_preview', { songId: 'Paper Moons', at: 3 });
    expect(on.value.previewing).toEqual({ id: ids[0], song: 'Paper Moons', at: 3 });
    expect(host.preview).toMatchObject({ id: ids[0], at: 3 });
    host.failNext('preview', 'BUSY', 0, 'a thumbnail is being made; try again in a moment');
    expect((await call('touchdesigner_preview', { songId: null })).text).toBe('TouchDesigner is busy: a thumbnail is being made; try again in a moment');
    const off = await call('touchdesigner_preview', { songId: null });
    expect(off.value.previewing).toBeNull();
    expect(off.value.message).toBeUndefined();
    expect(host.preview).toBeNull();
    // none running: nothing is sent, nothing changes
    const none = await call('touchdesigner_preview', {});
    expect(none.value).toMatchObject({ previewing: null, message: 'no preview is running — nothing changed' });
    // the refusals were the actions', never the connection's
    const st = await call('touchdesigner_status');
    expect(st.value.connection.error).toBeNull();
    expect(st.value.lastActionError).toBeNull();
    expect((await call('touchdesigner_preview', { at: 2 })).text).toBe('at goes with songId — songId null ends the preview');
  });

  it('a sidecar warning reaches the model; send times and remove scene', async () => {
    const sidecar = 'the project folder is read-only, so the bake will not survive a restart';
    setTdHttp(async (req) => {
      const res = await host.http(req);
      if (res.status === 200 && (req.method === 'DELETE' || (req.method === 'POST' && /\/(scene)$/.test(new URL(req.url).pathname)))) return { ...res, body: JSON.stringify({ ...JSON.parse(res.body), sidecar }) };
      if (res.status === 200 && req.method === 'POST' && new URL(req.url).pathname.endsWith('/times')) { const j = JSON.parse(res.body); return { ...res, body: JSON.stringify({ ...j, sidecar: { [j.updated[0]]: sidecar } }) }; }
      return res;
    });
    const bake = await call('touchdesigner_bake', { songId: ids[0] });
    expect(bake.value).toMatchObject({ ok: true, sidecar, warning: `it plays, but ${sidecar}` });
    expect(lines()).toContain(`touchdesigner: BAKE Paper Moons — it plays, but ${sidecar}`);
    const times = await call('touchdesigner_send_times');
    expect(times.value).toEqual({ updated: [{ id: ids[0], song: 'Paper Moons' }], unknown: [], sidecar: [{ id: ids[0], song: 'Paper Moons', warning: `the new Start TC plays, but ${sidecar}` }] });
    expect((await call('touchdesigner_remove_scene', { id: 'Low Tide' })).text).toMatch(/^TouchDesigner holds no scene "Low Tide"/);
    const gone = await call('touchdesigner_remove_scene', { id: 'Paper Moons' });
    expect(gone.value).toEqual({ removed: { id: ids[0], name: 'Paper Moons' }, sidecar, warning: `removed, but ${sidecar}` });
    expect(host.scenes.has(ids[0])).toBe(false);
  });

  it('measure_latency: measures what TouchDesigner trails the sound by, set: true sets it; visible in the panel and the LOG', async () => {
    resetFollowReads();
    usePrefs.setState({ mcpFollow: true });
    expect(isReadCall('touchdesigner_measure_latency', {})).toBe(false);
    Object.assign(tp, { playing: false, pos0: 3, t0: performance.now(), songId: ids[1] });
    host.clock = { source: 'artnet', state: 'LOCKED', held: false, tc: '01:05:03:00', fps: '30', seconds: 0, dropouts: 0, glitches: 2, latencyMs: 5 };
    host.secondsNow = () => 3900 + heardAt(performance.now()) - 0.016;
    const stopped = await call('touchdesigner_measure_latency', { seconds: 0.7 });
    expect(stopped.isError).toBe(true);
    expect(stopped.text).toMatch(/StruKture is not playing/);
    tp.playing = true;
    const r = await call('touchdesigner_measure_latency', { seconds: 0.7 });
    expect(r.isError).toBe(false);
    expect(r.value).toMatchObject({ latencyMs: 5, proposedMs: 21, clamped: false, set: false, source: 'ART-NET', song: 'Night Signal' });
    expect(r.value.medianMs).toBeGreaterThan(13);
    expect(r.value.medianMs).toBeLessThan(19);
    expect(host.clock.latencyMs).toBe(5);
    for (let i = 0; i < 50 && !isOpen('touchdesigner'); i++) await settle();
    expect(isOpen('touchdesigner')).toBe(true);
    expect(useTouchDesigner.getState().latency).toMatchObject({ proposedMs: 21 });
    const set = await call('touchdesigner_measure_latency', { seconds: 0.7, set: true });
    expect(set.value).toMatchObject({ latencyMs: 21, proposedMs: 21, set: true });
    expect(host.clock.latencyMs).toBe(21);
    // the refusal, two measures and the SET, each a line of its own
    expect(lines().filter((m) => /^touchdesigner: (MEASURE LATENCY|LATENCY) — /.test(m)).map((m) => m.split(' — ')[0])).toEqual(['touchdesigner: MEASURE LATENCY', 'touchdesigner: MEASURE LATENCY', 'touchdesigner: MEASURE LATENCY', 'touchdesigner: LATENCY']);
    expect(lines().filter((m) => m.startsWith('mcp: touchdesigner_measure_latency'))).toHaveLength(3);
    expect((await call('touchdesigner_measure_latency', { seconds: 20 })).text).toMatch(/seconds: how long to read, 0\.5 to 10/);
    // status names the clock source, the Latency, the glitches and the Show Rate against the set list's
    host.showRate = '60';
    host.cookRate = 60;
    host.rate = 60;
    await (await import('./tdStore')).connectTd();
    const st = (await call('touchdesigner_status')).value.touchdesigner;
    expect(st.clock).toMatchObject({ source: 'artnet', sourceLabel: 'ART-NET', latencyMs: 21, glitches: 2 });
    expect(st).toMatchObject({ rate: 60, showRate: '60', cookRate: 60, showRateHint: 'TouchDesigner plays at 60 fps, the show is 30 — set SHOW RATE 30 in TouchDesigner, press MATCH, then BAKE ALL' });
    host.rate = 30;
    await (await import('./tdStore')).connectTd();
    expect((await call('touchdesigner_status')).value.touchdesigner.showRateHint).toBeNull();
  });

  it('status: gpu, sceneOverlaps, output and jumps from a component that reports them; null from an older one', async () => {
    const old = (await call('touchdesigner_status', {})).value;
    await (await import('./tdStore')).connectTd();
    const before = (await call('touchdesigner_status')).value.touchdesigner;
    expect(old.touchdesigner === null || old.touchdesigner.gpu === null).toBe(true);
    expect(before).toMatchObject({ gpu: null, sceneOverlaps: null, output: null });
    expect(before.clock.jumps).toBeNull();
    host.clock = { ...host.clock, jumps: 3 };
    host.output = { w: 1920, h: 1080, aspect: 1.7778, fit: 'fill' };
    host.gpu = {
      controlCook: true, unload: true, method: 'progressive', budgetMs: 2, prerollSec: 4, delayFrames: 2,
      scenes: [{ comp: '/project1/scenes/paper_moons', state: 'live', mem_mb: 25 }, { comp: '/project1/scenes/night_signal', state: 'unloaded', mem_mb: null }],
      card: { name: 'Test Card', source: 'nvml', loadPct: 95, vramUsedGb: 6.2, vramTotalGb: 23.9, tempC: 62, powerW: 180 },
    };
    host.sceneOverlaps = [{ song: ids[0], comp: '/project1/scenes/paper_moons', contains: [ids[1]] }];
    await (await import('./tdStore')).connectTd();
    const st = (await call('touchdesigner_status')).value;
    expect(st.touchdesigner.clock.jumps).toBe(3);
    expect(st.touchdesigner.output).toEqual({ w: 1920, h: 1080, label: '1920×1080 · 16:9', fit: 'fill' });
    expect(st.touchdesigner.gpu).toEqual({
      controlCook: true, unload: true, method: 'progressive', budgetMs: 2, prerollSec: 4, delayFrames: 2,
      card: { name: 'Test Card', source: 'nvml', label: 'GPU 95% · 6.2/23.9 GB · 62°C', loadPct: 95, vramUsedGb: 6.2, vramTotalGb: 23.9, tempC: 62, powerW: 180, hot: true, why: ['load 95 %'] },
      scenes: [{ comp: '/project1/scenes/paper_moons', state: 'live', memMb: 25, songs: ['Paper Moons'] }, { comp: '/project1/scenes/night_signal', state: 'unloaded', memMb: null, songs: ['Night Signal'] }],
    });
    expect(st.touchdesigner.sceneOverlaps).toEqual([{ song: 'Paper Moons', songId: ids[0], comp: '/project1/scenes/paper_moons', contains: [{ songId: ids[1], song: 'Night Signal' }] }]);
    // each song row: its scene's GPU state, and the overlap TouchDesigner reports
    expect(st.songs[0]).toMatchObject({ gpu: { state: 'live', memMb: 25, label: 'LIVE 25 MB' }, sceneOverlap: { contains: ['Night Signal'], inside: [] } });
    expect(st.songs[1].gpu).toEqual({ state: 'unloaded', memMb: null, label: 'UNLOADED' });
  });

  it('bake and new scene COMP: what TouchDesigner noticed comes back as warnings, and the template it says it used', async () => {
    host.replyWarnings = ['out1 is missing: thumbnails use the Output TOP'];
    host.echoTemplate = true;
    const b = await call('touchdesigner_bake', { songId: ids[0] });
    expect(b.isError).toBe(false);
    expect(b.value.warnings).toEqual(['TouchDesigner: out1 is missing: thumbnails use the Output TOP']);
    const s = await call('touchdesigner_scene', { songId: ids[1], newSceneComp: true, template: '3d' });
    expect(s.value).toMatchObject({ madeFrom: '3d', warnings: ['TouchDesigner: out1 is missing: thumbnails use the Output TOP'] });
    expect(lines()).toEqual(expect.arrayContaining(['touchdesigner: BAKE Paper Moons — TouchDesigner: out1 is missing: thumbnails use the Output TOP', 'touchdesigner: NEW SCENE Night Signal — TouchDesigner: out1 is missing: thumbnails use the Output TOP']));
    delete songDataFor(ids[1]).touchdesigner!.sceneComp;
    const all = await call('touchdesigner_add_scenes', { template: 'custom' });
    expect(all.value.made[0]).toMatchObject({ name: 'Night Signal', template: 'custom', warnings: ['out1 is missing: thumbnails use the Output TOP'] });
    expect(all.value.warnings).toContain('Night Signal — TouchDesigner: out1 is missing: thumbnails use the Output TOP');
  });

  it('a write with TouchDesigner closed says so', async () => {
    host.down();
    const r = await call('touchdesigner_bake', { songId: ids[0] });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^TouchDesigner does not answer — TouchDesigner at 127\.0\.0\.1:47940 did not answer/);
    // the song's own settings need no TouchDesigner
    const s = await call('touchdesigner_scene', { songId: ids[0], target: '/project1/scene' });
    expect(s.isError).toBe(false);
    expect(s.value.notes[0]).toMatch(/^TouchDesigner does not answer .*: the paths were saved without being checked$/);
  });
});
