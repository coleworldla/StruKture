/**
 * KEYFRAMES right-click dialog — one popover, five targets:
 *  - a KEY: acts on the selection when the key is part of it, else on that key alone;
 *  - a SEGMENT (the curve between two keys): its interpolation, a key inserted on it;
 *  - a LANE (its row in the list, or empty space on its row): everything a lane can do;
 *  - a PARAMETER (a vector's header): key it, link it, open / collapse, chase across it, ungroup, delete;
 *  - a RANGE (the band, the ruler, or a lane's empty space inside the KEYFRAMES range): shell/KfRangeBody.
 * A dialog can open on a SUB-BODY instead of its main one [0.25.0] — LOOP… / REPEAT… / STUTTER… / CHASE… (KfMovesBody),
 * FILTER… (KfFitBody, a KEY's) and PREVIEW EXPORT (KfPreviewBody, a LANE's or a PARAMETER's) — with '‹ back' to the
 * body it came from. The rows with inline controls (interpolation, height, colour, value / beat, a body's options) keep
 * the dialog open so the result can be seen; actions close it. Each change is one ⌘Z. While it is open the keyboard
 * reaches only Esc and Space (useKeyboard), since it holds keys by reference; Esc closes it, and a body takes its ghost
 * off the lanes as it goes.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useApp, type KfMenuState } from '@/store/app';
import { E, type KfPoint, type KfTrack } from '@/engine/state';
import { SECCOLORS } from '@/engine/analysis';
import { beatToSeconds, secondsToBeat } from '@/engine/tempoMap';
import { canStrip, hasStrip, setColorStrip } from '@/engine/kfColor';
import { addKeyAtPlayhead, bakeFromAnalysis, bumpKeyframes, clearKeys, clipInfo, copyKeys, deleteKeys, deleteTrack, duplicateLane, duplicateRunAt, findTrack, hasClipKeys, insertBeat, moveTrack, pasteKeysAt, rangeUnits, refreshKeyframes, setTrackHeight, snapKeyBeat, useKeyframes } from '@/engine/keyframes';
import { alignValues, bendsAtStart, bendStartsFor, CUT_UNIT_BEATS, restoreBends, type BendStart, distributeKeys, insertKeyOnCurve, INTERP_MODES, invertValues, keepsOrder, keyMode, keysByTrack, modeForNewKey, modeTargetsFor, normalizeValues, quantizeKeys, reverseKeys, segmentStartsFor, segmentTau, setKeyBeat, setKeyValue, setSegmentModes, setTrackModes, thinKeys, thirdOnBeat } from '@/engine/kfEdit';
import { splineSegments } from '@/engine/kfEase';
import { bendMode } from '@/engine/parameterEvaluation';
import { deleteParameter, findGroup, keyAllComponents, KF_LANE_MAX_WEIGHT, KF_LANE_MIN_WEIGHT, kfLaneWeight, laneDeletion, LINK_BEAT_TOL, linkedKeys, ownerOfTrack, patchGroup, ungroup } from '@/engine/parameterGroups';
import { expandLane, keyIdentity, kfRangeValid, kfRevealTrack, kfUi, pruneKfSelection, rangeLabelOf, selectedKeys, selectKey, selectKeys, selectWrittenKeys, setKfRange, useKfSelection } from '@/engine/drawKf';
import { freezeNow, inLoopIo, loopIoSpan, type MoveSource } from '@/engine/kfMoves';
import { FILTER_MIN_KEYS } from '@/engine/kfFit';
import { MIN_SPAN_BEATS } from '@/engine/kfGen/span';
import type { SectionSpan } from '@/engine/kfGen/anchors';
import { warnRoutesLosingSource } from '@/engine/routing';
import { sourceForKey } from '@/engine/routeFrom';
import { openRouteMenuAt } from './routeMenuStore';
import { discardLastUndo, markUnsavedSince, pushUndo, rollbackLastUndo, totalBeats, undoTop } from '@/engine/notes';
import { useTransport } from '@/engine/clock';
// (keys "at the playhead" go where a running FILLER is in its loop [0.58.0])
import { engineNow as now } from '@/engine/fillers';
import { updateGenerator } from '@/engine/generator';
import { snapToGrid } from '@/engine/kfSnap';
import { kfGridOf } from '@/engine/kfGrid';
import { kfGridDiv } from '@/engine/kfView';
import { kfTimeLog, kfTimePhrase } from '@/engine/kfTime';
import { applyValueEntry } from '@/engine/songTime';
import { copyEase, easeClipboard, easeLabel, easeOf, pasteEase } from '@/engine/easeClip';
import { usePrefs } from '@/persist/prefs';
import { log } from '@/log/log';
import { wsSize, wsX, wsY } from './wsRef';
import { KfShapes } from './KfShapes';
import { Chip, Item, Row, keyLanes, bendableOf, sliderStep } from './kfMenuParts';
export { keyLanes, bendableOf, sliderStep } from './kfMenuParts';
import { KfEasePad, EaseFields } from './KfEasePad';
import { KfRangeBody, KfRangeTime, pasteIntoSection, sectionAtBeat, selectSectionRange } from './KfRangeBody';
import { KfMovesBody } from './KfMovesBody';
import { KfFitBody } from './KfFitBody';
import { KfPreviewBody } from './KfPreviewBody';
import { CopyGroupsBody, KfGroupBody, LockedNote, MoveToGroupRow } from './KfGroupBody';
import { findKfGroup } from '@/engine/kfGroupEdits';
import { laneLocked, moveInTree } from '@/engine/kfGroups';
import { TimeField, timeSpan, ValueField, type TimeEntryOk, type ValueEntryOk } from './KfEntryField';
import { FLOAT_MIN_H } from '@/dock/tree';

const BAKE_SOURCES = ['ENERGY', 'VOCAL', 'LOW', 'BASS', 'MID', 'HIGH', 'BRIGHTNESS', 'DENSITY'];
const SWATCHES = [...SECCOLORS, '#e8eaf0', '#f36f7c', '#4dd0e1', '#c6ff4d'];
const r3 = (b: number) => Math.round(b * 1000) / 1000;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
/** ` (1 cut left alone)` — the cuts' jumps an interpolation or a bend leaves as they are, as 1–5 say it; nothing when there are none. */
export const cutsLeft = (cuts: number) => (cuts ? ` (${plural(cuts, 'cut')} left alone)` : '');
/** The TIME ▾ format every caption, item name and log line of the dialog writes beats in (read when it renders or acts). */
const fmtNow = () => usePrefs.getState().timeFormat;
/** A beat in a caption or an item name ('beat 130.5' | 'bar 33.2.500' | '1:02.350' | 'TC 00:01:02:10'). */
const at = (b: number) => kfTimePhrase(b, fmtNow());
/** A beat in a log line: the phrase, with the exact beat in brackets outside BEATS (Codex and MCP read beats). */
const atLog = (b: number) => kfTimeLog(b, fmtNow());
/** The GRID as its chip and QUANTIZE name it: '¼ BEAT', and its note value. */
const gridNow = () => kfGridOf(usePrefs.getState().kfGrid);

/**
 * Each of `keys`' lane and place in it, in ONE pass over the lanes (the first lane holding it, as a find would give):
 * a find per key over every lane's keys was quadratic — a Ctrl-A of a 200k-key GENERATOR lane froze the inspector.
 */


/**
 * One undoable edit: the snapshot (named `what` in the undo log), the change, the redraw, a line in the log — and a
 * selection that only names keys that still exist. An edit that reports it changed nothing (0 / false) gives its
 * snapshot back: no empty ⌘Z step, no unsaved mark. `logged` is the log line when it must say more than the undo
 * label — a beat outside BEATS: the label reads 'key → bar 33.2.000', the log 'key → bar 33.2.000 [beat 129]' (Codex
 * and MCP read beats). An edit that throws is ROLLED BACK (notes.rollbackLastUndo): what it wrote before it threw goes
 * with its step — REVERSE mirrored every beat of a 200k-key lane in place, then overflowed the stack in its splice, and
 * giving the step back alone left a half-written lane with no ⌘Z to take it back — and the redo it set aside comes
 * back, so a failed edit never costs history; the log says what failed, instead of an uncaught error behind an empty
 * ⌘Z step (0.24.0: MOVE on a 200k-key Ctrl-A threw in nudgeKeys after the push). Only the step this edit pushed is
 * given back or rolled back (none, when no snapshot could be taken: the step under it is someone else's). Returns
 * whether it took a step: a caller that says more about the change (a clamp) says it only when there was one.
 */
export function edit(what: string, fn: () => number | boolean | void, logged = what): boolean {
  const below = undoTop();
  pushUndo({ label: what || undefined });
  const step = undoTop() !== below ? undoTop() : null;
  let r: number | boolean | void;
  try {
    r = fn();
  } catch (err) {
    // the song as the step found it (restored only where the edit wrote), the step given back with its holds
    if (step) rollbackLastUndo(step);
    refreshKeyframes();
    pruneKfSelection();
    const e = err as { message?: string; stack?: string } | undefined;
    log('error', 'keyframes', `${what || 'an edit'} failed — ${e?.message ?? String(err)}`, e?.stack);
    return false;
  }
  if (r === 0 || r === false) { if (step && undoTop() === step) discardLastUndo(); return false; }
  bumpKeyframes();
  pruneKfSelection();
  if (logged) log('info', 'keyframes', logged);
  return true;
}

/**
 * Time edits honour a parameter's LINK: the other components' keys at the same beat come along (their values are
 * theirs) — by parameterGroups.linkedKeys' one rule, with every key of `keys` moving together, so a component's cut
 * on a moving beat travels whole and a partner the moving component keeps standing stays.
 */
export function withLinked(keys: readonly KfPoint[]): KfPoint[] {
  const moving = new Set(keys);
  const out = new Set(keys);
  const lanes = keyLanes(moving);
  for (const k of keys) {
    const tr = lanes.get(k)?.tr;
    if (tr) for (const l of linkedKeys(tr.id, k, moving)) out.add(l.key);
  }
  return [...out];
}

/**
 * REVERSE with LINK: the other components' keys at those beats come along — only where a component
 * lane holds keys at both ends of the span its partner reverses (a lane reversed over a different
 * span would part the vector). Those lanes are left out and named. A component's span is read from
 * its keys MATCHED at the reversed beats (within LINK_BEAT_TOL), never from the cut partners LINK
 * brings along with them: Y's 3.99 of a cut into 4, where X keys only 4, is no end of the span 4–8 —
 * counting it as one refused the component and parted the vector. reverseKeys reverses everything
 * between a lane's first and last key of the set, so a partner inside the span is mirrored with its
 * matched key, and one outside it stays, as every key outside a reversed span does.
 */
function reverseSetWithLink(keys: readonly KfPoint[]): KfPoint[] {
  const all = withLinked(keys);
  const mine = new Set(keys);
  const out = new Set(keys);
  for (const { tr, keys: laneKeys } of keysByTrack(E.kfTracks, all)) {
    if (laneKeys.some((k) => mine.has(k))) continue;                 // a lane the user selected on: its own span
    const own = ownerOfTrack(tr.id);
    const partners = own ? own.group.components.map((c) => findTrack(c.scalarTrackId)).filter((t): t is KfTrack => !!t && t.id !== tr.id) : [];
    const spans = partners.map((p) => p.keys.filter((k) => mine.has(k))).filter((ks) => ks.length > 1);
    const beats = spans.flat().map((k) => k[0]);
    const matched = laneKeys.filter((k) => beats.some((b) => Math.abs(k[0] - b) < LINK_BEAT_TOL));
    const first = matched[0], last = matched[matched.length - 1];
    // a span's end is its end CUT: the selected lane may carry a cut there (8 / 8.001) that the component keys as one key
    const onEnd = (k: KfPoint, ks: KfPoint[], head: boolean) => {
      const edge = head ? ks[0][0] : ks[ks.length - 1][0];
      return ks.some((q) => Math.abs(q[0] - edge) < CUT_UNIT_BEATS && Math.abs(k[0] - q[0]) < LINK_BEAT_TOL);
    };
    const ok = matched.length > 1 && spans.length > 0 && spans.every((ks) => onEnd(first, ks, true) && onEnd(last, ks, false));
    if (ok) for (const k of matched) out.add(k);
    else log('warn', 'keyframes', `REVERSE: ${tr.name.trim() || 'a component'} has no keys at both ends of the span — its keys stay (LINK not applied to it)`);
  }
  return [...out];
}

/**
 * Move a key to beat `b` — and, when its parameter is LINKed, the other components' keys that come with it
 * (parameterGroups.linkedKeys) by as much. Every key is placed first and each lane sorted once after: a cut sorted
 * between its two moves would swap its keys. A move that would stack a third key on one beat — the key onto a cut, or
 * a LINKed key onto its lane's — is refused, as the drag holds (kfEdit.thirdOnBeat), and the log says where. Returns
 * whether anything moved.
 */
export function setKeyBeatLinked(tr: KfTrack, key: KfPoint, b: number, limit: number): boolean {
  const linked = linkedKeys(tr.id, key);
  const from = key[0];
  const nb = Math.round(Math.max(0, Math.min(limit, b)) * 1000) / 1000;
  if (nb === from) return false;
  const d = nb - from;
  const to = new Map<KfPoint, number>([[key, nb]]);
  for (const l of linked) to.set(l.key, Math.round(Math.max(0, Math.min(limit, l.key[0] + d)) * 1000) / 1000);
  const third = thirdOnBeat(new Set([tr, ...linked.map((l) => l.tr)]), to);
  if (third) { log('info', 'keyframes', `the key stays at ${atLog(from)}: ${atLog(nb)} would put a third key on ${atLog(third.beat)} of ${third.tr.name.trim() || 'the lane'} (a beat holds at most two — a cut)`); return false; }
  setKeyBeat(tr, key, nb, limit);
  for (const l of linked) l.key[0] = to.get(l.key)!;
  for (const t of new Set(linked.map((l) => l.tr))) t.keys.sort((x, y) => x[0] - y[0]);
  return true;
}

/**
 * What a key written at beat `b` of `tr` lands on — a double-click on empty space, the LANE dialog's "Add a key here"
 * (both write where SNAP put the beat, which may already hold keys the pointer was not near): `{ key }` when one key is
 * on that beat (it takes the value instead: no accidental cut), `{ cut }` when a cut is there — two keys on the beat, or
 * its one key with a partner within CUT_UNIT_BEATS: Cole's cut is two keys a thousandth of a beat apart, and setting
 * the side on the grid would lose the jump — or, on a beat with no key, a cut within CUT_UNIT_BEATS of it (a new key
 * a hair beside a cut would be a third in it; beside one lone key it makes a cut, as one is drawn; between two keys that
 * are not one cut — farther apart than CUT_UNIT_BEATS — it is an ordinary new key) — else null (a new key). A key is on
 * the beat within half the editor's 1e-3 grid. `cut` holds the cut's keys, in lane order, for the log to name.
 */
export function keysOnBeat(tr: KfTrack, b: number): { key: KfPoint } | { cut: KfPoint[] } | null {
  const there = tr.keys.filter((k) => Math.abs(k[0] - b) < 5e-4);
  const at = there.length ? there.map((k) => k[0]) : [b];
  const unit = tr.keys.filter((q) => at.some((x) => Math.abs(q[0] - x) < CUT_UNIT_BEATS));
  if (unit.length > 1 && (there.length || unit[unit.length - 1][0] - unit[0][0] < CUT_UNIT_BEATS)) return { cut: unit };
  return there.length ? { key: there[0] } : null;
}

/**
 * One key's time field (the inspector's BEAT and the KEY dialog's): an absolute entry is rounded to the 1/1000 grid and
 * kept inside the song — saying so when it had to be — a relative one moves the key by that many beats; the move goes
 * through setKeyBeatLinked (LINK, the third-on-beat refusal) as one undo step, and a result that is where the key is
 * already takes none. The clamp is said AFTER the move and only when the key moved: logged first, it claimed a move
 * the third-on-beat refusal then took back ('the key goes to beat 200', 'the key stays at beat 160'). A key the clamp
 * leaves where it is stays, and the log says that instead.
 */
export function commitKeyTime(tr: KfTrack, key: KfPoint, e: TimeEntryOk, text: string): void {
  const limit = E.A ? totalBeats() : Infinity;
  const want = e.kind === 'abs' ? e.beat : key[0] + e.delta;
  const target = r3(Math.max(0, Math.min(limit, want)));
  const past = r3(want) === target ? '' : want < 0 ? 'before the song\'s start' : 'past the song\'s end';
  if (target === key[0]) {
    if (past) log('info', 'keyframes', `the key stays at ${atLog(target)} — ${text} is ${past}`);
    return;
  }
  // (the undo label in the TIME format, the log line with the exact beat beside it)
  const moved = edit(`key → ${at(target)}`, () => { const ok = setKeyBeatLinked(tr, key, target, limit); if (ok) selectKey(tr, key); return ok; }, `key → ${atLog(target)}`);
  if (moved && past) log('info', 'keyframes', `the key goes to ${atLog(target)} — ${text} is ${past}`);
}

/** One key's VALUE field: the entry applied to its value (clamped, on the 1/1000 grid); the same value takes no undo step. */
export function commitKeyValue(key: KfPoint, e: ValueEntryOk): void {
  const v = applyValueEntry(key[1], e);
  if (v === key[1]) return;
  edit(`key = ${v.toFixed(3)}`, () => setKeyValue(key, v));
}

/** The step ↑ / ↓ take in a time field: the GRID division with SNAP, else 1/16 beat — the arrows' fine step. */
export function timeFieldStep(): number {
  return useApp.getState().kfSnap ? kfGridDiv() : 1 / 16;
}

/**
 * The interpolation glyph row for the segments starting at `keys`: the shared mode is lit. A KEY body hands it
 * kfEdit.modeTargetsFor's segments — the chips are titled as the keys 1–5 and set what they set — and `cuts`, the cuts'
 * jumps those leave alone, for the undo label.
 */
/** What each interpolation plays between a key and the next — the hover card under the chips' terse "Linear · 1" titles. */
const MODE_DOES: Record<string, string> = {
  linear: 'a straight line from each key to the next',
  smooth: 'eases out of each key and into the next',
  stepped: 'holds each key\'s value until the next key, then jumps',
  easein: 'starts slowly and speeds up into the next key',
  easeout: 'starts fast and settles into the next key',
};

function InterpRow({ keys, tr, cap, cuts = 0, splineKeys = keys }: { keys: KfPoint[]; tr: KfTrack; cap: string; cuts?: number; splineKeys?: KfPoint[] }) {
  const lanes = keyLanes(keys);
  const modes = new Set(keys.map((k) => keyMode(k, lanes.get(k)?.tr ?? tr)));
  const shared = modes.size === 1 ? [...modes][0] : null;
  return (
    <Row cap={cap}>
      {INTERP_MODES.map((m, i) => (
        <Chip key={m.mode} on={shared === m.mode} off={!keys.length} title={`${m.label} · ${i + 1}`}
          help={keys.length ? `${m.label}: ${MODE_DOES[m.mode] ?? 'its own interpolation'} — for the ${plural(keys.length, 'segment')} this row edits${cuts ? ` (the ${plural(cuts, 'cut')} keep their jumps)` : ''}. One undo step; the ${i + 1} key does the same in KEYFRAMES.` : `${m.label}: ${MODE_DOES[m.mode] ?? 'its own interpolation'}. Select keys first.`}
          onClick={() => edit(`${m.label.toLowerCase()} · ${plural(keys.length, 'segment')}${cutsLeft(cuts)}`, () => setSegmentModes(keys, m.mode))}>
          <span className="kfm-glyph">{m.glyph}</span>{m.label.toUpperCase()}
        </Chip>
      ))}
      <Chip off={!splineKeys.length} title={SPLINE_TITLE} onClick={() => splineSelection(splineKeys)}><span className="kfm-glyph">⌇</span>SPLINE</Chip>
    </Row>
  );
}

export const SPLINE_TITLE = 'ease slopes fitted through three selected keys or more in a row — monotone, no key moves · cuts, holds and lone segments left alone';
export function splineSelection(keys: KfPoint[]): void {
  const result = splineSegments(E.kfTracks, keys, { dryRun: true });
  if (!result.changed) { log('info', 'keyframes', 'spline: a spline needs three keys in a row — select the neighbours too'); return; }
  const label = `spline · ${plural(result.changed, 'segment')}` + (result.single ? ` · ${result.single} needs a neighbour` : '') + (result.holds ? ` · ${result.holds} holds left alone` : '') + (result.flat ? ` · ${result.flat} flat left alone` : '') + cutsLeft(result.cuts);
  edit(label, () => splineSegments(E.kfTracks, keys).changed);
}

const BEND_PRESETS: [number, string, string][] = [[-1, '◜ IN', 'ease-in: slow, then fast'], [-0.5, '−½', 'half an ease-in'], [0, 'STRAIGHT', 'a straight line'], [0.5, '+½', 'half an ease-out'], [1, 'OUT ◝', 'ease-out: fast, then slow']];
const fmtTau = (t: number) => (t === 0 ? 'straight' : `${t > 0 ? '+' : '−'}${Math.abs(t).toFixed(2)} ${t > 0 ? 'out' : 'in'}`);

/**
 * BEND: a continuous curvature for the segments — ease-in (−1) through a straight line (0) to
 * ease-out (+1), and everything between. The slider is one undo step per drag or run of its arrow
 * keys (and none when it ends where it began — BendSlider); the presets are ordinary edits.
 */
function BendRow({ segs, tr }: { segs: KfPoint[]; tr: KfTrack }) {
  const bendable = bendableOf(segs, tr);
  const lanes = keyLanes(bendable);
  const taus = bendable.map((k) => segmentTau(k, lanes.get(k)?.tr ?? tr));
  const shared = sharedTau(bendable, tr);
  const hasSmooth = bendable.some(k => keyMode(k, lanes.get(k)?.tr ?? tr) === 'smooth');
  const caption = shared != null ? fmtTau(shared).toUpperCase() : hasSmooth ? 'SMOOTH / MIXED' : taus.every(t => t == null) ? 'EASE' : 'MIXED';
  const setAll = (tau: number) => setSegmentModes(bendable, bendMode(tau));
  if (!bendable.length) return null;
  return (
    <div className="kfm-row">
      <div className="kfm-rcap">{`BEND · ${caption}`}</div>
      <div className="kfm-chips">
        {BEND_PRESETS.map(([t, label, title]) => (
          <Chip key={label} on={shared != null && Math.abs(shared - t) < 5e-4} title={`${title} — ${plural(bendable.length, 'segment')}`}
            help={`Bend the ${plural(bendable.length, 'segment')} to ${title}. The keys stay where they are — only the curve between them changes. One undo step; drag the BEND slider for anything between.`}
            onClick={() => edit(`bend ${fmtTau(t)} · ${plural(bendable.length, 'segment')}`, () => setAll(t))}>{label}</Chip>
        ))}
      </div>
      <BendSlider segs={bendable} tr={tr} className="kfm-bend" />
    </div>
  );
}

/** The segments of `segs` a bend can act on (not holds, cuts or flat stretches) — keys no lane holds are none. */


/** The shared curvature of the segments, or null when they differ (or one is smooth). */
export function sharedTau(segs: readonly KfPoint[], tr: KfTrack): number | null {
  const lanes = keyLanes(segs);
  const taus = segs.map((k) => segmentTau(k, lanes.get(k)?.tr ?? tr));
  return taus.length && taus.every((t) => t != null && Math.abs(t - (taus[0] as number)) < 5e-4) ? (taus[0] as number) : null;
}

/**
 * A drag of the BEND slider, or a run of its arrow keys: the segments as the press found them (kfEdit.bendStartsFor —
 * each key's mode then, a mode never spelled out as none), where the THUMB stood then (`v0`, −100…100: the value the
 * slider showed at the press, or before a run's first key) and the undo step it took, by identity (notes.undoTop() right
 * after its push; null when no snapshot could be taken). `at` is when a run's last key was pressed. A drag also keeps
 * where its thumb is now (`pct`: its log line names it) and lets go of the window listeners its press set (`unlisten`).
 */
interface SliderGesture { starts: BendStart[]; v0: number; step: object | null; at: number; pct?: number; unlisten?: () => void }

/** How long a run of the slider's arrow keys waits for its next press — auto-repeat, or taps close together (as Ctrl+↑ / Ctrl+↓). */
const SLIDER_RUN_MS = 600;

/** The gesture's own undo step: the top one after the push, or null when the push took none (the step under it is someone else's). */


/**
 * The slider at `pct` (−100…100, a curvature of pct/100) on every segment of a slider gesture. The thumb back where the
 * gesture began puts every key back exactly as the press found it (kfEdit.restoreBends): the slider spells only 'linear'
 * and a bend to 0.01, so a SMOOTH segment (the default of a new lane: an S, shown at 0), a mixed selection (shown at 0,
 * '(mixed)') and a bend off the 0.01 grid (bend:0.123 from the Alt-drag handle or the curve fit, shown at 12) never came
 * back to their start mode — out and back kept a step, logged a bend and rewrote the curve (S → straight, 0.123 → 0.120);
 * Ctrl+↑ then Ctrl+↓ put them back, and so does the thumb now. Anywhere else, a segment brought back to the curve it began
 * with also gets its key exactly as it was — a mode never spelled out left unspelled, as Ctrl+↑ / Ctrl+↓ lay it
 * (kfEdit.bendBy): straight again on a key with none of its own is the lane's straight line, not a 'linear' that was never
 * there. Returns whether a key changed.
 */
function laySliderBend(g: SliderGesture, pct: number): boolean {
  const home = pct === g.v0;
  const mode = bendMode(pct / 100);
  let changed = false;
  for (const s of g.starts) {
    const was = s.key[2];
    if (home || mode === (s.mode0 || (s.tr.smooth !== false ? 'smooth' : 'linear'))) restoreBends([s]);
    else s.key[2] = mode;
    if (s.key[2] !== was) changed = true;
  }
  return changed;
}

/**
 * A drag of the slider ends — however it ends: its release on the slider or anywhere else in the page, the pointer
 * cancelled, the capture lost, the window losing the focus, or the slider leaving the page with its thumb held (its
 * dialog closed, the selection it bends let go). kfUi.slider lets go — the keys, the save and the autosave held back
 * while the thumb was held (kfView's kfGestureHeld) act again — and the drag is judged as a release judges it: every key
 * back where the press found it, they are put back exactly and only the drag's OWN step is given back, by identity (the
 * redo it set aside comes back with it); anything else keeps the step, marks the project unsaved and says the bend. A
 * slider that left the page mid-drag kept its step unjudged: an empty 'bend · 1 segment' step that had thrown away the
 * redo, or a bend never marked unsaved and never logged. The caller has already let go of it (BendSlider's `gesture`).
 */
function endSliderDrag(g: SliderGesture): void {
  g.unlisten?.();
  g.unlisten = undefined;
  if (kfUi.slider === g) kfUi.slider = null;
  if (bendsAtStart(g.starts)) {
    // let go where it began: every key exactly as the press found it, and only the drag's own step given back
    restoreBends(g.starts);
    // (another step on top — a MIDI pad note, an MCP edit — keeps it: the keys are back all the same, so a save under the
    // thumb has to be written again)
    if (g.step) { if (undoTop() === g.step) discardLastUndo(); else markUnsavedSince(g.step); }
    refreshKeyframes();
  } else {
    bumpKeyframes();
    log('info', 'keyframes', `bend ${fmtTau((g.pct ?? g.v0) / 100)} · ${plural(g.starts.length, 'segment')}`);
  }
}

/**
 * A slider over the segments' bend. A drag is one undo step, and none when it ends where it began: every key's mode is
 * taken at the press, and let go with each one back at its start the drag puts them back exactly and gives back its own
 * step — by identity, never one taken since (it kept the step and logged 'bend straight' though nothing had changed).
 * Its arrow keys (the keyboard form: ← / →, PgUp / PgDn, Home / End) are one undo step a run, as a Ctrl+↑ / Ctrl+↓ burst
 * is — presses within SLIDER_RUN_MS on the same segments while the run's own step is still the top one (an undo, a redo
 * or a step taken in between ends it), every press laid from where the run began; a run back where it began gives back
 * its step. Each press took a step of its own, and → then ← left two steps for nothing. Where it began is where the THUMB
 * began (laySliderBend): the value it showed at the press, or before a run's first key — not a mode the slider can spell.
 * A drag is a held gesture from the press to its end (kfUi.slider, endSliderDrag): its step is the top of the history
 * until it is judged, so Ctrl+S, Esc and the edit keys wait for it as they wait for a key drag (useKeyboard's heldBack),
 * and so does the autosave. Ctrl+S with the thumb held saved the bend the hand was passing through, and the thumb let
 * go where it began then gave the step back with the project reading as saved — the file kept a bend no one kept; Esc
 * cleared the selection or closed the dialog under the thumb.
 */
export function BendSlider({ segs, tr, className }: { segs: KfPoint[]; tr: KfTrack; className?: string }) {
  const bendable = bendableOf(segs, tr);
  const shared = sharedTau(bendable, tr);
  const gesture = useRef<SliderGesture | null>(null);
  const run = useRef<SliderGesture | null>(null);
  // the slider leaving the page with its thumb held — its dialog closed, the selection it bends let go — ends the drag as
  // a release would (the ref is stable: React hands it the element once and null once, when the element goes)
  const slider = useCallback((el: HTMLInputElement | null) => {
    if (el) return;
    const g = gesture.current;
    if (g) { gesture.current = null; endSliderDrag(g); }
  }, []);
  if (!bendable.length) return null;
  const label = `bend · ${plural(bendable.length, 'segment')}`;
  // where the thumb stands: the shared curvature, else 0 — a SMOOTH or mixed selection, and a gesture's `v0`
  const pos = Math.round((shared ?? 0) * 100);
  /** One press of the slider's keyboard form at `pct`: the run it continues, or a new one (begun where the thumb stood). */
  const keyPress = (pct: number) => {
    const t = performance.now();
    const r = run.current;
    const mine = r ? new Set(r.starts.map((s) => s.key)) : null;
    const same = !!r && !!r.step && undoTop() === r.step && t - r.at <= SLIDER_RUN_MS
      && r.starts.length === bendable.length && bendable.every((k) => mine!.has(k));
    const g = same ? r! : { starts: bendStartsFor(E.kfTracks, bendable), v0: pos, step: sliderStep(label), at: t };
    g.at = t;
    laySliderBend(g, pct);
    if (bendsAtStart(g.starts)) {
      // back where the run began (or a first press that moved nothing): no edit — its own step goes, and the run with it
      restoreBends(g.starts);
      if (g.step && undoTop() === g.step) discardLastUndo();
      run.current = null;
      refreshKeyframes();
      return;
    }
    if (!same) log('info', 'keyframes', `${label} — the slider's arrow keys step it by 0.01, one undo step a run`);
    run.current = g;
    bumpKeyframes();
  };
  /** The drag under way ends (endSliderDrag) — once, whichever of its ends comes first. */
  const endDrag = (g: SliderGesture, el: HTMLInputElement | null) => {
    if (gesture.current !== g) return;
    gesture.current = null;
    endSliderDrag(g);
    if (el?.isConnected) el.blur();
  };
  return (
    <input ref={slider} className={className} type="range" min={-100} max={100} step={1} value={pos}
      title={shared == null && bendable.every(k => k[2]?.startsWith('ease:')) ? 'bend — a custom ease: drag the slider to start from a straight line' : `bend ${shared != null ? fmtTau(shared) : '(mixed)'} — drag: left eases in, right eases out`}
      onPointerDown={(e) => {
        // (a drag whose end never came is judged first: its step is the top one, and the new press pushes over it)
        const was = gesture.current;
        if (was) { gesture.current = null; endSliderDrag(was); }
        run.current = null;                                              // a run of arrow keys ends here: the drag is its own step
        const el = e.currentTarget;
        const g: SliderGesture = { starts: bendStartsFor(E.kfTracks, bendable), v0: pos, step: sliderStep(label), at: performance.now(), pct: pos };
        gesture.current = g;
        kfUi.slider = g;
        // a release off the slider, a cancelled pointer or the window losing the focus (Alt-Tab with the button held) ends
        // it too — held, it keeps the keys, the save and the autosave waiting, so a release never delivered must not
        const lost = () => endDrag(g, el);
        window.addEventListener('pointerup', lost);
        window.addEventListener('pointercancel', lost);
        window.addEventListener('blur', lost);
        g.unlisten = () => {
          window.removeEventListener('pointerup', lost);
          window.removeEventListener('pointercancel', lost);
          window.removeEventListener('blur', lost);
        };
      }}
      onChange={(e) => {
        const pct = Number(e.target.value);
        const g = gesture.current;
        if (!g) { keyPress(pct); return; }
        g.pct = pct;
        if (laySliderBend(g, pct)) refreshKeyframes();
      }}
      onPointerUp={(e) => { const g = gesture.current; if (g) endDrag(g, e.currentTarget); }}
      onLostPointerCapture={(e) => { const g = gesture.current; if (g) endDrag(g, e.currentTarget); }} />
  );
}



export function KfMenu() {
  const m = useApp((s) => s.kfMenu);
  const setKfMenu = useApp((s) => s.setKfMenu);
  useKeyframes((s) => s.rev);
  // (the captions and items name beats in the TIME format and QUANTIZE the GRID: a change while it is open re-reads them)
  usePrefs((s) => s.timeFormat);
  usePrefs((s) => s.kfGrid);
  useApp((s) => s.kfSnap);

  // a sub-body the dialog has no body for on its target (FILTER is a KEY's, PREVIEW EXPORT a lane's) closes at once, like
  // a dialog whose lane went, and shows nothing
  const unbuilt = !!m && !subBuilt(m);
  // a KEYFRAMES group's dialog [0.49.0] is on no lane: it goes with its group
  // an open dialog whose lane or parameter went away (undo from the native menu, an MCP edit) closes — it must not
  // linger invisibly holding the keyboard (useKeyboard lets only Esc and Space through while one is open). A sub-body is
  // held to its dialog's check: a KEY's LOOP… or FILTER… goes with its key (an undo swaps every key for a copy), a LANE's
  // PREVIEW EXPORT with its lane, a PARAMETER's with its group. The RANGE dialog is on no lane (trId '' in the band or the
  // ruler) or only names the lane under the click: it never closes for it — but a RANGE sub-body works on the range, and
  // goes with it (a tempo edit lets the range go: its beats point at other music)
  const gone = !!m && (unbuilt || (m.target === 'kfgroup' ? !findKfGroup(m.kfGroupId) : m.target === 'range'
    ? !!m.sub && !kfRangeValid(kfUi.range)
    : (!findTrack(m.trId) || (m.target === 'parameter' && !findGroup(m.groupId))
      || ((m.target === 'key' || m.target === 'segment') && !!m.key && !findTrack(m.trId)!.keys.includes(m.key)))));   // THIN / QUANTIZE took the very key
  useEffect(() => { if (gone) setKfMenu(null); }, [gone, setKfMenu]);

  if (!m || gone) return null;
  const close = () => setKfMenu(null);
  // a sub-body in place of the dialog's own (its '‹ back' returns to it)
  if (m.sub) return <KfMenuFrame m={m} close={close}><SubBody m={m} close={close} /></KfMenuFrame>;
  // a KEYFRAMES group's dialog [0.49.0], on no lane
  if (m.target === 'kfgroup') return <KfMenuFrame m={m} close={close}><KfGroupBody m={m} groupId={m.kfGroupId!} close={close} /></KfMenuFrame>;
  // the RANGE dialog, before any lane lookup (its trId may be ''), with its TIME row and the GENERATOR item
  if (m.target === 'range') {
    const time = <KfRangeTime m={m} close={close} openGenerator={() => openPanelBeside('generator')} />;
    return <KfMenuFrame m={m} close={close}><KfRangeBody m={m} close={close} extra={time} /></KfMenuFrame>;
  }
  const tr = findTrack(m.trId);
  if (!tr) return null;

  let body: ReactNode;
  const group = m.target === 'parameter' ? findGroup(m.groupId) : undefined;
  if (group) body = <ParameterBody m={m} groupId={group.id} close={close} />;
  else if (m.target === 'key' && m.key && tr.keys.includes(m.key)) body = <KeyBody m={m} tr={tr} close={close} />;
  else if (m.target === 'segment' && m.key && tr.keys.includes(m.key)) body = <SegmentBody m={m} tr={tr} close={close} open={(next) => setKfMenu(next)} />;
  else body = <LaneBody m={m} tr={tr} close={close} />;

  return <KfMenuFrame m={m} close={close}>{body}</KfMenuFrame>;
}

// ---------- the sub-bodies [0.25.0] ----------

type Sub = NonNullable<KfMenuState['sub']>;

/**
 * Whether the dialog has a body for its sub on its target: a move (LOOP… / REPEAT… / STUTTER… / CHASE…) on any, FILTER…
 * on a KEY's (it filters the dialog's keys), PREVIEW EXPORT on anything but the RANGE dialog (it previews lanes).
 */
function subBuilt(m: KfMenuState): boolean {
  const s = m.sub;
  if (s === 'copygroups') return m.target === 'kfgroup';
  if (m.target === 'kfgroup') return !s;
  if (!s || s === 'loop' || s === 'repeat' || s === 'stutter' || s === 'chase') return true;
  if (s === 'filter') return m.target === 'key' && !!m.key;
  return m.target !== 'range';
}

/** What a move acts on, by the dialog it opened from: the RANGE's range, a PARAMETER's components, a KEY's lane between I and O, else the key selection. */
function moveSourceOf(m: KfMenuState): MoveSource {
  if (m.target === 'range') return { kind: 'range' };
  if (m.target === 'key' && m.loopIo) return { kind: 'loopio', trackId: m.trId };
  if (m.target === 'parameter' && m.groupId) return { kind: 'parameter', groupId: m.groupId };
  return { kind: 'selection' };
}

/** The lanes PREVIEW EXPORT runs on: a PARAMETER's every component (the lanes that exist), else the dialog's lane. */
function previewIdsOf(m: KfMenuState): string[] {
  const g = m.target === 'parameter' ? findGroup(m.groupId) : undefined;
  return g ? g.components.map((c) => c.scalarTrackId).filter((id) => !!findTrack(id)) : [m.trId];
}

/** Open the dialog on its sub-body `s` (from an item or a chip of the main one); `loopIo`: LOOP on the lane between I and O. */
const openSub = (m: KfMenuState, s: Sub, loopIo?: boolean) => () => useApp.getState().setKfMenu({ ...m, sub: s, loopIo });

/**
 * The sub-body the dialog is open on, with '‹ back' to the dialog it came from. Each body plans from the live lanes, draws
 * its ghost on the hover layer and takes it away when it goes (APPLY, back, Esc, a click outside).
 */
function SubBody({ m, close }: { m: KfMenuState; close: () => void }) {
  const back = () => useApp.getState().setKfMenu({ ...m, sub: undefined, loopIo: undefined });
  const sub = m.sub!;
  if (sub === 'copygroups') return <CopyGroupsBody close={close} back={back} />;
  if (sub === 'filter') return <FilterSub keyOf={m.key!} close={close} back={back} />;
  if (sub === 'preview') return <KfPreviewBody trackIds={previewIdsOf(m)} close={close} back={back} />;
  return <KfMovesBody kind={sub} source={moveSourceOf(m)} close={close} back={back} />;
}

/**
 * FILTER… on the KEY dialog's keys — the selection when its key is part of it, else that key — read LIVE (an edit or an
 * undo under the open body gives other arrays), and one array per change of the lanes or the selection, so the body
 * plans again only then (it plans on every new `keys`).
 */
function FilterSub({ keyOf, close, back }: { keyOf: KfPoint; close: () => void; back: () => void }) {
  const rev = useKeyframes((s) => s.rev);
  const sel = useKfSelection((s) => s.rev);
  const keys = useMemo(() => (kfUi.multi.has(keyOf) ? selectedKeys() : [keyOf]), [keyOf, rev, sel]);
  return <KfFitBody keys={keys} close={close} back={back} />;
}

/**
 * The dialog's scrim and box, clamped to the workspace once the box's own size is known (it depends on the target). Its
 * own component: placing the box re-renders the frame alone — the body it is handed is the same element, so React does
 * not render it again. Placed in KfMenu, every open rendered the body twice (the layout effect's setPlace), and a KEY
 * dialog on a Ctrl-A of a 200k-key lane paid for every pass over the selection twice.
 */
function KfMenuFrame({ m, close, children }: { m: KfMenuState; close: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number; maxH: number } | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) { setPlace(null); return; }
    const fit = () => {
      const ws = wsSize();
      const w = el.offsetWidth;
      const h = el.scrollHeight;
      const top = Math.max(4, Math.min(m.y, ws.h - Math.min(h, ws.h - 8) - 4));
      setPlace({ left: Math.max(4, Math.min(m.x, ws.w - w - 4)), top, maxH: Math.max(120, ws.h - top - 4) });
    };
    fit();
    // the body grows and shrinks while it is open (a BEND row appears, a key body becomes a lane body): it stays on screen
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(fit) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [m]);
  return (
    <>
      {/* a left press outside closes (and does nothing else); a right press closes at once, so the right-click lands on what is under it and re-targets the dialog */}
      <div className="scrim kfscrim" onClick={close} onPointerDown={(e) => { if (e.button === 2) close(); }} onContextMenu={(e) => { e.preventDefault(); close(); }} />
      <div ref={box} className="menu ntmenu kfmenu" onContextMenu={(e) => e.preventDefault()}
        style={{ left: place?.left ?? m.x, top: place?.top ?? m.y, maxHeight: place?.maxH, visibility: place ? 'visible' : 'hidden' }}>
        {children}
      </div>
    </>
  );
}

// ---------- a key, or the selection it is part of ----------

function KeyBody({ m, tr, close }: { m: KfMenuState; tr: KfTrack; close: () => void }) {
  const key = m.key!;
  const keys = kfUi.multi.has(key) ? selectedKeys() : [key];
  const lanes = keysByTrack(E.kfTracks, keys);
  const one = keys.length === 1;
  const limit = E.A ? totalBeats() : Infinity;
  const perLane = Math.max(...lanes.map((l) => l.keys.length));
  const drop = () => { kfUi.multi = new Set(); kfUi.keySel = null; pruneKfSelection(); };
  const select = (ks: KfPoint[]) => selectKeys(ks);
  // the INTERPOLATION chips and the BEND row act where 1–5 and Ctrl+↑ / Ctrl+↓ do (kfEdit.modeTargetsFor): on a key of a
  // cut, the segment LEAVING the cut — or arriving at it, when the cut ends the lane — never the 1/1000-beat jump, which
  // segmentStartsFor handed them (EASE IN set the jump and nothing on screen changed; the BEND row bent it). The SHAPE
  // row keeps segmentStartsFor's segments
  const { segs, cuts } = modeTargetsFor(E.kfTracks, keys);
  const starts = segmentStartsFor(E.kfTracks, keys);
  // (one key: the row names the segment it sets — after the key, or into it: the lane's last key, or a cut ending the lane)
  const into = one && (segs.length ? tr.keys.indexOf(segs[0]) < tr.keys.indexOf(key) : tr.keys.indexOf(key) === tr.keys.length - 1);
  const grid = gridNow();
  // the stretch the keys cover, every lane together
  const first = lanes.reduce((a, l) => Math.min(a, l.keys[0][0]), Infinity);
  const last = lanes.reduce((a, l) => Math.max(a, l.keys[l.keys.length - 1][0]), 0);
  const cap = one
    ? `KEY · ${tr.name.trim() || 'lane'} · ${at(key[0])} · ${key[1].toFixed(3)}`
    : `${plural(keys.length, 'KEY')} · ${plural(lanes.length, 'LANE')} · ${timeSpan(first, last, fmtNow())}`;
  // the moves [0.25.0] act on the selection's PHRASE — its keys from its start to its end (kfMoves reads its musical span):
  // one key, or one cut, is none. CHASE plays the first unit's phrase on the others, so it needs two units or more —
  // by the one LINK rule (keyframes.rangeUnits): a LINKed parameter's lanes are one unit, any other lane its own
  const noPhrase = last - first >= MIN_SPAN_BEATS - 1e-9 ? null : `select a phrase — keys from its start to its end (${one ? 'one key is none' : `these span less than ${MIN_SPAN_BEATS} beat`})`;
  const units = rangeUnits(lanes.map((l) => l.tr)).length;
  const sub = (s: Sub) => openSub(m, s);
  // 'Loop I → O…' [0.49.1]: on a key between the loop's I and O, LOOP on this lane alone (a LINKed parameter whole) with
  // I → O as the phrase — whatever else is selected. Its edges as the RANGE dialog's 'Select range: the loop' puts them
  useTransport((s) => `${s.loopA}|${s.loopB}`);
  const io = loopIoSpan();
  const ioHere = inLoopIo(io, key[0]) ? io : null;
  const ioShort = !!ioHere && !(ioHere.to - ioHere.from >= MIN_SPAN_BEATS - 1e-9);
  return (
    <>
      <div className="cap" style={{ color: tr.color }}>{cap.toUpperCase()}</div>
      <InterpRow keys={segs} splineKeys={keys} tr={tr} cuts={cuts} cap={one ? (into ? 'SEGMENT INTO IT' : 'SEGMENT AFTER IT') : `${segs.length} SEGMENT${segs.length === 1 ? '' : 'S'} BETWEEN THEM${cutsLeft(cuts).toUpperCase()}`} />
      <BendRow segs={segs} tr={tr} />
      <KfEasePad segs={segs} tr={tr} />
      <div className="kf-ease-fields"><EaseFields segs={segs} tr={tr} /></div>
      <KfShapes starts={starts} tr={tr} onDone={close} />
      {one && (
        <div className="kfm-row">
          <div className="kfm-rcap">KEY</div>
          <div className="kfm-chips">
            {/* keyed by the key they are typed for: text typed for one key never lands on the next one right-clicked */}
            <TimeField key={`b${keyIdentity(key)}`} beat={key[0]} step={timeFieldStep()} title="the key's time"
              onCommit={(e, text) => commitKeyTime(tr, key, e, text)} />
            <ValueField key={`v${keyIdentity(key)}`} value={key[1]} title="the key's value, 0–1"
              onCommit={(e) => commitKeyValue(key, e)} />
          </div>
        </div>
      )}
      <Row cap="VALUES">
        <Chip title="v → 1 − v" help={`Flip the values of the ${plural(keys.length, 'selected key')} — v becomes 1 − v, so 0 and 1 swap and 0.25 becomes 0.75. Their times stay. One undo step.`} onClick={() => edit(`inverted ${plural(keys.length, 'key')}`, () => invertValues(keys))}>INVERT</Chip>
        <Chip off={one} title="every key to the highest of them" onClick={() => edit('aligned to the top', () => alignValues(keys, 'top'))}>TOP</Chip>
        <Chip off={one} title="every key to their average" onClick={() => edit('aligned to the average', () => alignValues(keys, 'average'))}>AVG</Chip>
        <Chip off={one} title="every key to the lowest of them" onClick={() => edit('aligned to the bottom', () => alignValues(keys, 'bottom'))}>BOTTOM</Chip>
        <Chip off={one} title="stretch them so the lowest is 0 and the highest 1" onClick={() => edit('normalised to 0–1', () => normalizeValues(keys))}>0–1</Chip>
      </Row>
      <Row cap="TIME">
        <Chip off={perLane < 2} title="play the span they cover backwards (ease-in becomes ease-out) — with LINK, the other components' keys come along where they cover the same span" onClick={() => edit(`reversed ${plural(keys.length, 'key')}`, () => reverseKeys(E.kfTracks, reverseSetWithLink(keys)))}>REVERSE</Chip>
        <Chip off={perLane < 3} title="space them evenly between the first and the last, per lane — a cut moves as one; nothing is carried past a key that is not selected; with LINK, the other components' keys move with their partners" onClick={() => edit('', () => spreadWithLink(keys, limit))}>SPREAD</Chip>
        <Chip title={`onto the ${grid.label} grid (${grid.note}), SNAP on or off — a cut stays a cut; two keys landing on one beat: the closer one stays (the log says what was merged away)`} onClick={() => edit('', () => quantizeLogged(withLinked(keys)))}>{`QUANTIZE ${grid.label}`}</Chip>
        <Chip off={perLane < 3} title="drop keys the curve does not need (changes it by less than 0.004) — cuts and steps stay" onClick={() => edit('', () => { let n = 0; for (const l of lanes) n += thinKeys(l.tr, 0.004, l.keys); if (n) log('info', 'keyframes', `thinned: ${plural(n, 'key')} the curve did not need`); return n; })}>THIN</Chip>
        {/* FREEZE acts at once (kfMoves.freezeNow: ONE undo step, the keys written selected); STUTTER opens its body */}
        <Chip off={!!noPhrase} title={noPhrase ?? 'each lane holds the value it leaves the phrase\'s start with, to its end — the cuts at its edges stay — one undo step'}
          onClick={() => { freezeNow({ kind: 'selection' }); close(); }}>FREEZE</Chip>
        <Chip off={!!noPhrase} title={noPhrase ?? 'the phrase\'s last slice (1/4, 1/8 or 1/16 beat) played 2, 3, 4 or 8 times, ending where the phrase ends — one undo step'}
          onClick={sub('stutter')}>STUTTER ×N…</Chip>
      </Row>
      <div className="kfm-sep" />
      {/* with SNAP handed to the copy, as Ctrl-C / Ctrl-X and the footer do: the clip's span and SAME-PLACE offset are
          measured against the sections as the band draws them — without it a bar-aligned phrase pasted into a section
          whose own start is off its bar line landed that far off the bar (0.4 beat late on FATHOM). The cut is copy then
          delete, as keyframes.cutKeys (which takes no SNAP) */}
      <Item icon="⧉" name={one ? 'Copy key' : `Copy ${keys.length} keys`}
        title={`Copy ${one ? 'the key' : `the ${keys.length} keys`} to the KEYFRAMES clipboard; PASTE or Ctrl-V puts ${one ? 'it' : 'them'} back at the playhead. Ctrl-C does the same.`}
        onClick={() => { copyKeys(keys, undefined, useApp.getState().kfSnap); close(); }} />
      <Item icon="✂" name={one ? 'Cut key' : `Cut ${keys.length} keys`}
        title={`Copy ${one ? 'the key' : `the ${keys.length} keys`} to the KEYFRAMES clipboard, then delete ${one ? 'it' : 'them'} — one undo step. Ctrl-X does the same.`}
        onClick={() => { if (copyKeys(keys, undefined, useApp.getState().kfSnap)) { deleteKeys(keys); drop(); } close(); }} />
      <PasteEaseItem keys={keys} close={close} />
      <Item icon="⎘" name="Duplicate at the playhead" off={!E.A}
        title="copies of the keys with the first one at the playhead — keys that are neighbours in their lane paste as one run and replace what is under it (as Ctrl-V); keys picked apart paste apart — one undo step"
        onClick={() => {
          const A = E.A; if (!A) return;
          // the playhead when clicked, not when the dialog opened — on the insert grid, as F puts a key there; ONE
          // writeLanes step 'duplicate · n keys' (none when nothing plays differently — it logs why), and the copies
          // selected where they are shown
          const b = insertBeat(secondsToBeat(A, now()), useApp.getState().kfSnap);
          const made = duplicateRunAt(keys, b);
          if (made.length) selectWrittenKeys(made); else pruneKfSelection();
          close();
        }} />
      {/* the moves and FILTER open their bodies in this dialog ('‹ back' comes back here); each writes ONE undo step */}
      <Item icon="↻" name="Loop…" off={!!noPhrase}
        title={noPhrase ?? 'the phrase copied on after itself — CYCLE, PING-PONG or CLIMB — to the end of its section, the song\'s end or N times — one undo step'}
        onClick={sub('loop')} />
      {ioHere && <Item icon="↻" name={`Loop I → O… (${rangeLabelOf({ from: ioHere.from, to: ioHere.to, label: '' })})`} off={ioShort}
        title={ioShort
          ? `the loop is shorter than ${MIN_SPAN_BEATS} beat${useApp.getState().kfSnap ? ' on the bar — SNAP off (G) takes its own times' : ''}`
          : `${tr.name.trim() || 'this lane'}'s keys between the loop's I and O${useApp.getState().kfSnap ? ' (on the bar: SNAP)' : ''} copied on after themselves — CYCLE, PING-PONG or CLIMB — to the end of the section, the song's end or N times. This lane only (a LINKed parameter whole), whatever else is selected — one undo step`}
        onClick={openSub(m, 'loop', true)} />}
      <Item icon="⇉" name="Repeat…" off={!!noPhrase}
        title={noPhrase ?? 'the phrase into every section of a family (every CHORUS) at the same place — or its end — or once on every cue — one undo step'}
        onClick={sub('repeat')} />
      {units > 1 && <Item icon="≋" name="Chase…" off={!!noPhrase}
        title={noPhrase ?? 'the first lane\'s phrase played on the others, each a step later — a LINKed parameter moves as one — one undo step'}
        onClick={sub('chase')} />}
      {perLane >= FILTER_MIN_KEYS && <Item icon="∿" name="Filter…"
        title={`FIT CURVE, THIN or DECIMATE each lane's keys from its first selected key to its last, within a tolerance — the cuts at the ends kept whole — one undo step (a lane needs ${FILTER_MIN_KEYS} selected keys or more)`}
        onClick={sub('filter')} />}
      <Item icon="▭" name={`Select all ${tr.keys.length} keys of ${tr.name.trim() || 'this lane'}`}
        title="Select every key on this lane — the whole song, not just the view — in place of the current selection."
        onClick={() => { select([...tr.keys]); close(); }} />
      {!one && <Item icon="▭" name="Keep only this key selected" title="Narrow the selection to the key you right-clicked; the other keys are let go, not changed." onClick={() => { selectKey(tr, key); close(); }} />}
      <Item icon="✕" name={one ? 'Delete key' : `Delete ${keys.length} keys`} fg="#f36f7c"
        title={`Delete ${one ? 'the key' : `the ${keys.length} keys`} in one undo step. The Delete key does the same.`}
        onClick={() => { deleteKeys(keys); drop(); close(); }} />
    </>
  );
}

/**
 * PASTE EASE: the copied interpolation on the segments `keys` mean (kfEdit.modeTargetsFor — a selection's segments
 * between its keys, a lone key's own, a lone key of a cut the segment leaving it), every one but the cuts' jumps, which
 * are left alone and counted. Off with nothing copied or nothing to put it on. One undo step, none when every target
 * already plays that ease.
 */
function PasteEaseItem({ keys, close }: { keys: KfPoint[]; close: () => void }) {
  const clip = easeClipboard();
  const { segs, cuts } = modeTargetsFor(E.kfTracks, keys);
  const label = clip ? easeLabel(clip) : 'nothing copied';
  const left = cuts ? ` (${plural(cuts, 'cut')} left alone)` : '';
  return (
    <Item icon="⎗" name={`Paste ease (${label}) onto ${plural(segs.length, 'segment')}`} off={!clip || !segs.length}
      title={!clip ? 'right-click a segment › Copy ease first' : `every segment of the selection but the cuts' jumps takes ${label} — Ctrl+Shift+V (or Ctrl+Alt+V) does the same from the keyboard`}
      onClick={() => { edit(`ease pasted · ${label} · ${plural(segs.length, 'segment')}${left}`, () => pasteEase(segs)); close(); }} />
  );
}

// ---------- the curve between two keys ----------

function SegmentBody({ m, tr, close, open }: { m: KfMenuState; tr: KfTrack; close: () => void; open: (next: KfMenuState) => void }) {
  const key = m.key!;
  const i = tr.keys.indexOf(key);
  const next = tr.keys[i + 1];
  if (!next) return <LaneBody m={m} tr={tr} close={close} />;
  // (the clicked beat on the GRID — the full division, as a double-click there would be — or free with SNAP off)
  const b = snapKeyBeat(m.beat ?? (key[0] + next[0]) / 2, useApp.getState().kfSnap);
  const ease = easeOf(key, tr);
  return (
    <>
      <div className="cap" style={{ color: tr.color }}>{`SEGMENT · ${tr.name.trim() || 'lane'} · ${timeSpan(key[0], next[0], fmtNow(), ' → ')} · ${key[1].toFixed(2)} → ${next[1].toFixed(2)}`.toUpperCase()}</div>
      <InterpRow keys={[key]} tr={tr} cap="INTERPOLATION" />
      <BendRow segs={[key]} tr={tr} />
      <KfEasePad segs={[key]} tr={tr} />
      <div className="kf-ease-fields"><EaseFields segs={[key]} tr={tr} /></div>
      <KfShapes starts={[key]} tr={tr} onDone={close} />
      <div className="kfm-sep" />
      <Item icon="+" name={`Insert a key on the curve at ${at(b)}`}
        title="a key where the curve already is — the curve does not change (the two halves may become eases)"
        onClick={() => {
          if (!(b > key[0] && b < next[0])) { log('warn', 'keyframes', 'no room for a key there at this snap — turn SNAP off or zoom in'); close(); return; }
          pushUndo();
          const nk = insertKeyOnCurve(tr, b);
          if (!nk) { discardLastUndo(); close(); return; }
          bumpKeyframes();
          selectKey(tr, nk);
          log('info', 'keyframes', `key inserted on the curve @ ${atLog(nk[0])} · ${tr.name.trim() || 'lane'} = ${nk[1].toFixed(3)}`);
          close();
        }} />
      <Item icon="⧉" name={`Copy ease (${easeLabel(ease)})`}
        title="hold this segment's interpolation — exactly, a hand-made bend to every digit — to put on others: Paste ease in this dialog, or Ctrl+Shift+V on the selected keys"
        onClick={() => {
          copyEase(key, tr);
          log('info', 'keyframes', `ease copied · ${easeLabel(ease)} — PASTE EASE (Ctrl+Shift+V) puts it on the selected keys' segments`);
          close();
        }} />
      <PasteEaseItem keys={[key]} close={close} />
      <Item icon="▭" name="Select both keys" title="Select the two keys at the ends of this segment, in place of the current selection." onClick={() => { selectKeys([key, next]); close(); }} />
      <Item icon="≡" name="Lane options…" title="Show this lane's own options in this dialog — keys, every segment's interpolation, height, colour, values, BAKE FROM, move, rename and delete." onClick={() => open({ ...m, target: 'lane', key: undefined })} />
    </>
  );
}

// ---------- a lane ----------

function LaneBody({ m, tr, close }: { m: KfMenuState; tr: KfTrack; close: () => void }) {
  if (laneLocked(tr.id)) return <LockedLaneBody m={m} tr={tr} close={close} />;
  const A = E.A;
  const snap = useApp.getState().kfSnap;
  const n = tr.keys.length;
  const weight = kfLaneWeight(tr);
  const solo = E.kfSolo === tr.id;
  const own = ownerOfTrack(tr.id);
  const vector = !!own && own.group.components.length > 1;
  const del = laneDeletion(tr.id);
  const idx = E.kfTracks.indexOf(tr);
  const name = tr.name.trim() || `Track ${idx + 1}`;
  // a clicked beat on the full GRID (as a double-click there); the playhead on the insert grid (as F)
  const atBeat = m.beat != null ? snapKeyBeat(m.beat, snap) : A ? insertBeat(secondsToBeat(A, now()), snap) : 0;
  const grid = gridNow();
  const select = (ks: KfPoint[]) => { useApp.getState().setKfSel(tr.id); selectKeys(ks); };
  const clip = hasClipKeys() ? clipInfo() : null;
  const height = (w: number) => {
    const next = Math.round(Math.max(KF_LANE_MIN_WEIGHT, Math.min(KF_LANE_MAX_WEIGHT, w)) * 100) / 100;
    if (next === Math.round(weight * 100) / 100) return;                       // at the limit, or already there: not an edit
    pushUndo(); setTrackHeight(tr, next, true);
  };
  // Move up / down stay among what sits beside the lane in its KEYFRAMES group [0.49.0] (moveInTree)
  const canUp = !!moveInTree({ lane: tr.id }, -1), canDown = !!moveInTree({ lane: tr.id }, 1);
  // the section under the click as the band draws it (on the bar with SNAP): a range to pick, a paste into it, and the
  // span 'Generate into' writes
  const drawn = m.beat != null ? sectionAtBeat(m.beat, snap) : null;
  const drawnBars = drawn ? rangeLabelOf({ from: drawn.from, to: drawn.to, label: '' }) : '';
  return (
    <>
      <div className="cap" style={{ color: tr.color }}>{`${name} · ${plural(n, 'key')}${tr.addr ? ` · ${tr.addr}` : ''}${vector ? ` · ${own!.group.label} ${own!.group.kind}` : ''}`.toUpperCase()}</div>
      {m.from === 'canvas' && m.value != null
        ? (() => {
            // (the double-click's rule, keysOnBeat: a cut a thousandth of a beat wide is a cut here too)
            const there = keysOnBeat(tr, atBeat);
            const v = Math.round(m.value! * 1000) / 1000;
            if (there && 'cut' in there) return <Item icon="+" name={`A cut sits at ${at(atBeat)} — right-click one of its keys`} off title={`a cut (${there.cut.map((k) => at(k[0])).join(' → ')}): set its keys one by one — a new key here, or one side of it set, would undo the jump`} onClick={() => undefined} />;
            if (there) {
              const k = there.key;
              return <Item icon="+" name={`Set the key at ${at(atBeat)} to ${v.toFixed(2)}`} off={!A}
                title={A ? 'Give the key already on this beat the value under the pointer, in one undo step, and select it.' : 'Load a song first.'}
                onClick={() => { edit(`key @ ${at(atBeat)} · ${name} = ${v.toFixed(3)}`, () => setKeyValue(k, v), `key @ ${atLog(atBeat)} · ${name} = ${v.toFixed(3)}`); useApp.getState().setKfSel(tr.id); selectKey(tr, k); close(); }} />;
            }
            return <Item icon="+" name={`Add a key here (${at(atBeat)} · ${v.toFixed(2)})`} off={!A}
              title={A ? 'Add a key at the clicked beat (on the GRID with SNAP) with the value under the pointer, keeping the shape of the segment it lands in — one undo step. Double-clicking empty lane space does the same.' : 'Load a song first.'}
              onClick={() => {
                pushUndo();
                // (it carries the mode of the segment it lands in, spelled out: the lane plays on as it did around it)
                const key: KfPoint = [atBeat, v, modeForNewKey(tr, atBeat)];
                tr.keys.push(key); tr.keys.sort((a, b) => a[0] - b[0]);
                useApp.getState().setKfSel(tr.id);
                bumpKeyframes(); selectKey(tr, key);
                log('info', 'keyframes', `key @ ${atLog(atBeat)} · ${name} = ${v.toFixed(3)}`);
                close();
              }} />;
          })()
        : <Item icon="+" name="Add a key at the playhead (F)" off={!A}
            title={A ? 'Add one key on the curve at the playhead (on the GRID with SNAP), in one undo step; a key already that close is selected instead. F does the same.' : 'Load a song first.'}
            onClick={() => { const r = addKeyAtPlayhead(tr, now(), snap); if (r) { useApp.getState().setKfSel(tr.id); selectKey(tr, r.key); } close(); }} />}
      {clip && <Item icon="⧉" fg="#7dd8ff"
        name={clip.tracks > 1 ? `Paste ${plural(clip.keys, 'key')} at ${at(atBeat)} (back onto their ${clip.tracks} lanes)` : `Paste ${plural(clip.keys, 'key')} here (${at(atBeat)})`}
        title="Paste the copied keys with the first one at this beat — a run of neighbouring keys replaces what is under it, as Ctrl-V does — in one undo step, and select them."
        onClick={() => { const pasted = pasteKeysAt(atBeat, tr, false); if (pasted.length) select(pasted); close(); }} />}
      {drawn && clip && <Item icon="⧉" fg="#7dd8ff" name={`Paste into ${drawn.name} (${drawnBars})`}
        title={`the clipboard once into ${drawn.name} on every lane a range there acts on — as far in as it was copied from its own section (SAME PLACE), cut at its end; a lane with no match takes it here — one undo step, nothing selected`}
        onClick={() => { pasteIntoSection(drawn, tr); close(); }} />}
      <Item icon="▭" name={`Select all ${plural(n, 'key')}`} off={!n}
        title={n ? 'Select every key on this lane — the whole song, not just the view — in place of the current selection.' : 'This lane has no keys yet.'}
        onClick={() => { select([...tr.keys]); close(); }} />
      {drawn && <Item icon="▭" name={`Select range: ${drawn.name} (${drawnBars})`}
        title="the section under the click becomes the KEYFRAMES range across the lanes (right-click it: copy, paste, clear, move) — it lets go of the selected keys"
        onClick={() => { selectSectionRange(drawn); close(); }} />}
      <Row cap="ALL SEGMENTS">
        {INTERP_MODES.map((mm) => (
          <Chip key={mm.mode} on={n > 0 && tr.keys.every((k) => keyMode(k, tr) === mm.mode)} title={`every segment of the lane: ${mm.label}`} off={!n}
            help={`Every segment of ${name}: ${MODE_DOES[mm.mode] ?? 'its own interpolation'}. Replaces each segment's own interpolation, bends and eases included — one undo step.`}
            onClick={() => edit(`${name}: every segment ${mm.label.toLowerCase()}`, () => setTrackModes(tr, mm.mode))}>
            <span className="kfm-glyph">{mm.glyph}</span>{mm.label.toUpperCase()}
          </Chip>
        ))}
      </Row>
      <Row cap={`HEIGHT ×${weight.toFixed(weight % 1 ? 2 : 0)}`}>
        <Chip title="shorter row" help={`Make ${name}'s row 1.5× shorter in KEYFRAMES, down to ×${KF_LANE_MIN_WEIGHT}. Saved with the song; one undo step. The keys do not change.`} onClick={() => height(weight / 1.5)}>−</Chip>
        <Chip title="taller row" help={`Make ${name}'s row 1.5× taller in KEYFRAMES, up to ×${KF_LANE_MAX_WEIGHT}. Saved with the song; one undo step. The keys do not change.`} onClick={() => height(weight * 1.5)}>+</Chip>
        <Chip on={weight === 1} title="back to the normal height" onClick={() => height(1)}>NORMAL</Chip>
        <Chip on={solo} title={solo ? 'show every lane again (Esc)' : 'show only this lane, at the full height of the panel'} onClick={() => expandLane(solo ? null : tr.id)}>{solo ? '⤡ SHOW ALL' : '⤢ EXPAND'}</Chip>
      </Row>
      <Row cap="COLOUR">
        {SWATCHES.map((c) => (
          <div key={c} className={`kfm-swatch${tr.color.toLowerCase() === c.toLowerCase() ? ' on' : ''}`} style={{ background: c }} title={c}
            data-help-title="Lane colour" data-help={tr.color.toLowerCase() === c.toLowerCase() ? `This lane is ${c} now.` : `Colour this lane ${c} — its curve, dot and level bar in KEYFRAMES. One undo step.`}
            onClick={() => { if (tr.color !== c) edit('', () => { tr.color = c; }); }} />
        ))}
      </Row>
      <Row cap="VALUES">
        <Chip off={!n} title="v → 1 − v on every key" help={`Flip every key of ${name} — v becomes 1 − v, so 0 and 1 swap and 0.25 becomes 0.75. Their times stay. One undo step.`} onClick={() => edit(`${name}: inverted`, () => invertValues(tr.keys))}>INVERT</Chip>
        <Chip off={n < 2} title="stretch the lane so its lowest key is 0 and its highest 1" onClick={() => edit(`${name}: normalised to 0–1`, () => normalizeValues(tr.keys))}>0–1</Chip>
        <Chip off={n < 3} title="drop keys the curve does not need (changes it by less than 0.004)" onClick={() => edit('', () => { const k = thinKeys(tr, 0.004); if (k) log('info', 'keyframes', `${name}: thinned ${plural(k, 'key')} the curve did not need`); return k; })}>THIN</Chip>
        <Chip off={!n} title={`every key onto the ${grid.label} grid (${grid.note}), SNAP on or off (two keys landing on one beat: the closer one stays — the log says what was merged away)`} onClick={() => edit('', () => quantizeLogged([...tr.keys]))}>{`QUANTIZE ${grid.label}`}</Chip>
        <Chip off={n < 2} title="play the whole lane backwards between its first and last key" onClick={() => edit(`${name}: reversed`, () => reverseKeys(E.kfTracks, tr.keys))}>REVERSE</Chip>
      </Row>
      <Row cap="BAKE FROM · REPLACES EVERY KEY">
        {BAKE_SOURCES.map((src) => <Chip key={src} off={!A} title={`replace the lane's keys with the ${src} analysis lane, sampled every two beats`} onClick={() => { bakeFromAnalysis(tr, src); pruneKfSelection(); close(); }}>{src}</Chip>)}
      </Row>
      <div className="kfm-sep" />
      <Item icon="✦" name={drawn ? `Generate into ${drawn.name}…` : 'Generate…'} fg="#ff4d8f" off={!A}
        title={drawn
          ? `opens the GENERATOR on this lane, set to CUSTOM over ${drawn.name} (${drawnBars}${snap ? ', on its bar lines' : ', its own time'}) — the same span shown as the KEYFRAMES range`
          : 'opens the GENERATOR on this lane'}
        onClick={() => { generateInto(tr, drawn, snap); close(); }} />
      <Item icon="◷" name="Preview export…" off={!A}
        title="what the LightAct export would make of this lane — its native keys, the error, the steps, a refusal and where it is — marked on the lane, before anything is written"
        onClick={openSub(m, 'preview')} />
      <Item icon="↗" name="Make a route from this lane…" fg="#7dd8ff"
        help={`Open the route menu for KEY·${name}: an OSC, MIDI CC, MIDI NOTE or DMX route that sends this lane's value live as the song plays, at its automatic address, for this song only — it flashes in ROUTING, and the menu names the routes that already read the lane.`}
        onClick={() => {
          // the route menu where this dialog stood (it opens over every panel, as this one did)
          const src = sourceForKey('kf:' + tr.id) ?? { v: 'kf:' + tr.id, name: 'KEY·' + name, color: tr.color, group: 'keyframes' };
          close();
          openRouteMenuAt(m.x, m.y, [src], 'KEYFRAMES');
        }} />
      <Item icon="✎" name="Rename…" title="Close this dialog and put the cursor in the lane's name field in the list, with the name selected to type over." onClick={() => { close(); requestAnimationFrame(() => { const el = document.querySelector<HTMLInputElement>(`[data-kf-lane="${tr.id}"] .kf-name`); el?.focus(); el?.select(); }); }} />
      <Item icon="⧉" name="Duplicate lane" title="Put a copy of this lane right under it — keys, eases, colour and height, but not its OSC address — and select it. One undo step." onClick={() => { const copy = duplicateLane(tr); if (copy) { useApp.getState().setKfSel(copy.id); kfRevealTrack(copy.id); } close(); }} />
      <Item icon="▲" name={vector ? `Move ${own!.group.label} up` : 'Move up'} off={!canUp}
        title={!canUp ? (E.kfGroups.length ? 'Already the first in its group — MOVE TO GROUP takes it elsewhere.' : 'Already at the top of the list.') : vector ? `Move the whole ${own!.group.label} parameter one place up the list — its lanes move together. One undo step.` : 'Move this lane one place up the list. One undo step.'}
        onClick={() => { moveTrack(tr.id, -1); close(); }} />
      <Item icon="▼" name={vector ? `Move ${own!.group.label} down` : 'Move down'} off={!canDown}
        title={!canDown ? (E.kfGroups.length ? 'Already the last in its group — MOVE TO GROUP takes it elsewhere.' : 'Already at the bottom of the list.') : vector ? `Move the whole ${own!.group.label} parameter one place down the list — its lanes move together. One undo step.` : 'Move this lane one place down the list. One undo step.'}
        onClick={() => { moveTrack(tr.id, 1); close(); }} />
      <MoveToGroupRow laneIds={[tr.id]} what={vector ? `the whole ${own!.group.label} parameter` : name} close={close} />
      <Item icon="⌫" name={`Clear ${plural(n, 'key')}`} fg="#f36f7c" off={!n}
        title={n ? 'Remove every key from this lane — the whole song, not just the view — in one undo step. The lane itself stays.' : 'This lane has no keys to clear.'}
        onClick={() => { clearKeys(tr); pruneKfSelection(); close(); }} />
      <Item icon="✕" name="Delete lane" fg="#f36f7c" off={!del.allowed} title={del.allowed ? 'Delete this lane with its keys, in one undo step. Routes that read it are named in the log and send nothing until they get a new source.' : del.reason}
        onClick={() => {
          const id = tr.id;
          const next = deleteTrack(id);
          // the first lane takes over — nobody picked it (as the footer's DEL TRACK: F from another panel keys only a pick)
          if (next !== id) useApp.getState().setKfSelAuto(next);
          if (!E.kfTracks.some((t) => t.id === id)) warnRoutesLosingSource(['kf:' + id]);
          pruneKfSelection();
          close();
        }} />
    </>
  );
}

/**
 * A LOCKED lane's dialog [0.49.0]: what it is, UNLOCK one click away, and what does not edit it — EXPAND, select a range
 * there, PREVIEW EXPORT, a route made from it.
 */
function LockedLaneBody({ m, tr, close }: { m: KfMenuState; tr: KfTrack; close: () => void }) {
  const solo = E.kfSolo === tr.id;
  const name = tr.name.trim() || `Track ${E.kfTracks.indexOf(tr) + 1}`;
  const drawn = m.beat != null ? sectionAtBeat(m.beat, useApp.getState().kfSnap) : null;
  return (
    <>
      <div className="cap" style={{ color: tr.color }}>{`${name} · ${plural(tr.keys.length, 'key')} · LOCKED`.toUpperCase()}</div>
      <LockedNote laneId={tr.id} close={close} />
      <Item icon={solo ? '⤡' : '⤢'} name={solo ? 'Show every lane again' : 'Show only this lane (EXPAND)'} help={solo ? 'Bring every lane back (Esc does the same).' : `Show ${name} alone at the full height of KEYFRAMES — view only, its keys stay locked.`}
        onClick={() => { expandLane(solo ? null : tr.id); close(); }} />
      {drawn && <Item icon="▭" name={`Select range: ${drawn.name}`} help="The section under the click becomes the KEYFRAMES range across the lanes — a LOCKED lane is left out of whatever the range writes (the LOG says so)."
        onClick={() => { selectSectionRange(drawn); close(); }} />}
      <Item icon="◷" name="Preview export…" off={!E.A} help="What the LightAct export would make of this lane, marked on it — nothing is written." onClick={openSub(m, 'preview')} />
      <Item icon="↗" name="Make a route from this lane…" fg="#7dd8ff"
        help={`Open the route menu for KEY·${name}: a route only reads the lane, so a LOCKED lane can still be routed.`}
        onClick={() => {
          const src = sourceForKey('kf:' + tr.id) ?? { v: 'kf:' + tr.id, name: 'KEY·' + name, color: tr.color, group: 'keyframes' };
          close();
          openRouteMenuAt(m.x, m.y, [src], 'KEYFRAMES');
        }} />
    </>
  );
}

/**
 * LANE › 'Generate into <section>…': the GENERATOR opened on `tr`, set to CUSTOM over the section as KEYFRAMES draws it
 * (anchors.sectionSpans — on its bar lines with SNAP, its own time on the 1/1000 grid without), and the same span shown
 * as the KEYFRAMES range (which lets go of the selected keys). APPLY writes the CUSTOM span, whatever happens to the
 * range after: a key clicked lets go of the range and can no longer widen what APPLY writes. With no section there (the
 * pickup, no song), the GENERATOR just opens on the lane.
 */
function generateInto(tr: KfTrack, s: SectionSpan | null, snap: boolean): void {
  useApp.getState().setKfSel(tr.id);
  if (s) {
    const { from, to } = s;
    updateGenerator({ rangeMode: 'custom', custom: { from, to } });
    const shown = setKfRange({ from, to, label: s.name, source: 'section' });
    // (the span in the TIME format, the exact beats beside it outside BEATS: the GENERATOR's range is in beats)
    const fmt = fmtNow();
    const bars = rangeLabelOf({ from, to, label: '' });
    log('info', 'generator', `range set to CUSTOM ${timeSpan(from, to, fmt)}${fmt === 'beats' ? '' : ` [beats ${from}–${to}]`} (${s.name}, ${bars} — ${snap ? 'on the bar' : 'its own time'})${shown ? ' — shown as the KEYFRAMES range' : ''}`);
  }
  openPanelBeside('generator');
}

// ---------- a vector parameter's header ----------

/** (the group type through findGroup: the dialog's imports stay as they are) */
type ColourGroup = NonNullable<ReturnType<typeof findGroup>>;
type ColourSemantics = NonNullable<ColourGroup['colorSemantics']>;
const COLOUR_SPACES: [string, string, string][] = [['sRGB', 'sRGB', 'the four values are sRGB-encoded, as a colour picker gives them'], ['linear', 'LINEAR', 'the four values are linear light']];
const COLOUR_ALPHAS: [ColourSemantics['alpha'], string, string][] = [['straight', 'STRAIGHT', 'the colour channels are the colour itself; alpha is applied on top'], ['premultiplied', 'PREMULTIPLIED', 'the colour channels are already multiplied by alpha']];
const COUNT = ['none', 'one', 'two', 'three', 'four'];

/**
 * COLOUR [0.23.1]: what a colour parameter's four values mean — its colour space and how its alpha is carried. The
 * LightAct export refuses a colour until both are stated, and this is where they are stated. The channel order is
 * not a choice: the channels are the parameter's lanes, in their order. Nothing is assumed: a half picked while
 * the other is unstated waits here, lit, and the pair is written as one edit (one ⌘Z) once both are said; after
 * that each chip is one edit, and a chip that is already on changes nothing.
 */
function ColourRow({ g }: { g: ColourGroup }) {
  const [half, setHalf] = useState<Partial<ColourSemantics>>({});
  const now = g.colorSemantics;
  const space = now?.space ?? half.space;
  const alpha = now?.alpha ?? half.alpha;
  const pick = (patch: Partial<ColourSemantics>) => {
    const next = { space, alpha, ...patch };
    if (!next.space || !next.alpha) { setHalf(next); return; }
    if (now && now.space === next.space && now.alpha === next.alpha) return;
    patchGroup(g.id, { colorSemantics: { space: next.space, alpha: next.alpha } });
    setHalf({});
    log('info', 'keyframes', `${g.label || 'colour'}: ${next.space === 'linear' ? 'linear' : next.space} · ${next.alpha} alpha — the LightAct export takes it`);
  };
  const channels = g.components.map((c, i) => c.label.trim() || String(i + 1)).join(' ');
  const cap = now ? `COLOUR · ${now.space === 'linear' ? 'LINEAR' : now.space} · ${now.alpha.toUpperCase()} ALPHA`
    : `COLOUR · NOT STATED — THE LIGHTACT BRIDGE WAITS FOR ${space ? 'ITS ALPHA' : alpha ? 'ITS SPACE' : 'IT'}`;
  return (
    <div className="kfm-row">
      <div className="kfm-rcap">{cap}</div>
      <div className="kfm-chips">
        <span className="kfm-lbl">SPACE</span>
        {COLOUR_SPACES.map(([v, label, title]) => <Chip key={v} on={space === v} title={title} onClick={() => pick({ space: v })}>{label}</Chip>)}
      </div>
      <div className="kfm-chips">
        <span className="kfm-lbl">ALPHA</span>
        {COLOUR_ALPHAS.map(([v, label, title]) => <Chip key={v} on={alpha === v} title={title} onClick={() => pick({ alpha: v })}>{label}</Chip>)}
      </div>
      <div className="kfm-rnote">{`channels: ${channels} — the order of the ${COUNT[g.components.length] ?? g.components.length} lanes`}</div>
    </div>
  );
}

function ParameterBody({ m, groupId, close }: { m: KfMenuState; groupId: string; close: () => void }) {
  const g = findGroup(groupId)!;
  const A = E.A;
  const lanes = g.components.map((c) => E.kfTracks.find((t) => t.id === c.scalarTrackId)).filter((t): t is KfTrack => !!t);
  const keys = lanes.flatMap((t) => t.keys);
  // a parameter in a LOCKED KEYFRAMES group [0.49.0]: what it is, UNLOCK, and what does not edit it
  if (lanes.some((t) => laneLocked(t.id))) return (
    <>
      <div className="cap" style={{ color: '#7dd8ff' }}>{`${g.label || 'parameter'} · ${g.kind} · ${plural(keys.length, 'key')} · LOCKED`.toUpperCase()}</div>
      <LockedNote laneId={lanes[0].id} close={close} />
      <Item icon="◷" name="Preview export…" off={!A} help="What the LightAct export would make of every component, marked on the lanes — nothing is written." onClick={openSub(m, 'preview')} />
    </>
  );
  const when = () => (m.beat != null && A ? beatToSeconds(A, m.beat) : now());   // the playhead when clicked, not when the dialog opened
  const openThenSelect = (ks: KfPoint[]) => { if (g.collapsed) patchGroup(g.id, { collapsed: false }, false); if (E.kfSolo) expandLane(null); selectKeys(ks); };
  return (
    <>
      <div className="cap" style={{ color: '#7dd8ff' }}>{`${g.label || 'parameter'} · ${g.kind} · ${plural(lanes.length, 'lane')} · ${plural(keys.length, 'key')}`.toUpperCase()}</div>
      {/* a clicked beat snaps to the full GRID (as a double-click there), the playhead to the insert grid (as F) */}
      <Item icon="◆" name={m.beat != null ? `Key every component here (${at(snapKeyBeat(m.beat, useApp.getState().kfSnap))})` : 'Key every component at the playhead'} off={!A}
        title="a key on every component, each at its own value there — keys elsewhere are untouched"
        onClick={() => { const made = keyAllComponents(g.id, when(), useApp.getState().kfSnap, m.beat != null ? kfGridDiv() : undefined); if (made.length) openThenSelect(made); close(); }} />
      <Item icon="▭" name={`Select all ${plural(keys.length, 'key')}${g.collapsed ? ' (opens it)' : ''}`} off={!keys.length}
        title={keys.length ? "Select every key on the parameter's lanes — opening it when collapsed, and showing every lane — in place of the current selection." : 'The parameter has no keys yet.'}
        onClick={() => { openThenSelect(keys); close(); }} />
      <Item icon="⛓" name={g.linkKeyEdits ? 'LINK is on — dragging a key in time takes the other components along · turn off' : 'LINK: dragging a key in time takes the other components along'} fg={g.linkKeyEdits ? '#ffc94d' : undefined}
        title={g.linkKeyEdits ? "Turn LINK off: each component's keys move in time on their own." : "Turn LINK on: moving a key in time takes the other components' keys at that beat along — their values stay."}
        onClick={() => { patchGroup(g.id, { linkKeyEdits: !g.linkKeyEdits }); close(); }} />
      <Item icon={g.collapsed ? '▾' : '▸'} name={g.collapsed ? 'Open — edit its lanes' : 'Collapse — its lanes overlaid in one row'}
        title={g.collapsed ? 'Open the parameter so each of its lanes gets its own row to edit.' : 'Fold the parameter into one row with its lanes drawn over each other. Its keys are not changed.'}
        onClick={() => { patchGroup(g.id, { collapsed: !g.collapsed }, false); pruneKfSelection(); close(); }} />
      {/* the COLOR STRIP [0.65.0], as the switch on its header */}
      {canStrip(g) && <Item icon="▬" name={hasStrip(g) ? 'Color strip is on — show its lanes alone' : 'Color strip — show and key it as one color'} fg={hasStrip(g) ? '#ffc94d' : undefined}
        title={hasStrip(g) ? 'Go back to the lanes alone. View only: every key stays as it is.' : 'Show the color it plays as a strip and key it with a color picker, its first three lanes read as red, green and blue. View only: no key changes.'}
        onClick={() => { const on = !hasStrip(g); setColorStrip(g.id, on); if (on && !g.components.some((c) => c.scalarTrackId === useApp.getState().kfSel)) useApp.getState().setKfSel(g.components[0].scalarTrackId); pruneKfSelection(); close(); }} />}
      {g.kind === 'color' && <ColourRow key={g.id} g={g} />}
      <div className="kfm-sep" />
      {/* CHASE across the components: component 1 the source, each other one a step later (KfMovesBody, a parameter source) */}
      {lanes.length > 1 && <Item icon="≋" name="Chase across its components…" off={!A}
        title={`${lanes[0].name.trim() || 'component 1'}'s keys played on the other ${plural(lanes.length - 1, 'component')}, each a step later — over the KEYFRAMES range when there is one — one undo step`}
        onClick={openSub(m, 'chase')} />}
      <Item icon="◷" name="Preview export…" off={!A || !lanes.length}
        title={`what the LightAct export would make of every component (${plural(lanes.length, 'lane')}) — native keys, the error, a refusal and where it is — before anything is written`}
        onClick={openSub(m, 'preview')} />
      <MoveToGroupRow laneIds={lanes.map((t) => t.id)} what={`the whole ${g.label || 'parameter'}`} close={close} />
      <div className="kfm-sep" />
      <Item icon="⤫" name="Ungroup the parameter (its lanes stay, with everything on them)" title="Remove the parameter's header; its lanes stay with their keys, names and routes. Notch bindings live on the components and go with the group — one undo step." onClick={() => { ungroup(g.id); close(); }} />
      <Item icon="✕" name={`Delete ${g.label || 'the parameter'} with its ${plural(lanes.length, 'lane')}`} fg="#f36f7c"
        title="Delete the parameter and its lanes with their keys, in one undo step. Routes that read them are named in the log and send nothing until they get a new source."
        onClick={() => {
          const ids = g.components.map((c) => c.scalarTrackId);
          deleteParameter(g.id);
          warnRoutesLosingSource(ids.filter((id) => !E.kfTracks.some((t) => t.id === id)).map((id) => 'kf:' + id));
          useApp.getState().setKfSelAuto(E.kfTracks[0]?.id ?? null);   // the first lane takes over — nobody picked it
          pruneKfSelection();
          close();
        }} />
    </>
  );
}

/**
 * Open a KEYFRAMES companion (the GENERATOR for the lane just picked, CURVE LAB to drag shapes
 * from). A docked one stays where it is; one that has to float is put beside KEYFRAMES — not over
 * the lanes it is going to work on.
 */
export function openPanelBeside(key: 'generator' | 'curves'): void {
  const app = useApp.getState();
  const { w, h } = wsSize();
  const wasOpen = !!app.dock.floats[key] || !!document.querySelector(`[data-panel-key="${key}"]`);
  app.addPanel(key, w, h);
  const f = useApp.getState().dock.floats[key];
  if (!f) return;
  app.focusFloat(key);
  if (wasOpen) return;
  const kf = document.querySelector('[data-panel-key="keyframes"]')?.getBoundingClientRect();
  if (!kf) return;
  const left = wsX(kf.left), right = wsX(kf.right), top = wsY(kf.top), bottom = wsY(kf.bottom);
  // beside it when there is room, else above or below it, else where it opened
  const x = w - right >= f.w + 8 ? right + 8 : left >= f.w + 8 ? left - f.w - 8 : null;
  if (x != null) { app.moveFloat(key, x, Math.max(0, Math.min(h - f.h, top))); return; }
  const y = top >= f.h + 8 ? top - f.h - 8 : h - bottom >= f.h + 8 ? bottom + 8 : null;
  if (y != null) { app.moveFloat(key, Math.max(0, Math.min(w - f.w, left)), y); return; }
  // no room at its size anywhere around: shorter, in the band above KEYFRAMES (over the timeline), still clear of the lanes
  if (top - 8 >= FLOAT_MIN_H) { app.resizeFloat(key, f.w, top - 8); app.moveFloat(key, Math.max(0, Math.min(w - f.w, left)), 0); }
}

/**
 * QUANTIZE onto the GRID division — SNAP on or off, as SIGNAL NOTES' quantize: it is asked for by name — saying when
 * keys were merged away (a key that lands on another is deleted — never silently).
 */
function quantizeLogged(keys: KfPoint[]): number {
  const div = kfGridDiv();
  const label = gridNow().label;
  const limit = E.A ? totalBeats() : Infinity;
  const r = quantizeKeys(E.kfTracks, keys, (b) => snapToGrid(E.A, b, div, limit));
  if (r.merged) log('warn', 'keyframes', `quantised to ${label} · ${plural(r.merged, 'key')} merged away (landed on a key already there)`);
  else if (r.moved) log('info', 'keyframes', `quantised to ${label} · ${plural(r.moved, 'key')} moved`);
  return r.moved + r.merged;
}

/** kfEdit's cut units — what distributeKeys moves whole: runs of keys within CUT_UNIT_BEATS of the run's first key. */
function cutUnitsOf(keys: readonly KfPoint[]): KfPoint[][] {
  const units: KfPoint[][] = [];
  for (const k of keys) {
    const u = units[units.length - 1];
    if (u && k[0] - u[0][0] < CUT_UNIT_BEATS) u.push(k); else units.push([k]);
  }
  return units;
}

/**
 * SPREAD: even spacing lane by lane; LINKed components' keys move with their partner by the same amount — by the one
 * LINK rule (linkedKeys), read against what distributeKeys really moves: every key of a cut unit a selected key is in
 * (a marquee that caught one key of a cut moves the cut whole — so the component's key at the beat of the one it did
 * not catch comes too). Each component key is tied to the moving key it comes with — the one nearest its beat when
 * several bring it — found before anything moves, and goes by that key's move onto the 1e-3 grid. Every key is placed
 * first and each lane sorted once after (as setKeyBeatLinked): moving a component's stacked cut key by key, the lane
 * sorted between the two moves, reversed the cut. A component whose keys would land past, or onto, a key of its own
 * (distributeKeys' rule, kfEdit.keepsOrder — onto its cut would stack three on a beat) is left as it was and named.
 */
function spreadWithLink(keys: KfPoint[], limit: number): number {
  const moving = new Set<KfPoint>();
  const movers: { tr: KfTrack; key: KfPoint }[] = [];
  for (const { tr, keys: mine } of keysByTrack(E.kfTracks, keys)) {
    const sel = new Set(mine);
    for (const u of cutUnitsOf(tr.keys)) if (u.some((k) => sel.has(k))) for (const k of u) { moving.add(k); movers.push({ tr, key: k }); }
  }
  const tied = new Map<KfPoint, { tr: KfTrack; by: KfPoint }>();
  for (const { tr, key } of movers) {
    for (const l of linkedKeys(tr.id, key, moving)) {
      const was = tied.get(l.key);
      if (!was || Math.abs(l.key[0] - key[0]) < Math.abs(l.key[0] - was.by[0])) tied.set(l.key, { tr: l.tr, by: key });
    }
  }
  const moves = new Map<KfPoint, number>();
  const r = distributeKeys(E.kfTracks, keys, moves);
  // where each tied key lands, lane by lane — a lane whose keys would land past, or onto, one of its own stays whole
  const to = new Map<KfTrack, Map<KfPoint, number>>();
  for (const [k, { tr, by }] of tied) {
    const d = moves.get(by);
    if (!d) continue;                                                 // its key stayed (an end of the span, a lane left as it was)
    if (!to.has(tr)) to.set(tr, new Map());
    to.get(tr)!.set(k, Math.round(Math.max(0, Math.min(limit, k[0] + d)) * 1000) / 1000);
  }
  const left: KfTrack[] = [];
  for (const [t, lands] of to) {
    if (!keepsOrder(t, lands)) { left.push(t); continue; }
    for (const [k, b] of lands) k[0] = b;
    t.keys.sort((x, y) => x[0] - y[0]);
  }
  if (r.blocked) log('warn', 'keyframes', `SPREAD left ${plural(r.blocked, 'lane')} as ${r.blocked === 1 ? 'it was' : 'they were'}: even spacing would carry a key past, or onto, one that is not selected`);
  if (left.length) log('warn', 'keyframes', `SPREAD left ${left.map((t) => t.name.trim() || 'a component').join(', ')} as ${left.length === 1 ? 'it was' : 'they were'}: the LINKed keys would land past, or onto, a key of ${left.length === 1 ? 'its' : 'their'} own (LINK not applied to ${left.length === 1 ? 'it' : 'them'})`);
  if (r.moved) log('info', 'keyframes', `spaced evenly · ${plural(r.moved, 'key')} moved`);
  return r.moved;
}
