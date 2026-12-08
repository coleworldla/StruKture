import { describe, expect, it } from 'vitest';
import { layoutTempoMarkers, TEMPO_STRIP_H, tempoMarkerHitAt, WF_CUE_TOP, WF_SECTION_H } from './tempoMarkerDrawing';

describe('BPM marker geometry', () => {
  const ranges = [{ start: 0, bpm: 120 }, { start: 10, bpm: 128, anchor: 10.25 }, { start: 20, bpm: 96 }];

  it('maps change points and beat anchors into the same visible audio window', () => {
    const markers = layoutTempoMarkers(ranges, 600, 5, 20);
    expect(markers.map((m) => m.x)).toEqual([-150, 150, 450]);
    expect(markers[1].anchorX).toBe(157.5);
    expect(tempoMarkerHitAt(ranges, 175, 10, 600, 5, 20)).toBe(ranges[1]);
    // The active range remains labelled when its start is left of the zoomed view.
    expect(markers[0].labelX).toBe(0);
    expect(tempoMarkerHitAt(ranges, 20, 10, 600, 5, 20)).toBe(ranges[0]);
  });

  it('keeps labels and hits out of sections, cues and the waveform', () => {
    expect(tempoMarkerHitAt(ranges, 175, -1, 600, 5, 20)).toBeNull();
    expect(tempoMarkerHitAt(ranges, 175, TEMPO_STRIP_H, 600, 5, 20)).toBeNull();
    expect(WF_CUE_TOP).toBe(WF_SECTION_H + TEMPO_STRIP_H);
    const markers = layoutTempoMarkers(ranges, 600, 5, 20);
    for (const m of markers) if (m.labelW) {
      expect(m.labelX).toBeGreaterThanOrEqual(0);
      expect(m.labelX + m.labelW).toBeLessThanOrEqual(600);
    }
  });

  it('retains individually clickable ticks for dense changes without overlapping labels', () => {
    const dense = [{ start: 0, bpm: 120 }, { start: 0.4, bpm: 122 }, { start: 0.8, bpm: 126 }];
    const markers = layoutTempoMarkers(dense, 600, 0, 20);
    expect(markers.map((m) => m.labelW > 0)).toEqual([false, false, true]);
    expect(tempoMarkerHitAt(dense, 12, 8, 600, 0, 20)).toBe(dense[1]);
    expect(tempoMarkerHitAt(dense, 24, 8, 600, 0, 20)).toBe(dense[2]);
  });

  it('omits offscreen ranges and does not create hits outside the canvas', () => {
    expect(layoutTempoMarkers(ranges, 600, 11, 5).map((m) => m.range)).toEqual([ranges[1]]);
    expect(tempoMarkerHitAt(ranges, -1, 10, 600, 0, 30)).toBeNull();
    expect(tempoMarkerHitAt(ranges, 601, 10, 600, 0, 30)).toBeNull();
    expect(layoutTempoMarkers(ranges, 0, 0, 30)).toEqual([]);
    expect(layoutTempoMarkers(ranges, 600, 0, 0)).toEqual([]);
  });
});
