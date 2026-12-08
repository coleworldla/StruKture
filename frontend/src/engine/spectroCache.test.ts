import { describe, expect, it } from 'vitest';
import { decodeSpectro, encodeSpectro } from './spectroCache';

describe('spectrogram cache codec', () => {
  it('round-trips magnitudes within a quantisation step and rejects a foreign header', () => {
    const K = 8, n = 3, dbRange = 96;
    const data = new Float32Array(n * K);
    for (let i = 0; i < data.length; i++) data[i] = Math.pow(10, -((i * 7) % 90) / 20); // -0 … -89 dB
    data[5] = 0;                                                                    // silence stays silence
    const bytes = encodeSpectro({ data, n }, K, dbRange);
    expect(bytes.length).toBe(16 + n * K);
    const back = decodeSpectro(bytes, K, dbRange);
    expect(back).not.toBeNull();
    expect(back!.n).toBe(n);
    for (let i = 0; i < data.length; i++) {
      if (data[i] === 0) { expect(back!.data[i]).toBe(0); continue; }
      const dbA = 20 * Math.log10(data[i]);
      const dbB = 20 * Math.log10(back!.data[i]);
      expect(Math.abs(dbA - dbB)).toBeLessThanOrEqual(dbRange / 255 / 2 + 1e-6);
    }
    expect(decodeSpectro(bytes, K + 1, dbRange)).toBeNull();       // built with another bin count
    expect(decodeSpectro(bytes, K, 60)).toBeNull();                // another dB window
    expect(decodeSpectro(bytes.slice(0, 20), K, dbRange)).toBeNull();
  });
});
