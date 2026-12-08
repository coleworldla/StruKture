/**
 * The selection an undo step carries (engine/notes.ts SelSnap) — registered with notes.ts at this module's load, so the
 * engine never imports the editor. An undo swaps in copies of the keys, and the selection used to let go of all of them:
 * after Ctrl+Z nothing was selected, and a Delete after it deleted nothing Cole could see coming back. A step now records
 * its keys by lane and index when it is taken (the keys its edit was about to change), and an undo selects the keys at
 * those places again — a redo, the keys as the edit had left them.
 *
 * The selected lane comes back with them only when the step changes keys on it and a restored key lies on it — judged
 * by what the undo or redo gives back (engine/notes hands over the lanes whose keys it changes), never by the recorded
 * selection alone: a step records whatever is selected when it is taken, and a cue from M usually carries the key
 * clicked to pick a lane. Any other step (a cue, a SIGNAL NOTES, section or tempo edit) leaves the lane selected now as
 * it is — a tempo edit re-times every key so it keeps its time on the audio, and engine/notes judges a key by that time,
 * never by its beat number, so the keys it only re-timed are no change. The view follows the same rule: under EXPAND
 * the lane shown alone stays the selected lane, and only a key the undo or redo changed on another lane lets EXPAND go
 * (or opens a folded parameter). A redo onto the pick its undo left gives back the pick from before the Ctrl+Z.
 *
 * Outside the import cycle (editCommands.ts imports it for the side effect): everything below reads the engine at call
 * time only.
 */
import { E, type KfPoint, type KfTrack } from '@/engine/state';
import { kfSelectionChanged, kfUi, pruneKfSelection, selectedKeys } from '@/engine/drawKf';
import { setKfSolo } from '@/engine/keyframes';
import { ownerOfTrack, patchGroup } from '@/engine/parameterGroups';
import { setUndoSelectionHooks, type LanePick, type RedoPick, type SelSnap } from '@/engine/notes';
import { useApp } from '@/store/app';

/**
 * The selection now, by (lane, index). One pass over every lane's keys into a map — never an indexOf per selected key:
 * Ctrl-A on a 200k-key lane would be quadratic, at every undo step taken with it.
 */
export function captureUndoSelection(): SelSnap {
  const app = useApp.getState();
  const sel = selectedKeys();
  const keys: [string, number][] = [];
  if (sel.length) {
    const where = new Map<KfPoint, [string, number]>();
    for (const tr of E.kfTracks) {
      const ks = tr.keys;
      for (let i = 0; i < ks.length; i++) where.set(ks[i], [tr.id, i]);
    }
    for (const k of sel) {
      const w = where.get(k);
      if (w) keys.push([w[0], w[1]]);
    }
  }
  return { keys, single: !kfUi.multi.size && !!kfUi.keySel, kfSel: app.kfSel, kfSelAuto: app.kfSelAuto };
}

/**
 * Select again what a step recorded: each (lane, index) the lanes still hold — one key as the single selection when it
 * was one, else the marquee set. The selected lane comes back, as it was chosen, when the undo or redo changed its keys
 * (`changedLanes`) and a restored key lies on it (a lane the app picked stays the app's: setKfSel would make it Cole's
 * pick, and F from another panel would key it); else the lane selected now stays. A key the undo or redo changed that
 * is hidden now is shown — a folded parameter opens (Ctrl-A's rule), EXPAND on another lane lets go — but the zoom, the
 * scroll and a lane shown alone around the keys are the view's own and stay, and a lane still shown alone keeps the
 * selection on itself. A recorded key it left alone is no key of the step's (a cue from M carries the key clicked to
 * pick a lane): it is selected again only where it can be seen, and never un-hides anything.
 *
 * A redo is also handed the pick its undo replaced and the one that undo left (`pick`): while the lane selected is
 * still the one the undo left, the one before the Ctrl+Z comes back — the round trip ends where it began. Returns the
 * lane pick this restore leaves (an undo records it for its redo).
 */
export function restoreUndoSelection(s: SelSnap, changedLanes: ReadonlySet<string>, pick?: RedoPick): LanePick {
  const byId = new Map<string, KfTrack>(E.kfTracks.map((t) => [t.id, t]));
  const found: { tr: KfTrack; i: number; key: KfPoint }[] = [];
  for (const [id, i] of s.keys) {
    const tr = byId.get(id);
    const key = tr?.keys[i];
    if (tr && key) found.push({ tr, i, key });
  }
  // (the pick as the undo or redo found it: read before anything below moves the view)
  const now = useApp.getState();
  const was: LanePick = { kfSel: now.kfSel, kfSelAuto: now.kfSelAuto };
  if (s.single && found.length === 1) {
    kfUi.multi = new Set();
    kfUi.keySel = { trId: found[0].tr.id, i: found[0].i, key: found[0].key };
  } else {
    kfUi.multi = new Set(found.map((f) => f.key));
    kfUi.keySel = null;
  }
  // Only the lanes whose keys the undo or redo changed are shown again: a recorded key on a lane it left alone let go
  // of the EXPAND Cole was working in (0.23.1 kept it) and came back selected beside a pick on the lane shown alone —
  // a key hidden there is pruned below instead, and nothing is selected that cannot be seen.
  const lanes = new Set<string>();
  for (const f of found) if (changedLanes.has(f.tr.id)) lanes.add(f.tr.id);
  if (lanes.size) {
    // Un-hide first, prune once at the end: the folded parameters open before EXPAND lets go, and EXPAND lets go
    // through setKfSolo, not expandLane(null) — that one prunes on the spot, while a restored key's parameter is still
    // folded, and the key was dropped from the selection it had just been put back in.
    const folded = new Set<string>();
    for (const id of lanes) { const g = ownerOfTrack(id)?.group; if (g?.collapsed) folded.add(g.id); }
    for (const id of folded) patchGroup(id, { collapsed: false }, false);
    if (E.kfSolo && [...lanes].some((id) => id !== E.kfSolo)) setKfSolo(null);
  }
  // After the keys: a lane still shown alone is the selected lane (expandLane's rule — F, paste and the footer act on
  // what is on screen), so a step taken with another lane picked and no key of its own there (a cue from M, a SIGNAL
  // NOTES, section or tempo edit, an MCP set_keyframes) leaves the selected lane on the one shown. A changed key on
  // another lane has already let EXPAND go above.
  const solo = E.kfSolo && byId.has(E.kfSolo) ? E.kfSolo : null;
  // (the lane shown alone is Cole's pick, as expandLane made it — never the step's kfSelAuto, which a song load set)
  if (solo) { const app = useApp.getState(); if (app.kfSel !== solo || app.kfSelAuto) app.setKfSel(solo); }
  // A redo onto the pick its undo left: the pick before the Ctrl+Z comes back, as it was chosen. The undo of a key step
  // shows the step's lane, and the redo changes that lane too — by the rule below the undo's pick stayed, the key
  // selected again (picked before the Ctrl+Z) lay on another lane, and F from another panel keyed the step's lane, or
  // nothing when the undo had put the app's own choice back. A pick made since the undo is Cole's: the rule below.
  else if (pick && samePick(was, pick.set) && (pick.back.kfSel == null || byId.has(pick.back.kfSel))) useApp.setState({ kfSel: pick.back.kfSel, kfSelAuto: pick.back.kfSelAuto });
  // With no lane shown alone, the step's lane comes back only with a key of its own: the undo or redo changed keys on it
  // AND a restored key lies on it. The recorded keys alone are no sign — a cue from M taken with the key clicked to pick
  // the lane records that key, and changes none. Any other step (a cue, a SIGNAL NOTES, section or tempo edit — the keys
  // it re-timed kept their time on the audio, and are no change — keys changed on other lanes only) leaves the selected
  // lane and how it was chosen exactly as they are, as 0.23.1 did:
  // putting the step's lane back lost Cole's later pick, and F from another panel then keyed the old lane — or nothing,
  // when the app had chosen it.
  else if (s.kfSel && byId.has(s.kfSel) && changedLanes.has(s.kfSel) && found.some((f) => f.tr.id === s.kfSel)) useApp.setState({ kfSel: s.kfSel, kfSelAuto: s.kfSelAuto });
  pruneKfSelection();
  kfSelectionChanged();
  const app = useApp.getState();
  return { kfSel: app.kfSel, kfSelAuto: app.kfSelAuto };
}

/** The same lane, chosen the same way (Cole's pick, or the app's). */
function samePick(a: LanePick, b: LanePick): boolean {
  return a.kfSel === b.kfSel && a.kfSelAuto === b.kfSelAuto;
}

setUndoSelectionHooks({ capture: captureUndoSelection, restore: restoreUndoSelection });
