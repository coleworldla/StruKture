/**
 * DECK SYNC › MIX — which set-list song the DJ is playing, where in it and how fast, from the sound
 * of the mix alone. For decks that do not speak Pro DJ Link (Serato, Traktor, turntables): the
 * mixer's booth or record out goes into an audio input, and StruKture listens.
 *
 * How: every song in the set list already carries its analysis curves (low / mid / high band
 * levels, 30 frames a second — engine/analysis.ts). The live input is measured the same way
 * (engine/mixFeatures.ts). Both are turned into the same shape — the log of each band's level with
 * its slow movement taken out — so a DJ's EQ, gain and fader moves (which only add a constant or a
 * slow ramp to a log level) wash out, and what remains is the music's own rhythm and phrasing.
 *
 * - ACQUIRE: the last few seconds of the mix are stretched to every tempo the DJ might be playing
 *   at (±10 %, in 1 % steps) and slid along every song at once through the FFT. The best places
 *   become hypotheses: this song, here, at this speed.
 * - TRACK: every half second each hypothesis is checked where it says the song should be by now,
 *   a few frames and a few tenths of a percent either side; its position history gives the rate.
 * - LOCK: one hypothesis must beat every other song by a margin before it is reported, and a
 *   challenger must beat it for a while before the lock moves (a blend, a hot cue). Silence pauses
 *   the lock; a lock that stops matching is reported as lost (FOLLOW holds) and then dropped.
 *
 * Pure and worker-safe: frames in, a report out. engine/mixTrack.worker.ts runs it for the app,
 * engine/mixBench.ts drives it with synthetic mixes for the tests.
 */
import { fft } from './fft';
import { MIX_FRAME, MIX_FULL, MIX_HIGH, MIX_LOW, MIX_MID } from './mixFeatures';

/** A set-list song as the recogniser needs it: its analysis band curves (peak 1). */
export interface MixSong {
  id: string;
  name: string;
  low: Float32Array;
  mid: Float32Array;
  high: Float32Array;
  /** curve frames a second (30) */
  fps: number;
  dur: number;
}

export interface MixOpts {
  /** seconds of the mix compared at once when looking for songs, and when checking them */
  windowSec: number;
  trackWindowSec: number;
  /** the DJ plays a song between 1 − this and 1 + this of its speed */
  rateRange: number;
  rateStep: number;
  /** how often (s) to look for songs: while nothing is locked, and while something is */
  acquireEverySec: number;
  acquireLockedEverySec: number;
  /** how often (s) the hypotheses are checked */
  trackEverySec: number;
  /** a hypothesis this good (0–1), this far ahead of every other song, is reported */
  lockScore: number;
  lockMargin: number;
  /** a challenger this far ahead for this many checks takes the lock (the same song elsewhere: `sameSongMargin`) */
  switchMargin: number;
  sameSongMargin: number;
  switchRounds: number;
  /** below this for `lostSec` the lock is lost (FOLLOW holds); `dropSec` later it is gone */
  lostScore: number;
  lostSec: number;
  dropSec: number;
  /** a second song this good is reported as the other deck of a blend */
  nextScore: number;
  /** a frame quieter than this (dBFS) is silence */
  silenceDb: number;
}

export const MIX_DEFAULTS: MixOpts = {
  windowSec: 6,
  trackWindowSec: 4,
  rateRange: 0.1,
  rateStep: 0.01,
  acquireEverySec: 1.5,
  acquireLockedEverySec: 2,
  trackEverySec: 0.5,
  lockScore: 0.7,
  lockMargin: 0.12,
  switchMargin: 0.05,
  sameSongMargin: 0.12,
  switchRounds: 2,
  lostScore: 0.22,
  lostSec: 3,
  dropSec: 20,
  nextScore: 0.55,
  silenceDb: -60,
};

/** One recognised song: where it is (s into the song at the report's mix time) and how fast. */
export interface MixGuess {
  song: number;
  id: string;
  name: string;
  posSec: number;
  rate: number;
  /** 0–1: how well the last seconds of the mix match the song here */
  score: number;
  /** how far ahead of the best other song (score) */
  margin: number;
  /** false while the mix is silent (the deck was stopped): posSec holds */
  playing: boolean;
  /** the match was lost: posSec only runs on — never seek on it */
  stale: boolean;
  /** seconds since this song was locked */
  lockedFor: number;
}

export type MixState = 'idle' | 'silent' | 'listening' | 'locked' | 'lost';

export interface MixReport {
  state: MixState;
  /** the newest frame's mix time (s since listening started) */
  mixTime: number;
  frame: number;
  /** loudness of the last frame, dBFS */
  levelDb: number;
  lead: MixGuess | null;
  /** another set-list song heard at the same time (the other deck of a blend) */
  next: MixGuess | null;
  hypotheses: number;
  note: string;
}

// ---- the shared shape: log level, slow movement out

/** log floor relative to the band's peak: −40 dB */
const EPS = 0.01;
/** the slow movement taken out: a moving mean ± this many frames (half a second) */
const DETREND = 15;
/** acquisition normalises each song by its loudness over ± this many frames (4 s) */
const NORM_RADIUS = 120;
const NORM_FLOOR = 0.02;
/** a window band that moves less than this says nothing (an EQ kill, a drone) */
const ACT_MIN = 0.03;
/** acquisition keeps peaks at least this good */
const ACQ_MIN = 0.18;
/** a measurement this good moves a hypothesis */
const MEAS_MIN = 0.25;
/** two hypotheses of one song closer than this (s) are the same */
const SAME_POS = 0.2;
/** a measurement farther than this from the prediction is not this hypothesis' (s) */
const JUMP = 0.3;
const HISTORY_SEC = 16;
/** a pitch ride: a match this far under its usual is searched for ± RIDE_STEPS × RIDE_STEP in speed, ± RIDE_SPAN frames */
const RIDE_DROP = 0.12;
const RIDE_STEP = 0.01;
const RIDE_STEPS = 4;
const RIDE_SPAN = 8;
/** … and taken when it matches this much better there */
const RIDE_GAIN = 0.08;
const MAX_HYPS = 10;
const LIVE_SECONDS = 40;
const RATE_MIN = 0.8;
const RATE_MAX = 1.2;

export function detrend(x: Float32Array, r = DETREND): Float32Array {
  const n = x.length;
  const cum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) cum[i + 1] = cum[i] + x[i];
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - r), z = Math.min(n, i + r + 1);
    out[i] = x[i] - (cum[z] - cum[a]) / (z - a);
  }
  return out;
}

export function logLevel(x: Float32Array): Float32Array {
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) out[i] = Math.log(Math.max(0, x[i]) + EPS);
  return out;
}

const pow2 = (n: number) => { let p = 1; while (p < n) p <<= 1; return p; };

function ifft(re: Float32Array, im: Float32Array): void {
  fft(im, re);
  const n = re.length;
  for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

/** a parabola through three points: the peak's offset from the middle (−0.5…0.5) and its height */
function parabola(a: number, b: number, c: number): { off: number; peak: number } {
  const den = a - 2 * b + c;
  if (!(den < 0)) return { off: 0, peak: b };
  const off = Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den));
  return { off, peak: b - 0.25 * (a - c) * off };
}

// ---- songs

interface Prep {
  i: number;
  song: MixSong;
  n: number;
  fps: number;
  /** detrended log levels (low, mid, high) */
  feat: Float32Array[];
  /** acquisition: the same, divided by the local loudness, as spectra of size N */
  N: number;
  sre: Float32Array[];
  sim: Float32Array[];
}

/** the same curves (a song re-sent to the worker is a new object): length, duration and a sample of values */
function songSig(s: MixSong): string {
  let sum = 0;
  for (let i = 0; i < s.low.length; i += 97) sum += s.low[i] + 2 * s.mid[i] + 3 * s.high[i];
  return `${s.low.length}|${s.dur.toFixed(3)}|${s.fps.toFixed(4)}|${sum.toFixed(5)}`;
}

function prepSong(song: MixSong, i: number, maxQ: number): Prep {
  const curves = [song.low, song.mid, song.high];
  const n = Math.min(...curves.map((c) => c.length));
  const feat = curves.map((c) => detrend(logLevel(c.subarray(0, n))));
  const N = pow2(n + maxQ);
  const sre: Float32Array[] = [], sim: Float32Array[] = [];
  for (const f of feat) {
    const cum = new Float64Array(n + 1);
    for (let k = 0; k < n; k++) cum[k + 1] = cum[k] + f[k] * f[k];
    const re = new Float32Array(N), im = new Float32Array(N);
    for (let k = 0; k < n; k++) {
      const a = Math.max(0, k - NORM_RADIUS), z = Math.min(n, k + NORM_RADIUS + 1);
      re[k] = f[k] / Math.max(NORM_FLOOR, Math.sqrt((cum[z] - cum[a]) / (z - a)));
    }
    fft(re, im);
    sre.push(re); sim.push(im);
  }
  return { i, song, n, fps: song.fps || 30, feat, N, sre, sim };
}

// ---- the live side

class LiveBuffer {
  readonly cap: number;
  /** log levels per band, a ring */
  readonly logs: Float32Array[];
  readonly db: Float32Array;
  /** absolute index of the next frame */
  next = 0;
  /** each band's running peak (the log floor sits 40 dB under it) */
  private ref = new Float64Array(3);
  private readonly decay: number;

  constructor(seconds: number, period: number) {
    this.cap = Math.ceil(seconds / period);
    this.logs = [0, 1, 2].map(() => new Float32Array(this.cap));
    this.db = new Float32Array(this.cap);
    this.decay = Math.pow(0.5, period / 20);             // the reference halves in 20 s
  }

  get first(): number { return Math.max(0, this.next - this.cap); }

  push(full: number, bands: [number, number, number]): void {
    const k = this.next % this.cap;
    for (let b = 0; b < 3; b++) {
      const v = Math.max(0, bands[b]);
      this.ref[b] = Math.max(v, this.ref[b] * this.decay, 1e-5);
      this.logs[b][k] = Math.log(v / this.ref[b] + EPS);
    }
    this.db[k] = 20 * Math.log10(Math.max(1e-9, full));
    this.next++;
  }

  /** a band's log level at a fractional absolute frame index (inside the buffer) */
  at(b: number, idx: number): number {
    const i0 = Math.floor(idx), f = idx - i0;
    const a = this.logs[b][((i0 % this.cap) + this.cap) % this.cap];
    if (f <= 0) return a;
    const c = this.logs[b][(((i0 + 1) % this.cap) + this.cap) % this.cap];
    return a + (c - a) * f;
  }

  dbAt(idx: number): number { return this.db[((idx % this.cap) + this.cap) % this.cap]; }
}

interface Query { len: number; b: Float32Array[]; w: number[]; wsum: number }

// ---- hypotheses

interface Hyp {
  uid: number;
  p: number;
  /** position (s) at tRef (mix s), speed */
  pos0: number;
  tRef: number;
  rate: number;
  score: number;
  raw: number;
  evals: number;
  /** measured positions (mix s, song s) */
  hist: [number, number][];
  bornAt: number;
  /** no pitch-ride search before this mix time: the window still holds sound from before a speed change */
  rideHold: number;
}

interface Cand { p: number; end: number; rate: number; score: number }

export class MixTracker {
  readonly opts: MixOpts;
  /** live seconds a frame */
  readonly period: number;
  private preps: Prep[] = [];
  private live: LiveBuffer;
  private hyps: Hyp[] = [];
  private uid = 0;
  private lock: Hyp | null = null;
  private lockedAt = 0;
  private challenger = 0;
  private challengerRounds = 0;
  private lowSince = -1;
  private nextAcquire = 0;
  private nextTrack = 0;
  private silent = false;
  private silentAt = 0;
  private pausedPos = 0;
  private maxQ = 0;
  private scratch = new Map<number, { re: Float32Array; im: Float32Array; qre: Float32Array[]; qim: Float32Array[] }>();
  private report: MixReport;

  constructor(songs: MixSong[], period: number, opts: Partial<MixOpts> = {}) {
    this.opts = { ...MIX_DEFAULTS, ...opts };
    this.period = period;
    this.live = new LiveBuffer(Math.max(LIVE_SECONDS, this.opts.windowSec * 2 + 4), period);
    this.setSongs(songs);
    this.report = { state: 'idle', mixTime: 0, frame: 0, levelDb: -120, lead: null, next: null, hypotheses: 0, note: 'listening for the first frames' };
  }

  /** A new set list (or new analyses): hypotheses of songs that are gone go with them. */
  setSongs(songs: MixSong[]): void {
    const o = this.opts;
    const fps = Math.max(30, ...songs.map((s) => s.fps || 30));
    const maxQ = Math.ceil(o.windowSec * (1 + o.rateRange + 0.02) * fps) + 2;
    const sameSize = maxQ === this.maxQ;
    this.maxQ = maxQ;
    const oldIds = this.preps.map((p) => p.song.id);
    const keep = new Map(this.preps.map((p) => [p.song.id, p]));
    // a song too short to hold one window cannot be found; `i` stays the song's place in `songs`
    this.preps = songs.flatMap((s, i) => {
      if (Math.min(s.low.length, s.mid.length, s.high.length) <= maxQ + 2) return [];
      const old = keep.get(s.id);
      return [old && sameSize && songSig(old.song) === songSig(s) ? { ...old, i, song: s } : prepSong(s, i, maxQ)];
    });
    // hypotheses follow their songs to their new places; a song that left the list takes its own with it
    const at = new Map(this.preps.map((p, k) => [p.song.id, k]));
    this.hyps = this.hyps.filter((h) => {
      const k = at.get(oldIds[h.p]);
      if (k == null) return false;
      h.p = k;
      return true;
    });
    if (this.lock && !this.hyps.includes(this.lock)) this.lock = null;
  }

  get songCount(): number { return this.preps.length; }

  /**
   * The DJ's tempo moved by `k` (Ableton Link says so the moment it happens): every hypothesis keeps
   * where it is now and runs at its speed x k from here; its position history starts again, so the
   * speed the sound shows from now on is measured fresh.
   */
  scaleRate(k: number): void {
    if (!(k > 0) || Math.abs(k - 1) > 0.1) return;
    const t = (this.live.next - 1) * this.period;
    for (const h of this.hyps) {
      h.pos0 = this.predict(h, t);
      h.tRef = t;
      h.rate = Math.max(RATE_MIN, Math.min(RATE_MAX, h.rate * k));
      h.hist = [[t, h.pos0]];
      h.rideHold = t + this.opts.trackWindowSec;
    }
  }

  /** every hypothesis now (song index, position, speed, score) — for the bench and the tests */
  hypotheses(): { song: number; posSec: number; rate: number; score: number; evals: number; locked: boolean }[] {
    const t = (this.live.next - 1) * this.period;
    return this.hyps.map((h) => ({ song: this.preps[h.p].i, posSec: this.predict(h, t), rate: h.rate, score: h.score, evals: h.evals, locked: h === this.lock }));
  }

  /** Feed live frames (n × MIX_FRAME: full, low, mid, high) starting at absolute frame `first`. */
  push(frames: Float32Array, first?: number): void {
    const count = Math.floor(frames.length / MIX_FRAME);
    if (first != null && first > this.live.next) {
      const gap = first - this.live.next;
      if (gap * this.period > 10) this.resetLive(first);
      else for (let g = 0; g < gap; g++) this.live.push(0, [0, 0, 0]);
    } else if (first != null && first < this.live.next) {
      // the host restarted its capture: a new stream
      if (first + count <= this.live.next) this.resetLive(first);
    }
    for (let k = 0; k < count; k++) {
      const o = k * MIX_FRAME;
      this.live.push(frames[o + MIX_FULL], [frames[o + MIX_LOW], frames[o + MIX_MID], frames[o + MIX_HIGH]]);
    }
  }

  private resetLive(first: number): void {
    this.live = new LiveBuffer(Math.max(LIVE_SECONDS, this.opts.windowSec * 2 + 4), this.period);
    this.live.next = first;
    this.hyps = [];
    this.lock = null;
    this.nextAcquire = 0;
    this.nextTrack = 0;
  }

  /** Run whatever is due (acquisition, tracking) and say what is playing. */
  step(): MixReport {
    const o = this.opts;
    const end = this.live.next - 1;
    const t = end * this.period;
    if (end < 0) return this.report;
    const level = this.live.dbAt(end);
    const have = (this.live.next - this.live.first) * this.period;

    // silence: the deck stopped, or the music has not started
    const look = Math.min(this.live.next - this.live.first, Math.round(1 / this.period));
    let quiet = 0;
    for (let k = 0; k < look; k++) if (this.live.dbAt(end - k) < o.silenceDb) quiet++;
    const silentNow = look > 0 && quiet / look > 0.6;
    if (silentNow && !this.silent) {
      this.silent = true;
      this.silentAt = t;
      this.pausedPos = this.lock ? this.predict(this.lock, t - 1) : 0;
    } else if (!silentNow && this.silent) {
      this.silent = false;
      // the deck may have been stopped (the song stood still) or the music went quiet (it ran on): try both
      if (this.lock && !this.lostNow(t)) this.addHyp({ p: this.lock.p, end: this.pausedPos * this.preps[this.lock.p].fps, rate: this.lock.rate, score: this.lock.score }, t, 0);
      this.nextAcquire = Math.max(this.nextAcquire, t + 1);
      this.nextTrack = t + Math.min(2, o.windowSec / 4);
    }
    if (this.silent) {
      if (this.lock && t - this.silentAt > o.dropSec * 1.5) this.lock = null;
      return this.finish(t, end, level, 'silent', 'the mix is silent');
    }
    if (!this.preps.length) return this.finish(t, end, level, 'listening', 'no analysed set-list songs to listen for');
    if (have < o.windowSec + 0.5) return this.finish(t, end, level, 'listening', `listening — ${Math.max(0, Math.ceil(o.windowSec + 0.5 - have))} s more before the first match`);

    let acquired = false;
    if (t >= this.nextAcquire) {
      const cands = this.acquire(end);
      for (const c of cands) this.addHyp(c, t, 1);
      this.nextAcquire = t + (this.lock && !this.lostNow(t) ? o.acquireLockedEverySec : o.acquireEverySec);
      acquired = true;
    }
    if (t >= this.nextTrack || acquired) {
      for (const h of this.hyps) if (h.bornAt < t) this.evaluate(h, end);
      this.prune(t);
      this.decide(t);
      this.nextTrack = t + o.trackEverySec;
    }
    const state: MixState = this.lock ? (this.lostNow(t) ? 'lost' : 'locked') : 'listening';
    const note = state === 'locked' ? '' : state === 'lost' ? 'the song stopped matching — holding' : this.hyps.length ? 'hearing something — not sure yet' : 'no set-list song heard';
    return this.finish(t, end, level, state, note);
  }

  private lostNow(t: number): boolean { return this.lowSince >= 0 && t - this.lowSince >= this.opts.lostSec; }

  private predict(h: Hyp, t: number): number { return h.pos0 + h.rate * (t - h.tRef); }

  private finish(t: number, end: number, level: number, state: MixState, note: string): MixReport {
    const lead = this.lock ? this.guess(this.lock, t, state) : null;
    let next: MixGuess | null = null;
    if (this.lock && state !== 'silent') {
      const other = this.hyps.filter((h) => h.p !== this.lock!.p && h.evals >= 6 && h.score >= this.opts.nextScore).sort((a, b) => b.score - a.score)[0];
      if (other) next = this.guess(other, t, state);
    }
    this.report = { state, mixTime: t, frame: end, levelDb: level, lead, next, hypotheses: this.hyps.length, note };
    return this.report;
  }

  private guess(h: Hyp, t: number, state: MixState): MixGuess {
    const p = this.preps[h.p];
    const rival = this.hyps.filter((x) => x.p !== h.p).reduce((m, x) => Math.max(m, x.score), 0);
    const silent = state === 'silent';
    return {
      song: p.i, id: p.song.id, name: p.song.name,
      posSec: silent && h === this.lock ? this.pausedPos : this.predict(h, t),
      rate: h.rate, score: h.score, margin: h.score - rival,
      playing: !silent, stale: h === this.lock && state === 'lost',
      lockedFor: h === this.lock ? t - this.lockedAt : 0,
    };
  }

  // ---- matching

  private query(end: number, rate: number, fps: number, sec: number): Query | null {
    const len = Math.round(sec * rate * fps);
    const step = 1 / (fps * rate * this.period);          // live frames a song frame
    const start = end - (len - 1) * step;
    if (len < 8 || start < this.live.first) return null;
    const b: Float32Array[] = [], w: number[] = [];
    let wsum = 0;
    for (let band = 0; band < 3; band++) {
      const raw = new Float32Array(len);
      for (let j = 0; j < len; j++) raw[j] = this.live.at(band, start + j * step);
      const d = detrend(raw);
      let mean = 0;
      for (let j = 0; j < len; j++) mean += d[j];
      mean /= len;
      let ss = 0;
      for (let j = 0; j < len; j++) { d[j] -= mean; ss += d[j] * d[j]; }
      const std = Math.sqrt(ss / len);
      const on = std >= ACT_MIN ? 1 : 0;
      const norm = Math.sqrt(ss) || 1;
      for (let j = 0; j < len; j++) d[j] /= norm;
      b.push(d); w.push(on); wsum += on;
    }
    return wsum ? { len, b, w, wsum } : null;
  }

  /** Pearson correlation of the query with the song's frames from `start`, weighted over the bands. */
  private pearson(p: Prep, q: Query, start: number): number {
    if (start < 0 || start + q.len > p.n) return -1;
    let s = 0;
    for (let band = 0; band < 3; band++) {
      if (!q.w[band]) continue;
      const f = p.feat[band], qb = q.b[band];
      let mean = 0;
      for (let j = 0; j < q.len; j++) mean += f[start + j];
      mean /= q.len;
      let dot = 0, ss = 0;
      for (let j = 0; j < q.len; j++) { const v = f[start + j] - mean; dot += v * qb[j]; ss += v * v; }
      s += ss > 1e-12 ? dot / Math.sqrt(ss) : 0;
    }
    return s / q.wsum;
  }

  /** The best place near (`endFrame` in song frames, `rate`): searched ± `span` frames and ± `dr`. */
  private refine(p: Prep, end: number, endFrame: number, rate: number, span: number, dr: number, sec: number): { pos: number; rate: number; score: number } {
    const rates = dr > 0 ? [rate - dr, rate, rate + dr] : [rate];
    const best = rates.map((r) => {
      const q = this.query(end, r, p.fps, sec);
      if (!q) return { r, at: 0, score: -1, off: 0 };
      const centre = Math.round(endFrame);
      const vals: number[] = [];
      for (let d = -span - 1; d <= span + 1; d++) vals.push(this.pearson(p, q, centre + d - (q.len - 1)));
      let k = 1;
      for (let j = 1; j < vals.length - 1; j++) if (vals[j] > vals[k]) k = j;
      const par = parabola(vals[k - 1], vals[k], vals[k + 1]);
      return { r, at: centre + (k - span - 1) + par.off, score: par.peak, off: 0 };
    });
    let k = 0;
    for (let j = 1; j < best.length; j++) if (best[j].score > best[k].score) k = j;
    let r = best[k].r;
    if (best.length === 3 && k === 1) {
      const par = parabola(best[0].score, best[1].score, best[2].score);
      r += par.off * dr;
    }
    return { pos: best[k].at / p.fps, rate: r, score: best[k].score };
  }

  private acquire(end: number): Cand[] {
    const o = this.opts;
    const out: Cand[] = [];
    const rates: number[] = [];
    const steps = Math.round(o.rateRange / o.rateStep);
    for (let k = -steps; k <= steps; k++) rates.push(1 + k * o.rateStep);
    // songs that share an FFT size and a frame rate share the query's spectrum
    const groups = new Map<string, number[]>();
    this.preps.forEach((p, pi) => {
      const key = `${p.N}|${p.fps.toFixed(4)}`;
      groups.set(key, [...(groups.get(key) ?? []), pi]);
    });
    const peaksOf = (row: Float32Array, pi: number, q: Query, rate: number) => {
      const p = this.preps[pi];
      const scale = 1 / (q.wsum * Math.sqrt(q.len));
      const last = p.n - q.len;
      const found: { m: number; v: number }[] = [];
      for (let m = 0; m <= last; m++) {
        const v = row[m] * scale;
        if (v < ACQ_MIN) continue;
        if ((m > 0 && row[m - 1] * scale > v) || (m < last && row[m + 1] * scale >= v)) continue;
        found.push({ m, v });
      }
      found.sort((a, b) => b.v - a.v);
      const kept: { m: number; v: number }[] = [];
      for (const pk of found) {
        if (kept.length >= 3) break;
        if (kept.every((x) => Math.abs(x.m - pk.m) >= 8)) kept.push(pk);
      }
      for (const pk of kept) out.push({ p: pi, end: pk.m + q.len - 1, rate, score: pk.v });
    };
    for (const members of groups.values()) {
      const { N, fps } = this.preps[members[0]];
      let sc = this.scratch.get(N);
      if (!sc) {
        sc = { re: new Float32Array(N), im: new Float32Array(N), qre: [0, 1, 2].map(() => new Float32Array(N)), qim: [0, 1, 2].map(() => new Float32Array(N)) };
        this.scratch.set(N, sc);
      }
      const { re, im, qre, qim } = sc;
      for (const rate of rates) {
        const q = this.query(end, rate, fps, o.windowSec);
        if (!q) continue;
        for (let band = 0; band < 3; band++) {
          if (!q.w[band]) continue;
          qre[band].fill(0); qim[band].fill(0);
          qre[band].set(q.b[band]);
          fft(qre[band], qim[band]);
        }
        // two songs a transform: the first song's correlation comes back as the real part, the second's as the imaginary
        const fit = members.filter((pi) => q.len < this.preps[pi].n);
        for (let k = 0; k < fit.length; k += 2) {
          const a = this.preps[fit[k]];
          const b = k + 1 < fit.length ? this.preps[fit[k + 1]] : null;
          re.fill(0); im.fill(0);
          for (let band = 0; band < 3; band++) {
            if (!q.w[band]) continue;
            const qr = qre[band], qi = qim[band];
            const ar = a.sre[band], ai = a.sim[band];
            if (b) {
              const br = b.sre[band], bi = b.sim[band];
              for (let i = 0; i < N; i++) {
                // A·conj(Q) + i·B·conj(Q)
                re[i] += ar[i] * qr[i] + ai[i] * qi[i] - (bi[i] * qr[i] - br[i] * qi[i]);
                im[i] += ai[i] * qr[i] - ar[i] * qi[i] + (br[i] * qr[i] + bi[i] * qi[i]);
              }
            } else {
              for (let i = 0; i < N; i++) {
                re[i] += ar[i] * qr[i] + ai[i] * qi[i];
                im[i] += ai[i] * qr[i] - ar[i] * qi[i];
              }
            }
          }
          ifft(re, im);
          peaksOf(re, fit[k], q, rate);
          if (b) peaksOf(im, fit[k + 1], q, rate);
        }
      }
    }
    // one candidate a place: the best rate wins
    out.sort((a, b) => b.score - a.score);
    const merged: Cand[] = [];
    for (const c of out) {
      if (merged.length >= 12) break;
      const fps = this.preps[c.p].fps;
      if (merged.some((m) => m.p === c.p && Math.abs(m.end - c.end) / fps < SAME_POS)) continue;
      merged.push(c);
    }
    // the FFT's scores are an approximation: measure each properly, and to a fraction of a frame
    return merged.map((c) => {
      const p = this.preps[c.p];
      const r = this.refine(p, end, c.end, c.rate, 2, o.rateStep / 2, o.windowSec);
      return { p: c.p, end: r.pos * p.fps, rate: r.rate, score: r.score };
    }).filter((c) => c.score >= ACQ_MIN).sort((a, b) => b.score - a.score).slice(0, 6);
  }

  private addHyp(c: Cand, t: number, evals: number): void {
    const p = this.preps[c.p];
    const pos = c.end / p.fps;
    if (this.hyps.some((h) => h.p === c.p && Math.abs(this.predict(h, t) - pos) < SAME_POS)) return;
    this.hyps.push({ uid: ++this.uid, p: c.p, pos0: pos, tRef: t, rate: Math.max(RATE_MIN, Math.min(RATE_MAX, c.rate)), score: c.score, raw: c.score, evals, hist: [[t, pos]], bornAt: t, rideHold: 0 });
  }

  private evaluate(h: Hyp, end: number): void {
    const p = this.preps[h.p];
    const t = end * this.period;
    const pred = this.predict(h, t);
    if (pred > p.song.dur - 0.2 || pred < this.opts.trackWindowSec * h.rate) {
      // the song ran out (or the window reaches before its start): this hypothesis can no longer be checked
      h.raw = 0;
      h.score *= 0.6;
      h.evals++;
      return;
    }
    const m = this.refine(p, end, pred * p.fps, h.rate, 3, 0.003, this.opts.trackWindowSec);
    if (h.evals >= 3 && t >= h.rideHold && m.score < Math.max(MEAS_MIN, h.score - RIDE_DROP)) {
      // a match that suddenly fell: the DJ may have moved the pitch. Look a few percent either side
      // before giving the place up — the position is still here, only the speed changed
      let best = m;
      for (let k = 1; k <= RIDE_STEPS; k++) {
        for (const sign of [-1, 1]) {
          const r = this.refine(p, end, pred * p.fps, h.rate + sign * k * RIDE_STEP, RIDE_SPAN, RIDE_STEP / 2, this.opts.trackWindowSec);
          if (r.score > best.score) best = r;
        }
      }
      if (best !== m && best.score >= MEAS_MIN && best.score > m.score + RIDE_GAIN && Math.abs(best.pos - pred) <= JUMP) {
        h.raw = best.score;
        h.score += 0.35 * (best.score - h.score);
        h.evals++;
        h.rate = Math.max(RATE_MIN, Math.min(RATE_MAX, best.rate));
        h.pos0 = best.pos; h.tRef = t;
        h.hist = [[t, best.pos]];
        h.rideHold = t + this.opts.trackWindowSec;
        return;
      }
    }
    h.raw = m.score;
    h.score += 0.35 * (m.score - h.score);
    h.evals++;
    if (m.score < MEAS_MIN || Math.abs(m.pos - pred) > JUMP) return;
    h.hist.push([t, m.pos]);
    while (h.hist.length && t - h.hist[0][0] > HISTORY_SEC) h.hist.shift();
    const fit = fitLine(h.hist);
    if (fit && h.hist.length >= 5 && t - h.hist[0][0] >= 4) {
      if (fit.rms > 0.05) {
        // the DJ moved the song (a nudge, a pitch ride): start the history again from here
        h.hist = h.hist.slice(-2);
        h.pos0 = m.pos; h.tRef = t;
        h.rate += 0.5 * (m.rate - h.rate);
      } else {
        h.rate = Math.max(RATE_MIN, Math.min(RATE_MAX, fit.slope));
        h.pos0 = fit.at(t); h.tRef = t;
      }
    } else {
      h.pos0 = m.pos; h.tRef = t;
      h.rate += 0.5 * (Math.max(RATE_MIN, Math.min(RATE_MAX, m.rate)) - h.rate);
    }
  }

  private prune(t: number): void {
    // one hypothesis a place
    this.hyps.sort((a, b) => b.score - a.score);
    const kept: Hyp[] = [];
    for (const h of this.hyps) {
      const twin = kept.find((k) => k.p === h.p && Math.abs(this.predict(k, t) - this.predict(h, t)) < SAME_POS);
      if (twin) {
        if (h === this.lock) { kept[kept.indexOf(twin)] = h; h.score = Math.max(h.score, twin.score); }
        continue;
      }
      if (h !== this.lock && h.evals >= 4 && h.score < ACQ_MIN) continue;
      kept.push(h);
    }
    this.hyps = kept.slice(0, MAX_HYPS);
    if (this.lock && !this.hyps.includes(this.lock)) this.hyps.push(this.lock);
  }

  private decide(t: number): void {
    const o = this.opts;
    const ready = this.hyps.filter((h) => h.evals >= 3).sort((a, b) => b.score - a.score);
    const L = this.lock;
    if (L) {
      if (L.score < o.lostScore) { if (this.lowSince < 0) this.lowSince = t; } else this.lowSince = -1;
      if (this.lowSince >= 0 && t - this.lowSince >= o.dropSec) { this.lock = null; this.lowSince = -1; }
    }
    const cur = this.lock;
    const top = ready[0];
    if (!top) return;
    const rivalOf = (h: Hyp) => ready.filter((x) => x.p !== h.p).reduce((m, x) => Math.max(m, x.score), 0);
    if (!cur) {
      if (top.score >= o.lockScore && top.score - rivalOf(top) >= o.lockMargin) this.take(top, t);
      return;
    }
    if (top === cur) { this.challengerRounds = 0; return; }
    // the same song somewhere else (a hot cue, a loop) needs less to move; another song needs a real lead
    // continuity first: the same song somewhere else (a hot cue) must be clearly better — in a stretch of
    // identical bars every bar matches as well as the next, and the lock must not wander between them
    const sameSong = top.p === cur.p;
    const margin = sameSong ? o.sameSongMargin : o.switchMargin;
    const lost = this.lostNow(t);
    if (top.score >= (lost ? o.lostScore + 0.1 : o.lockScore * 0.9) && top.score >= cur.score + margin) {
      this.challengerRounds = this.challenger === top.uid ? this.challengerRounds + 1 : 1;
      this.challenger = top.uid;
      if (this.challengerRounds >= (lost ? 1 : o.switchRounds)) this.take(top, t);
    } else {
      this.challengerRounds = 0;
    }
  }

  private take(h: Hyp, t: number): void {
    if (!this.lock || this.lock.p !== h.p) this.lockedAt = t;
    this.lock = h;
    this.lowSince = -1;
    this.challengerRounds = 0;
  }
}

/** least squares through (x, y): slope, residual RMS and the line */
function fitLine(pts: [number, number][]): { slope: number; rms: number; at: (x: number) => number } | null {
  const n = pts.length;
  if (n < 2) return null;
  let sx = 0, sy = 0;
  for (const [x, y] of pts) { sx += x; sy += y; }
  const mx = sx / n, my = sy / n;
  let sxx = 0, sxy = 0;
  for (const [x, y] of pts) { sxx += (x - mx) * (x - mx); sxy += (x - mx) * (y - my); }
  if (sxx < 1e-9) return null;
  const slope = sxy / sxx;
  const at = (x: number) => my + slope * (x - mx);
  let rr = 0;
  for (const [x, y] of pts) rr += (y - at(x)) ** 2;
  return { slope, rms: Math.sqrt(rr / n), at };
}
