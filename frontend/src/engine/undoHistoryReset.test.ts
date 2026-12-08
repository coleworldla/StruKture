import { beforeEach, describe, expect, it } from 'vitest';
import { loadProject, newProject, serializeProject, useProject } from './project';
import { clearHistory, pushUndo, redoDepth, undo, undoDepth } from './notes';
import { allSongData, E, setActiveSong, setNotes, songDataFor, type SigNote } from './state';
import { useApp } from '@/store/app';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { usePrefs } from '@/persist/prefs';

/*
 * 0.24.0 — the history belongs to the project that made it. A song's id is its audio's SHA-256, the same in every
 * project, and the undo stack outlived a project switch: Ctrl+Z after opening project 2 gave back project 1's notes and
 * keys over project 2's song. Opening a project or starting a new one now empties undo and every song's redo.
 */
const SONG = 'song_same_audio';
const note = (id: string, start: number): SigNote => ({ id, lane: 0, start, dur: 1, label: id, velocity: 0.8, curve: 'hold' });
const ids = () => E.notes.map((n) => n.id);

beforeEach(() => {
  setFileStore(new MemoryFileStore());
  usePrefs.setState({ home: '/Users/test/Documents/StruKture', recent: [], lastProject: '' });
  useProject.setState({ path: '', name: '', dirty: false, started: false, loading: false });
  useApp.setState({ songs: [], activeSong: 0 });
  allSongData().clear();
  clearHistory();
  E.lanes = [{ name: 'Low', color: '#f00' }];
});

/** Project 1's song with an edit on it (one undo step) and an undone one (one redo step). */
function editInProjectOne() {
  setActiveSong(SONG);
  setNotes([note('p1', 0)]);
  pushUndo(); setNotes([note('p1', 0), note('p1-edit', 2)]);
  pushUndo(); setNotes([note('p1', 0), note('p1-edit', 2), note('p1-undone', 4)]);
  undo();
  expect(undoDepth()).toBe(1);
  expect(redoDepth(SONG)).toBe(1);
}

describe('a project switch empties the history', () => {
  it('a new project: no undo step, no redo step', async () => {
    editInProjectOne();
    await newProject();
    expect(undoDepth()).toBe(0);
    expect(redoDepth(SONG)).toBe(0);
    expect(redoDepth()).toBe(0);
  });

  it('project 2 opened with the same song: Ctrl+Z restores nothing of project 1', async () => {
    // project 2, saved earlier: the same song (the same id), its own notes
    useApp.getState().addSong({ name: 'Same song', dur: 30, bpm: 120, nEv: 0, source: '', id: SONG });
    songDataFor(SONG).notes = [note('p2', 8)];
    const projectTwo = JSON.parse(JSON.stringify(serializeProject()));
    // project 1 is the one open, edited
    editInProjectOne();
    await loadProject(projectTwo);
    expect(undoDepth()).toBe(0);
    expect(redoDepth(SONG)).toBe(0);
    setActiveSong(SONG);
    expect(ids()).toEqual(['p2']);
    expect(undo()).toBe(false);
    expect(ids()).toEqual(['p2']);                                   // project 1's notes never come over project 2's
  });
});
