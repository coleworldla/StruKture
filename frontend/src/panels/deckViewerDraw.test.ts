/**
 * DECK VIEWER's waveform drawing [0.35.4]: the waveform every panel draws — a peak around a core, a column's colour the
 * scheme's low / mid / high blended by how much of each it holds, whatever the player sent [0.67.2] — each track scaled to
 * its own loud parts, smooth when zoomed in.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { DeckVisual } from '@/engine/deckVisual';
import { PEAK_ALPHA } from '@/engine/songWaveform';
import { defaultSettings, useSettings } from '@/settings/settings';
import { bandAt, drawScroll, loudLevel, shaped } from './deckViewerDraw';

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

describe('the look: every deck\'s track in the colour scheme, a peak around a core', () => {
  afterEach(() => useSettings.getState().replace(defaultSettings()));
  const N = 1500, f = (v: number) => new Float32Array(N).fill(v);
  const track = (o: Partial<DeckVisual>): DeckVisual => ({ key: 'k', source: 'player', style: '3band', perSecond: 150, n: N, height: f(0.8), beats: [], bars: [], durationSec: 10, ...o });
  /** the colours of the columns right of the playhead (peak, core), over a 1 s view from 5 s */
  function colours(v: DeckVisual, scheme: string) {
    useSettings.getState().replace({ ...defaultSettings(), scheme });
    const calls: { fill: string; alpha: number }[] = [];
    const state: Record<string, unknown> = { fillStyle: '', globalAlpha: 1, measureText: () => ({ width: 1 }), fillRect: () => { calls.push({ fill: String(state.fillStyle), alpha: Number(state.globalAlpha) }); } };
    const ctx = new Proxy(state, { get: (o, k) => o[String(k)] ?? (() => undefined) });
    const canvas = { clientWidth: 200, clientHeight: 80, width: 200, height: 80, getBoundingClientRect: () => ({ width: 200, height: 80 }), getContext: () => ctx } as unknown as HTMLCanvasElement;
    drawScroll(canvas, v, { pos: 5, windowSec: 1, dpr: 1 } as Parameters<typeof drawScroll>[2], { playing: false, accent: '#fff' });
    const of = (alpha: number) => [...new Set(calls.filter((c) => c.alpha === alpha && c.fill.startsWith('rgb(')).map((c) => c.fill))];
    return [of(PEAK_ALPHA), of(1)];
  }

  it('a CDJ-3000\'s bands, an NXS2\'s red / green / blue and a blue waveform\'s whiteness are all lows, mids and highs', () => {
    const low = ['rgb(40,120,255)'], mid = ['rgb(236,172,72)'], high = ['rgb(240,244,255)'];
    expect(colours(track({ low: f(1), mid: f(0), high: f(0) }), 'Rekordbox Classic')).toEqual([low, low]);
    expect(colours(track({ style: 'color', r: f(1), g: f(0), b: f(0) }), 'Rekordbox Classic')).toEqual([low, low]);
    expect(colours(track({ style: 'color', r: f(0), g: f(1), b: f(0) }), 'Rekordbox Classic')).toEqual([mid, mid]);
    expect(colours(track({ style: 'color', r: f(0), g: f(0), b: f(1) }), 'Rekordbox Classic')).toEqual([high, high]);
    expect(colours(track({ style: 'mono', r: f(0.12), g: f(0.5), b: f(1) }), 'Rekordbox Classic')).toEqual([low, low]);
    expect(colours(track({ style: 'mono', r: f(1), g: f(1), b: f(1) }), 'Rekordbox Classic')).toEqual([high, high]);
  });

  it('follows the scheme; a deck\'s track has no sections, so SECTIONS is Rekordbox Classic', () => {
    const v = track({ style: 'color', r: f(1), g: f(0), b: f(0) });
    expect(colours(v, 'Heat')).not.toEqual(colours(v, 'Rekordbox Classic'));
    expect(colours(v, 'Sections')).toEqual(colours(v, 'Rekordbox Classic'));
  });
});
