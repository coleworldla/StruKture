/**
 * What a CURVE LAB drop writes: a behaviour planned over a span (a shape's plan is engine/curveDrop.ts), and the one writer
 * of every plan — the drop on a KEYFRAMES lane (panels/kfCurveDrop.ts), the KEY dialog's SHAPES (shell/KfShapes.tsx) and,
 * from 0.64.0, a model's apply_curve (engine/mcpCurveLab.ts), which was why it left the panel: the same keys, one undo
 * step, the same LOG line, whoever drops.
 */
import type { KfPoint, KfTrack } from './state';
import { kfUi, pruneKfSelection, selectKeys } from './drawKf';
import { bumpKeyframes, findTrack } from './keyframes';
import { pushUndo } from './notes';
import { constantForTrack, kfRows } from './parameterGroups';
import { planSpan, type DropPlan } from './curveDrop';
import { behaviorConfig, type BehaviorSpec } from './generator';
import { refuseLocked } from './kfGroups';
import { useApp } from '@/store/app';
import { log } from '@/log/log';

const fmtB = (b: number) => String(Math.round(b * 1000) / 1000);

/** A behaviour as a drop bakes it: as its lane is set in CURVE LAB, 0–1, normal detail. */
export const DROP_BEHAVIOR = (lane: string): BehaviorSpec => ({ lane, behavior: 'lane', easing: 'lane', min: 0, max: 1, detail: 0.01 });

/** A baked behaviour's `keys` (generator.ts behaviorKeys) over the span of one lane, as a drop's plan. */
export function planBake(tr: KfTrack, spec: BehaviorSpec, span: { from: number; to: number; name: string }, keys: readonly KfPoint[]): DropPlan {
  const label = `BAKE ${spec.lane} · ${behaviorConfig(spec).behavior.toUpperCase()} · ${span.name} (beats ${fmtB(span.from)}–${fmtB(span.to)}) into ${tr.name.trim() || 'this lane'}`;
  return planSpan(tr, span.from, span.to, () => keys.map((k) => [...k] as KfPoint), label, { constantOf: (id) => constantForTrack(id) });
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
 * The operator's key selection over a write that is not theirs [0.64.0]: a plan's lanes hold copies of the keys they keep,
 * so a selected key is found again by its beat and value, and one the write replaced is let go of.
 */
function carrySelection(lanes: readonly { was: readonly KfPoint[]; tr: KfTrack }[]): void {
  for (const { was, tr } of lanes) {
    const one = kfUi.keySel?.trId === tr.id ? kfUi.keySel.key ?? was[kfUi.keySel.i] : null;
    const picked = was.filter((k) => kfUi.multi.has(k));
    if (!one && !picked.length) continue;
    const now = new Map(tr.keys.map((k) => [`${k[0]}|${k[1]}`, k]));
    const again = (k: KfPoint) => now.get(`${k[0]}|${k[1]}`);
    for (const k of picked) { kfUi.multi.delete(k); const n = again(k); if (n) kfUi.multi.add(n); }
    const n = one ? again(one) : undefined;
    if (one) kfUi.keySel = n ? { trId: tr.id, i: tr.keys.indexOf(n), key: n } : null;
  }
}

/**
 * Write a plan: one undo step, the lanes' keys replaced by the plan's, the keys it wrote selected on
 * `laneId`'s lane (the one it was dropped on), a line in the log. A plan that changes nothing that plays
 * leaves no ⌘Z step (and writes nothing). Returns whether anything changed. `keepSelection` [0.64.0]: a write
 * that is not the operator's (MCP) — their lane and their selected keys stay, nothing is selected for them.
 */
export function applyDropPlan(plan: DropPlan, laneId: string = plan.edits[0]?.trId, o: { keepSelection?: boolean } = {}): boolean {
  const lanes = plan.edits.map((ed) => ({ tr: findTrack(ed.trId), keys: ed.keys })).filter((l): l is { tr: NonNullable<typeof l.tr>; keys: KfPoint[] } => !!l.tr);
  if (!lanes.length) return false;
  // a LOCKED KEYFRAMES group's lane takes no drop [0.49.0] (a LINKed partner of it neither: the plan is one edit)
  if (refuseLocked(lanes.map((l) => l.tr), plan.label)) return false;
  if (lanes.every(({ tr, keys }) => { const smooth = tr.smooth !== false; return asPlayed(tr.keys, smooth) === asPlayed(keys, smooth); })) {
    log('info', 'keyframes', `${plan.label} — already so, nothing changed`);
    return false;
  }
  pushUndo();
  const was = lanes.map(({ tr }) => ({ was: tr.keys, tr }));
  for (const { tr, keys } of lanes) tr.keys = keys;
  if (o.keepSelection) carrySelection(was);
  bumpKeyframes();
  if (o.keepSelection) pruneKfSelection();
  else {
    if (laneId) useApp.getState().setKfSel(laneId);
    // select only what a shown lane holds now — what pruneKfSelection would keep (a lane hidden by EXPAND or folded into a collapsed parameter shows none)
    const shown = new Set<KfPoint>();
    for (const row of kfRows()) if (row.kind === 'track') for (const k of row.track.keys) shown.add(k);
    selectKeys(plan.stamped.filter((k) => shown.has(k)));
  }
  const names = lanes.map(({ tr }) => tr.name.trim() || 'lane').join(', ');
  log('info', 'keyframes', `${plan.label} → ${names}`);
  return true;
}
