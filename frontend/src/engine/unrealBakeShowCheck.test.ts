/**
 * UNREAL BRIDGE [0.41.0] — end to end through the real stores, the real lanes feed and SHOW CHECK's real context reader:
 * a BAKE against the pretend host stamps the active song, set_keyframes moves a key of a baked lane, and the BAKE row's
 * "BAKE again" (unrealBakedSongs), unreal_status's bake.last.stale and get_show_check {refresh:true} all say so at once;
 * a bake and an edit between two checks start the finding over.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installUnrealHost, removeUnrealHost, type FakeUnrealHost } from '@/test/unrealHost';
import { handleMcpRequest } from './mcp';
import { lastShowReport, resetShowCheckForTest } from './showCheck';
import { resetShowContextForTest } from './showCheckContext';
import { useProject } from './projectStore';
import { allSongData, setActiveSong, songDataFor } from './state';
import { useMoods } from './moods';
import { useTransport } from './clock';
import { defaultSettings, useSettings } from '@/settings/settings';
import { setUnrealBridgePrefs, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { refreshUnrealStatus, resetUnrealLinkForTest, startUnrealBridge } from './unrealLink';
import { bakeUnreal, bootUnrealBridge, resetUnrealStoreForTest, unrealBakedSongs, useUnreal } from './unrealStore';
import type { Analysis } from './analysis';

function fakeAnalysis(): Analysis {
  const n = 600;
  const flat = new Float32Array(n).fill(0.5);
  const C = { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat };
  return { dur: 20, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 40 } as unknown as Analysis;
}

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { isError: r.isError, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};
const ids = (items: { id: string }[]) => items.map((i) => i.id);

let host: FakeUnrealHost;
let songId = '';

beforeEach(async () => {
  resetUnrealLinkForTest();
  resetUnrealStoreForTest();
  resetShowCheckForTest();
  resetShowContextForTest();
  removeUnrealHost();
  useSettings.setState({ set: defaultSettings() });
  useMoods.setState({ moods: [] });
  useTransport.setState({ playing: false });
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0, ready: true });
  usePrefs.setState({ mcpDev: false, mcpFollow: false, unrealBridge: { on: false, iface: '', ifaceName: '', port: 47930, beacon: true, allowRouted: false } });
  const i = useApp.getState().addSong({ name: 'Glass Harbor', dur: 20, bpm: 120, nEv: 0, source: 'C:\\Music\\glass_harbor.wav', fingerprint: { sha256: 'c'.repeat(64), size: 99, durationSec: 20 } });
  songId = useApp.getState().songs[i].id;
  const d = songDataFor(songId);
  d.analysis = fakeAnalysis();
  d.kfTracks = [{ id: 'kt1', name: 'SM_Cube8 › Location Z [0..300]', addr: '', color: '#fff', smooth: false, keys: [[0, 0.2, 'linear'], [8, 0.9, 'linear']] }];
  d.paramGroups = [];
  setActiveSong(songId);
  useProject.setState({ booted: true, started: true, loading: false, path: 'C:\\Shows\\Test.struk', name: 'Poptober', dirty: false, savedAt: Date.now() });
  host = installUnrealHost({ running: true });
  setUnrealBridgePrefs({ on: true, iface: '127.0.0.1', ifaceName: '' });
  bootUnrealBridge();
  await startUnrealBridge();
  host.bindings({ rev: 1, song: songId, lanesVersion: 'k1', rows: [{ laneId: 'kt1', lane: 'SM_Cube8 › Location Z [0..300]', target: 'SM_Cube8 › RelativeLocation.Z', actor: 'SM_Cube8', property: 'Location Z', lo: 0, hi: 300, rangeFrom: 'name', status: 'ok', value: 60 }] });
  await refreshUnrealStatus();
  await vi.waitFor(() => expect(useUnreal.getState().bindings?.rows.length).toBe(1));
});
afterEach(() => { vi.useRealTimers(); resetUnrealLinkForTest(); removeUnrealHost(); });

/** BAKE against the pretend host, answered ok: the song's stamp is written */
async function bakeOnce(revision: string): Promise<void> {
  const n = host.sent.filter((s) => s.type === 'bakeRequest').length;
  const p = bakeUnreal({ includeAudio: false });
  await vi.waitFor(() => expect(host.sent.filter((s) => s.type === 'bakeRequest')).toHaveLength(n + 1));
  const sent = host.sent.filter((s) => s.type === 'bakeRequest')[n];
  host.bakeReport(sent.id, {
    ok: true, assetPath: '/Game/StruKture/StruKture_Glass_Harbor', revision, lanesVersion: String(sent.body.lanesVersion), fps: [30, 1], frames: 600, startTimecode: '00:00:00:00', moods: 'none-up',
    audio: { included: false }, lanes: [{ laneId: 'kt1', lane: 'x', target: 'y', laneKeys: 2, unrealKeys: 2, maxError: 0, atSec: 0 }], selfCheck: { frames: 600, maxError: 0, passed: true, reference: 'keys' }, notes: [],
  });
  await refreshUnrealStatus();
  expect((await p).kind).toBe('report');
  expect(unrealBakedSongs([songId])[0].stale).toBe(false);
}
const staleItem = () => lastShowReport()?.items.find((i) => i.id === 'unreal-bake-stale');

describe('a baked lane of the active song edited after its bake (P6)', () => {
  it('the BAKE row, unreal_status and get_show_check {refresh:true} all say BAKE again at once — refresh, edit, refresh with no gap', async () => {
    await bakeOnce('1');
    const before = await call('get_show_check', { refresh: true });
    expect(ids(before.value.items)).not.toContain('unreal-bake-stale');
    // one key of the baked lane moves, and the next refresh straight after sees it (it never hands back the run before)
    expect((await call('set_keyframes', { track: 'kt1', keys: [[8, 0.7]] })).isError).toBe(false);
    expect(unrealBakedSongs([songId])[0].stale).toBe('lanes');                    // the BAKE row: "the lanes changed since — BAKE again"
    expect((await call('unreal_status')).value.bake.last.stale).toBe('lanes');
    const r = await call('get_show_check', { refresh: true });
    expect(ids(r.value.checking)).not.toContain('unreal-bake-stale');
    const item = r.value.items.find((i: { id: string }) => i.id === 'unreal-bake-stale');
    expect(item).toMatchObject({ severity: 'warning', subjects: [{ songId }], sinceSec: 0 });
    // Glass Harbor is the active song: just BAKE again
    expect(item.detail).toBe(`The lanes of Glass Harbor changed after its bake into Unreal at ${unrealBakedSongs([songId])[0].at}, so its Level Sequence plays the old animation. BAKE again in UNREAL BRIDGE.`);
  });

  it('a new bake, then an edit, with no check between: the finding counts from that edit, not from its first sight', async () => {
    await bakeOnce('1');
    expect((await call('set_keyframes', { track: 'kt1', keys: [[8, 0.7]] })).isError).toBe(false);
    await call('get_show_check', { refresh: true });
    const first = staleItem()!.since;
    await new Promise((r) => setTimeout(r, 60));
    // BAKE again, and an edit straight after it — no SHOW CHECK run sees the bake clean
    const rebakeAt = Date.now();
    await bakeOnce('2');
    expect((await call('set_keyframes', { track: 'kt1', keys: [[8, 0.5]] })).isError).toBe(false);
    await call('get_show_check', { refresh: true });
    const again = staleItem()!;
    expect(again.state).toBe('counted');
    expect(again.since).toBeGreaterThanOrEqual(rebakeAt - 5);
    expect(again.since - first).toBeGreaterThanOrEqual(50);
  });
});
