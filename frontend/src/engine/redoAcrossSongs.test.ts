import { beforeEach, describe, expect, it } from 'vitest';
import { addLane, clearHistory, pushUndo, redo, redoDepth, renameLane, undo, undoDepth } from './notes';
import { deleteLane } from './lanes';
import { E, setActiveSong, setNotes, songDataFor, type SigNote } from './state';
import { useApp, type Song } from '@/store/app';
import { logEntries } from '@/log/log';

/*
 * 0.24.0 — redo across songs, mirroring undoAcrossSongs.test.ts and undoRefused.test.ts: each song has its own redo
 * stack, so Ctrl+Y in A redoes only A's undo, and a song with none says the redo steps left belong to other songs. A
 * SIGNAL NOTES lane rename (it takes no step) survives a redo that does not give the lanes back, and a redone step reads
 * as over for the lane-change rule of a later undo.
 */
const note = (id: string, start: number, lane = 0): SigNote => ({ id, lane, start, dur: 1, label: id, velocity: 0.8, curve: 'hold' });
const ids = () => E.notes.map((n) => n.id);
const names = () => E.lanes.map((l) => l.name);
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const logSince = (mark: number) => logEntries().filter((e) => e.id > mark);
const warnsSince = (mark: number) => logSince(mark).filter((e) => e.level === 'warn').map((e) => e.msg);
const song = (id: string, name: string): Song => ({ id, name, dur: 30, bpm: 120, nEv: 0, tcOffset: '00:00:00:00', source: '', jobs: { stems: '—', analyze: '—', midi: '—', cues: '—' } });
const A = 'redo-x-a', B = 'redo-x-b', C = 'redo-x-c';

beforeEach(() => {
  clearHistory();
  E.lanes = [{ name: 'Low', color: '#f00' }, { name: 'Mid', color: '#0f0' }];
  useApp.setState({ songs: [song(A, 'Alpha'), song(B, 'Bravo'), song(C, 'Charlie')] });
  setActiveSong(C); setNotes([]);
  setActiveSong(B); setNotes([]);
  setActiveSong(A); setNotes([]);
});

describe('redo across songs puts back the active song\'s own undo', () => {
  it('A edit, B edit, back to A: undo and redo A — B\'s step stays B\'s, and B undoes and redoes its own', () => {
    pushUndo(); setNotes([note('a1', 0)]);
    setActiveSong(B);
    pushUndo(); setNotes([note('b1', 4)]);
    setActiveSong(A);
    expect(undo()).toBe(true);
    expect(ids()).toEqual([]);
    expect(redoDepth()).toBe(1);
    expect(redoDepth(B)).toBe(0);
    expect(redo()).toBe(true);
    expect(ids()).toEqual(['a1']);
    expect(undoDepth()).toBe(2);
    setActiveSong(B);
    expect(ids()).toEqual(['b1']);                                   // B was never touched by A's undo or redo
    expect(undo()).toBe(true);
    expect(E.notes).toEqual([]);
    expect(redo()).toBe(true);
    expect(ids()).toEqual(['b1']);
  });

  it('interleaved edits come back in each song\'s own order, undone and redone', () => {
    pushUndo(); setNotes([note('a1', 0)]);
    setActiveSong(B); pushUndo(); setNotes([note('b1', 4)]);
    setActiveSong(A); pushUndo(); setNotes([note('a1', 0), note('a2', 2)]);
    setActiveSong(B); pushUndo(); setNotes([note('b1', 4), note('b2', 6)]);
    setActiveSong(A);
    undo(); undo();
    expect(ids()).toEqual([]);
    setActiveSong(B);
    undo(); undo();
    expect(ids()).toEqual([]);
    setActiveSong(A);
    expect(redo()).toBe(true); expect(ids()).toEqual(['a1']);
    expect(redo()).toBe(true); expect(ids()).toEqual(['a1', 'a2']);
    expect(redo()).toBe(false);
    setActiveSong(B);
    expect(redoDepth()).toBe(2);
    expect(redo()).toBe(true); expect(ids()).toEqual(['b1']);
    expect(redo()).toBe(true); expect(ids()).toEqual(['b1', 'b2']);
    expect(undoDepth()).toBe(4);
  });

  it('redo in A after a switch to B and back; Ctrl+Y in B says the redo steps left belong to other songs', () => {
    pushUndo(); setNotes([note('a1', 0)]);
    undo();
    setActiveSong(B);
    const mark = lastLogId();
    expect(redo()).toBe(false);
    expect(logSince(mark).some((e) => e.msg === 'redo: nothing to redo in this song — the redo steps left belong to other songs')).toBe(true);
    expect(redoDepth(A)).toBe(1);
    setActiveSong(A);
    expect(redo()).toBe(true);
    expect(ids()).toEqual(['a1']);
    const mark2 = lastLogId();
    expect(redo()).toBe(false);
    expect(logSince(mark2).some((e) => e.msg === 'redo: nothing to redo')).toBe(true);
  });

  it('three undos on A, three refused redos on B, back on A the three redo steps are all still there', () => {
    for (let i = 0; i < 3; i++) { pushUndo(); setNotes([...E.notes, note(`n${i}`, i * 2)]); }
    undo(); undo(); undo();
    expect(redoDepth()).toBe(3);
    setActiveSong(B); setNotes([note('b-own', 4)]);
    for (let i = 0; i < 3; i++) expect(redo()).toBe(false);
    expect(ids()).toEqual(['b-own']);                                // a refused redo changes nothing in its song
    setActiveSong(A);
    expect(redoDepth()).toBe(3);
    expect(redo()).toBe(true); expect(ids()).toEqual(['n0']);
    expect(redo()).toBe(true); expect(ids()).toEqual(['n0', 'n1']);
    expect(redo()).toBe(true); expect(ids()).toEqual(['n0', 'n1', 'n2']);
  });
});

describe('what belongs to the whole project', () => {
  it('B added a lane after A\'s undo: A\'s redo of a notes step is taken, and the lane stays', () => {
    pushUndo(); setNotes([note('a1', 0)]);
    undo();
    setActiveSong(B);
    addLane();
    setActiveSong(A);
    expect(redo()).toBe(true);
    expect(ids()).toEqual(['a1']);
    expect(names()).toEqual(['Low', 'Mid', 'Lane 3']);
  });

  it('B\'s lane operation over every song after A\'s undo: A\'s redo is over (a lane operation ends every song\'s redo)', () => {
    pushUndo(); setNotes([note('a1', 0), note('a2', 2, 1)]);
    undo();
    setActiveSong(B);
    pushUndo({ allSongs: true });
    for (const d of [songDataFor(A), songDataFor(B)]) for (const n of d.notes) n.lane = 1 - n.lane;
    E.lanes.reverse();
    setActiveSong(A);
    const mark = lastLogId();
    expect(redo()).toBe(false);
    expect(ids()).toEqual([]);
    expect(logSince(mark).some((e) => e.msg === 'redo: nothing to redo')).toBe(true);
  });

  it('A\'s OWN lane change undone, then B\'s note on the lanes as they are: A\'s redo gives the lane back', () => {
    addLane();                                                       // Alpha adds a lane…
    expect(undo()).toBe(true);                                       // …and takes it back
    expect(names()).toEqual(['Low', 'Mid']);
    setActiveSong(B);
    pushUndo(); setNotes([note('b1', 0, 1)]);
    setActiveSong(A);
    expect(redo()).toBe(true);
    expect(names()).toEqual(['Low', 'Mid', 'Lane 3']);
    setActiveSong(B);
    expect(ids()).toEqual(['b1']);
  });

  it('A\'s lane change undone, then a lane renamed in B: A\'s redo is refused — it would name the lane back', () => {
    addLane();
    undo();
    setActiveSong(B);
    renameLane(0, 'Kick');
    setActiveSong(A);
    const mark = lastLogId();
    expect(redo()).toBe(false);
    expect(names()).toEqual(['Kick', 'Mid']);
    expect(warnsSince(mark)[0]).toMatch(/^redo refused — the song changed since that undo/);
    expect(redoDepth()).toBe(0);
  });

  it('B\'s edit changed only its own notes: A\'s redo is taken with the lanes as they are', () => {
    pushUndo(); setNotes([note('a1', 0)]);
    undo();
    setActiveSong(B);
    pushUndo(); setNotes([note('b1', 4)]);
    setActiveSong(A);
    expect(redo()).toBe(true);
    expect(ids()).toEqual(['a1']);
    expect(names()).toEqual(['Low', 'Mid']);
  });
});

describe('a notes redo onto lanes that are no longer the lanes its notes sit on is refused', () => {
  // A redo of a notes-only step leaves the lane list out of its song check (it gives no lanes back), and an undo in
  // ANOTHER song can change that list with this song's notes untouched: an add-lane undone, a lane deleted or moved and
  // undone. The redo then wrote its notes back by index onto a lane that is gone (an orphan note, saved but never drawn)
  // or onto another lane (another signal.<n> output). It is now refused, with the usual reason.
  const REFUSED = /^redo refused — the song changed since that undo/;
  const noteLanesExist = () => E.notes.every((n) => n.lane < E.lanes.length);

  it('A adds a lane, B notes on it and undoes, A undoes the lane: B\'s redo is refused and B\'s notes stay as they are', () => {
    addLane();                                                       // Alpha: Lane 3
    setActiveSong(B);
    pushUndo(); setNotes([note('b1', 0, 2)]);                        // Bravo: a note on Lane 3
    expect(undo()).toBe(true);
    setActiveSong(A);
    expect(undo()).toBe(true);                                       // Lane 3 goes (nothing of Bravo's on top)
    expect(names()).toEqual(['Low', 'Mid']);
    setActiveSong(B);
    const mark = lastLogId();
    expect(redo()).toBe(false);
    expect(warnsSince(mark)[0]).toMatch(REFUSED);
    expect(ids()).toEqual([]);
    expect(noteLanesExist()).toBe(true);
    expect(redoDepth()).toBe(0);
  });

  it('A deletes MID, B notes on HIGH (index 1) and undoes, A undoes the delete: B\'s redo is refused — it would land on MID', () => {
    E.lanes = [{ name: 'Low', color: '#f00' }, { name: 'Mid', color: '#0f0' }, { name: 'High', color: '#00f' }];
    expect(deleteLane(1)).toBe(true);                                // Alpha, over every song
    expect(names()).toEqual(['Low', 'High']);
    setActiveSong(B);
    pushUndo(); setNotes([note('b1', 0, 1)]);                        // on HIGH
    expect(undo()).toBe(true);
    setActiveSong(A);
    expect(undo()).toBe(true);                                       // MID is back at index 1
    expect(names()).toEqual(['Low', 'Mid', 'High']);
    setActiveSong(B);
    const mark = lastLogId();
    expect(redo()).toBe(false);
    expect(warnsSince(mark)[0]).toMatch(REFUSED);
    expect(ids()).toEqual([]);
    expect(redoDepth()).toBe(0);
  });

  it('A adds a lane, B notes on LOW and undoes, A undoes the lane: B\'s redo is taken — its note\'s lane never moved', () => {
    addLane();
    setActiveSong(B);
    pushUndo(); setNotes([note('b1', 0, 0)]);
    expect(undo()).toBe(true);
    setActiveSong(A);
    expect(undo()).toBe(true);
    setActiveSong(B);
    expect(redo()).toBe(true);
    expect(ids()).toEqual(['b1']);
    expect(E.notes[0].lane).toBe(0);
  });

  it('one song: add a lane, a note on it, Ctrl+Z twice, Ctrl+Y twice — the lane and its note come back', () => {
    addLane();
    pushUndo(); setNotes([note('a1', 0, 2)]);
    expect(undo()).toBe(true);
    expect(undo()).toBe(true);
    expect(names()).toEqual(['Low', 'Mid']);
    expect(redo()).toBe(true);
    expect(names()).toEqual(['Low', 'Mid', 'Lane 3']);
    expect(redo()).toBe(true);
    expect(ids()).toEqual(['a1']);
    expect(E.notes[0].lane).toBe(2);
  });

  it('a plain notes redo with no lane change still works, and a rename of the note\'s own lane is no lane change', () => {
    pushUndo(); setNotes([note('a1', 0, 1)]);
    undo();
    setActiveSong(B); renameLane(1, 'Snare'); setActiveSong(A);
    const mark = lastLogId();
    expect(redo()).toBe(true);
    expect(ids()).toEqual(['a1']);
    expect(names()).toEqual(['Low', 'Snare']);
    expect(warnsSince(mark)).toEqual([]);
  });
});

describe('a SIGNAL NOTES lane renamed (no step of its own) is nobody\'s step — for redo too', () => {
  it('undo, rename a lane, redo: the notes come back and the rename stays', () => {
    pushUndo(); setNotes([note('a1', 0)]);
    undo();
    renameLane(0, 'K'); renameLane(0, 'Kick');                       // a keystroke at a time
    const mark = lastLogId();
    expect(redo()).toBe(true);
    expect(ids()).toEqual(['a1']);
    expect(names()).toEqual(['Kick', 'Mid']);
    expect(warnsSince(mark)).toEqual([]);
  });

  it('redo in A, a rename, an edit in B, back to A: Ctrl+Z undoes A — not refused, no warning', () => {
    pushUndo(); setNotes([note('a1', 0)]);
    undo();
    expect(redo()).toBe(true);
    renameLane(1, 'Snare');
    setActiveSong(B);
    pushUndo(); setNotes([note('b1', 4)]);
    setActiveSong(A);
    const mark = lastLogId();
    expect(undo()).toBe(true);
    expect(ids()).toEqual([]);
    expect(names()).toEqual(['Low', 'Snare']);
    expect(warnsSince(mark)).toEqual([]);
    setActiveSong(B);
    expect(ids()).toEqual(['b1']);
  });

  it('a redone lane change still reads as one: A\'s redone add-lane under B\'s note refuses A\'s undo, naming Bravo', () => {
    addLane();
    undo();
    expect(redo()).toBe(true);
    expect(names()).toEqual(['Low', 'Mid', 'Lane 3']);
    setActiveSong(B);
    pushUndo(); setNotes([note('b1', 0, 2)]);
    setActiveSong(A);
    const mark = lastLogId();
    expect(undo()).toBe(false);
    expect(warnsSince(mark)[0]).toMatch(/this song's last edit changed the lanes.*Bravo/);
    expect(names()).toHaveLength(3);
  });
});
