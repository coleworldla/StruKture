/**
 * In-memory FileStore (tests, and the fallback when neither JUCE nor
 * IndexedDB exists). Paths are normalised to "/"-separated absolute strings.
 */
import type { FileStore, FsEntry, FsStat } from './fs';
import { dirname } from './paths';
import { sha256Hex } from './hash';
import { b64ToBytes, bytesToB64 } from './b64';

const norm = (p: string) => ('/' + p.replace(/\\/g, '/').replace(/^[a-zA-Z]:/, '').replace(/^\/+/, '')).replace(/\/+$/, '') || '/';

export class MemoryFileStore implements FileStore {
  readonly kind = 'memory' as const;
  readonly sep = '/';
  readonly files = new Map<string, { text: string; mtimeMs: number }>();
  readonly dirs = new Set<string>(['/']);
  home = '/Users/test/Documents/StruKture';

  private ensureParents(path: string) {
    let d = dirname(path);
    while (d && d !== '/' && !this.dirs.has(d)) { this.dirs.add(d); d = dirname(d); }
  }

  async readText(path: string): Promise<string> {
    const f = this.files.get(norm(path));
    if (!f) throw new Error(`not found: ${path}`);
    return f.text;
  }

  /** writeBinary's base64 back to bytes; any other file as its UTF-8 [0.40.0] */
  async readBinary(path: string): Promise<Uint8Array> {
    const t = await this.readText(path);
    return t.startsWith('b64:') ? b64ToBytes(t.slice(4)) : new TextEncoder().encode(t);
  }

  async writeText(path: string, text: string, backup = false): Promise<void> {
    const p = norm(path);
    if (this.dirs.has(p)) throw new Error(`path is a folder: ${path}`);
    const prev = this.files.get(p);
    if (backup && prev) this.files.set(p + '.bak', { ...prev });
    this.ensureParents(p);
    this.files.set(p, { text, mtimeMs: Date.now() });
  }

  /** binary payloads are kept as base64 text (dev/test stand-in) */
  async writeBinary(path: string, bytes: Uint8Array): Promise<void> {
    await this.writeText(path, 'b64:' + bytesToB64(bytes));
  }

  async copyFile(src: string, dst: string, sha256: string): Promise<number> {
    return this.place(dst, await this.readText(src), sha256);
  }

  async writeBlob(dst: string, blob: Blob, sha256: string): Promise<number> {
    return this.place(dst, await blob.text(), sha256);
  }

  private async place(dst: string, text: string, sha256: string): Promise<number> {
    if ((await this.stat(dst)).exists) throw new Error(`a file with that name exists: ${dst}`);
    if ((await sha256Hex(new TextEncoder().encode(text))) !== sha256) throw new Error('its audio is not the audio the song was made from');
    await this.writeText(dst, text);
    return text.length;
  }

  async list(dir: string): Promise<FsEntry[]> {
    const d = norm(dir);
    if (!this.dirs.has(d)) throw new Error(`not a folder: ${dir}`);
    const prefix = d === '/' ? '/' : d + '/';
    const out = new Map<string, FsEntry>();
    for (const [p, f] of this.files) {
      if (!p.startsWith(prefix)) continue;
      const rest = p.slice(prefix.length);
      if (rest.includes('/')) continue;
      out.set(rest, { name: rest, path: p, isDir: false, size: f.text.length, mtimeMs: f.mtimeMs });
    }
    for (const p of this.dirs) {
      if (!p.startsWith(prefix) || p === d) continue;
      const rest = p.slice(prefix.length);
      if (rest.includes('/')) continue;
      out.set(rest, { name: rest, path: p, isDir: true, size: 0, mtimeMs: 0 });
    }
    return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  async stat(path: string): Promise<FsStat> {
    const p = norm(path);
    const f = this.files.get(p);
    if (f) return { exists: true, isDir: false, isFile: true, size: f.text.length, mtimeMs: f.mtimeMs };
    if (this.dirs.has(p)) return { exists: true, isDir: true, isFile: false, size: 0, mtimeMs: 0 };
    return { exists: false, isDir: false, isFile: false, size: 0, mtimeMs: 0 };
  }

  async mkdir(dir: string): Promise<void> {
    const d = norm(dir);
    if (this.files.has(d)) throw new Error(`a file with that name exists: ${dir}`);
    this.ensureParents(d + '/x');
  }

  async remove(path: string): Promise<void> {
    const p = norm(path);
    this.files.delete(p);
    for (const k of [...this.files.keys()]) if (k.startsWith(p + '/')) this.files.delete(k);
    for (const k of [...this.dirs]) if (k === p || k.startsWith(p + '/')) this.dirs.delete(k);
  }

  async sha256(path: string): Promise<string> {
    const f = this.files.get(norm(path));
    return f ? sha256Hex(new TextEncoder().encode(f.text)) : '';
  }

  async specialPaths() {
    return { documents: dirname(this.home), defaultHome: this.home };
  }
}
