/**
 * Relink audio… can give a song a new id: a legacy id takes its file's fingerprint id, or a fingerprint id changes
 * because the relinked file has other bytes. The song library finds a folder by the id in its song.json, so before
 * the fix the old folder — record, caches, stems, AS capture — was left behind and an empty one started for the new id.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Analysis } from './analysis';
import type { SongRecord } from './library';
import type { ProjectSong } from './project';
import type { KfTrack, RealStems, SigNote } from './state';

const native = { on: false };
let analysed = 0;
vi.mock('@/bridge/juce', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/bridge/juce')>(),
  isNative: () => native.on,
  invoke: async (name: string, args: unknown[] = []) => (name === 'registerAudioFile' ? { ok: true, url: `native-audio/file/${encodeURIComponent(String(args[0]))}` } : {}),
}));

/** A stand-in for a decoded AudioBuffer (jsdom has no Web Audio). */
function fakeBuffer(sec = 60, sampleRate = 48000): AudioBuffer {
  const ch = new Float32Array(16);
  return { numberOfChannels: 1, length: sec * sampleRate, sampleRate, duration: sec, getChannelData: () => ch } as unknown as AudioBuffer;
}
function fakeAnalysis(bpm = 120): Analysis {
  const c = new Float32Array(600).fill(0.5);
  return { dur: 60, sr: 48000, C: { full: c, low: c, bass: c, mid: c, high: c, pitch: c, energy: c, brightness: c, vocal: c, density: c }, pitchData: c, wpk: c, flux: c, bpm, beatDur: 60 / bpm, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 120 } as Analysis;
}
/** how long the next decoded file is (seconds) */
const decoded = { sec: 60 };
vi.mock('./clock', async (importOriginal) => ({ ...await importOriginal<typeof import('./clock')>(), decodeAudio: async () => fakeBuffer(decoded.sec) }));
vi.mock('./analysis', async (importOriginal) => ({ ...await importOriginal<typeof import('./analysis')>(), analyzeBuffer: async (b: AudioBuffer) => { analysed++; return { ...fakeAnalysis(), dur: b.duration }; } }));

const { addAndAnalyze, prepareRemainingAudio, reattachFromLibrary, relinkSong, removeSong, setWarmOnOpen } = await import('./songs');
const { encodeAnalysis, stemsMeta } = await import('./library');
const { libraryIndex, pendingSongRecords, recordFor, relinkSongRecord, resetLibraryGateForTest, scheduleSongRecordWrite, songEntry, useLibrary, writeTimecodeCache, RELINKED_RECORD_FILE } = await import('./libraryStore');
/** the record of the set song `id`, else the one record under `id` */
const findById = (id: string) => songEntry(id) ?? recordFor(id, null);
const { armLaneCapture, CAPTURE_ASIDE_FILE, encodeCapture, ensureLaneCaptureLoaded, saveLaneCapture, useLaneCapture } = await import('./laneCapture');
const { registerAnalyzer, resetAnalyzers } = await import('./analyzers');
const { injectOscIn } = await import('./oscIn');
const { useTransport } = await import('./clock');
const { createProject, openProjectPath, saveProject } = await import('./project');
const { essSong, ensureEssSong, resetEssentiaForTest, setEssSongForTest, songFromFile } = await import('./essentia');
const { validateTempoMap } = await import('./tempoMap');
const { E, allSongData, setActiveSong, songDataFor } = await import('./state');
const { useApp } = await import('@/store/app');
const { defaultSettings, useSettings } = await import('@/settings/settings');
const { exists, fs, join, readJson, setFileStore, writeJson } = await import('@/persist/fs');
const { MemoryFileStore } = await import('@/persist/fsMemory');
const { usePrefs } = await import('@/persist/prefs');
const { useProject } = await import('./project');
const { songIdFromSha256 } = await import('@/persist/hash');
const { alternateId } = await import('./songIdentity');
const { clearHistory } = await import('./notes');
const { clearLog, logEntries } = await import('@/log/log');

const HOME = '/Users/test/Documents/StruKture';
const SONGS = `${HOME}/Songs`;
const OLD_SHA = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const OLD = songIdFromSha256(OLD_SHA);
/** what a song folder holds made from its audio bytes */
const CACHES = ['analysis.json', 'cache/music-left-16.wav', 'cache/tc-right-16.wav', 'spectro.bin', 'essentia.json'];

const note = (label: string, start = 1): SigNote => ({ id: `n_${label}`, lane: 0, start, dur: 1, label, velocity: 1, curve: 'pluck' });
const settle = () => new Promise((r) => setTimeout(r, 20));

function record(id: string, sha: string, over: Partial<SongRecord> = {}): SongRecord {
  return {
    v: 1, id, title: 'Night Drive', fingerprint: { sha256: sha, size: 22, durationSec: 60 }, audio: { path: 'C:/gone/night.wav', name: 'night.wav' },
    tcOffset: '00:00:00:00', channel: 'left', bpm: 120, notes: [note('On disk')], kfTracks: [], cues: [], seeded: true, savedAt: '2026-10-01T00:00:00Z',
    analysisCache: { v: 1, file: 'analysis.json' },
    audioCache: { file: 'cache/music-left-16.wav', channel: 'left', bits: 16, sha256: sha },
    tcCache: { file: 'cache/tc-right-16.wav', channel: 'right', bits: 16, sha256: sha },
    ...over,
  };
}

/** A song folder as the app leaves it: song.json, the caches of its bytes, separated stems and an AS capture. */
async function libraryFolder(name: string, rec: SongRecord, opts: { capture?: boolean } = {}): Promise<string> {
  const dir = `${SONGS}/${name}`;
  const f = fs();
  await writeJson(join(dir, 'song.json'), rec);
  await writeJson(join(dir, 'analysis.json'), encodeAnalysis(fakeAnalysis(96), rec.id, rec.fingerprint.sha256, rec.channel));
  for (const c of CACHES.slice(1)) await f.writeText(join(dir, c), `made from ${rec.fingerprint.sha256}`);
  await f.writeText(join(dir, 'Stems/job1/vocals.wav'), 'vocals');
  if (opts.capture) await f.writeText(join(dir, 'AudioSlice/capture.json'), '{"events":[]}');
  return dir;
}

function stemsIn(dir: string): RealStems {
  return { jobId: 'job1', dir: `${dir}/Stems/job1`, trackDir: dir, backend: 'Demucs', model: 'htdemucs', channel: 'left', files: { vocals: { path: `${dir}/Stems/job1/vocals.wav` } }, buffers: {}, curves: {} };
}

/** The song in the set: missing audio, its work in memory. */
function songInSet(id: string, fingerprint?: SongRecord['fingerprint']): void {
  useApp.getState().addSong({ name: 'Night Drive', dur: 60, bpm: 120, nEv: 0, source: 'C:/gone/night.wav', id, fingerprint, missing: true, channel: 'left' });
  const d = songDataFor(id);
  d.notes = [note('Kept')];
  d.seeded = true;
}

async function folders(): Promise<string[]> {
  return (await fs().list(SONGS)).filter((e) => e.isDir).map((e) => e.name);
}

async function relinkTo(path: string, bytes: string): Promise<string> {
  await fs().writeText(path, bytes);
  const id = songIdFromSha256(await fs().sha256(path));
  expect(await relinkSong(0, path)).toBe(true);
  expect(useApp.getState().songs[0].id).toBe(id);
  await settle();
  return id;
}

/** An AS capture of `n` kick hits (the first at `t0` s), as ⚡ AS → NOTES reads it. */
function capture(songId: string, n: number, t0 = 1) {
  const events = Array.from({ length: n }, (_, k) => ({ t: t0 + k, key: 'kick.onset', v: 1 }));
  return { songId, pluginId: 'audioslice', pluginName: 'AudioSlice', lanes: { 'kick.onset': { key: 'kick.onset', name: 'kick hit', color: '#f00', kind: 'hit' as const } }, events, counts: { 'kick.onset': n }, firstT: t0, lastT: t0 + n - 1, lastWall: 0, dropped: 0 };
}

/** The next `times` writes (or removals) of `path` fail as a locked file does — OneDrive, an antivirus scan, a full disk. */
function failOn(op: 'writeText' | 'remove', path: string, times = 1): void {
  const store = fs() as InstanceType<typeof MemoryFileStore>;
  let left = times;
  if (op === 'writeText') {
    const orig = store.writeText.bind(store);
    vi.spyOn(store, 'writeText').mockImplementation(async (p, text, backup) => { if (left > 0 && p === path) { left--; throw new Error('EBUSY: resource busy or locked'); } return orig(p, text, backup); });
  } else {
    const orig = store.remove.bind(store);
    vi.spyOn(store, 'remove').mockImplementation(async (p) => { if (left > 0 && p === path) { left--; throw new Error('EBUSY: resource busy or locked'); } return orig(p); });
  }
}

const warned = (text: string) => logEntries().some((e) => e.level === 'warn' && e.msg.includes(text));

beforeEach(() => {
  native.on = true;
  analysed = 0;
  decoded.sec = 60;
  clearLog();
  resetEssentiaForTest();
  setFileStore(new MemoryFileStore());
  usePrefs.setState({ home: HOME, recent: [], lastProject: '' });
  useLibrary.setState({ entries: [], scannedAt: 0, complete: true, rootUnreadable: null, unreadable: [] });
  resetLibraryGateForTest();
  useProject.setState({ path: '', name: '', dirty: false, started: true, loading: false });
  useSettings.getState().replace(defaultSettings());
  useApp.setState({ songs: [], activeSong: 0 });
  useLaneCapture.setState({ captures: {} });
  setActiveSong(null);
  allSongData().clear();
  clearHistory();
  vi.stubGlobal('fetch', async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }));
});

describe('Relink audio… carries the song\'s library record to its new id', () => {
  it('a legacy id taking its file\'s fingerprint: the same folder, its record under the new id, every cache kept', async () => {
    const path = 'D:/moved/night.wav';
    await fs().writeText(path, 'the night drive bytes');
    const sha = await fs().sha256(path);
    const dir = await libraryFolder('Night Drive', record('song_1_legacy', sha), { capture: true });
    songInSet('song_1_legacy');
    songDataFor('song_1_legacy').spec = { data: new Float32Array(4), n: 1 };
    scheduleSongRecordWrite('song_1_legacy', 60_000);

    const id = await relinkTo(path, 'the night drive bytes');
    expect(pendingSongRecords()).toBe(1);   // the activation's, for the new id: the write waiting under the old id went with it
    expect(await folders()).toEqual(['Night Drive']);   // no second, empty folder for the new id
    expect(findById(id)?.dir).toBe(dir);
    expect(findById('song_1_legacy')).toBeNull();
    const rec = await readJson<SongRecord>(join(dir, 'song.json'));
    expect(rec?.id).toBe(id);
    expect(rec?.notes.map((n) => n.label)).toEqual(['Kept']);   // written from the song's work in memory
    expect((await readJson<SongRecord>(join(dir, 'song.json.bak')))?.id).toBe('song_1_legacy');
    // the same bytes: the analysis came from analysis.json (no ANALYZING pass), and the cached channels are still named
    expect(analysed).toBe(0);
    expect(songDataFor(id).analysis?.bpm).toBe(96);
    expect(rec?.audioCache?.file).toBe('cache/music-left-16.wav');
    expect(rec?.tcCache?.file).toBe('cache/tc-right-16.wav');   // and kept by the record write the activation makes
    for (const c of CACHES) expect(await exists(join(dir, c))).toBe(true);
    expect(songDataFor(id).spec).not.toBeNull();
    expect(songDataFor(id).stems).toBeUndefined();
    expect(await exists(join(dir, 'AudioSlice/capture.json'))).toBe(true);
    // a fresh scan finds it there under the new id
    await libraryIndex(true);
    expect(findById(id)?.dir).toBe(dir);
    expect(useLibrary.getState().entries).toHaveLength(1);
  });

  it('other bytes of the same length (re-tagged, re-encoded): the work, stems and AS capture stay; the old audio\'s caches go', async () => {
    const dir = await libraryFolder('Night Drive', record(OLD, OLD_SHA, { stems: stemsMeta(stemsIn(`${SONGS}/Night Drive`)) }), { capture: true });
    songInSet(OLD, { sha256: OLD_SHA, size: 22, durationSec: 60 });
    const d = songDataFor(OLD);
    d.stems = stemsIn(dir);
    d.spec = { data: new Float32Array(4), n: 1 };
    d.sections = [{ name: 'OLD ANALYSIS', start: 0, end: 60, e: 0.5, color: '#888' }];

    const id = await relinkTo('D:/remaster/night.wav', 'the night drive bytes, re-tagged');
    expect(id).not.toBe(OLD);
    expect(await folders()).toEqual(['Night Drive']);
    expect(findById(id)?.dir).toBe(dir);
    expect(findById(OLD)).toBeNull();
    for (const c of ['cache/music-left-16.wav', 'cache/tc-right-16.wav', 'spectro.bin', 'essentia.json']) expect(await exists(join(dir, c))).toBe(false);
    // the analysis ran again for the new bytes; the analysis.json there now is of them
    expect(analysed).toBe(1);
    expect((await readJson<{ sha256: string }>(join(dir, 'analysis.json')))?.sha256).toBe(await fs().sha256('D:/remaster/night.wav'));
    expect(songDataFor(id).spec).toBeNull();
    expect(songDataFor(id).sections?.some((s) => s.name === 'OLD ANALYSIS')).toBeFalsy();
    const rec = await readJson<SongRecord>(join(dir, 'song.json'));
    expect(rec?.id).toBe(id);
    expect(rec?.fingerprint.sha256).not.toBe(OLD_SHA);
    expect(rec?.audioCache).toBeUndefined();
    expect(rec?.tcCache).toBeUndefined();
    expect(rec?.notes.map((n) => n.label)).toEqual(['Kept']);
    expect(rec?.stems?.files.vocals.path).toBe(`${dir}/Stems/job1/vocals.wav`);
    expect(songDataFor(id).stems?.jobId).toBe('job1');
    expect(await exists(join(dir, 'AudioSlice/capture.json'))).toBe(true);
  });

  it('another cut (not the same length): stems detached and the AS capture set aside, the notes kept', async () => {
    const dir = await libraryFolder('Night Drive', record(OLD, OLD_SHA, { fingerprint: { sha256: OLD_SHA, size: 22, durationSec: 75 } }), { capture: true });
    songInSet(OLD, { sha256: OLD_SHA, size: 22, durationSec: 75 });
    songDataFor(OLD).stems = stemsIn(dir);
    useLaneCapture.setState({ captures: { [OLD]: { songId: OLD, pluginId: 'as', pluginName: 'AudioSlice', lanes: {}, events: [{ t: 1, key: 'k', v: 1 }], counts: {}, firstT: 1, lastT: 1, lastWall: 0, dropped: 0 } } });

    const id = await relinkTo('D:/edit/night.wav', 'the radio edit');
    expect(findById(id)?.dir).toBe(dir);
    expect(songDataFor(id).notes.map((n) => n.label)).toEqual(['Kept']);
    expect(songDataFor(id).stems).toBeUndefined();
    expect((await readJson<SongRecord>(join(dir, 'song.json')))?.stems).toBeUndefined();
    expect(await exists(join(dir, 'Stems/job1/vocals.wav'))).toBe(true);   // detached, not deleted
    expect(useLaneCapture.getState().captures[id]).toBeUndefined();
    expect(await exists(join(dir, 'AudioSlice/capture.json'))).toBe(false);
    expect(await exists(join(dir, `AudioSlice/${CAPTURE_ASIDE_FILE}`))).toBe(true);
  });

  it('the new bytes already have a library record: merged into it, not overwritten; the old folder retired', async () => {
    const path = 'D:/remaster/night.wav';
    await fs().writeText(path, 'the remaster bytes');
    const sha = await fs().sha256(path);
    const newId = songIdFromSha256(sha);
    const oldDir = await libraryFolder('Night Drive', record(OLD, OLD_SHA), { capture: true });
    // the remaster was added to another show: its own folder, its own work, its stems and caches
    const lane: KfTrack = { id: 'kf1', name: 'Dimmer', addr: '/dim', color: '#fff', smooth: true, keys: [[2, 0.5]] };
    const newDir = await libraryFolder('Night Drive (remaster)', record(newId, sha, { title: 'Night Drive (remaster)', notes: [note('Other show')], kfTracks: [lane], cues: [{ id: 'c1', t: 4, name: 'DROP', dept: 'LX', notes: '' }], stems: stemsMeta({ ...stemsIn(`${SONGS}/Night Drive (remaster)`), jobId: 'job9' }) }));
    songInSet(OLD, { sha256: OLD_SHA, size: 22, durationSec: 60 });

    const id = await relinkTo(path, 'the remaster bytes');
    expect(id).toBe(newId);
    expect(findById(id)?.dir).toBe(newDir);
    // the song's work wins where it has some; the record's fills what it has none of; its stems and caches are of these bytes
    const d = songDataFor(id);
    expect(d.notes.map((n) => n.label)).toEqual(['Kept']);
    expect(d.kfTracks.map((t) => t.name)).toEqual(['Dimmer']);
    expect(d.cues.map((c) => c.name)).toEqual(['DROP']);
    expect(d.stems?.jobId).toBe('job9');
    expect(analysed).toBe(0);
    expect(d.analysis?.bpm).toBe(96);
    const rec = await readJson<SongRecord>(join(newDir, 'song.json'));
    expect(rec?.id).toBe(id);
    expect(rec?.title).toBe('Night Drive');   // the set list's name
    expect(rec?.notes.map((n) => n.label)).toEqual(['Kept']);
    expect(rec?.kfTracks.map((t) => t.name)).toEqual(['Dimmer']);
    expect((await readJson<SongRecord>(join(newDir, 'song.json.bak')))?.notes.map((n) => n.label)).toEqual(['Other show']);
    for (const c of CACHES) expect(await exists(join(newDir, c))).toBe(true);
    // the old folder no longer reads as a song; its caches went, its stems and the rest stayed; the capture moved over
    expect(await exists(join(oldDir, 'song.json'))).toBe(false);
    expect((await readJson<{ relinkedTo: string }>(join(oldDir, RELINKED_RECORD_FILE)))?.relinkedTo).toBe(id);
    for (const c of CACHES) expect(await exists(join(oldDir, c))).toBe(false);
    expect(await exists(join(oldDir, 'Stems/job1/vocals.wav'))).toBe(true);
    expect(await exists(join(newDir, 'AudioSlice/capture.json'))).toBe(true);
    expect(await exists(join(oldDir, 'AudioSlice/capture.json'))).toBe(false);
    await libraryIndex(true);
    expect(useLibrary.getState().entries.map((e) => e.record.id)).toEqual([id]);
  });

  it('a song the library has no record for still gets one folder, made for the new id', async () => {
    songInSet('song_1_legacy');
    const id = await relinkTo('D:/moved/night.wav', 'the night drive bytes');
    expect(await folders()).toEqual(['Night Drive']);
    expect((await readJson<SongRecord>(join(`${SONGS}/Night Drive`, 'song.json')))?.id).toBe(id);
  });

  it('the new audio\'s id names another song\'s record of other audio: the song takes the id, that record is not touched, and the song\'s own goes in a folder of its own', async () => {
    const path = 'D:/old/night.wav';
    await fs().writeText(path, 'the old bytes');
    const sha = await fs().sha256(path);
    const heldId = songIdFromSha256(sha);
    // Daybreak kept this id when an older build relinked it to other audio while another song in its set had that audio's id
    const aDir = await libraryFolder('Daybreak', record(heldId, 'c'.repeat(64), { title: 'Daybreak', notes: [note('Daybreak work')], stems: stemsMeta({ ...stemsIn(`${SONGS}/Daybreak`), jobId: 'job9' }) }));
    const before = await fs().readText(join(aDir, 'song.json'));
    const cId = songIdFromSha256('d'.repeat(64));
    songInSet(cId, { sha256: 'd'.repeat(64), size: 22, durationSec: 60 });

    expect(await relinkSong(0, path)).toBe(true);
    await settle();
    expect(useApp.getState().songs[0].id).toBe(heldId);   // the id names the song's bytes: Daybreak's record names other ones
    expect(await fs().readText(join(aDir, 'song.json'))).toBe(before);
    expect(await exists(join(aDir, 'song.json.bak'))).toBe(false);
    expect(songDataFor(heldId).notes.map((n) => n.label)).toEqual(['Kept']);
    expect(songDataFor(heldId).stems).toBeUndefined();   // Daybreak's stems are of other audio
    const own = recordFor(heldId, sha);
    expect(own?.dir).not.toBe(aDir);
    expect(own?.record.notes.map((n) => n.label)).toEqual(['Kept']);
    expect(recordFor(heldId, 'c'.repeat(64))?.dir).toBe(aDir);
    expect(warned('of other audio')).toBe(true);
  });

  it('relinkSongRecord moves the song\'s own record onto the new id in its folder — a record of other audio under that id is neither merged into nor touched', async () => {
    const toId = songIdFromSha256('e'.repeat(64));
    const aDir = await libraryFolder('Daybreak', record(toId, 'c'.repeat(64), { title: 'Daybreak', notes: [note('Daybreak work')] }));
    const before = await fs().readText(join(aDir, 'song.json'));
    const fromDir = await libraryFolder('Night Drive', record(OLD, OLD_SHA));
    songInSet(toId, { sha256: 'e'.repeat(64), size: 22, durationSec: 60 });   // the song already under its new id, as relinkSong leaves it

    expect((await relinkSongRecord({ id: OLD, sha: OLD_SHA }, toId))?.dir).toBe(fromDir);
    expect((await readJson<SongRecord>(join(fromDir, 'song.json')))?.id).toBe(toId);
    expect((await readJson<SongRecord>(join(fromDir, 'song.json')))?.fingerprint.sha256).toBe('e'.repeat(64));
    expect(await fs().readText(join(aDir, 'song.json'))).toBe(before);
    await libraryIndex(true);
    // one record per identity: the id is Daybreak's leftover's too, the bytes tell them apart
    expect(recordFor(toId, 'e'.repeat(64))?.dir).toBe(fromDir);
    expect(recordFor(toId, 'c'.repeat(64))?.dir).toBe(aDir);
    expect(recordFor(toId, null)).toBeNull();   // a song not hashed cannot tell which: neither
    expect(recordFor(OLD, OLD_SHA)).toBeNull();
  });
});

describe('A record of other audio under a song\'s id (an older build\'s relink) is never the song\'s — and never written over', () => {
  /** Daybreak kept the id of these bytes when an older build relinked it to other audio: its record, its analysis (96 BPM) */
  async function daybreakHolds(path: string): Promise<{ heldId: string; aDir: string; before: string }> {
    await fs().writeText(path, 'the old bytes');
    const heldId = songIdFromSha256(await fs().sha256(path));
    const aDir = await libraryFolder('Daybreak', record(heldId, 'c'.repeat(64), { title: 'Daybreak', notes: [note('Daybreak work')], cues: [{ id: 'c1', t: 4, name: 'DAYBREAK', dept: 'LX', notes: '' }] }));
    return { heldId, aDir, before: await fs().readText(join(aDir, 'song.json')) };
  }

  it('relinked, saved and opened again, the song keeps the file\'s id: the other audio\'s record and analysis are neither applied nor written over', async () => {
    const show = await createProject('Night show');
    const path = 'D:/old/night.wav';
    const { heldId, aDir, before } = await daybreakHolds(path);
    const cId = songIdFromSha256('d'.repeat(64));
    songInSet(cId, { sha256: 'd'.repeat(64), size: 22, durationSec: 60 });
    expect(await relinkSong(0, path)).toBe(true);
    await settle();
    expect(useApp.getState().songs[0].id).toBe(heldId);
    expect(songDataFor(heldId).analysis?.bpm).toBe(120);   // analysed for the relinked file
    expect(await saveProject()).toBe(true);
    await settle();

    analysed = 0;
    expect(await openProjectPath(show.path!)).toBe(true);
    await settle();
    const s = useApp.getState().songs[0];
    expect(s.id).toBe(heldId);
    expect(s.fingerprint?.sha256).toBe(await fs().sha256(path));
    expect(songDataFor(heldId).notes.map((n) => n.label)).toEqual(['Kept']);
    expect(songDataFor(heldId).cues).toEqual([]);
    expect(songDataFor(heldId).analysis?.bpm).toBe(120);   // its own cached analysis, not Daybreak's 96
    expect(analysed).toBe(0);
    expect(recordFor(heldId, 'c'.repeat(64))?.dir).toBe(aDir);
    expect(await fs().readText(join(aDir, 'song.json'))).toBe(before);
    expect(await exists(join(aDir, 'song.json.bak'))).toBe(false);
  });

  it('these bytes added as a new song: the record of other audio under their id is not restored into it, nor written over', async () => {
    const path = 'D:/old/night.wav';
    const { heldId, aDir, before } = await daybreakHolds(path);
    const sha = await fs().sha256(path);
    await libraryIndex();

    await addAndAnalyze('Night Drive', fakeBuffer(60), path, { sha256: sha, size: 13, durationSec: 60 });
    await settle();
    const d = songDataFor(heldId);
    expect(d.notes.map((n) => n.label)).not.toContain('Daybreak work');
    expect(d.cues).toEqual([]);
    expect(d.analysis?.bpm).toBe(120);
    expect(analysed).toBe(1);
    expect(await fs().readText(join(aDir, 'song.json'))).toBe(before);
    expect(await exists(join(aDir, 'song.json.bak'))).toBe(false);
    expect(recordFor(heldId, sha)?.dir).not.toBe(aDir);
  });

  it('a song removed from the set under that id: its own record is written in its own folder, the record of other audio left alone', async () => {
    const path = 'D:/old/night.wav';
    const { heldId, aDir, before } = await daybreakHolds(path);
    const sha = await fs().sha256(path);
    useApp.getState().addSong({ name: 'Night Drive', dur: 60, bpm: 120, nEv: 0, source: path, id: heldId, fingerprint: { sha256: sha, size: 13, durationSec: 60 }, channel: 'left' });
    songDataFor(heldId).notes = [note('Kept')];
    songDataFor(heldId).seeded = true;
    await libraryIndex();

    removeSong(0);   // writes the song's record, and takes the song out of the set before that write looks again
    await settle();
    expect(await fs().readText(join(aDir, 'song.json'))).toBe(before);
    expect(await exists(join(aDir, 'song.json.bak'))).toBe(false);
    expect(recordFor(heldId, sha)?.record.notes.map((n) => n.label)).toEqual(['Kept']);
    expect(recordFor(heldId, sha)?.dir).not.toBe(aDir);
  });

  /**
   * As a build before the identity rule left a show: the song kept the id of its old bytes (`cId`) when it was relinked
   * to these — its record is under that id, of these bytes — while Daybreak's record has these bytes' id.
   */
  async function keptIdShow(): Promise<{ show: string; cId: string; aDir: string; ownDir: string; sha: string }> {
    const show = await createProject('Night show');
    const path = 'D:/old/night.wav';
    const { aDir } = await daybreakHolds(path);
    const sha = await fs().sha256(path);
    const cId = songIdFromSha256('d'.repeat(64));
    const ownDir = await libraryFolder('Night Drive', record(cId, sha, { notes: [note('Kept')] }));
    useApp.getState().addSong({ name: 'Night Drive', dur: 60, bpm: 120, nEv: 0, source: path, id: cId, fingerprint: { sha256: sha, size: 13, durationSec: 60 }, channel: 'left' });
    songDataFor(cId).notes = [note('Kept')];
    songDataFor(cId).seeded = true;
    expect(await saveProject()).toBe(true);
    await settle();
    useLibrary.setState({ scannedAt: 0 });
    return { show: show.path!, cId, aDir, ownDir, sha };
  }

  it('the song library cannot be scanned when the project opens: a stored id that does not name the song\'s audio stays as it is', async () => {
    const { show, cId } = await keptIdShow();
    const store = fs() as InstanceType<typeof MemoryFileStore>;
    const list = store.list.bind(store);
    let failed = 0;
    vi.spyOn(store, 'list').mockImplementation(async (dir) => { if (dir === SONGS) { failed++; throw new Error('EACCES: permission denied'); } return list(dir); });

    expect(await openProjectPath(show)).toBe(true);
    await settle();
    expect(failed).toBeGreaterThan(0);
    expect(useApp.getState().songs[0].id).toBe(cId);   // its record cannot move with a new id while the library is not read in full
    // the channel caches a load fires and forgets get no folder either: they say so in the LOG, never reject unhandled
    expect(warned('audio cache not written · the song library could not be read in full')).toBe(true);
    expect(await writeTimecodeCache(cId)).toBe(false);
    expect(warned('timecode side not cached · the song library could not be read in full')).toBe(true);
  });

  it('a song.json the scan cannot read when the project opens: the stored id stays', async () => {
    const { show, cId, aDir } = await keptIdShow();
    const store = fs() as InstanceType<typeof MemoryFileStore>;
    const readText = store.readText.bind(store);
    const locked = join(aDir, 'song.json');
    vi.spyOn(store, 'readText').mockImplementation(async (p) => { if (p === locked) throw new Error('EBUSY: resource busy or locked'); return readText(p); });

    expect(await openProjectPath(show)).toBe(true);
    await settle();
    expect(useApp.getState().songs[0].id).toBe(cId);
    expect(songDataFor(cId).notes.map((n) => n.label)).toEqual(['Kept']);
  });

  it('read in full, the stored id takes an id of the file — its own alternate, derived from the stored one — and the song\'s record moves with it; Daybreak\'s is not touched', async () => {
    const { show, cId, aDir, ownDir, sha } = await keptIdShow();
    const before = await fs().readText(join(aDir, 'song.json'));

    expect(await openProjectPath(show)).toBe(true);
    await settle();
    const id = useApp.getState().songs[0].id;
    // a leftover never takes the file id itself: in some show that is the song the relink was onto (here, Daybreak's record has it)
    expect(id).toBe(alternateId(sha, new Set(), cId));
    expect(songDataFor(id).notes.map((n) => n.label)).toEqual(['Kept']);
    expect((await readJson<SongRecord>(join(ownDir, 'song.json')))?.id).toBe(id);   // re-keyed in its own folder
    expect(recordFor(id, sha)?.dir).toBe(ownDir);
    expect(recordFor(cId, sha)).toBeNull();
    expect(await fs().readText(join(aDir, 'song.json'))).toBe(before);
    expect(await exists(join(aDir, 'song.json.bak'))).toBe(false);
  });
});

describe('Project open: a song whose stored path is gone and the song library\'s last known location', () => {
  const GONE = 'C:/gone/night.wav';
  const SHA = 'a'.repeat(64);
  const asStored = (id: string, fingerprint?: SongRecord['fingerprint']) => ({ id, title: 'Night Drive', audio: { path: GONE, durationSec: 60 }, fingerprint } as ProjectSong);

  it('a record of other audio under the song\'s id does not give it that audio\'s file', async () => {
    // Daybreak kept the id of the song's bytes when it was relinked to other audio; its file is on disk
    const id = songIdFromSha256(SHA);
    const other = 'D:/daybreak/daybreak.wav';
    await fs().writeText(other, 'the daybreak bytes');
    await libraryFolder('Daybreak', record(id, 'c'.repeat(64), { title: 'Daybreak', audio: { path: other, name: 'daybreak.wav' } }));
    await libraryIndex();

    const r = await reattachFromLibrary(asStored(id, { sha256: SHA, size: 22, durationSec: 60 }));
    expect(r.buffer).toBeNull();
    expect(r.path).toBe(GONE);

    useApp.getState().addSong({ name: 'Night Drive', dur: 60, bpm: 120, nEv: 0, source: GONE, id, fingerprint: { sha256: SHA, size: 22, durationSec: 60 }, channel: 'left' });
    setWarmOnOpen(false);
    try { await prepareRemainingAudio(); } finally { setWarmOnOpen(true); }
    expect(useApp.getState().songs[0].missing).toBe(true);   // ⚠ NO AUDIO: Relink audio…, not Daybreak's file
  });

  it('the song\'s own record still gives its new location — by its fingerprint, or under its id when it has none (schema ≤ 2)', async () => {
    const moved = 'D:/moved/night.wav';
    await fs().writeText(moved, 'the night drive bytes');
    const sha = await fs().sha256(moved);
    const id = songIdFromSha256(sha);
    await libraryFolder('Night Drive', record(id, sha, { audio: { path: moved, name: 'night.wav' } }));
    await libraryFolder('Legacy', record('song_1_legacy', sha, { title: 'Legacy', audio: { path: moved, name: 'night.wav' } }));
    await libraryIndex();

    const byFp = await reattachFromLibrary(asStored(id, { sha256: sha, size: 21, durationSec: 60 }));
    expect(byFp.buffer).not.toBeNull();
    expect(byFp.path).toBe(moved);
    const legacy = await reattachFromLibrary(asStored('song_1_legacy'));
    expect(legacy.buffer).not.toBeNull();
    expect(legacy.path).toBe(moved);
    expect(legacy.fingerprint?.sha256).toBe(sha);   // hashed from the file it found

    useApp.getState().addSong({ name: 'Night Drive', dur: 60, bpm: 120, nEv: 0, source: GONE, id, fingerprint: { sha256: sha, size: 21, durationSec: 60 }, channel: 'left' });
    useApp.getState().addSong({ name: 'Legacy', dur: 60, bpm: 120, nEv: 0, source: GONE, id: 'song_1_legacy', channel: 'left' });
    setWarmOnOpen(false);
    try { await prepareRemainingAudio(); } finally { setWarmOnOpen(true); }
    expect(useApp.getState().songs.map((s) => !!s.missing)).toEqual([false, false]);
  });
});

/** The relinked file, and the library folder another show made for its bytes: its own work, stems and caches. */
async function remasterInLibrary(path: string, bytes: string, durationSec = 60, over: Partial<SongRecord> = {}): Promise<{ id: string; dir: string }> {
  await fs().writeText(path, bytes);
  const sha = await fs().sha256(path);
  const id = songIdFromSha256(sha);
  const lane: KfTrack = { id: 'kf1', name: 'Dimmer', addr: '/dim', color: '#fff', smooth: true, keys: [[2, 0.5]] };
  const dir = await libraryFolder('Night Drive (remaster)', record(id, sha, {
    title: 'Night Drive (remaster)', fingerprint: { sha256: sha, size: 22, durationSec }, notes: [note('Other show')], kfTracks: [lane],
    cues: [{ id: 'c1', t: 4, name: 'DROP', dept: 'LX', notes: '' }], stems: stemsMeta({ ...stemsIn(`${SONGS}/Night Drive (remaster)`), jobId: 'job9' }), ...over,
  }));
  return { id, dir };
}

describe('Relink audio… when the song library cannot be written', () => {
  it('the old folder cannot be retired: the merged record stands and the song keeps its work', async () => {
    const path = 'D:/remaster/night.wav';
    const into = await remasterInLibrary(path, 'the remaster bytes');
    const oldDir = await libraryFolder('Night Drive', record(OLD, OLD_SHA));
    songInSet(OLD, { sha256: OLD_SHA, size: 22, durationSec: 60 });
    failOn('remove', join(oldDir, 'song.json'));

    const id = await relinkTo(path, 'the remaster bytes');
    const d = songDataFor(id);
    expect(d.notes.map((n) => n.label)).toEqual(['Kept']);   // not the library's other record
    expect(d.kfTracks.map((t) => t.name)).toEqual(['Dimmer']);   // the merge landed: what it filled in is the song's
    expect(findById(id)?.record.notes.map((n) => n.label)).toEqual(['Kept']);   // the index holds the merged record, not the one it replaced
    expect((await readJson<SongRecord>(join(into.dir, 'song.json')))?.notes.map((n) => n.label)).toEqual(['Kept']);
    expect(warned('not retired')).toBe(true);
  });

  it('the merged record cannot be written: nothing of the library is put over the song\'s work, and the record it was to merge with is kept as song.json.bak', async () => {
    const path = 'D:/remaster/night.wav';
    const into = await remasterInLibrary(path, 'the remaster bytes');
    await libraryFolder('Night Drive', record(OLD, OLD_SHA));
    songInSet(OLD, { sha256: OLD_SHA, size: 22, durationSec: 60 });
    failOn('writeText', join(into.dir, 'song.json'));

    const id = await relinkTo(path, 'the remaster bytes');
    const d = songDataFor(id);
    expect(d.notes.map((n) => n.label)).toEqual(['Kept']);
    expect(d.kfTracks.map((t) => t.name)).not.toContain('Dimmer');   // the activation's empty lanes, not the other show's
    expect(d.cues).toEqual([]);
    expect(warned('not moved')).toBe(true);
    // the activation's record write is the song's; the library's record it replaces is kept beside it
    expect((await readJson<SongRecord>(join(into.dir, 'song.json')))?.notes.map((n) => n.label)).toEqual(['Kept']);
    expect((await readJson<SongRecord>(join(into.dir, 'song.json.bak')))?.notes.map((n) => n.label)).toEqual(['Other show']);
  });

  it('other bytes another song of the set has, a failed write: the record last written is not restored over the song\'s edits', async () => {
    const path = 'D:/remaster/night.wav';
    await fs().writeText(path, 'the remaster bytes');
    const taken = songIdFromSha256(await fs().sha256(path));
    const dir = await libraryFolder('Night Drive', record(OLD, OLD_SHA));
    songInSet(OLD, { sha256: OLD_SHA, size: 22, durationSec: 60 });
    useApp.getState().addSong({ name: 'Remaster', dur: 60, bpm: 120, nEv: 0, source: path, id: taken, missing: true });   // another song in the set has the file's id
    failOn('writeText', join(dir, 'song.json'));

    expect(await relinkSong(0, path)).toBe(true);
    await settle();
    const id = useApp.getState().songs[0].id;
    expect(id.startsWith(`${taken}_`)).toBe(true);   // an alternate of the file's id
    expect(songDataFor(id).notes.map((n) => n.label)).toEqual(['Kept']);   // not 'On disk'
    expect(warned('not moved')).toBe(true);
  });
});

describe('Relink audio… and the AS capture', () => {
  it('a song whose capture file was looked for already: the capture in the folder it merges into loads', async () => {
    const path = 'D:/remaster/night.wav';
    const into = await remasterInLibrary(path, 'the remaster bytes');
    await fs().writeText(join(into.dir, 'AudioSlice/capture.json'), JSON.stringify(encodeCapture(capture(into.id, 2))));
    await libraryFolder('Night Drive', record(OLD, OLD_SHA));   // no capture of its own
    songInSet(OLD, { sha256: OLD_SHA, size: 22, durationSec: 60 });
    await libraryIndex();
    expect(await ensureLaneCaptureLoaded(OLD)).toBeUndefined();   // SIGNAL NOTES looked: nothing recorded against the old audio

    const id = await relinkTo(path, 'the remaster bytes');
    expect((await ensureLaneCaptureLoaded(id))?.events).toHaveLength(2);
  });

  it('the old audio\'s capture in memory neither shadows nor overwrites the one the folder it merges into has', async () => {
    const path = 'D:/remaster/night.wav';
    const into = await remasterInLibrary(path, 'the remaster bytes');
    const target = join(into.dir, 'AudioSlice/capture.json');
    await fs().writeText(target, JSON.stringify(encodeCapture(capture(into.id, 3, 10))));
    const oldDir = await libraryFolder('Night Drive', record(OLD, OLD_SHA));
    await fs().writeText(join(oldDir, 'AudioSlice/capture.json'), JSON.stringify(encodeCapture(capture(OLD, 1))));
    songInSet(OLD, { sha256: OLD_SHA, size: 22, durationSec: 60 });
    useLaneCapture.setState({ captures: { [OLD]: capture(OLD, 1) } });

    const id = await relinkTo(path, 'the remaster bytes');
    expect((await ensureLaneCaptureLoaded(id))?.events.map((e) => e.t)).toEqual([10, 11, 12]);
    await saveLaneCapture(id);
    expect(JSON.parse(await fs().readText(target)).events).toHaveLength(3);
    expect(JSON.parse(await fs().readText(join(oldDir, 'AudioSlice/capture.json'))).events).toHaveLength(1);   // the old one stays in the old folder
  });

  /** ● AS CAPTURE armed, the song played while the AudioSlice plugin sends `n` kick hits, then stopped (which saves). */
  async function recordHits(n: number): Promise<void> {
    resetAnalyzers();
    registerAnalyzer({ id: 'audioslice', slug: 'as', name: 'AudioSlice', enabled: () => true, status: () => ({ text: '', fg: '' }), lanes: () => [{ key: 'kick.onset', name: 'kick hit', color: '#f00', kind: 'hit', addr: '/audioslice/kick/onset' }] });
    armLaneCapture(true);
    useTransport.setState({ playing: true });
    try {
      for (let k = 0; k < n; k++) injectOscIn([{ address: '/audioslice/kick/onset', args: [0.9] }], performance.now() + k);
    } finally {
      useTransport.setState({ playing: false });
      armLaneCapture(false);
      resetAnalyzers();
    }
    await settle();
  }

  it('recording after a relink into a folder with a capture adds to that capture — its capture.json is never replaced', async () => {
    const path = 'D:/remaster/night.wav';
    const into = await remasterInLibrary(path, 'the remaster bytes');
    const target = join(into.dir, 'AudioSlice/capture.json');
    await fs().writeText(target, JSON.stringify(encodeCapture(capture(into.id, 3, 10))));
    await libraryFolder('Night Drive', record(OLD, OLD_SHA));
    songInSet(OLD, { sha256: OLD_SHA, size: 22, durationSec: 60 });

    const id = await relinkTo(path, 'the remaster bytes');
    expect(useLaneCapture.getState().captures[id]?.events).toHaveLength(3);   // loaded by the relink: SIGNAL NOTES did not look
    await recordHits(2);
    expect(useLaneCapture.getState().captures[id]?.events).toHaveLength(5);
    expect(JSON.parse(await fs().readText(target)).events).toHaveLength(5);
  });

  it('a capture recorded before the song looked for its capture.json is saved after that file\'s events, not over them', async () => {
    const dir = await libraryFolder('Night Drive', record(OLD, OLD_SHA));
    const file = join(dir, 'AudioSlice/capture.json');
    await fs().writeText(file, JSON.stringify(encodeCapture(capture(OLD, 2, 10))));
    songInSet(OLD, { sha256: OLD_SHA, size: 22, durationSec: 60 });
    await libraryIndex();
    setActiveSong(OLD);   // SIGNAL NOTES closed: nothing read the file

    await recordHits(3);
    const saved = JSON.parse(await fs().readText(file)).events as [number, string, number][];
    expect(saved).toHaveLength(5);
    expect(saved.slice(0, 2).map((e) => e[0])).toEqual([10, 11]);
    expect(useLaneCapture.getState().captures[OLD]?.events).toHaveLength(5);
  });

  it('a capture.json it cannot read is kept as capture.json.bak when a new capture is saved', async () => {
    const dir = await libraryFolder('Night Drive', record(OLD, OLD_SHA));
    const file = join(dir, 'AudioSlice/capture.json');
    await fs().writeText(file, '{"recorded by": "a newer build"}');
    songInSet(OLD, { sha256: OLD_SHA, size: 22, durationSec: 60 });
    await libraryIndex();
    setActiveSong(OLD);

    await recordHits(1);
    expect(await fs().readText(`${file}.bak`)).toBe('{"recorded by": "a newer build"}');
    expect(JSON.parse(await fs().readText(file)).events).toHaveLength(1);
  });

  it('a capture.json of more than 150,000 events loads after events recorded before it was read, and saves', async () => {
    const big = 200_000;   // 13 level lanes at 25 a second fill this in under 10 minutes; CAPTURE_MAX_EVENTS is 600,000
    const dir = await libraryFolder('Night Drive', record(OLD, OLD_SHA));
    const file = join(dir, 'AudioSlice/capture.json');
    await fs().writeText(file, JSON.stringify(encodeCapture(capture(OLD, big))));
    songInSet(OLD, { sha256: OLD_SHA, size: 22, durationSec: 60 });
    await libraryIndex();
    useLaneCapture.setState({ captures: { [OLD]: capture(OLD, 2, big + 10) } });   // recorded before the file was read

    const cap = await ensureLaneCaptureLoaded(OLD);
    expect(cap?.events).toHaveLength(big + 2);
    expect(cap?.events[0].t).toBe(1);
    expect(cap?.events[big].t).toBe(big + 10);
    expect(cap?.counts['kick.onset']).toBe(big + 2);
    expect(await saveLaneCapture(OLD)).toBe(true);
    expect(JSON.parse(await fs().readText(file)).events).toHaveLength(big + 2);
  });

  it('a capture that cannot be loaded never stops a relink: the library is restored and the song activates', async () => {
    const path = 'D:/moved/night.wav';
    await fs().writeText(path, 'the night drive bytes');
    const sha = await fs().sha256(path);
    const dir = await libraryFolder('Night Drive', record('song_1_legacy', sha));
    await fs().writeText(join(dir, 'AudioSlice/capture.json'), JSON.stringify(encodeCapture(capture('song_1_legacy', 2))));
    songInSet('song_1_legacy');
    // the capture the relink loads fails on the way into memory (the first store write after the relink began)
    const spy = vi.spyOn(useLaneCapture, 'setState').mockImplementationOnce(() => { throw new Error('the capture could not be loaded'); });
    try {
      const id = await relinkTo(path, 'the night drive bytes');
      expect(spy).toHaveBeenCalled();
      expect(analysed).toBe(0);
      expect(songDataFor(id).analysis?.bpm).toBe(96);   // restored from the library after the capture's load failed
      expect(E.songId).toBe(id);   // and activated
      expect(warned('AS capture not loaded')).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('a second relink to another cut keeps the capture the first one set aside', async () => {
    const dir = await libraryFolder('Night Drive', record(OLD, OLD_SHA, { fingerprint: { sha256: OLD_SHA, size: 22, durationSec: 75 } }));
    const capDir = join(dir, 'AudioSlice');
    await fs().writeText(join(capDir, 'capture.json'), 'recorded against the album cut');
    songInSet(OLD, { sha256: OLD_SHA, size: 22, durationSec: 75 });

    await relinkTo('D:/edit/night.wav', 'the radio edit');
    expect(await fs().readText(join(capDir, CAPTURE_ASIDE_FILE))).toBe('recorded against the album cut');
    await fs().writeText(join(capDir, 'capture.json'), 'recorded against the radio edit');
    decoded.sec = 45;
    await relinkTo('D:/edit/night-short.wav', 'the short edit');
    expect(await fs().readText(join(capDir, CAPTURE_ASIDE_FILE))).toBe('recorded against the album cut');
    const second = (await fs().list(capDir)).map((e) => e.name).filter((n) => n.startsWith('capture.before-relink') && n !== CAPTURE_ASIDE_FILE);
    expect(second).toHaveLength(1);
    expect(await fs().readText(join(capDir, second[0]))).toBe('recorded against the radio edit');
    expect(await exists(join(capDir, 'capture.json'))).toBe(false);
  });
});

describe('Relink audio… to another cut and the tempo map', () => {
  const map = () => [{ start: 0, bpm: 120 }, { start: 240, bpm: 128 }];   // a tempo change at 4:00

  it('a shorter cut drops the tempo changes past its new end: the song activates and saves a map that opens again', async () => {
    await libraryFolder('Night Drive', record(OLD, OLD_SHA, { fingerprint: { sha256: OLD_SHA, size: 22, durationSec: 300 } }));
    songInSet(OLD, { sha256: OLD_SHA, size: 22, durationSec: 300 });
    songDataFor(OLD).tempoMap = map();
    decoded.sec = 210;   // the 3:30 edit

    const id = await relinkTo('D:/edit/night.wav', 'the radio edit');
    expect(songDataFor(id).tempoMap).toEqual([{ start: 0, bpm: 120 }]);
    expect(E.A?.tempoMap).toEqual([{ start: 0, bpm: 120 }]);
    expect(() => validateTempoMap(songDataFor(id).tempoMap!, useApp.getState().songs[0].dur ?? Infinity)).not.toThrow();
    expect(warned('tempo change')).toBe(true);
  });

  it('merged into the library\'s record for the shorter cut, all of it is restored — its stems and sections too', async () => {
    const path = 'D:/edit/night.wav';
    decoded.sec = 210;
    const into = await remasterInLibrary(path, 'the radio edit', 210, { sections: [{ name: 'EDIT INTRO', start: 0, end: 210, e: 0.5, color: '#888' }] });
    await libraryFolder('Night Drive', record(OLD, OLD_SHA, { fingerprint: { sha256: OLD_SHA, size: 22, durationSec: 300 } }));
    songInSet(OLD, { sha256: OLD_SHA, size: 22, durationSec: 300 });
    songDataFor(OLD).tempoMap = map();

    const id = await relinkTo(path, 'the radio edit');
    expect(id).toBe(into.id);
    const d = songDataFor(id);
    expect(d.stems?.jobId).toBe('job9');
    expect(d.sections?.map((s) => s.name)).toEqual(['EDIT INTRO']);
    expect(d.tempoMap).toEqual([{ start: 0, bpm: 120 }]);
  });
});

describe('Relink audio… and the ESSENTIA analysis', () => {
  const essFile = (tag: string) => ({
    format: 'strukture-essentia' as const, version: 1, essentia: '2.1', tag, settings: {}, source: { path: 'C:/gone/night.wav', sampleRate: 48000, duration: 60 },
    bpm: 128, bpmConfidence: 1, beats: [], onsets: [], key: 'A', scale: 'minor', keyStrength: 1, loudness: { integrated: -9, range: 6, peak: 1 }, curves: { fps: 10, names: [], values: [] },
  });

  it('bytes another song of the set has: the old analysis leaves memory with its essentia.json, under the alternate id the song takes', async () => {
    const path = 'D:/remaster/night.wav';
    await fs().writeText(path, 'the remaster bytes');
    const taken = songIdFromSha256(await fs().sha256(path));
    const dir = await libraryFolder('Night Drive', record(OLD, OLD_SHA));
    songInSet(OLD, { sha256: OLD_SHA, size: 22, durationSec: 60 });
    useApp.getState().addSong({ name: 'Remaster', dur: 60, bpm: 120, nEv: 0, source: path, id: taken, missing: true });   // another song in the set has the file's id
    setEssSongForTest(OLD, songFromFile(essFile(OLD_SHA)));
    expect(essSong(OLD)?.file.bpm).toBe(128);

    expect(await relinkSong(0, path)).toBe(true);
    await settle();
    const id = useApp.getState().songs[0].id;
    expect(id.startsWith(`${taken}_`)).toBe(true);
    expect(findById(id)?.dir).toBe(dir);   // its record moved with it, in its own folder
    expect(await exists(join(dir, 'essentia.json'))).toBe(false);
    expect(essSong(OLD)).toBeNull();
    expect(essSong(id)).toBeNull();
    expect(await ensureEssSong(id)).toBeNull();
  });
});
