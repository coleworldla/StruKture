import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LyricsExtras, LyricsPanel } from './Lyrics';
import { allSongData, setActiveSong, songDataFor, type RealStems } from '@/engine/state';
import { useLyrics, type Lyrics } from '@/engine/lyrics';
import { useStemEngine } from '@/engine/stemEngine';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';

const native = vi.hoisted(() => ({ invoke: vi.fn(), createStems: vi.fn() }));
vi.mock('@/bridge/juce', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/bridge/juce')>(),
  isNative: () => true,
  invoke: native.invoke,
}));
vi.mock('@/engine/jobs', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/engine/jobs')>(),
  createStems: native.createStems,
}));

let host: HTMLDivElement;
let root: Root;
const stems = (channel?: string): RealStems => ({
  jobId: 'separation', dir: '/stems', backend: 'demucs', model: 'htdemucs', channel,
  files: { vocals: { path: `/stems/${channel || 'stereo'}/vocals.wav` } }, buffers: {}, curves: {},
});
const fixture = (): Lyrics => ({
  v: 1, lang: 'en', engine: 'test', model: 'test', createdAt: '',
  source: { stem: 'vocals', path: '/stems/stereo/vocals.wav', sha256: '' },
  lines: [{ s: 1, e: 2, text: 'Stay', words: [{ w: 'Stay', s: 1, e: 2 }] }],
});

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  native.invoke.mockReset(); native.createStems.mockReset();
  // Stop at the native boundary: the test checks which input would be transcribed.
  native.invoke.mockResolvedValue({ error: 'test stopped before inference' });
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().addSong({ id: 'lyrics-rescan', name: 'Rescan', dur: 30, bpm: 120, nEv: 0, source: '', channel: 'left' });
  const d = songDataFor('lyrics-rescan');
  d.analysis = { dur: 30, bpm: 120, beatDur: 0.5, sections: [] } as never;
  d.stems = stems(); d.lyrics = fixture(); setActiveSong('lyrics-rescan');
  useLyrics.setState({ busy: false, sel: null, query: '', message: '', hints: {}, rev: 0 });
  usePrefs.setState({ lyricsModel: 'auto' });
  useStemEngine.setState({ state: 'ready', lyricsVersion: 'test', lyricsCuda: 1, lyricsModels: [
    { name: 'faster-whisper-large-v3', path: '/models/large', sha256: 'a'.repeat(64) },
    { name: 'wav2vec2-asr-base-960h', path: '/models/aligner', sha256: 'b'.repeat(64) },
  ] });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount()); host.remove();
  vi.unstubAllGlobals();
});

async function rescan() {
  act(() => root.render(<LyricsExtras />));
  const button = [...host.querySelectorAll<HTMLElement>('.cbtn')].find((el) => el.textContent === '↻ RE-SCAN')!;
  await act(async () => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await vi.dynamicImportSettled();
  });
}

describe('LYRICS engine controls', () => {
  it('keeps the timing aligner out of transcription choices and displays auto for an old aligner preference', () => {
    usePrefs.setState({ lyricsModel: 'wav2vec2-asr-base-960h' });
    act(() => root.render(<LyricsPanel />));
    const select = host.querySelector<HTMLSelectElement>('.ly-model')!;
    expect([...select.options].map((option) => option.value)).toEqual(['auto', 'faster-whisper-large-v3']);
    expect(select.value).toBe('auto');
    expect(host.textContent).toContain('large-v3 · GPU · aligner');
  });

  it('rebuilds stale stereo stems before RE-SCAN transcribes the selected music channel', async () => {
    native.createStems.mockImplementation(async () => { songDataFor('lyrics-rescan').stems = stems('left'); });
    await rescan();
    expect(native.createStems).toHaveBeenCalledWith(0);
    expect(native.invoke).toHaveBeenCalledWith('startTimedTranscript', ['/stems/left/vocals.wav', expect.any(Object)]);
    expect(native.invoke.mock.calls.some(([method, args]) => method === 'startTimedTranscript' && args[0] === '/stems/stereo/vocals.wav')).toBe(false);
  });

  it('preserves lyrics and never transcribes the stale stem when separation leaves the old channel in place', async () => {
    const previous = songDataFor('lyrics-rescan').lyrics;
    native.createStems.mockResolvedValue(undefined);
    await rescan();
    expect(native.createStems).toHaveBeenCalledWith(0);
    expect(native.invoke.mock.calls.some(([method]) => method === 'startTimedTranscript')).toBe(false);
    expect(songDataFor('lyrics-rescan').lyrics).toBe(previous);
    expect(useLyrics.getState().busy).toBe(false);
  });

  it('reuses matching stems on RE-SCAN without running separation again', async () => {
    songDataFor('lyrics-rescan').stems = stems('left');
    await rescan();
    expect(native.createStems).not.toHaveBeenCalled();
    expect(native.invoke).toHaveBeenCalledWith('startTimedTranscript', ['/stems/left/vocals.wav', expect.any(Object)]);
  });
});
