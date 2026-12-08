import { estimateRangeBpm } from './tempoMap';

export interface DetectedTempoMarker {
  start: number;
  bpm: number;
  /** An observed onset used as the beat-grid phase, in audio seconds. */
  anchor: number;
  /** Relative rhythmic support (0–1), not a calibrated probability. */
  strength: number;
}

export interface TempoDetectionResult {
  markers: DetectedTempoMarker[];
  /** Proposed beat-grid ticks, clipped to the selected analysis span. */
  beats: number[];
  warnings: string[];
}

export interface TempoDetectionOptions {
  start: number;
  end: number;
  minBpm: number;
  maxBpm: number;
  windowSec?: number;
  hopSec?: number;
  signal?: AbortSignal;
  onProgress?: (progress: number) => void;
}

interface Peak { t: number; weight: number }
interface WindowEstimate {
  start: number;
  end: number;
  center: number;
  bpm: number;
  strength: number;
}
interface Run { windows: WindowEstimate[]; bpm: number }

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const sameTempo = (a: number, b: number) => Math.abs(a - b) <= Math.max(1.2, Math.min(a, b) * 0.022);

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Tempo detection cancelled.', 'AbortError');
}

// A timer yields to browser input/painting. Promise.resolve() alone cannot let Cancel run.
async function yieldToUi(signal?: AbortSignal): Promise<void> {
  checkAbort(signal);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  checkAbort(signal);
}

function onsetPeaks(flux: Float32Array, fps: number, lo: number, hi: number): Peak[] {
  let max = 0;
  const prefix = new Float64Array(hi - lo + 1);
  for (let i = lo; i < hi; i++) {
    max = Math.max(max, flux[i]);
    prefix[i - lo + 1] = prefix[i - lo] + Math.max(0, flux[i]);
  }
  if (max < 1e-6) return [];
  const radius = Math.max(1, Math.round(fps * 0.3));
  const peaks: Peak[] = [];
  for (let i = lo; i < hi; i++) {
    const value = flux[i];
    if (value <= (i > lo ? flux[i - 1] : 0) || value < (i + 1 < hi ? flux[i + 1] : 0)) continue;
    const left = Math.max(lo, i - radius), right = Math.min(hi, i + radius + 1);
    const mean = (prefix[right - lo] - prefix[left - lo]) / (right - left);
    if (value > Math.max(max * 0.035, mean * 1.45)) peaks.push({ t: i / fps, weight: value / max });
  }
  return peaks;
}

/** Normalized autocorrelation at several beat separations, also used to reject noise. */
function periodicSupport(flux: Float32Array, fps: number, start: number, end: number, bpm: number): number {
  const lo = Math.ceil(start * fps), hi = Math.min(flux.length, Math.floor(end * fps));
  let mean = 0;
  for (let i = lo; i < hi; i++) mean += flux[i];
  mean /= hi - lo;
  let score = 0, weights = 0;
  for (const separation of [1, 2, 4]) {
    const lag = fps * 60 * separation / bpm, whole = Math.floor(lag), fraction = lag - whole;
    if (hi - lo - whole < fps * 2) continue;
    let cross = 0, aa = 0, bb = 0;
    for (let i = lo; i + whole + 1 < hi; i++) {
      const a = flux[i] - mean;
      const b = flux[i + whole] * (1 - fraction) + flux[i + whole + 1] * fraction - mean;
      cross += a * b; aa += a * a; bb += b * b;
    }
    const weight = 1 / Math.sqrt(separation);
    score += weight * cross / Math.sqrt(Math.max(1e-12, aa * bb));
    weights += weight;
  }
  return weights ? clamp(score / weights, 0, 1) : 0;
}

function phaseDistance(t: number, anchor: number, period: number): number {
  const beats = (t - anchor) / period;
  return Math.abs(beats - Math.round(beats)) * period;
}

/** Fit phase to onset evidence; return an actual onset instead of an arbitrary zero phase. */
function findAnchor(peaks: Peak[], start: number, end: number, bpm: number, fps: number): number | null {
  const local = peaks.filter((p) => p.t >= start && p.t < end);
  if (local.length < 4) return null;
  const period = 60 / bpm, tolerance = Math.max(1 / fps, period * 0.075);
  const bins = Math.min(128, Math.max(24, Math.ceil(period * fps * 3)));
  let bestPhase = start, bestScore = -1;
  for (let bin = 0; bin < bins; bin++) {
    const phase = start + bin * period / bins;
    let score = 0;
    for (const peak of local) {
      const distance = phaseDistance(peak.t, phase, period);
      score += peak.weight * Math.max(0, 1 - distance / tolerance);
    }
    if (score > bestScore) { bestScore = score; bestPhase = phase; }
  }
  const supported = local.filter((p) => phaseDistance(p.t, bestPhase, period) <= tolerance);
  if (supported.length < 4 || supported.length < (end - start) / period * 0.35) return null;
  // Prefer a strong, closely aligned onset near the segment's beginning.
  const first = supported[0].t;
  const nearby = supported.filter((p) => p.t < first + period * 2.1);
  const strongest = Math.max(...nearby.map((p) => p.weight));
  return nearby.find((p) => p.weight >= strongest * 0.6 && phaseDistance(p.t, bestPhase, period) <= tolerance * 0.65)?.t
    ?? nearby.reduce((a, b) => phaseDistance(a.t, bestPhase, period) <= phaseDistance(b.t, bestPhase, period) ? a : b).t;
}

/** Balance observed onsets explained against missing grid ticks to rank harmonic aliases. */
function gridSupport(peaks: Peak[], start: number, end: number, bpm: number, fps: number): number {
  const anchor = findAnchor(peaks, start, end, bpm, fps);
  if (anchor === null) return 0;
  const period = 60 / bpm, tolerance = Math.max(1 / fps, period * 0.09);
  const supportedBeats = new Set<number>();
  let weight = 0, matchedWeight = 0;
  for (const peak of peaks) {
    if (peak.t < start || peak.t >= end) continue;
    weight += peak.weight;
    if (phaseDistance(peak.t, anchor, period) <= tolerance) {
      matchedWeight += peak.weight;
      supportedBeats.add(Math.round((peak.t - anchor) / period));
    }
  }
  const coverage = Math.min(1, supportedBeats.size / ((end - start) / period));
  const explained = matchedWeight / Math.max(1e-9, weight);
  return 2 * coverage * explained / Math.max(1e-9, coverage + explained);
}

function refineChange(peaks: Peak[], oldRun: Run, newRun: Run, fps: number): number {
  const before = oldRun.windows[oldRun.windows.length - 1], after = newRun.windows[0];
  const guess = (before.center + after.center) / 2;
  // Boundary windows contain both tempi; fit each phase to its clearest stable window.
  const oldReference = oldRun.windows.reduce((a, b) => a.strength >= b.strength ? a : b);
  const newReference = newRun.windows.reduce((a, b) => a.strength >= b.strength ? a : b);
  const oldAnchor = findAnchor(peaks, oldReference.start, oldReference.end, oldRun.bpm, fps);
  const newAnchor = findAnchor(peaks, newReference.start, newReference.end, newRun.bpm, fps);
  if (oldAnchor === null || newAnchor === null) return guess;
  // An estimate can switch before its center crosses the change, particularly after
  // median smoothing. Include the overlapping half-windows in boundary refinement.
  const left = Math.max(oldRun.windows[0].start, before.start), right = after.end;
  const local = peaks.filter((p) => p.t >= left && p.t <= right);
  if (!local.length) return guess;
  const oldPeriod = 60 / oldRun.bpm, newPeriod = 60 / newRun.bpm;
  const loss = (p: Peak, anchor: number, period: number) => p.weight * Math.min(1, phaseDistance(p.t, anchor, period) / Math.max(1 / fps, period * 0.1));
  let oldLoss = 0, newLoss = local.reduce((sum, p) => sum + loss(p, newAnchor, newPeriod), 0);
  let best = Infinity, cut = guess;
  for (const peak of local) {
    // Evaluate before consuming this onset: the change belongs to the new beat.
    const score = oldLoss + newLoss + 0.001 * Math.abs(peak.t - guess);
    if (score < best && phaseDistance(peak.t, newAnchor, newPeriod) <= Math.max(1 / fps, newPeriod * 0.12)) {
      best = score; cut = peak.t;
    }
    oldLoss += loss(peak, oldAnchor, oldPeriod);
    newLoss -= loss(peak, newAnchor, newPeriod);
  }
  return cut;
}

function beatTicks(start: number, end: number, bpm: number, anchor: number): number[] {
  const period = 60 / bpm, beats: number[] = [];
  for (let beat = Math.ceil((start - anchor) / period); anchor + beat * period < end - 1e-7; beat++) {
    beats.push(Math.round((anchor + beat * period) * 1e6) / 1e6);
  }
  return beats;
}

/** Estimate the phase of a supplied tempo; the anchor is a beat, not an inferred bar one. */
export function estimateBeatAnchor(flux: Float32Array, fps: number, start: number, end: number, bpm: number): { anchor: number; strength: number; beats: number[] } | null {
  if (![fps, start, end, bpm].every(Number.isFinite) || fps < 10 || fps > 240 || start < 0 ||
      end - start < 4 || end > flux.length / fps + 1 / fps || bpm < 30 || bpm > 300) return null;
  const boundedEnd = Math.min(end, flux.length / fps), lo = Math.ceil(start * fps), hi = Math.floor(boundedEnd * fps);
  for (let i = lo; i < hi; i++) if (!Number.isFinite(flux[i])) return null;
  const peaks = onsetPeaks(flux, fps, lo, hi);
  const anchor = findAnchor(peaks, start, boundedEnd, bpm, fps);
  const strength = periodicSupport(flux, fps, start, boundedEnd, bpm);
  if (anchor === null || strength < 0.16) return null;
  return { anchor, strength: Math.round(strength * 100) / 100, beats: beatTicks(start, boundedEnd, bpm, anchor) };
}

/**
 * Reviewable tempo/beat proposals from onset flux, without modifying existing analysis.
 * Overlapping windows and persistent runs reject isolated estimates. Octave alternatives
 * may follow established tempo only when their rhythmic support is comparable. This is
 * intentionally conservative: gradual drift, sparse intros and half/double-time choices
 * still need human review; beat ticks are a phase grid, not a percussion transcription.
 */
export async function detectTempoMarkers(flux: Float32Array, fps: number, options: TempoDetectionOptions): Promise<TempoDetectionResult> {
  const { start, end, minBpm, maxBpm, signal, onProgress } = options;
  const empty = (warning: string): TempoDetectionResult => ({ markers: [], beats: [], warnings: [warning] });
  checkAbort(signal);
  if (![fps, start, end, minBpm, maxBpm].every(Number.isFinite) || fps < 10 || fps > 240 ||
      start < 0 || end <= start || end > flux.length / fps + 1 / fps || minBpm < 30 || maxBpm > 300 || minBpm >= maxBpm ||
      (options.windowSec !== undefined && (!Number.isFinite(options.windowSec) || options.windowSec <= 0)) ||
      (options.hopSec !== undefined && (!Number.isFinite(options.hopSec) || options.hopSec <= 0))) {
    return empty('Choose a valid analysis span and BPM bounds between 30 and 300.');
  }
  const spanEnd = Math.min(end, flux.length / fps), span = spanEnd - start;
  if (span < Math.max(4, 240 / minBpm)) return empty('Select at least four seconds and four possible beats for reliable tempo detection.');
  onProgress?.(0);
  await yieldToUi(signal);
  const lo = Math.ceil(start * fps), hi = Math.floor(spanEnd * fps);
  for (let i = lo; i < hi; i++) if (!Number.isFinite(flux[i])) return empty('The selected analysis contains invalid audio measurements.');
  const peaks = onsetPeaks(flux, fps, lo, hi);
  if (peaks.length < 4) return empty('No reliable beat pattern was found in this span. Try a section with clearer transients.');
  const windowSec = Math.min(span, clamp(options.windowSec ?? 12, Math.max(6, 240 / minBpm), 30));
  const hop = clamp(options.hopSec ?? 3, 1, windowSec / 2);
  const starts: number[] = [];
  for (let t = start; t + windowSec < spanEnd - 0.01; t += hop) starts.push(t);
  if (!starts.length || spanEnd - windowSec > starts[starts.length - 1] + 0.01) starts.push(spanEnd - windowSec);
  const windows: (WindowEstimate | null)[] = [];
  let previous: WindowEstimate | null = null, harmonicAdjusted = false;
  for (let i = 0; i < starts.length; i++) {
    await yieldToUi(signal);
    const from = starts[i], to = from + windowSec;
    const rawBpm = estimateRangeBpm(flux, fps, from, to, minBpm, maxBpm);
    const candidates = rawBpm === null ? [] : [1, 0.5, 2, 1.5, 2 / 3].map((factor) => rawBpm * factor)
      .filter((bpm) => bpm >= minBpm && bpm <= maxBpm)
      .map((bpm) => {
        const strength = periodicSupport(flux, fps, from, to, bpm);
        return { bpm, strength, score: Math.sqrt(strength) * gridSupport(peaks, from, to, bpm, fps) };
      }).filter((c) => c.strength >= 0.16 && c.score >= 0.2).sort((a, b) => b.score - a.score);
    let chosen = candidates[0];
    if (chosen && previous && from - previous.end < windowSec) {
      const continuous = candidates.find((c) => sameTempo(c.bpm, previous!.bpm) && c.score >= chosen.score * 0.8);
      if (continuous) chosen = continuous;
    }
    if (chosen && rawBpm !== null && Math.abs(chosen.bpm - rawBpm) > 1) harmonicAdjusted = true;
    const estimate = chosen ? { start: from, end: to, center: (from + to) / 2, bpm: chosen.bpm, strength: chosen.strength } : null;
    windows.push(estimate);
    if (estimate) previous = estimate;
    onProgress?.((i + 1) / starts.length * 0.8);
  }
  const runs: Run[] = [];
  // A three-window median removes isolated glitches without averaging genuine transitions.
  const smooth = windows.map((w, i) => {
    if (!w) return null;
    const neighbors = windows.slice(Math.max(0, i - 1), i + 2).filter((n): n is WindowEstimate => n !== null);
    return neighbors.length === 3 ? { ...w, bpm: median(neighbors.map((n) => n.bpm)) } : w;
  });
  for (const window of smooth) {
    if (!window) continue;
    const last = runs[runs.length - 1];
    if (last && sameTempo(last.bpm, window.bpm)) {
      last.windows.push(window); last.bpm = median(last.windows.map((w) => w.bpm));
    } else runs.push({ windows: [window], bpm: window.bpm });
  }
  const minimumWindows = starts.length >= 3 ? Math.max(2, Math.ceil(windowSec / hop / 2)) : 1;
  const stable = runs.filter((r) => r.windows.length >= minimumWindows);
  if (!stable.length) return empty('No stable tempo was found. Try a narrower BPM range or a shorter musical section.');
  // Removing a transient run can leave two pieces of the same tempo; join them.
  const merged: Run[] = [];
  for (const run of stable) {
    const last = merged[merged.length - 1];
    if (last && !sameTempo(last.bpm, run.bpm)) {
      // Allow a genuine modest tempo change across an octave alias (e.g. 130 →
      // detected 67.5 → 135), while preserving substantial non-octave changes.
      const distance = Math.abs(Math.log(run.bpm / last.bpm));
      const alternate = [run.bpm / 2, run.bpm * 2].find((bpm) => bpm >= minBpm && bpm <= maxBpm &&
        Math.abs(Math.log(bpm / last.bpm)) < Math.log(1.3) && distance - Math.abs(Math.log(bpm / last.bpm)) > Math.log(1.4));
      if (alternate !== undefined) {
        const supported = run.windows.filter((w) => periodicSupport(flux, fps, w.start, w.end, alternate) >= 0.16);
        if (supported.length >= run.windows.length * 0.6) {
          const factor = alternate / run.bpm;
          run.windows = run.windows.map((w) => ({ ...w, bpm: w.bpm * factor, strength: periodicSupport(flux, fps, w.start, w.end, w.bpm * factor) }));
          run.bpm = alternate; harmonicAdjusted = true;
        }
      }
    }
    if (last && sameTempo(last.bpm, run.bpm)) { last.windows.push(...run.windows); last.bpm = median(last.windows.map((w) => w.bpm)); }
    else merged.push(run);
  }
  if (merged.length > 256) return empty('Too many tempo changes were suggested. Analyze a shorter section.');
  const guesses = merged.map((run, i) => i ? (merged[i - 1].windows.at(-1)!.center + run.windows[0].center) / 2 : start);
  const changes = merged.map((run, i) => i ? clamp(refineChange(peaks, merged[i - 1], run, fps),
    (guesses[i - 1] + guesses[i]) / 2, (guesses[i] + (guesses[i + 1] ?? spanEnd)) / 2) : start);
  const markers: DetectedTempoMarker[] = [];
  const warnings: string[] = [];
  for (let i = 0; i < merged.length; i++) {
    await yieldToUi(signal);
    const run = merged[i], from = changes[i], to = changes[i + 1] ?? spanEnd;
    if (to - from < 4) continue;
    // Refine within the interior of a stable run, with a bounded input and narrow search.
    const first = run.windows[0], last = run.windows[run.windows.length - 1];
    const refineStart = Math.max(from, first.start), refineEnd = Math.min(to, last.end, refineStart + 40);
    const radius = Math.max(1.5, run.bpm * 0.025);
    const bpm = estimateRangeBpm(flux, fps, refineStart, refineEnd, Math.max(minBpm, run.bpm - radius), Math.min(maxBpm, run.bpm + radius)) ?? run.bpm;
    const anchor = findAnchor(peaks, from, to, bpm, fps);
    if (anchor === null) { warnings.push('A section had too little consistent beat evidence to propose a grid.'); continue; }
    const strength = median(run.windows.map((w) => w.strength));
    const preceding = markers[markers.length - 1];
    if (!preceding || !sameTempo(preceding.bpm, bpm) ||
        phaseDistance(anchor, preceding.anchor, 60 / preceding.bpm) > Math.max(1.5 / fps, 60 / preceding.bpm * 0.08)) {
      markers.push({ start: from, bpm: Math.round(bpm * 100) / 100, anchor, strength: Math.round(strength * 100) / 100 });
    }
    onProgress?.(0.8 + (i + 1) / merged.length * 0.2);
  }
  checkAbort(signal);
  if (!markers.length) return empty('Tempo was suggested, but no reliable beat phase was found. Set a beat anchor manually.');
  if (windows.filter((w) => !w).length > windows.length * 0.2) warnings.push('Some windows had weak or irregular rhythm. Review the grid through those sections.');
  if (stable.length < runs.length) warnings.push('Brief or unstable tempo estimates were omitted. Review transitions and short sections.');
  if (harmonicAdjusted) warnings.push('Beat/subdivision ambiguity was resolved using onset support and surrounding tempo. Check the BPM bounds and beat spacing.');
  warnings.push('Automatic markers and beat ticks are proposals. Review their timing before applying.');
  const beats = markers.flatMap((marker, i) => beatTicks(marker.start, markers[i + 1]?.start ?? spanEnd, marker.bpm, marker.anchor));
  onProgress?.(1);
  return { markers, beats, warnings: [...new Set(warnings)] };
}
