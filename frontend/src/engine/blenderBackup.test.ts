/**
 * BLENDER BRIDGE beside BACKUP and SHOW CHECK [0.72.0]: a STANDBY that takes over switches TEST LIVE on for Blender when
 * the LIVE computer had it on (and only then), and SHOW CHECK reads Blender's bridge from its own status and stamps.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useUnrealLink } from './unrealLink';
import { refreshBlenderStatus, resetBlenderLinkForTest, useBlenderLink } from './blenderLink';
import { useBlender } from './blenderStore';
import { applyLiveState, collectLiveState, forgetMirroredLiveState } from './backupLive';
import { resetBackupHooksForTest, runRoleSteps, setRoleStepSink } from './backupHooks';
import { startBackupTakeover } from './backupTakeover';
import { pageRole } from '@/test/gateTestKit';
import { readShowContext, resetShowContextForTest } from './showCheckContext';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { songDataFor } from './state';
import { goldenStatus, installBlenderHost, removeUnrealHost, type FakeUnrealHost } from '@/test/unrealHost';

const PREFS = { on: true, iface: '127.0.0.1', ifaceName: '', port: 47980, beacon: true, allowRouted: false };
const saved = { prefs: usePrefs.getState(), link: useBlenderLink.getState(), ue: useUnrealLink.getState(), blender: useBlender.getState() };
let host: FakeUnrealHost;

beforeEach(() => {
  resetShowContextForTest(); resetBlenderLinkForTest(); removeUnrealHost();
  host = installBlenderHost({ running: true });
  usePrefs.setState({ blenderBridge: PREFS });
  useApp.setState({ songs: [], activeSong: 0 });
});
afterEach(() => {
  pageRole('off');
  setRoleStepSink(null); resetBackupHooksForTest(); forgetMirroredLiveState();
  resetBlenderLinkForTest(); removeUnrealHost();
  usePrefs.setState(saved.prefs, true); useBlenderLink.setState(saved.link, true); useUnrealLink.setState(saved.ue, true); useBlender.setState(saved.blender, true);
  useApp.setState({ songs: [], activeSong: 0 });
});

describe('TAKE OVER', () => {
  for (const was of [true, false]) {
    it(`the LIVE computer had TEST LIVE for Blender ${was ? 'on: it comes on here' : 'off: it stays off here'}`, async () => {
      useBlenderLink.setState({ status: { ...goldenStatus(), live: was } });
      const wish = JSON.parse(JSON.stringify(collectLiveState()));
      expect(wish.blenderLive).toBe(was);
      host.status.live = false;
      await refreshBlenderStatus();
      pageRole('standby');
      applyLiveState(wish);
      const stop = startBackupTakeover();
      pageRole('live');
      await runRoleSteps({ role: 'live', epoch: 3, cause: 'quiet', forced: false });
      await new Promise((r) => setTimeout(r, 0));
      stop();
      expect(host.status.live).toBe(was);
    });
  }
});

describe('SHOW CHECK\'s reader', () => {
  const opts = { deep: false, operator: false, hidden: false };
  it('reads Blender\'s own bridge, live switch, missing values and bake stamps, and Unreal\'s stay empty', async () => {
    const g = goldenStatus();
    for (const name of ['Opener', 'Closer']) useApp.getState().addSong({ name, dur: 20, bpm: 120, nEv: 0, source: '' }, { activate: false });
    const id = useApp.getState().songs[1].id;
    songDataFor(id).blender = { lanes: [], bake: { at: '2026-12-29T12:00:00.000Z', assetPath: 'Stage', revision: '1', lanes: ['gone'], keysVersion: 'k0', lanesKey: 'l0', lanesVersion: 'v0', fps: { num: 30, den: 1, df: false, label: '30' }, fpsChoice: 'project', startAt: 'song', moods: [], worstError: 0, gapToPlayback: null, frames: 1, audio: false } as never };
    useBlenderLink.setState({ status: { ...g, port: 47980, interface: '127.0.0.1', addresses: ['127.0.0.1'], beacon: { ...g.beacon, port: 47989 } } });
    useBlender.setState({ live: true });
    const c = await readShowContext(opts);
    expect(c.failed.integrations).toBeUndefined();
    expect(c.integrations.blender).toMatchObject({ on: true, running: true, port: 47980, address: '127.0.0.1', beaconPort: 47989, live: true, paired: true });
    expect(c.integrations.blender.baked).toMatchObject([{ songId: id, stale: 'lanes' }]);
    expect(c.integrations.unreal).toMatchObject({ on: false, live: false, baked: [] });
  });
});
