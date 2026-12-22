/**
 * CUE OUT's MIDI notes [0.64.0] — which note a cue type plays. A lighting desk keeps one sequence a cue type (TO GRANDMA3
 * builds them so), and one note fires a sequence's next cue: so one note a TYPE, not one a cue. The first note is the
 * first type's (VIDEO), and each type after it, in lane order — the show's own after the eight departments — is one
 * note up. A type past note 127 has none.
 *
 * A leaf (the cue types and the note names, nothing else): Settings shows the map, cueOut.ts plays it, one rule.
 */
import { allDepts } from './cueTypes';
import { noteName } from './noteName';

export const CUE_MIDI_CH_DEFAULT = 1;
export const CUE_MIDI_NOTE_DEFAULT = 36;

/** a stored channel made safe: a whole number 1–16, else the default */
export function cueMidiCh(v: unknown): number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 16 ? v : CUE_MIDI_CH_DEFAULT;
}
/** a stored first note made safe: a whole number 0–127, else the default */
export function cueMidiNote(v: unknown): number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 127 ? v : CUE_MIDI_NOTE_DEFAULT;
}

/** Every cue type of the show in lane order with the note it plays; null = past note 127, it plays none. */
export function cueNotes(S: { cueMidiNote: number }): { id: string; name: string; note: number | null }[] {
  const first = cueMidiNote(S.cueMidiNote);
  return allDepts().map(([id, name], k) => ({ id, name, note: first + k <= 127 ? first + k : null }));
}

/** The note a cue's type plays: null past note 127, and for a type the show no longer has. */
export function cueNoteOf(dept: string, S: { cueMidiNote: number }): number | null {
  return cueNotes(S).find((t) => t.id === dept)?.note ?? null;
}

/** The map as Settings shows and copies it, one line a type: 'LIGHTING  note 37 (C#1) · channel 1'. */
export function cueMidiMapText(S: { cueMidiCh: number; cueMidiNote: number }): string {
  const notes = cueNotes(S), w = Math.max(...notes.map((t) => t.name.length));
  return notes.map((t) => `${t.name.padEnd(w)}  ${t.note === null ? 'no note — past 127' : `note ${t.note} (${noteName(t.note)}) · channel ${cueMidiCh(S.cueMidiCh)}`}`).join('\n');
}
