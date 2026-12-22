/**
 * Settings › AUDIO › PLAYBACK — the output device and the output channels of the
 * Web Audio transport. Devices come from navigator.mediaDevices (the host grants
 * the media permission for its own origin, so labels and output ids are exposed
 * after one silent getUserMedia); the device is applied with AudioContext.setSinkId.
 * A Mac's WebView has neither [0.65.0]: there the host lists the outputs and sets the Mac's own sound output, where the
 * page's sound goes, and puts it back on quit (cpp/juce_app/src/SystemAudioOutput).
 */
import { create } from 'zustand';
import { hasNativeFunction, invoke, isNative } from '@/bridge/juce';
import { log } from '@/log/log';
import { setOutputDevice, setOutputMode, setTimecodeOutput, setTimecodeOutputDevice, type OutputMode, type TimecodeOutConfig } from './clock';
import { useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';
import { clockSong, generatorShowSec } from './timecode';
import { onActiveSong } from './state';
import { nativeLtcMode, startNativeLtc } from './nativeLtc';

export interface OutDevice { id: string; name: string }

export const DEFAULT_OUT: OutDevice = { id: 'default', name: 'System default output' };

export const OUTPUT_MODES: { v: OutputMode; name: string; desc: string }[] = [
  { v: 'music', name: 'MUSIC', desc: 'the song\'s music channel as set in the set list (L / ST / R per song)' },
  { v: 'stereo', name: 'STEREO', desc: 'the file\'s two channels as they are (a timecode side goes out too)' },
  { v: 'left', name: 'LEFT', desc: 'the file\'s left channel on both outputs' },
  { v: 'right', name: 'RIGHT', desc: 'the file\'s right channel on both outputs' },
];

interface AudioOutState { devices: OutDevice[]; labelsUnlocked: boolean; sink: string; error: string; tcSink: string; tcError: string; /** the device the system default is now ('' = unknown) */ defaultName: string; rev: number }
export const useAudioOutput = create<AudioOutState>(() => ({ devices: [DEFAULT_OUT], labelsUnlocked: false, sink: '', error: '', tcSink: '', tcError: '', defaultName: '', rev: 0 }));

/** A virtual audio cable's playback side by its name: our own "StruKture TC Out" (Windows: VB-CABLE renamed so; Mac: StruKture's device), else VB-CABLE's own name. */
const TC_CABLE = /strukture tc out/i;
const VB_CABLE = /vb-audio virtual cable|^cable input/i;

/**
 * Strukture TC Out [0.38.1]: the output that carries LTC to a follower on this computer without reaching the speakers —
 * a device named "Strukture TC Out" first, else VB-CABLE's playback side (its 16-channel twin left out), else null.
 */
export function tcCableDevice(devices: OutDevice[] = useAudioOutput.getState().devices): OutDevice | null {
  const real = devices.filter((d) => d.id !== 'default' && d.id !== 'communications' && !/^(default|communications) - /i.test(d.name));
  return real.find((d) => TC_CABLE.test(d.name)) ?? real.find((d) => VB_CABLE.test(d.name) && !/16 ?ch/i.test(d.name)) ?? null;
}

/** Whether a device name is a virtual cable (the music must not go there: no one hears it). */
export function isTcCable(name: string): boolean {
  return TC_CABLE.test(name) || VB_CABLE.test(name);
}

/** The audio outputs of an enumerateDevices() list: the system default first, unnamed ones numbered. */
export function outputDeviceList(list: { kind: string; deviceId: string; label: string }[]): OutDevice[] {
  const out: OutDevice[] = [DEFAULT_OUT];
  let n = 0;
  for (const d of list) {
    if (d.kind !== 'audiooutput') continue;
    const id = d.deviceId || 'default';
    if (id === 'default' || out.some((o) => o.id === id)) continue;
    n++;
    out.push({ id, name: d.label || `Output ${n}` });
  }
  return out;
}

/** '' and the pre-0.17.22 label both mean the system default */
export function normalizeSink(v: string | undefined): string {
  return !v || v === 'System default output' ? 'default' : v;
}

/** The music's device is the system's sound output, set by the host: a page that cannot move its own AudioContext (a Mac) [0.65.0]. */
export function hostOutputMode(): boolean {
  if (!isNative() || typeof window === 'undefined' || !hasNativeFunction('audioOutputStatus')) return false;
  const AC = (window as unknown as { AudioContext?: { prototype?: { setSinkId?: unknown } } }).AudioContext;
  return typeof AC === 'function' && typeof (AC as { prototype?: { setSinkId?: unknown } }).prototype?.setSinkId !== 'function';
}

interface HostOutputs { supported: boolean; devices?: OutDevice[]; current?: string; currentName?: string; chosen?: string; error?: string }

/** the host's list as the page's: the system default first, and its name while nothing was moved */
function hostDevices(r: HostOutputs): { devices: OutDevice[]; defaultName: string } {
  return { devices: [DEFAULT_OUT, ...(r.devices ?? []).map(({ id, name }) => ({ id, name }))], defaultName: r.chosen ? '' : r.currentName ?? '' };
}

const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> => new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error(`timed out after ${ms} ms`)), ms);
  p.then((v) => { clearTimeout(t); res(v); }, (e) => { clearTimeout(t); rej(e); });
});

let warnedLabels = false;

/** List the output devices (labels need one media permission; the host grants it silently). */
export async function refreshOutputDevices(): Promise<OutDevice[]> {
  if (hostOutputMode()) {
    try {
      const { devices, defaultName } = hostDevices(await invoke<HostOutputs>('audioOutputStatus'));
      useAudioOutput.setState((s) => ({ devices, defaultName, labelsUnlocked: true, rev: s.rev + 1 }));
      return devices;
    } catch (e) {
      log('warn', 'audio', `output device list · ${(e as Error).message}`);
      return useAudioOutput.getState().devices;
    }
  }
  const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
  if (!md || typeof md.enumerateDevices !== 'function') {
    useAudioOutput.setState((s) => ({ devices: [DEFAULT_OUT], rev: s.rev + 1 }));
    return [DEFAULT_OUT];
  }
  try {
    let list = await md.enumerateDevices();
    let outs = list.filter((d) => d.kind === 'audiooutput');
    if (!useAudioOutput.getState().labelsUnlocked && (!outs.length || outs.some((d) => !d.label))) {
      try {
        const st = await withTimeout(md.getUserMedia({ audio: true }), 3000);
        st.getTracks().forEach((t) => t.stop());
        useAudioOutput.setState({ labelsUnlocked: true });
        list = await md.enumerateDevices();
        outs = list.filter((d) => d.kind === 'audiooutput');
      } catch (e) {
        if (!warnedLabels) { warnedLabels = true; log('warn', 'audio', `output devices cannot be named without the media permission · ${(e as Error).message}`); }
      }
    }
    const devices = outputDeviceList(list);
    // the system default by its own name (the list's "Default - <name>" entry), to tell when it is a virtual cable
    const def = list.find((d) => d.kind === 'audiooutput' && d.deviceId === 'default');
    const defaultName = def?.label ? def.label.replace(/^default - /i, '') : '';
    useAudioOutput.setState((s) => ({ devices, defaultName, rev: s.rev + 1 }));
    return devices;
  } catch (e) {
    log('warn', 'audio', `output device list · ${(e as Error).message}`);
    return useAudioOutput.getState().devices;
  }
}

/**
 * The output devices as the system lists them now, without asking for anything: no media permission (refreshOutputDevices
 * may ask once for the names), no store write. `named` = there are outputs and every one has a name and an id (before
 * the permission they come back blank). null where the page has no device list [0.39.0].
 */
export async function peekOutputDevices(): Promise<{ devices: OutDevice[]; defaultName: string; named: boolean } | null> {
  if (hostOutputMode()) return { ...hostDevices(await invoke<HostOutputs>('audioOutputStatus')), named: true };
  const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
  if (!md || typeof md.enumerateDevices !== 'function') return null;
  const list = await md.enumerateDevices();
  const outs = list.filter((d) => d.kind === 'audiooutput');
  const def = outs.find((d) => d.deviceId === 'default');
  return { devices: outputDeviceList(list), defaultName: def?.label ? def.label.replace(/^default - /i, '') : '', named: outs.length > 0 && outs.every((d) => !!d.label && !!d.deviceId) };
}

/** Route playback to a device id (from the list) or 'default'. */
export async function applyOutputDevice(id: string): Promise<void> {
  const want = normalizeSink(id);
  const cur = useAudioOutput.getState();
  if (want === 'default' && !cur.sink) return; // nothing was ever set: leave the default alone (no context yet)
  try {
    if (hostOutputMode()) {
      const r = await invoke<HostOutputs>('audioOutputSelect', [want]);
      if (r?.error) throw new Error(r.error);
      useAudioOutput.setState({ defaultName: hostDevices(r).defaultName });
    } else await setOutputDevice(want);
    useAudioOutput.setState((s) => ({ sink: want, error: '', rev: s.rev + 1 }));
    const name = cur.devices.find((d) => d.id === want)?.name || (want === 'default' ? DEFAULT_OUT.name : want);
    log('info', 'audio', `playback → ${name}`);
  } catch (e) {
    const msg = (e as Error).message || String(e);
    useAudioOutput.setState((s) => ({ error: msg, rev: s.rev + 1 }));
    log('warn', 'audio', `output device · ${msg}`);
  }
}

/** Route the timecode output to a device id (from the list) or 'default'. */
export async function applyTimecodeDevice(id: string): Promise<void> {
  const want = normalizeSink(id);
  const cur = useAudioOutput.getState();
  try {
    await setTimecodeOutputDevice(want);
    useAudioOutput.setState((s) => ({ tcSink: want, tcError: '', rev: s.rev + 1 }));
    const name = cur.devices.find((d) => d.id === want)?.name || (want === 'default' ? DEFAULT_OUT.name : want);
    log('info', 'audio', `timecode output → ${name}`);
  } catch (e) {
    const msg = (e as Error).message || String(e);
    useAudioOutput.setState((s) => ({ tcError: msg, rev: s.rev + 1 }));
    log('warn', 'audio', `timecode output device · ${msg}`);
  }
}

type TcSettings = { tcOutOn?: boolean; tcOutDev?: string; tcOutSide?: string; tcOutLeadMs?: number; tcOutSource?: string; tcOutLevelDb?: number; tcOutCh?: string; tcHold?: boolean; fps?: string };

/**
 * The LTC output's config: the settings, the project frame rate and the active song's TC offset (real seconds). Off
 * where StruKture's audio engine plays the LTC (a Mac, nativeLtc.ts): the page could only put it on the music's output.
 */
export function tcConfig(S: TcSettings, song?: { tcOffset?: string }, native = nativeLtcMode()): TimecodeOutConfig {
  const fpsSel = S.fps || '30';
  return {
    on: !!S.tcOutOn && !native, deviceId: normalizeSink(S.tcOutDev), side: S.tcOutSide === 'left' || S.tcOutSide === 'right' ? S.tcOutSide : 'auto', leadMs: Number(S.tcOutLeadMs) || 0,
    source: S.tcOutSource === 'file' || S.tcOutSource === 'generate' ? S.tcOutSource : 'auto',
    levelDb: Number.isFinite(S.tcOutLevelDb) ? Number(S.tcOutLevelDb) : -10, channel: S.tcOutCh || 'both', hold: S.tcHold !== false,
    fpsSel, showOffsetSec: generatorShowSec(0, song, fpsSel),
  };
}

/** the clock's song [0.59.9] (timecode.ts clockSong): a row picked while its audio decodes keeps the TC offset of the song that plays */
const activeSong = () => clockSong();

/** Apply the saved outputs and follow Settings › AUDIO › PLAYBACK / TIMECODE OUTPUT. Returns the unsubscribe. */
export function startAudioOutput(): () => void {
  const S = useSettings.getState().set;
  setOutputMode(S.outCh || 'music');
  setTimecodeOutput(tcConfig(S, activeSong()));
  const native = nativeLtcMode();
  const stopNative = startNativeLtc();
  if (normalizeSink(S.outDev) !== 'default' || (S.tcOutOn && !native && normalizeSink(S.tcOutDev) !== 'default')) {
    void refreshOutputDevices().then(() => {
      if (normalizeSink(S.outDev) !== 'default') void applyOutputDevice(S.outDev);
      if (S.tcOutOn && !native && normalizeSink(S.tcOutDev) !== 'default') void applyTimecodeDevice(S.tcOutDev);
    });
  }
  const unsubSettings = useSettings.subscribe((s, prev) => {
    if (s.set.outDev !== prev.set.outDev) void applyOutputDevice(s.set.outDev);
    if (s.set.outCh !== prev.set.outCh) setOutputMode(s.set.outCh || 'music');
    if (!native && (s.set.tcOutDev !== prev.set.tcOutDev || (s.set.tcOutOn && !prev.set.tcOutOn))) void applyTimecodeDevice(s.set.tcOutDev);
    setTimecodeOutput(tcConfig(s.set, activeSong())); // a no-op unless something it carries changed
    if (!native && s.set.tcOutOn && !prev.set.tcOutOn) void import('./songs').then((m) => m.ensureTimecodeBuffer(useApp.getState().activeSong)); // the active song's timecode side, now
  });
  // another song, or its TC offset edited: the generated LTC carries that song's show clock — the clock's song, taken the
  // moment its playhead resets (activateSongNow sets the row again in that same task; a decoding song set it before)
  let carried = '';
  const follow = () => {
    const song = clockSong();
    const key = `${song?.id ?? ''}\u0000${song?.tcOffset ?? ''}`;
    if (key === carried) return;
    carried = key;
    setTimecodeOutput(tcConfig(useSettings.getState().set, song));
  };
  follow();
  const unsubApp = useApp.subscribe(follow);
  const unsubSong = onActiveSong(follow);
  return () => { unsubSettings(); unsubApp(); unsubSong(); stopNative(); };
}
