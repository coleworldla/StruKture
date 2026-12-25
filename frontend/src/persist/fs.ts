/**
 * File store abstraction for the project folder system (Documents\StruKture).
 *
 * Inside the JUCE host every call goes to the native `fs*` bridge functions
 * (real folders). On the Vite dev page an IndexedDB store stands in so the
 * same code paths (create project → autosave → song library → open recent)
 * run in a browser tab; tests use an in-memory store.
 *
 * Paths are plain strings. The native store uses the OS separator; the
 * browser stores use "/". `join` / `dirname` / `basename` work for both.
 */
import { isNative } from '@/bridge/juce';
import { IdbFileStore } from './fsIdb';
import { MemoryFileStore } from './fsMemory';
import { NativeFileStore } from './fsNative';

export { basename, dirname, extname, isAbsolutePath, join, safeFileName } from './paths';

export interface FsEntry { name: string; path: string; isDir: boolean; size: number; mtimeMs: number }
export interface FsStat { exists: boolean; isDir: boolean; isFile: boolean; size: number; mtimeMs: number }

export interface FileStore {
  readonly kind: 'native' | 'idb' | 'memory';
  readonly sep: string;
  readText(path: string): Promise<string>;
  /** a file's bytes (a REAPER .mid) — the host serves it through its file route [0.40.0] */
  readBinary(path: string): Promise<Uint8Array>;
  /** atomic write; `backup` keeps the previous content as `<file>.bak` */
  writeText(path: string, text: string, backup?: boolean): Promise<void>;
  /** atomic binary write (MIDI exports into the song folder) */
  writeBinary(path: string, bytes: Uint8Array): Promise<void>;
  /**
   * Copy a file of any size to a new name [0.66.1]. The copy takes its name only once its bytes have `sha256`; it is never
   * written over a file that is there. Throws (and leaves nothing behind) otherwise. Returns its size.
   */
  copyFile(src: string, dst: string, sha256: string): Promise<number>;
  /** The same for a file the page holds and has no path of (one dropped from Explorer) [0.66.1]. */
  writeBlob(dst: string, blob: Blob, sha256: string): Promise<number>;
  list(dir: string): Promise<FsEntry[]>;
  stat(path: string): Promise<FsStat>;
  mkdir(dir: string): Promise<void>;
  remove(path: string): Promise<void>;
  /** lower-case hex SHA-256 of a file's bytes ('' when unreadable) */
  sha256(path: string): Promise<string>;
  /** user folders — `defaultHome` is Documents\StruKture (or a browser stand-in) */
  specialPaths(): Promise<{ documents: string; defaultHome: string; localAppData?: string }>;
}

let store: FileStore | null = null;

/** Install a store (tests pass a memory store). `null` re-selects automatically. */
export function setFileStore(s: FileStore | null): void {
  store = s;
}

/** The active store: native inside the JUCE host, IndexedDB in a browser, memory when neither exists (tests). */
export function fs(): FileStore {
  if (store) return store;
  if (isNative()) store = new NativeFileStore();
  else if (typeof indexedDB !== 'undefined' && !isTestRuntime()) store = new IdbFileStore();
  else store = new MemoryFileStore();
  return store;
}

function isTestRuntime(): boolean {
  return typeof process !== 'undefined' && !!(process as { env?: Record<string, string | undefined> }).env?.VITEST;
}

export async function exists(path: string): Promise<boolean> {
  try { return (await fs().stat(path)).exists; } catch { return false; }
}

/**
 * Whether a path is there — null when that cannot be told (the stat itself failed: a locked or offline file). Where a
 * wrong "not there" would write over a file (the AS capture, the library scan), use this, not exists().
 */
export async function probe(path: string): Promise<boolean | null> {
  try { return (await fs().stat(path)).exists; } catch { return null; }
}

export async function readJson<T>(path: string): Promise<T | null> {
  try { return JSON.parse(await fs().readText(path)) as T; } catch { return null; }
}

export async function writeJson(path: string, value: unknown, backup = false): Promise<void> {
  await fs().writeText(path, JSON.stringify(value, null, 2), backup);
}
