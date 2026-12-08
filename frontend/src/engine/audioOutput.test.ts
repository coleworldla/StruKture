import { describe, expect, it, vi } from 'vitest';
import { normalizeSink, outputDeviceList } from './audioOutput';
import { outputRouteNeeded, pickPlaybackBuffer, tcAlignedOffset, tcDriftAction, tcSideFor, timecodeSourceSide } from './clock';

describe('Settings › AUDIO › PLAYBACK', () => {
  it('lists the audio outputs with the system default first and numbers unnamed ones', () => {
    const list = outputDeviceList([
      { kind: 'audioinput', deviceId: 'mic1', label: 'Mic' },
      { kind: 'audiooutput', deviceId: 'default', label: '' },
      { kind: 'audiooutput', deviceId: 'a4c', label: 'Speakers (AUDIO4c)' },
      { kind: 'audiooutput', deviceId: 'hdmi', label: '' },
      { kind: 'audiooutput', deviceId: 'a4c', label: 'dup' },
    ]);
    expect(list.map((d) => d.id)).toEqual(['default', 'a4c', 'hdmi']);
    expect(list[1].name).toBe('Speakers (AUDIO4c)');
    expect(list[2].name).toBe('Output 2');
    expect(outputDeviceList([])).toEqual([{ id: 'default', name: 'System default output' }]);
    expect(normalizeSink('')).toBe('default');
    expect(normalizeSink('System default output')).toBe('default');
    expect(normalizeSink('a4c')).toBe('a4c');
  });

  it('picks the buffer that plays: solo, the music channel, or the original for STEREO / LEFT / RIGHT', () => {
    const music = { duration: 200, ch: 1 };
    const orig = { duration: 200, ch: 2 };
    const solo = { duration: 199.5, ch: 2 };
    expect(pickPlaybackBuffer('music', music, orig, null)).toBe(music);
    expect(pickPlaybackBuffer('stereo', music, orig, null)).toBe(orig);
    expect(pickPlaybackBuffer('left', music, orig, null)).toBe(orig);
    expect(pickPlaybackBuffer('right', music, null, null)).toBe(music);          // no original kept: the music channel
    expect(pickPlaybackBuffer('stereo', music, { duration: 90, ch: 2 }, null)).toBe(music); // a different file: never
    expect(pickPlaybackBuffer('stereo', music, orig, solo)).toBe(solo);           // a stem solo wins
  });

  it('the timecode output side is the one opposite the music channel, or the side set by hand', () => {
    expect(tcSideFor('right')).toBe('left');
    expect(tcSideFor('left')).toBe('right');
    expect(tcSideFor('stereo')).toBeNull();
    expect(tcSideFor(undefined)).toBeNull();
    expect(timecodeSourceSide('auto', 'left')).toBe('left');
    expect(timecodeSourceSide('auto', null)).toBeNull();
    expect(timecodeSourceSide('right', 'left')).toBe('right');
  });

  it('LEFT / RIGHT split only a stereo source: a mono (cached) buffer goes to both outputs as is', () => {
    expect(outputRouteNeeded('right', 2)).toBe(true);
    expect(outputRouteNeeded('left', 2)).toBe(true);
    expect(outputRouteNeeded('right', 1)).toBe(false);   // through the splitter the second side would be silence
    expect(outputRouteNeeded('stereo', 2)).toBe(false);
    expect(outputRouteNeeded('music', 2)).toBe(false);
  });

  it('the timecode branch starts on the music\'s heard position plus the lead, and the drift loop nudges or restarts', () => {
    expect(tcAlignedOffset(12.5, 0)).toBe(12.5);
    expect(tcAlignedOffset(12.5, 40)).toBeCloseTo(12.54, 6);
    expect(tcAlignedOffset(0.01, -40)).toBe(0);                 // never before the file's start
    expect(tcDriftAction(0)).toEqual({ restart: false, rateFactor: 1 });
    expect(tcDriftAction(0.001).rateFactor).toBeCloseTo(1.002, 6);
    expect(tcDriftAction(-0.01).rateFactor).toBeCloseTo(0.997, 6); // clamped at 0.3 %
    expect(tcDriftAction(0.05).restart).toBe(true);
  });
});

describe('Strukture TC Out [0.38.1]', () => {
  // the outputs a laptop lists right after installing VB-CABLE Pack45 (it also became the system default)
  const raw = [
    { kind: 'audiooutput', deviceId: 'default', label: 'Default - Speakers (VB-Audio Virtual Cable)' },
    { kind: 'audiooutput', deviceId: 'communications', label: 'Communications - Speaker (Realtek(R) Audio)' },
    { kind: 'audiooutput', deviceId: '1d7f', label: 'Speaker (Realtek(R) Audio)' },
    { kind: 'audiooutput', deviceId: 'e6d1', label: 'CABLE In 16 Ch (VB-Audio Virtual Cable)' },
    { kind: 'audiooutput', deviceId: '4acc', label: 'Speakers (VB-Audio Virtual Cable)' },
  ];

  it('finds the cable playback side (not its 16-channel twin, not the default alias), and a renamed one first', async () => {
    const { tcCableDevice, isTcCable } = await import('./audioOutput');
    expect(tcCableDevice(outputDeviceList(raw))?.id).toBe('4acc');
    const renamed = raw.map((d) => (d.deviceId === '4acc' ? { ...d, label: 'Strukture TC Out (VB-Audio Virtual Cable)' } : d));
    expect(tcCableDevice(outputDeviceList(renamed))?.name).toBe('Strukture TC Out (VB-Audio Virtual Cable)');
    expect(tcCableDevice(outputDeviceList(raw.filter((d) => !/VB-Audio/.test(d.label))))).toBeNull();
    expect(isTcCable('Speaker (Realtek(R) Audio)')).toBe(false);
    expect(isTcCable('StruKture TC Out')).toBe(true); // the Mac device
  });

  it('peekOutputDevices (SHOW CHECK) lists the outputs without asking for the media permission and writes no store [0.39.0]', async () => {
    const { peekOutputDevices, useAudioOutput } = await import('./audioOutput');
    const getUserMedia = vi.fn();
    const before = JSON.stringify(useAudioOutput.getState());
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { enumerateDevices: async () => raw, getUserMedia } });
    try {
      const p = await peekOutputDevices();
      expect(p?.named).toBe(true);
      expect(p?.defaultName).toBe('Speakers (VB-Audio Virtual Cable)');
      expect(p?.devices.map((d) => d.id)).toEqual(['default', 'communications', '1d7f', 'e6d1', '4acc']);
      // before the permission the labels come back blank: not named
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { enumerateDevices: async () => raw.map((d) => ({ ...d, label: '' })), getUserMedia } });
      expect((await peekOutputDevices())?.named).toBe(false);
      expect(getUserMedia).not.toHaveBeenCalled();
      expect(JSON.stringify(useAudioOutput.getState())).toBe(before);
    } finally { delete (navigator as { mediaDevices?: unknown }).mediaDevices; }
    expect(await peekOutputDevices()).toBeNull();
  });

  it('warns when the music would go into the cable', async () => {
    const { useAudioOutput } = await import('./audioOutput');
    const { musicIntoCable } = await import('@/settings/settings');
    useAudioOutput.setState({ devices: outputDeviceList(raw), defaultName: 'Speakers (VB-Audio Virtual Cable)' });
    expect(musicIntoCable({ outDev: 'default' })).toMatch(/virtual cable.*Windows default/);
    expect(musicIntoCable({ outDev: '1d7f' })).toBe('');
    expect(musicIntoCable({ outDev: '4acc' })).toMatch(/pick your speakers/);
  });
});
