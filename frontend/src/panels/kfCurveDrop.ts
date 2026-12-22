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
import { kfHit, kfUi, kfX2b, kfYToValue, selectedKeys } from '@/engine/drawKf';
import { onKeyGrid, snapToGrid } from '@/engine/kfSnap';
import { kfGridDiv } from '@/engine/kfView';
import { totalBeats } from '@/engine/notes';
import { constantForTrack } from '@/engine/parameterGroups';
import { planCurveDrop, type DropPlan } from '@/engine/curveDrop';
import { applyDropPlan, DROP_BEHAVIOR, planBake } from '@/engine/curveDropWrite';
import type { CurvePayload } from '@/engine/curveTypes';
import { behaviorKeys } from '@/engine/generator';
import { secondsToBeat } from '@/engine/tempoMap';
import { markDirty } from '@/engine/tick';
import { useApp } from '@/store/app';
import { log } from '@/log/log';
import { registerCurveDropTarget, type CurveDropMods } from '@/shell/curveDrag';

const r3 = (x: number) => Math.round(x * 1000) / 1000;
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
  if (p.kind === 'behavior') {
    const A = E.A;
    if (!A) return { trId: tr.id, plan: null, label: 'load a song first — a behaviour is baked from its analysis' };
    const span = sectionSpan(beat);
    if (!(span.to - span.from > 1e-6)) return { trId: tr.id, plan: null, label: 'no room to bake here' };
    const spec = DROP_BEHAVIOR(p.lane);
    const key = `${E.songId}|${p.lane}|${span.from}|${span.to}`;
    if (behaviorMemo?.key !== key) behaviorMemo = { key, keys: behaviorKeys(A, spec, span) };
    const keys = behaviorMemo.keys;
    if (!keys.length) return { trId: tr.id, plan: null, label: `${p.lane} has nothing to bake here` };
    const plan = planBake(tr, spec, span, keys);
    return { trId: tr.id, plan, label: plan.label };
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
