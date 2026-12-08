import { describe, expect, it } from 'vitest';
import { captureMove, prepareMove, type ReuseSongContext } from './movesLibrary';
import { captureSnapshot, prepareSnapshot } from './snapshots';
import { captureTemplate, planTemplate, type TemplateTarget } from './songTemplate';
import { bakeLane, buildLaneModel, verifyLaneModel } from './lightactBake';
import { EVALUATOR_VERSION, type EvalSnapshot } from './parameterEvaluation';
import type { KfTrack } from './state';

const timing = { beatDur: .5 };
const lane = (id: string, keys: KfTrack['keys']): KfTrack => ({ id, name: id, keys, smooth: false, addr: '', color: '#fff' });
const context = (tracks: KfTrack[]): ReuseSongContext => ({ songId: 'song', tracks, groups: [], songEnd: 64, snap: false });
const good = <T extends object>(value: T | { refused: string }): T => { if ('refused' in value) throw new Error(value.refused); return value; };
const source = () => [lane('Fade', [[0, .2, 'ease:0.12345678912345678,2.718281828459045'], [8, .8, 'ease:2.12345678912345678,0.718281828459045'], [16, .3]]), lane('Pan', [[2, .3, 'ease:0.3456789123456789,2.12345678912345678'], [6, .6]])];

function baked(tracks: KfTrack[]) {
  const snapshot: EvalSnapshot = { evaluatorVersion: EVALUATOR_VERSION, songId: 'song', songTitle: 'Synthetic reuse', capturedAt: '', durationSeconds: 32, timing, tracks, groups: [], moods: [] };
  return tracks.map(track => {
    const model = buildLaneModel(track, timing, [], 32);
    expect(verifyLaneModel(model, track, timing, []).maxDifference).toBeLessThan(1e-9);
    const result = bakeLane(snapshot, track.id, { durationSeconds: 32, errorTarget: 1e-4 });
    expect(result.maxErrorInitial).toBeLessThanOrEqual(1e-4);
    expect(result.maxErrorAfterOneSave).toBeLessThanOrEqual(1e-4);
    return result.nativeKeys;
  });
}
const target = (tracks: KfTrack[]): TemplateTarget => ({ songId: 'song', name: 'Synthetic', tracks, groups: [], profiles: [], presets: [], pendingBindings: [], mappings: [], endBeat: 64, sourceKeys: [] });

describe('materialized reuse through the existing LightAct export proof', () => {
  it('exports clipped full-precision eases and ragged lane extents after move placement', () => {
    const src = context(source());
    const clip = good(captureMove(src, { kind: 'selection', keys: src.tracks.flatMap(t => t.keys.map((_, index) => ({ trackId: t.id, index }))) }));
    const move = { id: 'move', version: 1 as const, name: 'Synthetic move', createdAt: 1, updatedAt: 1, clip };
    const plan = good(prepareMove(context([lane('Fade', [[0, .2], [64, .2]]), lane('Pan', [[0, .3], [64, .3]])]), move, { kind: 'playhead', beat: 24 }));
    expect(plan.unplaced).toEqual([]);
    expect(plan.tracks[0].keys.some(k => k[2] === source()[0].keys[0][2])).toBe(true);
    expect(baked(plan.tracks).every(keys => keys.length > 2)).toBe(true);
  });

  it('preserves native tuples after snapshot restore and keyed-template materialization', () => {
    const tracks = source(), baseline = baked(tracks);
    const snap = good(captureSnapshot(context(tracks), { kind: 'song' }, { id: 'snap', name: 'Before', createdAt: 1 }));
    const restored = good(prepareSnapshot(context([lane('Changed', [[0, .9]])]), snap));
    expect(baked(restored.tracks)).toEqual(baseline);
    const template = captureTemplate(target(restored.tracks), { id: 'template', name: 'Same output', now: 1, includeKeys: true });
    let serial = 0;
    const plan = planTemplate(template, [target([])], { includeKeys: true, overwrite: false, newId: p => `${p}-${++serial}` });
    expect(baked(plan.songs[0].tracks)).toEqual(baseline);
  });
});
