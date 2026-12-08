/**
 * 0.23.1 R2.1 — ONE LINK rule (parameterGroups.linkedKeys), the one every LINKed time edit follows: a drag,
 * the transform box, the arrows, REVERSE, SPREAD, QUANTIZE and the inspector's BEAT. A moving key of component
 * L at beat b takes along, on each other component S, the key at the same beat — the nearest within 5e-4, so a
 * cut a thousandth of a beat wide never matches its partner; of keys stacked on one beat, the one of the same
 * rank — and that key's cut partners only where L has no key at the partner's beat, or L's key there moves too.
 * 0.23.0 matched the FIRST key within 1e-3 (the wrong key of a 0.001 pair, one key of a stacked cut); round 1's
 * drag pulled a sibling's WHOLE cut along even where L kept its own partner standing.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { linkedKeys, linkedKeysOf } from './parameterGroups';
import { E, setActiveSong, songDataFor, type KfPoint, type KfTrack, type ParameterGroup } from './state';
import type { Analysis } from './analysis';

const A = () => ({ beatDur: 0.5, dur: 60, totalBeats: 120, beats: [], downbeats: [], sections: [] }) as unknown as Analysis;
const lane = (id: string, keys: KfPoint[]): KfTrack => ({ id, name: id.toUpperCase(), addr: '', color: '#fff', smooth: false, keys });

function vec3(x: KfPoint[], y: KfPoint[], z: KfPoint[], link = true) {
  const d = songDataFor('link-rule');
  d.analysis = A();
  d.kfTracks = [lane('x', x), lane('y', y), lane('z', z)];
  d.paramGroups = [{
    id: 'pos', label: 'Pos', kind: 'vec3', linkKeyEdits: link,
    components: (['x', 'y', 'z'] as const).map((id) => ({ id: 'c' + id, label: id.toUpperCase(), scalarTrackId: id, units: '', authoredRange: [0, 1] as [number, number], constantValue: 0 })),
  }] as ParameterGroup[];
  setActiveSong('link-rule');
  E.kfTracks = d.kfTracks; E.paramGroups = d.paramGroups;
}
const L = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const at = (id: string, b: number, nth = 0) => L(id).keys.filter((k) => k[0] === b)[nth];
const got = (ls: { tr: KfTrack; key: KfPoint }[]) => ls.map((l) => `${l.tr.id}@${l.key[0]}:${l.key[1]}`).sort();

beforeEach(() => { setActiveSong(null); });

describe('linkedKeys — the key at the same beat', () => {
  it('a cut a thousandth of a beat wide never matches its partner: X@8.001 takes Y@8.001, not Y@8', () => {
    // (8.001 − 8 is a hair UNDER 1e-3 in floating point: 0.23.0's "first key within 1e-3" took Y@8 — and Z@8)
    vec3([[0, 0.2], [8, 0.8], [8.001, 0.35]], [[0, 0.3], [8, 0.1], [8.001, 0.45]], [[0, 0.4], [8, 0.9]]);
    // Y@8 is Y@8.001's cut partner, but X keeps its own key at 8 standing: Y's stays too
    expect(got(linkedKeys('x', at('x', 8.001)))).toEqual(['y@8.001:0.45']);
    expect(got(linkedKeys('x', at('x', 8)))).toEqual(['y@8:0.1', 'z@8:0.9']);
  });

  it('nothing within 5e-4 is no match: a key a thousandth away is another beat', () => {
    vec3([[0, 0.2], [8, 0.8]], [[0, 0.3], [8.001, 0.1]], [[0, 0.4], [7.999, 0.9]]);
    expect(linkedKeys('x', at('x', 8))).toEqual([]);
  });

  it('keys stacked on one beat match by rank: first with first, second with second', () => {
    vec3([[0, 0.2], [8, 0.8], [8, 0.1, 'stepped']], [[0, 0.3], [8, 0.4], [8, 0.6, 'stepped']], [[0, 0.4], [8, 0.9]]);
    // X's first key moving alone: Y's first comes, Y's second stays with X's second (standing); Z has one key there — it comes
    expect(got(linkedKeys('x', at('x', 8, 0)))).toEqual(['y@8:0.4', 'z@8:0.9']);
    expect(got(linkedKeys('x', at('x', 8, 1)))).toEqual(['y@8:0.6', 'z@8:0.9']);
    // both of X's keys moving: Y's whole cut
    const both = new Set([at('x', 8, 0), at('x', 8, 1)]);
    expect(got(linkedKeys('x', at('x', 8, 0), both))).toEqual(['y@8:0.4', 'y@8:0.6', 'z@8:0.9']);
  });
});

describe('linkedKeys — a sibling key\'s cut partners', () => {
  it('come along where the moving component has no key at their beat: a component\'s own cut travels whole', () => {
    vec3([[0, 0.2], [8, 0.8]], [[0, 0.3], [8, 0.1], [8, 0.95, 'stepped']], [[0, 0.4], [7.99, 0.2], [8, 0.9]]);
    expect(got(linkedKeys('x', at('x', 8)))).toEqual(['y@8:0.1', 'y@8:0.95', 'z@7.99:0.2', 'z@8:0.9']);
  });

  it('stay where the moving component keeps its own key standing there: a vector keyed with one cut is never parted', () => {
    vec3([[0, 0.2], [3.99, 0.1], [4, 0.5]], [[0, 0.3], [3.99, 0.15], [4, 0.6]], [[0, 0.4], [3.99, 0.25], [4, 0.7]]);
    expect(got(linkedKeys('x', at('x', 4)))).toEqual(['y@4:0.6', 'z@4:0.7']);
    // …and come along when that key of the moving component moves too
    const both = new Set([at('x', 3.99), at('x', 4)]);
    expect(got(linkedKeys('x', at('x', 4), both))).toEqual(['y@3.99:0.15', 'y@4:0.6', 'z@3.99:0.25', 'z@4:0.7']);
  });

  it('keys that move already are never returned, and nothing links while the parameter does not LINK', () => {
    vec3([[0, 0.2], [4, 0.5]], [[0, 0.3], [4, 0.6]], [[0, 0.4], [4, 0.7]]);
    expect(got(linkedKeys('x', at('x', 4), new Set([at('x', 4), at('y', 4)])))).toEqual(['z@4:0.7']);
    vec3([[0, 0.2], [4, 0.5]], [[0, 0.3], [4, 0.6]], [[0, 0.4], [4, 0.7]], false);
    expect(linkedKeys('x', at('x', 4))).toEqual([]);
  });
});

describe('linkedKeysOf — keys moving together', () => {
  it('the union for a selection, once each, none of the selection itself', () => {
    vec3([[0, 0.2], [3.99, 0.1], [4, 0.5], [8, 0.8]], [[0, 0.3], [3.99, 0.15], [4, 0.6], [8, 0.1], [8, 0.95, 'stepped']], [[0, 0.4], [3.99, 0.25], [4, 0.7], [8, 0.9]]);
    // X@4 and X@8 (not X@3.99): Y@4 and Z@4 without their 3.99 partners (X's stays); Y's cut at 8 whole
    expect(got(linkedKeysOf([at('x', 4), at('x', 8)]))).toEqual(['y@4:0.6', 'y@8:0.1', 'y@8:0.95', 'z@4:0.7', 'z@8:0.9']);
    // Y@8 selected with them: it is not returned, its cut partner still is (X@8 moves)
    expect(got(linkedKeysOf([at('x', 4), at('x', 8), at('y', 8)]))).toEqual(['y@4:0.6', 'y@8:0.95', 'z@4:0.7', 'z@8:0.9']);
  });
});
