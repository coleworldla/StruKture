import { measureAlignment, type Alignment, type AlignInput } from './songAlign';

/**
 * Lining two recordings up off the UI thread: minutes of samples go through the FFT here, so the
 * editor keeps drawing. Imports the pure measurement and nothing else — no store, no `E`.
 */
export interface AlignRequest {
  type: 'align';
  source: { pcm: Float32Array | null; curve: Float32Array | null; sampleRate: number; duration: number };
  target: { pcm: Float32Array | null; curve: Float32Array | null; sampleRate: number; duration: number };
  guess?: number;
}
export type AlignMessage = { type: 'result'; alignment: Alignment } | { type: 'error'; message: string };

const scope = self as unknown as { onmessage: ((event: MessageEvent<AlignRequest>) => void) | null; postMessage: (message: AlignMessage) => void };

scope.onmessage = (event) => {
  const r = event.data;
  try {
    if (r?.type !== 'align') throw new Error('Invalid alignment request.');
    scope.postMessage({ type: 'result', alignment: measureAlignment(r as AlignInput) });
  } catch (error) {
    scope.postMessage({ type: 'error', message: (error as Error)?.message || 'The two songs could not be lined up.' });
  }
};
