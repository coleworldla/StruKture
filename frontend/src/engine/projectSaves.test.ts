/**
 * Saves that overlap something [0.64.0]: an edit made while a save is being written, a File › New or Open meanwhile, a
 * write that fails, a show that breaks half-way through its open, and the app's quit. The in-memory file store writes
 * the .struk after `slow` ms, as a disk does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePrefs } from '@/persist/prefs';
import { fs, setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { useApp } from '@/store/app';
import { clearLog, logEntries } from '@/log/log';
import { defaultSettings, useSettings } from '@/settings/settings';
import { allSongData, E, setActiveSong, songDataFor, type Cue } from './state';
import { clearHistory } from './notes';
import { bumpCues } from './cues';
import { useLibrary, resetLibraryGateForTest } from './libraryStore';
import { AUTOSAVE_MS, createProject, loadProject, newProject, openProjectPath, prepareToQuit, saveProject, saveProjectTo, serializeProject, useProject, type ProjectFile } from './project';

class SlowStore extends MemoryFileStore {
  /** how long each next .struk write takes (ms); the last one repeats */
  slow: number[] = [0];
  /** why every .struk write fails, '' = it does not */
  broken = '';
  writes = 0;
  override async writeText(path: string, text: string, backup?: boolean): Promise<void> {
    if (!path.endsWith('.struk')) return super.writeText(path, text, backup);
    this.writes++;
    const ms = this.slow.length > 1 ? this.slow.shift()! : this.slow[0];
    if (ms) await new Promise((r) => setTimeout(r, ms));
    if (this.broken) throw new Error(this.broken);
    return super.writeText(path, text, backup);
  }
}

let store: SlowStore;
let path = '';
const ID = 'song_glassharbor';
const asked = vi.fn<(text?: string) => boolean>();
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const tick = () => wait(1);
const cue = (name: string, t: number): Cue => ({ id: `c_${name}`, t, name, dept: 'lighting', notes: '' }) as Cue;
/** An edit the show has to remember. */
function edit(name: string): void { E.cues.push(cue(name, E.cues.length + 1)); bumpCues(); }
async function onDisk(p = path): Promise<ProjectFile> { return JSON.parse(await fs().readText(p)) as ProjectFile; }
const cuesOnDisk = async (p = path) => (await onDisk(p)).strukture.cues.map((c) => c.name);
const autosave = (on: boolean) => useSettings.getState().update('autosave', on);
const lines = (part: string) => logEntries().filter((e) => e.msg.includes(part));

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  store = new SlowStore();
  setFileStore(store);
  usePrefs.setState({ home: '/Users/test/Documents/StruKture', recent: [], lastProject: '' });
  useLibrary.setState({ entries: [], scannedAt: 0 });
  resetLibraryGateForTest();
  useProject.setState({ path: '', name: '', dirty: false, started: false, loading: false, lastSaveError: '', lastSaveErrorAt: 0 });
  useSettings.getState().replace(defaultSettings());
  useApp.setState({ songs: [], activeSong: 0 });
  setActiveSong(null);
  allSongData().clear();
  clearHistory();
  clearLog();
  asked.mockReset().mockReturnValue(false);
  vi.stubGlobal('confirm', asked);
  window.confirm = asked as unknown as typeof window.confirm;
  path = (await createProject('Night Signal')).path!;
  useApp.getState().addSong({ id: ID, name: 'Glass Harbor', dur: 60, bpm: 120, nEv: 0, source: '' });
  setActiveSong(ID);
  edit('ONE');
  await saveProject();
  expect(useProject.getState().dirty).toBe(false);
});
afterEach(async () => {
  store.broken = ''; store.slow = [0];
  useProject.setState({ dirty: false });
  await wait(120_000);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('an edit made while a save is being written', () => {
  it('stays unsaved until a save holds it, and the autosave writes it', async () => {
    store.slow = [300, 0];
    edit('TWO');
    const saving = saveProject();
    await wait(100);
    edit('WHILE SAVING');
    await wait(250);
    expect(await saving).toBe(true);
    expect(await cuesOnDisk()).toEqual(['ONE', 'TWO']);
    expect(useProject.getState()).toMatchObject({ dirty: true, path, started: true });
    await wait(AUTOSAVE_MS + 50);
    expect(await cuesOnDisk()).toEqual(['ONE', 'TWO', 'WHILE SAVING']);
    expect(useProject.getState().dirty).toBe(false);
  });

  it('two saves of one show land in the order they were asked for', async () => {
    store.slow = [300, 0];
    edit('TWO');
    const first = saveProject();
    edit('THREE');
    const second = saveProject();
    await wait(400);
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(await cuesOnDisk()).toEqual(['ONE', 'TWO', 'THREE']);
    expect(useProject.getState().dirty).toBe(false);
  });
});

describe('saves that meet a Save As or an open', () => {
  it('an autosave asked for while Save As is being written never takes the show back to its old file', async () => {
    const copy = path.split('Night Signal').join('Night Signal v2');
    edit('TWO');
    store.slow = [AUTOSAVE_MS + 500, 0];
    const as = saveProjectTo(copy);
    edit('WHILE SAVING');
    await wait(AUTOSAVE_MS + 600);
    expect(await as).toBe(true);
    expect(useProject.getState()).toMatchObject({ path: copy, name: 'Night Signal v2' });
    await wait(AUTOSAVE_MS + 50);
    expect(useProject.getState()).toMatchObject({ path: copy, dirty: false });
    expect(await cuesOnDisk(copy)).toEqual(['ONE', 'TWO', 'WHILE SAVING']);
    expect(await cuesOnDisk()).toEqual(['ONE']);
  });

  it('Ctrl+S while another show is opening writes nothing over the show before it', async () => {
    const other = await onDisk();
    other.strukture.cues = [];
    let decoded: (b: null) => void = () => undefined;
    const opening = loadProject(other, () => new Promise((r) => { decoded = r; }), { path: path.split('Night Signal').join('Low Tide') });
    await wait(10);
    expect(useProject.getState().loading).toBe(true);
    expect(await saveProject()).toBe(false);
    decoded(null);
    await wait(10);
    await opening;
    expect(await cuesOnDisk()).toEqual(['ONE']);
  });
});

describe('File › New and Open while a save is under way or work is unsaved', () => {
  it('New during a save: the show is saved, and the empty workspace is never taken for it', async () => {
    store.slow = [300, 0];
    edit('TWO');
    const saving = saveProject();
    const closing = newProject();
    await wait(400);
    await Promise.all([saving, closing]);
    expect(useProject.getState()).toMatchObject({ path: '', started: false, dirty: false });
    useSettings.getState().update('fps', '25');
    await wait(AUTOSAVE_MS * 3);
    expect(await cuesOnDisk()).toEqual(['ONE', 'TWO']);
  });

  it('a save that lands after another show was installed touches nothing of that show', async () => {
    const other = JSON.parse(JSON.stringify({ ...serializeProject(), name: 'Low Tide' })) as ProjectFile;
    other.strukture.name = 'Low Tide';
    const otherPath = path.split('Night Signal').join('Low Tide');
    store.slow = [300, 0];
    edit('TWO');
    const saving = saveProject();
    await loadProject(other, undefined, { path: otherPath });       // BACKUP's full sync installs a show with no question
    await wait(400);
    expect(await saving).toBe(true);
    expect(useProject.getState()).toMatchObject({ path: otherPath, name: 'Low Tide', dirty: false });
    expect(usePrefs.getState().lastProject).toBe(otherPath);
    expect(await cuesOnDisk()).toEqual(['ONE', 'TWO']);
    expect(asked).not.toHaveBeenCalled();
  });

  it('an edit the autosave has not written yet is written before New or Open closes the show', async () => {
    edit('JUST NOW');
    await newProject();
    expect(await cuesOnDisk()).toEqual(['ONE', 'JUST NOW']);
    expect(await openProjectPath(path)).toBe(true);
    setActiveSong(ID);
    edit('AND THEN');
    expect(await openProjectPath(path)).toBe(true);                  // Open Recent on the show itself: read after the save
    expect(songDataFor(ID).cues.map((c) => c.name)).toEqual(['ONE', 'JUST NOW', 'AND THEN']);
    expect(asked).not.toHaveBeenCalled();
  });

  it('with Autosave off New and Open ask first, and a No keeps the show open', async () => {
    autosave(false);
    await saveProject();
    expect(await openProjectPath(path)).toBe(true);                  // nothing unsaved: no question
    expect(asked).not.toHaveBeenCalled();
    setActiveSong(ID);
    edit('UNSAVED');
    await newProject();
    expect(asked).toHaveBeenCalledTimes(1);
    expect(asked.mock.calls[0][0]).toContain('The open project has changes that are not saved.');
    expect(useProject.getState()).toMatchObject({ path, started: true, dirty: true });
    expect(await openProjectPath(path)).toBe(false);
    expect(asked).toHaveBeenCalledTimes(2);
    expect(E.cues.map((c) => c.name)).toEqual(['ONE', 'UNSAVED']);
    expect(useProject.getState().loading).toBe(false);
    asked.mockReturnValue(true);
    await newProject();
    expect(useProject.getState()).toMatchObject({ path: '', started: false });
    expect(await cuesOnDisk()).toEqual(['ONE']);
  });

  it('a save that fails is asked about too', async () => {
    store.broken = 'The disk is full';
    edit('UNSAVED');
    await newProject();
    expect(asked).toHaveBeenCalledTimes(1);
    expect(useProject.getState()).toMatchObject({ path, started: true, dirty: true });
  });
});

describe('a show that breaks half-way through its open', () => {
  it('leaves no show open — the one before it is closed, its file as it was, and the LOG says so', async () => {
    const broken = await onDisk();
    broken.strukture.cues = [null as never];
    const at = path.split('Night Signal').join('Broken');
    await fs().writeText(at, JSON.stringify(broken));
    const before = await fs().readText(path);
    expect(await openProjectPath(at)).toBe(false);
    expect(useProject.getState()).toMatchObject({ path: '', name: '', started: false, dirty: false, loading: false });
    expect(useApp.getState().songs).toEqual([]);
    useSettings.getState().update('fps', '25');
    await wait(AUTOSAVE_MS * 3);
    expect(await fs().readText(path)).toBe(before);
    expect(await cuesOnDisk()).toEqual(['ONE']);
    expect(lines('"Night Signal" was closed')).toHaveLength(1);
  });

  it('a file refused before the open begins changes nothing', async () => {
    const at = path.split('Night Signal').join('Not a show');
    await fs().writeText(at, '{"name":"x"}');
    expect(await openProjectPath(at)).toBe(false);
    expect(useProject.getState()).toMatchObject({ path, started: true });
    expect(E.cues.map((c) => c.name)).toEqual(['ONE']);
  });

  it('a show without notes, lanes or cues opens as a show that has none', async () => {
    const bare = await onDisk();
    for (const k of ['notes', 'keyframeTracks', 'cues'] as const) delete (bare.strukture as Partial<ProjectFile['strukture']>)[k];
    const at = path.split('Night Signal').join('Bare');
    await fs().writeText(at, JSON.stringify(bare));
    expect(await openProjectPath(at)).toBe(true);
    expect(useProject.getState()).toMatchObject({ path: at, started: true });
    expect(lines('open failed')).toHaveLength(0);
  });
});

describe('an autosave that fails', () => {
  it('is tried again by itself until it goes through, with one LOG line for the failure', async () => {
    store.broken = 'The file is in use';
    edit('TWO');
    await wait(AUTOSAVE_MS + 10);
    expect(useProject.getState()).toMatchObject({ dirty: true, lastSaveError: 'The file is in use' });
    const tries = store.writes;
    await wait(60_000);
    expect(store.writes).toBeGreaterThan(tries + 1);
    expect(store.writes).toBeLessThan(tries + 12);                    // it backs off
    expect(lines('save failed')).toHaveLength(1);
    store.broken = '';
    await wait(61_000);
    expect(await cuesOnDisk()).toEqual(['ONE', 'TWO']);
    expect(useProject.getState()).toMatchObject({ dirty: false, lastSaveError: '' });
  });
});

describe('prepareToQuit', () => {
  it('writes what the autosave still held, and waits for a save under way', async () => {
    store.slow = [300, 0];
    edit('TWO');
    void saveProject();
    edit('LAST');
    const quit = prepareToQuit();
    await wait(400);
    expect(await quit).toEqual({ dirty: false, name: 'Night Signal' });
    expect(await cuesOnDisk()).toEqual(['ONE', 'TWO', 'LAST']);
  });

  it('says what stays unsaved: Autosave off, or a save that fails', async () => {
    autosave(false);
    edit('UNSAVED');
    expect(await prepareToQuit()).toEqual({ dirty: true, name: 'Night Signal' });
    expect(await cuesOnDisk()).toEqual(['ONE']);
    autosave(true);
    store.broken = 'The disk is full';
    const r = prepareToQuit();
    await tick();
    expect(await r).toEqual({ dirty: true, name: 'Night Signal', error: 'The disk is full' });
  });

  it('with no show open nothing is unsaved', async () => {
    await newProject();
    useSettings.getState().update('fps', '25');
    expect(await prepareToQuit()).toEqual({ dirty: false, name: '' });
  });
});
