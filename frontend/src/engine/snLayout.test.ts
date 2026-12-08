import { describe, expect, it } from 'vitest';
import { laneWeight, layoutRows, SN_MIN_ROW } from './drawNotes';

describe('signal note rows', () => {
  it('fills the view when the rows fit, in lane order', () => {
    const L = layoutRows([1, 1, 1, 1], 400);
    expect(L.rows.map((r) => [r.lane, r.top, r.h])).toEqual([[0, 0, 100], [1, 100, 100], [2, 200, 100], [3, 300, 100]]);
    expect(L.total).toBe(400);
    expect(L.scroll).toBe(0);
    expect(L.fit).toBe(100);
    expect(L.base).toBe(100);
  });

  it('gives a heavier lane its share and keeps the total at the view', () => {
    const L = layoutRows([1, 2, 1], 400);
    expect(L.rows.map((r) => r.h)).toEqual([100, 200, 100]);
    expect(L.total).toBe(400);
  });

  it('never goes under the minimum row: many lanes overflow and scroll, clamped at the end', () => {
    const L = layoutRows(new Array(30).fill(1), 300, { scroll: 10000 });
    expect(L.base).toBe(SN_MIN_ROW);
    expect(L.total).toBe(30 * SN_MIN_ROW);
    expect(L.scroll).toBe(30 * SN_MIN_ROW - 300);
    expect(L.rows[L.rows.length - 1].top + L.rows[L.rows.length - 1].h).toBeCloseTo(300, 6);   // the last row ends at the view's bottom
    expect(layoutRows(new Array(30).fill(1), 300, { scroll: -50 }).scroll).toBe(0);
  });

  it('honours a row height the user set, but not below what fits, and not past the cap', () => {
    expect(layoutRows([1, 1], 400, { rowPx: 60 }).base).toBe(200);    // taller rows fit anyway
    expect(layoutRows([1, 1, 1, 1, 1], 200, { rowPx: 80 }).base).toBe(80);
    expect(layoutRows([1, 1], 100, { rowPx: 10000 }).base).toBe(260);
  });

  it('shows one lane alone, filling the view whatever its weight or the row height', () => {
    const L = layoutRows([1, 0.5, 3], 300, { solo: 1, rowPx: 40, scroll: 500 });
    expect(L.rows).toEqual([{ lane: 1, top: 0, h: 300 }]);
    expect(L.solo).toBe(1);
    expect(L.scroll).toBe(0);
    expect(layoutRows([1, 1], 300, { solo: 7 }).rows.length).toBe(2);   // a lane that no longer exists: all lanes
  });

  it('clamps lane weights', () => {
    expect(laneWeight(undefined)).toBe(1);
    expect(laneWeight({})).toBe(1);
    expect(laneWeight({ h: 0.1 })).toBe(0.5);
    expect(laneWeight({ h: 40 })).toBe(6);
    expect(laneWeight({ h: Number.NaN })).toBe(1);
  });
});
