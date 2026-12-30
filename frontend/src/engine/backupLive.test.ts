/**
 * BACKUP STRUKTURE [0.43.0] — the live-state channel (§2.8): what the LIVE computer collects goes over and is applied on
 * the STANDBY as state only. BLACKOUT closes the STANDBY's latches as on the LIVE computer and sends nothing; the
 * OVERRIDEs come in through applyMirroredOverrides with no LOG line and go out once at the promotion; the mood faders
 * follow the newest version; Resolume, Notch, Unreal and the followers are kept as wishes; the LIVE computer's Arena is
 * read here, read-only (X7).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setRouteOverride, routeOverrideOf } from './gateRuntime';
import { routeOverrides } from './routeOverride';
import { allNotesOff, setNotePortForTest } from './noteOut';
import { play } from './clock';
import { usePerform } from './perform';
import { useMoods, type Mood } from './moods';
import { useResolumeTimeline } from './resolumeTimeline';
import { useNotch } from './notchStore';
import { useUnrealLink } from './unrealLink';
import { useBlenderLink } from './blenderLink';
import { gateViewOf } from './gateState';
import { applyLiveState, collectLiveState, forgetMirroredLiveState, mirroredLiveState, resetBackupLiveForTest, standbyArena, startBackupLive } from './backupLive';
import { startBackupTakeover } from './backupTakeover';
import { emitInbox, hooks, resetBackupHooksForTest, runRoleSteps } from './backupHooks';
import { setPageHolds } from './backupGate';
import { useProject } from './projectStore';
import { logEntries } from '@/log/log';
import type { BackupLiveState } from './backupProtocol';
import { gateRoute, midiBytes, oscPackets, pageRole, resetWire, wire } from '@/test/gateTestKit';
import { adoptDeckFollow, resetDeckFollowForTest, setDeckSync } from './deckSync';
import { useApp } from '@/store/app';
import { useBackup } from './backupStore';
import { beatSec, beats, every, gateOf, liveRig, type LiveRig } from '@/test/gateEdgesKit';

const calls = vi.hoisted(() => ({ list: [] as [string, unknown[]][] }));
vi.mock('@/bridge/juce', async (orig) => {
  const kit = await import('@/test/gateTestKit');
  return {
    ...(await orig<typeof import('@/bridge/juce')>()), isNative: () => true, hasNativeFunction: () => true,
    invoke: (name: string, args: unknown[]) => {
      calls.list.push([name, args]);
      if (name === 'resolumeTimelineConnect') return Promise.resolve({ connected: false, connecting: false, armed: false, generation: 1, positionSec: 0, playing: false, error: 'no Arena on this computer' });
      return kit.fakeInvoke(name, args);
    },
  };
});
vi.mock('./midi', async (orig) => {
  const m = await orig<typeof import('./midi')>();
  const kit = await import('@/test/gateTestKit');
  const notes = kit.fakeMidiPort('Notes'), cc = kit.fakeMidiPort('CC Out');
  return { ...m, initMidi: () => undefined, midiStarted: () => true, midiAccessReady: () => true, midiOutputExact: (name: string) => (name === 'Notes' ? notes : null), midiOutput: () => cc };
});

const ROUTES = [
  gateRoute('osc'),
  gateRoute('edges', { gate: gateOf({ length: beats(0.5), repeat: every(1) }) }),
  gateRoute('ovr', { src: 'AN·KICK', curve: 'kick', kind: 'MIDI', addr: 'MIDI NOTE 40 · ch 10' }),
];
const mood = (id: string, weight: number): Mood => ({ id, name: id, color: '#fff', weight, mods: {} });

let L: LiveRig | null = null;
let stops: (() => void)[] = [];
beforeEach(() => {
  calls.list.length = 0;
  resetBackupLiveForTest();
  L = liveRig(ROUTES);
  setNotePortForTest(undefined);
  L.perf.at(60_000);
  useMoods.setState({ moods: [mood('calm', 0), mood('chaos', 0)] });
});
afterEach(() => {
  for (const s of stops) s();
  stops = [];
  // BLACKOUT off and every OVERRIDE gone before the role: no test's release goes out on the next test's port
  routeOverrides.clear();
  usePerform.setState({ blackout: false });
  allNotesOff({ cc123: false });
  pageRole('off');
  resetBackupHooksForTest();
  useResolumeTimeline.setState({ live: false, host: '', port: 8080, status: null, busy: false });
  useNotch.setState({ live: false });
  useUnrealLink.setState({ status: null });
  useBlenderLink.setState({ status: null });
  L?.stop(); L = null;
});

/** the LIVE computer's show beside the project, as its stores have it */
function liveShow(): void {
  usePerform.setState({ blackout: true });
  setRouteOverride('osc', 0.3);
  setRouteOverride('ovr', 0.75);
  useMoods.setState({ moods: [mood('calm', 0.4), mood('chaos', 0.9)] });
  useResolumeTimeline.setState({ live: true, host: '192.168.1.20', port: 8080, status: { connected: true } as never });
  useNotch.setState({ live: true });
  useUnrealLink.setState({ status: { live: true } as never });
  useBlenderLink.setState({ status: { live: true } as never });
}
/** a STANDBY computer with nothing of the LIVE computer's yet (the notes it sounded as LIVE released, as its demotion does) */
function standby(): void {
  usePerform.setState({ blackout: false });
  routeOverrides.clear();
  allNotesOff({ cc123: false });
  useMoods.setState({ moods: [mood('calm', 0), mood('chaos', 0)] });
  useResolumeTimeline.setState({ live: false, host: '', status: null });
  useNotch.setState({ live: false });
  useUnrealLink.setState({ status: null });
  useBlenderLink.setState({ status: null });
  useProject.setState({ dirty: false });
  pageRole('standby');
  resetWire();
}

describe('collect → apply', () => {
  it('the round trip: BLACKOUT, OVERRIDEs, moods, and the wishes kept', () => {
    pageRole('live');
    liveShow();
    const s = collectLiveState();
    expect(s).toMatchObject({
      v: 1, blackout: true, overrides: [{ routeId: 'osc', value: 0.3 }, { routeId: 'ovr', value: 0.75 }],
      moods: { weights: { calm: 0.4, chaos: 0.9 } }, resolumeLive: true, notchLive: true, unrealLive: true, blenderLive: true,
      arena: { connected: true, host: '192.168.1.20', port: 8080 }, driver: 'manual', deck: null, tc: [],
    });
    expect(s.moods.version).toBeGreaterThan(0);
    // the version moves only with a change; the cue cursor alone never bumps it
    expect(collectLiveState().lv).toBe(s.lv);
    useMoods.setState({ moods: [mood('calm', 0.5), mood('chaos', 0.9)] });
    const s2 = collectLiveState();
    expect(s2.lv).toBe(s.lv + 1);
    expect(s2.moods.version).toBeGreaterThan(s.moods.version);

    standby();
    const mark = logEntries().length;
    applyLiveState(s2);
    expect(usePerform.getState().blackout).toBe(true);
    expect([routeOverrideOf('osc'), routeOverrideOf('ovr')]).toEqual([0.3, 0.75]);
    expect(useMoods.getState().moods.map((m) => m.weight)).toEqual([0.5, 0.9]);
    expect(useProject.getState().dirty).toBe(false);
    expect(mirroredLiveState()).toMatchObject({ resolumeLive: true, notchLive: true, unrealLive: true, blenderLive: true, deck: null, tc: [] });
    // the wishes stay wishes: nothing switched on here
    expect([useResolumeTimeline.getState().live, useNotch.getState().live]).toEqual([false, false]);
    expect(wire.events).toEqual([]);
    expect(logEntries().slice(mark).filter((e) => /OVERRIDE|BLACKOUT/.test(e.msg))).toEqual([]);
  });

  it('a LIVE page ignores a live state; forgetting it leaves nothing', () => {
    pageRole('live');
    liveShow();
    const s = collectLiveState();
    usePerform.setState({ blackout: false });
    applyLiveState({ ...s, blackout: true });
    expect([usePerform.getState().blackout, mirroredLiveState()]).toEqual([false, null]);
    standby();
    applyLiveState(s);
    expect(mirroredLiveState()).not.toBeNull();
    forgetMirroredLiveState();
    expect(mirroredLiveState()).toBeNull();
  });

  it('the hook and the inbox: startBackupLive registers liveState and applies each `live` message', () => {
    const prior = (): BackupLiveState => ({ ...collectLiveState(), driver: 'deck', deck: { player: 2, songIndex: 0, songId: 'edge-song', lead: 0.03, trimMs: 0, engaged: true, started: true } });
    hooks.liveState = prior;
    stops.push(startBackupLive());
    pageRole('live');
    const s = hooks.liveState!();
    expect(s).toMatchObject({ driver: 'deck', deck: { player: 2, lead: 0.03 } });   // a part's own followers' memory wins
    standby();
    emitInbox({ kind: 'live', lv: 9, state: { ...s, blackout: true } });
    expect(usePerform.getState().blackout).toBe(true);
    expect(mirroredLiveState()?.deck).toMatchObject({ player: 2 });
  });

  it('DECK SYNC FOLLOW\'s own memory goes over with its learned lead, so a takeover adopts it (INTEGRATE)', () => {
    pageRole('live');
    setDeckSync({ on: true, follow: true });
    try {
      const songId = useApp.getState().songs[0]?.id ?? null;
      expect(adoptDeckFollow({ player: 3, songIndex: 0, songId, lead: 0.04 })).not.toBeNull();
      expect(collectLiveState()).toMatchObject({ driver: 'deck', deck: { player: 3, songIndex: 0, songId, lead: 0.04, engaged: true, started: true } });
    } finally {
      resetDeckFollowForTest();
      setDeckSync({ on: false, follow: false });
    }
    expect(collectLiveState().deck?.engaged ?? false).toBe(false);   // nothing for a takeover to adopt
  });
});

describe('on the STANDBY: state only', () => {
  it('BLACKOUT closes the latches as on the LIVE computer and sends nothing', () => {
    standby();
    L!.frame();
    play();
    L!.runTo(beatSec(3) + 0.05);                                  // inside a GATE window of the EDGES route
    expect(gateViewOf('edges')?.open).toBe(true);
    expect(wire.events).toEqual([]);
    const s = { ...collectLiveState(), blackout: true };
    applyLiveState(s);
    expect(gateViewOf('edges')).toMatchObject({ open: false, why: 'blackout' });
    L!.runTo(beatSec(5));
    expect(gateViewOf('edges')?.open).toBe(false);
    expect(wire.events).toEqual([]);
  });

  it('OVERRIDEs: set, changed and released without a LOG line — and each standing one sent once at the promotion', async () => {
    standby();
    const mark = logEntries().length;
    const base = collectLiveState();
    applyLiveState({ ...base, overrides: [{ routeId: 'ovr', value: 0.75 }, { routeId: 'osc', value: 0.3 }, { routeId: 'gone', value: 1 }] });
    expect([routeOverrideOf('ovr'), routeOverrideOf('osc'), routeOverrideOf('gone')]).toEqual([0.75, 0.3, null]);
    L!.frame();
    applyLiveState({ ...base, overrides: [{ routeId: 'ovr', value: 0.5 }] });
    L!.frame();
    expect([routeOverrideOf('ovr'), routeOverrideOf('osc')]).toEqual([0.5, null]);
    expect(logEntries().slice(mark).filter((e) => /OVERRIDE/.test(e.msg))).toEqual([]);
    expect(wire.events).toEqual([]);

    stops.push(startBackupTakeover());
    pageRole('live');
    await runRoleSteps({ role: 'live', epoch: 4, cause: 'quiet', forced: false });
    for (let i = 0; i < 30; i++) L!.frame();
    expect(midiBytes('Notes').filter((b) => b[0] === 0x99 && b[1] === 40)).toEqual([[0x99, 40, 64]]);
  });

  it('moods: the newest version wins; an older one changes nothing; a new LIVE term starts over', () => {
    standby();
    const base = collectLiveState();
    applyLiveState({ ...base, moods: { version: 1000, weights: { calm: 0.5 } } });
    expect(useMoods.getState().moods.map((m) => m.weight)).toEqual([0.5, 0]);
    applyLiveState({ ...base, moods: { version: 900, weights: { calm: 0.9, chaos: 1 } } });
    expect(useMoods.getState().moods.map((m) => m.weight)).toEqual([0.5, 0]);
    applyLiveState({ ...base, moods: { version: 1001, weights: { calm: 0.2, chaos: 2 } } });
    expect(useMoods.getState().moods.map((m) => m.weight)).toEqual([0.2, 1]);
    expect(useProject.getState().dirty).toBe(false);              // a copied fader never marks the show unsaved
    setPageHolds({}, 'standby', 7);                               // another LIVE term: its own clock's versions
    applyLiveState({ ...base, moods: { version: 10, weights: { calm: 0.7 } } });
    expect(useMoods.getState().moods.map((m) => m.weight)).toEqual([0.7, 1]);
  });

  it('X7: the LIVE computer\'s Arena is read here, once, and never relinked; a failed read is tried again after a minute', async () => {
    standby();
    const s = { ...collectLiveState(), arena: { connected: true, host: '192.168.1.20', port: 8080 }, resolumeLive: true };
    applyLiveState(s);
    applyLiveState(s);                                            // still connecting
    await new Promise((r) => setTimeout(r, 0));
    applyLiveState(s);                                            // it did not come up: not again within the minute
    const connects = calls.list.filter(([n]) => n === 'resolumeTimelineConnect');
    expect(connects).toEqual([['resolumeTimelineConnect', ['192.168.1.20', 8080]]]);
    expect(standbyArena()).toEqual({ host: '192.168.1.20', port: 8080, connected: false });
    expect(useBackup.getState().local.arena).toEqual({ connected: false });           // the readiness says it is connecting
    expect(calls.list.some(([n]) => n === 'resolumeTimelineArm')).toBe(false);
    L!.perf.step(61_000);
    applyLiveState(s);
    expect(calls.list.filter(([n]) => n === 'resolumeTimelineConnect')).toHaveLength(2);
    // the LIVE computer has no Arena connected: nothing to read
    resetBackupLiveForTest();
    calls.list.length = 0;
    applyLiveState({ ...s, arena: { connected: false, host: '192.168.1.20', port: 8080 } });
    expect(calls.list.filter(([n]) => n === 'resolumeTimelineConnect')).toEqual([]);
    expect(standbyArena()).toBeNull();
    expect(useBackup.getState().local.arena).toBeNull();
    // read here: the readiness line says so (startBackupLive follows Arena's status)
    stops.push(startBackupLive());
    applyLiveState(s);
    useResolumeTimeline.setState({ host: '192.168.1.20', port: 8080, status: { connected: true } as never });
    expect(useBackup.getState().local.arena).toEqual({ connected: true });
  });
});

describe('OSC on a STANDBY is only counted', () => {
  it('the OVERRIDE a STANDBY sets on its own still leaves nothing', () => {
    standby();
    setRouteOverride('osc', 0.9);
    expect(oscPackets()).toEqual([]);
  });
});
