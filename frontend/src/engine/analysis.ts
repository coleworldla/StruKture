/**
 * Song analysis — a line-faithful port of the prototype's `analyze()`.
 * Produces the outputs every panel consumes: curves at 30 fps, transient
 * events (KICK/SNARE/HAT), tempo + beat grid, sections and bass notes.
 */

import type { TempoRange } from './tempoMap';
export const FPS = 30;

export const AN_STEPS = [
  'Decoding audio', 'Filtering frequency bands', 'Measuring energy & brightness', 'Detecting transients',
  'Estimating tempo & beats', 'Segmenting sections', 'Transcribing notes & MIDI',
] as const;

export const SECCOLORS = ['#7dd8ff', '#ff4d8f', '#ffc94d', '#ff5c33', '#b48cff', '#6ee7b7', '#ff8a3d', '#a8aec0'] as const;

export type CurveKey = 'full' | 'low' | 'bass' | 'mid' | 'high' | 'pitch' | 'energy' | 'brightness' | 'vocal' | 'density';
export type EventKind = 'KICK' | 'SNARE' | 'HAT';

export interface AnEvent {
  t: number;
  dur: number;
  intensity: number;
  curve: [number, number][];
}

export interface Section {
  start: number;
  end: number;
  /** mean energy */
  e: number;
  name: string;
  color: string;
}

export interface BassNote { midi: number; t: number; dur: number; vel: number; conf: number }

export interface Analysis {
  dur: number;
  sr: number;
  C: Record<CurveKey, Float32Array>;
  pitchData: Float32Array;
  /** 1600 normalised peaks over the whole file */
  wpk: Float32Array;
  flux: Float32Array;
  bpm: number;
  beatDur: number;
  tempoMap?: TempoRange[];
  /** Original detected grid retained so caches never bake in a project's tempo edits. */
  baseGrid?: { beats: number[]; downbeats: number[]; totalBeats: number };
  beats: number[];
  downbeats: number[];
  events: Record<EventKind, AnEvent[]>;
  allEvents: (AnEvent & { kind: EventKind })[];
  sections: Section[];
  bassNotes: BassNote[];
  totalBeats: number;
}

export interface Onset { i: number; t: number; f: number }

function maxOf(a: Float32Array): number {
  let m = -Infinity;
  for (let i = 0; i < a.length; i++) if (a[i] > m) m = a[i];
  return m;
}

/** Windowed mean (prototype `sm`). */
export function sm(a: Float32Array, i: number, r: number): number {
  let s = 0;
  let c = 0;
  for (let j = Math.max(0, i - r); j < Math.min(a.length, i + r + 1); j++) { s += a[j]; c++; }
  return s / c;
}

/** Index of the section containing `t` (prototype `secAt`). */
export function secAt(sections: Section[] | null | undefined, t: number): number {
  if (!sections) return -1;
  return Math.max(0, sections.findIndex((s) => t >= s.start && t < s.end));
}

/** Frame RMS of a mono buffer at FPS, normalised to its maximum. */
export function rmsCurve(d: Float32Array, n: number, win: number): Float32Array {
  const a = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    let c = 0;
    const st = i * win;
    const en = Math.min(d.length, st + win);
    for (let j = st; j < en; j += 4) { s += d[j] * d[j]; c++; }
    a[i] = Math.sqrt(s / (c || 1));
  }
  const mx = maxOf(a) || 1;
  for (let i = 0; i < n; i++) a[i] /= mx;
  return a;
}

export function peaks(wd: Float32Array, WN = 1600): Float32Array {
  const wpk = new Float32Array(WN);
  const ws = Math.floor(wd.length / WN);
  for (let i = 0; i < WN; i++) {
    let m = 0;
    for (let j = i * ws; j < i * ws + ws; j += 8) { const v = Math.abs(wd[j]); if (v > m) m = v; }
    wpk[i] = m;
  }
  const wm = maxOf(wpk) || 1;
  for (let i = 0; i < WN; i++) wpk[i] /= wm;
  return wpk;
}

export function spectralFlux(full: Float32Array, high: Float32Array, n: number): Float32Array {
  const flux = new Float32Array(n);
  for (let i = 1; i < n; i++) flux[i] = Math.max(0, full[i] - full[i - 1]) + 0.7 * Math.max(0, high[i] - high[i - 1]);
  const fm = maxOf(flux) || 1;
  for (let i = 0; i < n; i++) flux[i] /= fm;
  return flux;
}

export function detectOnsets(flux: Float32Array, n: number): Onset[] {
  const onsets: Onset[] = [];
  for (let i = 2; i < n - 2; i++) {
    if (flux[i] > flux[i - 1] && flux[i] >= flux[i + 1]) {
      let avg = 0;
      let c = 0;
      for (let j = Math.max(0, i - 15); j < Math.min(n, i + 15); j++) { avg += flux[j]; c++; }
      if (flux[i] > (avg / c) * 1.6 + 0.06 && (!onsets.length || i - onsets[onsets.length - 1].i > FPS * 0.1)) onsets.push({ i, t: i / FPS, f: flux[i] });
    }
  }
  return onsets;
}

export function densityCurve(onsets: Onset[], n: number): Float32Array {
  const dens = new Float32Array(n);
  for (const o of onsets) for (let j = Math.max(0, o.i - FPS); j < Math.min(n, o.i + FPS); j++) dens[j] += 1;
  const dm = maxOf(dens) || 1;
  for (let i = 0; i < n; i++) dens[i] /= dm;
  return dens;
}

/** Autocorrelation tempo estimate, folded into 85–175 BPM, one decimal. */
export function estimateTempo(flux: Float32Array, n: number): number {
  let best = 0;
  let bestLag = Math.round((FPS * 60) / 128);
  for (let lag = Math.round((FPS * 60) / 180); lag <= Math.round((FPS * 60) / 70); lag++) {
    let s = 0;
    for (let i = 0; i < n - lag; i++) s += flux[i] * flux[i + lag];
    if (s > best) { best = s; bestLag = lag; }
  }
  let bpm = (60 * FPS) / bestLag;
  while (bpm < 85) bpm *= 2;
  while (bpm > 175) bpm /= 2;
  return Math.round(bpm * 10) / 10;
}

export function beatGrid(flux: Float32Array, low: Float32Array, n: number, dur: number, bd: number): { beats: number[]; downbeats: number[] } {
  let bp = 0;
  let bbest = -1;
  for (let p = 0; p < 24; p++) {
    const ph = (p / 24) * bd;
    let s = 0;
    for (let t = ph; t < dur; t += bd) s += flux[Math.min(n - 1, Math.round(t * FPS))];
    if (s > bbest) { bbest = s; bp = ph; }
  }
  const beats: number[] = [];
  for (let t = bp; t < dur; t += bd) beats.push(t);
  let dp = 0;
  let dbest = -1;
  for (let p = 0; p < 4; p++) {
    let s = 0;
    for (let i = p; i < beats.length; i += 4) s += low[Math.min(n - 1, Math.round(beats[i] * FPS))];
    if (s > dbest) { dbest = s; dp = p; }
  }
  const downbeats = beats.filter((_, i) => (i - dp) % 4 === 0 && i >= dp);
  return { beats, downbeats };
}

export function classifyEvents(onsets: Onset[], C: Pick<Record<CurveKey, Float32Array>, 'low' | 'high' | 'full'>, n: number): Record<EventKind, AnEvent[]> {
  const evs: Record<EventKind, AnEvent[]> = { KICK: [], SNARE: [], HAT: [] };
  for (const o of onsets) {
    const l = C.low[o.i];
    const h = C.high[o.i];
    const kind: EventKind = l > h && l > 0.3 ? 'KICK' : h > 0.45 && l < 0.3 ? 'HAT' : 'SNARE';
    let end = o.i;
    const pk = C.full[o.i];
    while (end < n - 1 && end - o.i < FPS * 0.6 && C.full[end] > pk * 0.3) end++;
    const durE = Math.max(0.12, (end - o.i) / FPS);
    const curve: [number, number][] = [];
    for (let k = 0; k <= 7; k++) {
      const idx = Math.min(n - 1, o.i + Math.round((k / 7) * durE * FPS));
      curve.push([k / 7, Math.min(1, C.full[idx] / (pk || 1))]);
    }
    evs[kind].push({ t: o.t, dur: durE, intensity: Math.min(1, o.f * 1.2 + 0.1), curve });
  }
  return evs;
}

/** Bar-energy segmentation + INTRO/BUILD/DROP/BREAKDOWN/OUTRO/CHORUS/VERSE naming. */
/**
 * Sections from bar energy. The change threshold adapts to the song's own
 * dynamic range (loud, compressed masters move far less than 0.16), and a long
 * song that still reads as one block is split at its strongest changes so the
 * structure is at least usable. A truly flat curve stays one section.
 */
/**
 * Sections from bar energy. The change threshold adapts to the song's own
 * dynamic range (loud, compressed masters move far less than 0.16), and a long
 * song that still reads as one block is split at its strongest changes so the
 * structure is at least usable. A truly flat curve stays one section.
 */
export function buildSections(energy: Float32Array, n: number, dur: number, bd: number): Section[] {
  const barDur = bd * 4;
  const nb = Math.max(1, Math.floor(dur / barDur));
  const be: number[] = [];
  for (let b = 0; b < nb; b++) {
    let s = 0;
    let c = 0;
    for (let i = Math.round(b * barDur * FPS); i < Math.min(n, Math.round((b + 1) * barDur * FPS)); i++) { s += energy[i]; c++; }
    be.push(s / (c || 1));
  }
  const sorted = [...be].sort((a, b) => a - b);
  const pct = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))];
  const spread = pct(0.9) - pct(0.1);
  const thr = Math.max(0.05, Math.min(0.16, spread * 0.35));
  const MIN_BARS = 3;
  const change = (b: number) => Math.abs((be[b] + be[Math.min(nb - 1, b + 1)]) / 2 - (be[b - 2] + be[b - 1]) / 2);
  let bounds = [0];
  for (let b = 2; b < nb - 1; b++) {
    if (change(b) > thr && b - bounds[bounds.length - 1] >= MIN_BARS) bounds.push(b);
  }
  if (bounds.length < 2 && nb >= 16 && spread >= 0.02) {
    const want = Math.max(2, Math.min(6, Math.round(nb / 16)));
    const cands: [number, number][] = [];
    for (let b = 2; b < nb - 1; b++) cands.push([change(b), b]);
    cands.sort((x, y) => y[0] - x[0]);
    const picked: number[] = [];
    for (const [, b] of cands) {
      if (picked.length >= want) break;
      if (b >= 8 && nb - b >= 8 && picked.every((q) => Math.abs(q - b) >= 8)) picked.push(b);
    }
    bounds = [0, ...picked.sort((a, b) => a - b)];
  }
  bounds.push(nb);
  const secs: Section[] = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    let s = 0;
    for (let b = bounds[i]; b < bounds[i + 1]; b++) s += be[b];
    secs.push({ start: bounds[i] * barDur, end: Math.min(dur, bounds[i + 1] * barDur), e: s / (bounds[i + 1] - bounds[i]), name: '', color: '' });
  }
  secs[secs.length - 1].end = dur;
  const maxE = Math.max(...secs.map((s) => s.e));
  const maxI = secs.findIndex((s) => s.e === maxE);
  let vN = 0;
  let cN = 0;
  secs.forEach((s, i) => {
    if (i === 0 && s.e < maxE * 0.75) s.name = 'INTRO';
    else if (i === maxI) s.name = 'DROP';
    else if (i === maxI - 1 && s.e < maxE * 0.9) s.name = 'BUILD';
    else if (i > maxI && s.e < maxE * 0.45) s.name = i === secs.length - 1 ? 'OUTRO' : 'BREAKDOWN';
    else if (i === secs.length - 1) s.name = 'OUTRO';
    else s.name = s.e > maxE * 0.7 ? 'CHORUS' + (++cN > 1 ? ' ' + cN : '') : 'VERSE' + (++vN > 1 ? ' ' + vN : '');
    s.color = SECCOLORS[i % SECCOLORS.length];
  });
  return secs;
}

export function transcribeBass(pd: Float32Array, sr: number, beats: number[], C: Pick<Record<CurveKey, Float32Array>, 'bass' | 'low'>, n: number, bd: number): BassNote[] {
  const bassNotes: BassNote[] = [];
  for (const t of beats) {
    const fi = Math.min(n - 1, Math.round(t * FPS));
    if (C.bass[fi] < 0.22 && C.low[fi] < 0.22) continue;
    const st = Math.floor(t * sr);
    const W = Math.min(4096, pd.length - st - 1);
    if (W < 2048) continue;
    let bl = 0;
    let bs2 = -1;
    for (let lag = 100; lag < 1200; lag += 3) {
      let s = 0;
      for (let j = 0; j < W - lag; j += 6) s += pd[st + j] * pd[st + j + lag];
      if (s > bs2) { bs2 = s; bl = lag; }
    }
    let e0 = 0;
    for (let j = 0; j < W; j += 6) e0 += pd[st + j] * pd[st + j];
    if (e0 <= 0 || bs2 / e0 < 0.25) continue;
    const midi = Math.round(69 + 12 * Math.log2(sr / bl / 440));
    if (midi < 24 || midi > 52) continue;
    const last = bassNotes[bassNotes.length - 1];
    if (last && last.midi === midi && t - (last.t + last.dur) < bd * 0.6) last.dur = t + bd * 0.9 - last.t;
    else bassNotes.push({ midi, t, dur: bd * 0.9, vel: Math.round(60 + C.bass[fi] * 67), conf: Math.min(0.99, 0.4 + bs2 / e0) });
  }
  return bassNotes;
}

const BAND_DEFS: Record<'low' | 'bass' | 'mid' | 'high' | 'pitch', [BiquadFilterType, number, number]> = {
  low: ['lowpass', 100, 0.9], bass: ['bandpass', 200, 1.1], mid: ['bandpass', 1200, 0.8], high: ['highpass', 4000, 0.8], pitch: ['lowpass', 360, 0.9],
};

async function renderBand(buf: AudioBuffer, [type, f, q]: [BiquadFilterType, number, number]): Promise<AudioBuffer> {
  const oc = new OfflineAudioContext(1, buf.length, buf.sampleRate);
  const s = oc.createBufferSource();
  s.buffer = buf;
  const flt = oc.createBiquadFilter();
  flt.type = type;
  flt.frequency.value = f;
  flt.Q.value = q;
  s.connect(flt);
  flt.connect(oc.destination);
  s.start();
  return oc.startRendering();
}

/**
 * Run the full pipeline on a decoded buffer. `step(i)` is awaited before each
 * of the seven stages so the caller can update the analyzing overlay.
 */
export async function analyzeBuffer(buf: AudioBuffer, step: (i: number) => Promise<void>): Promise<Analysis> {
  await step(0);
  const dur = buf.duration;
  const sr = buf.sampleRate;
  await step(1);
  const renders: Record<string, AudioBuffer> = { full: buf };
  for (const k of Object.keys(BAND_DEFS) as (keyof typeof BAND_DEFS)[]) renders[k] = await renderBand(buf, BAND_DEFS[k]);
  await step(2);
  const n = Math.ceil(dur * FPS);
  const win = Math.floor(sr / FPS);
  const C = {} as Record<CurveKey, Float32Array>;
  for (const k of Object.keys(renders)) C[k as CurveKey] = rmsCurve(renders[k].getChannelData(0), n, win);
  const pitchData = renders.pitch.getChannelData(0);
  C.energy = C.full;
  const bright = new Float32Array(n);
  for (let i = 0; i < n; i++) bright[i] = C.high[i] / (C.full[i] + 0.06);
  const bm = maxOf(bright) || 1;
  for (let i = 0; i < n; i++) bright[i] = sm(bright, i, 3) / bm;
  C.brightness = bright;
  const vr = new Float32Array(n);
  const voc = new Float32Array(n);
  for (let i = 0; i < n; i++) vr[i] = Math.max(0, C.mid[i] - 0.3 * C.low[i] - 0.2 * C.high[i]);
  let vmx = 0.001;
  for (let i = 0; i < n; i++) { voc[i] = sm(vr, i, 4); if (voc[i] > vmx) vmx = voc[i]; }
  for (let i = 0; i < n; i++) voc[i] /= vmx;
  C.vocal = voc;
  const wpk = peaks(buf.getChannelData(0));
  await step(3);
  const flux = spectralFlux(C.full, C.high, n);
  const onsets = detectOnsets(flux, n);
  C.density = densityCurve(onsets, n);
  await step(4);
  const bpm = estimateTempo(flux, n);
  const bd = 60 / bpm;
  const { beats, downbeats } = beatGrid(flux, C.low, n, dur, bd);
  const events = classifyEvents(onsets, C, n);
  const allEvents = [
    ...events.KICK.map((e) => ({ ...e, kind: 'KICK' as const })),
    ...events.SNARE.map((e) => ({ ...e, kind: 'SNARE' as const })),
    ...events.HAT.map((e) => ({ ...e, kind: 'HAT' as const })),
  ].sort((a, b) => a.t - b.t);
  await step(5);
  const sections = buildSections(C.energy, n, dur, bd);
  await step(6);
  const bassNotes = transcribeBass(pitchData, sr, beats, C, n, bd);
  const totalBeats = Math.max(8, Math.floor(dur / bd));
  return { dur, sr, C, pitchData, wpk, flux, bpm, beatDur: bd, beats, downbeats, events, allEvents, sections, bassNotes, totalBeats };
}
