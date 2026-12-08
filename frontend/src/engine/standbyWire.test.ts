/**
 * BACKUP STRUKTURE [0.43.0] — a STANDBY computer's wire is empty. Its page holds every path (backupGate), and through a
 * playing song with OSC, MIDI CC, MIDI NOTE and DMX routes, BEAT GATES, an OVERRIDE set, changed and released, BLACKOUT
 * on and off, a PANIC (refused), TRANSPORT OUT's play and seek and a LightAct cue, nothing reaches the host: no oscBatch,
 * no artnetDmx, no MIDI byte — and no warn line from the senders, which only count what they held. At the takeover the
 * next frame sends, each standing OVERRIDE goes out once, a gate window the STANDBY opened closes on time on the wire,
 * and no note sounds twice.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyMirroredOverrides, releaseRouteOverride, setRouteOverride } from './gateRuntime';
import { setNotePortForTest } from './noteOut';
import { asTransportMirror, now, play, seekTo, setTransportOwner, useTransport } from './clock';
import { panic, toggleBlackout, usePerform } from './perform';
import { startTransportOut, transportOutTick } from './transportOut';
import { startBackupTakeover } from './backupTakeover';
import { resetBackupHooksForTest, runRoleSteps } from './backupHooks';
import { takeHeldCounts } from './backupGate';
import { defaultTransportApps } from '@/settings/transportPresets';
import { logEntries } from '@/log/log';
import { gateRoute, midiBytes, noteInvariant, pageRole, wire, type WireEvent } from '@/test/gateTestKit';
import { beats, every, gateOf, liveRig, oscTo, type LiveRig } from '@/test/gateEdgesKit';

vi.mock('@/bridge/juce', async (orig) => ({ ...(await orig<typeof import('@/bridge/juce')>()), isNative: () => true, invoke: (await import('@/test/gateTestKit')).fakeInvoke }));
vi.mock('./midi', async (orig) => {
  const m = await orig<typeof import('./midi')>();
  const kit = await import('@/test/gateTestKit');
  const notes = kit.fakeMidiPort('Notes'), cc = kit.fakeMidiPort('CC Out');
  return { ...m, initMidi: () => undefined, midiStarted: () => true, midiAccessReady: () => true, midiOutputExact: (name: string) => (name === 'Notes' ? notes : null), midiOutput: () => cc };
});

const SONG = 'edge-song';
/** beat n's GATE window of the EDGES route: from the beat, half a beat (0.25 s) */
const BEAT0 = 0.137;
const ROUTES = [
  gateRoute('osc'),
  gateRoute('cc', { kind: 'MIDI', addr: 'MIDI CC 20 · ch 1' }),
  gateRoute('note', { src: 'ON·BEAT', curve: 'on:beat', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10' }),
  gateRoute('dmx', { kind: 'DMX', addr: 'Art-Net U1 · Ch 5' }),
  gateRoute('edges', { gate: gateOf({ length: beats(0.5), repeat: every(1) }) }),
  gateRoute('ovr', { src: 'AN·KICK', curve: 'kick', kind: 'MIDI', addr: 'MIDI NOTE 40 · ch 10' }),
];
/** TRANSPORT OUT to LightAct on this computer, with a cue at 10 s in the song */
const apps = () => defaultTransportApps().map((a) => (a.id === 'tapp_lightact' ? { ...a, on: true, host: '127.0.0.1', songCues: { [SONG]: [{ id: 'c1', cue: '1.2.3', at: 10, name: 'Verse' }] } } : a));

let L: LiveRig | null = null;
let stopOut: (() => void) | null = null;
let stopTakeover: (() => void) | null = null;
afterEach(() => {
  setTransportOwner('local', 'test');
  pageRole('off');
  stopOut?.(); stopOut = null;
  stopTakeover?.(); stopTakeover = null;
  resetBackupHooksForTest();
  usePerform.setState({ blackout: false });
  L?.stop(); L = null;
});

/** a frame as tick.ts runs it, TRANSPORT OUT's tick after it */
function frame(): { t: number; events: WireEvent[] } {
  const from = wire.events.length;
  const f = L!.frame();
  transportOutTick(now(), useTransport.getState().playing);
  return { t: f.t, events: wire.events.slice(from) };
}
function runFor(sec: number): void { for (let i = 0, n = Math.round(sec * 60); i < n; i++) frame(); }
const flushMicrotasks = () => new Promise<void>((r) => queueMicrotask(r));

describe('a STANDBY computer sends nothing', () => {
  it('through a playing song, every kind of route, OVERRIDEs, BLACKOUT, PANIC and TRANSPORT OUT — then the takeover', async () => {
    L = liveRig(ROUTES, { transportApps: apps() });
    setNotePortForTest(undefined);                                // the real lookup: Settings › MIDI › Output device "Notes"
    L.perf.at(60_000);                                            // past any DMX frame an earlier test sent (the 25 ms floor)
    pageRole('standby');
    setTransportOwner('mirror', 'test');                          // the STANDBY's transport moves only as it follows
    stopOut = startTransportOut();
    takeHeldCounts();
    const mark = logEntries().length;

    frame();
    asTransportMirror(() => play());
    await flushMicrotasks();                                      // TRANSPORT OUT hears the play
    runFor(1.5);
    // the LIVE computer's OVERRIDEs, as its live state carries them: set, changed, one released
    applyMirroredOverrides([{ routeId: 'ovr', value: 0.75 }, { routeId: 'osc', value: 0.3 }]);
    runFor(0.2);
    applyMirroredOverrides([{ routeId: 'ovr', value: 0.5 }, { routeId: 'osc', value: 0.4 }]);
    runFor(0.2);
    applyMirroredOverrides([{ routeId: 'ovr', value: 0.5 }]);
    runFor(0.2);
    // set and released here as well: still nothing leaves
    expect(setRouteOverride('cc', 0.6)).toEqual({ ok: true, value: 0.6 });
    runFor(0.1);
    expect(releaseRouteOverride('cc', 'by hand')).toBe(true);
    // BLACKOUT: the button is refused; the LIVE computer's BLACKOUT arrives as state
    toggleBlackout();
    expect(usePerform.getState().blackout).toBe(false);
    usePerform.setState({ blackout: true });
    runFor(0.6);
    usePerform.setState({ blackout: false });
    runFor(0.6);
    // PANIC is refused: the transport plays on, nothing is zeroed
    panic();
    expect(useTransport.getState().playing).toBe(true);
    // TRANSPORT OUT's seek, and a LightAct cue crossed
    asTransportMirror(() => seekTo(9.5));
    await flushMicrotasks();
    runFor(1);
    expect(now()).toBeGreaterThan(10);

    expect(wire.events).toEqual([]);
    const held = takeHeldCounts();
    expect(held.osc).toBeGreaterThan(0);
    expect(held.dmx).toBeGreaterThan(0);
    expect(held.midi).toBeGreaterThan(0);
    const lines = logEntries().slice(mark);
    expect(lines.filter((e) => (e.src === 'osc' || e.src === 'artnet') && e.level === 'warn')).toEqual([]);
    expect(lines.filter((e) => e.src === 'transport' && e.msg.startsWith('→'))).toEqual([]);
    // the LIVE computer's OVERRIDEs and BLACKOUT are its LOG's: none of them is a line here
    expect(lines.filter((e) => /BLACKOUT · note-off|\/g\/osc · OVERRIDE|MIDI NOTE 40 · ch 10 · OVERRIDE/.test(e.msg))).toEqual([]);
    // the two refusals, said (one line ×2 when nothing came between them)
    const refused = lines.map((e) => /^STANDBY — BLACKOUT and PANIC are the LIVE computer's; this one sends nothing(?: ×(\d+))?$/.exec(e.msg)).filter((m) => !!m);
    expect(refused.reduce((n, m) => n + Number(m![1] ?? 1), 0)).toBe(2);

    // inside a GATE window of the EDGES route, the takeover: the host opened the outputs, the promote steps run
    for (let i = 0; i < 120; i++) { const p = (now() - BEAT0) % 0.5; if (p > 0.05 && p < 0.12) break; frame(); }
    const openedAt = BEAT0 + Math.floor((now() - BEAT0) / 0.5) * 0.5;
    stopTakeover = startBackupTakeover();
    pageRole('live');
    setTransportOwner('local', 'test');
    await runRoleSteps({ role: 'live', epoch: 3, cause: 'quiet', forced: false });

    const first = frame();
    expect(first.events.some((e) => e.kind === 'osc' && e.batch.some((p) => p.address === '/g/osc'))).toBe(true);   // the stream, at once
    expect(first.events.some((e) => e.kind === 'dmx')).toBe(true);
    expect(first.events.some((e) => e.kind === 'midi' && e.port === 'CC Out')).toBe(true);
    const after: { t: number; events: WireEvent[] }[] = [first];
    for (let i = 0; i < 120; i++) after.push(frame());
    // the standing OVERRIDE, once
    expect(midiBytes('Notes').filter((b) => b[0] === 0x99 && b[1] === 40)).toEqual([[0x99, 40, 64]]);
    // the EDGES window the STANDBY opened closes on the wire at its end — and no opening is sent for it
    const edges = after.flatMap((f) => oscTo(f.events, '/g/edges').map((p) => ({ t: f.t, v: p.args[0] })));
    expect(edges[0].v).toEqual({ f: 0 });
    expect(edges[0].t).toBeGreaterThanOrEqual(openedAt + 0.25 - 1e-9);
    expect(edges[0].t).toBeLessThan(openedAt + 0.25 + 1 / 60 + 1e-6);
    expect(edges.slice(1).some((e) => (e.v as { f: number }).f > 0)).toBe(true);   // the next beats open again
    expect(noteInvariant()).toBe('');
  });
});
