/**
 * LANES — another KEYFRAMES lane as the source: copied (delayed, inverted, scaled, offset) or
 * followed with a lag. The target lane itself is never a source.
 */
import { segmentModeString } from '../parameterEvaluation';
import type { KfPoint, KfTrack } from '../state';
import { bool, num, signedFmt, str } from './params';
import { clamp01, clipKeys, fitRun, mapValues, shiftKeys, valueAt } from './util';
import type { GenContext, GeneratorDef, ParamDef } from './types';

/** The lanes a LANES generator may read: every lane but the target that has keys. */
export function sourceLanes(ctx: GenContext): KfTrack[] {
  return ctx.tracks.filter((t) => t.id !== ctx.targetId && t.keys.length);
}

/** The lane the settings name, else the first one that can be read. */
export function sourceLane(ctx: GenContext, id: string): KfTrack | undefined {
  const all = sourceLanes(ctx);
  return all.find((t) => t.id === id) ?? all[0];
}

/** A lane's keys with the mode each segment really plays with written on it (its default made explicit). */
export function explicitKeys(tr: Pick<KfTrack, 'keys' | 'smooth'>): KfPoint[] {
  return tr.keys.map((k, i): KfPoint => (i < tr.keys.length - 1 ? [k[0], k[1], segmentModeString(k, tr.smooth)] : k[2] ? [k[0], k[1], k[2]] : [k[0], k[1]]));
}

const trackPick = (): ParamDef => ({ type: 'track', key: 'lane', label: 'LANE', default: '', hint: 'another KEYFRAMES lane (never the one you apply to)' });

export function laneDefs(): GeneratorDef[] {
  return [
    {
      id: 'copy-lane', name: 'COPY LANE', category: 'LANES', blurb: 'another lane\'s keys — delayed for an echo, inverted, scaled, offset',
      needs: ['track'],
      params: [trackPick(), { type: 'range', key: 'delay', label: 'DELAY', default: 0, min: -16, max: 16, step: 0.125, fmt: (v) => `${v > 0 ? '+' : ''}${v} b`, hint: 'beats later (an echo) or earlier' }, { type: 'toggle', key: 'invert', label: 'INVERT', default: false }, { type: 'range', key: 'scale', label: 'SCALE', default: 1, min: 0, max: 2, step: 0.01, fmt: (v) => `×${v.toFixed(2)}` }, { type: 'range', key: 'offset', label: 'OFFSET', default: 0, min: -1, max: 1, step: 0.01, fmt: signedFmt }],
      run: (ctx, p) => {
        const src = sourceLane(ctx, str(p, 'lane'));
        if (!src) return [];
        const d = num(p, 'delay');
        // the source shifted, then cut to the range (before its first key it holds that value, after its last the last)
        const moved = clipKeys(shiftKeys(explicitKeys(src), d), ctx.range.from, ctx.range.to);
        const inv = bool(p, 'invert'), scale = num(p, 'scale', 1), off = num(p, 'offset');
        return mapValues(moved, (v) => off + scale * (inv ? 1 - v : v));
      },
    },
    {
      id: 'follow-lane', name: 'FOLLOW LANE', category: 'LANES', blurb: 'another lane, smoothed — it catches up with a lag',
      needs: ['track'],
      params: [trackPick(), { type: 'range', key: 'lag', label: 'LAG', default: 1, min: 0.05, max: 8, step: 0.05, fmt: (v) => `${v.toFixed(2)} b`, hint: 'beats it takes to get most of the way there' }],
      run: (ctx, p) => {
        const src = sourceLane(ctx, str(p, 'lane'));
        if (!src) return [];
        const keys = explicitKeys(src);
        const lag = Math.max(0.01, num(p, 'lag', 1));
        const dt = 1 / 32;
        const start = Math.max(0, ctx.range.from - 5 * lag);
        let y = valueAt(keys, start);
        const pts: [number, number][] = [];
        const k = 1 - Math.exp(-dt / lag);
        const n = Math.ceil((ctx.range.to - start) / dt);
        for (let i = 0; i <= n && i < 400000; i++) {
          const b = Math.min(ctx.range.to, start + i * dt);
          if (i) y += (valueAt(keys, b) - y) * k;
          if (b >= ctx.range.from - 1e-9) pts.push([b, clamp01(y)]);
        }
        return fitRun(pts, 0.003);
      },
    },
  ];
}

