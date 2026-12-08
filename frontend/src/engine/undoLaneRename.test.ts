import { beforeEach, describe, expect, it } from 'vitest';
import { addLane, discardLastUndo, pushUndo, renameLane, undo, undoDepth } from './notes';
import { E, setActiveSong, setNotes, type SigNote } from './state';
import { useApp, type Song } from '@/store/app';
import { logEntries } from '@/log/log';

/*
 * 0.23.1 — undo in one song blamed another for a lane rename. undo() read any gap between the lanes the topmost other
 * song's step was taken with and the lanes NOW as that song's lane change — but a SIGNAL NOTES lane rename takes no
 * undo step (renameLane runs on every keystroke of the lane-name input), so renaming a lane in Alpha and pressing
 * Ctrl+Z there refused Alpha's own step with 'a lane change made in Bravo sits on top', Bravo having changed no lane.
 * Each step now records the lanes its edit left behind (when the next step is pushed, when the active song changes,
 * when a lane is renamed with no step of its own), and a step's lane change is judged by those: an edit made with no
 * step is nobody's step.
 */
const note = (id: string, start: number, lane = 0): SigNote => ({ id, lane, start, dur: 1, label: id, velocity: 0.8, curve: 'hold' });
const ids = () => E.notes.map((n) => n.id);
const names = () => E.lanes.map((l) => l.name);
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const warnsSince = (mark: number) => logEntries().filter((e) => e.id > mark && e.level === 'warn').map((e) => e.msg);
const song = (id: string, name: string): Song => ({ id, name, dur: 30, bpm: 120, nEv: 0, tcOffset: '00:00:00:00', source: '', jobs: { stems: '—', analyze: '—', midi: '—', cues: '—' } });
const A = 'undo-r-a', B = 'undo-r-b', C = 'undo-r-c';

beforeEach(() => {
  while (undoDepth()) discardLastUndo();
  E.lanes = [{ name: 'Low', color: '#f00' }, { name: 'Mid', color: '#0f0' }];
  useApp.setState({ songs: [song(A, 'Alpha'), song(B, 'Bravo'), song(C, 'Charlie')] });
  setActiveSong(C); setNotes([]);
  setActiveSong(B); setNotes([]);
  setActiveSong(A); setNotes([]);
});

describe('a lane renamed with no undo step is nobody\'s lane change', () => {
  it('the review case: renamed in Alpha after Bravo\'s edit — Ctrl+Z in Alpha undoes Alpha, and blames nobody', () => {
    pushUndo(); setNotes([note('a1', 0)]);
    setActiveSong(B);
    pushUndo(); setNotes([note('b1', 4)]);
    setActiveSong(A);
    renameLane(0, 'K'); renameLane(0, 'Ki'); renameLane(0, 'Kick');          // a keystroke at a time
    const mark = lastLogId();
    expect(undo()).toBe(true);                                                 // was false: 'a lane change made in Bravo sits on top'
    expect(ids()).toEqual([]);
    expect(warnsSince(mark)).toEqual([]);
    expect(names()).toEqual(['Kick', 'Mid']);                                  // Alpha's step changed no lane: the rename typed since stays
    expect(undoDepth()).toBe(1);
    setActiveSong(B);
    expect(ids()).toEqual(['b1']);
    expect(undo()).toBe(true);
    expect(E.notes).toEqual([]);
  });

  it('a rename typed in Bravo after its own edit survives Alpha\'s undo and Bravo\'s: no step took it, no step gives it back', () => {
    pushUndo(); setNotes([note('a1', 0)]);
    setActiveSong(B);
    pushUndo(); setNotes([note('b1', 4)]);
    renameLane(0, 'Kick');
    setActiveSong(A);
    expect(undo()).toBe(true);
    expect(ids()).toEqual([]);
    expect(names()).toEqual(['Kick', 'Mid']);
    setActiveSong(B);
    expect(undo()).toBe(true);
    expect(E.notes).toEqual([]);
    expect(names()).toEqual(['Kick', 'Mid']);
  });

  it('a step that changed the lanes still gives them back', () => {
    pushUndo(); addLane();
    expect(E.lanes.length).toBe(3);
    expect(undo()).toBe(true);
    expect(names()).toEqual(['Low', 'Mid']);
  });

  it('renamed in Bravo after its own edit: Bravo\'s step changed no lane either', () => {
    pushUndo(); setNotes([note('a1', 0)]);
    setActiveSong(B);
    pushUndo(); setNotes([note('b1', 4)]);
    renameLane(1, 'Snare');
    setActiveSong(A);
    const mark = lastLogId();
    expect(undo()).toBe(true);
    expect(ids()).toEqual([]);
    expect(warnsSince(mark)).toEqual([]);
  });

  it('renamed in Alpha between its own edit and Bravo\'s: Alpha\'s step is still only a note', () => {
    pushUndo(); setNotes([note('a1', 0)]);
    renameLane(0, 'Kick');
    setActiveSong(B);
    pushUndo(); setNotes([note('b1', 4)]);
    setActiveSong(A);
    const mark = lastLogId();
    expect(undo()).toBe(true);                                                 // was refused: 'the lanes changed after this song's last edit…'
    expect(ids()).toEqual([]);
    expect(warnsSince(mark)).toEqual([]);
  });
});

describe('a real lane change on top still refuses — and names the song that made it', () => {
  it('Bravo added a lane, Alpha renamed one since: refused, Bravo named, nothing popped', () => {
    pushUndo(); setNotes([note('a1', 0)]);
    setActiveSong(B);
    addLane();
    setActiveSong(A);
    renameLane(0, 'Kick');
    const mark = lastLogId();
    expect(undo()).toBe(false);
    expect(undoDepth()).toBe(2);
    expect(ids()).toEqual(['a1']);
    expect(names()).toEqual(['Kick', 'Mid', 'Lane 3']);
    expect(warnsSince(mark)).toEqual(['undo: a lane change made in Bravo sits on top — undo it there first']);
  });

  it('Bravo changed notes, Charlie added a lane on top: the refusal names Charlie, never Bravo', () => {
    pushUndo(); setNotes([note('a1', 0)]);
    setActiveSong(B);
    pushUndo(); setNotes([note('b1', 4)]);
    setActiveSong(C);
    addLane();
    renameLane(2, 'High');
    setActiveSong(A);
    const mark = lastLogId();
    expect(undo()).toBe(false);
    expect(undoDepth()).toBe(3);
    const warns = warnsSince(mark);
    expect(warns).toEqual(['undo: a lane change made in Charlie sits on top — undo it there first']);
    expect(warns.join()).not.toContain('Bravo');
  });

  it('Alpha\'s OWN lane change under Bravo\'s note: refused — and the text says the lane change is Alpha\'s', () => {
    addLane();                                                                  // Alpha adds a lane…
    renameLane(2, 'High');
    setActiveSong(B);
    pushUndo(); setNotes([note('b1', 0, 2)]);                                   // …Bravo puts a note on it
    setActiveSong(A);
    const mark = lastLogId();
    expect(undo()).toBe(false);
    expect(E.lanes).toHaveLength(3);
    expect(undoDepth()).toBe(2);
    const warns = warnsSince(mark);
    expect(warns).toHaveLength(1);
    expect(warns[0]).toMatch(/this song's last edit changed the lanes.*Bravo/);
    expect(warns[0]).not.toMatch(/lane change made in Bravo/);
  });

  it('a step given back with nothing changed leaves the step under it open: a lane change made after still counts', () => {
    pushUndo();                                                                  // Alpha's step, its edit still under way…
    pushUndo(); discardLastUndo();                                               // …when a call that changed nothing takes and gives back one
    E.lanes.push({ name: 'High', color: '#00f' });                               // the edit goes on: a lane
    setActiveSong(B);
    pushUndo(); setNotes([note('b1', 0, 2)]);
    setActiveSong(A);
    expect(undo()).toBe(false);                                                  // undoing it would pull the lane out from under b1
    expect(E.lanes).toHaveLength(3);
  });
});
