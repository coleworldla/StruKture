import { describe, expect, it } from 'vitest';
import { planTransfer, type TransferSide } from './songTransfer';
import { sampleKeys } from './parameterEvaluation';
import { secondsToBeat } from './tempoMap';
import type { KfPoint, KfTrack } from './state';

/*
 * 0.23.1 — a CUT (two keys on one beat: the value arriving, then the value leaving) survives a transfer. planTransfer
 * dropped the key before any key that landed on its beat — meant for the head key made for the cut, it took the
 * first key of every real cut too, so 'hold 0, then jump to 1' became a ramp from 0 to 1 (since 0.22.9).
 */
let seq = 0;
const newId = (p: string) => `${p}_${++seq}`;
const lane = (id: string, name: string, keys: KfPoint[]): KfTrack => ({ id, name, addr: '', color: '#7dd8ff', smooth: true, keys });
const side = (o: Partial<TransferSide> = {}): TransferSide => ({ name: 'OLD', timing: { beatDur: 0.5 }, duration: 60, tracks: [], groups: [], ...o });
const TARGET = () => side({ name: 'NEW', tracks: [lane('kt1', '', [])] });
const CUT: KfPoint[] = [[0, 0, 'linear'], [4, 0, 'linear'], [4, 1, 'linear'], [8, 1]];

const moved = (keys: KfPoint[], offset: number) => {
  const plan = planTransfer(side({ tracks: [lane('s', 'Cut', keys)] }), TARGET(), { offset, newId });
  return { plan, out: plan.tracks.find((t) => t.name === 'Cut')! };
};

/** The two lanes over the new song's seconds [from, to], a hair off every key so a cut's own instant is not the sample. */
function worst(src: KfPoint[], out: KfTrack, offset: number, from: number, to: number): number {
  let w = 0;
  for (let i = 0; i <= 2000; i++) {
    const t = from + ((to - from) * i) / 2000 + 1.3e-5;
    w = Math.max(w, Math.abs(sampleKeys(src, secondsToBeat({ beatDur: 0.5 }, t + offset), true) - sampleKeys(out.keys, secondsToBeat({ beatDur: 0.5 }, t), out.smooth)));
  }
  return w;
}

describe('TRANSFER keeps a cut a cut [0.23.1]', () => {
  it('the same instant: the lane comes over key for key, both keys of the cut included', () => {
    const { plan, out } = moved(CUT, 0);
    expect(out.keys).toEqual(CUT);                                                    // was [[0, 0, 'linear'], [4, 1, 'linear'], [8, 1]]
    expect(plan.lanes[0]).toMatchObject({ keysIn: 4, keysOut: 4, droppedBefore: 0, headKeys: 0 });
  });

  it('moved by a second: the head holds 0, then the cut jumps to 1 on the beat it moved to', () => {
    const { plan, out } = moved(CUT, 1);
    expect(out.keys).toEqual([[0, 0, 'linear'], [2, 0, 'linear'], [2, 1, 'linear'], [6, 1]]);   // was a ramp: [[0, 0, 'linear'], [2, 1, 'linear'], [6, 1]]
    expect(plan.lanes[0]).toMatchObject({ keysIn: 4, keysOut: 4, droppedBefore: 1, headKeys: 1 });
    expect(sampleKeys(out.keys, 1.999, true)).toBe(0);                                 // held, not half way up a ramp
    expect(sampleKeys(out.keys, 2.001, true)).toBe(1);
    expect(worst(CUT, out, 1, 0, 5)).toBeLessThan(1e-9);
  });

  it('a cut a thousandth of a beat wide stays that wide, exact and moved', () => {
    const narrow: KfPoint[] = [[0, 0, 'linear'], [4, 0, 'linear'], [4.001, 1, 'linear'], [8, 1]];
    expect(moved(narrow, 0).out.keys).toEqual(narrow);
    const { out } = moved(narrow, 1);
    expect(out.keys).toEqual([[0, 0, 'linear'], [2, 0, 'linear'], [2.001, 1, 'linear'], [6, 1]]);
    expect(worst(narrow, out, 1, 0, 5)).toBeLessThan(1e-9);
  });

  it('a stepped cut and a smooth lane keep theirs too', () => {
    const stepped: KfPoint[] = [[0, 0.2, 'stepped'], [6, 0.2, 'smooth'], [6, 0.9, 'smooth'], [10, 0.4]];
    const { plan, out } = moved(stepped, 1);
    expect(out.keys).toEqual([[0, 0.2, 'stepped'], [4, 0.2, 'smooth'], [4, 0.9, 'smooth'], [8, 0.4]]);
    expect(plan.lanes[0].keysOut).toBe(4);
    expect(worst(stepped, out, 1, 0, 5)).toBeLessThan(1e-9);
  });

  it('the head key made for the cut still gives way to a real key on its beat — and the cut behind it stays', () => {
    // the new recording starts ON the cut (source beat 4): the head is one key at 0, and the cut's first key replaces it
    const { plan, out } = moved(CUT, 2);
    expect(out.keys).toEqual([[0, 0, 'linear'], [0, 1, 'linear'], [4, 1]]);
    expect(plan.lanes[0]).toMatchObject({ keysIn: 4, keysOut: 3, droppedBefore: 1, headKeys: 0 });
    expect(worst(CUT, out, 2, 0, 3)).toBeLessThan(1e-9);
  });

  it('three keys stacked on one beat (older lanes have them): the first and the last stay, as playback hears them', () => {
    const three: KfPoint[] = [[0, 0, 'linear'], [4, 0, 'linear'], [4, 0.5, 'stepped'], [4, 1, 'linear'], [8, 1]];
    const { plan, out } = moved(three, 1);
    expect(out.keys).toEqual([[0, 0, 'linear'], [2, 0, 'linear'], [2, 1, 'linear'], [6, 1]]);
    expect(plan.lanes[0]).toMatchObject({ keysIn: 5, keysOut: 4 });
    expect(worst(three, out, 1, 0, 5)).toBeLessThan(1e-9);
  });
});
