/** Device storage is read lazily; loading a project never writes or merges it. */
import { create } from 'zustand';
import { REUSE_FILE_BYTES, type ProjectReuseLibrary, type ReuseLibraryScope } from './reuseTypes';
import { reuseBytes, validateReuseLibrary } from './reuseValidation';
export { retainApplications, validateSongReuse } from './reuseValidation';

const KEY = 'strukture-reuse-library-v1';
export const emptyReuseLibrary = (): ProjectReuseLibrary => ({ schema: 1, moves: [], templates: [] });
export const useReuseLibrary = create<{ project: ProjectReuseLibrary; device: ProjectReuseLibrary; rev: number }>(() => ({ project: emptyReuseLibrary(), device: emptyReuseLibrary(), rev: 0 }));
export function getReuseLibrary(scope: ReuseLibraryScope): ProjectReuseLibrary { return useReuseLibrary.getState()[scope]; }
export function parseReuseLibrary(text: string): { ok: true; library: ProjectReuseLibrary } | { ok: false; error: string } {
  if (reuseBytes(text) > REUSE_FILE_BYTES) return { ok: false, error: 'Library exceeds 32 MiB' };
  try { const result = validateReuseLibrary(JSON.parse(text)); return result.ok ? { ok: true, library: result.data } : result; }
  catch { return { ok: false, error: 'Library is not valid JSON' }; }
}
export function setProjectReuseLibrary(value: unknown): { ok: boolean; error?: string } {
  const r = validateReuseLibrary(value); if (!r.ok) return r;
  useReuseLibrary.setState((s) => ({ project: r.data, rev: s.rev + 1 })); return { ok: true };
}
export function setDeviceReuseLibrary(value: unknown): { ok: boolean; error?: string } {
  const r = validateReuseLibrary(value); if (!r.ok) return r;
  try { localStorage.setItem(KEY, JSON.stringify(r.data)); }
  catch (e) { return { ok: false, error: `Device library could not be saved: ${(e as Error).message}` }; }
  useReuseLibrary.setState((s) => ({ device: r.data, rev: s.rev + 1 })); return { ok: true };
}
export function loadDeviceReuseLibrary(): { ok: boolean; error?: string } {
  try {
    const r = parseReuseLibrary(localStorage.getItem(KEY) || JSON.stringify(emptyReuseLibrary())); if (!r.ok) return r;
    // Discovery reads storage repeatedly; unchanged contents must not stale prepared plans.
    if (JSON.stringify(r.library) === JSON.stringify(getReuseLibrary('device'))) return { ok: true };
    useReuseLibrary.setState((s) => ({ device: r.library, rev: s.rev + 1 })); return { ok: true };
  } catch (e) { return { ok: false, error: `Device library could not be read: ${(e as Error).message}` }; }
}
export function serializeReuseLibrary(scope: ReuseLibraryScope): string { return JSON.stringify(getReuseLibrary(scope)); }
