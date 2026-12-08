/**
 * Ableton Live Sets over MCP [0.53.0] — get_ableton_set (read) and import_ableton (a write), spread into engine/mcp.ts
 * TOOLS. The import logs its own line under `ableton`, ending " (mcp)"; FOLLOW THE MODEL shows its first KEYFRAMES lane,
 * else its first changed cue in CUE SHEET, else the song in SET LIST (engine/mcp.ts FOLLOW).
 */
import type { McpTool } from './mcp';
import { ALS_PARTS, type AlsPart } from './abletonPlan';
import { bool, obj, only, songOf, str } from './mcpReaper';

const strs = (description: string) => ({ type: 'array', items: { type: 'string' }, description });

const SONG = str('song id or name; empty = active song');
const PATH = str('absolute path of the Ableton Live Set (.als)');
const LOCATOR = str('the locator the song starts at: its id or its name (get_ableton_set lists them); empty = the one the song\'s name matches');
const START_BEAT = { type: 'number', description: '[0.56.0] the song\'s 0:00 at this beat of the set (quarter notes from the arrangement\'s start, as get_ableton_set\'s locators give them) — a song cut elsewhere than a locator; instead of locator' };
const START_SEC = { type: 'number', description: '[0.56.0] the song\'s 0:00 this many seconds from the set\'s start (through the set\'s tempo); instead of locator / startBeat' };
const FIND = bool('[0.56.0] FIND IN SET: hear where the song starts in the set — its music channel matched against the set\'s own render around the locator its name matches (the whole set when none does, or that match is weak), to the millisecond, on the set\'s beat within 15 ms; the song must be decoded (loaded since the project opened). Returns found: the start, its bar, match strength (peak, windows that agree, the next best place) and verdict STRONG / FAIR / WEAK');

function pathOf(v: unknown): string {
  const p = typeof v === 'string' ? v.trim() : '';
  if (!p) throw new Error('path must be the absolute path of an Ableton Live Set (.als)');
  if (!/^([a-zA-Z]:[\\/]|\/|\\\\)/.test(p)) throw new Error(`path must be absolute — "${p}" is not`);
  if (!/\.als$/i.test(p)) throw new Error(`path must name a .als — "${p}" does not`);
  return p;
}

/** [0.56.0] a start as given: startBeat, or startSec through the set's tempo (one of them at most, and not with locator / find) */
async function startOf(path: string, a: Record<string, unknown>): Promise<number | null> {
  const has = (k: string) => a[k] !== undefined && a[k] !== null;
  if ([has('locator') && String(a.locator ?? '').trim() !== '', has('startBeat'), has('startSec'), a.find === true].filter(Boolean).length > 1) throw new Error('give one start: locator, startBeat, startSec or find');
  if (has('startBeat')) { const b = Number(a.startBeat); if (typeof a.startBeat !== 'number' || !Number.isFinite(b) || b < 0) throw new Error('startBeat must be a beat of the set, 0 or more'); return b; }
  if (has('startSec')) {
    const v = Number(a.startSec);
    if (typeof a.startSec !== 'number' || !Number.isFinite(v) || v < 0) throw new Error('startSec must be seconds from the set\'s start, 0 or more');
    const { readAlsPath } = await import('./abletonImport');
    const { alsClock } = await import('./ableton');
    return Number(alsClock((await readAlsPath(path)).tempo).beat(v).toFixed(6));
  }
  return null;
}

const list = (v: unknown, what: string): string[] | undefined => {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new Error(`${what} must be a list of track ids or names`);
  return v as string[];
};

export const ABLETON_TOOLS: McpTool[] = [
  {
    name: 'get_ableton_set',
    description: 'Ableton Live Sets, read only: what an Ableton Live Set (.als) on this computer holds — its Live version, time signature, tempo breakpoints and ramps, every locator with its beat, its time from the set\'s start and its tempo, every track with its clips and automation — and, for a song (the song bounced or cut from one stretch of the set), what import_ableton would do: the song\'s start (the locator its name matches, or locator; or [0.56.0] startBeat / startSec — a song cut elsewhere, a show MD\'s timecode file — or find: true, FIND IN SET by ear), the tracks with notes, named clips or changing automation in the song, the set-list songs from this set (setListSongs: where each sits, for sections by set time), the default choice, and wouldImport — the start (start: locator or beat, its bar, its time in the set), the tempo map (ranges, BPM at 0:00, ramps laid as a step a beat), the sections (from the sections track\'s named clips, or the set-list songs from the set laid on its timeline), the locators inside the song as cues, the TC offset (the LTC\'s start at the set\'s 0:00 plus the start\'s time), the SIGNAL NOTES lanes and the KEYFRAMES lanes (again: a lane made by an earlier import, replaced). refusal says why import_ableton would refuse. Changes nothing in the project, never loads a song (find renders the set\'s audio into the StruKture home\'s Live Sets folder to listen to it).',
    inputSchema: obj({ path: PATH, song: str('song id or name — the song the import would go into; empty = the active song; "none" = the set only'), locator: LOCATOR, startBeat: START_BEAT, startSec: START_SEC, find: FIND }, ['path']),
    run: async (a) => {
      only(a, ['path', 'song', 'locator', 'startBeat', 'startSec', 'find']);
      const path = pathOf(a.path);
      if (a.find !== undefined && typeof a.find !== 'boolean') throw new Error('find must be true or false');
      const songId = String(a.song ?? '').trim().toLowerCase() === 'none' ? null : await songOf(a.song).catch((e) => { if (String(a.song ?? '').trim()) throw e; return null; });
      const { previewAbleton, findSongInSet, readAlsPath } = await import('./abletonImport');
      const startBeat = await startOf(path, a);
      const locator = typeof a.locator === 'string' && a.locator.trim() ? await locatorId(path, a.locator.trim()) : null;
      if (a.find === true && !songId) throw new Error('find needs a song — name it (song), or activate it');
      const found = a.find === true && songId ? await findSongInSet(await readAlsPath(path), path, songId, { by: 'mcp' }) : null;
      return previewAbleton(path, songId, { locator, startBeat, found });
    },
  },
  {
    name: 'import_ableton',
    description: 'Ableton Live Sets: bring an Ableton Live Set (.als) on this computer into the song bounced or cut from it — the active song only (activate_song first: its analysis places the sections, notes and lanes); the song that is playing is refused unless whilePlaying is true. The song\'s 0:00 is a locator of the set (the one its name matches, or locator) — or [0.56.0] a beat of the set: startBeat, startSec, or find: true (FIND IN SET by ear, as get_ableton_set find does, once the song could take the import; the result comes back as found, and a WEAK match is refused) for a song cut elsewhere, a show MD\'s timecode file cut a bar or two before the song\'s locator, two songs in one file now and then — and it runs on for its own length; the locators inside it are its cues. parts (default all — but "tc" for a start at a beat: a timecode file keeps the TC its own LTC gave it): "tempo" — the set\'s tempo over the song as its tempo map, a ramp as one step a beat, Beat 1 on Live\'s bar lines, notes and keys already in the song kept on the music; "sections" — the named clips of sectionsTrack (default: a MIDI track named arrangement, sections or structure) as its sections, clips of one name back to back one section, the stretches between them GAP — or sectionsFrom "songs" [0.56.0]: the sections of the set-list songs already brought in from this set, laid on the set\'s timeline (a song at a locator wins over one cut elsewhere), names and colours as they are; the default for a start at a beat when the set has no section clips there; "cues" — the other locators inside the song as cues (importing again updates them; a name, department or notes the user gave one stay); "tc" — the TC offset the set\'s LTC reads at the song\'s 0:00 (tcStart, default 01:00:00:00 or what was typed last, plus the locator\'s time — in the same undo step); "notes" — noteTracks\' notes as SIGNAL NOTES lanes LIVE·<track>·<note> (Live\'s names, C3 = 60; a track with more than 12 notes in the song is one lane), replacing the notes an earlier import made; "automation" — automationTracks\' envelopes that change in the song as KEYFRAMES lanes LIVE·<track>·<device> <parameter> (0–1 over the parameter\'s range, in a LIVE SET group), an earlier import\'s lanes updated in place. noteTracks / automationTracks default to every track with something in the song. One undo step and one LOG line. get_ableton_set shows what it would do first.',
    inputSchema: obj({
      path: PATH, song: SONG, locator: LOCATOR,
      parts: { type: 'array', items: { type: 'string', enum: [...ALS_PARTS] }, description: 'what to take (default all six)' },
      tcStart: str('the timecode the set\'s LTC track plays at the set\'s 0:00, HH:MM:SS:FF (default 01:00:00:00, or what was typed last)'),
      sectionsTrack: str('the track whose named clips are the sections (id or name)'),
      sectionsFrom: { type: 'string', enum: ['clips', 'songs'], description: '[0.56.0] "clips": sectionsTrack\'s named clips · "songs": the sections of the set-list songs from this set, by set time' },
      startBeat: START_BEAT, startSec: START_SEC, find: FIND,
      noteTracks: strs('the MIDI tracks whose notes become SIGNAL NOTES (ids or names)'),
      automationTracks: strs('the tracks whose automation becomes KEYFRAMES lanes (ids or names; "Main" for the main track)'),
      whilePlaying: bool('import into the song that is playing all the same (its grid, cues and lanes change mid-song)'),
    }, ['path']),
    run: async (a) => {
      only(a, ['path', 'song', 'locator', 'parts', 'tcStart', 'sectionsTrack', 'sectionsFrom', 'noteTracks', 'automationTracks', 'whilePlaying', 'startBeat', 'startSec', 'find']);
      const path = pathOf(a.path);
      if (a.find !== undefined && typeof a.find !== 'boolean') throw new Error('find must be true or false');
      if (a.sectionsFrom !== undefined && a.sectionsFrom !== 'clips' && a.sectionsFrom !== 'songs') throw new Error('sectionsFrom must be "clips" or "songs"');
      if (a.whilePlaying !== undefined && typeof a.whilePlaying !== 'boolean') throw new Error('whilePlaying must be true or false');
      if (a.parts !== undefined && (!Array.isArray(a.parts) || !a.parts.length || a.parts.some((p) => !ALS_PARTS.includes(p as AlsPart)))) throw new Error(`parts must be a list of ${ALS_PARTS.map((p) => `"${p}"`).join(', ')}`);
      if (a.tcStart !== undefined && (typeof a.tcStart !== 'string' || !/^\d{2}[:;]\d{2}[:;]\d{2}[:;]\d{2}$/.test(a.tcStart.trim()))) throw new Error('tcStart must read HH:MM:SS:FF');
      const songId = await songOf(a.song);
      const { readAlsPath, importAbletonPath } = await import('./abletonImport');
      const set = await readAlsPath(path);
      const startBeat = await startOf(path, a);
      const track = (ref: string) => {
        const all = [...set.tracks, set.main];
        const t = all.find((x) => x.id === ref) ?? all.find((x) => (x.kind === 'main' ? 'main' : x.name.toLowerCase()) === ref.toLowerCase());
        if (!t) throw new Error(`the set has no track "${ref}" — get_ableton_set lists them`);
        return t.id;
      };
      const noteTracks = list(a.noteTracks, 'noteTracks')?.map(track);
      const automationTracks = list(a.automationTracks, 'automationTracks')?.map(track);
      const sectionsTrack = typeof a.sectionsTrack === 'string' && a.sectionsTrack.trim() ? track(a.sectionsTrack.trim()) : undefined;
      const locator = typeof a.locator === 'string' && a.locator.trim() ? await locatorId(path, a.locator.trim()) : undefined;
      const r = await importAbletonPath(path, songId, {
        ...(locator && { locatorId: locator }),
        ...(startBeat != null && { startBeat }),
        ...(a.sectionsFrom !== undefined && { sectionsFrom: a.sectionsFrom as 'clips' | 'songs' }),
        ...(Array.isArray(a.parts) && { parts: a.parts as AlsPart[] }),
        ...(typeof a.tcStart === 'string' && { tcStart: a.tcStart.trim().replace(/;/g, ':') }),
        ...(sectionsTrack && { sectionsTrackId: sectionsTrack }),
        ...(noteTracks && { noteTrackIds: noteTracks }),
        ...(automationTracks && { autoTrackIds: automationTracks }),
      }, { by: 'mcp', whilePlaying: a.whilePlaying === true, find: a.find === true });
      return r;
    },
  },
  {
    name: 'import_live_set',
    description: 'Ableton Live Sets, the whole set [0.54.0]: bring every song of an Ableton Live Set (.als) on this computer into the set list, with no bouncing in Live. songs (default: every locator but a stop, a line check or a clips area — get_ableton_set lists them) are the locators that start a song; each runs to the next one chosen, and the locators between are its cues; the last one ends with its music (at the bar after the last clip Live plays there, never past the locator after it — a stop or a line check leaves it no silence); a song an earlier import rendered at another length is never rendered over — the LOG says to remove it from the set list first. A song already in the set list whose name matches the locator takes the import as it is; every other one is rendered from the set\'s own audio files (the Samples folder next to the .als: audio "main" = every audio track that plays into the main output, at its volume, with its Track On automation, no effects or instruments; or one audio track\'s id or name alone) into the StruKture home\'s Live Sets folder and added. Then each song is loaded in turn and takes parts (default all: tempo, sections, cues, tc, notes, automation — as import_ableton) with tcStart (the LTC at the set\'s 0:00, default 01:00:00:00 or what was typed last), and the set list is put in the set\'s order. find [0.56.0] instead: set-list songs cut elsewhere (a show MD\'s timecode files) — each loaded in turn, found in the set by ear (FIND IN SET) and imported from where it was heard — a WEAK match is not imported, and said (parts default all but "tc": each keeps the TC of its own LTC; sections from the set\'s clips, else from the set-list songs from this set); nothing is rendered into SET LIST. Refused while the show plays. One LOG line a song rendered, one a song imported (each its own undo step), one for the set.',
    inputSchema: obj({
      path: PATH,
      songs: strs('the locators that start a song (ids or names; a name two locators share needs the id)'),
      audio: str('"main" (default) or one audio track\'s id or name'),
      parts: { type: 'array', items: { type: 'string', enum: [...ALS_PARTS] }, description: 'what each song takes (default all six)' },
      tcStart: str('the timecode the set\'s LTC track plays at the set\'s 0:00, HH:MM:SS:FF'),
      find: strs('[0.56.0] set-list songs (ids or names) to find in the set by ear and import from where each is heard — instead of songs / audio'),
    }, ['path']),
    run: async (a) => {
      only(a, ['path', 'songs', 'audio', 'parts', 'tcStart', 'find']);
      const path = pathOf(a.path);
      if (a.parts !== undefined && (!Array.isArray(a.parts) || !a.parts.length || a.parts.some((p) => !ALS_PARTS.includes(p as AlsPart)))) throw new Error(`parts must be a list of ${ALS_PARTS.map((p) => `"${p}"`).join(', ')}`);
      if (a.tcStart !== undefined && (typeof a.tcStart !== 'string' || !/^\d{2}[:;]\d{2}[:;]\d{2}[:;]\d{2}$/.test(a.tcStart.trim()))) throw new Error('tcStart must read HH:MM:SS:FF');
      const { readAlsPath } = await import('./abletonImport');
      const { defaultSongLocators, importLiveSet } = await import('./abletonSetImport');
      const { usePrefs } = await import('@/persist/prefs');
      const set = await readAlsPath(path);
      const toFind = a.find === undefined ? undefined : (() => { const v = a.find; if (!Array.isArray(v) || !v.length || v.some((x) => typeof x !== 'string')) throw new Error('find must be a list of set-list songs (ids or names)'); return v as string[]; })();
      if (toFind) {
        if (a.songs !== undefined || a.audio !== undefined) throw new Error('find takes set-list songs and renders nothing — give songs / audio or find, not both');
        const { findAndImportSongs } = await import('./abletonSetImport');
        const ids: string[] = [];
        for (const ref of toFind) ids.push(await songOf(ref));
        const parts = Array.isArray(a.parts) ? (a.parts as AlsPart[]) : ALS_PARTS.filter((p) => p !== 'tc');
        return findAndImportSongs(set, path, { songs: ids, parts, tcStart: typeof a.tcStart === 'string' ? a.tcStart.trim().replace(/;/g, ':') : usePrefs.getState().abletonTcStart || '01:00:00:00' }, { by: 'mcp' });
      }
      const refs = list(a.songs, 'songs');
      const songs = refs ? await Promise.all(refs.map((ref) => locatorId(path, ref))) : defaultSongLocators(set);
      let audio = 'main';
      if (typeof a.audio === 'string' && a.audio.trim() && a.audio.trim().toLowerCase() !== 'main') {
        const ref = a.audio.trim();
        const t = set.tracks.find((x) => x.kind === 'audio' && (x.id === ref || x.name.toLowerCase() === ref.toLowerCase()));
        if (!t) throw new Error(`the set has no audio track "${ref}" — get_ableton_set lists them`);
        audio = t.id;
      }
      return importLiveSet(set, path, {
        songs, audio,
        parts: Array.isArray(a.parts) ? (a.parts as AlsPart[]) : [...ALS_PARTS],
        tcStart: typeof a.tcStart === 'string' ? a.tcStart.trim().replace(/;/g, ':') : usePrefs.getState().abletonTcStart || '01:00:00:00',
      }, { by: 'mcp' });
    },
  },
];

/** a locator by its id, else its name (one locator only: two of one name need the id) */
async function locatorId(path: string, ref: string): Promise<string> {
  const { readAlsPath } = await import('./abletonImport');
  const set = await readAlsPath(path);
  const byId = set.locators.find((l) => l.id === ref);
  if (byId) return byId.id;
  const named = set.locators.filter((l) => l.name.trim().toLowerCase() === ref.toLowerCase());
  if (named.length === 1) return named[0].id;
  if (named.length > 1) throw new Error(`${named.length} locators are named "${ref}" (ids ${named.map((l) => l.id).join(', ')}) — name it by its id`);
  throw new Error(`the set has no locator "${ref}" — get_ableton_set lists them`);
}
