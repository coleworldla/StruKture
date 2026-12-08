import { describe, expect, it } from 'vitest';
import { bandRgb, DEFAULT_SCHEME, paintRegions, rgbCss, SECTIONS_SCHEME, solidRgb, waveSchemeNames, wavePaint, type Rgb } from './wavePaint';
import { waveformSchemes } from '@/theme/tokens';

/**
 * Waveform colours [0.62.1]: Settings › LOOK › Waveform colour scheme colours every song waveform. SECTIONS paints each
 * stretch in its section's own colour, the way the start-up splash colours its waveform.
 */
const SECTIONS = [
  { start: 0, end: 10, color: '#7d8db0' },
  { start: 10, end: 30, color: '#2dd4bf' },
  { start: 30, end: 60, color: '#ff4d8f' },
];
const hex = (h: string): Rgb => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const luma = ([r, g, b]: readonly number[]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

describe('the schemes on offer', () => {
  it('the five schemes, six new bright ones, then SECTIONS last', () => {
    expect(waveSchemeNames()).toEqual([
      'Rekordbox Classic', 'Signal Pink', 'Ice', 'Heat', 'Mono',
      'Neon', 'Sunset', 'Ocean', 'Ultraviolet', 'Gold', 'Fire & Ice',
      SECTIONS_SCHEME,
    ]);
  });

  it('every new scheme is bright: a strong low colour and a near-white high', () => {
    for (const name of ['Neon', 'Sunset', 'Ocean', 'Ultraviolet', 'Gold', 'Fire & Ice']) {
      const [low, , high] = waveformSchemes[name];
      expect(Math.max(...low), `${name} low`).toBeGreaterThanOrEqual(200);
      expect(luma(high), `${name} high`).toBeGreaterThan(0.8);
    }
  });
});

describe('a named scheme', () => {
  it('blends low, mid and high by how much of each a column holds — as WAVEFORM always has', () => {
    const p = wavePaint('Rekordbox Classic', SECTIONS);
    expect(bandRgb(p, 5, 1, 0, 0)).toEqual([40, 120, 255]);
    expect(bandRgb(p, 5, 0, 1, 0)).toEqual([235, 170, 70]);
    expect(bandRgb(p, 5, 0, 0, 1)).toEqual([240, 245, 255]);
  });

  it('ignores the sections: the colour is the same in every section', () => {
    const p = wavePaint('Ice', SECTIONS);
    expect(bandRgb(p, 5, 0.3, 0.3, 0.4)).toEqual(bandRgb(p, 45, 0.3, 0.3, 0.4));
    expect(solidRgb(p, 5)).toEqual(solidRgb(p, 45));
  });

  it('an unknown name is Rekordbox Classic', () => {
    expect(wavePaint('Nope', []).name).toBe(DEFAULT_SCHEME);
    expect(bandRgb(wavePaint('Nope', []), 0, 1, 0, 0)).toEqual([40, 120, 255]);
  });

  it('the solid colour (lane, overview, KEYFRAMES) is the low colour lifted toward the high, never the old grey', () => {
    expect(luma(solidRgb(wavePaint('Mono', []), 0))).toBeGreaterThan(luma([138, 144, 160]));   // the old #8a90a0 overview
    expect(solidRgb(wavePaint('Rekordbox Classic', []), 0)).toEqual([100, 158, 255]);
  });
});

describe('SECTIONS', () => {
  it('a column of mids alone is its section\'s own colour, section by section', () => {
    const p = wavePaint(SECTIONS_SCHEME, SECTIONS);
    expect(bandRgb(p, 5, 0, 1, 0)).toEqual(hex('#7d8db0'));
    expect(bandRgb(p, 15, 0, 1, 0)).toEqual(hex('#2dd4bf'));
    expect(bandRgb(p, 59.9, 0, 1, 0)).toEqual(hex('#ff4d8f'));
  });

  it('keeps the low / mid / high shading inside the section colour: lows darker, highs lighter', () => {
    const p = wavePaint(SECTIONS_SCHEME, SECTIONS);
    const base = hex('#2dd4bf');
    const low = bandRgb(p, 15, 1, 0, 0), high = bandRgb(p, 15, 0, 0, 1);
    for (let i = 0; i < 3; i++) {
      expect(low[i]).toBeLessThanOrEqual(base[i]);
      expect(high[i]).toBeGreaterThanOrEqual(base[i]);
    }
    expect(luma(low)).toBeLessThan(luma(base));
    expect(luma(high)).toBeGreaterThan(luma(base));
  });

  it('the solid colour is the section\'s colour; a boundary belongs to the section it starts', () => {
    const p = wavePaint(SECTIONS_SCHEME, SECTIONS);
    expect(solidRgb(p, 9.99)).toEqual(hex('#7d8db0'));
    expect(solidRgb(p, 10)).toEqual(hex('#2dd4bf'));
    expect(solidRgb(p, 30)).toEqual(hex('#ff4d8f'));
  });

  it('a recoloured section recolours its waveform', () => {
    const recoloured = SECTIONS.map((s, i) => (i === 1 ? { ...s, color: '#ffb020' } : s));
    expect(solidRgb(wavePaint(SECTIONS_SCHEME, recoloured), 15)).toEqual(hex('#ffb020'));
  });

  it('before the first section or after the last: the nearest one; with none at all, Rekordbox Classic', () => {
    const p = wavePaint(SECTIONS_SCHEME, SECTIONS.slice(1));
    expect(solidRgb(p, 2)).toEqual(hex('#2dd4bf'));
    expect(solidRgb(p, 75)).toEqual(hex('#ff4d8f'));
    expect(solidRgb(wavePaint(SECTIONS_SCHEME, []), 5)).toEqual(solidRgb(wavePaint(DEFAULT_SCHEME, []), 5));
  });

  it('reads a section colour written with alpha or in short form, and skips one it cannot read', () => {
    const p = wavePaint(SECTIONS_SCHEME, [{ start: 0, end: 10, color: '#2dd4bfcc' }, { start: 10, end: 20, color: '#f0a' }, { start: 20, end: 30, color: 'teal' }]);
    expect(solidRgb(p, 5)).toEqual(hex('#2dd4bf'));
    expect(solidRgb(p, 15)).toEqual([255, 0, 170]);
    expect(solidRgb(p, 25)).toEqual(hex('#ff00aa'));   // the unreadable one takes its neighbour's colour
  });
});

describe('paintRegions — a span cut where the colour changes', () => {
  it('a named scheme is one stretch, the solid colour, with a brighter edge', () => {
    const p = wavePaint('Ocean', SECTIONS);
    const r = paintRegions(p, 5, 50);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ from: 5, to: 50, rgb: solidRgb(p, 5) });
    expect(luma(r[0].edge)).toBeGreaterThan(luma(r[0].rgb));
  });

  it('SECTIONS cuts the span at each section start inside it, each stretch in its section colour', () => {
    const r = paintRegions(wavePaint(SECTIONS_SCHEME, SECTIONS), 5, 50);
    expect(r.map((s) => [s.from, s.to])).toEqual([[5, 10], [10, 30], [30, 50]]);
    expect(r.map((s) => s.rgb)).toEqual([hex('#7d8db0'), hex('#2dd4bf'), hex('#ff4d8f')]);
    for (const s of r) expect(luma(s.edge)).toBeGreaterThan(luma(s.rgb));
  });

  it('a span inside one section is one stretch; an empty span is none', () => {
    expect(paintRegions(wavePaint(SECTIONS_SCHEME, SECTIONS), 12, 20)).toHaveLength(1);
    expect(paintRegions(wavePaint(SECTIONS_SCHEME, SECTIONS), 20, 20)).toEqual([]);
  });
});

describe('rgbCss', () => {
  it('an opaque colour is rgb(), a translucent one rgba()', () => {
    expect(rgbCss([1, 2, 3])).toBe('rgb(1,2,3)');
    expect(rgbCss([1, 2, 3], 0.5)).toBe('rgba(1,2,3,0.5)');
  });
});
