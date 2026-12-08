/** Bounded undo adapter shared by UI and MCP. No song activation and no nested editor commands. */
import { allSongData, E, type KfTrack, type SongData } from './state';
import { runUndoTransaction } from './notes';
import { refreshKeyframes } from './keyframes';
import { restoreMappings, useRouting, type Mapping } from './routing';
import { scheduleSongRecordWrite } from './libraryStore';
import { markProjectDirty, useProject } from './projectStore';
import { getReuseLibrary, setDeviceReuseLibrary, setProjectReuseLibrary } from './reuseLibraryStore';
import { reuseCopy } from './reuseValidation';
import type { ProjectReuseLibrary, ReuseLibraryScope } from './reuseTypes';
import { log } from '@/log/log';

export interface ReuseSongScope { songId: string; trackIds?: readonly string[]; layout?: boolean; groups?: boolean; profiles?: boolean; presets?: boolean; reuse?: boolean }
export interface ReuseScope { songs: readonly ReuseSongScope[]; routeIds?: readonly string[]; routeSongIds?: readonly string[]; libraries?: readonly ReuseLibraryScope[] }
interface SongPart { songId: string; exists: boolean; order?: string[]; tracks?: KfTrack[]; groups?: SongData['paramGroups']; profiles?: SongData['notchProfiles']; presets?: SongData['lightactPresets']; reuse?: SongData['reuse'] }
interface ScopedData { songs: SongPart[]; routes?: Mapping[]; routeOrder?: string[]; libraries?: Partial<Record<ReuseLibraryScope, ProjectReuseLibrary>>; deviceStored?: string | null }
const DEVICE_KEY = 'strukture-reuse-library-v1';

/** Feature stores can invalidate a cached view after apply/undo/redo without entering the history module. */
const listeners = new Set<(scope: ReuseScope) => void>();
export function onReuseChanged(fn: (scope: ReuseScope) => void): () => void { listeners.add(fn); return () => listeners.delete(fn); }

export function applyReuseTransaction(o: { label: string; scope: ReuseScope; apply(): void; log?: string }): { changed: boolean; error?: string } {
  // Detach the scope itself: a later plan/UI mutation must not change what an old undo can restore.
  const scope = reuseCopy(o.scope);
  if (new Set(scope.songs.map((s) => s.songId)).size !== scope.songs.length) return { changed: false, error: 'A transaction lists a song more than once' };
  const routeIds = new Set(scope.routeIds ?? []), routeSongs = new Set(scope.routeSongIds ?? []);
  const hasRoutes = !!(scope.routeIds || scope.routeSongIds);
  const routeInScope = (m: Mapping) => routeIds.has(m.id) || (!!m.songId && routeSongs.has(m.songId));
  const currentTracks = (id: string, d: SongData) => id === E.songId ? E.kfTracks : d.kfTracks;
  const read = (): ScopedData => {
    const songs = scope.songs.map((s): SongPart => {
      const d = allSongData().get(s.songId);
      if (!d) return { songId: s.songId, exists: false };
      const tracks = currentTracks(s.songId, d); const ids = new Set(s.trackIds ?? []);
      return {
        songId: s.songId, exists: true,
        ...(s.layout || s.trackIds ? { order: tracks.map((t) => t.id), tracks: s.layout ? tracks : tracks.filter((t) => ids.has(t.id)) } : {}),
        ...(s.groups ? { groups: s.songId === E.songId ? E.paramGroups : d.paramGroups } : {}),
        ...(s.profiles ? { profiles: d.notchProfiles ?? [] } : {}),
        ...(s.presets ? { presets: d.lightactPresets ?? [] } : {}),
        ...(s.reuse ? { reuse: d.reuse } : {}),
      };
    });
    const routes = useRouting.getState().mappings;
    return { songs, ...(hasRoutes ? { routes: routes.filter(routeInScope), routeOrder: routes.map((m) => m.id) } : {}),
      ...(scope.libraries?.length ? { libraries: Object.fromEntries(scope.libraries.map((s) => [s, getReuseLibrary(s)])) } : {}),
      ...(scope.libraries?.includes('device') ? { deviceStored: JSON.stringify(JSON.parse(localStorage.getItem(DEVICE_KEY) || '{"schema":1,"moves":[],"templates":[]}')) } : {}),
    };
  };
  let committed = false;
  const notify = () => {
    refreshKeyframes();
    if (hasRoutes) useRouting.setState((s) => ({ rev: s.rev + 1 }));
    markProjectDirty('project');
    for (const s of scope.songs) scheduleSongRecordWrite(s.songId);
    for (const fn of listeners) { try { fn(scope); } catch { /* view invalidation cannot make a committed edit fail */ } }
  };
  const restore = (saved: ScopedData) => {
    const data = reuseCopy(saved);
    for (const part of data.songs) if (!part.exists || !allSongData().has(part.songId)) throw new Error(`Song is no longer available: ${part.songId}`);
    // Device persistence can fail (quota/privacy). Do it before changing any in-memory song/route data.
    if (data.libraries?.device) { const r = setDeviceReuseLibrary(data.libraries.device); if (!r.ok) throw new Error(r.error); }
    if (data.libraries?.project) { const r = setProjectReuseLibrary(data.libraries.project); if (!r.ok) throw new Error(r.error); }
    for (const [i, part] of data.songs.entries()) {
      const s = scope.songs[i]; const d = allSongData().get(part.songId);
      if (!part.exists || !d) throw new Error(`Song is no longer available: ${part.songId}`);
      if (part.tracks) {
        if (s.layout) d.kfTracks = part.tracks;
        else {
          const ids = new Set(s.trackIds ?? []);
          const kept = currentTracks(part.songId, d).filter((t) => !ids.has(t.id));
          const order = new Map(part.order!.map((id, index) => [id, index]));
          d.kfTracks = [...kept, ...part.tracks].sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
        }
        if (part.songId === E.songId) E.kfTracks = d.kfTracks;
      }
      if (s.groups) { d.paramGroups = part.groups ?? []; if (part.songId === E.songId) E.paramGroups = d.paramGroups; }
      if (s.profiles) d.notchProfiles = part.profiles;
      if (s.presets) d.lightactPresets = part.presets;
      if (s.reuse) d.reuse = part.reuse;
    }
    if (data.routes) {
      const order = new Map(data.routeOrder!.map((id, index) => [id, index]));
      const kept = useRouting.getState().mappings.filter((m) => !routeInScope(m));
      restoreMappings([...kept, ...data.routes].sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity)));
    }
    if (committed) notify();
  };
  if (scope.songs.some((s) => !allSongData().has(s.songId))) return { changed: false, error: 'An affected song is no longer available' };
  const beforeProject = useProject.getState();
  const result = runUndoTransaction({ label: o.label, songIds: scope.songs.map((s) => s.songId), capture: () => reuseCopy(read()), signature: () => JSON.stringify(read()), restore, apply: o.apply });
  if (result.changed) { committed = true; notify(); log('info', 'keyframes', o.log ?? o.label); }
  else if (useProject.getState().savedAt === beforeProject.savedAt) useProject.setState({ dirty: beforeProject.dirty, rev: beforeProject.rev });
  return result;
}
