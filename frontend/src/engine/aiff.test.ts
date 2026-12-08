import { describe, expect, it } from 'vitest';
import { encodeAiff, isAiff, parseAiff, readExtended80 } from './aiff';

const tone = (n: number, f: number, sr: number, amp = 0.5) => Float32Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * f * i) / sr));
const maxErr = (a: Float32Array, b: Float32Array) => { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m; };

describe('AIFF decoder', () => {
  it('recognises FORM/AIFF and FORM/AIFC only', () => {
    const l = tone(64, 440, 8000);
    expect(isAiff(encodeAiff([l], 8000))).toBe(true);
    expect(isAiff(encodeAiff([l], 8000, { compression: 'sowt' }))).toBe(true);
    const riff = new Uint8Array(encodeAiff([l], 8000)); riff.set([0x52, 0x49, 0x46, 0x46], 0); // 'RIFF'
    expect(isAiff(riff.buffer)).toBe(false);
    expect(isAiff(new ArrayBuffer(4))).toBe(false);
  });

  it('reads the 80-bit extended sample rate', () => {
    for (const sr of [8000, 22050, 44100, 48000, 96000]) {
      const buf = encodeAiff([tone(4, 440, sr)], sr);
      expect(parseAiff(buf).sampleRate).toBe(sr);
    }
    const dv = new DataView(new ArrayBuffer(10));
    dv.setUint16(0, 0x400e); dv.setUint32(2, 0xac440000); dv.setUint32(6, 0); // 44100 as written by libsndfile
    expect(readExtended80(dv, 0)).toBe(44100);
  });

  it('decodes 16-bit big-endian stereo PCM', () => {
    const l = tone(500, 440, 44100); const r = tone(500, 660, 44100, 0.25);
    const pcm = parseAiff(encodeAiff([l, r], 44100, { bits: 16 }));
    expect(pcm.numberOfChannels).toBe(2);
    expect(pcm.length).toBe(500);
    expect(maxErr(pcm.channels[0], l)).toBeLessThan(1 / 32000);
    expect(maxErr(pcm.channels[1], r)).toBeLessThan(1 / 32000);
  });

  it('decodes 24-bit and 8-bit PCM and AIFF-C sowt / fl32', () => {
    const l = tone(300, 220, 48000, 0.9);
    expect(maxErr(parseAiff(encodeAiff([l], 48000, { bits: 24 })).channels[0], l)).toBeLessThan(1 / 8_000_000);
    expect(maxErr(parseAiff(encodeAiff([l], 48000, { bits: 8 })).channels[0], l)).toBeLessThan(1 / 60);
    expect(maxErr(parseAiff(encodeAiff([l], 48000, { compression: 'sowt', bits: 16 })).channels[0], l)).toBeLessThan(1 / 32000);
    expect(maxErr(parseAiff(encodeAiff([l], 48000, { compression: 'fl32' })).channels[0], l)).toBeLessThan(1e-6);
  });

  it('refuses compressed AIFF-C with a clear message', () => {
    const buf = encodeAiff([tone(16, 440, 8000)], 8000, { compression: 'sowt' });
    const u8 = new Uint8Array(buf);
    // overwrite the compression tag 'sowt' → 'ima4'
    const idx = new TextDecoder('latin1').decode(u8).indexOf('sowt');
    u8.set([0x69, 0x6d, 0x61, 0x34], idx);
    expect(() => parseAiff(buf)).toThrow(/ima4.*not supported/);
  });

  it('tolerates a truncated SSND chunk (uses the frames present)', () => {
    const buf = encodeAiff([tone(100, 440, 8000)], 8000, { bits: 16 });
    const cut = buf.slice(0, buf.byteLength - 20);
    expect(parseAiff(cut).length).toBe(90);
  });
});
