/** Path helpers shared by every FileStore backend (Windows "\" and "/" both work). */

export function join(...parts: string[]): string {
  const sep = parts.some((p) => p.includes('\\')) ? '\\' : '/';
  const out: string[] = [];
  parts.forEach((p, i) => {
    if (!p) return;
    const s = i === 0 ? p.replace(/[\\/]+$/, '') : p.replace(/^[\\/]+|[\\/]+$/g, '');
    if (s) out.push(s);
  });
  return out.join(sep);
}

export function dirname(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  const m = /^(.*)[\\/][^\\/]*$/.exec(trimmed);
  if (!m) return '';
  return m[1] || (trimmed.startsWith('/') ? '/' : '');
}

export function basename(path: string, stripExt = false): string {
  const b = path.replace(/[\\/]+$/, '').replace(/^.*[\\/]/, '');
  return stripExt ? b.replace(/\.[^.]+$/, '') : b;
}

export function extname(path: string): string {
  const m = /\.[^./\\]+$/.exec(path);
  return m ? m[0].toLowerCase() : '';
}

export function isAbsolutePath(p: string): boolean {
  return /^([a-zA-Z]:[\\/]|\/|\\\\)/.test(p);
}

/**
 * A file-system-safe folder / file name from a song or project title: no
 * reserved characters, trimmed dots and spaces, at most 80 chars; the
 * fallback when nothing usable is left.
 */
export function safeFileName(name: string, fallback = 'Untitled'): string {
  const s = name.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 80).trim();
  return s || fallback;
}
