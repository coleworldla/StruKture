import { secondsToBeat, beatToSeconds } from './tempoMap';
/**
 * GENERATOR — companion to KEYFRAMES. Pick a generator from the gallery (engine/kfGen: waves,
 * envelopes, rhythms, the song's own structure, the audio, maths, other lanes), shape it with its
 * settings and the MODIFIERS, and write it into a lane over a beat range in one stroke. Everything
 * lands as ordinary keys, so it stays editable and Ctrl-Z undoes it.
 *
 * The first GENERATOR sources are still here exactly as they were: a tempo-locked shape (sine,
 * square, saw, triangle, pulse, random, bounce, step), an envelope per analysed drum hit or sung
 * word, an analysis lane, or a CURVE LAB behaviour (Envelope Follow, Beat Pulse, Transient Pulse,
 * Section Ramp, Marker Ramp, Step Sequence, Manual Envelope — with the lane's easing and event
 * shape). `gen` null = one of those (`source`); a gallery id = the registry.
 */
import { create } from 'zustand';
import { E, type KfPoint, type KfTrack } from './state';
import { FPS, type Analysis } from './analysis';
import { cfg, processed, rawCurve } from './curves';
import { bumpKeyframes } from './keyframes';
import { discardLastUndo, pushUndo, totalBeats } from './notes';
import { now, useTransport } from './clock';
import { useApp } from '@/store/app';
import { log } from '@/log/log';
import { allWords, songLyrics } from './lyrics';
import type { Lyrics } from './lyricsTypes';
import type { CurvePayload } from './curveTypes';
import { activeKfRange, kfRangeValid, kfUi, pruneKfSelection, rangeLabelOf, selectedKeys, selectKeys, type KfRange } from './drawKf';
import { sectionIndexAtRaw, sectionSpans, snapEdge, type SectionSpan } from './kfGen/anchors';
import { nearestDownbeat } from './kfSnap';
import { MIN_SPAN_BEATS } from './kfGen/span';
import { DEFAULT_DRUMS, DEFAULT_SHAPE, drumKeys, frameCurveKeys, shapeKeys, wordEnvelopeKeys, type DrumSpec, type GenRange, type ShapeSpec, type Wave } from './kfGen/legacy';
import { generatorDef, resolveParams, runGenerator, unmetNeed } from './kfGen/registry';
import { activeModifiers, applyModifiers, modifierDef } from './kfGen/modifiers';
import { blendKeys, type BlendResult, type GenBlend } from './kfGen/blend';
import { normalizeKeys } from './kfGen/util';
import { BEHAVIOR_LANES } from './kfGen/audio';
import { noteRecentGenerator } from './kfGen/gallery';
import type { GenContext, GenParams, ModifierSpec, ModKind } from './kfGen/types';
import { refuseLocked } from './kfGroups';

// the original shapes live in kfGen/legacy.ts (so the gallery can run them without the app) — same names here as always
export { WAVES, DEFAULT_SHAPE, DEFAULT_DRUMS, noise, waveValue, shapeKeys, drumKeys, compress } from './kfGen/legacy';
export type { Wave, ShapeSpec, DrumSpec, GenRange } from './kfGen/legacy';
export type { GenBlend } from './kfGen/blend';

export interface AnalysisSpec { lane: string; everyBeats: number }

/** GENERATOR › BEHAVIOR: bake a CURVE LAB behaviour of a lane into keys. */
export interface BehaviorSpec {
  /** CURVE LAB lane (curve lanes or KICK / SNARE / HAT) */
  lane: string;
  /** 'lane' = the behaviour set in CURVE LAB, or one of BEHAVIORS */
  behavior: string;
  /** 'lane' = the easing set in CURVE LAB, or an easing / recipe name */
  easing: string;
  min: number;
  max: number;
  /** key tolerance: points closer than this to a straight line are dropped (fine → many keys) */
  detail: number;
}

/**
 * Where the keys go: the whole song, the loop, the playhead's section, the KEYFRAMES range [0.25.0], a custom
 * span, the span of the KEYFRAMES selection, or the beats KEYFRAMES shows right now.
 */
export type RangeMode = 'song' | 'loop' | 'section' | 'range' | 'custom' | 'selection' | 'view';
export type GenSource = 'shape' | 'drums' | 'analysis' | 'lyrics' | 'behavior';

export interface GenState {
  source: GenSource;
  shape: ShapeSpec;
  drums: DrumSpec;
  analysis: AnalysisSpec;
  behavior: BehaviorSpec;
  rangeMode: RangeMode;
  custom: GenRange;
  /** replace keys inside the range, add / multiply the shape onto the existing curve, or keep the higher / lower of the two */
  blend: GenBlend;
  /** a GENERATOR from the gallery (engine/kfGen), or null = the `source` above exactly as it always was */
  gen: string | null;
  /** each gallery generator's own settings, by id (what is not set here is the generator's default) */
  params: Record<string, Record<string, unknown>>;
  /** the MODIFIERS of the generator in use (they run in kfGen/modifiers MOD_ORDER, whatever order this is) */
  mods: ModifierSpec[];
  /** every generator's modifiers, by id — picking a generator brings its own back */
  modsBy: Record<string, ModifierSpec[]>;
  rev: number;
}

export const DEFAULT_BEHAVIOR = (): BehaviorSpec => ({ lane: 'ENERGY', behavior: 'lane', easing: 'lane', min: 0, max: 1, detail: 0.01 });

export const useGenerator = create<GenState>(() => ({
  source: 'shape', shape: DEFAULT_SHAPE(), drums: DEFAULT_DRUMS(), analysis: { lane: 'ENERGY', everyBeats: 2 }, behavior: DEFAULT_BEHAVIOR(), rangeMode: 'section', custom: { from: 0, to: 16 }, blend: 'replace',
  gen: null, params: {}, mods: [], modsBy: {}, rev: 0,
}));

/** Detached settings for automation: use the panel's original-source dispatch without changing its controls. */
export function generatorRequestState(id: string, params: GenParams): GenState {
  const def = generatorDef(id);
  if (!def) throw new Error(`unknown generator: ${id}`);
  const state: GenState = {
    source: 'shape', shape: DEFAULT_SHAPE(), drums: DEFAULT_DRUMS(), analysis: { lane: 'ENERGY', everyBeats: 2 },
    behavior: DEFAULT_BEHAVIOR(), rangeMode: 'section', custom: { from: 0, to: 16 }, blend: 'replace',
    gen: id, params: { [id]: params }, mods: [], modsBy: {}, rev: 0,
  };
  if (def.legacy) {
    state.gen = null;
    state.source = def.legacy.source;
    if (def.legacy.source === 'shape') state.shape = { ...state.shape, ...params, wave: def.legacy.wave as Wave };
    else if (def.legacy.source === 'drums' || def.legacy.source === 'lyrics') state.drums = { ...state.drums, ...params };
    else if (def.legacy.source === 'analysis') state.analysis = { ...state.analysis, ...params };
    else state.behavior = { ...state.behavior, ...params };
  }
  return state;
}

export function updateGenerator(patch: Partial<Omit<GenState, 'rev'>>): void {
  useGenerator.setState((s) => {
    const next = { ...s, ...patch, rev: s.rev + 1 };
    // choosing one of the original sources is choosing it in the gallery: it takes over from a gallery generator
    if ('source' in patch && !('gen' in patch)) next.gen = null;
    // … and the generator left behind keeps its modifiers, the one chosen gets its own back
    const was = activeGenId(s), now = activeGenId(next);
    if (was !== now && !('mods' in patch)) { next.modsBy = { ...s.modsBy, [was]: s.mods }; next.mods = next.modsBy[now] ?? []; }
    return next;
  });
}
export function updateShape(patch: Partial<ShapeSpec>): void {
  useGenerator.setState((s) => ({ shape: { ...s.shape, ...patch }, rev: s.rev + 1 }));
}
export function updateDrums(patch: Partial<DrumSpec>): void {
  useGenerator.setState((s) => ({ drums: { ...s.drums, ...patch }, rev: s.rev + 1 }));
}
export function updateAnalysisSpec(patch: Partial<AnalysisSpec>): void {
  useGenerator.setState((s) => ({ analysis: { ...s.analysis, ...patch }, rev: s.rev + 1 }));
}
export function updateBehaviorSpec(patch: Partial<BehaviorSpec>): void {
  useGenerator.setState((s) => ({ behavior: { ...s.behavior, ...patch }, rev: s.rev + 1 }));
}

// ---------- the gallery: which generator, its settings, its modifiers ----------

/** The gallery id of what the GENERATOR is set to: a registry generator, or the original source (a wave's own name). */
export function activeGenId(st: Pick<GenState, 'gen' | 'source' | 'shape'> = useGenerator.getState()): string {
  return st.gen ?? (st.source === 'shape' ? st.shape.wave : st.source);
}

/**
 * Pick a generator from the gallery. One of the original sources (a wave, DRUMS, LYRICS, ANALYSIS,
 * BEHAVIOR) sets `gen` null and `source` (+ the wave), so the old path runs exactly as it always did.
 * The modifiers of the generator left behind are kept for it; the picked one gets its own back.
 */
export function pickGenerator(id: string): boolean {
  const def = generatorDef(id);
  if (!def) return false;
  useGenerator.setState((s) => {
    const modsBy = { ...s.modsBy, [activeGenId(s)]: s.mods };
    const mods = modsBy[id] ?? [];
    if (def.legacy) {
      const shape = def.legacy.source === 'shape' && def.legacy.wave ? { ...s.shape, wave: def.legacy.wave as Wave } : s.shape;
      return { gen: null, source: def.legacy.source, shape, modsBy, mods, rev: s.rev + 1 };
    }
    return { gen: id, modsBy, mods, rev: s.rev + 1 };
  });
  return true;
}

/** Change some settings of a gallery generator (kept per generator). */
export function updateParams(id: string, patch: Record<string, unknown>): void {
  useGenerator.setState((s) => ({ params: { ...s.params, [id]: { ...(s.params[id] ?? {}), ...patch } }, rev: s.rev + 1 }));
}

/** A generator's settings as its controls show them — for an original source, read from its spec (st.shape, st.drums …). */
export function paramsFor(id: string, st: GenState = useGenerator.getState()): GenParams {
  const def = generatorDef(id);
  if (!def) return {};
  const src = def.legacy?.source;
  const saved = src === 'shape' ? st.shape : src === 'drums' || src === 'lyrics' ? st.drums : src === 'analysis' ? st.analysis : src === 'behavior' ? st.behavior : st.params[id];
  return resolveParams(def, saved as unknown as Record<string, unknown> | undefined);
}

/** Set one setting of a generator — an original source's goes into its spec, so everything that reads it (LYRICS › KEYS …) sees it. */
export function setGenParam(id: string, key: string, value: unknown): void {
  const def = generatorDef(id);
  if (!def) return;
  const src = def.legacy?.source;
  const patch = { [key]: value };
  if (src === 'shape') updateShape(patch as Partial<ShapeSpec>);
  else if (src === 'drums' || src === 'lyrics') updateDrums(patch as Partial<DrumSpec>);
  else if (src === 'analysis') updateAnalysisSpec(patch as Partial<AnalysisSpec>);
  else if (src === 'behavior') updateBehaviorSpec(patch as Partial<BehaviorSpec>);
  else updateParams(id, patch);
}

/**
 * A CURVE LAB shape dropped on the GENERATOR: WAVES › CURVE repeats it once per cycle. A behaviour
 * picks BEHAVIOR with that lane instead (it is not a 0–1 shape) — see pickBehaviorLane.
 */
export function setCurveParam(p: CurvePayload): void {
  if (p.kind === 'behavior') { pickBehaviorLane(p.lane); return; }
  pickGenerator('curve');
  updateParams('curve', { shape: JSON.parse(JSON.stringify(p)) as CurvePayload });
}

/** Whether BEHAVIOR can bake this CURVE LAB lane (the curve lanes and KICK / SNARE / HAT — not LYRICS). */
export function isBehaviorLane(lane: string): boolean {
  return BEHAVIOR_LANES.includes(lane);
}

/**
 * A CURVE LAB behaviour (the ⠿ over its preview) dropped on the GENERATOR: BEHAVIOR on that lane,
 * baked exactly as CURVE LAB shapes it — its own behaviour and easing, 0–1, normal detail — whatever
 * GENERATOR › BEHAVIOR was set to before, so it is the same bake the drop on a KEYFRAMES lane makes.
 * A lane BEHAVIOR cannot bake is refused with a log line (false), and nothing changes.
 */
export function pickBehaviorLane(lane: string): boolean {
  if (!isBehaviorLane(lane)) {
    log('warn', 'generator', `${lane} is not a lane BEHAVIOR bakes (${BEHAVIOR_LANES.join(' · ')}) — nothing changed`);
    return false;
  }
  pickGenerator('behavior');
  updateBehaviorSpec({ ...DEFAULT_BEHAVIOR(), lane });
  return true;
}

/** Switch a modifier on or off, or change its settings (remembered for the generator in use). */
export function setModifier(kind: ModKind, patch: { on?: boolean; p?: GenParams }): void {
  if (!modifierDef(kind)) return;
  useGenerator.setState((s) => {
    const cur = s.mods.find((m) => m.kind === kind) ?? { kind, on: false, p: {} };
    const next: ModifierSpec = { kind, on: patch.on ?? cur.on, p: { ...cur.p, ...(patch.p ?? {}) } };
    const mods = [...s.mods.filter((m) => m.kind !== kind), next];
    return { mods, modsBy: { ...s.modsBy, [activeGenId(s)]: mods }, rev: s.rev + 1 };
  });
}

/** Every modifier off (their settings are kept). */
export function clearModifiers(): void {
  useGenerator.setState((s) => {
    const mods = s.mods.map((m) => ({ ...m, on: false }));
    return { mods, modsBy: { ...s.modsBy, [activeGenId(s)]: mods }, rev: s.rev + 1 };
  });
}

/**
 * What the registry's generators read, from the live app: the range, the song's analysis, lyrics,
 * lanes, cues and bands (plain data — kfGen never reads a store). `target` is the lane the keys are for.
 * With no range (RANGE and no KEYFRAMES range) the whole song stands in, for what the gallery says of a generator.
 */
export function genContext(range: GenRange = currentRange() ?? songRange(), target: KfTrack | undefined = kf.findTrack(useApp.getState().kfSel)): GenContext {
  const A = E.A;
  const timing = A ?? { beatDur: 0.5 };
  const l = A ? songLyrics() : undefined;
  return {
    range: { from: Math.min(range.from, range.to), to: Math.max(range.from, range.to) },
    totalBeats: totalBeats(),
    A,
    words: l ? allWords(l) : [],
    tracks: E.kfTracks,
    targetId: target?.id ?? null,
    cues: E.cues,
    bands: E.bands,
    beatToSeconds: (b) => beatToSeconds(timing, b),
    secondsToBeat: (s) => secondsToBeat(timing, s),
    behavior: (ask) => {
      if (!E.A) return null;
      const spec = { ...DEFAULT_BEHAVIOR(), ...ask };
      return { curve: behaviorCurve(spec), stepped: behaviorConfig(spec).behavior === 'Step Sequence' };
    },
  };
}

// ---------- lyrics: an envelope per sung word (same shaping as drums) ----------

export function wordKeys(l: Lyrics, spec: DrumSpec, range: GenRange, timing: number | Analysis): KfPoint[] {
  return wordEnvelopeKeys(allWords(l), spec, range, timing);
}

// ---------- analysis lane ----------

const r3 = (b: number) => Math.round(b * 1000) / 1000;

export function analysisKeys(A: Analysis, spec: AnalysisSpec, range: GenRange): KfPoint[] {
  const raw = rawCurve(spec.lane) || A.C.energy;
  const from = Math.min(range.from, range.to);
  const to = Math.max(range.from, range.to);
  const every = Math.max(0.25, spec.everyBeats);
  const out: KfPoint[] = [];
  const at = (b: number) => Math.round(raw[Math.min(raw.length - 1, Math.max(0, Math.round(beatToSeconds(A, b) * FPS)))] * 100) / 100;
  for (let b = from; b <= to + 1e-9; b += every) out.push([r3(Math.min(b, to)), at(Math.min(b, to))]);
  // always a key on the range's end: stopping at the last whole EVERY left a gap a REPLACE would open up
  if (out.length && out[out.length - 1][0] < r3(to)) out.push([r3(to), at(to)]);
  return out;
}

// ---------- CURVE LAB behaviour ----------

/** The behaviour / easing the spec resolves to for its lane ('lane' = as set in CURVE LAB). */
export function behaviorConfig(spec: BehaviorSpec) {
  const c = cfg(spec.lane);
  return { ...c, behavior: spec.behavior === 'lane' ? c.behavior : spec.behavior, easing: spec.easing === 'lane' ? c.easing : spec.easing };
}

/**
 * The lane's processed curve (analysis FPS) exactly as CURVE LAB computes it —
 * including its blend layer when the lane is the one selected there.
 */
export function behaviorCurve(spec: BehaviorSpec): Float32Array {
  const app = useApp.getState();
  return processed(spec.lane, { lane: app.blendLane, mode: app.blendMode, amt: app.blendAmt }, app.selLane, behaviorConfig(spec));
}

/**
 * Keys for a behaviour over `[from, to]` beats: every analysis frame in the
 * range is sampled, mapped into min–max and compressed to its corners, so
 * pulses keep their peaks and flat stretches cost one key. Step Sequence
 * writes stepped keys; everything else linear.
 */
export function behaviorKeys(A: Analysis, spec: BehaviorSpec, range: GenRange, curve: Float32Array = behaviorCurve(spec)): KfPoint[] {
  const from = Math.min(range.from, range.to);
  const to = Math.max(range.from, range.to);
  if (to - from <= 0 || !curve.length) return [];
  return frameCurveKeys(A, curve, spec, range, behaviorConfig(spec).behavior === 'Step Sequence');
}

// ---------- range + apply ----------

/** RANGE with no KEYFRAMES range: nothing is previewed or written, and this says why [0.25.0]. */
export const NO_KF_RANGE = 'no range in KEYFRAMES — double-click a section in the band';

/** The whole song on the 1e-3 grid: its last grid beat (a tempo-mapped song ends between two — nothing goes past it). */
function songRange(): GenRange {
  return { from: 0, to: Math.max(0, Math.floor(totalBeats() * 1000 + 1e-6) / 1000) };
}

/**
 * The KEYFRAMES range as the GENERATOR reads it to draw (the panel, its caption, the preview): a range made on another
 * timing reads as none, and nothing is let go here. APPLY, an action, goes through activeKfRange first — that lets go
 * of such a range and says so in the log — so both read the same range.
 */
function liveKfRange(): KfRange | null {
  const r = kfUi.range;
  return kfRangeValid(r) ? r : null;
}

/**
 * A section by its index in A.sections (−1 in the pickup before the first) as its span — a merged (empty) one gives the
 * span that absorbed it, the next one with room; null when there is none.
 */
function spanOfIndex(spans: readonly SectionSpan[], i: number): SectionSpan | null {
  for (let j = Math.max(0, i); j < spans.length; j++) if (!spans[j].empty) return spans[j];
  return null;
}

/** A playhead this close before a section's claim is on it: it landed there through seconds (a seek to a bar line). */
const CLAIM_EPS = 1e-6;

/**
 * The index of the section that CLAIMS the playhead at `beat` [0.25.0 review M4], or −1 in the pickup before the first:
 * section i claims from the EARLIER of its own start and its bar line — the downbeat KEYFRAMES draws it on
 * (kfSnap.nearestDownbeat, where PgUp / PgDn seek) or that downbeat on the key grid (its span's `from`, where
 * Shift+PgUp / PgDn and the band's range seek) — up to where the next section's claim starts. So a seek to a section's
 * own start (TIMELINE's chips, PERFORM's list, the section overlay: review M3) and a seek to its bar line (KEYFRAMES'
 * section jumps: M4) both name THAT section, wherever SNAP put its bar line — before its start (OUTRO starting 1.6
 * beats after its bar line) or after it (CHORUS 2 starting 0.4 beat before). With SNAP off a section's bar line is its
 * own time: the raw section, exactly as before (sectionIndexAtRaw). Sections without a start claim nothing. O(sections).
 */
function claimedSectionIndex(A: Analysis, spans: readonly SectionSpan[], beat: number, snap: boolean): number {
  if (!snap) return sectionIndexAtRaw(A, beat);
  let idx = -1, at = -Infinity;
  (A.sections ?? []).forEach((s, i) => {
    const raw = Number.isFinite(s.start) ? secondsToBeat(A, s.start) : NaN;
    if (!Number.isFinite(raw)) return;
    const claim = Math.min(raw, nearestDownbeat(A, raw), spans[i]?.from ?? raw);
    // the latest claim at or before the playhead (the later section on a tie, as sectionIndexAtRaw)
    if (claim <= beat + CLAIM_EPS && claim >= at) { idx = i; at = claim; }
  });
  return idx;
}

/**
 * What a range mode resolved to: its beats (null — nothing to write: RANGE with no KEYFRAMES range), the line naming
 * it where the beats do not say it all (the KEYFRAMES range, the section), what stands in for what the mode is still
 * missing, and whether it IS the KEYFRAMES range (RANGE, or SELECTION with no keys selected) — APPLY then leaves the
 * selection empty, so the range stays (a range and a key selection never exist together).
 */
interface ResolvedRange { range: GenRange | null; info: string | null; fallback: string | null; kfRange: boolean }

function resolveRange(state: GenState): ResolvedRange {
  const A = E.A;
  const tb = totalBeats();
  const song = songRange();
  const end = song.to;
  const on = (a: number, b: number): GenRange => {
    const lo = Math.max(0, Math.min(end, r3(Math.min(a, b))));
    return { from: lo, to: Math.max(lo, Math.min(end, r3(Math.max(a, b)))) };
  };
  const plain = (range: GenRange | null, fallback: string | null = null): ResolvedRange => ({ range, info: null, fallback, kfRange: false });
  const kfr = (r: KfRange, head: string): ResolvedRange => ({ range: on(r.from, r.to), info: `${head} · ${rangeLabelOf(r, A)}`, fallback: null, kfRange: true });
  if (!A) return plain(state.rangeMode === 'range' ? null : song);
  switch (state.rangeMode) {
    case 'loop': {
      // the loop points on their bar lines with SNAP (G) — snapEdge, the rule a section edge follows; off: their own times
      const t = useTransport.getState();
      if (!(t.loopA != null && t.loopB != null && t.loopB > t.loopA)) return plain(song, 'set loop points with I / O first — whole song until then');
      const a = secondsToBeat(A, t.loopA), b = secondsToBeat(A, t.loopB);
      if (!useApp.getState().kfSnap) return plain(on(a, b));
      const snapped = on(snapEdge(A, a, true), snapEdge(A, b, true));
      // a loop inside one bar would snap to a single bar line: it keeps its own time instead, and says so
      if (Math.round((snapped.to - snapped.from) * 1000) >= Math.round(MIN_SPAN_BEATS * 1000)) return plain(snapped);
      return plain(on(a, b), 'the loop is shorter than its bar — SNAP left it at its own time');
    }
    case 'section': {
      // the section that CLAIMS the playhead (claimedSectionIndex) — written on its bar with SNAP (sectionSpans). A section
      // jump lands on a section's own start (TIMELINE's chips, PERFORM's list, the section overlay) or on its bar line
      // (KEYFRAMES' PgUp / PgDn, Shift+PgUp / PgDn), and either names that section: by its own time alone, 'click CHORUS
      // 2, APPLY' wrote DROP where the bar line comes after the start [0.25.0 review M3]; by the section drawn under the
      // playhead alone, Shift+PgDn to OUTRO then APPLY wrote CHORUS 2 where it comes before [review M4]. The pickup
      // before the first section gives the first one.
      const snap = useApp.getState().kfSnap;
      const spans = sectionSpans(A, snap);
      const s = spanOfIndex(spans, claimedSectionIndex(A, spans, secondsToBeat(A, now()), snap));
      if (!s) return plain(song);
      return { range: on(s.from, s.to), info: `SECTION · ${rangeLabelOf({ from: s.from, to: s.to, label: s.name }, A)}`, fallback: null, kfRange: false };
    }
    case 'range': {
      const r = liveKfRange();
      return r ? kfr(r, 'RANGE') : plain(null, NO_KF_RANGE);
    }
    case 'custom': return plain(on(state.custom.from, state.custom.to));
    case 'selection': {
      // the span from the first selected key to the last (two keys or more on different beats); with none, the
      // KEYFRAMES range when there is one (no key can be selected beside it); the whole song until then
      const [lo, hi] = selectionSpan();
      if (hi - lo > 1e-6) return plain(on(lo, hi));
      const r = liveKfRange();
      return r ? kfr(r, 'SELECTION → RANGE') : plain(song, 'select two keys or more in KEYFRAMES — whole song until then');
    }
    case 'view': {
      const from = Math.max(0, Math.min(tb, E.kfOff));
      const to = Math.min(tb, E.kfOff + tb / Math.max(1e-6, E.kfZoom || 1));
      return plain(to - from > 1e-6 ? on(from, to) : song);
    }
    default: return plain(song);
  }
}

/**
 * The beat range the current mode points at (song, loop, the playhead's section, the KEYFRAMES range, custom, the
 * KEYFRAMES selection or view) — both ends on the 1e-3 grid the keys are written to, and never past the song's end
 * (its last grid beat: a tempo-mapped song ends between two). What counts as inside the range and where its keys are
 * written then agree (generator-2). SECTION and LOOP sit on the bar lines with SNAP (G) [0.25.0]. Null for RANGE with
 * no KEYFRAMES range: previewKeys is then empty and APPLY writes nothing (emptyReason says why).
 */
export function currentRange(state = useGenerator.getState()): GenRange | null {
  return resolveRange(state).range;
}

/**
 * The line that names the range where its beats do not say it all [0.25.0]: 'RANGE · CHORUS 2 · bars 33–40',
 * 'SELECTION → RANGE · CHORUS 2 · bars 33–40' (no keys selected: the KEYFRAMES range stands in), 'SECTION · CHORUS 2
 * · bars 33–40'; null for the other modes.
 */
export function rangeInfo(state = useGenerator.getState()): string | null {
  return resolveRange(state).info;
}

function selectionSpan(): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (const k of selectedKeys()) { if (k[0] < lo) lo = k[0]; if (k[0] > hi) hi = k[0]; }
  return [lo, hi];
}

/**
 * What the range mode is still missing (loop points, a selection — the whole song stands in until then; a KEYFRAMES
 * range — nothing is written until then), or what SNAP could not do with it, or null.
 */
export function rangeFallback(state = useGenerator.getState()): string | null {
  return resolveRange(state).fallback;
}

/** What one of the original sources makes, exactly as it always did. */
function legacySourceKeys(state: GenState, range: GenRange): KfPoint[] {
  const A = E.A;
  if (state.source === 'shape') return shapeKeys(state.shape, range);
  if (!A) return [];
  if (state.source === 'drums') return drumKeys(A, state.drums, range);
  if (state.source === 'lyrics') { const l = songLyrics(); return l ? wordKeys(l, state.drums, range, A) : []; }
  if (state.source === 'behavior') return behaviorKeys(A, state.behavior, range);
  return analysisKeys(A, state.analysis, range);
}

/**
 * The keys the source (or gallery generator) makes, before the modifiers — normalised the way the
 * gallery's are (generator-7): the original sources' keys given the mode the target lane played them
 * with when they had none (smooth, or linear on a linear lane: what they always played as), cut to
 * the range, the first on its start and the last on its end, so a REPLACE never leaves a gap.
 */
function sourceKeys(state: GenState, range: GenRange, target?: KfTrack): KfPoint[] {
  if (state.gen != null) {
    const def = generatorDef(state.gen);
    return def ? runGenerator(def, genContext(range, target), state.params[state.gen]) : [];
  }
  const raw = legacySourceKeys(state, range);
  if (!raw.length) return raw;
  const dflt = target?.smooth === false ? 'linear' : 'smooth';
  return normalizeKeys(raw.map((k, i): KfPoint => (k[2] || i === raw.length - 1 ? k : [k[0], k[1], dflt])), range.from, range.to);
}

/**
 * More keys than this and the GENERATOR writes none: a lane that heavy cannot be edited, played or
 * exported sensibly (and the preview would stall). emptyReason says so.
 */
export const GEN_KEY_CAP = 200000;
let overCap: { state: GenState; n: number } | null = null;

/**
 * Keys the current settings would produce (preview + apply): the source, then the MODIFIERS that
 * are on. With none on, the source's keys come back untouched. `target` = the lane they are for
 * (a LANES generator never reads it; an original source's keys without a mode play with its default).
 * The modifiers are handed the song, so SWING phases its pairs from its grid, Beat-1 anchors and all —
 * handed nothing, the pairs counted from beat 0, and after a marker that moved the half-beats to x.4 / x.9
 * the hit ON the beat was the one pushed late, in the preview and in what APPLY wrote.
 * Nothing (and emptyReason says why) past GEN_KEY_CAP keys, or with no range (RANGE and no KEYFRAMES range).
 */
export function previewKeys(state = useGenerator.getState(), range: GenRange | null = currentRange(state), target: KfTrack | undefined = kf.findTrack(useApp.getState().kfSel)): KfPoint[] {
  overCap = null;
  if (!range) return [];
  let keys = sourceKeys(state, range, target);
  if (keys.length > GEN_KEY_CAP) { overCap = { state, n: keys.length }; return []; }
  if (!activeModifiers(state.mods).length || !keys.length) return keys;
  keys = applyModifiers(keys, state.mods, range, { A: E.A });
  if (keys.length > GEN_KEY_CAP) { overCap = { state, n: keys.length }; return []; }
  return keys;
}

const sameKeys = (a: readonly KfPoint[], b: readonly KfPoint[]) => a.length === b.length && a.every((k, i) => k[0] === b[i][0] && k[1] === b[i][1] && (k[2] ?? '') === (b[i][2] ?? ''));

/**
 * Write `keys` into the track over `range` (engine/kfGen/blend: replace, add / multiply, max / min —
 * the lane outside the range plays exactly as it did). One undo step; none when nothing changed.
 * Keys the selection held that are gone now leave it.
 */
function writeKeys(tr: KfTrack, keys: KfPoint[], range: GenRange, blend: GenBlend): BlendResult & { changed: boolean } {
  // a LOCKED KEYFRAMES group's lane takes nothing [0.49.0] (the LOG says so)
  if (refuseLocked([tr], 'GENERATOR APPLY')) return { ...blendKeys(tr, keys, range, blend), keys: tr.keys, changed: false };
  pushUndo();
  const out = blendKeys(tr, keys, range, blend);
  if (sameKeys(out.keys, tr.keys)) { discardLastUndo(); return { ...out, changed: false }; }
  tr.keys = out.keys;
  pruneKfSelection();
  bumpKeyframes();
  return { ...out, changed: true };
}

/**
 * Write `keys` into the track over `range`: existing keys inside the range go
 * (replace), are combined sample-wise (add / multiply), or give way to the higher /
 * lower of the two curves (max / min); outside it the lane plays as it did. One undo step.
 */
export function applyKeys(tr: KfTrack, keys: KfPoint[], range: GenRange, blend: GenState['blend'] = 'replace'): number {
  return writeKeys(tr, keys, range, blend).inside;
}

// late import (keyframes.ts imports nothing from here, but keep the lookups behind the namespace)
import * as kf from './keyframes';

/** What the log says was written. */
function describe(st: GenState): string {
  const mods = activeModifiers(st.mods).map((m) => modifierDef(m.kind)?.name.toLowerCase() ?? m.kind);
  const tail = mods.length ? ` · ${mods.join(', ')}` : '';
  if (st.gen != null) return `${generatorDef(st.gen)?.name.toLowerCase() ?? st.gen}${tail}`;
  const bc = st.source === 'behavior' ? behaviorConfig(st.behavior) : null;
  return (st.source === 'shape' ? `${st.shape.wave} · ${st.shape.cycleBeats} beats/cycle` : st.source === 'drums' ? `${st.drums.source.toLowerCase()} hits` : st.source === 'lyrics' ? 'sung words' : bc ? `${st.behavior.lane} · ${bc.behavior.toLowerCase()} · ${bc.easing}` : `${st.analysis.lane} lane`) + tail;
}

/** Why there is nothing to write, in plain words. */
export function emptyReason(st: GenState = useGenerator.getState(), target?: KfTrack): string {
  const range = currentRange(st);
  if (!range) return E.A ? NO_KF_RANGE : 'load a song';
  if (overCap && overCap.state === st) return `too many keys (${overCap.n.toLocaleString('en-US')}, the most is ${GEN_KEY_CAP.toLocaleString('en-US')}) — a slower rate, a longer cycle or a shorter range`;
  if (st.gen != null) {
    const def = generatorDef(st.gen);
    const why = def ? unmetNeed(def, genContext(range, target)) : 'this generator is not in this build';
    return why ?? 'nothing to write in this range';
  }
  if (!E.A && st.source !== 'shape') return 'load a song';
  return st.source === 'drums' ? 'no drum hits in this range' : st.source === 'lyrics' ? 'no lyrics in this range — transcribe the vocal stem (LYRICS panel)' : 'nothing to write in this range';
}

/**
 * GENERATOR › APPLY: the current settings into the selected track. RANGE with no KEYFRAMES range writes nothing and
 * logs why. Into the KEYFRAMES range (RANGE, or SELECTION standing in with it) the written keys are NOT selected, so the
 * range stays — a range and a key selection never exist together [0.25.0]; every other mode selects them as before.
 */
export function applyGenerator(tr: KfTrack | undefined = kf.findTrack(useApp.getState().kfSel)): boolean {
  if (!tr) { log('warn', 'generator', 'select a keyframe track first'); return false; }
  const st = useGenerator.getState();
  // an action reads the KEYFRAMES range through activeKfRange: one made on another timing is let go here, and said so
  if (st.rangeMode === 'range' || st.rangeMode === 'selection') activeKfRange();
  const resolved = resolveRange(st);
  const range = resolved.range;
  const keys = previewKeys(st, range, tr);
  if (!range || !keys.length) { log('warn', 'generator', emptyReason(st, tr)); return false; }
  const res = writeKeys(tr, keys, range, st.blend);
  // the keys just written become the selection (they are in the lane, by reference): RANGE › SELECTION
  // stays on them, and nothing selected is in no lane (generator-8). Nothing changed: the selection stays.
  if (res.changed && !resolved.kfRange) selectKeys(res.written);
  noteRecentGenerator(activeGenId(st));
  const into = resolved.kfRange ? ` · ${resolved.info} — the range stays` : '';
  log('info', 'generator', `${describe(st)} → ${tr.name.trim() || 'track'} · ${res.inside} keys over beats ${range.from}–${range.to} (${st.blend})${into}`);
  return true;
}
