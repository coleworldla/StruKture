/**
 * A song named by a tool argument, and the analysis it plays by [0.41.0] — moved out of engine/mcp.ts so the lanes feed,
 * the UNREAL BRIDGE tools and mcp.ts read songs one way (mcp.ts keeps `resolveSong`, rethrowing as its ToolError).
 */
import { applyTempoMap } from './tempoMap';
import { E, type SongData } from './state';
import type { Analysis } from './analysis';
import { useApp, type Song } from '@/store/app';

/** `ref` may be an id, a name (case-insensitive exact, then contains) or empty for the active song. Throws an Error that says what is missing. */
export function resolveSongRef(ref: unknown): { i: number; song: Song } {
  const app = useApp.getState();
  const q = String(ref ?? '').trim();
  let i = -1;
  if (!q) i = app.activeSong;
  else {
    i = app.songs.findIndex((s) => s.id === q);
    if (i < 0) i = app.songs.findIndex((s) => s.name.toLowerCase() === q.toLowerCase());
    if (i < 0) i = app.songs.findIndex((s) => s.name.toLowerCase().includes(q.toLowerCase()));
  }
  const song = app.songs[i];
  if (!song) throw new Error(q ? `no song matches "${q}"` : 'no song is loaded — add one to the set list');
  return { i, song };
}

/**
 * A song's analysis on the grid it plays by. The saved BPM / BEAT GRID (SongData.tempoMap) is put on a song's analysis
 * when the song is activated (songs.ts), so a song not opened this session still carries its raw detected grid: FATHOM,
 * saved at 180 BPM over a 120 BPM analysis, read tempoMap null, currentBpm 120 and the raw beats. Any song but the
 * active one is read from a copy with its saved map applied — the same numbers activating it gives, and the song itself
 * is left alone (applyTempoMap gives the copy its own beats, downbeats and map; nothing is changed in place). The active
 * song's analysis already carries the map: activateSong, set_tempo_map and APPLY GRID keep the two in step.
 */
export function playedAnalysis(songId: string, d: SongData): Analysis | null {
  const A = d.analysis;
  if (!A || !d.tempoMap?.length || songId === E.songId) return A;
  try {
    const view = { ...A };
    applyTempoMap(view, d.tempoMap);
    return view;
  } catch {
    return A;                                                        // (a saved map the song cannot take: as it plays today)
  }
}
