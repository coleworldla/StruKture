/**
 * The baker's proof reads playback by a binary search [0.25.0].
 *
 * verifyLaneModel holds the lane's model against playback at five moments of every piece. Playback's own evaluator
 * (evaluateScalar → sampleKeys) finds a moment's segment by scanning from the first key, so the proof was O(pieces × keys):
 * about 10 s on a 50k-key lane, minutes on 200k — the bake of a dense lane was mostly spent proving it. The proof now
 * reads playback through evaluateScalarSorted (a binary search for the segment), 'sorted' by default. That is sound only
 * because buildLaneModel has just refused keys out of time order or not finite, and on sorted keys the two samplers are
 * Object.is-equal (sampleKeysSorted.test). What is held here:
 *  - 'sorted' and 'scan' give Object.is-equal samples and maxDifference, and the same refusal word for word, on the
 *    baker's own fixtures (models as built and models broken by hand) and on 1,000 seeded lanes — stacks of 2–3 keys on
 *    one beat, every mode including ones that are no mode, mood stacks (inverted, clamping, a fader down), tempo maps;
 *  - bakeLane and bakeChoiceLane are what efcc896 (0.24.2) baked, number for number: the expectations below were taken
 *    from efcc896's own baker (FREEZE_PRINT=1 prints them from whichever tree runs this file);
 *  - the proof no longer dominates a big bake: 50k keys proven in well under a second, 200k keys baked in under 2 s.
 */
import { describe, expect, it } from 'vitest';
import { bakeChoiceLane, bakeLane, BakeError, buildLaneModel, float32, verifyLaneModel, type BakeOptions, type LaneModel, type LanePiece } from './lightactBake';
import { EVALUATOR_VERSION, moodKeyOf, type EvalMood, type EvalSnapshot, type EvalTiming, type EvalTrack } from './parameterEvaluation';
import type { KfPoint } from './state';
import bakeGolden from './__fixtures__/lightact-bake.golden.json';

const D = float32(109.56666564941406);
const lane = (keys: KfPoint[], o: Partial<EvalTrack> = {}): EvalTrack => ({ id: 'a', name: 'block_a_opacity', smooth: true, keys, ...o });
const snap = (tr: EvalTrack, o: Partial<EvalSnapshot> = {}): EvalSnapshot => ({
  evaluatorVersion: EVALUATOR_VERSION, songId: 's', songTitle: 'Song', durationSeconds: D, timing: { beatDur: 1 / 3 }, tracks: [tr], groups: [], moods: [], capturedAt: '', ...o,
});

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** What a call gave: its value, or its refusal — the error's class, code, exact words, lane and time. */
type Outcome = { ok: unknown } | { refused: { name: string; code?: string; message: string; trackId?: string; atSeconds?: number } };
function attempt(fn: () => unknown): Outcome {
  try { return { ok: fn() }; } catch (e) {
    const x = e as BakeError;
    return { refused: { name: x instanceof BakeError ? 'BakeError' : (x as Error).name, code: x.code, message: x.message, trackId: x.trackId, atSeconds: x.atSeconds } };
  }
}

/** Object.is on every number (a NaN is a NaN, -0 is not 0), walked through arrays and plain objects; the first difference named. */
function differ(a: unknown, b: unknown, path = ''): string | null {
  if (typeof a === 'number' || typeof b === 'number') return Object.is(a, b) ? null : `${path}: ${String(a)} vs ${String(b)}`;
  if (a === b) return null;
  if (a == null || b == null || typeof a !== 'object' || typeof b !== 'object') return `${path}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`;
  if (Array.isArray(a) !== Array.isArray(b)) return `${path}: an array and not`;
  const ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
  if (ka.join() !== kb.join()) return `${path}: keys ${ka.join()} vs ${kb.join()}`;
  for (const k of ka) { const d = differ((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`); if (d) return d; }
  return null;
}

/**
 * A 64-bit fingerprint of a value, every number by its shortest round-trip spelling (so equal fingerprints mean equal
 * bits, -0 and NaN included), object keys in order — what "number for number" is pinned by without pasting 10k keys.
 */
function fingerprint(x: unknown): string {
  let h1 = 0x811c9dc5, h2 = 0x9e3779b9;
  const eat = (s: string) => { for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 0x01000193); h2 = Math.imul(h2 ^ c, 0x5bd1e995); h2 ^= h2 >>> 15; } };
  const walk = (v: unknown): void => {
    if (typeof v === 'number') eat(Object.is(v, -0) ? '-0' : String(v));
    else if (typeof v === 'string') eat(JSON.stringify(v));
    else if (v === undefined) eat('u');
    else if (v === null) eat('n');
    else if (typeof v === 'boolean') eat(v ? 't' : 'f');
    else if (Array.isArray(v)) { eat('['); for (const y of v) { walk(y); eat(','); } eat(']'); }
    else { eat('{'); for (const k of Object.keys(v as object).sort()) { eat(JSON.stringify(k)); eat(':'); walk((v as Record<string, unknown>)[k]); eat(','); } eat('}'); }
  };
  walk(x);
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

// ---------- the baker's fixtures (lightactBake.test.ts), as bakes ----------

const BAKE: BakeOptions = { durationSeconds: D, errorTarget: 1e-4 };
const TEMPO3: EvalTiming = { beatDur: 1 / 3, tempoMap: [{ start: 0, bpm: 180 }, { start: 7.25, bpm: 96, anchor: 7.3 }, { start: 31.5, bpm: 174.5 }] };
const MOODS2: EvalMood[] = [{ weight: 0.7, mods: { 'name:block_a_opacity': { gain: 1.8, offset: -0.3, invert: false } } }, { weight: 0.4, mods: { 'name:block_a_opacity': { gain: 1, offset: 0, invert: true } } }];
const MOODS3: EvalMood[] = [
  { weight: 0.6, mods: { 'name:block_a_opacity': { gain: 2.2, offset: -0.4, invert: false } } },
  { weight: 1, mods: { 'name:block_a_opacity': { gain: 1.5, offset: 0.1, invert: true } } },
  { weight: 0.5, mods: { 'name:block_a_opacity': { gain: 0, offset: 0.3, invert: false } } },
];
const D2 = float32(169.6999969482422);
const TIMING2: EvalTiming = { beatDur: 60 / 94.7, tempoMap: [{ start: 0, bpm: 139.78, anchor: 14.9 }, { start: 129.43333333333334, bpm: 93.46, anchor: 129.43333333333334 }, { start: 143.76666666666668, bpm: 139.86, anchor: 143.76666666666668 }] };
const cuts: KfPoint[] = [[0, 0], [137.212, 1]];
for (let b = 319.026; b < 324; b += 0.5) cuts.push([b, 0], [Math.round((b + 0.001) * 1000) / 1000, 1]);
cuts.push([352.213, 0], [352.214, 1], [360, 0.4]);
const Dh = float32(124.76667022705078);
const bent = (tau: number): KfPoint[] => [[0, 0.1, `bend:${tau}`], [24, 0.95, `bend:${-tau}`], [48, 0.05, `bend:${tau}`], [96, 0.9, `bend:${-tau}`], [140, 0.02, 'linear'], [200, 0.6]];
const noMode = (m: unknown): KfPoint[] => ([[0, 0.1], [20, 0.9], [45, 0.2], [80, 0.75], [120, 0.3]] as KfPoint[]).map((k, i, all) => (i < all.length - 1 ? ([k[0], k[1], m] as unknown as KfPoint) : k));
const golden = bakeGolden.lane;

interface Fixture { name: string; s: EvalSnapshot; o: BakeOptions }
const FIXTURES: Fixture[] = [
  { name: 'every easing, a tempo map, mood kinks', s: snap(lane([[2, 0.1], [14, 0.95, 'stepped'], [20, 0.95, 'easeout'], [31, 0.2, 'linear'], [60, 0.7, 'easein'], [140, 0.05], [250, 0.6]]), { timing: TEMPO3, moods: MOODS2 }), o: BAKE },
  { name: 'cuts, eases, a tempo change, a mood', s: snap(lane([[0, 0.001], [6, 0.999], [6.129, 0.001], [24, 0.5, 'easeout'], [24.129, 0.999, 'easein'], [96, 0.25, 'linear'], [180, 0.75], [318, 0.001]]), { timing: { beatDur: 1 / 3, tempoMap: [{ start: 0, bpm: 180 }, { start: 40, bpm: 176 }] }, moods: [{ weight: 0.5, mods: { 'name:block_a_opacity': { gain: 1.6, offset: -0.2, invert: false } } }] }), o: BAKE },
  { name: 'the reference baker\'s smoothstep lane', s: snap(lane(golden.keys as KfPoint[]), { timing: { beatDur: 1 / golden.beats_per_second }, durationSeconds: golden.duration_seconds }), o: { durationSeconds: golden.duration_seconds, errorTarget: golden.tolerance * 2 } },
  { name: 'STEPPED jumps', s: snap(lane([[0, 0.2, 'stepped'], [12, 0.9, 'stepped'], [24, 0.35, 'stepped'], [36, 0.35, 'stepped'], [48, 1, 'stepped'], [60, 0]])), o: BAKE },
  { name: 'four keys on one beat', s: snap(lane([[200, 0.1], [208.749, 0.108], [208.814, 0.174], [208.814, 0.116], [208.814, 0.116], [208.814, 0], [209.314, 1], [230, 0.4]]), { timing: { beatDur: 60 / 144 } }), o: BAKE },
  { name: 'a second key on the beat of a jump', s: snap(lane([[0, 1, 'stepped'], [15.435, 1, 'stepped'], [15.56, 0, 'stepped'], [16, 1, 'stepped'], [16, 1, 'stepped'], [51.5, 0, 'stepped'], [51.5, 0], [60, 0.4]]), { timing: { beatDur: 0.4332129963898917 }, durationSeconds: Dh }), o: { durationSeconds: Dh, errorTarget: 1e-4 } },
  { name: 'a cut drawn key-on-key', s: snap(lane([[170, 0.5], [177.585, 0.5], [177.835, 0], [178.212, 0.575], [178.212, 1], [190, 1], [200, 0.2]])), o: BAKE },
  { name: 'steps among eases, tempo and moods, a 20 ms ramp', s: snap(lane([[2, 0.1], [14, 0.95, 'stepped'], [20, 0.3, 'easeout'], [31, 0.2, 'stepped'], [60, 0.7, 'easein'], [140, 0.05]]), { timing: TEMPO3, moods: [MOODS2[0]] }), o: { ...BAKE, stepRampSeconds: 0.02 } },
  { name: 'bends ±0.35', s: snap(lane(bent(0.35))), o: BAKE },
  { name: 'bends ±0.0005, a hair off straight', s: snap(lane(bent(0.0005))), o: BAKE },
  { name: 'a bend across four tempo changes', s: snap(lane([[2, 0.05, 'bend:0.55'], [40, 0.95, 'bend:-0.8'], [70, 0.1, 'bend:0.0007'], [100, 0.85]]), { timing: { beatDur: 0.5, tempoMap: [{ start: 0, bpm: 120 }, { start: 4.1, bpm: 87.5, anchor: 4.1 }, { start: 6.35, bpm: 176 }, { start: 9.02, bpm: 142.25, anchor: 2 }, { start: 13.7, bpm: 99 }] } }), o: BAKE },
  { name: 'mood kinks crossed inside bends', s: snap(lane([[0, 0.02, 'bend:0.8'], [30, 0.98, 'bend:-0.45'], [60, 0.01, 'bend:0.0006'], [90, 0.99, 'bend:-1'], [120, 0.03]]), { moods: MOODS3 }), o: BAKE },
  { name: 'modes that are no mode', s: snap(lane(noMode('bend:NaN').map((k, i) => (i === 1 ? [k[0], k[1], 'constructor'] : i === 2 ? [k[0], k[1], ''] : i === 3 ? [k[0], k[1], 'foo'] : k) as KfPoint))), o: BAKE },
  { name: 'past the layer\'s end', s: snap(lane([[0, 0.2], [300, 0.2], [400, 0.9, 'stepped'], [500, 0.1]])), o: BAKE },
  { name: 'a keyless lane on its constant', s: snap(lane([]), { groups: [{ id: 'g', label: 'cut', kind: 'float', components: [{ id: 'pc', label: '', trackId: 'a', constantValue: 0.42 }] }] }), o: BAKE },
  { name: 'cuts steeper than the time grid, eased', s: snap(lane(cuts), { timing: TIMING2, durationSeconds: D2 }), o: { durationSeconds: D2, errorTarget: 1e-4 } },
  { name: 'cuts steeper than the time grid, linear', s: snap(lane(cuts, { smooth: false }), { timing: TIMING2, durationSeconds: D2 }), o: { durationSeconds: D2, errorTarget: 1e-4 } },
  { name: 'a tight target', s: snap(lane([[0, 0], [60, 1], [120, 0.2]])), o: { ...BAKE, errorTarget: 1e-5 } },
  // refusals, word for word
  { name: 'refused: keys out of order', s: snap(lane([[8, 0.2], [4, 0.9]]), { timing: { beatDur: 1 / 3, tempoMap: [{ start: 0, bpm: 180 }, { start: 2, bpm: 90 }] } }), o: BAKE },
  { name: 'refused: a key outside 0…1', s: snap(lane([[0, 0.2], [8, 1.2]])), o: BAKE },
  { name: 'refused: more keys than the limit', s: snap(lane([[0, 0], [60, 1], [120, 0.2]])), o: { ...BAKE, errorTarget: 1e-5, maxPointsPerLane: 50 } },
  { name: 'refused: a target past float32\'s resolution — the key limit', s: snap(lane([[0, 0], [60, 1], [120, 0.2]])), o: { ...BAKE, errorTarget: 1e-9 } },
  { name: 'refused: no attempt left', s: snap(lane([[0, 0], [60, 1]])), o: { ...BAKE, maxAttempts: 0 } },
];

/** A bake as efcc896 is compared with: its refusal (code and words), or its counts, its proof and a fingerprint of all of it. */
function bakeSummary(f: Fixture): unknown {
  const r = attempt(() => bakeLane(f.s, 'a', f.o));
  if ('refused' in r) return { code: r.refused.code, message: r.refused.message };
  const b = r.ok as ReturnType<typeof bakeLane>;
  return { n: b.nativeKeyCount, samples: b.modelSamples, diff: b.modelMaxDifference, initial: b.maxErrorInitial, saved: b.maxErrorAfterOneSave, all: fingerprint(b) };
}
function choiceSummary(f: Fixture): unknown {
  return [2, 3, 21].map((count) => {
    const r = attempt(() => bakeChoiceLane(f.s, 'a', f.o.durationSeconds, count));
    return 'refused' in r ? { code: r.refused.code, message: r.refused.message } : fingerprint(r.ok);
  });
}

/**
 * efcc896's own bakes of the fixtures above — printed by this file's FREEZE_PRINT block run inside a `git archive
 * efcc896` of frontend/ (never edited by hand). The tree under test prints the same.
 */
const FROZEN: Record<string, { bake: unknown; choice: unknown }> = {
  'every easing, a tempo map, mood kinks': { bake: { n: 199, samples: 75, diff: 1.1102230246251565e-16, initial: 0.00004436849362643436, saved: 0.00004436849362643436, all: '3f601332eed97d54' }, choice: ['48d4e31cfac50f62', 'b13eca16dfeb5200', '69a5bcf7afb0c2a4'] },
  'cuts, eases, a tempo change, a mood': { bake: { n: 603, samples: 90, diff: 0, initial: 0.00004466108545519987, saved: 0.00008700636294955988, all: '33f05aa0f3285b33' }, choice: ['d41ddc37f919e9a8', '054feab7ad93c112', '7bbca5c004013926'] },
  'the reference baker\'s smoothstep lane': { bake: { n: 713, samples: 40, diff: 0, initial: 0.000044997960035875195, saved: 0.00006586990007806381, all: 'edeb9f439a88d132' }, choice: ['e0dbb2df96dd63c1', 'e011ad30a473b4bc', 'd9ba8447189bb968'] },
  'STEPPED jumps': { bake: { n: 11, samples: 38, diff: 0, initial: 2.384185793236071e-8, saved: 2.384185793236071e-8, all: '8cf0ac34e9a9efcb' }, choice: ['2467657133a2a9ad', 'f2996e7448ea8a8f', '67f6753f5ed219e5'] },
  'four keys on one beat': { bake: { n: 254, samples: 32, diff: 0, initial: 0.00004462565249996331, saved: 0.00004462565249996331, all: '236e9e3d5d8e8de3' }, choice: ['088a2874921d7894', 'a74c3f5e9785c25c', '31a5a39796928f13'] },
  'a second key on the beat of a jump': { bake: { n: 93, samples: 36, diff: 0, initial: 0.00004463378436403431, saved: 0.00004472471199222505, all: '9de1a49fa65d4326' }, choice: ['1fd27a2a3256a10d', '253975f1c0772f31', 'ed04da86068799e1'] },
  'a cut drawn key-on-key': { bake: { n: 300, samples: 37, diff: 0, initial: 0.00004462643307572012, saved: 0.000044618982495123194, all: '703bd04101261d45' }, choice: ['a08f0c4802104888', 'f17d046f086da558', 'bd2dc90afd30baac'] },
  'steps among eases, tempo and moods, a 20 ms ramp': { bake: { n: 260, samples: 64, diff: 1.3877787807814457e-17, initial: 0.00004489472804794503, saved: 0.00004482107953523995, all: '15af797f107761cf' }, choice: ['aedd8244e10c6eca', '84214ad83852b12a', '0a215c0ced046a14'] },
  'bends ±0.35': { bake: { n: 278, samples: 30, diff: 0, initial: 0.000044696358842299944, saved: 0.0000447227373095993, all: 'cd65e20041106961' }, choice: ['52e28253e8f6d196', '2066404a7d6047b6', '055423ab41bb668d'] },
  'bends ±0.0005, a hair off straight': { bake: { n: 15, samples: 30, diff: 0, initial: 0.000021658648618361198, saved: 0.00002175045189445335, all: '54c6139aa063391a' }, choice: ['1aa5819ae1ec2a75', '821707f4ded1a9b3', '76e0fe0a3e0f0f8d'] },
  'a bend across four tempo changes': { bake: { n: 188, samples: 45, diff: 0, initial: 0.00004424788096474286, saved: 0.00004419246617609618, all: '6c18b980c6db1929' }, choice: ['6194fd9214e4d494', '3f47066d0272934b', 'c95e753a9194a7e7'] },
  'mood kinks crossed inside bends': { bake: { n: 198, samples: 85, diff: 0, initial: 0.000044924868737306056, saved: 0.000044924868737306056, all: '0e989a8017e1b015' }, choice: ['a4fbaa36f7fa0746', 'd97b8f1ecd0ded67', 'e9cff338cbe55169'] },
  'modes that are no mode': { bake: { n: 101, samples: 25, diff: 0, initial: 0.00004249153471558298, saved: 0.00004252925195358248, all: 'b5490a4bcf5acb21' }, choice: ['6d4095c68d7ab868', '5c267ae19ba4b5ab', '9b6ab6fb2f179f0d'] },
  'past the layer\'s end': { bake: { n: 34, samples: 10, diff: 0, initial: 0.0000418514036875095, saved: 0.000041843965034898956, all: '1a4525aff9612c2b' }, choice: ['af706da03fdf8eaa', 'd5e8603d4a808267', 'f3ce42b28a3ef41c'] },
  'a keyless lane on its constant': { bake: { n: 2, samples: 5, diff: 0, initial: 1.3113021835042815e-8, saved: 1.3113021835042815e-8, all: '1ebda13cc522dad1' }, choice: ['b8ef3dc47f090bab', 'a501dafbb52c5fb6', 'bc87674c5a967e97'] },
  'cuts steeper than the time grid, eased': { bake: { n: 1658, samples: 135, diff: 0, initial: 0.00007898135736522828, saved: 0.00007898026965383708, all: 'a71cf0d3ab8ac52c' }, choice: ['88a34be7624422b1', '02f5e014387f5844', '61e21fd1324c75bb'] },
  'cuts steeper than the time grid, linear': { bake: { n: 206, samples: 135, diff: 0, initial: 1.961886015866554e-7, saved: 1.961886015866554e-7, all: '3175faa172c1a27e' }, choice: ['d08cbbf510bb2f84', '49aac2f7c66e3844', '83beeeefd307ba38'] },
  'a tight target': { bake: { n: 768, samples: 15, diff: 0, initial: 0.0000044827099487942945, saved: 0.000004520073861424834, all: 'a1aa09acfbfcd7ac' }, choice: ['6b56f003fe2cf93c', 'cfd07482ea492c96', '9cebf4007319b772'] },
  'refused: keys out of order': { bake: { code: 'INVALID_KEYS', message: 'block_a_opacity: its keys are not in time order (beat 4) — re-sort or re-enter them' }, choice: [{ code: 'INVALID_KEYS', message: 'block_a_opacity: its keys are not in time order (beat 4) — re-sort or re-enter them' }, { code: 'INVALID_KEYS', message: 'block_a_opacity: its keys are not in time order (beat 4) — re-sort or re-enter them' }, { code: 'INVALID_KEYS', message: 'block_a_opacity: its keys are not in time order (beat 4) — re-sort or re-enter them' }] },
  'refused: a key outside 0…1': { bake: { code: 'INVALID_KEYS', message: 'block_a_opacity: the key at beat 8 is 1.2, outside 0…1' }, choice: [{ code: 'INVALID_KEYS', message: 'block_a_opacity: the key at beat 8 is 1.2, outside 0…1' }, { code: 'INVALID_KEYS', message: 'block_a_opacity: the key at beat 8 is 1.2, outside 0…1' }, { code: 'INVALID_KEYS', message: 'block_a_opacity: the key at beat 8 is 1.2, outside 0…1' }] },
  'refused: more keys than the limit': { bake: { code: 'RESOURCE_LIMIT', message: 'block_a_opacity: more than 50 keys would be needed — raise the error target or simplify the lane' }, choice: ['6b56f003fe2cf93c', 'cfd07482ea492c96', '9cebf4007319b772'] },
  'refused: a target past float32\'s resolution — the key limit': { bake: { code: 'RESOURCE_LIMIT', message: 'block_a_opacity: more than 400000 keys would be needed — raise the error target or simplify the lane' }, choice: ['6b56f003fe2cf93c', 'cfd07482ea492c96', '9cebf4007319b772'] },
  'refused: no attempt left': { bake: { code: 'FIDELITY_LIMIT', message: 'block_a_opacity: after one native Save the error stays at Infinity, over the target 1.0e-4 — raise the error target or soften the steepest ramp' }, choice: ['0b3084edc79da055', '60f03f803f1e6c39', '0fd4bd18930df1c8'] },
};

describe('bakeLane and bakeChoiceLane are efcc896\'s, number for number', () => {
  it('on the baker\'s fixtures: every bake, choice bake and refusal', () => {
    const now = Object.fromEntries(FIXTURES.map((f) => [f.name, { bake: bakeSummary(f), choice: choiceSummary(f) }]));
    if (process.env.FREEZE_PRINT) { console.log(`[frozen] ${JSON.stringify(now)}`); return; }
    expect(Object.keys(FROZEN)).toEqual(FIXTURES.map((f) => f.name));
    for (const f of FIXTURES) expect(now[f.name], f.name).toEqual(FROZEN[f.name]);
    // the fixtures really are what their names say: refusals refuse, the rest bake
    expect(FIXTURES.filter((f) => 'code' in (FROZEN[f.name].bake as object)).map((f) => f.name)).toEqual(FIXTURES.filter((f) => f.name.startsWith('refused')).map((f) => f.name));
  });
});

// ---------- 'sorted' and 'scan' ----------

/** Both samplers on one model: the same samples and maxDifference (Object.is), or the same refusal word for word. */
function bothWays(model: LaneModel, tr: EvalTrack, timing: EvalTiming, moods: readonly EvalMood[], constant?: number): { same: string | null; refused: boolean; samples: number } {
  const sorted = attempt(() => verifyLaneModel(model, tr, timing, moods, constant, 'sorted'));
  const scan = attempt(() => verifyLaneModel(model, tr, timing, moods, constant, 'scan'));
  const byDefault = attempt(() => verifyLaneModel(model, tr, timing, moods, constant));
  const same = differ(sorted, scan) ?? differ(byDefault, sorted);
  return { same, refused: 'refused' in scan, samples: 'ok' in scan ? (scan.ok as { samples: number }).samples : 0 };
}

/** The model with one piece broken: a cubic (or held value) nudged, or a NaN put in — the proof must refuse it (or pass it) both ways alike. */
function broken(model: LaneModel, r: () => number): LaneModel {
  const at = Math.floor(r() * model.pieces.length);
  const p = model.pieces[at];
  const nudge = r() < 0.2 ? Number.NaN : (r() < 0.5 ? -1 : 1) * [2e-9, 1e-6, 1e-3, 0.3][Math.floor(r() * 4)];
  const q: LanePiece = p.kind === 'const' ? { ...p, value: p.value + nudge } : p.kind === 'ramp' ? { ...p, v1: p.v1 + nudge } : { ...p, beta: p.beta + nudge };
  return { ...model, pieces: model.pieces.map((x, i) => (i === at ? q : x)) };
}

describe('verifyLaneModel: the binary search proves what the scan proves', () => {
  it('on the baker\'s fixtures, models as built and broken by hand', () => {
    const r = rng(0x5eed);
    let compared = 0, refusals = 0;
    for (const f of FIXTURES) {
      const tr = f.s.tracks[0];
      const constant = f.s.groups[0]?.components[0]?.constantValue;
      let model: LaneModel;
      try { model = buildLaneModel(tr, f.s.timing, f.s.moods, f.o.durationSeconds, constant, f.o.stepRampSeconds); } catch { continue; }   // refused before any proof
      const built = bothWays(model, tr, f.s.timing, f.s.moods, constant);
      expect(built.same, f.name).toBeNull();
      expect(built.refused, f.name).toBe(false);
      compared++;
      for (let k = 0; k < 12; k++) {
        const b = bothWays(broken(model, r), tr, f.s.timing, f.s.moods, constant);
        expect(b.same, `${f.name}, broken ${k}`).toBeNull();
        if (b.refused) refusals++;
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(200);
    expect(refusals).toBeGreaterThan(60);                                                  // the refusals really were compared
  });

  it('on 1,000 seeded lanes: stacks of 2–3 keys, every mode and ones that are no mode, moods, tempo maps', () => {
    const MODES = [undefined, undefined, 'linear', 'smooth', 'easein', 'easeout', 'stepped', 'stepped', 'bend:0.35', 'bend:-0.8', 'bend:0.12345678', 'bend:1', 'bend:-7', 'bend:0.0004', 'bend:x', 'bend:NaN', 'bend:', 'foo', '', 'constructor', '__proto__', 'toString'];
    const LAYERS = [8, 27.399999618530273, 109.56666564941406, 124.76667022705078, 169.6999969482422];
    const seen = { lanes: 0, models: 0, modelRefused: 0, stacks: 0, keyless: 0, moods: 0, tempoMaps: 0, pastEnd: 0, brokenRefused: 0, samples: 0 };
    for (let seed = 1; seed <= 1000; seed++) {
      const r = rng(seed * 2654435761 + 0x50727f);
      const Dl = float32(LAYERS[seed % LAYERS.length]);
      const bpm = 70 + Math.floor(r() * 110);
      let timing: EvalTiming = { beatDur: 60 / bpm };
      if (r() < 0.4) {
        const starts = [0];
        for (let n = 1 + Math.floor(r() * 4); n > 0; n--) starts.push(Math.round(r() * Dl * 900) / 1000);
        const kept = [...new Set(starts)].sort((x, y) => x - y).filter((s, i, all) => i === 0 || s - all[i - 1] >= 0.01);
        timing = { beatDur: 60 / bpm, tempoMap: kept.map((start, i) => ({ start, bpm: i === 0 ? bpm : Math.round((60 + r() * 140) * 100) / 100, ...(i > 0 && r() < 0.4 ? { anchor: start } : {}) })) };
        seen.tempoMaps++;
      }
      const keys: KfPoint[] = [];
      const value = () => { const x = r(); return x < 0.2 ? 0 : x < 0.4 ? 1 : Math.round(r() * 1000) / 1000; };
      const put = (b: number) => { const m = MODES[Math.floor(r() * MODES.length)]; keys.push(m === undefined ? [b, value()] : [b, value(), m]); };
      const lastBeat = (Dl / (60 / bpm)) * (r() < 0.3 ? 1.1 : 0.3 + r() * 0.6);                // some run past the layer's end
      let beat = r() < 0.5 ? 0 : Math.round(r() * 4000) / 1000;
      if (r() >= 0.05) {
        while (beat < Math.min(lastBeat, 400)) {
          put(beat);
          if (r() < 0.3) { for (let n = 1 + Math.floor(r() * 2); n > 0; n--) put(beat); seen.stacks++; }        // 2–3 keys on one beat
          beat = Math.round((beat + [0.001, 0.001, 0.01, 0.125, 0.25, 0.5, 1, 2, 4, 8][Math.floor(r() * 10)]) * 1000) / 1000;
        }
      } else seen.keyless++;
      const tr: EvalTrack = { id: 'a', name: `sorted ${seed}`, smooth: r() < 0.5, keys };
      const moods: EvalMood[] = [];
      if (r() < 0.4) {
        for (let n = 1 + Math.floor(r() * 3); n > 0; n--) moods.push({ weight: r() < 0.15 ? 0 : r(), mods: { [moodKeyOf(tr)]: { gain: r() * 2.5, offset: r() - 0.6, invert: r() < 0.3 }, 'name:another lane': { gain: 3, offset: -1, invert: true } } });
        seen.moods++;
      }
      const constant = keys.length ? undefined : Math.round(r() * 1000) / 1000;
      seen.lanes++;
      let model: LaneModel;
      try { model = buildLaneModel(tr, timing, moods, Dl, constant); } catch { seen.modelRefused++; continue; }
      if (model.keysAfterEnd) seen.pastEnd++;
      const built = bothWays(model, tr, timing, moods, constant);
      expect(built.same, `seed ${seed}`).toBeNull();
      seen.models++;
      seen.samples += built.samples;
      const b = bothWays(broken(model, r), tr, timing, moods, constant);
      expect(b.same, `seed ${seed}, broken`).toBeNull();
      if (b.refused) seen.brokenRefused++;
    }
    // the vocabulary really was exercised
    // (seen at the time of writing: 1,000 models, 24,584 stacks, 42 keyless, 392 with moods, 378 tempo maps, 198 past the end, 744 broken models refused, 510,991 samples)
    expect(seen.models).toBeGreaterThan(900);
    expect([seen.stacks > 10_000, seen.keyless > 20, seen.moods > 300, seen.tempoMaps > 300, seen.pastEnd > 120, seen.brokenRefused > 500, seen.samples > 400_000]).toEqual([true, true, true, true, true, true, true]);
  }, 60_000);

  it('bakeLane\'s proof is the scan\'s: modelSamples and modelMaxDifference on every fixture that bakes', () => {
    for (const f of FIXTURES) {
      const r = attempt(() => bakeLane(f.s, 'a', f.o));
      if (!('ok' in r)) continue;
      const b = r.ok as ReturnType<typeof bakeLane>;
      const tr = f.s.tracks[0];
      const constant = f.s.groups[0]?.components[0]?.constantValue;
      const scan = verifyLaneModel(buildLaneModel(tr, f.s.timing, f.s.moods, f.o.durationSeconds, constant, f.o.stepRampSeconds), tr, f.s.timing, f.s.moods, constant, 'scan');
      expect([b.modelSamples, b.modelMaxDifference], f.name).toEqual([scan.samples, scan.maxDifference]);
      expect(Object.is(b.modelMaxDifference, scan.maxDifference), f.name).toBe(true);
    }
  });
});

// ---------- the proof no longer dominates ----------

describe('a dense lane is proven in milliseconds, not minutes', () => {
  /** A linear walk: every key a corner, a key every 1/20 beat. */
  const walk = (n: number, seed: number): KfPoint[] => {
    const r = rng(seed);
    const out: KfPoint[] = [];
    let v = 0.5;
    for (let i = 0; i < n; i++) { v = Math.min(1, Math.max(0, Math.round((v + (r() - 0.5) * 0.2) * 1000) / 1000)); out.push([Math.round(i * 50) / 1000, v, 'linear']); }
    return out;
  };
  const timing: EvalTiming = { beatDur: 60 / 180 };

  it('verifyLaneModel on a 50k-key linear walk: under 1 s sorted (the scan took about 10 s) — and a 5k-key stretch of it proves the same both ways', () => {
    const keys = walk(50_000, 11);
    const Dw = float32(Math.ceil(keys[keys.length - 1][0] * timing.beatDur + 2));
    const tr = lane(keys, { smooth: false });
    const model = buildLaneModel(tr, timing, [], Dw);
    const t0 = performance.now();
    const proof = verifyLaneModel(model, tr, timing, []);
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(1000);
    expect(proof.samples).toBeGreaterThan(240_000);
    expect(proof.maxDifference).toBeLessThan(1e-9);
    const part = lane(keys.slice(0, 5000), { smooth: false });
    const pm = buildLaneModel(part, timing, [], Dw);
    expect(differ(verifyLaneModel(pm, part, timing, [], undefined, 'sorted'), verifyLaneModel(pm, part, timing, [], undefined, 'scan'))).toBeNull();
  });

  it('the parameter really switches the sampler: on keys out of order (which the baker refuses before any proof) the two read different segments', () => {
    // a stray key at beat 4 after beat 10: up to beat 10 the scan reads 0 → 1, the search 0.9 → 1 from beat 4. The model is
    // what the scan plays (a jump at beat 10 onto that later segment), so the scan passes it and the search refuses it
    const timing: EvalTiming = { beatDur: 1 };
    const unsorted = lane([[0, 0], [10, 1], [4, 0.9], [20, 1]], { smooth: false });
    const model = buildLaneModel(lane([[0, 0], [10, 1], [10, 0.9375], [20, 1]], { smooth: false }), timing, [], D);
    const scan = attempt(() => verifyLaneModel(model, unsorted, timing, [], undefined, 'scan'));
    const sorted = attempt(() => verifyLaneModel(model, unsorted, timing, [], undefined, 'sorted'));
    expect('ok' in scan && (scan.ok as { maxDifference: number }).maxDifference).toBeLessThan(1e-9);
    expect('refused' in sorted && [sorted.refused.code, /differs from playback/.test(sorted.refused.message)]).toEqual(['UNSUPPORTED_EVALUATOR', true]);
    expect(differ(attempt(() => verifyLaneModel(model, unsorted, timing, [])), sorted)).toBeNull();   // 'sorted' is the default
  });

  // about 1 s on a desktop and 2–3 s on GitHub's Windows runner: 6 s keeps the guard against the minutes-long scan
  // without failing a slower machine
  it('bakeLane of a 200k-key lane in seconds (the scan proof alone took minutes)', () => {
    // a wave sampled every 1/64 beat — 200,001 native keys, under the lane limit
    const keys: KfPoint[] = Array.from({ length: 200_000 }, (_, i) => [Math.round((i / 64) * 1000) / 1000, Math.round((0.5 + 0.4 * Math.sin((i / 64 / 16) * Math.PI)) * 1000) / 1000, 'linear']);
    const Dw = float32(Math.ceil(keys[keys.length - 1][0] * timing.beatDur + 2));
    const s = snap(lane(keys, { smooth: false }), { timing, durationSeconds: Dw });
    const t0 = performance.now();
    const b = bakeLane(s, 'a', { durationSeconds: Dw, errorTarget: 1e-4 });
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(6000);
    expect(b.sourceKeyCount).toBe(200_000);
    expect(b.modelSamples).toBeGreaterThan(900_000);
    expect([b.maxErrorInitial <= 1e-4, b.maxErrorAfterOneSave <= 1e-4]).toEqual([true, true]);
  }, 20_000);
});
