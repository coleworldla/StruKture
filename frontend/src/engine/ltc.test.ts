import { describe, expect, it } from 'vitest';
import { decodeLtc, describeLtc, encodeLtc, frameTc, ltcOffsetAtZero, nearestRate } from './ltc';

describe('LTC decoder', () => {
  it('decodes 25 fps timecode with a silent lead and finds the offset at sample zero', () => {
    const data = encodeLtc({ sampleRate: 48000, fps: 25, start: [1, 0, 0, 0], frames: 100, leadSec: 0.3 });
    const r = decodeLtc(data, 48000);
    expect(r).not.toBeNull();
    expect(r!.frames.length).toBeGreaterThanOrEqual(98);
    // the first transition out of silence is indistinguishable from the resting level, so decoding starts at frame 0 or 1
    const f0 = r!.frames[0];
    expect(['01:00:00:00', '01:00:00:01']).toContain(frameTc(f0));
    expect(r!.frames[1].f).toBe(f0.f + 1);
    expect(f0.startSample / 48000).toBeCloseTo(0.3 + f0.f / 25, 2);
    expect(r!.rate).toBe('25');
    expect(r!.measuredFps).toBeCloseTo(25, 1);
    // 0.3 s before 01:00:00:00 = 7.5 frames → 00:59:59:17 or :18
    expect(['00:59:59:17', '00:59:59:18']).toContain(ltcOffsetAtZero(r!));
    expect(describeLtc(r!)).toMatch(/first 01:00:00:0[01] at 0\.3[04] s/);
  });

  it('survives inverted polarity, low level and noise; reads 30 fps and the drop-frame flag', () => {
    const data = encodeLtc({ sampleRate: 44100, fps: 30, df: true, start: [0, 12, 30, 15], frames: 90, level: 0.2, invert: true, noise: 0.05 });
    const r = decodeLtc(data, 44100);
    expect(r).not.toBeNull();
    expect(['00:12:30:15', '00:12:30:16']).toContain(frameTc(r!.frames[0]));
    expect(r!.df).toBe(true);
    expect(r!.rate).toBe('29.97 DF');
    expect(ltcOffsetAtZero(r!)).toBe('00:12:30:15');
    expect(r!.frames.length).toBeGreaterThanOrEqual(88);
  });

  it('tells 29.97 from 30 by measured rate and returns null for music or silence', () => {
    expect(nearestRate(29.972, false)).toBe('29.97 NDF');
    expect(nearestRate(30.001, false)).toBe('30');
    expect(nearestRate(23.98, false)).toBe('23.976');
    expect(nearestRate(24.6, true)).toBe('29.97 DF');
    const data = encodeLtc({ sampleRate: 48000, fps: 29.97, start: [0, 0, 0, 0], frames: 150 });
    expect(decodeLtc(data, 48000)!.rate).toBe('29.97 NDF');
    const tone = new Float32Array(48000);
    for (let i = 0; i < tone.length; i++) tone[i] = Math.sin(i * 0.05) * 0.5 + Math.sin(i * 0.31) * 0.2;
    expect(decodeLtc(tone, 48000)).toBeNull();
    expect(decodeLtc(new Float32Array(48000), 48000)).toBeNull();
    expect(decodeLtc(new Float32Array(100), 48000)).toBeNull();
  });
});
