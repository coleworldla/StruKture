/**
 * Managed stem engine (native host): a private Python environment with Demucs
 * that the app installs on demand — with PyTorch for CUDA when an NVIDIA GPU
 * passed the installer's test separation (GPU STEMS, 0.52.2). Settings › MODELS
 * shows its state and device; "Create stems" uses it for real separation when it
 * is ready.
 */
import { create } from 'zustand';
import { invoke, isNative } from '@/bridge/juce';
import { log } from '@/log/log';
import { setStemsModel, usePrefs, type StemsModel } from '@/persist/prefs';

export type StemEngineState = 'idle' | 'checking' | 'installing' | 'ready' | 'missing' | 'error' | 'unavailable';

export type StemsDevice = 'cuda' | 'mps' | 'cpu' | '';
const STEMS_DEVICES: readonly StemsDevice[] = ['cuda', 'mps', 'cpu'];

export interface LyricsModel { name: string; path: string; sha256: string }

export interface StemEngineStatus {
  state: StemEngineState;
  message: string;
  version: string;
  pythonPath: string;
  root: string;
  log: string;
  busy: boolean;
  exists: boolean;
  /** where Demucs runs, from the engine check: 'cuda' (NVIDIA), 'mps' (Apple), 'cpu'; '' before a check */
  stemsDevice: StemsDevice;
  /** the GPU's name when stemsDevice is 'cuda' */
  stemsGpu: string;
  /** the CUDA version PyTorch was built for ('' for the CPU build) */
  stemsCuda: string;
  /** why the stems stay on the CPU although a GPU is there ('' otherwise) */
  stemsNote: string;
  /** lyrics engine (faster-whisper) in the same environment: '' when missing */
  lyricsVersion: string;
  lyricsModelPath: string;
  lyricsModelSha256: string;
  /** CUDA devices the lyrics engine can use (0 = CPU only) */
  lyricsCuda: number;
  /** installed, hash-verified lyrics models */
  lyricsModels: LyricsModel[];
  /** install progress 0–1 and its stage (from the installer's phase markers) */
  progress: number;
  stage: string;
  /** EARSHOT [0.46.0] in the same environment: unknown until a check, installing while INSTALL EARSHOT runs */
  earshotState: EarshotState;
  earshotMessage: string;
  /** the probe's answer (Helpers/strukture_earshot.py --probe), null before the first check */
  earshot: EarshotProbe | null;
  earshotHome: string;
  /** DeFormer, the second way to make stems: ready once INSTALL DEFORMER has downloaded Meta's code and models */
  deformerState: DeformerState;
  deformerMessage: string;
}

export type DeformerState = 'missing' | 'installing' | 'ready' | 'error';
const DEFORMER_STATES: readonly DeformerState[] = ['missing', 'installing', 'ready', 'error'];

export type EarshotState = 'unknown' | 'missing' | 'installing' | 'ready' | 'error';

export interface EarshotProbe {
  version: string | null;
  pinned: string;
  models: boolean;
  missing: string[];
  home: string;
  python: string;
  decoder: string;
  error?: string;
}

interface Store extends StemEngineStatus { rev: number }

export const useStemEngine = create<Store>(() => ({
  state: isNative() ? 'idle' : 'unavailable', message: isNative() ? 'not checked yet' : 'stem separation runs in the desktop app',
  version: '', pythonPath: '', root: '', log: '', busy: false, exists: false, stemsDevice: '', stemsGpu: '', stemsCuda: '', stemsNote: '', lyricsVersion: '', lyricsModelPath: '', lyricsModelSha256: '', lyricsCuda: 0, lyricsModels: [], progress: 0, stage: '',
  earshotState: 'unknown', earshotMessage: '', earshot: null, earshotHome: '', deformerState: 'missing', deformerMessage: '', rev: 0,
}));

const EARSHOT_STATES: readonly EarshotState[] = ['unknown', 'missing', 'installing', 'ready', 'error'];

/** The probe as the host passed it on, or null when it is not one (an older host, a probe that never ran). */
export function readEarshotProbe(v: unknown): EarshotProbe | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const s = (x: unknown) => (typeof x === 'string' ? x : '');
  return {
    version: typeof o.version === 'string' && o.version ? o.version : null, pinned: s(o.pinned), models: o.models === true,
    missing: Array.isArray(o.missing) ? o.missing.map(String) : [], home: s(o.home), python: s(o.python), decoder: s(o.decoder),
    ...(typeof o.error === 'string' && o.error ? { error: o.error } : {}),
  };
}

let poll: ReturnType<typeof setInterval> | null = null;
let lastState = '';

function apply(s: Partial<StemEngineStatus> | null) {
  if (!s) return;
  const next: Partial<Store> = {
    state: (s.state as StemEngineState) || 'idle', message: s.message || '', version: s.version || '', pythonPath: s.pythonPath || '',
    root: s.root || '', log: s.log || '', busy: !!s.busy, exists: !!s.exists,
    stemsDevice: STEMS_DEVICES.includes(s.stemsDevice as StemsDevice) ? (s.stemsDevice as StemsDevice) : '',
    stemsGpu: String(s.stemsGpu || ''), stemsCuda: String(s.stemsCuda || ''), stemsNote: String(s.stemsNote || ''),
    lyricsVersion: s.lyricsVersion || '', lyricsModelPath: s.lyricsModelPath || '', lyricsModelSha256: s.lyricsModelSha256 || '',
    lyricsCuda: Number(s.lyricsCuda) || 0, lyricsModels: Array.isArray(s.lyricsModels) ? s.lyricsModels.filter((m) => m && m.name && m.sha256) : [],
    progress: Math.max(0, Math.min(1, Number(s.progress) || 0)), stage: String(s.stage || ''),
    earshotState: EARSHOT_STATES.includes(s.earshotState as EarshotState) ? (s.earshotState as EarshotState) : 'unknown',
    earshotMessage: String(s.earshotMessage || ''), earshot: readEarshotProbe(s.earshot), earshotHome: String(s.earshotHome || ''),
    deformerState: DEFORMER_STATES.includes(s.deformerState as DeformerState) ? (s.deformerState as DeformerState) : 'missing',
    deformerMessage: String(s.deformerMessage || ''),
  };
  const { earshotState: was, deformerState: deformerWas } = useStemEngine.getState();
  useStemEngine.setState((st) => ({ ...st, ...next, rev: st.rev + 1 }));
  if (was === 'installing' && next.earshotState !== 'installing') {
    if (next.earshotState === 'ready') log('info', 'mcp', `EARSHOT installed · ${next.earshotMessage}`);
    else log('error', 'mcp', `EARSHOT install · ${next.earshotMessage || next.earshotState}`);
  }
  if (deformerWas === 'installing' && next.deformerState !== 'installing') {
    if (next.deformerState === 'ready') log('info', 'stems', `DeFormer is ready · ${next.deformerMessage} · Settings › MODELS › Stems made by chooses it`);
    else log(next.deformerState === 'error' ? 'error' : 'warn', 'stems', `DeFormer · ${next.deformerMessage}`);
  }
  if (next.state !== lastState) {
    lastState = next.state || '';
    if (next.state === 'ready') {
      const where = stemsDeviceText({ stemsDevice: next.stemsDevice || '', stemsGpu: next.stemsGpu || '' }, usePrefs.getState().stemsOn);
      log('info', 'stems', `stem engine ready · ${next.version}${where ? ` · stems on the ${where}` : ''}${next.stemsDevice === 'cpu' && next.stemsNote ? ` (${next.stemsNote})` : ''}`);
    }
    else if (next.state === 'error') log('error', 'stems', `stem engine · ${next.message}`);
    else if (next.state === 'missing') log('warn', 'stems', `stem engine · ${next.message || 'not installed'} · Settings › MODELS › INSTALL STEM ENGINE`);
  }
  if (next.busy || next.state === 'checking' || next.state === 'installing') startPolling(); else stopPolling();
}

function startPolling() {
  if (poll) return;
  poll = setInterval(() => { void refreshStemEngine(); }, 1000);
}

function stopPolling() {
  if (poll) { clearInterval(poll); poll = null; }
}

export async function refreshStemEngine(): Promise<StemEngineStatus | null> {
  if (!isNative()) return null;
  try {
    const s = await invoke<StemEngineStatus>('stemEngineStatus', []);
    apply(s);
    return s;
  } catch (e) {
    log('warn', 'stems', `stem engine status · ${(e as Error).message}`);
    return null;
  }
}

/** Verify the environment (fast when already known). */
export async function checkStemEngine(): Promise<void> {
  if (!isNative()) return;
  try { apply(await invoke<StemEngineStatus>('stemEngineCheck', [])); } catch (e) { log('warn', 'stems', `stem engine check · ${(e as Error).message}`); }
}

export async function installStemEngine(): Promise<void> {
  if (!isNative()) { log('warn', 'stems', 'the stem engine installs inside the desktop app'); return; }
  log('info', 'stems', 'installing the stem engine (Python venv + Demucs; PyTorch for CUDA when an NVIDIA GPU passes a test separation, else the CPU one)…');
  try { apply(await invoke<StemEngineStatus>('stemEngineInstall', [])); } catch (e) { log('error', 'stems', `stem engine install · ${(e as Error).message}`); }
}

/** Settings › MCP › INSTALL EARSHOT [0.46.0]: earshot and its two listening models into the stem engine's environment. */
export async function installEarshot(): Promise<void> {
  if (!isNative()) { log('warn', 'mcp', 'EARSHOT installs inside the desktop app'); return; }
  if (useStemEngine.getState().state !== 'ready') { log('warn', 'mcp', 'EARSHOT needs the stem engine — Settings › MODELS › INSTALL STEM ENGINE first'); return; }
  log('info', 'mcp', 'installing EARSHOT (earshot 0.4.0 into the stem engine, then its listening models, about 1.1 GB)…');
  try { apply(await invoke<StemEngineStatus>('stemEngineInstallEarshot', [])); } catch (e) { log('error', 'mcp', `EARSHOT install · ${(e as Error).message}`); }
}

/** Settings › MODELS › INSTALL DEFORMER: Meta's code and its two models, from Meta's pages into the stem engine's folder. */
export async function installDeformer(): Promise<void> {
  if (!isNative()) { log('warn', 'stems', 'DeFormer installs inside the desktop app'); return; }
  if (useStemEngine.getState().state !== 'ready') { log('warn', 'stems', 'DeFormer needs the stem engine — Settings › MODELS › INSTALL STEM ENGINE first'); return; }
  log('info', 'stems', 'downloading DeFormer from Meta (about 800 MB)…');
  try {
    const r = await invoke<StemEngineStatus & { started?: boolean }>('stemEngineInstallDeformer', []);
    apply(r);
    if (r.started === false) log('warn', 'stems', 'DeFormer · the stem engine is busy with another install or check: try again when it is done');
  } catch (e) { log('error', 'stems', `DeFormer install · ${(e as Error).message}`); }
}

/** DeFormer runs on an NVIDIA GPU only. An engine that no check has named a device for yet gets the benefit of the doubt. */
export function deformerCanRun(s: Pick<StemEngineStatus, 'stemsDevice'>): boolean {
  return s.stemsDevice === 'cuda' || !s.stemsDevice;
}

/** Settings line for DeFormer: what is installed, or how to get it. */
export function deformerLine(s: StemEngineStatus = useStemEngine.getState()): { text: string; fg: string } {
  if (s.deformerState === 'installing') return { text: `INSTALLING ${Math.round((s.progress || 0) * 100)}% · ${s.stage || s.deformerMessage}`, fg: '#ffc94d' };
  if (s.state !== 'ready') return { text: '— needs the stem engine', fg: '#8a90a0' };
  if (!deformerCanRun(s)) return { text: 'NEEDS AN NVIDIA GPU · on a CPU a song takes hours', fg: '#8a90a0' };
  if (s.deformerState === 'ready') return { text: `READY · ${s.deformerMessage}`, fg: '#6ee7b7' };
  if (s.deformerState === 'error') return { text: `ERROR · ${s.deformerMessage}`, fg: '#f36f7c' };
  return { text: 'NOT INSTALLED · INSTALL DEFORMER adds it', fg: '#8a90a0' };
}

/** Settings line for EARSHOT: what is installed, or what is missing. */
export function earshotLine(s: StemEngineStatus = useStemEngine.getState()): { text: string; fg: string } {
  if (s.state === 'unavailable') return { text: 'desktop app only', fg: '#575d6d' };
  if (s.earshotState === 'installing') return { text: `INSTALLING ${Math.round((s.progress || 0) * 100)}% · ${s.stage || lastLogLine(s.log) || s.earshotMessage}`, fg: '#ffc94d' };
  if (s.state !== 'ready') return { text: '— needs the stem engine (Settings › MODELS › INSTALL STEM ENGINE)', fg: '#8a90a0' };
  const p = s.earshot;
  switch (s.earshotState) {
    case 'ready': return { text: `READY · earshot ${p?.version ?? ''} · models in ${p?.home || s.earshotHome} · decodes with ${p?.decoder || '—'}`, fg: '#6ee7b7' };
    case 'error': return { text: `ERROR · ${s.earshotMessage}`, fg: '#f36f7c' };
    case 'missing': return { text: p?.version ? `earshot ${p.version} · models NOT DOWNLOADED — INSTALL EARSHOT again with network access` : 'NOT INSTALLED · INSTALL EARSHOT adds it', fg: '#8a90a0' };
    default: return { text: 'not checked · RE-CHECK ENGINE in Settings › MODELS', fg: '#8a90a0' };
  }
}

export async function cancelStemEngine(): Promise<void> {
  if (!isNative()) return;
  try { apply(await invoke<StemEngineStatus>('stemEngineCancel', [])); } catch { /* ignore */ }
}

export function stemEngineReady(): boolean {
  return useStemEngine.getState().state === 'ready';
}

/**
 * Options for the native separation job when the managed engine is ready (null otherwise). `device` is the engine's
 * (GPU STEMS, 0.52.2) — 'cpu' when Settings › MODELS › Stems run on says CPU — and is left out before a check names
 * one, so Demucs chooses; the host runs a failed GPU separation again on the CPU. `model` is Settings › MODELS › Stems
 * made by: DeFormer when it is chosen, installed and has the NVIDIA GPU to run on, else Demucs.
 */
export function stemJobOptions(status: Pick<StemEngineStatus, 'state' | 'pythonPath' | 'stemsDevice'> & { deformerState?: DeformerState } = useStemEngine.getState(), stemsOn: 'auto' | 'cpu' = 'auto', model: StemsModel = 'demucs'): Record<string, unknown> | null {
  if (status.state !== 'ready' || !status.pythonPath) return null;
  const device = stemsOn === 'cpu' ? 'cpu' : status.stemsDevice;
  if (model !== 'demucs' && status.deformerState === 'ready' && device === 'cuda') return { backend: 'deformer', model, pythonPath: status.pythonPath, device };
  return { backend: 'demucs', model: 'htdemucs', allowModelDownload: true, pythonPath: status.pythonPath, ...(device ? { device } : {}) };
}

/** The stem splitters, as Settings › MODELS › Stems made by and the STEMS panel's header offer them. */
export const STEM_MODELS: readonly { v: StemsModel; name: string }[] = [
  { v: 'demucs', name: 'Demucs' }, { v: 'deformer-m', name: 'DeFormer · medium' }, { v: 'deformer-s', name: 'DeFormer · small' },
];

/** Choose what makes the stems from the next Create stems on, on this computer. */
export function chooseStemsModel(v: string): void {
  setStemsModel(v);
  log('info', 'stems', `stems made by → ${STEM_MODELS.find((m) => m.v === usePrefs.getState().stemsModel)!.name} from the next Create stems`);
}

/** What the next Create stems separates with, in words: 'Demucs' or 'DeFormer'. */
export function stemsMadeBy(): 'Demucs' | 'DeFormer' {
  const { stemsOn, stemsModel } = usePrefs.getState();
  return stemJobOptions(useStemEngine.getState(), stemsOn, stemsModel)?.backend === 'deformer' ? 'DeFormer' : 'Demucs';
}

/** Where the stems run, for Settings and the LOG: "GPU · NVIDIA GeForce RTX 5090 Laptop GPU", "CPU", "" before a check. */
export function stemsDeviceText(s: Pick<StemEngineStatus, 'stemsDevice' | 'stemsGpu'> = useStemEngine.getState(), stemsOn: 'auto' | 'cpu' = 'auto'): string {
  if (!s.stemsDevice) return '';
  if (s.stemsDevice === 'cpu') return 'CPU';
  const gpu = s.stemsDevice === 'mps' ? 'Apple GPU' : `GPU${s.stemsGpu ? ` · ${s.stemsGpu}` : ''}`;
  return stemsOn === 'cpu' ? `CPU (set in Stems run on; the engine has the ${gpu})` : gpu;
}

/** Human line for Settings. */
export function stemEngineLine(s: StemEngineStatus = useStemEngine.getState(), stemsOn: 'auto' | 'cpu' = 'auto'): { text: string; fg: string } {
  switch (s.state) {
    case 'ready': {
      const where = stemsDeviceText(s, stemsOn);
      return { text: `READY · ${s.version}${where ? ` · ${where}` : ''}${s.stemsDevice === 'cpu' && s.stemsNote ? ` — ${s.stemsNote}` : ''}`, fg: '#6ee7b7' };
    }
    case 'installing': return { text: `INSTALLING ${Math.round((s.progress || 0) * 100)}% · ${s.stage || lastLogLine(s.log) || s.message}`, fg: '#ffc94d' };
    case 'checking': return { text: 'CHECKING…', fg: '#ffc94d' };
    case 'error': return { text: `ERROR · ${s.message}`, fg: '#f36f7c' };
    case 'missing': return { text: 'NOT INSTALLED · stems fall back to analysis-derived strips', fg: '#8a90a0' };
    case 'unavailable': return { text: 'desktop app only', fg: '#575d6d' };
    default: return { text: s.exists ? 'installed · not verified' : 'not checked', fg: '#8a90a0' };
  }
}

export function lastLogLine(logText: string): string {
  const lines = (logText || '').split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.length ? lines[lines.length - 1].slice(0, 90) : '';
}

/** Model size rank for the automatic pick (large needs a GPU to be practical). */
const MODEL_RANK = ['faster-whisper-large-v3', 'faster-whisper-distil-large-v3', 'faster-whisper-medium', 'faster-whisper-small', 'faster-whisper-base', 'faster-whisper-tiny'];
/** CPU-only machines skip the full large-v3 and medium (minutes per song); the distilled large-v3 is the accurate CPU choice. */
const CPU_SKIP = new Set(['faster-whisper-large-v3', 'faster-whisper-medium']);

/**
 * The lyrics model to run: an explicit choice when it is installed, else the
 * best installed model — large-v3 only when CUDA is available, otherwise the
 * distilled large-v3 (English, ~6× faster), then small, then base.
 */
/** The wav2vec2 CTC aligner (forced alignment of pasted lyrics), when the installer put it in place. */
export function pickAligner(s: StemEngineStatus = useStemEngine.getState()): LyricsModel | null {
  return (s.lyricsModels || []).find((m) => /^wav2vec2/.test(m.name)) || null;
}

/** The models good enough to be heard beside the first one, best partner first. */
const SECOND_RANK = ['faster-whisper-large-v2', 'faster-whisper-large-v3', 'faster-whisper-distil-large-v3', 'faster-whisper-medium'];

/**
 * [0.66.0] A second model that listens to the song as well, on an NVIDIA card: two models mishear different words, so the
 * vote between their readings is right more often than either. Null on the CPU, beside a small model someone chose for
 * its speed, or when no other large one is installed.
 */
export function pickSecondLyricsModel(first: LyricsModel | null, s: StemEngineStatus = useStemEngine.getState()): LyricsModel | null {
  if (!first || !(s.lyricsCuda > 0) || !SECOND_RANK.includes(first.name)) return null;
  for (const name of SECOND_RANK) { const m = (s.lyricsModels || []).find((x) => x.name === name && x.name !== first.name && !!x.sha256); if (m) return m; }
  return null;
}

export function pickLyricsModel(choice = 'auto', s: StemEngineStatus = useStemEngine.getState()): LyricsModel | null {
  const models = (s.lyricsModels || []).filter((m) => !/^wav2vec2/.test(m.name));
  if (!models.length) {
    return s.lyricsModelSha256 ? { name: 'faster-whisper-base', path: s.lyricsModelPath, sha256: s.lyricsModelSha256 } : null;
  }
  if (choice && choice !== 'auto') { const m = models.find((x) => x.name === choice); if (m) return m; }
  const allowed = s.lyricsCuda > 0 ? MODEL_RANK : MODEL_RANK.filter((n) => !CPU_SKIP.has(n));
  for (const name of allowed) { const m = models.find((x) => x.name === name); if (m) return m; }
  return models[0];
}
