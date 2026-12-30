/**
 * Device-local preferences (never part of the .struk project).
 * Keys match the handoff so a prototype user's data carries over.
 */
export const LS = {
  pos: 'strukture-pos-v1',
  midiMap: 'strukture-midi-map-v1',
  curvePresets: 'strukture-curve-presets-v1',
  layouts: 'strukture-layouts-v1',
  log: 'strukture-log-v1',
  uiScale: 'strukture-ui-scale-v1',
  /** Settings › LOOK › Skin: dark, midday or light (this device) */
  skin: 'strukture-skin-v1',
  /** home folder + recent projects (project folder system) */
  prefs: 'strukture-prefs-v1',
  /** MOODS saved as device presets (reusable across projects) */
  moodPresets: 'strukture-mood-presets-v1',
  /** NOTCH BRIDGE: the Notch project, its composition, the render node and the render settings */
  notch: 'strukture-notch-v1',
  /** UNREAL BRIDGE: BAKE's frame rate, START and INCLUDE AUDIO (this device) */
  unreal: 'strukture-unreal-v1',
  /** BLENDER BRIDGE [0.72.0]: the same of its BAKE */
  blender: 'strukture-blender-v1',
  /** DISGUISE BRIDGE: Designer's host and port, LIVE's OSC port, FOLLOW (this device) */
  disguise: 'strukture-disguise-v1',
  /** TOUCHDESIGNER BRIDGE: the Strukture Timeline's host, port and PIN, CONNECT at start (this device) */
  touchdesigner: 'strukture-touchdesigner-v1',
} as const;

export function readJSON<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null) return fallback;
    const v = JSON.parse(raw) as T;
    return v == null ? fallback : v;
  } catch {
    return fallback;
  }
}

export function writeJSON(key: string, value: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* quota / private mode */ }
}

export function readNumber(key: string, fallback = 0): number {
  try {
    const n = parseFloat(localStorage.getItem(key) ?? '');
    return Number.isFinite(n) ? n : fallback;
  } catch {
    return fallback;
  }
}

export function writeNumber(key: string, value: number): void {
  try { localStorage.setItem(key, String(value)); } catch { /* ignore */ }
}
