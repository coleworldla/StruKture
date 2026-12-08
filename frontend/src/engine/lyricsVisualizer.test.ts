/**
 * [0.47.1] A song's lyric visualizer lives in a folder of its own: CSV WORDS writes Songs › <song> › Lyric Visualizer —
 * the words CSV, the Notch and TouchDesigner readers and the ready visualizers — and keeps a TouchDesigner project that
 * is already there; CSV LINES writes only its CSV. [0.48.0] With them the Notch project, Lyric Visualizer.dfx, zipped by
 * the host's package writer (a stand-in here that records what it was asked to zip), kept the same way.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface Zip { dest: string; entries: { name: string; src: string; level: number }[]; script: Uint8Array }
const host = vi.hoisted(() => ({ zips: [] as Zip[] }));
vi.mock('@/bridge/juce', async (orig) => ({
  ...(await orig<typeof import('@/bridge/juce')>()),
  isNative: () => true,
  invoke: vi.fn(async (name: string, args: unknown[]) => {
    const { fs: files } = await import('@/persist/fs');
    if (name === 'packageCreateStart') {
      const [dest, entries] = args as [string, Zip['entries']];
      host.zips.push({ dest, entries, script: await files().readBinary(entries[0].src) });
      await files().writeBinary(dest, new Uint8Array([0x50, 0x4b, 3, 4]));
      return { ok: true, jobId: 'job1' };
    }
    if (name === 'packageJobStatus') return { ok: true, state: 'done', bytes: 3 * 1048576 };
    return undefined;
  }),
}));

import { normalizeTranscript, writeLyricsCsv, LYRIC_VISUALIZER_DIR } from './lyrics';
import { allSongData, songDataFor } from './state';
import { useLibrary } from './libraryStore';
import { fs, setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { logEntries } from '@/log/log';

const fp = { sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', size: 3, durationSec: 20 };
const transcript = {
  language: 'en', engine: 'faster-whisper', engineVersion: '1.2.1', createdAt: '', model: { path: 'C:/m/base', sha256: '' }, source: { stem: 'vocals', path: '', sha256: '' },
  segments: [{ startSec: 10, endSec: 12, text: 'Hello, world', words: [{ text: 'Hello,', startSec: 10, endSec: 10.5, confidence: 0.9 }, { text: ' world', startSec: 10.6, endSec: 12, confidence: 0.8 }] }],
};

let id = '';
beforeEach(async () => {
  setFileStore(new MemoryFileStore());
  host.zips.length = 0;
  await fs().mkdir('C:\\music');
  await fs().writeBinary('C:\\music\\night.wav', new Uint8Array([1, 2, 3]));
  usePrefs.setState({ home: '/Users/test/Documents/StruKture', recent: [], lastProject: '' });
  useLibrary.setState({ entries: [], scannedAt: 0 });
  useApp.setState({ songs: [], activeSong: 0 });
  allSongData().clear();
  const i = useApp.getState().addSong({ name: 'Night Drive', dur: 20, bpm: 120, nEv: 0, source: 'C:\\music\\night.wav', id: 'song_ba7816bf8f01', fingerprint: fp });
  id = useApp.getState().songs[i].id;
  songDataFor(id).lyrics = normalizeTranscript(transcript);
});

const folder = '/Users/test/Documents/StruKture/Songs/Night Drive/Lyric Visualizer';
const names = async () => (await fs().list(folder)).map((e) => e.name).sort();

describe('the Lyric Visualizer folder', () => {
  it('CSV WORDS fills Songs › <song> › Lyric Visualizer with the CSV, both readers and both visualizers', async () => {
    const r = await writeLyricsCsv(id, ['words']);
    expect(LYRIC_VISUALIZER_DIR).toBe('Lyric Visualizer');
    expect(r.folder).toBe(folder);
    expect(await names()).toEqual(['Lyric Visualizer.dfx', 'Lyric Visualizer.toe', 'Night Drive words.csv', 'StruKture Lyrics Scene.js', 'StruKture Lyrics.js', 'strukture_lyrics.py']);
    expect(r.paths).toEqual([`${folder}/Night Drive words.csv`]);
    expect(r.readers).toHaveLength(5);
    expect(r.kept).toEqual([]);
    expect((await fs().readText(`${folder}/Night Drive words.csv`)).split('\n')[1]).toMatch(/^1,1,"Hello,",10\.000,10\.500/);
    expect(Array.from((await fs().readBinary(`${folder}/Lyric Visualizer.toe`)).slice(0, 4))).toEqual([0x31, 0x30, 0, 0]);
    expect(await fs().readText(`${folder}/StruKture Lyrics Scene.js`)).toContain('var LYRICS_CSV = "Night Drive words.csv";');
    expect(logEntries().at(-1)?.msg).toBe(`"Night Drive" · CSV (words: 2 words, 1 lines) + the Notch and TouchDesigner visualizers + Lyric Visualizer.dfx (3 MB) → ${folder}`);
  });

  it('the Notch project embeds the CSV and the Scene script just written and the song\'s audio, stored; its text is the song\'s', async () => {
    await writeLyricsCsv(id, ['words']);
    expect(host.zips).toHaveLength(1);
    const { dest, entries, script } = host.zips[0];
    expect(dest).toBe(`${folder}/Lyric Visualizer.dfx`);
    const lyricVisualizer = 'users/test/documents/strukture/songs/night drive/lyric visualizer';
    expect(entries).toEqual([
      { name: 'Demolition.script', src: `${folder}/.Lyric Visualizer.script.tmp`, level: 6 },
      { name: `${lyricVisualizer}/night drive words.csv`, src: `${folder}/Night Drive words.csv`, level: 6 },
      { name: `${lyricVisualizer}/strukture lyrics scene.js`, src: `${folder}/StruKture Lyrics Scene.js`, level: 6 },
      { name: 'music/night.wav', src: 'C:\\music\\night.wav', level: 0 },
    ]);
    const xml = new TextDecoder('latin1').decode(script);
    expect(xml).toContain('<Layer name="Night Drive"');
    expect(xml.match(/<Segment start="0" end="120000"/g)).toHaveLength(10);                // 20 s, exactly
    expect(xml).toContain('Written every frame from Night Drive words.csv:');
    expect((await fs().stat(`${folder}/.Lyric Visualizer.script.tmp`)).exists).toBe(false);
  });

  it('keeps a Notch project that is already there — Notch saves over the one it opened', async () => {
    await writeLyricsCsv(id, ['words']);
    await fs().writeBinary(`${folder}/Lyric Visualizer.dfx`, new Uint8Array([9]));          // the user's saved project
    const r = await writeLyricsCsv(id, ['words']);
    expect(host.zips).toHaveLength(1);
    expect(Array.from(await fs().readBinary(`${folder}/Lyric Visualizer.dfx`))).toEqual([9]);
    expect(r.kept).toEqual([`${folder}/Lyric Visualizer.toe`, `${folder}/Lyric Visualizer.dfx`]);
  });

  it('no Notch project, the rest written, when the song\'s audio is not on disk — the LOG line says why', async () => {
    await fs().remove('C:\\music\\night.wav');
    const r = await writeLyricsCsv(id, ['words']);
    expect(host.zips).toEqual([]);
    expect(r.readers).toHaveLength(4);
    expect(logEntries().at(-1)?.msg).toContain('(no Notch project: its audio is not at C:\\music\\night.wav)');
  });

  it('keeps a TouchDesigner project that is already there, refreshing the readers and the CSV around it', async () => {
    await writeLyricsCsv(id, ['words']);
    await fs().writeBinary(`${folder}/Lyric Visualizer.toe`, new Uint8Array([1, 2, 3]));      // the user's saved project
    await fs().writeText(`${folder}/strukture_lyrics.py`, 'old');
    const r = await writeLyricsCsv(id, ['words']);
    expect(Array.from(await fs().readBinary(`${folder}/Lyric Visualizer.toe`))).toEqual([1, 2, 3]);
    expect(r.kept).toEqual([`${folder}/Lyric Visualizer.toe`, `${folder}/Lyric Visualizer.dfx`]);
    expect(await fs().readText(`${folder}/strukture_lyrics.py`)).toContain('def onCook(scriptOp):');
    expect(logEntries().at(-1)?.msg).toContain('(kept your Lyric Visualizer.toe, Lyric Visualizer.dfx)');
  });

  it('a project TouchDesigner saved under a number (the original in Backup) is the user\'s too: no fresh copy beside it', async () => {
    await writeLyricsCsv(id, ['words']);
    // what TouchDesigner's save did to Cole's 0.47.1 project: a numbered copy here, the original moved to Backup
    await fs().mkdir(`${folder}/Backup`);
    await fs().writeBinary(`${folder}/Backup/Lyric Visualizer.toe`, await fs().readBinary(`${folder}/Lyric Visualizer.toe`));
    await fs().remove(`${folder}/Lyric Visualizer.toe`);
    await fs().writeBinary(`${folder}/Lyric Visualizer.3.toe`, new Uint8Array([7]));
    const r = await writeLyricsCsv(id, ['words']);
    expect((await names()).filter((n) => n.endsWith('.toe'))).toEqual(['Lyric Visualizer.3.toe']);
    expect(r.kept).toEqual([`${folder}/Lyric Visualizer.3.toe`, `${folder}/Lyric Visualizer.dfx`]);
  });

  it('CSV LINES writes only its CSV, into the same folder', async () => {
    const r = await writeLyricsCsv(id, ['lines']);
    expect(await names()).toEqual(['Night Drive lines.csv']);
    expect(r.readers).toEqual([]);
  });
});
