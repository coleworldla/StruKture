/**
 * NDI VIEWER (0.18.1): a proxy monitor of one NDI source, for the operator and for the MCP tools.
 * The native receiver (cpp/juce_app/src/NdiReceiver.h) takes the source's NDI preview stream, scales
 * every frame to a small JPEG and serves the latest one on a loopback HTTP port; the panel's <img>
 * and `ndi_frame` pull it from there. Nothing here is full resolution — it is for review, not output.
 */
import { create } from 'zustand';
import { invoke, isNative } from '@/bridge/juce';
import { log } from '@/log/log';

export interface NdiSource { name: string; url: string }

export interface NdiStatus {
  started: boolean;
  runtimeLoaded: boolean;
  runtimePath: string;
  runtimeVersion: string;
  error: string;
  /** the source asked for ('' = none) */
  wanted: string;
  connected: boolean;
  /** a frame arrived within the last 2 s */
  receiving: boolean;
  sourceWidth: number; sourceHeight: number;
  frameWidth: number; frameHeight: number;
  /** arriving frames per second, and the encoded (served) rate */
  fps: number;
  fpsOut: number;
  framesReceived: number; framesEncoded: number;
  frameSeq: number;
  lastFrameMs: number;
  jpegBytes: number;
  port: number;
  maxWidth: number; fpsCap: number;
  /** which NDI stream is received: the sender's preview (proxy) stream (~640 px at the source rate) or the full stream downscaled here (sharper, more bandwidth) */
  stream: 'proxy' | 'full';
  /** the sender's connection count for the receiver on (or coming on) screen — 0 = the sender has not accepted it yet */
  connections: number;
  /** a stream switch is coming up next to the running receiver; the picture keeps playing meanwhile [0.18.3] */
  switching: boolean;
  /** ms since the receiver for `wanted` was created while it has delivered nothing; 0 once frames flow */
  connectingMs: number;
  frameUrl: string; statusUrl: string;
  sources: NdiSource[];
  /** where the runtime was looked for, when it is missing */
  runtimeCandidates?: string[];
}

interface NdiState { status: NdiStatus | null; rev: number; watchers: number }
export const useNdi = create<NdiState>(() => ({ status: null, rev: 0, watchers: 0 }));

export const NDI_SIZES = [320, 480, 640, 960] as const;
/** encode caps — 30 for 30 fps timecode and clips [0.18.2]; a cap at or above the source rate passes every frame */
export const NDI_RATES = [5, 12, 24, 30, 60] as const;
export const NDI_TOOLS_URL = 'https://ndi.video/tools/';

const n = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const s = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The native status object, defaulted field by field (an old host or a test mock may omit some). */
export function normalizeNdiStatus(r: unknown): NdiStatus {
  const o = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
  const sources = Array.isArray(o.sources)
    ? (o.sources as unknown[]).map((x) => { const e = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>; return { name: s(e.name), url: s(e.url) }; }).filter((x) => x.name)
    : [];
  return {
    started: !!o.started, runtimeLoaded: !!o.runtimeLoaded, runtimePath: s(o.runtimePath), runtimeVersion: s(o.runtimeVersion), error: s(o.error),
    wanted: s(o.wanted), connected: !!o.connected, receiving: !!o.receiving,
    sourceWidth: n(o.sourceWidth), sourceHeight: n(o.sourceHeight), frameWidth: n(o.frameWidth), frameHeight: n(o.frameHeight),
    fps: n(o.fps), fpsOut: n(o.fpsOut), framesReceived: n(o.framesReceived), framesEncoded: n(o.framesEncoded), frameSeq: n(o.frameSeq), lastFrameMs: n(o.lastFrameMs), jpegBytes: n(o.jpegBytes),
    port: n(o.port), maxWidth: n(o.maxWidth, 480), fpsCap: n(o.fpsCap, 12), stream: o.stream === 'full' ? 'full' : 'proxy', connections: n(o.connections), switching: !!o.switching, connectingMs: n(o.connectingMs), frameUrl: s(o.frameUrl), statusUrl: s(o.statusUrl),
    sources,
    runtimeCandidates: Array.isArray(o.runtimeCandidates) ? (o.runtimeCandidates as unknown[]).map(s).filter(Boolean) : undefined,
  };
}

async function call(name: string, args: unknown[] = []): Promise<NdiStatus | null> {
  if (!isNative()) return null;
  try {
    const st = normalizeNdiStatus(await invoke<unknown>(name, args));
    useNdi.setState((x) => ({ status: st, rev: x.rev + 1 }));
    return st;
  } catch (e) {
    log('warn', 'ndi', `${name} · ${(e as Error).message}`);
    return null;
  }
}

/** Ask the host for the state (starts the finder and the frame server on the first call). */
export const refreshNdi = (): Promise<NdiStatus | null> => call('ndiStatus');

/** Receive `name` on the proxy stream ('' disconnects). */
export async function connectNdi(name: string): Promise<NdiStatus | null> {
  const st = await call('ndiConnect', [name]);
  if (st) log('info', 'ndi', name ? `→ ${name} · proxy ${st.maxWidth} px · ${st.fpsCap} fps cap` : 'disconnected');
  return st;
}
export const disconnectNdi = (): Promise<NdiStatus | null> => connectNdi('');

/**
 * Proxy size (longest side), encode cap, and which NDI stream to receive: the sender's preview
 * (proxy) stream, small and cheap on the wire, or the full stream downscaled by the host, sharper
 * at the full stream's bandwidth. Both arrive at the source frame rate [0.18.2].
 */
export async function configureNdi(maxWidth: number, fpsCap: number, stream?: 'proxy' | 'full'): Promise<NdiStatus | null> {
  const st = await call('ndiConfigure', [Math.round(maxWidth), Math.round(fpsCap), null, stream ?? null]);
  if (st) log('info', 'ndi', `${st.stream === 'full' ? 'full stream' : 'proxy stream'} → ${st.maxWidth} px · ${st.fpsCap} fps cap`);
  return st;
}

/** The frame server URL with a cache-buster (the <img> reloads it at the encode cap). */
export function ndiFrameUrl(tick: number): string {
  const st = useNdi.getState().status;
  return st?.frameUrl ? `${st.frameUrl}?s=${tick}` : '';
}

let timer: ReturnType<typeof setInterval> | null = null;
/** Keep the status fresh while a panel shows it (2 Hz, one timer however many panels). */
export function watchNdi(): () => void {
  useNdi.setState((x) => ({ watchers: x.watchers + 1 }));
  if (!timer) {
    void refreshNdi();
    timer = setInterval(() => { void refreshNdi(); }, 500);
  }
  return () => {
    useNdi.setState((x) => ({ watchers: Math.max(0, x.watchers - 1) }));
    if (useNdi.getState().watchers === 0 && timer) { clearInterval(timer); timer = null; }
  };
}

/**
 * The frame server URL for "the first frame newer than `afterSeq`" — the server holds the request up
 * to a second until one is encoded, so a loop of these shows every frame once, in order, at the
 * source's pace (30 fps stays 30 distinct frames) instead of sampling on a timer.
 */
export function ndiNextFrameUrl(afterSeq: number): string {
  const st = useNdi.getState().status;
  return st?.frameUrl ? `${st.frameUrl}?after=${Math.max(0, Math.floor(afterSeq))}` : '';
}

/**
 * The latest proxy frame as base64 JPEG — the MCP `ndi_frame` tool. With `afterSeq` it waits (≤ 1 s)
 * for a frame newer than that sequence. Null when there is none.
 */
export async function fetchNdiFrame(afterSeq?: number): Promise<{ data: string; bytes: number; seq: number } | null> {
  const st = useNdi.getState().status?.frameUrl ? useNdi.getState().status : await refreshNdi();
  if (!st?.frameUrl) return null;
  const r = await fetch(afterSeq !== undefined ? ndiNextFrameUrl(afterSeq) : `${st.frameUrl}?s=${Date.now()}`, { cache: 'no-store' });
  if (r.status !== 200) return null;
  const buf = new Uint8Array(await r.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return { data: btoa(bin), bytes: buf.length, seq: Number(r.headers.get('X-Frame-Seq') || st.frameSeq) };
}

/** One line for captions and the MCP: what is on screen. */
export function ndiLine(st: NdiStatus | null): string {
  if (!st) return 'NDI · desktop app only';
  if (!st.runtimeLoaded) return 'NDI runtime not found';
  if (!st.wanted) return `NDI · ${st.sources.length} source${st.sources.length === 1 ? '' : 's'} found`;
  if (!st.connected) return `NDI · ${st.wanted} · connecting…`;
  if (!st.receiving) return st.connections > 0
    ? `NDI · ${st.wanted} · connected to the sender, no video yet`
    : `NDI · ${st.wanted} · waiting for the sender to accept the connection${st.connectingMs > 1000 ? ` · ${Math.round(st.connectingMs / 1000)} s` : ''}`;
  return `NDI · ${st.wanted} · ${st.sourceWidth}×${st.sourceHeight} @ ${st.fps.toFixed(1)} fps → ${st.frameWidth}×${st.frameHeight} @ ${st.fpsOut.toFixed(1)} fps`;
}
