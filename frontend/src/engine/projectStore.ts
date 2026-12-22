/**
 * Project session state + dirty tracking. Kept apart from project.ts so the
 * engine modules that mutate per-song work (notes, keyframes, cues, sections,
 * routing, bands, settings, set list) can mark the project dirty without an
 * import cycle. project.ts installs the autosave / song-record handlers.
 */
import { create } from 'zustand';

export interface ProjectState {
  /** absolute path of the open .struk ('' until the user creates / opens one) */
  path: string;
  /** display name (file name without extension) */
  name: string;
  dirty: boolean;
  savedAt: number;
  loading: boolean;
  /** project open progress 0–1 and what is happening (start screen bar) */
  progress: number;
  stage: string;
  /** a project location exists — the start screen hides and autosave has a target */
  started: boolean;
  /** bootProject ran (after the host handshake) — native fs calls made earlier would hang while the WebView is hidden */
  booted: boolean;
  /**
   * The last save that failed and what the computer answered ('' / 0 = none since the last good save) [0.39.0]: kept
   * here, not only as its LOG line, so SHOW CHECK still knows after LOG › CLEAR or 500 newer lines. A good save, or a
   * show opened at a path, clears it.
   */
  lastSaveError: string;
  /** Date ms of that failure */
  lastSaveErrorAt: number;
  rev: number;
}

export const useProject = create<ProjectState>(() => ({ path: '', name: '', dirty: false, savedAt: 0, loading: false, progress: 0, stage: '', started: false, booted: false, lastSaveError: '', lastSaveErrorAt: 0, rev: 0 }));

export type DirtyScope = 'song' | 'project';

let suppressed = 0;
/** every unsuppressed mark counts [0.64.0]: a save knows by it whether something changed while it was being written */
let marks = 0;
/** one more at every reset of the workspace [0.64.0]: a save (or an import) begun before it belongs to the show closed since */
let workspace = 0;
let onDirty: ((scope: DirtyScope) => void) | null = null;

/** project.ts registers autosave + song-record scheduling here. */
export function setDirtyHandler(fn: ((scope: DirtyScope) => void) | null): void {
  onDirty = fn;
}

const dirtyListeners = new Set<(scope: DirtyScope) => void>();
/**
 * Hear every dirty mark after the handler above (the BACKUP's publisher [0.43.0] chains here; the single handler slot
 * stays project.ts's). Not called while dirt is suppressed. Returns the unsubscribe.
 */
export function addDirtyListener(fn: (scope: DirtyScope) => void): () => void {
  dirtyListeners.add(fn);
  return () => { dirtyListeners.delete(fn); };
}

/** Run `fn` without marking the project dirty (loading a project, restoring from the library). */
export async function suppressDirty<T>(fn: () => Promise<T> | T): Promise<T> {
  suppressed++;
  try { return await fn(); } finally { suppressed--; }
}

export function dirtySuppressed(): boolean {
  return suppressed > 0;
}

export function dirtyMarks(): number { return marks; }
export function workspaceGeneration(): number { return workspace; }
/** project.ts resetWorkspace, as the closed show's songs leave memory. */
export function noteWorkspaceReset(): void { workspace++; }

/**
 * Something the .struk (or a song's library record) should remember changed.
 * `song` covers the active song's notes / keyframes / cues / sections / stems;
 * `project` covers the set list, routes, bands, settings, layouts.
 */
export function markProjectDirty(scope: DirtyScope = 'project'): void {
  if (suppressed) return;
  marks++;
  const s = useProject.getState();
  if (!s.dirty) useProject.setState({ dirty: true, rev: s.rev + 1 });
  onDirty?.(scope);
  for (const fn of dirtyListeners) { try { fn(scope); } catch { /* a listener never blocks a mark */ } }
}

/** The show is on the disk at `path`. `dirty`: something changed while it was being written — that is not in the file. */
export function markProjectClean(path: string, name: string, dirty = false): void {
  useProject.setState((s) => ({ path, name, dirty, savedAt: Date.now(), started: true, lastSaveError: '', lastSaveErrorAt: 0, rev: s.rev + 1 }));
}

/** A save did not reach the disk: what the computer answered, kept until the next good save (lastSaveError). */
export function markSaveFailed(reason: string): void {
  useProject.setState({ lastSaveError: reason, lastSaveErrorAt: Date.now() });
}
