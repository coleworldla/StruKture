import { describe, expect, it } from 'vitest';
import {
  addPanel, closePanel, dockPanel, dockToEdge, floatPanel, hasPanel, isVisible, layoutInfo, panelsIn,
  PRESETS, removePanel, resizeSplit, swapPanels, zoneAt, type DockState,
} from './tree';

const base = (): DockState => ({ layout: PRESETS.STUDIO, floats: {}, maxPanel: null, zTop: 50 });

describe('layoutInfo', () => {
  it('resolves STUDIO into three rects and two dividers', () => {
    const li = layoutInfo(PRESETS.STUDIO);
    expect(li.rects.timeline).toEqual({ l: 0, t: 0, w: 100, h: 38 });
    expect(li.rects.notes).toEqual({ l: 0, t: 38, w: 55, h: 62 });
    expect(li.rects.curves).toEqual({ l: 55, t: 38, w: 45, h: 62 });
    expect(li.divs).toHaveLength(2);
    expect(li.divs[0]).toMatchObject({ dir: 'col', path: [], idx: 0, x: 0, y: 38, len: 100, extent: 100 });
    expect(li.divs[1]).toMatchObject({ dir: 'row', path: [1], idx: 0, x: 55, y: 38, len: 62, extent: 100 });
  });

  it('returns nothing for an empty tree', () => {
    expect(layoutInfo(null)).toEqual({ rects: {}, divs: [] });
  });
});

describe('removePanel', () => {
  it('collapses a split with one remaining child and renormalises sizes', () => {
    const t = removePanel(PRESETS.STUDIO, 'notes');
    expect(t).toEqual({ t: 's', d: 'col', sz: [38, 62], ch: [{ t: 'p', p: 'timeline' }, { t: 'p', p: 'curves' }] });
    expect(removePanel({ t: 'p', p: 'log' }, 'log')).toBeNull();
    const three = removePanel(PRESETS.ANALYZE, 'analysis');
    expect(panelsIn(three)).toEqual(['timeline', 'stems', 'midi']);
  });

  it('does not mutate its input', () => {
    const before = JSON.stringify(PRESETS.STUDIO);
    removePanel(PRESETS.STUDIO, 'timeline');
    expect(JSON.stringify(PRESETS.STUDIO)).toBe(before);
  });
});

describe('dockPanel', () => {
  it('center zone swaps two docked panels', () => {
    const s = dockPanel(base(), 'timeline', 'curves', 'center');
    expect(layoutInfo(s.layout).rects.curves).toEqual({ l: 0, t: 0, w: 100, h: 38 });
    expect(layoutInfo(s.layout).rects.timeline).toEqual({ l: 55, t: 38, w: 45, h: 62 });
  });

  it('edge zone splits the target 50/50 with the dragged panel on the chosen side', () => {
    const s = dockPanel(base(), 'timeline', 'curves', 'left');
    const rc = layoutInfo(s.layout).rects;
    expect(rc.notes).toEqual({ l: 0, t: 0, w: 55, h: 100 });
    expect(rc.timeline).toEqual({ l: 55, t: 0, w: 22.5, h: 100 });
    expect(rc.curves).toEqual({ l: 77.5, t: 0, w: 22.5, h: 100 });
    expect(s.maxPanel).toBeNull();
  });

  it('a floating panel dropped on center replaces the target and pops it out where the float was', () => {
    const st: DockState = { ...base(), floats: { log: { x: 10, y: 20, w: 300, h: 200, z: 51 } }, zTop: 51 };
    const s = dockPanel(st, 'log', 'curves', 'center');
    expect(hasPanel(s.layout, 'log')).toBe(true);
    expect(hasPanel(s.layout, 'curves')).toBe(false);
    expect(s.floats.curves).toMatchObject({ x: 10, y: 20, w: 300, h: 200, z: 52 });
    expect(s.floats.log).toBeUndefined();
  });

  it('dropping onto a floating target cascades a new float', () => {
    const st: DockState = { ...base(), floats: { log: { x: 10, y: 20, w: 300, h: 200, z: 51 } }, zTop: 51 };
    const s = dockPanel(st, 'timeline', 'log', 'center');
    expect(hasPanel(s.layout, 'timeline')).toBe(false);
    expect(s.floats.timeline).toEqual({ x: 36, y: 46, w: 300, h: 200, z: 52 });
  });

  it('is a no-op when source and target are the same', () => {
    const st = base();
    expect(dockPanel(st, 'notes', 'notes', 'left')).toBe(st);
  });
});

describe('workspace edges and floats', () => {
  it('dockToEdge wraps the whole tree with a 26/74 split', () => {
    const s = dockToEdge(base(), 'log', 'left');
    expect(s.layout).toMatchObject({ t: 's', d: 'row', sz: [26, 74] });
    expect(layoutInfo(s.layout).rects.log).toEqual({ l: 0, t: 0, w: 26, h: 100 });
    const b = dockToEdge(base(), 'log', 'bottom');
    expect(b.layout).toMatchObject({ t: 's', d: 'col', sz: [74, 26] });
  });

  it('floatPanel removes from the tree and assigns a new z', () => {
    const s = floatPanel(base(), 'notes', 5, 6, 460, 340);
    expect(hasPanel(s.layout, 'notes')).toBe(false);
    expect(s.floats.notes).toEqual({ x: 5, y: 6, w: 460, h: 340, z: 51 });
    expect(isVisible(s, 'notes')).toBe(true);
  });

  it('addPanel cascades floats and refuses duplicates', () => {
    const s1 = addPanel(base(), 'log', 1200, 700);
    expect(s1.floats.log).toEqual({ x: 70, y: 44, w: 520, h: 380, z: 51 });
    const s2 = addPanel(s1, 'cuesheet', 1000, 600);
    expect(s2.floats.cuesheet).toEqual({ x: 102, y: 70, w: 450, h: 330, z: 52 });
    expect(addPanel(s2, 'timeline', 1000, 600).floats.timeline).toBeUndefined();
  });
});

describe('swapPanels / closePanel / resize', () => {
  it('swaps a docked panel with a non-open one', () => {
    const s = swapPanels(base(), 'curves', 'keyframes');
    expect(hasPanel(s.layout, 'keyframes')).toBe(true);
    expect(hasPanel(s.layout, 'curves')).toBe(false);
  });

  it('swapping with a floating panel docks it and removes the float', () => {
    const st: DockState = { ...base(), floats: { log: { x: 1, y: 1, w: 300, h: 200, z: 51 } } };
    const s = swapPanels(st, 'curves', 'log');
    expect(hasPanel(s.layout, 'log')).toBe(true);
    expect(s.floats.log).toBeUndefined();
  });

  it('closePanel removes from tree and floats and clears maximise', () => {
    const st: DockState = { ...base(), maxPanel: 'notes' };
    const s = closePanel(st, 'notes');
    expect(hasPanel(s.layout, 'notes')).toBe(false);
    expect(s.maxPanel).toBeNull();
  });

  it('resizeSplit clamps both sides to 12% and preserves the total', () => {
    const div = layoutInfo(PRESETS.STUDIO).divs[0];
    const t = resizeSplit(PRESETS.STUDIO, div, 38, 62, 40);
    expect((t as { sz: number[] }).sz).toEqual([78, 22]);
    const t2 = resizeSplit(PRESETS.STUDIO, div, 38, 62, 100);
    expect((t2 as { sz: number[] }).sz).toEqual([88, 12]);
    const t3 = resizeSplit(PRESETS.STUDIO, div, 38, 62, -100);
    expect((t3 as { sz: number[] }).sz).toEqual([12, 88]);
  });

  it('isVisible respects maximise', () => {
    const st: DockState = { ...base(), maxPanel: 'notes' };
    expect(isVisible(st, 'notes')).toBe(true);
    expect(isVisible(st, 'timeline')).toBe(false);
  });
});

describe('zoneAt', () => {
  it('picks the nearest cross target inside 42px, else the outer bands', () => {
    expect(zoneAt(200, 100, 400, 200)).toBe('center');
    expect(zoneAt(150, 100, 400, 200)).toBe('left');
    expect(zoneAt(200, 150, 400, 200)).toBe('bottom');
    expect(zoneAt(10, 100, 400, 200)).toBe('left');
    expect(zoneAt(390, 100, 400, 200)).toBe('right');
    expect(zoneAt(200, 10, 400, 200)).toBe('top');
    expect(zoneAt(200, 190, 400, 200)).toBe('bottom');
    // outside every cross target (>42px) and in the upper 30% band → top
    expect(zoneAt(130, 45, 400, 200)).toBe('top');
    // outside the cross (left target at 146,100 is 46px away), inside the middle band → center
    expect(zoneAt(100, 100, 400, 200)).toBe('center');
  });
});
