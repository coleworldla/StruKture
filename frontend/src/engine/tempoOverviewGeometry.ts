import type { Analysis } from './analysis';
import { beatToSeconds, secondsToBeat, tempoGridLines, type TempoRange } from './tempoMap';
import { tempoViewAt, type TempoView } from './tempoViewport';

export const sameTempoView = (a: TempoView, b: TempoView) => Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;

/** Four authored beats can cross a tempo change; a selected marker starts the view. */
export function fourBeatTempoView(analysis: Analysis, time: number, atStart = false): TempoView {
  const t = Math.max(0, Math.min(analysis.dur, Number.isFinite(time) ? time : 0));
  const total = secondsToBeat(analysis, analysis.dur);
  const beat = Math.max(0, Math.min(Math.max(0, total - 4), secondsToBeat(analysis, t) - (atStart ? 0 : 1)));
  const lo = beatToSeconds(analysis, beat), hi = beatToSeconds(analysis, Math.min(total, beat + 4));
  return tempoViewAt(analysis.dur, lo, hi - lo);
}

export interface TempoLabel { marker: TempoRange; x: number; left: number; width: number; text: string; visible: boolean }

/** Every marker keeps its tick/hit target; only labels compete for horizontal space. */
export function layoutTempoLabels(rows: TempoRange[], view: TempoView, width: number, selected?: number): TempoLabel[] {
  if (!(width > 0) || !(view[1] > view[0])) return [];
  const labels = rows.filter((r) => Number.isFinite(r.start + r.bpm) && r.start >= view[0] && r.start < view[1])
    .sort((a, b) => a.start - b.start).map((marker) => {
      const text = `${Number(marker.bpm.toFixed(2))} BPM`;
      const x = (marker.start - view[0]) / (view[1] - view[0]) * width;
      const size = Math.min(width, text.length * 6.1 + 10);
      return { marker, x, left: Math.max(0, Math.min(width - size, x + 4)), width: size, text, visible: false };
    });
  const occupied: [number, number][] = [];
  const priority = [...labels].sort((a, b) => Number(Math.abs(b.marker.start - (selected ?? -1)) < 0.01) - Number(Math.abs(a.marker.start - (selected ?? -1)) < 0.01));
  for (const label of priority) {
    const right = label.left + label.width;
    if (occupied.some(([lo, hi]) => label.left < hi + 8 && right > lo - 8)) continue;
    label.visible = true; occupied.push([label.left, right]);
  }
  return labels;
}

/** A bounded, phase-aware grid: bars at overview zoom; beats and subdivisions up close. */
export function tempoDetailGrid(analysis: Analysis, view: TempoView, width: number) {
  const from = secondsToBeat(analysis, view[0]), to = secondsToBeat(analysis, view[1]);
  const pixelsPerBeat = width / Math.max(1e-9, to - from);
  let division = Math.max(1 / 64, 2 ** Math.ceil(Math.log2(18 / Math.max(1e-9, pixelsPerBeat))));
  if (division > 1) division = Math.max(4, division);
  return tempoGridLines(analysis, from, to, division).map((line) => {
    const time = beatToSeconds(analysis, line.beat);
    const whole = Math.abs(line.index - Math.round(line.index)) < 1e-8;
    return { time, whole, downbeat: line.downbeat, label: whole && division <= 1 && pixelsPerBeat >= 55 ? String((Math.round(line.index) % 4 + 4) % 4 + 1) : '' };
  }).filter((line) => line.time >= view[0] - 1e-8 && line.time <= view[1] + 1e-8);
}
