/**
 * 0.25.0 FIT & FILTER — the glue behind the KEY dialog's 'Filter…' (engine/kfFit.ts): which lanes a selection filters,
 * the plan the body shows, and APPLY. What is pinned here:
 *  - a lane is filtered when it holds 3 or more selected keys, by INDEX from its first selected key to its last, each
 *    lane on its own; fewer than 3 on every lane is refused ('select 3 keys or more on a lane');
 *  - the lane afterwards keeps every key outside the (widened) span BY REFERENCE, so it plays bit for bit as it did
 *    there, and a 0.001 cut or a key-on-key stack at either end stays whole;
 *  - FIT shortens the 2,048-key S to fewer than 60 keys within its tolerance (measured again here, on its own); THIN is
 *    thinSpan's; DECIMATE keeps at most its budget;
 *  - APPLY is ONE undo step named 'fit 0.005' — none when nothing plays differently — selects the keys it wrote, round
 *    trips through undo and redo, is planned again from the lanes as they are (an undo between the plan and APPLY is
 *    never written over), and waits under a held gesture;
 *  - the error is written with 4 decimals, and anything under 5e-5 (an exact fit's float noise) as a plain 0.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { findTrack, writeLanes } from './keyframes';
import { applyFilter, FILTER_REFUSED, filterLabel, filterLanes, filterNumber, maxErrorText, planFilter, type FilterPlan } from './kfFit';
import { kfUi, selectedKeys, selectKeys } from './drawKf';
import { bumpKeyframes } from './keyframes';
import { clearHistory, pushUndo, redo, undo, undoDepth, undoTop } from './notes';
import { sampleKeys } from './parameterEvaluation';
import { decimateSpan, thinSpan } from './kfGen/fit';
import { allSongData, E, setActiveSong, songDataFor, type KfPoint, type KfTrack } from './state';
import type { Analysis } from './analysis';
import { useApp } from '@/store/app';
import { clearLog, logEntries } from '@/log/log';
// (the selection an undo step carries comes back with the undo — registered at this module's load, as the app does)
import '@/shell/undoSelection';

function analysis(): Analysis {
  const f = new Float32Array(10).fill(0.5);
  return { dur: 100, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 200, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [] } as Analysis;
}
const lane = (id: string, keys: KfPoint[], smooth = false): KfTrack => ({ id, name: id.toUpperCase(), addr: '', color: '#fff', smooth, keys });
const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** a smooth S rising over 4 bars and falling over the next 4, as straight keys every 1/32 beat from beat 16: 2,048 keys */
const S = (b: number) => 0.5 - 0.5 * Math.cos((2 * Math.PI * b) / 32);
const sKeys = (): KfPoint[] => Array.from({ length: 2048 }, (_, i): KfPoint => [r3(16 + i / 32), r3(S(i / 32)), 'linear']);
/** the S with keys of its own either side: two before it, two after it (unselected) */
function sLane(id = 'dim'): KfTrack {
  return lane(id, [[0, 0.3, 'linear'], [8, 0.6, 'smooth'], ...sKeys(), [88, 0.2, 'easein'], [96, 0.7]]);
}
/** a gentle wave as straight keys every `step` beats over [a, b) — something a fit can shorten */
const wave = (a: number, b: number, step: number): KfPoint[] => {
  const out: KfPoint[] = [];
  for (let x = a; x < b - 1e-9; x = r3(x + step)) out.push([x, r3(0.5 + 0.35 * Math.sin(x / 2)), 'linear']);
  return out;
};

/** The lane at beat b as playback plays it — sampleKeys on the segment a binary search finds (no scan). */
function play(keys: readonly KfPoint[], b: number, smooth: boolean): number {
  const n = keys.length;
  if (!n) return 0;
  let lo = 0, hi = n;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (keys[mid][0] < b) lo = mid + 1; else hi = mid; }
  if (lo === 0) return keys[0][1];
  if (lo === n) return keys[n - 1][1];
  return sampleKeys([keys[lo - 1], keys[lo]], b, smooth);
}
/** The largest |before − after| at every 1e-3 beat of [from, to] and at every key of either lane there. */
function measure(before: readonly KfPoint[], after: readonly KfPoint[], smooth: boolean, from: number, to: number): number {
  let worst = 0;
  const at = (b: number) => { worst = Math.max(worst, Math.abs(play(before, b, smooth) - play(after, b, smooth))); };
  for (let m = Math.ceil(from * 1000 - 1e-6); m <= Math.floor(to * 1000 + 1e-6); m++) at(m / 1000);
  for (const k of [...before, ...after]) if (k[0] >= from && k[0] <= to) at(k[0]);
  return worst;
}
/** Object.is at every 1e-3 beat outside [from, to], over the song. */
function outsideIdentical(before: readonly KfPoint[], after: readonly KfPoint[], smooth: boolean, from: number, to: number) {
  for (let m = 0; m <= 100_000; m += 1) {
    const b = m / 1000;
    if (b >= from && b <= to) continue;
    const was = play(before, b, smooth), now = play(after, b, smooth);
    if (!Object.is(was, now)) throw new Error(`outside the span at beat ${b}: ${was} became ${now}`);
  }
}
const ok = (p: FilterPlan | { refused: string }): FilterPlan => {
  if ('refused' in p) throw new Error(`refused: ${p.refused}`);
  return p;
};
const json = (x: unknown) => JSON.stringify(x);
const lastLog = () => logEntries()[logEntries().length - 1]?.msg ?? '';

beforeEach(() => {
  clearHistory();
  clearLog();
  allSongData().clear();
  useApp.setState({ songs: [] });
  const d = songDataFor('filter');
  d.analysis = analysis();
  d.kfTracks = [sLane()];
  d.paramGroups = [];
  setActiveSong('filter');
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null;
});

describe('planFilter: per lane, by index, the outside by reference', () => {
  it('FIT on the 2,048-key S: fewer than 60 keys within the tolerance, the keys outside the same keys', () => {
    const dim = E.kfTracks[0];
    const base = dim.keys;
    const sel = base.slice(2, 2050);
    const depth = undoDepth();
    const p = ok(planFilter(sel, 'fit', 0.005));
    expect(p.lanes).toHaveLength(1);
    const l = p.lanes[0];
    expect(l.tr).toBe(dim);
    expect(l.base).toBe(base);
    expect(l.result.i0).toBe(2);
    expect(l.result.i1).toBe(2049);
    expect(p.before).toBe(2048);
    expect(p.after).toBeLessThan(60);
    expect(p.after).toBe(l.result.after);
    expect(p.maxError).toBeLessThanOrEqual(0.005);
    // measured again, on its own: the whole stretch at every 1/1000 beat and every key
    expect(measure(base, l.keys, false, 16, base[2049][0])).toBeLessThanOrEqual(0.005 + 1e-12);
    // the lane afterwards: its two keys before and two after BY REFERENCE, and the span's ends the lane's own
    expect(l.keys[0]).toBe(base[0]);
    expect(l.keys[1]).toBe(base[1]);
    expect(l.keys[l.keys.length - 2]).toBe(base[2050]);
    expect(l.keys[l.keys.length - 1]).toBe(base[2051]);
    expect(l.keys[2]).toBe(base[2]);
    expect(l.keys[l.keys.length - 3]).toBe(base[2049]);
    expect(l.keys).toHaveLength(4 + p.after);
    outsideIdentical(base, l.keys, false, 16, base[2049][0]);
    // a plan changes nothing: no step, the lane as it was
    expect(dim.keys).toBe(base);
    expect(undoDepth()).toBe(depth);
  });

  it('a 0.001 cut at the start and a key-on-key stack at the end stay whole — the span widens over both', () => {
    const keys: KfPoint[] = [[0, 0.5, 'linear'], [4, 0.2, 'linear'], [4.001, 0.8, 'linear'], ...wave(4.5, 12, 0.25), [12, 0.5, 'linear'], [12, 0.1, 'linear'], [20, 0.4]];
    E.kfTracks = [lane('cut', keys)];
    songDataFor('filter').kfTracks = E.kfTracks;
    const base = E.kfTracks[0].keys;
    const i4 = 1, iLeave = 2, iStack = base.length - 3, iStackEnd = base.length - 2;
    // selected: the cut's leaving key to the stack's first — neither cut is whole in the selection
    const p = ok(planFilter(base.slice(iLeave, iStack + 1), 'fit', 0.005));
    const { result, keys: after } = p.lanes[0];
    expect(result.i0).toBe(i4);
    expect(result.i1).toBe(iStackEnd);
    expect(result.keys[0]).toBe(base[i4]);
    expect(result.keys[result.keys.length - 1]).toBe(base[iStackEnd]);
    expect(result.after).toBeLessThan(result.before);
    // both cuts: every key at its beat and value
    const has = (b: number, v: number) => after.some((k) => k[0] === b && k[1] === v);
    expect(has(4, 0.2) && has(4.001, 0.8) && has(12, 0.5) && has(12, 0.1)).toBe(true);
    expect(after.filter((k) => k[0] === 12)).toHaveLength(2);
    expect(after[0]).toBe(base[0]);
    expect(after[after.length - 1]).toBe(base[base.length - 1]);
    outsideIdentical(base, after, false, 4, 12);
    expect(measure(base, after, false, 4, 12)).toBeLessThanOrEqual(0.005 + 1e-12);
  });

  it('THIN is thinSpan over the same stretch; DECIMATE keeps at most its budget', () => {
    const base = E.kfTracks[0].keys;
    const sel = base.slice(2, 2050);
    const thin = ok(planFilter(sel, 'thin', 0.005)).lanes[0];
    expect(thin.result).toEqual(thinSpan({ keys: base, smooth: false }, 2, 2049, 0.005));
    expect(json(thin.keys)).toBe(json([...base.slice(0, thin.result.i0), ...thin.result.keys, ...base.slice(thin.result.i1 + 1)]));
    const dec = ok(planFilter(sel, 'decimate', 40));
    expect(dec.lanes[0].result).toEqual(decimateSpan({ keys: base, smooth: false }, 2, 2049, 40));
    expect(dec.after).toBeLessThanOrEqual(40);
    expect(dec.lanes[0].result.tol).toBeGreaterThan(0);
    expect(dec.maxError).toBeLessThanOrEqual(dec.lanes[0].result.tol * 1.5);
    expect(dec.lanes[0].keys).toHaveLength(4 + dec.after);
    expect(filterLabel('decimate', 40)).toBe('decimate to 40');
    expect(filterLabel('fit', 0.005)).toBe('fit 0.005');
    expect(filterLabel('thin', 0.02)).toBe('thin 0.02');
  });

  it('two lanes are planned each on its own; a lane holding two selected keys is left alone', () => {
    const hue = lane('hue', [[0, 0.1, 'linear'], ...wave(2, 40, 0.25), [44, 0.9]]);
    const sat = lane('sat', [[0, 0.1, 'linear'], [10, 0.5, 'linear'], [20, 0.2, 'linear'], [30, 0.8]]);
    E.kfTracks = [sLane(), hue, sat];
    songDataFor('filter').kfTracks = E.kfTracks;
    const dim = E.kfTracks[0];
    const selDim = dim.keys.slice(100, 900), selHue = hue.keys.slice(5, 120);
    const both = ok(planFilter([...selHue, ...selDim, sat.keys[1], sat.keys[2]], 'fit', 0.005));
    expect(both.lanes.map((l) => l.tr.id)).toEqual(['dim', 'hue']);           // the song's lane order; SAT left alone
    const alone = [ok(planFilter(selDim, 'fit', 0.005)).lanes[0], ok(planFilter(selHue, 'fit', 0.005)).lanes[0]];
    for (let i = 0; i < 2; i++) {
      expect(both.lanes[i].result).toEqual(alone[i].result);
      expect(json(both.lanes[i].keys)).toBe(json(alone[i].keys));
    }
    expect(both.lanes[0].result.i0).toBe(100);
    expect(both.lanes[1].result.i0).toBe(5);
    expect(both.before).toBe(alone[0].result.before + alone[1].result.before);
    expect(both.after).toBe(alone[0].result.after + alone[1].result.after);
    expect(both.maxError).toBe(Math.max(alone[0].result.maxError, alone[1].result.maxError));
    expect(filterLanes([...selDim, sat.keys[1], sat.keys[2]]).map((l) => l.tr.id)).toEqual(['dim']);
  });

  it('fewer than 3 selected keys on every lane is refused, and APPLY takes no step', () => {
    const hue = lane('hue', [[0, 0.1, 'linear'], [4, 0.5, 'linear'], [8, 0.2]]);
    E.kfTracks = [sLane(), hue];
    songDataFor('filter').kfTracks = E.kfTracks;
    const dim = E.kfTracks[0];
    const two = [dim.keys[3], dim.keys[40], hue.keys[0], hue.keys[1]];            // four keys, two a lane
    expect(planFilter(two, 'fit', 0.005)).toEqual({ refused: FILTER_REFUSED });
    expect(FILTER_REFUSED).toBe('select 3 keys or more on a lane');
    expect(planFilter([], 'thin', 0.005)).toEqual({ refused: FILTER_REFUSED });
    const depth = undoDepth();
    const was = dim.keys;
    expect(applyFilter(two, 'fit', 0.005)).toBe(0);
    expect(undoDepth()).toBe(depth);
    expect(dim.keys).toBe(was);
    expect(lastLog()).toBe('fit 0.005 — select 3 keys or more on a lane');
  });
});

describe('applyFilter: one step, the written keys selected', () => {
  it("ONE undo step named 'fit 0.005', the lane as planned, the keys written selected, the log per lane", () => {
    const dim = E.kfTracks[0];
    const base = dim.keys;
    const sel = base.slice(2, 2050);
    selectKeys(sel);
    const want = ok(planFilter(sel, 'fit', 0.005)).lanes[0];
    const depth = undoDepth();
    expect(applyFilter(sel, 'fit', 0.005)).toBe(1);
    expect(undoDepth()).toBe(depth + 1);
    expect((undoTop() as { label?: string }).label).toBe('fit 0.005');
    expect(json(dim.keys)).toBe(json(want.keys));
    expect(dim.keys[0]).toBe(base[0]);                                           // outside: by reference, into the lane
    expect(dim.keys[dim.keys.length - 1]).toBe(base[base.length - 1]);
    // the selection moved to the span written — its end keys included — and nothing else
    const written = dim.keys.slice(want.result.i0, want.result.i0 + want.result.after);
    expect(new Set(selectedKeys())).toEqual(new Set(written));
    expect(kfUi.multi.has(base[0])).toBe(false);
    expect(lastLog()).toMatch(/^fit · DIM · 2,048 → \d+ keys · max error 0\.00\d\d \(at 20,000 samples\)$/);
  });

  it('nothing to change: no step, no selection moved, and the log says so', () => {
    const zig: KfPoint[] = [[0, 0, 'linear'], [1, 1, 'linear'], [2, 0, 'linear'], [3, 1, 'linear'], [4, 0]];
    E.kfTracks = [lane('zig', zig)];
    songDataFor('filter').kfTracks = E.kfTracks;
    const tr = E.kfTracks[0];
    const was = tr.keys;
    selectKeys(was.slice(0, 4));
    const depth = undoDepth();
    for (const mode of ['fit', 'thin'] as const) expect(applyFilter(was.slice(0, 4), mode, 0.005)).toBe(0);
    expect(undoDepth()).toBe(depth);
    expect(tr.keys).toBe(was);
    expect(new Set(selectedKeys())).toEqual(new Set(was.slice(0, 4)));
    expect(lastLog()).toBe('thin 0.005 · nothing changed — the selected stretch already plays as it would leave it');
  });

  it('undo gives back the lane as it was, redo the filtered lane', () => {
    const dim = E.kfTracks[0];
    const before = json(dim.keys);
    const sel = dim.keys.slice(2, 2050);
    selectKeys(sel);
    expect(applyFilter(sel, 'thin', 0.005)).toBe(1);
    const after = json(findTrack('dim')!.keys);
    expect(after).not.toBe(before);
    expect(undo()).toBe(true);
    expect(json(findTrack('dim')!.keys)).toBe(before);
    expect(selectedKeys()).toHaveLength(2048);                                  // the selection the step was taken with
    expect(redo()).toBe(true);
    expect(json(findTrack('dim')!.keys)).toBe(after);
  });

  it('an undo between the plan and APPLY: APPLY plans again and writes onto the lane as it is, never the plan shown', () => {
    const dim = E.kfTracks[0];
    selectKeys(dim.keys.slice(2, 2050));
    // an edit after the selection (its step records it): the key at 88 moved up
    pushUndo({ label: 'value' });
    dim.keys = dim.keys.map((k) => (k[0] === 88 ? [88, 0.9, 'easein'] as KfPoint : k));
    bumpKeyframes();
    const shown = ok(planFilter(selectedKeys(), 'fit', 0.005));                    // the body's plan: on the edited lane
    expect(shown.lanes[0].keys.some((k) => k[0] === 88 && k[1] === 0.9)).toBe(true);
    const old = selectedKeys();
    expect(undo()).toBe(true);                                                  // the edit taken back: the lane is copies
    const live = findTrack('dim')!;
    expect(shown.lanes[0].base).not.toBe(live.keys);
    // the plan shown would be refused as stale, and the keys the undo swapped out select nothing
    expect(writeLanes('stale', [{ id: 'dim', base: shown.lanes[0].base, keys: shown.lanes[0].keys }]).skipped).toEqual(['DIM']);
    expect(applyFilter(old, 'fit', 0.005)).toBe(0);
    // the selection came back with the undo, on the lane as it is: APPLY writes there
    const sel = selectedKeys();
    expect(sel).toHaveLength(2048);
    expect(sel.every((k) => live.keys.includes(k))).toBe(true);
    const outside = [live.keys[0], live.keys[1], live.keys[2050], live.keys[2051]];
    const depth = undoDepth();
    expect(applyFilter(sel, 'fit', 0.005)).toBe(1);
    expect(undoDepth()).toBe(depth + 1);
    const now = findTrack('dim')!.keys;
    expect(now[0]).toBe(outside[0]);
    expect(now[1]).toBe(outside[1]);
    expect(now[now.length - 2]).toBe(outside[2]);
    expect(now[now.length - 1]).toBe(outside[3]);
    expect(now[now.length - 2]).toEqual([88, 0.2, 'easein']);                    // the undone edit stays undone
  });

  it('an exact fit reads its error as 0 — never float noise; under 5e-5 is 0, the rest 4 decimals', () => {
    // a straight line of 50 keys: FIT keeps its two ends, and the error left is the float noise of the fit
    const str = Array.from({ length: 50 }, (_, i): KfPoint => (i < 49 ? [r3(i / 10), r3(i / 100), 'linear'] : [r3(i / 10), r3(i / 100)]));
    E.kfTracks = [lane('str', str)];
    songDataFor('filter').kfTracks = E.kfTracks;
    const keys = E.kfTracks[0].keys.slice();
    const p = ok(planFilter(keys, 'fit', 0.005));
    expect(p.after).toBe(2);
    expect(p.maxError).toBeLessThan(5e-5);
    expect(maxErrorText(p.maxError, false)).toBe('max error 0');
    selectKeys(keys);
    expect(applyFilter(keys, 'fit', 0.005)).toBe(1);
    expect(lastLog()).toBe('fit · STR · 50 → 2 keys · max error 0');
    // the rule itself
    expect(filterNumber(1.1e-16)).toBe('0');
    expect(filterNumber(3e-7)).toBe('0');
    expect(filterNumber(4.99e-5)).toBe('0');
    expect(filterNumber(5e-5)).toBe('0.0001');
    expect(filterNumber(1.2e-4)).toBe('0.0001');
    expect(filterNumber(0.0042)).toBe('0.0042');
    expect(filterNumber(0)).toBe('0');
    expect(filterNumber(Number.NaN)).toBe('0');
  });

  it('under a held gesture APPLY waits: no step, nothing written', () => {
    const dim = E.kfTracks[0];
    const was = dim.keys;
    const sel = was.slice(2, 2050);
    kfUi.drag = { key: was[0] } as unknown as typeof kfUi.drag;
    const depth = undoDepth();
    expect(applyFilter(sel, 'fit', 0.005)).toBe(0);
    expect(undoDepth()).toBe(depth);
    expect(dim.keys).toBe(was);
    expect(lastLog()).toMatch(/^fit 0\.005: not while the pointer holds a gesture/);
    kfUi.drag = null;
    expect(applyFilter(sel, 'fit', 0.005)).toBe(1);
  });
});
