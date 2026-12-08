/**
 * 0.25.0 — three new KEYFRAMES habits live per device in the prefs, next to GRID, SNAP and the VIEW layers:
 *  - kfFitTol: FILTER › TOLERANCE, one of 0.001 · 0.002 · 0.005 · 0.01 · 0.02 (0.005 unless picked);
 *  - kfMoves: the LOOP / REPEAT / STUTTER / CHASE / MOVE options as last used (DEFAULT_KF_MOVES until then);
 *  - kfCostChips: VIEW ▾ EXPORT COST, on until switched off.
 * A malformed saved value falls back field by field (one bad move option never resets the others), setKfPrefs refuses
 * what fails its check, merges the move options, and persists all three with the other habits — and none of it
 * touches kfLayers, kfMagnets or any other pref.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LS } from './local';

const loadPrefs = () => import('./prefs');
const noMagnets = { keys: false, playhead: false, section: false, loop: false, cues: false, hits: false };
const MOVES = {
  align: 'auto', fit: 'once', tile: 'auto', loopMode: 'cycle', loopUntil: 'section', loopTimes: 4, loopWhole: false,
  stutterSlice: 0.125, stutterTimes: 4, chaseStep: 0.25, chaseOrder: 'forward', fill: 'line',
} as const;

beforeEach(() => { vi.resetModules(); localStorage.removeItem(LS.prefs); });
afterEach(() => { localStorage.removeItem(LS.prefs); });

describe('0.25.0 KEYFRAMES habits: FILTER tolerance, the move options, EXPORT COST', () => {
  it('an empty storage starts at 0.005, DEFAULT_KF_MOVES and the chips on', async () => {
    const { usePrefs, DEFAULT_KF_MOVES, KF_FIT_TOLS } = await loadPrefs();
    const s = usePrefs.getState();
    expect(s.kfFitTol).toBe(0.005);
    expect(DEFAULT_KF_MOVES).toEqual(MOVES);
    expect(s.kfMoves).toEqual(MOVES);
    expect(s.kfMoves).not.toBe(DEFAULT_KF_MOVES);                              // a copy: the default can never be edited through the state
    expect(Object.isFrozen(DEFAULT_KF_MOVES)).toBe(true);
    expect(s.kfCostChips).toBe(true);
    expect([...KF_FIT_TOLS]).toEqual([0.001, 0.002, 0.005, 0.01, 0.02]);
  });

  it('every saved value is read back', async () => {
    const moves = {
      align: 'end', fit: 'loop', tile: 'bar', loopMode: 'pingpong', loopUntil: 'times', loopTimes: 64, loopWhole: true,
      stutterSlice: 0.0625, stutterTimes: 8, chaseStep: 0.001, chaseOrder: 'centre', fill: 'hold',
    };
    localStorage.setItem(LS.prefs, JSON.stringify({ kfFitTol: 0.02, kfMoves: moves, kfCostChips: false }));
    const s = (await loadPrefs()).usePrefs.getState();
    expect(s.kfFitTol).toBe(0.02);
    expect(s.kfMoves).toEqual(moves);
    expect(s.kfCostChips).toBe(false);
  });

  it('a malformed saved value falls back to its default, field by field', async () => {
    localStorage.setItem(LS.prefs, JSON.stringify({
      kfFitTol: 0.003, kfCostChips: 'no', home: 'C:/Shows', kfSnap: false,
      kfMoves: {
        align: 'middle', fit: 'loop', tile: 'BAR', loopMode: 'climb', loopUntil: 'forever', loopTimes: 65, loopWhole: 'true',
        stutterSlice: 0.5, stutterTimes: 3, chaseStep: 17, chaseOrder: 'reverse', fill: null, extra: 1,
      },
    }));
    const s = (await loadPrefs()).usePrefs.getState();
    expect(s.kfFitTol).toBe(0.005);
    expect(s.kfCostChips).toBe(true);                                         // only an explicit false switches the chips off
    expect(s.kfMoves).toEqual({ ...MOVES, fit: 'loop', loopMode: 'climb', stutterTimes: 3, chaseOrder: 'reverse' });
    expect(s.home).toBe('C:/Shows'); expect(s.kfSnap).toBe(false);
    for (const bad of [null, 'loop', [1, 2], 7, { loopTimes: 2.5, chaseStep: 0 }, { loopTimes: 0, chaseStep: Number.NaN }]) {
      vi.resetModules();
      localStorage.setItem(LS.prefs, JSON.stringify({ kfMoves: bad, kfFitTol: '0.01' }));
      const t = (await loadPrefs()).usePrefs.getState();
      expect(t.kfMoves).toEqual(MOVES);
      expect(t.kfFitTol).toBe(0.005);
    }
  });

  it('readKfMoves checks every field on its own', async () => {
    const { readKfMoves } = await loadPrefs();
    expect(readKfMoves(undefined)).toEqual(MOVES);
    expect(readKfMoves({ chaseStep: 16, loopTimes: 1 })).toEqual({ ...MOVES, chaseStep: 16, loopTimes: 1 });
    expect(readKfMoves({ chaseStep: 0.0009, loopTimes: -4, stutterSlice: 0.125 })).toEqual(MOVES);
    expect(readKfMoves({ align: 'same', tile: 'exact', loopUntil: 'song', fill: 'hold' })).toEqual({ ...MOVES, align: 'same', tile: 'exact', loopUntil: 'song', fill: 'hold' });
  });

  it('setKfPrefs persists each of them, merges the move options, and a reload keeps them', async () => {
    const { usePrefs, setKfPrefs } = await loadPrefs();
    usePrefs.setState({ home: 'C:/Shows', snGrid: 0.25 });
    setKfPrefs({ kfGrid: '1/4', kfLayers: { hits: false }, kfMagnets: { keys: true } });
    const before = usePrefs.getState();
    const rev = before.rev;
    setKfPrefs({ kfFitTol: 0.01 });
    setKfPrefs({ kfCostChips: false });
    setKfPrefs({ kfMoves: { loopMode: 'pingpong', loopTimes: 8 } });
    setKfPrefs({ kfMoves: { fill: 'hold' } });                                // merges: the loop options stay
    expect(usePrefs.getState().rev).toBe(rev + 4);
    const want = { kfFitTol: 0.01, kfCostChips: false, kfMoves: { ...MOVES, loopMode: 'pingpong', loopTimes: 8, fill: 'hold' } };
    expect(usePrefs.getState()).toMatchObject(want);
    const saved = JSON.parse(localStorage.getItem(LS.prefs)!);
    expect(saved).toMatchObject(want);
    // the other habits and prefs ride along untouched
    const after = usePrefs.getState();
    expect(after.kfLayers).toBe(before.kfLayers);
    expect(after.kfMagnets).toBe(before.kfMagnets);
    expect(after.kfMagnets).toEqual({ ...noMagnets, keys: true });
    expect(after.kfGrid).toBe('1/4');
    expect(saved.kfLayers).toEqual(before.kfLayers); expect(saved.kfMagnets).toEqual({ ...noMagnets, keys: true });
    expect(saved.home).toBe('C:/Shows'); expect(saved.snGrid).toBe(0.25); expect(saved.kfGrid).toBe('1/4');
    vi.resetModules();
    const reloaded = (await loadPrefs()).usePrefs.getState();
    expect(reloaded).toMatchObject(want);
    expect(reloaded.kfGrid).toBe('1/4');
  });

  it('a tolerance that is not a chip, a non-boolean and a bad move option are refused, and nothing they name changes', async () => {
    const { usePrefs, setKfPrefs } = await loadPrefs();
    setKfPrefs({ kfFitTol: 0.002, kfMoves: { chaseStep: 0.5, stutterTimes: 8 } });
    const moves = usePrefs.getState().kfMoves;
    setKfPrefs({ kfFitTol: 0.004 });
    setKfPrefs({ kfCostChips: 'off' as unknown as boolean });
    setKfPrefs({ kfMoves: { chaseStep: 32, stutterTimes: 5 as 4, loopWhole: 1 as unknown as boolean, align: 'end' } });
    const s = usePrefs.getState();
    expect(s.kfFitTol).toBe(0.002);
    expect(s.kfCostChips).toBe(true);
    expect(s.kfMoves).toEqual({ ...moves, align: 'end' });                     // only the valid field landed
    expect(moves).toEqual({ ...MOVES, chaseStep: 0.5, stutterTimes: 8 });
    expect(JSON.parse(localStorage.getItem(LS.prefs)!).kfFitTol).toBe(0.002);
  });

  it('every tolerance chip survives a reload', async () => {
    for (const tol of [0.001, 0.002, 0.005, 0.01, 0.02]) {
      vi.resetModules();
      (await loadPrefs()).setKfPrefs({ kfFitTol: tol });
      vi.resetModules();
      expect((await loadPrefs()).usePrefs.getState().kfFitTol).toBe(tol);
    }
  });
});
