import { beforeEach, describe, expect, it } from 'vitest';
import type { Analysis } from './analysis';
import { applyTempoMap, beatToSeconds, bpmAt, gridBeatAt, secondsToBeat, snapTempoBeat, tempoGridLines, validateTempoMap, type TempoRange } from './tempoMap';
import { fitTempoAnchors, mergeTempoSpan } from './tempoEditing';
import { E, allSongData, setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import { setSongTempoMap } from './tempo';
import { undo } from './notes';
import { applyRecordToSong, decodeAnalysis, encodeAnalysis, recordFromSong } from './library';
import { loadProject, serializeProject } from './project';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';

function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0.1, 0.6, 1.1], downbeats: [0.1],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [] };
}
function timed(rows: TempoRange[]): Analysis { const A = analysis(); applyTempoMap(A, rows); return A; }
const round = (n: number) => Math.round(n * 1e8) / 1e8;
const outsideTimes = (A: Analysis, field: 'beats' | 'downbeats', start: number, end: number) => A[field].filter((t) => t < start - 1e-8 || t >= end - 1e-8).map(round);
function expectOutsidePreserved(before: Analysis, after: Analysis, start: number, end: number) {
  for (const field of ['beats', 'downbeats'] as const) expect(outsideTimes(after, field, start, end), field).toEqual(outsideTimes(before, field, start, end));
}

beforeEach(() => {
  setFileStore(new MemoryFileStore()); allSongData().clear(); useApp.setState({ songs: [], activeSong: 0 });
  const i = useApp.getState().addSong({ id: 'anchor-test', name: 'Anchor test', dur: 30, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[i]; songDataFor(song.id).analysis = analysis(); setActiveSong(song.id);
});

describe('tempo beat anchors', () => {
  it('changes grid phase at a marker without changing continuous timing coordinates', () => {
    const A = timed([{ start: 0, bpm: 120, anchor: 0 }, { start: 10.2, bpm: 90, anchor: 10.2 }]);
    expect(secondsToBeat(A, 10.2)).toBeCloseTo(20.4); expect(gridBeatAt(A, 10.2)).toBeCloseTo(0);
    expect(gridBeatAt(A, 10.2 + 60 / 90)).toBeCloseTo(1);
    for (const t of [0, 10.1999, 10.2, 10.2001, 22, 30]) expect(beatToSeconds(A, secondsToBeat(A, t))).toBeCloseTo(t, 9);
    const lines = tempoGridLines(A, 20, 22.5);
    expect(lines.map((line) => round(line.beat))).toEqual([20, 20.4, 21.4, 22.4]);
    expect(lines.find((line) => Math.abs(line.beat - 20.4) < 1e-8)?.downbeat).toBe(true);
  });

  it('uses the new range at its start without duplicate or song-end grid lines', () => {
    const A = timed([{ start: 0, bpm: 120, anchor: 0 }, { start: 10, bpm: 120, anchor: 10 }]);
    const lines = tempoGridLines(A, 0, A.totalBeats, 0.5);
    expect(lines.filter((line) => line.beat === 20)).toHaveLength(1);
    expect(lines.at(-1)!.beat).toBeLessThan(A.totalBeats); expect(A.beats.at(-1)).toBeLessThan(A.dur);
    expect(A.downbeats.every((t) => A.beats.includes(t))).toBe(true);
    expect(tempoGridLines(A, 5, 4)).toEqual([]); expect(tempoGridLines(A, 0, 5, 0)).toEqual([]);
  });

  it('snaps to the nearest existing line on either side of a phase-reset boundary', () => {
    const A = timed([{ start: 0, bpm: 120, anchor: 0 }, { start: 10.2, bpm: 120, anchor: 10.2 }]);
    expect(snapTempoBeat(A, 20.19, 1)).toBeCloseTo(20); expect(snapTempoBeat(A, 20.21, 1)).toBeCloseTo(20.4);
    expect(snapTempoBeat(A, 21.35, 1)).toBeCloseTo(21.4); expect(snapTempoBeat(A, 20.65, 0.5)).toBeCloseTo(20.9);
    expect(snapTempoBeat(A, A.totalBeats, 1)).toBeCloseTo(59.4);
  });

  it('preserves legacy zero-based grid coordinates when anchors are absent', () => {
    const A = timed([{ start: 0, bpm: 120 }, { start: 10.2, bpm: 90 }]);
    expect(tempoGridLines(A, 20, 23).map((line) => line.beat)).toEqual([20, 21, 22, 23]);
    expect(snapTempoBeat(A, 20.6, 1)).toBe(21); expect(gridBeatAt(A, 10.2)).toBeCloseTo(20.4);
  });

  it('interprets an outside-range reference using only the local BPM', () => {
    const A = timed([{ start: 0, bpm: 120, anchor: 0 }, { start: 10, bpm: 60, anchor: 5.5 }]);
    expect(gridBeatAt(A, 10)).toBe(4.5);
    expect(gridBeatAt(A, 13.5)).toBe(8);
    expect(A.beats.filter((t) => t >= 10 && t < 14)).toEqual([10.5, 11.5, 12.5, 13.5]);
    expect(A.downbeats).toContain(13.5);
    expect(validateTempoMap([{ start: 0, bpm: 120, anchor: -2 }], 30)[0].anchor).toBe(-2);
    for (const anchor of [NaN, Infinity, -Infinity]) expect(() => validateTempoMap([{ start: 0, bpm: 120, anchor }], 30)).toThrow();
  });

  it('rejects extreme reference times before applying while allowing distant phase references', () => {
    const A = analysis();
    for (const anchor of [1e9 + 1, -1e9 - 1, 1e20, -1e20, Number.MAX_VALUE]) {
      expect(() => applyTempoMap(A, [{ start: 0, bpm: 120, anchor }])).toThrow('Beat 1 reference');
      expect(A.tempoMap).toBeUndefined(); expect(A.beats).toEqual([0.1, 0.6, 1.1]);
    }
    for (const anchor of [-1e9, 1e9]) {
      const distant = timed([{ start: 0, bpm: 120, anchor }]);
      expect(distant.beats).toHaveLength(60);
      expect(distant.beats.every(Number.isFinite)).toBe(true);
    }
  });

  it('returns promptly for unsafe draft indices and unrenderable subdivision counts', () => {
    const A = analysis();
    // Bypass validation to exercise the renderer's independent protection.
    for (const anchor of [1e20, -1e20, Number.MAX_VALUE]) {
      A.tempoMap = [{ start: 0, bpm: 120, anchor }];
      expect(tempoGridLines(A, 0, 60)).toEqual([]);
    }
    A.tempoMap = [{ start: 0, bpm: 120, anchor: 0 }];
    expect(tempoGridLines(A, 0, 60, 1e-20)).toEqual([]);
    expect(tempoGridLines(A, 0, 60, 1e-9)).toEqual([]);
    expect(tempoGridLines(A, 0, 2, 0.25).map((line) => line.beat)).toEqual([0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]);
  });

  it('keeps anchors through validation, song records and offline project round trips' , async () => {
    const map = [{ start: 0, bpm: 120, anchor: 0.1 }, { start: 10.2, bpm: 90, anchor: 10.4 }];
    expect(validateTempoMap(map, 30)).toEqual(map); setSongTempoMap(map);
    const song = useApp.getState().songs[0];
    const rec = recordFromSong(song, songDataFor(song.id), { sha256: 'a'.repeat(64), size: 1, durationSec: 30 });
    applyRecordToSong(rec, songDataFor('record-restore')); expect(songDataFor('record-restore').tempoMap).toEqual(map);
    const cached = decodeAnalysis(encodeAnalysis(E.A!, song.id, 'a'.repeat(64)))!;
    expect(cached.tempoMap).toBeUndefined(); expect(cached.beats).toEqual([0.1, 0.6, 1.1]);
    const project = serializeProject(); expect(project.strukture.songs[0].tempoMap).toEqual(map);
    await loadProject(JSON.parse(JSON.stringify(project)));
    expect(songDataFor(useApp.getState().songs[0].id).tempoMap).toEqual(map);
  });

  it('restores an anchored grid and authored positions with undo', () => {
    const original = [{ start: 0, bpm: 120, anchor: 0.1 }, { start: 10.2, bpm: 90, anchor: 10.4 }];
    setSongTempoMap(original);
    E.notes.push({ id: 'anchored-note', lane: 0, start: 20.7, dur: 3, label: 'hold', velocity: 1, curve: 'hold' });
    E.kfTracks[0].keys = [[20.7, 0], [23.7, 1]];
    const times = E.kfTracks[0].keys.map((key) => beatToSeconds(E.A!, key[0])); const grid = [...E.A!.beats];
    setSongTempoMap([{ start: 0, bpm: 100, anchor: 0.2 }, { start: 10.2, bpm: 150, anchor: 10.2 }]);
    expect(E.kfTracks[0].keys.map((key) => round(beatToSeconds(E.A!, key[0])))).toEqual(times.map(round));
    expect(undo()).toBe(true); expect(E.A!.tempoMap).toEqual(original); expect(E.A!.beats).toEqual(grid);
    expect(E.notes[0].start).toBeCloseTo(20.7); expect(E.notes[0].dur).toBeCloseTo(3);
  });
});

describe('In/Out tempo replacement', () => {
  it('preserves beat and bar phase outside a replaced span with explicit anchors', () => {
    const rows = [{ start: 0, bpm: 120, anchor: 0.1 }, { start: 18, bpm: 150, anchor: 18.15 }];
    const merged = mergeTempoSpan(rows, [{ start: 5.3, bpm: 90, anchor: 5.4 }], 5.3, 11.6, 30);
    const after = timed(merged);
    expect(bpmAt(after, 5.2)).toBe(120); expect(bpmAt(after, 6)).toBe(90); expect(bpmAt(after, 11.6)).toBe(120);
    expectOutsidePreserved(timed(rows), after, 5.3, 11.6);
    expect(rows).toEqual([{ start: 0, bpm: 120, anchor: 0.1 }, { start: 18, bpm: 150, anchor: 18.15 }]);
  });

  it('keeps legacy phase when Out falls just before another tempo change', () => {
    const rows = [{ start: 0, bpm: 120 }, { start: 12, bpm: 180 }];
    const after = timed(mergeTempoSpan(rows, [{ start: 4.3, bpm: 90, anchor: 4.3 }], 4.3, 11.6, 30));
    expectOutsidePreserved(timed(rows), after, 4.3, 11.6);
  });

  it('retains the original In tempo until the first selected suggestion', () => {
    const rows = [{ start: 0, bpm: 120, anchor: 0 }, { start: 10, bpm: 60, anchor: 10 }];
    const after = timed(mergeTempoSpan(rows, [{ start: 15, bpm: 90, anchor: 15 }], 10, 20, 30));
    expect(bpmAt(after, 12)).toBe(60); expect(bpmAt(after, 16)).toBe(90); expect(bpmAt(after, 21)).toBe(60);
  });

  it('retains phase in a shortened range with no original downbeat inside it', () => {
    const rows = [{ start: 0, bpm: 120, anchor: 0 }, { start: 12, bpm: 120, anchor: 12 }];
    const after = timed(mergeTempoSpan(rows, [{ start: 4.3, bpm: 90, anchor: 4.3 }], 4.3, 10.1, 30));
    expectOutsidePreserved(timed(rows), after, 4.3, 10.1);
  });

  it('preserves a very short song even when its restored bar reference lies outside the audio', () => {
    const rows = [{ start: 0, bpm: 120 }, { start: 0.2, bpm: 30 }];
    const before = analysis(); before.dur = 0.5; applyTempoMap(before, rows);
    const merged = mergeTempoSpan(rows, [{ start: 0.05, bpm: 60, anchor: 0.05 }], 0.05, 0.1, 0.5);
    const after = analysis(); after.dur = 0.5; applyTempoMap(after, merged);
    expect(merged.find((row) => row.start === 0.2)!.anchor).toBeLessThan(0);
    expectOutsidePreserved(before, after, 0.05, 0.1);
  });

  it('rejects out-of-span replacements, invalid bounds and empty selections' , () => {
    const rows = [{ start: 0, bpm: 120, anchor: 0 }];
    expect(() => mergeTempoSpan(rows, [], 5, 10, 30)).toThrow();
    expect(() => mergeTempoSpan(rows, [{ start: 10, bpm: 90 }], 5, 10, 30)).toThrow();
    expect(() => mergeTempoSpan(rows, [{ start: 5, bpm: 90 }], 10, 5, 30)).toThrow();
  });

  it('retains an original reference after a range is shortened past it', () => {
    expect(fitTempoAnchors([{ start: 0, bpm: 120, anchor: 6.1 }, { start: 5, bpm: 120, anchor: 5 }], 30)[0].anchor).toBeCloseTo(6.1);
  });
});
