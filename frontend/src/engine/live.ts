/**
 * LIVE ANALYSIS — the ANALYSIS band workflow on a live input. Inside the JUCE
 * host the native realtime analyzer supplies a 64-band spectrum with every
 * snapshot; in the browser a selectable input device is opened through
 * getUserMedia and analysed with an AnalyserNode. Both feed the same 64-band
 * frame (31 Hz – 16 kHz, dB-normalised 0..1 over a 36 dB window), the shared
 * bands get live levels / hits, and the realtime lanes + routing follow.
 */
import { create } from 'zustand';
import { E, type Band } from './state';
import { AN_DB, AN_FMIN, AN_FMAX } from './bands';
import { RT_ZERO, rtSourceOpts, setExternalVals, setRtSource, startRealtimeCapture, stopRealtimeCapture, useRealtime, type RtVals } from './realtime';
import { markDirty } from './tick';
import { isNative } from '@/bridge/juce';
import { clearLogOnce, log, logOnce } from '@/log/log';

export const LIVE_BANDS = 64;
/** history ring per band: ~10 s at 30 fps */
export const LIVE_HIST = 300;

export interface LiveDevice { id: string; name: string }

interface LiveState {
  running: boolean;
  /** browser: MediaDevices deviceId ('default'); native: realtime source id */
  source: string;
  devices: LiveDevice[];
  status: string;
  rev: number;
}

export const useLive = create<LiveState>(() => ({ running: false, source: isNative() ? 'system_loopback' : 'default', devices: [], status: 'idle', rev: 0 }));
const bump = () => useLive.setState((s) => ({ rev: s.rev + 1 }));

/** Current 64-band frame (0..1). */
export const liveSpec = new Float32Array(LIVE_BANDS);
let specAt = 0;

/** a capture that says nothing for this long is gone (rtNativeLive's rule) */
const INPUT_LOST_MS = 1000;
const LOST_KEY = 'live input';
/** the last snapshot of a running capture and when it came [0.64.0]; `lost`: none for a second */
let heard: { snap: unknown; at: number } = { snap: null, at: 0 };
let lost = false;
function setLost(on: boolean): void {
  if (lost === on) return;
  lost = on;
  bump();
}

/** Per-band level history (dB-normalised 0..1) and hit bookkeeping, keyed by band id. */
const hist = new Map<string, Float32Array>();
const smooth = new Map<string, number>();
const wasAbove = new Map<string, boolean>();
const lastHitAt = new Map<string, number>();
export const liveHitTimes = new Map<string, number[]>();
let histPos = 0;
let frames = 0;

export function liveHistory(id: string): Float32Array | null { return hist.get(id) || null; }
export function liveHistPos(): number { return histPos; }
export function liveFrames(): number { return frames; }

/** Band centre frequency of live band `b`. */
export function liveBandFreq(b: number): number {
  return AN_FMIN * Math.pow(AN_FMAX / AN_FMIN, (b + 0.5) / LIVE_BANDS);
}

/**
 * Fold AnalyserNode dB bins (dBFS, `fftSize/2` of them at sample rate `sr`)
 * into the 64 log bands, dB-normalised 0..1 like the native analyzer.
 */
export function foldDbBins(dbBins: Float32Array, sr: number, fftSize: number, out: Float32Array = liveSpec): Float32Array {
  const nb = dbBins.length;
  for (let b = 0; b < LIVE_BANDS; b++) {
    const f0 = AN_FMIN * Math.pow(AN_FMAX / AN_FMIN, b / LIVE_BANDS);
    const f1 = AN_FMIN * Math.pow(AN_FMAX / AN_FMIN, (b + 1) / LIVE_BANDS);
    const k0 = Math.max(1, Math.min(nb - 1, Math.floor((f0 * fftSize) / sr)));
    const k1 = Math.max(k0, Math.min(nb - 1, Math.floor((f1 * fftSize) / sr)));
    let s = 0;
    for (let k = k0; k <= k1; k++) s += Math.pow(10, dbBins[k] / 20);
    const mag = (s / (k1 - k0 + 1)) * 4;
    const db = 20 * Math.log10(Math.max(1e-6, mag));
    out[b] = Math.max(0, Math.min(1, (db + AN_DB) / AN_DB));
  }
  return out;
}

/** Live level of a band in dB (−36…0): mean of the live bands inside [lo, hi]. */
export function liveBandDb(bd: Band, spec: Float32Array = liveSpec): number {
  let s = 0;
  let c = 0;
  for (let b = 0; b < LIVE_BANDS; b++) { const f = liveBandFreq(b); if (f >= bd.lo && f <= bd.hi) { s += spec[b]; c++; } }
  if (!c) { const b = Math.max(0, Math.min(LIVE_BANDS - 1, Math.round((Math.log(Math.sqrt(bd.lo * bd.hi) / AN_FMIN) / Math.log(AN_FMAX / AN_FMIN)) * LIVE_BANDS))); s = spec[b]; c = 1; }
  return (s / c) * AN_DB - AN_DB;
}

export function liveBandLevel01(bd: Band): number {
  const v = smooth.get(bd.id);
  return v == null ? 0 : Math.max(0, Math.min(1, (v + AN_DB) / AN_DB));
}

/** Hit state machine for one band (exposed for tests): true on the rising edge, ≥ 90 ms apart. */
export function detectHit(id: string, levelDb: number, thr: number, nowMs: number): boolean {
  const on = levelDb >= thr;
  const prev = wasAbove.get(id) || false;
  wasAbove.set(id, on);
  if (on && !prev && nowMs - (lastHitAt.get(id) ?? -1e9) > 90) { lastHitAt.set(id, nowMs); return true; }
  return false;
}

/** Realtime lane values derived from the live spectrum (browser path; native uses PulseNet). */
export function valsFromSpectrum(spec: Float32Array, prevSpec: Float32Array | null): RtVals {
  const mean = (lo: number, hi: number) => { let s = 0; let c = 0; for (let b = 0; b < LIVE_BANDS; b++) { const f = liveBandFreq(b); if (f >= lo && f < hi) { s += spec[b]; c++; } } return c ? s / c : 0; };
  const energy = mean(AN_FMIN, AN_FMAX + 1);
  const low = mean(AN_FMIN, 200);
  const bass = mean(AN_FMIN, 120);
  const mid = mean(200, 2000);
  const high = mean(2000, AN_FMAX + 1);
  const vocal = mean(200, 3400);
  let num = 0;
  let den = 0;
  for (let b = 0; b < LIVE_BANDS; b++) { num += spec[b] * b; den += spec[b]; }
  const brightness = den > 0 ? num / den / (LIVE_BANDS - 1) : 0;
  let flux = 0;
  if (prevSpec) for (let b = 0; b < LIVE_BANDS; b++) flux += Math.max(0, spec[b] - prevSpec[b]);
  const onset = Math.min(1, (flux / LIVE_BANDS) * 6);
  const density = Math.min(1, onset * 0.6 + low * 0.4);
  return { energy, low, bass, mid, high, vocal, brightness, density, onset, drumsLikelihood: Math.min(1, density * 0.7 + low * 0.4), activity: energy };
}

// ---------- browser input (getUserMedia + AnalyserNode) ----------
let ac: AudioContext | null = null;
let stream: MediaStream | null = null;
let analyser: AnalyserNode | null = null;
let dbBins: Float32Array<ArrayBuffer> | null = null;
const prevSpec = new Float32Array(LIVE_BANDS);

export async function refreshLiveDevices(): Promise<LiveDevice[]> {
  if (isNative()) {
    const devices = rtSourceOpts().map((o) => ({ id: o.v, name: o.name }));
    useLive.setState({ devices });
    bump();
    return devices;
  }
  try {
    const list = await navigator.mediaDevices.enumerateDevices();
    const devices = list.filter((d) => d.kind === 'audioinput').map((d, i) => ({ id: d.deviceId || 'default', name: d.label || `Input ${i + 1}` }));
    if (!devices.length) devices.push({ id: 'default', name: 'Default input' });
    useLive.setState({ devices });
    bump();
    return devices;
  } catch (e) {
    log('warn', 'live', `input list · ${(e as Error).message}`);
    return [];
  }
}

export function setLiveSource(id: string): void {
  useLive.setState({ source: id });
  const name = useLive.getState().devices.find((d) => d.id === id)?.name || id;
  log('info', 'live', `input → ${name}`);
  bump();
  if (useLive.getState().running) void startLive();
}

export async function startLive(): Promise<boolean> {
  const s = useLive.getState();
  if (isNative()) {
    setRtSource(s.source);
    const ok = await startRealtimeCapture();
    useLive.setState({ running: ok, status: ok ? 'LIVE · native tap' : 'capture failed' });
    resetHistory();
    bump();
    return ok;
  }
  await stopBrowser();
  try {
    const constraints: MediaStreamConstraints = { audio: { deviceId: s.source && s.source !== 'default' ? { exact: s.source } : undefined, echoCancellation: false, autoGainControl: false, noiseSuppression: false } };
    stream = await navigator.mediaDevices.getUserMedia(constraints);
    ac = ac || new AudioContext();
    await ac.resume();
    const src = ac.createMediaStreamSource(stream);
    analyser = ac.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0;
    src.connect(analyser);
    dbBins = new Float32Array(analyser.frequencyBinCount);
    const label = stream.getAudioTracks()[0]?.label || 'input';
    useLive.setState({ running: true, status: `LIVE · ${label}` });
    resetHistory();
    log('info', 'live', `analysing "${label}" · ${ac.sampleRate} Hz`);
    void refreshLiveDevices(); // labels become available once a stream is open
    bump();
    return true;
  } catch (e) {
    const msg = (e as Error).message || String(e);
    useLive.setState({ running: false, status: `input unavailable · ${msg}` });
    log('error', 'live', `could not open the input · ${msg}`);
    bump();
    return false;
  }
}

async function stopBrowser() {
  if (stream) { for (const tr of stream.getTracks()) tr.stop(); stream = null; }
  analyser = null;
  dbBins = null;
}

export async function stopLive(): Promise<void> {
  if (isNative()) await stopRealtimeCapture();
  else await stopBrowser();
  setExternalVals(null);
  liveSpec.fill(0);
  useLive.setState({ running: false, status: 'idle' });
  log('info', 'live', 'stopped');
  bump();
  markDirty();
}

export function toggleLive(): void {
  if (useLive.getState().running) void stopLive(); else void startLive();
}

export function liveRunning(): boolean {
  return useLive.getState().running;
}

function resetHistory() {
  hist.clear();
  smooth.clear();
  wasAbove.clear();
  lastHitAt.clear();
  liveHitTimes.clear();
  histPos = 0;
  frames = 0;
  prevSpec.fill(0);
  heard = { snap: null, at: performance.now() };
  lost = false;
  clearLogOnce(LOST_KEY);
}

/**
 * Called once per animation frame by the tick loop while running: pulls the
 * newest spectrum, updates band levels / hits and (browser) the lane values.
 */
export function livePushFrame(nowMs = performance.now()): void {
  if (!useLive.getState().running) return;
  if (isNative()) {
    const snap = useRealtime.getState().snapshot as { active?: boolean; spectrum?: number[] } | null;
    if (snap?.active && snap !== heard.snap) heard = { snap, at: nowMs };
    const quietMs = nowMs - heard.at;
    // the capture stopped, or its snapshots did: its last sound is not what plays now — 0, until it is back
    const sp = snap?.active && quietMs < INPUT_LOST_MS ? snap.spectrum : undefined;
    if (sp && sp.length >= LIVE_BANDS) { for (let b = 0; b < LIVE_BANDS; b++) liveSpec[b] = Math.max(0, Math.min(1, Number(sp[b]) || 0)); specAt = nowMs; } else liveSpec.fill(0);
    if (quietMs >= INPUT_LOST_MS) logOnce('warn', 'live', LOST_KEY, 'no input — the capture stopped or its device is gone: the live bands read 0 until it is back');
    else clearLogOnce(LOST_KEY);
    setLost(quietMs >= INPUT_LOST_MS);
  } else if (analyser && dbBins && ac) {
    analyser.getFloatFrequencyData(dbBins);
    foldDbBins(dbBins, ac.sampleRate, analyser.fftSize, liveSpec);
    specAt = nowMs;
    setExternalVals(valsFromSpectrum(liveSpec, frames ? prevSpec : null));
  }
  // band levels (smoothed like anRecompute), history ring, hits
  for (const bd of E.bands) {
    const raw = liveBandDb(bd);
    const a = Math.exp(-1 / Math.max(1, (bd.smooth || 0) * 12));
    const prev = smooth.get(bd.id);
    const y = prev == null || raw > prev ? raw : prev * a + raw * (1 - a);
    smooth.set(bd.id, y);
    let ring = hist.get(bd.id);
    if (!ring) { ring = new Float32Array(LIVE_HIST).fill(0); hist.set(bd.id, ring); }
    ring[histPos] = Math.max(0, Math.min(1, (y + AN_DB) / AN_DB));
    if (detectHit(bd.id, y, bd.thr, nowMs)) {
      let hits = liveHitTimes.get(bd.id);
      if (!hits) { hits = []; liveHitTimes.set(bd.id, hits); }
      hits.push(nowMs);
      while (hits.length && nowMs - hits[0] > 12000) hits.shift();
    }
  }
  prevSpec.set(liveSpec);
  histPos = (histPos + 1) % LIVE_HIST;
  frames += 1;
}

export function liveSpecAge(nowMs = performance.now()): number {
  return nowMs - specAt;
}

/** Status line for the header. */
export function liveStatus(): { text: string; fg: string } {
  const s = useLive.getState();
  if (s.running && lost) return { text: 'NO INPUT · the bands read 0', fg: '#ffc94d' };
  if (s.running) return { text: s.status || 'LIVE', fg: '#6ee7b7' };
  return { text: s.status && s.status !== 'idle' ? s.status : 'IDLE · press ● START', fg: s.status && s.status !== 'idle' ? '#ffc94d' : '#575d6d' };
}

export { RT_ZERO };
