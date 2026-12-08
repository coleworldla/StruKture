import { describe, expect, it, vi } from 'vitest';
import { timelineWaveformEnvelope } from './timelineWaveform';

function source(channels: Float32Array[], sampleRate: number): AudioBuffer {
  return { numberOfChannels: channels.length, sampleRate, length: channels[0].length,
    duration: channels[0].length / sampleRate, getChannelData: (channel: number) => channels[channel],
  } as AudioBuffer;
}

describe('timeline detailed waveform', () => {
  it('preserves exact extrema, including narrow transients and partial cached blocks, in the visible range', () => {
    const data = Float32Array.from({ length: 6000 }, (_, i) => Math.sin(i * 0.91) * 0.2);
    data[23] = 1; data[1001] = -0.96; data[1103] = 0.91; data[2367] = -0.84; data[4100] = 1;
    const start = 1.002, span = 2.661, count = 43;
    const result = timelineWaveformEnvelope(new Float32Array(5).fill(1), 6, source([data], 1000), start, span, count);
    expect(result.detail).toBe(true);
    for (let i = 0; i < count; i++) {
      const from = Math.floor((start + i / count * span) * 1000);
      const to = Math.ceil((start + (i + 1) / count * span) * 1000);
      expect(result.min[i]).toBe(Math.min(0, ...data.subarray(from, to)));
      expect(result.max[i]).toBe(Math.max(0, ...data.subarray(from, to)));
    }
    expect(Math.max(...result.max)).toBeCloseTo(0.91);
    expect(Math.min(...result.min)).toBeCloseTo(-0.84);
  });

  it('combines stereo extrema without cancelling anti-phase music or missing the right channel', () => {
    const a = Float32Array.from([0, 0.2, 0.8, -0.1]);
    const b = Float32Array.from(a, (v) => -v);
    const antiPhase = timelineWaveformEnvelope(new Float32Array(), 1, source([a, b], 4), 0, 1, 1);
    expect(antiPhase.max[0]).toBeCloseTo(0.8);
    expect(antiPhase.min[0]).toBeCloseTo(-0.8);
    const rightOnly = timelineWaveformEnvelope(new Float32Array(), 1, source([new Float32Array(4), a], 4), 0, 1, 1);
    expect(rightOnly.max[0]).toBeCloseTo(0.8);
    expect(rightOnly.min[0]).toBeCloseTo(-0.1);
  });

  it('uses the replacement buffer immediately after switching songs or selected music channels', () => {
    const peaks = new Float32Array(4).fill(1);
    const quiet = source([new Float32Array(4096).fill(0.1)], 1000);
    const loud = source([new Float32Array(4096).fill(-0.9)], 1000);
    const one = timelineWaveformEnvelope(peaks, 4.096, quiet, 1, 1, 10);
    const two = timelineWaveformEnvelope(peaks, 4.096, loud, 1, 1, 10);
    expect(Math.max(...one.max)).toBeCloseTo(0.1);
    expect(Math.min(...one.min)).toBe(0);
    expect(Math.max(...two.max)).toBe(0);
    expect(Math.min(...two.min)).toBeCloseTo(-0.9);
  });

  it('reuses visited PCM tiles as the zoomed view follows playback', () => {
    const data = Float32Array.from({ length: 400_000 }, (_, i) => Math.sin(i * 0.57));
    let reads = 0;
    const counted = new Proxy(data, { get(target, key) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    const buffer = source([counted], 16000), peaks = new Float32Array(100);
    timelineWaveformEnvelope(peaks, 25, buffer, 0, 16, 500);
    const coldReads = reads;
    reads = 0;
    timelineWaveformEnvelope(peaks, 25, buffer, 1 / 60, 16, 500);
    expect(coldReads).toBeGreaterThanOrEqual(256_000);
    // Each warm column scans only two partial 64-sample edges plus new tiles at the right edge.
    expect(reads).toBeLessThan(500 * 128 + 8192);
    expect(reads).toBeLessThan(coldReads / 3);
  });

  it('does not decode-scan an entire long song for an overview render', () => {
    const buffer = source([new Float32Array(1), new Float32Array(1)], 48000);
    const read = vi.spyOn(buffer, 'getChannelData');
    const result = timelineWaveformEnvelope(Float32Array.from([0, 1, 0]), 600, buffer, 0, 600, 1000);
    expect(result.detail).toBe(false);
    expect(read).not.toHaveBeenCalled();
    expect(Math.max(...result.max)).toBe(1);
  });

  it('interpolates overview peaks without broad stair-steps while audio is unavailable', () => {
    const result = timelineWaveformEnvelope(Float32Array.from([0, 1, 0]), 2, null, 0, 2, 8);
    expect(result.detail).toBe(false);
    expect(Array.from(result.max)).toEqual([0, 0.25, 0.5, 0.75, 1, 0.75, 0.5, 0.25]);
    expect(Array.from(result.min)).toEqual(Array.from(result.max, (v) => -v));
  });

  it('keeps a narrow analysed peak when overview columns cover multiple bins', () => {
    const peaks = new Float32Array(17); peaks[7] = 0.95;
    const result = timelineWaveformEnvelope(peaks, 4, null, 0, 4, 2);
    expect(result.max[0]).toBeCloseTo(0.95);
    expect(result.max[1]).toBe(0);
    expect(result.min[0]).toBeCloseTo(-0.95);
  });
});
