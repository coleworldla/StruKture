/** Strict, bounded inputs for automation. The existing panel and generator kernels remain unchanged. */
import { FPS } from './analysis';
import { resolveParams } from './kfGen/registry';
import { sourceLane } from './kfGen/lanes';
import { ANALYSIS_LANES } from './kfGen/audio';
import type { CurvePayload } from './curveTypes';
import type { GenContext, GeneratorDef, GenParams } from './kfGen/types';

export function validatedGeneratorParams(def: GeneratorDef, value: unknown, ctx: GenContext, curve?: (value: unknown) => CurvePayload): GenParams {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('params must be an object');
  const input = value as Record<string, unknown>, checked: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(input)) {
    const p = def.params.find(p => p.key === key);
    if (!p) throw new Error(`unknown ${def.id} setting: ${key}`);
    let valid = false;
    switch (p.type) {
      case 'range': case 'int': valid = typeof v === 'number' && Number.isFinite(v) && v >= p.min && v <= p.max && (p.type !== 'int' || Number.isInteger(v)); break;
      case 'beats': valid = typeof v === 'number' && Number.isFinite(v) && v >= Math.min(...p.options) && v <= Math.max(...p.options); break;
      case 'seed': valid = typeof v === 'number' && Number.isSafeInteger(v) && Math.abs(v) <= 2147483647; break;
      case 'chips': valid = typeof v === 'string' && p.options.some(([x]) => x === v); break;
      case 'select': valid = typeof v === 'string' && (typeof p.options === 'function' ? p.options(ctx) : p.options).some(([x]) => x === v); break;
      case 'toggle': valid = typeof v === 'boolean'; break;
      case 'steps': valid = Array.isArray(v) && v.length === p.count && v.every(x => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1); break;
      case 'pattern': valid = typeof v === 'string' && v.length > 0 && v.length <= 1024 && /^[xX.\-]+$/.test(v); break;
      case 'analysisLane': valid = typeof v === 'string' && ANALYSIS_LANES.includes(v); break;
      case 'track': valid = typeof v === 'string' && (v === '' || ctx.tracks.some(t => t.id === v && t.id !== ctx.targetId)); break;
      case 'curve': if (!curve) throw new Error('curve validation is unavailable'); checked[key] = curve(v); valid = true; break;
    }
    if (!valid) throw new Error(`invalid ${def.id} setting: ${key}`);
    if (!(key in checked)) checked[key] = v;
  }
  return resolveParams(def, checked);
}

/** Conservative preallocation estimate, not an export estimate. Refuse an oversized working set before invoking a generator. */
export function generatorWorkEstimate(def: GeneratorDef, p: GenParams, ctx: GenContext): number {
  const len = ctx.range.to - ctx.range.from;
  const n = (key: string, fallback = 1): number => typeof p[key] === 'number' ? p[key] as number : fallback;
  const each = (step: number, per = 1): number => (Math.ceil(len / Math.max(1 / 64, step)) + 3) * per;
  const frames = Math.ceil(Math.max(0, ctx.beatToSeconds(ctx.range.to) - ctx.beatToSeconds(ctx.range.from)) * FPS) + 3;
  const trace = (step: number): number => (Math.min(20000, Math.ceil(len / Math.max(1e-4, step))) + 1) * 17;
  switch (def.id) {
    case 'sine': return each(n('cycleBeats'), 8);
    case 'bounce': return each(n('cycleBeats'), 12);
    case 'saw': return each(n('cycleBeats'), 3);
    case 'triangle': return each(n('cycleBeats'), 4);
    case 'square': case 'pulse': return each(n('cycleBeats'), 2);
    case 'step': case 'random': case 'smooth-random': case 'random-walk': return each(n('cycleBeats'), n('steps') + 1);
    case 'ramp-down': case 'exp-saw': return each(n('cycleBeats'), 2);
    case 'heartbeat': return each(n('cycleBeats'), 6);
    case 'curve': { const shape = p.shape as CurvePayload; return each(n('cycleBeats'), shape.kind === 'points' ? shape.pts.length + 2 : 1667); }
    case 'half-sine': return trace(n('cycleBeats') / 48);
    case 'harmonic': return trace(n('cycleBeats') / (24 * n('ratio')));
    case 'fractal-noise': return trace(n('scale') / 2 ** n('octaves') / 6);
    case 'chaos': case 'sequencer': return each(n('step'));
    case 'euclidean': case 'gate-pattern': return each(n('step'), 2);
    case 'strobe': return each(n('rate'), 2);
    case 'accelerando': case 'stutter': return each(Math.min(n('rateA'), n('rateB')), 2);
    case 'riser': return n('shake') < 0.001 ? 2 : each(n('rate') / 2);
    case 'polyrhythm': return each(n('cycleBeats', 4), n('a', 3) + n('b', 4)) * 2;
    case 'ratchet': return each(n('every', 4), n('count', 4)) * 2;
    case 'accents': return each(1, 2);
    case 'swing-pulses': return each(p.grid === '16' ? 0.25 : 0.5, 2);
    case 'bar-ramps': case 'downbeat-pulses': return (Math.ceil(ctx.range.to) + 64) * 3;
    case 'section-levels': case 'section-ramps': return ((ctx.A?.sections.length ?? 1) + 1) * 4;
    case 'cue-ramps': return (ctx.cues.length + 2) * 4;
    case 'tempo-follow': return (ctx.A?.tempoMap?.length ?? 1) + 2;
    case 'song-progress': return 4400;
    case 'analysis': return each(n('everyBeats', 2));
    case 'sample-hold': return each(n('every'));
    case 'behavior': return frames;
    case 'envelope-follower': return Math.max(trace(Math.max(0.001, ctx.secondsToBeat(ctx.beatToSeconds(ctx.range.from) + 1 / FPS) - ctx.range.from)), (ctx.A?.C.energy.length ?? 0));
    case 'drums': case 'lyrics': case 'band-hits': case 'onset-pulses': {
      const hits = def.id === 'lyrics' ? ctx.words.length : def.id === 'band-hits' ? ctx.bands.reduce((a, b) => a + (b.hits?.length ?? 0), 0) : def.id === 'onset-pulses' ? (ctx.A?.flux.length ?? 0) : Object.values(ctx.A?.events ?? {}).reduce((a, es) => a + es.length, 0);
      return each(1 / 16) + hits * 4;
    }
    case 'copy-lane': return (sourceLane(ctx, String(p.lane))?.keys.length ?? 0) * 132 + 132;
    case 'follow-lane': return each(1 / 32) + n('lag') * 160;
    default: return 16; // fixed envelopes, constant and line have at most six authored points
  }
}
