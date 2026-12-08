/**
 * REPLACE end to end [0.41.0] (P5): the real lanes feed, the real store and the panel against the pretend host, with an
 * "Unreal" that answers every bakeRequest by the rule of unreal_bridge_fake.py --bake-exists (and of StruKture Link,
 * §18): `exists` unless the request carries replace: true with expect {assetPath, revision} naming the asset as it is
 * now. unreal_bake {replace: true} — with a REPLACE? pending, or none — and the panel's REPLACE button both replace it.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installUnrealHost, removeUnrealHost, type FakeUnrealHost } from '@/test/unrealHost';
import { UnrealBridgePanel } from './UnrealBridge';
import { handleMcpRequest } from '@/engine/mcp';
import { useApp } from '@/store/app';
import { setUnrealBridgePrefs, usePrefs } from '@/persist/prefs';
import { defaultSettings, useSettings } from '@/settings/settings';
import { allSongData, setActiveSong, songDataFor } from '@/engine/state';
import { useMoods } from '@/engine/moods';
import { useTransport } from '@/engine/clock';
import { clearLog, logEntries } from '@/log/log';
import { refreshUnrealStatus, resetUnrealLinkForTest, startUnrealBridge } from '@/engine/unrealLink';
import { bootUnrealBridge, resetUnrealStoreForTest, useUnreal } from '@/engine/unrealStore';
import type { Analysis } from '@/engine/analysis';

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

let host: FakeUnrealHost;
let el: HTMLDivElement;
let root: Root;
let serving: ReturnType<typeof setInterval> | null = null;
let songId = '';

/** unreal_bridge_fake.py --bake-exists: every asset exists at revision 1 until a replace that names it as it is replaces it. */
function serveLikeTheFake(): void {
  const assets = new Map<string, { revision: string }>();
  const answered = new Set<string>();
  serving = setInterval(() => {
    for (const s of host.sent) {
      if (s.type !== 'bakeRequest' || answered.has(s.id)) continue;
      answered.add(s.id);
      const name = String(s.body.assetName);
      const path = `/Game/StruKtureFake/${name}`;
      const existing = assets.get(name) ?? { revision: '1' };
      assets.set(name, existing);
      const want = s.body.expect as { assetPath?: unknown; revision?: unknown } | null;
      if (!s.body.replace || !want || String(want.revision) !== existing.revision || want.assetPath !== path) {
        host.bakeReport(s.id, { ok: false, code: 'exists', assetPath: path, message: `${path} exists`, existing: { songId, songName: 'Glass Harbor', project: 'StruKture fake', bakedAt: '2026-10-20T22:03:00Z', lanesVersion: 'v0', editedInSequencer: false, revision: existing.revision } });
        continue;
      }
      const revision = String(Number(existing.revision) + 1);
      assets.set(name, { revision });
      host.bakeReport(s.id, {
        ok: true, assetPath: path, revision, lanesVersion: String(s.body.lanesVersion), fps: [30, 1], frames: 600, startTimecode: '00:00:00:00', moods: 'none-up', audio: { included: false },
        lanes: [{ laneId: 'kt1', lane: 'x', target: 'y', laneKeys: 2, unrealKeys: 2, maxError: 0, atSec: 0 }], selfCheck: { frames: 600, maxError: 0, passed: true, reference: 'keys' }, notes: [],
      });
    }
    void refreshUnrealStatus();
  }, 10);
}

const bakes = () => host.sent.filter((s) => s.type === 'bakeRequest').map((s) => ({ replace: s.body.replace, expect: s.body.expect }));
const unrealLines = () => logEntries().filter((e) => e.src === 'unreal').map((e) => e.msg);

beforeEach(async () => {
  // Unreal answers on its own timer, outside act(): the panel is rendered again after each step
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false);
  resetUnrealLinkForTest();
  try { localStorage.removeItem('strukture-unreal-v1'); } catch { /* none */ }
  resetUnrealStoreForTest();
  removeUnrealHost();
  useSettings.setState({ set: defaultSettings() });
  useMoods.setState({ moods: [] });
  useTransport.setState({ playing: false });
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0 });
  usePrefs.setState({ mcpDev: false, mcpFollow: false, unrealBridge: { on: false, iface: '', ifaceName: '', port: 47930, beacon: true, allowRouted: false } });
  const i = useApp.getState().addSong({ name: 'Glass Harbor', dur: 20, bpm: 120, nEv: 0, source: 'C:\\Music\\glass_harbor.wav', fingerprint: { sha256: 'c'.repeat(64), size: 99, durationSec: 20 } });
  songId = useApp.getState().songs[i].id;
  const d = songDataFor(songId);
  d.analysis = fakeAnalysis();
  d.kfTracks = [{ id: 'kt1', name: 'SM_Cube8 › Location Z [0..300]', addr: '', color: '#fff', smooth: false, keys: [[0, 0.2, 'linear'], [8, 0.9, 'linear']] }];
  d.paramGroups = [];
  setActiveSong(songId);
  host = installUnrealHost({ running: true });
  host.status.primary!.fake = true;
  setUnrealBridgePrefs({ on: true, iface: '127.0.0.1', ifaceName: '' });
  bootUnrealBridge();
  await startUnrealBridge();
  host.bindings({ rev: 1, song: songId, lanesVersion: 'k1', rows: [{ laneId: 'kt1', lane: 'SM_Cube8 › Location Z [0..300]', target: 'SM_Cube8 › RelativeLocation.Z', actor: 'SM_Cube8', property: 'Location Z', lo: 0, hi: 300, rangeFrom: 'name', status: 'ok', value: 60 }] });
  await refreshUnrealStatus();
  await vi.waitFor(() => expect(useUnreal.getState().bindings?.rows.length).toBe(1));
  serveLikeTheFake();
  clearLog();
});
afterEach(() => {
  if (serving) clearInterval(serving);
  serving = null;
  if (root) act(() => root.unmount());
  el?.remove();
  resetUnrealLinkForTest();
  removeUnrealHost();
  vi.unstubAllGlobals();
});

describe('REPLACE against the fake\'s --bake-exists rule (P5)', () => {
  it('unreal_bake {replace: true} with no REPLACE? pending: asks, hears exists, replaces at the revision Unreal named', async () => {
    const r = await call('unreal_bake', { assetName: 'StruKture_ReplaceProbe', includeAudio: false, replace: true });
    expect(r.isError).toBe(false);
    expect(r.value).toMatchObject({ ok: true, assetPath: '/Game/StruKtureFake/StruKture_ReplaceProbe', lanes: ['kt1'], testClient: true });
    expect(bakes()).toEqual([{ replace: false, expect: null }, { replace: true, expect: { assetPath: '/Game/StruKtureFake/StruKture_ReplaceProbe', revision: '1' } }]);
    expect(unrealLines().filter((l) => l.startsWith('BAKE asked'))).toHaveLength(2);
    expect(useUnreal.getState().confirm).toBeNull();
  });

  it('as on a second computer: unreal_bake is refused with exists, then unreal_bake {replace: true} answers that REPLACE? and replaces', async () => {
    const first = await call('unreal_bake', { assetName: 'StruKture_ReplaceProbe', includeAudio: false });
    expect(first.value).toBe('/Game/StruKtureFake/StruKture_ReplaceProbe exists in Unreal (it holds Glass Harbor from StruKture fake) — pass replace: true once the user agrees');
    const r = await call('unreal_bake', { assetName: 'StruKture_ReplaceProbe', includeAudio: false, replace: true });
    expect(r.isError).toBe(false);
    expect(r.value).toMatchObject({ ok: true, assetPath: '/Game/StruKtureFake/StruKture_ReplaceProbe' });
    expect(bakes()).toEqual([{ replace: false, expect: null }, { replace: true, expect: { assetPath: '/Game/StruKtureFake/StruKture_ReplaceProbe', revision: '1' } }]);
  });

  it('the panel: BAKE, then REPLACE in the REPLACE? bar replaces it; the report comes back', async () => {
    el = document.createElement('div');
    document.body.append(el);
    root = createRoot(el);
    const show = () => act(() => root.render(<UnrealBridgePanel />));
    show();
    const button = (label: string) => [...el.querySelectorAll('button')].find((b) => b.textContent === label)!;
    act(() => button('BAKE').click());
    await vi.waitFor(() => expect(useUnreal.getState().confirm).not.toBeNull());
    show();
    expect(el.querySelector('.ub-confirm')?.textContent).toContain('/Game/StruKtureFake/StruKture_Glass_Harbor exists in Unreal — it holds Glass Harbor from StruKture fake');
    act(() => button('REPLACE').click());
    await vi.waitFor(() => expect(useUnreal.getState().reports[songId]?.ok).toBe(true));
    show();
    expect(bakes()).toEqual([{ replace: false, expect: null }, { replace: true, expect: { assetPath: '/Game/StruKtureFake/StruKture_Glass_Harbor', revision: '1' } }]);
    expect(el.querySelector('.ub-confirm')).toBeNull();
    expect(el.querySelector('.ub-report-head')?.textContent).toContain('/Game/StruKtureFake/StruKture_Glass_Harbor — 1 lane baked');
  });
});
