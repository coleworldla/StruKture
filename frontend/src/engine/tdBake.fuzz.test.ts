/**
 * The TouchDesigner baker against lanes nobody drew on purpose.
 *
 * The same vocabulary the LightAct export is held to (lightactBake.fuzz.test.ts): keys stacked on one beat, hair gaps,
 * strobes, eases and bends of every sort, Hermite ease pairs, tempo maps and moods — seeded, so a failure reproduces —
 * at the time rates TouchDesigner runs at, into parameter ranges both ways round. Every lane is held to what the bake
 * promises, judged again independently of the baker's own audit:
 *   - it bakes within 1e-4 of the range at every frame, or refuses with FIDELITY_LIMIT naming the lane;
 *   - TouchDesigner (tdEval, measured) at 5000 random frames agrees with playback within the target (frames within
 *     2 ms of one of the lane's jumps are the bake's `timed` frames and are left out, as there);
 *   - the keys strictly increase as TouchDesigner holds them (float32 frame positions), the last two hold one value,
 *     and the scene's range (tdSceneEnd: the closing key plus 10 s) is a whole number of frames — TouchDesigner plays
 *     each channel over that range, as the judge here does;
 *   - a choice of 2, 3 or 5 options shows the lane's band at every frame.
 * FUZZ_LANES=n for a long hunt, FUZZ_SEED=n to look at one lane, FUZZ_SALT=n for another stream.
 */
import { describe, expect, it } from 'vitest';
import { BakeError } from './lightactBake';
import { bendMode, evaluateScalarSorted, moodKeyOf, MIN_SEGMENT_BEATS, segmentMode, type EvalMood, type EvalTiming, type EvalTrack } from './parameterEvaluation';
import type { KfPoint } from './state';
import { beatToSeconds } from './tempoMap';
import { disguiseBand } from './disguiseBake';
import { makeTdEvaluator, tdKeyX, tdSceneEnd } from './tdEval';
import { TD_TARGET, bakeTdChoice, bakeTdValue } from './tdBake';

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const HAIRS = [0, 0, 0, 1e-7, 5e-7, 1e-6, 2e-6, 1e-5, 1e-4, 0.001, 0.0016, 0.002, 0.005];
const RATES = [24, 25, 30, 50, 59.94, 60, 60, 60];
const LAYERS = [8, 27.399999618530273, 109.56666564941406, 124.76667022705078, 169.6999969482422, 300.25];

/** a key's mode: the old modes, bends both ways, Hermite pairs, and strings that are no mode at all */
function drawMode(r: () => number): string | undefined {
  const x = r(), sign = r() < 0.5 ? -1 : 1;
  if (x < 0.40) return [undefined, undefined, 'linear', 'smooth', 'easein', 'easeout', 'stepped', 'stepped'][Math.floor(r() * 8)];
  if (x < 0.65) return bendMode(sign * r());
  if (x < 0.75) return `bend:${sign * (1 - r() * 0.003)}`;
  if (x < 0.92) return `ease:${(r() * 3).toFixed(3)},${(r() * 3).toFixed(3)}`;
  return ['bend:NaN', 'ease:', 'ease:x,1', 'bend:7'][Math.floor(r() * 4)];
}

/** a lane made of what editing leaves behind */
function nastyLane(r: () => number, lastBeat: number): KfPoint[] {
  const keys: KfPoint[] = [];
  const round = (v: number) => Math.round(v * 1000) / 1000;
  const value = (prev: number) => { const x = r(); return x < 0.22 ? 0 : x < 0.44 ? 1 : x < 0.56 ? prev : x < 0.62 ? Math.min(1, prev + 1e-5) : round(r()); };
  const key = (b: number, v: number) => { const m = drawMode(r); keys.push(m ? [b, v, m] : [b, v]); };
  let beat = r() < 0.5 ? 0 : round(r() * 4), v = value(0.5);
  key(beat, v);
  while (beat < lastBeat) {
    const what = r();
    if (what < 0.30) {
      for (let n = 1 + Math.floor(r() * 3); n > 0; n--) { v = value(v); key(beat, v); }
    } else if (what < 0.55) {
      beat = beat + HAIRS[Math.floor(r() * HAIRS.length)]; v = value(v); key(beat, v);
    } else if (what < 0.70) {
      const step = [0.125, 0.25, 0.5][Math.floor(r() * 3)];
      for (let n = 2 + Math.floor(r() * 8); n > 0; n--) { beat = round(beat + step); v = v > 0.5 ? 0 : 1; keys.push(r() < 0.6 ? [beat, v, 'stepped'] : [beat, v, drawMode(r) ?? 'linear']); }
    }
    beat = round(beat + [0.001, 0.01, 0.081, 0.25, 0.5, 1, 2.5, 8][Math.floor(r() * 8)]);
    v = value(v);
    key(beat, v);
  }
  return keys;
}

function tempoMapOf(r: () => number, D: number, bpm: number): EvalTiming {
  const starts = [0];
  for (let n = 1 + Math.floor(r() * 4); n > 0; n--) starts.push(Math.round(r() * D * 0.9 * 1000) / 1000);
  starts.sort((a, b) => a - b);
  const kept = starts.filter((s, i) => i === 0 || s - starts[i - 1] >= 0.01);
  return { beatDur: 60 / bpm, tempoMap: kept.map((start, i) => ({ start, bpm: i === 0 ? bpm : Math.round((60 + r() * 140) * 100) / 100, ...(i > 0 && r() < 0.4 ? { anchor: start } : {}) })) };
}

/** moods that may push a lane outside 0…1 are left out: they would (rightly) refuse the lane */
function moodsOf(r: () => number, tr: EvalTrack): EvalMood[] {
  const out: EvalMood[] = [];
  for (let n = 1 + Math.floor(r() * 2); n > 0; n--) { const gain = r() * 0.6, offset = r() * (1 - gain); out.push({ weight: r() < 0.15 ? 0 : 0.3 + r() * 0.7, mods: { [moodKeyOf(tr)]: { gain, offset, invert: r() < 0.3 } } }); }
  return out;
}

/** where the lane jumps, as the baker counts it */
function jumpsOf(tr: EvalTrack, timing: EvalTiming): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < tr.keys.length; i++) {
    const [b0, v0] = tr.keys[i], [b1, v1] = tr.keys[i + 1];
    if (v0 !== v1 && (segmentMode(tr.keys[i], tr.smooth) === 'stepped' || b1 - b0 < MIN_SEGMENT_BEATS)) out.push(beatToSeconds(timing, b1));
  }
  return out;
}

describe('the TouchDesigner baker against lanes nobody drew on purpose', () => {
  const LANES = Number(process.env.FUZZ_LANES) || 300;
  it(`bakes ${LANES} lanes at TouchDesigner's rates — each judged again at random frames against playback`, async () => {
    const failures: string[] = [];
    let baked = 0, refused = 0, cubic = 0, timed = 0, worst = 0, worstBetween = 0, switches = 0;
    for (let seed = 1; seed <= LANES; seed++) {
      if (seed % 20 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (process.env.FUZZ_SEED && Number(process.env.FUZZ_SEED) !== seed) continue;
      const r = rng(seed * 15485863 + 0x7464 + (Number(process.env.FUZZ_SALT) || 0));
      const D = Math.fround(LAYERS[seed % LAYERS.length]);
      const rate = RATES[Math.floor(r() * RATES.length)];
      const bpm = 80 + Math.floor(r() * 100);
      const timing: EvalTiming = r() < 0.35 ? tempoMapOf(r, D, bpm) : { beatDur: 60 / bpm };
      const lastBeat = (D / (60 / bpm)) * (r() < 0.25 ? 1.05 : 0.2 + r() * 0.6);
      const tr: EvalTrack = { id: 'a', name: `fuzz ${seed}`, smooth: r() < 0.5, keys: nastyLane(r, Math.min(lastBeat, 60 + r() * 120)) };
      const moods = r() < 0.3 ? moodsOf(r, tr) : [];
      const lo = r() < 0.4 ? 0 : Math.round((r() - 0.5) * 2000) / 10, hi = r() < 0.4 ? 1 : Math.round((r() - 0.5) * 2000) / 10;
      const where = `seed ${seed} (D ${D}, ${rate} fps, ${tr.keys.length} keys, smooth ${tr.smooth}, ${timing.tempoMap ? 'tempo map' : `${bpm} bpm`}, moods ${moods.length}, ${lo}..${hi})`;
      try {
        const b = bakeTdValue(tr, timing, moods, undefined, { lo, hi, durationSec: D, rate });
        baked++; cubic += b.cubicKeys; timed += b.timed; worst = Math.max(worst, b.worstError); worstBetween = Math.max(worstBetween, b.betweenFrames);
        if (!(b.worstError <= TD_TARGET)) failures.push(`${where}: audit ${b.worstError}`);
        const xs = b.keys.map((k) => tdKeyX(k.t, rate));
        if (!xs.every((x, i) => i === 0 || x > xs[i - 1])) failures.push(`${where}: keys are not strictly ordered as TouchDesigner holds them`);
        const [p, q] = b.keys.slice(-2);
        if (!(p.fn === 'constant' && q.fn === 'constant' && p.v === q.v)) failures.push(`${where}: not closed`);
        const end = tdSceneEnd([q.t], D), frames = rate * end;
        if (!(frames <= Math.ceil(frames) && Math.ceil(frames) - frames < 1e-9)) failures.push(`${where}: the scene's range is ${frames} frames, not a whole number`);
        const ev = makeTdEvaluator(b.keys, rate, end);
        const jumps = jumpsOf(tr, timing);
        const scale = Math.abs(hi - lo) || 1;
        const K = Math.floor(D * rate);
        for (let n = 0; n < 5000; n++) {
          const k = Math.floor(r() * (K + 1)), t = k / rate;
          if (t > D || jumps.some((j) => Math.abs(j - t) < 0.002)) continue;
          const err = Math.abs(Math.fround(ev.frame(k)) - (lo + (hi - lo) * evaluateScalarSorted(tr, timing, moods, t))) / scale;
          if (!(err <= TD_TARGET)) { failures.push(`${where}: frame ${k} (${t.toFixed(4)} s) is ${err.toExponential(2)} off playback`); break; }
        }
        for (const count of [2, 3, 5]) {
          const values = Array.from({ length: count }, (_, i) => i);
          const c = bakeTdChoice(tr, timing, moods, undefined, { values, durationSec: D, rate });
          switches += c.switches;
          const cev = makeTdEvaluator(c.keys, rate, tdSceneEnd([c.keys[c.keys.length - 1].t], D));
          for (let n = 0; n < 500; n++) {
            const k = Math.floor(r() * (K + 1)), t = k / rate;
            if (t > D) continue;
            const want = disguiseBand(evaluateScalarSorted(tr, timing, moods, t), count);
            if (cev.frame(k) !== want) { failures.push(`${where}: choice of ${count} shows ${cev.frame(k)} at frame ${k}, the lane ${want}`); break; }
          }
        }
      } catch (e) {
        if (e instanceof BakeError && e.code === 'FIDELITY_LIMIT' && e.message.startsWith(`${tr.name}: `) && e.trackId === 'a') { refused++; continue; }
        failures.push(`${where}: ${(e as Error).message}`);
      }
    }
    if (process.env.FUZZ_LANES) console.log(`[td fuzz] ${baked} baked, ${refused} refused of ${LANES} · ${failures.length} failures · cubic keys ${cubic} · timed ${timed} · worst ${worst.toExponential(3)} · between frames ${worstBetween.toExponential(3)} · switches ${switches}`);
    expect(failures.slice(0, 12)).toEqual([]);
    if (!process.env.FUZZ_SEED) expect([baked >= LANES * 0.97, cubic > 100, switches > 500]).toEqual([true, true, true]);
  }, 120_000);
});
