/** Allow a quarter beat across an editor, with a finite ceiling for giant files. */
export function maxEditorZoom(beats: number): number {
  return Number.isFinite(beats) && beats > 0 ? Math.max(1, Math.min(1_000_000, beats * 4)) : 1;
}

export function clampEditorZoom(requested: number, beats: number, current = 1): number {
  const value = Number.isFinite(requested) ? requested : Number.isFinite(current) ? current : 1;
  return Math.max(1, Math.min(maxEditorZoom(beats), value));
}

export function clampEditorOffset(offset: number, beats: number, zoom: number): number {
  if (!Number.isFinite(beats) || beats <= 0) return 0;
  const max = Math.max(0, beats - beats / clampEditorZoom(zoom, beats));
  return Math.max(0, Math.min(max, Number.isFinite(offset) ? offset : 0));
}

/** Keep a cursor beat fixed, or keep the previous viewport's center for buttons. */
export function editorZoomView(beats: number, currentZoom: number, currentOffset: number, requested: number, anchorBeat?: number, anchorFraction?: number): { zoom: number; offset: number } {
  const oldZoom = clampEditorZoom(currentZoom, beats);
  const oldOffset = clampEditorOffset(currentOffset, beats, oldZoom);
  const zoom = clampEditorZoom(requested, beats, oldZoom);
  if (!Number.isFinite(beats) || beats <= 0) return { zoom, offset: 0 };
  const anchored = Number.isFinite(anchorBeat) && Number.isFinite(anchorFraction);
  const beat = anchored ? Math.max(0, Math.min(beats, anchorBeat!)) : oldOffset + beats / oldZoom / 2;
  const fraction = anchored ? Math.max(0, Math.min(1, anchorFraction!)) : 0.5;
  return { zoom, offset: clampEditorOffset(beat - fraction * (beats / zoom), beats, zoom) };
}
