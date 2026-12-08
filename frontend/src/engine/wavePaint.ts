/**
 * The colours of a song's waveform [0.62.1] — Settings › LOOK › Waveform colour scheme, for every song waveform:
 * WAVEFORM, the timeline's WAVEFORM lane, the overview under the transport and the KEYFRAMES music strip.
 *
 * A named scheme (theme/tokens.ts waveformSchemes) blends its low, mid and high colours by how much of each a column
 * holds. SECTIONS paints each stretch in its own section's colour — the way the start-up splash colours its waveform —
 * shaded the same way inside that colour: lows darker, highs lighter. A recoloured section recolours its waveform.
 *
 * Pure: it reads nothing but its arguments (kfMusic.ts, outside the engine's import cycle, draws with it).
 */
import { SECTIONS_SCHEME, waveformSchemes } from '@/theme/tokens';

export { SECTIONS_SCHEME, waveSchemeNames } from '@/theme/tokens';

export type Rgb = [number, number, number];

export const DEFAULT_SCHEME = 'Rekordbox Classic';

/** What a section lends the waveform: where it starts and its colour, with the shades a column's bands blend. */
interface SectionPaint { start: number; low: Rgb; mid: Rgb; high: Rgb }

export interface WavePaint {
  /** the scheme drawn: a named one, SECTIONS, or Rekordbox Classic for a name it does not know */
  name: string;
  low: Rgb;
  mid: Rgb;
  high: Rgb;
  /** SECTIONS only (null otherwise): the readable sections, by start */
  sections: readonly SectionPaint[] | null;
}

const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];
const mix = (a: Rgb, b: Rgb, k: number): Rgb => [
  Math.round(a[0] + (b[0] - a[0]) * k), Math.round(a[1] + (b[1] - a[1]) * k), Math.round(a[2] + (b[2] - a[2]) * k),
];
const rgbOf = (c: readonly number[]): Rgb => [c[0], c[1], c[2]];

/** '#rgb', '#rgba', '#rrggbb' or '#rrggbbaa' (the alpha is dropped); null for anything else. */
function parseHex(color: string): Rgb | null {
  const m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(color.trim());
  if (!m) return null;
  const h = m[1];
  if (h.length <= 4) return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16)];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/** The paint for a scheme name and the song's sections (read only for SECTIONS). */
export function wavePaint(name: string, sections: readonly { start: number; end: number; color: string }[]): WavePaint {
  const fallback = waveformSchemes[DEFAULT_SCHEME];
  if (name === SECTIONS_SCHEME) {
    const painted: SectionPaint[] = [];
    for (const s of [...sections].sort((a, b) => a.start - b.start)) {
      const mid = parseHex(s.color);
      if (mid) painted.push({ start: s.start, low: mix(mid, BLACK, 0.28), mid, high: mix(mid, WHITE, 0.5) });
    }
    return { name, low: rgbOf(fallback[0]), mid: rgbOf(fallback[1]), high: rgbOf(fallback[2]), sections: painted.length ? painted : null };
  }
  const known = waveformSchemes[name];
  const s = known ?? fallback;
  return { name: known ? name : DEFAULT_SCHEME, low: rgbOf(s[0]), mid: rgbOf(s[1]), high: rgbOf(s[2]), sections: null };
}

/** The section that colours time t: the last to start at or before it, else the first. */
function sectionAt(sections: readonly SectionPaint[], t: number): SectionPaint {
  let at = sections[0];
  for (const s of sections) { if (s.start <= t) at = s; else break; }
  return at;
}

/** A column's colour from how much low, mid and high it holds (WAVEFORM). */
export function bandRgb(p: WavePaint, t: number, lo: number, md: number, hi: number): Rgb {
  const c = p.sections ? sectionAt(p.sections, t) : p;
  const tot = lo + md + hi;
  if (!(tot > 0)) return [...c.mid];
  const blend = (i: number) => Math.round((c.low[i] * lo + c.mid[i] * md + c.high[i] * hi) / tot);
  return [blend(0), blend(1), blend(2)];
}

/** One colour for a waveform drawn without its bands (the timeline lane, the overview, KEYFRAMES): the section's own
 * colour under SECTIONS, else the scheme's low lifted toward its high. */
export function solidRgb(p: WavePaint, t: number): Rgb {
  if (p.sections) return [...sectionAt(p.sections, t).mid];
  return mix(p.low, p.high, 0.3);
}

/** A stretch of one colour, with the lighter colour its outline takes. */
export interface PaintRegion { from: number; to: number; rgb: Rgb; edge: Rgb }

/** [from, to) cut where the colour changes: one stretch for a named scheme, one per section under SECTIONS. */
export function paintRegions(p: WavePaint, from: number, to: number): PaintRegion[] {
  if (!(to > from)) return [];
  if (!p.sections) { const rgb = solidRgb(p, from); return [{ from, to, rgb, edge: mix(rgb, p.high, 0.6) }]; }
  const out: PaintRegion[] = [];
  const secs = p.sections;
  for (let i = 0; i < secs.length; i++) {
    const a = i === 0 ? -Infinity : secs[i].start;
    const b = i + 1 < secs.length ? secs[i + 1].start : Infinity;
    const lo = Math.max(from, a), hi = Math.min(to, b);
    if (hi > lo) out.push({ from: lo, to: hi, rgb: [...secs[i].mid], edge: mix(secs[i].mid, WHITE, 0.45) });
  }
  return out;
}

export function rgbCss(c: Rgb, alpha = 1): string {
  return alpha >= 1 ? `rgb(${c[0]},${c[1]},${c[2]})` : `rgba(${c[0]},${c[1]},${c[2]},${alpha})`;
}
