/**
 * What a lane will cost LightAct, before anything is baked [0.25.0]: an ESTIMATE of the native keys the export writes
 * for it — the EXPORT COST chips, the move bodies' summaries and the GENERATOR's footer read it, and PREVIEW EXPORT
 * replaces it with the exact count. LightAct takes at most 400,000 keys on one lane (the baker's own cap refuses past
 * it), and the helper at most 2,000,000 in ONE export — every song, layer and value control of an EXPORT ALL together.
 *
 * The baker (lightactBake) draws each segment with straight chords, halving a chord until its exact error is inside
 * its budget: half the error target, less a tenth of headroom (`tolEff`). Per segment that is
 *   - a STEPPED jump, or two keys closer than MIN_SEGMENT_BEATS (a cut): 2 keys — the ramp's two ends;
 *   - a straight or flat segment: 1 key — its start;
 *   - an eased one: ceil(K · sqrt(|Δv'| / (8 · tolEff)) · I). A curve with second derivative f'' needs
 *     ∫ sqrt(|f''| / (8 · tol)) chords at best, and an ease is Δv' · P(u), so the count is sqrt(|Δv'| / (8 · tol)) times
 *     I = ∫₀¹ sqrt|P''(u)| du — 2√6/3 for smooth, ease-in and ease-out alike, 2√6/3 · sqrt|τ| for a bend. Δv' is the
 *     rise after the mood faders (a mood that halves a lane halves what its curve must follow). It does not depend on
 *     how long the segment is: a 1/2-beat sine costs as much per cycle as a 4-beat one, and 8× as much per bar.
 * plus a key where a tempo change splits a sloped segment, and the layer's two end keys.
 *
 * K is the overhead of halving over the best placement. Calibrated on these fixtures (120 BPM, 480 beats, error
 * target 1e-4, the baker's native counts): GENERATOR sines of a 4 / 2 / 1 / ½-beat cycle — 60,481 / 120,961 /
 * 241,921 / 483,953 keys — come out at 1.008 of the count with K = 1.5, the same ratio at every rate because both
 * grow with the cycles; bends of τ 0.1…0.9 at 0.99–1.08, a smooth random walk at 1.03, a mood at half gain at 1.07.
 * Steps, GENERATOR random and a gentle 5,000-key walk are counted exactly (1.000).
 * Where it falls short is a straight CORNER steeper than LightAct's float32 time grid can place: the grid is coarser
 * late in a long layer, and the baker spends keys around such a corner (bounding it in time) — a ½-beat triangle over
 * 480 beats takes 11,329 keys where this counts 3,842 (0.34×), cuts drawn as two keys 0.001 beat apart about 9× what
 * it counts. It cannot know the layer's length, so it cannot see the grid; that is why a chip built from it is
 * outlined until PREVIEW EXPORT gives the exact count.
 *
 * Pure: the evaluator and the tempo map, nothing else. O(keys + tempo ranges).
 */
import { applyMoods, bendTau, easeSlope, easeSlopes, MIN_SEGMENT_BEATS, moodKeyOf, namedMode, type EvalMood, type EvalTiming, type EvalTrack } from '../parameterEvaluation';
import { secondsToBeat } from '../tempoMap';

/** LightAct's lane limit as the baker enforces it (maxPointsPerLane). */
export const LANE_NATIVE_KEY_LIMIT = 400_000;
/** The helper's limit for ONE export — every song, layer and value control of it together (one EXPORT ALL is one export). */
export const EXPORT_NATIVE_KEY_LIMIT = 2_000_000;
/** From here a lane is 'near' the lane limit: the chips turn amber, and the preview re-runs such a lane on its own. */
export const COST_NEAR = 200_000;
/** Under this, an ESTIMATE chip is not shown: a lane that cheap is not worth a mark until PREVIEW EXPORT counts it. */
export const COST_CHIP_MIN = 20_000;

/** The halving's overhead over the best chord placement — see the header for the fixtures it is calibrated on. */
const K = 1.5;
/** ∫₀¹ sqrt|P''(u)| du of smoothstep, ease-in and ease-out (and of a bend at |τ| = 1): 2√6/3. */
const EASE_I = (2 * Math.sqrt(6)) / 3;
/** The share of its tolerance the baker's subdivision may use (lightactBake BUDGET_SHARE). */
const BUDGET_SHARE = 0.9;
const DEFAULT_TARGET = 1e-4;

/** Integral of sqrt(abs(P'')) on [0,1]. Rationalized on one sign to avoid cancellation when P'' is almost constant. */
export function easeCurvatureIntegral(s0: number, s1: number): number {
  const [q2, q1] = easeSlope('ease', 0, s0, s1);
  const a = 2 * q2, b = q1;
  if (a === 0) return Math.sqrt(Math.abs(b));
  const y = a + b, x0 = Math.abs(b), x1 = Math.abs(y);
  if (b * y >= 0) {
    const r0 = Math.sqrt(x0), r1 = Math.sqrt(x1);
    return r0 + r1 === 0 ? 0 : (2 / 3) * (x0 + r0 * r1 + x1) / (r0 + r1);
  }
  return (2 / (3 * Math.abs(a))) * (x0 ** 1.5 + x1 ** 1.5);
}

/**
 * The native keys the export would write for this lane on a layer as long as the song: an estimate, counted per
 * segment as the header says. `constant` is what a keyless lane plays (a keyless lane is two equal keys whatever it is).
 */
export function estimateNativeKeys(tr: EvalTrack, timing: EvalTiming, moods: readonly EvalMood[], o: { errorTarget?: number; constant?: number } = {}): number {
  const keys = tr.keys;
  if (!keys.length) return 2;
  const target = o.errorTarget && o.errorTarget > 0 ? o.errorTarget : DEFAULT_TARGET;
  const tolEff = (target / 2) * BUDGET_SHARE;
  // an eased segment's count is scale · sqrt(|Δv'|), times sqrt|τ| for a bend
  const scale = (K * EASE_I) / Math.sqrt(8 * tolEff);
  const moodKey = moodKeyOf(tr);
  // only the moods that reach this lane (the ones applyMoods would not skip), in their order
  const reach = moods.filter((m) => m.weight > 0 && !!m.mods[moodKey]);
  const through = (v: number) => (reach.length ? applyMoods(moodKey, v, reach) : v);
  // tempo changes as beats: one inside a sloped segment splits its piece (a key of its own)
  const changes: number[] = [];
  for (const r of timing.tempoMap ?? []) if (r.start > 0) changes.push(secondsToBeat(timing, r.start));
  const fallback = tr.smooth !== false ? 'smooth' : 'linear';
  let c = 0;
  let n = 2;
  let prev = through(keys[0][1]);
  // (a lane's bends mostly repeat one string: its curvature is read once)
  let bendText: string | undefined, bendRoot = 0;
  let easeText: string | undefined, easeRoot = 0;
  for (let i = 0; i + 1 < keys.length; i++) {
    const k0 = keys[i], k1 = keys[i + 1];
    const v0 = prev;
    prev = through(k1[1]);
    if (k0[1] === k1[1]) { n += 1; continue; }                                         // flat: a const piece, whatever its mode
    // segmentMode's reading of the key, without its allocation: the registry's entry for a named mode (namedMode is a
    // switch), else the bend cache below (modeKindOf would call bendTau — a slice — on every bend key)
    const m = k0[2] || fallback;
    const d = namedMode(m);
    if (d?.kind === 'stepped' || k1[0] - k0[0] < MIN_SEGMENT_BEATS) { n += 2; continue; }
    let root = 1;
    if (d) { if (d.kind === 'linear') root = 0; }                                         // smooth, ease-in, ease-out: 1
    else if (typeof m === 'string' && m.startsWith('ease:')) {
      if (m !== easeText) { const s = easeSlopes(m); easeText = m; easeRoot = s ? easeCurvatureIntegral(s[0], s[1]) / EASE_I : 0; }
      root = easeRoot;
    } else {
      if (m !== bendText) { const tau = bendTau(m); bendText = m; bendRoot = Number.isNaN(tau) ? 0 : Math.sqrt(Math.abs(tau)); }
      root = bendRoot;                                                                   // 0: not a mode at all (played as linear)
    }
    while (c < changes.length && changes[c] <= k0[0]) c++;
    while (c < changes.length && changes[c] < k1[0]) { n++; c++; }
    if (root === 0) { n += 1; continue; }
    const count = Math.ceil(scale * Math.sqrt(Math.abs(prev - v0)) * root);
    n += count > 1 ? count : 1;
  }
  return n;
}

/** ok below 200,000 · near from 200,000 to 400,000 · over past the 400,000 a LightAct lane takes. */
export function costLevel(n: number): 'ok' | 'near' | 'over' {
  return n > LANE_NATIVE_KEY_LIMIT ? 'over' : n >= COST_NEAR ? 'near' : 'ok';
}

const grouped = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/**
 * An exact count in full ('60,481'), an estimate rounded and marked ('≈ 61k', '≈ 1.2M', '≈ 480'). Each form holds
 * only while its ROUNDED value stays inside it — 9,960 rounds to 10.0 thousand and reads '≈ 10k' as 10,000 does,
 * never '≈ 10.0k'; 999.6 reads '≈ 1.0k', never '≈ 1000'.
 */
export function formatCost(n: number, exact: boolean): string {
  if (exact) return grouped(n);
  if (n < 999.5) return `≈ ${Math.round(n)}`;
  if (n < 9_950) return `≈ ${(n / 1000).toFixed(1)}k`;
  if (n < 999_500) return `≈ ${Math.round(n / 1000)}k`;
  return `≈ ${(n / 1e6).toFixed(1)}M`;
}
