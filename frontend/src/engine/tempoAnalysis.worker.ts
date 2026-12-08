import { runTempoAnalysis, type TempoAnalysisMessage, type TempoAnalysisRequest } from './tempoAnalysisCore';

// Keep the worker's scope local: adding lib.webworker globally conflicts with the
// UI's DOM types. This entry imports only pure analysis modules, never app stores.
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<TempoAnalysisRequest>) => void) | null;
  postMessage: (message: TempoAnalysisMessage) => void;
};
let running = false;
scope.onmessage = (event) => {
  if (running) return;
  running = true;
  let lastProgress = -1, lastSentAt = -Infinity;
  const progress = (value: number) => {
    const time = performance.now();
    if (value <= lastProgress || (value !== 0 && value !== 1 && time - lastSentAt < 100)) return;
    lastProgress = value; lastSentAt = time;
    scope.postMessage({ type: 'progress', progress: value });
  };
  const request = event.data;
  void (async () => {
    try {
      if (request?.type !== 'analyze' || !(request.flux instanceof Float32Array)) throw new Error('Invalid BPM analysis request.');
      const result = await runTempoAnalysis(request.flux, request.fps, request.options, progress);
      scope.postMessage({ type: 'result', result });
    } catch (error) {
      scope.postMessage({ type: 'error', message: error instanceof Error ? error.message : 'BPM analysis failed.' });
    }
  })();
};
scope.postMessage({ type: 'ready' });
