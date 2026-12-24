/**
 * YOUR PROGRAMS — Settings › PLUGINS lists the shortcuts of Documents\StruKture\Plugins with an OPEN button:
 * the folder is the list, only what lies in it is opened (by the host), and a folder that is not there is no error.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearLog, logEntries } from '@/log/log';
import { MemoryFileStore } from '@/persist/fsMemory';
import { setFileStore } from '@/persist/fs';
import { usePrefs } from '@/persist/prefs';
import { settingsRows, useSettings, type SettingsRow } from '@/settings/settings';
import { openOwnProgram, openProgramsFolder, programName, programsIn, refreshOwnPrograms, useOwnPrograms } from './ownPrograms';

const fn = vi.hoisted(() => ({ native: { v: false }, hasOpen: { v: true }, calls: [] as unknown[][], answers: {} as Record<string, unknown> }));
vi.mock('@/bridge/juce', async (orig) => {
  const real = await orig<typeof import('@/bridge/juce')>();
  return {
    ...real,
    isNative: () => fn.native.v,
    hasNativeFunction: (name: string) => fn.native.v && (name !== 'openProgram' || fn.hasOpen.v),
    invoke: (async (name: string, args: unknown[] = []) => {
      if (!fn.native.v) return real.invoke(name, args);
      fn.calls.push([name, ...args]);
      return fn.answers[name];
    }) as typeof real.invoke,
  };
});

const HOME = '/Users/test/Documents/StruKture';
const DIR = `${HOME}/Plugins`;
const lines = () => logEntries().filter((e) => e.src === 'plugins').map((e) => `${e.level}: ${e.msg}`);
const rows = () => settingsRows('plugins', useSettings.getState());
/** the rows under YOUR PROGRAMS, up to the next head */
const mine = (): SettingsRow[] => {
  const all = rows(); const at = all.findIndex((r) => r.kind === 'head' && r.label === 'YOUR PROGRAMS');
  const rest = all.slice(at + 1); const end = rest.findIndex((r) => r.kind === 'head');
  return at < 0 ? [] : rest.slice(0, end < 0 ? undefined : end);
};
let store: MemoryFileStore;

beforeEach(() => {
  clearLog();
  store = new MemoryFileStore();
  setFileStore(store);
  usePrefs.setState({ home: HOME });
  useOwnPrograms.setState({ dir: '', items: [] });
});
afterEach(() => {
  setFileStore(null);
  fn.native.v = false; fn.hasOpen.v = true; fn.calls.length = 0; fn.answers = {};
});

describe('YOUR PROGRAMS', () => {
  it('names a program like its file, without what Explorer adds to a shortcut', () => {
    expect(['Cue Board.lnk', 'Cue Board - Shortcut.lnk', 'Cue Board - Shortcut (2).LNK', 'v1.2 Tool.lnk'].map(programName))
      .toEqual(['Cue Board', 'Cue Board', 'Cue Board', 'v1.2 Tool']);
  });

  it('takes shortcuts only, sorted by name', () => {
    const e = (name: string, isDir = false) => ({ name, path: `${DIR}/${name}`, isDir });
    expect(programsIn([e('Tool 10.lnk'), e('desktop.ini'), e('tool 2.lnk'), e('Old.lnk', true), e('run.bat'), e('Copy.exe'), e('notes.txt'), e('.lnk')]).map((p) => p.file))
      .toEqual(['tool 2.lnk', 'Tool 10.lnk']);
  });

  it('reads the Plugins folder of the StruKture home; without one there are none, and looking makes no folder', async () => {
    expect(await refreshOwnPrograms()).toEqual([]);
    expect(useOwnPrograms.getState().dir).toBe(DIR);
    expect(store.dirs.has(DIR)).toBe(false);
    await store.writeText(`${DIR}/Cue Board.lnk`, 'x');
    expect(await refreshOwnPrograms()).toEqual([{ name: 'Cue Board', file: 'Cue Board.lnk', path: `${DIR}/Cue Board.lnk` }]);
    await store.remove(`${DIR}/Cue Board.lnk`);
    expect(await refreshOwnPrograms()).toEqual([]);
    expect(lines()).toEqual([]);
  });

  it('Settings › PLUGINS starts with them: a row each with OPEN, and OPEN FOLDER', async () => {
    expect(rows()[0]).toEqual({ kind: 'head', label: 'YOUR PROGRAMS' });
    expect(mine().map((r) => r.kind)).toEqual(['note', 'action']);
    await store.writeText(`${DIR}/Cue Board.lnk`, 'x');
    await refreshOwnPrograms();
    expect(mine().map((r) => r.kind)).toEqual(['note', 'path', 'action']);
    fn.native.v = true; fn.answers.openProgram = { ok: true };
    const row = mine()[1];
    if (row.kind !== 'path') throw new Error('no row');
    expect([row.label, row.val, row.actName, row.machine]).toEqual(['Cue Board', 'Cue Board.lnk', 'OPEN', true]);
    row.act();
    await vi.waitFor(() => expect(lines()).toEqual(['info: Cue Board — opened']));
    expect(fn.calls).toEqual([['openProgram', `${DIR}/Cue Board.lnk`]]);
  });

  it('says why a program did not open, and looks into the folder again', async () => {
    const p = { name: 'Cue Board', file: 'Cue Board.lnk', path: `${DIR}/Cue Board.lnk` };
    expect(await openOwnProgram(p)).toBe(false);
    fn.native.v = true; fn.hasOpen.v = false;
    expect(await openOwnProgram(p)).toBe(false);
    fn.hasOpen.v = true; fn.answers.openProgram = { ok: false, error: 'Cue Board.lnk is not there any more' };
    useOwnPrograms.setState({ items: [p] });
    expect(await openOwnProgram(p)).toBe(false);
    await vi.waitFor(() => expect(useOwnPrograms.getState().items).toEqual([]));
    fn.answers.openProgram = undefined;
    expect(await openOwnProgram(p)).toBe(false);
    expect(lines().sort()).toEqual([
      'error: Cue Board — not opened: Cue Board.lnk is not there any more',
      'error: Cue Board — not opened: opening a program works in the StruKture desktop app',
      'error: Cue Board — not opened: the host gave no answer',
      'error: Cue Board — not opened: this StruKture is an older build: update it',
    ]);
  });

  it('OPEN FOLDER makes the folder once and shows it', async () => {
    fn.native.v = true; fn.answers.revealPath = { ok: true };
    await openProgramsFolder();
    expect(store.dirs.has(DIR)).toBe(true);
    await openProgramsFolder();
    expect(fn.calls).toEqual([['revealPath', DIR], ['revealPath', DIR]]);
    fn.answers.revealPath = { ok: false, error: 'no Explorer' };
    await openProgramsFolder();
    expect(lines()).toEqual(['error: the programs\' folder could not be opened: no Explorer']);
  });
});
