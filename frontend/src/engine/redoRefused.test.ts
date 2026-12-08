import { beforeEach, describe, expect, it } from 'vitest';
import { clearHistory, pushUndo, redo, redoDepth, undo, undoDepth } from './notes';
import { patchGroup } from './parameterGroups';
import { cueList, setCues } from './cues';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type ParameterGroup } from './state';
import { logEntries } from '@/log/log';

/*
 * 0.24.0 — a redo is taken only onto the song exactly as its undo left it. A KEYFRAMES lane name, an address or a
 * parameter's label is typed with no undo step of its own: a redo over it would put the old text back with no step to
 * take that back. So Ctrl+Y is refused, the log says why, and the song's redo steps go — the text typed stays. A
 * parameter folded or opened is the view, not the song: it never refuses a redo.
 */
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const warnsSince = (mark: number) => logEntries().filter((e) => e.id > mark && e.level === 'warn').map((e) => e.msg);
const REFUSED = 'redo refused — the song changed since that undo (a lane renamed, an address or a label typed) · this song\'s redo steps are dropped';
const group = (): ParameterGroup => ({ id: 'g1', label: 'Position', kind: 'vec2', linkKeyEdits: false, components: [
  { id: 'c1', label: 'X', scalarTrackId: 'px', units: '', authoredRange: [0, 1], constantValue: 0 },
  { id: 'c2', label: 'Y', scalarTrackId: 'py', units: '', authoredRange: [0, 1], constantValue: 0 },
] });

beforeEach(() => {
  clearHistory();
  setActiveSong('redo-refused');
  setNotes([]);
  E.kfTracks = [
    { id: 'px', name: 'Pos X', addr: '/pos/x', color: '#f0f', smooth: false, keys: [[4, 0.2, 'linear'], [8, 0.8, 'linear']] as KfPoint[] },
    { id: 'py', name: 'Pos Y', addr: '/pos/y', color: '#0ff', smooth: false, keys: [[4, 0.5, 'linear']] as KfPoint[] },
  ];
  songDataFor('redo-refused').kfTracks = E.kfTracks;
  E.paramGroups = [group()]; songDataFor('redo-refused').paramGroups = E.paramGroups;
  // one edit, undone: a redo waits
  pushUndo({ label: 'move 1 key · Pos X' });
  E.kfTracks[0].keys[1][0] = 12;
  undo();
});

describe('a redo onto a song changed since its undo is refused', () => {
  it('a KEYFRAMES lane renamed (tr.name, no step): refused with the reason, the redo gone, the name kept, no step taken', () => {
    expect(redoDepth()).toBe(1);
    const depth = undoDepth();
    E.kfTracks[0].name = 'Pan';
    const mark = lastLogId();
    expect(redo()).toBe(false);
    expect(warnsSince(mark)).toEqual([REFUSED]);
    expect(redoDepth()).toBe(0);
    expect(undoDepth()).toBe(depth);
    expect(E.kfTracks[0].name).toBe('Pan');
    expect(E.kfTracks[0].keys.map((k) => k[0])).toEqual([4, 8]);
    expect(redo()).toBe(false);                                      // and nothing left to redo
  });

  it('an OSC address typed: refused the same way', () => {
    E.kfTracks[1].addr = '/pos/y2';
    expect(redo()).toBe(false);
    expect(redoDepth()).toBe(0);
    expect(E.kfTracks[1].addr).toBe('/pos/y2');
  });

  it('a parameter\'s label typed (patchGroup, no undo step): refused, the label kept', () => {
    patchGroup('g1', { label: 'Pan / Tilt' }, false);
    const mark = lastLogId();
    expect(redo()).toBe(false);
    expect(warnsSince(mark)).toEqual([REFUSED]);
    expect(E.paramGroups[0].label).toBe('Pan / Tilt');
    expect(redoDepth()).toBe(0);
  });

  it('a parameter folded and opened again is view, not song: the redo is taken', () => {
    patchGroup('g1', { collapsed: true }, false);
    const mark = lastLogId();
    expect(redo()).toBe(true);
    expect(warnsSince(mark)).toEqual([]);
    expect(E.kfTracks[0].keys.map((k) => k[0])).toEqual([4, 12]);
    expect(redoDepth()).toBe(0);
  });

  it('the CUES panel sorting and numbering the cue list in place (it does, whenever it draws) is no change: the redo is taken', () => {
    clearHistory();
    setCues([{ id: 'c2', t: 5, name: 'B', dept: 'lighting', notes: '' }, { id: 'c1', t: 2, name: 'A', dept: 'lighting', notes: '' }]);
    pushUndo(); E.kfTracks[0].keys[0][1] = 0.7;
    undo();
    cueList();                                                       // the panel draws: sorted, numbered
    expect(E.cues.map((c) => c.num)).toEqual([1, 2]);
    expect(redo()).toBe(true);
    expect(E.kfTracks[0].keys[0][1]).toBe(0.7);
  });

  it('only the song that changed loses its redo: another song\'s redo stays', () => {
    setActiveSong('redo-refused-other');
    setNotes([]);
    pushUndo(); setNotes([{ id: 'o1', lane: 0, start: 0, dur: 1, label: 'o1', velocity: 1, curve: 'hold' }]);
    undo();
    setActiveSong('redo-refused');
    E.kfTracks[0].name = 'Pan';
    expect(redo()).toBe(false);
    expect(redoDepth('redo-refused')).toBe(0);
    expect(redoDepth('redo-refused-other')).toBe(1);
  });
});
