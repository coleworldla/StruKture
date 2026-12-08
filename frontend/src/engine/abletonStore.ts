/**
 * IMPORT FROM ABLETON LIVE [0.53.0] — the dialog's state: the set read, the song it goes into and what the user
 * chose (the locator the song starts at, the parts, the LTC's start, the tracks). SET LIST › song ⋯ › Import from
 * Ableton Live… and a .als dropped on a song's row open it; a song that is not the active one is loaded first (the
 * import needs its analysis). Nothing changes until IMPORT (engine/abletonImport.ts).
 *
 * The whole set [0.54.0]: SET LIST › ⇣ FROM ABLETON LIVE… (and a .als dropped on SET LIST off any song's row) opens it
 * on the set — its songs, the set-list song each one already is, and IMPORT N SONGS, which renders the others from the
 * set's audio and imports every one (engine/abletonSetImport.ts); a song's IMPORT… goes into its own view, and back.
 *
 * A song cut elsewhere [0.56.0]: its start can be a bar of the set (typed) or where FIND IN SET heard it
 * (engine/abletonFindRun.ts) — run by itself when the dialog opens on a timecode file (music on one channel) or a song
 * whose length does not fit the locator its name matches; such a start leaves TC OFFSET unticked (the song keeps the TC
 * its own LTC gave it). In the set's view, FIND & IMPORT does the same for every set-list song ticked.
 */
import { create } from 'zustand';
import { alsClock, type AlsSet } from './ableton';
import type { AlsChoice, AlsPart, SectionSource } from './abletonPlan';
import { ALS_PARTS, lengthFits, liveBarBeat, matchLocator, songStretch } from './abletonPlan';
import { defaultSongLocators, findAndImportSongs, findCandidates, importLiveSet, type FindImportResult, type LiveSetChoice, type LiveSetProgress, type LiveSetResult } from './abletonSetImport';
import { ALS_ACCEPT, ALS_PICK_FILTER, defaultChoice, findSongInSet, importAbleton, readAlsFile, readAlsPath, sectionSourcesFor, type AbletonImportResult } from './abletonImport';
import type { FindProgress, FindResult } from './abletonFindRun';
import { songChannel } from './channel';
import { loadSong } from './songs';
import { E } from './state';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { pickPath } from '@/settings/devices';
import { songEntry } from './libraryStore';
import { invoke, isNative } from '@/bridge/juce';
import { basename } from '@/persist/fs';
import { log } from '@/log/log';

export interface FindState {
  busy: boolean;
  progress: FindProgress | null;
  result: FindResult | null;
  error: string | null;
}

interface AbletonDialog {
  open: boolean;
  songId: string | null;
  fileName: string;
  set: AlsSet | null;
  choice: AlsChoice | null;
  /** the locators that fit the song's name as well as the best one (the user picks) */
  tied: string[];
  busy: 'reading' | 'importing' | null;
  /** the tracks were ticked for a song whose length was known (else they are, once it is loaded) */
  tracksSet: boolean;
  error: string | null;
  done: AbletonImportResult | null;
  /** [0.54.0] 'set': the whole set; 'song': one song (from the set's view when fromSet) */
  mode: 'song' | 'set';
  fromSet: boolean;
  /** the .als on disk (its folder holds the set's audio); null for a dropped file */
  setPath: string | null;
  setChoice: LiveSetChoice | null;
  setProgress: LiveSetProgress | null;
  setDone: LiveSetResult | null;
  /** [0.56.0] the set-list songs from this set (SECTIONS from set-list songs) */
  sources: SectionSource[];
  /** [0.56.0] FIND IN SET for the song, and whether it runs by itself once the song is loaded */
  find: FindState;
  autoFind: boolean;
  /** [0.56.0] the start as typed (a bar or a time of the set) */
  startText: string;
  /** [0.56.0] the set's view: the set-list songs FIND & IMPORT takes, whether they also take Live's TC, how it went */
  findSongs: string[];
  findTc: boolean;
  findProgress: (LiveSetProgress & { found?: FindProgress }) | null;
  findDone: FindImportResult | null;
}

const NO_FIND: FindState = { busy: false, progress: null, result: null, error: null };
const CLOSED = { open: false, set: null, choice: null, error: null, done: null, busy: null, mode: 'song' as const, fromSet: false, setPath: null, setChoice: null, setProgress: null, setDone: null, sources: [], find: NO_FIND, autoFind: false, startText: '', findSongs: [], findTc: false, findProgress: null, findDone: null };

export const useAbletonImport = create<AbletonDialog>(() => ({ ...CLOSED, songId: null, fileName: '', tied: [], tracksSet: false }));

let setStop = false;
let findStop = false;

export function closeAbletonImport(): void {
  const s = useAbletonImport.getState();
  if (s.busy === 'importing' || s.find.busy) return;
  useAbletonImport.setState({ ...CLOSED });
}

/** a song that is not the active one is loaded (its analysis places the sections, notes and lanes) */
function loadIfNeeded(songId: string): void {
  const app = useApp.getState();
  const i = app.songs.findIndex((s) => s.id === songId);
  if (i >= 0 && i !== app.activeSong) loadSong(i);
}

/**
 * [0.56.0] FIND IN SET runs by itself for a timecode file (its music on one channel, LTC on the other), a song no
 * locator's name matches, or one whose length does not fit the stretch from the locator it matches to the next one —
 * the import's own check (lengthFits): a song that ends with the set's music, the last one before a stop or a line
 * check, fits, and is not found again.
 */
export function shouldAutoFind(set: AlsSet, song: { name: string; dur: number | null; channel?: string }, setPath: string | null): boolean {
  if (!setPath || !isNative()) return false;
  if (songChannel(song) !== 'stereo') return true;
  const m = matchLocator(set.locators, song.name);
  if (!m.locator) return m.tied.length < 2;
  if (!(song.dur && song.dur > 0)) return false;
  const st = songStretch(set, alsClock(set.tempo), m.locator, song.dur);
  return !!st.next && !lengthFits(set, alsClock(set.tempo), st, song.dur);
}

async function openWith(songId: string, fileName: string, read: () => Promise<AlsSet>, setPath: string | null): Promise<void> {
  const song = useApp.getState().songs.find((s) => s.id === songId);
  if (!song) return;
  useAbletonImport.setState({ ...CLOSED, open: true, songId, fileName, tied: [], busy: 'reading', tracksSet: false, setPath });
  loadIfNeeded(songId);
  try {
    const set = await read();
    if (useAbletonImport.getState().songId !== songId || !useAbletonImport.getState().open) return;
    const sources = await sectionSourcesFor(set, fileName).catch(() => [] as SectionSource[]);
    // (closed, or another song or set opened, while the sources were read)
    const now = useAbletonImport.getState();
    if (now.songId !== songId || !now.open || now.fileName !== fileName || now.mode !== 'song') return;
    const c = defaultChoice(set, { ...song, id: song.id }, null, { sources });
    const { matched, ...choice } = c;
    useAbletonImport.setState({ set, choice, sources, tied: matched.tied.length > 1 ? matched.tied.map((l) => l.id) : [], busy: null, tracksSet: !!(song.dur && song.dur > 0), autoFind: shouldAutoFind(set, song, setPath) });
  } catch (e) {
    log('warn', 'ableton', `"${song.name}" · ${fileName} could not be read — ${(e as Error).message}`);
    useAbletonImport.setState({ busy: null, error: `${fileName} could not be read — ${(e as Error).message}` });
  }
}

export function openAbletonPath(songId: string, path: string): Promise<void> {
  return openWith(songId, basename(path), () => readAlsPath(path), path);
}

export function openAbletonFile(songId: string, f: File): Promise<void> {
  return openWith(songId, f.name, () => readAlsFile(f), null);
}

/** SET LIST ⋯ › Import from Ableton Live…: pick the set, then open the dialog. */
export async function pickAbletonImport(songId: string): Promise<void> {
  const song = useApp.getState().songs.find((s) => s.id === songId);
  if (!song) return;
  if (!isNative()) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = ALS_ACCEPT;
    input.onchange = () => { const f = input.files?.[0]; if (f) void openAbletonFile(songId, f); };
    input.click();
    return;
  }
  const path = (await pickPath('file', `The Ableton Live Set "${song.name}" was bounced or cut from (.als)`, songEntry(songId)?.dir || usePrefs.getState().home, ALS_PICK_FILTER)).trim();
  if (path) await openAbletonPath(songId, path);
}

/** the tracks with notes or automation in the song, ticked — for a song whose length was not known when the dialog opened */
export function fillAbletonTracks(): void {
  const s = useAbletonImport.getState();
  const song = useApp.getState().songs.find((x) => x.id === s.songId);
  if (!s.set || !s.choice || !song || !(song.dur && song.dur > 0) || s.tracksSet) return;
  const { noteTrackIds, autoTrackIds, sectionsFrom } = defaultChoice(s.set, song, s.choice.locatorId || null, { startBeat: s.choice.startBeat, sources: s.sources });
  useAbletonImport.setState({ choice: { ...s.choice, noteTrackIds, autoTrackIds, sectionsFrom }, tracksSet: true });
}

/**
 * A new choice: a new start (another locator, or a beat of the set) ticks again the tracks with something in the new
 * stretch and picks the sections' source again; going from a locator to a beat unticks TC OFFSET (the song keeps the TC
 * of its own LTC), and back ticks it again.
 */
export function setAbletonChoice(patch: Partial<AlsChoice>): void {
  const s = useAbletonImport.getState();
  if (!s.choice || s.busy || s.find.busy) return;
  const next: AlsChoice = { ...s.choice, ...patch };
  const moved = ('locatorId' in patch && patch.locatorId !== s.choice.locatorId) || ('startBeat' in patch && (patch.startBeat ?? null) !== (s.choice.startBeat ?? null));
  if (moved && s.set && s.songId) {
    const song = useApp.getState().songs.find((x) => x.id === s.songId);
    if (song) {
      const { matched, ...c } = defaultChoice(s.set, song, next.locatorId || null, { startBeat: next.startBeat ?? null, sources: s.sources });
      void matched;
      const wasBeat = s.choice.startBeat != null, isBeat = next.startBeat != null;
      let parts = next.parts;
      if (!wasBeat && isBeat) parts = parts.filter((p) => p !== 'tc');
      else if (wasBeat && !isBeat && !parts.includes('tc')) parts = ALS_PARTS.filter((p) => parts.includes(p) || p === 'tc');
      useAbletonImport.setState({
        choice: { ...next, noteTrackIds: c.noteTrackIds, autoTrackIds: c.autoTrackIds, sectionsFrom: c.sectionsFrom, parts, ...('sectionsFrom' in patch ? { sectionsFrom: patch.sectionsFrom } : {}) },
        startText: isBeat ? liveBarBeat(s.set, next.startBeat!) : '',
        done: null, error: null,
      });
      return;
    }
  }
  useAbletonImport.setState({ choice: next, done: null, error: null });
}

export function setAbletonStartText(text: string): void {
  useAbletonImport.setState({ startText: text });
}

/** FIND IN SET: the song heard against the set's render; its start where it was heard (on the beat when it is near one) */
export async function runFindInSet(): Promise<void> {
  const s = useAbletonImport.getState();
  if (!s.set || !s.choice || !s.songId || s.busy || s.find.busy) return;
  if (!s.setPath) { useAbletonImport.setState({ find: { ...NO_FIND, error: 'a dropped set carries no folder, and its audio is in the set\'s Samples folder — pick the .als with Import from Ableton Live… instead' } }); return; }
  findStop = false;
  const songId = s.songId;
  useAbletonImport.setState({ autoFind: false, find: { busy: true, progress: null, result: null, error: null } });
  try {
    const r = await findSongInSet(s.set, s.setPath, songId, { near: s.choice.startBeat == null ? s.choice.locatorId || null : null, cancelled: () => findStop, onProgress: (p) => useAbletonImport.setState((x) => ({ find: { ...x.find, progress: p } })) });
    // (STOP: the start stays as it was, whatever the last step heard)
    if (findStop) { useAbletonImport.setState({ find: { ...NO_FIND, error: 'stopped — the start is as it was' } }); return; }
    if (useAbletonImport.getState().songId !== songId) return;
    useAbletonImport.setState({ find: { busy: false, progress: null, result: r, error: null } });
    setAbletonChoice({ startBeat: r.startBeat });
  } catch (e) {
    useAbletonImport.setState({ find: { busy: false, progress: null, result: null, error: (e as Error).message } });
  }
}

export function stopFind(): void {
  findStop = true;
  if (isNative()) void invoke('cancelLiveMix', []).catch(() => undefined);
}

/** the song is loaded and decoded: FIND IN SET can listen to it */
export const songAudible = (songId: string | null): boolean => !!songId && E.songId === songId && !!E.A;

export function runAbletonImport(): void {
  const s = useAbletonImport.getState();
  if (!s.set || !s.choice || !s.songId || s.busy || s.find.busy) return;
  useAbletonImport.setState({ busy: 'importing', error: null });
  try {
    const found = s.find.result && s.choice.startBeat != null && Math.abs(s.find.result.startBeat - s.choice.startBeat) < 1e-6 ? s.find.result : null;
    const done = importAbleton(s.set, s.songId, s.choice, { by: 'ui', fileName: s.fileName, sources: s.sources, found });
    useAbletonImport.setState({ busy: null, done });
    // (the song is one of the set's songs now: the sources know where it sits)
    void sectionSourcesFor(s.set, s.fileName).then((sources) => { if (useAbletonImport.getState().set === s.set) useAbletonImport.setState({ sources }); }).catch(() => undefined);
  } catch (e) {
    useAbletonImport.setState({ busy: null, error: (e as Error).message });
  }
}

// ---------- the whole set [0.54.0] ----------

async function openSetWith(fileName: string, setPath: string | null, read: () => Promise<AlsSet>): Promise<void> {
  useAbletonImport.setState({ ...CLOSED, open: true, mode: 'set', songId: null, fileName, tied: [], busy: 'reading', setPath });
  try {
    const set = await read();
    if (!useAbletonImport.getState().open || useAbletonImport.getState().mode !== 'set') return;
    const findSongs = findCandidates(set, fileName, useApp.getState().songs).filter((x) => x.tick).map((x) => x.song.id);
    useAbletonImport.setState({ set, busy: null, findSongs, setChoice: { songs: defaultSongLocators(set), audio: 'main', parts: [...ALS_PARTS], tcStart: usePrefs.getState().abletonTcStart || '01:00:00:00' } });
    const sources = await sectionSourcesFor(set, fileName).catch(() => [] as SectionSource[]);
    if (useAbletonImport.getState().set === set) useAbletonImport.setState({ sources });
  } catch (e) {
    log('warn', 'ableton', `${fileName} could not be read — ${(e as Error).message}`);
    useAbletonImport.setState({ busy: null, error: `${fileName} could not be read — ${(e as Error).message}` });
  }
}

export function openAbletonSetPath(path: string): Promise<void> {
  return openSetWith(basename(path), path, () => readAlsPath(path));
}

/** a dropped set: read for its songs; the songs it has not got in SET LIST need it picked from disk (its folder) */
export function openAbletonSetFile(f: File): Promise<void> {
  return openSetWith(f.name, null, () => readAlsFile(f));
}

/** SET LIST › ⇣ FROM ABLETON LIVE…: pick a set, then open it on the whole set */
export async function pickAbletonSet(): Promise<void> {
  if (!isNative()) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = ALS_ACCEPT;
    input.onchange = () => { const f = input.files?.[0]; if (f) void openAbletonSetFile(f); };
    input.click();
    return;
  }
  const path = (await pickPath('file', 'An Ableton Live Set (.als) — every song in it comes into the set list', usePrefs.getState().home, ALS_PICK_FILTER)).trim();
  if (path) await openAbletonSetPath(path);
}

export function setLiveSetChoice(patch: Partial<LiveSetChoice>): void {
  const s = useAbletonImport.getState();
  if (!s.setChoice || s.busy) return;
  useAbletonImport.setState({ setChoice: { ...s.setChoice, ...patch }, setDone: null, findDone: null, error: null });
}

export function toggleSetSong(locatorId: string, on: boolean): void {
  const c = useAbletonImport.getState().setChoice;
  if (!c) return;
  setLiveSetChoice({ songs: on ? [...new Set([...c.songs, locatorId])] : c.songs.filter((x) => x !== locatorId) });
}

export function toggleSetPart(part: AlsPart, on: boolean): void {
  const c = useAbletonImport.getState().setChoice;
  if (!c) return;
  setLiveSetChoice({ parts: on ? [...new Set([...c.parts, part])] : c.parts.filter((x) => x !== part) });
}

/** a dropped set carries no folder: its songs' audio (the set's Samples) cannot be found from it */
export const DROPPED_SET_WHY = 'a dropped set carries no folder, and the songs\' audio is in the set\'s Samples folder — pick it with ⇣ FROM ABLETON LIVE… instead';

/** IMPORT N SONGS: render the songs not in SET LIST, add them, and bring the set into every one */
export async function runLiveSetImport(): Promise<void> {
  const s = useAbletonImport.getState();
  if (!s.set || !s.setChoice || s.busy) return;
  if (!s.setPath) { useAbletonImport.setState({ error: DROPPED_SET_WHY }); return; }
  setStop = false;
  useAbletonImport.setState({ busy: 'importing', error: null, setDone: null, findDone: null, setProgress: { phase: 'render', i: 0, n: s.setChoice.songs.length, current: '' } });
  try {
    // (a timecode file ticked for FIND & IMPORT is left to it: imported at its locator it would start a bar or two off)
    const listed = new Set(findCandidates(s.set, s.fileName, useApp.getState().songs).map((x) => x.song.id));
    const leave = s.findSongs.filter((id) => listed.has(id));
    const done = await importLiveSet(s.set, s.setPath, { ...s.setChoice, leave }, { by: 'ui', onProgress: (p) => useAbletonImport.setState({ setProgress: p }), cancelled: () => setStop });
    useAbletonImport.setState({ busy: null, setDone: done, setProgress: null });
  } catch (e) {
    useAbletonImport.setState({ busy: null, error: (e as Error).message, setProgress: null });
  }
}

/** STOP: the song under way finishes, the rest are left */
export function stopLiveSetImport(): void {
  setStop = true;
  findStop = true;
  // the render under way stops at its next piece
  if (isNative()) void invoke('cancelLiveMix', []).catch(() => undefined);
}

/** [0.56.0] a set-list song ticked or unticked for FIND & IMPORT */
export function toggleFindSong(songId: string, on: boolean): void {
  const s = useAbletonImport.getState();
  if (s.busy) return;
  // (kept in SET LIST's order)
  const want = new Set(on ? [...s.findSongs, songId] : s.findSongs.filter((x) => x !== songId));
  useAbletonImport.setState({ findSongs: useApp.getState().songs.map((x) => x.id).filter((id) => want.has(id)), findDone: null, setDone: null });
}

export function setFindTc(on: boolean): void {
  if (!useAbletonImport.getState().busy) useAbletonImport.setState({ findTc: on });
}

/** [0.56.0] FIND & IMPORT N SONGS: each ticked set-list song found in the set by ear and imported from where it was heard */
export async function runFindAndImport(): Promise<void> {
  const s = useAbletonImport.getState();
  if (!s.set || !s.setChoice || s.busy) return;
  // (only the songs the list shows: one brought in at its locator since is no longer one of them)
  const listed = new Set(findCandidates(s.set, s.fileName, useApp.getState().songs).map((x) => x.song.id));
  const songs = s.findSongs.filter((id) => listed.has(id));
  if (!songs.length) return;
  if (!s.setPath) { useAbletonImport.setState({ error: DROPPED_SET_WHY }); return; }
  setStop = false;
  findStop = false;
  const parts = s.setChoice.parts.filter((p) => p !== 'tc' || s.findTc);
  useAbletonImport.setState({ busy: 'importing', error: null, setDone: null, findDone: null, findProgress: { phase: 'import', i: 0, n: songs.length, current: '' } });
  try {
    const done = await findAndImportSongs(s.set, s.setPath, { songs, parts, tcStart: s.setChoice.tcStart }, { by: 'ui', onProgress: (p) => useAbletonImport.setState({ findProgress: p }), cancelled: () => setStop });
    useAbletonImport.setState({ busy: null, findDone: done, findProgress: null });
    const sources = await sectionSourcesFor(s.set, s.fileName).catch(() => [] as SectionSource[]);
    if (useAbletonImport.getState().set === s.set) useAbletonImport.setState({ sources });
  } catch (e) {
    useAbletonImport.setState({ busy: null, error: (e as Error).message, findProgress: null });
  }
}

/** a song's IMPORT… in the set's view: that song's own view, the set kept (BACK TO THE SET returns) */
export function chooseSetSong(songId: string, locatorId: string | null, o: { startBeat?: number | null } = {}): void {
  const s = useAbletonImport.getState();
  const song = useApp.getState().songs.find((x) => x.id === songId);
  if (!s.set || !song || s.busy) return;
  const { matched, ...choice } = defaultChoice(s.set, song, locatorId, { startBeat: o.startBeat ?? null, sources: s.sources });
  void matched;
  if (s.setChoice) choice.tcStart = s.setChoice.tcStart;
  useAbletonImport.setState({ mode: 'song', fromSet: true, songId, choice, tied: [], done: null, error: null, find: NO_FIND, startText: choice.startBeat != null ? liveBarBeat(s.set, choice.startBeat) : '', tracksSet: !!(song.dur && song.dur > 0), autoFind: locatorId == null && o.startBeat == null && shouldAutoFind(s.set, song, s.setPath) });
  loadIfNeeded(songId);
}

export function backToSet(): void {
  const s = useAbletonImport.getState();
  if (!s.fromSet || s.busy || s.find.busy) return;
  useAbletonImport.setState({ mode: 'set', songId: null, choice: null, done: null, error: null, find: NO_FIND });
}
