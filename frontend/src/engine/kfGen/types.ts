/**
 * GENERATOR registry — the shapes of things. A generator is a pure function from a plain-data
 * context (the range, the song's analysis, its lyrics, lanes, cues and bands, all passed in) and
 * its settings to keys. Nothing in engine/kfGen reads a store, the DOM or `E`: generator.ts builds
 * the context from the live app, the gallery builds a synthetic one for its thumbnails, the tests
 * build their own.
 */
import type { Analysis } from '../analysis';
import type { CurvePayload } from '../curveTypes';
import type { KfPoint, KfTrack } from '../state';

export type GenCategory = 'WAVES' | 'ENVELOPES' | 'RHYTHM' | 'SONG' | 'AUDIO' | 'MATH' | 'LANES';
export const GEN_CATEGORIES: readonly GenCategory[] = ['WAVES', 'ENVELOPES', 'RHYTHM', 'SONG', 'AUDIO', 'MATH', 'LANES'];

/** What a generator reads besides its own settings — a gallery tile whose needs are unmet is greyed with the reason. */
export type GenNeed = 'analysis' | 'lyrics' | 'track' | 'cues' | 'bands';

export type ParamValue = number | boolean | string | number[] | CurvePayload;
export type GenParams = Record<string, ParamValue>;

export type ParamOption = readonly [value: string, label: string];

interface ParamBase {
  key: string;
  label: string;
  /** a line under the control (or its tooltip) in plain words */
  hint?: string;
  /** shown only when this says so (a pulse's width only for PULSE …) */
  show?: (p: GenParams) => boolean;
}

export type ParamDef =
  | (ParamBase & { type: 'range'; default: number; min: number; max: number; step: number; fmt?: (v: number) => string })
  | (ParamBase & { type: 'int'; default: number; min: number; max: number; fmt?: (v: number) => string })
  /** a length in beats picked from chips (1/16 … 64) */
  | (ParamBase & { type: 'beats'; default: number; options: readonly number[]; fmt?: (v: number) => string })
  | (ParamBase & { type: 'chips'; default: string; options: readonly ParamOption[] })
  /** a dropdown; its options can depend on the context (a song's bands) */
  | (ParamBase & { type: 'select'; default: string; options: readonly ParamOption[] | ((ctx: GenContext) => readonly ParamOption[]) })
  | (ParamBase & { type: 'toggle'; default: boolean })
  | (ParamBase & { type: 'seed'; default: number })
  /** a bar editor: `count` values 0–1 */
  | (ParamBase & { type: 'steps'; default: readonly number[]; count: number })
  /** a rhythm as text: x = hit, - = keep going, . = rest */
  | (ParamBase & { type: 'pattern'; default: string })
  | (ParamBase & { type: 'curve'; default: CurvePayload })
  /** an analysis lane (ENERGY, VOCAL, LOW …) */
  | (ParamBase & { type: 'analysisLane'; default: string })
  /** another KEYFRAMES lane, by id ('' = the first other lane with keys) */
  | (ParamBase & { type: 'track'; default: string });

export type ParamType = ParamDef['type'];

/** A lyric word as the generators need it: song seconds and a confidence. */
export interface GenWord { s: number; e: number; p?: number }
export interface GenCue { t: number; name: string }
export interface GenBand { id: string; name: string; hits?: readonly number[] }

/** What a CURVE LAB behaviour bakes from: its processed curve (analysis FPS) and whether it is a step sequence. */
export interface GenBehaviorCurve { curve: Float32Array; stepped: boolean }
export interface GenBehaviorAsk { lane: string; behavior: string; easing: string }

export interface GenContext {
  /** the beats the keys cover (from ≤ to) */
  range: { from: number; to: number };
  totalBeats: number;
  A: Analysis | null;
  /** the song's sung words, flattened (LYRICS) */
  words: readonly GenWord[];
  /** the song's KEYFRAMES lanes (read only) */
  tracks: readonly KfTrack[];
  /** the lane the keys are for — never a source of LANES generators */
  targetId: string | null;
  /** CUE SHEET cues (song seconds) */
  cues: readonly GenCue[];
  /** ANALYSIS bands with their hits (song seconds) */
  bands: readonly GenBand[];
  beatToSeconds(b: number): number;
  secondsToBeat(s: number): number;
  /** a CURVE LAB behaviour of a lane, as the app computes it (null when it cannot: no song) */
  behavior?(ask: GenBehaviorAsk): GenBehaviorCurve | null;
}

export interface GeneratorDef {
  id: string;
  name: string;
  category: GenCategory;
  /** one line in plain words: what it makes */
  blurb: string;
  params: readonly ParamDef[];
  needs?: readonly GenNeed[];
  /**
   * The GENERATOR sources that existed before the gallery. Picking one sets `gen` null and
   * `source` (+ `shape.wave`), so the old path runs exactly as it always did.
   */
  legacy?: { source: 'shape' | 'drums' | 'analysis' | 'lyrics' | 'behavior'; wave?: string };
  /** keys over ctx.range — runGenerator normalises what comes back, so a generator may overshoot the range */
  run(ctx: GenContext, p: GenParams): KfPoint[];
}

export type ModKind = 'shift' | 'reverse' | 'swing' | 'humanize' | 'invert' | 'fade' | 'quantize' | 'clamp' | 'smooth' | 'thin';

/** A modifier as the GENERATOR keeps it: switched on or off, with its own settings (remembered per generator). */
export interface ModifierSpec { kind: ModKind; on: boolean; p: GenParams }

export interface ModifierDef { kind: ModKind; name: string; blurb: string; params: readonly ParamDef[] }
