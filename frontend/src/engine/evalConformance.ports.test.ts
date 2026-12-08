/**
 * Every port of the strukture.eval.3 evaluator against scripts/notch/eval3_conformance.json [0.41.0]: the StruKture
 * Link node's own code for Notch (notch/link_core.js), the Notch helper's Python (scripts/notch/stk_eval.py), the
 * TouchDesigner kit (touchdesigner/Struks_TD_kit/kit/stk_core.py, when numpy and pytest are there) and the pretend
 * Unreal (scripts/unreal_bridge_fake.py). STRUKTURE_HELPER_PYTHON names the Python (default `python`).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ConformanceLane, ConformanceModeEntry, EvalConformance } from './evalConformance';

const repo = resolve(process.cwd(), '..');
const FIXTURE = resolve(repo, 'scripts/notch/eval3_conformance.json');
const PYTHON = process.env.STRUKTURE_HELPER_PYTHON || 'python';
// UTF-8 out of every Python (a pipe on Windows is the ANSI code page otherwise), and nothing written beside the sources
const ENV = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' };
const run = (args: string[], cwd?: string) => spawnSync(PYTHON, args, { cwd, env: ENV, encoding: 'utf8', timeout: 60_000 });
const hasPython = (() => { try { return run(['--version']).status === 0; } catch { return false; } })();
const hasNumpy = hasPython && run(['-c', 'import numpy, pytest']).status === 0;

/** notch/link_core.js as the node runs it (ES5; its sample() needs nothing of Notch) — notchBridge.test.ts' loader. */
function linkCore(): { sample: (keys: unknown[], b: number) => number } {
  const code = readFileSync(resolve(repo, 'notch/link_core.js'), 'utf8');
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  return new Function('Log', `${code}; return STKLink;`)(() => undefined) as { sample: (keys: unknown[], b: number) => number };
}

const fixture = (): EvalConformance => JSON.parse(readFileSync(FIXTURE, 'utf8')) as EvalConformance;

describe('strukture.eval.3 ports against the conformance file [0.41.0]', () => {
  it('the file is there', () => {
    expect(existsSync(FIXTURE)).toBe(true);
  });

  it('notch/link_core.js (the StruKture Link node in Notch) plays every smooth-default mode and every sorted smooth lane', () => {
    const { sample } = linkCore();
    const x = fixture();
    const k1 = x.segment.k1;
    x.modes.forEach((m: ConformanceModeEntry) => {
      x.segment.b.forEach((b, i) => {
        const got = sample([m.key, k1], b);
        expect(Math.abs(got - m.smooth.v[i]), `${JSON.stringify(m.key)} at ${b}: ${got} vs ${m.smooth.v[i]}`).toBeLessThanOrEqual(1e-12);
      });
    });
    const lanes = x.lanes.filter((l: ConformanceLane) => l.smooth && l.sorted);
    expect(lanes.length).toBeGreaterThanOrEqual(5);
    for (const l of lanes) {
      l.b.forEach((b, i) => {
        expect(Math.abs(sample(l.keys, b) - l.v[i]), `${l.name} at ${b}`).toBeLessThanOrEqual(1e-12);
      });
    }
  });

  describe.skipIf(!hasPython)('Python', () => {
    it('scripts/notch/stk_eval.py (the Notch helper) passes ConformanceTests', () => {
      const r = run(['-B', '-m', 'unittest', 'discover', '-s', 'tests', '-p', 'test_kit.py', '-k', 'Conformance'], resolve(repo, 'scripts/notch'));
      expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
      expect(r.stderr).toMatch(/\bOK\b/);
      expect(r.stderr).toMatch(/Ran [1-9]\d* tests?/);
    }, 60_000);

    it.skipIf(!hasNumpy)('touchdesigner/Struks_TD_kit/kit/stk_core.py (the TouchDesigner kit) passes its conformance tests', () => {
      const r = run(['-B', '-m', 'pytest', '-q', '-p', 'no:cacheprovider', 'tests/test_stk_core.py', '-k', 'conformance'], resolve(repo, 'touchdesigner/Struks_TD_kit'));
      expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
      expect(r.stdout).toMatch(/[1-9]\d* passed/);
    }, 60_000);

    it('scripts/unreal_bridge_fake.py (the pretend Unreal) agrees on every case', () => {
      const r = run(['-B', resolve(repo, 'scripts/unreal_bridge_fake.py'), '--conformance', FIXTURE]);
      expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
      expect(r.stdout).toContain('conformance — every case agrees');
    }, 60_000);
  });
});
