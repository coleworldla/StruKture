/**
 * The strukture.eval.3 conformance fixture [0.41.0]: scripts/notch/eval3_conformance.json is the engine's own answers.
 * With STRUKTURE_WRITE_FIXTURES=1 this test writes it; otherwise it fails when the engine would answer differently, so a
 * change to how a lane plays can never leave the Python, TouchDesigner and Unreal ports checking against stale numbers.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MODE_CORPUS, buildEvalConformance, serializeConformance } from './evalConformance';
import { modeWritable, segmentValueAt, type SegmentMode } from './parameterEvaluation';
import type { KfPoint } from './state';

const repo = resolve(process.cwd(), '..');
const FIXTURE = resolve(repo, 'scripts/notch/eval3_conformance.json');
const HOW = "If the evaluator changed on purpose, bump EVALUATOR_VERSION and run: $env:STRUKTURE_WRITE_FIXTURES='1'; npx vitest run src/engine/evalConformance.test.ts";

/** The first place two JSON values differ (numbers within 1e-13, everything else exactly), or null. */
function firstDifference(a: unknown, b: unknown, path = '$'): string | null {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 1e-13 ? null : `${path} (${a} vs ${b})`;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return path;
    if (a.length !== b.length) return `${path} (length ${a.length} vs ${b.length})`;
    for (let i = 0; i < a.length; i++) { const d = firstDifference(a[i], b[i], `${path}[${i}]`); if (d) return d; }
    return null;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a as object), kb = Object.keys(b as object);
    if (ka.join('\u0000') !== kb.join('\u0000')) return `${path} (keys ${ka.join(',')} vs ${kb.join(',')})`;
    for (const k of ka) { const d = firstDifference((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`); if (d) return d; }
    return null;
  }
  return Object.is(a, b) ? null : `${path} (${JSON.stringify(a)} vs ${JSON.stringify(b)})`;
}

describe('strukture.eval.3 conformance [0.41.0]', () => {
  it('the conformance file is the engine\'s own', () => {
    const built = buildEvalConformance();
    const text = serializeConformance(built);
    // ASCII and LF only: any port reads it as it is
    expect(/^[\n\x20-\x7e]*$/.test(text)).toBe(true);
    if (process.env.STRUKTURE_WRITE_FIXTURES === '1') {
      writeFileSync(FIXTURE, text, 'utf8');
      return;
    }
    expect(existsSync(FIXTURE), `${FIXTURE} is missing. ${HOW}`).toBe(true);
    const stored = JSON.parse(readFileSync(FIXTURE, 'utf8')) as unknown;
    const d = firstDifference(JSON.parse(JSON.stringify(built)), stored);
    if (d) throw new Error(`scripts/notch/eval3_conformance.json is not what strukture.eval.3 plays now (first difference at ${d}). ${HOW}`);
  });

  it('every exact spelling plays as the key', () => {
    const x = buildEvalConformance();
    const k1 = x.segment.k1;
    for (const m of x.modes) {
      const key = m.key as unknown as KfPoint;
      for (const [smooth, side] of [[true, m.smooth], [false, m.linear]] as const) {
        expect(modeWritable(side.exact), `${JSON.stringify(m.key)} → ${side.exact}`).toBe(true);
        for (const b of x.segment.b) {
          const want = segmentValueAt(key, k1, b, smooth);
          const got = segmentValueAt([key[0], key[1], side.exact], k1, b, smooth);
          expect(Object.is(got, want), `${JSON.stringify(m.key)} as ${side.exact} at ${b} (smooth ${smooth}): ${got} vs ${want}`).toBe(true);
        }
      }
    }
  });

  it('the corpus covers every kind and both refusals', () => {
    const x = buildEvalConformance();
    const kinds = new Set<SegmentMode | string>(x.modes.flatMap((m) => [m.smooth.plays, m.linear.plays]));
    expect([...kinds].sort()).toEqual(['bend', 'ease', 'easein', 'easeout', 'linear', 'smooth', 'stepped']);
    const isText = (k: unknown[], head: string) => k.length > 2 && typeof k[2] === 'string' && (k[2] as string).startsWith(head);
    expect(x.modes.filter((m) => isText(m.key, 'bend:') && !m.writable).length).toBeGreaterThanOrEqual(10);
    expect(x.modes.filter((m) => isText(m.key, 'ease:') && m.slopes === null).length).toBeGreaterThanOrEqual(10);
    expect(x.modes.length).toBe(MODE_CORPUS.length);
    expect(MODE_CORPUS.length).toBeGreaterThanOrEqual(110);
    // a key with no mode at all is in the corpus ([beat, value]), and so is each falsy value
    expect(x.modes.some((m) => m.key.length === 2)).toBe(true);
  });
});
