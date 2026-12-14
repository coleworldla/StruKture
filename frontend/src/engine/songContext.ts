/**
 * A set-list song with everything an export or a bridge bakes from it: its lanes and groups (from the song's own data,
 * so it need not be the song that is playing), its timing and length. Lifted from lightactStore [Strukture Timeline]:
 * the LightAct export and TOUCHDESIGNER BRIDGE read songs the same way.
 */
import { E, songDataFor, type KfTrack, type ParameterGroup } from './state';
import type { TempoRange } from './tempoMap';
import { useApp, type Song } from '@/store/app';

/**
 * Its timing is the analysis' when the song was opened in this session, else its saved tempo map; a song with neither
 * has to be opened once (its beat length is only known from the analysis): `timing` is null then.
 */
export interface SongContext { id: string; song: Song; tracks: KfTrack[]; groups: ParameterGroup[]; timing: { beatDur: number; tempoMap?: TempoRange[] } | null; duration: number; active: boolean }

export function songContextFor(id: string): SongContext | null {
  const song = id ? useApp.getState().songs.find((x) => x.id === id) : undefined;
  if (!id || !song) return null;
  const d = songDataFor(id);
  const active = id === E.songId;
  const A = active ? E.A ?? d.analysis : d.analysis;
  const tempoMap = A?.tempoMap ?? d.tempoMap;
  const timing = A ? { beatDur: A.beatDur, tempoMap } : tempoMap?.length ? { beatDur: 60 / tempoMap[0].bpm, tempoMap } : null;
  return { id, song, tracks: active ? E.kfTracks : d.kfTracks, groups: active ? E.paramGroups : d.paramGroups, timing, duration: A?.dur ?? song.dur ?? 0, active };
}
