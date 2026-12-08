/**
 * NOTCH BRIDGE [0.34.0] — the rules between StruKture's lanes and a Notch project, as pure functions.
 *
 * A lane drives a Notch property by its NAME: `Node › Property [lo..hi]`, or `Node › Group › Property [lo..hi]` when the
 * node has two properties of that name (also `>`, `::` and `/` between the parts). The range maps the lane's 0…1 onto
 * the property; without one, the property's exposed range, else 0…1. The same rule runs three times and must agree:
 * here (the panel's table and the live link's bindings), in the helper's PREPARE and BAKE (scripts/notch/stk_bake.py
 * resolve — this file is its port; notchBridge.test.ts mirrors its tests) and, through the bindings this file sends, in
 * the StruKture Link node inside Notch (notch/link_core.js).
 *
 * What a lane plays is what StruKture plays: its keys, with every key's mode spelled out (the node in Notch reads a
 * key without one as smooth), and the MOODS that are up applied — exactly where a mood maps the segment's values in a
 * straight line (the shape stays, the ends move), in short straight steps where a mood clamps inside a segment. The
 * live link and BAKE send the very same keys, so a baked project plays what TEST LIVE showed.
 */
import type { KfPoint, KfTrack } from './state';
import { applyMoods, MIN_SEGMENT_BEATS, moodKeyOf, segmentModeString, segmentValueAt, type EvalMood, type MoodIdentity } from './parameterEvaluation';
import type { TempoRange } from './tempoMap';

/** The StruKture Link node in Notch only knows this port (notch/StruKture Link.js). */
export const NOTCH_LINK_PORT = 47910;

// ---------- what the helper's inspect reads out of a project ----------

export interface NotchExposed { label?: string | null; min?: string | number | null; max?: string | number | null }
export interface NotchProperty {
  group: string;
  name: string;
  channels: number;
  /** the saved value as Notch writes it ("10.000000"; channels comma-separated) */
  value: string;
  /** keyframes on it in the project */
  keys: number;
  wholeNumber: boolean;
  /** another property of the node has this name: a lane must name the group */
  ambiguous: boolean;
  exposed: NotchExposed | null;
  /** the range a lane without one maps onto, and where it comes from ("exposed range", "default 0..1") */
  range: [number, number];
  rangeFrom: string;
  /** nodes linked into this property (modifiers): they can override the lane */
  drivenBy: string[];
}
export interface NotchNode { node: string; name?: string; guid: string; visible: boolean; properties: NotchProperty[] }
export interface NotchRootState { node: string; backgroundColour: string | null; compositionAlpha: string | null; opaque: boolean }
export interface NotchComposition { name: string; lengthSeconds: number; nodes: number; root: NotchRootState | null; linkNodes: string[]; nodeList?: NotchNode[] }
export interface NotchInspect { helper: string; project: string; build?: string | null; compositions: NotchComposition[]; composition: string | null }

// ---------- lane names ----------

const SEPARATORS = /\s*(?:›|>|::|\/)\s*/;
const RANGE_SUFFIX = /\s*\[\s*([-+]?[\d.eE+-]+)\s*(?:\.\.|,|to)\s*([-+]?[\d.eE+-]+)\s*\]\s*$/;

export interface ParsedLaneName { node: string; group: string | null; property: string; range: [number, number] | null }

/** stk_bake.parse_lane_name: 'Node › Property', 'Node › Group › Property', with an optional '[lo..hi]'; null when it names no property. */
export function parseNotchLaneName(name: string): ParsedLaneName | null {
  let range: [number, number] | null = null;
  let base = name;
  const m = RANGE_SUFFIX.exec(name);
  if (m) {
    // Python's float(): a plain decimal or exponent number, nothing else
    const num = (s: string) => (/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(s) ? Number(s) : NaN);
    const lo = num(m[1]), hi = num(m[2]);
    if (Number.isFinite(lo) && Number.isFinite(hi)) { range = [lo, hi]; base = name.slice(0, m.index); }
  }
  const parts = base.trim().split(SEPARATORS).filter(Boolean);
  if (parts.length < 2) return null;
  if (parts.length === 2) return { node: parts[0], group: null, property: parts[1], range };
  return { node: parts.length > 3 ? parts.slice(0, -2).join(' › ') : parts[0], group: parts[parts.length - 2], property: parts[parts.length - 1], range };
}

/** notch_dfx.norm: lower case letters and digits only. */
export const notchNorm = (s: string | null | undefined): string => (s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');

/** A number as a lane name carries it: the shortest text that reads back as the same value (to 6 significant digits). */
export function fmtRangeNumber(v: number): string {
  const s = String(Number(v.toPrecision(6)));
  return s === '-0' ? '0' : s;
}

/** The lane name CREATE LANES gives a property — the group named only when the node has two properties of that name. */
export function notchLaneName(node: string, p: Pick<NotchProperty, 'group' | 'name' | 'ambiguous'>, lo: number, hi: number): string {
  const path = p.ambiguous ? `${node} › ${p.group} › ${p.name}` : `${node} › ${p.name}`;
  return `${path} [${fmtRangeNumber(lo)}..${fmtRangeNumber(hi)}]`;
}

/** Layer.effect: one node whose label (or raw name) is exactly this, else the one whose label matches loosely. */
export function findNotchNode(nodes: readonly NotchNode[], name: string): NotchNode | null {
  const exact = nodes.filter((n) => n.node === name || n.name === name);
  if (exact.length === 1) return exact[0];
  const loose = nodes.filter((n) => notchNorm(n.node) === notchNorm(name));
  return loose.length === 1 ? loose[0] : null;
}

/** Effect.prop: the one property with this name (and group, when given), matched loosely. */
export function findNotchProperty(node: NotchNode, name: string, group: string | null = null): NotchProperty | null {
  const hits = node.properties.filter((p) => notchNorm(p.name) === notchNorm(name) && (group === null || notchNorm(p.group) === notchNorm(group)));
  return hits.length === 1 ? hits[0] : null;
}

// ---------- lanes → properties ----------

export interface NotchLaneRef { id: string; name: string }
export interface NotchBinding {
  laneId: string;
  lane: string;
  node: string;
  group: string;
  property: string;
  lo: number;
  hi: number;
  /** a whole-number property: the node sets it with SetInt, BAKE writes steps */
  integer: boolean;
  /** "lane name", "exposed range" or "default 0..1" */
  rangeFrom: string;
  /** what drives the property besides the lane (a modifier can override it) */
  drivenBy: string[];
  /** keys the property carries in the project: Notch plays them over the live value until PREPARE clears them */
  projectKeys: number;
}
export interface NotchResolve {
  bindings: NotchBinding[];
  /** names that read as `Node › Property` but name no node of the composition */
  unmatched: string[];
  /** a node found, its property not (or not a single one-channel number) */
  problems: string[];
}

/** stk_bake.resolve without a binding file: every lane whose name names a node and a one-channel number of the composition. */
export function resolveNotchLanes(nodes: readonly NotchNode[], lanes: readonly NotchLaneRef[]): NotchResolve {
  const out: NotchResolve = { bindings: [], unmatched: [], problems: [] };
  for (const lane of lanes) {
    const parsed = parseNotchLaneName(lane.name);
    if (!parsed) continue;
    const node = findNotchNode(nodes, parsed.node);
    if (!node) { out.unmatched.push(lane.name); continue; }
    let p = findNotchProperty(node, parsed.property, parsed.group);
    if (!p && parsed.group) p = findNotchProperty(node, `${parsed.group} ${parsed.property}`);
    if (!p) {
      const cands = node.properties.filter((q) => notchNorm(q.name) === notchNorm(parsed.property)).length;
      out.problems.push(`“${lane.name}”: ${node.node} has ${cands || 'no'} number properties named “${parsed.property}”${cands ? ' — name the group: Node › Group › Property' : ''}`);
      continue;
    }
    if (p.channels !== 1) {
      out.problems.push(`“${lane.name}”: ${node.node} › ${p.name} has ${p.channels} channels — a lane drives a one-channel number`);
      continue;
    }
    const [lo, hi, rangeFrom] = parsed.range ? [parsed.range[0], parsed.range[1], 'lane name'] : [p.range[0], p.range[1], p.rangeFrom];
    out.bindings.push({ laneId: lane.id, lane: lane.name, node: node.node, group: p.group, property: p.name, lo, hi, integer: p.wholeNumber, rangeFrom, drivenBy: p.drivenBy, projectKeys: p.keys });
  }
  return out;
}

/** The property's saved value on the lane's 0…1 (clamped): where CREATE LANES puts the new lane's one key. */
export function normalizedValue(p: Pick<NotchProperty, 'value'>, lo: number, hi: number): number {
  const v = Number.parseFloat(p.value);
  if (!Number.isFinite(v) || hi === lo) return 0;
  return Math.max(0, Math.min(1, (v - lo) / (hi - lo)));
}

/** The smallest of 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8 (× a power of ten) at or above x > 0 (shared with UNREAL BRIDGE [0.41.0]). */
export function niceAbove(x: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(x)));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= x * (1 - 1e-12)) return Number((m * p).toPrecision(6));
  return 10 * p;
}

/**
 * The range CREATE LANES offers a property (and writes into the lane's name): its exposed Min / Max when the project
 * publishes one; else 0…1 when the saved value lies in it; else from 0 to a round number about twice the value, so the
 * saved value sits mid-lane and the lane can push it both ways (a Ring Radius of 2.6 gets 0..6, an Eddy Rise of -3 gets
 * -6..0). A lane named without a range still maps onto the helper's default (exposed, else 0..1): `range` from inspect.
 */
export function suggestedRange(p: Pick<NotchProperty, 'range' | 'rangeFrom' | 'value'>): { lo: number; hi: number; from: string } {
  const [lo, hi] = p.range;
  if (p.rangeFrom === 'exposed range' && Number.isFinite(lo) && Number.isFinite(hi) && hi !== lo) return { lo, hi, from: 'exposed range' };
  const v = Number.parseFloat(p.value);
  if (!Number.isFinite(v) || (v >= 0 && v <= 1)) return { lo: 0, hi: 1, from: 'default 0..1' };
  return v > 0 ? { lo: 0, hi: niceAbove(2 * v), from: 'around the saved value' } : { lo: -niceAbove(-2 * v), hi: 0, from: 'around the saved value' };
}
export function propertyRange(p: Pick<NotchProperty, 'range' | 'rangeFrom' | 'value'>): [number, number] {
  const r = suggestedRange(p);
  return [r.lo, r.hi];
}

// ---------- the keys a lane plays ----------

export type NotchKey = [number, number, string];

/** BAKE's placement tolerance [0.41.0]: NOTCH BRIDGE › BAKE › PRECISION. */
export type NotchPrecision = 'standard' | 'fine';
/** BAKE's placement tolerance [0.41.0] (job.json "tol", stk_bake.lane_to_notch's tol). */
export const NOTCH_PRECISION: Readonly<Record<NotchPrecision, { tol: number; label: string; pct: string }>> = Object.freeze({
  standard: { tol: 2e-3, label: 'STANDARD', pct: '0.2 %' },
  fine: { tol: 1e-6, label: 'FINE', pct: '0.0001 %' },
});

/** How a key's mode is written out: segmentModeString for Notch (a bend to 3 decimals), exactModeString for the lanes feed [0.41.0]. */
export type ModeSpeller = (k: KfPoint, smooth: boolean | undefined) => string;

const SAMPLES_PER_BEAT = 16;
const AFFINE_PROBES = 32;
const AFFINE_TOL = 1e-9;

/**
 * The lane's keys as it plays: every key with its mode spelled out, the moods that are up applied. A segment the moods
 * map in a straight line (their clamps are not reached inside it) keeps its key and mode with the moved values — the
 * same curve, exactly; one where a clamp bends it inside becomes straight steps of a sixteenth of a beat (at least 8).
 * `spell` writes each key's mode (Notch's segmentModeString unless told otherwise [0.41.0]); `resampled` counts the
 * segments that became steps.
 */
export function notchLaneKeysInfo(tr: Pick<KfTrack, 'keys' | 'smooth'> & MoodIdentity, moods: readonly EvalMood[], spell: ModeSpeller = segmentModeString): { keys: NotchKey[]; resampled: number } {
  const keys = tr.keys;
  const mk = moodKeyOf(tr);
  const live = moods.some((m) => m.weight > 0 && !!m.mods[mk]);
  if (!live) return { keys: keys.map((k) => [k[0], k[1], spell(k, tr.smooth)]), resampled: 0 };
  const f = (v: number) => applyMoods(mk, v, moods);
  const out: NotchKey[] = [];
  let resampled = 0;
  for (let i = 0; i < keys.length; i++) {
    const k0: KfPoint = keys[i];
    const mode = spell(k0, tr.smooth);
    const k1: KfPoint | undefined = keys[i + 1];
    const b0 = k0[0], v0 = k0[1];
    if (!k1 || mode === 'stepped' || k1[0] - b0 < MIN_SEGMENT_BEATS) { out.push([b0, f(v0), mode]); continue; }
    const b1 = k1[0], v1 = k1[1], len = b1 - b0;
    const f0 = f(v0), f1 = f(v1);
    // the moods map this segment's values in a straight line when the moved curve is the curve between the moved ends
    let straight = true;
    for (let j = 1; j < AFFINE_PROBES && straight; j++) {
      const v = segmentValueAt(k0, k1, b0 + len * j / AFFINE_PROBES, tr.smooth);
      const along = v1 !== v0 ? (v - v0) / (v1 - v0) : 0;
      straight = Math.abs(f(v) - (f0 + (f1 - f0) * along)) <= AFFINE_TOL;
    }
    if (straight) { out.push([b0, f0, mode]); continue; }
    resampled++;
    const n = Math.max(8, Math.min(4096, Math.ceil(len * SAMPLES_PER_BEAT)));
    for (let j = 0; j < n; j++) {
      const b = b0 + len * j / n;
      out.push([b, j === 0 ? f0 : f(segmentValueAt(k0, k1, b, tr.smooth)), 'linear']);
    }
  }
  return { keys: out, resampled };
}

/** notchLaneKeysInfo's keys. */
export function notchLaneKeys(tr: Pick<KfTrack, 'keys' | 'smooth'> & MoodIdentity, moods: readonly EvalMood[], spell: ModeSpeller = segmentModeString): NotchKey[] {
  return notchLaneKeysInfo(tr, moods, spell).keys;
}

// ---------- what the live link serves and the helper bakes ----------

export interface NotchSong { id: string; name: string; durationSec: number; beatDur: number; tempoMap?: TempoRange[]; audioPath?: string }
export interface NotchLane { id: string; name: string; smooth: boolean; keys: NotchKey[] }

/** FNV-1a over the UTF-16 code units of `text`, 8 hex digits — the versions of the Notch body and of the lanes feed [0.41.0]. */
export const fnv = (text: string): string => { let h = 0x811c9dc5; for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(16).padStart(8, '0'); };

/** The song as the node and the helper read it: its beat clock in seconds (tempo ranges {start, bpm}). */
export function notchSongOf(s: NotchSong): Record<string, unknown> {
  return {
    id: s.id, name: s.name, durationSec: s.durationSec, beatDur: s.beatDur, bpmExact: 60 / s.beatDur,
    tempoMap: s.tempoMap?.length ? s.tempoMap.map((r) => ({ start: r.start, bpm: r.bpm })) : null,
    ...(s.audioPath ? { audioPath: s.audioPath } : {}),
  };
}

/** The bound lanes with the keys they play (each lane once); `spell` as notchLaneKeysInfo's. */
export function notchLanes(tracks: readonly KfTrack[], bindings: readonly NotchBinding[], moods: readonly EvalMood[], spell: ModeSpeller = segmentModeString): NotchLane[] {
  const ids = [...new Set(bindings.map((b) => b.laneId))];
  return ids.flatMap((id) => {
    const tr = tracks.find((t) => t.id === id);
    return tr ? [{ id: tr.id, name: tr.name, smooth: tr.smooth !== false, keys: notchLaneKeys(tr, moods, spell) }] : [];
  });
}

/**
 * The live link's /notch/lanes answer and its version: the node fetches it twice a second with ?v=<version> and gets
 * {unchanged} until a key, a range, a mood or the song changes. The version is a hash of everything else, so the same
 * lanes are the same version whoever asks.
 */
export function notchLanesBody(song: NotchSong, tracks: readonly KfTrack[], bindings: readonly NotchBinding[], moods: readonly EvalMood[]): { body: string; version: string } {
  const payload = {
    song: notchSongOf({ ...song, audioPath: undefined }),
    lanes: notchLanes(tracks, bindings, moods).map((l) => ({ id: l.id, name: l.name, keys: l.keys })),
    bindings: bindings.map((b) => ({ laneId: b.laneId, lane: b.lane, node: b.node, group: b.group, property: b.property, lo: b.lo, hi: b.hi, integer: b.integer })),
  };
  const version = 'v' + fnv(JSON.stringify(payload));
  return { body: JSON.stringify({ version, ...payload }), version };
}

// ---------- outputs ----------

/** `<folder>/<stem><suffix>.dfx` beside the source project — never the project itself. */
export function siblingPath(project: string, suffix: string, ext = '.dfx'): string {
  const slash = Math.max(project.lastIndexOf('/'), project.lastIndexOf('\\'));
  const folder = project.slice(0, slash + 1);
  const file = project.slice(slash + 1);
  const dot = file.lastIndexOf('.');
  return `${folder}${dot > 0 ? file.slice(0, dot) : file}${suffix}${ext}`;
}

export type NotchCodec = 'h264' | 'h265' | 'notchlc' | 'hap' | 'hapa' | 'hapq' | 'png' | 'exr' | 'tif16';
/** NotchRenderNodeCLI's codecs as the helper names them, with the file they make (stk_media.CODEC_EXT). */
export const NOTCH_CODECS: readonly { id: NotchCodec; label: string; ext: string; sequence?: boolean; alpha?: boolean }[] = [
  { id: 'h264', label: 'H.264 (.mp4)', ext: '.mp4' },
  { id: 'h265', label: 'H.265 (.mp4)', ext: '.mp4' },
  { id: 'notchlc', label: 'NotchLC (.mov)', ext: '.mov', alpha: true },
  { id: 'hap', label: 'HAP (.mov)', ext: '.mov' },
  { id: 'hapa', label: 'HAP Alpha (.mov)', ext: '.mov', alpha: true },
  { id: 'hapq', label: 'HAP Q (.mov)', ext: '.mov' },
  { id: 'png', label: 'PNG sequence', ext: '.png', sequence: true, alpha: true },
  { id: 'exr', label: 'EXR sequence', ext: '.exr', sequence: true, alpha: true },
  { id: 'tif16', label: 'TIFF 16-bit sequence', ext: '.tif', sequence: true, alpha: true },
];
