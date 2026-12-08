/**
 * The REAPER round trip over MCP [0.40.0] — get_reaper_file (read), import_reaper and export_reaper (writes), spread into
 * engine/mcp.ts TOOLS. Each write logs its own line under `reaper`, ending " (mcp)"; FOLLOW THE MODEL shows CUE SHEET
 * for the active song and the song in SET LIST for another (engine/mcp.ts FOLLOW).
 */
import type { McpTool } from './mcp';

export const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
export const str = (description: string) => ({ type: 'string', description });
export const bool = (description: string) => ({ type: 'boolean', description });

const SONG = str('song id or name; empty = active song');
const PATH = str('absolute path of the .rpp, .csv, .txt, .mid or .midi');

export function only(a: Record<string, unknown>, keys: string[]): void {
  for (const k of Object.keys(a)) if (!keys.includes(k)) throw new Error(`unknown argument: ${k}`);
}

/** an id, a name (exact, then contains, ignoring case) or empty for the active song */
export async function songOf(ref: unknown): Promise<string> {
  const { useApp } = await import('@/store/app');
  const app = useApp.getState();
  const q = String(ref ?? '').trim();
  const s = !q ? app.songs[app.activeSong]
    : app.songs.find((x) => x.id === q) ?? app.songs.find((x) => x.name.toLowerCase() === q.toLowerCase()) ?? app.songs.find((x) => x.name.toLowerCase().includes(q.toLowerCase()));
  if (!s) throw new Error(q ? `no song matches "${q}"` : 'no song is loaded — add one to the set list');
  return s.id;
}

function pathOf(v: unknown): string {
  const p = typeof v === 'string' ? v.trim() : '';
  if (!p) throw new Error('path must be the absolute path of a .rpp, .csv, .txt, .mid or .midi file');
  if (!/^([a-zA-Z]:[\\/]|\/|\\\\)/.test(p)) throw new Error(`path must be absolute — "${p}" is not`);
  return p;
}

export const REAPER_TOOLS: McpTool[] = [
  {
    name: 'get_reaper_file',
    description: 'REAPER round trip, read only: what import_reaper would do with a REAPER project (.rpp), a marker / region CSV from REAPER\'s Region/Marker Manager or a .mid on this computer — each marker with its song time and whether it would be new, updated, the same, already here, outside the song or another song\'s (outside the item that plays this song, or where another set-list song\'s item that started later plays over it: anotherSong, toNext by song), the sections its regions would make, cues the .rpp placed that this file cannot move (cues.timesKept), the time base and the tempo; notes say what the import would leave as it is and why. Changes nothing, never loads a song.',
    inputSchema: obj({ song: SONG, path: PATH }, ['path']),
    run: async (a) => {
      only(a, ['song', 'path']);
      const path = pathOf(a.path);
      const songId = await songOf(a.song);
      const { previewReaper } = await import('./reaperImport');
      return previewReaper(songId, path);
    },
  },
  {
    name: 'import_reaper',
    description: 'REAPER round trip: bring a REAPER project (.rpp), a marker / region CSV from REAPER\'s Region/Marker Manager (time format Minutes:Seconds or Hours:Minutes:Seconds:Frames — Measures.Beats is refused, and so are seconds that could all be bar.beat, like 17.1) or a .mid on this computer into a song. Markers become cues (GENERAL unless the name starts with a department such as "LX ·", or the marker has a department\'s colour); regions become the song\'s sections (in a .mid, cue points become cues and markers become sections). Importing the same file again updates those cues in place; cues the user placed, named or gave a department or notes are never removed. A .rpp is placed by the item that plays the song\'s audio file, and where another set-list song\'s item that started later plays over it (a DJ mix, an overlay) the markers and regions there are that song\'s; a CSV or .mid is read as if the song starts at REAPER\'s 0:00 (check one cue), finds a cue the .rpp placed through an item off 0:00 by REAPER\'s project time and never moves it (a .rpp read through the song\'s item, at 0:00 too, does). Sections need the song\'s analysis (in memory or in the song library); a song is never loaded for it. The song that is playing is refused unless whilePlaying is true. Tempo is never imported. One undo step and one LOG line. get_reaper_file shows what it would do first.',
    inputSchema: obj({ song: SONG, path: PATH, whilePlaying: bool('import into the song that is playing all the same (its cues and sections change mid-song)') }, ['path']),
    run: async (a) => {
      only(a, ['song', 'path', 'whilePlaying']);
      const path = pathOf(a.path);
      if (a.whilePlaying !== undefined && typeof a.whilePlaying !== 'boolean') throw new Error('whilePlaying must be true or false');
      const songId = await songOf(a.song);
      const { importReaperPath } = await import('./reaperImport');
      return importReaperPath(songId, path, { by: 'mcp', whilePlaying: a.whilePlaying === true });
    },
  },
  {
    name: 'export_reaper',
    description: 'REAPER round trip: write a song\'s cues as REAPER markers and its sections as regions into the song\'s Reaper folder — a REAPER project (.rpp: the song\'s audio at 0:00, its tempo with a lead-in bar so REAPER\'s bars meet the song\'s downbeats, the markers and regions), a marker / region CSV for the Region/Marker Manager and a .mid (sections as markers, cues as cue points). Cues without a REAPER number get one, so importing the file back updates them. A .rpp there that REAPER saved (the programmer\'s tracks and edits) is never written over: it is kept as "<song> backup <n>.rpp" (reaperKept in the answer); so is a marker CSV that is not the list StruKture\'s last export since it started wrote (line ends, a byte-order mark and trailing spaces are no change; an earlier run\'s export cannot be told from the crew\'s), as "<song> markers backup <n>.csv" (csvKept). The song needs its library folder. One LOG line.',
    inputSchema: obj({ song: SONG, formats: { type: 'array', items: { type: 'string', enum: ['rpp', 'csv', 'mid'] }, description: 'which files (default all three)' } }),
    run: async (a) => {
      only(a, ['song', 'formats']);
      if (a.formats !== undefined && (!Array.isArray(a.formats) || a.formats.some((f) => !['rpp', 'csv', 'mid'].includes(f as string)))) throw new Error('formats must be a list of "rpp", "csv" and "mid"');
      const songId = await songOf(a.song);
      const { exportReaper } = await import('./reaperImport');
      const r = await exportReaper(songId, { by: 'mcp', ...(Array.isArray(a.formats) && a.formats.length ? { formats: a.formats as ('rpp' | 'csv' | 'mid')[] } : {}) });
      if (!r) throw new Error('the export was cancelled');
      return r;
    },
  },
];
