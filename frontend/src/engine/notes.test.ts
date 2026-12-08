import { describe, expect, it } from 'vitest';
import { quantizeNotesIn, snapBeat, snBounds, snLegal, snMinDur, snSnap } from './notes';
import { usePrefs } from '@/persist/prefs';
import type { SigNote } from './state';
import { bezY, EASINGS, sampleShape, snCurveVal, spacedCurveName, SN_CURVES } from './curves';

const n = (id: string, lane: number, start: number, dur: number): SigNote => ({ id, lane, start, dur, label: id, velocity: 0.8, curve: 'pluck' });

describe('snLegal (no-overlap rule)', () => {
  const notes = [n('a', 0, 4, 2), n('b', 0, 10, 2)];
  it('keeps a free start', () => {
    expect(snLegal(0, '', 0, 2, notes, 64)).toBe(0);
    expect(snLegal(0, '', 7, 2, notes, 64)).toBe(7);
  });
  it('snaps an overlapping start to the nearest free edge', () => {
    expect(snLegal(0, '', 5, 2, notes, 64)).toBe(6);   // flush after a
    expect(snLegal(0, '', 3, 2, notes, 64)).toBe(2);   // flush before a
    expect(snLegal(0, '', 9.5, 2, notes, 64)).toBe(8); // before b
  });
  it('ignores the note being moved and other lanes', () => {
    expect(snLegal(0, 'a', 4.5, 2, notes, 64)).toBe(4.5);
    expect(snLegal(1, '', 4.5, 2, notes, 64)).toBe(4.5);
  });
  it('clamps to the song length', () => {
    expect(snLegal(1, '', 100, 2, notes, 64)).toBe(62);
  });
});

describe('snBounds', () => {
  it('returns the neighbour edges for resizing', () => {
    const notes = [n('a', 0, 4, 2), n('x', 0, 8, 1), n('b', 0, 12, 2)];
    expect(snBounds(0, 'x', 8, 9, notes, 64)).toEqual([6, 12]);
    expect(snBounds(0, 'a', 4, 6, notes, 64)).toEqual([0, 8]);
  });
});

describe('curves', () => {
  it('has 31 AHEasing presets in curve_eval order plus BEZIER and CUSTOM', () => {
    expect(EASINGS).toHaveLength(33);
    expect(EASINGS[0].name).toBe('linear');
    expect(EASINGS[13].name).toBe('easeInSine');
    expect(EASINGS[30].name).toBe('easeInOutBounce');
    expect(EASINGS[31].name).toBe('BEZIER');
    expect(EASINGS.find((e) => e.name === 'easeOutSine')!.fn!(1)).toBeCloseTo(1, 6);
    expect(EASINGS.find((e) => e.name === 'easeOutElastic')!.fn!(1)).toBeCloseTo(1, 6);
  });
  it('evaluates the classic shapes and recipes', () => {
    expect(snCurveVal('ramp', 0.5)).toBe(0.5);
    expect(snCurveVal('pluck', 0.5)).toBeCloseTo(1, 6);
    expect(snCurveVal('hold', 0.5)).toBe(0.78);
    expect(snCurveVal('Ramp Down', 0.25)).toBe(0.75);
    expect(snCurveVal('Out Cubic', 1)).toBeCloseTo(0.92, 6);
    expect(snCurveVal('OutCubic', 1)).toBeCloseTo(0.92, 6);
    expect(SN_CURVES).toHaveLength(26);
  });
  it('prefers baked keyframes over the preset', () => {
    expect(snCurveVal('pluck', 0.5, { kf: [[0, 0, 'linear'], [1, 1]] })).toBe(0.5);
    expect(sampleShape([[0, 0, 'stepped'], [1, 1]], 0.9)).toBe(0);
    expect(sampleShape([[0, 0, 'smooth'], [1, 1]], 0.5)).toBe(0.5);
    expect(sampleShape([[0, 0, 'easein'], [1, 1]], 0.5)).toBe(0.125);
    expect(sampleShape([[0, 0.3], [1, 0.3]], 2)).toBe(0.3);
    expect(sampleShape([], 0.5)).toBe(0);
  });
  it('bezier is monotone and pinned at the ends', () => {
    expect(bezY(0, 0.25, 0.1, 0.75, 0.9)).toBe(0);
    expect(bezY(1, 0.25, 0.1, 0.75, 0.9)).toBe(1);
    expect(bezY(0.5, 0.25, 0.1, 0.75, 0.9)).toBeCloseTo(0.5, 2);
    expect(bezY(0.5, 0, 0, 1, 1)).toBeCloseTo(0.5, 6);
  });
  it('maps easing display names onto inspector names', () => {
    expect(spacedCurveName('OutCubic')).toBe('Out Cubic');
    expect(spacedCurveName('InOutBounce')).toBe('In Out Bounce');
    expect(spacedCurveName('InQuad')).toBe('InQuad');
  });
});

describe('beat-grid snap (the magnet)', () => {
  it('rounds beats to the grid division, float-safe', () => {
    expect(snapBeat(7.3, 1)).toBe(7);
    expect(snapBeat(7.6, 0.5)).toBe(7.5);
    expect(snapBeat(7.6, 0.25)).toBe(7.5);
    expect(snapBeat(7.7, 0.25)).toBe(7.75);
    expect(snapBeat(6.1, 4)).toBe(8);
    expect(snapBeat(0.1 + 0.2, 0.1)).toBe(0.3);
    expect(snapBeat(5.5, 0)).toBe(5.5);
  });
  it('follows the magnet pref and the Alt bypass', () => {
    usePrefs.setState({ snSnap: true, snGrid: 0.5 });
    expect(snSnap(3.3)).toBe(3.5);
    expect(snSnap(3.3, true)).toBe(3.3);
    expect(snMinDur()).toBe(0.5);
    usePrefs.setState({ snGrid: 0.25 });
    expect(snMinDur()).toBe(0.25);
    expect(snMinDur(true)).toBe(0.5);
    usePrefs.setState({ snSnap: false });
    expect(snSnap(3.333)).toBe(3.33);
    usePrefs.setState({ snSnap: true, snGrid: 1 });
  });
  it('quantizes start and end of existing notes without overlaps', () => {
    const notes = [n('a', 0, 3.3, 2.2), n('b', 0, 6.1, 1), n('c', 1, 0.2, 0.3)];
    expect(quantizeNotesIn(['a', 'b', 'c'], 1, notes, 64)).toBe(3);
    expect(notes[0]).toMatchObject({ start: 3, dur: 3 });   // 3.3→3, end 5.5→6
    expect(notes[1]).toMatchObject({ start: 6, dur: 1 });   // flush after a
    expect(notes[2]).toMatchObject({ start: 0, dur: 1 });   // never shorter than half a beat / a grid cell
    expect(quantizeNotesIn(['a', 'b', 'c'], 1, notes, 64)).toBe(0); // idempotent
  });
  it('keeps a snapped note off an unsnapped neighbour', () => {
    const notes = [n('a', 0, 4, 2.6), n('b', 0, 6.4, 1)];
    expect(quantizeNotesIn(['b'], 1, notes, 64)).toBe(1);
    expect(notes[0]).toMatchObject({ start: 4, dur: 2.6 });
    expect(notes[1].start).toBeCloseTo(6.6, 6);            // 6 overlaps a (ends 6.6) → nearest free edge
    expect(notes[1].dur).toBe(1);
  });
});
