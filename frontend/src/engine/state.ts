/**
 * Non-reactive engine data (the prototype's `this.C`, `this.buffer`, …).
 * Mutated directly; callers mark the canvases dirty. Per-song data is kept in
 * a map so switching songs never re-runs analysis. Notes and cues are per song;
 * lanes and per-lane curve configs are project-wide.
 */
import type { Analysis, Section } from './analysis';
import type { Lyrics } from './lyricsTypes';
import type { TempoRange } from './tempoMap';
import type { NotchProfile } from './notchProfiles';
import type { LightActExportPreset } from './lightactTypes';
import type { SongReuseData } from './reuseTypes';
import type { ResolumeSongTimeline } from './resolumeTimelineTypes';
import type { UnrealSongRecord } from './unrealBridge';
import type { DisguiseSongRecord } from './disguiseBridge';
import type { TdSongRecord } from './tdBridge';
import type { AbletonOrigin } from './abletonOrigin';
import { markDirty } from './tick';

/**
 * Where an adopted or imported cue came from [0.40.0]: ADOPT CUES (rekordbox) or the REAPER round trip. Adopting or
 * importing again finds the cue by `key` and updates it in place — its id never changes. Never set `gen` with it
 * (GENERATE removes every `gen` cue, cues.ts generateCues).
 */
export interface CueOrigin {
  kind: 'rb' | 'reaper' | 'ableton';
  /** rekordbox: 'hot:A'…'hot:H' · 'mem:<startMs>' · 'memloop:<startMs>' — REAPER: 'm<n>' · 'm<n>.<k>' · 'n:<name>' · 'n:<name>.<k>'
   *  — an Ableton Live Set [0.53.0]: 'loc:<the locator's Id in the set>' */
  key: string;
  /** the source's own time (ms): rekordbox's track time at 100 % before TRIM; REAPER: the song time the file places the
   *  marker at (a .rpp's project time read through the item that plays the song — moving the item moves the cue);
   *  a Live Set: the song time the locator is at. Absent on a cue StruKture's REAPER export only numbered (an export
   *  link: the cue is the user's own). */
  ms?: number;
  /** REAPER: the marker's project time (ms) when the .rpp placed it through an item that does not start the song at
   *  REAPER's 0:00 (`ms` is then the song time): a file without that item (a CSV, a .mid) is compared by this time [0.40.0] */
  pos?: number;
  /** REAPER: the number (`m<n>`) an export gave a cue whose key is no number of its own (a repeated number `m5.2`, a .mid
   *  cue point `n:<name>`): the marker the file has for it — importing the file back finds the cue by it. Like an export
   *  link it is no edit (no undo step; undo and redo keep it) [0.40.0] */
  link?: string;
  /** REAPER: the user's own cue a REAPER export numbered and an import has since paired with its marker (it carries `ms`
   *  from then on) — it stays the user's: drawn and listed as theirs, never removed by an import [0.40.0] */
  own?: boolean;
  /** a rekordbox loop's end, in the same time base */
  endMs?: number;
  /** ADOPT: the DECK SYNC TRIM (ms) the cue's time was last placed with */
  trimMs?: number;
  /** the cue's name as the source gave it at the last adopt / import — tells a rename in the source from the user's own */
  name?: string;
  /** ADOPT: the source sent no names (a player's older list) — `name` is StruKture's own 'HOT CUE A', so rekordbox's name
   *  arriving later from a fuller source is no rename by rekordbox [0.40.0] */
  unnamed?: boolean;
  /** the department the adopt / import gave it ('general' for rekordbox) — tells the user's own department from the source's */
  dept?: string;
}
export interface Cue {
  id: string;
  t: number;
  name: string;
  dept: string;
  notes: string;
  gen?: boolean;
  num?: number;
  /** '#rrggbb' — the source's colour, drawn instead of the department's [0.40.0] */
  color?: string;
  src?: CueOrigin;
  /** seconds the cue lasts — a block in CUE LANES; absent = a moment [0.59.0] */
  dur?: number;
  /** the stem ('VOCALS' …) whose IN or OUT this cue marks — STEMS › → CUES made it and replaces it [0.59.0] */
  stem?: string;
}

/** A cue as undo / redo signatures compare it [0.40.0]: no show number, and no number a REAPER export gave it (an export
 *  link, a `link`: an export only numbers a cue for the round trip — nothing the user sees changed, so no undo or redo
 *  may break on it). */
export function cueSigOf(c: Cue): Cue {
  const s = c.src;
  return { ...c, num: undefined, src: s && s.kind === 'reaper' ? (s.ms == null ? undefined : s.link != null ? { ...s, link: undefined } : s) : s };
}

/** `[t 0–1, v 0–1, mode?]` — mode on the segment start: linear|smooth|stepped|easein|easeout */
export type KfPoint = [number, number, string?];

export interface SigNote {
  id: string;
  lane: number;
  /** beats */
  start: number;
  /** beats */
  dur: number;
  label: string;
  velocity: number;
  curve: string;
  kf?: KfPoint[];
  auto?: boolean;
}

export interface SnLane {
  name: string;
  color: string;
  /** row height weight in SIGNAL NOTES (1 = normal, 0.5–6), dragged on the lane's lower edge; saved with the project */
  h?: number;
}

export interface LaneCfg {
  behavior: string;
  easing: string;
  bez: number[];
  shape: KfPoint[];
  manual: KfPoint[];
}

/** Frame spectrogram at analysis FPS: `n` frames × AN_N/2 bins, magnitude. */
export interface Spectro { data: Float32Array; n: number }

export interface Band {
  id: string;
  name: string;
  lo: number;
  hi: number;
  /** dB, −36…0 */
  thr: number;
  /** 0–1 */
  smooth: number;
  color: string;
  /** derived for the active song: envelope in dB per frame, hit times (s) */
  curve?: Float32Array;
  hits?: number[];
}

/** Keyframe track: keys are `[beat, value 0–1, mode?]`, mode on the segment start. */
export interface KfTrack {
  id: string;
  name: string;
  addr: string;
  color: string;
  smooth: boolean;
  keys: KfPoint[];
  /**
   * The MOODS key this lane keeps whatever it is called (engine/parameterEvaluation.ts moodKeyOf).
   * Set when a lane is renamed to a Notch parameter's exact label, so a rename never silently
   * detaches a mood's shaping — or attaches another lane's.
   */
  moodKey?: string;
  /**
   * Row height weight in KEYFRAMES (1 = normal, 0.5–6): dragged on the lane's lower edge in the list or set from its right-click menu.
   * Saved with the project; a build that does not know it simply shows the lane at the normal height.
   */
  h?: number;
  /** The SIGNAL NOTES lane this lane was made from (NOTES → KEYFRAMES): sending that lane again replaces these keys. */
  fromNotes?: string;
  /** The Live Set automation envelope this lane was made from [0.53.0] (`<track id>:<target id>` in the set): importing
   *  the set again replaces these keys instead of adding another lane. */
  fromLive?: string;
  /**
   * The KEYFRAMES group this lane sits in (KfGroup.id) [0.49.0]; absent, or a group that is not there, = the top level.
   * Organisation only: the lane's id, name, address, routes and exports never read it (MUTE and LOCK do, engine/kfGroups.ts).
   */
  group?: string;
}

/**
 * A KEYFRAMES group [0.49.0]: a named, coloured folder of lanes (and of the vec2 / vec3 / colour parameters made of them),
 * nested to any depth. Per song, saved with the song's lanes; undo covers it. A group sits in the list where its first
 * lane is (engine/kfGroups.ts), so it has no order field of its own.
 */
export interface KfGroup {
  id: string;
  name: string;
  /** the header's colour, written as it looks in DARK (the skin maps it) */
  color: string;
  /** the group it sits in; absent = the top level */
  parent?: string;
  /** only the header shows — view state, saved with the song, no undo step */
  collapsed?: boolean;
  /** its lanes (and every sub-group's) take no edit: keys, names, addresses, deletes and MCP writes are refused */
  locked?: boolean;
  /** routes reading its lanes (and every sub-group's) send nothing while it is on — what goes out live changes */
  muted?: boolean;
}

// ---------- parameters: named scalar / vector controls made of keyframe lanes ----------

export type ParameterKind = 'float' | 'vec2' | 'vec3' | 'vec4' | 'color';
export const PARAMETER_ARITY: Record<ParameterKind, number> = { float: 1, vec2: 2, vec3: 3, vec4: 4, color: 4 };

/** Exactly which exposed Notch property channel a component stands for. Never a name match. */
export interface NotchComponentBinding {
  /** SHA-256 of the whole .dfxdll the profile was read from */
  blockSha256: string;
  compositionGuid: string;
  /** the exposed parameter's uniqueId, literal and case-preserved */
  propertyUniqueId: string;
  /** zero-based channel of the property (0 for a one-channel property) */
  componentIndex: number;
}

export interface ParameterComponent {
  /** stable, separate from the label */
  id: string;
  label: string;
  /** the keyframe lane that carries this component's curve */
  scalarTrackId: string;
  units: string;
  /** what 0 and 1 of the lane stand for in the parameter's own units */
  authoredRange: [number, number];
  /** the lane's value while it has no key — explicit, shared by playback and export */
  constantValue: number;
  notchBinding?: NotchComponentBinding;
}

/**
 * A parameter: one float, or a vec2 / vec3 / vec4 / colour whose components are separate scalar
 * lanes. Additive over `KfTrack` — a lane keeps its id, keys, OSC address and route whether or
 * not a group owns it, and a group header is not itself a curve.
 */
export interface ParameterGroup {
  id: string;
  label: string;
  kind: ParameterKind;
  components: ParameterComponent[];
  /** moving / copying / muting a key on one component does the same at that time on the others */
  linkKeyEdits: boolean;
  /** KEYFRAMES shows the header only */
  collapsed?: boolean;
  /** convenience when every component is a channel of one multichannel property; the components' own bindings stay authoritative */
  notchBinding?: { blockSha256: string; compositionGuid: string; propertyUniqueId: string };
  /** required before a colour group may export: four channels alone do not say RGBA */
  colorSemantics?: { space: string; alpha: 'straight' | 'premultiplied' };
  /** the header shows its first three lanes as one COLOR STRIP [0.65.0] (engine/kfColor.ts) — view state; absent = off */
  colorStrip?: boolean;
}

/** Three empty lanes per song: no name, no address — the user labels them for their rig. */
export const DEFAULT_KF_TRACKS: KfTrack[] = [
  { id: 'kt1', name: '', addr: '', color: '#7dd8ff', smooth: true, keys: [] },
  { id: 'kt2', name: '', addr: '', color: '#ffc94d', smooth: true, keys: [] },
  { id: 'kt3', name: '', addr: '', color: '#b48cff', smooth: true, keys: [] },
];

/** Display name for a keyframe track ("Track 2" when the user has not named it). */
export function trackLabel(tr: KfTrack, i: number): string {
  return tr.name.trim() || `Track ${i + 1}`;
}

/** One stem's 30 fps curves, each 0–1 of its own peak; `peaks` = those peaks, so its waveform is shaded and sized beside
 * the other stems' [0.68.0]. */
export interface StemCurves {
  energy: Float32Array; low: Float32Array; high: Float32Array;
  mid?: Float32Array;
  peaks?: { energy: number; low: number; mid: number; high: number };
}

/** Real separated stems for a song (native Demucs job): files on disk + decoded audio + 30 fps curves. */
export interface RealStems {
  jobId: string;
  /** folder holding the stem files */
  dir: string;
  /** per-song asset folder (source · stems · manifests · exports) */
  trackDir?: string;
  backend: string;
  model: string;
  /** music channel the stems were separated from ('left' | 'right'); absent = the stereo mix */
  channel?: string;
  /** stem key (drums · bass · vocals · other · instrumental…) → file */
  files: Record<string, { path: string; url?: string }>;
  buffers: Record<string, AudioBuffer>;
  curves: Record<string, StemCurves>;
}

export interface SongData {
  /** the audio that plays and is analysed (mono of one channel when the song has a channel choice) */
  buffer: AudioBuffer | null;
  /** the decoded stereo kept aside while a mono channel is applied (engine/channel.ts) */
  stereo?: AudioBuffer | null;
  /** the timecode side (the channel opposite the music) as mono, for TIMECODE OUTPUT (engine/songs.ts ensureTimecodeBuffer) */
  tcBuffer?: AudioBuffer | null;
  tcBufferSide?: 'left' | 'right';
  channelApplied?: string;
  /** the LTC auto-detect ran on this decode (engine/songs.ts autoDetectLtc) */
  ltcChecked?: boolean;
  analysis: Analysis | null;
  tempoMap?: TempoRange[];
  cues: Cue[];
  notes: SigNote[];
  kfTracks: KfTrack[];
  /** parameters (float / vector) made of this song's keyframe lanes; lanes no group owns stay plain scalar tracks */
  paramGroups: ParameterGroup[];
  /** KEYFRAMES groups [0.49.0]: folders of this song's lanes (KfTrack.group points into them); absent = none */
  kfGroups?: KfGroup[];
  /** the Notch block profiles this song's parameters were created from (portable: the block file itself is not needed to reopen) */
  notchProfiles?: NotchProfile[];
  /** Export to LightAct: the last destination and bindings per LightAct project, reused on the next export */
  lightactPresets?: LightActExportPreset[];
  reuse?: SongReuseData;
  /** Resolume clip placements, local rows and parameter bindings for this song. */
  resolume?: ResolumeSongTimeline;
  /** UNREAL BRIDGE [0.41.0]: lanes it made or Unreal bound, BAKE's asset name, the last bake */
  unreal?: UnrealSongRecord;
  /** BLENDER BRIDGE [0.72.0]: lanes it made or Blender linked, the last bake */
  blender?: UnrealSongRecord;
  /** DISGUISE BRIDGE [0.50.0]: the Designer track, START AT, the bindings, LIVE's saved expressions, the last bake */
  disguise?: DisguiseSongRecord;
  /** TOUCHDESIGNER BRIDGE: the scene COMP, the target, the bindings, the thumbnail's time, the last bake's stamp */
  touchdesigner?: TdSongRecord;
  /** [0.56.0] where the song sits in the Ableton Live Set it was imported from (a later import lays its sections by set time) */
  ableton?: AbletonOrigin;
  /** notes were seeded from the analysis once */
  seeded: boolean;
  spec: Spectro | null;
  specBuilding: boolean;
  specProg: number;
  /** user-edited (or restored) structure; applied over the analysis' sections */
  sections?: Section[];
  sectionsEdited?: boolean;
  /** folder the native separation job wrote (Create stems) */
  stemsDir?: string;
  /** real separated stems, once a native job completed (or was restored from the project) */
  stems?: RealStems;
  /** word-timed lyrics transcribed from the vocal stem (LYRICS panel) */
  lyrics?: Lyrics;
  /** [0.48.2] when FORGET removed them: a show that forgot its lyrics keeps none, unless the library's are newer */
  lyricsRemovedAt?: string;
  /**
   * The KEYFRAMES view this song was left at (zoom, left edge in beats, rows scroll in px), put back when the song
   * is active again. View state only: never serialised (engine/project.ts saves explicit fields), dropped with the
   * song data when a project opens. The lane shown alone (EXPAND) is not kept — the next song picks its own lane.
   */
  kfView?: { zoom: number; off: number; scrollY: number };
}

const songData = new Map<string, SongData>();

export function songDataFor(id: string): SongData {
  let d = songData.get(id);
  if (!d) {
    d = { buffer: null, analysis: null, cues: [], notes: [], kfTracks: DEFAULT_KF_TRACKS.map((t) => ({ ...t, keys: [] })), paramGroups: [], seeded: false, spec: null, specBuilding: false, specProg: 0 };
    songData.set(id, d);
  }
  return d;
}

export function allSongData(): Map<string, SongData> {
  return songData;
}

/** Move a song's engine data to a new id (fingerprint migration, relink) — its UNREAL BRIDGE and BLENDER BRIDGE records with it. */
export function renameSongData(oldId: string, newId: string): void {
  if (oldId === newId) return;
  const d = songData.get(oldId);
  if (d) { songData.set(newId, d); songData.delete(oldId); }
  if (E.songId === oldId) E.songId = newId;
}

export const DEFAULT_BANDS: Band[] = [
  { id: 'b1', name: 'KICK', lo: 105, hi: 165, thr: -14, smooth: 0.15, color: '#ff8a3d' },
  { id: 'b2', name: 'SNARE', lo: 659, hi: 2197, thr: -10, smooth: 0.15, color: '#ffc94d' },
  { id: 'b3', name: 'HAT', lo: 3172, hi: 7163, thr: -12, smooth: 0.15, color: '#e8a94e' },
  { id: 'b4', name: 'BASS', lo: 40, hi: 120, thr: -12, smooth: 0.25, color: '#ff8a3d' },
  { id: 'b5', name: 'LOW', lo: 120, hi: 300, thr: -12, smooth: 0.25, color: '#ffc94d' },
  { id: 'b6', name: 'MID', lo: 300, hi: 2000, thr: -10, smooth: 0.3, color: '#6ee7b7' },
  { id: 'b7', name: 'HIGH', lo: 4000, hi: 12000, thr: -10, smooth: 0.3, color: '#7dd8ff' },
  { id: 'b8', name: 'VOCALS', lo: 200, hi: 3400, thr: -8, smooth: 0.35, color: '#e8a94e' },
];

export function dropSongData(id: string): void {
  songData.delete(id);
}

export const DEFAULT_LANES: SnLane[] = [
  { name: 'Drums', color: '#ff5c33' }, { name: 'Bass', color: '#ff8a3d' }, { name: 'Low', color: '#ffc94d' },
  { name: 'Mid', color: '#6ee7b7' }, { name: 'High', color: '#7dd8ff' }, { name: 'Vocals', color: '#e8a94e' },
];

/** Active-song engine state. */
export const E = {
  songId: null as string | null,
  A: null as Analysis | null,
  cues: [] as Cue[],
  /** the active song's note array (same object as songDataFor(id).notes) */
  notes: [] as SigNote[],
  /** the active song's keyframe tracks (same object as songDataFor(id).kfTracks) */
  kfTracks: [] as KfTrack[],
  /** the active song's parameter groups (same object as songDataFor(id).paramGroups) */
  paramGroups: [] as ParameterGroup[],
  /** the active song's KEYFRAMES groups [0.49.0] (same object as songDataFor(id).kfGroups) */
  kfGroups: [] as KfGroup[],
  lanes: DEFAULT_LANES.map((l) => ({ ...l })) as SnLane[],
  laneCfg: {} as Record<string, LaneCfg>,
  /** analysis bands (project-wide definitions; curve/hits derived per active song) */
  bands: DEFAULT_BANDS.map((b) => ({ ...b })) as Band[],
  anSel: 'b1',
  /** Signal Notes view */
  snZoom: 1,
  snOff: 0,
  /** Signal Notes rows: the lane shown alone (⤢), the vertical scroll (px) once the rows outgrow the panel, the row height the user set (0 = fit the panel) */
  snSolo: null as number | null,
  snScrollY: 0,
  snRowPx: 0,
  /** Keyframes view: horizontal zoom (×) and left edge (beats) */
  kfZoom: 1,
  kfOff: 0,
  /** Keyframes rows: vertical scroll (px) once the rows outgrow the panel */
  kfScrollY: 0,
  /** Keyframes: the lane shown alone (EXPAND), by track id; view state of the active song, never saved */
  kfSolo: null as string | null,
  /** Keyframes: the group shown alone (SHOW ONLY) [0.49.0], by group id; view state, never saved — EXPAND (kfSolo) wins over it */
  kfSoloGroup: null as string | null,
  /** ids of notes sounding at the playhead (glow) */
  active: new Set<string>(),
  /** multi-selection (shift-drag marquee, ctrl-click, Ctrl-A) — deleted together */
  snMulti: new Set<string>(),
  /** marquee in progress, canvas px */
  snMarquee: null as { x0: number; y0: number; x1: number; y1: number } | null,
  /** shape-editor drag */
  dragIdx: -1,
  edLast: -1,
  clipCurve: null as { curve: string; kf: KfPoint[] | null; velocity: number } | null,
  /** waveform panel view */
  wfCenter: 0,
  wfVS: 0,
  wfVD: 0,
  /** TIMELINE's visible range, shared with its DOM playhead. Zero duration means fit song. */
  tlVS: 0,
  tlVD: 0,
  cueLabelW: {} as Record<string, number>,
  cueSel: null as string | null,
};

/**
 * Listeners run when the active song changes (routing pins its unset routes to the new song).
 * `var`, not `const`: routing.ts registers at module load through an import cycle, before this
 * module's body has run — a `const` here would still be in its temporal dead zone.
 */
// eslint-disable-next-line no-var
var activeSongListeners: ((id: string | null) => void)[] | undefined;
/** Returns its remover (BEAT GATES' engine takes its listener back when it stops) — the module-load callers ignore it. */
export function onActiveSong(fn: (id: string | null) => void): () => void {
  (activeSongListeners ??= []).push(fn);
  return () => { const i = activeSongListeners?.indexOf(fn) ?? -1; if (i >= 0) activeSongListeners!.splice(i, 1); };
}

export function setActiveSong(id: string | null): void {
  // the outgoing song keeps the KEYFRAMES view it was left at — `get`, not songDataFor: a song whose data is
  // already gone (removed, a project reset) is not brought back just to hold a view
  const out = E.songId ? songData.get(E.songId) : undefined;
  if (out) out.kfView = { zoom: E.kfZoom, off: E.kfOff, scrollY: E.kfScrollY };
  E.songId = id;
  for (const fn of activeSongListeners ?? []) { try { fn(id); } catch { /* a listener never blocks the switch */ } }
  const d = id ? songDataFor(id) : null;
  E.A = d?.analysis ?? null;
  E.cues = d?.cues ?? [];
  E.notes = d?.notes ?? [];
  E.kfTracks = d?.kfTracks ?? [];
  E.paramGroups = d?.paramGroups ?? [];
  E.kfGroups = d ? (d.kfGroups ??= []) : [];
  E.wfCenter = 0;
  E.tlVS = 0;
  E.tlVD = 0;
  E.cueSel = null;
  E.active = new Set();
  E.snMulti = new Set();
  E.snMarquee = null;
  E.snZoom = 1;
  E.snOff = 0;
  E.snScrollY = 0;
  E.kfZoom = 1;
  E.kfOff = 0;
  E.kfScrollY = 0;
  E.kfSolo = null;
  E.kfSoloGroup = null;
  // the incoming song's KEYFRAMES view comes back where it was left (drawKf clamps it to the song); EXPAND does not
  const view = d?.kfView;
  if (view) { E.kfZoom = view.zoom; E.kfOff = view.off; E.kfScrollY = view.scrollY; }
  // band envelopes belong to the previous song's spectrogram
  for (const b of E.bands) { delete b.curve; delete b.hits; }
  markDirty();
}

/** Replace the active song's note array (filter/undo produce new arrays). */
export function setNotes(arr: SigNote[]): void {
  E.notes = arr;
  if (E.songId) songDataFor(E.songId).notes = arr;
  markDirty();
}

export function duration(): number {
  return E.A?.dur ?? 60;
}
