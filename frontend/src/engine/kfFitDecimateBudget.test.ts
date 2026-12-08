/**
 * 0.25.0 final review — FILTER › DECIMATE touches only the lanes over their budget (engine/kfGen/fit.ts decimateSpan,
 * through engine/kfFit.ts). DECIMATE returned the 1e-4 fit of any span that fit met the budget with, so a lane that
 * already had fewer keys than asked lost the keys of its straight and flat stretches (bar handles on a ramp) and took
 * an undo step 'decimate to N' — and with several lanes selected the body's default budget is half the WIDEST lane,
 * so every smaller lane was rewritten that way. What is pinned here: a span within its budget comes back as it was,
 * its keys by reference, so the plan hands its lane back unchanged and APPLY writes only the lanes over the budget.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { applyFilter, planFilter, type FilterPlan } from './kfFit';
import { kfUi } from './drawKf';
import { clearHistory, undoDepth, undoTop } from './notes';
import { DEFAULT_SHAPE, shapeKeys } from './kfGen/legacy';
import { allSongData, E, setActiveSong, songDataFor, type KfPoint, type KfTrack } from './state';
import type { Analysis } from './analysis';
import { useApp } from '@/store/app';
import { clearLog, logEntries } from '@/log/log';
import '@/shell/undoSelection';

function analysis(): Analysis {
  const f = new Float32Array(10).fill(0.5);
  return { dur: 100, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 200, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [] } as Analysis;
}
const lane = (id: string, keys: KfPoint[], smooth = false): KfTrack => ({ id, name: id.toUpperCase(), addr: '', color: '#fff', smooth, keys });
/** Cole's hand lane: bar keys on a ramp and a flat, a smooth key and an ease-in — 9 keys */
const dimKeys = (): KfPoint[] => [[0, 0.1, 'linear'], [4, 0.2, 'linear'], [8, 0.3, 'linear'], [12, 0.4, 'linear'], [16, 0.5, 'smooth'],
  [20, 0.5, 'linear'], [24, 0.5, 'easein'], [28, 0.3, 'linear'], [32, 0.5, 'linear']];
const ok = (p: FilterPlan | { refused: string }): FilterPlan => {
  if ('refused' in p) throw new Error(`refused: ${p.refused}`);
  return p;
};
const logs = () => logEntries().map((e) => e.msg);

beforeEach(() => {
  clearHistory();
  clearLog();
  allSongData().clear();
  useApp.setState({ songs: [] });
  const d = songDataFor('decimate');
  d.analysis = analysis();
  d.paramGroups = [];
  // a 1-beat GENERATOR sine over 32 beats (257 keys) and the 9-key hand lane
  const sine = shapeKeys({ ...DEFAULT_SHAPE(), wave: 'sine', cycleBeats: 1 }, { from: 0, to: 32 });
  d.kfTracks = [lane('sine', sine, true), lane('dim', dimKeys())];
  setActiveSong('decimate');
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null;
});

describe('DECIMATE leaves a lane within its budget as it was', () => {
  it('one lane of 9 keys under a budget of 40: planned as it was, and APPLY takes no step', () => {
    const dim = E.kfTracks[1];
    const was = dim.keys;
    const p = ok(planFilter(was, 'decimate', 40));
    expect(p.lanes).toHaveLength(1);
    const l = p.lanes[0];
    expect([l.result.before, l.result.after, l.result.maxError]).toEqual([9, 9, 0]);
    expect(l.keys).toHaveLength(9);
    l.keys.forEach((k, i) => expect(k).toBe(was[i]));                          // every key the lane own, by reference
    const depth = undoDepth();
    expect(applyFilter(was, 'decimate', 40)).toBe(0);
    expect(undoDepth()).toBe(depth);
    expect(dim.keys).toBe(was);
    expect(logs().some((m) => m.startsWith('decimate · DIM'))).toBe(false);
    expect(logs()[logs().length - 1]).toBe('decimate to 40 · nothing changed — the selected stretch already plays as it would leave it');
  });

  it('the GENERATOR sine and the hand lane under the default budget of half the widest (129): only the sine is decimated', () => {
    const [sine, dim] = E.kfTracks;
    expect(sine.keys).toHaveLength(257);
    const dimWas = dim.keys, sineWas = sine.keys;
    const all = [...sineWas, ...dimWas];
    const budget = Math.max(2, Math.ceil(257 / 2));
    expect(budget).toBe(129);
    const p = ok(planFilter(all, 'decimate', budget));
    const planned = new Map(p.lanes.map((l) => [l.tr.id, l]));
    const d = planned.get('dim')!;
    expect([d.result.before, d.result.after]).toEqual([9, 9]);
    d.keys.forEach((k, i) => expect(k).toBe(dimWas[i]));
    const s = planned.get('sine')!;
    expect(s.result.after).toBeLessThanOrEqual(129);
    expect(s.result.after).toBeLessThan(257);
    const depth = undoDepth();
    expect(applyFilter(all, 'decimate', budget)).toBe(1);                        // the sine alone
    expect(undoDepth()).toBe(depth + 1);
    expect((undoTop() as { label?: string }).label).toBe('decimate to 129');
    expect(dim.keys).toBe(dimWas);                                               // the hand lane is not written at all
    expect(sine.keys).not.toBe(sineWas);
    const last = logs()[logs().length - 1];
    expect(last).toMatch(/^decimate · SINE · 257 → \d+ keys/);
    expect(last).not.toContain('DIM');
  });
});
