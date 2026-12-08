/**
 * Cue types [0.59.0] — the eight departments every show has (CAMERA from 0.61.5), plus the show's own (BUMP 1, CO2,
 * FOLLOW SPOT …), each a lane
 * in CUE LANES, a chip in CUE SHEET and CUE CALLER, a choice on a cue's card.
 *
 * A leaf module (it imports the department colours and nothing else), so the drawers, the cue engine and the panels can
 * all read it without joining the engine's import cycles. The show's own types are stored in the project's settings
 * (`cueTypes`); App.tsx hands them here whenever they change, and whoever edits them calls setCustomCueTypes too.
 */
import { deptColor } from '@/theme/tokens';

export interface CueType { id: string; name: string; color: string }

/**
 * the departments every show has, in lane order: [id, NAME, colour]. CAMERA [0.61.5] — the live cameras, not the
 * screens' content (VIDEO) — comes last so the first seven keep CUE LANES keys 1–7 they had.
 */
export const BUILT_IN_DEPTS: [string, string, string][] = [
  ['video', 'VIDEO', '#7dd8ff'], ['lighting', 'LIGHTING', '#ffc94d'], ['audio', 'AUDIO', '#6ee7b7'], ['pyro', 'PYRO', '#ff5c33'],
  ['laser', 'LASER', '#b48cff'], ['stage', 'STAGE', '#ff8a3d'], ['general', 'GENERAL', '#a8aec0'], ['camera', 'CAMERA', '#ff6ad5'],
];

/** the colours offered for a new type, none a built-in department's */
export const CUE_TYPE_COLOURS = ['#ff4d8f', '#4dd0e1', '#c6f24e', '#f6a5ff', '#ffd9a0', '#5b8cff', '#ff7a7a', '#9be7c4', '#e0c3fc', '#ffb347'] as const;

export const CUE_TYPE_MAX = 12;
export const CUE_TYPE_NAME_MAX = 20;

let custom: CueType[] = [];

const isBuiltIn = (id: string) => BUILT_IN_DEPTS.some((d) => d[0] === id);

/** A stored list made safe: named, coloured, unique ids that are no built-in's; at most CUE_TYPE_MAX. */
export function normalizeCueTypes(list: unknown): CueType[] {
  if (!Array.isArray(list)) return [];
  const out: CueType[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const o = raw as Record<string, unknown>;
    const id = typeof o.id === 'string' ? o.id.trim() : '';
    const name = typeof o.name === 'string' ? o.name.trim().slice(0, CUE_TYPE_NAME_MAX) : '';
    const color = typeof o.color === 'string' && /^#[0-9a-f]{6}$/i.test(o.color) ? o.color.toLowerCase() : '';
    if (!id || !name || !color || isBuiltIn(id) || out.some((t) => t.id === id)) continue;
    out.push({ id, name, color });
    if (out.length >= CUE_TYPE_MAX) break;
  }
  return out;
}

/** The show's own cue types (from its settings). */
export function setCustomCueTypes(list: unknown): void {
  custom = normalizeCueTypes(list);
}

export function customCueTypes(): readonly CueType[] {
  return custom;
}

/** Every cue type of the show, in lane order: the departments, then the show's own — [id, NAME, colour]. */
export function allDepts(): [string, string, string][] {
  return custom.length ? [...BUILT_IN_DEPTS, ...custom.map((t): [string, string, string] => [t.id, t.name.toUpperCase(), t.color])] : BUILT_IN_DEPTS;
}

/** a cue type's colour: the department's, the show's own type's, GENERAL's for one the show no longer has */
export function deptColorOf(dept: string): string {
  return (deptColor as Record<string, string>)[dept] ?? custom.find((t) => t.id === dept)?.color ?? deptColor.general;
}

/** a cue type's NAME: the department's, the show's own type's, the id in capitals for one the show no longer has */
export function deptNameOf(dept: string): string {
  return BUILT_IN_DEPTS.find((d) => d[0] === dept)?.[1] ?? custom.find((t) => t.id === dept)?.name.toUpperCase() ?? dept.toUpperCase();
}

/** an id for a new type's name: its letters and digits, made unique among the types there are */
export function cueTypeId(name: string, taken: readonly string[]): string {
  const base = `x-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'type'}`;
  if (!taken.includes(base) && !isBuiltIn(base)) return base;
  for (let i = 2; ; i++) if (!taken.includes(`${base}-${i}`)) return `${base}-${i}`;
}
