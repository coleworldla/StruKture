/**
 * LTC GENERATOR [0.38.0] — SMPTE linear timecode made from the show clock, for
 * songs whose file carries no timecode side (TIMECODE OUT › LTC › GENERATE /
 * AUTO). A chasing rig (LightAct, a console, a media server) reads it from an
 * audio input exactly like house LTC.
 *
 * The waveform is a pure function of the show time τ (real seconds): frame
 * N = ⌊τ · fps⌋ is labelled the way the transport's SMPTE readout labels it
 * (drop-frame at 29.97 DF), its 80 bits are biphase-mark coded, and the
 * polarity-correction bit gives every frame an even number of transitions, so
 * each frame starts at the same level. No state is carried from one frame to the
 * next — a seek, a re-anchor or a rate change only moves τ.
 *
 * `renderLtc` is the whole encoder in one self-contained function: the audio
 * worklet runs its source text (ltcWorkletSource), so it must never reference
 * anything outside its own body.
 */

/** A rate as the encoder needs it: real frames per second, nominal frames per label second, drop-frame. */
export interface LtcRate { fps: number; nom: number; df: boolean }

/** The project's frame-rate selection → the encoder's rate. */
export function ltcRate(sel: string): LtcRate {
  const fps = sel === '23.976' ? 24000 / 1001 : sel.startsWith('29.97') ? 30000 / 1001 : Number(sel) || 30;
  return { fps, nom: Math.round(fps), df: sel === '29.97 DF' };
}

/** The per-frame cache renderLtc keeps between calls (one frame's 160 half-bit levels). */
export interface LtcCache { n: number; lv: Int8Array }
export const newLtcCache = (): LtcCache => ({ n: -1, lv: new Int8Array(160) });

/**
 * Fill `out[0 … count)` with LTC: sample k covers show time [τ0 + k·dτ, τ0 + (k+1)·dτ) and holds that interval's
 * mean level (edges land between samples, no aliasing steps), times `amp`. Show time before 0 is silence.
 * Self-contained (see the module note).
 */
export function renderLtc(out: Float32Array, count: number, tau0: number, dtau: number, fps: number, nom: number, df: boolean, amp: number, cache: LtcCache): void {
  // the 80 bits of real frame n, then its 160 half-bit levels (frame starts high; the polarity bit evens the transitions)
  const fill = (n: number) => {
    let fr = n;
    if (df) { const d = Math.floor(fr / 17982); const m = fr % 17982; fr = fr + 18 * d + 2 * Math.max(0, Math.floor((m - 2) / 1798)); }
    const f = fr % nom; const s = Math.floor(fr / nom) % 60; const mi = Math.floor(fr / nom / 60) % 60; const h = Math.floor(fr / nom / 3600) % 24;
    const bits = new Uint8Array(80);
    const put = (at: number, v: number, w: number) => { for (let i = 0; i < w; i++) bits[at + i] = (v >> i) & 1; };
    put(0, f % 10, 4); put(8, Math.floor(f / 10), 2); bits[10] = df ? 1 : 0;
    put(16, s % 10, 4); put(24, Math.floor(s / 10), 3);
    put(32, mi % 10, 4); put(40, Math.floor(mi / 10), 3);
    put(48, h % 10, 4); put(56, Math.floor(h / 10), 2);
    const sync = [0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1];
    for (let i = 0; i < 16; i++) bits[64 + i] = sync[i];
    // polarity correction: bit 59 at 25 fps, bit 27 at every other rate — an even count of ones in the word
    let ones = 0;
    for (let i = 0; i < 80; i++) ones += bits[i];
    if (ones % 2) bits[nom === 25 ? 59 : 27] = 1;
    let lvl = -1;
    for (let b = 0; b < 80; b++) {
      lvl = -lvl; cache.lv[2 * b] = lvl;
      if (bits[b]) lvl = -lvl;
      cache.lv[2 * b + 1] = lvl;
    }
    cache.n = n;
  };
  const level = (hc: number) => {
    const n = Math.floor(hc / 160);
    if (n !== cache.n) fill(n);
    return cache.lv[hc - n * 160];
  };
  const hpt = fps * 160; // half-bits per second of show time
  for (let k = 0; k < count; k++) {
    const a = tau0 + k * dtau;
    const b = a + dtau;
    if (b <= 0) { out[k] = 0; continue; }
    // the mean of the level over [a, b): whole half-bit cells weighted by how much of the interval they cover
    const start = a * hpt;
    const end = b * hpt;
    let x = Math.max(0, start);
    let acc = 0;
    while (x < end) {
      const hc = Math.floor(x);
      const next = Math.min(end, hc + 1);
      acc += level(hc) * (next - x);
      x = next;
    }
    out[k] = (amp * acc) / (end - start);
  }
}

/**
 * The audio worklet: renders LTC for the show time the branch tells it. Messages: {type: 'run', at (context
 * seconds), tau (show seconds at `at`), rate, fps, nom, df, amp} anchors it; {type: 'stop'} silences it. Before
 * `at` it keeps the previous anchor (or silence), so a re-anchor lands sample-exact. The first anchor may also come
 * as processorOptions.run. After 'stop' the processor ends (process returns false) and is never reused.
 */
export function ltcWorkletSource(): string {
  return `const renderLtc = ${renderLtc.toString()};
class StruktureLtc extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.cur = null; this.next = null; this.cache = { n: -1, lv: new Int8Array(160) }; this.buf = new Float32Array(128);
    // the first anchor can come with the node (processorOptions.run), so its first block already carries timecode
    const init = options && options.processorOptions && options.processorOptions.run;
    if (init && init.type === 'run') this.next = init;
    this.done = false;
    this.port.onmessage = (e) => { const m = e.data || {}; if (m.type === 'run') this.next = m; else if (m.type === 'stop') { this.cur = null; this.next = null; this.done = true; this.port.close(); } };
  }
  process(_inputs, outputs) {
    // stopped for good: false lets the node go (a new branch makes a new one)
    if (this.done) return false;
    const ch = outputs[0];
    if (!ch || !ch.length) return true;
    const out = ch[0];
    const n = out.length;
    if (this.buf.length < n) this.buf = new Float32Array(n);
    let k = 0;
    while (k < n) {
      const t = (currentFrame + k) / sampleRate;
      if (this.next && t >= this.next.at - 0.5 / sampleRate) { this.cur = this.next; this.next = null; }
      // samples up to the pending anchor (or to the block end) belong to the current one
      let stop = n;
      if (this.next) stop = Math.min(n, Math.max(k + 1, Math.ceil(this.next.at * sampleRate - currentFrame)));
      const r = this.cur;
      if (!r) { for (let i = k; i < stop; i++) out[i] = 0; k = stop; continue; }
      const dtau = r.rate / sampleRate;
      const tau0 = r.tau + (t - r.at) * r.rate;
      renderLtc(this.buf, stop - k, tau0, dtau, r.fps, r.nom, r.df, r.amp, this.cache);
      for (let i = k; i < stop; i++) out[i] = this.buf[i - k];
      k = stop;
    }
    for (let c = 1; c < ch.length; c++) ch[c].set(out);
    return true;
  }
}
registerProcessor('strukture-ltc', StruktureLtc);
`;
}

/** Peak amplitude of a dBFS level (LTC is a square wave: peak = RMS). */
export const dbToAmp = (db: number): number => Math.pow(10, Math.max(-60, Math.min(0, db)) / 20);
