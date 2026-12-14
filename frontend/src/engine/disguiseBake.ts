/**
 * DISGUISE BRIDGE › BAKE [0.50.0] — a KEYFRAMES lane as Designer's own keys, proven before they are written.
 *
 * The lane comes from the LightAct baker's analytic model (lightactBake.buildLaneModel: pieces in song seconds — held
 * values, eased cubics split at keys, tempo changes and mood kinks, and a short window before every jump), and every
 * piece becomes Designer keys (disguiseEval.ts says how Designer plays them):
 *
 *   a held value   one SELECT key — exact
 *   a jump         a SELECT key holds the old value and the next key lands ON the lane's own jump time — a Designer
 *                  step is a true step, so the jump is exact in time; what is held for the window (≥ 1/1024 beat, the
 *                  closest two keys may sit) is the lane's value where the window starts
 *   linear         one LINEAR key — exact
 *   smooth         one CUBIC key where Designer's own curve is that very smoothstep (both its keys flat: an extremum, a
 *                  plateau or an end) — Designer's timeline then shows the keys a person would have set
 *   anything else  LINEAR keys, subdivided until the exact chord error (lightactBake.chordError) is inside the target
 *
 * A cubic key whose Designer curve misses the lane (its neighbours give it a slope) is replaced by linear keys, and the
 * neighbours re-judged, until none does. Then the whole field is audited against playback (evaluateScalar, moods and
 * all) at every key, inside every segment and on a dense grid: the target is 1e-4 of the binding's range, as in the
 * LightAct export; a segment shorter than two key spacings that cannot meet it is counted (`timed`), never hidden.
 *
 * Time: Designer keys are TRACK BEATS. `startBeat` is where the song's 0 s sits on the track; `bpm` the track's tempo
 * (Designer tracks have one). Value: the lane's 0…1 onto the binding's lo…hi (lo may be above hi: the field runs
 * backwards), clamped by the field's own range when it has one — what Designer itself does.
 *
 * Pure: no store, no DOM, no engine globals.
 */
import { BakeError, buildLaneModel, chordError, evalPiece, verifyLaneModel, type LaneModel, type LanePiece } from './lightactBake';
import { evaluateScalarSorted, type EvalMood, type EvalTiming, type EvalTrack } from './parameterEvaluation';
import { D3_CUBIC, D3_LINEAR, D3_SELECT, D3_T_EPSILON, d3Eval, f32, type D3Interp, type D3Key } from './disguiseEval';

export const DISGUISE_BAKER_VERSION = 'strukture.disguise-bake.1';
/** the continuous bound, as a share of the binding's range (the LightAct export's) */
export const DISGUISE_TARGET = 1e-4;

export interface DisguiseTrackTime {
  /** the Designer track's tempo (one per track) */
  bpm: number;
  /** the track beat the song's 0 s sits on */
  startBeat: number;
}

export interface DisguiseValueTarget extends DisguiseTrackTime {
  /** the lane's 0 and 1 in field units */
  lo: number;
  hi: number;
  /** the field's own range (Designer clamps to it), when known */
  range?: readonly [number, number] | null;
  /** song seconds baked: 0 … durationSec */
  durationSec: number;
  /** false: report a missed target in worstError instead of throwing (diagnostics) */
  strict?: boolean;
}

export interface DisguiseBakedValue {
  keys: D3Key[];
  /** keys Designer draws as its own cubic (the rest select / linear) */
  cubicKeys: number;
  /** worst |field − lane| over the audit, as a share of |hi − lo| */
  worstError: number;
  /** song seconds where it is */
  worstAt: number;
  /** segments shorter than two key spacings whose error is over the target (a move faster than Designer's keys can follow) */
  timed: number;
  /** jumps, and the longest hold before one (ms) */
  jumps: number;
  holdMs: number;
  /** jumps that went out with the one after them (closer than a hold) */
  mergedJumps: number;
  sourceKeys: number;
  samples: number;
}

/** Seconds per beat of a Designer track. */
const spb = (bpm: number) => 60 / bpm;
/** The closest two Designer keys may sit, in song seconds. */
export const minKeySeconds = (bpm: number) => D3_T_EPSILON * spb(bpm);
/** Song seconds → track beat. */
export const songToBeat = (t: DisguiseTrackTime, sec: number) => t.startBeat + sec / spb(t.bpm);
/** Track beat → song seconds. */
export const beatToSong = (t: DisguiseTrackTime, beat: number) => (beat - t.startBeat) * spb(t.bpm);

/** The hold before a jump: two key spacings (never under a millisecond). */
export const holdSeconds = (bpm: number) => Math.max(0.001, 2 * minKeySeconds(bpm));

interface Proto {
  t: number;
  v: number;
  mode: D3Interp;
  /** the piece the segment from this key belongs to (its curve is the lane there) */
  piece: number;
}

function checkTarget(name: string, id: string, o: DisguiseValueTarget | DisguiseTrackTime & { durationSec: number }): void {
  if (!(o.bpm > 0) || !Number.isFinite(o.bpm)) throw new BakeError('INVALID_REQUEST', `${name}: the Designer track has no usable BPM (${o.bpm})`, id);
  if (!Number.isFinite(o.startBeat)) throw new BakeError('INVALID_REQUEST', `${name}: START AT is not a number`, id);
  if (!(o.durationSec > 0)) throw new BakeError('INVALID_REQUEST', `${name}: the song has no length to bake`, id);
}

/** Linear keys along one piece from tL to tR (tL included, tR not), each chord within `tol` (lane units) of the lane. */
function polyline(model: LaneModel, p: LanePiece, tL: number, tR: number, tol: number, minDt: number, out: number[]): void {
  const stack: [number, number][] = [[tL, tR]];
  const accepted: number[] = [];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const ya = evalPiece(p, a), yb = evalPiece(p, b);
    if (b - a < 2 * minDt || chordError(model, a, ya, b, yb) <= tol) { accepted.push(a); continue; }
    const m = (a + b) / 2;
    stack.push([m, b], [a, m]);
  }
  accepted.sort((x, y) => x - y);
  for (const t of accepted) out.push(t);
}

/** Is the cubic segment from key i a match for the lane over its span? (Designer's tangents decide.) */
function cubicFits(keys: readonly D3Key[], i: number, laneAt: (beat: number) => number, tolField: number): boolean {
  const t0 = keys[i][0], t1 = keys[i + 1][0];
  for (let k = 1; k < 16; k++) {
    const b = t0 + ((t1 - t0) * k) / 16;
    if (Math.abs(d3Eval(keys, b) - laneAt(b)) > tolField) return false;
  }
  return true;
}

/**
 * One lane, one Designer number field. Throws a BakeError for a lane this baker cannot certify (keys out of order or
 * outside 0…1, a model that differs from playback).
 */
export function bakeDisguiseValue(tr: EvalTrack, timing: EvalTiming, moods: readonly EvalMood[], constant: number | undefined, o: DisguiseValueTarget): DisguiseBakedValue {
  const name = tr.name.trim() || tr.id;
  checkTarget(name, tr.id, o);
  const D = o.durationSec;
  const minDt = minKeySeconds(o.bpm);
  const hold = holdSeconds(o.bpm);
  const model = buildLaneModel(tr, timing, moods, D, constant, hold);
  verifyLaneModel(model, tr, timing, moods, constant);
  const span = o.hi - o.lo;
  const toField = (v: number) => o.lo + span * v;
  const scale = Math.abs(span) > 0 ? Math.abs(span) : 1;
  const tolLane = DISGUISE_TARGET * 0.5;
  const tolField = DISGUISE_TARGET * scale * 0.5;
  const pieces = model.pieces;

  // ---- 1. the pieces as keys, in song seconds ----
  const protos: Proto[] = [];
  let jumpAt: number | null = null;
  const holds: { t0: number; at: number }[] = [];
  for (let pi = 0; pi < pieces.length; pi++) {
    const p = pieces[pi];
    // after a jump's hold window, the next key lands on the jump itself
    const start = jumpAt !== null ? jumpAt : p.t0;
    jumpAt = null;
    if (p.kind === 'const') { protos.push({ t: start, v: p.value, mode: D3_SELECT, piece: pi }); continue; }
    if (p.kind === 'ramp') {
      protos.push({ t: p.t0, v: p.v0, mode: D3_SELECT, piece: pi });
      holds.push({ t0: p.t0, at: p.at });
      jumpAt = p.at;
      continue;
    }
    const v0 = evalPiece(p, Math.max(p.t0, start));
    if (p.mode === 'linear') { protos.push({ t: start, v: v0, mode: D3_LINEAR, piece: pi }); continue; }
    if (p.mode === 'smooth') { protos.push({ t: start, v: v0, mode: D3_CUBIC, piece: pi }); continue; }
    const ts: number[] = [];
    polyline(model, p, Math.max(p.t0, start), p.t1, tolLane, minDt, ts);
    ts[0] = start;
    for (const t of ts) protos.push({ t, v: evalPiece(p, Math.max(p.t0, t)), mode: D3_LINEAR, piece: pi });
  }
  const lastPiece = pieces[pieces.length - 1];
  protos.push({ t: jumpAt ?? D, v: evalPiece(lastPiece, D), mode: D3_SELECT, piece: pieces.length - 1 });

  // ---- 2. never two keys closer than Designer allows. At the song's very start the later key wins (Designer holds the
  // first key's value before it: the lane begins on its later value). Anywhere else a key that comes too soon moves on
  // to one spacing after the key before it and takes the lane's value there — the chords on either side stay as they
  // were cut, and what the lane did in between (a move faster than Designer's keys can follow) is left to the time
  // bound and counted ----
  const spaced: Proto[] = [];
  let beginsAt = 6 * model.guard;
  const slivers: [number, number][] = [];
  for (const k0 of protos) {
    let k = k0;
    const prev = spaced[spaced.length - 1];
    if (prev && k.t - prev.t < minDt) {
      if (spaced.length === 1) {
        if (f32(toField(prev.v)) !== f32(toField(k.v))) beginsAt = Math.max(beginsAt, k.t);
        spaced[0] = k;
        continue;
      }
      const p = pieces[k.piece];
      const t = prev.t + minDt;
      k = { ...k, t, v: evalPiece(p, Math.min(p.t1, Math.max(p.t0, t))) };
      slivers.push([prev.t, t]);
    }
    spaced.push(k);
  }
  // equal neighbours held: one key is enough (a select key followed by the same value — the song's end too: Designer
  // holds the last key's value after it)
  const lean: Proto[] = [];
  for (const k of spaced) {
    const prev = lean[lean.length - 1];
    if (prev && prev.mode === D3_SELECT && k.mode === D3_SELECT && f32(toField(prev.v)) === f32(toField(k.v))) continue;
    lean.push(k);
  }

  // ---- 3. into Designer's units ----
  const time: DisguiseTrackTime = { bpm: o.bpm, startBeat: o.startBeat };
  let keys: D3Key[] = lean.map((k) => [songToBeat(time, k.t), f32(toField(k.v)), k.mode]);
  let pieceOf = lean.map((k) => k.piece);
  const laneAtSec = (sec: number) => toField(evaluateScalarSorted(tr, timing, moods, Math.min(D, Math.max(0, sec)), constant));
  const laneAt = (beat: number) => laneAtSec(beatToSong(time, beat));

  // ---- 4. a cubic key whose Designer curve misses the lane becomes linear keys (neighbours re-judged) ----
  for (let guard = 0; guard < keys.length + 8; guard++) {
    let changed = false;
    for (let i = 0; i + 1 < keys.length; i++) {
      if (keys[i][2] !== D3_CUBIC || cubicFits(keys, i, laneAt, tolField)) continue;
      const p = pieces[pieceOf[i]];
      const tL = beatToSong(time, keys[i][0]), tR = beatToSong(time, keys[i + 1][0]);
      const ts: number[] = [];
      polyline(model, p, Math.max(p.t0, tL), Math.min(p.t1, tR), tolLane, minDt, ts);
      const inner = ts.filter((t) => t - tL >= minDt && tR - t >= minDt);
      const add: D3Key[] = inner.map((t) => [songToBeat(time, t), f32(toField(evalPiece(p, t))), D3_LINEAR]);
      keys = [...keys.slice(0, i), [keys[i][0], keys[i][1], D3_LINEAR], ...add, ...keys.slice(i + 1)];
      pieceOf = [...pieceOf.slice(0, i + 1), ...add.map(() => pieceOf[i]), ...pieceOf.slice(i + 1)];
      changed = true;
    }
    if (!changed) break;
  }

  // ---- 5. the audit: the field Designer will play against the lane playback plays ----
  const inHold = (sec: number) => holds.some((h) => sec >= h.t0 - 1e-9 && sec < h.at + 1e-6);
  const range = o.range ?? null;
  const clampF = (v: number) => (range ? Math.min(range[1], Math.max(range[0], v)) : v);
  let worst = 0, worstAt = 0, samples = 0, timed = 0;
  const judge = (sec: number, seg?: number) => {
    if (sec < 0 || sec > D || sec <= beginsAt + 1e-9 || inHold(sec)) return;
    if (slivers.some(([a, b]) => sec > a - minDt && sec < b + minDt)) { timed++; return; }
    const b = songToBeat(time, sec);
    const err = Math.abs(d3Eval(keys, b, range) - clampF(laneAtSec(sec))) / scale;
    samples++;
    if (err > DISGUISE_TARGET && seg !== undefined && beatToSong(time, keys[seg + 1][0]) - beatToSong(time, keys[seg][0]) < 2 * minDt + 1e-12) { timed++; return; }
    if (err > worst || Number.isNaN(err)) { worst = Number.isNaN(err) ? Infinity : err; worstAt = sec; }
  };
  for (let i = 0; i < keys.length; i++) {
    const s0 = beatToSong(time, keys[i][0]);
    judge(s0 + 1e-7, i + 1 < keys.length ? i : undefined);
    if (i + 1 < keys.length) {
      const s1 = beatToSong(time, keys[i + 1][0]);
      for (const f of [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875]) judge(s0 + (s1 - s0) * f, i);
    }
  }
  const grid = Math.min(20000, Math.max(2000, Math.ceil(D * 50)));
  for (let g = 0; g <= grid; g++) {
    const sec = (D * g) / grid;
    const b = songToBeat(time, sec);
    let seg = 0, lo = 0, hi = keys.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (keys[mid][0] <= b) lo = mid; else hi = mid - 1; }
    seg = Math.min(lo, keys.length - 2);
    judge(sec, seg >= 0 ? seg : undefined);
  }
  if (!(worst <= DISGUISE_TARGET) && o.strict !== false) {
    throw new BakeError('FIDELITY_LIMIT', `${name}: Designer's keys would differ from the lane by ${(worst * 100).toPrecision(2)} % of the range at ${worstAt.toFixed(3)} s — please report this lane`, tr.id, worstAt);
  }
  return {
    keys, cubicKeys: keys.filter((k, i) => k[2] === D3_CUBIC && i + 1 < keys.length).length,
    worstError: worst, worstAt, timed,
    jumps: holds.length, holdMs: holds.reduce((m, h) => Math.max(m, (h.at - h.t0) * 1000), 0), mergedJumps: model.mergedJumps,
    sourceKeys: model.sourceKeys, samples,
  };
}

// ---------- CHOICE: a lane picks one of N options ----------

export interface DisguiseChoiceTarget extends DisguiseTrackTime {
  /** how many options the lane chooses between (0…1 cut into this many equal bands) */
  count: number;
  durationSec: number;
}
export interface DisguiseChoiceSwitch { beat: number; seconds: number; band: number }
export interface DisguiseBakedChoice { switches: DisguiseChoiceSwitch[]; sourceKeys: number }

/** The band a lane value is in (LightAct's choiceBand: 0…1 in `count` equal parts). */
export function disguiseBand(value: number, count: number): number {
  return Math.min(count - 1, Math.max(0, Math.floor(Math.max(0, Math.min(1, value)) * count)));
}

/**
 * Every band change of a lane's model, in time order, the band at 0 s first — exact: a step switches AT the step (its
 * `at`), an eased piece where it crosses a band edge (to a nanosecond). Nothing merged: a bridge merges switches its
 * program cannot tell apart (TOUCHDESIGNER BRIDGE reuses this).
 */
export function choiceSwitches(model: LaneModel, count: number): { seconds: number; band: number }[] {
  const raw: { seconds: number; band: number }[] = [];
  const at = (seconds: number, band: number) => { if (!raw.length || raw[raw.length - 1].band !== band) raw.push({ seconds: Math.max(0, seconds), band }); };
  for (const p of model.pieces) {
    if (p.kind === 'const') { at(p.t0, disguiseBand(p.value, count)); continue; }
    if (p.kind === 'ramp') { at(p.t0, disguiseBand(p.v0, count)); at(p.at, disguiseBand(p.v1, count)); continue; }
    const v0 = evalPiece(p, p.t0), v1 = evalPiece(p, p.t1);
    at(p.t0, disguiseBand(v0, count));
    const rising = v1 > v0;
    const edges: number[] = [];
    for (let k = 1; k < count; k++) { const e = k / count; if (e > Math.min(v0, v1) && e <= Math.max(v0, v1)) edges.push(e); }
    edges.sort((a, b) => (rising ? a - b : b - a));
    for (const e of edges) {
      let lo = p.t0, hi = p.t1;
      for (let i = 0; i < 80 && hi - lo > 1e-9; i++) { const mid = (lo + hi) / 2; if ((evalPiece(p, mid) >= e) === rising) hi = mid; else lo = mid; }
      at(hi, disguiseBand(evalPiece(p, hi), count));
    }
    at(p.t1, disguiseBand(v1, count));
  }
  return raw;
}

/**
 * When the lane changes band — exact, from the lane's model: a step switches AT the step, an eased piece where it
 * crosses a band edge. Two switches closer than Designer's key spacing are one (the later wins).
 */
export function bakeDisguiseChoice(tr: EvalTrack, timing: EvalTiming, moods: readonly EvalMood[], constant: number | undefined, o: DisguiseChoiceTarget): DisguiseBakedChoice {
  const name = tr.name.trim() || tr.id;
  checkTarget(name, tr.id, o);
  if (!(o.count >= 1)) throw new BakeError('INVALID_REQUEST', `${name}: a choice needs at least one option`, tr.id);
  const D = o.durationSec;
  const model = buildLaneModel(tr, timing, moods, D, constant, holdSeconds(o.bpm));
  verifyLaneModel(model, tr, timing, moods, constant);
  const raw = choiceSwitches(model, o.count);
  const minDt = minKeySeconds(o.bpm);
  const out: { seconds: number; band: number }[] = [];
  for (const s of raw) {
    if (s.seconds > D) continue;
    const prev = out[out.length - 1];
    if (prev && s.seconds - prev.seconds < minDt) {
      if (out.length === 1) out[0] = { seconds: prev.seconds, band: s.band };
      else out[out.length - 1] = s;
    } else out.push(s);
  }
  for (let i = out.length - 1; i > 0; i--) if (out[i].band === out[i - 1].band) out.splice(i, 1);
  const time: DisguiseTrackTime = { bpm: o.bpm, startBeat: o.startBeat };
  return { switches: out.map((s) => ({ beat: songToBeat(time, s.seconds), seconds: s.seconds, band: s.band })), sourceKeys: model.sourceKeys };
}

/** A choice of number options (an enum field) as Designer keys: select keys at the switches, the option's value on each. */
export function choiceKeys(baked: DisguiseBakedChoice, values: readonly number[]): D3Key[] {
  return baked.switches.map((s) => [s.beat, f32(values[s.band]), D3_SELECT]);
}
