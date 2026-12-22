import { beforeEach, describe, expect, it } from 'vitest';
import type { Analysis, Section } from './analysis';
import { clearHistory, pushUndo, redo, undo, undoDepth } from './notes';
import { moveBoundary } from './sections';
import { E, setActiveSong, songDataFor, type KfTrack } from './state';
import { applyTempoMap, fitTempoMap, type TempoRange } from './tempoMap';
import { useApp } from '@/store/app';
import { logEntries } from '@/log/log';

/*
 * The undo steps of a song outlive its audio: Relink audio… and the L · ST · R channel analyse it again with its work —
 * and its history — kept [0.64.0]. A step taken before carries the old file's beat grid and sections, and a tempo map
 * that may run past the new file's end: Ctrl+Z put them on the new audio, or threw on the map with the step already gone.
 */
const sec = (start: number, end: number, name: string): Section => ({ start, end, name, e: 0.5, color: '#46c8ff' });
function analysis(dur: number, beatDur: number, sections: Section[], beat0 = 0): Analysis {
  const flat = new Float32Array(16).fill(0.5), n = Math.floor(dur / beatDur);
  const beats = Array.from({ length: n }, (_, i) => beat0 + i * beatDur);
  return {
    dur, sr: 44100, bpm: 60 / beatDur, beatDur, totalBeats: n, beats, downbeats: beats.filter((_, i) => i % 4 === 0), wpk: flat, flux: flat, pitchData: flat,
    C: { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat },
    events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections, bassNotes: [],
  } as Analysis;
}
const LONG = () => analysis(240, 0.5, [sec(0, 120, 'Verse'), sec(120, 240, 'Chorus')]);
const CUT = () => analysis(100, 0.6, [sec(0, 50, 'Intro'), sec(50, 100, 'Drop')]);
const ID = 'other-audio';

/** The song activated on this analysis, as songs.ts activateSong does (its tempo map, then its own sections). */
function activate(A: Analysis): void {
  const d = songDataFor(ID);
  d.analysis = A;
  if (d.tempoMap) applyTempoMap(A, d.tempoMap);
  if (d.sections && d.sections !== A.sections) { A.sections.length = 0; A.sections.push(...d.sections); d.sections = A.sections; }
  setActiveSong(ID);
}
/** Relink audio… to other audio, as songs.ts relinkSong leaves the song's work: a map fitted to it, sections not edited gone. */
function relink(A: Analysis): void {
  const d = songDataFor(ID);
  d.analysis = null;
  if (!d.sectionsEdited) d.sections = undefined;
  if (d.tempoMap) d.tempoMap = fitTempoMap(d.tempoMap, A.dur);
  activate(A);
}
const key = () => E.kfTracks[0].keys[0];
const setKey = (v: number) => { pushUndo({ label: 'key' }); E.kfTracks[0].keys[0] = [0, v]; };
const setMap = (map: TempoRange[]) => { songDataFor(ID).tempoMap = map; applyTempoMap(E.A!, map); };
const MAP: TempoRange[] = [{ start: 0, bpm: 120 }, { start: 200, bpm: 90 }];

beforeEach(() => {
  clearHistory();
  useApp.setState({ songs: [{ id: ID, name: 'Glass Harbor', dur: 240, bpm: 120, nEv: 0, tcOffset: '00:00:00:00', source: '', jobs: { stems: '—', analyze: '—', midi: '—', cues: '—' } }] });
  const d = songDataFor(ID);
  Object.assign(d, { notes: [], cues: [], kfTracks: [{ id: 'k', name: 'Dimmer', addr: '', color: '#fff', smooth: false, keys: [[0, 0.2], [8, 1]] } as KfTrack], paramGroups: [], kfGroups: [], tempoMap: undefined, sections: undefined, sectionsEdited: false });
  activate(LONG());
});

describe('Ctrl+Z after the song\'s audio was replaced by a shorter cut', () => {
  it('gives the key back and keeps the new audio\'s beats and sections', () => {
    setKey(0.9);
    relink(CUT());
    const { beats, downbeats, totalBeats } = E.A!;
    expect(undo()).toBe(true);
    expect(key()[1]).toBe(0.2);
    expect(E.A!.totalBeats).toBe(totalBeats);
    expect(E.A!.beats).toEqual(beats);
    expect(E.A!.downbeats).toEqual(downbeats);
    expect(E.A!.sections.map((s) => [s.name, s.start, s.end])).toEqual([['Intro', 0, 50], ['Drop', 50, 100]]);
    expect(logEntries().at(-1)?.msg).toContain('the song\'s audio was changed since: its beats and sections stay');
    expect(redo()).toBe(true);
    expect(key()[1]).toBe(0.9);
    expect(E.A!.totalBeats).toBe(totalBeats);
  });

  it('a tempo map with a change past the new end is fitted to it: no throw, the step is used, the song still activates', () => {
    setMap(MAP);
    setKey(0.9);
    relink(CUT());
    expect(undo()).toBe(true);
    expect(key()[1]).toBe(0.2);
    expect(undoDepth()).toBe(0);
    expect(songDataFor(ID).tempoMap).toEqual([{ start: 0, bpm: 120 }]);
    expect(E.A!.tempoMap).toEqual([{ start: 0, bpm: 120 }]);
    expect(E.A!.totalBeats).toBe(200);
    expect(() => activate(CUT())).not.toThrow();
  });

  it('a tempo edit made on the old audio is taken back to the new audio\'s own grid', () => {
    pushUndo({ label: 'tempo' });
    setMap(MAP);
    relink(CUT());
    expect(E.A!.totalBeats).toBe(200);                                // the fitted map: 120 BPM over 100 s
    expect(undo()).toBe(true);
    expect(E.A!.tempoMap).toBeUndefined();
    expect(songDataFor(ID).tempoMap).toBeUndefined();
    expect(E.A!.totalBeats).toBe(166);                                // the cut's own 0.6 s beats
    expect(E.A!.beats).toHaveLength(166);
  });

  it('the same length analysed again on another channel is other audio too', () => {
    setKey(0.9);
    relink(analysis(240, 0.5, [sec(0, 90, 'Left'), sec(90, 240, 'Side')], 0.12));
    expect(undo()).toBe(true);
    expect(E.A!.beats[0]).toBe(0.12);
    expect(E.A!.sections.map((s) => s.name)).toEqual(['Left', 'Side']);
  });
});

describe('the same audio analysed again (its card in the set list, or read back from the song folder)', () => {
  it('a section move and a tempo map come back with Ctrl+Z as before', () => {
    moveBoundary(1, 100);
    setKey(0.9);
    activate(LONG());
    expect(E.A!.sections[1].start).toBe(100);
    expect(undo()).toBe(true);
    expect(undo()).toBe(true);
    expect(E.A!.sections.map((s) => [s.name, s.start, s.end])).toEqual([['Verse', 0, 120], ['Chorus', 120, 240]]);
    pushUndo({ label: 'tempo' });
    setMap(MAP);
    activate(LONG());
    expect(undo()).toBe(true);
    expect(E.A!.totalBeats).toBe(480);
    expect(redo()).toBe(true);
    expect(E.A!.tempoMap).toEqual(MAP);
  });
});
