import { create } from 'zustand';
import { E, type SigNote } from './state';
import { bumpNotes, newNoteId, pushUndo, snSnap, totalBeats } from './notes';
import { useApp } from '@/store/app';
import { log } from '@/log/log';

interface NoteClipboard { songId: string; notes: SigNote[]; origin: number }
let clipboard: NoteClipboard | null = null;
export const useNoteClipboard = create<{ rev: number }>(() => ({ rev: 0 }));
const refresh = () => useNoteClipboard.setState((s) => ({ rev: s.rev + 1 }));
const cloneNote = (note: SigNote): SigNote => ({ ...note, ...(note.kf ? { kf: note.kf.map((point) => [...point]) } : {}) });

/** Selection belongs to the current song; stale IDs never become copied notes. */
export function selectedNoteIds(): string[] {
  const multi = E.notes.filter((note) => E.snMulti.has(note.id)).map((note) => note.id);
  if (multi.length) return multi;
  const selected = useApp.getState().snSel;
  return selected && E.notes.some((note) => note.id === selected) ? [selected] : [];
}

/** The detached pattern can be pasted into any song with the required lanes. */
export function noteClipboardCount(): number { return clipboard?.notes.length ?? 0; }
export function clearNoteClipboard(): void { clipboard = null; refresh(); }

/** Copying has no project side effects, and later source edits cannot alter the snapshot. */
export function copyNotes(ids: Iterable<string> = selectedNoteIds()): number {
  if (!E.songId) return 0;
  const wanted = new Set(ids);
  const notes = E.notes.filter((note) => wanted.has(note.id)).sort((a, b) => a.start - b.start);
  if (!notes.length) { log('warn', 'notes', 'Select a note or shift-drag to select several notes before copying.'); return 0; }
  clipboard = { songId: E.songId, notes: notes.map(cloneNote), origin: notes[0].start };
  refresh();
  log('info', 'notes', `copied ${notes.length} note${notes.length === 1 ? '' : 's'} · paste at the playhead with Ctrl/Cmd-V`);
  return notes.length;
}

/**
 * Paste a complete pattern at the locally snapped playhead. Relative beat
 * timing, lengths and lanes stay intact; occupied or out-of-song spans reject
 * the whole paste instead of moving, shortening or partially inserting notes.
 */
export function pasteNotesAt(atBeat: number): SigNote[] {
  if (!E.A || !clipboard || !Number.isFinite(atBeat) || atBeat < 0 || atBeat > totalBeats()) return [];
  const start = snSnap(atBeat), limit = totalBeats();
  const draft = clipboard.notes.map((note) => ({ ...cloneNote(note), start: start + note.start - clipboard!.origin, auto: false }));
  if (draft.some((note) => !Number.isInteger(note.lane) || !E.lanes[note.lane] || !Number.isFinite(note.start + note.dur) || note.dur <= 0 || note.start < -1e-8 || note.start + note.dur > limit + 1e-8)) {
    log('warn', 'notes', 'Notes do not fit here. Move the playhead earlier or choose a song range with room for the full selection.'); return [];
  }
  const overlap = (a: SigNote, b: SigNote) => a.lane === b.lane && a.start < b.start + b.dur - 1e-8 && a.start + a.dur > b.start + 1e-8;
  if (draft.some((note, i) => E.notes.some((other) => overlap(note, other)) || draft.slice(0, i).some((other) => overlap(note, other)))) {
    log('warn', 'notes', 'Notes overlap this paste location. Move the playhead to an empty span on the copied lanes.'); return [];
  }
  const used = new Set([...E.notes, ...clipboard.notes].map((note) => note.id));
  for (const note of draft) {
    const base = newNoteId(); let id = base, suffix = 1;
    while (used.has(id)) id = `${base}_${suffix++}`;
    used.add(id); note.id = id;
    // Remove only insignificant floating-point underflow at the song start.
    if (note.start < 0) note.start = 0;
  }
  pushUndo();
  E.notes.push(...draft);
  E.snMulti = new Set(draft.map((note) => note.id));
  useApp.getState().setSnSel(draft[0].id);
  useApp.getState().setSelLane('NOTE');
  const end = Math.max(...draft.map((note) => note.start + note.dur));
  if (start < E.snOff || end > E.snOff + limit / E.snZoom) {
    E.snZoom = Math.max(1, Math.min(E.snZoom, limit / ((end - start) * 1.15)));
    const visible = limit / E.snZoom;
    E.snOff = Math.max(0, Math.min(limit - visible, start - visible * 0.08));
  }
  bumpNotes();
  log('info', 'notes', `pasted ${draft.length} note${draft.length === 1 ? '' : 's'} at beat ${Number(start.toFixed(3))}`);
  return draft;
}
