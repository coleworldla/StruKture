/**
 * KEYFRAMES GRID: the divisions SNAP lands keys on, in menu order. Import-free on purpose — the device
 * prefs (persist/prefs.ts) validate a saved token with it and must stay outside the engine's import cycle.
 * `div` is in beats; BAR counts 4 beats (the ruler's 4/4 bars). Dotted and AUTO are left out.
 */

export type KfGridToken = '4' | '1' | '1/2' | '1/4' | '1/8' | '1/16' | '1/3' | '1/6' | '1/12';

export interface KfGrid {
  token: KfGridToken;
  /** the division in beats */
  div: number;
  /** what the SNAP chip and every caption read — `SNAP ¼ BEAT`, `QUANTIZE ¼ BEAT` */
  label: string;
  /** the note value beside it in the GRID menu */
  note: string;
}

export const KF_GRIDS: readonly KfGrid[] = [
  { token: '4', div: 4, label: 'BAR', note: '4 beats (4/4)' },
  { token: '1', div: 1, label: '1 BEAT', note: 'quarter notes' },
  { token: '1/2', div: 1 / 2, label: '½ BEAT', note: '8th notes' },
  { token: '1/4', div: 1 / 4, label: '¼ BEAT', note: '16th notes' },
  { token: '1/8', div: 1 / 8, label: '⅛ BEAT', note: '32nd notes' },
  { token: '1/16', div: 1 / 16, label: '1/16 BEAT', note: '64th notes' },
  { token: '1/3', div: 1 / 3, label: '⅓ BEAT', note: '8th-note triplets' },
  { token: '1/6', div: 1 / 6, label: '⅙ BEAT', note: '16th-note triplets' },
  { token: '1/12', div: 1 / 12, label: '1/12 BEAT', note: '32nd-note triplets' },
];

/** ½ BEAT — the division 0.23.1 always snapped to, so a device with no saved grid behaves exactly as before. */
export const KF_GRID_DEFAULT: KfGridToken = '1/2';

export function isKfGridToken(v: unknown): v is KfGridToken {
  return typeof v === 'string' && KF_GRIDS.some((g) => g.token === v);
}

/** The grid a token names; anything unknown (an old or hand-edited pref) reads as ½ BEAT. */
export function kfGridOf(token: string | undefined): KfGrid {
  return KF_GRIDS.find((g) => g.token === token) ?? KF_GRIDS.find((g) => g.token === KF_GRID_DEFAULT)!;
}
