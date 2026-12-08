/**
 * 0.23.1 R1.1 — ONE KEY, BEST SHAPES. F (and the lane dialog's "Add a key at the playhead") and a
 * parameter's KEY add exactly one key. Round 1 made them exact with insertKeyOnCurve, which re-lays
 * an eased segment as fitted keys: one press of F on a default (smooth) lane left about 26 keys,
 * many closer together than CUT_UNIT_BEATS, which THIN, QUANTIZE and the cut rules then read as
 * cuts. Now the key goes on the curve's value and the two halves take the shapes of the family
 * (linear, smooth, ease-in, ease-out, bend:τ on the 0.001 grid) that best keep the curve — exact
 * where the family allows it, and within the measured bounds (in units of the segment's rise)
 * everywhere else. insertKeyOnCurve, the segment dialog's explicit "Insert a key on the curve",
 * now shares exact Hermite halves for named eases and bends [0.26.0]; only an out-of-box custom ease needs a re-draw.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { addKeyAtPlayhead } from './keyframes';
import { groupLanes, keyAllComponents } from './parameterGroups';
import { CUT_UNIT_BEATS, insertKeyOnCurve, splitModes, splitSegmentOneKey } from './kfEdit';
import { undo, undoDepth } from './notes';
import { bendHeadTau, bendMode, bendTailTau, bendTau, sampleKeys } from './parameterEvaluation';
import { allSongData, E, setActiveSong, songDataFor, type KfPoint, type KfTrack } from './state';
import { useApp } from '@/store/app';
import type { Analysis } from './analysis';

const A = () => ({ beatDur: 0.5, dur: 60, totalBeats: 120, beats: [], downbeats: [], sections: [] }) as unknown as Analysis;
const lane = (id: string, keys: KfPoint[], smooth = true): KfTrack => ({ id, name: id, addr: '', color: '#fff', smooth, keys });
const copy = (keys: readonly KfPoint[]) => keys.map((k) => [...k] as KfPoint);
const track = (id: string) => E.kfTracks.find((t) => t.id === id)!;

function start(tracks: KfTrack[]) {
  useApp.setState({ songs: [], activeSong: 0 });
  allSongData().clear();
  const d = songDataFor('song_one');
  d.kfTracks = tracks;
  d.paramGroups = [];
  d.analysis = A();
  setActiveSong('song_one');
}

/** The largest change in a lane's value between `from` and `to`, sampled every 1/64 beat, over `rise` (the segment's). */
function drift(before: readonly KfPoint[], after: KfTrack, from: number, to: number, rise = 1): number {
  let worst = 0;
  for (let b = from; b <= to + 1e-9; b += 1 / 64) worst = Math.max(worst, Math.abs(sampleKeys(after.keys, b, after.smooth) - sampleKeys(before as KfPoint[], b, after.smooth)));
  return worst / Math.abs(rise);
}

/** A 64-beat segment 0 → 1 in `mode`, split with one key at `beat`: the new lane and its drift over the segment's rise. */
function split64(mode: string, beat: number) {
  const tr = lane('s', [[0, 0, mode], [64, 1]]);
  const before = copy(tr.keys);
  const nk = splitSegmentOneKey(tr, beat)!;
  return { tr, nk, drift: drift(before, tr, 0, 64) };
}

beforeEach(() => start([lane('dim', [[0, 0], [8, 1]])]));

describe('R1.1: F and KEY add exactly one key', () => {
  it('one press of F on a default (smooth) lane adds ONE key — not a run of fitted keys closer than a cut', () => {
    const tr = track('dim');
    const depth = undoDepth();
    const r = addKeyAtPlayhead(tr, 1.5, false)!;                     // 1.5 s = beat 3
    expect(r.added).toBe(true);
    expect(tr.keys.map((k) => k[0])).toEqual([0, 3, 8]);
    expect(r.key).toBe(tr.keys[1]);
    expect(r.index).toBe(1);
    for (let i = 1; i < tr.keys.length; i++) expect(tr.keys[i][0] - tr.keys[i - 1][0]).toBeGreaterThanOrEqual(CUT_UNIT_BEATS);
    expect(tr.keys.slice(0, 2).every((k) => typeof k[2] === 'string' && k[2].length > 0)).toBe(true);
    expect(r.key[1]).toBe(Math.round(sampleKeys([[0, 0], [8, 1]], 3, true) * 1000) / 1000);   // on the curve, on the 1e-3 grid
    expect(drift([[0, 0], [8, 1]], tr, 0, 8)).toBeLessThanOrEqual(0.075);
    expect(undoDepth()).toBe(depth + 1);
    undo();
    expect(track('dim').keys).toEqual([[0, 0], [8, 1]]);
  });

  it('KEY on a parameter adds ONE key per component, whatever shape each lane plays', () => {
    start([lane('x', [[0, 0], [8, 1]]), lane('y', [[0, 0.1, 'easein'], [8, 0.9]]), lane('z', [[0, 0.8, 'bend:-0.400'], [8, 0.2]])]);
    const g = groupLanes({ kind: 'vec3', label: 'P', trackIds: ['x', 'y', 'z'] })!;
    const before = ['x', 'y', 'z'].map((id) => copy(track(id).keys));
    const depth = undoDepth();
    const keys = keyAllComponents(g.id, 2.5, false);                 // 2.5 s = beat 5
    expect(undoDepth()).toBe(depth + 1);
    ['x', 'y', 'z'].forEach((id, i) => {
      const t = track(id);
      expect(t.keys.map((k) => k[0])).toEqual([0, 5, 8]);
      expect(t.keys[1]).toBe(keys[i]);
      expect(typeof keys[i][2]).toBe('string');
      expect(drift(before[i], t, 0, 8, before[i][1][1] - before[i][0][1])).toBeLessThanOrEqual(i === 0 ? 0.075 : 0.015);
    });
  });

  it('the start key keeps its identity (its mode set in place); the new key says its mode and sits on the curve', () => {
    const tr = lane('s', [[0, 0.1, 'bend:0.600'], [8, 0.9]]);
    const k0 = tr.keys[0];
    const nk = splitSegmentOneKey(tr, 4)!;
    expect(tr.keys[0]).toBe(k0);
    expect(tr.keys[1]).toBe(nk);
    expect(tr.keys).toHaveLength(3);
    expect(k0[2]).toBe(splitModes('bend:0.600', 0.5).head);
    expect(nk[2]).toBe(splitModes('bend:0.600', 0.5).tail);
    expect(nk[1]).toBe(Math.round(sampleKeys([[0, 0.1, 'bend:0.600'], [8, 0.9]], 4, true) * 1000) / 1000);
    expect(splitSegmentOneKey(tr, 0)).toBeNull();                    // on a key, before the first, after the last: not inside a segment
    expect(splitSegmentOneKey(tr, 9)).toBeNull();
  });
});

describe('R1.1: exact where the family allows it', () => {
  it('a linear segment splits linear | linear, the curve unchanged', () => {
    const tr = lane('s', [[0, 0.2, 'linear'], [8, 1]]);
    const before = copy(tr.keys);
    splitSegmentOneKey(tr, 2);
    expect(tr.keys).toEqual([[0, 0.2, 'linear'], [2, 0.4, 'linear'], [8, 1]]);
    expect(drift(before, tr, 0, 8)).toBeLessThan(1e-12);
  });

  it('a stepped segment keeps its hold and its jump', () => {
    const tr = lane('s', [[0, 0.3, 'stepped'], [8, 0.9]]);
    const before = copy(tr.keys);
    splitSegmentOneKey(tr, 5);
    expect(tr.keys).toEqual([[0, 0.3, 'stepped'], [5, 0.3, 'stepped'], [8, 0.9]]);
    expect(drift(before, tr, 0, 8)).toBe(0);
    expect(sampleKeys(tr.keys, 7.999, true)).toBe(0.3);
  });

  it('a flat segment keeps its mode on both sides', () => {
    const tr = lane('s', [[0, 0.4, 'smooth'], [8, 0.4]]);
    splitSegmentOneKey(tr, 3);
    expect(tr.keys).toEqual([[0, 0.4, 'smooth'], [3, 0.4, 'smooth'], [8, 0.4]]);
  });

  it('the tail of an ease-out is an ease-out, the tail of a positive bend exactly the flatter bend τ(1−a)² / (1 − τ + τ(1−a)²)', () => {
    for (const a of [1 / 8, 0.3, 0.5, 0.7, 7 / 8]) {
      expect(splitModes('easeout', a).tail).toBe('easeout');
      expect(splitModes('easeout', a).tailMiss).toBeLessThan(1e-12);
      for (const tau of [0.25, 0.6, 0.9]) {
        const want = bendTailTau(tau, a);
        const got = splitModes(bendMode(tau), a);
        expect(bendTau(got.tail)).toBe(want);
        expect(got.tailMiss).toBe(0);                              // full digits preserve the exact shape
      }
    }
  });

  it('the head of an ease-in is an ease-in, the head of a negative bend exactly the bend τa² / (1 + τ − τa²)', () => {
    for (const a of [1 / 8, 0.3, 0.5, 0.7, 7 / 8]) {
      expect(splitModes('easein', a).head).toBe('easein');
      expect(splitModes('easein', a).headMiss).toBeLessThan(1e-12);
      for (const tau of [-0.25, -0.6, -0.9]) {
        const want = bendHeadTau(tau, a);
        const got = splitModes(bendMode(tau), a);
        expect(bendTau(got.head)).toBe(want);
        expect(got.headMiss).toBe(0);
      }
    }
  });

  it('on the lane the exact half plays as before, to within the 1e-3 its key is written to', () => {
    const { tr } = split64('easeout', 20);
    expect(tr.keys[1][2]).toBe('easeout');
    expect(drift([[0, 0, 'easeout'], [64, 1]], tr, 20, 64)).toBeLessThan(6e-4);
    const neg = split64('bend:-0.600', 40);                          // a = 0.625: τ' = −0.6·a² / (1 − 0.6 + 0.6·a²)
    expect(neg.tr.keys[0][2]).toBe(`bend:${bendHeadTau(-0.6, 0.625)}`);
    expect(drift([[0, 0, 'bend:-0.600'], [64, 1]], neg.tr, 0, 40)).toBeLessThan(6e-4);
  });
});

describe('R1.1: the measured bounds, in units of the segment\'s rise', () => {
  it('ease-in, ease-out and bends stay within 0.015, split anywhere', () => {
    for (const mode of ['easein', 'easeout', 'bend:0.300', 'bend:-0.300', 'bend:0.600', 'bend:-0.600', 'bend:0.950', 'bend:-0.950']) {
      let worst = 0;
      for (let b = 1; b < 64; b++) worst = Math.max(worst, split64(mode, b).drift);
      expect(worst, mode).toBeLessThanOrEqual(0.015);
    }
  });

  it('a smooth S splits as exact ease shapes with only the new key value rounded to 1e-3', () => {
    expect(split64('smooth', 32).drift).toBeLessThanOrEqual(0.025);
    for (const b of [8, 16, 24, 40, 48, 56]) expect(split64('smooth', b).drift, `beat ${b}`).toBeLessThanOrEqual(0.075);
    let worst = 0;
    for (let b = 1; b < 64; b++) worst = Math.max(worst, split64('smooth', b).drift);
    expect(worst).toBeLessThanOrEqual(0.077);
    expect(worst).toBeLessThanOrEqual(0.0005 + 1e-12);
  });

  it('one key is always one key: a sweep of splits never adds more than the key itself', () => {
    for (const mode of ['smooth', 'easein', 'bend:0.600']) for (let b = 1; b < 64; b += 7) expect(split64(mode, b).tr.keys).toHaveLength(3);
  });
});

describe('R1.1: the segment dialog\'s "Insert a key on the curve" stays exact', () => {
  it('insertKeyOnCurve uses one key and exact ease halves that keep the curve within the key value rounding', () => {
    const tr = lane('s', [[0, 0, 'smooth'], [8, 1]]);
    const before = copy(tr.keys);
    const nk = insertKeyOnCurve(tr, 3)!;
    expect(tr.keys).toHaveLength(3);
    expect(tr.keys).toContain(nk);
    expect(drift(before, tr, 0, 8)).toBeLessThanOrEqual(0.0005 + 1e-12);
  });
});
