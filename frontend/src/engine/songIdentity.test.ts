/**
 * The one identity rule (songIdentity.ts): a song is (id, fingerprint), an id names its bytes, a library record is a
 * song's only when both match, ids are settled from the .struk and not from the set order, and nothing is written or
 * created for a song whose record may be in a song.json the library could not read. One regression per case the
 * relink fixes left open:
 *  1. project open settled ids in set order — the song that kept its id took the holder's on reopen; then an open
 *     re-keyed a record to a clock-made alternate the clean show never saved, so the next open made a second folder;
 *  2. a song under its own file id whose record holds other audio (another show's relink);
 *  3. a second relink of such a song;
 *  4. an AS capture save while a relink is in flight;
 *  5. an incomplete library index;
 *  6. error paths of the AS capture (a stat that fails, a half-finished move, a save that found its path early);
 *  7. + FROM LIBRARY kept a leftover record's id of other bytes, and the file whose bytes it names then got a second folder;
 *  8. song.json writes raced (the spectrogram's stamp after its long write put back older work, or a song.json into a
 *     retired folder), every earlier build's spectro.bin was ignored, and two folders of one record took turns;
 *  9. one song.json the library could not read held back every new folder and every relink, named nowhere, and Remove
 *     from set dropped a song's work;
 * 10. what the review of 1–9 found: a re-key that did not go through at open, twin folders of a leftover, an id that
 *     depended on the set, two adds at once, a song.json.bak written over, a record read late written over, a file whose
 *     own record could not be read, a stale scan, and the closed show's AS capture.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Analysis } from './analysis';
import type { SongRecord } from './library';
import type { Lyrics } from './lyricsTypes';
import type { RealStems, SigNote } from './state';
import type { ShowCtx } from './showChecks/types';

const native = { on: true };
let analysed = 0;
/** every host call the code made, for "never read from that folder" */
const calls: { name: string; args: unknown[] }[] = [];
/** a test's own answer to a host call (undefined: the default one) — a cacheSongAudio held on a gate */
const host: { answer: null | ((name: string, args: unknown[]) => unknown) } = { answer: null };
vi.mock('@/bridge/juce', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/bridge/juce')>(),
  isNative: () => native.on,
  invoke: async (name: string, args: unknown[] = []) => {
    calls.push({ name, args });
    const own = host.answer ? await host.answer(name, args) : undefined;
    if (own !== undefined) return own;
    if (name === 'registerAudioFile') return { ok: true, url: `native-audio/file/${encodeURIComponent(String(args[0]))}` };
    if (name === 'registerDataFile') return { ok: true, url: `native-data/${encodeURIComponent(String(args[0]))}` };
    return {};
  },
}));

function fakeBuffer(sec = 60, sampleRate = 48000): AudioBuffer {
  const ch = new Float32Array(16);
  return { numberOfChannels: 1, length: sec * sampleRate, sampleRate, duration: sec, getChannelData: () => ch } as unknown as AudioBuffer;
}
function fakeAnalysis(bpm = 120): Analysis {
  const c = new Float32Array(600).fill(0.5);
  return { dur: 60, sr: 48000, C: { full: c, low: c, bass: c, mid: c, high: c, pitch: c, energy: c, brightness: c, vocal: c, density: c }, pitchData: c, wpk: c, flux: c, bpm, beatDur: 60 / bpm, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 120 } as Analysis;
}
vi.mock('./clock', async (importOriginal) => ({ ...await importOriginal<typeof import('./clock')>(), decodeAudio: async () => fakeBuffer(60) }));
vi.mock('./analysis', async (importOriginal) => ({ ...await importOriginal<typeof import('./analysis')>(), analyzeBuffer: async (b: AudioBuffer) => { analysed++; return { ...fakeAnalysis(), dur: b.duration }; } }));

const { alternateId, fileId, idFits, settledIdFor, settleSongIds, songIdFor } = await import('./songIdentity');
const { addAndAnalyze, addFromLibrary, relinkSong, removeSong } = await import('./songs');
const { queueImports, useImport } = await import('./importQueue');
const { encodeAnalysis, stemsMeta } = await import('./library');
const { RELINKED_RECORD_FILE, heldBackFor, libraryIndex, recordFor, resetLibraryGateForTest, restoreFromLibrary, songDirFor, songEntry, unreadableRecords, useLibrary, writeAnalysisCache, writeAudioCache, writeSongRecord } = await import('./libraryStore');
const { readLibrary } = await import('./showCheckContext');
const { SONGS_CHECKS } = await import('./showChecks/songs');
const { armLaneCapture, captureFilePath, encodeCapture, ensureLaneCaptureLoaded, saveLaneCapture, useLaneCapture } = await import('./laneCapture');
const { encodeSpectro, loadSpectroCache, saveSpectroCache, SPECTRO_CACHE_FILE, SPECTRO_DB_RANGE } = await import('./spectroCache');
const { AN_N, buildSpectro } = await import('./bands');
const { FPS } = await import('./analysis');
const { registerAnalyzer, resetAnalyzers } = await import('./analyzers');
const { injectOscIn } = await import('./oscIn');
const { useTransport } = await import('./clock');
const { pinUnsetRoutes } = await import('./routing');
const { createProject, openProjectPath, saveProject, useProject } = await import('./project');
const { noteWorkspaceReset } = await import('./projectStore');
const { ensureEssSong, resetEssentiaForTest } = await import('./essentia');
const { E, allSongData, setActiveSong, songDataFor } = await import('./state');
const { useApp } = await import('@/store/app');
const { defaultSettings, useSettings } = await import('@/settings/settings');
const { exists, fs, join, readJson, setFileStore, writeJson } = await import('@/persist/fs');
const { MemoryFileStore } = await import('@/persist/fsMemory');
const { usePrefs } = await import('@/persist/prefs');
const { clearHistory } = await import('./notes');
const { clearLog, logEntries } = await import('@/log/log');
const { hooks: backupHooks } = await import('./backupHooks');

const HOME = '/Users/test/Documents/StruKture';
const SONGS = `${HOME}/Songs`;
const OTHER = 'c'.repeat(64);
const CACHES = ['analysis.json', 'cache/music-left-16.wav', 'cache/tc-right-16.wav', 'spectro.bin', 'essentia.json'];

const note = (label: string, start = 1): SigNote => ({ id: `n_${label}`, lane: 0, start, dur: 1, label, velocity: 1, curve: 'pluck' });
const settle = () => new Promise((r) => setTimeout(r, 20));
const warned = (text: string) => logEntries().some((e) => (e.level === 'warn' || e.level === 'error') && e.msg.includes(text));
const store = () => fs() as InstanceType<typeof MemoryFileStore>;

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

/** A song folder as the app leaves it: song.json, the caches of its bytes (its analysis at `bpm`), stems, maybe an AS capture of `capture` hits. */
async function libraryFolder(name: string, rec: SongRecord, opts: { capture?: number; bpm?: number } = {}): Promise<string> {
  const dir = `${SONGS}/${name}`;
  await writeJson(join(dir, 'song.json'), rec);
  await writeJson(join(dir, 'analysis.json'), encodeAnalysis(fakeAnalysis(opts.bpm ?? 96), rec.id, rec.fingerprint.sha256, rec.channel));
  for (const c of CACHES.slice(1)) await fs().writeText(join(dir, c), `made from ${rec.fingerprint.sha256}`);
  await fs().writeText(join(dir, 'Stems/job1/vocals.wav'), 'vocals');
  if (opts.capture) await fs().writeText(join(dir, 'AudioSlice/capture.json'), JSON.stringify(encodeCapture(capture(rec.id, opts.capture, 10))));
  return dir;
}

function stemsIn(dir: string): RealStems {
  return { jobId: 'job1', dir: `${dir}/Stems/job1`, trackDir: dir, backend: 'Demucs', model: 'htdemucs', channel: 'left', files: { vocals: { path: `${dir}/Stems/job1/vocals.wav` } }, buffers: {}, curves: {} };
}

/** An audio file on disk; its fingerprint. */
async function audio(path: string, bytes: string): Promise<string> {
  await fs().writeText(path, bytes);
  return fs().sha256(path);
}

/** A song in the set with its work in memory. */
function songInSet(id: string, sha: string, opts: { name?: string; source?: string; label?: string; missing?: boolean; durationSec?: number } = {}): void {
  useApp.getState().addSong({ name: opts.name ?? 'Night Drive', dur: opts.durationSec ?? 60, bpm: 120, nEv: 0, source: opts.source ?? 'C:/gone/night.wav', id, fingerprint: { sha256: sha, size: 22, durationSec: opts.durationSec ?? 60 }, missing: opts.missing ?? true, channel: 'left' });
  const d = songDataFor(id);
  d.notes = [note(opts.label ?? 'Kept')];
  d.seeded = true;
  // the first song of a show is activated as it is added, and the new project's example routes pin to it: a show saved
  // with them unpinned pins them at its next open, a change worth saving
  pinUnsetRoutes(id);
}

/** An AS capture of `n` kick hits (the first at `t0` s). */
function capture(songId: string, n: number, t0 = 1) {
  const events = Array.from({ length: n }, (_, k) => ({ t: t0 + k, key: 'kick.onset', v: 1 }));
  return { songId, pluginId: 'audioslice', pluginName: 'AudioSlice', lanes: { 'kick.onset': { key: 'kick.onset', name: 'kick hit', color: '#f00', kind: 'hit' as const } }, events, counts: { 'kick.onset': n }, firstT: t0, lastT: t0 + n - 1, lastWall: 0, dropped: 0 };
}
const capturedIn = async (dir: string) => (JSON.parse(await fs().readText(join(dir, 'AudioSlice/capture.json'))).events as unknown[]).length;

/** Whose record a folder holds: its id, its bytes, its notes — and whether an earlier one was set aside as song.json.bak. */
async function whose(dir: string): Promise<{ id?: string; sha?: string; notes?: string[]; bak: boolean }> {
  const rec = await readJson<SongRecord>(join(dir, 'song.json'));
  return { id: rec?.id, sha: rec?.fingerprint.sha256, notes: rec?.notes.map((n) => n.label), bak: await exists(join(dir, 'song.json.bak')) };
}

async function folders(): Promise<string[]> {
  return (await fs().list(SONGS)).filter((e) => e.isDir).map((e) => e.name);
}

/** The next `op` calls on `path` fail as a locked file does (EBUSY) — `times` of them, or all until `unlock()`. */
function lock(op: 'readText' | 'writeText' | 'remove' | 'stat', path: string, times = Infinity): { unlock: () => void } {
  const s = store();
  let left = times;
  const orig = (s[op] as (...a: unknown[]) => Promise<unknown>).bind(s);
  vi.spyOn(s, op).mockImplementation((async (p: string, ...rest: unknown[]) => { if (left > 0 && p === path) { left--; throw new Error('EBUSY: resource busy or locked'); } return orig(p, ...rest); }) as never);
  return { unlock: () => { left = 0; } };
}

beforeEach(() => {
  native.on = true;
  analysed = 0;
  calls.length = 0;
  host.answer = null;
  vi.restoreAllMocks();
  clearLog();
  resetEssentiaForTest();
  setFileStore(new MemoryFileStore());
  usePrefs.setState({ home: HOME, recent: [], lastProject: '' });
  useLibrary.setState({ entries: [], scannedAt: 0, complete: true, rootUnreadable: null, unreadable: [] });
  resetLibraryGateForTest();
  useProject.setState({ path: '', name: '', dirty: false, started: true, loading: false });
  useSettings.getState().replace(defaultSettings());
  useApp.setState({ songs: [], activeSong: 0 });
  useLaneCapture.setState({ captures: {}, armed: false });
  setActiveSong(null);
  allSongData().clear();
  clearHistory();
  vi.stubGlobal('fetch', async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }));
});

describe('the rule itself (pure)', () => {
  const A = 'a'.repeat(64), B = 'b'.repeat(64);

  it('an id names its bytes: the file id or an alternate of it — nothing else', () => {
    expect(idFits(fileId(A), A)).toBe(true);
    expect(idFits(`${fileId(A)}_x1`, A)).toBe(true);
    expect(idFits(fileId(A), B)).toBe(false);
    expect(idFits(`${fileId(A)}_`, A)).toBe(false);
    expect(idFits('song_1_lx3', A)).toBe(false);
    expect(songIdFor(A, [])).toBe(fileId(A));
    expect(songIdFor(A, [fileId(A)]).startsWith(`${fileId(A)}_`)).toBe(true);
    expect(songIdFor(A, [fileId(A)], `${fileId(A)}_x1`)).toBe(`${fileId(A)}_x1`);   // an id that fits stays
  });

  it('open settles ids the same in every set order: fitting ids first, the rest after', () => {
    const none = () => false;
    const holder = { id: fileId(B), sha: B, movable: true, own: true };
    const kept = { id: fileId(A), sha: B, movable: true, own: true };   // an older build's relink: the id of its old bytes
    const legacy = { id: 'song_1_lx3', sha: A, movable: true, own: false };
    const [h1, k1] = settleSongIds([holder, kept], none);
    const [k2, h2] = settleSongIds([kept, holder], none);
    expect(h1).toBe(fileId(B));
    expect(h2).toBe(fileId(B));
    expect(idFits(k1, B) && k1 !== fileId(B)).toBe(true);
    expect(k2).toBe(k1);   // derived from the stored id: the same in either order, on every open
    // a leftover takes its alternate even with the holder out of the set; while its re-key may still give it its stored
    // id back, the legacy song of A does not take that id: it takes an alternate of its own (seeded by its id)
    expect(settleSongIds([kept, legacy], none)).toEqual([alternateId(B, new Set(), fileId(A)), alternateId(A, new Set(), legacy.id)]);
    // with no record of its own under that id (nothing to give back), the id the kept song leaves is free for the song whose bytes it names
    expect(settleSongIds([{ ...kept, own: false }, legacy], none)).toEqual([alternateId(B, new Set(), fileId(A)), fileId(A)]);
    // not movable (a song.json the library cannot read may be its record): its stored id stays — per song
    const still = <T extends object>(s: T) => ({ ...s, movable: false });
    expect(settleSongIds([kept, holder, legacy].map(still), none)).toEqual([fileId(A), fileId(B), 'song_1_lx3']);
    // only the kept song cannot move: it keeps the id of A, so the legacy song of A takes an alternate (seeded by its id)
    expect(settleSongIds([still(kept), holder, legacy], none)).toEqual([fileId(A), fileId(B), alternateId(A, new Set([fileId(A), fileId(B)]), legacy.id)]);
  });

  it('a song that cannot move never takes a fitting song\'s id, and takes its alternate when an earlier open re-keyed its record there', () => {
    const lib = (pairs: [string, string][]) => (id: string, sha: string) => pairs.some(([i, s]) => i === id && s === sha);
    const kept = { id: fileId(A), sha: B, movable: false, own: true };   // held back: its stored id is A's file id
    const own = { id: fileId(A), sha: A, movable: true, own: true };     // the song of A, under its own file id (a damaged file lists both)
    // whatever the order, the song whose bytes the id names keeps it — the other one is renamed and keeps no folder of its own
    expect(settleSongIds([kept, own], lib([]))).toEqual([`${fileId(A)}_0`, fileId(A)]);
    expect(settleSongIds([own, kept], lib([]))).toEqual([fileId(A), `${fileId(A)}_1`]);
    // an unsaved earlier open re-keyed the kept song's record to its alternate: nothing to write, so it takes that id
    const alt = alternateId(B, new Set(), fileId(A));
    expect(settleSongIds([kept], lib([[alt, B]]))).toEqual([alt]);
    expect(settleSongIds([kept], lib([[fileId(A), B]]))).toEqual([fileId(A)]);
  });

  it('an alternate from a seed is the same on every call: <file id>_<7 places of base36>, then …2, …3 past what is taken', () => {
    const a1 = alternateId(B, new Set(), fileId(A));
    expect(alternateId(B, new Set(), fileId(A))).toBe(a1);
    expect(a1).toMatch(new RegExp(`^${fileId(B)}_[0-9a-z]{7}$`));
    expect(idFits(a1, B)).toBe(true);
    expect(alternateId(B, new Set(), 'song_1_lx3')).not.toBe(a1);
    expect(alternateId(B, new Set([a1]), fileId(A))).toBe(`${a1}2`);
    expect(alternateId(B, new Set([a1, `${a1}2`]), fileId(A))).toBe(`${a1}3`);
    // with no seed (Relink audio…, a new add): new every time
    expect(alternateId(B, new Set())).not.toBe(alternateId(B, new Set()));
  });

  it('settledIdFor: a record already re-keyed to the alternate wins; a song with a record of its own never takes a folder that holds the file id\'s record', () => {
    const kept = { id: fileId(A), sha: B, own: true };
    const alt = alternateId(B, new Set(), kept.id);
    const lib = (pairs: [string, string][]) => (id: string, sha: string) => pairs.some(([i, s]) => i === id && s === sha);
    // the library holds Holder's record of B under the file id: the kept song is re-keyed in its own folder, to the alternate
    expect(settledIdFor(kept, new Set(), lib([[fileId(B), B], [kept.id, B]]))).toBe(alt);
    // the next open (not saved): its record is under the alternate now — the same id, even with the file id free
    expect(settledIdFor({ ...kept, own: false }, new Set(), lib([[fileId(B), B], [alt, B]]))).toBe(alt);
    expect(settledIdFor({ ...kept, own: false }, new Set(), lib([[alt, B]]))).toBe(alt);
    // a leftover (an id of other bytes) takes its alternate whatever the set and the library: the file id of B is the
    // song's the relink was onto — in some show, if not in this set — and that show would give it this one's folder
    expect(settledIdFor(kept, new Set(), lib([[kept.id, B]]))).toBe(alt);
    expect(settledIdFor({ ...kept, own: false }, new Set(), lib([[fileId(B), B]]))).toBe(alt);
    expect(settledIdFor({ ...kept, own: false }, new Set([fileId(B)]), lib([]))).toBe(alt);
    // a legacy id (schema ≤ 2) migrates to the file id: with no other folder for these bytes, its own is re-keyed to it…
    const legacy = { id: 'song_1_lx3', sha: B, own: true };
    const lalt = alternateId(B, new Set(), legacy.id);
    expect(settledIdFor(legacy, new Set(), lib([[legacy.id, B]]))).toBe(fileId(B));
    // …another folder holds the file id's record: its own is re-keyed to the alternate, never folded into that one
    expect(settledIdFor(legacy, new Set(), lib([[fileId(B), B], [legacy.id, B]]))).toBe(lalt);
    // no record of its own: the file id, and the library's record of it with it
    expect(settledIdFor({ ...legacy, own: false }, new Set(), lib([[fileId(B), B]]))).toBe(fileId(B));
    // a song of the set has the file id: the alternate
    expect(settledIdFor({ ...legacy, own: false }, new Set([fileId(B)]), lib([]))).toBe(lalt);
  });
});

describe('1. project open settles ids from the .struk, not from the set order', () => {
  /** Holder plays bytes B under their id, its folder with its record and AS capture (3 hits); Kept had bytes A. */
  async function twoSongs(): Promise<{ hId: string; shaB: string; pathB: string; holderDir: string }> {
    const pathB = 'D:/b/holder.wav';
    const shaB = await audio(pathB, 'the holder bytes');
    const hId = fileId(shaB);
    const holderDir = await libraryFolder('Holder', record(hId, shaB, { title: 'Holder', notes: [note('Holder work')], audio: { path: pathB, name: 'holder.wav' } }), { capture: 3 });
    return { hId, shaB, pathB, holderDir };
  }

  it('relinked onto the file another song plays, a song takes an alternate id — saved and reopened in either order, neither song takes the other\'s id, record or capture', async () => {
    const show = await createProject('Two songs');
    const { hId, shaB, pathB, holderDir } = await twoSongs();
    const shaA = await audio('D:/a/kept.wav', 'the kept bytes');
    const keptDir = await libraryFolder('Kept', record(fileId(shaA), shaA, { title: 'Kept', audio: { path: 'D:/a/kept.wav', name: 'kept.wav' } }), { capture: 2 });
    songInSet(hId, shaB, { name: 'Holder', source: pathB, label: 'Holder work', missing: false });
    songInSet(fileId(shaA), shaA, { name: 'Kept', source: 'D:/a/kept.wav', missing: false });

    expect(await relinkSong(1, pathB)).toBe(true);   // Kept onto the very file Holder plays
    await settle();
    const alt = useApp.getState().songs[1].id;
    expect(alt.startsWith(`${hId}_`)).toBe(true);
    expect(useApp.getState().songs[0].id).toBe(hId);
    expect(recordFor(alt, shaB)?.dir).toBe(keptDir);   // its record re-keyed in its own folder
    expect(await saveProject()).toBe(true);
    await settle();

    const check = async (order: string[]) => {
      expect(await openProjectPath(show.path!)).toBe(true);
      await settle();
      expect(useApp.getState().songs.map((s) => s.id)).toEqual(order);
      expect(songDataFor(hId).notes.map((n) => n.label)).toEqual(['Holder work']);
      expect(songDataFor(alt).notes.map((n) => n.label)).toEqual(['Kept']);
      expect(await whose(holderDir)).toEqual({ id: hId, sha: shaB, notes: ['Holder work'], bak: false });   // never written over by the other song
      expect(captureFilePath(hId)).toBe(join(holderDir, 'AudioSlice/capture.json'));
      expect(captureFilePath(alt)).toBe(join(keptDir, 'AudioSlice/capture.json'));
      expect((await ensureLaneCaptureLoaded(hId))?.events).toHaveLength(3);
      expect((await ensureLaneCaptureLoaded(alt))?.events).toHaveLength(2);
      expect(await capturedIn(holderDir)).toBe(3);
      expect(await folders()).toEqual(['Holder', 'Kept']);
    };
    await check([hId, alt]);
    useApp.getState().reorderSong(1, 0);   // Kept first now
    expect(await saveProject()).toBe(true);
    await settle();
    await check([alt, hId]);
  });

  it.each([['the holder first', false], ['the kept song first', true]] as const)('an older build\'s .struk (a song kept the id of its old bytes), opened with %s: the holder keeps its id, the kept song takes an alternate and its record moves with it', async (_label, keptFirst) => {
    const show = await createProject('Two songs');
    const { hId, shaB, pathB, holderDir } = await twoSongs();
    const oldId = fileId('a'.repeat(64));   // the id of the kept song's old bytes
    const keptDir = await libraryFolder('Kept', record(oldId, shaB, { title: 'Kept', notes: [note('Kept')], audio: { path: pathB, name: 'holder.wav' } }), { capture: 2 });
    const add = (k: boolean) => (k ? songInSet(oldId, shaB, { name: 'Kept', source: pathB, missing: false }) : songInSet(hId, shaB, { name: 'Holder', source: pathB, label: 'Holder work', missing: false }));
    add(keptFirst); add(!keptFirst);
    expect(await saveProject()).toBe(true);
    await settle();
    useLibrary.setState({ scannedAt: 0 });

    expect(await openProjectPath(show.path!)).toBe(true);
    await settle();
    const ids = useApp.getState().songs.map((s) => s.id);
    const alt = ids[keptFirst ? 0 : 1];
    expect(ids[keptFirst ? 1 : 0]).toBe(hId);   // never renamed to <id>_<i>
    expect(alt.startsWith(`${hId}_`)).toBe(true);
    expect(songDataFor(hId).notes.map((n) => n.label)).toEqual(['Holder work']);
    expect(songDataFor(alt).notes.map((n) => n.label)).toEqual(['Kept']);
    expect(await whose(holderDir)).toEqual({ id: hId, sha: shaB, notes: ['Holder work'], bak: false });   // the holder writes its own, if it is the active song — no one else
    expect(await whose(keptDir)).toMatchObject({ id: alt, sha: shaB, notes: ['Kept'] });
    expect(recordFor(oldId, shaB)).toBeNull();
    expect((await ensureLaneCaptureLoaded(hId))?.events).toHaveLength(3);   // the holder's capture stays the holder's
    expect((await ensureLaneCaptureLoaded(alt))?.events).toHaveLength(2);
    expect(await folders()).toEqual(['Holder', 'Kept']);
    expect(alt).toBe(alternateId(shaB, new Set([hId]), oldId));   // derived from the id it had, not from the clock

    // quit without saving — nothing changed, so the show is clean and nothing asks — and open it again, twice: the .struk
    // still names the old id, the open lands on the same alternate and finds the record it re-keyed the first time
    expect(useProject.getState().dirty).toBe(false);
    expect(await fs().readText(show.path!)).toContain(oldId);
    for (let k = 0; k < 2; k++) {
      expect(await openProjectPath(show.path!)).toBe(true);
      await settle();
      expect(useApp.getState().songs.map((s) => s.id)).toEqual(ids);
      expect(songDataFor(alt).notes.map((n) => n.label)).toEqual(['Kept']);
      expect(recordFor(alt, shaB)?.dir).toBe(keptDir);
      expect((await ensureLaneCaptureLoaded(alt))?.events).toHaveLength(2);
      expect(await whose(holderDir)).toEqual({ id: hId, sha: shaB, notes: ['Holder work'], bak: false });
      expect(await folders()).toEqual(['Holder', 'Kept']);
    }

    // and it stays settled: saved and opened again, nothing moves
    expect(await saveProject()).toBe(true);
    await settle();
    expect(await openProjectPath(show.path!)).toBe(true);
    await settle();
    expect(useApp.getState().songs.map((s) => s.id)).toEqual(ids);
  });

  /** An ESSENTIA analysis of these bytes at `bpm`, as ANALYZE SONG writes it. */
  const essFile = (sha: string, bpm: number) => ({ format: 'strukture-essentia', version: 1, essentia: '2.1', tag: sha, settings: {}, source: { path: '', sampleRate: 48000, duration: 60 }, bpm, bpmConfidence: 1, beats: [], onsets: [], key: 'A', scale: 'minor', keyStrength: 1, loudness: { integrated: -9, range: 6, peak: -1 }, curves: { fps: 21.533, names: [], values: [] } });

  it('opened three times with no save in between, then from a Save As copy still naming the old id: one id, one folder — the kept song\'s analysis, ESSENTIA file and AS capture reached every time', async () => {
    const show = await createProject('Two songs');
    const { hId, shaB, pathB, holderDir } = await twoSongs();
    const oldId = fileId('a'.repeat(64));
    const keptDir = await libraryFolder('Kept', record(oldId, shaB, { title: 'Kept', notes: [note('Kept')], audio: { path: pathB, name: 'holder.wav' } }), { capture: 2, bpm: 96 });
    await writeJson(join(keptDir, 'essentia.json'), essFile(shaB, 128));
    songInSet(oldId, shaB, { name: 'Kept', source: pathB, missing: false });   // first: the song the show opens on
    songInSet(hId, shaB, { name: 'Holder', source: pathB, label: 'Holder work', missing: false });
    expect(await saveProject()).toBe(true);
    await settle();
    const copy = show.path!.replace(/\.struk$/, ' (venue copy).struk');
    await fs().writeText(copy, await fs().readText(show.path!));
    useLibrary.setState({ scannedAt: 0 });

    const alt = alternateId(shaB, new Set([hId]), oldId);
    for (const path of [show.path!, show.path!, show.path!, copy]) {
      analysed = 0;
      resetEssentiaForTest();
      expect(await openProjectPath(path)).toBe(true);
      await settle();
      expect(useApp.getState().songs.map((s) => s.id)).toEqual([alt, hId]);
      expect(useProject.getState().dirty).toBe(false);   // a quit asks nothing and saves nothing
      expect(analysed).toBe(0);
      expect(songDataFor(alt).analysis?.bpm).toBe(96);   // Kept's own analysis.json
      expect((await ensureEssSong(alt, true))?.file.bpm).toBe(128);
      expect(captureFilePath(alt)).toBe(join(keptDir, 'AudioSlice/capture.json'));
      expect((await ensureLaneCaptureLoaded(alt))?.events).toHaveLength(2);
      expect(await whose(keptDir)).toEqual({ id: alt, sha: shaB, notes: ['Kept'], bak: true });
      expect(await whose(holderDir)).toEqual({ id: hId, sha: shaB, notes: ['Holder work'], bak: false });
      expect(await folders()).toEqual(['Holder', 'Kept']);   // never a 'Kept (xxxxxx)'
    }
    expect(await fs().readText(show.path!)).toContain(oldId);   // never saved: each open settled it the same way
  });

  it('a show of only the kept song (the holder in the library alone): the holder\'s song.json is never touched, the kept song\'s folder is re-keyed in place — not merged, not retired — and stays so', async () => {
    const show = await createProject('One song');
    const { hId, shaB, pathB, holderDir } = await twoSongs();
    const oldId = fileId('a'.repeat(64));
    const keptDir = await libraryFolder('Kept', record(oldId, shaB, { title: 'Kept', notes: [note('Kept')], audio: { path: pathB, name: 'holder.wav' } }), { capture: 2 });
    const holderJson = await fs().readText(join(holderDir, 'song.json'));
    songInSet(oldId, shaB, { name: 'Kept', source: pathB, missing: false });
    expect(await saveProject()).toBe(true);
    await settle();
    useLibrary.setState({ scannedAt: 0 });

    const alt = alternateId(shaB, new Set(), oldId);
    for (let k = 0; k < 2; k++) {
      expect(await openProjectPath(show.path!)).toBe(true);
      await settle();
      expect(useApp.getState().songs.map((s) => s.id)).toEqual([alt]);   // not the file id: Holder's folder holds that record
      expect(songDataFor(alt).notes.map((n) => n.label)).toEqual(['Kept']);
      expect(await fs().readText(join(holderDir, 'song.json'))).toBe(holderJson);
      expect(await exists(join(holderDir, 'song.json.bak'))).toBe(false);
      expect(await capturedIn(holderDir)).toBe(3);
      expect(await whose(keptDir)).toEqual({ id: alt, sha: shaB, notes: ['Kept'], bak: true });
      for (const c of CACHES) expect(await exists(join(keptDir, c))).toBe(true);
      expect(await exists(join(keptDir, RELINKED_RECORD_FILE))).toBe(false);
      expect(await capturedIn(keptDir)).toBe(2);
      expect(recordFor(hId, shaB)?.dir).toBe(holderDir);
      expect(recordFor(alt, shaB)?.dir).toBe(keptDir);
      expect(await folders()).toEqual(['Holder', 'Kept']);
    }
    expect(logEntries().some((e) => e.msg.includes(`re-keyed in its own folder: ${oldId} → ${alt}`))).toBe(true);
    expect(logEntries().some((e) => e.msg.includes('merged into') || e.msg.includes('retired'))).toBe(false);
  });
});

describe('2. a song under its own file id whose library record holds other audio', () => {
  /** The show's song (its file id, its bytes), and its folder taken over by another show's older-build relink: a record of other audio, its analysis (96 BPM), AS capture and spectrogram. */
  async function takenOver(): Promise<{ show: string; id: string; sha: string; aDir: string; before: string }> {
    const show = await createProject('Night show');
    const path = 'D:/night.wav';
    const sha = await audio(path, 'the night drive bytes');
    const id = fileId(sha);
    const aDir = await libraryFolder('Night Drive', record(id, OTHER, { title: 'Daybreak', notes: [note('Daybreak work')], spectroCache: { file: SPECTRO_CACHE_FILE, sha256: OTHER, channel: 'left' } }), { capture: 3 });
    songInSet(id, sha, { source: path, missing: false });
    expect(await saveProject()).toBe(true);
    await settle();
    useLibrary.setState({ scannedAt: 0 });
    return { show: show.path!, id, sha, aDir, before: await fs().readText(join(aDir, 'song.json')) };
  }

  it('opened twice: analysed once, then from its own folder — the other record, its capture and its spectrogram are never used nor written over', async () => {
    const { show, id, sha, aDir, before } = await takenOver();

    expect(await openProjectPath(show)).toBe(true);
    await settle();
    expect(useApp.getState().songs[0].id).toBe(id);
    expect(analysed).toBe(1);   // its own audio, not Daybreak's 96 BPM
    expect(songDataFor(id).analysis?.bpm).toBe(120);
    expect(songDataFor(id).notes.map((n) => n.label)).toEqual(['Kept']);
    const own = recordFor(id, sha);
    expect(own?.dir).toBeTruthy();
    expect(own?.dir).not.toBe(aDir);
    expect(await fs().readText(join(aDir, 'song.json'))).toBe(before);
    expect(await exists(join(aDir, 'song.json.bak'))).toBe(false);
    expect(warned('of other audio')).toBe(true);

    // the AS capture: the song's folder is its own — Daybreak's three hits are neither loaded nor added to
    expect(captureFilePath(id)).toBe(join(own!.dir, 'AudioSlice/capture.json'));
    expect(await ensureLaneCaptureLoaded(id)).toBeUndefined();
    useLaneCapture.setState({ captures: { [id]: capture(id, 1, 50) } });
    expect(await saveLaneCapture(id)).toBe(true);
    expect(await capturedIn(own!.dir)).toBe(1);
    expect(await capturedIn(aDir)).toBe(3);

    // the spectrogram: never read from Daybreak's folder, even with a spectro.bin of the right size there
    calls.length = 0;
    expect(await loadSpectroCache(id, 1)).toBeNull();
    expect(calls.some((c) => String(c.args[0]).startsWith(`${aDir}/`))).toBe(false);   // (its own folder, 'Night Drive (…)', may be looked in)
    expect(await saveSpectroCache(id, 'Night Drive', { data: new Float32Array(4), n: 4 }, 1)).toBe(true);
    expect(songEntry(id)?.record.spectroCache).toEqual({ file: SPECTRO_CACHE_FILE, sha256: sha, channel: 'left' });
    calls.length = 0;
    await loadSpectroCache(id, 1);
    expect(calls.filter((c) => c.name === 'registerDataFile').map((c) => c.args[0])).toEqual([join(own!.dir, SPECTRO_CACHE_FILE)]);
    expect(await fs().readText(join(aDir, 'spectro.bin'))).toBe(`made from ${OTHER}`);

    // opened again: the song's own analysis cache, no ANALYZING pass
    expect(await saveProject()).toBe(true);
    await settle();
    analysed = 0;
    expect(await openProjectPath(show)).toBe(true);
    await settle();
    expect(analysed).toBe(0);
    expect(songDataFor(id).analysis?.bpm).toBe(120);
    expect(await fs().readText(join(aDir, 'song.json'))).toBe(before);
  });

  it('BACKUP [0.43.0] (I10): on a STANDBY the AS capture, the spectrogram and the lyrics sidecar never go into a song folder it had', async () => {
    const { show, id } = await takenOver();
    expect(await openProjectPath(show)).toBe(true);
    await settle();
    const own = songEntry(id)!;
    expect(own.dir).toBeTruthy();
    const before = await capturedIn(own.dir).catch(() => 0);
    backupHooks.libraryWrite = () => 'queue';            // backupFiles' rule on a STANDBY, for a folder it had before the copy
    try {
      useLaneCapture.setState({ captures: { [id]: capture(id, 2, 50) } });
      expect(await saveLaneCapture(id)).toBe(false);
      expect(await capturedIn(own.dir).catch(() => 0)).toBe(before);
      expect(await saveSpectroCache(id, 'Night Drive', { data: new Float32Array(4), n: 4 }, 1)).toBe(false);
      expect(await exists(join(own.dir, SPECTRO_CACHE_FILE))).toBe(false);
      const { setLyrics } = await import('./lyrics');
      await setLyrics(id, { lines: [] } as never);
      expect(await exists(join(own.dir, 'Lyrics/lyrics.json'))).toBe(false);
    } finally { backupHooks.libraryWrite = () => 'write'; }
  });

  it('a spectro.bin its record does not name (another channel, other bytes) is not read', async () => {
    const path = 'D:/night.wav';
    const sha = await audio(path, 'the night drive bytes');
    const id = fileId(sha);
    const dir = await libraryFolder('Night Drive', record(id, sha, { spectroCache: { file: SPECTRO_CACHE_FILE, sha256: sha, channel: 'right' } }));
    songInSet(id, sha, { source: path, missing: false });
    await libraryIndex();
    calls.length = 0;
    expect(await loadSpectroCache(id, 1)).toBeNull();
    expect(calls.some((c) => String(c.args[0]).startsWith(dir))).toBe(false);
  });

  it('the other show opening afterwards re-keys its own record in place — the two shows never write over each other\'s', async () => {
    const { show, id, sha, aDir } = await takenOver();
    expect(await openProjectPath(show)).toBe(true);
    await settle();
    const ownDir = recordFor(id, sha)!.dir;
    const ownJson = await fs().readText(join(ownDir, 'song.json'));

    // Daybreak's show, as the older build saved it: its song under the id of the bytes it had before
    const day = await createProject('Day show');
    songInSet(id, OTHER, { name: 'Daybreak', source: 'D:/gone/daybreak.wav', label: 'Daybreak work' });
    expect(await saveProject()).toBe(true);
    await settle();
    expect(await openProjectPath(day.path!)).toBe(true);
    await settle();
    // a leftover: its own alternate (the file id of OTHER may be another song's in some show), derived from the id it had
    const dayId = alternateId(OTHER, new Set(), id);
    expect(useApp.getState().songs[0].id).toBe(dayId);
    expect((await readJson<SongRecord>(join(aDir, 'song.json')))?.id).toBe(dayId);
    expect(await fs().readText(join(ownDir, 'song.json'))).toBe(ownJson);
    expect(recordFor(id, OTHER)).toBeNull();
    expect(recordFor(id, null)?.dir).toBe(ownDir);   // one record under the id again
  });
});

describe('3. a second relink of a song whose own-id record holds other audio', () => {
  /** The song (its bytes, 60 s, stems), its own folder (capture of 2), and Daybreak's record of other audio (75 s, capture of 3) under its id. */
  async function setup(withOwn: boolean): Promise<{ id: string; sha: string; aDir: string; ownDir: string | null; before: string }> {
    const sha = await audio('D:/night.wav', 'the night drive bytes');
    const id = fileId(sha);
    const aDir = await libraryFolder('Daybreak', record(id, OTHER, { title: 'Daybreak', fingerprint: { sha256: OTHER, size: 22, durationSec: 75 }, notes: [note('Daybreak work')], stems: stemsMeta({ ...stemsIn(`${SONGS}/Daybreak`), jobId: 'job9' }) }), { capture: 3 });
    const ownDir = withOwn ? await libraryFolder('Night Drive', record(id, sha, { notes: [note('Kept')] }), { capture: 2 }) : null;
    songInSet(id, sha, { source: 'D:/night.wav' });
    songDataFor(id).stems = stemsIn(ownDir ?? `${SONGS}/Night Drive`);
    await libraryIndex(true);
    return { id, sha, aDir, ownDir, before: await fs().readText(join(aDir, 'song.json')) };
  }

  it('judged against the song\'s own bytes: the same cut keeps its stems and capture; the other audio\'s folder keeps its record and caches', async () => {
    const { id, aDir, ownDir, before } = await setup(true);
    const newSha = await audio('D:/remaster/night.wav', 'the night drive bytes, re-tagged');

    expect(await relinkSong(0, 'D:/remaster/night.wav')).toBe(true);
    await settle();
    const newId = useApp.getState().songs[0].id;
    expect(newId).toBe(fileId(newSha));
    expect(songDataFor(newId).stems?.jobId).toBe('job1');   // the same length as the song's own 60 s, not Daybreak's 75
    expect(await exists(join(ownDir!, 'AudioSlice/capture.before-relink.json'))).toBe(false);
    expect(useLaneCapture.getState().captures[newId]?.events).toHaveLength(2);   // its own capture, not Daybreak's 3
    // the song's own record moved in its own folder, the old bytes' caches went from there only
    expect((await readJson<SongRecord>(join(ownDir!, 'song.json')))?.id).toBe(newId);
    expect(await exists(join(ownDir!, 'spectro.bin'))).toBe(false);
    expect(await fs().readText(join(aDir, 'song.json'))).toBe(before);
    for (const c of CACHES) expect(await exists(join(aDir, c))).toBe(true);
    expect(await capturedIn(aDir)).toBe(3);
    expect(recordFor(id, OTHER)?.dir).toBe(aDir);
  });

  it('with no record of its own: nothing of the other audio\'s folder moves, is removed or becomes the song\'s', async () => {
    const { aDir, before } = await setup(false);
    const newSha = await audio('D:/remaster/night.wav', 'the night drive bytes, re-tagged');

    expect(await relinkSong(0, 'D:/remaster/night.wav')).toBe(true);
    await settle();
    const newId = useApp.getState().songs[0].id;
    expect(newId).toBe(fileId(newSha));
    expect(songDataFor(newId).notes.map((n) => n.label)).toEqual(['Kept']);
    expect(songDataFor(newId).stems?.jobId).toBe('job1');
    expect(useLaneCapture.getState().captures[newId]).toBeUndefined();
    expect(await fs().readText(join(aDir, 'song.json'))).toBe(before);
    for (const c of CACHES) expect(await exists(join(aDir, c))).toBe(true);
    expect(await capturedIn(aDir)).toBe(3);
    expect(recordFor(newId, newSha)?.dir).not.toBe(aDir);
  });
});

describe('4. an AS capture save while a relink is in flight', () => {
  it('neither records nor saves into the folder the record is moving to: that folder\'s capture.json keeps only its own events', async () => {
    const path = 'D:/remaster/night.wav';
    const sha = await audio(path, 'the remaster bytes');
    const into = await libraryFolder('Night Drive (remaster)', record(fileId(sha), sha, { title: 'Night Drive (remaster)' }), { capture: 3 });
    const oldSha = await audio('D:/night.wav', 'the night drive bytes');
    await libraryFolder('Night Drive', record(fileId(oldSha), oldSha));
    songInSet(fileId(oldSha), oldSha);
    setActiveSong(fileId(oldSha));   // the song plays: the capture records against it
    useLaneCapture.setState({ captures: { [fileId(oldSha)]: capture(fileId(oldSha), 1, 50) } });   // recorded against the old audio
    resetAnalyzers();
    registerAnalyzer({ id: 'audioslice', slug: 'as', name: 'AudioSlice', enabled: () => true, status: () => ({ text: '', fg: '' }), lanes: () => [{ key: 'kick.onset', name: 'kick hit', color: '#f00', kind: 'hit', addr: '/audioslice/kick/onset' }] });
    armLaneCapture(true);
    useTransport.setState({ playing: true });

    // the window: the merge into the remaster's folder is being written, E.songId is already the new id
    const s = store();
    const write = s.writeText.bind(s);
    let inWindow: { songId: string | null; saved: boolean } | null = null;
    vi.spyOn(s, 'writeText').mockImplementation(async (p, text, backup) => {
      if (!inWindow && p === join(into, 'song.json')) {
        injectOscIn([{ address: '/audioslice/kick/onset', args: [0.9] }], performance.now());
        inWindow = { songId: E.songId, saved: await saveLaneCapture(E.songId) };
      }
      return write(p, text, backup);
    });
    try {
      expect(await relinkSong(0, path)).toBe(true);
    } finally {
      useTransport.setState({ playing: false });
      armLaneCapture(false);
      resetAnalyzers();
    }
    await settle();
    expect(inWindow).toEqual({ songId: fileId(sha), saved: false });
    expect(await capturedIn(into)).toBe(3);   // not 3 + the old audio's hit + the window's
    expect(useLaneCapture.getState().captures[fileId(sha)]?.events.map((e) => e.t)).toEqual([10, 11, 12]);
  });
});

describe('5. an incomplete library index', () => {
  it('a song.json the scan cannot read: no second folder for its song — written into it once it can be read', async () => {
    const sha = await audio('D:/night.wav', 'the night drive bytes');
    const id = fileId(sha);
    const dir = await libraryFolder('Night Drive', record(id, sha));
    songInSet(id, sha, { source: 'D:/night.wav' });
    songDataFor(id).analysis = fakeAnalysis();
    const locked = lock('readText', join(dir, 'song.json'));
    await libraryIndex(true);
    expect(useLibrary.getState().complete).toBe(false);

    expect(await writeSongRecord(id)).toBeNull();
    expect(await writeAnalysisCache(id)).toBe(false);
    await expect(songDirFor(id, 'Night Drive')).rejects.toThrow(`may be its record — ${join(dir, 'song.json')} (locked by another program`);
    expect(await folders()).toEqual(['Night Drive']);
    expect(warned(`${join(dir, 'song.json')} cannot be read (locked by another program`)).toBe(true);

    locked.unlock();
    useLibrary.setState({ scannedAt: 0 });   // the index's 5 s are up: the next write reads the library again
    expect((await writeSongRecord(id))?.dir).toBe(dir);
    expect(await folders()).toEqual(['Night Drive']);
    expect((await readJson<SongRecord>(join(dir, 'song.json')))?.notes.map((n) => n.label)).toEqual(['Kept']);
  });

  it('a song.json whose stat fails too is not taken as absent: the scan is incomplete', async () => {
    const dir = await libraryFolder('Night Drive', record(fileId('a'.repeat(64)), 'a'.repeat(64)));
    lock('readText', join(dir, 'song.json'));
    lock('stat', join(dir, 'song.json'));
    await libraryIndex(true);
    expect(useLibrary.getState().complete).toBe(false);
  });

  it('a relink that would move the record is refused, nothing changed — then, read in full, it merges into the record the lock hid', async () => {
    const path = 'D:/remaster/night.wav';
    const sha = await audio(path, 'the remaster bytes');
    const hidden = await libraryFolder('Night Drive (remaster)', record(fileId(sha), sha, { title: 'Night Drive (remaster)', notes: [note('Other show')] }));
    const oldSha = await audio('D:/night.wav', 'the night drive bytes');
    const oldDir = await libraryFolder('Night Drive', record(fileId(oldSha), oldSha));
    const oldJson = await fs().readText(join(oldDir, 'song.json'));
    songInSet(fileId(oldSha), oldSha);
    const locked = lock('readText', join(hidden, 'song.json'));

    expect(await relinkSong(0, path)).toBe(false);
    expect(useApp.getState().songs[0].id).toBe(fileId(oldSha));
    expect(useApp.getState().songs[0].source).toBe('C:/gone/night.wav');
    expect(await fs().readText(join(oldDir, 'song.json'))).toBe(oldJson);   // not re-keyed beside the record it could not read
    expect(await folders()).toEqual(['Night Drive', 'Night Drive (remaster)']);
    expect(warned('not relinked')).toBe(true);

    locked.unlock();
    expect(await relinkSong(0, path)).toBe(true);
    await settle();
    expect(useApp.getState().songs[0].id).toBe(fileId(sha));
    expect(songEntry(fileId(sha))?.dir).toBe(hidden);   // merged into it: one record for the identity
    await libraryIndex(true);
    expect(useLibrary.getState().entries.filter((e) => e.record.id === fileId(sha))).toHaveLength(1);
  });
});

describe('6. AS capture error paths', () => {
  async function songWithCapture(n: number): Promise<{ id: string; dir: string; file: string }> {
    const sha = await audio('D:/night.wav', 'the night drive bytes');
    const id = fileId(sha);
    const dir = await libraryFolder('Night Drive', record(id, sha), { capture: n });
    songInSet(id, sha);
    await libraryIndex(true);
    return { id, dir, file: join(dir, 'AudioSlice/capture.json') };
  }

  it('a capture.json that cannot be read nor stat\'d is not taken as absent: the save after keeps it as capture.json.bak', async () => {
    const { id, file } = await songWithCapture(2);
    const original = await fs().readText(file);
    useLaneCapture.setState({ captures: { [id]: capture(id, 1, 50) } });   // recorded before the file was read
    lock('readText', file);
    lock('stat', file);

    expect(await saveLaneCapture(id)).toBe(true);
    expect(await fs().readText(`${file}.bak`)).toBe(original);
  });

  it('a capture move that copied but could not remove the old file: its events are not read in again on top of themselves', async () => {
    const path = 'D:/remaster/night.wav';
    const sha = await audio(path, 'the remaster bytes');
    const into = await libraryFolder('Night Drive (remaster)', record(fileId(sha), sha, { title: 'Night Drive (remaster)' }));
    const { id, file } = await songWithCapture(2);
    expect((await ensureLaneCaptureLoaded(id))?.events).toHaveLength(2);
    lock('remove', file);

    expect(await relinkSong(0, path)).toBe(true);
    await settle();
    const newId = fileId(sha);
    expect(useLaneCapture.getState().captures[newId]?.events).toHaveLength(2);   // not 4
    expect(await capturedIn(into)).toBe(2);
    expect(await saveLaneCapture(newId)).toBe(true);
    expect(await capturedIn(into)).toBe(2);
  });

  it('a capture.json in the folder it moves to that cannot be stat\'d is not moved over', async () => {
    const path = 'D:/remaster/night.wav';
    const sha = await audio(path, 'the remaster bytes');
    const into = await libraryFolder('Night Drive (remaster)', record(fileId(sha), sha, { title: 'Night Drive (remaster)' }), { capture: 3 });
    const target = join(into, 'AudioSlice/capture.json');
    const kept = await fs().readText(target);
    await songWithCapture(2);
    lock('stat', target);

    expect(await relinkSong(0, path)).toBe(true);
    await settle();
    expect(await fs().readText(target)).toBe(kept);
  });

  it('a save asked for before a relink finds its file when its turn comes: the capture ends where the record went, nothing is left in the old folder', async () => {
    const path = 'D:/remaster/night.wav';
    const sha = await audio(path, 'the remaster bytes');
    const into = await libraryFolder('Night Drive (remaster)', record(fileId(sha), sha, { title: 'Night Drive (remaster)' }));
    const { id, file } = await songWithCapture(2);
    const cap = await ensureLaneCaptureLoaded(id);
    cap!.events.push({ t: 50, key: 'kick.onset', v: 1 });   // one more hit since the file was read
    // the first save is slow to write (a busy disk): the second waits behind it, the relink starts meanwhile
    const s = store();
    const write = s.writeText.bind(s);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    vi.spyOn(s, 'writeText').mockImplementation(async (p, text, backup) => { if (p === file) await gate; return write(p, text, backup); });
    const s1 = saveLaneCapture(id);
    const s2 = saveLaneCapture(id);
    const r = relinkSong(0, path);
    await settle();
    release();

    expect(await s1).toBe(true);
    expect(await s2).toBe(false);   // its turn came while the relink held the capture
    expect(await r).toBe(true);
    await settle();
    expect(await exists(file)).toBe(false);   // moved, and nothing wrote it back into the retired folder
    expect(await capturedIn(into)).toBe(3);
    expect(useLaneCapture.getState().captures[fileId(sha)]?.events).toHaveLength(3);
  });
});

describe('7. + FROM LIBRARY and a leftover record (its id names other bytes)', () => {
  /** Night Drive's own folder (its file id, its bytes X, a capture of 2) and Daybreak's leftover under X's file id, of its bytes Y (a capture of 3). */
  async function leftover(): Promise<{ pathX: string; pathY: string; shaX: string; shaY: string; xDir: string; yDir: string }> {
    const pathX = 'D:/x/night.wav', pathY = 'D:/y/daybreak.wav';
    const shaX = await audio(pathX, 'the night drive bytes');
    const shaY = await audio(pathY, 'the daybreak bytes');
    const xDir = await libraryFolder('Night Drive', record(fileId(shaX), shaX, { notes: [note('Night work')], audio: { path: pathX, name: 'night.wav' } }), { capture: 2 });
    const yDir = await libraryFolder('Daybreak', record(fileId(shaX), shaY, { title: 'Daybreak', notes: [note('Daybreak work')], audio: { path: pathY, name: 'daybreak.wav' } }), { capture: 3 });
    await libraryIndex(true);
    return { pathX, pathY, shaX, shaY, xDir, yDir };
  }
  const fpOf = (sha: string) => ({ sha256: sha, size: 22, durationSec: 60 });

  it('the leftover takes a fitting id, re-keyed in its own folder — then the file its old id names is added under that id, from its own folder', async () => {
    const { pathX, shaX, shaY, xDir, yDir } = await leftover();
    const xJson = await fs().readText(join(xDir, 'song.json'));
    const dayId = alternateId(shaY, new Set(), fileId(shaX));   // a leftover's own alternate, as a project open gives it

    await addFromLibrary(recordFor(fileId(shaX), shaY)!);
    await settle();
    expect(useApp.getState().songs.map((s) => s.id)).toEqual([dayId]);
    expect(songDataFor(dayId).notes.map((n) => n.label)).toEqual(['Daybreak work']);
    expect(await whose(yDir)).toEqual({ id: dayId, sha: shaY, notes: ['Daybreak work'], bak: true });
    expect(recordFor(fileId(shaX), shaY)).toBeNull();
    expect(await fs().readText(join(xDir, 'song.json'))).toBe(xJson);

    expect(await addAndAnalyze('night', fakeBuffer(60), pathX, fpOf(shaX))).toBe(1);
    await settle();
    expect(useApp.getState().songs.map((s) => s.id)).toEqual([dayId, fileId(shaX)]);
    expect(songDataFor(fileId(shaX)).notes.map((n) => n.label)).toEqual(['Night work']);   // its own record's work, restored
    expect(recordFor(fileId(shaX), shaX)?.dir).toBe(xDir);
    expect(captureFilePath(fileId(shaX))).toBe(join(xDir, 'AudioSlice/capture.json'));
    expect(captureFilePath(dayId)).toBe(join(yDir, 'AudioSlice/capture.json'));
    expect(await folders()).toEqual(['Daybreak', 'Night Drive']);   // no 'Night Drive (xxxxxx)'
  });

  it('with its audio gone: added without audio under the fitting id, its record re-keyed in place', async () => {
    const { pathY, shaX, shaY, yDir } = await leftover();
    const dayId = alternateId(shaY, new Set(), fileId(shaX));
    await fs().remove(pathY);
    await addFromLibrary(recordFor(fileId(shaX), shaY)!);
    await settle();
    expect(useApp.getState().songs.map((s) => [s.id, s.missing])).toEqual([[dayId, true]]);
    expect(songDataFor(dayId).notes.map((n) => n.label)).toEqual(['Daybreak work']);
    expect((await whose(yDir)).id).toBe(dayId);
    expect(await folders()).toEqual(['Daybreak', 'Night Drive']);
  });

  it('a re-key the library refuses (another folder already holds the id it would take) adds nothing and changes nothing', async () => {
    const { shaX, shaY, yDir } = await leftover();
    const alt = alternateId(shaY, new Set(), fileId(shaX));
    const twin = await libraryFolder('Daybreak (copy)', record(alt, shaY, { title: 'Daybreak' }));
    await libraryIndex(true);
    const before = await fs().readText(join(yDir, 'song.json'));
    await addFromLibrary(recordFor(fileId(shaX), shaY)!);
    await settle();
    expect(useApp.getState().songs).toHaveLength(0);
    expect(await fs().readText(join(yDir, 'song.json'))).toBe(before);
    expect(logEntries().some((e) => e.level === 'error' && e.msg.includes('"Daybreak" not added'))).toBe(true);
    expect(warned(twin)).toBe(true);
  });

  it('a new file whose id a song of other audio in the set holds, while the library has the file\'s own record: refused, the holder named — never a second folder for the file', async () => {
    const { pathX, pathY, shaX, shaY, xDir } = await leftover();
    // Daybreak in the set under X's file id: an open that could not re-key its record (a song.json it could not read held it back) kept it
    songInSet(fileId(shaX), shaY, { name: 'Daybreak', source: pathY, label: 'Daybreak work' });

    expect(await addAndAnalyze('night', fakeBuffer(60), pathX, fpOf(shaX))).toBe(-1);
    expect(useApp.getState().songs).toHaveLength(1);
    expect(logEntries().some((e) => e.level === 'error' && e.msg.includes('"night" not added') && e.msg.includes('"Daybreak"') && e.msg.includes(xDir))).toBe(true);

    clearLog();
    await queueImports([{ name: 'night', path: pathX }], { load: async () => ({ buffer: fakeBuffer(60), fp: fpOf(shaX), source: pathX }), analyze: async () => fakeAnalysis(), activate: async () => undefined });
    expect(useApp.getState().songs).toHaveLength(1);
    expect(useImport.getState().failed.map((f) => f.name)).toEqual(['night']);
    expect(logEntries().some((e) => e.level === 'error' && e.msg.includes('"Daybreak"') && e.msg.includes(xDir))).toBe(true);
    expect(await folders()).toEqual(['Daybreak', 'Night Drive']);
  });
});

describe('8. song.json writes in one queue, an earlier build\'s spectrograms, twin folders of one record', () => {
  /** The next writeBinary calls (spectro.bin) wait until `release()`: a multi-megabyte write across the bridge. */
  function holdBinaryWrites(): { release: () => void } {
    const s = store();
    const write = s.writeBinary.bind(s);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    vi.spyOn(s, 'writeBinary').mockImplementation(async (p, bytes) => { await gate; return write(p, bytes); });
    return { release };
  }
  const tiny = () => ({ data: new Float32Array(4), n: 4 });

  it('the spectrogram\'s stamp waits for its file and lands on the record as it is then: a record write during the file\'s write keeps its newer notes, and the stamp is kept too', async () => {
    const sha = await audio('D:/night.wav', 'the night drive bytes');
    const id = fileId(sha);
    const dir = await libraryFolder('Night Drive', record(id, sha));
    songInSet(id, sha, { source: 'D:/night.wav' });
    await libraryIndex(true);
    const held = holdBinaryWrites();

    const saved = saveSpectroCache(id, 'Night Drive', tiny(), 1);
    await settle();
    songDataFor(id).notes = [note('Newer work')];
    expect((await writeSongRecord(id))?.dir).toBe(dir);   // the 3 s write lands while spectro.bin is still being written
    held.release();
    expect(await saved).toBe(true);

    const stamp = { file: SPECTRO_CACHE_FILE, sha256: sha, channel: 'left' };
    const onDisk = await readJson<SongRecord>(join(dir, 'song.json'));
    expect(onDisk?.notes.map((n) => n.label)).toEqual(['Newer work']);   // not the record found before the write ('On disk')
    expect(onDisk?.spectroCache).toEqual(stamp);
    expect(songEntry(id)?.record.notes.map((n) => n.label)).toEqual(['Newer work']);
    expect(songEntry(id)?.record.spectroCache).toEqual(stamp);
    // the next record write keeps the stamp: the spectrogram is not built again next session
    expect((await writeSongRecord(id))?.record.spectroCache).toEqual(stamp);
  });

  it('a stamp whose folder a relink retired while its file was written: no song.json is written back into that folder', async () => {
    const path = 'D:/remaster/night.wav';
    const sha = await audio(path, 'the remaster bytes');
    const into = await libraryFolder('Night Drive (remaster)', record(fileId(sha), sha, { title: 'Night Drive (remaster)' }));
    const oldSha = await audio('D:/night.wav', 'the night drive bytes');
    const oldDir = await libraryFolder('Night Drive', record(fileId(oldSha), oldSha));
    songInSet(fileId(oldSha), oldSha);
    await libraryIndex(true);
    const held = holdBinaryWrites();

    const saved = saveSpectroCache(fileId(oldSha), 'Night Drive', tiny(), 1);
    await settle();
    expect(await relinkSong(0, path)).toBe(true);   // merged into the remaster's record, the old folder retired
    await settle();
    expect(await exists(join(oldDir, RELINKED_RECORD_FILE))).toBe(true);
    held.release();

    expect(await saved).toBe(false);
    expect(await exists(join(oldDir, 'song.json'))).toBe(false);
    await libraryIndex(true);
    expect(recordFor(fileId(oldSha), oldSha)).toBeNull();   // the old identity is not listed again
    expect(songEntry(fileId(sha))?.dir).toBe(into);
    expect(songEntry(fileId(sha))?.record.spectroCache).toBeUndefined();   // nor did the old bytes' stamp land in the merged record
  });

  /** A song folder as an earlier build left it: song.json names no spectrogram, spectro.bin of `n` frames beside it (served by the host's file route). */
  async function legacySpectro(n: number): Promise<{ id: string; sha: string; dir: string; K: number }> {
    const sha = await audio('D:/night.wav', 'the night drive bytes');
    const id = fileId(sha);
    const dir = await libraryFolder('Night Drive', record(id, sha));
    const K = AN_N / 2;
    const bin = encodeSpectro({ data: new Float32Array(n * K).fill(0.5), n }, K, SPECTRO_DB_RANGE);
    await fs().writeBinary(join(dir, SPECTRO_CACHE_FILE), bin);
    vi.stubGlobal('fetch', async () => ({ ok: true, arrayBuffer: async () => bin.slice().buffer }));
    songInSet(id, sha, { source: 'D:/night.wav' });
    await libraryIndex(true);
    return { id, sha, dir, K };
  }

  it('an earlier build\'s spectro.bin (its record names none) is read as before, and named in the record once ANALYSIS takes it', async () => {
    const dur = 0.2;
    const n = Math.ceil(dur * FPS);
    const { id, sha, dir } = await legacySpectro(n);
    const d = songDataFor(id);
    d.buffer = fakeBuffer(1);
    d.analysis = { ...fakeAnalysis(), dur };
    setActiveSong(id);

    buildSpectro();
    await settle();
    expect(d.specBuilding).toBe(false);
    expect(d.spec?.n).toBe(n);
    expect(logEntries().some((e) => e.msg.includes('spectrogram restored from the song folder'))).toBe(true);   // not built again
    const stamp = { file: SPECTRO_CACHE_FILE, sha256: sha, channel: 'left' };
    expect((await readJson<SongRecord>(join(dir, 'song.json')))?.spectroCache).toEqual(stamp);
    expect(songEntry(id)?.record.spectroCache).toEqual(stamp);
    expect((await whose(dir)).notes).toEqual(['On disk']);   // only the stamp was added to the record
  });

  it('an earlier build\'s spectro.bin is not read for another channel than its record\'s — and a record written on the new channel names it as the old channel\'s', async () => {
    const { id, sha, dir, K } = await legacySpectro(4);
    useApp.getState().updateSong(0, { channel: 'right' });
    calls.length = 0;
    expect(await loadSpectroCache(id, K)).toBeNull();
    expect(calls.some((c) => c.name === 'registerDataFile')).toBe(false);

    // the record is written on the right channel before ANALYSIS was ever opened: it says what the file is, not nothing
    await writeSongRecord(id);
    expect((await readJson<SongRecord>(join(dir, 'song.json')))?.spectroCache).toEqual({ file: SPECTRO_CACHE_FILE, sha256: sha, channel: 'left' });
    expect(await loadSpectroCache(id, K)).toBeNull();
    useApp.getState().updateSong(0, { channel: 'left' });
    expect((await loadSpectroCache(id, K))?.n).toBe(4);   // back on the left: the file it names is read
  });

  it('two folders holding the same record (a copy kept in Explorer): every write goes to one — through repeated writes, a title change and a rescan — and the LOG says which, once', async () => {
    const sha = await audio('D:/night.wav', 'the copied bytes');
    const id = fileId(sha);
    const d1 = await libraryFolder('Night Drive', record(id, sha), { capture: 2 });
    const d2 = await libraryFolder('Night Drive - Copy', record(id, sha), { capture: 2 });
    const copy = await fs().readText(join(d2, 'song.json'));
    songInSet(id, sha, { source: 'D:/night.wav' });
    songDataFor(id).analysis = fakeAnalysis();
    await libraryIndex(true);
    const said = () => logEntries().filter((e) => e.msg.includes('library folders hold the same song\'s record'));
    expect(said()).toHaveLength(1);
    expect(said()[0].msg).toContain(`${d1} is used, ${d2} is left alone`);

    for (let k = 0; k < 3; k++) {
      expect((await writeSongRecord(id))?.dir).toBe(d1);
      expect(songEntry(id)?.dir).toBe(d1);
    }
    useApp.getState().updateSong(0, { name: 'Zulu Drive' });   // its title now sorts after the copy's
    for (let k = 0; k < 2; k++) {
      expect((await writeSongRecord(id))?.dir).toBe(d1);
      expect(captureFilePath(id)).toBe(join(d1, 'AudioSlice/capture.json'));
    }
    expect(await writeAnalysisCache(id)).toBe(true);
    await libraryIndex(true);
    expect(useLibrary.getState().entries.map((e) => e.dir)).toEqual([d2, d1]);   // the index follows the titles…
    expect(songEntry(id)?.dir).toBe(d1);   // …the song's folder does not
    expect((await whose(d1)).notes).toEqual(['Kept']);
    expect(await fs().readText(join(d2, 'song.json'))).toBe(copy);   // the copy is left alone
    expect(said()).toHaveLength(1);
    expect(await folders()).toEqual(['Night Drive', 'Night Drive - Copy']);
  });

  it('an AS capture read from one of two folders holding the same record is never added to the other\'s copy of it', async () => {
    const sha = await audio('D:/night.wav', 'the twin bytes');
    const id = fileId(sha);
    const d1 = await libraryFolder('Night Drive', record(id, sha), { capture: 2 });
    const d2 = await libraryFolder('Night Drive - Copy', record(id, sha), { capture: 2 });
    songInSet(id, sha);
    // the folder that is used (d1) cannot be read at the first look: the copy is the song's, and its capture is read
    const locked = lock('readText', join(d1, 'song.json'));
    await libraryIndex(true);
    expect(songEntry(id)?.dir).toBe(d2);
    expect((await ensureLaneCaptureLoaded(id))?.events).toHaveLength(2);

    locked.unlock();
    await libraryIndex(true);
    expect(captureFilePath(id)).toBe(join(d1, 'AudioSlice/capture.json'));
    expect((await ensureLaneCaptureLoaded(id))?.events).toHaveLength(2);   // not 2 + the same 2 again
    expect(warned('came from another file')).toBe(true);
    expect(await saveLaneCapture(id)).toBe(true);
    expect(await capturedIn(d1)).toBe(2);
    expect(await exists(join(d1, 'AudioSlice/capture.json.bak'))).toBe(true);   // the file it did not take in is kept
    expect(await capturedIn(d2)).toBe(2);
    expect((await ensureLaneCaptureLoaded(id))?.events).toHaveLength(2);
  });
});

/** `op` fails as a locked file does (EBUSY) for every path in the returned set — add to it and clear it as the test goes. */
function locks(op: 'readText' | 'writeText', ...paths: string[]): Set<string> {
  const s = store();
  const locked = new Set(paths);
  const orig = (s[op] as (...a: unknown[]) => Promise<unknown>).bind(s);
  vi.spyOn(s, op).mockImplementation((async (p: string, ...rest: unknown[]) => { if (locked.has(p)) throw new Error('EBUSY: resource busy or locked'); return orig(p, ...rest); }) as never);
  return locked;
}
const LOCKED_REASON = 'locked by another program (a sync or a virus scan)';
/** An ESSENTIA analysis of these bytes at `bpm`, as ANALYZE SONG writes it. */
const essOf = (sha: string, bpm: number) => ({ format: 'strukture-essentia', version: 1, essentia: '2.1', tag: sha, settings: {}, source: { path: '', sampleRate: 48000, duration: 60 }, bpm, bpmConfidence: 1, beats: [], onsets: [], key: 'A', scale: 'minor', keyStrength: 1, loudness: { integrated: -9, range: 6, peak: -1 }, curves: { fps: 21.533, names: [], values: [] } });

/** [1]'s show and library, saved: Holder plays bytes B under their id; Kept kept the id of its old bytes over a relink onto B. */
async function keptShow(): Promise<{ show: string; hId: string; shaB: string; pathB: string; holderDir: string; oldId: string; keptDir: string; alt: string }> {
  const show = await createProject('Two songs');
  const pathB = 'D:/b/holder.wav';
  const shaB = await audio(pathB, 'the holder bytes');
  const hId = fileId(shaB);
  const holderDir = await libraryFolder('Holder', record(hId, shaB, { title: 'Holder', notes: [note('Holder work')], audio: { path: pathB, name: 'holder.wav' } }), { capture: 3 });
  const oldId = fileId('a'.repeat(64));
  const keptDir = await libraryFolder('Kept', record(oldId, shaB, { title: 'Kept', notes: [note('Kept')], audio: { path: pathB, name: 'holder.wav' } }), { capture: 2 });
  await writeJson(join(keptDir, 'essentia.json'), essOf(shaB, 128));
  songInSet(hId, shaB, { name: 'Holder', source: pathB, label: 'Holder work', missing: false });
  songInSet(oldId, shaB, { name: 'Kept', source: pathB, missing: false });
  expect(await saveProject()).toBe(true);
  await settle();
  useLibrary.setState({ scannedAt: 0 });
  return { show: show.path!, hId, shaB, pathB, holderDir, oldId, keptDir, alt: alternateId(shaB, new Set([hId]), oldId) };
}

describe('9. a song.json the library cannot read holds back only the songs it may be the record of', () => {
  it('an unrelated song gets its folder — record, analysis cache, AS capture — and the LOG names the file once, with the computer\'s own words', async () => {
    const other = await libraryFolder('Other Song', record(fileId(OTHER), OTHER, { title: 'Other Song' }));
    const lockedPath = join(other, 'song.json');
    locks('readText', lockedPath);
    const path = 'D:/new/fresh.wav';
    const sha = await audio(path, 'brand new bytes');
    const id = fileId(sha);

    expect(await addAndAnalyze('Fresh', fakeBuffer(60), path, { sha256: sha, size: 15, durationSec: 60 })).toBe(0);
    await settle();
    const dir = `${SONGS}/Fresh`;
    expect(recordFor(id, sha)?.dir).toBe(dir);
    expect(await exists(join(dir, 'analysis.json'))).toBe(true);
    expect(captureFilePath(id)).toBe(join(dir, 'AudioSlice/capture.json'));
    useLaneCapture.setState({ captures: { [id]: capture(id, 2) } });
    expect(await saveLaneCapture(id)).toBe(true);
    expect(await capturedIn(dir)).toBe(2);
    expect(warned('record not written') || warned('analysis cache not written')).toBe(false);

    await libraryIndex(true);
    await libraryIndex(true);
    expect(await folders()).toEqual(['Fresh', 'Other Song']);
    expect(unreadableRecords().map((u) => [u.recordPath, u.reason])).toEqual([[lockedPath, LOCKED_REASON]]);
    expect(useLibrary.getState().complete).toBe(false);
    const said = logEntries().filter((e) => e.level === 'warn' && e.msg.includes(`${lockedPath} cannot be read`));
    expect(said).toHaveLength(1);   // however often the library is read
    expect(said[0].msg).toContain(`(${LOCKED_REASON} · EBUSY: resource busy or locked)`);
  });

  it('a song it may be the record of — the folder named for it, or its id or audio named by the folder\'s other files — gets no folder, the file named; one forced read of the library per 10 s', async () => {
    const pathX = 'D:/x/night.wav';
    const shaX = await audio(pathX, 'the night drive bytes');
    const dir = await libraryFolder('Night Drive', record(fileId(shaX), shaX, { notes: [note('Other show')] }));
    const lockedPath = join(dir, 'song.json');
    let reads = 0;
    const s = store();
    const read = s.readText.bind(s);
    vi.spyOn(s, 'readText').mockImplementation(async (p) => { if (p === lockedPath) { reads++; throw new Error('EBUSY: resource busy or locked'); } return read(p); });
    await libraryIndex(true);
    expect(reads).toBe(1);

    // the file's own bytes under another title ('night'): its analysis.json names them
    songInSet(fileId(shaX), shaX, { name: 'night', source: pathX });
    await expect(songDirFor(fileId(shaX), 'night')).rejects.toThrow(`may be its record — ${lockedPath} (${LOCKED_REASON})`);
    expect(reads).toBe(2);   // read once more first: it may read now
    // a song named like its folder, of other bytes
    const sha2 = await audio('D:/y/night2.wav', 'other night bytes');
    songInSet(fileId(sha2), sha2, { name: 'Night Drive', source: 'D:/y/night2.wav' });
    expect(await writeSongRecord(fileId(sha2))).toBeNull();
    expect(warned(`record not written · a song.json in the song library that cannot be read may be its record — ${lockedPath}`)).toBe(true);
    expect(reads).toBe(2);   // not again within 10 s: a refused 3 s write does not read the whole library each time
    expect(heldBackFor(fileId(shaX)).map((u) => u.recordPath)).toEqual([lockedPath]);
    expect(heldBackFor(fileId(sha2)).map((u) => u.recordPath)).toEqual([lockedPath]);
    expect(await folders()).toEqual(['Night Drive']);
  });

  it('Relink audio… goes through for a song it cannot be the record of; one whose new file it may be the record of is refused, the file named, nothing changed', async () => {
    const other = await libraryFolder('Other Song', record(fileId(OTHER), OTHER, { title: 'Other Song' }));
    const locked = locks('readText', join(other, 'song.json'));
    const oldSha = await audio('D:/night.wav', 'the night drive bytes');
    const ownDir = await libraryFolder('Night Drive', record(fileId(oldSha), oldSha));
    songInSet(fileId(oldSha), oldSha, { source: 'D:/night.wav' });
    const newSha = await audio('D:/remaster/night.wav', 'the remaster bytes');

    expect(await relinkSong(0, 'D:/remaster/night.wav')).toBe(true);
    await settle();
    expect(useApp.getState().songs[0].id).toBe(fileId(newSha));
    expect(recordFor(fileId(newSha), newSha)?.dir).toBe(ownDir);

    // a folder named as an import of the next file would be, whose song.json cannot be read: that relink waits for it
    const encore = await libraryFolder('encore', record(fileId('e'.repeat(64)), 'e'.repeat(64), { title: 'Encore' }));
    locked.add(join(encore, 'song.json'));
    await audio('D:/live/encore.wav', 'the encore bytes');
    const json = await fs().readText(join(ownDir, 'song.json'));
    expect(await relinkSong(0, 'D:/live/encore.wav')).toBe(false);
    expect(useApp.getState().songs[0].id).toBe(fileId(newSha));
    expect(await fs().readText(join(ownDir, 'song.json'))).toBe(json);
    expect(logEntries().some((e) => e.level === 'error' && e.msg.includes('not relinked') && e.msg.includes(join(encore, 'song.json')) && e.msg.includes('SHOW FOLDER'))).toBe(true);
    expect(logEntries().some((e) => e.msg.includes(join(other, 'song.json')) && e.msg.includes('not relinked'))).toBe(false);   // the unrelated one is not named
  });

  it('Remove from set keeps the song in the set while its work cannot be kept in the song library — and takes it out once it can', async () => {
    const sha = await audio('D:/night.wav', 'the night drive bytes');
    const id = fileId(sha);
    const dir = await libraryFolder('Night Drive', record(id, sha));
    songInSet(id, sha, { label: 'Tonight' });
    const locked = locks('readText', join(dir, 'song.json'));
    await libraryIndex(true);

    expect(await removeSong(0)).toBe(false);
    expect(useApp.getState().songs.map((s) => s.id)).toEqual([id]);
    expect(songDataFor(id).notes.map((n) => n.label)).toEqual(['Tonight']);
    expect(logEntries().some((e) => e.level === 'error' && e.msg.includes('"Night Drive" not removed from the set — its work could not be kept in the song library') && e.msg.includes(join(dir, 'song.json')))).toBe(true);

    locked.clear();
    useLibrary.setState({ scannedAt: 0 });
    expect(await removeSong(0)).toBe(true);
    expect(useApp.getState().songs).toHaveLength(0);
    expect(recordFor(id, sha)?.record.notes.map((n) => n.label)).toEqual(['Tonight']);
    expect(await folders()).toEqual(['Night Drive']);
  });

  it('SHOW CHECK names the file, why in plain words, and the songs of the set it holds back — SHOW FOLDER opens its folder', async () => {
    const sha = await audio('D:/night.wav', 'the night drive bytes');
    const dir = await libraryFolder('Night Drive', record(fileId(sha), sha));
    const freshSha = await audio('D:/new/fresh.wav', 'brand new bytes');
    songInSet(fileId(sha), sha);                                  // its record is the locked one
    songInSet(fileId(freshSha), freshSha, { name: 'Fresh' });     // nothing to do with it
    locks('readText', join(dir, 'song.json'));
    await libraryIndex(true);

    const c = { library: {} } as unknown as ShowCtx;
    await readLibrary(c);
    expect(c.library.unreadable).toEqual([{ path: join(dir, 'song.json'), dir, reason: LOCKED_REASON, root: false, songs: [fileId(sha)] }]);
    const def = SONGS_CHECKS.find((d) => d.id === 'library-unreadable')!;
    const ctx = { ...c, songs: { list: useApp.getState().songs.map((s, i) => ({ i, id: s.id, name: s.name })) } } as unknown as ShowCtx;
    expect(def.gate(ctx)).toBe(true);
    const f = def.run(ctx) as { severity: string; detail: string; subjects: { id: string }[]; fix: { act: string; args: { path: string } } };
    expect(f.severity).toBe('warning');
    expect(f.detail).toContain(`${join(dir, 'song.json')} — ${LOCKED_REASON}.`);
    expect(f.detail).toContain('Until it can be read, Night Drive gets no song folder');
    expect(f.subjects.map((s) => s.id)).toEqual([`file:${join(dir, 'song.json')}`, `song:${fileId(sha)}`]);
    expect(f.fix).toMatchObject({ act: 'reveal-folder', args: { path: dir } });
    expect(JSON.stringify(f)).not.toContain('EBUSY');   // the computer's own words stay in the LOG
  });

  it('a project open settles every song a song.json the library cannot read cannot be the record of: an unrelated locked file keeps no stored id', async () => {
    const { show, hId, shaB, keptDir, alt } = await keptShow();
    const other = await libraryFolder('Other Song', record(fileId(OTHER), OTHER, { title: 'Other Song' }));
    locks('readText', join(other, 'song.json'));
    expect(await openProjectPath(show)).toBe(true);
    await settle();
    expect(useApp.getState().songs.map((s) => s.id)).toEqual([hId, alt]);
    expect(recordFor(alt, shaB)?.dir).toBe(keptDir);
    expect(warned('keeps its stored id')).toBe(false);
  });

  it('…and the song it may be keeps its stored id, the LOG names the file — no second folder for it meanwhile; the next open, the file readable, re-keys it', async () => {
    const { show, hId, shaB, oldId, keptDir, alt } = await keptShow();
    const locked = locks('readText', join(keptDir, 'song.json'));
    expect(await openProjectPath(show)).toBe(true);
    await settle();
    expect(useApp.getState().songs.map((s) => s.id)).toEqual([hId, oldId]);
    expect(logEntries().some((e) => e.level === 'warn' && e.msg.includes(`"Kept" keeps its stored id ${oldId}`) && e.msg.includes(join(keptDir, 'song.json')))).toBe(true);
    expect(await writeSongRecord(oldId)).toBeNull();
    expect(await folders()).toEqual(['Holder', 'Kept']);

    locked.clear();
    useLibrary.setState({ scannedAt: 0 });
    expect(await openProjectPath(show)).toBe(true);
    await settle();
    expect(useApp.getState().songs.map((s) => s.id)).toEqual([hId, alt]);
    expect(recordFor(alt, shaB)?.dir).toBe(keptDir);
    expect(await folders()).toEqual(['Holder', 'Kept']);
  });
});

describe('10. what the review of the fixes found', () => {
  it('[a re-key at open whose write fails] the song keeps its stored id this session — its own folder, AS capture and ESSENTIA file — never a second folder; the next open re-keys it', async () => {
    const { show, hId, shaB, holderDir, oldId, keptDir, alt } = await keptShow();
    const locked = locks('writeText', join(keptDir, 'song.json'));   // a sync upload, a virus scan, a read-only song.json
    expect(await openProjectPath(show)).toBe(true);
    await settle();
    expect(useApp.getState().songs.map((s) => s.id)).toEqual([hId, oldId]);
    expect(warned(`"Kept" keeps its stored id ${oldId} this time`)).toBe(true);
    expect(recordFor(oldId, shaB)?.dir).toBe(keptDir);
    expect(captureFilePath(oldId)).toBe(join(keptDir, 'AudioSlice/capture.json'));
    expect((await ensureLaneCaptureLoaded(oldId))?.events).toHaveLength(2);
    expect((await ensureEssSong(oldId, true))?.file.bpm).toBe(128);
    expect(await folders()).toEqual(['Holder', 'Kept']);
    expect(useProject.getState().dirty).toBe(false);

    locked.clear();
    expect(await openProjectPath(show)).toBe(true);   // nothing was saved: the .struk still names the old id
    await settle();
    expect(useApp.getState().songs.map((s) => s.id)).toEqual([hId, alt]);
    expect(recordFor(alt, shaB)?.dir).toBe(keptDir);
    expect((await ensureLaneCaptureLoaded(alt))?.events).toHaveLength(2);
    expect(await folders()).toEqual(['Holder', 'Kept']);
    expect(await whose(holderDir)).toMatchObject({ id: hId, notes: ['Holder work'] });
  });

  it('[a re-key at open the library refuses] — its own look finds a song.json it cannot read that may be its record — the song keeps its stored id too', async () => {
    const { show, hId, shaB, oldId, keptDir } = await keptShow();
    // the record's title is not the show's: only the re-key, which goes by the record, matches the locked folder
    await writeJson(join(keptDir, 'song.json'), record(oldId, shaB, { title: 'Kept Live', notes: [note('Kept')], audio: { path: 'D:/b/holder.wav', name: 'holder.wav' } }));
    const live = await libraryFolder('Kept Live', record(fileId(OTHER), OTHER, { title: 'Kept Live' }));
    locks('readText', join(live, 'song.json'));
    expect(await openProjectPath(show)).toBe(true);
    await settle();
    expect(useApp.getState().songs.map((s) => s.id)).toEqual([hId, oldId]);
    expect(recordFor(oldId, shaB)?.dir).toBe(keptDir);
    expect(warned(`"Kept" keeps its stored id ${oldId} this time`)).toBe(true);
    expect((await folders()).filter((f) => f.startsWith('Kept'))).toEqual(['Kept', 'Kept Live']);
  });

  it('[the same for a legacy id] it keeps it, its cached analysis is used — no ANALYZING, no "Night Drive (xxxxxx)", the show not marked unsaved', async () => {
    const show = await createProject('Night show');
    const path = 'D:/night.wav';
    const sha = await audio(path, 'the night drive bytes');
    const dir = await libraryFolder('Night Drive', record('song_1_lx3', sha, { audio: { path, name: 'night.wav' } }), { capture: 2 });
    songInSet('song_1_lx3', sha, { source: path, missing: false });
    expect(await saveProject()).toBe(true);
    await settle();
    useLibrary.setState({ scannedAt: 0 });
    const locked = locks('writeText', join(dir, 'song.json'));
    analysed = 0;

    expect(await openProjectPath(show.path!)).toBe(true);
    await settle();
    expect(useApp.getState().songs.map((s) => s.id)).toEqual(['song_1_lx3']);
    expect(analysed).toBe(0);
    expect(songDataFor('song_1_lx3').analysis?.bpm).toBe(96);   // its folder's analysis.json
    expect(captureFilePath('song_1_lx3')).toBe(join(dir, 'AudioSlice/capture.json'));
    expect(await folders()).toEqual(['Night Drive']);
    expect(useProject.getState().dirty).toBe(false);

    locked.clear();
    expect(await openProjectPath(show.path!)).toBe(true);
    await settle();
    expect(useApp.getState().songs.map((s) => s.id)).toEqual([fileId(sha)]);
    expect(recordFor(fileId(sha), sha)?.dir).toBe(dir);
    expect(analysed).toBe(0);
    expect(await folders()).toEqual(['Night Drive']);
  });

  it('[twin folders of a leftover] opens with no save between land on one id and one folder — the copy is re-keyed with it; an open that cannot read a file the song may be stays on it', async () => {
    const show = await createProject('One song');
    const pathB = 'D:/b/kept.wav';
    const shaB = await audio(pathB, 'the kept bytes');
    const oldId = fileId('a'.repeat(64));
    const rec = record(oldId, shaB, { title: 'Kept', notes: [note('Kept')], audio: { path: pathB, name: 'kept.wav' } });
    const keptDir = await libraryFolder('Kept', rec, { capture: 2 });
    const copyDir = await libraryFolder('Kept - Copy', rec, { capture: 4 });
    songInSet(oldId, shaB, { name: 'Kept', source: pathB, missing: false });
    expect(await saveProject()).toBe(true);
    await settle();
    useLibrary.setState({ scannedAt: 0 });
    const alt = alternateId(shaB, new Set(), oldId);
    const check = async () => {
      expect(await openProjectPath(show.path!)).toBe(true);
      await settle();
      expect(useApp.getState().songs.map((s) => s.id)).toEqual([alt]);
      expect(recordFor(alt, shaB)?.dir).toBe(keptDir);
      expect(recordFor(oldId, shaB)).toBeNull();
      expect((await ensureLaneCaptureLoaded(alt))?.events).toHaveLength(2);   // the folder used, not the copy's 4
      expect((await folders()).filter((f) => f.startsWith('Kept') && f !== 'Kept (old)')).toEqual(['Kept', 'Kept - Copy']);
    };
    await check();
    expect((await whose(copyDir)).id).toBe(alt);   // a copy of the same record still
    await check();
    // a song.json that cannot be read, in a folder named like the song's: it cannot move — and takes the id its record has
    const old = await libraryFolder('Kept (old)', record(fileId(OTHER), OTHER, { title: 'Kept (old)' }));
    locks('readText', join(old, 'song.json'));
    useLibrary.setState({ scannedAt: 0 });
    await check();
    expect(unreadableRecords().map((u) => u.recordPath)).toEqual([join(old, 'song.json')]);
    expect(warned('keeps its stored id')).toBe(false);   // nothing to write: the record it re-keyed is there
  });

  it('[twin folders, the folder used cannot be written] the copy re-keyed first is put back: both still hold the record under the id the song keeps', async () => {
    const show = await createProject('One song');
    const pathB = 'D:/b/kept.wav';
    const shaB = await audio(pathB, 'the kept bytes');
    const oldId = fileId('a'.repeat(64));
    const rec = record(oldId, shaB, { title: 'Kept', notes: [note('Kept')], audio: { path: pathB, name: 'kept.wav' } });
    const keptDir = await libraryFolder('Kept', rec, { capture: 2 });
    const copyDir = await libraryFolder('Kept - Copy', rec, { capture: 4 });
    songInSet(oldId, shaB, { name: 'Kept', source: pathB, missing: false });
    expect(await saveProject()).toBe(true);
    await settle();
    useLibrary.setState({ scannedAt: 0 });
    const locked = locks('writeText', join(keptDir, 'song.json'));
    expect(await openProjectPath(show.path!)).toBe(true);
    await settle();
    expect(useApp.getState().songs.map((s) => s.id)).toEqual([oldId]);
    expect((await whose(keptDir)).id).toBe(oldId);
    expect((await whose(copyDir)).id).toBe(oldId);
    expect(recordFor(oldId, shaB)?.dir).toBe(keptDir);
    locked.clear();
    expect(await openProjectPath(show.path!)).toBe(true);
    await settle();
    const alt = alternateId(shaB, new Set(), oldId);
    expect(useApp.getState().songs.map((s) => s.id)).toEqual([alt]);
    expect([(await whose(keptDir)).id, (await whose(copyDir)).id]).toEqual([alt, alt]);
  });

  it('[an id that depended on the set] a show without the holder gives the kept song its own alternate, never the file id — the holder\'s show then gives the holder nothing of the kept song\'s folder', async () => {
    const pathB = 'D:/b/holder.wav';
    const shaB = await audio(pathB, 'the holder bytes');
    const hId = fileId(shaB);
    const oldId = fileId('a'.repeat(64));
    const keptDir = await libraryFolder('Kept', record(oldId, shaB, { title: 'Kept', notes: [note('Kept')], audio: { path: pathB, name: 'holder.wav' } }), { capture: 2 });
    // S1: the holder (its library folder is gone) and the kept song, as an older build saved them
    const s1 = await createProject('Holder show');
    songInSet(hId, shaB, { name: 'Holder', source: pathB, label: 'Holder work', missing: false });
    songInSet(oldId, shaB, { name: 'Kept', source: pathB, missing: false });
    expect(await saveProject()).toBe(true);
    await settle();
    // S3: a copy of the show with the kept song alone
    const s3 = await createProject('Kept show');
    songInSet(oldId, shaB, { name: 'Kept', source: pathB, missing: false });
    expect(await saveProject()).toBe(true);
    await settle();
    useLibrary.setState({ scannedAt: 0 });

    expect(await openProjectPath(s3.path!)).toBe(true);
    await settle();
    const alt = alternateId(shaB, new Set(), oldId);
    expect(useApp.getState().songs.map((s) => s.id)).toEqual([alt]);
    expect(recordFor(hId, shaB)).toBeNull();

    expect(await openProjectPath(s1.path!)).toBe(true);
    await settle();
    expect(useApp.getState().songs.map((s) => s.id)).toEqual([hId, alt]);
    expect(recordFor(alt, shaB)?.dir).toBe(keptDir);
    expect(recordFor(hId, shaB)?.dir).not.toBe(keptDir);
    expect((await ensureLaneCaptureLoaded(alt))?.events).toHaveLength(2);
    expect((await whose(keptDir)).notes).toEqual(['Kept']);   // the holder's work never written over the kept song's
    expect((await folders()).filter((f) => f.startsWith('Kept'))).toEqual(['Kept']);
  });

  it('[two adds of one file at once] it lands in the set once, with one folder — from the drawer twice, or the import queue and an add', async () => {
    const path = 'D:/x/night.wav';
    const sha = await audio(path, 'the night drive bytes');
    const fp = { sha256: sha, size: 22, durationSec: 60 };
    const [a, b] = await Promise.all([addAndAnalyze('night', fakeBuffer(60), path, fp), addAndAnalyze('Night Drive', fakeBuffer(60), path, fp)]);
    await settle();
    expect([a, b]).toEqual([0, 0]);
    expect(useApp.getState().songs.map((s) => s.id)).toEqual([fileId(sha)]);
    expect(await folders()).toEqual(['night']);

    const path2 = 'D:/y/day.wav';
    const sha2 = await audio(path2, 'the day bytes');
    const fp2 = { sha256: sha2, size: 13, durationSec: 60 };
    await Promise.all([
      queueImports([{ name: 'day', path: path2 }], { load: async () => ({ buffer: fakeBuffer(60), fp: fp2, source: path2 }), analyze: async () => fakeAnalysis(), activate: async () => undefined }),
      addAndAnalyze('day', fakeBuffer(60), path2, fp2),
    ]);
    await settle();
    expect(useApp.getState().songs.filter((s) => s.fingerprint?.sha256 === sha2)).toHaveLength(1);
    expect(await folders()).toEqual(['day', 'night']);
  });

  it('[the open\'s re-key] an earlier build\'s song.json.bak — the only copy of a record of other audio it replaced — is never written over', async () => {
    const { show, shaB, oldId, keptDir, alt } = await keptShow();
    const earlier = JSON.stringify(record(oldId, 'a'.repeat(64), { title: 'Kept', notes: [note('A work only here')] }));
    await fs().writeText(join(keptDir, 'song.json.bak'), earlier);
    expect(await openProjectPath(show)).toBe(true);
    await settle();
    expect(recordFor(alt, shaB)?.dir).toBe(keptDir);
    expect(await fs().readText(join(keptDir, 'song.json.bak'))).toBe(earlier);
  });

  it('[a record read late] a song added while its own song.json could not be read: once it reads, the two are merged and the record as it was kept as song.json.bak — never written over unread', async () => {
    const pathX = 'D:/x/night.wav';
    const shaX = await audio(pathX, 'the night drive bytes');
    const id = fileId(shaX);
    const dir = await libraryFolder('Night Drive', record(id, shaX, { notes: [note('Other show')], cues: [{ id: 'c1', t: 4, name: 'DROP', dept: 'LX', notes: '' }], audio: { path: pathX, name: 'night.wav' } }));
    const before = await fs().readText(join(dir, 'song.json'));
    const locked = locks('readText', join(dir, 'song.json'));
    await libraryIndex(true);

    expect(await addAndAnalyze('night', fakeBuffer(60), pathX, { sha256: shaX, size: 22, durationSec: 60 })).toBe(0);
    await settle();
    expect(songDataFor(id).cues).toEqual([]);   // nothing could be restored
    expect(warned(`"night" · nothing restored from the song library — a song.json in the song library that cannot be read may be its record — ${join(dir, 'song.json')}`)).toBe(true);
    expect(await folders()).toEqual(['Night Drive']);   // and no second folder meanwhile

    locked.clear();
    useLibrary.setState({ scannedAt: 0 });
    expect((await writeSongRecord(id))?.dir).toBe(dir);
    expect((await readJson<SongRecord>(join(dir, 'song.json')))?.cues.map((c) => c.name)).toEqual(['DROP']);   // the record's work is back…
    expect(songDataFor(id).cues.map((c) => c.name)).toEqual(['DROP']);   // …in the song too
    expect(await fs().readText(join(dir, 'song.json.bak'))).toBe(before);   // and the record as it was is kept
    expect(logEntries().some((e) => e.msg.includes('could not be read when the song was added — now merged'))).toBe(true);
    // merged once: the next write is an ordinary one
    expect((await writeSongRecord(id))?.dir).toBe(dir);
    expect(await fs().readText(join(dir, 'song.json.bak'))).toBe(before);
  });

  it('[a record read late] into the active song: the panels show the merged work and go on editing it [0.64.0]', async () => {
    const pathX = 'D:/x/night.wav';
    const shaX = await audio(pathX, 'the night drive bytes');
    const id = fileId(shaX);
    const dir = await libraryFolder('Night Drive', record(id, shaX, { notes: [], cues: [{ id: 'c1', t: 4, name: 'DROP', dept: 'LX', notes: '' }], tempoMap: [{ start: 0, bpm: 97 }], audio: { path: pathX, name: 'night.wav' } }));
    const locked = locks('readText', join(dir, 'song.json'));
    await libraryIndex(true);
    expect(await addAndAnalyze('night', fakeBuffer(60), pathX, { sha256: shaX, size: 22, durationSec: 60 })).toBe(0);
    await settle();
    expect(E.songId).toBe(id);
    expect(E.cues).toEqual([]);
    locked.clear();
    useLibrary.setState({ scannedAt: 0 });
    await writeSongRecord(id);
    const d = songDataFor(id);
    expect(E.cues.map((c) => c.name)).toEqual(['DROP']);
    expect(E.A!.tempoMap).toEqual([{ start: 0, bpm: 97 }]);
    expect([E.cues === d.cues, E.notes === d.notes, E.kfTracks === d.kfTracks, E.paramGroups === d.paramGroups, E.kfGroups === d.kfGroups]).toEqual([true, true, true, true, true]);
  });

  it('[another show opened while the library is scanned] the closed show\'s restore leaves the next show\'s song alone [0.64.0]', async () => {
    const pathX = 'D:/x/night.wav';
    const shaX = await audio(pathX, 'the night drive bytes');
    const id = fileId(shaX);
    await libraryFolder('Night Drive', record(id, shaX, { notes: [note('In the library')], audio: { path: pathX, name: 'night.wav' } }));
    songInSet(id, shaX, { name: 'night', source: pathX, label: 'Closed show', missing: false });
    useLibrary.setState({ entries: [], scannedAt: 0 });
    const restoring = restoreFromLibrary(id);
    noteWorkspaceReset();                                    // project.ts resetWorkspace, and the next show's own song in place
    allSongData().clear();
    useApp.setState({ songs: [] });
    songInSet(id, shaX, { name: 'night', source: pathX, label: 'Next show work', missing: false });
    expect(await restoring).toBeNull();
    expect(songDataFor(id).notes.map((n) => n.label)).toEqual(['Next show work']);
  });

  it('[a record read late] the note leaves with the show that added the song: the next show\'s song of that audio is never merged with the record mid-show', async () => {
    const pathX = 'D:/x/night.wav';
    const shaX = await audio(pathX, 'the night drive bytes');
    const id = fileId(shaX);
    const dir = await libraryFolder('Night Drive', record(id, shaX, { notes: [note('Other show')], cues: [{ id: 'c1', t: 4, name: 'DROP', dept: 'LX', notes: '' }], audio: { path: pathX, name: 'night.wav' } }));
    const locked = locks('readText', join(dir, 'song.json'));
    await libraryIndex(true);
    expect(await addAndAnalyze('night', fakeBuffer(60), pathX, { sha256: shaX, size: 22, durationSec: 60 })).toBe(0);
    await settle();

    // another show opens (a new one here: the same resetWorkspace) with its own song of that audio and its own work
    expect((await createProject('Next show')).ok).toBe(true);
    songInSet(id, shaX, { name: 'night', source: pathX, label: 'Next show work', missing: false });
    locked.clear();
    useLibrary.setState({ scannedAt: 0 });
    expect((await writeSongRecord(id))?.dir).toBe(dir);
    expect(songDataFor(id).cues).toEqual([]);
    expect(songDataFor(id).notes.map((n) => n.label)).toEqual(['Next show work']);
    expect(logEntries().some((e) => e.msg.includes('now merged'))).toBe(false);
    expect(await folders()).toEqual(['Night Drive']);
  });

  it('[a file whose own song.json cannot be read] while a song of other audio holds its id: refused, the file named — never added under another id beside it', async () => {
    const pathX = 'D:/x/night.wav', pathY = 'D:/y/daybreak.wav';
    const shaX = await audio(pathX, 'the night drive bytes');
    const shaY = await audio(pathY, 'the daybreak bytes');
    const xDir = await libraryFolder('Night Drive', record(fileId(shaX), shaX, { audio: { path: pathX, name: 'night.wav' } }));
    await libraryFolder('Daybreak', record(fileId(shaX), shaY, { title: 'Daybreak', audio: { path: pathY, name: 'daybreak.wav' } }));
    locks('readText', join(xDir, 'song.json'));
    await libraryIndex(true);
    // Daybreak under X's file id: an open that could not re-key it kept it
    songInSet(fileId(shaX), shaY, { name: 'Daybreak', source: pathY, label: 'Daybreak work' });

    expect(await addAndAnalyze('night', fakeBuffer(60), pathX, { sha256: shaX, size: 22, durationSec: 60 })).toBe(-1);
    expect(logEntries().some((e) => e.level === 'error' && e.msg.includes('"night" not added') && e.msg.includes('"Daybreak"') && e.msg.includes(join(xDir, 'song.json')))).toBe(true);
    expect(useApp.getState().songs).toHaveLength(1);
    expect(await folders()).toEqual(['Daybreak', 'Night Drive']);
  });

  it('[a stale scan] one that read a folder before a relink retired it never puts it back: the cache stamp that finishes after writes no song.json there', async () => {
    const path = 'D:/remaster/night.wav';
    const sha = await audio(path, 'the remaster bytes');
    const into = await libraryFolder('Night Drive (remaster)', record(fileId(sha), sha, { title: 'Night Drive (remaster)' }));
    const oldSha = await audio('D:/night.wav', 'the night drive bytes');
    const oldDir = await libraryFolder('Night Drive', record(fileId(oldSha), oldSha));
    songInSet(fileId(oldSha), oldSha, { source: 'D:/night.wav', missing: false });
    await libraryIndex(true);
    // the activation's audio cache: its file takes seconds
    let releaseCache!: () => void;
    const cacheGate = new Promise<void>((r) => { releaseCache = r; });
    host.answer = async (name, args) => { if (name === 'cacheSongAudio' && String(args[1]).startsWith(`${oldDir}/`)) { await cacheGate; return { ok: true, bytes: 1 }; } return undefined; };
    const cached = writeAudioCache(fileId(oldSha));
    await settle();
    // a scan begins while the relink merges (+ FROM LIBRARY opened then): it reads Night Drive, then waits until the old folder is retired
    let releaseScan!: () => void;
    const scanGate = new Promise<void>((r) => { releaseScan = r; });
    const s = store();
    const write = s.writeText.bind(s);
    const read = s.readText.bind(s);
    let scan: Promise<unknown> | null = null;
    let stall = false;
    vi.spyOn(s, 'writeText').mockImplementation(async (p, text, backup) => { if (!scan && p === join(into, 'song.json')) { stall = true; scan = libraryIndex(true); await settle(); } return write(p, text, backup); });
    vi.spyOn(s, 'readText').mockImplementation(async (p) => { if (stall && p === join(into, 'song.json')) { stall = false; await scanGate; } return read(p); });

    const r = relinkSong(0, path);
    for (let k = 0; k < 50 && !(await exists(join(oldDir, RELINKED_RECORD_FILE))); k++) await settle();
    expect(await exists(join(oldDir, RELINKED_RECORD_FILE))).toBe(true);   // merged, the old folder retired — the scan still under way
    releaseScan();
    await scan;
    expect(await r).toBe(true);
    await settle();
    releaseCache();
    expect(await cached).toBe(false);
    expect(await exists(join(oldDir, 'song.json'))).toBe(false);
    expect(recordFor(fileId(oldSha), oldSha)).toBeNull();
    await libraryIndex(true);
    expect(recordFor(fileId(oldSha), oldSha)).toBeNull();   // nor listed by the next read: FROM LIBRARY never offers the old identity again
  });

  it('[the closed show\'s AS capture] it is saved into its own folder and leaves memory — never the capture of the next show\'s song that takes its id', async () => {
    const { show: next, oldId, keptDir, alt } = await keptShow();
    // the show open now: the old cut A itself, its capture (5 hits) read, one more recorded since
    await createProject('Old cut show');
    const shaA = 'a'.repeat(64);
    const oldCutDir = await libraryFolder('Old Cut', record(oldId, shaA, { title: 'Old Cut' }), { capture: 5 });
    songInSet(oldId, shaA, { name: 'Old Cut' });
    await libraryIndex(true);
    const cap = (await ensureLaneCaptureLoaded(oldId))!;
    expect(cap.events).toHaveLength(5);
    cap.events.push({ t: 50, key: 'kick.onset', v: 1 });
    cap.lastWall = performance.now();

    expect(await openProjectPath(next)).toBe(true);
    await settle();
    expect(await capturedIn(oldCutDir)).toBe(6);   // what was recorded went into its own folder before the show closed
    expect(useApp.getState().songs.map((s) => s.id)).toContain(alt);
    expect((await ensureLaneCaptureLoaded(alt))?.events).toHaveLength(2);
    expect(useLaneCapture.getState().captures[alt]?.file).toBe(join(keptDir, 'AudioSlice/capture.json'));
    expect(await saveLaneCapture(alt)).toBe(true);
    expect(await capturedIn(keptDir)).toBe(2);
    expect(await exists(join(keptDir, 'AudioSlice/capture.json.bak'))).toBe(false);
  });

  it('[the closed show\'s AS capture] one that cannot be saved — its song has no folder — leaves with the show and the LOG says so, never "kept for this session"', async () => {
    await createProject('First show');
    const sha = 'c'.repeat(64);
    const id = fileId(sha);
    songInSet(id, sha, { name: 'No Folder Yet' });
    // a song.json named for it that cannot be read: no folder is made for it, so its capture has nowhere to go
    const blocked = await libraryFolder('No Folder Yet', record(fileId(OTHER), OTHER, { title: 'No Folder Yet' }));
    locks('readText', join(blocked, 'song.json'));
    await libraryIndex(true);
    const cap = capture(id, 3);
    cap.lastWall = performance.now();
    useLaneCapture.setState({ captures: { [id]: cap } });

    expect((await createProject('Second show')).ok).toBe(true);
    expect(useLaneCapture.getState().captures[id]).toBeUndefined();
    expect(warned(`AS capture not kept — 3 events recorded on ${id} could not be saved`)).toBe(true);
    expect(await folders()).toEqual(['No Folder Yet']);
  });
});

describe('11. a show\'s copy of the lyrics never puts old timing back over the library\'s [0.48.2]', () => {
  const lyr = (starts: number[], over: Partial<Lyrics> = {}): Lyrics => ({
    v: 1, lang: 'en', engine: 'faster-whisper 1.2.1', model: 'large-v3', createdAt: '2026-09-08T03:02:13Z', source: { stem: 'vocals', path: 'v.wav', sha256: '' },
    lines: [{ s: starts[0], e: starts[1] + 0.4, text: 'Rags to', words: [{ w: 'Rags', s: starts[0], e: starts[1] }, { w: 'to', s: starts[1], e: starts[1] + 0.4 }] }], ...over,
  });

  it('FATHOM, 2026-10-28: TIME TO VOICE in the library, then a show saved before it opens — the newer lyrics stay, in the show and in song.json', async () => {
    const show = await createProject('Mara Vell_Northline Tour');
    const path = 'D:/fathom.wav';
    const sha = await audio(path, 'the fathom bytes');
    const id = fileId(sha);
    const old = lyr([2.35, 2.77]);                                        // whisper's timing, as the show was saved with it
    const dir = await libraryFolder('FATHOM', record(id, sha, { title: 'FATHOM', lyrics: old, audio: { path, name: 'fathom.wav' } }));
    songInSet(id, sha, { name: 'FATHOM', source: path, missing: false });
    songDataFor(id).lyrics = old;
    expect(await saveProject()).toBe(true);
    await settle();
    // TIME TO VOICE through another show (or a model over MCP): the song library's record gets the timing to the voice
    const rec = (await readJson<SongRecord>(join(dir, 'song.json')))!;
    await writeJson(join(dir, 'song.json'), { ...rec, lyrics: lyr([2.41, 2.79], { aligned: { matched: 0, total: 2, timed: 2 } }) });
    useLibrary.setState({ scannedAt: 0 });

    expect(await openProjectPath(show.path!)).toBe(true);                // FATHOM is the show's active song: activating it writes its record
    await settle();
    expect(songDataFor(id).lyrics?.lines[0].words[0].s).toBe(2.41);
    expect((await readJson<SongRecord>(join(dir, 'song.json')))?.lyrics?.lines[0].words[0].s).toBe(2.41);   // before 0.48.2: 2.35 again
    expect(logEntries().some((e) => e.msg.includes('"FATHOM"\'s lyrics from the song library, newer than the show\'s copy'))).toBe(true);
    expect(useProject.getState().dirty).toBe(true);                     // not in the file yet: the show says so
    // saved now, the show holds them too
    expect(await saveProject()).toBe(true);
    const saved = await readJson<{ strukture: { songs: { lyrics?: Lyrics }[] } }>(show.path!);
    expect(saved?.strukture.songs[0].lyrics?.lines[0].words[0].s).toBe(2.41);
  });

  it('FORGET in a show stays: another show putting its copy into the song library does not bring the lyrics back', async () => {
    const show = await createProject('Show A');
    const path = 'D:/forget.wav';
    const sha = await audio(path, 'the forget bytes');
    const id = fileId(sha);
    const dir = await libraryFolder('Forget', record(id, sha, { title: 'Forget', lyrics: lyr([1, 2]), audio: { path, name: 'forget.wav' } }));
    songInSet(id, sha, { name: 'Forget', source: path, missing: false });
    const { setLyrics } = await import('./lyrics');
    await setLyrics(id, undefined);                                     // LYRICS › FORGET
    expect(await saveProject()).toBe(true);
    await settle();
    // show B, which still has them, is opened and its song clicked: its copy goes into song.json (unstamped, as before 0.48.2)
    const rec = (await readJson<SongRecord>(join(dir, 'song.json')))!;
    await writeJson(join(dir, 'song.json'), { ...rec, lyrics: lyr([1, 2]) });
    useLibrary.setState({ scannedAt: 0 });
    expect(await openProjectPath(show.path!)).toBe(true);
    await settle();
    expect(songDataFor(id).lyrics).toBeUndefined();
    expect(useProject.getState().dirty).toBe(false);
  });
});

describe('12. a plugin that opts out of AS capture [0.51.0]', () => {
  it('SHOTZ-shaped state lanes sent while ● AS CAPTURE is armed never replace AudioSlice\'s capture or its file', async () => {
    const sha = await audio('D:/night.wav', 'the night drive bytes');
    const id = fileId(sha);
    const dir = await libraryFolder('Night Drive', record(id, sha), { capture: 3 });
    songInSet(id, sha);
    setActiveSong(id);
    await libraryIndex(true);
    expect((await ensureLaneCaptureLoaded(id))?.events.length).toBe(3);   // AudioSlice's take, read from the song's folder
    resetAnalyzers();
    registerAnalyzer({ id: 'audioslice', slug: 'as', name: 'AudioSlice', enabled: () => true, status: () => ({ text: '', fg: '' }), lanes: () => [{ key: 'kick.onset', name: 'kick hit', color: '#f00', kind: 'hit', addr: '/audioslice/kick/onset' }] });
    registerAnalyzer({
      id: 'shotz', slug: 'shotz', name: 'SHOTZ', enabled: () => true, status: () => ({ text: '', fg: '' }), capture: false,
      lanes: () => [{ key: 'cut', name: 'cut', color: '#fff', kind: 'hit', addr: '/shotz/status/cut' }, { key: 'cam3', name: 'CAM 3', color: '#fff', kind: 'level', addr: '/shotz/status/cam/3' }],
    });
    armLaneCapture(true);
    useTransport.setState({ playing: true });
    try {
      injectOscIn([{ address: '/shotz/status/cut', args: [3, 412, '12', 63.25, 4242] }, { address: '/shotz/status/cam/3', args: [1] }]);
      injectOscIn([{ address: '/audioslice/kick/onset', args: [0.9] }, { address: '/shotz/status/cut', args: [4, 413, '13', 64.5, 4242] }]);
      injectOscIn([{ address: '/shotz/status/cam/3', args: [0] }, { address: '/audioslice/kick/onset', args: [0.8] }]);
    } finally {
      useTransport.setState({ playing: false });
      armLaneCapture(false);   // stopping writes the song's capture file
      resetAnalyzers();
    }
    await settle();
    const file = JSON.parse(await fs().readText(join(dir, 'AudioSlice/capture.json')));
    expect(file.pluginId).toBe('audioslice');
    expect(file.events.length).toBe(3 + 2);   // the file's three hits and the two AudioSlice hits, no SHOTZ row
    expect(file.events.every((e: unknown[]) => e[1] === 'kick.onset')).toBe(true);
    expect(useLaneCapture.getState().captures[id]?.pluginId).toBe('audioslice');
    expect(await exists(join(dir, 'AudioSlice/capture.json.bak'))).toBe(false);
  });
});
