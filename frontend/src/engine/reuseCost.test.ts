import { describe, expect, it } from 'vitest';
import { estimateReuseCost } from './reuseCost';
import { estimateNativeKeys, EXPORT_NATIVE_KEY_LIMIT, LANE_NATIVE_KEY_LIMIT } from './kfGen/cost';
import type { KfTrack } from './state';

const track = (keys: KfTrack['keys']): KfTrack => ({ id: 'dim', name: 'DIMMER', color: '#f28', addr: '', smooth: false, keys });

describe('reuse export cost before materialization', () => {
  it('counts the final lane and every bound control, using each target tolerance', () => {
    const tr = track([[0, 0, 'ease:1.234567891234,2.345678912345'], [4, 1]]);
    const timing = { beatDur: 0.5 };
    const result = estimateReuseCost([{ songId: 'a', songName: 'A', track: tr, timing, moods: [], targets: [{ kind: 'value', controls: 3, errorTarget: 1e-4 }, { kind: 'value', controls: 1, errorTarget: 1e-5 }] }]);
    const first = estimateNativeKeys(tr, timing, [], { errorTarget: 1e-4 });
    const second = estimateNativeKeys(tr, timing, [], { errorTarget: 1e-5 });
    expect(result.total).toBe(first * 3 + second);
    expect(result.lanes[0]).toMatchObject({ nativeKeys: Math.max(first, second), totalNativeKeys: result.total, controls: 4, sourceKeys: 2 });
    expect(result.estimate).toBe(true);
  });

  it('states missing timing or choice costs instead of certifying zero', () => {
    const tr = track([[0, 0], [1, 1]]);
    const result = estimateReuseCost([
      { songId: 'a', songName: 'Unopened', track: tr, timing: null, moods: [] },
      { songId: 'b', songName: 'Choice', track: tr, timing: { beatDur: 0.5 }, moods: [], targets: [{ kind: 'choice', controls: 1 }] },
    ]);
    expect(result.lanes.map(x => x.nativeKeys)).toEqual([null, null]);
    expect(result.unknown).toHaveLength(2);
    expect(result.label).toContain('unknown');
  });

  it('labels unbound lanes as estimates and includes mood scaling', () => {
    const tr = track([[0, 0, 'smooth'], [4, 1]]);
    const plain = estimateReuseCost([{ songId: 'a', songName: 'A', track: tr, timing: { beatDur: 0.5 }, moods: [] }]);
    const quiet = estimateReuseCost([{ songId: 'a', songName: 'A', track: tr, timing: { beatDur: 0.5 }, moods: [{ weight: 1, mods: { 'name:dimmer': { gain: 0.01, offset: 0, invert: false } } }] }]);
    expect(plain.lanes[0].notes.join(' ')).toContain('unbound');
    expect(quiet.total).toBeLessThan(plain.total);
  });

  it('distinguishes each control limit from aggregate fan-out cost', () => {
    const keys: KfTrack['keys'] = Array.from({ length: 5000 }, (_, i) => [i / 2, i % 2, 'smooth']);
    const tr = track(keys);
    const result = estimateReuseCost([{ songId: 'a', songName: 'A', track: tr, timing: { beatDur: 0.5 }, moods: [], targets: [{ kind: 'value', controls: 10 }] }]);
    expect(result.total).toBeGreaterThan(EXPORT_NATIVE_KEY_LIMIT);
    expect(result.overLimit).toBe(true);
    expect(result.lanes[0].nativeKeys).toBeGreaterThan(LANE_NATIVE_KEY_LIMIT);
  });

  it('does not mutate supplied tracks, modes, moods, or targets', () => {
    const tr = track([[0, 0, 'ease:1.0000000000001,0.9999999999999'], [4, 1]]);
    const input = [{ songId: 'a', songName: 'A', track: tr, timing: { beatDur: 0.5 }, moods: [], targets: [{ kind: 'value' as const, controls: 2 }] }];
    const before = JSON.stringify(input);
    estimateReuseCost(input);
    expect(JSON.stringify(input)).toBe(before);
  });
});
