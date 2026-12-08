import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { analyzeTempo } from './tempoAnalysis';
import type { TempoAnalysisMessage, TempoAnalysisRequest } from './tempoAnalysisCore';
import type { TempoDetectionResult } from './tempoDetection';

const { workerFactory } = vi.hoisted(() => ({ workerFactory: vi.fn() }));
vi.mock('./tempoAnalysis.worker?worker&inline', () => ({ default: class { constructor() { return workerFactory(); } } }));

interface WorkerHarness {
  onmessage: ((event: MessageEvent<TempoAnalysisMessage>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: (() => void) | null;
  postMessage: ReturnType<typeof vi.fn>;
  terminate: ReturnType<typeof vi.fn>;
}
let worker: WorkerHarness, clockMs: number;
const options = { start: 0, end: 30, minBpm: 80, maxBpm: 180, auto: true };
const result: TempoDetectionResult = { markers: [{ start: 0, bpm: 123.4, anchor: 0.1, strength: 0.7 }], beats: [0.1, 0.586223], warnings: ['Review this suggestion.'] };
const send = (message: TempoAnalysisMessage) => worker.onmessage?.({ data: message } as MessageEvent<TempoAnalysisMessage>);

beforeEach(() => {
  vi.useFakeTimers(); workerFactory.mockReset(); clockMs = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => clockMs);
  worker = { onmessage: null, onerror: null, onmessageerror: null, postMessage: vi.fn(), terminate: vi.fn() };
  workerFactory.mockReturnValue(worker);
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('background BPM analysis client', () => {
  it('waits for worker readiness, transfers a separate flux copy and cleans up a successful result', async () => {
    const backing = new Float32Array(904).fill(0.4), flux = backing.subarray(2, 902);
    const controller = new AbortController(), removeAbort = vi.spyOn(controller.signal, 'removeEventListener');
    const progress = vi.fn();
    const analysis = analyzeTempo(flux, 30, { ...options, signal: controller.signal, onProgress: progress });
    expect(worker.postMessage).not.toHaveBeenCalled(); expect(progress).toHaveBeenCalledExactlyOnceWith(0);
    send({ type: 'ready' });
    const [request, transfers] = worker.postMessage.mock.calls[0] as [TempoAnalysisRequest, Transferable[]];
    expect(request.options).toEqual(options); expect(request.fps).toBe(30);
    expect(request.flux).toEqual(flux); expect(request.flux.buffer).not.toBe(backing.buffer);
    expect(request.flux.length).toBe(flux.length); expect(transfers).toEqual([request.flux.buffer]);
    request.flux[0] = 9;
    expect(flux[0]).toBeCloseTo(0.4); expect(backing.byteLength).toBe(904 * 4);
    send({ type: 'result', result });
    await expect(analysis).resolves.toEqual(result);
    expect(progress).toHaveBeenLastCalledWith(1); expect(worker.terminate).toHaveBeenCalledOnce();
    expect(worker.onmessage).toBeNull(); expect(worker.onerror).toBeNull(); expect(worker.onmessageerror).toBeNull();
    expect(removeAbort).toHaveBeenCalledWith('abort', expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('throttles monotonic progress, ignores invalid values and always reports completion', async () => {
    const progress = vi.fn();
    const analysis = analyzeTempo(new Float32Array(900), 30, { ...options, onProgress: progress });
    send({ type: 'ready' }); send({ type: 'progress', progress: 0.1 }); send({ type: 'progress', progress: 0.2 });
    expect(progress.mock.calls.map(([p]) => p)).toEqual([0]);
    clockMs = 100; send({ type: 'progress', progress: 0.3 });
    clockMs = 120; send({ type: 'progress', progress: 0.2 }); send({ type: 'progress', progress: NaN });
    clockMs = 200; send({ type: 'progress', progress: 0.9 });
    send({ type: 'result', result }); await analysis;
    expect(progress.mock.calls.map(([p]) => p)).toEqual([0, 0.3, 0.9, 1]);
  });

  it.each([false, true])('aborts promptly and ignores late worker messages (worker started: %s)', async (started) => {
    const controller = new AbortController(), progress = vi.fn(), flux = new Float32Array(900).fill(0.5);
    const analysis = analyzeTempo(flux, 30, { ...options, signal: controller.signal, onProgress: progress });
    const rejected = expect(analysis).rejects.toMatchObject({ name: 'AbortError' });
    const queuedHandler = worker.onmessage!;
    if (started) send({ type: 'ready' });
    controller.abort(); await rejected;
    expect(worker.terminate).toHaveBeenCalledOnce();
    clockMs = 500;
    queuedHandler({ data: { type: 'ready' } } as MessageEvent<TempoAnalysisMessage>);
    queuedHandler({ data: { type: 'progress', progress: 0.9 } } as MessageEvent<TempoAnalysisMessage>);
    queuedHandler({ data: { type: 'result', result } } as MessageEvent<TempoAnalysisMessage>);
    expect(progress.mock.calls.map(([p]) => p)).toEqual([0]);
    expect(worker.postMessage).toHaveBeenCalledTimes(started ? 1 : 0);
    expect(flux.byteLength).toBe(3600); expect(flux[100]).toBe(0.5); expect(vi.getTimerCount()).toBe(0);
  });

  it('does not start a worker for an already aborted request and handles abort from a progress callback', async () => {
    const preAborted = new AbortController(); preAborted.abort();
    await expect(analyzeTempo(new Float32Array(900), 30, { ...options, signal: preAborted.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(workerFactory).not.toHaveBeenCalled();
    const controller = new AbortController();
    await expect(analyzeTempo(new Float32Array(900), 30, { ...options, signal: controller.signal, onProgress: () => controller.abort() })).rejects.toMatchObject({ name: 'AbortError' });
    expect(worker.terminate).toHaveBeenCalledOnce(); expect(worker.postMessage).not.toHaveBeenCalled();
  });

  it('fails clearly when workers cannot be constructed instead of running computation on the UI thread', async () => {
    workerFactory.mockImplementation(() => { throw new DOMException('Worker blocked', 'SecurityError'); });
    await expect(analyzeTempo(new Float32Array(900), 30, options)).rejects.toThrow('Background BPM analysis could not start (Worker blocked)');
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['load', 'runtime', 'decode'] as const)('terminates and rejects worker %s errors', async (kind) => {
    const analysis = analyzeTempo(new Float32Array(900), 30, options);
    const rejected = expect(analysis).rejects.toThrow(kind === 'load' ? 'could not start' : kind === 'decode' ? 'could not read its result' : 'analysis failed');
    if (kind !== 'load') send({ type: 'ready' });
    if (kind === 'decode') worker.onmessageerror!();
    else {
      const event = new ErrorEvent('error', { message: 'Worker unavailable', cancelable: true });
      worker.onerror!(event); expect(event.defaultPrevented).toBe(true);
    }
    await rejected; expect(worker.terminate).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0);
  });

  it('does not leave the modal pending if the worker never loads or cannot receive the copied flux', async () => {
    const stalled = analyzeTempo(new Float32Array(900), 30, options);
    const timedOut = expect(stalled).rejects.toThrow('worker did not become ready');
    await vi.advanceTimersByTimeAsync(10_000); await timedOut;
    expect(worker.terminate).toHaveBeenCalledOnce();
    worker.terminate.mockClear(); worker.postMessage.mockImplementation(() => { throw new Error('Transfer failed'); });
    const failed = analyzeTempo(new Float32Array(900), 30, options);
    const rejected = expect(failed).rejects.toThrow('Transfer failed');
    send({ type: 'ready' }); await rejected;
    expect(worker.terminate).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0);
  });

  it('surfaces algorithm errors and cleans up if a progress subscriber throws', async () => {
    const analysis = analyzeTempo(new Float32Array(900), 30, options);
    const rejected = expect(analysis).rejects.toThrow('Invalid BPM bounds');
    send({ type: 'ready' }); send({ type: 'error', message: 'Invalid BPM bounds' }); await rejected;
    expect(worker.terminate).toHaveBeenCalledOnce();
    worker.terminate.mockClear();
    await expect(analyzeTempo(new Float32Array(900), 30, { ...options, onProgress: () => { throw new Error('Progress callback failed'); } })).rejects.toThrow('Progress callback failed');
    expect(worker.terminate).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0);
  });
});
