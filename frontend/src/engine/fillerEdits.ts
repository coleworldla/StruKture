/**
 * FILLER [0.58.0] — what the SET LIST, PERFORM, MIDI and the MCP do to fillers: make one, rename it, its loop length and
 * BPM, DEFAULT, its MOODS setting, its TRANSPORT cue per app, duplicate, remove, punt (start) and go back to the song.
 * Every change is one LOG line and marks the show unsaved; the runtime is engine/fillers.ts.
 */
import { useApp, type FillerSpec, type Song } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { log } from '@/log/log';
import { dropSongData, songDataFor, type SongData } from './state';
import { addRoutes, mappings, setMappings, type Mapping } from './routing';
import { markProjectDirty } from './projectStore';
import { useMoods } from './moods';
import {
  defaultFillerIndex, fillerAnalysis, fillerEntries, fillerLoopSecOf, fillerSpecOf, FILLER_BARS, FILLER_DEFAULT_BARS, FILLER_DEFAULT_BPM,
  runningFiller, runningFillerId, stopFiller, useFillers, type FillerBy,
} from './fillers';
import { E } from './state';
import { clampFillerBpm } from './fillerClock';
import { deckSyncConfig, setDeckSync } from './deckSync';
import { useTransport } from './clock';
import { forgetFillerMidi } from './midi';

const by_ = (by?: FillerBy | string): string => (by === 'mcp' ? ' (mcp)' : by === 'midi' ? ' (MIDI)' : by === 'remote' ? ' (web remote)' : '');

let seq = 1;
/** A filler's id: never a song's (`song_<sha12>` names audio in the song library). */
export function newFillerId(taken: readonly string[] = useApp.getState().songs.map((s) => s.id)): string {
  let id = '';
  do id = `filler_${Date.now().toString(36)}${(seq++).toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`; while (taken.includes(id));
  return id;
}

/** `FILLER 1`, `FILLER 2` … — the first such name no entry of the set list has. */
function freeFillerName(base = 'FILLER'): string {
  const names = new Set(useApp.getState().songs.map((s) => s.name.trim().toLowerCase()));
  for (let n = 1; ; n++) { const nm = `${base} ${n}`; if (!names.has(nm.toLowerCase())) return nm; }
}

/** A filler by its id or name (exact, then a unique part of it); empty = the DEFAULT filler. */
export function fillerByRef(ref?: unknown): { i: number; song: Song } | null {
  const songs = useApp.getState().songs;
  const q = String(ref ?? '').trim();
  if (!q) { const i = defaultFillerIndex(songs); return i >= 0 ? { i, song: songs[i] } : null; }
  const low = q.toLowerCase();
  let i = songs.findIndex((s) => !!s.filler && s.id === q);
  if (i < 0) i = songs.findIndex((s) => !!s.filler && s.name.trim().toLowerCase() === low);
  if (i < 0) {
    const hits = songs.map((s, k) => ({ s, k })).filter(({ s }) => !!s.filler && s.name.toLowerCase().includes(low));
    if (hits.length === 1) i = hits[0].k;
  }
  return i >= 0 ? { i, song: songs[i] } : null;
}

function setSpec(i: number, spec: FillerSpec): void {
  useApp.getState().updateSong(i, { filler: spec });
  markProjectDirty('project');
}

/**
 * The running filler's lanes are drawn and sampled on its timing: built again when its bars or BPM change — and the
 * transport bar's length (its "/ length" and mini playhead) is the loop's again, as its start set it (songs.ts).
 */
function retime(song: Song): void {
  const d = songDataFor(song.id);
  const spec = fillerSpecOf(song);
  d.analysis = fillerAnalysis(spec);
  if (E.songId === song.id) {
    E.A = d.analysis;
    useTransport.setState({ dur: Math.max(1, fillerLoopSecOf(spec)) });
    useApp.getState().bumpAnalysis();
    void import('./keyframes').then((m) => m.bumpKeyframes());
  }
}

/** + FILLER: a new filler at the end of the set list — 4 bars at 120 BPM, three empty lanes, DEFAULT when it is the first. */
export function addFiller(name?: string, by?: FillerBy | string, spec?: Partial<Pick<FillerSpec, 'bars' | 'bpm'>>): Song {
  const first = fillerEntries().length === 0;
  const id = newFillerId();
  const nm = (name ?? '').trim() || freeFillerName();
  const bars = spec?.bars && (FILLER_BARS as readonly number[]).includes(spec.bars) ? spec.bars : FILLER_DEFAULT_BARS;
  const bpm = spec?.bpm && Number.isFinite(spec.bpm) ? clampFillerBpm(spec.bpm) : FILLER_DEFAULT_BPM;
  const filler: FillerSpec = { bars, bpm, ...(first ? { isDefault: true } : {}) };
  const i = useApp.getState().addSong({ id, name: nm, dur: null, bpm: null, nEv: null, source: '', filler }, { activate: false });
  songDataFor(id).seeded = true;
  log('info', 'filler', `"${nm}" made · ${bars} bar${bars === 1 ? '' : 's'} at ${bpm} BPM${first ? ' · DEFAULT (DECK SYNC falls back to it)' : ''} — start it to give it routes and loops${by_(by)}`);
  return useApp.getState().songs[i];
}

export interface FillerPatch { name?: string; bars?: number; bpm?: number }

/** Its name, loop length (1, 2, 4, 8 or 16 bars) and BPM. Returns the entry as it is now, null when there is no such filler. */
export function updateFiller(id: string, patch: FillerPatch, by?: FillerBy | string): Song | null {
  const app = useApp.getState();
  const i = app.songs.findIndex((s) => s.id === id && !!s.filler);
  if (i < 0) return null;
  const song = app.songs[i];
  const spec = { ...fillerSpecOf(song) };
  const said: string[] = [];
  let specChanged = false;
  if (patch.name !== undefined) {
    const nm = patch.name.trim();
    if (nm && nm !== song.name) { app.updateSong(i, { name: nm }); markProjectDirty('project'); said.push(`renamed "${nm}"`); }
  }
  if (patch.bars !== undefined) {
    if (!(FILLER_BARS as readonly number[]).includes(patch.bars)) throw new Error(`a filler loops ${FILLER_BARS.join(', ')} bars`);
    if (patch.bars !== spec.bars) { spec.bars = patch.bars; specChanged = true; said.push(`${patch.bars} bar${patch.bars === 1 ? '' : 's'}`); }
  }
  if (patch.bpm !== undefined) {
    if (!Number.isFinite(patch.bpm) || patch.bpm < 30 || patch.bpm > 300) throw new Error('a filler\'s BPM is 30–300');
    const bpm = Math.round(patch.bpm * 100) / 100;
    if (bpm !== spec.bpm) { spec.bpm = bpm; specChanged = true; said.push(`${bpm} BPM`); }
  }
  if (specChanged) {
    setSpec(i, spec);
    retime(useApp.getState().songs[i]);
  }
  if (said.length) log('info', 'filler', `"${song.name}" · ${said.join(' · ')}${by_(by)}`);
  return useApp.getState().songs[i];
}

/** DEFAULT: the filler DECK SYNC FOLLOW falls back to on a track that is not in the set list (exactly one has it). */
export function setDefaultFiller(id: string, by?: FillerBy | string): boolean {
  const app = useApp.getState();
  const list = fillerEntries(app.songs);
  const target = list.find((f) => f.song.id === id);
  if (!target) return false;
  if (target.song.filler?.isDefault) return true;
  for (const f of list) {
    const spec = { ...fillerSpecOf(f.song) };
    if (f.song.id === id) spec.isDefault = true; else delete spec.isDefault;
    useApp.getState().updateSong(f.i, { filler: spec });
  }
  markProjectDirty('project');
  log('info', 'filler', `"${target.song.name}" is the DEFAULT filler — DECK SYNC FOLLOW falls back to it on a track that is not in the set list${by_(by)}`);
  return true;
}

/** TAKE MOODS: the MOODS faders as they are now become the filler's setting (they move there when it starts). */
export function takeFillerMoods(id: string, by?: FillerBy | string): Record<string, number> | null {
  const app = useApp.getState();
  const i = app.songs.findIndex((s) => s.id === id && !!s.filler);
  if (i < 0) return null;
  const moods: Record<string, number> = {};
  for (const m of useMoods.getState().moods) moods[m.id] = Math.round(m.weight * 1000) / 1000;
  const spec = { ...fillerSpecOf(app.songs[i]) };
  if (Object.keys(moods).length) spec.moods = moods; else delete spec.moods;
  setSpec(i, spec);
  const on = useMoods.getState().moods.filter((m) => m.weight > 0).map((m) => `${m.name} ${Math.round(m.weight * 100)} %`);
  log('info', 'filler', `"${app.songs[i].name}" · MOODS taken — ${Object.keys(moods).length ? (on.length ? on.join(', ') : 'every fader at 0') : 'there are no moods yet'}${by_(by)}`);
  return spec.moods ?? null;
}

/** CLEAR MOODS: the filler moves no MOODS fader. */
export function clearFillerMoods(id: string, by?: FillerBy | string): boolean {
  const app = useApp.getState();
  const i = app.songs.findIndex((s) => s.id === id && !!s.filler);
  if (i < 0) return false;
  const spec = { ...fillerSpecOf(app.songs[i]) };
  if (!spec.moods) return true;
  delete spec.moods;
  setSpec(i, spec);
  log('info', 'filler', `"${app.songs[i].name}" · MOODS cleared — it moves no fader${by_(by)}`);
  return true;
}

/**
 * Its TRANSPORT cue on one app: the address sent when it starts (`/composition/columns/3/connect`,
 * `/la/playctrl/timeline/filler/play`); '' = nothing to this app; null = back to the app's PER-SONG default.
 */
export function setFillerCue(id: string, appId: string, address: string | null, by?: FillerBy | string): boolean {
  const song = useApp.getState().songs.find((s) => s.id === id && !!s.filler);
  const app = (useSettings.getState().set.transportApps || []).find((a) => a.id === appId);
  if (!song || !app) return false;
  const own = { ...(app.songAddr?.[id] ?? {}) };
  if (address === null) delete own.play; else own.play = address.trim();
  const songAddr = { ...(app.songAddr ?? {}) };
  if (Object.keys(own).length) songAddr[id] = own; else delete songAddr[id];
  useSettings.getState().updateTransportApp(appId, { songAddr });
  log('info', 'transport', `${app.name} · FILLER "${song.name}" cue → ${address === null ? 'the PER-SONG default' : address.trim() || 'nothing'}${by_(by)}`);
  return true;
}

/** Its value on one app: what {song} becomes for it (a LightAct timeline segment), or its Notch layer index. */
export function setFillerValue(id: string, appId: string, value: string, by?: FillerBy | string): boolean {
  const song = useApp.getState().songs.find((s) => s.id === id && !!s.filler);
  const app = (useSettings.getState().set.transportApps || []).find((a) => a.id === appId);
  if (!song || !app) return false;
  const songValues = { ...(app.songValues ?? {}) };
  if (value.trim()) songValues[id] = value.trim(); else delete songValues[id];
  useSettings.getState().updateTransportApp(appId, { songValues });
  // a Notch app's value is its layer: cleared, there is none (only {song} addresses fall back to the filler's name)
  const said = app.preset === 'notch' ? `layer → ${value.trim() || 'none'}` : `value → ${value.trim() || 'its name'}`;
  log('info', 'transport', `${app.name} · FILLER "${song.name}" ${said}${by_(by)}`);
  return true;
}

const clone = <T,>(o: T): T => JSON.parse(JSON.stringify(o)) as T;

/** DUPLICATE: a copy right under it — its loops, notes, groups, routes and moods (not DEFAULT, not its TRANSPORT cue). */
export function duplicateFiller(id: string, by?: FillerBy | string): Song | null {
  const app = useApp.getState();
  const i = app.songs.findIndex((s) => s.id === id && !!s.filler);
  if (i < 0) return null;
  const src = app.songs[i];
  const nid = newFillerId();
  const spec = { ...fillerSpecOf(src) };
  delete spec.isDefault;
  const names = new Set(app.songs.map((s) => s.name.trim().toLowerCase()));
  let nm = `${src.name} COPY`;
  for (let n = 2; names.has(nm.toLowerCase()); n++) nm = `${src.name} COPY ${n}`;
  const k = useApp.getState().addSong({ id: nid, name: nm, dur: null, bpm: null, nEv: null, source: '', filler: spec }, { activate: false });
  // right under the original
  if (k !== i + 1) useApp.getState().reorderSong(k, i + 1);
  const from: SongData = songDataFor(id);
  const to = songDataFor(nid);
  to.kfTracks = clone(from.kfTracks);
  to.notes = clone(from.notes);
  to.cues = clone(from.cues);
  to.paramGroups = clone(from.paramGroups);
  if (from.kfGroups) to.kfGroups = clone(from.kfGroups);
  to.seeded = true;
  const routes = mappings().filter((m) => m.songId === id).map((m): Omit<Mapping, 'id'> => {
    const { id: _drop, ...rest } = m;
    void _drop;
    return { ...rest, songId: nid, ...(m.response ? { response: clone(m.response) } : {}) };
  });
  if (routes.length) addRoutes(routes);
  markProjectDirty('project');
  log('info', 'filler', `"${src.name}" duplicated → "${nm}" · ${to.kfTracks.length} lane${to.kfTracks.length === 1 ? '' : 's'}, ${routes.length} route${routes.length === 1 ? '' : 's'}${by_(by)}`);
  return useApp.getState().songs.find((s) => s.id === nid) ?? null;
}

/**
 * Remove from set: the filler, its own routes, its TRANSPORT values and its learned MIDI button go (a filler is the show's
 * own — the song library keeps none). Running, the show first goes back to the song before it (its stop cue goes out, its
 * MOODS faders back). The DEFAULT passes to the next filler.
 */
export async function removeFiller(id: string, by?: FillerBy | string): Promise<boolean> {
  const app0 = useApp.getState();
  const song = app0.songs.find((s) => s.id === id && !!s.filler);
  if (!song) return false;
  const wasDefault = defaultFillerIndex() === app0.songs.indexOf(song);
  const songs = await import('./songs');
  if (runningFillerId() === id) {
    // back to the song before it (else the set list's first song); with no song, it just ends — no other filler starts in its place
    const others = app0.songs.filter((s) => s.id !== id && !s.filler);
    const from = useFillers.getState().from;
    const back = others.find((s) => s.id === from) ?? others[0];
    if (back) await songs.activateSong(useApp.getState().songs.indexOf(back));
    // no song, or one that could not take over (no audio to play): the filler just ends
    if (E.songId === id) stopFiller('removed from the set list');
  }
  const i = useApp.getState().songs.findIndex((s) => s.id === id);
  if (i < 0) return false;
  const removed = await songs.removeSong(i);
  if (!removed) return false;
  const own = mappings().filter((m) => m.songId === id);
  if (own.length) setMappings(mappings().filter((m) => m.songId !== id));
  const set = useSettings.getState();
  for (const a of set.set.transportApps || []) {
    if (!a.songAddr?.[id] && !a.songValues?.[id] && !a.songCues?.[id] && !a.songTimelines?.[id]) continue;
    const songAddr = { ...(a.songAddr ?? {}) }; delete songAddr[id];
    const songValues = { ...(a.songValues ?? {}) }; delete songValues[id];
    const songCues = { ...(a.songCues ?? {}) }; delete songCues[id];
    const songTimelines = { ...(a.songTimelines ?? {}) }; delete songTimelines[id];
    set.updateTransportApp(a.id, { songAddr, songValues, songCues, ...(a.songTimelines && { songTimelines }) });
  }
  // [0.58.0] its learned MIDI button (filler:<id>) goes too: nothing it could start is left
  const button = forgetFillerMidi(id);
  if (E.songId !== id) dropSongData(id);
  if (wasDefault) {
    const next = fillerEntries()[0];
    if (next) setDefaultFiller(next.song.id);
  }
  markProjectDirty('project');
  const routes = own.length ? `its ${own.length} route${own.length === 1 ? '' : 's'}` : '';
  const withWhat = [routes, button ? `its MIDI button ${button}` : ''].filter(Boolean).join(' and ');
  log('info', 'filler', `"${song.name}" removed${withWhat ? ` with ${withWhat}` : ''}${by_(by)}`);
  return true;
}

/** DECK SYNC › FILLER FALLBACK: FOLLOW starts the DEFAULT filler on a track that is not in the set list (off: it pauses). */
export function setFillerFallback(on: boolean, by?: FillerBy | string): void {
  if (deckSyncConfig().fillerFallback === on) return;
  setDeckSync({ fillerFallback: on });
  const n = fillerEntries().length;
  log('info', 'deck sync', `FILLER FALLBACK ${on ? `on — a track that is not in the set list starts the DEFAULT filler${n ? '' : ' (the set list has no filler yet: + FILLER makes one)'}` : 'off — a track that is not in the set list pauses the show'}${by_(by)}`);
}

/** Punt: start a filler (by id or name; none = the DEFAULT one). Returns the filler, null when there is none to start. */
export async function startFiller(ref?: unknown, by: FillerBy = 'ui'): Promise<Song | null> {
  const f = fillerByRef(ref);
  if (!f) {
    log('warn', 'filler', ref ? `no filler "${String(ref)}" in the set list` : 'the set list has no filler — SET LIST › + FILLER makes one');
    return null;
  }
  if (runningFillerId() === f.song.id) return f.song;
  const { activateSong } = await import('./songs');
  await activateSong(f.i, { by });
  return runningFiller() ?? f.song;
}

/** SONG (PERFORM, MIDI): back from the running filler to the song before it — else the set list's first song. */
export async function backToSong(by: FillerBy = 'ui'): Promise<Song | null> {
  if (!runningFiller()) return null;
  const songs = useApp.getState().songs;
  const from = useFillers.getState().from;
  let i = from ? songs.findIndex((s) => s.id === from && !s.filler) : -1;
  if (i < 0) i = songs.findIndex((s) => !s.filler);
  if (i < 0) { log('warn', 'filler', 'the set list has no song to go back to'); return null; }
  log('info', 'filler', `back to "${songs[i].name}"${by_(by)}`);
  const { activateSong } = await import('./songs');
  await activateSong(i);
  return useApp.getState().songs[i] ?? null;
}
