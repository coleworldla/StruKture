/**
 * UNREAL BRIDGE over MCP [0.41.0] — the unreal_ tools through the panel's store against a pretend host: their argument
 * checks, unreal_status without the token, unreal_inspect's refresh rule, unreal_link_lanes in one undo step,
 * unreal_live refusing while the bridge is off, unreal_bake's REPLACE refusal, its report and its 45 s hand-off, and
 * FOLLOW THE MODEL opening UNREAL BRIDGE at the row a write changed — and its reads, which never open the LOG, open the
 * panel by the first read of a session only, and with quiet: true change no view (Cole's rule).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as mockFeed from '@/test/unrealFeedMock';
import { installUnrealHost, removeUnrealHost, TEST_TOKEN, type FakeUnrealHost } from '@/test/unrealHost';

vi.mock('./unrealFeed', () => ({
  startUnrealFeed: vi.fn(() => () => undefined),
  flushUnrealFeed: vi.fn((o?: { baked?: boolean }) => mockFeed.testFlushUnrealFeed(o)),
  unrealTransportState: vi.fn(),
}));
vi.mock('./lanesFeedSource', () => ({
  currentLanesFeed: vi.fn((id: string | null, o?: { kind?: 'keys' | 'baked' | 'raw' }) => mockFeed.testCurrentLanesFeed(id, o)),
  moodsBodyFor: vi.fn(),
}));

import { handleMcpRequest, resetFollowReads } from './mcp';
import { clearLog, logEntries } from '@/log/log';
import { setUnrealBridgePrefs, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { hasPanel } from '@/dock/tree';
import { defaultSettings, useSettings } from '@/settings/settings';
import { allSongData, E, setActiveSong, songDataFor } from './state';
import { undo, undoDepth } from './notes';
import { useMoods } from './moods';
import { useTransport } from './clock';
import { useViewFocus } from './viewFocus';
import type { Analysis } from './analysis';
import { refreshUnrealStatus, resetUnrealLinkForTest, startUnrealBridge } from './unrealLink';
import { bootUnrealBridge, resetUnrealStoreForTest, useUnreal } from './unrealStore';

function fakeAnalysis(): Analysis {
  const n = 600;
  const flat = new Float32Array(n).fill(0.5);
  const C = { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat };
  return { dur: 20, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 40 } as unknown as Analysis;
}

const INSPECT = {
  ok: true, project: 'Poptober', level: '/Game/Maps/Main', levelVersion: '7', truncated: false, propertiesListed: 4, propertiesMatching: 4,
  actors: [
    { name: 'SM_Cube8', label: 'Cube 8', class: 'StaticMeshActor', path: '/Game/Maps/Main.SM_Cube8', mobility: 'Movable', hidden: false, components: [
      { name: 'StaticMeshComponent0', class: 'StaticMeshComponent', root: true, properties: [
        { name: 'Location Z', type: 'float', value: 120, suggested: [0, 300], units: 'cm' },
        { name: 'Location X', type: 'float', value: 50, lo: -400, hi: 400, units: 'cm' },
      ] }] },
    { name: 'Hall_2', label: 'Hall', class: 'Actor', path: '/Game/Maps/Main.Hall_2', mobility: 'Static', hidden: true, components: [
      { name: 'SpotLight0', class: 'SpotLightComponent', root: false, properties: [{ name: 'Intensity', type: 'float', value: 4, ambiguous: true, note: 'a Static light' }] },
      { name: 'SpotLight1', class: 'SpotLightComponent', root: false, properties: [{ name: 'Intensity', type: 'float', value: 2, ambiguous: true }] },
    ] },
  ],
};

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { isError: r.isError, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text), raw: r.content[0].text };
};
const isOpen = (key: Parameters<typeof hasPanel>[1]) => { const d = useApp.getState().dock; return !!d.floats[key] || hasPanel(d.layout, key); };

let host: FakeUnrealHost;
let songId = '';

async function paired() {
  host = installUnrealHost({ running: true });
  setUnrealBridgePrefs({ on: true, iface: '192.168.1.5', ifaceName: 'Ethernet 2' });
  bootUnrealBridge();
  await startUnrealBridge();
  host.bindings({ rev: 1, song: songId, lanesVersion: 'k1', rows: [{ laneId: 'kt1', lane: 'Cube 8 › Location Z [0..300]', target: 'Cube 8 › RelativeLocation.Z', actor: 'Cube 8', property: 'Location Z', lo: 0, hi: 300, rangeFrom: 'name', status: 'ok', value: 60 }] });
  await refreshUnrealStatus();
  await vi.waitFor(() => expect(useUnreal.getState().bindings?.rows.length).toBe(1));
}

/** Unreal answers the next RE-READ with INSPECT. */
async function answerInspect(): Promise<void> {
  const n = host.sent.length;
  await vi.waitFor(() => expect(host.sent.length).toBe(n + 1));
  host.inspect(host.sent[n].id, INSPECT);
  await refreshUnrealStatus();
}

beforeEach(() => {
  resetUnrealLinkForTest();
  try { localStorage.removeItem('strukture-unreal-v1'); } catch { /* none */ }
  resetUnrealStoreForTest();
  removeUnrealHost();
  useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().choosePreset('STUDIO');
  usePrefs.setState({ mcpFollow: false, mcpDev: false, unrealBridge: { on: false, iface: '', ifaceName: '', port: 47930, beacon: true, allowRouted: false } });
  useSettings.setState({ set: defaultSettings() });
  useMoods.setState({ moods: [] });
  useTransport.setState({ playing: false });
  allSongData().clear();
  const i = useApp.getState().addSong({ name: 'Glow', dur: 20, bpm: 120, nEv: 0, source: 'C:\\Music\\glow.wav', fingerprint: { sha256: 'c'.repeat(64), size: 99, durationSec: 20 } });
  songId = useApp.getState().songs[i].id;
  const d = songDataFor(songId);
  d.analysis = fakeAnalysis();
  d.kfTracks = [{ id: 'kt1', name: 'Cube 8 › Location Z [0..300]', addr: '', color: '#fff', smooth: false, keys: [[0, 0.2, 'linear'], [8, 0.9, 'linear']] }];
  d.paramGroups = [];
  setActiveSong(songId);
  useViewFocus.setState({ unreal: null });
  clearLog();
});
afterEach(() => { vi.useRealTimers(); resetUnrealLinkForTest(); removeUnrealHost(); });

describe('the unreal_ tools refuse what they do not take', () => {
  it('unknown arguments, a bad fps, the browser', async () => {
    for (const t of ['unreal_status', 'unreal_inspect', 'unreal_link_lanes', 'unreal_live', 'unreal_bake', 'unreal_open']) {
      const r = await call(t, { nope: 1 });
      expect(r.isError).toBe(true);
      expect(r.value).toContain('nope');
    }
    expect((await call('unreal_bake', { fps: '120' })).value).toBe('fps must be one of project, 23.976, 24, 25, 29.97, 29.97 DF, 30, 48, 50, 59.94, 60');
    expect((await call('unreal_live', { on: true })).value).toBe('the UNREAL BRIDGE runs in the StruKture desktop app');
    installUnrealHost({ older: true });
    expect((await call('unreal_bake', {})).value).toBe('this StruKture host has no UNREAL BRIDGE — it is an older build');
  });
});

describe('unreal_status', () => {
  it('says the bridge, the Unreal, TEST LIVE, the bindings — and the token only as its hint', async () => {
    await paired();
    const r = await call('unreal_status');
    expect(r.isError).toBe(false);
    expect(r.value.bridge).toMatchObject({ on: true, running: true, network: '192.168.1.5', adapter: 'Ethernet 2', port: 47930, tokenHint: '…EFGH', beacon: { on: true, running: true, port: 47939 } });
    expect(r.value.unreal).toMatchObject({ paired: true, computer: 'STAGE-PC', from: '192.168.1.20', engine: '5.8.3', plugin: '1.2.0', testClient: false });
    expect(r.value.bindings).toEqual([expect.objectContaining({ laneId: 'kt1', status: 'ok', lo: 0, hi: 300, unrealValue: 60 })]);
    expect(r.value.live.on).toBe(false);
    expect(r.value.song).toEqual({ id: songId, name: 'Glow' });
    expect(r.raw).not.toContain(TEST_TOKEN);
    expect(r.raw).not.toContain(TEST_TOKEN.replace(/-/g, ''));
    expect(r.raw).not.toMatch(/"token"/);
  });
});

describe('unreal_inspect', () => {
  it('asks Unreal on the first call, filters and caps; within 30 s uses the last read; refuses to ask while the transport plays', async () => {
    await paired();
    const p = call('unreal_inspect', { filter: 'cube' });
    await answerInspect();
    const r = await p;
    expect(r.isError).toBe(false);
    expect(r.value).toMatchObject({ project: 'Poptober', level: '/Game/Maps/Main', refreshed: true, propertiesListed: 2, propertiesMatching: 2 });
    expect(r.value.actors).toEqual([expect.objectContaining({ actor: 'Cube 8', properties: [
      expect.objectContaining({ component: 'StaticMeshComponent0', property: 'Location Z', value: 120, unit: 'cm', range: [0, 300], rangeFrom: "StruKture Link's suggestion", lane: 'Cube 8 › Location Z [0..300]' }),
      expect.objectContaining({ property: 'Location X', range: [-400, 400], rangeFrom: "Unreal's slider range", lane: null }),
    ] })]);
    const capped = await call('unreal_inspect', { maxProperties: 1 });
    expect(capped.value).toMatchObject({ propertiesListed: 1, propertiesMatching: 4, refreshed: false });
    const again = await call('unreal_inspect', { refresh: true });
    expect(again.value.refreshed).toBe(false);                                // 30 s have not passed
    expect(host.sent.filter((s) => s.type === 'inspectRequest')).toHaveLength(1);
    useUnreal.setState({ lastInspectAt: Date.now() - 31000 });
    useTransport.setState({ playing: true });
    expect((await call('unreal_inspect', { refresh: true })).value).toBe('not while the transport plays — reading the level stalls Unreal for a moment; pause first, or call without refresh for the last read');
    useTransport.setState({ playing: false });
    const fresh = call('unreal_inspect', { refresh: true });
    await answerInspect();
    expect((await fresh).value.refreshed).toBe(true);
  });

  it('with no Unreal it says how to connect; a timeout says so', async () => {
    host = installUnrealHost({ running: true, primary: false });
    setUnrealBridgePrefs({ on: true, iface: '192.168.1.5', ifaceName: 'Ethernet 2' });
    await refreshUnrealStatus();
    expect((await call('unreal_inspect')).value).toBe('no Unreal drives the panel — in Unreal, Tools › StruKture Link › UNREAL BRIDGE: Paste the bridge token and Connect to Ethernet 2 192.168.1.5:47930 (Address auto finds it) (unreal_status shows the last refusal)');
    await paired();
    const p = call('unreal_inspect');
    const n = host.sent.length;
    await vi.waitFor(() => expect(host.sent.length).toBe(n + 1));
    host.settle(host.sent[n].id, 'failed', { code: 'timeout' });
    await refreshUnrealStatus();
    expect((await p).value).toBe('Unreal did not answer in 20 s — is StruKture Link running in the editor? (unreal_status)');
  });
});

describe('unreal_link_lanes', () => {
  it('needs a read; makes the lanes in one undo step; says what it skipped and did not find; lo and hi together', async () => {
    expect((await call('unreal_link_lanes', { properties: [{ actor: 'Cube 8', property: 'Location X' }] })).value).toBe('no level read yet — unreal_inspect first');
    await paired();
    const p = call('unreal_inspect');
    await answerInspect();
    await p;
    expect((await call('unreal_link_lanes', { properties: [] })).value).toBe('properties is empty');
    expect((await call('unreal_link_lanes', { properties: [{ actor: 'Cube 8', property: 'Location X', lo: 1 }] })).value).toBe('give lo and hi together');
    const depth = undoDepth();
    const r = await call('unreal_link_lanes', { properties: [
      { actor: 'cube 8', property: 'location x' }, { actor: 'Hall', component: 'SpotLight1', property: 'Intensity', lo: 0, hi: 8 },
      { actor: 'Cube 8', property: 'Location Z' }, { actor: 'Cube 8', property: 'Location Z', lo: 0, hi: 1 }, { actor: 'Nope', property: 'X' }, { actor: 'Hall', property: 'Intensity' },
    ] });
    expect(r.isError).toBe(false);
    expect(r.value.created.map((c: { name: string }) => c.name)).toEqual(['Cube 8 › Location X [-400..400]', 'Hall › SpotLight1 › Intensity [0..8]']);
    expect(r.value.created[0].firstKey).toEqual([0, 0.5625, 'linear']);
    expect(r.value.skipped).toEqual([{ name: 'Cube 8 › Location Z [0..300]', why: 'a lane of that name exists' }, { name: 'Cube 8 › Location Z', why: 'a lane drives it already' }]);
    expect(r.value.notFound).toEqual(['Nope › X', 'Hall › Intensity']);
    expect(undoDepth()).toBe(depth + 1);
    undo();
    expect(E.kfTracks.map((t) => t.id)).toEqual(['kt1']);
  });
});

describe('unreal_live', () => {
  it('refuses while the bridge is off; on and off otherwise, with the live line', async () => {
    host = installUnrealHost();
    expect((await call('unreal_live', { on: true })).value).toBe('the UNREAL BRIDGE is off — the user switches it on in Settings › UNREAL BRIDGE (it listens on the network); unreal_status says what it sees');
    await paired();
    const on = await call('unreal_live', { on: true });
    expect(on.value).toMatchObject({ on: true, tone: expect.any(String) });
    expect(on.value.text).toContain('STAGE-PC');
    const off = await call('unreal_live', { on: false });
    expect(off.value).toEqual({ on: false, text: 'TEST LIVE off', tone: 'off' });
  });
});

describe('unreal_bake', () => {
  async function bakeCall(args: Record<string, unknown>, answer: (id: string, v: string) => Record<string, unknown>) {
    const n = host.sent.length;
    const p = call('unreal_bake', args);
    await vi.waitFor(() => expect(host.sent.length).toBe(n + 1));
    const sent = host.sent[n];
    host.bakeReport(sent.id, answer(sent.id, String(sent.body.lanesVersion)));
    await refreshUnrealStatus();
    return { r: await p, sent };
  }

  it('exists → the replace refusal, the panel asks REPLACE? too; replace: true answers it at that revision; the report comes back; the settings become the panel\'s', async () => {
    await paired();
    const existing = { songId: 's', songName: 'Intro', project: 'Poptober', bakedAt: '2026-10-20T14:02:11Z', lanesVersion: 'v', editedInSequencer: false, revision: '3' };
    const a = await bakeCall({ fps: '25', startAt: 'timecode', assetName: 'Glow Seq' }, () => ({ ok: false, code: 'exists', assetPath: '/Game/StruKture/Glow_Seq', existing }));
    expect(a.r.value).toBe('/Game/StruKture/Glow_Seq exists in Unreal (it holds Intro from Poptober) — pass replace: true once the user agrees');
    expect(useUnreal.getState().confirm).toMatchObject({ assetPath: '/Game/StruKture/Glow_Seq', existing: { revision: '3' } });
    expect(a.sent.body).toMatchObject({ assetName: 'Glow_Seq', fps: 25, fpsRational: [25, 1], startAt: 'timecode', replace: false, expect: null });
    expect(useUnreal.getState()).toMatchObject({ fps: '25', startAt: 'timecode' });
    const b = await bakeCall({ replace: true }, (_id, v) => ({
      ok: true, assetPath: '/Game/StruKture/Glow_Seq', revision: '4', lanesVersion: v, fps: [25, 1], frames: 500, startTimecode: '00:00:00:00', moods: 'none-up',
      audio: { included: true, assetPath: '/Game/StruKture/Audio/Glow' }, lanes: [{ laneId: 'kt1', lane: 'x', target: 'y', laneKeys: 2, unrealKeys: 2, maxError: 0, atSec: 0 }],
      selfCheck: { frames: 500, maxError: 0, passed: true, reference: 'keys' }, notes: [],
    }));
    // never replace without expect: the revision the refusal reported
    expect(b.sent.body).toMatchObject({ replace: true, expect: { assetPath: '/Game/StruKture/Glow_Seq', revision: '3' } });
    expect(useUnreal.getState().confirm).toBeNull();
    expect(b.r.isError).toBe(false);
    expect(b.r.value).toMatchObject({ assetPath: '/Game/StruKture/Glow_Seq', ok: true, worstError: 0, frames: 500, fps: { label: '25', fpsRational: [25, 1], dropFrame: false }, startTimecode: '00:00:00:00', lanes: ['kt1'], stamped: true });
    expect(b.r.value.report[0]).toContain('/Game/StruKture/Glow_Seq — 1 lane baked as 2 keys at 25 fps');
  });

  it('replace: true with no question pending asks first, then replaces at the revision Unreal names — never replace with expect null', async () => {
    await paired();
    const existing = { songId: 's', songName: 'Glow', project: 'Poptober', bakedAt: '2026-10-20T14:02:11Z', lanesVersion: 'v', editedInSequencer: true, revision: '7' };
    const p = call('unreal_bake', { replace: true });
    await vi.waitFor(() => expect(host.sent.length).toBe(1));
    expect(host.sent[0].body).toMatchObject({ replace: false, expect: null });
    host.bakeReport(host.sent[0].id, { ok: false, code: 'exists', assetPath: '/Game/StruKture/StruKture_Glow', existing });
    await refreshUnrealStatus();
    await vi.waitFor(() => expect(host.sent.length).toBe(2));
    expect(host.sent[1].body).toMatchObject({ replace: true, expect: { assetPath: '/Game/StruKture/StruKture_Glow', revision: '7' } });
    // Sequencer saved it again meanwhile: Unreal says exists once more — the tool says so and loops on nothing
    host.bakeReport(host.sent[1].id, { ok: false, code: 'exists', assetPath: '/Game/StruKture/StruKture_Glow', existing: { ...existing, revision: '8' } });
    await refreshUnrealStatus();
    const r = await p;
    expect(r.isError).toBe(true);
    expect(r.value).toContain('/Game/StruKture/StruKture_Glow exists in Unreal (it holds Glow from Poptober, edited in Sequencer since) — pass replace: true once the user agrees');
    expect(host.sent).toHaveLength(2);
    expect(useUnreal.getState().confirm?.existing?.revision).toBe('8');
    expect(host.sent.every((s) => s.body.replace !== true || !!(s.body.expect as { revision?: string } | null)?.revision)).toBe(true);
  });

  it('a bake longer than 45 s hands back started: true; unreal_status follows it', async () => {
    await paired();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const p = call('unreal_bake', {});
    await vi.advanceTimersByTimeAsync(10);
    expect(host.sent.map((s) => s.type)).toEqual(['bakeRequest']);
    await vi.advanceTimersByTimeAsync(45100);
    const r = await p;
    expect(r.value).toEqual({ started: true, id: host.sent[0].id, hint: 'unreal_status shows the progress and, when it lands, the report' });
    expect(useUnreal.getState().bake?.id).toBe(host.sent[0].id);
    host.settle(host.sent[0].id, 'progress', { progress: 0.4, stage: 'baking lane 1 of 1' });
    await refreshUnrealStatus();
    const st = await call('unreal_status');
    expect(st.value.bake.running).toMatchObject({ id: host.sent[0].id, progress: 40 });
    host.bakeReport(host.sent[0].id, { ok: false, code: 'cancelled' });
    vi.useRealTimers();
    await refreshUnrealStatus();
    await vi.waitFor(() => expect(useUnreal.getState().bake).toBeNull());
  });

  it('FOLLOW THE MODEL opens UNREAL BRIDGE at the row a write changed', async () => {
    await paired();
    usePrefs.setState({ mcpFollow: true });
    expect(isOpen('unreal')).toBe(false);
    await bakeCall({}, (_id, v) => ({ ok: true, assetPath: '/Game/StruKture/StruKture_Glow', lanesVersion: v, lanes: [{ laneId: 'kt1', laneKeys: 2, unrealKeys: 2 }], selfCheck: { frames: 600, maxError: 0, passed: true, reference: 'keys' } }));
    await vi.waitFor(() => expect(isOpen('unreal')).toBe(true));
    expect(useViewFocus.getState().unreal).toEqual({ row: 'bake' });
    useViewFocus.setState({ unreal: null });
    const p = call('unreal_inspect');
    await answerInspect();
    await p;
    await call('unreal_link_lanes', { properties: [{ actor: 'Cube 8', property: 'Location X' }] });
    await vi.waitFor(() => expect(useViewFocus.getState().unreal).toEqual({ row: 'create' }));
    await call('unreal_live', { on: false });
    await vi.waitFor(() => expect(useViewFocus.getState().unreal).toEqual({ row: 'live' }));
  });
});

describe('unreal_open (P11)', () => {
  const stamp = (assetPath: string) => ({
    at: new Date().toISOString(), assetPath, revision: '4', lanes: ['kt1'], keysVersion: 'b1', lanesKey: 'l1', lanesVersion: 'v1', fps: { num: 30, den: 1, df: false, label: '30' },
    fpsChoice: 'project' as const, startAt: 'song' as const, moods: [], worstError: 0, gapToPlayback: 0, frames: 600, audio: false,
  });
  const mcpLines = () => logEntries().filter((e) => e.src === 'mcp').map((e) => e.msg.replace(/ · \d+ ms/, ''));

  it('OPEN IN UNREAL: the active song\'s last bake by default; Unreal\'s ack opens it; one mcp LOG line; FOLLOW opens UNREAL BRIDGE at BAKE', async () => {
    await paired();
    expect((await call('unreal_open')).value).toBe('no Level Sequence to open — pass assetPath, or bake the active song first (unreal_bake)');
    songDataFor(songId).unreal = { lanes: ['kt1'], bake: stamp('/Game/StruKture/StruKture_Glow') };
    usePrefs.setState({ mcpFollow: true });
    clearLog();
    const p = call('unreal_open');
    await vi.waitFor(() => expect(host.sent.some((s) => s.type === 'openAsset')).toBe(true));
    const sent = host.sent.find((s) => s.type === 'openAsset')!;
    expect(sent.body).toEqual({ assetPath: '/Game/StruKture/StruKture_Glow' });
    host.ack(sent.id, true);
    await refreshUnrealStatus();
    expect((await p).value).toEqual({ assetPath: '/Game/StruKture/StruKture_Glow', open: true });
    expect(mcpLines()).toEqual(['unreal_open']);
    expect(logEntries().filter((e) => e.src === 'unreal').map((e) => e.msg)).toContain('OPEN IN UNREAL — /Game/StruKture/StruKture_Glow is open in Sequencer');
    await vi.waitFor(() => expect(isOpen('unreal')).toBe(true));
    expect(useViewFocus.getState().unreal).toEqual({ row: 'bake' });
  });

  it('Unreal\'s refusal is the tool\'s; refused while TEST LIVE plays; a bad assetPath is refused', async () => {
    await paired();
    expect((await call('unreal_open', { assetPath: 7 })).value).toBe('assetPath must be a string');
    const p = call('unreal_open', { assetPath: '/Game/Nope' });
    await vi.waitFor(() => expect(host.sent.some((s) => s.type === 'openAsset')).toBe(true));
    host.ack(host.sent.find((s) => s.type === 'openAsset')!.id, false, 'no asset at /Game/Nope');
    await refreshUnrealStatus();
    expect((await p).value).toBe('Unreal: no asset at /Game/Nope');
    useUnreal.setState({ live: true });
    useTransport.setState({ playing: true });
    expect((await call('unreal_open', { assetPath: '/Game/X' })).value).toBe('stop the transport first — opening Sequencer takes over Unreal’s editor');
    expect(host.sent.filter((s) => s.type === 'openAsset')).toHaveLength(1);
  });
});

describe('the unreal_ reads under FOLLOW THE MODEL (Cole\'s rule) [0.41.0]', () => {
  const mcpLines = () => logEntries().filter((e) => e.src === 'mcp').map((e) => e.msg.replace(/ · \d+ ms/, ''));
  const settle = () => new Promise((r) => setTimeout(r, 20));

  it('never open the LOG; the first read of a session opens UNREAL BRIDGE once, at no row; polling after that moves nothing; three polls are one line ×3', async () => {
    await paired();
    const p = call('unreal_inspect');                                           // the level read once, FOLLOW off
    await answerInspect();
    await p;
    resetFollowReads();
    clearLog();
    usePrefs.setState({ mcpFollow: true });
    expect([isOpen('unreal'), isOpen('log')]).toEqual([false, false]);
    for (let k = 0; k < 3; k++) await call('unreal_status');
    await vi.waitFor(() => expect(isOpen('unreal')).toBe(true));
    expect(isOpen('log')).toBe(false);
    expect(useViewFocus.getState().unreal).toBeNull();                          // a read points at no row
    expect(mcpLines()).toEqual(['unreal_status ×3']);
    // the operator closes it: a model polling either read leaves it closed, and the LOG too
    useApp.getState().closePanel('unreal');
    for (let k = 0; k < 3; k++) await call('unreal_inspect');
    for (let k = 0; k < 2; k++) await call('unreal_status');
    await settle();
    expect([isOpen('unreal'), isOpen('log')]).toEqual([false, false]);
    expect(mcpLines()).toEqual(['unreal_status ×5', 'unreal_inspect ×3']);
    expect(host.sent.filter((s) => s.type === 'inspectRequest')).toHaveLength(1); // the polls used the last read
    // a write still brings its row into view, with the LOG
    await call('unreal_live', { on: false });
    await vi.waitFor(() => expect([isOpen('unreal'), isOpen('log')]).toEqual([true, true]));
    expect(useViewFocus.getState().unreal).toEqual({ row: 'live' });
  });

  it('with quiet: true (StruKture Link polling for itself) a read changes no view at all, not even the first; without it the first read opens the panel', async () => {
    await paired();
    resetFollowReads();
    usePrefs.setState({ mcpFollow: true });
    const dock = JSON.stringify(useApp.getState().dock);
    for (let k = 0; k < 3; k++) expect((await call('unreal_status', { quiet: true })).isError).toBe(false);
    await settle();
    expect(JSON.stringify(useApp.getState().dock)).toBe(dock);
    await call('unreal_status');
    await vi.waitFor(() => expect(isOpen('unreal')).toBe(true));
    expect(isOpen('log')).toBe(false);
  });
});
