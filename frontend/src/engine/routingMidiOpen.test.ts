/**
 * MIDI routes before Web MIDI has opened [0.42.0]: an OVERRIDE set while MIDI is still opening goes out once it has opened
 * (the strip says it plays), and a MIDI NOTE route's first GATE opening is never the one that opens MIDI — the engine opens
 * it ahead, while Settings › MIDI › Output device names a port.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setRouteOverride } from './gateRuntime';
import { setNotePortForTest } from './noteOut';
import { play } from './clock';
import { gateRoute, midiBytes } from '@/test/gateTestKit';
import { beatSec, liveRig, type LiveRig } from '@/test/gateEdgesKit';

vi.mock('@/bridge/juce', async (orig) => ({ ...(await orig<typeof import('@/bridge/juce')>()), isNative: () => true, invoke: (await import('@/test/gateTestKit')).fakeInvoke }));
/** Web MIDI as the test opens it: not started, then started (still opening), then ready with its ports */
const midi = vi.hoisted(() => ({ started: false, ready: false }));
vi.mock('./midi', async (orig) => {
  const m = await orig<typeof import('./midi')>();
  const kit = await import('@/test/gateTestKit');
  const notes = kit.fakeMidiPort('Notes'), cc = kit.fakeMidiPort('CC Out');
  return {
    ...m,
    initMidi: () => { midi.started = true; },
    midiStarted: () => midi.started,
    midiAccessReady: () => midi.ready,
    midiOutputExact: (name: string) => (midi.ready && name === 'Notes' ? notes : null),
    midiOutput: () => (midi.ready ? cc : null),
  };
});

let L: LiveRig | null = null;
const rig = (routes: Parameters<typeof liveRig>[0]) => {
  L = liveRig(routes);
  setNotePortForTest(undefined);                                  // the real lookup: Output device "Notes" through Web MIDI
  return L;
};
beforeEach(() => { Object.assign(midi, { started: false, ready: false }); });
afterEach(() => { L?.stop(); L = null; });

describe('MIDI routes before Web MIDI has opened', () => {
  it('an OVERRIDE set while MIDI opens goes out once it is open — once, MIDI NOTE and MIDI CC', () => {
    const r = rig([
      gateRoute('note', { src: 'AN·KICK', curve: 'kick', kind: 'MIDI', addr: 'MIDI NOTE 40 · ch 10' }),
      gateRoute('cc', { kind: 'MIDI', addr: 'MIDI CC 20 · ch 1' }),
    ]);
    expect(setRouteOverride('note', 0.75)).toEqual({ ok: true, value: 0.75 });
    expect(setRouteOverride('cc', 0.5)).toEqual({ ok: true, value: 0.5 });
    expect(midiBytes()).toEqual([]);                              // nothing to send to yet
    r.frame();
    expect(midiBytes()).toEqual([]);
    midi.ready = true;                                            // Web MIDI answers
    r.frame();
    expect(midiBytes('Notes')).toEqual([[0x99, 40, 95]]);
    expect(midiBytes('CC Out')).toEqual([[0xb0, 20, 64]]);
    r.frame(); r.frame();
    expect(midiBytes()).toHaveLength(2);
  });

  it('a MIDI NOTE route\'s first opening plays: the engine opens MIDI ahead of it', () => {
    const r = rig([gateRoute('beat', { src: 'ON·BEAT', curve: 'on:beat', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10' })]);
    r.frame();                                                    // stopped: nothing to play yet
    midi.ready = midi.started;                                    // Web MIDI answers — when it was asked
    play();
    r.runTo(beatSec(1) + 0.05);
    expect(midiBytes('Notes')[0]?.slice(0, 2)).toEqual([0x99, 36]);
  });
});
