/**
 * Native bridge — the only module that touches `window.__JUCE__`.
 *
 * Contract (docs/JUCE_APP.md, MainComponent.cpp):
 *  - JS → native: `invoke(name, args)`; three transports are tried in order,
 *    `backend[name](...)`, `backend.invoke(name, args)`, and JUCE's own
 *    `__juce__invoke` / `__juce__complete` event pair.
 *  - native → JS: `backend.addEventListener(name, cb)` for the
 *    `strukture_*` channels. Events are dropped while the web view is hidden,
 *    so callers resync with a snapshot call after boot.
 *  - Boot handshake: the host injects `window.__STRUKTURE_DIAG__`; the page
 *    must call `ready()` shortly after mount or the native overlay appears.
 */

export interface JuceBackend {
  emitEvent(name: string, payload: unknown): void;
  addEventListener(name: string, cb: (payload: unknown) => void): unknown;
  removeEventListener?(handle: unknown): void;
  invoke?(name: string, args: unknown[]): Promise<unknown> | unknown;
  [fn: string]: unknown;
}

declare global {
  interface Window {
    __JUCE__?: { backend: JuceBackend; initialisationData?: { __juce__functions?: string[] } };
    // step/done [0.62.0]: the start-up steps the splash shows, and the interface ready (an older host has neither)
    __STRUKTURE_DIAG__?: { ready(note?: string): void; log(message: string): void; step?(id: string): void; done?(): void };
    __STRUKTURE_BOOT_READY__?: boolean;
  }
}

export type NativeEvent =
  | 'strukture_osc'
  | 'strukture_timecode'
  | 'strukture_native_engine'
  | 'strukture_native_audio_transport'
  | 'strukture_realtime_audio'
  | 'strukture_native_command';

const backend = (): JuceBackend | undefined => window.__JUCE__?.backend;

export const isNative = (): boolean => !!backend();

export function nativeFunctions(): string[] {
  return window.__JUCE__?.initialisationData?.__juce__functions ?? [];
}

export function hasNativeFunction(name: string): boolean {
  const b = backend();
  if (!b) return false;
  if (typeof b[name] === 'function' || typeof b.invoke === 'function') return true;
  return nativeFunctions().includes(name);
}

type MockHandler = (args: unknown[]) => Promise<unknown> | unknown;
const mocks = new Map<string, MockHandler>();

/** Register a browser-only stand-in for a native function (dev server / tests). */
export function registerMock(name: string, handler: MockHandler): void {
  mocks.set(name, handler);
}

let nextPromiseId = 1;
const pending = new Map<number, { resolve: (v: unknown) => void }>();
let completionInstalled = false;

function ensureCompletionListener(b: JuceBackend) {
  if (completionInstalled) return;
  completionInstalled = true;
  b.addEventListener('__juce__complete', (payload) => {
    const { promiseId, result } = (payload ?? {}) as { promiseId?: number; result?: unknown };
    if (promiseId == null) return;
    const p = pending.get(promiseId);
    if (p) { pending.delete(promiseId); p.resolve(result); }
  });
}

function timeoutFor(name: string): number {
  if (/^osc/i.test(name)) return 1500;
  // UNREAL BRIDGE's and BLENDER BRIDGE's pushes and polls [0.41.0, 0.72.0]: one that never completes must not hold its caller's in-flight flag for 120 s
  if (/^(unreal|blender)Bridge(Transport|SetLanes|SetMoods|Status|Clock)$/.test(name)) return 2000;
  // BACKUP [0.43.0]: the status poll and the clock ping, the same
  if (/^backup(Status|Clock)$/.test(name)) return 2000;
  // LIGHTACT API: its status poll, the same
  if (name === 'lightactApiStatus') return 2000;
  // opening or listing audio devices runs the driver scan, which can take minutes the first time
  if (name === 'startRealtimeAudio' || name === 'listRealtimeAudioDevices') return 15 * 60 * 1000;
  // a song's audio copied into the song library [0.68.0]: a long file off a slow stick or a network share
  if (name === 'fsCopyFile') return 15 * 60 * 1000;
  return 120000;
}

function withTimeout<T>(p: Promise<T>, ms: number, name: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`native ${name} timed out after ${ms} ms`)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

/** Call a native function. Rejects when neither JUCE nor a mock can serve it. */
export function invoke<T = unknown>(name: string, args: unknown[] = []): Promise<T> {
  const b = backend();
  if (b) {
    const direct = b[name];
    if (typeof direct === 'function') {
      return withTimeout(Promise.resolve((direct as (...a: unknown[]) => unknown)(...args)) as Promise<T>, timeoutFor(name), name);
    }
    if (typeof b.invoke === 'function') {
      return withTimeout(Promise.resolve(b.invoke(name, args)) as Promise<T>, timeoutFor(name), name);
    }
    if (nativeFunctions().includes(name)) {
      ensureCompletionListener(b);
      const promiseId = nextPromiseId++;
      const p = new Promise<T>((resolve) => { pending.set(promiseId, { resolve: resolve as (v: unknown) => void }); });
      b.emitEvent('__juce__invoke', { name, params: args, resultId: promiseId });
      return withTimeout(p, timeoutFor(name), name);
    }
  }
  const mock = mocks.get(name);
  if (mock) return Promise.resolve(mock(args)) as Promise<T>;
  return Promise.reject(new Error(`JUCE native bridge unavailable for ${name}`));
}

/**
 * Page → native with no completion [0.43.0]: an event the host's `withEventListener` takes (the BACKUP's
 * `strukture_backup_out`). The page → native direction is not dropped while the WebView is hidden, and nothing waits for
 * an answer that would be. A plain browser, or a host without the listener, drops it.
 */
export function emitNative(name: string, payload: unknown): void {
  try { backend()?.emitEvent(name, payload); } catch { /* the host went away */ }
}

/** Subscribe to a native event channel. Returns an unsubscribe function. */
export function onNativeEvent(name: NativeEvent | string, cb: (payload: unknown) => void): () => void {
  const b = backend();
  if (!b) return () => {};
  const handle = b.addEventListener(name, cb);
  return () => { b.removeEventListener?.(handle); };
}

/** Tell the host the page booted; safe to call in a plain browser. */
export function bootReady(note = 'strukture frontend mounted'): void {
  try {
    window.__STRUKTURE_BOOT_READY__ = true;
    window.__STRUKTURE_DIAG__?.ready(note);
  } catch { /* browser */ }
}

export function diagLog(message: string): void {
  try { window.__STRUKTURE_DIAG__?.log(message); } catch { /* browser */ }
}
