import { beforeEach, describe, expect, it } from 'vitest';
import { clearMultiSel, deleteNotes, selectAllNotes, setMultiSel, toggleMultiSel, undo } from './notes';
import { notesInRect } from './drawNotes';
import { E, setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import type { Analysis } from './analysis';

function fakeAnalysis(): Analysis {
  const n = 300;
  const C = {} as Analysis['C'];
  for (const k of ['full', 'low', 'bass', 'mid', 'high', 'pitch', 'energy', 'brightness', 'vocal', 'density'] as const) C[k] = new Float32Array(n).fill(0.5);
  return { dur: 10, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 20 } as Analysis;
}

beforeEach(() => {
  const i = useApp.getState().addSong({ name: 'S', dur: 10, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[i];
  const d = songDataFor(song.id);
  d.analysis = fakeAnalysis();
  d.notes = [
    { id: 'a', lane: 0, start: 0, dur: 2, label: 'a', velocity: 0.8, curve: 'hit' },
    { id: 'b', lane: 0, start: 4, dur: 2, label: 'b', velocity: 0.8, curve: 'hit' },
    { id: 'c', lane: 1, start: 1, dur: 2, label: 'c', velocity: 0.8, curve: 'hit' },
    { id: 'd', lane: 2, start: 10, dur: 2, label: 'd', velocity: 0.8, curve: 'hit' },
  ];
  setActiveSong(song.id);
});

describe('multi-selection of signal notes', () => {
  it('marquee picks every note whose rectangle intersects the box', () => {
    // 20 beats over 400 px grid starting at GX=100, lanes 40 px tall from RY=20, zoom 1
    E.snZoom = 1; E.snOff = 0;
    const g = { GX: 100, gw: 400, RY: 20, laneH: 40, w: 500 };
    // box over beats 0..3 on lanes 0 and 1 → a (0–2) and c (1–3); b starts at beat 4, d is on lane 2
    expect(notesInRect(100, 20, 160, 100, g).sort()).toEqual(['a', 'c']);
    // dragged from bottom-right to top-left works the same
    expect(notesInRect(160, 100, 100, 20, g).sort()).toEqual(['a', 'c']);
    // a thin box across lane 0 only
    expect(notesInRect(100, 25, 400, 30, g).sort()).toEqual(['a', 'b']);
  });

  it('deletes the whole selection as one undo step and keeps state tidy', () => {
    setMultiSel(['a', 'c']);
    expect(E.snMulti.size).toBe(2);
    toggleMultiSel('b');
    toggleMultiSel('a');
    expect([...E.snMulti].sort()).toEqual(['b', 'c']);
    expect(deleteNotes(E.snMulti)).toBe(2);
    expect(E.notes.map((n) => n.id)).toEqual(['a', 'd']);
    expect(E.snMulti.size).toBe(0);
    expect(undo()).toBe(true);
    expect(E.notes.map((n) => n.id).sort()).toEqual(['a', 'b', 'c', 'd']);
    expect(selectAllNotes()).toBe(4);
    expect(clearMultiSel()).toBe(true);
    expect(clearMultiSel()).toBe(false);
    expect(deleteNotes([])).toBe(0);
  });
});
