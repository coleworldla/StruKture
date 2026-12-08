import type { Analysis } from './analysis';

/**
 * A set-list song's analysis wherever it is: in memory while the song is decoded, else the song
 * library's cache of it (every analysed song has one). Null: the song was never analysed.
 * DECK VIEWER draws it; DECK SYNC › MIX listens for it.
 */
export async function analysisForSong(songId: string): Promise<Analysis | null> {
  const { songDataFor } = await import('./state');
  const A = songDataFor(songId).analysis;
  if (A) return A;
  const lib = await import('./libraryStore');
  await lib.libraryIndex();
  const entry = lib.songEntry(songId);
  return entry ? lib.readAnalysisCache(entry) : null;
}
