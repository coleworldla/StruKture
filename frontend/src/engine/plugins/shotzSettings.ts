/**
 * SHOTZ plugin settings [0.52.0] — device-local (persist/prefs), because they describe this machine: the UDP port
 * StruKture listens on for SHOTZ's status, how many camera lanes it shows, and the gates. A show file must open on any
 * rig, with or without SHOTZ, so none of this lives in the .struk. Import-free (persist/prefs reads it; the cycle check
 * in persist/kfPrefs.test.ts).
 */
export interface ShotzSettings {
  /** listen for SHOTZ's status (UDP, and the SHOTZ BRIDGE's feeder) and expose its lanes */
  on: boolean;
  /** the UDP port StruKture opens for SHOTZ's StruKture Status Out */
  listenPort: string;
  /** the cam1…camN (and pvw1…pvwN) lanes, 1–64 */
  maxCameras: number;
  /** also the pvw1…pvwN lanes */
  previewLanes: boolean;
  /** program / cam / cut / next read 0 while SHOTZ is on another song, or on none */
  sameSongOnly: boolean;
  /** program / cam / cut / next read 0 unless SHOTZ says ARMED */
  liveOnly: boolean;
  /** the next lane ramps 0 → 1 over the last nearSec seconds before a cut, 0.5–30 */
  nearSec: number;
  /** Keep routes running while paused: SHOTZ's refresh keeps ROUTING streaming while the transport is paused */
  keepStreaming: boolean;
}

export const SHOTZ_DEFAULTS: ShotzSettings = { on: false, listenPort: '9120', maxCameras: 16, previewLanes: false, sameSongOnly: true, liveOnly: false, nearSec: 4, keepStreaming: false };

const portString = (v: unknown, d: string): string => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.trim()) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? String(n) : d;
};

const num = (v: unknown): number => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v.trim()) : NaN);

/**
 * Normalise anything saved (an older shape, a hand-edited file) into a complete settings object. A port below 1024 is
 * kept: the plugin refuses it with a red line (shotzPortProblem), so the user sees why.
 */
export function readShotzSettings(v: unknown): ShotzSettings {
  const s = v && typeof v === 'object' ? (v as Partial<Record<keyof ShotzSettings, unknown>>) : {};
  const cams = num(s.maxCameras);
  const near = num(s.nearSec);
  return {
    on: s.on === true,
    listenPort: portString(s.listenPort, SHOTZ_DEFAULTS.listenPort),
    maxCameras: Number.isInteger(cams) && cams >= 1 && cams <= 64 ? cams : SHOTZ_DEFAULTS.maxCameras,
    previewLanes: s.previewLanes === true,
    sameSongOnly: s.sameSongOnly !== false,
    liveOnly: s.liveOnly === true,
    nearSec: Number.isFinite(near) && near >= 0.5 && near <= 30 ? near : SHOTZ_DEFAULTS.nearSec,
    keepStreaming: s.keepStreaming === true,
  };
}
