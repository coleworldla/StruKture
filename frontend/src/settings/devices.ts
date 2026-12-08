/**
 * Device enumeration + native pickers for the Settings overlay: audio capture
 * endpoints (realtime analyzer), MTC ports (timecode manager), Web MIDI
 * ports, and the folder / file choosers behind the CHOOSE / REVEAL buttons.
 */
import { create } from 'zustand';
import { invoke, isNative } from '@/bridge/juce';
import { refreshRtDevices } from '@/engine/realtime';
import { refreshOutputDevices } from '@/engine/audioOutput';
import { initMidi } from '@/engine/midi';
import { log } from '@/log/log';

interface Port { id: string; name: string }
/** a network adapter of this machine: its IPv4 address and subnet broadcast (Settings › TIMECODE › Art-Net Send to) */
export interface NetIf { name: string; ip: string; broadcast: string; loopback: boolean }
interface DevicesState { mtcIn: Port[]; mtcOut: Port[]; nets: NetIf[]; refreshedAt: number; rev: number }

export const useDevices = create<DevicesState>(() => ({ mtcIn: [], mtcOut: [], nets: [], refreshedAt: 0, rev: 0 }));

let inflight: Promise<void> | null = null;

/** Refresh every device list (cheap in the browser: only Web MIDI). */
export function refreshDevices(force = false): Promise<void> {
  if (inflight) return inflight;
  const s = useDevices.getState();
  if (!force && performance.now() - s.refreshedAt < 5000) return Promise.resolve();
  inflight = (async () => {
    initMidi();
    void refreshOutputDevices(); // Settings › AUDIO › Output device (labels need one silent media permission)
    if (isNative()) {
      await refreshRtDevices();
      try {
        const r = await invoke<{ inputs?: Port[]; outputs?: Port[] }>('timecodeListMtcDevices', []);
        useDevices.setState({ mtcIn: r?.inputs || [], mtcOut: r?.outputs || [] });
      } catch (e) {
        log('warn', 'timecode', `MTC device list · ${(e as Error).message}`);
      }
      try {
        const snap = await invoke<{ interfaces?: Partial<NetIf>[] }>('djLinkSnapshot', [{ interfaces: true }]);
        const nets = (snap?.interfaces || []).filter((n) => typeof n.ip === 'string' && n.ip).map((n) => ({ name: String(n.name || 'adapter'), ip: String(n.ip), broadcast: String(n.broadcast || ''), loopback: !!n.loopback || String(n.ip).startsWith('127.') }));
        useDevices.setState({ nets });
      } catch { /* an older host: the presets without this machine's adapters */ }
    }
    useDevices.setState((st) => ({ refreshedAt: performance.now(), rev: st.rev + 1 }));
  })().finally(() => { inflight = null; });
  return inflight;
}

/** Native folder / file chooser; a prompt in the browser. Resolves '' on cancel. */
export async function pickPath(kind: 'file' | 'folder', title: string, current: string, filter = '*'): Promise<string> {
  if (isNative()) {
    try {
      const r = await invoke<string>(kind === 'folder' ? 'pickFolder' : 'pickFile', kind === 'folder' ? [title, current] : [title, filter, current]);
      return typeof r === 'string' ? r : '';
    } catch (e) {
      log('warn', 'settings', `${title} · ${(e as Error).message}`);
      return '';
    }
  }
  const v = window.prompt(title, current);
  return v == null ? '' : v.trim();
}
