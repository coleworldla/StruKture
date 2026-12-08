import { beforeEach, describe, expect, it, vi } from 'vitest';

// a Mac: the app (isNative) with a page that has no AudioContext.setSinkId (jsdom has no AudioContext at all)
const native = vi.hoisted(() => {
  const calls: { name: string; args: unknown[] }[] = [];
  let outputs = [{ type: 'CoreAudio', name: 'MacBook Pro Speakers' }, { type: 'CoreAudio', name: 'StruKture TC Out' }];
  let installed = true;
  return {
    calls,
    setOutputs: (o: { type: string; name: string }[]) => { outputs = o; },
    setInstalled: (v: boolean) => { installed = v; },
    invoke: vi.fn(async (name: string, args: unknown[] = []) => {
      calls.push({ name, args });
      if (name === 'timecodeLtcOutDevices') return { outputs };
      if (name === 'tcDeviceStatus') return { supported: true, installed, bundled: true, path: '/Library/Audio/Plug-Ins/HAL/StruKtureTC.driver' };
      if (name === 'timecodeLtcOut') {
        const c = args[0] as { enabled: boolean; device: string; channel: string };
        return { state: c.enabled ? 'running' : 'off', device: c.device || 'MacBook Pro Speakers', deviceType: 'CoreAudio', sampleRate: 48000, outputLatencyMs: 12, channels: 2, channel: 0, leadMs: 0, error: '', renderedFrames: 0 };
      }
      return null;
    }),
  };
});

vi.mock('@/bridge/juce', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/bridge/juce')>(),
  isNative: () => true,
  invoke: native.invoke,
}));

import { applyNativeLtc, nativeLtcConfig, nativeLtcMode, nativeTcOut, refreshNativeLtcDevices, refreshTcDevice, uniqueOutputs, useNativeLtc } from './nativeLtc';
import { tcConfig } from './audioOutput';
import { defaultSettings, ltcOutLine, mergeSavedSettings, nativeLtcHeardWarning, nativeTcOutLine, settingsRows, useSettings } from '@/settings/settings';

describe('LTC OUT through StruKture\'s audio engine (a Mac) [0.38.1]', () => {
  beforeEach(() => {
    native.calls.length = 0;
    native.setInstalled(true);
    native.setOutputs([{ type: 'CoreAudio', name: 'MacBook Pro Speakers' }, { type: 'CoreAudio', name: 'StruKture TC Out' }]);
    useSettings.setState({ set: { ...defaultSettings(), tcOutOn: true } });
  });

  it('is the mode where the page cannot route its own timecode, and the page\'s LTC stays off there', () => {
    expect(nativeLtcMode()).toBe(true);
    expect(tcConfig({ tcOutOn: true }, undefined, true).on).toBe(false);
    expect(tcConfig({ tcOutOn: true }, undefined, false).on).toBe(true);
  });

  it('lists each output once and finds StruKture TC Out', () => {
    const list = uniqueOutputs([{ type: 'Windows Audio', name: 'A' }, { type: 'DirectSound', name: 'A' }, { type: 'CoreAudio', name: 'StruKture TC Out' }, { type: 'x', name: '' }]);
    expect(list.map((d) => d.name)).toEqual(['A', 'StruKture TC Out']);
    expect(nativeTcOut(list)?.name).toBe('StruKture TC Out');
    expect(nativeTcOut([{ type: 'CoreAudio', name: 'MacBook Pro Speakers' }])).toBeNull();
  });

  it('sends the LTC OUT settings, once per change', async () => {
    // no lead: the Generator's clock carries it already
    expect(nativeLtcConfig({ tcOutOn: true, tcOutNative: 'StruKture TC Out', tcOutCh: '9', tcOutLevelDb: -12 }))
      .toEqual({ enabled: true, device: 'StruKture TC Out', channel: 'both', levelDb: -12 });
    useSettings.setState({ set: { ...useSettings.getState().set, tcOutNative: 'StruKture TC Out' } });
    await applyNativeLtc();
    await applyNativeLtc();
    const sent = native.calls.filter((c) => c.name === 'timecodeLtcOut');
    expect(sent).toHaveLength(1);
    expect(sent[0].args[0]).toMatchObject({ enabled: true, device: 'StruKture TC Out', channel: 'both', reopen: false });
    expect(useNativeLtc.getState().status?.state).toBe('running');
    await applyNativeLtc(true);
    expect(native.calls.filter((c) => c.name === 'timecodeLtcOut').pop()?.args[0]).toMatchObject({ reopen: true });
  });

  it('says where the LTC goes, and warns when it shares the music\'s speakers', async () => {
    await refreshNativeLtcDevices();
    await refreshTcDevice();
    useSettings.setState({ set: { ...useSettings.getState().set, tcOutNative: '' } });
    await applyNativeLtc();
    expect(nativeTcOutLine({ tcOutOn: true, tcOutNative: '' })).toMatch(/^installed · StruKture TC Out/);
    expect(nativeTcOutLine({ tcOutOn: true, tcOutNative: 'StruKture TC Out' })).toMatch(/^LTC goes into StruKture TC Out/);
    expect(nativeLtcHeardWarning({ tcOutOn: true, tcOutNative: '', tcOutCh: 'both' })).toMatch(/you will hear it/);
    expect(nativeLtcHeardWarning({ tcOutOn: true, tcOutNative: '', tcOutCh: '3' })).toBe('');
    expect(nativeLtcHeardWarning({ tcOutOn: true, tcOutNative: 'StruKture TC Out', tcOutCh: 'both' })).toBe('');
    expect(ltcOutLine(useSettings.getState().set)).toMatch(/StruKture's audio engine.*MacBook Pro Speakers.*you will hear it/);
  });

  it('offers INSTALL when StruKture TC Out is not there, and SEND LTC TO it when it is', async () => {
    native.setOutputs([{ type: 'CoreAudio', name: 'MacBook Pro Speakers' }]);
    native.setInstalled(false);
    await refreshNativeLtcDevices();
    await refreshTcDevice();
    let rows = settingsRows('tc', useSettings.getState());
    expect(rows.some((r) => r.kind === 'action' && /INSTALL STRUKTURE TC OUT/.test(r.label))).toBe(true);
    expect(nativeTcOutLine({ tcOutOn: true, tcOutNative: '' })).toMatch(/^not installed/);
    // the page's own rows are gone: no FILE / side choice, the native device list instead
    expect(rows.some((r) => 'label' in r && r.label === 'File timecode side')).toBe(false);
    const dev = rows.find((r) => r.kind === 'select' && r.label === 'LTC device');
    expect(dev && dev.kind === 'select' ? dev.opts.map((o) => o.name) : []).toEqual(['Default output', 'MacBook Pro Speakers']);

    native.setOutputs([{ type: 'CoreAudio', name: 'MacBook Pro Speakers' }, { type: 'CoreAudio', name: 'StruKture TC Out' }]);
    native.setInstalled(true);
    await refreshNativeLtcDevices();
    await refreshTcDevice();
    rows = settingsRows('tc', useSettings.getState());
    const send = rows.find((r) => r.kind === 'action' && /SEND LTC TO STRUKTURE TC OUT/.test(r.label));
    expect(send).toBeTruthy();
    if (send && send.kind === 'action') send.act();
    expect(useSettings.getState().set.tcOutNative).toBe('StruKture TC Out');
    expect(useSettings.getState().set.tcOutCh).toBe('both');
  });

  it('keeps the device a project saved, and this Mac\'s own when a project names none (older, or saved on Windows)', () => {
    const cur = { ...defaultSettings(), tcOutNative: 'StruKture TC Out' };
    expect(mergeSavedSettings(cur, {}).tcOutNative).toBe('StruKture TC Out');
    expect(mergeSavedSettings(cur, { tcOutNative: '' }).tcOutNative).toBe('StruKture TC Out');
    expect(mergeSavedSettings(cur, { tcOutNative: 'MOTU 828' }).tcOutNative).toBe('MOTU 828');
    expect(mergeSavedSettings(defaultSettings(), {}).tcOutNative).toBe('');
  });

  it('warns about an LTC channel the device does not have', async () => {
    useSettings.setState({ set: { ...useSettings.getState().set, tcOutNative: 'StruKture TC Out', tcOutCh: '3' } });
    await applyNativeLtc(true);
    expect(ltcOutLine(useSettings.getState().set)).toMatch(/has 2 outputs — LTC on CH 3 goes nowhere/);
  });

  it('lights the TIMECODE panel\'s LTC chip from the native engine', async () => {
    const { nativeLtcLive } = await import('./nativeLtc');
    useSettings.setState({ set: { ...useSettings.getState().set, tcOutNative: 'StruKture TC Out', tcOutCh: 'both' } });
    await applyNativeLtc(true);
    expect(nativeLtcLive(true, false)).toBe(true);
    expect(nativeLtcLive(false, true)).toBe(true);
    expect(nativeLtcLive(false, false)).toBe(false);
  });
});
