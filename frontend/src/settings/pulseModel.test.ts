import { describe, expect, it } from 'vitest';
import { defaultSettings, pulseModelFor, settingsRows, useSettings, type Settings } from './settings';
import { pulseNetStartOptions } from '@/engine/realtime';
import { useAppInfo } from '@/engine/appInfo';

describe('PulseNet is optional [0.18.0]', () => {
  it('defaults to OFF; a project saved before 0.18.0 opens OFF unless it named a model file of its own', () => {
    expect(defaultSettings().pulseModel).toBe('OFF');
    expect(pulseModelFor({})).toBe('OFF');
    expect(pulseModelFor({ pulsePath: '~/StruKture/models/pulsenet_v7.skmodel' })).toBe('OFF');   // the old placeholder default
    expect(pulseModelFor({ pulsePath: 'C:\\models\\mine.json' })).toBe('FILE');
    expect(pulseModelFor({ pulseModel: 'BUNDLED' })).toBe('BUNDLED');
    expect(pulseModelFor({ pulseModel: 'nonsense' })).toBe('OFF');
  });

  it('replace() repairs the legacy placeholder path and keeps a chosen mode', () => {
    const legacy = { ...defaultSettings(), pulsePath: '~/StruKture/models/pulsenet_v7.skmodel' } as Settings;
    useSettings.getState().replace(legacy);
    expect(useSettings.getState().set.pulsePath).toBe('');
    expect(useSettings.getState().set.pulseModel).toBe('OFF');
    useSettings.getState().replace({ ...defaultSettings(), pulseModel: 'BUNDLED' });
    expect(useSettings.getState().set.pulseModel).toBe('BUNDLED');
    useSettings.getState().replace(defaultSettings());
  });

  it('becomes the native start options: OFF sends no model, BUNDLED lets the shipped one load, FILE names a path', () => {
    expect(pulseNetStartOptions({ pulseModel: 'OFF', pulsePath: 'C:\\m\\a.json', pulseModelEvents: true })).toEqual({ pulseNetOff: true });
    expect(pulseNetStartOptions({})).toEqual({ pulseNetOff: true });
    expect(pulseNetStartOptions({ pulseModel: 'BUNDLED' })).toEqual({});
    expect(pulseNetStartOptions({ pulseModel: 'BUNDLED', pulseModelEvents: true })).toEqual({ experimentalModelEvents: true });
    expect(pulseNetStartOptions({ pulseModel: 'FILE', pulsePath: 'C:\\m\\a.json' })).toEqual({ pulseNetModelPath: 'C:\\m\\a.json' });
    expect(pulseNetStartOptions({ pulseModel: 'FILE', pulsePath: '/Users/x/a.json', pulseModelEvents: true })).toEqual({ pulseNetModelPath: '/Users/x/a.json', experimentalModelEvents: true });
    expect(pulseNetStartOptions({ pulseModel: 'FILE', pulsePath: 'relative.json' })).toEqual({ pulseNetOff: true });   // no usable file: like OFF
  });

  // [0.62.0] the public builds carry no trained weights: BUNDLED has nothing to load there
  it('runs BUNDLED as OFF in a build with no bundled model, and keeps the saved choice', () => {
    useAppInfo.setState({ bundledPulseNet: false });
    expect(pulseNetStartOptions({ pulseModel: 'BUNDLED' })).toEqual({ pulseNetOff: true });
    expect(pulseNetStartOptions({ pulseModel: 'BUNDLED', pulseModelEvents: true })).toEqual({ pulseNetOff: true });
    useSettings.getState().replace({ ...defaultSettings(), pulseModel: 'BUNDLED' });
    expect(useSettings.getState().set.pulseModel).toBe('BUNDLED');
    useSettings.getState().replace(defaultSettings());
    useAppInfo.setState({ bundledPulseNet: null });
  });

  it('BUNDLED is unchanged when the build has the model or it is not known yet', () => {
    for (const b of [true, null]) {
      useAppInfo.setState({ bundledPulseNet: b });
      expect(pulseNetStartOptions({ pulseModel: 'BUNDLED' })).not.toHaveProperty('pulseNetOff');
    }
    useAppInfo.setState({ bundledPulseNet: null });
  });

  it('offers BUNDLED disabled, with the reason, in a build with none', () => {
    useAppInfo.setState({ bundledPulseNet: false });
    useSettings.getState().replace({ ...defaultSettings(), pulseModel: 'BUNDLED' });
    const row = settingsRows('models', useSettings.getState()).find((r) => 'label' in r && r.label === 'PulseNet model');
    if (!row || row.kind !== 'select') throw new Error('no PulseNet select row');
    expect(row.opts.find((o) => o.v === 'BUNDLED')!.disabled).toBe(true);
    expect(row.opts.find((o) => o.v === 'OFF')!.disabled).toBeFalsy();
    expect(row.desc).toContain('No bundled model in this build — choose FILE');
    useAppInfo.setState({ bundledPulseNet: true });
    const withModel = settingsRows('models', useSettings.getState()).find((r) => 'label' in r && r.label === 'PulseNet model');
    if (!withModel || withModel.kind !== 'select') throw new Error('no PulseNet select row');
    expect(withModel.opts.find((o) => o.v === 'BUNDLED')!.disabled).toBeFalsy();
    expect(withModel.desc).not.toContain('No bundled model');
    useSettings.getState().replace(defaultSettings());
    useAppInfo.setState({ bundledPulseNet: null });
  });
});
