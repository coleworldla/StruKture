/**
 * A gated MIDI CC route before ROUTING's MIDI CC output has opened [0.42.0]: the output opens through the browser's own
 * Web MIDI request (routing.ts ensureMidi, as CC routes have always gone), which answers later — so the engine asks for it
 * ahead, and the route's first GATE opening is never the one that asks.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { play } from './clock';
import { fakeMidiPort, gateRoute, midiBytes } from '@/test/gateTestKit';
import { beatSec, liveRig, type LiveRig } from '@/test/gateEdgesKit';

vi.mock('@/bridge/juce', async (orig) => ({ ...(await orig<typeof import('@/bridge/juce')>()), isNative: () => true, invoke: (await import('@/test/gateTestKit')).fakeInvoke }));

let L: LiveRig | null = null;
afterEach(() => {
  L?.stop(); L = null;
  delete (navigator as { requestMIDIAccess?: unknown }).requestMIDIAccess;
});

describe('a gated MIDI CC route before its output has opened', () => {
  it('its first opening goes out: the engine opens the CC output ahead of it', async () => {
    const cc = fakeMidiPort('Desk');
    const ask = vi.fn(() => Promise.resolve({ outputs: new Map([['desk', cc]]) }));
    Object.defineProperty(navigator, 'requestMIDIAccess', { value: ask, configurable: true });
    L = liveRig([gateRoute('beat', { src: 'ON·BEAT', curve: 'on:beat', kind: 'MIDI', addr: 'MIDI CC 20 · ch 1' })], { midiOut: 'Desk' });
    L.frame();                                                    // stopped: nothing to send yet
    await Promise.resolve(); await Promise.resolve();             // Web MIDI answers — when it was asked
    play();
    L.runTo(beatSec(1) + 0.05);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(midiBytes('Desk')[0]).toEqual([0xb0, 20, 127]);
  });
});
