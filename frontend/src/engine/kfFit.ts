/**
 * FIT & FILTER [0.25.0] — the KEY dialog's 'Filter…' (shell/KfFitBody.tsx) on the pure engine (kfGen/fit.ts): which
 * lanes a selection filters, the plan the body shows (its readout and ghost), and APPLY as ONE undo step.
 *
 *  - A lane is filtered when it holds 3 or more of the selected keys; a lane holding 1 or 2 is left alone. The splice
 *    runs by INDEX, from the lane's first selected key (i0) to its last (i1): every key between goes into the fit,
 *    selected or not. fitSpan / thinSpan / decimateSpan widen those ends over the cut unit touching them (a 0.001 cut, a
 *    key-on-key stack — kept whole and verbatim) and hand back the span's new keys with its two end keys BY REFERENCE,
 *    so the lane outside plays bit for bit as it did. The lane afterwards is its keys before the span, the span's new
 *    keys, and its keys after the span — all by reference outside.
 *  - FIT works per lane: a LINKed parameter's components are fitted each on its own, so they may stop sharing key beats
 *    (the body says so). Nothing is widened across lanes.
 *  - The error is MEASURED (FitResult.maxError: every 1e-3 beat and every key — over 20 beats or more, at the capped
 *    samples, FitResult.boundCapped), never claimed.
 *  - APPLY re-plans from the lanes as they are NOW (an edit or an undo since the plan changed them: the plan the body
 *    showed is never written), writes through writeLanes (one step; none when every lane plays the same) and then
 *    selects the keys it wrote — a range and a key selection never exist together, and FILTER's source is a selection.
 *
 * Impure, imported only by shell/ and panels/ (never by a module of the engine's import cycle): it reads the engine at
 * call time only — nothing at load.
 */
import { E, type KfPoint, type KfTrack } from './state';
import { writeLanes } from './keyframes';
import { selectWrittenKeys } from './drawKf';
import { kfGestureHeld } from './kfView';
import { decimateSpan, fitSpan, thinSpan, type FitResult } from './kfGen/fit';
import { playsSame } from './kfGen/span';
import { log } from '@/log/log';

export type FilterMode = 'fit' | 'thin' | 'decimate';

/** One planned lane: `base` the keys array it was planned from (the lane's own), `keys` the lane as APPLY would leave it. */
export interface FilterPlan { lanes: { tr: KfTrack; base: readonly KfPoint[]; result: FitResult; keys: KfPoint[] }[]; before: number; after: number; maxError: number }

/** A lane holds at least this many selected keys to be filtered. */
export const FILTER_MIN_KEYS = 3;
/** planFilter's refusal when no lane holds FILTER_MIN_KEYS selected keys (the keys went, or they are spread thin). */
export const FILTER_REFUSED = 'select 3 keys or more on a lane';

/** A lane a selection filters: the index of its first and last selected key, and how many of its keys are selected. */
export interface FilterLane { tr: KfTrack; i0: number; i1: number; count: number }

/**
 * The lanes `keys` filters, in the song's lane order: those holding FILTER_MIN_KEYS or more of them (by identity — a
 * key an undo swapped for a copy is not one of them), with the index of the first and last. One pass over each lane's
 * keys: O(the song's keys), never an indexOf per selected key (a Ctrl-A of a 200k-key lane).
 */
export function filterLanes(keys: readonly KfPoint[]): FilterLane[] {
  const out: FilterLane[] = [];
  if (keys.length < FILTER_MIN_KEYS) return out;
  const want = new Set(keys);
  for (const tr of E.kfTracks) {
    const ks = tr.keys;
    let i0 = -1, i1 = -1, count = 0;
    for (let i = 0; i < ks.length; i++) {
      if (!want.has(ks[i])) continue;
      if (i0 < 0) i0 = i;
      i1 = i;
      count++;
    }
    if (count >= FILTER_MIN_KEYS) out.push({ tr, i0, i1, count });
  }
  return out;
}

/** What an APPLY is called — its undo step and the first word of its log: 'fit 0.005', 'thin 0.005', 'decimate to 40'. */
export function filterLabel(mode: FilterMode, arg: number): string {
  return mode === 'decimate' ? `decimate to ${decimateKeys(arg)}` : `${mode} ${arg}`;
}

/** DECIMATE's key budget as decimateSpan reads it: a whole number, 2 at least. */
const decimateKeys = (arg: number) => Math.max(2, Math.floor(Number.isFinite(arg) ? arg : 2));

/**
 * The plan of a FILTER over `keys`: per lane holding 3 or more of them, FIT CURVE (fitSpan at the tolerance `arg`), THIN
 * (thinSpan at `arg`) or DECIMATE (decimateSpan to at most `arg` keys) over its first to its last selected key, and the
 * lane as it would be — `base.slice(0, i0)`, the span's new keys, `base.slice(i1 + 1)` (i0 / i1 the result's, widened
 * over edge cuts), every key outside by reference. Totals: keys before and after, and the largest measured error. Each
 * lane is planned on its own. Refused (FILTER_REFUSED) when no lane holds 3 of the keys, or for a tolerance that is no
 * positive number. Changes nothing.
 */
export function planFilter(keys: readonly KfPoint[], mode: FilterMode, arg: number): FilterPlan | { refused: string } {
  if (mode !== 'decimate' && !(arg > 0 && Number.isFinite(arg))) return { refused: `the tolerance must be a number above 0, not ${arg}` };
  const lanes = filterLanes(keys);
  if (!lanes.length) return { refused: FILTER_REFUSED };
  const plan: FilterPlan = { lanes: [], before: 0, after: 0, maxError: 0 };
  for (const { tr, i0, i1 } of lanes) {
    const base = tr.keys;
    const lane = { keys: base, smooth: tr.smooth !== false };
    const result = mode === 'fit' ? fitSpan(lane, i0, i1, arg)
      : mode === 'thin' ? thinSpan(lane, i0, i1, arg)
        : decimateSpan(lane, i0, i1, decimateKeys(arg));
    // (concat, never a spread: a 200k-key lane is no argument list)
    const after = base.slice(0, result.i0).concat(result.keys, base.slice(result.i1 + 1));
    plan.lanes.push({ tr, base, result, keys: after });
    plan.before += result.before;
    plan.after += result.after;
    plan.maxError = Math.max(plan.maxError, result.maxError);
  }
  return plan;
}

const laneName = (tr: KfTrack) => tr.name.trim() || '(unnamed)';
const count = (n: number) => n.toLocaleString('en-US');

/**
 * An error or a tolerance as the readout and the log write it: 4 decimals, as the spec shows (0.0042) — and anything that
 * would read 0.0000 (under 5e-5: the float noise of an exact fit, 1.1e-16) as a plain 0, never in powers of ten.
 */
export function filterNumber(e: number): string {
  if (!(e >= 5e-5)) return '0';
  return e.toFixed(4);
}

/** 'max error 0.0042' — ' (at 20,000 samples)' when the span was 20 beats or more and the bound is the capped one. */
export function maxErrorText(e: number, capped: boolean): string {
  return `max error ${filterNumber(e)}${capped ? ' (at 20,000 samples)' : ''}`;
}

/** One lane's log: 'fit · DIMMER · 2,048 → 37 keys · max error 0.0042' (DECIMATE adds the tolerance it reached). */
function laneLog(mode: FilterMode, l: FilterPlan['lanes'][number]): string {
  const r = l.result;
  const reached = mode === 'decimate' ? ` · tolerance ${filterNumber(r.tol)}` : '';
  return `${mode} · ${laneName(l.tr)} · ${count(r.before)} → ${count(r.after)} keys · ${maxErrorText(r.maxError, r.boundCapped)}${reached}`;
}

/**
 * APPLY a FILTER: planned again from the lanes as they are now (never the plan the body showed — an edit or an undo
 * since would be written over), and written as ONE undo step named filterLabel ('fit 0.005' | 'thin 0.005' |
 * 'decimate to 40') through writeLanes. Only the lanes that play differently are written; with none, no step is taken
 * and the log says so. Then the keys written — each written lane's new span, its end keys included — are selected
 * (selectWrittenKeys: a written key on a lane EXPAND hides is not selected unseen). Refused under a held KEYFRAMES
 * gesture (a drag, a marquee, a stroke…), as every edit key is, and when no lane holds 3 of the keys. Returns the lanes
 * written.
 */
export function applyFilter(keys: readonly KfPoint[], mode: FilterMode, arg: number): number {
  const label = filterLabel(mode, arg);
  if (kfGestureHeld()) {
    log('info', 'keyframes', `${label}: not while the pointer holds a gesture — let go first (Ctrl+Z takes the gesture back)`);
    return 0;
  }
  const plan = planFilter(keys, mode, arg);
  if ('refused' in plan) {
    log('warn', 'keyframes', `${label} — ${plan.refused}`);
    return 0;
  }
  const writes = plan.lanes.filter((l) => !playsSame(l.base, l.keys, l.tr.smooth !== false));
  if (!writes.length) {
    log('info', 'keyframes', `${label} · nothing changed — the selected stretch already plays as it would leave it`);
    return 0;
  }
  const r = writeLanes(label, writes.map((l) => ({ id: l.tr.id, base: l.base, keys: l.keys })), { log: writes.map((l) => laneLog(mode, l)).join('; ') });
  if (!r.changed) return 0;
  // the written span of each lane written (writeLanes assigned the planned array itself: its span keys are the lane's)
  const written: KfPoint[] = [];
  for (const l of writes) if (l.tr.keys === l.keys) for (const k of l.result.keys) written.push(k);
  selectWrittenKeys(written);
  return r.changed;
}
