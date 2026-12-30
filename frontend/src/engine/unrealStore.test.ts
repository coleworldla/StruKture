/**
 * UNREAL BRIDGE [0.41.0] — the store and its native glue against a pretend host (src/test/unrealHost.ts): start, the
 * switch and the network, the host's events in the LOG once, the token kept out of the LOG, NEW / SET TOKEN, TEST LIVE,
 * CREATE LANES, BAKE (the request, REPLACE?, the report, the stamp and when it goes stale), offers, the project record.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as mockFeed from '@/test/unrealFeedMock';
import { goldenStatus, installUnrealHost, removeUnrealHost, TEST_TOKEN, type FakeUnrealHost } from '@/test/unrealHost';

vi.mock('./unrealFeed', () => ({
  startUnrealFeed: vi.fn(() => () => undefined),
  flushUnrealFeed: vi.fn((o?: { baked?: boolean }) => mockFeed.testFlushUnrealFeed(o)),
  unrealTransportState: vi.fn(),
}));
vi.mock('./lanesFeedSource', () => ({
  currentLanesFeed: vi.fn((id: string | null, o?: { kind?: 'keys' | 'baked' | 'raw' }) => mockFeed.testCurrentLanesFeed(id, o)),
  moodsBodyFor: vi.fn(),
}));

import { clearLog, logEntries } from '@/log/log';
import { setUnrealBridgePrefs, usePrefs } from '@/persist/prefs';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { useApp } from '@/store/app';
import { defaultSettings, useSettings } from '@/settings/settings';
import { allSongData, E, renameSongData, setActiveSong, songDataFor } from './state';
import { bumpKeyframes } from './keyframes';
import { undo, undoDepth } from './notes';
import { useMoods } from './moods';
import { useTransport } from './clock';
import { useProject } from './projectStore';
import { loadProject, PROJECT_SCHEMA, serializeProject, type ProjectFile } from './project';
import type { Analysis } from './analysis';
import { normalizeInspect, unrealPickKey, type UnrealBakeStamp } from './unrealBridge';
import { refreshUnrealInterfaces, refreshUnrealStatus, resetUnrealLinkForTest, startUnrealBridge, useUnrealLink } from './unrealLink';
import { startUnrealFeed } from './unrealFeed';
import {
  answerUnrealConfirm, askNewUnrealToken, bakeUnreal, bootUnrealBridge, cancelUnrealBake, copyUnrealToken, createUnrealLanes, inspectUnreal, openInUnreal, prefillUnrealNetwork,
  refreshUnrealNetworks, resetUnrealStoreForTest, setPickedUnrealRange, setUnrealAssetName, setUnrealBakeSettings, setUnrealBridgeNet, setUnrealBridgeOn, setUnrealTokenText, showUnrealToken,
  startUnrealLive, stopUnrealLive, togglePickedUnreal, unrealBakeBlocked, unrealBakedSongs, unrealMissingLanes, unrealStatusForMcp, useUnreal,
} from './unrealStore';

function fakeAnalysis(): Analysis {
  const n = 600;
  const flat = new Float32Array(n).fill(0.5);
  const C = { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat };
  return { dur: 20, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 40 } as unknown as Analysis;
}
const FP = { sha256: 'ab'.repeat(32), size: 1234, durationSec: 20 };

function addSong(name: string, o: Partial<Parameters<ReturnType<typeof useApp.getState>['addSong']>[0]> = {}): string {
  const i = useApp.getState().addSong({ name, dur: 20, bpm: 120, nEv: 0, source: `C:\\Music\\${name.toLowerCase()}.wav`, fingerprint: { ...FP, sha256: `${name.length}`.padEnd(64, 'c') }, ...o });
  const id = useApp.getState().songs[i].id;
  const d = songDataFor(id);
  d.analysis = fakeAnalysis();
  d.kfTracks = [
    { id: 'kt1', name: 'Cube 8 › Location Z [0..300]', addr: '', color: '#fff', smooth: false, keys: [[0, 0.2, 'linear'], [8, 0.9, 'linear']] },
    { id: 'kt2', name: 'Beam', addr: '', color: '#fff', smooth: true, keys: [[0, 0.5]] },
  ];
  d.paramGroups = [];
  return id;
}

const INSPECT = {
  ok: true, project: 'Poptober', level: '/Game/Maps/Main', levelVersion: '7', truncated: false, propertiesListed: 6, propertiesMatching: 6,
  actors: [
    { name: 'SM_Cube8', label: 'Cube 8', class: 'StaticMeshActor', path: '/Game/Maps/Main.SM_Cube8', mobility: 'Movable', hidden: false, components: [
      { name: 'StaticMeshComponent0', class: 'StaticMeshComponent', root: true, properties: [
        { name: 'Location Z', path: 'RelativeLocation.Z', type: 'float', value: 120, lo: null, hi: null, suggested: [0, 300], integer: false, keyable: true, units: 'cm', ambiguous: false, note: '' },
        { name: 'Location X', path: 'RelativeLocation.X', type: 'float', value: 50, lo: -400, hi: 400, suggested: null, integer: false, keyable: true, units: 'cm', ambiguous: false, note: '' },
      ] }] },
    { name: 'Hall_2', label: 'Hall', class: 'Actor', path: '/Game/Maps/Main.Hall_2', mobility: 'Movable', hidden: false, components: [
      { name: 'SpotLight0', class: 'SpotLightComponent', root: false, properties: [{ name: 'Intensity', type: 'float', value: 4, ambiguous: true }] },
      { name: 'SpotLight1', class: 'SpotLightComponent', root: false, properties: [{ name: 'Intensity', type: 'float', value: 2, ambiguous: true }] },
    ] },
    { name: 'Cube_9', label: 'Cube/9', class: 'StaticMeshActor', path: '/Game/Maps/Main.Cube_9', mobility: 'Movable', hidden: false, components: [
      { name: 'Root', class: 'SceneComponent', root: true, properties: [{ name: 'Location Z', type: 'float', value: 1 }] }] },
    { name: 'Lamp', label: 'Lamp', class: 'Actor', path: '/Game/Maps/Main.Lamp', mobility: 'Static', hidden: false, components: [
      { name: 'Root', class: 'SceneComponent', root: true, properties: [{ name: 'Mode', type: 'enum', value: 'Fast' }] }] },
  ],
};

const flush = () => new Promise((r) => setTimeout(r, 0));
const lines = () => logEntries().map((e) => `${e.level}: ${e.msg}`);
const unrealLines = () => logEntries().filter((e) => e.src === 'unreal').map((e) => e.msg);
let host: FakeUnrealHost;
let songId = '';

/** Pairs STAGE-PC and gives the store the active song's bindings: kt1 bound (ok), kt2 a lane that names no actor. */
async function paired(rows: Record<string, unknown>[] = [{ laneId: 'kt1', lane: 'Cube 8 › Location Z [0..300]', target: 'Cube 8 › StaticMeshComponent0 › RelativeLocation.Z', actor: 'Cube 8', component: null, property: 'Location Z', lo: 0, hi: 300, rangeFrom: 'name', status: 'ok', value: 60 }]) {
  host = installUnrealHost({ running: true });
  setUnrealBridgePrefs({ on: true, iface: '192.168.1.5', ifaceName: 'Ethernet 2' });
  bootUnrealBridge();
  await startUnrealBridge();
  host.bindings({ v: 1, type: 'bindings', rev: 1, song: songId, lanesVersion: 'k1', rows });
  await refreshUnrealStatus();
  await vi.waitFor(() => expect(useUnreal.getState().bindings?.rows.length).toBe(rows.length));
}

beforeEach(() => {
  resetUnrealLinkForTest();
  try { localStorage.removeItem('strukture-unreal-v1'); } catch { /* none */ }
  resetUnrealStoreForTest();
  removeUnrealHost();
  setFileStore(new MemoryFileStore());
  usePrefs.setState({ unrealBridge: { on: false, iface: '', ifaceName: '', port: 47930, beacon: true, allowRouted: false }, home: '/Users/test/Documents/StruKture' });
  useSettings.setState({ set: defaultSettings() });
  useTransport.setState({ playing: false });
  useMoods.setState({ moods: [] });
  useProject.setState({ name: '' });
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0 });
  songId = addSong('Glow');
  setActiveSong(songId);
  clearLog();
});
afterEach(() => { resetUnrealLinkForTest(); removeUnrealHost(); vi.unstubAllGlobals(); });

describe('start, the switch and the network', () => {
  it('starts with the prefs as the native config, TEST LIVE off from startup', async () => {
    host = installUnrealHost();
    useProject.setState({ name: 'Poptober' });
    setUnrealBridgePrefs({ iface: '192.168.1.5', ifaceName: 'Ethernet 2', port: 50010, allowRouted: true, beacon: false });
    await setUnrealBridgeOn(true);
    const start = host.calls.find((c) => c[0] === 'unrealBridgeStart')!;
    expect(start[1][0]).toEqual({ port: 50010, interface: '192.168.1.5', interfaceName: 'Ethernet 2', beacon: false, allowRouted: true, project: 'Poptober', live: false, cause: 'startup' });
    expect(usePrefs.getState().unrealBridge.on).toBe(true);
    expect(useUnrealLink.getState().status?.running).toBe(true);
    expect(unrealLines()).toEqual(['UNREAL BRIDGE on — listening on Ethernet 2 192.168.1.5 and this computer, port 50010']);
    // the feed runs while the bridge listens (FEEDS-MCP's pusher)
    expect(vi.mocked(startUnrealFeed)).toHaveBeenCalled();
  });

  it('switched on with no network picked and no show adapter (every wired one has a gateway): it serves this computer only, says so, and is on', async () => {
    host = installUnrealHost();
    host.interfaces = [
      { name: 'Ethernet', address: '192.168.1.103', prefix: 24, broadcast: '192.168.1.255', kind: 'ethernet', gateway: '192.168.1.1', linkLocal: false, suggested: false },
    ];
    await setUnrealBridgeOn(true);
    expect(usePrefs.getState().unrealBridge).toMatchObject({ iface: '127.0.0.1', on: true });
    expect(host.calls.find((c) => c[0] === 'unrealBridgeStart')![1][0]).toMatchObject({ interface: '127.0.0.1' });
    expect(lines()).toContain('info: Settings › UNREAL BRIDGE — no wired show adapter without a gateway here, so the bridge serves THIS COMPUTER ONLY (an Unreal on this computer) — for Unreal on another computer, pick its network under Network');
  });

  it('the switch clicked again and again where the bridge cannot run is one LOG line counting the clicks', async () => {
    // no host: a browser (the switch's click is the one caller — nothing polls it)
    for (let i = 0; i < 5; i++) await setUnrealBridgeOn(true);
    expect(unrealLines()).toEqual(['Settings › UNREAL BRIDGE — The UNREAL BRIDGE runs in the StruKture desktop app. ×5']);
    expect(usePrefs.getState().unrealBridge.on).toBe(false);
  });

  it('switched on with no network picked and a show adapter here: it takes the suggested one', async () => {
    host = installUnrealHost();
    host.interfaces = [
      { name: 'Ethernet 2', address: '192.168.1.5', prefix: 24, broadcast: '192.168.1.255', kind: 'ethernet', gateway: '', linkLocal: false, suggested: true },
    ];
    await setUnrealBridgeOn(true);
    expect(usePrefs.getState().unrealBridge).toMatchObject({ iface: '192.168.1.5', on: true });
  });

  it('off: TEST LIVE off first (Unreal puts its actors back), then the bridge stops and the switch is off', async () => {
    await paired();
    await startUnrealLive();
    await setUnrealBridgeOn(false);
    const names = host.calledNames();
    expect(names.lastIndexOf('unrealBridgeSetLive')).toBeLessThan(names.lastIndexOf('unrealBridgeStop'));
    expect(host.calls.filter((c) => c[0] === 'unrealBridgeSetLive').at(-1)![1]).toEqual([false, 'operator']);
    expect(usePrefs.getState().unrealBridge.on).toBe(false);
    expect(useUnreal.getState().live).toBe(false);
  });

  it('refuses a port another part uses, and a network or port change while TEST LIVE plays', async () => {
    await paired();
    await setUnrealBridgeNet({ port: 47910 });
    expect(lines()).toContain('warn: Settings › UNREAL BRIDGE — port 47910 not taken: the NOTCH BRIDGE uses 47910');
    await setUnrealBridgeNet({ port: 47939 });
    expect(lines()).toContain("warn: Settings › UNREAL BRIDGE — port 47939 not taken: the bridge's beacon uses 47939");
    useUnreal.setState({ live: true });
    useTransport.setState({ playing: true });
    await setUnrealBridgeNet({ port: 50020 });
    await setUnrealBridgeNet({ iface: 'all' });
    expect(usePrefs.getState().unrealBridge).toMatchObject({ port: 47930, iface: '192.168.1.5' });
    expect(lines().filter((l) => l.includes('not changed while TEST LIVE plays'))).toHaveLength(2);
    // the beacon is a reconfigure: it may change
    await setUnrealBridgeNet({ beacon: false });
    expect(usePrefs.getState().unrealBridge.beacon).toBe(false);
    useTransport.setState({ playing: false });
    await setUnrealBridgeNet({ port: 50020 });
    expect(usePrefs.getState().unrealBridge.port).toBe(50020);
    expect(host.calls.filter((c) => c[0] === 'unrealBridgeStart').at(-1)![1][0]).toMatchObject({ port: 50020, live: true, cause: 'bridge' });
  });

  it('a saved port the BLENDER BRIDGE has now goes back to 47930, and the LOG says so', () => {
    host = installUnrealHost();
    setUnrealBridgePrefs({ port: 47980 });
    bootUnrealBridge();
    expect(usePrefs.getState().unrealBridge.port).toBe(47930);
    expect(lines().filter((l) => l.startsWith('warn: UNREAL BRIDGE — its saved port 47980 cannot be its own (the BLENDER BRIDGE uses 47980 and 47989)'))).toHaveLength(1);
  });

  it('a start that fails at boot (the adapter not up yet) is tried again every 5 s while the switch is on — one LOG line ×N — until it listens', async () => {
    host = installUnrealHost();
    const NOT_UP = 'UNREAL BRIDGE could not start — the network adapter Ethernet 2 (192.168.1.5) is not up. Plug it in, or choose another network in Settings › UNREAL BRIDGE.';
    host.failStart = { code: 'interface-missing', text: NOT_UP };
    setUnrealBridgePrefs({ on: true, iface: '192.168.1.5', ifaceName: 'Ethernet 2' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      bootUnrealBridge();
      await vi.advanceTimersByTimeAsync(10);
      const starts = () => host.calls.filter((c) => c[0] === 'unrealBridgeStart').length;
      expect(starts()).toBe(1);
      expect(useUnrealLink.getState().status).toMatchObject({ running: false, errorCode: 'interface-missing' });
      // over MCP too
      expect(unrealStatusForMcp().bridge).toMatchObject({ running: false, errorCode: 'interface-missing', retrying: true });
      await vi.advanceTimersByTimeAsync(5000);
      expect(starts()).toBe(2);
      await vi.advanceTimersByTimeAsync(5000);
      expect(starts()).toBe(3);
      // every try is in the LOG, as one line that counts them
      expect(unrealLines().filter((l) => l.startsWith('UNREAL BRIDGE could not start'))).toEqual([`${NOT_UP} ×3`]);
      // the cable goes in: the next try listens, and the tries stop
      host.failStart = null;
      await vi.advanceTimersByTimeAsync(5000);
      expect(starts()).toBe(4);
      expect(useUnrealLink.getState().status?.running).toBe(true);
      expect(unrealLines()).toContain('UNREAL BRIDGE on — listening on Ethernet 2 192.168.1.5 and this computer, port 47930');
      expect(unrealStatusForMcp().bridge).toMatchObject({ running: true, retrying: false });
      await vi.advanceTimersByTimeAsync(20000);
      expect(starts()).toBe(4);
    } finally { vi.useRealTimers(); }
  });

  it('never tries again with the switch off, or after a failure only the operator can fix (no network, the beacon\'s port)', async () => {
    host = installUnrealHost();
    host.failStart = { code: 'port-in-use', text: 'UNREAL BRIDGE could not start — port 47930 is already in use on this computer (another StruKture, or another program).' };
    setUnrealBridgePrefs({ on: true, iface: '192.168.1.5', ifaceName: 'Ethernet 2' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      bootUnrealBridge();
      await vi.advanceTimersByTimeAsync(10);
      const starts = () => host.calls.filter((c) => c[0] === 'unrealBridgeStart').length;
      await vi.advanceTimersByTimeAsync(5000);
      expect(starts()).toBe(2);
      setUnrealBridgePrefs({ on: false });
      await vi.advanceTimersByTimeAsync(15000);
      expect(starts()).toBe(2);
      setUnrealBridgePrefs({ on: true });
      host.failStart = { code: 'port-reserved', text: 'UNREAL BRIDGE could not start — port 47939 is the bridge beacon\'s.' };
      await refreshUnrealNetworks();                                                // ↻ REFRESH NETWORKS: tried now
      expect(starts()).toBe(3);
      await vi.advanceTimersByTimeAsync(15000);
      expect(starts()).toBe(3);
    } finally { vi.useRealTimers(); }
  });

  it('↻ REFRESH NETWORKS starts a bridge that does not listen now (the same network picked again changes nothing: a select never fires for it)', async () => {
    host = installUnrealHost();
    host.failStart = { code: 'interface-missing', text: 'UNREAL BRIDGE could not start — the network adapter Ethernet 2 (192.168.1.5) is not up.' };
    setUnrealBridgePrefs({ on: true, iface: '192.168.1.5', ifaceName: 'Ethernet 2' });
    await startUnrealBridge();
    const starts = () => host.calls.filter((c) => c[0] === 'unrealBridgeStart').length;
    host.failStart = null;
    await setUnrealBridgeNet({ iface: '192.168.1.5' });
    expect(starts()).toBe(1);
    // the cable is in: REFRESH NETWORKS lists the adapters and tries now; the host's line says it listens
    host.interfaces = [{ name: 'Ethernet 2', address: '192.168.1.5', prefix: 24, broadcast: '192.168.1.255', kind: 'ethernet', gateway: '', linkLocal: false, suggested: true }];
    await refreshUnrealNetworks();
    expect(starts()).toBe(2);
    expect(useUnrealLink.getState()).toMatchObject({ status: { running: true }, interfaces: host.interfaces });
    expect(unrealLines()).toContain('UNREAL BRIDGE on — listening on Ethernet 2 192.168.1.5 and this computer, port 47930');
    // listening, or the switch off: it only lists the adapters
    await refreshUnrealNetworks();
    setUnrealBridgePrefs({ on: false });
    await refreshUnrealNetworks();
    expect(starts()).toBe(2);
  });

  it('switched off while its stop is under way: a 5 s try due meanwhile never starts the bridge behind the switch', async () => {
    host = installUnrealHost();
    host.failStart = { code: 'interface-missing', text: 'UNREAL BRIDGE could not start — the network adapter Ethernet 2 (192.168.1.5) is not up.' };
    setUnrealBridgePrefs({ on: true, iface: '192.168.1.5', ifaceName: 'Ethernet 2' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      bootUnrealBridge();
      await vi.advanceTimersByTimeAsync(4990);                                     // the next try is due in 10 ms
      const starts = () => host.calls.filter((c) => c[0] === 'unrealBridgeStart').length;
      expect(starts()).toBe(1);
      host.failStart = null;                                                        // the cable goes in meanwhile
      // the host stops at once, its answer takes a while to come back
      const backend = window.__JUCE__!.backend as { invoke: (name: string, args: unknown[]) => unknown };
      const answer = backend.invoke;
      backend.invoke = (name, args) => {
        const r = answer(name, args);
        return name === 'unrealBridgeStop' ? new Promise((res) => setTimeout(() => res(r), 200)) : r;
      };
      const off = setUnrealBridgeOn(false);
      expect(usePrefs.getState().unrealBridge.on).toBe(false);                      // the switch reads off at once
      await vi.advanceTimersByTimeAsync(300);
      await off;
      await vi.advanceTimersByTimeAsync(15000);
      expect(starts()).toBe(1);
      expect(useUnrealLink.getState().status?.running).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('an adapter the host found by its name at a new address is written back, so a later Beacon toggle reconfigures instead of restarting', async () => {
    host = installUnrealHost();
    host.rebindTo = '192.168.1.9';
    setUnrealBridgePrefs({ on: true, iface: '192.168.1.5', ifaceName: 'Ethernet 2' });
    await startUnrealBridge();
    expect(useUnrealLink.getState().status).toMatchObject({ running: true, interface: '192.168.1.9' });
    expect(usePrefs.getState().unrealBridge).toMatchObject({ iface: '192.168.1.9', ifaceName: 'Ethernet 2' });
    const session = useUnrealLink.getState().status!.session;
    await setUnrealBridgeNet({ beacon: false });
    expect(host.calls.filter((c) => c[0] === 'unrealBridgeStart').at(-1)![1][0]).toMatchObject({ interface: '192.168.1.9', beacon: false });
    expect(useUnrealLink.getState().status?.session).toBe(session);
    expect(unrealLines().filter((l) => l.startsWith('UNREAL BRIDGE on'))).toHaveLength(1);
  });

  it('prefills the suggested adapter once, and says so', async () => {
    host = installUnrealHost();
    host.interfaces = [
      { name: 'Wi-Fi', address: '10.0.0.3', prefix: 24, broadcast: '10.0.0.255', kind: 'wifi', gateway: '10.0.0.1', linkLocal: false, suggested: false },
      { name: 'Ethernet 2', address: '192.168.1.5', prefix: 24, broadcast: '192.168.1.255', kind: 'ethernet', gateway: '', linkLocal: false, suggested: true },
    ];
    prefillUnrealNetwork(await refreshUnrealInterfaces());
    expect(usePrefs.getState().unrealBridge).toMatchObject({ iface: '192.168.1.5', ifaceName: 'Ethernet 2' });
    expect(lines()).toContain('info: Settings › UNREAL BRIDGE — suggested the show network: Ethernet 2 192.168.1.5 (wired, no gateway) — change it under Network');
    setUnrealBridgePrefs({ iface: 'all' });
    prefillUnrealNetwork();
    expect(usePrefs.getState().unrealBridge.iface).toBe('all');
  });
});

describe('the host\'s events, the poll', () => {
  it('logs each event once under unreal; a repeated poll adds nothing; a ring that started again is read from its start', async () => {
    host = installUnrealHost({ running: true });
    host.event('warn', 'UNREAL BRIDGE — refused 192.168.1.30: wrong bridge token. Copy the token from Settings › UNREAL BRIDGE into StruKture Link.');
    await refreshUnrealStatus();
    host.event('info', 'UNREAL BRIDGE — 192.168.1.20 paired and drives the panel: "STAGE-PC" · Poptober');
    await refreshUnrealStatus();
    await refreshUnrealStatus();
    expect(unrealLines()).toEqual([
      'UNREAL BRIDGE — refused 192.168.1.30: wrong bridge token. Copy the token from Settings › UNREAL BRIDGE into StruKture Link.',
      'UNREAL BRIDGE — 192.168.1.20 paired and drives the panel: "STAGE-PC" · Poptober',
    ]);
    expect(logEntries().find((e) => e.msg.startsWith('UNREAL BRIDGE — refused'))?.level).toBe('warn');
    // StruKture's host started again under the page: its ring is new
    host = installUnrealHost({ running: true });
    host.event('info', 'UNREAL BRIDGE — made this computer\'s bridge token (Settings › UNREAL BRIDGE shows it)');
    await refreshUnrealStatus();
    await refreshUnrealStatus();
    expect(unrealLines().filter((l) => l.startsWith('UNREAL BRIDGE — made'))).toHaveLength(1);
  });

  it('says once how many events fell out of the ring while the window was hidden', async () => {
    host = installUnrealHost({ running: true });
    host.status.eventsDropped = 3;
    await refreshUnrealStatus();
    await refreshUnrealStatus();
    expect(lines().filter((l) => l.includes('were not kept'))).toEqual(['warn: 3 UNREAL BRIDGE events happened while the window was hidden and were not kept — the panel shows the state now']);
  });

  it('a new address of the adapter (the DHCP follow) is written back to the prefs quietly', async () => {
    host = installUnrealHost();
    setUnrealBridgePrefs({ on: true, iface: '192.168.1.5', ifaceName: 'Ethernet 2' });
    await startUnrealBridge();
    host.status.interface = '192.168.1.7';
    await refreshUnrealStatus();
    expect(usePrefs.getState().unrealBridge.iface).toBe('192.168.1.7');
  });

  it('the CLOCK line is the sync quality — the best round trip and the drift over the last minute — never the raw offset, which unreal_status keeps (P8)', async () => {
    await paired();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      // a real Unreal on this computer: FPlatformTime's 2^24 s base, re-paired (a new connection starts the drift over)
      const base = -16777216000;
      const at = (sec: number, offsetMs: number) => { vi.setSystemTime(1_800_000_000_000 + sec * 1000); host.status.primary = { ...host.status.primary!, id: 9, clock: { offsetMs, rttMs: 0.12, samples: 8 } }; return refreshUnrealStatus(); };
      await at(0, base);
      expect(unrealStatusForMcp().unreal).toMatchObject({ clock: { rttMs: 0.12, driftMs: null, offsetMs: base, line: 'CLOCK RTT 0.12 ms · drift measuring' } });
      await at(10, base + 0.1);
      await at(30, base - 0.2);
      await at(60, base + 0.05);
      expect(unrealStatusForMcp().unreal).toMatchObject({ clock: { rttMs: 0.12, driftMs: 0.3, driftOverSec: 60, offsetMs: base + 0.05, line: 'CLOCK RTT 0.12 ms · drift 0.30 ms in 60 s' } });
      // the minute moves on: the readings at 0 s and 10 s drop out
      await at(75, base + 0.05);
      expect((unrealStatusForMcp().unreal as { clock: { line: string } }).clock.line).toBe('CLOCK RTT 0.12 ms · drift 0.25 ms in 45 s');
      expect(JSON.stringify((unrealStatusForMcp().unreal as { clock: { line: string } }).clock.line)).not.toContain('16777216');
      // another pairing: measured afresh
      host.status.primary = { ...host.status.primary!, id: 10 };
      await refreshUnrealStatus();
      expect((unrealStatusForMcp().unreal as { clock: { line: string } }).clock.line).toBe('CLOCK RTT 0.12 ms · drift measuring');
    } finally { vi.useRealTimers(); }
  });

  it('StruKture stopped with TEST LIVE on last time: TEST LIVE AGAIN', async () => {
    host = installUnrealHost({ running: true });
    host.status.lastExit = 'unclean-live';
    bootUnrealBridge();
    await refreshUnrealStatus();
    await vi.waitFor(() => expect(useUnreal.getState().liveAgain).toBe(true));
    expect(useUnreal.getState().live).toBe(false);
  });
});

describe('the token', () => {
  it('never reaches the LOG — COPY, SHOW, SET and NEW TOKEN included', async () => {
    let clip = '';
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (t: string) => { clip = t; } } });
    await paired();
    await copyUnrealToken();
    expect(clip).toBe(TEST_TOKEN);
    expect(host.lockoutsCleared).toBe(1);
    showUnrealToken();
    expect(useUnreal.getState().tokenShownUntil).toBeGreaterThan(Date.now() + 9000);
    expect(host.lockoutsCleared).toBe(2);
    await setUnrealTokenText('hello');
    await setUnrealTokenText('abcd efgh 2345 6789 jkmn');
    await askNewUnrealToken();
    await askNewUnrealToken();
    await refreshUnrealStatus();
    const all = logEntries().map((e) => `${e.msg} ${JSON.stringify(e.detail ?? '')}`).join('\n');
    for (const t of [TEST_TOKEN, TEST_TOKEN.replace(/-/g, ''), 'ABCD-EFGH-2345-6789-JKMN', 'ABCDEFGH23456789JKMN', 'NEWT-0KEN-2345-6789-ABCD', 'NEWT0KEN23456789ABCD']) expect(all).not.toContain(t);
    expect(lines()).toContain('info: Bridge token copied to the clipboard — paste it into StruKture Link on the Unreal computer');
    expect(lines()).toContain('info: Settings › UNREAL BRIDGE — the bridge token is shown for 10 s');
  });

  it('without a clipboard, COPY TOKEN says to show and type it', async () => {
    vi.stubGlobal('navigator', { ...navigator, clipboard: undefined });
    await paired();
    await copyUnrealToken();
    expect(lines()).toContain('warn: the clipboard is not available — press SHOW TOKEN and type it into StruKture Link');
  });

  it('NEW TOKEN asks first: only a second click within 4 s makes it', async () => {
    await paired();
    await askNewUnrealToken();
    expect(host.calledNames()).not.toContain('unrealBridgeNewToken');
    expect(useUnreal.getState().tokenConfirmUntil).toBeGreaterThan(Date.now());
    await askNewUnrealToken();
    expect(host.calledNames()).toContain('unrealBridgeNewToken');
    expect(useUnreal.getState().tokenConfirmUntil).toBe(0);
    useUnreal.setState({ tokenConfirmUntil: Date.now() - 1 });                 // the 4 s ran out: a click asks again
    await askNewUnrealToken();
    expect(host.calledNames().filter((n) => n === 'unrealBridgeNewToken')).toHaveLength(1);
    // while TEST LIVE plays: refused
    useUnreal.setState({ live: true, tokenConfirmUntil: Date.now() + 4000 });
    useTransport.setState({ playing: true });
    await askNewUnrealToken();
    expect(host.calledNames().filter((n) => n === 'unrealBridgeNewToken')).toHaveLength(1);
    expect(lines().some((l) => l.includes('no new token while TEST LIVE plays'))).toBe(true);
  });

  it('SET TOKEN refuses what is not a token, and refuses while TEST LIVE plays', async () => {
    await paired();
    await setUnrealTokenText('not-a-token');
    expect(host.calledNames()).not.toContain('unrealBridgeSetToken');
    expect(lines()).toContain('warn: Settings › UNREAL BRIDGE — that is not a bridge token (20 letters and digits, like 7K3Q-9XWM-2PDA-H4TN-ZB8R)');
    useUnreal.setState({ live: true });
    useTransport.setState({ playing: true });
    await setUnrealTokenText('ABCD-EFGH-2345-6789-JKMN');
    expect(host.calledNames()).not.toContain('unrealBridgeSetToken');
    useTransport.setState({ playing: false });
    await setUnrealTokenText('abcd-efgh-2345-6789-jkmn');
    expect(host.calls.find((c) => c[0] === 'unrealBridgeSetToken')![1]).toEqual(['ABCDEFGH23456789JKMN']);
  });
});

describe('TEST LIVE', () => {
  it('refuses off, not listening, in a browser; on and off are the operator\'s', async () => {
    await expect(startUnrealLive()).rejects.toThrow('The UNREAL BRIDGE runs in the StruKture desktop app.');
    host = installUnrealHost();
    await expect(startUnrealLive()).rejects.toThrow('Switch the bridge on in Settings › UNREAL BRIDGE first — it listens on the network.');
    setUnrealBridgePrefs({ on: true, iface: '192.168.1.5' });
    await refreshUnrealStatus();
    await expect(startUnrealLive()).rejects.toThrow('The bridge is not listening — Settings › UNREAL BRIDGE says why.');
    await startUnrealBridge();
    host.status.primary = goldenStatus().primary;                              // STAGE-PC pairs
    await refreshUnrealStatus();
    await startUnrealLive();
    expect(host.calls.find((c) => c[0] === 'unrealBridgeSetLive')![1]).toEqual([true, 'operator']);
    expect(lines()).toContain('info: TEST LIVE on — "STAGE-PC" follows the playhead and plays the lanes of Glow');
    await stopUnrealLive();
    expect(host.calls.filter((c) => c[0] === 'unrealBridgeSetLive').at(-1)![1]).toEqual([false, 'operator']);
    expect(lines()).toContain('info: TEST LIVE off — Unreal lets go and puts back the actors it moved');
  });

  it('with no Unreal paired yet it says it waits', async () => {
    host = installUnrealHost({ running: true, primary: false });
    setUnrealBridgePrefs({ on: true, iface: '192.168.1.5' });
    await refreshUnrealStatus();
    await startUnrealLive();
    expect(lines()).toContain('info: TEST LIVE on — waiting for Unreal: none drives the panel yet (Settings › UNREAL BRIDGE has the token)');
  });

  it('an Unreal that follows but applies none of the lanes for over 3 s is one LOG warning a stretch, and a line once it applies them again; unreal_status says it', async () => {
    await paired();
    await startUnrealLive();
    const idleLines = () => unrealLines().filter((l) => l.startsWith('TEST LIVE — "STAGE-PC"'));
    host.status.primary = { ...host.status.primary!, live: false, appliedAgoMs: 9000 };
    await refreshUnrealStatus();
    // TEST LIVE went on a moment ago: a hello from before it says nothing yet
    expect(idleLines()).toEqual([]);
    useUnreal.setState({ liveAt: Date.now() - 60000 });
    await refreshUnrealStatus();
    await refreshUnrealStatus();
    expect(idleLines()).toEqual(['TEST LIVE — "STAGE-PC" follows but applies none of the lanes: StruKture Link holds its pose — look at it in Unreal']);
    expect(unrealStatusForMcp().live).toMatchObject({ line: 'STAGE-PC · applies none of the lanes for 9 s — StruKture Link holds its pose — look at it in Unreal', tone: 'bad' });
    host.status.primary = { ...host.status.primary!, live: true, appliedAgoMs: 16 };
    await refreshUnrealStatus();
    expect(idleLines()).toEqual([
      'TEST LIVE — "STAGE-PC" follows but applies none of the lanes: StruKture Link holds its pose — look at it in Unreal',
      'TEST LIVE — "STAGE-PC" applies the lanes again',
    ]);
    // Follow off is the host's own line ("stopped following"), never this one
    host.status.primary = { ...host.status.primary!, live: false, following: false, appliedAgoMs: 9000 };
    await refreshUnrealStatus();
    expect(idleLines()).toHaveLength(2);
  });
});

describe('RE-READ and CREATE LANES', () => {
  it('RE-READ asks Unreal, takes its level and says what it found', async () => {
    await paired();
    const p = inspectUnreal();
    await vi.waitFor(() => expect(host.sent.length).toBe(1));
    expect(host.sent[0]).toMatchObject({ type: 'inspectRequest', body: { filter: '', maxProperties: 2000 } });
    await vi.waitFor(() => expect(useUnreal.getState().inspecting).toBe(host.sent[0].id));
    host.inspect(host.sent[0].id, INSPECT);
    await refreshUnrealStatus();
    const r = await p;
    expect(r.actors.map((a) => a.label)).toEqual(['Cube 8', 'Hall', 'Cube/9', 'Lamp']);
    expect(useUnreal.getState().inspecting).toBeNull();
    expect(lines()).toContain('info: RE-READ — Poptober › /Game/Maps/Main: 4 actors, 6 keyable properties');
  });

  it('RE-READ that Unreal never answers says so and logs nothing of its own (the host did)', async () => {
    await paired();
    const p = inspectUnreal();
    await vi.waitFor(() => expect(host.sent.length).toBe(1));
    host.settle(host.sent[0].id, 'failed', { code: 'timeout' });
    await refreshUnrealStatus();
    await expect(p).rejects.toThrow('Unreal did not answer RE-READ in 20 s — is StruKture Link running in the editor?');
    expect(unrealLines().some((l) => l.startsWith('RE-READ'))).toBe(false);
  });

  it('a RE-READ held 30 s behind a BAKE\'s body still going out waits on the host: its answer then lands (X1)', async () => {
    await paired();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const p = inspectUnreal();
      await vi.advanceTimersByTimeAsync(10);
      expect(host.sent.map((s) => s.type)).toEqual(['inspectRequest']);
      // the host keeps it "sent" (held, or out and inside its own 20 s): the page never says "did not answer" of it
      await vi.advanceTimersByTimeAsync(30000);
      expect(useUnreal.getState()).toMatchObject({ inspecting: host.sent[0].id, error: '' });
      host.inspect(host.sent[0].id, INSPECT);
      await refreshUnrealStatus();
      await vi.advanceTimersByTimeAsync(10);
      expect((await p).actors).toHaveLength(4);
      expect(useUnreal.getState()).toMatchObject({ inspecting: null, error: '' });
      expect(lines()).toContain('info: RE-READ — Poptober › /Game/Maps/Main: 4 actors, 6 keyable properties');
    } finally { vi.useRealTimers(); }
  });

  it('CREATE LANES: one lane each, one undo step, the skips with their exact why, the ids into the song\'s record', () => {
    E.kfTracks.splice(0, E.kfTracks.length, { id: 'kt2', name: 'Beam', addr: '', color: '#fff', smooth: true, keys: [[0, 0.5]] });
    useUnreal.setState({ inspect: normalizeInspect(INSPECT, Date.now()) });
    const a = useUnreal.getState().inspect!.actors;
    const depth = undoDepth();
    const r = createUnrealLanes([
      { actor: a[0], prop: a[0].properties[0] },
      { actor: a[1], prop: a[1].properties[0], lo: 0, hi: 8 },
      { actor: a[2], prop: a[2].properties[0] },
      { actor: a[3], prop: a[3].properties[0] },
    ]);
    expect(r.created.map((c) => c.name)).toEqual(['Cube 8 › Location Z [0..300]', 'Hall › SpotLight0 › Intensity [0..8]']);
    expect(r.skipped).toEqual([
      { name: 'Cube/9 › Location Z', why: 'the actor’s label does not read back from a lane name (rename it in Unreal’s Outliner — no › > :: or /)' },
      { name: 'Lamp › Mode', why: 'Unreal gave no number for it' },
    ]);
    expect(undoDepth()).toBe(depth + 1);
    const cube = E.kfTracks.find((t) => t.name.startsWith('Cube 8'))!;
    expect(cube.keys).toEqual([[0, 0.4, 'linear']]);
    expect(cube.smooth).toBe(false);
    expect(songDataFor(songId).unreal?.lanes).toEqual(r.created.map((c) => c.id));
    expect(lines()).toContain('info: CREATE LANES — 2 lanes: Cube 8 › Location Z [0..300], Hall › SpotLight0 › Intensity [0..8]');
    expect(lines()).toContain('info: CREATE LANES — skipped Lamp › Mode: Unreal gave no number for it');
    // the name a lane has; a property a lane drives already
    const again = createUnrealLanes([{ actor: a[0], prop: a[0].properties[0] }, { actor: a[0], prop: a[0].properties[0], lo: 0, hi: 1 }]);
    expect(again.skipped.map((s) => s.why)).toEqual(['a lane of that name exists', 'a lane drives it already']);
    undo();
    expect(E.kfTracks.map((t) => t.name)).toEqual(['Beam']);
  });

  it('a RE-READ keeps the ticks and ranges of the properties the level still has (unreal_inspect is a read)', async () => {
    await paired();
    useUnreal.setState({ inspect: normalizeInspect(INSPECT, Date.now()) });
    const a = useUnreal.getState().inspect!.actors;
    togglePickedUnreal(a[0], a[0].properties[1], true);
    togglePickedUnreal(a[3], a[3].properties[0], true);
    setPickedUnrealRange(unrealPickKey(a[0], a[0].properties[1]), { lo: -100, hi: 100 });
    const p = inspectUnreal();
    await vi.waitFor(() => expect(host.sent.length).toBe(1));
    // the level read again: Lamp is gone, Cube 8 stays
    host.inspect(host.sent[0].id, { ...INSPECT, actors: INSPECT.actors.filter((x) => x.label !== 'Lamp') });
    await refreshUnrealStatus();
    await p;
    expect(useUnreal.getState().picked).toEqual({ [unrealPickKey(a[0], a[0].properties[1])]: { lo: -100, hi: 100 } });
  });

  it('CREATE LANES needs a song', () => {
    setActiveSong(null);
    useUnreal.setState({ inspect: normalizeInspect(INSPECT, Date.now()) });
    expect(() => createUnrealLanes([])).toThrow('open a song first');
  });
});

describe('the bindings', () => {
  it('ok rows join the song\'s record; a lane of the record with no actor is missing, said once; a TEST CLIENT\'s never count', async () => {
    await paired([
      { laneId: 'kt1', lane: 'Cube 8 › Location Z [0..300]', target: 'x', actor: 'Cube 8', component: null, property: 'Location Z', lo: 0, hi: 300, rangeFrom: 'name', status: 'ok', value: 60 },
      { laneId: 'kt2', lane: 'Beam', target: '', actor: 'Beam', component: null, property: '', lo: 0, hi: 1, rangeFrom: 'default', status: 'no-actor', value: null },
    ]);
    expect(songDataFor(songId).unreal?.lanes).toEqual(['kt1']);
    expect(unrealMissingLanes()).toEqual([]);                                // kt2 was never bound: not UNREAL BRIDGE's lane
    host.bindings({ rev: 2, song: songId, rows: [{ laneId: 'kt1', lane: 'Cube 8 › Location Z [0..300]', actor: 'Cube 8', property: 'Location Z', status: 'no-actor' }] });
    await refreshUnrealStatus();
    await vi.waitFor(() => expect(unrealMissingLanes()).toEqual([{ id: 'kt1', name: 'Cube 8 › Location Z [0..300]' }]), { timeout: 2000 });
    await vi.waitFor(() => expect(lines()).toContain('warn: Unreal finds no actor for Cube 8 › Location Z [0..300] in its level'));
    host.status.primary!.fake = true;
    await refreshUnrealStatus();
    expect(unrealMissingLanes()).toEqual([]);
  });
});

const REPORT = (o: Record<string, unknown> = {}) => ({
  v: 1, type: 'bakeReport', ok: true, assetPath: '/Game/StruKture/StruKture_Glow', revision: '3', fps: [30, 1], frames: 600, startTimecode: '00:00:00:00', seconds: 1.2, moods: 'baked',
  audio: { included: true, assetPath: '/Game/StruKture/Audio/Glow', sha256: 'x' },
  lanes: [{ laneId: 'kt1', lane: 'Cube 8 › Location Z [0..300]', target: 'Cube 8 › RelativeLocation.Z', laneKeys: 2, unrealKeys: 3, maxError: 1e-8, atSec: 2, selfCheck: 'ok' }],
  skipped: [], selfCheck: { frames: 600, maxError: 1e-8, atSec: 2, passed: true, reference: 'keysMoodBaked' }, notes: ['PointLight1 is Static: set the light to Movable, or it will not animate'], ...o,
});

async function bakeTo(report: (id: string, lanesVersion: string) => Record<string, unknown>, o: Parameters<typeof bakeUnreal>[0] = {}) {
  const before = host.sent.length;
  const p = bakeUnreal(o);
  await vi.waitFor(() => expect(host.sent.length).toBe(before + 1));
  const sent = host.sent[before];
  host.bakeReport(sent.id, report(sent.id, String(sent.body.lanesVersion)));
  await refreshUnrealStatus();
  return { out: await p, sent };
}

describe('BAKE', () => {
  it('sends the exact request: the baked body\'s versions, the rate, START, the TC offset, the audio by its fingerprint', async () => {
    await paired();
    useApp.setState((s) => ({ songs: s.songs.map((x) => (x.id === songId ? { ...x, tcOffset: '01:00:00:00' } : x)) }));
    setUnrealBakeSettings({ fps: '29.97', startAt: 'timecode' });
    const { sent } = await bakeTo((_id, v) => REPORT({ lanesVersion: v }));
    const flushed = await mockFeed.testFlushUnrealFeed({ baked: true });
    expect(sent.type).toBe('bakeRequest');
    expect(sent.body).toEqual({
      song: { id: songId, name: 'Glow' }, lanesVersion: flushed.version, keysVersion: flushed.keysVersion, moodsVersion: flushed.moodsVersion, assetName: 'StruKture_Glow',
      fps: 30000 / 1001, fpsRational: [30000, 1001], dropFrame: false, startAt: 'timecode', tcOffset: '01:00:00:00', tcOffsetSec: 3600, includeAudio: true,
      audio: { sha256: '4'.padEnd(64, 'c'), size: 1234, name: 'glow.wav', ext: 'wav', channel: 'stereo' }, replace: false, expect: null, tolerance: 1e-6, moods: 'baked',
    });
    expect(sent.body.lanesVersion).toMatch(/^v/);
    expect(sent.body.keysVersion).toMatch(/^k/);
    expect(lines()).toContain(`info: BAKE asked — StruKture_Glow at 29.97 fps (30000/1001), starting at 01:00:00:00, with the song's audio, lanes ${flushed.version}`);
    expect(host.offers).toEqual([{ song: songId, path: 'C:\\Music\\glow.wav', sha256: '4'.padEnd(64, 'c'), size: 1234, name: 'glow.wav' }]);
  });

  it('a good report: the stamp on the song, its lines in the LOG, Unreal\'s notes as warnings', async () => {
    await paired();
    const { out, sent } = await bakeTo((_id, v) => REPORT({ lanesVersion: v }));
    expect(out.kind).toBe('report');
    const stamp = songDataFor(songId).unreal!.bake!;
    expect(stamp).toMatchObject({ assetPath: '/Game/StruKture/StruKture_Glow', revision: '3', lanes: ['kt1'], lanesVersion: sent.body.lanesVersion, fpsChoice: 'project', startAt: 'song', fps: { num: 30, den: 1, label: '30' }, audio: true, frames: 600, gapToPlayback: 0 });
    expect(stamp.keysVersion).toMatch(/^b[0-9a-f]{8}$/);
    expect(stamp.lanesKey).toMatch(/^l[0-9a-f]{8}$/);
    expect(useProject.getState().dirty).toBe(true);
    const ls = lines();
    expect(ls).toContain("info: BAKE — /Game/StruKture/StruKture_Glow — 1 lane baked as 3 keys at 30 fps, starting 00:00:00:00; Unreal's self-check against the mood-baked keys: worst under 0.0001 % over 600 frames — passed; the moods that are up included");
    expect(ls).toContain('info:   against what StruKture plays: the same (no mood clamps inside a segment)');
    expect(ls).toContain('info:   Cube 8 › Location Z [0..300]: 2 → 3 keys, worst under 0.0001 %');
    expect(ls).toContain('warn:   Unreal: PointLight1 is Static: set the light to Movable, or it will not animate');
    expect(useUnreal.getState().reports[songId]).toMatchObject({ ok: true, notes: ['PointLight1 is Static: set the light to Movable, or it will not animate'] });
    expect(unrealBakedSongs([songId])).toEqual([{ songId, stale: false, at: expect.stringMatching(/^\d\d:\d\d$/), bakedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) }]);
  });

  it('exists → REPLACE? with the asset\'s song and time; REPLACE asks again with a new id, replace and expect; KEEP IT bakes nothing', async () => {
    await paired();
    const existing = { songId: 'song_intro', songName: 'Intro', project: 'Poptober', bakedAt: new Date().toISOString(), lanesVersion: 'v9', editedInSequencer: true, revision: '3' };
    const { out, sent } = await bakeTo(() => ({ ok: false, code: 'exists', assetPath: '/Game/StruKture/StruKture_Glow', existing, message: 'exists' }));
    expect(out).toEqual({ kind: 'confirm', assetPath: '/Game/StruKture/StruKture_Glow' });
    expect(useUnreal.getState().confirm).toMatchObject({ assetPath: '/Game/StruKture/StruKture_Glow', existing: { songName: 'Intro', revision: '3', editedInSequencer: true } });
    expect(lines().some((l) => /^info: BAKE — \/Game\/StruKture\/StruKture_Glow exists in Unreal \(it holds Intro from Poptober, baked \d\d:\d\d, edited in Sequencer since\): REPLACE or KEEP IT$/.test(l))).toBe(true);
    expect(songDataFor(songId).unreal?.bake).toBeUndefined();
    const again = answerUnrealConfirm(true);
    await vi.waitFor(() => expect(host.sent.length).toBe(2));
    const second = host.sent[1];
    expect(second.id).not.toBe(sent.id);
    expect(second.body).toMatchObject({ replace: true, expect: { assetPath: '/Game/StruKture/StruKture_Glow', revision: '3' } });
    host.bakeReport(second.id, REPORT({ lanesVersion: second.body.lanesVersion }));
    await refreshUnrealStatus();
    expect((await again)?.kind).toBe('report');
    // KEEP IT
    await bakeTo(() => ({ ok: false, code: 'exists', assetPath: '/Game/StruKture/StruKture_Glow', existing }));
    await answerUnrealConfirm(false);
    expect(lines()).toContain('info: BAKE — kept /Game/StruKture/StruKture_Glow; nothing baked');
    expect(host.sent).toHaveLength(3);
  });

  it('REPLACE? is about one song: a song change drops it (said in the LOG); answered for another song or another ASSET it bakes nothing', async () => {
    await paired();
    const other = addSong('Second');
    const existing = { songId: songId, songName: 'Glow', project: 'Poptober', bakedAt: new Date().toISOString(), lanesVersion: 'v9', editedInSequencer: false, revision: '1' };
    await bakeTo(() => ({ ok: false, code: 'exists', assetPath: '/Game/StruKture/StruKture_Glow', existing }));
    expect(useUnreal.getState().confirm?.run.songId).toBe(songId);
    setActiveSong(other);
    expect(useUnreal.getState().confirm).toBeNull();
    expect(lines()).toContain('info: BAKE — REPLACE? for /Game/StruKture/StruKture_Glow dropped: the active song changed; nothing baked (BAKE Glow again to replace it)');
    // a question left from before (set straight into the store): REPLACE refuses for the song now active
    setActiveSong(songId);
    await bakeTo(() => ({ ok: false, code: 'exists', assetPath: '/Game/StruKture/StruKture_Glow', existing }));
    const c = useUnreal.getState().confirm!;
    setActiveSong(other);
    useUnreal.setState({ confirm: c });
    const n = host.sent.length;
    await expect(answerUnrealConfirm(true)).rejects.toThrow('BAKE — REPLACE? was about /Game/StruKture/StruKture_Glow (Glow); Second is the active song now, not Glow — nothing baked');
    expect(host.sent).toHaveLength(n);
    // the ASSET renamed since the question
    setActiveSong(songId);
    useUnreal.setState({ confirm: c });
    setUnrealAssetName('Glow_v2');
    await expect(answerUnrealConfirm(true)).rejects.toThrow('the ASSET name is Glow_v2 now, not StruKture_Glow — nothing baked');
    expect(host.sent).toHaveLength(n);
  });

  it('CANCEL: Unreal\'s ack ends the bake as cancelled — BAKE is free again at once, the LOG says so, no error', async () => {
    await paired();
    const p = bakeUnreal();
    await vi.waitFor(() => expect(host.sent.length).toBe(1));
    await vi.waitFor(() => expect(useUnreal.getState().bake?.id).toBe(host.sent[0].id));
    const c = cancelUnrealBake();
    await vi.waitFor(() => expect(host.sent.map((s) => s.type)).toEqual(['bakeRequest', 'bakeCancel']));
    await vi.waitFor(() => expect(lines()).toContain('info: BAKE — CANCEL asked for StruKture_Glow'));
    host.ack(host.sent[1].id, true);
    await refreshUnrealStatus();
    await c;
    const out = await p;
    expect(out.kind === 'report' && out.report).toMatchObject({ ok: false, lines: ['cancelled'] });
    expect(useUnreal.getState()).toMatchObject({ bake: null, error: '' });
    expect(lines()).toContain('info: BAKE — cancelled');
    expect(unrealBakeBlocked()).toBe('');
    // an Unreal with no bake running says so
    const q = bakeUnreal();
    q.catch(() => undefined);
    await vi.waitFor(() => expect(host.sent.length).toBe(3));
    await vi.waitFor(() => expect(useUnreal.getState().bake?.id).toBe(host.sent[2].id));
    const c2 = cancelUnrealBake();
    await vi.waitFor(() => expect(host.sent.length).toBe(4));
    host.ack(host.sent[3].id, false, 'no bake u3 is running');
    await refreshUnrealStatus();
    await c2;
    expect(lines()).toContain('warn: BAKE — Unreal did not cancel StruKture_Glow: no bake u3 is running');
  });

  it('a report of other lanes stamps stale with its warning; a TEST CLIENT\'s report is never stamped; a refusal is said', async () => {
    await paired();
    await bakeTo(() => REPORT({ lanesVersion: 'vOTHER' }));
    expect(lines().some((l) => l.startsWith('warn: BAKE — Unreal baked other lanes than StruKture sent (vOTHER instead of v'))).toBe(true);
    expect(songDataFor(songId).unreal!.bake!.keysVersion).toBe('');
    expect(unrealBakedSongs([songId])[0].stale).toBe('lanes');
    songDataFor(songId).unreal!.bake = undefined;
    host.status.primary!.fake = true;
    await refreshUnrealStatus();
    await bakeTo((_id, v) => REPORT({ lanesVersion: v }));
    expect(lines()).toContain('info: BAKE — a TEST CLIENT answered; nothing is stamped');
    expect(songDataFor(songId).unreal?.bake).toBeUndefined();
    host.status.primary!.fake = false;
    await refreshUnrealStatus();
    const r = await bakeTo(() => ({ ok: false, code: 'no-level', message: '' }));
    expect(r.out.kind === 'report' && r.out.report.ok).toBe(false);
    expect(lines()).toContain('warn: BAKE — Unreal refused: Unreal has no level open');
  });

  it('a song change while a bake runs cancels it', async () => {
    await paired();
    const other = addSong('Second');
    const p = bakeUnreal();
    p.catch(() => undefined);
    await vi.waitFor(() => expect(host.sent.length).toBe(1));
    setActiveSong(other);
    await vi.waitFor(() => expect(host.sent.map((s) => s.type)).toEqual(['bakeRequest', 'bakeCancel']));
    expect(host.sent[1].body).toEqual({ bake: host.sent[0].id });
    expect(lines()).toContain('info: BAKE — cancelled: the active song changed during the bake');
    host.bakeReport(host.sent[0].id, { ok: false, code: 'cancelled' });
    await refreshUnrealStatus();
    await p;
    expect(lines()).toContain('info: BAKE — cancelled');
  });

  it('REPLACE pressed while another song is being activated: its lanes never go under the first song\'s asset and expect — nothing is asked', async () => {
    await paired();
    const other = addSong('Second');
    const existing = { songId, songName: 'Glow', project: 'Poptober', bakedAt: new Date().toISOString(), lanesVersion: 'v9', editedInSequencer: true, revision: '1' };
    await bakeTo(() => ({ ok: false, code: 'exists', assetPath: '/Game/StruKture/StruKture_Glow', existing }));
    const n = host.sent.length;
    const again = answerUnrealConfirm(true);
    setActiveSong(other);                                   // Second's activation lands while REPLACE offers the audio and sends the lanes
    const text = "BAKE — nothing asked of Unreal: the active song changed while Glow's lanes were being sent (BAKE again for the song now active)";
    await expect(again).rejects.toThrow(text);
    expect(host.sent).toHaveLength(n);
    expect(lines()).toContain(`warn: ${text}`);
    expect(useUnreal.getState().bake).toBeNull();
  });

  it('a song activated while the bakeRequest goes out: the bake is cancelled at once', async () => {
    await paired();
    const other = addSong('Second');
    const backend = window.__JUCE__!.backend as { invoke: (name: string, args: unknown[]) => unknown };
    const answer = backend.invoke;
    backend.invoke = (name, args) => {
      const r = answer(name, args);
      // the host has queued it; Second is activated before its answer is back
      return name === 'unrealBridgeRequest' && args[0] === 'bakeRequest' ? Promise.resolve().then(() => { setActiveSong(other); return r; }) : r;
    };
    const p = bakeUnreal();
    await vi.waitFor(() => expect(host.sent.map((s) => s.type)).toEqual(['bakeRequest', 'bakeCancel']));
    expect(host.sent[0].body.song).toEqual({ id: songId, name: 'Glow' });
    expect(host.sent[1].body).toEqual({ bake: host.sent[0].id });
    expect(lines()).toContain('info: BAKE — cancelled: the active song changed during the bake');
    host.ack(host.sent[1].id, true);
    await refreshUnrealStatus();
    const out = await p;
    expect(out.kind === 'report' && out.report).toMatchObject({ ok: false, error: 'cancelled' });
  });

  it('while TEST LIVE plays: BAKE, RE-READ and OPEN IN UNREAL are refused', async () => {
    await paired();
    useUnreal.setState({ live: true });
    useTransport.setState({ playing: true });
    await expect(bakeUnreal()).rejects.toThrow('stop the transport first — a bake stalls Unreal for seconds');
    await expect(inspectUnreal()).rejects.toThrow('stop the transport first — reading the level stalls Unreal for a moment');
    await expect(openInUnreal('/Game/StruKture/X')).rejects.toThrow('stop the transport first — opening Sequencer takes over Unreal’s editor');
    expect(host.sent).toEqual([]);
  });

  it('refuses audio from a timecode-side song or a missing file; no bound lane; no Unreal', async () => {
    await paired();
    useApp.setState((s) => ({ songs: s.songs.map((x) => (x.id === songId ? { ...x, channel: 'left' as const } : x)) }));
    await expect(bakeUnreal()).rejects.toThrow('Glow carries timecode on its right side — Unreal would play it with the music: switch INCLUDE AUDIO off and import the music side in Unreal');
    useApp.setState((s) => ({ songs: s.songs.map((x) => (x.id === songId ? { ...x, channel: undefined, missing: true } : x)) }));
    await expect(bakeUnreal()).rejects.toThrow("Glow's audio file is missing — Relink audio… in its ⋯ menu first");
    useApp.setState((s) => ({ songs: s.songs.map((x) => (x.id === songId ? { ...x, missing: false } : x)) }));
    host.bindings({ rev: 9, song: songId, rows: [] });
    await refreshUnrealStatus();
    await vi.waitFor(() => expect(useUnreal.getState().bindings?.rows).toEqual([]), { timeout: 2000 });
    await expect(bakeUnreal()).rejects.toThrow('Unreal binds no lane of Glow — CREATE LANES, or name a lane "Actor › Property [lo..hi]"');
    host.status.primary = null;
    await refreshUnrealStatus();
    await expect(bakeUnreal()).rejects.toThrow('No Unreal drives the panel — connect StruKture Link first.');
  });

  it('the gap: a mood that clamps inside a segment of a baked lane is measured against playback', async () => {
    useMoods.setState({ moods: [{ id: 'm1', name: 'Chaos', color: '#f80', weight: 1, mods: { 'name:cube 8 › location z [0..300]': { gain: 2, offset: 0, invert: false } } }] });
    await paired();
    await bakeTo((_id, v) => REPORT({ lanesVersion: v }));
    const ls = lines();
    const gap = ls.find((l) => l.includes('against what StruKture plays'))!;
    expect(gap).toMatch(/^info: {3}against what StruKture plays: up to [\d.]+ % — the moods clamp in 1 lane, where the mood-baked keys are [\d.]+ % from playback$/);
    expect(songDataFor(songId).unreal!.bake!.gapToPlayback!).toBeGreaterThan(0);
    expect(songDataFor(songId).unreal!.bake!.moods).toEqual([{ name: 'Chaos', weight: 1 }]);
    expect(ls.some((l) => l.includes('BAKE asked') && l.includes('moods up: Chaos 100 %'))).toBe(true);
  });

  it('stale: a key edit on a baked lane, or TIMECODE at another rate; never a mood, never an unbaked lane', async () => {
    await paired();
    await bakeTo((_id, v) => REPORT({ lanesVersion: v }));
    expect(unrealBakedSongs([songId])[0].stale).toBe(false);
    useMoods.setState({ moods: [{ id: 'm1', name: 'Chaos', color: '#f80', weight: 0.8, mods: { 'name:cube 8 › location z [0..300]': { gain: 2, offset: 0, invert: false } } }] });
    bumpKeyframes();
    expect(unrealBakedSongs([songId])[0].stale).toBe(false);
    E.kfTracks[1].keys.push([4, 1, 'linear']);                                // kt2 was not baked
    bumpKeyframes();
    expect(unrealBakedSongs([songId])[0].stale).toBe(false);
    useSettings.setState((s) => ({ set: { ...s.set, fps: '25' } }));
    expect(unrealBakedSongs([songId])[0].stale).toBe('fps');
    useSettings.setState((s) => ({ set: { ...s.set, fps: '30' } }));
    E.kfTracks[0].keys[1][1] = 0.7;
    bumpKeyframes();
    expect(unrealBakedSongs([songId])[0].stale).toBe('lanes');
  });

  it('OPEN IN UNREAL asks, and says what Unreal answered', async () => {
    await paired();
    const p = openInUnreal('/Game/StruKture/StruKture_Glow');
    await vi.waitFor(() => expect(host.sent.length).toBe(1));
    expect(host.sent[0]).toMatchObject({ type: 'openAsset', body: { assetPath: '/Game/StruKture/StruKture_Glow' } });
    host.settle(host.sent[0].id, 'failed', { code: 'refused', error: 'no asset at /Game/StruKture/StruKture_Glow' });
    await refreshUnrealStatus();
    await p;
    expect(lines()).toContain('info: OPEN IN UNREAL — asked for /Game/StruKture/StruKture_Glow');
    expect(lines()).toContain('warn: OPEN IN UNREAL — Unreal: no asset at /Game/StruKture/StruKture_Glow');
  });

  it('OPEN IN UNREAL waits for the host to settle it: a request still behind a BAKE\'s body is not "did not answer" after 6 s', async () => {
    await paired();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let done = false;
      const p = openInUnreal('/Game/StruKture/StruKture_Glow').then(() => { done = true; });
      await vi.advanceTimersByTimeAsync(10);
      expect(host.sent.map((s) => s.type)).toEqual(['openAsset']);
      // the host's 5 s deadline runs from when the line goes out; 8 s after asking it has not settled it
      await vi.advanceTimersByTimeAsync(8000);
      expect(done).toBe(false);
      expect(useUnreal.getState().error).toBe('');
      host.ack(host.sent[0].id, true);
      await refreshUnrealStatus();
      await vi.advanceTimersByTimeAsync(10);
      await p;
      expect(lines()).toContain('info: OPEN IN UNREAL — /Game/StruKture/StruKture_Glow is open in Sequencer');
      expect(useUnreal.getState().error).toBe('');
    } finally { vi.useRealTimers(); }
  });
});

describe('offers and the project record', () => {
  it('offers the active song when its file is there, fingerprinted and stereo — never a left / right song or a missing file', async () => {
    await paired();
    const { offerUnrealAudio } = await import('./unrealLink');
    await offerUnrealAudio();
    expect(host.offers).toEqual([expect.objectContaining({ song: songId, name: 'glow.wav' })]);
    const left = addSong('Lefty', { channel: 'left' });
    setActiveSong(left);
    await offerUnrealAudio();
    expect(host.offers).toEqual([expect.objectContaining({ song: songId })]);
    const gone = addSong('Gone', { missing: true });
    setActiveSong(gone);
    await offerUnrealAudio();
    expect((host.offers as { song: string }[]).map((o) => o.song)).toEqual([songId]);
  });

  it('the record goes round the project file, and moves with the song\'s id', async () => {
    const stamp: UnrealBakeStamp = { at: '2026-10-20T14:02:00.000Z', assetPath: '/Game/S', revision: '3', lanes: ['kt1'], keysVersion: 'b12345678', lanesKey: 'l12345678', lanesVersion: 'v1', fps: { num: 30, den: 1, df: false, label: '30' }, fpsChoice: 'project', startAt: 'song', moods: [], worstError: 0, gapToPlayback: 0, frames: 600, audio: false };
    songDataFor(songId).unreal = { lanes: ['kt1', 'kt2'], assetName: 'StruKture_Glow', bake: stamp };
    const file = JSON.parse(JSON.stringify(serializeProject())) as ProjectFile;
    expect(file.strukture.songs[0].unreal).toEqual({ lanes: ['kt1', 'kt2'], assetName: 'StruKture_Glow', bake: stamp });
    expect(file.strukture.schema).toBe(PROJECT_SCHEMA);
    file.strukture.songs[0].unreal!.lanes.push('gone');
    await loadProject(file);
    const id = useApp.getState().songs[0].id;
    expect(songDataFor(id).unreal).toEqual({ lanes: ['kt1', 'kt2'], assetName: 'StruKture_Glow', bake: stamp });
    renameSongData(id, 'song_new');
    expect(allSongData().get('song_new')?.unreal?.assetName).toBe('StruKture_Glow');
    expect(allSongData().get(id)).toBeUndefined();
  });
});

describe('a browser and an older host', () => {
  it('every native call refuses with the reason; nothing is invoked', async () => {
    await expect(startUnrealBridge()).rejects.toThrow('The UNREAL BRIDGE runs in the StruKture desktop app.');
    installUnrealHost({ older: true });
    await expect(startUnrealBridge()).rejects.toThrow('This StruKture host has no UNREAL BRIDGE — it is an older build; update StruKture.');
    await expect(inspectUnreal()).rejects.toThrow(/older build/);
    await flush();
  });
});
