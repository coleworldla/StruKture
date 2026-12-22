import { useEffect } from 'react';
import { setLoopIn, setLoopOut, toggleLoop, togglePlay } from '@/engine/clock';
import { toggleSnSnap, clearMultiSel, deleteNote, deleteNotes, discardLastUndo, pushUndo, setSnSolo, totalBeats, undoTop } from '@/engine/notes';
import { hasStrip } from '@/engine/kfColor';
import { keyColorHere } from '@/engine/kfColorHand';
import { ownerOfTrack } from '@/engine/parameterGroups';
import { addKeyAtPlayhead, bumpKeyframes, deleteKeys, findTrack, refreshKeyframes } from '@/engine/keyframes';
import { showOnlyGroup } from '@/engine/kfGroupView';
import { activeKfRange, expandLane, keySelResolved, kfSelectionChanged, kfUi, selectedKeys, selectKey, setKfRange } from '@/engine/drawKf';
import { BEND_KEY_STEP, BEND_KEY_STEP_SHIFT, bendBy, bendsAtStart, bendStartsFor, INTERP_MODES, keyOrder, keysByTrack, keyStarts, modeTargetsFor, nudgeKeys, restoreBends, setSegmentModes, sortKeepingOrder } from '@/engine/kfEdit';
import type { BendStart, KeyStart } from '@/engine/kfEdit';
import { easeClipboard, easeLabel, pasteEase } from '@/engine/easeClip';
import { kfFrameSelection, kfGestureHeld, kfGridDiv, kfJumpSection, kfRangeStep, logViewHeld, setKfSnapLogged } from '@/engine/kfView';
import { gridSnapBeat } from '@/engine/kfSnap';
import { handTimedPos } from '@/engine/handTimed';
import { dropCueOnLane, laneForKey } from '@/engine/cueLanes';
import { isCurveDragging } from './curveDrag';
import { isMoveDragging } from './moveDrag';
import { edit, withLinked } from './KfMenus';
import type { KfPoint, KfTrack } from '@/engine/state';
import { E, trackLabel } from '@/engine/state';
import { useApp } from '@/store/app';
import { log, logRepeat } from '@/log/log';
import { isStandbyNow } from '@/engine/backupGate';
import { standbyAllowsKey, standbyTransportKey, STANDBY_EDIT_LINE, STANDBY_MENU_LINE } from '@/engine/standbyPolicy';
import { setUiScale, stepUiScale } from './uiScale';
import { newProject, openProject, saveProject, saveProjectAs } from '@/engine/project';
import { jumpWord } from '@/engine/lyrics';
import { FILLER_CUE_REFUSED, fillerIsActiveEntry } from '@/engine/fillers';
import { selectedNoteIds } from '@/engine/noteClipboard';
import { editClipboard, editRange, editRedo, editScope, editSelectAll, editUndo, kfShown, notePanelActivity, resetActivePanel } from './editCommands';
import { endKeyBursts, keyBursts, type GridLay } from './keyBursts';
import { openShortcuts } from './KeyboardShortcutsDialog';
import { closeRouteMenu, useRouteMenu } from './routeMenuStore';

/**
 * Global shortcuts: Space play/pause · M add cue · I/O loop in/out · L loop ·
 * Delete/Backspace remove selected key · Esc cancel MIDI learn / close popovers ·
 * Ctrl/Cmd-Z undo · Ctrl-Shift-Z, Cmd-Shift-Z and Ctrl-Y redo · Ctrl-S save ·
 * Ctrl-Shift-S save as · Ctrl-O open · Ctrl-N new. Ignored while typing in a field.
 * Undo, redo, the clipboard and select all are editCommands.ts — the same actions the Edit menu runs.
 * KEYFRAMES in front (not behind an app dialog, the right-click dialog or a CURVE LAB drag): ← → nudge by the GRID
 * division, ↑ ↓ the values, 1–5 set the selected keys' segments' interpolation, Ctrl-↑ / Ctrl-↓ bend them,
 * Ctrl-Shift-V / Ctrl-Alt-V PASTE EASE, Z frames the range (else the selection), PgUp / PgDn jump section to section,
 * Shift+PgUp / Shift+PgDn make the previous / next section the KEYFRAMES range, G is SNAP. With a KEYFRAMES range
 * [0.25.0], Ctrl-C / Ctrl-X / Ctrl-V and Delete act on it (editCommands.editRange) and Esc lets go of it before the keys.
 * One undo step per burst of arrow presses on the same selection along one axis, and per burst of bends: the runs
 * live in keyBursts.ts, where undo and redo end them, and a step taken in between ends them too. Z, the jumps and G
 * move the view or a habit only: no undo step, no unsaved mark — and under a held pointer gesture Z and the jumps
 * leave the view where it is. Under a held pointer gesture every key that would edit keys, take an undo step or save,
 * and Esc, waits for it too (heldBack); Ctrl+Z takes a canvas gesture back (the BEND slider's thumb is let go, or moved
 * back to where it began — the line says so).
 */

/** A lane's name for a step's label: its own, else "Track N" as the list shows it. */
const laneName = (tr: KfTrack) => trackLabel(tr, E.kfTracks.indexOf(tr));
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
/** ` (1 cut left alone)` — the cuts a mode, bend or ease leaves as they are; nothing when there are none. */
const cutsNote = (cuts: number) => (cuts ? ` (${plural(cuts, 'cut')} left alone)` : '');

/** `nudge · 3 keys · Dimmer` — the lane's name, or how many lanes when the keys sit on several. */
function nudgeLabel(keys: readonly KfPoint[]): string {
  const lanes = keysByTrack(E.kfTracks, keys).map((x) => x.tr);
  return `nudge · ${keys.length} key${keys.length === 1 ? '' : 's'} · ${lanes.length === 1 ? laneName(lanes[0]) : `${lanes.length} lanes`}`;
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;

/**
 * A run's undo step, taken as it begins: the step itself, by identity (notes.undoTop right after the push), so the run
 * goes on only while it is still the top one and, back where it began, gives back that step and no other. Null when
 * no step was taken (the snapshot failed): then nothing is ever given back.
 */
function pushRunStep(label: string): object | null {
  const below = undoTop();
  pushUndo({ label });
  const top = undoTop();
  return top !== below ? top : null;
}

/** Give back a run's own step — only while it is the top one. */
function discardRunStep(own: object | null): void {
  if (own && undoTop() === own) discardLastUndo();
}

/**
 * A key that would edit keys, take an undo step or save — or Esc — pressed while a KEYFRAMES pointer gesture is held
 * (kfGestureHeld: a key drag — from the press on — a marquee, a DRAW stroke, a bend, a box stretch, a lane resize, the
 * BEND slider's thumb): kept from the page, and nothing done. The gesture owns the top of the history until it lets
 * go — a drag let go where it began, and Ctrl+Z mid-gesture, give back the step on top — so a mode, a bend, an ease, a
 * nudge, a paste or a cue that pushed its own step on top of the drag's was given back in its place, the drag's step
 * stayed, and Ctrl+Z brought back a place the hand was only passing through. What such a key reads is that passing
 * place too: the dragged key sitting on its neighbour read as a cut, and 4 eased the segment arriving at it; a copy or
 * a save kept it. Redo waits the same way (the gesture goes on; a drag let go where it began gives its step back and
 * the redo with it) — only Ctrl+Z, which takes the gesture back, acts. Esc waits too: it cleared the selection a drag
 * or a marquee was working on, put the pencil down mid-stroke, and closed the KEY dialog under a held BEND slider. Said
 * once a press, not on auto-repeat — with the way out the gesture held has (heldWayOut). True when the key was held back.
 */
function heldBack(e: KeyboardEvent, what: string): boolean {
  if (!kfGestureHeld()) return false;
  e.preventDefault();
  if (!e.repeat) log('info', 'keyframes', `${what}: not while the pointer holds a gesture — ${heldWayOut()}`);
  return true;
}

/**
 * What ends the gesture held, as heldBack says it: let go — and Ctrl+Z takes a canvas gesture back (a key drag, a
 * marquee, a stroke, a bend, a box stretch, a lane resize: the panel's abortGestures). Not the BEND slider's thumb:
 * Ctrl+Z does nothing under it (the pressed slider has the focus, and a key there is typing; the undo would not know the
 * slider's gesture either), so with the slider the only gesture held the line says what does — let go of it, or move it
 * back to where it began (its release there gives its step back). The gestures read as kfView.kfGestureHeld lists them
 * (a range being painted is a canvas gesture: Ctrl+Z lets go of it).
 */
function heldWayOut(): string {
  const canvas = !!(kfUi.drag || kfUi.marquee || kfUi.stroke || kfUi.bend || kfUi.tangent || kfUi.boxDrag || kfUi.resize || kfUi.rangePaint);
  return kfUi.slider && !canvas ? 'let go of the slider or the pad first (or move it back to where it began)' : 'let go first (Ctrl+Z takes the gesture back)';
}

/**
 * How far a burst of bends can run: each segment moves while its curvature τ0 + total·dir is inside −1 … 1, so the
 * total spans from where the first of them stops one way to where the last one stops the other. (Every segment moves at
 * a total of 0, so the spans overlap: anywhere inside, at least one segment still moves.)
 */
function bendSpan(starts: readonly BendStart[]): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (const s of starts) {
    const a = (-1 - s.tau0) * s.dir, b = (1 - s.tau0) * s.dir;
    lo = Math.min(lo, a, b); hi = Math.max(hi, a, b);
  }
  return [lo, hi];
}

/**
 * A run's GRID lay at `div` (keyBursts.GridLay), read from its starts alone. The grid lines, as keys are stored, are
 * their 1/1000-beat roundings (6.333 for 6⅓, 8.063 for 8 1/16 — kfSnap.gridSnapBeat gives the tempo map's own lines).
 * The anchor is ALWAYS the run's earliest key, by its stored beat — whatever sits on a line — and `ref` the line
 * nearest it, exact. A rigid step keeps the block's order, so the key that was earliest is still the earliest at the
 * next run and the block is laid from the same key every time. (An anchor re-chosen at every run — the earliest key
 * stored ON a line — changed whenever the step landed another key of the block on a stored line: 8.2 and 8.999 on ⅓
 * went → to 8.534 and 9.333, and ← by 9.333's gap back to 8.201 and 9; a run of → → and two taps landed a thousandth
 * apart.) Null only when the run has no key.
 */
function gridLay(starts: readonly KeyStart[], div: number): GridLay | null {
  let first: KeyStart | null = null;
  for (const s of starts) if (!first || s.b < first.b) first = s;
  return first ? { div, ref: gridSnapBeat(E.A, first.b, div) } : null;
}

/**
 * Where a press `total` beats from the run's start puts the keys: the earliest key's step reaches T, the grid line
 * nearest `ref + total`, and the whole run moves by the difference of the two lines as stored — r3(T) − r3(ref), a
 * whole number of thousandths — every key to r3(s.b + delta) (the rounding only cleans the float's noise). A rigid
 * block, as a DAW nudges a selection: spacing, cuts (a thousandth wide) and LINKed partners (on one beat) always hold,
 * and no two keys ever meet. The earliest key, on a line, lands on the stored line its step reaches (6 → 6.333 → 6.667
 * → 7 on ⅓, 8 → 8.063 → 8.125 on 1/16); off the grid it keeps its thousandths from the stored line nearest it (8.2 on ⅓,
 * 0.133 before 8.333, goes 8.534, 8.867, 9.2 and back through them; 8.001 on 1/16 goes 8.064, 8.126 and back). The
 * other keys keep their spacing from the earliest key, not their own lines. On BAR, 1, ½, ¼ and ⅛ the stored gaps are
 * exact and a key on a line stays on its lines; on 1/16 and the triplet grids the gaps as stored differ (0.062 / 0.063,
 * 0.333 / 0.334), so a later key on a line can leave it while the block moves — 6 and 8.333 on ⅓ go to 6.333 and 8.666,
 * 8.062 and 9 on 1/16 to 8.124 and 9.062 — and it is back on its line when the block is back. Keys past a tempo marker
 * that re-phases the grid leave their lines the same way (they move by the earliest key's step); nudged on its own, such
 * a key steps along its own lines. Nothing is remembered between runs and the earliest key stays the earliest under a
 * rigid step, so the block steps as that one key does, and an undo, a redo, a cue, a value step or a drag in between
 * changes nothing about where the next tap lands. For every earliest key but the ones below, the stored lines'
 * differences telescope: a round trip comes back exactly, and a run of n presses and n taps a run apart land on the
 * same beats. The known limits, inherent to beats kept in thousandths — an earliest key within a thousandth of halfway
 * between two lines whose stored gaps differ can take the other line as its nearest as it moves: (1) a round trip can
 * come back a thousandth off (8.5 on ⅓, between 8.333 and 8.667: 8.5 → 8.833 → 8.499); (2) a run and the same number
 * of taps can land a thousandth apart (8.031 on 1/16: a run of four 8.094, 8.156, 8.219, 8.281, four taps 8.094,
 * 8.157, 8.219, 8.282 — and 8.083 on ⅙, 8.125 on 1/12, 8.5 on ⅓). And (3), not a rounding: when the earliest key's step
 * crosses a tempo marker whose Beat 1 re-phases the grid, the lines on either side of the marker are closer together
 * than the division, so a step can skip a line one way and not the other — a round trip, or a run against taps, can
 * differ by up to the gap between the two phases (½ with Beat 1 at 20.1: 20 → 20.6 → 20.1). The lay is handed to kfEdit.nudgeKeys — its guard
 * against a third key on a beat, its sort — as starts `total` short of where they go. Null (the plain step) when the
 * step does not move the way pressed — nor its stored lines, two lines less than a thousandth apart (a marker's Beat 1
 * a hair after a line) being one beat as stored — or a key would land past the song's start or end.
 */
function gridPlaced(g: GridLay, starts: readonly KeyStart[], total: number, limit: number): KeyStart[] | null {
  const T = gridSnapBeat(E.A, g.ref + total, g.div);
  const delta = r3(T) - r3(g.ref);
  if (!((T - g.ref) * total > 0) || !(Math.round(delta * 1000) * total > 0)) return null;
  const out: KeyStart[] = [];
  for (const s of starts) {
    const to = r3(s.b + delta);
    if (to < 0 || to > limit) return null;
    out.push({ key: s.key, b: to - total, v: s.v });
  }
  return out;
}

export function useKeyboard() {
  useEffect(() => {
    // the panel in front (editCommands.ts keeps it, so the Edit menu acts on the same one); a fresh mount starts with none
    resetActivePanel();
    const activate = notePanelActivity;
    const onKey = (e: KeyboardEvent) => {
      const app = useApp.getState();
      // who the key belongs to: a text field, SIGNAL NOTES or KEYFRAMES in front (not behind an app dialog)
      const scope = editScope(e.target);
      const { typing, notesActive, kfActive } = scope;
      // BACKUP [0.43.0]: a STANDBY takes help, Escape, Tab, Settings and the keys that only move the view; the LIVE
      // computer edits the show and drives the transport (a field typed in keeps its own keys: nothing is kept from it)
      if (isStandbyNow() && !standbyAllowsKey(e)) {
        if (typing || e.repeat || e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta') return;
        const what = standbyTransportKey(e);
        if (what) logRepeat('info', 'transport', `standby-refused:${what}`, `STANDBY — the LIVE computer drives the transport (${what} not taken)`);
        // Ctrl+O / Ctrl+N: another show — as File › Open and New say it
        else if ((e.ctrlKey || e.metaKey) && /^[onON]$/.test(e.key)) { e.preventDefault(); logRepeat('info', 'backup', 'standby-menu', STANDBY_MENU_LINE); }
        else logRepeat('info', 'backup', 'standby-edit', STANDBY_EDIT_LINE);
        return;
      }
      // Help is available while typing, but never steals focus from a dialog or an unfinished gesture.
      if (e.key === 'F1' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        if (!e.repeat && !scope.dialog && !app.kfMenu && !kfGestureHeld() && !isCurveDragging() && !isMoveDragging()) openShortcuts();
        return;
      }
      // a CURVE LAB drag under way: only Esc (which cancels it, in the drag's own listener) — a key must not change the lanes under the plan
      if ((isCurveDragging() || isMoveDragging()) && e.key !== 'Escape') return;
      // the KEYFRAMES right-click dialog holds keys by reference: while it is open only Esc (close) and Space (transport) reach the app
      if (app.kfMenu && !typing && e.key !== 'Escape' && e.key !== ' ') return;
      const isZ = e.key === 'z' || e.key === 'Z';
      // the redo chords (Ctrl/Cmd-Shift-Z, Ctrl-Y) before the undo: Ctrl-Shift-Z once undid one MORE step. (Shift is
      // read, not the letter's case: Caps Lock gives 'Z' too.) An app dialog up: the dialog's own — nothing is redone
      // behind it
      if (!typing && (e.metaKey || e.ctrlKey) && ((isZ && e.shiftKey) || e.key === 'y' || e.key === 'Y')) {
        if (scope.dialog) return;
        // (under a held gesture: refused, as every edit is — Ctrl+Z below is the one key that takes the gesture back)
        if (heldBack(e, 'redo')) return;
        e.preventDefault();
        editRedo();
        return;
      }
      if (!typing && (e.metaKey || e.ctrlKey) && isZ) {
        e.preventDefault();
        editUndo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === 's' || e.key === 'S')) {
        // (under a held gesture the file would keep the place the hand is passing through — and, the drag let go where it
        // began, the project would read as saved)
        if (heldBack(e, 'save')) return;
        e.preventDefault();
        if (e.shiftKey) void saveProjectAs(); else void saveProject();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key === 'o' || e.key === 'O')) {
        e.preventDefault();
        void openProject();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key === 'n' || e.key === 'N')) {
        e.preventDefault();
        void newProject();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === '=' || e.key === '+' || e.key === '-' || e.key === '_' || e.key === '0')) {
        e.preventDefault();
        if (e.key === '0') setUiScale(100); else stepUiScale(e.key === '-' || e.key === '_' ? -1 : 1);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && (e.key === 'a' || e.key === 'A') && !typing) {
        // KEYFRAMES in front: every key of the selected lane (Shift: of every lane on screen) — never the SIGNAL NOTES behind
        // it; otherwise every note (the Edit menu's Select All is the same call). An app dialog up: the dialog's own Ctrl-A
        // (its text), not kept from it — it selected every note of the song behind the dialog, for a later Delete
        if (scope.dialog) return;
        e.preventDefault();
        editSelectAll(scope, e.shiftKey);
        return;
      }
      // PASTE EASE (Ctrl-Shift-V, and Ctrl-Alt-V — AltGr is Ctrl+Alt): the copied ease onto the selected keys' segments,
      // the cuts left alone — before the clipboard below, which takes Ctrl-V with neither Shift nor Alt. KEYFRAMES in front only
      if (kfActive && !typing && !e.metaKey && e.ctrlKey && (e.shiftKey || e.altKey) && (e.key === 'v' || e.key === 'V')) {
        if (heldBack(e, 'PASTE EASE')) return;
        e.preventDefault();
        const mode = easeClipboard();
        if (!mode) { log('info', 'keyframes', 'PASTE EASE: nothing copied — right-click a segment › Copy ease'); return; }
        const keys = selectedKeys();
        if (!keys.length) { log('info', 'keyframes', 'PASTE EASE: select keys first'); return; }
        const { segs, cuts } = modeTargetsFor(E.kfTracks, keys);
        if (!segs.length) { log('info', 'keyframes', cuts ? "PASTE EASE: the selection's only segment is a cut — nothing to put the ease on" : 'PASTE EASE: the selected keys have no segment'); return; }
        endKeyBursts();                                                  // (a step of its own: a run of nudges or bends under way ends here)
        edit(`ease pasted · ${easeLabel(mode)} · ${plural(segs.length, 'segment')}${cutsNote(cuts)}`, () => pasteEase(segs));
        return;
      }
      // the clipboard (the Edit menu's Copy / Cut / Paste are the same call): the active notes editor owns its clipboard even when
      // keyframe selections remain; otherwise Ctrl-C / Ctrl-X on a key selection, Ctrl-V pastes at the playhead on the selected lane
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && !typing) {
        const k = e.key.toLowerCase();
        if (k === 'c' || k === 'x' || k === 'v') {
          const action = k === 'c' ? 'copy' : k === 'x' ? 'cut' : 'paste';
          // (a copy under a held gesture would keep the dragged keys where the hand is passing through)
          if (!scope.dialog && heldBack(e, action)) return;
          if (editClipboard(action, scope)) e.preventDefault();
          return;
        }
      }
      if (e.key === 'Escape') {
        if (app.midiLearn) { app.setMidiLearn(null); return; }
        // an app dialog up is the topmost thing: this Esc is its and nothing else's — Settings closes here (it has no Esc of
        // its own), every other dialog through its own listener; a key, EXPAND or the SIGNAL NOTES selection behind it
        // stays. (A dialog opened over Settings is closed first: its scrim is not Settings' own.)
        if (scope.dialog) {
          // (the BPM / BEAT GRID editor is another dialog too: an aria-modal one outside any scrim)
          const other = [...document.querySelectorAll('.st-scrim')].some((el) => !el.firstElementChild?.classList.contains('st-modal'))
            || [...document.querySelectorAll('[aria-modal="true"]')].some((el) => !el.closest('.st-scrim'));
          if (app.settingsOpen && !other) app.openSettings(false);
          return;
        }
        // under a held KEYFRAMES gesture it waits as the edit keys do (heldBack): the selection a drag or a marquee is
        // working on, the dialog whose BEND slider is held (closed under the thumb, the slider left the page and the step
        // its press took was never judged — an empty step that threw away the redo, or a bend never marked unsaved) and the
        // pencil of a stroke under way all stay
        if (heldBack(e, 'Esc')) return;
        // the topmost transient thing first: an open menu or popover, then selections, then a lane shown alone — the route
        // menu [0.42.0] first of all, on the top layer over every panel
        if (useRouteMenu.getState().menu) { closeRouteMenu(); return; }
        if (app.kfMenu) { app.setKfMenu(null); return; }
        if (app.secMenu) { app.setSecMenu(null); return; }
        if (app.ntMenu) { app.setNtMenu(null); return; }
        if (app.laneMenu) { app.setLaneMenu(null); return; }
        if (app.edMenu) { app.setEdMenu(null); return; }
        if (app.prMenu || app.addMenu) { app.closeMenus(); return; }
        if (app.kfDraw) { app.setKfDraw(false); return; }                 // the pencil down before anything else of KEYFRAMES
        // the KEYFRAMES range [0.25.0], before the keys (the two never exist together) — with KEYFRAMES in front, as every
        // range key (spec 2.5): from SIGNAL NOTES this Esc is the notes selection's, and the range stays as Delete leaves it
        // (it let go of the range first, the notes selection only on a second Esc); a range in a closed panel is nobody's
        // to let go of. (A range a tempo edit left behind is let go of by activeKfRange itself, and the Esc goes on)
        if (kfActive && activeKfRange()) { setKfRange(null); return; }
        // the key selection — several keys OR the one: a single selected key used to stay selected while this Esc fell
        // through to EXPAND or the SIGNAL NOTES selection behind it
        if (kfUi.multi.size || keySelResolved()) { kfUi.multi = new Set(); kfUi.keySel = null; kfSelectionChanged(); return; }
        kfUi.keySel = null;                                               // (a stale one — its key gone — is dropped without taking the Esc)
        if (kfActive && E.kfSolo) { expandLane(null); return; }   // KEYFRAMES in front: its expanded lane before the SIGNAL NOTES selection behind it
        if (kfActive && E.kfSoloGroup) { showOnlyGroup(null); return; }   // then a group shown alone [0.49.0]
        if (clearMultiSel()) return;
        if (E.snSolo != null) { setSnSolo(null); return; }   // a lane shown alone in SIGNAL NOTES
        if (E.kfSolo) { expandLane(null); return; }           // a lane shown alone in KEYFRAMES
        if (E.kfSoloGroup) { showOnlyGroup(null); return; }   // a group shown alone in KEYFRAMES
        if (app.secEditor) { app.setSecEditor(false); return; }
        if (app.drawer) { app.toggleDrawer(); return; }
        return;
      }
      // KEYFRAMES in front, keys selected: Ctrl-↑ / Ctrl-↓ bend their segments (the cuts, holds and flat ones left alone)
      // so the curve bulges up / down on screen, 0.1 a press (Shift 0.25) — one undo step per burst on one selection,
      // every press laid from where the burst began; a burst back where it began takes no step. (Before the arrows
      // below, which leave Ctrl alone.)
      if (kfActive && !typing && !e.metaKey && e.ctrlKey && !e.altKey && !e.defaultPrevented && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        if (heldBack(e, 'Ctrl+↑ / Ctrl+↓')) return;
        const keys = selectedKeys();
        if (keys.length) {
          e.preventDefault();
          const step = (e.shiftKey ? BEND_KEY_STEP_SHIFT : BEND_KEY_STEP) * (e.key === 'ArrowUp' ? 1 : -1);
          const t = performance.now();
          const burst = keyBursts.bend;
          // the same run while its own step is still the top one: a step taken in between (a cue, a drag) ends it — a run
          // that went on under it gave back THAT step once back at its start, and kept its own for a bend it had undone
          const run = burst && burst.sel.size === keys.length && keys.every((k) => burst.sel.has(k)) && t - burst.at <= 600 && undoTop() === burst.step ? burst : null;
          // (a run of nudges ends here: its undo step is no longer the top one)
          keyBursts.nudge = null;
          const starts = run ? run.starts : bendStartsFor(E.kfTracks, modeTargetsFor(E.kfTracks, keys).segs);
          if (!starts.length) {
            log('info', 'keyframes', "nothing to bend: the selection's segments are cuts, holds (STEPPED) or flat");
            return;
          }
          const own = run ? run.step : pushRunStep(`bend · ${plural(starts.length, 'segment')}`);
          // the total stops where the last segment that can still move stops (each at its curvature ±1): held past a full
          // bend it ran on, and every press back was dead until it came back under the clamp
          const [lo, hi] = bendSpan(starts);
          const total = Math.max(lo, Math.min(hi, (run ? run.total : 0) + step));
          const changed = bendBy(starts, total);
          if (!run && !changed) {
            // the first press moved nothing: every segment is bent all the way that way already (Ease Out / Ease In)
            discardRunStep(own);
            keyBursts.bend = null;
            log('info', 'keyframes', `bend: ${starts.length === 1 ? 'the segment is' : `the ${starts.length} segments are`} bent all the way ${step > 0 ? 'up' : 'down'} already`);
            return;
          }
          if (bendsAtStart(starts)) {
            // back where the burst began: no edit, as a drag dragged back is none — its own undo step goes
            discardRunStep(own);
            restoreBends(starts);
            keyBursts.bend = null;
            refreshKeyframes();
            kfSelectionChanged();
            return;
          }
          if (!run) log('info', 'keyframes', `bend · ${plural(starts.length, 'segment')} — Ctrl+↑ / Ctrl+↓ step it by 0.1 (Shift 0.25)`);
          keyBursts.bend = { at: t, sel: new Set(keys), starts, total, step: own };
          bumpKeyframes();
          kfSelectionChanged();
          return;
        }
      }
      // KEYFRAMES in front, keys selected: the arrows nudge them (before the Alt early-return — Alt+Arrow is the fine
      // step, and unprevented it would be the WebView's Back)
      if (kfActive && !typing && !e.metaKey && !e.ctrlKey && !e.defaultPrevented && (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        // (with or without a selection: a page scrolled under the hand moves the canvas under it)
        if (heldBack(e, '← → ↑ ↓')) return;
        const keys = selectedKeys();
        if (keys.length) {
          e.preventDefault();
          const time = e.key === 'ArrowLeft' || e.key === 'ArrowRight';
          const sign = e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 1;
          // ← → by the GRID division with SNAP (1/16 beat without SNAP or with Alt, a bar with Shift); ↑ ↓ by 0.01 (Shift 0.1)
          const dB = time ? sign * (e.shiftKey ? 4 : e.altKey || !app.kfSnap ? 1 / 16 : kfGridDiv()) : 0;
          const dV = time ? 0 : sign * (e.shiftKey ? 0.1 : 0.01);
          const axis = time ? 'time' : 'value';
          const t = performance.now();
          const burst = keyBursts.nudge;
          // the same run while its own step is still the top one (a step taken in between — a cue, a drag — ends it)
          const run = burst && burst.axis === axis && burst.sel.size === keys.length && keys.every((k) => burst.sel.has(k)) && t - burst.at <= 600 && undoTop() === burst.step ? burst : null;
          // (a burst of bends ends here: its undo step is no longer the top one once this run takes its own)
          if (!run) keyBursts.bend = null;
          const own = run ? run.step : pushRunStep(nudgeLabel(keys));
          // the keys a run moves — the LINKed ones included — are taken once, when it begins: taken again at every press,
          // a component's cut could pair up differently half-way and leave a key behind
          const moving = run ? run.moving : time ? withLinked(keys) : keys;
          const lanes = keysByTrack(E.kfTracks, moving).map((x) => x.tr);
          const order = run ? run.order : keyOrder(lanes);
          const starts = run ? run.starts : keyStarts(moving);
          // in time every press is laid from where the run began, the whole way at once: the 1/16 step is off the 1e-3
          // grid, and rounding from where a key is now drifted (9 → 9.063 → 9.001), so a cut nudged off and back came back
          // inverted. In value (0.01 steps, on the grid) from where the keys are, each clamped on its own
          let total = (run ? run.total : 0) + dB;
          let lay: readonly KeyStart[] = starts;
          let grid = run?.grid;
          if (time) {
            // (loops, not Math.min(...) / Math.max(...): a 200k-key selection overflowed the call stack)
            let lo = Infinity, hi = -Infinity;
            for (const s of starts) { if (s.b < lo) lo = s.b; if (s.b > hi) hi = s.b; }
            total = Math.max(-lo, Math.min(totalBeats() - hi, total));
            // with SNAP (no Alt) the selection moves as one block by the difference of two grid lines as stored, laid
            // from its earliest key: that key, on the grid, lands on the stored line its step reaches, run after run,
            // and off it keeps its thousandths from the stored line nearest it; the others keep their spacing from it —
            // a key on a triplet line is 6.333, not 6⅓, and taps laid from that by the division drifted a thousandth
            // each (⅓ ×3 ended at 6.999)
            if (app.kfSnap && !e.altKey && Math.abs(total) > 1e-9) {
              const div = kfGridDiv();
              if (grid === undefined || (grid && grid.div !== div)) grid = gridLay(starts, div);
              const placed = grid && gridPlaced(grid, starts, total, totalBeats());
              if (placed) lay = placed;
            }
          }
          // at most two keys on one beat, LINKed keys included — the drag's rule: a step onto a cut (or of a cut onto a
          // key) moves nothing, and the log says why; a burst stops at the last beat it could take
          let stacked = '';
          const refused = (tr: { name: string }, beat: number) => { stacked = `beat ${beat} of ${tr.name.trim() || 'the lane'}`; };
          const n = time ? nudgeKeys(E.kfTracks, lay, total, 0, totalBeats(), refused) : nudgeKeys(E.kfTracks, keyStarts(moving), 0, dV, totalBeats(), refused);
          if (!n) {
            if (!run) discardRunStep(own);
            if (stacked) log('info', 'keyframes', `${moving.length === 1 ? 'the key stays' : `the ${moving.length} keys stay`}: that step would put a third key on ${stacked} (a beat holds at most two — a cut)`);
            return;
          }
          sortKeepingOrder(lanes, order);
          // a run that ends where it began is no edit (as a drag dragged back is not): its own undo step goes, nothing to take back
          if (starts.every((s) => s.key[0] === s.b && s.key[1] === s.v)) {
            discardRunStep(own);
            keyBursts.nudge = null;
            refreshKeyframes();
            kfSelectionChanged();
            return;
          }
          keyBursts.nudge = { at: t, sel: new Set(keys), axis, moving, starts, order, total: time ? total : 0, step: own, grid };
          bumpKeyframes();
          kfSelectionChanged();
          return;
        }
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (kfActive && !e.repeat && (e.key === 'd' || e.key === 'D')) {
        app.setKfDraw(!app.kfDraw);
        log('info', 'keyframes', app.kfDraw ? 'DRAW off' : 'DRAW on — drag across a lane to draw its curve · D or Esc turns it off');
        return;
      }
      if (kfActive && (e.key === 'g' || e.key === 'G')) {
        // SNAP — the grid and the SNAP TO targets together; the live switch and the device's habit, with a log line
        if (!e.repeat) setKfSnapLogged(!app.kfSnap);
        return;
      }
      // Z and PgUp / PgDn under a held pointer gesture (a key drag, a marquee, a DRAW stroke, a bend, a box stretch): the
      // view stays. A stroke maps the pointer through the live view and replaces every key between its ends, a marquee
      // picks under it: a page turned mid-gesture (a clicker's stray PageDown) erased a page of keys the hand never
      // crossed. Said once, and kept from the page — a page scrolled under the hand moves the canvas under it the same
      if (kfActive && (isZ || e.key === 'PageDown' || e.key === 'PageUp') && kfGestureHeld()) {
        e.preventDefault();
        if (!e.repeat) logViewHeld();
        return;
      }
      // Z: frame the selection (else the loop, else the section at the playhead, else the whole song) — the view only
      if (kfActive && (e.key === 'z' || e.key === 'Z')) {
        e.preventDefault();
        if (!e.repeat) kfFrameSelection();
        return;
      }
      // CUE LANES in front [0.59.0]: a lane's key (1 … 9, 0) drops a cue of its type where the song was HEARD when the key
      // went down (as M). A key no lane has falls through; a repeat or a held gesture drops nothing
      if (scope.cueLanesActive && !scope.typing && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1 && e.key >= '0' && e.key <= '9') {
        const lane = laneForKey(e.key);
        if (lane) {
          e.preventDefault();
          if (!e.repeat && !heldBack(e, lane.key)) dropCueOnLane(lane.id, handTimedPos(e.timeStamp));
          return;
        }
      }
      // 1–5: the interpolation of the selected keys' segments (Linear · Smooth · Stepped · Ease In · Ease Out, as the
      // menus list them) — modeTargetsFor's segments, so a key of a cut sets the segment leaving it, never the 1/1000-beat
      // jump. One undo step; a press that changes nothing takes none
      if (kfActive && e.key.length === 1 && e.key >= '1' && e.key <= '5') {
        if (heldBack(e, '1–5')) return;
        e.preventDefault();
        if (e.repeat) return;
        const m = INTERP_MODES[Number(e.key) - 1];
        const keys = selectedKeys();
        if (!keys.length) { log('info', 'keyframes', "1–5 set the interpolation of the selected keys' segments — select keys first"); return; }
        const { segs, cuts } = modeTargetsFor(E.kfTracks, keys);
        if (!segs.length) { log('info', 'keyframes', cuts ? "nothing to set: the selection's only segment is a cut" : 'nothing to set: the selected keys have no segment (a lane with one key)'); return; }
        endKeyBursts();                                                  // (a step of its own: a run of nudges or bends under way ends here)
        edit(`${m.label.toLowerCase()} · ${plural(segs.length, 'segment')}${cutsNote(cuts)}`, () => setSegmentModes(segs, m.mode));
        return;
      }
      // Shift+PgDn / Shift+PgUp [0.25.0]: the next / previous section becomes the KEYFRAMES range, and the playhead (paused)
      // or the view (playing or chasing timecode) moves as PgDn / PgUp move it. Kept from the page only when it set one
      if (kfActive && e.shiftKey && (e.key === 'PageDown' || e.key === 'PageUp')) {
        if (kfRangeStep(e.key === 'PageDown' ? 1 : -1, e.timeStamp)) e.preventDefault();
        return;
      }
      // PgDn / PgUp: the next / previous section — paused, the playhead goes there; playing or chasing timecode, only the
      // view. Kept from the page only when it jumped (else the page scrolls as it would)
      if (kfActive && (e.key === 'PageDown' || e.key === 'PageUp')) {
        if (kfJumpSection(e.key === 'PageDown' ? 1 : -1, e.timeStamp)) e.preventDefault();
        return;
      }
      switch (e.key) {
        case ' ':
          e.preventDefault();
          togglePlay();
          break;
        case 'f': case 'F': {
          // a key at the playhead on a keyframe lane (its current value there). KEYFRAMES in front: the selected lane, else
          // the first. Any other panel in front: ONLY a lane the user picked in KEYFRAMES — a live "key it now" while
          // watching another panel — and with none, nothing: the first lane, which may be routed live, took a key and an
          // undo step nobody asked for. A lane the APP selected (a song load, a fallback when the selected lane went —
          // kfSelAuto) is no pick. An app dialog up (kfActive is false then too): nothing is keyed behind it.
          if (!E.A || scope.dialog) break;
          const picked = findTrack(app.kfSel);
          const tr = kfActive ? picked || E.kfTracks[0] : app.kfSelAuto ? undefined : picked;
          if (!tr || heldBack(e, 'F')) break;
          // a color shown as its strip alone, its lanes folded away [0.65.0]: F keys the whole color at the playhead —
          // one key on the lane nobody can see would leave a half-keyed beat on the strip
          const own = ownerOfTrack(tr.id)?.group;
          if (own?.collapsed && hasStrip(own)) { keyColorHere(own.id, true); if (app.kfSel !== tr.id || app.kfSelAuto) app.setKfSel(tr.id); break; }
          // while playing, the beat that was HEARD when F went down (it matters with SNAP off), not the render position ahead of it
          const r = addKeyAtPlayhead(tr, handTimedPos(e.timeStamp), app.kfSnap);
          // (keyed in KEYFRAMES, the lane is the user's pick from now on — also when the load had selected it)
          if (r) { selectKey(tr, r.key); if (app.kfSel !== tr.id || app.kfSelAuto) app.setKfSel(tr.id); }
          break;
        }
        case 'Delete': case 'Backspace': {
          // an app dialog up (Settings, KEYBOARD SHORTCUTS, TRANSFER WORK…): the user is working in it — no key or note
          // behind it is deleted, and the selection stays for when it closes
          if (scope.dialog || heldBack(e, 'Delete')) break;
          if (notesActive) {
            const ids = selectedNoteIds();
            if (ids.length) { e.preventDefault(); deleteNotes(ids); app.setSnSel(E.notes[0]?.id ?? null); }
            break;
          }
          // the KEYFRAMES range [0.25.0], KEYFRAMES in front: cleared (LINE) across its lanes in one undo step — or, scrolled
          // off screen, left as it is with a line saying so. From another panel the range is not deleted (editRange is
          // false there) and there is no key selection beside it to delete: the key paths below find nothing
          if (editRange('clear', scope)) { e.preventDefault(); break; }
          // keys are deleted only with KEYFRAMES on screen: a selection left behind in a closed panel is nobody's to delete
          const keysShown = kfShown();
          if (keysShown && kfUi.multi.size) {
            e.preventDefault();
            deleteKeys(kfUi.multi);
            kfUi.multi = new Set();
            kfUi.keySel = null;
            break;
          }
          if (keysShown && kfUi.keySel) {
            const one = keySelResolved();
            // the undo step first, with the key still selected: Ctrl+Z brings it back selected (the step was taken after the
            // selection was cleared, and the key came back unselected). A stale selection deletes nothing: no undo step,
            // no unsaved mark
            if (one) { e.preventDefault(); pushUndo({ label: `delete key · ${laneName(one.tr)}` }); }
            kfUi.keySel = null;
            kfSelectionChanged();
            if (one) { one.tr.keys.splice(one.i, 1); log('info', 'keyframes', `key deleted · ${one.tr.name}`); bumpKeyframes(); }
            break;
          }
          // in KEYFRAMES with no key selected, Delete never reaches the SIGNAL NOTES selection behind it — and from any
          // panel, only with SIGNAL NOTES on screen (as notesActive asks): a selection it cannot show (a Ctrl-A made
          // elsewhere) deleted every note of the song unseen
          if (kfActive || !document.querySelector('[data-panel-key="notes"]')) break;
          if (E.snMulti.size) {
            e.preventDefault();
            deleteNotes(E.snMulti);
            app.setSnSel(E.notes[0] ? E.notes[0].id : null);
            break;
          }
          if (app.snSel && E.notes.some((n) => n.id === app.snSel)) {
            e.preventDefault();
            deleteNote(app.snSel);
            app.setSnSel(E.notes[0] ? E.notes[0].id : null);
          }
          break;
        }
        case 'm': case 'M':
          // while playing, the position HEARD when M went down: a cue pressed on an audible downbeat lands on it, not the
          // output latency later (now() is the render position, ahead of the speakers); paused, the playhead. An app dialog
          // up: no cue behind it (as F). Under a held gesture it waits: a cue is a step of its own
          if (scope.dialog) break;
          // FILLER [0.58.0]: a filler is the active entry (running, or stopped by PANIC): no cue — CUE CALLER calls the songs'
          if (fillerIsActiveEntry()) { if (!e.repeat) logRepeat('info', 'cues', 'filler-cue', FILLER_CUE_REFUSED); break; }
          if (app.ready && E.A && !heldBack(e, 'M')) app.addCueAt(handTimedPos(e.timeStamp));
          break;
        case 'g': case 'G': toggleSnSnap(); break;
        // the loop points as M: while playing, where they were HEARD when the key went down; paused, the playhead
        case 'i': case 'I': setLoopIn(handTimedPos(e.timeStamp)); break;
        case 'o': case 'O': setLoopOut(handTimedPos(e.timeStamp)); break;
        case 'l': case 'L': toggleLoop(); break;
        // LYRICS fast travel: [ ] word by word, { } (shift) line by line
        case '[': case '{': if (jumpWord(-1, e.shiftKey || e.key === '{') != null) e.preventDefault(); break;
        case ']': case '}': if (jumpWord(1, e.shiftKey || e.key === '}') != null) e.preventDefault(); break;
        default: break;
      }
    };
    document.addEventListener('pointerdown', activate, true);
    document.addEventListener('focusin', activate, true);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); document.removeEventListener('pointerdown', activate, true); document.removeEventListener('focusin', activate, true); };
  }, []);
}
