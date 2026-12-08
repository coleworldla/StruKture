/**
 * LTC OUT through StruKture's own audio engine [0.38.1] — where the page cannot pick an output device for its timecode
 * (macOS WebKit has no AudioContext.setSinkId: the page's LTC could only share the music's output). The native side
 * plays LTC generated from the sending Generator's show clock (the one MTC and Art-Net carry) into the device named
 * in Settings › TIMECODE › LTC OUT: "StruKture TC Out" (the Mac's own virtual cable, installed from there), an
 * interface output, any output. HOLD / SILENT, the level and the channel are the same settings; the Timecode lead is
 * in the Generator's clock already (the one MTC and Art-Net carry), so it is not sent again.
 */
import { create } from 'zustand';
import { invoke, isNative } from '@/bridge/juce';
import { log } from '@/log/log';
import { useSettings } from '@/settings/settings';
import { noteLtcOut } from './machineHealth';

/** `callbackLoad` (0..1) and `xruns` of its device as the host reports them, −1 with no device; absent from an older host [0.40.0] */
export interface NativeLtcStatus { state: 'off' | 'starting' | 'running' | 'error'; device: string; deviceType: string; sampleRate: number; outputLatencyMs: number; channels: number; channel: number; error: string; renderedFrames: number; callbackLoad?: number; xruns?: number }
/** "StruKture TC Out" on this machine: a Mac carries it in the app and installs it with one administrator prompt */
export interface TcDeviceStatus { supported: boolean; installed: boolean; bundled?: boolean; path?: string; error?: string }
export interface NativeOut { type: string; name: string }

interface NativeLtcState { devices: NativeOut[]; status: NativeLtcStatus | null; tcDevice: TcDeviceStatus | null; installing: boolean; rev: number }
export const useNativeLtc = create<NativeLtcState>(() => ({ devices: [], status: null, tcDevice: null, installing: false, rev: 0 }));

export const TC_OUT_NAME = 'StruKture TC Out';
const TC_OUT = /strukture tc out/i;

/**
 * Whether LTC OUT goes through the native engine: in the app, on a page that cannot route its own timecode output (a
 * Mac). localStorage "strukture:nativeLtc" = "1" forces it (to try the native path on Windows), "0" never.
 */
export function nativeLtcMode(): boolean {
  if (!isNative() || typeof window === 'undefined') return false;
  try {
    const force = window.localStorage.getItem('strukture:nativeLtc');
    if (force === '1') return true;
    if (force === '0') return false;
  } catch { /* no storage: decide by the host */ }
  const AC = (window as unknown as { AudioContext?: { prototype?: { setSinkId?: unknown } } }).AudioContext;
  return typeof AC?.prototype?.setSinkId !== 'function';
}

/** StruKture TC Out among the native outputs (null = not loaded by the audio system) */
export function nativeTcOut(devices: NativeOut[] = useNativeLtc.getState().devices): NativeOut | null {
  return devices.find((d) => TC_OUT.test(d.name)) ?? null;
}

/** The native outputs, each name once (Windows lists a device under several driver types; the first one opens it). */
export function uniqueOutputs(list: NativeOut[] | undefined): NativeOut[] {
  const seen = new Set<string>();
  return (list || []).filter((d) => d && typeof d.name === 'string' && d.name && !seen.has(d.name) && !!seen.add(d.name));
}

export async function refreshNativeLtcDevices(): Promise<NativeOut[]> {
  try {
    const r = (await invoke('timecodeLtcOutDevices', [])) as { outputs?: NativeOut[] } | null;
    const devices = uniqueOutputs(r?.outputs);
    useNativeLtc.setState((s) => ({ devices, rev: s.rev + 1 }));
    return devices;
  } catch (e) {
    log('warn', 'timecode', `LTC out · the audio outputs · ${(e as Error).message}`);
    return useNativeLtc.getState().devices;
  }
}

export async function refreshTcDevice(): Promise<TcDeviceStatus | null> {
  try {
    const tcDevice = (await invoke('tcDeviceStatus', [])) as TcDeviceStatus;
    useNativeLtc.setState((s) => ({ tcDevice, rev: s.rev + 1 }));
    return tcDevice;
  } catch {
    return null;
  }
}

/** What the native LTC out is asked to do, from the settings. */
export function nativeLtcConfig(S: { tcOutOn?: boolean; tcOutNative?: string; tcOutCh?: string; tcOutLevelDb?: number }): { enabled: boolean; device: string; channel: string; levelDb: number } {
  return {
    enabled: !!S.tcOutOn, device: S.tcOutNative || '', channel: S.tcOutCh && /^(both|[1-8])$/.test(S.tcOutCh) ? S.tcOutCh : 'both',
    levelDb: Number.isFinite(S.tcOutLevelDb) ? Number(S.tcOutLevelDb) : -10,
  };
}

/** The native LTC out is sending (running on its device; HOLD keeps it sending while stopped) — for the OUT chips. */
export function nativeLtcLive(playing: boolean, hold: boolean): boolean {
  const st = useNativeLtc.getState().status;
  return !!st && st.state === 'running' && (playing || hold);
}

let lastKey = '';

/** Send the LTC OUT settings to the native engine (only what changed; `reopen` opens the device again). */
export async function applyNativeLtc(reopen = false): Promise<void> {
  if (!nativeLtcMode()) return;
  const cfg = nativeLtcConfig(useSettings.getState().set);
  const key = JSON.stringify(cfg);
  if (!reopen && key === lastKey) return;
  const was = lastKey ? (JSON.parse(lastKey) as typeof cfg) : null;
  lastKey = key;
  try {
    const status = (await invoke('timecodeLtcOut', [{ ...cfg, reopen }])) as NativeLtcStatus;
    useNativeLtc.setState((s) => ({ status, rev: s.rev + 1 }));
    if (status?.state === 'error') log('warn', 'timecode', `LTC out · ${status.error}`);
    else if (!was || was.enabled !== cfg.enabled || was.device !== cfg.device || was.channel !== cfg.channel || reopen) {
      log('info', 'timecode', cfg.enabled ? `LTC out (StruKture's audio engine) → ${status?.device || 'the default output'}${cfg.channel !== 'both' ? ` · CH ${cfg.channel}` : ''}` : 'LTC out (StruKture\'s audio engine) off');
    }
  } catch (e) {
    lastKey = '';
    log('warn', 'timecode', `LTC out · ${(e as Error).message}`);
  }
}

/** Install StruKture TC Out (a Mac: macOS asks for an administrator password), then send LTC to it. */
export async function installTcDevice(): Promise<void> {
  if (useNativeLtc.getState().installing) return;
  useNativeLtc.setState((s) => ({ installing: true, rev: s.rev + 1 }));
  log('info', 'timecode', 'installing StruKture TC Out — macOS asks for an administrator password; sound stops for a second while Core Audio reloads');
  try {
    const st = (await invoke('tcDeviceInstall', [])) as TcDeviceStatus;
    useNativeLtc.setState((s) => ({ tcDevice: st, rev: s.rev + 1 }));
    if (st?.error) { log('warn', 'timecode', `StruKture TC Out · ${st.error === 'cancelled' ? 'not installed (the password prompt was cancelled)' : st.error}`); return; }
    const found = nativeTcOut(await refreshNativeLtcDevices());
    if (!found) { log('warn', 'timecode', 'StruKture TC Out is installed but Core Audio has not loaded it yet — ↻ RE-SCAN in a few seconds (or restart the Mac)'); return; }
    log('info', 'timecode', 'StruKture TC Out installed — LightAct (or any app on this Mac) picks "StruKture TC Out" as its audio input');
    const S = useSettings.getState();
    const already = S.set.tcOutNative === found.name;
    S.update('tcOutNative', found.name, 'LTC device');
    S.update('tcOutCh', 'both', 'LTC channel');
    if (already) await applyNativeLtc(true); // a reinstall: Core Audio restarted under the open device
  } catch (e) {
    log('warn', 'timecode', `StruKture TC Out · ${(e as Error).message}`);
  } finally {
    useNativeLtc.setState((s) => ({ installing: false, rev: s.rev + 1 }));
  }
}

/** ↻ RE-SCAN: the outputs again, StruKture TC Out's state, and the LTC device opened anew. */
export async function rescanNativeLtc(): Promise<void> {
  await Promise.all([refreshNativeLtcDevices(), refreshTcDevice()]);
  await applyNativeLtc(true);
}

/** Follow Settings › TIMECODE › LTC OUT into the native engine (Mac). Returns the unsubscribe. */
export function startNativeLtc(): () => void {
  if (!nativeLtcMode()) return () => {};
  void refreshNativeLtcDevices();
  void refreshTcDevice();
  void applyNativeLtc();
  const unsub = useSettings.subscribe((s, prev) => {
    const k = ['tcOutOn', 'tcOutNative', 'tcOutCh', 'tcOutLevelDb'] as const;
    if (k.some((key) => s.set[key] !== prev.set[key])) void applyNativeLtc();
  });
  // the device's state for the status line (a device that went away, an error), every 2 s while LTC out is on
  const poll = setInterval(() => {
    if (!useSettings.getState().set.tcOutOn) return;
    void (invoke('timecodeLtcOutStatus', []) as Promise<NativeLtcStatus>).then((status) => {
      noteLtcOut(status, performance.now());   // machine health [0.40.0]: its callback load and xruns
      const cur = useNativeLtc.getState().status;
      const seen = (x: NativeLtcStatus | null) => (x ? `${x.state}|${x.device}|${x.error}|${Math.round(x.sampleRate)}|${Math.round(x.outputLatencyMs)}|${x.channels}` : '');
      if (seen(cur) !== seen(status)) useNativeLtc.setState((s) => ({ status, rev: s.rev + 1 }));
      else useNativeLtc.setState({ status });
      if (status?.state === 'error' && /^no output device/.test(status.error || '')) {
        const want = useSettings.getState().set.tcOutNative;
        void refreshNativeLtcDevices().then((outs) => { if (want && outs.some((d) => d.name === want)) void applyNativeLtc(true); });
      }
    }).catch(() => {});
  }, 2000);
  return () => { unsub(); clearInterval(poll); };
}
