/**
 * ESSENTIA — Essentia's audio features (Music Technology Group, UPF; AGPL-3.0), measured the way EssentiaTD
 * (Darien Brito) measures them for TouchDesigner, as StruKture's own panel and ROUTING sources.
 *
 * LIVE: with LISTEN on, the native host runs Essentia on the REALTIME capture, ~90 frames a second on its own
 * thread (EssentiaService); this module asks it for the newest frame every 20 ms. Onsets and beats are counted
 * natively, so none is lost between two asks.
 * SONG: ANALYZE SONG runs the same frames over the whole song file plus what only a whole song gives
 * (RhythmExtractor2013's tempo and beats, the song's key, EBU R128 loudness) and stores essentia.json in the
 * song's library folder; the curves then play with the song, synced to the playhead.
 *
 * ESS· routes read LIVE while LISTEN hears the capture, else the active song's curves at the playhead.
 */
import { create } from 'zustand';
import { invoke, isNative } from '@/bridge/juce';
import { useSettings } from '@/settings/settings';
import { essentiaNativeSettings, normalizeEssentia, type EssentiaConfig } from '@/settings/essentiaConfig';
import { useApp, type Song } from '@/store/app';
import { songChannel } from './channel';
import { E, onActiveSong } from './state';
import { log } from '@/log/log';
import { noteEssentia } from './machineHealth';

export const ESS_PREFIX = 'ess:';
export const ESS_FILE = 'essentia.json';

export type EssGroup = 'spectral' | 'tonal' | 'rhythm' | 'loudness';
/** how a feature becomes 0–1: a fixed scale, the signal's own peak (auto), a pulse, a phase, an index */
export type EssKind = 'scale' | 'auto' | 'pulse' | 'phase' | 'index';

export interface EssFeature {
  id: string;
  label: string;
  group: EssGroup;
  color: string;
  kind: EssKind;
  /** the panel's readout */
  unit: string;
  title: string;
}

export const ESS_GROUPS: { id: EssGroup; label: string }[] = [
  { id: 'spectral', label: 'SPECTRAL' }, { id: 'tonal', label: 'TONAL' }, { id: 'rhythm', label: 'RHYTHM' }, { id: 'loudness', label: 'LOUDNESS' },
];

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export const ESS_FEATURES: EssFeature[] = [
  { id: 'centroid', label: 'CENTROID', group: 'spectral', color: '#b48cff', kind: 'scale', unit: 'Hz', title: 'the spectrum\'s centre of mass — how bright the sound is (100 Hz – 8 kHz, log)' },
  { id: 'rolloff', label: 'ROLLOFF', group: 'spectral', color: '#9d7bff', kind: 'scale', unit: 'Hz', title: 'the frequency under which 85 % of the energy lies (200 Hz – 16 kHz, log)' },
  { id: 'flux', label: 'FLUX', group: 'spectral', color: '#ff4d8f', kind: 'auto', unit: '', title: 'how much the spectrum grew since the last frame — rises on every change; scaled to its own recent peak' },
  { id: 'hfc', label: 'HFC', group: 'spectral', color: '#7dd8ff', kind: 'auto', unit: '', title: 'high frequency content — hats, snares, attacks; scaled to its own recent peak' },
  { id: 'complexity', label: 'COMPLEXITY', group: 'spectral', color: '#6ee7b7', kind: 'auto', unit: 'peaks', title: 'how many spectral peaks — a thin sound reads low, a dense mix high' },
  { id: 'flatness', label: 'FLATNESS', group: 'spectral', color: '#a8aec0', kind: 'scale', unit: '', title: 'tonal (0) … noise (1)' },
  { id: 'pitch', label: 'PITCH', group: 'tonal', color: '#ffc94d', kind: 'scale', unit: 'Hz', title: 'the main pitch (PitchYinFFT), 50 Hz – 2 kHz on a log scale; 0 when none' },
  { id: 'pitchConfidence', label: 'PITCH CONF', group: 'tonal', color: '#e8c070', kind: 'scale', unit: '', title: 'how sure the pitch is, 0 – 1' },
  { id: 'note', label: 'NOTE', group: 'tonal', color: '#ffb84d', kind: 'index', unit: '', title: 'the pitch\'s note, C = 0 … B = 1 (0 when there is no clear pitch)' },
  { id: 'key', label: 'KEY', group: 'tonal', color: '#e8a94e', kind: 'index', unit: '', title: 'the key, C = 0 … B = 1 — LIVE over the last seconds (KEY WINDOW), SONG for the whole song' },
  { id: 'scale', label: 'MINOR', group: 'tonal', color: '#d08a3e', kind: 'index', unit: '', title: '0 in a major key, 1 in a minor one' },
  { id: 'keyStrength', label: 'KEY STRENGTH', group: 'tonal', color: '#c9a060', kind: 'scale', unit: '', title: 'how clearly the music sits in that key, 0 – 1' },
  { id: 'dissonance', label: 'DISSONANCE', group: 'tonal', color: '#ff8a3d', kind: 'scale', unit: '', title: 'sensory roughness of the partials, 0 – 1' },
  { id: 'inharmonicity', label: 'INHARMONICITY', group: 'tonal', color: '#ff5c33', kind: 'scale', unit: '', title: 'how far the partials sit from a harmonic series, 0 – 1' },
  { id: 'onset', label: 'ONSET', group: 'rhythm', color: '#e8eaf0', kind: 'pulse', unit: '', title: 'a pulse on every onset — 1, falling to 0 over 150 ms' },
  { id: 'onsetStrength', label: 'ONSET STRENGTH', group: 'rhythm', color: '#c8cad0', kind: 'auto', unit: '', title: 'the onset detection function (ONSET METHOD); scaled to its own recent peak' },
  { id: 'beat', label: 'BEAT', group: 'rhythm', color: '#6ee7b7', kind: 'pulse', unit: '', title: 'a pulse on every beat — 1, falling to 0 over 100 ms' },
  { id: 'beatPhase', label: 'BEAT PHASE', group: 'rhythm', color: '#4fd1a5', kind: 'phase', unit: '', title: '0 on the beat, rising to 1 just before the next' },
  { id: 'bpm', label: 'BPM', group: 'rhythm', color: '#38b28a', kind: 'scale', unit: 'BPM', title: 'the tempo, 60 – 200 BPM' },
  { id: 'beatConfidence', label: 'BEAT CONF', group: 'rhythm', color: '#2f9474', kind: 'scale', unit: '', title: 'how steady the beat is, 0 – 1' },
  { id: 'rms', label: 'RMS', group: 'loudness', color: '#ff4d8f', kind: 'scale', unit: 'dBFS', title: 'the level, −60 – 0 dBFS' },
  { id: 'zcr', label: 'ZCR', group: 'loudness', color: '#d0407a', kind: 'scale', unit: '', title: 'zero-crossing rate — noisy and bright sounds read high (0 – 0.5)' },
  { id: 'momentary', label: 'MOMENTARY', group: 'loudness', color: '#ff7aa8', kind: 'scale', unit: 'LUFS', title: 'EBU R128 loudness over 400 ms, −60 – 0 LUFS' },
  { id: 'shortTerm', label: 'SHORT-TERM', group: 'loudness', color: '#ff9cc0', kind: 'scale', unit: 'LUFS', title: 'EBU R128 loudness over 3 s, −60 – 0 LUFS' },
  { id: 'integrated', label: 'INTEGRATED', group: 'loudness', color: '#ffbdd6', kind: 'scale', unit: 'LUFS', title: 'gated loudness since LISTEN started (SONG: the whole song), −60 – 0 LUFS' },
  { id: 'range', label: 'RANGE', group: 'loudness', color: '#ffd8e6', kind: 'scale', unit: 'LU', title: 'how far the loudness moves (LIVE: over 3 s; SONG: EBU loudness range), 0 – 20 LU' },
  ...NOTE_NAMES.map((n, i): EssFeature => ({ id: 'chroma' + i, label: 'CHROMA ' + n, group: 'tonal', color: `hsl(${i * 30}, 70%, 62%)`, kind: 'scale', unit: '', title: `how much ${n} sounds now (HPCP chroma), 0 – 1` })),
];

const FEATURE = new Map(ESS_FEATURES.map((f) => [f.id, f]));
export function essFeature(id: string): EssFeature | undefined { return FEATURE.get(id); }

// ---- scales

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
const logScale = (v: number, lo: number, hi: number) => (v > 0 ? clamp01(Math.log(v / lo) / Math.log(hi / lo)) : 0);
const dbScale = (db: number, lo = -60) => clamp01((db - lo) / -lo);

/** A feature's raw value as 0–1 for ROUTING. `peak`: the signal's own recent peak (auto features). */
export function essNorm(id: string, raw: number, peak = 0): number {
  if (!Number.isFinite(raw)) return 0;
  switch (id) {
    case 'centroid': return logScale(raw, 100, 8000);
    case 'rolloff': return logScale(raw, 200, 16000);
    case 'flatness': return clamp01(Math.sqrt(Math.max(0, raw)));
    case 'pitch': return logScale(raw, 50, 2000);
    case 'note': case 'key': return raw >= 0 ? clamp01(raw / 11) : 0;
    case 'scale': return raw === 1 ? 1 : 0;
    case 'bpm': return raw > 0 ? clamp01((raw - 60) / 140) : 0;
    case 'rms': return raw > 0 ? dbScale(20 * Math.log10(raw)) : 0;
    case 'zcr': return clamp01(raw * 2);
    case 'momentary': case 'shortTerm': case 'integrated': return dbScale(raw);
    case 'range': return clamp01(raw / 20);
    default: break;
  }
  const f = FEATURE.get(id);
  if (f?.kind === 'auto') return peak > 0 ? clamp01(raw / peak) : 0;
  return clamp01(raw);
}

/** The panel's readout of a raw value. */
export function essFormat(id: string, raw: number): string {
  if (!Number.isFinite(raw)) return '—';
  switch (id) {
    case 'centroid': case 'rolloff': case 'pitch': return raw > 0 ? (raw >= 1000 ? (raw / 1000).toFixed(2) + ' kHz' : Math.round(raw) + ' Hz') : '—';
    case 'note': case 'key': return raw >= 0 ? NOTE_NAMES[Math.round(raw) % 12] : '—';
    case 'scale': return raw === 1 ? 'minor' : raw === 0 ? 'major' : '—';
    case 'bpm': return raw > 0 ? raw.toFixed(1) : '—';
    case 'rms': return raw > 0 ? (20 * Math.log10(raw)).toFixed(1) + ' dB' : '−∞';
    case 'momentary': case 'shortTerm': case 'integrated': return raw > -70 ? raw.toFixed(1) : '−∞';
    case 'range': return raw.toFixed(1) + ' LU';
    case 'complexity': return String(Math.round(raw));
    case 'onset': case 'beat': return raw > 0.5 ? '●' : '○';
    default: return raw >= 100 ? raw.toFixed(0) : raw >= 10 ? raw.toFixed(1) : raw.toFixed(3);
  }
}

// ---- the native reply

export interface EssFrame {
  t: number;
  centroid: number; rolloff: number; flux: number; hfc: number; complexity: number; flatness: number;
  mfcc: number[]; mel: number[]; contrast: number[];
  pitch: number; pitchConfidence: number; note: number;
  chroma: number[]; key: number; scale: number; keyStrength: number; dissonance: number; inharmonicity: number;
  onsetStrength: number; bpm: number; beatPhase: number; beatConfidence: number;
  rms: number; zcr: number; momentary: number; shortTerm: number; integrated: number; range: number;
  spectrum: number[];
}

export interface EssLiveReply {
  ok?: boolean; available?: boolean; version?: string; enabled?: boolean; hearing?: boolean;
  sampleRate?: number; frameRate?: number; frameSize?: number; hopSize?: number; generation?: number;
  frames?: number; onsets?: number; beats?: number; dropped?: number; cpu?: number; warning?: string; error?: string;
  frame?: EssFrame;
}

/** A frame's raw value of a feature (the scalars, the chroma bins). */
export function frameValue(f: EssFrame | null | undefined, id: string): number {
  if (!f) return 0;
  if (id.startsWith('chroma')) return f.chroma?.[+id.slice(6)] ?? 0;
  const v = (f as unknown as Record<string, unknown>)[id];
  return typeof v === 'number' ? v : 0;
}

// ---- state the panel shows (changes a few times a second at most; the frame itself is read with essLiveNow)

export interface EssSongJob { songId: string; jobId: string; progress: number; state: 'running' | 'done' | 'error' | 'cancelled'; error: string }

/** ANALYZE ALL: the set list's songs one after another */
export interface EssBatch {
  running: boolean;
  /** every song again (else only those without a current analysis) */
  again: boolean;
  total: number;
  done: number;
  /** the song being analysed */
  current: string;
  /** songs that already had one (not again) */
  skipped: number;
  failed: { name: string; error: string }[];
  cancelled: boolean;
}

interface EssState {
  /** the build carries Essentia (null = not asked yet) */
  available: boolean | null;
  version: string;
  /** LIVE is running natively */
  enabled: boolean;
  /** frames arrive from the capture */
  hearing: boolean;
  status: string;
  sampleRate: number;
  frameRate: number;
  cpu: number;
  warning: string;
  /** the SONG job running, or the last one */
  job: EssSongJob | null;
  /** ANALYZE ALL running, or the last one */
  batch: EssBatch | null;
  /** bumps when a song's analysis loads or goes */
  songRev: number;
}

export const useEssentia = create<EssState>(() => ({
  available: null, version: '', enabled: false, hearing: false, status: '', sampleRate: 0, frameRate: 0, cpu: 0, warning: '', job: null, batch: null, songRev: 0,
}));

const config = (): EssentiaConfig => normalizeEssentia(useSettings.getState().set.essentia);

// ---- LIVE

const live = {
  frame: null as EssFrame | null,
  /** performance.now() the frame arrived */
  at: 0,
  onsets: -1, beats: -1, generation: -1,
  onsetAt: -1e9, beatAt: -1e9,
  /** auto features: their recent peak */
  peaks: new Map<string, { v: number; at: number }>(),
};

const PEAK_SECONDS = 10;

/** Take in one native reply (also the tests' way in). `now` = performance.now(). */
export function ingestLive(r: EssLiveReply, now: number): void {
  if (r.generation != null && r.generation !== live.generation) {
    // a new stream (LISTEN on, the rate or the settings changed): the counters start over
    live.generation = r.generation;
    live.onsets = r.onsets ?? 0;
    live.beats = r.beats ?? 0;
    live.peaks.clear();
  }
  if (r.onsets != null) { if (live.onsets >= 0 && r.onsets > live.onsets) live.onsetAt = now; live.onsets = r.onsets; }
  if (r.beats != null) { if (live.beats >= 0 && r.beats > live.beats) live.beatAt = now; live.beats = r.beats; }
  if (r.frame) {
    live.frame = r.frame;
    live.at = now;
    for (const f of ESS_FEATURES) {
      if (f.kind !== 'auto') continue;
      const v = frameValue(r.frame, f.id);
      const p = live.peaks.get(f.id);
      const decayed = p ? p.v * Math.exp(-(now - p.at) / 1000 / PEAK_SECONDS) : 0;
      live.peaks.set(f.id, { v: Math.max(v, decayed, 1e-9), at: now });
    }
  }
}

/** LIVE frames are arriving (LISTEN on and the capture heard within half a second). */
export function essLive(now = performance.now()): boolean {
  return !!live.frame && now - live.at < 500 && useEssentia.getState().hearing;
}

/** The newest LIVE frame and when it came, for the panel's meters. */
export function essLiveNow(): { frame: EssFrame | null; at: number } { return { frame: live.frame, at: live.at }; }

function livePeak(id: string, now: number): number {
  const p = live.peaks.get(id);
  return p ? p.v * Math.exp(-(now - p.at) / 1000 / PEAK_SECONDS) : 0;
}

/** A feature's LIVE value, 0–1. */
export function liveValue(id: string, now = performance.now()): number {
  const f = live.frame;
  if (!f) return 0;
  if (id === 'onset') return clamp01(1 - (now - live.onsetAt) / 150);
  if (id === 'beat') return clamp01(1 - (now - live.beatAt) / 100);
  if (id === 'beatPhase') {
    // the phase runs on between frames at the frame's tempo
    const p = f.beatPhase + (f.bpm > 0 ? ((now - live.at) / 1000) * (f.bpm / 60) : 0);
    return ((p % 1) + 1) % 1;
  }
  return essNorm(id, frameValue(f, id), livePeak(id, now));
}

let timer: ReturnType<typeof setTimeout> | null = null;
let running = false;
let polling = false;
let captureAsked = false;
let sentSettings = '';
let nativeOn = false;

function setStatus(patch: Partial<EssState>): void {
  const s = useEssentia.getState();
  for (const [k, v] of Object.entries(patch)) {
    if ((s as unknown as Record<string, unknown>)[k] !== v) { useEssentia.setState(patch); return; }
  }
}

async function poll(): Promise<void> {
  if (polling) return;
  polling = true;
  let next = 20;
  try {
    const c = config();
    if (!c.listen) {
      captureAsked = false;
      if (nativeOn) {
        nativeOn = false;
        try { await invoke('essentiaLive', [{ enable: false }]); } catch { /* an older host */ }
        live.frame = null;
        log('info', 'essentia', 'LISTEN off');
      }
      setStatus({ enabled: false, hearing: false, status: '' });
      next = 400;
    } else {
      const { useRealtime, startRealtimeCapture } = await import('./realtime');
      if (!useRealtime.getState().capturing && !captureAsked) {
        captureAsked = true;
        log('info', 'essentia', 'LISTEN · starting the REALTIME capture to analyse it');
        void startRealtimeCapture();
      }
      const opts: Record<string, unknown> = { enable: true };
      const sig = JSON.stringify(essentiaNativeSettings(c));
      if (sig !== sentSettings) { opts.settings = essentiaNativeSettings(c); sentSettings = sig; }
      const r = await invoke<EssLiveReply>('essentiaLive', [opts]);
      if (!nativeOn && r?.enabled) log('info', 'essentia', `LISTEN on · Essentia ${r.version ?? ''}`);
      nativeOn = !!r?.enabled;
      ingestLive(r ?? {}, performance.now());
      // machine health [0.40.0]: the audio LISTEN dropped (its 20 ms live reads are not sampled: they would swamp the round-trip ring)
      noteEssentia({ dropped: r?.dropped, generation: r?.generation, sampleRate: r?.sampleRate }, performance.now());
      const capturing = useRealtime.getState().capturing;
      const status = r?.available === false ? (r.error || 'Essentia is not in this build')
        : r?.error ? r.error
        : !capturing ? 'the capture is off — start it in REALTIME (or wait: LISTEN starts it)'
        // system-audio capture (WASAPI loopback) sends nothing while nothing plays through the output
        : !r?.hearing ? 'no audio from the capture yet — it arrives once something plays (system audio sends nothing while silent)'
        : '';
      setStatus({
        available: r?.available ?? null, version: r?.version ?? '', enabled: !!r?.enabled, hearing: !!r?.hearing, status,
        sampleRate: r?.sampleRate ?? 0, frameRate: Math.round((r?.frameRate ?? 0) * 10) / 10, cpu: Math.round((r?.cpu ?? 0) * 1000) / 10, warning: r?.warning ?? '',
      });
      if (r?.available === false) next = 2000;
    }
  } catch (e) {
    setStatus({ enabled: false, hearing: false, status: `the host does not answer · ${(e as Error).message}` });
    next = 1000;
  }
  polling = false;
  if (running) timer = setTimeout(poll, next);
}

/** Ask the host whether this build carries Essentia (the panel's first look, LISTEN off). */
export async function probeEssentia(): Promise<void> {
  if (!isNative()) { setStatus({ available: false, status: 'ESSENTIA runs in the desktop app' }); return; }
  try {
    const r = await invoke<EssLiveReply>('essentiaLive', [{}]);
    setStatus({ available: r?.available ?? false, version: r?.version ?? '', status: r?.available === false ? (r.error || 'Essentia is not in this build') : useEssentia.getState().status });
  } catch {
    setStatus({ available: false, status: 'this host has no ESSENTIA (an older StruKture)' });
  }
}

/** Boot (desktop): LIVE runs whenever LISTEN is on; the active song's analysis loads when it becomes active. Returns the stop. */
export function startEssentia(): () => void {
  if (!isNative() || running) return () => {};
  running = true;
  timer = setTimeout(poll, 0);
  void probeEssentia();
  return () => {
    running = false;
    if (timer) clearTimeout(timer);
    if (nativeOn) { nativeOn = false; void invoke('essentiaLive', [{ enable: false }]).catch(() => undefined); }
  };
}

export function setListen(on: boolean): void {
  const s = useSettings.getState();
  s.update('essentia', { ...config(), listen: on }, on ? 'ESSENTIA LISTEN on' : 'ESSENTIA LISTEN off');
}

export function setEssentiaConfig(patch: Partial<EssentiaConfig>, label = 'ESSENTIA settings'): void {
  useSettings.getState().update('essentia', normalizeEssentia({ ...config(), ...patch }), label);
}

// ---- SONG

export interface EssSongFile {
  format: 'strukture-essentia';
  version: number;
  essentia: string;
  tag: string;
  settings: Record<string, unknown>;
  source: { path: string; channel?: string; sampleRate: number; duration: number };
  bpm: number; bpmConfidence: number; beats: number[]; onsets: number[];
  key: string; scale: string; keyStrength: number;
  loudness: { integrated: number; range: number; peak: number };
  warning?: string;
  curves: { fps: number; names: string[]; values: number[][] };
}

export interface EssSong {
  file: EssSongFile;
  fps: number;
  curves: Map<string, Float32Array>;
  /** auto curves: their 99th percentile, the song's own scale */
  p99: Map<string, number>;
  /** the key as an index 0–11, -1 none; 0 major / 1 minor */
  keyIndex: number;
  scaleIndex: number;
}

const songs = new Map<string, EssSong | null>();
const loading = new Set<string>();

export function songFromFile(file: EssSongFile): EssSong {
  const curves = new Map<string, Float32Array>();
  const p99 = new Map<string, number>();
  file.curves?.names?.forEach((name, i) => {
    const arr = Float32Array.from(file.curves.values[i] ?? []);
    curves.set(name, arr);
    if (FEATURE.get(name)?.kind === 'auto' && arr.length) {
      const sorted = Float32Array.from(arr).sort();
      p99.set(name, Math.max(1e-9, sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))]));
    }
  });
  return {
    file, fps: file.curves?.fps || 21.533, curves, p99,
    keyIndex: NOTE_NAMES.indexOf(file.key), scaleIndex: file.scale === 'major' ? 0 : file.scale === 'minor' ? 1 : -1,
  };
}

/** A song's ESSENTIA analysis when it is loaded (null: none, or not loaded yet — see ensureEssSong). */
export function essSong(songId: string | null | undefined): EssSong | null {
  return songId ? songs.get(songId) ?? null : null;
}

/** Whether a song's ESSENTIA analysis was looked for already (essSong then says whether there is one); reads only the cache [0.39.0]. */
export function essSongKnown(id: string | null | undefined): boolean {
  return !!id && songs.has(id);
}

/** Test hook: put a song's analysis in place. */
export function setEssSongForTest(songId: string, s: EssSong | null): void { songs.set(songId, s); useEssentia.setState((st) => ({ songRev: st.songRev + 1 })); }

/**
 * Forget what is loaded for a song whose bytes changed (Relink audio…, engine/songs.ts relinkSong — which removes its
 * essentia.json with the old audio's other caches): ensureEssSong reads its folder again, and ESS· routes and the
 * panel stop serving the old file's curves, key and BPM under the same id.
 */
export function forgetEssSong(songId: string): void {
  if (songs.delete(songId)) useEssentia.setState((st) => ({ songRev: st.songRev + 1 }));
}

/** Where a song's essentia.json lives (its library folder; created if new). */
async function songFilePath(song: Song): Promise<string> {
  const lib = await import('./libraryStore');
  await lib.libraryIndex();
  const dir = await lib.songDirFor(song.id, song.name);
  const { join } = await import('@/persist/fs');
  return join(dir, ESS_FILE);
}

/** Load a song's essentia.json if it has one (once; again after `force`). */
export async function ensureEssSong(songId: string | null | undefined, force = false): Promise<EssSong | null> {
  if (!songId) return null;
  if (!force && songs.has(songId)) return songs.get(songId) ?? null;
  if (loading.has(songId)) return null;
  const song = useApp.getState().songs.find((s) => s.id === songId);
  if (!song) return null;
  loading.add(songId);
  try {
    const lib = await import('./libraryStore');
    await lib.libraryIndex();
    const entry = lib.songEntry(songId);
    if (!entry) { songs.set(songId, null); return null; }
    const { join, exists, readJson } = await import('@/persist/fs');
    const path = join(entry.dir, ESS_FILE);
    if (!(await exists(path))) { songs.set(songId, null); return null; }
    const file = (await lib.readJsonFast<EssSongFile>(path)) ?? (await readJson<EssSongFile>(path));
    const sha = song.fingerprint?.sha256 ?? '';
    if (!file || file.format !== 'strukture-essentia') { songs.set(songId, null); return null; }
    if (sha && file.tag && file.tag !== sha) {
      log('warn', 'essentia', `"${song.name}" · its ESSENTIA analysis is of other audio (the file changed) — ANALYZE SONG again`);
      songs.set(songId, null);
      return null;
    }
    const s = songFromFile(file);
    songs.set(songId, s);
    return s;
  } catch (e) {
    log('warn', 'essentia', `"${song.name}" · essentia.json not read · ${(e as Error).message}`);
    songs.set(songId, null);
    return null;
  } finally {
    loading.delete(songId);
    useEssentia.setState((st) => ({ songRev: st.songRev + 1 }));
  }
}

onActiveSong((id) => { if (id && isNative()) void ensureEssSong(id); });

let jobTimer: ReturnType<typeof setTimeout> | null = null;

/** ANALYZE SONG: Essentia over the whole song file, written to its folder; progress in useEssentia().job. */
export async function analyzeEssSong(songId: string | null = E.songId): Promise<boolean> {
  const song = useApp.getState().songs.find((s) => s.id === songId);
  const fail = (error: string) => {
    useEssentia.setState({ job: { songId: songId ?? '', jobId: '', progress: 0, state: 'error', error } });
    log('warn', 'essentia', `ANALYZE SONG · ${error}`);
    return false;
  };
  if (!isNative()) return fail('the desktop app analyses songs');
  if (!song) return fail('no song is active');
  if (useEssentia.getState().job?.state === 'running') return fail('a song is being analysed');
  if (!song.source || song.missing) return fail(`"${song.name}" has no audio file to read`);
  let out: string;
  try { out = await songFilePath(song); } catch (e) { return fail(`no library folder for "${song.name}" · ${(e as Error).message}`); }
  const c = config();
  type StartReply = { ok?: boolean; jobId?: string; error?: string };
  const r = await invoke<StartReply>('essentiaSongStart', [{
    path: song.source, out, settings: essentiaNativeSettings(c), tag: song.fingerprint?.sha256 ?? '', channel: songChannel(song),
  }]).catch((e: Error): StartReply => ({ ok: false, error: e.message }));
  if (!r?.ok || !r.jobId) return fail(r?.error || 'the host refused');
  const jobId = r.jobId;
  useEssentia.setState({ job: { songId: song.id, jobId, progress: 0, state: 'running', error: '' } });
  log('info', 'essentia', `ANALYZE SONG · "${song.name}"${songChannel(song) !== 'stereo' ? ` (${songChannel(song)} channel)` : ''}`);
  const t0 = performance.now();
  return new Promise<boolean>((resolve) => {
    const tick = async () => {
      const st = await invoke<{ ok?: boolean; state?: string; progress?: number; error?: string; summary?: Record<string, unknown> }>('essentiaSongStatus', [jobId]).catch(() => null);
      const state = (st?.state ?? 'error') as EssSongJob['state'];
      useEssentia.setState({ job: { songId: song.id, jobId, progress: st?.progress ?? 0, state, error: st?.error ?? (st ? '' : 'the host does not answer') } });
      if (state === 'running') { jobTimer = setTimeout(tick, 250); return; }
      jobTimer = null;
      if (state === 'done') {
        const s = st?.summary ?? {};
        log('info', 'essentia', `"${song.name}" · ${Number(s.bpm ?? 0).toFixed(1)} BPM, ${s.key ?? '?'} ${s.scale ?? ''}, ${Number(s.integrated ?? 0).toFixed(1)} LUFS, ${s.onsets ?? 0} onsets · ${((performance.now() - t0) / 1000).toFixed(1)} s`);
        await ensureEssSong(song.id, true);
        resolve(true);
      } else {
        log(state === 'cancelled' ? 'info' : 'warn', 'essentia', `"${song.name}" · ANALYZE SONG ${state}${st?.error ? ` · ${st.error}` : ''}`);
        resolve(false);
      }
    };
    jobTimer = setTimeout(tick, 250);
  });
}

export async function cancelEssSong(): Promise<void> {
  const j = useEssentia.getState().job;
  if (j?.state !== 'running' || !j.jobId) return;
  await invoke('essentiaSongCancel', [j.jobId]).catch(() => undefined);
}

let batchStop = false;

/**
 * ANALYZE ALL: every set-list song that has no current ESSENTIA analysis (again: every song), one after another, so
 * the decks, ESS· and the panel have the whole set before a show. A song without its audio file is skipped and named.
 */
export async function analyzeAllEss(again = false): Promise<EssBatch> {
  const running = useEssentia.getState().batch;
  if (running?.running) return running;
  const set = (b: EssBatch) => { useEssentia.setState({ batch: { ...b, failed: [...b.failed] } }); return useEssentia.getState().batch as EssBatch; };
  const b: EssBatch = { running: true, again, total: 0, done: 0, current: '', skipped: 0, failed: [], cancelled: false };
  if (!isNative()) { b.running = false; b.failed.push({ name: 'ANALYZE ALL', error: 'the desktop app analyses songs' }); return set(b); }
  if (useEssentia.getState().job?.state === 'running') { b.running = false; b.failed.push({ name: 'ANALYZE ALL', error: 'a song is being analysed' }); return set(b); }
  batchStop = false;
  set({ ...b, current: 'looking through the set list' });
  const todo: Song[] = [];
  for (const s of useApp.getState().songs) {
    if (s.filler) continue;   // a FILLER [0.58.0] has no audio to analyse
    if (!s.source || s.missing) { b.failed.push({ name: s.name, error: 'no audio file' }); continue; }
    if (!again && (essSong(s.id) || (await ensureEssSong(s.id)))) { b.skipped++; continue; }
    todo.push(s);
  }
  b.total = todo.length;
  set(b);
  log('info', 'essentia', `ANALYZE ALL${again ? ' AGAIN' : ''} · ${todo.length} song${todo.length === 1 ? '' : 's'}${b.skipped ? ` (${b.skipped} already analysed)` : ''}`);
  for (const s of todo) {
    if (batchStop) break;
    b.current = s.name;
    set(b);
    const ok = await analyzeEssSong(s.id);
    if (!ok && !batchStop) b.failed.push({ name: s.name, error: useEssentia.getState().job?.error || 'failed' });
    if (ok) b.done++;
    set(b);
  }
  b.running = false;
  b.cancelled = batchStop;
  b.current = '';
  log(b.failed.length ? 'warn' : 'info', 'essentia', `ANALYZE ALL · ${b.done} of ${b.total} analysed${b.cancelled ? ' (cancelled)' : ''}${b.failed.length ? ` · not: ${b.failed.map((f) => `"${f.name}" (${f.error})`).join(', ')}` : ''}`);
  return set(b);
}

/** Stop ANALYZE ALL: the song being analysed stops too, nothing more starts. */
export async function cancelAllEss(): Promise<void> {
  if (!useEssentia.getState().batch?.running) return;
  batchStop = true;
  await cancelEssSong();
}

/** stop polling a job (tests) */
export function resetEssentiaForTest(): void {
  if (jobTimer) clearTimeout(jobTimer);
  jobTimer = null;
  songs.clear();
  live.frame = null; live.at = 0; live.onsets = -1; live.beats = -1; live.generation = -1; live.onsetAt = -1e9; live.beatAt = -1e9; live.peaks.clear();
  smoothState.clear();
  batchStop = false;
  useEssentia.setState({ available: null, version: '', enabled: false, hearing: false, status: '', job: null, batch: null });
}

const lastAtOrBefore = (xs: number[], t: number): number => {
  let lo = 0, hi = xs.length - 1, at = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (xs[m] <= t) { at = m; lo = m + 1; } else hi = m - 1; }
  return at;
};

/** A curve's raw value at song time t (linear between frames; frame k ends at (k + 1) / fps). NaN: the file has no such curve. */
export function curveAt(s: EssSong, name: string, t: number): number {
  const c = s.curves.get(name);
  if (!c || !c.length) return NaN;
  const x = t * s.fps - 1;
  if (x <= 0) return c[0];
  if (x >= c.length - 1) return c[c.length - 1];
  const i = Math.floor(x);
  return c[i] + (c[i + 1] - c[i]) * (x - i);
}

/** A feature's SONG value at song time t, 0–1. */
export function songValue(s: EssSong, id: string, t: number): number {
  const f = s.file;
  switch (id) {
    case 'onset': { const i = lastAtOrBefore(f.onsets, t); return i < 0 ? 0 : clamp01(1 - (t - f.onsets[i]) / 0.15); }
    case 'beat': { const i = lastAtOrBefore(f.beats, t); return i < 0 ? 0 : clamp01(1 - (t - f.beats[i]) / 0.1); }
    case 'beatPhase': {
      const i = lastAtOrBefore(f.beats, t);
      if (i < 0 || !f.beats.length) return 0;
      const next = f.beats[i + 1] ?? f.beats[i] + 60 / Math.max(1, f.bpm);
      return clamp01((t - f.beats[i]) / Math.max(1e-3, next - f.beats[i]));
    }
    case 'bpm': return essNorm('bpm', f.bpm);
    case 'beatConfidence': return clamp01(f.bpmConfidence);
    case 'key': return essNorm('key', s.keyIndex);
    case 'scale': return essNorm('scale', s.scaleIndex);
    case 'keyStrength': return clamp01(f.keyStrength);
    case 'integrated': return essNorm('integrated', f.loudness?.integrated ?? -144);
    case 'range': return essNorm('range', f.loudness?.range ?? 0);
    case 'note': return essNorm('note', songNote(s, t));
    default: return essNorm(id, curveAt(s, id, t), s.p99.get(id) ?? 0);
  }
}

/** The note (0 = C … 11 = B) of the song's pitch at t; -1 where there is no confident pitch. */
function songNote(s: EssSong, t: number): number {
  const hz = curveAt(s, 'pitch', t), conf = curveAt(s, 'pitchConfidence', t);
  if (!(hz > 0) || !(conf > 0.2)) return -1;
  return ((Math.round(12 * Math.log2(hz / 440) + 69) % 12) + 12) % 12;
}

/** A feature's SONG raw value at t, for the panel's readouts. */
export function songRaw(s: EssSong, id: string, t: number): number {
  const f = s.file;
  switch (id) {
    case 'bpm': return f.bpm;
    case 'beatConfidence': return f.bpmConfidence;
    case 'key': return s.keyIndex;
    case 'scale': return s.scaleIndex;
    case 'keyStrength': return f.keyStrength;
    case 'integrated': return f.loudness?.integrated ?? -144;
    case 'range': return f.loudness?.range ?? 0;
    case 'note': return songNote(s, t);
    case 'onset': case 'beat': case 'beatPhase': return songValue(s, id, t);
    default: return curveAt(s, id, t);
  }
}

// ---- ROUTING

/** ESS·CENTROID → ess:centroid */
export function essSourceKey(id: string): string { return ESS_PREFIX + id; }
export function parseEssSource(key: string): string | null {
  if (!key.startsWith(ESS_PREFIX)) return null;
  const id = key.slice(ESS_PREFIX.length);
  return FEATURE.has(id) ? id : null;
}
export function essSourceName(id: string): string { return 'ESS·' + (FEATURE.get(id)?.label ?? id.toUpperCase()); }
/** ess:centroid → ess_centroid, ess:chroma9 → ess_chroma_a */
export function essSourceSlug(key: string): string {
  const id = parseEssSource(key) ?? key.slice(ESS_PREFIX.length);
  const label = FEATURE.get(id)?.label ?? id;
  return 'ess_' + label.toLowerCase().replace(/#/g, 's').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

export function essRouteSources(): { v: string; name: string; color: string; group: string }[] {
  return ESS_FEATURES.map((f) => ({ v: essSourceKey(f.id), name: essSourceName(f.id), color: f.color, group: 'essentia ' + f.group }));
}

const smoothState = new Map<string, { v: number; at: number }>();

/**
 * An ESS· source's value, 0–1: LIVE while LISTEN hears the capture, else the active song's ESSENTIA curves at
 * song time t (0 until the song has been analysed). SMOOTH eases continuous values; pulses stay sharp.
 */
export function essSourceVal(key: string, t: number, now = performance.now()): number {
  const id = parseEssSource(key);
  if (!id) return 0;
  let v: number;
  if (essLive(now)) v = liveValue(id, now);
  else {
    const s = essSong(E.songId);
    if (!s) { if (E.songId && !songs.has(E.songId) && isNative()) void ensureEssSong(E.songId); return 0; }
    v = songValue(s, id, t);
  }
  return essSmooth(key, id, v, now);
}

/** SMOOTH (the ESSENTIA setting) on one source's value; pulses, phases and indexes stay sharp. Per source key. */
export function essSmooth(key: string, id: string, v: number, now = performance.now()): number {
  const kind = FEATURE.get(id)?.kind;
  const ms = config().smoothMs;
  if (ms <= 0 || kind === 'pulse' || kind === 'phase' || kind === 'index') return v;
  const prev = smoothState.get(key);
  if (!prev || now - prev.at > 1000) { smoothState.set(key, { v, at: now }); return v; }
  const a = 1 - Math.exp(-(now - prev.at) / ms);
  const out = prev.v + (v - prev.v) * a;
  smoothState.set(key, { v: out, at: now });
  return out;
}
