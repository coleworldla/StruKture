import { beatToSeconds, secondsToBeat, songBarCounter } from './tempoMap';
/**
 * KEYFRAMES view habits: the GRID division, SNAP with its log line, and FOLLOW — the view paging along with the
 * playhead while playing zoomed in, held while anything is being laid under the pointer and suspended once the
 * view is moved by hand off the playhead. Z frames the KEYFRAMES range (else the selection, else the loop, else the
 * section at the playhead, else the whole song), PgUp / PgDn jump section to section and Shift+PgUp / Shift+PgDn make
 * the previous / next section the range — the playhead while paused, only the view while playing, chasing timecode or
 * while a FILLER runs [0.58.0]; none of them moves anything under a held pointer gesture. Everything here is read at
 * call time: this module sits in the engine's import cycle
 * (tick calls kfFollow every frame) and must read nothing from it while it loads.
 */
import { create } from 'zustand';
import { E } from './state';
import { activeKfRange, kfClamp, kfUi, rangeLabelOf, selectedKeys, setKfRange } from './drawKf';
import { totalBeats } from './notes';
import { refreshKeyframes } from './keyframes';
import { seekTo, useTransport } from './clock';
// the playhead — a running FILLER's place in its loop [0.58.0]
import { engineNow as now, fillerRunning } from './fillers';
import { handTimedPos } from './handTimed';
import { tcChasing } from './timecode';
import { clampEditorOffset, clampEditorZoom } from './editorZoom';
import { SECTION_EDGE_EPS as EDGE_EPS, sectionSpans, sectionStarts, songEndBeat, type SectionEdge, type SectionSpan } from './kfGen/anchors';
import { MIN_SPAN_BEATS } from './kfGen/span';
import { barBeatOf } from './songTime';
import type { Analysis } from './analysis';
import { useGenerator } from './generator';
import { kfGridOf } from './kfGrid';
import { useApp } from '@/store/app';
import { setKfPrefs, usePrefs, type KfMagnets } from '@/persist/prefs';
import { log } from '@/log/log';

/** The GRID division in beats (½ until a device picks another). */
export function kfGridDiv(): number {
  return kfGridOf(usePrefs.getState().kfGrid).div;
}

/** SNAP TO ▾ targets as the chip and the logs name them, in menu order. */
export const KF_MAGNET_NAMES: Readonly<Record<keyof KfMagnets, string>> = {
  keys: 'KEYS', playhead: 'PLAYHEAD', section: 'SECTIONS', loop: 'LOOP I/O', cues: 'CUES', hits: 'HITS',
};

/** The ticked SNAP TO targets by name, in menu order. */
export function kfMagnetNames(m: KfMagnets = usePrefs.getState().kfMagnets): string[] {
  return (Object.keys(KF_MAGNET_NAMES) as (keyof KfMagnets)[]).filter((k) => m[k]).map((k) => KF_MAGNET_NAMES[k]);
}

// ---------- FOLLOW ----------

/** FOLLOW as the chip shows it: paused by a hand-moved view (`FOLLOW ‖`), or held by a gesture under way. Set only on change. */
export const useKfFollowState = create<{ suspended: boolean; held: boolean }>(() => ({ suspended: false, held: false }));

/**
 * The KEYFRAMES panel's own holds (a press past the dead zone, a lane resize, a middle-pan, a CURVE LAB drag).
 * `var`: a panel may register while the cycle is still loading, before this module's body has run.
 */
// eslint-disable-next-line no-var
var holdFn: (() => boolean) | null | undefined;
let suspended = false;
let wasPlaying = false;
/** The playhead (s) the frame loop last handed kfFollow — what a hand-moved view is judged against, so the move that
 * starts a suspension and the frame that ends it read the same playhead. Null before the first frame. */
let lastT: number | null = null;

/** Whether the playhead at `t` (s) is in the KEYFRAMES view; at FIT (zoom ≤ 1) the whole song is. */
function playheadInView(A: Analysis, t: number): boolean {
  if (E.kfZoom <= 1) return true;
  const bt = secondsToBeat(A, t);
  return bt >= E.kfOff && bt <= E.kfOff + totalBeats() / E.kfZoom;
}

function setFollowState(next: { suspended?: boolean; held?: boolean }): void {
  const cur = useKfFollowState.getState();
  if ((next.suspended === undefined || next.suspended === cur.suspended) && (next.held === undefined || next.held === cur.held)) return;
  useKfFollowState.setState(next);
}

/** The panel registers what holds FOLLOW besides the gestures kfUi knows about; null lets go. */
export function setFollowHold(fn: (() => boolean) | null): void {
  holdFn = fn;
}

/**
 * A pointer gesture under way that maps the pointer through the live view: a key drag, a marquee, a DRAW stroke (it
 * replaces every key between its ends), a bend, a box stretch. Moving the view under one writes or selects where the
 * pointer never was — FOLLOW holds for it, and Z and PgUp / PgDn leave the view where it is. And a lane's height held by
 * its grip: like each of those it owns the undo step it took until it lets go (let go where it began, or taken back by
 * Ctrl+Z, it gives that step back). And the BEND slider's thumb held (kfUi.slider): its press took a step it judges when
 * the thumb lets go, given back when it lets go where it began. So the keys that edit or take a step, Esc, redo, a save
 * and the autosave (project.ts) wait for every one of them — the slider was not held here: Ctrl+S with its thumb held
 * saved the bend the hand was passing through, and the thumb let go where it began then gave its step back with the
 * project reading as saved; Esc cleared the selection or closed the dialog under it, and its step was never judged.
 * And a KEYFRAMES range being painted (kfUi.rangePaint, a Shift-drag on the band or the music strip) [0.25.0]: it takes no
 * step, but it maps the pointer through the live view too — a page turned under it paints a range the hand never
 * crossed, and a copy, a cut, a Delete or a paste under it acts on the range it is about to replace. Ctrl+Z lets go of it.
 * And the color picker held (kfUi.color) [0.65.0]: its color, or its take, is judged when it lets go.
 */
export function kfGestureHeld(): boolean {
  return !!(kfUi.drag || kfUi.marquee || kfUi.stroke || kfUi.bend || kfUi.tangent || kfUi.boxDrag || kfUi.resize || kfUi.slider || kfUi.color || kfUi.rangePaint);
}

/**
 * True while turning the page would write or select somewhere the pointer is not: a gesture under way (kfGestureHeld),
 * the panel's own holds, the right-click dialog, and the GENERATOR on screen with RANGE = VIEW (it reads the view at APPLY).
 */
export function followHeld(): boolean {
  // (a color being recorded maps nothing through the view: the page turns under it, so the user sees what they record)
  if (kfGestureHeld() && !kfUi.color?.recording) return true;
  let held = false;
  try { held = !!holdFn?.(); } catch { held = true; }    // a hold that cannot answer holds: never turn the page under a gesture
  if (held) return true;
  if (useApp.getState().kfMenu) return true;
  return useGenerator.getState().rangeMode === 'view' && typeof document !== 'undefined' && !!document.querySelector('[data-panel-key="generator"]');
}

/**
 * Called by the frame loop every frame (playing or not). Zoomed in with FOLLOW on and the playhead out of view,
 * the view pages so the playhead sits 10 % in — unless held, or suspended by a hand-moved view until the playhead
 * is back in view (FIT included: the whole song is on screen) or play starts again. True when it moved `E.kfOff`
 * (the canvas needs a redraw).
 */
export function kfFollow(t: number, playing: boolean): boolean {
  lastT = t;
  if (!playing) { wasPlaying = false; setFollowState({ held: false }); return false; }
  if (!wasPlaying) { wasPlaying = true; if (suspended) { suspended = false; setFollowState({ suspended: false }); } }
  const A = E.A;
  if (!usePrefs.getState().kfFollow || !A) { setFollowState({ held: false }); return false; }
  const inView = playheadInView(A, t);
  if (suspended) {
    if (inView) suspended = false;
    setFollowState({ suspended, held: false });
    return false;
  }
  if (E.kfZoom <= 1) { setFollowState({ held: false }); return false; }
  const held = followHeld();
  setFollowState({ held });
  if (held || inView) return false;
  E.kfOff = secondsToBeat(A, t) - (totalBeats() / E.kfZoom) * 0.1;
  kfClamp();
  return true;
}

/**
 * A view change made by hand (wheel pan or zoom, middle-drag, Z, FIT, 4 BEATS, + / −, the scroll bar, PgUp / PgDn
 * view jumps) — called once the view has moved. While playing with FOLLOW on, a move that leaves the playhead off
 * screen pauses FOLLOW, with one log line, until the playhead is back in view or play starts again. A move that keeps
 * the playhead on screen pauses nothing: FOLLOW pages as usual once it leaves, so a wheel tick zoomed in around the
 * playhead neither logs nor flips the chip to FOLLOW ‖ and back on the next frame. Nothing while already paused.
 */
export function kfViewChangedByHand(): void {
  if (suspended || !usePrefs.getState().kfFollow || !useTransport.getState().playing) return;
  const A = E.A;
  if (!A || playheadInView(A, lastT ?? now())) return;
  suspended = true;
  wasPlaying = true;       // this play is under way: the next frame is no "play started again"
  setFollowState({ suspended: true, held: false });
  log('info', 'keyframes', 'view FOLLOW paused — you moved the view; it picks up when the playhead is back in view or play starts again');
}

/** The FOLLOW chip. Never a bare "FOLLOW" in the log: FOLLOW is also timecode chasing. */
export function setKfFollowLogged(on: boolean): void {
  setKfPrefs({ kfFollow: on });
  suspended = false;
  setFollowState({ suspended: false, held: false });
  log('info', 'keyframes', on ? 'view FOLLOW on — KEYFRAMES pages along with the playhead when zoomed in' : 'view FOLLOW off — the view stays where you leave it');
}

// ---------- SNAP ----------

/** SNAP on / off (the chip and G): the live switch, the device pref, and a log line naming the grid and the ticked targets. */
export function setKfSnapLogged(on: boolean): void {
  useApp.getState().setKfSnap(on);
  setKfPrefs({ kfSnap: on });
  if (!on) { log('info', 'keyframes', 'SNAP off — free placement (the 1/1000-beat grid)'); return; }
  const p = usePrefs.getState();
  const targets = kfMagnetNames(p.kfMagnets);
  log('info', 'keyframes', `SNAP on · ${kfGridOf(p.kfGrid).label} grid${targets.length ? ` + ${targets.join(', ')}` : ''}`);
}

// ---------- Z (frame) and PgUp / PgDn (section jumps) ----------

/** The section edges (on the bar lines the ruler draws) live with the other anchors [0.25.0]: Z, PgUp / PgDn and the magnet read the same ones. */
export { sectionStarts } from './kfGen/anchors';
export type { SectionEdge } from './kfGen/anchors';

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

const VIEW_HELD = 'view stays while the pointer holds a gesture';

/** Z or PgUp / PgDn pressed under a held gesture (kfGestureHeld): the line saying why the view stays. Returns it. */
export function logViewHeld(): string {
  log('info', 'keyframes', VIEW_HELD);
  return VIEW_HELD;
}

/**
 * `bar 33` or `bars 33–35`, numbered by `barOf`: for KEYS the bar their BAR.BEAT readout names (songTime.barBeatOf,
 * read at the key — a key rounded down onto a marker's downbeat off the 1/1000 grid is beat 1 of the marker's bar,
 * where songBarCounter at the key's beat said the bar before); for section edges, drawn lines, the ruler's own count.
 */
function barsText(barOf: (beat: number) => number, from: number, to: number): string {
  const a = barOf(from), b = barOf(Math.max(from, to));
  return a === b ? `bar ${a}` : `bars ${a}–${b}`;
}

/** The section holding beat `b`: from its edge to the next one (the last runs to the song's end); null before the first. */
function sectionAt(A: Analysis, b: number): { from: number; to: number; name: string } | null {
  const edges = sectionStarts(A);
  let i = -1;
  for (let j = 0; j < edges.length; j++) if (edges[j].beat <= b + 1e-6) i = j;
  return i < 0 ? null : { from: edges[i].beat, to: edges[i + 1]?.beat ?? totalBeats(), name: edges[i].name };
}

/**
 * Frame the beats `from`…`to`: their span, at least four beats and four GRID divisions (one key, or one cut, is
 * centred in a readable stretch — a BAR grid frames four bars), padded 10 % on each side, kept inside the song. A view
 * change made by hand: refreshKeyframes only (never saved, never an unsaved mark), and while playing with FOLLOW on it
 * pauses FOLLOW when the playhead is left off screen.
 */
export function kfFrameBeats(from: number, to: number): void {
  const beats = totalBeats();
  const lo = Math.min(from, to), hi = Math.max(from, to);
  const span = Math.max(hi - lo, 4, 4 * kfGridDiv());
  const padded = span * 1.2;
  E.kfZoom = clampEditorZoom(beats / padded, beats);
  E.kfOff = clampEditorOffset((lo + hi) / 2 - padded / 2, beats, E.kfZoom);
  refreshKeyframes();
  kfViewChangedByHand();
}

/**
 * Z: frame the KEYFRAMES range first [0.25.0] — 'view · framed the range CHORUS 2 (bars 33–40)'; with none (a range and
 * a key selection never exist together) the selected keys; with none, the loop when one is set, else the section under
 * the playhead (bar-aligned edges), else the whole song. Logs and returns what it did — 'view · framed 3 keys · bars
 * 33–35', 'view · framed the loop', 'view · framed CHORUS 2 (bars 33–40)' (the bars the section holds), 'view · the
 * whole song'. No undo step. Under a held pointer gesture (kfGestureHeld) the view stays, and the line says so. (A range
 * a tempo edit left behind is let go here, and said so, before the rest frames as if there were none.)
 */
export function kfFrameSelection(): string {
  if (kfGestureHeld()) return logViewHeld();
  const A = E.A;
  const range = activeKfRange();
  if (range) {
    kfFrameBeats(range.from, range.to);
    const name = range.label.trim();
    const line = `view · framed the range${name ? ` ${name}` : ''} (${rangeLabelOf({ from: range.from, to: range.to, label: '' }, A)})`;
    log('info', 'keyframes', line);
    return line;
  }
  const keys = selectedKeys();
  let line: string;
  if (keys.length) {
    // (a loop, not Math.min(...): a 200k-key selection would overflow the call stack)
    let lo = Infinity, hi = -Infinity;
    for (const k of keys) { if (k[0] < lo) lo = k[0]; if (k[0] > hi) hi = k[0]; }
    kfFrameBeats(lo, hi);
    line = `view · framed ${plural(keys.length, 'key')}${A ? ` · ${barsText((b) => barBeatOf(A, b).bar, lo, hi)}` : ''}`;
  } else {
    const { loopA, loopB } = useTransport.getState();
    const sec = A ? sectionAt(A, secondsToBeat(A, now())) : null;
    if (A && loopA != null && loopB != null && loopA < loopB) {
      kfFrameBeats(secondsToBeat(A, loopA), secondsToBeat(A, loopB));
      line = 'view · framed the loop';
    } else if (A && sec) {
      kfFrameBeats(sec.from, sec.to);
      line = `view · framed ${sec.name} (${barsText(songBarCounter(A), sec.from, Math.max(sec.from, sec.to - EDGE_EPS))})`;
    } else {
      E.kfZoom = 1; E.kfOff = 0;
      refreshKeyframes();
      kfViewChangedByHand();
      line = 'view · the whole song';
    }
  }
  log('info', 'keyframes', line);
  return line;
}

/**
 * PgDn / PgUp (`dir` +1 / −1): the next / previous section start (sectionStarts, plus the song's start). Paused with no
 * timecode engine chasing, the PLAYHEAD goes there — the first edge more than 1/1000 beat past it, so a playhead
 * exactly on a section start goes to the following one — and the view pages to it when it is off screen:
 * 'playhead › CHORUS 2 · bar 33'. Playing, or chasing timecode, only the VIEW moves: the edge after the view's 10 %
 * mark goes to that mark (a hand-moved view: FOLLOW pauses), 'view › CHORUS 2 · bar 33 (the playhead plays on)' — a
 * stray PageDown from a clicker never seeks the rig or breaks a chase. `timeStamp` is the key's own (paused, that is
 * the playhead). Returns whether it jumped; nothing to jump to logs 'no section after this' / 'no section before
 * this'. No undo step, no unsaved mark. Under a held pointer gesture (kfGestureHeld) nothing moves — neither the
 * view nor the playhead — and the log says why. While a FILLER runs [0.58.0] only the view moves, as while playing: its
 * playhead is its own clock's place in the loop, which no seek moves.
 */
export function kfJumpSection(dir: 1 | -1, timeStamp?: number): boolean {
  if (kfGestureHeld()) { logViewHeld(); return false; }
  const A = E.A;
  if (!A) return false;
  const edges = sectionStarts(A);
  if (!edges.length || edges[0].beat >= EDGE_EPS) edges.unshift({ beat: 0, name: 'the song start', bar: songBarCounter(A)(0) });
  const none = () => { log('info', 'keyframes', dir > 0 ? 'no section after this' : 'no section before this'); return false; };
  kfClamp();
  const beats = totalBeats();
  const span = beats / E.kfZoom;
  const filler = fillerRunning();
  if (useTransport.getState().playing || tcChasing() || filler) {
    if (E.kfZoom <= 1) {
      log('info', 'keyframes', filler
        ? 'the whole loop is in view — while a FILLER runs PgUp / PgDn only move the view (the playhead plays on)'
        : 'the whole song is in view — while playing or chasing timecode PgUp / PgDn only move the view (the playhead plays on)');
      return false;
    }
    const ref = E.kfOff + 0.1 * span;
    const cands = dir > 0 ? edges.filter((e) => e.beat > ref + EDGE_EPS) : edges.filter((e) => e.beat < ref - EDGE_EPS).reverse();
    for (const e of cands) {
      const off = clampEditorOffset(e.beat - 0.1 * span, beats, E.kfZoom);
      if (Math.abs(off - E.kfOff) < 1e-9) continue;       // the view is at the song's end (or start) already: it cannot go there
      E.kfOff = off;
      refreshKeyframes();
      kfViewChangedByHand();
      log('info', 'keyframes', `view › ${e.name} · bar ${e.bar} (the playhead plays on)`);
      return true;
    }
    return none();
  }
  const ref = secondsToBeat(A, handTimedPos(timeStamp));
  let target: SectionEdge | undefined;
  if (dir > 0) target = edges.find((e) => e.beat > ref + EDGE_EPS);
  else for (let i = edges.length - 1; i >= 0 && !target; i--) if (edges[i].beat < ref - EDGE_EPS) target = edges[i];
  if (!target) return none();
  seekTo(beatToSeconds(A, target.beat));
  if (target.beat < E.kfOff || target.beat > E.kfOff + span) {
    E.kfOff = target.beat - 0.1 * span;
    kfClamp();
    refreshKeyframes();
  }
  log('info', 'keyframes', `playhead › ${target.name} · bar ${target.bar}`);
  return true;
}

/** '0.4 beat', '1.6 beats' — a distance in beats on the 1/1000 grid. */
function beatsApart(d: number): string {
  const b = Math.round(Math.abs(d) * 1000) / 1000;
  return `${b} beat${b > 1 ? 's' : ''}`;
}

/**
 * The note a range from a section carries when SNAP put an edge on the bar more than 0.05 beat from the section's own
 * time: '— CHORUS 2 starts 1.6 beats before its bar line; SNAP put the range on the bar (G: the section's own time)'
 * (else the end, where the next section starts off the bar); nothing when neither edge moved that far.
 */
function snapNote(s: SectionSpan): string {
  const tail = "SNAP put the range on the bar (G: the section's own time)";
  const dFrom = s.rawFrom - s.from, dTo = s.rawTo - s.to;
  if (Math.abs(dFrom) > 0.05) return ` — ${s.name} starts ${beatsApart(dFrom)} ${dFrom < 0 ? 'before' : 'after'} its bar line; ${tail}`;
  if (Math.abs(dTo) > 0.05) return ` — ${s.name} ends ${beatsApart(dTo)} ${dTo < 0 ? 'before' : 'after'} its bar line; ${tail}`;
  return '';
}

/**
 * Shift+PgDn / Shift+PgUp (`dir` +1 / −1) [0.25.0]: the next / previous section becomes the KEYFRAMES range — a section as
 * KEYFRAMES draws it (anchors.sectionSpans: on the bar with SNAP, at its own time on the 1/1000 grid without; merged
 * slivers and the pickup before the first section are none). Reckoned from the range when there is one — the first
 * section starting after the range's start, the last starting before it (from inside a section, PgUp's rule: its own
 * start) — else from the playhead, as PgUp / PgDn reckon it (`timeStamp` is the key's own: while playing, the beat
 * heard when it went down). Then the playhead or the view moves as PgUp / PgDn move them: paused with no timecode engine
 * chasing, the PLAYHEAD goes to the section's start and the view pages to it when it is off screen; playing or chasing,
 * only the VIEW — the start at its 10 % mark (a hand-moved view: FOLLOW pauses; with the whole song in view nothing
 * moves) — never a seek under the rig; a running FILLER is as playing [0.58.0]. Logs 'range · CHORUS 2 · bars 33–40
 * (beats 128–160) · playhead › bar 33' (with the SNAP note when the bar is more than 0.05 beat from the section's own
 * time). The range is view state: no undo step, no unsaved mark. Nothing to step to logs 'no section after this' / 'no
 * section before this'; under a held pointer gesture (kfGestureHeld) nothing changes and the log says why. Returns
 * whether it set a range.
 */
export function kfRangeStep(dir: 1 | -1, timeStamp?: number): boolean {
  if (kfGestureHeld()) { logViewHeld(); return false; }
  const A = E.A;
  if (!A) return false;
  const snap = useApp.getState().kfSnap;
  const end = songEndBeat(totalBeats());
  const spans = sectionSpans(A, snap)
    .filter((s) => !s.empty && Math.min(s.to, end) - s.from >= MIN_SPAN_BEATS - 1e-9)
    .sort((a, b) => a.from - b.from);
  const range = activeKfRange();
  const ref = range ? range.from : secondsToBeat(A, handTimedPos(timeStamp));
  let target: SectionSpan | undefined;
  if (dir > 0) target = spans.find((s) => s.from > ref + EDGE_EPS);
  else for (let i = spans.length - 1; i >= 0 && !target; i--) if (spans[i].from < ref - EDGE_EPS) target = spans[i];
  if (!target) { log('info', 'keyframes', dir > 0 ? 'no section after this' : 'no section before this'); return false; }
  if (!setKfRange({ from: target.from, to: Math.min(target.to, end), label: target.name, source: 'section' })) return false;
  const r = kfUi.range!;
  const bar = songBarCounter(A)(r.from);
  kfClamp();
  const beats = totalBeats();
  const span = beats / E.kfZoom;
  let moved: string;
  const filler = fillerRunning();
  if (useTransport.getState().playing || tcChasing() || filler) {
    // the view only (PgUp / PgDn's rule): the section's start at the view's 10 % mark — at FIT the whole song is in view
    if (E.kfZoom > 1) {
      const off = clampEditorOffset(r.from - 0.1 * span, beats, E.kfZoom);
      if (Math.abs(off - E.kfOff) >= 1e-9) { E.kfOff = off; refreshKeyframes(); kfViewChangedByHand(); }
      moved = `view › bar ${bar} (the playhead plays on)`;
    } else moved = `the whole ${filler ? 'loop' : 'song'} is in view (the playhead plays on)`;
  } else {
    seekTo(beatToSeconds(A, r.from));
    if (r.from < E.kfOff || r.from > E.kfOff + span) {
      E.kfOff = r.from - 0.1 * span;
      kfClamp();
      refreshKeyframes();
    }
    moved = `playhead › bar ${bar}`;
  }
  const fmt = (b: number) => String(Math.round(b * 1000) / 1000);
  log('info', 'keyframes', `range · ${rangeLabelOf(r, A)} (beats ${fmt(r.from)}–${fmt(r.to)}) · ${moved}${snap ? snapNote(target) : ''}`);
  return true;
}
