/**
 * 0.24.0 — each song keeps the KEYFRAMES view it was left at. 0.23.1 reset zoom, left edge and rows scroll at every
 * song switch, so going back to a song mid-edit meant finding the spot again. The view is saved on the outgoing song's
 * data right before the switch and put back after the reset; EXPAND (the lane shown alone) is not — the load selects the
 * next song's first lane, and an EXPAND restored onto another lane would hide it. View state only: never in the saved
 * project, and gone with the song data when a project opens.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { allSongData, E, setActiveSong, songDataFor } from './state';
import { serializeProject } from './project';
import { useApp } from '@/store/app';
import type { Analysis } from './analysis';

function fakeAnalysis(): Analysis {
  const n = 600;
  const flat = new Float32Array(n).fill(0.5);
  const C = { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat };
  return { dur: 64, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 128 } as Analysis;
}

const view = () => ({ zoom: E.kfZoom, off: E.kfOff, scrollY: E.kfScrollY });
const FIT = { zoom: 1, off: 0, scrollY: 0 };
let A = '', B = '';

beforeEach(() => {
  setActiveSong(null);
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0 });
  const add = (name: string) => { const i = useApp.getState().addSong({ name, dur: 64, bpm: 120, nEv: 0, source: `C:/music/${name}.wav` }); return useApp.getState().songs[i].id; };
  A = add('Alpha'); B = add('Bravo');
  for (const id of [A, B]) songDataFor(id).analysis = fakeAnalysis();
  setActiveSong(A);
});

describe('each song keeps its KEYFRAMES view', () => {
  it('A (×8, beat 40, rows 30 px) → B → A puts all three back; B opens at FIT', () => {
    E.kfZoom = 8; E.kfOff = 40; E.kfScrollY = 30;
    setActiveSong(B);
    expect(view()).toEqual(FIT);
    E.kfZoom = 2; E.kfOff = 12;
    setActiveSong(A);
    expect(view()).toEqual({ zoom: 8, off: 40, scrollY: 30 });
    setActiveSong(B);
    expect(view()).toEqual({ zoom: 2, off: 12, scrollY: 0 });
  });

  it('EXPAND is not restored: the lane shown alone belongs to the visit, not the song', () => {
    E.kfZoom = 4; E.kfSolo = 'kt2';
    setActiveSong(B);
    expect(E.kfSolo).toBeNull();
    setActiveSong(A);
    expect(E.kfZoom).toBe(4);
    expect(E.kfSolo).toBeNull();
  });

  it('re-activating the same song keeps its view', () => {
    E.kfZoom = 8; E.kfOff = 40; E.kfScrollY = 30;
    setActiveSong(A);
    expect(view()).toEqual({ zoom: 8, off: 40, scrollY: 30 });
  });

  it('the view is never written into the project file', () => {
    E.kfZoom = 8; E.kfOff = 40.125; E.kfScrollY = 30;
    setActiveSong(B);
    expect(songDataFor(A).kfView).toEqual({ zoom: 8, off: 40.125, scrollY: 30 });
    const json = JSON.stringify(serializeProject());
    expect(json).not.toContain('kfView');
    expect(json).not.toContain('40.125');
  });

  it('clearing the song data (a project opening) drops it', () => {
    E.kfZoom = 8; E.kfOff = 40; E.kfScrollY = 30;
    setActiveSong(B);
    allSongData().clear();
    for (const id of [A, B]) songDataFor(id).analysis = fakeAnalysis();
    setActiveSong(A);
    expect(view()).toEqual(FIT);
  });

  it('a switch away from a song whose data is gone does not bring the data back to hold a view', () => {
    E.kfZoom = 8;
    allSongData().delete(A);
    setActiveSong(B);
    expect(allSongData().has(A)).toBe(false);
    expect(view()).toEqual(FIT);
  });
});
