/**
 * ESSENTIA settings (project-scoped, under Settings.essentia). A leaf module: settings.ts and
 * engine/essentia.ts both read it, and it imports nothing.
 */
export type EssentiaOnsetMethod = 'hfc' | 'complex' | 'flux' | 'melflux' | 'rms';
export type EssentiaKeyProfile = 'bgate' | 'edma' | 'edmm' | 'braw' | 'temperley' | 'krumhansl' | 'shaath' | 'diatonic' | 'noland' | 'gomez';

export const ESS_ONSET_METHODS: { id: EssentiaOnsetMethod; label: string; title: string }[] = [
  { id: 'hfc', label: 'HFC', title: 'high frequency content — percussive hits: kicks, snares, hats (default)' },
  { id: 'complex', label: 'COMPLEX', title: 'magnitude and phase together — any change of note or hit; good on mixed material' },
  { id: 'flux', label: 'FLUX', title: 'how much the spectrum grows from one frame to the next' },
  { id: 'melflux', label: 'MEL FLUX', title: 'flux on mel bands — closer to what the ear hears' },
  { id: 'rms', label: 'RMS', title: 'jumps in level — simple, for clean hits on a quiet bed' },
];

export const ESS_KEY_PROFILES: { id: EssentiaKeyProfile; label: string; title: string }[] = [
  { id: 'bgate', label: 'BGATE', title: 'Essentia\'s default — trained on a wide pop and rock set' },
  { id: 'edma', label: 'EDMA', title: 'electronic dance music, from audio (Faraldo)' },
  { id: 'edmm', label: 'EDMM', title: 'electronic dance music, from MIDI (Faraldo)' },
  { id: 'braw', label: 'BRAW', title: 'Beatport, raw' },
  { id: 'temperley', label: 'TEMPERLEY', title: 'Temperley\'s profiles — classical and art music' },
  { id: 'krumhansl', label: 'KRUMHANSL', title: 'Krumhansl–Kessler listening tests' },
  { id: 'shaath', label: 'SHAATH', title: 'Sha\'ath — trained on electronic music' },
  { id: 'diatonic', label: 'DIATONIC', title: 'a plain diatonic template' },
  { id: 'noland', label: 'NOLAND', title: 'Noland\'s profiles' },
  { id: 'gomez', label: 'GOMEZ', title: 'Gómez — HPCP templates from audio' },
];

export interface EssentiaConfig {
  /** LISTEN: Essentia analyses the REALTIME capture live (and starts the capture if it is off) */
  listen: boolean;
  onsetMethod: EssentiaOnsetMethod;
  /** 0 = few onsets (only clear hits) … 1 = many */
  onsetSensitivity: number;
  /** the tempo range the beat tracker looks in */
  bpmMin: number;
  bpmMax: number;
  keyProfile: EssentiaKeyProfile;
  /** LIVE: the key of this many seconds of the past */
  keySeconds: number;
  /** ESS· routes read this many ms of smoothing (0 = raw) */
  smoothMs: number;
  /** PLAYER FALLBACK [0.35.5]: a deck whose track ESSENTIA has no audio of gives what the player tells — rekordbox's
   * hits, grid, tempo and key, its waveform's level and band balance — on its deck Essentia sources */
  deckFallback: boolean;
}

export const ESSENTIA_DEFAULTS: EssentiaConfig = {
  listen: false, onsetMethod: 'hfc', onsetSensitivity: 0.5, bpmMin: 70, bpmMax: 180, keyProfile: 'bgate', keySeconds: 12, smoothMs: 0, deckFallback: true,
};

const num = (v: unknown, lo: number, hi: number, d: number, round = false): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return d;
  const x = Math.min(hi, Math.max(lo, v));
  return round ? Math.round(x) : x;
};

export function normalizeEssentia(v: unknown): EssentiaConfig {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<Record<keyof EssentiaConfig, unknown>>;
  const d = ESSENTIA_DEFAULTS;
  const bpmMin = num(o.bpmMin, 40, 180, d.bpmMin, true);
  let bpmMax = num(o.bpmMax, 60, 250, d.bpmMax, true);
  // the beat tracker needs at least 20 BPM of room
  if (bpmMax - bpmMin < 20) bpmMax = Math.min(250, bpmMin + 20);
  return {
    listen: typeof o.listen === 'boolean' ? o.listen : d.listen,
    onsetMethod: ESS_ONSET_METHODS.some((m) => m.id === o.onsetMethod) ? (o.onsetMethod as EssentiaOnsetMethod) : d.onsetMethod,
    onsetSensitivity: num(o.onsetSensitivity, 0, 1, d.onsetSensitivity),
    bpmMin, bpmMax,
    keyProfile: ESS_KEY_PROFILES.some((p) => p.id === o.keyProfile) ? (o.keyProfile as EssentiaKeyProfile) : d.keyProfile,
    keySeconds: num(o.keySeconds, 2, 60, d.keySeconds, true),
    smoothMs: num(o.smoothMs, 0, 2000, d.smoothMs, true),
    deckFallback: typeof o.deckFallback === 'boolean' ? o.deckFallback : d.deckFallback,
  };
}

/** What the native side takes (EssentiaService::settingsFrom). */
export function essentiaNativeSettings(c: EssentiaConfig): Record<string, unknown> {
  return { onsetMethod: c.onsetMethod, onsetSensitivity: c.onsetSensitivity, bpmMin: c.bpmMin, bpmMax: c.bpmMax, keyProfile: c.keyProfile, keySeconds: c.keySeconds };
}
