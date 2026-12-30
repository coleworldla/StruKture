/**
 * Device-local preferences for the project folder system: the StruKture home
 * folder (default Documents\StruKture) and the recent-project list. Never part
 * of a .struk file — a show file must open on any rig.
 */
import { create } from 'zustand';
import { fs, join } from './fs';
import { LS, readJSON, writeJSON } from './local';
import { log } from '@/log/log';
import { readAudioSliceSettings, type AudioSliceSettings } from '@/engine/plugins/audiosliceSettings';
import { readShotzSettings, type ShotzSettings } from '@/engine/plugins/shotzSettings';
// import-free on purpose: prefs stays outside the engine's import cycle (no store, no state, no drawKf)
import { isKfGridToken, KF_GRID_DEFAULT, type KfGridToken } from '@/engine/kfGrid';
import type { UnrealBridgePrefs } from '@/engine/unrealBridge';
import type { ShotzBridgePrefs } from '@/engine/shotzBridgeProtocol';
import type { MachineOverlay } from '@/engine/backupOverlay';
import { readPhoneAlertPrefs, readWebRemotePrefs, type PhoneAlertPrefs, type WebRemotePrefs } from './remotePrefs';
import { noticeAcceptedFrom } from '@/engine/notice';

const DOTTED_IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
/**
 * Settings › UNREAL BRIDGE's saved prefs read back [0.41.0], import-free (prefs stays outside the engine): on only when
 * true; a network that is '', 'all', '127.0.0.1' or a dotted IPv4 (else '' — not picked); a whole port 1024–65535 that is
 * not the beacon's 47939 (else 47930); the beacon on unless false; routed computers only when true. The table of ports
 * other parts of StruKture use is engine/unrealBridge.ts readUnrealBridgePrefs' (setUnrealBridgeNet refuses them before
 * anything is saved, and the bridge's boot reads the prefs through it once). Settings › BLENDER BRIDGE's are the same, on
 * 47980 with its beacon on 47989 [0.72.0].
 */
function readUnrealBridgeSaved(v: unknown, own = 47930, beaconPort = 47939): UnrealBridgePrefs {
  const s = v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
  const iface = typeof s.iface === 'string' ? s.iface.trim() : '';
  const ok = iface === '' || iface === 'all' || iface === '127.0.0.1' || DOTTED_IPV4.test(iface);
  const port = typeof s.port === 'number' && Number.isInteger(s.port) && s.port >= 1024 && s.port <= 65535 && s.port !== beaconPort ? s.port : own;
  return { on: s.on === true, iface: ok ? iface : '', ifaceName: ok && typeof s.ifaceName === 'string' ? s.ifaceName.slice(0, 128) : '', port, beacon: s.beacon !== false, allowRouted: s.allowRouted === true };
}

/**
 * Settings › SHOTZ BRIDGE's saved prefs read back [0.51.0], import-free: on only when true; a whole port 1024–65535 that
 * is not 47979 (else 47970); a network that is 'all', '127.0.0.1' or a dotted IPv4 (else '127.0.0.1': THIS COMPUTER ONLY
 * until the operator picks the show network); routed computers only when true. The ports the rest of StruKture uses are
 * refused when one is typed (engine/shotzBridgeProtocol.ts shotzBridgePortProblem) and by the native side at start.
 */
function readShotzBridgeSaved(v: unknown): ShotzBridgePrefs {
  const s = v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
  const iface = typeof s.iface === 'string' ? s.iface.trim() : '';
  const ok = iface === 'all' || iface === '127.0.0.1' || DOTTED_IPV4.test(iface);
  const port = typeof s.port === 'number' && Number.isInteger(s.port) && s.port >= 1024 && s.port <= 65535 && s.port !== 47979 ? s.port : 47970;
  return { on: s.on === true, port, iface: ok ? iface : '127.0.0.1', ifaceName: ok && iface !== 'all' && iface !== '127.0.0.1' && typeof s.ifaceName === 'string' ? s.ifaceName.slice(0, 128) : '', allowRouted: s.allowRouted === true };
}

export type TempoEditorName = 'notes' | 'keyframes';
export interface EditorVisibilitySettings { grid: boolean; tempo: boolean; sections: boolean }
export type EditorVisibilityPrefs = Record<TempoEditorName, EditorVisibilitySettings>;

/** Older installs show every guide; malformed saved values cannot hide them accidentally. */
export function readEditorVisibility(value: unknown): EditorVisibilityPrefs {
  const saved = value && typeof value === 'object' ? value as Partial<EditorVisibilityPrefs> : {};
  const read = (editor: TempoEditorName): EditorVisibilitySettings => ({
    grid: saved[editor]?.grid !== false, tempo: saved[editor]?.tempo !== false, sections: saved[editor]?.sections !== false,
  });
  return { notes: read('notes'), keyframes: read('keyframes') };
}

const plainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * BACKUP's machine keys [0.43.0] read back, import-free (engine/backupOverlay.ts owns the list and its rules): this
 * computer's own devices and paths, laid over the LIVE computer's settings when this one stands by. Anything that is not
 * the shape it was saved in reads as none (it is captured again from this computer's settings).
 */
export function readBackupMachine(v: unknown): MachineOverlay | null {
  if (!plainObject(v) || v.v !== 1 || !plainObject(v.settings)) return null;
  const ds = plainObject(v.deckSync) ? v.deckSync : {};
  const paths = plainObject(v.lightactPaths) ? v.lightactPaths : {};
  return {
    v: 1,
    settings: { ...v.settings } as MachineOverlay['settings'],
    deckSync: { iface: typeof ds.iface === 'string' ? ds.iface : '', linkId: typeof ds.linkId === 'number' && Number.isInteger(ds.linkId) ? ds.linkId : 0 },
    lightactPaths: Object.fromEntries(Object.entries(paths).filter(([k, p]) => k.includes('|') && typeof p === 'string')) as Record<string, string>,
    capturedAt: typeof v.capturedAt === 'string' ? v.capturedAt : '',
  };
}

/** The show this computer last held LIVE under BACKUP [0.43.0]: a returning MAIN keeps the copy where its own show is. */
export interface BackupLastShow { showId: string; path: string }
export function readBackupLastShow(v: unknown): BackupLastShow | null {
  return plainObject(v) && typeof v.showId === 'string' && v.showId && typeof v.path === 'string' && v.path ? { showId: v.showId, path: v.path } : null;
}

/** KEYFRAMES TIME ▾: how times read in captions, fields and logs — the same four literals as engine/songTime's TimeFormat. */
export type KfTimeFormat = 'beats' | 'barbeat' | 'seconds' | 'tc';
const KF_TIME_FORMATS: readonly KfTimeFormat[] = ['beats', 'barbeat', 'seconds', 'tc'];
function isKfTimeFormat(v: unknown): v is KfTimeFormat {
  return typeof v === 'string' && (KF_TIME_FORMATS as readonly string[]).includes(v);
}

/** KEYFRAMES SNAP TO ▾: what a pointer gesture may land on besides the grid line (each off until ticked). */
export interface KfMagnets { keys: boolean; playhead: boolean; section: boolean; loop: boolean; cues: boolean; hits: boolean }
/** KEYFRAMES VIEW ▾: the music drawn under the lanes (each on until switched off — 0.24.0 is 'the music visible'). */
export interface KfLayers { waveform: boolean; hits: boolean; cues: boolean }

/** Only an explicit `true` ticks a target: a malformed saved value never pulls keys somewhere unasked. */
export function readKfMagnets(v: unknown): KfMagnets {
  const s = v && typeof v === 'object' ? v as Partial<Record<keyof KfMagnets, unknown>> : {};
  return { keys: s.keys === true, playhead: s.playhead === true, section: s.section === true, loop: s.loop === true, cues: s.cues === true, hits: s.hits === true };
}

/** Every layer is drawn unless switched off: only an explicit `false` hides one (a missing or malformed saved value shows it). */
export function readKfLayers(v: unknown): KfLayers {
  const s = v && typeof v === 'object' ? v as Partial<Record<keyof KfLayers, unknown>> : {};
  return { waveform: s.waveform !== false, hits: s.hits !== false, cues: s.cues !== false };
}

/** KEYFRAMES FILTER › TOLERANCE chips [0.25.0]: how far (lane units) FIT CURVE and THIN may move the curve — 0.005 unless picked. */
export const KF_FIT_TOLS = [0.001, 0.002, 0.005, 0.01, 0.02] as const;
const KF_FIT_TOL_DEFAULT = 0.005;
function isKfFitTol(v: unknown): v is number {
  return typeof v === 'number' && (KF_FIT_TOLS as readonly number[]).includes(v);
}

/**
 * KEYFRAMES LOOP… / REPEAT… / STUTTER ×N… / CHASE… and the RANGE dialog's MOVE [0.25.0]: the options each body opens
 * with — the last ones used on this device. A habit, never show data: the keys a move writes are plain keys in the .struk.
 */
export interface KfMovesPrefs {
  /** REPEAT ALIGN: 'auto' = END for a build into the next section, else SAME PLACE */
  align: 'auto' | 'same' | 'end';
  /** REPEAT FIT: ONCE (one copy, cut at the member's end) or LOOP (tiled to it) */
  fit: 'once' | 'loop';
  /** REPEAT TILE for a key-selection source: AUTO = BAR from 2 beats, BEAT from ¼, else EXACT */
  tile: 'auto' | 'exact' | 'beat' | 'bar';
  /** LOOP / REPEAT LOOP MODE */
  loopMode: 'cycle' | 'pingpong' | 'climb';
  /** LOOP UNTIL: END OF <SECTION>, SONG END or N TIMES */
  loopUntil: 'section' | 'song' | 'times';
  /** LOOP N TIMES, 1–64 */
  loopTimes: number;
  /** LOOP WHOLE COPIES (true) or LAST CROP (false) */
  loopWhole: boolean;
  /** STUTTER SLICE, beats: 1/4 · 1/8 · 1/16 */
  stutterSlice: 0.25 | 0.125 | 0.0625;
  /** STUTTER TIMES */
  stutterTimes: 2 | 3 | 4 | 8;
  /** CHASE STEP, beats (0.001–16) */
  chaseStep: number;
  /** CHASE ORDER: FORWARD / REVERSE / CENTRE OUT */
  chaseOrder: 'forward' | 'reverse' | 'centre';
  /** RANGE › MOVE TO: what the moved-from span is left as — a LINE or a HOLD */
  fill: 'line' | 'hold';
}

export const DEFAULT_KF_MOVES: KfMovesPrefs = Object.freeze({
  align: 'auto', fit: 'once', tile: 'auto', loopMode: 'cycle', loopUntil: 'section', loopTimes: 4, loopWhole: false,
  stutterSlice: 0.125, stutterTimes: 4, chaseStep: 0.25, chaseOrder: 'forward', fill: 'line',
});

const oneOf = (list: readonly unknown[], v: unknown) => list.includes(v);
/** What each move option may hold — a saved or patched value that fails its check is never stored. */
const KF_MOVES_OK: { readonly [K in keyof KfMovesPrefs]: (v: unknown) => boolean } = {
  align: (v) => oneOf(['auto', 'same', 'end'], v),
  fit: (v) => oneOf(['once', 'loop'], v),
  tile: (v) => oneOf(['auto', 'exact', 'beat', 'bar'], v),
  loopMode: (v) => oneOf(['cycle', 'pingpong', 'climb'], v),
  loopUntil: (v) => oneOf(['section', 'song', 'times'], v),
  loopTimes: (v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 64,
  loopWhole: (v) => typeof v === 'boolean',
  stutterSlice: (v) => oneOf([0.25, 0.125, 0.0625], v),
  stutterTimes: (v) => oneOf([2, 3, 4, 8], v),
  chaseStep: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0.001 && v <= 16,
  chaseOrder: (v) => oneOf(['forward', 'reverse', 'centre'], v),
  fill: (v) => oneOf(['line', 'hold'], v),
};
const KF_MOVES_KEYS = Object.keys(KF_MOVES_OK) as (keyof KfMovesPrefs)[];

/** `base` with every field of `patch` that passes its check (a new object; a failing field keeps base's). */
function mergeKfMoves(base: KfMovesPrefs, patch: Partial<Record<keyof KfMovesPrefs, unknown>>): KfMovesPrefs {
  const out: Record<string, unknown> = { ...base };
  for (const key of KF_MOVES_KEYS) if (KF_MOVES_OK[key](patch[key])) out[key] = patch[key];
  return out as unknown as KfMovesPrefs;
}

/**
 * The MCP's keyframe_move [0.59.5]: `base` with the options of `patch`, and the names of those that are no move option or
 * fail their check — the caller refuses rather than running with the device's value in their place.
 */
export function patchKfMoves(base: KfMovesPrefs, patch: Record<string, unknown>): { prefs: KfMovesPrefs; bad: string[] } {
  const bad = Object.keys(patch).filter((k) => !(KF_MOVES_KEYS as string[]).includes(k) || !KF_MOVES_OK[k as keyof KfMovesPrefs](patch[k]));
  return { prefs: mergeKfMoves(base, patch as Partial<Record<keyof KfMovesPrefs, unknown>>), bad };
}

/** Every field is checked on its own: a malformed one falls back to its default, and the others keep what was saved. */
export function readKfMoves(v: unknown): KfMovesPrefs {
  return mergeKfMoves(DEFAULT_KF_MOVES, v && typeof v === 'object' ? v as Partial<Record<keyof KfMovesPrefs, unknown>> : {});
}

export type StemsModel = 'demucs' | 'deformer-m' | 'deformer-s';
const stemsModelOf = (v: unknown): StemsModel => (v === 'deformer-m' || v === 'deformer-s' ? v : 'demucs');

export interface Prefs {
  /** TIMELINE lane heights on this device; never show data. */
  timelineHeights: Record<string, number>;
  /** [0.61.1] the SHOTZ panel's lane heights, by lane (WAVEFORM, LYRICS, IN SHOTZ …): dragged in the panel, remembered */
  shotzHeights: Record<string, number>;
  /** StruKture home: Projects\ and Songs\ live here */
  home: string;
  /** most recent first, absolute .struk paths */
  recent: string[];
  /** the project to reopen at launch (last saved / opened) */
  lastProject: string;
  /** LYRICS model: 'auto' or an installed model folder name */
  lyricsModel: string;
  /** Settings › MODELS › Stems run on [0.52.2]: 'auto' = the GPU when the stem engine has one, 'cpu' = always the CPU */
  stemsOn: 'auto' | 'cpu';
  /** Settings › MODELS › Stems made by: Demucs, or one of DeFormer's two models once it is installed */
  stemsModel: StemsModel;
  /** Settings › MCP: local MCP gateway on / port / developer tools exposed */
  mcpEnabled: boolean;
  mcpPort: number;
  mcpDev: boolean;
  /** Settings › MCP › FOLLOW THE MODEL: what a model writes is brought into view (its panel opened, the lane or cue selected) */
  mcpFollow: boolean;
  /** Settings › MCP › EARSHOT [0.46.0]: models connected through the MCP may hear songs, stems and audio files (earshot_* tools) */
  earshot: boolean;
  /** Settings › UNREAL BRIDGE [0.41.0]: the switch, the network ('' = not picked, 'all', '127.0.0.1' or an adapter's address), its name, the TCP port, the UDP beacon, routed computers (this device) */
  unrealBridge: UnrealBridgePrefs;
  /** Settings › BLENDER BRIDGE [0.72.0]: the same settings of the bridge to Blender (this device) */
  blenderBridge: UnrealBridgePrefs;
  /** Settings › SHOTZ BRIDGE [0.51.0]: the switch, the TCP port, the network ('127.0.0.1' by default, 'all' or an adapter's address), its name, routed computers (this device) */
  shotzBridge: ShotzBridgePrefs;
  /** Settings › OSC & NETWORK › NETWORK VIEWER: the page other machines open to read the OSC StruKture sends */
  oscViewerOn: boolean;
  oscViewerPort: number;
  /** OSC COMMANDS › INCOMING: the UDP port other devices (LightAct's OSC sender, a console) send OSC to */
  oscInOn: boolean;
  oscInPort: number;
  /** the Settings dialog fills the window (⛶ in its header) */
  settingsFull: boolean;
  /** the LightAct program the user pointed at for "Open copy in LightAct" (this device; never guessed) */
  lightactExe: string;
  /** SIGNAL NOTES magnet: snap note edits to the beat grid, and the grid division in beats (4 = bar) */
  snSnap: boolean;
  snGrid: number;
  /** TIMELINE section edges and moves: snap to the song's beat grid (Alt bypasses). */
  tlSectionSnap: boolean;
  /** Per-editor guide visibility; visual only, independent of snap and the song tempo map. */
  editorVisibility: EditorVisibilityPrefs;
  /** Settings › PLUGINS › AudioSlice: listen port, API port, token, stereo lanes (this device) */
  audioslice: AudioSliceSettings;
  /** Settings › PLUGINS › SHOTZ [0.52.0]: the switch, listen port, camera lanes, preview lanes, the gates, the ramp, streaming while paused (this device) */
  shotz: ShotzSettings;
  /** STAGE DESIGN › PLAY BAKE: this computer sends the DMX baked in EZY Stage Design for the song that plays (this device; off until switched on) */
  stageDesignPlay: boolean;
  /** KEYFRAMES GRID ▾: the division SNAP lands keys on (engine/kfGrid.ts) */
  kfGrid: KfGridToken;
  /** KEYFRAMES SNAP: the switch the app starts with (the live switch is useApp.kfSnap, copied from here at mount) */
  kfSnap: boolean;
  /** KEYFRAMES SNAP TO ▾ targets */
  kfMagnets: KfMagnets;
  /** KEYFRAMES TIME ▾ format */
  timeFormat: KfTimeFormat;
  /** KEYFRAMES FOLLOW: page the view along with the playhead when zoomed in */
  kfFollow: boolean;
  /** SIGNAL NOTES FOLLOW: the same for the notes view (on, as it always was) */
  snFollow: boolean;
  /** KEYFRAMES VIEW ▾ WAVEFORM / HITS / CUES under the lanes */
  kfLayers: KfLayers;
  /** KEYFRAMES FILTER › TOLERANCE (one of KF_FIT_TOLS) */
  kfFitTol: number;
  /** KEYFRAMES LOOP / REPEAT / STUTTER / CHASE / MOVE options, as last used */
  kfMoves: KfMovesPrefs;
  /** KEYFRAMES VIEW ▾ EXPORT COST: the native-key chips on lanes a LightAct preset binds (on until switched off) */
  kfCostChips: boolean;
  /** DECK VIEWER: the decks one under another, or side by side [0.37.0] */
  deckViewerLayout: DeckViewerLayout;
  /** DECK HISTORY › AUTO CLEAR: entries older than this go (kept ones stay) [0.37.0] */
  deckHistoryAutoClear: DeckHistoryAutoClear;
  /** BACKUP [0.43.0]: this computer's machine keys (devices, paths, the DECK SYNC adapter), kept apart from any show */
  backupMachine: MachineOverlay | null;
  /** BACKUP [0.43.0]: the show this computer last held LIVE (its id and where it saved it) */
  backupLastShow: BackupLastShow | null;
  /** Settings › WEB REMOTE [0.44.0]: the phone page's server (this computer, never the show) */
  webRemote: WebRemotePrefs;
  /** Settings › WEB REMOTE › PHONE ALERTS [0.44.0]: the ntfy server, topic and which alerts go (this computer) */
  phoneAlerts: PhoneAlertPrefs;
  /** CUE CALLER [0.45.0]: the departments this computer's panel calls ([] = all) — an operator's view, not the show */
  cueCallerDepts: string[];
  /** CUE CALLER [0.59.0]: COLUMNS — a column a department — instead of the one big call (this computer) */
  cueCallerColumns: boolean;
  /** CUE SHEET FOLLOW [0.61.4]: the list keeps the next cue in view (this computer; on unless turned off) */
  cueFollow: boolean;
  /** Import from Ableton Live [0.53.0]: the timecode the set's LTC track plays at its 0:00, as typed last (this computer) */
  abletonTcStart: string;
  /** USE AT YOUR OWN RISK [0.62.0]: the notice version this computer accepted (0 = not yet) — never the show's */
  noticeAccepted: number;
  rev: number;
}

export type DeckViewerLayout = 'list' | 'grid';
export type DeckHistoryAutoClear = 'never' | 'daily' | 'weekly' | 'monthly';
export const DECK_HISTORY_AUTO_CLEAR: readonly DeckHistoryAutoClear[] = ['never', 'daily', 'weekly', 'monthly'];

const saved = readJSON<Partial<Prefs>>(LS.prefs, {});

function readTimelineHeights(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([, h]) => typeof h === 'number' && Number.isFinite(h))
    .map(([name, h]) => [name, Math.max(28, Math.min(240, h as number))]));
}

export const SHOTZ_LANE_MIN = 14;
export const SHOTZ_LANE_MAX = 600;
function readShotzHeights(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([, h]) => typeof h === 'number' && Number.isFinite(h))
    .map(([name, h]) => [name, Math.max(SHOTZ_LANE_MIN, Math.min(SHOTZ_LANE_MAX, Math.round(h as number)))]));
}
/** A SHOTZ panel lane's height, at the end of its resize; null gives it back its default. */
export function setShotzHeight(name: string, height: number | null): void {
  const shotzHeights = { ...usePrefs.getState().shotzHeights };
  if (height === null) delete shotzHeights[name];
  else if (Number.isFinite(height)) shotzHeights[name] = Math.max(SHOTZ_LANE_MIN, Math.min(SHOTZ_LANE_MAX, Math.round(height)));
  usePrefs.setState({ shotzHeights });
  persist();
}

/** Persist only at the end of a resize; passing null restores the lane's default. */
export function setTimelineHeight(name: string, height: number | null): void {
  const timelineHeights = { ...usePrefs.getState().timelineHeights };
  if (height === null) delete timelineHeights[name];
  else if (Number.isFinite(height)) timelineHeights[name] = Math.max(28, Math.min(240, height));
  usePrefs.setState({ timelineHeights });
  persist();
}

export const usePrefs = create<Prefs>(() => ({
  timelineHeights: readTimelineHeights(saved.timelineHeights),
  shotzHeights: readShotzHeights(saved.shotzHeights),
  home: typeof saved.home === 'string' ? saved.home : '',
  recent: Array.isArray(saved.recent) ? saved.recent.filter((p): p is string => typeof p === 'string') : [],
  lastProject: typeof saved.lastProject === 'string' ? saved.lastProject : '',
  lyricsModel: typeof saved.lyricsModel === 'string' ? saved.lyricsModel : 'auto',
  stemsOn: saved.stemsOn === 'cpu' ? 'cpu' : 'auto',
  stemsModel: stemsModelOf(saved.stemsModel),
  mcpEnabled: saved.mcpEnabled === true,
  mcpPort: typeof saved.mcpPort === 'number' && saved.mcpPort >= 1024 && saved.mcpPort <= 65535 ? saved.mcpPort : 47410,
  mcpDev: saved.mcpDev === true,
  mcpFollow: saved.mcpFollow !== false,
  earshot: saved.earshot === true,
  unrealBridge: readUnrealBridgeSaved(saved.unrealBridge),
  blenderBridge: readUnrealBridgeSaved(saved.blenderBridge, 47980, 47989),
  shotzBridge: readShotzBridgeSaved(saved.shotzBridge),
  oscViewerOn: saved.oscViewerOn === true,
  oscViewerPort: typeof saved.oscViewerPort === 'number' && saved.oscViewerPort >= 1024 && saved.oscViewerPort <= 65535 ? saved.oscViewerPort : 47420,
  oscInOn: saved.oscInOn === true,
  oscInPort: typeof saved.oscInPort === 'number' && saved.oscInPort >= 1024 && saved.oscInPort <= 65535 ? saved.oscInPort : 9010,
  settingsFull: saved.settingsFull === true,
  lightactExe: typeof saved.lightactExe === 'string' ? saved.lightactExe : '',
  snSnap: saved.snSnap !== false,
  snGrid: typeof saved.snGrid === 'number' && [4, 1, 0.5, 0.25].includes(saved.snGrid) ? saved.snGrid : 1,
  tlSectionSnap: saved.tlSectionSnap === true,
  editorVisibility: readEditorVisibility(saved.editorVisibility),
  audioslice: readAudioSliceSettings(saved.audioslice),
  shotz: readShotzSettings(saved.shotz),
  stageDesignPlay: saved.stageDesignPlay === true,
  kfGrid: isKfGridToken(saved.kfGrid) ? saved.kfGrid : KF_GRID_DEFAULT,
  kfSnap: saved.kfSnap !== false,
  kfMagnets: readKfMagnets(saved.kfMagnets),
  timeFormat: isKfTimeFormat(saved.timeFormat) ? saved.timeFormat : 'beats',
  kfFollow: saved.kfFollow === true,
  snFollow: saved.snFollow !== false,
  kfLayers: readKfLayers(saved.kfLayers),
  kfFitTol: isKfFitTol(saved.kfFitTol) ? saved.kfFitTol : KF_FIT_TOL_DEFAULT,
  kfMoves: readKfMoves(saved.kfMoves),
  kfCostChips: saved.kfCostChips !== false,
  deckViewerLayout: saved.deckViewerLayout === 'grid' ? 'grid' : 'list',
  deckHistoryAutoClear: DECK_HISTORY_AUTO_CLEAR.includes(saved.deckHistoryAutoClear as DeckHistoryAutoClear) ? saved.deckHistoryAutoClear as DeckHistoryAutoClear : 'weekly',
  backupMachine: readBackupMachine(saved.backupMachine),
  backupLastShow: readBackupLastShow(saved.backupLastShow),
  webRemote: readWebRemotePrefs(saved.webRemote),
  phoneAlerts: readPhoneAlertPrefs(saved.phoneAlerts),
  cueCallerDepts: Array.isArray(saved.cueCallerDepts) ? saved.cueCallerDepts.filter((d): d is string => typeof d === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(d)).slice(0, 16) : [],
  cueCallerColumns: saved.cueCallerColumns === true,
  cueFollow: saved.cueFollow !== false,
  abletonTcStart: typeof saved.abletonTcStart === 'string' && /^\d{2}:\d{2}:\d{2}:\d{2}$/.test(saved.abletonTcStart) ? saved.abletonTcStart : '01:00:00:00',
  noticeAccepted: noticeAcceptedFrom(saved.noticeAccepted),
  rev: 0,
}));

function persist() {
  const { home, recent, lastProject, lyricsModel, stemsOn, stemsModel, mcpEnabled, mcpPort, mcpDev, mcpFollow, earshot, unrealBridge, blenderBridge, shotzBridge, oscViewerOn, oscViewerPort, oscInOn, oscInPort, settingsFull, lightactExe, snSnap, snGrid, tlSectionSnap, editorVisibility, audioslice, shotz, stageDesignPlay, kfGrid, kfSnap, kfMagnets, timeFormat, kfFollow, snFollow, kfLayers, kfFitTol, kfMoves, kfCostChips, deckViewerLayout, deckHistoryAutoClear, backupMachine, backupLastShow, webRemote, phoneAlerts, cueCallerDepts, cueCallerColumns, cueFollow, abletonTcStart, noticeAccepted } = usePrefs.getState();
  writeJSON(LS.prefs, { home, recent, lastProject, lyricsModel, stemsOn, stemsModel, mcpEnabled, mcpPort, mcpDev, mcpFollow, earshot, unrealBridge, blenderBridge, shotzBridge, oscViewerOn, oscViewerPort, oscInOn, oscInPort, settingsFull, lightactExe, snSnap, snGrid, tlSectionSnap, editorVisibility, audioslice, shotz, stageDesignPlay, kfGrid, kfSnap, kfMagnets, timeFormat, kfFollow, snFollow, kfLayers, kfFitTol, kfMoves, kfCostChips, deckViewerLayout, deckHistoryAutoClear, backupMachine, backupLastShow, webRemote, phoneAlerts, cueCallerDepts, cueCallerColumns, cueFollow, abletonTcStart, noticeAccepted, timelineHeights: usePrefs.getState().timelineHeights, shotzHeights: usePrefs.getState().shotzHeights });
}

/** BACKUP [0.43.0]: this computer's machine keys (engine/backupOverlay.ts captures them; null forgets them). */
export function setBackupMachine(o: MachineOverlay | null): void {
  usePrefs.setState((s) => ({ backupMachine: o ? readBackupMachine(o) : null, rev: s.rev + 1 }));
  persist();
}

/** BACKUP [0.43.0]: the show this computer holds LIVE, as a returning MAIN looks for it. */
export function setBackupLastShow(last: BackupLastShow | null): void {
  const next = last ? readBackupLastShow(last) : null;
  const cur = usePrefs.getState().backupLastShow;
  if (cur?.showId === next?.showId && cur?.path === next?.path) return;
  usePrefs.setState((s) => ({ backupLastShow: next, rev: s.rev + 1 }));
  persist();
}

/** DECK VIEWER › LIST / GRID (this device). */
export function setDeckViewerLayout(layout: DeckViewerLayout): void {
  usePrefs.setState({ deckViewerLayout: layout === 'grid' ? 'grid' : 'list' });
  persist();
}

/** DECK HISTORY › AUTO CLEAR (this device). */
export function setDeckHistoryAutoClear(every: DeckHistoryAutoClear): void {
  if (!DECK_HISTORY_AUTO_CLEAR.includes(every)) return;
  usePrefs.setState({ deckHistoryAutoClear: every });
  persist();
}

/**
 * KEYFRAMES GRID / SNAP / SNAP TO / TIME / FOLLOW / VIEW layers, FILTER › TOLERANCE, the LOOP / REPEAT / STUTTER /
 * CHASE / MOVE options, VIEW ▾ EXPORT COST and SIGNAL NOTES FOLLOW (this device). Every field is checked before it
 * lands — a wrong type, an unknown grid token or a tolerance that is not one of the chips is left out, never stored —
 * and the targets, layers and move options merge field by field, so ticking KEYS leaves the other targets as they were.
 */
export function setKfPrefs(patch: Partial<Pick<Prefs, 'kfGrid' | 'kfSnap' | 'kfFollow' | 'snFollow' | 'timeFormat' | 'kfFitTol' | 'kfCostChips'>> & { kfMagnets?: Partial<KfMagnets>; kfLayers?: Partial<KfLayers>; kfMoves?: Partial<KfMovesPrefs> }): void {
  usePrefs.setState((s) => {
    const next: Partial<Prefs> = {};
    if (isKfGridToken(patch.kfGrid)) next.kfGrid = patch.kfGrid;
    if (isKfTimeFormat(patch.timeFormat)) next.timeFormat = patch.timeFormat;
    if (isKfFitTol(patch.kfFitTol)) next.kfFitTol = patch.kfFitTol;
    for (const key of ['kfSnap', 'kfFollow', 'snFollow', 'kfCostChips'] as const) if (typeof patch[key] === 'boolean') next[key] = patch[key];
    if (patch.kfMoves && typeof patch.kfMoves === 'object') next.kfMoves = mergeKfMoves(s.kfMoves, patch.kfMoves);
    if (patch.kfMagnets && typeof patch.kfMagnets === 'object') {
      const m: KfMagnets = { ...s.kfMagnets };
      for (const key of Object.keys(m) as (keyof KfMagnets)[]) if (typeof patch.kfMagnets[key] === 'boolean') m[key] = patch.kfMagnets[key];
      next.kfMagnets = m;
    }
    if (patch.kfLayers && typeof patch.kfLayers === 'object') {
      const l: KfLayers = { ...s.kfLayers };
      for (const key of Object.keys(l) as (keyof KfLayers)[]) if (typeof patch.kfLayers[key] === 'boolean') l[key] = patch.kfLayers[key];
      next.kfLayers = l;
    }
    return { ...next, rev: s.rev + 1 };
  });
  persist();
}

export function setEditorVisibility(editor: TempoEditorName, patch: Partial<EditorVisibilitySettings>): void {
  const next: Partial<EditorVisibilitySettings> = {};
  for (const key of ['grid', 'tempo', 'sections'] as const) if (typeof patch[key] === 'boolean') next[key] = patch[key];
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, [editor]: { ...s.editorVisibility[editor], ...next } }, rev: s.rev + 1 }));
  persist();
}

/** Resolve (and remember) the home folder; falls back to Documents\StruKture the first time. */
export async function resolveHome(): Promise<string> {
  let home = usePrefs.getState().home;
  if (!home) {
    const sp = await fs().specialPaths();
    home = sp.defaultHome;
    usePrefs.setState({ home });
    persist();
  }
  return home;
}

export function projectsDir(home: string): string { return join(home, 'Projects'); }
export function songsDir(home: string): string { return join(home, 'Songs'); }

/** Create Projects\ and Songs\ under the home folder (idempotent). */
export async function ensureHomeLayout(): Promise<string> {
  const home = await resolveHome();
  const f = fs();
  try {
    await f.mkdir(home);
    await f.mkdir(projectsDir(home));
    await f.mkdir(songsDir(home));
  } catch (e) {
    log('warn', 'project', `home folder · ${(e as Error).message}`);
  }
  return home;
}

export async function setHome(path: string): Promise<void> {
  const p = path.trim();
  if (!p) return;
  usePrefs.setState((s) => ({ home: p, rev: s.rev + 1 }));
  persist();
  log('info', 'project', `home folder → ${p}`);
  await ensureHomeLayout();
}

export function rememberRecent(path: string): void {
  if (!path) return;
  const recent = [path, ...usePrefs.getState().recent.filter((p) => p !== path)].slice(0, 12);
  usePrefs.setState((s) => ({ recent, lastProject: path, rev: s.rev + 1 }));
  persist();
}

export function forgetRecent(path: string): void {
  const s = usePrefs.getState();
  usePrefs.setState({ recent: s.recent.filter((p) => p !== path), lastProject: s.lastProject === path ? '' : s.lastProject, rev: s.rev + 1 });
  persist();
}

export function clearLastProject(): void {
  usePrefs.setState((s) => ({ lastProject: '', rev: s.rev + 1 }));
  persist();
}

export function setLyricsModel(name: string): void {
  usePrefs.setState((s) => ({ lyricsModel: name || 'auto', rev: s.rev + 1 }));
  persist();
}

/** Settings › MODELS › Stems run on [0.52.2]: the next separations use the GPU when there is one ('auto') or the CPU. */
export function setStemsOn(on: 'auto' | 'cpu'): void {
  usePrefs.setState((s) => ({ stemsOn: on === 'cpu' ? 'cpu' : 'auto', rev: s.rev + 1 }));
  persist();
}

/** Settings › MODELS › Stems made by: what the next separations use. */
export function setStemsModel(model: string): void {
  usePrefs.setState((s) => ({ stemsModel: stemsModelOf(model), rev: s.rev + 1 }));
  persist();
}

/** Settings › MCP: remember the gateway switch, port and developer-tools flag on this device. */
export function setMcpPrefs(patch: Partial<Pick<Prefs, 'mcpEnabled' | 'mcpPort' | 'mcpDev' | 'mcpFollow' | 'earshot'>>): void {
  usePrefs.setState((s) => ({ ...patch, rev: s.rev + 1 }));
  persist();
}

/** USE AT YOUR OWN RISK [0.62.0]: this computer accepted the notice at this version. */
export function setNoticeAccepted(version: number): void {
  usePrefs.setState((s) => ({ noticeAccepted: noticeAcceptedFrom(version), rev: s.rev + 1 }));
  persist();
}

/** Import from Ableton Live [0.53.0]: the LTC start typed last (HH:MM:SS:FF). */
export function setAbletonTcStart(tc: string): void {
  if (!/^\d{2}:\d{2}:\d{2}:\d{2}$/.test(tc) || usePrefs.getState().abletonTcStart === tc) return;
  usePrefs.setState((s) => ({ abletonTcStart: tc, rev: s.rev + 1 }));
  persist();
}

/** CUE CALLER [0.59.0]: COLUMNS on / off (this computer). */
export function setCueCallerColumns(on: boolean): void {
  usePrefs.setState((s) => ({ cueCallerColumns: on, rev: s.rev + 1 }));
  persist();
}

/** CUE SHEET FOLLOW [0.61.4]: on / off (this computer). */
export function setCueFollow(on: boolean): void {
  if (usePrefs.getState().cueFollow === on) return;
  usePrefs.setState((s) => ({ cueFollow: on, rev: s.rev + 1 }));
  persist();
}

/** CUE CALLER [0.45.0]: the departments this computer's panel calls ([] = all). */
export function setCueCallerDepts(depts: string[]): void {
  usePrefs.setState((s) => ({ cueCallerDepts: [...new Set(depts)].filter((d) => /^[a-z][a-z0-9-]{0,39}$/.test(d)).slice(0, 16), rev: s.rev + 1 }));
  persist();
}

/** Settings › WEB REMOTE [0.44.0]: a change to the phone server's settings, read back through the same checks. */
export function setWebRemotePrefs(patch: Partial<WebRemotePrefs>): void {
  usePrefs.setState((s) => ({ webRemote: readWebRemotePrefs({ ...s.webRemote, ...patch }), rev: s.rev + 1 }));
  persist();
}

/** Settings › WEB REMOTE › PHONE ALERTS [0.44.0]. */
export function setPhoneAlertPrefs(patch: Partial<PhoneAlertPrefs>): void {
  usePrefs.setState((s) => ({ phoneAlerts: readPhoneAlertPrefs({ ...s.phoneAlerts, ...patch }), rev: s.rev + 1 }));
  persist();
}

/** Settings › UNREAL BRIDGE [0.41.0]: merge, read back (a bad network or port is never stored) and remember on this device. */
export function setUnrealBridgePrefs(patch: Partial<UnrealBridgePrefs>): void {
  usePrefs.setState((s) => ({ unrealBridge: readUnrealBridgeSaved({ ...s.unrealBridge, ...patch }), rev: s.rev + 1 }));
  persist();
}

/** Settings › BLENDER BRIDGE [0.72.0]: merge, read back (a bad network or port is never stored) and remember on this device. */
export function setBlenderBridgePrefs(patch: Partial<UnrealBridgePrefs>): void {
  usePrefs.setState((s) => ({ blenderBridge: readUnrealBridgeSaved({ ...s.blenderBridge, ...patch }, 47980, 47989), rev: s.rev + 1 }));
  persist();
}

/** Settings › SHOTZ BRIDGE [0.51.0]: merge, read back (a bad network or port is never stored) and remember on this device. */
export function setShotzBridgePrefs(patch: Partial<ShotzBridgePrefs>): void {
  usePrefs.setState((s) => ({ shotzBridge: readShotzBridgeSaved({ ...s.shotzBridge, ...patch }), rev: s.rev + 1 }));
  persist();
}

/** SIGNAL NOTES magnet: remember the snap switch and grid division on this device. */
export function setSnapPrefs(patch: Partial<Pick<Prefs, 'snSnap' | 'snGrid'>>): void {
  usePrefs.setState((s) => ({ ...patch, rev: s.rev + 1 }));
  persist();
}

export function setSectionSnap(enabled: boolean): void {
  usePrefs.setState({ tlSectionSnap: enabled });
  persist();
}

/** Settings › PLUGINS: the AudioSlice plugin's device-local settings. */
export function setAudioSlicePrefs(next: AudioSliceSettings): void {
  usePrefs.setState((s) => ({ audioslice: readAudioSliceSettings(next), rev: s.rev + 1 }));
  persist();
}

/** Settings › PLUGINS › SHOTZ [0.52.0]: the SHOTZ plugin's device-local settings. */
export function setShotzPrefs(next: ShotzSettings): void {
  usePrefs.setState((s) => ({ shotz: readShotzSettings(next), rev: s.rev + 1 }));
  persist();
}

/** STAGE DESIGN › PLAY BAKE. */
export function setStageDesignPlay(on: boolean): void {
  usePrefs.setState((s) => ({ stageDesignPlay: on, rev: s.rev + 1 }));
  persist();
}

/** Export to LightAct › Open copy: the LightAct program on this device ('' = ask again). */
export function setLightactExe(path: string): void {
  usePrefs.setState((s) => ({ lightactExe: path, rev: s.rev + 1 }));
  persist();
}

/** ⛶ in the Settings header: the dialog fills the window (this device). */
export function setSettingsFull(full: boolean): void {
  usePrefs.setState((s) => ({ settingsFull: full, rev: s.rev + 1 }));
  persist();
}

/** OSC COMMANDS › INCOMING (this device): the port StruKture listens on for other senders. */
export function setOscInPrefs(patch: { oscInOn?: boolean; oscInPort?: number }): void {
  usePrefs.setState((s) => ({ ...(patch.oscInOn !== undefined ? { oscInOn: patch.oscInOn } : {}), ...(patch.oscInPort !== undefined ? { oscInPort: Math.max(1024, Math.min(65535, Math.round(patch.oscInPort))) } : {}), rev: s.rev + 1 }));
  persist();
}

/** Settings › OSC & NETWORK › NETWORK VIEWER (this device). */
export function setOscViewerPrefs(patch: { oscViewerOn?: boolean; oscViewerPort?: number }): void {
  usePrefs.setState((s) => ({ ...(patch.oscViewerOn !== undefined ? { oscViewerOn: patch.oscViewerOn } : {}), ...(patch.oscViewerPort !== undefined ? { oscViewerPort: Math.max(1024, Math.min(65535, Math.round(patch.oscViewerPort))) } : {}), rev: s.rev + 1 }));
  persist();
}
