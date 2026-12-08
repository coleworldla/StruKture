import type { Analysis } from './analysis';
import { beatToSeconds, makeSecondsToBeat, type TempoRange } from './tempoMap';
import { drawTempoMarkers, tempoMarkerHitAt, TEMPO_STRIP_H } from './tempoMarkerDrawing';

export const EDITOR_TEMPO_H = TEMPO_STRIP_H;
export interface EditorTempoViewport { left: number; width: number; top: number; height: number; fromBeat: number; toBeat: number }
const valid = (g: EditorTempoViewport) => Object.values(g).every(Number.isFinite) && g.width > 0 && g.height > 0 && g.toBeat > g.fromBeat;
const rangesFor = (A: Analysis): TempoRange[] => A.tempoMap?.length ? A.tempoMap : [{ start: 0, bpm: A.bpm }];
/** Each marker in song beats, on one clock (makeSecondsToBeat: secondsToBeat's numbers) — secondsToBeat per marker walked the map for each, every frame. */
const inBeats = (A: Analysis, ranges: TempoRange[]) => {
  const beat = makeSecondsToBeat(A);
  return ranges.map((r) => ({
    start: beat(r.start), bpm: r.bpm,
    ...(r.anchor === undefined ? {} : { anchor: beat(r.anchor) }),
  }));
};

/** The editors use beat coordinates, so projecting audio seconds linearly is incorrect. */
export function drawEditorTempoMarkers(ctx: CanvasRenderingContext2D, A: Analysis, g: EditorTempoViewport): void {
  if (!valid(g)) return;
  ctx.save();
  ctx.beginPath(); ctx.rect(g.left, g.top, g.width, g.height); ctx.clip();
  ctx.translate(g.left, g.top);
  drawTempoMarkers(ctx, inBeats(A, rangesFor(A)), g.width, g.height, g.fromBeat, g.toBeat - g.fromBeat);
  ctx.restore();
}

/** Return the original audio-time marker so opening the editor never converts it twice. */
export function hitEditorTempoMarker(A: Analysis, px: number, py: number, g: EditorTempoViewport): TempoRange | null {
  if (!valid(g) || !Number.isFinite(px + py)) return null;
  const ranges = rangesFor(A), projected = inBeats(A, ranges);
  const hit = tempoMarkerHitAt(projected, px - g.left, py - g.top, g.width, g.fromBeat, g.toBeat - g.fromBeat);
  return hit ? ranges[projected.indexOf(hit)] : null;
}

/** Empty-strip double clicks preserve the exact audio time under the zoomed cursor. */
export function editorTempoMarkerTime(A: Analysis, px: number, g: EditorTempoViewport): number {
  if (!valid(g) || !Number.isFinite(px)) return 0;
  const fraction = Math.max(0, Math.min(1, (px - g.left) / g.width));
  return Math.max(0, Math.min(A.dur, beatToSeconds(A, g.fromBeat + fraction * (g.toBeat - g.fromBeat))));
}
