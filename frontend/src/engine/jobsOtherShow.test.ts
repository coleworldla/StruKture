/**
 * Stems and lyrics take minutes, and the show may be another one when they are ready [0.64.0]: they go into the song's
 * library record — by its id and its audio — where its own show finds them when it opens again. The show open by then is
 * neither changed nor marked unsaved, unless it holds the same song: then they are that song's too.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Analysis } from './analysis';

const host = vi.hoisted(() => ({ stems: { state: 'running' } as Record<string, unknown>, text: { state: 'running' } as Record<string, unknown>, jobs: 0, options: {} as Record<string, unknown> }));
vi.mock('@/bridge/juce', async (orig) => ({
  ...await orig<typeof import('@/bridge/juce')>(),
  isNative: () => true,
  invoke: async (name: string, args: unknown[] = []) => {
    if (name === 'registerAudioFile') return { ok: true, url: String(args[0]) };
    if (name === 'startTimedTranscript') host.options = args[1] as Record<string, unknown>;
    if (name === 'startStemSeparation' || name === 'startTimedTranscript') return { jobId: `job_${++host.jobs}` };
    if (name === 'getStemSeparationStatus') return host.stems;
    if (name === 'getTimedTranscriptStatus') return host.text;
    return {};
  },
}));
const buffer = () => { const ch = new Float32Array(16); return { numberOfChannels: 1, length: 60 * 48000, sampleRate: 48000, duration: 60, getChannelData: () => ch } as unknown as AudioBuffer; };
const analysis = (): Analysis => {
  const c = new Float32Array(600).fill(0.5);
  return { dur: 60, sr: 48000, C: { full: c, low: c, bass: c, mid: c, high: c, pitch: c, energy: c, brightness: c, vocal: c, density: c }, pitchData: c, wpk: c, flux: c, bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 120 } as unknown as Analysis;
};
vi.mock('./clock', async (orig) => ({ ...await orig<typeof import('./clock')>(), decodeAudio: async () => buffer() }));
vi.mock('./analysis', async (orig) => ({ ...await orig<typeof import('./analysis')>(), analyzeBuffer: async () => analysis() }));

const { createStems } = await import('./jobs');
const { alignPastedLyrics, lyricsLanguage, setLyricsLanguage, transcribeLyrics, useLyrics } = await import('./lyrics');
const { createProject, openProjectPath, saveProject, useProject } = await import('./project');
const { activateSong, setWarmOnOpen } = await import('./songs');
const { allSongData, setActiveSong, songDataFor } = await import('./state');
const { recordFor, resetLibraryGateForTest, useLibrary, writeSongRecord } = await import('./libraryStore');
const { useStemEngine } = await import('./stemEngine');
const { useStems } = await import('./stems');
const { useSettings, defaultSettings } = await import('@/settings/settings');
const { useApp } = await import('@/store/app');
const { fs, setFileStore } = await import('@/persist/fs');
const { MemoryFileStore } = await import('@/persist/fsMemory');
const { usePrefs } = await import('@/persist/prefs');
const { clearLog, logEntries } = await import('@/log/log');

const SHA = 'a'.repeat(64), ID = `song_${SHA.slice(0, 12)}`, WAV = 'D:/audio/night.wav';
const FILES = { vocals: { path: 'D:/stems/vocals.wav' }, drums: { path: 'D:/stems/drums.wav' } };
const lines = (part: string) => logEntries().filter((e) => e.msg.includes(part));
const song = () => useApp.getState().songs.find((s) => s.id === ID);
const polls = (ms = 1500) => vi.advanceTimersByTimeAsync(ms);
/** the helper's answer once it is done */
const stemsReady = () => { host.stems = { state: 'complete', stemsDir: 'D:/stems', trackDir: 'D:/', result: { stems: Object.entries(FILES).map(([stem, f]) => ({ stem, path: f.path })), model: 'htdemucs', backend: 'Demucs' } }; };
async function textReady(words: string[]): Promise<void> {
  await fs().writeText('/jobs/t.json', JSON.stringify({ language: 'en', segments: words.map((w, i) => ({ start: 10 + i, end: 10.8 + i, text: w, avg_logprob: -0.1, no_speech_prob: 0, words: [{ word: w, start: 10 + i, end: 10.8 + i, probability: 0.99 }] })) }));
  host.text = { state: 'complete', result: { result: { transcriptPath: '/jobs/t.json' } } };
}
let first = '';

/** The song in the open show, decoded and analysed, its record written. */
async function addNight(): Promise<number> {
  const i = useApp.getState().addSong({ id: ID, name: 'Night Signal', dur: 60, bpm: 120, nEv: 0, source: WAV, fingerprint: { sha256: SHA, size: 5, durationSec: 60 } }, { activate: false });
  const d = songDataFor(ID);
  d.buffer = buffer(); d.analysis = analysis(); d.seeded = true;
  await activateSong(i);
  await writeSongRecord(ID);
  return i;
}

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  host.stems = { state: 'running' }; host.text = { state: 'running' };
  setFileStore(new MemoryFileStore());
  await fs().writeText(WAV, 'night');
  for (const f of Object.values(FILES)) await fs().writeText(f.path, 'stem');
  vi.stubGlobal('fetch', async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }));
  usePrefs.setState({ home: '/Users/test/Documents/StruKture', recent: [], lastProject: '' });
  useLibrary.setState({ entries: [], scannedAt: 0 });
  resetLibraryGateForTest();
  setWarmOnOpen(false);
  useSettings.getState().replace(defaultSettings());
  useStemEngine.setState({ state: 'ready', pythonPath: '/py', lyricsVersion: 'test', lyricsCuda: 0, lyricsModels: [{ name: 'faster-whisper-large-v3', path: '/models/large', sha256: 'a'.repeat(64) }] } as never);
  useLyrics.setState({ busy: false, message: '', progress: 0 });
  setActiveSong(null);
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0 });
  useProject.setState({ path: '', name: '', dirty: false, started: false, loading: false });
  const made = await createProject('Northline Tour');
  first = made.path!;
  await addNight();
  await saveProject();
  clearLog();
});
afterEach(() => { vi.useRealTimers(); });

/** Another show open, saved and unchanged. */
async function otherShow(): Promise<void> {
  expect((await createProject('Glass Harbor')).ok).toBe(true);
  expect(useProject.getState()).toMatchObject({ name: 'Glass Harbor', dirty: false });
}

describe('a separation that is running', () => {
  it('writes its progress to the LOG every 5 %, and every other message; the button has each percent', async () => {
    const job = createStems(0);
    const at = async (progress01: number, message: string) => { host.stems = { state: 'separating', progress01, message }; await polls(500); };
    await at(0.25, 'loading deformer-s');
    for (let p = 0; p <= 99; p++) await at(0.25 + p * 0.0063, `separating with DeFormer on the GPU: ${p}%`);
    expect(useStems.getState().job).toMatchObject({ pct: 87, message: 'separating with DeFormer on the GPU: 99%' });
    await at(0.88, 'writing the stems');
    expect(lines('separating with DeFormer on the GPU')).toHaveLength(13);
    expect(lines('loading deformer-s')).toHaveLength(1);
    expect(lines('writing the stems')).toHaveLength(1);
    stemsReady();
    await polls(); await job;
  });
});

describe('stems that are ready once another show is open', () => {
  it('are in the song library, and in their own show when it opens again; the open show stays as it was', async () => {
    const job = createStems(0);
    await polls();
    expect(song()?.jobs.stems).toBe('RUNNING…');
    await otherShow();
    stemsReady();
    await polls(); await job;
    expect(useProject.getState().dirty).toBe(false);
    expect(allSongData().has(ID)).toBe(false);                 // no data of a song the show does not hold
    expect(Object.keys(recordFor(ID, SHA)!.record.stems!.files)).toEqual(['vocals', 'drums']);
    expect(lines('"Night Signal" · no longer in the open show — the 2 separated stems are kept in its song library folder')).toHaveLength(1);
    expect(await openProjectPath(first)).toBe(true);
    expect(songDataFor(ID).stems?.files).toEqual(FILES);
    expect(useProject.getState().dirty).toBe(false);
    await writeSongRecord(ID);
    expect(recordFor(ID, SHA)!.record.stems?.files).toEqual(FILES);
  });

  it('are the open show\'s when it holds the same song', async () => {
    const job = createStems(0);
    await polls();
    await otherShow();
    await addNight();
    await saveProject();
    stemsReady();
    await polls(); await job;
    expect(songDataFor(ID).stems?.files).toMatchObject(FILES);
    expect(song()?.jobs.stems).toBe('DONE');
    expect(useProject.getState().dirty).toBe(true);
  });

  it('are not given to the song once it has other audio, and its row does not stay on RUNNING…', async () => {
    const job = createStems(0);
    await polls();
    // what a relink to another recording leaves (without the id's change)
    useApp.getState().updateSong(0, { fingerprint: { sha256: 'b'.repeat(64), size: 9, durationSec: 200 }, source: 'D:/audio/other.wav', dur: 200 });
    stemsReady();
    await polls(); await job;
    expect(songDataFor(ID).stems).toBeUndefined();
    expect(useApp.getState().songs[0].jobs.stems).toBe('—');
  });

  it('follow the song to the id a relink of the same audio gave it', async () => {
    const other = `song_${'c'.repeat(12)}`;
    const job = createStems(0);
    await polls();
    const { renameSongData } = await import('./state');
    renameSongData(ID, other);
    useApp.getState().updateSong(0, { id: other });
    stemsReady();
    await polls(); await job;
    expect(songDataFor(other).stems?.files).toMatchObject(FILES);
    expect(useApp.getState().songs[0].jobs.stems).toBe('DONE');
    expect(allSongData().has(ID)).toBe(false);
  });
});

describe('lyrics that are ready once another show is open', () => {
  beforeEach(() => { songDataFor(ID).stems = { jobId: 'j', dir: 'D:/stems', backend: 'Demucs', model: 'htdemucs', files: FILES, buffers: {}, curves: {} } as never; });

  it('are in the song library, and in their own show when it opens again; the open show stays as it was', async () => {
    const job = transcribeLyrics(0);
    await polls();
    await otherShow();
    await textReady(['hello', 'harbour']);
    await polls();
    expect(await job).toBe(true);
    expect(useProject.getState().dirty).toBe(false);
    expect(allSongData().has(ID)).toBe(false);
    expect(useLyrics.getState().busy).toBe(false);
    expect(recordFor(ID, SHA)!.record.lyrics!.lines.flatMap((l) => l.words.map((w) => w.w))).toEqual(['hello', 'harbour']);
    expect(lines('"Night Signal" · no longer in the open show — the lyrics are kept in its song library folder')).toHaveLength(1);
    expect(await openProjectPath(first)).toBe(true);
    expect(songDataFor(ID).lyrics!.lines).toHaveLength(2);
  });

  it('pasted words waiting for the transcript go the same way', async () => {
    const job = alignPastedLyrics(ID, 'hello harbour');
    await polls();
    await otherShow();
    await textReady(['hello', 'harbor']);
    await polls();
    expect(await job).toBe(true);
    expect(useProject.getState().dirty).toBe(false);
    expect(allSongData().has(ID)).toBe(false);
    expect(recordFor(ID, SHA)!.record.lyrics).toMatchObject({ pasted: 'hello harbour' });
  });

  it('are the open show\'s when it holds the same song', async () => {
    const job = transcribeLyrics(0);
    await polls();
    await otherShow();
    await addNight();
    await textReady(['hello', 'harbour']);
    await polls();
    expect(await job).toBe(true);
    expect(songDataFor(ID).lyrics!.lines).toHaveLength(2);
    expect(useProject.getState().dirty).toBe(true);
  });

  it('the language the user picked goes to the job and stays with the lyrics for a RE-SCAN', async () => {
    const scan = async () => { const job = transcribeLyrics(0); await polls(); await textReady(['bonjour', 'maman']); await polls(); expect(await job).toBe(true); };
    await scan();
    expect(host.options.language).toBe('');
    expect(songDataFor(ID).lyrics!.langSet).toBeUndefined();
    setLyricsLanguage(ID, 'fr');
    await scan();
    expect(host.options.language).toBe('fr');
    expect(songDataFor(ID).lyrics).toMatchObject({ lang: 'fr', langSet: 1 });
    useLyrics.setState({ langs: {} });                               // the app was closed and opened again
    expect(lyricsLanguage(ID)).toBe('fr');
    setLyricsLanguage(ID, '');                                       // back to auto
    await scan();
    expect(host.options.language).toBe('');
    expect(songDataFor(ID).lyrics!.langSet).toBeUndefined();
  });

  it('words timed to the voice after the show closed are kept with the same words only', async () => {
    useStemEngine.setState({ lyricsModels: [{ name: 'wav2vec2-asr-base-960h', path: '/models/aligner', sha256: 'b'.repeat(64) }] } as never);
    const { setLyrics, timeLyricsToVoice } = await import('./lyrics');
    const words = [{ w: 'hello', s: 10.4, e: 11 }];
    await setLyrics(ID, { v: 1, lang: 'en', engine: 'faster-whisper', model: 'large-v3', createdAt: '2026-09-08T00:00:00Z', source: { stem: 'vocals', path: FILES.vocals.path, sha256: '' }, lines: [{ s: 10.4, e: 11, text: 'hello', words }] });
    await writeSongRecord(ID);
    await saveProject();
    const job = timeLyricsToVoice(ID);
    await polls();
    await otherShow();
    await fs().writeText('/jobs/a.json', JSON.stringify({ words: [{ text: 'hello', startSec: 10, endSec: 10.9, confidence: 0.9, span: 0 }] }));
    host.text = { state: 'complete', result: { result: { alignedPath: '/jobs/a.json' } } };
    await polls();
    expect(await job).toBe(1);
    expect(recordFor(ID, SHA)!.record.lyrics!.lines[0].words[0].s).toBe(10);
    expect(allSongData().has(ID)).toBe(false);
    expect(useProject.getState().dirty).toBe(false);
    expect(await openProjectPath(first)).toBe(true);
    expect(songDataFor(ID).lyrics!.lines[0].words[0].s).toBe(10);
  });
});
