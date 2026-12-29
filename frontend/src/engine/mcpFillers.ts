/**
 * FILLER slots over MCP [0.58.0]: what SET LIST › + FILLER and a filler's ⋯ do, PERFORM's FILLERS strip (start one, back
 * to the song) and DECK SYNC's FILLER FALLBACK. Every write is a LOG line of the app's own words, and SET LIST shows the
 * filler it made or changed (FOLLOW THE MODEL); a STANDBY refuses the writes (mcp.ts).
 */
import type { McpTool } from './mcp';
import { useApp, type Song } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { bool, num, obj, only, str } from './mcpArgs';
import { songDataFor } from './state';
import { mappings } from './routing';
import { defaultFillerIndex, fillerEntries, fillerSpecOf, FILLER_BARS, runningFiller, useFillers } from './fillers';
import { addFiller, backToSong, clearFillerMoods, fillerByRef, removeFiller, setDefaultFiller, setFillerCue, setFillerFallback, setFillerValue, startFiller, takeFillerMoods, updateFiller } from './fillerEdits';
import { fillerCueAddress } from './transportOut';
import { sendsOverApi, songAddressToken } from '@/settings/transportPresets';
import { matchOf } from './lightactApiStore';
import { deckSyncConfig } from './deckSync';

class FillerError extends Error {}

/** A filler as get_fillers reports it. */
export function fillerInfo(s: Song, i: number) {
  const spec = fillerSpecOf(s);
  const d = songDataFor(s.id);
  const token = songAddressToken(s.name);
  const apps = useSettings.getState().set.transportApps || [];
  const run = useFillers.getState();
  return {
    id: s.id, index: i, name: s.name, bars: spec.bars, bpm: spec.bpm, default: defaultFillerIndex() === i,
    running: run.running === s.id && runningFiller()?.id === s.id,
    moods: spec.moods ?? null,
    routes: mappings().filter((m) => m.songId === s.id).map((m) => ({ id: m.id, source: m.src, addr: m.addr, on: m.on })),
    lanes: d.kfTracks.map((t) => ({ id: t.id, name: t.name, keys: t.keys.length })),
    // (a LightAct row set to API plays the filler's own timeline and sends no address)
    cues: apps.filter((a) => a.on).map((a) => sendsOverApi(a) ? { app: a.name, appId: a.id, start: null, stop: null, lightactApi: { timeline: matchOf(a, s.id)?.timeline?.name ?? null }, tcChase: !!a.chase } : ({ app: a.name, appId: a.id, start: fillerCueAddress(a, s.id, 'play', token) || null, stop: fillerCueAddress(a, s.id, 'stop', token) || null, typed: a.songAddr?.[s.id]?.play ?? null, value: a.songValues?.[s.id] ?? null, tcChase: !!a.chase })),
  };
}

function fillerArg(ref: unknown): { i: number; song: Song } {
  if (typeof ref !== 'string' || !ref.trim()) throw new FillerError('filler must be a filler id or name (get_fillers lists them)');
  const f = fillerByRef(ref);
  if (!f) throw new FillerError(`no filler "${ref}" in the set list — get_fillers lists them`);
  return f;
}

const clockInfo = () => {
  const s = useFillers.getState();
  const f = runningFiller();
  return f ? { id: f.id, name: f.name, byHand: s.byHand, backTo: s.from, clock: { source: s.source, label: s.label, bpm: s.bpm, bar: s.bar + 1, beat: s.beat + 1 } } : null;
};

export const FILLER_TOOLS: McpTool[] = [
  {
    name: 'get_fillers',
    description: 'The FILLER slots of the set list (entries that are not songs: a look to punt with when a track has no programmed visuals — their own routes, KEYFRAMES lanes that loop bars on the live beat, a MOODS setting and a TRANSPORT cue per app): each with its loop (bars, the BPM it is drawn at and runs at with no live beat), DEFAULT (what DECK SYNC falls back to), routes, lanes, moods and per-app cue (start / stop address); the filler running now with its clock (source deck / link / essentia / capture / free, BPM, bar and beat in the loop) and DECK SYNC\'s FILLER FALLBACK.',
    inputSchema: obj({}),
    run: (a) => {
      only(a, []);
      return { fillers: fillerEntries().map((f) => fillerInfo(f.song, f.i)), running: clockInfo(), fillerFallback: deckSyncConfig().fillerFallback, follow: deckSyncConfig().follow };
    },
  },
  {
    name: 'add_filler',
    description: `SET LIST › + FILLER: a new filler at the end of the set list — ${FILLER_BARS.join(', ')} bars (default 4), at a BPM (default 120), with three empty lanes; the first filler is the DEFAULT. Start it (start_filler) to give it routes (add_route pins a route to the active entry) and loops (set_keyframes / run_generator on its lanes).`,
    inputSchema: obj({ name: str('its name (default FILLER n)'), bars: num(`loop length in bars: ${FILLER_BARS.join(', ')}`), bpm: num('30–300') }),
    run: (a) => {
      only(a, ['name', 'bars', 'bpm']);
      if (a.bars !== undefined && !(FILLER_BARS as readonly number[]).includes(Number(a.bars))) throw new FillerError(`bars is one of ${FILLER_BARS.join(', ')}`);
      if (a.bpm !== undefined && !(Number(a.bpm) >= 30 && Number(a.bpm) <= 300)) throw new FillerError('bpm is 30–300');
      const s = addFiller(typeof a.name === 'string' ? a.name : undefined, 'mcp', { bars: a.bars === undefined ? undefined : Number(a.bars), bpm: a.bpm === undefined ? undefined : Number(a.bpm) });
      const i = useApp.getState().songs.findIndex((x) => x.id === s.id);
      return fillerInfo(useApp.getState().songs[i], i);
    },
  },
  {
    name: 'set_filler',
    description: 'Change a filler as its ⋯ in SET LIST does: name, bars (1, 2, 4, 8, 16), bpm (30–300), default: true (DECK SYNC falls back to it), moods: "take" (the MOODS faders as they are now become its setting — they move there when it starts and back when it ends) or "clear", cue: {app, address} — the address an app in Settings › TRANSPORT gets when it starts (app = its id or name; address "" = nothing to that app, null = back to the app\'s PER-SONG default; a LightAct timeline …/play address also stops it with …/stop when the filler ends), value: {app, value} — what {song} becomes for that app (a LightAct timeline segment) or its Notch layer index.',
    inputSchema: obj({
      filler: str('filler id or name'), name: str('new name'), bars: num('1, 2, 4, 8 or 16'), bpm: num('30–300'), default: bool('true makes it the DEFAULT'),
      moods: { type: 'string', enum: ['take', 'clear'] },
      cue: { type: 'object', properties: { app: { type: 'string' }, address: { anyOf: [{ type: 'string' }, { type: 'null' }] } }, required: ['app', 'address'], additionalProperties: false },
      value: { type: 'object', properties: { app: { type: 'string' }, value: { type: 'string' } }, required: ['app', 'value'], additionalProperties: false },
    }, ['filler']),
    run: (a) => {
      only(a, ['filler', 'name', 'bars', 'bpm', 'default', 'moods', 'cue', 'value']);
      const f = fillerArg(a.filler);
      if (a.default !== undefined && a.default !== true) throw new FillerError('default takes true (another filler\'s default: true moves it there)');
      const appOf = (ref: unknown) => {
        const q = String(ref ?? '').trim().toLowerCase();
        const app = (useSettings.getState().set.transportApps || []).find((x) => x.id === ref || x.name.trim().toLowerCase() === q);
        if (!app) throw new FillerError(`no transport app "${String(ref)}" — get_settings lists Settings › TRANSPORT's apps`);
        return app;
      };
      try {
        if (a.name !== undefined || a.bars !== undefined || a.bpm !== undefined) {
          updateFiller(f.song.id, { ...(typeof a.name === 'string' ? { name: a.name } : {}), ...(a.bars !== undefined ? { bars: Number(a.bars) } : {}), ...(a.bpm !== undefined ? { bpm: Number(a.bpm) } : {}) }, 'mcp');
        }
      } catch (e) { throw new FillerError((e as Error).message); }
      if (a.default === true) setDefaultFiller(f.song.id, 'mcp');
      if (a.moods === 'take') takeFillerMoods(f.song.id, 'mcp');
      else if (a.moods === 'clear') clearFillerMoods(f.song.id, 'mcp');
      else if (a.moods !== undefined) throw new FillerError('moods is "take" or "clear"');
      if (a.cue !== undefined) {
        const c = a.cue as { app?: unknown; address?: unknown };
        if (c.address !== null && typeof c.address !== 'string') throw new FillerError('cue.address is an OSC address, "" or null');
        if (typeof c.address === 'string' && c.address.trim() && !c.address.trim().startsWith('/')) throw new FillerError('cue.address starts with /');
        setFillerCue(f.song.id, appOf(c.app).id, c.address as string | null, 'mcp');
      }
      if (a.value !== undefined) {
        const v = a.value as { app?: unknown; value?: unknown };
        if (typeof v.value !== 'string') throw new FillerError('value.value is a string');
        setFillerValue(f.song.id, appOf(v.app).id, v.value, 'mcp');
      }
      const i = useApp.getState().songs.findIndex((x) => x.id === f.song.id);
      return fillerInfo(useApp.getState().songs[i], i);
    },
  },
  {
    name: 'remove_filler',
    description: 'Take a filler out of the set list with its own routes and TRANSPORT values (a filler is the show\'s own: the song library keeps none). Running, the show first goes back to the song before it. The DEFAULT passes to the next filler.',
    inputSchema: obj({ filler: str('filler id or name') }, ['filler']),
    run: async (a) => {
      only(a, ['filler']);
      const f = fillerArg(a.filler);
      const ok = await removeFiller(f.song.id, 'mcp');
      if (!ok) throw new FillerError(`"${f.song.name}" could not be removed — see the LOG`);
      return { removed: f.song.id, fillers: fillerEntries().map((x) => fillerInfo(x.song, x.i)) };
    },
  },
  {
    name: 'start_filler',
    description: 'Punt: start a filler (none named = the DEFAULT one), as a click in SET LIST or PERFORM\'s FILLERS does — a cut: StruKture\'s song stops, the filler\'s routes and loops send at once on the live beat, its MOODS faders move, its TRANSPORT cue goes out. With DECK SYNC FOLLOW on it holds until the followed deck plays another track. back: true goes back to the song before the filler instead.',
    inputSchema: obj({ filler: str('filler id or name; empty = the DEFAULT filler'), back: bool('true: back from the running filler to the song before it') }),
    run: async (a) => {
      only(a, ['filler', 'back']);
      if (a.back === true) {
        if (a.filler !== undefined) throw new FillerError('back takes no filler');
        if (!runningFiller()) throw new FillerError('no filler is running');
        const s = await backToSong('mcp');
        if (!s) throw new FillerError('the set list has no song to go back to');
        return { song: { id: s.id, name: s.name }, running: clockInfo() };
      }
      if (a.back !== undefined && a.back !== false) throw new FillerError('back takes true');
      if (a.filler !== undefined && typeof a.filler !== 'string') throw new FillerError('filler is a filler id or name');
      if (a.filler && !fillerByRef(a.filler)) throw new FillerError(`no filler "${String(a.filler)}" in the set list — get_fillers lists them`);
      if (!a.filler && defaultFillerIndex() < 0) throw new FillerError('the set list has no filler — add_filler makes one');
      const s = await startFiller(a.filler, 'mcp');
      if (!s) throw new FillerError('nothing was started — see the LOG');
      return { running: clockInfo() };
    },
  },
  {
    name: 'set_filler_fallback',
    description: 'DECK SYNC › FILLER FALLBACK: on, FOLLOW starts the DEFAULT filler when the followed deck plays a track that is not in the set list (instead of pausing), and goes back to the song when a set-list track comes on; off, it pauses as before. Does nothing while the set list has no filler.',
    inputSchema: obj({ on: bool('true / false') }, ['on']),
    run: (a) => {
      only(a, ['on']);
      if (typeof a.on !== 'boolean') throw new FillerError('on is true or false');
      setFillerFallback(a.on, 'mcp');
      return { fillerFallback: deckSyncConfig().fillerFallback, fillers: fillerEntries().length };
    },
  },
];
