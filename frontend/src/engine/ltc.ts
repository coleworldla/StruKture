/**
 * LTC (SMPTE linear timecode) decoder for a decoded audio channel. Clients
 * deliver stereo files with the music on one side and LTC on the other; this
 * reads the LTC side and tells which show-clock value the file's first sample
 * corresponds to — the song's TC offset.
 *
 * LTC is biphase-mark coded: every bit period starts with a level transition
 * and a '1' bit has a second transition in the middle. A frame is 80 bits,
 * BCD fields LSB-first, closed by the sync word 0011 1111 1111 1101. Polarity
 * and level do not matter, only transition timing does.
 */
import { normalizeTc, smpte, type FpsSel } from '@/time/smpte';

export interface LtcFrame { h: number; m: number; s: number; f: number; df: boolean; startSample: number }

export interface LtcResult {
  /** valid frames in order of appearance */
  frames: LtcFrame[];
  /** samples per bit */
  bitPeriod: number;
  /** frames per second measured from the frame starts (or the bit period when only one frame decoded) */
  measuredFps: number;
  /** nearest StruKture frame-rate selection (drop-frame flag wins) */
  rate: FpsSel;
  df: boolean;
  sampleRate: number;
}

const SYNC = [0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1];

function bcd(bits: number[], at: number, n: number): number {
  let v = 0;
  for (let i = 0; i < n; i++) v += bits[at + i] << i;
  return v;
}

/** Transition positions (fractional samples) of a DC-free signal with hysteresis at 15 % of the peak. */
function transitions(data: Float32Array, n: number): number[] {
  const hp = new Float32Array(n);
  let px = 0, py = 0, peak = 0;
  const a = 0.995; // one-pole high-pass: removes DC / very low rumble, keeps the 1–2.4 kHz LTC content
  for (let i = 0; i < n; i++) { const x = data[i]; const y = a * (py + x - px); hp[i] = y; px = x; py = y; const m = Math.abs(y); if (m > peak) peak = m; }
  if (peak < 1e-4) return [];
  const th = peak * 0.15;
  let state = hp[0] > 0 ? 1 : -1;
  const out: number[] = [];
  for (let i = 1; i < n; i++) {
    const y = hp[i];
    if ((state > 0 && y < -th) || (state < 0 && y > th)) {
      state = -state;
      // linear interpolation of the zero crossing between i-1 and i
      const y0 = hp[i - 1];
      const frac = y0 !== y ? y0 / (y0 - y) : 0;
      out.push(i - 1 + Math.max(0, Math.min(1, frac)));
    }
  }
  return out;
}

/**
 * Decode LTC from one channel. Scans at most `maxSeconds`; null when the
 * channel carries no decodable timecode.
 */
export function decodeLtc(data: Float32Array, sampleRate: number, maxSeconds = 20): LtcResult | null {
  const n = Math.min(data.length, Math.floor(maxSeconds * sampleRate));
  if (n < sampleRate * 0.2) return null;
  const tr = transitions(data, n);
  if (tr.length < 200) return null;
  const iv: number[] = [];
  for (let i = 1; i < tr.length; i++) iv.push(tr[i] - tr[i - 1]);
  const sorted = [...iv].sort((x, y) => x - y);
  const p5 = sorted[Math.floor(sorted.length * 0.05)];
  if (!(p5 > 0)) return null;
  let sShort = 0, nShort = 0, sLong = 0, nLong = 0;
  for (const d of iv) {
    if (d < 1.5 * p5) { sShort += d; nShort++; } else if (d < 3 * p5) { sLong += d; nLong++; }
  }
  const T = nLong ? sLong / nLong : nShort ? (2 * sShort) / nShort : 0;
  if (!(T > 1)) return null;
  const thr = 0.75 * T;
  // bits: a full-period interval is a 0, two half-period intervals are a 1; a lone half interval re-aligns
  const bits: number[] = [];
  const start: number[] = [];
  for (let k = 0; k < iv.length;) {
    if (iv[k] >= thr) { if (iv[k] < 1.6 * T) { bits.push(0); start.push(tr[k]); } k += 1; }
    else if (k + 1 < iv.length && iv[k + 1] < thr) { bits.push(1); start.push(tr[k]); k += 2; }
    else k += 1;
  }
  const frames: LtcFrame[] = [];
  for (let i = 64; i + 16 <= bits.length; i++) {
    let ok = true;
    for (let j = 0; j < 16; j++) if (bits[i + j] !== SYNC[j]) { ok = false; break; }
    if (!ok) continue;
    const b = bits.slice(i - 64, i);
    const f = bcd(b, 0, 4) + 10 * bcd(b, 8, 2);
    const s = bcd(b, 16, 4) + 10 * bcd(b, 24, 3);
    const m = bcd(b, 32, 4) + 10 * bcd(b, 40, 3);
    const h = bcd(b, 48, 4) + 10 * bcd(b, 56, 2);
    if (f < 60 && s < 60 && m < 60 && h < 24) frames.push({ h, m, s, f, df: b[10] === 1, startSample: start[i - 64] });
    i += 79;
  }
  if (!frames.length) return null;
  const first = frames[0];
  const last = frames[frames.length - 1];
  const measuredFps = frames.length > 1 ? (frames.length - 1) / ((last.startSample - first.startSample) / sampleRate) : sampleRate / (80 * T);
  const df = frames.some((fr) => fr.df);
  return { frames, bitPeriod: T, measuredFps, rate: nearestRate(measuredFps, df), df, sampleRate };
}

/** 23.976 · 24 · 25 · 29.97 · 30 — drop-frame flag forces 29.97 DF. */
export function nearestRate(fps: number, df: boolean): FpsSel {
  if (df) return '29.97 DF';
  const cands: [number, FpsSel][] = [[23.976, '23.976'], [24, '24'], [25, '25'], [29.97, '29.97 NDF'], [30, '30']];
  let best = cands[0];
  for (const c of cands) if (Math.abs(c[0] - fps) < Math.abs(best[0] - fps)) best = c;
  return best[1];
}

export function frameTc(fr: LtcFrame): string {
  const p2 = (v: number) => String(v).padStart(2, '0');
  return `${p2(fr.h)}:${p2(fr.m)}:${p2(fr.s)}:${p2(fr.f)}`;
}

/**
 * The show-clock value at the file's first sample: the first decoded frame's
 * timecode, moved back by the time that frame starts into the file. This is the
 * song's TC offset (`HH:MM:SS:FF`).
 */
export function ltcOffsetAtZero(r: LtcResult): string {
  const fr = r.frames[0];
  return normalizeTc(smpte(-fr.startSample / r.sampleRate, r.rate, frameTc(fr)));
}

/** One line for the log: "LTC 25 fps · 300 frames · first 01:00:00:00 at 0.30 s". */
export function describeLtc(r: LtcResult): string {
  const fr = r.frames[0];
  return `LTC ${r.rate}${Math.abs(r.measuredFps - Math.round(r.measuredFps)) > 0.02 && !r.df ? ` (measured ${r.measuredFps.toFixed(3)})` : ''} · ${r.frames.length} frames · first ${frameTc(fr)} at ${(fr.startSample / r.sampleRate).toFixed(2)} s`;
}

/**
 * Reference LTC encoder (tests, fixtures): biphase mark, 80 bits per frame,
 * LSB-first BCD fields, sync word. Not used by the app at runtime.
 */
export function encodeLtc(opts: { sampleRate: number; fps: number; df?: boolean; start: [number, number, number, number]; frames: number; leadSec?: number; level?: number; invert?: boolean; noise?: number }): Float32Array {
  const { sampleRate, fps, df = false, frames, leadSec = 0, level = 0.7, invert = false, noise = 0 } = opts;
  const bitLen = sampleRate / (fps * 80);
  const lead = Math.round(leadSec * sampleRate);
  const total = lead + Math.ceil(frames * 80 * bitLen) + 10;
  const out = new Float32Array(total);
  let [h, m, s, f] = opts.start;
  let lvl = invert ? -level : level;
  let pos = lead;
  const setBits = (bits: number[], at: number, v: number, n: number) => { for (let i = 0; i < n; i++) bits[at + i] = (v >> i) & 1; };
  for (let k = 0; k < frames; k++) {
    const bits = new Array<number>(80).fill(0);
    setBits(bits, 0, f % 10, 4); setBits(bits, 8, Math.floor(f / 10), 2); bits[10] = df ? 1 : 0;
    setBits(bits, 16, s % 10, 4); setBits(bits, 24, Math.floor(s / 10), 3);
    setBits(bits, 32, m % 10, 4); setBits(bits, 40, Math.floor(m / 10), 3);
    setBits(bits, 48, h % 10, 4); setBits(bits, 56, Math.floor(h / 10), 2);
    SYNC.forEach((b, i) => { bits[64 + i] = b; });
    for (let b = 0; b < 80; b++) {
      const bStart = pos;
      const bEnd = pos + bitLen;
      lvl = -lvl;
      const mid = bStart + bitLen / 2;
      for (let i = Math.round(bStart); i < Math.round(bEnd) && i < total; i++) out[i] = bits[b] === 1 && i >= Math.round(mid) ? -lvl : lvl;
      if (bits[b] === 1) lvl = -lvl;
      pos = bEnd;
    }
    f++;
    const nom = Math.round(fps);
    if (f >= nom) { f = 0; s++; if (s >= 60) { s = 0; m++; if (m >= 60) { m = 0; h = (h + 1) % 24; } } }
  }
  if (noise) { let seed = 7; for (let i = 0; i < total; i++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; out[i] += ((seed / 0x7fffffff) - 0.5) * noise; } }
  return out;
}
