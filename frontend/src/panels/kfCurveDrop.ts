/**
 * KEYFRAMES as a place to drop CURVE LAB shapes. While a shape hovers a lane, what the drop would
 * write is planned (engine/curveDrop.ts) and drawn over the lane as a dashed ghost (drawKf's
 * `kfUi.dropPlan`); the ghost card says it in words. Letting go writes exactly that plan — one ⌘Z —
 * and selects what it wrote.
 *
 * A behaviour (the ⠿ over CURVE LAB's preview) is not a 0–1 shape: it is baked, the way GENERATOR ›
 * BEHAVIOR bakes it, over the SECTION under the drop (the whole song when there are no sections).
 */
import { useEffect, type RefObject } from 'react';
import { E, type KfPoint } from '@/engine/state';
import { kfHit, kfUi, kfX2b, kfYToValue, selectedKeys, selectKeys } from '@/engine/drawKf';
import { bumpKeyframes, findTrack } from '@/engine/keyframes';
import { onKeyGrid, snapToGrid } from '@/engine/kfSnap';
import { kfGridDiv } from '@/engine/kfView';
import { pushUndo, totalBeats } from '@/engine/notes';
import { constantForTrack, kfRows } from '@/engine/parameterGroups';
import { planCurveDrop, planSpan, type DropPlan } from '@/engine/curveDrop';
import type { CurvePayload } from '@/engine/curveTypes';
import { behaviorConfig, behaviorKeys, type BehaviorSpec } from '@/engine/generator';
import { secondsToBeat } from '@/engine/tempoMap';
import { markDirty } from '@/engine/tick';
import { useApp } from '@/store/app';
import { log } from '@/log/log';
import { refuseLocked } from '@/engine/kfGroups';
import { registerCurveDropTarget, type CurveDropMods } from '@/shell/curveDrag';

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const fmtB = (b: number) => String(r3(b));
/** How near the curve (px) a drop counts as ON it. */
const ON_CURVE_PX = 10;

/** What a drop at a point would do: the plan (null when it cannot land there) and, either way, what to tell the user. */
export interface KfAim { trId: string; plan: DropPlan | null; label: string }

/** A behaviour baked for one drag: the analysis curve is the whole song's, so it is not worked out again on every move. */
let behaviorMemo: { key: string; keys: KfPoint[] } | null = null;

/** The section under `beat` as a beat span (the whole song when there is none). */
function sectionSpan(beat: number): { from: number; to: number; name: string } {
  const A = E.A!;
  const tb = totalBeats();
  const sec = A.sections.find((s) => beat >= secondsToBeat(A, s.start) && beat < secondsToBeat(A, s.end));
  if (!sec) return { from: 0, to: r3(tb), name: 'the whole song' };
  return { from: r3(Math.max(0, secondsToBeat(A, sec.start))), to: r3(Math.min(tb, secondsToBeat(A, sec.end))), name: sec.name || 'this section' };
}

/**
 * The drop at client (x, y) over the KEYFRAMES canvas: the lane under it, the beat and height there,
 * planned. Null where there is no lane to drop on (the ruler, a parameter's header — a collapsed one
 * too: its lanes are read-only until it is opened).
 */
export function aimKfDrop(canvas: HTMLCanvasElement | null, p: CurvePayload, x: number, y: number, mods: CurveDropMods): KfAim | null {
  if (!canvas) return null;
  const r = canvas.getBoundingClientRect();
  const px = x - r.left, py = y - r.top;
  const hit = kfHit(px, py, canvas);
  if (!hit) return null;
  const tr = hit.tr;
  const beat = kfX2b(px, hit.g);
  const name = tr.name.trim() || 'this lane';
  if (p.kind === 'behavior') {
    const A = E.A;
    if (!A) return { trId: tr.id, plan: null, label: 'load a song first — a behaviour is baked from its analysis' };
    const span = sectionSpan(beat);
    if (!(span.to - span.from > 1e-6)) return { trId: tr.id, plan: null, label: 'no room to bake here' };
    const spec: BehaviorSpec = { lane: p.lane, behavior: 'lane', easing: 'lane', min: 0, max: 1, detail: 0.01 };
    const key = `${E.songId}|${p.lane}|${span.from}|${span.to}`;
    if (behaviorMemo?.key !== key) behaviorMemo = { key, keys: behaviorKeys(A, spec, span) };
    const keys = behaviorMemo.keys;
    if (!keys.length) return { trId: tr.id, plan: null, label: `${p.lane} has nothing to bake here` };
    const bc = behaviorConfig(spec);
    const label = `BAKE ${p.lane} · ${bc.behavior.toUpperCase()} · ${span.name} (beats ${fmtB(span.from)}–${fmtB(span.to)}) into ${name}`;
    return { trId: tr.id, plan: planSpan(tr, span.from, span.to, () => keys.map((k) => [...k] as KfPoint), label, { constantOf: (id) => constantForTrack(id) }), label };
  }
  const plan = planCurveDrop(E.kfTracks, p, {
    trId: tr.id,
    beat,
    value: kfYToValue(py, hit.y0, hit.rowH),
    valueTol: ON_CURVE_PX / Math.max(1, hit.rowH - 12),
    shift: mods.shift,
  }, {
    totalBeats: totalBeats(),
    // the GRID line with SNAP (no SNAP TO target: a drop lands where the grid says), Alt places a stamp off the grid,
    // as Alt does for a dragged note
    snap: (b) => (useApp.getState().kfSnap && !mods.alt ? snapToGrid(E.A, b, kfGridDiv(), totalBeats()) : onKeyGrid(b, totalBeats())),
    selection: selectedKeys(),
    constantOf: (id) => constantForTrack(id),
  });
  if (plan) return { trId: tr.id, plan, label: plan.label };
  return { trId: tr.id, plan: null, label: 'a hit or a shape has no start and end to follow across the selection — hold Shift to stamp it instead' };
}

function showPlan(plan: DropPlan | null): void {
  if (!plan && !kfUi.dropPlan) return;
  kfUi.dropPlan = plan ? { edits: plan.edits, label: plan.label, span: plan.span } : null;
  markDirty();
}

/**
 * A lane's keys as they play: a key with no mode written (not the last) plays the lane default — the
 * planner writes that default out, which is no change.
 */
function asPlayed(keys: readonly KfPoint[], smooth: boolean): string {
  const dflt = smooth ? 'smooth' : 'linear';
  return JSON.stringify(keys.map((k, i) => (i + 1 < keys.length && !k[2] ? [k[0], k[1], dflt] : k)));
}

/**
 * Write a plan: one undo step, the lanes' keys replaced by the plan's, the keys it wrote selected on
 * `laneId`'s lane (the one it was dropped on), a line in the log. A plan that changes nothing that plays
 * leaves no ⌘Z step (and writes nothing). Returns whether anything changed.
 */
export function applyDropPlan(plan: DropPlan, laneId: string = plan.edits[0]?.trId): boolean {
  const lanes = plan.edits.map((ed) => ({ tr: findTrack(ed.trId), keys: ed.keys })).filter((l): l is { tr: NonNullable<typeof l.tr>; keys: KfPoint[] } => !!l.tr);
  if (!lanes.length) return false;
  // a LOCKED KEYFRAMES group's lane takes no drop [0.49.0] (a LINKed partner of it neither: the plan is one edit)
  if (refuseLocked(lanes.map((l) => l.tr), plan.label)) return false;
  if (lanes.every(({ tr, keys }) => { const smooth = tr.smooth !== false; return asPlayed(tr.keys, smooth) === asPlayed(keys, smooth); })) {
    log('info', 'keyframes', `${plan.label} — already so, nothing changed`);
    return false;
  }
  pushUndo();
  for (const { tr, keys } of lanes) tr.keys = keys;
  bumpKeyframes();
  if (laneId) useApp.getState().setKfSel(laneId);
  // select only what a shown lane holds now — what pruneKfSelection would keep (a lane hidden by EXPAND or folded into a collapsed parameter shows none)
  const shown = new Set<KfPoint>();
  for (const row of kfRows()) if (row.kind === 'track') for (const k of row.track.keys) shown.add(k);
  selectKeys(plan.stamped.filter((k) => shown.has(k)));
  const names = lanes.map(({ tr }) => tr.name.trim() || 'lane').join(', ');
  log('info', 'keyframes', `${plan.label} → ${names}`);
  return true;
}

/**
 * Make the KEYFRAMES canvas a drop target for CURVE LAB shapes (the KEYFRAMES panel calls this with
 * its canvas).
 */
export function useKfCurveDropTarget(canvasRef: RefObject<HTMLCanvasElement | null>): void {
  useEffect(() => {
    const off = registerCurveDropTarget({
      id: 'keyframes',
      el: () => canvasRef.current,
      priority: 1,
      hint: (p, x, y, mods) => {
        const aim = aimKfDrop(canvasRef.current, p, x, y, mods);
        showPlan(aim?.plan ?? null);
        return aim ? { label: aim.label } : null;
      },
      drop: (p, x, y, mods) => {
        const aim = aimKfDrop(canvasRef.current, p, x, y, mods);
        showPlan(null);
        behaviorMemo = null;
        if (!aim) return false;
        if (!aim.plan) { log('warn', 'keyframes', aim.label); return false; }
        return applyDropPlan(aim.plan, aim.trId);
      },
      leave: () => { showPlan(null); behaviorMemo = null; },
    });
    return () => { off(); showPlan(null); };
  }, [canvasRef]);
}
