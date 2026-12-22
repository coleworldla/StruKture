import { secondsToBeat, snapTempoBeat, songBarCounter } from './tempoMap';
/**
 * Signal Notes model: placement rules (no overlap on a lane), seeding from
 * analysis, note operations and the undo stack.
 */
import { create } from 'zustand';
import { E, allSongData, cueSigOf, onActiveSong, setNotes, songDataFor, type KfGroup, type KfPoint, type KfTrack, type ParameterGroup, type SigNote, type SnLane, type Cue } from './state';
import type { Analysis, Section } from './analysis';
import type { AbletonOrigin } from './abletonOrigin';
import { keepExportLinks } from './cueOrigin';
import { applyTempoMap, clearTempoMap, fitTempoMap, type TempoRange } from './tempoMap';
import { markDirty } from './tick';
import { markProjectDirty, useProject } from './projectStore';
import { bumpKeyframes } from './keyframes';
import { setSnapPrefs, usePrefs } from '@/persist/prefs';
import { log } from '@/log/log';
// (read at run time only — a song's name for the undo log; ./tick above already reaches the store, so this moves no module)
import { useApp } from '@/store/app';

/** Bumped whenever notes/lanes change so React parts (inspector, lane column) re-render. */
export const useNotes = create<{ rev: number }>(() => ({ rev: 0 }));
export function bumpNotes(): void {
  useNotes.setState((s) => ({ rev: s.rev + 1 }));
  markDirty();
  markProjectDirty('song');
}

export function totalBeats(): number {
  return E.A?.totalBeats ?? 64;
}

// ---------- beat-grid snap (the magnet) ----------

/** Grid divisions the magnet can snap to, in beats (4 = a bar in 4/4). */
export const SN_GRID_DIVS: { div: number; label: string }[] = [
  { div: 4, label: 'BAR' }, { div: 1, label: '1 BEAT' }, { div: 0.5, label: '½ BEAT' }, { div: 0.25, label: '¼ BEAT' },
];

export function gridLabel(div: number): string {
  return SN_GRID_DIVS.find((d) => d.div === div)?.label ?? `${div} beat`;
}

/** Round a beat position to the nearest multiple of `div` (float-safe). */
export function snapBeat(b: number, div: number): number {
  if (!(div > 0)) return b;
  return Math.round(Math.round(b / div) * div * 1e6) / 1e6;
}

export function snSnapOn(): boolean { return usePrefs.getState().snSnap; }
export function snGridDiv(): number { return usePrefs.getState().snGrid; }

/**
 * Beat → grid position while the magnet is on (Alt-drag bypasses it); free
 * placement, rounded to 0.01 beat, otherwise.
 */
export function snSnap(b: number, bypass = false): number {
  const p = usePrefs.getState();
  return p.snSnap && !bypass ? (E.A ? snapTempoBeat(E.A, b, p.snGrid) : snapBeat(b, p.snGrid)) : Math.round(b * 100) / 100;
}

/** Shortest note an edge drag may leave: half a beat, or one grid cell when the grid is finer. */
export function snMinDur(bypass = false): number {
  const p = usePrefs.getState();
  return p.snSnap && !bypass ? Math.min(0.5, p.snGrid) : 0.5;
}

/** Re-render the notes panel without touching the project's dirty flag (view state only). */
function refreshNotes(): void {
  useNotes.setState((s) => ({ rev: s.rev + 1 }));
  markDirty();
}
export function refreshNotesView(): void { refreshNotes(); }

// ---------- rows: height per lane, one lane alone, vertical scroll ----------

/** Drag on a lane's lower edge: its row weight (1 = normal). `commit` marks the project dirty (pointer up). */
export function setLaneHeight(i: number, weight: number, commit = false): void {
  const l = E.lanes[i];
  if (!l) return;
  const h = laneHeightStored(weight);
  if (h == null) delete l.h; else l.h = h;
  if (commit) bumpNotes(); else refreshNotes();
}

/** The row weight setLaneHeight stores for `weight`: clamped to 0.5–6, to 1/100 — none for the normal height. */
function laneHeightStored(weight: number): number | undefined {
  const w = Math.round(Math.max(0.5, Math.min(6, weight)) * 100) / 100;
  return Math.abs(w - 1) < 0.01 ? undefined : w;
}

/**
 * The lane menu's Taller / Shorter / Normal row: one undo step, taken only when the row's height changes. At the limit
 * (×6, ×0.5) or already there the row stays as it is, and a step then would be an empty Ctrl+Z — which, as every push
 * sets the song's redo aside, also threw a pending Ctrl+Y away. Returns whether the row changed.
 */
export function editLaneHeight(i: number, weight: number): boolean {
  const l = E.lanes[i];
  if (!l || laneHeightStored(weight) === l.h) return false;
  pushUndo();
  setLaneHeight(i, weight, true);
  return true;
}

/** ⤢ on a lane: show it alone (null = all lanes). View state, kept across songs. */
export function setSnSolo(lane: number | null): void {
  const next = lane != null && E.lanes[lane] ? lane : null;
  if (next === E.snSolo) return;
  E.snSolo = next;
  E.snScrollY = 0;
  log('info', 'notes', next != null ? `showing only ${E.lanes[next].name} — ⤡ (or Esc) brings the other lanes back` : 'showing all lanes');
  refreshNotes();
}

/**
 * Wheel over the notes / lane names, or the scrollbar, once the rows outgrow the
 * panel. Clamped to the real range: an unclamped value kept growing past the
 * end, and the wheel then looked dead on the way back.
 */
export function scrollNotesRows(dy: number, maxScroll: number): void {
  E.snScrollY = Math.max(0, Math.min(Math.max(0, maxScroll), E.snScrollY + dy));
  markDirty();
}

/** ROWS − / +: the height of a weight-1 row; 0 lets the rows fit the panel. */
export function setSnRowPx(px: number): void {
  E.snRowPx = px > 0 ? Math.round(Math.max(26, Math.min(260, px))) : 0;
  refreshNotes();
}

export function stepSnRowPx(dir: 1 | -1, base: number, fit: number): void {
  if (dir > 0) { setSnRowPx(Math.max(base * 1.25, 26)); log('info', 'notes', `rows → ${E.snRowPx} px (Alt-wheel over the notes scrolls them)`); return; }
  const next = base / 1.25;
  if (next <= fit + 0.5) { setSnRowPx(0); log('info', 'notes', 'rows fit the panel again'); } else { setSnRowPx(next); log('info', 'notes', `rows → ${E.snRowPx} px`); }
}

export function toggleSnSnap(): boolean {
  const on = !usePrefs.getState().snSnap;
  setSnapPrefs({ snSnap: on });
  log('info', 'notes', on ? `magnet on · notes snap to the ${gridLabel(usePrefs.getState().snGrid)} grid (hold Alt to bypass)` : 'magnet off · free placement');
  refreshNotes();
  return on;
}

export function setSnGrid(div: number): void {
  if (!SN_GRID_DIVS.some((d) => d.div === div)) return;
  setSnapPrefs({ snGrid: div });
  log('info', 'notes', `snap grid → ${gridLabel(div)}`);
  refreshNotes();
}

/**
 * Snap existing notes to the grid: start and end both land on grid lines (a
 * note never shrinks below half a beat or one grid cell, whichever is smaller)
 * and the no-overlap rule still applies, earliest note first. Returns how many
 * notes moved or resized.
 */
export function quantizeNotesIn(ids: Iterable<string>, div: number, notes: SigNote[], tb: number, analysis?: Analysis): number {
  const set = new Set(ids);
  const minDur = Math.min(0.5, div);
  const snap = (b: number) => analysis ? snapTempoBeat(analysis, b, div) : snapBeat(b, div);
  let moved = 0;
  for (const nn of [...notes].sort((a, b) => a.start - b.start)) {
    if (!set.has(nn.id)) continue;
    const end = snap(nn.start + nn.dur);
    let start = snap(nn.start);
    const dur = Math.max(minDur, end - start);
    start = snLegal(nn.lane, nn.id, start, dur, notes, tb);
    if (Math.abs(start - nn.start) > 1e-6 || Math.abs(dur - nn.dur) > 1e-6) { nn.start = start; nn.dur = dur; moved++; }
  }
  return moved;
}

/**
 * Right-click › Snap to grid: quantize the given notes as one undo step — and none when every one is on the grid
 * already. The notes are snapped on a copy first (the same rule over the same neighbours, so the same count): a step
 * taken for notes that do not move is an empty Ctrl+Z, and as every push sets the song's redo aside, the click also
 * threw a pending Ctrl+Y away.
 */
export function quantizeNotes(ids: Iterable<string>, div = snGridDiv()): number {
  const set = new Set(ids);
  if (!set.size) return 0;
  const tb = totalBeats(), A = E.A ?? undefined;
  const said = (n: number) => log('info', 'notes', `snapped ${n} of ${set.size} note${set.size === 1 ? '' : 's'} to the ${gridLabel(div)} grid`);
  if (!quantizeNotesIn(set, div, E.notes.map((nn) => ({ ...nn })), tb, A)) { said(0); return 0; }
  pushUndo();
  const n = quantizeNotesIn(set, div, E.notes, tb, A);
  said(n);
  bumpNotes();
  return n;
}

export function newNoteId(): string {
  return 'sn' + Math.round(Math.random() * 1e6);
}

/**
 * Nearest legal start for a note of `dur` beats on `lane`, ignoring note `id`.
 * Candidates are flush against every neighbour edge, nearest first — this
 * guarantees zero overlap.
 */
export function snLegal(lane: number, id: string, start: number, dur: number, notes: SigNote[] = E.notes, tb = totalBeats()): number {
  start = Math.max(0, Math.min(tb - dur, start));
  const others = notes.filter((n) => n.lane === lane && n.id !== id).sort((a, b) => a.start - b.start);
  const free = (st: number) => st >= 0 && st + dur <= tb && !others.some((o) => st < o.start + o.dur && st + dur > o.start);
  if (free(start)) return start;
  const cands: number[] = [];
  for (const o of others) cands.push(o.start - dur, o.start + o.dur);
  cands.push(0, tb - dur);
  const ok = cands.filter(free).sort((a, b) => Math.abs(a - start) - Math.abs(b - start));
  return ok.length ? ok[0] : start;
}

/** Neighbour bounds on a lane for edge-resizing: [earliest allowed start, latest allowed end]. */
export function snBounds(lane: number, id: string, start: number, end: number, notes: SigNote[] = E.notes, tb = totalBeats()): [number, number] {
  let lo = 0;
  let hi = tb;
  for (const o of notes) {
    if (o.lane !== lane || o.id === id) continue;
    const oe = o.start + o.dur;
    if (oe <= start + 1e-6) lo = Math.max(lo, oe);
    if (o.start >= end - 1e-6) hi = Math.min(hi, o.start);
  }
  return [lo, hi];
}

/** Seed notes from the analysis, exactly as the prototype's `buildSigNotes`. */
export function buildSigNotes(A: Analysis): SigNote[] {
  const tb = A.totalBeats;
  let id = 0;
  const notes: SigNote[] = [];
  const add = (lane: number, startB: number, durB: number, label: string, vel: number, curve: string) => {
    startB = Math.max(0, Math.min(tb - durB, startB));
    notes.push({ id: 'sn' + ++id, lane, start: startB, dur: durB, label, velocity: Math.min(1, vel), curve });
  };
  const topEv = (list: { t: number; intensity: number }[], count: number, minGapB: number) => {
    const sorted = [...list].sort((a, b) => b.intensity - a.intensity);
    const out: { beat: number; e: { t: number; intensity: number } }[] = [];
    for (const e of sorted) {
      const beat = secondsToBeat(A, e.t);
      if (out.every((o) => Math.abs(o.beat - beat) > minGapB)) { out.push({ beat, e }); if (out.length >= count) break; }
    }
    return out.sort((a, b) => a.beat - b.beat);
  };
  topEv(A.events.KICK, 5, 4).forEach(({ beat, e }) => add(0, snapTempoBeat(A, beat, 1), 1, 'Drum hit', e.intensity, 'hit'));
  topEv(A.events.SNARE, 4, 6).forEach(({ beat, e }) => add(1, snapTempoBeat(A, beat, 1), 1.5, 'Bass drop', e.intensity, 'snap'));
  topEv(A.events.HAT, 3, 8).forEach(({ beat, e }) => add(4, snapTempoBeat(A, beat, 1), 2, 'High shimmer', e.intensity * 0.9 + 0.1, 'pulse'));
  A.sections.slice(0, 5).forEach((s, i) => {
    const sb = secondsToBeat(A, s.start);
    const len = Math.min(8, (secondsToBeat(A, s.end) - secondsToBeat(A, s.start)));
    if (i % 2 === 0) add(3, snapTempoBeat(A, sb, 1), Math.max(2, Math.round(len)), 'Mid swell', 0.75, 'ramp');
    else add(5, snapTempoBeat(A, sb, 1), Math.max(2, Math.round(len)), 'Vocal rise', 0.65, 'slow');
  });
  return notes;
}

export function findNote(id: string | null): SigNote | undefined {
  return id ? E.notes.find((n) => n.id === id) : undefined;
}

export function addNote(lane: number, wantStart: number, dur = 2): SigNote {
  pushUndo();
  const start = snLegal(lane, '', wantStart, dur);
  const nn: SigNote = { id: newNoteId(), lane, start, dur, label: 'New note', velocity: 0.78, curve: 'pluck' };
  E.notes.push(nn);
  bumpNotes();
  return nn;
}

export function duplicateNote(nn: SigNote): SigNote {
  pushUndo();
  const c2: SigNote = { ...nn, id: newNoteId(), start: snLegal(nn.lane, '', nn.start + nn.dur, nn.dur), kf: nn.kf ? (JSON.parse(JSON.stringify(nn.kf)) as KfPoint[]) : undefined };
  E.notes.push(c2);
  bumpNotes();
  return c2;
}

export function deleteNote(id: string): void {
  pushUndo();
  E.snMulti.delete(id);
  setNotes(E.notes.filter((n) => n.id !== id));
  bumpNotes();
}

// ---------- multi-selection (marquee / ctrl-click / Ctrl-A) ----------

/** Delete several notes as one undo step. Returns how many went. */
export function deleteNotes(ids: Iterable<string>): number {
  const set = new Set(ids);
  const before = E.notes.length;
  if (!set.size) return 0;
  pushUndo();
  setNotes(E.notes.filter((n) => !set.has(n.id)));
  for (const id of set) E.snMulti.delete(id);
  const n = before - E.notes.length;
  log('info', 'notes', `deleted ${n} note${n === 1 ? '' : 's'}`);
  bumpNotes();
  return n;
}

export function setMultiSel(ids: Iterable<string>): void {
  E.snMulti = new Set(ids);
  bumpNotes();
}

export function toggleMultiSel(id: string): void {
  if (E.snMulti.has(id)) E.snMulti.delete(id); else E.snMulti.add(id);
  bumpNotes();
}

export function clearMultiSel(): boolean {
  if (!E.snMulti.size) return false;
  E.snMulti.clear();
  bumpNotes();
  return true;
}

export function selectAllNotes(): number {
  E.snMulti = new Set(E.notes.map((n) => n.id));
  bumpNotes();
  return E.snMulti.size;
}

// ---------- lanes (project-wide) ----------

const EXTRA_LANE_PALETTE = ['#5b9bd5', '#6fcf97', '#e8a94e', '#9b7ed9', '#e88da3', '#7dd8ff', '#ffc94d', '#ff8a3d', '#6ee7b7', '#f36f7c'];

export function addLane(): void {
  pushUndo();
  E.lanes.push({ name: `Lane ${E.lanes.length + 1}`, color: EXTRA_LANE_PALETTE[E.lanes.length % EXTRA_LANE_PALETTE.length] });
  bumpNotes();
}

/**
 * The lane-name input, on every keystroke. It takes no undo step, so the step under it is settled first: its edit is
 * over by the time a name is typed, and the rename must not read as that step's lane change when an undo in another
 * song asks what the steps above it did to the lanes (an edit made with no step is nobody's step).
 */
export function renameLane(i: number, name: string): void {
  if (!E.lanes[i] || E.lanes[i].name === name) return;
  settleTopStep();
  E.lanes[i].name = name;
  bumpNotes();
}

/**
 * Lanes are project-wide while notes are per song: a lane index map
 * (`map[old] = new`, −1 drops) is applied to EVERY song's notes, not just the
 * active one. `engine/lanes.ts` wraps this with the MIDI bindings and the view
 * state (moving, deleting, the lane menu).
 */
export function remapLaneNotes(map: number[]): number {
  let dropped = 0;
  for (const [, d] of allSongData()) {
    const before = d.notes.length;
    d.notes = d.notes.filter((n) => (map[n.lane] ?? -1) >= 0);
    for (const n of d.notes) n.lane = map[n.lane];
    dropped += before - d.notes.length;
  }
  if (E.songId) E.notes = songDataFor(E.songId).notes;
  else { E.notes = E.notes.filter((n) => (map[n.lane] ?? -1) >= 0); for (const n of E.notes) n.lane = map[n.lane]; }
  return dropped;
}

// ---------- undo and redo (60 items shared; notes + lanes + cues of the active song; lane operations also keep the other songs' notes) ----------

/**
 * The KEYFRAMES selection a step carries: each key by its lane and its index there — an undo swaps in copies of the
 * keys, so a reference would name nothing — whether it was the one selected key or several, and the selected lane with
 * how it was chosen (kfSelAuto: the app's choice is no pick of Cole's).
 */
export interface SelSnap { keys: [laneId: string, index: number][]; single: boolean; kfSel: string | null; kfSelAuto: boolean }

interface Snapshot {
  /** Opt-in reuse history. Ordinary edits never capture or inspect these payloads. */
  transaction?: ScopedTransaction;
  scopedRedoAside?: ScopedRedoAside[];
  songId: string | null; notes: SigNote[]; lanes: SnLane[]; cues: Cue[]; sections: Section[] | null; kfTracks: KfTrack[] | null; paramGroups?: ParameterGroup[]; kfGroups?: KfGroup[]; tempoMap?: TempoRange[]; beats?: number[]; downbeats?: number[]; totalBeats?: number; others?: Record<string, SigNote[]>;
  /** the sections were edited by hand when the step was taken (SongData.sectionsEdited): an undo gives that back with them [0.64.0] */
  sectionsEdited?: boolean;
  /** the audio `beats`, `downbeats`, `totalBeats` and `sections` were read from (audioSig): they are given back onto that audio only [0.64.0] */
  audio?: string;
  /**
   * The song's TC offset, in a step that opted in (pushUndo({ tcOffset: true }): an Ableton Live Set import that sets
   * it) [0.53.0] — its undo puts the offset back and its redo the import's. No other step carries it: the TC OFFSET field
   * takes no step, and undoing an unrelated edit must never take back an offset typed since.
   */
  tc?: { songId: string; offset: string };
  /** [0.56.0] where the song sits in its Live Set, in a step that opted in (pushUndo({ abletonOrigin: true }): an Ableton
   *  import keeps it with the song) — its undo puts back where the song sat before, its redo the import's */
  ab?: { songId: string; origin: AbletonOrigin | null };
  /**
   * The lanes (as JSON) this step's edit left behind — recorded when its edit is over: the next step is pushed, the
   * active song changes, or a lane is renamed with no step of its own (settleTopStep). Absent while the step is the
   * topmost and nothing has settled it: its edit may still be under way, and the lanes now are its lanes.
   */
  after?: string;
  /** this push recorded the `after` of the step under it — a step given back (discardLastUndo) takes that back too */
  settledBelow?: boolean;
  /** what the step did, for the log (`edit(what)`, a gesture) — a step with none is named by the area it changed */
  label?: string;
  /** the selection when the step was taken (the keys its edit was about to change): an undo selects them again */
  sel?: SelSnap;
  /** creation order: over the budget, the oldest item goes */
  seq: number;
  /**
   * The redo this push set aside — a new edit ends the redo, but an edit that changed nothing gives its step back
   * (discardLastUndo), and the redo with it. Dropped once the step's edit is over: an undo or a redo, a song switch —
   * and the next push, which keeps it (belowHolds) to give back if that push is given back, until that step stays too.
   */
  redoAside?: Map<string | null, RedoEntry[]>;
  /** the item the budget took out for this push — given back with the step, dropped with redoAside */
  evicted?: EvictedItem;
  /**
   * What this push took from the step under it (`step`, by identity), whose edit it ended: that step's redoAside and
   * evicted. A step given back gives them back to it — as `settledBelow` reopens its `after` — so a no-op pushed and
   * given back on top of a key run's step (a BEND slider click that bent nothing, a key dragged out and back) leaves
   * the run as it found it: the run come back to where it began still gives back the redo it set aside and the step
   * the budget evicted for it. Dropped for good once this step stays (the next push, an undo or a redo, a song switch).
   */
  belowHolds?: { step: Snapshot; redoAside?: Map<string | null, RedoEntry[]>; scopedRedoAside?: ScopedRedoAside[]; evicted?: EvictedItem };
  /**
   * The project's save state when the step was taken (useProject's savedAt and rev): a step given back after a save
   * puts the keys back where the step found them while the file holds the place its edit had reached (savedSince).
   */
  saved?: { at: number; rev: number };
  /** each SIGNAL NOTES lane's identity (laneIdentity), in the order of `lanes`: a restore gives the copies these back */
  laneIds?: number[];
}

/** A step undone: what the undo took away, put back by a redo while the song is still exactly as the undo left it. */
interface RedoEntry {
  seq: number; songId: string | null; label?: string;
  /** the state the undo took away — captured fresh right before it restored */
  redo: Snapshot;
  /** the song as the undo left it (songSig): a redo onto anything else is refused */
  restored: RedoSig;
  /** the undo gave the SIGNAL NOTES lanes back (that step's edit had changed them) */
  restoreLanes: boolean;
  /** the undone step carried every song's notes (a lane operation) */
  allSongs: boolean;
  /** the selection at the undo — the keys as the edit had left them: a redo selects them again */
  sel?: SelSnap;
  /**
   * the lane pick the undo replaced and the one its restore left (RedoPick): a redo onto the latter gives the former
   * back — the Ctrl+Z then Ctrl+Y round trip ends on the pick it began with
   */
  pick?: RedoPick;
}
/**
 * The song as an undo left it, for its redo to check against (sameSongSig): its JSON text but for the keyframe lanes,
 * and those lanes as JSON reads them (kfSig: no field when JSON would write none). The keys as text were a 5 MB string
 * written at the undo and again at the redo; kept as objects they were 20 MB a redo entry — packed, a key's beat and
 * value are two numbers in a typed array (5 MB), compared key by key, and once the redo passes the check they are
 * unpacked as the redo step's own copy of the lanes (kfSigCopy → captureSnapshot).
 */
interface RedoSig { text: string; kf: KfSig }
type EvictedItem = { kind: 'undo'; snap: Snapshot } | { kind: 'redo'; songId: string | null; entry: RedoEntry };

const undoStack: Snapshot[] = [];
/** one redo stack per song, the top last: a song's Ctrl+Y only ever redoes that song's own undo */
const redoStacks = new Map<string | null, RedoEntry[]>();
/** the budget of the undo steps and the redo entries together, every song's */
export const UNDO_LEVELS = 60;
let songHooked = false;
let seqNo = 0;
let hasScopedHistory = false;
let transactionRunning = false;
interface ScopedRedoAside { songId: string | null; entry: RedoEntry; index: number }
export interface UndoTransaction<T> { label: string; songIds: readonly string[]; capture(): T; restore(snapshot: T): void; signature(): string; apply(): void }
interface ScopedTransaction { songIds: readonly string[]; before: unknown; after: unknown; beforeSig: string; afterSig: string; restore(snapshot: unknown): void; signature(): string }
const scopeMatches = (t: ScopedTransaction, songId: string | null): boolean => !t.songIds.length || (songId !== null && t.songIds.includes(songId));
const scopesIntersect = (t: ScopedTransaction, songs: readonly string[]): boolean => !songs.length || !t.songIds.length || songs.some((id) => t.songIds.includes(id));

/** One physical redo entry is shared by every participant; no aliases can replay it twice. */
function takeScopedRedos(songs: readonly string[]): ScopedRedoAside[] | undefined {
  if (!hasScopedHistory) return undefined;
  const removed: ScopedRedoAside[] = [];
  for (const [songId, entries] of redoStacks) {
    const keep = entries.filter((entry, index) => {
      if (!entry.redo.transaction || !scopesIntersect(entry.redo.transaction, songs)) return true;
      removed.push({ songId, entry, index }); return false;
    });
    if (keep.length !== entries.length) { if (keep.length) redoStacks.set(songId, keep); else redoStacks.delete(songId); }
  }
  return removed.length ? removed : undefined;
}

/** Apply atomically before touching history, so failed/no-op work cannot consume redo or the budget. */
export function runUndoTransaction<T>(o: UndoTransaction<T>): { changed: boolean; error?: string } {
  if (transactionRunning) return { changed: false, error: 'Nested undo transactions are not supported' };
  let before: T; let beforeSig: string; let after: T; let afterSig: string;
  const lanes = JSON.stringify(E.lanes);
  const saved = saveStamp();
  try { before = o.capture(); beforeSig = o.signature(); } catch (e) { return { changed: false, error: (e as Error).message }; }
  transactionRunning = true;
  try {
    o.apply(); afterSig = o.signature();
    if (afterSig === beforeSig) return { changed: false };
    after = o.capture();
  } catch (e) {
    try { o.restore(before); } catch (restoreError) { return { changed: false, error: `${(e as Error).message}; rollback failed: ${(restoreError as Error).message}` }; }
    return { changed: false, error: (e as Error).message };
  } finally { transactionRunning = false; }
  hookSongSwitch(); hasScopedHistory = true;
  const transaction: ScopedTransaction = { songIds: [...new Set(o.songIds)], before, after, beforeSig, afterSig, signature: o.signature, restore: (s) => o.restore(s as T) };
  const snap: Snapshot = { songId: E.songId, notes: [], lanes: JSON.parse(lanes) as SnLane[], cues: [], sections: null, kfTracks: null, seq: ++seqNo, after: lanes, label: o.label, saved, transaction };
  const below = takeHolds(undoStack[undoStack.length - 1]); if (below) snap.belowHolds = below;
  const top = undoStack[undoStack.length - 1]; if (top && top.after === undefined) { top.after = lanes; snap.settledBelow = true; }
  const aside = new Map<string | null, RedoEntry[]>();
  for (const [id, entries] of redoStacks) if (scopeMatches(transaction, id)) { aside.set(id, entries); redoStacks.delete(id); }
  if (aside.size) snap.redoAside = aside;
  snap.scopedRedoAside = takeScopedRedos(transaction.songIds);
  undoStack.push(snap); const evicted = evictOverBudget(); if (evicted) snap.evicted = evicted;
  return { changed: true };
}

function undoTransaction(s: Snapshot, index: number): boolean {
  const t = s.transaction!;
  try {
    if (t.signature() !== t.afterSig) { log('warn', 'edit', `undo refused — ${s.label} changed in an affected song or library`); return false; }
    t.restore(t.before);
  } catch (e) { try { t.restore(t.after); } catch { /* caller reports its restoration failure */ } log('warn', 'edit', `undo refused — ${(e as Error).message}`); return false; }
  undoStack.splice(index, 1);
  if (undoStack[index]) delete undoStack[index].settledBelow;
  const own = redoStacks.get(E.songId) ?? [];
  own.push({ seq: s.seq, songId: E.songId, label: s.label, redo: s, restored: { text: '', kf: kfSig([]) }, restoreLanes: false, allSongs: false });
  redoStacks.set(E.songId, own);
  for (const step of undoStack) dropHolds(step);
  dropHolds(s);
  log('info', 'edit', `undo · ${s.label} · ${undoStack.length} left`);
  return true;
}

function scopedRedoFor(songId: string | null): { owner: string | null; index: number; entry: RedoEntry } | undefined {
  if (!hasScopedHistory) return undefined;
  let best: { owner: string | null; index: number; entry: RedoEntry } | undefined;
  for (const [owner, entries] of redoStacks) for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (entry.redo.transaction && scopeMatches(entry.redo.transaction, songId) && (!best || entry.seq < best.entry.seq)) best = { owner, index, entry };
  }
  return best;
}

function redoTransaction(found: { owner: string | null; index: number; entry: RedoEntry }): boolean {
  const { owner, index, entry } = found; const s = entry.redo; const t = s.transaction!;
  const remove = () => { const own = redoStacks.get(owner)!; own.splice(index, 1); if (!own.length) redoStacks.delete(owner); };
  try {
    if (t.signature() !== t.beforeSig) { remove(); log('warn', 'edit', `redo refused — ${s.label} changed since its undo`); return false; }
    t.restore(t.after);
  } catch (e) { try { t.restore(t.before); } catch { /* caller reports its restoration failure */ } log('warn', 'edit', `redo refused — ${(e as Error).message}`); return false; }
  remove();
  if (settleTopStep()) s.settledBelow = true;
  undoStack.push(s); evictOverBudget();
  for (const step of undoStack) dropHolds(step);
  log('info', 'edit', `redo · ${s.label}`);
  return true;
}

/**
 * The KEYFRAMES selection, through hooks the shell registers (shell/undoSelection.ts) — notes.ts never imports the
 * editor. With none (engine-only tests) a step carries no selection and undo is as it was. A `var`, set at run time:
 * the shell may register before this module's body has run, and nothing here reads it at load.
 *
 * `restore` is also told which lanes the undo or redo changed the keys of (keyLanesChanged): the step's recorded
 * selection is whatever was selected when it was taken — a cue from M usually carries the key clicked to pick a lane —
 * so it cannot say what the step gave back. The selected lane comes back only on a lane the step changed, and only the
 * keys on such a lane are shown again (EXPAND let go, a folded parameter opened).
 *
 * `restore` returns the lane pick it leaves. An undo records it on its redo entry with the pick it replaced (RedoPick),
 * and the redo hands both back: the undo of a key step shows the step's lane, and its redo — which changes that lane
 * too — must not keep that pick over the one Cole had before the Ctrl+Z (F from another panel keyed the step's lane, or
 * nothing when the undo had put the app's own choice back). A pick made since the undo is Cole's, and stays.
 */
export interface UndoSelectionHooks { capture(): SelSnap; restore(s: SelSnap, changedLanes: ReadonlySet<string>, pick?: RedoPick): LanePick | void }
/** The selected lane and how it was chosen — a SelSnap's kfSel / kfSelAuto. */
export interface LanePick { kfSel: string | null; kfSelAuto: boolean }
/** The pick an undo replaced (`back`) and the pick its restore left (`set`): a redo onto `set` puts `back` again. */
export interface RedoPick { back: LanePick; set: LanePick }
// eslint-disable-next-line no-var
var selHooks: UndoSelectionHooks | undefined;
export function setUndoSelectionHooks(h: UndoSelectionHooks | null): void {
  selHooks = h ?? undefined;
}
function captureSel(): SelSnap | undefined {
  try { return selHooks?.capture(); } catch { return undefined; }
}
function restoreSel(s: SelSnap | undefined, changedLanes: ReadonlySet<string>, pick?: RedoPick): LanePick | undefined {
  if (!s || !selHooks) return undefined;
  try { return selHooks.restore(s, changedLanes, pick) ?? undefined; } catch { /* a selection that cannot come back leaves the one the undo left */ return undefined; }
}

/**
 * The KEYFRAMES lanes whose keys differ between the state a restore puts back (`s`, a step's copy — its kfTracks null
 * when it holds no lanes, and then none are touched) and the state it replaces (the lanes now), by lane id: a lane on
 * one side only is a lane changed. One pass per lane, with an early out — the lengths first, then key by key — so a
 * 200k-key lane costs one walk at most, never a comparison per pair. A field JSON wrote as null (a mode left undefined)
 * is the same field as the live one.
 *
 * A key is the same key when it lies at the same TIME on the audio, with the same value and mode: a tempo edit
 * (setSongTempoMap — the BPM / BEAT GRID editor, MCP set_tempo_map — or a song transfer that brings a tempo map)
 * re-times every key so it keeps its time, and each beat after the change point is another number. Judged by the raw
 * beats, the undo and the redo of that edit changed every lane with such a key, and the selected lane came back with a
 * key the step had recorded (a key clicked is how a lane gets picked): Cole's later pick was lost, as 0.23.1 never lost
 * it. So when the state put back is read on another tempo map than the live one, each side's beats are read as
 * seconds on that side's own timing (keyClocks) and compared to KEY_TIME_TOL; on the same timing the beats are
 * compared as they are, and only beats that differ are read as seconds too — a re-time onto the map already in place
 * (APPLY GRID with nothing changed, a Beat 1 anchor moved) leaves a float's last bit off on a key that kept its time.
 * A real step moves a key a thousandth of a beat at least (a fifth of a millisecond at 300 BPM), far past the bound.
 */
function keyLanesChanged(s: Pick<Snapshot, 'kfTracks' | 'tempoMap'>): Set<string> {
  const changed = new Set<string>();
  const restored = s.kfTracks;
  if (!restored) return changed;
  const replaced = E.kfTracks;
  const clocks = keyClocks(E.A ? fitTempoMap(s.tempoMap, E.A.dur) : null);
  const now = new Map<string, KfTrack>();
  for (const t of replaced) now.set(t.id, t);
  const seen = new Set<string>();
  for (const t of restored) {
    seen.add(t.id);
    const o = now.get(t.id);
    if (!o || !sameKeys(t.keys, o.keys, clocks)) changed.add(t.id);
  }
  for (const t of replaced) if (!seen.has(t.id)) changed.add(t.id);
  return changed;
}

/** How far apart (in seconds on the audio) two keys may lie and still be the one key: the float noise of a re-time. */
const KEY_TIME_TOL = 1e-6;

/**
 * The clocks two states' keys are read on — the one put back (`restored`: its tempo map, else the fixed grid) and the
 * live one — with whether they are the same timing (the ranges' starts and BPMs: a Beat 1 anchor re-phases the grid,
 * never a beat's time). Both run on the song's own beatDur: no step changes it, and a restore writes only the map.
 * Null with no analysis: nothing to read a beat on, and the beats are compared as they are.
 */
interface KeyClocks { same: boolean; restored: (beat: number) => number; live: (beat: number) => number }
function keyClocks(restoredMap: TempoRange[] | null | undefined): KeyClocks | null {
  const A = E.A;
  if (!A) return null;
  const a = restoredMap?.length ? restoredMap : null, b = A.tempoMap?.length ? A.tempoMap : null;
  let same = (a?.length ?? 0) === (b?.length ?? 0);
  for (let i = 0; same && a && b && i < a.length; i++) same = a[i].start === b[i].start && a[i].bpm === b[i].bpm;
  const live = beatClock(A.beatDur, b);
  return { same, restored: same ? live : beatClock(A.beatDur, a), live };
}

/**
 * A timing's beats as seconds on the audio: beatToSeconds (./tempoMap), with the first beat of each range worked out
 * once — the same sum in the same order — and a beat's range found by bisection. beatToSeconds walks the map from its
 * start for every beat: a 200k-key lane on a 512-range map was a hundred million steps a side.
 */
function beatClock(beatDur: number, map: TempoRange[] | null): (beat: number) => number {
  if (!map) return (b) => b * beatDur;
  const base: number[] = [];
  let acc = 0;
  for (let i = 0; i < map.length; i++) { base.push(acc); acc += ((map[i + 1]?.start ?? Infinity) - map[i].start) * map[i].bpm / 60; }
  return (b) => {
    // the last range whose first beat is at or before b (the first range for a beat before the song's start)
    let lo = 0, hi = map.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (base[mid] <= b) lo = mid; else hi = mid - 1; }
    return map[lo].start + (b - base[lo]) * 60 / map[lo].bpm;
  };
}

function sameKeys(a: KfPoint[], b: KfPoint[], clocks: KeyClocks | null): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    if (x === y) continue;
    // the beat: on the same timing an equal beat is the same time (no clock read), on another it may not be
    const bx = x[0], by = y[0];
    if ((bx !== by || (clocks && !clocks.same)) && !(clocks && Math.abs(clocks.restored(bx) - clocks.live(by)) <= KEY_TIME_TOL)) return false;
    const n = Math.max(x.length, y.length);
    for (let j = 1; j < n; j++) if ((x[j] ?? null) !== (y[j] ?? null)) return false;
  }
  return true;
}

/**
 * Which SIGNAL NOTES lane a lane object is, through the whole history — lanes have no id, and a note names its lane by
 * index only. A number per lane object, taken the first time a step sees it: a rename or a new row height keeps it (the
 * same object), a lane added takes a new one, and an undo or a redo that puts the lanes back gives each JSON copy the
 * number of the lane it copies (Snapshot.laneIds) — so a lane taken away and brought back by the history is the same
 * lane again, while a lane moved or deleted and undone elsewhere is told apart from the one that sat at its index.
 */
const laneIds = new WeakMap<SnLane, number>();
let nextLaneId = 1;
function laneIdentity(l: SnLane): number {
  let id = laneIds.get(l);
  if (id == null) { id = nextLaneId++; laneIds.set(l, id); }
  return id;
}

/**
 * The lanes these notes sit on: for each index a note uses, the identity of the lane there now (none for an index with
 * no lane). A redo that gives no lanes back writes its notes by index onto the lanes as they are — they must still be
 * the lanes those notes were written on.
 */
function laneRefs(notes: SigNote[]): [number, number | null][] {
  const used = [...new Set(notes.map((n) => n.lane))].sort((a, b) => a - b);
  return used.map((i) => [i, E.lanes[i] ? laneIdentity(E.lanes[i]) : null]);
}

/** The topmost step's edit is over: the lanes it left behind are the lanes now. Once — a later edit is not its edit. */
function settleTopStep(): boolean {
  const top = undoStack[undoStack.length - 1];
  if (!top || top.after !== undefined) return false;
  top.after = JSON.stringify(E.lanes);
  return true;
}

/**
 * A step's edit is over: what it held only to give back with itself (the redo it set aside, the item it evicted, what
 * its push took from the step under it) goes.
 */
function dropHolds(s: Snapshot | undefined): void {
  if (!s) return;
  delete s.redoAside;
  delete s.scopedRedoAside;
  delete s.evicted;
  delete s.belowHolds;
}

/**
 * The step under a new push: its edit is over while the new step stands, but a give-back of the new step opens it again
 * — so what it held (the redo it set aside, the item the budget evicted for it) moves onto the new step, to go back to
 * it with that give-back (discardLastUndo). What its own push had taken from the step under IT goes for good: it stays
 * under the new step, and a chain of steps each keeping the holds of the one below would keep an evicted copy of the
 * song per step — at the budget, the whole history twice over.
 */
function takeHolds(below: Snapshot | undefined): Snapshot['belowHolds'] {
  if (!below) return undefined;
  const { redoAside, scopedRedoAside, evicted } = below;
  dropHolds(below);
  return redoAside || scopedRedoAside || evicted ? { step: below, redoAside, scopedRedoAside, evicted } : undefined;
}

/** The project's save state now (read at call time: projectStore reaches no module of the cycle). */
function saveStamp(): { at: number; rev: number } {
  const p = useProject.getState();
  return { at: p.savedAt, rev: p.rev };
}

/**
 * The project was saved after this step was taken: savedAt moved on — or, a save in the very millisecond of the push,
 * the store's rev moved on and the project reads as saved (rev also counts the first unsaved mark, which leaves it
 * unsaved; a save is the only thing that leaves it clean again).
 */
function savedSince(s: Snapshot): boolean {
  const was = s.saved;
  if (!was) return false;
  const p = useProject.getState();
  return p.savedAt !== was.at || (!p.dirty && p.rev !== was.rev);
}

/**
 * The keys of a step put back where the step found them — its edit taken back — while a save since it was taken wrote
 * the place the edit had reached: the project is marked unsaved again (the song's dirty mark: the autosave then writes
 * the keys on screen), or it would read as saved while the file and the screen disagree. discardLastUndo does this for
 * every step it gives back; a caller that puts the keys back and leaves the step (another action's step sits on top of
 * it — a gesture taken back under a key pressed mid-drag) calls this with its step, by identity (undoTop() right after
 * its push). Returns whether it marked.
 */
export function markUnsavedSince(step: object | null | undefined): boolean {
  if (!step || !savedSince(step as Snapshot)) return false;
  markProjectDirty('song');
  return true;
}

/** A song switch ends the edit of the step on top (hooked at the first step — a runtime call, nothing read at load). */
function hookSongSwitch(): void {
  if (songHooked) return;
  songHooked = true;
  onActiveSong((id) => {
    const top = undoStack[undoStack.length - 1];
    if (top && top.songId !== id) { settleTopStep(); dropHolds(top); }
  });
}

/*
 * JSON without the text. The history copies the song as JSON.parse(JSON.stringify(…)) does and tells two states apart
 * as their JSON texts do — and on a 200k-key lane the text was most of a Ctrl+Z after APPLY GRID: a third of a second
 * spent writing keys out to compare them, and a push wrote and read back 5 MB. jsonCopy and sameJson walk the values
 * instead, with JSON's own rules: a NaN or an Infinity is null, -0 is 0, what JSON leaves out (undefined, a function,
 * a symbol) is no field in an object and null in an array, and the fields come in Object.keys order — key order is
 * part of the text. Anything that is not plain data (a toJSON, a class, a boxed value, a BigInt) is read through JSON
 * itself, with the key JSON would hand its toJSON. sameJson stops at the first difference.
 */
const JSON_OMIT: unique symbol = Symbol('omitted');
/** A value as JSON writes it, one level down: its primitive, a plain array or object as itself, or JSON_OMIT. */
function jsonLevel(v: unknown, key: string | number): unknown {
  switch (typeof v) {
    case 'number': return Number.isFinite(v) ? v : null;
    case 'string': case 'boolean': return v;
    case 'undefined': case 'function': case 'symbol': return JSON_OMIT;
    case 'object': {
      if (v === null) return null;
      if (typeof (v as { toJSON?: unknown }).toJSON !== 'function') {
        if (Array.isArray(v)) return v;
        const p = Object.getPrototypeOf(v);
        if (p === Object.prototype || p === null) return v;
      }
      return jsonThrough(v, key);
    }
    default: return jsonThrough(v, key);
  }
}
/** Not plain data: what JSON itself makes of it under `key` (a BigInt or a cycle throws, as JSON.stringify does). */
function jsonThrough(v: unknown, key: string | number): unknown {
  const k = String(key);
  const w = JSON.parse(JSON.stringify({ [k]: v })) as object;
  return Object.prototype.hasOwnProperty.call(w, k) ? Object.getOwnPropertyDescriptor(w, k)!.value : JSON_OMIT;
}
/** jsonLevel's value (never JSON_OMIT), copied as JSON.parse would read its text back. */
function jsonCopyLevel(x: unknown): unknown {
  if (typeof x !== 'object' || x === null) return x === 0 ? 0 : x;
  if (Array.isArray(x)) {
    const n = x.length, r = new Array<unknown>(n);
    for (let i = 0; i < n; i++) { const p = jsonLevel(x[i], i); r[i] = p === JSON_OMIT ? null : jsonCopyLevel(p); }
    return r;
  }
  const r: Record<string, unknown> = {};
  for (const k of Object.keys(x)) {
    const p = jsonLevel((x as Record<string, unknown>)[k], k);
    if (p === JSON_OMIT) continue;
    // (JSON.parse makes "__proto__" a field, where an assignment would set the prototype)
    if (k === '__proto__') Object.defineProperty(r, k, { value: jsonCopyLevel(p), writable: true, enumerable: true, configurable: true });
    else r[k] = jsonCopyLevel(p);
  }
  return r;
}
/** JSON.parse(JSON.stringify(v)) — the same values, deep-equal — without the text. Exported for its tests. */
export function jsonCopy<T>(v: T): T {
  const p = jsonLevel(v, '');
  // (JSON.stringify writes nothing for it, and JSON.parse throws on that)
  if (p === JSON_OMIT) throw new SyntaxError('jsonCopy: JSON writes nothing for this value');
  return jsonCopyLevel(p) as T;
}
/** Two jsonLevel values write the same text. */
function sameJsonLevel(x: unknown, y: unknown): boolean {
  // (the one object twice writes one text: plain data reads the same both times)
  if (x === y) return true;
  if (typeof x !== 'object' || x === null || typeof y !== 'object' || y === null) return false;
  const arr = Array.isArray(x);
  if (arr !== Array.isArray(y)) return false;
  if (arr) {
    const a = x as unknown[], b = y as unknown[], n = a.length;
    if (n !== b.length) return false;
    for (let i = 0; i < n; i++) {
      let p = jsonLevel(a[i], i), q = jsonLevel(b[i], i);
      if (p === JSON_OMIT) p = null;
      if (q === JSON_OMIT) q = null;
      if (!sameJsonLevel(p, q)) return false;
    }
    return true;
  }
  const a = x as Record<string, unknown>, b = y as Record<string, unknown>;
  const ka = Object.keys(a), kb = Object.keys(b);
  let i = 0, j = 0;
  for (;;) {
    // the fields JSON writes, in order: a field it leaves out is no field
    let p: unknown = JSON_OMIT, q: unknown = JSON_OMIT;
    while (i < ka.length && (p = jsonLevel(a[ka[i]], ka[i])) === JSON_OMIT) i++;
    while (j < kb.length && (q = jsonLevel(b[kb[j]], kb[j])) === JSON_OMIT) j++;
    if (i === ka.length || j === kb.length) return i === ka.length && j === kb.length;
    if (ka[i] !== kb[j] || !sameJsonLevel(p, q)) return false;
    i++; j++;
  }
}
/** JSON.stringify(a) === JSON.stringify(b), without the text (both left out — undefined — is the same). Exported for its tests. */
export function sameJson(a: unknown, b: unknown): boolean {
  return sameJsonLevel(jsonLevel(a, ''), jsonLevel(b, ''));
}

/*
 * The keyframe lanes as JSON reads them (`{ kfTracks }`), packed: a lane whose keys are all [beat, value] or
 * [beat, value, mode] — finite numbers, a mode a string or nothing — keeps its beats and values in two Float64Arrays
 * and its modes in one list (KF_NO_MODE: a two-entry key; null: a third entry JSON writes as null), and the rest of the
 * lane as jsonCopy reads it with its keys as []. Anything else (a lane or a key JSON reads another way, the lanes not a
 * plain list) is kept as jsonCopy. The text of a lane is its fields in order with the keys one of them: the text with
 * the keys as [] matches exactly when the rest matches, and the keys match exactly when every key writes the same text
 * — a -0 is 0, and a key that is not of that shape now is compared as JSON (sameJson against the key unpacked).
 */
const KF_NO_MODE = 0;
type KfMode = string | null | typeof KF_NO_MODE;
interface KfPacked { meta: Record<string, unknown>; b: Float64Array; v: Float64Array; m: KfMode[] }
/** A packed lane, or one kept as jsonCopy (`copy`: the array entry JSON writes — null for what it leaves out). */
type KfSigTrack = { packed: KfPacked } | { copy: unknown };
/** `tracks` when the lanes are a plain list, else `copy`: jsonCopy of `{ kfTracks }`. Exported for its tests. */
export type KfSig = { tracks: KfSigTrack[] } | { copy: { kfTracks?: KfTrack[] } };
/** A key JSON writes as [beat, value] or [beat, value, mode]: its mode (KfMode), else undefined. */
function kfKeyMode(k: unknown): KfMode | undefined {
  if (!Array.isArray(k) || typeof (k as { toJSON?: unknown }).toJSON === 'function') return undefined;
  const n = k.length;
  if (n !== 2 && n !== 3) return undefined;
  const b = k[0], v = k[1];
  if (typeof b !== 'number' || typeof v !== 'number' || !Number.isFinite(b) || !Number.isFinite(v)) return undefined;
  if (n === 2) return KF_NO_MODE;
  const m = k[2];
  return m == null ? null : typeof m === 'string' ? m : undefined;
}
/** A lane packable as it is: a plain object JSON writes field by field, its keys a plain list. Its fields, else null. */
function kfLaneFields(t: unknown): string[] | null {
  if (typeof t !== 'object' || t === null || Array.isArray(t) || jsonLevel(t, 0) !== t) return null;
  const fields = Object.keys(t);
  if (!fields.includes('keys') || fields.includes('__proto__')) return null;
  const keys = (t as { keys: unknown }).keys;
  return Array.isArray(keys) && jsonLevel(keys, 'keys') === keys ? fields : null;
}
/** A lane with its keys as [] — its fields in their order, each read once as JSON reads it. */
function kfLaneMeta(t: Record<string, unknown>, fields: string[]): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  for (const f of fields) o[f] = f === 'keys' ? [] : t[f];
  return o;
}
function kfPack(t: unknown, i: number): KfSigTrack {
  const fields = kfLaneFields(t);
  if (fields) {
    const keys = (t as { keys: unknown[] }).keys, n = keys.length;
    const b = new Float64Array(n), v = new Float64Array(n), m = new Array<KfMode>(n);
    let i2 = 0;
    for (; i2 < n; i2++) {
      const k = keys[i2], mode = kfKeyMode(k);
      if (mode === undefined) break;
      b[i2] = (k as number[])[0]; v[i2] = (k as number[])[1]; m[i2] = mode;
    }
    if (i2 === n) return { packed: { meta: jsonCopy(kfLaneMeta(t as Record<string, unknown>, fields)), b, v, m } };
  }
  const p = jsonLevel(t, i);
  return { copy: p === JSON_OMIT ? null : jsonCopyLevel(p) };
}
/** Key `j` of a packed lane, as JSON.parse reads it back (a -0 is 0). */
function kfUnpackKey(p: KfPacked, j: number): KfPoint {
  const m = p.m[j];
  return (m === KF_NO_MODE ? [p.b[j] + 0, p.v[j] + 0] : [p.b[j] + 0, p.v[j] + 0, m]) as KfPoint;
}
function kfUnpack(t: KfSigTrack): unknown {
  if ('copy' in t) return t.copy;
  const p = t.packed, n = p.b.length, keys = new Array<KfPoint>(n);
  for (let j = 0; j < n; j++) keys[j] = kfUnpackKey(p, j);
  // (a fresh lane: the packed one stays as it is for another check — a redo whose copy fails keeps its entry)
  const o: Record<string, unknown> = {};
  for (const f of Object.keys(p.meta)) o[f] = f === 'keys' ? keys : jsonCopyLevel(p.meta[f]);
  return o;
}
/** The keyframe lanes packed as JSON reads them (see above). Exported for its tests. */
export function kfSig(kfTracks: unknown): KfSig {
  if (!Array.isArray(kfTracks) || jsonLevel(kfTracks, 'kfTracks') !== kfTracks) return { copy: jsonCopy({ kfTracks }) as { kfTracks?: KfTrack[] } };
  const n = kfTracks.length, tracks = new Array<KfSigTrack>(n);
  for (let i = 0; i < n; i++) tracks[i] = kfPack(kfTracks[i], i);
  return { tracks };
}
/** The lanes `sig` packed, unpacked: jsonCopy of them as they were (undefined when JSON wrote no field). Exported for its tests. */
export function kfSigCopy(sig: KfSig): KfTrack[] | undefined {
  return 'copy' in sig ? sig.copy.kfTracks : sig.tracks.map(kfUnpack) as KfTrack[];
}
/** JSON.stringify({ kfTracks }) is the text `sig` packed — stops at the first difference. Exported for its tests. */
export function sameKfSig(sig: KfSig, kfTracks: unknown): boolean {
  if ('copy' in sig || !Array.isArray(kfTracks) || jsonLevel(kfTracks, 'kfTracks') !== kfTracks) return sameJson({ kfTracks: kfSigCopy(sig) }, { kfTracks });
  const n = sig.tracks.length;
  if (kfTracks.length !== n) return false;
  for (let i = 0; i < n; i++) {
    const s = sig.tracks[i], t: unknown = kfTracks[i];
    if (!('packed' in s)) {
      let q = jsonLevel(t, i);
      if (q === JSON_OMIT) q = null;
      if (!sameJsonLevel(s.copy, q)) return false;
      continue;
    }
    const p = s.packed, fields = kfLaneFields(t);
    if (!fields) {
      // (the lane is not of the packed shape now: compared as JSON, against it unpacked)
      let q = jsonLevel(t, i);
      if (q === JSON_OMIT) q = null;
      if (!sameJsonLevel(kfUnpack(s), q)) return false;
      continue;
    }
    const keys = (t as { keys: unknown[] }).keys, nk = p.b.length;
    if (keys.length !== nk) return false;
    for (let j = 0; j < nk; j++) {
      const k = keys[j], mode = kfKeyMode(k);
      if (mode === undefined) {
        let q = jsonLevel(k, j);
        if (q === JSON_OMIT) q = null;
        if (!sameJsonLevel(kfUnpackKey(p, j), q)) return false;
      } else if ((k as number[])[0] !== p.b[j] || (k as number[])[1] !== p.v[j] || mode !== p.m[j]) return false;
    }
    if (!sameJson(p.meta, kfLaneMeta(t as Record<string, unknown>, fields))) return false;
  }
  return true;
}

/**
 * Which audio an analysis was made from, by what it found there: its length, its own beat grid (not a tempo map's) and
 * its peaks. A song's steps outlive its audio — Relink audio… and the L · ST · R channel analyse it again and keep its
 * history — while the same audio analysed again, or read back from the song folder, gives the same text [0.64.0].
 */
function audioSig(A: Analysis): string {
  const g = A.baseGrid ?? A, beats = g.beats ?? [];
  let peaks = 0;
  if (A.wpk) for (let i = 0; i < A.wpk.length; i++) peaks += A.wpk[i];
  return [A.dur, A.beatDur, g.totalBeats, beats.length, beats[0], beats[beats.length - 1], peaks].join('|');
}

/**
 * What a step holds, copied now: the active song's notes, cues, sections, keys, parameters and tempo, the SIGNAL NOTES
 * lanes — and with `allSongs` every other song's notes (a lane operation remaps them all). Null when it cannot be copied.
 *
 * `kfTracks`: a copy of the keyframe lanes already made and JSON-equal to them (a redo's RedoSig.kf unpacked, just
 * checked against the lanes): the step takes it as its own instead of copying 200k keys again — a copy of a JSON-equal value
 * is that value.
 */
function captureSnapshot(allSongs: boolean, kfTracks?: KfTrack[]): Snapshot | null {
  try {
    const others: Record<string, SigNote[]> | undefined = allSongs ? {} : undefined;
    if (others) for (const [id, d] of allSongData()) if (id !== E.songId) others[id] = d.notes;
    const snap = jsonCopy({ songId: E.songId, notes: E.notes, lanes: E.lanes, cues: E.cues, sections: E.A ? E.A.sections : null, kfTracks: kfTracks ? null : E.kfTracks, paramGroups: E.paramGroups, kfGroups: E.kfGroups, tempoMap: E.A?.tempoMap, beats: E.A?.beats, downbeats: E.A?.downbeats, totalBeats: E.A?.totalBeats, others }) as unknown as Snapshot;
    if (kfTracks) snap.kfTracks = kfTracks;
    if (E.A) snap.audio = audioSig(E.A);
    snap.sectionsEdited = !!(E.songId && allSongData().get(E.songId)?.sectionsEdited);
    snap.seq = ++seqNo;
    snap.laneIds = E.lanes.map(laneIdentity);
    return snap;
  } catch { return null; }
}

/**
 * The song as it is, as text — what a redo writes into: notes, cues, sections, keys, parameters (a parameter folded or
 * opened is view, not song), the tempo, and the SIGNAL NOTES lanes / every other song's notes when the undo gave those
 * back. A redo is taken only onto the very song its undo left: a name, an address or a label typed since takes no
 * step, and the redo would overwrite it with nothing to take that back.
 *
 * `notesOn`: the notes a redo that gives no lanes back will write — the lanes they sit on, by identity (laneRefs). An
 * undo in another song can change the lane list with this song's notes untouched (an add-lane undone, a lane deleted
 * or moved and undone), and those notes would land on a lane that is gone or on another lane's signal. A rename or a
 * row height is the same lane, and a lane added at the end moves no note: neither refuses.
 */
function songSig(o: { lanes: boolean; others: boolean; notesOn?: SigNote[] }): RedoSig {
  return { text: songSigText(o), kf: kfSig(E.kfTracks) };
}
/**
 * The song is as `sig` took it: the same text, and keyframe lanes JSON-equal to its lanes — the one JSON text of both
 * split in two (the lanes are one field of it), the keys compared value by value (sameKfSig) and never written out.
 */
function sameSongSig(sig: RedoSig, o: { lanes: boolean; others: boolean; notesOn?: SigNote[] }): boolean {
  return songSigText(o) === sig.text && sameKfSig(sig.kf, E.kfTracks);
}
/** songSig's text: everything but the keyframe lanes, in the order it has always been written. */
function songSigText(o: { lanes: boolean; others: boolean; notesOn?: SigNote[] }): string {
  let others: Record<string, SigNote[]> | undefined;
  if (o.others) {
    others = {};
    // (by id, and a song with no notes as none: a song merely visited since has an entry that holds nothing)
    const all = allSongData();
    for (const id of [...all.keys()].sort()) {
      const notes = all.get(id)?.notes;
      if (id !== E.songId && notes?.length) others[id] = notes;
    }
  }
  return JSON.stringify({
    // (the cue list is sorted and numbered in place whenever the CUES panel draws it: order and number are no change)
    notes: E.notes, cues: [...E.cues].sort((a, b) => a.t - b.t).map(cueSigOf), sections: E.A?.sections ?? null,
    paramGroups: E.paramGroups.map((g) => ({ ...g, collapsed: undefined, colorStrip: undefined })),
    // (a KEYFRAMES group folded or opened is view, as a parameter is) [0.49.0]
    kfGroups: E.kfGroups.length ? E.kfGroups.map((g) => ({ ...g, collapsed: undefined })) : undefined,
    tempoMap: E.A?.tempoMap ?? null, totalBeats: E.A?.totalBeats ?? null,
    lanes: o.lanes ? E.lanes : undefined, others,
    laneRefs: o.notesOn ? laneRefs(o.notesOn) : undefined,
  });
}

/**
 * Over the budget (UNDO_LEVELS undo steps and redo entries together): the oldest item, by seq, of the far ends of the
 * stacks — the bottom undo step, each song's deepest redo entry — goes. Returns it, for the push that took it out to
 * give back when that push is given back.
 */
function evictOverBudget(): EvictedItem | undefined {
  let total = undoStack.length;
  for (const st of redoStacks.values()) total += st.length;
  if (total <= UNDO_LEVELS) return undefined;
  let pick: EvictedItem | undefined = undoStack.length ? { kind: 'undo', snap: undoStack[0] } : undefined;
  let oldest = undoStack.length ? undoStack[0].seq : Infinity;
  for (const [songId, st] of redoStacks) if (st.length && st[0].seq < oldest) { pick = { kind: 'redo', songId, entry: st[0] }; oldest = st[0].seq; }
  if (!pick) return undefined;
  if (pick.kind === 'undo') undoStack.shift();
  else {
    const st = redoStacks.get(pick.songId)!;
    st.shift();
    if (!st.length) redoStacks.delete(pick.songId);
  }
  return pick;
}

/**
 * One undo step, taken right before an edit. `label` names it in the log (`undo · <label> · …`); the selection is
 * recorded with it (`select`, else the registered hook's) and comes back with an undo. A new edit ends the redo: the
 * active song's redo (every song's, `allSongs`) is set aside on the step — and comes back if the step is given back.
 */
export function pushUndo(opts: { allSongs?: boolean; label?: string; select?: SelSnap; tcOffset?: boolean; abletonOrigin?: boolean } = {}): void {
  if (transactionRunning) throw new Error('A transaction must not push a nested undo step');
  hookSongSwitch();
  const snap = captureSnapshot(!!opts.allSongs);
  if (!snap) return;
  if (opts.label) snap.label = opts.label;
  if (opts.tcOffset) { const tc = tcNow(E.songId); if (tc) snap.tc = tc; }
  if (opts.abletonOrigin) { const ab = abNow(E.songId); if (ab) snap.ab = ab; }
  const sel = opts.select ?? captureSel();
  if (sel) snap.sel = sel;
  snap.saved = saveStamp();
  // the step under it: its edit is over — what it held goes back to it if this step is given back
  const below = takeHolds(undoStack[undoStack.length - 1]);
  if (below) snap.belowHolds = below;
  if (settleTopStep()) snap.settledBelow = true;
  if (opts.allSongs) {
    if ([...redoStacks.values()].some((st) => st.length)) snap.redoAside = new Map(redoStacks);
    redoStacks.clear();
  } else {
    const own = redoStacks.get(E.songId);
    if (own?.length) snap.redoAside = new Map([[E.songId, own]]);
    redoStacks.delete(E.songId);
  }
  if (hasScopedHistory) snap.scopedRedoAside = takeScopedRedos(opts.allSongs || E.songId === null ? [] : [E.songId]);
  undoStack.push(snap);
  // (the budget shifted the oldest step out, and a push given back never returned it: every no-op push at 60 steps —
  // BendSlider's press — destroyed one step of history)
  const evicted = evictOverBudget();
  if (evicted) snap.evicted = evicted;
}

/**
 * Give back the snapshot just taken: the edit it was taken for changed nothing (no empty ⌘Z step, no unsaved mark) —
 * with the item the budget took out for it and the redo it set aside, so a no-op edit never costs history; and the
 * step under it gets back what this push took from it (belowHolds), so a key run under a no-op still gives back its
 * own.
 *
 * A save since the step was taken is the one exception to "no unsaved mark": it wrote the place the edit had reached
 * (the autosave firing under a held drag, Ctrl+S in the middle of an arrow run), and the keys now back where the step
 * found them are not what the file holds — the project is marked unsaved (markUnsavedSince), never left reading as
 * saved.
 */
export function discardLastUndo(): void {
  const gone = undoStack.pop();
  if (!gone) return;
  const ev = gone.evicted;
  if (ev?.kind === 'undo') undoStack.unshift(ev.snap);
  const top = undoStack[undoStack.length - 1];
  // as if it had never been taken: the step under it is open again (its own edit may still be under way)
  if (gone.settledBelow) delete top?.after;
  const held = gone.belowHolds;
  if (held && held.step === top) {
    if (held.redoAside) top.redoAside = held.redoAside;
    if (held.scopedRedoAside) top.scopedRedoAside = held.scopedRedoAside;
    if (held.evicted) top.evicted = held.evicted;
  }
  if (gone.redoAside) for (const [id, st] of gone.redoAside) if (!redoStacks.get(id)?.length) redoStacks.set(id, st);
  if (gone.scopedRedoAside) for (const { songId, entry, index } of gone.scopedRedoAside) {
    const st = redoStacks.get(songId) ?? [];
    if (!st.includes(entry)) st.splice(Math.min(index, st.length), 0, entry);
    redoStacks.set(songId, st);
  }
  if (ev?.kind === 'redo') {
    const st = redoStacks.get(ev.songId);
    if (st) st.unshift(ev.entry); else redoStacks.set(ev.songId, [ev.entry]);
  }
  markUnsavedSince(gone);
}

/**
 * Take back the step just pushed AND what its edit wrote — an edit that threw half way: REVERSE on a 200k-key lane had
 * mirrored every beat in place when its splice overflowed the stack, and giving the step back (discardLastUndo) left a
 * half-written lane, in descending order, with no step to take it back. What differs from the step is put back as an
 * undo puts it back — the SIGNAL NOTES lanes only when the edit changed them, the other songs' notes with a lane
 * operation's step — and the selection the step was taken with comes back on the restored keys; but no redo entry is
 * made (nothing was done). Then the step goes as discardLastUndo gives it back: the redo it set aside and the item the
 * budget evicted for it return, and the step under it is open again, with what the push took from it. An edit that
 * wrote nothing before it threw is only given back: its keys keep their identity and the project its saved state.
 *
 * `step` is the step the caller pushed (undoTop() right after its push): anything else on top — no step was taken, or
 * the edit took one of its own — is left alone and false returned. So is a step of another song (the edit switched
 * songs): writing it back would put that song's state into this one, and the step stays for that song's own Ctrl+Z.
 * Returns whether the step was taken back.
 */
export function rollbackLastUndo(step: object | null = undoTop()): boolean {
  const s = undoStack[undoStack.length - 1];
  if (s && s === step && s.transaction) {
    try { s.transaction.restore(s.transaction.before); } catch { return false; }
    discardLastUndo(); return true;
  }
  if (!s || s !== step || s.songId !== E.songId) return false;
  const others = !!s.others;
  const same = (a: unknown, b: unknown) => sameJson(a ?? null, b ?? null);
  // (the song as the step captured it — the same fields, in the same order, as captureSnapshot wrote them)
  const nowOthers: Record<string, SigNote[]> | undefined = others ? {} : undefined;
  if (nowOthers) for (const [id, d] of allSongData()) if (id !== E.songId) nowOthers[id] = d.notes;
  const lanes = !same(s.lanes, E.lanes);
  const wrote = lanes || (!!s.tc && tcNow(s.tc.songId)?.offset !== s.tc.offset) || (!!s.ab && !same(abNow(s.ab.songId)?.origin, s.ab.origin)) || !same(
    { notes: s.notes, cues: s.cues, sections: s.sections, kfTracks: s.kfTracks, paramGroups: s.paramGroups, kfGroups: s.kfGroups, tempoMap: s.tempoMap, beats: s.beats, downbeats: s.downbeats, totalBeats: s.totalBeats, others: s.others },
    { notes: E.notes, cues: E.cues, sections: E.A ? E.A.sections : null, kfTracks: E.kfTracks, paramGroups: E.paramGroups, kfGroups: E.kfGroups, tempoMap: E.A?.tempoMap, beats: E.A?.beats, downbeats: E.A?.downbeats, totalBeats: E.A?.totalBeats, others: nowOthers },
  );
  if (wrote) {
    const keyLanes = keyLanesChanged(s);
    restoreSnapshot(s, { lanes, others });
    restoreSel(s.sel, keyLanes);
  }
  discardLastUndo();
  return true;
}

/** Empty the history — undo, every song's redo and what the steps hold: a project opened or new (resetWorkspace). */
export function clearHistory(): void {
  undoStack.length = 0;
  redoStacks.clear();
  hasScopedHistory = false;
}

/**
 * Songs whose id changed (Relink audio…, songIdRemap): their undo steps and redo entries follow them — what a step set
 * aside or took from the step under it too — so the song's Ctrl+Z / Ctrl+Y still find them. Each step is renamed once
 * (`seen`: one step can sit on the stack and in another's holds). A reuse step whose own restore names the old id
 * refuses as it would for a song gone from the set.
 */
export function renameSongHistory(ids: ReadonlyMap<string, string>): void {
  const seen = new Set<object>();
  const id = <T extends string | null>(v: T): T => (v !== null && (ids.get(v) as T)) || v;
  const stacks = (m: Map<string | null, RedoEntry[]>): Map<string | null, RedoEntry[]> => {
    const out = new Map<string | null, RedoEntry[]>();
    // a renamed song's stack wins over a stale one under its new id
    for (const [k, list] of m) { list.forEach(entry); if (id(k) === k) out.set(k, list); }
    for (const [k, list] of m) if (id(k) !== k) out.set(id(k), list);
    return out;
  };
  const evicted = (ev: EvictedItem | undefined) => { if (ev?.kind === 'undo') snap(ev.snap); else if (ev) { ev.songId = id(ev.songId); entry(ev.entry); } };
  const aside = (a: ScopedRedoAside) => { a.songId = id(a.songId); entry(a.entry); };
  function entry(e: RedoEntry): void {
    if (seen.has(e)) return;
    seen.add(e);
    e.songId = id(e.songId);
    snap(e.redo);
  }
  function snap(s: Snapshot): void {
    if (seen.has(s)) return;
    seen.add(s);
    s.songId = id(s.songId);
    if (s.others) s.others = Object.fromEntries(Object.entries(s.others).map(([k, v]) => [id(k), v]));
    if (s.transaction) s.transaction.songIds = s.transaction.songIds.map(id);
    if (s.redoAside) s.redoAside = stacks(s.redoAside);
    s.scopedRedoAside?.forEach(aside);
    evicted(s.evicted);
    const below = s.belowHolds;
    if (below) {
      snap(below.step);
      if (below.redoAside) below.redoAside = stacks(below.redoAside);
      below.scopedRedoAside?.forEach(aside);
      evicted(below.evicted);
    }
  }
  undoStack.forEach(snap);
  const next = stacks(redoStacks);
  redoStacks.clear();
  for (const [k, list] of next) redoStacks.set(k, list);
}

let restoreSections: ((secs: Section[], edited: boolean) => void) | null = null;
/** sections.ts installs this so undo can restore the structure (and whether it was edited by hand) without a circular import. */
export function setSectionsRestorer(fn: (secs: Section[], edited: boolean) => void): void { restoreSections = fn; }

/** A song's name for the log (the set list's), else its id. */
function songName(id: string | null): string {
  return (id && useApp.getState().songs.find((s) => s.id === id)?.name) || id || 'another song';
}

/**
 * Put a step's state back — undo's and redo's one restore: the tempo first (via applyTempoMap, or the fixed grid it
 * replaced), the notes, the SIGNAL NOTES lanes only with `lanes`, every other song's notes only with `others`, the
 * cues, the sections, the keyframe lanes with their parameters.
 *
 * A step taken on other audio (audioSig: the song was relinked or put on another channel since) keeps the beats and the
 * sections of the audio loaded now, and its tempo map is fitted to it: a map with a change past the new end threw with the
 * step already gone, and stayed in the song's data, where the next activation threw on it too [0.64.0]. Returns whether
 * the step was one of those.
 */
function restoreSnapshot(s: Snapshot, o: { lanes: boolean; others: boolean }): boolean {
  const otherAudio = !!E.A && s.audio !== undefined && s.audio !== audioSig(E.A);
  if (E.A && E.songId) {
    const gridBefore = JSON.stringify(E.A.tempoMap ?? null);
    const map = fitTempoMap(s.tempoMap, E.A.dur);
    songDataFor(E.songId).tempoMap = map;
    if (map) applyTempoMap(E.A, map);
    else {
      clearTempoMap(E.A);
      if (!otherAudio && !s.tempoMap) {
        if (s.beats) E.A.beats = s.beats;
        if (s.downbeats) E.A.downbeats = s.downbeats;
        if (s.totalBeats != null) E.A.totalBeats = s.totalBeats;
      }
    }
    // an undone grid change (APPLY GRID, a nudge) re-renders what reads the grid, as setSongTempoMap's refreshTempo does [0.31.0]
    if (JSON.stringify(E.A.tempoMap ?? null) !== gridBefore) useApp.getState().bumpAnalysis();
  }
  setNotes(s.notes);
  if (o.lanes) {
    E.lanes.length = 0; E.lanes.push(...s.lanes);
    // (each copy is the lane it copies: a lane the history takes away and brings back is the same lane again)
    s.lanes.forEach((l, i) => { const id = s.laneIds?.[i]; if (id != null) laneIds.set(l, id); });
  }
  if (o.others && s.others) for (const [id, arr] of Object.entries(s.others)) { const d = allSongData().get(id); if (d) d.notes = arr; }
  if (E.snSolo != null && !E.lanes[E.snSolo]) E.snSolo = null;
  // (a REAPER export since numbered cues with no step of its own: the numbers stay, or its file comes back as new cues)
  if (E.songId) { const d = songDataFor(E.songId); d.cues = keepExportLinks(s.cues, E.cues); E.cues = d.cues; }
  if (s.sections && E.A && restoreSections && !otherAudio) restoreSections(s.sections, !!s.sectionsEdited);
  if (s.kfTracks) {
    // keyframe tracks (bakes, generator, clears, deleted tracks) — runtime call, so the notes ↔ keyframes import cycle is harmless
    E.kfTracks = s.kfTracks;
    if (E.songId) songDataFor(E.songId).kfTracks = s.kfTracks;
    // parameter groups point at those lanes: they come back in the same step (a snapshot from before groups existed has none)
    // (a COLOR STRIP switched on or off since is view, no edit: it stays as it is) [0.65.0]
    const strips = new Map(E.paramGroups.map((g) => [g.id, g.colorStrip]));
    E.paramGroups = (s.paramGroups ?? []).map((g) => { if (!strips.has(g.id) || strips.get(g.id) === g.colorStrip) return g; const { colorStrip: _was, ...rest } = g; return strips.get(g.id) ? { ...rest, colorStrip: true } : rest; });
    if (E.songId) songDataFor(E.songId).paramGroups = E.paramGroups;
    // and the KEYFRAMES groups the lanes sit in [0.49.0] (a group shown alone that the step takes away lets go of it)
    E.kfGroups = s.kfGroups ?? [];
    if (E.songId) songDataFor(E.songId).kfGroups = E.kfGroups;
    if (E.kfSoloGroup && !E.kfGroups.some((g) => g.id === E.kfSoloGroup)) E.kfSoloGroup = null;
    bumpKeyframes();
  }
  if (s.tc) putTc(s.tc);
  if (s.ab) { const d = allSongData().get(s.ab.songId); if (d) d.ableton = s.ab.origin ? { ...s.ab.origin } : undefined; }
  bumpNotes();
  return otherAudio;
}
/** what the LOG adds to an undo or a redo whose step was taken on other audio (restoreSnapshot) */
const OTHER_AUDIO = ' · the song\'s audio was changed since: its beats and sections stay';

/** where a song sits in its Live Set, as a step carries it [0.56.0] */
function abNow(songId: string | null): Snapshot['ab'] {
  if (!songId) return undefined;
  const o = allSongData().get(songId)?.ableton;
  return { songId, origin: o ? { ...o } : null };
}

/** a song's TC offset as a step carries it [0.53.0] */
function tcNow(songId: string | null): Snapshot['tc'] {
  const sg = songId ? useApp.getState().songs.find((x) => x.id === songId) : undefined;
  return sg && songId ? { songId, offset: sg.tcOffset } : undefined;
}

function putTc(tc: NonNullable<Snapshot['tc']>): void {
  const app = useApp.getState();
  const i = app.songs.findIndex((x) => x.id === tc.songId);
  if (i >= 0 && app.songs[i].tcOffset !== tc.offset) app.setSongTcOffset(i, tc.offset);
}

/** A step with no label is named by what it changed: the first area whose content differs between the two states. */
const STEP_AREAS: [keyof Snapshot, string][] = [['kfTracks', 'keyframes'], ['notes', 'notes'], ['cues', 'cues'], ['sections', 'sections'], ['tempoMap', 'tempo'], ['lanes', 'lanes'], ['paramGroups', 'parameters'], ['kfGroups', 'groups']];
function stepArea(s: Snapshot, now: Snapshot | null, lanes: boolean): string {
  if (now) for (const [field, area] of STEP_AREAS) {
    if (field === 'lanes' && !lanes) continue;
    // (the JSON texts compared — sameJson, which stops at the first key that differs instead of writing 200k keys twice)
    if (!sameJson(s[field] ?? null, now[field] ?? null)) return area;
  }
  return 'an edit';
}

/**
 * ` · at bars 33–35` when a key the step selects again lies outside the KEYFRAMES view — the log says where the change
 * is (Z frames it: it is the selection). Nothing when every one is on screen, or the song has no analysis.
 */
function atBars(sel: SelSnap | undefined): string {
  const A = E.A;
  if (!A || !sel?.keys.length) return '';
  const byId = new Map(E.kfTracks.map((t) => [t.id, t]));
  const from = E.kfOff, to = E.kfOff + totalBeats() / E.kfZoom;
  let lo = Infinity, hi = -Infinity, outside = false;
  for (const [id, i] of sel.keys) {
    const k = byId.get(id)?.keys[i];
    if (!k) continue;
    lo = Math.min(lo, k[0]); hi = Math.max(hi, k[0]);
    if (k[0] < from - 1e-9 || k[0] > to + 1e-9) outside = true;
  }
  if (!outside) return '';
  const bar = songBarCounter(A);
  const a = bar(lo), b = bar(hi);
  return a === b ? ` · at bar ${a}` : ` · at bars ${a}–${b}`;
}

/**
 * Ctrl+Z: the ACTIVE song's own last step. The stack is one list for the whole set, so in the everyday flow — edit
 * song A, edit song B, back to A — A's step sits under B's: it is taken out from under it (spliced) and B's steps
 * stay where they are, for B's own Ctrl+Z. (Refusing whenever the top was another song's — round 1 — blocked A
 * until the user went to B and undid B's work.) A step of another song is never popped by this song's undo.
 *
 * A snapshot also carries what belongs to the whole project: the SIGNAL NOTES lanes, and for a lane operation
 * (pushUndo({ allSongs })) every song's notes. Those cannot be taken out of order: undoing A's older step must not
 * revert a lane change B made after it (B's step carries every song's notes, or the lanes its edit left behind differ
 * from those it was taken with), and must not take back a lane change of A's own that B's later edits were made on
 * (B's notes on a lane that would vanish). Either way the undo is refused, nothing popped, and the log names the song
 * to undo in first. A step's lane change is judged by the lanes ITS edit left behind (Snapshot.after), never by the
 * lanes now: a lane renamed with no step of its own, in any song, is nobody's step — it once refused A's undo and
 * blamed a B that had changed no lane.
 *
 * What the undo takes away goes on the song's redo stack (Ctrl+Y), with the lane pick it replaced and the one it left,
 * and the keys the step's edit touched come back selected (the selection recorded with the step) — the selected lane
 * with them only on a lane whose keys the undo changes (keyLanesChanged).
 */
export function undo(): boolean {
  let j = undoStack.length - 1;
  while (j >= 0 && (undoStack[j].transaction ? !scopeMatches(undoStack[j].transaction!, E.songId) : undoStack[j].songId !== E.songId)) j--;
  if (j < 0) {
    log('warn', 'edit', undoStack.length ? 'undo: nothing to undo in this song — the steps left belong to other songs' : 'undo: nothing to undo');
    return false;
  }
  const s = undoStack[j];
  if (s.transaction) return undoTransaction(s, j);
  // the lanes as a step's edit left them: recorded when it was over, else (never for a step with one on top of it,
  // kept for safety) those the next step was taken with, or the lanes now for the topmost
  const lanesAfter = (k: number) => undoStack[k].after ?? JSON.stringify(k + 1 < undoStack.length ? undoStack[k + 1].lanes : E.lanes);
  const changedLanes = (k: number) => !undoStack[k].transaction && (!!undoStack[k].others || JSON.stringify(undoStack[k].lanes) !== lanesAfter(k));
  // the lanes come back only when THIS step's edit changed them: a rename typed since (it takes no step) is nobody's
  // step, and taking back a notes edit must not take it back with it
  const restoreLanes = changedLanes(j);
  if (j < undoStack.length - 1) {
    for (let k = undoStack.length - 1; k > j; k--) {
      if (changedLanes(k)) {
        log('warn', 'edit', `undo: a lane change made in ${songName(undoStack[k].songId)} sits on top — undo it there first`);
        return false;
      }
    }
    if (restoreLanes) {
      log('warn', 'edit', `undo: this song's last edit changed the lanes, and ${songName(undoStack[j + 1].songId)} has an edit on top of it — undo that there first`);
      return false;
    }
    // the step above now sits on another: it settled this one, not that one (a give-back must not reopen it)
    delete undoStack[j + 1].settledBelow;
  }
  const allSongs = !!s.others;
  // what the undo takes away, as it is now (the redo puts it back), and the keys selected now (the redo selects them)
  const current = captureSnapshot(allSongs);
  // (a step that carries the TC offset: its redo puts back the offset there is now)
  if (current && s.tc) { const tc = tcNow(s.tc.songId); if (tc) current.tc = tc; }
  if (current && s.ab) { const ab = abNow(s.ab.songId); if (ab) current.ab = ab; }
  const sel = captureSel();
  const label = s.label || stepArea(s, current, restoreLanes);
  // (the lanes whose keys the undo changes — the selected lane comes back only on one of them)
  const keyLanes = keyLanesChanged(s);
  undoStack.splice(j, 1);
  const otherAudio = restoreSnapshot(s, { lanes: restoreLanes, others: allSongs });
  let entry: RedoEntry | undefined;
  if (current) {
    const own = redoStacks.get(E.songId) ?? [];
    // (a redo that gives no lanes back writes its notes onto the lanes as they are now: the lanes they sit on are part of it)
    const restored = songSig({ lanes: restoreLanes, others: allSongs, notesOn: restoreLanes ? undefined : current.notes });
    entry = { seq: s.seq, songId: E.songId, label, redo: current, restored, restoreLanes, allSongs, sel };
    own.push(entry);
    redoStacks.set(E.songId, own);
  }
  const set = restoreSel(s.sel, keyLanes);
  // the pick this undo replaced and the one it left: its redo, onto the pick left, gives the replaced one back
  if (entry && sel && set) entry.pick = { back: { kfSel: sel.kfSel, kfSelAuto: sel.kfSelAuto }, set };
  for (const st of undoStack) dropHolds(st);
  log('info', 'edit', `undo · ${label} · ${undoStack.length} left${atBars(s.sel)}${otherAudio ? OTHER_AUDIO : ''}`);
  return true;
}

/**
 * Ctrl+Y / Ctrl+Shift+Z: the active song's last undo, put back — only onto the song exactly as that undo left it. A
 * change made since with no step of its own (a KEYFRAMES lane renamed, an address or a label typed, another song's
 * notes remapped under a lane operation) would be overwritten with no way to take it back: the redo is refused and the
 * song's redo steps are dropped. So is a notes redo whose notes' lanes are no longer the lanes at their indices (an
 * add-lane, a lane deleted or moved, undone in another song): it would write them onto a lane that is gone or onto
 * another lane. A redo is one new undo step (the state it replaces), and it selects the keys the edit had selected —
 * the selected lane with them only on a lane whose keys the redo changes. A lane pick the undo made (the step's own
 * lane, shown with its key) and nobody changed since goes back to the pick the undo replaced: a Ctrl+Z then Ctrl+Y
 * round trip leaves the pick where it was (RedoEntry.pick).
 */
export function redo(): boolean {
  const own = redoStacks.get(E.songId);
  const r = own?.[own.length - 1];
  const scoped = scopedRedoFor(E.songId);
  if (scoped && (!r || r.redo.transaction || scoped.entry.seq < r.seq)) return redoTransaction(scoped);
  if (!own || !r) {
    const elsewhere = [...redoStacks.values()].some((st) => st.length);
    log('warn', 'edit', elsewhere ? 'redo: nothing to redo in this song — the redo steps left belong to other songs' : 'redo: nothing to redo');
    return false;
  }
  if (!sameSongSig(r.restored, { lanes: r.restoreLanes, others: r.allSongs, notesOn: r.restoreLanes ? undefined : r.redo.notes })) {
    redoStacks.delete(E.songId);
    log('warn', 'edit', 'redo refused — the song changed since that undo (a lane renamed, an address or a label typed) · this song\'s redo steps are dropped');
    return false;
  }
  // (the lanes are JSON-equal to those the check just walked: the step takes them unpacked instead of copying again)
  const snap = captureSnapshot(r.allSongs, kfSigCopy(r.restored.kf));
  if (!snap) return false;
  if (r.label) snap.label = r.label;
  if (r.redo.tc) { const tc = tcNow(r.redo.tc.songId); if (tc) snap.tc = tc; }
  if (r.redo.ab) { const ab = abNow(r.redo.ab.songId); if (ab) snap.ab = ab; }
  const sel = captureSel();
  if (sel) snap.sel = sel;
  own.pop();
  if (!own.length) redoStacks.delete(E.songId);
  // the push a redo takes: the step on top is settled as pushUndo settles it, the redo stacks are left as they are
  // (a redo does not end the redo), and over the budget the oldest item goes for good (a redo is never given back)
  hookSongSwitch();
  if (settleTopStep()) snap.settledBelow = true;
  undoStack.push(snap);
  evictOverBudget();
  const keyLanes = keyLanesChanged(r.redo);
  const otherAudio = restoreSnapshot(r.redo, { lanes: r.restoreLanes, others: r.allSongs });
  // the redone step's edit is over: the lanes it leaves are these (the changedLanes rule reads it as a lane change
  // exactly when the redo gave lanes back)
  snap.after = JSON.stringify(E.lanes);
  restoreSel(r.sel, keyLanes, r.pick);
  for (const st of undoStack) dropHolds(st);
  log('info', 'edit', `redo · ${r.label ?? 'an edit'} · ${redoStacks.get(E.songId)?.length ?? 0} more to redo${atBars(r.sel)}${otherAudio ? OTHER_AUDIO : ''}`);
  return true;
}

export function undoDepth(): number {
  return undoStack.length;
}

/**
 * The step on top of the history — an identity, not a depth: a gesture that pushed its step and wants to give it back
 * on release when nothing changed compares this with what it saw right after its push. A depth can come back to the
 * same number through a Ctrl+Z under the held pointer and another edit, and the release would give back that edit's
 * step instead.
 */
export function undoTop(): object | null {
  return undoStack[undoStack.length - 1] ?? null;
}

/**
 * Whether a gesture's own step (undoTop() right after its push) is still in the history. A Ctrl+Z under the held pointer
 * takes it, and the gesture is over with it: a drag that went on wrote where no step could take it back [0.64.0]. A step
 * pushed on top of it (a MIDI pad note, an MCP edit) leaves it there, and the gesture goes on.
 */
export function undoHolds(step: object): boolean {
  return undoStack.includes(step as Snapshot);
}

/** How many redo steps a song has (the active song's by default). */
export function redoDepth(songId: string | null = E.songId): number {
  if (!hasScopedHistory) return redoStacks.get(songId)?.length ?? 0;
  let count = 0;
  for (const [owner, entries] of redoStacks) for (const entry of entries) if (entry.redo.transaction ? scopeMatches(entry.redo.transaction, songId) : owner === songId) count++;
  return count;
}
