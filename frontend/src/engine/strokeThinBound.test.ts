/**
 * 0.23.1 A4 — DRAW keeps what was drawn within 0.01, everywhere. 0.23.0 thinned the pencil's points
 * by testing each one only against the line from the last KEPT point to the NEXT point, so the error
 * of every point it dropped piled up: a slow parabola drawn over 10 beats kept 2 keys and was 0.25
 * off at beat 5, an arch 0.5 → 0.8 → 0.5 became a flat line 0.30 off, and with SNAP the parabola
 * was still 0.0148 off.
 */
import { describe, expect, it } from 'vitest';
import { strokeKeys } from './kfEdit';
import { sampleKeys } from './parameterEvaluation';
import type { KfPoint } from './state';

const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** A pencil stroke: f sampled every `every` beats over [a, b], its ends included. */
function stroke(f: (b: number) => number, a: number, b: number, every: number): [number, number][] {
  const pts: [number, number][] = [];
  const n = Math.round(Math.abs(b - a) / every);
  for (let i = 0; i <= n; i++) { const x = a + ((b - a) * i) / n; pts.push([x, f(x)]); }
  return pts;
}

/** A polyline read at rising beats (a cursor: linear in the number of reads). */
function reader(keys: readonly KfPoint[]) {
  let i = 0;
  return (b: number) => {
    while (i + 1 < keys.length && keys[i + 1][0] < b) i++;
    return i + 1 < keys.length ? sampleKeys([keys[i], keys[i + 1]], b, false) : sampleKeys(keys as KfPoint[], b, false);
  };
}

/** The worst gap between the keys and the drawn line (a one-pass stroke's points on the 1e-3 grid), at every drawn point and between them. */
function worstGap(keys: KfPoint[], pts: readonly [number, number][]): number {
  const drawn = pts.map(([x, v]) => [r3(x), r3(Math.max(0, Math.min(1, v)))] as KfPoint);
  const beats = new Set<number>();
  for (const [x] of drawn) beats.add(x);
  const lo = drawn[0][0], hi = drawn[drawn.length - 1][0];
  for (let i = 0; i <= 2000; i++) beats.add(lo + ((hi - lo) * i) / 2000);
  const got = reader(keys), want = reader(drawn);
  let worst = 0;
  for (const b of [...beats].sort((x, y) => x - y)) worst = Math.max(worst, Math.abs(got(b) - want(b)));
  return worst;
}

const parabola = (b: number) => (b / 10) ** 2;
const arch = (b: number) => 0.5 + 1.2 * (b / 16) * (1 - b / 16);

function checks(keys: KfPoint[], pts: readonly [number, number][]) {
  expect(worstGap(keys, pts)).toBeLessThanOrEqual(0.01 + 1e-9);
  expect(keys[0]).toEqual([r3(pts[0][0]), r3(pts[0][1]), 'linear']);                                       // both ends exactly
  expect(keys[keys.length - 1]).toEqual([r3(pts[pts.length - 1][0]), r3(pts[pts.length - 1][1]), 'linear']);
  expect(keys.every((k) => k[2] === 'linear')).toBe(true);
  expect(keys.every((k) => r3(k[0]) === k[0] && r3(k[1]) === k[1])).toBe(true);
  expect(keys.every((k, i) => i === 0 || k[0] > keys[i - 1][0])).toBe(true);
}

describe('A4: a drawn stroke stays within 0.01 of what was drawn', () => {
  it('a slow parabola 0 → 1 over 10 beats, a point every 1/16 beat (no SNAP)', () => {
    const pts = stroke(parabola, 0, 10, 1 / 16);
    const keys = strokeKeys([], pts, 1 / 16);
    checks(keys, pts);
    expect(Math.abs(sampleKeys(keys, 5, false) - 0.25)).toBeLessThan(0.011);
    expect(keys.length).toBeGreaterThan(2);
    expect(keys.length).toBeLessThan(40);                              // still thinned: 161 points, a handful of keys
  });

  it('an arch 0.5 → 0.8 → 0.5 over 16 beats does not come out flat', () => {
    const pts = stroke(arch, 0, 16, 1 / 16);
    const keys = strokeKeys([], pts, 1 / 16);
    checks(keys, pts);
    expect(sampleKeys(keys, 8, false)).toBeGreaterThan(0.79);
  });

  it('with SNAP (every half beat on the grid) the parabola and the arch stay within 0.01, every key on the grid', () => {
    const grid = (lo: number, hi: number) => { const out: number[] = []; for (let b = Math.floor(lo); b <= Math.ceil(hi); b += 0.5) out.push(b); return out; };
    for (const [f, len] of [[parabola, 10], [arch, 16]] as const) {
      const pts = stroke(f, 0, len, 0.5);
      const keys = strokeKeys([], pts, 0.5, grid);
      checks(keys, pts);
      expect(keys.every((k) => Math.abs(k[0] * 2 - Math.round(k[0] * 2)) < 1e-9)).toBe(true);
      for (let b = 0; b <= len; b += 0.5) expect(Math.abs(sampleKeys(keys, b, false) - f(b))).toBeLessThanOrEqual(0.0105);
    }
  });

  it('a pencil drawn back over itself still wins where it passed last, and the result stays within 0.01 of it', () => {
    const pts: [number, number][] = [...stroke(parabola, 0, 10, 1 / 16), ...stroke((b) => 1 - parabola(b) * 0.5, 10, 4, 1 / 16).slice(1)];
    const keys = strokeKeys([], pts, 1 / 16);
    // the later pass (10 → 4) is what the lane plays between 4 and 10 (at 10 itself the pencil turned: the first pass's end stays)
    for (let b = 4.25; b <= 9.75; b += 0.25) expect(Math.abs(sampleKeys(keys, b, false) - (1 - parabola(b) * 0.5))).toBeLessThanOrEqual(0.0105);
    expect(sampleKeys(keys, 10, false)).toBe(1);
    for (let b = 0; b <= 3.75; b += 0.25) expect(Math.abs(sampleKeys(keys, b, false) - parabola(b))).toBeLessThanOrEqual(0.0105);
  });

  it('keys outside the stroke stay, and a few thousand points thin quickly', () => {
    const original: KfPoint[] = [[0, 0.3, 'smooth'], [100, 0.6, 'stepped'], [200, 0.9, 'linear'], [500, 0.2]];   // the stroke covers 150 → 450
    let v = 0.5, seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const pts: [number, number][] = [];
    for (let i = 0; i <= 4800; i++) { v = Math.max(0, Math.min(1, v + (rnd() - 0.5) * 0.02)); pts.push([150 + i / 16, v]); }
    const t0 = performance.now();
    let keys: KfPoint[] = [];
    for (let n = 0; n < 5; n++) keys = strokeKeys(original, pts, 1 / 16);
    const ms = (performance.now() - t0) / 5;
    expect(ms).toBeLessThan(100);                                       // (a pointer move re-lays the whole stroke)
    expect(keys.slice(0, 2)).toEqual([[0, 0.3, 'smooth'], [100, 0.6, 'stepped']]);
    expect(keys[keys.length - 1]).toEqual([500, 0.2]);
    expect(keys.some((k) => k[0] === 200)).toBe(false);                 // the key inside the stroke is replaced
    const drawn = keys.filter((k) => k[0] >= 150 && k[0] <= 450);
    checks(drawn, pts);
  });
});
