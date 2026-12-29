import { secondsToBeat, beatToSeconds, tempoGridLines } from '@/engine/tempoMap';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { E, type KfPoint, type KfTrack, type ParameterGroup } from '@/engine/state';
import { activeKfRange, drawKf, drawKfHover, expandLane, keySelResolved, keysInRect, kfB2x, kfBandAt, kfBarThumb, kfBendHandleAt, kfTangentHandleAt, kfClamp, kfDenseRun, KF_DENSE_PX, kfGeom, kfHeader, kfHit, kfHoverView, kfPick, kfRangeValid, keysFrom, kfScrollRows, kfSegmentAt, kfSelectionChanged, kfSetZoom, kfTempoViewport, kfRevealParameter, kfUi, kfX2b, kfYToValue, pruneKfSelection, rangeLabelOf, requestKfHoverFrame, selectKey, selectKeys, selectWrittenKeys, setKfCanvas, setKfHoverCanvas, setKfRange, selectedKeys, useKfSelection, type KfBox, type KfBoxHandle, type KfCancelNote, type KfDragState, type KfGeom, type KfHit, type KfHover, type KfPick, type KfRange } from '@/engine/drawKf';
import { bendThrough, canBend, CUT_UNIT_BEATS, hitSegment, keyMode, keyOrder, keyStarts, modeForNewKey, segmentTau, setKeyValue, sortKeepingOrder, strokeKeys, thirdOnBeat, transformKeys, type KeyBox, type KeyOrder, type KeyStart } from '@/engine/kfEdit';
import { KfInspector } from './KfInspector';
import { keysOnBeat, openPanelBeside } from '@/shell/KfMenus';
import { useKfCurveDropTarget } from './kfCurveDrop';
import { useKfMoveDropTarget } from './kfMoveDrop';
import { useFooterRow } from './kfFooterRow';
import { nameEnd } from './kfNameEnd';
import { isMoveDragging, refreshMoveDrag } from '@/shell/moveDrag';
import { isCurveDragging, refreshCurveDrag } from '@/shell/curveDrag';
import { bendMode, bendTau, easeMode, slopesOfMode } from '@/engine/parameterEvaluation';
import { warnRoutesLosingSource } from '@/engine/routing';
import { deleteParameter, groupLanes, groupTuple, keyAllComponents, linkedKeysOf, ownerOfTrack, patchComponent, patchGroup, ungroup } from '@/engine/parameterGroups';
import { openNotchBrowser } from '@/engine/lightactStore';
import { openTransfer } from '@/engine/songTransferStore';
import { PARAMETER_ARITY, type ParameterKind } from '@/engine/state';
import { addTrack, bakeFromAnalysis, bumpKeyframes, clearKeys, clearRange, clipInfo, copyKeys, copyRange, cutRange, deleteKeys, deleteTrack, findTrack, hasClipKeys, pasteKeysAt, pasteRangeInto, rangeClipInfo, refreshKeyframes, setTrackHeight, useKeyframes, visibleRangeLanes, type RangeSpan } from '@/engine/keyframes';
import { snapEdge, type SectionSpan } from '@/engine/kfGen/anchors';
import { effectiveEngine, useTimecode } from '@/engine/timecode';
import { followable } from '@/engine/tcFollow';
import { kfLaneWeight, kfRows, kfWeightForHeight, KF_MIN_LANE_PX } from '@/engine/parameterGroups';
import { discardLastUndo, markUnsavedSince, pushUndo, totalBeats, undoTop, useNotes } from '@/engine/notes';
import { duration, isScrubbing, scrubStart, useTransport } from '@/engine/clock';
// the playhead — a running FILLER's place in its loop [0.58.0]: KEY, PASTE and the zooms act where KEYFRAMES draws it
import { engineNow as now, fillerRunning } from '@/engine/fillers';
import { markDirty, redrawSoon, registerDrawer, registerRef } from '@/engine/tick';
import { useApp } from '@/store/app';
import { wsSize, wsX, wsY } from '@/shell/wsRef';
import { useCommitFrame } from '@/shell/commitFrame';
import { log } from '@/log/log';
import { setKfPrefs, usePrefs, type KfMagnets } from '@/persist/prefs';
import { editorTempoMarkerTime, hitEditorTempoMarker } from '@/engine/editorTempoMarkers';
import { openTempoEditor } from '@/engine/tempo';
import { EditorVisibility, placePopover, usePopoverDismiss } from './EditorVisibility';
import { useUiScale } from '@/shell/uiScale';
import { onKeyGrid, snapToGrid, type SnapCandidate } from '@/engine/kfSnap';
import { linkedLaneIds, snapPointer, type MagnetScope } from '@/engine/kfMagnets';
import { hitsInView } from '@/engine/kfMusic';
import { KF_MAGNET_NAMES, kfGridDiv, kfViewChangedByHand, setFollowHold, setKfFollowLogged, setKfSnapLogged, useKfFollowState } from '@/engine/kfView';
import { kfTimeLog, kfTimeText } from '@/engine/kfTime';
import { formatBarBeat, TIME_FORMATS, type TimeFormat } from '@/engine/songTime';
import { KF_GRIDS, kfGridOf, type KfGrid } from '@/engine/kfGrid';
import { easeLabel } from '@/engine/easeClip';
// EXPORT COST [0.25.0]: the chips on the lane rows and the parameter headers, and the export preview's scheduler (outside
// the engine's import cycle: impure, imported by shell/ and panels/ only, reading nothing at load)
import { KfCostChip, KfGroupCostChip } from '@/shell/KfCostChip';
import { useKfPreviewScheduler } from '@/engine/kfPreview';
// KEYFRAMES groups [0.49.0]
import { groupFlaggedBy, groupPath, groupTree, laneLocked } from '@/engine/kfGroups';
import { createGroup, findKfGroup, renameGroup, setGroupCollapsed, setGroupFlag, setGroupParent, setLanesGroup } from '@/engine/kfGroupEdits';
import { selectGroupKeys, showOnlyGroup } from '@/engine/kfGroupView';
import { focusGroupName } from '@/shell/KfGroupBody';
// the COLOR STRIP [0.65.0]: a color, keyed as one on its R, G and B lanes
import { addColorKey, addColorParameter, canStrip, colorAt, colorKeyMode, colorKeys, colorLanes, hasStrip, keysOfColors, rgbToHex, setColorStrip, type ColorKey } from '@/engine/kfColor';
import { cancelColor, releaseColor } from '@/engine/kfColorHand';
import { KfColorPicker, STRIP_ICON, usePickerGroup } from './KfColorPicker';

/** How far the list indents a row per KEYFRAMES group it sits in (px). */
const KF_INDENT_PX = 8;

const KF_SRC_OPTS = ['ENERGY', 'VOCAL', 'LOW', 'BASS', 'MID', 'HIGH', 'BRIGHTNESS', 'DENSITY'];

/**
 * Whether moving `movers` by `delta` beats — each from where it started, onto the 1e-3 grid as a drag places them —
 * would put a third key on one beat (kfEdit.thirdOnBeat: a key landing on a lone key makes a cut, that is how one is
 * drawn; on a cut, or a cut landing on a key, it would be a stack nobody can read — the rule the arrows and a key's
 * BEAT keep too).
 */
function stacksThird(movers: readonly { tr: KfTrack; key: KfPoint; b0: number }[], delta: number): boolean {
  const to = new Map<KfPoint, number>();
  const tb = totalBeats();
  for (const m of movers) to.set(m.key, onKeyGrid(m.b0 + delta, tb));
  return !!thirdOnBeat(new Set(movers.map((m) => m.tr)), to);
}

/**
 * A press (or a double-click) that is a second click of the press `prev`: at most `ms` after it and a few px away —
 * Windows' default double-click interval is 500 ms, its rectangle 4 px.
 */
const CLICK_AGAIN_MS = 500;
const CLICK_AGAIN_PX = 4;
/** How old the first press of a double-click can be at its dblclick (the longest interval Windows lets a user set). */
const CLICK_OWNED_MS = 5000;
function clickAgain(prev: { t: number; x: number; y: number }, t: number, x: number, y: number, ms: number): boolean {
  return t - prev.t <= ms && t >= prev.t && Math.abs(x - prev.x) <= CLICK_AGAIN_PX && Math.abs(y - prev.y) <= CLICK_AGAIN_PX;
}

const laneName = (tr: KfTrack) => tr.name.trim() || 'lane';
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** A beat as the readouts show it: in the TIME ▾ format — a plain beat with its bar.beat beside it. */
function readTime(b: number): string {
  const fmt = usePrefs.getState().timeFormat;
  const text = kfTimeText(b, fmt);
  return fmt === 'beats' && E.A ? `${text} (${formatBarBeat(E.A, b)})` : text;
}

/** Px per beat in a KEYFRAMES view `w` px wide at the live zoom. */
const pxPerBeatOf = (w: number) => (w * E.kfZoom) / totalBeats();

// ---------- SNAP and SNAP TO for pointer gestures ----------

type Snapped = ReturnType<typeof snapPointer>;
/**
 * SNAP TO targets only pull while SNAP is on (G switches both) and one of them is ticked: nothing to gather otherwise.
 * `m` is the ticks a gesture takes — the ticked ones (a double-click leaves the PLAYHEAD out: dblKinds).
 */
function magnetsWanted(m: KfMagnets = usePrefs.getState().kfMagnets): boolean {
  if (!useApp.getState().kfSnap) return false;
  return m.keys || m.playhead || m.section || m.loop || m.cues || m.hits;
}
/**
 * What a gesture may be pulled to in the view: never the keys it moves, nor their lanes and every lane LINKed to them
 * (a key pulled onto a key of its own lane makes a silent cut, and a sibling left where the drag began pulls it home).
 */
function magnetScope(exclude: Iterable<KfPoint>, laneIds: Iterable<string>, w: number): MagnetScope {
  return { exclude: new Set(exclude), excludeLanes: linkedLaneIds(laneIds), fromBeat: E.kfOff, toBeat: E.kfOff + totalBeats() / E.kfZoom, widthPx: w };
}
/** SNAP TO › HITS: the KICK and SNARE hits in the view, at their exact time — none while the view holds more than one per 8 px. */
function hitMagnets(scope: MagnetScope): SnapCandidate[] {
  const A = E.A;
  if (!A || !usePrefs.getState().kfMagnets.hits) return [];
  const hits = hitsInView(A, scope.fromBeat, scope.toBeat, ['KICK', 'SNARE']);
  if (hits.length > scope.widthPx / 8) return [];
  return hits.map((h) => ({ beat: h.b, label: h.kind === 'KICK' ? 'KICK' : 'SNARE / other', kind: 'hit' as const }));
}
/** A gesture's magnets, gathered at its first real move and again only when the view moves under it (a wheel mid-drag). */
interface MagnetCache { view: string; scope: MagnetScope; extra: SnapCandidate[] }
function magnetsFor(cache: MagnetCache | null | undefined, make: () => MagnetScope): MagnetCache {
  const view = `${E.kfOff}|${E.kfZoom}|${E.songId}`;
  if (cache && cache.view === view) return cache;
  const scope = make();
  return { view, scope, extra: hitMagnets(scope) };
}
/**
 * Where a pointer at beat `raw` places a key: the GRID line with SNAP, or a ticked SNAP TO target within 8 px when it is
 * nearer than the line (kfSnap.pickSnap); free on the 1/1000-beat grid with SNAP off or `free` (Alt) — kept in the song.
 */
function pointerSnap(raw: number, w: number, magnets: MagnetCache | null, free = false, kinds: KfMagnets = usePrefs.getState().kfMagnets): Snapped {
  return snapPointer(raw, { snap: useApp.getState().kfSnap && !free, div: kfGridDiv(), kinds, scope: magnets?.scope ?? null, pxPerBeat: pxPerBeatOf(w), limit: totalBeats(), extra: magnets?.extra });
}
/** The SNAP TO target a snap landed on (the gesture's hint), or null for the grid line or free placement. */
const magnetOf = (s: Snapped): { beat: number; label: string } | null => (s.kind !== 'grid' && s.kind !== 'free' ? { beat: s.beat, label: s.label ?? '' } : null);
/** The lane ids holding any of these keys (one pass over the lanes). */
function lanesHolding(keys: ReadonlySet<KfPoint>): string[] {
  return E.kfTracks.filter((t) => t.keys.some((k) => keys.has(k))).map((t) => t.id);
}

/**
 * A key drag's group: every selected key with its lane and where it started, in the selection's order — each lane
 * from ONE key-to-lane map made in a single pass over the lanes (a lane scan per key, trackOfKey, was quadratic: 4 s to
 * press a key of a 200k-key Ctrl-A), the first lane holding a key taking it, a key no lane holds left out — and its
 * first and last start beat, measured in a loop (a spread of the group into Math.min / Math.max throws a RangeError
 * from about 125k keys).
 */
function dragGroup(sel: ReadonlySet<KfPoint>): Pick<KfDragState, 'group' | 'span'> {
  const laneOf = new Map<KfPoint, KfTrack>();
  for (const tr of E.kfTracks) for (const k of tr.keys) if (sel.has(k) && !laneOf.has(k)) laneOf.set(k, tr);
  const group: NonNullable<KfDragState['group']> = [];
  let min = Infinity, max = -Infinity;
  for (const k of sel) {
    const tr = laneOf.get(k);
    if (!tr) continue;
    group.push({ tr, key: k, b0: k[0], v0: k[1] });
    if (k[0] < min) min = k[0];
    if (k[0] > max) max = k[0];
  }
  return { group, span: group.length ? { min, max } : null };
}

/**
 * A pointer gesture's undo step, taken at its first real change: the step itself, by identity (notes.undoTop right
 * after the push), as SIGNAL NOTES, the section handles and the key runs keep theirs — null when no step was taken (the
 * snapshot failed). A gesture that ends where it began, or is cancelled (an undo mid-way), gives back THAT step and no
 * other (giveBackStep): a step pushed on top of it while the pointer was held — a key pressed mid-drag — is another
 * action's, and popping the top step took that action's step and left the gesture's own behind.
 */
function pushGestureStep(label: string): object | null {
  const below = undoTop();
  pushUndo({ label });
  const top = undoTop();
  return top !== below ? top : null;
}
/**
 * Give back a gesture's own step — only while it is still the top one. True when it went. Every caller has put the keys
 * back where the step found them (a drag, a bend, a box stretch or a lane resize let go where it began, a gesture taken
 * back): when the step cannot go — another action's step sits on top of it, a MIDI pad note or an MCP edit made while
 * the pointer was held — a save since it was taken (an MCP save, the quit flush) wrote the place the gesture had reached,
 * and the project is marked unsaved as a give-back marks it (notes.markUnsavedSince, by the step's identity): the keys
 * went back with no mark, and the project read as saved while the file kept the passing place.
 */
function giveBackStep(own: object | null | undefined): boolean {
  if (!own) return false;
  if (undoTop() !== own) { markUnsavedSince(own); return false; }
  discardLastUndo();
  return true;
}

/**
 * The SNAP TO ticks a double-click takes: every ticked one but the PLAYHEAD. The two presses that make a double-click
 * on a lane each scrub (0.23.1), so by its dblclick the paused playhead sits right under the pointer — a magnet at 0 px
 * that would beat the grid line every time and write the raw pointer beat, off the grid the ghost promised.
 */
const dblKinds = (): KfMagnets => ({ ...usePrefs.getState().kfMagnets, playhead: false });

/**
 * keysOnBeat over the only keys that can answer it — those within two cuts' width of `b`, well past its reach (the keys
 * within 5e-4 of the beat, and a cut's CUT_UNIT_BEATS from them) — found by binary search in the sorted lane: the same
 * answer, without a pass over every key. The hover asks it on each move over a lane's empty space, and a 200k-key
 * GENERATOR lane took 7 ms a move to filter whole.
 */
function keysOnBeatNear(tr: KfTrack, b: number): ReturnType<typeof keysOnBeat> {
  const reach = 2 * CUT_UNIT_BEATS;
  const lo = keysFrom(tr.keys, b - reach), hi = keysFrom(tr.keys, b + reach);
  return keysOnBeat(lo === 0 && hi === tr.keys.length ? tr : { ...tr, keys: tr.keys.slice(lo, hi) }, b);
}

/**
 * Where a double-click on a lane's empty space writes — and where the hover's ghost sits: SNAP's grid line, or a SNAP
 * TO target nearer than it (never the lane's own keys, nor its LINKed lanes', nor the PLAYHEAD: dblKinds); the value
 * under the pointer; and what the lane already holds on that beat (keysOnBeat: one key takes the value, a cut is left
 * alone). A target that lands on a cut is refused like the cut: the grid line is tried instead.
 */
function dblTarget(hit: KfHit, px: number, py: number): { beat: number; value: number; there: ReturnType<typeof keysOnBeat> } {
  const raw = kfX2b(px, hit.g);
  const kinds = dblKinds();
  const magnets = magnetsWanted(kinds) ? magnetsFor(null, () => magnetScope([], [hit.tr.id], hit.g.w)) : null;
  let sp = pointerSnap(raw, hit.g.w, magnets, false, kinds);
  let there = keysOnBeatNear(hit.tr, sp.beat);
  if (magnetOf(sp) && there && 'cut' in there) { sp = pointerSnap(raw, hit.g.w, null, false, kinds); there = keysOnBeatNear(hit.tr, sp.beat); }
  const value = Math.round(Math.max(0, Math.min(1, 1 - (py - hit.y0 - 6) / (hit.rowH - 12))) * 1000) / 1000;
  return { beat: sp.beat, value, there };
}

/**
 * Where a double-click on a COLOR STRIP's empty space puts a color key: SNAP's grid line, or a SNAP TO target nearer than
 * it, as dblTarget has it for a lane; `cut` — two keys sit there already, and it adds nothing.
 */
function stripTarget(pk: KfPick & { kind: 'strip' }, px: number): { beat: number; cut: boolean } {
  const group = pk.row.group, raw = kfX2b(px, pk.g);
  const kinds = dblKinds();
  const magnets = magnetsWanted(kinds) ? magnetsFor(null, () => magnetScope([], colorLanes(group).map((t) => t.id), pk.g.w)) : null;
  const cutAt = (b: number) => colorKeys(group, b - CUT_UNIT_BEATS, b + CUT_UNIT_BEATS).length > 1;
  let sp = pointerSnap(raw, pk.g.w, magnets, false, kinds);
  if (magnetOf(sp) && cutAt(sp.beat)) sp = pointerSnap(raw, pk.g.w, null, false, kinds);
  return { beat: sp.beat, cut: cutAt(sp.beat) };
}

/** A color key in words: when, which color, and how it goes on — or which channels it has when it has not all three. */
function colorKeyText(g: ParameterGroup, k: ColorKey): string {
  const at = readTime(k.beat);
  if (!k.full) {
    const has = k.keys.flatMap((x, i) => (x ? [g.components[i].label.trim() || String(i + 1)] : []));
    return `${at} · only ${has.join(' and ')} keyed here · KEY in the picker keys the rest`;
  }
  const mode = colorKeyMode(g, k);
  return `${at} · ${rgbToHex(k.rgb)} · ${mode === 'hold' ? 'holds' : mode === 'mixed' ? 'some channels hold' : 'blends on'}`;
}

// ---------- the KEYFRAMES range on the canvas: the band's double-click, the paint ----------

/** Whether canvas y `py` is in the section band: the 16 px strip under the BPM strip, above the music strip (kfHeader). */
function inBand(py: number): boolean {
  const { tempoH, bandH } = kfHeader();
  return py >= tempoH && py < tempoH + bandH;
}

/**
 * VIEW ▾ Section markers is on. Off, the band holds no section to pick: its press keeps its scrub, but no range gesture
 * starts there — the double-click (kfBandAt is null), the Shift-paint and the right-click RANGE — and the hover says
 * 'sections are hidden — VIEW ▾ Section markers'. The music strip under it keeps its paint and its RANGE dialog.
 */
const sectionsShown = (): boolean => usePrefs.getState().editorVisibility.keyframes.sections;

/**
 * Timecode is chased NOW: an engine that chases (its FOLLOW chip, or Auto-play) has its input locked — the clock is
 * arriving — the signal the export preview's bakes wait on (kfPreview's tcLocked). FOLLOW or Auto-play merely ARMED with
 * nothing arriving (timecode.tcChasing — Cole's rig keeps FOLLOW on all session) is no chase.
 */
function tcLockedNow(): boolean {
  const { engines, native } = useTimecode.getState();
  for (let i = 0; i < 4; i++) if (engines[i] && native[i]?.inputLocked && followable(effectiveEngine(engines[i]))) return true;
  return false;
}

/**
 * The show is moving — playing, or timecode locked and chased: a press in the band seeks nothing then. Armed but silent,
 * the stopped playhead seeks from the band as 0.24.2's ruler did (the final review: with FOLLOW armed no band press
 * moved it, and the hover said 'playing' with nothing playing). PgUp / PgDn keep their own, stricter rule (tcChasing).
 */
const showMoving = (): boolean => useTransport.getState().playing || tcLockedNow();
/** What is on these lanes goes out by itself now: the show moves, or a FILLER runs its loops with the transport stopped. */
const showOut = (): boolean => showMoving() || fillerRunning();

/** A range as the range operations take it: its label (a painted one's: its bars) and whether it is a whole section (SAME PLACE). */
function rangeSpanOf(r: KfRange): RangeSpan {
  return { from: r.from, to: r.to, label: r.label.trim() || rangeLabelOf(r), section: r.source === 'section' };
}

/** '0.4 beats', '1 beat' — to the 1/1000. */
function beatsText(x: number): string {
  const n = Math.round(x * 1000) / 1000;
  return `${n} beat${n === 1 ? '' : 's'}`;
}
const beatText = (b: number) => String(Math.round(b * 1000) / 1000);

/**
 * The LOG line for a range just made: 'range · CHORUS 2 · bars 33–40 (beats 128–160)' — and, when the range took an edge
 * of the section `span` that SNAP moved more than 0.05 beat off the section's own time, what SNAP did there: '— CHORUS 2
 * starts 1.6 beats before its bar line; SNAP put the range on the bar (G: the section's own time)'.
 */
function logRange(r: KfRange, span: SectionSpan | null): void {
  let note = '';
  if (span) {
    const moved = (raw: number, at: number) => (Math.abs(raw - at) > 0.05 ? `${beatsText(Math.abs(raw - at))} ${raw < at ? 'before' : 'after'} its bar line` : '');
    const parts: string[] = [];
    const a = Math.abs(r.from - span.from) < 1e-9 ? moved(span.rawFrom, span.from) : '';
    const b = Math.abs(r.to - span.to) < 1e-9 ? moved(span.rawTo, span.to) : '';
    if (a) parts.push(`starts ${a}`);
    if (b) parts.push(`ends ${b}`);
    if (parts.length) note = ` — ${span.name} ${parts.join(' and ')}; SNAP put the range on the bar (G: the section's own time)`;
  }
  log('info', 'keyframes', `range · ${rangeLabelOf(r)} (beats ${beatText(r.from)}–${beatText(r.to)})${note}`);
}

/**
 * The range grown to take in a section (Shift on the band's double-click): the union of the two. Two sections' union is
 * still a section range — it starts on a section's start, so a paste into it goes SAME PLACE — named first → last
 * ('CHORUS 2 → CHORUS 2 B'); grown from a painted range (or the loop, two cues) it is a painted one, named by its bars.
 */
function unionOf(cur: KfRange, span: SectionSpan): Omit<KfRange, 'tempoSig'> {
  const from = Math.min(cur.from, span.from), to = Math.max(cur.to, span.to);
  if (cur.source !== 'section') return { from, to, label: '', source: 'paint' };
  const names = cur.label.split(' → ');
  const first = cur.from <= span.from ? names[0] : span.name;
  const last = cur.to >= span.to ? names[names.length - 1] : span.name;
  return { from, to, label: first === last ? first : `${first} → ${last}`, source: 'section' };
}

/**
 * The band's double-click [0.25.0] — its second press: the section drawn under the pointer (kfBandAt: its snapped span
 * with SNAP) becomes the KEYFRAMES range, and with Shift the range grows to take it in. setKfRange lets go of the key
 * selection and repaints — the view, never the project: no undo step, no unsaved mark. The pickup before the first
 * section holds none: nothing, and the log says so.
 */
function bandRange(at: { beat: number; span: SectionSpan | null }, grow: boolean): void {
  const span = at.span;
  if (!span) { log('info', 'keyframes', 'no section here — the band before the first section holds none (Shift-drag paints a range)'); return; }
  const cur = grow ? activeKfRange() : null;
  if (!setKfRange(cur ? unionOf(cur, span) : { from: span.from, to: span.to, label: span.name, source: 'section' })) return;
  logRange(kfUi.range!, span);
}

/**
 * Where a range paint's ends go on its release: each on the nearest drawn downbeat with SNAP — the rule every range edge
 * follows (anchors.snapEdge) — unless it is `free` (Alt held: off the bar), then on the 1/1000 grid as with SNAP off;
 * inside the song. Null when that leaves less than 0.02 beat: no range.
 */
function paintEnds(p: { b0: number; b1: number; free: boolean }): { from: number; to: number } | null {
  const A = E.A;
  if (!A) return null;
  const snap = useApp.getState().kfSnap && !p.free;
  const from = snapEdge(A, Math.min(p.b0, p.b1), snap), to = snapEdge(A, Math.max(p.b0, p.b1), snap);
  return Math.round((to - from) * 1000) >= 20 ? { from, to } : null;
}

const BAND_HINT = 'double-click: range · Shift-drag: paint a range (Alt: off the bar) · right-click: RANGE';

/**
 * What the hover says over the section band: the section drawn there with its bars and what the band does —
 * 'CHORUS 2 · bars 33–40 — double-click: range · Shift-drag: paint a range (Alt: off the bar) · right-click: RANGE' —
 * that it seeks nothing while the show moves, or that it is inert with VIEW ▾ Section markers off. Nothing over the
 * music strip under it (its press scrubs, as ever).
 */
function bandText(px: number, py: number, canvas?: HTMLCanvasElement | null): string | null {
  if (!E.A || !inBand(py)) return null;
  if (!sectionsShown()) return 'sections are hidden — VIEW ▾ Section markers';
  const at = kfBandAt(px, py, canvas);
  if (!at) return null;
  const what = at.span ? rangeLabelOf({ from: at.span.from, to: at.span.to, label: at.span.name }) : 'no section here';
  if (showMoving()) return `${what} — ${useTransport.getState().playing ? 'playing' : 'chasing timecode'} — the band does not seek (PgUp/PgDn move the view)${at.span ? ' · double-click: range' : ''}`;
  return `${what} — ${at.span ? BAND_HINT : 'Shift-drag: paint a range (Alt: off the bar) · right-click: RANGE'}`;
}

// ---------- hover and readouts ----------

/** A bend as the readout says it: 'bend +0.40 out' | 'bend −0.25 in'. */
function bendText(mode: string): string {
  const tau = bendTau(mode);
  if (!Number.isFinite(tau)) return easeLabel(mode).toLowerCase();
  return `bend ${tau < 0 ? '−' : '+'}${Math.abs(tau).toFixed(2)} ${tau < 0 ? 'in' : 'out'}`;
}

/**
 * What the pointer is over (a kfPick), as the hover keeps it, the readout says it and the cursor shows it. A key or a
 * segment of a run of keys closer than KF_DENSE_PX apart (a GENERATOR lane at FIT: thousands a px) is ONE target,
 * however the pointer crosses them — another key or segment at every pixel would redraw the whole canvas on every move;
 * no ring on one key of thousands, and a press there still takes the nearest key. The run is judged at the target
 * (kfDenseRun), so the answer never changes while the target does not: a key standing by itself beside a run keeps its
 * ring and readout. A lane's empty space is never one: its ghost moves by GRID line and pointer height, not by key, and
 * says where a double-click there writes.
 */
function hoverOf(pk: KfPick, px: number, py: number, canvas?: HTMLCanvasElement | null): { hover: KfHover | null; text: string | null; cursor: string } {
  if ((pk.kind === 'key' && kfDenseRun(pk.hit.tr, pk.hit.g, pk.hit.bi)) || (pk.kind === 'segment' && kfDenseRun(pk.hit.tr, pk.hit.g, pk.si, pk.si + 1))) {
    return { hover: { kind: 'dense', trId: pk.hit.tr.id }, text: `${laneName(pk.hit.tr)} · keys closer than ${KF_DENSE_PX} px here — zoom in to pick one`, cursor: pk.kind === 'key' ? 'grab' : 'crosshair' };
  }
  switch (pk.kind) {
    case 'key': {
      const tr = pk.hit.tr, key = pk.key;
      let text: string;
      if (pk.cut) {
        const [a, b] = pk.cut;
        text = `CUT · ${readTime(a[0])} → ${readTime(b[0])} · ${a[1].toFixed(2)} → ${b[1].toFixed(2)} · drag moves the ${key === b ? 'leaving' : 'arriving'} key`;
      } else {
        const last = tr.keys[tr.keys.length - 1] === key;
        text = `${readTime(key[0])} · ${key[1].toFixed(3)}${last ? '' : ` · ${easeLabel(keyMode(key, tr))}`}`;
      }
      return { hover: { kind: 'key', trId: tr.id, key }, text, cursor: 'grab' };
    }
    case 'box': return { hover: { kind: 'box', handle: pk.handle }, text: null, cursor: pk.handle === 'l' || pk.handle === 'r' ? 'ew-resize' : 'ns-resize' };
    case 'tangent': return { hover: { kind: 'tangent', trId: pk.tr.id, key: pk.key, si: pk.i, end: pk.end }, text: tangentText(pk.tr, pk.key), cursor: 'pointer' };
    case 'bend': return { hover: { kind: 'bend', trId: pk.tr.id, si: pk.i }, text: null, cursor: 'pointer' };
    case 'segment': {
      const tr = pk.hit.tr, a = tr.keys[pk.si], b = tr.keys[pk.si + 1];
      const text = `${easeLabel(keyMode(a, tr))} · ${readTime(a[0])} → ${readTime(b[0])}${canBend(tr, pk.si) ? ' · Alt-drag bends' : ''}`;
      return { hover: { kind: 'segment', trId: tr.id, key: a, si: pk.si }, text, cursor: 'crosshair' };
    }
    case 'lane': {
      const t = dblTarget(pk.hit, px, py);
      if (t.there && 'cut' in t.there) return { hover: { kind: 'lane', trId: pk.hit.tr.id }, text: `a cut sits at ${readTime(t.beat)} — a double-click here adds nothing`, cursor: 'crosshair' };
      return { hover: { kind: 'lane', trId: pk.hit.tr.id, ghost: { beat: t.beat, value: t.value } }, text: `double-click: key at ${readTime(t.beat)} · ${t.value.toFixed(2)}`, cursor: 'crosshair' };
    }
    case 'strip': {
      const group = pk.row.group, on = { kind: 'strip' as const, groupId: group.id };
      if (pk.dense) return { hover: on, text: `${group.label || 'color'} · more color keys here than fit — zoom in to pick one`, cursor: 'crosshair' };
      if (pk.key) return { hover: { ...on, beat: pk.key.beat, rank: pk.key.rank }, text: colorKeyText(group, pk.key), cursor: 'grab' };
      const t = stripTarget(pk, px);
      if (t.cut) return { hover: on, text: `a cut sits at ${readTime(t.beat)} — a double-click here adds nothing`, cursor: 'crosshair' };
      return { hover: { ...on, ghost: { beat: t.beat, value: 0 } }, text: `double-click: color key at ${readTime(t.beat)} · ${rgbToHex(colorAt(group, t.beat))}`, cursor: 'crosshair' };
    }
    // the scroll bar: its thumb drags along it, a click beside it pages there — no ghost and no readout (a double-click
    // there writes no key)
    case 'bar': return { hover: { kind: 'bar' }, text: null, cursor: pk.thumb ? 'ew-resize' : 'default' };
    case 'draw': return { hover: { kind: 'draw', trId: pk.hit.tr.id }, text: null, cursor: 'crosshair' };
    case 'tempo': return { hover: { kind: pk.kind }, text: null, cursor: 'crosshair' };
    // the section band says what a double-click there makes the range (the music strip under it: nothing)
    case 'ruler': return { hover: { kind: pk.kind }, text: bandText(px, py, canvas), cursor: 'crosshair' };
    default: return { hover: null, text: null, cursor: 'crosshair' };
  }
}

/**
 * Two hovers name the same target: the kind, the lane, the key, the segment, the handle — and a ghost by its snapped beat
 * and the value its readout shows (two decimals). The ghost's value is kept to 1/1000, so it changed with every pixel the
 * pointer moved up or down: a move that changes neither the beat nor the value shown is the same ghost, and repaints
 * nothing (a double-click writes the value under the pointer then, as ever).
 */
function sameHover(a: KfHover | null, b: KfHover | null): boolean {
  if (!a || !b) return a === b;
  return a.kind === b.kind && a.trId === b.trId && a.key === b.key && a.si === b.si && a.handle === b.handle && a.end === b.end
    && a.groupId === b.groupId && a.beat === b.beat && a.rank === b.rank
    && a.ghost?.beat === b.ghost?.beat && a.ghost?.value.toFixed(2) === b.ghost?.value.toFixed(2);
}

// ---------- footer menus ----------

/**
 * A KEYFRAMES footer menu: its button and a popover portaled to the body (a docked panel's footer clips), placed from
 * its MEASURED size below the button, or above it when it would not fit. It closes on a press outside, a window resize
 * and Esc — however it was opened, and taking nothing behind it (usePopoverDismiss); the focus goes back to the button
 * when the keyboard was in the menu. A pointer click leaves no footer control holding the focus, so Space goes on
 * playing; opened from the keyboard, its first item takes the focus — once the placed menu is shown: it is drawn hidden
 * until measured, and Chromium / WebView2 will not focus an item of a hidden menu (the call did nothing, the focus
 * stayed on the button, and the portaled menu at the end of the body was out of the keyboard's reach).
 */
function FooterMenu({ label, title, className, name, children }: { label: ReactNode; title: string; className: string; name: string; children: (close: (keyboard?: boolean) => void, pointer: () => boolean) => ReactNode }) {
  const [anchor, setAnchor] = useState<{ left: number; top: number; bottom: number } | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null);
  const byKeyboard = useRef(false), byPointer = useRef(false);
  const id = useId();
  const close = useCallback((keyboard = false) => { setAnchor(null); setPos(null); if (keyboard) button.current?.focus(); }, []);
  useLayoutEffect(() => {
    if (!anchor || !menu.current) return;
    const m = menu.current.getBoundingClientRect();
    setPos(placePopover(anchor, m.width, m.height));
  }, [anchor]);
  // (the render that placed it has committed: the menu is shown now, and its first item can take the focus)
  useLayoutEffect(() => {
    if (pos && byKeyboard.current) menu.current?.querySelector<HTMLElement>('button, input')?.focus();
  }, [pos]);
  usePopoverDismiss(!!anchor, menu, button, close);
  // (Esc with the menu closed and the focus on its button — where a keyboard close leaves it — stays the button's)
  const keys = (e: ReactKeyboardEvent) => { e.stopPropagation(); byPointer.current = false; if (e.key === 'Escape') { e.preventDefault(); close(true); } };
  return <>
    <button ref={button} type="button" className={className} title={title} aria-haspopup="true" aria-expanded={!!anchor} aria-controls={anchor ? id : undefined} aria-label={name}
      onPointerDown={(e) => e.stopPropagation()} onKeyDown={keys}
      onClick={(e) => {
        const pointer = e.detail > 0;
        if (pointer) e.currentTarget.blur();
        if (anchor) { close(!pointer); return; }
        byKeyboard.current = !pointer; byPointer.current = pointer;
        const r = e.currentTarget.getBoundingClientRect();
        setAnchor({ left: r.left, top: r.top, bottom: r.bottom });
      }}>{label}</button>
    {anchor && createPortal(
      <div ref={menu} id={id} role="menu" aria-label={name} className="editor-view-menu kf-foot-menu" style={pos ?? { left: 0, top: 0, visibility: 'hidden' }}
        onPointerDown={() => { byPointer.current = true; }} onKeyDown={keys}>
        {children(close, () => byPointer.current)}
      </div>, document.body)}
  </>;
}

/**
 * The hover or its readout changed: the hover layer over the lanes (drawKfHover) repaints on the next frame, by itself —
 * never the lanes (a frame of them costs as much as the keys on screen: 1.8 s with a 200k-key GENERATOR lane at FIT), and
 * never every canvas of the app (markDirty). Asked again before that frame, it is painted once.
 */
function kfHoverChanged(): void {
  redrawSoon('kfHover', drawKfHover);
}

/**
 * A footer pick changed what the hover says or where its ghost sits (TIME ▾, GRID ▾, a SNAP TO tick — made from the
 * keyboard, the pointer may be resting on the canvas): the hover and its readout go, and the next move says them anew.
 */
function dropHover(): void {
  if (!kfUi.hover && !kfUi.readout) return;
  kfUi.hover = null; kfUi.readout = null;
  kfHoverChanged();                                                   // (the hover layer alone: the lanes draw no hover)
}

/** GRID ▾: the divisions SNAP lands keys on. A pick is remembered on this device and logged. */
function pickGrid(gr: KfGrid): void {
  setKfPrefs({ kfGrid: gr.token });
  log('info', 'keyframes', `grid ${gr.label} (${gr.note})${useApp.getState().kfSnap ? '' : ' · SNAP is off — G turns it on'}`);
  dropHover();
  markDirty();
}

/** TIME ▾: what each format is, as its log line says it. */
const TIME_BLURB: Record<TimeFormat, string> = {
  beats: 'the stored beat, as MCP and Codex read it, with its bar.beat beside it',
  barbeat: '4/4 bars counted song-wide, as the ruler numbers them',
  seconds: 'minutes and seconds of the song',
  tc: "the timecode the transport shows (Settings frame rate and the song's TC offset)",
};

/** The FOLLOW chip's titles: view paging, never timecode chasing (FOLLOW is also a TIMECODE word). */
const FOLLOW_ON_TITLE = 'view FOLLOW is on: while playing zoomed in, KEYFRAMES pages along with the playhead — held while you drag, draw, stretch or select, and paused (FOLLOW ‖) once you move the view by hand, until the playhead is back in view or play starts again. The view only — not timecode chasing. Click: off. Remembered on this device.';
const FOLLOW_OFF_TITLE = 'view FOLLOW is off: the view stays where you leave it while playing. Click to page KEYFRAMES along with the playhead when zoomed in — the view only, not timecode chasing. Remembered on this device.';

/** SNAP TO ▾ rows, in menu order. */
const MAGNET_ROWS: { key: keyof KfMagnets; hint: string; title?: string }[] = [
  { key: 'keys', hint: '' },
  { key: 'playhead', hint: ' (paused)', title: "the paused playhead pulls a dragged key, the box's time edges and DRAW's ends — not a double-click: its two presses move the playhead under the pointer" },
  { key: 'section', hint: ' (their downbeat)' },
  { key: 'loop', hint: '' }, { key: 'cues', hint: '' }, { key: 'hits', hint: ' (kick · snare)' },
];


/**
 * The playhead and each lane's meter, handed to the frame loop by ref callbacks made once (one per lane id, kept for the
 * session): an inline `(el) => registerRef(…)` is a new function every render, so React detaches it (null) and attaches
 * the new one — and every registerRef marks every canvas of the app dirty. A stable one is called only when its element
 * mounts, unmounts or is another (a lane's meter giving way to its constant field), as the frame loop needs.
 */
const refPlayhead = (el: HTMLElement | null) => registerRef('ph_kf', el);
const meterRefs = new Map<string, (el: HTMLElement | null) => void>();
function refMeter(id: string): (el: HTMLElement | null) => void {
  let fn = meterRefs.get(id);
  if (!fn) { fn = (el) => registerRef(`kftv_${id}`, el); meterRefs.set(id, fn); }
  return fn;
}

export function KeyframesCaption() {
  useKeyframes((s) => s.rev);
  const ready = useApp((s) => s.ready);
  const scrolls = (kfGeom()?.scrollMax ?? 0) > 0;
  return <>{ready && E.A ? `${E.kfTracks.length} tracks · ${totalBeats()} beats · F = key at playhead · shift-drag = select · right-click = menu · ${scrolls ? 'wheel = scroll rows · ctrl-wheel = zoom' : 'wheel = zoom'}` : ''}</>;
}

export function KeyframesPanel() {
  const rev = useKeyframes((s) => s.rev);
  // the prefs the drawers read, each on its own [0.25.0] — not the prefs' rev: every option clicked in a LOOP… / REPEAT… /
  // STUTTER… / CHASE… body, a FILTER TOLERANCE chip, the RANGE dialog's FILL and each keystroke of the CHASE step store a
  // device habit (kfMoves, kfFitTol) no drawer reads, and each asked for a full frame of every drawer (about 1.8 s on a
  // 200k-key lane) — their ghost asks for the hover layer by itself (the final review)
  const kfLayers = usePrefs((s) => s.kfLayers);
  const kfVisibility = usePrefs((s) => s.editorVisibility.keyframes);
  const uiScale = useUiScale((s) => s.pct / 100);
  const notesRev = useNotes((s) => s.rev);
  const ready = useApp((s) => s.ready);
  const kfSel = useApp((s) => s.kfSel);
  const kfSnap = useApp((s) => s.kfSnap);
  const kfSrc = useApp((s) => s.kfSrc);
  const setKfSel = useApp((s) => s.setKfSel);
  const setKfSrc = useApp((s) => s.setKfSrc);
  const kfGrid = usePrefs((s) => s.kfGrid);
  const kfMagnets = usePrefs((s) => s.kfMagnets);
  const timeFormat = usePrefs((s) => s.timeFormat);
  const kfFollowOn = usePrefs((s) => s.kfFollow);
  /** VIEW ▾ EXPORT COST: the native-key chips on the lanes a LightAct export binds (off: none is mounted at all) */
  const costChips = usePrefs((s) => s.kfCostChips);
  const followPaused = useKfFollowState((s) => s.suspended || s.held);
  const setKfMenu = useApp((s) => s.setKfMenu);
  const selRev = useKfSelection((s) => s.rev);
  const loopA = useTransport((s) => s.loopA);
  const loopB = useTransport((s) => s.loopB);
  const loopOn = useTransport((s) => s.loopOn);
  const canvas = useRef<HTMLCanvasElement>(null);
  /** the hover layer over the lanes (drawKf's setKfHoverCanvas): a hover repaints it alone */
  const hoverLayer = useRef<HTMLCanvasElement>(null);
  const footer = useRef<HTMLDivElement>(null), footerRow = useRef<HTMLDivElement>(null);
  useFooterRow(footer, footerRow);
  // a CURVE LAB shape dragged over the lanes: the lane shows what it would become, a drop writes it (one undo step)
  useKfCurveDropTarget(canvas);
  useKfMoveDropTarget(canvas);
  const selRef = useRef(kfSel);
  selRef.current = kfSel;
  /**
   * a marquee being drawn: where it started, the keys it adds to (ctrl), and the selection there was before it — or the
   * KEYFRAMES range, which its first key lets go of (a range and a key selection never exist together): a cancel gives it back
   */
  const marquee = useRef<{ x0: number; y0: number; additive: boolean; base: KfPoint[]; prev: { multi: KfPoint[]; keySel: typeof kfUi.keySel; range: KfRange | null } } | null>(null);
  /** the LINKed components' keys a drag or a box takes along (parameterGroups.linkedKeysOf), each with the beat it started on */
  const linked = useRef<{ tr: KfTrack; key: KfPoint; b0: number }[]>([]);
  /** the lanes a key drag moves keys on: the grabbed key's, the selection's, the LINKed components' */
  const dragLanes = (d: NonNullable<typeof kfUi.drag>) => new Set<KfTrack>([d.tr, ...(d.group ?? []).map((x) => x.tr), ...linked.current.map((l) => l.tr)]);
  /**
   * a lane's lower edge being dragged (canvas or list): the lane, where the drag started, its row height and weight then;
   * `step` is its undo step once it changed the height (pushGestureStep)
   */
  const resize = useRef<{ tr: KfTrack; y0: number; h0: number; w0: number; pushed: boolean; step?: object | null } | null>(null);
  /**
   * a key press: the undo snapshot waits for a real move (3 px); Alt deletes on release if the key did not move; Shift
   * locks an axis; `delta` is the last move in time that stacked no third key on a beat (the drag holds there); `prev`
   * is the selection the press cleared (a key outside it becomes the selection), kept aside as a marquee's is; `order`
   * is every key's index in its lane at the press, on each lane the drag moves keys on (sortKeepingOrder); `step` is
   * the drag's undo step, taken at its first real move (pushGestureStep); `color` — pressed on a COLOR STRIP — is the
   * color key's own keys: the drag moves in time only, whatever the pointer does up and down
   */
  const press = useRef<{ moved: boolean; alt: boolean; axis: 'x' | 'y' | null; delta: number; prev?: { multi: KfPoint[]; keySel: typeof kfUi.keySel }; order?: KeyOrder; magnets?: MagnetCache; step?: object | null; color?: KfPoint[] } | null>(null);
  /** the transform box being stretched by one of its handles */
  const boxDrag = useRef<{ handle: KfBoxHandle; box: KfBox; g: KfGeom; starts: KeyStart[]; from: KeyBox; px0: number; py0: number; pushed: boolean; changed: boolean; moved: boolean; magnets?: MagnetCache; step?: object | null } | null>(null);
  /**
   * DRAW: a stroke being laid on one lane, re-laid from the lane as it was (`original`, copies) on every move; `lane`
   * is the lane's own key array, which the stroke never touches — a cancel puts it back, selection and all. `raw` is
   * where the pointer went (beats, unsnapped): the stroke's ends take the SNAP TO targets, the points between the grid
   */
  const stroke = useRef<{ tr: KfTrack; lane: KfPoint[]; original: KfPoint[]; pts: [number, number][]; raw: number[]; y0: number; rowH: number; g: KfGeom; pushed: boolean; px0: number; py0: number; magnets?: MagnetCache; step?: object | null } | null>(null);
  /**
   * The view being moved by hand: a middle-button drag (across pans the song, up and down scrolls the rows — the
   * content follows the pointer) or the scroll bar's thumb dragged along the bottom edge. Neither is an edit. `jump`:
   * a press on the bar beside the thumb — the view it pages to (the thumb centred there), taken on the release, or once
   * the pointer drags past the 3 px dead zone from `y0` (then the thumb follows it from there); never at the press, so the
   * two presses of a double-click on the bar page the view once (the second lands on the thumb) and write nothing.
   */
  const pan = useRef<{ kind: 'middle' | 'bar'; x0: number; y0: number; lastY: number; off0: number; w: number; jump: number | null } | null>(null);
  /**
   * The last two left presses on the canvas — when (the event's timeStamp), where (canvas px), whether the scroll bar
   * took them (the bar owns a click sequence it began: clickAgain, kfDown, kfDbl) and whether they were in the section
   * band (a band press a second click after a band press is the band's double-click: the range action, kfDown).
   */
  const clicks = useRef<{ t: number; x: number; y: number; bar: boolean; band: boolean }[]>([]);
  /**
   * Whether a press at (px, py) at `t` (an event's timeStamp) is the scroll bar's again: the last press on the canvas was
   * the bar's, at most a double-click interval before and a few px away (clickAgain), and the view is still zoomed in (a
   * bar to take it) — kfDown takes that press as the thumb's, and the hover says the bar there (hoverAt).
   */
  const barAgain = (g: KfGeom | null, t: number, px: number, py: number): boolean => {
    const last = clicks.current[clicks.current.length - 1];
    return !!g && !!last?.bar && clickAgain(last, t, px, py, CLICK_AGAIN_MS) && !!kfBarThumb(g);
  };
  const kfDraw = useApp((s) => s.kfDraw);
  const setKfDraw = useApp((s) => s.setKfDraw);
  /** a segment being bent: by its handle (the curve follows the pointer) or by Alt-drag (up bulges up) */
  const tangent = useRef<{ tr: KfTrack; i: number; end: 0 | 1; key: KfPoint; starts: { key: KfPoint; mode: string | undefined }[]; g: KfGeom; y0: number; rowH: number; px0: number; py0: number; moved: boolean; step?: object | null } | null>(null);
  const bend = useRef<{ tr: KfTrack; key: KfPoint; next: KfPoint; y0: number; rowH: number; px0: number; py0: number; tau0: number; mode0: string | undefined; via: 'handle' | 'alt'; pushed: boolean; moved: boolean; step?: object | null } | null>(null);
  /**
   * A range being painted — Shift-drag on the section band or the music strip, from the press to the release — with the
   * geometry it maps the pointer through and where the press was (canvas px, and its beat `b0`). The paint itself is
   * kfUi.rangePaint, set AT THE PRESS: a held gesture from the press on, as a key press is (kfGestureHeld — FOLLOW, Z,
   * PgUp / PgDn, the edit keys, redo and a save wait for it), that takes no undo step. It is `pending` while the pointer
   * is inside the 3 px dead zone the key drags use: the press is a CLICK then — nothing is painted or drawn, and a hand
   * that trembles on the first press of a Shift+double-click never makes a small range that the second press would grow
   * in place of the one the user had. Past the zone it is drawn dashed on the hover layer, and its release makes the
   * range (paintEnds); anything else — Ctrl+Z, a lost release, a cancel, the pointer leaving, a song switch — lets it go.
   */
  const paint = useRef<{ g: KfGeom; px0: number; py0: number; b0: number } | null>(null);
  const [sized, setSized] = useState(0);
  /** the BAKE FROM select was last worked with the pointer (a choice then lets go of the focus) — not the keyboard */
  const bakeByPointer = useRef(false);
  /** lanes ticked for GROUP AS (in the order they were ticked: that order is the component order) and for + GROUP */
  const [picked, setPicked] = useState<string[]>([]);
  /**
   * KEYFRAMES groups [0.49.0]: a lane or a group dragged in the list by its dot — the press (to tell a click from a drag)
   * and the row it is over (`g:<id>` a group's header, `l:<id>` a lane), the one lit up as the drop.
   */
  const listDrag = useRef<{ what: { lane: string } | { group: string }; x: number; y: number; moved: boolean; over: string | null } | null>(null);
  const [dropAt, setDropAt] = useState<string | null>(null);
  // Every commit of this panel used to hand the playhead and every lane meter over again, and so repaint every canvas on
  // the next frame — a paused edit, a view change or a lane typed into gave the spectrum, the LYRICS word and LIVE their
  // frame at the paused time that way. The stable refs no longer do it, so a commit asks for that frame itself
  // (useCommitFrame): every one but those where only what no drawer reads changed — the FOLLOW chip's ‖ (held by a gesture
  // or paused by a hand-moved view: flips only while playing, and at a pause, whose frame the transport bar gives), DRAW's
  // pencil (its chip, the inspector and the next hover's pick), the BAKE FROM source, the GROUP AS ticks and VIEW ▾ EXPORT
  // COST (the list's chips — its switch gets its frame from the effect below, as the other drawn prefs do): those get it
  // only when the next tick finds the paused spectrum and LYRICS showing another time than the playhead's (a paused seek,
  // scrub or reset since). A parent's render changes none of these, so it still gives its frame.
  useCommitFrame([rev, kfLayers, kfVisibility, uiScale, notesRev, ready, kfSel, kfSnap, setKfSel, setKfSrc, kfGrid, kfMagnets, timeFormat, kfFollowOn, setKfMenu, selRev, loopA, loopB, loopOn, setKfDraw, sized], [followPaused, kfDraw, kfSrc, picked, costChips]);
  // The export preview's scheduler, for as long as KEYFRAMES is open [0.25.0]: 600 ms after a change the lanes due re-run
  // by themselves in ONE request on the preview worker — those previewed by hand this session, those bound to a CHOICE
  // row (their named blocks stay drawn) and the value-bound ones estimated at 200,000 native keys or more — paused while
  // the song plays or timecode is chased. Their marks reach the lanes through setKfLaneMarksMany, which asks for its own
  // lanes frame: nothing here feeds the canvas.
  useKfPreviewScheduler();

  useEffect(() => {
    const cvEl = canvas.current;
    setKfCanvas(cvEl);
    setKfHoverCanvas(hoverLayer.current);                             // (painted after every frame of the lanes, and alone on a hover)
    if (cvEl) cvEl.style.cursor = 'crosshair';                        // (set here, then per target: grab, ew-resize, …)
    const draw = () => drawKf(cvEl, selRef.current);
    registerDrawer('kf', draw);
    const ro = new ResizeObserver(() => { draw(); setSized((n) => n + 1); });   // the list rows follow the canvas rows
    if (cvEl) ro.observe(cvEl);
    // wheel: zoom around the cursor, shift / horizontal wheel pans
    const wheel = (e: WheelEvent) => {
      const g = kfGeom(cvEl);
      if (!g || !cvEl) return;
      e.preventDefault();
      const r = cvEl.getBoundingClientRect();
      const px = e.clientX - r.left;
      let moved = true;                                               // (a row scroll moves no beat: FOLLOW is not paused by it)
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        E.kfOff += ((e.deltaX || e.deltaY) / (g.w * E.kfZoom)) * totalBeats();
        kfClamp();
      } else if (g.scrollMax > 0 && !e.ctrlKey && !e.metaKey) {
        // the rows outgrew the panel: the wheel scrolls them (ctrl-wheel still zooms), as in SIGNAL NOTES
        kfScrollRows(e.deltaY);
        moved = false;
      } else {
        kfSetZoom(E.kfZoom * Math.pow(1.15, -Math.sign(e.deltaY)), kfX2b(px, g), px);
      }
      if (kfUi.hover) { kfUi.hover = null; kfUi.readout = null; }     // (what was under the pointer moved: the next move says anew)
      refreshKeyframes();                                             // (the view, not the project: nothing to save)
      refreshCurveDrag();                                             // a CURVE LAB drag held still over the lanes re-aims at what is under it now
      refreshMoveDrag();
      if (moved) kfViewChangedByHand();
    };
    cvEl?.addEventListener('wheel', wheel, { passive: false });
    return () => { registerDrawer('kf', null); ro.disconnect(); cvEl?.removeEventListener('wheel', wheel); setKfCanvas(null); setKfHoverCanvas(null); };
  }, []);

  useEffect(() => { markDirty(); }, [kfSel, kfSnap, ready, loopA, loopB, loopOn, kfGrid, kfLayers, kfVisibility, timeFormat, costChips, uiScale]);

  /** The canvas cursor, set only when it changes. */
  const setCursor = (c: string) => { const el = canvas.current; if (el && el.style.cursor !== c) el.style.cursor = c; };
  /** The hover and its readout let go (a press, the pointer leaving): redrawn once when there was one. */
  const clearHover = () => {
    if (!kfUi.hover && !kfUi.readout) return false;
    kfUi.hover = null; kfUi.readout = null;
    return true;
  };
  /** where the pointer last hovered (canvas px): a key that changes under a still pointer is said anew from there */
  const lastHover = useRef<{ px: number; py: number } | null>(null);
  /**
   * The hover says the scroll bar for the click sequence the bar began (barAgain): the timer that says it anew at the
   * end of that interval, and the bar press it runs for. Pending only while the last hover move was in the bar's few px
   * box and interval — a hover said anew under a still pointer (no move, no timeStamp) is the bar's while it is.
   */
  const barHover = useRef<{ timer: ReturnType<typeof setTimeout>; press: object } | null>(null);
  const endBarHover = () => {
    if (!barHover.current) return;
    clearTimeout(barHover.current.timer);
    barHover.current = null;
  };
  useEffect(() => endBarHover, []);
  /**
   * Whether a hover move at `t` (its timeStamp) is in the click sequence the bar began — as kfDown judges a press there
   * (barAgain). In it, the timer is armed once per bar press to say the hover anew just past the interval (clickAgain
   * keeps its end), so a pointer held still is told the real target then; out of it, the timer is let go.
   */
  const barHoverAt = (g: KfGeom | null, t: number, px: number, py: number): boolean => {
    if (!barAgain(g, t, px, py)) { endBarHover(); return false; }
    const last = clicks.current[clicks.current.length - 1];
    if (barHover.current?.press === last) return true;
    endBarHover();
    const timer = setTimeout(() => {
      barHover.current = null;
      const p = lastHover.current, cvEl = canvas.current;
      if (p && cvEl && kfUi.hover) hoverAt(cvEl, p.px, p.py);
    }, last.t + CLICK_AGAIN_MS - t + 1);
    barHover.current = { timer, press: last };
    return true;
  };
  /**
   * What the pointer is over with no gesture under way: the target kfPick finds (the one a press there acts on), its
   * cursor, its readout beside the pointer — the text built anew on every move, so a key changed under a still target
   * (an arrow, 1–5, an undo) is never read as it was. Only the hover layer over the lanes repaints, and only when the
   * target or that text changes, on the next frame (kfHoverChanged) — never the lanes, whose frame costs as much as the
   * keys on screen (1.8 s with a 200k-key GENERATOR lane at FIT), and never every canvas of the app (markDirty).
   * `t` is the move's timeStamp: a hover said anew under a still pointer has none.
   */
  const hoverAt = (cvEl: HTMLCanvasElement, px: number, py: number, t?: number) => {
      if (isScrubbing() || isCurveDragging() || isMoveDragging()) return;
    lastHover.current = { px, py };
    // the scroll bar owns the click sequence it began (kfDown): a press a double-click interval after a click on it and a
    // few px away is its thumb's again, whatever its page brought under the pointer — so the hover there says the bar,
    // with no ghost, ring or readout the press would not keep, and the thumb's ew-resize cursor. Once the interval is over
    // the hover says the real target: at the next move, or — the pointer held still — when the timer says it anew; a move
    // out of the few px box says it at once
    const g = kfGeom(cvEl);
    const bar = t === undefined ? !!barHover.current && !!g && !!kfBarThumb(g) : barHoverAt(g, t, px, py);
    const h = hoverOf(bar ? { kind: 'bar', thumb: true } : kfPick(px, py, cvEl, useApp.getState().kfDraw), px, py, cvEl);
    setCursor(h.cursor);
    // (said in this view: drawKf lets go of a hover once the view is another — dropStaleHover)
    const view = kfHoverView();
    if (sameHover(kfUi.hover, h.hover) && (kfUi.readout?.text ?? null) === h.text) { if (kfUi.hover) kfUi.hover.view = view; return; }
    kfUi.hover = h.hover && { ...h.hover, view };
    kfUi.readout = h.text ? { x: px, y: py, text: h.text } : null;
    kfHoverChanged();
  };
  // the lanes changed under a still pointer (an arrow, 1–5, a paste, the inspector, an undo) or SNAP was switched (G): a
  // hover on show is said anew from where the pointer rests — never left naming a key as it was. A view moved under it
  // with no keyframes revision (a FOLLOW page: the frame loop moves the view and only draws) is not seen here: the frame
  // it draws lets go of the hover said in the old view (drawKf's dropStaleHover), and the next move says it anew.
  useEffect(() => {
    const p = lastHover.current, cvEl = canvas.current;
    if (p && cvEl && kfUi.hover) hoverAt(cvEl, p.px, p.py);
  }, [rev, kfSnap]);

  // ---------- the view by hand: middle-drag and the scroll bar ----------

  const movePan = (px: number, py: number): boolean => {
    const p = pan.current;
    if (!p) return false;
    const tb = totalBeats();
    if (p.kind === 'middle') {
      // grab and move: the song follows the pointer across, the rows follow it up and down
      E.kfOff = p.off0 - ((px - p.x0) / (p.w * E.kfZoom)) * tb;
      const dy = py - p.lastY;
      p.lastY = py;
      if (dy) kfScrollRows(-dy);
    } else {
      if (p.jump !== null) {
        // pressed beside the thumb: a click until the pointer leaves the dead zone, then the thumb jumps under the press
        if (Math.hypot(px - p.x0, py - p.y0) < 3) return true;
        E.kfOff = p.jump; kfClamp();
        p.off0 = E.kfOff; p.jump = null;
      }
      E.kfOff = p.off0 + ((px - p.x0) / Math.max(1, p.w)) * tb;       // the thumb follows the pointer along the bar
    }
    kfClamp();
    refreshKeyframes();
    refreshCurveDrag();
    refreshMoveDrag();
    kfViewChangedByHand();
    return true;
  };
  /**
   * The view let go. A click on the bar beside the thumb — released inside the dead zone, the pointer truly lifted (a
   * cancel or a lost capture pages nothing) — pages there now.
   */
  const endPan = (released: boolean) => {
    const p = pan.current;
    if (!p) return;
    pan.current = null;
    setCursor('crosshair');
    if (p.jump === null || !released) return;
    E.kfOff = p.jump; kfClamp();
    refreshKeyframes();
    refreshCurveDrag();
    refreshMoveDrag();
    kfViewChangedByHand();
  };

  // ---------- a range painted on the ruler ----------

  /**
   * Shift-press on the band or the music strip: the press is held from here on (the pointer captured; kfUi.rangePaint set,
   * `pending`: kfGestureHeld, and FOLLOW waits) — and a paint starts from where it is once the pointer leaves the 3 px
   * dead zone (movePaint). Nothing is painted or drawn before that: a pending paint is not drawn, and says nothing.
   */
  const startPaint = (el: HTMLCanvasElement, pointerId: number, px: number, py: number, g: KfGeom, alt: boolean) => {
    const b0 = kfX2b(px, g);
    paint.current = { g, px0: px, py0: py, b0 };
    kfUi.rangePaint = { b0, b1: b0, free: alt, pending: true };
    try { el.setPointerCapture(pointerId); } catch { /* synthetic */ }
  };
  /**
   * The paint follows the pointer, and its readout says the bars its release makes the range (on the bar with SNAP, off
   * it while Alt is held) — the hover layer alone repaints. Inside the dead zone the press stays a click: the move is
   * taken, nothing is painted. False when no Shift press is held.
   */
  const movePaint = (px: number, py: number, alt: boolean): boolean => {
    const p = paint.current;
    if (!p) return false;
    const rp = kfUi.rangePaint;
    if (!rp) { paint.current = null; return false; }                   // (let go of from outside: a song switch)
    // a 3 px dead zone, as for keys: a Shift press that trembles paints nothing — a Shift+double-click grows the range
    if (rp.pending && Math.hypot(px - p.px0, py - p.py0) < 3) return true;
    const next = { b0: p.b0, b1: kfX2b(px, p.g), free: alt };
    kfUi.rangePaint = next;
    const ends = paintEnds(next);
    const onBar = useApp.getState().kfSnap && !alt;
    kfUi.readout = { x: px, y: py, text: ends ? `range · ${rangeLabelOf({ ...ends, label: '' })} (beats ${beatText(ends.from)}–${beatText(ends.to)})${alt ? ' · off the bar (Alt)' : ''}` : `no range yet — ${onBar ? 'both ends on one bar line (Alt: off the bar)' : 'under 0.02 beat'}` };
    requestKfHoverFrame();
    return true;
  };
  /**
   * The paint ends. Released (a pointerup: `alt` its Alt), its ends go on the bar with SNAP — off it with Alt — and make
   * the 'paint' range, named by its bars (setKfRange repaints the lanes and the hover layer after them); under 0.02 beat
   * it makes none. Anything else — a cancel, a lost release, the pointer leaving — lets it go: no range. Either way the
   * dashed paint goes. A Shift press released still inside its dead zone was a click: no range, no LOG line, and the
   * range there stays as it was (a Shift+double-click's second press grows it). False when no Shift press was held.
   */
  const endPaint = (released: boolean, alt?: boolean): boolean => {
    const rp = kfUi.rangePaint;
    if (!paint.current && !rp) return false;
    paint.current = null;
    kfUi.rangePaint = null;
    if (!rp || rp.pending) return true;                               // (a click: nothing was painted, nothing drawn)
    kfUi.readout = null;
    const free = alt ?? rp.free;
    const ends = released ? paintEnds({ ...rp, free }) : null;
    if (ends && setKfRange({ ...ends, label: '', source: 'paint' })) { logRange(kfUi.range!, null); return true; }
    if (released && !ends && useApp.getState().kfSnap && !free && Math.abs(rp.b1 - rp.b0) >= 0.02) {
      log('info', 'keyframes', 'no range — SNAP put both ends of the paint on one bar line (hold Alt: off the bar)');
    }
    requestKfHoverFrame();
    return true;
  };

  const kfDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    const g = kfGeom(e.currentTarget);
    endBarHover();
    if (clearHover()) kfHoverChanged();                               // a press ends the hover (a gesture draws its own readout)
    // the middle button moves the view (canvas and ruler alike) — never WebView2's autoscroll
    if (e.button === 1) {
      e.preventDefault();
      if (!g) return;
      pan.current = { kind: 'middle', x0: px, y0: py, lastY: py, off0: E.kfOff, w: g.w, jump: null };
      setCursor('grabbing');
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      return;
    }
    // only the left button acts on press: a right-click must not scrub (and seek the rig), drag or delete before its menu opens
    if (e.button !== 0) return;
    // the scroll bar owns the click sequence it began: its first click's release paged the view, so a press a double-click
    // after it and a few px away lands on whatever the page brought there — a key now within reach (KEY_HIT_PX) grabbed,
    // selected and deleted by the double-click, at a beat nobody pointed at. That press is on the bar again: its thumb
    // (under the pointer since the page), so it pages nothing again and grabs no key — a drag from it moves the view
    const last = clicks.current[clicks.current.length - 1];
    const again = barAgain(g, e.timeStamp, px, py);
    const pk: KfPick = again ? { kind: 'bar', thumb: true } : kfPick(px, py, e.currentTarget, useApp.getState().kfDraw);
    const band = pk.kind === 'ruler' && inBand(py);
    clicks.current = [...(last ? [last] : []), { t: e.timeStamp, x: px, y: py, bar: pk.kind === 'bar', band }];
    if (pk.kind === 'tempo') {
      const marker = hitEditorTempoMarker(E.A!, px, py, kfTempoViewport(g!));
      if (marker) openTempoEditor(marker.start);
      return;
    }
    // the ruler — the section band, and the music strip under it (VIEW ▾) — in DRAW too [0.25.0]
    if (pk.kind === 'ruler' && g) {
      // the band's double-click is its SECOND press: the range action (the drawn section under it; Shift grows the
      // range) — and no scrub: the first press already moved the paused playhead there, and never the rig twice
      const at = band ? kfBandAt(px, py, e.currentTarget) : null;
      if (at && last?.band && clickAgain(last, e.timeStamp, px, py, CLICK_AGAIN_MS)) { bandRange(at, e.shiftKey); return; }
      // Shift-drag paints a range from here, on the band or the music strip (Alt: off the bar) — no scrub. With VIEW ▾
      // Section markers off the band starts no range gesture: the Shift press does nothing there, and the hover says why
      if (e.shiftKey && !e.ctrlKey && !e.metaKey && E.A) {
        if (band && !sectionsShown()) { hoverAt(e.currentTarget, px, py); return; }
        startPaint(e.currentTarget, e.pointerId, px, py, g, e.altKey);
        return;
      }
      // the band seeks nothing while the show moves — playing, or timecode locked and chased (PgUp / PgDn move the view):
      // a press meant as the first of a double-click must never jump the show. The hover says so, at the press. FOLLOW
      // armed with no timecode arriving is no chase: the stopped playhead seeks, as it did in 0.24.2
      if (band && showMoving()) { hoverAt(e.currentTarget, px, py); return; }
      scrubStart(e, (x) => E.A ? beatToSeconds(E.A, kfX2b(x, g)) : kfX2b(x, g) * duration() / totalBeats());
      return;
    }
    // the scroll bar along the bottom edge when zoomed in (kfPick: a key sitting on it, value 0 on the last lane 6 px up,
    // still wins the press): its thumb drags; beside it, the view pages there — the thumb centred on the press, on the
    // release or once a drag leaves the dead zone (movePan, endPan), never at the press
    if (pk.kind === 'bar' && g) {
      const thumb = kfBarThumb(g)!;
      const jump = pk.thumb ? null : ((px - thumb.w / 2) / Math.max(1, g.w)) * totalBeats();
      pan.current = { kind: 'bar', x0: px, y0: py, lastY: py, off0: E.kfOff, w: g.w, jump };
      setCursor('grabbing');
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      return;
    }
    // DRAW: a press on a lane lays a stroke on it (the ruler above still scrubs)
    if (pk.kind === 'draw') {
      const hit = pk.hit;
      setKfSel(hit.tr.id);
      const raw = kfX2b(px, hit.g);
      const st: NonNullable<typeof stroke.current> = { tr: hit.tr, lane: hit.tr.keys, original: hit.tr.keys.map((k) => [...k] as KfPoint), pts: [], raw: [raw], y0: hit.y0, rowH: hit.rowH, g: hit.g, pushed: false, px0: px, py0: py };
      // the stroke's first point takes SNAP and the SNAP TO targets (never the lane's own keys, nor its LINKed lanes')
      if (magnetsWanted()) st.magnets = magnetsFor(null, () => magnetScope([], [hit.tr.id], hit.g.w));
      const sp = pointerSnap(raw, hit.g.w, st.magnets ?? null);
      st.pts.push([sp.beat, kfYToValue(py, hit.y0, hit.rowH)]);
      kfUi.snapHint = magnetOf(sp);
      stroke.current = st;
      kfUi.stroke = { trId: hit.tr.id };
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      if (kfUi.snapHint) markDirty();                                 // (the SNAP TO target the stroke starts on, drawn with the lanes)
      return;
    }
    // a handle of the transform box around the selection: its small grab area wins over a key 9 px inside the box edge
    if (pk.kind === 'box') {
      // a TIME stretch (left / right) honours LINK, by the one rule the arrows follow (linkedKeysOf): the other components'
      // keys that come with the selection stretch with it (their values stay; the box stops for them too) — a value
      // stretch is the selection's alone
      const sel = [...kfUi.multi];
      const keys = pk.handle === 'l' || pk.handle === 'r' ? [...sel, ...linkedKeysOf(sel).map((l) => l.key)] : sel;
      boxDrag.current = { handle: pk.handle, box: pk.box, g: pk.g, starts: keyStarts(keys), from: { b0: pk.box.b0, b1: pk.box.b1, v0: pk.box.v0, v1: pk.box.v1 }, px0: px, py0: py, pushed: false, changed: false, moved: false };
      kfUi.boxDrag = pk.handle;
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      markDirty();
      return;
    }
    // a bend handle on the expanded selected lane (a key right there still wins)
    if (pk.kind === 'bend') {
      startBend(pk.tr, pk.i, pk.y0, pk.rowH, px, py, 'handle');
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      return;
    }
    if (pk.kind === 'tangent') {
      const tg = kfGeom(e.currentTarget);
      if (!tg) return;
      tangent.current = { ...pk, starts: tangentEnds(pk.tr, pk.key).map(t => ({ key: t.key, mode: t.key[2] })), g: tg, px0: px, py0: py, moved: false };
      kfUi.tangent = { key: pk.key, end: pk.end };
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      markDirty(); return;
    }
    // a COLOR STRIP [0.65.0]: its parameter is the one selected, on the lane it already has selected when there is one
    if (pk.kind === 'strip' && (pk.key || !(e.shiftKey || e.ctrlKey || e.metaKey))) selectParameter(pk.row.group);
    if (pk.kind === 'strip' && pk.key) { pressColorKey(e, pk.row.group, pk.key, pk, px, py); return; }
    const hit = pk.kind === 'key' || pk.kind === 'segment' || pk.kind === 'lane' ? pk.hit : null;
    // Alt-drag on a segment: bend it (drag up bulges the curve up)
    if (e.altKey && hit && hit.bi < 0 && py >= hit.g.TY) {
      const si = hitSegment(hit.tr.keys, kfX2b(px, hit.g));
      if (si >= 0 && canBend(hit.tr, si)) {
        setKfSel(hit.tr.id);
        startBend(hit.tr, si, hit.y0, hit.rowH, px, py, 'alt');
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
        return;
      }
      if (si >= 0) { log('info', 'keyframes', keyMode(hit.tr.keys[si], hit.tr) === 'stepped' ? 'a STEPPED segment holds, then jumps — it has no curve to bend (right-click it for its interpolation)' : 'a flat segment has nothing to bend'); return; }
    }
    const mod = e.shiftKey || e.ctrlKey || e.metaKey;
    if (hit && hit.bi >= 0 && mod) {
      // ctrl / shift-click on a key: toggle it in the multi-selection
      const key = hit.tr.keys[hit.bi];
      if (kfUi.multi.has(key)) kfUi.multi.delete(key); else kfUi.multi.add(key);
      kfUi.keySel = null;
      setKfSel(hit.tr.id);
      kfSelectionChanged();
      return;
    }
    if (mod && g && py >= g.TY && (!hit || hit.bi < 0)) {
      // shift-drag on empty space: marquee across every track (ctrl adds to the selection) — the selection before it is
      // kept aside first, so a cancel (an undo mid-gesture) gives back exactly what the press cleared
      const additive = e.ctrlKey || e.metaKey;
      marquee.current = { x0: px, y0: py, additive, base: additive ? [...kfUi.multi] : [], prev: { multi: [...kfUi.multi], keySel: keySelResolved() ? kfUi.keySel : null, range: kfUi.range } };
      if (!additive) kfUi.multi = new Set();
      kfUi.keySel = null;
      kfUi.marquee = { x0: px, y0: py, x1: px, y1: py };
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      markDirty();
      return;
    }
    if (pk.kind === 'strip' && (kfUi.keySel || kfUi.multi.size)) { kfUi.keySel = null; kfUi.multi = new Set(); kfSelectionChanged(); }
    if (!hit || (hit.bi < 0 && py < hit.g.TY)) { if (g) scrubStart(e, (x) => E.A ? beatToSeconds(E.A, kfX2b(x, g)) : kfX2b(x, g) * duration() / totalBeats()); return; }
    setKfSel(hit.tr.id);
    if (hit.bi >= 0) {
      const key = hit.tr.keys[hit.bi];
      // a key outside the selection becomes the selection — the one it replaces (a multi-selection, or one selected key)
      // is kept aside first, so a cancel (an undo mid-drag) gives it back with the key; a press that stays a click keeps
      // what it made
      const had = keySelResolved();
      const replaces = kfUi.multi.size ? !kfUi.multi.has(key) : !!had && had.key !== key;
      const prev = replaces ? { multi: [...kfUi.multi], keySel: keySelResolved() ? kfUi.keySel : null } : undefined;
      if (prev) kfUi.multi = new Set();
      kfUi.keySel = { trId: hit.tr.id, i: hit.bi, key };
      kfSelectionChanged();
      setCursor('grabbing');
      // (no undo snapshot yet: a press that does not move is a selection, not an edit — kfMove takes it on the first real move)
      press.current = { moved: false, alt: e.altKey, axis: null, delta: 0, prev };
      // dragging a selected key moves the whole selection (dragGroup: one pass over the lanes, its span measured once)
      const { group, span } = kfUi.multi.has(key) ? dragGroup(kfUi.multi) : { group: null, span: null };
      // LINK on the parameter: the other components' keys that come with the keys that move travel with them in time
      // (their values stay) — for one key and for a whole selection alike, by the rule the arrows follow (linkedKeysOf):
      // a vector is never parted
      linked.current = linkedKeysOf(group ? group.map((x) => x.key) : [key]).map((l) => ({ ...l, b0: l.key[0] }));
      kfUi.drag = { tr: hit.tr, key, y0: hit.y0, rowH: hit.rowH, g: hit.g, group, span, b0: key[0], v0: key[1], px0: px, py0: py };
      // the order of every lane the drag moves keys on, as it is now: a key back on its beat goes back to its place in it
      press.current.order = keyOrder(dragLanes(kfUi.drag));
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
    } else {
      if (kfUi.keySel || kfUi.multi.size) { kfUi.keySel = null; kfUi.multi = new Set(); kfSelectionChanged(); }
      scrubStart(e, (x) => E.A ? beatToSeconds(E.A, kfX2b(x, hit.g)) : kfX2b(x, hit.g) * duration() / totalBeats());
    }
    markDirty();
  };

  /** Select a parameter — its first lane, unless one of its lanes is the selected one. */
  const selectParameter = (g: ParameterGroup) => {
    const cur = useApp.getState().kfSel;
    if (!g.components.some((c) => c.scalarTrackId === cur)) setKfSel(g.components[0].scalarTrackId);
  };
  /**
   * A press on a color key [0.65.0]: Shift / Ctrl toggles it in the selection; else its keys become the selection (kept
   * aside first, as a key's press does) unless they are in it, and a drag moves everything selected — in time only.
   */
  const pressColorKey = (e: ReactPointerEvent<HTMLCanvasElement>, group: ParameterGroup, color: ColorKey, pk: KfPick & { kind: 'strip' }, px: number, py: number) => {
    const keys = keysOfColors([color]);
    const all = keys.every((k) => kfUi.multi.has(k));
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      for (const k of keys) if (all) kfUi.multi.delete(k); else kfUi.multi.add(k);
      kfUi.keySel = null;
      kfSelectionChanged();
      return;
    }
    const prev = all ? undefined : { multi: [...kfUi.multi], keySel: keySelResolved() ? kfUi.keySel : null };
    if (prev) { kfUi.multi = new Set(keys); kfUi.keySel = null; kfSelectionChanged(); }
    setCursor('grabbing');
    press.current = { moved: false, alt: e.altKey, axis: null, delta: 0, prev, color: keys };
    const { group: moving, span } = dragGroup(kfUi.multi);
    linked.current = linkedKeysOf(kfUi.multi).map((l) => ({ ...l, b0: l.key[0] }));
    const key = keys[0], tr = colorLanes(group).find((t) => t.keys.includes(key))!;
    kfUi.drag = { tr, key, y0: pk.row.top, rowH: pk.row.h, g: pk.g, group: moving, span, b0: key[0], v0: key[1], px0: px, py0: py };
    press.current.order = keyOrder(dragLanes(kfUi.drag));
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
    markDirty();
  };

  const startBend = (tr: KfTrack, i: number, y0: number, rowH: number, px0: number, py0: number, via: 'handle' | 'alt') => {
    const key = tr.keys[i];
    const tau0 = segmentTau(key, tr);
    bend.current = { tr, key, next: tr.keys[i + 1], y0, rowH, px0, py0, tau0: tau0 ?? 0, mode0: key[2], via, pushed: false, moved: false };
    kfUi.bend = { key };
    markDirty();
  };
  const moveBend = (px: number, py: number) => {
    const b = bend.current;
    if (!b) return false;
    // a 3 px dead zone, as for keys: a press that trembles bends nothing (a SMOOTH segment would become a straight line)
    if (!b.moved) {
      if (Math.hypot(px - b.px0, py - b.py0) < 3) return true;
      b.moved = true;
      if (segmentTau(b.key, b.tr) == null) log('info', 'keyframes', keyMode(b.key, b.tr) === 'smooth' ? 'a SMOOTH segment is an S, not a bend — bending it starts from a straight line' : 'a custom EASE starts from a straight line when bent — the pad keeps both slopes editable');
    }
    const [, v0] = b.key; const [, v1] = b.next;
    let tau: number;
    if (b.via === 'handle') {
      // the curve's middle moves with the pointer from where it was: the bend that puts it through that value, exactly
      const p0 = 0.5 + 0.375 * b.tau0;
      const dv = -(py - b.py0) / Math.max(1, b.rowH - 12);
      tau = bendThrough(0.5, p0 + dv / (v1 - v0));
    } else {
      // Alt-drag: half a row up bulges the curve a whole bend up, whichever way the segment runs
      const bulge = (-(py - b.py0) / Math.max(1, b.rowH - 12)) * 2;
      tau = Math.max(-1, Math.min(1, b.tau0 + bulge * Math.sign(v1 - v0)));
    }
    const mode = bendMode(tau);
    kfUi.readout = { x: px, y: py, text: bendText(mode) };
    if ((b.key[2] || '') === mode) { markDirty(); return true; }
    if (!b.pushed) { b.step = pushGestureStep(`bend · ${laneName(b.tr)}`); b.pushed = true; }
    b.key[2] = mode;
    refreshKeyframes();
    return true;
  };
  const endBend = () => {
    const b = bend.current;
    if (!b) return;
    bend.current = null; kfUi.bend = null; kfUi.readout = null;
    if (b.pushed && b.key[2] !== b.mode0) { bumpKeyframes(); log('info', 'keyframes', `${b.tr.name.trim() || 'lane'}: segment ${easeLabel(b.key[2] ?? 'linear').toLowerCase()}`); }
    else { if (b.pushed) { b.key[2] = b.mode0 as string; if (b.mode0 === undefined) b.key.length = 2; giveBackStep(b.step); } markDirty(); }   // dragged back to where it was: not an edit
  };

  const moveTangent = (px: number, py: number, alt: boolean) => {
    const t = tangent.current;
    if (!t) return false;
    if (!t.moved && Math.hypot(px - t.px0, py - t.py0) < 3) return true;
    t.moved = true;
    const a = t.tr.keys[t.i], b = t.tr.keys[t.i + 1];
    const kx = kfB2x(t.key[0], t.g), ky = t.y0 + 6 + (1 - t.key[1]) * (t.rowH - 12);
    const dx = px - kx, dy = py - ky;
    if (dx * (t.end === 0 ? 1 : -1) <= 0) return true;
    const cx = kfB2x(b[0], t.g) - kfB2x(a[0], t.g), cy = -(b[1] - a[1]) * (t.rowH - 12);
    const slope = Math.max(0, Math.min(3, dy * cx / (dx * cy)));
    if (!Number.isFinite(slope)) return true;
    const modes = new Map<KfPoint, string | undefined>();
    const home = Math.hypot(px - t.px0, py - t.py0) < 0.75;
    if (home) for (const start of t.starts) modes.set(start.key, start.mode);
    else {
      const physical = slope * (b[1] - a[1]) / (b[0] - a[0]);
      for (const end of tangentEnds(t.tr, t.key)) {
        if (alt && end.end !== t.end) continue;
        const q = t.tr.keys[end.i + 1], pair = slopesOfMode(end.key[2], t.tr.smooth)!;
        pair[end.end] = end.end === t.end ? slope : Math.max(0, Math.min(3, physical * (q[0] - end.key[0]) / (q[1] - end.key[1])));
        modes.set(end.key, easeMode(Math.round(pair[0] * 1000) / 1000, Math.round(pair[1] * 1000) / 1000));
      }
    }
    if ([...modes].some(([key, mode]) => key[2] !== mode)) {
      if (t.step === undefined) t.step = pushGestureStep(`ease · ${laneName(t.tr)}`);
      for (const [key, mode] of modes) { if (mode === undefined) key.length = 2; else key[2] = mode; }
      refreshKeyframes();
    } else markDirty();
    kfUi.readout = { x: px, y: py, text: tangentText(t.tr, t.key) + (alt ? ' · pair broken' : '') };
    return true;
  };
  const endTangent = () => {
    const t = tangent.current;
    if (!t) return;
    tangent.current = null; kfUi.tangent = null; kfUi.readout = null;
    if (t.starts.some(s => s.key[2] !== s.mode)) { bumpKeyframes(); log('info', 'keyframes', `${laneName(t.tr)}: ${tangentText(t.tr, t.key)} at ${readTime(t.key[0])}`); }
    else { giveBackStep(t.step); markDirty(); }
  };

  const moveStroke = (px: number, py: number) => {
    const st = stroke.current;
    if (!st) return false;
    if (!st.pushed && Math.hypot(px - st.px0, py - st.py0) < 3) return true;   // a click (or a tremble) draws nothing
    const snap = useApp.getState().kfSnap;
    const div = kfGridDiv();
    const tb = totalBeats();
    // with SNAP the pencil's points sit on the GRID's lines: the point laid last is a middle point now (the grid alone),
    // and the new last point — the stroke's end for now — takes the SNAP TO targets too, as its first point did
    const n = st.pts.length;
    if (n >= 2) st.pts[n - 1][0] = snap ? snapToGrid(E.A, st.raw[n - 1], div, tb) : onKeyGrid(st.raw[n - 1], tb);
    const raw = kfX2b(px, st.g);
    if (magnetsWanted()) st.magnets = magnetsFor(st.magnets, () => magnetScope([], [st.tr.id], st.g.w));
    const sp = pointerSnap(raw, st.g.w, magnetsWanted() ? st.magnets ?? null : null);
    const value = kfYToValue(py, st.y0, st.rowH);
    st.pts.push([sp.beat, value]);
    st.raw.push(raw);
    kfUi.snapHint = magnetOf(sp);
    kfUi.readout = { x: px, y: py, text: `${readTime(sp.beat)} · ${value.toFixed(3)}` };
    if (st.pts.length < 2 || Math.abs(st.pts[st.pts.length - 1][0] - st.pts[0][0]) < 1e-6 && st.pts.length < 4) { markDirty(); return true; }
    // the pencil lays a key on every GRID line with SNAP, else about every 4 px (never finer than 1/16 beat)
    const pxPerBeat = (st.g.w * E.kfZoom) / Math.max(1, tb);
    const step = snap ? div : Math.max(1 / 16, 4 / Math.max(1e-6, pxPerBeat));
    if (!st.pushed) { st.step = pushGestureStep(`draw · ${laneName(st.tr)}`); st.pushed = true; }
    const A = E.A;
    const grid = snap && A ? (lo: number, hi: number) => tempoGridLines(A, Math.floor(lo), Math.ceil(hi), div).map((l) => l.beat) : undefined;
    st.tr.keys = strokeKeys(st.original, st.pts, step, grid);
    refreshKeyframes();
    return true;
  };
  const endStroke = () => {
    const st = stroke.current;
    if (!st) return;
    stroke.current = null; kfUi.stroke = null; kfUi.snapHint = null; kfUi.readout = null;
    if (!st.pushed) { markDirty(); return; }                        // a click without a stroke draws nothing
    const lo = Math.min(...st.pts.map((p) => p[0])), hi = Math.max(...st.pts.map((p) => p[0]));
    const drawn = st.tr.keys.filter((k) => k[0] >= lo - 1e-9 && k[0] <= hi + 1e-9);
    bumpKeyframes();
    selectKeys(drawn);
    log('info', 'keyframes', `drew ${drawn.length} key${drawn.length === 1 ? '' : 's'} on ${st.tr.name.trim() || 'the lane'} · they are selected: stretch them with the box, right-click for more`);
  };
  const moveBox = (px: number, py: number, alt: boolean) => {
    const bd = boxDrag.current;
    if (!bd) return false;
    if (!bd.moved) { if (Math.hypot(px - bd.px0, py - bd.py0) < 3) return true; bd.moved = true; }   // a tremble does not snap the edge
    const f = bd.from;
    const tb = totalBeats();
    if (!bd.pushed) { bd.step = pushGestureStep(`stretch ${plural(bd.starts.length, 'key')}`); bd.pushed = true; }
    // the edge follows the pointer by how far it moved (the handle sits a little outside the keys)
    if (bd.handle === 'l' || bd.handle === 'r') {
      const dB = kfX2b(px, bd.g) - kfX2b(bd.px0, bd.g);
      const raw = (bd.handle === 'l' ? f.b0 : f.b1) + dB;
      const boxTo = (edge: number): KeyBox => {
        const to: KeyBox = { ...f };
        if (alt) { const c = (f.b0 + f.b1) / 2; const half = Math.max(1e-3, Math.abs(edge - c)); to.b0 = c - half; to.b1 = c + half; }   // Alt: about the centre
        else if (bd.handle === 'l') to.b0 = Math.min(edge, f.b1 - 1e-3); else to.b1 = Math.max(edge, f.b0 + 1e-3);
        return to;
      };
      // the edge takes SNAP and the SNAP TO targets — never the stretched keys (the selection and its LINKed keys) nor
      // their lanes; a target the box refuses (it would reorder a lane or stack two keys) falls back to the grid line
      if (magnetsWanted() && !alt) bd.magnets = magnetsFor(bd.magnets, () => { const moving = new Set(bd.starts.map((s) => s.key)); return magnetScope(moving, lanesHolding(moving), bd.g.w); });
      const sp = pointerSnap(raw, bd.g.w, magnetsWanted() && !alt ? bd.magnets ?? null : null, alt);
      let to = boxTo(sp.beat);
      let ok = transformKeys(E.kfTracks, bd.starts, f, to, tb);
      kfUi.snapHint = ok ? magnetOf(sp) : null;
      if (!ok && magnetOf(sp)) { to = boxTo(pointerSnap(raw, bd.g.w, null, alt).beat); ok = transformKeys(E.kfTracks, bd.starts, f, to, tb); }
      if (ok) { bd.changed = true; kfUi.readout = { x: px, y: py, text: `${readTime(to.b0)} – ${readTime(to.b1)}` }; refreshKeyframes(); }
      return true;
    }
    const to: KeyBox = { ...f };
    if (bd.box.lane) {
      const dV = -(py - bd.py0) / Math.max(1, bd.box.lane.h - 12);      // (unclamped: the pointer may leave the row)
      const edge = Math.max(0, Math.min(1, (bd.handle === 't' ? f.v1 : f.v0) + dV));
      if (alt) { const c = (f.v0 + f.v1) / 2; const half = Math.abs(edge - c); to.v0 = Math.max(0, c - half); to.v1 = Math.min(1, c + half); }
      else if (bd.handle === 't') to.v1 = Math.max(edge, f.v0); else to.v0 = Math.min(edge, f.v1);
    }
    if (transformKeys(E.kfTracks, bd.starts, f, to, tb)) { bd.changed = true; kfUi.readout = { x: px, y: py, text: `${to.v0.toFixed(3)} – ${to.v1.toFixed(3)}` }; refreshKeyframes(); }
    return true;
  };
  const endBox = () => {
    const bd = boxDrag.current;
    if (!bd) return;
    boxDrag.current = null; kfUi.boxDrag = null; kfUi.snapHint = null; kfUi.readout = null;
    if (bd.changed && bd.starts.some((s) => s.key[0] !== s.b || s.key[1] !== s.v)) { bumpKeyframes(); log('info', 'keyframes', `${bd.starts.length} keys stretched`); }
    else { if (bd.pushed) giveBackStep(bd.step); markDirty(); }
  };

  const startResize = (tr: KfTrack, clientY: number, h: number) => {
    // the undo snapshot waits for the first real change: a click on the grip is not an edit. Held from the press
    // (kfUi.resize: kfGestureHeld) — a key pressed under it would push its step over the resize's, and the resize let go
    // where it began (or Ctrl+Z mid-resize) gives back only its own step, leaving the key's edit stepless under it
    resize.current = { tr, y0: clientY, h0: h, w0: kfLaneWeight(tr), pushed: false };
    kfUi.resize = { trId: tr.id };
  };
  const moveResize = (clientY: number) => {
    const rs = resize.current;
    if (!rs) return false;
    const h = Math.max(KF_MIN_LANE_PX, rs.h0 + (clientY - rs.y0));
    // the weight that puts this lane's lower edge under the pointer, the other rows giving way as they do
    const g = kfGeom();
    const w = g ? kfWeightForHeight(kfRows(), rs.tr.id, h, g.h - g.TY) : (rs.w0 * h) / Math.max(1, rs.h0);
    if (Math.abs(w - kfLaneWeight(rs.tr)) < 0.005) return true;
    if (!rs.pushed) { rs.step = pushGestureStep(`height · ${laneName(rs.tr)}`); rs.pushed = true; }
    setTrackHeight(rs.tr, w);
    return true;
  };
  const endResize = () => {
    const rs = resize.current;
    if (!rs) return;
    resize.current = null; kfUi.resize = null;
    if (!rs.pushed) return;
    if (Math.abs(kfLaneWeight(rs.tr) - rs.w0) < 0.005) { giveBackStep(rs.step); refreshKeyframes(); } else bumpKeyframes();
  };

  /**
   * Every gesture under way, taken back as if it never happened — the active song is about to change
   * (a set-list advance, FOLLOW: drawKf's song listener calls this BEFORE the lanes are swapped), or an
   * undo arrives in the middle of one (drawKf's cancelKfGestures): a held pointer must never go on
   * editing lanes unseen. The keys go back where they were — the very keys, so a selection on them holds —
   * the gesture's own undo snapshot (when it took one) is given back — that very step, and only while it is
   * on top (giveBackStep: a step another action pushed over it while the pointer was held is that action's,
   * and stays; the gesture's own step stays under it, and a save since it was taken leaves the project
   * unsaved) — the selection a marquee — or the press of a dragged key outside it — cleared comes back,
   * and the press is let go. Returns whether something the
   * user did was taken back: a key or a selection dragged somewhere, a box stretch, a bend or a stroke that
   * wrote, a lane resized, a marquee or a drag that changed the selection, a range being painted (let go — it takes no
   * step, so the undo was this, and it says so). An undo mid-gesture treats true as
   * "the undo was this" — so a gesture that changed nothing (a press still in its dead zone, a Shift press on the
   * ruler that painted nothing yet, a stroke that laid nothing yet, an Alt-drag, a drag held back where it started
   * that cleared no selection) is let go all the same, and that is false. `note.said` is set when this wrote its own
   * LOG line (the range paint's), so the undo that called it (editUndo, through cancelKfGestures) adds no other.
   */
  const abortGestures = (note?: KfCancelNote): boolean => {
    let changed = false, restored = false;
    /** the steps the gestures under way took (pushGestureStep) — each given back only while it is on top */
    const own: (object | null | undefined)[] = [];
    // the color picker held [0.65.0]: an undo takes its color, or its take, back — anything else lets go of it and keeps it
    if (note) changed = cancelColor(); else releaseColor();
    // a range being painted takes no step and makes no range until its release: let go, it is what the undo was — true,
    // so Ctrl+Z pops nothing older. A Shift press still inside its dead zone (pending) painted nothing: let go all the
    // same, with no line (false — the undo goes on to the step before, as under a key pressed and not yet dragged). The
    // undo line is written only for an undo (editUndo hands its note): a song switch lets the paint go silently — it
    // undid nothing, and the LOG said it had (the final review)
    const rp = kfUi.rangePaint;
    const painting = !!rp && !rp.pending;
    if (paint.current || rp) { paint.current = null; kfUi.rangePaint = null; }
    if (painting) {
      changed = true;
      if (note) { log('info', 'keyframes', 'undo · the range paint was let go — nothing older'); note.said = true; }
    }
    const st = stroke.current;
    // a stroke re-lays the lane from copies and never touches the keys it had: a stroke that wrote gives them back
    // (the selection on them holds); one that never wrote leaves the lane alone
    if (st?.pushed) { st.tr.keys = st.lane; changed = restored = true; own.push(st.step); }
    const bd = boxDrag.current;
    if (bd?.pushed) {
      changed ||= bd.changed && bd.starts.some((s) => s.key[0] !== s.b || s.key[1] !== s.v);
      for (const s of bd.starts) { s.key[0] = s.b; s.key[1] = s.v; }
      for (const t of E.kfTracks) t.keys.sort((a, c) => a[0] - c[0]);
      restored = true; own.push(bd.step);
    }
    const b = bend.current;
    if (b?.pushed) {
      changed ||= b.key[2] !== b.mode0;
      if (b.mode0 === undefined) b.key.length = 2; else b.key[2] = b.mode0;
      restored = true; own.push(b.step);
    }
    const tg = tangent.current;
    if (tg && tg.step !== undefined) {
      changed ||= tg.starts.some(s => s.key[2] !== s.mode);
      for (const start of tg.starts) { if (start.mode === undefined) start.key.length = 2; else start.key[2] = start.mode; }
      restored = true; own.push(tg.step);
    }
    const d = kfUi.drag, pr = press.current;
    if (d && pr?.moved && !pr.alt) {                                  // (an Alt-drag moves nothing and took no snapshot)
      const moved = (d.group ? d.group.some((x) => x.key[0] !== x.b0 || x.key[1] !== x.v0) : d.key[0] !== d.b0 || d.key[1] !== d.v0) || linked.current.some((l) => l.key[0] !== l.b0);
      changed ||= moved;
      if (d.group) for (const x of d.group) { x.key[0] = x.b0; x.key[1] = x.v0; }
      else { d.key[0] = d.b0; d.key[1] = d.v0; }
      for (const l of linked.current) l.key[0] = l.b0;                // the LINKed components' keys, a selection's too
      // every lane in the very order it had at the press — a stable re-sort kept two keys back on one beat in their
      // mid-drag order: the leaving key of a cut dragged past its partner came back as the arriving one
      sortKeepingOrder(dragLanes(d), pr.order);
      restored = true; own.push(pr.step);
      if (pr.prev) {
        // the selection the press cleared comes back with the key (as a marquee's does) — a change of its own, so a key
        // dragged away and back still has something to take back
        const was = new Set(pr.prev.multi);
        changed ||= kfUi.multi.size !== was.size || [...kfUi.multi].some((k) => !was.has(k)) || kfUi.keySel !== pr.prev.keySel;
        kfUi.multi = was; kfUi.keySel = pr.prev.keySel;
      }
    }
    const rs = resize.current;
    if (rs?.pushed) {
      changed ||= Math.abs(kfLaneWeight(rs.tr) - rs.w0) >= 0.005;
      if (rs.w0 === 1) delete rs.tr.h; else rs.tr.h = rs.w0;
      restored = true; own.push(rs.step);
    }
    const mq = marquee.current;
    if (mq) {
      // the selection there was before the press (a new marquee cleared it, an additive one grew from it) — or the range
      // its first key let go of
      const was = new Set(mq.prev.multi);
      changed ||= kfUi.multi.size !== was.size || [...kfUi.multi].some((k) => !was.has(k)) || kfUi.keySel !== mq.prev.keySel;
      kfUi.multi = was; kfUi.keySel = mq.prev.keySel;
      if (mq.prev.range && !was.size && !mq.prev.keySel && kfUi.range !== mq.prev.range) { kfUi.range = mq.prev.range; changed = true; }
      restored = true;
    }
    // (one gesture at a time takes a step; were there two, the later one's is on top: it goes first, then the other.
    // One that stays under another action's step is marked unsaved by giveBackStep when a save wrote it since — the
    // same test the give-back makes, so a pass that marks one the next pass gives back marks nothing it would not)
    let gave = true;
    while (gave) gave = own.some((s) => giveBackStep(s));
    // a view being moved by hand (a middle-drag, the scroll bar) is let go — it wrote nothing, so it is no change (a
    // click beside the thumb not yet released pages nothing): an undo pressed mid-pan still undoes
    const pn = pan.current;
    const held = !!(st || bd || b || tg || d || rs || mq || pn);
    stroke.current = null; boxDrag.current = null; bend.current = null; tangent.current = null; resize.current = null; press.current = null; marquee.current = null; pan.current = null;
    linked.current = [];
    kfUi.stroke = null; kfUi.boxDrag = null; kfUi.bend = null; kfUi.tangent = null; kfUi.drag = null; kfUi.marquee = null; kfUi.resize = null;
    const hovered = !!(kfUi.hover || kfUi.readout);
    kfUi.snapHint = null; kfUi.readout = null; kfUi.hover = null;
    if (held || painting) setCursor('crosshair');
    // the selection names only keys the lanes hold now (drawn, and redrawn: the hot handle, the marquee's rectangle go)
    if (restored) { refreshKeyframes(); pruneKfSelection(); } else if (held) markDirty();
    else if (hovered || painting) kfHoverChanged();                   // (nothing else under way: the hover layer lets go alone — the dashed paint too)
    return changed;
  };
  // (registered once, through a ref: every render makes a new closure, and the unmount must find the very one it set)
  const abortRef = useRef(abortGestures);
  abortRef.current = abortGestures;
  const upRef = useRef<() => void>(() => undefined);
  const resizeEndRef = useRef(endResize);
  resizeEndRef.current = endResize;
  useEffect(() => {
    const abort = (note?: KfCancelNote) => abortRef.current(note);
    kfUi.abortGestures = abort;
    // a release the WebView never delivered (Alt-Tab with the button held, a native dialog): the window losing focus ends
    // it — a lane resize too (held, it keeps the edit keys waiting: a release never delivered must not keep them so)
    const blur = () => { upRef.current(); resizeEndRef.current(); };
    window.addEventListener('blur', blur);
    // view FOLLOW never turns the page under a hand at work here: a key pressed (before or past its dead zone), a lane
    // being resized, a box stretch, a bend, a stroke, a marquee, the view held by a middle-drag or the scroll bar, a
    // CURVE LAB shape being dragged — each maps the pointer through the live view, and a page flip would move it
    const hold = () => !!(press.current || resize.current || boxDrag.current || bend.current || tangent.current || stroke.current || marquee.current || pan.current || paint.current || isCurveDragging() || isMoveDragging());
    setFollowHold(hold);
    // (a panel unmounted with its grip held lets the resize go: kfUi.resize would keep the keys waiting for a release
    // no grip is left to receive)
    return () => { window.removeEventListener('blur', blur); resizeEndRef.current(); if (kfUi.abortGestures === abort) kfUi.abortGestures = null; setFollowHold(null); };
  }, []);

  const kfMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    // a move with no button held while a gesture is under way: its release was lost — end it here
    const pt = (e.nativeEvent as PointerEvent).pointerType;
    if (pt && e.buttons === 0 && (tangent.current || bend.current || stroke.current || boxDrag.current || kfUi.drag || marquee.current || pan.current || paint.current)) { kfUp(); return; }
    if (movePaint(px, py, e.altKey)) return;
    if (movePan(px, py)) return;
    if (moveBend(px, py)) return;
    if (moveTangent(px, py, e.altKey)) return;
    if (moveStroke(px, py)) return;
    if (moveBox(px, py, e.altKey)) return;
    const mq = marquee.current;
    if (mq) {
      const g = kfGeom(e.currentTarget);
      if (!g) return;
      kfUi.marquee = { x0: mq.x0, y0: mq.y0, x1: px, y1: py };
      kfUi.multi = new Set([...mq.base, ...keysInRect(mq.x0, mq.y0, px, py, g)]);
      // its first key lets go of the range (a range and a key selection never exist together): said once, then not again
      if (kfUi.range && kfUi.multi.size) kfSelectionChanged();
      markDirty();
      return;
    }
    const d = kfUi.drag;
    // (a mouse or a pen hovers; a touch only moves while it presses)
    if (!d) { if (!e.buttons && (pt === 'mouse' || pt === 'pen')) hoverAt(e.currentTarget, px, py, e.timeStamp); return; }
    const pr = press.current;
    const moving = () => [...(d.group ?? [{ tr: d.tr, key: d.key, b0: d.b0 }]), ...linked.current];
    const n = (d.group?.length ?? 1) + linked.current.length;
    if (pr && !pr.moved) {
      // a 3 px dead zone: a click, or a hand that trembles, is not a move — then ONE undo snapshot for the whole drag
      if (Math.hypot(px - d.px0, py - d.py0) < 3) return;
      pr.moved = true;
      if (pr.alt) return;                                             // Alt on a key is delete-on-release; moving cancels it
      const own = pr.color && ownerOfTrack(d.tr.id)?.group;
      pr.step = pushGestureStep(own ? `drag color key${n > pr.color!.length ? 's' : ''} · ${own.label || 'color'}` : `drag ${plural(n, 'key')} · ${laneName(d.tr)}`);
    }
    if (pr?.alt) return;
    // Shift held: the drag stays on the axis it started along
    let mx = px, my = py;
    if (pr?.color) my = d.py0;                                        // (a color key moves in time; its color is the picker's)
    else if (pr && e.shiftKey) {
      pr.axis ??= Math.abs(px - d.px0) >= Math.abs(py - d.py0) ? 'x' : 'y';
      if (pr.axis === 'x') my = d.py0; else mx = d.px0;
    } else if (pr) pr.axis = null;
    const tb = totalBeats();
    const dB = ((mx - d.px0) / (d.g.w * E.kfZoom)) * tb;
    const raw = d.b0 + dB;
    // Snap the grabbed key (Alt held once the drag is under way: no snap) — to the GRID line, or a ticked SNAP TO target
    // within 8 px when it is nearer (never a moving key, nor a key of the lanes they move on or LINKed to them: the
    // targets are gathered at the first real move and again when the view moves) — then translate the selection intact
    // across tempo boundaries.
    const wanted = magnetsWanted() && !e.altKey;
    if (wanted && pr) pr.magnets = magnetsFor(pr.magnets, () => magnetScope(moving().map((m) => m.key), [...dragLanes(d)].map((t) => t.id), d.g.w));
    const sp = pointerSnap(raw, d.g.w, wanted ? pr?.magnets ?? null : null, e.altKey);
    // (a selection moves as one block, kept in the song: its first and last start beat, measured at the press)
    const deltaOf = (beat: number) => {
      const dl = beat - d.b0;
      return d.span ? Math.max(-d.span.min, Math.min(tb - d.span.max, dl)) : dl;
    };
    // at most two keys on one beat: a move in time that would stack a third — the grabbed key, the selection or a LINKed
    // component's key landing on a cut, a cut landing on a key — holds at the last one that did not (the box's rule); a
    // SNAP TO target that would stack one is refused like any other place, and the grid line is tried instead
    const takes = (dl: number) => !pr || dl === pr.delta || !stacksThird(moving(), dl);
    const magnet = magnetOf(sp);
    let placedDelta = deltaOf(sp.beat);
    let hint = magnet && placedDelta === sp.beat - d.b0 ? magnet : null;
    if (!takes(placedDelta)) {
      hint = null;
      const grid = magnet ? deltaOf(pointerSnap(raw, d.g.w, null, e.altKey).beat) : NaN;
      placedDelta = magnet && takes(grid) ? grid : pr!.delta;
    }
    if (pr) pr.delta = placedDelta;
    kfUi.snapHint = hint;
    const dV = -(my - d.py0) / Math.max(1, d.rowH - 12);
    const place = (k: KfPoint, b0: number, v0: number) => {
      k[0] = onKeyGrid(b0 + placedDelta, tb);
      k[1] = Math.max(0, Math.min(1, Math.round((v0 + dV) * 1000) / 1000));
    };
    // every key placed first, each lane sorted once after: a component's cut sorted between its two moves would swap its
    // keys — and keys on one beat in their order at the press, so a key dragged past its partner and back is a cut again
    const tracks = new Set([d.tr]);
    if (d.group) for (const x of d.group) { place(x.key, x.b0, x.v0); tracks.add(x.tr); }
    else place(d.key, d.b0, d.v0);
    for (const l of linked.current) { l.key[0] = onKeyGrid(l.b0 + placedDelta, tb); tracks.add(l.tr); }
    sortKeepingOrder(tracks, pr?.order);
    if (kfUi.keySel) kfUi.keySel.i = d.tr.keys.indexOf(d.key);
    kfUi.readout = { x: px, y: py, text: pr?.color ? `${readTime(d.key[0])} · ${plural(new Set(moving().map((m) => m.key[0])).size, 'color key')}` : `${readTime(d.key[0])} · ${d.key[1].toFixed(3)}${n > 1 ? ` · ${n} keys` : ''}` };
    markDirty();
  };

  /**
   * A gesture ends: `e` is the pointer event (a pointerup lifts the pointer — only it pages the view from the bar, and
   * only it makes a painted range: a cancel, a lost capture or a release never delivered lets the paint go).
   */
  const kfUp = (e?: { type: string; altKey?: boolean }) => {
    endPaint(e?.type === 'pointerup', e?.altKey);
    endBend();
    endTangent();
    endStroke();
    endBox();
    endPan(e?.type === 'pointerup');
    const pr = press.current;
    press.current = null;
    const d = kfUi.drag;
    kfUi.snapHint = null;
    if (d) {
      kfUi.drag = null;
      kfUi.readout = null;
      setCursor('grab');                                              // (the pointer is over the key it let go of)
      if (pr?.alt && !pr.moved && pr.color) {
        deleteKeys(pr.color);
        for (const k of pr.color) kfUi.multi.delete(k);
        pruneKfSelection();
      } else if (pr?.alt && !pr.moved) {
        // Alt-click on a key: delete it (on release, and only if it did not move — an Alt-drag is never a delete)
        const i = d.tr.keys.indexOf(d.key);
        if (i >= 0) { pushUndo({ label: `delete key · ${laneName(d.tr)}` }); d.tr.keys.splice(i, 1); kfUi.multi.delete(d.key); log('info', 'keyframes', `key deleted · ${d.tr.name.trim() || 'track'}`); bumpKeyframes(); pruneKfSelection(); }
      } else if (pr?.moved && !pr.alt) {
        // dragged back to where it started: not an edit — and every lane in its order at the press (kfMove sorts so; a
        // cut crossed and come back to is the cut it was, not swapped with no undo step to get it back)
        const same = (d.group ? d.group.every((x) => x.key[0] === x.b0 && x.key[1] === x.v0) : d.key[0] === d.b0 && d.key[1] === d.v0) && linked.current.every((l) => l.key[0] === l.b0);
        if (same) { sortKeepingOrder(dragLanes(d), pr.order); giveBackStep(pr.step); markDirty(); } else bumpKeyframes();
      } else markDirty();                                              // a press, or an Alt-drag of a key: nothing changed
    }
    if (marquee.current) {
      marquee.current = null;
      kfUi.marquee = null;
      if (kfUi.multi.size) log('info', 'keyframes', `${kfUi.multi.size} key${kfUi.multi.size === 1 ? '' : 's'} selected · drag one to move them together · right-click one for the menu · Delete removes them`);
      kfSelectionChanged();
    }
  };

  upRef.current = kfUp;

  const kfDbl = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    // the section band: its double-click was the range action, taken by its second press (kfDown) — Shift, Ctrl and DRAW
    // included; the event is only consumed here
    if (inBand(py)) { e.preventDefault(); return; }
    if (e.shiftKey || e.ctrlKey || e.metaKey) return;
    if (useApp.getState().kfDraw) return;                             // DRAW: a press draws, a double-click adds nothing
    const g = kfGeom(e.currentTarget);
    const { tempoH } = kfHeader();
    if (g && E.A && tempoH > 0 && py >= 0 && py < tempoH && px >= 0 && px <= g.w) {
      const viewport = kfTempoViewport(g);
      const marker = hitEditorTempoMarker(E.A, px, py, viewport);
      openTempoEditor(marker?.start ?? editorTempoMarkerTime(E.A, px, viewport));
      return;
    }
    // the scroll bar: two clicks on it — the first paged the view (on its release), the second landed on the thumb — never
    // a key at a beat under the moved view nobody pointed at. A double-click the bar began is the bar's whatever kfPick
    // says in the view it paged (a key it brought within reach, or none); the double-click's two presses are the last two
    // on the canvas (a browser counts them apart by the system's own interval: CLICK_OWNED_MS is only a bound on stale ones)
    if (clicks.current.some((c) => c.bar && clickAgain(c, e.timeStamp, px, py, CLICK_OWNED_MS))) return;
    const pk = kfPick(px, py, e.currentTarget);
    if (pk.kind === 'bar') return;
    // a COLOR STRIP [0.65.0]: a color key at the color playing there (on one already there: nothing — Delete removes it)
    if (pk.kind === 'strip') {
      if (pk.key || pk.dense) return;
      if (clearHover()) kfHoverChanged();
      const made = addColorKey(pk.row.group.id, stripTarget(pk, px).beat);
      if (made) { selectParameter(pk.row.group); selectKeys(made); }
      return;
    }
    const tangentHit = kfTangentHandleAt(px, py, e.currentTarget);
    if (tangentHit) {
      const ends = tangentEnds(tangentHit.tr, tangentHit.key);
      if (ends.some(t => slopesOfMode(t.key[2], tangentHit.tr.smooth)![t.end] !== 1)) {
        pushUndo({ label: `level tangent · ${laneName(tangentHit.tr)}` });
        for (const t of ends) { const pair = slopesOfMode(t.key[2], tangentHit.tr.smooth)!; pair[t.end] = 1; t.key[2] = easeMode(pair[0], pair[1]); }
        bumpKeyframes(); log('info', 'keyframes', 'tangent through the key levelled with its chords — double-click the bend grip for a straight segment');
      }
      return;
    }
    // a bend handle: back to a straight line
    const handle = kfBendHandleAt(px, py, e.currentTarget);
    if (handle) {
      const k = handle.tr.keys[handle.i];
      if (k[2] !== 'linear') { pushUndo({ label: `straighten · ${laneName(handle.tr)}` }); k[2] = 'linear'; bumpKeyframes(); log('info', 'keyframes', 'segment straightened'); }
      return;
    }
    const hit = kfHit(px, py, e.currentTarget);
    if (!hit) return;
    if (clearHover()) kfHoverChanged();                               // (the ghost was this key: it is real now, or gone)
    if (hit.bi >= 0) {
      pushUndo({ label: `delete key · ${laneName(hit.tr)}` });
      kfUi.multi.delete(hit.tr.keys[hit.bi]); hit.tr.keys.splice(hit.bi, 1); kfUi.keySel = null; kfSelectionChanged();
      setKfSel(hit.tr.id);
      bumpKeyframes();
      return;
    }
    // the beat SNAP puts it on — or a SNAP TO target nearer than the grid line (the ghost the hover showed) — on the 1e-3
    // grid, SNAP or not; the value under the pointer
    const { beat: b, value: v, there } = dblTarget(hit, px, py);
    const name = hit.tr.name.trim() || 'lane';
    const fmt = usePrefs.getState().timeFormat;
    setKfSel(hit.tr.id);
    // the beat may already hold keys the pointer was not near (SNAP moved it onto them; a key is only hit within 12 px):
    // the right-click dialog's "Add a key here" rule (keysOnBeat) — one key there takes the value, a cut there is left
    // alone: two keys on the beat, or its key with a partner a hair away (a 0.001 cut: setting its side on the grid
    // would lose the jump)
    if (there && 'cut' in there) {
      log('info', 'keyframes', `a cut sits at ${kfTimeLog(b, fmt)} on ${name} (beats ${there.cut.map((k) => k[0]).join(' → ')}) — no key added, none set (a third key, or one side of it set, would undo the jump): right-click one of its keys to set it`);
      markDirty();
      return;
    }
    const step = pushGestureStep(`key · ${name}`);
    if (there) {
      const k = there.key;
      if (!setKeyValue(k, v)) { giveBackStep(step); selectKey(hit.tr, k); return; }
      selectKey(hit.tr, k);
      bumpKeyframes();
      log('info', 'keyframes', `key @ ${kfTimeLog(b, fmt)} · ${name} = ${v.toFixed(3)} (a key was already on that beat: it took the value)`);
      return;
    }
    // (it carries the mode of the segment it lands in, spelled out: the lane plays on as it did around it)
    const key: KfPoint = [b, v, modeForNewKey(hit.tr, b)];
    hit.tr.keys.push(key);
    hit.tr.keys.sort((a, b2) => a[0] - b2[0]);
    kfUi.keySel = { trId: hit.tr.id, i: hit.tr.keys.indexOf(key), key };
    kfSelectionChanged();
    bumpKeyframes();
  };

  /**
   * A footer range button [0.25.0]: the range as it is now (activeKfRange — let go of after a tempo edit, and said so)
   * across its lanes (visibleRangeLanes: the rows on screen, a collapsed parameter's lanes, a LINKed vector whole) with
   * SNAP's placement — COPY takes no step, CUT, PASTE INTO and CLEAR one each; none selects what it writes (the range
   * stays), and the selection then names only the keys the lanes hold.
   */
  const rangeAction = (op: 'copy' | 'cut' | 'paste' | 'clear') => {
    const r = activeKfRange();
    if (!r) return;
    const span = rangeSpanOf(r);
    const lanes = visibleRangeLanes();
    const snap = useApp.getState().kfSnap;
    if (op === 'copy') copyRange(span, lanes, snap);
    else if (op === 'cut') cutRange(span, lanes, snap);
    else if (op === 'paste') {
      if (!hasClipKeys()) { log('info', 'keyframes', `paste into ${span.label}: nothing copied yet — COPY RANGE, or copy keys, first`); return; }
      pasteRangeInto(span, 'once', lanes, findTrack(useApp.getState().kfSel), snap);
    } else clearRange(span, lanes, 'line');
    pruneKfSelection();
  };

  const kfCtx = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    // the section band and the music strip (the ruler): the RANGE dialog, with no lane — none from the band with VIEW ▾
    // Section markers off (no section there to pick; its hover says so), the music strip's all the same
    const g0 = kfGeom(e.currentTarget);
    if (g0 && E.A && py >= kfHeader().tempoH && py < g0.TY && px >= 0 && px <= g0.w) {
      if (inBand(py) && !sectionsShown()) return;
      setKfMenu({ x: wsX(e.clientX), y: wsY(e.clientY), trId: '', beat: kfX2b(px, g0), target: 'range', from: 'canvas' });
      return;
    }
    // a color key on a COLOR STRIP [0.65.0]: the KEY dialog, for its keys or for the selection they are in
    const strip = kfPick(px, py, e.currentTarget);
    if (strip.kind === 'strip' && strip.key) {
      const keys = keysOfColors([strip.key]);
      selectParameter(strip.row.group);
      if (!keys.every((k) => kfUi.multi.has(k))) selectKeys(keys);
      const tr = colorLanes(strip.row.group).find((t) => t.keys.includes(keys[0]))!;
      setKfMenu({ x: wsX(e.clientX), y: wsY(e.clientY), trId: tr.id, beat: strip.key.beat, target: 'key', key: keys[0], from: 'canvas' });
      return;
    }
    const hit = kfHit(px, py, e.currentTarget);
    if (!hit) {
      // a parameter's header strip (or its collapsed row): the PARAMETER menu; a KEYFRAMES group's strip: the GROUP menu; a
      // LOCKED lane [0.49.0] (no hit): its dialog, which says so and unlocks
      const g = kfGeom(e.currentTarget);
      const row = g && py >= g.TY ? g.rows.find((rw) => py >= rw.top && py < rw.top + rw.h) : undefined;
      if (row && row.kind === 'group' && row.tracks[0]) setKfMenu({ x: wsX(e.clientX), y: wsY(e.clientY), trId: row.tracks[0].id, groupId: row.group.id, beat: kfX2b(px, g!), target: 'parameter', from: 'canvas' });
      else if (row && row.kind === 'folder') groupMenuAt(e.clientX, e.clientY, row.folder.id, 'canvas');
      else if (row && row.kind === 'track' && row.locked) setKfMenu({ x: wsX(e.clientX), y: wsY(e.clientY), trId: row.track.id, beat: kfX2b(px, g!), target: 'lane', from: 'canvas' });
      return;
    }
    setKfSel(hit.tr.id);
    const at = { x: wsX(e.clientX), y: wsY(e.clientY), trId: hit.tr.id, beat: kfX2b(px, hit.g), value: kfYToValue(py, hit.y0, hit.rowH), from: 'canvas' as const };
    if (hit.bi >= 0) {
      // a key: the dialog acts on the selection when the key is in it, else the key becomes the selection
      const key = hit.tr.keys[hit.bi];
      if (!kfUi.multi.has(key)) { kfUi.multi = new Set(); kfUi.keySel = { trId: hit.tr.id, i: hit.bi, key }; }
      kfSelectionChanged();
      setKfMenu({ ...at, target: 'key', key });
      return;
    }
    const si = kfSegmentAt(hit, px, py);
    if (si >= 0) { setKfMenu({ ...at, target: 'segment', key: hit.tr.keys[si] }); return; }
    // the lane's empty space inside the range: the RANGE dialog, with this lane (its LANE › item goes on to the lane's own)
    const range = activeKfRange();
    if (range && at.beat >= range.from && at.beat <= range.to) { setKfMenu({ ...at, target: 'range' }); return; }
    setKfMenu({ ...at, target: 'lane' });
  };
  const laneCtx = (e: ReactMouseEvent, trId: string) => {
    e.preventDefault(); e.stopPropagation();
    setKfSel(trId);
    setKfMenu({ x: wsX(e.clientX), y: wsY(e.clientY), trId, target: 'lane', from: 'list' });
  };
  /** a KEYFRAMES group's header [0.49.0], in the list or on the canvas: the GROUP dialog */
  const groupMenuAt = (clientX: number, clientY: number, id: string, from: 'list' | 'canvas') =>
    setKfMenu({ x: wsX(clientX), y: wsY(clientY), trId: '', kfGroupId: id, target: 'kfgroup', from });

  // ---------- dragging a lane or a group by its dot in the list [0.49.0] ----------
  /** The list row under a point, as listDrag names it: a group's header (`g:<id>`) or a lane (`l:<id>`). */
  const listRowAt = (clientX: number, clientY: number): string | null => {
    const el = document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>('[data-kf-group], [data-kf-lane]');
    if (!el) return null;
    return el.dataset.kfGroup ? 'g:' + el.dataset.kfGroup : el.dataset.kfLane ? 'l:' + el.dataset.kfLane : null;
  };
  const startListDrag = (e: ReactPointerEvent, what: { lane: string } | { group: string }) => {
    if (e.button !== 0) return;
    e.stopPropagation(); e.preventDefault();
    listDrag.current = { what, x: e.clientX, y: e.clientY, moved: false, over: null };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
  };
  const moveListDrag = (e: ReactPointerEvent) => {
    const d = listDrag.current;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) return;
    d.moved = true;
    let over = listRowAt(e.clientX, e.clientY);
    // (not onto itself: a group onto its own header, a lane onto its own row)
    if (over && ('lane' in d.what ? over === 'l:' + d.what.lane : over === 'g:' + d.what.group)) over = null;
    if (over !== d.over) { d.over = over; setDropAt(over); }
  };
  /**
   * The drop: onto a group's header — into that group (at its end); onto a lane — into the group that lane is in (the top
   * level for a lane in none). One undo step, a LOG line; a LOCKED group refuses it there. A press that did not move is a
   * click: a lane's dot selects the lane, a group's opens its dialog.
   */
  const endListDrag = (e: ReactPointerEvent) => {
    const d = listDrag.current;
    listDrag.current = null;
    setDropAt(null);
    if (!d) return;
    if (!d.moved) {
      if ('group' in d.what) groupMenuAt(e.clientX, e.clientY, d.what.group, 'list');
      else { setKfSel(d.what.lane); markDirty(); }
      return;
    }
    const over = d.over;
    if (!over) return;
    const into = over.startsWith('g:') ? over.slice(2) : groupTree().laneGroup.get(over.slice(2)) ?? null;
    if ('lane' in d.what) setLanesGroup([d.what.lane], into);
    else if (into !== d.what.group) setGroupParent(d.what.group, into);
    pruneKfSelection();
  };
  const cancelListDrag = () => { listDrag.current = null; setDropAt(null); };

  const sel = findTrack(kfSel);
  const geom = kfGeom(canvas.current);
  // each lane's KEYFRAMES group, for the list's colour guides [0.49.0]
  const laneHome = groupTree().laneGroup;
  // the ticks + GROUP takes: every ticked lane still here and not LOCKED (a parameter's lane brings the parameter)
  const groupPicked = picked.filter((id) => E.kfTracks.some((t) => t.id === id) && !laneLocked(id));
  const soloGroup = E.kfSoloGroup ? findKfGroup(E.kfSoloGroup) : undefined;
  const livePicked = picked.filter((id) => E.kfTracks.some((t) => t.id === id) && !ownerOfTrack(id) && !laneLocked(id));
  const groupKinds = (['float', 'vec2', 'vec3', 'vec4'] as ParameterKind[]).filter((k) => PARAMETER_ARITY[k] === livePicked.length);
  const selOwner = sel ? ownerOfTrack(sel.id) : undefined;
  const pickerGroup = usePickerGroup(kfSel);
  const multiN = kfUi.multi.size;
  const zoomTxt = `×${E.kfZoom.toFixed(1)}`;
  const grid = kfGridOf(kfGrid);
  const magnetKeys = (Object.keys(KF_MAGNET_NAMES) as (keyof KfMagnets)[]).filter((k) => kfMagnets[k]);
  const magnetN = magnetKeys.length;
  const magnetList = magnetKeys.map((k) => KF_MAGNET_NAMES[k]).join(', ');
  const timeLabel = TIME_FORMATS.find((f) => f.fmt === timeFormat)?.label ?? 'BEATS';
  // the KEYFRAMES range as the lanes draw it — read, never let go of here (a render changes nothing): one made on another
  // timing is not shown, and the next action lets go of it (activeKfRange). Re-read on every keyframes and selection revision
  const range = kfUi.range && kfRangeValid(kfUi.range) ? kfUi.range : null;
  const rangeName = range ? rangeSpanOf(range).label : '';
  const rangeLaneN = range ? visibleRangeLanes().length : 0;
  const clipRange = rangeClipInfo();
  const clipKeys = clipInfo();
  const clipText = clipRange ? `the range ${clipRange.label} (${plural(clipRange.lanes, 'lane')} · ${plural(clipRange.keys, 'key')})` : clipKeys ? plural(clipKeys.keys, 'copied key') : '';
  void rev;

  /** the row's last item: cut off with … where the last line has no room for it, whole on a hover */
  const footHint = range ? `range ${rangeName} · Ctrl-C/X copy/cut · Ctrl-V pastes into it · Delete clears it · Esc lets go` : multiN ? `${multiN} selected · drag = move together · Ctrl-C/X copy/cut · Ctrl-V pastes at the playhead · Esc clears` : 'F key at playhead · dbl-click add/remove · shift-drag select · Ctrl-C/V copy/paste · I/O loop · ⌘Z undo';
  return (
    <>
      {pickerGroup && <KfColorPicker group={pickerGroup} moving={showOut} />}
      <div className="kf-body">
        <div className="kf-tracks" onWheel={(e) => { if (kfScrollRows(e.deltaY)) refreshKeyframes(); }}>
          <div aria-hidden="true" className="kf-tracks-head" style={{ height: kfHeader().TY / uiScale, flex: 'none' }} />
          {/* the same rows the canvas draws, at the same heights and scroll: a lane's name sits beside its curve */}
          <div className="kf-rows" style={{ transform: `translateY(${-(geom?.scrollY ?? 0) / uiScale}px)` }}>
            {(geom?.rows ?? []).map((row) => {
              if (row.kind === 'folder') {
                // a KEYFRAMES group's header [0.49.0]: fold, drag dot, name, lane count, SEL · ⤢ · L · M
                const f = row.folder;
                const soloG = E.kfSoloGroup === f.id;
                const path = groupPath(f.id);
                const n = row.tracks.length;
                const lockBy = row.locked && !f.locked ? groupFlaggedBy(f.id, 'locked') : undefined;
                const muteBy = row.muted && !f.muted ? groupFlaggedBy(f.id, 'muted') : undefined;
                return (
                  <div key={'g:' + f.id} data-kf-group={f.id}
                    className={`kf-folder${row.collapsed ? ' closed' : ''}${row.locked ? ' locked' : ''}${row.muted ? ' muted' : ''}${soloG ? ' solo' : ''}${dropAt === 'g:' + f.id ? ' drop' : ''}`}
                    style={{ height: row.h / uiScale, paddingLeft: 4 + row.depth * KF_INDENT_PX, borderLeftColor: f.color }}
                    onDoubleClick={(e) => { if ((e.target as HTMLElement).closest('input, .kf-gbtn, .kf-gtoggle, .kf-fdot')) return; showOnlyGroup(soloG ? null : f.id); }}
                    onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); groupMenuAt(e.clientX, e.clientY, f.id, 'list'); }}>
                    <div className="kf-gtoggle" data-help-title={row.collapsed ? 'Open group' : 'Fold group'}
                      data-help={row.collapsed ? `Open ${path}: its lanes and sub-groups get their rows back. Alt-click opens every group inside it too. View — saved with the song, no undo step.` : `Fold ${path} into this header — its strip on the lanes still ticks where its keys are. Alt-click folds every group inside it too. View — saved with the song, no undo step.`}
                      onClick={(e) => { setGroupCollapsed(f.id, !row.collapsed, e.altKey); pruneKfSelection(); }}>{row.collapsed ? '▸' : '▾'}</div>
                    <div className="kf-fdot" style={{ background: f.color }} data-help-title="Drag group"
                      data-help={`Drag ${path} by this dot onto another group's header to put it inside that group (at its end), or onto a lane to put it in that lane's group (the top level for a lane in no group). A click opens the group's dialog — rename, colour, move, copy to other songs, ungroup.`}
                      onPointerDown={(e) => startListDrag(e, { group: f.id })} onPointerMove={moveListDrag} onPointerUp={endListDrag} onPointerCancel={cancelListDrag} onClick={(e) => e.stopPropagation()} />
                    <input className="kf-fname" value={f.name} placeholder="GROUP" spellCheck={false} data-help-title="Group name"
                      data-help="This group's name — yours to choose (LIGHTING, VIDEO, one per app). It only organises KEYFRAMES: lane names, OSC addresses, routes and exports never read it."
                      onChange={(e) => renameGroup(f.id, e.target.value, false)} />
                    <span className="kf-fcount" data-help-title={plural(n, 'lane')} data-help={`${path} holds ${plural(n, 'lane')}, its sub-groups' included.`}>{n}</span>
                    <span className={`kf-gbtn${row.locked ? ' off' : ''}`} data-help-title="Select its keys"
                      data-help={row.locked ? `${path} is LOCKED: its keys cannot be selected — unlock it first.` : `Select every key on the lanes inside ${path} (sub-groups too), so a drag, the box, the arrows, BEND, COPY / CUT and the moves work on the whole group. Folded groups and parameters inside it open first.`}
                      onClick={() => selectGroupKeys(f.id)}>SEL</span>
                    <span className={`kf-gbtn${soloG ? ' on' : ''}`} data-help-title={soloG ? 'Show every lane' : 'Show only this group'}
                      data-help={soloG ? 'Bring every lane and group back (Esc does the same).' : `Show ${path} alone at the top of KEYFRAMES until you click again or press Esc — double-clicking the header does the same. View only, never saved.`}
                      onClick={() => showOnlyGroup(soloG ? null : f.id)}>{soloG ? '⤡' : '⤢'}</span>
                    <span className={`kf-gbtn lock${f.locked ? ' on' : lockBy ? ' by' : ''}`} data-help-title={f.locked ? 'Unlock group' : 'Lock group'}
                      data-help={f.locked ? `${path} is LOCKED: its lanes take no edit. Click to unlock (one undo step).` : lockBy ? `Locked by ${groupPath(lockBy.id)} above it. Locking this one too keeps it locked when that one is unlocked.` : `Lock ${path}: no key on its lanes can be added, moved or deleted — drags, the box, DRAW, ranges, GENERATOR, CURVE LAB and the MCP are refused — until it is unlocked. Routes and exports keep reading the lanes. One undo step.`}
                      onClick={() => { setGroupFlag(f.id, 'locked', !f.locked); pruneKfSelection(); }}>L</span>
                    <span className={`kf-gbtn mute${f.muted ? ' on' : muteBy ? ' by' : ''}`} data-help-title={f.muted ? 'Unmute group' : 'Mute group'}
                      data-help={f.muted ? `${path} is MUTED: the routes reading its lanes send nothing. Click to unmute (one undo step).` : muteBy ? `Muted by ${groupPath(muteBy.id)} above it.` : `Mute ${path}: every route reading one of its lanes sends nothing while it is on — this changes what goes out live (ROUTING marks those routes MUTED). One undo step.`}
                      onClick={() => setGroupFlag(f.id, 'muted', !f.muted)}>M</span>
                  </div>
                );
              }
              if (row.kind === 'group') {
                const g = row.group;
                const A = E.A;
                const tuple = groupTuple(g, A ? secondsToBeat(A, now()) : 0);
                return (
                  <div key={g.id} className={`kf-group${row.collapsed ? ' closed' : ''}${row.locked ? ' locked' : ''}${hasStrip(g) ? ' strip' : ''}`} style={{ height: row.h / uiScale, ...(row.depth ? { paddingLeft: 6 + row.depth * KF_INDENT_PX } : {}) }}
                    onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); if (row.tracks[0]) setKfMenu({ x: wsX(e.clientX), y: wsY(e.clientY), trId: row.tracks[0].id, groupId: g.id, target: 'parameter', from: 'list' }); }}>
                    <div className="kf-gtoggle" data-help-title={row.collapsed ? 'Open parameter' : 'Collapse parameter'} title={row.collapsed ? 'open: edit the lanes' : 'collapse: the lanes overlaid in one row'} onClick={() => { patchGroup(g.id, { collapsed: !row.collapsed }, false); pruneKfSelection(); }}>{row.collapsed ? '▸' : '▾'}</div>
                    <input className="kf-gname" value={g.label} ref={(el) => nameEnd(el)} onBlur={(e) => { const el = e.currentTarget; requestAnimationFrame(() => nameEnd(el)); }} readOnly={!!row.locked} spellCheck={false} title={`${g.label} · ${g.kind} · ${g.components.map((c) => c.label || '·').join(' ')}${g.notchBinding ? ' · one Notch property' : ''}${row.locked ? ' · LOCKED' : ''}`} onChange={(e) => { if (!row.locked) patchGroup(g.id, { label: e.target.value }, false); }} />
                    {/* the COLOR STRIP [0.65.0]: off, the kind badge turns it on — the narrow row has no room for a button more */}
                    {canStrip(g) && !hasStrip(g)
                      ? <span className="kf-gkind strip" data-strip="" role="button" data-help-title="Show as a color strip"
                        data-help={`Show ${g.label.trim() || 'this parameter'} as a strip of the color it plays, and key it with a color picker: ${colorLanes(g).map((t, i) => t.name.trim() || 'RGB'[i]).join(', ')} are read as red, green and blue. Its lanes stay under it, with the same keys. View only — no key changes, and what it sends stays the same.`}
                        onClick={() => { setColorStrip(g.id, true); selectParameter(g); pruneKfSelection(); }}>{g.kind}<i style={{ background: STRIP_ICON }} /></span>
                      : <span className="kf-gkind">{g.kind}</span>}
                    {/* EXPORT COST: the parameter's densest component (a click previews every component) — its lanes, when
                        open, carry their own chips; folded, this is the only one */}
                    {costChips && <KfGroupCostChip trackIds={row.tracks.map((t) => t.id)} />}
                    <span className="kf-gtuple" title="the value now, per component (keys or the explicit constant), before moods">{tuple.map((v) => v.toFixed(2)).join(' ')}</span>
                    <span className="kf-gbtn" title="a key on every component at the playhead, each at its own value there — keys elsewhere are untouched" onClick={() => { const keys = keyAllComponents(g.id, now(), kfSnap); if (keys.length) { if (row.collapsed && !hasStrip(g)) patchGroup(g.id, { collapsed: false }, false); selectKeys(keys); } }}>KEY</span>
                    <span className={`kf-gbtn${g.linkKeyEdits ? ' on' : ''}${row.locked ? ' off' : ''}`} title={g.linkKeyEdits ? 'LINK on: dragging a key in time takes the other components\' keys at that beat along (values stay) · click: independent' : 'click: link time edits across the components'} onClick={() => patchGroup(g.id, { linkKeyEdits: !g.linkKeyEdits })}>LINK</span>
                    {hasStrip(g) && <span className="kf-gbtn strip on" data-strip="" data-help-title="Hide the color strip"
                      data-help="This parameter is shown as a strip of the color it plays, keyed as one with the color picker. Click to go back to its lanes alone. View only: every key stays as it is."
                      onClick={() => { setColorStrip(g.id, false); pruneKfSelection(); }}><i style={{ background: STRIP_ICON }} />STRIP</span>}
                    <span className={`kf-gbtn${row.locked ? ' off' : ''}`} data-help-title="Ungroup parameter" title="ungroup the parameter: the header goes, the lanes stay with everything on them (Notch bindings live on the components and go with the group)" onClick={() => ungroup(g.id)}>✕</span>
                  </div>
                );
              }
              const tr = row.track;
              const c = row.component;
              const tick = picked.indexOf(tr.id);
              const soloed = E.kfSolo === tr.id;
              const comp = !!c && !!row.group && row.group.components.length > 1;
              const locked = !!row.locked;
              // in a KEYFRAMES group [0.49.0]: indented by its depth, a line in its group's colour beside it
              const depth = row.depth ?? 0;
              const home = depth ? E.kfGroups.find((x) => x.id === laneHome.get(tr.id)) : undefined;
              const guide = home ? { paddingLeft: (comp ? 16 : 8) + depth * KF_INDENT_PX, backgroundImage: `linear-gradient(to right, transparent ${depth * KF_INDENT_PX - 3}px, ${home.color}66 ${depth * KF_INDENT_PX - 3}px, ${home.color}66 ${depth * KF_INDENT_PX - 1}px, transparent ${depth * KF_INDENT_PX - 1}px)` } : {};
              return (
                <div key={tr.id} data-kf-lane={tr.id} className={`kf-track${kfSel === tr.id ? ' on' : ''}${comp ? ' comp' : ''}${row.h / uiScale < 40 ? ' mini' : ''}${soloed ? ' solo' : ''}${locked ? ' locked' : ''}${row.muted ? ' muted' : ''}${dropAt === 'l:' + tr.id ? ' drop' : ''}`}
                  style={{ borderLeftColor: kfSel === tr.id ? tr.color : 'transparent', height: row.h / uiScale, ...guide }}
                  title={`right-click: lane menu (height, expand, colour, interpolation, move, duplicate…) · drag the lower edge: row height · double-click: show only this lane${home ? ` · in ${groupPath(home.id)}` : ''}${locked ? ' · LOCKED' : ''}${row.muted ? ' · MUTED' : ''}`}
                  onClick={() => { setKfSel(tr.id); markDirty(); }}
                  onDoubleClick={(e) => { if ((e.target as HTMLElement).closest('input, .kf-pick, .kf-lrsz, .kf-solo')) return; expandLane(soloed ? null : tr.id); }}
                  onContextMenu={(e) => laneCtx(e, tr.id)}>
                  <div className="kf-trow">
                    <div className="kf-dot" style={{ background: tr.color }} data-help-title="Drag lane"
                      data-help={locked ? 'This lane sits in a LOCKED group: it stays where it is until the group is unlocked. A click selects it.' : "Drag this lane by its dot onto a group's header to put it in that group, or onto another lane to put it in that lane's group (the top level for a lane in none) — a vector parameter moves whole. A click selects the lane."}
                      onPointerDown={(e) => { if (locked) return; startListDrag(e, { lane: tr.id }); }} onPointerMove={moveListDrag} onPointerUp={endListDrag} onPointerCancel={cancelListDrag} onClick={(e) => { if (!locked) e.stopPropagation(); }} />
                    {comp && <input className="kf-clabel" value={c!.label} readOnly={locked} placeholder={String((row.componentIndex ?? 0) + 1)} spellCheck={false} title="component label — yours to name: nothing is inferred from the channel order" onClick={(e) => e.stopPropagation()} onChange={(e) => { if (!locked) patchComponent(row.group!.id, c!.id, { label: e.target.value }); }} />}
                    <input className="kf-name" value={tr.name} title={tr.name.includes(' › ') ? tr.name : undefined} ref={(el) => nameEnd(el)} onBlur={(e) => { const el = e.currentTarget; requestAnimationFrame(() => nameEnd(el)); }} readOnly={locked} placeholder={`Track ${row.index + 1}`} spellCheck={false} onChange={(e) => { if (locked) return; tr.name = e.target.value; bumpKeyframes(); }} />
                    {c?.notchBinding && <span className="kf-bound" title={`bound to the Notch property\n${c.notchBinding.propertyUniqueId}\nchannel ${c.notchBinding.componentIndex} · block ${c.notchBinding.blockSha256.slice(0, 12)}…`}>N</span>}
                    {/* EXPORT COST: what LightAct gets for this lane when a saved value row binds it — outlined ≈ an estimate,
                        solid the exact count after PREVIEW EXPORT; nothing on a lane no row binds (a mini row keeps it, compact) */}
                    {costChips && <KfCostChip trackId={tr.id} />}
                    {!locked && <span className={`kf-pick${tick >= 0 ? ' on' : ''}`} data-help-title={tick >= 0 ? `Ticked ${tick + 1}` : 'Tick lane'}
                      data-help={`Tick lanes, then + GROUP in the footer puts them in a new group${ownerOfTrack(tr.id) ? ' (this lane brings its whole parameter)' : ' — or GROUP AS makes plain lanes one parameter, its components in the order you ticked them'}. Click again to untick.`}
                      onClick={(e) => { e.stopPropagation(); setPicked(tick >= 0 ? picked.filter((id) => id !== tr.id) : [...picked, tr.id]); }}>{tick >= 0 ? tick + 1 : '+'}</span>}
                    <span className={`kf-solo${soloed ? ' on' : ''}`} title={soloed ? 'show every lane (Esc)' : 'show only this lane, at the full height'} onClick={(e) => { e.stopPropagation(); expandLane(soloed ? null : tr.id); }}>{soloed ? '⤡' : '⤢'}</span>
                  </div>
                  <input className="kf-addr" value={tr.addr} readOnly={locked} placeholder="/osc/address · used when this lane is routed" spellCheck={false} onChange={(e) => { if (locked) return; tr.addr = e.target.value; bumpKeyframes(); }} />
                  {c && !tr.keys.length
                    ? <label className="kf-const" title="this lane has no key: it plays — and exports — this constant" onClick={(e) => e.stopPropagation()}>constant <input type="number" min={0} max={1} step={0.01} value={c.constantValue} readOnly={locked} onChange={(e) => { if (!locked) patchComponent(row.group!.id, c.id, { constantValue: Number(e.target.value) }); }} /></label>
                    : <div className="kf-bar"><div ref={refMeter(tr.id)} style={{ background: tr.color }} /></div>}
                  <div className="kf-lrsz" title="drag: this lane's row height · double-click: back to normal"
                    onPointerDown={(e) => { if (e.button !== 0) return; e.stopPropagation(); e.preventDefault(); startResize(tr, e.clientY, row.h); try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic */ } }}
                    onPointerMove={(e) => { if ((e.nativeEvent as PointerEvent).pointerType && e.buttons === 0) endResize(); else moveResize(e.clientY); }}
                    onPointerUp={endResize} onPointerCancel={endResize} onLostPointerCapture={endResize}
                    onClick={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => { e.stopPropagation(); if (kfLaneWeight(tr) !== 1) { pushUndo({ label: `height · ${laneName(tr)}` }); setTrackHeight(tr, 1, true); } }} />
                </div>
              );
            })}
          </div>
        </div>
        <div className={`kf-canvas${kfDraw ? ' draw' : ''}`}>
          {/* the middle button's press and click would be WebView2's autoscroll (and a paste on some systems): it moves the view instead */}
          <canvas ref={canvas} onPointerDown={kfDown} onPointerMove={kfMove} onPointerUp={kfUp} onPointerCancel={kfUp} onLostPointerCapture={kfUp} onDoubleClick={kfDbl} onContextMenu={kfCtx}
            onPointerLeave={() => { if (paint.current) { endPaint(false); return; } if (!kfUi.drag && !stroke.current && !boxDrag.current && !bend.current && !tangent.current && !pan.current) { endBarHover(); if (clearHover()) kfHoverChanged(); } }}
            onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }} onAuxClick={(e) => { if (e.button === 1) e.preventDefault(); }} />
          {/* the hover layer, stacked exactly over the lanes and under the playhead: the ring, the ghost and the readout */}
          <canvas ref={hoverLayer} className="kf-hover" aria-hidden="true" />
          <div className="playhead" ref={refPlayhead} />
        </div>
      </div>
      <KfInspector />
      <div className="kf-footer" ref={footer}><div className="kf-foot-row" ref={footerRow}>
        {E.kfSolo && findTrack(E.kfSolo) && <div className="kf-snap on" title="one lane is shown alone — click (or Esc) to show every lane" onClick={() => expandLane(null)}>⤡ {(findTrack(E.kfSolo)?.name.trim() || 'LANE').toUpperCase()} ALONE</div>}
        {!E.kfSolo && soloGroup && <div className="kf-snap on" data-help-title="Show every lane" data-help={`${groupPath(soloGroup.id)} is shown alone (SHOW ONLY) — click, or press Esc, to bring every lane and group back. View only, nothing is saved.`} onClick={() => showOnlyGroup(null)}>⤡ {groupPath(soloGroup.id).toUpperCase()} ALONE</div>}
        <div className="kf-split">
          <div className={`kf-snap kf-split-main${kfSnap ? ' on' : ''}`} title={`SNAP ${kfSnap ? 'on' : 'off'}: ${kfSnap ? `keys land on the ${grid.label} grid (${grid.note})${magnetN ? ', or on a SNAP TO target nearer than the line' : ''}` : 'keys go where you put them, on the 1/1000-beat grid'} · click or G switches it — ▾ picks the grid`}
            onClick={() => setKfSnapLogged(!kfSnap)}>SNAP {grid.label}</div>
          <FooterMenu name="GRID" className={`kf-snap kf-split-dd${kfSnap ? ' on' : ''}`} label="▾" title={`GRID: the division SNAP lands keys on — ${grid.label} (${grid.note}) now`}>
            {(close, pointer) => <>
              <strong>GRID</strong>
              {KF_GRIDS.map((gr) => (
                <button key={gr.token} type="button" role="menuitemradio" aria-checked={gr.token === kfGrid} className={`kf-menu-item${gr.token === kfGrid ? ' on' : ''}`} title={gr.note}
                  onClick={() => { pickGrid(gr); close(!pointer()); }}>{gr.label}<span>{gr.note}</span></button>
              ))}
              <p>Keys land on these lines while SNAP is on — a drag, the box, DRAW, a double-click, F, paste, the arrows and QUANTIZE. G switches SNAP.</p>
            </>}
          </FooterMenu>
        </div>
        <FooterMenu name="SNAP TO" className={`kf-snap${magnetN && kfSnap ? ' on' : ''}`} label={`SNAP TO ▾${magnetN ? ` (${magnetN})` : ''}`}
          title={magnetN ? `SNAP TO: ${magnetList}${kfSnap ? '' : ' — SNAP is off, so none of them pulls'}` : 'SNAP TO: what a dragged key, the box, a double-click and DRAW may land on besides the grid line'}>
          {(_close, pointer) => <>
            <strong>SNAP TO</strong>
            {MAGNET_ROWS.map(({ key, hint, title }) => (
              <label key={key} title={title}><input type="checkbox" checked={kfMagnets[key]} onChange={(e) => {
                const on = e.currentTarget.checked;
                setKfPrefs({ kfMagnets: { [key]: on } });
                log('info', 'keyframes', `SNAP TO ${KF_MAGNET_NAMES[key]} ${on ? 'on' : 'off'}`);
                dropHover();                                                 // (a ghost resting on the canvas may land elsewhere now)
                if (pointer()) e.currentTarget.blur();
              }} />{KF_MAGNET_NAMES[key]}{hint}</label>
            ))}
            <p>The nearer of the grid line and a ticked target within 8 px wins — G switches SNAP and these together.</p>
          </>}
        </FooterMenu>
        <div className={`kf-snap${kfDraw ? ' on' : ''}`} title={kfDraw ? 'DRAW is on: a press on a lane draws keys (the ruler still scrubs) · D or Esc turns it off' : `DRAW: drag across a lane to draw its curve — a key on every ${grid.label} line with SNAP, finer without · D`} onClick={() => setKfDraw(!kfDraw)}>✎ DRAW</div>
        <EditorVisibility editor="keyframes" />
        <FooterMenu name="TIME" className="kf-snap" label="TIME ▾" title={`TIME: how KEYFRAMES reads times in its readouts, captions and log — ${timeLabel} now`}>
          {(close, pointer) => <>
            <strong>TIME</strong>
            {TIME_FORMATS.map((f) => (
              <button key={f.fmt} type="button" role="menuitemradio" aria-checked={f.fmt === timeFormat} className={`kf-menu-item${f.fmt === timeFormat ? ' on' : ''}`} title={TIME_BLURB[f.fmt]}
                onClick={() => { setKfPrefs({ timeFormat: f.fmt }); log('info', 'keyframes', `time shown as ${f.label} — ${TIME_BLURB[f.fmt]}`); dropHover(); markDirty(); close(!pointer()); }}>{f.label}</button>
            ))}
            <p>BAR.BEAT counts 4/4 bars song-wide, as the ruler numbers them.</p>
          </>}
        </FooterMenu>
        <div className="sn-zoom">
          <div className="sn-zbtn" data-help-title="Zoom out" data-help="Zoom KEYFRAMES out 1.5× around the middle of the view, as far as the whole song. The wheel over the lanes zooms around the pointer — Ctrl-wheel once the rows overflow."
            onClick={() => { kfSetZoom(E.kfZoom / 1.5); refreshKeyframes(); kfViewChangedByHand(); }}>−</div>
          <span className="sn-ztxt">{zoomTxt}</span>
          <div className="sn-zbtn" data-help-title="Zoom in" data-help="Zoom KEYFRAMES in 1.5× around the playhead — it stays put on screen, or comes in at the nearer edge — down to about a quarter beat across. The wheel over the lanes zooms around the pointer instead."
            onClick={() => { const g = kfGeom(); const A = E.A; if (g && A) { const px = kfB2x(secondsToBeat(A, now()), g); kfSetZoom(E.kfZoom * 1.5, secondsToBeat(A, now()), Math.max(0, Math.min(g.w, px))); } else kfSetZoom(E.kfZoom * 1.5); refreshKeyframes(); kfViewChangedByHand(); }}>+</div>
          <button className="sn-zfit" title="Zoom to four beats around the playhead" onKeyDown={(e) => e.stopPropagation()} onClick={(e) => { if (e.detail > 0) e.currentTarget.blur(); const g = kfGeom(); if (g && E.A) { kfSetZoom(totalBeats() / 4, secondsToBeat(E.A, now()), g.w / 4, g); refreshKeyframes(); kfViewChangedByHand(); } }}>4 BEATS</button>
          <div className="sn-zfit" data-help="Zoom all the way out so the whole song fits KEYFRAMES. To frame just the selection, the loop or the section at the playhead, press Z."
            onClick={() => { E.kfZoom = 1; E.kfOff = 0; refreshKeyframes(); kfViewChangedByHand(); }}>FIT</div>
          <div className={`sn-zfit kf-follow${kfFollowOn ? ' on' : ''}`} title={kfFollowOn ? FOLLOW_ON_TITLE : FOLLOW_OFF_TITLE}
            onClick={() => { setKfFollowLogged(!kfFollowOn); markDirty(); }}>{kfFollowOn && followPaused ? 'FOLLOW ‖' : 'FOLLOW'}</div>
        </div>
        <div className="kf-bake">
          <div className="cbtn cyan"
            data-help={sel ? `Replace every key on ${sel.name.trim() || 'the selected lane'} with the song's raw ${kfSrc} analysis curve (the source picked beside it), sampled every two beats across the whole song. One undo step.` : "Select a lane first — this replaces all its keys with the analysis curve picked beside it (ENERGY, VOCAL, BASS…), sampled every two beats."}
            onClick={() => { if (!sel) { log('warn', 'keyframes', 'bake: no track selected'); return; } bakeFromAnalysis(sel, kfSrc); pruneKfSelection(); }}>BAKE FROM</div>
          {/* a choice made with the pointer lets go of the focus, as SIGNAL NOTES' grid select does: a focused select counts as
              typing, so Space would stop playing and the arrows would change the source; from the keyboard it keeps it */}
          <select className="sn-select" value={kfSrc} onPointerDown={() => { bakeByPointer.current = true; }} onKeyDown={() => { bakeByPointer.current = false; }}
            onChange={(e) => { setKfSrc(e.target.value); if (bakeByPointer.current) e.currentTarget.blur(); }}>
            {KF_SRC_OPTS.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </div>
        {range ? <>
          {/* a KEYFRAMES range: the clipboard and CLEAR act on it, across its lanes (never with keys: the two never exist together) */}
          <div className="sn-fbtn" title={`copy ${rangeName} from the ${plural(rangeLaneN, 'lane')} on screen (a LINKed vector whole) — the range stays  Ctrl-C`} onClick={() => rangeAction('copy')}>COPY RANGE</div>
          <div className="sn-fbtn" title={`copy ${rangeName}, then clear it — a straight line through it (LINE), the cuts at its edges kept — in one undo step  Ctrl-X`} onClick={() => rangeAction('cut')}>CUT RANGE</div>
          <div className="sn-fbtn paste" style={{ color: hasClipKeys() ? '#7dd8ff' : '#575d6d' }}
            title={hasClipKeys() ? `paste ${clipText} into ${rangeName} once — ${range.source === 'section' ? 'as far into it as it was copied from its own section (SAME PLACE)' : 'at its start'}, cut at its end, in one undo step  Ctrl-V` : 'nothing copied yet — COPY RANGE, or copy keys, first'}
            onClick={() => rangeAction('paste')}>PASTE INTO RANGE</div>
          <div className="sn-fbtn del" title={`clear ${rangeName} on the ${plural(rangeLaneN, 'lane')} on screen: a straight line through it (LINE) — the cuts at its edges stay, in one undo step  Delete`} onClick={() => rangeAction('clear')}>CLEAR RANGE</div>
        </> : <>
          <div className="sn-fbtn" title={multiN ? `copy the ${multiN} selected keys  Ctrl-C` : 'copy the selected track\'s keys (select keys with shift-drag to copy just those)  Ctrl-C'} onClick={() => { copyKeys(selectedKeys(), sel, kfSnap); }}>COPY{multiN ? ` ${multiN}` : ''}</div>
          {/* copy (SNAP handed to it, as COPY and Ctrl-X do: the clip's SAME-PLACE offset on the sections the band draws)
              then delete, as keyframes.cutKeys — which takes no SNAP */}
          <div className={`sn-fbtn${multiN || kfUi.keySel ? '' : ' off'}`} title="copy the selected keys and remove them  Ctrl-X" onClick={() => { const keys = selectedKeys(); if (copyKeys(keys, undefined, kfSnap)) { deleteKeys(keys); kfUi.multi = new Set(); kfUi.keySel = null; } }}>CUT</div>
          <div className="sn-fbtn paste" style={{ color: hasClipKeys() ? '#7dd8ff' : '#575d6d' }}
            title={clipRange ? `paste ${clipText} once, its start at the playhead  Ctrl-V` : clipKeys && hasClipKeys() ? `paste ${clipKeys.keys} keys with the first one at the playhead${clipKeys.tracks > 1 ? ' (back onto their own tracks)' : ' (onto the selected track)'}  Ctrl-V` : 'nothing copied yet'}
            onClick={() => { const A = E.A; if (!A || !hasClipKeys()) return; const pasted = pasteKeysAt(secondsToBeat(A, now()), sel, kfSnap); if (pasted.length) selectWrittenKeys(pasted); }}>PASTE</div>
          {multiN > 0
            ? <div className="sn-fbtn del" data-help={`Delete the ${multiN} selected keys from every lane they are on, in one undo step.`} data-help-shortcut="Delete"
              onClick={() => { deleteKeys(kfUi.multi); kfUi.multi = new Set(); kfUi.keySel = null; }}>DELETE {multiN}</div>
            : <div className="sn-fbtn del" data-help={sel ? `Remove every key from ${sel.name.trim() || 'the selected lane'} — the whole song, not just the view — in one undo step. Select keys first to delete only those.` : 'Select a lane first — this removes every key on it in one undo step.'}
              onClick={() => { if (sel) { clearKeys(sel); pruneKfSelection(); } }}>CLEAR</div>}
        </>}
        <div className="sn-fbtn" title="a new, empty lane" data-help-title="Add track"
          data-help={soloGroup ? `Add an empty keyframe lane at the end of ${groupPath(soloGroup.id)} (the group shown alone) and select it — name it and give it an OSC address to route it. One undo step.` : "Add an empty keyframe lane at the bottom of this song's lanes and select it — name it and give it an OSC address to route it. One undo step."}
          onClick={() => {
            // a group shown alone takes the new lane (anywhere else it would be out of sight) — unless it is LOCKED
            const into = soloGroup && !groupFlaggedBy(soloGroup.id, 'locked') ? soloGroup.id : undefined;
            const tr = addTrack(into);
            setKfSel(tr.id);
          }}>+ TRACK</div>
        <div className="sn-fbtn" data-help-title="Add a color"
          data-help={`Add a color parameter${soloGroup ? ` to ${groupPath(soloGroup.id)} (the group shown alone)` : ''} — red, green, blue and alpha lanes under a color strip — and select it, so the color picker opens. Route it like any parameter. One undo step.`}
          onClick={() => {
            const made = addColorParameter(soloGroup && !groupFlaggedBy(soloGroup.id, 'locked') ? soloGroup.id : undefined);
            if (made) { setKfSel(made.components[0].scalarTrackId); pruneKfSelection(); if (kfRevealParameter(made.id)) refreshKeyframes(); }
          }}>+ COLOR</div>
        <div className="sn-fbtn" style={{ color: '#7dd8ff' }} data-help-title={groupPicked.length ? `New group of ${plural(groupPicked.length, 'lane')}` : 'New group'}
          data-help={groupPicked.length
            ? `Put the ${plural(groupPicked.length, 'ticked lane')} (each with the rest of its parameter) in a new group, where the first of them is — inside the group they all share, if any — and put the cursor in its name. Names, addresses, routes and exports stay as they are. One undo step.`
            : `Make a new, empty group${soloGroup ? ` inside ${groupPath(soloGroup.id)}` : ''} and put the cursor in its name (LIGHTING, VIDEO, one per app…). Fill it by dragging a lane's dot onto its header, or with MOVE TO GROUP in a lane's dialog — or tick lanes (+ on their rows) first. One undo step.`}
          onClick={() => {
            const g = createGroup(groupPicked.length ? { laneIds: groupPicked } : { parent: soloGroup && !groupFlaggedBy(soloGroup.id, 'locked') ? soloGroup.id : null });
            if (g) { setPicked([]); focusGroupName(g.id); }
          }}>+ GROUP{groupPicked.length ? ` (${groupPicked.length})` : ''}</div>
        <div className="sn-fbtn del" title={selOwner && selOwner.group.components.length > 1 ? 'a component of a vector cannot go alone: ungroup it (✕ on the header) or delete the whole parameter' : 'delete the selected lane'}
          data-help={selOwner && selOwner.group.components.length > 1 ? undefined : sel ? `Delete ${sel.name.trim() || 'the selected lane'} with its keys, in one undo step. Routes that read it are named in the log and send nothing until they get a new source.` : 'Select a lane first — this deletes it with its keys.'}
          onClick={() => { if (!sel) return; const id = sel.id; const next = deleteTrack(id); if (next !== id) useApp.getState().setKfSelAuto(next); if (!E.kfTracks.some((t) => t.id === id)) warnRoutesLosingSource(['kf:' + id]); pruneKfSelection(); }}>DEL TRACK</div>
        {selOwner && selOwner.group.components.length > 1 && <div className="sn-fbtn del" title={`delete ${selOwner.group.label} with its ${selOwner.group.components.length} lanes`} onClick={() => { const ids = selOwner.group.components.map((c) => c.scalarTrackId); deleteParameter(selOwner.group.id); warnRoutesLosingSource(ids.filter((id) => !E.kfTracks.some((t) => t.id === id)).map((id) => 'kf:' + id)); useApp.getState().setKfSelAuto(E.kfTracks[0]?.id ?? null); }}>DEL PARAMETER</div>}
        {groupKinds.map((kind) => (
          <div key={kind} className="sn-fbtn" style={{ color: '#7dd8ff' }} title={`group the ${livePicked.length} ticked lane${livePicked.length === 1 ? '' : 's'}, in the order they were ticked, as one ${kind} — the lanes keep their ids, keys, names and routes`}
            onClick={() => { const first = E.kfTracks.find((t) => t.id === livePicked[0]); if (groupLanes({ kind, label: first?.name.trim() || `Parameter ${E.paramGroups.length + 1}`, trackIds: livePicked })) setPicked([]); }}>GROUP AS {kind.toUpperCase()}</div>
        ))}
        <div className="cbtn" title="open CURVE LAB beside KEYFRAMES: drag any of its shapes onto a segment (reshapes it) or onto a lane (stamps it) — the right-click dialog has the common ones as SHAPES too" onClick={() => openPanelBeside('curves')}>CURVE LAB…</div>
        <div className="cbtn" title="the audio team sent a re-cut of this song: take the lanes, eases, parameters and Notch identities made on the old file and land them on the same music here - where the two recordings line up is measured from the audio" onClick={() => openTransfer()}>TRANSFER WORK…</div>
        <div className="cbtn cyan" title="read a Notch block's exposed parameters (static inspection — the block is never loaded) and create named lanes for them" onClick={() => openNotchBrowser()}>NOTCH PARAMETERS…</div>
        <div className="cbtn pink" title="opens the LIGHTACT BRIDGE panel: every song's lanes → the controls of its LightAct timeline, and one export for the whole show (a verified backup first, then a new project beside the original)" onClick={() => { const { w, h } = wsSize(); useApp.getState().addPanel('lightact', w, h); }}>EXPORT TO LIGHTACT…</div>
        <div className="sn-out" title={footHint}>{footHint}</div>
      </div></div>
    </>
  );
}

function tangentEnds(tr: KfTrack, key: KfPoint): { key: KfPoint; i: number; end: 0 | 1 }[] {
  const ki = tr.keys.indexOf(key), out: { key: KfPoint; i: number; end: 0 | 1 }[] = [];
  if (ki < 0) return out;
  for (const end of [0, 1] as const) { const i = end === 0 ? ki : ki - 1; if (canBend(tr, i) && tr.keys[i + 1][0] - tr.keys[i][0] >= CUT_UNIT_BEATS) out.push({ key: tr.keys[i], i, end }); }
  return out;
}
function tangentText(tr: KfTrack, key: KfPoint): string {
  const ends = tangentEnds(tr, key);
  const value = (end: 0 | 1) => { const t = ends.find(e => e.end === end); return t ? slopesOfMode(t.key[2], tr.smooth)![end].toFixed(2) : '–'; };
  return `ease · in ${value(1)} · out ${value(0)}`;
}
