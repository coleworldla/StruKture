/**
 * 0.23.1 A2 — KEY (the parameter header's button, the PARAMETER dialog's "Key every component")
 * puts ONE key per component ON its curve, the lane keeping its shape around it. 0.23.0 wrote
 * [beat, value] with no mode, so the segment after the new key played the lane default (component
 * lanes are smooth): a LINEAR segment turned into an S, a STEPPED hold into a ramp. A linear or
 * stepped segment splits exactly; an eased one takes the best shapes of the family (R1.1 — a smooth S
 * keyed in its middle within 0.025 of its rise).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { groupLanes, keyAllComponents, patchComponent } from './parameterGroups';
import { undo, undoDepth } from './notes';
import { sampleKeys } from './parameterEvaluation';
import { allSongData, E, setActiveSong, songDataFor, type KfPoint, type KfTrack } from './state';
import { useApp } from '@/store/app';
import type { Analysis } from './analysis';

const A = () => ({ beatDur: 0.5, dur: 60, totalBeats: 120, beats: [], downbeats: [], sections: [] }) as unknown as Analysis;
const lane = (id: string, keys: KfPoint[] = []): KfTrack => ({ id, name: `pos ${id}`, addr: '', color: '#fff', smooth: true, keys });

function start(tracks: KfTrack[]) {
  useApp.setState({ songs: [], activeSong: 0 });
  allSongData().clear();
  const d = songDataFor('song_k');
  d.kfTracks = tracks;
  d.paramGroups = [];
  d.analysis = A();
  setActiveSong('song_k');
}

const probe = Array.from({ length: 161 }, (_, i) => i * 0.1);
const curve = (t: KfTrack) => probe.map((b) => sampleKeys(t.keys, b, t.smooth));
const worst = (a: number[], b: number[]) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), 0);
const track = (id: string) => E.kfTracks.find((t) => t.id === id)!;

beforeEach(() => start([
  lane('x', [[0, 0, 'linear'], [8, 1]]),
  lane('y', [[0, 0.2, 'stepped'], [8, 0.9]]),
  lane('z', [[0, 0, 'smooth'], [8, 1]]),
]));

describe('A2: KEY writes each component key on its curve', () => {
  it('a LINEAR and a STEPPED lane keyed at beat 4 play exactly as before, a SMOOTH one within 0.025 of its rise — one key each', () => {
    const g = groupLanes({ kind: 'vec3', label: 'P', trackIds: ['x', 'y', 'z'] })!;
    const before = ['x', 'y', 'z'].map((id) => curve(track(id)));
    const depth = undoDepth();
    const keys = keyAllComponents(g.id, 2, false);                 // 2 s = beat 4
    expect(undoDepth()).toBe(depth + 1);
    expect(keys.map((k) => k[0])).toEqual([4, 4, 4]);
    ['x', 'y', 'z'].forEach((id, i) => {
      expect(track(id).keys.map((k) => k[0])).toEqual([0, 4, 8]);
      expect(track(id).keys[1]).toBe(keys[i]);                       // what comes back is what the lane holds
      expect(worst(curve(track(id)), before[i])).toBeLessThanOrEqual(id === 'z' ? 0.025 : 1e-12);
      expect(track(id).keys.filter((k) => k[0] < 8).every((k) => typeof k[2] === 'string' && k[2].length > 0)).toBe(true);
    });
    expect(sampleKeys(track('x').keys, 5, true)).toBeCloseTo(0.625, 6);   // linear, not an S (0.578)
    expect(sampleKeys(track('y').keys, 6, true)).toBe(0.2);               // still holding until beat 8
    expect(keys[0]).toEqual([4, 0.5, 'linear']);
    expect(keys[1]).toEqual([4, 0.2, 'stepped']);
    expect(undo()).toBe(true);
    expect(track('x').keys).toEqual([[0, 0, 'linear'], [8, 1]]);
  });

  it('a keyless component is keyed at its constant, with the lane\'s mode spelled out; a key already there is kept', () => {
    start([lane('x', [[0, 0, 'linear'], [4, 0.5, 'linear'], [8, 1]]), lane('y')]);
    const g = groupLanes({ kind: 'vec2', label: 'P', trackIds: ['x', 'y'] })!;
    patchComponent(g.id, g.components[1].id, { constantValue: 0.9 });
    const keys = keyAllComponents(g.id, 2, false);
    expect(keys[0]).toBe(track('x').keys[1]);
    expect(track('x').keys).toHaveLength(3);
    expect(track('y').keys).toEqual([[4, 0.9, 'smooth']]);
  });

  it('after a lane\'s last key the new key holds its value and carries a mode', () => {
    start([lane('x', [[0, 0.3, 'linear'], [2, 0.7, 'linear']]), lane('y', [[6, 0.1]])]);
    const g = groupLanes({ kind: 'vec2', label: 'P', trackIds: ['x', 'y'] })!;
    const keys = keyAllComponents(g.id, 2, false);
    expect(keys[0]).toEqual([4, 0.7, 'smooth']);
    expect(keys[1]).toEqual([4, 0.1, 'smooth']);                        // before y's first key: it holds that key's value
    expect(track('y').keys.map((k) => k[0])).toEqual([4, 6]);
  });
});
