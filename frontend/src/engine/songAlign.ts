/**
 * Where one recording of a track sits inside another [0.22.9].
 *
 * A show gets re-cut: the audio team sends a version with eight bars off the front, a longer
 * outro, a different master. The work that was keyed against the old file still belongs to the
 * same music, so the only question is WHERE — and that is measured, never assumed: a coarse pass
 * over the two analyses' onset curves says roughly where the new file starts in the old one, and
 * a fine pass over the raw samples pins it down and CHECKS it, window by window, across the whole
 * track. What comes back says how well it lined up and where it did not, so a transfer is never
 * made on a guess that was never tested.
 *
 * Pure: Float32Arrays in, numbers out. The worker (songAlign.worker.ts) runs it off the UI thread;
 * songTransferStore.ts feeds it the songs.
 */
import { fft } from './fft';

/** `source_t = target_t + offset` — the offset is positive when the new file starts later in the old one. */
export interface AlignWindow {
  /** where the window sits in the TARGET (the new file), seconds */
  at: number;
  /** what this window alone says the offset is, seconds */
  offset: number;
  /** 0–1: how much of this window is explained by the source at that offset */
  peak: number;
}

export type AlignSource = 'samples' | 'curves' | 'manual';

export interface Alignment {
  offset: number;
  /** the median correlation of the windows that found something (1 = the same audio, sample for sample) */
  peak: number;
  /** seconds between the windows that agree least */
  spread: number;
  windows: AlignWindow[];
  /** windows that landed on this offset */
  matched: number;
  /** windows that found nothing here: silence, or a passage the other recording does not have */
  unmatched: AlignWindow[];
  /** every window is the same audio at the same sample: one cut, nothing re-edited inside */
  sameMaster: boolean;
  /** the windows do not tell one story: an edit inside the song, or the wrong pair of tracks */
  disagrees: boolean;
  from: AlignSource;
  /** one line, in the user's words, saying what was measured */
  note: string;
}

export const CURVE_FPS = 30;              // the analysis' own frame rate (analysis.FPS)
const WINDOW_SECONDS = 2;
const SEARCH_SECONDS = 1;                 // the fine pass only ever looks this far from the coarse answer
const WINDOWS = 12;
const SAME_MASTER_PEAK = 0.98;
/** below this a window found nothing: it has no say in where the offset is */
const MATCH_PEAK = 0.35;

/** Zero mean, unit norm — so a correlation is 1 only when the shapes match, whatever the levels. */
export function normalise(x: Float32Array): Float32Array {
  const out = new Float32Array(x.length);
  if (!x.length) return out;
  let mean = 0;
  for (let i = 0; i < x.length; i++) mean += x[i];
  mean /= x.length;
  let sum = 0;
  for (let i = 0; i < x.length; i++) { out[i] = x[i] - mean; sum += out[i] * out[i]; }
  const n = Math.sqrt(sum);
  if (n > 1e-12) for (let i = 0; i < out.length; i++) out[i] /= n;
  return out;
}

const pow2 = (n: number) => { let p = 1; while (p < n) p <<= 1; return p; };

/** The inverse of `fft`, by the standard swap identity: IDFT(X) = swap(DFT(swap(X))) / n. */
function ifft(re: Float32Array, im: Float32Array): void {
  fft(im, re);
  const n = re.length;
  for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

/**
 * Cross-correlation of `a` against `b` at every lag: `out[k]` is lag `k - (b.length - 1)`, and
 * lag `m` means `sum_i a[i + m] · b[i]`. Through the FFT, so a three-minute track is milliseconds.
 */
export function correlate(a: Float32Array, b: Float32Array): Float32Array {
  const n = pow2(a.length + b.length);
  const ar = new Float32Array(n), ai = new Float32Array(n);
  const br = new Float32Array(n), bi = new Float32Array(n);
  ar.set(a); br.set(b);
  fft(ar, ai);
  fft(br, bi);
  const re = new Float32Array(n), im = new Float32Array(n);
  for (let i = 0; i < n; i++) {                       // A · conj(B)
    re[i] = ar[i] * br[i] + ai[i] * bi[i];
    im[i] = ai[i] * br[i] - ar[i] * bi[i];
  }
  ifft(re, im);
  const out = new Float32Array(a.length + b.length - 1);
  for (let k = 0; k < out.length; k++) {
    const lag = k - (b.length - 1);
    out[k] = re[((lag % n) + n) % n];                 // negative lags wrap to the end
  }
  return out;
}

/** The lag of `b` inside `a` (any sign), from normalised curves. */
export function bestLag(a: Float32Array, b: Float32Array): { lag: number; peak: number } {
  if (!a.length || !b.length) return { lag: 0, peak: 0 };
  const c = correlate(normalise(a), normalise(b));
  let best = 0;
  for (let i = 1; i < c.length; i++) if (c[i] > c[best]) best = i;
  return { lag: best - (b.length - 1), peak: c[best] };
}

/**
 * Where `seg` sits inside `ref`, judged fairly: the correlation is divided by the energy of the
 * stretch of `ref` it is compared with, so a loud chorus cannot out-score the passage that
 * actually matches. Returns the offset from the start of `ref` and a 0–1 peak.
 */
export function bestLagIn(ref: Float32Array, seg: Float32Array): { lag: number; peak: number } {
  if (seg.length > ref.length || !seg.length) return { lag: 0, peak: 0 };
  const s = normalise(seg);
  const c = correlate(ref, s);
  // running energy of ref, so every candidate position is normalised by its own loudness
  const cum = new Float64Array(ref.length + 1);
  let mean = 0;
  for (let i = 0; i < ref.length; i++) mean += ref[i];
  mean /= ref.length || 1;
  for (let i = 0; i < ref.length; i++) { const v = ref[i] - mean; cum[i + 1] = cum[i] + v * v; }
  let best = -1, peak = -Infinity;
  for (let lag = 0; lag + seg.length <= ref.length; lag++) {
    const e = Math.sqrt(Math.max(cum[lag + seg.length] - cum[lag], 1e-12));
    const v = c[lag + seg.length - 1] / e;
    if (v > peak) { peak = v; best = lag; }
  }
  return { lag: best, peak: Math.max(-1, Math.min(1, peak)) };
}

export interface AlignInput {
  /** the song the work comes from */
  source: { pcm?: Float32Array | null; curve?: Float32Array | null; sampleRate: number; duration: number };
  /** the song the work is going to */
  target: { pcm?: Float32Array | null; curve?: Float32Array | null; sampleRate: number; duration: number };
  /** skip the coarse pass and check this offset instead (seconds) */
  guess?: number;
  windows?: number;
}

/**
 * The offset between two recordings of one track, and the evidence for it.
 *
 * Coarse: the two analyses' onset curves (30 frames a second) say roughly where the new file
 * starts in the old one — that costs nothing, both songs already carry the curve. Fine: windows of
 * raw samples spread over the new file are matched against the old one within a second of that
 * answer; each window reports its own offset. Windows that all land on the same sample with a peak
 * of ~1 mean the same master with a piece taken off; a spread of several seconds means the song
 * itself was re-edited and one offset cannot describe it, which is said rather than papered over.
 */
export function measureAlignment(input: AlignInput): Alignment {
  const { source, target } = input;
  const windows: AlignWindow[] = [];
  let offset = input.guess ?? 0;
  let from: AlignSource = input.guess !== undefined ? 'manual' : 'curves';
  let coarsePeak = 0;

  if (input.guess === undefined) {
    if (!source.curve?.length || !target.curve?.length) {
      return { offset: 0, peak: 0, spread: 0, windows, matched: 0, unmatched: [], sameMaster: false, disagrees: false, from: 'curves',
        note: 'Both songs have to be analysed before they can be lined up.' };
    }
    const coarse = bestLag(source.curve, target.curve);
    offset = coarse.lag / CURVE_FPS;
    coarsePeak = coarse.peak;
  }

  const sr = source.sampleRate;
  const fine = source.pcm?.length && target.pcm?.length && sr > 0 && sr === target.sampleRate;
  if (fine) {
    const pcmS = source.pcm as Float32Array;
    const pcmT = target.pcm as Float32Array;
    const win = Math.round(WINDOW_SECONDS * sr);
    const span = Math.round(SEARCH_SECONDS * sr);
    const count = Math.max(1, input.windows ?? WINDOWS);
    const lags: number[] = [];
    for (let i = 0; i < count && pcmT.length > win; i++) {
      const start = Math.round(((i + 0.5) * (pcmT.length - win)) / count);
      const seg = pcmT.subarray(start, start + win);
      let flat = true;
      for (let k = 0; k < seg.length; k += 64) if (Math.abs(seg[k]) > 1e-5) { flat = false; break; }
      if (flat) continue;                                   // silence matches everything: it proves nothing
      const base = start + Math.round(offset * sr);
      const lo = Math.max(0, base - span);
      const hi = Math.min(pcmS.length, base + span + win);
      if (hi - lo <= win) continue;
      const hit = bestLagIn(pcmS.subarray(lo, hi), seg);
      const at = start / sr;
      const off = (lo + hit.lag - start) / sr;
      windows.push({ at, offset: off, peak: hit.peak });
      lags.push(lo + hit.lag - start);
    }
    if (lags.length) {
      from = 'samples';
      // only the windows that FOUND something have a say in where the offset is: one that matches
      // nothing here (silence, or music the other recording does not have) reports a number too
      const top = Math.max(...windows.map((w) => w.peak));
      const strongLags = windows.filter((w) => w.peak >= Math.max(MATCH_PEAK, top * 0.4)).map((w) => Math.round(w.offset * sr));
      const sorted = (strongLags.length ? strongLags : lags).sort((x, y) => x - y);
      offset = sorted[sorted.length >> 1] / sr;
    }
  }

  const top = windows.length ? Math.max(...windows.map((w) => w.peak)) : 0;
  const floor = Math.max(MATCH_PEAK, top * 0.4);
  const strong = windows.filter((w) => w.peak >= floor);
  const unmatched = windows.filter((w) => w.peak < floor);
  // the peak reported is the one of the windows that matched - or, when none did, what the fine
  // pass actually saw: a confident coarse peak must not stand in for windows that found nothing
  const peaks = (strong.length ? strong : windows).map((w) => w.peak).sort((a, b) => a - b);
  const peak = peaks.length ? peaks[peaks.length >> 1] : coarsePeak;
  const tol = 2 / (sr || 48000);
  const agreeing = strong.filter((w) => Math.abs(w.offset - offset) <= tol);
  const spread = strong.length ? Math.max(...strong.map((w) => w.offset)) - Math.min(...strong.map((w) => w.offset)) : 0;
  const sameMaster = windows.length >= 3 && !unmatched.length && agreeing.length === strong.length && peak >= SAME_MASTER_PEAK;
  // a quarter of the song matching nothing, or the windows that DO match not agreeing, is an edit inside
  const disagrees = windows.length >= 3 && (unmatched.length >= windows.length * 0.25 || agreeing.length < Math.max(2, Math.ceil(strong.length * 0.8)));

  const a: Alignment = { offset, peak, spread, windows, matched: agreeing.length, unmatched, sameMaster, disagrees, from, note: '' };
  return { ...a, note: describe(a) };
}

const secs = (t: number) => `${t < 0 ? '−' : ''}${Math.abs(t).toFixed(3)} s`;
const at = (ws: AlignWindow[]) => ws.slice(0, 4).map((w) => `${w.at.toFixed(1)} s`).join(', ') + (ws.length > 4 ? ', …' : '');

/** The measurement in one line: what it found, how sure it is, and what it could not explain. */
export function describe(a: Alignment): string {
  const where = a.offset >= 0 ? `starts ${secs(a.offset)} into` : `starts ${secs(-a.offset)} before`;
  if (a.from === 'manual' && !a.windows.length) return `Offset set by hand: the new song ${where} the old one. Nothing was checked against the audio.`;
  if (!a.windows.length) return `Lined up on the analysis curves only, with no audio to check it against: the new song ${where} the old one.`;
  const leftover = a.unmatched.length ? ` ${a.unmatched.length} window${a.unmatched.length === 1 ? '' : 's'} (${at(a.unmatched)}) match nothing here — silence, or music the old recording does not have.` : '';
  if (a.sameMaster) return `The same master: the new song ${where} the old one, and all ${a.windows.length} windows agree to the sample (correlation ${a.peak.toFixed(2)}).`;
  if (a.disagrees) {
    const why = a.spread > 0.01
      ? `the windows that do match differ by up to ${a.spread.toFixed(2)} s`
      : `${a.unmatched.length} of ${a.windows.length} windows match nothing at this offset (${at(a.unmatched)})`;
    return `These two do not line up the same way all through: ${why}. Something inside the song was re-edited, or these are not the same track — check it, or set the offset by hand.`;
  }
  return `The new song ${where} the old one: ${a.matched} of ${a.windows.length} windows agree to the sample (correlation ${a.peak.toFixed(2)} — a different master of the same performance).${leftover}`;
}
