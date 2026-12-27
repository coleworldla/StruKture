/**
 * STEMS — MASTER and DRUMS / BASS / VOCALS / OTHER + INSTRUMENTAL as waveform rows [0.59.0; cards before]. Without real
 * stems the strips are derived from the analysis (prototype stemDefs) and
 * ▶ LISTEN previews through the biquad filter chains. Once a native Demucs
 * job has produced real stems (engine/jobs.ts) the cards carry the stems'
 * own 30 fps curves and ▶ LISTEN plays the actual separated audio.
 */
import { create } from 'zustand';
import { allSongData, E, songDataFor, type SongData, type RealStems, type StemCurves } from './state';
import type { Analysis, AnEvent, BassNote } from './analysis';
import { FPS } from './analysis';
import { setBufferChangedHook, setPlaybackChain, setSoloBuffer, useTransport, pause, play, decodeAudio } from './clock';
import { cv, drawSongWave, drawWave, plotCurve } from './draw';
import { CORE_GAIN, type WaveData } from './songWaveform';
import { markDirty } from './tick';
import { log } from '@/log/log';

export interface StemSub { name: string; key: string; events?: AnEvent[]; notes?: BassNote[]; curve?: Float32Array }
export interface StemDef { name: string; color: string; note: string; subs: StemSub[]; real?: boolean }

export const STEM_NAMES = ['DRUMS', 'BASS', 'VOCALS', 'OTHER', 'INSTRUMENTAL'] as const;
/**
 * What DeFormer hears inside OTHER, each a stem of its own: rows under OTHER when it is opened. OTHER is all of them added
 * up, so they are never added to it. An instrument the song does not have has no file, and no row.
 */
export const OTHER_PARTS = [
  { name: 'E-GUITAR', key: 'e_guitar', color: '#f472b6' }, { name: 'AC GUITAR', key: 'ac_guitar', color: '#fbbf24' },
  { name: 'PIANO', key: 'piano', color: '#7dd8ff' }, { name: 'KEYS', key: 'keys', color: '#60a5fa' },
  { name: 'STRINGS', key: 'strings', color: '#c4b5fd' }, { name: 'WIND', key: 'wind', color: '#5eead4' },
  { name: 'TUNED PERC', key: 'pitched_perc', color: '#fb923c' }, { name: 'SITAR', key: 'sitar', color: '#d9f99d' },
  { name: 'SFX', key: 'sfx', color: '#94a3b8' },
] as const;
const PART_KEYS: ReadonlySet<string> = new Set(OTHER_PARTS.map((p) => p.key));
const STEM_KEY: Record<string, string> = { DRUMS: 'drums', BASS: 'bass', VOCALS: 'vocals', OTHER: 'other', INSTRUMENTAL: 'instrumental', ...Object.fromEntries(OTHER_PARTS.map((p) => [p.name, p.key])) };
const isPart = (n: string) => OTHER_PARTS.some((p) => p.name === n);

/** the parts of OTHER a song's stems have, by name: DeFormer's; [] for Demucs' */
export function otherParts(rs: Pick<RealStems, 'backend' | 'files'> | null = activeRealStems()): string[] {
  return rs?.backend === 'DeFormer' ? OTHER_PARTS.filter((p) => rs.files[p.key]).map((p) => p.name) : [];
}

/** a separated stem's line under its name: short enough for the row */
const madeBy = (rs: RealStems) => (rs.backend === 'DeFormer' ? `DeFormer · ${rs.model === 'deformer-s' ? 'small' : 'medium'}` : `separated · ${rs.model}`);

/** the stems INSTRUMENTAL is, when the separation made no file of it: Demucs' and DeFormer's never do */
const INSTRUMENTAL_OF = ['drums', 'bass', 'other'] as const;
/** the audio a stem plays, by name: its own file's, or INSTRUMENTAL's three stems to be added up; [] = not loaded */
function stemBuffers(rs: RealStems | null | undefined, name: string): AudioBuffer[] {
  const own = rs?.buffers[STEM_KEY[name]];
  if (own) return [own];
  const of = rs && name === 'INSTRUMENTAL' ? INSTRUMENTAL_OF.map((k) => rs.buffers[k]) : [];
  return of.every(Boolean) ? of : [];
}

let cacheFor: Analysis | null = null;
let cacheStems: RealStems | null | undefined;
let cache: StemDef[] = [];

/** 30 fps energy / low (< ~200 Hz) / mid / high (> ~2 kHz) envelopes of one stem, each normalised to its peak. */
export function stemCurves(ch: Float32Array, sr: number): Required<StemCurves> {
  const n = Math.max(1, Math.ceil((ch.length / sr) * FPS));
  const win = Math.max(1, Math.round(sr / FPS));
  const energy = new Float32Array(n);
  const low = new Float32Array(n);
  const mid = new Float32Array(n);
  const high = new Float32Array(n);
  const aLo = Math.exp((-2 * Math.PI * 200) / sr);
  const aHi = Math.exp((-2 * Math.PI * 2000) / sr);
  let yLo = 0;
  let yHi = 0;
  for (let i = 0; i < n; i++) {
    let se = 0;
    let sl = 0;
    let sm = 0;
    let sh = 0;
    let c = 0;
    const st = i * win;
    const en = Math.min(ch.length, st + win);
    for (let j = st; j < en; j++) {
      const x = ch[j];
      yLo = aLo * yLo + (1 - aLo) * x;
      yHi = aHi * yHi + (1 - aHi) * x;
      const hp = x - yHi;
      const bp = yHi - yLo;
      se += x * x; sl += yLo * yLo; sm += bp * bp; sh += hp * hp; c++;
    }
    energy[i] = Math.sqrt(se / (c || 1));
    low[i] = Math.sqrt(sl / (c || 1));
    mid[i] = Math.sqrt(sm / (c || 1));
    high[i] = Math.sqrt(sh / (c || 1));
  }
  const norm = (arr: Float32Array) => { let mx = 0; for (let i = 0; i < n; i++) if (arr[i] > mx) mx = arr[i]; if (mx > 0) for (let i = 0; i < n; i++) arr[i] /= mx; return mx; };
  return { energy, low, mid, high, peaks: { energy: norm(energy), low: norm(low), mid: norm(mid), high: norm(high) } };
}

function realDefs(A: Analysis, rs: RealStems): StemDef[] {
  const C = A.C;
  const cur = (k: string) => rs.curves[k];
  const sub = (name: string, key: string, curve?: Float32Array): StemSub => ({ name, key, curve });
  const has = (k: string) => !!rs.files[k];
  const note = (k: string) => (has(k) ? madeBy(rs) : 'derived');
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
  const summed = INSTRUMENTAL_OF.every(has);
  defs.push({ name: 'INSTRUMENTAL', color: '#ffc94d', note: has('instrumental') ? madeBy(rs) : summed ? 'DRUMS + BASS + OTHER' : 'derived', real: has('instrumental') || summed, subs: [sub('Energy', 'st_ien', instr), sub('Low', 'st_ilo', ins ? ins.low : C.low), sub('High', 'st_ihi', ins ? ins.high : C.high)] });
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
 * `parts` are the song's parts of OTHER: with one muted, the others are heard in OTHER's place.
 */
export function audibleStems(solos: readonly string[], mutes: readonly string[], parts: readonly string[] = []): string[] | null {
  if (solos.includes('INSTRUMENTAL')) return ['INSTRUMENTAL'];
  if (!solos.length && !mutes.length) return null;
  const out: string[] = BASE_STEMS.filter((n) => (solos.length ? solos.includes(n) : !mutes.includes(n)));
  if (!out.includes('OTHER')) return [...out, ...parts.filter((n) => solos.includes(n))];
  return parts.some((n) => mutes.includes(n)) ? [...out.filter((n) => n !== 'OTHER'), ...parts.filter((n) => !mutes.includes(n))] : out;
}

/** what is heard instead of the full mix, in words: 'DRUMS', 'DRUMS + BASS', 'all but VOCALS', 'nothing' (null = the full mix) */
export function stemMixLabel(solos: readonly string[], mutes: readonly string[], parts: readonly string[] = []): string | null {
  const aud = audibleStems(solos, mutes, parts);
  if (!aud) return null;
  if (solos.length) return aud.join(' + ');
  return aud.length ? `all but ${mutes.filter((n) => isBase(n) || (parts.includes(n) && !mutes.includes('OTHER'))).join(', ')}` : 'nothing';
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
  if (stemIsReal(s)) return src;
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
  const rs = activeRealStems();
  const parts = otherParts(rs);
  const label = stemMixLabel(solos, mutes, parts);
  useStems.setState((st) => ({ solos, mutes, solo: label, rev: st.rev + 1 }));
  const aud = audibleStems(solos, mutes, parts);
  let buf: AudioBuffer | null = null;
  let how = '';
  if (aud) {
    const each = aud.map((n) => stemBuffers(rs, n));
    const bufs = each.flat();
    const any = rs ? Object.values(rs.buffers)[0] : undefined;
    if (rs && any && each.every((b) => b.length)) { buf = bufs.length === 1 ? bufs[0] : mixedBuffer(rs, aud, bufs, any); how = aud.length === 1 ? 'separated stem' : 'separated stems'; }
    else how = 'filtered preview';
  } else mixCache = null;
  setSoloBuffer(buf);
  log('info', 'stems', label ? `listening: ${label} (${how})` : 'listening: full mix');
  if (was) play();
  markDirty();
}

/** true when the song has this stem's separated audio: it can be soloed with others, and muted */
export function stemIsReal(name: string): boolean {
  return stemBuffers(activeRealStems(), name).length > 0;
}

/**
 * S on a stem [0.59.0; ▶ LISTEN before]. With separated stems, solos add up — DRUMS + BASS — and a soloed stem is never
 * muted; INSTRUMENTAL is heard alone. Without them one stem at a time, as a filtered approximation of the mix. OTHER and
 * its parts take each other's place: S on E-GUITAR while OTHER is soloed narrows it to the guitar.
 */
export function toggleStemSolo(name: string): void {
  const st = useStems.getState();
  const now = solosOf(st);
  if (!stemIsReal(name) || name === 'INSTRUMENTAL') {
    applyStemMix(now.length === 1 && now[0] === name ? [] : [name], []);
    return;
  }
  const cur = now.filter((n) => n !== 'INSTRUMENTAL' && stemIsReal(n) && !(isPart(name) ? n === 'OTHER' : name === 'OTHER' && isPart(n)));
  applyStemMix(cur.includes(name) ? cur.filter((n) => n !== name) : [...cur, name], st.mutes.filter((n) => n !== name && stemIsReal(n)));
}

/** M on a stem [0.59.0]: the mix without it. Separated stems only — a filter cannot take a stem out. */
export function toggleStemMute(name: string): void {
  const st = useStems.getState();
  if (isPart(name) && !otherParts().every(stemIsReal)) { log('warn', 'stems', `${name} cannot be muted yet · the parts of OTHER are still loading, or one could not be read`); return; }
  if (!stemIsReal(name) || !(isBase(name) || isPart(name))) { log('warn', 'stems', `${name} cannot be muted · it needs this song's separated stems (CREATE STEMS)`); return; }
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
    const aud = audibleStems(solosOf(st), st.mutes, otherParts(rs)) ?? [];
    const sep = !!rs && aud.every(stemIsReal);
    return sep ? `playing: ${st.solo} · separated` : `preview: ${st.solo} · filtered approximation`;
  }
  if (rs) { const n = Object.keys(rs.files).length; return `${n} separated stems · ${rs.model}`; }
  return 'full mix';
}

// ---------- the STEMS panel's waveform rows [0.59.0] ----------

const peakCache = new WeakMap<object, Float32Array>();
/** |peak| of a buffer's first channel in `n` columns, as it is (not normalised: the rows share one scale) */
export function bufferPeaks(buf: BufLike, n = 2000): Float32Array {
  return columnPeaks([buf], buf, n);
}
/** a stem's waveform: its buffer's, or that of the buffers it is the sum of (kept per loaded set of stems) */
function stemPeaks(rs: RealStems, bufs: AudioBuffer[]): Float32Array {
  return bufs.length === 1 ? bufferPeaks(bufs[0]) : columnPeaks(bufs, rs.buffers, 2000);
}
function columnPeaks(bufs: readonly BufLike[], key: object, n: number): Float32Array {
  const hit = peakCache.get(key);
  if (hit && hit.length === n) return hit;
  const [d, ...more] = bufs.map((b) => b.getChannelData(0));
  const out = new Float32Array(n);
  const ws = Math.max(1, Math.floor(d.length / n));
  const step = Math.max(1, Math.floor(ws / 256));
  for (let i = 0; i < n; i++) {
    let m = 0;
    const end = Math.min(d.length, i * ws + ws);
    for (let j = i * ws; j < end; j += step) { let s = d[j]; for (const o of more) s += o[j] || 0; const v = Math.abs(s); if (v > m) m = v; }
    out[i] = m;
  }
  peakCache.set(key, out);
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

/** one row of the STEMS panel: MASTER, then each stem; `part` = a part of OTHER, shown while OTHER is open */
export interface StemRow { name: string; color: string; note: string; real: boolean; peaks: ArrayLike<number>; scale: number; regions: StemRegion[]; part?: boolean }

/** The panel's rows for the active song: the mix's waveform, then each stem's — its separated audio, or its derived curve. */
export function stemRows(A: Analysis | null = E.A): StemRow[] {
  if (!A) return [];
  const rs = activeRealStems();
  const defs = stemDefs(A);
  const real = (n: string) => { const b = stemBuffers(rs, n); return rs && b.length ? stemPeaks(rs, b) : null; };
  // one scale for every separated stem: the loudest column of any of them
  let top = 0;
  const parts = OTHER_PARTS.filter((p) => otherParts(rs).includes(p.name));
  for (const d of [...defs, ...parts]) { const p = real(d.name); if (p) for (let i = 0; i < p.length; i++) if (p[i] > top) top = p[i]; }
  const rows: StemRow[] = [{ name: 'MASTER', color: '#8fb4ff', note: 'the full mix', real: true, peaks: A.wpk, scale: 1, regions: [] }];
  for (const d of defs) {
    const b = real(d.name);
    rows.push(b
      ? { name: d.name, color: d.color, note: d.note, real: true, peaks: b, scale: top || 1, regions: stemRegionsFor(d.name, A) }
      : { name: d.name, color: d.color, note: rs ? 'no audio for this stem' : 'derived from the analysis', real: false, peaks: d.subs[d.subs.length - 1].curve ?? d.subs.find((s) => s.curve)?.curve ?? new Float32Array(1), scale: 1, regions: [] });
    if (d.name !== 'OTHER' || !rs) continue;
    for (const p of parts) {
      const pb = real(p.name);
      rows.push({ name: p.name, color: p.color, part: true, real: !!pb, peaks: pb ?? new Float32Array(1), scale: pb ? top || 1 : 1, regions: pb ? stemRegionsFor(p.name, A) : [],
        note: pb ? madeBy(rs) : unread.get(rs)?.has(p.key) ? 'no audio, see LOG' : 'loading…' });
    }
  }
  return rows;
}

/**
 * A stem's row as the waveform every panel draws (songWaveform.ts) [0.67.2]: its peaks and loudness on the rows' shared
 * scale, shaded by the lows, mids and highs it holds of the song's — a band is full where the loudest stem in it is, so
 * BASS reads low and the hats high. A row derived from the analysis has no audio: its curve, in the song's own shading.
 */
function rowWave(A: Analysis, row: StemRow, rs: RealStems | null): WaveData {
  const cur = row.real ? rs?.curves[STEM_KEY[row.name]] : undefined;
  const peaks = row.scale === 1 ? row.peaks : Float32Array.from(row.peaks, (v) => v / row.scale);
  if (!rs || !cur?.peaks || !cur.mid) return { dur: A.dur, audio: null, peaks, bands: A.C, level: row.real ? undefined : { curve: row.peaks, gain: 0.6 } };
  const loudest = (k: 'low' | 'mid' | 'high') => Math.max(1e-9, ...Object.values(rs.curves).map((c) => c.peaks?.[k] ?? 0));
  return {
    dur: A.dur, audio: null, peaks,
    level: { curve: cur.energy, gain: (CORE_GAIN * cur.peaks.energy) / row.scale },
    bands: { low: cur.low, mid: cur.mid, high: cur.high, gain: [cur.peaks.low / loudest('low'), cur.peaks.mid / loudest('mid'), cur.peaks.high / loudest('high')] },
  };
}

/**
 * Draw the rows' waveforms, the song across the canvas, each stem's IN / OUT stretches as a band in its colour with a
 * line at each end, and a dimmed row for a stem that is not heard. `canvasFor` resolves a row name to its canvas.
 */
export function drawStemRows(canvasFor: (name: string) => HTMLCanvasElement | null, height = 44): void {
  const A = E.A;
  if (!A) return;
  const st = useStems.getState();
  const rs = activeRealStems();
  const parts = otherParts();
  const aud = audibleStems(solosOf(st), st.mutes, parts);
  for (const row of stemRows(A)) {
    const g = cv(canvasFor(row.name), height);
    if (!g) continue;
    const { x, w, h } = g;
    const heard = row.name === 'MASTER' ? !aud : !aud || aud.includes(row.name) || (aud.includes('INSTRUMENTAL') && row.name !== 'VOCALS')
      || (row.name === 'OTHER' && aud.some((n) => parts.includes(n))) || (!!row.part && aud.includes('OTHER'));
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
    if (row.name === 'MASTER') drawSongWave(x, w, mid, mid - 2, 0, A.dur);
    else drawWave(x, w, mid, mid - 2, 0, A.dur, rowWave(A, row, rs));
    x.globalAlpha = 1;
  }
}

type LoadStem = (stem: string, file: { path: string; url?: string }) => Promise<ArrayBuffer | null>;
/** stems being read, and the files of each that could not be */
const reading = new WeakMap<RealStems, Promise<number>>();
const unread = new WeakMap<RealStems, Set<string>>();
/** resolves when a song's stems are not being read (any more) */
export async function stemsLoading(rs: RealStems): Promise<void> { while (reading.has(rs)) await reading.get(rs); }

/**
 * Attach real stems to a song: decode each file (native-stem URL right after
 * the job, or a loader for restored projects), compute its curves, refresh.
 * The parts of OTHER wait for attachStemParts: decoded, each takes about 85 MB for a four-minute song.
 */
export async function attachRealStems(songId: string, meta: Omit<RealStems, 'buffers' | 'curves'>, loadFile: LoadStem): Promise<number> {
  const rs: RealStems = { ...meta, buffers: {}, curves: {} };
  songDataFor(songId).stems = rs;
  const parts = otherParts(rs).length > 0;
  // a part of OTHER soloed or muted: its audio was the old stems', and the new one's is read when OTHER is open
  const { solos, mutes } = useStems.getState();
  if (E.songId === songId && [...solos, ...mutes].some(isPart)) clearStemMix();
  return readStems(songId, rs, Object.keys(rs.files).filter((stem) => !parts || !PART_KEYS.has(stem)), loadFile);
}

/**
 * The parts of OTHER of the active song's stems, when the panel opens OTHER: those that are not decoded yet. Only one
 * song's parts are kept: those of the others are let go, and read again when their song is back.
 */
export async function attachStemParts(songId: string, loadFile: LoadStem): Promise<number> {
  const rs = songDataFor(songId).stems;
  if (!rs) return 0;
  while (reading.has(rs)) await reading.get(rs);   // (here, not in stemsLoading: of two callers the second waits for the first)
  if (E.songId !== songId) return 0;
  for (const [id, d] of allSongData()) if (id !== songId && d.stems) for (const name of otherParts(d.stems)) delete d.stems.buffers[STEM_KEY[name]];
  const keys = otherParts(rs).map((name) => STEM_KEY[name]).filter((stem) => !rs.buffers[stem] && !unread.get(rs)?.has(stem));
  if (!keys.length) return 0;
  const n = await readStems(songId, rs, keys, loadFile);
  if (E.songId === songId) bumpStems();
  return n;
}

function readStems(songId: string, rs: RealStems, stems: string[], loadFile: LoadStem): Promise<number> {
  const run = decodeStems(songId, rs, stems, loadFile).finally(() => reading.delete(rs));
  reading.set(rs, run);
  return run;
}

async function decodeStems(songId: string, rs: RealStems, stems: string[], loadFile: LoadStem): Promise<number> {
  const buffers = rs.buffers;
  // let go meanwhile (Songs kept decoded), or parts of a song that is no longer loaded: the rest is read when it is back
  const dropped = (stem: string) => rs.buffers !== buffers || (PART_KEYS.has(stem) && E.songId !== songId);
  const failed = new Set(unread.get(rs));
  unread.set(rs, failed);
  let n = 0;
  for (const stem of stems) {
    if (dropped(stem)) break;
    const file = rs.files[stem];
    try {
      const bytes = await loadFile(stem, file);
      const buf = bytes && await decodeAudio(bytes);
      if (dropped(stem)) break;
      if (!buf) { failed.add(stem); continue; }
      buffers[stem] = buf;
      rs.curves[stem] = stemCurves(buf.getChannelData(0), buf.sampleRate);
      n++;
      if (PART_KEYS.has(stem) && E.songId === songId) bumpStems();   // the panel is open on them: each shows as it is read
    } catch (e) {
      failed.add(stem);
      log('warn', 'stems', `${stem} · ${(e as Error).message}`);
    }
  }
  // INSTRUMENTAL's curves, for its IN and OUT and its strips: of the three stems it is, added up
  const sum = rs.buffers === buffers && !rs.curves.instrumental ? stemBuffers(rs, 'INSTRUMENTAL') : [];
  if (sum.length > 1) {
    const mono = mixBuffers<BufLike>(sum, sum[0], (_channels, length, sampleRate) => { const d = new Float32Array(length); return { numberOfChannels: 1, length, sampleRate, getChannelData: () => d }; });
    rs.curves.instrumental = stemCurves(mono.getChannelData(0), mono.sampleRate);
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
