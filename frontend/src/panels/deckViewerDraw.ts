/**
 * DECK VIEWER drawing: a deck's scrolling waveform around its playhead and the whole track below it, drawn the way
 * the WAVEFORM panel draws a song (engine/draw.ts drawWf) — rekordbox-style, as a CDJ-3000's screen shows it: each
 * column one colour, the blend of the waveform colour scheme's low / mid / high by how much of each the column holds
 * (Settings › LOOK › Waveform colour scheme), a translucent peak envelope around a solid core, the beat grid as faint
 * lines. Canvas 2D only; the panel's animation loop calls these every frame with the playhead it has run on.
 *
 * 0.35.4 (after 0.35.3's layered bands): the app's own waveform look. Each track is still scaled to its own loud
 * parts so it fills its lane, and the columns are blended when zoomed in past one a pixel.
 */
import type { DeckVisual } from '@/engine/deckVisual';
import { useSettings } from '@/settings/settings';
import { waveformSchemes } from '@/theme/tokens';
import { skinRev } from '@/theme/skin';
import { PHRASE_COLOURS } from '@/engine/deckPhrases';

const BG = '#0b0c0f';
type Rgb = [number, number, number];

export interface DrawOpts {
  /** seconds shown across the scrolling view */
  windowSec: number;
  /** the deck's playhead (s) */
  pos: number;
  dpr: number;
}

/** The waveform colour scheme the WAVEFORM panel uses (Settings › LOOK). */
export function deckScheme(): { name: string; low: Rgb; mid: Rgb; high: Rgb } {
  const name = useSettings.getState().set.scheme;
  const s = waveformSchemes[name] ?? waveformSchemes['Rekordbox Classic'];
  return { name: waveformSchemes[name] ? name : 'Rekordbox Classic', low: s[0] as Rgb, mid: s[1] as Rgb, high: s[2] as Rgb };
}

function sizeCanvas(c: HTMLCanvasElement, dpr: number): { w: number; h: number; ctx: CanvasRenderingContext2D | null } {
  const rect = c.getBoundingClientRect();
  const w = Math.max(1, Math.round(rect.width * dpr));
  const h = Math.max(1, Math.round(rect.height * dpr));
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  return { w, h, ctx: c.getContext('2d') };
}

// ---------- scaling: a track to its own loud parts

const loudCache = new WeakMap<DeckVisual, number>();

/** The 98th percentile of a band's non-silent columns: what reads as full height. */
export function loudLevel(a: Float32Array | undefined): number {
  if (!a?.length) return 1;
  const step = Math.max(1, Math.floor(a.length / 4000));
  const vals: number[] = [];
  for (let i = 0; i < a.length; i += step) if (a[i] > 0.01) vals.push(a[i]);
  if (!vals.length) return 1;
  vals.sort((x, y) => x - y);
  return Math.max(0.05, vals[Math.min(vals.length - 1, Math.floor(vals.length * 0.98))]);
}

function loudOf(v: DeckVisual): number {
  let l = loudCache.get(v);
  if (l === undefined) { l = loudLevel(v.height); loudCache.set(v, l); }
  return l;
}

/** A level as drawn: against the track's loud level (its loud parts full height), a peak above it clipped. */
export function shaped(value: number, loud: number): number {
  if (!(value > 0)) return 0;
  return Math.min(1, value / loud);
}

/**
 * A band's value over [t0, t1): its loudest column when the span covers several, else (zoomed in, under a column a
 * pixel) the two columns either side blended, so the waveform is smooth instead of stepped.
 */
export function bandAt(a: Float32Array, perSecond: number, t0: number, t1: number): number {
  const f0 = t0 * perSecond, f1 = t1 * perSecond;
  if (f1 - f0 >= 1) {
    let m = 0;
    for (let i = Math.max(0, Math.floor(f0)); i < Math.min(a.length, Math.ceil(f1)); i++) if (a[i] > m) m = a[i];
    return m;
  }
  const f = (f0 + f1) / 2 - 0.5;
  const i = Math.floor(f);
  if (i < -1 || i >= a.length) return 0;
  const k = f - i;
  const x0 = i >= 0 ? a[i] : 0, x1 = i + 1 < a.length ? a[i + 1] : 0;
  return x0 + (x1 - x0) * k;
}

/** A column's colour: the scheme's low / mid / high blended by how much of each it holds (drawWf's blend). */
export function blendColour(lo: number, md: number, hi: number, s: { low: Rgb; mid: Rgb; high: Rgb }): Rgb {
  const tot = lo + md + hi + 1e-4;
  return [0, 1, 2].map((k) => Math.round((s.low[k] * lo + s.mid[k] * md + s.high[k] * hi) / tot)) as Rgb;
}

// ---------- the columns

interface Columns { peak: Float32Array; core: Float32Array; r: Uint8ClampedArray; g: Uint8ClampedArray; b: Uint8ClampedArray }
const buffers = new Map<number, Columns>();
function columns(w: number): Columns {
  let c = buffers.get(w);
  if (!c) {
    c = { peak: new Float32Array(w), core: new Float32Array(w), r: new Uint8ClampedArray(w), g: new Uint8ClampedArray(w), b: new Uint8ClampedArray(w) };
    if (buffers.size > 8) buffers.clear();
    buffers.set(w, c);
  }
  return c;
}

const isBands = (v: DeckVisual) => (v.style === '3band' || v.style === 'bands') && !!v.low && !!v.mid && !!v.high;

/**
 * Column x covers [tAt(x), tAt(x + 1)): its peak (the envelope), its core (the solid body — the bands' mean against
 * their peak, so a kick's attack stands out of its body as a song's transients do in WAVEFORM), and its colour.
 */
function fillColumns(v: DeckVisual, w: number, tAt: (x: number) => number, contrast = 1): Columns {
  const out = columns(w);
  const loud = loudOf(v);
  const scheme = deckScheme();
  const k = (x: number) => (contrast === 1 ? x : Math.pow(x, contrast));
  for (let x = 0; x < w; x++) {
    const t0 = tAt(x), t1 = tAt(x + 1);
    if (!(t1 > 0 && t0 < v.durationSec)) { out.peak[x] = 0; out.core[x] = 0; continue; }
    if (isBands(v)) {
      const lo = bandAt(v.low!, v.perSecond, t0, t1), md = bandAt(v.mid!, v.perSecond, t0, t1), hi = bandAt(v.high!, v.perSecond, t0, t1);
      const peak = k(shaped(Math.max(lo, md, hi), loud));
      out.peak[x] = peak;
      out.core[x] = Math.min(peak, k(shaped(Math.sqrt((lo * lo + md * md + hi * hi) / 3), loud)));
      const [r, g, b] = blendColour(lo, md, hi, scheme);
      out.r[x] = r; out.g[x] = g; out.b[x] = b;
    } else {
      // a colour (NXS2) or mono waveform: the player's own colour, its height as the peak
      const hh = bandAt(v.height, v.perSecond, t0, t1);
      const peak = k(shaped(hh, loud));
      out.peak[x] = peak;
      out.core[x] = peak * 0.62;
      const at = Math.min(v.n - 1, Math.max(0, Math.floor(((t0 + t1) / 2) * v.perSecond)));
      out.r[x] = Math.round(255 * (v.r?.[at] ?? 0.3)); out.g[x] = Math.round(255 * (v.g?.[at] ?? 0.5)); out.b[x] = Math.round(255 * (v.b?.[at] ?? 1));
    }
  }
  return out;
}

/** Columns [x0, x1) as WAVEFORM draws them: the peak envelope at .42, the core solid. */
function drawColumns(ctx: CanvasRenderingContext2D, cols: Columns, x0: number, x1: number, mid: number, amp: number): void {
  for (let x = x0; x < x1; x++) {
    const p = cols.peak[x];
    if (p <= 0) continue;
    const rgb = `${cols.r[x]},${cols.g[x]},${cols.b[x]}`;
    ctx.fillStyle = `rgba(${rgb},.42)`;
    ctx.fillRect(x, mid - p * amp, 1, Math.max(1, p * amp * 2));
    const c = cols.core[x];
    ctx.fillStyle = `rgb(${rgb})`;
    ctx.fillRect(x, mid - c * amp, 1, Math.max(1, c * amp * 2));
  }
}

// ---------- the scrolling view

/** The scrolling view: playhead in the middle, the next seconds to its right, what has played dimmed to its left. */
export function drawScroll(c: HTMLCanvasElement, v: DeckVisual | null, o: DrawOpts, opts: { playing: boolean; accent: string }): void {
  const { w, h, ctx } = sizeCanvas(c, o.dpr);
  if (!ctx) return;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, w, h);
  const center = Math.round(w / 2);
  const secPerPx = o.windowSec / w;
  const mid = h / 2;
  const amp = Math.max(4, h / 2 - 3 * o.dpr);
  const t0 = o.pos - center * secPerPx, t1 = o.pos + (w - center) * secPerPx;

  if (v) {
    // rekordbox's phrases [0.37.0]: each a faint wash of its colour, a strip along the top and its name where it starts
    if (v.phrases?.length) {
      const strip = Math.max(3, Math.round(4 * o.dpr));
      ctx.font = `700 ${Math.round(8.5 * o.dpr)}px "Red Hat Mono", monospace`;
      ctx.textBaseline = 'top';
      for (const p of v.phrases) {
        if (p.end < t0 || p.start > t1) continue;
        const x0 = Math.max(0, Math.round(center + (p.start - o.pos) / secPerPx));
        const x1 = Math.min(w, Math.round(center + (p.end - o.pos) / secPerPx));
        const col = PHRASE_COLOURS[p.family];
        ctx.fillStyle = col + '12';
        ctx.fillRect(x0, 0, x1 - x0, h);
        ctx.fillStyle = col;
        ctx.fillRect(x0, 0, x1 - x0, strip);
        if (p.fillAt !== null && p.fillAt < t1 && p.fillAt > t0) {
          // the fill-in: the strip hatched to the phrase's end
          const xf = Math.max(x0, Math.round(center + (p.fillAt - o.pos) / secPerPx));
          ctx.fillStyle = '#0b0c0f';
          for (let x = xf; x < x1; x += Math.round(6 * o.dpr)) ctx.fillRect(x, 0, Math.max(1, Math.round(2 * o.dpr)), strip);
        }
        const label = p.label.toUpperCase();
        const lx = Math.max(x0, 0) + Math.round(3 * o.dpr);
        if (x1 - lx > ctx.measureText(label).width + 4 * o.dpr) {
          ctx.fillStyle = col;
          ctx.fillText(label, lx, strip + Math.round(2 * o.dpr));
        }
      }
    }

    // the beat grid as WAVEFORM draws it: faint lines, the downbeats a little brighter
    const bars = new Set(v.bars.map((b) => Math.round(b * 1000)));
    for (const beat of v.beats) {
      if (beat < t0 || beat > t1) continue;
      const x = Math.round(center + (beat - o.pos) / secPerPx);
      const bar = bars.has(Math.round(beat * 1000));
      ctx.fillStyle = bar ? '#ffffff1e' : '#ffffff0a';
      ctx.fillRect(x, 0, Math.max(1, Math.round(o.dpr * (bar ? 1 : 0.6))), h);
    }

    const cols = fillColumns(v, w, (x) => o.pos + (x - center) * secPerPx);
    drawColumns(ctx, cols, center, w, mid, amp);
    // what has played, dimmed
    ctx.save();
    ctx.globalAlpha = 0.45;
    drawColumns(ctx, cols, 0, center, mid, amp);
    ctx.restore();

    // a player's beat marks along the top and bottom edges, the first beat of a bar in the accent
    for (const beat of v.beats) {
      if (beat < t0 || beat > t1) continue;
      const x = Math.round(center + (beat - o.pos) / secPerPx);
      const bar = bars.has(Math.round(beat * 1000));
      const tick = Math.round((bar ? 0.14 : 0.08) * h);
      ctx.fillStyle = bar ? 'rgba(255,77,143,0.9)' : 'rgba(232,234,240,0.5)';
      const lw = Math.max(1, Math.round(o.dpr * (bar ? 1.5 : 1)));
      ctx.fillRect(x, 0, lw, tick);
      ctx.fillRect(x, h - tick, lw, tick);
    }
  }

  // the playhead, with a marker top and bottom
  const head = opts.playing ? opts.accent : '#e8eaf0';
  const pw = Math.max(2, Math.round(2 * o.dpr));
  ctx.fillStyle = head;
  ctx.fillRect(center - Math.floor(pw / 2), 0, pw, h);
  const m = 4 * o.dpr;
  ctx.beginPath();
  ctx.moveTo(center - m, 0); ctx.lineTo(center + m, 0); ctx.lineTo(center, m); ctx.closePath();
  ctx.moveTo(center - m, h); ctx.lineTo(center + m, h); ctx.lineTo(center, h - m); ctx.closePath();
  ctx.fill();
}

// ---------- the overview

/** The whole track drawn once per track, size, colour scheme and skin; the frame only adds the played part, the window and the playhead. */
const overviewCache = new WeakMap<DeckVisual, { w: number; h: number; dur: number; scheme: string; canvas: HTMLCanvasElement | OffscreenCanvas }>();

function overviewBitmap(v: DeckVisual, w: number, h: number, dur: number, dpr: number): HTMLCanvasElement | OffscreenCanvas | null {
  const scheme = `${deckScheme().name}·${skinRev()}`;
  const hit = overviewCache.get(v);
  if (hit && hit.w === w && hit.h === h && hit.dur === dur && hit.scheme === scheme) return hit.canvas;
  let canvas: HTMLCanvasElement | OffscreenCanvas;
  if (typeof OffscreenCanvas !== 'undefined') canvas = new OffscreenCanvas(w, h);
  else if (typeof document !== 'undefined') { canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h; }
  else return null;
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | null;
  if (!ctx) return null;
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, w, h);
  // every 16 bars (a phrase) a faint line
  ctx.fillStyle = '#ffffff12';
  v.bars.forEach((b, i) => { if (i % 16 === 0 && i > 0) ctx.fillRect(Math.round((b / dur) * w), 0, Math.max(1, Math.round(dpr / 2)), h); });
  // the overview's columns are each a stretch's loudest moment, so they sit near full height: more contrast, so the
  // breakdowns and the drops read at a glance
  const cols = fillColumns(v, w, (x) => (x / w) * dur, 1.6);
  const strip = v.phrases?.length ? Math.max(2, Math.round(3 * dpr)) : 0;
  drawColumns(ctx, cols, 0, w, (h - strip) / 2, (h - strip) / 2 - dpr);
  // rekordbox's phrases along the bottom [0.37.0]
  for (const p of v.phrases ?? []) {
    const x0 = Math.round((p.start / dur) * w), x1 = Math.round((p.end / dur) * w);
    ctx.fillStyle = PHRASE_COLOURS[p.family];
    ctx.fillRect(x0, h - strip, Math.max(1, x1 - x0 - 1), strip);
  }
  overviewCache.set(v, { w, h, dur, scheme, canvas });
  return canvas;
}

/** The whole track, the played part dimmed, the stretch the scrolling view shows boxed, the playhead as a line. */
export function drawOverview(c: HTMLCanvasElement, v: DeckVisual | null, pos: number, durationSec: number, dpr: number, accent: string, windowSec = 0): void {
  const { w, h, ctx } = sizeCanvas(c, dpr);
  if (!ctx) return;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, w, h);
  const dur = durationSec > 0 ? durationSec : v?.durationSec ?? 0;
  if (v && dur > 0) {
    const bmp = overviewBitmap(v, w, h, dur, dpr);
    if (bmp) ctx.drawImage(bmp as CanvasImageSource, 0, 0);
  }
  if (dur > 0) {
    const x = Math.round(Math.min(1, Math.max(0, pos / dur)) * w);
    ctx.fillStyle = 'rgba(11,12,15,0.6)';
    ctx.fillRect(0, 0, x, h);
    if (windowSec > 0) {
      const ww = Math.max(2, (windowSec / dur) * w);
      ctx.fillStyle = 'rgba(232,234,240,0.08)';
      ctx.fillRect(x - ww / 2, 0, ww, h);
      ctx.strokeStyle = 'rgba(232,234,240,0.35)';
      ctx.lineWidth = Math.max(1, dpr / 2);
      ctx.strokeRect(x - ww / 2 + 0.5, 0.5, ww - 1, h - 1);
    }
    ctx.fillStyle = accent;
    ctx.fillRect(Math.max(0, x - Math.round(dpr)), 0, Math.max(2, Math.round(2 * dpr)), h);
  }
}
