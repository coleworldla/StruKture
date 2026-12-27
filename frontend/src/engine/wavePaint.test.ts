import { describe, expect, it } from 'vitest';
import { bandRgb, DEFAULT_SCHEME, rgbCss, SECTIONS_SCHEME, waveSchemeNames, wavePaint, type Rgb } from './wavePaint';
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

  it('every scheme tells lows, mids and highs apart [0.67.2]: Ice and Heat had two of them nearly alike', () => {
    for (const [name, [low, mid, high]] of Object.entries(waveformSchemes)) {
      const apart = (a: number[], b: number[]) => Math.hypot(...a.map((v, i) => v - b[i]));
      const least = name === 'Mono' || name === 'Gold' ? 60 : 85;          // one hue, light to dark, by design
      expect(apart(low, mid), `${name} low / mid`).toBeGreaterThan(least);
      expect(apart(mid, high), `${name} mid / high`).toBeGreaterThan(least);
    }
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
  });

  it('an unknown name is Rekordbox Classic', () => {
    expect(wavePaint('Nope', []).name).toBe(DEFAULT_SCHEME);
    expect(bandRgb(wavePaint('Nope', []), 0, 1, 0, 0)).toEqual([40, 120, 255]);
  });
});

describe('SECTIONS', () => {
  /** a column of mids alone: the section's own colour */
  const mids = (p: ReturnType<typeof wavePaint>, t: number) => bandRgb(p, t, 0, 1, 0);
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

  it('a boundary belongs to the section it starts', () => {
    const p = wavePaint(SECTIONS_SCHEME, SECTIONS);
    expect(mids(p, 9.99)).toEqual(hex('#7d8db0'));
    expect(mids(p, 10)).toEqual(hex('#2dd4bf'));
    expect(mids(p, 30)).toEqual(hex('#ff4d8f'));
  });

  it('a recoloured section recolours its waveform', () => {
    const recoloured = SECTIONS.map((s, i) => (i === 1 ? { ...s, color: '#ffb020' } : s));
    expect(mids(wavePaint(SECTIONS_SCHEME, recoloured), 15)).toEqual(hex('#ffb020'));
  });

  it('before the first section or after the last: the nearest one; with none at all, Rekordbox Classic', () => {
    const p = wavePaint(SECTIONS_SCHEME, SECTIONS.slice(1));
    expect(mids(p, 2)).toEqual(hex('#2dd4bf'));
    expect(mids(p, 75)).toEqual(hex('#ff4d8f'));
    expect(mids(wavePaint(SECTIONS_SCHEME, []), 5)).toEqual(mids(wavePaint(DEFAULT_SCHEME, []), 5));
  });

  it('reads a section colour written with alpha or in short form, and skips one it cannot read', () => {
    const p = wavePaint(SECTIONS_SCHEME, [{ start: 0, end: 10, color: '#2dd4bfcc' }, { start: 10, end: 20, color: '#f0a' }, { start: 20, end: 30, color: 'teal' }]);
    expect(mids(p, 5)).toEqual(hex('#2dd4bf'));
    expect(mids(p, 15)).toEqual([255, 0, 170]);
    expect(mids(p, 25)).toEqual(hex('#ff00aa'));   // the unreadable one takes its neighbour's colour
  });
});

describe('rgbCss', () => {
  it('an opaque colour is rgb(), a translucent one rgba()', () => {
    expect(rgbCss([1, 2, 3])).toBe('rgb(1,2,3)');
    expect(rgbCss([1, 2, 3], 0.5)).toBe('rgba(1,2,3,0.5)');
  });
});
