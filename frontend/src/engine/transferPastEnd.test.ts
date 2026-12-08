/**
 * 0.23.1 H3 X2 — TRANSFER counts every key that lands past the end of the new song, the head's too.
 *
 * planTransfer counted `pastEnd` for the lane's own keys only. The head it lays at the new start — the rest of the
 * segment the new recording cut into, laid again in a few keys when it is an S — runs on to where that segment ends,
 * and when the new song is shorter than that segment its keys land past the end as well: an S from beat 0 to beat 200
 * cut at beat 4, onto a 60 beat song, put eight keys past the end and the lane said two.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { planTransfer, type TransferSide } from './songTransfer';
import type { KfPoint, KfTrack } from './state';

// the head's slice, replaceable per test (the real one otherwise) — to lay a head key on the beat of the key that ends it
const slice = vi.hoisted(() => ({ override: null as null | ((k0: KfPoint, k1: KfPoint, a: number, b: number) => KfPoint[]) }));
vi.mock('./kfGen/util', async (importOriginal) => {
  const real = await importOriginal<typeof import('./kfGen/util')>();
  return { ...real, sliceSegment: (...a: Parameters<typeof real.sliceSegment>) => (slice.override ? slice.override(a[0], a[1], a[2], a[3]) : real.sliceSegment(...a)) };
});

let seq = 0;
const newId = (p: string) => `${p}_${++seq}`;
const lane = (id: string, name: string, keys: KfPoint[]): KfTrack => ({ id, name, addr: '', color: '#7dd8ff', smooth: true, keys });
const side = (o: Partial<TransferSide> = {}): TransferSide => ({ name: 'OLD', timing: { beatDur: 0.5 }, duration: 200, tracks: [], groups: [], ...o });
const past = (t: KfTrack, end: number) => t.keys.filter((k) => k[0] > end + 1e-6).length;

afterEach(() => { slice.override = null; });

describe('TRANSFER counts the head keys that land past the end (0.23.1 H3 X2)', () => {
  it('an S from 0 to 200 cut at beat 4, onto a 30 s song (60 beats): every key past beat 60 is counted — 8, not 2', () => {
    const source = side({ tracks: [lane('s', 'Sweep', [[0, 0, 'smooth'], [200, 1, 'linear'], [204, 0.5]])] });
    const target = side({ name: 'NEW', duration: 30, tracks: [lane('kt1', '', [])] });
    const plan = planTransfer(source, target, { offset: 2, newId });
    const out = plan.tracks.find((t) => t.name === 'Sweep')!;
    const row = plan.lanes.find((l) => l.name === 'Sweep')!;
    expect(row.headKeys).toBeGreaterThan(2);
    expect(past(out, 60)).toBe(8);
    expect(row.pastEnd).toBe(8);                                           // it said 2: the lane's own two keys
    expect(row.keysOut).toBe(out.keys.length);
  });

  it('a song long enough for the whole head counts only what is past its end', () => {
    const source = side({ tracks: [lane('s', 'Sweep', [[0, 0, 'smooth'], [200, 1, 'linear'], [204, 0.5]])] });
    const target = side({ name: 'NEW', duration: 99, tracks: [lane('kt1', '', [])] });   // 198 beats: the head fits, the lane's own keys (196, 200) half do
    const row = planTransfer(source, target, { offset: 2, newId }).lanes[0];
    expect(row.pastEnd).toBe(1);
  });

  it('a real key that replaces a head key past the end gives its count back: each key past the end is counted once', () => {
    // a head laid up to and ON the beat of the key that ends it (206 source beats → 202 new): the real key takes its place
    slice.override = (k0, k1, a) => [[a, k0[1], 'smooth'], [(a + k1[0]) / 2, (k0[1] + k1[1]) / 2, 'smooth'], [k1[0], k1[1], 'smooth']];
    const source = side({ tracks: [lane('s', 'Sweep', [[0, 0, 'smooth'], [206, 1, 'linear'], [210, 0.5]])] });
    const target = side({ name: 'NEW', duration: 30, tracks: [lane('kt1', '', [])] });
    const plan = planTransfer(source, target, { offset: 2, newId });
    const out = plan.tracks.find((t) => t.name === 'Sweep')!;
    const row = plan.lanes.find((l) => l.name === 'Sweep')!;
    expect(out.keys).toEqual([[0, 0, 'smooth'], [101, 0.5, 'smooth'], [202, 1, 'linear'], [206, 0.5]]);
    expect(row.headKeys).toBe(2);
    expect(row.pastEnd).toBe(past(out, 60));
    expect(row.pastEnd).toBe(3);
  });
});
