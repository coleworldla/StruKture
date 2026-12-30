import { validateTempoMap, type TempoRange } from './tempoMap';
/**
 * `.struk` project files and the project folder system.
 *
 * A project always has a location: the start screen makes the user create one
 * under `<home>\Projects\<Name>\<Name>.struk` (or open an existing file)
 * before the workspace unlocks, so Save writes in place, autosave has a target
 * and File › Open Recent works. Songs are identified by their audio
 * fingerprint (schema 3) and their work also lives in the song library
 * (`<home>\Songs\<slug>\`), so opening a project or re-adding a song restores
 * notes, keyframes, cues, sections and the cached analysis without
 * re-analysing.
 *
 * The v1 top-level keys the native bridge and TouchDesigner tooling read
 * (`cues`, `mappings`, `osc`, `setlist`) are written alongside the
 * `strukture` block the desktop app owns.
 */
import { allSongData, E, songDataFor, type Cue, type KfGroup, type KfTrack, type LaneCfg, type ParameterGroup, type SigNote, type SnLane, type Band } from './state';
import type { NotchProfile } from './notchProfiles';
import type { LightActExportPreset } from './lightactTypes';
import type { Section } from './analysis';
import { useApp, type FillerSpec, type Song } from '@/store/app';
import { forgetFillerOrigin, normalizeFillerSpec } from './fillers';
import { defaultSettings, outputsOff, useSettings, type Settings } from '@/settings/settings';
import { DEFAULT_MAPPINGS, flushLoadPins, setMappings, type Mapping, type OscArgType } from './routing';
import type { TcEngine } from './timecode';
import { useCurvePresets, type CurvePreset } from './curves';
import { bumpNotes, clearHistory } from './notes';
import { bumpKeyframes } from './keyframes';
import { bumpCues } from './cues';
import { bumpBands } from './bands';
import type { MidiChan } from './midi';
import { setMoods, type Mood } from './moods';
import type { Fingerprint, StemsMeta } from './library';
import { newerLyrics, type Lyrics } from './lyricsTypes';
import { applyProjectWide, applySongNotch, applySongWork, projectSongOf, projectWideOf, songWorkOf } from './projectApply';
import { cutPartitions, notchKey, songKey, withV1Copies, type NotchPart, type SongPart } from './backupPartitions';
import type { MachineOverlay } from './backupOverlay';
import { hooks as backupHooks } from './backupHooks';
import { backupOn } from './backupGate';
import { markBusy } from './machineHealth';
import { flushSongRecords, forgetUnrestored, heldBack, heldBackWhy, libraryIndex, noteRecordsKeptElsewhere, readAnalysisCache, recordFor, rekeySongRecord, scheduleSongRecordWrite, songEntry, type SongIdentity } from './libraryStore';
import { alternateId, fileId, idFits, settleSongIds } from './songIdentity';
import { dirtyMarks, markProjectClean, markSaveFailed, noteWorkspaceReset, setDirtyHandler, suppressDirty, useProject, workspaceGeneration } from './projectStore';
import { bootStep } from './bootSteps';
import { basename, dirname, exists, fs, join, safeFileName } from '@/persist/fs';
import { ensureHomeLayout, forgetRecent, projectsDir, rememberRecent, resolveHome, usePrefs } from '@/persist/prefs';
import { invoke, isNative } from '@/bridge/juce';
import { log } from '@/log/log';
import { markDirty } from './tick';
import { kfGestureHeld } from './kfView';
import type { DockTree } from '@/dock/tree';
import type { ProjectReuseLibrary, SongReuseData } from './reuseTypes';
import { emptyReuseLibrary, setProjectReuseLibrary } from './reuseLibraryStore';
import { validateReuseLibrary, validateSongReuse } from './reuseValidation';
import { djLinkOf, type DjLink } from './deckMatch';
import type { ResolumeSongTimeline } from './resolumeTimelineTypes';
import type { UnrealSongRecord } from './unrealBridge';
import type { DisguiseSongRecord } from './disguiseBridge';
import type { TdSongRecord } from './tdBridge';
import type { AbletonOrigin } from './abletonOrigin';

export { useProject } from './projectStore';

/**
 * 4: parameter groups, Notch block profiles and LightAct export presets per song (additive — a schema-3 file opens unchanged)
 * 5 [0.23.0]: keyframe BEND modes (`bend:<τ>`) and lane heights (KfTrack.h) — additive: a schema-4 file opens unchanged, and a
 * build before 0.23.0 opening a schema-5 file says it is newer (it plays a bend as a straight line)
 * 6 [0.26.0]: keyframe EASE modes (`ease:<s0>,<s1>`) — additive: a schema-5 file opens unchanged, and a build before 0.26.0
 * opening a schema-6 file says it is newer (it plays and exports an ease as a straight line, and writes the strings back
 * verbatim under schema 5 — so an ease is read from ANY schema, never gated on 6)
 * 7 [0.27.0]: project reuse library, per-song snapshots and detached recipes; older builds still play materialized keys.
 * 8: song-owned Resolume timelines and bindings; older files open with no Resolume placements. The UNREAL BRIDGE record of a
 * song [0.41.0] (`unreal`: its lanes, asset name and bake stamp) is additive under 8: an older build drops it on its next save.
 * 9 [0.42.0]: a route's GATE (`gate`: LENGTH, REPEAT, SEND, ENABLED) and MIDI NOTE routes (`MIDI NOTE n · ch c`) — additive:
 * a schema-8 file opens unchanged, and a build before 0.42.0 opening a schema-9 file says it is newer (it sends a gated
 * route ungated and a MIDI NOTE route not at all)
 * 10 [0.49.0]: KEYFRAMES groups (`keyframeGroups` per song, a lane's `group`) — additive: a schema-9 file opens unchanged,
 * and a build before 0.49.0 opening a schema-10 file says it is newer (it shows every lane ungrouped, sends a MUTEd
 * group's lanes, edits a LOCKed group's, and drops the groups on its next save)
 * The DISGUISE BRIDGE record of a song [0.50.0] (`disguise`: its Designer track, START AT, bindings, LIVE's saved
 * expressions and the last bake) is additive under 10: an older build drops it on its next save.
 * 11 [0.58.0]: FILLER slots — a set-list entry with a `filler` block (loop bars, BPM, DEFAULT, MOODS) and no audio; its
 * lanes, notes and routes are saved as a song's are. Additive: a schema-10 file opens unchanged, and a build before 0.58.0
 * opening a schema-11 file says it is newer (it lists a filler as a song without audio and drops the block on its next save).
 */
export const PROJECT_SCHEMA = 11;
export const PROJECT_EXT = '.struk';

export interface ProjectSong {
  /** 0.27.0: snapshots and detached materialization recipes. */
  reuse?: SongReuseData;
  resolume?: ResolumeSongTimeline;
  /** UNREAL BRIDGE [0.41.0]: the lanes it made or Unreal bound, BAKE's asset name and the last bake's stamp (additive: schema 8 stays) */
  unreal?: UnrealSongRecord;
  /** BLENDER BRIDGE [0.72.0]: the same for Blender (additive: an older build drops it on its next save) */
  blender?: UnrealSongRecord;
  /** DISGUISE BRIDGE [0.50.0]: the Designer track, START AT, the bindings, LIVE's saved expressions, the last bake (additive: schema 10 stays) */
  disguise?: DisguiseSongRecord;
  /** TOUCHDESIGNER BRIDGE: the scene COMP, the target, the bindings, the thumbnail's time, the last bake's stamp (additive: schema 11 stays) */
  touchdesigner?: TdSongRecord;
  /** [0.56.0] where the song sits in the Ableton Live Set it was imported from (additive: schema 10 stays) */
  ableton?: AbletonOrigin;
  id: string;
  title: string;
  audio: { path: string; durationSec: number | null };
  tcOffset: string;
  /** music channel when the file carries timecode on the other side */
  channel?: 'left' | 'right';
  bpm: number | null;
  tempoMap?: TempoRange[];
  /** schema 3: identity of the audio bytes (id = song_<sha256[0:12]>) */
  fingerprint?: Fingerprint;
  sections?: Section[];
  sectionsEdited?: boolean;
  stems?: StemsMeta;
  /** word-timed lyrics from the vocal stem (LYRICS panel) */
  lyrics?: Lyrics;
  /** [0.48.2] when FORGET removed them (no lyrics): newerLyrics keeps none over older ones from the song library */
  lyricsRemovedAt?: string;
  /** DECK SYNC: the rekordbox track this song is */
  dj?: DjLink;
  /** schema 11 [0.58.0]: a FILLER slot (no audio: audio.path '', no fingerprint) */
  filler?: FillerSpec;
}

export interface StruktureBlock {
  /** Project-owned entries only; device libraries never enter a project/package implicitly. */
  reuseLibrary?: ProjectReuseLibrary;
  schema: number;
  savedAt: string;
  /** project display name (schema 3) */
  name?: string;
  songs: ProjectSong[];
  activeSongId: string | null;
  lanes: SnLane[];
  laneCfg: Record<string, LaneCfg>;
  notes: (SigNote & { songId: string })[];
  keyframeTracks: (KfTrack & { songId: string })[];
  /** schema 4: parameters (float / vector) made of a song's keyframe lanes */
  parameterGroups?: (ParameterGroup & { songId: string })[];
  /** schema 4: the Notch block profiles a song's parameters were created from */
  notchProfiles?: (NotchProfile & { songId: string })[];
  /** schema 4: Export to LightAct destinations and bindings per song */
  lightactPresets?: (LightActExportPreset & { songId: string })[];
  /** schema 10 [0.49.0]: KEYFRAMES groups per song (absent when no song has one) */
  keyframeGroups?: (KfGroup & { songId: string })[];
  cues: (Cue & { songId: string })[];
  mappings: Mapping[];
  bands: Band[];
  timecode: { engines: TcEngine[] };
  layouts: { active: string; user: Record<string, DockTree> };
  curvePresets: CurvePreset[];
  settings: Settings;
  /** MIDI panel output channel map (BASS · KICK · SNARE · HAT) */
  midiChans?: MidiChan[];
  /** REALTIME per-lane OSC gains */
  rtGains?: Record<string, number>;
  /** MOODS (keyframe companion): reshaping states with their faders */
  moods?: Mood[];
}

export interface ProjectFile {
  version: 1;
  name: string;
  smpteRate: string;
  setlist: { id: string; title: string; startSec: number; durationSec: number; tcOffsetSec: number; audioSourcePath: string }[];
  /** durationSec: a rekordbox loop's length (ADOPT CUES), else null; color: the cue's own, else '#4ec9e8'; tags: dept, song id, and where it came from [0.40.0] */
  cues: { id: string; name: string; kind: 'point'; timeSec: number; durationSec: number | null; color: string; tags: string[]; enabled: true; notes: string }[];
  mappings: { id: string; enabled: boolean; source: string; sourceType: string; path: string; min: number; max: number; mode: string; argType: OscArgType; destId: null }[];
  strukture: StruktureBlock;
}

const clone = <T,>(o: T): T => JSON.parse(JSON.stringify(o)) as T;

export function projectName(): string {
  const p = useProject.getState();
  if (p.name) return p.name;
  return 'Untitled show';
}

/**
 * The open show as a file. Its pieces are built by projectApply.ts's builders — the ones BACKUP's partitions are made
 * of [0.43.0] — and the v1 copies by backupPartitions.ts' withV1Copies, so a show and its partitions say the same.
 */
export function serializeProject(): ProjectFile {
  const app = useApp.getState();
  const set = useSettings.getState().set;
  const songs = app.songs;
  const notes: StruktureBlock['notes'] = [];
  const keyframeTracks: StruktureBlock['keyframeTracks'] = [];
  const cues: StruktureBlock['cues'] = [];
  const parameterGroups: NonNullable<StruktureBlock['parameterGroups']> = [];
  const notchProfiles: NonNullable<StruktureBlock['notchProfiles']> = [];
  const lightactPresets: NonNullable<StruktureBlock['lightactPresets']> = [];
  const keyframeGroups: NonNullable<StruktureBlock['keyframeGroups']> = [];
  for (const sg of songs) {
    const w = songWorkOf(sg.id, true);
    (w.keyframeGroups ?? []).forEach((g) => keyframeGroups.push({ ...g, songId: sg.id }));
    w.parameterGroups.forEach((g) => parameterGroups.push({ ...g, songId: sg.id }));
    (w.notchProfiles ?? []).forEach((n) => notchProfiles.push({ ...n, songId: sg.id }));
    w.lightactPresets.forEach((x) => lightactPresets.push({ ...x, songId: sg.id }));
    w.notes.forEach((n) => notes.push({ ...n, songId: sg.id }));
    w.keyframeTracks.forEach((t) => keyframeTracks.push({ ...t, songId: sg.id }));
    w.cues.forEach((c) => cues.push({ ...c, songId: sg.id }));
  }
  const active = songs[app.activeSong];
  const strukture: StruktureBlock = {
    schema: PROJECT_SCHEMA,
    savedAt: new Date().toISOString(),
    name: projectName(),
    songs: songs.map(projectSongOf),
    activeSongId: active ? active.id : null,
    lanes: projectWideOf('lanes') as StruktureBlock['lanes'],
    laneCfg: projectWideOf('laneCfg') as StruktureBlock['laneCfg'],
    notes, keyframeTracks, cues,
    parameterGroups, notchProfiles, lightactPresets,
    ...(keyframeGroups.length ? { keyframeGroups } : {}),
    mappings: projectWideOf('mappings') as StruktureBlock['mappings'],
    bands: projectWideOf('bands') as StruktureBlock['bands'],
    timecode: projectWideOf('timecode') as StruktureBlock['timecode'],
    layouts: { active: app.preset, user: clone(app.userLayouts) },
    curvePresets: projectWideOf('curvePresets') as StruktureBlock['curvePresets'],
    reuseLibrary: projectWideOf('reuseLibrary') as StruktureBlock['reuseLibrary'],
    settings: projectWideOf('settings') as StruktureBlock['settings'],
    midiChans: projectWideOf('midiChans') as StruktureBlock['midiChans'],
    rtGains: projectWideOf('rtGains') as StruktureBlock['rtGains'],
    moods: projectWideOf('moods') as StruktureBlock['moods'],
  };
  return withV1Copies(strukture, projectName(), set.fps);
}

export interface LoadReport { songs: number; withAudio: number; notes: number; cues: number; tracks: number; migrated: number; cached: number; pending?: number }

/** What re-attaching a project song yields: decoded audio plus, when known, the file's identity and location. */
export interface ReattachResult { buffer: AudioBuffer | null; fingerprint?: Fingerprint | null; path?: string }
export type Reattach = (song: ProjectSong) => Promise<ReattachResult | AudioBuffer | null>;

function asResult(r: ReattachResult | AudioBuffer | null): ReattachResult {
  if (!r) return { buffer: null };
  if (typeof (r as AudioBuffer).numberOfChannels === 'number') return { buffer: r as AudioBuffer };
  return r as ReattachResult;
}

/** The open show leaves the workspace. `opening`: another one comes in right after it (loadProject); else a new project or none. */
async function resetWorkspace(opening = false) {
  // BEAT GATES / LIVE OVERRIDE [0.42.0]: closing edges to their wires, every sounding note off, every OVERRIDE released —
  // before the next project's routes come in (their ids can repeat this one's)
  const { resetRouteRuntime } = await import('./gateRuntime');
  resetRouteRuntime();
  const { setBuffer } = await import('./clock');
  const { setActiveSong } = await import('./state');
  const { cancelBackgroundLoading } = await import('./songs');
  const { dropImports } = await import('./importQueue');
  // the closed show's AS captures: what was recorded is saved into its songs' folders, then they leave memory — kept,
  // a capture of the closed show was renamed onto the next show's song of that id (a re-keyed one) and took the place
  // of that song's own capture.json at its next save
  const { closeLaneCaptures } = await import('./laneCapture');
  await closeLaneCaptures();
  forgetUnrestored();
  cancelBackgroundLoading();
  dropImports();
  setBuffer(null);
  setActiveSong(null);
  // FILLER [0.58.0]: the timecode hold of the closed show's filler (it lasts while a filler row is the active one), and
  // [0.58.1] the song its ↩ SONG would go back to
  const { forgetFillerTimecodeHold, noteMtcOutOff, syncNative } = await import('./timecode');
  const { whileApplying } = await import('./backupOverlay');
  forgetFillerTimecodeHold();
  forgetFillerOrigin();
  // (from here to the end nothing waits: a save asked for before this line holds the closed show, one after it the next)
  noteWorkspaceReset();
  allSongData().clear();
  // the closed show's undo and redo go with it: a song has the same id in every project (its audio's SHA-256), and
  // Ctrl+Z in the next one gave back the closed show's notes and keys
  clearHistory();
  setMoods([]);
  // the closed show's own ☆ presets go with it — they stayed shown as the project's, and CREATE wrote them into the new
  // show [0.23.1]; the device's ★ are the device's and stay
  useCurvePresets.getState().setProject([]);
  setProjectReuseLibrary(emptyReuseLibrary());
  // the closed show's routes go with it: they stayed for the start screen and the next new project, where a route for
  // every song went on sending to the closed show's receivers. A new project has the example routes; a show being opened
  // has none until its own come in (loadProject), so no route sends while its audio decodes
  setMappings(opening ? [] : DEFAULT_MAPPINGS());
  // the closed show's outputs go off for a new project. A show being opened brings its own switches: until they come in
  // the outputs stay as they are, so timecode both shows send has no gap
  const was = useSettings.getState().set;
  const set = opening ? was : outputsOff(was);
  // (not this computer's choice of an MTC port: BACKUP keeps the one it has)
  void whileApplying(() => {
    // what the closed show's CREATE NOTCH PROJECT sent: a song in both shows would have its lanes left out of the next one
    useSettings.setState({ set: { ...set, notchOsc: defaultSettings().notchOsc } });
  });
  if (set !== was) {
    noteMtcOutOff(was.mtcOut);
    void syncNative();
    log('info', 'project', 'timecode outputs, cue outputs and transport apps are off · a new project starts without them, a show turns its own on when it opens');
  }
  useApp.setState({ songs: [], activeSong: 0, ready: true, snSel: null, snCards: [], cueCards: [], ntMenu: null, edMenu: null, kfMenu: null, songMenu: -1, tcEditSong: -1 });
}

/**
 * How loadProject is asked to install a file. `path`: where it lives (the window title, Save, Open Recent). The rest is
 * BACKUP's full sync [0.43.0] (a STANDBY opening the LIVE computer's show): `overlay` lays this computer's machine keys
 * over the file's settings before they apply, `relocate` points each song's audio and stems at this computer's files,
 * `keepMachinePath` its LightAct projects, `keepLayouts` leaves this computer's layouts, `showId` is the show's id
 * on both computers (a normal open makes a new one, a full sync keeps the LIVE computer's), and `keepIds` keeps the
 * file's song ids as they are (the LIVE computer's are the show's: no id settles, no library record is re-keyed).
 */
export interface LoadOpts {
  path?: string;
  overlay?: MachineOverlay | null;
  relocate?: (s: ProjectSong) => ProjectSong;
  keepMachinePath?: (songId: string, presetId: string, main: string) => string;
  keepLayouts?: boolean;
  showId?: string;
  keepIds?: boolean;
}

/** A show was opened, created, imported or closed [0.43.0]: BACKUP's copy keys its show id on it ('' path: none open). */
export interface ShowOpened { path: string; name: string; showId?: string; closed?: boolean }
const showListeners = new Set<(s: ShowOpened) => void>();
export function onShowOpened(fn: (s: ShowOpened) => void): () => void {
  showListeners.add(fn);
  return () => { showListeners.delete(fn); };
}
function noteShowOpened(s: ShowOpened): void {
  for (const fn of showListeners) { try { fn(s); } catch { /* a listener never blocks an open */ } }
}

/**
 * Install a project. Songs are listed with their stored paths; audio is only
 * re-attached when the host can read the path (`reattach`), otherwise the song
 * waits for Relink. Song ids migrate to fingerprint ids (schema ≤ 2 files)
 * whenever the audio can be hashed, and cached analysis from the song library
 * is used so no song is re-analysed on open. Steps 3 and 4 are projectApply.ts'
 * helpers (BACKUP applies a show in place through the same code [0.43.0]); the
 * open is a busy interval of its own (machineHealth `project`: a BACKUP's watch
 * never takes a project opening for a stalled page).
 */
export async function loadProject(input: ProjectFile, reattach?: Reattach, opts: LoadOpts = {}): Promise<LoadReport> {
  const fromLibrary: string[] = [];   // songs whose lyrics came from the song library (newer than the show's) [0.48.2]
  // BACKUP's full sync: each song's audio and stems at this computer's files before anything reads them
  const file = opts.relocate && Array.isArray(input?.strukture?.songs) ? { ...input, strukture: { ...input.strukture, songs: input.strukture.songs.map(opts.relocate) } } : input;
  const p = file.strukture;
  if (!p || typeof p.schema !== 'number') throw new Error('not a StruKture desktop project (missing strukture block)');
  // Reject malformed tempo edits before resetting the currently open workspace. (Changes past a song's end are no reason
  // to refuse a show: applySongWork leaves them out [0.64.0].)
  for (const s of p.songs) if (s.tempoMap) validateTempoMap(s.tempoMap, Infinity);
  if (p.reuseLibrary) { const r = validateReuseLibrary(p.reuseLibrary); if (!r.ok) throw new Error(`Invalid reuse library: ${r.error}`); }
  for (const s of p.songs) if (s.reuse) { const r = validateSongReuse(s.reuse); if (!r.ok) throw new Error(`Invalid reuse work for ${s.title}: ${r.error}`); }
  if (p.schema > PROJECT_SCHEMA) log('warn', 'project', `project schema ${p.schema} is newer than this build (${PROJECT_SCHEMA}) — what it does not know it plays as written or as a straight line; update StruKture on this machine`);
  const prog = (progress: number, stage: string) => useProject.setState({ progress, stage });
  useProject.setState({ loading: true, progress: 0.02, stage: 'reading the project' });
  const busyDone = markBusy('project', `opening "${p.name || file.name || (opts.path ? basename(opts.path, true) : 'a show')}"`);
  const applyOpts = { overlay: opts.overlay ?? null, keepMachinePath: opts.keepMachinePath };
  let pendingCount = 0;
  let migrated = 0;
  let cached = 0;
  let withAudio = 0;
  let songs: Song[] = [];
  const closing = useProject.getState();
  const from = workspaceGeneration();
  try {
    await suppressDirty(async () => {
      await resetWorkspace(true);
      const app = useApp.getState();
      // 1. audio + identity: only the active song is decoded before the workspace shows. Every other song
      //    (which already carries a fingerprint identity) stays on disk and decodes when it is activated —
      //    decoding a whole set list up front held gigabytes of float audio in the WebView and crashed it.
      prog(0.08, `listing ${p.songs.length} song${p.songs.length === 1 ? '' : 's'}`);
      const storedActive = (p.activeSongId && p.songs.some((s) => s.id === p.activeSongId)) ? p.activeSongId : p.songs[0]?.id;
      // FILLER [0.58.0]: a show saved while a filler was the active entry (or one that starts with a filler) opens on the
      // set list's first song instead (below) — that song is the one decoded now, not deferred like the rest
      const activeStored = p.songs.find((s) => s.id === storedActive)?.filler ? (p.songs.find((s) => !s.filler)?.id ?? storedActive) : storedActive;
      const resolved: ReattachResult[] = [];
      const deferred: boolean[] = [];
      for (const s of p.songs) {
        // FILLER [0.58.0]: no audio to find
        if (s.filler) { deferred.push(false); resolved.push({ buffer: null }); continue; }
        const defer = !!reattach && !!s.fingerprint?.sha256 && s.id !== activeStored;
        deferred.push(defer);
        if (!defer && reattach) prog(0.12, `decoding ${s.title}`);
        resolved.push(defer ? { buffer: null, fingerprint: s.fingerprint || null, path: s.audio?.path || '' } : reattach ? asResult(await reattach(s).catch(() => null)) : { buffer: null });
      }
      pendingCount = deferred.filter(Boolean).length;
      prog(0.55, 'restoring notes, keyframes and cues');
      // 2. final ids (songIdentity.ts rule 5): a stored id that names the song's bytes stays, whatever the set order —
      //    the file's id, or the alternate a song got when another song of the set had that one. A stored id that does
      //    not (a legacy id, an older build's kept id of other bytes) takes settledIdFor's id — the file's, or an
      //    alternate derived from the stored id — with its record re-keyed in place (2b). Only a song a song.json the
      //    library cannot read may be the record of is not `movable` (libraryStore.heldBack: its title, its file's name,
      //    its ids, its fingerprint): where that record is cannot be told, and its stored id stays — every other song
      //    settles as if the library were read in full. `own`: the library holds the song's record under its stored
      //    id; `libraryHas`: a record of a pair
      const shas = p.songs.map((s, i) => s.fingerprint?.sha256 || resolved[i].fingerprint?.sha256 || null);
      if (shas.some(Boolean)) await libraryIndex().catch(() => undefined);
      const libraryHas = (id: string, sha: string) => !!recordFor(id, sha);
      const holding = p.songs.map((s, i) => {
        const sha = shas[i];
        if (!sha || idFits(s.id, sha) || opts.keepIds) return [];
        return heldBack([s.title, s.audio?.path ? basename(s.audio.path, true) : ''], [s.id, fileId(sha), alternateId(sha, new Set(), s.id)], [sha]);
      });
      // (BACKUP's full sync keeps the LIVE computer's ids: every one stays, so nothing below re-keys a record [0.43.0])
      const finalIds = opts.keepIds ? p.songs.map((s) => s.id)
        : settleSongIds(p.songs.map((s, i) => ({ id: s.id, sha: shas[i], movable: !holding[i].length, own: !!shas[i] && libraryHas(s.id, shas[i]!) })), libraryHas);
      for (const [i, s] of p.songs.entries()) {
        if (holding[i].length && finalIds[i] === s.id) log('warn', 'project', `"${s.title}" keeps its stored id ${s.id} — it does not name the song's audio, but ${heldBackWhy(holding[i])}; its record is re-keyed on an open once that file can be read`);
      }
      // 2b. a song whose id changed has its own library record re-keyed where it is — only the id in its song.json (and
      //     in a copy of it in another folder) changes; the folder, its caches, capture and stems stay (libraryStore.ts
      //     rekeySongRecord). Never a merge into another folder nor a retired one at open. Done before the set list is
      //     made: a re-key that does not go through (a song.json locked or read-only at that moment, or a file that
      //     cannot be read found by the re-key's own look) gives the song its stored id back — its record is still under
      //     it, so it finds its folder this session and the next open tries again. Kept on the new id, it found no
      //     record, and its first write made a second folder for it. A stored id another song of the set kept (a damaged
      //     file) cannot be given back: no folder is made for the song this session (noteRecordsKeptElsewhere). The
      //     project is not marked unsaved for any of it: the id is derived from the stored one, so an open that is never
      //     saved, a Save As copy and an older .struk of the show all settle on the same id and find the same folder
      const elsewhere: { who: SongIdentity; from: string; dir: string }[] = [];
      for (const [i, s] of p.songs.entries()) {
        const sha = shas[i];
        // (a song that cannot move took a new id only where its record already is: nothing to write for it)
        if (!sha || finalIds[i] === s.id || holding[i].length) continue;
        const own = recordFor(s.id, sha);
        // a pair another song of the set kept (the same song twice in a damaged file) is that song's record
        if (finalIds.some((x, j) => j !== i && x === s.id && shas[j] === sha)) continue;
        const r = await rekeySongRecord({ id: s.id, sha }, finalIds[i]);
        if (r.outcome !== 'refused' && r.outcome !== 'failed') continue;
        if (!finalIds.some((x, j) => j !== i && x === s.id)) {
          log('warn', 'project', `"${s.title}" keeps its stored id ${s.id} this time — its library record could not be re-keyed to ${finalIds[i]} (${r.why ?? 'not written'}); it stays where it is and is re-keyed on the next open`);
          finalIds[i] = s.id;
        } else if (own) {
          elsewhere.push({ who: { id: finalIds[i], sha }, from: s.id, dir: own.dir });
          log('warn', 'project', `"${s.title}" · its library record (${own.dir}) could not be re-keyed to ${finalIds[i]}, and its stored id ${s.id} is another song's in this set — no song folder is made for it until the show opens again`);
        }
      }
      // a song that could not move and was renamed (its stored id another song's: a damaged file) keeps no folder of its own either
      for (const [i, s] of p.songs.entries()) {
        const sha = shas[i];
        const own = sha && finalIds[i] !== s.id && holding[i].length && !recordFor(finalIds[i], sha) ? recordFor(s.id, sha) : null;
        if (own && !elsewhere.some((k) => k.who.id === finalIds[i])) elsewhere.push({ who: { id: finalIds[i], sha: sha! }, from: s.id, dir: own.dir });
      }
      noteRecordsKeptElsewhere(elsewhere);
      const idMap = new Map<string, string>();
      p.songs.forEach((s, i) => {
        const id = finalIds[i];
        if (id !== s.id) migrated++;
        idMap.set(s.id, id);
      });
      // each entry its own final id: two entries under one stored id (a damaged file) are two songs, as step 2 settled them
      songs = p.songs.map((s, i) => ({
        id: finalIds[i], name: s.title, dur: s.audio?.durationSec ?? null, bpm: s.bpm ?? null, nEv: null, tcOffset: s.tcOffset || '00:00:00:00',
        channel: s.channel === 'left' || s.channel === 'right' ? s.channel : undefined,
        source: resolved[i].path || s.audio?.path || '',
        fingerprint: s.fingerprint ? { ...s.fingerprint } : resolved[i].fingerprint || undefined,
        missing: !s.filler && !resolved[i].buffer && !deferred[i],
        dj: djLinkOf(s.dj),
        ...(s.filler ? { filler: normalizeFillerSpec(s.filler) ?? undefined } : {}),
        jobs: { stems: '—', analyze: '—', midi: '—', cues: '—' },
      }));
      useApp.setState({ songs, activeSong: 0, ready: true });
      // 3. per-song work from the project file (projectApply.ts: the steps BACKUP applies a song's partitions with)
      const bySong = cutPartitions(file, new Set(p.songs.flatMap((s) => [songKey(s.id), notchKey(s.id)])));
      p.songs.forEach((s, i) => {
        const id = songs[i].id;
        // the file's own entry (its audio as resolved above: the set list already has it, as step 2 made it) — each entry's
        // own: the partition of a stored id two entries share carries the last one's
        applySongWork(id, { ...(bySong.get(songKey(s.id)) as SongPart), song: s }, { keepMachinePath: applyOpts.keepMachinePath, keepEntry: true });
        applySongNotch(id, bySong.get(notchKey(s.id)) as NotchPart);
        const d = songDataFor(id);
        d.buffer = resolved[i].buffer;
        if (d.buffer) withAudio++;
      });
      // 4. project-wide state
      applyProjectWide({
        lanes: p.lanes, laneCfg: p.laneCfg, bands: p.bands, mappings: p.mappings, timecode: p.timecode, curvePresets: p.curvePresets,
        reuseLibrary: p.reuseLibrary, ...(p.settings ? { settings: p.settings } : {}), midiChans: p.midiChans, rtGains: p.rtGains, moods: p.moods,
      }, { overlay: applyOpts.overlay, remap: idMap });
      E.anSel = E.bands[0]?.id ?? 'b1';
      if (p.layouts && !opts.keepLayouts) { useApp.setState({ userLayouts: clone(p.layouts.user || {}) }); app.choosePreset(p.layouts.active || 'STUDIO'); }
      // 5. cached analysis from the song library (never re-analyse a known song) — the record of each song's identity.
      //    While BACKUP is on the LIVE computer's analysis of a song (the mirror cache) wins over the library's own
      //    [0.43.0]; a STANDBY takes none of its own (backupHooks.mayAnalyse)
      if (songs.some((s) => s.fingerprint)) {
        prog(0.62, 'reading the song library');
        await libraryIndex();
        // [0.48.2] each song's lyrics: the newer of the show's copy and the song library's (newerLyrics). Before, the show's
        // always won, and activating the song wrote it back over lyrics TIME TO VOICE had timed since. A STANDBY keeps the
        // show's: the LIVE computer's lyrics come with the copy (as its analysis does)
        fromLibrary.length = 0;
        for (const s of songs) {
          if (!s.fingerprint || !backupHooks.mayAnalyse(s.id)) continue;
          const rec = songEntry(s.id)?.record;
          const lib = rec?.lyrics;
          const d = songDataFor(s.id);
          // [0.64.0] stems the show does not know of: they were ready after it closed, or another show made them. (Not
          // marked unsaved for them: every open finds them again.)
          if (!d.stems && rec?.stems?.files && (rec.stems.channel || 'stereo') === (s.channel ?? 'stereo')) {
            d.stems = { ...clone(rec.stems), buffers: {}, curves: {} };
            log('info', 'stems', `"${s.name}" · ${Object.keys(rec.stems.files).length} separated stems from the song library`);
          }
          if (newerLyrics(d.lyrics, lib, d.lyricsRemovedAt) === 'library') { d.lyrics = clone(lib as Lyrics); d.lyricsRemovedAt = undefined; fromLibrary.push(s.name); }
        }
        if (fromLibrary.length) log('info', 'lyrics', `${fromLibrary.length === 1 ? `"${fromLibrary[0]}"'s lyrics` : `the lyrics of ${fromLibrary.length} songs`} from the song library, newer than the show's copy${fromLibrary.length > 1 ? ` (${fromLibrary.join(', ')})` : ''} — save the show to keep them in it`);
        let k = 0;
        for (const s of songs) {
          k++;
          const d = songDataFor(s.id);
          if (!d.buffer || d.analysis) continue;
          prog(0.62 + 0.2 * (k / songs.length), `restoring analysis ${k}/${songs.length}`);
          const channel = s.channel === 'left' || s.channel === 'right' ? s.channel : undefined;
          const mirrored = backupOn() && backupHooks.analysisFor && s.fingerprint ? await backupHooks.analysisFor(s.id, s.fingerprint.sha256, channel).catch(() => null) : null;
          if (mirrored) { d.analysis = mirrored; cached++; continue; }
          if (!backupHooks.mayAnalyse(s.id)) continue;
          const entry = songEntry(s.id);
          if (!entry) continue;
          const A = await readAnalysisCache(entry).catch(() => null);
          if (A) { d.analysis = A; cached++; }
        }
      }
      let activeIdx = Math.max(0, songs.findIndex((s) => s.id === idMap.get(p.activeSongId || '')));
      // FILLER [0.58.0]: a show never opens with a filler running (it would send its cue and move MOODS faders by itself):
      // the set list's first song is loaded instead — and none, with only fillers in it
      if (songs[activeIdx]?.filler) { const k = songs.findIndex((s) => !s.filler); if (k >= 0) activeIdx = k; }
      const { activateSong } = await import('./songs');
      // a STANDBY's full sync: its follower drives the transport, and this activation is the copy's own (X21)
      const { transportOwner } = await import('./clock');
      if (songs.length && !songs[activeIdx].filler && songDataFor(songs[activeIdx].id).buffer) { prog(0.86, `activating ${songs[activeIdx].name}`); await activateSong(activeIdx, { mirror: transportOwner() === 'mirror' }); }
      prog(0.98, 'ready');
      bumpNotes(); bumpKeyframes(); bumpCues(); bumpBands(); markDirty();
    });
  } catch (e) {
    // the workspace is this file's by now, half of it: left under the path of the show before it, the next autosave wrote
    // it over that show [0.64.0]
    if (workspaceGeneration() !== from) await closeShow(closing.path ? `"${closing.name}" was closed for the show that did not open — its file is as it was last saved (${closing.path})` : '').catch(() => undefined);
    throw e;
  } finally {
    useProject.setState({ loading: false, progress: 1, stage: '' });
    busyDone();
  }
  const name = p.name || (opts.path ? basename(opts.path, true) : file.name) || 'Untitled show';
  if (opts.path) {
    markProjectClean(opts.path, name);
    rememberRecent(opts.path);
    void syncNativeProject(opts.path);
  } else {
    // no location yet (browser import, tests): the state now matches the file
    useProject.setState((s) => ({ name, dirty: false, rev: s.rev + 1 }));
  }
  // [0.48.2] lyrics taken from the song library are not in the file yet: the show is unsaved until it holds them
  if (fromLibrary.length) useProject.setState((s) => ({ dirty: true, rev: s.rev + 1 }));
  noteShowOpened({ path: opts.path ?? '', name, ...(opts.showId ? { showId: opts.showId } : {}) });
  updateWindowTitle();
  flushLoadPins();   // routes pinned to the first active song during the load get saved, not re-pinned next launch [0.17.49]
  const pending = pendingCount;
  const report: LoadReport = { songs: songs.length, withAudio, notes: (p.notes ?? []).length, cues: (p.cues ?? []).length, tracks: (p.keyframeTracks ?? []).length, migrated, cached, pending };
  // (FILLER slots [0.58.0] are entries, not songs: counted apart, as SET LIST's header counts them)
  const fillers = songs.filter((s) => s.filler).length;
  log('info', 'project', `opened "${name}" · ${report.songs - fillers} songs (${report.withAudio} decoded${cached ? `, ${cached} from the library cache` : ''}${pending ? `, ${pending} on disk — they decode when activated` : ''})${fillers ? ` · ${fillers} filler${fillers === 1 ? '' : 's'}` : ''} · ${report.notes} notes · ${report.tracks} tracks · ${report.cues} cues${migrated ? ` · migrated ${migrated} song id${migrated === 1 ? '' : 's'} to fingerprints` : ''}`);
  if (reattach) { const { prepareRemainingAudio } = await import('./songs'); void prepareRemainingAudio(reattach); }
  if (p.schema < PROJECT_SCHEMA) log('info', 'project', `schema ${p.schema} → ${PROJECT_SCHEMA} on next save`);
  return report;
}

// ---------- window title / native sync ----------

export function updateWindowTitle(): void {
  const s = useProject.getState();
  const title = s.started ? `${s.name || 'Untitled show'}${s.dirty ? ' •' : ''} — StruKture` : 'StruKture';
  try { document.title = title; } catch { /* no DOM */ }
  if (isNative()) invoke('setWindowTitle', [title]).catch(() => undefined);
}

async function syncNativeProject(path: string): Promise<void> {
  if (!isNative()) return;
  try { await invoke('setCurrentProject', [path]); } catch { /* older host */ }
}

function pushRecentToNative(): void {
  if (!isNative()) return;
  invoke('setRecentProjects', [usePrefs.getState().recent]).catch(() => undefined);
}

// ---------- save ----------

/** the save being written, or the last of those waiting for it (null: none) */
let lastSave: Promise<boolean> | null = null;
/** Every save asked for so far is over (written or failed). */
async function savesLanded(): Promise<void> {
  while (lastSave) await lastSave;
}

/**
 * Write the project to `path` (atomic, rolling .bak) and make it the current project. The show is taken as it is when
 * this is called; the writes go one after another, so two saves of a show land in the order they were asked for. What
 * changed while it was being written is not in the file: the show stays unsaved, with an autosave on its way. A save
 * that lands after its show was closed says nothing about the show open since [0.64.0].
 */
export async function saveProjectTo(path: string, opts: { quiet?: boolean; /** the autosave's own: the same failure again is no new LOG line */ auto?: boolean } = {}): Promise<boolean> {
  // compact on purpose: the pretty-printed form of a 2,000-note project was 0.9 MB (2.3 × the content) and
  // every autosave pushes it through the bridge; readers do not care about the whitespace
  const file = serializeProject();
  // BACKUP [0.43.0]: the copy's publisher cuts its big partitions (the Notch profiles) from this snapshot, never again
  try { backupHooks.onSerialized(file); } catch { /* the copy never stops a save */ }
  const json = JSON.stringify(file);
  const marks = dirtyMarks();
  const show = workspaceGeneration();
  const write = async (): Promise<boolean> => {
    // an autosave that waited behind a Save As: the show lives in the new file now, and its autosave goes there
    if (opts.auto && workspaceGeneration() === show && useProject.getState().path !== path) return false;
    try {
      await fs().writeText(path, json, true);
    } catch (e) {
      const msg = (e as Error)?.message || String(e);
      const p = useProject.getState();
      const again = !!opts.auto && p.lastSaveError === msg;
      if (!again) log('error', 'project', `save failed · ${msg}`);
      if (workspaceGeneration() !== show) return false;
      // kept in the project store until a save goes through: SHOW CHECK reads it there, not from the LOG (which can be cleared)
      markSaveFailed(msg);
      if (p.path === path) retryAutosave();
      return false;
    }
    if (!opts.quiet) log('info', 'project', `saved → ${path}`);
    if (workspaceGeneration() !== show) return true;
    failedSaves = 0;
    const changed = dirtyMarks() !== marks;
    markProjectClean(path, basename(path, true), changed);
    if (changed && !autosaveTimer) scheduleAutosave();
    rememberRecent(path);
    pushRecentToNative();
    updateWindowTitle();
    void syncNativeProject(path);
    void flushSongRecords();
    return true;
  };
  const turn: Promise<boolean> = (lastSave ? lastSave.then(write) : write()).catch((e: Error) => { log('error', 'project', `save · ${e?.message || String(e)}`); return false; })
    .finally(() => { if (lastSave === turn) lastSave = null; });
  lastSave = turn;
  return turn;
}

/** Ctrl+S while a show is opening: what is in memory is neither show yet. */
function savedWhileOpening(): boolean {
  if (!useProject.getState().loading) return false;
  log('warn', 'project', 'not saved — a show is opening; save again once it is open');
  return true;
}

/** Save in place; asks for a location when the project has none yet. */
export async function saveProject(): Promise<boolean> {
  if (savedWhileOpening()) return false;
  const p = useProject.getState();
  if (p.path) return saveProjectTo(p.path);
  return saveProjectAs();
}

/** Save under a new name / folder (native dialog, or a name prompt in the browser). */
export async function saveProjectAs(): Promise<boolean> {
  const home = await ensureHomeLayout();
  const cur = useProject.getState();
  const suggested = safeFileName(cur.name || 'Untitled show') + PROJECT_EXT;
  let path = '';
  if (isNative()) {
    try {
      const r = await invoke<string>('pickSaveFile', ['Save project as', '*.struk', cur.path ? dirname(cur.path) : projectsDir(home), suggested]);
      path = typeof r === 'string' ? r.trim() : '';
    } catch (e) { log('error', 'project', `save as · ${(e as Error).message}`); return false; }
    if (!path) { log('info', 'project', 'save as cancelled'); return false; }
    if (!path.toLowerCase().endsWith(PROJECT_EXT)) path += PROJECT_EXT;
  } else {
    const name = window.prompt('Project name', cur.name || 'Untitled show');
    if (name == null || !name.trim()) { log('info', 'project', 'save as cancelled'); return false; }
    const safe = safeFileName(name);
    path = join(projectsDir(home), safe, safe + PROJECT_EXT);
  }
  if (savedWhileOpening()) return false;
  return saveProjectTo(path);
}

/**
 * Start screen › CREATE: a new, empty project at `<dir>\<Name>\<Name>.struk`
 * (dir defaults to `<home>\Projects`). Refuses to overwrite an existing project.
 */
export async function createProject(name: string, dir?: string): Promise<{ ok: boolean; path?: string; error?: string }> {
  const home = await ensureHomeLayout();
  const safe = safeFileName(name || 'Untitled show', 'Untitled show');
  const parent = (dir || '').trim() || projectsDir(home);
  const folder = join(parent, safe);
  const path = join(folder, safe + PROJECT_EXT);
  if (await exists(path)) return { ok: false, error: `"${safe}" already exists in ${parent} — open it instead or pick another name` };
  try {
    await fs().mkdir(folder);
    await fs().mkdir(join(folder, 'Exports')).catch(() => undefined);
  } catch (e) { return { ok: false, error: (e as Error).message }; }
  await suppressDirty(resetWorkspace);
  bumpNotes(); bumpKeyframes(); bumpCues(); markDirty();
  useProject.setState((s) => ({ name: safe, path: '', dirty: false, rev: s.rev + 1 }));
  const ok = await saveProjectTo(path, { quiet: true });
  if (!ok) return { ok: false, error: 'could not write the project file' };
  log('info', 'project', `created "${safe}" → ${path}`);
  noteShowOpened({ path, name: safe });
  return { ok: true, path };
}

// ---------- open ----------

/**
 * May the open show go (Open, Open Recent, New)? What the autosave still held is written first; work that is unsaved all
 * the same (Autosave off, a save that failed) is asked about [0.64.0].
 */
async function mayCloseShow(then: string): Promise<boolean> {
  await flushAutosave();
  const p = useProject.getState();
  if (!p.dirty || !p.path || p.loading) return true;
  if (window.confirm(`The open project has changes that are not saved${p.lastSaveError ? ` (the last save failed: ${p.lastSaveError})` : ''}. ${then} anyway?`)) return true;
  log('info', 'project', `"${p.name}" stays open — it has changes that are not saved`);
  return false;
}

/** The workspace emptied and no show open: File › New, and an open that broke half-way (`why`: its LOG line). */
async function closeShow(why = ''): Promise<void> {
  await suppressDirty(resetWorkspace);
  bumpNotes(); bumpKeyframes(); bumpCues(); markDirty();
  useProject.setState((s) => ({ path: '', name: '', dirty: false, started: false, lastSaveError: '', lastSaveErrorAt: 0, rev: s.rev + 1 }));
  updateWindowTitle();
  void syncNativeProject('');
  noteShowOpened({ path: '', name: '', closed: true });
  if (why) log('warn', 'project', why);
}

/**
 * Open a `.struk` by path (Open Recent, start screen, drag-drop). `asked`: the user already said the open show's unsaved
 * changes may go (a package import).
 */
export async function openProjectPath(path: string, opts: { asked?: boolean } = {}): Promise<boolean> {
  // (before the file is read: it may be the open show's own)
  if (opts.asked) await flushAutosave();
  else if (!(await mayCloseShow(`Open "${basename(path, true)}"`))) return false;
  useProject.setState({ loading: true, progress: 0.01, stage: 'reading the file' });
  // a file that cannot be read or parsed (or a load that throws before its own finally) must not leave `loading` on:
  // autosave and SHOW CHECK both wait while it is
  const failed = () => useProject.setState({ loading: false, progress: 0, stage: '' });
  let text: string;
  try {
    text = await fs().readText(path);
  } catch (e) {
    log('error', 'project', `cannot open ${path} · ${(e as Error).message}`);
    forgetRecent(path);
    pushRecentToNative();
    failed();
    return false;
  }
  try {
    const { reattachFromLibrary } = await import('./songs');
    await loadProject(JSON.parse(text) as ProjectFile, reattachFromLibrary, { path });
    pushRecentToNative();
    return true;
  } catch (e) {
    log('error', 'project', `open failed · ${(e as Error).message}`, (e as Error).stack);
    failed();
    return false;
  }
}

/** File › Open…: native picker (defaults to `<home>\Projects`); the start screen lists projects in the browser. */
export async function openProject(): Promise<boolean> {
  if (isNative()) {
    const home = await ensureHomeLayout();
    try {
      const r = await invoke<string>('pickFile', ['Open project', '*.struk', projectsDir(home)]);
      const path = typeof r === 'string' ? r.trim() : '';
      if (!path) { log('info', 'project', 'open cancelled'); return false; }
      return openProjectPath(path);
    } catch (e) { log('error', 'project', `open · ${(e as Error).message}`); return false; }
  }
  // browser: a file picker for a .struk from disk (keeps the current location for Save)
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.struk,application/json';
    input.onchange = async () => {
      const f = input.files && input.files[0];
      if (!f) { resolve(false); return; }
      try {
        const { reattachFromLibrary } = await import('./songs');
        const home = await ensureHomeLayout();
        const safe = safeFileName(f.name.replace(/\.struk$/i, ''));
        const path = join(projectsDir(home), safe, safe + PROJECT_EXT);
        if (!(await mayCloseShow(`Open "${safe}"`))) { resolve(false); return; }
        await loadProject(JSON.parse(await f.text()) as ProjectFile, reattachFromLibrary, { path });
        await saveProjectTo(path, { quiet: true });
        resolve(true);
      } catch (e) { log('error', 'project', `open failed · ${(e as Error).message}`); resolve(false); }
    };
    input.click();
  });
}

/** Projects found under `<home>\Projects\*\*.struk` (start screen list). */
export async function listProjects(): Promise<{ name: string; path: string; mtimeMs: number }[]> {
  const out: { name: string; path: string; mtimeMs: number }[] = [];
  try {
    const home = await ensureHomeLayout();
    const f = fs();
    for (const e of await f.list(projectsDir(home))) {
      if (e.isDir) {
        for (const c of await f.list(e.path).catch(() => [])) if (!c.isDir && c.name.toLowerCase().endsWith(PROJECT_EXT)) out.push({ name: basename(c.name, true), path: c.path, mtimeMs: c.mtimeMs });
      } else if (e.name.toLowerCase().endsWith(PROJECT_EXT)) out.push({ name: basename(e.name, true), path: e.path, mtimeMs: e.mtimeMs });
    }
  } catch (e) {
    log('warn', 'project', `project list · ${(e as Error).message}`);
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** File › New: close the current project and show the start screen. */
export async function newProject(): Promise<void> {
  if (!(await mayCloseShow('Close it'))) return;
  await closeShow();
  log('info', 'project', 'new project — choose a name and location');
}

export function projectFileName(): string {
  return safeFileName(projectName()) + PROJECT_EXT;
}

// ---------- autosave + song records ----------

let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
export const AUTOSAVE_MS = 2000;
/** How soon an autosave held back by a KEYFRAMES gesture looks again for the pointer to have let go. */
export const AUTOSAVE_HELD_POLL_MS = 300;
/** A failed save is tried again by itself after this, then twice as long each time, up to AUTOSAVE_RETRY_MAX_MS [0.64.0]. */
export const AUTOSAVE_RETRY_MS = 4000;
export const AUTOSAVE_RETRY_MAX_MS = 60_000;
/** saves of the open show that failed since the last good one */
let failedSaves = 0;

/**
 * The autosave: AUTOSAVE_MS after the last unsaved mark, the project written in place when it is dirty. Not while a
 * KEYFRAMES pointer gesture is held (kfView.kfGestureHeld — a key drag, a marquee, a DRAW stroke, a bend, a box stretch,
 * a lane resize, the BEND slider's thumb): it looks again every AUTOSAVE_HELD_POLL_MS and writes once the pointer lets
 * go, when the project is still dirty. A gesture writes into the keys as the hand moves but marks nothing unsaved until
 * it is let go — and let go where it began, taken back by Ctrl+Z or by a song switch, it gives its step back with no
 * unsaved mark at all. So an edit and then a drag held past the 2 s wrote the place the hand was passing through (the
 * dragged key stacked on its neighbour) and marked the project saved; the drag let go where it began, the app read as
 * saved while the file kept keys nobody kept, and closing it asked nothing. Ctrl+S under a held gesture was already
 * refused for that reason (useKeyboard's heldBack) — the timer was not. (kfGestureHeld is read when the timer fires:
 * kfView is in the engine's import cycle.)
 */
function scheduleAutosave(delay = AUTOSAVE_MS) {
  if (autosaveTimer) clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    autosaveTimer = null;
    const p = useProject.getState();
    if (!p.dirty || !p.path) return;
    if (!useSettings.getState().set.autosave) return;
    if (p.loading) { scheduleAutosave(); return; }
    if (kfGestureHeld()) { scheduleAutosave(AUTOSAVE_HELD_POLL_MS); return; }
    void saveProjectTo(p.path, { quiet: true, auto: true }).then((ok) => { if (ok) log('info', 'project', `autosaved · ${basename(p.path)}`); });
  }, delay);
}

/** A file in use or a full disk may pass: the unsaved show is tried again (an edit since is tried AUTOSAVE_MS after it, as ever). */
function retryAutosave(): void {
  const wait = Math.min(AUTOSAVE_RETRY_MAX_MS, AUTOSAVE_RETRY_MS * 2 ** failedSaves++);
  if (!autosaveTimer) scheduleAutosave(wait);
}

/**
 * Pending autosave (Open, New, quit): once the saves asked for have landed, written now when the project is dirty — under
 * a held gesture too (the show is going away), and nothing when it is not. Again when something changed meanwhile.
 */
export async function flushAutosave(): Promise<void> {
  if (autosaveTimer) { clearTimeout(autosaveTimer); autosaveTimer = null; }
  await savesLanded();
  for (let n = 0; n < 3; n++) {
    const p = useProject.getState();
    if (!p.dirty || !p.path || p.loading || !useSettings.getState().set.autosave) return;
    if (!(await saveProjectTo(p.path, { quiet: true }))) return;
  }
}

/**
 * The app is about to quit [0.64.0]: saves under way are waited for, the pending autosave and song records are written.
 * Never throws. `dirty`: work of the open show is still unsaved (Autosave off, or a save that failed: `error`).
 */
export async function prepareToQuit(): Promise<{ dirty: boolean; name: string; error?: string }> {
  let error = '';
  try { await flushAutosave(); await flushSongRecords(); } catch (e) { error = (e as Error)?.message || String(e); }
  const p = useProject.getState();
  const dirty = p.started && p.dirty && !p.loading;
  error ||= dirty ? p.lastSaveError : '';
  return { dirty, name: p.name, ...(error ? { error } : {}) };
}

setDirtyHandler((scope) => {
  if (scope === 'song' && E.songId) scheduleSongRecordWrite(E.songId);
  scheduleAutosave();
  updateWindowTitle();
});

/**
 * App boot — call after `bootReady()`: while the WebView is still hidden the host
 * drops bridge completions, so the first native fs calls would hang. Creates the
 * home folder layout, pushes the recent list into the native menu, sets the title.
 */
export async function bootProject(): Promise<void> {
  bootStep('home');
  try { await ensureHomeLayout(); } catch { /* logged */ }
  useProject.setState((s) => ({ booted: true, rev: s.rev + 1 }));
  pushRecentToNative();
  usePrefs.subscribe((s, prev) => { if (s.recent !== prev.recent) pushRecentToNative(); });
  updateWindowTitle();
  const home = await resolveHome();
  log('info', 'project', `home folder · ${home}`);
}
