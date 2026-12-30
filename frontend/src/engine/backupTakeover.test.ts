/**
 * BACKUP STRUKTURE [0.43.0] — the outputs' role steps (§2.12). A promotion: the steps sit in their PROMOTE_ORDER slots;
 * the first routing tick sends at once; no play, pause, stop or GO goes to the apps (the song the targets play is this
 * computer's already); a handover's fire floor keeps the cues and the GATE openings the old LIVE computer already sent
 * from going out twice — a window it opened still closes on time here — and goes a second past its second; Resolume arms
 * with ADOPT ([true, true]). A demotion: the notes this computer sounded go off on the wire, then nothing. A quit to an
 * armed STANDBY (X15): the quitting page's own notes go off, with no CC 123 for the computer taking over.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
// the gate runtime (and ROUTING) first: they must bind the mocked Web MIDI below, which an import from inside midi.ts's own load would not
import { setRouteOverride } from './gateRuntime';
import { setNotePortForTest, soundingNotes } from './noteOut';
import { asTransportMirror, now, play, seekTo, setTransportOwner, useTransport } from './clock';
import { startTransportOut, transportOutTick } from './transportOut';
import { gateFireFloor } from './gateEdges';
import { applyLiveState, collectLiveState, resetBackupLiveForTest } from './backupLive';
import { startBackupTakeover } from './backupTakeover';
import { PROMOTE_ORDER, DEMOTE_ORDER, registerRoleStep, resetBackupHooksForTest, runRoleSteps, type RoleChange } from './backupHooks';
import { takeHeldCounts } from './backupGate';
import { useBackup } from './backupStore';
import { addClipPlacement, addRow, setResolumeCatalogForTesting, standDownResolume, useResolumeTimeline } from './resolumeTimeline';
import { readResolumeCatalog } from './resolumeCatalog';
import { ARENA_STATIC, ARENA_TIMELINE } from './__fixtures__/resolumeTimeline';
import { clearHistory } from './notes';
import { defaultTransportApps } from '@/settings/transportPresets';
import type { ResolumeNativeSnapshot } from './resolumeTimelineTypes';
import { gateRoute, midiBytes, noteInvariant, oscPackets, pageRole, resetWire, wire, type WireEvent } from '@/test/gateTestKit';
import { beats, every, gateOf, liveRig, oscTo, type LiveRig } from '@/test/gateEdgesKit';

const arena = vi.hoisted(() => ({ calls: [] as [string, unknown[]][], status: null as ResolumeNativeSnapshot | null }));
vi.mock('@/bridge/juce', async (orig) => {
  const kit = await import('@/test/gateTestKit');
  return {
    ...(await orig<typeof import('@/bridge/juce')>()), isNative: () => true,
    invoke: (name: string, args: unknown[]) => {
      if (name.startsWith('resolumeTimeline')) {
        arena.calls.push([name, args]);
        return Promise.resolve({ ...arena.status!, armed: name === 'resolumeTimelineArm' ? args[0] === true : !!arena.status?.armed });
      }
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
vi.mock('./backupHooks', async (orig) => {
  const m = await orig<typeof import('./backupHooks')>();
  return { ...m, registerRoleStep: vi.fn(m.registerRoleStep) };
});

const SONG = 'edge-song';
const ROUTES = [
  gateRoute('osc'),
  gateRoute('edges', { gate: gateOf({ length: beats(0.5), repeat: every(1) }) }),
  gateRoute('note', { src: 'ON·BEAT', curve: 'on:beat', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10' }),
];
/** TouchDesigner and QLab follow the transport (play is QLab's GO); LightAct has two cues in the song */
const apps = () => defaultTransportApps().map((a) =>
  a.id === 'tapp_lightact' ? { ...a, on: true, host: '127.0.0.1', songCues: { [SONG]: [{ id: 'c1', cue: '1.1', at: 10.14 }, { id: 'c2', cue: '1.2', at: 10.4 }] } }
    : a.id === 'tapp_td' || a.id === 'tapp_qlab' ? { ...a, on: true } : a);
const LIVE = (o: Partial<RoleChange> = {}): RoleChange => ({ role: 'live', epoch: 3, cause: 'quiet', forced: false, ...o });

let L: LiveRig | null = null;
let stops: (() => void)[] = [];
afterEach(() => {
  for (const s of stops) s();
  stops = [];
  setTransportOwner('local', 'test');
  pageRole('off');
  resetBackupHooksForTest();
  resetBackupLiveForTest();
  standDownResolume();
  useResolumeTimeline.setState({ live: false, status: null, host: '', busy: false });
  arena.calls.length = 0;
  L?.stop(); L = null;
});

/** a frame as tick.ts runs it, TRANSPORT OUT's tick after it */
function frame(): { t: number; events: WireEvent[] } {
  const from = wire.events.length;
  const f = L!.frame();
  transportOutTick(now(), useTransport.getState().playing);
  return { t: f.t, events: wire.events.slice(from) };
}
function runTo(sec: number): { t: number; events: WireEvent[] }[] {
  const out: { t: number; events: WireEvent[] }[] = [];
  for (let i = 0; i < 100000 && now() < sec - 1e-9; i++) out.push(frame());
  return out;
}

/** the rig, as a STANDBY computer playing the song as it follows */
async function standbyPlaying(): Promise<void> {
  L = liveRig(ROUTES, { transportApps: apps() });
  setNotePortForTest(undefined);
  L.perf.at(60_000);
  pageRole('standby');
  setTransportOwner('mirror', 'test');
  stops.push(startTransportOut());
  stops.push(startBackupTakeover());
  frame();
  asTransportMirror(() => play());
  await Promise.resolve();
}
/** the host opened the outputs: the promotion's steps */
async function promote(c: RoleChange = LIVE()): Promise<void> {
  pageRole('live');
  setTransportOwner('local', 'test');
  await runRoleSteps(c);
}

describe('the steps', () => {
  it('this part\'s steps, each in its slot: promote in PROMOTE_ORDER, the note-offs first at a demotion', () => {
    vi.mocked(registerRoleStep).mockClear();
    stops.push(startBackupTakeover());
    const names = vi.mocked(registerRoleStep).mock.calls.map((c) => c[0]);
    expect(names).toEqual(['routing', 'gates', 'cues', 'overrides', 'resolume', 'notch', 'blender', 'unreal', 'midi-off']);
    const promote = names.filter((n) => n !== 'midi-off');
    expect(promote.map((n) => PROMOTE_ORDER.indexOf(n))).toEqual([...promote.map((n) => PROMOTE_ORDER.indexOf(n))].sort((a, b) => a - b));
    expect(DEMOTE_ORDER[0]).toBe('midi-off');
  });
});

describe('a promotion', () => {
  it('the first routing tick sends at once, and no play, pause, stop or GO goes to the apps', async () => {
    await standbyPlaying();
    // a frame where the stream sent (held): the next one is inside the send interval
    takeHeldCounts();
    for (let i = 0; i < 30; i++) { frame(); if (takeHeldCounts().osc > 0) break; }
    expect(wire.events).toEqual([]);
    await promote();
    const first = frame();
    expect(oscTo(first.events, '/g/osc')).toHaveLength(1);
    runTo(now() + 1);
    const addrs = oscPackets().map((p) => p.address);
    expect(addrs.filter((a) => /\/(play|pause|stop|go)$/.test(a))).toEqual([]);
    expect(useTransport.getState().playing).toBe(true);
  });

  it('a handover\'s fire floor: the cues and GATE openings the old LIVE computer sent are not sent again; a window it opened closes on time here', async () => {
    await standbyPlaying();
    asTransportMirror(() => seekTo(9.9));
    await Promise.resolve();
    runTo(10.12);                                                 // 32 ms behind the old LIVE computer, at 10.152
    expect(now()).toBeLessThan(10.137);
    expect(wire.events).toEqual([]);
    await promote(LIVE({ cause: 'handover', fireFloor: { songId: SONG, sec: 10.152 } }));
    expect(gateFireFloor()).toEqual({ songId: SONG, sec: 10.152 });
    const frames = runTo(10.8);
    const at = (f: (typeof frames)[number], addr: string) => oscTo(f.events, addr).map((p) => ({ t: f.t, a: p.args }));
    // the cue at 10.14 was the old computer's; the one at 10.40 is this one's, once
    expect(frames.flatMap((f) => at(f, '/la/playctrl/cue/1.1'))).toEqual([]);
    expect(frames.flatMap((f) => at(f, '/la/playctrl/cue/1.2'))).toHaveLength(1);
    // the beat at 10.137 opened on the old computer's wire: here only its close, on time; the next beat opens here
    const edges = frames.flatMap((f) => at(f, '/g/edges'));
    expect(edges[0].a).toEqual([{ f: 0 }]);
    expect(edges[0].t).toBeGreaterThanOrEqual(10.387 - 1e-9);
    expect(edges[0].t).toBeLessThan(10.387 + 1 / 60 + 1e-6);
    expect(edges[1].a).toEqual([{ f: 0.625 }]);
    expect(edges[1].t).toBeGreaterThanOrEqual(10.637 - 1e-9);
    // the note of that beat too: the old computer played it, this one only lets it go
    expect(midiBytes('Notes').filter((b) => b[0] === 0x99).length).toBeGreaterThan(0);
    expect(noteInvariant()).toBe('');
    // the floor goes a second past its second
    expect(gateFireFloor()).not.toBeNull();
    runTo(11.2);
    expect(gateFireFloor()).toBeNull();
  });

  it('a promotion that is no handover clears any floor; BACKUP off restarts the stream the same way', async () => {
    await standbyPlaying();
    await promote(LIVE({ cause: 'handover', fireFloor: { songId: SONG, sec: 1 } }));
    pageRole('standby');
    await runRoleSteps({ role: 'standby', epoch: 4, cause: 'fenced', forced: false });
    await promote(LIVE({ epoch: 5 }));
    expect(gateFireFloor()).toBeNull();
    pageRole('standby');
    await runRoleSteps({ role: 'standby', epoch: 6, cause: 'fenced', forced: false });
    for (let i = 0; i < 30; i++) { frame(); if (takeHeldCounts().osc > 0) break; }
    pageRole('off');
    setTransportOwner('local', 'test');
    await runRoleSteps({ role: 'off', epoch: 6, cause: 'off', forced: false });
    expect(oscTo(frame().events, '/g/osc')).toHaveLength(1);
  });

  it('Resolume: the LIVE computer had LIVE on — arm here with ADOPT, [true, true]', async () => {
    L = liveRig([gateRoute('osc')]);
    clearHistory();
    setResolumeCatalogForTesting(readResolumeCatalog(ARENA_TIMELINE, ARENA_STATIC));
    const row = addRow()!;
    expect(addClipPlacement('200', row, 2)).toBeTruthy();
    arena.status = { connected: true, connecting: false, generation: 3, armed: false, positionSec: 0, playing: false, error: '', programReady: true };
    useResolumeTimeline.setState({ status: arena.status, host: '192.168.1.20', port: 8080 });
    stops.push(startBackupTakeover());
    pageRole('standby');
    applyLiveState({ ...collectLiveState(), resolumeLive: true, arena: { connected: true, host: '192.168.1.20', port: 8080 } });
    await promote();
    await vi.waitFor(() => expect(useResolumeTimeline.getState().live).toBe(true));
    expect(arena.calls.filter(([n]) => n === 'resolumeTimelineArm')).toEqual([['resolumeTimelineArm', [true, true]]]);
    expect(arena.calls.some(([n]) => n === 'resolumeTimelineConnect')).toBe(false);   // read already: not connected again
  });
});

describe('a quit (X15, the page\'s side)', () => {
  it('a LIVE computer quitting to an armed STANDBY lets its own notes go, with no CC 123; with nobody armed, CC 123 as before', () => {
    for (const armed of [true, false]) {
      // an OVERRIDE's note: the page's quit closes the gates, then lets go of every note still sounding
      L = liveRig([...ROUTES, gateRoute('ovr', { src: 'AN·KICK', curve: 'kick', kind: 'MIDI', addr: 'MIDI NOTE 40 · ch 10' })]);
      setNotePortForTest(undefined);
      pageRole('live');
      useBackup.setState({ peer: { host: 'STAGE-B', designation: 'BACKUP', role: 'standby', version: '0.43.0', build: '160', heardAgoMs: 20, pageHz: 60, armed, inSync: true, compat: 'same' } });
      expect(setRouteOverride('ovr', 0.75)).toEqual({ ok: true, value: 0.75 });
      expect(soundingNotes()).toHaveLength(1);
      resetWire();
      window.dispatchEvent(new Event('pagehide'));
      const bytes = midiBytes('Notes');
      expect(bytes.filter((b) => (b[0] & 0xf0) === 0x80)).toEqual([[0x89, 40, 0]]);
      expect(bytes.some((b) => (b[0] & 0xf0) === 0xb0 && b[1] === 123)).toBe(!armed);
      useBackup.setState({ peer: null });
      pageRole('off');
      L.stop(); L = null;
    }
  });
});

describe('a demotion', () => {
  it('the notes this computer sounded go off on the wire, then nothing; Resolume reads LIVE off without a disarm', async () => {
    L = liveRig(ROUTES);
    setNotePortForTest(undefined);
    L.perf.at(60_000);
    stops.push(startBackupTakeover());
    useResolumeTimeline.setState({ live: true });
    L.frame();
    play();
    for (let i = 0; i < 120 && !soundingNotes().length; i++) L.frame();
    expect(soundingNotes()).toHaveLength(1);
    resetWire();
    pageRole('standby');                                          // the host held the outputs
    await runRoleSteps({ role: 'standby', epoch: 4, cause: 'handover', forced: false });
    expect(midiBytes('Notes')).toEqual([[0x89, 36, 0]]);
    expect(soundingNotes()).toEqual([]);
    expect(useResolumeTimeline.getState().live).toBe(false);
    expect(arena.calls).toEqual([]);
    resetWire();
    for (let i = 0; i < 120; i++) L.frame();
    expect(wire.events).toEqual([]);
  });
});
