import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readShowContext, resetShowContextForTest } from './showCheckContext';
import { useUnreal } from './unrealStore';
import { useUnrealLink } from './unrealLink';
import { emptyIntegrations } from './showChecks/derive';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { songDataFor } from './state';
import { goldenStatus } from '@/test/unrealHost';

/**
 * 0.41.0 SHOW CHECK's UNREAL BRIDGE reader (showCheckContext readIntegrations): the one status poller's last answer,
 * the prefs and the per-song bake stamps, read into the slice the four INTEGRATIONS checks look at — only in the
 * desktop app, never Unreal's own text, never a write.
 */
const opts = { deep: false, operator: false, hidden: false };
const saved = { prefs: usePrefs.getState(), link: useUnrealLink.getState(), unreal: useUnreal.getState() };
const PREFS = { on: true, iface: '192.168.1.5', ifaceName: 'Ethernet 2', port: 47930, beacon: true, allowRouted: false };

beforeEach(() => {
  resetShowContextForTest();
  window.__JUCE__ = { backend: { emitEvent: () => undefined, addEventListener: () => undefined, invoke: () => undefined } };
  useApp.setState({ songs: [], activeSong: 0 });
  for (const name of ['Opener', 'Closer']) useApp.getState().addSong({ name, dur: 20, bpm: 120, nEv: 0, source: '' }, { activate: false });
});
afterEach(() => {
  delete window.__JUCE__;
  usePrefs.setState(saved.prefs, true); useUnrealLink.setState(saved.link, true); useUnreal.setState(saved.unreal, true);
  useApp.setState({ songs: [], activeSong: 0 });
});

describe('readIntegrations › unreal [0.41.0]', () => {
  it('reads the bridge, the Unreal driving the panel and the last refusal from the status; a code this page does not know passes as it is', async () => {
    const g = goldenStatus();
    usePrefs.setState({ unrealBridge: PREFS });
    useUnrealLink.setState({ status: { ...g, interfaceCategory: 'public', lastRefused: { address: '192.168.1.30', code: 'from-the-future', agoSec: 4, count: 2 } } });
    useUnreal.setState({ live: true });
    const c = await readShowContext(opts);
    expect(c.failed.integrations).toBeUndefined();
    expect(c.integrations.unreal).toEqual({
      on: true, running: true, errorCode: '', error: '', port: 47930, address: '192.168.1.5', interfaceName: 'Ethernet 2', category: 'public',
      beaconOn: true, beaconRunning: true, beaconWaiting: false, beaconPort: 47939,
      live: true, paired: true, fake: false, heardAgoSec: 0.4, following: true, applying: true, appliedAgoMs: 16, idleMs: 0, idleWhy: '',
      refusedAgoSec: 4, refusedCode: 'from-the-future', missing: [], baked: [],
    });
    // the hello's own `live` (it applies the lanes now) is read apart from StruKture's TEST LIVE
    useUnrealLink.setState({ status: { ...g, primary: { ...g.primary!, live: false } } });
    expect((await readShowContext(opts)).integrations.unreal).toMatchObject({ live: true, applying: false });
    // following and not live: how long it has applied nothing, and why as far as StruKture can tell
    useUnrealLink.setState({ status: { ...g, primary: { ...g.primary!, live: false, appliedAgoMs: 9000 } } });
    expect((await readShowContext(opts)).integrations.unreal).toMatchObject({ applying: false, idleMs: 9000, idleWhy: 'unreal' });
    useUnrealLink.setState({ status: { ...g, lanes: { ...g.lanes, song: 'song_other' }, primary: { ...g.primary!, live: false, appliedAgoMs: 9000 } } });
    expect((await readShowContext(opts)).integrations.unreal).toMatchObject({ idleMs: 9000, idleWhy: 'lanes' });
    // TEST LIVE just went on: a hello from before says nothing yet
    useUnreal.setState({ live: true, liveAt: Date.now() });
    expect((await readShowContext(opts)).integrations.unreal.idleMs).toBeLessThan(1000);
    // not following is not idle
    useUnrealLink.setState({ status: { ...g, primary: { ...g.primary!, live: false, following: false, appliedAgoMs: 9000 } } });
    expect((await readShowContext(opts)).integrations.unreal).toMatchObject({ idleMs: 0, idleWhy: '' });
    // Unreal's own text never enters the slice
    expect(JSON.stringify(c.integrations.unreal)).not.toMatch(/STAGE-PC|Poptober|\/Game\//);
  });

  it('listening on every adapter: the address is the first one an Unreal can reach; a TEST CLIENT driving the panel is fake and names no missing lanes', async () => {
    const g = goldenStatus();
    usePrefs.setState({ unrealBridge: { ...PREFS, iface: 'all', ifaceName: '' } });
    useUnrealLink.setState({ status: { ...g, interface: 'all', addresses: ['10.0.0.3', '192.168.1.5'], primary: { ...g.primary!, fake: true, appliedAgoMs: null } } });
    const c = await readShowContext(opts);
    expect(c.integrations.unreal).toMatchObject({ address: '10.0.0.3', paired: true, fake: true, appliedAgoMs: Infinity, missing: [] });
  });

  it('before the first poll, and with nobody paired: not running, nothing heard, the beacon\'s own port', async () => {
    usePrefs.setState({ unrealBridge: PREFS });
    useUnrealLink.setState({ status: null });
    const c = await readShowContext(opts);
    expect(c.integrations.unreal).toMatchObject({ on: true, running: false, address: '', beaconPort: 47939, paired: false, heardAgoSec: Infinity, appliedAgoMs: Infinity, refusedAgoSec: Infinity, refusedCode: '' });
    useUnrealLink.setState({ status: { ...goldenStatus(), primary: null, lastRefused: null } });
    expect((await readShowContext(opts)).integrations.unreal).toMatchObject({ running: true, paired: false, fake: false, heardAgoSec: Infinity, following: false });
  });

  it('every set-list song with a bake stamp, in set-list order; one with no keys version is stale', async () => {
    usePrefs.setState({ unrealBridge: PREFS });
    useUnrealLink.setState({ status: goldenStatus() });
    const [a, b] = useApp.getState().songs;
    songDataFor(b.id).unreal = {
      lanes: [], bake: {
        at: '2026-01-02T10:00:00Z', assetPath: '/Game/StruKture/B', revision: '1', lanes: [], keysVersion: '', lanesKey: '', lanesVersion: '',
        fps: { num: 30, den: 1, df: false, label: '30' }, fpsChoice: '30', startAt: 'song', moods: [], worstError: 0, gapToPlayback: null, frames: 10, audio: false,
      },
    };
    const c = await readShowContext(opts);
    expect(c.integrations.unreal.baked).toEqual([{ songId: b.id, stale: 'lanes', at: expect.any(String), bakedAt: expect.any(String) }]);
    expect(c.integrations.unreal.baked.some((x) => x.songId === a.id)).toBe(false);
  });

  it('in the browser: the idle slice, the stores never read into it', async () => {
    delete window.__JUCE__;
    usePrefs.setState({ unrealBridge: PREFS });
    useUnrealLink.setState({ status: goldenStatus() });
    const c = await readShowContext(opts);
    expect(c.integrations.unreal).toEqual(emptyIntegrations().unreal);
  });

  it('only reads: the stores it looks at do not change', async () => {
    usePrefs.setState({ unrealBridge: PREFS });
    useUnrealLink.setState({ status: goldenStatus() });
    const snap = () => JSON.stringify([usePrefs.getState().unrealBridge, useUnrealLink.getState(), useUnreal.getState()]);
    const before = snap();
    await readShowContext(opts);
    expect(snap()).toBe(before);
  });
});
