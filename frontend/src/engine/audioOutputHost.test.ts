/**
 * Settings › AUDIO › Output device on a Mac [0.66.0]: the page cannot move its sound (no AudioContext.setSinkId), so the
 * host sets the Mac's own output. A page that can is never asked to.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ native: true, calls: [] as [string, unknown[]][], state: {} as Record<string, unknown> }));
vi.mock('@/bridge/juce', async (orig) => ({
  ...(await orig<typeof import('@/bridge/juce')>()),
  isNative: () => host.native,
  hasNativeFunction: (n: string) => n.startsWith('audioOutput'),
  invoke: (name: string, args: unknown[] = []) => {
    host.calls.push([name, args]);
    if (name === 'audioOutputSelect') {
      const id = args[0] as string;
      if (id === 'gone') return Promise.resolve({ ...host.state, error: 'that output is not connected' });
      host.state = { ...host.state, chosen: id === 'default' ? '' : id, current: id === 'default' ? 'spk' : id, currentName: id === 'default' ? 'Speakers' : 'Interface' };
    }
    return Promise.resolve(host.state);
  },
}));

import { applyOutputDevice, hostOutputMode, peekOutputDevices, refreshOutputDevices, useAudioOutput } from './audioOutput';

const w = window as unknown as { AudioContext?: unknown };
const had = w.AudioContext;
beforeEach(() => {
  w.AudioContext = class {};
  host.native = true; host.calls = [];
  host.state = { supported: true, devices: [{ id: 'spk', name: 'Speakers' }, { id: 'if', name: 'Interface' }], current: 'spk', currentName: 'Speakers', chosen: '' };
  useAudioOutput.setState({ devices: [], sink: '', error: '', defaultName: '' });
});
afterEach(() => { w.AudioContext = had; });

describe('the music output the host sets', () => {
  it('only where the page cannot: in the app, with no setSinkId', () => {
    expect(hostOutputMode()).toBe(true);
    host.native = false;
    expect(hostOutputMode()).toBe(false);
    host.native = true;
    w.AudioContext = class { setSinkId() { /* Chromium */ } };
    expect(hostOutputMode()).toBe(false);
    w.AudioContext = undefined;                              // no audio at all: nothing to move
    expect(hostOutputMode()).toBe(false);
  });

  it('lists the Mac\'s outputs, the system default first with the name it has now', async () => {
    expect((await refreshOutputDevices()).map((d) => d.id)).toEqual(['default', 'spk', 'if']);
    expect(useAudioOutput.getState().defaultName).toBe('Speakers');
    expect(await peekOutputDevices()).toMatchObject({ defaultName: 'Speakers', named: true });
  });

  it('sets a device, says why it could not, and goes back to the default', async () => {
    await applyOutputDevice('default');
    expect(host.calls).toEqual([]);                          // nothing was ever moved
    await applyOutputDevice('if');
    expect(host.calls).toEqual([['audioOutputSelect', ['if']]]);
    expect(useAudioOutput.getState()).toMatchObject({ sink: 'if', error: '', defaultName: '' });
    await applyOutputDevice('gone');
    expect(useAudioOutput.getState()).toMatchObject({ sink: 'if', error: 'that output is not connected' });
    await applyOutputDevice('default');
    expect(useAudioOutput.getState()).toMatchObject({ sink: 'default', error: '', defaultName: 'Speakers' });
  });
});
