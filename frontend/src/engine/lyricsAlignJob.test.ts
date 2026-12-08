/**
 * [0.48.2] TIME TO VOICE and the host's helper job, as they really answer: the job service's states are queued, preparing,
 * running, processing, complete, failed and cancelled — never 'error'. Until 0.48.2 the result check failed every
 * alignment about 0.4 s after it completed, and a poll that missed that window waited 30 minutes with the lyrics busy.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ invoke: vi.fn(), status: [] as unknown[], files: new Map<string, string>() }));
vi.mock('@/bridge/juce', async (orig) => ({ ...(await orig<typeof import('@/bridge/juce')>()), isNative: () => true, invoke: native.invoke }));

import { acousticAlign, useLyrics, type Lyrics } from './lyrics';
import { lyricsVoiceTiming } from './lyricsTypes';
import { allSongData, songDataFor, type RealStems } from './state';
import { useStemEngine } from './stemEngine';
import { useApp } from '@/store/app';
import { fs, setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { logEntries } from '@/log/log';

const SONG = 'song_align';
const stems = (): RealStems => ({ jobId: 'sep', dir: '/stems', backend: 'demucs', model: 'htdemucs', files: { vocals: { path: '/stems/vocals.wav' } }, buffers: {}, curves: {} });
const fixture = (): Lyrics => ({
  v: 1, lang: 'en', engine: 'faster-whisper', model: 'large-v3', createdAt: '2026-09-08T00:00:00Z',
  source: { stem: 'vocals', path: '/stems/vocals.wav', sha256: '' },
  lines: [{ s: 10.43, e: 11.2, text: 'And with', words: [{ w: 'And', s: 10.43, e: 10.8 }, { w: 'with', s: 10.8, e: 11.2 }] }],
});

beforeEach(() => {
  vi.useFakeTimers();
  setFileStore(new MemoryFileStore());
  native.invoke.mockReset();
  native.invoke.mockImplementation(async (name: string) => {
    if (name === 'startTimedTranscript') return { jobId: 'timed_transcript_1' };
    if (name === 'getTimedTranscriptStatus') return native.status.length > 1 ? native.status.shift() : native.status[0];
    return undefined;
  });
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().addSong({ id: SONG, name: 'Align Me', dur: 30, bpm: 120, nEv: 0, source: '' });
  const d = songDataFor(SONG);
  d.stems = stems(); d.lyrics = fixture();
  useLyrics.setState({ busy: false, message: '', progress: 0 });
  useStemEngine.setState({ state: 'ready', lyricsVersion: 'test', lyricsCuda: 0, lyricsModels: [
    { name: 'faster-whisper-large-v3', path: '/models/large', sha256: 'a'.repeat(64) },
    { name: 'wav2vec2-asr-base-960h', path: '/models/aligner', sha256: 'b'.repeat(64) },
  ] });
});

async function run(): Promise<number | null> {
  const p = acousticAlign(SONG, songDataFor(SONG).lyrics!);
  await vi.advanceTimersByTimeAsync(5000);
  return p;
}

describe('TIME TO VOICE and its job', () => {
  it('a job that failed ends it at once with the job\'s own reason — not after 30 minutes with the lyrics busy', async () => {
    native.status = [{ state: 'failed', stage: 'worker', progress01: 1, message: 'Timed transcript failed', result: { error: { code: 'worker_exit_failed', message: 'the aligner model could not be loaded' } } }];
    expect(await run()).toBeNull();
    expect(useLyrics.getState()).toMatchObject({ busy: false, message: 'the aligner model could not be loaded' });
    expect(logEntries().at(-1)?.msg).toContain('aligner · the aligner model could not be loaded — keeping the timing the words had');
    expect(songDataFor(SONG).lyrics!.lines[0].words[0].s).toBe(10.43);
  });

  it('shows the job\'s progress (the service sends progress01), and a completed job stamps the lyrics timed to the voice, with the snaps', async () => {
    await fs().mkdir('/jobs/a');
    await fs().writeText('/jobs/a/aligned-words.json', JSON.stringify({ words: [
      { text: 'And', startSec: 10.0, endSec: 10.8, confidence: 0.9, span: 0, snapped: true },
      { text: 'with', startSec: 10.8, endSec: 11.2, confidence: 0.9, span: 0 },
    ] }));
    native.status = [
      { state: 'running', stage: 'aligning', progress01: 0.55, message: 'Aligned 1/2 passages' },
      { state: 'complete', stage: 'complete', progress01: 1, message: '2 words aligned', result: { result: { alignedPath: '/jobs/a/aligned-words.json' } } },
    ];
    const p = acousticAlign(SONG, songDataFor(SONG).lyrics!);
    await vi.advanceTimersByTimeAsync(600);
    expect(useLyrics.getState().progress).toBe(0.55);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await p).toBe(2);
    const l = songDataFor(SONG).lyrics!;
    expect([l.lines[0].s, l.lines[0].words[0].s]).toEqual([10, 10]);              // the line starts where the voice comes in
    expect(lyricsVoiceTiming(l)).toBe('timed');
    expect(l.voiceTimed?.snapped).toBe(1);
    expect(l.editedAt).toBeTruthy();
    expect(logEntries().some((e) => e.msg.includes('2 words timed to the voice (1 started where the voice comes in after a pause)'))).toBe(true);
  });
});
