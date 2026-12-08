/**
 * BACKUP STRUKTURE [0.43.0] — the machine-key overlay (§2.7, G14, G7): the settings that belong to a computer, not the
 * show — its audio and MIDI devices and channels, its LTC device, MTC ports, PulseNet file, stem engine, songs kept
 * decoded, the target of OSC & NETWORK's mirror, its DECK SYNC adapter and player number, and its LightAct project
 * paths. The STANDBY applies the LIVE computer's settings with its own machine keys laid over them, before `replace`,
 * so no foreign device is ever opened. Kept device-local (usePrefs.backupMachine), never in a .struk file: it changes
 * only when this computer's own machine keys change while the app runs, BACKUP on or off — a THIS COMPUTER row (on a
 * STANDBY too), or a show this computer opened itself — never at a start (no show open: the defaults, not this
 * computer's devices) and never by an apply — so a RESET DEFAULTS on the MAIN leaves the STANDBY's devices.
 * Roles (DECK SYNC on / join / follow / metadata, Ableton Link) are not machine keys: they are copied as they are and
 * the native gate forces them; `dests` and transport apps are copied as they are (127.0.0.1 means each computer itself).
 */
import type { Settings } from '@/settings/settings';
import { setBackupMachine, usePrefs } from '@/persist/prefs';
import { exists } from '@/persist/fs';

export const MACHINE_KEYS = ['capture', 'inDev', 'inCh', 'outDev', 'outCh', 'tcOutDev', 'tcOutNative', 'tcOutCh', 'tcOutSide',
  'mtcIn', 'mtcOut', 'anIn', 'ltcCh', 'midiIn', 'midiOut', 'pulsePath', 'stemEng', 'keepDecoded',
  'mirrorOn', 'mirrorHost', 'mirrorPort'] as const satisfies readonly (keyof Settings)[];
export type MachineKey = (typeof MACHINE_KEYS)[number];

export interface MachineOverlay {
  v: 1;
  settings: Partial<Pick<Settings, MachineKey>>;
  deckSync: { iface: string; linkId: number };
  /** `${songId}|${presetId}` → this computer's .la */
  lightactPaths: Record<string, string>;
  capturedAt: string;
}

/** This computer's machine keys as they are now. */
export function captureOverlay(s: Settings): MachineOverlay {
  const settings: Partial<Pick<Settings, MachineKey>> = {};
  for (const k of MACHINE_KEYS) (settings as Record<string, unknown>)[k] = s[k];
  return { v: 1, settings, deckSync: { iface: s.deckSync?.iface ?? '', linkId: s.deckSync?.linkId ?? 0 }, lightactPaths: {}, capturedAt: new Date().toISOString() };
}

/** The merged settings with this computer's machine keys laid over them (pure: a new object, the input untouched). */
export function applyOverlay(merged: Settings, o: MachineOverlay | null): Settings {
  if (!o) return merged;
  const out = { ...merged } as Settings;
  for (const k of MACHINE_KEYS) if (o.settings[k] !== undefined) (out as unknown as Record<string, unknown>)[k] = o.settings[k];
  if (merged.deckSync) out.deckSync = { ...merged.deckSync, iface: o.deckSync.iface, linkId: o.deckSync.linkId };
  return out;
}

/** The settings partition as two computers compare it: without the machine keys (a slip on a STANDBY is any other change). */
export function withoutMachineKeys(s: Partial<Settings> | null | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(s ?? {}) };
  for (const k of MACHINE_KEYS) delete out[k];
  if (out.deckSync && typeof out.deckSync === 'object') { const { iface: _i, linkId: _l, ...rest } = out.deckSync as Record<string, unknown>; out.deckSync = rest; }
  return out;
}

/** This computer's overlay: the kept one, else captured now from its own settings (and kept). */
export function currentOverlay(s: Settings): MachineOverlay {
  const kept = usePrefs.getState().backupMachine;
  if (kept) return kept;
  const o = captureOverlay(s);
  setBackupMachine(o);
  return o;
}

// ---------- LightAct project paths (G7) ----------

/** paths known to be on this computer, or not (noteMachinePaths) — keepMachinePath is synchronous, the look is not */
const here = new Map<string, boolean>();
const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase();

/** Look whether these .la paths are on this computer, before an apply asks keepMachinePath about them. */
export async function noteMachinePaths(paths: readonly string[]): Promise<void> {
  for (const p of new Set(paths.filter(Boolean))) {
    if (here.has(norm(p))) continue;
    here.set(norm(p), await exists(p).catch(() => false));
  }
}

/**
 * The .la a LightAct preset uses on this computer (G7): the MAIN's path when that file is here, else this computer's own
 * path for that song and preset (the one it had before, kept in the overlay), else the MAIN's. What it picks of its own
 * is remembered, so a later apply keeps it.
 */
export function keepMachinePath(songId: string, presetId: string, main: string): string {
  if (here.get(norm(main)) === true) return main;
  const kept = usePrefs.getState().backupMachine;
  const mine = kept?.lightactPaths[`${songId}|${presetId}`];
  return mine && mine !== main ? mine : main;
}

/**
 * This computer's own .la for a song's preset — set here (LIGHTACT BRIDGE, LIVE or not), or the one a preset had before
 * an apply: kept in the overlay. `own` (this computer's settings, where a preset is set here) makes the overlay when
 * none is kept yet.
 */
export function noteOwnLightactPath(songId: string, presetId: string, path: string, own?: Settings): void {
  const kept = usePrefs.getState().backupMachine ?? (own ? currentOverlay(own) : null);
  if (!kept || !path || kept.lightactPaths[`${songId}|${presetId}`] === path) return;
  setBackupMachine({ ...kept, lightactPaths: { ...kept.lightactPaths, [`${songId}|${presetId}`]: path } });
  here.set(norm(path), true);
}

/**
 * Before an apply replaces the presets, and when this computer opens a show itself: the .la each preset has now is kept
 * as this computer's own for that song and preset when the file is on this computer — so a later copy of a path that is
 * not here leaves this computer's (G7). `settings` (this computer's own, a show it opened) makes the overlay when none is
 * kept yet.
 */
export async function keepOwnLightactPaths(own: readonly { songId: string; presetId: string; path: string }[], settings?: Settings): Promise<void> {
  await noteMachinePaths(own.map((o) => o.path));
  for (const o of own) if (here.get(norm(o.path)) === true) noteOwnLightactPath(o.songId, o.presetId, o.path, settings);
}

// ---------- capture ----------

let applying = 0;
/** projectApply's applier marks its own settings writes (they are the LIVE computer's, never this computer's machine keys). */
export async function whileApplying<T>(fn: () => Promise<T> | T): Promise<T> {
  applying++;
  try { return await fn(); } finally { applying--; }
}
export function overlayApplying(): boolean { return applying > 0; }

/** the machine keys of a settings object, as the overlay holds them */
function machinePart(s: Settings): { settings: MachineOverlay['settings']; deckSync: MachineOverlay['deckSync'] } {
  const c = captureOverlay(s);
  return { settings: c.settings, deckSync: c.deckSync };
}

/** This computer's machine keys as its settings have them now go to the prefs (its LightAct paths stay as kept). */
function keepOwnKeys(s: Settings): void {
  const kept = usePrefs.getState().backupMachine;
  const now = captureOverlay(s);
  setBackupMachine(kept ? { ...kept, settings: now.settings, deckSync: now.deckSync, capturedAt: now.capturedAt } : now);
}

/**
 * While the app runs (backupNative starts it on every native host, BACKUP on or off) and no apply runs: a local change
 * of a machine key (Settings › AUDIO's device, a THIS COMPUTER row, DECK SYNC's adapter, a show this computer opened
 * itself) goes to the prefs. The start keeps nothing: at a boot no show is open and the settings are the defaults, not
 * this computer's devices — the kept overlay stays what this computer last chose. Returns the stop.
 */
export function startOverlayCapture(): () => void {
  let off: (() => void) | null = null;
  let stopped = false;
  // the settings store is read lazily: this module stays out of the settings import cycle (P4's rows import MACHINE_KEYS)
  void import('@/settings/settings').then(({ useSettings }) => {
    if (stopped) return;
    let last = JSON.stringify(machinePart(useSettings.getState().set));
    off = useSettings.subscribe((st) => {
      const text = JSON.stringify(machinePart(st.set));
      if (text === last) return;
      last = text;
      if (applying > 0) return;
      keepOwnKeys(st.set);
    });
  });
  return () => { stopped = true; off?.(); off = null; };
}

/** Tests: forget what was looked at. */
export function resetBackupOverlayForTest(): void {
  here.clear();
  applying = 0;
}
