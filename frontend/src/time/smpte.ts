/**
 * Time formatting shared by the transport, timecode panel, cue sheet and set list.
 * `smpte()` reproduces the prototype's drop-frame aware formatter, which in turn
 * matches `cpp/src/SmpteEngine.cpp` / the JS `secToTC` the native tests assert
 * against (e.g. 3600 s @ 29.97 DF → `01:00:00;00`, @ 29.97 NDF → `00:59:56:12`).
 */

export const FPS_OPTIONS = ['23.976', '24', '25', '29.97 NDF', '29.97 DF', '30'] as const;
export type FpsSel = (typeof FPS_OPTIONS)[number];

/** Rate keys understood by the native `smpteFormat` / timecode bridge. */
export const FPS_TO_NATIVE: Record<FpsSel, string> = {
  '23.976': '23.976', '24': '24', '25': '25', '29.97 NDF': '29.97', '29.97 DF': '29.97DF', '30': '30',
};

export function tcFps(sel: string | undefined): { sel: FpsSel; df: boolean; fps: number } {
  const s = (FPS_OPTIONS as readonly string[]).includes(sel ?? '') ? (sel as FpsSel) : '30';
  const fps = s === '23.976' ? 23.976 : s.startsWith('29.97') ? 29.97 : Number(s) || 30;
  return { sel: s, df: s === '29.97 DF', fps };
}

/**
 * The selected rate as an exact ratio [0.41.0] — what a Level Sequence (UNREAL BRIDGE BAKE) and the lanes feed take:
 * 23.976 is 24000/1001, both 29.97s are 30000/1001 (`df` tells them apart), the rest whole; `nominal` is the frames a
 * label counts in a second.
 */
export function fpsRational(sel: string | undefined): { fpsRational: [number, number]; df: boolean; nominal: number } {
  const s = tcFps(sel).sel;
  const r: [number, number] = s === '23.976' ? [24000, 1001] : s.startsWith('29.97') ? [30000, 1001] : [Number(s) || 30, 1];
  return { fpsRational: r, df: s === '29.97 DF', nominal: Math.round(r[0] / r[1]) };
}

/** `HH:MM:SS:FF` (or `;`/`.` separators) → seconds at `fps`. Invalid → 0. */
export function tcToSec(tc: string | undefined | null, fps: number): number {
  if (!tc) return 0;
  const m = String(tc).trim().match(/^(\d{1,2})[:;.](\d{1,2})[:;.](\d{1,2})[:;.](\d{1,2})$/);
  if (!m) return 0;
  return +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / (fps || 30);
}

const p2 = (v: number) => String(v).padStart(2, '0');

/** Seconds (+ optional `HH:MM:SS:FF` offset) → SMPTE string at the selected rate. */
export function smpte(t: number, sel: string | undefined, offsetTc?: string | null): string {
  const { df, fps } = tcFps(sel);
  const nom = Math.round(fps);
  const base = tcToSec(offsetTc, fps);
  let fr = Math.max(0, Math.round((t + base) * fps));
  if (df) {
    const D = Math.floor(fr / 17982);
    const M = fr % 17982;
    fr = fr + 18 * D + 2 * Math.max(0, Math.floor((M - 2) / 1798));
  }
  const ff = fr % nom;
  const s = Math.floor(fr / nom) % 60;
  const m = Math.floor(fr / nom / 60) % 60;
  const h = Math.floor(fr / nom / 3600) % 24;
  return `${p2(h)}:${p2(m)}:${p2(s)}${df ? ';' : ':'}${p2(ff)}`;
}

/**
 * A typed `HH:MM:SS:FF` (`;` before FF too) → song seconds: the exact inverse of `smpte()` [0.24.0], so the label the
 * transport shows types back to the instant it was shown for. The label counts frames at the nominal rate (30 at
 * 29.97), a drop-frame label is un-dropped (the frames 00 and 01 it skips at every minute but each tenth), the count is
 * divided by the real rate and the offset `smpte()` adds is taken off — as seconds, the way `smpte()` adds it.
 * `tcToSec` is not this inverse: it reads a label as whole seconds plus frames, 3.6 s an hour off at 29.97 NDF. A label
 * less than half a frame before the song's start is the start (`smpte()` rounds to the nearest frame, and the song's
 * first frame can round down). `smpte()` wraps its hours at 24, so past midnight — an offset near 24:00 — the readout
 * starts again at 00:00:00:00: a label half a frame or more before the start is read as the next day's (a day of
 * frames on, 24 · 3600 · nom, un-dropped at DF) when that lands at or after the start and nearer it than the label
 * reads before it — under half a day on — and refused otherwise (from 01:00:00:00, 00:59:00:00 is a minute early,
 * not 23 h 59 min late).
 */
export function parseTc(label: string, sel: string | undefined, offsetTc?: string | null): { ok: true; seconds: number } | { ok: false; reason: string } {
  const { sel: rate, df, fps } = tcFps(sel);
  const nom = Math.round(fps);
  const m = String(label ?? '').trim().match(/^(\d{1,2})[:;](\d{1,2})[:;](\d{1,2})[:;](\d{1,2})$/);
  if (!m) return { ok: false, reason: 'a timecode reads HH:MM:SS:FF' };
  const [h, mm, ss, ff] = [+m[1], +m[2], +m[3], +m[4]];
  if (h >= 24) return { ok: false, reason: 'hours run 00–23' };
  if (mm >= 60) return { ok: false, reason: 'minutes run 00–59' };
  if (ss >= 60) return { ok: false, reason: 'seconds run 00–59' };
  if (ff >= nom) return { ok: false, reason: `frames run 00–${p2(nom - 1)} at ${rate}` };
  let frames = ((h * 60 + mm) * 60 + ss) * nom + ff;
  if (df) {
    if (ff < 2 && ss === 0 && mm % 10 !== 0) return { ok: false, reason: 'that frame does not exist at 29.97 DF' };
    const minutes = 60 * h + mm;
    frames -= 2 * (minutes - Math.floor(minutes / 10));
  }
  const base = tcToSec(offsetTc, fps);
  let seconds = frames / fps - base;
  if (seconds < -0.5 / fps) {
    // the next day's label: the label counts of 24 h, less the two frames DF drops at every minute but each tenth
    const day = 24 * 3600 * nom - (df ? 2 * (24 * 60 - 24 * 6) : 0);
    const next = (frames + day) / fps - base;
    if (next < -0.5 / fps || next >= -seconds) return { ok: false, reason: `that timecode is before the song's start (TC offset ${offsetTc || '00:00:00:00'})` };
    seconds = next;
  }
  return { ok: true, seconds: Math.max(0, seconds) };
}

/** Transport clock `m:ss.ff` (two decimals). `fmtShort` drops the hundredths. */
export function fmt(t: number): string {
  const safe = Number.isFinite(t) ? Math.max(0, t) : 0;
  const m = Math.floor(safe / 60);
  const s = safe - m * 60;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(2)}`;
}

export function fmtShort(t: number): string {
  return fmt(t).slice(0, -3);
}

/**
 * Normalise a typed TC offset the way the set-list drawer does on Enter/blur:
 * a well-formed `HH:MM:SS:FF` (any of `:`/`;`) is kept, anything else has its
 * digits right-aligned into 8 places.
 */
export function normalizeTc(raw: string): string {
  const s = String(raw ?? '').trim();
  if (/^\d{2}[:;]\d{2}[:;]\d{2}[:;]\d{2}$/.test(s)) return s.replace(/;/g, ':');
  const d = s.replace(/\D/g, '').slice(-8).padStart(8, '0');
  return d.replace(/(\d{2})(\d{2})(\d{2})(\d{2})/, '$1:$2:$3:$4');
}
