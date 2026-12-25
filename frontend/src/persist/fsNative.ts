/**
 * FileStore over the JUCE bridge (`fs*` native functions, NativeFileStore.cpp).
 * Every result is `{ ok, ... }`; failures become thrown Errors with the native
 * message so callers log one line.
 */
import { invoke } from '@/bridge/juce';
import type { FileStore, FsEntry, FsStat } from './fs';
import { bytesToB64 } from './b64';

interface Ok { ok?: boolean; error?: string; path?: string }

async function call<T extends Ok>(name: string, args: unknown[]): Promise<T> {
  const r = await invoke<T>(name, args);
  if (!r || r.ok === false) throw new Error(`${name} · ${r?.error || 'failed'}${r?.path ? ` · ${r.path}` : ''}`);
  return r;
}

/**
 * Above this many bytes a text file is fetched through the host's file route
 * (`registerDataFile` + fetch) instead of arriving as a native-function result.
 * JUCE escapes every completion payload with `String::replace`, which copies
 * the whole string once per escaped character — a 0.9 MB project file with
 * 2,000 notes (hundreds of thousands of quotes) took two minutes to arrive and
 * timed out (0.17.31). The route streams the bytes; the bridge read stays the
 * fallback for anything the route refuses.
 */
export const ROUTE_READ_BYTES = 64 * 1024;

/** One piece of a file the page writes (writeBlob): small, as the host reads each on its message thread. */
export const BLOB_PIECE_BYTES = 1024 * 1024;

export class NativeFileStore implements FileStore {
  readonly kind = 'native' as const;
  readonly sep = navigator.platform.toLowerCase().startsWith('win') ? '\\' : '/';

  async readText(path: string): Promise<string> {
    try {
      const st = await call<Ok & FsStat>('fsStat', [path]);
      if (st.isFile && Number(st.size) > ROUTE_READ_BYTES) {
        const f = await invoke<{ ok?: boolean; url?: string }>('registerDataFile', [path]);
        if (f?.ok && f.url) {
          const res = await fetch(f.url, { cache: 'no-store' });
          if (res.ok) return await res.text();
        }
      }
    } catch { /* the bridge read below reports the real error */ }
    return (await call<Ok & { text: string }>('fsReadText', [path])).text;
  }

  /**
   * A file's bytes through the host's file route [0.40.0]: registerDataFile serves the data files it allows
   * (NativeFileStore::isServableDataFile — .rpp .mid .midi among them from 0.40.0), and the page fetches them. An older
   * host refuses a .mid ("Not a data file"): the error says so.
   */
  async readBinary(path: string): Promise<Uint8Array> {
    const f = await invoke<{ ok?: boolean; url?: string; error?: string }>('registerDataFile', [path]);
    if (!f?.ok || !f.url) throw new Error(`registerDataFile · ${f?.error || 'failed'} · ${path}`);
    const res = await fetch(f.url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`could not read ${path} (HTTP ${res.status})`);
    return new Uint8Array(await res.arrayBuffer());
  }

  async writeText(path: string, text: string, backup = false): Promise<void> {
    await call('fsWriteText', [path, text, backup]);
  }

  async writeBinary(path: string, bytes: Uint8Array): Promise<void> {
    await call('fsWriteBinary', [path, bytesToB64(bytes)]);
  }

  async copyFile(src: string, dst: string, sha256: string): Promise<number> {
    return Number((await call<Ok & { bytes?: number }>('fsCopyFile', [src, dst, sha256])).bytes) || 0;
  }

  /** In pieces into `<dst>.partial`, which the host checks and gives its name: one bridge call never carries a whole song. */
  async writeBlob(dst: string, blob: Blob, sha256: string): Promise<number> {
    const part = `${dst}.partial`;
    try {
      let at = 0;
      do {
        const piece = new Uint8Array(await blob.slice(at, at + BLOB_PIECE_BYTES).arrayBuffer());
        await call('fsAppendPartial', [part, bytesToB64(piece), at]);
        at += piece.length;
      } while (at < blob.size);
      return Number((await call<Ok & { bytes?: number }>('fsCopyFile', [part, dst, sha256, true])).bytes) || 0;
    } catch (e) {
      await this.remove(part).catch(() => undefined);
      throw e;
    }
  }

  async list(dir: string): Promise<FsEntry[]> {
    return (await call<Ok & { entries: FsEntry[] }>('fsList', [dir])).entries || [];
  }

  async stat(path: string): Promise<FsStat> {
    const r = await call<Ok & FsStat>('fsStat', [path]);
    return { exists: !!r.exists, isDir: !!r.isDir, isFile: !!r.isFile, size: Number(r.size) || 0, mtimeMs: Number(r.mtimeMs) || 0 };
  }

  async mkdir(dir: string): Promise<void> {
    await call('fsMkdir', [dir]);
  }

  async remove(path: string): Promise<void> {
    await call('fsRemove', [path]);
  }

  async sha256(path: string): Promise<string> {
    try { return (await call<Ok & { sha256: string }>('fsSha256', [path])).sha256 || ''; } catch { return ''; }
  }

  async specialPaths() {
    const r = await call<Ok & { documents: string; defaultHome: string; localAppData?: string }>('fsSpecialPaths', []);
    return { documents: r.documents, defaultHome: r.defaultHome, localAppData: r.localAppData };
  }
}
