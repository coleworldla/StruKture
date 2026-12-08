/**
 * DECK VIEWER's waveform drawing [0.35.4]: drawn as WAVEFORM draws a song — a column's colour the scheme's low / mid /
 * high blended by how much of each it holds — each track scaled to its own loud parts, smooth when zoomed in.
 */
import { describe, expect, it } from 'vitest';
import { bandAt, blendColour, loudLevel, shaped } from './deckViewerDraw';

describe('the waveform\'s scale', () => {
  it('reads a band\'s loud level from its loud parts, not its one loudest column', () => {
    const a = new Float32Array(1000).map((_, i) => (i === 500 ? 1 : 0.4));
    expect(loudLevel(a)).toBeCloseTo(0.4, 5);
    expect(loudLevel(new Float32Array(10))).toBe(1);          // silence: no scale to find
    expect(loudLevel(undefined)).toBe(1);
  });

  it('draws a track at its loud level as full height, the rest in proportion, and clips a peak', () => {
    expect(shaped(0.4, 0.4)).toBe(1);
    expect(shaped(0.2, 0.4)).toBeCloseTo(0.5, 6);
    expect(shaped(2, 0.4)).toBe(1);
    expect(shaped(0, 0.4)).toBe(0);
    expect(shaped(NaN, 0.4)).toBe(0);
  });
});

describe('the band under a pixel', () => {
  const a = Float32Array.from([0, 1, 0, 0.5, 0.25]);
  it('takes the loudest column when the pixel covers several', () => {
    expect(bandAt(a, 1, 0, 3)).toBe(1);
    expect(bandAt(a, 1, 2, 5)).toBe(0.5);
  });
  it('blends the two columns either side when zoomed in past a column a pixel', () => {
    expect(bandAt(a, 1, 0.9, 1.1)).toBeCloseTo(0.5, 6);       // halfway between columns 0 and 1
    expect(bandAt(a, 1, 1.45, 1.55)).toBeCloseTo(1, 6);       // at column 1's centre
    expect(bandAt(a, 1, 3.45, 3.55)).toBeCloseTo(0.5, 6);
  });
  it('is silent outside the track', () => {
    expect(bandAt(a, 1, -5, -4.9)).toBe(0);
    expect(bandAt(a, 1, 10, 10.1)).toBe(0);
  });
});

describe("a column's colour", () => {
  const scheme = { low: [40, 120, 255] as [number, number, number], mid: [235, 170, 70] as [number, number, number], high: [240, 245, 255] as [number, number, number] };
  it("is the scheme's low colour for a column of lows, its mid for mids, a blend between", () => {
    expect(blendColour(1, 0, 0, scheme)).toEqual([40, 120, 255]);
    expect(blendColour(0, 1, 0, scheme)).toEqual([235, 170, 70]);
    expect(blendColour(1, 1, 0, scheme)).toEqual([137, 145, 162]);   // halfway between blue and amber
    expect(blendColour(0, 0, 0, scheme).every((c) => Number.isFinite(c))).toBe(true);
  });
});
