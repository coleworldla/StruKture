/**
 * BACKUP STRUKTURE [0.43.0] — songs, stems and analysis by file (§2.9, §2.10, I10): the plan, row by row — a song folder
 * that existed before the copy is never a destination, equal stems are used where they lie, a song this computer has
 * nothing of gets its folder by the library's own rule under the LIVE computer's id, the analysis always goes to the
 * mirror cache (and into a folder the copy made) and is indexed in files.json; a STANDBY never analyses a song; the
 * mirror analysis wins over the library's while BACKUP is on; the library's writes into an older folder wait (record,
 * audio cache) or never go (the LIVE computer's analysis), and go once this computer is LIVE and stopped for 2 s; the
 * readiness says what is complete, what is missing and where the analyses differ.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  audioHere, buildOffer, computeReadiness, filesIndex, libraryWriteRule, mirrorAnalysisFor, mirrorAnalysisPath, mirrorAudioPath, mirrorStemPath, onFiles, onManifest, orderFetch, planBackupFiles,
  relocateSongTo, resetBackupFilesForTest, setFilesIndexForTest, startBackupFiles, startLibraryFlushWatch,
} from './backupFiles';
import { logEntries } from '@/log/log';
import { hooks, resetBackupHooksForTest } from './backupHooks';
import { resetBackupGateForTest, setPageHolds } from './backupGate';
import { applyBackupStatus, resetBackupStoreForTest } from './backupStore';
import { libraryIndex, queuedLibraryWrites, resetLibraryGateForTest, useLibrary, writeAnalysisCache, writeSongRecord, type LibraryEntry } from './libraryStore';
import type { BackupManifest, InboxFiles } from './backupProtocol';
import type { SongRecord, AnalysisCache } from './library';
import { allSongData, setActiveSong, songDataFor } from './state';
import { useTransport } from './clock';
import { useApp } from '@/store/app';
import { fs, setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { usePrefs } from '@/persist/prefs';
import { f32ToB64 } from '@/persist/b64';
import { installBackupHost, settle, uninstallBackupHost, type FakeBackupHost } from '@/test/backupTestKit';
import * as analysis from './analysis';

vi.mock('./analysis', async (importOriginal) => {
  const real = await importOriginal<typeof import('./analysis')>();
  return { ...real, analyzeBuffer: vi.fn(real.analyzeBuffer) };
});

const HOME = '/Users/test/Documents/StruKture';
const SONGS = `${HOME}/Songs`;
const sha = (n: number) => n.toString(16).padEnd(64, 'e');
const asha = (n: number) => n.toString(16).padEnd(64, 'a');
const idOf = (n: number) => `song_${sha(n).slice(0, 12)}`;

const entry = (id: string, s: string, dir: string, audio: string, o: Partial<LibraryEntry> = {}): LibraryEntry =>
  ({ record: { id, fingerprint: { sha256: s, size: 1, durationSec: 100 }, audio: { path: audio, name: 'a.wav' }, title: id } as SongRecord, dir, recordPath: `${dir}/song.json`, ...o });

/** the LIVE computer's files of three songs: one this computer has, one it has under another id, one it has nothing of */
function manifest(): BackupManifest {
  const files = (n: number, stem = sha(70 + n)) => [
    { kind: 'audio' as const, rel: `Source/s${n}.wav`, size: 1000, sha256: sha(n) },
    { kind: 'analysis' as const, rel: 'analysis.json', size: 100, sha256: asha(n) },
    { kind: 'stem' as const, rel: 'Stems/j1/m/j1_ch/drums.wav', size: 500, sha256: stem },
    { kind: 'stem' as const, rel: 'Stems/j1/m/j1_ch/bass.wav', size: 500, sha256: sha(90 + n) },
    { kind: 'capture' as const, rel: 'AudioSlice/capture.json', size: 10, sha256: sha(60 + n) },
  ];
  return { show: 'show-A', songs: [1, 2, 3].map((n) => ({ id: idOf(n), sha: sha(n), title: `Song ${n}`, files: files(n) })) };
}

describe('the plan (pure), row by row', () => {
  const lib = [
    entry(idOf(1), sha(1), 'C:/Songs/Song 1', 'C:/Audio/s1.wav'),          // its own record
    entry('song_otherother1', sha(2), 'C:/Songs/Other', 'C:/Audio/other.wav'),  // the same audio under another song
  ];
  const localSha = new Map([['C:/Songs/Song 1/Stems/j1/m/j1_ch/drums.wav', sha(71)], ['C:/Songs/Song 1/Stems/j1/m/j1_ch/bass.wav', 'f'.repeat(64)]]);

  it('names no song folder that existed before the copy, uses equal stems where they lie, sends the analysis to the mirror cache', () => {
    const p = planBackupFiles(manifest(), lib, 'C:/Home', { localSha });
    for (const f of p.fetch) expect(f.dst.startsWith('C:/Home/Backup/') || f.dst.startsWith('C:/Home\\Backup')).toBe(true);
    const one = p.places.get(idOf(1))!;
    expect(one).toMatchObject({ folder: 'C:/Songs/Song 1', made: false, audioPath: 'C:/Audio/s1.wav', analysisPath: mirrorAnalysisPath('C:/Home', idOf(1), asha(1)) });
    expect(one.stems['j1/m/j1_ch/drums.wav']).toBe('C:/Songs/Song 1/Stems/j1/m/j1_ch/drums.wav');
    expect(one.stems['j1/m/j1_ch/bass.wav']).toBe(mirrorStemPath('C:/Home', idOf(1), sha(1), 'j1/m/j1_ch/bass.wav'));
    expect(p.stemsDiffer).toEqual([`${idOf(1)}|j1/m/j1_ch/bass.wav`]);
    const two = p.places.get(idOf(2))!;
    expect(two).toMatchObject({ audioPath: 'C:/Audio/other.wav', made: false });
    expect(p.secondFolder).toEqual([idOf(2)]);
    expect(p.fetch.filter((f) => f.songId === idOf(2)).map((f) => f.kind).sort()).toEqual(['analysis', 'stem', 'stem']);
    expect(p.fetch.some((f) => f.kind === 'audio' || f.kind === 'capture')).toBe(false);
    expect(p.needFolder).toEqual([{ id: idOf(3), sha: sha(3), title: 'Song 3' }]);
    expect(p.fetch.every((f) => f.replace === false)).toBe(true);
  });

  it('a song this computer has nothing of gets everything into the folder the copy made — the analysis both there and in the mirror', () => {
    const made = { [`${idOf(3)}|${sha(3)}`]: 'C:/Home/Songs/Song 3' };
    const p = planBackupFiles(manifest(), lib, 'C:/Home', { localSha, made });
    expect(p.needFolder).toEqual([]);
    const three = p.fetch.filter((f) => f.songId === idOf(3)).map((f) => [f.kind, f.dst]);
    expect(three).toEqual([
      ['audio', 'C:/Home/Songs/Song 3/Source/s3.wav'],
      ['analysis', mirrorAnalysisPath('C:/Home', idOf(3), asha(3))],
      ['analysis', 'C:/Home/Songs/Song 3/analysis.json'],
      ['stem', 'C:/Home/Songs/Song 3/Stems/j1/m/j1_ch/drums.wav'],
      ['stem', 'C:/Home/Songs/Song 3/Stems/j1/m/j1_ch/bass.wav'],
      ['capture', 'C:/Home/Songs/Song 3/AudioSlice/capture.json'],
    ]);
    // files already here are not asked for again
    const again = planBackupFiles(manifest(), lib, 'C:/Home', { localSha, made, done: new Set(['C:/Home/Songs/Song 3/Source/s3.wav']) });
    expect(again.fetch.some((f) => f.dst === 'C:/Home/Songs/Song 3/Source/s3.wav')).toBe(false);
  });

  it('a song whose record is here but whose audio is not gets its audio beside the copy, and its analysis and stems as any song of its own', () => {
    const gone = [entry(idOf(1), sha(1), 'C:/Songs/Song 1', 'E:/unplugged/s1.wav', { audioMissing: true })];
    const p = planBackupFiles(manifest(), gone, 'C:/Home', { localSha });
    expect(p.needFolder.map((x) => x.id)).not.toContain(idOf(1));
    const one = p.places.get(idOf(1))!;
    expect(one).toMatchObject({ folder: 'C:/Songs/Song 1', made: false, audioPath: mirrorAudioPath('C:/Home', idOf(1), sha(1), 'Source/s1.wav') });
    expect(one.audioPath.startsWith('C:/Home/Backup/audio/')).toBe(true);
    expect(one.stems['j1/m/j1_ch/drums.wav']).toBe('C:/Songs/Song 1/Stems/j1/m/j1_ch/drums.wav');
    expect(p.fetch.filter((f) => f.songId === idOf(1)).map((f) => [f.kind, f.dst])).toEqual([
      ['audio', one.audioPath],
      ['analysis', mirrorAnalysisPath('C:/Home', idOf(1), asha(1))],
      ['stem', mirrorStemPath('C:/Home', idOf(1), sha(1), 'j1/m/j1_ch/bass.wav')],
    ]);
  });

  it('asks for the LIVE song first, then the next, then the set list — every audio and analysis before any stem', () => {
    const made = { [`${idOf(3)}|${sha(3)}`]: 'C:/Home/Songs/Song 3' };
    const p = planBackupFiles(manifest(), lib, 'C:/Home', { localSha, made });
    const order = orderFetch(p.fetch, [idOf(1), idOf(2), idOf(3)], idOf(3), idOf(2));
    const firstStem = order.findIndex((f) => f.kind === 'stem');
    expect(order.slice(0, firstStem).every((f) => f.kind !== 'stem')).toBe(true);
    expect(order.slice(firstStem).every((f) => f.kind === 'stem')).toBe(true);
    expect([...new Set(order.slice(0, firstStem).map((f) => f.songId))]).toEqual([idOf(3), idOf(2), idOf(1)]);
  });

  it('relocates a song\'s audio and pointed stems to this computer\'s files', () => {
    const p = planBackupFiles(manifest(), lib, 'C:/Home', { localSha });
    const ps = { id: idOf(1), title: 'Song 1', audio: { path: 'D:/Main/s1.wav', durationSec: 100 }, tcOffset: '00:00:00:00', bpm: 120, fingerprint: { sha256: sha(1), size: 1, durationSec: 100 },
      stems: { jobId: 'j1', dir: 'D:/Main/Songs/Song 1/Stems/j1', trackDir: 'D:/Main/Songs/Song 1', backend: 'demucs', model: 'm', files: { drums: { path: 'D:/Main/Songs/Song 1/Stems/j1/m/j1_ch/drums.wav' } } } };
    const r = relocateSongTo(ps, p.places.get(idOf(1)), lib);
    expect(r.audio.path).toBe('C:/Audio/s1.wav');
    expect(r.stems!.files.drums.path).toBe('C:/Songs/Song 1/Stems/j1/m/j1_ch/drums.wav');
    expect(r.stems).toMatchObject({ dir: 'C:/Songs/Song 1/Stems/j1', trackDir: 'C:/Songs/Song 1' });
    expect(ps.audio.path).toBe('D:/Main/s1.wav');           // the partition itself is untouched
  });

  it('before a plan places a song, its audio is the library\'s record of the bytes or none — never a file at the LIVE computer\'s path', () => {
    // two laptops set up alike: a file may lie at the LIVE computer's path here with other bytes (an older export)
    const ps = { id: idOf(9), title: 'Intro', audio: { path: 'C:/Users/me/Music/Show/Intro.wav', durationSec: 100 }, tcOffset: '00:00:00:00', bpm: 120, fingerprint: { sha256: sha(9), size: 1, durationSec: 100 } };
    expect(relocateSongTo(ps, undefined, []).audio.path).toBe('');
    expect(relocateSongTo(ps, undefined, [entry('song_another0009', sha(9), 'C:/Songs/Intro', 'C:/Audio/intro.wav')]).audio.path).toBe('C:/Audio/intro.wav');
  });
});

// ---------- on a STANDBY ----------

const AN = (bpm: number, s: string): AnalysisCache => ({
  v: 1, id: 'x', sha256: s, dur: 100, sr: 44100, bpm, beatDur: 60 / bpm, totalBeats: 4, beats: [0, 0.5, 1, 1.5], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] },
  sections: [], bassNotes: [], curves: { energy: f32ToB64(new Float32Array(4)) } as AnalysisCache['curves'], flux: f32ToB64(new Float32Array(4)), wpk: f32ToB64(new Float32Array(4)),
});

async function record(n: number, folder: string, o: Partial<SongRecord> = {}): Promise<void> {
  const rec = { v: 1, id: idOf(n), title: `Song ${n}`, fingerprint: { sha256: sha(n), size: 1, durationSec: 100 }, audio: { path: `${HOME}/Audio/s${n}.wav`, name: `s${n}.wav` }, tcOffset: '00:00:00:00', bpm: 100, notes: [], kfTracks: [], cues: [], seeded: false, savedAt: 'then', ...o };
  await fs().writeText(`${SONGS}/${folder}/song.json`, JSON.stringify(rec));
  await fs().writeText(`${HOME}/Audio/s${n}.wav`, 'audio');
}

let host: FakeBackupHost;
let stops: (() => void)[] = [];

beforeAll(async () => { await import('./songs'); await import('./timecode'); }, 60000);

beforeEach(async () => {
  setFileStore(new MemoryFileStore());
  usePrefs.setState({ home: HOME, recent: [], lastProject: '' });
  useLibrary.setState({ entries: [], scannedAt: 0, unreadable: [], rootUnreadable: null, complete: true });
  resetLibraryGateForTest();
  useApp.setState({ songs: [], activeSong: 0 });
  allSongData().clear();
  setActiveSong(null);
  host = installBackupHost({ role: 'standby', designation: 'BACKUP', epoch: 4, peer: { designation: 'MAIN', role: 'live' } });
  setPageHolds({ osc: true, dmx: true, midi: true, audio: true }, 'standby', 4);
  applyBackupStatus(host.status);
  vi.mocked(analysis.analyzeBuffer).mockClear();
});

afterEach(() => {
  for (const s of stops) s();
  stops = [];
  useTransport.setState({ playing: false });
  resetBackupFilesForTest(); resetBackupHooksForTest(); resetBackupGateForTest(); resetBackupStoreForTest();
  uninstallBackupHost();
  vi.useRealTimers();
});

function addSongs(...ns: number[]): void {
  for (const n of ns) useApp.getState().addSong({ name: `Song ${n}`, dur: 100, bpm: 120, nEv: 0, source: `${HOME}/Audio/s${n}.wav`, id: idOf(n), fingerprint: { sha256: sha(n), size: 1, durationSec: 100 } }, { activate: false });
}

describe('a manifest on the STANDBY', () => {
  it('makes the folder of a song it has nothing of under the LIVE computer\'s id, lists it in files.json and asks native for its files', async () => {
    await record(1, 'Song 1');
    await libraryIndex(true);
    stops.push(startBackupFiles());
    addSongs(1, 3);
    const p = await onManifest(manifest());
    const made = filesIndex().made[`${idOf(3)}|${sha(3)}`];
    expect(made).toBe(`${SONGS}/Song 3`);
    expect((await fs().stat(made)).isDir).toBe(true);
    const fetch = host.out('fetch').flatMap((m) => (m as unknown as { files: { dst: string; songId: string }[] }).files);
    expect(fetch.filter((f) => f.songId === idOf(3)).map((f) => f.dst)).toContain(`${SONGS}/Song 3/Source/s3.wav`);
    // song 1's own folder is never a destination
    expect(fetch.some((f) => f.dst.startsWith(`${SONGS}/Song 1`))).toBe(false);
    expect(p.places.get(idOf(1))!.audioPath).toBe(`${HOME}/Audio/s1.wav`);
    await new Promise((r) => setTimeout(r, 700));
    const onDisk = JSON.parse(await fs().readText(`${HOME}/Backup/files.json`)) as { made: Record<string, string> };
    expect(onDisk.made[`${idOf(3)}|${sha(3)}`]).toBe(`${SONGS}/Song 3`);
  });

  it('a song whose record is here but whose audio is not (an unplugged drive) gets its audio and analysis copied, and counts as here once they arrive', async () => {
    await record(1, 'Song 1', { audio: { path: 'E:/unplugged/s1.wav', name: 's1.wav' } });
    await libraryIndex(true);
    stops.push(startBackupFiles());
    addSongs(1);
    const m: BackupManifest = { show: 'show-A', songs: [manifest().songs[0]] };
    m.songs[0].files = m.songs[0].files.filter((f) => f.kind === 'audio' || f.kind === 'analysis');
    const p = await onManifest(m);
    const audioDst = mirrorAudioPath(HOME, idOf(1), sha(1), 'Source/s1.wav');
    const analysisDst = mirrorAnalysisPath(HOME, idOf(1), asha(1));
    const fetch = host.out('fetch').flatMap((x) => (x as unknown as { files: { dst: string }[] }).files.map((f) => f.dst));
    expect(fetch).toEqual([audioDst, analysisDst]);
    expect(p.needFolder).toEqual([]);
    expect(logEntries().some((e) => e.src === 'backup' && /gets no song folder/.test(e.msg))).toBe(false);
    expect(audioHere(idOf(1))).toBe(false);
    expect((await computeReadiness()).missing).toEqual([{ songId: idOf(1), title: 'Song 1', what: ['audio', 'analysis'] }]);
    await fs().writeText(audioDst, 'audio');
    await fs().writeText(analysisDst, JSON.stringify(AN(128, sha(1))));
    await onFiles({ kind: 'files', queued: 0, done: [
      { songId: idOf(1), kind: 'audio', rel: 'Source/s1.wav', dst: audioDst, sha256: sha(1) },
      { songId: idOf(1), kind: 'analysis', rel: 'analysis.json', dst: analysisDst, sha256: asha(1) },
    ], failed: [], bytesLeft: 0, rateBps: 0 } as InboxFiles);
    expect(audioHere(idOf(1))).toBe(true);
    expect(useApp.getState().songs[0]).toMatchObject({ source: audioDst, missing: false });
    expect((await computeReadiness()).missing).toEqual([]);
  });

  it('a song whose own file is gone plays the song library\'s copy of it: its audio is not fetched again [0.66.1]', async () => {
    await record(1, 'Song 1', { audio: { path: 'E:/unplugged/s1.wav', name: 's1.wav' }, audioCopy: { file: 'Source/s1.wav', sha256: sha(1) } });
    await fs().writeText(`${SONGS}/Song 1/Source/s1.wav`, 'audio');
    await libraryIndex(true);
    stops.push(startBackupFiles());
    addSongs(1);
    const p = await onManifest({ show: 'show-A', songs: [manifest().songs[0]] });
    expect(p.places.get(idOf(1))!.audioPath).toBe(`${SONGS}/Song 1/Source/s1.wav`);
    expect(host.out('fetch').flatMap((x) => (x as unknown as { files: { kind: string }[] }).files).some((f) => f.kind === 'audio')).toBe(false);
  });

  it('an analysis that arrives is indexed, played by the song, and the readiness says what is still missing', async () => {
    await record(1, 'Song 1', { analysisCache: { v: 1, file: 'analysis.json' } });
    await fs().writeText(`${SONGS}/Song 1/analysis.json`, JSON.stringify(AN(100, sha(1))));
    await libraryIndex(true);
    stops.push(startBackupFiles());
    addSongs(1);
    const m: BackupManifest = { show: 'show-A', songs: [manifest().songs[0]] };
    m.songs[0].files = m.songs[0].files.filter((f) => f.kind !== 'stem');
    await onManifest(m);
    let r = await computeReadiness();
    expect(r.missing).toEqual([{ songId: idOf(1), title: 'Song 1', what: ['analysis'] }]);
    expect(r.complete).toBe(false);
    expect(r.analysisDiffers).toEqual([idOf(1)]);               // its own analysis.json is not the LIVE computer's
    const dst = mirrorAnalysisPath(HOME, idOf(1), asha(1));
    await fs().writeText(dst, JSON.stringify(AN(128, sha(1))));
    await onFiles({ kind: 'files', queued: 0, done: [{ songId: idOf(1), kind: 'analysis', rel: 'analysis.json', dst, sha256: asha(1) }], failed: [], bytesLeft: 0, rateBps: 0 } as InboxFiles);
    expect(filesIndex().analysis[idOf(1)]).toEqual({ asha256: asha(1), path: dst, sha: sha(1), channel: 'stereo' });
    expect((await mirrorAnalysisFor(idOf(1), sha(1)))!.bpm).toBe(128);
    r = await computeReadiness();
    expect(r.missing).toEqual([]);
    expect(r.songsReady).toBe(1);
  });
});

describe('the analysis', () => {
  it('a STANDBY never analyses a song itself: without the LIVE computer\'s analysis it waits', async () => {
    stops.push(startBackupFiles());
    addSongs(1);
    songDataFor(idOf(1)).buffer = { duration: 100 } as AudioBuffer;
    const { activateSong } = await import('./songs');
    await activateSong(0, { mirror: true });
    expect(analysis.analyzeBuffer).not.toHaveBeenCalled();
    expect(songDataFor(idOf(1)).analysis).toBeNull();
    expect(hooks.mayAnalyse(idOf(1))).toBe(false);
  });

  it('the LIVE computer\'s analysis wins over the library\'s own while BACKUP is on', async () => {
    await record(1, 'Song 1', { analysisCache: { v: 1, file: 'analysis.json' } });
    await fs().writeText(`${SONGS}/Song 1/analysis.json`, JSON.stringify(AN(100, sha(1))));
    await libraryIndex(true);
    const dst = mirrorAnalysisPath(HOME, idOf(1), asha(1));
    await fs().writeText(dst, JSON.stringify(AN(128, sha(1))));
    setFilesIndexForTest({ analysis: { [idOf(1)]: { asha256: asha(1), path: dst } } });
    stops.push(startBackupFiles());
    addSongs(1);
    const { loadSongAudio } = await import('./songs');
    expect(await loadSongAudio(0, async () => ({ buffer: { duration: 100 } as AudioBuffer, fingerprint: null, path: `${HOME}/Audio/s1.wav` }))).toBe(true);
    expect(songDataFor(idOf(1)).analysis!.bpm).toBe(128);
    // BACKUP off: the library's own, as before
    setPageHolds({}, 'off');
    songDataFor(idOf(1)).buffer = null;
    songDataFor(idOf(1)).analysis = null;
    expect(await loadSongAudio(0, async () => ({ buffer: { duration: 100 } as AudioBuffer, fingerprint: null, path: `${HOME}/Audio/s1.wav` }))).toBe(true);
    expect(songDataFor(idOf(1)).analysis!.bpm).toBe(100);
  });
});

describe('the LIVE computer\'s offer', () => {
  it('names the audio, the analysis it plays (the mirror\'s while BACKUP is on, X13), the pointed stems and the AS capture', async () => {
    setPageHolds({ osc: false, dmx: false, midi: false, audio: false }, 'live', 5);
    await record(1, 'Song 1', { analysisCache: { v: 1, file: 'analysis.json' } });
    await fs().writeText(`${SONGS}/Song 1/analysis.json`, JSON.stringify(AN(100, sha(1))));
    await fs().writeText(`${SONGS}/Song 1/AudioSlice/capture.json`, '{}');
    await fs().writeText(`${SONGS}/Song 1/Stems/j1/m/j1_ch/drums.wav`, 'stem');
    await libraryIndex(true);
    addSongs(1);
    songDataFor(idOf(1)).stems = { jobId: 'j1', dir: `${SONGS}/Song 1/Stems/j1`, trackDir: `${SONGS}/Song 1`, backend: 'demucs', model: 'm', files: { drums: { path: `${SONGS}/Song 1/Stems/j1/m/j1_ch/drums.wav` } }, buffers: {}, curves: {} };
    let o = await buildOffer('show-A');
    expect(o.files.map((f) => [f.kind, f.rel])).toEqual([['audio', 'Source/s1.wav'], ['analysis', 'analysis.json'], ['stem', 'Stems/j1/m/j1_ch/drums.wav'], ['capture', 'AudioSlice/capture.json']]);
    expect(o.files[1].path).toBe(`${SONGS}/Song 1/analysis.json`);
    const dst = mirrorAnalysisPath(HOME, idOf(1), asha(1));
    await fs().writeText(dst, JSON.stringify(AN(128, sha(1))));
    setFilesIndexForTest({ analysis: { [idOf(1)]: { asha256: asha(1), path: dst } } });
    songDataFor(idOf(1)).analysis = await mirrorAnalysisFor(idOf(1), sha(1));   // the song plays the mirror's
    o = await buildOffer('show-A');
    expect(o.files.find((f) => f.kind === 'analysis')!.path).toBe(dst);
    expect(o.show).toBe('show-A');
  });

  it('decodes nothing: every song\'s analysis is named by its path, the mirror\'s read by no one for the offer', async () => {
    setPageHolds({ osc: false, dmx: false, midi: false, audio: false }, 'live', 5);
    await record(1, 'Song 1', { analysisCache: { v: 1, file: 'analysis.json' } });
    await record(2, 'Song 2', { analysisCache: { v: 1, file: 'analysis.json' } });
    await libraryIndex(true);
    addSongs(1, 2);
    const mirror = (k: number) => mirrorAnalysisPath(HOME, idOf(k), asha(k));
    for (const k of [1, 2]) await fs().writeText(mirror(k), JSON.stringify(AN(128, sha(k))));
    setFilesIndexForTest({ analysis: Object.fromEntries([1, 2].map((k) => [idOf(k), { asha256: asha(k), path: mirror(k), sha: sha(k), channel: 'stereo' }])) });
    songDataFor(idOf(1)).analysis = await mirrorAnalysisFor(idOf(1), sha(1));   // song 1 plays the mirror's; song 2 is not loaded
    const read: string[] = [];
    const store = fs();
    const readText = store.readText.bind(store);
    store.readText = async (p: string) => { read.push(p); return readText(p); };
    const o = await buildOffer('show-A');
    expect(read.filter((p) => p.includes('/Backup/analysis/'))).toEqual([]);
    // song 2 plays the mirror's too once it is loaded: the index says so without a decode
    expect(o.files.filter((f) => f.kind === 'analysis').map((f) => [f.songId, f.path])).toEqual([[idOf(1), mirror(1)], [idOf(2), mirror(2)]]);
  });

  it('a song not loaded yet on a computer that took over: the offer names the mirror analysis it will play, from the index the copy wrote as it arrived [0.43.0 review, R3-P2]', async () => {
    await record(1, 'Song 1', { analysisCache: { v: 1, file: 'analysis.json' } });
    await record(2, 'Song 2', { analysisCache: { v: 1, file: 'analysis.json' } });
    // this computer's own library analysis of the same bytes differs (SHOW CHECK's per-song note, D4)
    for (const k of [1, 2]) await fs().writeText(`${SONGS}/Song ${k}/analysis.json`, JSON.stringify(AN(100, sha(k))));
    await libraryIndex(true);
    addSongs(1, 2);
    useApp.getState().updateSong(1, { channel: 'left' });
    // while it stood by, the copy brought the LIVE computer's analyses: song 1's of the stereo mix, song 2's of the stereo
    // mix too while song 2 plays its left channel here
    const mirror = (k: number) => mirrorAnalysisPath(HOME, idOf(k), asha(k));
    for (const k of [1, 2]) await fs().writeText(mirror(k), JSON.stringify(AN(120, sha(k))));
    await onFiles({ kind: 'files', queued: 0, done: [1, 2].map((k) => ({ songId: idOf(k), kind: 'analysis', rel: 'analysis.json', dst: mirror(k), sha256: asha(k) })), failed: [], bytesLeft: 0, rateBps: 0 } as InboxFiles);
    expect(songDataFor(idOf(1)).analysis).toBeNull();                  // neither song decoded yet
    // it took over: LIVE, BACKUP on
    setPageHolds({ osc: false, dmx: false, midi: false, audio: false }, 'live', 6);
    const offered = async () => Object.fromEntries((await buildOffer('show-A')).files.filter((f) => f.kind === 'analysis').map((f) => [f.songId, f.path]));
    expect(await offered()).toEqual({ [idOf(1)]: mirror(1), [idOf(2)]: `${SONGS}/Song 2/analysis.json` });
    // what loadSongAudio plays when song 1 comes up (X3): the mirror's, the one offered
    expect((await mirrorAnalysisFor(idOf(1), sha(1), 'stereo'))!.bpm).toBe(120);
    expect(await mirrorAnalysisFor(idOf(2), sha(2), 'left')).toBeNull();
  });

  it('names the mirror analysis only when the song plays it: not for a song on another channel, nor one playing an analysis of its own', async () => {
    setPageHolds({ osc: false, dmx: false, midi: false, audio: false }, 'live', 5);
    await record(1, 'Song 1', { analysisCache: { v: 1, file: 'analysis.json' } });
    await fs().writeText(`${SONGS}/Song 1/analysis.json`, JSON.stringify({ ...AN(100, sha(1)), channel: 'left' }));
    await libraryIndex(true);
    addSongs(1);
    // a mirror analysis kept from a run as STANDBY: of the stereo mix
    const dst = mirrorAnalysisPath(HOME, idOf(1), asha(1));
    await fs().writeText(dst, JSON.stringify(AN(128, sha(1))));
    setFilesIndexForTest({ analysis: { [idOf(1)]: { asha256: asha(1), path: dst, sha: sha(1), channel: 'stereo' } } });
    const offered = async () => (await buildOffer('show-A')).files.find((f) => f.kind === 'analysis')!.path;
    useApp.getState().updateSong(0, { channel: 'left' });      // Set list › L: the song plays its left channel's analysis
    expect(await offered()).toBe(`${SONGS}/Song 1/analysis.json`);
    useApp.getState().updateSong(0, { channel: undefined });
    songDataFor(idOf(1)).analysis = { bpm: 100 } as never;     // a fresh analysis of its own in memory
    expect(await offered()).toBe(`${SONGS}/Song 1/analysis.json`);
    songDataFor(idOf(1)).analysis = await mirrorAnalysisFor(idOf(1), sha(1));
    expect(await offered()).toBe(dst);
  });
});

describe('the library rule (I10)', () => {
  it('a record into an older folder waits, the LIVE computer\'s analysis never goes into one, a folder the copy made is written', async () => {
    await record(1, 'Song 1');
    await record(3, 'Song 3');
    await libraryIndex(true);
    setFilesIndexForTest({ made: { [`${idOf(3)}|${sha(3)}`]: `${SONGS}/Song 3` } });
    stops.push(startBackupFiles());
    addSongs(1, 3);
    const before = await fs().readText(`${SONGS}/Song 1/song.json`);
    songDataFor(idOf(1)).notes = [{ id: 'n', lane: 0, start: 1, dur: 1, label: 'Applied', velocity: 1, curve: 'pluck' }];
    expect(await writeSongRecord(idOf(1))).toBeNull();
    expect(await fs().readText(`${SONGS}/Song 1/song.json`)).toBe(before);
    expect(queuedLibraryWrites()).toEqual([{ id: idOf(1), kinds: ['record'] }]);
    // the LIVE computer's analysis in memory: never written into the older folder, not even later
    const dst = mirrorAnalysisPath(HOME, idOf(1), asha(1));
    await fs().writeText(dst, JSON.stringify(AN(128, sha(1))));
    setFilesIndexForTest({ made: { [`${idOf(3)}|${sha(3)}`]: `${SONGS}/Song 3` }, analysis: { [idOf(1)]: { asha256: asha(1), path: dst } } });
    songDataFor(idOf(1)).analysis = await mirrorAnalysisFor(idOf(1), sha(1));
    expect(libraryWriteRule(idOf(1), 'analysis')).toBe('skip');
    expect(await writeAnalysisCache(idOf(1))).toBe(false);
    expect(await fs().stat(`${SONGS}/Song 1/analysis.json`).then((s) => s.exists)).toBe(false);
    expect(libraryWriteRule(idOf(1), 'audioCache')).toBe('queue');
    // the copy's own folder is written
    expect(libraryWriteRule(idOf(3), 'record')).toBe('write');
    expect(await writeSongRecord(idOf(3))).not.toBeNull();
  });

  it('what waited goes once this computer is LIVE and stopped for 2 s — never while it plays right after a takeover', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    let now = 0;
    await record(1, 'Song 1');
    await libraryIndex(true);
    stops.push(startBackupFiles());
    addSongs(1);
    songDataFor(idOf(1)).notes = [{ id: 'n', lane: 0, start: 1, dur: 1, label: 'Applied', velocity: 1, curve: 'pluck' }];
    expect(await writeSongRecord(idOf(1))).toBeNull();
    setPageHolds({ osc: false, dmx: false, midi: false, audio: false }, 'live', 5);   // took over
    useTransport.setState({ playing: true });
    startLibraryFlushWatch(() => now);
    for (let t = 0; t < 10; t++) { now += 500; await vi.advanceTimersByTimeAsync(500); }
    expect(queuedLibraryWrites()).toHaveLength(1);
    useTransport.setState({ playing: false });
    now += 500; await vi.advanceTimersByTimeAsync(500);
    now += 1000; await vi.advanceTimersByTimeAsync(1000);
    expect(queuedLibraryWrites()).toHaveLength(1);              // stopped 1.5 s: not yet
    now += 1000; await vi.advanceTimersByTimeAsync(1000);
    vi.useRealTimers();
    await settle(10);
    expect(queuedLibraryWrites()).toHaveLength(0);
    expect(JSON.parse(await fs().readText(`${SONGS}/Song 1/song.json`)).notes[0].label).toBe('Applied');
  });

  it('with BACKUP off every write goes as before', async () => {
    setPageHolds({}, 'off');
    expect(libraryWriteRule(idOf(1), 'record')).toBe('write');
    expect(libraryWriteRule(idOf(1), 'analysis')).toBe('write');
  });
});
