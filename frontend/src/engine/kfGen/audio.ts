/**
 * AUDIO — shapes read from the song itself: the analysed drums, the sung words, an analysis lane,
 * a CURVE LAB behaviour (the four GENERATOR sources that came first), ANALYSIS band hits, an
 * envelope follower, onsets and a sample-and-hold.
 */
import { FPS, type Analysis, type CurveKey } from '../analysis';
// the pure curve tables — never ../curves, which reaches the stores, the log and the live state (workerPurity.test.ts)
import { BEHAVIORS, EASINGS, RECIPES } from '../curveMath';
import type { KfPoint } from '../state';
import { DEFAULT_DRUMS, drumKeys, frameCurveKeys, wordEnvelopeKeys, type DrumSpec } from './legacy';
import { beatFmt, beatsFmt, bool, num, pMax, pMin, str } from './params';
import { clamp01, lerp, traceKeys } from './util';
import type { GenContext, GeneratorDef, GenParams, ParamDef, ParamOption } from './types';

/** The analysis lanes a generator can read, and the curve each one is. */
export const ANALYSIS_LANES: readonly string[] = ['ENERGY', 'VOCAL', 'LOW', 'BASS', 'MID', 'HIGH', 'BRIGHTNESS', 'DENSITY'];
const LANE_KEY: Record<string, CurveKey> = { ENERGY: 'energy', VOCAL: 'vocal', LOW: 'low', BASS: 'bass', MID: 'mid', HIGH: 'high', BRIGHTNESS: 'brightness', DENSITY: 'density' };
/** CURVE LAB lanes a behaviour can run on: the curve lanes plus the three event lanes. */
export const BEHAVIOR_LANES: readonly string[] = [...ANALYSIS_LANES, 'KICK', 'SNARE', 'HAT'];

export function laneCurve(A: Analysis, lane: string): Float32Array {
  return A.C[LANE_KEY[lane] ?? 'energy'] ?? A.C.energy;
}

const envParams = (): ParamDef[] => [
  { type: 'range', key: 'attack', label: 'ATTACK', default: 0, min: 0, max: 2, step: 0.05, fmt: beatsFmt, hint: 'beats before the hit to rise' },
  { type: 'range', key: 'hold', label: 'HOLD', default: 0.25, min: 0, max: 2, step: 0.05, fmt: beatsFmt, hint: 'beats held at the peak' },
  { type: 'range', key: 'release', label: 'RELEASE', default: 1, min: 0.05, max: 4, step: 0.05, fmt: beatsFmt, hint: 'beats to fall back' },
  pMin(), pMax(),
  { type: 'toggle', key: 'byIntensity', label: 'SCALE BY HIT STRENGTH', default: true },
];
const drumSpec = (p: GenParams, source: DrumSpec['source'] = 'KICK'): DrumSpec => ({ ...DEFAULT_DRUMS(), source, attack: num(p, 'attack'), hold: num(p, 'hold', 0.25), release: num(p, 'release', 1), min: num(p, 'min'), max: num(p, 'max', 1), byIntensity: bool(p, 'byIntensity', true) });

/** Hits at song seconds, shaped like DRUMS (attack / hold / release, scaled by strength). */
function hitEnvelope(ctx: GenContext, times: readonly { t: number; i: number }[], spec: DrumSpec): KfPoint[] {
  const A = ctx.A;
  if (!A) return [];
  const fake = { ...A, events: { KICK: times.map((h) => ({ t: h.t, dur: 0.05, intensity: h.i, curve: [] })), SNARE: [], HAT: [] } } as Analysis;
  return drumKeys(fake, { ...spec, source: 'KICK' }, ctx.range);
}

/** Frame index of a beat on the analysis clock. */
const frameAt = (ctx: GenContext, b: number, n: number) => Math.max(0, Math.min(n - 1, Math.round(ctx.beatToSeconds(b) * FPS)));

const lanePick = (d = 'ENERGY'): ParamDef => ({ type: 'analysisLane', key: 'lane', label: 'LANE', default: d });
const easingOptions = (): ParamOption[] => [['lane', 'AS IN CURVE LAB'], ...EASINGS.filter((e) => e.fn).map((e): ParamOption => [e.name, e.name]), ...RECIPES.map((r): ParamOption => [r, r])];

export function audioDefs(): GeneratorDef[] {
  return [
    {
      id: 'drums', name: 'DRUMS', category: 'AUDIO', blurb: 'an envelope on every analysed kick, snare or hat', legacy: { source: 'drums' },
      needs: ['analysis'],
      params: [{ type: 'chips', key: 'source', label: 'HITS', default: 'KICK', options: [['KICK', 'KICK'], ['SNARE', 'SNARE'], ['HAT', 'HAT'], ['ALL', 'ALL']] }, ...envParams()],
      run: (ctx, p) => (ctx.A ? drumKeys(ctx.A, drumSpec(p, str(p, 'source', 'KICK') as DrumSpec['source']), ctx.range) : []),
    },
    {
      id: 'lyrics', name: 'LYRICS', category: 'AUDIO', blurb: 'an envelope on every sung word', legacy: { source: 'lyrics' },
      needs: ['analysis', 'lyrics'],
      params: envParams(),
      run: (ctx, p) => (ctx.A && ctx.words.length ? wordEnvelopeKeys(ctx.words, drumSpec(p), ctx.range, ctx.A) : []),
    },
    {
      id: 'analysis', name: 'ANALYSIS', category: 'AUDIO', blurb: 'an analysis lane sampled every few beats', legacy: { source: 'analysis' },
      needs: ['analysis'],
      params: [lanePick('ENERGY'), { type: 'range', key: 'everyBeats', label: 'EVERY', default: 2, min: 0.25, max: 8, step: 0.25, fmt: (v) => `${v} b` }],
      run: (ctx, p) => {
        const A = ctx.A;
        if (!A) return [];
        const raw = laneCurve(A, str(p, 'lane', 'ENERGY'));
        const every = Math.max(0.25, num(p, 'everyBeats', 2));
        const out: KfPoint[] = [];
        for (let b = ctx.range.from; b <= ctx.range.to + 1e-9; b += every) out.push([Math.min(b, ctx.range.to), Math.round(raw[frameAt(ctx, Math.min(b, ctx.range.to), raw.length)] * 100) / 100, 'smooth']);
        return out;
      },
    },
    {
      id: 'behavior', name: 'BEHAVIOR', category: 'AUDIO', blurb: 'a CURVE LAB behaviour baked as keys — event shape and blend layer from CURVE LAB', legacy: { source: 'behavior' },
      needs: ['analysis'],
      params: [
        { type: 'select', key: 'lane', label: 'LANE', default: 'ENERGY', options: BEHAVIOR_LANES.map((l): ParamOption => [l, l]) },
        { type: 'select', key: 'behavior', label: 'BEHAVIOR', default: 'lane', options: () => [['lane', 'AS IN CURVE LAB'], ...BEHAVIORS.map((b): ParamOption => [b, b])] },
        { type: 'select', key: 'easing', label: 'EASING', default: 'lane', options: easingOptions },
        pMin(), pMax(),
        { type: 'range', key: 'detail', label: 'DETAIL', default: 0.01, min: 0.002, max: 0.08, step: 0.002, fmt: (v) => (v <= 0.006 ? 'fine' : v <= 0.02 ? 'normal' : v <= 0.05 ? 'loose' : 'coarse'), hint: 'fine keeps every wiggle (many keys) · coarse keeps the corners' },
      ],
      run: (ctx, p) => {
        if (!ctx.A || !ctx.behavior) return [];
        const got = ctx.behavior({ lane: str(p, 'lane', 'ENERGY'), behavior: str(p, 'behavior', 'lane'), easing: str(p, 'easing', 'lane') });
        return got ? frameCurveKeys(ctx.A, got.curve, { min: num(p, 'min'), max: num(p, 'max', 1), detail: num(p, 'detail', 0.01) }, ctx.range, got.stepped) : [];
      },
    },
    {
      id: 'band-hits', name: 'BAND HITS', category: 'AUDIO', blurb: 'an envelope on every hit of an ANALYSIS band',
      needs: ['analysis', 'bands'],
      params: [{ type: 'select', key: 'band', label: 'BAND', default: '', options: (ctx) => [['', 'FIRST WITH HITS'], ...ctx.bands.map((b): ParamOption => [b.id, `${b.name}${b.hits?.length ? ` · ${b.hits.length} hits` : ' · no hits'}`])] }, ...envParams()],
      run: (ctx, p) => {
        const want = str(p, 'band');
        const band = ctx.bands.find((b) => b.id === want && b.hits?.length) ?? ctx.bands.find((b) => b.hits?.length);
        return band ? hitEnvelope(ctx, (band.hits ?? []).map((t) => ({ t, i: 1 })), drumSpec(p)) : [];
      },
    },
    {
      id: 'envelope-follower', name: 'ENVELOPE FOLLOWER', category: 'AUDIO', blurb: 'an analysis lane followed with its own attack and release',
      needs: ['analysis'],
      params: [lanePick('ENERGY'), { type: 'range', key: 'attack', label: 'ATTACK', default: 10, min: 1, max: 500, step: 1, fmt: (v) => `${Math.round(v)} ms`, hint: 'how fast it follows a rise' }, { type: 'range', key: 'release', label: 'RELEASE', default: 250, min: 10, max: 3000, step: 10, fmt: (v) => `${Math.round(v)} ms`, hint: 'how slowly it lets go' }, { type: 'range', key: 'gain', label: 'GAIN', default: 1.5, min: 0.25, max: 4, step: 0.05, fmt: (v) => `×${v.toFixed(2)}` }, { type: 'range', key: 'threshold', label: 'THRESHOLD', default: 0.1, min: 0, max: 0.9, step: 0.01, hint: 'anything quieter reads as nothing' }, pMin(), pMax()],
      run: (ctx, p) => {
        const A = ctx.A;
        if (!A) return [];
        const x = laneCurve(A, str(p, 'lane', 'ENERGY'));
        const n = x.length;
        if (!n) return [];
        const dt = 1 / FPS;
        const att = 1 - Math.exp(-dt / Math.max(1e-3, num(p, 'attack', 10) / 1000));
        const rel = 1 - Math.exp(-dt / Math.max(1e-3, num(p, 'release', 250) / 1000));
        const thr = Math.min(0.95, num(p, 'threshold', 0.1)), gain = num(p, 'gain', 1.5);
        const lo = num(p, 'min'), hi = num(p, 'max', 1);
        const i0 = Math.max(0, frameAt(ctx, ctx.range.from, n) - FPS * 3), i1 = frameAt(ctx, ctx.range.to, n);
        const env = new Float32Array(n);
        let y = x[i0];
        for (let i = i0; i <= i1; i++) { const v = x[i]; y += (v - y) * (v > y ? att : rel); env[i] = y; }
        const at = (b: number) => { const s = ctx.beatToSeconds(b) * FPS; const i = Math.max(i0, Math.min(i1, Math.floor(s))); const f = Math.max(0, Math.min(1, s - i)); const e = env[i] + (env[Math.min(i1, i + 1)] - env[i]) * f; return lerp(lo, hi, clamp01(((e - thr) / (1 - thr)) * gain)); };
        const beatsPerFrame = Math.max(1e-3, ctx.secondsToBeat(ctx.beatToSeconds(ctx.range.from) + dt) - ctx.range.from);
        return traceKeys(at, ctx.range.from, ctx.range.to, beatsPerFrame, 0.004);
      },
    },
    {
      id: 'onset-pulses', name: 'ONSET PULSES', category: 'AUDIO', blurb: 'a hit wherever something new starts in the audio (spectral flux peaks)',
      needs: ['analysis'],
      params: [{ type: 'range', key: 'threshold', label: 'THRESHOLD', default: 0.35, min: 0.05, max: 0.95, step: 0.01, hint: 'how strong an onset must be (of the song\'s strongest)' }, { type: 'beats', key: 'gap', label: 'MIN GAP', default: 0.125, options: [1 / 16, 1 / 8, 1 / 4, 1 / 2, 1], fmt: beatFmt, hint: 'the closest two hits may be' }, ...envParams()],
      run: (ctx, p) => {
        const A = ctx.A;
        if (!A || !A.flux.length) return [];
        const f = A.flux;
        let mx = 0;
        for (let i = 0; i < f.length; i++) if (f[i] > mx) mx = f[i];
        if (!(mx > 0)) return [];
        const thr = num(p, 'threshold', 0.35), gap = Math.max(1 / 64, num(p, 'gap', 0.125));
        const peaks: { b: number; t: number; i: number }[] = [];
        for (let i = 1; i + 1 < f.length; i++) {
          const v = f[i] / mx;
          if (v >= thr && f[i] > f[i - 1] && f[i] >= f[i + 1]) peaks.push({ t: i / FPS, b: ctx.secondsToBeat(i / FPS), i: v });
        }
        // strongest first: a peak closer than the gap to one already kept goes
        const kept: typeof peaks = [];
        for (const pk of [...peaks].sort((a, b) => b.i - a.i || a.t - b.t)) if (kept.every((k) => Math.abs(k.b - pk.b) >= gap)) kept.push(pk);
        return hitEnvelope(ctx, kept.map((k) => ({ t: k.t, i: k.i })), drumSpec(p));
      },
    },
    {
      id: 'sample-hold', name: 'SAMPLE & HOLD', category: 'AUDIO', blurb: 'an analysis lane read every few beats and held',
      needs: ['analysis'],
      params: [lanePick('ENERGY'), { type: 'beats', key: 'every', label: 'EVERY', default: 1, options: [0.25, 0.5, 1, 2, 4, 8], fmt: beatFmt }, { type: 'chips', key: 'how', label: 'READ', default: 'average', options: [['average', 'AVERAGE'], ['point', 'AT THE STEP']] }, pMin(), pMax()],
      run: (ctx, p) => {
        const A = ctx.A;
        if (!A) return [];
        const x = laneCurve(A, str(p, 'lane', 'ENERGY'));
        if (!x.length) return [];
        const every = Math.max(1 / 16, num(p, 'every', 1)), avg = str(p, 'how', 'average') === 'average';
        const lo = num(p, 'min'), hi = num(p, 'max', 1);
        const out: KfPoint[] = [];
        for (let b = ctx.range.from; b < ctx.range.to - 1e-9 && out.length < 200000; b += every) {
          const i0 = frameAt(ctx, b, x.length), i1 = Math.max(i0, frameAt(ctx, Math.min(ctx.range.to, b + every), x.length) - 1);
          let v = x[i0];
          if (avg) { let s = 0; for (let i = i0; i <= i1; i++) s += x[i]; v = s / (i1 - i0 + 1); }
          out.push([b, lerp(lo, hi, clamp01(v)), 'stepped']);
        }
        return out;
      },
    },
  ];
}
