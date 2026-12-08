/**
 * 0.25.0 — the one-shot moves against lanes nobody drew on purpose (engine/kfGen/moves.ts): seeded lanes of every mode —
 * mode-less keys, full-digit bends, Cole's cuts either way round, key-on-key stacks, 1/32 strobes, keyless lanes with a
 * constant — on songs with off-bar sections, B halves and a Beat-1 anchor, each given a random REPEAT, LOOP, CHASE,
 * STUTTER or FREEZE. Every lane a plan writes must be sorted, on the 1/1000 grid, at most two keys a beat, values in
 * 0..1, an explicit mode on every key it wrote but a lane's last — and must export: bakeLane (error target 1e-4, a layer
 * as long as the song) bakes it with both audits under the target, or refuses as the lane did before the move, or
 * refuses RESOURCE_LIMIT where the native-key estimate said 'near' or more. Plans are kept to about 50k native keys a
 * lane. The estimate's ratio to the baked count is printed (K's calibration, spec §7.5). FUZZ_LANES / FUZZ_SALT / FUZZ_SEED
 * as the baker's fuzz.
 */
import { describe, expect, it } from 'vitest';
import { barPhasedStarts, chasePlan, freezePlan, loopPlan, repeatPlan, sectionPlacements, stutterPlan, type MoveLane, type MovePlan, type Refusal } from './moves';
import { downbeatsIn, familySpans, sectionSpans, songEndBeat } from './anchors';
import { r3 } from './util';
import { costLevel, estimateNativeKeys } from './cost';
import { BakeError, bakeLane, float32 } from '../lightactBake';
import { EVALUATOR_VERSION, sampleKeys, type EvalSnapshot, type EvalTiming } from '../parameterEvaluation';
import type { KfPoint } from '../state';
import type { Analysis, Section } from '../analysis';

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const pick = <T,>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
const MODES = [undefined, undefined, 'linear', 'linear', 'smooth', 'easein', 'easeout', 'stepped', 'bend:0.12345678', 'bend:-0.4', 'bend:0.9'] as const;
const NAMES = ['INTRO', 'VERSE', 'CHORUS', 'VERSE 2', 'CHORUS 2', 'CHORUS 2 B', 'BRIDGE', 'CHORUS 3', 'OUTRO'];

/** A song: sections of 2–8 bars (some a little off their bar line), sometimes a Beat-1 anchor half-way. */
function song(r: () => number): { A: Analysis; timing: EvalTiming; end: number; dur: number } {
  const bpm = 90 + Math.floor(r() * 60), beatDur = 60 / bpm;
  const sections: Section[] = [];
  let beat = 0;
  for (const name of NAMES) {
    if (r() < 0.2 && name !== 'CHORUS' && name !== 'CHORUS 2') continue;
    const bars = 2 + Math.floor(r() * 7);
    const start = Math.max(0, beat + (r() < 0.3 ? (r() - 0.5) * 0.6 : 0));
    sections.push({ name, start: start * beatDur, end: (beat + bars * 4) * beatDur, e: 0.5, color: '#fff' });
    beat += bars * 4;
  }
  const total = beat + 8;
  const dur = total * beatDur;
  const tempoMap = r() < 0.3 ? [{ start: 0, bpm }, { start: dur * 0.5, bpm, anchor: dur * 0.5 }] : undefined;
  const f = new Float32Array(10).fill(0.5);
  const A = {
    dur, sr: 44100, bpm, beatDur, totalBeats: total, beats: [0], downbeats: [0], tempoMap,
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [], sections,
  } as Analysis;
  return { A, timing: { beatDur, tempoMap }, end: songEndBeat(total), dur };
}

/** A lane of what editing leaves: every mode, cuts either way round, stacks, 1/32 strobes; sometimes keyless (a constant). */
function laneOf(r: () => number, id: string, end: number): MoveLane {
  const smooth = r() < 0.5;
  const constant = r3(r());
  if (r() < 0.06) return { id, name: id.toUpperCase(), lane: { keys: [], smooth, constant }, unit: id };
  const keys: KfPoint[] = [];
  const value = () => { const x = r(); return x < 0.15 ? 0 : x < 0.3 ? 1 : r3(r()); };
  const put = (b: number, v: number, m = pick(r, MODES)) => keys.push(m ? [b, v, m] : [b, v]);
  let b = r3(r() * 3);
  while (b < end - 0.01) {
    const what = r();
    if (what < 0.12 && b + 0.001 < end) { put(b, value()); b = r3(b + 0.001); put(b, value()); }            // a cut: two keys a thousandth apart
    else if (what < 0.2) { for (let n = 2 + Math.floor(r() * 12); n > 0 && b < end; n--) { keys.push([b, n % 2, 'stepped']); b = r3(b + 1 / 32); } b = r3(b - 1 / 32); }   // a strobe on the grid
    else if (what < 0.26) { put(b, value()); put(b, value()); }                                                // a key on a key
    else put(b, value());
    b = r3(b + pick(r, [0.25, 0.5, 1, 1, 2, 2, 4, 8]));
  }
  if (keys.length && r() < 0.5) { const last = keys[keys.length - 1]; keys[keys.length - 1] = [last[0], last[1]]; }
  return { id, name: id.toUpperCase(), lane: { keys, smooth, constant }, unit: id };
}

/** A random move over the song: REPEAT on a family, LOOP (bar-phased sometimes), CHASE, STUTTER or FREEZE. */
function planOne(r: () => number, A: Analysis, end: number, lanes: MoveLane[]): { kind: string; plan: MovePlan | Refusal; body?: { from: number; to: number } } {
  const spans = sectionSpans(A, r() < 0.8);
  const what = r();
  const barAt = (b: number) => Math.min(end - 1, r3(Math.floor(b / 4) * 4));
  if (what < 0.35) {
    // a family with two members or more, mostly (a lone one is refused: nowhere to repeat it)
    const fams = ['CHORUS', 'VERSE', 'CHORUS B'].filter((f) => familySpans(spans, f).length > 1 || r() < 0.1);
    const fam = fams.length ? pick(r, fams) : 'CHORUS';
    const members = familySpans(spans, fam);
    const home = members[0] ?? spans.find((s) => !s.empty)!;
    const len = pick(r, [4, 8, 16, home.to - home.from]);
    const from = r() < 0.5 ? home.from : r3(home.from + pick(r, [0, 4, 8]));
    const src = { from, to: r3(Math.min(from + len, end)) };
    const picked = new Set(members.filter((_, i) => i > 0 && (i === 1 || r() < 0.8)).map((m) => m.index));
    const fit = r() < 0.6 ? 'once' as const : 'loop' as const;
    const { placements } = sectionPlacements(spans, picked, src, { len: r3(src.to - src.from), align: r() < 0.5 ? 'same' : 'end', fit });
    return { kind: 'repeat', plan: repeatPlan(lanes, src, placements, { fit, mode: pick(r, ['cycle', 'pingpong', 'climb'] as const), minTail: Math.min(1, (src.to - src.from) / 4) }, end) };
  }
  if (what < 0.65) {
    const P = pick(r, [1, 2, 4, 4, 8, 8, 0.5, r3(0.25 + r() * 6)]);
    const from = r() < 0.6 ? barAt(r() * end * 0.7) : r3(r() * end * 0.7);
    const body = { from, to: r3(Math.min(from + P, end)) };
    const until = r3(body.to + P * (1 + Math.floor(r() * 12)) + (r() < 0.5 ? r() * P : 0));
    const starts = r() < 0.5 ? barPhasedStarts(downbeatsIn(A, 0, end), body.from, r3(body.to - body.from)) : undefined;
    return { kind: 'loop', body, plan: loopPlan(lanes, body, until, { mode: pick(r, ['cycle', 'pingpong', 'climb'] as const), whole: r() < 0.3, starts, minTail: Math.min(1, P / 4) }, end) };
  }
  const from = r3(r() * end * 0.8), len = pick(r, [2, 4, 8, 16, r3(0.5 + r() * 10)]);
  const span = { from, to: r3(Math.min(from + len, end)) };
  if (what < 0.85) {
    const [source, ...targets] = lanes.map((l) => [l]);
    return { kind: 'chase', plan: chasePlan(source, targets, span, { step: pick(r, [0.0625, 0.125, 0.25, 0.5, 1, 2, 0.333]), order: pick(r, ['forward', 'reverse', 'centre'] as const) }, end) };
  }
  if (what < 0.93) return { kind: 'stutter', plan: stutterPlan(lanes, span, { slice: pick(r, [0.25, 0.125, 0.0625]), times: pick(r, [2, 3, 4, 8]) }, end) };
  return { kind: 'freeze', plan: freezePlan(lanes, span, end) };
}

/** What a lane's bake says: its native key count, or its refusal. */
function bake(keys: KfPoint[], smooth: boolean, timing: EvalTiming, D: number): { n: number } | { code: string; message: string } {
  const snap: EvalSnapshot = { evaluatorVersion: EVALUATOR_VERSION, songId: 's', songTitle: 'S', durationSeconds: D, timing, tracks: [{ id: 'l', name: 'lane', smooth, keys }], groups: [], moods: [], capturedAt: '' };
  try {
    const b = bakeLane(snap, 'l', { durationSeconds: D, errorTarget: 1e-4 });
    if (!(b.maxErrorInitial <= 1e-4 && b.maxErrorAfterOneSave <= 1e-4)) return { code: 'AUDIT', message: `audit ${b.maxErrorInitial} / ${b.maxErrorAfterOneSave}` };
    return { n: b.nativeKeyCount };
  } catch (e) {
    if (e instanceof BakeError) return { code: e.code, message: e.message };
    return { code: 'THROW', message: (e as Error).message };
  }
}

describe('the moves against lanes nobody drew on purpose', () => {
  const LANES = Number(process.env.FUZZ_LANES) || 300;
  it(`plans ${LANES} random moves; every lane written is sound and exports as the lane before it did`, () => {
    const failures: string[] = [];
    const ratios: number[] = [];
    const seen: Record<string, number> = {};
    let written = 0, baked = 0, refusedAsBefore = 0, overEstimate = 0, heavy = 0;
    for (let seed = 1; seed <= LANES; seed++) {
      if (process.env.FUZZ_SEED && Number(process.env.FUZZ_SEED) !== seed) continue;
      const r = rng(seed * 104729 + (Number(process.env.FUZZ_SALT) || 0));
      const { A, timing, end, dur } = song(r);
      const lanes = ['a', 'b', 'c', 'd'].slice(0, 1 + Math.floor(r() * 4)).map((id) => laneOf(r, id, end));
      if (lanes.length > 1 && r() < 0.4) for (const l of lanes.slice(0, 2)) l.unit = 'vec';          // a LINKed pair
      const { kind, plan, body } = planOne(r, A, end, lanes);
      if ('refused' in plan) { const why = `${kind} refused: ${plan.refused.split(' — ')[0].split(' (')[0]}`; seen[why] = (seen[why] ?? 0) + 1; continue; }
      seen[kind] = (seen[kind] ?? 0) + 1;
      const D = float32(dur);
      for (const w of plan.writes) {
        const l = lanes.find((x) => x.id === w.id)!;
        const where = `seed ${seed} ${kind} lane ${w.id} (${w.keys.length} keys, smooth ${l.lane.smooth})`;
        written++;
        const ks = w.keys;
        for (let i = 0; i < ks.length; i++) {
          const [b, v] = ks[i];
          if (!(r3(b) === b && b >= 0 && b <= end)) { failures.push(`${where}: key ${i} at ${b} is off the grid or the song`); break; }
          if (!(v >= 0 && v <= 1)) { failures.push(`${where}: key ${i} value ${v}`); break; }
          if (i && ks[i - 1][0] > b) { failures.push(`${where}: keys out of order at ${b}`); break; }
          if (i > 1 && ks[i - 2][0] === b) { failures.push(`${where}: three keys on ${b}`); break; }
        }
        const last = ks[ks.length - 1];
        for (const k of w.written) if (k !== last && (k[2] === undefined || k[2] === '')) { failures.push(`${where}: a written key at ${k[0]} has no mode`); break; }
        if (body) {
          // LOOP leaves its body as it was: every key before its end BY REFERENCE, none added — played within the kernel's
          // 1e-12 (a straight segment cut on the end); a unit it could not write so is skipped and named, never written
          const T = body.to;
          const was = l.lane.keys.filter((k) => k[0] < T), now = ks.filter((k) => k[0] < T);
          if (was.length !== now.length || now.some((k, i) => k !== was[i])) failures.push(`${where}: the body's keys before ${T} are not the lane's own`);
          for (let x = Math.ceil(body.from * 100) / 100; x < T; x = r3(x + 0.01)) {
            const d = Math.abs(sampleKeys(ks, x, l.lane.smooth) - sampleKeys(l.lane.keys as KfPoint[], x, l.lane.smooth));
            if (d > 1e-12) { failures.push(`${where}: the body plays ${d} off at ${x}`); break; }
          }
          if (plan.skipped.some((s) => lanes.find((x) => x.id === s.id)?.unit === l.unit)) failures.push(`${where}: written, yet its unit was skipped`);
        }
        const est = estimateNativeKeys({ id: 'l', name: 'lane', smooth: l.lane.smooth, keys: ks }, timing, [], { errorTarget: 1e-4 });
        if (est > 60_000) { heavy++; continue; }                                         // (kept to about 50k native keys a lane)
        const got = bake(ks, l.lane.smooth, timing, D);
        if ('n' in got) { baked++; if (got.n > 50) ratios.push(est / got.n); continue; }
        if (got.code === 'RESOURCE_LIMIT' && costLevel(est) !== 'ok') { overEstimate++; continue; }
        const before = l.lane.keys.length ? bake(l.lane.keys as KfPoint[], l.lane.smooth, timing, D) : { n: 2 };
        if (!('n' in before) && before.code === got.code && before.message === got.message) { refusedAsBefore++; continue; }
        failures.push(`${where}: ${got.code} — ${got.message} (the lane before: ${'n' in before ? 'baked' : `${before.code} — ${before.message}`}; estimate ${est})`);
      }
    }
    ratios.sort((x, y) => x - y);
    const q = (p: number) => (ratios.length ? ratios[Math.min(ratios.length - 1, Math.floor(p * ratios.length))].toFixed(3) : '-');
    console.log(`[moves fuzz] ${JSON.stringify(seen)} · ${written} lanes written · ${baked} baked · ${refusedAsBefore} refused as before · ${overEstimate} over the lane limit as estimated · ${heavy} over 60k estimated (skipped) · estimate / baked: min ${q(0)} median ${q(0.5)} p90 ${q(0.9)} max ${q(1)}`);
    expect(failures.slice(0, 12)).toEqual([]);
    if (!process.env.FUZZ_SEED) {
      // the vocabulary really was exercised
      expect([seen.repeat > 20, seen.loop > 20, seen.chase > 20, (seen.stutter ?? 0) + (seen.freeze ?? 0) > 10, baked > LANES]).toEqual([true, true, true, true, true]);
    }
  }, 180_000);
});
