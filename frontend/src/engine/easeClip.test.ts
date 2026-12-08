import { describe, expect, it } from 'vitest';
import * as ec from './easeClip';
import type { KfPoint, KfTrack } from './state';

// (the clipboard is module state: the tests run in order, the empty one first)

const lane = (keys: KfPoint[], smooth = true): KfTrack => ({ id: 'a', name: 'a', addr: '', color: '#fff', smooth, keys });

describe('COPY EASE / PASTE EASE (0.24.0)', () => {
  it('PASTE EASE with nothing copied changes nothing and says 0', () => {
    const tr = lane([[0, 0, 'linear'], [4, 1], [8, 0]]);
    expect(ec.easeClipboard()).toBeNull();
    expect(ec.pasteEase(tr.keys)).toBe(0);
    expect(tr.keys).toEqual([[0, 0, 'linear'], [4, 1], [8, 0]]);
  });

  it('a hand-made bend is copied verbatim — never re-rounded (bend:0.3456, not bend:0.346)', () => {
    const tr = lane([[0, 0, 'bend:0.3456'], [4, 1]]);
    expect(ec.easeOf(tr.keys[0], tr)).toBe('bend:0.3456');
    expect(ec.copyEase(tr.keys[0], tr)).toBe('bend:0.3456');
    expect(ec.easeClipboard()).toBe('bend:0.3456');
    const other = lane([[0, 1], [2, 0], [6, 1, 'stepped'], [9, 0]]);
    expect(ec.pasteEase([other.keys[0], other.keys[2]])).toBe(2);
    expect(other.keys[0][2]).toBe('bend:0.3456');
    expect(other.keys[2][2]).toBe('bend:0.3456');
    expect(other.keys[1]).toHaveLength(2);
  });

  it('a key that says no mode copies the lane\'s default spelled out — smooth on a smooth lane, linear on a linear one', () => {
    const smooth = lane([[0, 0], [4, 1]], true);
    const linear = lane([[0, 0], [4, 1]], false);
    expect(ec.copyEase(smooth.keys[0], smooth)).toBe('smooth');
    expect(ec.copyEase(linear.keys[0], linear)).toBe('linear');
    // and pasted onto the other lane it plays as it did where it was copied
    const onSmooth = lane([[0, 1], [4, 0]], true);
    expect(ec.pasteEase([onSmooth.keys[0]])).toBe(1);
    expect(onSmooth.keys[0][2]).toBe('linear');
  });

  it('the five named modes are copied as they are', () => {
    for (const m of ['linear', 'smooth', 'stepped', 'easein', 'easeout']) {
      const tr = lane([[0, 0, m], [4, 1]], m !== 'smooth');
      expect(ec.easeOf(tr.keys[0], tr)).toBe(m);
    }
  });

  it('a mode no one can play copies what playback makes of it, never the broken string', () => {
    for (const m of ['bend:abc', 'bend:0.0001', 'wobble']) {
      const tr = lane([[0, 0, m], [4, 1]]);
      expect(ec.easeOf(tr.keys[0], tr)).toBe('linear');
    }
  });

  it('labels', () => {
    expect(['linear', 'smooth', 'stepped', 'easein', 'easeout'].map(ec.easeLabel)).toEqual(['Linear', 'Smooth', 'Stepped', 'Ease In', 'Ease Out']);
    expect(ec.easeLabel('bend:0.400')).toBe('Bend +0.40 out');
    expect(ec.easeLabel('bend:0.4')).toBe('Bend +0.40 out');
    expect(ec.easeLabel('bend:-0.250')).toBe('Bend −0.25 in');
    expect(ec.easeLabel('bend:0.3456')).toBe('Bend +0.35 out');
    expect(ec.easeLabel('bend:-1')).toBe('Bend −1.00 in');
  });

  it('an EASE is copied verbatim — every digit, never re-spelled (0.26.0)', () => {
    const tr = lane([[0, 0, 'ease:1.2345678,0.5'], [4, 1]]);
    expect(ec.easeOf(tr.keys[0], tr)).toBe('ease:1.2345678,0.5');
    expect(ec.copyEase(tr.keys[0], tr)).toBe('ease:1.2345678,0.5');
    const other = lane([[0, 1], [2, 0, 'stepped'], [6, 1]]);
    expect(ec.pasteEase([other.keys[0], other.keys[1]])).toBe(2);
    expect(other.keys.map((k) => k[2])).toEqual(['ease:1.2345678,0.5', 'ease:1.2345678,0.5', undefined]);
    // a named point spelled as an ease is an ease, verbatim; a malformed ease copies what playback makes of it
    const named = lane([[0, 0, 'ease:1,1'], [4, 1]]);
    expect(ec.easeOf(named.keys[0], named)).toBe('ease:1,1');
    for (const m of ['ease:', 'ease:1,', 'ease:a,b', 'ease:1,2,3']) expect(ec.easeOf(lane([[0, 0, m], [4, 1]]).keys[0], { smooth: true })).toBe('linear');
  });

  it('easeLabel reads an EASE as its clamped slopes to 2 decimals: Ease 1.25 → 0.80 (0.26.0)', () => {
    expect(ec.easeLabel('ease:1.25,0.8')).toBe('Ease 1.25 → 0.80');
    expect(ec.easeLabel('ease:1.2345678,0.5')).toBe('Ease 1.23 → 0.50');
    expect(ec.easeLabel('ease:7,-2')).toBe('Ease 3.00 → 0.00');
    expect(ec.easeLabel('ease:1,1')).toBe('Ease 1.00 → 1.00');
    expect(ec.easeLabel('ease:a,b')).toBe('ease:a,b');
  });

  it('PASTE EASE sets the segments\' modes and counts only the keys it changed', () => {
    const src = lane([[0, 0, 'easein'], [4, 1]]);
    ec.copyEase(src.keys[0], src);
    const tr = lane([[0, 0, 'easein'], [4, 1, 'linear'], [8, 0], [12, 1]]);
    expect(ec.pasteEase([tr.keys[0], tr.keys[1], tr.keys[2]])).toBe(2);
    expect(tr.keys.map((k) => k[2])).toEqual(['easein', 'easein', 'easein', undefined]);
    expect(ec.pasteEase([tr.keys[0], tr.keys[1]])).toBe(0);
    expect(ec.pasteEase([])).toBe(0);
  });

  it('a later copy replaces the held ease', () => {
    const tr = lane([[0, 0, 'stepped'], [4, 1, 'bend:-0.250'], [8, 0]]);
    ec.copyEase(tr.keys[0], tr);
    expect(ec.easeClipboard()).toBe('stepped');
    ec.copyEase(tr.keys[1], tr);
    expect(ec.easeClipboard()).toBe('bend:-0.250');
    expect(ec.easeLabel(ec.easeClipboard()!)).toBe('Bend −0.25 in');
  });
});
