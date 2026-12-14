import { describe, expect, it } from 'vitest';
import { decodeLtc, frameTc } from './ltc';
import { ltcRate, newLtcCache, renderLtc } from './ltcGen';
import { generatorShowSec } from './timecode';
import { tdStartSec, tdTcFrameRate, tdTcFrames, tdTcSeconds } from './tdBridge';

// The TOUCHDESIGNER BRIDGE reads show timecode as the exact inverse of TIMECODE OUT: every label here comes out of
// TIMECODE OUT's own LTC generator (renderLtc) and is decoded back from its audio.

const SR = 48000;
const RATES = ['23.976', '24', '25', '29.97 NDF', '29.97 DF', '30'] as const;

/** The frames TIMECODE OUT's LTC carries from show second `tau` on, each with the show second it starts at. */
function sent(sel: string, tau: number, sec = 0.5): { label: string; at: number }[] {
  const r = ltcRate(sel);
  const out = new Float32Array(Math.round(sec * SR));
  renderLtc(out, out.length, tau, 1 / SR, r.fps, r.nom, r.df, 0.5, newLtcCache());
  const res = decodeLtc(out, SR);
  expect(res, `${sel} at ${tau}`).not.toBeNull();
  return res!.frames.map((f) => ({ label: frameTc(f), at: tau + f.startSample / SR }));
}

/** The label TIMECODE OUT sends at song position `pos` of a song whose TC offset is `tc`. */
function labelAt(sel: string, tc: string, pos: number): string {
  const tau = generatorShowSec(pos, { tcOffset: tc }, sel);
  const r = tdTcFrameRate(sel);
  const frames = sent(sel, Math.max(0, tau - 0.2), 0.45);
  const hit = frames.find((f) => f.at <= tau + 1e-4 && tau + 1e-4 < f.at + 1 / r);
  expect(hit, `${sel} ${tc} +${pos}`).toBeDefined();
  return hit!.label;
}

describe('TOUCHDESIGNER BRIDGE timecode = TIMECODE OUT inverted', () => {
  it('a label TIMECODE OUT sends reads back as the show second its frame starts at, at every rate', () => {
    for (const sel of RATES) {
      const r = tdTcFrameRate(sel);
      for (const tau of [0.31, 59.9, 61.7, 599.95, 3600 + 12.34, 3600 * 1.001 + 541.1, 4 * 3600 + 9 * 60 + 0.02]) {
        const frames = sent(sel, tau);
        expect(frames.length, `${sel} at ${tau}`).toBeGreaterThan(5);
        for (const f of frames) expect(Math.abs(tdTcSeconds(f.label, sel)! - f.at), `${sel} ${f.label}`).toBeLessThan(2 / SR);
        // and frame by frame: consecutive labels are consecutive frames, the drop-frame skip included
        for (let i = 1; i < frames.length; i++) expect(tdTcFrames(frames[i].label, sel)! - tdTcFrames(frames[i - 1].label, sel)!).toBe(1);
        expect(r).toBeGreaterThan(23);
      }
    }
  });

  it('drop-frame: the minute boundary TIMECODE OUT skips reads back without a gap in time', () => {
    const sel = '29.97 DF';
    const r = tdTcFrameRate(sel);
    const frames = sent(sel, 1795 / r, 0.4);
    const labels = frames.map((f) => f.label);
    expect(labels).toContain('00:00:59:29');
    expect(labels).toContain('00:01:00:02');
    expect(tdTcFrames('00:01:00;02', sel)! - tdTcFrames('00:00:59;29', sel)!).toBe(1);
    expect(tdTcSeconds('01:00:00;00', sel)).toBeCloseTo(107892 * 1001 / 30000, 9);
    expect(tdTcSeconds('00:10:00;00', sel)).toBeCloseTo(17982 * 1001 / 30000, 9);
    // the labels drop-frame never sends, and labels that are none
    expect(tdTcFrames('00:01:00;00', sel)).toBeNull();
    expect(tdTcFrames('00:01:00;01', sel)).toBeNull();
    expect(tdTcFrames('00:10:00;00', sel)).toBe(17982);
    expect(tdTcFrames('00:00:00:30', '30')).toBeNull();
    expect(tdTcFrames('00:00:00:24', '23.976')).toBeNull();
    expect(tdTcFrames('24:00:00:00', '25')).toBeNull();
    expect(tdTcFrames('nope', '25')).toBeNull();
    expect(tdTcSeconds('', '25')).toBeNull();
  });

  it('startSec is the frame TIMECODE OUT sends at the song\'s first sample: scene time 0 there, whole frames after', () => {
    const offsets = ['00:00:02:05', '01:00:00:00', '01:03:20:10', '00:09:00:02', '10:59:59:20', '23:00:00:00'];
    for (const sel of RATES) {
      const r = tdTcFrameRate(sel);
      for (const tc of offsets) {
        const start = tdStartSec(tc, sel);
        expect(tdTcSeconds(labelAt(sel, tc, 0), sel)! - start, `${sel} ${tc} first frame`).toBeCloseTo(0, 9);
        for (const pos of [0.5, 33.3, 125.04]) {
          const scene = tdTcSeconds(labelAt(sel, tc, pos), sel)! - start;
          expect(Math.abs(scene - pos), `${sel} ${tc} +${pos}`).toBeLessThan(1 / r);
          expect(scene * r, `${sel} ${tc} +${pos} on the frame grid`).toBeCloseTo(Math.round(scene * r), 6);
        }
      }
    }
  });

  it('startSec is the Start TC label\'s own seconds, but where TIMECODE OUT starts a drop-frame song off its label', () => {
    for (const sel of RATES) {
      for (const tc of ['00:00:00:00', '01:00:00:00', '01:03:20:10', '10:59:59:20', '01:20:00:00']) {
        if (sel === '29.97 DF' && !/^\d\d:\d0:/.test(tc)) continue;
        expect(tdStartSec(tc, sel), `${sel} ${tc}`).toBeCloseTo(tdTcSeconds(tc, sel)!, 9);
      }
    }
    // 29.97 DF: TIMECODE OUT places the offset as label seconds, which drop-frame labels drift from — the song starts
    // a frame after its label at minute 9, two before it late in a tenth minute, one after it on the hour from 10 h
    for (const [tc, first] of [['00:09:00:02', '00:09:00:03'], ['01:00:59:20', '01:00:59:18'], ['10:00:00:00', '10:00:00:01']]) {
      expect(labelAt('29.97 DF', tc, 0), tc).toBe(first);
      expect(tdStartSec(tc, '29.97 DF'), tc).toBeCloseTo(tdTcSeconds(first, '29.97 DF')!, 9);
    }
    // no offset: the show starts at 0
    expect(tdStartSec('', '25')).toBe(0);
  });
});
