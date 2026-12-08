import type { TempoRange } from './tempoMap';

/** Canvas coordinates, shared with pointer hit testing. */
export const TEMPO_STRIP_H = 22;
export const WF_SECTION_H = 14;
export const WF_CUE_TOP = WF_SECTION_H + TEMPO_STRIP_H;
export const TEMPO_COLOR = '#6ee7b7';

interface TempoMarker {
  range: TempoRange;
  x: number;
  label: string;
  labelX: number;
  labelW: number;
  anchorX?: number;
}

/** Keep labels within the viewport and their own range; dense ranges retain a tick. */
export function layoutTempoMarkers(ranges: TempoRange[], w: number, vs: number, vd: number): TempoMarker[] {
  if (!(w > 0) || !(vd > 0)) return [];
  return ranges.flatMap((range, i) => {
    const x = ((range.start - vs) / vd) * w;
    const endX = i + 1 < ranges.length ? ((ranges[i + 1].start - vs) / vd) * w : w;
    if (x > w || endX <= 0) return [];
    const label = `${Number(range.bpm.toFixed(2))} BPM`;
    const desiredW = label.length * 5.6 + 10;
    const left = Math.max(0, x);
    const right = Math.min(w, endX - 3);
    const labelW = right - left >= desiredW ? desiredW : 0;
    const anchor = range.anchor;
    const anchorX = anchor != null && Math.abs(anchor - range.start) > 0.002
      ? ((anchor - vs) / vd) * w : undefined;
    return [{ range, x, label, labelX: left, labelW, anchorX }];
  });
}

/** Only the dedicated BPM strip responds; label and tick hits match what is drawn. */
export function tempoMarkerHitAt(ranges: TempoRange[], px: number, py: number, w: number, vs = 0, vd = 1): TempoRange | null {
  if (py < 0 || py >= TEMPO_STRIP_H || px < 0 || px > w) return null;
  const markers = layoutTempoMarkers(ranges, w, vs, vd);
  const nearTick = markers.filter((m) => m.x >= 0 && m.x <= w && Math.abs(px - m.x) <= 5)
    .sort((a, b) => Math.abs(px - a.x) - Math.abs(px - b.x))[0];
  if (nearTick) return nearTick.range;
  return markers.find((m) => m.labelW > 0 && px >= m.labelX && px <= m.labelX + m.labelW)?.range ?? null;
}

export function drawTempoMarkers(x: CanvasRenderingContext2D, ranges: TempoRange[], w: number, h: number, vs = 0, vd = 1): void {
  const markers = layoutTempoMarkers(ranges, w, vs, vd);
  x.save();
  x.fillStyle = '#102019';
  x.fillRect(0, 0, w, TEMPO_STRIP_H);
  x.fillStyle = '#6ee7b733';
  x.fillRect(0, TEMPO_STRIP_H - 1, w, 1);
  x.font = 'bold 9px "Red Hat Mono",monospace';
  for (const m of markers) {
    if (m.x >= 0 && m.x <= w) {
      x.fillStyle = '#6ee7b744';
      x.fillRect(m.x, TEMPO_STRIP_H, 1, Math.max(0, h - TEMPO_STRIP_H));
      x.fillStyle = TEMPO_COLOR;
      x.fillRect(m.x, 2, 2, TEMPO_STRIP_H - 4);
    }
    if (m.labelW) {
      x.fillStyle = '#193d2e';
      x.fillRect(m.labelX + 3, 3, m.labelW - 3, 15);
      x.fillStyle = TEMPO_COLOR;
      x.fillText(m.label, m.labelX + 6, 14, m.labelW - 9);
    }
    if (m.anchorX != null && m.anchorX >= 0 && m.anchorX <= w) {
      x.fillStyle = '#d8ffef';
      x.beginPath();
      x.moveTo(m.anchorX, TEMPO_STRIP_H - 1);
      x.lineTo(m.anchorX - 3, TEMPO_STRIP_H - 5);
      x.lineTo(m.anchorX + 3, TEMPO_STRIP_H - 5);
      x.closePath(); x.fill();
    }
  }
  x.restore();
}
