import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AN_CACHE_V, applyRecordToSong, decodeAnalysis, encodeAnalysis, matchRecord, recordFromSong, recordSummary, slugFor, type SongRecord } from './library';
import { libraryIndex, readAnalysisCache, restoreFromLibrary, scheduleSongRecordWrite, songDirFor, songEntry, useLibrary, writeAnalysisCache, writeSongRecord } from './libraryStore';
import { allSongData, songDataFor, type SongData } from './state';
import { useApp } from '@/store/app';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { usePrefs } from '@/persist/prefs';
import type { Analysis } from './analysis';

function fakeAnalysis(n = 90): Analysis {
  const C = {} as Analysis['C'];
  for (const k of ['full', 'low', 'bass', 'mid', 'high', 'pitch', 'energy', 'brightness', 'vocal', 'density'] as const) C[k] = new Float32Array(n).map((_, i) => (i % 10) / 10);
  return {
    dur: 3, sr: 44100, C, pitchData: new Float32Array(5), wpk: new Float32Array([0, 0.5, 1]), flux: new Float32Array(n).fill(0.25), bpm: 120, beatDur: 0.5,
    beats: [0, 0.5, 1, 1.5], downbeats: [0], events: { KICK: [{ t: 0.1, dur: 0.2, intensity: 0.9, curve: [[0, 1], [1, 0]] }], SNARE: [], HAT: [] }, allEvents: [],
    sections: [{ start: 0, end: 3, e: 0.5, name: 'Intro', color: '#7dd8ff' }], bassNotes: [{ midi: 40, t: 0, dur: 0.5, vel: 0.8, conf: 0.9 }], totalBeats: 8,
  } as Analysis;
}

const SHA = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const fp = { sha256: SHA, size: 1234, durationSec: 3 };

describe('song library codec', () => {
  it('analysis survives the cache round trip without pitch data; stale versions decode to null', () => {
    const A = fakeAnalysis();
    const c = encodeAnalysis(A, 'song_ba7816bf8f01', SHA);
    expect(c.v).toBe(AN_CACHE_V);
    expect(JSON.stringify(c).length).toBeLessThan(20000);
    const B = decodeAnalysis(c, SHA)!;
    expect(B).not.toBeNull();
    expect(Array.from(B.C.energy)).toEqual(Array.from(A.C.energy));
    expect(Array.from(B.wpk)).toEqual([0, 0.5, 1]);
    expect(B.beats).toEqual(A.beats);
    expect(B.events.KICK[0]).toMatchObject({ t: 0.1, intensity: 0.9 });
    expect(B.allEvents).toHaveLength(1);
    expect(B.sections[0].name).toBe('Intro');
    expect(B.pitchData.length).toBe(0);
    expect(decodeAnalysis({ ...c, v: AN_CACHE_V + 1 })).toBeNull();
    expect(decodeAnalysis(c, 'f'.repeat(64))).toBeNull();
  });

  it('records carry the song work and restore it', () => {
    const d: SongData = { buffer: null, analysis: fakeAnalysis(), paramGroups: [], cues: [{ id: 'c1', t: 1, name: 'GO', dept: 'lighting', notes: '' }], notes: [{ id: 'n1', lane: 0, start: 0, dur: 2, label: 'Hit', velocity: 1, curve: 'pluck' }], kfTracks: [{ id: 'kt1', name: 'Beam', addr: '/beam', color: '#fff', smooth: true, keys: [[0, 1]] }], seeded: true, spec: null, specBuilding: false, specProg: 0, sections: [{ start: 0, end: 3, e: 0.5, name: 'Drop', color: '#f00' }], sectionsEdited: true };
    const song = { id: 'song_ba7816bf8f01', name: 'Test', dur: 3, bpm: 120, nEv: 1, tcOffset: '01:00:00:00', source: 'C:\\music\\test.wav', jobs: { stems: '—' as const, analyze: '—' as const, midi: '—' as const, cues: '—' as const } };
    const rec = recordFromSong(song, d, fp);
    expect(rec).toMatchObject({ id: 'song_ba7816bf8f01', title: 'Test', tcOffset: '01:00:00:00', audio: { path: 'C:\\music\\test.wav', name: 'test.wav' }, sectionsEdited: true, seeded: true });
    expect(rec.analysisCache?.v).toBe(AN_CACHE_V);
    expect(recordSummary(rec)).toContain('1 notes · 1 tracks · 1 cues · edited sections · cached analysis');
    const d2: SongData = { buffer: null, analysis: null, cues: [], notes: [], kfTracks: [], paramGroups: [], seeded: false, spec: null, specBuilding: false, specProg: 0 };
    applyRecordToSong(JSON.parse(JSON.stringify(rec)) as SongRecord, d2);
    expect(d2.notes[0].label).toBe('Hit');
    expect(d2.kfTracks[0].keys).toEqual([[0, 1]]);
    expect(d2.cues[0].name).toBe('GO');
    expect(d2.sections?.[0].name).toBe('Drop');
    expect(d2.seeded).toBe(true);
  });

  it('an adopted or imported cue keeps its colour and origin in the song record [0.40.0]', () => {
    const cues = [
      { id: 'r1', t: 61, name: 'A · Drop', dept: 'general', notes: '', color: '#ff007f', src: { kind: 'rb' as const, key: 'hot:A', ms: 61000, trimMs: -20, name: 'A · Drop', dept: 'general' } },
      { id: 'p1', t: 30, name: 'Verse', dept: 'lighting', notes: 'mine', src: { kind: 'reaper' as const, key: 'm3.2', ms: 30000, name: 'Verse', dept: 'lighting' } },
    ];
    const d: SongData = { buffer: null, analysis: null, paramGroups: [], cues, notes: [], kfTracks: [], seeded: true, spec: null, specBuilding: false, specProg: 0 };
    const song = { id: 'song_ba7816bf8f01', name: 'Test', dur: 3, bpm: 120, nEv: 1, tcOffset: '', source: 'C:\\music\\test.wav', jobs: { stems: '—' as const, analyze: '—' as const, midi: '—' as const, cues: '—' as const } };
    const rec = recordFromSong(song, d, fp);
    const d2: SongData = { buffer: null, analysis: null, cues: [], notes: [], kfTracks: [], paramGroups: [], seeded: false, spec: null, specBuilding: false, specProg: 0 };
    applyRecordToSong(JSON.parse(JSON.stringify(rec)) as SongRecord, d2);
    expect(rec.cues).toEqual(cues);
    expect(d2.cues).toEqual(cues);
  });

  it('a record whose tempo map does not fit its audio restores all the rest: the map is clipped to the song, or dropped', () => {
    // a song relinked to a 3:30 edit with its tempo change at 4:00 still in the record
    const rec: SongRecord = {
      v: 1, id: 'song_ba7816bf8f01', title: 'Edit', fingerprint: { ...fp, durationSec: 210 }, audio: { path: '', name: '' }, tcOffset: '00:00:00:00', bpm: 120,
      tempoMap: [{ start: 0, bpm: 120 }, { start: 240, bpm: 128 }], notes: [], kfTracks: [], cues: [], seeded: true, savedAt: '',
      sections: [{ start: 0, end: 210, e: 0.5, name: 'Edit intro', color: '#888' }], sectionsEdited: true,
      stems: { jobId: 'job1', dir: 'D:/s', trackDir: 'D:/s', backend: 'Demucs', model: 'htdemucs', files: { vocals: { path: 'D:/s/vocals.wav' } } } as SongRecord['stems'],
    };
    const d: SongData = { buffer: null, analysis: null, cues: [], notes: [], kfTracks: [], paramGroups: [], seeded: false, spec: null, specBuilding: false, specProg: 0 };
    expect(() => applyRecordToSong(rec, d)).not.toThrow();
    expect(d.tempoMap).toEqual([{ start: 0, bpm: 120 }]);
    expect(d.sections?.[0].name).toBe('Edit intro');
    expect(d.stems?.jobId).toBe('job1');
    // a map no length makes valid (a BPM out of range) is dropped, the rest restored all the same
    const d2: SongData = { buffer: null, analysis: null, cues: [], notes: [], kfTracks: [], paramGroups: [], seeded: false, spec: null, specBuilding: false, specProg: 0 };
    expect(() => applyRecordToSong({ ...rec, tempoMap: [{ start: 0, bpm: 900 }] }, d2)).not.toThrow();
    expect(d2.tempoMap).toBeUndefined();
    expect(d2.stems?.jobId).toBe('job1');
  });

  it('matches by fingerprint, then size + duration + name, then path; slugs avoid collisions', () => {
    const mk = (id: string, sha: string, size: number, name: string, path: string): { record: SongRecord } => ({ record: { v: 1, id, title: id, fingerprint: { sha256: sha, size, durationSec: 3 }, audio: { path, name }, tcOffset: '', bpm: null, notes: [], kfTracks: [], cues: [], seeded: false, savedAt: '' } });
    const a = mk('song_a', 'a'.repeat(64), 100, 'a.wav', 'C:/a/a.wav');
    const b = mk('song_b', 'b'.repeat(64), 200, 'b.wav', 'C:/b/b.wav');
    expect(matchRecord([a, b], { sha256: 'b'.repeat(64), path: 'C:/a/a.wav' })).toBe(b);
    expect(matchRecord([a, b], { size: 100, durationSec: 3.01, name: 'A.WAV' })).toBe(a);
    expect(matchRecord([a, b], { size: 100, durationSec: 4, name: 'a.wav' })).toBeNull();
    expect(matchRecord([a, b], { path: 'c:\\b\\B.WAV' })).toBe(b);
    expect(matchRecord([a, b], { sha256: 'c'.repeat(64) })).toBeNull();
    expect(slugFor('My Song', 'song_ba7816bf8f01', [])).toBe('My Song');
    expect(slugFor('My Song', 'song_ba7816bf8f01', ['my song'])).toBe('My Song (bf8f01)');
    expect(slugFor('a/b:c', 'song_x', [])).toBe('a b c');
  });
});

describe('song library on disk', () => {
  beforeEach(() => {
    setFileStore(new MemoryFileStore());
    usePrefs.setState({ home: '/Users/test/Documents/StruKture', recent: [], lastProject: '' });
    useLibrary.setState({ entries: [], scannedAt: 0 });
    useApp.setState({ songs: [], activeSong: 0 });
    allSongData().clear();
  });

  it('writes song.json + analysis.json under Songs/<slug> and restores work + analysis for the same id', async () => {
    const i = useApp.getState().addSong({ name: 'Night Drive', dur: 3, bpm: 120, nEv: 0, source: 'C:\\music\\night.wav', id: 'song_ba7816bf8f01', fingerprint: fp });
    const id = useApp.getState().songs[i].id;
    const d = songDataFor(id);
    d.analysis = fakeAnalysis();
    d.notes = [{ id: 'n1', lane: 1, start: 4, dur: 1, label: 'Riser', velocity: 0.7, curve: 'swell' }];
    d.seeded = true;
    expect(await writeSongRecord(id)).not.toBeNull();
    expect(await writeAnalysisCache(id)).toBe(true);
    const dir = await songDirFor(id, 'Night Drive');
    expect(dir).toBe('/Users/test/Documents/StruKture/Songs/Night Drive');
    const entries = await libraryIndex(true);
    expect(entries.map((e) => e.record.id)).toEqual([id]);
    expect(songEntry(id)?.record.notes[0].label).toBe('Riser');
    const A = await readAnalysisCache(songEntry(id)!);
    expect(A?.bpm).toBe(120);
    // a fresh session: same id, empty engine data → everything comes back without analysing
    allSongData().clear();
    const entry = await restoreFromLibrary(id);
    expect(entry).not.toBeNull();
    const d2 = songDataFor(id);
    expect(d2.notes[0].label).toBe('Riser');
    expect(d2.analysis?.beats).toEqual([0, 0.5, 1, 1.5]);
  });

  it('debounces record writes after edits', async () => {
    vi.useFakeTimers();
    try {
      const i = useApp.getState().addSong({ name: 'Debounce', dur: 3, bpm: null, nEv: 0, source: 'x.wav', id: 'song_cccccccccccc', fingerprint: { sha256: 'c'.repeat(64), size: 1, durationSec: 3 } });
      const id = useApp.getState().songs[i].id;
      songDataFor(id).notes = [{ id: 'n1', lane: 0, start: 0, dur: 1, label: 'A', velocity: 1, curve: 'pluck' }];
      scheduleSongRecordWrite(id);
      scheduleSongRecordWrite(id);
      await vi.advanceTimersByTimeAsync(2900);
      expect((await libraryIndex(true)).length).toBe(0);
      await vi.advanceTimersByTimeAsync(200);
      await vi.advanceTimersByTimeAsync(50);
      expect((await libraryIndex(true)).map((e) => e.record.title)).toEqual(['Debounce']);
    } finally {
      vi.useRealTimers();
    }
  });
});
