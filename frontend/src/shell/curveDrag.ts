/**
 * Dragging a CURVE LAB shape somewhere — a pointer-driven drag, not HTML5 drag and drop (the WebView's
 * native drag shows a browser image, knows nothing of Shift mid-drag and cannot draw a ghost into a
 * canvas). A tile calls `beginCurveDrag` on pointerdown:
 *  - under 4 px of movement it stays a click: `onClick` runs on release (a tile that keeps its own
 *    click handler passes none — the browser's click then does the picking, as it always did);
 *  - past 4 px it is a drag: a ghost follows the pointer (CurveDragGhost), the target under it is
 *    asked for a hint (and draws its preview), Shift re-plans the moment it is pressed or let go,
 *    and on release the target takes the drop. The ONE click the browser sends after that release is
 *    swallowed — a drop must never also pick the tile it started on (that would rewrite CURVE LAB's
 *    lane easing, or the selected note's curve).
 * Esc, a lost window focus, a cancelled pointer and a song switch cancel it.
 *
 * What the target shows is what the drop writes: while a drag is under way the target is asked again
 * whenever KEYFRAMES' lanes change (an undo, a key deleted — `useKeyframes`), and `refreshCurveDrag`
 * asks it again after anything else that moves what is under a still pointer (the KEYFRAMES wheel).
 *
 * Targets register themselves (`registerCurveDropTarget`); the one under the pointer is found with
 * `document.elementFromPoint` (the ghost lets the pointer through), or — where there is none, and in
 * tests — by the targets' own rectangles. `setCurveDropHitTest` replaces that lookup.
 */
import { create } from 'zustand';
import type { CurvePayload } from '@/engine/curveTypes';
import { useKeyframes } from '@/engine/keyframes';
import { onActiveSong } from '@/engine/state';

export interface CurveDropMods { shift: boolean; alt: boolean }

export interface CurveDropTarget {
  id: string;
  /** the element that takes drops (it and everything inside it) */
  el: () => Element | null;
  /** when two targets overlap, the higher one wins (then the one registered last) */
  priority?: number;
  /** what a drop here would do, in the user's words (and draw its preview); null = nothing to drop on here */
  hint: (p: CurvePayload, x: number, y: number, mods: CurveDropMods) => { label: string } | null;
  /** take the drop; true when something was done */
  drop: (p: CurvePayload, x: number, y: number, mods: CurveDropMods) => boolean;
  /** the pointer left (or the drag ended): take the preview down */
  leave: () => void;
}

export interface CurveDragState {
  /** what is being dragged (null: no drag) */
  payload: CurvePayload | null;
  /** the pointer, client px */
  x: number;
  y: number;
  /** the hovered target's hint */
  label: string | null;
  /** the hovered target's id */
  over: string | null;
}

/** Drives the ghost. */
export const useCurveDrag = create<CurveDragState>(() => ({ payload: null, x: 0, y: 0, label: null, over: null }));

/** Movement (px) under which a press is still a click. */
export const CURVE_DRAG_THRESHOLD = 4;

const targets: CurveDropTarget[] = [];

/** Register a drop target; returns its unregister. */
export function registerCurveDropTarget(t: CurveDropTarget): () => void {
  targets.push(t);
  return () => {
    const i = targets.indexOf(t);
    if (i >= 0) targets.splice(i, 1);
    if (drag?.hover === t) drag.hover = null;
  };
}

type HitTest = (x: number, y: number) => Element | null;
let hitTest: HitTest | null = null;
/** Replace how the element under the pointer is found (tests; null = the default). */
export function setCurveDropHitTest(fn: HitTest | null): void { hitTest = fn; }

/** The registered targets containing `el`, best first. */
function rank(list: CurveDropTarget[]): CurveDropTarget | null {
  let best: CurveDropTarget | null = null;
  // later registrations win ties: walk in order and let an equal priority replace
  for (const t of list) if (!best || (t.priority ?? 0) >= (best.priority ?? 0)) best = t;
  return best;
}

function targetAt(x: number, y: number): CurveDropTarget | null {
  const find = hitTest ?? (typeof document.elementFromPoint === 'function' ? (px: number, py: number) => document.elementFromPoint(px, py) : null);
  if (find) {
    const under = find(x, y);
    if (!under) return null;
    return rank(targets.filter((t) => { const el = t.el(); return !!el && (el === under || el.contains(under)); }));
  }
  return rank(targets.filter((t) => {
    const el = t.el();
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return x >= r.left && x < r.right && y >= r.top && y < r.bottom;
  }));
}

/** What a pointerdown handler has: a React pointer event or a DOM one. */
export interface PointerLike {
  button: number;
  clientX: number;
  clientY: number;
  pointerId?: number;
  currentTarget?: EventTarget | null;
}

interface Drag {
  payload: CurvePayload;
  pointerId: number | undefined;
  source: Element | null;
  x0: number;
  y0: number;
  x: number;
  y: number;
  mods: CurveDropMods;
  onClick?: () => void;
  active: boolean;
  hover: CurveDropTarget | null;
  /** lets go of KEYFRAMES' lanes (subscribed while the drag is under way) */
  unwatch: (() => void) | null;
}

let drag: Drag | null = null;
let songHooked = false;

/** Whether a drag is under way (past the click threshold). */
export function isCurveDragging(): boolean { return !!drag?.active; }

/**
 * Ask the target under the (still) pointer again — after something moved what is under it: the view
 * scrolled or zoomed, rows scrolled. Nothing without a drag under way.
 */
export function refreshCurveDrag(): void { update(); }

/** Start watching a press on a shape: a click below 4 px, a drag beyond. Only the left button. */
export function beginCurveDrag(payload: CurvePayload, e: PointerLike, opts: { onClick?: () => void } = {}): void {
  if (e.button !== 0) return;
  if (drag) endDrag(false);
  if (!songHooked) { songHooked = true; onActiveSong(() => { if (drag) cancelCurveDrag(); }); }
  const source = e.currentTarget instanceof Element ? e.currentTarget : null;
  drag = { payload, pointerId: e.pointerId, source, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, mods: { shift: false, alt: false }, onClick: opts.onClick, active: false, hover: null, unwatch: null };
  window.addEventListener('pointermove', onMove, true);
  window.addEventListener('pointerup', onUp, true);
  window.addEventListener('pointercancel', onCancel, true);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keyup', onKey, true);
  window.addEventListener('blur', onBlur);
}

/** Abandon the drag (nothing is dropped). */
export function cancelCurveDrag(): void {
  if (!drag) return;
  const wasActive = drag.active;
  endDrag(false);
  // the button may still be down: the click its release sends must not pick the tile either
  if (wasActive) armClickSwallow(true);
}

const samePointer = (e: PointerEvent) => !drag || drag.pointerId == null || (e as { pointerId?: number }).pointerId == null || e.pointerId === drag.pointerId;
const modsOf = (e: { shiftKey?: boolean; altKey?: boolean }): CurveDropMods => ({ shift: !!e.shiftKey, alt: !!e.altKey });

function onMove(e: PointerEvent): void {
  if (!drag || !samePointer(e)) return;
  drag.x = e.clientX; drag.y = e.clientY;
  drag.mods = modsOf(e);
  if (!drag.active) {
    if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < CURVE_DRAG_THRESHOLD) return;
    drag.active = true;
    // with the pointer captured, the release (and so the click) comes back to the tile — which is why it is swallowed
    try { (drag.source as HTMLElement | null)?.setPointerCapture?.(e.pointerId); } catch { /* synthetic, or already released */ }
    document.body.classList.add('cd-dragging');
    // the lanes change under a still pointer (an undo, a key deleted): the preview is planned again
    drag.unwatch = useKeyframes.subscribe(() => update());
  }
  update();
}

let updating = false;

/** Ask the target under the pointer what it would do (a new target first hears that the old one was left). */
function update(): void {
  // a hint that itself changes the lanes must not ask again from inside
  if (!drag?.active || updating) return;
  updating = true;
  try {
    const t = targetAt(drag.x, drag.y);
    if (t !== drag.hover) { const old = drag.hover; drag.hover = t; old?.leave(); }
    let label: string | null = null;
    try { label = t?.hint(drag.payload, drag.x, drag.y, drag.mods)?.label ?? null; } catch { label = null; }
    useCurveDrag.setState({ payload: drag.payload, x: drag.x, y: drag.y, label, over: t?.id ?? null });
  } finally { updating = false; }
}

function onUp(e: PointerEvent): void {
  if (!drag || !samePointer(e)) return;
  if (!drag.active) {
    const click = drag.onClick;
    endDrag(false);
    click?.();
    return;
  }
  drag.x = e.clientX; drag.y = e.clientY;
  drag.mods = modsOf(e);
  endDrag(true);
  armClickSwallow(false);
}

function onCancel(e: PointerEvent): void {
  if (!drag || !samePointer(e)) return;
  endDrag(false);
}

function onBlur(): void { cancelCurveDrag(); }

function onKey(e: KeyboardEvent): void {
  if (!drag?.active) return;
  if (e.type === 'keydown' && e.key === 'Escape') {
    e.stopPropagation(); e.preventDefault();
    cancelCurveDrag();
    return;
  }
  if (e.key === 'Shift' || e.key === 'Alt') {
    drag.mods = { shift: e.type === 'keydown' ? e.key === 'Shift' || drag.mods.shift : e.key === 'Shift' ? false : drag.mods.shift,
      alt: e.type === 'keydown' ? e.key === 'Alt' || drag.mods.alt : e.key === 'Alt' ? false : drag.mods.alt };
    update();
  }
}

/** Finish: drop on the target under the pointer (when asked), tell it it was left, take the ghost down. */
function endDrag(dropIt: boolean): void {
  const d = drag;
  if (!d) return;
  drag = null;
  window.removeEventListener('pointermove', onMove, true);
  window.removeEventListener('pointerup', onUp, true);
  window.removeEventListener('pointercancel', onCancel, true);
  window.removeEventListener('keydown', onKey, true);
  window.removeEventListener('keyup', onKey, true);
  window.removeEventListener('blur', onBlur);
  // before the drop: the drop itself changes the lanes
  d.unwatch?.(); d.unwatch = null;
  if (!d.active) return;
  document.body.classList.remove('cd-dragging');
  try { if (d.pointerId != null) (d.source as HTMLElement | null)?.releasePointerCapture?.(d.pointerId); } catch { /* already released */ }
  const t = dropIt ? targetAt(d.x, d.y) : null;
  if (t && t !== d.hover) { d.hover?.leave(); d.hover = t; }
  try { if (t) t.drop(d.payload, d.x, d.y, d.mods); } finally {
    d.hover?.leave();
    useCurveDrag.setState({ payload: null, label: null, over: null });
  }
}

let disarm: (() => void) | null = null;

/**
 * Swallow the next click: the one the browser sends for the release that ended a drag. Given back at
 * the next press (a click always has one) or, once the button is up, a moment after the release — a
 * release outside the window sends no click, and nothing later may be eaten in its place.
 */
function armClickSwallow(buttonStillDown: boolean): void {
  disarm?.();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const swallow = (ev: Event) => { ev.stopPropagation(); ev.preventDefault(); done(); };
  const released = () => { if (!timer) timer = setTimeout(done, 250); };
  const done = () => {
    window.removeEventListener('click', swallow, true);
    window.removeEventListener('pointerdown', done, true);
    window.removeEventListener('pointerup', released, true);
    if (timer) clearTimeout(timer);
    if (disarm === done) disarm = null;
  };
  window.addEventListener('click', swallow, true);
  window.addEventListener('pointerdown', done, true);
  if (buttonStillDown) window.addEventListener('pointerup', released, true);
  else released();
  disarm = done;
}
