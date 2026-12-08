import { runFindOp, type FindOp } from './abletonFind';

/**
 * FIND IN SET off the UI thread [0.56.0]: minutes of the set and the song go through the FFT here, so the dialog keeps
 * drawing. Imports the pure measure and nothing else — no store, no `E`.
 */
export type FindRequest = FindOp & { id: number };
export type FindReply = { id: number; ok: true; value: ReturnType<typeof runFindOp> } | { id: number; ok: false; message: string };

const scope = self as unknown as { onmessage: ((event: MessageEvent<FindRequest>) => void) | null; postMessage: (message: FindReply) => void };

scope.onmessage = (event) => {
  const r = event.data;
  try {
    scope.postMessage({ id: r.id, ok: true, value: runFindOp(r) });
  } catch (error) {
    scope.postMessage({ id: r?.id ?? -1, ok: false, message: (error as Error)?.message || 'the song could not be found in the set' });
  }
};
