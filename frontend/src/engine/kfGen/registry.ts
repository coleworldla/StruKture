/**
 * The GENERATOR gallery: every generator by id, its settings filled from its defaults, and the one
 * way to run one (`runGenerator`), which normalises whatever a generator returns — so a lane can
 * hold it and the LightAct export accepts it (see util.ts normalizeKeys).
 *
 * The table is built on first use, never at module load: generator.ts sits in a large import cycle
 * and a module-level read across it has crashed the app at boot before.
 */
import { FPS, type Analysis } from '../analysis';
import { beatToSeconds, secondsToBeat } from '../tempoMap';
import { sampleKeys } from '../parameterEvaluation';
import type { KfPoint } from '../state';
import { audioDefs } from './audio';
import { envelopeDefs } from './envelopes';
import { laneDefs, sourceLanes } from './lanes';
import { mathDefs } from './math';
import { rhythmDefs } from './rhythm';
import { songDefs } from './song';
import { waveDefs } from './waves';
import { normalizeKeys } from './util';
import { GEN_CATEGORIES, type GenContext, type GeneratorDef, type GenNeed, type GenParams, type ParamDef, type ParamValue } from './types';

let table: { list: GeneratorDef[]; byId: Map<string, GeneratorDef> } | null = null;

function build() {
  if (table) return table;
  const list = [...waveDefs(), ...envelopeDefs(), ...rhythmDefs(), ...songDefs(), ...audioDefs(), ...mathDefs(), ...laneDefs()];
  // gallery order: by category, as the chips are
  list.sort((a, b) => GEN_CATEGORIES.indexOf(a.category) - GEN_CATEGORIES.indexOf(b.category));
  table = { list, byId: new Map(list.map((d) => [d.id, d])) };
  return table;
}

/** Every generator, in gallery order (built once, on first use). */
export function generatorDefs(): readonly GeneratorDef[] {
  return build().list;
}

export function generatorDef(id: string | null | undefined): GeneratorDef | undefined {
  return id ? build().byId.get(id) : undefined;
}

/** The gallery entry that stands for one of the original GENERATOR sources (a wave, drums …). */
export function legacyDef(source: string, wave?: string): GeneratorDef | undefined {
  return generatorDefs().find((d) => d.legacy && d.legacy.source === source && (source !== 'shape' || d.legacy.wave === wave));
}

const cloneValue = (v: ParamValue): ParamValue => (Array.isArray(v) ? [...v] : v && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) as ParamValue : v);

/** A setting's default. */
export function paramDefault(p: ParamDef): ParamValue {
  return cloneValue(p.default as ParamValue);
}

/** The value `v` as this setting can hold it, or undefined when it cannot (wrong type, not a choice it offers). */
export function coerceParam(p: ParamDef, v: unknown): ParamValue | undefined {
  switch (p.type) {
    case 'range': case 'int': {
      if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
      const x = Math.max(p.min, Math.min(p.max, v));
      return p.type === 'int' ? Math.round(x) : x;
    }
    case 'beats': case 'seed': return typeof v === 'number' && Number.isFinite(v) && (p.type === 'seed' || v > 0) ? v : undefined;
    case 'chips': return typeof v === 'string' && p.options.some(([o]) => o === v) ? v : undefined;
    case 'select': case 'pattern': case 'analysisLane': case 'track': return typeof v === 'string' ? v : undefined;
    case 'toggle': return typeof v === 'boolean' ? v : undefined;
    case 'steps': {
      if (!Array.isArray(v)) return undefined;
      const out = Array.from({ length: p.count }, (_, i) => { const x = v[i]; return typeof x === 'number' && Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : (p.default[i] ?? 0); });
      return out;
    }
    case 'curve': return v && typeof v === 'object' && !Array.isArray(v) && typeof (v as { kind?: unknown }).kind === 'string' ? cloneValue(v as ParamValue) : undefined;
  }
}

/** Every setting of a generator: what was saved where it still fits, the default everywhere else. */
export function resolveParams(def: GeneratorDef, saved?: Record<string, unknown> | null): GenParams {
  const out: GenParams = {};
  for (const p of def.params) {
    const v = saved ? coerceParam(p, saved[p.key]) : undefined;
    out[p.key] = v === undefined ? paramDefault(p) : v;
  }
  return out;
}

export const defaultParams = (def: GeneratorDef): GenParams => resolveParams(def, null);

/** Why a generator cannot run here, in plain words — or null when it can. */
export function unmetNeed(def: GeneratorDef, ctx: GenContext): string | null {
  for (const n of def.needs ?? []) {
    const why = needReason(n, ctx);
    if (why) return why;
  }
  return null;
}

function needReason(n: GenNeed, ctx: GenContext): string | null {
  switch (n) {
    case 'analysis': return ctx.A ? null : 'needs an analysed song — load one';
    case 'lyrics': return ctx.words.length ? null : 'no lyrics yet — transcribe the vocal stem in LYRICS';
    case 'track': return sourceLanes(ctx).length ? null : 'needs another KEYFRAMES lane with keys';
    case 'cues': return ctx.cues.length ? null : 'no cues on the CUE SHEET yet';
    case 'bands': return ctx.bands.some((b) => b.hits?.length) ? null : 'no band hits yet — add a band in ANALYSIS';
  }
}

/**
 * Run a generator over ctx.range and normalise what it makes: sorted, finite, 0…1, beats and values
 * on 1e-3, an explicit mode on every key but the last, the first key on `from` and the last on `to`
 * (so a REPLACE never leaves a gap), nothing outside. Deterministic — the same context and settings
 * always make the same keys. Empty when it has nothing to write (no hits in the range …).
 */
export function runGenerator(def: GeneratorDef, ctx: GenContext, params?: Record<string, unknown> | null): KfPoint[] {
  const from = Math.min(ctx.range.from, ctx.range.to), to = Math.max(ctx.range.from, ctx.range.to);
  if (!(to - from > 1e-9) || unmetNeed(def, ctx)) return [];
  let raw: KfPoint[];
  try { raw = def.run({ ...ctx, range: { from, to } }, resolveParams(def, params)); } catch { raw = []; }
  return raw.length ? normalizeKeys(raw, from, to) : [];
}

// ---------- a song made up for the gallery's thumbnails (and the tests) ----------

/**
 * A 120 → 150 BPM song, 18 beats long, with everything a generator can read: two sections, drums
 * on the beat, onsets, a few sung words, a source lane, cues and a band. Plain data.
 */
export function syntheticContext(range = { from: 0, to: 16 }): GenContext {
  const dur = 8;
  const n = dur * FPS;
  const tempoMap = [{ start: 0, bpm: 120 }, { start: 4, bpm: 150 }];
  const timing = { beatDur: 0.5, tempoMap };
  const beatT: number[] = [];
  for (let b = 0; ; b++) { const t = beatToSeconds(timing, b); if (b > 0 && t <= 0) break; if (t >= dur) break; beatT.push(t); }
  const curve = (f: (t: number) => number) => { const c = new Float32Array(n); for (let i = 0; i < n; i++) c[i] = Math.max(0, Math.min(1, f(i / FPS))); return c; };
  const near = (t: number) => Math.min(...beatT.map((x) => Math.abs(t - x)));
  const pulse = (t: number) => Math.exp(-near(t) * 12);
  const energy = curve((t) => 0.25 + 0.45 * (t / dur) + 0.25 * pulse(t));
  const C = { full: energy, low: curve((t) => 0.2 + 0.7 * pulse(t)), bass: curve((t) => 0.3 + 0.5 * pulse(t)), mid: energy, high: curve((t) => 0.4 + 0.3 * Math.sin(t * 5) ** 2), pitch: energy, energy, brightness: curve((t) => 0.3 + 0.4 * (t / dur)), vocal: curve((t) => (t > 1 && t < 3.5) || t > 5 ? 0.6 + 0.2 * Math.sin(t * 7) : 0.05), density: energy };
  const flux = curve((t) => 0.05 + 0.95 * pulse(t) * (Math.round(secondsToBeat(timing, t)) % 2 ? 0.55 : 1));
  const A = {
    dur, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux, bpm: 120, beatDur: 0.5, tempoMap,
    beats: beatT, downbeats: beatT.filter((_, i) => i % 4 === 0), totalBeats: secondsToBeat(timing, dur),
    events: {
      KICK: beatT.map((t, i) => ({ t, dur: 0.1, intensity: i % 2 ? 0.6 : 1, curve: [] })),
      SNARE: beatT.filter((_, i) => i % 2 === 1).map((t) => ({ t, dur: 0.1, intensity: 0.8, curve: [] })),
      HAT: beatT.map((t) => ({ t: t + 0.12, dur: 0.05, intensity: 0.5, curve: [] })),
    },
    allEvents: [], bassNotes: [],
    sections: [{ start: 0, end: 4, e: 0.3, name: 'A', color: '#7dd8ff' }, { start: 4, end: dur, e: 0.8, name: 'B', color: '#ff4d8f' }],
  } as unknown as Analysis;
  return {
    range, totalBeats: A.totalBeats, A,
    words: [{ s: 0.5, e: 0.9, p: 0.9 }, { s: 1.2, e: 1.5, p: 0.7 }, { s: 3, e: 3.6 }, { s: 5, e: 5.4, p: 0.8 }, { s: 6.1, e: 6.8 }],
    tracks: [
      { id: 'syn-src', name: 'source', addr: '', color: '#7dd8ff', smooth: true, keys: [[0, 0.2, 'smooth'], [4, 0.9, 'linear'], [8, 0.4, 'easeout'], [12, 1, 'stepped'], [14, 0.3, 'smooth'], [16, 0.6]] },
      { id: 'syn-target', name: 'target', addr: '', color: '#ff4d8f', smooth: true, keys: [] },
    ],
    targetId: 'syn-target',
    cues: [{ t: 1, name: 'A' }, { t: 3.5, name: 'B' }, { t: 6, name: 'C' }],
    bands: [{ id: 'syn-b1', name: 'Kick band', hits: beatT.filter((_, i) => i % 2 === 0) }],
    beatToSeconds: (b) => beatToSeconds(A, b),
    secondsToBeat: (s) => secondsToBeat(A, s),
    behavior: (ask) => ({ curve: curve((t) => (ask.lane === 'KICK' || ask.lane === 'SNARE' || ask.lane === 'HAT' ? pulse(t) : 0.2 + 0.6 * pulse(t))), stepped: ask.behavior === 'Step Sequence' }),
  };
}

// ---------- thumbnails ----------

let thumbCtx: GenContext | null = null;
const thumbs = new Map<string, string>();
export const THUMB_W = 64;
export const THUMB_H = 22;

/**
 * A generator's defaults on the synthetic 16-beat song, as an SVG path in a THUMB_W × THUMB_H box
 * (holds and cuts drawn square). Computed once per id.
 */
export function thumbnailPath(id: string): string {
  const hit = thumbs.get(id);
  if (hit != null) return hit;
  const def = generatorDef(id);
  let path = '';
  if (def) {
    thumbCtx ??= syntheticContext();
    const keys = runGenerator(def, thumbCtx, null);
    path = keysPath(keys, 0, 16, THUMB_W, THUMB_H);
  }
  thumbs.set(id, path);
  return path;
}

/** Keys over [from, to] as an SVG path in a w × h box (value 1 at the top, 2 px of air). */
export function keysPath(keys: readonly KfPoint[], from: number, to: number, w: number, h: number): string {
  if (!keys.length || !(to > from)) return '';
  const X = (b: number) => (((b - from) / (to - from)) * w).toFixed(1);
  const Y = (v: number) => (2 + (1 - v) * (h - 4)).toFixed(1);
  let d = `M${X(keys[0][0])} ${Y(keys[0][1])}`;
  for (let i = 0; i + 1 < keys.length; i++) {
    const [b0, , m] = keys[i], [b1, v1] = keys[i + 1];
    if (m === 'stepped') { d += `H${X(b1)}V${Y(v1)}`; continue; }
    if (!m || m === 'linear' || b1 - b0 < 1e-9) { d += `L${X(b1)} ${Y(v1)}`; continue; }
    const seg = [keys[i], keys[i + 1]];
    for (let s = 1; s <= 8; s++) { const b = b0 + ((b1 - b0) * s) / 8; d += `L${X(b)} ${Y(sampleKeys(seg, b, false))}`; }
  }
  return d;
}

