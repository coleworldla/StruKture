import { describe, expect, it } from 'vitest';
import type { Analysis } from './analysis';
import { secondsToBeat } from './tempoMap';
import { fourBeatTempoView, layoutTempoLabels, sameTempoView, tempoDetailGrid } from './tempoOverviewGeometry';

const A = { dur: 30, beatDur: .5, beats: [.25], tempoMap: [{ start: 0, bpm: 120, anchor: .25 }, { start: 10, bpm: 60, anchor: 10.5 }] } as Analysis;

describe('tempo overview geometry', () => {
  it('fits exactly four authored beats across a tempo change and keeps song edges in view', () => {
    const crossing = fourBeatTempoView(A, 9.5, true);
    expect(crossing).toEqual([9.5, 13]);
    expect(secondsToBeat(A, crossing[1]) - secondsToBeat(A, crossing[0])).toBe(4);
    expect(fourBeatTempoView(A, 0)).toEqual([0, 2]);
    expect(fourBeatTempoView(A, 30)).toEqual([26, 30]);
    expect(fourBeatTempoView(A, NaN)).toEqual([0, 2]);
  });

  it('keeps every marker while prioritizing the selected label and preventing collisions at either edge', () => {
    const rows = [{ start: 0, bpm: 120 }, { start: .1, bpm: 130.35 }, { start: .2, bpm: 140 }, { start: 9.8, bpm: 150 }, { start: 9.9, bpm: 160 }];
    const labels = layoutTempoLabels(rows, [0, 10], 300, .1);
    expect(labels).toHaveLength(5);
    expect(labels.find((label) => label.marker.start === .1)?.visible).toBe(true);
    const visible = labels.filter((label) => label.visible).sort((a, b) => a.left - b.left);
    expect(visible.length).toBeLessThan(5);
    for (let i = 0; i < visible.length; i++) {
      expect(visible[i].left).toBeGreaterThanOrEqual(0);
      expect(visible[i].left + visible[i].width).toBeLessThanOrEqual(300);
      if (i) expect(visible[i].left).toBeGreaterThanOrEqual(visible[i - 1].left + visible[i - 1].width + 8);
    }
    expect(rows.map((r) => r.start)).toEqual([0, .1, .2, 9.8, 9.9]);
  });

  it('shows phase-aware beat numbers and subdivisions up close, then sparse bar lines at overview zoom', () => {
    const grid = tempoDetailGrid(A, [10, 14], 800);
    expect(grid.find((line) => line.time === 10.5)).toMatchObject({ label: '1', whole: true, downbeat: true });
    expect(grid.find((line) => line.time === 11.5)).toMatchObject({ label: '2', whole: true });
    expect(grid.some((line) => !line.whole)).toBe(true);
    const long = { ...A, dur: 3600, tempoMap: [{ start: 0, bpm: 120, anchor: .25 }] };
    const overview = tempoDetailGrid(long, [0, 3600], 800);
    expect(overview.length).toBeLessThanOrEqual(45);
    expect(overview.every((line) => line.downbeat && !line.label)).toBe(true);
  });

  it('recognizes a clamped view without mistaking a real fine alignment change for a no-op', () => {
    expect(sameTempoView([0, 60], [0, 60])).toBe(true);
    expect(sameTempoView([10, 10.05], [10 + 1e-12, 10.05 + 1e-12])).toBe(true);
    expect(sameTempoView([10, 10.05], [10.001, 10.051])).toBe(false);
  });
});
