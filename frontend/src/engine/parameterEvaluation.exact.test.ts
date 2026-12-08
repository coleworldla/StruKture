/**
 * exactModeString [0.41.0]: the spelling the lanes feed, the UNREAL BRIDGE and BAKE send plays every stored mode bit for
 * bit as StruKture plays it — and set_keyframes would take it back (modeWritable).
 */
import { describe, expect, it } from 'vitest';
import { exactModeString, modeWritable, segmentValueAt, wellFormedBend } from './parameterEvaluation';
import type { KfPoint } from './state';

/** 40 modes a key can carry: named, bends (shortest digits, hex, clamped, under the threshold), eases (in and out of the box), malformed. */
const CORPUS: (string | undefined)[] = [
  'linear', 'smooth', 'stepped', 'easein', 'easeout',
  'bend:0.35', 'bend:-0.6', 'bend:0.12349999', 'bend:0x1', 'bend:1.5', 'bend:-7', 'bend:1e-1', 'bend: 0.4 ', 'bend:0.0004', 'bend:',
  'bend:abc', 'bend:Infinity', 'bend:0b1', 'bend:.5', 'bend:-0.999',
  'ease:0,0', 'ease:1,1', 'ease:1.5,0', 'ease:7,-2', 'ease:0.25,2.75', 'ease:3,3', 'ease:1e999,-1e999', 'ease:.5,1.', 'ease:1,2,3', 'ease:x,1',
  'ease: 1,1', 'ease:0x1,1',
  'Linear', 'step', 'bend', 'smooth:x', 'constructor', '', undefined, 'ease:',
];

const POINTS = [2, 2.15, 2.3, 2.45, 2.6, 2.75, 2.9, 3.05, 3.2, 3.5];

describe('exactModeString [0.41.0]', () => {
  it('has 40 modes to try', () => { expect(CORPUS).toHaveLength(40); });

  it('plays every mode Object.is-identically to the stored one, under both lane defaults', () => {
    for (const smooth of [true, false]) {
      for (const m of CORPUS) {
        const stored: KfPoint = m === undefined ? [2, 0.2] : [2, 0.2, m];
        const exact = exactModeString(stored, smooth);
        const spelled: KfPoint = [2, 0.2, exact];
        for (const b of POINTS) {
          const want = segmentValueAt(stored, [3.5, 0.9], b, smooth);
          const got = segmentValueAt(spelled, [3.5, 0.9], b, smooth);
          expect([m, smooth, b, Object.is(got, want)]).toEqual([m, smooth, b, true]);
        }
        expect([m, exact, modeWritable(exact)]).toEqual([m, exact, true]);
      }
    }
  });

  it('spells a bend in shortest digits of the clamped τ, never rounded', () => {
    expect(exactModeString([0, 0, 'bend:0.12349999'], true)).toBe('bend:0.12349999');
    expect(exactModeString([0, 0, 'bend:0x1'], true)).toBe('bend:1');
    expect(exactModeString([0, 0, 'bend:1.5'], true)).toBe('bend:1');
    expect(exactModeString([0, 0, 'bend:0.0004'], true)).toBe('linear');
    expect(exactModeString([0, 0, 'ease:7,-2'], true)).toBe('ease:3,0');
    expect(exactModeString([0, 0], true)).toBe('smooth');
    expect(exactModeString([0, 0], false)).toBe('linear');
    expect(exactModeString([0, 0, 'Linear'], true)).toBe('linear');
  });

  it('takes a bend for writing only in plain decimals', () => {
    for (const m of ['bend:0.35', 'bend:-1', 'bend:1e-1', 'bend:.5', 'bend:7']) expect([m, wellFormedBend(m), modeWritable(m)]).toEqual([m, true, true]);
    for (const m of ['bend:0x1', 'bend: 0.4', 'bend:', 'bend:Infinity', 'bend:1e999', 'bend:abc', 'bend']) expect([m, wellFormedBend(m)]).toEqual([m, false]);
    expect(modeWritable('bend:0x1')).toBe(false);
    expect(modeWritable(undefined)).toBe(true);
    expect(modeWritable(null)).toBe(true);
    expect(modeWritable('ease:7,-2')).toBe(true);
    expect(modeWritable('Linear')).toBe(false);
    expect(modeWritable(3)).toBe(false);
  });
});
