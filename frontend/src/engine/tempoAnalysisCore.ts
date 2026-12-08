import { detectTempoMarkers, estimateBeatAnchor, type TempoDetectionResult } from './tempoDetection';
import { estimateRangeBpm } from './tempoMap';

/** Serializable settings shared by the worker and its client. */
export interface TempoAnalysisSettings {
  start: number;
  end: number;
  minBpm: number;
  maxBpm: number;
  auto: boolean;
}

export interface TempoAnalysisRequest {
  type: 'analyze';
  flux: Float32Array;
  fps: number;
  options: TempoAnalysisSettings;
}

export type TempoAnalysisMessage =
  | { type: 'ready' }
  | { type: 'progress'; progress: number }
  | { type: 'result'; result: TempoDetectionResult }
  | { type: 'error'; message: string };

/** Worker-only computation; the UI must call analyzeTempo instead of this function. */
export async function runTempoAnalysis(flux: Float32Array, fps: number, options: TempoAnalysisSettings, onProgress?: (progress: number) => void): Promise<TempoDetectionResult> {
  const { start, end, minBpm, maxBpm, auto } = options;
  if (!Number.isFinite(fps) || fps < 10 || fps > 240) throw new Error('The audio analysis has invalid timing measurements.');
  if (!Number.isFinite(start + end) || start < 0 || end > flux.length / fps + 1 / fps || end - start < 4) {
    throw new Error('Choose at least four seconds between In and Out, inside the song.');
  }
  if (!Number.isFinite(minBpm + maxBpm) || minBpm < 30 || maxBpm > 300 || minBpm >= maxBpm) {
    throw new Error('BPM limits must be 30–300, with minimum below maximum.');
  }
  if (auto) return detectTempoMarkers(flux, fps, { start, end, minBpm, maxBpm, onProgress });
  onProgress?.(0);
  const bpm = estimateRangeBpm(flux, fps, start, end, minBpm, maxBpm);
  onProgress?.(0.8);
  const phase = bpm == null ? null : estimateBeatAnchor(flux, fps, start, end, bpm);
  onProgress?.(1);
  return bpm != null && phase
    ? { markers: [{ start, bpm, anchor: phase.anchor, strength: phase.strength }], beats: phase.beats, warnings: [] }
    : { markers: [], beats: [], warnings: ['No consistent beat found. Try a more rhythmic span or narrower BPM limits.'] };
}
