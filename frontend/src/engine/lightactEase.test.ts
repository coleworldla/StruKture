import { describe, expect, it } from 'vitest';
import { bakeLane, buildLaneModel, savedKeys, verifyLaneModel } from './lightactBake';
import { evaluateScalar, EVALUATOR_VERSION, type EvalSnapshot, type EvalTrack } from './parameterEvaluation';
import type { KfPoint } from './state';

const D = 24;
const timing = { beatDur: 0.5 };
function snapshot(keys: KfPoint[]): EvalSnapshot {
  return { evaluatorVersion: EVALUATOR_VERSION, songId: 's', songTitle: 'Ease', durationSeconds: D, timing,
    tracks: [{ id: 'a', name: 'Ease', smooth: true, keys }], groups: [], moods: [], capturedAt: '' };
}

/** Dense per-chord playback check, independent of the analytic export audit. */
function checkChords(s: EvalSnapshot, keys: readonly (readonly number[])[]) {
  let worst = 0;
  for (let i = 0; i + 1 < keys.length; i++) {
    const [x0, y0] = keys[i], [x1, y1] = keys[i + 1];
    for (let j = 0; j <= 64; j++) {
      const u = j / 64, t = (x0 + (x1 - x0) * u) * D;
      worst = Math.max(worst, Math.abs(y0 + (y1 - y0) * u - evaluateScalar(s.tracks[0], timing, [], t)));
    }
  }
  expect(worst).toBeLessThanOrEqual(1e-4);
}

describe('general Hermite ease export', () => {
  it('models both slopes and proves the model against playback', () => {
    const s = snapshot([[0, 0, 'ease:2,0.5'], [4, 1, 'ease:0.3,1.9'], [8, 0.2]]);
    const m = buildLaneModel(s.tracks[0], timing, [], D);
    expect(m.modes).toEqual(['ease', 'ease']);
    expect(m.pieces.filter(p => p.kind === 'cubic')).toEqual(expect.arrayContaining([
      expect.objectContaining({ s0: 2, s1: 0.5 }), expect.objectContaining({ s0: 0.3, s1: 1.9 }),
    ]));
    expect(verifyLaneModel(m, s.tracks[0], timing, []).maxDifference).toBeLessThan(1e-12);
  });

  it.each(['ease:3,3', 'ease:1,1', 'ease:1.9,0.1', 'ease:1.6,0.4', 'ease:0.02,1.98', 'ease:2,0.50000000000001'])
  ('bakes %s within the promise, as written and after Save', mode => {
    const keys: KfPoint[] = Array.from({ length: 25 }, (_, i) => [i * 2, i % 2, mode]);
    const s = snapshot(keys), b = bakeLane(s, 'a', { durationSeconds: D, errorTarget: 1e-4 });
    expect(b.maxErrorInitial).toBeLessThanOrEqual(1e-4);
    expect(b.maxErrorAfterOneSave).toBeLessThanOrEqual(1e-4);
    checkChords(s, b.nativeKeys); checkChords(s, savedKeys(b.nativeKeys));
  });

  it('does not add slope fields to existing bend model pieces', () => {
    const tr: EvalTrack = { id: 'a', name: 'Bend', smooth: true, keys: [[0, 0, 'bend:0.6'], [8, 1]] };
    const m = buildLaneModel(tr, timing, [], D);
    expect(m.pieces.every(p => !('s0' in p) && !('s1' in p))).toBe(true);
  });
});
