/**
 * 0.25.0 — REPLACE twice with the same settings is a no-op (the W2-GENERATOR review, H1), and a REPLACE with OTHER
 * settings after it leaves the lane outside the range as the first did (the G-GEN review, H2). The first REPLACE re-draws
 * an ease the range cuts into up to its edge and writes the head (the value the lane arrives with) or the tail (the value
 * it leaves with) on the edge. The edge-unit collapse used to read those as a cut of the lane on the NEXT APPLY: it
 * swallowed re-drawn keys a few thousandths of a beat before the edge (or the head beside them), so a second APPLY with
 * nothing changed took an undo step and moved the lane OUTSIDE the range by up to about 0.38. H1's build still kept such
 * keys where one segment next to the edge would miss a tight wave by more than 2e-3; when the first APPLY's value equalled
 * the lane's on the edge the edge held ONE key beside them, and the next APPLY with other settings ramped the lane
 * outside into its new value (0.25 off). Now no re-drawn key comes within CUT_UNIT_BEATS + 5e-4 of an edge on any path
 * (span.fitSlice's lattice: the stretch next to the edge is one segment, and a slice no longer than that is one segment
 * from the lane's own key), so a pair of keys that close at an edge is the lane's own cut or a key-on-key; only a real
 * cut the edge splits (a value jump between two lane keys under CUT_UNIT_BEATS apart, the lane not already cutting ON the
 * edge) gives up what the blend wrote between its keys. Outside, the lane stays within 2e-3 of what it was wherever the
 * ease an edge cuts is 1/4 beat or longer — measured by blendKeys as `edgeError` — or within 0.24's own re-draw of the
 * same slice where that was looser; a tighter wave's edge plays what one segment can (REDRAW_BOUND's statement).
 */
import { describe, expect, it } from 'vitest';
import { blendKeys, REDRAW_BOUND } from './blend';
import { generatorDef, runGenerator, syntheticContext } from './registry';
import { shapeKeys, DEFAULT_SHAPE } from './legacy';
import { clamp01, cleanMode, CUT_UNIT_BEATS, r3, sliceSegment, valueAfter } from './util';
import { sampleKeysSorted, segmentModeString } from '../parameterEvaluation';
import type { KfPoint } from '../state';

/** The lattice a re-draw keeps from an edge (span.fitSlice): a cut unit, plus the hair a float of 0.02 reads as less. */
const LATTICE = CUT_UNIT_BEATS + 5e-4;
/** … on the 1e-3 grid: the nearest beat a re-drawn key may take to an edge. */
const LATTICE_GRID = 0.021;
const run = (id: string, p: Record<string, unknown>, from: number, to: number) => runGenerator(generatorDef(id)!, syntheticContext({ from, to }), p);
/** What writeKeys compares: beats, values and raw modes, key by key (generator.ts sameKeys). */
const same = (a: readonly KfPoint[], b: readonly KfPoint[]) => a.length === b.length && a.every((k, i) => k[0] === b[i][0] && k[1] === b[i][1] && (k[2] ?? '') === (b[i][2] ?? ''));
/** The first place two lanes differ, for the failure message. */
function firstDiff(a: readonly KfPoint[], b: readonly KfPoint[]): string {
  for (let i = 0; i < Math.max(a.length, b.length); i++) if (!a[i] || !b[i] || a[i][0] !== b[i][0] || a[i][1] !== b[i][1] || (a[i][2] ?? '') !== (b[i][2] ?? '')) return `key ${i}: ${JSON.stringify(a[i])} then ${JSON.stringify(b[i])}`;
  return 'none';
}

/** REPLACE, then the same REPLACE again on what it wrote. */
function twice(keys: readonly KfPoint[], smooth: boolean, gen: readonly KfPoint[], from: number, to: number) {
  const r1 = blendKeys({ keys, smooth }, gen, { from, to });
  const r2 = blendKeys({ keys: r1.keys, smooth }, gen, { from, to });
  return { r1, r2 };
}

/**
 * How far `after` plays from `before` outside [from, to], at every 1e-3 beat within `near` beats of the edges (and every
 * 0.1 beat further out). Where the lane really cuts across an edge — its segment over the edge a value jump between two
 * keys under CUT_UNIT_BEATS apart, the lane not cutting ON the edge (blend.ts splitsCut) — the REPLACE swallows that
 * ramp by design: the stretch between its outer key and the edge is left out. Nowhere else [the G2-GEN review: a lane
 * key a cut unit from the edge with an ordinary segment across it was left out too, and hid a 0.9 ramp outside].
 */
function outsideMiss(before: readonly KfPoint[], after: readonly KfPoint[], smooth: boolean, from: number, to: number, end: number, near = 3): { miss: number; at: number } {
  let ib = -1, ia = before.length;
  for (let i = 0; i < before.length; i++) { if (before[i][0] < from - 1e-6) ib = i; if (before[i][0] > to + 1e-6 && ia === before.length) ia = i; }
  const on = (e: number) => before.filter((k) => Math.abs(k[0] - e) <= 1e-6).length;
  const jump = (k0: KfPoint | undefined, k1: KfPoint | undefined) => !!k0 && !!k1 && k1[0] - k0[0] < CUT_UNIT_BEATS && k1[1] !== k0[1];
  const headStop = jump(before[ib], before[ib + 1]) && on(from) < 2 ? before[ib][0] : from;
  const tailStart = jump(before[ia - 1], before[ia]) && on(to) < 2 ? before[ia][0] : to;
  let miss = 0, at = NaN;
  const check = (x: number) => {
    const d = Math.abs(sampleKeysSorted(after as KfPoint[], x, smooth) - sampleKeysSorted(before as KfPoint[], x, smooth));
    if (d > miss) { miss = d; at = x; }
  };
  for (let x = 0; x < from - near; x += 0.1) check(r3(x));
  for (let m = Math.max(0, Math.round((from - near) * 1000)); m <= Math.round(headStop * 1000); m++) { const x = m / 1000; if (x < headStop || headStop === from) check(x); }
  for (let m = Math.round(tailStart * 1000) + 1; m <= Math.round(Math.min(end, to + near) * 1000); m++) check(m / 1000);
  for (let x = to + near; x <= end; x += 0.1) check(r3(x));
  return { miss, at };
}

/** efcc896's re-draw of the part [a, b] of k0 → k1, frozen: util.sliceSegment's 64 samples, then onto the 1e-3 grid. */
function efcSlice(k0: KfPoint, k1: KfPoint, a: number, b: number): KfPoint[] {
  const out: KfPoint[] = [];
  for (const k of sliceSegment(k0, k1, a, b)) {
    const x = out.length ? r3(k[0]) : a;
    if (out.length && (x <= out[out.length - 1][0] || x >= b - 1e-9)) continue;
    out.push([x, r3(clamp01(k[1])), cleanMode(k[2]) ?? 'linear']);
  }
  return out;
}

/**
 * The existing bound: how far 0.24's re-draw (efcSlice) of the eased segments the edges cut into played from the lane,
 * at every 1e-3 beat of those slices — 0 where no segment is re-drawn (a key on the edge, straight, held, flat).
 */
function efcRedrawMiss(lane: readonly KfPoint[], smooth: boolean, from: number, to: number): number {
  let w = 0;
  const measure = (keys: KfPoint[], a: number, b: number) => {
    for (let m = Math.round(a * 1000); m <= Math.round(b * 1000); m++) {
      const x = m / 1000;
      w = Math.max(w, Math.abs(sampleKeysSorted(keys, x, false) - sampleKeysSorted(lane as KfPoint[], x, smooth)));
    }
  };
  const eased = (k0: KfPoint, k1: KfPoint) => { const m = segmentModeString(k0, smooth); return m !== 'linear' && m !== 'stepped' && k0[1] !== k1[1] ? m : null; };
  let nb = 0;
  while (nb < lane.length && lane[nb][0] < from - 1e-6) nb++;
  let na = nb;
  while (na < lane.length && lane[na][0] <= to + 1e-6) na++;
  const p = nb > 0 ? lane[nb - 1] : null, q = lane[nb];
  const mh = p && q && q[0] > from + 1e-6 ? eased(p, q) : null;
  if (p && q && mh) measure([...efcSlice([p[0], p[1], mh], q, p[0], from), [from, r3(clamp01(sampleKeysSorted(lane as KfPoint[], from, smooth)))]], p[0], from);
  const pp = na > 0 ? lane[na - 1] : null, qq = lane[na];
  const mt = pp && qq && pp[0] < to - 1e-6 ? eased(pp, qq) : null;
  if (pp && qq && mt) measure([...efcSlice([pp[0], pp[1], mt], qq, to, qq[0]), [qq[0], qq[1]]], to, qq[0]);
  return w;
}

/** An edge cuts into an ease shorter than 1/4 beat (re-drawn) — where REDRAW_BOUND states no 2e-3. */
function tightCut(lane: readonly KfPoint[], smooth: boolean, from: number, to: number): boolean {
  const eased = (k0: KfPoint, k1: KfPoint) => { const m = segmentModeString(k0, smooth); return m !== 'linear' && m !== 'stepped' && k0[1] !== k1[1]; };
  let nb = 0;
  while (nb < lane.length && lane[nb][0] < from - 1e-6) nb++;
  let na = nb;
  while (na < lane.length && lane[na][0] <= to + 1e-6) na++;
  const p = lane[nb - 1], q = lane[nb], pp = lane[na - 1], qq = lane[na];
  return (!!p && !!q && q[0] > from + 1e-6 && eased(p, q) && q[0] - p[0] < 0.25)
    || (!!pp && !!qq && pp[0] < to - 1e-6 && eased(pp, qq) && qq[0] - pp[0] < 0.25);
}

/**
 * Keys of `after` within LATTICE of an edge (but not on it) that are on no beat of `before` and were not written: a
 * re-draw's. There are none at ANY edge [review H2] — where the lane's own key before (after) the edge is itself that
 * close, the slice between them is one segment from that key, re-spelled on its own beat.
 */
function redrawnNearEdges(before: readonly KfPoint[], after: readonly KfPoint[], written: readonly KfPoint[], from: number, to: number): KfPoint[] {
  const beats = new Set(before.map((k) => k[0]));
  const fresh = new Set(written);
  return after.filter((k) => !fresh.has(k) && !beats.has(k[0]) && ((k[0] > from - LATTICE && k[0] < from - 1e-6) || (k[0] > to + 1e-6 && k[0] < to + LATTICE)));
}

describe('REPLACE twice with the same settings changes nothing (0.25.0 review H1)', () => {
  const FROM = 54.4, TO = 70.4;
  const GEN = run('constant', { value: 0.5 }, FROM, TO);

  it('the review head repro: a smooth segment 54.16 to 54.41 across the edge — the second REPLACE is a no-op', () => {
    const lane: KfPoint[] = [[0, 0.1, 'linear'], [50, 0.3, 'linear'], [54.16, 0.3, 'smooth'], [54.41, 0.9, 'linear'], [60, 0.8, 'linear'], [80, 0.3, 'linear'], [90, 0.5]];
    const { r1, r2 } = twice(lane, false, GEN, FROM, TO);
    expect(same(r2.keys, r1.keys), firstDiff(r1.keys, r2.keys)).toBe(true);
    // the re-draw keeps its keys a whole lattice step before the edge, and the outside plays as it did (the head on the 1e-3 grid)
    expect(redrawnNearEdges(lane, r1.keys, r1.written, FROM, TO)).toEqual([]);
    expect(outsideMiss(lane, r1.keys, false, FROM, TO, 90).miss).toBeLessThanOrEqual(1e-3);
    // the edge: the value the lane arrives with, then the new level
    expect(r1.keys.filter((k) => k[0] === FROM).map((k) => k[1])).toEqual([r3(0.3 + 0.6 * (3 * (0.24 / 0.25) ** 2 - 2 * (0.24 / 0.25) ** 3)), 0.5]);
  });

  it('the review tail repro: an ease-out 70.39 to 70.64 across the edge — the second REPLACE is a no-op', () => {
    const lane: KfPoint[] = [[0, 0.1, 'linear'], [50, 0.3, 'linear'], [60, 0.8, 'linear'], [70.39, 0.9, 'easeout'], [70.64, 0.2, 'linear'], [80, 0.3, 'linear'], [90, 0.5]];
    const { r1, r2 } = twice(lane, false, GEN, FROM, TO);
    expect(same(r2.keys, r1.keys), firstDiff(r1.keys, r2.keys)).toBe(true);
    expect(redrawnNearEdges(lane, r1.keys, r1.written, FROM, TO)).toEqual([]);
    expect(outsideMiss(lane, r1.keys, false, FROM, TO, 90).miss).toBeLessThanOrEqual(1e-3);
  });

  it('short eased segments (smooth, ease-in, ease-out, bend ±0.5; 0.25 to 2 beats) across either edge: a no-op the second time, the outside held', () => {
    const modes = ['smooth', 'easein', 'easeout', 'bend:0.500', 'bend:-0.500'];
    let cases = 0, worst = 0;
    for (const mode of modes) {
      for (const len of [0.25, 0.5, 1, 2]) {
        for (let off = 0.001; off < len; off += len / 13) {
          for (const edge of ['from', 'to'] as const) {
            const e = edge === 'from' ? FROM : TO;
            const s = r3(e - off), q = r3(s + len);
            if (!(s < e && q > e)) continue;
            const lane: KfPoint[] = [[0, 0.1, 'linear'], [s - 3, 0.4, 'linear'], [s, 0.15, mode], [q, 0.95, 'linear'], [q + 4, 0.3, 'linear'], [95, 0.6]];
            if (edge === 'from') lane.splice(4, 0, [65, 0.2, 'linear']); else lane.splice(1, 0, [58, 0.7, 'linear']);
            lane.sort((a, b) => a[0] - b[0]);
            const { r1, r2 } = twice(lane, false, GEN, FROM, TO);
            const what = `${mode} ${len} beats from ${s} across ${edge}`;
            expect(same(r2.keys, r1.keys), `${what}: ${firstDiff(r1.keys, r2.keys)}`).toBe(true);
            expect(redrawnNearEdges(lane, r1.keys, r1.written, FROM, TO), what).toEqual([]);
            const m = outsideMiss(lane, r1.keys, false, FROM, TO, 95, len + 1);
            worst = Math.max(worst, m.miss);
            expect(m.miss, `${what}: missed at ${m.at}`).toBeLessThanOrEqual(Math.max(2e-3, efcRedrawMiss(lane, false, FROM, TO)));
            cases++;
          }
        }
      }
    }
    expect(cases).toBeGreaterThan(300);
    expect(worst).toBeGreaterThan(0);
  });

  it('a lane a GENERATOR sine wrote (cycles of 1/4, 1/2 and 1 beat), then CONSTANT into six bar-snapped sections twice: the second changes nothing, the outside held', () => {
    for (const cycleBeats of [0.25, 0.5, 1]) {
      const sine = shapeKeys({ ...DEFAULT_SHAPE(), wave: 'sine', cycleBeats }, { from: 0, to: 128 });
      let keys = blendKeys({ keys: [], smooth: true }, sine, { from: 0, to: 128 }).keys;
      const lane = keys;
      for (const [from, to] of [[2.4, 18.4], [18.4, 34.4], [34.4, 54.4], [54.4, 70.4], [70.4, 90.4], [90.4, 110.4]]) {
        const gen = run('constant', { value: 0.35 }, from, to);
        const { r1, r2 } = twice(keys, true, gen, from, to);
        const what = `sine ${cycleBeats} into ${from}–${to}`;
        expect(same(r2.keys, r1.keys), `${what}: ${firstDiff(r1.keys, r2.keys)}`).toBe(true);
        keys = r1.keys;
      }
      // the bound: a REPLACE of 8 beats from every 0.137 beat of the lane (every phase of the wave at the edges) keeps
      // the lattice at every edge [review H2], and plays outside as blendKeys measured (edgeError, the key on the edge on
      // the grid aside). A 1-beat wave (eases of 1/8 beat, rising 0.35 at most) stays within REDRAW_BOUND. A tighter wave
      // turns more within 0.021 beat of the edge than one segment follows: what REDRAW_BOUND's statement gives — the
      // ½-beat one about 4e-3 (0.24 went 4.6e-3), the ¼-beat one 1.7e-2 (0.24 went 8.6e-3, with keys a few thousandths of
      // a beat from the edge — the keys the next APPLY with other settings read as a cut).
      const stated: Record<number, number> = { 1: REDRAW_BOUND, 0.5: 4.5e-3, 0.25: 1.8e-2 };
      let worst = 0, worstError = 0, edges = 0;
      for (let from = 2.4; from < 110; from = r3(from + 0.137)) {
        const to = r3(from + 8), gen = run('constant', { value: 0.35 }, from, to);
        const r = blendKeys({ keys: lane, smooth: true }, gen, { from, to });
        const m = outsideMiss(lane, r.keys, true, from, to, 128, 1).miss;
        expect(m, `sine ${cycleBeats} into ${from}–${to}`).toBeLessThanOrEqual(Math.max(r.edgeError, 5e-4) + 1e-12);
        worst = Math.max(worst, m);
        worstError = Math.max(worstError, r.edgeError);
        edges++;
        expect(redrawnNearEdges(lane, r.keys, r.written, from, to), `sine ${cycleBeats} into ${from}–${to}`).toEqual([]);
      }
      expect(edges).toBeGreaterThan(700);
      expect(worstError, `sine ${cycleBeats}`).toBeLessThanOrEqual(stated[cycleBeats]);
      expect(worst).toBeGreaterThan(0);
    }
  }, 30_000);
});

// ---------- the fuzz ----------

/** A small seeded generator (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MODES = ['linear', 'linear', 'smooth', 'easein', 'easeout', 'stepped', 'bend:0.500', 'bend:-0.400', 'bend:0.250', undefined];

/** Keys around one edge: the shapes that meet it in real lanes. */
function aroundEdge(R: () => number, e: number, side: 'from' | 'to'): KfPoint[] {
  const v = () => r3(R());
  const m = () => MODES[Math.floor(R() * MODES.length)] ?? 'linear';
  const k = Math.floor(R() * 11);
  const s = side === 'from' ? -1 : 1;
  switch (k) {
    // the lane's own key a cut unit or less OUTSIDE the edge, its segment across the edge an ordinary one (0.02 beat or
    // longer: no cut) — and the same with the lane cutting ON the edge too [the G2-GEN review]
    case 8: {
      const d = r3(0.001 + R() * 0.019), len = r3(d + 0.02 + R() * 0.5);
      return side === 'from' ? [[r3(e - d), v(), m()], [r3(e - d + len), v(), 'linear']] : [[r3(e + d - len), v(), m()], [r3(e + d), v(), 'linear']];
    }
    case 9: { const d = r3(0.001 + R() * 0.019); return [[r3(e + s * d), v(), m()], [e, v(), 'linear'], [e, v(), m()]]; }
    case 0: { const len = r3(0.25 + R() * 1.75), off = r3(0.001 + R() * (len - 0.002)); return [[r3(e - off), v(), m()], [r3(e - off + len), v(), 'linear']]; }
    case 1: return [[r3(e - 0.001), v(), 'linear'], [e, v(), 'linear']];                          // Cole's cut, arriving on the edge
    case 2: return [[e, v(), 'linear'], [r3(e + 0.001), v(), 'linear']];                          // … and leaving it
    case 3: { const a = r3(0.001 + R() * 0.015), b = r3(0.001 + R() * 0.015); return [[r3(e - a), v(), m()], [r3(e + b), v(), 'linear']]; }   // the edge inside a cut
    case 4: return [[e, v(), 'linear'], [e, v(), m()]];                                            // a key-on-key cut on the edge
    case 5: { const n = 1 + Math.floor(R() * 3), out: KfPoint[] = []; for (let i = 0; i < n; i++) out.push([r3(e + s * (0.001 + R() * 0.03)), v(), m()]); return out; }   // keys a hair away
    case 6: { const d = r3(0.002 + R() * 0.03); return [[r3(e - d), v(), m()], [r3(e - d + 0.001), v(), 'linear']]; }  // a cut just before
    case 7: { const d = r3(0.002 + R() * 0.03); return [[r3(e + d), v(), m()], [r3(e + d + 0.001), v(), 'linear']]; }  // a cut just after
    default: return [];
  }
}

/** A random lane over [0, 100] with the edges' shapes, sorted, at most two keys on a beat, every key but the last with a mode (or none on a smooth lane). */
function fuzzLane(R: () => number, from: number, to: number): KfPoint[] {
  const ks: KfPoint[] = [[0, r3(R()), 'linear']];
  for (let i = 0, n = 3 + Math.floor(R() * 8); i < n; i++) ks.push([r3(R() * 100), r3(R()), MODES[Math.floor(R() * MODES.length)] as string]);
  ks.push(...aroundEdge(R, from, 'from'), ...aroundEdge(R, to, 'to'));
  ks.push([100, r3(R())]);
  ks.sort((a, b) => a[0] - b[0]);
  const out: KfPoint[] = [];
  for (const k of ks) {
    if (k[0] < 0 || k[0] > 100) continue;
    const n = out.length;
    if (n >= 2 && out[n - 1][0] === k[0] && out[n - 2][0] === k[0]) continue;
    out.push(k[2] === undefined ? [k[0], k[1]] : k);
  }
  return out;
}

describe('the fuzz: REPLACE twice over random lanes', () => {
  it('the second REPLACE never changes the lane, cuts the edges split land on the new keys, and the outside stays within 2e-3 or the bound 0.24 had', () => {
    const GENS: [string, Record<string, unknown>][] = [['constant', { value: 0.5 }], ['constant', { value: 0.1234567 }], ['sine', {}], ['strobe', {}], ['exp-saw', {}], ['ramp', {}]];
    const R = rng(0x25_0_2);
    let landed = 0, offLattice = 0;
    for (let it = 0; it < 600; it++) {
      const from = r3(8 + R() * 40);
      const to = r3(from + 0.5 + R() * 30);
      const lane = fuzzLane(R, from, to);
      const smooth = R() < 0.5;
      const [id, p] = GENS[Math.floor(R() * GENS.length)];
      const gen = run(id, p, from, to);
      const what = `#${it} ${id} into ${from}–${to} (${smooth ? 'smooth' : 'linear'}) lane ${JSON.stringify(lane)}`;
      const { r1, r2 } = twice(lane, smooth, gen, from, to);
      expect(same(r2.keys, r1.keys), `${what}: ${firstDiff(r1.keys, r2.keys)}`).toBe(true);
      if (redrawnNearEdges(lane, r1.keys, r1.written, from, to).length) offLattice++;
      const m = outsideMiss(lane, r1.keys, smooth, from, to, 100);
      // (an ease under 1/4 beat an edge cuts plays what one segment next to the edge follows: REDRAW_BOUND's statement —
      // held by the measure below. The stretch a lane key a cut unit from the edge leaves is checked now too)
      if (!tightCut(lane, smooth, from, to)) expect(m.miss, `${what}: missed ${m.miss} at ${m.at}`).toBeLessThanOrEqual(Math.max(2e-3, efcRedrawMiss(lane, smooth, from, to)));
      // … and as blendKeys measured it (the key on an edge on the grid aside)
      expect(m.miss, `${what}: missed ${m.miss} at ${m.at}, measured ${r1.edgeError}`).toBeLessThanOrEqual(Math.max(r1.edgeError, 5e-4) + 1e-12);
      // a jump the edge split landed on the new keys: the only key on `from` is a new one, off the value the lane arrived with
      const onFrom = r1.keys.filter((k) => k[0] === from);
      if (onFrom.length === 1 && r1.written.includes(onFrom[0]) && Math.abs(sampleKeysSorted(lane, from, smooth) - onFrom[0][1]) > 1e-3) landed++;
    }
    expect(landed).toBeGreaterThan(10);
    // re-drawn keys keep off the edges, on every path [review H2]
    expect(offLattice).toBe(0);
  });
});

// ---------- a changed APPLY after the first (review H2) ----------

/** CONSTANT `v` over [from, to], as GENERATOR › CONSTANT writes it. */
const constant = (v: number, from: number, to: number) => run('constant', { value: v }, from, to);

/** The value the lane arrives at `from` with, as the head on the edge holds it (on the grid). */
const headValue = (lane: readonly KfPoint[], smooth: boolean, from: number) => r3(clamp01(sampleKeysSorted(lane as KfPoint[], from, smooth)));
/** The value the lane leaves `to` with, on the grid — what a tail on the edge holds. */
const tailValue = (lane: readonly KfPoint[], smooth: boolean, to: number) => r3(clamp01(valueAfter(lane, to, smooth)));

/**
 * What a chain of APPLYs may move the lane outside by: 2e-3, or what one APPLY of any of them straight onto the lane
 * re-draws its edges within (blendKeys' own measure — a tight wave's edge, REDRAW_BOUND's statement).
 */
function chainBound(lane: readonly KfPoint[], smooth: boolean, gens: readonly (readonly KfPoint[])[], from: number, to: number): number {
  let b = 2e-3;
  for (const g of gens) b = Math.max(b, blendKeys({ keys: lane, smooth }, g, { from, to }).edgeError);
  return b + 1e-12;
}

/**
 * The lane REPLACEd with each of `gens` in turn over [from, to]. After each, the same REPLACE again changes no key (a
 * no-op: no undo step); outside the range every step plays within `bound` of the lane as it was (its own cut units at the
 * edges aside: outsideMiss); and no re-drawn key sits within a cut unit of an edge. The worst miss.
 */
function chain(lane: readonly KfPoint[], smooth: boolean, gens: readonly (readonly KfPoint[])[], from: number, to: number, end: number, bound: number, what: string, near = 3): number {
  let keys = lane as KfPoint[];
  let worst = 0;
  gens.forEach((g, i) => {
    const r = blendKeys({ keys, smooth }, g, { from, to });
    const again = blendKeys({ keys: r.keys, smooth }, g, { from, to });
    expect(same(again.keys, r.keys), `${what} · APPLY ${i + 1} twice: ${firstDiff(r.keys, again.keys)}`).toBe(true);
    const m = outsideMiss(lane, r.keys, smooth, from, to, end, near);
    expect(m.miss, `${what} · APPLY ${i + 1}: ${m.miss} off at ${m.at}`).toBeLessThanOrEqual(bound);
    expect(redrawnNearEdges(lane, r.keys, r.written, from, to), `${what} · APPLY ${i + 1}`).toEqual([]);
    worst = Math.max(worst, m.miss);
    keys = r.keys;
  });
  return worst;
}

describe('a REPLACE with other settings after the first leaves the outside as the first did (0.25.0 review H2)', () => {
  /** The review's lane: a ½-beat GENERATOR sine over the FATHOM fixture's 90 beats, on a smooth lane. */
  const halfSine = () => blendKeys({ keys: [], smooth: true }, shapeKeys({ ...DEFAULT_SHAPE(), wave: 'sine', cycleBeats: 0.5 }, { from: 0, to: 90 }), { from: 0, to: 90 }).keys;

  it('the review repro: CONSTANT 0.5 then CONSTANT 0.9 into 13.126–21.126 (the tail) and 17.624–25.624 (the head)', () => {
    const lane = halfSine();
    for (const [from, to, at] of [[13.126, 21.126, 21.127], [17.624, 25.624, 17.623]]) {
      const what = `sine ½ into ${from}–${to}`;
      const first = blendKeys({ keys: lane, smooth: true }, constant(0.5, from, to), { from, to });
      const second = blendKeys({ keys: first.keys, smooth: true }, constant(0.9, from, to), { from, to });
      // what one CONSTANT 0.9 leaves when applied straight onto the lane
      const straight = blendKeys({ keys: lane, smooth: true }, constant(0.9, from, to), { from, to });
      const bound = Math.max(2e-3, outsideMiss(lane, straight.keys, true, from, to, 90).miss) + 1e-12;
      // the review's beat: 0.248 (0.249) off before — the edge held one key with a re-drawn key 0.002 beat beside it
      expect(Math.abs(sampleKeysSorted(second.keys, at, true) - sampleKeysSorted(lane, at, true)), `${what} at ${at}`).toBeLessThanOrEqual(bound);
      expect(outsideMiss(lane, second.keys, true, from, to, 90).miss, what).toBeLessThanOrEqual(bound);
      // the first APPLY's value was the lane's on the edge, so the edge held one key: the next key out is a lattice step away
      const edge = at > to ? to : from;
      expect(first.keys.filter((k) => k[0] === edge).length, what).toBe(1);
      const next = at > to ? first.keys.find((k) => k[0] > edge)! : [...first.keys].reverse().find((k) => k[0] < edge)!;
      expect(Math.abs(next[0] - edge), what).toBeGreaterThanOrEqual(LATTICE_GRID - 1e-9);
      expect(chain(lane, true, [constant(0.5, from, to), constant(0.9, from, to), constant(0.5, from, to)], from, to, 90, bound, what)).toBeLessThanOrEqual(bound);
    }
  });

  it('GENERATOR sines of ¼, ½ and 1 beat, 4 beats from every 0.173 beat: CONSTANT 0.5, 0.9, 0.5 — and with the first equal to the lane on the head or the tail — each within the bound, each a no-op the second time', () => {
    let chains = 0;
    for (const cycleBeats of [0.25, 0.5, 1]) {
      const lane = blendKeys({ keys: [], smooth: true }, shapeKeys({ ...DEFAULT_SHAPE(), wave: 'sine', cycleBeats }, { from: 0, to: 32 }), { from: 0, to: 32 }).keys;
      for (let from = 2.4; from < 24; from = r3(from + 0.173)) {
        const to = r3(from + 4);
        for (const v of [0.5, headValue(lane, true, from), tailValue(lane, true, to)]) {
          const gens = [constant(v, from, to), constant(0.9, from, to), constant(v, from, to)];
          chain(lane, true, gens, from, to, 32, chainBound(lane, true, gens, from, to), `sine ${cycleBeats} into ${from}–${to} first ${v}`, 1);
          chains++;
        }
      }
    }
    expect(chains).toBeGreaterThan(1000);
  }, 30_000);

  it('the fuzz: random lanes × random GENERATOR settings — APPLY, a changed APPLY, the first again: the outside bound holds each time, and each unchanged re-APPLY is a no-op', () => {
    const R = rng(0x25_0_4_2);
    const pick = <T>(xs: readonly T[]) => xs[Math.floor(R() * xs.length)];
    const lvl = () => Math.round(R() * 100) / 100;
    /**
     * Random GENERATOR settings over [from, to] — or a CONSTANT equal to the lane on one edge, so that edge holds one key
     * after the APPLY (the review's case: `edge` makes it one time in two).
     */
    const settings = (lane: readonly KfPoint[], smooth: boolean, from: number, to: number, edge = false): KfPoint[] => {
      switch (edge && R() < 0.5 ? Math.floor(R() * 2) : Math.floor(R() * 9)) {
        case 0: return constant(headValue(lane, smooth, from), from, to);
        case 1: return constant(tailValue(lane, smooth, to), from, to);
        case 2: return constant(lvl(), from, to);
        case 3: return run('sine', { cycleBeats: pick([0.25, 0.5, 1, 2, 4]), min: lvl(), max: lvl(), phase: lvl() }, from, to);
        case 4: return run('strobe', { rate: pick([0.0625, 0.125, 0.25, 0.5]), duty: pick([0.1, 0.5, 0.9]), min: lvl(), max: lvl() }, from, to);
        case 5: return run('exp-saw', { cycleBeats: pick([0.5, 1, 4]), bend: pick([-0.8, 0, 0.6]), min: lvl(), max: lvl() }, from, to);
        case 6: return run('ramp', { a: lvl(), b: lvl(), bend: pick([-1, -0.4, 0, 0.5, 1]) }, from, to);
        case 7: return run('line', { a: lvl(), b: lvl() }, from, to);
        default: return run('triangle', { cycleBeats: pick([0.5, 1, 2]), min: lvl(), max: lvl() }, from, to);
      }
    };
    /** A lane a GENERATOR wave wrote over the whole song: the tight ones turn within a cut unit of any edge. */
    const waveLane = (): KfPoint[] => blendKeys({ keys: [], smooth: true }, run(pick(['sine', 'triangle', 'exp-saw']), { cycleBeats: pick([0.25, 0.5, 1, 2]), min: lvl() / 2, max: 0.5 + lvl() / 2 }, 0, 100), { from: 0, to: 100 }).keys;
    let chains = 0, oneKeyEdges = 0, nearLanes = 0;
    for (let it = 0; it < 400; it++) {
      const from = r3(8 + R() * 40);
      const to = r3(from + 0.5 + R() * 30);
      const wave = R() < 0.4;
      const lane = wave ? waveLane() : fuzzLane(R, from, to);
      const smooth = wave || R() < 0.5;
      // a lane key a cut unit or less outside an edge: the first APPLY at the lane's value there one time in two too
      const nearOwn = lane.some((k) => (k[0] < from - 1e-6 && from - k[0] < LATTICE) || (k[0] > to + 1e-6 && k[0] - to < LATTICE));
      if (nearOwn) nearLanes++;
      const s1 = settings(lane, smooth, from, to, wave || nearOwn);
      let s2 = settings(lane, smooth, from, to);
      if (same(s2, s1)) s2 = constant(s1[0][1] > 0.5 ? 0.1 : 0.9, from, to);
      const gens = [s1, s2, s1];
      const what = `#${it} into ${from}–${to} (${smooth ? 'smooth' : 'linear'}) lane ${JSON.stringify(lane)} · ${JSON.stringify(s1.slice(0, 2))} then ${JSON.stringify(s2.slice(0, 2))}`;
      chain(lane, smooth, gens, from, to, 100, chainBound(lane, smooth, gens, from, to), what);
      const r1 = blendKeys({ keys: lane, smooth }, s1, { from, to }).keys;
      if (r1.filter((k) => k[0] === from).length === 1 || r1.filter((k) => k[0] === to).length === 1) oneKeyEdges++;
      chains++;
    }
    expect(chains).toBe(400);
    // the case the review found: an edge that holds one key after the first APPLY — often
    expect(oneKeyEdges).toBeGreaterThan(100);
    // … and the G2-GEN review's: a lane keyed a cut unit or less outside an edge — often too
    expect(nearLanes).toBeGreaterThan(60);
  }, 30_000);

  it('lanes keyed a cut unit or less outside an edge (the G2-GEN review): every ease across either edge, the first APPLY at the lane\'s value on the edge, then another, then the first — each within the bound with nothing left out, each a no-op the second time', () => {
    const from = 54.4, to = 70.4;
    let chains = 0, kept = 0;
    for (const mode of ['linear', 'smooth', 'easein', 'easeout', 'stepped', 'bend:0.600', 'bend:-0.600']) {
      for (const d of [0.001, 0.004, 0.009, 0.015, 0.019, 0.02]) {
        for (const len of [0.021, 0.031, 0.1, 0.5]) {
          for (const side of ['from', 'to'] as const) {
            for (const smooth of [false, true]) {
              // the near key outside the edge, the far one inside: a segment of `len` (no cut) across the edge
              const near: KfPoint = side === 'from' ? [r3(from - d), 0.2, mode] : [r3(to + d), 0.85, 'linear'];
              const far: KfPoint = side === 'from' ? [r3(from - d + len), 0.8, 'linear'] : [r3(to + d - len), 0.3, mode];
              const lane: KfPoint[] = [[0, 0.1, 'linear'], [40, 0.5, 'linear'], ...(side === 'from' ? [near, far] : [far, near]), [62, 0.6, 'linear'], [80, 0.3, 'linear'], [90, 0.5]];
              lane.sort((a, b) => a[0] - b[0]);
              const v = side === 'from' ? headValue(lane, smooth, from) : tailValue(lane, smooth, to);
              const gens = [constant(v, from, to), constant(v > 0.5 ? 0.1 : 0.9, from, to), constant(v, from, to)];
              const what = `${mode} ${len} beats across ${side}, its outer key ${d} beat out (${smooth ? 'smooth' : 'linear'})`;
              chain(lane, smooth, gens, from, to, 90, chainBound(lane, smooth, gens, from, to), what, 1);
              const edge = side === 'from' ? from : to;
              if (blendKeys({ keys: lane, smooth }, gens[0], { from, to }).keys.filter((k) => k[0] === edge).length === 2) kept++;
              chains++;
            }
          }
        }
      }
    }
    expect(chains).toBe(7 * 6 * 4 * 2 * 2);
    // the first APPLY kept the head (the tail) beside the new keys at one value on every one of them
    expect(kept).toBe(chains);
  }, 30_000);

  it('edgeError is the re-drawn edges\' miss as measured at every 1e-3 beat — 0 where nothing outside is re-drawn — and a long slice keeps sliceSegment\'s keys, none near the edge', () => {
    const from = 54.4, to = 70.4, gen = constant(0.5, from, to);
    const miss = (lane: readonly KfPoint[], after: readonly KfPoint[], a: number, b: number) => {
      let w = 0;
      for (let m = Math.round(a * 1000); m <= Math.round(b * 1000); m++) w = Math.max(w, Math.abs(sampleKeysSorted(after as KfPoint[], m / 1000, false) - sampleKeysSorted(lane as KfPoint[], m / 1000, false)));
      return w;
    };
    // a smooth segment across the head edge (0.24 beat before it), an ease-out across the tail edge (0.35 beat after it)
    const lane: KfPoint[] = [[0, 0.1, 'linear'], [54.16, 0.3, 'smooth'], [54.41, 0.9, 'linear'], [60, 0.8, 'linear'], [70.3, 0.2, 'easeout'], [70.75, 0.9, 'linear'], [90, 0.5]];
    const r = blendKeys({ keys: lane, smooth: false }, gen, { from, to });
    expect(r.edgeError).toBeGreaterThan(0);
    expect(r.edgeError).toBeLessThanOrEqual(REDRAW_BOUND);
    expect(r.edgeError).toBe(Math.max(miss(lane, r.keys, 54.16, from - 1e-3), Math.abs(r.keys.find((k) => k[0] === from)![1] - sampleKeysSorted(lane, from, false)), miss(lane, r.keys, to + 1e-3, 70.75)));
    // the key before the edge is a lattice step from it: 54.379, then one segment to the head
    expect(r.keys.filter((k) => k[0] > 54.16 && k[0] < from).map((k) => k[0]).pop()).toBe(r3(from - LATTICE_GRID));
    // straight across both edges: nothing is re-drawn
    const straight: KfPoint[] = [[0, 0.1, 'linear'], [50, 0.3, 'linear'], [60, 0.8, 'linear'], [80, 0.2, 'linear'], [90, 0.5]];
    expect(blendKeys({ keys: straight, smooth: false }, gen, { from, to }).edgeError).toBe(0);
    // a slice of 4 beats or more keeps util.sliceSegment's 64 samples: no key within a sixteenth of a beat of the edge
    const long: KfPoint[] = [[0, 0.1, 'linear'], [40, 0.2, 'smooth'], [60, 0.9, 'linear'], [90, 0.5]];
    const rl = blendKeys({ keys: long, smooth: false }, gen, { from, to });
    expect(rl.keys.filter((k) => k[0] > from - 1 / 16 && k[0] < from)).toEqual([]);
    expect(rl.edgeError).toBe(Math.max(miss(long, rl.keys, 40, from - 1e-3), Math.abs(r3(sampleKeysSorted(long, from, false)) - sampleKeysSorted(long, from, false))));
    expect(rl.edgeError).toBeLessThanOrEqual(REDRAW_BOUND);
  });

  it('REDRAW_BOUND\'s statement: an ease of 1/4 beat or longer, cut anywhere, re-draws within it; 1/8 beat within 3.5e-3, 1/16 within 1.2e-2', () => {
    // (every mode that eases, full-scale both ways, the edge at 40 places along it — 60 on the tight ones)
    const MODES_CUT = ['smooth', 'easein', 'easeout', 'bend:0.75', 'bend:-0.75', 'bend:0.4', 'bend:-0.4'];
    const worst: Record<number, number> = {};
    for (const len of [1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 5, 40]) {
      let w = 0;
      for (const mode of MODES_CUT) {
        for (const [v0, v1] of [[0, 1], [1, 0]]) {
          const s = 20, q = r3(s + len);
          const lane: KfPoint[] = [[0, 0.5, 'linear'], [s, v0, mode], [q, v1, 'linear'], [100, 0.5]];
          const step = Math.max(0.001, r3(len / (len < 0.2 ? 60 : len > 4 ? 8 : 40)));
          for (let e = r3(s + 0.001); e < q - 1e-9; e = r3(e + step)) {
            // the ease across the head edge (the range after it), and across the tail edge (the range before it)
            w = Math.max(w, blendKeys({ keys: lane, smooth: false }, constant(0.5, e, 60), { from: e, to: 60 }).edgeError);
            w = Math.max(w, blendKeys({ keys: lane, smooth: false }, constant(0.5, 10, e), { from: 10, to: e }).edgeError);
          }
        }
      }
      worst[len] = w;
    }
    for (const len of [1 / 4, 1 / 2, 1, 5, 40]) expect(worst[len], `${len} beat`).toBeLessThanOrEqual(REDRAW_BOUND);
    expect(worst[1 / 8]).toBeLessThanOrEqual(3.5e-3);
    expect(worst[1 / 16]).toBeLessThanOrEqual(1.2e-2);
    // (and it is one segment's limit, not slack: a tight ease does go past REDRAW_BOUND)
    expect(worst[1 / 16]).toBeGreaterThan(REDRAW_BOUND);
  }, 30_000);

  it('the lane\'s OWN key within a cut unit of the edge: the slice to it is one segment from that key, and the edge keeps the head beside the new first key even at its value — the next APPLY leaves the stretch up to the edge as it was', () => {
    // a straight lane with a key 0.01 before the edge, and a smooth one 0.012 before it (the G2-GEN review changed this
    // pin: the edge held ONE key, the new first key at the head's value, and the next APPLY with other settings read it
    // and the lane's key as the lane's own cut — the jump landed on the new value and ramped the lane before the edge)
    for (const [mode, d] of [['linear', 0.01], ['smooth', 0.012]] as const) {
      const from = 54.4, to = 70.4;
      const k = r3(from - d);
      const lane: KfPoint[] = [[0, 0.1, 'linear'], [50, 0.3, 'linear'], [k, 0.2, mode], [55, 0.9, 'linear'], [80, 0.3, 'linear'], [90, 0.5]];
      const head = headValue(lane, false, from);
      const first = blendKeys({ keys: lane, smooth: false }, constant(head, from, to), { from, to });
      // no key between the lane's own key and the edge; on the edge the head, then the new first key — one value, two keys
      expect(first.keys.filter((x) => x[0] > k && x[0] < from), mode).toEqual([]);
      expect(first.keys.filter((x) => x[0] === from).map((x) => x[1]), mode).toEqual([head, head]);
      expect(first.keys.some((x) => x[0] === k && x[1] === 0.2), mode).toBe(true);
      expect(first.edgeError, mode).toBeLessThanOrEqual(REDRAW_BOUND);
      // the same APPLY again: a no-op
      const again = blendKeys({ keys: first.keys, smooth: false }, constant(head, from, to), { from, to });
      expect(same(again.keys, first.keys), `${mode}: ${firstDiff(first.keys, again.keys)}`).toBe(true);
      // the next APPLY with other settings reads the key-on-key as the lane cutting ON the edge: it arrives as it did
      const second = blendKeys({ keys: first.keys, smooth: false }, constant(0.9, from, to), { from, to });
      expect(second.keys.filter((x) => x[0] >= k && x[0] <= from).map((x) => [x[0], x[1]]), mode).toEqual([[k, 0.2], [from, head], [from, 0.9]]);
      // up to the edge the lane plays as it did before any APPLY (the head on the 1e-3 grid)
      expect(outsideMiss(lane, second.keys, false, from, to, 90).miss, mode).toBeLessThanOrEqual(1e-3);
      for (let m = 0; m <= Math.round(k * 1000); m++) expect(Object.is(sampleKeysSorted(second.keys, m / 1000, false), sampleKeysSorted(first.keys, m / 1000, false)), `${mode} at ${m / 1000}`).toBe(true);
    }
  });

  it('the tail\'s mirror, and a lane that already cuts ON the edge: the lane\'s own key a cut unit past `to` keeps the tail beside the new last key at its value; one key of the lane\'s own on the edge is the lane\'s own pair, left as ever', () => {
    const from = 54.4, to = 70.4;
    // an ease crossing `to` whose far key is 0.008 beat past it, and a key-on-key cut on `to` with a key 0.015 beat past it
    const crossing: KfPoint[] = [[0, 0.1, 'linear'], [50, 0.3, 'linear'], [70, 0.9, 'easeout'], [70.408, 0.2, 'linear'], [80, 0.3, 'linear'], [90, 0.5]];
    const onEdge: KfPoint[] = [[0, 0.1, 'linear'], [50, 0.3, 'linear'], [70.4, 0.6, 'linear'], [70.4, 0.8, 'linear'], [70.415, 0.3, 'linear'], [80, 0.3, 'linear'], [90, 0.5]];
    for (const [name, lane] of [['crossing', crossing], ['on the edge', onEdge]] as const) {
      const tail = tailValue(lane, false, to);
      const gens = [constant(tail, from, to), constant(0.1, from, to), constant(tail, from, to)];
      const first = blendKeys({ keys: lane, smooth: false }, gens[0], { from, to });
      expect(first.keys.filter((x) => x[0] === to).map((x) => x[1]), name).toEqual([tail, tail]);
      // (the chain: each within the bound — no stretch left out, the lane cuts nothing across `to` — each a no-op twice)
      expect(chain(lane, false, gens, from, to, 90, chainBound(lane, false, gens, from, to), name)).toBeLessThanOrEqual(chainBound(lane, false, gens, from, to));
    }
    // one key of the lane's own on the edge, a key 0.001 before it: the lane's own cut into the edge — REPLACE gives its
    // jump to the new keys (the collapse), and the edge then holds one key; the same APPLY again leaves it so
    const cut: KfPoint[] = [[0, 0.1, 'linear'], [54.399, 0.2, 'linear'], [54.4, 0.8, 'linear'], [60, 0.8, 'linear'], [90, 0.5]];
    const once = blendKeys({ keys: cut, smooth: false }, constant(0.2, from, to), { from, to });
    expect(once.keys.filter((x) => x[0] === from).map((x) => x[1])).toEqual([0.2]);
    const twiceOver = blendKeys({ keys: once.keys, smooth: false }, constant(0.2, from, to), { from, to });
    expect(same(twiceOver.keys, once.keys), firstDiff(once.keys, twiceOver.keys)).toBe(true);
  });
});

// ---------- a lane key a hair off the 1e-3 grid on an edge (the FR-UI review W1, W2) ----------

describe('a lane key a hair off the 1e-3 grid on an edge (0.25.0, the FR-UI review W1, W2)', () => {
  const from = 54.4, to = 70.4;
  /** How far `after` plays from `before` outside the edge: at every 1e-3 beat within a beat of it, and 1e-4, 1e-5 from it. */
  const offOutside = (before: readonly KfPoint[], after: readonly KfPoint[], smooth: boolean, side: 'head' | 'tail') => {
    const s = side === 'head' ? -1 : 1, e = side === 'head' ? from : to;
    const xs = [e + s * 1e-4, e + s * 1e-5];
    for (let m = 1; m <= 1000; m++) xs.push(r3(e + (s * m) / 1000));
    let w = 0;
    for (const x of xs) w = Math.max(w, Math.abs(sampleKeysSorted(after as KfPoint[], x, smooth) - sampleKeysSorted(before as KfPoint[], x, smooth)));
    return w;
  };

  it('W1 — the review\'s lanes: CONSTANT at the lane\'s value on the edge, then CONSTANT 0.9, leave the lane outside as it was (0.8447 off at 54.3999 before) and as CONSTANT 0.9 straight onto it does', () => {
    // the lane's key 'on' the edge is 4.9e-7 beat off it (within blend's EPS, past span's 1e-9): an ease-in 0.003 beat
    // before `from` into it, an ease-out out of it into a key 0.003 beat after `to`
    const lanes: Record<'head' | 'tail', KfPoint[]> = {
      head: [[0, 0.1, 'linear'], [50, 0.2, 'linear'], [54.397, 0.328, 'easein'], [54.39999951, 0.338, 'linear'], [54.7, 0.964, 'linear'], [80, 0.3, 'linear'], [90, 0.5]],
      tail: [[0, 0.1, 'linear'], [50, 0.2, 'linear'], [70.1, 0.9, 'linear'], [70.40000049, 0.338, 'easeout'], [70.403, 0.328, 'linear'], [80, 0.3, 'linear'], [90, 0.5]],
    };
    for (const side of ['head', 'tail'] as const) {
      const lane = lanes[side], edge = side === 'head' ? from : to;
      const first = blendKeys({ keys: lane, smooth: false }, constant(0.338, from, to), { from, to });
      // the edge keeps the head (the tail) beside the new key at one value: the lane's key was not ON the edge
      expect(first.keys.filter((k) => k[0] === edge).map((k) => k[1]), side).toEqual([0.338, 0.338]);
      const second = blendKeys({ keys: first.keys, smooth: false }, constant(0.9, from, to), { from, to });
      const straight = blendKeys({ keys: lane, smooth: false }, constant(0.9, from, to), { from, to });
      expect(offOutside(lane, second.keys, false, side), side).toBeLessThanOrEqual(1e-3);
      expect(offOutside(straight.keys, second.keys, false, side), side).toBe(0);
      const probe = side === 'head' ? 54.3999 : 70.4001;
      expect(Math.abs(sampleKeysSorted(second.keys, probe, false) - sampleKeysSorted(lane, probe, false)), `${side} at ${probe}`).toBeLessThan(1e-3);
      // each APPLY twice: a no-op
      for (const [r, v] of [[first, 0.338], [second, 0.9]] as const) {
        const again = blendKeys({ keys: r.keys, smooth: false }, constant(v, from, to), { from, to });
        expect(same(again.keys, r.keys), `${side} ${v}: ${firstDiff(r.keys, again.keys)}`).toBe(true);
      }
    }
  });

  it('W1, W2 — every mode into (out of) an edge key off the grid by 1e-8 to 9e-7 either way, its neighbour 0.001 to 0.1 beat out: the lane\'s value on the edge, 0.9, then that value again — each a no-op twice, the outside as the same APPLY straight onto the lane', () => {
    let chains = 0;
    for (const mode of ['linear', 'smooth', 'easein', 'easeout', 'stepped', 'bend:0.600', 'bend:-0.600']) {
      for (const d of [0.001, 0.003, 0.01, 0.02, 0.03, 0.1]) {
        for (const off of [-9e-7, -4.9e-7, -1e-8, 1e-8, 4.9e-7, 9e-7]) {
          for (const side of ['head', 'tail'] as const) {
            for (const smooth of [false, true]) {
              const lane: KfPoint[] = side === 'head'
                ? [[0, 0.1, 'linear'], [50, 0.2, 'linear'], [r3(from - d), 0.328, mode], [from + off, 0.338, 'linear'], [54.7, 0.964, 'linear'], [80, 0.3, 'linear'], [90, 0.5]]
                : [[0, 0.1, 'linear'], [50, 0.2, 'linear'], [70.1, 0.9, 'linear'], [to + off, 0.338, mode], [r3(to + d), 0.328, 'linear'], [80, 0.3, 'linear'], [90, 0.5]];
              const v = side === 'head' ? headValue(lane, smooth, from) : tailValue(lane, smooth, to);
              const what = `${mode} ${side}, the edge key ${off} off, its neighbour ${d} out (${smooth ? 'smooth' : 'linear'})`;
              let keys = lane;
              for (const [i, g] of [constant(v, from, to), constant(0.9, from, to), constant(v, from, to)].entries()) {
                const r = blendKeys({ keys, smooth }, g, { from, to });
                const again = blendKeys({ keys: r.keys, smooth }, g, { from, to });
                expect(same(again.keys, r.keys), `${what} · APPLY ${i + 1} twice: ${firstDiff(r.keys, again.keys)}`).toBe(true);
                const straight = blendKeys({ keys: lane, smooth }, g, { from, to });
                expect(offOutside(straight.keys, r.keys, smooth, side), `${what} · APPLY ${i + 1}`).toBe(0);
                keys = r.keys;
              }
              chains++;
            }
          }
        }
      }
    }
    expect(chains).toBe(7 * 6 * 6 * 2 * 2);
  }, 30_000);

  it('W2 — the review\'s STEPPED lane: CONSTANT at the key\'s value twice — the second changes nothing (it wrote a head at the held value, a second undo step); the head is the edge key\'s own value, the first of two there', () => {
    const lane: KfPoint[] = [[0, 0.1, 'linear'], [50, 0.2, 'linear'], [54.37, 0.855, 'stepped'], [54.39999951, 0.969, 'linear'], [54.7, 0.4, 'linear'], [80, 0.3, 'linear'], [90, 0.5]];
    const first = blendKeys({ keys: lane, smooth: false }, constant(0.969, from, to), { from, to });
    expect(first.keys.filter((k) => k[0] >= 54.37 && k[0] <= from)).toEqual([[54.37, 0.855, 'stepped'], [from, 0.969, 'linear']]);
    const again = blendKeys({ keys: first.keys, smooth: false }, constant(0.969, from, to), { from, to });
    expect(same(again.keys, first.keys), firstDiff(first.keys, again.keys)).toBe(true);
    // up to the edge the held value plays, as it did
    for (const x of [54.37, 54.39, 54.3999, from]) expect(sampleKeysSorted(again.keys, x, false), `at ${x}`).toBe(0.855);
    // two keys on the edge after the STEPPED segment: the head is the first one's own value (not the held one) — the same
    // APPLY again is a no-op
    const stack: KfPoint[] = [[0, 0.1, 'linear'], [50, 0.2, 'linear'], [54.37, 0.855, 'stepped'], [from, 0.5, 'linear'], [from, 0.969, 'linear'], [54.7, 0.4, 'linear'], [80, 0.3, 'linear'], [90, 0.5]];
    const onStack = blendKeys({ keys: stack, smooth: false }, constant(0.969, from, to), { from, to });
    expect(onStack.keys.filter((k) => k[0] === from).map((k) => k[1])).toEqual([0.5, 0.969]);
    const stackAgain = blendKeys({ keys: onStack.keys, smooth: false }, constant(0.969, from, to), { from, to });
    expect(same(stackAgain.keys, onStack.keys), firstDiff(onStack.keys, stackAgain.keys)).toBe(true);
    // … and after a straight segment the first is the value the lane arrives with: the outside plays bit for bit
    const straightIn: KfPoint[] = [[0, 0.1, 'linear'], [50, 0.2, 'linear'], [54.37, 0.855, 'linear'], [from, 0.5, 'linear'], [from, 0.969, 'linear'], [54.7, 0.4, 'linear'], [80, 0.3, 'linear'], [90, 0.5]];
    const other = blendKeys({ keys: straightIn, smooth: false }, constant(0.2, from, to), { from, to });
    expect(other.keys.filter((k) => k[0] === from).map((k) => k[1])).toEqual([0.5, 0.2]);
    for (let m = 50000; m <= 54400; m++) expect(Object.is(sampleKeysSorted(other.keys, m / 1000, false), sampleKeysSorted(straightIn, m / 1000, false)), `at ${m / 1000}`).toBe(true);
  });
});
