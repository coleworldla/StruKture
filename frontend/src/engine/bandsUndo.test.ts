import { beforeEach, describe, expect, it } from 'vitest';
import { anAddBand, anRemoveBand } from './bands';
import { clearHistory, redo, undo } from './notes';
import { E, type Band } from './state';
import { routeSourceMissing } from './routing';

const band = (id: string, name: string): Band => ({ id, name, lo: 100, hi: 200, thr: -12, smooth: 0.15, color: '#fff' });

beforeEach(() => {
  clearHistory();
  E.bands.length = 0;
  E.bands.push(band('b1', 'KICK'), band('b2', 'SNARE'), band('b3', 'HAT'));
  E.anSel = 'b2';
});

describe('ANALYSIS bands are one undo step each — a removed band used to be gone for good', () => {
  it('REMOVE BAND: Ctrl+Z brings the band back as it was, in its place and selected; redo removes it again', () => {
    const snare = E.bands[1];
    anRemoveBand();
    expect(E.bands.map((b) => b.id)).toEqual(['b1', 'b3']);
    expect(routeSourceMissing('an:b2')).toBe(true);              // a route reading BAND·SNARE shows MISSING …
    expect(undo()).toBe(true);
    expect(E.bands.map((b) => b.id)).toEqual(['b1', 'b2', 'b3']);
    expect(E.bands[1]).toBe(snare);                              // the same band — range, threshold, computed curve
    expect(E.anSel).toBe('b2');
    expect(routeSourceMissing('an:b2')).toBe(false);             // … and finds its source again
    expect(redo()).toBe(true);
    expect(E.bands.map((b) => b.id)).toEqual(['b1', 'b3']);
  });

  it('+ BAND is one undo step too, and the last band still cannot be removed', () => {
    const added = anAddBand(null, ['AIR', 10000, 16000]);
    expect(E.bands.at(-1)).toBe(added);
    expect(E.anSel).toBe(added.id);
    expect(undo()).toBe(true);
    expect(E.bands.map((b) => b.id)).toEqual(['b1', 'b2', 'b3']);
    expect(E.anSel).toBe('b2');
    E.bands.length = 0; E.bands.push(band('only', 'ONLY')); E.anSel = 'only';
    clearHistory();
    anRemoveBand();
    expect(E.bands.map((b) => b.id)).toEqual(['only']);
    expect(undo()).toBe(false);                                   // nothing happened, so there is nothing to undo
  });
});
