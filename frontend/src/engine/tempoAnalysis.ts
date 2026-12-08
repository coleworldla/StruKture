import TempoAnalysisWorker from './tempoAnalysis.worker?worker&inline';
import type { TempoDetectionResult } from './tempoDetection';
import type { TempoAnalysisMessage, TempoAnalysisRequest, TempoAnalysisSettings } from './tempoAnalysisCore';

export interface AnalyzeTempoOptions extends TempoAnalysisSettings {
  signal?: AbortSignal;
  onProgress?: (progress: number) => void;
}

const STARTUP_TIMEOUT_MS = 10_000;
const PROGRESS_INTERVAL_MS = 100;
const abortError = () => new DOMException('Tempo analysis cancelled.', 'AbortError');
const startupError = (detail: string) => new Error(`Background BPM analysis could not start (${detail}). Reload the app and try again.`);
const errorDetail = (error: unknown, fallback: string) => error && typeof error === 'object' && 'message' in error && typeof error.message === 'string' ? error.message : fallback;

/**
 * Run all BPM/phase work off the UI thread. Vite embeds the worker into the JS
 * bundle, so installed JUCE builds need no separate worker URL/resource route.
 * Each request owns one worker; abort can stop even a synchronous autocorrelation
 * immediately. Only a copy of the low-rate onset flux is transferred, never the
 * song's flux or decoded audio. Unsupported workers fail clearly, without a
 * synchronous fallback that could freeze playback controls and Cancel.
 */
export function analyzeTempo(flux: Float32Array, fps: number, options: AnalyzeTempoOptions): Promise<TempoDetectionResult> {
  if (options.signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try { worker = new TempoAnalysisWorker({ name: 'strukture-tempo-analysis' }); }
    catch (error) { reject(startupError(errorDetail(error, 'worker unavailable'))); return; }

    let settled = false, started = false;
    let lastProgress = -1, lastProgressAt = -Infinity;
    const cleanup = () => {
      clearTimeout(startupTimer);
      options.signal?.removeEventListener('abort', abort);
      worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null;
      worker.terminate();
    };
    const fail = (error: unknown) => { if (!settled) { settled = true; cleanup(); reject(error); } };
    const abort = () => fail(abortError());
    const startupTimer = setTimeout(() => fail(startupError('worker did not become ready')), STARTUP_TIMEOUT_MS);
    const progress = (value: number, force = false) => {
      if (settled || !Number.isFinite(value)) return;
      const next = Math.max(0, Math.min(1, value)), time = performance.now();
      if (next <= lastProgress || (!force && next < 1 && time - lastProgressAt < PROGRESS_INTERVAL_MS)) return;
      lastProgress = next; lastProgressAt = time;
      try { options.onProgress?.(next); } catch (error) { fail(error); }
    };
    worker.onmessage = (event: MessageEvent<TempoAnalysisMessage>) => {
      if (settled) return;
      const message = event.data;
      if (!message || typeof message !== 'object') { fail(new Error('Background BPM analysis returned an invalid response.')); return; }
      switch (message.type) {
        case 'ready': {
          if (started) return;
          started = true; clearTimeout(startupTimer);
          try {
            // slice allocates a separate buffer. Transferring it cannot detach A.flux,
            // including when the caller supplied a view into a shared analysis array.
            const copy = flux.slice();
            const request: TempoAnalysisRequest = { type: 'analyze', flux: copy, fps,
              options: { start: options.start, end: options.end, minBpm: options.minBpm, maxBpm: options.maxBpm, auto: options.auto } };
            worker.postMessage(request, [copy.buffer]);
          } catch (error) { fail(startupError(errorDetail(error, 'could not transfer onset measurements'))); }
          break;
        }
        case 'progress': progress(message.progress); break;
        case 'result': {
          if (!message.result || !Array.isArray(message.result.markers) || !Array.isArray(message.result.beats) || !Array.isArray(message.result.warnings)) {
            fail(new Error('Background BPM analysis returned an invalid result.')); return;
          }
          progress(1, true);
          if (settled) return;
          settled = true; cleanup(); resolve(message.result); break;
        }
        case 'error': fail(new Error(message.message || 'Background BPM analysis failed.')); break;
        default: fail(new Error('Background BPM analysis returned an invalid response.'));
      }
    };
    worker.onerror = (event) => {
      event.preventDefault();
      fail(started ? new Error(`Background BPM analysis failed${event.message ? `: ${event.message}` : '.'}`) : startupError(event.message || 'worker failed to load'));
    };
    worker.onmessageerror = () => fail(new Error('Background BPM analysis could not read its result. Try analyzing again.'));
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted) abort();
    else progress(0, true);
  });
}
