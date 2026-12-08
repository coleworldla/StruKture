import { describe, expect, it } from 'vitest';
import { applySongChannel, monoFromChannel, songChannel, timecodeChannels } from './channel';
import { encodeLtc } from './ltc';
import { autoDetectLtc } from './songs';
import { songDataFor } from './state';
import { useApp } from '@/store/app';
import type { SongData } from './state';

/** A stand-in for a decoded AudioBuffer (jsdom has no Web Audio). */
function fakeBuffer(channels: Float32Array[], sampleRate = 48000): AudioBuffer {
  return {
    numberOfChannels: channels.length, length: channels[0].length, sampleRate, duration: channels[0].length / sampleRate,
    getChannelData: (i: number) => channels[i],
  } as unknown as AudioBuffer;
}

const L = new Float32Array([0.1, 0.2, 0.3, 0.4]);
const R = new Float32Array([-0.5, -0.6, -0.7, -0.8]);
const data = (buffer: AudioBuffer | null): SongData => ({ buffer, analysis: null, cues: [], notes: [], kfTracks: [], paramGroups: [], seeded: false, spec: null, specBuilding: false, specProg: 0 });

describe('per-song channel', () => {
  it('builds a mono buffer from one side and leaves mono files alone', () => {
    const st = fakeBuffer([L, R]);
    const left = monoFromChannel(st, 'left');
    expect(left.numberOfChannels).toBe(1);
    expect(Array.from(left.getChannelData(0))).toEqual(Array.from(L));
    expect(Array.from(monoFromChannel(st, 'right').getChannelData(0))).toEqual(Array.from(R));
    const mono = fakeBuffer([L]);
    expect(monoFromChannel(mono, 'right')).toBe(mono);
    expect(songChannel({ channel: 'left' })).toBe('left');
    expect(songChannel({ channel: 'weird' })).toBe('stereo');
    expect(songChannel(undefined)).toBe('stereo');
  });

  it('applies, switches and restores the channel without re-decoding', () => {
    const st = fakeBuffer([L, R]);
    const d = data(st);
    expect(applySongChannel({ channel: 'stereo' }, d)).toBe(false);          // nothing to do
    expect(applySongChannel({ channel: 'left' }, d)).toBe(true);
    expect(d.buffer!.numberOfChannels).toBe(1);
    expect(d.buffer!.getChannelData(0)[0]).toBeCloseTo(0.1);
    expect(d.stereo).toBe(st);                                               // original kept aside
    expect(applySongChannel({ channel: 'left' }, d)).toBe(false);           // idempotent
    expect(applySongChannel({ channel: 'right' }, d)).toBe(true);
    expect(d.buffer!.getChannelData(0)[0]).toBeCloseTo(-0.5);
    expect(applySongChannel({}, d)).toBe(true);                             // back to stereo
    expect(d.buffer).toBe(st);
    expect(d.stereo).toBeUndefined();
    // a mono file: the choice changes nothing about playback
    const dm = data(fakeBuffer([L]));
    expect(applySongChannel({ channel: 'right' }, dm)).toBe(false);
    expect(dm.buffer!.numberOfChannels).toBe(1);
  });

  it('offers the other side first as the timecode channel', () => {
    const d = data(fakeBuffer([L, R]));
    expect(timecodeChannels({ channel: 'left' }, d).map((c) => c.ch)).toEqual(['right']);
    expect(timecodeChannels({ channel: 'right' }, d).map((c) => c.ch)).toEqual(['left']);
    expect(timecodeChannels({}, d).map((c) => c.ch)).toEqual(['right', 'left']);
    applySongChannel({ channel: 'left' }, d);
    const tc = timecodeChannels({ channel: 'left' }, d);
    expect(tc[0].data[0]).toBeCloseTo(-0.5);                                 // read from the kept stereo, not the mono mix
    expect(timecodeChannels({}, data(null))).toEqual([]);
  });
});

describe('LTC auto-detect on first activation', () => {
  it('picks the music side and reads the TC offset when one channel carries timecode; leaves a chosen channel alone', () => {
    const sr = 48000;
    const ltc = encodeLtc({ sampleRate: sr, fps: 25, start: [2, 15, 0, 0], frames: 200 });
    const music = new Float32Array(ltc.length);
    for (let i = 0; i < music.length; i++) music[i] = Math.sin(i * 0.02) * 0.3;
    const i = useApp.getState().addSong({ name: 'client', dur: 8, bpm: null, nEv: null, source: 'C:/in/client.wav' }, { activate: false });
    const id = useApp.getState().songs[i].id;
    const d = songDataFor(id);
    d.buffer = fakeBuffer([ltc, music], sr);
    d.analysis = { dur: 8 } as never;
    expect(autoDetectLtc(i, d)).toBe(true);
    const sg = useApp.getState().songs[i];
    expect(sg.channel).toBe('right');                                          // LTC on the left → music is the right side
    expect(sg.tcOffset).toMatch(/^02:15:00:0[01]$/);
    expect(d.analysis).toBeNull();                                             // the stereo analysis no longer applies
    expect(autoDetectLtc(i, d)).toBe(false);                                   // once per decode
    // a song the user already set up keeps its channel; only a missing TC offset is filled in
    const k = useApp.getState().addSong({ name: 'manual', dur: 8, bpm: null, nEv: null, source: 'C:/in/m.wav', channel: 'left' }, { activate: false });
    const dk = songDataFor(useApp.getState().songs[k].id);
    dk.buffer = fakeBuffer([music, ltc], sr);
    expect(autoDetectLtc(k, dk)).toBe(true);
    expect(useApp.getState().songs[k].channel).toBe('left');
    expect(useApp.getState().songs[k].tcOffset).toMatch(/^02:15:00:0[01]$/);
    // plain stereo music: nothing happens
    const m = useApp.getState().addSong({ name: 'plain', dur: 8, bpm: null, nEv: null, source: '' }, { activate: false });
    const dm = songDataFor(useApp.getState().songs[m].id);
    dm.buffer = fakeBuffer([music, music], sr);
    expect(autoDetectLtc(m, dm)).toBe(false);
    expect(useApp.getState().songs[m].channel).toBeUndefined();
  });
});
