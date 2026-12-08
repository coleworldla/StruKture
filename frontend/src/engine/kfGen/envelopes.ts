/**
 * ENVELOPES — one shape over the whole range: a ramp, a fade, a swell, an ADSR, a riser, a drop,
 * a stutter. Built from few keys on real eases (a bend is a curve, not a staircase of keys).
 */
import { bendMode, MODE_REGISTRY, type NamedMode } from '../parameterEvaluation';
import type { KfPoint } from '../state';
import { beatsFmt, num, pBend, pctFmt, pMax, pMin, RATES, beatFmt, str } from './params';
import { clamp01, lerp, segProgress } from './util';
import type { GeneratorDef, ParamDef, ParamOption } from './types';

const level = (key: string, label: string, d: number, hint?: string): ParamDef => ({ type: 'range', key, label, default: d, min: 0, max: 1, step: 0.01, hint });
const beats = (key: string, label: string, d: number, max = 32, hint?: string): ParamDef => ({ type: 'range', key, label, default: d, min: 0, max, step: 0.25, fmt: beatsFmt, hint });
/** The SHAPE chips' labels — literal here (kfGen never imports modeUi: its purity closure is pinned), one per ease a chip can name. */
const SHAPE_LABELS: Record<Exclude<NamedMode, 'stepped'>, string> = { linear: 'LINEAR', smooth: 'SMOOTH', easein: 'EASE IN', easeout: 'EASE OUT' };
/** SHAPE: the registry's named eases in menu order, a hold left out (an envelope's rise is a curve) [0.26.0: read from the registry]. */
const easeChips = (d = 'smooth'): ParamDef => ({
  type: 'chips', key: 'ease', label: 'SHAPE', default: d,
  options: MODE_REGISTRY.filter((m) => m.kind !== 'stepped').map((m): ParamOption => [m.name, SHAPE_LABELS[m.name as Exclude<NamedMode, 'stepped'>]]),
});

export function envelopeDefs(): GeneratorDef[] {
  return [
    {
      id: 'ramp', name: 'RAMP', category: 'ENVELOPES', blurb: 'from one level to another across the range, straight or bent',
      params: [level('a', 'FROM', 0), level('b', 'TO', 1), pBend(0)],
      run: ({ range }, p) => [[range.from, num(p, 'a'), bendMode(num(p, 'bend'))], [range.to, num(p, 'b', 1)]],
    },
    {
      id: 'fade-in', name: 'FADE IN', category: 'ENVELOPES', blurb: 'comes up from the floor at the start, then holds',
      params: [beats('attack', 'ATTACK', 4, 64, 'beats to come up'), level('level', 'LEVEL', 1), easeChips('smooth'), pMin(0)],
      run: ({ range }, p) => {
        const end = Math.min(range.to, range.from + Math.max(0, num(p, 'attack', 4)));
        const lv = num(p, 'level', 1), lo = num(p, 'min');
        if (end <= range.from + 1e-9) return [[range.from, lv, 'linear'], [range.to, lv]];
        return [[range.from, lo, str(p, 'ease', 'smooth')], [end, lv, 'linear'], [range.to, lv]];
      },
    },
    {
      id: 'fade-out', name: 'FADE OUT', category: 'ENVELOPES', blurb: 'holds, then goes down to the floor by the end',
      params: [beats('release', 'RELEASE', 4, 64, 'beats to go down'), level('level', 'LEVEL', 1), easeChips('smooth'), pMin(0)],
      run: ({ range }, p) => {
        const start = Math.max(range.from, range.to - Math.max(0, num(p, 'release', 4)));
        const lv = num(p, 'level', 1), lo = num(p, 'min');
        if (start >= range.to - 1e-9) return [[range.from, lv, 'linear'], [range.to, lv]];
        return [[range.from, lv, 'linear'], [start, lv, str(p, 'ease', 'smooth')], [range.to, lo]];
      },
    },
    {
      id: 'swell', name: 'SWELL', category: 'ENVELOPES', blurb: 'grows to a peak and falls away again',
      params: [{ type: 'range', key: 'peak', label: 'PEAK AT', default: 0.5, min: 0.05, max: 0.95, step: 0.01, fmt: pctFmt, hint: 'where in the range the peak is' }, pBend(-0.5), pMin(), pMax()],
      run: ({ range }, p) => {
        const lo = num(p, 'min'), hi = num(p, 'max', 1), bend = num(p, 'bend', -0.5);
        const at = lerp(range.from, range.to, Math.max(0.05, Math.min(0.95, num(p, 'peak', 0.5))));
        return [[range.from, lo, bendMode(bend)], [at, hi, bendMode(-bend)], [range.to, lo]];
      },
    },
    {
      id: 'adsr', name: 'ADSR', category: 'ENVELOPES', blurb: 'attack, decay, sustain, release — in beats',
      params: [beats('a', 'ATTACK', 0.5, 16), beats('d', 'DECAY', 1, 16), level('s', 'SUSTAIN', 0.6, 'the level it holds'), beats('r', 'RELEASE', 2, 32), pMax(), pMin()],
      run: ({ range }, p) => {
        const len = range.to - range.from;
        let a = Math.max(0, num(p, 'a', 0.5)), d = Math.max(0, num(p, 'd', 1)), r = Math.max(0, num(p, 'r', 2));
        // a range too short for all three: each keeps its share
        if (a + d + r > len) { const k = len / (a + d + r); a *= k; d *= k; r *= k; }
        const lo = num(p, 'min'), hi = num(p, 'max', 1), sus = lerp(lo, hi, clamp01(num(p, 's', 0.6)));
        const out: KfPoint[] = [];
        if (a > 1e-3) out.push([range.from, lo, 'linear']);
        out.push([range.from + a, hi, 'easeout'], [range.from + a + d, sus, 'linear'], [range.to - r, sus, 'easeout'], [range.to, lo]);
        return out;
      },
    },
    {
      id: 'riser', name: 'RISER', category: 'ENVELOPES', blurb: 'climbs faster and faster, shaking more as it goes',
      params: [pBend(-0.7, 'CURVE'), { type: 'range', key: 'shake', label: 'SHAKE', default: 0.15, min: 0, max: 0.5, step: 0.01, hint: 'how hard it shakes by the end' }, { type: 'beats', key: 'rate', label: 'SHAKE RATE', default: 0.25, options: RATES, fmt: beatFmt }, pMin(), pMax()],
      run: ({ range }, p) => {
        const lo = num(p, 'min'), hi = num(p, 'max', 1), m = bendMode(num(p, 'bend', -0.7));
        const shake = Math.max(0, num(p, 'shake', 0.15));
        if (shake < 1e-3) return [[range.from, lo, m], [range.to, hi]];
        const len = range.to - range.from, half = Math.max(1 / 64, num(p, 'rate', 0.25) / 2);
        const out: KfPoint[] = [];
        for (let k = 0; ; k++) {
          const b = Math.min(range.to, range.from + k * half);
          const u = (b - range.from) / len;
          const base = lerp(lo, hi, segProgress(m, u));
          const wob = k === 0 || b >= range.to ? 0 : (k % 2 ? 1 : -1) * shake * u * Math.abs(hi - lo || 1);
          out.push([b, clamp01(base + wob), 'linear']);
          if (b >= range.to || k > 100000) break;
        }
        return out;
      },
    },
    {
      id: 'drop', name: 'DROP', category: 'ENVELOPES', blurb: 'holds, cuts to black, then slams in and settles',
      params: [level('hold', 'HOLD', 0.6, 'the level before the cut'), { type: 'range', key: 'cut', label: 'CUT AT', default: 0.75, min: 0.05, max: 0.98, step: 0.01, fmt: pctFmt, hint: 'where in the range it cuts' }, beats('gap', 'SILENCE', 0.5, 4, 'beats of black before the slam'), beats('tail', 'TAIL', 2, 16, 'beats from the slam down to the settle level'), level('settle', 'SETTLE', 0.5, 'where the tail comes to rest'), pMax(), pMin()],
      run: ({ range }, p) => {
        const lo = num(p, 'min'), hi = num(p, 'max', 1);
        const cut = lerp(range.from, range.to, Math.max(0.05, Math.min(0.98, num(p, 'cut', 0.75))));
        const slam = Math.min(range.to, cut + Math.max(0, num(p, 'gap', 0.5)));
        const settle = Math.min(range.to, slam + Math.max(0, num(p, 'tail', 2)));
        const out: KfPoint[] = [[range.from, num(p, 'hold', 0.6), 'stepped'], [cut, lo, 'stepped']];
        if (slam < range.to - 1e-9) {
          out.push([slam, hi, 'easeout']);
          if (settle > slam + 1e-9) out.push([settle, num(p, 'settle', 0.5), 'linear']);
        }
        return out;
      },
    },
    {
      id: 'stutter', name: 'STUTTER', category: 'ENVELOPES', blurb: 'on-off gates that speed up (or slow down) across the range',
      params: [{ type: 'beats', key: 'rateA', label: 'FROM', default: 1, options: RATES, fmt: beatFmt, hint: 'beats per gate at the start' }, { type: 'beats', key: 'rateB', label: 'TO', default: 0.125, options: RATES, fmt: beatFmt, hint: 'beats per gate at the end' }, { type: 'range', key: 'duty', label: 'ON', default: 0.5, min: 0.1, max: 0.9, step: 0.05, fmt: pctFmt, hint: 'how much of each gate is on' }, { type: 'chips', key: 'curve', label: 'CHANGE', default: 'exp', options: [['exp', 'EVEN'], ['lin', 'LINEAR']] }, pMin(), pMax()],
      run: ({ range }, p) => {
        const lo = num(p, 'min'), hi = num(p, 'max', 1);
        const a = Math.max(1 / 64, num(p, 'rateA', 1)), bb = Math.max(1 / 64, num(p, 'rateB', 0.125)), duty = Math.max(0.05, Math.min(0.95, num(p, 'duty', 0.5)));
        const exp = str(p, 'curve', 'exp') === 'exp';
        const len = range.to - range.from;
        const out: KfPoint[] = [];
        let b = range.from;
        for (let k = 0; b < range.to - 1e-6 && k < 20000; k++) {
          const u = (b - range.from) / len;
          const per = exp ? a * Math.pow(bb / a, u) : lerp(a, bb, u);
          out.push([b, hi, 'stepped'], [Math.min(range.to, b + per * duty), lo, 'stepped']);
          b += per;
        }
        return out;
      },
    },
  ];
}
