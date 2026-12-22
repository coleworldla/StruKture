/**
 * AudioSlice plugin — VJLab's realtime stem analyzer as an external analyzer.
 *
 * Nothing of AudioSlice is bundled, launched or read: StruKture opens a UDP
 * port, and AudioSlice is asked (over its own localhost HTTP API, or by hand
 * in its Outputs tab) to send a fixed set of modulators there. Those arrive
 * through `oscIn` → `analyzers` as `ext:audioslice.*` lanes. With AudioSlice
 * closed, or this plugin off, the lanes read 0 and nothing else changes.
 *
 * The address vocabulary is StruKture's: `/audioslice/<stem>/<stream>` for the
 * per-stem lanes, `/audioslice/beat` · `/downbeat` · `/is_music`, and the
 * output group's tempo path `/audioslice/bpm`. Stems and streams follow the
 * indices AudioSlice's API documents (0 vocals … 14 model downbeat; 1 energy,
 * 2 pan, 3 onset, 4 spread, 5 pitch).
 */
import { create } from 'zustand';
import { invoke, isNative } from '@/bridge/juce';
import { log } from '@/log/log';
import { setAudioSlicePrefs, usePrefs } from '@/persist/prefs';
import { bumpAnalyzers, registerAnalyzer, type AnalyzerLane, type AnalyzerLaneKind, type AnalyzerPlugin } from '../analyzers';
import { closeOscReceiver, onOscIn, openOscReceiver, oscInRate, type OscInMsg } from '../oscIn';
import { readAudioSliceSettings, type AudioSliceSettings } from './audiosliceSettings';

export { AUDIOSLICE_DEFAULTS, readAudioSliceSettings, type AudioSliceSettings } from './audiosliceSettings';

// ---------- vocabulary ----------

export const AS_STEM = { vocals: 0, bass: 1, other: 2, drums: 3, kick: 4, snare: 5, hihat: 6, perc: 7, tom: 8, audio: 9, beat: 10, beat_ramp: 11, is_music: 12, model_beat: 13, model_downbeat: 14 } as const;
export const AS_STREAM = { energy: 1, pan: 2, onset: 3, spread: 4, pitch: 5 } as const;
export type AsStem = keyof typeof AS_STEM;
export type AsStream = keyof typeof AS_STREAM;

export const AS_PREFIX = '/audioslice';
export const AS_BPM_ADDR = `${AS_PREFIX}/bpm`;
export const AS_TEMPO_BEAT_ADDR = `${AS_PREFIX}/tempo/beat`;
export const AS_OUTPUT_NAME = 'StruKture';
/** one AudioSlice engine frame: 512 samples at 44.1 kHz */
export const AS_FRAME_MS = 11.6099;

/** AudioSlice's UI shows smoothing in ms; its API takes an EMA coefficient (1 = none). */
export function msToAlpha(ms: number): number {
  if (!Number.isFinite(ms) || ms <= 0) return 1;
  return AS_FRAME_MS / (ms + AS_FRAME_MS);
}

export interface AsLaneDef {
  key: string;
  name: string;
  color: string;
  kind: AnalyzerLaneKind;
  stem: AsStem;
  /** null = the stem's default stream (energy); beat / downbeat / is_music */
  stream: AsStream | null;
  addr: string;
  tier: 'core' | 'stereo';
  /** switch mode: one INT 1 per event (beats) instead of a level */
  switch?: boolean;
  smoothMs?: number;
  threshold?: number;
  alsoAddr?: string[];
}

const COLOR: Record<string, string> = {
  vocals: '#e8a94e', bass: '#ff8a3d', other: '#b48cff', drums: '#6ee7b7', kick: '#ff5c33', snare: '#ffc94d', hihat: '#7dd8ff', perc: '#a8aec0', tom: '#ff4d8f', audio: '#e8eaf0',
  beat: '#6ee7b7', downbeat: '#ffc94d', is_music: '#8a90a0',
};

const energy = (stem: AsStem, name: string = stem): AsLaneDef => ({ key: `${stem}.energy`, name, color: COLOR[stem], kind: 'level', stem, stream: 'energy', addr: `${AS_PREFIX}/${stem}/energy`, tier: 'core' });
const onset = (stem: AsStem, name: string): AsLaneDef => ({ key: `${stem}.onset`, name, color: COLOR[stem], kind: 'hit', stem, stream: 'onset', addr: `${AS_PREFIX}/${stem}/onset`, tier: 'core' });
const pitch = (stem: AsStem): AsLaneDef => ({ key: `${stem}.pitch`, name: `${stem} pitch`, color: COLOR[stem], kind: 'level', stem, stream: 'pitch', addr: `${AS_PREFIX}/${stem}/pitch`, tier: 'core', smoothMs: 30, threshold: 0.15 });
const stereo = (stem: AsStem, stream: 'pan' | 'spread'): AsLaneDef => ({ key: `${stem}.${stream}`, name: `${stem} ${stream}`, color: COLOR[stem], kind: 'level', stem, stream, addr: `${AS_PREFIX}/${stem}/${stream}`, tier: 'stereo' });

/**
 * The lane set StruKture asks AudioSlice for. Core: every stem's loudness,
 * the drum and mix onsets, vocal and bass pitch, beat, downbeat, is-music.
 * Stereo adds pan / spread where AudioSlice's signal matrix carries them.
 */
export const AS_LANES: readonly AsLaneDef[] = [
  energy('audio', 'mix'), energy('drums'), energy('kick'), energy('snare'), energy('hihat'), energy('tom'), energy('perc'),
  energy('bass'), energy('vocals'), energy('other'),
  onset('kick', 'kick hit'), onset('snare', 'snare hit'), onset('hihat', 'hihat hit'), onset('tom', 'tom hit'), onset('perc', 'perc hit'), onset('audio', 'mix hit'),
  pitch('vocals'), pitch('bass'),
  { key: 'beat', name: 'beat', color: COLOR.beat, kind: 'pulse', stem: 'beat', stream: null, addr: `${AS_PREFIX}/beat`, tier: 'core', switch: true, alsoAddr: [AS_TEMPO_BEAT_ADDR] },
  { key: 'downbeat', name: 'downbeat', color: COLOR.downbeat, kind: 'pulse', stem: 'model_downbeat', stream: null, addr: `${AS_PREFIX}/downbeat`, tier: 'core', switch: true },
  { key: 'is_music', name: 'is music', color: COLOR.is_music, kind: 'level', stem: 'is_music', stream: null, addr: `${AS_PREFIX}/is_music`, tier: 'core' },
  stereo('vocals', 'pan'), stereo('vocals', 'spread'), stereo('other', 'pan'), stereo('other', 'spread'),
  stereo('snare', 'pan'), stereo('snare', 'spread'), stereo('hihat', 'pan'), stereo('hihat', 'spread'),
];

export function audioSliceLanes(cfg: AudioSliceSettings): AsLaneDef[] {
  return AS_LANES.filter((l) => l.tier === 'core' || cfg.stereo);
}

export function laneByAddress(address: string): AsLaneDef | undefined {
  return AS_LANES.find((l) => l.addr === address || (l.alsoAddr || []).includes(address));
}

// ---------- settings ----------

let cachedRaw: unknown = Symbol('none');
let cached: AudioSliceSettings = readAudioSliceSettings(undefined);

/** Current settings, normalised; cached per prefs object so per-tick callers do not allocate. */
export function audioSliceSettings(): AudioSliceSettings {
  const raw = usePrefs.getState().audioslice;
  if (raw !== cachedRaw) { cachedRaw = raw; cached = readAudioSliceSettings(raw); }
  return cached;
}

export function setAudioSlice(patch: Partial<AudioSliceSettings>, label?: string): void {
  setAudioSlicePrefs({ ...audioSliceSettings(), ...patch });
  if (label) {
    const v = Object.values(patch)[0];
    log('info', 'audioslice', `${label} → ${typeof v === 'boolean' ? (v ? 'on' : 'off') : String(v)}`);
  }
}

// ---------- AudioSlice's HTTP API ----------

export interface AsModBody {
  path: string; sourceIndex: number; stemMode: number; enabled: boolean; name: string;
  rangeMin: number; rangeMax: number; switchMode: boolean; outputType: number;
  alpha?: number; envThreshold?: number;
}
export interface AsModulator extends Partial<AsModBody> { id: number; path: string }
export interface AsOutput {
  id: number; name: string; ipAddress: string; port: number;
  sendInterval?: number; sendBeat?: boolean; tempoPath?: string; tempoPayload?: string; beatPath?: string; beatPayload?: string;
  modulators: AsModulator[];
}
export interface AsOutputBody {
  protocol: number; name: string; ipAddress: string; port: number; sendInterval: number;
  sendBeat: boolean; tempoPath: string; tempoPayload: string; beatPath: string; beatPayload: string;
}

/** The modulator StruKture wants for a lane (create-time body; thresholds are AudioSlice's tuned defaults unless the lane sets one). */
export function modulatorFor(def: AsLaneDef): AsModBody {
  const body: AsModBody = {
    path: def.addr, sourceIndex: AS_STEM[def.stem], stemMode: def.stream ? AS_STREAM[def.stream] : AS_STREAM.energy,
    enabled: true, name: `${AS_OUTPUT_NAME} ${def.name}`, rangeMin: 0, rangeMax: 1,
    switchMode: !!def.switch, outputType: def.switch ? 1 : 0, alpha: msToAlpha(def.smoothMs || 0),
  };
  if (def.threshold != null) body.envThreshold = def.threshold;
  return body;
}

export function outputBody(listenPort: number): AsOutputBody {
  return { protocol: 0, name: AS_OUTPUT_NAME, ipAddress: '127.0.0.1', port: listenPort, sendInterval: 11, sendBeat: true, tempoPath: AS_BPM_ADDR, tempoPayload: '%BPMVAL%', beatPath: AS_TEMPO_BEAT_ADDR, beatPayload: 'NONE' };
}

const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : d);

function entries(raw: unknown): [string, Record<string, unknown>][] {
  if (Array.isArray(raw)) return raw.map((v, i) => [String((v as { id?: unknown })?.id ?? i), v as Record<string, unknown>]);
  if (raw && typeof raw === 'object') return Object.entries(raw as Record<string, unknown>).filter(([, v]) => v && typeof v === 'object') as [string, Record<string, unknown>][];
  return [];
}

/** `/outputs` (or `/state`) → a plain list; AudioSlice keys outputs and modulators by id, some builds return arrays. */
export function normalizeOutputs(raw: unknown): AsOutput[] {
  const root = raw && typeof raw === 'object' && 'outputs' in (raw as object) ? (raw as { outputs: unknown }).outputs : raw;
  return entries(root).map(([key, o]) => ({
    id: num(o.id, num(key, -1)),
    name: String(o.name ?? ''),
    ipAddress: String(o.ipAddress ?? o.ip ?? ''),
    port: num(o.port),
    sendInterval: o.sendInterval == null ? undefined : num(o.sendInterval),
    sendBeat: o.sendBeat == null ? undefined : !!o.sendBeat,
    tempoPath: o.tempoPath == null ? undefined : String(o.tempoPath),
    tempoPayload: o.tempoPayload == null ? undefined : String(o.tempoPayload),
    beatPath: o.beatPath == null ? undefined : String(o.beatPath),
    beatPayload: o.beatPayload == null ? undefined : String(o.beatPayload),
    modulators: entries(o.modulators).map(([mk, m]) => ({
      ...(m as Partial<AsModBody>),
      id: num(m.id, num(mk, -1)),
      path: String(m.path ?? ''),
      sourceIndex: m.sourceIndex == null ? undefined : num(m.sourceIndex),
      stemMode: m.stemMode == null ? undefined : num(m.stemMode),
      switchMode: m.switchMode == null ? undefined : !!m.switchMode,
      outputType: m.outputType == null ? undefined : num(m.outputType),
      enabled: m.enabled == null ? undefined : !!m.enabled,
      rangeMin: m.rangeMin == null ? undefined : num(m.rangeMin),
      rangeMax: m.rangeMax == null ? undefined : num(m.rangeMax),
    })),
  }));
}

export interface AsPlan {
  /** the StruKture output group already in AudioSlice, if any */
  output: AsOutput | null;
  createOutput?: AsOutputBody;
  patchOutput?: Partial<AsOutputBody>;
  createMods: AsModBody[];
  patchMods: { id: number; body: Partial<AsModBody>; path: string }[];
  /** modulators already right */
  unchanged: number;
  /** modulators on our group that are not ours (left alone) */
  foreign: number;
}

const isLoopback = (ip: string) => /^(127\.0\.0\.1|localhost|::1|0\.0\.0\.0)$/i.test(ip.trim());

/**
 * What CONFIGURE has to do, from AudioSlice's current outputs: find (or plan)
 * the StruKture group, create the missing lane modulators, and fix the
 * identity of ones whose stem / stream / switch / range drifted. Thresholds
 * and smoothing tuned in AudioSlice's own UI are left as they are, and
 * modulators StruKture did not ask for are never touched.
 */
export function planAudioSlice(outputs: AsOutput[], listenPort: number, lanes: AsLaneDef[]): AsPlan {
  const byName = outputs.find((o) => o.name.trim().toLowerCase() === AS_OUTPUT_NAME.toLowerCase());
  const byPort = outputs.find((o) => isLoopback(o.ipAddress) && o.port === listenPort);
  const output = byName || byPort || null;
  const plan: AsPlan = { output, createMods: [], patchMods: [], unchanged: 0, foreign: 0 };
  const wantOut = outputBody(listenPort);
  if (!output) { plan.createOutput = wantOut; }
  else {
    const patch: Partial<AsOutputBody> = {};
    if (!isLoopback(output.ipAddress) || output.port !== listenPort) { patch.ipAddress = '127.0.0.1'; patch.port = listenPort; }
    if (output.sendBeat !== undefined && !output.sendBeat) patch.sendBeat = true;
    if (output.tempoPath !== undefined && output.tempoPath !== AS_BPM_ADDR) { patch.tempoPath = AS_BPM_ADDR; patch.tempoPayload = '%BPMVAL%'; }
    if (Object.keys(patch).length) plan.patchOutput = patch;
  }
  const have = new Map<string, AsModulator>();
  for (const m of output?.modulators || []) if (m.path) have.set(m.path, m);
  const ours = new Set(lanes.map((l) => l.addr));
  for (const m of output?.modulators || []) if (!m.path || !ours.has(m.path)) plan.foreign += 1;
  for (const def of lanes) {
    const want = modulatorFor(def);
    const cur = have.get(def.addr);
    if (!cur) { plan.createMods.push(want); continue; }
    const body: Partial<AsModBody> = {};
    if (cur.sourceIndex !== undefined && cur.sourceIndex !== want.sourceIndex) body.sourceIndex = want.sourceIndex;
    if (cur.stemMode !== undefined && cur.stemMode !== want.stemMode) body.stemMode = want.stemMode;
    if (cur.switchMode !== undefined && cur.switchMode !== want.switchMode) body.switchMode = want.switchMode;
    if (cur.outputType !== undefined && cur.outputType !== want.outputType) body.outputType = want.outputType;
    if (cur.enabled !== undefined && !cur.enabled) body.enabled = true;
    if (cur.rangeMin !== undefined && Math.abs(cur.rangeMin - 0) > 1e-6) body.rangeMin = 0;
    if (cur.rangeMax !== undefined && Math.abs(cur.rangeMax - 1) > 1e-6) body.rangeMax = 1;
    if (Object.keys(body).length) plan.patchMods.push({ id: cur.id, body, path: def.addr });
    else plan.unchanged += 1;
  }
  return plan;
}

/** Text for the manual route: what to enter in AudioSlice's Outputs tab without the API. */
export function audioSliceManualSetup(cfg: AudioSliceSettings): string {
  const lines = [
    `AudioSlice › Outputs › + output group`,
    `  name ${AS_OUTPUT_NAME} · host 127.0.0.1 · port ${cfg.listenPort} · send interval 11 ms`,
    `  tempo path ${AS_BPM_ADDR} (payload %BPMVAL%) · beat path ${AS_TEMPO_BEAT_ADDR}`,
    `  modulators — stem · stream → OSC path:`,
  ];
  for (const l of audioSliceLanes(cfg)) {
    const stream = l.stream ?? 'energy';
    const extra = [l.switch ? 'switch ON · INT' : '', l.smoothMs ? `smoothing ${l.smoothMs} ms` : '', l.threshold != null ? `threshold ${l.threshold}` : ''].filter(Boolean).join(' · ');
    lines.push(`  ${l.stem} · ${stream} → ${l.addr}${extra ? `   (${extra})` : ''}`);
  }
  return lines.join('\n');
}

// ---------- live status ----------

export interface AudioSliceStatus {
  /** null until the first check */
  reachable: boolean | null;
  checkedAt: number;
  error: string;
  hearing: boolean;
  level: number;
  bpm: number;
  beatInBar: number;
  beatsPerBar: number;
  clock: string;
  keepingUp: boolean;
  isMusic: boolean;
  /** the StruKture output group as AudioSlice reports it */
  ourOutput: { id: number; port: number; lanes: number; expected: number; packets: number } | null;
  busy: boolean;
  lastAction: string;
  /** why the listen port could not be opened ('' = it is open, or the plugin is off) */
  rxError: string;
  /** last OSC message from AudioSlice on the page clock */
  lastOscAt: number;
  rev: number;
}

export const useAudioSlice = create<AudioSliceStatus>(() => ({
  reachable: null, checkedAt: 0, error: '', hearing: false, level: 0, bpm: 0, beatInBar: 0, beatsPerBar: 4, clock: '', keepingUp: true, isMusic: false,
  ourOutput: null, busy: false, lastAction: '', rxError: '', lastOscAt: -1e9, rev: 0,
}));

const patchStatus = (p: Partial<AudioSliceStatus>) => useAudioSlice.setState((s) => ({ ...s, ...p, rev: s.rev + 1 }));

const CLOCK: Record<number, string> = { 1: 'none', 2: 'tracker', 3: 'metronome', 4: 'Ableton Link', 5: 'OSC' };

/** `/api/v1/state` → the status fields (tolerant of missing blocks). */
export function parseAudioSliceState(json: unknown): Partial<AudioSliceStatus> {
  const j = (json && typeof json === 'object' ? json : {}) as { audio?: Record<string, unknown>; tempo?: Record<string, unknown>; engine?: Record<string, unknown> };
  const a = j.audio || {};
  const t = j.tempo || {};
  const e = j.engine || {};
  return {
    hearing: !!a.hearingAudio,
    level: num(a.inputLevel),
    bpm: num(t.bpm),
    beatInBar: num(t.beatInBar),
    beatsPerBar: num(t.beatsPerBar, 4) || 4,
    clock: CLOCK[num(t.clockSource)] || String(t.clockSource ?? ''),
    isMusic: num(t.isMusic) >= 0.5 || t.isMusic === true,
    keepingUp: e.modelKeepingUp == null ? true : !!e.modelKeepingUp,
  };
}

function friendly(err: string, port: string): string {
  if (/refused|failed|timed out|timeout|ECONN|unreachable|not reach/i.test(err) || !err) return `not reachable on 127.0.0.1:${port} — is AudioSlice running with its HTTP API on? (AudioSlice › Advanced settings)`;
  return err;
}

async function asRequest<T>(cfg: AudioSliceSettings, method: string, path: string, body?: unknown): Promise<T> {
  const url = `http://127.0.0.1:${cfg.apiPort}/api/v1${path}`;
  const headers: Record<string, string> = {};
  if (cfg.token) headers.Authorization = `Bearer ${cfg.token}`;
  let status = 0;
  let text = '';
  if (isNative()) {
    const r = await invoke<{ ok?: boolean; status?: number; body?: string; error?: string } | null>('httpRequest', [{ method, url, body: body === undefined ? '' : JSON.stringify(body), headers, timeoutMs: 4000 }]);
    status = num(r?.status);
    text = typeof r?.body === 'string' ? r.body : '';
    if (!status) throw new Error(friendly(r?.error || '', cfg.apiPort));
  } else {
    let res: Response;
    try {
      res = await fetch(url, { method, headers: { ...headers, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(4000) });
    } catch (e) { throw new Error(friendly((e as Error).message, cfg.apiPort)); }
    status = res.status;
    text = await res.text();
  }
  if (status === 401) throw new Error('AudioSlice wants its API token (AudioSlice › Advanced settings) — paste it into Settings › PLUGINS');
  if (status < 200 || status >= 300) throw new Error(`AudioSlice answered ${status} for ${method} ${path}${text ? ' · ' + text.slice(0, 160) : ''}`);
  if (!text) return {} as T;
  try { return JSON.parse(text) as T; } catch { return { raw: text } as unknown as T; }
}

// every mutation briefly parks AudioSlice's output thread, so writes are serialised and spaced (their own client does the same)
const WRITE_GAP_MS = 120;
let writeChain: Promise<unknown> = Promise.resolve();
let lastWriteAt = 0;
function asWrite<T>(cfg: AudioSliceSettings, method: string, path: string, body?: unknown): Promise<T> {
  const run = async () => {
    const wait = WRITE_GAP_MS - (Date.now() - lastWriteAt);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    try { return await asRequest<T>(cfg, method, path, body); } finally { lastWriteAt = Date.now(); }
  };
  const result = writeChain.then(run, run);
  writeChain = result.then(() => undefined, () => undefined);
  return result;
}

let pollCount = 0;

/** Ask AudioSlice how it is doing (Settings › PLUGINS status, REALTIME block). */
export async function refreshAudioSliceStatus(withOutputs = false): Promise<void> {
  const cfg = audioSliceSettings();
  try {
    const state = await asRequest<unknown>(cfg, 'GET', '/state');
    const parsed = parseAudioSliceState(state);
    let ourOutput = useAudioSlice.getState().ourOutput;
    const wantOutputs = withOutputs || !ourOutput || pollCount % 4 === 0;
    pollCount += 1;
    if (wantOutputs) {
      const outs = normalizeOutputs(await asRequest<unknown>(cfg, 'GET', '/outputs'));
      const plan = planAudioSlice(outs, Number(cfg.listenPort), audioSliceLanes(cfg));
      const stateOuts = normalizeOutputs(state);
      const packets = plan.output ? num((stateOuts.find((o) => o.id === plan.output!.id) as unknown as { packetsSent?: unknown } | undefined)?.packetsSent) : 0;
      ourOutput = plan.output ? { id: plan.output.id, port: plan.output.port, lanes: plan.unchanged + plan.patchMods.length, expected: audioSliceLanes(cfg).length, packets } : null;
    }
    patchStatus({ ...parsed, reachable: true, error: '', checkedAt: performance.now(), ourOutput });
  } catch (e) {
    patchStatus({ reachable: false, error: (e as Error).message, checkedAt: performance.now(), ourOutput: null });
  }
}

/**
 * CONFIGURE AUDIOSLICE: make AudioSlice send StruKture's lane set to the
 * listen port — create the StruKture output group if it is missing, add the
 * missing modulators, repair drifted ones. Idempotent; the user's own outputs
 * and any extra modulators on ours are left alone. Not for mid-show: every
 * write interrupts AudioSlice's OSC for a moment.
 */
export async function configureAudioSlice(): Promise<string> {
  const cfg = audioSliceSettings();
  const listenPort = Number(cfg.listenPort);
  patchStatus({ busy: true, lastAction: 'configuring…' });
  try {
    const outs = normalizeOutputs(await asRequest<unknown>(cfg, 'GET', '/outputs'));
    const lanes = audioSliceLanes(cfg);
    const plan = planAudioSlice(outs, listenPort, lanes);
    let outId = plan.output?.id ?? null;
    const done: string[] = [];
    if (plan.createOutput) {
      const r = await asWrite<{ id?: unknown }>(cfg, 'POST', '/outputs', plan.createOutput);
      outId = num(r?.id, -1);
      if (outId < 0) {
        const again = normalizeOutputs(await asRequest<unknown>(cfg, 'GET', '/outputs'));
        outId = planAudioSlice(again, listenPort, lanes).output?.id ?? -1;
      }
      if (outId < 0) throw new Error('AudioSlice created the output group but did not report its id');
      done.push(`output group "${AS_OUTPUT_NAME}" → 127.0.0.1:${listenPort}`);
    } else if (plan.patchOutput && outId != null) {
      try { await asWrite(cfg, 'PATCH', `/outputs/${outId}`, plan.patchOutput); done.push(`output group updated (${Object.keys(plan.patchOutput).join(', ')})`); }
      catch (e) { log('warn', 'audioslice', `output group not updated · ${(e as Error).message} — set host 127.0.0.1 port ${listenPort} by hand in AudioSlice › Outputs`); }
    }
    for (const body of plan.createMods) {
      await asWrite(cfg, 'POST', `/outputs/${outId}/modulators`, body);
    }
    for (const p of plan.patchMods) {
      await asWrite(cfg, 'PATCH', `/outputs/${outId}/modulators/${p.id}`, p.body);
    }
    if (plan.createMods.length) done.push(`${plan.createMods.length} modulator${plan.createMods.length === 1 ? '' : 's'} added`);
    if (plan.patchMods.length) done.push(`${plan.patchMods.length} repaired`);
    if (plan.unchanged) done.push(`${plan.unchanged} already right`);
    if (plan.foreign) done.push(`${plan.foreign} other modulator${plan.foreign === 1 ? '' : 's'} on the group left alone`);
    const summary = done.length ? done.join(' · ') : 'nothing to do — AudioSlice already sends every lane';
    log('info', 'audioslice', `configured · ${summary}`);
    if (!cfg.on) setAudioSlice({ on: true }, 'AudioSlice lanes');
    patchStatus({ busy: false, lastAction: summary });
    await refreshAudioSliceStatus(true);
    return summary;
  } catch (e) {
    const msg = (e as Error).message;
    log('error', 'audioslice', `configure · ${msg}`);
    patchStatus({ busy: false, lastAction: `failed · ${msg}`, reachable: /not reachable/.test(msg) ? false : useAudioSlice.getState().reachable, error: msg });
    return `failed · ${msg}`;
  }
}

/** One line for the REALTIME block and Settings › PLUGINS. */
export function audioSliceStatusLine(nowMs = performance.now()): { text: string; fg: string } {
  const cfg = audioSliceSettings();
  const st = useAudioSlice.getState();
  if (!cfg.on) return { text: 'OFF', fg: '#575d6d' };
  if (nowMs - st.lastOscAt < 2000) {
    const bits = [`LIVE · ${oscInRate(nowMs)}/s`];
    if (st.bpm > 0) bits.push(`${st.bpm.toFixed(1)} BPM`);
    if (st.reachable && !st.hearing) bits.push('AudioSlice hears no audio');
    if (st.reachable && !st.keepingUp) bits.push('AudioSlice is falling behind');
    return { text: bits.join(' · '), fg: '#6ee7b7' };
  }
  if (st.rxError) return { text: `${st.rxError}: pick another port`, fg: '#f36f7c' };
  if (st.reachable) {
    if (!st.ourOutput) return { text: 'CONNECTED · not configured — Settings › PLUGINS › CONFIGURE AUDIOSLICE', fg: '#ffc94d' };
    const bits = [`CONNECTED · ${st.ourOutput.lanes}/${st.ourOutput.expected} lanes set up · waiting for OSC on ${cfg.listenPort}`];
    if (!st.hearing) bits.push('AudioSlice hears no audio');
    return { text: bits.join(' · '), fg: '#ffc94d' };
  }
  if (st.reachable === false) return { text: `WAITING · ${st.error || 'AudioSlice not running'}`, fg: '#ffc94d' };
  return { text: `LISTENING on UDP ${cfg.listenPort}`, fg: '#8a90a0' };
}

// ---------- the plugin ----------

function toLane(def: AsLaneDef): AnalyzerLane {
  return { key: def.key, name: def.name, color: def.color, kind: def.kind, addr: def.addr, alsoAddr: def.alsoAddr, hint: `${def.stem} · ${def.stream ?? 'event'}` };
}

export const audioSlicePlugin: AnalyzerPlugin = {
  id: 'audioslice',
  slug: 'as',
  name: 'AudioSlice',
  enabled: () => audioSliceSettings().on,
  lanes: () => audioSliceLanes(audioSliceSettings()).map(toLane),
  status: () => audioSliceStatusLine(),
};

registerAnalyzer(audioSlicePlugin);

// BPM arrives on the output group's tempo path; everything under /audioslice marks the feed as live
function onMessages(msgs: OscInMsg[]): void {
  let bpm = -1;
  let seen = -1e9;
  for (const m of msgs) {
    if (!m.address.startsWith(AS_PREFIX)) continue;
    seen = Math.max(seen, m.at);
    if (m.address === AS_BPM_ADDR) { const v = m.args.find((a) => typeof a === 'number' || (typeof a === 'string' && Number.isFinite(Number(a)))); if (v != null) bpm = Number(v); }
  }
  if (seen > -1e9) useAudioSlice.setState((s) => ({ ...s, lastOscAt: seen, ...(bpm > 0 ? { bpm } : {}) }));
}

// ---------- lifecycle ----------

const AS_RX_LABEL = 'audioslice';
let synced: { on: boolean; port: number } | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let feedUnsub: (() => void) | null = null;

function setPolling(on: boolean): void {
  if (on && !pollTimer) { pollTimer = setInterval(() => { void refreshAudioSliceStatus(); }, 2500); void refreshAudioSliceStatus(true); }
  if (!on && pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}

/** Apply the settings: open / move / close the receiver, start or stop the status poll. */
export async function syncAudioSlice(): Promise<void> {
  const cfg = audioSliceSettings();
  const port = Number(cfg.listenPort);
  if (!feedUnsub) feedUnsub = onOscIn(onMessages);
  if (!synced || synced.on !== cfg.on || synced.port !== port) {
    if (synced?.on && (!cfg.on || synced.port !== port)) await closeOscReceiver(synced.port, AS_RX_LABEL);
    let rxError = '';
    if (cfg.on) {
      const r = await openOscReceiver(port, AS_RX_LABEL);
      if (!r.ok) rxError = r.error || `could not open UDP ${port}`;
      if (r.ok) log('info', 'audioslice', `listening for AudioSlice on UDP ${port} · ${audioSliceLanes(cfg).length} lanes`);
      else log('error', 'audioslice', `could not listen on UDP ${port} · ${r.error} — pick another port in Settings › PLUGINS`);
    } else if (synced?.on) {
      log('info', 'audioslice', 'AudioSlice lanes off');
    }
    synced = { on: cfg.on, port };
    patchStatus({ rxError });
    setPolling(cfg.on);
  }
  bumpAnalyzers();
}

/** App boot: follow the prefs; returns the unsubscribe. */
export function bootAudioSlice(): () => void {
  let last = usePrefs.getState().audioslice;
  const unsub = usePrefs.subscribe((s) => { if (s.audioslice !== last) { last = s.audioslice; void syncAudioSlice(); } });
  void syncAudioSlice();
  return () => { unsub(); setPolling(false); };
}
