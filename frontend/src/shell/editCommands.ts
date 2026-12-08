/**
 * The Edit actions — undo, redo, copy, cut, paste, select all — in ONE place, run by the keyboard (useKeyboard) and
 * by the native Edit menu (bridge/commands.ts), so Edit › Copy does exactly what Ctrl-C does. Until 0.23.1 the
 * menu's Redo, Cut, Copy, Paste, Select All and Keyboard Shortcuts… reached the page as commands nothing handled;
 * until 0.24.0 Redo only said it was not there yet.
 *
 * Every action runs once per press: MainComponent.cpp adds the Edit items with no shortcut text, no
 * ApplicationCommandManager and no key listener, so JUCE binds no accelerator. Ctrl-C reaches only the
 * WebView's keydown (here, through useKeyboard) and a click on Edit › Copy only the bridge (here, through
 * commands.ts) — never both.
 */
import { secondsToBeat } from '@/engine/tempoMap';
// (a paste "at the playhead" lands where a running FILLER is in its loop [0.58.0])
import { engineNow as now } from '@/engine/fillers';
import { redo, selectAllNotes, undo } from '@/engine/notes';
import {
  clearRange, copyKeys, copyRange, cutRange, deleteKeys, findTrack, hasClipKeys, pasteKeysAt, pasteRangeInto, visibleRangeLanes, type RangeSpan,
} from '@/engine/keyframes';
import {
  activeKfRange, cancelKfGestures, expandLane, kfUi, pruneKfSelection, rangeInView, rangeLabelOf, selectedKeys, selectKeys, selectWrittenKeys,
  type KfCancelNote, type KfRange,
} from '@/engine/drawKf';
import { kfRows, ownerOfTrack, patchGroup } from '@/engine/parameterGroups';
import { kfGestureHeld } from '@/engine/kfView';
import { E } from '@/engine/state';
import { markDirty } from '@/engine/tick';
import { copyNotes, noteClipboardCount, pasteNotesAt, selectedNoteIds } from '@/engine/noteClipboard';
import { useApp } from '@/store/app';
import { log } from '@/log/log';
import { endKeyBursts } from './keyBursts';
// (for its side effect: the selection an undo step carries is registered with engine/notes.ts at its load)
import './undoSelection';

/** A text field, a list box or an editable: its keys — and the Edit menu while it has the focus — are its own. */
const TYPING = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]';

/** The panel the user last worked in (a press or a focus inside a `[data-panel-key]`); useKeyboard keeps it. */
let activePanel: string | null = null;

export function panelAt(target: EventTarget | null): string | null {
  return target instanceof Element ? target.closest<HTMLElement>('[data-panel-key]')?.dataset.panelKey ?? null : null;
}

/** pointerdown / focusin: a press or a focus inside a panel puts that panel in front. */
export function notePanelActivity(e: Event): void {
  const panel = panelAt(e.target);
  if (panel) activePanel = panel;
}

/** A keyboard hook that mounts starts with no panel in front. */
export function resetActivePanel(): void { activePanel = null; }

export interface EditScope {
  /** the key (or the menu) belongs to a text field */
  typing: boolean;
  /** SIGNAL NOTES is in front */
  notesActive: boolean;
  /** KEYFRAMES is in front, and no app dialog is over it */
  kfActive: boolean;
  /** CUE LANES is in front, on screen, and no app dialog is over it: its lane keys drop cues [0.59.0] */
  cueLanesActive: boolean;
  /** an app dialog is up (appDialogUp): nothing behind it is deleted, cut, pasted, selected or cued */
  dialog: boolean;
}

/**
 * An app dialog is up — Settings, KEYBOARD SHORTCUTS, TRANSFER WORK…, NOTCH PARAMETERS…, About, a package: every one
 * draws the app's scrim (.st-scrim), and Settings is also known by the store; the BPM / BEAT GRID editor draws no scrim
 * of its own (a portal on .tempo-backdrop) and is known as a modal dialog (aria-modal) — no element carries that while
 * no dialog is open. The user is working in the dialog, so the keys and the Edit menu must not delete, cut or paste
 * the keys and notes behind it.
 */
/** The KEYFRAMES panel is on screen — a selection of keys can be seen, cut, pasted into or deleted only then. */
export function kfShown(): boolean {
  return !!document.querySelector('[data-panel-key="keyframes"]');
}

export function appDialogUp(): boolean {
  return useApp.getState().settingsOpen || !!document.querySelector('.st-scrim, [aria-modal="true"]');
}

/** Who an edit belongs to, for a key pressed on `target` or a menu command with `target` focused. */
export function editScope(target: EventTarget | null): EditScope {
  const typing = target instanceof Element && !!target.closest(TYPING);
  const panel = panelAt(target) ?? activePanel;
  const notesActive = panel === 'notes' && !!document.querySelector('[data-panel-key="notes"]');
  // KEYFRAMES in front — and no app dialog (settings, TRANSFER WORK…, NOTCH PARAMETERS…, KEYBOARD SHORTCUTS) over it: its
  // shortcuts must not edit the lanes behind a dialog the user is working in
  // (and KEYFRAMES on screen: the panel last pressed in may have been closed since — its shortcuts must not act on lanes
  // nobody can see)
  const dialog = appDialogUp();
  const kfActive = panel === 'keyframes' && kfShown() && !dialog;
  const cueLanesActive = panel === 'cuelanes' && !!document.querySelector('[data-panel-key="cuelanes"]') && !dialog;
  return { typing, notesActive, kfActive, cueLanesActive, dialog };
}

/**
 * Ctrl-Z and Edit › Undo: one step back; the right-click dialog closes and the selection lets go of keys the step replaced.
 * A KEYFRAMES gesture under way (a key or a selection held in a drag, a box stretch, a bend, a DRAW stroke) is what the
 * undo takes back, and all it takes: popping the stack under it restored the gesture's OWN snapshot while the pointer
 * went on writing into keys the song no longer held. cancelKfGestures puts its keys back and gives its snapshot back.
 * The LOG says what was taken back once: a gesture that says it itself (a range being painted: 'undo · the range paint
 * was let go — nothing older') gets no second, generic line naming a drag, stretch, bend or stroke it was not.
 */
export function editUndo(): boolean {
  // A pad is focusable SVG, unlike the BEND input: typing detection cannot protect its held snapshot.
  if (kfUi.slider) { log('info', 'keyframes', heldLine('undo')); return false; }
  const note: KfCancelNote = { said: false };
  if (cancelKfGestures(note)) {
    if (!note.said) log('info', 'edit', 'undo · the gesture under way was taken back (the drag, stretch, bend or stroke) — nothing older');
    return true;
  }
  const done = undo();
  useApp.getState().setKfMenu(null);
  pruneKfSelection();
  // a run of arrow nudges or bends ends here: the next press is a new step, laid from where the undo left the keys
  endKeyBursts();
  return done;
}

/**
 * Ctrl-Shift-Z, Ctrl-Y and Edit › Redo: the active song's last undo, put back (engine/notes.ts redo — refused, and
 * said why, when the song changed since). Under a held KEYFRAMES gesture (kfGestureHeld: a key drag, a marquee, a DRAW
 * stroke, a bend, a box stretch, a lane resize) it is refused, as the keyboard refuses the redo chords, with the
 * keyboard's line: the gesture goes on and both stacks stay — a redo under a pointer still writing would restore keys
 * the drag goes on moving, and only Ctrl+Z takes a gesture back (the menu's Redo cancelled it, the button still down).
 * Anything else under way (a view moved by hand) is let go first; one the cancel takes back is all it does.
 */
export function editRedo(): boolean {
  if (kfGestureHeld()) {
    log('info', 'keyframes', 'redo: not while the pointer holds a gesture — let go first (Ctrl+Z takes the gesture back)');
    return false;
  }
  if (cancelKfGestures()) {
    log('info', 'edit', 'redo · the gesture under way was taken back (the drag, stretch, bend or stroke) — nothing redone');
    return true;
  }
  const done = redo();
  useApp.getState().setKfMenu(null);
  pruneKfSelection();
  endKeyBursts();
  return done;
}

export type ClipboardAction = 'copy' | 'cut' | 'paste';

/**
 * A KEYFRAMES range as the range operations take it [0.25.0]: its beats, its name — a section's ('CHORUS 2'), else its
 * bars ('bars 33–40', a painted one) — for the undo step and the log, and SAME PLACE for a whole section.
 */
export function rangeSpanOf(r: KfRange): RangeSpan {
  return { from: r.from, to: r.to, label: r.label.trim() || rangeLabelOf(r), section: r.source === 'section' };
}

/**
 * The KEYFRAMES range's keys [0.25.0] — Ctrl-C copies it, Ctrl-X copies then clears it (LINE), Ctrl-V pastes the
 * clipboard ONCE into it (a range clip or copied keys alike), Delete / Backspace clear it (LINE), each across the range's
 * lanes (visibleRangeLanes: the lanes on screen, a collapsed parameter's, a LINKed vector whole) and each ONE undo step
 * (the copy none) that selects nothing: a range and a key selection never exist together, so there is no key selection
 * for them to compete with. Only with KEYFRAMES in front (`scope.kfActive`, no app dialog over it) and a range: with
 * none — or with another panel in front, where the range is not the user's to delete or paste into — false, and the key
 * takes its 0.24 path. A range scrolled off screen is not acted on unseen: 'the range CHORUS 2 is off screen — Z frames
 * it', nothing changes, and the key is still the range's (true). A paste with nothing copied is no range action (false:
 * the Edit menu says there is nothing to paste). Returns whether the range took the key.
 */
export function editRange(action: ClipboardAction | 'clear', scope: EditScope): boolean {
  if (scope.dialog || !scope.kfActive) return false;
  const r = activeKfRange();
  if (!r) return false;
  if (action === 'paste' && !hasClipKeys()) return false;
  const span = rangeSpanOf(r);
  if (!rangeInView(r)) { log('info', 'keyframes', `the range ${span.label} is off screen — Z frames it`); return true; }
  const app = useApp.getState();
  const lanes = visibleRangeLanes();
  if (action === 'copy') copyRange(span, lanes, app.kfSnap);
  else if (action === 'cut') cutRange(span, lanes, app.kfSnap);
  else if (action === 'paste') pasteRangeInto(span, 'once', lanes, findTrack(app.kfSel), app.kfSnap);
  else clearRange(span, lanes, 'line');
  // (the range operations never touch the selection: what they replaced drops out of it — by the rule, there is none)
  pruneKfSelection();
  return true;
}

/**
 * Ctrl-C / Ctrl-X / Ctrl-V and Edit › Copy / Cut / Paste on the app's own selections. The active SIGNAL NOTES
 * editor owns its clipboard even when keyframe selections remain (copy and paste; it has no cut). Otherwise, with
 * KEYFRAMES in front and a KEYFRAMES range, the range (editRange) [0.25.0]; else the keyframe clipboard: copy or cut the
 * selected keys (their musical span and SAME-PLACE offset on the insert grid with SNAP, for a later paste into a
 * range), paste at the playhead on the selected lane (else the first) — a range clip, with no range, pasted once there
 * — and the pasted keys selected. Returns whether the action was taken — only then does the keyboard keep the key from
 * the page. An app dialog up: nothing — no key or note behind it is cut or pasted, and Ctrl-C is the dialog's (its own text).
 */
export function editClipboard(action: ClipboardAction, scope: EditScope): boolean {
  const app = useApp.getState();
  if (scope.dialog) return false;
  if (scope.notesActive) {
    if (action === 'copy' && selectedNoteIds().length) { copyNotes(); return true; }
    if (action === 'paste' && noteClipboardCount() && E.A) { pasteNotesAt(secondsToBeat(E.A, now())); return true; }
    return false;
  }
  if (editRange(action, scope)) return true;
  // keys are cut or pasted only with KEYFRAMES on screen (a copy changes nothing, so it may run from anywhere)
  if (action !== 'copy' && !kfShown()) return false;
  if (action !== 'paste') {
    if (!kfUi.multi.size && !kfUi.keySel) return false;
    const keys = selectedKeys();
    // (the cut is copy then delete, as keyframes.cutKeys — with SNAP handed to the copy)
    if (action === 'copy') copyKeys(keys, undefined, app.kfSnap);
    else if (copyKeys(keys, undefined, app.kfSnap)) { deleteKeys(keys); kfUi.multi = new Set(); kfUi.keySel = null; }
    markDirty();
    return true;
  }
  if (!hasClipKeys() || !E.A) return false;
  const tr = findTrack(app.kfSel) || E.kfTracks[0];
  const pasted = pasteKeysAt(secondsToBeat(E.A, now()), tr, app.kfSnap);
  // (selectWrittenKeys: a pasted key on a lane EXPAND hides, or folded into a collapsed parameter, is not selected unseen)
  if (pasted.length) { selectWrittenKeys(pasted); if (tr && app.kfSel !== tr.id) app.setKfSel(tr.id); }
  return true;
}

/**
 * Ctrl-A and Edit › Select All. KEYFRAMES in front: every key of the selected lane (`everyLane`, Ctrl-Shift-A:
 * of every lane on screen) — never the SIGNAL NOTES behind it. Otherwise every note of SIGNAL NOTES.
 * An app dialog up: nothing — kfActive is false under it, and falling through to the notes selected every note of
 * the song behind the dialog, a selection that outlived it for a later Delete. Returns how many were selected.
 */
export function editSelectAll(scope: EditScope, everyLane = false): number {
  const app = useApp.getState();
  if (scope.dialog) return 0;
  if (scope.kfActive) {
    // the selected lane must be on screen first: a lane shown alone elsewhere, or folded into a collapsed parameter, is brought back
    const lane = findTrack(app.kfSel);
    if (!everyLane && lane && !kfRows().some((r) => r.kind === 'track' && r.track.id === lane.id)) {
      if (E.kfSolo && E.kfSolo !== lane.id) expandLane(null);
      const own = ownerOfTrack(lane.id);
      if (own?.group.collapsed) patchGroup(own.group.id, { collapsed: false }, false);
    }
    const keys = everyLane ? kfRows().flatMap((r) => (r.kind === 'track' ? r.track.keys : [])) : (lane?.keys ?? []);
    if (keys.length) { selectKeys([...keys]); log('info', 'keyframes', `selected ${keys.length} key${keys.length === 1 ? '' : 's'}`); }
    return keys.length;
  }
  if (!E.notes.length) return 0;
  const n = selectAllNotes();
  log('info', 'notes', `selected all ${n} notes · Delete removes them`);
  return n;
}

export type EditMenuCommand = 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'select_all';

/**
 * What the keyboard says when an edit key waits for a held KEYFRAMES gesture (useKeyboard's heldBack, word for word):
 * '<what>: not while the pointer holds a gesture — let go first (Ctrl+Z takes the gesture back)' — with only the BEND
 * slider's thumb held, the way out it has (Ctrl+Z does nothing under it): let go of it, or move it back to where it began.
 */
function heldLine(what: string): string {
  const canvas = !!(kfUi.drag || kfUi.marquee || kfUi.stroke || kfUi.bend || kfUi.tangent || kfUi.boxDrag || kfUi.resize || kfUi.rangePaint);
  const out = kfUi.slider && !canvas ? 'let go of the slider or the pad first (or move it back to where it began)' : 'let go first (Ctrl+Z takes the gesture back)';
  return `${what}: not while the pointer holds a gesture — ${out}`;
}

/**
 * The native Edit menu. The same actions as the keys, for whatever has the focus now: a focused text field
 * edits itself (below), anything else goes to the app's own selections exactly as Ctrl-C, Ctrl-X, Ctrl-V and
 * Ctrl-A would. (Undo and Redo stay the app's, as Undo always was from the menu.) With nothing of the app's selected, Copy
 * (and Cut, which cannot take text out of the page) copies what is selected on the page — a line of the LOG — as
 * Ctrl-C copies it natively. An app dialog up: Cut, Paste and Select All leave the keys and notes behind it alone.
 * The KEYFRAMES right-click dialog open (no field of it focused): it holds keys by reference, and the keyboard lets
 * only Esc and Space through while it is open — Cut removed the very key it showed, Paste pasted behind it and Select
 * All widened its selection. Those do nothing then; Copy changes nothing it shows, and Undo and Redo close it.
 * Under a held KEYFRAMES gesture (kfGestureHeld — a key drag, a marquee, a stroke, a bend, a box stretch, a lane
 * resize, the BEND slider's thumb, a range being painted) Cut, Copy and Paste are refused as the keys refuse them, with
 * the keyboard's line [0.25.0]: they read — or wrote into — the place the hand is only passing through.
 */
export function runEditMenu(cmd: EditMenuCommand): void {
  if (cmd === 'undo') { editUndo(); return; }
  if (cmd === 'redo') { editRedo(); return; }
  const focused = document.activeElement;
  const scope = editScope(focused);
  if (scope.typing && focused instanceof HTMLElement) { fieldEdit(cmd, focused); return; }
  if (cmd !== 'copy' && useApp.getState().kfMenu) {
    log('info', 'edit', `${cmd === 'select_all' ? 'select all' : cmd}: the KEYFRAMES dialog is open — Esc closes it`);
    return;
  }
  if (cmd === 'select_all') {
    if (!editSelectAll(scope)) log('info', 'edit', scope.dialog ? 'select all: a dialog is open — nothing behind it is selected' : 'select all: nothing to select here');
    return;
  }
  // (as the keyboard: an app dialog up, the command is the dialog's and reaches nothing behind it — no gesture to wait for)
  if (!scope.dialog && kfGestureHeld()) { log('info', 'keyframes', heldLine(cmd)); return; }
  if (editClipboard(cmd, scope)) return;
  if ((cmd === 'copy' || cmd === 'cut') && copyPageSelection()) return;
  if (scope.dialog && cmd !== 'copy') log('info', 'edit', `${cmd}: a dialog is open — nothing behind it is ${cmd === 'paste' ? 'pasted into' : 'cut'}`);
  else if (scope.notesActive && cmd === 'cut') log('info', 'notes', 'SIGNAL NOTES has no cut — COPY NOTES, then Delete');
  else log('info', 'edit', cmd === 'paste' ? 'paste: nothing copied yet — copy keys or notes first' : `${cmd}: nothing selected`);
}

/**
 * The page's own selection outside a field (a line of the LOG, a caption) copied, as Ctrl-C copies it natively: the
 * document's copy command first, and when the WebView refuses it (a click on the native menu is no user gesture
 * inside the page) the async clipboard. False when nothing is selected on the page.
 */
function copyPageSelection(): boolean {
  const text = typeof window.getSelection === 'function' ? window.getSelection()?.toString() ?? '' : '';
  if (!text) return false;
  if (exec('copy')) return true;
  const clip = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
  if (!clip?.writeText) return false;
  clip.writeText(text).then(() => undefined, () => { /* the host keeps its clipboard */ });
  return true;
}

/** document.execCommand where the page has it (a WebView does; jsdom may not) — false when it did nothing. */
function exec(command: string, value?: string): boolean {
  try { return typeof document.execCommand === 'function' && document.execCommand(command, false, value); } catch { return false; }
}

function fieldSelection(el: HTMLElement): string {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const a = el.selectionStart, b = el.selectionEnd;
    return a != null && b != null && b > a ? el.value.slice(a, b) : '';
  }
  return window.getSelection()?.toString() ?? '';
}

/**
 * Edit › Select All / Copy / Cut / Paste with a text field focused: the field does it, as its own keys would.
 * A click on the native menu is no user gesture inside the page, so the WebView may refuse copy and cut by
 * execCommand; the selected text then goes through the async clipboard. A page may never paste by
 * execCommand: the async clipboard is asked, and when the host keeps it, the menu leaves the field alone
 * (Ctrl+V still pastes there) — nothing to warn about.
 */
function fieldEdit(cmd: 'cut' | 'copy' | 'paste' | 'select_all', el: HTMLElement): void {
  el.focus();                                                        // (the menu took the window's focus; the field is still the page's)
  if (cmd === 'select_all') {
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.select(); else exec('selectAll');
    return;
  }
  const clip = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
  if (cmd === 'paste') {
    if (!clip?.readText) return;
    clip.readText().then((text) => { if (text && document.activeElement === el) exec('insertText', text); }, () => { /* the host keeps its clipboard */ });
    return;
  }
  if (exec(cmd)) return;
  const text = fieldSelection(el);
  if (!text || !clip?.writeText) return;
  clip.writeText(text).then(() => { if (cmd === 'cut' && document.activeElement === el) exec('delete'); }, () => { /* the host keeps its clipboard */ });
}
