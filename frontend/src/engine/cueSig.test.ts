import { beforeEach, describe, expect, it } from 'vitest';
import { clearHistory, pushUndo, redo, redoDepth, runUndoTransaction, undo } from './notes';
import { allSongData, cueSigOf, E, setActiveSong, songDataFor, type Cue } from './state';
import { useApp } from '@/store/app';

/**
 * X4 [0.40.0]: a REAPER export only numbers a cue for the round trip (an export link: src without ms). Nothing the user
 * sees changed, so neither an undo nor a pending redo may break on it — both signatures compare cues through cueSigOf.
 */
const SONG = 'song_cuesig00001';
const cue = (id: string, t: number, name: string): Cue => ({ id, t, name, dept: 'lighting', notes: '' });

beforeEach(() => {
  clearHistory();
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0 });
  setActiveSong(SONG);
  E.cues = [cue('c1', 10, 'Drop'), cue('c2', 20, 'Break')];
  songDataFor(SONG).cues = E.cues;
});

/** a cue rename as one undo transaction whose signature compares the cues as undo / redo do */
function renameInTransaction(id: string, name: string): void {
  const r = runUndoTransaction({
    label: 'rename cue', songIds: [SONG],
    capture: () => E.cues.map((c) => ({ ...c, src: c.src ? { ...c.src } : undefined })),
    restore: (s) => { for (const c of s) { const live = E.cues.find((x) => x.id === c.id); if (live) live.name = c.name; } },
    signature: () => JSON.stringify(E.cues.map(cueSigOf)),
    apply: () => { const c = E.cues.find((x) => x.id === id); if (c) c.name = name; },
  });
  expect(r).toEqual({ changed: true });
}

const stampExportLink = (id: string, key: string) => { const c = E.cues.find((x) => x.id === id)!; c.src = { kind: 'reaper', key }; };

describe('an export link changes no undo or redo [0.40.0]', () => {
  it('a transaction: the stamp after the edit leaves its undo, and the stamp after the undo leaves its redo', () => {
    renameInTransaction('c1', 'DROP');
    stampExportLink('c2', 'm1');
    expect(undo()).toBe(true);
    expect(E.cues.find((c) => c.id === 'c1')!.name).toBe('Drop');
    const depth = redoDepth();
    expect(depth).toBe(1);
    stampExportLink('c1', 'm2');
    expect(redoDepth()).toBe(depth);
    expect(redo()).toBe(true);
    expect(E.cues.find((c) => c.id === 'c1')!.name).toBe('DROP');
  });

  it('a plain step: a redo is still taken onto the song after an export numbered its cues', () => {
    pushUndo({ label: 'rename cue' });
    E.cues[0].name = 'DROP';
    expect(undo()).toBe(true);
    expect(E.cues[0].name).toBe('Drop');
    expect(redoDepth()).toBe(1);
    stampExportLink('c1', 'm1');
    stampExportLink('c2', 'm2');
    expect(redoDepth()).toBe(1);
    expect(redo()).toBe(true);
    expect(E.cues[0].name).toBe('DROP');
  });

  it('an undo of a step taken before the export keeps the numbers the export gave [0.40.0 review, 13/16]', () => {
    pushUndo({ label: 'rename cue' });
    E.cues[0].name = 'DROP';
    stampExportLink('c1', 'm1');
    stampExportLink('c2', 'm2');
    expect(undo()).toBe(true);
    expect(E.cues.map((c) => [c.name, c.src?.key ?? null])).toEqual([['Drop', 'm1'], ['Break', 'm2']]);
    expect(songDataFor(SONG).cues).toBe(E.cues);
  });

  it('a redo after an export keeps its numbers too, and a newer number wins over the one a step holds', () => {
    stampExportLink('c2', 'm1');
    pushUndo({ label: 'rename cue' });
    E.cues[0].name = 'DROP';
    expect(undo()).toBe(true);
    // a second export renumbers: c1 gets m2, c2 is m5 now
    stampExportLink('c1', 'm2');
    stampExportLink('c2', 'm5');
    expect(redo()).toBe(true);
    expect(E.cues.map((c) => [c.name, c.src?.key ?? null])).toEqual([['DROP', 'm2'], ['Break', 'm5']]);
  });

  it('an imported cue\'s origin is put back as the step holds it — only export links are carried', () => {
    E.cues[1].src = { kind: 'reaper', key: 'm1', ms: 20000, name: 'Break', dept: 'lighting' };
    pushUndo({ label: 'rename cue' });
    E.cues[1].src = { kind: 'reaper', key: 'm1', ms: 21000, name: 'Break', dept: 'lighting' };
    expect(undo()).toBe(true);
    expect(E.cues[1].src).toEqual({ kind: 'reaper', key: 'm1', ms: 20000, name: 'Break', dept: 'lighting' });
  });

  it('the number an export gave an imported cue (a repeated marker number) is kept by undo and redo, and refuses neither [round 2 R1]', () => {
    const imported = { kind: 'reaper' as const, key: 'm5.2', ms: 20000, name: 'Break', dept: 'lighting' };
    E.cues[1].src = { ...imported };
    pushUndo({ label: 'rename cue' });
    E.cues[0].name = 'DROP';
    // TO REAPER writes it as M7
    E.cues[1].src = { ...imported, link: 'm7' };
    expect(undo()).toBe(true);
    expect(E.cues[1].src).toEqual({ ...imported, link: 'm7' });
    // a second export numbers it M8 while the step is undone: the redo is taken, the newer number stays
    E.cues[1].src = { ...imported, link: 'm8' };
    expect(redo()).toBe(true);
    expect(E.cues[0].name).toBe('DROP');
    expect(E.cues[1].src).toEqual({ ...imported, link: 'm8' });
  });

  it('a key an import gave is put back by the undo — only the number an export gave is carried', () => {
    E.cues[1].src = { kind: 'reaper', key: 'm5.2', ms: 20000, name: 'Break', dept: 'lighting' };
    pushUndo({ label: 'import' });
    E.cues[1].src = { kind: 'reaper', key: 'm6', ms: 20000, name: 'Break', dept: 'lighting' };
    expect(undo()).toBe(true);
    expect(E.cues[1].src!.key).toBe('m5.2');
    expect(E.cues[1].src!.link).toBeUndefined();
  });

  it('an imported cue\'s origin is no export link: a change to it still refuses the redo', () => {
    E.cues[1].src = { kind: 'reaper', key: 'm1', ms: 20000 };
    pushUndo({ label: 'rename cue' });
    E.cues[0].name = 'DROP';
    expect(undo()).toBe(true);
    E.cues[1].src = { kind: 'reaper', key: 'm1', ms: 21000 };
    expect(redo()).toBe(false);
  });
});
