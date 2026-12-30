/**
 * BLENDER BRIDGE over MCP [0.72.0] — the blender_ tools through the panel's store against a pretend host: the status
 * without the token, the scene's values and a lane for one, TEST LIVE refused while the bridge is off, a BAKE and its
 * question that only replace: true answers, and the panel opening at the row a write changed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as mockFeed from '@/test/unrealFeedMock';
import { installBlenderHost, removeUnrealHost, TEST_TOKEN, type FakeUnrealHost } from '@/test/unrealHost';

vi.mock('./unrealFeed', () => ({ startUnrealFeed: vi.fn(() => () => undefined), flushUnrealFeed: vi.fn(), unrealTransportState: vi.fn() }));
vi.mock('./blenderFeed', () => ({ startBlenderFeed: vi.fn(() => () => undefined), flushBlenderFeed: vi.fn((o?: { baked?: boolean }) => mockFeed.testFlushUnrealFeed(o)), blenderTransportState: vi.fn() }));
vi.mock('./lanesFeedSource', () => ({ currentLanesFeed: vi.fn((id: string | null, o?: { kind?: 'keys' | 'baked' | 'raw' }) => mockFeed.testCurrentLanesFeed(id, o)), moodsBodyFor: vi.fn() }));

import { handleMcpRequest, resetFollowReads } from './mcp';
import { clearLog } from '@/log/log';
import { setBlenderBridgePrefs, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { hasPanel } from '@/dock/tree';
import { defaultSettings, useSettings } from '@/settings/settings';
import { allSongData, E, setActiveSong, songDataFor } from './state';
import { useMoods } from './moods';
import { useTransport } from './clock';
import { useViewFocus } from './viewFocus';
import type { Analysis } from './analysis';
import { blenderLink, refreshBlenderStatus, resetBlenderLinkForTest } from './blenderLink';
import { bootBlenderBridge, resetBlenderStoreForTest, useBlender } from './blenderStore';

let host: FakeUnrealHost;
let songId = '';
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  const t = r.content[0].text;
  let value: any = t; // eslint-disable-line @typescript-eslint/no-explicit-any
  try { value = JSON.parse(t); } catch { /* an error's text */ }
  return { isError: r.isError, value };
};
const ROW = { laneId: 'kt1', lane: 'Cube › Location Z [0..3]', target: 'Cube › Transform › Location Z', actor: 'Cube', component: 'Transform', property: 'Location Z', lo: 0, hi: 3, rangeFrom: 'name', status: 'ok', value: 0.6 };
const SCENE = { ok: true, project: 'paper_moons.blend', level: 'Stage', levelVersion: '4', truncated: false, actors: [
  { name: 'Lamp', label: 'Lamp', class: 'LIGHT', path: 'objects/Lamp', hidden: false, components: [
    { name: 'Light', class: '', root: false, properties: [{ name: 'Power', type: 'float', value: 500, lo: 0, hi: null, suggested: [0, 1000], keyable: true, units: 'W', ambiguous: true }] },
    { name: 'Glow', class: '', root: false, properties: [{ name: 'Power', type: 'float', value: 1, suggested: [0, 2], keyable: true, ambiguous: true }] }] }] };

beforeEach(async () => {
  resetFollowReads(); resetBlenderLinkForTest(); resetBlenderStoreForTest(); removeUnrealHost();
  useSettings.setState({ set: defaultSettings() });
  useViewFocus.setState({ blender: null });
  useApp.getState().choosePreset('STUDIO');
  usePrefs.setState({ mcpFollow: true });
  useTransport.setState({ playing: false });
  useMoods.setState({ moods: [] });
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0 });
  const i = useApp.getState().addSong({ name: 'Glow', dur: 20, bpm: 120, nEv: 0, source: 'C:\\Music\\glow.wav', fingerprint: { sha256: 'c'.repeat(64), size: 9, durationSec: 20 } });
  songId = useApp.getState().songs[i].id;
  const d = songDataFor(songId), flat = new Float32Array(600).fill(0.5);
  d.analysis = { dur: 20, sr: 44100, C: { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat }, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: flat,
    bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [] } as unknown as Analysis;
  d.kfTracks = [{ id: 'kt1', name: ROW.lane, addr: '', color: '#fff', smooth: false, keys: [[0, 0.2, 'linear']] }];
  d.paramGroups = [];
  setActiveSong(songId);
  host = installBlenderHost({ running: true });
  setBlenderBridgePrefs({ on: true, iface: '127.0.0.1', ifaceName: '' });
  bootBlenderBridge();
  await blenderLink.startBridge();
  host.bindings({ v: 1, type: 'bindings', rev: 1, song: songId, lanesVersion: 'k1', rows: [ROW] });
  await refreshBlenderStatus();
  await vi.waitFor(() => expect(useBlender.getState().bindings?.rows).toHaveLength(1));
  clearLog();
});
afterEach(() => { resetBlenderLinkForTest(); removeUnrealHost(); });

describe('blender_ tools', () => {
  it('blender_status: the file and what each lane drives, never the token', async () => {
    const r = await call('blender_status');
    expect(r.isError).toBe(false);
    const s = JSON.stringify(r.value);
    for (const x of ['paper_moons.blend', 'Stage', 'Cube › Transform › Location Z']) expect(s).toContain(x);
    expect(s).not.toContain(TEST_TOKEN);
  });

  it('blender_inspect, then a lane for one value: the group says which of two', async () => {
    const p = call('blender_inspect', {});
    await vi.waitFor(() => expect(host.sent.some((x) => x.type === 'inspectRequest')).toBe(true));
    host.inspect(host.sent.find((x) => x.type === 'inspectRequest')!.id, SCENE);
    await refreshBlenderStatus();
    const r = (await p).value;
    expect(r).toMatchObject({ file: 'paper_moons.blend', scene: 'Stage', valuesListed: 2 });
    expect(r.objects[0].values[0]).toMatchObject({ group: 'Light', property: 'Power', value: 500, unit: 'W', range: [0, 1000], lane: null });
    const made = (await call('blender_link_lanes', { properties: [{ object: 'Lamp', group: 'Light', property: 'Power' }, { object: 'Lamp', group: 'Light', property: 'Hue' }] })).value;
    expect(made.created).toMatchObject([{ name: 'Lamp › Light › Power [0..1000]' }]);
    expect(made.notFound).toEqual(['Lamp › Light › Hue']);
    expect(E.kfTracks).toHaveLength(2);
    await vi.waitFor(() => expect(useViewFocus.getState().blender).toEqual({ row: 'create' }));
    const d = useApp.getState().dock;
    expect(!!d.floats.blender || hasPanel(d.layout, 'blender')).toBe(true);
  });

  it('blender_live: on, off, and refused while the bridge is off', async () => {
    expect((await call('blender_live', { on: true })).value).toMatchObject({ on: true });
    expect(host.status.live).toBe(true);
    expect((await call('blender_live', { on: false })).value).toMatchObject({ on: false });
    usePrefs.setState({ blenderBridge: { ...usePrefs.getState().blenderBridge, on: false } });
    expect(await call('blender_live', { on: true })).toMatchObject({ isError: true, value: expect.stringContaining('the BLENDER BRIDGE is off') });
    expect((await call('blender_live', {})).isError).toBe(true);
  });

  it('blender_bake: keyframes that are there are replaced only with replace: true', async () => {
    const bakes = () => host.sent.filter((x) => x.type === 'bakeRequest');
    const p = call('blender_bake', { includeAudio: false });
    await vi.waitFor(() => expect(bakes()).toHaveLength(1));
    host.bakeReport(bakes()[0].id, { v: 1, type: 'bakeReport', ok: false, code: 'exists', message: 'this scene holds the bake of Low Tide', assetPath: 'Stage', revision: '2', lanes: [], notes: [],
      existing: { songId: 'x', songName: 'Low Tide', project: '', bakedAt: '', lanesVersion: '', editedInSequencer: false, revision: '2' } });
    await refreshBlenderStatus();
    expect(await p).toMatchObject({ isError: true, value: expect.stringMatching(/holds the bake of Low Tide — pass replace: true once the user agrees/) });
    const again = call('blender_bake', { replace: true });
    await vi.waitFor(() => expect(bakes()).toHaveLength(2));
    expect(bakes()[1].body).toMatchObject({ replace: true, expect: { assetPath: 'Stage', revision: '2' } });
    host.bakeReport(bakes()[1].id, { v: 1, type: 'bakeReport', ok: true, code: '', message: '', assetPath: 'Stage', revision: '3', existing: null, fps: [30, 1], frames: 601, startTimecode: '00:00:00:00', seconds: 0.2, moods: 'none-up',
      lanesVersion: bakes()[1].body.lanesVersion, audio: { included: false, assetPath: '', sha256: '', why: '' }, worst: { laneId: 'kt1', maxError: 0, atSec: 0 }, skipped: [], notes: [],
      lanes: [{ laneId: 'kt1', lane: ROW.lane, target: ROW.target, lo: 0, hi: 3, struktureKeys: 1, unrealKeys: 1, maxError: 0, atSec: 0, selfCheck: 'ok' }], selfCheck: { frames: 601, maxError: 0, atSec: 0, passed: true, reference: 'keysMoodBaked' } });
    await refreshBlenderStatus();
    expect((await again).value).toMatchObject({ ok: true, scene: 'Stage', frames: 601, saved: false, stamped: true });
    await vi.waitFor(() => expect(useViewFocus.getState().blender).toEqual({ row: 'bake' }));
  });
});
