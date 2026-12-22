/**
 * The hand on the color picker [0.65.0]: what a press on it, its drag and its release do. With the song stopped they
 * change the selected color keys, or set one at the playhead. While it plays (or chases timecode) with REC on they
 * record (kfColorTake); with REC off a drag writes nothing — a live output is never repainted by a stray hand.
 *
 * One hand at a time. It is a held gesture (kfUi.color, kfView's kfGestureHeld): saves, the edit keys and Esc wait for
 * it, Ctrl+Z takes it back whole, and a song switch lets go of it and keeps what it made.
 */
import { create } from 'zustand';
import { E, onActiveSong, type KfPoint, type ParameterGroup } from './state';
import { kfSelectionChanged, kfUi, selectedKeys, selectKeys, useKfSelection } from './drawKf';
import { addColorKeys, alphaKeyOf, alphaLane, beginColorEdit, cancelColorEdit, colorAt, colorBeatAt, colorKeyMode, colorKeysHolding, colorLanes, endColorEdit, layColorEdit, type ChannelValue, type ColorEdit, type ColorKey, type Rgb } from './kfColor';
import { beginColorTake, cancelColorTake, endColorTake, takeSample, wrapTake, type ColorTake } from './kfColorTake';
import { findGroup, groupTuple, hasStrip } from './parameterGroups';
import { playKeysAgain, playUnderHand, refreshKeyframes, useKeyframes } from './keyframes';
import { scheduleSongRecordWrite } from './libraryStore';
import { secondsToBeat } from './tempoMap';
import { useTransport } from './clock';
import { engineNow, fillerLoopSecOf, fillerSpecOf, runningFiller } from './fillers';
import { handTimedPos } from './handTimed';
import { markDirty } from './tick';
import { useApp } from '@/store/app';

/** REC in the picker. Never saved: StruKture starts with it off. */
export const useColorRec = create<{ on: boolean }>(() => ({ on: false }));

/** The playhead this far (seconds) past where the wall clock would have it has been moved: the take does not cover the gap. */
const SEEK_SEC = 0.35;

interface Hand {
  groupId: string;
  songId: string | null;
  alpha: boolean;
  /** off: the pointer is still down, and nothing it does is written */
  mode: 'edit' | 'take' | 'off';
  moving: () => boolean;
  values: number[];
  edit?: ColorEdit;
  take?: ColorTake;
  /** the last sample's place in the song (seconds) and when it was taken (ms) */
  sec: number;
  wall: number;
}
let hand: Hand | null = null;

export const handOn = (): Hand['mode'] | null => hand?.mode ?? null;

/**
 * The pointer went down on the picker, on this color (or this alpha). `moving` tells whether the show moves — playing,
 * or chasing timecode. False when there is nothing to write to (no strip, LOCKED — said in the LOG — or no analysis).
 */
export function pressColor(groupId: string, values: readonly number[], moving: () => boolean, alpha = false, timeStamp?: number): boolean {
  releaseColor();
  const g = findGroup(groupId);
  if (!g || !E.A || !hasStrip(g)) return false;
  const h: Hand = { groupId, songId: E.songId, alpha, mode: 'off', moving, values: [...values], sec: NaN, wall: 0 };
  if (moving()) {
    if (useColorRec.getState().on) {
      const take = beginColorTake(groupId, alpha);
      if (!take) return false;
      h.take = take; h.mode = 'take';
      if (kfUi.multi.size || kfUi.keySel) { kfUi.multi = new Set(); kfUi.keySel = null; kfSelectionChanged(); }
    }
  } else {
    const edit = beginColorEdit(groupId, { selected: new Set(selectedKeys()), beat: secondsToBeat(E.A, engineNow()), snap: useApp.getState().kfSnap, alpha });
    if (!edit) return false;
    h.edit = edit; h.mode = 'edit';
  }
  hand = h;
  if (h.mode !== 'off') kfUi.color = { recording: h.mode === 'take' };
  write(h, timeStamp);
  return true;
}

/** The pointer moved on the picker. */
export function moveColor(values: readonly number[], timeStamp?: number): void {
  if (!hand) return;
  hand.values = [...values];
  write(hand, timeStamp);
}

/** Every frame while the picker is on screen: a take goes on under a hand that rests. */
export function frameColor(): void {
  if (hand?.mode === 'take') write(hand);
}

function write(h: Hand, timeStamp?: number): void {
  if (h.mode === 'edit') { if (layColorEdit(h.edit!, h.values)) markDirty(); return; }
  if (h.mode !== 'take') return;
  // the song stopped, or REC went off, under the hand: the take ends where it is, and the hand writes nothing more
  if (!E.A || !h.moving() || !useColorRec.getState().on) { letGo(h); return; }
  // (past a loop's OUT there is only the frame that saw the playhead there: it goes round, and the take stays inside)
  const loop = loopNow(), inside = (s: number) => (loop ? Math.min(s, loop.out) : s);
  const sec = inside(handTimedPos(timeStamp)), wall = performance.now();
  const jumped = sec - h.sec - ((wall - h.wall) / 1000) * (useTransport.getState().rateV / 100) > SEEK_SEC;
  // (from its end back to its start: more than half of it at once, which the clock's own jitter is not)
  const round = !!loop && h.sec - sec > (loop.out - loop.back) / 2 && loop.out - h.sec < SEEK_SEC && sec >= loop.back && sec - loop.back < SEEK_SEC;
  h.sec = sec; h.wall = wall;
  playUnderHand(h.take!.lanes, h.values);
  if (round) wrapTake(h.take!, secondsToBeat(E.A, loop!.out), secondsToBeat(E.A, loop!.back), h.values);
  takeSample(h.take!, secondsToBeat(E.A, sec), h.values, jumped, secondsToBeat(E.A, inside(engineNow())));
}

/** The loop the playhead goes round in (seconds): a running FILLER's own, else the transport's; null with none. */
function loopNow(): { back: number; out: number } | null {
  const f = runningFiller();
  if (f) return { back: 0, out: fillerLoopSecOf(fillerSpecOf(f)) };
  const { playing, loopOn, loopA, loopB } = useTransport.getState();
  return playing && loopOn && loopA != null && loopB != null && loopB > loopA ? { back: loopA, out: loopB } : null;
}

/** What the hand made is kept: an edit's keys come back selected (`select`), a take is thinned into keys. */
function letGo(h: Hand, select = true): void {
  const mode = h.mode;
  h.mode = 'off';
  kfUi.color = null;
  if (mode === 'take') { playKeysAgain(); endColorTake(h.take!); return; }
  if (mode !== 'edit') return;
  const keys = endColorEdit(h.edit!);
  if (!keys) { refreshKeyframes(); return; }
  const g = findGroup(h.groupId);
  // (alpha set on a selected color key: that color key stays the selection)
  if (select && g && !(h.alpha && colorPicked(g).length)) selectKeys(keys);
}

/** The pointer let go — or the window lost it, or the picker went away: what was made is kept. */
export function releaseColor(): void {
  const h = hand;
  hand = null;
  if (h) letGo(h);
}

/** Ctrl+Z under the hand: everything since the press is taken back, its undo step with it. True when something was. */
export function cancelColor(): boolean {
  const h = hand;
  if (!h || h.mode === 'off') return false;
  const wrote = h.mode === 'take' ? cancelColorTake(h.take!) : cancelColorEdit(h.edit!);
  h.mode = 'off';
  kfUi.color = null;
  playKeysAgain();
  refreshKeyframes();
  return wrote;
}

// the lanes are still the last song's while this runs: what the hand made stays there. The song is already the next one,
// and an edit marks the song that is: the one the hand worked in is written to its own record too
onActiveSong(() => {
  const h = hand;
  hand = null;
  if (!h) return;
  const made = h.mode !== 'off';
  letGo(h, false);
  if (made && h.songId && h.songId !== E.songId && useApp.getState().songs.some((s) => s.id === h.songId)) scheduleSongRecordWrite(h.songId);
});

// ---------- a color typed, and KEY ----------

const heardBeat = () => secondsToBeat(E.A!, handTimedPos());

/**
 * Where a typed color would go now, as a word that changes when that does: text typed for one place never lands on
 * another (a color key clicked, the stopped playhead moved, before the text was set).
 */
export function typedFor(g: ParameterGroup, moving: boolean): string {
  const keys = selectedKeys();
  return keys.length ? `keys ${useKfSelection.getState().rev}` : moving ? `${g.id} playing` : `${g.id} ${E.A ? secondsToBeat(E.A, engineNow()).toFixed(3) : ''}`;
}

/**
 * A color (or an alpha) typed in: on the selected color keys, else on one at the playhead — while it plays too. A channel
 * that is null stays as each of those keys has it. One step.
 */
export function typeColor(groupId: string, values: readonly ChannelValue[], alpha = false): void {
  if (!E.A) return;
  releaseColor();
  const edit = beginColorEdit(groupId, { selected: new Set(selectedKeys()), beat: heardBeat(), snap: useApp.getState().kfSnap, alpha });
  if (!edit) return;
  layColorEdit(edit, values);
  letGo({ groupId, songId: E.songId, alpha, mode: 'edit', moving: () => false, values: [], edit, sec: NaN, wall: 0 });
}

/**
 * KEY: a color key at the playhead, at the color playing there — or, with half-keyed beats selected, the rest of those
 * (never for F, which is the playhead's: `playhead`).
 */
export function keyColorHere(groupId: string, playhead = false): void {
  const g = findGroup(groupId);
  if (!g || !E.A) return;
  const half = playhead ? [] : colorPicked(g).filter((k) => !k.full).map((k) => k.beat);
  const made = addColorKeys(groupId, half.length ? half : [colorBeatAt(g, heardBeat(), useApp.getState().kfSnap)]);
  if (made) selectKeys(made);
}

// ---------- what the picker shows ----------

interface Picked { g: ParameterGroup; lanes: KfPoint[][]; multi: ReadonlySet<KfPoint>; size: number; one: unknown; sel: number; rev: number; keys: ColorKey[]; how: 'blend' | 'hold' | 'mixed' | null }
let pickedWas: Picked | null = null;

/**
 * The color keys the lanes' selection is part of, and how they go on. The picker asks at every frame, on the thread that
 * sends to the show, and with many keys selected finding them takes longer than a frame has: found again only when the
 * keys, the lanes or the selection are not the ones they were found from.
 */
function picked(g: ParameterGroup): Picked {
  const lanes = colorLanes(g).map((t) => t.keys);
  const sel = useKfSelection.getState().rev, rev = useKeyframes.getState().rev;
  const was = pickedWas;
  if (was && was.g === g && was.multi === kfUi.multi && was.size === kfUi.multi.size && was.one === kfUi.keySel && was.sel === sel && was.rev === rev
    && was.lanes.length === lanes.length && was.lanes.every((k, i) => k === lanes[i])) return was;
  const keys = colorKeysHolding(g, new Set(selectedKeys()));
  const modes = new Set(keys.map((k) => colorKeyMode(g, k)));
  return pickedWas = { g, lanes, multi: kfUi.multi, size: kfUi.multi.size, one: kfUi.keySel, sel, rev, keys, how: modes.size === 0 ? null : modes.size === 1 ? [...modes][0] : 'mixed' };
}
export const colorPicked = (g: ParameterGroup): ColorKey[] => picked(g).keys;
export const colorPickedMode = (g: ParameterGroup): Picked['how'] => picked(g).how;

/** The hand's color while it writes, else the first selected color key's, else the one at the playhead. */
export function colorShown(g: ParameterGroup, keys: readonly ColorKey[] = colorPicked(g)): Rgb {
  if (hand && hand.mode !== 'off' && !hand.alpha && hand.groupId === g.id) return hand.values as Rgb;
  // (each key's value as it is now: a drag on a lane writes into the key itself)
  if (keys.length) return keys[0].rgb.map((v, ch) => keys[0].keys[ch]?.[1] ?? v) as Rgb;
  return colorAt(g, E.A ? secondsToBeat(E.A, engineNow()) : 0);
}

/** The first selected key of the alpha lane (the picker asks at every frame: no search through it with nothing selected). */
function selectedAlpha(keys: readonly KfPoint[]): KfPoint | null {
  if (kfUi.multi.size) return keys.find((k) => kfUi.multi.has(k)) ?? null;
  const one = selectedKeys()[0];
  return one && keys.includes(one) ? one : null;
}

/** Alpha, the same way; null when the parameter has none. */
export function alphaShown(g: ParameterGroup, keys: readonly ColorKey[] = colorPicked(g)): number | null {
  const tr = alphaLane(g);
  if (!tr) return null;
  if (hand && hand.mode !== 'off' && hand.alpha && hand.groupId === g.id) return hand.values[0];
  const own = keys.length ? alphaKeyOf(g, tr, keys[0]) : selectedAlpha(tr.keys);
  return own ? own[1] : groupTuple(g, keys.length ? keys[0].beat : E.A ? secondsToBeat(E.A, engineNow()) : 0)[3];
}
