/**
 * DISGUISE BRIDGE [0.50.0] — the rules, pure: what Designer reports, a song's record (its Designer track, START AT, the
 * bindings, LIVE's saved expressions, the last bake), which lane drives which field, the OSC address and expression
 * LIVE writes, and the fingerprint that says a bake is stale. disguiseStore.ts connects them to the app and to Designer.
 *
 * A lane drives a Designer field in one of two ways:
 *   - a SAVED binding (the panel's LINK, or disguise_link_lanes): lane → layer › field, its range or its choices;
 *   - its NAME, in the grammar NOTCH BRIDGE uses — `Layer › field [lo..hi]` (CREATE LANES names lanes so). A saved
 *     binding of the lane wins over its name.
 * A field of a number kind takes a VALUE binding (the lane's 0…1 onto lo…hi); an enum field (blend mode) or a resource
 * field (mapping, media, palette) takes a CHOICE: 0…1 cut into as many equal bands as it has choices.
 */
import type { KfTrack } from './state';
import { fmtRangeNumber, notchNorm, parseNotchLaneName } from './notchBridge';

// ---------- what Designer reports (strukture_link's hello / track) ----------

export interface D3Range { min: number; max: number; default: number; step: number }
export interface D3ResourceOption { path: string; name: string }
export type D3FieldKind = 'float' | 'enum' | 'resource' | 'other';
export interface D3Field {
  name: string; label: string; type: string; kind: D3FieldKind; keys: number; expression: string;
  /** from the module's SockPuppet personality — null when Designer has none for this field */
  range: D3Range | null;
  /** enum: the option names (value = index); resource: the resources of that type in the project */
  options?: string[] | D3ResourceOption[];
  resourceType?: string;
  /** the first key's value (a number, or a resource path) */
  value?: number | string | null;
}
export interface D3Layer { name: string; uid: string; module: string; tStart: number; tEnd: number; fields: D3Field[] }
export interface D3TrackSummary { path: string; name: string; uid: string; bpm: number; steadyBpm: boolean; lengthBeats: number; lengthSec: number; layers: number }
export interface D3Track extends D3TrackSummary { layerList: D3Layer[] }
export interface D3Osc { path: string; name: string; receivePort: number; active: boolean; started: boolean; receiving: boolean }
export interface D3Hello { version: number; project: string; tracks: D3TrackSummary[]; osc: D3Osc[] }

/** strukture_link's `track` answer → D3Track (its `layers` is the count in a summary, the list here). */
export function trackFromReply(r: Record<string, unknown>): D3Track {
  const layers = Array.isArray(r.layers) ? r.layers as D3Layer[] : [];
  return { path: String(r.path ?? ''), name: String(r.name ?? ''), uid: String(r.uid ?? ''), bpm: Number(r.bpm) || 0, steadyBpm: r.steadyBpm !== false,
    lengthBeats: Number(r.lengthBeats) || 0, lengthSec: Number(r.lengthSec) || 0, layers: layers.length, layerList: layers };
}

// ---------- a song's record ----------

export interface DisguiseChoice { label: string; value: number | string }
export interface DisguiseBinding {
  id: string;
  laneId: string;
  layer: string;
  field: string;
  kind: 'value' | 'choice';
  /** VALUE: the lane's 0 and 1 in the field's units */
  lo: number;
  hi: number;
  /** CHOICE: the options the lane picks between, in band order (an enum's index, or a resource path) */
  choices?: DisguiseChoice[];
}
export interface DisguiseBakeStamp {
  at: string;
  copyPath: string;
  copyName: string;
  /** the fingerprint of everything the bake read (lanes, bindings, moods, tempo, START AT) */
  keysVersion: string;
  fields: number;
  keys: number;
  cubicKeys: number;
  worstError: number;
  /** the worst difference between what StruKture wrote and what Designer reads back */
  readback: number;
  timed: number;
}
export interface DisguiseSongRecord {
  /** the Designer track this song plays on */
  track?: { path: string; name: string };
  /** the track beat the song's 0 s sits on */
  startBeat: number;
  bindings: DisguiseBinding[];
  /** LIVE: the expressions it replaced, to put back (track path, `layer|field` → expression) */
  live?: { path: string; prev: Record<string, string> };
  bake?: DisguiseBakeStamp;
}

const isStr = (v: unknown): v is string => typeof v === 'string';
const fin = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** A saved record read back against the song's lanes: a binding of a lane the song no longer has is dropped. */
export function sanitizeDisguiseRecord(raw: unknown, tracks: readonly KfTrack[]): DisguiseSongRecord | undefined {
  const r = obj(raw);
  if (!Object.keys(r).length) return undefined;
  const have = new Set(tracks.map((t) => t.id));
  const out: DisguiseSongRecord = { startBeat: fin(r.startBeat) ?? 0, bindings: [] };
  const t = obj(r.track);
  if (isStr(t.path) && t.path) out.track = { path: t.path, name: isStr(t.name) ? t.name : t.path };
  const seen = new Set<string>();
  for (const b0 of arr(r.bindings)) {
    const b = obj(b0);
    if (!isStr(b.id) || !isStr(b.laneId) || !have.has(b.laneId) || !isStr(b.layer) || !isStr(b.field)) continue;
    if (seen.has(b.laneId)) continue;
    seen.add(b.laneId);
    const kind = b.kind === 'choice' ? 'choice' : 'value';
    const choices = arr(b.choices).map(obj).filter((c) => isStr(c.label) && (isStr(c.value) || fin(c.value) !== null)).map((c) => ({ label: String(c.label), value: c.value as number | string }));
    out.bindings.push({ id: b.id, laneId: b.laneId, layer: b.layer, field: b.field, kind, lo: fin(b.lo) ?? 0, hi: fin(b.hi) ?? 1, ...(kind === 'choice' ? { choices } : {}) });
  }
  const l = obj(r.live);
  if (isStr(l.path)) out.live = { path: l.path, prev: Object.fromEntries(Object.entries(obj(l.prev)).filter(([, v]) => isStr(v))) as Record<string, string> };
  const k = obj(r.bake);
  if (isStr(k.at) && isStr(k.copyPath) && isStr(k.keysVersion)) {
    out.bake = { at: k.at, copyPath: k.copyPath, copyName: isStr(k.copyName) ? k.copyName : k.copyPath, keysVersion: k.keysVersion,
      fields: fin(k.fields) ?? 0, keys: fin(k.keys) ?? 0, cubicKeys: fin(k.cubicKeys) ?? 0, worstError: fin(k.worstError) ?? 0, readback: fin(k.readback) ?? 0, timed: fin(k.timed) ?? 0 };
  }
  if (!out.track && !out.bindings.length && !out.live && !out.bake && !out.startBeat) return undefined;
  return out;
}

// ---------- the song's track ----------

/**
 * What BAKE names its copy: the track's own name + " - StruKture" (Designer shows it lower-cased). Plain ASCII on
 * purpose: Designer's web API answers a name with "·" in it garbled (measured, r32.4.22).
 */
export const COPY_SUFFIX = ' - StruKture';
export const copyNameOf = (trackName: string) => `${trackName}${COPY_SUFFIX}`;
export const isCopyTrack = (t: Pick<D3TrackSummary, 'name' | 'path'>) => / - strukture(\.apx)?$/i.test(t.path) || / - strukture$/i.test(t.name);

/** The track a song plays on: the one whose name matches the song's (letters and digits), never a bake copy. */
export function matchTrack(songName: string, tracks: readonly D3TrackSummary[]): D3TrackSummary | null {
  const want = notchNorm(songName);
  if (!want) return null;
  const real = tracks.filter((t) => !isCopyTrack(t));
  const exact = real.filter((t) => notchNorm(t.name) === want);
  if (exact.length === 1) return exact[0];
  const loose = real.filter((t) => { const n = notchNorm(t.name); return n && (n.includes(want) || want.includes(n)); });
  return loose.length === 1 ? loose[0] : null;
}

// ---------- which lane drives which field ----------

export const d3FindLayer = (track: D3Track, name: string): D3Layer | null =>
  track.layerList.find((l) => l.name === name) ?? (track.layerList.filter((l) => notchNorm(l.name) === notchNorm(name)).length === 1 ? track.layerList.find((l) => notchNorm(l.name) === notchNorm(name))! : null);
export const d3FindField = (layer: D3Layer, name: string): D3Field | null =>
  layer.fields.find((f) => f.name === name) ?? layer.fields.find((f) => f.label === name) ?? (layer.fields.filter((f) => notchNorm(f.name) === notchNorm(name) || notchNorm(f.label) === notchNorm(name)).length === 1
    ? layer.fields.find((f) => notchNorm(f.name) === notchNorm(name) || notchNorm(f.label) === notchNorm(name))! : null);

export const isChoiceField = (f: Pick<D3Field, 'kind'>) => f.kind === 'enum' || f.kind === 'resource';
export const isBindableField = (f: Pick<D3Field, 'kind'>) => f.kind === 'float' || isChoiceField(f);

/** A number field's default range: its SockPuppet range, else 0…1. */
export function defaultRange(f: Pick<D3Field, 'range'>): [number, number] {
  const r = f.range;
  return r && Number.isFinite(r.min) && Number.isFinite(r.max) && r.max > r.min ? [r.min, r.max] : [0, 1];
}

/** A choice field's options as a binding's choices (every one, in Designer's order). */
export function defaultChoices(f: D3Field): DisguiseChoice[] {
  if (f.kind === 'enum') return (f.options as string[] | undefined ?? []).map((label, i) => ({ label, value: i }));
  if (f.kind === 'resource') return (f.options as D3ResourceOption[] | undefined ?? []).filter((o) => o.path).map((o) => ({ label: o.name || o.path, value: o.path }));
  return [];
}

/** The lane name CREATE LANES gives a field — NOTCH BRIDGE's grammar, so a lane named so binds by its name. */
export function d3LaneName(layer: string, f: Pick<D3Field, 'name'>, lo: number, hi: number): string {
  return `${layer} › ${f.name} [${fmtRangeNumber(lo)}..${fmtRangeNumber(hi)}]`;
}

/** A field's value as a lane's 0…1 on lo…hi (clamped). */
export function normalizedOf(value: number, lo: number, hi: number): number {
  if (!(hi !== lo) || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, (value - lo) / (hi - lo)));
}

export type BindingSource = 'saved' | 'name';
export interface ResolvedBinding {
  binding: DisguiseBinding;
  lane: KfTrack;
  layer: D3Layer | null;
  field: D3Field | null;
  from: BindingSource;
  /** why it cannot be baked or played (the layer or field is not on the track, a choice with no options) */
  problem?: string;
}
export interface DisguiseResolve { rows: ResolvedBinding[]; unmatched: string[] }

/** The song's lanes against its Designer track: saved bindings first, then lanes whose names say a layer › field. */
export function resolveBindings(record: DisguiseSongRecord | undefined, lanes: readonly KfTrack[], track: D3Track | null): DisguiseResolve {
  const rows: ResolvedBinding[] = [];
  const unmatched: string[] = [];
  const byLane = new Map((record?.bindings ?? []).map((b) => [b.laneId, b]));
  const check = (b: DisguiseBinding, lane: KfTrack, from: BindingSource): ResolvedBinding => {
    if (!track) return { binding: b, lane, layer: null, field: null, from };
    const layer = d3FindLayer(track, b.layer);
    if (!layer) return { binding: b, lane, layer: null, field: null, from, problem: `no layer "${b.layer}" on ${track.name}` };
    const field = d3FindField(layer, b.field);
    if (!field) return { binding: b, lane, layer, field: null, from, problem: `no field "${b.field}" on ${layer.name}` };
    if (!isBindableField(field)) return { binding: b, lane, layer, field, from, problem: `${field.label} is a ${field.type} — a lane drives a number, an enum or a resource` };
    if (b.kind === 'choice' && !isChoiceField(field)) return { binding: b, lane, layer, field, from, problem: `${field.label} takes a value, not a choice — LINK it again` };
    if (b.kind === 'value' && isChoiceField(field)) return { binding: b, lane, layer, field, from, problem: `${field.label} takes a choice, not a value — LINK it again` };
    if (b.kind === 'choice' && !(b.choices?.length)) return { binding: b, lane, layer, field, from, problem: `${field.label}: no choices picked` };
    return { binding: b, lane, layer, field, from };
  };
  for (const lane of lanes) {
    const saved = byLane.get(lane.id);
    if (saved) { rows.push(check(saved, lane, 'saved')); continue; }
    const p = parseNotchLaneName(lane.name);
    if (!p) { unmatched.push(lane.name); continue; }
    const fieldName = p.group ? `${p.group}.${p.property}` : p.property;
    const layer = track ? d3FindLayer(track, p.node) : null;
    const field = layer ? d3FindField(layer, fieldName) ?? (p.group ? d3FindField(layer, p.property) : null) : null;
    const choice = !!field && isChoiceField(field);
    const [dLo, dHi] = field ? defaultRange(field) : [0, 1];
    const b: DisguiseBinding = {
      id: `name:${lane.id}`, laneId: lane.id, layer: layer?.name ?? p.node, field: field?.name ?? fieldName,
      kind: choice ? 'choice' : 'value', lo: p.range?.[0] ?? dLo, hi: p.range?.[1] ?? dHi, ...(choice && field ? { choices: defaultChoices(field) } : {}),
    };
    if (track && !layer) { unmatched.push(lane.name); continue; }
    rows.push(check(b, lane, 'name'));
  }
  return { rows, unmatched };
}

/** Fields of the track ranked for a lane name (the picker's suggestions): the field named in it, then loose matches. */
export function suggestFields(laneName: string, track: D3Track): { layer: D3Layer; field: D3Field; score: number }[] {
  const want = notchNorm(laneName);
  const out: { layer: D3Layer; field: D3Field; score: number }[] = [];
  for (const layer of track.layerList) for (const field of layer.fields) {
    if (!isBindableField(field)) continue;
    const ln = notchNorm(layer.name), fn = notchNorm(field.name), fl = notchNorm(field.label);
    let score = 0;
    if (want === ln + fn || want === ln + fl) score = 3;
    else if (want.includes(ln) && (want.includes(fn) || want.includes(fl))) score = 2;
    else if (fn.length > 2 && (want.includes(fn) || want.includes(fl))) score = 1;
    if (score) out.push({ layer, field, score });
  }
  return out.sort((a, b) => b.score - a.score);
}

// ---------- LIVE ----------

/** Where LIVE sends a lane: /strukture/<the lane's name in lower-case letters, digits and _>. */
export function liveAddress(lane: Pick<KfTrack, 'name' | 'id'>): string {
  const slug = lane.name.toLowerCase().replace(/\[[^\]]*\]\s*$/, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
    || lane.id.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  return `/strukture/${slug}`;
}

/** Each lane's LIVE address; two lanes that would share one ("Video 1" and "video-1") get their ids added, so no field follows another's lane. */
export function liveAddresses(lanes: readonly Pick<KfTrack, 'name' | 'id'>[]): Map<string, string> {
  const base = lanes.map((l) => [l.id, liveAddress(l)] as const);
  const count = new Map<string, number>();
  for (const [, a] of base) count.set(a, (count.get(a) ?? 0) + 1);
  return new Map(base.map(([id, a]) => [id, (count.get(a) ?? 0) > 1 ? `${a}_${id.replace(/[^a-z0-9]+/gi, '').toLowerCase()}` : a]));
}

/** The song's BPM from its beat grid, to a tenth (null without a grid). */
export const songBpmOf = (beatDur: number): number | null => (beatDur > 0 ? Math.round(600 / beatDur) / 10 : null);

/**
 * When the Designer track's BPM is not the song's: what that means. Keys and FOLLOW are placed by time, so they play
 * on time either way — only Designer's beat grid and bars do not match the music.
 */
export function tempoNote(trackBpm: number, songBpm: number | null): string {
  if (!songBpm || !trackBpm || Math.abs(trackBpm - songBpm) < 0.05) return '';
  return `the song is ${songBpm} BPM — keys and FOLLOW go by time, so they play on time; give this track ${songBpm} BPM in Designer for its beats and bars to match the music (then BAKE again)`;
}

/** How a Designer expression reads an OSC address: `/a/b/c` is `osc:a.b.c` (Designer takes `/` for a division). */
export function designerOscName(address: string): string {
  return `osc:${address.replace(/^\/+/, '').split('/').join('.')}`;
}

/** An expression LIVE wrote itself: the `osc:strukture.…` it writes, or the `osc:/strukture/…` of a 0.50.0 test build. */
export const isLiveExpression = (expr: string): boolean => /osc:\/?strukture[./]/.test(expr);

const num = (v: number) => fmtRangeNumber(v);
/** The expression LIVE puts on a field: the lane's 0…1 from OSC onto lo…hi (`osc:a.b` alone when it is 0…1). */
export function liveExpression(b: Pick<DisguiseBinding, 'lo' | 'hi'>, address: string): string {
  const osc = designerOscName(address);
  if (b.lo === 0 && b.hi === 1) return osc;
  const span = b.hi - b.lo;
  return `${num(b.lo)} + ${span < 0 ? `(${num(span)})` : num(span)} * ${osc}`;
}

/** `layer|field` — how LIVE remembers the expression it replaced */
export const exprKey = (layer: string, field: string) => `${layer}|${field}`;

// ---------- the fingerprint of a bake ----------

/** FNV-1a 32 of a string, hex. */
export function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Everything a bake reads, fingerprinted: a change to any of it makes the bake stale. */
export function bakeVersion(input: { lanes: readonly Pick<KfTrack, 'id' | 'keys' | 'smooth' | 'moodKey'>[]; bindings: readonly DisguiseBinding[]; moods: unknown; timing: unknown; startBeat: number; bpm: number; durationSec: number; track?: string; ranges?: unknown }): string {
  return fnv1a(JSON.stringify([
    input.track ?? '', input.ranges ?? null,
    input.lanes.map((l) => [l.id, l.smooth !== false, l.moodKey ?? '', l.keys]),
    input.bindings.map((b) => [b.laneId, b.layer, b.field, b.kind, b.lo, b.hi, b.choices?.map((c) => c.value) ?? null]),
    input.moods, input.timing, input.startBeat, input.bpm, Math.round(input.durationSec * 1000),
  ]));
}
