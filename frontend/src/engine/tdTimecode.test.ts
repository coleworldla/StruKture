import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { songAtShowTime } from './tcFollow';
import { tdTcSeconds } from './tdBridge';

// the same fixtures Strukture Timeline's tl_core is held to (tests run in frontend/)
const fixtures = resolve(process.cwd(), '..', 'touchdesigner', 'Struks_TD_kit', 'tests', 'fixtures', 'timeline');
const load = <T,>(name: string): T => JSON.parse(readFileSync(resolve(fixtures, name), 'utf8')) as T;

describe('Strukture Timeline shares StruKture timecode maths', () => {
  it('tc_cases.json: every label gives the same real seconds — its frame count over the real rate, as TIMECODE OUT sends it', () => {
    const { cases } = load<{ cases: { tc: string; rate: string; seconds: number }[] }>('tc_cases.json');
    expect(cases.length).toBeGreaterThanOrEqual(11);
    for (const c of cases) {
      // the fixture writes seconds to 9 decimals; a label that is none reads as 0 there
      expect(Math.abs((tdTcSeconds(c.tc, c.rate) ?? 0) - c.seconds), `${c.tc} @ ${c.rate}`).toBeLessThan(1e-8);
    }
  });

  it('ranges_cases.json: songAtShowTime picks the same driving scene', () => {
    const { sets } = load<{ sets: { name: string; scenes: { id: string; start: number; length: number | null; order: number }[]; cases: { t: number; driving: string | null }[] }[] }>('ranges_cases.json');
    const tc = (sec: number) => [Math.floor(sec / 3600), Math.floor(sec / 60) % 60, sec % 60, 0].map((v) => String(v).padStart(2, '0')).join(':');
    for (const set of sets) {
      const scenes = [...set.scenes].sort((a, b) => a.order - b.order);
      const songs = scenes.map((s) => ({ tcOffset: tc(s.start), dur: s.length }));
      for (const c of set.cases) {
        const hit = songAtShowTime(songs, c.t, '30');
        expect(hit ? scenes[hit.i].id : null, `${set.name} @ ${c.t}`).toBe(c.driving);
      }
    }
  });
});
