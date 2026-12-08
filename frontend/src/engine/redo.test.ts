import { beforeEach, describe, expect, it } from 'vitest';
import { clearHistory, discardLastUndo, pushUndo, redo, redoDepth, undo, undoDepth } from './notes';
import { setSongTempoMap } from './tempo';
import { moveLaneTo } from './lanes';
import { E, allSongData, setActiveSong, setNotes, songDataFor, type KfPoint, type SigNote } from './state';
import type { Analysis } from './analysis';
import { useApp } from '@/store/app';
import { logEntries } from '@/log/log';

/*
 * 0.24.0 — REDO. An undo puts what it took away on the song's redo stack; Ctrl+Y puts it back as one new undo step. A
 * new edit ends the redo — but an edit that changes nothing (a push given back: edit() of nothing, a refused box
 * stretch, a nudge onto a cut) must not: the redo it set aside comes back with the step.
 */
const note = (id: string, start: number, lane = 0): SigNote => ({ id, lane, start, dur: 1, label: id, velocity: 0.8, curve: 'hold' });
const ids = () => E.notes.map((n) => n.id);
const beats = () => E.kfTracks[0].keys.map((k) => k[0]);
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const logSince = (mark: number) => logEntries().filter((e) => e.id > mark);
function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60,
    beats: Array.from({ length: 60 }, (_, i) => i / 2 + 0.1), downbeats: [0.1, 2.1],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [],
    sections: [{ start: 0, end: 30, name: 'Song', e: 0.5, color: '#fff' }], bassNotes: [] } as Analysis;
}

beforeEach(() => {
  clearHistory();
  allSongData().clear();
  useApp.setState({ songs: [] });
  E.lanes = [{ name: 'Low', color: '#f00' }, { name: 'Mid', color: '#0f0' }];
  for (const id of ['redo-b', 'redo-a']) {
    songDataFor(id).analysis = analysis();
    setActiveSong(id);
    setNotes([]);
    E.kfTracks = [{ id: 'dim', name: 'Dimmer', addr: '/dim', color: '#f0f', smooth: false, keys: [[4, 0.2, 'linear'], [8, 0.8, 'linear']] as KfPoint[] }];
    songDataFor(id).kfTracks = E.kfTracks;
    E.paramGroups = []; songDataFor(id).paramGroups = [];
  }
});

describe('redo puts back what an undo took', () => {
  it('keys, notes and cues: edit, undo, redo — the depths follow, and a new edit after an undo ends the redo', () => {
    pushUndo({ label: 'move' });
    E.kfTracks[0].keys[1][0] = 10;
    setNotes([note('n1', 2)]);
    E.cues.push({ id: 'c1', t: 3, name: 'GO', dept: 'lighting', notes: '' });
    expect(undoDepth()).toBe(1);
    expect(redoDepth()).toBe(0);
    expect(undo()).toBe(true);
    expect(beats()).toEqual([4, 8]);
    expect(ids()).toEqual([]);
    expect(E.cues).toEqual([]);
    expect(undoDepth()).toBe(0);
    expect(redoDepth()).toBe(1);
    const mark = lastLogId();
    expect(redo()).toBe(true);
    expect(beats()).toEqual([4, 10]);
    expect(ids()).toEqual(['n1']);
    expect(E.cues.map((c) => c.name)).toEqual(['GO']);
    expect(undoDepth()).toBe(1);
    expect(redoDepth()).toBe(0);
    expect(logSince(mark).map((e) => e.msg)).toContain('redo · move · 0 more to redo');
    // and back again: the redone step is an ordinary step
    expect(undo()).toBe(true);
    expect(beats()).toEqual([4, 8]);
    expect(redoDepth()).toBe(1);
    // a new edit: the redo is over
    pushUndo(); setNotes([note('n2', 6)]);
    expect(redoDepth()).toBe(0);
    expect(redo()).toBe(false);
    expect(ids()).toEqual(['n2']);
  });

  it('two undos, two redos: in order, each one step', () => {
    pushUndo(); setNotes([note('n1', 0)]);
    pushUndo(); setNotes([note('n1', 0), note('n2', 2)]);
    undo(); undo();
    expect(ids()).toEqual([]);
    expect(redoDepth()).toBe(2);
    redo();
    expect(ids()).toEqual(['n1']);
    redo();
    expect(ids()).toEqual(['n1', 'n2']);
    expect(undoDepth()).toBe(2);
    expect(redo()).toBe(false);
  });

  it('a push given back (an edit() that changed nothing) after an undo leaves the redo where it was', () => {
    pushUndo(); setNotes([note('n1', 0)]);
    undo();
    expect(redoDepth()).toBe(1);
    pushUndo();                                                      // edit(): the snapshot…
    expect(redoDepth()).toBe(0);                                     // (set aside while the edit is under way)
    discardLastUndo();                                               // …and the edit changed nothing
    expect(redoDepth()).toBe(1);
    expect(undoDepth()).toBe(0);
    expect(redo()).toBe(true);
    expect(ids()).toEqual(['n1']);
  });

  it('the review sequence: undo, a drag, undo, a refused box stretch — Ctrl+Y redoes the DRAG, not the older step', () => {
    pushUndo({ label: 'older' }); E.kfTracks[0].keys[0][1] = 0.5;   // the older step
    undo();
    expect(E.kfTracks[0].keys[0][1]).toBe(0.2);
    pushUndo({ label: 'drag 1 key · Dimmer' }); E.kfTracks[0].keys[1][0] = 12;   // a drag, committed
    undo();
    expect(beats()).toEqual([4, 8]);
    pushUndo(); discardLastUndo();                                   // a box stretch refused (it would stack a third key)
    expect(redoDepth()).toBe(1);
    const mark = lastLogId();
    expect(redo()).toBe(true);
    expect(beats()).toEqual([4, 12]);                                // the drag…
    expect(E.kfTracks[0].keys[0][1]).toBe(0.2);                      // …never the older step
    expect(logSince(mark).some((e) => /^redo · drag 1 key · Dimmer/.test(e.msg))).toBe(true);
    expect(redo()).toBe(false);
  });

  it('push, Ctrl+Z, a refused nudge (push, given back), then redo works', () => {
    pushUndo(); E.kfTracks[0].keys[0][0] = 5;
    undo();
    pushUndo(); discardLastUndo();                                   // the nudge onto a cut: nothing moved
    expect(redo()).toBe(true);
    expect(beats()).toEqual([5, 8]);
  });

  it('a lane operation (every song\'s notes) ends every song\'s redo — and given back, gives them all back', () => {
    pushUndo(); setNotes([note('a1', 0)]);
    undo();
    setActiveSong('redo-b');
    pushUndo(); setNotes([note('b1', 0)]);
    undo();
    expect(redoDepth('redo-a')).toBe(1);
    expect(redoDepth('redo-b')).toBe(1);
    pushUndo({ allSongs: true });                                    // lanes.ts: a lane moved or deleted
    expect(redoDepth('redo-a')).toBe(0);
    expect(redoDepth('redo-b')).toBe(0);
    discardLastUndo();                                               // (it changed nothing after all)
    expect(redoDepth('redo-a')).toBe(1);
    expect(redoDepth('redo-b')).toBe(1);
    moveLaneTo(0, 1);                                                // a real one: the redo is over, everywhere
    expect(redoDepth('redo-a')).toBe(0);
    expect(redoDepth('redo-b')).toBe(0);
    expect(E.lanes.map((l) => l.name)).toEqual(['Mid', 'Low']);
  });

  it('a lane operation undone and redone: the lanes and every song\'s notes go back and forth together', () => {
    setNotes([note('a1', 0, 0)]);
    setActiveSong('redo-b'); setNotes([note('b1', 0, 1)]);
    moveLaneTo(0, 1);
    expect(E.notes.map((n) => n.lane)).toEqual([0]);
    expect(undo()).toBe(true);
    expect(E.lanes.map((l) => l.name)).toEqual(['Low', 'Mid']);
    expect(songDataFor('redo-a').notes.map((n) => n.lane)).toEqual([0]);
    expect(redo()).toBe(true);
    expect(E.lanes.map((l) => l.name)).toEqual(['Mid', 'Low']);
    expect(E.notes.map((n) => n.lane)).toEqual([0]);
    expect(songDataFor('redo-a').notes.map((n) => n.lane)).toEqual([1]);
  });

  it('a tempo edit redone goes through applyTempoMap: the beat grid is rebuilt, the keys move with it again', () => {
    E.kfTracks[0].keys = [[18, 0], [30, 1], [42, 0]];
    const oldGrid = [...E.A!.beats];
    setSongTempoMap([{ start: 0, bpm: 120 }, { start: 10, bpm: 60 }, { start: 20, bpm: 180 }]);
    expect(beats()).toEqual([18, 25, 33]);
    const tempoGrid = [...E.A!.beats];
    expect(undo()).toBe(true);
    expect(E.A!.tempoMap).toBeUndefined();
    expect(E.A!.beats).toEqual(oldGrid);
    expect(beats()).toEqual([18, 30, 42]);
    expect(redo()).toBe(true);
    expect(E.A!.tempoMap).toEqual([{ start: 0, bpm: 120 }, { start: 10, bpm: 60 }, { start: 20, bpm: 180 }]);
    expect(E.A!.beats).toEqual(tempoGrid);
    expect(E.A!.beats).toContain(15);
    expect(E.A!.beats).toContain(21);
    expect(E.A!.totalBeats).toBe(60);
    expect(songDataFor('redo-a').tempoMap).toEqual(E.A!.tempoMap);
    expect(beats()).toEqual([18, 25, 33]);
  });
});
