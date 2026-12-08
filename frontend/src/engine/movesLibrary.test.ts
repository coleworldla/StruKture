import { describe, expect, it } from 'vitest';
import { captureMove, matchMoveLanes, prepareMove, type MovePlacement, type ReuseSongContext } from './movesLibrary';
import type { KfPoint, KfTrack, ParameterGroup } from './state';
import type { Analysis } from './analysis';
import type { MoveClip, SavedMove } from './reuseTypes';
import { sampleKeys } from './parameterEvaluation';

const lane = (id: string, keys: KfPoint[], name = id): KfTrack => ({ id, name, keys, smooth: false, addr: '', color: '#fff' });
const group = (x = 'x', y = 'y'): ParameterGroup => ({ id: 'pos', label: 'POSITION', kind: 'vec2', linkKeyEdits: true, components: [x, y].map((id, i) => ({ id: `c${i}`, label: i ? 'Y' : 'X', scalarTrackId: id, units: '', authoredRange: [0, 1], constantValue: i ? 0.7 : 0.2 })) });
const ctx = (tracks: KfTrack[], groups: ParameterGroup[] = []): ReuseSongContext => ({ songId: 'song', tracks, groups, songEnd: 80, snap: false });
const good = <T extends object>(x: T | { refused: string }): T => { if ('refused' in x) throw new Error(x.refused); return x; };
const saved = (clip: MoveClip): SavedMove => ({ id: 'move', version: 1, name: 'Chorus hit', createdAt: 1, updatedAt: 1, clip });
const take = (c: ReuseSongContext, from: number, to: number) => good(captureMove(c, { kind: 'range', from, to, trackIds: c.tracks.map((t) => t.id) }));
const fixture = (): Analysis => ({ dur: 40, beatDur: 0.5, bpm: 120, totalBeats: 80, beats: [], downbeats: [], sections: [
  { name: 'INTRO', start: 0, end: 8 }, { name: 'CHORUS', start: 8, end: 16 }, { name: 'VERSE', start: 16, end: 24 }, { name: 'CHORUS 2', start: 24, end: 40 },
] } as unknown as Analysis);

describe('saved move capture', () => {
  it('detaches a range and keeps full-digit ease and source defaults', () => {
    const c = ctx([lane('dim', [[8, 0, 'ease:1.23456789,0.78912345'], [12, 1]])]);
    const clip = take(c, 8, 12);
    expect(clip.frame).toEqual({ from: 0, to: 4, sectionOffset: 0 });
    expect(clip.lanes[0].clip!.keys).toEqual([[0, 0, 'ease:1.23456789,0.78912345'], [4, 1]]);
    c.tracks[0].keys[0][1] = 0.5;
    expect(clip.lanes[0].clip!.keys[0][1]).toBe(0);
  });
  it('captures selected keys only and keeps separate extents', () => {
    const c = ctx([lane('a', [[8, 0], [10, 0.9], [16, 1]]), lane('b', [[10, 0.2], [12, 0.3]])]);
    const clip = good(captureMove(c, { kind: 'selection', keys: [{ trackId: 'a', index: 0 }, { trackId: 'a', index: 2 }, { trackId: 'b', index: 0 }, { trackId: 'b', index: 1 }] }));
    expect(clip.frame.to).toBe(8);
    expect(clip.lanes.map((l) => l.extent)).toEqual([{ from: 0, to: 8 }, { from: 2, to: 4 }]);
    expect(clip.lanes[0].clip!.keys.some((k) => k[1] === 0.9)).toBe(false);
  });
  it('captures the negative arriving cut key before its musical frame', () => {
    const c = ctx([lane('a', [[7.999, 0.2], [8, 0.8], [12, 0.4]])]);
    c.snap = true; c.grid = 1;
    const clip = good(captureMove(c, { kind: 'selection', keys: [{ trackId: 'a', index: 0 }, { trackId: 'a', index: 2 }] }));
    expect(clip.frame.to).toBe(4);
    expect(clip.lanes[0].extent.from).toBe(-0.001);
    expect(clip.lanes[0].clip!.keys[0]).toEqual([-0.001, 0.2, 'linear']);
  });
  it('whole parameter retains an empty LINK component and refuses an entirely empty source', () => {
    const c = ctx([lane('x', [[8, 0], [12, 1]]), lane('y', [])], [group()]);
    const clip = good(captureMove(c, { kind: 'parameter', groupId: 'pos' }));
    expect(clip.lanes).toHaveLength(2);
    expect(clip.groups[0].components.map((c) => c.laneId)).toEqual(['x', 'y']);
    expect(clip.lanes[1].clip).toBeNull();
    expect(captureMove(ctx([lane('x', []), lane('y', [])], [group()]), { kind: 'parameter', groupId: 'pos' })).toHaveProperty('refused');
  });
});

describe('saved move matching and placement', () => {
  it.each(['playhead', 'section', 'family'] as const)('maps source roles to chosen lanes for %s placement', kind => {
    const src = ctx([lane('pan', [[0, .2], [4, .8]], 'Pan'), lane('tilt', [[0, .7], [4, .3]], 'Tilt')]);
    const dst = ctx([lane('horizontal', [], 'Horizontal'), lane('vertical', [], 'Vertical')]); dst.analysis = fixture();
    const trackMap = { pan: 'horizontal', tilt: 'vertical' };
    const request: MovePlacement = kind === 'playhead' ? { kind, beat: 8, trackMap }
      : kind === 'section' ? { kind, sectionIndex: 1, fit: 'once', trackMap }
        : { kind, family: 'CHORUS', fit: 'once', trackMap };
    const plan = good(prepareMove(dst, saved(take(src, 0, 4)), request));
    expect(plan.trackMap).toEqual(trackMap); expect(plan.unplaced).toEqual([]);
    expect(plan.writes).toHaveLength(2);
    expect(plan.placements).toHaveLength(kind === 'family' ? 2 : 1);
    for (const at of plan.placements.map(p => p.from)) {
      expect(sampleKeys(plan.tracks[0].keys, at + 2, false)).toBeCloseTo(.5);
      expect(sampleKeys(plan.tracks[1].keys, at + 2, false)).toBeCloseTo(.5);
    }
    trackMap.pan = 'vertical';
    expect(plan.placement.trackMap).toEqual({ pan: 'horizontal', tilt: 'vertical' });
    expect(dst.tracks.every(t => t.keys.length === 0)).toBe(true);
  });
  it('reserves explicit destinations before name/group matching and still auto-matches other lanes', () => {
    const src = ctx([lane('a', [[0, 0], [4, 1]], 'A'), lane('b', [[0, 1], [4, 0]], 'B'), lane('c', [[0, .2], [4, .8]], 'C')]);
    const dst = ctx([lane('chosen', [], 'B'), lane('automatic', [], 'C')]);
    const plan = good(prepareMove(dst, saved(take(src, 0, 4)), { kind: 'playhead', beat: 8, trackMap: { a: 'chosen' } }));
    expect(plan.trackMap).toEqual({ a: 'chosen', c: 'automatic' });
    expect(plan.unplaced.map(l => l.id)).toEqual(['b']);
    expect(plan.writes).toHaveLength(2);
    expect(sampleKeys(plan.tracks[0].keys, 9, false)).toBeCloseTo(.25);
    const grouped = ctx([lane('x', [[0, 0], [4, 1]]), lane('y', [[0, 1], [4, 0]])], [group()]);
    const groupDest = ctx([lane('dx', []), lane('dy', [])], [group('dx', 'dy')]);
    const collision = good(prepareMove(groupDest, saved(take(grouped, 0, 4)), { kind: 'playhead', beat: 8, trackMap: { y: 'dx' } }));
    expect(collision.trackMap).toEqual({ y: 'dx' }); expect(collision.unplaced.map(l => l.id)).toEqual(['x']);
  });
  it('refuses invalid explicit maps before reading destination keys and keeps scalar targeting compatible', () => {
    const move = saved(take(ctx([lane('a', [[0, 0], [4, 1]]), lane('b', [[0, 1], [4, 0]])]), 0, 4));
    const destination = lane('dest', []);
    Object.defineProperty(destination, 'keys', { get: () => { throw new Error('must validate mapping before planning keys'); } });
    for (const trackMap of [{ unknown: 'dest' }, { a: 'missing' }, { a: 'dest', b: 'dest' }, { a: '' }, null, []]) {
      expect(prepareMove(ctx([destination]), move, { kind: 'playhead', beat: 8, trackMap } as unknown as MovePlacement)).toHaveProperty('refused');
    }
    const single = saved(take(ctx([lane('a', [[0, 0], [4, 1]])]), 0, 4));
    const dest = ctx([lane('one', []), lane('two', [])]);
    expect(prepareMove(dest, single, { kind: 'playhead', beat: 8, targetTrackId: 'one', trackMap: { a: 'two' } })).toHaveProperty('refused');
    expect(good(prepareMove(dest, single, { kind: 'playhead', beat: 8, targetTrackId: 'one', trackMap: { a: 'one' } })).trackMap).toEqual({ a: 'one' });
  });
  it('matches names before group components, and reports ambiguity instead of guessing', () => {
    const clip = take(ctx([lane('x', [[0, 0], [4, 1]], 'DIM')]), 0, 4);
    expect(matchMoveLanes(clip, ctx([lane('different-id', [], 'DIM')])).trackMap).toEqual({ x: 'different-id' });
    const ambiguous = matchMoveLanes(clip, ctx([lane('d1', [], 'DIM'), lane('d2', [], 'DIM')]));
    expect(ambiguous.trackMap).toEqual({});
    expect(ambiguous.unplaced[0].reason).toMatch(/ambiguous/i);
  });
  it('matches renamed group lanes by unique group and component identity', () => {
    const src = ctx([lane('x', [[0, 0], [4, 1]]), lane('y', [[0, 0.2], [4, 0.4]])], [group()]);
    const dst = ctx([lane('dx', [], 'Pan'), lane('dy', [], 'Tilt')], [group('dx', 'dy')]);
    expect(matchMoveLanes(take(src, 0, 4), dst).trackMap).toEqual({ x: 'dx', y: 'dy' });
  });
  it('allows an explicit single-lane drop while keeping destination values outside', () => {
    const clip = take(ctx([lane('src', [[0, 0.1], [4, 0.9]])]), 0, 4);
    const tr = lane('target', [[0, 0.4], [80, 0.4]]);
    const plan = good(prepareMove(ctx([tr]), saved(clip), { kind: 'playhead', beat: 20, targetTrackId: tr.id }));
    const keys = plan.writes[0].keys;
    expect(sampleKeys(keys, 19, false)).toBe(0.4);
    expect(sampleKeys(keys, 22, false)).toBeCloseTo(0.5);
    expect(sampleKeys(keys, 25, false)).toBe(0.4);
    expect(tr.keys).toEqual([[0, 0.4], [80, 0.4]]);
  });
  it('uses section offset and places every family member in one plan', () => {
    const source = ctx([lane('a', [[18, 0], [22, 1]])]); source.analysis = fixture();
    const clip = take(source, 18, 22);
    expect(clip.frame.sectionOffset).toBe(2);
    const dest = ctx([lane('a', [[0, 0.5], [80, 0.5]])]); dest.analysis = fixture();
    const plan = good(prepareMove(dest, saved(clip), { kind: 'family', family: 'CHORUS', fit: 'once' }));
    expect(plan.placements.map((p) => p.from)).toEqual([18, 50]);
    expect(plan.writes).toHaveLength(1);
    expect(sampleKeys(plan.writes[0].keys, 20, false)).toBeCloseTo(0.5);
  });
  it('ragged repeats leave shorter-lane gaps untouched', () => {
    const src = ctx([lane('a', [[0, 0], [4, 1]]), lane('b', [[1, 0.1], [2, 0.9]])]);
    const clip = good(captureMove(src, { kind: 'selection', keys: [{ trackId: 'a', index: 0 }, { trackId: 'a', index: 1 }, { trackId: 'b', index: 0 }, { trackId: 'b', index: 1 }] }));
    const dst = ctx([lane('a', [[0, 0.5], [80, 0.5]]), lane('b', [[0, 0.4], [80, 0.4]])]); dst.analysis = fixture();
    const plan = good(prepareMove(dst, saved(clip), { kind: 'section', sectionIndex: 1, fit: 'repeat' }));
    const keys = plan.writes.find((w) => w.id === 'b')!.keys;
    expect(sampleKeys(keys, 19, false)).toBe(0.4);
    expect(sampleKeys(keys, 21.5, false)).toBeCloseTo(0.5);
    expect(sampleKeys(keys, 23, false)).toBe(0.4);
  });
  it('rejects invalid placement and output key explosions before writing', () => {
    const clip = take(ctx([lane('a', [[0, 0], [0.02, 1]])]), 0, 0.02);
    expect(prepareMove(ctx([lane('a', [])]), saved(clip), { kind: 'playhead', beat: NaN })).toHaveProperty('refused');
    const dst = ctx([lane('a', [])]); dst.songEnd = 200000; dst.analysis = { ...fixture(), totalBeats: 200000, sections: [{ name: 'LONG', start: 0, end: 100000 }] } as Analysis;
    expect(prepareMove(dst, saved(clip), { kind: 'section', sectionIndex: 0, fit: 'repeat' })).toHaveProperty('refused');
  });
  it('holds only frame-ending lanes across a long bar while shorter extents keep destination curves', () => {
    const src = ctx([lane('a', [[0, 0.2, 'linear'], [1, 0.9, 'linear'], [4, 0.1]]), lane('b', [[1, 0.9], [3, 0.8]])]);
    const clip = good(captureMove(src, { kind: 'selection', keys: src.tracks.flatMap((t) => t.keys.map((_, index) => ({ trackId: t.id, index }))) }));
    const dst = ctx([lane('a', [[0, 0.4], [120, 0.4]]), lane('b', [[0, 0.5], [120, 0.5]])]);
    dst.songEnd = 120; dst.snap = true; dst.analysis = { ...fixture(), dur: 60, totalBeats: 120, tempoMap: [{ start: 0, bpm: 120 }, { start: 35, bpm: 120, anchor: 36.25 }], sections: [{ name: 'INTRO', start: 0, end: 32 }, { name: 'CHORUS', start: 32, end: 40.25 }, { name: 'OUTRO', start: 40.25, end: 60 }] } as Analysis;
    const p = good(prepareMove(dst, saved(clip), { kind: 'section', sectionIndex: 1, fit: 'repeat' }));
    expect(p.placements.map((x) => x.at)).toEqual([64, 68, 72.5, 76.5]);
    expect(sampleKeys(p.writes.find((w) => w.id === 'a')!.keys, 72.25, false)).toBe(0.1);
    expect(sampleKeys(p.writes.find((w) => w.id === 'b')!.keys, 72.25, false)).toBe(0.5);
  });
  it('plans a dense full-frame repeat without repeatedly rewriting the growing lane', () => {
    const clip = take(ctx([lane('a', [[0, 0.1], [0.1, 0.9]])]), 0, 0.1);
    const dst = ctx([lane('a', [])]); dst.songEnd = 1000;
    dst.analysis = { ...fixture(), totalBeats: 1000, sections: [{ name: 'LONG', start: 0, end: 500 }] } as Analysis;
    const p = good(prepareMove(dst, saved(clip), { kind: 'section', sectionIndex: 0, fit: 'repeat' }));
    expect(p.placements).toHaveLength(10000);
    expect(p.writes[0].keys.length).toBeLessThanOrEqual(20001);
    expect(sampleKeys(p.writes[0].keys, 999.95, false)).toBeCloseTo(0.5, 6);
  }, 3000);
  it('bounds an entire family request across lanes before building their candidate key arrays', () => {
    const tracks = Array.from({ length: 64 }, (_, j) => lane(`lane${j}`, Array.from({ length: 250 }, (_, i): KfPoint => [i * 0.04, i % 2])));
    const src = ctx(tracks); src.songEnd = 1000;
    const clip = take(src, 0, 10);
    const dst = ctx(tracks.map((t) => lane(t.id, []))); dst.songEnd = 1000;
    dst.analysis = { ...fixture(), totalBeats: 1000, sections: Array.from({ length: 100 }, (_, i) => ({ name: `CHORUS ${i + 1}`, start: i * 5, end: (i + 1) * 5 })) } as Analysis;
    expect(prepareMove(dst, saved(clip), { kind: 'family', family: 'CHORUS', fit: 'once' })).toHaveProperty('refused');
  });
  it('refuses a ragged repeat whose repeated scans would stall the editor', () => {
    const src = ctx([lane('a', [[0, 0], [0.1, 1]]), lane('b', [[0.02, 0.1], [0.06, 0.9]])]);
    const clip = good(captureMove(src, { kind: 'selection', keys: src.tracks.flatMap((t) => t.keys.map((_, index) => ({ trackId: t.id, index }))) }));
    const dst = ctx([lane('a', []), lane('b', [])]); dst.songEnd = 1000;
    dst.analysis = { ...fixture(), totalBeats: 1000, sections: [{ name: 'LONG', start: 0, end: 500 }] } as Analysis;
    const result = prepareMove(dst, saved(clip), { kind: 'section', sectionIndex: 0, fit: 'repeat' });
    expect(result).toHaveProperty('refused');
    if ('refused' in result) expect(result.refused).toMatch(/smaller|fewer|processing/i);
  });
});
