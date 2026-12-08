/**
 * STEMS — MASTER and DRUMS / BASS / VOCALS / OTHER + INSTRUMENTAL as waveform rows [0.59.0; cards before]. Without real
 * stems the strips are derived from the analysis (prototype stemDefs) and
 * ▶ LISTEN previews through the biquad filter chains. Once a native Demucs
 * job has produced real stems (engine/jobs.ts) the cards carry the stems'
 * own 30 fps curves and ▶ LISTEN plays the actual separated audio.
 */
import { create } from 'zustand';
import { E, songDataFor, type SongData, type RealStems } from './state';
import type { Analysis, AnEvent, BassNote } from './analysis';
import { FPS } from './analysis';
import { setBufferChangedHook, setPlaybackChain, setSoloBuffer, useTransport, pause, play, decodeAudio } from './clock';
import { cv, plotCurve } from './draw';
import { markDirty } from './tick';
import { log } from '@/log/log';

export interface StemSub { name: string; key: string; events?: AnEvent[]; notes?: BassNote[]; curve?: Float32Array }
export interface StemDef { name: string; color: string; note: string; subs: StemSub[]; real?: boolean }

export const STEM_NAMES = ['DRUMS', 'BASS', 'VOCALS', 'OTHER', 'INSTRUMENTAL'] as const;
const STEM_KEY: Record<string, string> = { DRUMS: 'drums', BASS: 'bass', VOCALS: 'vocals', OTHER: 'other', INSTRUMENTAL: 'instrumental' };

let cacheFor: Analysis | null = null;
let cacheStems: RealStems | null | undefined;
let cache: StemDef[] = [];

/** 30 fps energy / low (< ~200 Hz) / high (> ~2 kHz) envelopes of one stem, each normalised to its peak. */
export function stemCurves(ch: Float32Array, sr: number): { energy: Float32Array; low: Float32Array; high: Float32Array } {
  const n = Math.max(1, Math.ceil((ch.length / sr) * FPS));
  const win = Math.max(1, Math.round(sr / FPS));
  const energy = new Float32Array(n);
  const low = new Float32Array(n);
  const high = new Float32Array(n);
  const aLo = Math.exp((-2 * Math.PI * 200) / sr);
  const aHi = Math.exp((-2 * Math.PI * 2000) / sr);
  let yLo = 0;
  let yHi = 0;
  for (let i = 0; i < n; i++) {
    let se = 0;
    let sl = 0;
    let sh = 0;
    let c = 0;
    const st = i * win;
    const en = Math.min(ch.length, st + win);
    for (let j = st; j < en; j++) {
      const x = ch[j];
      yLo = aLo * yLo + (1 - aLo) * x;
      yHi = aHi * yHi + (1 - aHi) * x;
      const hp = x - yHi;
      se += x * x; sl += yLo * yLo; sh += hp * hp; c++;
    }
    energy[i] = Math.sqrt(se / (c || 1));
    low[i] = Math.sqrt(sl / (c || 1));
    high[i] = Math.sqrt(sh / (c || 1));
  }
  for (const arr of [energy, low, high]) { let mx = 0; for (let i = 0; i < n; i++) if (arr[i] > mx) mx = arr[i]; if (mx > 0) for (let i = 0; i < n; i++) arr[i] /= mx; }
  return { energy, low, high };
}

function realDefs(A: Analysis, rs: RealStems): StemDef[] {
  const C = A.C;
  const cur = (k: string) => rs.curves[k];
  const sub = (name: string, key: string, curve?: Float32Array): StemSub => ({ name, key, curve });
  const has = (k: string) => !!rs.files[k];
  const note = (k: string) => (has(k) ? `separated · ${rs.model}` : 'derived');
  const d = cur('drums');
  const b = cur('bass');
  const v = cur('vocals');
  const o = cur('other');
  const ins = cur('instrumental');
  const defs: StemDef[] = [
    { name: 'DRUMS', color: '#ff5c33', note: note('drums'), real: has('drums'), subs: [{ name: 'Kick', key: 'st_dk', events: A.events.KICK }, { name: 'Snare', key: 'st_ds', events: A.events.SNARE }, { name: 'Hats', key: 'st_dh', events: A.events.HAT }, sub('Density', 'st_dd', d ? d.energy : C.density)] },
    { name: 'BASS', color: '#ff8a3d', note: note('bass'), real: has('bass'), subs: [{ name: 'Notes', key: 'st_bn', notes: A.bassNotes }, sub('Sub Energy', 'st_be', b ? b.low : C.low), sub('Envelope', 'st_bv', b ? b.energy : C.bass)] },
    { name: 'VOCALS', color: '#b48cff', note: note('vocals'), real: has('vocals'), subs: [sub('Activity', 'st_va', v ? v.energy : C.mid), sub('Energy', 'st_ve', v ? v.energy : C.energy), sub('Brightness', 'st_vb', v ? v.high : C.brightness)] },
    { name: 'OTHER', color: '#6ee7b7', note: note('other'), real: has('other'), subs: [sub('Energy', 'st_oe', o ? o.energy : C.energy), sub('Mid', 'st_om', o ? o.low : C.mid), sub('High', 'st_oh', o ? o.high : C.high)] },
  ];
  let instr = ins?.energy;
  if (!instr) {
    const n = C.energy.length;
    instr = new Float32Array(n);
    for (let i = 0; i < n; i++) instr[i] = Math.max(0, Math.min(1, C.energy[i] - C.mid[i] * 0.45));
  }
  defs.push({ name: 'INSTRUMENTAL', color: '#ffc94d', note: has('instrumental') ? `separated · ${rs.model}` : 'sum_non_vocal_stems_peak_safe', real: has('instrumental'), subs: [sub('Energy', 'st_ien', instr), sub('Low', 'st_ilo', ins ? ins.low : C.low), sub('High', 'st_ihi', ins ? ins.high : C.high)] });
  return defs;
}

/** The five stem cards for an analysis (cached per analysis + real-stem set). */
export function stemDefs(A: Analysis | null = E.A): StemDef[] {
  if (!A) return [];
  const rs = E.songId ? songDataFor(E.songId).stems : undefined;
  if (cacheFor === A && cacheStems === rs) return cache;
  const C = A.C;
  let defs: StemDef[];
  if (rs) defs = realDefs(A, rs);
  else {
    defs = [
      { name: 'DRUMS', color: '#ff5c33', note: 'separated', subs: [{ name: 'Kick', key: 'st_dk', events: A.events.KICK }, { name: 'Snare', key: 'st_ds', events: A.events.SNARE }, { name: 'Hats', key: 'st_dh', events: A.events.HAT }, { name: 'Density', key: 'st_dd', curve: C.density }] },
      { name: 'BASS', color: '#ff8a3d', note: 'separated', subs: [{ name: 'Notes', key: 'st_bn', notes: A.bassNotes }, { name: 'Sub Energy', key: 'st_be', curve: C.low }, { name: 'Envelope', key: 'st_bv', curve: C.bass }] },
      { name: 'VOCALS', color: '#b48cff', note: 'derived', subs: [{ name: 'Activity', key: 'st_va', curve: C.mid }, { name: 'Energy', key: 'st_ve', curve: C.energy }, { name: 'Brightness', key: 'st_vb', curve: C.brightness }] },
      { name: 'OTHER', color: '#6ee7b7', note: 'derived', subs: [{ name: 'Energy', key: 'st_oe', curve: C.energy }, { name: 'Mid', key: 'st_om', curve: C.mid }, { name: 'High', key: 'st_oh', curve: C.high }] },
    ];
    const n = C.energy.length;
    const instr = new Float32Array(n);
    for (let i = 0; i < n; i++) instr[i] = Math.max(0, Math.min(1, C.energy[i] - C.mid[i] * 0.45));
    defs.push({ name: 'INSTRUMENTAL', color: '#ffc94d', note: 'sum_non_vocal_stems_peak_safe', subs: [{ name: 'Energy', key: 'st_ien', curve: instr }, { name: 'Low', key: 'st_ilo', curve: C.low }, { name: 'High', key: 'st_ihi', curve: C.high }] });
  }
  cacheFor = A;
  cacheStems = rs;
  cache = defs;
  return defs;
}

/** what a stem job is doing, for the STEMS panel's CREATE STEMS button [0.59.0] (the LOG has every line) */
export interface StemJob { songId: string; pct: number; message: string }

interface StemState {
  /**
   * What is heard instead of the full mix, as a label — one stem's name ('DRUMS'), several ('DRUMS + BASS'), the mix
   * without some ('all but VOCALS') — or null for the full mix. SHOW CHECK reads it: a show must not go out on a part.
   */
  solo: string | null;
  /** the stems soloed (S) and muted (M), by name; never the same stem in both [0.59.0] */
  solos: string[];
  mutes: string[];
  job: StemJob | null;
  rev: number;
}
export const useStems = create<StemState>(() => ({ solo: null, solos: [], mutes: [], job: null, rev: 0 }));

export function bumpStems(): void {
  cacheFor = null;
  useStems.setState((s) => ({ rev: s.rev + 1 }));
  markDirty();
}

/** jobs.ts: a separation's progress (null = none running) */
export function setStemJob(job: StemJob | null): void {
  const cur = useStems.getState().job;
  if (cur === job || (cur && job && cur.songId === job.songId && cur.pct === job.pct && cur.message === job.message)) return;
  useStems.setState((s) => ({ job, rev: s.rev + 1 }));
}

export function stemSolo(): string | null {
  return useStems.getState().solo;
}

/** Real stems of the active song, if any. */
export function activeRealStems(): RealStems | null {
  return (E.songId && songDataFor(E.songId).stems) || null;
}

/** The stems that add up to the mix. INSTRUMENTAL is their sum without VOCALS — a view of them, never added to them. */
export const BASE_STEMS = ['DRUMS', 'BASS', 'VOCALS', 'OTHER'] as const;
const isBase = (n: string) => (BASE_STEMS as readonly string[]).includes(n);

/**
 * The stems heard for a set of solos and mutes [0.59.0]: null = the full mix (nothing soloed or muted). A solo on
 * INSTRUMENTAL is that stem alone; any other solos are heard together; with no solo, every stem but the muted ones.
 */
export function audibleStems(solos: readonly string[], mutes: readonly string[]): string[] | null {
  if (solos.includes('INSTRUMENTAL')) return ['INSTRUMENTAL'];
  if (solos.length) return solos.length === 1 ? [solos[0]] : BASE_STEMS.filter((n) => solos.includes(n));
  if (mutes.length) return BASE_STEMS.filter((n) => !mutes.includes(n));
  return null;
}

/** what is heard instead of the full mix, in words: 'DRUMS', 'DRUMS + BASS', 'all but VOCALS', 'nothing' (null = the full mix) */
export function stemMixLabel(solos: readonly string[], mutes: readonly string[]): string | null {
  const aud = audibleStems(solos, mutes);
  if (!aud) return null;
  if (solos.length) return aud.join(' + ');
  return aud.length ? `all but ${mutes.filter(isBase).join(', ')}` : 'nothing';
}

/** the solos as the mix reads them: a `solo` set alone (an older caller, a test) counts as that one stem soloed */
function solosOf(st: Pick<StemState, 'solo' | 'solos' | 'mutes'>): string[] {
  return st.solos.length || st.mutes.length || !st.solo ? st.solos : [st.solo];
}

/** the one stem a filtered preview stands for: exactly one solo, nothing muted */
function previewStem(): string | null {
  const st = useStems.getState();
  const solos = solosOf(st);
  return !st.mutes.length && solos.length === 1 && (STEM_NAMES as readonly string[]).includes(solos[0]) ? solos[0] : null;
}

/** Filter chain for the soloed stem (prototype stemChain); pass-through when real stems play or nothing is soloed. */
export function stemChain(src: AudioNode, ac: AudioContext): AudioNode {
  const s = previewStem();
  if (!s) return src;
  const rs = activeRealStems();
  if (rs && rs.buffers[STEM_KEY[s]]) return src;
  const mk = (type: BiquadFilterType, f: number, q?: number, gain?: number) => {
    const b = ac.createBiquadFilter();
    b.type = type;
    b.frequency.value = f;
    b.Q.value = q || 1;
    if (gain != null) b.gain.value = gain;
    return b;
  };
  const chains: Record<string, BiquadFilterNode[]> = {
    DRUMS: [mk('highpass', 140, 0.7), mk('peaking', 4200, 0.9, 7), mk('notch', 900, 1.2)],
    BASS: [mk('lowpass', 190, 0.9), mk('lowpass', 240, 0.7)],
    VOCALS: [mk('bandpass', 1400, 0.7), mk('peaking', 2800, 1, 4)],
    OTHER: [mk('highpass', 600, 0.7), mk('bandpass', 2600, 0.5)],
    INSTRUMENTAL: [mk('notch', 1400, 0.9), mk('notch', 2200, 1.5)],
  };
  const chain = chains[s] || [];
  const g = ac.createGain();
  g.gain.value = ({ BASS: 1.6, VOCALS: 1.8, OTHER: 1.4, DRUMS: 1.2 } as Record<string, number>)[s] || 1;
  let n: AudioNode = src;
  for (const f of chain) { n.connect(f); n = f; }
  n.connect(g);
  return g;
}

let installed = false;
function ensureChain() {
  if (installed) return;
  installed = true;
  setPlaybackChain(stemChain);
  setBufferChangedHook(songBufferChanged);
}

/**
 * Another song's buffer was installed (clock.ts dropped the solo buffer with it): what was heard of the last song is
 * nothing this one has, so S and M go off — the label never says a part plays while the room hears the mix.
 */
function songBufferChanged(): void {
  const st = useStems.getState();
  mixCache = null;
  if (!st.solo && !st.solos.length && !st.mutes.length) return;
  log('info', 'stems', `listening: full mix (${st.solo ?? 'a part'} ended with its song)`);
  useStems.setState((s) => ({ solo: null, solos: [], mutes: [], rev: s.rev + 1 }));
  markDirty();
}

/** the least of an AudioBuffer the mix and the waveform need (tests hand in plain objects) */
export interface BufLike { numberOfChannels: number; length: number; sampleRate: number; getChannelData(c: number): Float32Array }

/**
 * Stems added up sample by sample into one buffer [0.59.0] — the stems of one separation share their length, rate and
 * channels; a shorter or narrower one adds what it has. None = silence of `shape`'s size.
 */
export function mixBuffers<B extends BufLike>(bufs: readonly B[], shape: BufLike, make: (channels: number, length: number, sampleRate: number) => B): B {
  const all: readonly BufLike[] = bufs.length ? bufs : [shape];
  const out = make(Math.max(...all.map((b) => b.numberOfChannels)), Math.max(...all.map((b) => b.length)), all[0].sampleRate);
  for (let c = 0; c < out.numberOfChannels; c++) {
    const o = out.getChannelData(c);
    for (const b of bufs) {
      const d = b.getChannelData(Math.min(c, b.numberOfChannels - 1));
      const n = Math.min(o.length, d.length);
      for (let i = 0; i < n; i++) o[i] += d[i];
    }
  }
  return out;
}

/** the last mix made: one extra buffer at most (a four-minute stereo song is 85 MB as floats) */
let mixCache: { rs: RealStems; key: string; buf: AudioBuffer } | null = null;
function mixedBuffer(rs: RealStems, names: string[], bufs: AudioBuffer[], shape: AudioBuffer): AudioBuffer {
  const key = names.join('+');
  if (mixCache && mixCache.rs === rs && mixCache.key === key) return mixCache.buf;
  const buf = mixBuffers(bufs, shape, (channels, length, sampleRate) => new AudioBuffer({ numberOfChannels: channels, length, sampleRate }));
  mixCache = { rs, key, buf };
  return buf;
}

/** Set what is heard: the solos and mutes, the buffer that plays them, the LOG line. Keeps the position. */
function applyStemMix(solos: string[], mutes: string[]): void {
  ensureChain();
  const was = useTransport.getState().playing;
  if (was) pause();
  const label = stemMixLabel(solos, mutes);
  useStems.setState((st) => ({ solos, mutes, solo: label, rev: st.rev + 1 }));
  const rs = activeRealStems();
  const aud = audibleStems(solos, mutes);
  let buf: AudioBuffer | null = null;
  let how = '';
  if (aud) {
    const bufs = rs ? aud.map((n) => rs.buffers[STEM_KEY[n]]).filter((b): b is AudioBuffer => !!b) : [];
    const any = rs ? Object.values(rs.buffers)[0] : undefined;
    if (rs && any && bufs.length === aud.length) { buf = aud.length === 1 ? bufs[0] : mixedBuffer(rs, aud, bufs, any); how = aud.length === 1 ? 'separated stem' : 'separated stems'; }
    else how = 'filtered preview';
  } else mixCache = null;
  setSoloBuffer(buf);
  log('info', 'stems', label ? `listening: ${label} (${how})` : 'listening: full mix');
  if (was) play();
  markDirty();
}

/** true when the song has this stem's separated audio: it can be soloed with others, and muted */
export function stemIsReal(name: string): boolean {
  return !!activeRealStems()?.buffers[STEM_KEY[name]];
}

/**
 * S on a stem [0.59.0; ▶ LISTEN before]. With separated stems, solos add up — DRUMS + BASS — and a soloed stem is never
 * muted; INSTRUMENTAL is heard alone. Without them one stem at a time, as a filtered approximation of the mix.
 */
export function toggleStemSolo(name: string): void {
  const st = useStems.getState();
  const now = solosOf(st);
  if (!stemIsReal(name) || name === 'INSTRUMENTAL') {
    applyStemMix(now.length === 1 && now[0] === name ? [] : [name], []);
    return;
  }
  const cur = now.filter((n) => n !== 'INSTRUMENTAL' && stemIsReal(n));
  applyStemMix(cur.includes(name) ? cur.filter((n) => n !== name) : [...cur, name], st.mutes.filter((n) => n !== name && stemIsReal(n)));
}

/** M on a stem [0.59.0]: the mix without it. Separated stems only — a filter cannot take a stem out. */
export function toggleStemMute(name: string): void {
  const st = useStems.getState();
  if (!stemIsReal(name) || !isBase(name)) { log('warn', 'stems', `${name} cannot be muted · it needs this song's separated stems (CREATE STEMS)`); return; }
  const mutes = st.mutes.filter(stemIsReal);
  applyStemMix(solosOf(st).filter((n) => n !== name && n !== 'INSTRUMENTAL' && stemIsReal(n)), mutes.includes(name) ? mutes.filter((n) => n !== name) : [...mutes, name]);
}

/** Back to the full mix: every S and M off. */
export function clearStemMix(): void {
  const st = useStems.getState();
  if (!st.solo && !st.solos.length && !st.mutes.length) return;
  applyStemMix([], []);
}

export function stemSoloNote(): string {
  const st = useStems.getState();
  const rs = activeRealStems();
  if (st.solo) {
    const aud = audibleStems(solosOf(st), st.mutes) ?? [];
    const sep = !!rs && aud.every((n) => !!rs.buffers[STEM_KEY[n]]);
    return sep ? `playing: ${st.solo} · separated` : `preview: ${st.solo} · filtered approximation`;
  }
  if (rs) { const n = Object.keys(rs.files).length; return `${n} separated stems · ${rs.model}`; }
  return 'full mix';
}

// ---------- the STEMS panel's waveform rows [0.59.0] ----------

const peakCache = new WeakMap<object, Float32Array>();
/** |peak| of a buffer's first channel in `n` columns, as it is (not normalised: the rows share one scale) */
export function bufferPeaks(buf: BufLike, n = 2000): Float32Array {
  const hit = peakCache.get(buf);
  if (hit && hit.length === n) return hit;
  const d = buf.getChannelData(0);
  const out = new Float32Array(n);
  const ws = Math.max(1, Math.floor(d.length / n));
  const step = Math.max(1, Math.floor(ws / 256));
  for (let i = 0; i < n; i++) {
    let m = 0;
    const end = Math.min(d.length, i * ws + ws);
    for (let j = i * ws; j < end; j += step) { const v = Math.abs(d[j]); if (v > m) m = v; }
    out[i] = m;
  }
  peakCache.set(buf, out);
  return out;
}

export interface StemRegion { start: number; end: number }
/**
 * Where a stem plays [0.59.0]: the stretches its energy curve (one value a frame, 0–1 of its own peak) stays up. It
 * comes IN when the curve reaches `on` and goes OUT when it falls under `off`; stretches closer than `minGap` seconds
 * are one (a breath between two lines is not an OUT), and one shorter than `minLen` seconds is left out (a stray hit).
 */
export function stemRegions(energy: ArrayLike<number>, fps: number, o: { on?: number; off?: number; minGap?: number; minLen?: number } = {}): StemRegion[] {
  const on = o.on ?? 0.12, off = o.off ?? 0.06, minGap = o.minGap ?? 4, minLen = o.minLen ?? 1;
  const raw: StemRegion[] = [];
  let start = -1;
  for (let i = 0; i < energy.length; i++) {
    const v = energy[i];
    if (start < 0 && v >= on) start = i;
    else if (start >= 0 && v < off) { raw.push({ start: start / fps, end: i / fps }); start = -1; }
  }
  if (start >= 0) raw.push({ start: start / fps, end: energy.length / fps });
  const merged: StemRegion[] = [];
  for (const r of raw) {
    const last = merged[merged.length - 1];
    if (last && r.start - last.end < minGap) last.end = r.end; else merged.push({ ...r });
  }
  return merged.filter((r) => r.end - r.start >= minLen);
}

const regionCache = new WeakMap<object, { key: string; regions: StemRegion[] }>();
/** the IN / OUT stretches of one of the active song's separated stems ('DRUMS' …); [] without separated stems */
export function stemRegionsFor(name: string, A: Analysis | null = E.A): StemRegion[] {
  const rs = activeRealStems();
  const cur = rs?.curves[STEM_KEY[name]];
  if (!A || !cur) return [];
  // two bars may pass between a stem's phrases before it counts as out, and a stretch under two beats is a stray hit
  const beat = A.beatDur > 0 ? A.beatDur : 0.5;
  const minGap = Math.max(2, Math.min(8, beat * 8)), minLen = Math.max(0.5, Math.min(2, beat * 2));
  const key = `${minGap}|${minLen}`;
  const hit = regionCache.get(cur);
  if (hit && hit.key === key) return hit.regions;
  const regions = stemRegions(cur.energy, FPS, { minGap, minLen }).map((r) => ({ start: r.start, end: Math.min(A.dur, r.end) }));
  regionCache.set(cur, { key, regions });
  return regions;
}

/** one row of the STEMS panel: MASTER, then each stem */
export interface StemRow { name: string; color: string; note: string; real: boolean; peaks: ArrayLike<number>; scale: number; regions: StemRegion[] }

/** The panel's rows for the active song: the mix's waveform, then each stem's — its separated audio, or its derived curve. */
export function stemRows(A: Analysis | null = E.A): StemRow[] {
  if (!A) return [];
  const rs = activeRealStems();
  const defs = stemDefs(A);
  const real = (n: string) => rs?.buffers[STEM_KEY[n]];
  // one scale for every separated stem: the loudest column of any of them
  let top = 0;
  for (const d of defs) { const b = real(d.name); if (b) { const p = bufferPeaks(b); for (let i = 0; i < p.length; i++) if (p[i] > top) top = p[i]; } }
  const rows: StemRow[] = [{ name: 'MASTER', color: '#8fb4ff', note: 'the full mix', real: true, peaks: A.wpk, scale: 1, regions: [] }];
  for (const d of defs) {
    const b = real(d.name);
    rows.push(b
      ? { name: d.name, color: d.color, note: d.note, real: true, peaks: bufferPeaks(b), scale: top || 1, regions: stemRegionsFor(d.name, A) }
      : { name: d.name, color: d.color, note: rs ? 'no audio for this stem' : 'derived from the analysis', real: false, peaks: d.subs[d.subs.length - 1].curve ?? d.subs.find((s) => s.curve)?.curve ?? new Float32Array(1), scale: 1, regions: [] });
  }
  return rows;
}

/**
 * Draw the rows' waveforms (a mirrored envelope, the song across the canvas), each stem's IN / OUT stretches as a band
 * with a line at each end, and a dimmed row for a stem that is not heard. `canvasFor` resolves a row name to its canvas.
 */
export function drawStemRows(canvasFor: (name: string) => HTMLCanvasElement | null, height = 44): void {
  const A = E.A;
  if (!A) return;
  const st = useStems.getState();
  const aud = audibleStems(solosOf(st), st.mutes);
  for (const row of stemRows(A)) {
    const g = cv(canvasFor(row.name), height);
    if (!g) continue;
    const { x, w, h } = g;
    const heard = row.name === 'MASTER' ? !aud : !aud || aud.includes(row.name) || (aud.includes('INSTRUMENTAL') && row.name !== 'VOCALS');
    const dim = heard ? 1 : 0.28;
    const mid = h / 2;
    x.fillStyle = row.color;
    for (const r of row.regions) {
      const x0 = (r.start / A.dur) * w, x1 = (r.end / A.dur) * w;
      x.globalAlpha = dim * 0.1;
      x.fillRect(x0, 0, Math.max(1, x1 - x0), h);
      x.globalAlpha = dim * 0.9;
      x.fillRect(x0, 0, 1, h);
      if (r.end < A.dur - 0.25) x.fillRect(x1, 0, 1, h);
    }
    x.globalAlpha = dim;
    const n = row.peaks.length;
    const at = (px: number) => Math.min(1, (row.peaks[Math.min(n - 1, Math.round((px / w) * (n - 1)))] || 0) / row.scale);
    x.beginPath();
    for (let px = 0; px <= w; px++) { const y = mid - Math.max(0.5, at(px) * (mid - 2)); if (px === 0) x.moveTo(px, y); else x.lineTo(px, y); }
    for (let px = Math.floor(w); px >= 0; px--) x.lineTo(px, mid + Math.max(0.5, at(px) * (mid - 2)));
    x.closePath();
    x.fill();
    x.globalAlpha = 1;
  }
}

/**
 * Attach real stems to a song: decode each file (native-stem URL right after
 * the job, or a loader for restored projects), compute its curves, refresh.
 */
export async function attachRealStems(songId: string, meta: Omit<RealStems, 'buffers' | 'curves'>, loadFile: (stem: string, file: { path: string; url?: string }) => Promise<ArrayBuffer | null>): Promise<number> {
  const d = songDataFor(songId);
  const rs: RealStems = { ...meta, buffers: {}, curves: {} };
  d.stems = rs;
  let n = 0;
  for (const [stem, file] of Object.entries(meta.files)) {
    try {
      const bytes = await loadFile(stem, file);
      if (!bytes) continue;
      const buf = await decodeAudio(bytes);
      rs.buffers[stem] = buf;
      rs.curves[stem] = stemCurves(buf.getChannelData(0), buf.sampleRate);
      n++;
    } catch (e) {
      log('warn', 'stems', `${stem} · ${(e as Error).message}`);
    }
  }
  if (E.songId === songId) bumpStems();
  return n;
}

/** Draw every sub-strip (prototype drawStems). `canvasFor` resolves a sub key to its canvas. */
export function drawStems(canvasFor: (key: string) => HTMLCanvasElement | null): void {
  const A = E.A;
  if (!A) return;
  for (const st of stemDefs(A)) {
    for (const sub of st.subs) {
      const g = cv(canvasFor(sub.key), 30);
      if (!g) continue;
      const { x, w, h } = g;
      if (sub.events) {
        for (const ev of sub.events) {
          const px = (ev.t / A.dur) * w;
          x.fillStyle = st.color;
          x.globalAlpha = 0.4 + ev.intensity * 0.6;
          x.fillRect(px - 1, h - 3 - ev.intensity * (h - 6), 2, ev.intensity * (h - 6) + 2);
        }
        x.globalAlpha = 1;
      } else if (sub.notes) {
        for (const nn of sub.notes) {
          const px = (nn.t / A.dur) * w;
          x.fillStyle = st.color;
          x.fillRect(px, h - 5 - ((nn.midi - 24) / 28) * (h - 10), Math.max(2, (nn.dur / A.dur) * w), 3);
        }
      } else if (sub.curve) plotCurve(x, sub.curve, 0, 0, w, h, st.color);
    }
  }
}

/**
 * Stems separated from the stereo mix while the song now plays one channel
 * (or vice versa) do not match what the song is: Create stems again.
 */
export function stemsStale(song: { channel?: string } | undefined, d: SongData): boolean {
  if (!d.stems?.files || !Object.keys(d.stems.files).length) return false;
  const want = song?.channel === 'left' || song?.channel === 'right' ? song.channel : 'stereo';
  return (d.stems.channel || 'stereo') !== want;
}
