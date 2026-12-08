/**
 * Made-up music for FIND IN SET's tests [0.56.0]: seeded random events — a low thump, a noise hit, a high tick and a
 * tone — so a stretch of it is one place only, and a "mix" of it can leave the tones out (a set's render plays no MIDI
 * instrument) and add noise (another master).
 */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SynthEvent { t: number; kind: 0 | 1 | 2 | 3; f: number; a: number; d: number }

/** about `rate` events a second over `dur` seconds */
export function synthEvents(seed: number, dur: number, rate = 6): SynthEvent[] {
  const r = rng(seed);
  const out: SynthEvent[] = [];
  for (let t = 0.05; t < dur; t += -Math.log(1 - r() * 0.999) / rate) {
    out.push({ t, kind: Math.floor(r() * 4) as 0 | 1 | 2 | 3, f: 60 + r() * 1800, a: 0.2 + r() * 0.6, d: 0.05 + r() * 0.25 });
  }
  return out;
}

/** the events as mono samples; `tones: false` leaves the tones out; `noise` adds that much white noise */
export function synth(events: readonly SynthEvent[], sr: number, dur: number, o: { tones?: boolean; noise?: number; seed?: number; from?: number } = {}): Float32Array {
  const from = o.from ?? 0;
  const n = Math.round(dur * sr);
  const out = new Float32Array(n);
  const r = rng(o.seed ?? 99);
  for (const e of events) {
    if (e.kind === 3 && o.tones === false) continue;
    const i0 = Math.round((e.t - from) * sr);
    const len = Math.round(e.d * sr);
    if (i0 + len < 0 || i0 >= n) continue;
    let prev = 0;
    for (let k = 0; k < len; k++) {
      const i = i0 + k;
      if (i < 0 || i >= n) continue;
      const env = Math.exp(-5 * k / len) * e.a;
      const x = k / sr;
      let v: number;
      if (e.kind === 0) v = Math.sin(2 * Math.PI * (60 + e.f / 30) * x);
      else if (e.kind === 1) v = r() * 2 - 1;
      else if (e.kind === 2) { const w = r() * 2 - 1; v = w - prev; prev = w; }
      else v = Math.sin(2 * Math.PI * e.f * x);
      out[i] += env * v;
    }
  }
  if (o.noise) for (let i = 0; i < n; i++) out[i] += (r() * 2 - 1) * o.noise;
  return out;
}

/** every second sample of a pair-averaged signal: a render at half the rate */
export function halfRate(x: Float32Array): Float32Array {
  const out = new Float32Array(x.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = 0.5 * (x[2 * i] + x[2 * i + 1]);
  return out;
}
