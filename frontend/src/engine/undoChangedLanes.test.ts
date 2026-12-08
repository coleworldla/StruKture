import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearHistory, pushUndo, redo, rollbackLastUndo, setUndoSelectionHooks, undo, undoTop, type SelSnap } from './notes';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack } from './state';
import { setSongTempoMap } from './tempo';
import { applyTempoMap, beatToSeconds, secondsToBeat, type TempoRange } from './tempoMap';
import type { Analysis } from './analysis';

/*
 * 0.24.0 — the lanes whose keys an undo or a redo changes. A step records whatever is selected when it is taken, so the
 * recorded selection says nothing about what the step changed: a cue from M taken with a key clicked put the step's lane
 * back on Ctrl+Z, and Cole's later pick was lost. undo(), redo() and rollbackLastUndo() hand the selection hook the ids
 * of the lanes whose keys differ between the state they restore and the state they replace — per lane, lengths first,
 * then the keys, with an early out: a 200k-key lane stays linear.
 */
const sel: SelSnap = { keys: [], single: false, kfSel: null, kfSelAuto: false };
let calls: string[][] = [];
const tracks = (): KfTrack[] => [
  { id: 'a', name: 'A', addr: '/a', color: '#f00', smooth: false, keys: [[0, 0.2, 'linear'], [4, 0.8, 'linear']] as KfPoint[] },
  { id: 'b', name: 'B', addr: '/b', color: '#0f0', smooth: false, keys: [[2, 0.5, 'linear'], [8, 0.5, 'linear']] as KfPoint[] },
];
const setTracks = (t: KfTrack[]) => { E.kfTracks = t; songDataFor('changed-lanes').kfTracks = t; };
const lane = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const last = () => calls[calls.length - 1];

beforeEach(() => {
  clearHistory();
  calls = [];
  setUndoSelectionHooks({ capture: () => sel, restore: (_s, changed) => { calls.push([...changed].sort()); } });
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setActiveSong('changed-lanes');
  setNotes([]);
  E.cues = []; songDataFor('changed-lanes').cues = E.cues;
  E.paramGroups = []; songDataFor('changed-lanes').paramGroups = [];
  setTracks(tracks());
});
afterEach(() => { setUndoSelectionHooks(null); });

describe('undo and redo hand the selection hook the lanes whose keys they change', () => {
  it('a cue step changes no lane: none on undo, none on redo', () => {
    pushUndo(); E.cues.push({ id: 'q1', t: 3, name: 'cue', dept: '', notes: '' });
    expect(undo()).toBe(true);
    expect(last()).toEqual([]);
    expect(redo()).toBe(true);
    expect(last()).toEqual([]);
  });

  it('a value on B: B on undo and on redo, never A', () => {
    pushUndo(); lane('b').keys[1][1] = 0.9;
    undo();
    expect(last()).toEqual(['b']);
    redo();
    expect(last()).toEqual(['b']);
  });

  it('a key added on A (the lengths differ), a mode changed on B: both', () => {
    pushUndo(); lane('a').keys.push([6, 0.1, 'linear']); lane('b').keys[0][2] = 'hold';
    undo();
    expect(last()).toEqual(['a', 'b']);
    redo();
    expect(last()).toEqual(['a', 'b']);
  });

  it('a lane added, and one deleted: each is a lane whose keys changed', () => {
    pushUndo(); setTracks([...E.kfTracks, { id: 'c', name: 'C', addr: '/c', color: '#00f', smooth: false, keys: [] }]);
    undo();
    expect(last()).toEqual(['c']);
    pushUndo(); setTracks(E.kfTracks.filter((t) => t.id !== 'a'));
    undo();
    expect(last()).toEqual(['a']);
  });

  it('a key with no mode written as undefined is the same key as its copy (JSON writes it as null)', () => {
    lane('a').keys[0] = [0, 0.2, undefined];
    pushUndo(); E.cues.push({ id: 'q1', t: 3, name: 'cue', dept: '', notes: '' });
    undo();
    expect(last()).toEqual([]);
  });

  it('an edit that threw, taken back (rollbackLastUndo): the lanes it had written', () => {
    pushUndo();
    const step = undoTop();
    lane('a').keys[1][0] = 5;
    expect(rollbackLastUndo(step)).toBe(true);
    expect(last()).toEqual(['a']);
    expect(lane('a').keys[1][0]).toBe(4);
  });

  it('a 200,000-key lane: a cue step and a step on its last key undo and redo well inside a time bound', () => {
    const keys: KfPoint[] = Array.from({ length: 200_000 }, (_, i) => [i * 0.001, 0.5, 'linear'] as KfPoint);
    setTracks([{ id: 'gen', name: 'Generator', addr: '', color: '#fff', smooth: false, keys }, ...tracks()]);
    pushUndo(); E.cues.push({ id: 'q1', t: 3, name: 'cue', dept: '', notes: '' });
    let t0 = performance.now();
    undo(); redo();
    expect(performance.now() - t0).toBeLessThan(3000);
    expect(calls.slice(-2)).toEqual([[], []]);
    pushUndo(); lane('gen').keys[199_999][1] = 0.9;
    t0 = performance.now();
    undo(); redo();
    expect(performance.now() - t0).toBeLessThan(3000);
    expect(calls.slice(-2)).toEqual([['gen'], ['gen']]);
  });
});

/*
 * A tempo edit (setSongTempoMap: the BPM / BEAT GRID editor, MCP set_tempo_map) re-times every key so it keeps its time
 * on the audio — each beat after the change point is another number. Judged by raw beats, its undo and its redo changed
 * every lane with such a key, and the selected lane came back with a key the step had recorded: Cole's later pick was
 * lost (0.23.1 kept it). A key that only kept its time is no key change: when the state a restore puts back is read on
 * another tempo map than the live one, each key is compared by its TIME on the audio (each side's beats on that side's
 * own timing, to 1e-6 s), its value and mode as before; on the same timing the beats are compared as they are.
 */
describe('a tempo edit re-times the keys: keys that only kept their time on the audio are no key change', () => {
  const analysis = (dur = 30) => ({ dur, beatDur: 0.5, bpm: 120, totalBeats: dur * 2, beats: [0], downbeats: [0], sections: [] }) as unknown as Analysis;
  const timed = (dur?: number) => { const A = analysis(dur); songDataFor('changed-lanes').analysis = A; E.A = A; };
  afterEach(() => { const d = songDataFor('changed-lanes'); d.analysis = null; delete d.tempoMap; E.A = null; });

  it('the undo and the redo of a tempo edit change no lane, though every key after the change has another beat', () => {
    timed();
    const before = E.kfTracks.map((t) => t.keys.map((k) => k[0]));
    setSongTempoMap([{ start: 0, bpm: 120 }, { start: 1.5, bpm: 90 }, { start: 3, bpm: 150 }]);
    expect(E.kfTracks.map((t) => t.keys.map((k) => k[0]))).not.toEqual(before);
    expect(undo()).toBe(true);
    expect(E.A!.tempoMap).toBeUndefined();
    expect(E.kfTracks.map((t) => t.keys.map((k) => k[0]))).toEqual(before);
    expect(last()).toEqual([]);
    expect(redo()).toBe(true);
    expect(E.A!.tempoMap).toHaveLength(3);
    expect(last()).toEqual([]);
  });

  it('a second tempo edit on top of a first: its undo reads both sides on their own maps and changes no lane', () => {
    timed();
    setSongTempoMap([{ start: 0, bpm: 100 }]);
    setSongTempoMap([{ start: 0, bpm: 100 }, { start: 2, bpm: 140 }]);
    undo();
    expect(last()).toEqual([]);
    undo();
    expect(last()).toEqual([]);
    redo(); redo();
    expect(calls.slice(-2)).toEqual([[], []]);
  });

  it('a step that re-times the keys and moves one on B, and lifts one on A: A and B, on undo and on redo', () => {
    timed();
    pushUndo();
    setTempoAndRetime([{ start: 0, bpm: 120 }, { start: 1, bpm: 90 }]);
    lane('b').keys[1][0] += 0.25;                                     // moved on the audio, beyond keeping its time
    lane('a').keys[0][1] = 0.9;                                       // its value
    undo();
    expect(last()).toEqual(['a', 'b']);
    redo();
    expect(last()).toEqual(['a', 'b']);
  });

  it('a mode changed under a tempo edit is a key change: that lane only', () => {
    timed();
    pushUndo();
    setTempoAndRetime([{ start: 0, bpm: 120 }, { start: 1, bpm: 90 }]);
    lane('b').keys[0][2] = 'hold';
    undo();
    expect(last()).toEqual(['b']);
  });

  it('a key that kept its BEAT while the tempo changed has moved on the audio: its lane changed', () => {
    timed();
    pushUndo();
    // (a lane that arrives with the new tempo — a song transfer — is written in the new map's beats, not re-timed)
    setTempoAndRetime([{ start: 0, bpm: 120 }, { start: 1, bpm: 90 }], ['a']);
    undo();
    expect(last()).toEqual(['a']);
  });

  it('on the same timing a key moved by a thousandth of a beat still changes its lane (the beats, as before)', () => {
    timed();
    setSongTempoMap([{ start: 0, bpm: 120 }, { start: 1, bpm: 90 }]);
    pushUndo(); lane('a').keys[1][0] = Math.round((lane('a').keys[1][0] + 0.001) * 1000) / 1000;
    undo();
    expect(last()).toEqual(['a']);
    redo();
    expect(last()).toEqual(['a']);
  });

  it('a Beat 1 anchor moved re-times every key onto the beat it had: no lane changed', () => {
    timed();
    setSongTempoMap([{ start: 0, bpm: 120 }, { start: 1, bpm: 90 }]);
    setSongTempoMap([{ start: 0, bpm: 120 }, { start: 1, bpm: 90, anchor: 1.2 }]);
    undo();
    expect(last()).toEqual([]);
  });

  it('an edit that threw under a tempo change, taken back: only the lane whose keys it wrote beyond the re-time', () => {
    timed();
    pushUndo();
    const step = undoTop();
    setTempoAndRetime([{ start: 0, bpm: 120 }, { start: 1, bpm: 90 }]);
    lane('b').keys[1][1] = 0.1;
    expect(rollbackLastUndo(step)).toBe(true);
    expect(last()).toEqual(['b']);
    expect(E.A!.tempoMap).toBeUndefined();
  });

  it('a tempo edit on a 200,000-key lane and a 512-range map: its undo and its redo stay inside the time bound, and change no lane', () => {
    timed(1200);
    const keys: KfPoint[] = Array.from({ length: 200_000 }, (_, i) => [i * 0.01, 0.5, 'linear'] as KfPoint);
    setTracks([{ id: 'gen', name: 'Generator', addr: '', color: '#fff', smooth: false, keys }, ...tracks()]);
    const map = Array.from({ length: 512 }, (_, i) => ({ start: i * 2, bpm: 90 + (i % 7) * 10 }));
    setSongTempoMap(map);
    const t0 = performance.now();
    undo(); redo();
    expect(performance.now() - t0).toBeLessThan(3000);
    expect(calls.slice(-2)).toEqual([[], []]);
    // and a key step on the last key on that map is still its lane's change
    pushUndo(); lane('gen').keys[199_999][1] = 0.9;
    undo();
    expect(last()).toEqual(['gen']);
  });
});

/** What setSongTempoMap does to the keys, inside a step the test pushed itself — every lane but `keep` re-timed. */
function setTempoAndRetime(ranges: TempoRange[], keep: string[] = []): void {
  const A = E.A!;
  const old = { beatDur: A.beatDur, tempoMap: A.tempoMap };
  applyTempoMap(A, ranges);
  songDataFor('changed-lanes').tempoMap = A.tempoMap;
  for (const tr of E.kfTracks) if (!keep.includes(tr.id)) for (const k of tr.keys) k[0] = secondsToBeat(A, beatToSeconds(old, k[0]));
}
