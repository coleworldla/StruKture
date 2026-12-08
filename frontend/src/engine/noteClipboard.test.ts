import { beforeEach, describe, expect, it, vi } from 'vitest';
import { E, setActiveSong, setNotes, songDataFor, type SigNote } from './state';
import type { Analysis } from './analysis';
import { applyTempoMap } from './tempoMap';
import { clearNoteClipboard, copyNotes, noteClipboardCount, pasteNotesAt, selectedNoteIds } from './noteClipboard';
import { undo, undoDepth } from './notes';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { useProject } from './projectStore';

function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [] };
}
const note = (id: string, start: number, lane = 0, dur = 1.5): SigNote => ({ id, start, lane, dur, label: id, velocity: 0.73, curve: 'hold' });

beforeEach(() => {
  clearNoteClipboard();
  songDataFor('clipboard-song').analysis = analysis(); setActiveSong('clipboard-song');
  E.lanes = [{ name: 'Low', color: '#f00' }, { name: 'Mid', color: '#0f0' }, { name: 'High', color: '#00f' }];
  setNotes([note('a', 2), { ...note('b', 4.3, 2, 0.75), curve: 'custom', kf: [[0, 0.2, 'easein'], [0.4, 0.9, 'stepped'], [1, 0]], auto: true }]);
  useApp.setState({ snSel: 'a', selLane: 'NOTE' }); usePrefs.setState({ snSnap: true, snGrid: 0.5 });
  applyTempoMap(E.A!, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.2, bpm: 120, anchor: 10.2 }]);
  useProject.setState({ dirty: false });
});

describe('whole Signal Notes clipboard', () => {
  it('copies a single or multi selection without dirtying the project or sharing custom shapes', () => {
    const beforeUndo = undoDepth();
    expect(selectedNoteIds()).toEqual(['a']); expect(copyNotes()).toBe(1);
    E.snMulti = new Set(['a', 'b', 'stale']); expect(selectedNoteIds()).toEqual(['a', 'b']);
    expect(copyNotes()).toBe(2); expect(noteClipboardCount()).toBe(2);
    expect(useProject.getState().dirty).toBe(false); expect(undoDepth()).toBe(beforeUndo);
    E.notes[1].kf![0][1] = 0.99; E.notes[1].velocity = 0.1;
    const pasted = pasteNotesAt(20.65);
    expect(pasted.map((n) => n.start)).toEqual([20.9, 23.2]);
    expect(pasted.map((n) => n.lane)).toEqual([0, 2]); expect(pasted.map((n) => n.dur)).toEqual([1.5, 0.75]);
    expect(pasted[1]).toMatchObject({ curve: 'custom', velocity: 0.73, label: 'b', auto: false });
    expect(pasted[1].kf).toEqual([[0, 0.2, 'easein'], [0.4, 0.9, 'stepped'], [1, 0]]);
    expect(pasted[1].kf).not.toBe(E.notes[1].kf); expect(pasted[1].kf![0]).not.toBe(E.notes[1].kf![0]);
    pasted[1].kf![0][1] = 0.8;
    expect(pasteNotesAt(32.4)[1].kf![0][1]).toBe(0.2);
  });

  it('adds all notes as one undo step and selects the new independent IDs', () => {
    copyNotes(['a', 'b']); const originals = JSON.parse(JSON.stringify(E.notes)), depth = undoDepth();
    const pasted = pasteNotesAt(24.4);
    expect(pasted).toHaveLength(2); expect(undoDepth()).toBe(depth + 1);
    expect(new Set(E.notes.map((n) => n.id)).size).toBe(4);
    expect(pasted.every((n) => n.id !== 'a' && n.id !== 'b')).toBe(true);
    expect(selectedNoteIds()).toEqual(pasted.map((n) => n.id));
    expect(songDataFor('clipboard-song').notes).toBe(E.notes);
    expect(undo()).toBe(true); expect(E.notes).toEqual(originals);
  });

  it('rejects overlap or insufficient room atomically, without changing notes or undo history', () => {
    copyNotes(['a', 'b']); const originals = JSON.stringify(E.notes), depth = undoDepth();
    for (const location of [2, 59, -1, NaN]) expect(pasteNotesAt(location)).toEqual([]);
    expect(JSON.stringify(E.notes)).toBe(originals); expect(undoDepth()).toBe(depth); expect(useProject.getState().dirty).toBe(false);
    E.lanes.pop(); expect(pasteNotesAt(20.4)).toEqual([]); expect(JSON.stringify(E.notes)).toBe(originals);
  });

  it('retains relative timing across tempo boundaries and permits notes flush against a neighbour', () => {
    copyNotes(['a', 'b']);
    setNotes([note('neighbour', 17, 0, 1.5)]);
    const pasted = pasteNotesAt(18.5);
    expect(pasted.map((n) => n.start)).toEqual([18.5, 20.8]);
    expect(pasted[1].start - pasted[0].start).toBeCloseTo(2.3);
    expect(pasted[1].dur).toBe(0.75);
  });

  it('pastes a detached pattern into another song while ignoring stale selected IDs', () => {
    copyNotes(['a']); songDataFor('other-song').analysis = analysis(); setActiveSong('other-song'); setNotes([]);
    expect(noteClipboardCount()).toBe(1); expect(selectedNoteIds()).toEqual([]); expect(pasteNotesAt(20)).toHaveLength(1);
    setActiveSong('clipboard-song'); expect(noteClipboardCount()).toBe(1); expect(pasteNotesAt(20.4)).toHaveLength(1);
  });

  it('reveals the full pasted pattern when the note editor was zoomed elsewhere', () => {
    copyNotes(['a', 'b']); E.snZoom = 30; E.snOff = 0;
    const pasted = pasteNotesAt(20.4), end = pasted[1].start + pasted[1].dur;
    expect(E.snOff).toBeLessThanOrEqual(pasted[0].start);
    expect(E.snOff + E.A!.totalBeats / E.snZoom).toBeGreaterThanOrEqual(end);
  });

  it('honors a disabled magnet and creates collision-free IDs even with a repeated random value', () => {
    copyNotes(['a', 'b']); usePrefs.setState({ snSnap: false });
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      E.notes.push(note('sn0', 50));
      const pasted = pasteNotesAt(20.123);
      expect(pasted[0].start).toBe(20.12); expect(pasted[1].start - pasted[0].start).toBeCloseTo(2.3);
      expect(new Set(E.notes.map((n) => n.id)).size).toBe(E.notes.length);
    } finally { random.mockRestore(); }
  });
});
