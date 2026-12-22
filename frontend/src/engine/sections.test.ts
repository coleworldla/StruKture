import { beforeEach, describe, expect, it } from 'vitest';
import { clearSections, deleteSection, mergeWithNext, moveBoundary, moveSection, normalizeSections, parseTime, refreshSections, renameSection, resetSections, setSections, splitSectionAt, useSections } from './sections';
import { useProject } from './projectStore';
import { pushUndo, redo, redoDepth, undo, undoDepth } from './notes';
import { E, setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import type { Analysis } from './analysis';

function fakeAnalysis(): Analysis {
  const n = 600; // 20 s at 30 fps
  const energy = new Float32Array(n).map((_, i) => (i < 300 ? 0.2 : 0.8));
  const C = { full: energy, low: energy, bass: energy, mid: energy, high: energy, pitch: energy, energy, brightness: energy, vocal: energy, density: energy };
  const beats = Array.from({ length: 40 }, (_, i) => i * 0.5);
  return {
    dur: 20, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats, downbeats: beats.filter((_, i) => i % 4 === 0),
    events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [],
    sections: [{ start: 0, end: 8, e: 0.2, name: 'INTRO', color: '#7dd8ff' }, { start: 8, end: 14, e: 0.8, name: 'DROP', color: '#ff4d8f' }, { start: 14, end: 20, e: 0.5, name: 'OUTRO', color: '#ffc94d' }],
    bassNotes: [], totalBeats: 40,
  } as Analysis;
}

beforeEach(() => {
  const i = useApp.getState().addSong({ name: 'S', dur: 20, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[i];
  const d = songDataFor(song.id);
  d.analysis = fakeAnalysis();
  setActiveSong(song.id);
});

describe('sections editor', () => {
  it('moves a boundary with the minimum-length clamp and remembers the edit per song', () => {
    expect(moveBoundary(1, 10)).toBe(10);
    expect(E.A!.sections[0].end).toBe(10);
    expect(E.A!.sections[1].start).toBe(10);
    expect(moveBoundary(1, 0.2)).toBe(1);            // clamped to two beats after INTRO's start
    expect(moveBoundary(1, 13.9)).toBe(13);          // clamped to two beats before DROP's end
    expect(songDataFor(E.songId!).sectionsEdited).toBe(true);
    expect(songDataFor(E.songId!).sections).toBe(E.A!.sections);
  });

  it('slides a section with its duration intact and refreshes all three affected energies once', () => {
    const rev = useSections.getState().rev;
    const depth = undoDepth();
    useProject.setState({ dirty: false });
    expect(moveSection(1, 9)).toBe(9);
    expect(E.A!.sections.map((s) => [s.start, s.end])).toEqual([[0, 9], [9, 15], [15, 20]]);
    expect(E.A!.sections.map((s) => s.name)).toEqual(['INTRO', 'DROP', 'OUTRO']);
    expect(E.A!.sections[0].e).toBeCloseTo(0.2);
    expect(E.A!.sections[1].e).toBeCloseTo(0.7);
    expect(E.A!.sections[2].e).toBeCloseTo(0.8);
    expect(useSections.getState().rev).toBe(rev + 1);
    expect(undoDepth()).toBe(depth + 1);
    expect(songDataFor(E.songId!).sectionsEdited).toBe(true);
    expect(songDataFor(E.songId!).sections).toBe(E.A!.sections);
    expect(useProject.getState().dirty).toBe(true);
    expect(undo()).toBe(true);
    expect(E.A!.sections.map((s) => [s.start, s.end])).toEqual([[0, 8], [8, 14], [14, 20]]);
    expect(redo()).toBe(true);
    expect(E.A!.sections.map((s) => [s.start, s.end])).toEqual([[0, 9], [9, 15], [15, 20]]);
  });

  it('clamps a slide at both neighbours and allows subsequent pointer moves to share one undo step', () => {
    const depth = undoDepth();
    expect(moveSection(1, -100)).toBe(1);
    expect(E.A!.sections.map((s) => [s.start, s.end])).toEqual([[0, 1], [1, 7], [7, 20]]);
    expect(moveSection(1, 100, false)).toBe(13);
    expect(E.A!.sections.map((s) => [s.start, s.end])).toEqual([[0, 13], [13, 19], [19, 20]]);
    expect(undoDepth()).toBe(depth + 1);
    expect(undo()).toBe(true);
    expect(E.A!.sections.map((s) => [s.start, s.end])).toEqual([[0, 8], [8, 14], [14, 20]]);
  });

  it('leaves endpoint sections pinned and ignores unchanged or nonfinite positions without consuming redo', () => {
    renameSection(1, 'CHORUS');
    expect(undo()).toBe(true);
    const depth = undoDepth();
    const redos = redoDepth();
    const rev = useSections.getState().rev;
    const before = E.A!.sections.map((s) => ({ ...s }));
    useProject.setState({ dirty: false });
    expect(moveSection(0, 5)).toBe(0);
    expect(moveSection(2, 5)).toBe(14);
    expect(moveSection(1, 8)).toBe(8);
    for (const bad of [NaN, Infinity, -Infinity]) {
      expect(moveSection(1, bad)).toBe(8);
      expect(moveBoundary(1, bad)).toBe(8);
    }
    expect(E.A!.sections).toEqual(before);
    expect(undoDepth()).toBe(depth);
    expect(redoDepth()).toBe(redos);
    expect(useSections.getState().rev).toBe(rev);
    expect(useProject.getState().dirty).toBe(false);
    expect(redo()).toBe(true);
    expect(E.A!.sections[1].name).toBe('CHORUS');
  });

  it('keeps a boundary between two short loaded sections from crossing either outer edge', () => {
    setSections([
      { start: 0, end: 0.25, e: 0, name: 'A', color: '#000' },
      { start: 0.25, end: 0.5, e: 0, name: 'B', color: '#000' },
      { start: 0.5, end: 20, e: 0, name: 'C', color: '#000' },
    ]);
    const depth = undoDepth();
    expect(moveBoundary(1, -100)).toBe(0.25);
    expect(moveBoundary(1, 100)).toBe(0.25);
    expect(E.A!.sections.map((s) => [s.start, s.end])).toEqual([[0, 0.25], [0.25, 0.5], [0.5, 20]]);
    expect(undoDepth()).toBe(depth);
    expect(moveBoundary(2, 2)).toBe(2); // a short section can still grow
    expect(E.A!.sections.map((s) => [s.start, s.end])).toEqual([[0, 0.25], [0.25, 2], [2, 20]]);
  });

  it('does not shorten a loaded neighbour that is already below the minimum during a slide', () => {
    setSections([
      { start: 0, end: 0.25, e: 0, name: 'A', color: '#000' },
      { start: 0.25, end: 19.75, e: 0, name: 'B', color: '#000' },
      { start: 19.75, end: 20, e: 0, name: 'C', color: '#000' },
    ]);
    const depth = undoDepth();
    expect(moveSection(1, -100)).toBe(0.25);
    expect(moveSection(1, 100)).toBe(0.25);
    expect(E.A!.sections.map((s) => [s.start, s.end])).toEqual([[0, 0.25], [0.25, 19.75], [19.75, 20]]);
    expect(undoDepth()).toBe(depth);
  });

  it('splits, merges, deletes and renames, keeping the structure contiguous', () => {
    expect(splitSectionAt(4)).toBe(true);
    expect(E.A!.sections.map((s) => [s.start, s.end])).toEqual([[0, 4], [4, 8], [8, 14], [14, 20]]);
    expect(E.A!.sections[1].name).toBe('INTRO B');
    expect(splitSectionAt(4.3)).toBe(false);         // too close to a boundary
    expect(mergeWithNext(0)).toBe(true);
    expect(E.A!.sections).toHaveLength(3);
    expect(E.A!.sections[0].end).toBe(8);
    renameSection(1, '  the drop ');
    expect(E.A!.sections[1].name).toBe('the drop');
    expect(deleteSection(0)).toBe(true);             // first section: its range goes to the next
    expect(E.A!.sections[0].start).toBe(0);
    expect(deleteSection(1)).toBe(true);             // range joins the previous
    expect(E.A!.sections).toHaveLength(1);
    expect(E.A!.sections[0].end).toBe(20);
    expect(deleteSection(0)).toBe(false);            // never below one section
  });

  it('undo restores the previous structure and reset re-derives it from the analysis', () => {
    splitSectionAt(4);
    expect(E.A!.sections).toHaveLength(4);
    expect(undo()).toBe(true);
    expect(E.A!.sections).toHaveLength(3);
    expect(E.A!.sections[0].end).toBe(8);
    resetSections();
    expect(songDataFor(E.songId!).sectionsEdited).toBe(false);
    expect(E.A!.sections.length).toBeGreaterThan(0);
    expect(E.A!.sections[E.A!.sections.length - 1].end).toBe(20);
  });

  it('an undo and a redo give back whether the sections were edited by hand, not only the sections [0.64.0]', () => {
    const edited = () => songDataFor(E.songId!).sectionsEdited;
    pushUndo({ label: 'key' });                                 // an edit that leaves the sections alone
    expect(undo()).toBe(true);
    expect(edited()).toBeFalsy();                               // found by the analysis: re-derived with the next one
    moveBoundary(1, 10);
    expect(edited()).toBe(true);
    pushUndo({ label: 'key' });
    expect(undo()).toBe(true);
    expect(edited()).toBe(true);
    expect(undo()).toBe(true);
    expect(edited()).toBeFalsy();
    expect(redo()).toBe(true);
    expect(edited()).toBe(true);
  });

  it('clear leaves one section over the whole song (undoable) and refresh only re-renders', () => {
    const before = E.A!.sections.length;
    clearSections();
    expect(E.A!.sections).toHaveLength(1);
    expect(E.A!.sections[0]).toMatchObject({ start: 0, end: 20, name: 'SONG' });
    expect(songDataFor(E.songId!).sectionsEdited).toBe(true);
    expect(useProject.getState().dirty).toBe(true);
    expect(undo()).toBe(true);
    expect(E.A!.sections).toHaveLength(before);
    const rev = useSections.getState().rev;
    useProject.setState({ dirty: false });
    refreshSections();
    expect(useSections.getState().rev).toBe(rev + 1);
    expect(useProject.getState().dirty).toBe(false);          // a song switch is not an edit
  });

  it('normalises loaded sections and parses times', () => {
    setSections([{ start: 5, end: 99, e: 0, name: 'B', color: '#000' }, { start: 2, end: 3, e: 0, name: 'A', color: '#000' }]);
    expect(E.A!.sections.map((s) => [s.name, s.start, s.end])).toEqual([['A', 0, 5], ['B', 5, 20]]);
    expect(normalizeSections([], 10)).toEqual([]);
    expect(parseTime('1:23.5')).toBe(83.5);
    expect(parseTime('42')).toBe(42);
    expect(parseTime('x')).toBeNaN();
  });
});
