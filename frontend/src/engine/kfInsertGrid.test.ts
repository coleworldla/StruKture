/**
 * 0.24.0 W2-MENUS — a key put at the playhead (F, a parameter's KEY, PASTE) lands on the GRID but never more than a
 * beat off (kfSnap.insertDiv: a BAR grid must not throw a live F up to two beats early), and F / KEY take a key already
 * there only within the near window (a tenth of a beat, half the division at a fine GRID: at 1/16 the next line is a
 * key of its own). SNAP off places it on the beat heard, as 0.23.1 did. snapKeyBeat keeps 0.23.1's results at the
 * default ½ BEAT and follows the GRID.
 *
 * A 120-beat song (120 BPM, 60 s): beat b is b / 2 seconds.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addKeyAtPlayhead, copyKeys, pasteKeysAt, snapKeyBeat } from './keyframes';
import { groupLanes, keyAllComponents } from './parameterGroups';
import { clearHistory, undoDepth } from './notes';
import { allSongData, E, setActiveSong, songDataFor, type KfPoint, type KfTrack } from './state';
import { applyTempoMap } from './tempoMap';
import { kfGridDiv } from './kfView';
import { useApp } from '@/store/app';
import { setKfPrefs } from '@/persist/prefs';
import type { Analysis } from './analysis';

const A = () => ({ beatDur: 0.5, dur: 60, totalBeats: 120, beats: [0], downbeats: [0], sections: [], bpm: 120 }) as unknown as Analysis;
const lane = (id: string, keys: KfPoint[] = []): KfTrack => ({ id, name: `lane ${id}`, addr: '', color: '#fff', smooth: true, keys });
const track = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const beats = (tr: KfTrack) => tr.keys.map((k) => k[0]);
/** The playhead (s) at a beat. */
const at = (beat: number) => beat / 2;

beforeEach(() => {
  useApp.setState({ songs: [], activeSong: 0 });
  allSongData().clear();
  clearHistory();
  const d = songDataFor('song_ig');
  d.kfTracks = [lane('a'), lane('b', [[0, 0, 'linear'], [100, 1]]), lane('x', [[0, 0, 'linear'], [100, 1]]), lane('y', [[0, 0.2, 'linear'], [100, 0.8]])];
  d.paramGroups = [];
  d.analysis = A();
  setActiveSong('song_ig');
  setKfPrefs({ kfGrid: '1/2' });
});
afterEach(() => { setKfPrefs({ kfGrid: '1/2' }); });

describe('F at the playhead', () => {
  it('GRID BAR: F while playing lands on the nearest BEAT, not the bar', () => {
    setKfPrefs({ kfGrid: '4' });
    expect(kfGridDiv()).toBe(4);
    const r = addKeyAtPlayhead(track('a'), at(11.4), true);
    expect(r?.added).toBe(true);
    expect(r?.key[0]).toBe(11);                                        // the insert cap: one beat (½ BEAT would say 11.5, BAR 12)
    expect(snapKeyBeat(11.4)).toBe(12);                                // (what the full BAR grid gives a pointer there)
    const r2 = addKeyAtPlayhead(track('a'), at(13.6), true);
    expect(r2?.key[0]).toBe(14);
    expect(beats(track('a'))).toEqual([11, 14]);
  });

  it('GRID 1/16: F on two neighbouring 1/16 lines gives two keys; at ½ BEAT the second press takes the first key', () => {
    setKfPrefs({ kfGrid: '1/16' });
    const depth = undoDepth();
    const r1 = addKeyAtPlayhead(track('a'), at(10), true);
    const r2 = addKeyAtPlayhead(track('a'), at(10.0625), true);
    expect([r1?.added, r2?.added]).toEqual([true, true]);
    expect(beats(track('a'))).toEqual([10, 10.063]);
    expect(undoDepth()).toBe(depth + 2);
    // at ½ BEAT both presses snap to 10 — within a tenth of a beat: the key already there is taken, nothing is added
    setKfPrefs({ kfGrid: '1/2' });
    const r3 = addKeyAtPlayhead(track('a'), at(10.06), true);
    expect(r3?.added).toBe(false);
    expect(r3?.key).toBe(track('a').keys[0]);
    expect(beats(track('a'))).toEqual([10, 10.063]);
  });

  it('SNAP off: F sits on the beat heard, whatever the GRID, and takes a key within a tenth of a beat', () => {
    setKfPrefs({ kfGrid: '1/16' });
    const r = addKeyAtPlayhead(track('a'), 11.85, false);
    expect(r?.key[0]).toBe(23.7);
    const again = addKeyAtPlayhead(track('a'), at(23.76), false);
    expect(again?.added).toBe(false);                                  // 0.06 away: the near window is a tenth without SNAP
    expect(beats(track('a'))).toEqual([23.7]);
  });
});

describe('a parameter\'s KEY and PASTE follow the same rules', () => {
  it('KEY at GRID BAR: the nearest beat; the dialog\'s "here" (the full GRID) the bar; at 1/16 two neighbouring lines key twice', () => {
    const g = groupLanes({ kind: 'vec2', label: 'P', trackIds: ['x', 'y'] })!;
    setKfPrefs({ kfGrid: '4' });
    const made = keyAllComponents(g.id, at(11.4), true);
    expect(made.map((k) => k[0])).toEqual([11, 11]);
    const here = keyAllComponents(g.id, at(13.4), true, kfGridDiv());
    expect(here.map((k) => k[0])).toEqual([12, 12]);
    expect(beats(track('x'))).toEqual([0, 11, 12, 100]);
    setKfPrefs({ kfGrid: '1/16' });
    keyAllComponents(g.id, at(40), true);
    keyAllComponents(g.id, at(40.0625), true);
    expect(beats(track('x'))).toEqual([0, 11, 12, 40, 40.063, 100]);
    expect(beats(track('y'))).toEqual([0, 11, 12, 40, 40.063, 100]);
  });

  it('PASTE at GRID BAR lands its first key on the nearest beat; without SNAP where it is asked', () => {
    const src = track('b');
    copyKeys([src.keys[0]]);
    setKfPrefs({ kfGrid: '4' });
    const pasted = pasteKeysAt(21.4, track('a'), true);
    expect(pasted.map((k) => k[0])).toEqual([21]);
    const free = pasteKeysAt(31.4, track('a'), false);
    expect(free.map((k) => k[0])).toEqual([31.4]);
    setKfPrefs({ kfGrid: '1/4' });
    const quarter = pasteKeysAt(41.4, track('a'), true);
    expect(quarter.map((k) => k[0])).toEqual([41.5]);
    const fine = pasteKeysAt(51.3, track('a'), true);
    expect(fine.map((k) => k[0])).toEqual([51.25]);
  });
});

describe('snapKeyBeat', () => {
  it('keeps its 0.23.1 results at the default ½ BEAT across a re-anchored marker, and follows the GRID', () => {
    applyTempoMap(E.A!, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.2, bpm: 120, anchor: 10.2 }]);
    expect(snapKeyBeat(20.58)).toBeCloseTo(20.4);
    expect(snapKeyBeat(20.72)).toBeCloseTo(20.9);
    expect(snapKeyBeat(20.58, false)).toBeCloseTo(20.58);
    setKfPrefs({ kfGrid: '1/4' });
    expect(snapKeyBeat(20.58)).toBeCloseTo(20.65);                    // the marker's own quarter lines: 20.4, 20.65, 20.9
    expect(snapKeyBeat(20.58, false)).toBeCloseTo(20.58);
    setKfPrefs({ kfGrid: '1' });
    expect(snapKeyBeat(21.3)).toBeCloseTo(21.4);
  });
});
