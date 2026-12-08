import { beforeEach, describe, expect, it } from 'vitest';
import { discardLastUndo, pushUndo, undo, undoDepth } from './notes';
import { E, setActiveSong, setNotes, songDataFor, type SigNote } from './state';
import { useApp } from '@/store/app';
import { logEntries } from '@/log/log';

/*
 * 0.23.1 round 3 (R3.2) — the undo stack is one list for the whole set, and round 1 made undo() refuse (without
 * popping) whenever the TOP step belonged to another song. In the everyday flow — edit song A, edit song B, back
 * to A — Ctrl+Z in A then refused forever, until the user went to B and undid B's edit. Undo now takes back the
 * topmost step of the ACTIVE song and leaves the other songs' steps where they are; it refuses only when a later
 * change of the whole project (the SIGNAL NOTES lanes, a lane operation over every song) would be undone with it.
 */
const note = (id: string, start: number, lane = 0): SigNote => ({ id, lane, start, dur: 1, label: id, velocity: 0.8, curve: 'hold' });
const ids = () => E.notes.map((n) => n.id);
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const logSince = (mark: number) => logEntries().filter((e) => e.id > mark);

beforeEach(() => {
  while (undoDepth()) discardLastUndo();
  E.lanes = [{ name: 'Low', color: '#f00' }, { name: 'Mid', color: '#0f0' }];
  useApp.setState({ songs: [
    { id: 'undo-x-a', name: 'Alpha', dur: 30, bpm: 120, nEv: 0, tcOffset: '00:00:00:00', source: '', jobs: { stems: '—', analyze: '—', midi: '—', cues: '—' } },
    { id: 'undo-x-b', name: 'Bravo', dur: 30, bpm: 120, nEv: 0, tcOffset: '00:00:00:00', source: '', jobs: { stems: '—', analyze: '—', midi: '—', cues: '—' } },
  ] });
  setActiveSong('undo-x-b'); setNotes([]);
  setActiveSong('undo-x-a'); setNotes([]);
});

describe('undo across songs takes back the active song\'s own last step', () => {
  it('A edit, B edit, back to A: Ctrl+Z undoes A — B\'s step survives and still undoes in B', () => {
    pushUndo(); setNotes([note('a1', 0)]);
    setActiveSong('undo-x-b');
    pushUndo(); setNotes([note('b1', 4)]);
    setActiveSong('undo-x-a');
    expect(undo()).toBe(true);
    expect(E.notes).toEqual([]);
    expect(undoDepth()).toBe(1);                                     // B's step is still there…
    expect(undo()).toBe(false);                                      // …and it is not A's to take
    expect(undoDepth()).toBe(1);
    setActiveSong('undo-x-b');
    expect(ids()).toEqual(['b1']);                                   // B was never touched by A's undo
    expect(undo()).toBe(true);
    expect(E.notes).toEqual([]);
    expect(undoDepth()).toBe(0);
  });

  it('interleaved edits come back in each song\'s own order', () => {
    pushUndo(); setNotes([note('a1', 0)]);
    setActiveSong('undo-x-b'); pushUndo(); setNotes([note('b1', 4)]);
    setActiveSong('undo-x-a'); pushUndo(); setNotes([note('a1', 0), note('a2', 2)]);
    setActiveSong('undo-x-b'); pushUndo(); setNotes([note('b1', 4), note('b2', 6)]);
    setActiveSong('undo-x-a');
    expect(undo()).toBe(true); expect(ids()).toEqual(['a1']);
    expect(undo()).toBe(true); expect(ids()).toEqual([]);
    expect(undo()).toBe(false);
    setActiveSong('undo-x-b');
    expect(ids()).toEqual(['b1', 'b2']);
    expect(undo()).toBe(true); expect(ids()).toEqual(['b1']);
    expect(undo()).toBe(true); expect(ids()).toEqual([]);
    expect(undoDepth()).toBe(0);
  });

  it('a song with no step of its own: refused, nothing popped, and the log says the steps belong to other songs', () => {
    pushUndo(); setNotes([note('a1', 0)]);
    setActiveSong('undo-x-b');
    const mark = lastLogId();
    expect(undo()).toBe(false);
    expect(undoDepth()).toBe(1);
    expect(logSince(mark).some((e) => e.level === 'warn' && /other songs?/.test(e.msg))).toBe(true);
  });
});

describe('a later change of the whole project is never undone from another song', () => {
  it('B added a SIGNAL NOTES lane on top of A\'s edit: Ctrl+Z in A refuses, pops nothing, and says to undo it in B first', () => {
    pushUndo(); setNotes([note('a1', 0)]);
    setActiveSong('undo-x-b');
    pushUndo(); E.lanes.push({ name: 'High', color: '#00f' });       // addLane: the lanes are the project's
    setActiveSong('undo-x-a');
    const mark = lastLogId();
    expect(undo()).toBe(false);
    expect(undoDepth()).toBe(2);
    expect(ids()).toEqual(['a1']);
    expect(E.lanes.map((l) => l.name)).toEqual(['Low', 'Mid', 'High']);
    expect(logSince(mark).some((e) => e.level === 'warn' && /a lane change made in Bravo sits on top — undo it there first/.test(e.msg))).toBe(true);
    // undone where it was made, A's step is A's again
    setActiveSong('undo-x-b');
    expect(undo()).toBe(true);
    expect(E.lanes).toHaveLength(2);
    setActiveSong('undo-x-a');
    expect(undo()).toBe(true);
    expect(E.notes).toEqual([]);
  });

  it('B\'s lane operation over every song (it carries every song\'s notes) on top of A\'s edit: refused', () => {
    pushUndo(); setNotes([note('a1', 0), note('a2', 2, 1)]);
    setActiveSong('undo-x-b');
    pushUndo({ allSongs: true });                                    // a lane moved: every song's notes remapped
    for (const [, d] of [['a', songDataFor('undo-x-a')], ['b', songDataFor('undo-x-b')]] as const) for (const n of d.notes) n.lane = 1 - n.lane;
    E.lanes.reverse();
    setActiveSong('undo-x-a');
    expect(undo()).toBe(false);
    expect(undoDepth()).toBe(2);
    expect(E.notes.map((n) => n.lane)).toEqual([1, 0]);             // A's notes stay as B's lane move left them
  });

  it('A\'s OWN lane change under B\'s later edit: refused too — undoing it would pull the lane out from under B\'s notes', () => {
    pushUndo(); E.lanes.push({ name: 'High', color: '#00f' });       // A adds a lane…
    setActiveSong('undo-x-b');
    pushUndo(); setNotes([note('b1', 0, 2)]);                        // …B puts a note on it
    setActiveSong('undo-x-a');
    const mark = lastLogId();
    expect(undo()).toBe(false);
    expect(E.lanes).toHaveLength(3);
    expect(undoDepth()).toBe(2);
    expect(logSince(mark).some((e) => e.level === 'warn' && /Bravo/.test(e.msg))).toBe(true);
  });

  it('B\'s edit changed only its own notes: A\'s older step is taken with the lanes as they are', () => {
    E.lanes[0].name = 'Low';
    pushUndo(); setNotes([note('a1', 0)]);
    setActiveSong('undo-x-b');
    pushUndo(); setNotes([note('b1', 4)]);
    setActiveSong('undo-x-a');
    expect(undo()).toBe(true);
    expect(E.lanes.map((l) => l.name)).toEqual(['Low', 'Mid']);
  });
});
