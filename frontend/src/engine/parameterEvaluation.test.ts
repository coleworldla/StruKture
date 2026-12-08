import { beforeEach, describe, expect, it } from 'vitest';
import { applyMoods, evaluateComponent, evaluateScalar, evaluateTrack, EVALUATOR_VERSION, moodKeyOf, sampleKeys, segmentMode, type EvalSnapshot } from './parameterEvaluation';
import { sampleKeys as sampleKeysFromKeyframes, trackValueAt } from './keyframes';
import { moodOutput, setMoods, trackKey, type Mood } from './moods';
import { E, type KfPoint, type KfTrack } from './state';
import { setParamGroups } from './parameterGroups';
import type { Analysis } from './analysis';
import { BEND_MIN, bendMode, bendTau, easeSlope, easeSlopes, easeUnit, segmentBend, segmentModeString, segmentValueAt, type SegmentMode } from './parameterEvaluation';

const timing =(tempoMap?: Analysis['tempoMap']) => ({ beatDur: 0.5, tempoMap }) as unknown as Analysis;

beforeEach(() => { setMoods([]); E.kfTracks = []; setParamGroups([]); E.A = null; });

describe('sampleKeys — the legacy scalar behaviour, pinned before anything is built on it', () => {
  it('is the same function for playback and for the export', () => {
    expect(sampleKeysFromKeyframes).toBe(sampleKeys);
  });

  it('an empty lane is 0 and the first / last value holds outside the keyed span', () => {
    expect(sampleKeys([], 3)).toBe(0);
    expect(sampleKeys(undefined, 3)).toBe(0);
    const keys: KfPoint[] = [[4, 0.2], [8, 0.9]];
    expect(sampleKeys(keys, 0)).toBe(0.2);
    expect(sampleKeys(keys, 4)).toBe(0.2);
    // AT a key the value comes from the segment before it — v0 + (v1 − v0) · 1 — which can sit one ulp off the key's own
    // value (0.8999999999999999 here); just after it is the key's value exactly. Anything modelling this curve must allow for it.
    expect(sampleKeys(keys, 8)).toBe(0.2 + (0.9 - 0.2) * 1);
    expect(sampleKeys(keys, 8)).toBeCloseTo(0.9, 15);
    expect(sampleKeys(keys, 99)).toBe(0.9);
  });

  it('a segment takes the mode of the key it starts at: smooth unless the track says linear', () => {
    const at = (mode: string | undefined, smooth: boolean) => sampleKeys(mode ? [[0, 0, mode], [4, 1]] : [[0, 0], [4, 1]], 1, smooth);
    expect(at(undefined, true)).toBeCloseTo(0.25 * 0.25 * (3 - 0.5), 12);      // smoothstep(0.25)
    expect(at(undefined, false)).toBeCloseTo(0.25, 12);                          // linear track
    expect(at('linear', true)).toBeCloseTo(0.25, 12);                            // the key's own mode wins
    expect(at('easein', true)).toBeCloseTo(0.25 ** 3, 12);
    expect(at('easeout', true)).toBeCloseTo(1 - 0.75 ** 3, 12);
    expect(at('stepped', true)).toBe(0);
    expect(segmentMode([0, 0], true)).toBe('smooth');
    expect(segmentMode([0, 0], false)).toBe('linear');
    expect(segmentMode([0, 0, 'stepped'], true)).toBe('stepped');
    expect(segmentMode([0, 0, 'nonsense'], true)).toBe('linear');               // an unknown mode falls through every ease, as sampleKeys does
    expect(sampleKeys([[0, 0, 'nonsense'], [4, 1]], 1, true)).toBeCloseTo(0.25, 12);
  });

  it('a stepped segment still reads its start value AT the next key, and the next value just after', () => {
    const keys: KfPoint[] = [[0, 0.2, 'stepped'], [4, 0.8, 'stepped'], [8, 0.1]];
    expect(sampleKeys(keys, 4 - 1e-9)).toBe(0.2);
    expect(sampleKeys(keys, 4)).toBe(0.2);                                       // b <= nextBeat: the boundary belongs to the segment before
    expect(sampleKeys(keys, 4 + 1e-9)).toBe(0.8);
    expect(sampleKeys(keys, 8)).toBe(0.8);
    expect(sampleKeys(keys, 8 + 1e-9)).toBe(0.1);
  });

  it('keys closer than a millionth of a beat do not ramp: the divisor floor leaves a jump at the second key', () => {
    const keys: KfPoint[] = [[2, 0, 'linear'], [2 + 1e-7, 1]];
    expect(sampleKeys(keys, 2 + 1e-7)).toBeCloseTo(0.1, 6);                      // (1e-7 / 1e-6), not 1
    expect(sampleKeys(keys, 2 + 2e-7)).toBe(1);
  });
});

describe('moods in the pure evaluator', () => {
  const lane = { id: 'kt9', name: ' Beam ' };
  const mood = (weight: number, mod: { gain: number; offset: number; invert: boolean }, key = 'name:beam') => ({ weight, mods: { [key]: mod } });

  it('apply in stack order with the same clamp and blend as the MOODS panel', () => {
    const calm = mood(0.5, { gain: 0.5, offset: 0, invert: false });
    const flip = mood(1, { gain: 1, offset: 0, invert: true });
    expect(applyMoods('name:beam', 0.8, [calm])).toBeCloseTo(0.8 + (0.4 - 0.8) * 0.5, 12);
    expect(applyMoods('name:beam', 0.8, [calm, flip])).toBeCloseTo(1 - 0.6, 12);
    expect(applyMoods('name:beam', 0.8, [flip, calm])).toBeCloseTo(0.2 + (0.1 - 0.2) * 0.5, 12);   // order matters
    expect(applyMoods('name:beam', 0.8, [mood(1, { gain: 2, offset: 0.5, invert: false })])).toBe(1);  // target clamps to 0..1
    expect(applyMoods('name:other', 0.8, [calm])).toBe(0.8);
    expect(applyMoods('name:beam', 0.8, [mood(0, { gain: 0, offset: 0, invert: false })])).toBe(0.8);   // fader at 0: untouched
  });

  it('moods.ts reshapes through the very same stack', () => {
    const list = [{ id: 'm1', name: 'Calm', color: '#fff', weight: 0.5, mods: { 'name:beam': { gain: 0.5, offset: 0, invert: false } } }] as Mood[];
    setMoods(list);
    expect(moodOutput(lane, 0.8)).toBe(applyMoods(moodKeyOf(lane), 0.8, list));
  });

  it('a lane matches by name, an unnamed one by id, and a pinned moodKey survives a rename', () => {
    expect(moodKeyOf(lane)).toBe('name:beam');
    expect(trackKey(lane)).toBe('name:beam');
    expect(moodKeyOf({ id: 'kt2', name: '  ' })).toBe('id:kt2');
    // renamed to the Notch label: without the pin the calm shaping would silently stop applying
    expect(moodKeyOf({ id: 'kt9', name: 'block_a_opacity' })).toBe('name:block_a_opacity');
    expect(moodKeyOf({ id: 'kt9', name: 'block_a_opacity', moodKey: 'name:beam' })).toBe('name:beam');
  });
});

describe('one evaluator for playback and export', () => {
  const tracks: KfTrack[] = [
    { id: 'a', name: 'Beam', addr: '', color: '#fff', smooth: true, keys: [[0, 0.1], [8, 0.9, 'easeout'], [16, 0.3, 'linear'], [24, 0.6]] },
    { id: 'b', name: '', addr: '', color: '#fff', smooth: false, keys: [[2, 1], [6, 0]] },
    { id: 'c', name: 'Empty', addr: '', color: '#fff', smooth: true, keys: [] },
  ];
  const tempoMap = [{ start: 0, bpm: 120 }, { start: 4, bpm: 90, anchor: 4.2 }, { start: 9, bpm: 150 }];
  const moods = [
    { id: 'm1', name: 'Calm', color: '#fff', weight: 0.4, mods: { 'name:beam': { gain: 0.5, offset: 0.1, invert: false }, 'id:b': { gain: 1, offset: 0, invert: true } } },
    { id: 'm2', name: 'Off', color: '#fff', weight: 0, mods: { 'name:beam': { gain: 0, offset: 0, invert: false } } },
  ] as Mood[];

  const snapshot = (): EvalSnapshot => ({
    evaluatorVersion: EVALUATOR_VERSION, songId: 's1', songTitle: 'Song', durationSeconds: 14,
    timing: { beatDur: 0.5, tempoMap }, tracks: JSON.parse(JSON.stringify(tracks)), moods: JSON.parse(JSON.stringify(moods)),
    groups: [{ id: 'g', label: 'Empty', kind: 'float', components: [{ id: 'pc', label: '', trackId: 'c', constantValue: 0.37 }] }],
    capturedAt: '2026-09-18T00:00:00Z',
  });

  it('trackValueAt, evaluateScalar and the frozen snapshot agree at every time, across tempo changes and moods', () => {
    E.A = timing(tempoMap);
    E.kfTracks = tracks;
    setParamGroups([{ id: 'g', label: 'Empty', kind: 'float', linkKeyEdits: false, components: [{ id: 'pc', label: '', scalarTrackId: 'c', units: '', authoredRange: [0, 1], constantValue: 0.37 }] }]);
    setMoods(moods);
    const s = snapshot();
    for (let t = 0; t <= 14; t += 0.137) {
      for (const tr of tracks) {
        const live = trackValueAt(tr, t);
        expect(evaluateTrack(s, tr.id, t)).toBe(live);
        expect(evaluateScalar(tr, { beatDur: 0.5, tempoMap }, moods, t, tr.id === 'c' ? 0.37 : undefined)).toBe(live);
      }
    }
    expect(evaluateComponent(s, 'pc', 3)).toBe(0.37);                           // a keyless component plays its explicit constant
    expect(trackValueAt(tracks[2], 3)).toBe(0.37);
  });

  it('a keyless lane no group owns is still 0 — grouping is what makes a constant explicit', () => {
    E.A = timing();
    E.kfTracks = tracks;
    expect(trackValueAt(tracks[2], 3)).toBe(0);
    expect(evaluateScalar(tracks[2], { beatDur: 0.5 }, [], 3)).toBe(0);
  });

  it('the snapshot is frozen: a fader moved or a key dragged afterwards does not reach it', () => {
    E.A = timing(tempoMap);
    E.kfTracks = JSON.parse(JSON.stringify(tracks)) as KfTrack[];
    setMoods(moods);
    const s = snapshot();
    const before = evaluateTrack(s, 'a', 2.5);
    E.kfTracks[0].keys[1][1] = 0;
    setMoods([{ ...moods[0], weight: 1 }]);
    expect(evaluateTrack(s, 'a', 2.5)).toBe(before);
    expect(trackValueAt(E.kfTracks[0], 2.5)).not.toBe(before);
    expect(() => evaluateTrack(s, 'nope', 0)).toThrow(/no lane/);
    expect(() => evaluateComponent(s, 'nope', 0)).toThrow(/no component/);
  });
});

// ---------- the segment BEND [eval.2] ----------

/**
 * sampleKeys exactly as 0.22.9 shipped it (`git show HEAD:frontend/src/engine/parameterEvaluation.ts` at d3371e2),
 * frozen here. Every lane saved before the BEND must play bit for bit as it did: the export's model, the saved
 * reports and the show itself all rest on it.
 */
function oldSampleKeys(keys: KfPoint[] | undefined, b: number, smooth = true): number {
  if (!keys || !keys.length) return 0;
  if (b <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    if (b <= keys[i][0]) {
      const k0 = keys[i - 1];
      const [b1, v1] = keys[i];
      const [b0, v0] = k0;
      const m = k0[2] || (smooth !== false ? 'smooth' : 'linear');
      if (m === 'stepped') return v0;
      let t = (b - b0) / Math.max(1e-6, b1 - b0);
      if (m === 'smooth') t = t * t * (3 - 2 * t); else if (m === 'easein') t = t * t * t; else if (m === 'easeout') t = 1 - Math.pow(1 - t, 3);
      return v0 + (v1 - v0) * t;
    }
  }
  return keys[keys.length - 1][1];
}

/** 0…1 in 1000 steps plus points no decimal grid lands on. */
const U_GRID: number[] = (() => {
  const out: number[] = [];
  for (let i = 0; i <= 1000; i++) out.push(i / 1000);
  for (let i = 0; i < 97; i++) out.push(((i * Math.SQRT2) % 1 + (i * Math.PI) % 1) / 2);
  out.push(1e-12, 1e-9, 1 - 1e-12, 1 - 1e-9, Number.EPSILON, 1 - Number.EPSILON / 2);
  return out;
})();

/** Every curvature a canonical mode string can carry: −1…1 in thousandths. */
const TAU_GRID: number[] = Array.from({ length: 2001 }, (_, i) => (i - 1000) / 1000);

const ALL_MODES: SegmentMode[] = ['linear', 'smooth', 'stepped', 'easein', 'easeout', 'bend'];

describe('bendTau — THE classifier of a bend', () => {
  // [what a key's mode holds, the curvature it plays with (NaN: not a bend)]
  const TABLE: [unknown, number][] = [
    ['bend:0.35', 0.35],
    ['bend:-0.8', -0.8],
    ['bend:0.0003', NaN],                // under BEND_MIN: a straight line
    ['bend:0.0004999', NaN],
    ['bend:0.0005', 0.0005],             // BEND_MIN itself bends
    ['bend:-0.0005', -0.0005],
    ['bend:1.5', 1],                     // clamped
    ['bend:-7', -1],
    ['bend:-0', NaN],
    ['bend:0', NaN],
    ['bend:', NaN],
    ['bend:abc', NaN],
    ['bend:NaN', NaN],
    ['bend:Infinity', NaN],
    ['bend:-Infinity', NaN],
    ['BEND:0.5', NaN],                   // case matters
    [' bend:0.3', NaN],                  // so does a leading space
    ['bend', NaN],
    [0.35, NaN],                         // not a string
    [null, NaN],
    [undefined, NaN],
    [{}, NaN],
    ['', NaN],
    ['linear', NaN],
    ['easein', NaN],
    ['easeout', NaN],
    ['smooth', NaN],
    ['stepped', NaN],
    ['nonsense', NaN],
  ];

  it('reads the curvature, clamps it to −1…1, and calls everything else not a bend', () => {
    for (const [mode, want] of TABLE) expect({ mode, tau: bendTau(mode) }).toEqual({ mode, tau: want });
    expect(BEND_MIN).toBe(5e-4);
  });

  it('segmentMode / segmentBend / segmentModeString say what bendTau says', () => {
    for (const [mode, want] of TABLE) {
      const key = [0, 0, mode] as unknown as KfPoint;
      for (const smooth of [true, false]) {
        const m = segmentMode(key, smooth);
        if (Number.isNaN(want)) {
          expect(m).not.toBe('bend');
          expect(segmentBend(key)).toBe(0);
          expect(segmentModeString(key, smooth)).toBe(m);
        } else {
          expect(m).toBe('bend');
          expect(segmentBend(key)).toBe(want);
          // a copy carries the curvature in full, never a bare 'bend'
          expect(segmentModeString(key, smooth)).toBe(bendMode(want));
          expect(segmentModeString(key, smooth)).not.toBe('bend');
        }
      }
    }
    expect(segmentModeString([0, 0, 'bend:0.350'], true)).toBe('bend:0.350');
    expect(segmentModeString([0, 0, 'bend:-7'], true)).toBe('easein');           // clamped to −1: the same curve as ease-in
  });

  for (const smooth of [true, false]) {
    it(`CONSISTENCY: sampleKeys plays every entry exactly as segmentMode + easeUnit say (lane default ${smooth ? 'smooth' : 'linear'})`, () => {
      const modes = [...TABLE.map(([m]) => m), 'bend:0.999', 'bend:-0.999', 'bend:1', 'bend:-1', 'bend:0.12345678'];
      let n = 0;
      for (const s of modes) {
        const key = [0, 0, s] as unknown as KfPoint;
        const keys = [key, [1, 1]] as KfPoint[];
        const mode = segmentMode(key, smooth);
        for (const u of U_GRID) {
          const want = mode === 'stepped' ? 0 : easeUnit(mode, segmentBend(key), u);
          const got = sampleKeys(keys, u, smooth);
          if (!Object.is(got, want)) expect({ s, u, got }).toEqual({ s, u, got: want });
          n++;
        }
      }
      expect(n).toBeGreaterThan(30 * 1000);
    });
  }

  it('a bend on any segment samples as v0 + (v1 − v0) · easeUnit(bend, τ, u), bit for bit', () => {
    const segs: [number, number, number, number, string][] = [
      [3, 0.2, 7.5, 0.9, 'bend:0.350'], [3, 0.9, 7.5, 0.2, 'bend:0.350'], [0, 1, 0.001, 0, 'bend:-0.425'], [10, 0.4, 10.000002, 0.6, 'bend:0.999'], [5, 0.3, 5 + 1e-7, 0.8, 'bend:-0.5'],
    ];
    for (const [b0, v0, b1, v1, m] of segs) {
      const keys: KfPoint[] = [[b0, v0, m], [b1, v1]];
      for (const u of U_GRID) {
        const b = b0 + (b1 - b0) * u;
        if (b <= b0) continue;
        const t = (b - b0) / Math.max(1e-6, b1 - b0);
        expect(sampleKeys(keys, b)).toBe(v0 + (v1 - v0) * easeUnit('bend', bendTau(m), t));
      }
    }
  });

  it('an EASE on any segment samples as v0 + (v1 − v0) · easeUnit(ease, 0, u, s0, s1), bit for bit — the clamped pair, a named point spelled as an ease through the Hermite (0.26.0)', () => {
    const segs: [number, number, number, number, string][] = [
      [3, 0.2, 7.5, 0.9, 'ease:2,0.5'], [3, 0.9, 7.5, 0.2, 'ease:0.3,1.9'], [0, 1, 0.001, 0, 'ease:3,3'], [10, 0.4, 10.000002, 0.6, 'ease:1.2345678,0.5'],
      [5, 0.3, 5 + 1e-7, 0.8, 'ease:7,-2'], [2, 0.1, 6, 0.8, 'ease:1,1'], [2, 0.1, 6, 0.8, 'ease:0,0'], [2, 0.8, 6, 0.1, 'ease:0,3'], [2, 0.1, 6, 0.8, 'ease:3,0'],
    ];
    let n = 0;
    for (const [b0, v0, b1, v1, m] of segs) {
      const [s0, s1] = easeSlopes(m)!;
      for (const smooth of [true, false]) {
        const keys: KfPoint[] = [[b0, v0, m], [b1, v1]];
        for (const u of U_GRID) {
          const b = b0 + (b1 - b0) * u;
          if (b <= b0) continue;
          const t = (b - b0) / Math.max(1e-6, b1 - b0);
          const want = v0 + (v1 - v0) * easeUnit('ease', 0, t, s0, s1);
          if (!Object.is(segmentValueAt(keys[0], keys[1], b, smooth), want) || !Object.is(sampleKeys(keys, b, smooth), want)) expect({ m, u, smooth }).toBe('bit-identical');
          n++;
        }
      }
    }
    expect(n).toBeGreaterThan(9 * 2 * 1000);
    // a malformed ease leaves t untouched: a straight line, exactly what eval.2 played there
    for (const m of ['ease:', 'ease:1', 'ease:1,', 'ease:,1', 'ease:a,b', 'ease:1,2,3', 'ease:NaN,1', 'ease:Infinity,0', 'ease: 1, 2', 'ease:0x1,1']) {
      const keys: KfPoint[] = [[3, 0.2, m], [7.5, 0.9]];
      for (const u of [0.1, 0.25, 0.5, 0.75, 0.9]) {
        const b = 3 + 4.5 * u, t = (b - 3) / Math.max(1e-6, 7.5 - 3);
        expect(Object.is(sampleKeys(keys, b), 0.2 + (0.9 - 0.2) * t)).toBe(true);
      }
    }
  });

  it('the evaluator version says an ease changed what a lane is worth (eval.3, 0.26.0; eval.2 was the bend)', () => {
    expect(EVALUATOR_VERSION).toBe('strukture.eval.3');
  });
});

describe('bendMode — the canonical mode string of a curvature', () => {
  it('writes linear / easeout / easein / bend:x.xxx', () => {
    expect(bendMode(0)).toBe('linear');
    expect(bendMode(-0)).toBe('linear');
    expect(bendMode(4e-4)).toBe('linear');
    expect(bendMode(-4e-4)).toBe('linear');
    expect(bendMode(1)).toBe('easeout');
    expect(bendMode(0.9996)).toBe('easeout');
    expect(bendMode(7)).toBe('easeout');
    expect(bendMode(-1)).toBe('easein');
    expect(bendMode(-0.9996)).toBe('easein');
    expect(bendMode(-7)).toBe('easein');
    expect(bendMode(0.35)).toBe('bend:0.350');
    expect(bendMode(-0.35)).toBe('bend:-0.350');
    expect(bendMode(0.0005)).toBe('bend:0.001');
    expect(bendMode(0.9994)).toBe('bend:0.999');
    expect(bendMode(NaN)).toBe('linear');
    expect(bendMode(Infinity)).toBe('linear');
    expect(bendMode(-Infinity)).toBe('linear');
  });

  it('round-trips through bendTau to 3 decimals, and a canonical string is a fixed point', () => {
    // the curvature a mode plays with, on the bend scale
    const played = (m: string) => (m === 'linear' ? 0 : m === 'easeout' ? 1 : m === 'easein' ? -1 : bendTau(m));
    let bends = 0;
    for (let i = -120000; i <= 120000; i++) {
      const t = i / 100000;
      const m = bendMode(t);
      const c = Math.max(-1, Math.min(1, t));
      const d = Math.abs(played(m) - c);
      if (!(d <= 0.0005 + 1e-12)) expect({ t, m }).toEqual({ t, m: 'within 0.0005' });
      if (m.startsWith('bend:')) {
        bends++;
        if (!/^bend:-?0\.\d{3}$/.test(m)) expect(m).toMatch(/^bend:-?0\.\d{3}$/);
        const back = bendTau(m);
        if (back !== Number(t.toFixed(3)) || bendMode(back) !== m || !(Math.abs(back) >= BEND_MIN && Math.abs(back) < 1)) {
          expect({ t, m, back, again: bendMode(back) }).toEqual({ t, m, back: Number(t.toFixed(3)), again: m });
        }
      } else if (m !== 'linear' && m !== 'easeout' && m !== 'easein') {
        expect(m).toBe('linear, easeout or easein');
      }
    }
    expect(bends).toBeGreaterThan(190000);
    // every canonical curvature on the grid survives the trip exactly
    for (const t of TAU_GRID) expect(played(bendMode(t))).toBe(t === 0 ? 0 : t);
  });
});

describe('BIT-IDENTITY — every lane saved before the bend plays as 0.22.9 played it', () => {
  const LANES: KfPoint[][] = [
    // every old mode, mode-less keys, a stepped hold, a key-on-key cut
    [[0, 0.3], [2, 0.1, 'linear'], [4, 0.6], [5, 0.9, 'easein'], [7, 0.2, 'easeout'], [8, 0.5, 'stepped'], [9, 0.8, 'linear'], [10, 0.8, 'linear'], [10, 0.1, 'smooth'], [12, 0.7, 'easein'], [13, 0.4], [16, 0]],
    // stacked keys: three on one beat, then a cut of each mode
    [[1, 0.2], [1, 0.9, 'easeout'], [1, 0.4, 'easein'], [3, 0.7, 'smooth'], [3, 0.1, 'stepped'], [3, 0.6], [6, 0.25, 'easeout'], [6, 0.75, 'easein'], [6, 0.5]],
    // 1e-7-beat segments (under the 1e-6 floor), a segment exactly at the floor, and 0.001-beat steps
    [[0, 0.1, 'easein'], [1e-7, 0.9, 'easeout'], [2e-7, 0.3], [1, 0.5, 'smooth'], [1 + 1e-7, 0.1, 'linear'], [2, 0.6, 'easeout'], [2 + 1e-6, 0.2, 'easein'], [2 + 2e-6, 0.9], [4, 0.4, 'stepped'], [4.001, 0.8, 'linear'], [4.002, 0.2]],
    // strings that were never modes (and bend-looking ones under BEND_MIN or malformed) played as straight lines before and still do
    [[0, 0.2, 'nonsense'], [2, 0.8, 'bend:0.0003'], [4, 0.1, 'bend:abc'], [6, 0.9, 'bend:'], [8, 0.3, 'bend:-0'], [10, 0.7, 'BEND:0.5'], [12, 0.5, ''], [14, 0.1, 'bend:NaN'], [16, 0.6]],
    // a single key, and values that are not decimal-round
    [[3, 0.123456789]],
    [[-2, Math.PI / 4, 'easeout'], [Math.E, 1 / 3, 'easein'], [Math.PI * 2, 2 / 3], [7.25, Math.SQRT1_2, 'smooth'], [9.5, 0.1 + 0.2]],
  ];

  /** Beats that hit every segment densely, every key, and a hair either side of every key. */
  function beatsFor(keys: KfPoint[]): number[] {
    const out: number[] = [];
    if (!keys.length) return [0];
    const lo = keys[0][0] - 1, hi = keys[keys.length - 1][0] + 1;
    for (let i = 0; i <= 4000; i++) out.push(lo + ((hi - lo) * i) / 4000);
    for (const [b] of keys) for (const d of [-1e-6, -1e-7, -1e-8, -1e-12, 0, 1e-12, 1e-8, 3e-8, 5e-8, 7e-8, 1e-7, 1e-6]) out.push(b + d);
    for (let i = 0; i + 1 < keys.length; i++) {
      const [b0] = keys[i], [b1] = keys[i + 1];
      for (let j = 1; j < 50; j++) out.push(b0 + ((b1 - b0) * j) / 50);
    }
    return out;
  }

  for (const smooth of [true, false, undefined]) {
    it(`fixed lanes: toBe at every sampled beat (lane default ${smooth === undefined ? 'omitted' : smooth ? 'smooth' : 'linear'})`, () => {
      let n = 0;
      for (const keys of LANES) {
        for (const b of beatsFor(keys)) {
          const was = smooth === undefined ? oldSampleKeys(keys, b) : oldSampleKeys(keys, b, smooth);
          const now = smooth === undefined ? sampleKeys(keys, b) : sampleKeys(keys, b, smooth);
          if (!Object.is(now, was)) expect({ keys, b, now }).toEqual({ keys, b, now: was });
          n++;
        }
      }
      expect(n).toBeGreaterThan(20000);
      expect(sampleKeys([], 1, smooth)).toBe(oldSampleKeys([], 1, smooth));
      expect(sampleKeys(undefined, 1, smooth)).toBe(oldSampleKeys(undefined, 1, smooth));
    });
  }

  it('random lanes of every old mode, with cuts, 0.001-beat steps and 1e-7-beat segments', () => {
    let seed = 1234567;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const modes = [undefined, 'linear', 'smooth', 'stepped', 'easein', 'easeout'];
    let n = 0;
    for (let trial = 0; trial < 80; trial++) {
      const keys: KfPoint[] = [];
      let b = rnd() * 4 - 2;
      const len = 1 + Math.floor(rnd() * 14);
      for (let i = 0; i < len; i++) {
        const r = rnd();
        b = r < 0.12 ? b : r < 0.2 ? b + 1e-7 : r < 0.3 ? Math.round((b + 0.001) * 1000) / 1000 : b + rnd() * 3;
        const m = modes[Math.floor(rnd() * modes.length)];
        const v = rnd();
        keys.push(m ? [b, v, m] : [b, v]);
      }
      const smooth = rnd() < 0.5;
      for (const x of beatsFor(keys)) {
        const was = oldSampleKeys(keys, x, smooth);
        const now = sampleKeys(keys, x, smooth);
        if (!Object.is(now, was)) expect({ trial, keys, x, now }).toEqual({ trial, keys, x, now: was });
        n++;
      }
    }
    expect(n).toBeGreaterThan(300000);
  });

  it('(the check itself) tells a bend from the straight line 0.22.9 would have played', () => {
    const keys: KfPoint[] = [[0, 0, 'bend:0.350'], [4, 1]];
    expect(sampleKeys(keys, 1)).not.toBe(oldSampleKeys(keys, 1));
    expect(oldSampleKeys(keys, 1)).toBe(0.25);
  });
});

describe('easeUnit / easeSlope — the curve playback and the export model share', () => {
  it('a bend of ±1 IS ease-out / ease-in, bit for bit, value and slope', () => {
    for (const u of U_GRID) {
      expect(easeUnit('bend', 1, u)).toBe(easeUnit('easeout', 0, u));
      expect(easeUnit('bend', -1, u)).toBe(easeUnit('easein', 0, u));
      // and the old modes are exactly the expressions 0.22.9 sampled with
      expect(easeUnit('smooth', 0, u)).toBe(u * u * (3 - 2 * u));
      expect(easeUnit('easein', 0, u)).toBe(u * u * u);
      expect(easeUnit('easeout', 0, u)).toBe(1 - Math.pow(1 - u, 3));
      expect(easeUnit('linear', 0, u)).toBe(u);
      expect(easeUnit('stepped', 0, u)).toBe(u);
      expect(easeUnit('bend', 0, u)).toBe(u);
    }
    expect(easeSlope('bend', 1)).toEqual(easeSlope('easeout', 0));
    expect(easeSlope('bend', -1)).toEqual(easeSlope('easein', 0));
    // the τ of the other modes is ignored
    for (const m of ALL_MODES.filter((x) => x !== 'bend')) {
      expect(easeSlope(m, 0.5)).toEqual(easeSlope(m, 0));
      for (const u of [0.1, 0.5, 0.9]) expect(easeUnit(m, 0.5, u)).toBe(easeUnit(m, 0, u));
    }
  });

  it('every canonical bend starts at 0, ends at 1, never runs backwards and is never steeper than 3', () => {
    for (const tau of TAU_GRID) {
      if (!Object.is(easeUnit('bend', tau, 0), 0) || easeUnit('bend', tau, 1) !== 1) {
        expect({ tau, p0: easeUnit('bend', tau, 0), p1: easeUnit('bend', tau, 1) }).toEqual({ tau, p0: 0, p1: 1 });
      }
      const [q2, q1, q0] = easeSlope('bend', tau);
      let prev = -Infinity;
      for (let i = 0; i <= 2000; i++) {
        const u = i / 2000;
        const p = easeUnit('bend', tau, u);
        if (!(p >= prev)) expect({ tau, u, p }).toEqual({ tau, u, p: prev });
        prev = p;
        const s = q2 * u * u + q1 * u + q0;
        if (!(s >= -1e-15 && s <= 3 + 1e-15)) expect({ tau, u, s }).toEqual({ tau, u, s: 'within 0…3' });
      }
    }
    // the bound is reached: a full bend leaves (or arrives) at slope 3
    expect(easeSlope('bend', 1)[2]).toBe(3);
    const [a2, a1, a0] = easeSlope('bend', -1);
    expect(a2 + a1 + a0).toBe(3);
  });

  it('easeSlope is the derivative of easeUnit, for every mode and curvature (central differences within 1e-7)', () => {
    const h = 1e-5;
    const taus = [...Array.from({ length: 41 }, (_, i) => (i - 20) / 20), 0.001, -0.001, 0.0005, -0.0005, 0.35, -0.8];
    let worst = 0;
    for (const mode of ALL_MODES) {
      for (const tau of mode === 'bend' ? taus : [0, 0.5, -0.5]) {
        const [q2, q1, q0] = easeSlope(mode, tau);
        for (let i = 1; i < 200; i++) {
          const u = i / 200;
          const fd = (easeUnit(mode, tau, u + h) - easeUnit(mode, tau, u - h)) / (2 * h);
          const d = Math.abs(fd - (q2 * u * u + q1 * u + q0));
          if (d > worst) worst = d;
          if (!(d <= 1e-7)) expect({ mode, tau, u, d }).toEqual({ mode, tau, u, d: '1e-7 at most' });
        }
      }
    }
    expect(worst).toBeLessThan(1e-7);
  });

  it('played backwards a bend is the opposite bend: 1 − P_τ(1 − u) = P_−τ(u)', () => {
    let worst = 0;
    for (const tau of TAU_GRID) {
      for (const u of U_GRID) {
        const d = Math.abs((1 - easeUnit('bend', tau, 1 - u)) - easeUnit('bend', -tau, u));
        if (d > worst) worst = d;
      }
    }
    expect(worst).toBeLessThanOrEqual(1e-15);
  });
});

// ---------- the mode registry [0.25.0] ----------

describe('segmentValueAt — sampleKeys\' per-segment arithmetic, on its own [0.25.0]', () => {
  /** sampleKeys as efcc896 (0.24.2) shipped it, the segment arithmetic inline — frozen, so the split is proven, not assumed. */
  function efcSampleKeys(keys: KfPoint[], b: number, smooth = true): number {
    if (!keys.length) return 0;
    if (b <= keys[0][0]) return keys[0][1];
    for (let i = 1; i < keys.length; i++) {
      if (b <= keys[i][0]) {
        const k0 = keys[i - 1];
        const [b1, v1] = keys[i];
        const [b0, v0] = k0;
        const m = k0[2] || (smooth !== false ? 'smooth' : 'linear');
        if (m === 'stepped') return v0;
        let t = (b - b0) / Math.max(1e-6, b1 - b0);
        if (m === 'smooth') t = t * t * (3 - 2 * t); else if (m === 'easein') t = t * t * t; else if (m === 'easeout') t = 1 - Math.pow(1 - t, 3);
        else { const tau = bendTau(m); if (!Number.isNaN(tau)) t = easeUnit('bend', tau, t); }
        return v0 + (v1 - v0) * t;
      }
    }
    return keys[keys.length - 1][1];
  }

  it('is Object.is to what sampleKeys gives for the pair — today\'s and efcc896\'s — for every mode (the bendTau TABLE and more), both lane defaults', () => {
    const modes: unknown[] = [
      undefined, 'linear', 'smooth', 'stepped', 'easein', 'easeout', 'bend:0.35', 'bend:-0.8', 'bend:0.12345678', 'bend:1', 'bend:-1', 'bend:1.5',
      'bend:-7', 'bend:0.0003', 'bend:0.0005', 'bend:abc', 'bend:', 'BEND:0.5', 'nonsense', '', 0.35, null, 'constructor', '__proto__',
    ];
    // a 4-beat segment, a 1e-3 one (Cole's cut) and one under the 1e-6 divisor floor
    const spans: [number, number][] = [[3, 7], [8, 8.001], [5, 5 + 1e-7]];
    let n = 0;
    for (const smooth of [true, false]) {
      for (const m of modes) {
        for (const [b0, b1] of spans) {
          const k0 = (m === undefined ? [b0, 0.2] : [b0, 0.2, m]) as unknown as KfPoint, k1: KfPoint = [b1, 0.9, 'easein'];
          for (const u of U_GRID) {
            const b = b0 + (b1 - b0) * u;
            if (!(b > b0)) continue;                                        // sampleKeys holds the first value at or before k0
            const want = efcSampleKeys([k0, k1], b, smooth), got = segmentValueAt(k0, k1, b, smooth), now = sampleKeys([k0, k1], b, smooth);
            if (!Object.is(got, want) || !Object.is(now, want)) expect({ m, b0, b1, u, got, now }).toEqual({ m, b0, b1, u, got: want, now: want });
            n++;
          }
        }
      }
    }
    expect(n).toBeGreaterThan(2 * 24 * 3 * 1000);
  });

  it('the evaluator version is eval.3: the EASE kind is new, the registry moved no bit of the corpus above', () => {
    expect(EVALUATOR_VERSION).toBe('strukture.eval.3');
  });
});
