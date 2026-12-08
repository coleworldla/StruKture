/**
 * ROUTING's MIDI CC port follows Settings › MIDI › Output device every time [0.45.0]: the chosen port while it is
 * connected, else the first — what the ROUTING row and SHOW CHECK say. Before, the first port found was kept: a show
 * from another computer, or a new choice of a port that is not connected, went on sending to the old one.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeMidiPort, midiBytes } from '@/test/gateTestKit';
import { midiCcOut } from './routing';
import { initMidi } from './midi';
import { useSettings } from '@/settings/settings';

const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
const set = (v: string) => useSettings.setState((s) => ({ set: { ...s.set, midiOut: v } }));
afterEach(() => { set('None'); });

describe('ROUTING CC output vs Settings › MIDI › Output device', () => {
  it('a chosen port, then one not connected: the first port, never the old choice; then None: the first; then a choice again', async () => {
    const B = fakeMidiPort('Lights B'), A = fakeMidiPort('Synth A');
    const acc = { outputs: new Map([['b', B], ['a', A]]), inputs: new Map(), onstatechange: null };
    Object.defineProperty(navigator, 'requestMIDIAccess', { value: vi.fn(() => Promise.resolve(acc)), configurable: true });
    set('Synth A');
    midiCcOut(); await flush();                     // ROUTING's own access, before MIDI is started: Synth A
    midiCcOut()?.send([0xb0, 1, 1]);
    initMidi(); await flush();                      // Settings › MIDI opened: midi.ts's access
    midiCcOut()?.send([0xb0, 2, 2]);
    set('Gone port');                               // a show from another computer
    midiCcOut()?.send([0xb0, 3, 3]);
    set('None');
    midiCcOut()?.send([0xb0, 4, 4]);
    set('Synth A');
    midiCcOut()?.send([0xb0, 5, 5]);
    expect(midiBytes('Synth A')).toEqual([[0xb0, 1, 1], [0xb0, 2, 2], [0xb0, 5, 5]]);
    expect(midiBytes('Lights B')).toEqual([[0xb0, 3, 3], [0xb0, 4, 4]]);
  });
});
