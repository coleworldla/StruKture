/**
 * The color strip [0.65.0]: a second way to key a color in KEYFRAMES, on the lanes it has always been made of. A
 * parameter shown with its strip on keeps one scalar lane per channel; the strip and the picker only read and write the
 * keys of the first three (R, G, B — in the parameter's component order) together. Routes, bridges, exports, the MCP
 * tools and a saved project see the ordinary lanes and keys, and nothing here has a store of its own.
 *
 * A COLOR KEY is the R, G and B keys on one beat. Alpha (a fourth component) is keyed on its own, when its slider moves.
 */
import { rgbToHex, type Rgb } from './colorMath';
import { E, type KfPoint, type KfTrack, type ParameterGroup } from './state';
import { alphaLane, canStrip, colorLanes, createParameters, findGroup, hasStrip, LINK_BEAT_TOL, patchGroup } from './parameterGroups';
import { groupFlaggedBy, groupPath, refuseLocked } from './kfGroups';
import { bumpKeyframes, insertBeat, insertNear } from './keyframes';
import { CUT_UNIT_BEATS, keyMode, modeForNewKey, splitSegmentOneKey } from './kfEdit';
import { constantForTrack } from './parameterGroups';
import { sampleKeysSorted } from './parameterEvaluation';
import { discardLastUndo, markUnsavedSince, pushUndo, undoTop } from './notes';
import { kfTimeLog } from './kfTime';
import { usePrefs } from '@/persist/prefs';
import { log } from '@/log/log';

export { alphaLane, canStrip, colorLanes, hasStrip };
export * from './colorMath';

/** a key's value, to 1/1000 like every writer's: an 8-bit value comes back as itself */
const r3 = (v: number) => Math.round(Math.max(0, Math.min(1, v || 0)) * 1000) / 1000;

// ---------- the switch ----------

/** Show or hide a parameter's strip: view, saved with the song — no undo step, and allowed while LOCKED, as folding is. */
export function setColorStrip(groupId: string, on: boolean): void {
  const g = findGroup(groupId);
  if (!g || !canStrip(g) || hasStrip(g) === on) return;
  patchGroup(groupId, { colorStrip: on || undefined }, false);
}

/**
 * + COLOR: a new color parameter with its strip on — R, G, B (0 until keyed) and A (1), LINKed, and stated as sRGB with
 * straight alpha, which is what the picker gives. In a KEYFRAMES group when `folder` names one. One undo step; null when
 * that group is LOCKED.
 */
export function addColorParameter(folder?: string): ParameterGroup | null {
  const lockedBy = folder ? groupFlaggedBy(folder, 'locked') : undefined;
  if (lockedBy) { log('warn', 'keyframes', `add a color: refused — ${groupPath(folder)} is LOCKED${lockedBy.id === folder ? '' : ` (by ${groupPath(lockedBy.id)})`} · unlock it to edit`); return null; }
  const taken = new Set([...E.kfTracks.map((t) => t.name), ...E.paramGroups.map((g) => g.label)].map((n) => n.trim().toLowerCase()));
  const free = (label: string) => ![label, ...['R', 'G', 'B', 'A'].map((c) => `${label} ${c}`)].some((n) => taken.has(n.toLowerCase()));
  let label = 'Color';
  for (let n = 2; !free(label); n++) label = `Color ${n}`;
  return createParameters([{
    label, kind: 'color', linkKeyEdits: true, colorStrip: true, colorSemantics: { space: 'sRGB', alpha: 'straight' }, folder,
    components: ['R', 'G', 'B', 'A'].map((c) => ({ label: c, constantValue: c === 'A' ? 1 : 0 })),
  }]).created[0] ?? null;
}

// ---------- reading ----------

const valueAt = (tr: KfTrack, beat: number) => (tr.keys.length ? sampleKeysSorted(tr.keys, beat, tr.smooth) : constantForTrack(tr.id) ?? 0);

/** The color the keys play at a beat, without moods — what the strip shows. */
export function colorAt(g: ParameterGroup, beat: number): Rgb {
  return colorLanes(g).map((tr) => valueAt(tr, beat)) as Rgb;
}

export interface ColorKey {
  beat: number;
  /** 0 = the beat's first key on each lane; 1 = the second, a cut's far side */
  rank: number;
  /** the R, G and B keys on that beat; null where the channel has none there */
  keys: (KfPoint | null)[];
  /** every channel has its key there */
  full: boolean;
  /** its color: each key's value, and what the lane plays there for a channel with none */
  rgb: Rgb;
}

/** First index of `keys` at or after a beat. */
function from(keys: readonly KfPoint[], b: number): number {
  let lo = 0, hi = keys.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (keys[mid][0] < b) lo = mid + 1; else hi = mid; }
  return lo;
}

/** The color keys between two beats (all of them by default), in order: a cut gives two, its two sides. */
export function colorKeys(g: ParameterGroup, lo = -Infinity, hi = Infinity): ColorKey[] {
  const lanes = colorLanes(g);
  const found: { ch: number; key: KfPoint; rank: number }[] = [];
  lanes.forEach((tr, ch) => {
    const ks = tr.keys;
    for (let i = from(ks, lo - LINK_BEAT_TOL), rank = 0, last = NaN; i < ks.length && ks[i][0] <= hi + LINK_BEAT_TOL; i++) {
      if (Math.abs(ks[i][0] - last) <= LINK_BEAT_TOL) rank++; else { rank = 0; last = ks[i][0]; }
      found.push({ ch, key: ks[i], rank });
    }
  });
  found.sort((a, b) => a.key[0] - b.key[0] || a.rank - b.rank);
  const out: ColorKey[] = [];
  for (const f of found) {
    // the color key this one belongs to: the same beat and side, with that channel still free (never more than a few back)
    let at: ColorKey | undefined;
    for (let i = out.length - 1; i >= 0 && f.key[0] - out[i].beat <= LINK_BEAT_TOL + 1e-9; i--) if (out[i].rank === f.rank && !out[i].keys[f.ch]) { at = out[i]; break; }
    if (!at) out.push(at = { beat: f.key[0], rank: f.rank, keys: lanes.map(() => null), full: false, rgb: [0, 0, 0] });
    at.keys[f.ch] = f.key;
  }
  for (const k of out) {
    k.full = k.keys.every((x) => !!x);
    k.rgb = k.keys.map((x, ch) => (x ? x[1] : valueAt(lanes[ch], k.beat))) as Rgb;
  }
  return out.sort((a, b) => a.beat - b.beat || a.rank - b.rank);
}

/** The color keys any of these keys is part of (the lanes' selection, read as colors). */
export function colorKeysHolding(g: ParameterGroup, keys: ReadonlySet<KfPoint>): ColorKey[] {
  if (!keys.size) return [];
  let lo = Infinity, hi = -Infinity;
  for (const tr of colorLanes(g)) for (const k of tr.keys) if (keys.has(k)) { lo = Math.min(lo, k[0]); hi = Math.max(hi, k[0]); }
  return lo <= hi ? colorKeys(g, lo, hi).filter((c) => c.keys.some((k) => k && keys.has(k))) : [];
}

/** The keys of some color keys, as the lanes hold them. */
export const keysOfColors = (keys: readonly ColorKey[]): KfPoint[] => keys.flatMap((c) => c.keys.filter((k): k is KfPoint => !!k));

/** The strip as pixels, one column each (RGBA bytes): `beatAt` says which beat a column shows. */
export function stripPixels(g: ParameterGroup, w: number, beatAt: (x: number) => number): Uint8ClampedArray {
  // (a keyless lane's constant is looked up among every parameter of the song: once, not at every column)
  const lanes = colorLanes(g).map((tr) => ({ tr, constant: tr.keys.length ? 0 : constantForTrack(tr.id) ?? 0 }));
  const out = new Uint8ClampedArray(w * 4);
  for (let x = 0; x < w; x++) {
    const b = beatAt(x);
    for (let c = 0; c < 3; c++) {
      const { tr, constant } = lanes[c];
      out[x * 4 + c] = Math.round((tr.keys.length ? sampleKeysSorted(tr.keys, b, tr.smooth) : constant) * 255);
    }
    out[x * 4 + 3] = 255;
  }
  return out;
}

// ---------- the picker with the song stopped ----------

/** One lane as an edit found it: its own keys array and every key's numbers, so it can be put back exactly; `mine` is the array the edit works in. */
interface LaneBefore { tr: KfTrack; keys: KfPoint[]; copy: KfPoint[]; mine: KfPoint[] }

/** What a channel is set to: a value, one worked out from the key's own, or null — left as it is. */
export type ChannelValue = number | null | ((v: number) => number);

/** A picker drag (or a typed color) on color keys: nothing is written, and no step taken, before the first color laid. */
export interface ColorEdit {
  groupId: string;
  label: string;
  lanes: KfTrack[];
  targets: { beat: number; rank: number }[];
  before: LaneBefore[] | null;
  /** the keys it writes, per target, one per lane */
  keys: KfPoint[][];
  added: boolean;
  step: object | null;
}

export interface ColorEditAsk {
  /** the lanes' selected keys: the color keys they are part of are changed */
  selected: ReadonlySet<KfPoint>;
  /** where a new color key goes when none is selected (the playhead) */
  beat: number;
  snap: boolean;
  /** the alpha lane instead of R, G and B */
  alpha?: boolean;
}

/**
 * What a picker press will write to: the selected color keys, else the one near `beat`, else a new one there (SNAP and
 * the near window as F has them). Null when the parameter has no strip or no such lane, sits in a LOCKED group (said in
 * the LOG), or the song has no analysis.
 */
export function beginColorEdit(groupId: string, ask: ColorEditAsk): ColorEdit | null {
  const g = findGroup(groupId);
  if (!g || !E.A || !hasStrip(g)) return null;
  const alpha = ask.alpha ? alphaLane(g) : null;
  if (ask.alpha && !alpha) return null;
  const lanes = alpha ? [alpha] : colorLanes(g);
  if (refuseLocked(lanes, `color ${g.label || 'the parameter'}`)) return null;
  const chosen = colorKeysHolding(g, ask.selected);
  const own = alpha && !chosen.length ? sides(alpha, -Infinity, Infinity).filter((s) => ask.selected.has(s.key)) : [];
  const targets = chosen.length ? chosen.map((c) => (alpha ? alphaSide(g, alpha, c) : { beat: c.beat, rank: c.rank }))
    : own.length ? own
      : [placeAt(g, alpha, ask.beat, ask.snap)];
  return { groupId, label: g.label || 'color', lanes, targets, before: null, keys: [], added: false, step: null };
}

/** A lane's keys between two beats, each with its side: 0 its beat's first key, 1 a cut's far one. */
function sides(tr: KfTrack, lo: number, hi: number): { beat: number; rank: number; key: KfPoint }[] {
  const out: { beat: number; rank: number; key: KfPoint }[] = [];
  for (let i = from(tr.keys, lo - LINK_BEAT_TOL); i < tr.keys.length && tr.keys[i][0] <= hi + LINK_BEAT_TOL; i++) {
    const last = out[out.length - 1], key = tr.keys[i];
    out.push(last && key[0] - last.beat <= LINK_BEAT_TOL ? { beat: last.beat, rank: last.rank + 1, key } : { beat: key[0], rank: 0, key });
  }
  return out;
}

/** The alpha that goes with a color key: a cut's two sides take one each; a color with no cut there, what plays on. */
function alphaSide(g: ParameterGroup, alpha: KfTrack, c: ColorKey): { beat: number; rank: number } {
  const cut = c.rank > 0 || colorKeys(g, c.beat, c.beat).length > 1;
  return { beat: c.beat, rank: cut ? c.rank : Math.max(0, sides(alpha, c.beat, c.beat).length - 1) };
}
/** The alpha key that goes with a color key, when there is one: the one the picker shows, and changes. */
export function alphaKeyOf(g: ParameterGroup, alpha: KfTrack, c: ColorKey): KfPoint | null {
  const { rank } = alphaSide(g, alpha, c);
  return sides(alpha, c.beat, c.beat).find((s) => s.rank === rank)?.key ?? null;
}

/** Where a color set at `beat` lands: on the key already there, or on the grid (a cut there: its far side, what plays on). */
function placeAt(g: ParameterGroup, alpha: KfTrack | null, beat: number, snap: boolean): { beat: number; rank: number } {
  const b = insertBeat(beat, snap), win = insertNear(snap);
  const there: { beat: number; rank: number }[] = alpha
    ? sides(alpha, b - win, b + win).filter((s) => Math.abs(s.beat - b) < win)
    : colorKeys(g, b - win, b + win).filter((c) => Math.abs(c.beat - b) < win);
  let best: { beat: number; rank: number } | null = null;
  for (const c of there) if (!best || Math.abs(c.beat - b) <= Math.abs(best.beat - b)) best = { beat: c.beat, rank: c.rank };
  return best ?? { beat: b, rank: 0 };
}

/** The lane's key on a beat (its first, or a cut's far side), made when there is none: on the curve, so it plays as it did. */
function ensureKey(tr: KfTrack, beat: number, rank: number): { key: KfPoint; made: boolean } {
  const i = from(tr.keys, beat - LINK_BEAT_TOL);
  const here = tr.keys.slice(i, i + 2).filter((k) => Math.abs(k[0] - beat) <= LINK_BEAT_TOL + 1e-9);
  if (here[rank]) return { key: here[rank], made: false };
  if (here.length) {
    const far = [...here[0]] as KfPoint;
    tr.keys.splice(i + 1, 0, far);
    return { key: far, made: true };
  }
  const inside = splitSegmentOneKey(tr, beat);
  if (inside) return { key: inside, made: true };
  const key: KfPoint = [beat, r3(valueAt(tr, beat)), modeForNewKey(tr, beat)];
  tr.keys.splice(from(tr.keys, beat), 0, key);
  return { key, made: true };
}

const snapshot = (tr: KfTrack): LaneBefore => ({ tr, keys: tr.keys, copy: tr.keys.map((k) => [...k] as KfPoint), mine: [...tr.keys] });

/**
 * The lanes as `before` found them: the same arrays holding the same keys, each with its old numbers. A lane somebody
 * else rewrote in the meantime (an MCP edit) holds another array by now: theirs stays.
 */
function putBack(before: readonly LaneBefore[]): void {
  for (const { tr, keys, copy, mine } of before) {
    if (tr.keys !== mine) continue;
    keys.forEach((k, i) => { k.length = copy[i].length as 2 | 3; for (let n = 0; n < copy[i].length; n++) (k as unknown[])[n] = copy[i][n]; });
    tr.keys = keys;
  }
}

/** One step, known by identity: null when no snapshot could be taken. */
export function takeStep(label: string): object | null {
  const below = undoTop();
  pushUndo({ label });
  const top = undoTop();
  return top !== below ? top : null;
}
/** Give back a gesture's own step; one that another edit sits on stays, and the project is unsaved again. */
export function giveBack(step: object | null): void {
  if (!step) return;
  if (undoTop() === step) discardLastUndo(); else markUnsavedSince(step);
}

/** Lay a color on the edit's keys (R, G, B — or the one alpha value). True when something changed; the caller redraws. */
export function layColorEdit(e: ColorEdit, values: readonly ChannelValue[]): boolean {
  if (!e.before) {
    e.step = takeStep(`color · ${e.label}`);
    e.before = e.lanes.map(snapshot);
    for (const b of e.before) b.tr.keys = b.mine;
    e.keys = e.targets.map((t) => e.lanes.map((tr) => { const { key, made } = ensureKey(tr, t.beat, t.rank); e.added ||= made; return key; }));
  }
  let changed = e.added;
  for (const row of e.keys) row.forEach((k, ch) => {
    const to = values[ch];
    if (to === null) return;
    const v = r3(typeof to === 'function' ? to(k[1]) : to);
    if (k[1] !== v) { k[1] = v; changed = true; }
  });
  return changed;
}

/** The edit is let go: its keys, or null when it ended where it began (its step is given back, nothing was edited). */
export function endColorEdit(e: ColorEdit): KfPoint[] | null {
  if (!e.before) return null;
  const old = new Map<KfPoint, number>();
  for (const b of e.before) b.keys.forEach((k, i) => old.set(k, b.copy[i][1]));
  if (!e.added && e.keys.every((row) => row.every((k) => old.get(k) === k[1]))) { cancelColorEdit(e); return null; }
  bumpKeyframes();
  const at = kfTimeLog(e.targets[0].beat, usePrefs.getState().timeFormat);
  const first = e.keys[0].map((k) => k[1]);
  const what = first.length === 3 ? rgbToHex(first as Rgb) : `alpha ${first[0].toFixed(2)}`;
  log('info', 'keyframes', e.targets.length > 1 ? `${e.label} · ${e.targets.length} color keys = ${what}` : `${e.label} · ${what} @ ${at}`);
  return e.keys.flat();
}

/** Take the edit back as if it never happened. True when it had written something. */
export function cancelColorEdit(e: ColorEdit): boolean {
  if (!e.before) return false;
  putBack(e.before);
  e.before = null;
  giveBack(e.step);
  return true;
}

// ---------- a color key added at a beat ----------

/**
 * Color keys on these beats, each at the color playing there: a channel with no key on the beat gets one, on its curve, so
 * nothing plays differently. One undo step for them all — none when they are there already; their keys come back either
 * way. Where only some channels have a cut, the others get both its sides, at one value. A cut they all have takes no
 * third key (it would undo the jump). Null when nothing could be keyed: every beat such a cut, a LOCKED group, no strip.
 */
export function addColorKeys(groupId: string, beats: readonly number[]): KfPoint[] | null {
  const g = findGroup(groupId);
  if (!g || !E.A || !hasStrip(g)) return null;
  const lanes = colorLanes(g);
  const name = g.label || 'the parameter';
  if (refuseLocked(lanes, `add a color key to ${name}`)) return null;
  const say = (b: number) => kfTimeLog(b, usePrefs.getState().timeFormat);
  const out: KfPoint[] = [], todo: { beat: number; cut: boolean }[] = [];
  let cuts = 0;
  for (const beat of beats) {
    const near = colorKeys(g, beat - CUT_UNIT_BEATS, beat + CUT_UNIT_BEATS);
    const cut = near.length > 1;
    if (cut && near.every((k) => k.full)) { cuts++; log('info', 'keyframes', `a cut sits at ${say(near[0].beat)} on ${name} — no color key added (a third one would undo the jump)`); }
    else if (!cut && near[0]?.full) out.push(...near[0].keys as KfPoint[]);
    else todo.push({ beat: near[0]?.beat ?? beat, cut });
  }
  if (cuts === beats.length) return null;
  if (!todo.length) return out;
  pushUndo({ label: `color key · ${name}` });
  for (const tr of lanes) tr.keys = [...tr.keys];
  for (const { beat, cut } of todo) {
    const made = lanes.flatMap((tr) => (cut ? [0, 1] : [0]).map((rank) => ensureKey(tr, beat, rank).key));
    out.push(...made);
    log('info', 'keyframes', `${name} · color key ${rgbToHex(colorAt(g, beat))} @ ${say(beat)}`);
  }
  bumpKeyframes();
  return out;
}

/** One color key, at `beat` (already on the grid). */
export const addColorKey = (groupId: string, beat: number): KfPoint[] | null => addColorKeys(groupId, [beat]);

/** Where a color key asked for at a beat goes: on the one already near it, else on the grid (as F puts a key). */
export const colorBeatAt = (g: ParameterGroup, beat: number, snap: boolean): number => placeAt(g, null, beat, snap).beat;

// ---------- BLEND and HOLD ----------

/** How a color key goes on to the next one: every channel holds, none does, or they differ. */
export function colorKeyMode(g: ParameterGroup, k: ColorKey): 'blend' | 'hold' | 'mixed' {
  const lanes = colorLanes(g);
  const held = k.keys.flatMap((x, ch) => (x ? [keyMode(x, lanes[ch]) === 'stepped'] : []));
  return held.every((h) => h) && held.length ? 'hold' : held.some((h) => h) ? 'mixed' : 'blend';
}

/** HOLD these color keys until the next, or BLEND: a held channel takes its lane's own shape back, an ease stays. One step. */
export function setColorKeyMode(groupId: string, keys: readonly ColorKey[], how: 'blend' | 'hold'): boolean {
  const g = findGroup(groupId);
  if (!g) return false;
  const lanes = colorLanes(g);
  const todo = keys.flatMap((c) => c.keys.flatMap((k, ch) => (k && (keyMode(k, lanes[ch]) === 'stepped') !== (how === 'hold') ? [{ k, tr: lanes[ch] }] : [])));
  if (!todo.length || refuseLocked(lanes, `change ${g.label || 'the parameter'}`)) return false;
  pushUndo({ label: `${how} · ${g.label || 'color'}` });
  for (const { k, tr } of todo) k[2] = how === 'hold' ? 'stepped' : tr.smooth !== false ? 'smooth' : 'linear';
  bumpKeyframes();
  log('info', 'keyframes', `${g.label || 'color'} · ${keys.length === 1 ? 'the color key' : `${keys.length} color keys`} ${how === 'hold' ? 'held until the next' : 'blended into the next'}`);
  return true;
}
