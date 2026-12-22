import { secondsToBeat, songBarCounter, tempoGridLines } from './tempoMap';
/**
 * KEYFRAMES canvas: beat ↔ pixel mapping with wheel zoom / pan (`E.kfZoom`,
 * `E.kfOff`), the multi-track draw (sections, beat grid, loop span, keys,
 * mood ghost, marquee) and hit testing. Selection state lives in `kfUi`: the
 * dragged key, the single selected key and the multi-selection (key array
 * references — stable across sorts and in-place edits).
 */
import { create } from 'zustand';
import { currentWavePaint, cv } from './draw';
import { allSongData, E, onActiveSong, type KfPoint, type KfTrack } from './state';
import type { Analysis } from './analysis';
import { frameNow, fullFrameSince, markDirty, redrawNow, redrawSoon } from './tick';
import { refreshKeyframes, setKfSolo, trackBaseAt, useKeyframes } from './keyframes';
import { moodOutput, moodTouches } from './moods';
import { hasStrip, kfRows, layoutKfRows, type KfRow } from './parameterGroups';
import { groupAndBelow, groupChain, groupPath, groupTree, laneLocked, lanesInGroup, lockedKeys } from './kfGroups';
import { totalBeats } from './notes';
import { useTransport } from './clock';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { log } from '@/log/log';
import { drawEditorTempoMarkers, EDITOR_TEMPO_H } from './editorTempoMarkers';
import { canBend, CUT_UNIT_BEATS, hitSegment, keyMode } from './kfEdit';
import { sampleKeys, slopesOfMode } from './parameterEvaluation';
// (a leaf outside the engine's import cycle: the modes' glyphs — read at draw time only)
import { glyphOfMode } from './modeUi';
import { clampEditorOffset, clampEditorZoom, editorZoomView } from './editorZoom';
// (outside the engine's import cycle: the music is handed its analysis, samples and cues — it reads no store)
import { drawKfMusicLines, drawKfMusicStrip, kfMusicStripH, type KfMusicSource, type KfMusicView } from './kfMusic';
import { kfGridOf } from './kfGrid';
// (pure, outside the cycle: the section spans on the bar lines — read at draw and hit time only)
import { sectionSpanAt, sectionSpans, type SectionSpan } from './kfGen/anchors';
// the COLOR STRIP [0.65.0]: a parameter's header as the color it plays
import { colorLanes, keysOfColors, type ColorKey } from './kfColor';
import { drawStripBand, drawSwatch, drawSwatchGhost, swatchAt, swatchBand, swatchesIn, swatchPicked, SWATCH_R, type StripView } from './drawKfStrip';

/** A row of the projection (parameterGroups.kfRows) placed in canvas px: `top` already has the scroll applied. */
export type KfPlacedRow = KfRow & { y: number; h: number; top: number };
export interface KfGeom {
  w: number; h: number; TY: number;
  /** the one row list the canvas, the sidebar, hit testing and selection share */
  rows: KfPlacedRow[];
  scrollY: number; scrollMax: number;
  /** height of a normal (weight 1) lane row — a lane made taller or shorter has its own `h` */
  rowH: number; n: number;
}

function placeRows(h: number, TY: number): Pick<KfGeom, 'rows' | 'scrollY' | 'scrollMax' | 'rowH' | 'n'> {
  const layout = layoutKfRows(kfRows(), Math.max(0, h - TY));
  E.kfScrollY = Math.max(0, Math.min(layout.scrollMax, E.kfScrollY));
  const rows = layout.rows.map((r) => ({ ...r, top: TY + r.y - E.kfScrollY }));
  const lane = rows.some((r) => r.kind === 'track' || (r.kind === 'group' && r.collapsed));
  return { rows, scrollY: E.kfScrollY, scrollMax: layout.scrollMax, rowH: lane ? layout.unit : Math.max(1, h - TY), n: Math.max(1, rows.length) };
}

let kfCanvas: HTMLCanvasElement | null = null;
export function setKfCanvas(c: HTMLCanvasElement | null): void { kfCanvas = c; }

/**
 * The bands above the lanes, top down: the BPM strip (VIEW ▾ BPM markers — `tempoH`, 0 when hidden), the 16 px
 * section and loop band, then the music strip (VIEW ▾ WAVEFORM or HITS — `musicH`, 0 when both are off). The lanes
 * start at `TY`. The one place TY is worked out: the canvas, its geometry, the lane list's spacer and the BPM strip's
 * hit tests all read it here, so a band switched on moves every one of them together.
 */
export function kfHeader(): { tempoH: number; bandH: 16; musicTop: number; musicH: number; TY: number } {
  const p = usePrefs.getState();
  const tempoH = p.editorVisibility.keyframes.tempo ? EDITOR_TEMPO_H : 0;
  const musicH = kfMusicStripH(p.kfLayers);
  return { tempoH, bandH: 16, musicTop: tempoH + 16, musicH, TY: tempoH + 16 + musicH };
}

export function kfGeom(c: HTMLCanvasElement | null = kfCanvas): KfGeom | null {
  if (!c) return null;
  const cr = c.getBoundingClientRect();
  const w = cr.width;
  const h = cr.height;
  const { TY } = kfHeader();
  return { w, h, TY, ...placeRows(h, TY) };
}

/** A geometry for a canvas of the given size, from the live rows (tests, and callers that have no canvas). */
export function kfGeomFor(w: number, h: number, TY: number): KfGeom {
  return { w, h, TY, ...placeRows(h, TY) };
}

/** Scroll the rows (px); returns true when the view moved. Rows only scroll once they no longer fit at their minimum height. */
export function kfScrollRows(deltaPx: number): boolean {
  const g = kfGeom();
  if (!g || g.scrollMax <= 0) return false;
  const next = Math.max(0, Math.min(g.scrollMax, E.kfScrollY + deltaPx));
  if (next === E.kfScrollY) return false;
  E.kfScrollY = next;
  return true;
}

/** Bring a lane's row into view (a lane selected from the list, the generator, the Notch browser). */
export function kfRevealTrack(trackId: string): void {
  if (E.kfSolo && E.kfSolo !== trackId && E.kfTracks.some((t) => t.id === trackId)) { E.kfSolo = null; E.kfScrollY = 0; }
  // KEYFRAMES groups [0.49.0]: a group shown alone that does not hold it lets go; folded groups above it open (view)
  if (E.kfGroups.length) {
    if (E.kfSoloGroup && !lanesInGroup(E.kfSoloGroup).includes(trackId)) { E.kfSoloGroup = null; E.kfScrollY = 0; }
    openFoldedAbove(groupTree().laneGroup.get(trackId) ?? null, true);
  }
  const g = kfGeom();
  const row = g?.rows.find((r) => r.kind === 'track' && r.track.id === trackId);
  if (!g || !row) return;
  if (row.top < g.TY) E.kfScrollY = Math.max(0, row.y);
  else if (row.top + row.h > g.h) E.kfScrollY = Math.min(g.scrollMax, row.y + row.h - (g.h - g.TY));
}

/** Bring a parameter's own row into view where the list shows it [0.65.0] (nothing is unfolded). True when that scrolled. */
export function kfRevealParameter(groupId: string): boolean {
  const g = kfGeom();
  const row = g?.rows.find((r) => r.kind === 'group' && r.group.id === groupId);
  if (!g || !row) return false;
  const was = E.kfScrollY;
  if (row.top < g.TY) E.kfScrollY = Math.max(0, row.y);
  else if (row.top + row.h > g.h) E.kfScrollY = Math.min(g.scrollMax, row.y + row.h - (g.h - g.TY));
  return E.kfScrollY !== was;
}

/** Open every folded group from the top level down to `groupId` (`self`: that one too) — a reveal's view change, saved, no step. */
function openFoldedAbove(groupId: string | null, self: boolean): void {
  const chain = groupChain(groupId).filter((x, i, all) => x.collapsed && (self || i < all.length - 1));
  if (!chain.length) return;
  const ids = new Set(chain.map((x) => x.id));
  E.kfGroups = E.kfGroups.map((x) => { if (!ids.has(x.id)) return x; const n = { ...x }; delete n.collapsed; return n; });
  if (E.songId) { const d = allSongData().get(E.songId); if (d) d.kfGroups = E.kfGroups; }
}

/** Bring a KEYFRAMES group's header into view [0.49.0] (an MCP write, a new group): the groups above it opened. */
export function kfRevealGroup(groupId: string): void {
  if (!E.kfGroups.some((x) => x.id === groupId)) return;
  if (E.kfSolo) { E.kfSolo = null; E.kfScrollY = 0; }
  if (E.kfSoloGroup && E.kfSoloGroup !== groupId && !groupAndBelow(E.kfSoloGroup).some((x) => x.id === groupId)) { E.kfSoloGroup = null; E.kfScrollY = 0; }
  openFoldedAbove(groupId, false);
  const g = kfGeom();
  const row = g?.rows.find((r) => r.kind === 'folder' && r.folder.id === groupId);
  if (!g || !row) return;
  if (row.top < g.TY) E.kfScrollY = Math.max(0, row.y);
  else if (row.top + row.h > g.h) E.kfScrollY = Math.min(g.scrollMax, row.y + row.h - (g.h - g.TY));
}

/** Shared pixel/beat viewport for drawing and interacting with the BPM strip. */
export function kfTempoViewport(g: Pick<KfGeom, 'w' | 'h'>) {
  return { left: 0, width: g.w, top: 0, height: g.h, fromBeat: E.kfOff, toBeat: E.kfOff + totalBeats() / E.kfZoom };
}

export interface KfDragState {
  tr: KfTrack;
  /** the key being dragged (array reference) */
  key: KfPoint;
  y0: number;
  /** height of the row the drag started in */
  rowH: number;
  g: KfGeom;
  /** group move: every selected key with its start position */
  group: { tr: KfTrack; key: KfPoint; b0: number; v0: number }[] | null;
  /**
   * the group's first and last start beat — measured once at the press, in a loop: the group moves as one block between
   * 0 and the song's end, and a Math.min / Math.max over a spread of it on every move threw a RangeError (the call stack)
   * from about 125k keys; null with no group
   */
  span: { min: number; max: number } | null;
  b0: number;
  v0: number;
  px0: number;
  py0: number;
}

/**
 * The single selected key — by reference when the editor recorded one (an index moves with every
 * sort, insert and delete; the key array does not), else by its index.
 */
export function keySelResolved(): { tr: KfTrack; key: KfPoint; i: number } | null {
  const ks = kfUi.keySel;
  if (!ks) return null;
  const tr = E.kfTracks.find((t) => t.id === ks.trId);
  if (!tr || laneLocked(tr.id)) return null;                           // (a LOCKED group's lane hands out no selected key [0.49.0])
  if (ks.key) { const i = tr.keys.indexOf(ks.key); return i >= 0 ? { tr, key: ks.key, i } : null; }
  const key = tr.keys[ks.i];
  return key ? { tr, key, i: ks.i } : null;
}

/** The keys the editor has selected: the marquee set, else the single selected key. */
export function selectedKeys(): KfPoint[] {
  if (kfUi.multi.size) {
    // a key a LOCKED group holds is never handed out, whatever left it in the set [0.49.0]
    const locked = lockedKeys();
    return locked.size ? [...kfUi.multi].filter((k) => !locked.has(k)) : [...kfUi.multi];
  }
  const one = keySelResolved();
  return one ? [one.key] : [];
}

/**
 * EXPAND (a lane id) or back to every lane (null): the lane shown alone becomes the selected lane
 * (so F, paste and the footer act on what is on screen), and the selection keeps only its keys.
 */
export function expandLane(id: string | null): void {
  setKfSolo(id);
  if (E.kfSolo) useApp.getState().setKfSel(E.kfSolo);
  pruneKfSelection();
}

const keyIds = new WeakMap<KfPoint, number>();
let nextKeyId = 1;
/** A number that names this key array for as long as it lives (React keys for fields typed against one key). */
export function keyIdentity(k: KfPoint): number {
  let id = keyIds.get(k);
  if (id == null) { id = nextKeyId++; keyIds.set(k, id); }
  return id;
}

/**
 * Re-renders what shows the selection (footer counts, the right-click dialog) — the canvas redraws on its own. A key
 * selected, however it was selected (a click, F, a double-click add, the KEY button, GENERATOR APPLY, an undo putting a
 * selection back), lets go of the KEYFRAMES range: a range and a key selection never exist together, so Ctrl-C / X / V
 * and Delete always have one thing to act on.
 */
export const useKfSelection = create<{ rev: number }>(() => ({ rev: 0 }));
export function kfSelectionChanged(): void {
  if (kfUi.range && (kfUi.multi.size || kfUi.keySel)) kfUi.range = null;
  useKfSelection.setState((s) => ({ rev: s.rev + 1 }));
  markDirty();
}

/** Make `key` (on `tr`) the one selected key. */
export function selectKey(tr: KfTrack, key: KfPoint): void {
  if (laneLocked(tr.id)) return;                                        // a LOCKED group's key is never selected [0.49.0]
  kfUi.multi = new Set();
  kfUi.keySel = { trId: tr.id, i: tr.keys.indexOf(key), key };
  kfSelectionChanged();
}

/** Select these keys (a marquee's worth; one key becomes the single selection). */
export function selectKeys(keys: KfPoint[]): void {
  kfUi.multi = new Set(keys);
  // a LOCKED group's keys are never selected [0.49.0]: every edit that acts on the selection leaves them alone
  if (E.kfGroups.some((g) => g.locked)) for (const k of lockedKeys()) kfUi.multi.delete(k);
  kfUi.keySel = null;
  kfSelectionChanged();
}

/**
 * Drop what no longer exists from the selection: keys an edit removed, and every key after an
 * undo (it swaps in copies) or a song switch (another song's keys must never be edited unseen).
 */
export function pruneKfSelection(): void {
  // live AND drawn: a lane hidden by EXPAND, or folded into a collapsed parameter, has no key the user can see selected
  const live = new Set<KfPoint>();
  // (and not LOCKED: a group's lock lets go of the keys selected on its lanes [0.49.0])
  for (const row of kfRows()) {
    if (row.locked) continue;
    if (row.kind === 'track') for (const k of row.track.keys) live.add(k);
    // (a COLOR STRIP shows its three lanes' keys, folded or not [0.65.0])
    else if (row.kind === 'group' && row.collapsed && hasStrip(row.group)) for (const tr of colorLanes(row.group)) for (const k of tr.keys) live.add(k);
  }
  for (const k of [...kfUi.multi]) if (!live.has(k)) kfUi.multi.delete(k);
  const one = keySelResolved();
  if (kfUi.keySel && (!one || !live.has(one.key))) kfUi.keySel = null;
  else if (one) kfUi.keySel = { trId: one.tr.id, i: one.i, key: one.key };
  if (kfUi.drag && !live.has(kfUi.drag.key)) kfUi.drag = null;
  // the view follows the lanes too: a lane shown alone, or the selected lane, that is gone (undo, delete) lets go of it
  if (E.kfSolo && !E.kfTracks.some((t) => t.id === E.kfSolo)) { E.kfSolo = null; E.kfScrollY = 0; }
  const app = useApp.getState();
  if (app.kfSel && !E.kfTracks.some((t) => t.id === app.kfSel)) app.setKfSelAuto(E.kfTracks[0]?.id ?? null);   // (nobody picked the first lane)
  kfSelectionChanged();
}

/**
 * Select the keys an edit wrote (a move from a key selection, FILTER, GENERATOR APPLY): selectKeys, then
 * pruneKfSelection — a written key on a lane EXPAND hides, or folded into a collapsed parameter, is not selected unseen.
 * Range operations never call it: they leave the range, and a range and a key selection never exist together.
 */
export function selectWrittenKeys(keys: readonly KfPoint[]): void {
  selectKeys(keys as KfPoint[]);                                      // (read only: selectKeys puts them in a new Set)
  pruneKfSelection();
}

// ---------- the KEYFRAMES range ----------

/**
 * A stretch of the song the range operations act on across the lanes (copy, paste into, clear, move — the RANGE dialog):
 * beats on the 1/1000 grid inside [0, the song's end], at least 0.02 beat long. `label` names it (a section's name, the
 * loop, two cues; '' for a painted one), `source` says what made it, and `tempoSig` is the song's timing it was made on
 * (tempoSigOf): a tempo edit re-times every key, so a range held in beats would point at other music — activeKfRange lets
 * go of it. It is view state: never saved, never an undo step, never an unsaved mark (setKfRange refreshes, never bumps).
 */
export interface KfRange { from: number; to: number; label: string; source: 'section' | 'loop' | 'cues' | 'paint' | 'song'; tempoSig: string }

/** The shortest range, in thousandths of a beat (0.02 beat — span.ts's MIN_SPAN_BEATS): its ends are on that grid. */
const RANGE_MIN_MB = 20;

/**
 * The song's timing a range is said in: beatDur and the tempo map, as a string. A tempo edit, its undo or its redo gives
 * another one — unless it puts back the very map the range was made on, where the range points at its music again.
 */
function tempoSigOf(A: Pick<Analysis, 'beatDur' | 'tempoMap'> | null): string {
  if (!A) return '';
  return `${A.beatDur}|${(A.tempoMap ?? []).map((r) => `${r.start},${r.bpm},${r.anchor ?? ''}`).join(';')}`;
}

/** The song's last beat on the 1/1000 grid (anchors.songEndBeat's formula — nothing is written past it). */
function rangeSongEnd(): number {
  return Math.max(0, Math.floor(totalBeats() * 1000 + 1e-6) / 1000);
}

/**
 * Make `r` the KEYFRAMES range, or let go of it (null). Its ends are ordered, clamped to [0, the song's end] and put on
 * the 1/1000 grid; a range under 0.02 beat — or with no song — is refused: false, and the range stays as it was. A range
 * lets go of the key selection (kfSelectionChanged), is stamped with the song's timing, and repaints: the view, not the
 * project (refreshKeyframes — no unsaved mark, no undo step).
 */
export function setKfRange(r: Omit<KfRange, 'tempoSig'> | null): boolean {
  if (!r) {
    if (kfUi.range) { kfUi.range = null; refreshKeyframes(); }
    return true;
  }
  const A = E.A;
  if (!A) return false;
  const end = rangeSongEnd();
  const onGrid = (b: number) => Math.round(Math.max(0, Math.min(end, b)) * 1000) / 1000;
  const from = onGrid(Math.min(r.from, r.to)), to = onGrid(Math.max(r.from, r.to));
  if (!(Math.round((to - from) * 1000) >= RANGE_MIN_MB)) return false;   // (a NaN end too)
  kfUi.multi = new Set();
  kfUi.keySel = null;
  kfUi.range = { from, to, label: r.label, source: r.source, tempoSig: tempoSigOf(A) };
  kfSelectionChanged();
  refreshKeyframes();
  return true;
}

/**
 * The KEYFRAMES range every range action reads — null when there is none. A range made on another timing (a tempo edit,
 * or its undo or redo, since) is let go here, and the log says so: its beats now point at other music.
 */
export function activeKfRange(): KfRange | null {
  const r = kfUi.range;
  if (!r) return null;
  if (!E.A) { kfUi.range = null; return null; }                      // (no song: a song switch has already let go of it)
  if (r.tempoSig === tempoSigOf(E.A)) return r;
  kfUi.range = null;
  log('info', 'keyframes', 'range let go — the tempo map changed');
  refreshKeyframes();
  return null;
}

/**
 * Whether `r` is a range the canvas may draw: a song, the timing it was made on, finite ends inside the song, at least
 * 0.02 beat long. It changes nothing — drawing skips an invalid range and leaves letting go of it to activeKfRange.
 */
export function kfRangeValid(r: KfRange | null): boolean {
  const A = E.A;
  if (!r || !A || r.tempoSig !== tempoSigOf(A)) return false;
  return Number.isFinite(r.from) && Number.isFinite(r.to) && r.from >= 0 && r.to <= rangeSongEnd() + 1e-9
    && Math.round((r.to - r.from) * 1000) >= RANGE_MIN_MB;
}

/** Whether the range overlaps the beats the view shows ([E.kfOff, E.kfOff + totalBeats / E.kfZoom]). */
export function rangeInView(r: KfRange): boolean {
  return r.to > E.kfOff && r.from < E.kfOff + totalBeats() / E.kfZoom;
}

/**
 * A range as the band, the dialog and the log name it: 'CHORUS 2 · bars 33–40' ('bar 33' for one bar; the bare bars for a
 * range with no label). The bars are the song-wide count the rulers write (songBarCounter), read half a cut unit inside
 * each end: a range from a cut drawn a hair before its bar line (127.999) is still bars 33–40. With no analysis
 * (`A` null), the beats: 'beats 128–160'. `A` defaults to the active song's.
 */
export function rangeLabelOf(r: Pick<KfRange, 'from' | 'to' | 'label'>, A: Analysis | null = E.A): string {
  const name = r.label.trim();
  let where: string;
  if (A) {
    const barOf = songBarCounter(A);
    const inside = Math.min(CUT_UNIT_BEATS / 2, (r.to - r.from) / 2);
    const a = barOf(r.from + inside), b = barOf(r.to - inside);
    where = a === b ? `bar ${a}` : `bars ${a}–${b}`;
  } else {
    const fmt = (b: number) => String(Math.round(b * 1000) / 1000);
    where = `beats ${fmt(r.from)}–${fmt(r.to)}`;
  }
  return name ? `${name} · ${where}` : where;
}

// ---------- the ghost and the lane marks ----------

/**
 * What an edit under way would write, drawn over the lanes before it is written (REPEAT, LOOP, FILTER, a paste into a
 * range): each edited lane's keys as they would be, drawn only inside `spans` (beats) — a multi-lane, multi-span ghost on
 * the HOVER layer. `label` names it at the top of the lanes. An edit that carries `spans` of its own [0.25.0] is drawn
 * inside those alone — a FILTER of lanes on different stretches tints each lane over its own stretch, never over
 * another lane's, where nothing changes on it; an edit without them is drawn inside the shared list.
 */
export interface KfGhost { edits: { trId: string; keys: KfPoint[]; spans?: { from: number; to: number }[] }[]; spans: { from: number; to: number }[]; label: string }

/**
 * Show a ghost, or take it away (null). It lives on the hover layer: the layer alone is repainted on the next frame, never
 * the lanes (a frame of them costs as much as the keys on screen) nor every canvas of the app.
 */
export function showKfGhost(g: KfGhost | null): void {
  if (!g && !kfUi.ghost) return;
  kfUi.ghost = g;
  requestKfHoverFrame();
}

/** The hover layer over the lanes (drawKfHover), by itself on the next frame — asked again before it, it is painted once. */
export function requestKfHoverFrame(): void {
  redrawSoon('kfHover', drawKfHover);
}

/**
 * One frame of the lanes (and the hover layer after them) on the next frame, by itself — never every canvas of the app.
 * A burst of asks is one frame: tick's redrawSoon keeps the last ask under a key. A full frame due in the same tick (a
 * markDirty — a key click, an edit, setKfRange — with the marks) draws the lanes with the rest, before the layers asked
 * for by name: the ask is answered by it, and the lanes are not drawn twice (3.6 s at 200k keys). The ask is stamped
 * with the frame it was made in, read when it is due — marks a drawer set in that full frame, maybe after the lanes, still
 * get their frame.
 */
export function requestKfLanesFrame(): void {
  const asked = frameNow();
  redrawSoon('kfLanes', () => { if (!fullFrameSince(asked)) redrawNow('kf'); });
}

/**
 * What the LightAct export makes of a lane, drawn on its row (the export preview): `ticks` — the native keys' beats,
 * sorted — along the row's bottom; `windows`, the 1 ms step ramps, shaded; the part after the layer's end (`afterEnd`, a
 * beat) hatched; `merged` jumps marked at the row's top; and for a lane bound to a CHOICE row, `blocks` — the entry each
 * stretch plays (its `band` of `count`, named by `label`) — under the curve. Every list is in beat order. An 'estimate'
 * is drawn dimmer; 'stale' marks (the lane changed since they were made) dashed.
 */
export interface KfLaneMarks { state: 'exact' | 'estimate' | 'stale'; ticks?: Float64Array; windows?: { from: number; to: number }[]; afterEnd?: number; merged?: number[]; blocks?: { from: number; to: number; band: number; count: number; label: string }[] }

/**
 * Put a lane's marks in kfUi.laneMarks (null takes them away); true when they need a frame of the lanes — every set does,
 * the very object already there too: a producer may have changed it in place (a result marked stale) and hands it back to
 * say so. Only taking away marks a lane does not have changes nothing.
 */
function putLaneMarks(trackId: string, marks: KfLaneMarks | null): boolean {
  const all = kfUi.laneMarks;
  if (!marks) return all.delete(trackId);
  all.set(trackId, marks);
  return true;
}

/** Set (or, with null, take away) one lane's marks: one frame of the lanes on the next frame — none for taking away none. */
export function setKfLaneMarks(trackId: string, marks: KfLaneMarks | null): void {
  if (putLaneMarks(trackId, marks)) requestKfLanesFrame();
}

/** Set or take away many lanes' marks at once (a preview's results): ONE frame of the lanes for the whole burst. */
export function setKfLaneMarksMany(marks: ReadonlyMap<string, KfLaneMarks | null>): void {
  let changed = false;
  for (const [id, m] of marks) if (putLaneMarks(id, m)) changed = true;
  if (changed) requestKfLanesFrame();
}

export const kfUi = {
  drag: null as KfDragState | null,
  /** a segment being bent (its handle, or Alt-drag): drawn hot */
  bend: null as { key: KfPoint } | null,
  tangent: null as { key: KfPoint; end: 0 | 1 } | null,
  /**
   * the KEYFRAMES panel's way to take back every gesture under way (the song is about to change, an undo
   * arrives mid-drag) — true when one was; null while no editor is mounted. `note.said` is set when the gesture
   * taken back wrote its own LOG line (a range paint's), so the undo that asked adds no other
   */
  abortGestures: null as ((note?: KfCancelNote) => boolean) | null,
  /** the transform-box handle being dragged: drawn hot */
  boxDrag: null as KfBoxHandle | null,
  /** DRAW: the stroke in progress (canvas px), drawn over the lane as it is laid */
  stroke: null as { trId: string } | null,
  /**
   * a lane's row height being dragged by its grip (the panel's resize, from the press to the release): a gesture with an
   * undo step of its own, held like the others (kfView's kfGestureHeld) — the edit keys and redo wait for it
   */
  resize: null as { trId: string } | null,
  /**
   * the BEND slider's thumb held by the pointer (shell/KfMenus' BendSlider — the inspector's or the KEY / SEGMENT
   * dialog's): the gesture itself, from the press to its end — a release, the capture lost, the window losing the focus,
   * the slider leaving the page. It owns the undo step its press took until then, held like the others (kfView's
   * kfGestureHeld): a save, Esc and the edit keys wait for it, and it is cleared only by the gesture that set it
   */
  slider: null as object | null,
  /**
   * the pointer held on the color picker [0.65.0] and writing (engine/kfColorHand.ts sets and clears it): held like the
   * others — and `recording` while the song plays under it, when FOLLOW goes on turning the page (nothing it writes
   * depends on the view)
   */
  color: null as { recording: boolean } | null,
  /**
   * What a CURVE LAB drag would write if it were dropped here (panels/kfCurveDrop.ts sets it while
   * hovering, clears it on leave / drop): each edited lane's keys as they would be — drawn as a ghost.
   */
  dropPlan: null as { edits: { trId: string; keys: KfPoint[] }[]; label: string; span?: { from: number; to: number } } | null,
  /** the single selected key: its lane, its index when selected, and the key itself (`key` wins over `i`) */
  keySel: null as { trId: string; i: number; key?: KfPoint } | null,
  /** multi-selection: key references (shift-drag marquee, ctrl-click) */
  multi: new Set<KfPoint>(),
  /** marquee in progress, canvas px */
  marquee: null as { x0: number; y0: number; x1: number; y1: number } | null,
  /**
   * What the pointer is over with no gesture under way (the panel sets it on a move, only when it changes): a key
   * drawn a size larger with a ring, a segment drawn thicker, or on a lane's empty space the ghost of the key a
   * double-click would write (its beat and value, SNAP and the SNAP TO targets applied) — all on the hover layer
   * (drawKfHover), never in a frame of the lanes. Cleared by a press, the pointer leaving and a song switch.
   */
  hover: null as KfHover | null,
  /** the text beside the pointer — the hover's (what is under it) or a gesture's (where it is going), on the hover layer */
  readout: null as { x: number; y: number; text: string } | null,
  /** a SNAP TO target a gesture is on right now: a thin line and its name at the top of the lanes */
  snapHint: null as { beat: number; label: string } | null,
  /**
   * The KEYFRAMES range (setKfRange; read it through activeKfRange, which lets go of one a tempo edit left behind): drawn
   * the whole height of the lanes, its label in the section band. Never together with a key selection.
   */
  range: null as KfRange | null,
  /**
   * A range being painted (Shift-drag on the band or the music strip), from the press `b0` to where the pointer is `b1`, in
   * beats; `free` while Alt holds its ends off the bar. A held gesture FROM THE PRESS, as a key press is (kfGestureHeld: Z,
   * PgUp / PgDn, redo, a save and the edit keys wait for it) — `pending` while the pointer is still inside the 3 px dead
   * zone the key drags use: nothing is drawn then, and a release there is a click that makes no range. Once past it, drawn
   * dashed on the hover layer.
   */
  rangePaint: null as { b0: number; b1: number; free: boolean; pending?: boolean } | null,
  /** what an edit under way would write, drawn on the hover layer (showKfGhost) */
  ghost: null as KfGhost | null,
  /** what the LightAct export makes of each lane, by lane id (setKfLaneMarks), drawn on its row */
  laneMarks: new Map<string, KfLaneMarks>(),
};

/**
 * kfUi.hover: what kfPick found under the pointer, reduced to what drawing it needs and what tells two apart — or
 * 'dense': a key or segment of a run of keys closer than KF_DENSE_PX apart on one lane (kfDenseRun), one target however
 * the pointer crosses them, drawn as nothing but its readout. `view` is the view it was said in (kfHoverView): once the
 * view is another, what it names is no longer under the pointer, and drawKf lets go of it.
 */
export interface KfHover {
  end?: 0 | 1;
  kind: KfPick['kind'] | 'dense';
  trId?: string;
  key?: KfPoint;
  si?: number;
  /** on a COLOR STRIP: its parameter, and the color key by its beat and side */
  groupId?: string;
  beat?: number;
  rank?: number;
  handle?: KfBoxHandle;
  ghost?: { beat: number; value: number };
  view?: KfHoverView;
}

/** Where the beats and rows under the pointer come from: the view's start and zoom, and the rows' scroll. */
export interface KfHoverView { off: number; zoom: number; scrollY: number }
export function kfHoverView(): KfHoverView {
  return { off: E.kfOff, zoom: E.kfZoom, scrollY: E.kfScrollY };
}

/**
 * A hover said in a view the canvas no longer shows — FOLLOW paged under a still pointer (the frame loop moves the view
 * and only draws: no keyframes revision re-says the hover), a key or the scroll bar moved it — names a key, a segment or
 * a ghost's beat that is not under the pointer any more, while a double-click there writes the beat that is: the hover
 * and its readout go, and the next move says them anew (as the wheel already does). A readout with no hover is a
 * gesture's, said at its own pointer: it stays. True when one went.
 */
function dropStaleHover(): boolean {
  const v = kfUi.hover?.view;
  if (!v || (v.off === E.kfOff && v.zoom === E.kfZoom && v.scrollY === E.kfScrollY)) return false;
  kfUi.hover = null; kfUi.readout = null;
  return true;
}

// ---------- beat ↔ x ----------

export function kfB2x(b: number, g: KfGeom): number {
  return ((b - E.kfOff) / totalBeats()) * g.w * E.kfZoom;
}

export function kfX2b(x: number, g: KfGeom): number {
  const tb = totalBeats();
  return Math.max(0, Math.min(tb, E.kfOff + (x / (g.w * E.kfZoom)) * tb));
}

export function kfClamp(): void {
  const beats = totalBeats();
  E.kfZoom = clampEditorZoom(E.kfZoom, beats);
  E.kfOff = clampEditorOffset(E.kfOff, beats, E.kfZoom);
}

/** Zoom keeping the beat under `anchorX` in place (wheel). */
export function kfSetZoom(z: number, anchorB?: number, anchorX?: number, g: KfGeom | null = kfGeom()): void {
  const fraction = g && g.w > 0 && anchorX != null ? anchorX / g.w : undefined;
  const view = editorZoomView(totalBeats(), E.kfZoom, E.kfOff, z, anchorB, fraction);
  E.kfZoom = view.zoom; E.kfOff = view.offset;
}

/** Playhead x in canvas px (null when scrolled out of view). */
export function kfPlayheadX(t: number): number | null {
  const g = kfGeom();
  const A = E.A;
  if (!g || !A) return null;
  const x = kfB2x(secondsToBeat(A, t), g);
  return x < 0 || x > g.w ? null : x;
}

const keyY = (v: number, y0: number, rowH: number) => y0 + 6 + (1 - v) * (rowH - 12);

/**
 * trackBaseAt for beats that only go forward (a curve drawn left to right): the segment is found by
 * a cursor that moves on, not by a scan from the first key at every pixel — a lane of thousands of
 * keys (a pencil stroke, a generator) draws in O(pixels + keys). The value is the evaluator's own:
 * sampleKeys over the segment's two keys, the very pair and arithmetic its scan would use. Its first beat (and a step
 * back) is found by binary search: a curve drawn from the middle of a 200k-key lane — the view zoomed in there, one
 * hovered segment — starts where it is, not by a walk from the lane's first key.
 */
export function laneCursor(tr: KfTrack): (b: number) => number {
  const keys = tr.keys;
  if (keys.length < 2) return (b) => trackBaseAt(tr, b);
  let c = -1;                                                       // the first key at or after b (the scan's own index)
  return (b) => {
    if (c < 0 || (c > 0 && keys[c - 1][0] >= b)) c = keysFrom(keys, b);   // (the first beat, or a step back — never taken left to right)
    while (c < keys.length && keys[c][0] < b) c++;
    if (c === 0) return keys[0][1];
    if (c >= keys.length) return keys[keys.length - 1][1];
    return sampleKeys([keys[c - 1], keys[c]], b, tr.smooth);
  };
}
/** The value at canvas y inside a lane row (the inverse of keyY), clamped to 0…1. */
export const kfYToValue = (py: number, y0: number, rowH: number) => Math.max(0, Math.min(1, 1 - (py - y0 - 6) / Math.max(1, rowH - 12)));

/** A lane row this tall (px) or taller draws its value scale and, on the selected lane, each segment's interpolation. */
export const KF_DETAIL_ROW_PX = 96;
/** A bend handle is drawn (and grabbed) on a segment at least this wide (px), on the selected lane of an expanded row. */
export const KF_BEND_HANDLE_MIN_PX = 32;
const HANDLE_R = 4;

// ---------- draw ----------

/**
 * A frame of the KEYFRAMES canvas: the lanes (their cost is the keys on screen — 64 ms at 20k keys, 1.8 s at 200k), then,
 * on the panel's own canvas, the hover layer over them (drawKfHover). The lanes draw nothing a hover changes: a pointer
 * moving over them repaints the layer alone.
 */
export function drawKf(canvas: HTMLCanvasElement | null, kfSel: string | null): void {
  const mine = !!canvas && canvas === kfCanvas;
  if (mine) hoverSel = kfSel;
  try { drawLanes(canvas, kfSel); } finally { if (mine) drawKfHover(); }
}

function drawLanes(canvas: HTMLCanvasElement | null, kfSel: string | null): void {
  dropStaleHover();                                                   // (before anything is drawn: never a frame of it)
  const g0 = cv(canvas);
  if (!g0) return;
  const { x, w, h } = g0;
  const prefs = usePrefs.getState();
  const visibility = prefs.editorVisibility.keyframes;
  const hd = kfHeader();
  const { tempoH, TY } = hd;
  const g: KfGeom = { w, h, TY, ...placeRows(h, TY) };
  const tb = totalBeats();
  const A = E.A;
  kfClamp();
  dropStaleHover();                                                   // (a view the clamp moved is another view too)
  const b2x = (b: number) => kfB2x(b, g);
  // the KEYFRAMES range drawn in this frame (one made on another timing is skipped, and let go of by the next action)
  const range = kfUi.range && kfRangeValid(kfUi.range) ? kfUi.range : null;
  if (A && visibility.sections) drawSectionBand(x, A, b2x, w, h, tempoH, useApp.getState().kfSnap, range ? rangeLabelBox(x, range, b2x, w, A) : null);
  // loop span (I / O) — the whole height, with markers in the strip
  const tr0 = useTransport.getState();
  if (A && tr0.loopA != null && tr0.loopB != null && tr0.loopB > tr0.loopA) {
    const la = b2x(secondsToBeat(A, tr0.loopA));
    const lb = b2x(secondsToBeat(A, tr0.loopB));
    x.fillStyle = tr0.loopOn ? '#ff4d8f14' : '#ffffff08';
    x.fillRect(la, tempoH, lb - la, h - tempoH);
    x.fillStyle = tr0.loopOn ? '#ff4d8f' : '#8a90a0';
    x.fillRect(la, tempoH, 1.5, h - tempoH); x.fillRect(lb - 1.5, tempoH, 1.5, h - tempoH);
    x.font = '700 8px "Red Hat Mono",monospace';
    x.fillText('I', la + 3, tempoH + 11); x.fillText('O', lb - 9, tempoH + 11);
  }
  const pxPerBeat = (w * E.kfZoom) / tb;
  // the music under the lanes (VIEW ▾): the strip is an opaque band between the section band and the lanes, so it is
  // painted after the section edges and the loop span that run through it; its lines go behind the rows' curves below
  const layers = prefs.kfLayers;
  let music: { view: KfMusicView; src: KfMusicSource } | null = null;
  if (A && (hd.musicH > 0 || layers.cues)) {
    const buffer = E.songId ? allSongData().get(E.songId)?.buffer ?? null : null;
    music = {
      view: { w, fromBeat: E.kfOff, pxPerBeat, dpr: Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1) },
      src: { A, samples: buffer?.getChannelData(0) ?? null, sampleRate: buffer?.sampleRate ?? 0, cues: E.cues, paint: currentWavePaint() },
    };
    if (hd.musicH > 0) drawKfMusicStrip(x, hd.musicTop, hd.musicH, music.view, music.src, layers);
  }
  // beat grid — beats when there is room, bars otherwise; with SNAP a GRID finer than a beat draws its own lines once
  // they are at least 5 px apart (SIGNAL NOTES' density rule) — beat and bar lines are always drawn, a BAR grid included
  const detailed = pxPerBeat >= 40;
  const bFrom = Math.floor(E.kfOff);
  const bTo = Math.ceil(E.kfOff + tb / E.kfZoom);
  const div = kfGridOf(prefs.kfGrid).div;
  const sub = useApp.getState().kfSnap && div < 1 ? div : 0;
  const division = sub && pxPerBeat * sub >= 5 ? sub : 1;
  const lines = A && visibility.grid ? tempoGridLines(A, bFrom, bTo, division) : [];
  // the bar numbers count the whole song from its first downbeat — a tempo marker's Beat-1 anchor re-phases the
  // grid, it does not start the count again (the lines are the grid's own: only the numbers are song-wide)
  let barOf: ((beat: number) => number) | null = null;
  let lastBar = -1;                                                   // two downbeats a sliver apart share a number: label it once
  for (const { beat, index, downbeat: bar } of lines) {
    const whole = Math.abs(index - Math.round(index)) < 1e-6;
    if (whole && !bar && pxPerBeat < 7) continue;
    if (bar && index % 16 !== 0 && pxPerBeat < 1.8) continue;
    const px = b2x(beat);
    x.strokeStyle = bar ? detailed ? '#ffffff28' : '#ffffff12' : whole ? detailed ? '#ffffff16' : '#ffffff05' : detailed ? '#ffffff0c' : '#ffffff03';
    x.lineWidth = bar ? 1 : whole ? detailed ? 0.85 : 0.6 : detailed ? 0.75 : 0.5;
    x.beginPath(); x.moveTo(px, TY); x.lineTo(px, h); x.stroke();
    if (bar && pxPerBeat >= 4 && A) {
      const n = (barOf ??= songBarCounter(A))(beat);                  // every fourth bar is numbered: 1, 5, 9 …
      const again = n === lastBar; lastBar = n;
      if (n >= 1 && (n - 1) % 4 === 0 && !again) { x.fillStyle = '#575d6d'; x.font = '8px "Red Hat Mono",monospace'; x.fillText(String(n), px + 3, h - 4); }
    }
  }
  // the KEYFRAMES range: the whole height under the BPM strip (the band, the music strip, every lane), behind the curves,
  // its label in the band — one made on another timing is skipped here, and let go of by the next action (activeKfRange)
  if (range) drawRange(x, range, b2x, w, h, tempoH, A);
  // rows live under the ruler: a row scrolled half out of view is clipped, not drawn over the strip
  x.save();
  x.beginPath(); x.rect(0, TY, w, h - TY); x.clip();
  // faint KICK / SNARE and cue lines the whole height of the lanes, behind every curve
  if (music && (layers.hits || layers.cues)) drawKfMusicLines(x, TY, h, music.view, music.src, layers);
  const curve = (tr: KfTrack, y0: number, rowH: number, moods: boolean, from = 0, to = w) => {
    x.beginPath();
    const at = laneCursor(tr);
    for (let px = from; px <= to; px += 2) {
      const base = at(kfX2b(px, g));
      const y = keyY(moods ? moodOutput(tr, base) : base, y0, rowH);
      if (px === from) x.moveTo(px, y); else x.lineTo(px, y);
    }
  };
  g.rows.forEach((row, i) => {
    const y0 = row.top;
    const rowH = row.h;
    if (y0 + rowH < TY || y0 > h) return;
    if (row.kind === 'group') {
      // a parameter header: a strip when its lanes are open, the lanes overlaid (read-only) when it is collapsed
      x.fillStyle = '#ffffff0a'; x.fillRect(0, y0, w, rowH);
      x.strokeStyle = '#ffffff18'; x.beginPath(); x.moveTo(0, y0 + 0.5); x.lineTo(w, y0 + 0.5); x.stroke();
      if (hasStrip(row.group)) { drawStripRow(x, row, g); return; }
      if (row.collapsed) for (const tr of row.tracks) { curve(tr, y0, rowH, false); x.strokeStyle = tr.color; x.lineWidth = 1.2; x.globalAlpha = 0.8; x.stroke(); x.globalAlpha = 1; }
      x.fillStyle = '#8a90a0'; x.font = '700 8px "Red Hat Mono",monospace';
      x.fillText(`${row.group.label || 'parameter'} · ${row.group.kind}${row.collapsed ? ' · collapsed — open it in the list to edit its lanes' : ''}`, 8, y0 + (row.collapsed ? 12 : rowH / 2 + 3));
      if (row.locked || row.muted) drawLaneFlags(x, w, y0, !!row.locked, !!row.muted);
      return;
    }
    if (row.kind === 'folder') { drawFolderRow(x, row, w, g, b2x); return; }
    const tr = row.track;
    if (i % 2) { x.fillStyle = '#ffffff04'; x.fillRect(0, y0, w, rowH); }
    x.strokeStyle = '#ffffff10'; x.beginPath(); x.moveTo(0, y0 + 0.5); x.lineTo(w, y0 + 0.5); x.stroke();
    const sel = tr.id === kfSel;
    if (sel) { x.fillStyle = tr.color + '0e'; x.fillRect(0, y0, w, rowH); }
    // what the LightAct export makes of the lane: its CHOICE blocks, step ramps and the part past the layer's end, under
    // the curve (its native keys and merged jumps go over it, below)
    const marks = kfUi.laneMarks.size ? kfUi.laneMarks.get(tr.id) : undefined;
    if (marks) drawLaneMarks(x, marks, y0, rowH, w, g, 'under');
    const detail = rowH >= KF_DETAIL_ROW_PX;
    if (detail) {
      // an expanded lane is a curve editor: quarter lines across it and the values at its left edge
      x.font = '7.5px "Red Hat Mono",monospace';
      for (const v of [0, 0.25, 0.5, 0.75, 1]) {
        const vy = Math.round(keyY(v, y0, rowH)) + 0.5;
        x.strokeStyle = v === 0.5 ? '#ffffff0d' : '#ffffff07';
        x.beginPath(); x.moveTo(0, vy); x.lineTo(w, vy); x.stroke();
        x.fillStyle = '#575d6d'; x.fillText(v === 0 ? '0' : v === 1 ? '1' : String(v).replace(/^0/, ''), 3, v === 1 ? vy + 8 : vy - 2);
      }
    }
    // the keys — or, on a keyless component lane, the explicit constant it plays and exports (dashed)
    curve(tr, y0, rowH, false);
    if (!tr.keys.length) x.setLineDash([6, 4]);
    x.strokeStyle = tr.color; x.lineWidth = sel ? 2 : 1.3; x.globalAlpha = sel ? 1 : 0.75; x.stroke();
    x.setLineDash([]);
    x.lineTo(w, y0 + rowH); x.lineTo(0, y0 + rowH); x.closePath();
    x.fillStyle = tr.color + '14'; x.fill(); x.globalAlpha = 1;
    // (the hovered segment, drawn thicker, is on the hover layer — drawKfHover)
    // MOODS: the reshaped output the meters and routes actually use, as a dashed ghost over the keys
    if (moodTouches(tr)) {
      x.save(); x.setLineDash([4, 3]);
      curve(tr, y0, rowH, true);
      x.strokeStyle = '#e8eaf0'; x.lineWidth = 1; x.globalAlpha = 0.7; x.stroke(); x.restore(); x.globalAlpha = 1;
    }
    if (marks) drawLaneMarks(x, marks, y0, rowH, w, g, 'over');
    // the keys (the hovered one's ring, and the ghost of the key a double-click on an empty spot writes: the hover layer)
    tr.keys.forEach((k, ki) => {
      const kx = b2x(k[0]);
      if (kx < -8 || kx > w + 8) return;
      drawKeyDiamond(x, tr, k, kx, keyY(k[1], y0, rowH), sel, keySelected(tr, k, ki), false);
    });
    // an expanded, selected lane says how each segment moves, where there is room to say it
    if (detail && sel) {
      for (let si = 0; si + 1 < tr.keys.length; si++) drawSegmentDetail(x, tr, si, y0, rowH, b2x, w);
      for (const handle of tangentHandlesIn(g)) if (handle.tr === tr) drawTangent(x, handle, g, false);
    }
    if (!tr.keys.length && rowH >= 30 && !row.locked) { x.fillStyle = '#575d6d'; x.font = '9px Manrope,sans-serif'; x.fillText(row.component ? `constant ${row.component.constantValue.toFixed(3)} until keyed · double-click to add keys · F = key at playhead` : 'double-click to add keys · F = key at playhead', 8, y0 + rowH / 2 + 3); }
    // a KEYFRAMES group's MUTE dims the lane (its routes send nothing), its LOCK says so [0.49.0]
    if (row.muted) { x.fillStyle = '#0b0c0f8c'; x.fillRect(0, y0, w, rowH); }
    if (row.locked || row.muted) drawLaneFlags(x, w, y0, !!row.locked, !!row.muted);
  });
  // a CURVE LAB drop being aimed here: what the lane would become, dashed and bright, over what it is
  const plan = kfUi.dropPlan;
  if (plan) {
    for (const ed of plan.edits) {
      const row = g.rows.find((r) => r.kind === 'track' && r.track.id === ed.trId);
      if (!row || row.kind !== 'track') continue;
      if (plan.span) { const xa = b2x(plan.span.from), xb = b2x(plan.span.to); x.fillStyle = '#7dd8ff14'; x.fillRect(xa, row.top, xb - xa, row.h); }
      const ghost: KfTrack = { ...row.track, keys: ed.keys };
      x.save(); x.setLineDash([5, 3]);
      curve(ghost, row.top, row.h, false);
      x.strokeStyle = '#7dd8ff'; x.lineWidth = 2; x.stroke(); x.restore();
    }
  }
  x.restore();
  // the transform box: stretch the selection in time (left / right) or, on one lane, in value (top / bottom)
  const box = kfUi.marquee ? null : kfBoxGeom(g);
  if (box) {
    x.save();
    x.strokeStyle = '#7dd8ff99'; x.lineWidth = 1; x.setLineDash([3, 3]);
    x.strokeRect(Math.round(box.x0) + 0.5, Math.round(box.y0) + 0.5, Math.round(box.x1 - box.x0), Math.round(box.y1 - box.y0));
    x.setLineDash([]);
    for (const [h, hx, hy] of boxHandles(box)) {
      const hot = kfUi.boxDrag === h;
      x.fillStyle = hot ? '#ffffff' : '#7dd8ff';
      if (h === 'l' || h === 'r') x.fillRect(hx - 2.5, hy - BOX_HANDLE - 3, 5, (BOX_HANDLE + 3) * 2);
      else x.fillRect(hx - BOX_HANDLE - 3, hy - 2.5, (BOX_HANDLE + 3) * 2, 5);
    }
    x.restore();
  }
  // marquee
  const mq = kfUi.marquee;
  if (mq) {
    const rx = Math.min(mq.x0, mq.x1); const ry = Math.min(mq.y0, mq.y1);
    const rw = Math.abs(mq.x1 - mq.x0); const rh = Math.abs(mq.y1 - mq.y0);
    x.fillStyle = '#7dd8ff18'; x.fillRect(rx, ry, rw, rh);
    x.strokeStyle = '#7dd8ff'; x.lineWidth = 1; x.setLineDash([4, 3]); x.strokeRect(rx + 0.5, ry + 0.5, rw, rh); x.setLineDash([]);
  }
  // a SNAP TO target the gesture is on: a thin line down the lanes and its name at their top
  const hint = kfUi.snapHint;
  if (hint) {
    const hx = Math.round(b2x(hint.beat)) + 0.5;
    if (hx >= 0 && hx <= w) {
      x.save();
      x.strokeStyle = '#7dd8ffaa'; x.lineWidth = 1; x.setLineDash([2, 2]);
      x.beginPath(); x.moveTo(hx, TY); x.lineTo(hx, h); x.stroke(); x.setLineDash([]);
      x.font = '700 8px "Red Hat Mono",monospace'; x.fillStyle = '#7dd8ff';
      x.fillText(hint.label, hx + 4 + 120 > w ? Math.max(2, hx - 124) : hx + 4, TY + 10);
      x.restore();
    }
  }
  // Draw the BPM strip last so lane selection and section tints cannot obscure it.
  if (A && visibility.tempo) drawEditorTempoMarkers(x, A, kfTempoViewport(g));
  // the scroll bar when zoomed in (kfBarThumb: the thumb a press and the hover find)
  const thumb = kfBarThumb(g);
  if (thumb) {
    x.fillStyle = '#ffffff10'; x.fillRect(0, h - KF_BAR_H, w, KF_BAR_H);
    x.fillStyle = '#8a90a0'; x.fillRect(thumb.x, h - KF_BAR_H, thumb.w, KF_BAR_H);
  }
  // (the readout beside the pointer is on the hover layer, over everything)
}

/** Whether key `k` (index `ki` of `tr`) is selected: the single selected key, or one of the multi-selection. */
function keySelected(tr: KfTrack, k: KfPoint, ki: number): boolean {
  const ks = kfUi.keySel;
  return (!!ks && ks.trId === tr.id && (ks.key ? ks.key === k : ks.i === ki)) || kfUi.multi.has(k);
}

/**
 * A key's diamond as the lanes draw it: larger when dragged or selected (`selK`), a size up on the selected lane (`sel`);
 * `hov` — the hovered key, on the hover layer — a size larger again and ringed white.
 */
function drawKeyDiamond(x: CanvasRenderingContext2D, tr: KfTrack, k: KfPoint, kx: number, ky: number, sel: boolean, selK: boolean, hov: boolean): void {
  const dragged = !!kfUi.drag && kfUi.drag.key === k;
  x.save(); x.translate(kx, ky); x.rotate(Math.PI / 4);
  const R2 = (dragged || selK ? 6 : sel ? 5 : 4) + (hov ? 1 : 0);
  x.fillStyle = dragged ? '#fff' : kfUi.multi.has(k) ? '#e8eaf0' : tr.color; x.fillRect(-R2, -R2, R2 * 2, R2 * 2);
  x.strokeStyle = selK || hov ? '#ffffff' : '#0b0c0f'; x.lineWidth = selK ? 2 : 1.6; x.strokeRect(-R2, -R2, R2 * 2, R2 * 2);
  x.restore();
}

/**
 * On an expanded, selected lane, segment `si` says how it moves where there is room to say it: its interpolation's glyph
 * near its start and, when it can bend, the bend handle ON the curve at its middle (at least KF_BEND_HANDLE_MIN_PX wide,
 * on screen). The glyph is the mode registry's face, modeUi.glyphOfMode [0.25.0]: the glyph the object-literal table here
 * drew for every named mode, a bend and a malformed string — and none for a mode spelled 'constructor' or the like, where
 * that table handed back Object.prototype's members. Its values are its own two keys' — sampleKeys over the pair, the very pair and arithmetic trackBaseAt's scan
 * finds strictly inside it — so the hover layer draws one segment's with no pass over the lane.
 */
function drawSegmentDetail(x: CanvasRenderingContext2D, tr: KfTrack, si: number, y0: number, rowH: number, b2x: (b: number) => number, w: number): void {
  const k0 = tr.keys[si], k1 = tr.keys[si + 1];
  const xa = b2x(k0[0]); const xb = b2x(k1[0]);
  if (xb - xa < KF_BEND_HANDLE_MIN_PX || xb < 0 || xa > w) return;
  const at = (b: number) => sampleKeys([k0, k1], b, tr.smooth);
  x.font = '9px "Red Hat Mono",monospace'; x.fillStyle = '#8a90a0';
  const ga = k0[0] + (k1[0] - k0[0]) * 0.18;
  const gy = keyY(at(ga), y0, rowH);
  if (xb - xa >= 36) x.fillText(glyphOfMode(keyMode(k0, tr)), b2x(ga) - 3, gy < y0 + 16 ? gy + 13 : gy - 6);
  if (canBend(tr, si)) {
    const mb = (k0[0] + k1[0]) / 2;
    const hy = keyY(at(mb), y0, rowH);
    const hot = kfUi.bend?.key === k0;
    x.beginPath(); x.arc(b2x(mb), hy, hot ? HANDLE_R + 1.5 : HANDLE_R, 0, Math.PI * 2);
    x.fillStyle = hot ? '#ffffff' : '#0b0c0f'; x.fill();
    x.strokeStyle = tr.color; x.lineWidth = 1.5; x.stroke();
  }
}

/** A text's width in the context's font (a canvas that cannot measure: an estimate from its length). */
function textWidth(x: CanvasRenderingContext2D, t: string): number {
  const measured = x.measureText?.(t)?.width;
  return Number.isFinite(measured) ? measured as number : t.length * 5.4;
}

/**
 * The section band [0.25.0]: each section's tint (14 px) and its line the whole height under the BPM strip. With SNAP (G)
 * a section is drawn where Z, PgUp / PgDn, the SECTIONS magnet and every range edge put it — its snapped span
 * (anchors.sectionSpans: its start on the nearest drawn downbeat, to the next one's; one merged away onto the next one's
 * bar line draws nothing, the later name holds that bar) — with a 2 px tick at the top of the band where the section
 * itself starts, so its own time still shows; with SNAP off at the sections' own times, as before 0.25.0. A double-click
 * hits what is drawn here (kfBandAt). Each section's name is written in its tint where it fits — clipped to the tint,
 * and never under the range's label (`avoid`, canvas px), which is drawn over the band later in the frame.
 */
function drawSectionBand(x: CanvasRenderingContext2D, A: Analysis, b2x: (b: number) => number, w: number, h: number, tempoH: number, snap: boolean, avoid: [number, number] | null): void {
  const secs = A.sections ?? [];
  const names: { x0: number; x1: number; name: string; color: string }[] = [];
  if (snap) {
    for (const s of sectionSpans(A, true)) {
      if (s.empty) continue;
      const color = secs[s.index]?.color ?? '#8a90a0';
      const x0 = b2x(s.from), x1 = b2x(s.to);
      if (x1 < 0 || x0 > w) continue;
      x.fillStyle = color + '30'; x.fillRect(x0, tempoH, x1 - x0, 14);
      x.fillStyle = color + '66'; x.fillRect(x0, tempoH, 1, h - tempoH);
      // where the section itself starts (the analysis' own time): a 2 px tick at the top of the band
      const xr = b2x(s.rawFrom);
      if (Number.isFinite(xr) && xr >= -2 && xr <= w + 2) { x.fillStyle = color + 'cc'; x.fillRect(xr - 1, tempoH, 2, 3); }
      names.push({ x0, x1, name: s.name, color });
    }
  } else {
    for (const s of secs) {
      const x0 = b2x(secondsToBeat(A, s.start));
      const x1 = b2x(secondsToBeat(A, s.end));
      if (x1 < 0 || x0 > w) continue;
      x.fillStyle = s.color + '30'; x.fillRect(x0, tempoH, x1 - x0, 14);
      x.fillStyle = s.color + '66'; x.fillRect(x0, tempoH, 1, h - tempoH);
      names.push({ x0, x1, name: s.name || 'section', color: s.color });
    }
  }
  x.font = '8px "Red Hat Mono",monospace';
  for (const n of names) {
    const a = Math.max(0, n.x0), b = Math.min(w, n.x1);
    const tw = textWidth(x, n.name);
    if (!(b - a >= tw + 6)) continue;                                // only where it fits
    const tx = a + 3;
    if (avoid && tx < avoid[1] && tx + tw > avoid[0]) continue;       // (the range's label says it there)
    x.save();
    x.beginPath(); x.rect(a, tempoH, b - a, 14); x.clip();
    x.fillStyle = n.color; x.fillText(n.name, tx, tempoH + 10);
    x.restore();
  }
}

/** Where drawRange writes the range's label in the band (canvas px, clipped to the range as it is), or null off screen. */
function rangeLabelBox(x: CanvasRenderingContext2D, r: KfRange, b2x: (b: number) => number, w: number, A: Analysis | null): [number, number] | null {
  const xa = b2x(r.from), xb = b2x(r.to);
  if (xb < 0 || xa > w) return null;
  x.font = '700 8px "Red Hat Mono",monospace';
  const la = Math.max(0, xa);
  return [la, Math.min(Math.min(w, xb), la + 4 + textWidth(x, rangeLabelOf(r, A)) + 4)];
}

/**
 * The KEYFRAMES range in the frame of the lanes: a cyan tint (about 6 %) the whole height under the BPM strip, 1.5 px
 * edges, and its label (rangeLabelOf) at its left in the section band — from the canvas's left edge when the range starts
 * off screen, and clipped to the range.
 */
function drawRange(x: CanvasRenderingContext2D, r: KfRange, b2x: (b: number) => number, w: number, h: number, tempoH: number, A: Analysis | null): void {
  const xa = b2x(r.from), xb = b2x(r.to);
  if (xb < 0 || xa > w) return;
  x.save();
  x.fillStyle = '#7dd8ff0f'; x.fillRect(xa, tempoH, xb - xa, h - tempoH);
  x.fillStyle = '#7dd8ff'; x.fillRect(xa, tempoH, 1.5, h - tempoH); x.fillRect(xb - 1.5, tempoH, 1.5, h - tempoH);
  const la = Math.max(0, xa), lb = Math.min(w, xb);
  x.beginPath(); x.rect(la, tempoH, lb - la, 16); x.clip();
  x.font = '700 8px "Red Hat Mono",monospace';
  x.fillText(rangeLabelOf(r, A), la + 4, tempoH + 11);
  x.restore();
}

/** The first index in [lo, hi) where `below` stops holding — it holds for a prefix (a binary search). */
function firstNotBelow(lo: number, hi: number, below: (i: number) => boolean): number {
  while (lo < hi) { const mid = (lo + hi) >> 1; if (below(mid)) lo = mid + 1; else hi = mid; }
  return lo;
}

/**
 * Beats in order (`at(0)` … `at(n − 1)`, sorted) binned per px column of the view: `draw(col)` once for each column that
 * holds one, left to right, the beats inside a column already drawn jumped over by binary search — at most one call per
 * px of the canvas, whatever their number (400k native keys cost the row a few hundred rects, not 400k).
 */
function eachBeatPx(n: number, at: (i: number) => number, g: KfGeom, draw: (col: number) => void): void {
  const ppb = (g.w * E.kfZoom) / totalBeats();
  if (!n || !(ppb > 0) || !Number.isFinite(ppb)) return;
  const beatAt = (px: number) => E.kfOff + px / ppb;
  let i = firstNotBelow(0, n, (k) => at(k) < beatAt(0));
  let last = -1;
  while (i < n) {
    const bx = kfB2x(at(i), g);
    if (!(bx < g.w)) break;
    const col = Math.max(0, Math.floor(bx));
    if (col > last) { draw(col); last = col; }
    const next = beatAt(last + 1);
    i = Math.max(i + 1, firstNotBelow(i + 1, n, (k) => at(k) < next));
  }
}

/**
 * Stretches of beats in order (`from(i)` … `to(i)`, sorted, not overlapping) as the view shows them: `draw(xa, xb, i)` for
 * each, at least a px wide, from the first that reaches the view — the stretches that end inside what is already drawn
 * are jumped over by binary search, so a row costs about one call per px however many there are.
 */
function eachStretchPx(n: number, from: (i: number) => number, to: (i: number) => number, g: KfGeom, draw: (xa: number, xb: number, i: number) => void): void {
  const ppb = (g.w * E.kfZoom) / totalBeats();
  if (!n || !(ppb > 0) || !Number.isFinite(ppb)) return;
  const beatAt = (px: number) => E.kfOff + px / ppb;
  let i = firstNotBelow(0, n, (k) => to(k) < beatAt(0));
  let done = 0;                                                       // how far right the stretches drawn so far reach (px)
  while (i < n) {
    const xa = kfB2x(from(i), g);
    if (xa > g.w) break;
    const xb = Math.min(g.w, Math.max(kfB2x(to(i), g), Math.floor(xa) + 1));
    const a = Math.max(0, xa, done);
    if (xb > a) { draw(a, xb, i); done = xb; }
    const past = beatAt(Math.ceil(done));
    i = Math.max(i + 1, firstNotBelow(i + 1, n, (k) => to(k) < past));
  }
}

/**
 * A lane's export marks on its row, in O(px) whatever their number. 'under' the curve: the CHOICE blocks (a tint per
 * band, alternating, and the entry's name where it fits), the step ramps shaded amber, and the part after the layer's end
 * hatched. 'over' it: the native keys as ticks along the row's bottom 2 px, and each merged jump as a small ▾ at the row's
 * top. An estimate is drawn at half strength; stale marks dashed (outlines, the hatch, and the ticks in 3 px dashes).
 */
/**
 * A KEYFRAMES group's header strip [0.49.0]: its colour as a tint and an edge, its path and what it holds, and a tick
 * at every key of every lane inside it (its sub-groups' too) in view — so a folded group still shows where its keys are.
 * The keys in view are found by binary search, and a pixel column is drawn once whatever the number of keys on it.
 */
function drawFolderRow(x: CanvasRenderingContext2D, row: KfPlacedRow & { kind: 'folder' }, w: number, g: KfGeom, b2x: (b: number) => number): void {
  const y0 = row.top, rowH = row.h, c = row.folder.color;
  x.fillStyle = c + (row.collapsed ? '1c' : '12'); x.fillRect(0, y0, w, rowH);
  x.fillStyle = c; x.fillRect(0, y0, 3, rowH);
  x.strokeStyle = c + '55'; x.beginPath(); x.moveTo(0, y0 + 0.5); x.lineTo(w, y0 + 0.5); x.stroke();
  // the key ticks, along the lower half of the strip
  const pxPerBeat = (g.w * E.kfZoom) / totalBeats();
  const cols = new Uint8Array(Math.max(1, Math.ceil(w) + 1));
  if (pxPerBeat > 0 && Number.isFinite(pxPerBeat)) {
    for (const tr of row.tracks) {
      const keys = tr.keys;
      const from = keysFrom(keys, E.kfOff - 1 / pxPerBeat), to = keysFrom(keys, E.kfOff + (w + 1) / pxPerBeat);
      if (to - from <= cols.length) {
        for (let i = from; i < to; i++) { const kx = Math.round(b2x(keys[i][0])); if (kx >= 0 && kx < cols.length) cols[kx] = 1; }
        continue;
      }
      // more keys in view than columns: each column asks whether a key falls in it (a binary search per column)
      for (let px = 0; px < cols.length; px++) {
        if (cols[px]) continue;
        const i = keysFrom(keys, E.kfOff + (px - 0.5) / pxPerBeat);
        if (i < keys.length && keys[i][0] < E.kfOff + (px + 0.5) / pxPerBeat) cols[px] = 1;
      }
    }
  }
  x.fillStyle = c; x.globalAlpha = row.muted ? 0.35 : 0.8;
  for (let px = 0; px < cols.length; px++) if (cols[px]) x.fillRect(px, y0 + rowH - 7, 1, 5);
  x.globalAlpha = 1;
  x.fillStyle = row.muted ? '#8a90a0' : c; x.font = '700 8px "Red Hat Mono",monospace';
  const lanes = row.tracks.length;
  x.fillText(`${groupPath(row.folder.id).toUpperCase()} · ${lanes} lane${lanes === 1 ? '' : 's'}${row.collapsed ? ' · folded' : ''}`, 8, y0 + 10);
  if (row.locked || row.muted) drawLaneFlags(x, w, y0, row.locked, row.muted);
}

// ---------- the COLOR STRIP [0.65.0] ----------

type StripRow = KfPlacedRow & { kind: 'group' };
const stripView = (g: KfGeom): StripView => ({ w: g.w, from: E.kfOff, to: E.kfOff + totalBeats() / E.kfZoom, b2x: (b) => kfB2x(b, g), x2b: (px) => kfX2b(px, g) });

/** A parameter's header with its strip on: the color it plays across the whole row, a swatch on each color key. */
function drawStripRow(x: CanvasRenderingContext2D, row: StripRow, g: KfGeom): void {
  const y0 = row.top, v = stripView(g);
  drawStripBand(x, row.group, y0 + 1, row.h - 2, v);
  const picked = (k: KfPoint) => kfUi.multi.has(k) || kfUi.keySel?.key === k;
  for (const s of swatchesIn(row.group, v) ?? []) drawSwatch(x, row.group, s, y0 + 1, row.h - 2, swatchPicked(s, picked), false);
  // (muted: dimmed, as its lanes are — its routes send nothing)
  if (row.muted) { x.fillStyle = '#0b0c0f8c'; x.fillRect(0, y0, g.w, row.h); }
  if (row.locked || row.muted) drawLaneFlags(x, g.w, y0, !!row.locked, !!row.muted);
}

/** What the hover shows on a strip: the swatch under the pointer a size larger, or the color key a double-click adds. */
function drawHoverOnStrip(x: CanvasRenderingContext2D, g: KfGeom, row: StripRow, hover: KfHover): void {
  const v = stripView(g);
  if (hover.ghost) { drawSwatchGhost(x, row.group, hover.ghost.beat, row.top + 1, row.h - 2, v); return; }
  const picked = (k: KfPoint) => kfUi.multi.has(k) || kfUi.keySel?.key === k;
  const s = swatchesIn(row.group, v)?.find((q) => q.key.beat === hover.beat && q.key.rank === hover.rank);
  if (s) drawSwatch(x, row.group, s, row.top + 1, row.h - 2, swatchPicked(s, picked), true);
}

/** The strip under a point and the color key there; null off every strip, and on one in a LOCKED group. */
function stripPickIn(g: KfGeom, px: number, py: number): (KfPick & { kind: 'strip' }) | null {
  if (py < g.TY || px < 0 || px > g.w) return null;
  const row = g.rows.find((r) => py >= r.top && py < r.top + r.h);
  if (!row || row.kind !== 'group' || row.locked || !hasStrip(row.group)) return null;
  const swatches = swatchesIn(row.group, stripView(g));
  return { kind: 'strip', g, row, key: (swatches && swatchAt(swatches, px)?.key) ?? null, dense: !swatches };
}

/** LOCKED / MUTED at the right of a lane, a parameter's or a group's strip [0.49.0]. */
function drawLaneFlags(x: CanvasRenderingContext2D, w: number, y0: number, locked: boolean, muted: boolean): void {
  const text = [locked ? 'LOCKED' : '', muted ? 'MUTED' : ''].filter(Boolean).join(' · ');
  x.font = '700 8px "Red Hat Mono",monospace';
  const tw = x.measureText(text).width;
  x.fillStyle = '#0b0c0fcc'; x.fillRect(w - tw - 14, y0 + 2, tw + 10, 12);
  x.fillStyle = muted ? '#f36f7c' : '#ffc94d'; x.fillText(text, w - tw - 9, y0 + 11);
}

function drawLaneMarks(x: CanvasRenderingContext2D, m: KfLaneMarks, y0: number, rowH: number, w: number, g: KfGeom, layer: 'under' | 'over'): void {
  const stale = m.state === 'stale';
  x.save();
  x.globalAlpha = m.state === 'exact' ? 1 : 0.5;
  if (stale) x.setLineDash([3, 3]);
  x.lineWidth = 1;
  if (layer === 'under') {
    const blocks = m.blocks;
    if (blocks?.length) {
      x.font = '8px "Red Hat Mono",monospace';
      eachStretchPx(blocks.length, (i) => blocks[i].from, (i) => blocks[i].to, g, (xa, xb, i) => {
        const bl = blocks[i];
        x.fillStyle = bl.band % 2 ? '#ffffff0c' : '#7dd8ff12';
        x.fillRect(xa, y0, xb - xa, rowH);
        if (stale) { x.strokeStyle = '#7dd8ff55'; x.strokeRect(xa + 0.5, y0 + 0.5, Math.max(0, xb - xa - 1), rowH - 1); }
        if (bl.label && rowH >= 16 && xb - xa >= textWidth(x, bl.label) + 6) { x.fillStyle = '#8a90a0'; x.fillText(bl.label, xa + 3, y0 + rowH - 5); }
      });
    }
    const wins = m.windows;
    if (wins?.length) {
      x.fillStyle = '#ffb34d26'; x.strokeStyle = '#ffb34d88';
      eachStretchPx(wins.length, (i) => wins[i].from, (i) => wins[i].to, g, (xa, xb) => {
        x.fillRect(xa, y0, xb - xa, rowH);
        if (stale) x.strokeRect(xa + 0.5, y0 + 0.5, Math.max(0, xb - xa - 1), rowH - 1);
      });
    }
    const end = m.afterEnd;
    if (end != null && Number.isFinite(end)) {
      const xa = Math.max(0, kfB2x(end, g));
      if (xa < w) {
        x.save();
        x.beginPath(); x.rect(xa, y0, w - xa, rowH); x.clip();
        x.fillStyle = '#ff4d8f0c'; x.fillRect(xa, y0, w - xa, rowH);
        x.beginPath();
        for (let d = Math.floor((xa - rowH) / 6) * 6; d < w; d += 6) { x.moveTo(d, y0 + rowH); x.lineTo(d + rowH, y0); }
        x.strokeStyle = '#ff4d8f66'; x.stroke();
        x.restore();
      }
    }
  } else {
    const ticks = m.ticks;
    if (ticks?.length) {
      x.fillStyle = '#7dd8ff';
      eachBeatPx(ticks.length, (i) => ticks[i], g, (col) => { if (!stale || Math.floor(col / 3) % 2 === 0) x.fillRect(col, y0 + rowH - 2, 1, 2); });
    }
    const merged = m.merged;
    if (merged?.length) {
      x.fillStyle = '#ffb34d';
      x.beginPath();
      eachBeatPx(merged.length, (i) => merged[i], g, (col) => { x.moveTo(col - 3, y0 + 1); x.lineTo(col + 3, y0 + 1); x.lineTo(col, y0 + 5); x.closePath(); });
      x.fill();
    }
  }
  x.restore();
}

// ---------- the hover layer ----------

let kfHoverCanvas: HTMLCanvasElement | null = null;
/**
 * The hover layer: a canvas the panel stacks exactly over the KEYFRAMES canvas (its size, pointer-events none). What is
 * drawn from kfUi.hover — the hovered key a size larger and ringed, the hovered segment drawn thicker, the ghost of the
 * key a double-click writes — and the readout beside the pointer are painted there (drawKfHover), never in a frame of the
 * lanes. A hover change repaints it alone on the next frame (the panel's kfHoverChanged: tick's redrawSoon); every frame
 * of the lanes paints it again after them, so it never shows a view, a key, a selection or a size the lanes no longer have.
 */
export function setKfHoverCanvas(c: HTMLCanvasElement | null): void { kfHoverCanvas = c; }

/** the selected lane the last frame of the lanes was drawn with: the hover layer sizes a key or a segment as that frame did */
let hoverSel: string | null = null;

/**
 * Paint the hover layer from kfUi.hover and kfUi.readout, over the lanes as their last frame drew them: work for one key,
 * one segment or one ghost, never for the keys on screen — a key or a segment is found by binary search on its beat, a
 * segment's curve with a cursor that starts there. Painted in the lanes' clip, and not over the scroll bar the lanes draw
 * over their rows: what shows is what the lanes showed with the hover drawn in them.
 */
export function drawKfHover(): void {
  const c = kfHoverCanvas;
  if (!c) return;
  dropStaleHover();                                                   // (a view the lanes have moved from: not under the pointer)
  const g = kfGeom();
  const w = g?.w ?? 0, h = g?.h ?? 0;
  const dpr = Math.min(2, window.devicePixelRatio || 1);             // (the lanes canvas's own: cv)
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
  const x = c.getContext('2d');
  if (!x) return;
  x.setTransform(dpr, 0, 0, dpr, 0, 0);
  x.clearRect(0, 0, w, h);
  if (!g || !w || !h) return;
  // a range being painted, and what an edit under way would write: under the hover and its readout (a Shift press still
  // inside its dead zone is held, but paints nothing yet: nothing drawn)
  const bottom = h - (kfBarThumb(g) ? KF_BAR_H : 0);
  if (kfUi.rangePaint && !kfUi.rangePaint.pending) drawRangePaint(x, g, kfUi.rangePaint, bottom);
  if (kfUi.ghost) drawGhost(x, g, kfUi.ghost, bottom);
  const hover = kfUi.hover;
  const row = hover?.trId ? g.rows.find((r) => r.kind === 'track' && r.track.id === hover.trId) : undefined;
  if (hover && row?.kind === 'track' && row.top + row.h >= g.TY && row.top <= h) {
    x.save();
    x.beginPath(); x.rect(0, g.TY, w, h - g.TY - (kfBarThumb(g) ? KF_BAR_H : 0)); x.clip();
    drawHoverOnLane(x, g, row, hover);
    x.restore();
  }
  const strip = hover?.kind === 'strip' ? g.rows.find((r): r is StripRow => r.kind === 'group' && r.group.id === hover.groupId) : undefined;
  if (hover && strip && strip.top + strip.h >= g.TY && strip.top <= h) {
    x.save();
    x.beginPath(); x.rect(0, g.TY, w, h - g.TY); x.clip();
    drawHoverOnStrip(x, g, strip, hover);
    x.restore();
  }
  const ro = kfUi.readout;
  if (ro?.text) drawReadout(x, ro, w, h);
}

/**
 * The index of key `k` (the array itself) in its sorted lane: `hint` when it still names it, else found by binary search
 * among the keys on its beat — −1 when the lane no longer holds it.
 */
function keyIndex(keys: readonly KfPoint[], k: KfPoint, hint = -1): number {
  if (hint >= 0 && keys[hint] === k) return hint;
  for (let i = keysFrom(keys, k[0]); i < keys.length && keys[i][0] === k[0]; i++) if (keys[i] === k) return i;
  return -1;
}

/** What the hover shows on its lane's row, drawn as the lanes drew it there — over them, not between their layers. */
function drawHoverOnLane(x: CanvasRenderingContext2D, g: KfGeom, row: KfPlacedRow & { kind: 'track' }, hover: KfHover): void {
  const tr = row.track, keys = tr.keys, y0 = row.top, rowH = row.h, w = g.w;
  const sel = tr.id === hoverSel;
  const b2x = (b: number) => kfB2x(b, g);
  const key = (i: number, hov: boolean) => {
    const k = keys[i], kx = b2x(k[0]);
    if (kx >= -8 && kx <= w + 8) drawKeyDiamond(x, tr, k, kx, keyY(k[1], y0, rowH), sel, keySelected(tr, k, i), hov);
  };
  if (hover.kind === 'tangent' && hover.key) {
    const handle = tangentHandlesIn(g).find(h => h.key === hover.key && h.end === hover.end);
    if (handle) drawTangent(x, handle, g, true);
  } else if (hover.kind === 'key' && hover.key) {
    // the hovered key, a size larger and ringed
    const i = keyIndex(keys, hover.key);
    if (i >= 0) key(i, true);
  } else if (hover.kind === 'segment' && hover.key) {
    // the hovered segment, 1.5 px thicker than its lane (the segment a press or an Alt-drag there acts on) — then, as the
    // lanes drew them over it, the mood ghost along it, the keys at its ends (a cut partner too) and its glyph and handle
    const si = keyIndex(keys, hover.key, hover.si ?? -1);
    if (si < 0 || si + 1 >= keys.length) return;
    const xa = Math.max(0, Math.floor(b2x(keys[si][0]))), xb = Math.min(w, Math.ceil(b2x(keys[si + 1][0])));
    if (xb <= xa) return;
    const path = (moods: boolean) => {
      const at = laneCursor(tr);
      const y = (px: number) => { const base = at(kfX2b(px, g)); return keyY(moods ? moodOutput(tr, base) : base, y0, rowH); };
      x.beginPath();
      for (let px = xa; px <= xb; px += 2) { if (px === xa) x.moveTo(px, y(px)); else x.lineTo(px, y(px)); }
      return y;
    };
    const y = path(false);
    x.lineTo(xb, y(xb));
    x.strokeStyle = tr.color; x.lineWidth = (sel ? 2 : 1.3) + 1.5; x.stroke();
    if (moodTouches(tr)) {
      x.save(); x.setLineDash([4, 3]);
      path(true);
      x.strokeStyle = '#e8eaf0'; x.lineWidth = 1; x.globalAlpha = 0.7; x.stroke(); x.restore();
    }
    for (let i = Math.max(0, si - 1); i <= Math.min(keys.length - 1, si + 2); i++) key(i, false);
    if (rowH >= KF_DETAIL_ROW_PX && sel) drawSegmentDetail(x, tr, si, y0, rowH, b2x, w);
  } else if (hover.kind === 'lane' && hover.ghost) {
    // the key a double-click on this empty spot would write, at half strength
    x.save(); x.globalAlpha = 0.5;
    x.translate(b2x(hover.ghost.beat), keyY(hover.ghost.value, y0, rowH)); x.rotate(Math.PI / 4);
    x.fillStyle = tr.color; x.fillRect(-5, -5, 10, 10);
    x.strokeStyle = '#ffffff'; x.lineWidth = 1.2; x.strokeRect(-5, -5, 10, 10);
    x.restore();
  }
}

/**
 * A range being painted (kfUi.rangePaint, past its dead zone), from the press to the pointer: a faint tint and a dashed
 * outline the whole height under the BPM strip — the band, the music strip and the lanes, as the range it makes is drawn.
 */
function drawRangePaint(x: CanvasRenderingContext2D, g: KfGeom, p: { b0: number; b1: number }, bottom: number): void {
  const { tempoH } = kfHeader();
  const xa = kfB2x(Math.min(p.b0, p.b1), g), xb = kfB2x(Math.max(p.b0, p.b1), g);
  if (xb < 0 || xa > g.w || bottom <= tempoH) return;
  x.save();
  x.fillStyle = '#7dd8ff0f'; x.fillRect(xa, tempoH, xb - xa, bottom - tempoH);
  x.strokeStyle = '#7dd8ff'; x.lineWidth = 1; x.setLineDash([4, 3]);
  x.strokeRect(Math.round(xa) + 0.5, tempoH + 0.5, Math.max(0, Math.round(xb - xa)), Math.max(0, bottom - tempoH - 1));
  x.restore();
}

/**
 * The ghost of an edit under way (kfUi.ghost) on the hover layer: for each edited lane that has a row on screen, and for
 * each of its spans (its own when it carries them, else the ghost's shared list), a tint and the lane as it would be,
 * dashed in cyan, drawn ONLY inside the span — with a cursor that starts at the span (laneCursor: a binary search, then
 * the keys inside it), so a span costs its px and its keys, never the lane's 200k. A lane EXPAND hides, or folded into a
 * collapsed parameter, draws nothing. Its label at the top of the lanes, over the first span drawn.
 */
function drawGhost(x: CanvasRenderingContext2D, g: KfGeom, gh: KfGhost, bottom: number): void {
  const spansOf = (ed: KfGhost['edits'][number]) => ed.spans ?? gh.spans;
  if (!gh.edits.length || bottom <= g.TY || !gh.edits.some((ed) => spansOf(ed).length)) return;
  const w = g.w;
  let labelX = Infinity;
  x.save();
  x.beginPath(); x.rect(0, g.TY, w, bottom - g.TY); x.clip();
  for (const ed of gh.edits) {
    const row = g.rows.find((r) => r.kind === 'track' && r.track.id === ed.trId);
    if (!row || row.kind !== 'track' || row.top + row.h < g.TY || row.top > bottom) continue;
    const ghost: KfTrack = { ...row.track, keys: ed.keys };
    for (const s of spansOf(ed)) {
      const xa = Math.max(0, kfB2x(s.from, g)), xb = Math.min(w, kfB2x(s.to, g));
      if (!(xb > xa)) continue;
      x.fillStyle = '#7dd8ff14'; x.fillRect(xa, row.top, xb - xa, row.h);
      const at = laneCursor(ghost);
      const y = (px: number) => keyY(at(kfX2b(px, g)), row.top, row.h);
      x.beginPath();
      x.moveTo(xa, y(xa));
      for (let px = Math.floor(xa) + 2; px < xb; px += 2) x.lineTo(px, y(px));
      x.lineTo(xb, y(xb));
      x.save(); x.setLineDash([5, 3]); x.strokeStyle = '#7dd8ff'; x.lineWidth = 2; x.stroke(); x.restore();
      labelX = Math.min(labelX, xa);
    }
  }
  if (gh.label && labelX < w) {
    x.font = '700 8px "Red Hat Mono",monospace'; x.fillStyle = '#7dd8ff';
    x.fillText(gh.label, Math.min(labelX + 4, Math.max(2, w - textWidth(x, gh.label) - 4)), g.TY + 10);
  }
  x.restore();
}

/** The readout: a dark tag below and right of the pointer, turned to stay inside the canvas. */
function drawReadout(x: CanvasRenderingContext2D, ro: { x: number; y: number; text: string }, w: number, h: number): void {
  x.save();
  x.font = '9px "Red Hat Mono",monospace';
  const measured = x.measureText?.(ro.text)?.width;
  const tw = (Number.isFinite(measured) ? measured as number : ro.text.length * 5.4) + 10;
  const th = 15;
  let rx = ro.x + 14, ry = ro.y + 14;
  if (rx + tw > w - 2) rx = Math.max(2, ro.x - 10 - tw);
  if (ry + th > h - 2) ry = Math.max(2, ro.y - 10 - th);
  x.fillStyle = '#0b0c0fe6'; x.fillRect(rx, ry, tw, th);
  x.strokeStyle = '#343949'; x.lineWidth = 1; x.strokeRect(Math.round(rx) + 0.5, Math.round(ry) + 0.5, Math.round(tw), th);
  x.fillStyle = '#e8eaf0'; x.fillText(ro.text, rx + 5, ry + 10.5);
  x.restore();
}

// ---------- hit testing ----------

export interface KfHit { tr: KfTrack; ri: number; bi: number; y0: number; rowH: number; g: KfGeom }

/** A key is hit within this many px of its centre. */
const KEY_HIT_PX = 12;

/** The first index of sorted `keys` whose beat is at or after `b`. */
export function keysFrom(keys: readonly KfPoint[], b: number): number {
  let lo = 0, hi = keys.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (keys[mid][0] < b) lo = mid + 1; else hi = mid; }
  return lo;
}

/**
 * The lane row under a point and the key nearest to it (bi −1 = none). A parameter header is not a lane: no hit.
 * The keys are sorted (a lane's invariant), so only those whose beat lies within the ±12 px window around the pointer
 * are measured — found by binary search, a px of slack each side for rounding — in index order, the first of two
 * equally near winning as a scan of every key would: a 200k-key lane costs a few dozen hypot per pointer move, not 200k.
 */
export function kfHit(px: number, py: number, canvas: HTMLCanvasElement | null = kfCanvas): KfHit | null {
  const g = kfGeom(canvas);
  return g ? kfHitIn(g, px, py) : null;
}

function kfHitIn(g: KfGeom, px: number, py: number): KfHit | null {
  if (py < g.TY || !E.kfTracks.length) return null;
  const ri = g.rows.findIndex((r) => py >= r.top && py < r.top + r.h);
  const row = g.rows[ri];
  // a LOCKED group's lane is not a target [0.49.0]: no key, segment, DRAW, double-click or drop lands on it
  if (!row || row.kind !== 'track' || row.locked) return null;
  const tr = row.track;
  const y0 = row.top;
  const keys = tr.keys;
  let bi = -1;
  let bd = KEY_HIT_PX;
  const pxPerBeat = (g.w * E.kfZoom) / totalBeats();
  let i = 0, end = keys.length;
  if (pxPerBeat > 0 && Number.isFinite(pxPerBeat)) {
    i = keysFrom(keys, E.kfOff + (px - KEY_HIT_PX - 1) / pxPerBeat);
    end = keysFrom(keys, E.kfOff + (px + KEY_HIT_PX + 1) / pxPerBeat + 1e-9);
  }
  for (; i < end; i++) {
    const [b, v] = keys[i];
    const d = Math.hypot(kfB2x(b, g) - px, keyY(v, y0, row.h) - py);
    if (d < bd) { bd = d; bi = i; }
  }
  return { tr, ri, bi, y0, rowH: row.h, g };
}

/** Keys closer than this many px apart are one hover target (kfDenseRun). */
export const KF_DENSE_PX = 4;

/**
 * Whether keys `i` to `j` of `tr` (a key: i = j; a segment: its two keys) stand in a dense run — keys closer than
 * KF_DENSE_PX apart, where a pointer crossing them finds another key at every pixel, so the hover takes them as one
 * target. Judged by the TARGET's spacing, never by where the pointer is: it stands closer than KF_DENSE_PX to a
 * neighbour (a segment: its own width), and the keys within the ±12 px a press reaches around it — at least three —
 * are under KF_DENSE_PX apart on average (the span from the first to the last over the gaps between them). Evenly spaced
 * keys give one answer wherever the pointer is — a count of the keys in a window around the pointer found 6 or 7 in
 * 24 px when they stood 3.43 to 4 px apart, and flipped between a key and 'dense' every px or two — and a key by itself
 * beside a run is not part of it (its ring and readout stay), nor a cut: two keys a hair apart among wider ones. Two
 * binary searches and a few lookups, as kfHit's window: a 200k-key lane costs nothing more per move.
 */
export function kfDenseRun(tr: KfTrack, g: KfGeom, i: number, j = i): boolean {
  const keys = tr.keys;
  const pxPerBeat = (g.w * E.kfZoom) / totalBeats();
  if (!(pxPerBeat > 0) || !Number.isFinite(pxPerBeat) || i < 0 || j >= keys.length || j < i) return false;
  const close = (a: number, b: number) => a >= 0 && b < keys.length && (keys[b][0] - keys[a][0]) * pxPerBeat < KF_DENSE_PX;
  // a cut — two keys a hair apart, standing apart from the keys around them — is ONE target, as kfPick takes it: its
  // own partner is no neighbour, and it counts once. (Only an isolated pair: in a dense GENERATOR stretch every key is
  // a hair from the next, and chaining them would make the whole lane one 'cut'.)
  const gap = (x: number, y: number) => keys[y][0] - keys[x][0];
  const n = keys.length;
  const pairOf = (k: number): [number, number] | null => {
    if (k > 0 && gap(k - 1, k) < CUT_UNIT_BEATS && (k < 2 || gap(k - 2, k - 1) >= CUT_UNIT_BEATS) && (k + 1 >= n || gap(k, k + 1) >= CUT_UNIT_BEATS)) return [k - 1, k];
    if (k + 1 < n && gap(k, k + 1) < CUT_UNIT_BEATS && (k < 1 || gap(k - 1, k) >= CUT_UNIT_BEATS) && (k + 2 >= n || gap(k + 1, k + 2) >= CUT_UNIT_BEATS)) return [k, k + 1];
    return null;
  };
  const pair = pairOf(i);
  const oneTarget = i === j || (!!pair && pair[0] === i && pair[1] === j);
  const [a0, b0] = oneTarget && pair ? pair : [i, j];
  if (oneTarget ? !close(a0 - 1, a0) && !close(b0, b0 + 1) : !close(i, j)) return false;
  const mid = (keys[i][0] + keys[j][0]) / 2;
  const a = keysFrom(keys, mid - KEY_HIT_PX / pxPerBeat);
  const b = keysFrom(keys, mid + KEY_HIT_PX / pxPerBeat + 1e-9) - 1;
  if (b - a > 200) return true;                                   // hundreds of keys in 24 px: dense, whatever they are
  // the targets in the window: kfEdit's cut units — runs of keys within CUT_UNIT_BEATS of the run's first key
  let units = 0, unitStart = -Infinity;
  for (let k = a; k <= b; k++) if (keys[k][0] - unitStart >= CUT_UNIT_BEATS) { units++; unitStart = keys[k][0]; }
  return units >= 3 && ((keys[b][0] - keys[a][0]) * pxPerBeat) / (units - 1) < KF_DENSE_PX;
}

/**
 * What a press at a canvas point acts on — the one answer the press (the panel's kfDown) and the hover share, in the
 * press's own precedence: the BPM strip; with DRAW on, the lane under it (a stroke); a handle of the transform box
 * (its small grab area wins over a key 9 px inside the box edge); a key (`cut`: the pair when it is one of a cut's two
 * keys, a hair apart — a press moves THIS one of them); a bend handle (only where no key is); the segment whose curve
 * passes within 7 px; the lane's empty space; the ruler and bands above the lanes; nothing. Zoomed in, the scroll bar
 * along the bottom edge (KF_BAR_PX) is a target of its own over all of those but a key sitting on it and the BPM strip
 * (`thumb`: on its thumb, which drags; beside it, a click pages the view there) — never a lane's empty space, where a
 * double-click would write a key at a beat nobody pointed at.
 */
export type KfPick =
  | { kind: 'tempo' }
  | { kind: 'bar'; thumb: boolean }
  | { kind: 'draw'; hit: KfHit }
  | { kind: 'box'; handle: KfBoxHandle; box: KfBox; g: KfGeom }
  | { kind: 'key'; hit: KfHit; key: KfPoint; cut: KfPoint[] | null }
  | { kind: 'tangent'; tr: KfTrack; i: number; end: 0 | 1; key: KfPoint; y0: number; rowH: number }
  | { kind: 'bend'; tr: KfTrack; i: number; y0: number; rowH: number }
  | { kind: 'segment'; hit: KfHit; si: number }
  | { kind: 'lane'; hit: KfHit }
  /** a parameter's COLOR STRIP [0.65.0]: the color key there, or its empty space (`dense`: too many to tell apart) */
  | { kind: 'strip'; g: KfGeom; row: KfPlacedRow & { kind: 'group' }; key: ColorKey | null; dense: boolean }
  | { kind: 'ruler' }
  | { kind: 'none' };

/** The scroll bar's grab zone: the canvas's bottom 5 px (the bar is drawn 4 px tall), there only while zoomed in. */
export const KF_BAR_PX = 5;
/** The scroll bar's drawn height (px): the lanes draw it over their rows, so the hover layer leaves those 4 px be. */
const KF_BAR_H = 4;

/**
 * The scroll bar's thumb in canvas px — where the view sits in the song, at least 12 px wide; null at FIT (no bar).
 * The one measure the bar is drawn with and a press or a hover on it is judged by.
 */
export function kfBarThumb(g: Pick<KfGeom, 'w'>): { x: number; w: number } | null {
  if (!(E.kfZoom > 1)) return null;
  return { x: (E.kfOff / totalBeats()) * g.w, w: Math.max(12, g.w / E.kfZoom) };
}

export function kfPick(px: number, py: number, canvas: HTMLCanvasElement | null = kfCanvas, drawMode = false): KfPick {
  const g = kfGeom(canvas);
  if (!g) return { kind: 'none' };
  const pk = pickIn(g, px, py, canvas, drawMode);
  // the scroll bar: a key sitting on it (value 0 on the last lane, 6 px up) and the BPM strip still win
  const thumb = py >= g.h - KF_BAR_PX && pk.kind !== 'key' && pk.kind !== 'tempo' ? kfBarThumb(g) : null;
  return thumb ? { kind: 'bar', thumb: px >= thumb.x && px <= thumb.x + thumb.w } : pk;
}

/** kfPick under the scroll bar: what a press there acts on when no bar is in the way. */
function pickIn(g: KfGeom, px: number, py: number, canvas: HTMLCanvasElement | null, drawMode: boolean): KfPick {
  const { tempoH } = kfHeader();
  if (E.A && tempoH > 0 && py >= 0 && py < tempoH && px >= 0 && px <= g.w) return { kind: 'tempo' };
  const hit = kfHitIn(g, px, py);
  if (drawMode && hit) return { kind: 'draw', hit };
  const bh = kfBoxHandleAt(px, py, canvas);
  if (bh) return { kind: 'box', ...bh };
  const strip = hit ? null : stripPickIn(g, px, py);
  if (strip) return strip;
  const tangent = kfTangentHandleAt(px, py, canvas);
  if (tangent) return { kind: 'tangent', ...tangent };
  if (hit && hit.bi >= 0) {
    const keys = hit.tr.keys, i = hit.bi;
    const cut = i > 0 && keys[i][0] - keys[i - 1][0] < CUT_UNIT_BEATS ? [keys[i - 1], keys[i]]
      : i + 1 < keys.length && keys[i + 1][0] - keys[i][0] < CUT_UNIT_BEATS ? [keys[i], keys[i + 1]] : null;
    return { kind: 'key', hit, key: keys[i], cut };
  }
  const bend = kfBendHandleAt(px, py, canvas);
  if (bend) return { kind: 'bend', ...bend };
  if (hit) {
    const si = kfSegmentAt(hit, px, py);
    return si >= 0 ? { kind: 'segment', hit, si } : { kind: 'lane', hit };
  }
  return py < g.TY ? { kind: 'ruler' } : { kind: 'none' };
}

/**
 * What the section band holds under a canvas point [0.25.0] — the band is the 16 px strip under the BPM strip, above the
 * music strip (kfHeader): the beat under the pointer, and the section DRAWN there (drawSectionBand), the one a
 * double-click makes the range — with SNAP its snapped span (a section merged away onto the next one's bar line is the
 * span that absorbed it: the later name), with SNAP off its own times on the 1/1000 grid; `span` null in the pickup
 * before the first section. Null outside the band (the BPM strip, the music strip, the lanes), with no song, or with
 * VIEW ▾ Section markers off: the band is inert then.
 */
export function kfBandAt(px: number, py: number, canvas: HTMLCanvasElement | null = kfCanvas): { beat: number; span: SectionSpan | null } | null {
  const A = E.A;
  if (!A || !usePrefs.getState().editorVisibility.keyframes.sections) return null;
  const g = kfGeom(canvas);
  if (!g) return null;
  const { tempoH, bandH } = kfHeader();
  if (!(py >= tempoH && py < tempoH + bandH && px >= 0 && px <= g.w)) return null;
  const beat = kfX2b(px, g);
  return { beat, span: sectionSpanAt(sectionSpans(A, useApp.getState().kfSnap), beat) };
}

// ---------- the transform box around a multi-selection ----------

/** Padding (px) of the box outside the selected keys' centres: a key right there still wins the press. */
const BOX_PAD = 9;
const BOX_HANDLE = 5;
export type KfBoxHandle = 'l' | 'r' | 't' | 'b';
export interface KfBox {
  x0: number; x1: number; y0: number; y1: number;
  /** all the keys on one lane: the value handles (top / bottom) exist, in that lane's scale */
  lane: { tr: KfTrack; top: number; h: number } | null;
  /** the keys' own extent in beats and values (the box without its padding) */
  b0: number; b1: number; v0: number; v1: number;
}

/** A lane's selected keys in beats and values: the first and last beat, the lowest and highest value. */
interface LaneExtent { b0: number; b1: number; v0: number; v1: number }

/** The selected keys' extent over one lane's keys; null when none of them is selected. */
function laneExtent(keys: readonly KfPoint[], multi: ReadonlySet<KfPoint>): LaneExtent | null {
  let b0 = Infinity, b1 = -Infinity, v0 = Infinity, v1 = -Infinity, here = false;
  for (const k of keys) {
    if (!multi.has(k)) continue;
    here = true;
    b0 = Math.min(b0, k[0]); b1 = Math.max(b1, k[0]); v0 = Math.min(v0, k[1]); v1 = Math.max(v1, k[1]);
  }
  return here ? { b0, b1, v0, v1 } : null;
}

/**
 * Each lane's LaneExtent as last measured, with what it was measured in: the selection (the set, its size — a key
 * Ctrl-clicked in or out, a key deleted from it — and its revision) and the lanes (the keyframes revision; per lane its
 * key array and how many keys it held). Every edit of a key says so with a keyframes revision — except a key drag, which
 * moves its keys in place and says so when it ends: nothing measured under one is kept (laneExtents).
 */
let boxMeasured: { multi: ReadonlySet<KfPoint>; size: number; selRev: number; kfRev: number; lanes: Map<KfTrack, { keys: readonly KfPoint[]; n: number; ext: LaneExtent | null }> } | null = null;

/**
 * How to read a lane's LaneExtent now: from boxMeasured while it still holds (and `fresh` is not asked for), else
 * measured over the lane's keys — and kept for the next reader, unless a key drag is under way.
 */
function laneExtents(fresh: boolean): (tr: KfTrack) => LaneExtent | null {
  const multi = kfUi.multi;
  if (kfUi.drag) return (tr) => laneExtent(tr.keys, multi);
  const selRev = useKfSelection.getState().rev, kfRev = useKeyframes.getState().rev;
  let m = boxMeasured;
  if (!m || m.multi !== multi || m.size !== multi.size || m.selRev !== selRev || m.kfRev !== kfRev) m = boxMeasured = { multi, size: multi.size, selRev, kfRev, lanes: new Map() };
  const lanes = m.lanes;
  return (tr) => {
    const had = lanes.get(tr);
    if (!fresh && had && had.keys === tr.keys && had.n === tr.keys.length) return had.ext;
    const ext = laneExtent(tr.keys, multi);
    lanes.set(tr, { keys: tr.keys, n: tr.keys.length, ext });
    return ext;
  };
}

/**
 * The transform box in canvas px, from each lane's selected extent: kfB2x and keyY are monotonic, so the extent's ends
 * land exactly where the extreme keys do — the very box a measure of every selected key's px gives, to the bit.
 */
function boxIn(g: KfGeom, fresh: boolean): KfBox | null {
  if (kfUi.multi.size < 2) return null;
  const extentOf = laneExtents(fresh);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, b0 = Infinity, b1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  let lane: KfBox['lane'] = null, lanes = 0;
  for (const row of g.rows) {
    if (row.kind !== 'track') continue;
    const e = extentOf(row.track);
    if (!e) continue;
    const xa = kfB2x(e.b0, g), xb = kfB2x(e.b1, g), ya = keyY(e.v0, row.top, row.h), yb = keyY(e.v1, row.top, row.h);
    x0 = Math.min(x0, xa, xb); x1 = Math.max(x1, xa, xb); y0 = Math.min(y0, ya, yb); y1 = Math.max(y1, ya, yb);
    b0 = Math.min(b0, e.b0); b1 = Math.max(b1, e.b1); v0 = Math.min(v0, e.v0); v1 = Math.max(v1, e.v1);
    lanes++; lane = { tr: row.track, top: row.top, h: row.h };
  }
  if (!Number.isFinite(x0)) return null;
  return { x0: x0 - BOX_PAD, x1: x1 + BOX_PAD, y0: y0 - BOX_PAD, y1: y1 + BOX_PAD, lane: lanes === 1 ? lane : null, b0, b1, v0, v1 };
}

/**
 * The box a multi-selection of 2 keys or more draws, in canvas px; null when there is nothing to stretch. Measured over
 * every selected key each time (the drawn box is exact whatever moved them), and kept for the handles' pick.
 */
export function kfBoxGeom(g: KfGeom): KfBox | null {
  return boxIn(g, true);
}

function boxHandles(b: KfBox): [KfBoxHandle, number, number][] {
  const mx = (b.x0 + b.x1) / 2, my = (b.y0 + b.y1) / 2;
  const out: [KfBoxHandle, number, number][] = [];
  if (b.b1 - b.b0 > 1e-6) out.push(['l', b.x0, my], ['r', b.x1, my]);
  if (b.lane && b.v1 - b.v0 > 1e-6) out.push(['t', mx, b.y0], ['b', mx, b.y1]);
  return out;
}

/**
 * The transform-box handle under the pointer (left / right stretch time, top / bottom stretch value on one lane). Every
 * pick asks — the hover's on every move — so the selection is measured once and read back while nothing it depends on
 * has changed (laneExtents): a pick with 200k keys selected maps a few numbers per lane to px, where a measure of every
 * key of every lane took 8.8 ms a move. The view is not kept: the extents are in beats and values, placed anew.
 */
export function kfBoxHandleAt(px: number, py: number, canvas: HTMLCanvasElement | null = kfCanvas): { handle: KfBoxHandle; box: KfBox; g: KfGeom } | null {
  const g = kfGeom(canvas);
  const box = g ? boxIn(g, false) : null;
  if (!g || !box) return null;
  for (const [h, hx, hy] of boxHandles(box)) {
    const along = h === 'l' || h === 'r' ? Math.abs(py - hy) <= BOX_HANDLE + 4 : Math.abs(px - hx) <= BOX_HANDLE + 4;
    // across the edge: from 2 px inside it outwards — never into the selected keys' diamonds, 9 px further in
    const across = h === 'l' ? px <= hx + 2 && px >= hx - 7 : h === 'r' ? px >= hx - 2 && px <= hx + 7 : h === 't' ? py <= hy + 2 && py >= hy - 7 : py >= hy - 2 && py <= hy + 7;
    if (along && across) return { handle: h, box, g };
  }
  return null;
}

/**
 * The bend handle under the pointer: the selected lane, expanded (KF_DETAIL_ROW_PX), a segment wide enough to show one.
 * A handle sits at its segment's middle and is hit within `reach` px; its segment is at least KF_BEND_HANDLE_MIN_PX
 * wide — so a segment whose handle is hit has its first key at or before px − `side` and its next key at or after
 * px + `side` (side = half that width less the reach: 9 px). Only such segments are measured: the ones from the key
 * before the first key at px + side on, while a key is at or before px − side — found by binary search, a px of slack
 * each side for rounding, and at most one segment (a key between the two edges leaves none), taken in index order as a
 * scan of every segment would. The hover's pick on a 200k-key lane, selected and EXPANDed, costs two binary searches
 * per move, not the lane.
 */
export function kfBendHandleAt(px: number, py: number, canvas: HTMLCanvasElement | null = kfCanvas): { tr: KfTrack; i: number; y0: number; rowH: number } | null {
  const g = kfGeom(canvas);
  const sel = useApp.getState().kfSel;
  if (!g || py < g.TY) return null;
  const row = g.rows.find((r) => r.kind === 'track' && r.track.id === sel);
  if (!row || row.kind !== 'track' || row.locked || row.h < KF_DETAIL_ROW_PX) return null;
  const tr = row.track;
  const keys = tr.keys;
  const reach = HANDLE_R + 3;
  // (never below −reach: then it is the window the handle's middle lies in, whatever the minimum width)
  const side = Math.max(-reach, KF_BEND_HANDLE_MIN_PX / 2 - reach);
  const pxPerBeat = (g.w * E.kfZoom) / totalBeats();
  let i = 0, hi = Infinity;
  if (pxPerBeat > 0 && Number.isFinite(pxPerBeat)) {
    i = Math.max(0, keysFrom(keys, E.kfOff + (px + side - 1) / pxPerBeat) - 1);
    hi = E.kfOff + (px - side + 1) / pxPerBeat;
  }
  for (; i + 1 < keys.length && keys[i][0] <= hi; i++) {
    const xa = kfB2x(keys[i][0], g), xb = kfB2x(keys[i + 1][0], g);
    if (xb - xa < KF_BEND_HANDLE_MIN_PX || !canBend(tr, i)) continue;
    const mb = (keys[i][0] + keys[i + 1][0]) / 2;
    if (Math.hypot(kfB2x(mb, g) - px, keyY(trackBaseAt(tr, mb), row.top, row.h) - py) <= reach) return { tr, i, y0: row.top, rowH: row.h };
  }
  return null;
}

/** On a lane hit with no key under the pointer: the segment whose drawn curve passes within `tol` px of it (−1 = none). */
export function kfSegmentAt(hit: KfHit, px: number, py: number, tol = 7): number {
  const b = kfX2b(px, hit.g);
  const si = hitSegment(hit.tr.keys, b);
  if (si < 0) return -1;
  return Math.abs(keyY(trackBaseAt(hit.tr, b), hit.y0, hit.rowH) - py) <= tol ? si : -1;
}

/** Keys (references) whose diamond centre lies inside the canvas rectangle — across every track. */
export function keysInRect(x0: number, y0: number, x1: number, y1: number, g: KfGeom): KfPoint[] {
  const rx0 = Math.min(x0, x1); const rx1 = Math.max(x0, x1);
  const ry0 = Math.min(y0, y1); const ry1 = Math.max(y0, y1);
  const out: KfPoint[] = [];
  for (const row of g.rows) {
    if (row.kind === 'group' && !row.locked && hasStrip(row.group)) {
      // a COLOR STRIP: the color keys whose swatch it touches, whole
      const [sy0, sy1] = swatchBand(row.top + 1, row.h - 2);
      if (ry1 >= sy0 && ry0 <= sy1) out.push(...keysOfColors((swatchesIn(row.group, stripView(g)) ?? []).filter((s) => s.x + SWATCH_R >= rx0 && s.x - SWATCH_R <= rx1).map((s) => s.key)));
      continue;
    }
    if (row.kind !== 'track' || row.locked) continue;       // the lanes of a collapsed parameter are read-only until it is opened, a LOCKED group's always
    for (const k of row.track.keys) {
      const kx = kfB2x(k[0], g);
      const ky = keyY(k[1], row.top, row.h);
      if (kx >= rx0 && kx <= rx1 && ky >= ry0 && ky <= ry1) out.push(k);
    }
  }
  return out;
}

/** The track a selected key belongs to. */
export function trackOfKey(k: KfPoint): KfTrack | undefined {
  return E.kfTracks.find((tr) => tr.keys.includes(k));
}

/**
 * Take back every KEYFRAMES gesture under way — a key or a selection being dragged past its dead zone,
 * a box stretch, a bend, a pencil stroke, a lane resize, a marquee — as if it never happened: its keys
 * back where they were, its own undo snapshot given back, the press let go. True when one was under
 * way; false when nothing was (or no editor is mounted), and then nothing changes. An undo that
 * arrives mid-drag calls this first, so it never restores a snapshot under a pointer still writing.
 * With `note`, `note.said` comes back true when the gesture taken back said so in the LOG itself (a range
 * paint: 'undo · the range paint was let go — nothing older') — the caller then writes no line of its own.
 */
export function cancelKfGestures(note?: KfCancelNote): boolean {
  return kfUi.abortGestures?.(note) ?? false;
}

/** What cancelKfGestures hands the panel: `said` is set once a gesture taken back wrote its own LOG line. */
export interface KfCancelNote { said: boolean }

// another song's keys are never selected: a set-list advance mid-show must not leave them editable unseen
onActiveSong(() => {
  try { kfUi.abortGestures?.(); } catch { /* a gesture that cannot be taken back is dropped all the same */ }
  // (and the range, in the last song's beats, a range being painted, the ghost and the lanes' export marks: the last song's)
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null; kfUi.dropPlan = null; kfUi.stroke = null; kfUi.bend = null; kfUi.tangent = null; kfUi.boxDrag = null; kfUi.resize = null; kfUi.hover = null; kfUi.readout = null; kfUi.snapHint = null; kfUi.range = null; kfUi.rangePaint = null; kfUi.ghost = null; kfUi.laneMarks = new Map();
  const app = useApp.getState();
  if (app.kfMenu) app.setKfMenu(null);
  if (app.kfDraw) app.setKfDraw(false);                             // a pencil left on must not greet the next song
});

/** Tangent endpoints are pixels along the normalized physical chord direction. */
export const KF_TANGENT_LEN = 22;
export const KF_TANGENT_MIN_PX = 64;
export const TANGENT_R = 3.5;
export interface TangentHandle { tr: KfTrack; i: number; end: 0 | 1; key: KfPoint; x: number; y: number; y0: number; rowH: number }
function tangentHandlesIn(g: KfGeom, near?: number): TangentHandle[] {
  if (!kfUi.keySel && !kfUi.multi.size) return [];
  const out: TangentHandle[] = [];
  const sel = useApp.getState().kfSel;
  for (const row of g.rows) {
    if (row.kind !== 'track' || row.track.id !== sel || row.h < KF_DETAIL_ROW_PX) continue;
    const tr = row.track;
    const first = Math.max(0, keysFrom(tr.keys, near == null ? E.kfOff : kfX2b(near - 30, g)) - 1);
    for (let ki = first; ki < tr.keys.length; ki++) {
      const key = tr.keys[ki], kx = kfB2x(key[0], g);
      if (kx > (near == null ? g.w + KF_TANGENT_LEN : near + 30)) break;
      if (!keySelected(tr, key, ki)) continue;
      const ky = keyY(key[1], row.top, row.h);
      for (const end of [0, 1] as const) {
        const i = end === 0 ? ki : ki - 1;
        if (!canBend(tr, i)) continue;
        const a = tr.keys[i], b = tr.keys[i + 1];
        const cx = kfB2x(b[0], g) - kfB2x(a[0], g), cy = keyY(b[1], row.top, row.h) - keyY(a[1], row.top, row.h);
        if (b[0] - a[0] < CUT_UNIT_BEATS || cx < KF_TANGENT_MIN_PX) continue;
        const slopes = slopesOfMode(a[2], tr.smooth);
        if (!slopes) continue;
        const dy = slopes[end] * cy, length = Math.hypot(cx, dy), sign = end === 0 ? 1 : -1;
        let scale = KF_TANGENT_LEN / length;
        // Shorten the vector at the row edge, keeping its physical slope unchanged.
        const vy = sign * dy;
        if (vy > 0) scale = Math.min(scale, Math.max(0, row.top + row.h - 4 - ky) / vy);
        if (vy < 0) scale = Math.min(scale, Math.max(0, ky - row.top - 4) / -vy);
        out.push({ tr, i, end, key, x: kx + sign * cx * scale, y: ky + sign * dy * scale, y0: row.top, rowH: row.h });
      }
    }
  }
  return out;
}
export function tangentHandlesOf(canvas: HTMLCanvasElement | null = kfCanvas): TangentHandle[] { const g = kfGeom(canvas); return g ? tangentHandlesIn(g) : []; }
export function kfTangentHandleAt(px: number, py: number, canvas: HTMLCanvasElement | null = kfCanvas): TangentHandle | null {
  let best: TangentHandle | null = null, distance = 7;
  const g = kfGeom(canvas);
  if (!g) return null;
  for (const h of tangentHandlesIn(g, px)) { const d = Math.hypot(h.x - px, h.y - py); if (d < distance) { best = h; distance = d; } }
  return best;
}
function drawTangent(x: CanvasRenderingContext2D, h: TangentHandle, g: KfGeom, hover: boolean): void {
  const hot = hover || (kfUi.tangent?.key === h.key && kfUi.tangent.end === h.end);
  x.save(); x.beginPath(); x.moveTo(kfB2x(h.key[0], g), keyY(h.key[1], h.y0, h.rowH)); x.lineTo(h.x, h.y);
  x.strokeStyle = h.tr.color; x.globalAlpha = 0.5; x.lineWidth = 1; x.stroke(); x.globalAlpha = 1;
  x.beginPath(); x.arc(h.x, h.y, hot ? 5 : TANGENT_R, 0, Math.PI * 2); x.fillStyle = h.tr.color; x.fill();
  x.strokeStyle = hot ? '#fff' : '#0b0c0f'; x.lineWidth = 1.5; x.stroke(); x.restore();
}
