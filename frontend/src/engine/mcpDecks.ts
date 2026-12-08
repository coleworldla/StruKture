/**
 * DECK HISTORY over MCP [0.37.0]: what the DJ played, read the way the panel shows it (search, kept only), so a model can
 * build a show from the night's set; with FOLLOW THE MODEL the DECK HISTORY panel opens on it.
 */
import type { McpTool } from './mcp';

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
const str = (description: string) => ({ type: 'string', description });
const num = (description: string) => ({ type: 'number', description });
const bool = (description: string) => ({ type: 'boolean', description });

export const DECK_TOOLS: McpTool[] = [
  {
    name: 'deck_history',
    description: 'DECK HISTORY: every track the DJ played as DECK SYNC heard it (on air for 12 s), newest first — when, on which deck, title, artist, album, genre, key, BPM, length, how long it played, kept (★), saved (the file copied off the player, its path) and the set-list song it matched. search: words that must all appear (title, artist, album, genre, key, deck); keptOnly; limit (default 50, up to 500). Also the AUTO CLEAR setting.',
    inputSchema: obj({ search: str('words to find'), keptOnly: bool('only the kept tracks'), limit: num('how many, newest first (1 – 500)') }),
    run: async (a) => {
      for (const k of Object.keys(a)) if (!['search', 'keptOnly', 'limit'].includes(k)) throw new Error(`unknown argument: ${k}`);
      const h = await import('./deckHistory');
      const { usePrefs } = await import('@/persist/prefs');
      const all = h.useDeckHistory.getState().entries;
      const found = h.searchHistory(all, typeof a.search === 'string' ? a.search : '').filter((e) => !a.keptOnly || e.kept).sort((x, y) => y.at - x.at);
      const limit = Math.max(1, Math.min(500, Number(a.limit) || 50));
      return {
        total: all.length,
        matching: found.length,
        autoClear: usePrefs.getState().deckHistoryAutoClear,
        tracks: found.slice(0, limit).map((e) => ({
          at: new Date(e.at).toISOString(), deck: e.deck, title: e.title, artist: e.artist, album: e.album, genre: e.genre, key: e.key, bpm: e.bpm,
          lengthSec: e.durationSec, playedSec: Math.round(e.playedSec), kept: e.kept, savedPath: e.savedPath, songId: e.songId,
        })),
      };
    },
  },
];
