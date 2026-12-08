/**
 * MODIFIERS — reshape what a generator made, before it is written. They always run in this order,
 * whatever order they were switched on in (so the same settings always make the same keys):
 *
 *   1. SHIFT     move the whole shape later or earlier; what falls off one end comes back in at the other
 *   2. REVERSE   play it backwards (exact: ease-in and ease-out trade places, a hold-then-jump becomes a cut)
 *   3. SWING     push the keys on the off-beat 8ths / 16ths late (on the song's own grid: its Beat-1 anchors)
 *   4. HUMANIZE  nudge every key's value and time a little (seeded: the same seed nudges the same way)
 *   5. INVERT    upside down (v → 1 − v)
 *   6. DEPTH     fade the shape's depth in at the start and out at the end (towards its own floor)
 *   7. QUANTIZE  only so many levels: a staircase, stepped exactly where the curve crosses between them
 *   8. CLAMP     keep it between two levels (a key goes where the curve crosses one)
 *   9. SMOOTH    straight segments become smooth ones
 *  10. THIN      drop keys the curve does not need (measured on the real eases, against the original)
 *
 * Time first, then values, then the keys themselves. Pure: key arrays in, key arrays out.
 */
import { modeKindOf } from '../parameterEvaluation';
import type { KfPoint } from '../state';
import { tempoGridSpans, type TempoGridSpan } from '../tempoMap';
import { beatsFmt, num, pctFmt, str } from './params';
import { append, clamp01, clipKeys, mapValues, modeOf, normalizeKeys, r3, resampleKeys, reverseKeyArray, segProgress, shiftKeys, thinKeyArray } from './util';
import { noise } from './legacy';
import type { GenContext, GenParams, ModifierDef, ModifierSpec, ModKind } from './types';

export const MOD_ORDER: readonly ModKind[] = ['shift', 'reverse', 'swing', 'humanize', 'invert', 'fade', 'quantize', 'clamp', 'smooth', 'thin'];

let defs: ModifierDef[] | null = null;
/** The modifiers in the order they run. */
export function modifierDefs(): ModifierDef[] {
  return (defs ??= [
    { kind: 'shift', name: 'SHIFT', blurb: 'move it later (or earlier) — what falls off one end comes back at the other', params: [{ type: 'range', key: 'beats', label: 'BY', default: 1, min: -16, max: 16, step: 0.125, fmt: (v) => `${v > 0 ? '+' : ''}${v} b` }] },
    { kind: 'reverse', name: 'REVERSE', blurb: 'play it backwards', params: [] },
    { kind: 'swing', name: 'SWING', blurb: 'push the off-beat keys late', params: [{ type: 'range', key: 'amount', label: 'SWING', default: 0.62, min: 0.5, max: 0.75, step: 0.01, fmt: pctFmt, hint: '50% = straight · 66% = triplet feel' }, { type: 'chips', key: 'grid', label: 'GRID', default: '8', options: [['8', '8THS'], ['16', '16THS']] }] },
    { kind: 'humanize', name: 'HUMANIZE', blurb: 'nudge each key a little, never the same way twice (but the same for a seed)', params: [{ type: 'range', key: 'value', label: 'VALUE', default: 0.05, min: 0, max: 0.3, step: 0.01, hint: 'the most a value moves' }, { type: 'range', key: 'time', label: 'TIME', default: 0.03, min: 0, max: 0.25, step: 0.01, fmt: beatsFmt, hint: 'the most a key moves in time' }, { type: 'seed', key: 'seed', label: 'SEED', default: 1 }] },
    { kind: 'invert', name: 'INVERT', blurb: 'upside down', params: [] },
    { kind: 'fade', name: 'DEPTH FADE', blurb: 'the shape grows in from its floor at the start and shrinks back at the end', params: [{ type: 'range', key: 'in', label: 'IN', default: 4, min: 0, max: 64, step: 0.25, fmt: beatsFmt }, { type: 'range', key: 'out', label: 'OUT', default: 0, min: 0, max: 64, step: 0.25, fmt: beatsFmt }] },
    { kind: 'quantize', name: 'QUANTIZE', blurb: 'only so many levels — a staircase', params: [{ type: 'int', key: 'levels', label: 'LEVELS', default: 4, min: 2, max: 16 }] },
    { kind: 'clamp', name: 'CLAMP', blurb: 'keep it between two levels', params: [{ type: 'range', key: 'min', label: 'MIN', default: 0.1, min: 0, max: 1, step: 0.01 }, { type: 'range', key: 'max', label: 'MAX', default: 0.9, min: 0, max: 1, step: 0.01 }] },
    { kind: 'smooth', name: 'SMOOTH', blurb: 'straight segments become smooth ones', params: [] },
    { kind: 'thin', name: 'THIN', blurb: 'drop keys the curve does not need', params: [{ type: 'range', key: 'tol', label: 'TOLERANCE', default: 0.01, min: 0.001, max: 0.05, step: 0.001, hint: 'how far the curve may move (of 0–1) without a key' }] },
  ]);
}

export function modifierDef(kind: ModKind): ModifierDef | undefined {
  return modifierDefs().find((d) => d.kind === kind);
}

/** A modifier's settings with every key filled (its defaults under what was saved). */
export function modParams(kind: ModKind, saved?: GenParams): GenParams {
  const out: GenParams = {};
  for (const p of modifierDef(kind)?.params ?? []) {
    const v = saved?.[p.key];
    out[p.key] = typeof v === typeof p.default && (typeof v !== 'number' || Number.isFinite(v)) ? (v as GenParams[string]) : (p.default as GenParams[string]);
  }
  return out;
}

type Range = { from: number; to: number };

/**
 * SHIFT: the shape rotated inside the range by `d` beats — the lane at b becomes the lane at
 * from + ((b − from − d) mod length). Both sides of the seam are put on ONE number (from + s): worked
 * out two ways they can differ by an ulp, and the sort would then play the jump there backwards.
 */
export function shiftWrap(keys: KfPoint[], r: Range, d: number): KfPoint[] {
  const len = r.to - r.from;
  const s = ((d % len) + len) % len;
  if (s < 1e-6 || len - s < 1e-6) return keys;
  const cut = r.to - s;
  const seam = r.from + s;
  const tail = shiftKeys(clipKeys(keys, cut, r.to), r.from - cut);   // the end, now at the start
  const head = shiftKeys(clipKeys(keys, r.from, cut), s);            // the start, now after it
  if (!tail.length || !head.length) return keys;
  tail[0][0] = r.from;
  tail[tail.length - 1][0] = seam;
  head[0][0] = seam;
  head[head.length - 1][0] = r.to;
  return append(tail, head);
}

/** What a modifier may read of the song besides the keys: its analysis, whose tempo map carries the grid (the GenContext's own). */
export type ModContext = Pick<GenContext, 'A'>;

/**
 * SWING's time warp: the beats in pairs of `P` (a beat for 8ths, half a beat for 16ths), each pair's
 * second half starting at `amount` of it instead of halfway, the rest in proportion — the pair's two
 * ends stay put, so the warp never reorders anything. The pairs sit on the song's own grid, counted
 * from each tempo range's Beat-1 anchor (engine/tempoMap tempoGridSpans: the grid ACCENTS, the rulers
 * and the snap use), not from beat 0 — after a marker whose anchor moved the half-beats to x.4 / x.9,
 * the key on x.4 is on the beat and stays, the one on x.9 is the off-beat and swings. A pair a tempo
 * change cuts in two (the next range counts in another phase) plays straight: its halves belong to two
 * grids. Without a grid (no song) the pairs count from beat 0, as they always did.
 */
export function swingWarp(amount: number, P: number, grid?: readonly TempoGridSpan[] | null): (b: number) => number {
  const s = Math.max(0.5, Math.min(0.75, amount));
  const spans: readonly TempoGridSpan[] = grid?.length ? grid : [{ from: 0, to: Infinity, origin: 0 }];
  const samePhase = (a: number, b: number) => { const q = (a - b) / P; return Math.abs(q - Math.round(q)) < 1e-9; };
  return (b) => {
    // the range the beat is in (a beat on a range's start is that range's, as the grid draws it)
    let lo = 0, hi = spans.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (spans[mid].from <= b + 1e-9) lo = mid; else hi = mid - 1; }
    const o = spans[lo].origin;
    if (!Number.isFinite(o) || !Number.isFinite(b)) return b;
    const base = o + Math.floor((b - o) / P + 1e-9) * P;
    // a whole pair only: every range it reaches into must count in the same phase
    for (let j = lo; j > 0 && spans[j].from > base + 1e-9; j--) if (!samePhase(spans[j - 1].origin, o)) return b;
    for (let j = lo; j + 1 < spans.length && spans[j].to < base + P - 1e-9; j++) if (!samePhase(spans[j + 1].origin, o)) return b;
    const ph = (b - base) / P;
    const w = ph <= 0.5 ? ph * (s / 0.5) : s + (ph - 0.5) * ((1 - s) / 0.5);
    return base + w * P;
  };
}

/**
 * SWING: the song's 8ths (or 16ths) in pairs; a key on the second of a pair moves to `amount` of the
 * pair, the rest in proportion (swingWarp — on the grid `ctx` carries, its Beat-1 anchors included).
 */
export function swingKeys(keys: KfPoint[], r: Range, amount: number, grid: number, ctx?: ModContext | null): KfPoint[] {
  const P = 2 * grid, s = Math.max(0.5, Math.min(0.75, amount));
  if (Math.abs(s - 0.5) < 1e-6) return keys;
  const warp = swingWarp(s, P, ctx?.A ? tempoGridSpans(ctx.A) : null);
  return keys.map((k, i): KfPoint => {
    const b = i === 0 ? r.from : i === keys.length - 1 ? r.to : Math.max(r.from, Math.min(r.to, warp(k[0])));
    return k[2] ? [b, k[1], k[2]] : [b, k[1]];
  });
}

/**
 * HUMANIZE: each key's value moved by up to `dv` and its time by up to `dt` beats — seeded. A cut
 * (keys on one beat) moves as one; no key passes the middle of the gap to its neighbours, so the
 * order never changes. The first and last key keep their beat.
 */
export function humanizeKeys(keys: KfPoint[], dv: number, dt: number, seed: number): KfPoint[] {
  const out = keys.map((k): KfPoint => (k[2] ? [k[0], k[1], k[2]] : [k[0], k[1]]));
  const units: number[][] = [];
  for (let i = 0; i < out.length; i++) { const u = units[units.length - 1]; if (u && Math.abs(out[u[0]][0] - out[i][0]) < 1e-9) u.push(i); else units.push([i]); }
  const orig = units.map((u) => out[u[0]][0]);
  units.forEach((u, j) => {
    for (const i of u) out[i][1] = clamp01(out[i][1] + (2 * noise(seed, i * 2 + 1) - 1) * dv);
    if (j === 0 || j === units.length - 1 || dt <= 0) return;
    const lo = (orig[j - 1] + orig[j]) / 2, hi = (orig[j] + orig[j + 1]) / 2;
    const b = Math.max(lo, Math.min(hi, orig[j] + (2 * noise(seed + 7919, j) - 1) * dt));
    for (const i of u) out[i][0] = b;
  });
  return out;
}

/** DEPTH FADE: v → floor + (v − floor)·g, g rising 0→1 over the first `fin` beats and falling 1→0 over the last `fout`. */
export function fadeDepth(keys: KfPoint[], r: Range, fin: number, fout: number): KfPoint[] {
  const len = r.to - r.from;
  const a = Math.max(0, Math.min(len, fin)), z = Math.max(0, Math.min(len, fout));
  if (a < 1e-6 && z < 1e-6) return keys;
  let floor = Infinity;
  for (const k of keys) if (k[1] < floor) floor = k[1];            // (a loop: Math.min(...) runs out of stack on a big shape)
  const g = (b: number) => { let x = 1; if (a > 0) x = Math.min(x, (b - r.from) / a); if (z > 0) x = Math.min(x, (r.to - b) / z); return clamp01(x); };
  const map = (v: number, b: number) => floor + (v - floor) * g(b);
  const step = 1 / 16;
  if (a + z >= len - 1e-6) return resampleKeys(keys, r.from, r.to, step, map);
  const parts: KfPoint[] = [];
  if (a > 0) append(parts, resampleKeys(keys, r.from, r.from + a, step, map));
  append(parts, clipKeys(keys, r.from + a, r.to - z));
  if (z > 0) append(parts, resampleKeys(keys, r.to - z, r.to, step, map));
  return parts;
}

/**
 * QUANTIZE: the lane held on the nearest of `levels` levels — a STEPPED key wherever a segment crosses
 * halfway between two levels (found on the segment's own ease), so the staircase is exact.
 */
export function quantizeKeys(keys: KfPoint[], levels: number): KfPoint[] {
  const L = Math.max(2, Math.round(levels));
  const q = (v: number) => Math.round(clamp01(v) * (L - 1)) / (L - 1);
  const out: KfPoint[] = [];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i], nx = keys[i + 1];
    out.push([k[0], q(k[1]), 'stepped']);
    if (!nx) continue;
    const mode = modeOf(k), d = nx[0] - k[0];
    if (modeKindOf(mode) === 'stepped' || !(d > 1e-9) || q(k[1]) === q(nx[1])) continue;   // (the registry's kind of the canonical string)
    const v0 = k[1], v1 = nx[1], up = v1 > v0;
    // every half-way line between v0 and v1, in the order the segment meets them
    const lines: number[] = [];
    for (let j = 0; j < L - 1; j++) { const h = (j + 0.5) / (L - 1); if (h > Math.min(v0, v1) && h < Math.max(v0, v1)) lines.push(h); }
    if (!up) lines.reverse();
    for (const h of lines) {
      let lo = 0, hi = 1;
      for (let it = 0; it < 40; it++) { const m = (lo + hi) / 2; const v = v0 + (v1 - v0) * segProgress(mode, m); if ((v < h) === up) lo = m; else hi = m; }
      out.push([k[0] + d * hi, q(up ? h + 1e-6 : h - 1e-6), 'stepped']);
    }
  }
  // repeats of one level are one key
  const merged: KfPoint[] = [];
  for (const k of out) { const p = merged[merged.length - 1]; if (p && p[1] === k[1] && k[0] > p[0]) continue; merged.push(k); }
  if (merged[merged.length - 1][0] < keys[keys.length - 1][0]) merged.push([keys[keys.length - 1][0], merged[merged.length - 1][1]]);
  return merged;
}

type ModFn = (keys: KfPoint[], r: Range, p: GenParams, ctx?: ModContext | null) => KfPoint[];
const MODS: Record<ModKind, ModFn> = {
  shift: (k, r, p) => shiftWrap(k, r, num(p, 'beats', 1)),
  reverse: (k, r) => reverseKeyArray(k, r.from, r.to),
  swing: (k, r, p, ctx) => swingKeys(k, r, num(p, 'amount', 0.62), str(p, 'grid', '8') === '16' ? 0.25 : 0.5, ctx),
  humanize: (k, _r, p) => humanizeKeys(k, Math.max(0, num(p, 'value', 0.05)), Math.max(0, num(p, 'time', 0.03)), num(p, 'seed', 1)),
  invert: (k) => k.map((x): KfPoint => (x[2] ? [x[0], r3(1 - x[1]), x[2]] : [x[0], r3(1 - x[1])])),
  fade: (k, r, p) => fadeDepth(k, r, num(p, 'in', 4), num(p, 'out')),
  quantize: (k, _r, p) => quantizeKeys(k, num(p, 'levels', 4)),
  clamp: (k, _r, p) => { const a = clamp01(num(p, 'min', 0.1)), b = clamp01(num(p, 'max', 0.9)); return mapValues(k, (v) => v, Math.min(a, b), Math.max(a, b)); },
  // (a straight segment by the registry's kind of its canonical mode — modeOf — becomes smooth; every other kind is left alone)
  smooth: (k) => k.map((x, i): KfPoint => (i < k.length - 1 && (modeKindOf(modeOf(x)) ?? 'linear') === 'linear' && k[i + 1][0] - x[0] > 1e-9 ? [x[0], x[1], 'smooth'] : x)),
  thin: (k, _r, p) => thinKeyArray(k, Math.max(1e-4, num(p, 'tol', 0.01))),
};

/** The modifiers switched on, in the order they run. */
export function activeModifiers(mods: readonly ModifierSpec[] | undefined): ModifierSpec[] {
  if (!mods?.length) return [];
  const out: ModifierSpec[] = [];
  for (const kind of MOD_ORDER) { const m = mods.find((x) => x.kind === kind && x.on); if (m) out.push(m); }
  return out;
}

/**
 * Run the switched-on modifiers over normalised keys covering `range`, in MOD_ORDER. With none on,
 * the very same array comes back (so the GENERATOR's keys are untouched). `ctx` is the song they are
 * for (the GenContext, or just its analysis): SWING phases its pairs from its grid — without one, from beat 0.
 */
export function applyModifiers(keys: KfPoint[], mods: readonly ModifierSpec[] | undefined, range: Range, ctx?: ModContext | null): KfPoint[] {
  const active = activeModifiers(mods);
  if (!active.length || !keys.length) return keys;
  const r = { from: Math.min(range.from, range.to), to: Math.max(range.from, range.to) };
  if (!(r.to - r.from > 1e-9)) return keys;
  let ks = keys;
  for (const m of active) ks = normalizeKeys(MODS[m.kind](ks, r, modParams(m.kind, m.p), ctx), r.from, r.to);
  return ks;
}

/** A modifier's settings in a few words (its row in MODIFIERS). */
export function modSummary(m: ModifierSpec): string {
  const p = modParams(m.kind, m.p);
  switch (m.kind) {
    case 'shift': return `${num(p, 'beats') > 0 ? '+' : ''}${num(p, 'beats')} b`;
    case 'swing': return `${Math.round(num(p, 'amount') * 100)}% · ${str(p, 'grid')}THS`;
    case 'humanize': return `±${num(p, 'value')} · ±${num(p, 'time')} b`;
    case 'fade': return `in ${num(p, 'in')} b · out ${num(p, 'out')} b`;
    case 'quantize': return `${num(p, 'levels')} levels`;
    case 'clamp': return `${num(p, 'min')}–${num(p, 'max')}`;
    case 'thin': return `±${num(p, 'tol')}`;
    default: return '';
  }
}

