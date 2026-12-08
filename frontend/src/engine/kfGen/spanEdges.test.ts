/**
 * 0.25.0 review — the edges of a span write (engine/kfGen/span.ts). An eased segment crossing an edge with 0.1 beat or
 * more of it outside is re-drawn within 1e-4 at every 1e-3 beat by fitSlice — breakpoints a cut unit apart, outside the
 * write too (final review: finer lattices there left keys 0.015 apart, read later as cuts nobody drew) — and where that
 * misses the lane keeps that whole segment and the write moves onto its far key: it never WIDENS because a re-draw
 * missed (a short steep ease lost up to 0.44 of full scale outside the range, on every LINKed sibling too); where that
 * leaves under a cut unit of the stretch, the lane is left as it was. A LINKed parameter shares its cut units only;
 * a fill narrows in each lane's own and holds the value leaving the nominal edge. A tail past a lane's last key says how
 * it leaves — a fill's too. CLIMB splits a segment where it reaches 0 or 1 and returns the error it measured. A kept
 * edge's cut of the incoming keys is measured; bar-phased copies hold across a longer bar.
 */
import { describe, expect, it } from 'vitest';
import { fillSpan, readSpan, tileClip, unionEdges, widenedEdges, writeSpan, type SpanClip, type SpanLane, type SpanWrite } from './span';
import { CUT_UNIT_BEATS } from './util';
import { sampleKeys } from '../parameterEvaluation';
import type { KfPoint } from '../state';

/** Every 1e-3 beat of [a, b]. */
function grid(a: number, b: number): number[] {
  const out: number[] = [];
  for (let i = Math.round(a * 1000); i <= Math.round(b * 1000); i++) out.push(i / 1000);
  return out;
}
/** The worst |w − lane| at every 1e-3 beat of [a, b]. */
function worstOff(lane: SpanLane, w: readonly KfPoint[], a: number, b: number): number {
  let d = 0;
  for (const x of grid(a, b)) d = Math.max(d, Math.abs(sampleKeys(w as KfPoint[], x, lane.smooth) - sampleKeys(lane.keys as KfPoint[], x, lane.smooth)));
  return d;
}

describe('an eased crossing is never widened onto because a re-draw missed', () => {
  // the review's probe: a 0.25 to 1-beat ease of rise 0.5 or 1, edges from 0.1 beat in to 0.1 beat before its end
  const MODES = ['easein', 'easeout', 'smooth', 'bend:0.9', 'bend:-0.9', 'bend:0.12345678'];

  it('writes and fills over every edge 0.1 beat or more inside: the edge stays, the outside within 1e-4 at every 1e-3 beat — or the lane keeps the whole ease, bit for bit, and the stretch starts or ends on its key', () => {
    let redrawn = 0, kept = 0, cases = 0;
    const bad: string[] = [];
    for (const mode of MODES) for (const L of [0.25, 0.5, 1]) for (const dv of [0.5, 1]) {
      const keys: KfPoint[] = [[0, 0.5, 'linear'], [10, 0.5 - dv / 2, mode], [10 + L, 0.5 + dv / 2, 'linear'], [30, 0.4]];
      const lane: SpanLane = { keys, smooth: false };
      for (let s = 0.05; s < 0.96; s += 0.05) {
        const e = Math.round((10 + s * L) * 1000) / 1000;
        if (e - 10 < 0.1 || 10 + L - e < 0.1) continue;
        const tag = `${mode} L=${L} dv=${dv} edge ${e}`;
        const runs: [string, SpanWrite, 'head' | 'tail'][] = [
          ['write head', writeSpan(lane, [[e, 0.9, 'linear'], [20, 0.9]], e, 20, 100), 'head'],
          ['write tail', writeSpan(lane, [[5, 0.9, 'linear'], [e, 0.9]], 5, e, 100), 'tail'],
          ['hold head', fillSpan(lane, e, 20, 'hold', 100), 'head'],
          ['line tail', fillSpan(lane, 5, e, 'line', 100), 'tail'],
        ];
        for (const [what, w, side] of runs) {
          cases++;
          redrawn += w.redrawn;
          if (side === 'head') {
            if (w.from < e) bad.push(`${tag} ${what}: widened to ${w.from}`);
            if (w.kept) {
              kept++;
              if (w.from !== 10 + L) bad.push(`${tag} ${what}: kept, but starts on ${w.from}`);
              for (const x of grid(0, 10 + L - 0.001)) if (!Object.is(sampleKeys(w.keys, x, false), sampleKeys(keys, x, false))) { bad.push(`${tag} ${what}: kept, ${x} not bit for bit`); break; }
            } else if (worstOff(lane, w.keys, 0, e - 0.001) > 1e-4) bad.push(`${tag} ${what}: outside off by ${worstOff(lane, w.keys, 0, e - 0.001)}`);
          } else {
            if (w.to > e) bad.push(`${tag} ${what}: widened to ${w.to}`);
            if (w.kept) {
              kept++;
              if (w.to !== 10) bad.push(`${tag} ${what}: kept, but ends on ${w.to}`);
              for (const x of grid(10.001, 30)) if (!Object.is(sampleKeys(w.keys, x, false), sampleKeys(keys, x, false))) { bad.push(`${tag} ${what}: kept, ${x} not bit for bit`); break; }
            } else if (worstOff(lane, w.keys, e + 0.001, 30) > 1e-4) bad.push(`${tag} ${what}: outside off by ${worstOff(lane, w.keys, e + 0.001, 30)}`);
          }
          if (w.edgeError > 1e-4) bad.push(`${tag} ${what}: edgeError ${w.edgeError}`);
        }
      }
    }
    expect(bad.slice(0, 20)).toEqual([]);
    // (the corpus reaches both: re-drawn on a lattice, and kept where the ease is too steep for any)
    expect(cases).toBeGreaterThan(300);
    expect(redrawn).toBeGreaterThan(100);
    expect(kept).toBeGreaterThan(10);
  }, 60_000);

  it('the review pins: an ease-out hit 0.4 beat before a paste, a bend:0.9 fall 0.317 before one, an ease-out 0.105 before a HOLD — none widened', () => {
    // (a) [54, 1, easeout] → [54.5, 0], a write from 54.4: 0.388 off at 54.212 when it widened onto 54 — fitSlice misses
    // 1e-4 on 54–54.4, so the lane keeps the hit whole and the write starts on its key (0.25.0 final review: no finer
    // lattice outside a write — its keys 0.015 apart read as cuts)
    const a: SpanLane = { keys: [[50, 0, 'linear'], [54, 1, 'easeout'], [54.5, 0, 'linear'], [60, 0.4]], smooth: false };
    const wa = writeSpan(a, [[54.4, 0.3, 'linear'], [58, 0.3]], 54.4, 58, 100);
    expect([wa.from, wa.kept, wa.redrawn]).toEqual([54.5, 1, 0]);
    expect(worstOff(a, wa.keys, 50, 54.499)).toBe(0);
    // (b) Y [59.5, .9, bend:0.9] → [60, .1], a write from 59.817
    const b: SpanLane = { keys: [[0, 0.5, 'linear'], [59.5, 0.9, 'bend:0.9'], [60, 0.1, 'linear'], [80, 0.3]], smooth: false };
    const wb = writeSpan(b, [[59.817, 0.3, 'linear'], [63.817, 0.7]], 59.817, 63.817, 100);
    expect(wb.from).toBeGreaterThanOrEqual(59.817);
    expect(worstOff(b, wb.keys, 0, 59.816)).toBeLessThanOrEqual(1e-4);
    // (c) [81, .719, easeout] → [81.5, .148]: HOLD from 81.105 holds the value leaving 81.105, never the hit's peak
    const c: SpanLane = { keys: [[0, 0.2, 'linear'], [81, 0.719, 'easeout'], [81.5, 0.148, 'linear'], [90, 0.3, 'linear'], [100, 0.2]], smooth: false };
    const fc = fillSpan(c, 81.105, 87.791, 'hold', 120);
    const leaving = sampleKeys(c.keys as KfPoint[], 81.105, false);
    expect(leaving).toBeCloseTo(0.4295, 4);
    expect(sampleKeys(fc.keys, 84, false)).toBe(leaving);
    expect(Math.abs(sampleKeys(fc.keys, 81.05, false) - sampleKeys(c.keys as KfPoint[], 81.05, false))).toBeLessThanOrEqual(1e-4);
    expect(worstOff(c, fc.keys, 0, 81.104)).toBeLessThanOrEqual(1e-4);
  });

  it('a re-draw outside breaks only on the cut-unit lattice — where that misses 1e-4 the lane keeps the ease whole, never re-drawn closer (0.25.0 final review: finer lattices left keys a cut unit apart that later edits read as cuts)', () => {
    const lane: SpanLane = { keys: [[0, 0.5, 'linear'], [10, 0, 'easeout'], [10.5, 1, 'linear'], [30, 0.4]], smooth: false };
    const w = writeSpan(lane, [[10.3, 0.2, 'linear'], [20, 0.9]], 10.3, 20, 100);
    expect([w.from, w.redrawn, w.kept]).toEqual([10.5, 0, 1]);          // (fitSlice's lattice misses 1e-4 here)
    expect(w.keys.filter((k) => k[0] > 10 && k[0] < 10.5)).toEqual([]);
    for (const x of grid(0, 10.499)) expect(Object.is(sampleKeys(w.keys, x, false), sampleKeys(lane.keys as KfPoint[], x, false)), `${x}`).toBe(true);
    // a longer ease is re-drawn on it: keys a cut unit apart or more, within 1e-4
    const long: SpanLane = { keys: [[0, 0.5, 'linear'], [10, 0, 'easeout'], [12, 1, 'linear'], [30, 0.4]], smooth: false };
    const wl = writeSpan(long, [[11, 0.2, 'linear'], [20, 0.9]], 11, 20, 100);
    expect([wl.from, wl.redrawn, wl.kept]).toEqual([11, 1, 0]);
    const redraw = [...wl.keys.filter((k) => k[0] >= 10 && k[0] < 11), [11, 0]];
    const gaps = redraw.slice(1).map((k, i) => k[0] - redraw[i][0]);
    expect(redraw.length).toBeGreaterThan(3);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(CUT_UNIT_BEATS);
    expect(worstOff(long, wl.keys, 0, 10.999)).toBeLessThanOrEqual(1e-4);
  });

  it('where no lattice takes it the lane keeps the ease whole: the write starts on its end key (ends on its start key), what came in cut there — and one ease holding both edges writes nothing', () => {
    const lane: SpanLane = { keys: [[0, 0.5, 'linear'], [10, 0, 'easeout'], [10.25, 1, 'linear'], [30, 0.4]], smooth: false };
    // find an edge the kernel keeps (a quarter-beat full-scale ease-out, cut 0.1 to 0.15 beat in)
    let e = 0, w: SpanWrite | null = null;
    for (const x of [10.1, 10.11, 10.12, 10.13, 10.14, 10.15]) { const t = writeSpan(lane, [[x, 0.9, 'linear'], [11, 0.2, 'linear'], [20, 0.9]], x, 20, 100); if (t.kept) { e = x; w = t; break; } }
    expect(w, 'an edge the kernel keeps').not.toBeNull();
    expect(w!.from).toBe(10.25);
    expect(widenedEdges(lane, e, 20, 100)).toEqual({ from: 10.25, to: 20 });
    // the lane's own ease up to its key, bit for bit; the incoming from there, cut on it (its straight 0.9 → 0.2 read at 10.25)
    for (const x of grid(0, 10.249)) expect(Object.is(sampleKeys(w!.keys, x, false), sampleKeys(lane.keys as KfPoint[], x, false))).toBe(true);
    const on = w!.keys.filter((k) => k[0] === 10.25);
    expect(on).toHaveLength(2);
    expect(on[0][1]).toBe(1);
    expect(on[1][1]).toBeCloseTo(0.9 + (0.2 - 0.9) * ((10.25 - e) / (11 - e)), 12);
    expect(w!.dropped).toBe(0);
    // one ease holding both edges (the tail of an ease-out is exact; its head is the one kept): nothing is written
    const both = writeSpan(lane, [[e, 0.9, 'linear'], [e + 0.01, 0.9]], e, e + 0.01, 100);
    expect(both.changed).toBe(false);
    both.keys.forEach((k, i) => expect(k).toBe(lane.keys[i]));
  });
});

describe('LINK shares cut units only; a fill narrows in its own', () => {
  it('unionEdges takes a sibling\'s cut unit, never its short eased crossing', () => {
    const x: SpanLane = { keys: [[0, 0, 'linear'], [7.95, 0.2, 'smooth'], [8.2, 0.9, 'linear'], [20, 0.1]], smooth: false };
    const y: SpanLane = { keys: [[0, 0.5, 'linear'], [7.999, 0.5, 'linear'], [8, 0.1, 'linear'], [20, 0.5]], smooth: false };
    expect(widenedEdges(x, 8, 16, 40).from).toBe(7.95);               // (X alone widens onto its ease's key: 0.05 beat outside)
    expect(unionEdges([x, y], 8, 16, 40)).toEqual({ from: 7.999, to: 16 });
    expect(unionEdges([x], 8, 16, 40)).toEqual({ from: 8, to: 16 });
  });

  it('a fill on shared edges starts each lane on its own: Y\'s STEPPED jump, key-on-key cut and 16 / 16.001 cut are kept, and Y holds its own 0.8', () => {
    const X: KfPoint[] = [[0, 0.1, 'linear'], [8, 0.2, 'linear'], [15.999, 0.2, 'linear'], [16, 0.9, 'linear'], [24, 0.5, 'linear'], [32, 0.3, 'linear'], [40, 0.4]];
    const Ys: KfPoint[][] = [
      [[0, 0.3, 'linear'], [8, 0.3, 'stepped'], [16, 0.8, 'linear'], [24, 0.6, 'linear'], [32, 0.2, 'linear'], [40, 0.1]],
      [[0, 0.3, 'linear'], [8, 0.3, 'linear'], [16, 0.3, 'linear'], [16, 0.8, 'linear'], [24, 0.6, 'linear'], [32, 0.2, 'linear'], [40, 0.1]],
      [[0, 0.3, 'linear'], [8, 0.3, 'linear'], [16, 0.3, 'linear'], [16.001, 0.8, 'linear'], [24, 0.6, 'linear'], [32, 0.2, 'linear'], [40, 0.1]],
    ];
    for (const Y of Ys) {
      const x: SpanLane = { keys: X, smooth: false }, y: SpanLane = { keys: Y, smooth: false };
      const edges = unionEdges([x, y], 16, 32, 64);
      expect(edges.from).toBe(15.999);
      for (const fill of ['hold', 'line'] as const) {
        const w = fillSpan(y, 16, 32, fill, 64, { edges });
        const tag = `${JSON.stringify(Y.slice(1, 4))} ${fill}`;
        expect(w.keys.some((k) => k[0] === 15.999), tag).toBe(false);
        for (const x2 of grid(0, 15.999)) expect(Object.is(sampleKeys(w.keys, x2, false), sampleKeys(Y, x2, false)), `${tag} @${x2}`).toBe(true);
        expect(sampleKeys(w.keys, 16.5, false), tag).toBeCloseTo(fill === 'hold' ? 0.8 : 0.8 + (0.2 - 0.8) * ((16.5 - w.from) / (32 - w.from)), 9);
        if (fill === 'hold') expect(sampleKeys(w.keys, 20, false), tag).toBe(0.8);
      }
      // X narrows inside its own cut: from its leaving key 16, on 0.9
      const wx = fillSpan(x, 16, 32, 'hold', 64, { edges });
      expect([wx.from, sampleKeys(wx.keys, 20, false)]).toEqual([16, 0.9]);
    }
  });

  it('HOLD over a short eased crossing holds the value leaving the NOMINAL edge: the ease\'s key stays, the lane arriving on it bit for bit', () => {
    const lane: SpanLane = { keys: [[0, 0.1, 'linear'], [15.95, 0.2, 'easeout'], [16.3, 0.9, 'linear'], [40, 0.5]], smooth: false };
    const w = fillSpan(lane, 16, 32, 'hold', 64);
    expect(w.from).toBe(15.95);                                       // (0.05 beat outside: the fill widens onto the ease's key)
    const h = sampleKeys(lane.keys as KfPoint[], 16, false);
    expect(sampleKeys(w.keys, 20, false)).toBe(h);
    expect(w.keys).toContain(lane.keys[1]);
    for (const x of grid(0, 15.95)) expect(Object.is(sampleKeys(w.keys, x, false), sampleKeys(lane.keys as KfPoint[], x, false))).toBe(true);
  });
});

describe('a tail past a lane\'s last key says how it leaves', () => {
  it('writeSpan over a lane whose last key is before T: the held tail on T is spelled (the lane\'s default), so a key written after it leaves no mode-less key mid-lane', () => {
    for (const smooth of [false, true]) {
      const lane: SpanLane = { keys: [[0, 0.2, 'linear'], [4, 0.7]], smooth };
      const w = writeSpan(lane, [[8, 0.1, 'linear'], [12, 0.9]], 8, 12, 40);
      const tail = w.keys[w.keys.length - 1];
      expect(tail.slice(0, 2)).toEqual([12, 0.7]);
      expect(tail[2]).toBe(smooth ? 'smooth' : 'linear');
      // (the lane's own last key, 4, keeps its raw mode — the keys the writes put in say how they play)
      const next = writeSpan({ keys: w.keys, smooth }, [[16, 0.3, 'linear'], [20, 0.5]], 16, 20, 40);
      next.keys.slice(0, -1).forEach((k, i) => { if (!lane.keys.includes(k)) expect(typeof k[2], `key ${i} at ${k[0]}`).toBe('string'); });
      expect(next.keys).toContain(tail);
      const keyless = writeSpan({ keys: [], smooth, constant: 0.3 }, [[8, 0.7, 'linear'], [16, 0.5]], 8, 16, 40);
      expect(keyless.keys[keyless.keys.length - 1]).toEqual([16, 0.3, smooth ? 'smooth' : 'linear']);
    }
  });
});

describe('CLIMB splits a segment where it reaches 0 or 1', () => {
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
  /** The worst miss of a CLIMB tiling at every 1e-3 beat, against clamp(body + n·rise). */
  function miss(L: KfPoint[], from: number, to: number, keys: readonly KfPoint[], until: number): number {
    const P = to - from, rise = sampleKeys(L, to, false) - sampleKeys(L, from, false);
    let w = 0;
    for (let i = Math.round(from * 1000) + 1; i < Math.round(until * 1000); i++) {
      const x = i / 1000, n = Math.floor((x - from) / P + 1e-9);
      w = Math.max(w, Math.abs(sampleKeys(keys as KfPoint[], x, false) - clamp01(sampleKeys(L, x - n * P, false) + n * rise)));
    }
    return w;
  }

  it('a steep straight segment raised past 0: a key on the grid where it gets there, and the error returned is the one measured', () => {
    const L: KfPoint[] = [[0, 0.5, 'linear'], [16, 0.9, 'linear'], [16.25, 0.137, 'linear'], [20, 0.45, 'easeout'], [24, 0.6, 'linear'], [40, 0.5]];
    const t = tileClip(readSpan({ keys: L, smooth: false }, 16, 24)!, 16, 56, 'climb', { whole: true });
    // copy 1 falls 0.6 → −0.163 over 24 → 24.25: it reaches 0 between 24.196 and 24.197
    expect(t.keys.some((k) => k[0] === 24.197 && k[1] === 0)).toBe(true);
    const m = miss(L, 16, 24, t.keys, 56);
    expect(t.edgeError).toBeGreaterThanOrEqual(m - 1e-12);
    expect(t.edgeError).toBeLessThan(1.2e-3);                          // (fitted whole it missed 1.56e-3)
  });

  it('a smooth falling phrase raised past 0 is within 1e-4 once split (fitted whole: 3.4e-4)', () => {
    const L: KfPoint[] = [[0, 0.5, 'linear'], [16, 0.9, 'smooth'], [20, 0.3, 'easein'], [24, 0.7, 'linear'], [40, 0.5]];
    const t = tileClip(readSpan({ keys: L, smooth: false }, 16, 24)!, 16, 56, 'climb', { whole: true });
    expect(miss(L, 16, 24, t.keys, 56)).toBeLessThanOrEqual(1e-4);
    expect(t.edgeError).toBeLessThanOrEqual(1e-4);
  });
});

describe('0.25.0 final review (L-SPAN)', () => {
  const MODES = ['easein', 'easeout', 'smooth', 'bend:0.9', 'bend:-0.9', 'bend:0.12345678'];
  /** Consecutive keys of a write outside its stretch (at or before F', at or after T'), on different beats under a cut unit apart, one of them new. */
  function closeOutside(lane: SpanLane, w: SpanWrite): string[] {
    const own = new Set(lane.keys);
    const out: string[] = [];
    for (let i = 0; i + 1 < w.keys.length; i++) {
      const a = w.keys[i], b = w.keys[i + 1];
      if (own.has(a) && own.has(b)) continue;
      if (!(b[0] <= w.from || a[0] >= w.to)) continue;
      const gap = b[0] - a[0];
      if (gap > 0 && gap < CUT_UNIT_BEATS - 1e-9) out.push(`${a[0]} / ${b[0]}`);
    }
    return out;
  }

  it('X1: a lane\'s own part outside a write or a fill is re-drawn on the cut-unit lattice only — no two re-drawn keys closer than a cut unit — and where that misses 1e-4 the ease is kept whole', () => {
    const bad: string[] = [];
    let redrawn = 0, kept = 0, cases = 0;
    for (const mode of MODES) for (const L of [0.25, 0.5, 1]) for (const dv of [0.5, 1]) {
      const keys: KfPoint[] = [[0, 0.5, 'linear'], [10, 0.5 - dv / 2, mode], [10 + L, 0.5 + dv / 2, 'linear'], [30, 0.4]];
      const lane: SpanLane = { keys, smooth: false };
      for (let s = 0.05; s < 0.96; s += 0.05) {
        const e = Math.round((10 + s * L) * 1000) / 1000;
        if (e - 10 < 0.1 || 10 + L - e < 0.1) continue;
        for (const [what, w] of [
          ['write head', writeSpan(lane, [[e, 0.9, 'linear'], [20, 0.9]], e, 20, 100)],
          ['write tail', writeSpan(lane, [[5, 0.9, 'linear'], [e, 0.9]], 5, e, 100)],
          ['hold head', fillSpan(lane, e, 20, 'hold', 100)],
          ['line tail', fillSpan(lane, 5, e, 'line', 100)],
        ] as [string, SpanWrite][]) {
          cases++; redrawn += w.redrawn; kept += w.kept ?? 0;
          const close = closeOutside(lane, w);
          if (close.length) bad.push(`${mode} L=${L} dv=${dv} edge ${e} ${what}: ${close.slice(0, 3).join(', ')}`);
        }
      }
    }
    expect(bad.slice(0, 10)).toEqual([]);
    expect(cases).toBeGreaterThan(300);
    expect(redrawn).toBeGreaterThan(50);
    expect(kept).toBeGreaterThan(10);
    // the review's case (a): [54, 1, easeout] → [54.5, 0], a write from 54.4 — fitSlice misses 1e-4 there, so the ease is
    // kept whole (on finer lattices it was re-drawn with keys 0.015–0.019 apart, each pair read as a cut nobody drew)
    const a: SpanLane = { keys: [[50, 0, 'linear'], [54, 1, 'easeout'], [54.5, 0, 'linear'], [60, 0.4]], smooth: false };
    const wa = writeSpan(a, [[54.4, 0.3, 'linear'], [58, 0.3]], 54.4, 58, 100);
    expect(closeOutside(a, wa)).toEqual([]);
    expect([wa.from, wa.kept, wa.redrawn]).toEqual([54.5, 1, 0]);
    for (const x of grid(50, 54.499)) expect(Object.is(sampleKeys(wa.keys, x, false), sampleKeys(a.keys as KfPoint[], x, false)), `${x}`).toBe(true);
  }, 60_000);

  it('X2: a kept edge that leaves less than a cut unit of the stretch leaves the lane as it was — no sliver — and says so (easeHolds)', () => {
    const L: SpanLane = { keys: [[0, 0.5, 'linear'], [50, 0, 'easeout'], [50.25, 1, 'linear'], [80, 0.4]], smooth: false };
    for (const [a, b] of [[50.1, 50.2], [50.1, 50.255], [50.1, 50.269]]) {
      const w = writeSpan(L, [[a, 0.3, 'linear'], [b, 0.31]], a, b, 120);
      expect([w.changed, w.kept, w.easeHolds, w.written.length], `${a}–${b}`).toEqual([false, 1, true, 0]);
      expect(w.keys).toHaveLength(L.keys.length);
      w.keys.forEach((k, i) => expect(k).toBe(L.keys[i]));
    }
    const f = fillSpan(L, 50.1, 50.2, 'hold', 120);
    expect([f.changed, f.kept, f.easeHolds]).toEqual([false, 1, true]);
    // a cut unit or more past the kept key is written from it
    const ok = writeSpan(L, [[50.1, 0.3, 'linear'], [50.3, 0.31]], 50.1, 50.3, 120);
    expect([ok.changed, ok.kept, ok.from, ok.easeHolds ?? false]).toEqual([true, 1, 50.25, false]);
  });

  it('X3: the incoming keys cut on a kept ease\'s key are measured — a steep ease among them re-drawn as one segment reports its miss (cutError)', () => {
    const L: SpanLane = { keys: [[0, 0.5, 'linear'], [50, 0, 'easeout'], [50.25, 1, 'linear'], [80, 0.4]], smooth: false };
    const inc: KfPoint[] = [[50.1, 0.2, 'linear'], [50.15, 0, 'smooth'], [50.32, 1, 'linear'], [66.1, 0.5]];
    const w = writeSpan(L, inc, 50.1, 66.1, 120);
    expect([w.kept, w.from]).toEqual([1, 50.25]);
    let miss = 0;
    for (const x of grid(50.251, 50.32)) miss = Math.max(miss, Math.abs(sampleKeys(w.keys, x, false) - sampleKeys(inc, x, false)));
    expect(miss).toBeGreaterThan(1e-3);
    expect(w.cutError ?? 0).toBeGreaterThanOrEqual(miss - 1e-12);
    // (cut where the content keeps its shape, nothing to report)
    const flat = writeSpan(L, [[50.1, 0.2, 'linear'], [66.1, 0.6]], 50.1, 66.1, 120);
    expect([flat.kept, flat.cutError ?? 0]).toEqual([1, 0]);
  });

  it('X4: a fill past a lane\'s last key spells its tail, so a write after it leaves no mode-less key mid-lane', () => {
    for (const smooth of [false, true]) for (const fill of ['hold', 'line'] as const) {
      const lane: SpanLane = { keys: [[0, 0.2, 'linear'], [4, 0.7]], smooth };
      const f = fillSpan(lane, 2, 8, fill, 40);
      expect(f.changed).toBe(true);
      const next = writeSpan({ keys: f.keys, smooth }, [[16, 0.3, 'linear'], [20, 0.5]], 16, 20, 40);
      next.keys.slice(0, -1).forEach((k, i) => { if (!lane.keys.includes(k)) expect(typeof k[2], `${smooth} ${fill}: key ${i} at ${k[0]}`).toBe('string'); });
      // (the tail — the value the lane leaves 8 on — spelled as a held tail is: the lane's default)
      expect(f.keys.filter((x) => x[0] === 8).at(-1)![2], `${smooth} ${fill}`).toBe(smooth ? 'smooth' : 'linear');
    }
  });

  it('X5: tileClip holds a copy\'s last value flat to a later start and cuts there key on key; a stack of three keeps its first and last', () => {
    const DIM: KfPoint[] = [[0, 0.1, 'linear'], [60, 0.2, 'linear'], [61, 0.9, 'linear'], [62, 0.3, 'smooth'], [63, 0.7, 'linear'], [64, 0.1, 'linear'], [80, 0.5, 'linear'], [120, 0.5]];
    const clip = readSpan({ keys: DIM, smooth: false }, 60, 64)!;
    const t = tileClip(clip, 64, 80.5, 'cycle', { starts: [64, 68, 72.5, 76.5, 80.5] });
    expect(t.copies).toBe(4);
    expect(t.keys.filter((k) => k[0] === 72.5).map((k) => k[1])).toEqual([0.1, 0.2]);
    expect(t.keys.filter((k) => k[0] > 72 && k[0] < 72.5)).toEqual([]);
    for (const x of [72.001, 72.25, 72.499]) expect(sampleKeys(t.keys, x, false), `held at ${x}`).toBe(0.1);
    t.keys.slice(0, -1).forEach((k) => expect(typeof k[2], `${k[0]}`).toBe('string'));
    for (const [s, to] of [[64, 68], [68, 72], [72.5, 76.5], [76.5, 80.5]]) for (let x = s + 0.125; x < to; x += 0.125) expect(sampleKeys(t.keys, x, false), `copy at ${x}`).toBeCloseTo(sampleKeys(DIM, 60 + x - s, false), 12);
    // a copy that starts on a key on a key: the held value, then the stack's last — three on one beat keep their first and last
    const cut: SpanClip = { from: 0, to: 4, keys: [[0, 0.5, 'linear'], [0, 0.2, 'linear'], [2, 0.8, 'linear'], [4, 0.3]], edgeError: 0 };
    const t2 = tileClip(cut, 0, 12, 'cycle', { starts: [0, 4.5, 9] });
    expect(t2.keys.filter((k) => k[0] === 4.5).map((k) => k[1])).toEqual([0.3, 0.2]);
    expect(t2.keys.filter((k) => k[0] === 9).map((k) => k[1])).toEqual([0.3, 0.2]);
    // copies end to end hold nothing: the same keys as with no starts
    expect(tileClip(clip, 64, 80, 'cycle', { starts: [64, 68, 72, 76] }).keys).toEqual(tileClip(clip, 64, 80, 'cycle').keys);
  });
});
