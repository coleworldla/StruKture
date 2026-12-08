/** Saved moves use pointer drags; releasing opens a cost review, never writes keys. */
import { create } from 'zustand';
import type { SavedMove } from '@/engine/reuseTypes';
import type { CostedMovePlan } from '@/engine/reuseLibraryActions';
import { onActiveSong } from '@/engine/state';
import { useKeyframes } from '@/engine/keyframes';
import { cancelCurveDrag, type PointerLike } from './curveDrag';

export interface MoveDropTarget {
  el: () => Element | null;
  prepare: (move: SavedMove, x: number, y: number, alt: boolean, trackMap?: Readonly<Record<string, string>>) => CostedMovePlan | { refused: string };
  leave: () => void;
}
export const useMoveDrag = create<{ move: SavedMove | null; x: number; y: number; label: string; pending: CostedMovePlan | null }>(() => ({ move: null, x: 0, y: 0, label: '', pending: null }));
const targets: MoveDropTarget[] = [];
let drag: { move: SavedMove; trackMap?: Readonly<Record<string, string>>; x0: number; y0: number; x: number; y: number; alt: boolean; pointerId?: number; source: Element | null; active: boolean; hover: MoveDropTarget | null; off: () => void } | null = null;
let hooked = false, updating = false;
export function registerMoveDropTarget(t: MoveDropTarget): () => void {
  targets.push(t);
  return () => { const i = targets.indexOf(t); if (i >= 0) targets.splice(i, 1); if (drag?.hover === t) { t.leave(); drag.hover = null; } };
}
export function isMoveDragging(): boolean { return !!drag?.active; }
function targetAt(x: number, y: number): MoveDropTarget | undefined {
  const under = typeof document.elementFromPoint === 'function' ? document.elementFromPoint(x, y) : undefined;
  return [...targets].reverse().find((t) => {
    const el = t.el(); if (!el) return false;
    if (under !== undefined) return !!under && (el === under || el.contains(under));
    const r = el.getBoundingClientRect(); return x >= r.left && x < r.right && y >= r.top && y < r.bottom;
  });
}
export function beginMoveDrag(move: SavedMove, e: PointerLike, trackMap?: Readonly<Record<string, string>>): void {
  if (e.button !== 0) return;
  cancelMoveDrag(); cancelCurveDrag();
  if (!hooked) { hooked = true; onActiveSong(() => { cancelMoveDrag(); useMoveDrag.setState({ pending: null }); }); }
  drag = { move, ...(trackMap && { trackMap: Object.freeze({ ...trackMap }) }), x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, alt: false, pointerId: e.pointerId, source: e.currentTarget instanceof Element ? e.currentTarget : null, active: false, hover: null, off: () => {} };
  window.addEventListener('pointermove', onMove, true); window.addEventListener('pointerup', onUp, true);
  window.addEventListener('pointercancel', onCancel, true); window.addEventListener('blur', onCancel);
  window.addEventListener('keydown', onKey, true); window.addEventListener('keyup', onKey, true);
}
export function refreshMoveDrag(): void {
  if (!drag?.active || updating) return;
  updating = true;
  try {
    const t = targetAt(drag.x, drag.y) ?? null;
    if (t !== drag.hover) { drag.hover?.leave(); drag.hover = t; }
    let label = 'Drop on an expanded KEYFRAMES lane';
    if (t) { const p = t.prepare(drag.move, drag.x, drag.y, drag.alt, drag.trackMap); label = 'refused' in p ? p.refused : `${p.plan.writes.length} lanes · ${p.cost.label} · release to review`; }
    useMoveDrag.setState({ move: drag.move, x: drag.x, y: drag.y, label });
  } finally { updating = false; }
}
const samePointer = (e: PointerEvent) => !drag || drag.pointerId == null || e.pointerId == null || e.pointerId === drag.pointerId;
function onMove(e: PointerEvent): void {
  if (!drag || !samePointer(e)) return;
  drag.x = e.clientX; drag.y = e.clientY; drag.alt = e.altKey;
  if (!drag.active) {
    if (Math.hypot(drag.x - drag.x0, drag.y - drag.y0) < 4) return;
    drag.active = true; useMoveDrag.setState({ pending: null });
    try { (drag.source as HTMLElement)?.setPointerCapture?.(e.pointerId); } catch { /* release may already have occurred */ }
    document.body.classList.add('cd-dragging'); drag.off = useKeyframes.subscribe(refreshMoveDrag);
  }
  refreshMoveDrag();
}
function onKey(e: KeyboardEvent): void {
  if (!drag?.active) return;
  if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); cancelMoveDrag(); }
  else if (e.key === 'Alt') { drag.alt = e.type === 'keydown'; refreshMoveDrag(); }
}
function onUp(e: PointerEvent): void {
  if (!drag || !samePointer(e)) return;
  const d = drag, t = d.active ? targetAt(e.clientX, e.clientY) : null;
  // Compute with the drag still alive, then clear the gesture before exposing APPLY.
  const p = t?.prepare(d.move, e.clientX, e.clientY, e.altKey, d.trackMap);
  cancelMoveDrag();
  if (p && !('refused' in p)) useMoveDrag.setState({ pending: p });
}
function onCancel(): void { cancelMoveDrag(); }
export function cancelMoveDrag(): void {
  const d = drag; if (!d) return; drag = null;
  window.removeEventListener('pointermove', onMove, true); window.removeEventListener('pointerup', onUp, true);
  window.removeEventListener('pointercancel', onCancel, true); window.removeEventListener('blur', onCancel);
  window.removeEventListener('keydown', onKey, true); window.removeEventListener('keyup', onKey, true);
  d.off(); d.hover?.leave(); document.body.classList.remove('cd-dragging');
  try { if (d.pointerId != null) (d.source as HTMLElement)?.releasePointerCapture?.(d.pointerId); } catch { /* no capture */ }
  useMoveDrag.setState({ move: null, label: '' });
  if (d.active) swallowReleaseClick();
}
let disarm: (() => void) | undefined;
function swallowReleaseClick(): void {
  disarm?.(); let timer: ReturnType<typeof setTimeout>;
  const clear = () => { window.removeEventListener('click', swallow, true); window.removeEventListener('pointerdown', clear, true); window.removeEventListener('pointerup', released, true); clearTimeout(timer); disarm = undefined; };
  const swallow = (e: Event) => { e.preventDefault(); e.stopPropagation(); clear(); };
  const released = () => { clearTimeout(timer); timer = setTimeout(clear, 250); };
  window.addEventListener('click', swallow, true); window.addEventListener('pointerdown', clear, true); window.addEventListener('pointerup', released, true);
  released(); disarm = clear;
}
