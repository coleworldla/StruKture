import { describe, expect, it } from 'vitest';
import { EMPTY_LTC, ltcLine, ltcRateLabel, parseLtcStatus, setLtcStatus, useLtcStatus } from './ltcStatus';

describe('LTC (audio in) status', () => {
  it('parses the native protocol state, tolerating the old stub', () => {
    expect(parseLtcStatus({ state: 'not implemented', message: 'reserved', lastPacketAgeMs: null })).toMatchObject({ state: 'not implemented', channel: 0, captureActive: false, lastPacketAgeMs: null });
    const s = parseLtcStatus({ state: 'online', message: 'LTC 30 fps on channel 2', captureActive: true, device: 'Audio4c', inputChannels: 4, channel: 2, frameCount: 120, measuredFps: 29.999, dropFrame: false, smpteRate: '30', timecode: '01:00:12:05', level: 0.62, lastPacketAgeMs: 12 });
    expect(s).toMatchObject({ state: 'online', channel: 2, inputChannels: 4, device: 'Audio4c', smpteRate: '30', timecode: '01:00:12:05', lastPacketAgeMs: 12 });
    expect(s.level).toBeCloseTo(0.62);
    expect(parseLtcStatus(undefined).channel).toBe(0);
  });

  it('labels the rate from the locked key, then from the measurement', () => {
    expect(ltcRateLabel({ smpteRate: '30', measuredFps: 30, dropFrame: false })).toBe('30 fps');
    expect(ltcRateLabel({ smpteRate: '29.97DF', measuredFps: 29.97, dropFrame: true })).toBe('29.97 DF');
    expect(ltcRateLabel({ smpteRate: '', measuredFps: 24.999, dropFrame: false })).toBe('25.00 fps');
    expect(ltcRateLabel({ smpteRate: '', measuredFps: 0, dropFrame: false })).toBe('');
  });

  it('writes one line for the panel', () => {
    expect(ltcLine(EMPTY_LTC).text).toContain('waiting for the host');
    const locked = ltcLine({ ...EMPTY_LTC, state: 'online', captureActive: true, device: 'Audio4c', inputChannels: 4, channel: 2, smpteRate: '30', timecode: '01:00:12:05', level: 0.62, lastPacketAgeMs: 10 });
    expect(locked.text).toBe('LTC · ch 2 of 4 · Audio4c · 30 fps · 01:00:12:05 · level 62%');
    const weak = ltcLine({ ...EMPTY_LTC, state: 'online', captureActive: true, channel: 1, smpteRate: '30', timecode: '05:45:41:24', level: 0.01, lastPacketAgeMs: 10 });
    expect(weak.text).toContain('LOW LEVEL');
    expect(weak.fg).toBe('#ffc94d');
    expect(locked.fg).toBe('#6ee7b7');
    const auto = ltcLine({ ...EMPTY_LTC, state: 'online', captureActive: true, autoChannel: true, channel: 2, inputChannels: 2, channelLevels: [0.01, 0.78], smpteRate: '30', timecode: '05:45:41:24', level: 0.78, lastPacketAgeMs: 10 });
    expect(auto.text).toBe('LTC · input 2 (auto) · 30 fps · 05:45:41:24 · level 78% · inputs 1% / 78%');
    const searching = ltcLine({ ...EMPTY_LTC, state: 'offline', captureActive: true, autoChannel: true, channel: 0, channelLevels: [0.01, 0.0], message: 'listening on all 2 inputs for LTC (levels 1% / 0%)', level: 0.01 });
    expect(searching.text).toContain('listening on 2 inputs');
    const stopped = ltcLine({ ...EMPTY_LTC, state: 'online', captureActive: true, channel: 1, smpteRate: '25', timecode: '00:10:00:00', level: 0.1, lastPacketAgeMs: 900 });
    expect(stopped.text).toContain('STOPPED');
    expect(stopped.fg).toBe('#ffc94d');
    const noCapture = ltcLine({ ...EMPTY_LTC, state: 'offline', channel: 1, message: 'arm CAPTURE in the REALTIME panel: LTC is read from the Settings > AUDIO input' });
    expect(noCapture.text).toBe('LTC · ch 1 · arm CAPTURE in the REALTIME panel: LTC is read from the Settings > AUDIO input');
    expect(noCapture.fg).toBe('#8a90a0');
    const silent = ltcLine({ ...EMPTY_LTC, state: 'offline', captureActive: true, inputChannels: 2, channel: 2, message: 'no LTC on channel 2 (silent)', level: 0 });
    expect(silent.text).toBe('LTC · ch 2 of 2 · no LTC on channel 2 (silent) · level 0%');
    expect(silent.fg).toBe('#ffc94d');
  });

  it('only bumps the store when something visible changed', () => {
    const rev0 = useLtcStatus.getState().rev;
    setLtcStatus({ ...EMPTY_LTC, state: 'offline', message: 'x' });
    const rev1 = useLtcStatus.getState().rev;
    expect(rev1).toBe(rev0 + 1);
    setLtcStatus({ ...EMPTY_LTC, state: 'offline', message: 'x', level: 0.005 });
    expect(useLtcStatus.getState().rev).toBe(rev1);
    setLtcStatus({ ...EMPTY_LTC, state: 'online', message: 'x', timecode: '00:00:01:00' });
    expect(useLtcStatus.getState().rev).toBe(rev1 + 1);
  });
});
