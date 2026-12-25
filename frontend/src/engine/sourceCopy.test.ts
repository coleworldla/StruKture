/**
 * The song library keeps a copy of every song's original audio, under its own file name, and the song plays from it
 * when the original is gone (sourceCopy.ts) [0.66.1].
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Analysis } from './analysis';
import type { SongRecord } from './library';

/** every path the host was asked to read audio from */
const read: string[] = [];
vi.mock('@/bridge/juce', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/bridge/juce')>(),
  isNative: () => true,
  invoke: async (name: string, args: unknown[] = []) => {
    if (name === 'registerAudioFile') {
      read.push(String(args[0]));
      return (await exists(String(args[0]))) ? { ok: true, url: `native-audio/file/${encodeURIComponent(String(args[0]))}` } : { ok: false, error: 'not found' };
    }
    return {};
  },
}));

function fakeBuffer(sec = 60): AudioBuffer {
  const ch = new Float32Array(16);
  return { numberOfChannels: 1, length: sec * 48000, sampleRate: 48000, duration: sec, getChannelData: () => ch } as unknown as AudioBuffer;
}
function fakeAnalysis(): Analysis {
  const c = new Float32Array(600).fill(0.5);
  return { dur: 60, sr: 48000, C: { full: c, low: c, bass: c, mid: c, high: c, pitch: c, energy: c, brightness: c, vocal: c, density: c }, pitchData: c, wpk: c, flux: c, bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 120 } as Analysis;
}
vi.mock('./clock', async (importOriginal) => ({ ...await importOriginal<typeof import('./clock')>(), decodeAudio: async () => fakeBuffer() }));
vi.mock('./analysis', async (importOriginal) => ({ ...await importOriginal<typeof import('./analysis')>(), analyzeBuffer: async () => fakeAnalysis() }));
vi.stubGlobal('fetch', async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }));

const { exists, fs, readJson, setFileStore } = await import('@/persist/fs');
const { MemoryFileStore } = await import('@/persist/fsMemory');
const { usePrefs } = await import('@/persist/prefs');
const { copyPathOf, keepCaches } = await import('./library');
const { libraryIndex, resetLibraryGateForTest, songEntry, useLibrary, writeSongRecord } = await import('./libraryStore');
const { keepSetCopies, keepSourceCopy, resetSourceCopyForTest } = await import('./sourceCopy');
const { addFromLibrary, importSongByPath, loadSongAudio, prepareRemainingAudio, relinkSong, setWarmOnOpen } = await import('./songs');
const { queueImports, useImport } = await import('./importQueue');
const { readLibrary } = await import('./showCheckContext');
const { useTransport } = await import('./clock');
const { useFillers } = await import('./fillers');
const { setDeckSyncEngaged } = await import('./deckSyncState');
const { useTimecode } = await import('./timecode');
const { allSongData, E, setActiveSong, songDataFor } = await import('./state');
const { useApp } = await import('@/store/app');
const { clearLog, logEntries } = await import('@/log/log');
const { hooks: backupHooks } = await import('./backupHooks');

const HOME = '/Users/test/Documents/StruKture';
const SONGS = `${HOME}/Songs`;
const ORIGINAL = '/Deliveries/Mara Vell - Glass Harbor (Master 03).wav';
const COPY = `${SONGS}/Mara Vell - Glass Harbor (Master 03)/Source/Mara Vell - Glass Harbor (Master 03).wav`;
const settle = () => new Promise((r) => setTimeout(r, 20));
const logged = (level: string, text: string) => logEntries().filter((e) => e.level === level && e.msg.includes(text)).length;
const songs = () => useApp.getState().songs;
const record = async (dir: string) => (await readJson<SongRecord>(`${dir}/song.json`))!;
const FOLDER = `${SONGS}/Mara Vell - Glass Harbor (Master 03)`;

/** The show closes: the set is empty, nothing is in memory; the library on disk stays. */
function closeShow(): void {
  setActiveSong(null);
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0, ready: true });
}

async function add(path = ORIGINAL, bytes = 'the master'): Promise<void> {
  await fs().writeText(path, bytes);
  await queueImports([{ name: path.replace(/^.*\//, '').replace(/\.[^.]+$/, ''), path }]);
  await settle();
}

beforeEach(async () => {
  await settle();
  setFileStore(new MemoryFileStore());
  usePrefs.setState({ home: HOME } as never);
  resetLibraryGateForTest();
  resetSourceCopyForTest();
  useLibrary.setState({ entries: [], scannedAt: 0, unreadable: [], rootUnreadable: null, complete: true });
  useImport.setState({ running: false, total: 0, done: 0, current: '', failed: [], skipped: 0 });
  useTransport.setState({ playing: false });
  backupHooks.libraryWrite = () => 'write';
  setWarmOnOpen(false);
  closeShow();
  clearLog();
  read.length = 0;
});

describe('a song that is added keeps a copy of its audio in the song library', () => {
  it('copies the file into the song folder under its own name, and names the copy in song.json', async () => {
    await add();
    expect(await fs().readText(COPY)).toBe('the master');
    const rec = await record(FOLDER);
    expect(rec.audioCopy).toEqual({ file: 'Source/Mara Vell - Glass Harbor (Master 03).wav', sha256: rec.fingerprint.sha256 });
    // the song still plays the file it was added from
    expect(songs()[0].source).toBe(ORIGINAL);
    expect(rec.audio.path).toBe(ORIGINAL);
    expect(logged('info', 'audio copied into the song library')).toBe(1);
  });

  it('does the same for one song added by its path', async () => {
    await fs().writeText(ORIGINAL, 'the master');
    await importSongByPath(ORIGINAL);
    await settle();
    expect(await fs().readText(COPY)).toBe('the master');
  });

  it('keeps the copy named in song.json when the record is written again, and only for the same audio', async () => {
    await add();
    await writeSongRecord(songs()[0].id);
    const rec = await record(FOLDER);
    expect(rec.audioCopy?.file).toBe('Source/Mara Vell - Glass Harbor (Master 03).wav');
    const other = { ...rec, audioCopy: undefined, fingerprint: { ...rec.fingerprint, sha256: 'f'.repeat(64) } };
    expect(keepCaches(other, rec).audioCopy).toBeUndefined();
  });

  it('copies once: the same audio in another show finds the copy that is there', async () => {
    await add();
    closeShow();
    const copy = vi.spyOn(fs(), 'copyFile');
    await add();
    expect(copy).not.toHaveBeenCalled();
    expect((await fs().list(`${FOLDER}/Source`)).map((e) => e.name)).toEqual(['Mara Vell - Glass Harbor (Master 03).wav']);
  });

  it('keeps the audio of a relinked file of the same name beside the old one', async () => {
    await add();
    const next = '/Deliveries/new/Mara Vell - Glass Harbor (Master 03).wav';
    await fs().writeText(next, 'the new bounce');
    expect(await relinkSong(0, next)).toBe(true);
    await settle();
    const dir = songEntry(songs()[0].id)!.dir;
    expect(await fs().readText(`${dir}/Source/Mara Vell - Glass Harbor (Master 03).wav`)).toBe('the master');
    expect(await fs().readText(`${dir}/Source/Mara Vell - Glass Harbor (Master 03) (2).wav`)).toBe('the new bounce');
    expect((await record(dir)).audioCopy?.file).toBe('Source/Mara Vell - Glass Harbor (Master 03) (2).wav');
  });

  it('Relink audio… of the same path takes the bounce that was saved over it, and copies that', async () => {
    await add();
    await fs().writeText(ORIGINAL, 'a new bounce');
    expect(await relinkSong(0, ORIGINAL)).toBe(true);
    await settle();
    const e = songEntry(songs()[0].id)!;
    expect(songs()[0].source).toBe(ORIGINAL);
    expect(await fs().readText(copyPathOf(e)!)).toBe('a new bounce');
    expect(await fs().readText(COPY)).toBe('the master');
  });

  it('never keeps a file that changed since the song was added', async () => {
    await add();
    await fs().remove(`${FOLDER}/Source`);
    await fs().writeText(ORIGINAL, 'bounced over');
    expect(await keepSourceCopy(songs()[0].id)).toBe(false);
    expect(await exists(COPY)).toBe(false);
    expect(logged('warn', 'audio not copied into the song library')).toBe(1);
  });

  it('shortens only a name that makes the path too long for Windows, and keeps its extension', async () => {
    const long = `/Deliveries/${'Glass Harbor '.repeat(16)}end.wav`;
    await add(long, 'a long one');
    const dir = songEntry(songs()[0].id)!.dir;
    const [only] = await fs().list(`${dir}/Source`);
    expect(only.path.length).toBeLessThanOrEqual(250);
    expect(only.name).toMatch(/^Glass Harbor .*\.wav$/);
    expect(await fs().readText(only.path)).toBe('a long one');
  });

  it('writes nothing into the library of a STANDBY', async () => {
    await add();
    await fs().remove(`${FOLDER}/Source`);
    backupHooks.libraryWrite = () => 'queue';
    expect(await keepSourceCopy(songs()[0].id)).toBe(false);
    expect(await exists(COPY)).toBe(false);
  });
});

describe('a file dropped from Explorer has no path', () => {
  // (jsdom's own File reads no bytes)
  const drop = (text: string, name = 'Juno Hale - Low Tide.wav') => {
    const bytes = new ArrayBuffer(text.length);
    new Uint8Array(bytes).set([...text].map((c) => c.charCodeAt(0)));
    return { name, size: text.length, arrayBuffer: async () => bytes, text: async () => text } as unknown as File;
  };

  it('is kept in the song library, and the song plays from there from then on', async () => {
    await queueImports([{ name: 'Juno Hale - Low Tide', file: drop('dropped') }]);
    await settle();
    const kept = `${SONGS}/Juno Hale - Low Tide/Source/Juno Hale - Low Tide.wav`;
    expect(await fs().readText(kept)).toBe('dropped');
    expect(songs()[0].source).toBe(kept);
    expect(songs()[0].missing).toBeFalsy();
    expect((await record(`${SONGS}/Juno Hale - Low Tide`)).audio).toEqual({ path: kept, name: 'Juno Hale - Low Tide.wav' });
    expect(logged('warn', 'NO AUDIO')).toBe(0);
  });

  it('plays from there even when song.json cannot be written just then', async () => {
    const write = fs().writeText.bind(fs());
    vi.spyOn(fs(), 'writeText').mockImplementation(async (path, text, backup) => {
      if (path.endsWith('song.json') && text.includes('Source')) throw new Error('song.json is locked');
      return write(path, text, backup);
    });
    await queueImports([{ name: 'Juno Hale - Low Tide', file: drop('dropped') }]);
    await settle();
    const kept = `${SONGS}/Juno Hale - Low Tide/Source/Juno Hale - Low Tide.wav`;
    expect(songs()[0].source).toBe(kept);
    expect(await fs().readText(kept)).toBe('dropped');
    expect(logged('warn', 'its audio is in the song library')).toBeGreaterThan(0);
    expect(logged('warn', 'audio not copied')).toBe(0);
    expect(logged('warn', 'reopen as NO AUDIO')).toBe(0);
  });

  it('says so when it could not be kept', async () => {
    vi.spyOn(fs(), 'writeBlob').mockRejectedValue(new Error('not enough room on the drive'));
    await queueImports([{ name: 'Juno Hale - Low Tide', file: drop('dropped') }]);
    await settle();
    expect(songs()[0].source).toBe('');
    expect(logged('warn', 'not enough room on the drive')).toBe(1);
    expect(logged('warn', 'reopen as NO AUDIO')).toBe(1);
  });
});

describe('the original is gone', () => {
  it('the set list plays the library copy instead of showing NO AUDIO', async () => {
    await add();
    await fs().remove(ORIGINAL);
    songDataFor(songs()[0].id).buffer = null;
    await prepareRemainingAudio();
    expect(songs()[0].missing).toBeFalsy();
    expect(songs()[0].source).toBe(COPY);
    expect(logged('warn', 'plays from the copy in the song library')).toBe(1);
    read.length = 0;
    expect(await loadSongAudio(0)).toBe(true);
    expect(read).toEqual([COPY]);
  });

  it('a song that loads after its file went away finds the copy', async () => {
    await add();
    await fs().remove(ORIGINAL);
    songDataFor(songs()[0].id).buffer = null;
    expect(await loadSongAudio(0)).toBe(true);
    expect(songs()[0].source).toBe(COPY);
  });

  it('+ FROM LIBRARY adds the song with its audio', async () => {
    await add();
    closeShow();
    await fs().remove(ORIGINAL);
    await addFromLibrary((await libraryIndex(true))[0]);
    await settle();
    expect(songs()[0]).toMatchObject({ source: COPY });
    expect(songs()[0].missing).toBeFalsy();
    expect(songDataFor(songs()[0].id).buffer).toBeTruthy();
  });

  /** a song of an earlier build: no copy, but its stems were made */
  const JOB = `${FOLDER}/source/stem_separation_0a1b2c3d_original.wav`;
  async function earlierSong(): Promise<void> {
    await add();
    await fs().remove(`${FOLDER}/Source`);
    await fs().writeText(JOB, 'the master');
    await fs().writeText(`${FOLDER}/source/stem_separation_0a1b2c3d_left.wav`, 'one side');
    await fs().remove(ORIGINAL);
    songDataFor(songs()[0].id).buffer = null;
  }

  it('the copy CREATE STEMS made plays at once, and is kept again under the name the file had', async () => {
    await earlierSong();
    await prepareRemainingAudio();
    expect(songs()[0].source).toBe(JOB);
    expect(songs()[0].missing).toBeFalsy();
    expect(await exists(COPY)).toBe(false); // (nobody waits for a copy to be written)
    await writeSongRecord(songs()[0].id);  // (the record names the job's file now, not the one the song was added from)
    await keepSetCopies(5);
    expect(await fs().readText(COPY)).toBe('the master');
    expect(songs()[0].source).toBe(COPY);
    expect((await record(FOLDER)).audioCopy?.file).toBe('Source/Mara Vell - Glass Harbor (Master 03).wav');
    expect(await exists(JOB)).toBe(true);
  });

  it('a STANDBY plays it too, and writes nothing', async () => {
    await earlierSong();
    backupHooks.libraryWrite = () => 'queue';
    const before = [...(fs() as InstanceType<typeof MemoryFileStore>).files.keys()].sort();
    await prepareRemainingAudio();
    await keepSetCopies(5);
    expect(songs()[0].source).toBe(JOB);
    expect([...(fs() as InstanceType<typeof MemoryFileStore>).files.keys()].sort()).toEqual(before);
  });

  it('a copy that was cut short is never taken for the song', async () => {
    await earlierSong();
    await fs().remove(`${FOLDER}/source`);
    await fs().writeText(`${FOLDER}/Source/~0a1b2c3d`, 'the master');
    await fs().writeText(`${FOLDER}/Source/x.wav.partial`, 'the master');
    await prepareRemainingAudio();
    expect(songs()[0].missing).toBe(true);
  });

  it('a song relinked while its copy was looked for keeps the file it was given', async () => {
    await add();
    await fs().remove(ORIGINAL);
    songDataFor(songs()[0].id).buffer = null;
    const stat = fs().stat.bind(fs());
    vi.spyOn(fs(), 'stat').mockImplementation(async (path) => {
      if (path === COPY) useApp.getState().updateSong(0, { source: '/Deliveries/elsewhere.wav' });
      return stat(path);
    });
    await prepareRemainingAudio();
    expect(songs()[0].source).toBe('/Deliveries/elsewhere.wav');
  });

  it('a song saved with no path (dropped into an earlier build) plays the copy, or shows NO AUDIO', async () => {
    await add();
    await add('/Deliveries/Paper Moons - Night Signal.wav', 'another');
    await fs().remove(`${SONGS}/Paper Moons - Night Signal/Source`);
    for (const i of [0, 1]) {
      useApp.getState().updateSong(i, { source: '' });
      await writeSongRecord(songs()[i].id);
      songDataFor(songs()[i].id).buffer = null;
    }
    await prepareRemainingAudio();
    expect(songs()[0]).toMatchObject({ source: COPY });
    expect(songs()[0].missing).toBeFalsy();
    expect(songs()[1].missing).toBe(true);
  });

  it('with no copy of the same audio it is NO AUDIO, as before', async () => {
    await add();
    await fs().remove(`${FOLDER}/Source`);
    await fs().writeText(`${FOLDER}/source/stem_separation_0a1b2c3d_original.wav`, 'an older mix');
    await fs().remove(ORIGINAL);
    songDataFor(songs()[0].id).buffer = null;
    await prepareRemainingAudio();
    expect(songs()[0].missing).toBe(true);
  });

  it('SHOW CHECK counts the copy as a file the song can play', async () => {
    await add();
    const ctx = {} as never as Parameters<typeof readLibrary>[0];
    await readLibrary(ctx);
    expect(ctx.library.candidates[songs()[0].id]).toContain(COPY);
  });
});

describe('the songs a show already had', () => {
  it('get their copy after the show opens, waiting while it plays', async () => {
    await add();
    await add('/Deliveries/Paper Moons - Night Signal.wav', 'another');
    await fs().remove(`${FOLDER}/Source`);
    const second = `${SONGS}/Paper Moons - Night Signal/Source`;
    await fs().remove(second);
    useTransport.setState({ playing: true });
    const pass = keepSetCopies(5);
    await settle();
    expect(await exists(COPY)).toBe(false);
    useTransport.setState({ playing: false });
    await pass;
    expect(await fs().readText(COPY)).toBe('the master');
    expect(await fs().readText(`${second}/Paper Moons - Night Signal.wav`)).toBe('another');
  });

  it('get none while a filler runs, the decks drive the show or timecode is chased, though nothing plays', async () => {
    await add();
    await fs().remove(`${FOLDER}/Source`);
    const engines = useTimecode.getState().engines;
    const states: [() => void, () => void][] = [
      [() => { E.songId = 'filler_1'; useFillers.setState({ running: 'filler_1' }); }, () => { E.songId = null; useFillers.setState({ running: null }); }],
      [() => setDeckSyncEngaged(true), () => setDeckSyncEngaged(false)],
      [() => useTimecode.setState({ engines: [{ on: true, src: 'LTC (audio in)', rate: '30', follow: true }], native: [{ inputLocked: true }] } as never), () => useTimecode.setState({ engines, native: [] } as never)],
    ];
    for (const [begin, end] of states) {
      begin();
      const pass = keepSetCopies(5);
      await settle();
      expect(await exists(COPY)).toBe(false);
      end();
      await pass;
      expect(await exists(COPY)).toBe(true);
      await fs().remove(`${FOLDER}/Source`);
    }
  });

  it('are told of a file that was saved over since: the copy is the audio of before', async () => {
    await add();
    await keepSetCopies(5);
    expect(logged('warn', 'saved over')).toBe(0);
    await fs().writeText(ORIGINAL, 'a new bounce');
    await keepSetCopies(5);
    expect(logged('warn', 'was saved over since the song was added')).toBe(1);
    expect(await fs().readText(COPY)).toBe('the master');
  });

  it('stops when another show opens', async () => {
    await add();
    await fs().remove(`${FOLDER}/Source`);
    useTransport.setState({ playing: true });
    const pass = keepSetCopies(5);
    const { noteWorkspaceReset } = await import('./projectStore');
    noteWorkspaceReset();
    useTransport.setState({ playing: false });
    await pass;
    expect(await exists(COPY)).toBe(false);
  });
});

it('names the copy with the separators of this computer', () => {
  const sha = 'a'.repeat(64);
  const rec = { fingerprint: { sha256: sha }, audioCopy: { file: 'Source/Low Tide.wav', sha256: sha } } as unknown as SongRecord;
  expect(copyPathOf({ dir: 'D:\\StruKture\\Songs\\Low Tide', record: rec })).toBe('D:\\StruKture\\Songs\\Low Tide\\Source\\Low Tide.wav');
});
