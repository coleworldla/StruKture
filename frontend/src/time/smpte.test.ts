import { describe, expect, it } from 'vitest';
import { fmt, fmtShort, normalizeTc, smpte, tcFps, tcToSec } from './smpte';

describe('smpte', () => {
  it('matches the native parity landmarks', () => {
    expect(smpte(3600, '29.97 DF')).toBe('01:00:00;00');
    expect(smpte(3600, '29.97 NDF')).toBe('00:59:56:12');
    expect(smpte(3600, '30')).toBe('01:00:00:00');
    expect(smpte(3600, '25')).toBe('01:00:00:00');
    expect(smpte(1, '24')).toBe('00:00:01:00');
    expect(smpte(0.5, '30')).toBe('00:00:00:15');
  });

  it('adds the per-song offset and wraps at 24h', () => {
    expect(smpte(1.5, '30', '01:00:00:00')).toBe('01:00:01:15');
    expect(smpte(0, '30', '23:59:59:29')).toBe('23:59:59:29');
    expect(smpte(1, '30', '23:59:59:29')).toBe('00:00:00:29');
  });

  it('falls back to 30 fps for unknown selections', () => {
    expect(tcFps('weird')).toEqual({ sel: '30', df: false, fps: 30 });
    expect(tcFps('23.976').fps).toBeCloseTo(23.976);
  });
});

describe('tcToSec / normalizeTc', () => {
  it('parses HH:MM:SS:FF with any separator', () => {
    expect(tcToSec('01:00:00:00', 30)).toBe(3600);
    expect(tcToSec('00:00:01;15', 30)).toBe(1.5);
    expect(tcToSec('garbage', 30)).toBe(0);
    expect(tcToSec('', 30)).toBe(0);
  });

  it('normalises typed offsets like the drawer', () => {
    expect(normalizeTc('01:00:00:00')).toBe('01:00:00:00');
    expect(normalizeTc('01;00;00;00')).toBe('01:00:00:00');
    expect(normalizeTc('1')).toBe('00:00:00:01');
    expect(normalizeTc('10000')).toBe('00:01:00:00');
    expect(normalizeTc('123456789')).toBe('23:45:67:89');
    expect(normalizeTc('')).toBe('00:00:00:00');
  });
});

describe('fmt', () => {
  it('formats m:ss.ff', () => {
    expect(fmt(0)).toBe('0:00.00');
    expect(fmt(65.5)).toBe('1:05.50');
    expect(fmtShort(65.5)).toBe('1:05');
    expect(fmt(NaN)).toBe('0:00.00');
  });
});
