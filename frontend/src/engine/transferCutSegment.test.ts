import { describe, expect, it } from 'vitest';
import { planTransfer, type TransferSide } from './songTransfer';
import { sampleKeys } from './parameterEvaluation';
import { beatToSeconds, secondsToBeat } from './tempoMap';
import type { KfPoint, KfTrack } from './state';

/*
 * 0.23.1 — a head cut that falls inside an EASED segment. The new recording starts at source beat 4
 * of a segment that runs from beat 0 to beat 8; what the new lane plays over the rest of that
 * segment has to be what the old lane played there — the remainder of the curve, not the whole
 * ease squeezed into the shorter span.
 */
let seq = 0;
const newId = (p: string) => `${p}_${++seq}`;
const lane = (id: string, name: string, keys: KfPoint[], o: Partial<KfTrack> = {}): KfTrack => ({ id, name, addr: '', color: '#7dd8ff', smooth: true, keys, ...o });
const side = (o: Partial<TransferSide> = {}): TransferSide => ({ name: 'OLD', timing: { beatDur: 0.5 }, duration: 60, tracks: [], groups: [], ...o });

const SOURCE = () => side({
  tracks: [
    lane('s_smooth', 'Smooth', [[0, 0, 'smooth'], [8, 1, 'linear'], [12, 0.5]]),
    lane('s_default', 'Default smooth', [[0, 0.1], [8, 0.9], [12, 0.3]]),                 // no mode of its own: the lane's default (smooth)
    lane('s_bend', 'Bend', [[0, 0.1, 'bend:0.500'], [8, 0.9, 'linear'], [12, 0.2]]),
    lane('s_bend_in', 'Bend in', [[0, 0.9, 'bend:-0.650'], [8, 0.2, 'linear'], [12, 0.6]]),
    lane('s_easein', 'Ease in', [[0, 0, 'easein'], [8, 1]]),
    lane('s_easeout', 'Ease out', [[0, 0.2, 'easeout'], [8, 0.7]]),
    lane('s_linear', 'Linear', [[0, 0, 'linear'], [8, 1]]),
    lane('s_step', 'Stepped', [[0, 0.3, 'stepped'], [8, 0.9]]),
  ],
});
const TARGET = (beatDur = 0.5) => side({ name: 'NEW', timing: { beatDur }, duration: 60, tracks: [lane('kt1', '', [])] });

/** The worst difference between the two lanes over the new song's seconds [from, to], sampled finely. */
function worst(src: KfTrack, srcDur: number, out: KfTrack, outDur: number, offset: number, from: number, to: number): number {
  let w = 0;
  for (let i = 0; i <= 2000; i++) {
    const t = from + ((to - from) * i) / 2000;
    const old = sampleKeys(src.keys, secondsToBeat({ beatDur: srcDur }, t + offset), src.smooth);
    const now = sampleKeys(out.keys, secondsToBeat({ beatDur: outDur }, t), out.smooth);
    w = Math.max(w, Math.abs(old - now));
  }
  return w;
}

describe('songTransfer — a head cut inside an eased segment plays its remainder [0.23.1]', () => {
  const OFFSET = 4 * 0.5;                                                            // the new recording starts at source beat 4

  it('a custom ease tail transfers as one exact shape with full slope digits', () => {
    const s = side({ tracks: [lane('custom', 'Custom ease', [[0, 0.1, 'ease:2.123456789012345,0.5'], [8, 0.9], [12, 0.4]])] });
    const plan = planTransfer(s, TARGET(), { offset: OFFSET, newId });
    const out = plan.tracks.find((t) => t.name === 'Custom ease')!;
    expect(out.keys).toHaveLength(3);
    expect(out.keys[0][2]).toMatch(/^ease:/);
    // TRANSFER writes values to six decimals; only that rounding remains.
    expect(worst(s.tracks[0], 0.5, out, 0.5, OFFSET, 0, 4)).toBeLessThanOrEqual(0.0000005 + 1e-12);
  });

  it('smooth, bends, ease-in and ease-out: the new lane plays within 1e-3 of the old over the remainder and after it', () => {
    const s = SOURCE();
    const plan = planTransfer(s, TARGET(), { offset: OFFSET, newId });
    for (const src of s.tracks) {
      const out = plan.tracks.find((t) => t.name === src.name)!;
      // over the rest of the cut segment (new seconds 0 … 2) and on past its end key
      expect(worst(src, 0.5, out, 0.5, OFFSET, 0, 2), src.name).toBeLessThan(1e-3);
      expect(worst(src, 0.5, out, 0.5, OFFSET, 0, 6), src.name).toBeLessThan(1e-3);
      // the key the segment ended on is still there, where it was in time
      expect(out.keys.some((k) => Math.abs(k[0] - 4) < 1e-6 && Math.abs(k[1] - src.keys[1][1]) < 1e-9), src.name).toBe(true);
      // keys sorted, every head key spelled out with a real mode
      for (let i = 1; i < out.keys.length; i++) expect(out.keys[i][0]).toBeGreaterThanOrEqual(out.keys[i - 1][0]);
      for (const k of out.keys.filter((k) => k[0] < 4 - 1e-6)) expect(['linear', 'smooth', 'stepped', 'easein', 'easeout'].includes(k[2]!) || /^bend:-?\d\.\d{3}$/.test(k[2] ?? ''), `${src.name} ${k[2]}`).toBe(true);
    }
  });

  it('the S plays on as it did: three quarters of the way through it is 0.844, not the 0.75 of a whole S squeezed into the rest (0.22.9)', () => {
    const s = SOURCE();
    const plan = planTransfer(s, TARGET(), { offset: OFFSET, newId });
    const out = plan.tracks.find((t) => t.name === 'Smooth')!;
    const old = sampleKeys(s.tracks[0].keys, 6, true);                               // 0.84375: three quarters of the way through the S
    // (within the transfer's 1e-3: the head is laid again to that bound, in a few keys [0.23.1 R6.4])
    expect(Math.abs(sampleKeys(out.keys, 2, out.smooth) - old)).toBeLessThan(1e-3);
  });

  it('two songs that count beats differently: the remainder still lands on the same seconds', () => {
    const s = SOURCE();
    const plan = planTransfer(s, TARGET(0.4), { offset: OFFSET, newId });
    for (const src of s.tracks) {
      const out = plan.tracks.find((t) => t.name === src.name)!;
      expect(worst(src, 0.5, out, 0.4, OFFSET, 0, 6), src.name).toBeLessThan(1e-3);
      const endKey = secondsToBeat({ beatDur: 0.4 }, beatToSeconds({ beatDur: 0.5 }, 8) - OFFSET);
      expect(out.keys.some((k) => Math.abs(k[0] - endKey) < 1e-6), src.name).toBe(true);
    }
  });

  it('a linear or a stepped remainder stays ONE exact key', () => {
    const s = SOURCE();
    const plan = planTransfer(s, TARGET(), { offset: OFFSET, newId });
    const lin = plan.tracks.find((t) => t.name === 'Linear')!;
    expect(lin.keys).toEqual([[0, 0.5, 'linear'], [4, 1]]);
    const step = plan.tracks.find((t) => t.name === 'Stepped')!;
    expect(step.keys).toEqual([[0, 0.3, 'stepped'], [4, 0.9]]);
  });

  it('the rest of an ease-out is an ease-out, the rest of a bend toward one a flatter bend: one key each', () => {
    const plan = planTransfer(SOURCE(), TARGET(), { offset: OFFSET, newId });
    const out = plan.tracks.find((t) => t.name === 'Ease out')!;
    expect(out.keys.length).toBe(2);
    expect(out.keys[0][2]).toBe('easeout');
    // +0.5 cut half way: 0.5 · 0.25 / (0.5 + 0.5 · 0.25) = 0.2
    expect(plan.tracks.find((t) => t.name === 'Bend')!.keys.slice(0, 2)).toEqual([[0, expect.any(Number), 'bend:0.200'], [4, 0.9, 'linear']]);
  });

  it('a lane that sits still across the cut keeps its own mode on one key', () => {
    const s = side({ tracks: [lane('s_flat', 'Flat', [[0, 0.4, 'smooth'], [8, 0.4, 'linear'], [12, 1]])] });
    const out = planTransfer(s, TARGET(), { offset: OFFSET, newId }).tracks.find((t) => t.name === 'Flat')!;
    expect(out.keys).toEqual([[0, 0.4, 'smooth'], [4, 0.4, 'linear'], [8, 1]]);
  });
});
