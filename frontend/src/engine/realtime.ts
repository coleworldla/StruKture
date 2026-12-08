/**
 * REALTIME — live-input lanes. In the browser the lanes mirror the loaded
 * song's analysis while it plays (the prototype's `rtVals`). Inside the JUCE
 * host the native realtime analyzer (PulseNet, 15 Hz) can be started on a
 * capture source, and its `strukture_realtime_audio` snapshots drive the same
 * lanes, routing sources and `/strukture/realtime/*` publishing.
 */
import { create } from 'zustand';
import { E } from './state';
import { useTransport } from './clock';
import { invoke, isNative, onNativeEvent } from '@/bridge/juce';
import { useSettings } from '@/settings/settings';
import { log } from '@/log/log';
import { markProjectDirty } from './projectStore';
import { noteCapture } from './machineHealth';
import { useAppInfo } from './appInfo';

export const RT_LANES: [RtKey, string][] = [
  ['energy', '#ff4d8f'], ['low', '#ff5c33'], ['mid', '#ffc94d'], ['high', '#7dd8ff'], ['bass', '#ff8a3d'], ['vocal', '#e8a94e'],
  ['brightness', '#b48cff'], ['density', '#6ee7b7'], ['onset', '#e8eaf0'], ['drumsLikelihood', '#8a90a0'], ['activity', '#a8aec0'],
];

export type RtKey = 'energy' | 'low' | 'bass' | 'mid' | 'high' | 'vocal' | 'brightness' | 'density' | 'onset' | 'drumsLikelihood' | 'activity';
export type RtVals = Record<RtKey, number>;

export const RT_ZERO = (): RtVals => ({ energy: 0, low: 0, bass: 0, mid: 0, high: 0, vocal: 0, brightness: 0, density: 0, onset: 0, drumsLikelihood: 0, activity: 0 });

export interface RtDevice {
  v: string;
  name: string;
  type: string;
  captureBackend: string;
  endpointId: string;
  routeType: string;
  nativeSystemAudio: boolean;
}

/** Native realtime snapshot fields the UI reads. */
export interface RtSnapshot {
  active: boolean;
  status: string;
  error?: string;
  modelLoaded?: boolean;
  modelId?: string;
  modelVersion?: string;
  /** explicit_project_path · installed_default · bundled_default (the Seed 31 model shipped with the app) · none */
  modelSelectionSource?: string;
  modelArtifactSha256?: string;
  /** which rule drives onset / drums and their events: model · dsp (model lanes off) · none */
  modelEventSource?: string;
  modelFrontEnd?: boolean;
  deviceName?: string;
  /** the capture's input channels as opened (DECK SYNC › MIX › INPUTS picks among them) */
  inputChannels?: number;
  captureBackend?: string;
  permission?: string;
  levelDb?: number;
  /** the input's latency (ms) as the device reports it */
  latencyMs?: number;
  tempoBpm?: number;
  framesProcessed?: number;
  values?: Partial<Record<string, number | boolean>>;
  /** 64 log bands 31 Hz – 16 kHz, dB-normalised 0..1 (LIVE ANALYSIS) */
  spectrum?: number[];
  /** the capture's block size and stream counters, as the host reports them (machine health) [0.40.0] */
  blockSize?: number;
  discontinuities?: number;
  queueOverflowDroppedFrames?: number;
  analysisStreamGeneration?: number;
  /** the input device's callback load (0..1) and xruns; −1 for the Windows system-audio tap and with no device open [0.40.0] */
  callbackLoad?: number;
  xruns?: number;
}

interface RtState {
  /** capture source id: prototype's three built-ins or `dev:<name>` from the native list */
  source: string;
  devices: RtDevice[];
  /** native capture running */
  capturing: boolean;
  snapshot: RtSnapshot | null;
  /** per-lane output gain (README: per-lane gain lives in the REALTIME panel) */
  gains: Record<string, number>;
  rev: number;
}

export const RT_BUILTIN_SOURCES: { v: string; name: string }[] = [
  { v: 'system_loopback', name: 'System audio output (native tap)' },
  { v: 'hardware_input', name: 'Hardware input' },
  { v: 'default_input', name: 'BlackHole 2ch (legacy)' },
];

export const useRealtime = create<RtState>(() => ({ source: 'system_loopback', devices: [], capturing: false, snapshot: null, gains: {}, rev: 0 }));

const bump = () => useRealtime.setState((s) => ({ rev: s.rev + 1 }));

/** Latest native values (module-level so the tick loop reads without a store lookup). */
let nativeVals: RtVals | null = null;
let nativeAt = 0;
let unsubEvent: (() => void) | null = null;

function mapValues(values: Partial<Record<string, number | boolean>> | undefined): RtVals {
  const n = (k: string, d = 0) => { const v = values?.[k]; return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : d; };
  const low = n('low');
  const mid = n('mid');
  const high = n('high');
  const energy = n('energy');
  const onset = n('onset');
  const drums = n('drumsLikelihood', n('drums'));
  return {
    energy, low, mid, high,
    bass: n('bassLikelihood', n('bass', low)),
    vocal: n('vocalLikelihood', n('vocal')),
    brightness: n('brightness', high),
    density: n('density', drums),
    onset,
    drumsLikelihood: drums,
    activity: n('activity', energy),
  };
}

export function rtSourceOpts(): { v: string; name: string }[] {
  const s = useRealtime.getState();
  const devs = s.devices.map((d) => ({ v: d.v, name: d.nativeSystemAudio ? `${d.name} (native tap)` : `${d.name} · ${d.type}` }));
  const seen = new Set(devs.map((d) => d.v));
  return [...RT_BUILTIN_SOURCES.filter((o) => !seen.has(o.v)), ...devs];
}

/** the user picked a source this session (REALTIME select or Settings › AUDIO): boot no longer overrides it */
let sourceTouched = false;

/**
 * Settings › AUDIO names the capture device, but a restart used to leave the
 * REALTIME source on the default loopback until the device was re-picked.
 * Apply the saved choice once the device list is known; a source picked
 * this session wins.
 */
export function adoptSettingsSource(): string {
  const set = useSettings.getState().set;
  const s = useRealtime.getState();
  if (sourceTouched) return s.source;
  // a saved dev:<type>:<name> is honoured even before (or without) a device scan
  const want = set.inDev?.startsWith('dev:')
    ? set.inDev
    : set.capture === 'hardware' ? 'hardware_input' : set.capture === 'default' ? 'default_input' : 'system_loopback';
  if (want !== s.source) { useRealtime.setState({ source: want }); bump(); }
  return want;
}

export function setRtSource(v: string): void {
  sourceTouched = true;
  const opt = rtSourceOpts().find((o) => o.v === v);
  useRealtime.setState({ source: v });
  log('info', 'realtime', `capture source → ${opt ? opt.name : v}`);
  bump();
  if (useRealtime.getState().capturing) void startRealtimeCapture();
}

export function setRtGain(k: string, g: number): void {
  const gains = { ...useRealtime.getState().gains, [k]: Math.max(0, Math.min(4, Number.isFinite(g) ? g : 1)) };
  useRealtime.setState({ gains });
  bump();
  markProjectDirty('project');
}

export function rtGain(k: string): number {
  const g = useRealtime.getState().gains[k];
  return g == null ? 1 : g;
}

export function setRtGains(g: Record<string, number>): void {
  useRealtime.setState({ gains: { ...g } });
  bump();
}

/** Ask the host for its capture endpoints (native only). */
export async function refreshRtDevices(): Promise<RtDevice[]> {
  if (!isNative()) return [];
  try {
    const res = await invoke<{ ok?: boolean; inputs?: Record<string, unknown>[]; loopbackStatus?: { message?: string; status?: string } }>('listRealtimeAudioDevices', []);
    const devices: RtDevice[] = (res?.inputs || []).map((d) => {
      const name = String(d.name ?? '');
      const type = String(d.type ?? '');
      return {
        v: `dev:${type}:${name}`, name, type,
        captureBackend: String(d.captureBackend ?? ''), endpointId: String(d.endpointId ?? ''), routeType: String(d.routeType ?? ''),
        nativeSystemAudio: !!d.nativeSystemAudio,
      };
    });
    useRealtime.setState({ devices });
    if (res?.loopbackStatus?.message) log('info', 'realtime', `${devices.length} capture endpoint${devices.length === 1 ? '' : 's'} · ${res.loopbackStatus.message}`);
    adoptSettingsSource();
    bump();
    return devices;
  } catch (e) {
    log('warn', 'realtime', `device list · ${(e as Error).message}`);
    return [];
  }
}

function applySnapshot(snap: RtSnapshot | null) {
  noteCapture(snap, performance.now());   // machine health [0.40.0]: the stream's gaps and the device's callback load
  useRealtime.setState({ snapshot: snap, capturing: !!snap?.active });
  if (snap?.active) { nativeVals = mapValues(snap.values); nativeAt = performance.now(); }
  else nativeVals = null;
}

/** Start the native realtime analyzer on the selected source. */
/**
 * Settings › MODELS → the native start options [0.18.0]. OFF sends no model at all (the DSP lanes,
 * as before 0.17.48), BUNDLED lets the shipped Seed 31 network load, FILE names a project's own
 * native GRU .json; a FILE mode without an absolute path runs like OFF. The EXPERIMENTAL onset /
 * drums toggle only means something while a model runs. A build with no bundled model (the public
 * builds, 0.62.0) runs BUNDLED like OFF, and the project keeps its choice.
 */
export function pulseNetStartOptions(set: { pulseModel?: string; pulsePath?: string; pulseModelEvents?: boolean }): Record<string, unknown> {
  const mode = set.pulseModel || 'OFF';
  const abs = !!set.pulsePath && /^([a-zA-Z]:[\\/]|\/)/.test(set.pulsePath);
  const events = set.pulseModelEvents ? { experimentalModelEvents: true } : {};
  if (mode === 'FILE' && abs) return { pulseNetModelPath: set.pulsePath, ...events };
  if (mode === 'BUNDLED' && useAppInfo.getState().bundledPulseNet !== false) return { ...events };
  return { pulseNetOff: true };
}

export async function startRealtimeCapture(): Promise<boolean> {
  if (!isNative()) { log('warn', 'realtime', 'native capture needs the desktop host — lanes follow the loaded song while it plays'); return false; }
  const s = useRealtime.getState();
  const set = useSettings.getState().set;
  const dev = s.devices.find((d) => d.v === s.source);
  const opts: Record<string, unknown> = {
    captureSource: dev ? (dev.routeType || 'system_loopback') : s.source === 'system_loopback' ? 'system_loopback' : 'hardware_input',
    inputChannels: Number(set.inCh) || 2,
  };
  if (dev) { opts.deviceName = dev.name; opts.deviceType = dev.type; opts.captureBackend = dev.captureBackend; opts.endpointId = dev.endpointId; }
  else if (s.source.startsWith('dev:')) {
    // not (yet) in the scanned list: the id itself names the device — dev:<type>:<name>
    const rest = s.source.slice(4);
    const colon = rest.indexOf(':');
    if (colon > 0) { opts.deviceType = rest.slice(0, colon); opts.deviceName = rest.slice(colon + 1); opts.captureSource = /loopback|what u hear|stereo mix/i.test(rest) ? 'system_loopback' : 'hardware_input'; }
  }
  Object.assign(opts, pulseNetStartOptions(set));
  if (!unsubEvent) unsubEvent = onNativeEvent('strukture_realtime_audio', (p) => { applySnapshot(p as RtSnapshot); });
  try {
    const res = await invoke<{ ok?: boolean; error?: string; snapshot?: RtSnapshot }>('startRealtimeAudio', [opts]);
    applySnapshot(res?.snapshot ?? null);
    if (res?.ok === false || !res?.snapshot?.active) {
      log('error', 'realtime', `capture failed · ${res?.error || res?.snapshot?.error || res?.snapshot?.status || 'unknown'}`);
      bump();
      return false;
    }
    const snap = res.snapshot;
    log('info', 'realtime', `capture live · ${snap.deviceName || opts.captureSource} · ${snap.captureBackend || ''} · model ${snap.modelLoaded
      ? `loaded · ${snap.modelVersion || snap.modelId || 'pulsenet'} · ${snap.modelSelectionSource || 'source ?'} · onset/drums ${snap.modelEventSource || '?'}${snap.modelArtifactSha256 ? ` · sha256 ${snap.modelArtifactSha256}` : ''}`
      : opts.pulseNetOff ? 'off · DSP lanes' : 'NOT loaded (fail-closed)'}`);
    bump();
    return true;
  } catch (e) {
    const msg = (e as Error).message || '';
    if (/timed out/.test(msg)) log('warn', 'realtime', 'still opening the input · the first scan of the audio drivers can take a while · capture goes live on its own when it finishes');
    else log('error', 'realtime', `capture · ${msg}`);
    bump();
    return false;
  }
}

export async function stopRealtimeCapture(): Promise<void> {
  if (!isNative()) return;
  try {
    const res = await invoke<{ snapshot?: RtSnapshot }>('stopRealtimeAudio', []);
    applySnapshot(res?.snapshot ? { ...res.snapshot, active: false } : null);
  } catch (e) {
    log('warn', 'realtime', `stop · ${(e as Error).message}`);
    applySnapshot(null);
  }
  log('info', 'realtime', 'capture stopped');
  bump();
}

export function toggleRealtimeCapture(): void {
  if (useRealtime.getState().capturing) void stopRealtimeCapture(); else void startRealtimeCapture();
}

/** True while native capture feeds the lanes (snapshot younger than a second). */
export function rtNativeLive(): boolean {
  return nativeVals != null && performance.now() - nativeAt < 1000;
}

/** The LIVE panel's browser analyser publishes its lane values here (null = stop). */
export function setExternalVals(v: RtVals | null): void {
  nativeVals = v;
  nativeAt = v ? performance.now() : 0;
}

/** Prototype `rtVals`: the loaded song's analysis at frame `fi` (only while playing). */
export function rtValsFromAnalysis(fi: number, playing = useTransport.getState().playing): RtVals {
  const A = E.A;
  if (!A || !playing) return RT_ZERO();
  const C = A.C;
  const i = Math.max(0, Math.min(C.energy.length - 1, fi));
  let s = 0;
  let c = 0;
  for (let j = Math.max(0, i - 4); j < Math.min(C.full.length, i + 5); j++) { s += C.full[j]; c++; }
  return {
    energy: C.energy[i], low: C.low[i], bass: C.bass[i], mid: C.mid[i], high: C.high[i], vocal: C.vocal ? C.vocal[i] : 0,
    brightness: C.brightness[i], density: C.density[i], onset: A.flux[i] ?? 0,
    drumsLikelihood: Math.min(1, C.density[i] * 0.7 + C.low[i] * 0.4), activity: s / (c || 1),
  };
}

/** Current lane values: native capture when live, else the song analysis while playing. */
export function currentRtVals(fi: number): RtVals {
  if (rtNativeLive()) return nativeVals!;
  return rtValsFromAnalysis(fi);
}

export function rtLive(): boolean {
  return rtNativeLive() || useTransport.getState().playing;
}

/** Header caption: LIVE · <source> / IDLE (prototype rtStatus). */
export function rtStatus(): { text: string; fg: string } {
  const s = useRealtime.getState();
  if (rtNativeLive()) return { text: `LIVE · ${s.snapshot?.active ? s.snapshot.deviceName || 'capture' : 'live input'}`, fg: '#6ee7b7' };
  if (s.capturing) return { text: 'ARMED · waiting for frames', fg: '#ffc94d' };
  if (useTransport.getState().playing) return { text: `LIVE · ${s.source === 'system_loopback' ? 'system output' : 'input'}`, fg: '#6ee7b7' };
  return { text: 'IDLE', fg: '#575d6d' };
}

/** Model line under the CAPTURE row. */
export function rtModelText(): string {
  const snap = useRealtime.getState().snapshot;
  if (snap) return snap.modelLoaded ? `model: ${snap.modelId || 'pulsenet'} · loaded` : snap.modelSelectionSource === 'off_by_project' ? 'model: off · DSP lanes' : 'model: pulsenet · not loaded';
  return isNative() ? 'model: pulsenet · idle' : 'model: pulsenet · file analysis';
}
