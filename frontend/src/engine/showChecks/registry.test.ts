import { describe, expect, it } from 'vitest';
import { SHOW_CHECKS } from './index';
import { showCtx } from './fixtures';
import { evaluateShowChecks } from '../showCheck';
import { AREA_ORDER, verdictOf, type ShowArea } from '../showCheckStore';

/**
 * SHOW CHECK — the registry as a whole: the 95 checks (the 61 of 0.39.0, 8 machine checks and 2 timecode-out checks
 * [0.40.0], 4 UNREAL BRIDGE checks [0.41.0], 3 BEAT GATES and LIVE OVERRIDE checks [0.42.0], 14 BACKUP checks [0.43.0],
 * lyrics-not-voice-timed [0.48.2], 2 SHOTZ BRIDGE checks [0.51.0], 6 TOUCHDESIGNER BRIDGE checks [Strukture Timeline],
 * td-no-timecode [0.63.1], 4 BLENDER BRIDGE checks [0.72.0])
 * in AREA_ORDER, BACKUP first, one id each, every one saying which parts of the context it reads; and the fresh-show
 * fixture reads OK through all of them.
 */
const PER_AREA: Record<ShowArea, number> = { BACKUP: 14, PROJECT: 5, SONGS: 7, PLAYBACK: 10, TIMECODE: 17, ROUTING: 7, OUTPUTS: 12, 'DECKS & LIVE': 16, INTEGRATIONS: 31, MCP: 2 };

describe('the registry', () => {
  it('holds the 121 checks, area by area in AREA_ORDER, BACKUP first', () => {
    expect(AREA_ORDER[0]).toBe('BACKUP');
    expect(SHOW_CHECKS[0].area).toBe('BACKUP');
    expect(SHOW_CHECKS).toHaveLength(121);
    const counts = Object.fromEntries(AREA_ORDER.map((a) => [a, SHOW_CHECKS.filter((d) => d.area === a).length]));
    expect(counts).toEqual(PER_AREA);
    const order = SHOW_CHECKS.map((d) => AREA_ORDER.indexOf(d.area));
    expect(order.every((v, i) => v >= 0 && (i === 0 || v >= order[i - 1]))).toBe(true);
  });

  it('one id per check; each names what it reads, a title and a base severity', () => {
    const ids = SHOW_CHECKS.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const d of SHOW_CHECKS) {
      expect([d.id, /^[a-z]+(-[a-z0-9]+)+$/.test(d.id)]).toEqual([d.id, true]);
      expect([d.id, d.reads.length > 0, d.title.length > 0, ['problem', 'warning', 'info'].includes(d.severity)]).toEqual([d.id, true, true, true]);
      for (const s of d.suppressedBy ?? []) expect([d.id, s, ids.includes(s) && s !== d.id]).toEqual([d.id, s, true]);
    }
  });

  it('a fresh show reads OK through every check: nothing counted, nothing left NOT CHECKED', () => {
    const ev = evaluateShowChecks(SHOW_CHECKS, showCtx(), { mem: new Map(), acks: {} });
    expect(ev.failures).toEqual([]);
    expect(ev.notChecked).toEqual([]);
    expect(ev.items.filter((i) => i.state === 'counted')).toEqual([]);
    expect(verdictOf(ev.items)).toBe('OK');
    expect(ev.passed + ev.notApplicable).toBe(SHOW_CHECKS.length - ev.items.length);
  });
});
