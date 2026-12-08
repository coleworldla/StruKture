/**
 * CUE CALLER [0.45.0] — the project's STANDBY lead, import-free: settings.ts reads it while it builds its defaults, before
 * the engine modules (cueCaller.ts imports state, clock and cues).
 */
export const CUE_LEAD_BARS_DEFAULT = 4;
export const CUE_LEAD_BARS = [1, 2, 4, 8, 16] as const;

/** a saved lead read back: one of CUE_LEAD_BARS, else 4 bars */
export function cueLeadBars(v: unknown): number {
  return typeof v === 'number' && (CUE_LEAD_BARS as readonly number[]).includes(v) ? v : CUE_LEAD_BARS_DEFAULT;
}
