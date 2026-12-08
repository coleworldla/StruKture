/**
 * 0.25.0 — GENERATOR › RANGE › APPLY where the lane's key on the range's edge is a hair off the 1e-3 grid (the FR-UI
 * review W1, W2), on generatorRange.test's FATHOM harness: CHORUS 2 is 54.4–70.4 on the bar.
 *  - W1: that key within blend's EPS of the edge but past span's 1e-9 counted as ON it, so the first APPLY at its value
 *    put an on-grid key in its place without the head (the tail) and the next APPLY with other settings read the two as
 *    the lane's cut and ramped the lane OUTSIDE the range (0.8447 for 0.3370 at 54.3999).
 *  - W2: after a STEPPED segment into it, the same APPLY again wrote a head at the held value — a second undo step.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { applyGenerator, DEFAULT_BEHAVIOR, DEFAULT_DRUMS, DEFAULT_SHAPE, pickGenerator, setGenParam, useGenerator } from './generator';
import { selectKeys, setKfRange } from './drawKf';
import { seekTo, useTransport } from './clock';
import { undoDepth } from './notes';
import { E, setActiveSong, songDataFor, type KfPoint, type KfTrack } from './state';
import { sampleKeys } from './parameterEvaluation';
import { useApp } from '@/store/app';
import type { Analysis } from './analysis';

const sec = (name: string, start: number, end: number) => ({ name, start, end, e: 0.5, color: '#fff' });
/** FATHOM-like: 180 BPM, Beat 1 at 2.1333 s — CHORUS 2 is 54.4–70.4 on the bar. */
function fathom(): Analysis {
  const f = new Float32Array(10).fill(0.5);
  return {
    dur: 30, sr: 44100, bpm: 180, beatDur: 60 / 180, totalBeats: 90, beats: [0], downbeats: [0], tempoMap: [{ start: 0, bpm: 180, anchor: 2.1333 }],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [sec('INTRO', 0, 6), sec('VERSE', 6, 12), sec('DROP', 12, 18), sec('CHORUS 2', 18, 24), sec('OUTRO', 24, 30)],
  } as unknown as Analysis;
}
const CHORUS = { from: 54.4, to: 70.4, label: 'CHORUS 2', source: 'section' as const };

let tr: KfTrack;

beforeEach(() => {
  const i = useApp.getState().addSong({ name: 'FATHOM', dur: 30, bpm: 180, nEv: 0, source: '' });
  const song = useApp.getState().songs[i];
  const d = songDataFor(song.id);
  d.analysis = fathom();
  d.kfTracks = [{ id: 'dim', name: 'DIMMER', addr: '', color: '#fff', smooth: false, keys: [] }];
  d.cues = [];
  setActiveSong(song.id);
  tr = E.kfTracks[0];
  useApp.setState({ kfSel: 'dim', secIdx: 0, kfSnap: true });
  useTransport.setState({ loopA: null, loopB: null });
  useGenerator.setState({ source: 'shape', shape: DEFAULT_SHAPE(), drums: DEFAULT_DRUMS(), analysis: { lane: 'ENERGY', everyBeats: 2 }, behavior: DEFAULT_BEHAVIOR(), rangeMode: 'range', custom: { from: 0, to: 16 }, blend: 'replace', gen: null, params: {}, mods: [], modsBy: {} });
  selectKeys([]);
  setKfRange(null);
  seekTo(0);
  E.kfZoom = 1;
  E.kfOff = 0;
});

const copy = (ks: readonly KfPoint[]) => ks.map((k) => [...k] as KfPoint);
/** CONSTANT `v` APPLYed into CHORUS 2. */
function applyConstant(v: number): void {
  setGenParam('constant', 'value', v);
  expect(applyGenerator(tr)).toBe(true);
}

describe('GENERATOR › APPLY into a range whose edge key is a hair off the grid (0.25.0, the FR-UI review W1, W2)', () => {
  const cases: [side: 'head' | 'tail', lane: KfPoint[], probes: number[]][] = [
    ['head', [[0, 0.1, 'linear'], [50, 0.2, 'linear'], [54.397, 0.328, 'easein'], [54.39999951, 0.338, 'linear'], [54.7, 0.964, 'linear'], [80, 0.3, 'linear'], [90, 0.5]], [54.398, 54.399, 54.3999]],
    ['tail', [[0, 0.1, 'linear'], [50, 0.2, 'linear'], [70.1, 0.9, 'linear'], [70.40000049, 0.338, 'easeout'], [70.403, 0.328, 'linear'], [80, 0.3, 'linear'], [90, 0.5]], [70.4001, 70.401, 70.402]],
  ];
  for (const [side, lane, probes] of cases) {
    it(`W1 (${side}): CONSTANT 0.338 then CONSTANT 0.9 — two undo steps, and the lane outside plays as it did (within 1e-3) and as CONSTANT 0.9 straight onto it`, () => {
      const L = copy(lane);
      expect(setKfRange(CHORUS)).toBe(true);
      pickGenerator('constant');
      tr.keys = copy(L);
      applyConstant(0.9);
      const straight = copy(tr.keys);
      tr.keys = copy(L);
      const depth = undoDepth();
      applyConstant(0.338);
      applyConstant(0.9);
      expect(undoDepth() - depth).toBe(2);
      for (const x of probes) {
        expect(Math.abs(sampleKeys(tr.keys, x, false) - sampleKeys(L, x, false)), `${side} at ${x}`).toBeLessThan(1e-3);
        expect(sampleKeys(tr.keys, x, false), `${side} at ${x}`).toBe(sampleKeys(straight, x, false));
      }
      const [a, b] = side === 'head' ? [53.4, 54.399] : [70.401, 71.4];
      for (let m = Math.round(a * 1000); m <= Math.round(b * 1000); m++) expect(Math.abs(sampleKeys(tr.keys, m / 1000, false) - sampleKeys(L, m / 1000, false)), `${side} at ${m / 1000}`).toBeLessThan(1e-3);
    });
  }

  it('W2 (stepped): CONSTANT 0.969 twice after a STEPPED segment into the edge key — one undo step, the second APPLY changes nothing', () => {
    const L: KfPoint[] = [[0, 0.1, 'linear'], [50, 0.2, 'linear'], [54.37, 0.855, 'stepped'], [54.39999951, 0.969, 'linear'], [54.7, 0.4, 'linear'], [80, 0.3, 'linear'], [90, 0.5]];
    tr.keys = copy(L);
    expect(setKfRange(CHORUS)).toBe(true);
    pickGenerator('constant');
    const depth = undoDepth();
    applyConstant(0.969);
    const first = copy(tr.keys);
    expect(first.filter((k) => k[0] >= 54.37 && k[0] <= 54.4)).toEqual([[54.37, 0.855, 'stepped'], [54.4, 0.969, 'linear']]);
    applyConstant(0.969);
    expect(undoDepth() - depth).toBe(1);
    expect(tr.keys).toEqual(first);
    for (const x of [54.39, 54.3999, 54.4]) expect(sampleKeys(tr.keys, x, false), `at ${x}`).toBe(0.855);
  });
});
