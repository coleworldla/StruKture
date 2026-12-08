/**
 * Lane operations for SIGNAL NOTES: move, delete, clear, plus the lane menu's
 * MIDI items. Lanes are project-wide; notes are per song. Every operation that
 * renumbers lanes therefore renumbers the notes of every song (`remapLaneNotes`),
 * the `lane:<i>` MIDI bindings, the lane shown alone and the learn target — and
 * is one undo step that restores the other songs' notes too.
 */
import { E, setNotes } from './state';
import { bumpNotes, pushUndo, remapLaneNotes } from './notes';
import { midiBind, midiLearn, midiUnbind, setMidiMap, useMidi } from './midi';
import { useApp } from '@/store/app';
import { log } from '@/log/log';

/** Apply `map[old] = new` (−1 = gone) everywhere a lane index lives. Returns the notes dropped. */
function remapLanes(map: number[]): number {
  const dropped = remapLaneNotes(map);
  // MIDI: the pad / knob bound to a lane follows it
  const cur = useMidi.getState().map;
  const next: typeof cur = {};
  let changed = false;
  for (const [k, v] of Object.entries(cur)) {
    if (!k.startsWith('lane:')) { next[k] = v; continue; }
    const j = map[+k.slice(5)];
    if (j == null) { next[k] = v; continue; }   // a binding to a lane that no longer existed: untouched
    if (j >= 0) next[`lane:${j}`] = v;
    if (j !== +k.slice(5)) changed = true;
  }
  if (changed) setMidiMap(next);
  if (E.snSolo != null) E.snSolo = (map[E.snSolo] ?? -1) >= 0 ? map[E.snSolo] : null;
  const app = useApp.getState();
  if (app.laneDragOver != null) app.setLaneDragOver(null);
  if (app.midiLearn && app.midiLearn.startsWith('lane:')) {
    const j = map[+app.midiLearn.slice(5)];
    app.setMidiLearn(j != null && j >= 0 ? `lane:${j}` : null);
  }
  return dropped;
}

export function moveLane(i: number, dir: number): void {
  moveLaneTo(i, i + dir);
}

/** Drag / ▲ ▼ / menu: put lane `from` at index `to`, everything in between shifts. */
export function moveLaneTo(from: number, to: number): void {
  const L = E.lanes.length;
  if (from === to || from < 0 || to < 0 || from >= L || to >= L) return;
  pushUndo({ allSongs: true });
  const order = E.lanes.map((_, i) => i);
  order.splice(to, 0, order.splice(from, 1)[0]);
  const newLanes = order.map((i) => E.lanes[i]);
  E.lanes.length = 0;
  E.lanes.push(...newLanes);
  const map: number[] = new Array(L);
  order.forEach((oldI, newI) => { map[oldI] = newI; });
  remapLanes(map);
  bumpNotes();
}

/** Lane menu › Delete lane: the lane and its notes in every song go; the last lane stays. */
export function deleteLane(i: number): boolean {
  const lane = E.lanes[i];
  if (!lane) return false;
  if (E.lanes.length <= 1) { log('warn', 'notes', 'the last lane stays — add another before deleting this one'); return false; }
  pushUndo({ allSongs: true });
  const map = E.lanes.map((_, j) => (j < i ? j : j === i ? -1 : j - 1));
  E.lanes.splice(i, 1);
  const dropped = remapLanes(map);
  bumpNotes();
  log('info', 'notes', `lane "${lane.name}" deleted${dropped ? ` with ${dropped} note${dropped === 1 ? '' : 's'} across the set` : ''} · Ctrl-Z restores it`);
  return true;
}

/** Lane menu › Clear: this song's notes on the lane. Returns how many went. */
export function clearLaneNotes(i: number): number {
  const before = E.notes.length;
  if (!E.notes.some((n) => n.lane === i)) return 0;
  pushUndo();
  setNotes(E.notes.filter((n) => n.lane !== i));
  for (const n of [...E.snMulti]) if (!E.notes.some((x) => x.id === n)) E.snMulti.delete(n);
  bumpNotes();
  const n = before - E.notes.length;
  log('info', 'notes', `cleared ${n} note${n === 1 ? '' : 's'} on ${E.lanes[i]?.name ?? `lane ${i}`}`);
  return n;
}

/** The MIDI state of a lane for the menu: 'CC74·1' / 'N36·10' when bound, '' otherwise, and whether learn is armed. */
export function laneMidi(i: number): { bound: string; learning: boolean } {
  const t = `lane:${i}`;
  return { bound: midiBind(t), learning: useApp.getState().midiLearn === t };
}

export function laneMidiLearn(i: number): void { midiLearn(`lane:${i}`); }
export function laneMidiUnbind(i: number): boolean { return midiUnbind(`lane:${i}`); }
