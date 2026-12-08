/**
 * 0.23.1 A3 — F (and the lane dialog's "Add a key at the playhead") puts ONE key ON the curve and
 * keeps the curve's shape. 0.23.0 gave the new key the sampled value plus the eased segment's own
 * mode, so both halves played the FULL ease: smooth 0 → 1 over beats 0–4 keyed at beat 1 was 0.125
 * off at beat 2; a bend of 0.6 keyed in the middle 0.084 off. Round 1 re-laid the segment as fitted
 * keys (exact, but about 26 keys for one press); R1.1 splits it with one key, the halves in the
 * shapes that best keep it — within 0.015 of the rise for eases and bends, 0.075 for a smooth S
 * keyed an eighth or more in from an end (splitOneKey.test.ts has the whole of it).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { addKeyAtPlayhead } from './keyframes';
import { undo, undoDepth } from './notes';
import { sampleKeys } from './parameterEvaluation';
import { E, setActiveSong, songDataFor, type KfPoint, type KfTrack } from './state';
import { useApp } from '@/store/app';
import type { Analysis } from './analysis';

function fakeAnalysis(): Analysis {
  const n = 600;
  const flat = new Float32Array(n).fill(0.5);
  const C = { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat };
  return { dur: 20, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 40 } as Analysis;
}

function withLane(keys: KfPoint[], smooth = true): KfTrack {
  useApp.setState({ songs: [], activeSong: 0 });
  const i = useApp.getState().addSong({ name: 'F', dur: 20, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[i];
  const d = songDataFor(song.id);
  d.analysis = fakeAnalysis();
  d.kfTracks = [{ id: 'kt1', name: 'Dim', addr: '', color: '#fff', smooth, keys }];
  d.paramGroups = [];
  setActiveSong(song.id);
  return E.kfTracks[0];
}

const probe = Array.from({ length: 81 }, (_, i) => i * 0.1);
const drift = (tr: KfTrack, before: number[]) => probe.reduce((m, b, i) => Math.max(m, Math.abs(sampleKeys(tr.keys, b, tr.smooth) - before[i])), 0);

beforeEach(() => { withLane([]); });

describe('A3: F keys the lane on its curve', () => {
  // `rise`: the keyed segment's; `bound`: the most the lane may move, in units of that rise (R1.1)
  const eased: { name: string; keys: KfPoint[]; atBeat: number; rise: number; bound: number }[] = [
    { name: 'smooth 0 → 1 over beats 0–4, F at beat 1', keys: [[0, 0, 'smooth'], [4, 1]], atBeat: 1, rise: 1, bound: 0.075 },
    { name: 'a mode-less key on a smooth lane, F at beat 3', keys: [[0, 0], [4, 1]], atBeat: 3, rise: 1, bound: 0.075 },
    { name: 'bend:0.600, F in the middle', keys: [[0, 0, 'bend:0.600'], [4, 1]], atBeat: 2, rise: 1, bound: 0.015 },
    { name: 'ease-in, F at beat 1.5', keys: [[0, 0.2, 'easein'], [4, 0.9], [6, 0.1, 'linear']], atBeat: 1.5, rise: 0.7, bound: 0.015 },
  ];
  for (const c of eased) {
    it(`${c.name}: ONE key, the curve within ${c.bound} of the rise, the key returned where the lane holds it, one undo step`, () => {
      const tr = withLane(c.keys.map((k) => [...k] as KfPoint));
      const before = probe.map((b) => sampleKeys(tr.keys, b, tr.smooth));
      const depth = undoDepth();
      const r = addKeyAtPlayhead(tr, c.atBeat * 0.5, false)!;
      expect(r.added).toBe(true);
      expect(r.key[0]).toBe(c.atBeat);
      expect(tr.keys).toHaveLength(c.keys.length + 1);
      expect(tr.keys[r.index]).toBe(r.key);
      expect(r.key[1]).toBeCloseTo(before[c.atBeat * 10], 3);
      expect(typeof r.key[2]).toBe('string');
      expect(drift(tr, before) / c.rise).toBeLessThanOrEqual(c.bound);
      expect(undoDepth()).toBe(depth + 1);
      undo();
      expect(E.kfTracks[0].keys).toEqual(c.keys);
    });
  }

  it('a linear and a stepped segment simply split, both halves keeping the mode', () => {
    const tr = withLane([[0, 0, 'linear'], [4, 1, 'stepped'], [8, 0.2]]);
    expect(addKeyAtPlayhead(tr, 0.5, false)!.key).toEqual([1, 0.25, 'linear']);
    expect(addKeyAtPlayhead(tr, 3, false)!.key).toEqual([6, 1, 'stepped']);
    expect(tr.keys).toEqual([[0, 0, 'linear'], [1, 0.25, 'linear'], [4, 1, 'stepped'], [6, 1, 'stepped'], [8, 0.2]]);
  });

  it('before the first key, after the last and on a key\'s beat it does what it always did', () => {
    const tr = withLane([[2, 0.4, 'linear'], [4, 1]]);
    expect(addKeyAtPlayhead(tr, 0.5, false)).toMatchObject({ key: [1, 0.4, 'smooth'], index: 0, added: true });
    expect(addKeyAtPlayhead(tr, 3, false)).toMatchObject({ key: [6, 1, 'smooth'], index: 3, added: true });
    const on = addKeyAtPlayhead(tr, 1.02, false)!;                    // beat 2.04: the key at 2 is picked, nothing added
    expect(on.added).toBe(false);
    expect(on.key).toBe(tr.keys[1]);
    expect(tr.keys).toHaveLength(4);
    const empty = withLane([]);
    expect(addKeyAtPlayhead(empty, 1, false)?.key).toEqual([2, 0.5, 'smooth']);
  });
});
