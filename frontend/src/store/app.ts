import type { SongChannel } from '@/engine/channel';
/**
 * Reactive UI state (the prototype's `state`) + song list. Engine data
 * (play position, decoded audio, curves, notes…) is deliberately NOT here —
 * see engine/.
 */
import { create } from 'zustand';
import {
  addPanel as addPanelOp, bringToFront, clone, closePanel as closeOp, dockPanel as dockOp, dockToEdge, floatPanel,
  moveFloat, PRESETS, resizeFloat, resizeSplit, swapPanels as swapOp, type Divider, type DockState, type DockTree,
  type PanelKey, type Zone,
} from '@/dock/tree';
import { LS, readJSON, writeJSON } from '@/persist/local';
import { log } from '@/log/log';
import type { SettingsTab } from '@/settings/settings';
import type { LogLevel } from '@/log/log';
import { addCue, cueRefusedForFiller } from '@/engine/cues';
import { markProjectDirty } from '@/engine/projectStore';
import type { Fingerprint } from '@/engine/library';
import { wsSize, wsX, wsY } from '@/shell/wsRef';
import type { KfPoint } from '@/engine/state';
import type { DjLink } from '@/engine/deckMatch';

/** What the KEYFRAMES right-click dialog was opened on. `beat` / `value` are where the click was (canvas only). */
export interface KfMenuState {
  x: number;
  y: number;
  target: 'key' | 'segment' | 'lane' | 'parameter' | 'range' | 'kfgroup';
  /** the lane (for a parameter: its first lane; for a range: the lane under the click, or ''; for a KEYFRAMES group: '') */
  trId: string;
  /** a sub-body the dialog opens on instead of its main one: LOOP…, REPEAT…, STUTTER…, CHASE…, FILTER…, PREVIEW EXPORT, COPY GROUPS TO… */
  sub?: 'loop' | 'repeat' | 'stutter' | 'chase' | 'filter' | 'preview' | 'copygroups';
  /** sub 'loop' opened by a KEY's 'Loop I → O…' [0.49.1]: the move loops its lane between the loop's I and O, not the selection */
  loopIo?: boolean;
  /** target 'parameter': the group */
  groupId?: string;
  /** target 'kfgroup' [0.49.0]: the KEYFRAMES group (state.ts KfGroup) */
  kfGroupId?: string;
  /** the key (target 'key') or the key the segment starts at (target 'segment') — the array itself, not its index */
  key?: KfPoint;
  beat?: number;
  value?: number;
  from: 'canvas' | 'list';
}

export type JobState = 'DONE' | 'RUNNING…' | '—';

/**
 * FILLER [0.58.0]: what makes a set-list entry a filler — a look to punt with when a track has no programmed visuals. It
 * has no audio: its own routes (pinned to its id), KEYFRAMES lanes that loop `bars` bars on the live beat (engine/fillers.ts),
 * a MOODS setting and a TRANSPORT cue per app (TransportApp.songAddr / songValues keyed by its id).
 */
export interface FillerSpec {
  /** the loop's length in bars of 4 beats: 1, 2, 4, 8 or 16 */
  bars: number;
  /** the tempo its lanes are drawn at in KEYFRAMES, and the one it runs at with no live beat to follow */
  bpm: number;
  /** the filler DECK SYNC falls back to on a track that is not in the set list (exactly one while any filler exists) */
  isDefault?: boolean;
  /** MOODS faders it moves when it starts (mood id → 0..1); they go back when it ends */
  moods?: Record<string, number>;
}

export interface Song {
  /** `song_<sha256[0:12]>` of the audio bytes when known (song library id), else a session id */
  id: string;
  name: string;
  /** seconds; null until decoded */
  dur: number | null;
  bpm: number | null;
  nEv: number | null;
  /** HH:MM:SS:FF show-clock value at song time zero */
  tcOffset: string;
  /** music channel: 'left' | 'right' plays and analyses that side only (timecode on the other); undefined = stereo */
  channel?: SongChannel;
  /** file path (native) or object URL (browser) */
  source: string;
  /** identity of the audio bytes (schema 3 projects, song library) */
  fingerprint?: Fingerprint;
  /** DECK SYNC: the rekordbox track this song is (title, artist, length, the decks it was seen on) */
  dj?: DjLink;
  /** the audio file could not be read at its path — Relink audio… restores it */
  missing?: boolean;
  /** audio still decoding in the background after project open (activating the song loads it first) */
  loading?: boolean;
  /** FILLER [0.58.0]: present on a filler entry (no audio: source '', dur null, no fingerprint) — engine/fillers.ts */
  filler?: FillerSpec;
  jobs: { stems: JobState; analyze: JobState; midi: JobState; cues: JobState };
}

/**
 * FILLER [0.58.0]: a set-list entry that is a filler, not a song (no audio, no analysis, no TC offset). A function
 * declaration, so it exists from the moment the module graph links: engine/fillers.ts aliases it at its top level, and
 * an import cycle may run that before this module's body.
 */
export function isFillerEntry(s: Pick<Song, 'filler'> | null | undefined): boolean { return !!s?.filler; }

export type DropHint = { p: '__ws'; zone: Exclude<Zone, 'center'> } | { p: '__float'; zone: 'float'; x: number; y: number } | { p: PanelKey; zone: Zone };

export interface AppState {
  ready: boolean;
  anStep: number;
  preset: string;
  dock: DockState;
  userLayouts: Record<string, DockTree>;
  drawer: boolean;
  settingsOpen: boolean;
  stTab: SettingsTab;
  logLevel: LogLevel | 'all';
  logQ: string;
  addMenu: boolean;
  prMenu: { key: string; x: number; y: number } | null;
  dropHint: DropHint | null;
  songs: Song[];
  activeSong: number;
  songMenu: number;
  tcEditSong: number;
  /** SET LIST: the place a dragged row would go — 0 above the first row, the number of rows under the last */
  songDragOver: number | null;
  midiLearn: string | null;
  err: string | null;
  /** timeline lanes collapsed to a compact label row */
  laneHidden: Record<string, boolean>;
  /** bumped when the active analysis changes (panels re-render their DOM parts) */
  analysisRev: number;
  /** Curve Lab source lane ('NOTE' or a timeline lane name) */
  selLane: string;
  selEv: number;
  secIdx: number;
  wfZoom: number;
  wfFollow: boolean;
  /** selected signal note id */
  snSel: string | null;
  blendLane: string;
  blendMode: 'ADD' | 'MULT' | 'MAX';
  blendAmt: number;
  ntMenu: { x: number; y: number; noteId: string | null; lane: number; beat: number } | null;
  /** right-click on a lane name in SIGNAL NOTES */
  laneMenu: { x: number; y: number; lane: number } | null;
  /** CURVE LAB shape-editor point: segment interpolation */
  edMenu: { x: number; y: number; i: number } | null;
  /** KEYFRAMES right-click dialog: a key (or the selection it is in), a segment, or a lane — workspace coords */
  kfMenu: KfMenuState | null;
  /** KEYFRAMES DRAW mode (✎ / D): a press on a lane draws keys instead of selecting, scrubbing or dragging */
  kfDraw: boolean;
  /** floating note info cards (workspace-relative px) */
  snCards: { id: string; x: number; y: number; z: number }[];
  laneDragOver: number | null;
  /** bumped when a lane curve config changes (Curve Lab re-render) */
  curvesRev: number;
  /** ANALYSIS "+ BAND ▾" dropdown */
  anMenu: boolean;
  // keyframes
  kfSel: string | null;
  /**
   * kfSel was put there by the app, not picked by the user: a song load selects its first lane, and so does a
   * fallback when the selected lane goes (an undo, DEL TRACK, a parameter deleted). F from another panel keys only
   * a lane the user picked — a lane nobody chose, which may be routed live, must not take a key and an undo step.
   */
  kfSelAuto: boolean;
  kfSnap: boolean;
  kfSrc: string;
  // cues
  cueFilter: string | null;
  cueQuery: string;
  cueCards: { id: string; x: number; y: number; z: number }[];
  // routing
  srcQ: string;
  srcPick: { id: string; x: number; y: number } | null;
  srcPickQ: string;
  /** MIDI panel selection: 'd<row>-<i>' drum hit or 'b-<i>' bass note */
  selNote: string | null;
  // sections editor (TIMELINE › ✎ SECTIONS)
  secEditor: boolean;
  secEditorPos: { x: number; y: number };
  secMenu: { i: number; x: number; y: number } | null;
}

export interface AppActions {
  setReady: (ready: boolean) => void;
  setAnStep: (i: number) => void;
  bumpAnalysis: () => void;
  // layout
  choosePreset: (key: string) => void;
  resetLayout: () => void;
  saveLayoutTo: (key: string) => void;
  saveLayoutAs: (name: string) => void;
  resetPresetToFactory: (key: string) => void;
  deleteLayout: (key: string) => void;
  openPresetMenu: (key: string, x: number, y: number) => void;
  closePresetMenu: () => void;
  // dock
  dockPanel: (from: PanelKey, target: PanelKey, zone: Zone) => void;
  dockEdge: (from: PanelKey, zone: Exclude<Zone, 'center'>) => void;
  floatAt: (from: PanelKey, x: number, y: number, w: number, h: number) => void;
  addPanel: (key: PanelKey, wsW: number, wsH: number) => void;
  swapPanels: (from: PanelKey, to: PanelKey) => void;
  closePanel: (key: PanelKey) => void;
  toggleMax: (key: PanelKey) => void;
  focusFloat: (key: PanelKey) => void;
  moveFloat: (key: PanelKey, x: number, y: number) => void;
  resizeFloat: (key: PanelKey, w: number, h: number) => void;
  resizeDivider: (div: Pick<Divider, 'path' | 'idx'>, a0: number, b0: number, dSz: number) => void;
  setDropHint: (hint: DropHint | null) => void;
  // chrome
  toggleDrawer: () => void;
  toggleAddMenu: () => void;
  closeMenus: () => void;
  openSettings: (open: boolean) => void;
  setSettingsTab: (tab: SettingsTab) => void;
  setLogLevel: (level: LogLevel | 'all') => void;
  setLogQ: (q: string) => void;
  setMidiLearn: (target: string | null) => void;
  setError: (err: string | null) => void;
  // songs (metadata only; engine/songs.ts drives decode/analysis)
  addSong: (song: Pick<Song, 'name' | 'dur' | 'bpm' | 'nEv' | 'source'> & Partial<Pick<Song, 'id' | 'fingerprint' | 'missing' | 'tcOffset' | 'channel' | 'dj' | 'filler'>>, opts?: { /** false = append only (bulk import): keep the active song and the drawer */ activate?: boolean }) => number;
  updateSong: (i: number, patch: Partial<Song>) => void;
  removeSong: (i: number) => void;
  reorderSong: (from: number, to: number) => void;
  /** whole-set reorder by song ids (ORDER FROM CSV, MCP); ids not listed keep their relative order at the end */
  setSongOrder: (ids: string[]) => void;
  setSongMenu: (i: number) => void;
  setTcEditSong: (i: number) => void;
  setSongDragOver: (i: number | null) => void;
  setSongTcOffset: (i: number, tc: string) => void;
  /** DECK SYNC: link a song to its rekordbox track (undefined = unlink) */
  setSongDj: (i: number, dj: DjLink | undefined) => void;
  setJob: (i: number, job: keyof Song['jobs'], state: JobState) => void;
  // panels
  toggleLane: (name: string) => void;
  setSelLane: (lane: string) => void;
  setSecIdx: (i: number) => void;
  setWfZoom: (z: number) => void;
  setWfFollow: (on: boolean) => void;
  // signal notes / curve lab
  setSnSel: (id: string | null) => void;
  setSelEv: (i: number) => void;
  setBlendLane: (lane: string) => void;
  setBlendMode: (mode: 'ADD' | 'MULT' | 'MAX') => void;
  setBlendAmt: (amt: number) => void;
  setNtMenu: (m: AppState['ntMenu']) => void;
  setLaneMenu: (m: AppState['laneMenu']) => void;
  setEdMenu: (m: AppState['edMenu']) => void;
  setKfMenu: (m: KfMenuState | null) => void;
  setKfDraw: (on: boolean) => void;
  openNoteCard: (id: string, x: number, y: number) => void;
  closeNoteCard: (id: string) => void;
  moveNoteCard: (id: string, x: number, y: number) => void;
  focusNoteCard: (id: string) => void;
  clearNoteCards: () => void;
  setLaneDragOver: (i: number | null) => void;
  bumpCurves: () => void;
  setAnMenu: (open: boolean) => void;
  // keyframes
  /** the user picks a lane (a click in the list or on a key, the GENERATOR's target, EXPAND…) */
  setKfSel: (id: string | null) => void;
  /** the app selects a lane by itself (a song load, a fallback to the first lane) — see kfSelAuto */
  setKfSelAuto: (id: string | null) => void;
  setKfSnap: (on: boolean) => void;
  setKfSrc: (src: string) => void;
  // cues
  setCueFilter: (dept: string | null) => void;
  setCueQuery: (query: string) => void;
  /** open (or raise) the floating cue card; cx/cy are client coords near the click */
  openCueCard: (id: string, cx?: number, cy?: number) => void;
  closeCueCard: (id: string) => void;
  moveCueCard: (id: string, x: number, y: number) => void;
  addCueAt: (t: number, cx?: number, cy?: number) => void;
  // routing
  setSrcQ: (q: string) => void;
  setSrcPick: (p: AppState['srcPick']) => void;
  setSrcPickQ: (q: string) => void;
  setSelNote: (id: string | null) => void;
  setSecEditor: (open: boolean) => void;
  setSecEditorPos: (x: number, y: number) => void;
  setSecMenu: (m: AppState['secMenu']) => void;
}

export type AppStore = AppState & AppActions;

const loadedLayouts = readJSON<Record<string, DockTree>>(LS.layouts, {});

function presetLayout(userLayouts: Record<string, DockTree>, key: string): DockTree {
  return userLayouts[key] ?? PRESETS[key] ?? PRESETS.STUDIO;
}

export function allPresetKeys(userLayouts: Record<string, DockTree>): string[] {
  return [...Object.keys(PRESETS), ...Object.keys(userLayouts).filter((k) => !PRESETS[k])];
}

let songSeq = 1;

export const useApp = create<AppStore>((set, get) => ({
  ready: true,
  anStep: 0,
  preset: 'STUDIO',
  dock: { layout: clone(presetLayout(loadedLayouts, 'STUDIO')), floats: {}, maxPanel: null, zTop: 50 },
  userLayouts: loadedLayouts,
  drawer: false,
  settingsOpen: false,
  stTab: 'audio',
  logLevel: 'all',
  logQ: '',
  addMenu: false,
  prMenu: null,
  dropHint: null,
  songs: [],
  activeSong: 0,
  songMenu: -1,
  tcEditSong: -1,
  songDragOver: null,
  midiLearn: null,
  err: null,
  laneHidden: {},
  analysisRev: 0,
  selLane: 'ENERGY',
  selEv: 0,
  secIdx: -1,
  wfZoom: 8,
  wfFollow: true,
  snSel: null,
  blendLane: 'none',
  blendMode: 'ADD',
  blendAmt: 0.5,
  ntMenu: null,
  laneMenu: null,
  edMenu: null,
  kfMenu: null,
  kfDraw: false,
  snCards: [],
  laneDragOver: null,
  curvesRev: 0,
  anMenu: false,
  kfSel: 'kt1',
  kfSelAuto: true,
  kfSnap: true,
  kfSrc: 'ENERGY',
  cueFilter: null,
  cueQuery: '',
  cueCards: [],
  srcQ: '',
  srcPick: null,
  srcPickQ: '',
  selNote: null,
  secEditor: false,
  secEditorPos: { x: 140, y: 48 },
  secMenu: null,

  setReady: (ready) => set({ ready }),
  setAnStep: (anStep) => set({ anStep }),
  bumpAnalysis: () => set((s) => ({ analysisRev: s.analysisRev + 1 })),

  choosePreset: (key) => {
    markProjectDirty('project');
    const layout = clone(presetLayout(get().userLayouts, key));
    set({ preset: key, dock: { layout, floats: {}, maxPanel: null, zTop: get().dock.zTop }, prMenu: null });
  },
  resetLayout: () => {
    const s = get();
    set({ dock: { ...s.dock, layout: clone(presetLayout(s.userLayouts, s.preset)) } });
  },
  saveLayoutTo: (key) => {
    const s = get();
    const userLayouts = { ...s.userLayouts, [key]: clone(s.dock.layout) };
    writeJSON(LS.layouts, userLayouts);
    log('info', 'layout', `saved layout → ${key}`);
    markProjectDirty('project');
    set({ userLayouts, prMenu: null });
  },
  saveLayoutAs: (name) => {
    const nm = name.trim().toUpperCase();
    if (!nm) { set({ prMenu: null }); return; }
    const s = get();
    const userLayouts = { ...s.userLayouts, [nm]: clone(s.dock.layout) };
    writeJSON(LS.layouts, userLayouts);
    log('info', 'layout', `new layout → ${nm}`);
    markProjectDirty('project');
    set({ userLayouts, prMenu: null, preset: nm });
  },
  resetPresetToFactory: (key) => {
    const s = get();
    const userLayouts = { ...s.userLayouts };
    delete userLayouts[key];
    writeJSON(LS.layouts, userLayouts);
    set({ userLayouts, prMenu: null, preset: key, dock: { layout: clone(PRESETS[key]), floats: {}, maxPanel: null, zTop: s.dock.zTop } });
  },
  deleteLayout: (key) => {
    const s = get();
    const userLayouts = { ...s.userLayouts };
    delete userLayouts[key];
    writeJSON(LS.layouts, userLayouts);
    const nk = s.preset === key ? 'STUDIO' : s.preset;
    set({ userLayouts, prMenu: null, preset: nk, dock: { layout: clone(presetLayout(userLayouts, nk)), floats: {}, maxPanel: null, zTop: s.dock.zTop } });
  },
  openPresetMenu: (key, x, y) => set({ prMenu: { key, x, y } }),
  closePresetMenu: () => set({ prMenu: null }),

  dockPanel: (from, target, zone) => {
    const s = get();
    if (from === target) { set({ dropHint: null }); return; }
    log('info', 'layout', `dock ${from} → ${target} · ${zone}`);
    set({ dock: dockOp(s.dock, from, target, zone), dropHint: null });
  },
  dockEdge: (from, zone) => {
    log('info', 'layout', `dock ${from} → workspace · ${zone}`);
    set({ dock: dockToEdge(get().dock, from, zone), dropHint: null });
  },
  floatAt: (from, x, y, w, h) => set({ dock: floatPanel(get().dock, from, x, y, w, h), dropHint: null }),
  addPanel: (key, wsW, wsH) => {
    const s = get();
    const next = addPanelOp(s.dock, key, wsW, wsH);
    if (next.floats[key] && !s.dock.floats[key]) log('info', 'layout', `open ${key} (floating)`);
    set({ dock: next, addMenu: false });
  },
  swapPanels: (from, to) => set({ dock: swapOp(get().dock, from, to) }),
  closePanel: (key) => { log('info', 'layout', `close ${key}`); set({ dock: closeOp(get().dock, key) }); },
  toggleMax: (key) => set({ dock: { ...get().dock, maxPanel: get().dock.maxPanel === key ? null : key } }),
  focusFloat: (key) => set({ dock: bringToFront(get().dock, key) }),
  moveFloat: (key, x, y) => set({ dock: moveFloat(get().dock, key, x, y) }),
  resizeFloat: (key, w, h) => set({ dock: resizeFloat(get().dock, key, w, h) }),
  resizeDivider: (div, a0, b0, dSz) => set({ dock: { ...get().dock, layout: resizeSplit(get().dock.layout, div, a0, b0, dSz) } }),
  setDropHint: (hint) => {
    const h = get().dropHint;
    if (!h && !hint) return;
    if (h && hint && h.p === hint.p && h.zone === hint.zone) {
      if (hint.p !== '__float') return;
      const hx = (h as { x?: number }).x ?? 0;
      const hy = (h as { y?: number }).y ?? 0;
      if (Math.abs(hx - hint.x) <= 8 && Math.abs(hy - hint.y) <= 8) return;
    }
    set({ dropHint: hint });
  },

  toggleDrawer: () => set({ drawer: !get().drawer, addMenu: false, songMenu: -1, tcEditSong: -1 }),
  toggleAddMenu: () => set({ addMenu: !get().addMenu, drawer: false }),
  closeMenus: () => set({ addMenu: false, prMenu: null }),
  openSettings: (open) => set({ settingsOpen: open, addMenu: false }),
  setSettingsTab: (stTab) => set({ stTab }),
  setLogLevel: (logLevel) => set({ logLevel }),
  setLogQ: (logQ) => set({ logQ }),
  setMidiLearn: (midiLearn) => set({ midiLearn }),
  setError: (err) => set({ err }),

  addSong: (song, opts) => {
    const s = get();
    const full: Song = {
      id: `song_${songSeq++}_${Date.now().toString(36)}`, tcOffset: '00:00:00:00',
      jobs: { stems: '—', analyze: '—', midi: '—', cues: '—' }, ...song,
    };
    if (!full.id) full.id = `song_${songSeq++}_${Date.now().toString(36)}`;
    const songs = [...s.songs, full];
    if (opts?.activate === false) set({ songs }); else set({ songs, activeSong: songs.length - 1, drawer: false, songMenu: -1 });
    log('info', 'set list', `added "${full.name}"`);
    markProjectDirty('project');
    return songs.length - 1;
  },
  updateSong: (i, patch) => set({ songs: get().songs.map((sg, j) => (j === i ? { ...sg, ...patch } : sg)) }),
  removeSong: (i) => {
    const s = get();
    const songs = s.songs.filter((_, j) => j !== i);
    const act = s.activeSong > i ? s.activeSong - 1 : Math.min(s.activeSong, songs.length - 1);
    log('info', 'set list', `removed "${s.songs[i]?.name ?? ''}"`);
    set({ songs, activeSong: Math.max(0, act), songMenu: -1, tcEditSong: -1 });
    markProjectDirty('project');
  },
  reorderSong: (from, to) => {
    const s = get();
    const dest = from < to ? to - 1 : to;
    // let go where it was, or gone from the set while it was dragged
    if (!s.songs[from] || dest === from) { set({ songDragOver: null }); return; }
    const arr = [...s.songs];
    const [mv] = arr.splice(from, 1);
    arr.splice(dest, 0, mv);
    let act = s.activeSong;
    if (s.activeSong === from) act = dest;
    else if (from < s.activeSong && dest >= s.activeSong) act -= 1;
    else if (from > s.activeSong && dest <= s.activeSong) act += 1;
    set({ songs: arr, activeSong: act, songDragOver: null, songMenu: -1 });
    markProjectDirty('project');
  },
  setSongOrder: (ids) => {
    const s = get();
    const byId = new Map(s.songs.map((sg) => [sg.id, sg]));
    const seen = new Set<string>();
    const arr = ids.map((id) => byId.get(id)).filter((sg): sg is Song => !!sg && !seen.has(sg.id) && !!seen.add(sg.id));
    for (const sg of s.songs) if (!seen.has(sg.id)) arr.push(sg);
    const activeId = s.songs[s.activeSong]?.id;
    const act = Math.max(0, arr.findIndex((sg) => sg.id === activeId));
    set({ songs: arr, activeSong: act, songDragOver: null, songMenu: -1 });
    markProjectDirty('project');
  },
  setSongMenu: (i) => set({ songMenu: i, tcEditSong: get().tcEditSong === i ? get().tcEditSong : -1 }),
  setTcEditSong: (i) => set({ tcEditSong: i }),
  setSongDragOver: (i) => set({ songDragOver: i }),
  setSongTcOffset: (i, tc) => { set({ songs: get().songs.map((sg, j) => (j === i ? { ...sg, tcOffset: tc } : sg)) }); markProjectDirty('song'); },
  setSongDj: (i, dj) => { set({ songs: get().songs.map((sg, j) => (j === i ? { ...sg, dj } : sg)) }); markProjectDirty('song'); },
  setJob: (i, job, state) => set({ songs: get().songs.map((sg, j) => (j === i ? { ...sg, jobs: { ...sg.jobs, [job]: state } } : sg)) }),

  toggleLane: (name) => set({ laneHidden: { ...get().laneHidden, [name]: !get().laneHidden[name] } }),
  setSelLane: (selLane) => set({ selLane }),
  setSecIdx: (secIdx) => { if (get().secIdx !== secIdx) set({ secIdx }); },
  setWfZoom: (wfZoom) => set({ wfZoom }),
  setWfFollow: (wfFollow) => set({ wfFollow }),

  setSnSel: (snSel) => set({ snSel }),
  setSelEv: (selEv) => set({ selEv }),
  setBlendLane: (blendLane) => set({ blendLane }),
  setBlendMode: (blendMode) => set({ blendMode }),
  setBlendAmt: (blendAmt) => set({ blendAmt: Math.max(0, Math.min(1, blendAmt)) }),
  setNtMenu: (ntMenu) => set({ ntMenu }),
  setLaneMenu: (laneMenu) => set({ laneMenu }),
  setEdMenu: (edMenu) => set({ edMenu }),
  setKfMenu: (kfMenu) => set({ kfMenu }),
  setKfDraw: (kfDraw) => set({ kfDraw }),
  openNoteCard: (id, x, y) => {
    const s = get();
    const zTop = s.dock.zTop + 1;
    const exists = s.snCards.find((c) => c.id === id);
    const snCards = exists ? s.snCards.map((c) => (c.id === id ? { ...c, z: zTop } : c)) : [...s.snCards, { id, x, y, z: zTop }];
    set({ snCards, dock: { ...s.dock, zTop }, snSel: id, selLane: 'NOTE' });
  },
  closeNoteCard: (id) => set({ snCards: get().snCards.filter((c) => c.id !== id) }),
  moveNoteCard: (id, x, y) => set({ snCards: get().snCards.map((c) => (c.id === id ? { ...c, x, y } : c)) }),
  focusNoteCard: (id) => { const s = get(); const zTop = s.dock.zTop + 1; set({ snCards: s.snCards.map((c) => (c.id === id ? { ...c, z: zTop } : c)), dock: { ...s.dock, zTop } }); },
  clearNoteCards: () => set({ snCards: [] }),
  setLaneDragOver: (laneDragOver) => set({ laneDragOver }),
  bumpCurves: () => set((s) => ({ curvesRev: s.curvesRev + 1 })),
  setAnMenu: (anMenu) => set({ anMenu }),

  setKfSel: (kfSel) => set({ kfSel, kfSelAuto: false }),
  setKfSelAuto: (kfSel) => set({ kfSel, kfSelAuto: true }),
  setKfSnap: (kfSnap) => set({ kfSnap }),
  setKfSrc: (kfSrc) => set({ kfSrc }),

  setCueFilter: (cueFilter) => set({ cueFilter }),
  setCueQuery: (cueQuery) => set({ cueQuery }),
  openCueCard: (id, cx, cy) => {
    const s = get();
    const ws = wsSize();
    const zTop = s.dock.zTop + 1;
    let cards = s.cueCards;
    if (!cards.find((c) => c.id === id)) {
      let x = cx != null ? wsX(cx) + 10 : 140 + cards.length * 30;
      let y = cy != null ? wsY(cy) + 10 : 60 + cards.length * 26;
      x = Math.max(0, Math.min(ws.w - 250, x));
      y = Math.max(0, Math.min(ws.h - 230, y));
      cards = [...cards, { id, x, y, z: zTop }];
    } else cards = cards.map((c) => (c.id === id ? { ...c, z: zTop } : c));
    set({ cueCards: cards, dock: { ...s.dock, zTop } });
  },
  closeCueCard: (id) => set({ cueCards: get().cueCards.filter((c) => c.id !== id) }),
  moveCueCard: (id, x, y) => set({ cueCards: get().cueCards.map((c) => (c.id === id ? { ...c, x, y } : c)) }),
  addCueAt: (t, cx, cy) => {
    if (cueRefusedForFiller()) return;   // FILLER [0.58.0]: M, TIMELINE's double-click — a filler takes no cue
    const c = addCue(t);
    get().openCueCard(c.id, cx, cy);
  },

  setSrcQ: (srcQ) => set({ srcQ }),
  setSrcPick: (srcPick) => set({ srcPick, srcPickQ: srcPick ? get().srcQ : '' }),
  setSrcPickQ: (srcPickQ) => set({ srcPickQ }),
  setSelNote: (selNote) => set({ selNote }),
  setSecEditor: (secEditor) => set({ secEditor, secMenu: null }),
  setSecEditorPos: (x, y) => set({ secEditorPos: { x, y } }),
  setSecMenu: (secMenu) => set({ secMenu }),
}));

export const useActiveSong = () => useApp((s) => s.songs[s.activeSong] ?? null);
