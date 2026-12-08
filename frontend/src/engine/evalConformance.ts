/**
 * The strukture.eval.3 conformance fixture [0.41.0] — `scripts/notch/eval3_conformance.json`, StruKture's own answers
 * for every evaluator that plays its lanes elsewhere: the Notch helper (scripts/notch/stk_eval.py), the TouchDesigner
 * kit (touchdesigner/Struks_TD_kit/kit/stk_core.py), the pretend Unreal (scripts/unreal_bridge_fake.py) and the
 * StruKture Link plugin for Unreal Engine. Every number in it comes from this engine's real exports
 * (parameterEvaluation.ts, tempoMap.ts): a port that agrees with it plays a lane exactly as StruKture does.
 *
 * Pure, and imported by tests only: evalConformance.test.ts writes the file (STRUKTURE_WRITE_FIXTURES=1) and checks it
 * still is what the engine plays; evalConformance.ports.test.ts runs every port against it.
 */
import {
  BEND_MIN, EASE_MAX, EVALUATOR_VERSION, MIN_SEGMENT_BEATS, applyMoods, bendTau, canonicalMode, easeSlopes, evaluateScalar,
  exactModeString, modeWritable, moodKeyOf, sampleKeys, segmentMode, segmentValueAt, type EvalMood, type MoodIdentity,
} from './parameterEvaluation';
import { secondsToBeat, type TempoRange } from './tempoMap';
import type { KfPoint } from './state';

/** A key with no third element at all (not even undefined): `[beat, value]`. */
const ABSENT: unique symbol = Symbol('absent');

/**
 * The mode corpus: every named mode, the names it is easy to misspell, bends JavaScript's Number() reads in surprising
 * ways (hex, binary, octal, blanks it trims and the ones it does not), malformed bends, eases in and out of the box,
 * malformed eases, and the non-string values a hand-edited project can hold.
 */
export const MODE_CORPUS: readonly unknown[] = Object.freeze([
  // named
  'linear', 'smooth', 'stepped', 'easein', 'easeout',
  // not names
  'Linear', 'SMOOTH', 'step', 'steps', 'cut', 'hold', 'bend', 'ease', 'smooth:x', 'stepped:1', 'linear ', ' linear', 'nonsense',
  'constructor', '__proto__', 'toString', 'hasOwnProperty',
  // bends
  'bend:0.35', 'bend:-0.8', 'bend:0.12349999', 'bend:0.123', 'bend:1', 'bend:-1', 'bend:1.5', 'bend:-7', 'bend:0.9996', 'bend:0.0005',
  'bend:-0.0005', 'bend:+.5', 'bend:5.', 'bend:.5e0', 'bend:1e-1', 'bend:08',
  // under BEND_MIN
  'bend:0.0004999', 'bend:0.0003', 'bend:0', 'bend:-0', 'bend:',
  // what Number() reads: radix integers, and the blanks it trims (and two it does not: U+200B, U+180E, U+0085)
  'bend:0x1', 'bend:0X1', 'bend:0b1', 'bend:0o7', 'bend:0x0', 'bend:-0x1', 'bend:0x',
  'bend: 0.3', 'bend:\t0.3', 'bend:0.3\n', 'bend: 0.3', 'bend:﻿0.5', 'bend:　0.3', 'bend: 0.3', 'bend:​0.3',
  'bend:᠎0.3', 'bend:\u00850.3',
  // malformed bends
  'bend:abc', 'bend:NaN', 'bend:nan', 'bend:inf', 'bend:Infinity', 'bend:-Infinity', 'bend:1e400', 'bend:1_0', 'bend:0_5',
  'bend:٠.٣', 'bend:０.５', 'bend:1,5', 'bend:1.2.3', 'bend:.', 'bend:e5', 'BEND:0.5', ' bend:0.3',
  // eases
  'ease:1,2', 'ease:0,0', 'ease:3,3', 'ease:1,1', 'ease:0.3,2.7', 'ease:2.5,0.25', 'ease:1.2345678,0.5', 'ease:+1,2', 'ease:.5,2.',
  'ease:1E0,2', 'ease:1e-7,2.5', 'ease:-0,1',
  // eases the clamp moves
  'ease:7,-2', 'ease:3.5,1.2', 'ease:-1,4', 'ease:1e999,1', 'ease:-1e999,1', 'ease:3.0004,-0.0004',
  // malformed eases
  'ease:', 'ease:1,', 'ease:,1', 'ease:a,b', 'ease:1,2,3', 'ease:NaN,1', 'ease:Infinity,1', 'ease: 1,2', 'ease:1, 2', 'ease:1,2 ',
  'ease:1,2\n', 'ease:2\n,1', 'ease:1_0,2', 'ease:0x1,2', 'ease:1,٢', 'ease:1,２', 'ease:1;2',
  // not strings
  ABSENT, null, '', 0, 1, 0.35, true, false, [], {},
]);

const KEY_BEAT = 2;
const KEY_VALUE = 0.2;
const K1: KfPoint = [3.5, 0.9];
const U = [0, 1e-9, 0.1, 0.25, 0.37, 0.5, 0.6, 0.9, 0.999, 1];

const keyOf = (mode: unknown): KfPoint => (mode === ABSENT ? [KEY_BEAT, KEY_VALUE] : [KEY_BEAT, KEY_VALUE, mode] as unknown as KfPoint);
const modeOf = (key: KfPoint): unknown => (key.length > 2 ? key[2] : undefined);
const nullIfNaN = (x: number): number | null => (Number.isNaN(x) ? null : x);
const range = (from: number, to: number, step: number): number[] => {
  const out: number[] = [];
  for (let i = 0; from + i * step <= to + 1e-12; i++) out.push(from + i * step);
  return out;
};

/** mulberry32 — a small seeded generator, so the `mixed-modes` lane is the same lane on every run. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 60 keys: steps from STEPS, values to 3 decimals, modes from MODES, a 15 % chance of a cut (a second key on the beat). */
function mixedModes(): KfPoint[] {
  const rnd = mulberry32(7);
  const STEPS = [0.001, 0.009, 0.06, 0.25, 0.5, 1, 2, 4];
  const MODES = ['linear', 'smooth', 'stepped', 'easein', 'easeout', 'bend:0.12349999', 'bend:-0.6', 'ease:0.3,2.7', 'ease:3,3'];
  const pick = <T,>(xs: readonly T[]) => xs[Math.min(xs.length - 1, Math.floor(rnd() * xs.length))];
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  const keys: KfPoint[] = [];
  let b = 0;
  for (let i = 0; i < 60; i++) {
    b += pick(STEPS);
    keys.push([r3(b), r3(rnd()), pick(MODES)]);
    if (rnd() < 0.15) keys.push([r3(b), r3(rnd()), pick(MODES)]);
  }
  return keys;
}

export interface ConformanceModeEntry {
  key: unknown[];
  tau: number | null;
  slopes: [number, number] | null;
  canonical: string | null;
  writable: boolean;
  smooth: { plays: string; exact: string; v: number[] };
  linear: { plays: string; exact: string; v: number[] };
}
export interface ConformanceLane { name: string; smooth: boolean; sorted: boolean; keys: unknown[][]; b: number[]; v: number[] }
export interface ConformanceTiming { name: string; beatDur: number; tempoMap: TempoRange[] | null; s: number[]; beat: number[] }
export interface ConformanceMoodKey { lane: MoodIdentity; key: string }
export interface ConformanceMoods { name: string; key: string; moods: EvalMood[]; in: number[]; out: number[] }
export interface ConformanceTrack {
  name: string;
  track: { id: string; name: string; smooth: boolean; keys: unknown[][] };
  timing: { beatDur: number; tempoMap: TempoRange[] | null };
  moods: EvalMood[];
  constant: number | null;
  s: number[];
  v: number[];
}
export interface EvalConformance {
  format: string;
  evaluatorVersion: string;
  generatedBy: string;
  constants: { MIN_SEGMENT_BEATS: number; BEND_MIN: number; EASE_MAX: number };
  tolerance: number;
  segment: { k1: KfPoint; u: number[]; b: number[] };
  modes: ConformanceModeEntry[];
  lanes: ConformanceLane[];
  timing: ConformanceTiming[];
  moodKeys: ConformanceMoodKey[];
  moods: ConformanceMoods[];
  tracks: ConformanceTrack[];
}

const sortedKeys = (keys: readonly KfPoint[]) => keys.every((k, i) => i === 0 || k[0] >= keys[i - 1][0]);

/** The fixture, every answer from the engine's own exports. */
export function buildEvalConformance(): EvalConformance {
  const b = U.map((u) => KEY_BEAT + u * (K1[0] - KEY_BEAT));
  const modes: ConformanceModeEntry[] = MODE_CORPUS.map((mode) => {
    const key = keyOf(mode);
    const m = modeOf(key);
    const side = (smooth: boolean) => ({
      plays: segmentMode(key, smooth),
      exact: exactModeString(key, smooth),
      v: b.map((x) => segmentValueAt(key, K1, x, smooth)),
    });
    const slopes = easeSlopes(m);
    return {
      key: key as unknown[], tau: nullIfNaN(bendTau(m)), slopes: slopes ? [slopes[0], slopes[1]] : null, canonical: canonicalMode(m),
      writable: modeWritable(m), smooth: side(true), linear: side(false),
    };
  });

  const mixed = mixedModes();
  const lane = (name: string, keys: KfPoint[], at: number[], smooth = true): ConformanceLane =>
    ({ name, smooth, sorted: sortedKeys(keys), keys: keys as unknown[][], b: at, v: at.map((x) => sampleKeys(keys, x, smooth)) });
  const modeless: KfPoint[] = [[0, 0], [1, 1], [3, 0.5]];
  const rawModes = [[0, 0, 'bend:0x1'], [1, 1, 'smooth:x'], [2, 0, null], [3, 1, []], [4, 0, 'ease:1,2\n'], [5, 1]] as unknown as KfPoint[];
  const lastMixed = mixed[mixed.length - 1][0];
  const mixedAt = [
    ...Array.from({ length: 300 }, (_, i) => -1 + ((lastMixed + 2) * i) / 299),
    ...mixed.flatMap((k) => [k[0], k[0] - 1e-7, k[0] + 1e-7]),
  ];
  const lanes: ConformanceLane[] = [
    lane('steps-and-cuts', [[0, 0, 'stepped'], [4, 1, 'linear'], [4, 0.2, 'linear'], [8, 0]], [-1, 0, 2, 4, 4 + 1e-9, 4.000001, 6, 8, 9]),
    lane('modeless-smooth', modeless, range(0, 3.5, 0.125)),
    lane('modeless-linear', modeless, range(0, 3.5, 0.125), false),
    lane('mixed-modes', mixed, mixedAt),
    lane('tiny-segment', [[0, 0, 'linear'], [1, 0.5, 'smooth'], [1.0000005, 1, 'linear'], [2, 0]], [1, 1.0000002, 1.0000005, 1.5]),
    lane('unsorted', [[0, 0, 'linear'], [4, 1, 'linear'], [2, 0.5, 'smooth'], [6, 0]], [1, 2, 3, 4, 5, 7], false),
    lane('single', [[3, 0.7, 'bend:0.5']], [0, 3, 10]),
    lane('empty', [], [0, 5]),
    lane('raw-modes', rawModes, range(0, 5.5, 0.25), true),
    lane('raw-modes', rawModes, range(0, 5.5, 0.25), false),
  ];

  const MAP: TempoRange[] = [{ start: 0, bpm: 120 }, { start: 3.3, bpm: 90 }, { start: 7.1, bpm: 140 }];
  const timing = (name: string, beatDur: number, tempoMap: TempoRange[] | null, s: number[]): ConformanceTiming =>
    ({ name, beatDur, tempoMap, s, beat: s.map((x) => secondsToBeat({ beatDur, tempoMap: tempoMap ?? undefined }, x)) });
  const timings = [
    timing('one-tempo', 0.4665629860031104, null, [-1, 0, 0.5, 88.23, 245.3]),
    timing('tempo-map', 0.5, MAP, [-0.5, 0, 1.2, 3.2999999, 3.3, 5, 7.1, 9.9, 300]),
  ];

  const moodLanes: MoodIdentity[] = [
    { id: 'kt1', name: '' }, { id: 'kt2', name: '  Wash  ' }, { id: 'kt3', name: 'SM_Cube8 › Location Z [0..300]' },
    { id: 'kt4', name: 'Light', moodKey: 'name:old light' }, { id: 'kt5', name: ' Étoile　' }, { id: 'kt6', name: '   ' },
  ];
  const moodKeys = moodLanes.map((l) => ({ lane: l, key: moodKeyOf(l) }));

  const WASH = 'name:wash';
  const A: EvalMood[] = [{ weight: 0.4, mods: { [WASH]: { gain: 1.5, offset: -0.1, invert: false } } }];
  const B: EvalMood[] = [
    { weight: 1, mods: { [WASH]: { gain: 2, offset: 0, invert: false } } },
    { weight: 0.3, mods: { [WASH]: { gain: 1, offset: 0.2, invert: true } } },
  ];
  const C: EvalMood[] = [
    { weight: 0, mods: { [WASH]: { gain: 3, offset: 0.5, invert: false } } },
    { weight: 1, mods: { 'name:other': { gain: 0, offset: 1, invert: false } } },
    { weight: 1.7, mods: { [WASH]: { gain: 0.5, offset: 0.5, invert: true } } },
  ];
  const IN = [0, 0.1, 0.3, 0.5, 0.7, 0.9, 1];
  const moods = ([['A', A], ['B', B], ['C', C]] as const).map(([name, list]) =>
    ({ name, key: WASH, moods: list as EvalMood[], in: IN, out: IN.map((v) => applyMoods(WASH, v, list)) }));

  const S = Array.from({ length: 33 }, (_, i) => Number((i * 0.37).toFixed(2)));
  const track = (name: string, keys: KfPoint[], list: EvalMood[], constant: number | null): ConformanceTrack => {
    const tr = { id: 'kt20', name: 'Wash', smooth: true, keys };
    const t = { beatDur: 0.5, tempoMap: MAP };
    return {
      name, track: { ...tr, keys: keys as unknown[][] }, timing: t, moods: list, constant, s: S,
      v: S.map((x) => evaluateScalar(tr, t, list, x, constant ?? undefined)),
    };
  };
  const tracks = [
    track('mixed-on-the-map-with-A', mixed.slice(0, 20), A, null),
    track('keyless-constant-with-B', [], B, 0.4),
    track('keyless-with-A', [], A, null),
  ];

  return {
    format: 'strukture.eval.3 conformance 1',
    evaluatorVersion: EVALUATOR_VERSION,
    generatedBy: 'frontend/src/engine/evalConformance.test.ts (STRUKTURE_WRITE_FIXTURES=1)',
    constants: { MIN_SEGMENT_BEATS, BEND_MIN, EASE_MAX },
    tolerance: 1e-12,
    segment: { k1: K1, u: U, b },
    modes, lanes, timing: timings, moodKeys, moods, tracks,
  };
}

/** The top-level keys that hold a list of cases: one case a line. */
const CASE_LISTS = new Set(['modes', 'lanes', 'timing', 'moodKeys', 'moods', 'tracks']);

/** Every UTF-16 unit from U+007F up as `\uXXXX`: the file is ASCII, so any port's reader takes it as it is. */
const ascii = (s: string) => s.replace(/[\u007f-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** The file's text: ASCII, LF, one top-level key a line and one case a line, a final newline. */
export function serializeConformance(x: EvalConformance): string {
  const entries = Object.entries(x);
  const lines = ['{'];
  entries.forEach(([k, v], i) => {
    const comma = i < entries.length - 1 ? ',' : '';
    if (Array.isArray(v) && CASE_LISTS.has(k)) {
      lines.push(`${JSON.stringify(k)}: [`);
      v.forEach((c, j) => lines.push(`${JSON.stringify(c)}${j < v.length - 1 ? ',' : ''}`));
      lines.push(`]${comma}`);
    } else {
      lines.push(`${JSON.stringify(k)}: ${JSON.stringify(v)}${comma}`);
    }
  });
  lines.push('}');
  return `${ascii(lines.join('\n'))}\n`;
}
