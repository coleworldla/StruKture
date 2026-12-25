/**
 * TIMECODE — 8 engine slots `{on, src, rate}` (project-wide). Inside the JUCE
 * host every slot drives its engine in the native TimecodeEngineManager
 * (generator, MTC, Art-Net, LTC, Pro DJ Link, StageLinQ — kTimecodeEngineCount
 * there is TC_ENGINE_COUNT here) so MTC / Art-Net outputs follow the transport;
 * the browser build keeps the prototype's local status model.
 */
import { create } from 'zustand';
import { invoke, isNative, onNativeEvent } from '@/bridge/juce';
import { useSettings } from '@/settings/settings';
import { FPS_TO_NATIVE, smpte, type FpsSel } from '@/time/smpte';
import { currentJumpCause, hasAudio, heardPosAt, now, pause, play, rate, rateIsUnity, seekTo, TC_DRIFT_SEC, transportOwner, useTransport, whenAudioHeard, withJumpCause, type TcJumpWhy } from './clock';
import { useApp } from '@/store/app';
import { FOLLOW_LEAD_MAX, followable, followTick, newFollowMem, TC_ADOPT_MS, tcAdoptVerdict, tcOffsetSec, type FollowMem, type TcAdoptVerdict } from './tcFollow';
import { backupOn } from './backupGate';
import { hostProblem } from './oscHost';
import { E, onActiveSong } from './state';
import { clockSong } from './transportReading';
import { clearLogOnce, log, logOnce } from '@/log/log';
import { markProjectDirty } from './projectStore';
import { parseLtcStatus, setLtcStatus } from './ltcStatus';
import { deckSyncEngaged } from './deckSyncState';
import { noteBridgeRtt } from './machineHealth';
import { runningFiller, useFillers } from './fillers';

/** the song the timecode outputs carry [0.59.9] (transportReading.ts) */
export { clockSong };

export interface TcEngine { on: boolean; src: string; rate: string; /** chase this incoming timecode: pick the song by its TC range and keep the playhead on it */ follow?: boolean }

/** Settings › TIMECODE › MTC output: StruKture's own port "StruKture MTC" [0.38.1] — made by StruKture on a Mac, a loopMIDI port of that name on Windows */
/** USER GUIDE › Timecode walkthrough › Set up timecode out, step by step — its anchor [0.38.1] */
export const TC_SETUP_GUIDE = 'set-up-timecode-out-step-by-step';

/** Open the USER GUIDE at the timecode setup checklist (Settings closes so the guide is in view). */
export function openTcSetupGuide(): void {
  void import('@/store/app').then((m) => m.useApp.getState().openSettings(false));
  void import('@/panels/UserGuide').then((m) => m.openUserGuide(TC_SETUP_GUIDE));
}

export const OWN_MTC_PORT = '@strukture';
export const OWN_MTC_NAME = 'StruKture MTC';
const onMac = () => typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent || '');
/** StruKture runs on a Mac (where it makes "StruKture MTC" itself) [0.39.0] */
export function isMacHost(): boolean { return onMac(); }
/** what the MTC output setting reads as for people */
export function mtcOutName(v: string | undefined): string {
  if (v === OWN_MTC_PORT) return `${OWN_MTC_NAME} (${onMac() ? 'StruKture\'s own port' : 'the loopMIDI port'})`;
  return !v || v === 'None' ? 'None' : v;
}
/** the MTC output choices: None, StruKture's own port, then the machine's ports (a loopMIDI "StruKture MTC" is the own one) */
export function mtcOutOptions(ports: { name: string }[], current: string): { v: string; name: string }[] {
  const named = ports.filter((p) => p.name.toLowerCase() !== OWN_MTC_NAME.toLowerCase()).map((p) => ({ v: p.name, name: p.name }));
  const opts = [{ v: 'None', name: 'None' }, { v: OWN_MTC_PORT, name: mtcOutName(OWN_MTC_PORT) }, ...named];
  if (current && !opts.some((o) => o.v === current)) opts.push({ v: current, name: `${current} (not found now)` });
  return opts;
}

export const TC_SRC_OPTS = ['Off', 'Generator', 'External CHOP', 'MTC (MIDI device)', 'LTC (audio in)', 'Art-Net', 'Pro DJ Link', 'StageLinQ'] as const;
export const TC_RATE_OPTS = ['23.976', '24', '25', '29.97 NDF', '29.97 DF', '30'] as const;

/** engine slots: DEFAULT_ENGINES, the TIMECODE panel and the native manager (kTimecodeEngineCount) all have this many */
export const TC_ENGINE_COUNT = 8;
const SLOTS = Array.from({ length: TC_ENGINE_COUNT }, (_, i) => i);

export const DEFAULT_ENGINES = (): TcEngine[] => [
  { on: true, src: 'Generator', rate: '30' }, { on: false, src: 'MTC', rate: '30' },
  { on: false, src: 'LTC', rate: '25' }, { on: false, src: 'Art-Net', rate: '25' },
  { on: false, src: 'Pro DJ Link', rate: '30' }, { on: false, src: 'StageLinQ', rate: '30' },
  { on: false, src: 'External CHOP', rate: '29.97 DF' }, { on: false, src: 'Off', rate: '30' },
];

export interface NativeEngineState { inputLocked: boolean; sourceState: string; timecode: string; currentSec: number; generatorRunning: boolean; /** native lastError (why not locked) */ error?: string; /** rate the engine runs at (LTC adopts the measured rate) */ rate?: string }

/**
 * One timecode output as the native manager reports it (TIMECODE OUT status lines) [0.38.0]. `resyncs`: how often the
 * output skipped ahead on its own to catch up (the host's timer stalled more than two frames — a locate is never one),
 * and how long ago the last one was (null = none) [0.40.0]; optional, 0 / null from an older host.
 */
export interface TcOutStat { state: string; sentCount: number; lastError: string; lastSentAgeMs: number | null; resyncs?: number; lastResyncAgeMs?: number | null }

/** LTC out of StruKture's audio engine as its callback last rendered it (timecodeSnapshot.ltcOutHealth) [0.40.0] */
export interface NativeLtcHealth {
  /** '' nothing rendered yet · 'none' no clock · 'silent' SILENT while stopped · 'hold' HOLD · 'running' · 'fallback' the device's silent block */
  clock: '' | 'none' | 'silent' | 'hold' | 'running' | 'fallback';
  /** the waveform minus the Generator's clock at the last running block, before its correction (ms) */
  errMs: number;
  /** its nudge (0.997 … 1.003) */
  speed: number;
  /** re-anchors of a waveform already running (a seek, a song change, a drift past 40 ms) */
  jumps: number;
  lastJumpAgeMs: number | null;
  lastJumpErrMs: number;
  lastBlockAgeMs: number | null;
}

const LTC_CLOCKS: readonly NativeLtcHealth['clock'][] = ['', 'none', 'silent', 'hold', 'running', 'fallback'];
const finiteOr = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const ageOrNull = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** timecodeSnapshot.ltcOutHealth as plain data; null when it is not an object (an older host) [0.40.0] */
export function parseLtcOutHealth(v: unknown): NativeLtcHealth | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const clock = LTC_CLOCKS.includes(o.clock as NativeLtcHealth['clock']) ? (o.clock as NativeLtcHealth['clock']) : '';
  return {
    clock, errMs: finiteOr(o.errMs, 0), speed: finiteOr(o.speed, 1), jumps: Math.max(0, Math.round(finiteOr(o.jumps, 0))),
    lastJumpAgeMs: ageOrNull(o.lastJumpAgeMs), lastJumpErrMs: finiteOr(o.lastJumpErrMs, 0), lastBlockAgeMs: ageOrNull(o.lastBlockAgeMs),
  };
}

/** a timecode answer slower than this cannot steer timecode out's drift correction [0.40.0] (= machineHealth.ts TC_SLOW_RTT_MS) */
export const TC_MAX_RTT_MS = 60;

/**
 * What the MTC and Art-Net services say of their own outputs (the snapshot's protocolStates) [0.39.0]. `mtc`: the MTC
 * port's state — 'error' stands while the port could not be opened or made, where the engine's out.mtc is rewritten at
 * every send ('online' on a tick with no quarter frame due, 'idle' under SILENT); '' = not reported. `artnet`: the
 * host:port Art-Net timecode goes to — the configure that set it sent a locate there, and so has every send since; null
 * = not reported.
 */
export interface TcOutServices { mtc: string; artnet: { host: string; port: number } | null }

interface TimecodeState {
  engines: TcEngine[];
  /** last native snapshot per slot (index 0 … TC_ENGINE_COUNT - 1) */
  native: (NativeEngineState | null)[];
  protocolStatus: string;
  /** the sending Generator's MTC / Art-Net outputs and the timecode it carries (null = none sending) */
  out: { engine: number; timecode: string; mtc: TcOutStat | null; artnet: TcOutStat | null } | null;
  outServices: TcOutServices;
  /** the native LTC out's own reading from the last snapshot (null = an older host, or the browser) and when it came (perf ms) [0.40.0] */
  nltcHealth: NativeLtcHealth | null;
  nltcHealthAt: number;
  rev: number;
}

export const useTimecode = create<TimecodeState>(() => ({ engines: DEFAULT_ENGINES(), native: SLOTS.map(() => null), protocolStatus: '', out: null, outServices: { mtc: '', artnet: null }, nltcHealth: null, nltcHealthAt: 0, rev: 0 }));

/** The engine that sends: the first switched-on Generator (only it carries MTC / Art-Net out). -1 = none. */
export function outputEngineIndex(engines: TcEngine[] = useTimecode.getState().engines): number {
  return engines.slice(0, TC_ENGINE_COUNT).findIndex((en) => en.on && en.src === 'Generator');
}

export function setEngines(engines: TcEngine[]): void {
  useTimecode.setState((s) => ({ engines, rev: s.rev + 1 }));
  void syncNative();
}

export function updateEngine(i: number, patch: Partial<TcEngine>): void {
  const engines = useTimecode.getState().engines.map((e, j) => (j === i ? { ...e, ...patch } : e));
  markProjectDirty('project');
  setEngines(engines);
}

/** input engines: anything that reports someone else's clock */
export function isInputEngine(en: Pick<TcEngine, 'src'>): boolean { return !/^(Generator|Off|External CHOP)$/.test(en.src); }

// ---------- the TIMECODE panel's tiles [0.59.0]: the show clock, and inputs that exist only while they are used ----------

/**
 * The sources + ADD INPUT offers, each once. External CHOP reads nothing natively, so it is no longer offered; a slot a
 * project already has switched on with it still shows as a tile.
 */
export const TC_INPUT_SRCS = ['LTC (audio in)', 'MTC (MIDI device)', 'Art-Net', 'Pro DJ Link', 'StageLinQ'] as const;

/** An engine's source under one name: a project stores 'MTC' / 'LTC' for the slots it came with. */
export function tcSrcName(src: string): string {
  return src === 'MTC' ? 'MTC (MIDI device)' : src === 'LTC' ? 'LTC (audio in)' : src;
}

/** The engines the panel shows as input tiles: every switched-on slot that is neither a Generator nor Off. */
export function inputTiles(engines: TcEngine[] = useTimecode.getState().engines): { en: TcEngine; i: number }[] {
  return engines.slice(0, TC_ENGINE_COUNT).map((en, i) => ({ en, i })).filter(({ en }) => en.on && en.src !== 'Generator' && en.src !== 'Off');
}

/**
 * The slot + ADD INPUT takes for a source: a switched-off slot already on that source (its frame rate is kept), else a
 * switched-off Off / External CHOP slot, else any switched-off slot that is not a Generator. -1 = every slot is in use.
 */
export function inputSlotFor(src: string, engines: TcEngine[] = useTimecode.getState().engines): number {
  const list = engines.slice(0, TC_ENGINE_COUNT);
  const off = (pred: (en: TcEngine) => boolean) => list.findIndex((en) => !en.on && pred(en));
  const same = off((en) => tcSrcName(en.src) === src);
  if (same >= 0) return same;
  const spare = off((en) => en.src === 'Off' || en.src === 'External CHOP');
  return spare >= 0 ? spare : off((en) => en.src !== 'Generator');
}

/**
 * + ADD INPUT: switch an engine on for `src` and return its slot — the slot that already reads it when one does, -1 when
 * every slot is in use (a LOG line says so). A new input never chases at once: FOLLOW starts off.
 */
export function addInputEngine(src: string): number {
  const engines = useTimecode.getState().engines;
  const has = engines.slice(0, TC_ENGINE_COUNT).findIndex((en) => en.on && tcSrcName(en.src) === src);
  if (has >= 0) return has;
  const i = inputSlotFor(src, engines);
  if (i < 0) { log('warn', 'timecode', `no free engine for ${src} · all ${TC_ENGINE_COUNT} are in use — remove an input first`); return -1; }
  updateEngine(i, tcSrcName(engines[i].src) === src ? { on: true, follow: false } : { on: true, src, follow: false });
  log('info', 'timecode', `ENG ${i + 1} · ${src} added · FOLLOW (or Auto-play) makes the transport chase it`);
  return i;
}

/** ✕ on an input tile: the engine is switched off and stops chasing; its source and frame rate stay for the next time. */
export function removeInputEngine(i: number): void {
  const en = useTimecode.getState().engines[i];
  if (!en || !en.on) return;
  updateEngine(i, { on: false, follow: false });
  log('info', 'timecode', `ENG ${i + 1} · ${tcSrcName(en.src)} removed`);
}

/**
 * The show clock runs: make sure a Generator is switched on (MTC, Art-Net timecode and a Mac's LTC go out from it) and
 * return its slot. A Generator that is switched off comes back on, else the first switched-off slot becomes one — the
 * order SHOW CHECK's SWITCH ON A GENERATOR names. -1 = every slot is switched on and none is a Generator.
 */
export function ensureShowClock(): number {
  const engines = useTimecode.getState().engines.slice(0, TC_ENGINE_COUNT);
  const sending = outputEngineIndex(engines);
  if (sending >= 0) return sending;
  const gen = engines.findIndex((en) => en.src === 'Generator' && !en.on);
  const off = engines.findIndex((en) => !en.on);
  if (gen >= 0) updateEngine(gen, { on: true });
  else if (off >= 0) updateEngine(off, { on: true, src: 'Generator' });
  else { log('warn', 'timecode', 'the show clock is off and every engine is in use · remove an input so timecode out has a clock'); return -1; }
  const i = gen >= 0 ? gen : off;
  log('info', 'timecode', `the show clock is switched on (ENG ${i + 1}) · timecode out sends from it`);
  return i;
}

/** Settings › TIMECODE › Auto-play: every switched-on input engine chases, whatever its FOLLOW chip says. */
export function autoPlayOn(): boolean { return !!useSettings.getState().set.tcAutoPlay; }

/** The engine as FOLLOW sees it: its own chip, or the Auto-play setting for any input engine. */
export function effectiveEngine(en: TcEngine): TcEngine { return autoPlayOn() && isInputEngine(en) ? { ...en, follow: true } : en; }

/** "ENG 1 · LTC (audio in) · LOCKED" / "no engine is switched on" — the Settings status line. */
export function tcChaseLine(): string {
  const { engines, native } = useTimecode.getState();
  const chasing = engines.slice(0, TC_ENGINE_COUNT).map((en, i) => ({ en: effectiveEngine(en), i })).filter(({ en }) => followable(en));
  if (!chasing.length) {
    const inputsOn = engines.some((en) => en.on && isInputEngine(en));
    return inputsOn ? 'no input chases · switch Auto-play on or press FOLLOW on an input\'s tile' : 'no input · TIMECODE panel: + ADD INPUT (LTC, MTC or Art-Net)';
  }
  return chasing.map(({ en, i }) => `ENG ${i + 1} · ${en.src} · ${native[i]?.inputLocked ? 'LOCKED' : native[i]?.sourceState === 'stopped' ? 'STOPPED' : (native[i]?.sourceState || 'waiting').toUpperCase()}`).join(' · ');
}

/**
 * An engine chases incoming timecode now (its FOLLOW chip, or Auto-play) — tcChaseLine's own condition. KEYFRAMES'
 * PgUp / PgDn then only move the view: a stray PageDown from a clicker must never seek the rig or break a chase.
 */
export function tcChasing(): boolean {
  const { engines } = useTimecode.getState();
  return engines.slice(0, TC_ENGINE_COUNT).some((en) => followable(effectiveEngine(en)));
}

/**
 * Timecode is chased NOW: an engine that chases (its FOLLOW chip, or Auto-play) has its input locked — the clock is
 * arriving (tcFollow runs the transport off it, or holds it after a pause by hand). tcChasing() is only the ARMED state.
 */
export function tcChaseLocked(): boolean {
  const { engines, native } = useTimecode.getState();
  return engines.slice(0, TC_ENGINE_COUNT).some((en, i) => !!native[i]?.inputLocked && followable(effectiveEngine(en)));
}

/** Kept for scripts: true when every switched-on input engine has its own FOLLOW chip on. */
export function followAllOn(): boolean {
  const on = useTimecode.getState().engines.filter((en) => en.on && isInputEngine(en));
  return on.length > 0 && on.every((en) => !!en.follow);
}

/** Switch FOLLOW on (or off) for every input engine — songs then start the moment their timecode begins. */
export function setFollowAll(on: boolean): void {
  const engines = useTimecode.getState().engines.map((en) => (isInputEngine(en) ? { ...en, follow: on } : en));
  markProjectDirty('project');
  setEngines(engines);
  log('info', 'timecode', on ? 'auto-play from timecode ON · every input engine chases the incoming clock (song TC offsets pick what plays)' : 'auto-play from timecode OFF');
}

const SRC_TO_NATIVE: Record<string, string> = {
  'Off': 'off', 'Generator': 'generator', 'External CHOP': 'off', 'MTC': 'mtc', 'MTC (MIDI device)': 'mtc', 'LTC': 'ltc', 'LTC (audio in)': 'ltc',
  'Art-Net': 'artnet', 'Pro DJ Link': 'pdj_link', 'StageLinQ': 'stagelinq',
};

function nativeRate(rate: string): string {
  return FPS_TO_NATIVE[rate as FpsSel] ?? '30';
}

export function isBeta(src: string): boolean { return src === 'Pro DJ Link' || src === 'StageLinQ'; }

/** Prototype status model: label, colour, confidence. Native lock overrides when available. */
export function engineStatus(en: TcEngine, native: NativeEngineState | null): { status: string; stFg: string; conf: number } {
  const on = en.on && en.src !== 'Off';
  const beta = isBeta(en.src);
  let status = !en.on ? 'OFF' : en.src === 'Off' ? 'IDLE' : en.src === 'Generator' ? 'RUNNING' : en.src === 'External CHOP' ? 'EXT FEED' : beta ? 'v0.3 · SCAN' : 'v0.2 · ARMED';
  let stFg = !on ? '#575d6d' : en.src === 'Generator' ? '#6ee7b7' : beta ? '#ffc94d' : '#7dd8ff';
  let conf = !on ? 0 : en.src === 'Generator' ? 1 : en.src === 'External CHOP' ? 0.8 : beta ? 0.5 : 0.3;
  if (on && native && en.src !== 'Generator' && en.src !== 'External CHOP') {
    if (native.inputLocked) { status = 'LOCKED'; stFg = '#6ee7b7'; conf = 1; }
    else if (native.sourceState === 'freewheel') { status = 'FREEWHEEL'; stFg = '#ffc94d'; conf = 0.6; }
    else if (native.sourceState === 'stopped') { status = 'STOPPED'; stFg = '#ffc94d'; conf = 0.5; }
    else if (/^LTC/.test(en.src) && native.sourceState === 'offline' && /CAPTURE/.test(native.error || '')) { status = 'NO CAPTURE'; stFg = '#ffc94d'; conf = 0.1; }
    else if (/^LTC/.test(en.src) && native.sourceState === 'offline' && /no LTC|no .*frames/.test(native.error || '')) { status = 'NO SIGNAL'; stFg = '#ffc94d'; conf = 0.2; }
    else if (native.sourceState === 'not implemented') { status = 'RESERVED'; stFg = '#575d6d'; conf = 0; }
    else if (native.sourceState === 'error') { status = 'ERROR'; stFg = '#f36f7c'; conf = 0; }
  }
  return { status, stFg, conf };
}

let syncing = false;
/** a change came while a configure was on its way: one more goes out once that one landed [0.64.0] */
let resync = false;
let lastSent = '';
/** reopenMtcOut: the configure goes out with the MTC output off, once */
let mtcClosed = false;
/** the Generator that sent last time (-1 = none): a newly switched-on one is put on the playhead */
let lastOutputEngine = -1;
let ltcWanted = false;

/**
 * LTC (audio in) rides on the REALTIME capture. When an engine asks for it and
 * nothing is capturing, arm the capture on the Settings › AUDIO input so the
 * timecode starts decoding without a trip to the REALTIME panel.
 */
async function armCaptureForLtc(): Promise<void> {
  const rt = await import('./realtime');
  if (rt.useRealtime.getState().capturing) return;
  // no device scan here: enumerating drivers can take minutes on some rigs; the saved
  // Settings › AUDIO choice names the device and the capture opens it directly
  const source = rt.adoptSettingsSource();
  const set = useSettings.getState().set;
  const name = rt.rtSourceOpts().find((o) => o.v === source)?.name || source;
  log('info', 'timecode', `LTC (audio in) needs the capture running · arming CAPTURE on ${name} · LTC channel ${set.ltcCh || '1'}`);
  const ok = await rt.startRealtimeCapture();
  if (!ok && !rt.useRealtime.getState().capturing) log('warn', 'timecode', 'capture is not live yet · if it never comes up, pick the input in Settings › AUDIO and press CAPTURE in the REALTIME panel');
}

/**
 * Push every slot into the native manager (no-op in the browser). Only the first switched-on Generator carries
 * the MTC / Art-Net timecode outputs: a second Generator would otherwise send a second stream to the same port.
 */
export async function syncNative(): Promise<void> {
  if (!isNative()) return;
  if (syncing) { resync = true; return; }
  const { engines } = useTimecode.getState();
  const S = useSettings.getState().set;
  const bpm = E.A?.bpm ?? 120;
  const outputEngine = outputEngineIndex(engines);
  const payload = engines.slice(0, TC_ENGINE_COUNT).map((en, i) => ({
    id: `eng_${i + 1}`,
    label: `ENG ${i + 1}`,
    enabled: en.on && en.src !== 'Off' && en.src !== 'External CHOP',
    source: SRC_TO_NATIVE[en.src] ?? 'off',
    // a Generator sends at the project frame rate (the rate the song TC offsets and the readout use) [0.38.0]
    smpteRate: nativeRate(en.src === 'Generator' ? S.fps : en.rate),
    // every engine carries the show clock: the generator runs at song position + the song's TC offset
    // (hours in), an input engine reads whatever the house clock says
    durationSec: 86400,
    bpm: Math.max(1, bpm),
    offsetSec: 0,
    outputs: { mtc: !mtcClosed && i === outputEngine && !!S.mtcOut && S.mtcOut !== 'None', artnetTimecode: i === outputEngine && !!S.anTcOut && hostProblem(S.anHost) === '' },
  }));
  const protocolSettings = {
    mtc: { inputDevice: S.mtcIn === 'None' ? '' : S.mtcIn, outputDevice: S.mtcOut === 'None' ? '' : S.mtcOut },
    artnet: { inputPort: Number(S.anIn) || 6454, host: (S.anHost ?? '').trim(), port: Number(S.anPort) || 6454, broadcast: !!S.anBc },
    ltc: { inputChannel: S.ltcCh === 'auto' || !S.ltcCh ? 0 : Math.max(1, Number(S.ltcCh) || 1) },
    output: { hold: S.tcHold !== false },
  };
  const key = JSON.stringify({ payload, protocolSettings });
  if (key === lastSent) return;
  syncing = true;
  try {
    // a Generator switched on starts at the show clock (not in the dedupe key: the position always moves)
    const startSeconds = generatorShowNow();
    await invoke('timecodeConfigure', [{ protocolSettings, engines: payload.map((e) => (e.source === 'generator' ? { ...e, startSeconds } : e)) }]);
    lastSent = key;
    // the host locates its Generator on every configure: a jump the operator's own setting made (the TIMECODE OUT dots) [0.40.0]
    if (outputEngine >= 0) genJump = { at: performance.now(), why: 'locate', errMs: 0 };
    if (outputEngine >= 0 && outputEngine !== lastOutputEngine) {
      generatorControl('seek', generatorShowNow());
      if (useTransport.getState().playing) generatorControl('play');
    }
    lastOutputEngine = outputEngine;
    const wantsLtc = payload.some((e) => e.enabled && e.source === 'ltc');
    if (wantsLtc && !ltcWanted) void armCaptureForLtc().catch((e: Error) => log('warn', 'timecode', `LTC capture · ${e.message}`));
    ltcWanted = wantsLtc;
  } catch (e) {
    log('warn', 'timecode', `native configure failed · ${(e as Error).message}`);
  } finally {
    syncing = false;
    if (resync) { resync = false; await syncNative(); }
  }
}

/** syncNative once a configure on its way has landed [0.63.1]: this one's own has gone out when it resolves. */
export async function syncNativeSettled(): Promise<void> {
  for (let i = 0; syncing && i < 50; i++) await new Promise((r) => setTimeout(r, 20));
  await syncNative();
}

let lastMtc = '';
/** The port MTC OUT comes back to after it was switched off, by its tile or by a new project (this run; '' = none yet). */
export function lastMtcOut(): string { return lastMtc; }
/** MTC OUT goes off: `port` is the one to come back to ('None' / '' = it was off, the kept one stays). */
export function noteMtcOutOff(port: string): void { if (port && port !== 'None') lastMtc = port; }

/**
 * RE-OPEN MTC PORT (SHOW CHECK) [0.39.0]: close the MTC output and open it again — what setting MTC output to None and
 * back does — without touching the setting. The host opens the port only when it is configured, so a port made (or
 * freed by another program) after StruKture set MTC up stays closed until then. Nothing is marked unsaved.
 */
export async function reopenMtcOut(): Promise<void> {
  // while a configure is on its way ours would only be asked for (syncNative): let it land first
  for (let i = 0; syncing && i < 50; i++) await new Promise((r) => setTimeout(r, 20));
  mtcClosed = true;
  lastSent = '';
  try { await syncNative(); } finally { mtcClosed = false; }
  lastSent = '';
  await syncNative();
  log('info', 'timecode', 'MTC output re-opened');
}

type GeneratorCmd = { id: string; action: 'play' | 'pause' | 'stop' | 'seek'; seconds?: number };
let generatorSink: ((cmd: GeneratorCmd) => void) | null = null;
/** Tests inject a sink for the generator commands; the app sends them to the native manager. */
export function setGeneratorSink(fn: ((cmd: GeneratorCmd) => void) | null): void { generatorSink = fn; }

/**
 * TIMECODE OUT dots [0.40.0]: the last time the frontend moved the Generator, and why ('locate' = a play, seek, song /
 * offset / lead / rate change or a configure; 'realign' = the drift correction; 'deck' / 'chase' = DECK SYNC's / TC
 * FOLLOW's re-seek; 'mirror' = a STANDBY's follower re-seeking onto the LIVE computer [0.43.0]; 'takeover' = this
 * computer took over — its held MTC / Art-Net outputs open where the Generator already runs, no seek [0.43.0]).
 * `at` = performance.now() ms; `errMs` = how far off it was (ms, + = it was ahead).
 */
export interface GeneratorJump { at: number; why: 'locate' | 'realign' | 'deck' | 'chase' | 'mirror' | 'takeover'; errMs: number }
let genJump: GeneratorJump | null = null;
export function lastGeneratorJump(): GeneratorJump | null { return genJump; }

/** BACKUP [0.43.0]: this computer took over — stamped for the TIMECODE OUT dots when a Generator runs here (nothing is sent). */
export function noteGeneratorTakeover(): void {
  if (outputEngineIndex() < 0) return;
  genJump = { at: performance.now(), why: 'takeover', errMs: 0 };
}

/**
 * Every drift re-align of the Generator so far [0.40.0], by the speed the music played at when it was made: `count` at
 * ×1.00 — a jump nobody asked for — and how far off the last one was (`lastErrMs`, ms, + = it was ahead); `steps` off
 * ×1.00 — a TEMPO or the DJ's pitch, the Generator running at ×1.00 and stepping to catch up — and the speed of the last
 * one (`stepRate`). Counted, not only stamped: the TIMECODE OUT dots' LOG lines name each one even when their sampler ran
 * less often than they came (a hidden window, a throttled timer) — lastGeneratorJump keeps only the newest jump, and the
 * speed may have changed since.
 */
export interface GeneratorRealigns { count: number; lastErrMs: number; steps: number; stepRate: number }
const REALIGNS0: GeneratorRealigns = { count: 0, lastErrMs: 0, steps: 0, stepRate: 1 };
let genRealigns: GeneratorRealigns = REALIGNS0;
export function generatorRealigns(): GeneratorRealigns { return genRealigns; }

/**
 * A Timecode lead change waits for its seek [0.40.0]: generatorShowAt carries the new lead at once, the Generator only once
 * the slider rests (the mirror's 150 ms trailing seek). Meanwhile the difference is the operator's move, never drift: the
 * drift check holds off and the TIMECODE OUT dots read "locating".
 */
let leadPending = false;
export function generatorLeadPending(): boolean { return leadPending; }

/** a clock.ts jump cause as the Generator's: a page stall is no Generator cause (it never moves the Generator); 'mirror' and 'takeover' pass [0.43.0] */
const genWhy = (why: TcJumpWhy): GeneratorJump['why'] => (why === 'stall' ? 'locate' : why);

/**
 * Mirror transport play/pause/seek into the native generator engines (`seconds` = show clock, real seconds). A seek or
 * play that went out is stamped `why` for the TIMECODE OUT dots (the command itself is unchanged).
 */
export function generatorControl(action: 'play' | 'pause' | 'stop' | 'seek', seconds?: number, why: GeneratorJump['why'] = 'locate', errMs = 0): void {
  if (!generatorSink && !isNative()) return;
  const { engines } = useTimecode.getState();
  let sent = false;
  engines.slice(0, TC_ENGINE_COUNT).forEach((en, i) => {
    if (!en.on || en.src !== 'Generator') return;
    const cmd: GeneratorCmd = { id: `eng_${i + 1}`, action, seconds };
    sent = true;
    if (generatorSink) { generatorSink(cmd); return; }
    invoke('timecodeGeneratorControl', [cmd]).catch(() => { /* logged natively */ });
  });
  if (sent && (action === 'seek' || action === 'play')) genJump = { at: performance.now(), why, errMs };
  if (sent && action === 'seek' && why === 'realign') {
    const r = rate();
    genRealigns = rateIsUnity(r) ? { ...genRealigns, count: genRealigns.count + 1, lastErrMs: errMs } : { ...genRealigns, steps: genRealigns.steps + 1, stepRate: r };
  }
}

/**
 * The show-clock value (real seconds) the generator engines carry for a song position: the
 * position plus the song's TC offset, scaled into the native engines' real-seconds domain
 * (29.97 NDF / 23.976 count 0.1 % slow). MTC / Art-Net out then read what the house clock reads:
 * `_TC_01150000` at 12.5 s in is 01:15:12:15.
 */
export function generatorShowSec(pos: number, song: { tcOffset?: string } | undefined, fpsSel: string): number {
  return Math.max(0, pos + tcOffsetSec(song?.tcOffset, fpsSel));
}

/**
 * The show clock the MTC / Art-Net generator should carry now: while playing, the music as HEARD (one output latency
 * behind the playhead) plus Settings › TIMECODE › Timecode lead — the same instant the LTC output carries — and the
 * playhead itself while stopped.
 */
function generatorShowNow(): number {
  return generatorShowAt(performance.now());
}

/**
 * FILLER [0.58.0]: the show clock the timecode outputs hold while a filler is the active entry — where the song before it
 * stood. A filler has no TC offset and no playhead of its own: carried as one, the outputs would jump to 00:00:00:00 and
 * an app chasing them would locate there. null = no filler took over yet (a show opened on one holds at 0).
 */
let fillerHoldSec: number | null = null;

/** songs.ts, right before a filler's switch (the playhead and the active entry are still the song's): hold that time. */
export function holdTimecodeForFiller(): void {
  fillerHoldSec = generatorShowNow();
}

/** project.ts, when a show closes for another: the next show's first filler holds where ITS song stood (or at 0), never here. */
export function forgetFillerTimecodeHold(): void {
  fillerHoldSec = null;
}

/**
 * The held show clock while a filler is the engine's entry, else null (and the hold is forgotten). The engine's, not the
 * row the set list highlights: a song still loading after a filler (or one with no audio to take over) leaves the filler
 * running, and the outputs hold until the song really takes the show. With no entry in the engine — PANIC stopped the
 * filler, its row stays the active one — the row: the hold stays, so the filler started again (or DECK SYNC's next one)
 * holds where the song stood too, never 00:00:00:00.
 */
export function fillerTimecodeHold(): number | null {
  const a = useApp.getState();
  const run = E.songId ? a.songs.find((s) => s.id === E.songId) : a.songs[a.activeSong];
  if (!run?.filler) { fillerHoldSec = null; return null; }
  return fillerHoldSec ?? 0;
}

/** generatorShowNow at a given wall time (performance.now ms): what the Generator should carry at that instant [0.40.0] */
export function generatorShowAt(wall: number): number {
  const held = fillerTimecodeHold();
  if (held !== null) return held;
  const a = useApp.getState();
  const S = useSettings.getState().set;
  const playing = useTransport.getState().playing;
  const pos = playing && hasAudio() ? heardPosAt(wall) + (Number(S.tcOutLeadMs) || 0) / 1000 : now();
  return generatorShowSec(pos, clockSong(a), S.fps);
}

/**
 * The timecode the outputs carry at wall time `wall`, as text [0.59.0]: generatorShowAt's own instant — the music as heard
 * plus the Timecode lead and the song's TC offset while it plays, the playhead while it stands, a filler's held frame —
 * at the project frame rate. The LTC OUT tile shows it for the page's LTC, which nothing reads back; MTC, Art-Net
 * timecode and a Mac's LTC show the Generator's own reading instead.
 */
export function outClockText(wall = performance.now()): string {
  return smpte(generatorShowAt(wall), useSettings.getState().set.fps);
}

/**
 * The sending Generator as the last timecode snapshot found it [0.40.0], with the poll's own stamps around the invoke:
 * `wantSec` is where it should have stood at the round trip's midpoint (generatorShowAt), so `currentSec − wantSec` is
 * its error to within half the round trip. null = no Generator sends, or no snapshot yet.
 */
export interface GeneratorSample {
  t0: number; t1: number; rttMs: number; currentSec: number; running: boolean; timecode: string; wantSec: number; playing: boolean;
  /**
   * the switched-on input engines of the same snapshot (their source, lock, clock) — one locked on StruKture's own output
   * measures it [0.40.0]. `chases`: the transport follows it (its FOLLOW chip, or Auto-play), so it reads the house clock
   * StruKture chases — never StruKture's own output.
   */
  inputs: { src: string; locked: boolean; currentSec: number; chases?: boolean }[];
}
let genSample: GeneratorSample | null = null;
export function lastGeneratorSample(): GeneratorSample | null { return genSample; }

/**
 * Mirror the transport into the generator engines: play = seek to the show clock + play, pause,
 * seek on a position change, seek on a song change (its offset changed). Changes are coalesced
 * per microtask, so a seek while playing (pause + play inside one call) is one seek, not a
 * stop / start on the MTC / Art-Net output. Drift against the transport's audio clock is
 * corrected by the poll (`startTimecodePolling`). Returns the unsubscribe.
 */
let playToken = 0;

export function startGeneratorMirror(): () => void {
  if (!generatorSink && !isNative()) return () => {};
  // the clock's song [0.59.9], not the row: a row picked while its audio decodes moves nothing until its reset
  const activeOf = () => clockSong();
  let basePlaying = useTransport.getState().playing;
  let basePos = useTransport.getState().posRev;
  let baseSong = activeOf()?.id;
  // what the Generator carries besides the position (bug (a) of 0.40.0: a TC offset edit, a Timecode lead change while
  // playing and a frame-rate change moved the time the outputs should carry, and nothing re-seeked the Generator)
  let baseOffset = activeOf()?.tcOffset ?? '';
  let baseFps = useSettings.getState().set.fps;
  let leadMoved = false;
  let leadTimer: ReturnType<typeof setTimeout> | null = null;
  let pending = false;
  let toggled = false; // a seek while playing is pause + play inside one call: playing ends where it began, the position moved
  // who moved the transport: a follower's re-seek (DECK SYNC 'deck', TC FOLLOW 'chase') or the operator's 'locate' [0.40.0]
  let pendingWhy: GeneratorJump['why'] = 'locate';
  const flush = () => {
    pending = false;
    const why = pendingWhy;
    pendingWhy = 'locate';
    const s = useTransport.getState();
    const act = activeOf();
    const song = act?.id;
    const offset = act?.tcOffset ?? '';
    const fps = useSettings.getState().set.fps;
    const moved = offset !== baseOffset || fps !== baseFps || (leadMoved && s.playing);
    const seeked = s.posRev !== basePos || (toggled && s.playing === basePlaying) || song !== baseSong || moved;
    if (s.playing !== basePlaying) {
      // play: the generator starts when the music is HEARD (a resuming audio device takes a few hundred ms) — until
      // then it stands, HOLD sending the frame it stands on
      if (s.playing) { const token = ++playToken; void whenAudioHeard().then(() => { if (token === playToken && useTransport.getState().playing) { generatorControl('seek', generatorShowNow(), why); generatorControl('play', undefined, why); } }); }
      else { playToken++; generatorControl('pause'); generatorControl('seek', generatorShowNow(), why); }
    } else if (seeked) {
      generatorControl('seek', generatorShowNow(), why);
    }
    basePlaying = s.playing;
    basePos = s.posRev;
    baseSong = song;
    baseOffset = offset;
    baseFps = fps;
    // the lead's own seek went out (or, stopped, none was needed): the outputs carry the lead the music is measured with
    if (leadMoved) leadPending = false;
    leadMoved = false;
    toggled = false;
  };
  const queue = () => { if (!pending) { pending = true; queueMicrotask(flush); } };
  const unsubT = useTransport.subscribe((s, prev) => {
    if (s.playing === prev.playing && s.posRev === prev.posRev) return;
    if (s.playing !== prev.playing) toggled = true;
    // synchronous inside the seek: a follower's withJumpCause is still in force here
    pendingWhy = genWhy(currentJumpCause());
    queue();
  });
  const unsubA = useApp.subscribe((s) => {
    const a = clockSong(s);
    if (a?.id !== baseSong || (a?.tcOffset ?? '') !== baseOffset) queue();
  });
  const unsubE = onActiveSong(() => { if (clockSong()?.id !== baseSong) queue(); });
  const unsubS = useSettings.subscribe((s, prev) => {
    if (s.set.fps !== prev.set.fps) queue();
    // a lead slider dragged: one seek once it rests (150 ms after the last move)
    if (s.set.tcOutLeadMs !== prev.set.tcOutLeadMs) {
      leadPending = true;
      if (leadTimer) clearTimeout(leadTimer);
      leadTimer = setTimeout(() => { leadTimer = null; leadMoved = true; queue(); }, 150);
    }
  });
  return () => { unsubT(); unsubA(); unsubE(); unsubS(); if (leadTimer) { clearTimeout(leadTimer); leadTimer = null; } leadPending = false; };
}

let lastGenCheckMs = 0;
/** the drift check's window: its quickest sample so far (the Generator's signed error, the round trip, when it came) */
let genWindow: { err: number; rttMs: number; t1: number } | null = null;
let slowWindows = 0;
let slowLogged = false;
let lastFastAt = -Infinity;

/**
 * How long ago StruKture's engine last answered the timecode poll quickly (≤ TC_MAX_RTT_MS) (ms; Infinity before the
 * first) — the TIMECODE OUT dots read "engine slow" after 10 s [0.40.0]. Every answer counts, whatever the Generator does:
 * one that stands answers as quickly as one that runs.
 */
export function generatorFastSampleAgeMs(nowMs = performance.now()): number { return nowMs - lastFastAt; }

/**
 * The Generator's drift check [0.40.0]. The Generator runs on the host's wall clock, the transport on the audio clock;
 * each poll compares the running Generators with where they should have stood at the round trip's midpoint and keeps
 * the quickest answer of each 2 s window. A quick one (≤ 60 ms) re-seeks a Generator more than 40 ms off; a window with
 * only slow answers is skipped once, after that the best slow one corrects past 40 ms plus half its round trip (so a
 * slow bridge never starves the correction), logged once. (X8, X45.)
 */
function genDriftCheck(native: (NativeEngineState | null)[], t0: number, t1: number): void {
  if (t1 - t0 <= TC_MAX_RTT_MS) lastFastAt = t1;
  if (!useTransport.getState().playing) { genWindow = null; return; }
  // a Timecode lead change waits for its seek: the want carries the new lead and the Generator not yet — the operator's
  // move, never drift. The window starts over once the seek went out (a full 2 s of answers after it)
  if (leadPending) { genWindow = null; lastGenCheckMs = performance.now(); return; }
  const ens = useTimecode.getState().engines;
  const want = genSample?.wantSec ?? generatorShowAt((t0 + t1) / 2);
  let err: number | null = null;
  for (let i = 0; i < native.length; i++) {
    const n = native[i];
    if (!n || !ens[i]?.on || ens[i].src !== 'Generator' || !n.generatorRunning) continue;
    const e = n.currentSec - want;
    if (err === null || Math.abs(e) > Math.abs(err)) err = e;
  }
  const rttMs = t1 - t0;
  // the Generator moved since (a locate, a re-seek, a correction): what was read before it is no error any more
  const moved = genJump?.at ?? -Infinity;
  if (genWindow && genWindow.t1 < moved) genWindow = null;
  // the quickest answer of the window (the newest of equally quick ones), none that straddles a move
  if (err !== null && t0 >= moved && (!genWindow || rttMs <= genWindow.rttMs)) genWindow = { err, rttMs, t1 };
  const nowMs = performance.now();
  if (nowMs - lastGenCheckMs <= 2000) return;
  lastGenCheckMs = nowMs;
  const best = genWindow;
  genWindow = null;
  if (!best) return;
  if (best.rttMs <= TC_MAX_RTT_MS) {
    slowWindows = 0;
    clearLogOnce('tc-gen-slow-bridge');
    if (slowLogged) { slowLogged = false; log('info', 'timecode', 'timecode out drift correction has quick answers again'); }
    if (Math.abs(best.err) > TC_DRIFT_SEC) generatorControl('seek', generatorShowAt(performance.now() + best.rttMs / 2), 'realign', Math.round(best.err * 1000));
    return;
  }
  slowWindows++;
  if (slowWindows < 2 || Math.abs(best.err) <= TC_DRIFT_SEC + best.rttMs / 2000) return;
  generatorControl('seek', generatorShowAt(performance.now() + best.rttMs / 2), 'realign', Math.round(best.err * 1000));
  if (logOnce('warn', 'timecode', 'tc-gen-slow-bridge', `timecode out drift correction works on slow answers · StruKture's engine took ${Math.round(best.rttMs)} ms to answer (it needs under ${TC_MAX_RTT_MS} ms) — the Generator is kept within ${Math.round(40 + best.rttMs / 2)} ms`)) slowLogged = true;
}

/** Test hook: the drift check and the Generator stamps start over [0.40.0] — its first window ends 2 s from now. */
export function resetGeneratorDriftForTest(): void {
  lastGenCheckMs = performance.now(); genWindow = null; slowWindows = 0; slowLogged = false; lastFastAt = -Infinity; genJump = null; genSample = null;
  genRealigns = REALIGNS0; leadPending = false;
  clearLogOnce('tc-gen-slow-bridge');
}

/**
 * Settings › AUDIO › TIMECODE OUTPUT check: with the timecode output cabled back into a capture
 * input (or the house LTC on it), the LTC an input engine reads against the playhead's show clock.
 */
export function tcLoopbackLine(): string {
  if (!useTransport.getState().playing) return '';
  const { engines, native } = useTimecode.getState();
  let inc: number | null = null;
  for (let i = 0; i < TC_ENGINE_COUNT; i++) {
    const en = engines[i];
    if (en?.on && isInputEngine(en) && native[i]?.inputLocked) { inc = native[i]!.currentSec; break; }
  }
  if (inc == null) return '';
  const ms = Math.round((generatorShowNow() - inc) * 1000);
  return `LTC at the capture input reads ${Math.abs(ms)} ms ${ms >= 0 ? 'behind' : 'ahead of'} the playhead`;
}

type NativeOutStat = { state?: string; sentCount?: number; lastError?: string; lastSentAgeMs?: number | null; enabled?: boolean; resyncs?: number; lastResyncAgeMs?: number | null };
interface NativeSnapshot { engines?: { id: string; inputLocked: boolean; sourceState: string; timecode: string; currentSec: number; generatorRunning: boolean; lastError?: string; smpteRate?: string; outputStats?: { mtc?: NativeOutStat; artnetTimecode?: NativeOutStat } }[]; protocolStatus?: string; protocolStates?: { ltc?: unknown; mtc?: { outputState?: unknown }; artnet?: { outputHost?: unknown; outputPort?: unknown } }; ltcOutHealth?: unknown }

function outStat(s: NativeOutStat | undefined): TcOutStat | null {
  if (!s || !s.enabled) return null;
  return {
    state: String(s.state || 'offline'), sentCount: Number(s.sentCount) || 0, lastError: String(s.lastError || ''), lastSentAgeMs: s.lastSentAgeMs == null ? null : Number(s.lastSentAgeMs),
    resyncs: Number(s.resyncs) || 0, lastResyncAgeMs: s.lastResyncAgeMs == null ? null : Number(s.lastResyncAgeMs),
  };
}

/** Art-Net timecode switched on with a host it cannot go to (being typed, a dot missing): syncNative holds it back, and it reads as that output's error [0.64.0] */
function artnetHeldBack(): TcOutStat | null {
  const S = useSettings.getState().set;
  const why = S.anTcOut && S.anHost ? hostProblem(S.anHost) : '';
  return why ? { state: 'error', sentCount: 0, lastError: why, lastSentAgeMs: null } : null;
}

function outServices(ps: NativeSnapshot['protocolStates']): TcOutServices {
  const a = ps?.artnet;
  return { mtc: typeof ps?.mtc?.outputState === 'string' ? ps.mtc.outputState : '', artnet: a && typeof a.outputHost === 'string' ? { host: a.outputHost, port: Number(a.outputPort) || 0 } : null };
}

let pollTimer: ReturnType<typeof setTimeout> | null = null;
const followMem: FollowMem[] = SLOTS.map(() => newFollowMem());
/** each locked slot's time at the last poll (NaN = not locked) */
const lastSec: number[] = SLOTS.map(() => NaN);

/**
 * What FOLLOW is told of a locked slot whose time stands still [0.64.0]: a master that pauses and keeps sending its frame,
 * a paused player. A locked clock that runs moves on every poll, so one that did not is a stopped clock, as LTC going
 * flat is: FOLLOW parks on its frame, and the operator plays and picks songs until it rolls. A song FOLLOW is still
 * loading comes first: it is parked on the frame once it is there.
 */
function heardByFollow(i: number, st: NativeEngineState | null, ready: boolean): NativeEngineState | null {
  const still = !!st?.inputLocked && st.currentSec === lastSec[i];
  lastSec[i] = st?.inputLocked ? st.currentSec : NaN;
  const m = followMem[i];
  if (!still || m.activating >= 0 || (m.engaged && !ready)) return st;
  return { ...st!, inputLocked: false, sourceState: 'stopped' };
}

/** TIMECODE › FOLLOW: chase the locked input engines (engine/tcFollow.ts) after every snapshot. */
export function runFollow(native: (NativeEngineState | null)[]): void {
  // DECK SYNC drives the transport: two chasers must never fight over the playhead
  if (deckSyncEngaged()) return;
  // BACKUP [0.43.0]: a STANDBY's transport is the LIVE computer's (the follower drives it) — FOLLOW and Auto-play stand
  // down, their memory kept for a takeover
  if (transportOwner() === 'mirror' && backupOn()) return;
  const engines = useTimecode.getState().engines;
  const app = useApp.getState();
  const io = {
    songs: app.songs, activeSong: app.activeSong, ready: app.ready, playing: useTransport.getState().playing, pos: now(),
    fpsSel: useSettings.getState().set.fps, nowMs: performance.now(),
    activate: (i: number) => { void import('./songs').then((m) => m.activateSong(i)); },
    // TC FOLLOW's re-seeks are stamped 'chase': the TIMECODE OUT dots tell them from the operator's own [0.40.0]
    seek: (t: number) => withJumpCause('chase', () => seekTo(t)), play, pause, log: (msg: string) => log('info', 'timecode', msg),
    // FILLER [0.58.0]: the filler running now — one the operator started holds FOLLOW until the clock reaches another song
    filler: (() => { const f = runningFiller(); const s = useFillers.getState(); return f ? { name: f.name, byHand: s.byHand, start: s.handStarts } : null; })(),
  };
  for (let i = 0; i < TC_ENGINE_COUNT; i++) {
    if (!engines[i]) continue;
    const en = effectiveEngine(engines[i]);
    const st = heardByFollow(i, native[i] ?? null, io.ready);
    if (slotFollows(i, en, native[i] ?? null, io.playing, io.nowMs)) followTick(i, en, st, io, followMem[i]);
  }
}

// ---------- BACKUP [0.43.0]: TC FOLLOW at a takeover ----------

/**
 * A computer that takes over may hear, on a chasing engine, the timecode the old LIVE computer sent — which stopped with
 * it — or, from now on, its own (its Art-Net input hears its own Art-Net out; R20). So each chasing slot proves itself
 * first: an Art-Net slot whose last sender was the other computer stands down at once; every other slot waits 2 s — a
 * lock lost meanwhile pauses nothing — and is adopted (FOLLOW engaged as the LIVE computer had it) when it is still
 * locked and, on Art-Net, not on this computer's own timecode; else it stands down. A slot stood down chases nothing until
 * its row changes (FOLLOW off and on, another source): the operator's word, not a guess.
 */
interface TcAdoption { untilMs: number; lead: number | null }
const adoption: (TcAdoption | null)[] = SLOTS.map(() => null);
/** the engine row a slot stood down on (its signature), null = it follows as usual */
const stoodDown: (string | null)[] = SLOTS.map(() => null);
/** whose Art-Net timecode the Art-Net input last heard ('peer' · 'self' · 'other' · ''), and what to say of a slot's verdict */
let adoptEars: { artnetTc: () => string; said: (slot: number, why: Exclude<TcAdoptVerdict, 'wait'> | 'adopted') => void } | null = null;
const engineSig = (en: TcEngine): string => `${en.on ? 1 : 0}|${en.src}|${en.follow ? 1 : 0}`;

/** what FOLLOW does with one slot this poll: chase (true), or leave the transport alone while it is proven or stood down */
function slotFollows(i: number, en: TcEngine, st: NativeEngineState | null, playing: boolean, nowMs: number): boolean {
  const down = stoodDown[i];
  if (down !== null) {
    if (down === engineSig(en)) return false;
    stoodDown[i] = null;                                  // the row changed: FOLLOW is the operator's again
  }
  const a = adoption[i];
  if (!a) return true;
  if (!followable(en)) { adoption[i] = null; return true; }
  const v = tcAdoptVerdict(en, st, adoptEars?.artnetTc() ?? '', nowMs, a.untilMs);
  if (v === 'wait') return false;
  adoption[i] = null;
  if (v !== 'adopt') { standDownSlot(i, en, v); return false; }
  // adopted: engaged as the LIVE computer had it, so a later stop of the clock pauses (and nothing re-seeks a running
  // transport); started only when the transport plays — a paused one chases the running clock, as FOLLOW does
  const m = followMem[i];
  m.engaged = true; m.started = playing; m.held = false; m.activating = -1; m.stopSeenMs = -1; m.driftPolls = 0;
  m.seekAtMs = nowMs; m.engagedAtMs = nowMs; m.lastT = st?.currentSec ?? NaN; m.lastChangeMs = nowMs;
  if (a.lead !== null) m.lead = Math.max(-FOLLOW_LEAD_MAX, Math.min(FOLLOW_LEAD_MAX, a.lead));
  adoptEars?.said(i, 'adopted');
  return true;
}

function standDownSlot(i: number, en: TcEngine, why: Exclude<TcAdoptVerdict, 'wait' | 'adopt'>): void {
  stoodDown[i] = engineSig(en);
  adoption[i] = null;
  const m = followMem[i];
  // nothing engaged: FOLLOW switched off later pauses nothing it did not start
  m.engaged = false; m.started = false; m.held = false; m.activating = -1; m.stopSeenMs = -1; m.driftPolls = 0;
  adoptEars?.said(i, why);
}

/**
 * BACKUP's tcfollow step at a takeover (backupFollow.ts): every chasing slot starts its 2 s proof; `live` is the LIVE
 * computer's FOLLOW memory (its learned leads), `artnetTc` whose Art-Net timecode the input last heard, `said` the LOG.
 */
export function adoptTcFollow(o: {
  live: readonly { slot: number; lead: number }[]; artnetTc: () => string;
  said: (slot: number, why: Exclude<TcAdoptVerdict, 'wait'> | 'adopted') => void; nowMs?: number;
}): void {
  const nowMs = o.nowMs ?? performance.now();
  adoptEars = { artnetTc: o.artnetTc, said: o.said };
  const engines = useTimecode.getState().engines;
  for (const i of SLOTS) {
    stoodDown[i] = null;
    adoption[i] = null;
    const en = engines[i] ? effectiveEngine(engines[i]) : null;
    if (!en || !followable(en)) continue;
    const live = o.live.find((x) => x.slot === i);
    adoption[i] = { untilMs: nowMs + TC_ADOPT_MS, lead: live && Number.isFinite(live.lead) ? live.lead : null };
    const v = tcAdoptVerdict(en, null, o.artnetTc(), nowMs, nowMs + TC_ADOPT_MS);
    if (v === 'peer') standDownSlot(i, en, v);
  }
}

/** A slot TC FOLLOW stood down on at a takeover (it chases nothing until its row changes). */
export function tcFollowStoodDown(slot: number): boolean { return stoodDown[slot] != null; }

/** BACKUP [0.43.0]: FOLLOW's memory of each chasing slot, as the LIVE computer's live state carries it. */
export function tcFollowMemory(): { slot: number; engaged: boolean; started: boolean; lead: number }[] {
  const engines = useTimecode.getState().engines;
  return SLOTS.flatMap((i) => (engines[i] && followable(effectiveEngine(engines[i]))
    ? [{ slot: i, engaged: followMem[i].engaged, started: followMem[i].started, lead: followMem[i].lead }] : []));
}

/** Tests: FOLLOW's memory, the takeover proofs and the stand-downs start over. */
export function resetTcFollowForTest(): void {
  for (const i of SLOTS) { followMem[i] = newFollowMem(); lastSec[i] = NaN; adoption[i] = null; stoodDown[i] = null; }
  adoptEars = null;
}

/** Tests: one slot's FOLLOW memory. */
export function tcFollowMemForTest(slot: number): FollowMem { return followMem[slot]; }

/** The incoming show time (real seconds) of the first chasing engine that is locked or stopped, else null. */
export function incomingShowSec(): number | null {
  const { engines, native } = useTimecode.getState();
  for (let i = 0; i < TC_ENGINE_COUNT; i++) {
    const en = engines[i] ? effectiveEngine(engines[i]) : null;
    const st = native[i];
    if (!en || !st || !followable(en)) continue;
    if (st.inputLocked || st.sourceState === 'stopped') return st.currentSec;
  }
  return null;
}

/** the project frame rate the song TC offsets are read at */
export function currentFps(): string { return useSettings.getState().set.fps; }

let lastPrefetchMs = 0;

/**
 * Poll the native snapshot and mirror lock state: 50 ms while an engine is
 * locked and chased, 100 ms while playing or chasing, 250 ms idle. Native
 * lock / stop transitions (strukture_timecode) trigger an immediate poll.
 */
export function startTimecodePolling(): () => void {
  if (!isNative()) return () => {};
  let polling = false;
  const poll = async () => {
    if (polling) return;
    polling = true;
    try {
      // the round trip, stamped around the invoke: machine health's ring and the Generator sample share these two stamps [0.40.0]
      const t0 = performance.now();
      const snap = await invoke<NativeSnapshot>('timecodeSnapshot', []);
      const t1 = performance.now();
      noteBridgeRtt('timecodeSnapshot', t0, t1);
      const native = SLOTS.map((i) => {
        const e = snap.engines?.find((x) => x.id === `eng_${i + 1}`);
        return e ? { inputLocked: !!e.inputLocked, sourceState: String(e.sourceState || ''), timecode: String(e.timecode || ''), currentSec: Number(e.currentSec) || 0, generatorRunning: !!e.generatorRunning, error: String(e.lastError || ''), rate: String(e.smpteRate || '') } : null;
      });
      // the store's rev (what panels subscribe to) moves only when something visible changed —
      // at 50 ms polls the seconds alone would re-render every panel twenty times a second
      const prev = useTimecode.getState();
      const visible = (n: NativeEngineState | null) => (n ? `${n.inputLocked ? 1 : 0}|${n.sourceState}|${n.timecode}|${n.error || ''}|${n.rate || ''}|${n.generatorRunning ? 1 : 0}` : '-');
      const oi = outputEngineIndex();
      const oe = oi >= 0 ? snap.engines?.find((x) => x.id === `eng_${oi + 1}`) : undefined;
      const out = oe ? { engine: oi, timecode: String(oe.timecode || ''), mtc: outStat(oe.outputStats?.mtc), artnet: artnetHeldBack() ?? outStat(oe.outputStats?.artnetTimecode) } : null;
      // the sending Generator against where it should have stood at the round trip's midpoint (the TIMECODE OUT dots) [0.40.0]
      const ensNow = useTimecode.getState().engines;
      const inputs = SLOTS.flatMap((i) => (ensNow[i]?.on && isInputEngine(ensNow[i]) && native[i] ? [{ src: ensNow[i].src, locked: native[i]!.inputLocked, currentSec: native[i]!.currentSec, chases: followable(effectiveEngine(ensNow[i])) }] : []));
      genSample = oe ? { t0, t1, rttMs: t1 - t0, currentSec: Number(oe.currentSec) || 0, running: !!oe.generatorRunning, timecode: String(oe.timecode || ''), wantSec: generatorShowAt((t0 + t1) / 2), playing: useTransport.getState().playing, inputs } : null;
      const outKey = (o: TimecodeState['out']) => (o ? `${o.engine}|${o.mtc?.state}|${o.mtc?.lastError}|${o.artnet?.state}|${o.artnet?.lastError}` : '-');
      const changed = native.some((n, i) => visible(n) !== visible(prev.native[i] ?? null)) || String(snap.protocolStatus || '') !== prev.protocolStatus || outKey(out) !== outKey(prev.out);
      useTimecode.setState((s) => ({ native, out, outServices: outServices(snap.protocolStates), protocolStatus: String(snap.protocolStatus || ''), nltcHealth: parseLtcOutHealth(snap.ltcOutHealth), nltcHealthAt: t1, rev: changed ? s.rev + 1 : s.rev }));
      if (snap.protocolStates && 'ltc' in snap.protocolStates) setLtcStatus(parseLtcStatus(snap.protocolStates.ltc));
      runFollow(native);
      genDriftCheck(native, t0, t1);
      // keep the next song decoded while a clock runs (a FOLLOW switch is then instant)
      if (performance.now() - lastPrefetchMs > 3000) {
        lastPrefetchMs = performance.now();
        const t = incomingShowSec();
        if (t != null && useApp.getState().ready) void import('./songs').then((m) => m.prefetchNextSong(t, currentFps())).catch(() => undefined);
      }
    } catch { /* bridge missing */ }
    polling = false;
    const { engines: ens, native: nat } = useTimecode.getState();
    const chasing = ens.some((en) => followable(effectiveEngine(en)));
    const engaged = ens.some((en, i) => followable(effectiveEngine(en)) && !!nat[i]?.inputLocked);
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = setTimeout(poll, engaged ? 50 : useTransport.getState().playing || chasing ? 100 : 250);
  };
  const unsubEvent = onNativeEvent('strukture_timecode', () => { void poll(); });
  void poll();
  return () => { if (pollTimer) clearTimeout(pollTimer); unsubEvent(); };
}
