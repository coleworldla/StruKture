import { describe, expect, it } from 'vitest';
import { captureSnapshot, prepareSnapshot } from './snapshots';
import type { ReuseSongContext } from './movesLibrary';
import type { KfTrack, ParameterGroup } from './state';

const lane = (id: string): KfTrack => ({ id, name: id, addr: '/old', color: '#f00', smooth: true, h: 2, keys: [[0, 0, 'ease:1.23456789,0.78912345'], [4, 1]] });
const group: ParameterGroup = { id: 'g', kind: 'vec2', label: 'XY', linkKeyEdits: true, components: ['x', 'y'].map((id) => ({ id: `c${id}`, scalarTrackId: id, label: id, units: '', authoredRange: [0, 1], constantValue: 0.7 })) };
const ctx = (tracks: readonly KfTrack[], groups: ParameterGroup[] = []): ReuseSongContext => ({ songId: 'song', songEnd: 80, tracks, groups });
const meta = { id: 's', name: 'Before chorus', createdAt: 1 };
const good = <T extends object>(x: T | { refused: string }): T => { if ('refused' in x) throw new Error(x.refused); return x; };

describe('named lane snapshots', () => {
  it('captures detached full lane attributes and restores without touching other lanes', () => {
    const c = ctx([lane('a'), lane('b')]);
    const snap = good(captureSnapshot(c, { kind: 'lane', trackId: 'a' }, meta));
    c.tracks[0].name = 'renamed'; c.tracks[0].keys[0][1] = 0.4;
    const plan = good(prepareSnapshot(c, snap));
    expect(plan.tracks[0]).toEqual(lane('a'));
    expect(plan.tracks[1]).toBe(c.tracks[1]);
    expect(plan.changed.map((x) => x.id)).toEqual(['a']);
    expect(c.tracks[0].name).toBe('renamed');
  });
  it('restores a missing plain scalar by stable ID but skips a missing grouped component', () => {
    const plain = good(captureSnapshot(ctx([lane('a')]), { kind: 'lane', trackId: 'a' }, meta));
    expect(good(prepareSnapshot(ctx([]), plain)).added.map((x) => x.id)).toEqual(['a']);
    const component = good(captureSnapshot(ctx([lane('x'), lane('y')], [group]), { kind: 'lane', trackId: 'x' }, meta));
    const plan = good(prepareSnapshot(ctx([lane('y')], []), component));
    expect(plan.tracks).toHaveLength(1);
    expect(plan.skipped[0].reason).toMatch(/parameter/i);
  });
  it('does not restore grouped lane data into changed component membership', () => {
    const c = ctx([lane('x'), lane('y')], [group]);
    const snap = good(captureSnapshot(c, { kind: 'lane', trackId: 'x' }, meta));
    const other = { ...group, id: 'other' };
    expect(good(prepareSnapshot(ctx(c.tracks, [other]), snap)).skipped).toHaveLength(1);
  });
  it('lane scope restores only its own constant; parameter scope restores complete membership', () => {
    const c = ctx([lane('x'), lane('y')], [structuredClone(group)]);
    const snap = good(captureSnapshot(c, { kind: 'lane', trackId: 'x' }, meta));
    c.groups[0].components[0].constantValue = 0.1;
    c.groups[0].components[1].constantValue = 0.2;
    const plan = good(prepareSnapshot(c, snap));
    expect(plan.groups[0].components.map((x) => x.constantValue)).toEqual([0.7, 0.2]);
    const whole = good(captureSnapshot(ctx([lane('x'), lane('y')], [group]), { kind: 'parameter', groupId: 'g' }, meta));
    const recreated = good(prepareSnapshot(ctx([]), whole));
    expect(recreated.groups).toEqual([group]);
    expect(recreated.added.map((x) => x.id)).toEqual(['x', 'y']);
  });
  it('song scope previews removed/added/changed lanes and restores their exact order', () => {
    const snap = good(captureSnapshot(ctx([lane('a'), lane('b')]), { kind: 'song' }, meta));
    const a = lane('a'); a.addr = '/new';
    const plan = good(prepareSnapshot(ctx([lane('extra'), a]), snap));
    expect(plan.tracks).toEqual([lane('a'), lane('b')]);
    expect(plan.removed.map((x) => x.id)).toEqual(['extra']);
    expect(plan.added.map((x) => x.id)).toEqual(['b']);
    expect(plan.changed.map((x) => x.id)).toEqual(['a']);
  });
  it('an exact restore is a no-op and preview never mutates the snapshot', () => {
    const c = ctx([lane('a')]);
    const snap = good(captureSnapshot(c, { kind: 'song' }, meta));
    const before = JSON.stringify(snap);
    const plan = good(prepareSnapshot(c, snap));
    expect(plan.hasChanges).toBe(false);
    expect(JSON.stringify(snap)).toBe(before);
  });
});
