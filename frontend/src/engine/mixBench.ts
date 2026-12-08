/**
 * DECK SYNC › MIX test bench: DJ mixes made on purpose, so the recogniser (engine/mixTrack.ts) can
 * be measured against the truth — which song was playing, where, how fast — before a real mixer
 * is ever plugged in.
 *
 * - `synthSong`: a seeded dance track (kick, clap, hats, bass line, lead, pad) with sections — an
 *   intro, grooves, a breakdown, drops — so it repeats bar after bar the way real club music does,
 *   which is the hard case for "where in the song are we".
 * - `renderMix`: a DJ's set from songs (synthetic or decoded set-list songs): each one starts at a
 *   cue, plays at a pitch (the speed changes the key too, like a deck without key lock), fades in
 *   and out over the next one, has its bass cut while it comes in, and a noise floor under it all.
 * - `runMixBench`: the mix through the live feature extractor in the host's block sizes, frames
 *   into the tracker as the host would send them, every report scored against the truth.
 *
 * Pure: the vitest suite runs it on synthetic songs; the app's MIX TEST runs it on the set list.
 */
import { MixFeatureExtractor, biquadCoefs, biquadRun, songCurvesFromPcm } from './mixFeatures';
import { MixTracker, type MixOpts, type MixReport, type MixSong } from './mixTrack';

// ---- synthetic songs

function rng(seed: number): () => number {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const midiHz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

export interface SynthSpec { seed: number; bpm: number; bars: number; sampleRate: number }

type Section = 'intro' | 'groove' | 'break' | 'drop';

/**
 * A seeded club track, mono, peak 0.9. Every song has its own sound (kick tune and length, clap or
 * snare, hat pattern, swing, bass line and wave, lead) and its own arrangement (8- or 16-bar
 * sections, fills at the end of phrases). Inside a section the bars repeat, as they do; each
 * section has its own small variation (the bass line moved, hats re-accented, a percussion part),
 * the way a second drop is rarely a copy of the first.
 */
export function synthSong(spec: SynthSpec): Float32Array {
  const { seed, bpm, bars, sampleRate: sr } = spec;
  const r = rng(seed);
  const beat = 60 / bpm;
  const bar = beat * 4;
  const n = Math.round(bars * bar * sr);
  const out = new Float32Array(n);
  const plan: Section[] = [];
  const part: number[] = [];
  for (let b = 0, k = 0; b < bars; k++) {
    const len = r() < 0.5 ? 8 : 16;
    const sec: Section = b === 0 ? 'intro' : (['groove', 'break', 'drop', 'groove'] as Section[])[Math.floor(r() * 4)];
    for (let j = 0; j < len && b < bars; j++, b++) { plan.push(sec); part.push(k); }
  }
  const variants = Array.from({ length: part[part.length - 1] + 1 }, () => ({
    bassShift: Math.floor(r() * 4),
    hatAccent: Array.from({ length: 16 }, () => 0.6 + r() * 0.8),
    perc: Array.from({ length: 16 }, () => r() < 0.2),
    percHz: 300 + r() * 900,
  }));
  // each song's own sound and patterns
  const kickHz = 38 + r() * 22, kickDecay = 6 + r() * 8, kickSweep = 50 + r() * 70;
  const snareHz = 150 + r() * 120, snareNoise = 0.3 + r() * 0.5, snareDecay = 14 + r() * 16;
  const hatDecay = 50 + r() * 100, hatLevel = 0.1 + r() * 0.15;
  const swing = r() < 0.4 ? r() * 0.08 : 0;
  const hatSteps = Array.from({ length: 16 }, () => (r() < 0.7 ? 0.25 + r() * 0.75 : 0));
  const bassSteps = Array.from({ length: 16 }, () => r() < 0.5);
  const bassNotes = Array.from({ length: 4 }, () => 31 + Math.floor(r() * 12));
  const bassSaw = r();
  const leadNotes = Array.from({ length: 16 }, () => (r() < 0.65 ? 57 + Math.floor(r() * 24) : 0));
  const leadSteps = r() < 0.5 ? 8 : 16;
  const extraKick = r() < 0.5;
  const fills = r() < 0.7;
  const clapOn = [false, true, false, true].map((on) => on || r() < 0.15);
  const add = (at: number, len: number, f: (t: number) => number) => {
    const s0 = Math.max(0, Math.round(at * sr)), s1 = Math.min(n, Math.round((at + len) * sr));
    for (let s = s0; s < s1; s++) out[s] += f(s / sr - at);
  };
  let noise = r();
  const white = () => { noise = (noise * 16807 + 0.5) % 1; return noise * 2 - 1; };
  const kickAt = (at: number, level: number) => {
    let ph = 0;
    add(at, 0.35, (t) => { ph += (2 * Math.PI * (kickHz + kickSweep * Math.exp(-t * 30))) / sr; return Math.sin(ph) * Math.exp(-t * kickDecay) * level; });
  };
  const snareAt = (at: number, level: number) => add(at, 0.2, (t) => (white() * snareNoise + Math.sin(2 * Math.PI * snareHz * t) * (1 - snareNoise)) * Math.exp(-t * snareDecay) * level);
  for (let b = 0; b < bars; b++) {
    const sec = plan[b];
    const vr = variants[part[b]];
    const t0 = b * bar;
    const kick = sec !== 'break';
    // the last bar before a new section, or of an 8-bar phrase: a fill
    const fill = fills && (plan[b + 1] !== sec || b % 8 === 7);
    for (let q = 0; q < 4; q++) {
      if (kick && !(fill && q === 3)) kickAt(t0 + q * beat, 0.9);
      if (clapOn[q] && sec !== 'intro') snareAt(t0 + q * beat, 0.55);
    }
    if (fill && sec !== 'intro') for (let s = 12; s < 16; s++) snareAt(t0 + (s * beat) / 4, 0.25 + 0.1 * (s - 12));
    if (kick && extraKick && b % 4 === 3) kickAt(t0 + 3.5 * beat, 0.7);
    for (let s = 0; s < 16; s++) {
      const at = t0 + ((s + (s % 2 ? swing * 4 : 0)) * beat) / 4;
      const v = hatSteps[s] * vr.hatAccent[s] * (sec === 'break' ? 0.4 : 1);
      if (v > 0) {
        let prev = 0;
        add(at, 0.06, (t) => { const w = white(); const hp = w - prev; prev = w; return hp * Math.exp(-t * hatDecay) * hatLevel * v; });
      }
      if (sec !== 'intro' && vr.perc[s]) add(at, 0.08, (t) => Math.sin(2 * Math.PI * vr.percHz * t) * Math.exp(-t * 40) * 0.15);
      if (sec !== 'break' && sec !== 'intro' && bassSteps[s]) {
        const f = midiHz(bassNotes[(b + vr.bassShift) % 4] + (s % 8 === 6 ? 12 : 0));
        add(at, beat / 4, (t) => { const ph = (f * t) % 1; const w = bassSaw * (2 * ph - 1) + (1 - bassSaw) * Math.sin(2 * Math.PI * ph); return w * 0.35 * Math.min(1, t * 200) * Math.exp(-t * 6); });
      }
    }
    if (sec === 'drop' || sec === 'break') {
      const step = bar / leadSteps;
      for (let s = 0; s < leadSteps; s++) {
        const note = leadNotes[((b % 2) * leadSteps + s) % 16];
        if (!note) continue;
        const f = midiHz(note);
        add(t0 + s * step, step, (t) => (Math.sin(2 * Math.PI * f * t) > 0 ? 1 : -1) * 0.12 * Math.exp(-t * 4));
      }
    }
    if (sec === 'break') {
      const root = bassNotes[b % 4] + 24;
      add(t0, bar, (t) => [0, 4, 7].reduce((a, k) => a + Math.sin(2 * Math.PI * midiHz(root + k) * t), 0) * 0.08 * Math.min(1, t * 4));
    }
  }
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(out[i]));
  if (peak > 0) for (let i = 0; i < n; i++) out[i] *= 0.9 / peak;
  return out;
}

/** The analysis curves of a song, as the set list would hold them. */
export function songFromPcm(id: string, name: string, pcm: Float32Array, sampleRate: number): MixSong {
  const c = songCurvesFromPcm(pcm, sampleRate);
  return { id, name, low: c.low, mid: c.mid, high: c.high, fps: c.fps, dur: c.dur };
}

// ---- mixes

export interface MixItem {
  /** which song (index into the songs given to renderMix) */
  song: number;
  /** where in the song the DJ starts it (s) */
  cue: number;
  /** when in the mix it starts and stops (s) */
  at: number;
  until: number;
  /** the deck's speed (1.06 = +6 %); the key moves with it */
  rate: number;
  /** seconds of fade at each end */
  fadeIn?: number;
  fadeOut?: number;
  /** the bass is cut (−26 dB) until this mix time — the usual way a track comes in */
  bassCutUntil?: number;
  gain?: number;
  /** a hot cue: at mix time `at` the deck jumps to song time `to` */
  jumps?: { at: number; to: number }[];
  /** the DJ rides the pitch: from mix time `at` the deck plays at `rate` */
  rides?: { at: number; rate: number }[];
}

export interface RenderedMix {
  pcm: Float32Array;
  sampleRate: number;
  items: MixItem[];
  dur: number;
}

/** where a mix item's song is at mix time t (s), or null when it is not playing */
export function itemPos(it: MixItem, t: number): number | null {
  if (t < it.at || t >= it.until) return null;
  const segs = segmentsOf(it);
  let k = 0;
  while (k + 1 < segs.length && segs[k + 1].from <= t) k++;
  const s = segs[k];
  return s.pos + (t - s.from) * s.rate;
}

/** the deck's speed at mix time t */
export function itemRate(it: MixItem, t: number): number {
  const segs = segmentsOf(it);
  let k = 0;
  while (k + 1 < segs.length && segs[k + 1].from <= t) k++;
  return segs[k].rate;
}

/** where each stretch of an item starts (mix time), the song time there and the speed through it */
const segCache = new WeakMap<MixItem, { from: number; pos: number; rate: number }[]>();
function segmentsOf(it: MixItem): { from: number; pos: number; rate: number }[] {
  const hit = segCache.get(it);
  if (hit) return hit;
  const events = [
    ...(it.jumps ?? []).map((j) => ({ at: j.at, to: j.to as number | undefined, rate: undefined as number | undefined })),
    ...(it.rides ?? []).map((r) => ({ at: r.at, to: undefined as number | undefined, rate: r.rate as number | undefined })),
  ].sort((a, b) => a.at - b.at);
  const segs = [{ from: it.at, pos: it.cue, rate: it.rate }];
  for (const e of events) {
    const last = segs[segs.length - 1];
    const pos = e.to ?? last.pos + (e.at - last.from) * last.rate;
    segs.push({ from: e.at, pos, rate: e.rate ?? last.rate });
  }
  segCache.set(it, segs);
  return segs;
}

/** the fade gain of an item at mix time t */
export function itemGain(it: MixItem, t: number): number {
  if (t < it.at || t >= it.until) return 0;
  const fi = it.fadeIn ?? 0, fo = it.fadeOut ?? 0;
  let g = it.gain ?? 1;
  if (fi > 0 && t < it.at + fi) g *= (t - it.at) / fi;
  if (fo > 0 && t > it.until - fo) g *= (it.until - t) / fo;
  return g;
}

/** A DJ mix from songs (mono PCM at one sample rate; `songs[item.song]`, the rest may be missing). */
export function renderMix(songs: (Float32Array | null | undefined)[], sampleRate: number, items: MixItem[], opts: { noiseDb?: number; seed?: number } = {}): RenderedMix {
  const dur = Math.max(...items.map((i) => i.until));
  const n = Math.ceil(dur * sampleRate);
  const pcm = new Float32Array(n);
  const lp = biquadCoefs('lowpass', 180, 0, sampleRate);
  for (const it of items) {
    const src = songs[it.song];
    if (!src) continue;
    const s0 = Math.floor(it.at * sampleRate), s1 = Math.min(n, Math.ceil(it.until * sampleRate));
    const part = new Float32Array(s1 - s0);
    for (let s = s0; s < s1; s++) {
      const t = s / sampleRate;
      const pos = itemPos(it, t);
      if (pos == null) continue;
      const x = pos * sampleRate;
      const i0 = Math.floor(x);
      if (i0 < 0 || i0 + 1 >= src.length) continue;
      const f = x - i0;
      part[s - s0] = src[i0] + (src[i0 + 1] - src[i0]) * f;
    }
    // the low EQ turned right down while the track comes in: −26 dB under ~180 Hz
    const low = it.bassCutUntil != null ? biquadRun(lp, part) : null;
    for (let s = s0; s < s1; s++) {
      const t = s / sampleRate;
      let v = part[s - s0];
      if (low && t < it.bassCutUntil!) v -= low[s - s0] * 0.95;
      pcm[s] += v * itemGain(it, t);
    }
  }
  const r = rng(opts.seed ?? 7);
  const noise = Math.pow(10, (opts.noiseDb ?? -70) / 20);
  for (let i = 0; i < n; i++) pcm[i] += (r() * 2 - 1) * noise;
  return { pcm, sampleRate, items, dur };
}

// ---- the bench

export interface BenchItemResult {
  song: number;
  /** mix time this song became the loudest */
  dominantAt: number;
  /** seconds from then until the tracker reported it (null: never) */
  lockAfter: number | null;
  /** position error while it was reported (ms): median and 95th percentile */
  posErrMedMs: number;
  posErrP95Ms: number;
  /** rate error while reported (percent points, median) */
  rateErrPct: number;
  /** seconds it was reported more than a quarter second from where it really was (after a hot cue, a blend) */
  offSec: number;
}

export interface BenchResult {
  items: BenchItemResult[];
  /** seconds the tracker reported a song that had not played in the last 10 s: a real mix-up */
  wrongSec: number;
  /** seconds it still reported a song that stopped less than 10 s before (a hard cut, the end of a fade) */
  heldSec: number;
  /** seconds it reported the quieter song of a blend */
  quieterSec: number;
  /** seconds a song was the loudest but nothing was reported */
  missedSec: number;
  reports: number;
  /** how long the tracker took to think, per second of mix (ms) */
  costMsPerSec: number;
  lines: string[];
}

const pct = (xs: number[], q: number) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1) + 0.5))];
};

/** The dominant item at mix time t (loudest fade gain, bass cut counting as half). */
export function dominantAt(items: MixItem[], t: number): number {
  let best = -1, g = 0.05;
  items.forEach((it, i) => {
    const v = itemGain(it, t) * (it.bassCutUntil != null && t < it.bassCutUntil ? 0.5 : 1);
    if (v > g) { g = v; best = i; }
  });
  return best;
}

/**
 * The mix through the live path (extractor → frames → tracker) in host-sized blocks, scored
 * against the truth. `songs` are the set list as the tracker knows it; the mix items' `song`
 * index the same list.
 */
export function runMixBench(mix: RenderedMix, songs: MixSong[], opts: Partial<MixOpts> = {}, onReport?: (r: MixReport) => void,
  /** Ableton Link's tempo moves, as the live path passes them: at mix time `at` the DJ's tempo changed by `k` */
  tempo: { at: number; k: number }[] = []): BenchResult {
  const sr = mix.sampleRate;
  const ex = new MixFeatureExtractor(sr);
  const tracker = new MixTracker(songs, ex.period, opts);
  const block = Math.round(sr / 15);                     // the host sends 15 blocks a second
  const posErr: number[][] = mix.items.map(() => []);
  const rateErr: number[][] = mix.items.map(() => []);
  const firstLock: (number | null)[] = mix.items.map(() => null);
  const dominantFrom: number[] = mix.items.map(() => -1);
  const offSec: number[] = mix.items.map(() => 0);
  let wrong = 0, held = 0, quieter = 0, missed = 0, reports = 0, cost = 0;
  const dt = block / sr;
  const moves = [...tempo].sort((a, b) => a.at - b.at);
  for (let s = 0; s < mix.pcm.length; s += block) {
    while (moves.length && moves[0].at <= s / sr) tracker.scaleRate(moves.shift()!.k);
    const frames = ex.push(mix.pcm.subarray(s, Math.min(mix.pcm.length, s + block)));
    if (!frames.length) continue;
    const first = ex.frames - frames.length / 4;
    tracker.push(frames, first);
    const c0 = performance.now();
    const rep = tracker.step();
    cost += performance.now() - c0;
    reports++;
    onReport?.(rep);
    const t = rep.mixTime;
    const dom = dominantAt(mix.items, t);
    if (dom >= 0 && dominantFrom[dom] < 0) dominantFrom[dom] = t;
    const lead = rep.lead;
    if (!lead || !lead.playing) { if (dom >= 0) missed += dt; continue; }
    // which items play the reported song now
    const playing = mix.items.map((it, i) => ({ it, i })).filter(({ it }) => it.song === lead.song && itemPos(it, t) != null);
    if (!playing.length) {
      const justStopped = mix.items.some((it) => it.song === lead.song && it.until <= t && t - it.until < 10);
      if (justStopped) held += dt; else wrong += dt;
      continue;
    }
    const hit = playing.find(({ i }) => i === dom) ?? playing[0];
    if (hit.i !== dom) quieter += dt;
    if (hit.i === dom && firstLock[hit.i] == null) firstLock[hit.i] = t;
    if (!lead.stale) {
      const err = Math.abs(lead.posSec - (itemPos(hit.it, t) ?? 0));
      posErr[hit.i].push(err * 1000);
      rateErr[hit.i].push(Math.abs(lead.rate - itemRate(hit.it, t)) * 100);
      if (err > 0.25) offSec[hit.i] += dt;
    }
  }
  const items: BenchItemResult[] = mix.items.map((it, i) => ({
    song: it.song,
    dominantAt: dominantFrom[i],
    lockAfter: firstLock[i] == null || dominantFrom[i] < 0 ? null : Math.max(0, firstLock[i]! - dominantFrom[i]),
    posErrMedMs: pct(posErr[i], 0.5),
    posErrP95Ms: pct(posErr[i], 0.95),
    rateErrPct: pct(rateErr[i], 0.5),
    offSec: offSec[i],
  }));
  const lines = items.map((r, i) => {
    const it = mix.items[i];
    const what = `${songs[r.song]?.name ?? `song ${r.song + 1}`} at ${it.rate.toFixed(3)}×${it.jumps?.length ? ' with a hot cue' : ''}`;
    if (r.lockAfter == null) return `${what}: never found`;
    const off = r.offSec >= 0.5 ? ` · off its place for ${r.offSec.toFixed(1)} s${it.jumps?.length ? ' (after the hot cue)' : ''}` : '';
    return `${what}: found ${r.lockAfter.toFixed(1)} s after it took over · position ±${Math.round(r.posErrMedMs)} ms · speed ±${r.rateErrPct.toFixed(2)} %${off}`;
  });
  lines.push(`mistaken for another song ${wrong.toFixed(1)} s · still on a song after it stopped ${held.toFixed(1)} s · on the quieter song of a blend ${quieter.toFixed(1)} s · nothing reported ${missed.toFixed(1)} s · ${(cost / mix.dur).toFixed(1)} ms of work a second of mix`);
  return { items, wrongSec: wrong, heldSec: held, quieterSec: quieter, missedSec: missed, reports, costMsPerSec: cost / mix.dur, lines };
}

