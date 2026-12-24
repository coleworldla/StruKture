/**
 * YOUR PROGRAMS — Settings › PLUGINS: programs of the user's own, opened from StruKture. Every shortcut (.lnk) in the
 * Plugins folder of the StruKture home (Documents\StruKture\Plugins) is a row with an OPEN button, named like its file.
 * Nothing else is read or kept: the folder is the list, it belongs to this computer, and no project carries it. The host
 * opens only a shortcut that lies in a folder of that name (WebBridge::openProgram).
 */
import { create } from 'zustand';
import { hasNativeFunction, invoke, isNative } from '@/bridge/juce';
import { fs, join } from '@/persist/fs';
import { resolveHome } from '@/persist/prefs';
import { log } from '@/log/log';

export const PROGRAMS_DIR = 'Plugins';

export interface OwnProgram { name: string; file: string; path: string }

interface OwnProgramsState {
  /** the folder the programs come from ('' until it was looked for once) */
  dir: string;
  items: OwnProgram[];
}

export const useOwnPrograms = create<OwnProgramsState>(() => ({ dir: '', items: [] }));

/** `Cue Board.lnk` → `Cue Board`; what Explorer adds to a new shortcut's name goes too. */
export function programName(file: string): string {
  return file.replace(/\.lnk$/i, '').replace(/ - Shortcut( \(\d+\))?$/i, '').trim();
}

/** The shortcuts among a folder's files, by name. */
export function programsIn(entries: readonly { name: string; path: string; isDir: boolean }[]): OwnProgram[] {
  return entries
    .filter((e) => !e.isDir && /\.lnk$/i.test(e.name) && programName(e.name))
    .map((e) => ({ name: programName(e.name), file: e.name, path: e.path }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
}

/** Look into the folder again. No folder is no programs: it is made by OPEN FOLDER, not by looking. */
export async function refreshOwnPrograms(): Promise<OwnProgram[]> {
  const dir = join(await resolveHome(), PROGRAMS_DIR);
  let items: OwnProgram[] = [];
  try { if ((await fs().stat(dir)).isDir) items = programsIn(await fs().list(dir)); } catch { /* not there, or not readable: none */ }
  useOwnPrograms.setState({ dir, items });
  return items;
}

/** OPEN: the host opens the shortcut, as a double-click on it would. */
export async function openOwnProgram(p: OwnProgram): Promise<boolean> {
  const refuse = (why: string): false => { log('error', 'plugins', `${p.name} — not opened: ${why}`); return false; };
  if (!isNative()) return refuse('opening a program works in the StruKture desktop app');
  if (!hasNativeFunction('openProgram')) return refuse('this StruKture is an older build: update it');
  let r: { ok?: boolean; error?: string } | undefined;
  try { r = await invoke<typeof r>('openProgram', [p.path]); } catch (e) { r = { ok: false, error: (e as Error).message }; }
  if (!r?.ok) { void refreshOwnPrograms(); return refuse(r?.error || 'the host gave no answer'); }
  log('info', 'plugins', `${p.name} — opened`);
  return true;
}

/** OPEN FOLDER: the folder in Explorer, made when it is not there yet. */
export async function openProgramsFolder(): Promise<void> {
  try {
    const dir = join(await resolveHome(), PROGRAMS_DIR);
    if (!(await fs().stat(dir)).exists) await fs().mkdir(dir);
    if (!isNative()) { log('info', 'plugins', `the programs' folder is ${dir}`); return; }
    const r = await invoke<{ ok?: boolean; error?: string } | undefined>('revealPath', [dir]);
    if (!r?.ok) throw new Error(r?.error || 'the host gave no answer');
  } catch (e) { log('error', 'plugins', `the programs' folder could not be opened: ${(e as Error).message}`); }
}
