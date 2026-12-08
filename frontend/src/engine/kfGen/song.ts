/**
 * SONG — shapes that follow the song's own structure: its sections, bars, CUE SHEET cues, its
 * length and its tempo map. Everything is placed in beats through the tempo map.
 */
import { bendMode } from '../parameterEvaluation';
import type { KfPoint } from '../state';
import { arr, beatFmt, num, pBend, pDirection, pMax, pMin, str } from './params';
import { beatLines } from './rhythm';
import { clamp01, lerp, pulseTrain, segProgress, traceKeys } from './util';
import type { GenContext, GeneratorDef } from './types';

/** A ramp over [a, b]: up, down, or up then down, on a bend. The next ramp starts with a cut. */
function rampKeys(a: number, b: number, lo: number, hi: number, dir: string, bend: number): KfPoint[] {
  const m = bendMode(bend);
  if (dir === 'updown') { const mid = (a + b) / 2; return [[a, lo, m], [mid, hi, bendMode(-bend)], [b, lo, 'linear']]; }
  return dir === 'down' ? [[a, hi, m], [b, lo, 'linear']] : [[a, lo, m], [b, hi, 'linear']];
}

/** Section spans in beats (the whole song when it has no sections). */
export function sectionSpans(ctx: GenContext): { from: number; to: number; e: number }[] {
  const secs = ctx.A?.sections ?? [];
  if (!secs.length) return [{ from: 0, to: ctx.totalBeats, e: 1 }];
  return secs.map((s) => ({ from: ctx.secondsToBeat(s.start), to: ctx.secondsToBeat(s.end), e: s.e }));
}

/** Boundaries → a ramp between each pair, cut to the range by the normaliser. */
function rampsBetween(bounds: number[], lo: number, hi: number, dir: string, bend: number): KfPoint[] {
  const out: KfPoint[] = [];
  for (let i = 0; i + 1 < bounds.length; i++) if (bounds[i + 1] - bounds[i] > 1e-6) out.push(...rampKeys(bounds[i], bounds[i + 1], lo, hi, dir, bend));
  return out;
}

export function songDefs(): GeneratorDef[] {
  return [
    {
      id: 'section-levels', name: 'SECTION LEVELS', category: 'SONG', blurb: 'one level per section — by its energy, alternating, or your own list',
      needs: ['analysis'],
      params: [{ type: 'chips', key: 'by', label: 'LEVELS', default: 'energy', options: [['energy', 'ENERGY'], ['alternate', 'ALTERNATE'], ['manual', 'MY LIST']] }, { type: 'steps', key: 'levels', label: 'MY LIST', count: 8, default: [0.3, 0.8, 0.5, 1, 0.3, 0.8, 0.5, 1], show: (p) => p.by === 'manual', hint: 'section 1, 2, 3 … (the list repeats)' }, { type: 'range', key: 'xfade', label: 'CROSSFADE', default: 2, min: 0, max: 16, step: 0.25, fmt: (v) => (v ? `${v} b` : 'CUT'), hint: 'beats to move from one level to the next, across the boundary' }, pMin(0.1), pMax()],
      run: (ctx, p) => {
        const spans = sectionSpans(ctx);
        const by = str(p, 'by', 'energy');
        const lo = num(p, 'min', 0.1), hi = num(p, 'max', 1);
        const es = spans.map((s) => s.e);
        const eMin = Math.min(...es), eMax = Math.max(...es);
        const list = arr(p, 'levels');
        const levels = spans.map((s, i) => lerp(lo, hi, by === 'alternate' ? i % 2 : by === 'manual' ? (list.length ? clamp01(list[i % list.length]) : 1) : eMax - eMin > 1e-9 ? (s.e - eMin) / (eMax - eMin) : 1));
        const xf = Math.max(0, num(p, 'xfade', 2));
        if (xf < 1e-3) return spans.map((s, i): KfPoint => [s.from, levels[i], 'stepped']).concat([[spans[spans.length - 1].to, levels[levels.length - 1]]]);
        const out: KfPoint[] = [[spans[0].from, levels[0], 'linear']];
        for (let i = 1; i < spans.length; i++) {
          const B = spans[i].from;
          const h = Math.min(xf / 2, (spans[i - 1].to - spans[i - 1].from) / 2, (spans[i].to - spans[i].from) / 2);
          out.push([B - h, levels[i - 1], 'smooth'], [B + h, levels[i], 'linear']);
        }
        out.push([spans[spans.length - 1].to, levels[levels.length - 1]]);
        return out;
      },
    },
    {
      id: 'section-ramps', name: 'SECTION RAMPS', category: 'SONG', blurb: 'a ramp through every section, starting again at the next',
      needs: ['analysis'],
      params: [pDirection(), pBend(0), pMin(), pMax()],
      run: (ctx, p) => {
        const spans = sectionSpans(ctx);
        return rampsBetween([...spans.map((s) => s.from), spans[spans.length - 1].to], num(p, 'min'), num(p, 'max', 1), str(p, 'dir', 'up'), num(p, 'bend'));
      },
    },
    {
      id: 'bar-ramps', name: 'BAR RAMPS', category: 'SONG', blurb: 'a ramp every bar (or every few), from downbeat to downbeat',
      params: [{ type: 'beats', key: 'bars', label: 'BARS', default: 1, options: [1, 2, 4, 8], fmt: beatFmt, hint: 'bars per ramp' }, pDirection(), pBend(0), pMin(), pMax()],
      run: (ctx, p) => {
        const { range } = ctx;
        const every = Math.max(1, Math.round(num(p, 'bars', 1)));
        // a bar before the range so the first ramp is already running when it starts
        const downs = beatLines(ctx, Math.max(0, range.from - 4 * every), range.to + 4 * every, 1).filter((l) => l.inBar === 0).map((l) => l.beat);
        const bounds = downs.filter((_, i) => i % every === 0);
        if (bounds.length < 2) return [];
        return rampsBetween(bounds, num(p, 'min'), num(p, 'max', 1), str(p, 'dir', 'up'), num(p, 'bend'));
      },
    },
    {
      id: 'cue-ramps', name: 'CUE RAMPS', category: 'SONG', blurb: 'a ramp from each CUE SHEET cue to the next',
      needs: ['cues'],
      params: [pDirection(), pBend(0), pMin(), pMax()],
      run: (ctx, p) => {
        const cues = ctx.cues.map((c) => ctx.secondsToBeat(c.t)).filter((b) => Number.isFinite(b) && b > 1e-6 && b < ctx.totalBeats - 1e-6).sort((a, b) => a - b);
        return rampsBetween([0, ...cues, ctx.totalBeats], num(p, 'min'), num(p, 'max', 1), str(p, 'dir', 'up'), num(p, 'bend'));
      },
    },
    {
      id: 'downbeat-pulses', name: 'DOWNBEAT PULSES', category: 'SONG', blurb: 'a hit on the one of every bar (or every few bars)',
      params: [{ type: 'int', key: 'bars', label: 'EVERY', default: 1, min: 1, max: 8, fmt: (v) => `${v} bar${v === 1 ? '' : 's'}` }, { type: 'range', key: 'decay', label: 'DECAY', default: 1.5, min: 0.1, max: 8, step: 0.1, fmt: (v) => `${v.toFixed(1)} b`, hint: 'beats each hit takes to fade' }, pMin(), pMax()],
      run: (ctx, p) => {
        const every = Math.max(1, Math.round(num(p, 'bars', 1)));
        const downs = beatLines(ctx, 0, ctx.range.to, 1).filter((l) => l.inBar === 0).filter((_, i) => i % every === 0).map((l) => l.beat).filter((b) => b >= ctx.range.from - 16 && b < ctx.range.to);
        return pulseTrain(downs.map((b) => ({ b, level: 1 })), { from: ctx.range.from, lo: num(p, 'min'), hi: num(p, 'max', 1), decay: num(p, 'decay', 1.5) });
      },
    },
    {
      id: 'song-progress', name: 'SONG PROGRESS', category: 'SONG', blurb: '0 at the song\'s first beat, 1 at its last — the range gets its share',
      params: [pMin(), pMax(), pBend(0)],
      run: (ctx, p) => {
        const lo = num(p, 'min'), hi = num(p, 'max', 1), m = bendMode(num(p, 'bend'));
        const tb = Math.max(1e-6, ctx.totalBeats);
        const at = (b: number) => lerp(lo, hi, segProgress(m, clamp01(b / tb)));
        if (m === 'linear') return [[ctx.range.from, at(ctx.range.from), 'linear'], [ctx.range.to, at(ctx.range.to)]];
        return traceKeys(at, ctx.range.from, ctx.range.to, Math.max(0.25, (ctx.range.to - ctx.range.from) / 256), 0.002);
      },
    },
    {
      id: 'tempo-follow', name: 'TEMPO FOLLOW', category: 'SONG', blurb: 'the tempo map\'s BPM as a level — up when the song speeds up',
      needs: ['analysis'],
      params: [{ type: 'chips', key: 'scale', label: 'SCALE', default: 'song', options: [['song', 'THIS SONG'], ['fixed', 'BPM RANGE']] }, { type: 'range', key: 'bpmLo', label: 'BPM LOW', default: 60, min: 30, max: 300, step: 1, fmt: (v) => String(Math.round(v)), show: (p) => p.scale === 'fixed' }, { type: 'range', key: 'bpmHi', label: 'BPM HIGH', default: 180, min: 30, max: 300, step: 1, fmt: (v) => String(Math.round(v)), show: (p) => p.scale === 'fixed' }, pMin(), pMax()],
      run: (ctx, p) => {
        const A = ctx.A;
        if (!A) return [];
        const map = A.tempoMap?.length ? A.tempoMap : [{ start: 0, bpm: A.bpm || 60 / A.beatDur }];
        const bpms = map.map((r) => r.bpm);
        const fixed = str(p, 'scale', 'song') === 'fixed';
        const bLo = fixed ? num(p, 'bpmLo', 60) : Math.min(...bpms), bHi = fixed ? num(p, 'bpmHi', 180) : Math.max(...bpms);
        const lo = num(p, 'min'), hi = num(p, 'max', 1);
        const norm = (bpm: number) => (bHi - bLo > 1e-9 ? clamp01((bpm - bLo) / (bHi - bLo)) : 0.5);
        return map.map((r): KfPoint => [ctx.secondsToBeat(r.start), lerp(lo, hi, norm(r.bpm)), 'stepped']);
      },
    },
  ];
}
