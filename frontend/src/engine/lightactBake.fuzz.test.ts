/**
 * The exporter against lanes nobody drew on purpose [0.22.4].
 *
 * Five times a real show stopped an export on a key pattern the baker had not met: STEPPED jumps, two keys on one
 * beat, four keys on one beat, cuts a thousandth of a beat apart, a duplicate key on a jump's own beat. Each was a
 * pattern editing leaves behind — pasting, the GENERATOR, snapping, a second click — not something exotic. This test
 * makes such lanes by the hundred from that vocabulary (seeded, so a failure reproduces) and holds every one to the
 * same statement the export makes:
 *   - it bakes — nothing a lane can contain stops the export (only keys out of order / out of range may);
 *   - judged against PLAYBACK, independent of the baker's own model and audit: outside the step windows the exported
 *     lines are within the error target of what playback has at a moment no more than `timingSeconds` away;
 *   - the keys stay strictly ordered as written and after a native Save; a choice lane's switches too.
 *
 * The BEND family [0.23.0] makes the same lanes with segments curved by τ (`bend:<τ>`) of every sort, in among the old
 * modes, under tempo maps of up to five ranges and monotonic mood stacks — from a seed stream of its own, so the first
 * family's lanes stay the ones they always were. FUZZ_LANES / FUZZ_SALT / FUZZ_SEED drive both families alike.
 *
 * The SORTED family [0.25.0] holds the baker's proof by binary search (verifyLaneModel's default) to the proof by scan
 * on lanes of both vocabularies, and on the same models broken by hand — again from a stream of its own, driven alike.
 * EASE [0.26.0] adds arbitrary Hermite slopes, three-decimal pairs on s0 + s1 = 2, exact slices, box edges and
 * clamped/malformed strings, with near-flat values, tempo changes and moods from its own stream. Its stream is
 * disjoint from BEND and SORTED for salts 0–2 and seeds 1–3000; none of the old families consumes its draws.
 */
import { describe, expect, it } from 'vitest';
import { bakeChoiceLane, bakeLane, buildLaneModel, evalModel, float32, moodMap, savedKeys, timingSeconds, verifyLaneModel } from './lightactBake';
import { BEND_MIN, bendMode, bendTau, easeHeadSlopes, easeSlopes, easeString, easeTailSlopes, evaluateScalar, EVALUATOR_VERSION, moodKeyOf, type EvalMood, type EvalSnapshot, type EvalTiming, type EvalTrack } from './parameterEvaluation';
import { beatToSeconds } from './tempoMap';
import type { KfPoint } from './state';

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const MODES = [undefined, undefined, 'linear', 'smooth', 'easein', 'easeout', 'stepped', 'stepped'] as const;
const HAIRS = [0, 0, 0, 1e-7, 5e-7, 1e-6, 2e-6, 1e-5, 1e-4, 0.001, 0.0016, 0.002, 0.005];

type Draw = (r: () => number) => string | undefined;
const oldMode: Draw = (r) => MODES[Math.floor(r() * MODES.length)];

/**
 * A lane made of what editing leaves behind. `mode` draws a key's mode and `strobe` a strobe key's; left out, they are
 * exactly what the first family always drew (one draw from MODES; 'stepped' without a draw), so its seeds keep their lanes.
 */
function nastyLane(r: () => number, lastBeat: number, mode: Draw = oldMode, strobe: Draw = () => 'stepped', drawValue?: (r: () => number, prev: number) => number): KfPoint[] {
  const keys: KfPoint[] = [];
  const round = (v: number) => Math.round(v * 1000) / 1000;
  const value = (prev: number) => { if (drawValue) return drawValue(r, prev); const x = r(); return x < 0.22 ? 0 : x < 0.44 ? 1 : x < 0.56 ? prev : round(r()); };
  const key = (b: number, v: number) => { const m = mode(r); keys.push(m ? [b, v, m] : [b, v]); };
  let beat = r() < 0.5 ? 0 : round(r() * 4), v = value(0.5);
  key(beat, v);
  while (beat < lastBeat) {
    const what = r();
    if (what < 0.30) {                                                     // keys stacked on this very beat: 1–3 more, equal values included
      for (let n = 1 + Math.floor(r() * 3); n > 0; n--) { v = value(v); key(beat, v); }
    } else if (what < 0.55) {                                               // a hair after the last key
      beat = beat + HAIRS[Math.floor(r() * HAIRS.length)]; v = value(v); key(beat, v);
    } else if (what < 0.70) {                                               // a strobe: alternating cuts on a short grid
      const step = [0.125, 0.25, 0.5][Math.floor(r() * 3)];
      for (let n = 2 + Math.floor(r() * 8); n > 0; n--) { beat = round(beat + step); v = v > 0.5 ? 0 : 1; const m = strobe(r); keys.push(m ? [beat, v, m] : [beat, v]); }
    }
    beat = round(beat + [0.001, 0.01, 0.081, 0.25, 0.5, 1, 2.5, 8][Math.floor(r() * 8)]);
    v = value(v);
    key(beat, v);
  }
  return keys;
}

/**
 * How far the exported lines are from what playback has within ±T, at moments that matter: around every source key, and across the layer.
 * `moods` must be monotonic (not inverted, gain ≥ 0) — then playback is still monotonic inside every segment, which the window test below relies on.
 */
function againstPlayback(tr: EvalTrack, timing: EvalTiming, D: number, keys: readonly (readonly number[])[], zones: { t0: number; t1: number; at: number }[], guard: number, T: number, moods: readonly EvalMood[] = []): { off: number; at: number } {
  const line = (t: number) => {
    const x = t / D;
    let lo = 0, hi = keys.length - 2;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (keys[mid][0] <= x) lo = mid; else hi = mid - 1; }
    const [x0, y0] = keys[lo], [x1, y1] = keys[lo + 1];
    return y0 + (y1 - y0) * Math.max(0, Math.min(1, (x - x0) / (x1 - x0)));
  };
  const excluded = (t: number) => t < 6 * guard + T || zones.some((z) => t >= z.t0 - guard - T && t <= Math.max(z.t1, z.at) + guard + T);
  const keyTimes = tr.keys.map((k) => beatToSeconds(timing, k[0])).sort((x, y) => x - y);
  let worst = 0, worstAt = 0;
  const probe = (t: number) => {
    if (t < 0 || t > D || excluded(t)) return;
    let lo = Infinity, hi = -Infinity;
    const see = (at: number) => { const v = evaluateScalar(tr, timing, moods, Math.max(0, Math.min(D, at))); lo = Math.min(lo, v); hi = Math.max(hi, v); };
    for (let k = -4; k <= 4; k++) see(t + (T * k) / 4);
    // every segment of a lane is monotonic, so what playback covers within the window has its extremes at the window's ends
    // and at the source keys inside it (a peak half a microsecond wide is a key, never a sample)
    let i = 0, j = keyTimes.length;
    while (i < j) { const mid = (i + j) >> 1; if (keyTimes[mid] < t - T) i = mid + 1; else j = mid; }
    for (; i < keyTimes.length && keyTimes[i] <= t + T; i++) { see(keyTimes[i] - 1e-9); see(keyTimes[i]); see(keyTimes[i] + 1e-9); }
    const y = line(t);
    const off = Math.max(lo - y, y - hi, 0);
    if (off > worst) { worst = off; worstAt = t; }
  };
  for (const k of tr.keys) { const tk = beatToSeconds(timing, k[0]); for (let i = -12; i <= 12; i++) probe(tk + i * 0.00013); }
  for (let i = 0; i <= 1500; i++) probe((D * i) / 1500);
  return { off: worst, at: worstAt };
}

/** When a lane fails: where its model first leaves playback, with the keys around it — what one needs to reproduce it by hand. */
function explain(tr: EvalTrack, timing: EvalTiming, D: number, moods: readonly EvalMood[] = []): string {
  try {
    const m = buildLaneModel(tr, timing, moods, D);
    for (const [i, p] of m.pieces.entries()) {
      const pts = p.kind === 'ramp' ? [p.t0 - m.guard, Math.max(p.t1, p.at) + m.guard] : [0.02, 0.25, 0.5, 0.75, 0.98].map((f) => p.t0 + (p.t1 - p.t0) * f);
      for (const t of pts) {
        if (p.kind !== 'ramp' && m.steps.some((z) => t >= z.t0 - m.guard && t <= Math.max(z.t1, z.at) + m.guard)) continue;   // as the proof itself: a step window is the step criterion's
        const model = evalModel(m, t), play = evaluateScalar(tr, timing, moods, t);
        if (Math.abs(model - play) > 1e-6) {
          const near = tr.keys.filter((k) => Math.abs(beatToSeconds(timing, k[0]) - t) < 0.004);
          return ` | at ${t.toFixed(7)} s model ${model} playback ${play} · piece ${i} ${JSON.stringify(m.pieces.slice(Math.max(0, i - 2), i + 2).map((q) => [q.kind, +q.t0.toFixed(7), +q.t1.toFixed(7), (q as { at?: number }).at?.toFixed(7)]))} · keys ${JSON.stringify(near)} @ ${JSON.stringify(near.map((k) => +beatToSeconds(timing, k[0]).toFixed(7)))} · guard ${m.guard.toExponential(2)}`;
        }
      }
    }
  } catch (e) { return ` | model: ${(e as Error).message}`; }
  return '';
}

describe('the exporter against lanes nobody drew on purpose', () => {
  const LAYERS = [8, 27.399999618530273, 109.56666564941406, 124.76667022705078, 169.6999969482422, 300.25];
  const LANES = Number(process.env.FUZZ_LANES) || 240;                                  // FUZZ_LANES=3000 for a long hunt, FUZZ_SEED=n to look at one lane
  it(`bakes ${LANES} lanes of stacked keys, hair gaps, strobes and keys past the end — each judged against playback`, async () => {
    const failures: string[] = [];
    let steps = 0, merged = 0, timed = 0, clipped = 0, baked = 0, worstAudit = 0, worstOff = 0, worstModel = 0;
    for (let seed = 1; seed <= LANES; seed++) {
      // Let Vitest deliver progress acknowledgements during the long 3,000-lane run.
      if (seed % 100 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      if (process.env.FUZZ_SEED && Number(process.env.FUZZ_SEED) !== seed) continue;
      const r = rng(seed * 7919 + (Number(process.env.FUZZ_SALT) || 0));
      const D = float32(LAYERS[seed % LAYERS.length]);
      const bpm = 80 + Math.floor(r() * 100);
      const timing: EvalTiming = r() < 0.35
        ? { beatDur: 60 / bpm, tempoMap: [{ start: 0, bpm }, { start: D * 0.4, bpm: bpm * 0.75, anchor: D * 0.4 }, { start: D * 0.7, bpm: bpm * 1.2 }] }
        : { beatDur: 60 / bpm };
      const lastBeat = (D / (60 / bpm)) * (r() < 0.25 ? 1.05 : 0.2 + r() * 0.6);      // a quarter of them run past the layer's end
      const tr: EvalTrack = { id: 'a', name: `fuzz ${seed}`, smooth: r() < 0.5, keys: nastyLane(r, Math.min(lastBeat, 60 + r() * 120)) };
      const snap: EvalSnapshot = { evaluatorVersion: EVALUATOR_VERSION, songId: 's', songTitle: 'S', durationSeconds: D, timing, tracks: [tr], groups: [], moods: [], capturedAt: '' };
      const where = `seed ${seed} (D ${D}, ${tr.keys.length} keys, smooth ${tr.smooth}, ${timing.tempoMap ? 'tempo map' : `${bpm} bpm`})`;
      try {
        const b = bakeLane(snap, 'a', { durationSeconds: D, errorTarget: 1e-4 });
        const m = buildLaneModel(tr, timing, [], D);
        steps += b.steps; merged += b.mergedJumps; timed += b.timedChords; clipped += b.keysAfterEnd ? 1 : 0;
        baked++; worstAudit = Math.max(worstAudit, b.maxErrorInitial, b.maxErrorAfterOneSave); worstModel = Math.max(worstModel, b.modelMaxDifference);
        if (!(b.maxErrorInitial <= 1e-4 && b.maxErrorAfterOneSave <= 1e-4)) failures.push(`${where}: audit ${b.maxErrorInitial} / ${b.maxErrorAfterOneSave}`);
        const saved = savedKeys(b.nativeKeys);
        for (const [name, keys] of [['written', b.nativeKeys], ['saved', saved]] as const) {
          if (!keys.every((k, i) => i === 0 || k[0] > keys[i - 1][0])) failures.push(`${where}: ${name} keys are not strictly ordered`);
          const far = againstPlayback(tr, timing, D, keys, m.steps, m.guard, timingSeconds(D));
          worstOff = Math.max(worstOff, far.off);
          if (far.off > 1e-4 + 2e-7) failures.push(`${where}: ${name} keys are ${far.off.toExponential(2)} off playback at ${far.at.toFixed(7)} s · source keys there ${JSON.stringify(tr.keys.filter((k) => Math.abs(beatToSeconds(timing, k[0]) - far.at) < 0.003))} @ ${JSON.stringify(tr.keys.filter((k) => Math.abs(beatToSeconds(timing, k[0]) - far.at) < 0.003).map((k) => +beatToSeconds(timing, k[0]).toFixed(7)))} · native keys there ${JSON.stringify(keys.filter((k) => Math.abs(k[0] * D - far.at) < 0.0015).map((k) => [+(k[0] * D).toFixed(7), k[1]]))} · windows ${JSON.stringify(m.steps.filter((z) => Math.abs(z.at - far.at) < 0.004).map((z) => [+z.t0.toFixed(7), +z.t1.toFixed(7)]))}`);
        }
        for (const count of [2, 3, 5]) {
          const c = bakeChoiceLane(snap, 'a', D, count);
          if (!c.nativeTimes.every((x, i) => i === 0 || x > c.nativeTimes[i - 1])) failures.push(`${where}: choice of ${count} — switches not strictly ordered`);
        }
      } catch (e) {
        failures.push(`${where}: ${(e as Error).message}${explain(tr, timing, D)}`);
      }
    }
    // a long hunt says what it saw (the numbers a report quotes)
    if (process.env.FUZZ_LANES) console.log(`[fuzz] ${baked} baked of ${LANES} · ${failures.length} failures · steps ${steps} merged ${merged} timed ${timed} clipped ${clipped} · worst audit ${worstAudit.toExponential(3)} · worst off playback ${worstOff.toExponential(3)} · worst model ${worstModel.toExponential(3)}`);
    expect(failures.slice(0, 12)).toEqual([]);
    if (!process.env.FUZZ_SEED) expect([steps > 500, merged > 50, timed > 50, clipped > 20]).toEqual([true, true, true, true]);     // the vocabulary really was exercised
  }, 120_000);
});

// ---------- the BEND family [0.23.0] ----------

/** Its own seed stream: the first family's seeds (seed × 7919 + salt, all under 2^25) never meet these (from 'bend' = 0x62656e64 up), so neither re-rolls the other. */
const BEND_STREAM = 0x62656e64;

/**
 * A key's mode in the bend family: bends of every sort in among the old modes — both signs, as the editor writes one (three
 * decimals; 0 is linear, ±1 ease-out / ease-in) and as a file may hold one (full precision), a hair off straight on either side
 * of BEND_MIN, a hair off ±1, ±1 exactly and past it (clamped), and strings that are no bend at all (linear to playback).
 */
const bendDraw: Draw = (r) => {
  const x = r(), sign = r() < 0.5 ? -1 : 1;
  if (x < 0.35) return oldMode(r);
  if (x < 0.60) return bendMode(sign * r());
  if (x < 0.70) return `bend:${sign * r()}`;
  if (x < 0.80) return `bend:${sign * BEND_MIN * (0.8 + r() * 4)}`;
  if (x < 0.90) return `bend:${sign * (1 - r() * 0.003)}`;
  if (x < 0.96) return `bend:${sign * [1, 1, 1.25, 7][Math.floor(r() * 4)]}`;
  return ['bend:NaN', 'bend:', 'bend:x', 'bend:Infinity'][Math.floor(r() * 4)];
};
/** a strobe here is cut (stepped) half the time and bent the other half: steep curved ramps on a short grid, the bound in TIME's ground */
const bendStrobe: Draw = (r) => (r() < 0.5 ? 'stepped' : bendDraw(r));

/** 1–3 moods on the lane (and one on another lane), MONOTONIC — not inverted, gain ≥ 0 — as againstPlayback requires; weight 0 is a fader down. */
function monotoneMoods(r: () => number, key: string): EvalMood[] {
  const out: EvalMood[] = [];
  for (let n = 1 + Math.floor(r() * 3); n > 0; n--) out.push({ weight: r() < 0.15 ? 0 : r(), mods: { [key]: { gain: r() * 2.5, offset: r() - 0.6, invert: false }, 'name:another lane': { gain: 3, offset: -1, invert: true } } });
  return out;
}

/** 2–5 tempo ranges at random times, some with their own beat 1. */
function tempoMapOf(r: () => number, D: number, bpm: number): EvalTiming {
  const starts = [0];
  for (let n = 1 + Math.floor(r() * 4); n > 0; n--) starts.push(Math.round(r() * D * 0.9 * 1000) / 1000);
  starts.sort((a, b) => a - b);
  const kept = starts.filter((s, i) => i === 0 || s - starts[i - 1] >= 0.01);
  return { beatDur: 60 / bpm, tempoMap: kept.map((start, i) => ({ start, bpm: i === 0 ? bpm : Math.round((60 + r() * 140) * 100) / 100, ...(i > 0 && r() < 0.4 ? { anchor: start } : {}) })) };
}

describe('the exporter against BENT lanes nobody drew on purpose [0.23.0]', () => {
  const LAYERS = [8, 27.399999618530273, 109.56666564941406, 124.76667022705078, 169.6999969482422, 300.25];
  const LANES = Number(process.env.FUZZ_LANES) || 240;                                  // FUZZ_LANES / FUZZ_SALT / FUZZ_SEED as above
  it(`bakes ${LANES} lanes of the same vocabulary with bends of every curvature, tempo maps and moods — each judged against playback`, async () => {
    const failures: string[] = [];
    const seen = { baked: 0, bends: 0, up: 0, down: 0, nearStraight: 0, nearEase: 0, notBends: 0, bendsAcrossTempo: 0, moods: 0, kinked: 0, tempoMaps: 0, steps: 0, merged: 0, timed: 0, clipped: 0 };
    let worstAudit = 0, worstOff = 0, worstModel = 0;
    for (let seed = 1; seed <= LANES; seed++) {
      // Let Vitest deliver progress acknowledgements during the long 3,000-lane run.
      if (seed % 100 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      if (process.env.FUZZ_SEED && Number(process.env.FUZZ_SEED) !== seed) continue;
      const r = rng(seed * 104729 + BEND_STREAM + (Number(process.env.FUZZ_SALT) || 0));
      const D = float32(LAYERS[seed % LAYERS.length]);
      const bpm = 80 + Math.floor(r() * 100);
      const timing: EvalTiming = r() < 0.35 ? tempoMapOf(r, D, bpm) : { beatDur: 60 / bpm };
      const lastBeat = (D / (60 / bpm)) * (r() < 0.25 ? 1.05 : 0.2 + r() * 0.6);      // a quarter of them run past the layer's end
      const tr: EvalTrack = { id: 'a', name: `bend ${seed}`, smooth: r() < 0.5, keys: nastyLane(r, Math.min(lastBeat, 60 + r() * 120), bendDraw, bendStrobe) };
      const moods = r() < 0.4 ? monotoneMoods(r, moodKeyOf(tr)) : [];
      const snap: EvalSnapshot = { evaluatorVersion: EVALUATOR_VERSION, songId: 's', songTitle: 'S', durationSeconds: D, timing, tracks: [tr], groups: [], moods, capturedAt: '' };
      const where = `bend seed ${seed} (D ${D}, ${tr.keys.length} keys, smooth ${tr.smooth}, ${timing.tempoMap ? `tempo map ${JSON.stringify(timing.tempoMap)}` : `${bpm} bpm`}, moods ${JSON.stringify(moods)})`;
      const changes = (timing.tempoMap ?? []).map((x) => x.start).filter((x) => x > 0);
      tr.keys.slice(0, -1).forEach((k, i) => {
        const tau = bendTau(k[2]);
        if (Number.isNaN(tau)) { if (k[2]?.startsWith('bend:')) seen.notBends++; return; }
        seen.bends++;
        if (tau > 0) seen.up++; else seen.down++;
        if (Math.abs(tau) < 0.003) seen.nearStraight++;
        if (Math.abs(tau) > 0.99 && Math.abs(tau) < 1) seen.nearEase++;
        const t0 = beatToSeconds(timing, k[0]), t1 = beatToSeconds(timing, tr.keys[i + 1][0]);
        if (t0 < D && changes.some((x) => x > t0 && x < t1)) seen.bendsAcrossTempo++;
      });
      if (moods.length) seen.moods++;
      if (moodMap(moodKeyOf(tr), moods).length > 1) seen.kinked++;
      if (timing.tempoMap) seen.tempoMaps++;
      try {
        const b = bakeLane(snap, 'a', { durationSeconds: D, errorTarget: 1e-4 });
        const m = buildLaneModel(tr, timing, moods, D);
        seen.steps += b.steps; seen.merged += b.mergedJumps; seen.timed += b.timedChords; seen.clipped += b.keysAfterEnd ? 1 : 0; seen.baked++;
        worstAudit = Math.max(worstAudit, b.maxErrorInitial, b.maxErrorAfterOneSave); worstModel = Math.max(worstModel, b.modelMaxDifference);
        if (!(b.maxErrorInitial <= 1e-4 && b.maxErrorAfterOneSave <= 1e-4)) failures.push(`${where}: audit ${b.maxErrorInitial} / ${b.maxErrorAfterOneSave}`);
        const saved = savedKeys(b.nativeKeys);
        for (const [name, keys] of [['written', b.nativeKeys], ['saved', saved]] as const) {
          if (!keys.every((k, i) => i === 0 || k[0] > keys[i - 1][0])) failures.push(`${where}: ${name} keys are not strictly ordered`);
          const far = againstPlayback(tr, timing, D, keys, m.steps, m.guard, timingSeconds(D), moods);
          worstOff = Math.max(worstOff, far.off);
          if (far.off > 1e-4 + 2e-7) failures.push(`${where}: ${name} keys are ${far.off.toExponential(2)} off playback at ${far.at.toFixed(7)} s · source keys there ${JSON.stringify(tr.keys.filter((k) => Math.abs(beatToSeconds(timing, k[0]) - far.at) < 0.003))} @ ${JSON.stringify(tr.keys.filter((k) => Math.abs(beatToSeconds(timing, k[0]) - far.at) < 0.003).map((k) => +beatToSeconds(timing, k[0]).toFixed(7)))} · native keys there ${JSON.stringify(keys.filter((k) => Math.abs(k[0] * D - far.at) < 0.0015).map((k) => [+(k[0] * D).toFixed(7), k[1]]))} · windows ${JSON.stringify(m.steps.filter((z) => Math.abs(z.at - far.at) < 0.004).map((z) => [+z.t0.toFixed(7), +z.t1.toFixed(7)]))}`);
        }
        for (const count of [2, 3, 5]) {
          const c = bakeChoiceLane(snap, 'a', D, count);
          if (!c.nativeTimes.every((x, i) => i === 0 || x > c.nativeTimes[i - 1])) failures.push(`${where}: choice of ${count} — switches not strictly ordered`);
        }
      } catch (e) {
        failures.push(`${where}: ${(e as Error).message}${explain(tr, timing, D, moods)}`);
      }
    }
    if (process.env.FUZZ_LANES) console.log(`[fuzz bend] ${seen.baked} baked of ${LANES} · ${failures.length} failures · ${JSON.stringify(seen)} · worst audit ${worstAudit.toExponential(3)} · worst off playback ${worstOff.toExponential(3)} · worst model ${worstModel.toExponential(3)}`);
    expect(failures.slice(0, 12)).toEqual([]);
    if (!process.env.FUZZ_SEED) {
      // the vocabulary really was exercised — bends of both signs, a hair off straight, a hair off ±1, across tempo changes, under mood kinks
      // (about half of what the default 240 lanes show, scaled with FUZZ_LANES)
      const at = (n: number) => (n * LANES) / 240;
      const want = { bends: 7000, up: 3500, down: 3500, nearStraight: 1000, nearEase: 1000, notBends: 400, bendsAcrossTempo: 30, moods: 40, kinked: 25, tempoMaps: 40, steps: 4000, merged: 1200, timed: 4000, clipped: 10 };
      const short = Object.entries(want).filter(([k, n]) => !(seen[k as keyof typeof seen] > at(n))).map(([k, n]) => `${k} ${seen[k as keyof typeof seen]} (want > ${at(n)})`);
      expect(short).toEqual([]);
    }
  }, 120_000);
});

// ---------- the proof by binary search [0.25.0] ----------

/** Its own seed stream (from 'sort' = 0x736f7274 up): the two families above keep their lanes. */
const SORTED_STREAM = 0x736f7274;

/** What a proof gave: its samples and worst difference, or its refusal word for word. */
function proofOf(fn: () => { samples: number; maxDifference: number }): { samples: number; maxDifference: number } | { code: string; message: string } {
  try { return fn(); } catch (e) { return { code: (e as { code?: string }).code ?? 'THROWN', message: (e as Error).message }; }
}
const sameProof = (a: ReturnType<typeof proofOf>, b: ReturnType<typeof proofOf>) => ('code' in a || 'code' in b
  ? 'code' in a && 'code' in b && a.code === b.code && a.message === b.message
  : Object.is(a.samples, b.samples) && Object.is(a.maxDifference, b.maxDifference));

const EASE_STREAM = 0x65617365;
const easeDraw = (r: () => number, slices: Set<string>): string | undefined => {
  const x = r();
  if (x < 0.25) return oldMode(r);
  if (x < 0.35) return bendDraw(r);
  if (x < 0.50) return `ease:${3 * r()},${3 * r()}`;
  if (x < 0.60) return `ease:${Math.round(r() * 3000) / 1000},${Math.round(r() * 3000) / 1000}`;
  if (x < 0.68) return ['ease:0,0', 'ease:0,3', 'ease:3,0', 'ease:3,3', 'ease:1,1'][Math.floor(r() * 5)];
  // Draw each half from integer thousandths. `2 - a` usually writes extra binary-roundoff digits,
  // and misses the three-decimal pairs whose tiny nonzero q2 breaks an unguarded quadratic root.
  if (x < 0.76) { const k = Math.floor(r() * 2001); return `ease:${k / 1000},${(2000 - k) / 1000}`; }
  if (x < 0.82) { const edge = r() < 0.5 ? 0 : 3, other = r() * 3; return r() < 0.5 ? easeString(edge, other) : easeString(other, edge); }
  if (x < 0.88) {
    const s0 = r() * 3, s1 = r() * 3, a = 0.000001 + r() * 0.999998;
    const sliced = r() < 0.5 ? easeHeadSlopes(s0, s1, a) : easeTailSlopes(s0, s1, a);
    const mode = easeString(...(sliced ?? [s0, s1] as [number, number]));
    if (sliced) slices.add(mode);
    return mode;
  }
  if (x < 0.94) return ['ease:3.0004,-0.0004', 'ease:7,-2', 'ease:4,4', 'ease:-1,1'][Math.floor(r() * 4)];
  return ['ease:', 'ease:1', 'ease:1,', 'ease:,1', 'ease:a,b', 'ease:1,2,3', 'ease:NaN,1', 'ease:Infinity,0', 'ease:0.5;0.5'][Math.floor(r() * 9)];
};
const easeValue = (r: () => number, prev: number) => {
  const x = r();
  if (x < 0.22) return 0;
  if (x < 0.44) return 1;
  if (x < 0.56) return prev;
  if (x < 0.76) return Math.max(0, Math.min(1, prev + (r() < 0.5 ? -1 : 1) * (r() < 0.5 ? 0.001 : 0.002)));
  return Math.round(r() * 1000) / 1000;
};

describe('the exporter against general EASE lanes [0.26.0]', () => {
  const LANES = Number(process.env.FUZZ_LANES) || 240;
  const LAYERS = [8, 27.399999618530273, 109.56666564941406, 124.76667022705078, 169.6999969482422, 300.25];
  it(`bakes ${LANES} ease lanes against playback and agrees with the scan proof`, async () => {
    const failures: string[] = [];
    const seen = { baked: 0, eases: 0, fullDigits: 0, threeDecimals: 0, corners: 0, edges: 0, line2: 0, slices: 0, clamped: 0, malformed: 0, namedAsEase: 0, nearFlat: 0, notEases: 0, easesAcrossTempo: 0, moods: 0, kinked: 0, tempoMaps: 0, steps: 0, merged: 0, timed: 0, clipped: 0 };
    let worstAudit = 0, worstOff = 0, worstModel = 0;
    for (let seed = 1; seed <= LANES; seed++) {
      // Let Vitest deliver progress acknowledgements during the long 3,000-lane run.
      if (seed % 100 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      if (process.env.FUZZ_SEED && Number(process.env.FUZZ_SEED) !== seed) continue;
      const r = rng(seed * 104729 + EASE_STREAM + (Number(process.env.FUZZ_SALT) || 0));
      const D = float32(LAYERS[seed % LAYERS.length]), bpm = 80 + Math.floor(r() * 100);
      const timing: EvalTiming = r() < 0.35 ? tempoMapOf(r, D, bpm) : { beatDur: 60 / bpm };
      const lastBeat = (D / (60 / bpm)) * (r() < 0.25 ? 1.05 : 0.2 + r() * 0.6);
      const sliceModes = new Set<string>(), draw: Draw = r => easeDraw(r, sliceModes);
      const tr: EvalTrack = { id: 'a', name: `ease ${seed}`, smooth: r() < 0.5,
        keys: nastyLane(r, Math.min(lastBeat, 60 + r() * 120), draw, r => r() < 0.5 ? 'stepped' : draw(r), easeValue) };
      const moods = r() < 0.4 ? monotoneMoods(r, moodKeyOf(tr)) : [];
      const snap: EvalSnapshot = { evaluatorVersion: EVALUATOR_VERSION, songId: 's', songTitle: 'S', durationSeconds: D, timing, tracks: [tr], groups: [], moods, capturedAt: '' };
      if (timing.tempoMap) seen.tempoMaps++;
      if (moods.length) seen.moods++;
      if (moodMap(moodKeyOf(tr), moods).length > 1) seen.kinked++;
      const changes = (timing.tempoMap ?? []).map(x => x.start).filter(x => x > 0);
      for (let i = 0; i + 1 < tr.keys.length; i++) {
        const k = tr.keys[i], next = tr.keys[i + 1], dv = Math.abs(next[1] - k[1]);
        if (dv > 1e-12 && dv <= 0.002 + 1e-12) seen.nearFlat++;
        const slopes = easeSlopes(k[2]);
        if (slopes) {
          seen.eases++;
          const raw = k[2]!.slice(5).split(','), values = raw.map(Number);
          if (raw.every(x => /^-?\d+(?:\.\d{1,3})?$/.test(x))) seen.threeDecimals++; else seen.fullDigits++;
          if (slopes.every(v => v === 0 || v === 3)) seen.corners++;
          else if (slopes.some(v => v === 0 || v === 3)) seen.edges++;
          if (Math.abs(slopes[0] + slopes[1] - 2) < 1e-12) seen.line2++;
          if (sliceModes.has(k[2]!)) seen.slices++;
          if (values.some((v, i) => v !== slopes[i])) seen.clamped++;
          if ((slopes[0] === 0 && (slopes[1] === 0 || slopes[1] === 3)) || (slopes[0] === 3 && slopes[1] === 0) || (slopes[0] === 1 && slopes[1] === 1)) seen.namedAsEase++;
          const t0 = beatToSeconds(timing, k[0]), t1 = beatToSeconds(timing, next[0]);
          if (t0 < D && changes.some(x => x > t0 && x < t1)) seen.easesAcrossTempo++;
        } else {
          seen.notEases++;
          if (k[2]?.startsWith('ease:')) seen.malformed++;
        }
      }
      try {
        const b = bakeLane(snap, 'a', { durationSeconds: D, errorTarget: 1e-4 });
        const m = buildLaneModel(tr, timing, moods, D);
        seen.baked++; seen.steps += b.steps; seen.merged += b.mergedJumps; seen.timed += b.timedChords; seen.clipped += b.keysAfterEnd ? 1 : 0;
        worstAudit = Math.max(worstAudit, b.maxErrorInitial, b.maxErrorAfterOneSave);
        worstModel = Math.max(worstModel, b.modelMaxDifference);
        if (b.maxErrorInitial > 1e-4 || b.maxErrorAfterOneSave > 1e-4) failures.push(`ease seed ${seed}: audit`);
        if (!sameProof(proofOf(() => verifyLaneModel(m, tr, timing, moods, undefined, 'sorted')), proofOf(() => verifyLaneModel(m, tr, timing, moods, undefined, 'scan')))) failures.push(`ease seed ${seed}: proof differs`);
        for (const keys of [b.nativeKeys, savedKeys(b.nativeKeys)]) {
          if (!keys.every((k, i) => i === 0 || k[0] > keys[i - 1][0])) failures.push(`ease seed ${seed}: key order`);
          const far = againstPlayback(tr, timing, D, keys, m.steps, m.guard, timingSeconds(D), moods);
          worstOff = Math.max(worstOff, far.off);
          if (far.off > 1e-4 + 2e-7) failures.push(`ease seed ${seed}: off ${far.off} at ${far.at}`);
        }
        for (const count of [2, 3, 5]) {
          const c = bakeChoiceLane(snap, 'a', D, count);
          if (!c.nativeTimes.every((x, i) => i === 0 || x > c.nativeTimes[i - 1])) failures.push(`ease seed ${seed}: choice order`);
        }
      } catch (e) { failures.push(`ease seed ${seed}: ${(e as Error).message}${explain(tr, timing, D, moods)}`); }
    }
    if (process.env.FUZZ_LANES) console.log(`[fuzz ease] ${seen.baked} baked of ${LANES} · ${failures.length} failures · ${JSON.stringify(seen)} · worst audit ${worstAudit.toExponential(3)} · worst off playback ${worstOff.toExponential(3)} · worst model ${worstModel.toExponential(3)}`);
    expect(failures.slice(0, 12)).toEqual([]);
    if (!process.env.FUZZ_SEED) {
      expect(seen.baked).toBe(LANES);
      const at = (n: number) => (n * LANES) / 240;
      const want = { eases: 3500, fullDigits: 1200, threeDecimals: 1800, corners: 300, edges: 300, line2: 300, slices: 250, clamped: 250, malformed: 250, namedAsEase: 300, nearFlat: 600, notEases: 2000, easesAcrossTempo: 15, moods: 35, kinked: 20, tempoMaps: 35, steps: 2000, merged: 600, timed: 2000, clipped: 5 };
      const short = Object.entries(want).filter(([k, n]) => !(seen[k as keyof typeof seen] > at(n))).map(([k, n]) => `${k} ${seen[k as keyof typeof seen]} (want > ${at(n)})`);
      expect(short).toEqual([]);
    }
  }, 180_000);
});

/**
 * The baker's proof reads playback by a binary search (verifyLaneModel's 'sorted', its default — what bakeLane and
 * bakeChoiceLane run) where playback itself scans. On every lane of both vocabularies above — cuts, stacks, strobes,
 * bends of every sort and strings that are none, tempo maps, mood stacks — the two proofs must agree Object.is on the
 * samples and the worst difference, and word for word on a refusal; so must a copy of the model broken by hand (a piece
 * nudged by 2e-9 … 0.3, or a NaN put in), which the proof must refuse — or pass — the same way both times.
 */
describe('the proof by binary search is the proof by scan, on lanes nobody drew on purpose [0.25.0]', () => {
  const LAYERS = [8, 27.399999618530273, 109.56666564941406, 124.76667022705078, 169.6999969482422, 300.25];
  const LANES = Number(process.env.FUZZ_LANES) || 240;                                  // FUZZ_LANES / FUZZ_SALT / FUZZ_SEED as above
  it(`proves ${LANES} lanes of both vocabularies alike, sample for sample and refusal for refusal`, async () => {
    const failures: string[] = [];
    const seen = { models: 0, modelRefused: 0, bent: 0, moods: 0, tempoMaps: 0, samples: 0, brokenRefused: 0, brokenPassed: 0 };
    for (let seed = 1; seed <= LANES; seed++) {
      // Let Vitest deliver progress acknowledgements during the long 3,000-lane run.
      if (seed % 100 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      if (process.env.FUZZ_SEED && Number(process.env.FUZZ_SEED) !== seed) continue;
      const r = rng(seed * 104729 + SORTED_STREAM + (Number(process.env.FUZZ_SALT) || 0));
      const D = float32(LAYERS[seed % LAYERS.length]);
      const bpm = 80 + Math.floor(r() * 100);
      const timing: EvalTiming = r() < 0.35 ? tempoMapOf(r, D, bpm) : { beatDur: 60 / bpm };
      const lastBeat = (D / (60 / bpm)) * (r() < 0.25 ? 1.05 : 0.2 + r() * 0.6);
      const bent = r() < 0.5;
      const tr: EvalTrack = { id: 'a', name: `sorted ${seed}`, smooth: r() < 0.5, keys: bent ? nastyLane(r, Math.min(lastBeat, 60 + r() * 120), bendDraw, bendStrobe) : nastyLane(r, Math.min(lastBeat, 60 + r() * 120)) };
      const moods = r() < 0.4 ? monotoneMoods(r, moodKeyOf(tr)) : [];
      if (bent) seen.bent++;
      if (moods.length) seen.moods++;
      if (timing.tempoMap) seen.tempoMaps++;
      const where = `sorted seed ${seed} (D ${D}, ${tr.keys.length} keys, smooth ${tr.smooth}, ${bent ? 'bends' : 'old modes'}, ${timing.tempoMap ? 'tempo map' : `${bpm} bpm`}, ${moods.length} moods)`;
      let m: ReturnType<typeof buildLaneModel>;
      try { m = buildLaneModel(tr, timing, moods, D); } catch { seen.modelRefused++; continue; }
      seen.models++;
      const sorted = proofOf(() => verifyLaneModel(m, tr, timing, moods, undefined, 'sorted'));
      const scan = proofOf(() => verifyLaneModel(m, tr, timing, moods, undefined, 'scan'));
      const byDefault = proofOf(() => verifyLaneModel(m, tr, timing, moods));
      if (!sameProof(sorted, scan) || !sameProof(byDefault, scan)) failures.push(`${where}: sorted ${JSON.stringify(sorted)} · default ${JSON.stringify(byDefault)} · scan ${JSON.stringify(scan)}`);
      if ('samples' in scan) seen.samples += scan.samples;
      // the same model broken by hand, one piece
      const at = Math.floor(r() * m.pieces.length);
      const nudge = r() < 0.2 ? Number.NaN : (r() < 0.5 ? -1 : 1) * [2e-9, 1e-6, 1e-3, 0.3][Math.floor(r() * 4)];
      const p = m.pieces[at];
      const q = p.kind === 'const' ? { ...p, value: p.value + nudge } : p.kind === 'ramp' ? { ...p, v1: p.v1 + nudge } : { ...p, beta: p.beta + nudge };
      const wrong = { ...m, pieces: m.pieces.map((x, i) => (i === at ? q : x)) };
      const bs = proofOf(() => verifyLaneModel(wrong, tr, timing, moods, undefined, 'sorted'));
      const bc = proofOf(() => verifyLaneModel(wrong, tr, timing, moods, undefined, 'scan'));
      if (!sameProof(bs, bc)) failures.push(`${where}: broken at piece ${at} (${p.kind}, ${nudge}) — sorted ${JSON.stringify(bs)} · scan ${JSON.stringify(bc)}`);
      if ('code' in bc) seen.brokenRefused++; else seen.brokenPassed++;
    }
    if (process.env.FUZZ_LANES) console.log(`[fuzz sorted] ${seen.models} proven of ${LANES} · ${failures.length} failures · ${JSON.stringify(seen)}`);
    expect(failures.slice(0, 12)).toEqual([]);
    if (!process.env.FUZZ_SEED) {
      // both vocabularies, tempo maps, moods, and broken models refused as well as passed (scaled with FUZZ_LANES)
      const at = (n: number) => (n * LANES) / 240;
      const want = { models: 200, bent: 80, moods: 60, tempoMaps: 50, samples: 20_000, brokenRefused: 60, brokenPassed: 10 };
      const short = Object.entries(want).filter(([k, n]) => !(seen[k as keyof typeof seen] > at(n))).map(([k, n]) => `${k} ${seen[k as keyof typeof seen]} (want > ${at(n)})`);
      expect(short).toEqual([]);
    }
  }, 120_000);
});
