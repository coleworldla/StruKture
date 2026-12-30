/**
 * BLENDER BRIDGE [0.72.0] — Blender's store against a pretend host (src/test/unrealHost.ts): SWITCH ON serves this
 * computer, what the add-on asks (a lane for a value, TEST LIVE, a BAKE) is done and answered, a bake into a scene with
 * its question in the add-on's own words, the song's record, and Unreal and Blender connected at once without mixing.
 * What the two bridges do the same way is unrealStore.test.ts's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as mockFeed from '@/test/unrealFeedMock';
import { installBlenderHost, installUnrealHost, removeUnrealHost, type FakeUnrealHost } from '@/test/unrealHost';

vi.mock('./unrealFeed', () => ({ startUnrealFeed: vi.fn(() => () => undefined), flushUnrealFeed: vi.fn((o?: { baked?: boolean }) => mockFeed.testFlushUnrealFeed(o)), unrealTransportState: vi.fn() }));
vi.mock('./blenderFeed', () => ({ startBlenderFeed: vi.fn(() => () => undefined), flushBlenderFeed: vi.fn((o?: { baked?: boolean }) => mockFeed.testFlushUnrealFeed(o)), blenderTransportState: vi.fn() }));
vi.mock('./lanesFeedSource', () => ({ currentLanesFeed: vi.fn((id: string | null, o?: { kind?: 'keys' | 'baked' | 'raw' }) => mockFeed.testCurrentLanesFeed(id, o)), moodsBodyFor: vi.fn() }));
const standby = vi.hoisted(() => ({ on: false }));
vi.mock('./backupGate', async (orig) => ({ ...(await orig<typeof import('./backupGate')>()), isStandbyNow: () => standby.on }));

import { clearLog, logEntries } from '@/log/log';
import { setBlenderBridgePrefs, setUnrealBridgePrefs, usePrefs } from '@/persist/prefs';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { useApp } from '@/store/app';
import { defaultSettings, useSettings } from '@/settings/settings';
import { allSongData, E, setActiveSong, songDataFor } from './state';
import { bumpKeyframes } from './keyframes';
import { undo, undoDepth } from './notes';
import { useMoods } from './moods';
import { useTransport } from './clock';
import { loadProject, PROJECT_SCHEMA, serializeProject, type ProjectFile } from './project';
import type { Analysis } from './analysis';
import { blenderLink, refreshBlenderStatus, resetBlenderLinkForTest, useBlenderLink } from './blenderLink';
import { refreshUnrealStatus, resetUnrealLinkForTest, startUnrealBridge } from './unrealLink';
import { bakeUnreal, bootUnrealBridge, resetUnrealStoreForTest, startUnrealLive, useUnreal } from './unrealStore';
import {
  answerBlenderConfirm, bakeBlender, blenderBakedSongs, blenderMissingLanes, blenderSceneName, blenderStatusForMcp, bootBlenderBridge, createBlenderLanes, inspectBlender, resetBlenderStoreForTest, setBlenderBridgeNet,
  setBlenderBridgeOn, startBlenderLive, stopBlenderLive, useBlender,
} from './blenderStore';

function fakeAnalysis(): Analysis {
  const n = 600;
  const flat = new Float32Array(n).fill(0.5);
  const C = { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat };
  return { dur: 20, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [] } as unknown as Analysis;
}
function addSong(name: string): string {
  const i = useApp.getState().addSong({ name, dur: 20, bpm: 120, nEv: 0, source: `C:\\Music\\${name.toLowerCase()}.wav`, fingerprint: { sha256: `${name.length}`.padEnd(64, 'c'), size: 1234, durationSec: 20 } });
  const id = useApp.getState().songs[i].id;
  const d = songDataFor(id);
  d.analysis = fakeAnalysis();
  d.kfTracks = [{ id: 'kt1', name: 'Cube › Location Z [0..3]', addr: '', color: '#fff', smooth: false, keys: [[0, 0.2, 'linear'], [8, 0.9, 'linear']] }];
  d.paramGroups = [];
  return id;
}

let host: FakeUnrealHost;
let songId = '';
const blenderLines = () => logEntries().filter((e) => e.src === 'blender').map((e) => e.msg);
const ROW = { laneId: 'kt1', lane: 'Cube › Location Z [0..3]', target: 'Cube › Transform › Location Z', actor: 'Cube', component: 'Transform', property: 'Location Z', lo: 0, hi: 3, rangeFrom: 'name', integer: false, groupId: null, status: 'ok', value: 0.6, note: '' };

async function paired(rows: Record<string, unknown>[] = [ROW]): Promise<void> {
  host = installBlenderHost({ running: true });
  setBlenderBridgePrefs({ on: true, iface: '127.0.0.1', ifaceName: '' });
  bootBlenderBridge();
  await blenderLink.startBridge();
  host.bindings({ v: 1, type: 'bindings', rev: 1, song: songId, lanesVersion: 'k1', rows });
  await refreshBlenderStatus();
  await vi.waitFor(() => expect(useBlender.getState().bindings?.rows.length).toBe(rows.length));
}
/** Blender asks, the page hears of it at its next poll and answers */
async function asked(what: string, body: Record<string, unknown> = {}): Promise<{ ok: boolean; [k: string]: unknown }> {
  const key = host.ask(what, body);
  await refreshBlenderStatus();
  await vi.waitFor(() => expect(host.answers[key]).toBeDefined());
  return host.answers[key];
}
const REPORT = (o: Record<string, unknown> = {}) => ({
  v: 1, type: 'bakeReport', ok: true, code: '', message: '', assetPath: 'Stage', revision: '1', existing: null, fps: [30, 1], frames: 601, startTimecode: '00:00:00:00', seconds: 0.4, moods: 'none-up',
  audio: { included: false, assetPath: '', sha256: '', why: '' }, worst: { laneId: 'kt1', maxError: 0.0001, atSec: 4 }, skipped: [], notes: [],
  lanes: [{ laneId: 'kt1', lane: ROW.lane, target: ROW.target, lo: 0, hi: 3, struktureKeys: 2, unrealKeys: 2, maxError: 0.0001, atSec: 4, selfCheck: 'ok' }],
  selfCheck: { frames: 601, maxError: 0.0001, atSec: 4, passed: true, reference: 'keysMoodBaked' }, ...o,
});
const bakeAsked = () => host.sent.filter((s) => s.type === 'bakeRequest');

beforeEach(() => {
  resetBlenderLinkForTest(); resetUnrealLinkForTest();
  for (const k of ['strukture-unreal-v1', 'strukture-blender-v1']) { try { localStorage.removeItem(k); } catch { /* none */ } }
  resetBlenderStoreForTest(); resetUnrealStoreForTest();
  removeUnrealHost();
  standby.on = false;
  setFileStore(new MemoryFileStore());
  usePrefs.setState({
    unrealBridge: { on: false, iface: '', ifaceName: '', port: 47930, beacon: true, allowRouted: false },
    blenderBridge: { on: false, iface: '', ifaceName: '', port: 47980, beacon: true, allowRouted: false }, home: '/Users/test/Documents/StruKture',
  });
  useSettings.setState({ set: defaultSettings() });
  useTransport.setState({ playing: false });
  useMoods.setState({ moods: [] });
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0 });
  songId = addSong('Glow');
  setActiveSong(songId);
  clearLog();
});
afterEach(() => { resetBlenderLinkForTest(); resetUnrealLinkForTest(); removeUnrealHost(); });

describe('SWITCH ON', () => {
  it('serves the Blender on this computer, whatever adapters there are: no network is ever picked for it', async () => {
    host = installBlenderHost();
    host.interfaces = [{ name: 'Ethernet 2', address: '192.168.1.5', prefix: 24, broadcast: '192.168.1.255', kind: 'ethernet', gateway: '', linkLocal: false, suggested: true }];
    await setBlenderBridgeOn(true);
    expect(usePrefs.getState().blenderBridge).toMatchObject({ on: true, iface: '127.0.0.1', port: 47980 });
    expect(host.calls.find((c) => c[0] === 'blenderBridgeStart')![1][0]).toMatchObject({ interface: '127.0.0.1', port: 47980, live: false });
    expect(blenderLines().join('\n')).toContain('THIS COMPUTER ONLY');
    // Unreal's switch and network stay as they were
    expect(usePrefs.getState().unrealBridge).toMatchObject({ on: false, iface: '' });
  });

  it('a port of the UNREAL BRIDGE is refused, and the other way round', async () => {
    host = installBlenderHost();
    await setBlenderBridgeNet({ port: 47930 });
    expect(usePrefs.getState().blenderBridge.port).toBe(47980);
    expect(blenderLines().join('\n')).toMatch(/port 47930 not taken: the UNREAL BRIDGE uses/);
  });
});

describe('what Blender asks', () => {
  it('New StruKture lane: a lane of that name with one key where the value is, one undo step, its id and name back', async () => {
    await paired();
    const depth = undoDepth();
    const r = await asked('createLanes', { lanes: [{ name: '  Lamp ›  Light › Power [0..1000] ', value: 0.25 }] });
    expect(r.ok).toBe(true);
    const lane = E.kfTracks.find((t) => t.name === 'Lamp › Light › Power [0..1000]')!;
    expect(r.lanes).toEqual([{ id: lane.id, name: lane.name }]);
    expect(lane.keys).toHaveLength(1);
    expect(lane.keys[0].slice(0, 2)).toEqual([0, 0.25]);
    expect(undoDepth()).toBe(depth + 1);
    undo();
    expect(E.kfTracks.map((t) => t.id)).toEqual(['kt1']);
  });

  it('a lane that has the name already is linked, not made twice — also twice in one ask', async () => {
    await paired();
    const r = await asked('createLanes', { lanes: [{ name: 'cube › location z [0..3]', value: 0.5 }, { name: 'Cam › Camera › Focal Length [20..80]', value: 2 }, { name: 'Cam › Camera › Focal Length [20..80]', value: 0.1 }] });
    const made = E.kfTracks.filter((t) => t.name.startsWith('Cam'));
    expect(made).toHaveLength(1);
    expect(made[0].keys[0][1]).toBe(1);                     // a value past the range is the range's end
    expect(r.lanes).toEqual([{ id: 'kt1', name: 'Cube › Location Z [0..3]' }, { id: made[0].id, name: made[0].name }, { id: made[0].id, name: made[0].name }]);
  });

  it('refuses in words Blender shows: no song open, nothing named, too many, a button it does not know', async () => {
    await paired();
    expect(await asked('createLanes', { lanes: [{ name: '   ' }, 7, null] })).toEqual({ ok: false, error: 'Blender named no lane' });
    expect((await asked('createLanes', { lanes: Array.from({ length: 65 }, (_, i) => ({ name: `L${i}`, value: 0 })) })).error).toMatch(/more than StruKture makes/);
    expect((await asked('createLanes', { lanes: 'x' })).ok).toBe(false);
    expect((await asked('explode')).error).toMatch(/update StruKture/);
    setActiveSong(null);
    expect((await asked('createLanes', { lanes: [{ name: 'A › B', value: 0 }] })).error).toMatch(/open a song/);
    expect(blenderLines().some((l) => /Blender asked for a new lane: open a song/.test(l))).toBe(true);
  });

  it('TEST LIVE on and off', async () => {
    await paired();
    expect(await asked('live', { on: true })).toEqual({ ok: true });
    expect([useBlender.getState().live, host.status.live]).toEqual([true, true]);
    expect(await asked('live', { on: false })).toEqual({ ok: true });
    expect([useBlender.getState().live, host.status.live]).toEqual([false, false]);
    await asked('live', { on: true });
    expect((await asked('live', {})).error).toMatch(/did not say/);               // never read as "off"
    expect(host.status.live).toBe(true);
    await asked('dance');
    expect(blenderLines().at(-1)).toContain('asked for "dance": this StruKture does not know that button');
  });

  it('BAKE starts the panel\'s own bake, and says why when it cannot', async () => {
    await paired();
    expect(await asked('bake', { replace: false })).toEqual({ ok: true });
    expect(bakeAsked()).toHaveLength(1);
    expect(useBlender.getState().bake?.id).toBe(bakeAsked()[0].id);
    expect((await asked('bake', { replace: false })).error).toMatch(/baking already/);
  });

  it('BAKE of a song whose audio cannot go bakes without it, as the panel\'s button does', async () => {
    await paired();
    useApp.setState({ songs: useApp.getState().songs.map((s) => ({ ...s, missing: true })) });
    expect(useBlender.getState().includeAudio).toBe(true);
    expect(await asked('bake', { replace: false })).toEqual({ ok: true });
    expect(bakeAsked()[0].body).toMatchObject({ includeAudio: false, audio: null });
    host.bakeReport(bakeAsked()[0].id, REPORT({ ok: false, code: 'exists', message: 'keys made by hand', revision: '2', lanes: [], worst: null, selfCheck: null }));
    await refreshBlenderStatus();
    await vi.waitFor(() => expect(useBlender.getState().confirm).not.toBeNull());
    expect(await asked('bake', { replace: true })).toEqual({ ok: true });
    await vi.waitFor(() => expect(bakeAsked()).toHaveLength(2));
    expect(bakeAsked()[1].body).toMatchObject({ replace: true, includeAudio: false, audio: null });
    expect(useBlender.getState().includeAudio).toBe(true);                        // the panel's choice stays
  });

  it('REPLACE pressed in Blender answers the question the bake raised', async () => {
    await paired();
    await asked('bake');
    host.bakeReport(bakeAsked()[0].id, REPORT({ ok: false, code: 'exists', message: 'this scene holds the bake of Low Tide', revision: '3', lanes: [], worst: null, selfCheck: null,
      existing: { songId: 'x', songName: 'Low Tide', project: 'Northline Tour', bakedAt: '2026-12-29T10:00:00Z', lanesVersion: 'v9', editedInSequencer: false, revision: '3' } }));
    await refreshBlenderStatus();
    await vi.waitFor(() => expect(useBlender.getState().confirm).not.toBeNull());
    expect(await asked('bake', { replace: true })).toEqual({ ok: true });
    await vi.waitFor(() => expect(bakeAsked()).toHaveLength(2));
    expect(bakeAsked()[1].body).toMatchObject({ replace: true, expect: { assetPath: 'Stage', revision: '3' } });
  });

  it('on a STANDBY computer everything is refused: the LIVE one does it', async () => {
    await paired();
    standby.on = true;
    for (const what of ['createLanes', 'live', 'bake']) expect((await asked(what, { on: true, lanes: [{ name: 'A › B', value: 0 }] })).error).toMatch(/STANDBY/);
    expect([E.kfTracks.length, host.status.live, bakeAsked().length]).toEqual([1, false, 0]);
  });
});

describe('BAKE into the scene', () => {
  it('names the scene Blender has open, and a good report stamps the song\'s Blender record only', async () => {
    await paired();
    expect(blenderSceneName()).toBe('Stage');
    const p = bakeBlender({ includeAudio: false });
    await vi.waitFor(() => expect(bakeAsked()).toHaveLength(1));
    const b = bakeAsked()[0];
    expect(b.body).toMatchObject({ startAt: 'song', includeAudio: false, replace: false, tolerance: 1e-3 });
    expect(String(b.body.assetName)).not.toBe('');
    host.bakeReport(b.id, REPORT({ lanesVersion: b.body.lanesVersion }));
    await refreshBlenderStatus();
    const out = await p;
    expect(out.kind).toBe('report');
    expect(allSongData().get(songId)!.blender?.bake).toMatchObject({ assetPath: 'Stage', frames: 601 });
    expect(allSongData().get(songId)!.unreal?.bake).toBeUndefined();
    expect(blenderBakedSongs([songId])).toMatchObject([{ songId, stale: false }]);
    E.kfTracks[0].keys = [[0, 0.4, 'linear']]; bumpKeyframes();
    expect(blenderBakedSongs([songId])[0].stale).toBe('lanes');
  });

  it('keys made by hand: the add-on\'s own words are the question, and KEEP bakes nothing', async () => {
    await paired();
    const p = bakeBlender({ includeAudio: false });
    await vi.waitFor(() => expect(bakeAsked()).toHaveLength(1));
    const message = '1 linked value already has keyframes made or changed in Blender: Cube › Location Z';
    host.bakeReport(bakeAsked()[0].id, REPORT({ ok: false, code: 'exists', message, revision: '', lanes: [], worst: null, selfCheck: null,
      existing: { songId: '', songName: '', project: '', bakedAt: '', lanesVersion: '', editedInSequencer: true, revision: '' } }));
    await refreshBlenderStatus();
    expect(await p).toMatchObject({ kind: 'confirm' });
    expect(useBlender.getState().confirm).toMatchObject({ message });
    await answerBlenderConfirm(false);
    expect([useBlender.getState().confirm, bakeAsked().length]).toEqual([null, 1]);
  });
});

describe('the scene\'s values', () => {
  const SCENE = {
    ok: true, project: 'paper_moons.blend', level: 'Stage', levelVersion: '4', truncated: false, propertiesListed: 3, propertiesMatching: 3,
    actors: [{ name: 'Lamp', label: 'Lamp', class: 'LIGHT', path: 'objects/Lamp', mobility: '', hidden: false, components: [
      { name: 'Transform', class: '', root: true, properties: [{ name: 'Location Z', path: 'location[2]', type: 'float', value: 2, lo: null, hi: null, suggested: [0, 4], integer: false, keyable: true, units: 'm', ambiguous: true, note: '' }] },
      { name: 'Light', class: '', root: false, properties: [
        { name: 'Power', path: 'energy', type: 'float', value: 500, lo: 0, hi: null, suggested: [0, 1000], integer: false, keyable: true, units: 'W', ambiguous: true, note: '' }] }] }],
  };
  it('READ SCENE, then NEW LANES: named Object › Group › Property [lo..hi], remembered on the song\'s Blender record', async () => {
    await paired();
    const p = inspectBlender();
    await vi.waitFor(() => expect(host.sent.some((s) => s.type === 'inspectRequest')).toBe(true));
    host.inspect(host.sent.find((s) => s.type === 'inspectRequest')!.id, SCENE);
    await refreshBlenderStatus();
    await p;
    const ins = useBlender.getState().inspect!;
    const r = createBlenderLanes([{ actor: ins.actors[0], prop: ins.actors[0].properties[1] }]);
    expect(r.created.map((c) => [c.name, c.value])).toEqual([['Lamp › Light › Power [0..1000]', 0.5]]);
    expect(allSongData().get(songId)!.blender?.lanes).toContain(r.created[0].id);
    expect(allSongData().get(songId)!.unreal).toBeUndefined();
  });

  it('a linked lane whose object is gone is missing, said once', async () => {
    await paired([ROW]);
    host.bindings({ v: 1, type: 'bindings', rev: 2, song: songId, lanesVersion: 'k1', rows: [{ ...ROW, status: 'no-actor', target: '', value: null, note: 'Cube is not in this file' }] });
    await refreshBlenderStatus();
    await vi.waitFor(() => expect(blenderMissingLanes().map((m) => m.id)).toEqual(['kt1']));
    expect(blenderLines().filter((l) => /finds no object for/.test(l))).toHaveLength(1);
  });

  it('a lane named for another program is not missing in Blender', async () => {
    await paired([ROW, { ...ROW, laneId: 'kt2', lane: 'Stage input › Speed', status: 'no-actor', target: '', value: null, note: 'Stage input is not in this file' }]);
    expect(blenderMissingLanes()).toEqual([]);
    host.status.primary!.missing = ['kt2'];
    await startBlenderLive();
    await refreshBlenderStatus();
    expect((blenderStatusForMcp().live as { line: string }).line).toMatch(/lanes? applied · \d+ fps/);
  });
});

describe('Unreal and Blender at once', () => {
  it('each has its own host, live switch, bake, bindings and stamp: nothing of one reaches the other', async () => {
    const ue = installUnrealHost({ running: true });
    setUnrealBridgePrefs({ on: true, iface: '192.168.1.5', ifaceName: 'Ethernet 2' });
    bootUnrealBridge();
    await startUnrealBridge();
    ue.bindings({ v: 1, type: 'bindings', rev: 1, song: songId, lanesVersion: 'k1', rows: [{ ...ROW, target: 'Cube 8 › Location Z', actor: 'Cube 8', component: null }] });
    await refreshUnrealStatus();
    await paired();
    await vi.waitFor(() => expect(useUnreal.getState().bindings?.rows[0].target).toBe('Cube 8 › Location Z'));
    expect(useBlender.getState().bindings?.rows[0].target).toBe('Cube › Transform › Location Z');

    await startBlenderLive();
    expect([ue.status.live, host.status.live, useUnreal.getState().live, useBlender.getState().live]).toEqual([false, true, false, true]);
    await startUnrealLive();
    await stopBlenderLive();
    expect([ue.status.live, host.status.live]).toEqual([true, false]);

    const pb = bakeBlender({ includeAudio: false }), pu = bakeUnreal({ includeAudio: false });
    await vi.waitFor(() => expect([bakeAsked().length, ue.sent.filter((s) => s.type === 'bakeRequest').length]).toEqual([1, 1]));
    const b = bakeAsked()[0], u = ue.sent.find((s) => s.type === 'bakeRequest')!;
    host.bakeReport(b.id, REPORT({ lanesVersion: b.body.lanesVersion }));
    await refreshBlenderStatus(); await pb;
    expect(useUnreal.getState().bake?.id).toBe(u.id);        // Unreal still bakes
    ue.bakeReport(u.id, REPORT({ lanesVersion: u.body.lanesVersion, assetPath: '/Game/StruKture/StruKture_Glow' }));
    await refreshUnrealStatus(); await pu;
    const d = allSongData().get(songId)!;
    expect([d.unreal?.bake?.assetPath, d.blender?.bake?.assetPath]).toEqual(['/Game/StruKture/StruKture_Glow', 'Stage']);
    expect(ue.calledNames().every((n) => !n.startsWith('blenderBridge'))).toBe(true);
    expect(host.calledNames().every((n) => !n.startsWith('unrealBridge'))).toBe(true);
    expect(useBlenderLink.getState().status?.port).toBe(47980);
  });
});

describe('the project file', () => {
  it('the Blender record goes round; lanes the song no longer has are left out', async () => {
    const d = songDataFor(songId);
    d.blender = { lanes: ['kt1', 'gone'], bake: { at: '2026-12-29T10:00:00Z', assetPath: 'Stage', revision: '2', lanes: ['kt1'], keysVersion: 'k', lanesKey: 'x', lanesVersion: 'v', fps: { num: 30, den: 1, df: false, label: '30' }, fpsChoice: 'project', startAt: 'song', moods: [], worstError: 0, gapToPlayback: null, frames: 601, audio: false } };
    const file = JSON.parse(JSON.stringify(serializeProject())) as ProjectFile;
    expect(file.strukture.schema).toBe(PROJECT_SCHEMA);
    expect(file.strukture.songs[0].blender!.lanes).toEqual(['kt1', 'gone']);
    allSongData().clear();
    await loadProject(file);
    const back = allSongData().get(useApp.getState().songs[0].id)!;
    expect(back.blender).toMatchObject({ lanes: ['kt1'], bake: { assetPath: 'Stage', revision: '2' } });
    expect(back.unreal).toBeUndefined();
  });
});
