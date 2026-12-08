/**
 * AudioSlice plugin settings — device-local (persist/prefs), because they
 * describe this machine: which UDP port StruKture listens on, where the
 * AudioSlice HTTP API answers, its token. A show file must open on any rig,
 * with or without AudioSlice installed, so none of this lives in the .struk.
 */
export interface AudioSliceSettings {
  /** listen for AudioSlice's OSC and expose its lanes */
  on: boolean;
  /** UDP port StruKture opens for AudioSlice's output group */
  listenPort: string;
  /** AudioSlice's HTTP control API port (AudioSlice › Advanced settings; 8722 by default) */
  apiPort: string;
  /** bearer token, only if one is set in AudioSlice */
  token: string;
  /** also request the pan / spread lanes (eight more modulators) */
  stereo: boolean;
}

export const AUDIOSLICE_DEFAULTS: AudioSliceSettings = { on: false, listenPort: '9722', apiPort: '8722', token: '', stereo: false };

const portString = (v: unknown, d: string): string => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.trim()) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? String(n) : d;
};

/** Normalise anything saved (an older shape, a hand-edited file) into a complete settings object. */
export function readAudioSliceSettings(v: unknown): AudioSliceSettings {
  const s = v && typeof v === 'object' ? (v as Partial<Record<keyof AudioSliceSettings, unknown>>) : {};
  return {
    on: s.on === true,
    listenPort: portString(s.listenPort, AUDIOSLICE_DEFAULTS.listenPort),
    apiPort: portString(s.apiPort, AUDIOSLICE_DEFAULTS.apiPort),
    token: typeof s.token === 'string' ? s.token.trim() : '',
    stereo: s.stereo === true,
  };
}
