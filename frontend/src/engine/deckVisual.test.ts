import { describe, expect, it, vi } from 'vitest';

// the host's answer to djLinkTrackVisual, set by the test that asks
let visualReply: unknown = null;
vi.mock('@/bridge/juce', async (orig) => ({
  ...(await orig<typeof import('@/bridge/juce')>()),
  isNative: () => true,
  invoke: vi.fn(async (name: string) => (name === 'djLinkTrackVisual' ? visualReply : { ok: true })),
}));

import { analysisVisual, clearDeckVisuals, decodePlayerVisual, loadPlayerVisual, overviewOf, visualFor } from './deckVisual';
import { deckPositionNow } from './deckWave';

const b64 = (bytes: number[]) => btoa(String.fromCharCode(...bytes));

describe('DECK VIEWER waveforms', () => {
  it('reads a CDJ-3000 3-band waveform: low, mid, high a column, scaled to the loudest [0.35.4]', () => {
    const v = decodePlayerVisual({ key: 'k', style: '3band', entryBytes: 3, perSecond: 150, durationSec: 0, data: b64([200, 100, 50, 0, 0, 0]), beats: [0.5, 1, 1.5, 2], beatInBar: [1, 2, 3, 4] })!;
    expect(v.n).toBe(2);
    expect(v.mid![0]).toBeCloseTo(0.5);
    expect(v.high![0]).toBeCloseTo(0.25);
    expect(v.low![0]).toBeCloseTo(1);
    expect(v.height[1]).toBe(0);
    expect(v.bars).toEqual([0.5]);
    expect(v.durationSec).toBeCloseTo(2 / 150);
  });

  it('reads an NXS2 colour column: 3 bits each of red, green, blue, 5 of height', () => {
    // red 7, green 0, blue 3, height 31: 111 000 011 11111 00
    const v = (7 << 13) | (0 << 10) | (3 << 7) | (31 << 2);
    const vis = decodePlayerVisual({ key: 'k', style: 'color', entryBytes: 2, data: b64([v >> 8, v & 255]) })!;
    expect([vis.r![0], vis.g![0], vis.height[0]]).toEqual([1, 0, 1]);
    expect(vis.b![0]).toBeCloseTo(3 / 7, 6);
  });

  it('reads a mono column: whiteness over blue, five bits of height', () => {
    const vis = decodePlayerVisual({ key: 'k', style: 'mono', entryBytes: 1, data: b64([(7 << 5) | 16, 31]) })!;
    expect(vis.r![0]).toBeCloseTo(1);
    expect(vis.height[0]).toBeCloseTo(16 / 31);
    expect(vis.r![1]).toBeCloseTo(0.12);
    expect(vis.height[1]).toBe(1);
  });

  it('nothing to draw without columns', () => {
    expect(decodePlayerVisual({ key: 'k', style: '', data: '' })).toBeNull();
    expect(decodePlayerVisual({ key: 'k', style: 'mono', data: '' })).toBeNull();
  });

  it('uses StruKture’s analysis bands for a set-list song, with its beats and downbeats', () => {
    const C = { low: new Float32Array([0, 2, 4]), mid: new Float32Array([1, 1, 2]), high: new Float32Array([0, 0, 1]) } as never;
    const v = analysisVisual('song:x', { C, beats: [0.1, 0.6], downbeats: [0.1], dur: 0.1 })!;
    expect(v.source).toBe('strukture');
    expect(v.style).toBe('bands');
    expect(Array.from(v.low!)).toEqual([0, 0.5, 1]);
    expect(v.bars).toEqual([0.1]);
  });

  it('the overview keeps each bucket’s loudest column', () => {
    const v = decodePlayerVisual({ key: 'k', style: 'mono', data: b64([1, 31, 2, 3, 30, 4]) })!;
    const o = overviewOf(v, 2);
    expect(o.n).toBe(2);
    expect(o.height[0]).toBe(1);
    expect(o.height[1]).toBeCloseTo(30 / 31);
  });

  it('keeps a player\'s columns only for the track they are of: a deck that loaded another meanwhile gets none [0.40.0]', async () => {
    clearDeckVisuals();
    // asked for the track 'k-prev'; by the time the host answers, the deck has 'k-next' loaded
    visualReply = { ok: true, key: 'k-next', style: 'mono', entryBytes: 1, data: b64([16, 31]) };
    await loadPlayerVisual(2, 'k-prev');
    expect(visualFor('k-prev')).toBeNull();
    expect(visualFor('k-next')).toBeNull();
    // the answer for the track asked is kept
    visualReply = { ok: true, key: 'k-prev', style: 'mono', entryBytes: 1, data: b64([16, 31]) };
    await loadPlayerVisual(2, 'k-prev');
    expect(visualFor('k-prev')?.n).toBe(2);
    clearDeckVisuals();
  });

  it('runs a playing deck on at its pitch between snapshots, and holds a paused, unknown or quiet one', () => {
    const d = { positionSec: 10, playing: true, pitchPercent: 2, positionKnown: true, seenAgeMs: 20 };
    expect(deckPositionNow(d, 1000, 1500)).toBeCloseTo(10.51);
    expect(deckPositionNow({ ...d, playing: false }, 1000, 1500)).toBe(10);
    expect(deckPositionNow({ ...d, positionKnown: false }, 1000, 1500)).toBe(10);
    expect(deckPositionNow({ ...d, seenAgeMs: 2000 }, 1000, 1500)).toBe(10);
  });
});
