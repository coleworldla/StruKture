import type { DragEvent } from 'react';
import { useApp } from '@/store/app';

/*
 * Reordering SET LIST by dragging a row [0.64.2]. The list itself follows the drag, not each row: a dragleave comes at
 * every step from one part of a row to the next, and rows that each switched their line off on it flickered.
 */
const ROW_DRAG = 'song/idx';

/** The row a drag starts from (a song's, or a filler's). */
export function startRowDrag(e: DragEvent, i: number): void {
  e.dataTransfer.setData(ROW_DRAG, String(i));
  e.dataTransfer.effectAllowed = 'move';
}

/** The place between the rows at `y`: 0 is above the first, the number of rows is under the last. */
function placeAt(list: Element, y: number): number {
  const rows = [...list.children].filter((el) => el.classList.contains('song'));
  const i = rows.findIndex((el) => { const r = el.getBoundingClientRect(); return y < r.top + r.height / 2; });
  return i < 0 ? rows.length : i;
}

const setPlace = (place: number | null): void => {
  const app = useApp.getState();
  if (app.songDragOver !== place) app.setSongDragOver(place);
};

const take = (e: DragEvent): void => {
  if (!e.dataTransfer.types.includes(ROW_DRAG)) return;
  e.preventDefault();
  setPlace(placeAt(e.currentTarget, e.clientY));
};

/** What the list of rows listens to. A file from the desktop carries no row: it is left to the drawer. */
export const rowDragHandlers = {
  // the browser asks at every part of a row it enters, before any dragover: unanswered, the cursor says "not allowed"
  // for a moment, and a row let go right then is not dropped
  onDragEnter: take,
  onDragOver: take,
  onDragLeave: (e: DragEvent) => { if (!staysIn(e)) setPlace(null); },
  // let go where nothing takes it, or Esc
  onDragEnd: () => setPlace(null),
  onDrop: (e: DragEvent) => {
    if (!e.dataTransfer.types.includes(ROW_DRAG)) return;
    e.preventDefault();
    useApp.getState().reorderSong(Number(e.dataTransfer.getData(ROW_DRAG)), placeAt(e.currentTarget, e.clientY));
  },
};

/** A dragleave that only goes from one part of the element to another. */
export function staysIn(e: DragEvent): boolean {
  return e.currentTarget.contains(e.relatedTarget as Node | null);
}

/** The class of row `i` for the line where the dragged row would go: above it, or under it when it is the last. */
export function useDropLine(i: number): string {
  return useApp((s) => (s.songDragOver === i ? ' over' : s.songDragOver === s.songs.length && i === s.songs.length - 1 ? ' over-end' : ''));
}
