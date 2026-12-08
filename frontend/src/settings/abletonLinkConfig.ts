/**
 * Ableton Link settings (project-scoped, under Settings.abletonLink). A leaf module: settings.ts and
 * engine/abletonLink.ts both read it, and it imports nothing.
 */
export type AbletonLinkMode = 'follow' | 'lead';

export interface AbletonLinkConfig {
  /** Ableton Link enabled: StruKture is a peer in the Link session on the network */
  on: boolean;
  /** follow: only listen (the session's tempo and beat; MIX takes the DJ's tempo from it) · lead: StruKture's song is the session's clock */
  mode: AbletonLinkMode;
  /** share play / stop with the peers that also sync it */
  startStop: boolean;
  /** beats a bar: the phase the peers share */
  quantum: number;
}

export const ABLETON_LINK_DEFAULTS: AbletonLinkConfig = { on: false, mode: 'follow', startStop: false, quantum: 4 };

export function normalizeAbletonLink(v: unknown): AbletonLinkConfig {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<Record<keyof AbletonLinkConfig, unknown>>;
  const d = ABLETON_LINK_DEFAULTS;
  return {
    on: typeof o.on === 'boolean' ? o.on : d.on,
    mode: o.mode === 'lead' || o.mode === 'follow' ? o.mode : d.mode,
    startStop: typeof o.startStop === 'boolean' ? o.startStop : d.startStop,
    quantum: typeof o.quantum === 'number' && Number.isFinite(o.quantum) ? Math.min(16, Math.max(1, Math.round(o.quantum))) : d.quantum,
  };
}
