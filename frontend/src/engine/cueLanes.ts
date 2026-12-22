/**
 * CUE LANES [0.59.0] — the active song's cues as one lane a cue type: the eight departments, then the show's own types.
 * A lane has a key (1 … 9, 0): pressed while CUE LANES is in front, it drops a cue of that type where the song was heard
 * at that moment — a show is cued by tapping along. A cue can be dragged along its lane and given a length.
 */
import { E, type Cue } from './state';
import { addCue, bumpCues, cueRefusedForFiller, deptName, setCues } from './cues';
import { allDepts, cueTypeId, customCueTypes, CUE_TYPE_MAX, CUE_TYPE_NAME_MAX, CUE_TYPE_COLOURS, setCustomCueTypes, type CueType } from './cueTypes';
import { pushUndo, undoHolds, undoTop } from './notes';
import { useSettings } from '@/settings/settings';
import { log } from '@/log/log';
import { fmt } from '@/time/smpte';

/** the keys of the first ten lanes, in lane order */
export const LANE_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'] as const;
/** a length under this is no length: the cue is a moment again */
export const CUE_MIN_LEN = 0.05;

export interface CueLane { id: string; name: string; color: string; key: string; custom: boolean }

/** The show's lanes: every cue type in order, the first ten with a key. */
export function cueLanes(): CueLane[] {
  const own = new Set(customCueTypes().map((t) => t.id));
  return allDepts().map(([id, name, color], i) => ({ id, name, color, key: LANE_KEYS[i] ?? '', custom: own.has(id) }));
}

export function laneForKey(key: string): CueLane | undefined {
  return cueLanes().find((l) => l.key !== '' && l.key === key);
}

/** A lane's key, or a click on its button: a cue of that type at `t`. null when a filler is the active entry or no song is loaded. */
export function dropCueOnLane(dept: string, t: number): Cue | null {
  if (!E.A || cueRefusedForFiller()) return null;
  return addCue(t, { dept });
}

/** the cue being dragged: one undo step for the whole drag, taken when it first moves (`step`: by identity, null when none was taken) */
let editing: { id: string; was: { t: number; dur?: number }; step: object | null } | null = null;
/** a Ctrl+Z under the held pointer took the drag's step: the cue stays where the undo put it until the next drag [0.64.0] */
const undone = () => !!editing?.step && !undoHolds(editing.step);

/** A drag of a cue begins (it has moved): one undo step, whatever follows until endCueEdit. */
export function beginCueEdit(id: string): boolean {
  const c = E.cues.find((x) => x.id === id);
  if (!c || cueRefusedForFiller()) return false;
  const below = undoTop();
  pushUndo();
  const step = undoTop();
  editing = { id, was: { t: c.t, dur: c.dur }, step: step !== below ? step : null };
  return true;
}

/** While dragging: the cue's time, kept inside the song — and its length, the one it had when the drag began, inside what is left of it. */
export function moveCueTo(id: string, t: number): void {
  const c = E.cues.find((x) => x.id === id);
  const dur = E.A?.dur ?? 0;
  if (!c || !dur || undone()) return;
  c.t = Math.max(0, Math.min(dur, t));
  const len = editing?.id === id ? editing.was.dur : c.dur, left = dur - c.t;
  if (len != null) c.dur = len <= left ? len : left >= CUE_MIN_LEN ? left : undefined;
  bumpCues();
}

/** While dragging a cue's end: its length in seconds; under CUE_MIN_LEN it is a moment again. */
export function setCueLength(id: string, len: number): void {
  const c = E.cues.find((x) => x.id === id);
  const dur = E.A?.dur ?? 0;
  if (!c || !dur || undone()) return;
  const v = Math.max(0, Math.min(dur - c.t, len));
  c.dur = v >= CUE_MIN_LEN ? v : undefined;
  bumpCues();
}

/** The drag ended: the cues in order again, and one LOG line saying what moved. */
export function endCueEdit(): void {
  const e = editing, gone = undone();
  editing = null;
  if (!e || gone) return;
  const c = E.cues.find((x) => x.id === e.id);
  if (!c) return;
  setCues([...E.cues]);
  const moved = Math.abs(c.t - e.was.t) > 1e-6;
  const len = (c.dur ?? 0) !== (e.was.dur ?? 0);
  if (!moved && !len) return;
  log('info', 'cues', `"${c.name}" · ${deptName(c.dept)}${moved ? ` moved ${fmt(e.was.t)} → ${fmt(c.t)}` : ''}${len ? `${moved ? ',' : ''} ${c.dur ? `length ${c.dur.toFixed(2)} s` : 'no length'}` : ''}`);
}

/** Add a cue type to the show: its lane, its chip, its choice on a cue's card. Returns the type, or why not. */
export function addCueType(name: string, color?: string): CueType | string {
  const clean = name.trim().slice(0, CUE_TYPE_NAME_MAX);
  if (!clean) return 'Give the cue type a name.';
  const have = customCueTypes();
  if (have.length >= CUE_TYPE_MAX) return `A show takes ${CUE_TYPE_MAX} cue types of its own.`;
  if (allDepts().some(([, n]) => n === clean.toUpperCase())) return `${clean.toUpperCase()} is a cue type already.`;
  const t: CueType = { id: cueTypeId(clean, have.map((x) => x.id)), name: clean, color: color && /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : CUE_TYPE_COLOURS[have.length % CUE_TYPE_COLOURS.length] };
  const next = [...have, t];
  setCustomCueTypes(next);
  useSettings.getState().update('cueTypes', next, 'Cue types');
  log('info', 'cues', `cue type ${t.name.toUpperCase()} added${cueLanes().find((l) => l.id === t.id)?.key ? ` · key ${cueLanes().find((l) => l.id === t.id)!.key} drops its cues in CUE LANES` : ''}`);
  bumpCues();
  return t;
}

/** Take one of the show's own cue types away. Its cues stay — on a lane of their own, named by the type's id, until given another. */
export function removeCueType(id: string): void {
  const have = customCueTypes();
  const t = have.find((x) => x.id === id);
  if (!t) return;
  const next = have.filter((x) => x.id !== id);
  setCustomCueTypes(next);
  useSettings.getState().update('cueTypes', next, 'Cue types');
  log('info', 'cues', `cue type ${t.name.toUpperCase()} removed · its cues keep the type until you give them another`);
  bumpCues();
}

/** cue types that cues of the active song still carry though the show no longer has them (a type removed, a show's cues imported) */
export function orphanTypes(): string[] {
  const known = new Set(allDepts().map((d) => d[0]));
  return [...new Set(E.cues.map((c) => c.dept).filter((d) => !known.has(d)))];
}
