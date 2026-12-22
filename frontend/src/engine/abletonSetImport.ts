/**
 * IMPORT A LIVE SET [0.54.0] — a whole Ableton Live Set into the set list, with no bouncing in Live: each of the set's
 * songs (the locators chosen, each running to the next one chosen; the last one to the end of its music [0.56.0])
 * becomes a song of StruKture's. A song already in
 * SET LIST whose name matches the locator takes the import as it is; every other one is rendered from the set's own
 * audio files (engine/abletonRender.ts plans it, the host's renderLiveMix mixes it) into the StruKture home's
 * `Live Sets/<set>` folder and added to the set list. Then each song is loaded in turn and takes the set's tempo,
 * sections, cues, TC offset, notes and lanes (engine/abletonImport.ts, one undo step and one LOG line a song), and the
 * set list is put in the set's order. One LOG line under `ableton` says how the whole set went.
 */
import { alsClock, type AlsLocator, type AlsSet } from './ableton';
import { locatorsInOrder, matchLocator, nameWords, type AlsPart } from './abletonPlan';
import { musicEndBeat, nearSet, planSongMix, resolveSources, type MixSource_ } from './abletonRender';
import { defaultChoice, findSongInSet, importAbleton, ltcStartOf, originIn, sectionSourcesFor, type AlsBy } from './abletonImport';
import type { FindProgress, FindResult } from './abletonFindRun';
import { songChannel } from './channel';
import { useSettings } from '@/settings/settings';
import { E } from './state';
import { useApp, type Song } from '@/store/app';
import { useTransport } from './clock';
import { workspaceGeneration } from './projectStore';
import { usePrefs } from '@/persist/prefs';
import { basename, dirname, fs, join, safeFileName } from '@/persist/fs';
import { invoke, isNative } from '@/bridge/juce';
import { log } from '@/log/log';
import { fmt } from '@/time/smpte';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** a locator that is no song of its own: a stop, a line or sound check, a clips area */
export const NOT_A_SONG = /^\s*(auto ?stop|stop|end|the end|line ?check|sound ?check|soundcheck|.*\bclips?)\s*$/i;

export interface SetSong {
  locator: AlsLocator;
  name: string;
  startBeat: number;
  endBeat: number;
  startSec: number;
  endSec: number;
  /** [0.56.0] no song follows it, and its music ends before the locator after it (`next`; null: the set's end): it ends
   *  at the bar after its last clip heard, and the `leftOut` seconds from there to that locator are not in it */
  endsWithMusic: { next: string | null; leftOut: number } | null;
}

/** the locators an import takes as songs unless told otherwise: every one but a stop, a line check, a clips area */
export function defaultSongLocators(set: AlsSet): string[] {
  return locatorsInOrder(set).filter((l) => l.name.trim() && !NOT_A_SONG.test(l.name)).map((l) => l.id);
}

/** the arrangement's last beat with something in it (a clip's end) */
function lastBeat(set: AlsSet): number {
  let b = 0;
  for (const t of set.tracks) for (const c of [...t.audioClips, ...t.midiClips]) if (!c.disabled && c.end > b) b = c.end;
  return b;
}

/**
 * The songs the chosen locators make, in the set's order: each from its locator to the next chosen one (the locators
 * between are inside it — its cues). The last one — no song follows it — ends with its music [0.56.0]: at the bar after
 * the last clip played there (`audio`, as planSongMix's lastBeat has it), never past the next locator after it (a stop, a line check, a
 * clips area, a song not chosen) nor, with none, the arrangement's last clip; a stretch with nothing heard in it runs
 * to that locator as it did.
 */
export function setSongs(set: AlsSet, chosen: readonly string[], audio: MixSource_ = 'main'): SetSong[] {
  const clock = alsClock(set.tempo);
  const all = locatorsInOrder(set);
  const picked = all.filter((l) => chosen.includes(l.id));
  const end = lastBeat(set);
  const out: SetSong[] = [];
  picked.forEach((l, i) => {
    const song = picked[i + 1];
    const next = song ?? all.find((x) => x.beat > l.beat + 1e-9);
    let endBeat = next ? next.beat : Math.max(end, l.beat);
    if (!(endBeat > l.beat + 1e-6)) return;
    let endsWithMusic: SetSong['endsWithMusic'] = null;
    if (!song) {
      const music = musicEndBeat(set, l.beat, endBeat, audio, clock);
      // (music that is gone a hair past the locator is none: the stretch runs on as it did)
      if (music != null && music > l.beat + 1e-6 && music < endBeat - 1e-6) {
        endsWithMusic = { next: next ? next.name.trim() || `Locator ${next.id}` : null, leftOut: clock.sec(endBeat) - clock.sec(music) };
        endBeat = music;
      }
    }
    out.push({ locator: l, name: l.name.trim() || `Locator ${l.id}`, startBeat: l.beat, endBeat, startSec: clock.sec(l.beat), endSec: clock.sec(endBeat), endsWithMusic });
  });
  return out;
}

/** [0.56.0] how a song that ends with its music says so: "the 18:27.54 on to LINE CHECK left out" */
export const leftOutText = (e: NonNullable<SetSong['endsWithMusic']>): string => `the ${fmt(e.leftOut)} on to ${e.next ?? 'the end of the set'} left out`;

/** where IMPORT A LIVE SET renders a set's songs: the StruKture home's `Live Sets/<set>` (else the set's own folder's) */
export function liveSetFolder(alsPath: string): string {
  const home = usePrefs.getState().home;
  return join(join(home || dirname(alsPath), 'Live Sets'), safeFileName((basename(alsPath) || 'the Live Set').replace(/\.als$/i, ''), 'Live Set'));
}
export const renderPathFor = (alsPath: string, name: string): string => join(liveSetFolder(alsPath), `${safeFileName(name, 'Song')}.wav`);

/**
 * [0.56.0] The length of a set-list song an earlier import rendered from this set, when it is not the set's song's now
 * (0.54.0 ran a last song on to the next locator) — null otherwise. Such a song is never rendered over: it takes the
 * import as it is, and is rendered anew only once it is out of SET LIST.
 */
export function staleRender(s: SetSong, have: Pick<Song, 'source' | 'dur'> | null, alsPath: string): number | null {
  if (!have || have.source !== renderPathFor(alsPath, s.name) || !(have.dur && have.dur > 0)) return null;
  return Math.abs(have.dur - (s.endSec - s.startSec)) > 1 ? have.dur : null;
}

export const staleRenderText = (s: SetSong, was: number): string => `rendered by an earlier import, ${fmt(was)} long — the set's song is ${fmt(s.endSec - s.startSec)} now; remove it from SET LIST and import again to render it anew`;

/** the set-list song a set's song already is: its name has the locator's words, and that locator is the one it matches */
export function setListSongFor(set: AlsSet, s: SetSong, all: readonly Song[]): Song | null {
  // (a FILLER [0.58.0] is no song of a Live Set)
  const songs = all.filter((x) => !x.filler);
  const key = nameWords(s.name).join(' ');
  const same = songs.filter((x) => nameWords(x.name).join(' ') === key);
  if (same.length === 1) return same[0];
  const fits = songs.filter((x) => matchLocator(set.locators, x.name).locator?.id === s.locator.id);
  return fits.length === 1 ? fits[0] : null;
}

export interface LiveSetChoice {
  songs: readonly string[];
  /** 'main': Live's main output; else one audio track's id */
  audio: MixSource_;
  parts: readonly AlsPart[];
  tcStart: string;
  /** [0.56.0] set-list songs left as they are (timecode files FIND & IMPORT brings in from where they are heard) */
  leave?: readonly string[];
}

export interface LiveSetProgress { phase: 'render' | 'add' | 'import' | 'done'; i: number; n: number; current: string }

export interface LiveSetResult {
  file: string;
  folder: string;
  songs: { locatorId: string; name: string; songId: string | null; rendered: boolean; imported: boolean; why?: string; path?: string; left?: string }[];
  rendered: number;
  matched: number;
  /** [0.56.0] songs left to FIND & IMPORT */
  left: number;
  imported: number;
  failed: number;
}

interface RenderAnswer { ok?: boolean; error?: string; path?: string; bytes?: number; missing?: string[]; peak?: number; scaled?: number; ms?: number }

export interface LiveSetDeps {
  render: (plan: unknown) => Promise<RenderAnswer>;
  exists: (path: string) => Promise<boolean>;
  mkdir: (dir: string) => Promise<void>;
  /** add the rendered files to the set list (analysed, in the song library) and wait for them */
  addSongs: (items: { name: string; path: string }[]) => Promise<void>;
  /** make the song at this index the active one and wait for its analysis; false when it did not become active */
  activate: (index: number) => Promise<boolean>;
  order: (names: string[]) => void;
}

async function defaultDeps(): Promise<LiveSetDeps> {
  const { queueImports } = await import('./importQueue');
  const { activateSong } = await import('./songs');
  const { applySetlistOrder } = await import('./setlistOrder');
  return {
    render: (plan) => invoke<RenderAnswer>('renderLiveMix', [JSON.stringify(plan)]),
    exists: async (p) => { try { const st = await fs().stat(p); return st.exists && st.isFile; } catch { return false; } },
    mkdir: (d) => fs().mkdir(d),
    addSongs: (items) => queueImports(items),
    activate: async (i) => {
      const id = useApp.getState().songs[i]?.id;
      if (!id) return false;
      if (useApp.getState().activeSong !== i || E.songId !== id) await activateSong(i);
      // the analysis lands as the activation ends; a song still analysing gets a little longer
      // (another one picked meanwhile, or the show closed: it does not come any more)
      const coming = () => E.songId === id || !useApp.getState().ready;
      for (let k = 0; k < 600 && !(E.songId === id && E.A) && coming(); k++) await new Promise((r) => setTimeout(r, 100));
      return E.songId === id && !!E.A;
    },
    order: (names) => { applySetlistOrder(names.join('\n'), 'the Live Set'); },
  };
}

let running = false;
export const liveSetRunning = () => running;

/** An import takes minutes and belongs to the show it was started in: closed, nothing of it goes into the next one [0.64.0]. */
function showWatch(cancelled?: () => boolean): { closed: () => boolean; stop: () => boolean; stopped: () => string } {
  const show = workspaceGeneration();
  const closed = () => workspaceGeneration() !== show;
  return { closed, stop: () => closed() || !!cancelled?.(), stopped: () => (closed() ? ' · stopped — the show it was for was closed' : cancelled?.() ? ' · stopped before the end' : '') };
}

// ---------- set-list songs cut elsewhere: found in the set [0.56.0] ----------

/**
 * The set-list songs FIND & IMPORT offers: every song but the set's own (rendered from it, or one that starts at its
 * locator) — ticked unless told otherwise when it is a timecode file (music on one channel, LTC on the other) not yet
 * brought in from this set.
 */
export function findCandidates(set: AlsSet, fileName: string, songs: readonly Song[]): { song: Song; tick: boolean; before: number | null }[] {
  return songs.flatMap((song) => {
    if (song.filler) return [];   // a FILLER [0.58.0] has no audio to find in a set
    const at = originIn(set, fileName, song);
    if (at?.atLocator) return [];
    const tc = songChannel(song) !== 'stereo';
    return [{ song, tick: tc && !at, before: at ? at.startBeat : null }];
  });
}

export interface FindImportChoice {
  songs: readonly string[];
  parts: readonly AlsPart[];
  tcStart: string;
}

export interface FindImportResult {
  file: string;
  songs: { songId: string; name: string; found: FindResult | null; imported: boolean; why?: string }[];
  imported: number;
  failed: number;
  weak: number;
}

export interface FindImportDeps {
  activate: (index: number) => Promise<boolean>;
  find: (songId: string) => Promise<FindResult>;
}

/**
 * FIND & IMPORT: each set-list song chosen is loaded in turn, found in the set by ear (FIND IN SET) and given the set's
 * tempo, sections, cues, notes and lanes from where it was heard — each its own undo step and LOG line, one line for
 * the lot. A WEAK match is not imported (it may not be from this set at all): the LOG names it — its IMPORT… checks it
 * by ear or takes a typed bar.
 */
export async function findAndImportSongs(set: AlsSet, alsPath: string, choice: FindImportChoice, o: { by?: AlsBy; onProgress?: (p: LiveSetProgress & { found?: FindProgress }) => void; cancelled?: () => boolean } = {}, deps?: FindImportDeps): Promise<FindImportResult> {
  const tag = o.by === 'mcp' ? ' (mcp)' : '';
  const file = basename(alsPath) || 'the Live Set';
  const refuse = (why: string): never => { log('warn', 'ableton', `${file} · FIND & IMPORT not run — ${why}${tag}`); throw new Error(why); };
  if (running) refuse('a Live Set import is already running');
  if (useTransport.getState().playing) refuse('the show is playing — stop first; each song is loaded in turn');
  if (!deps && !isNative()) refuse('the desktop app renders the set\'s audio to listen to it — this one cannot');
  if (!choice.songs.length) refuse('no song is ticked — tick the set-list songs to find in the set');
  if (!choice.parts.length) refuse('no part is ticked — tick what each song should take from the set');
  let tcStart = choice.tcStart;
  if (choice.parts.includes('tc')) {
    const ok = ltcStartOf(choice.tcStart, useSettings.getState().set.fps);
    if (!ok.ok) refuse(ok.why); else tcStart = ok.tc;
  }
  running = true;
  const watch = showWatch(o.cancelled);
  let k = 0, name = '';
  const progress = (p: LiveSetProgress & { found?: FindProgress }) => { try { o.onProgress?.(p); } catch { /* the dialog's own */ } };
  const d: FindImportDeps = deps ?? {
    activate: (await defaultDeps()).activate,
    find: (songId) => findSongInSet(set, alsPath, songId, { by: o.by, cancelled: watch.stop, onProgress: (f) => progress({ phase: 'import', i: k, n: choice.songs.length, current: name, found: f }) }),
  };
  const result: FindImportResult = { file, songs: [], imported: 0, failed: 0, weak: 0 };
  try {
    for (; k < choice.songs.length; k++) {
      if (watch.stop()) break;
      const songId = choice.songs[k];
      const index = useApp.getState().songs.findIndex((x) => x.id === songId);
      const song = useApp.getState().songs[index];
      name = song?.name ?? songId;
      const row: FindImportResult['songs'][number] = { songId, name, found: null, imported: false };
      result.songs.push(row);
      progress({ phase: 'import', i: k, n: choice.songs.length, current: name });
      const loaded = index >= 0 && await d.activate(index);
      if (watch.closed()) break;
      if (!loaded) { row.why = 'it could not be loaded'; result.failed++; continue; }
      try {
        row.found = await d.find(songId);
        if (watch.closed()) break;
        if (row.found.verdict === 'weak') { result.weak++; row.why = `a WEAK match at ${row.found.label} — not imported: check it by ear with its IMPORT…, or type the bar`; continue; }
        // (the songs brought in so far are the sections' sources too)
        const sources = await sectionSourcesFor(set, file);
        if (watch.closed()) break;
        const { matched, ...c } = defaultChoice(set, useApp.getState().songs[index], null, { startBeat: row.found.startBeat, sources });
        void matched;
        importAbleton(set, songId, { ...c, startBeat: row.found.startBeat, parts: [...choice.parts], tcStart }, { by: o.by, fileName: file, sources, found: row.found });
        row.imported = true;
        result.imported++;
      } catch (e) { if (watch.closed()) break; row.why = (e as Error).message; result.failed++; }
    }
    const stopped = watch.stopped();
    log(result.failed || result.weak ? 'warn' : 'info', 'ableton', `${file} · FIND & IMPORT — ${result.imported} of ${plural(choice.songs.length, 'song')} found in the set and imported${result.weak || result.failed ? ` · not: ${result.songs.filter((x) => x.why).map((x) => `"${x.name}" (${x.why})`).join('; ')}` : ''}${stopped}${tag}`,
      result.songs.filter((x) => x.found).map((x) => `${x.name} at ${x.found!.label} (${x.found!.verdict})`).join(' · ') || undefined);
    progress({ phase: 'done', i: choice.songs.length, n: choice.songs.length, current: '' });
    return result;
  } finally { running = false; }
}

/**
 * Bring a whole Live Set in. `alsPath` is the .als on disk (its folder holds the set's Samples); the songs' audio is
 * rendered there for the ones not in SET LIST. Refused while the show plays (songs are loaded one after another).
 */
export async function importLiveSet(set: AlsSet, alsPath: string, choice: LiveSetChoice, o: { by?: AlsBy; onProgress?: (p: LiveSetProgress) => void; cancelled?: () => boolean } = {}, deps?: LiveSetDeps): Promise<LiveSetResult> {
  const tag = o.by === 'mcp' ? ' (mcp)' : '';
  const file = basename(alsPath) || 'the Live Set';
  const refuse = (why: string): never => { log('warn', 'ableton', `${file} not imported — ${why}${tag}`); throw new Error(why); };
  if (running) refuse('a Live Set import is already running');
  if (useTransport.getState().playing) refuse('the show is playing — stop first; the import loads each song in turn');
  if (!deps && !isNative()) refuse('the desktop app renders the songs from the set\'s audio — this one cannot');
  const songs = setSongs(set, choice.songs, choice.audio);
  if (!songs.length) refuse('no song is chosen — tick the locators that start the set\'s songs');
  if (!choice.parts.length) refuse('no part is ticked — tick what each song should take from the set');
  // (checked before any song is rendered: every song's import would refuse it)
  let tcStart = choice.tcStart;
  if (choice.parts.includes('tc')) {
    const ok = ltcStartOf(choice.tcStart, useSettings.getState().set.fps);
    if (!ok.ok) refuse(ok.why); else tcStart = ok.tc;
  }
  running = true;
  const watch = showWatch(o.cancelled);
  const d = deps ?? (await defaultDeps());
  const progress = (p: LiveSetProgress) => { try { o.onProgress?.(p); } catch { /* the dialog's own */ } };
  const home = usePrefs.getState().home;
  const folder = liveSetFolder(alsPath);
  const result: LiveSetResult = { file, folder, songs: [], rendered: 0, matched: 0, left: 0, imported: 0, failed: 0 };
  try {
    const setDir = dirname(alsPath);
    const existsCache = new Map<string, boolean>();
    const clock = alsClock(set.tempo);
    // 1 · each song: the set-list song it already is, else its audio rendered from the set
    const toAdd: { name: string; path: string }[] = [];
    const usedNames = new Set<string>();
    let madeFolder = false;
    for (let i = 0; i < songs.length; i++) {
      if (watch.stop()) break;
      const s = songs[i];
      // the song by its name — or the song whose audio is this song's render from an earlier import (renamed since):
      // its file is never rendered over under it
      const renderPath = renderPathFor(alsPath, s.name);
      const have = setListSongFor(set, s, useApp.getState().songs) ?? useApp.getState().songs.find((x) => x.source === renderPath) ?? null;
      if (have && choice.leave?.includes(have.id)) { result.songs.push({ locatorId: s.locator.id, name: s.name, songId: null, rendered: false, imported: false, left: have.name }); result.left++; continue; }
      if (have) {
        result.songs.push({ locatorId: s.locator.id, name: s.name, songId: have.id, rendered: false, imported: false });
        result.matched++;
        const was = staleRender(s, have, alsPath);
        if (was != null) log('warn', 'ableton', `${file} · "${have.name}" — ${staleRenderText(s, was)}${tag}`);
        continue;
      }
      progress({ phase: 'render', i, n: songs.length, current: s.name });
      const plan = planSongMix(set, s.startBeat, s.endBeat, choice.audio, clock);
      const paths = [...new Set(plan.sources.flatMap((x) => [nearSet(setDir, x.rel, join), x.abs]).filter(Boolean))];
      for (const p of paths) if (!existsCache.has(p)) existsCache.set(p, await d.exists(p));
      const r = resolveSources(plan, setDir, (p) => existsCache.get(p) === true, join);
      if (!r.sources.length) {
        const why = plan.sources.length ? `none of its ${plural(r.missing.length, 'audio file')} is next to the set (${r.missing.slice(0, 2).join(', ')}…) — keep the .als in its Live project folder, with its Samples` : choice.audio === 'main' ? 'no audio track plays into the main output in it' : `no clip of ${set.tracks.find((t) => t.id === choice.audio)?.name ?? 'its audio track'} plays in it`;
        result.songs.push({ locatorId: s.locator.id, name: s.name, songId: null, rendered: false, imported: false, why });
        result.failed++;
        log('warn', 'ableton', `${file} · "${s.name}" not rendered — ${why}${tag}`);
        continue;
      }
      if (!madeFolder) { await d.mkdir(join(home || dirname(alsPath), 'Live Sets')); await d.mkdir(folder); madeFolder = true; }
      let base = safeFileName(s.name, 'Song');
      // a name not taken in this run, and no file a set-list song plays
      const taken = (b: string) => usedNames.has(b.toLowerCase()) || useApp.getState().songs.some((x) => x.source === join(folder, `${b}.wav`));
      for (let k = 2; taken(base); k++) base = `${safeFileName(s.name, 'Song')} ${k}`;
      usedNames.add(base.toLowerCase());
      const out = join(folder, `${base}.wav`);
      const answer = await d.render({ out, sampleRate: 44100, duration: plan.duration, bits: 24, sources: r.sources.map((x) => ({ path: x.path, gainL: x.gainL, gainR: x.gainR, segments: x.segments.map((g) => [g.outStart, g.outEnd, g.srcStart, g.rate]) })) }).catch((e: Error) => ({ ok: false, error: e.message }) as RenderAnswer);
      if (!answer?.ok) {
        const why = `its audio could not be rendered (${answer?.error || 'no answer'})`;
        result.songs.push({ locatorId: s.locator.id, name: s.name, songId: null, rendered: false, imported: false, why });
        result.failed++;
        log('warn', 'ableton', `${file} · "${s.name}" not rendered — ${why}${tag}`);
        continue;
      }
      const missing = [...r.missing, ...(answer.missing ?? [])];
      log(missing.length ? 'warn' : 'info', 'ableton', `${file} · "${s.name}" rendered from the set — ${fmt(plan.duration)}, ${plural(plan.tracks.length, 'track')}, ${plural(plan.clips, 'clip')}${answer.scaled != null && answer.scaled < 1 ? `, brought down ${(20 * Math.log10(answer.scaled)).toFixed(1)} dB so it does not clip` : ''}${s.endsWithMusic ? ` · it ends with its music, at the bar after its last clip — ${leftOutText(s.endsWithMusic)}` : ''}${missing.length ? ` · ${plural(missing.length, 'file')} not found: ${missing.slice(0, 3).join(', ')}` : ''}${tag}`, [...plan.notes, ...plan.silent.map((x) => `${x.track}: ${x.why}`)].join(' · ') || undefined);
      result.songs.push({ locatorId: s.locator.id, name: s.name, songId: null, rendered: true, imported: false, path: out });
      result.rendered++;
      toAdd.push({ name: s.name, path: out });
    }
    // 2 · the renders into the set list (decoded, analysed and written to the song library, one after another)
    if (toAdd.length && !watch.stop()) {
      progress({ phase: 'add', i: 0, n: toAdd.length, current: toAdd[0].name });
      await d.addSongs(toAdd);
      for (const x of result.songs) {
        if (!x.rendered || !x.path || watch.closed()) continue;
        const sg = useApp.getState().songs.find((y) => y.source === x.path);
        if (sg) x.songId = sg.id; else { x.why = 'it was rendered but not added to SET LIST (see the LOG)'; result.failed++; }
      }
    }
    // 3 · each song loaded in turn, and the set brought into it
    const targets = result.songs.filter((x) => x.songId);
    for (let k = 0; k < targets.length; k++) {
      if (watch.stop()) break;
      const x = targets[k];
      const s = songs.find((y) => y.locator.id === x.locatorId)!;
      progress({ phase: 'import', i: k, n: targets.length, current: x.name });
      const index = useApp.getState().songs.findIndex((y) => y.id === x.songId);
      const loaded = index >= 0 && await d.activate(index);
      if (watch.closed()) break;
      if (!loaded) { x.why = 'it could not be loaded'; result.failed++; continue; }
      const song = useApp.getState().songs[index];
      const { matched, ...c } = defaultChoice(set, song, s.locator.id);
      void matched;
      try {
        // (a song rendered here is the set's stretch from that audio: its length is checked against that audio's music)
        importAbleton(set, song.id, { ...c, locatorId: s.locator.id, parts: [...choice.parts], tcStart, ...(x.rendered && { audio: choice.audio }) }, { by: o.by, fileName: file });
        x.imported = true;
        result.imported++;
      } catch (e) { x.why = (e as Error).message; result.failed++; }
    }
    // 4 · the set list in the set's order
    if (!watch.stop()) {
      const names = result.songs.map((x) => useApp.getState().songs.find((y) => y.id === x.songId)?.name).filter((n): n is string => !!n);
      if (names.length > 1) d.order(names);
    }
    const stopped = watch.stopped();
    log(result.failed ? 'warn' : 'info', 'ableton', `${file} · ${plural(songs.length, 'song')} from the set — ${result.rendered} rendered from its audio (${choice.audio === 'main' ? 'its main mix' : set.tracks.find((t) => t.id === choice.audio)?.name ?? 'one track'}) into ${folder}${result.matched ? `, ${result.matched} already in SET LIST` : ''}${result.left ? `, ${result.left} left to FIND & IMPORT (${result.songs.filter((x) => x.left).map((x) => x.left).join(', ')})` : ''} · ${result.imported} imported${result.failed ? ` · ${result.failed} not: ${result.songs.filter((x) => x.why).map((x) => `"${x.name}" (${x.why})`).join('; ')}` : ''}${stopped}${tag}`);
    progress({ phase: 'done', i: songs.length, n: songs.length, current: '' });
    return result;
  } finally { running = false; }
}
