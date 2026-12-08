/**
 * 0.24.0 — parseTc, the exact inverse of smpte(): the label the transport shows types back to the instant it was
 * shown for, at every rate, with and without a TC offset. tcToSec is not that inverse (it reads a label as whole
 * seconds plus frames — 3.6 s an hour off at 29.97 NDF), and the LTC chase's 1.001 scaling is no part of it.
 */
import { describe, expect, it } from 'vitest';
import { FPS_OPTIONS, parseTc, smpte, tcFps, tcToSec } from './smpte';

describe('parseTc', () => {
  it('round-trips smpte() at every rate, offset 00:00:00:00 and 01:00:00:00, 0 … 2 hours: within half a frame, and the same label again', () => {
    let n = 0;
    for (const sel of FPS_OPTIONS) {
      const half = 0.5 / tcFps(sel).fps + 1e-9;
      for (const off of ['00:00:00:00', '01:00:00:00']) {
        for (let i = 0; i * 0.37 <= 7200; i++) {
          const t = i * 0.37;
          const label = smpte(t, sel, off);
          const back = parseTc(label, sel, off);
          if (!back.ok) { expect({ sel, off, t, label, back }).toBeNull(); continue; }
          if (Math.abs(back.seconds - t) > half) expect({ sel, off, t, label, seconds: back.seconds }).toBeNull();
          if (smpte(back.seconds, sel, off) !== label) expect({ sel, off, t, label, again: smpte(back.seconds, sel, off) }).toBeNull();
          n++;
        }
      }
    }
    expect(n).toBe(6 * 2 * 19460);
  });

  it('29.97 NDF: 00:59:56:12 is 3600 s — the hour smpte() writes it for — where tcToSec reads 3596.4', () => {
    expect(smpte(3600, '29.97 NDF')).toBe('00:59:56:12');
    const back = parseTc('00:59:56:12', '29.97 NDF', '00:00:00:00');
    expect(back.ok && back.seconds).toBeCloseTo(3600, 9);
    expect(tcToSec('00:59:56:12', 29.97)).toBeCloseTo(3596.4, 3);
    // …and 29.97 DF's own hour is exact
    const df = parseTc('01:00:00;00', '29.97 DF', null);
    expect(df.ok && df.seconds).toBeCloseTo(3600, 2);
  });

  it('the song\'s start with an offset: the label the transport shows at 0 s types back to 0', () => {
    for (const sel of FPS_OPTIONS) {
      for (const off of ['01:00:00:00', '00:00:25:00', '00:10:00:07']) {
        const label = smpte(0, sel, off);
        expect(parseTc(label, sel, off), `${sel} ${off} ${label}`).toMatchObject({ ok: true });
        const back = parseTc(label, sel, off);
        expect(back.ok && back.seconds, `${sel} ${off}`).toBeLessThanOrEqual(0.5 / tcFps(sel).fps + 1e-9);
        expect(back.ok && back.seconds, `${sel} ${off}`).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('a label drop-frame skips is refused at 29.97 DF, and kept at every tenth minute', () => {
    for (const label of ['00:01:00;00', '00:01:00;01', '00:59:00:01', '01:03:00;00']) {
      expect(parseTc(label, '29.97 DF', null), label).toEqual({ ok: false, reason: 'that frame does not exist at 29.97 DF' });
    }
    for (const label of ['00:01:00;02', '00:10:00;00', '00:20:00;01', '00:00:00;00']) expect(parseTc(label, '29.97 DF', null).ok, label).toBe(true);
    // the same labels are real frames at 29.97 NDF
    expect(parseTc('00:01:00:00', '29.97 NDF', null).ok).toBe(true);
  });

  it('a timecode before the song\'s start is refused, naming the offset', () => {
    expect(parseTc('00:59:00:00', '25', '01:00:00:00')).toEqual({ ok: false, reason: 'that timecode is before the song\'s start (TC offset 01:00:00:00)' });
    expect(parseTc('01:00:00:00', '25', '01:00:00:00')).toEqual({ ok: true, seconds: 0 });
    const later = parseTc('01:00:01:05', '25', '01:00:00:00');
    expect(later.ok && later.seconds).toBeCloseTo(1.2, 9);
  });

  it('after midnight: smpte() wraps its hours at 24, and a label shown past 23:59:59 types back to the instant it was shown for — near-midnight offsets at every rate', () => {
    // the review's repro: 25 fps from 23:59:50:00 reads 00:00:05:00 at 15 s, and from 23:30:00:00 00:01:40:00 at 1900 s
    expect(smpte(15, '25', '23:59:50:00')).toBe('00:00:05:00');
    const past = parseTc('00:00:05:00', '25', '23:59:50:00');
    expect(past.ok && past.seconds).toBeCloseTo(15, 9);
    expect(smpte(1900, '25', '23:30:00:00')).toBe('00:01:40:00');
    const later = parseTc('00:01:40:00', '25', '23:30:00:00');
    expect(later.ok && later.seconds).toBeCloseTo(1900, 9);
    let n = 0, wrapped = 0;
    for (const sel of FPS_OPTIONS) {
      const nom = Math.round(tcFps(sel).fps);
      const half = 0.5 / tcFps(sel).fps + 1e-9;
      const sep = sel === '29.97 DF' ? ';' : ':';
      for (const off of ['23:59:50:00', '23:30:00:00', '23:00:00:00', `23:59:59${sep}${String(nom - 1).padStart(2, '0')}`]) {
        for (let i = 0; i * 0.37 <= 3900; i++) {
          const t = i * 0.37;
          const label = smpte(t, sel, off);
          const back = parseTc(label, sel, off);
          n++;
          if (label.startsWith('00:')) wrapped++;
          if (!back.ok) { expect({ sel, off, t, label, back }).toBeNull(); continue; }
          if (Math.abs(back.seconds - t) > half) expect({ sel, off, t, label, seconds: back.seconds }).toBeNull();
          if (smpte(back.seconds, sel, off) !== label) expect({ sel, off, t, label, again: smpte(back.seconds, sel, off) }).toBeNull();
        }
      }
    }
    expect(n).toBe(6 * 4 * 10541);
    expect(wrapped).toBeGreaterThan(100_000);                          // most of it is read after midnight
  });

  it('a label before the offset is the next day only when that is nearer the start than reading it before the start — an early label is still refused', () => {
    // 01:00:00:00 → 00:59:00:00 is a minute early, not 23 h 59 min after the start
    expect(parseTc('00:59:00:00', '25', '01:00:00:00')).toEqual({ ok: false, reason: 'that timecode is before the song\'s start (TC offset 01:00:00:00)' });
    // from 23:00:00:00, 11:00:00:01 is 12 h less a frame early (the next day it would be 12 h and a frame after): refused
    expect(parseTc('11:00:00:01', '25', '23:00:00:00')).toEqual({ ok: false, reason: 'that timecode is before the song\'s start (TC offset 23:00:00:00)' });
    // …and 10:59:59:24 is 12 h and a frame early, or 12 h less a frame after it the next day: the next day
    const noon = parseTc('10:59:59:24', '25', '23:00:00:00');
    expect(noon.ok && noon.seconds).toBeCloseTo(12 * 3600 - 0.04, 6);
  });

  it('labels out of range and anything that is no timecode are refused', () => {
    expect(parseTc('00:00:00:30', '30', null)).toEqual({ ok: false, reason: 'frames run 00–29 at 30' });
    expect(parseTc('00:00:00:25', '25', null)).toEqual({ ok: false, reason: 'frames run 00–24 at 25' });
    expect(parseTc('00:00:60:00', '25', null)).toEqual({ ok: false, reason: 'seconds run 00–59' });
    expect(parseTc('00:60:00:00', '25', null)).toEqual({ ok: false, reason: 'minutes run 00–59' });
    expect(parseTc('24:00:00:00', '25', null)).toEqual({ ok: false, reason: 'hours run 00–23' });
    for (const label of ['', '1:02.35', '00:00:00', 'abc', '00.00.01.00']) expect(parseTc(label, '25', null).ok, label).toBe(false);
  });
});
