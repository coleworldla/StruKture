/**
 * BACKUP STRUKTURE [0.43.0] — loadProject's steps as helpers (§2.6): a show saved and opened again is byte for byte the
 * show (the file's keys in 0.42.0's order), opening a file is the same as applying its set list, songs and project-wide
 * keys one by one, a song's work applied in place keeps its audio, analysis and stems' buffers, re-points the engine for
 * the active song, pushes no undo and marks nothing unsaved, and the open is a busy interval of its own (`project`).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { loadProject, serializeProject, useProject, type ProjectFile } from './project';
import { applyProjectWide, applySetlist, applySongNotch, applySongWork, projectSongOf } from './projectApply';
import { cutPartitions, notchKey, PROJECT_WIDE_KEYS, songKey, type NotchPart, type SetlistPart, type SongPart } from './backupPartitions';
import { allSongData, E, setActiveSong, songDataFor } from './state';
import { suppressDirty } from './projectStore';
import { undoDepth } from './notes';
import { busyNow, resetMachineHealthForTest } from './machineHealth';
import { useApp } from '@/store/app';
import { useSettings, defaultSettings } from '@/settings/settings';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { usePrefs } from '@/persist/prefs';
import { useLibrary } from './libraryStore';
import { fileId } from './songIdentity';
import { clearLog, logEntries } from '@/log/log';
import type { Analysis } from './analysis';

const sha = (n: number) => n.toString(16).padEnd(64, 'c');
const idOf = (n: number) => `song_${sha(n).slice(0, 12)}`;

function show(): ProjectFile {
  useSettings.getState().replace({ ...defaultSettings(), fps: '25' });
  useApp.setState({ songs: [], activeSong: 0 });
  allSongData().clear();
  setActiveSong(null);
  useProject.setState({ name: 'Apply show', started: true });
  for (let k = 1; k <= 3; k++) {
    const i = useApp.getState().addSong({ name: `Song ${k}`, dur: 100 + k, bpm: 120 + k, nEv: 0, source: `C:/music/s${k}.wav`, id: idOf(k), fingerprint: { sha256: sha(k), size: 1000 * k, durationSec: 100 + k }, tcOffset: `01:0${k}:00:00`, channel: k === 2 ? 'left' : undefined, dj: k === 3 ? { title: 'T', via: 'xml', artist: 'A', deckKeys: ['1:2:3'] } : undefined }, { activate: false });
    const d = songDataFor(useApp.getState().songs[i].id);
    d.notes = [{ id: `n${k}`, lane: 0, start: k, dur: 1, label: 'Hit', velocity: 0.8, curve: 'pluck', kf: [[0, 0, 'smooth'], [1, 1]] }];
    d.kfTracks = [{ id: `kt${k}`, name: 'Beam', addr: '/beam', color: '#7dd8ff', smooth: true, keys: [[0, 0], [8, 1, 'stepped']] }];
    d.cues = [{ id: `c${k}`, t: 12.5, name: 'GO', dept: 'lighting', notes: 'go' }];
    d.sections = [{ name: 'Intro', start: 0, end: 10, color: '#123456' } as never];
    d.sectionsEdited = k === 1;
    d.tempoMap = k === 3 ? [{ start: 0, bpm: 120 }, { start: 50, bpm: 128 }] : undefined;
    d.notchProfiles = k === 1 ? [{ schema: 'x', source: { file: 'a.dfx' }, compositions: [], inspectedAt: 'now', warnings: [] } as never] : [];
    d.lightactPresets = k === 2 ? [{ id: 'p1', projectPath: 'C:/la/show.la', breadcrumb: 'a', rows: [], excludedTrackIds: [], holdToLayerEnd: false, errorTarget: 0.01, updatedAt: 'now', destination: {} } as never] : [];
    d.stems = k === 1 ? { jobId: 'j1', dir: 'C:/Songs/S1/Stems/j1', trackDir: 'C:/Songs/S1', backend: 'demucs', model: 'htdemucs', files: { drums: { path: 'C:/Songs/S1/Stems/j1/m/j1_l/drums.wav' } }, buffers: {}, curves: {} } : undefined;
  }
  E.lanes.push({ name: 'Extra', color: '#5b9bd5' });
  return JSON.parse(JSON.stringify(serializeProject())) as ProjectFile;
}

const comparable = (f: ProjectFile) => JSON.stringify({ ...f, strukture: { ...f.strukture, savedAt: '' } });

beforeEach(() => {
  setFileStore(new MemoryFileStore());
  usePrefs.setState({ home: '/Users/test/Documents/StruKture', recent: [], lastProject: '' });
  useLibrary.setState({ entries: [], scannedAt: 0 });
  useProject.setState({ path: '', name: '', dirty: false, started: false, loading: false });
});

describe('loadProject through the helpers', () => {
  it('a show saved and opened again is the same file, its keys in their order', async () => {
    const file = show();
    expect(Object.keys(file)).toEqual(['version', 'name', 'smpteRate', 'setlist', 'cues', 'mappings', 'strukture']);
    expect(Object.keys(file.strukture)).toEqual(['schema', 'savedAt', 'name', 'songs', 'activeSongId', 'lanes', 'laneCfg', 'notes', 'keyframeTracks', 'cues', 'parameterGroups', 'notchProfiles', 'lightactPresets', 'mappings', 'bands', 'timecode', 'layouts', 'curvePresets', 'reuseLibrary', 'settings', 'midiChans', 'rtGains', 'moods']);
    expect(Object.keys(file.strukture.songs[0])).toEqual(['id', 'title', 'audio', 'tcOffset', 'bpm', 'fingerprint', 'sections', 'sectionsEdited', 'stems']);
    await loadProject(JSON.parse(JSON.stringify(file)));
    expect(comparable(serializeProject())).toBe(comparable(file));
  });

  it('opening a file is the same as applying its set list, songs and project-wide keys', async () => {
    const file = show();
    await loadProject(JSON.parse(JSON.stringify(file)));
    const opened = comparable(serializeProject());
    // the same file applied piece by piece onto an empty workspace
    useApp.setState({ songs: [], activeSong: 0 });
    allSongData().clear();
    E.lanes.length = 0;
    useSettings.getState().replace(defaultSettings());
    const parts = cutPartitions(file);
    const meta: Record<string, SongPart['song']> = {};
    for (const s of file.strukture.songs) meta[s.id] = (parts.get(songKey(s.id)) as SongPart).song;
    await suppressDirty(async () => {
      applySetlist(parts.get('setlist') as SetlistPart, meta, { audioHere: () => false });
      for (const s of file.strukture.songs) { applySongWork(s.id, parts.get(songKey(s.id)) as SongPart); applySongNotch(s.id, parts.get(notchKey(s.id)) as NotchPart); }
      applyProjectWide(Object.fromEntries(PROJECT_WIDE_KEYS.map((k) => [k, parts.get(k)])));
    });
    expect(comparable(serializeProject())).toBe(opened);
  });

  it('two songs under one stored id (a damaged file) keep their own set-list entries, as 0.42.0 opened them', async () => {
    const A = 'a'.repeat(64);
    const B = 'b'.repeat(64);
    const file = show();
    const entry = (title: string, s: string, tcOffset: string, bpm: number, dur: number) =>
      ({ id: fileId(A), title, audio: { path: `C:/m/${title}.wav`, durationSec: dur }, tcOffset, bpm, fingerprint: { sha256: s, size: 10, durationSec: dur } });
    file.strukture.songs = [entry('Bravo-kept', B, '02:00:00:00', 140, 300), entry('Alpha-own', A, '01:00:00:00', 100, 200)];
    Object.assign(file.strukture, { notes: [], keyframeTracks: [], cues: [], parameterGroups: [], notchProfiles: [], lightactPresets: [], activeSongId: null });
    await loadProject(file);
    expect(useApp.getState().songs.map((s) => [s.name, s.tcOffset, s.bpm, s.dur, s.fingerprint?.sha256])).toEqual([
      ['Bravo-kept', '02:00:00:00', 140, 300, B],
      ['Alpha-own', '01:00:00:00', 100, 200, A],
    ]);
  });

  it('two songs under one stored id (a damaged file) are two songs, each with its own tempo map, sections, stems and lyrics', async () => {
    const A = 'a'.repeat(64);
    const B = 'b'.repeat(64);
    const file = show();
    const words = (w: string) => ({ v: 1, lang: 'en', engine: 'test', model: 'test', createdAt: 'now', source: { stem: 'vocals', path: '', sha256: '' }, lines: [{ text: w, s: 1, e: 2, words: [{ w, s: 1, e: 2 }] }] });
    const entry = (title: string, s: string, dur: number, sec: string, stem: string, tempo: { start: number; bpm: number }[]) => ({
      id: fileId(A), title, audio: { path: `C:/m/${title}.wav`, durationSec: dur }, tcOffset: '00:00:00:00', bpm: 120, fingerprint: { sha256: s, size: 10, durationSec: dur },
      sections: [{ name: sec, start: 0, end: 10, e: 0, color: '#123456' }], sectionsEdited: true,
      stems: { jobId: 'j', dir: `C:/S/${title}/Stems/j`, trackDir: `C:/S/${title}`, backend: 'demucs', model: 'htdemucs', files: { drums: { path: stem } } },
      tempoMap: tempo, lyrics: words(title),
    });
    file.strukture.songs = [
      entry('Bravo-kept', B, 300, 'Bravo intro', 'C:/S/Bravo/drums.wav', [{ start: 0, bpm: 140 }, { start: 200, bpm: 150 }]),
      entry('Alpha-own', A, 200, 'Alpha verse', 'C:/S/Alpha/drums.wav', [{ start: 0, bpm: 100 }]),
    ] as never;
    Object.assign(file.strukture, { notes: [], keyframeTracks: [], cues: [], parameterGroups: [], notchProfiles: [], lightactPresets: [], activeSongId: null });
    await loadProject(file);
    const songs = useApp.getState().songs;
    // the song whose bytes the stored id names keeps it; the other one takes an id of its own bytes
    expect(songs[1].id).toBe(fileId(A));
    expect(songs[0].id).not.toBe(songs[1].id);
    expect(songs.map((s) => { const d = songDataFor(s.id); return [s.name, d.sections?.[0]?.name, d.stems?.files?.drums?.path, JSON.stringify(d.tempoMap), d.lyrics?.lines[0]?.text]; })).toEqual([
      ['Bravo-kept', 'Bravo intro', 'C:/S/Bravo/drums.wav', JSON.stringify([{ start: 0, bpm: 140 }, { start: 200, bpm: 150 }]), 'Bravo-kept'],
      ['Alpha-own', 'Alpha verse', 'C:/S/Alpha/drums.wav', JSON.stringify([{ start: 0, bpm: 100 }]), 'Alpha-own'],
    ]);
  });

  it('is a busy interval of its own while it runs (a BACKUP never takes a project opening for a stalled page)', async () => {
    resetMachineHealthForTest();
    const file = show();
    let seen: ReturnType<typeof busyNow> = null;
    await loadProject(file, async (s) => { seen = busyNow(); return { buffer: null, fingerprint: s.fingerprint ?? null, path: s.audio.path }; });
    expect(seen).toMatchObject({ kind: 'project' });
    expect(busyNow()).toBeNull();
  });
});

describe('a song applied in place', () => {
  it('keeps its audio, analysis and the stems\' buffers, re-points the engine, pushes no undo and marks nothing', async () => {
    const file = show();
    await loadProject(JSON.parse(JSON.stringify(file)));
    const id = idOf(1);
    const d = songDataFor(id);
    const buffer = { duration: 101 } as AudioBuffer;
    const analysis = { sections: [], beats: [], downbeats: [], totalBeats: 0, dur: 101 } as never;
    const stemBuf = { duration: 101 } as AudioBuffer;
    d.buffer = buffer;
    d.analysis = analysis;
    d.stems!.buffers = { drums: stemBuf };
    setActiveSong(id);
    const undoBefore = undoDepth();
    useProject.setState({ dirty: false });
    const part = JSON.parse(JSON.stringify(cutPartitions(file).get(songKey(id)))) as SongPart;
    part.notes[0].label = 'From the LIVE computer';
    part.cues.push({ id: 'c9', t: 30, name: 'NEW', dept: 'video', notes: '' });
    part.song.title = 'Renamed';
    await suppressDirty(() => applySongWork(id, part));
    expect(d.buffer).toBe(buffer);
    expect(d.analysis).toBe(analysis);
    expect(d.stems!.buffers.drums).toBe(stemBuf);
    expect(E.notes).toBe(d.notes);
    expect(E.cues).toBe(d.cues);
    expect(E.notes[0].label).toBe('From the LIVE computer');
    expect(d.cues.map((c) => c.id)).toEqual(['c1', 'c9']);
    expect(useApp.getState().songs.find((s) => s.id === id)!.name).toBe('Renamed');
    expect(undoDepth()).toBe(undoBefore);
    expect(useProject.getState().dirty).toBe(false);
    expect(projectSongOf(useApp.getState().songs.find((s) => s.id === id)!).title).toBe('Renamed');
  });

  it('a tempo map that does not fit throws before anything changed', async () => {
    const file = show();
    await loadProject(JSON.parse(JSON.stringify(file)));
    const id = idOf(2);
    const part = JSON.parse(JSON.stringify(cutPartitions(file).get(songKey(id)))) as SongPart;
    part.notes = [];
    part.song.tempoMap = [{ start: 5, bpm: 120 }];
    expect(() => applySongWork(id, part)).toThrow();
    expect(songDataFor(id).notes).toHaveLength(1);
  });

  it('a show saved with tempo changes past a song\'s end opens: those are left out, the LOG says so once, the song\'s work stays [0.64.0]', async () => {
    const file = show();
    file.strukture.songs[2].tempoMap = [{ start: 0, bpm: 120 }, { start: 50, bpm: 128 }, { start: 400, bpm: 90 }, { start: 500, bpm: 91 }];
    file.strukture.songs[1].tempoMap = [{ start: 0, bpm: 98 }];
    (file.strukture.songs[1].audio as { durationSec?: number }).durationSec = 0;      // never decoded: its length is not known
    clearLog();
    await loadProject(JSON.parse(JSON.stringify(file)));
    expect(songDataFor(idOf(3)).tempoMap).toEqual([{ start: 0, bpm: 120 }, { start: 50, bpm: 128 }]);
    expect(songDataFor(idOf(3)).notes).toHaveLength(1);
    expect(songDataFor(idOf(2)).tempoMap).toEqual([{ start: 0, bpm: 98 }]);
    const said = logEntries().filter((e) => e.msg.includes('tempo change'));
    expect(said.map((e) => [e.level, e.msg])).toEqual([['warn', '"Song 3" · 2 tempo changes past the song\'s end left out — check TEMPO']]);
    expect(useProject.getState().dirty).toBe(false);
    // one that is no tempo map at all still refuses the file, before the open show is touched
    file.strukture.songs[2].tempoMap = [{ start: 0, bpm: 9000 }];
    await expect(loadProject(JSON.parse(JSON.stringify(file)))).rejects.toThrow(/BPM must be between/);
    expect(useApp.getState().songs).toHaveLength(3);
  });

  it('a tempo change past the end of the analysis in memory is left out of its grid, not refused [0.64.0]', async () => {
    const file = show();
    await loadProject(JSON.parse(JSON.stringify(file)));
    const id = idOf(3), d = songDataFor(id);
    d.analysis = { dur: 80, sr: 48000, bpm: 120, beatDur: 0.5, totalBeats: 160, beats: [0], downbeats: [0], sections: [], events: {}, allEvents: [], bassNotes: [] } as unknown as Analysis;
    const part = JSON.parse(JSON.stringify(cutPartitions(file).get(songKey(id)))) as SongPart;
    part.song.tempoMap = [{ start: 0, bpm: 120 }, { start: 90, bpm: 128 }];
    expect(() => applySongWork(id, part)).not.toThrow();
    expect(d.tempoMap).toHaveLength(2);
    expect(d.analysis!.tempoMap).toEqual([{ start: 0, bpm: 120 }]);
  });

  it('the set list adds, removes and reorders by the LIVE computer\'s ids and keeps the active song', async () => {
    const file = show();
    await loadProject(JSON.parse(JSON.stringify(file)));
    useApp.setState({ activeSong: 1 });
    const set = cutPartitions(file).get('setlist') as SetlistPart;
    const next = { songs: [set.songs[2], set.songs[1], { id: 'song_newnewnewnew', sha256: sha(9), size: 9, durationSec: 90, title: 'New' }] };
    const r = applySetlist(next, { song_newnewnewnew: { id: 'song_newnewnewnew', title: 'New one', audio: { path: 'C:/x.wav', durationSec: 90 }, tcOffset: '00:00:00:00', bpm: 99 } }, { audioHere: () => false });
    expect(r).toEqual({ added: ['song_newnewnewnew'], removed: [idOf(1)] });
    const songs = useApp.getState().songs;
    expect(songs.map((s) => s.id)).toEqual([idOf(3), idOf(2), 'song_newnewnewnew']);
    expect(songs[2]).toMatchObject({ name: 'New one', missing: true, bpm: 99, fingerprint: { sha256: sha(9) } });
    expect(songs[useApp.getState().activeSong].id).toBe(idOf(2));
  });
});
