/**
 * The song waveform [0.67.2] — the one every panel draws: WAVEFORM, the timeline's lane, the overview, SHOTZ, KEYFRAMES,
 * CUE LANES, the BPM editor, STEMS and DECK VIEWER. A column is a translucent peak around a solid core (its loudness), in
 * the waveform colour scheme's low, mid and high blended by how much of each it holds (wavePaint.ts). A panel chooses the
 * stretch, the size and what it draws around it, never the look: until 0.67.2 each had its own drawing, and only WAVEFORM
 * and DECK VIEWER showed the lows, mids and highs.
 *
 * Pure: it reads nothing but its arguments (kfMusic.ts, outside the engine's import cycle, draws with it).
 */
import { FPS } from './analysis';
import { sampleRange } from './tempoViewport';
import { bandRgb, rgbCss, type WavePaint } from './wavePaint';

type Curve = ArrayLike<number>;

/** What a waveform is drawn from. The curves are the analysis', FPS a second. */
export interface WaveData {
  dur: number;
  /** the decoded audio, its channels overlaid; null once it was let go (Songs kept decoded): `peaks` and `level` stand in */
  audio: { channels: readonly Float32Array[]; sampleRate: number } | null;
  /** 0–1 peaks, evenly over the whole song */
  peaks: Curve;
  /** the loudness curve the core follows without audio: a value times `gain` is the core's height */
  level?: { curve: Curve; gain: number };
  /** how much of each band every frame holds; `gain` weighs low, mid and high against one another (STEMS) */
  bands: { low: Curve; mid: Curve; high: Curve; bass?: Curve; gain?: readonly [number, number, number] };
}

/** Columns [from, to) are inside the song. Heights are 0–1 of the half-height, colours 0–255. */
export interface WaveColumns {
  from: number;
  to: number;
  up: Float32Array;
  down: Float32Array;
  core: Float32Array;
  r: Uint8ClampedArray;
  g: Uint8ClampedArray;
  b: Uint8ClampedArray;
}

/** The peak's opacity around the solid core. */
export const PEAK_ALPHA = 0.62;
/** The core is the column's RMS, this much taller: a loud master's body fills about half its peak. */
export const CORE_GAIN = 1.6;

/** Up to this many samples in view a column reads every one of its own (cached in blocks: tempoViewport.ts); a wider view
 * reads the song's summary. */
const DETAIL_SAMPLES = 2_000_000;
const BLOCK = 512;
const STRIDE = 8;

interface Summary { peak: number; min: Float32Array; max: Float32Array; sq: Float32Array }
/** Decoded audio is never written to: another song or channel is another array, and one let go takes its summary along. */
const summaries = new WeakMap<Float32Array, Summary>();

/** A channel in blocks of 512 samples, reading every eighth (as analysis.peaks does): made once, about 3 ms for five
 * minutes. Its peak is the full height every view of the song is drawn against. */
function summaryOf(s: Float32Array): Summary {
  const hit = summaries.get(s);
  if (hit) return hit;
  const n = Math.ceil(s.length / BLOCK);
  const out: Summary = { peak: 0, min: new Float32Array(n), max: new Float32Array(n), sq: new Float32Array(n) };
  for (let i = 0; i < n; i++) {
    let lo = 0, hi = 0, sq = 0, c = 0;
    for (let j = i * BLOCK, end = Math.min(s.length, j + BLOCK); j < end; j += STRIDE) {
      const v = s[j] || 0;
      if (v < lo) lo = v; else if (v > hi) hi = v;
      sq += v * v; c++;
    }
    out.min[i] = lo; out.max[i] = hi; out.sq[i] = sq / c;
    out.peak = Math.max(out.peak, -lo, hi);
  }
  summaries.set(s, out);
  return out;
}

const clamp01 = (v: number) => (v > 0 ? (v < 1 ? v : 1) : 0);

/** A curve's mean over positions [a, b) (one a value), or, inside a single value, the two either side of it blended. */
function meanOf(curve: Curve, a: number, b: number): number {
  const n = curve.length;
  if (!n) return 0;
  const i0 = Math.ceil(a - 0.5), i1 = Math.ceil(b - 0.5);
  if (i1 - i0 < 2) return between(curve, (a + b) / 2 - 0.5);
  let sum = 0;
  for (let i = i0; i < i1; i++) sum += curve[i < 0 ? 0 : i < n ? i : n - 1];
  return sum / (i1 - i0);
}
function between(curve: Curve, at: number): number {
  const n = curve.length, p = Math.max(0, Math.min(n - 1, at)), i = Math.floor(p);
  return curve[i] + (curve[Math.min(n - 1, i + 1)] - curve[i]) * (p - i);
}
/** The highest of the stored peaks over [a, b), or, inside a single one, the two either side of it blended. */
function peakOf(peaks: Curve, a: number, b: number): number {
  const n = peaks.length;
  if (!n) return 0;
  if (b - a < 1) return between(peaks, (a + b) / 2 - 0.5);
  let m = 0;
  for (let i = Math.max(0, Math.floor(a)), end = Math.min(n, Math.ceil(b)); i < end; i++) if (peaks[i] > m) m = peaks[i];
  return m;
}

/** The song in `n` columns, column i covering seconds [edge(i), edge(i + 1)); `edge` never falls. */
export function waveColumns(d: WaveData, paint: WavePaint, n: number, edge: (i: number) => number): WaveColumns {
  const out: WaveColumns = {
    from: 0, to: 0, up: new Float32Array(n), down: new Float32Array(n), core: new Float32Array(n),
    r: new Uint8ClampedArray(n), g: new Uint8ClampedArray(n), b: new Uint8ClampedArray(n),
  };
  const { dur, bands, level } = d;
  if (!(dur > 0) || !(n > 0)) return out;
  const audio = d.audio && d.audio.sampleRate > 0 && d.audio.channels.some((c) => c.length) ? d.audio : null;
  const rate = audio?.sampleRate ?? 0;
  const seen = Math.max(0, Math.min(dur, edge(n)) - Math.max(0, edge(0)));
  const exact = !!audio && seen * rate * audio.channels.length <= DETAIL_SAMPLES;
  const sums = audio?.channels.map(summaryOf) ?? [];
  const full = Math.max(0, ...sums.map((s) => s.peak)) || 1;
  const [gLow, gMid, gHigh] = bands.gain ?? [1, 1, 1];
  let from = -1, to = 0;
  let t1 = edge(0);
  for (let i = 0; i < n; i++) {
    const t0 = t1;
    t1 = edge(i + 1);
    if (!(t1 > 0 && t0 < dur && t1 > t0)) continue;
    if (from < 0) from = i;
    to = i + 1;
    const a = Math.max(0, t0), z = Math.min(dur, t1);
    if (audio) {
      let lo = 0, hi = 0, sq = 0;
      for (let c = 0; c < sums.length; c++) {
        let cLo = 0, cHi = 0, cSq = 0;
        if (exact) [cLo, cHi, cSq] = sampleRange(audio.channels[c], a * rate, z * rate);
        else {
          const s = sums[c], b0 = Math.floor((a * rate) / BLOCK), b1 = Math.min(s.sq.length, Math.max(b0 + 1, Math.ceil((z * rate) / BLOCK)));
          for (let k = b0; k < b1; k++) { if (s.min[k] < cLo) cLo = s.min[k]; if (s.max[k] > cHi) cHi = s.max[k]; cSq += s.sq[k]; }
          if (b1 > b0) cSq /= b1 - b0;
        }
        if (cLo < lo) lo = cLo;
        if (cHi > hi) hi = cHi;
        if (cSq > sq) sq = cSq;
      }
      out.up[i] = clamp01(hi / full);
      out.down[i] = clamp01(-lo / full);
      out.core[i] = Math.min(Math.max(out.up[i], out.down[i]), (Math.sqrt(sq) / full) * CORE_GAIN);
    } else {
      const np = d.peaks.length;
      const p = clamp01(peakOf(d.peaks, (a / dur) * np, (z / dur) * np));
      out.up[i] = p; out.down[i] = p;
      out.core[i] = level ? Math.min(p, clamp01(meanOf(level.curve, a * FPS, z * FPS) * level.gain)) : p * 0.5;
    }
    const f0 = a * FPS, f1 = z * FPS;
    const [r, g, b] = bandRgb(paint, a,
      (meanOf(bands.low, f0, f1) + (bands.bass ? meanOf(bands.bass, f0, f1) * 0.5 : 0)) * gLow,
      meanOf(bands.mid, f0, f1) * gMid, meanOf(bands.high, f0, f1) * gHigh);
    out.r[i] = r; out.g[i] = g; out.b[i] = b;
  }
  out.from = Math.max(0, from); out.to = to;
  return out;
}

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** A column's colour as it is set on a canvas, to the nearest 4 in 256: too fine to see, and a song's thousands of columns
 * then share about a hundred colours. Setting one is most of what drawing a waveform costs, playback redraws it 60 times
 * a second, and the skins remember each by its text (theme/skin.ts). */
export function waveCss(r: number, g: number, b: number): string {
  const key = (Math.round(r / 4) << 14) | (Math.round(g / 4) << 7) | Math.round(b / 4);
  let css = cssOf.get(key);
  if (!css) {
    const to = (v: number) => Math.min(255, Math.round(v / 4) * 4);
    cssOf.set(key, css = rgbCss([to(r), to(g), to(b)]));
  }
  return css;
}
const cssOf = new Map<number, string>();

/**
 * Paint columns [from, to) around `mid`, full height ± `amp`, each `step` wide from `x0` (one device pixel, so no column
 * is antialiased into its neighbour). Under the context's own opacity: a caller dims a waveform by setting globalAlpha.
 */
export function paintWave(x: Ctx2D, c: WaveColumns, mid: number, amp: number, o: { step?: number; x0?: number; from?: number; to?: number } = {}): void {
  const step = o.step ?? 1, x0 = o.x0 ?? 0, from = Math.max(c.from, o.from ?? 0), to = Math.min(c.to, o.to ?? Infinity);
  const alpha = typeof x.globalAlpha === 'number' ? x.globalAlpha : 1, soft = alpha * PEAK_ALPHA;
  let last = '';
  const bar = (px: number, up: number, down: number) => {
    const h = (up + down) * amp;
    if (h >= 1) x.fillRect(px, mid - up * amp, step, h);
    else x.fillRect(px, mid - 0.5, step, 1);                     // silence: a line
  };
  for (let i = from; i < to; i++) {
    const fill = waveCss(c.r[i], c.g[i], c.b[i]), px = x0 + i * step;
    if (fill !== last) { x.fillStyle = fill; last = fill; }
    x.globalAlpha = soft;
    bar(px, c.up[i], c.down[i]);
    x.globalAlpha = alpha;
    bar(px, Math.min(c.core[i], c.up[i]), Math.min(c.core[i], c.down[i]));   // never out of a lopsided column's shorter side
  }
}
