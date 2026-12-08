/**
 * How the menus, the inspector and the canvas NAME the five interpolation modes — the label, the glyph and the 1–5 key
 * of each, in menu order (the registry's order, parameterEvaluation.MODE_REGISTRY). What a mode plays like lives in the
 * registry; this is only its face.
 *
 * A leaf: it imports parameterEvaluation (pure) and nothing else, and neither the baker (lightactBake*) nor kfGen
 * imports it. kfEdit — a module of the import cycle — reads MODE_UI at load to build INTERP_MODES, which is safe ONLY
 * because this module is outside the cycle and so always evaluated first. Keep it that way: no import of the engine,
 * a store or the app from here.
 */
import { bendTau, easeSlopes, type NamedMode } from './parameterEvaluation';

export type ModeLabel = 'Linear' | 'Smooth' | 'Stepped' | 'Ease In' | 'Ease Out';

/** The five modes as the menus show them, in menu order: the label, the glyph drawn on a segment and the key that sets it. */
export const MODE_UI: readonly { mode: NamedMode; label: ModeLabel; glyph: string; key: '1' | '2' | '3' | '4' | '5' }[] = Object.freeze([
  Object.freeze({ mode: 'linear', label: 'Linear', glyph: '╱', key: '1' }),
  Object.freeze({ mode: 'smooth', label: 'Smooth', glyph: '∿', key: '2' }),
  Object.freeze({ mode: 'stepped', label: 'Stepped', glyph: '⊓', key: '3' }),
  Object.freeze({ mode: 'easein', label: 'Ease In', glyph: '◜', key: '4' }),
  Object.freeze({ mode: 'easeout', label: 'Ease Out', glyph: '◝', key: '5' }),
] as const);

/** The glyph drawn on a bend's segment. */
const BEND_GLYPH = '⌒';
/** The glyph drawn on an EASE's segment (`ease:<s0>,<s1>`) [0.26.0]. */
const EASE_GLYPH = '⌇';

/**
 * The glyph of a segment's mode: a named mode its own, a valid bend ⌒, a well-formed ease ⌇, anything else '' — including
 * 'constructor', '__proto__' and the like, which the canvas's old object-literal table handed back as its prototype's members.
 */
export function glyphOfMode(mode: string | undefined): string {
  for (let i = 0; i < MODE_UI.length; i++) if (MODE_UI[i].mode === mode) return MODE_UI[i].glyph;
  if (!Number.isNaN(bendTau(mode))) return BEND_GLYPH;
  return easeSlopes(mode) ? EASE_GLYPH : '';
}

/** The modes a key can carry, as the MCP tools and their errors spell them out. */
export const MODE_LIST_TEXT = 'linear, smooth, stepped, easein, easeout, bend:<τ> or ease:<s0>,<s1>' as const;
