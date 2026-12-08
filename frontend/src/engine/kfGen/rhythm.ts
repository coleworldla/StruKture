/**
 * RHYTHM — hits and gates on the beat: euclidean patterns, a 16-step sequencer, a typed gate
 * pattern, strobes, accelerating pulses, accents that know where the bar starts, swing, two
 * rhythms against each other, ratchets.
 */
import { tempoGridLines, tempoGridSpans } from '../tempoMap';
import type { KfPoint } from '../state';
import { arr, beatFmt, bool, num, pctFmt, pDecay, pMax, pMin, pStep, RATES, str } from './params';
import { gateTrain, lerp, mergeHolds, pulseTrain, type Gate, type Hit } from './util';
import { swingWarp } from './modifiers';
import type { GenContext, GeneratorDef, ParamDef } from './types';

/**
 * Bjorklund's algorithm: `k` hits spread as evenly as they go over `n` steps (1 = hit), starting on
 * a hit — E(3,8) = x..x..x. , E(5,8) = x.xx.xx.
 */
export function bjorklund(k: number, n: number): number[] {
  const steps = Math.max(0, Math.round(n));
  const hits = Math.max(0, Math.min(steps, Math.round(k)));
  if (!steps) return [];
  if (hits === 0) return new Array(steps).fill(0);
  if (hits === steps) return new Array(steps).fill(1);
  let a: number[][] = Array.from({ length: hits }, () => [1]);
  let b: number[][] = Array.from({ length: steps - hits }, () => [0]);
  while (b.length > 1) {
    const m = Math.min(a.length, b.length);
    const joined = a.slice(0, m).map((x, i) => [...x, ...b[i]]);
    const rest = a.length > m ? a.slice(m) : b.slice(m);
    a = joined;
    b = rest;
  }
  return [...a.flat(), ...b.flat()];
}

/** The pattern turned `r` steps later (the hit on step 0 moves to step r). */
export function rotatePattern(pat: readonly number[], r: number): number[] {
  const n = pat.length;
  if (!n) return [];
  const s = ((Math.round(r) % n) + n) % n;
  return pat.map((_, i) => pat[(i - s + n) % n]);
}

/** The song's beat lines (every `div` beats) inside [from, to], with where each sits in its bar (0 = the downbeat). */
export function beatLines(ctx: GenContext, from: number, to: number, div = 1): { beat: number; inBar: number }[] {
  if (ctx.A) return tempoGridLines(ctx.A, from, to, div).map((l) => ({ beat: l.beat, inBar: ((Math.round(l.index / div) % Math.round(4 / div)) + Math.round(4 / div)) % Math.round(4 / div) }));
  const out: { beat: number; inBar: number }[] = [];
  for (let i = Math.ceil(from / div - 1e-9); i * div <= to + 1e-9 && out.length < 200000; i++) out.push({ beat: i * div, inBar: ((i % Math.round(4 / div)) + Math.round(4 / div)) % Math.round(4 / div) });
  return out;
}

/**
 * DECAY 0 is a hard gate (`gate` beats long); any other DECAY fades each hit over that fraction of
 * `unit` beats (its step). Chosen on the SETTING, not on the beats it comes to — at 1/16 steps a 30%
 * decay is 0.019 of a beat, and it must still fade (as ACCELERANDO always did).
 */
const hitsOrGates = (hits: Hit[], o: { from: number; lo: number; hi: number; decay: number; unit: number; gate: number }): KfPoint[] =>
  o.decay < 0.02 ? pulseTrain(hits, { from: o.from, lo: o.lo, hi: o.hi, gate: o.gate }) : pulseTrain(hits, { from: o.from, lo: o.lo, hi: o.hi, decay: o.decay * o.unit });

const int = (key: string, label: string, d: number, min: number, max: number, hint?: string): ParamDef => ({ type: 'int', key, label, default: d, min, max, hint });

export function rhythmDefs(): GeneratorDef[] {
  return [
    {
      id: 'euclidean', name: 'EUCLIDEAN', category: 'RHYTHM', blurb: 'k hits spread as evenly as they go over n steps',
      params: [int('pulses', 'HITS', 5, 1, 32), int('steps', 'STEPS', 8, 2, 32), int('rotate', 'ROTATE', 0, 0, 31, 'turn the pattern this many steps later'), pStep(0.5), pDecay(0), pMin(), pMax()],
      run: ({ range }, p) => {
        const n = Math.max(1, Math.round(num(p, 'steps', 8)));
        const pat = rotatePattern(bjorklund(num(p, 'pulses', 5), n), num(p, 'rotate'));
        const step = Math.max(1 / 64, num(p, 'step', 0.5));
        const hits: Hit[] = [];
        for (let j = 0; range.from + j * step < range.to - 1e-9 && j < 200000; j++) if (pat[j % n]) hits.push({ b: range.from + j * step, level: 1 });
        return hitsOrGates(hits, { from: range.from, lo: num(p, 'min'), hi: num(p, 'max', 1), decay: num(p, 'decay'), unit: step, gate: step / 2 });
      },
    },
    {
      id: 'sequencer', name: '16-STEP SEQUENCER', category: 'RHYTHM', blurb: 'draw sixteen levels; they play in a loop',
      params: [{ type: 'steps', key: 'steps', label: 'STEPS', count: 16, default: [1, 0, 0.35, 0, 0.7, 0, 0.35, 0, 1, 0, 0.35, 0.5, 0.7, 0, 0.35, 0.15], hint: 'drag the bars · double-click one to clear it' }, pStep(0.25), { type: 'toggle', key: 'glide', label: 'GLIDE', default: false, hint: 'slide from step to step instead of jumping' }, pMin(), pMax()],
      run: ({ range }, p) => {
        const vals = arr(p, 'steps');
        if (!vals.length) return [];
        const step = Math.max(1 / 64, num(p, 'step', 0.25));
        const glide = bool(p, 'glide');
        const lo = num(p, 'min'), hi = num(p, 'max', 1);
        const out: KfPoint[] = [];
        for (let j = 0; range.from + (j - 1) * step < range.to && j < 200000; j++) out.push([range.from + j * step, lerp(lo, hi, vals[j % vals.length]), glide ? 'linear' : 'stepped']);
        return glide ? out : mergeHolds(out);
      },
    },
    {
      id: 'gate-pattern', name: 'GATE PATTERN', category: 'RHYTHM', blurb: 'type a rhythm: x hits, - keeps it on, . rests',
      params: [{ type: 'pattern', key: 'pattern', label: 'PATTERN', default: 'x..x..x.x.x.x-..', hint: 'x = a hit · - = keep going · . = rest' }, pStep(0.25), { type: 'range', key: 'gate', label: 'LENGTH', default: 0.6, min: 0.1, max: 1, step: 0.05, fmt: pctFmt, hint: 'how much of its step a hit stays on' }, pMin(), pMax()],
      run: ({ range }, p) => {
        const pat = str(p, 'pattern').replace(/[^xX.\-]/g, '');
        if (!pat.length || !/[xX]/.test(pat)) return [];
        const step = Math.max(1 / 64, num(p, 'step', 0.25)), len = Math.max(0.05, Math.min(1, num(p, 'gate', 0.6)));
        const hi = num(p, 'max', 1), lo = num(p, 'min');
        const gates: Gate[] = [];
        let cur: Gate | null = null;
        for (let j = 0; range.from + j * step < range.to - 1e-9 && j < 200000; j++) {
          const b = range.from + j * step, ch = pat[j % pat.length];
          if (ch === 'x' || ch === 'X') { cur = { b, e: b + len * step, v: hi }; gates.push(cur); }
          else if (ch === '-' && cur) cur.e = b + len * step;
          else cur = null;
        }
        // a gate that would run into the next hit stops a sliver before it, so every hit is its own
        for (let i = 0; i + 1 < gates.length; i++) if (gates[i].e > gates[i + 1].b - 1e-3) gates[i].e = gates[i + 1].b - Math.min(0.02, step / 8);
        return gateTrain(gates, { from: range.from, lo });
      },
    },
    {
      id: 'strobe', name: 'STROBE', category: 'RHYTHM', blurb: 'on-off at a steady rate',
      params: [{ type: 'beats', key: 'rate', label: 'RATE', default: 0.125, options: RATES, fmt: beatFmt, hint: 'beats per flash' }, { type: 'range', key: 'duty', label: 'ON', default: 0.5, min: 0.05, max: 0.95, step: 0.05, fmt: pctFmt }, pMin(), pMax()],
      run: ({ range }, p) => {
        const r = Math.max(1 / 64, num(p, 'rate', 0.125)), duty = Math.max(0.05, Math.min(0.95, num(p, 'duty', 0.5)));
        const gates: Gate[] = [];
        for (let j = 0; range.from + j * r < range.to - 1e-9 && j < 200000; j++) gates.push({ b: range.from + j * r, e: range.from + (j + duty) * r, v: num(p, 'max', 1) });
        return gateTrain(gates, { from: range.from, lo: num(p, 'min') });
      },
    },
    {
      id: 'accelerando', name: 'ACCELERANDO', category: 'RHYTHM', blurb: 'hits that come faster (or slower) across the range',
      params: [{ type: 'beats', key: 'rateA', label: 'FROM', default: 1, options: RATES, fmt: beatFmt, hint: 'beats between hits at the start' }, { type: 'beats', key: 'rateB', label: 'TO', default: 0.0625, options: RATES, fmt: beatFmt, hint: 'beats between hits at the end' }, pDecay(0.6), { type: 'chips', key: 'curve', label: 'CHANGE', default: 'exp', options: [['exp', 'EVEN'], ['lin', 'LINEAR']] }, pMin(), pMax()],
      run: ({ range }, p) => {
        const a = Math.max(1 / 64, num(p, 'rateA', 1)), bb = Math.max(1 / 64, num(p, 'rateB', 0.0625));
        const exp = str(p, 'curve', 'exp') === 'exp', dec = num(p, 'decay', 0.6);
        const len = range.to - range.from;
        const hits: Hit[] = [];
        for (let b = range.from, k = 0; b < range.to - 1e-6 && k < 20000; k++) {
          const u = (b - range.from) / len;
          const per = exp ? a * Math.pow(bb / a, u) : lerp(a, bb, u);
          hits.push({ b, level: 1, decay: Math.max(1e-3, dec * per) });
          b += per;
        }
        return dec < 0.02 ? pulseTrain(hits, { from: range.from, lo: num(p, 'min'), hi: num(p, 'max', 1), gate: Math.min(a, bb) / 2 }) : pulseTrain(hits, { from: range.from, lo: num(p, 'min'), hi: num(p, 'max', 1) });
      },
    },
    {
      id: 'accents', name: 'ACCENTS', category: 'RHYTHM', blurb: 'a level for each beat of the bar — the downbeat where the song has it',
      params: [{ type: 'steps', key: 'levels', label: 'BEATS', count: 4, default: [1, 0.35, 0.65, 0.35], hint: 'one bar per beat of the bar' }, pDecay(0.5), pMin(), pMax()],
      run: (ctx, p) => {
        const { range } = ctx;
        const lv = arr(p, 'levels');
        if (!lv.length) return [];
        const dec = num(p, 'decay', 0.5);
        const lines = beatLines(ctx, range.from, range.to, 1);
        const lo = num(p, 'min'), hi = num(p, 'max', 1);
        if (dec < 0.02) return mergeHolds(lines.map((l): KfPoint => [l.beat, lerp(lo, hi, lv[l.inBar % lv.length]), 'stepped']));
        return pulseTrain(lines.map((l) => ({ b: l.beat, level: lv[l.inBar % lv.length] })), { from: range.from, lo, hi, decay: dec });
      },
    },
    {
      id: 'swing-pulses', name: 'SWING PULSES', category: 'RHYTHM', blurb: 'eighths or sixteenths with the off-beats pushed late',
      params: [{ type: 'chips', key: 'grid', label: 'GRID', default: '8', options: [['8', '8THS'], ['16', '16THS']] }, { type: 'range', key: 'swing', label: 'SWING', default: 0.62, min: 0.5, max: 0.75, step: 0.01, fmt: pctFmt, hint: '50% = straight · 66% = triplet feel' }, { type: 'range', key: 'off', label: 'OFF-BEAT', default: 0.6, min: 0, max: 1, step: 0.01, hint: 'how strong the off-beats are' }, pDecay(0.6), pMin(), pMax()],
      run: (ctx, p) => {
        const { range } = ctx;
        const g = str(p, 'grid', '8') === '16' ? 0.25 : 0.5, P = 2 * g;
        const s = Math.max(0.5, Math.min(0.75, num(p, 'swing', 0.62))), off = num(p, 'off', 0.6);
        // the pairs sit on the song's own grid — each tempo range counts from its Beat-1 anchor, as ACCENTS
        // and the SWING modifier do (swingWarp: a pair a re-phasing marker cuts in two plays straight)
        const grid = ctx.A ? tempoGridSpans(ctx.A) : null;
        const warp = swingWarp(s, P, grid);
        const spans = (grid ?? [{ from: 0, to: Infinity, origin: 0 }]).map((sp, i, all) => ({ ...sp, from: i === 0 ? -Infinity : sp.from, to: i === all.length - 1 ? Infinity : sp.to }));
        const hits: Hit[] = [];
        for (const sp of spans) {
          if (!Number.isFinite(sp.origin)) continue;
          const lo = Math.max(range.from, sp.from), hi = Math.min(range.to, sp.to);
          for (let n = Math.floor((lo - sp.origin) / P + 1e-9); hits.length < 200000; n++) {
            const c = sp.origin + n * P;
            if (!(c < hi)) break;
            // each line belongs to the range it falls in (a line on a range's start is that range's)
            if (c >= sp.from - 1e-9 && c < sp.to - 1e-9 && c >= range.from - 1e-9) hits.push({ b: c, level: 1 });
            const m = c + P / 2;
            if (!(m >= sp.from - 1e-9 && m < sp.to - 1e-9)) continue;
            const o = warp(m);
            if (o >= range.from - 1e-9 && o < range.to) hits.push({ b: o, level: off });
          }
        }
        return hitsOrGates(hits, { from: range.from, lo: num(p, 'min'), hi: num(p, 'max', 1), decay: num(p, 'decay', 0.6), unit: g, gate: g / 2 });
      },
    },
    {
      id: 'polyrhythm', name: 'POLYRHYTHM', category: 'RHYTHM', blurb: 'a hits against b hits in the same span',
      params: [int('a', 'A', 3, 1, 9), int('b', 'B', 4, 1, 9), { type: 'beats', key: 'cycleBeats', label: 'OVER', default: 4, options: [1, 2, 4, 8, 16], fmt: beatFmt, hint: 'the span both rhythms share (beats)' }, { type: 'range', key: 'bLevel', label: 'B LEVEL', default: 0.6, min: 0, max: 1, step: 0.01 }, pDecay(0.5), pMin(), pMax()],
      run: ({ range }, p) => {
        const L = Math.max(1 / 16, num(p, 'cycleBeats', 4));
        const a = Math.max(1, Math.round(num(p, 'a', 3))), b = Math.max(1, Math.round(num(p, 'b', 4))), bl = num(p, 'bLevel', 0.6);
        const hits: Hit[] = [];
        for (let c = range.from; c < range.to - 1e-9 && hits.length < 200000; c += L) {
          for (let i = 0; i < a; i++) { const x = c + (i * L) / a; if (x < range.to) hits.push({ b: x, level: 1 }); }
          for (let j = 0; j < b; j++) { const x = c + (j * L) / b; if (x < range.to) hits.push({ b: x, level: bl }); }
        }
        const sp = Math.min(L / a, L / b);
        return hitsOrGates(hits, { from: range.from, lo: num(p, 'min'), hi: num(p, 'max', 1), decay: num(p, 'decay', 0.5), unit: sp, gate: sp / 2 });
      },
    },
    {
      id: 'ratchet', name: 'RATCHET', category: 'RHYTHM', blurb: 'a quick burst of hits every few beats',
      params: [{ type: 'beats', key: 'every', label: 'EVERY', default: 4, options: [1, 2, 4, 8, 16], fmt: beatFmt, hint: 'beats from one burst to the next' }, int('count', 'HITS', 4, 2, 16), { type: 'beats', key: 'burst', label: 'BURST', default: 1, options: [0.25, 0.5, 1, 2, 4], fmt: beatFmt, hint: 'beats the burst lasts' }, { type: 'chips', key: 'at', label: 'WHERE', default: 'end', options: [['start', 'ON THE ONE'], ['end', 'FILL BEFORE IT']] }, pDecay(0.7), pMin(), pMax()],
      run: ({ range }, p) => {
        const E = Math.max(0.25, num(p, 'every', 4)), n = Math.max(2, Math.round(num(p, 'count', 4)));
        const B = Math.min(E, Math.max(1 / 16, num(p, 'burst', 1)));
        const atEnd = str(p, 'at', 'end') === 'end';
        const hits: Hit[] = [];
        for (let c = range.from; c < range.to - 1e-9 && hits.length < 200000; c += E) {
          const s = atEnd ? c + E - B : c;
          for (let i = 0; i < n; i++) { const x = s + (i * B) / n; if (x >= range.from && x < range.to) hits.push({ b: x, level: 1 }); }
        }
        return hitsOrGates(hits, { from: range.from, lo: num(p, 'min'), hi: num(p, 'max', 1), decay: num(p, 'decay', 0.7), unit: B / n, gate: B / n / 2 });
      },
    },
  ];
}
