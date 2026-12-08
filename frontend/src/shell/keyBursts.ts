/**
 * The key runs under way — a burst of arrow nudges, a burst of Ctrl+↑ / Ctrl+↓ bends: one undo step per run, every
 * press laid from where the run began. Undo and redo end a run (editCommands.ts): after Ctrl+Z the next press takes a
 * new step and moves from where the undo left the keys, never from a start the undo took away. A run is also over
 * once another step is on top of its own (a cue, a drag, anything that took a step in between): `step` is the run's
 * step by identity (notes.undoTop() right after its push), so a run back where it began gives back that step and no
 * other. Types only are imported: nothing here reaches the engine at load.
 */
import type { KfPoint } from '@/engine/state';
import type { BendStart, KeyOrder, KeyStart } from '@/engine/kfEdit';

/**
 * A run's GRID lay (SNAP on, no Alt — shell/useKeyboard.ts's gridLay), read once per division from the run's starts and
 * nothing else: `ref` is the grid line nearest the run's earliest key, exact (8⅓, where a key on it is stored as
 * 8.333) — the earliest key always, whatever sits on a line, so every run of a block is laid from the same key. Every
 * press moves the whole run by the difference of two stored lines from there (gridPlaced). Nothing is kept from one run
 * to the next: a key steps the same way however it got where it is.
 */
export interface GridLay { div: number; ref: number }

/**
 * A burst of arrow presses on the same selection along one axis (auto-repeat, or taps close together). What it moves
 * (the LINKed keys included), where they started, the lanes' order and how far it has gone in time are taken when the
 * run begins: every press is laid from there. `grid` is the run's GRID lay once a press has needed it (null: the run
 * has no key).
 */
export interface NudgeBurst { at: number; sel: Set<KfPoint>; axis: 'time' | 'value'; moving: KfPoint[]; starts: KeyStart[]; order: KeyOrder; total: number; step: object | null; grid?: GridLay | null }

/**
 * A burst of Ctrl+↑ / Ctrl+↓ bends on the same selection (auto-repeat, or taps within 600 ms): the segments it bends,
 * each with the curvature and mode it had when the burst began (kfEdit.bendStartsFor), and how far it has gone in all —
 * every press is laid from those starts, so ↑ ↑ ↑ ↓ ↓ ↓ comes back exactly where it began, a mode never spelled out
 * left unspelled. `total` never runs past where the last segment that can still move stops, so the first press back
 * after a full bend bends back at once.
 */
export interface BendBurst { at: number; sel: Set<KfPoint>; starts: BendStart[]; total: number; step: object | null }

export const keyBursts: { nudge: NudgeBurst | null; bend: BendBurst | null } = { nudge: null, bend: null };

/** End every run: the next press starts a new one (a new undo step, laid from where the keys are now). */
export function endKeyBursts(): void {
  keyBursts.nudge = null;
  keyBursts.bend = null;
}
