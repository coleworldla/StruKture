import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeOscReceiver, openOscReceiver, openOscReceivers, resetOscIn } from './oscIn';
import { resetIncoming, setIncomingOn, setIncomingPort, startIncoming, stopIncoming, useOscIncoming } from './oscIncoming';
import { audioSliceStatusLine, setAudioSlice, syncAudioSlice } from './plugins/audioslice';
import { bootShotz, resetShotzForTests, setShotz, syncShotz } from './plugins/shotz';
import { usePrefs } from '@/persist/prefs';
import { clearLog, logEntries } from '@/log/log';

/**
 * [0.64.0] One UDP port, one listener: a part that asks for a port another part of StruKture has open is told who, and
 * the one that listens is left alone. (Before, both said "listening", only the first heard anything, and switching the
 * second off closed the first one's port.)
 */
const said = () => logEntries().map((e) => `${e.level} ${e.src}: ${e.msg}`);
const wasAs = usePrefs.getState().audioslice;
beforeEach(async () => {
  vi.stubGlobal('fetch', async () => { throw new Error('no AudioSlice here'); });      // (its status is asked while the plugin is on)
  resetOscIn(); resetIncoming(); clearLog();
  usePrefs.setState({ oscInPort: 9010, audioslice: { ...wasAs, on: false, listenPort: '9722' } });
  await syncAudioSlice();
});
afterEach(async () => {
  usePrefs.setState({ audioslice: { ...wasAs, on: false } });
  await syncAudioSlice();
  usePrefs.setState({ oscInPort: 9010, oscInOn: false, audioslice: wasAs });
  resetIncoming(); resetOscIn(); delete window.__JUCE__;
  vi.unstubAllGlobals();
});

describe('a UDP port another part listens on', () => {
  it('OSC INCOMING on AudioSlice\'s port: refused with the name, AudioSlice keeps its receiver', async () => {
    setAudioSlice({ on: true });
    await syncAudioSlice();
    usePrefs.setState({ oscInPort: 9722 });
    expect(await startIncoming()).toBe(false);
    expect(useOscIncoming.getState()).toMatchObject({ on: false, port: 9722, error: 'AudioSlice already listens on UDP 9722' });
    expect(said()).toContain('error osc: INCOMING · AudioSlice already listens on UDP 9722 — pick another port');
    // OFF, and the chip clicked twice, leave the other one's port open
    await stopIncoming();
    await setIncomingOn(true);
    await setIncomingOn(false);
    expect(openOscReceivers()).toEqual([{ port: 9722, label: 'audioslice' }]);
  });

  it('AudioSlice on OSC INCOMING\'s port: refused with the name, in the LOG and on its status line', async () => {
    expect(await startIncoming()).toBe(true);
    setAudioSlice({ on: true, listenPort: '9010' });
    await syncAudioSlice();
    expect(said()).toContain('error audioslice: could not listen on UDP 9010 · OSC INCOMING already listens on UDP 9010 — pick another port in Settings › PLUGINS');
    expect(audioSliceStatusLine(1e9)).toEqual({ text: 'OSC INCOMING already listens on UDP 9010: pick another port', fg: '#f36f7c' });
    // switched off again, INCOMING still listens
    setAudioSlice({ on: false });
    await syncAudioSlice();
    expect(openOscReceivers()).toEqual([{ port: 9010, label: 'incoming:9010' }]);
    // on a port of its own the refusal is gone
    setAudioSlice({ on: true, listenPort: '9722' });
    await syncAudioSlice();
    expect(openOscReceivers()).toContainEqual({ port: 9722, label: 'audioslice' });
    expect(audioSliceStatusLine(1e9).text).not.toContain('pick another port');
  });

  it('OSC INCOMING moved onto the SHOTZ plugin\'s port gets it: the plugin lets go, and has it back once INCOMING moved on', async () => {
    const wasShotz = usePrefs.getState().shotz;
    const stop = bootShotz();
    try {
      setShotz({ on: true, listenPort: '9120' });
      await syncShotz();
      await setIncomingOn(true);
      await setIncomingPort(9120);
      await syncShotz();
      expect(useOscIncoming.getState()).toMatchObject({ on: true, port: 9120, error: '' });
      expect(openOscReceivers()).toEqual([{ port: 9120, label: 'incoming:9120' }]);
      await setIncomingPort(9010);
      await vi.waitFor(() => expect(openOscReceivers()).toEqual(expect.arrayContaining([{ port: 9010, label: 'incoming:9010' }, { port: 9120, label: 'shotz' }])), { timeout: 3000 });
    } finally {
      setShotz({ on: false });
      await syncShotz();
      stop();
      usePrefs.setState({ shotz: wasShotz });
      resetShotzForTests();
    }
  });

  it('two parts asking at the same moment: one gets it', async () => {
    window.__JUCE__ = { backend: { emitEvent: () => undefined, addEventListener: () => undefined, invoke: async () => ({ ok: true }) } } as never;
    const r = await Promise.all([openOscReceiver(9300, 'audioslice'), openOscReceiver(9300, 'incoming:9300')]);
    expect(r.map((x) => x.ok)).toEqual([true, false]);
    expect(openOscReceivers()).toEqual([{ port: 9300, label: 'audioslice' }]);
    await closeOscReceiver(9300, 'incoming:9300');
    expect(openOscReceivers()).toHaveLength(1);
    await closeOscReceiver(9300, 'audioslice');
    expect(openOscReceivers()).toEqual([]);
  });

  it('a port another program holds is not remembered as open', async () => {
    window.__JUCE__ = { backend: { emitEvent: () => undefined, addEventListener: () => undefined, invoke: async () => ({ error: 'could not bind' }) } } as never;
    expect(await openOscReceiver(9300, 'audioslice')).toEqual({ ok: false, error: 'could not bind' });
    expect(openOscReceivers()).toEqual([]);
  });
});
