/**
 * FIND IN SET [0.56.0] — where a song's audio sits in an Ableton Live Set, heard rather than assumed. A show MD sends
 * timecode files cut at the MD's own cue points (a bar or two before the song's locator, two songs in one file now and
 * then): the song is one unbroken stretch of the set, and this finds which one by matching the song's music against the
 * set's own render (engine/abletonRender.ts → the host's renderLiveMix) laid on the set's timeline.
 *
 * The measure is the one that placed a real show's 15 timecode files by hand on 2026-11-04: band-wise onset features every
 * 10 ms (16 bands, 60 Hz – 8 kHz: the rise of each band's log energy), the whole song correlated against the set's
 * stretch (normalised: every place judged against its own loudness, so a loud chorus cannot out-score the passage that
 * matches), then the song cut into 8 s windows, each searched a second either side of that place — a window that lands
 * on it agrees, one that matches nothing (an instrument the render does not play: its MIDI tracks are not rendered) has
 * no say. Last, onset envelopes at 1 ms over the best-matching minute pin the start to the millisecond.
 *
 * Pure: Float32Arrays in, numbers out — no store, no log (abletonFind.worker.ts runs it off the UI thread;
 * abletonFindRun.ts renders the set and feeds it).
 */
import { fft } from './fft';

/** seconds a feature frame */
export const FIND_HOP = 0.01;
export const FIND_BANDS = 16;
const LO_HZ = 60, HI_HZ = 8000;
/** a window of the song checked on its own, and how far apart they start (seconds) */
export const WINDOW_SEC = 8;
export const WINDOW_STEP_SEC = 4;
/** how far either side of the song's place a window looks for its own best place (seconds) */
const WINDOW_SEARCH_SEC = 1;
/** a window agrees when its own best place is the song's place within this (seconds) and it scores at least … */
const AGREE_SEC = 0.02;
const AGREE_SCORE = 0.2;

/** Onset features: `bands` rows of `frames` values, band-major (data[b * frames + i]); frame i is centred at i · hop s. */
export interface Feat { bands: number; frames: number; hop: number; data: Float32Array }

const pow2 = (n: number) => { let p = 1; while (p < n) p <<= 1; return p; };

/** the FFT size for a sample rate: the power of two nearest 46 ms (1024 at 22.05 and 24 kHz — so a render and a song
 *  heard at either rate measure their onsets with one window length) */
export const fftSizeFor = (sr: number) => 2 ** Math.max(8, Math.round(Math.log2(sr * 0.0464)));

/**
 * Band-wise onset features of mono samples: each frame's power spectrum (a Hann window centred on the frame) summed
 * into 16 log-spaced bands, as log energy, and the rise from the frame before (a fall is 0). Frames are centred on whole
 * multiples of `hop` seconds, so two sample rates give frames at the same times.
 */
export function onsetFeatures(pcm0: Float32Array, sr0: number, o: { hop?: number; from?: number; to?: number } = {}): Feat {
  const hop = o.hop ?? FIND_HOP;
  // 44.1 / 48 kHz heard at half the rate (pairs averaged: nothing above 8 kHz is measured) — half the work, the same frames
  let pcm = pcm0, sr = sr0;
  if (sr0 > 32000) {
    pcm = new Float32Array(pcm0.length >> 1);
    for (let i = 0; i < pcm.length; i++) pcm[i] = 0.5 * (pcm0[2 * i] + pcm0[2 * i + 1]);
    sr = sr0 / 2;
  }
  const nfft = fftSizeFor(sr);
  const half = nfft >> 1;
  // (from / to on whole frames: 0.5 / 0.01 is 49.999…)
  const f0 = Math.max(0, Math.round((o.from ?? 0) / hop));
  const f1 = Math.max(f0, Math.min(o.to != null ? Math.round(o.to / hop) : Infinity, Math.floor(pcm.length / sr / hop + 1e-6)));
  const frames = f1 - f0;
  const data = new Float32Array(FIND_BANDS * frames);
  if (!frames) return { bands: FIND_BANDS, frames, hop, data };
  const win = new Float32Array(nfft);
  for (let i = 0; i < nfft; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / nfft);
  // the band of each FFT bin (-1: outside 60 Hz – 8 kHz)
  const band = new Int16Array(half + 1).fill(-1);
  const edges: number[] = [];
  for (let b = 0; b <= FIND_BANDS; b++) edges.push(LO_HZ * (HI_HZ / LO_HZ) ** (b / FIND_BANDS));
  for (let k = 0; k <= half; k++) {
    const hz = (k * sr) / nfft;
    for (let b = 0; b < FIND_BANDS; b++) if (hz >= edges[b] && hz < edges[b + 1]) { band[k] = b; break; }
  }
  const re = new Float32Array(nfft), im = new Float32Array(nfft);
  const prev = new Float32Array(FIND_BANDS);
  const cur = new Float64Array(FIND_BANDS);
  // (a stretch that starts past frame 0 measures the frame before it too: its first rise is from there, as the whole's)
  for (let i = f0 > 0 ? -1 : 0; i < frames; i++) {
    const c = Math.round((f0 + i) * hop * sr);
    for (let k = 0; k < nfft; k++) { const j = c - half + k; re[k] = j >= 0 && j < pcm.length ? pcm[j] * win[k] : 0; im[k] = 0; }
    fft(re, im);
    cur.fill(0);
    for (let k = 1; k <= half; k++) { const b = band[k]; if (b >= 0) cur[b] += re[k] * re[k] + im[k] * im[k]; }
    for (let b = 0; b < FIND_BANDS; b++) {
      const e = Math.log10(cur[b] + 1e-10);
      if (i >= 0) data[b * frames + i] = f0 + i === 0 ? 0 : Math.max(0, e - prev[b]);
      prev[b] = e;
    }
  }
  return { bands: FIND_BANDS, frames, hop, data };
}

/** `count` frames of zeros (a timeline the chunks are laid into) */
export function emptyFeat(frames: number, hop = FIND_HOP): Feat {
  return { bands: FIND_BANDS, frames, hop, data: new Float32Array(FIND_BANDS * frames) };
}

/** Lay `part` (its frame 0 at frame `at` of `into`) into a timeline — the frames that fall inside it. */
export function layFeat(into: Feat, part: Feat, at: number, skip = 0): void {
  for (let b = 0; b < into.bands; b++) {
    for (let i = skip; i < part.frames; i++) {
      const k = at + i;
      if (k < 0 || k >= into.frames) continue;
      into.data[b * into.frames + k] = part.data[b * part.frames + i];
    }
  }
}

/** Every `k` frames summed into one (a coarser timeline: the search over a whole set is done on 40 ms frames). */
export function decimate(f: Feat, k: number): Feat {
  if (k <= 1) return f;
  const frames = Math.floor(f.frames / k);
  const data = new Float32Array(f.bands * frames);
  for (let b = 0; b < f.bands; b++) {
    for (let i = 0; i < frames; i++) {
      let s = 0;
      for (let j = 0; j < k; j++) s += f.data[b * f.frames + i * k + j];
      data[b * frames + i] = s;
    }
  }
  return { bands: f.bands, frames, hop: f.hop * k, data };
}

/** frames [from, from + len) of every band */
export function sliceFeat(f: Feat, from: number, len: number): Feat {
  const a = Math.max(0, from), n = Math.max(0, Math.min(f.frames, from + len) - a);
  const data = new Float32Array(f.bands * n);
  for (let b = 0; b < f.bands; b++) data.set(f.data.subarray(b * f.frames + a, b * f.frames + a + n), b * n);
  return { bands: f.bands, frames: n, hop: f.hop, data };
}

function ifftInPlace(re: Float32Array, im: Float32Array): void {
  fft(im, re);
  const n = re.length;
  for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

/**
 * The song's features (`w`, wholly inside) at every place of the timeline (`t`): the normalised cross-correlation over
 * all bands — out[lag] for lag 0 … t.frames − w.frames, 1 for the same shape whatever the levels. Through the FFT.
 */
export function nccScan(t: Feat, w: Feat): Float32Array {
  const L = w.frames, N = t.frames;
  if (L < 2 || N < L) return new Float32Array(0);
  const n = pow2(N + L);
  const accRe = new Float32Array(n), accIm = new Float32Array(n);
  const ar = new Float32Array(n), ai = new Float32Array(n), br = new Float32Array(n), bi = new Float32Array(n);
  let wNorm = 0;
  const s1 = new Float64Array(N - L + 1);
  for (let b = 0; b < t.bands; b++) {
    const tb = t.data.subarray(b * N, (b + 1) * N);
    const wb = w.data.subarray(b * L, (b + 1) * L);
    let mean = 0;
    for (let i = 0; i < L; i++) mean += wb[i];
    mean /= L;
    ar.fill(0); ai.fill(0); br.fill(0); bi.fill(0);
    ar.set(tb);
    for (let i = 0; i < L; i++) { const v = wb[i] - mean; br[i] = v; wNorm += v * v; }
    fft(ar, ai); fft(br, bi);
    for (let i = 0; i < n; i++) {                        // A · conj(B)
      accRe[i] += ar[i] * br[i] + ai[i] * bi[i];
      accIm[i] += ai[i] * br[i] - ar[i] * bi[i];
    }
    // the timeline's own spread over each place (its band mean taken out per place)
    let c1 = 0, c2 = 0;
    for (let i = 0; i < L; i++) { c1 += tb[i]; c2 += tb[i] * tb[i]; }
    for (let lag = 0; lag <= N - L; lag++) {
      if (lag > 0) { const o = tb[lag - 1], p = tb[lag + L - 1]; c1 += p - o; c2 += p * p - o * o; }
      s1[lag] += c2 - (c1 * c1) / L;
    }
  }
  ifftInPlace(accRe, accIm);
  const out = new Float32Array(N - L + 1);
  const wn = Math.sqrt(Math.max(wNorm, 1e-20));
  for (let lag = 0; lag <= N - L; lag++) {
    const den = Math.sqrt(Math.max(s1[lag], 1e-20)) * wn;
    out[lag] = Math.max(-1, Math.min(1, accRe[lag] / den));
  }
  return out;
}

/** the normalised correlation of `w` at one place of `t` (frames [lag, lag + w.frames) — a window's check) */
export function nccAt(t: Feat, w: Feat, lag: number, wFrom = 0, wLen = w.frames): number {
  if (lag < 0 || lag + wLen > t.frames || wLen < 2) return NaN;
  let num = 0, tv = 0, wv = 0;
  for (let b = 0; b < t.bands; b++) {
    const tb = b * t.frames + lag, wb = b * w.frames + wFrom;
    let tm = 0, wm = 0;
    for (let i = 0; i < wLen; i++) { tm += t.data[tb + i]; wm += w.data[wb + i]; }
    tm /= wLen; wm /= wLen;
    for (let i = 0; i < wLen; i++) {
      const x = t.data[tb + i] - tm, y = w.data[wb + i] - wm;
      num += x * y; tv += x * x; wv += y * y;
    }
  }
  return tv > 1e-20 && wv > 1e-20 ? num / Math.sqrt(tv * wv) : NaN;
}

export interface FindWindow {
  /** where the window starts in the song (seconds) */
  at: number;
  /** its correlation at the song's place, and at its own best place a second either side (and how far that is, s) */
  score: number;
  best: number;
  off: number;
  agrees: boolean;
}

export interface Located {
  /** the song's 0:00 on the timeline's clock (seconds from the timeline's frame 0) */
  at: number;
  /** the whole song's correlation there (0–1) */
  peak: number;
  /** the best correlation more than 2 s from there, and where it is — how sure the place is */
  second: number;
  secondAt: number;
}

/** The song's best place on a timeline, and the next best one more than 2 s away. */
export function locate(t: Feat, w: Feat): Located | null {
  const s = nccScan(t, w);
  if (!s.length) return null;
  let best = 0;
  for (let i = 1; i < s.length; i++) if (s[i] > s[best]) best = i;
  const apart = Math.round(2 / t.hop);
  let second = -1;
  for (let i = 0; i < s.length; i++) if (Math.abs(i - best) > apart && (second < 0 || s[i] > s[second])) second = i;
  return { at: best * t.hop, peak: s[best], second: second >= 0 ? Math.max(0, s[second]) : 0, secondAt: second >= 0 ? second * t.hop : NaN };
}

/** The song's place refined on a finer timeline within ± `span` seconds of `near`. */
export function refine(t: Feat, w: Feat, near: number, span: number): { at: number; peak: number } {
  const c = Math.round(near / t.hop), r = Math.round(span / t.hop);
  let best = NaN, at = c;
  for (let lag = c - r; lag <= c + r; lag++) {
    const v = nccAt(t, w, lag);
    if (Number.isFinite(v) && !(v <= best)) { best = v; at = lag; }
  }
  return { at: at * t.hop, peak: Number.isFinite(best) ? best : 0 };
}

/**
 * The song in 8 s windows, 4 s apart: each one's correlation at the song's place (`at`, on the timeline's clock) and at
 * its own best place within a second — it agrees when that is the song's place (within 20 ms) and it scores 0.2 or more.
 * A window of silence (nothing rises in it) is left out: it proves nothing.
 */
export function windowsAt(t: Feat, w: Feat, at: number): FindWindow[] {
  const L = Math.round(WINDOW_SEC / w.hop), step = Math.round(WINDOW_STEP_SEC / w.hop), r = Math.round(WINDOW_SEARCH_SEC / t.hop);
  const lag0 = Math.round(at / t.hop);
  const out: FindWindow[] = [];
  for (let m = 0; m + L <= w.frames; m += step) {
    let energy = 0;
    for (let b = 0; b < w.bands; b++) for (let i = 0; i < L; i++) energy += w.data[b * w.frames + m + i];
    if (energy < 1e-3 * L) continue;
    const score = nccAt(t, w, lag0 + m, m, L);
    if (!Number.isFinite(score)) continue;
    let best = score, off = 0;
    for (let d = -r; d <= r; d++) {
      const v = nccAt(t, w, lag0 + m + d, m, L);
      if (Number.isFinite(v) && v > best + 1e-9) { best = v; off = d; }
    }
    out.push({ at: m * w.hop, score, best, off: off * t.hop, agrees: Math.abs(off * t.hop) <= AGREE_SEC + 1e-9 && best >= AGREE_SCORE });
  }
  return out;
}

/** the stretch of the song (seconds) whose windows agree best: where the 1 ms pass listens */
export function bestStretch(ws: readonly FindWindow[], dur: number, span = 60): { from: number; to: number } {
  const len = Math.min(span, dur);
  let bestFrom = 0, bestSum = -Infinity;
  for (let from = 0; from + len <= dur + 1e-9; from += WINDOW_STEP_SEC) {
    const sum = ws.filter((x) => x.agrees && x.at >= from && x.at + WINDOW_SEC <= from + len + 1e-9).reduce((s, x) => s + x.best, 0);
    if (sum > bestSum) { bestSum = sum; bestFrom = from; }
  }
  return { from: bestFrom, to: bestFrom + len };
}

/**
 * Onset envelope at 1 ms: the log energy over 4 ms every millisecond, and its rise (a fall is 0) — from `a` to `b`
 * seconds of the samples.
 */
export function onsetEnvelope1ms(pcm: Float32Array, sr: number, a: number, b: number): Float32Array {
  const i0 = Math.max(0, Math.floor(a * sr)), i1 = Math.min(pcm.length, Math.floor(b * sr));
  const hop = sr / 1000;
  const w = Math.max(1, Math.round(4 * hop));
  const n = Math.floor((i1 - i0 - w) / hop);
  if (n <= 10) return new Float32Array(0);
  const cum = new Float64Array(i1 - i0 + 1);
  for (let i = i0; i < i1; i++) cum[i - i0 + 1] = cum[i - i0] + pcm[i] * pcm[i];
  const e = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const s = Math.round(k * hop);
    e[k] = Math.log10((cum[s + w] - cum[s]) / w + 1e-12);
  }
  const out = new Float32Array(n);
  for (let k = 1; k < n; k++) out[k] = Math.max(0, e[k] - e[k - 1]);
  return out;
}

/**
 * Where `song` sits in `set` to the millisecond: `set` starts `margin` ms before `song`'s place, so lag `margin` is
 * "where the coarse pass said"; every lag 0 … 2·margin is scored and the best is read between milliseconds (a parabola
 * through it and its neighbours). Returns the correction (ms, + = later) and its correlation.
 */
export function fineLag(song: Float32Array, set: Float32Array, margin: number): { ms: number; corr: number } {
  const n = Math.min(song.length, set.length - 2 * margin);
  if (n < 100) return { ms: 0, corr: 0 };
  let sm = 0;
  for (let i = 0; i < n; i++) sm += song[i];
  sm /= n;
  let sv = 0;
  for (let i = 0; i < n; i++) sv += (song[i] - sm) ** 2;
  const cs: number[] = [];
  for (let lag = 0; lag <= 2 * margin; lag++) {
    let m = 0;
    for (let i = 0; i < n; i++) m += set[lag + i];
    m /= n;
    let num = 0, v = 0;
    for (let i = 0; i < n; i++) { const x = set[lag + i] - m; num += x * (song[i] - sm); v += x * x; }
    cs.push(v > 1e-18 && sv > 1e-18 ? num / Math.sqrt(v * sv) : 0);
  }
  let j = 0;
  for (let i = 1; i < cs.length; i++) if (cs[i] > cs[j]) j = i;
  let frac = 0;
  if (j > 0 && j < cs.length - 1) {
    const den = cs[j - 1] - 2 * cs[j] + cs[j + 1];
    if (den) frac = Math.max(-0.5, Math.min(0.5, (0.5 * (cs[j - 1] - cs[j + 1])) / den));
  }
  return { ms: j + frac - margin, corr: cs[j] };
}

// ---------- the steps the worker runs (and the page itself where there is no worker) ----------

export interface FindMatch {
  /** on the timeline's clock (seconds from its frame 0) */
  at: number;
  peak: number;
  second: number;
  secondAt: number;
  windows: FindWindow[];
  /** where the 1 ms pass listens (song seconds) */
  stretch: { from: number; to: number };
}

export type FindOp =
  | { op: 'features'; pcm: Float32Array; sr: number; from?: number; to?: number }
  | { op: 'match'; timeline: Feat; song: Feat; dur: number; coarse: number }
  | { op: 'fine'; song: Float32Array; songSr: number; from: number; to: number; set: Float32Array; setSr: number; margin: number };

/**
 * One step of FIND IN SET: a stretch's features; the song's place on a timeline (on frames `coarse` times longer
 * first — a whole set — then 10 ms within a fifth of a second), its windows and the minute where they agree best; or the
 * 1 ms correction over that minute.
 */
export function runFindOp(r: FindOp): Feat | FindMatch | { ms: number; corr: number } | null {
  if (r.op === 'features') return onsetFeatures(r.pcm, r.sr, { from: r.from, to: r.to });
  if (r.op === 'match') {
    const coarse = r.coarse > 1 ? locate(decimate(r.timeline, r.coarse), decimate(r.song, r.coarse)) : locate(r.timeline, r.song);
    if (!coarse) return null;
    const near = r.coarse > 1 ? refine(r.timeline, r.song, coarse.at, 0.2) : { at: coarse.at, peak: coarse.peak };
    const windows = windowsAt(r.timeline, r.song, near.at);
    // (the next best place was measured on the coarse frames: said on the 10 ms scale, as the peak is)
    const second = r.coarse > 1 && coarse.peak > 1e-6 ? Math.min(1, coarse.second * near.peak / coarse.peak) : coarse.second;
    return { at: near.at, peak: near.peak, second, secondAt: coarse.secondAt, windows, stretch: bestStretch(windows, r.dur) };
  }
  return fineLag(onsetEnvelope1ms(r.song, r.songSr, r.from, r.to), onsetEnvelope1ms(r.set, r.setSr, 0, r.set.length / r.setSr), r.margin);
}

export type FindVerdict = 'strong' | 'fair' | 'weak';

/**
 * How sure a place is — judged by the windows (a song repeats itself, so another place eight bars on can correlate
 * nearly as well as a whole; its windows, each free to wander a second, do not all land there): STRONG — 70 % of four
 * or more windows agree and the song correlates 0.3 or more; FAIR — 40 % agree at 0.2, or 0.4 with no other place
 * within three quarters of it; WEAK otherwise (check it by ear, or type the bar).
 */
export function verdictOf(peak: number, second: number, ws: readonly FindWindow[]): FindVerdict {
  const agree = ws.filter((x) => x.agrees).length;
  const share = ws.length ? agree / ws.length : 0;
  if (ws.length >= 4 && share >= 0.7 && peak >= 0.3) return 'strong';
  if ((share >= 0.4 && peak >= 0.2) || (peak >= 0.4 && second <= peak * 0.75)) return 'fair';
  return 'weak';
}
