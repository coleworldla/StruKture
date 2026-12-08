/**
 * The app's identity for About and Settings — name, version, build, platform
 * from the host (`appInfo`) — the About dialog's open state, and the View
 * menu's mirror of the workspace tabs (`setWorkspaces`: presets plus the
 * user's saved layouts, and the active one, sent now and on every change).
 */
import { create } from 'zustand';
import { invoke, isNative } from '@/bridge/juce';
import { allPresetKeys, useApp } from '@/store/app';

/**
 * `bundledPulseNet` [0.62.0]: this build carries the trained PulseNet model beside the executable (the public builds do
 * not) — null until the host said, so nothing is disabled or warned about before it answers. `acceptNotice` [0.62.0]:
 * STRUKTURE_ACCEPT_NOTICE=1 on the host skips the once-per-computer notice (a test rig, a CI screenshot).
 */
export interface AppInfo { name: string; version: string; build: string; platform: string; loaded: boolean; bundledPulseNet: boolean | null; acceptNotice: boolean }
export const useAppInfo = create<AppInfo>(() => ({ name: 'StruKture', version: '', build: '', platform: '', loaded: false, bundledPulseNet: null, acceptNotice: false }));

export function applyAppInfo(raw: unknown): void {
  const r = raw as Partial<AppInfo> | null;
  if (!r || typeof r !== 'object') return;
  useAppInfo.setState((s) => ({
    name: String(r.name || s.name || 'StruKture'),
    version: String(r.version || s.version || ''),
    build: String(r.build ?? s.build ?? ''),
    platform: String(r.platform || s.platform || ''),
    loaded: true,
    bundledPulseNet: typeof r.bundledPulseNet === 'boolean' ? r.bundledPulseNet : s.bundledPulseNet,
    acceptNotice: typeof r.acceptNotice === 'boolean' ? r.acceptNotice : s.acceptNotice,
  }));
}

export async function fetchAppInfo(): Promise<AppInfo> {
  if (!isNative()) { useAppInfo.setState({ version: 'dev', platform: 'browser', loaded: true }); return useAppInfo.getState(); }
  try { applyAppInfo(await invoke<unknown>('appInfo', [])); } catch { /* an older host: the About dialog shows what it has */ }
  return useAppInfo.getState();
}

/** "StruKture 0.17.45 (build 79)" */
export function versionLine(info: AppInfo = useAppInfo.getState()): string {
  return `${info.name} ${info.version || 'dev'}${info.build ? ` (build ${info.build})` : ''}`;
}

// ---------- About dialog ----------

export const useAbout = create<{ open: boolean }>(() => ({ open: false }));
export function openAbout(): void { void fetchAppInfo(); useAbout.setState({ open: true }); }
export function closeAbout(): void { useAbout.setState({ open: false }); }

export const RELEASES_URL = 'https://github.com/coleworldla/StruKture/releases';
export const GUIDE_URL = 'https://github.com/coleworldla/StruKture/blob/main/docs/USER_GUIDE.md';
/** StruKture's source [0.62.0] (kept in notice.ts, which has no imports, so the WEB REMOTE page can read it too). */
export { SOURCE_URL } from './notice';

/** The default browser (the host opens it; the dev page opens a tab). */
export function openUrl(url: string): void {
  if (isNative()) { void invoke<boolean>('openUrl', [url]).catch(() => undefined); return; }
  window.open(url, '_blank', 'noopener');
}

// ---------- View menu mirror ----------

export function syncWorkspacesToHost(): void {
  if (!isNative()) return;
  const s = useApp.getState();
  void invoke('setWorkspaces', [allPresetKeys(s.userLayouts), s.preset]).catch(() => undefined);
}

let booted = false;
/** Boot: fetch the identity, mirror the workspace tabs to the View menu and keep them mirrored. */
export function bootAppShell(): void {
  if (booted) return;
  booted = true;
  void fetchAppInfo();
  syncWorkspacesToHost();
  useApp.subscribe((s, prev) => { if (s.userLayouts !== prev.userLayouts || s.preset !== prev.preset) syncWorkspacesToHost(); });
}
