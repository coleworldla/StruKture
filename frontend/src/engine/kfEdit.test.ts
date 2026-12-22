import { beforeEach, describe, expect, it } from 'vitest';
import {
  alignValues, CUT_UNIT_BEATS, distributeKeys, duplicateTrack, hitSegment, invertValues, keyMode, keysByTrack, laneBlocks, mirrorMode, moveLane,
  normalizeValues, offsetValues, quantizeKeys, reverseKeys, segmentStartsFor, setKeyBeat, setKeyValue, setSegmentModes, setTrackModes, thinKeys,
} from './kfEdit';
import { groupLanes, kfLaneWeight, kfRows, layoutKfRows, patchGroup, KF_GROUP_ROW_PX, KF_LANE_MAX_WEIGHT, KF_LANE_MIN_WEIGHT, KF_MIN_LANE_PX, KF_MIN_ROW_PX } from './parameterGroups';
import { sampleKeys } from './parameterEvaluation';
import { bendThrough } from './kfEdit';
import { bendMode, bendTau, easeUnit } from './parameterEvaluation';
import { setMoods } from './moods';
import { allSongData, E, setActiveSong, songDataFor, type KfPoint, type KfTrack } from './state';
import { useApp } from '@/store/app';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { usePrefs } from '@/persist/prefs';
import { useSettings, defaultSettings } from '@/settings/settings';
import { useLibrary } from './libraryStore';
import { useProject } from './project';
import type { Analysis } from './analysis';

const lane = (id: string, name: string, keys: KfPoint[] = [], smooth = true): KfTrack => ({ id, name, addr: '', color: '#fff', smooth, keys });
const copyKeys = (keys: readonly KfPoint[]) => keys.map((k) => [...k] as KfPoint);
const beatsOf = (tr: KfTrack) => tr.keys.map((k) => k[0]);
/** the most keys on any one beat */
const maxStack = (keys: readonly KfPoint[]) => Math.max(0, ...keys.map((k) => keys.filter((q) => Math.abs(q[0] - k[0]) < 1e-9).length));
/**
 * After a REVERSE: every key is still the same array — but for a zero-length middle key of a cut the span split (one
 * key of it selected, the other outside): the mirrored cut lands on the outside key's beat, and that beat keeps its
 * first key and its last (0.23.1: at most two keys on a beat). A dropped key sits on an end of the span, whose beat
 * then holds two keys.
 */
function expectKeysKept(refs: readonly KfPoint[], tr: KfTrack, from: number, to: number, stackBefore: number) {
  for (const k of refs) {
    if (tr.keys.includes(k)) continue;
    expect(Math.abs(k[0] - from) < 1e-9 || Math.abs(k[0] - to) < 1e-9).toBe(true);
    expect(tr.keys.filter((q) => Math.abs(q[0] - k[0]) < 1e-9)).toHaveLength(2);
  }
  if (stackBefore <= 2) expect(maxStack(tr.keys)).toBeLessThanOrEqual(2);
}
const halfBeat = (b: number) => Math.round(b * 2) / 2;

/**
 * The lane played backwards over [from, to]: at `from + to − b` afterwards it is what it was at `b`
 * before. Checked at 200 beats spread over the span, leaving out the instants a key sits on (a jump
 * has no single value there). Returns the beats where it is not, with both values.
 */
function reversalMismatches(before: KfPoint[], after: KfPoint[], from: number, to: number, smooth: boolean): { b: number; was: number; now: number }[] {
  const keyed = before.map((k) => k[0]);
  const bad: { b: number; was: number; now: number }[] = [];
  let checked = 0;
  for (let i = 0; i < 200; i++) {
    const b = from + ((to - from) * (i + 0.37)) / 200;
    if (keyed.some((x) => Math.abs(x - b) < 1e-6)) continue;
    checked++;
    const was = sampleKeys(before, b, smooth);
    const now = sampleKeys(after, from + to - b, smooth);
    if (Math.abs(was - now) > 1e-9) bad.push({ b, was, now });
  }
  expect(checked).toBeGreaterThan(190);
  return bad;
}

const A = () => ({ beatDur: 0.5, dur: 60, totalBeats: 120, beats: [], downbeats: [], sections: [] }) as unknown as Analysis;

function startSong(id = 'song_a', tracks: KfTrack[] = [lane('x', 'pos x', [[0, 0.2], [8, 0.8]]), lane('y', 'pos y', [[4, 0.5]]), lane('z', 'pos z'), lane('solo', 'Beam', [[0, 1]])]) {
  const d = songDataFor(id);
  d.kfTracks = tracks;
  d.paramGroups = [];
  d.analysis = A();
  setActiveSong(id);
}

beforeEach(() => {
  setFileStore(new MemoryFileStore());
  usePrefs.setState({ home: '/Users/test/Documents/StruKture', recent: [], lastProject: '' });
  useLibrary.setState({ entries: [], scannedAt: 0 });
  useProject.setState({ path: '', name: '', dirty: false, started: false, loading: false });
  useSettings.getState().replace(defaultSettings());
  useApp.setState({ songs: [], activeSong: 0 });
  allSongData().clear();
  setMoods([]);
  setActiveSong(null);
});

describe('a lane\'s height and the rows KEYFRAMES lays out', () => {
  it('a lane weighs 1 unless it says otherwise, and a weight is held to 0.5–6 with junk read as 1', () => {
    expect(kfLaneWeight(undefined)).toBe(1);
    expect(kfLaneWeight({})).toBe(1);
    expect(kfLaneWeight({ h: 2.5 })).toBe(2.5);
    expect(kfLaneWeight({ h: 0.2 })).toBe(KF_LANE_MIN_WEIGHT);
    expect(kfLaneWeight({ h: 40 })).toBe(KF_LANE_MAX_WEIGHT);
    expect([KF_LANE_MIN_WEIGHT, KF_LANE_MAX_WEIGHT]).toEqual([0.5, 6]);
    for (const junk of [NaN, Infinity, -Infinity, 0, -2, '3', null]) expect(kfLaneWeight({ h: junk as unknown as number })).toBe(1);
  });

  it('rows share the height by their weight and report the height of a normal lane', () => {
    const tracks = [{ ...lane('a', ''), h: 2 }, lane('b', ''), { ...lane('c', ''), h: 0.5 }];
    const fit = layoutKfRows(kfRows(tracks, [], null), 350);                    // 3.5 weights over 350 px
    expect(fit.unit).toBe(100);
    expect(fit.rows.map((r) => [r.y, r.h])).toEqual([[0, 200], [200, 100], [300, 50]]);
    expect(fit.contentH).toBe(350);
    expect(fit.scrollMax).toBe(0);
  });

  it('squeezed, a normal lane stops at KF_MIN_ROW_PX, a small one at KF_MIN_LANE_PX, a tall one keeps its share — and the list scrolls', () => {
    const tracks = [lane('a', ''), lane('b', ''), lane('c', '')];
    tracks[0].h = 2;
    tracks[2].h = 0.5;
    const tight = layoutKfRows(kfRows(tracks, [], null), 100);
    expect(tight.unit).toBe(KF_MIN_ROW_PX);
    expect(tight.rows.map((r) => r.h)).toEqual([2 * KF_MIN_ROW_PX, KF_MIN_ROW_PX, KF_MIN_LANE_PX]);   // 0.5 × 46 = 23 would be too small
    expect(tight.contentH).toBe(3 * KF_MIN_ROW_PX + KF_MIN_LANE_PX);
    expect(tight.scrollMax).toBe(3 * KF_MIN_ROW_PX + KF_MIN_LANE_PX - 100);
    for (const r of tight.rows) expect(r.h).toBeGreaterThanOrEqual(r.kind === 'track' && kfLaneWeight(r.track) >= 1 ? KF_MIN_ROW_PX : KF_MIN_LANE_PX);
  });

  it('a group header stays a slim strip while its lanes take their weight of what is left', () => {
    startSong();
    E.kfTracks[0].h = 2;                                                        // pos x
    groupLanes({ kind: 'vec2', label: 'P', trackIds: ['x', 'y'] });
    const fit = layoutKfRows(kfRows(), KF_GROUP_ROW_PX + 400);                  // weights 2 + 1 + 1 + 1
    expect(fit.unit).toBe(80);
    expect(fit.rows.map((r) => r.h)).toEqual([KF_GROUP_ROW_PX, 160, 80, 80, 80]);
    expect(fit.rows[2].y).toBe(KF_GROUP_ROW_PX + 160);
  });

  it('EXPAND shows one lane alone: a component keeps its parameter and label, the header stays out', () => {
    startSong();
    const g = groupLanes({ kind: 'vec2', label: 'P', trackIds: ['x', 'y'], labels: ['Across', 'Up'] })!;
    const one = kfRows(E.kfTracks, E.paramGroups, 'y');
    expect(one).toHaveLength(1);
    expect(one[0]).toMatchObject({ kind: 'track', track: { id: 'y' }, index: 1, group: { id: g.id }, component: { label: 'Up' }, componentIndex: 1 });
    const plain = kfRows(E.kfTracks, E.paramGroups, 'z');
    expect(plain).toEqual([{ kind: 'track', track: E.kfTracks[2], index: 2 }]);   // a lane no parameter owns carries no group
    patchGroup(g.id, { collapsed: true }, false);
    expect(kfRows(E.kfTracks, E.paramGroups, 'x')).toMatchObject([{ kind: 'track', track: { id: 'x' }, componentIndex: 0 }]);   // collapsed or not
    const laid = layoutKfRows(kfRows(E.kfTracks, E.paramGroups, 'x'), 300);
    expect(laid.rows.map((r) => [r.y, r.h])).toEqual([[0, 300]]);               // the one lane takes the whole panel
  });

  it('an EXPAND id that is not a lane (gone, or a parameter\'s own id) shows every row', () => {
    startSong();
    const g = groupLanes({ kind: 'vec2', label: 'P', trackIds: ['x', 'y'] })!;
    const all = kfRows(E.kfTracks, E.paramGroups, null);
    expect(all).toHaveLength(5);
    expect(kfRows(E.kfTracks, E.paramGroups, 'gone')).toEqual(all);
    expect(kfRows(E.kfTracks, E.paramGroups, g.id)).toEqual(all);
    expect(kfRows(E.kfTracks, E.paramGroups, '')).toEqual(all);
  });

  it('the rows read E.kfSolo by default, and switching songs brings every lane back', () => {
    startSong();
    E.kfSolo = 'z';
    expect(kfRows().map((r) => (r.kind === 'track' ? r.track.id : 'G'))).toEqual(['z']);
    startSong('song_b', [lane('p', 'P'), lane('q', 'Q')]);
    expect(E.kfSolo).toBeNull();
    expect(kfRows().map((r) => (r.kind === 'track' ? r.track.id : 'G'))).toEqual(['p', 'q']);
  });
});

describe('what a selection means', () => {
  it('a key plays with its own mode, else the lane\'s default', () => {
    expect(keyMode([0, 0, 'easein'], { smooth: false })).toBe('easein');
    expect(keyMode([0, 0], { smooth: true })).toBe('smooth');
    expect(keyMode([0, 0], { smooth: false })).toBe('linear');
  });

  it('groups the selected keys by lane, in beat order, leaving out keys no lane holds', () => {
    const a = lane('a', 'A', [[0, 0], [2, 1], [4, 0]]);
    const b = lane('b', 'B', [[1, 0.5]]);
    const stray: KfPoint = [3, 0.3];
    const got = keysByTrack([a, b], [a.keys[2], stray, a.keys[0]]);
    expect(got).toHaveLength(1);
    expect(got[0].tr).toBe(a);
    expect(got[0].keys[0]).toBe(a.keys[0]);
    expect(got[0].keys[1]).toBe(a.keys[2]);
    expect(keysByTrack([a, b], [])).toEqual([]);
  });

  it('finds the segment under a beat, and none before the first key, after the last, or with one key', () => {
    const keys: KfPoint[] = [[0, 0], [2, 1], [4, 0]];
    expect(hitSegment(keys, 0)).toBe(0);
    expect(hitSegment(keys, 1.9)).toBe(0);
    expect(hitSegment(keys, 2)).toBe(1);
    expect(hitSegment(keys, 4)).toBe(-1);
    expect(hitSegment(keys, -1)).toBe(-1);
    expect(hitSegment([[3, 0.5]], 3)).toBe(-1);
  });

  it('one key means the segment leaving it; the last key the segment arriving at it; a lone key none', () => {
    const tr = lane('a', 'A', [[0, 0], [2, 1], [4, 0], [6, 1]]);
    const [k0, k1, k2, k3] = tr.keys;
    expect(segmentStartsFor([tr], [k1])).toEqual([k1]);
    expect(segmentStartsFor([tr], [k1])[0]).toBe(k1);
    expect(segmentStartsFor([tr], [k0])[0]).toBe(k0);
    expect(segmentStartsFor([tr], [k3])[0]).toBe(k2);
    const lone = lane('b', 'B', [[3, 0.5]]);
    expect(segmentStartsFor([lone], lone.keys)).toEqual([]);
  });

  it('several keys on a lane mean the segments between them — each lane read on its own', () => {
    const a = lane('a', 'A', [[0, 0], [2, 1], [4, 0], [6, 1]]);
    const b = lane('b', 'B', [[0, 0], [8, 1]]);
    const got = segmentStartsFor([a, b], [a.keys[2], a.keys[0], a.keys[1], b.keys[1]]);
    expect(got).toHaveLength(3);
    expect(got[0]).toBe(a.keys[0]);
    expect(got[1]).toBe(a.keys[1]);
    expect(got[2]).toBe(b.keys[0]);                                             // b's one key is its last: the segment into it
  });
});

describe('interpolation of segments and lanes', () => {
  it('sets the mode of the segment each key starts, counting only the keys that changed', () => {
    const tr = lane('a', 'A', [[0, 0], [2, 1, 'stepped'], [4, 0]]);
    expect(setSegmentModes([tr.keys[0], tr.keys[1]], 'stepped')).toBe(1);
    expect(tr.keys.map((k) => k[2])).toEqual(['stepped', 'stepped', undefined]);
    expect(setSegmentModes([tr.keys[0], tr.keys[1]], 'stepped')).toBe(0);
  });

  it('a whole lane takes the mode, and its default follows smooth and linear but not the others', () => {
    const tr = lane('a', 'A', [[0, 0], [2, 1], [4, 0]], true);
    expect(setTrackModes(tr, 'linear')).toBe(4);                        // three keys and the lane's default (keys added later follow it)
    expect(tr.smooth).toBe(false);
    expect(tr.keys.every((k) => k[2] === 'linear')).toBe(true);
    setTrackModes(tr, 'smooth');
    expect(tr.smooth).toBe(true);
    setTrackModes(tr, 'stepped');
    expect(tr.smooth).toBe(true);                                               // stepped is no lane default
    expect(tr.keys.every((k) => k[2] === 'stepped')).toBe(true);
    setTrackModes(tr, 'linear');
    setTrackModes(tr, 'easeout');
    expect(tr.smooth).toBe(false);
  });

  it('played backwards, ease-in and ease-out trade places and the symmetric modes stay', () => {
    expect(mirrorMode('easein')).toBe('easeout');
    expect(mirrorMode('easeout')).toBe('easein');
    for (const m of ['linear', 'smooth', 'stepped', undefined]) expect(mirrorMode(m)).toBe(m);
  });
});

describe('values', () => {
  it('INVERT turns v into 1 − v on the thousandth grid', () => {
    const ks: KfPoint[] = [[0, 0.25], [1, 0.7], [2, 0], [3, 1]];
    expect(invertValues(ks)).toBe(4);
    expect(ks.map((k) => k[1])).toEqual([0.75, 0.3, 1, 0]);
  });

  it('TOP, BOTTOM and AVG put every key on the highest, the lowest or the average value', () => {
    const make = (): KfPoint[] => [[0, 0.2], [1, 0.5], [2, 0.9]];
    const top = make(); expect(alignValues(top, 'top')).toBe(2);          // the key already at the top did not change expect(top.map((k) => k[1])).toEqual([0.9, 0.9, 0.9]);
    const bottom = make(); alignValues(bottom, 'bottom'); expect(bottom.map((k) => k[1])).toEqual([0.2, 0.2, 0.2]);
    const avg = make(); alignValues(avg, 'average'); expect(avg.map((k) => k[1])).toEqual([0.533, 0.533, 0.533]);
    expect(alignValues([], 'top')).toBe(0);
  });

  it('0–1 stretches the set to the full range, and does nothing for one key or keys that are all equal', () => {
    const ks: KfPoint[] = [[0, 0.2], [1, 0.4], [2, 0.6], [3, 0.3]];
    expect(normalizeValues(ks)).toBe(4);
    expect(ks.map((k) => k[1])).toEqual([0, 0.5, 1, 0.25]);
    const flat: KfPoint[] = [[0, 0.4], [1, 0.4]];
    expect(normalizeValues(flat)).toBe(0);
    expect(flat.map((k) => k[1])).toEqual([0.4, 0.4]);
    const one: KfPoint[] = [[0, 0.4]];
    expect(normalizeValues(one)).toBe(0);
    expect(one[0][1]).toBe(0.4);
  });

  it('an offset is clamped to 0–1 and counts only the keys it changed', () => {
    const ks: KfPoint[] = [[0, 0.8], [1, 1], [2, 0.1]];
    expect(offsetValues(ks, 0.3)).toBe(2);                                      // the key already at 1 cannot go higher
    expect(ks.map((k) => k[1])).toEqual([1, 1, 0.4]);
    expect(offsetValues(ks, -0.5)).toBe(3);
    expect(ks.map((k) => k[1])).toEqual([0.5, 0.5, 0]);
  });

  it('a key\'s value and beat are set on the grid, in range, and the lane stays in beat order', () => {
    const tr = lane('a', 'A', [[0, 0], [2, 1], [4, 0]]);
    const k = tr.keys[0];
    setKeyValue(k, 1.4);
    expect(k[1]).toBe(1);
    setKeyValue(k, 0.12345);
    expect(k[1]).toBe(0.123);
    setKeyBeat(tr, k, 3.0004);
    expect(beatsOf(tr)).toEqual([2, 3, 4]);
    expect(tr.keys[1]).toBe(k);
    setKeyBeat(tr, k, 99, 10);
    expect(tr.keys[2]).toBe(k);
    expect(k[0]).toBe(10);
    setKeyBeat(tr, k, -5);
    expect(k[0]).toBe(0);
  });
});

describe('REVERSE', () => {
  // every mode, a stepped hold, a key-on-key cut, a flat stretch and keys outside the span on both sides
  const mixed = (): KfPoint[] => [
    [0, 0.3],
    [2, 0.1, 'linear'],        // ← the first selected key: from
    [4, 0.6],                  //   the lane's default
    [5, 0.9, 'easein'],
    [7, 0.2, 'easeout'],
    [8, 0.5, 'stepped'],       //   hold 0.5, jump to 0.8 at beat 9
    [9, 0.8, 'linear'],
    [10, 0.8, 'linear'],       //   a cut: 0.8 → 0.1 on one beat
    [10, 0.1, 'smooth'],
    [12, 0.7, 'easein'],
    [13, 0.4],                 // ← the last selected key: to
    [16, 0],
  ];

  for (const smooth of [true, false]) {
    it(`plays the span backwards exactly — at from + to − b the lane is what it was at b (lane default ${smooth ? 'smooth' : 'linear'})`, () => {
      const tr = lane('a', 'A', mixed(), smooth);
      const before = copyKeys(tr.keys);
      const refs = [...tr.keys];
      const n = reverseKeys([tr], [tr.keys[1], tr.keys[3], tr.keys[7], tr.keys[10]]);   // keys between them that are not selected are part of the span
      expect(n).toBe(11);                                                       // 10 keys + the one key of the stepped hold's cut
      expect(tr.keys).toHaveLength(13);
      expect(reversalMismatches(before, tr.keys, 2, 13, smooth)).toEqual([]);
      for (const k of refs) expect(tr.keys).toContain(k);                       // every key is still the same array
      expect(tr.keys[0]).toEqual([0, 0.3]);                                     // outside the span: untouched
      expect(tr.keys[12]).toEqual([16, 0]);
      for (let i = 1; i < tr.keys.length; i++) expect(tr.keys[i][0]).toBeGreaterThanOrEqual(tr.keys[i - 1][0]);
      expect(tr.keys.filter((k) => k[0] === 5).map((k) => k[1])).toEqual([0.1, 0.8]);   // the cut still cuts the same way: 0.1 first, then 0.8
    });
  }

  it('(the check itself) catches a reversal that leaves an ease-in as it was, or loses the hold of a step', () => {
    const before: KfPoint[] = [[0, 0, 'easein'], [4, 1]];
    expect(reversalMismatches(before, [[0, 1, 'easeout'], [4, 0]], 0, 4, true)).toEqual([]);
    expect(reversalMismatches(before, [[0, 1, 'easein'], [4, 0]], 0, 4, true).length).toBeGreaterThan(100);
    expect(reversalMismatches([[0, 0.2, 'stepped'], [4, 0.9]], [[0, 0.9, 'stepped'], [4, 0.2]], 0, 4, true).length).toBeGreaterThan(100);
  });

  it('an ease-in played backwards is an ease-out and the lane end keeps the segment after the span', () => {
    const tr = lane('a', 'A', [[0, 0, 'easein'], [4, 1, 'stepped'], [6, 0]], false);
    const [k0, k1] = tr.keys;
    reverseKeys([tr], [k0, k1]);
    expect(tr.keys).toEqual([[0, 1, 'easeout'], [4, 0, 'stepped'], [6, 0]]);
    expect(tr.keys[0]).toBe(k1);
    expect(tr.keys[1]).toBe(k0);
  });

  it('a stepped hold backwards is a cut at its new start, then the hold', () => {
    const tr = lane('a', 'A', [[0, 0.2, 'stepped'], [4, 0.9]]);
    const before = copyKeys(tr.keys);
    expect(reverseKeys([tr], tr.keys)).toBe(3);
    expect(tr.keys).toEqual([[0, 0.9, 'linear'], [0, 0.2, 'linear'], [4, 0.2]]);
    expect(reversalMismatches(before, tr.keys, 0, 4, true)).toEqual([]);
  });

  it('the whole lane (REVERSE on the lane menu) and two lanes at once each reverse inside their own span', () => {
    const a = lane('a', 'A', [[1, 0, 'easeout'], [3, 0.5], [3, 0.9, 'stepped'], [6, 0.2, 'easein'], [9, 1]]);
    const b = lane('b', 'B', [[0, 1], [2, 0.5, 'linear'], [8, 0.25]], false);
    const beforeA = copyKeys(a.keys);
    const beforeB = copyKeys(b.keys);
    reverseKeys([a, b], [...a.keys, b.keys[1], b.keys[2]]);
    expect(reversalMismatches(beforeA, a.keys, 1, 9, true)).toEqual([]);
    expect(reversalMismatches(beforeB, b.keys, 2, 8, false)).toEqual([]);
    expect(b.keys[0]).toEqual([0, 1]);
  });

  it('a lane with one selected key is left alone', () => {
    const tr = lane('a', 'A', [[0, 0], [4, 1]]);
    const before = copyKeys(tr.keys);
    expect(reverseKeys([tr], [tr.keys[1]])).toBe(0);
    expect(tr.keys).toEqual(before);
  });

  it('holds exactly on random lanes of every mode, with cuts and 0.001-beat steps', () => {
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const modes = [undefined, 'linear', 'smooth', 'stepped', 'easein', 'easeout'];
    for (let trial = 0; trial < 60; trial++) {
      const keys: KfPoint[] = [];
      let b = 0;
      const n = 3 + Math.floor(rnd() * 10);
      for (let i = 0; i < n; i++) {
        const r = rnd();
        b = r < 0.15 ? b : r < 0.25 ? Math.round((b + 0.001) * 1000) / 1000 : b + 0.25 * (1 + Math.floor(rnd() * 12));
        const m = modes[Math.floor(rnd() * modes.length)];
        const v = Math.round(rnd() * 1000) / 1000;
        keys.push(m ? [b, v, m] : [b, v]);
      }
      const smooth = rnd() < 0.5;
      const tr = lane('a', 'A', keys, smooth);
      const before = copyKeys(tr.keys);
      const refs = [...tr.keys];
      const i0 = Math.floor(rnd() * (n - 1));
      const i1 = i0 + 1 + Math.floor(rnd() * (n - 1 - i0));
      const from = tr.keys[i0][0];
      const to = tr.keys[i1][0];
      const stack = maxStack(tr.keys);
      reverseKeys([tr], [tr.keys[i0], tr.keys[i1]]);
      expectKeysKept(refs, tr, from, to, stack);
      if (to - from < 0.01) continue;                                           // a span of one cut has nothing to sample
      expect({ trial, bad: reversalMismatches(before, tr.keys, from, to, smooth) }).toEqual({ trial, bad: [] });
    }
  });
});

describe('SPREAD', () => {
  it('spaces each lane\'s selected keys evenly between its first and last, and leaves a lane with two alone', () => {
    const a = lane('a', 'A', [[0, 0], [1, 0.2], [3, 0.5], [5, 0.4], [6, 0.6]]);
    const b = lane('b', 'B', [[0, 0], [7, 1]]);
    const [k0, k1, , k3, k4] = a.keys;
    expect(distributeKeys([a, b], [k0, k1, k3, k4, ...b.keys]).moved).toBe(2);
    expect(a.keys.map((k) => k[0])).toEqual([0, 2, 3, 4, 6]);                    // the unselected key at 3 stays, the lane is sorted
    expect(a.keys[1]).toBe(k1);
    expect(b.keys).toEqual([[0, 0], [7, 1]]);
  });

  it('lands on the thousandth grid', () => {
    const a = lane('a', 'A', [[0, 0], [0.1, 0.2], [0.9, 0.5], [1, 0.4]]);
    distributeKeys([a], a.keys);
    expect(beatsOf(a)).toEqual([0, 0.333, 0.667, 1]);
  });

  it('a cut in the selection is spaced as one and stays a cut: a key-on-key jump, and a 0.001-beat step', () => {
    const a = lane('a', 'A', [[0, 0], [2, 0.1], [2, 0.9], [6, 1]]);
    distributeKeys([a], a.keys);
    expect(a.keys).toEqual([[0, 0], [3, 0.1], [3, 0.9], [6, 1]]);          // three units: the cut moves as one, to the middle
    const b = lane('b', 'B', [[0, 0], [1, 0.3], [3.999, 0.1, 'linear'], [4, 0.9], [9, 1]]);
    distributeKeys([b], b.keys);
    expect(b.keys).toEqual([[0, 0], [3, 0.3], [6, 0.1, 'linear'], [6.001, 0.9], [9, 1]]);    // the step moves by its first key and keeps its 0.001
  });
});

describe('QUANTIZE', () => {
  it('a key-on-key cut and a 0.001-beat step each move as one and stay a cut, in their order', () => {
    const tr = lane('a', 'A', [[0, 0], [3.2, 0.1], [3.2, 0.9], [5.9, 0.2, 'linear'], [5.901, 0.7], [8, 0.5]]);
    const refs = [...tr.keys];
    const got = quantizeKeys([tr], tr.keys, halfBeat);
    expect(got).toEqual({ moved: 4, merged: 0 });
    expect(tr.keys).toEqual([[0, 0], [3, 0.1], [3, 0.9], [6, 0.2, 'linear'], [6, 0.7], [8, 0.5]]);
    tr.keys.forEach((k, i) => expect(k).toBe(refs[i]));
  });

  it('a 200,000-key lane: its array refilled by a loop, never a spread of every key [0.64.0]', () => {
    const tr = lane('a', 'A', Array.from({ length: 200_000 }, (_, i) => [i + 0.1, (i % 10) / 10] as KfPoint));
    const { keys } = tr;
    expect(quantizeKeys([tr], [...tr.keys], halfBeat)).toEqual({ moved: 200_000, merged: 0 });
    expect(tr.keys).toBe(keys);
    expect(tr.keys).toHaveLength(200_000);
    expect(tr.keys[199_999][0]).toBe(199_999);
  });

  it('a cut moves whole when only one of its keys is selected', () => {
    const tr = lane('a', 'A', [[0, 0], [3.2, 0.1], [3.2 + CUT_UNIT_BEATS / 2, 0.9], [8, 0.5]]);
    quantizeKeys([tr], [tr.keys[2]], halfBeat);
    expect(tr.keys).toEqual([[0, 0], [3, 0.1], [3, 0.9], [8, 0.5]]);
  });

  it('two separate keys landing on one grid point make no cut: the one that was closer stays', () => {
    const early = lane('a', 'A', [[0, 0.5], [3.9, 0.1], [4.2, 0.9], [8, 0.5]]);
    const closer = early.keys[1];
    expect(quantizeKeys([early], [early.keys[1], early.keys[2]], halfBeat)).toEqual({ moved: 2, merged: 1 });
    expect(early.keys).toEqual([[0, 0.5], [4, 0.1], [8, 0.5]]);
    expect(early.keys[1]).toBe(closer);
    const late = lane('b', 'B', [[0, 0.5], [3.8, 0.1], [4.1, 0.9], [8, 0.5]]);  // here the later key is the closer one
    quantizeKeys([late], [late.keys[1], late.keys[2]], halfBeat);
    expect(late.keys).toEqual([[0, 0.5], [4, 0.9], [8, 0.5]]);
  });

  it('a key that was not selected always stays, whichever side the selected one comes from', () => {
    const after = lane('a', 'A', [[0, 0.5], [4, 0.3], [4.2, 0.9], [8, 0.5]]);
    const still = after.keys[1];
    expect(quantizeKeys([after], [after.keys[2]], halfBeat)).toEqual({ moved: 1, merged: 1 });
    expect(after.keys).toEqual([[0, 0.5], [4, 0.3], [8, 0.5]]);
    expect(after.keys[1]).toBe(still);
    const before = lane('b', 'B', [[0, 0.5], [3.8, 0.9], [4, 0.3], [8, 0.5]]);
    quantizeKeys([before], [before.keys[1]], halfBeat);
    expect(before.keys).toEqual([[0, 0.5], [4, 0.3], [8, 0.5]]);                  // 3.8 is nearer 4 than anything, yet the unselected key wins
  });

  it('keys already on the grid do not move, and keys that were not selected are never touched', () => {
    const tr = lane('a', 'A', [[0, 0], [1.3, 0.4], [2.5, 0.6], [3.7, 0.2]]);
    expect(quantizeKeys([tr], [tr.keys[0], tr.keys[2]], halfBeat)).toEqual({ moved: 0, merged: 0 });
    expect(beatsOf(tr)).toEqual([0, 1.3, 2.5, 3.7]);
  });
});

describe('THIN', () => {
  it('drops the keys a straight line does not need and keeps the first and last', () => {
    const tr = lane('a', 'A', [[0, 0], [2, 0.25], [4, 0.5], [6, 0.75], [8, 1]], false);
    const [first, , , , last] = tr.keys;
    expect(thinKeys(tr)).toBe(3);
    expect(tr.keys).toEqual([[0, 0], [8, 1]]);
    expect(tr.keys[0]).toBe(first);
    expect(tr.keys[1]).toBe(last);
    const flat = lane('b', 'B', [[0, 0.5], [4, 0.5], [8, 0.5]]);
    expect(thinKeys(flat)).toBe(1);
    expect(flat.keys).toEqual([[0, 0.5], [8, 0.5]]);
  });

  it('never drops a stepped start or the key its jump lands on', () => {
    const tr = lane('a', 'A', [[0, 0], [2, 0.2], [4, 0.4, 'stepped'], [6, 0.8], [8, 0.8], [10, 0.8]], false);
    expect(thinKeys(tr)).toBe(2);
    expect(tr.keys).toEqual([[0, 0], [4, 0.4, 'stepped'], [6, 0.8], [10, 0.8]]);
  });

  it('never drops either half of a key-on-key cut', () => {
    const tr = lane('a', 'A', [[0, 0], [2, 0], [4, 0], [4, 1], [6, 1], [8, 1]], false);
    expect(thinKeys(tr)).toBe(2);
    expect(tr.keys).toEqual([[0, 0], [4, 0], [4, 1], [8, 1]]);
  });

  it('keeps a cut drawn as two keys a thousandth of a beat apart', () => {
    const tr = lane('a', 'A', [[0, 0], [4, 0], [4.001, 1], [8, 1]], false);
    expect(thinKeys(tr)).toBe(0);
    expect(tr.keys).toHaveLength(4);
  });

  it('measures on the lane\'s real modes: keys in a line on a smooth lane are not in a line', () => {
    const keys = (): KfPoint[] => [[0, 0], [4, 0.5], [8, 1]];
    const linear = lane('a', 'A', keys(), false);
    expect(thinKeys(linear, 0.004)).toBe(1);
    const smooth = lane('b', 'B', keys(), true);                                // smoothstep twice ≠ one smoothstep: off by 1/9 at beat 8/3
    expect(thinKeys(smooth, 0.004)).toBe(0);
    expect(thinKeys(smooth, 0.1)).toBe(0);
    expect(thinKeys(smooth, 0.12)).toBe(1);
    const eased = lane('c', 'C', [[0, 0, 'linear'], [4, 0.5, 'easein'], [8, 1]], false);   // a key's own mode counts too
    expect(thinKeys(eased, 0.004)).toBe(0);
  });

  it('with a selection, only the selected keys can go', () => {
    const tr = lane('a', 'A', [[0, 0], [2, 0.25], [4, 0.5], [6, 0.75], [8, 1]], false);
    expect(thinKeys(tr, 0.004, [tr.keys[1], tr.keys[3]])).toBe(2);
    expect(tr.keys).toEqual([[0, 0], [4, 0.5], [8, 1]]);
  });

  it('[0.26.0] keeps the short ease-in key the chip used to drop — the KEY dialog THIN reads what FILTER › THIN reads (each original segment inside)', () => {
    // the chip read the original keys and 63 beats at s/64 of the stretch 0 → 4.55: s = 63 fell at 4.479, before the
    // ease, and the ease-in's two keys sit on the chord — so it kept 3 keys with a 1.924e-3 miss at 0.001. thinWalk
    // reads 0.21 / 0.5 / 0.79 of each original segment inside too: it sees the ease-in bow and keeps all 4, at 0
    const tr = lane('a', 'A', [[0, 0, 'linear'], [4.5, 0.45, 'easein'], [4.55, 0.455, 'linear'], [10, 1]], false);
    const keys = tr.keys, refs = keys.slice();
    expect(thinKeys(tr, 0.001)).toBe(0);
    expect(tr.keys).toHaveLength(4);
    expect(tr.keys).toBe(keys);                                                  // the same array (writeLanes compares lanes by identity)
    tr.keys.forEach((k, i) => expect(k).toBe(refs[i]));
  });

  it('[0.26.0] the lane keeps its array: emptied and refilled by a loop, the first and last key by reference — a 200,000-key straight run thins without a spread', () => {
    const n = 200000;
    const keys: KfPoint[] = Array.from({ length: n }, (_, i): KfPoint => [i / 32, i / (n - 1), 'linear']);
    const tr = lane('a', 'A', keys, false);
    const first = keys[0], last = keys[n - 1];
    const removed = thinKeys(tr, 0.004);
    expect(tr.keys).toBe(keys);
    expect(tr.keys[0]).toBe(first);
    expect(tr.keys[tr.keys.length - 1]).toBe(last);
    expect(removed).toBe(n - tr.keys.length);
    expect(removed).toBeGreaterThanOrEqual(n - Math.ceil(n / 256) - 2);        // a key every THIN_SPAN on a straight run
    for (let i = 1; i < tr.keys.length; i++) expect(tr.keys[i][0]).toBeGreaterThan(tr.keys[i - 1][0]);
  });

  it('[0.26.0] with a selection, an unselected key is a survivor the walk moves onto — not a jump that keeps its neighbours', () => {
    const tr = lane('a', 'A', [[0, 0], [1, 0.1], [2, 0.2], [3, 0.3], [4, 0.4], [5, 0.5]], false);
    const [k0, k1, k2, k3, k4, k5] = tr.keys;
    expect(thinKeys(tr, 0.004, [k1, k3, k4])).toBe(3);
    expect(tr.keys).toEqual([[0, 0], [2, 0.2], [5, 0.5]]);
    expect(tr.keys[0]).toBe(k0); expect(tr.keys[1]).toBe(k2); expect(tr.keys[2]).toBe(k5);
  });
});

describe('copies', () => {
  it('a duplicated lane has a new id, the name + " copy", no OSC address, and its own copy of every key', () => {
    const tr: KfTrack = { ...lane('a', ' Beam ', [[0, 0.2, 'stepped'], [4, 1]], false), addr: '/beam', color: '#f0a', moodKey: 'name:beam', h: 2.5 };
    const copy = duplicateTrack(tr, 'kt_new');
    expect(copy).toEqual({ id: 'kt_new', name: 'Beam copy', addr: '', color: '#f0a', smooth: false, keys: [[0, 0.2, 'stepped'], [4, 1]], h: 2.5 });
    expect(copy).not.toHaveProperty('moodKey');                                 // a copy never takes the original's mood shaping by key
    expect(copy.keys).not.toBe(tr.keys);
    copy.keys.forEach((k, i) => expect(k).not.toBe(tr.keys[i]));
    copy.keys[0][1] = 0.9;
    expect(tr.keys[0][1]).toBe(0.2);
    const plain = duplicateTrack(lane('b', '  '), 'kt_2');
    expect(plain.name).toBe('');
    expect(plain).not.toHaveProperty('h');
  });
});

describe('moving lanes', () => {
  it('a vector parameter\'s lanes are one block, in the parameter\'s order; a lane on its own or a one-lane float is a block of one', () => {
    startSong();
    groupLanes({ kind: 'vec2', label: 'P', trackIds: ['y', 'x'] });
    groupLanes({ kind: 'float', label: 'Beam', trackIds: ['solo'] });
    expect(laneBlocks(E.kfTracks, E.paramGroups)).toEqual([['y', 'x'], ['z'], ['solo']]);
  });

  it('a collapsed parameter and an EXPANDed lane do not change the blocks', () => {
    startSong();
    const g = groupLanes({ kind: 'vec2', label: 'P', trackIds: ['x', 'y'] })!;
    patchGroup(g.id, { collapsed: true }, false);
    E.kfSolo = 'z';
    expect(laneBlocks(E.kfTracks, E.paramGroups)).toEqual([['x', 'y'], ['z'], ['solo']]);
  });

  it('moves a lane past a whole parameter and a parameter past a lane, in place, as one block', () => {
    startSong();
    groupLanes({ kind: 'vec2', label: 'P', trackIds: ['x', 'y'] });
    const list = E.kfTracks;
    expect(moveLane(E.kfTracks, E.paramGroups, 'z', -1)).toBe(true);
    expect(E.kfTracks).toBe(list);
    expect(E.kfTracks.map((t) => t.id)).toEqual(['z', 'x', 'y', 'solo']);
    expect(moveLane(E.kfTracks, E.paramGroups, 'y', 1)).toBe(true);             // either component moves the parameter
    expect(E.kfTracks.map((t) => t.id)).toEqual(['z', 'solo', 'x', 'y']);
    expect(kfRows().map((r) => (r.kind === 'group' ? `G:${r.group.label}` : r.kind === 'track' ? r.track.id : r.folder.id))).toEqual(['z', 'solo', 'G:P', 'x', 'y']);
  });

  it('refuses at either end and for a lane that is not there', () => {
    startSong();
    groupLanes({ kind: 'vec2', label: 'P', trackIds: ['x', 'y'] });
    expect(moveLane(E.kfTracks, E.paramGroups, 'x', -1)).toBe(false);
    expect(moveLane(E.kfTracks, E.paramGroups, 'solo', 1)).toBe(false);
    expect(moveLane(E.kfTracks, E.paramGroups, 'gone', 1)).toBe(false);
    expect(E.kfTracks.map((t) => t.id)).toEqual(['x', 'y', 'z', 'solo']);
  });

  it('a parameter whose lanes were apart in the list comes back together in its own order when anything moves', () => {
    startSong('song_a', [lane('x', 'pos x'), lane('a', 'A'), lane('y', 'pos y'), lane('b', 'B')]);
    groupLanes({ kind: 'vec2', label: 'P', trackIds: ['y', 'x'] });
    expect(laneBlocks(E.kfTracks, E.paramGroups)).toEqual([['y', 'x'], ['a'], ['b']]);
    expect(moveLane(E.kfTracks, E.paramGroups, 'b', -1)).toBe(true);
    expect(E.kfTracks.map((t) => t.id)).toEqual(['y', 'x', 'b', 'a']);
  });
});

describe('BEND in the editor — mirrored, dragged and reversed exactly', () => {
  /** Every canonical curvature: −1…1 in thousandths. */
  const TAUS = Array.from({ length: 2001 }, (_, i) => (i - 1000) / 1000);

  it('mirrorMode bends the other way, and leaves what is not a bend as it was', () => {
    expect(mirrorMode('bend:0.350')).toBe('bend:-0.350');
    expect(mirrorMode('bend:-0.350')).toBe('bend:0.350');
    expect(mirrorMode('bend:-0.8')).toBe('bend:0.800');
    expect(mirrorMode('bend:0.35')).toBe('bend:-0.350');                     // written canonically on the way
    expect(mirrorMode('bend:0.001')).toBe('bend:-0.001');
    expect(mirrorMode('bend:0.999')).toBe('bend:-0.999');
    expect(mirrorMode('bend:1.5')).toBe('easein');                            // clamped to +1 = ease-out, whose mirror is ease-in
    expect(mirrorMode('bend:-7')).toBe('easeout');
    expect(mirrorMode('bend:1')).toBe('easein');
    // not bends: they play as a straight line (or as themselves) and are left alone
    for (const m of ['bend:0.0003', 'bend:-0', 'bend:', 'bend:abc', 'bend:NaN', 'BEND:0.5', 'nonsense']) expect(mirrorMode(m)).toBe(m);
  });

  it('every canonical bend mirrors to its opposite, twice is itself, and the mirrored segment is the segment played backwards', () => {
    for (const t of TAUS) {
      const m = bendMode(t);
      expect(mirrorMode(m)).toBe(bendMode(-t));
      expect(mirrorMode(mirrorMode(m))).toBe(m);
      const fwd: KfPoint[] = [[0, 0.2, m], [4, 0.9]];
      const back: KfPoint[] = [[0, 0.9, mirrorMode(m)], [4, 0.2]];
      let worst = 0;
      for (let i = 0; i <= 64; i++) {
        const b = (4 * i) / 64;
        const d = Math.abs(sampleKeys(fwd, b) - sampleKeys(back, 4 - b));
        if (d > worst) worst = d;
      }
      if (!(worst <= 1e-15)) expect({ m, worst }).toEqual({ m, worst: '1e-15 at most' });
    }
  });

  it('bendThrough finds the bend a curve passes through (1e-9), for every curvature and every u in 0.05…0.95', () => {
    let worst = 0;
    const taus = [...TAUS.filter((_, i) => i % 5 === 0), 0.001, -0.001, 0.0005, -0.0005, 0.999, -0.999, 1e-7, -1e-7];
    for (const tau of taus) {
      for (let j = 0; j <= 90; j++) {
        const u = 0.05 + j / 100;
        const got = bendThrough(u, easeUnit('bend', tau, u));
        const d = Math.abs(got - tau);
        if (d > worst) worst = d;
        if (!(d <= 1e-9)) expect({ tau, u, got }).toEqual({ tau, u, got: tau });
      }
    }
    expect(worst).toBeLessThanOrEqual(1e-9);
    // the ends of the family, and past them
    expect(bendThrough(0.5, 0.5)).toBe(0);
    expect(bendThrough(0.3, easeUnit('easeout', 0, 0.3))).toBeCloseTo(1, 12);
    expect(bendThrough(0.3, easeUnit('easein', 0, 0.3))).toBeCloseTo(-1, 12);
    expect(bendThrough(0.5, 1)).toBe(1);                                       // no bend reaches the top by half way: clamped
    expect(bendThrough(0.5, 0)).toBe(-1);
    expect(bendThrough(0, 0.7)).toBe(1);                                       // the ends are held a hair inside
    expect(bendThrough(1, 0.2)).toBe(-1);
  });

  it('a bend handle put back where the curve already is writes the very same mode string (nothing to undo)', () => {
    // Keyframes.tsx: tau = bendThrough(0.5, p), mode = bendMode(tau), and an unchanged string pushes no undo
    for (const t of TAUS) {
      const m = bendMode(t);
      const tau = m === 'linear' ? 0 : m === 'easeout' ? 1 : m === 'easein' ? -1 : bendTau(m);
      expect(bendMode(bendThrough(0.5, easeUnit('bend', tau, 0.5)))).toBe(m);
    }
  });

  it('REVERSE stays exact on a lane with bends of both signs', () => {
    for (const smooth of [true, false]) {
      const keys: KfPoint[] = [
        [0, 0.3],
        [2, 0.1, 'bend:0.350'],    // ← from
        [4, 0.6, 'bend:-0.800'],
        [5, 0.9, 'bend:0.001'],
        [7, 0.2, 'bend:-0.999'],
        [8, 0.5, 'stepped'],
        [9, 0.8, 'bend:1.5'],      //   clamped: plays as ease-out
        [10, 0.8, 'linear'],       //   a cut
        [10, 0.1, 'bend:-7'],      //   clamped: plays as ease-in
        [12, 0.7, 'bend:0.0003'],  //   under BEND_MIN: a straight line
        [13, 0.4, 'bend:0.5'],     // ← to
        [16, 0],
      ];
      const tr = lane('a', 'A', keys, smooth);
      const before = copyKeys(tr.keys);
      const refs = [...tr.keys];
      reverseKeys([tr], [tr.keys[1], tr.keys[10]]);
      expect(reversalMismatches(before, tr.keys, 2, 13, smooth)).toEqual([]);
      for (const k of refs) expect(tr.keys).toContain(k);
      // each bend now leaves the key it used to arrive at, bent the other way (beat b → 15 − b)
      const modeAt = (b: number) => tr.keys.filter((k) => k[0] === b).map((k) => k[2]);
      expect(modeAt(2)).toEqual(['bend:0.0003']);                               // 12→13, a straight line, stays one
      expect(modeAt(3)).toEqual(['easeout']);                                   // 10→12 'bend:-7' (= ease-in) backwards
      expect(modeAt(5)).toEqual(['linear', 'easein']);                          // the cut, then 9→10 'bend:1.5' (= ease-out) backwards
      expect(modeAt(6)).toEqual(['linear', 'linear']);                          // the stepped hold 8→9: a cut, then the hold
      expect(modeAt(7)).toEqual(['bend:0.999']);
      expect(modeAt(8)).toEqual(['bend:-0.001']);
      expect(modeAt(10)).toEqual(['bend:0.800']);
      expect(modeAt(11)).toEqual(['bend:-0.350']);
      expect(modeAt(13)).toEqual(['bend:0.5']);                                 // the segment after the span is still the one after it, string untouched
      expect(tr.keys).toHaveLength(13);
    }
  });

  it('REVERSE holds exactly on random lanes with bends of every curvature, cuts and 0.001-beat steps', () => {
    let seed = 99;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const modes = () => {
      const r = rnd();
      if (r < 0.5) return bendMode(Math.round((rnd() * 2 - 1) * 1000) / 1000);   // canonical bends, and the linear / easein / easeout they collapse to
      return [undefined, 'linear', 'smooth', 'stepped', 'easein', 'easeout', 'bend:1.5', 'bend:-7', 'bend:0.0003'][Math.floor(rnd() * 9)];
    };
    let bends = 0;
    for (let trial = 0; trial < 120; trial++) {
      const keys: KfPoint[] = [];
      let b = 0;
      const n = 3 + Math.floor(rnd() * 10);
      for (let i = 0; i < n; i++) {
        const r = rnd();
        b = r < 0.15 ? b : r < 0.25 ? Math.round((b + 0.001) * 1000) / 1000 : b + 0.25 * (1 + Math.floor(rnd() * 12));
        const m = modes();
        if (m?.startsWith('bend:')) bends++;
        const v = Math.round(rnd() * 1000) / 1000;
        keys.push(m ? [b, v, m] : [b, v]);
      }
      const smooth = rnd() < 0.5;
      const tr = lane('a', 'A', keys, smooth);
      const before = copyKeys(tr.keys);
      const refs = [...tr.keys];
      const i0 = Math.floor(rnd() * (n - 1));
      const i1 = i0 + 1 + Math.floor(rnd() * (n - 1 - i0));
      const from = tr.keys[i0][0];
      const to = tr.keys[i1][0];
      const stack = maxStack(tr.keys);
      reverseKeys([tr], [tr.keys[i0], tr.keys[i1]]);
      expectKeysKept(refs, tr, from, to, stack);
      if (to - from < 0.01) continue;
      expect({ trial, bad: reversalMismatches(before, tr.keys, from, to, smooth) }).toEqual({ trial, bad: [] });
      // and reversing it again gives the lane back, bends and all
      const again = copyKeys(tr.keys);
      const span = tr.keys.filter((k) => k[0] >= from - 1e-9 && k[0] <= to + 1e-9);
      reverseKeys([tr], [span[0], span[span.length - 1]]);
      expect({ trial, bad: reversalMismatches(again, tr.keys, from, to, smooth) }).toEqual({ trial, bad: [] });
    }
    expect(bends).toBeGreaterThan(200);
  });
});

describe('REVERSE of a bend the app did not write', () => {
  it('a bend with more digits than the app writes, or just short of an ease, still plays exactly backwards', () => {
    for (const mode of ['bend:0.12345', 'bend:0.9996', 'bend:-0.99971', 'bend:0.00051']) {
      const tr: KfTrack = { id: 'r', name: 'R', addr: '', color: '#fff', smooth: true, keys: [[0, 0, mode], [4, 1]] };
      const before = tr.keys.map((k) => [...k] as KfPoint);
      reverseKeys([tr], tr.keys);
      let worst = 0;
      for (let i = 1; i < 400; i++) { const b = (4 * i) / 400; worst = Math.max(worst, Math.abs(sampleKeys(before, b, true) - sampleKeys(tr.keys, 4 - b, true))); }
      expect(worst).toBeLessThan(1e-12);
    }
  });
});
