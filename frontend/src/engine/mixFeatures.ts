/**
 * DECK SYNC › MIX — what StruKture hears in the DJ's mix, measured exactly the way the song
 * analysis measures a song (engine/analysis.ts): the same three filters (low = 100 Hz lowpass,
 * mid = 1200 Hz bandpass, high = 4000 Hz highpass — Web Audio's biquads, Q and all), the same
 * 30 frames a second, the RMS of every 4th sample of each frame. So a frame of the mix and a frame
 * of a set-list song are the same kind of number, and the recogniser (engine/mixTrack.ts) can lay
 * one over the other.
 *
 * The desktop host computes the live frames in C++ (MixFeatureTap, the same formulas); this twin
 * feeds the test bench and pins the numbers both must give. A leaf: nothing imported, worker-safe.
 */

export const MIX_FPS = 30;

/** a frame is four numbers: full, low, mid, high (RMS, not normalised) */
export const MIX_FRAME = 4;
export const MIX_FULL = 0;
export const MIX_LOW = 1;
export const MIX_MID = 2;
export const MIX_HIGH = 3;

export type MixFilterType = 'lowpass' | 'bandpass' | 'highpass';

/** analysis.ts BAND_DEFS for the three bands the recogniser uses */
export const MIX_BANDS: { type: MixFilterType; freq: number; q: number }[] = [
  { type: 'lowpass', freq: 100, q: 0.9 },
  { type: 'bandpass', freq: 1200, q: 0.8 },
  { type: 'highpass', freq: 4000, q: 0.8 },
];

export interface Biquad { b0: number; b1: number; b2: number; a1: number; a2: number }

/**
 * Web Audio's BiquadFilterNode coefficients (the Audio EQ Cookbook as the Web Audio spec writes
 * it): for lowpass and highpass Q is a resonance in dB, for bandpass it is the plain Q.
 */
export function biquadCoefs(type: MixFilterType, freq: number, q: number, sampleRate: number): Biquad {
  const w0 = (2 * Math.PI * Math.min(freq, sampleRate / 2)) / sampleRate;
  const cw = Math.cos(w0);
  const sw = Math.sin(w0);
  let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
  if (type === 'bandpass') {
    const alpha = sw / (2 * q);
    b0 = alpha; b1 = 0; b2 = -alpha;
    a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
  } else {
    const alpha = sw / (2 * Math.pow(10, q / 20));
    if (type === 'lowpass') { b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = b0; }
    else { b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = b0; }
    a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

/** One filter over a whole buffer (direct form I), into a new array. */
export function biquadRun(c: Biquad, x: Float32Array): Float32Array {
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = c.b0 * x[i] + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v;
    y[i] = v;
  }
  return y;
}

/** samples a frame: analysis.ts `Math.floor(sr / FPS)` */
export const mixFrameSamples = (sampleRate: number): number => Math.max(1, Math.floor(sampleRate / MIX_FPS));

/**
 * The live side: mono samples in, in blocks of any size; frames out as they complete. Frame k
 * starts at sample k × frameSamples of the stream.
 */
export class MixFeatureExtractor {
  readonly sampleRate: number;
  readonly frameSamples: number;
  /** seconds a frame (1/30 at 44.1 and 48 kHz) */
  readonly period: number;
  private readonly c: Biquad[];
  /** per band: x1, x2, y1, y2 */
  private readonly st: Float64Array;
  private readonly acc = new Float64Array(MIX_FRAME);
  private count = 0;
  private k = 0;
  /** frames finished so far */
  frames = 0;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.frameSamples = mixFrameSamples(sampleRate);
    this.period = this.frameSamples / sampleRate;
    this.c = MIX_BANDS.map((b) => biquadCoefs(b.type, b.freq, b.q, sampleRate));
    this.st = new Float64Array(MIX_BANDS.length * 4);
  }

  /** Feed mono samples; returns the frames they completed (n × MIX_FRAME). */
  push(x: Float32Array): Float32Array {
    const out: number[] = [];
    const st = this.st;
    const c = this.c;
    const nb = c.length;
    for (let i = 0; i < x.length; i++) {
      const s = x[i];
      const take = (this.k & 3) === 0;
      if (take) { this.acc[MIX_FULL] += s * s; this.count++; }
      for (let b = 0; b < nb; b++) {
        const cb = c[b], o = b * 4;
        const v = cb.b0 * s + cb.b1 * st[o] + cb.b2 * st[o + 1] - cb.a1 * st[o + 2] - cb.a2 * st[o + 3];
        st[o + 1] = st[o]; st[o] = s; st[o + 3] = st[o + 2]; st[o + 2] = v;
        if (take) this.acc[1 + b] += v * v;
      }
      if (++this.k >= this.frameSamples) {
        const n = this.count || 1;
        for (let j = 0; j < MIX_FRAME; j++) { out.push(Math.sqrt(this.acc[j] / n)); this.acc[j] = 0; }
        this.count = 0;
        this.k = 0;
        this.frames++;
      }
    }
    return Float32Array.from(out);
  }
}

export interface MixCurves { full: Float32Array; low: Float32Array; mid: Float32Array; high: Float32Array; fps: number; dur: number }

/**
 * The song side, as analyzeBuffer makes it: each band filtered over the whole song, RMS of every
 * 4th sample in ceil(dur × 30) frames, each curve divided by its own peak.
 */
export function songCurvesFromPcm(pcm: Float32Array, sampleRate: number): MixCurves {
  const dur = pcm.length / sampleRate;
  const n = Math.ceil(dur * MIX_FPS);
  const win = mixFrameSamples(sampleRate);
  const curve = (d: Float32Array) => {
    const a = new Float32Array(n);
    let mx = 0;
    for (let i = 0; i < n; i++) {
      let s = 0, c = 0;
      const st = i * win, en = Math.min(d.length, st + win);
      for (let j = st; j < en; j += 4) { s += d[j] * d[j]; c++; }
      a[i] = Math.sqrt(s / (c || 1));
      if (a[i] > mx) mx = a[i];
    }
    if (mx > 0) for (let i = 0; i < n; i++) a[i] /= mx;
    return a;
  };
  const [low, mid, high] = MIX_BANDS.map((b) => curve(biquadRun(biquadCoefs(b.type, b.freq, b.q, sampleRate), pcm)));
  return { full: curve(pcm), low, mid, high, fps: sampleRate / win, dur };
}
