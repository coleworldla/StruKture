/**
 * TIMECODE OUT dots [0.40.0] — IN SYNC and 100 % SPEED per output (LTC, MTC, ART-NET), the two dots after each chip on
 * the TIMECODE panel's OUT line. IN SYNC: does StruKture send the music's position (the song as heard, plus the Timecode
 * lead and TC offset) within 40 ms — or why not. 100 % SPEED: does the music, and so the timecode, run at ×1.00.
 *
 * StruKture's side only (X30): the dots cannot see whether the receiver gets the timecode, or reads it at the same frame
 * rate and offset — unless an input engine locked on StruKture's own output reads it back (measured: 'input').
 *
 * The sampler (startTcHealth, every 250 ms while the window shows) is the only writer: it reads the stores once
 * (readTcInputs), judges the three outputs (judgeTcHealth, pure but for its own memory), writes useTcHealth and the LOG.
 * MCP and SHOW CHECK read passively (tcHealthOut, tcHealthSummary): the store while it is fresh, otherwise a judgement of
 * fresh inputs on a copy of the sampler's memory — no sample counted, no red held, nothing logged (X11, X28).
 *
 * Only Timecode.tsx, App.tsx, mcpTimecode.ts (by import()) and showCheckContext.ts (by import()) import this file.
 */
import { create } from 'zustand';
import { hasAudio, isScrubbing, musicHeard, now, rate, rateIsUnity, tcOutHealthNow, timecodeOutputState, useTransport, type PageLtcHealth, type TcJumpWhy } from './clock';
import { clockSong, generatorFastSampleAgeMs, generatorLeadPending, generatorRealigns, generatorShowSec, lastGeneratorJump, lastGeneratorSample, outputEngineIndex, TC_MAX_RTT_MS, useTimecode, type GeneratorJump, type GeneratorRealigns, type GeneratorSample, type NativeLtcHealth, type TcOutStat } from './timecode';
import { nativeLtcMode, useNativeLtc, type NativeLtcStatus } from './nativeLtc';
import { useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';
import { deckSyncEngaged, deckSyncPitchPercent } from './deckSyncState';
import { normalizeDeckSync } from '@/settings/deckSyncConfig';
import { normalizeSink, peekOutputDevices, useAudioOutput, type OutDevice } from './audioOutput';
import { smpte, tcFps } from '@/time/smpte';
import { isNative } from '@/bridge/juce';
import { clearLogOnce, log, logOnce, logRepeat } from '@/log/log';
import { recentPause } from './machineHealth';
import { deckReseekEverySec, fmtRate, tcStepEverySec } from './showChecks/util';
import type { ShowTcOut, TcDotState } from './showChecks/types';

export type { TcDotState };
export type TcOutId = 'ltc' | 'mtc' | 'artnet';
export interface TcDot { state: TcDotState; label: string; help: string }
export interface TcOutHealth {
  id: TcOutId;
  name: 'LTC' | 'MTC' | 'ART-NET';
  /** MTC / ART-NET without a native host (the browser): not rendered, left out of MCP */
  hidden: boolean;
  on: boolean;
  clock: 'page' | 'generator';
  /** errMs = the output minus the music (ms, + = ahead); since = perf ms this state began; rttMs = the bridge round trip it was timed across */
  sync: TcDot & { errMs: number | null; since: number; rttMs: number | null; measured: 'model' | 'input' };
  speed: TcDot & { rate: number };
  /** perf times of jumps nobody asked for, last 60 s */
  realigns: number[];
  /** perf times of DECK SYNC / TC FOLLOW re-seeks, last 60 s */
  reseeks: number[];
  /** the plain-words reason of a red IN SYNC (SHOW CHECK's — never a host's text), '' otherwise */
  reason: string;
  /** what the last jump nobody asked for was */
  lastRealign: 're-aligned' | 'skipped ahead' | '';
}
/** what the last sample read of the transport and the Generator (the MCP read's header) */
export interface TcHealthInfo { native: boolean; playing: boolean; rate: number; fps: string; hold: boolean; gen: number }

export const TC_HEALTH_MS = 250, TC_JUMP_HOLD_MS = 1000, TC_NO_POSITION_MS = 500, TC_SEND_STALE_MS = 500, TC_BAD_SAMPLES = 2,
  TC_START_MAX_MS = 1750 /* whenAudioHeard's 1.5 s + one sample */, TC_NO_READING_MS = 2000, TC_SLOW_ENGINE_MS = 10000, TC_REALIGN_WINDOW_MS = 60000, TC_RESEEK_STEADY_MS = 30000;
/** IN SYNC's threshold (ms): past it a follower shows a frame off (clock.ts TC_DRIFT_SEC) */
const THRESHOLD_MS = 40;

const IDS: readonly TcOutId[] = ['ltc', 'mtc', 'artnet'];
const NAME: Record<TcOutId, TcOutHealth['name']> = { ltc: 'LTC', mtc: 'MTC', artnet: 'ART-NET' };
const WHAT: Record<TcOutId, string> = { ltc: 'LTC', mtc: 'MTC', artnet: 'Art-Net timecode' };
const PLACE: Record<TcOutId, string> = { ltc: 'Settings › TIMECODE › LTC OUT', mtc: 'Settings › TIMECODE › MTC OUT', artnet: 'Settings › TIMECODE › ART-NET TIMECODE OUT' };
const OUT_WORDS: Record<TcOutId, ShowTcOut['what']> = { ltc: 'LTC out', mtc: 'MTC out', artnet: 'Art-Net timecode out' };

const SIDE = ' It sees StruKture\'s side only — not whether the receiver gets it, or reads it at the same frame rate and offset.';
const measuredSide = (what: string) => ` Measured at the input: an input engine locked on StruKture's own ${what} reads it back.`;
function clockSentence(id: TcOutId, nltc: boolean): string {
  if (id === 'ltc' && !nltc) return 'IN SYNC compares the LTC this page plays with the music as you hear it (plus the Timecode lead) — the check its own drift correction makes.';
  if (id === 'ltc') return 'IN SYNC compares the LTC StruKture\'s audio engine plays with the music as you hear it (plus the Timecode lead). It runs on the Generator, the clock MTC and Art-Net timecode carry.';
  return `IN SYNC compares the Generator's clock, which ${WHAT[id]} carries, with the music as you hear it (plus the Timecode lead). MTC, Art-Net timecode and StruKture's own LTC on a Mac share this one clock.`;
}
const OLDER_HOST = ' (This StruKture\'s audio engine does not report LTC\'s own position — the dot reads the Generator it follows.)';

/** IN SYNC labels that mean nothing goes out: 100 % SPEED stands down (idle —) */
const NOT_OUT = ['error', 'no timecode side', 'device gone', 'wrong device', 'not playing', 'not running', 'silent', 'device stopped', 'nothing sent'];
/** IN SYNC labels L5 logs once they stood 2 s */
const L5_LABELS = ['not running', 'nothing sent', 'not playing', 'silent', 'device stopped', 'device gone', 'wrong device', 'engine slow', 'holds another frame', 'no timecode side'];

// ---------- the inputs ----------

/** Everything the dots judge, as plain data (readTcInputs builds it from the stores; tests build it by hand). */
export interface TcHealthInput {
  /** inside the desktop app (isNative()) */
  native: boolean;
  /** LTC OUT goes through StruKture's audio engine (nativeLtcMode(): a Mac) */
  nltc: boolean;
  /** the window is hidden: the sampler skips */
  hidden: boolean;
  playing: boolean;
  /** the music of the play is heard (clock.ts musicHeard) */
  musicHeard: boolean;
  /** a song is loaded (hasAudio()) */
  hasSong: boolean;
  /** a press-drag scrub is moving the playhead */
  scrubbing: boolean;
  /** the exact transport rate (rate()) */
  rate: number;
  /** what sets it off ×1.00: DECK SYNC following the DJ's pitch, or TEMPO */
  rateCause: 'tempo' | 'deck';
  /** DECK SYNC's PITCH */
  deckPitch: boolean;
  /** the DJ's pitch (%) on the deck DECK SYNC drives from, null while it does not drive (deckSyncPitchPercent) */
  deckPitchPct: number | null;
  /** Settings › TIMECODE › When the transport stops: HOLD (true) or SILENT */
  hold: boolean;
  /** the project frame rate */
  fps: string;
  /** each output switched on in Settings */
  outs: Record<TcOutId, boolean>;
  /** the sending Generator (outputEngineIndex), −1 = none */
  gen: number;
  /** the page's LTC (null on a Mac) */
  page: PageLtcHealth | null;
  /** what the page's LTC plays for the active song (timecodeOutputState().mode) */
  pageMode: 'file' | 'generate' | null;
  /** the song's timecode side is loaded */
  pageHasTc: boolean;
  /** the LTC device could not be picked (useAudioOutput.tcError) */
  pageError: string;
  /** the LTC device last picked (useAudioOutput.tcSink, '' = never) */
  pageTcSink: string;
  /** the LTC device chosen is not among the outputs the system lists */
  pageDeviceGone: boolean;
  pageDeviceName: string;
  /** output id → name, from the last lists */
  deviceNames: Record<string, string>;
  genSample: GeneratorSample | null;
  genJump: GeneratorJump | null;
  /** the Generator's drift re-aligns so far, at ×1.00 and off it (the steps), each judged when it was made (generatorRealigns) */
  genRealigns: GeneratorRealigns;
  /** a Timecode lead change waits for the Generator's seek (generatorLeadPending) */
  leadPending: boolean;
  /** generatorFastSampleAgeMs() */
  fastAgeMs: number;
  mtc: TcOutStat | null;
  artnet: TcOutStat | null;
  /** the MTC service's own output state ('error' while the port could not be opened) */
  mtcService: string;
  nltcStatus: NativeLtcStatus | null;
  nltcHealth: NativeLtcHealth | null;
  nltcHealthAt: number;
  /** machine health: the longest page pause of the last 2 s (ms) */
  recentPauseMs: number;
  playheadSec: number;
  /** the show clock the Generator should hold while stopped */
  wantStoppedSec: number;
  playheadTc: string;
  /** the Generator's timecode (what it holds) */
  heldTc: string;
  /** the frame the page's HOLD loops, as a timecode ('' = none) */
  pageHeldTc: string;
  /** the Mac's LTC device as people read it */
  ltcDevice: string;
}

/** the LTC outputs the system listed at the last devicechange (peekOutputDevices — never asks a permission) */
let lastPeek: { devices: OutDevice[]; named: boolean } | null = null;

/** The only store reader: everything the dots judge, now. */
export function readTcInputs(nowMs: number): TcHealthInput {
  const S = useSettings.getState().set;
  const native = isNative();
  const nltc = nativeLtcMode();
  const app = useApp.getState();
  const act = clockSong(app); // the song the outputs carry [0.59.9]: the clock's, not a row still decoding
  const T = useTimecode.getState();
  const gen = outputEngineIndex(T.engines);
  const ts = timecodeOutputState();
  const ao = useAudioOutput.getState();
  const page = nltc ? null : tcOutHealthNow();
  const want = normalizeSink(S.tcOutDev);
  const deviceNames: Record<string, string> = {};
  for (const d of [...ao.devices, ...(lastPeek?.devices ?? [])]) if (d.id && d.name) deviceNames[d.id] = d.name;
  const pageDeviceGone = !nltc && !!S.tcOutOn && want !== 'default' && !!lastPeek?.named && !lastPeek.devices.some((d) => d.id === want);
  const pos = now();
  const fps = S.fps;
  const ds = normalizeDeckSync(S.deckSync);
  const engaged = deckSyncEngaged();
  const holdFrame = page?.holdFrame ?? null;
  return {
    native, nltc, hidden: typeof document !== 'undefined' && document.visibilityState === 'hidden',
    playing: useTransport.getState().playing, musicHeard: musicHeard(), hasSong: hasAudio(), scrubbing: isScrubbing(),
    rate: rate(), rateCause: engaged && ds.pitch ? 'deck' : 'tempo', deckPitch: ds.pitch, deckPitchPct: deckSyncPitchPercent(), hold: S.tcHold !== false, fps,
    outs: { ltc: !!S.tcOutOn, mtc: !!S.mtcOut && S.mtcOut !== 'None', artnet: !!S.anTcOut },
    gen, page, pageMode: ts.mode, pageHasTc: ts.hasTc, pageError: ao.tcError, pageTcSink: ao.tcSink,
    pageDeviceGone, pageDeviceName: deviceNames[want] || want, deviceNames,
    genSample: lastGeneratorSample(), genJump: lastGeneratorJump(), genRealigns: generatorRealigns(), leadPending: generatorLeadPending(), fastAgeMs: generatorFastSampleAgeMs(nowMs),
    mtc: T.out?.mtc ?? null, artnet: T.out?.artnet ?? null, mtcService: T.outServices.mtc,
    nltcStatus: useNativeLtc.getState().status, nltcHealth: T.nltcHealth, nltcHealthAt: T.nltcHealthAt,
    recentPauseMs: recentPause(nowMs, 2000),
    playheadSec: pos, wantStoppedSec: generatorShowSec(pos, act, fps), playheadTc: smpte(pos, fps, act?.tcOffset),
    heldTc: gen >= 0 ? T.native[gen]?.timecode || '' : '',
    pageHeldTc: holdFrame !== null ? smpte(holdFrame / tcFps(fps).fps, fps) : '',
    ltcDevice: S.tcOutNative || 'the default output',
  };
}

// ---------- the judge's memory ----------

interface SyncReading extends TcDot { errMs: number | null; rttMs: number | null; measured: 'model' | 'input'; reason: string }
interface OutMem {
  /** perf ms the output was seen switched on (−1 = off) */
  onAt: number;
  /** consecutive samples past the threshold */
  badRun: number;
  /** the native sample last counted (by its t1) */
  lastSampleT1: number;
  /** the last red reading and when (the red hold) */
  lastBad: { at: number; sync: SyncReading } | null;
  /** the last usable error (a quick native answer, or the page's own) */
  usable: { at: number; errMs: number; rttMs: number; measured: 'model' | 'input' } | null;
  shownState: TcDotState | '';
  since: number;
  realigns: number[];
  lastRealign: TcOutHealth['lastRealign'];
  reseeks: { at: number; why: 'deck' | 'chase' }[];
  /** what was already seen of each jump source (−1 = nothing yet) */
  seenResyncs: number;
  seenNltcJumps: number;
  seenGenJumpAt: number;
  seenPageJumpAt: number;
}
type TcEvent = { kind: 'gen-realign'; errMs: number; n: number } | { kind: 'resync'; id: 'mtc' | 'artnet' } | { kind: 'nltc-jump'; errMs: number };
/** The sampler's memory (plain data, so a passive read judges on a copy). */
export interface TcJudgeMem {
  out: Record<TcOutId, OutMem>;
  wasPlaying: boolean;
  /** perf ms the play began, and when its music was first heard (−1 = not yet) */
  playAt: number;
  heardAt: number;
  /** the page LTC context's clock two samples apart: when it stood still / was not running (−1 = it runs) */
  ctx: { time: number; wall: number; badSince: number; notRunningSince: number } | null;
  /** the host has sent the native LTC out's reading at least once */
  nltcSeen: boolean;
  /** the Generator's re-aligns and steps already seen (generatorRealigns().count / .steps) — counted, so a hidden window loses none (the steps: the sampler's L2, logSteps) */
  seenGenRealigns: number;
  seenGenSteps: number;
  /** what this judgement found that the LOG says (the sampler reads it; a passive read drops it) */
  events: TcEvent[];
}

const newOutMem = (): OutMem => ({
  onAt: -1, badRun: 0, lastSampleT1: -1, lastBad: null, usable: null, shownState: '', since: 0, realigns: [], lastRealign: '', reseeks: [],
  seenResyncs: -1, seenNltcJumps: -1, seenGenJumpAt: -1, seenPageJumpAt: -1,
});
export function newTcJudgeMem(): TcJudgeMem {
  return { out: { ltc: newOutMem(), mtc: newOutMem(), artnet: newOutMem() }, wasPlaying: false, playAt: 0, heardAt: -1, ctx: null, nltcSeen: false, seenGenRealigns: 0, seenGenSteps: 0, events: [] };
}
const cloneMem = (m: TcJudgeMem): TcJudgeMem => (typeof structuredClone === 'function' ? structuredClone(m) : JSON.parse(JSON.stringify(m)) as TcJudgeMem);

// ---------- words ----------

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const ms = (v: number) => Math.round(Math.abs(v));
const secs = (v: number) => Math.max(1, Math.round(v / 1000));
const aheadOf = (errMs: number) => (errMs >= 0 ? 'ahead of' : 'behind');
const pauseNote = (inp: TcHealthInput) => (inp.recentPauseMs >= 100 ? ` StruKture itself paused ${Math.round(inp.recentPauseMs)} ms just before.` : '');
/** a jump someone asked for: the operator's locate, a follower's re-seek, BACKUP's own [0.43.0] */
type AskedWhy = 'locate' | 'deck' | 'chase' | 'mirror' | 'takeover';
const CAUSE: Record<AskedWhy, string> = {
  locate: 'the playhead or a timecode setting moved', deck: 'DECK SYNC moved the playhead onto the deck', chase: 'TC FOLLOW moved the playhead onto the incoming clock',
  mirror: 'this STANDBY computer followed the LIVE computer\'s playhead', takeover: 'this computer took the show over',
};
const pct = (r: number) => Math.abs((r - 1) * 100).toFixed(2);
const signedPct = (r: number) => `${r >= 1 ? '+' : '−'}${pct(r)}`;
/** "A", "A and B", "A, B and C" */
const andList = (xs: string[]) => (xs.length <= 1 ? xs[0] ?? '' : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** SHOW CHECK's plain words for a red IN SYNC (never a host's text) */
function reasonOf(label: string, errMs: number | null, n = 0): string {
  if (/ ms off$/.test(label)) return `is ${ms(errMs ?? 0)} ms ${aheadOf(errMs ?? 0)} the music`;
  switch (label) {
    case 'not running': return 'carries a stopped clock while the music plays';
    case 'nothing sent': return `has sent nothing for ${n} s`;
    case 'not playing': return 'plays nothing while the music plays';
    case 'silent': return 'plays silence';
    case 'device stopped': return 'goes to a device that stopped taking audio';
    case 'device gone': return 'goes to a device that is not connected';
    case 'wrong device': return 'plays to another device than the one picked';
    case 'engine slow': return 'cannot be kept within 40 ms — StruKture\'s engine answers too slowly';
    case 'holds another frame': return 'holds another frame than the playhead\'s';
    case 'no timecode side': return 'has no timecode side for the active song';
    case 'error': return 'fails to send';
    case 'skipped ahead': return 'skipped ahead to catch up';
    case 're-aligned': return 'jumped to get back on the music';
    default: return '';
  }
}

/** the input engine sources that read each output back */
const INPUT_KIND: Record<TcOutId, readonly string[]> = { ltc: ['LTC (audio in)', 'LTC'], mtc: ['MTC (MIDI device)', 'MTC'], artnet: ['Art-Net'] };
/**
 * an input engine locked on StruKture's own output, from a quick sample: the output minus the music, ms. An engine the
 * transport chases (TC FOLLOW, Auto-play) reads the house clock StruKture follows, never its output: it measures nothing.
 */
function inputMeasure(id: TcOutId, gs: GeneratorSample | null): number | null {
  if (!gs || gs.rttMs > TC_MAX_RTT_MS) return null;
  const hit = gs.inputs.find((x) => INPUT_KIND[id].includes(x.src) && x.locked && !x.chases && Math.abs(x.currentSec - gs.wantSec) < 0.5);
  return hit ? (hit.currentSec - gs.wantSec) * 1000 : null;
}
/**
 * an input reading never hides StruKture's own error: with its own side (`model`) past the threshold and further off than
 * what the input reads, the model stands — a clock that is not StruKture's output reads closer, and so can an input path
 * whose latency happens to offset a Generator running ahead (which the drift correction moves back within 2 s anyway)
 */
const modelOutweighs = (model: number | null, viaInput: number, unc: number): boolean =>
  model !== null && Math.abs(model) - unc > THRESHOLD_MS && Math.abs(model) > Math.abs(viaInput);

/** when the play's music was heard — or, if it never was, when whenAudioHeard gave up (−1 = not yet) */
function heardRef(mem: TcJudgeMem, nowMs: number): number {
  if (mem.heardAt >= 0) return mem.heardAt;
  return nowMs - mem.playAt >= TC_START_MAX_MS ? mem.playAt + TC_START_MAX_MS : -1;
}
const settled = (mem: TcJudgeMem, nowMs: number) => { const h = heardRef(mem, nowMs); return h >= 0 && nowMs - h >= TC_NO_POSITION_MS; };

/** the Mac's LTC: its last own jump, and the Generator stamp within ±300 ms it belongs to (null = its own) */
function macJump(inp: TcHealthInput, nowMs: number): { at: number; ageMs: number; by: GeneratorJump | null; errMs: number } | null {
  const nh = inp.nltcHealth;
  if (!nh || nh.lastJumpAgeMs == null) return null;
  const at = inp.nltcHealthAt - nh.lastJumpAgeMs;
  const by = inp.genJump && Math.abs(inp.genJump.at - at) <= 300 ? inp.genJump : null;
  return { at, ageMs: nowMs - at, by, errMs: nh.lastJumpErrMs };
}

const PAGE0: PageLtcHealth = { on: false, branch: null, errMs: null, holdFrame: null, wantHoldFrame: null, jump: null, ctxState: null, ctxTime: null, sinkId: null, wantSink: 'default' };

// ---------- the judge ----------

/** Watch the page LTC context's clock while it should run: two samples ≥ 250 ms apart in which it moved under half the wall time, or a context not running. */
function trackCtx(nowMs: number, inp: TcHealthInput, mem: TcJudgeMem): void {
  const p = inp.page;
  const holding = !inp.playing && inp.hold && !!p && p.holdFrame !== null;
  const active = !!p && !inp.nltc && inp.outs.ltc && (inp.playing || holding) && (p.branch !== null || p.holdFrame !== null) && p.ctxTime !== null;
  if (!active || !p) { mem.ctx = null; return; }
  const t = p.ctxTime ?? 0;
  const c = mem.ctx;
  if (!c) { mem.ctx = { time: t, wall: nowMs, badSince: -1, notRunningSince: p.ctxState !== 'running' ? nowMs : -1 }; return; }
  if (p.ctxState !== 'running') { if (c.notRunningSince < 0) c.notRunningSince = nowMs; } else c.notRunningSince = -1;
  if (nowMs - c.wall >= 250) {
    const moved = t - c.time;
    if (moved < (nowMs - c.wall) / 2000) { if (c.badSince < 0) c.badSince = c.wall; } else c.badSince = -1;
    c.time = t;
    c.wall = nowMs;
  }
}

/** Keep each output's jump lists: the jumps nobody asked for (realigns) and the followers' re-seeks, 60 s. */
function trackJumps(id: TcOutId, nowMs: number, inp: TcHealthInput, mem: TcJudgeMem): void {
  const m = mem.out[id];
  const page = id === 'ltc' && !inp.nltc;
  if (page) {
    const j = inp.page?.jump;
    if (j && j.at !== m.seenPageJumpAt) {
      m.seenPageJumpAt = j.at;
      if (j.why === 'realign' || j.why === 'stall') { m.realigns.push(j.at); m.lastRealign = j.why === 'stall' ? 'skipped ahead' : 're-aligned'; }
      if (j.why === 'deck' || j.why === 'chase') m.reseeks.push({ at: j.at, why: j.why });
    }
  } else {
    const g = inp.genJump;
    if (g && g.at !== m.seenGenJumpAt) {
      m.seenGenJumpAt = g.at;
      // at a TEMPO or a DJ pitch off ×1.00 the re-aligns are the steps (tc-out-deck-pitch / pb-tempo-off say so)
      if (g.why === 'realign' && rateIsUnity(inp.rate)) { m.realigns.push(g.at); m.lastRealign = 're-aligned'; }
      if (g.why === 'deck' || g.why === 'chase') m.reseeks.push({ at: g.at, why: g.why });
    }
  }
  if (id === 'mtc' || id === 'artnet') {
    const st = id === 'mtc' ? inp.mtc : inp.artnet;
    const n = st?.resyncs;
    if (typeof n === 'number') {
      if (m.seenResyncs >= 0 && n > m.seenResyncs) {
        const at = st?.lastResyncAgeMs != null && inp.genSample ? inp.genSample.t1 - st.lastResyncAgeMs : nowMs;
        for (let k = m.seenResyncs; k < n; k++) m.realigns.push(at);
        m.lastRealign = 'skipped ahead';
        mem.events.push({ kind: 'resync', id });
      }
      m.seenResyncs = n;
    }
  }
  if (id === 'ltc' && inp.nltc && inp.nltcHealth) {
    const n = inp.nltcHealth.jumps;
    if (m.seenNltcJumps >= 0 && n > m.seenNltcJumps) {
      const mj = macJump(inp, nowMs);
      if (mj && !mj.by) {
        m.realigns.push(mj.at);
        m.lastRealign = 're-aligned';
        mem.events.push({ kind: 'nltc-jump', errMs: mj.errMs });
      }
    }
    m.seenNltcJumps = n;
  }
  m.realigns = m.realigns.filter((t) => nowMs - t <= TC_REALIGN_WINDOW_MS);
  m.reseeks = m.reseeks.filter((r) => nowMs - r.at <= TC_REALIGN_WINDOW_MS);
}

/**
 * The words of rule 17d: why DECK SYNC / TC FOLLOW keeps re-seeking — as it is, never a setting that is not so. The
 * dot's text before the CLOCK and SIDE sentences, read live from the re-seeks (L2d's one line says only what is so
 * however they come: reseekLogWhy).
 */
function reseekWords(re: Reseeks, what: string, inp: TcHealthInput): string {
  const { why, n } = re;
  if (why === 'deck') {
    const p = inp.deckPitchPct;
    // PITCH off and the deck off ×1.00: the ×1.00 music drifts 40 ms off it every deckReseekEverySec and is sought back.
    // Each re-seek puts it back on the deck, so drift never makes them come much quicker than that: re-seeks well under
    // half of it apart are the DJ's own jumps on the deck (a loop, hot cues), which PITCH on would not stop
    if (!inp.deckPitch && p !== null && deckReseekEverySec(p) * 1000 <= 2 * re.midMs) {
      const pc = `${p > 0 ? '+' : '−'}${Math.abs(p).toFixed(2)} %`;
      return `DECK SYNC seeks the music back onto the DJ's deck about every ${n} s — PITCH is off, so the music plays at ×1.00 while the deck plays at ${pc} — and ${what} jumps each time. Switch PITCH on in DECK SYNC: the music then follows the deck's speed${!inp.nltc ? ' and the LTC from this page with it' : ''}.`;
    }
    // PITCH on, or the deck at ×1.00 itself: the DJ's own jumps on the deck, or a drift past 40 ms
    return `DECK SYNC seeks the music back onto the DJ's deck about every ${n} s — the deck jumped (a loop, a hot cue, a search) or the music drifted 40 ms off it${inp.deckPitch ? ' (PITCH is on: the music follows the deck\'s speed)' : ''} — and ${what} jumps each time. Each re-seek is a DECK SYNC line in the LOG, with how far off it was.`;
  }
  if (!rateIsUnity(inp.rate)) {
    return `TC FOLLOW seeks the music back onto the incoming clock about every ${n} s — TEMPO is off ×1.00 (×${fmtRate(inp.rate)}) — and ${what} jumps each time. Set TEMPO back to ×1.00.`;
  }
  return `TC FOLLOW seeks the music back onto the incoming clock about every ${n} s — the incoming clock jumped (its sender located or looped) or the music drifted 40 ms off it — and ${what} jumps each time. Each re-seek is a timecode line in the LOG, with how far off it was.`;
}

/** rule 17d's re-seeks: their median gap (ms, and rounded to s ≥ 1) and the kind of the last */
interface Reseeks { n: number; midMs: number; why: 'deck' | 'chase' }
/** the re-seeks within TC_RESEEK_STEADY_MS; null with fewer than two */
function reseekEverySec(m: OutMem, nowMs: number): Reseeks | null {
  const rs = m.reseeks.filter((r) => nowMs - r.at <= TC_RESEEK_STEADY_MS);
  if (rs.length < 2) return null;
  const gaps = rs.slice(1).map((r, k) => r.at - rs[k].at).sort((a, b) => a - b);
  const mid = gaps.length % 2 ? gaps[(gaps.length - 1) / 2] : (gaps[gaps.length / 2 - 1] + gaps[gaps.length / 2]) / 2;
  return { n: Math.max(1, Math.round(mid / 1000)), midMs: mid, why: rs[rs.length - 1].why };
}

/**
 * IN SYNC of one output (before the red hold). `passive`: a read of one sample on a copy of the memory (MCP, SHOW CHECK
 * with a stale store) — it cannot see the two samples rule 22 needs, so one past the threshold is the red it measured.
 */
function judgeSync(id: TcOutId, nowMs: number, inp: TcHealthInput, mem: TcJudgeMem, passive = false): SyncReading {
  const m = mem.out[id];
  const what = WHAT[id];
  const page = id === 'ltc' && !inp.nltc;
  const mac = id === 'ltc' && inp.nltc;
  const p = inp.page ?? PAGE0;
  const gs = inp.genSample;
  const nh = mac ? inp.nltcHealth : null;
  const olderHost = mac && !nh && !mem.nltcSeen;
  let measured: 'model' | 'input' = 'model';
  const R = (state: TcDotState, label: string, main: string, o: { errMs?: number | null; rttMs?: number | null; n?: number } = {}): SyncReading => {
    const note = olderHost && state !== 'off' ? OLDER_HOST : '';
    const side = measured === 'input' ? measuredSide(what) : SIDE;
    const errMs = o.errMs ?? null;
    return { state, label, help: `${main}${note} ${clockSentence(id, inp.nltc)}${side}`, errMs, rttMs: o.rttMs ?? null, measured, reason: state === 'bad' ? reasonOf(label, errMs, o.n) : '' };
  };

  // 1 – 3: off, no Generator
  if (!inp.outs[id]) return R('off', 'off', `${what} out is off — ${PLACE[id]} switches it on.`);
  if (!page && inp.gen < 0) return R('off', 'no Generator', `The show clock is off (no Generator is switched on), so ${what} sends nothing — SWITCH ON on the SHOW CLOCK tile.`);
  // 4 – 6
  if (!inp.playing && !inp.hold) return R('idle', 'silent while stopped', 'The transport stands and Settings › TIMECODE › When the transport stops is SILENT: nothing goes out until you press play — as set.');
  if (page && !inp.hasSong) return R('idle', 'no song', 'No song is loaded — LTC plays with a song.');
  if (page && inp.pageMode === null) return R('bad', 'no timecode side', 'The active song has no timecode side and LTC source is FILE, so no LTC goes out for it. Set its music channel to L or R in SET LIST (⋯ › L / R), or pick AUTO or GENERATE in Settings › TIMECODE › LTC OUT.');
  // 7: errors (the chips show them too; L5 leaves them out)
  if (id === 'mtc') {
    const st = inp.mtc;
    if (st?.state === 'error' || st?.lastError || inp.mtcService === 'error') return R('bad', 'error', `MTC out fails — ${st?.lastError || 'the MTC port is not open'}. Settings › TIMECODE › MTC OUT; SHOW CHECK offers RE-OPEN MTC PORT.`);
  } else if (id === 'artnet') {
    const st = inp.artnet;
    if (st?.state === 'error' || st?.lastError) return R('bad', 'error', `Art-Net timecode fails — ${st.lastError || 'the send failed'}. Settings › TIMECODE › ART-NET TIMECODE OUT.`);
  } else if (page) {
    if (inp.pageError) return R('bad', 'error', `The LTC device could not be selected — ${inp.pageError}. Settings › TIMECODE › LTC OUT.`);
  } else if (inp.nltcStatus?.state === 'error') {
    return R('bad', 'error', `${cap(inp.ltcDevice)} could not be opened — ${inp.nltcStatus.error || 'it did not open'}. Settings › TIMECODE › LTC OUT.`);
  }
  // 7g, 7w: the Windows LTC device (X31)
  if (page && inp.pageDeviceGone) {
    return R('bad', 'device gone', `${cap(inp.pageDeviceName)} is not connected — the LTC goes nowhere, or Windows sent it to its default output. Plug it back in, or pick another device in Settings › TIMECODE › LTC OUT. (StruKture sees a device leave only when Windows says so; it cannot hear what comes out.)`);
  }
  if (page && p.sinkId !== null && p.sinkId !== p.wantSink && inp.pageError === '' && inp.pageTcSink === p.wantSink) {
    const nameOf = (sink: string) => (sink === 'default' ? 'the default output' : sink === 'none' ? 'no device' : inp.deviceNames[sink] || sink);
    return R('bad', 'wrong device', `The LTC plays to ${nameOf(p.sinkId)}, not to ${nameOf(p.wantSink)} — the device asked for went away or could not be picked. Pick it again in Settings › TIMECODE › LTC OUT.`);
  }
  // 8: the native outputs need a fresh reading
  if (!page) {
    const nltcStale = mac && mem.nltcSeen && (!nh || nowMs - inp.nltcHealthAt > TC_NO_READING_MS);
    if (!gs || nowMs - gs.t1 > TC_NO_READING_MS || nltcStale) return R('wait', 'waiting', `Waiting for StruKture's audio engine to report ${what}.`);
  }
  // 9, 10: the Mac's LTC device
  if (mac && nh?.clock === 'fallback') return R('bad', 'silent', 'The LTC device asked for went away, so StruKture\'s audio engine plays silence — never the speakers. Plug it back in and LTC carries on.');
  if (mac && nh && nh.lastBlockAgeMs != null && nh.lastBlockAgeMs + (nowMs - inp.nltcHealthAt) > TC_SEND_STALE_MS) {
    const n = secs(nh.lastBlockAgeMs + (nowMs - inp.nltcHealthAt));
    return R('bad', 'device stopped', `${cap(inp.ltcDevice)} stopped asking for audio ${n} s ago, so no LTC goes out. Reconnect it, or pick it again in Settings › TIMECODE › LTC OUT.`);
  }
  // 10w: the page's LTC context stopped taking audio
  if (page && mem.ctx) {
    const c = mem.ctx;
    const notRunning = p.ctxState !== 'running' && c.notRunningSince >= 0 && nowMs - c.notRunningSince >= 250;
    if (notRunning || c.badSince >= 0) {
      const from = Math.min(...[c.badSince, notRunning ? c.notRunningSince : -1].filter((x) => x >= 0));
      return R('bad', 'device stopped', `The LTC device stopped taking audio ${secs(nowMs - from)} s ago (${p.ctxState !== 'running' ? `its audio context is ${p.ctxState}` : 'its clock stands still'}), so no LTC goes out. Reconnect it, or pick it again in Settings › TIMECODE › LTC OUT.`);
    }
  }
  // 11: MTC / Art-Net sends nothing (after a grace once switched on, and once a play's music is heard)
  if ((id === 'mtc' || id === 'artnet') && gs && m.onAt >= 0 && nowMs - m.onAt >= 1000 && (!inp.playing || settled(mem, nowMs))) {
    const st = id === 'mtc' ? inp.mtc : inp.artnet;
    const age = st?.lastSentAgeMs == null ? null : st.lastSentAgeMs + (nowMs - gs.t1);
    if (age === null || age > TC_SEND_STALE_MS) {
      const n = secs(age ?? nowMs - m.onAt);
      return R('bad', 'nothing sent', `Nothing has gone out on ${what} for ${n} s while it should send — StruKture's timer or the ${id === 'mtc' ? 'MIDI port' : 'network'} stalled.`, { n });
    }
  }
  const asked = askedJump(id, nowMs, inp);
  // 12 – 14: stopped with HOLD
  if (!inp.playing) {
    if (page && inp.pageMode === 'file') return R('idle', 'file LTC does not hold', 'The transport stands. The song\'s own LTC (its file\'s timecode side) is not held — only generated LTC holds the stopped frame. It plays again with the song.');
    const frame = 1 / tcFps(inp.fps).fps;
    const same = page
      ? p.holdFrame !== null && p.holdFrame === p.wantHoldFrame
      : !!gs && Math.abs(gs.currentSec - inp.wantStoppedSec) < frame && (!mac || !nh || nh.clock === 'hold');
    if (same) return R('ok', 'holding', `Holding ${inp.playheadTc} — the frame the playhead stands on; a follower holds it too.`);
    // a paused seek or a scrub moves the playhead before the held frame follows it: locating, not wrong
    const behind = !page && !!gs && !!inp.genJump && gs.t0 < inp.genJump.at;
    if (inp.scrubbing || asked || behind) {
      const why = asked?.why ?? 'locate';
      const age = asked?.ageMs ?? (inp.genJump ? nowMs - inp.genJump.at : 0);
      return R('wait', 'locating', `Locating — ${CAUSE[why]} ${ms(age)} ms ago, and ${what} jumped there with it. A follower relocates.`);
    }
    if (page && p.holdFrame === null) return R('bad', 'holds another frame', `Nothing is held while the playhead stands at ${inp.playheadTc} — a follower loses its timecode.`);
    return R('bad', 'holds another frame', `Holding ${(page ? inp.pageHeldTc : inp.heldTc) || 'another frame'} while the playhead stands at ${inp.playheadTc} — a follower shows the wrong frame. Press play, or move the playhead, to locate it again.`);
  }
  // 15: the play waits for its music to be heard
  if (!inp.musicHeard && nowMs - mem.playAt < TC_START_MAX_MS) return R('wait', 'starting', `Starting — ${what} waits for the music to be heard (an audio device waking up takes a few hundred ms), then runs with it.`);
  // 16: a jump nobody asked for
  if ((id === 'mtc' || id === 'artnet') && gs) {
    const st = id === 'mtc' ? inp.mtc : inp.artnet;
    if (st?.lastResyncAgeMs != null && st.lastResyncAgeMs + (nowMs - gs.t1) < TC_JUMP_HOLD_MS) {
      return R('bad', 'skipped ahead', `${what} skipped ahead ${ms(st.lastResyncAgeMs + (nowMs - gs.t1))} ms ago to catch up: StruKture's timer stalled for more than two frames (the computer was busy). A follower sees a jump. SHOW CHECK › OUTPUTS reports StruKture's pauses.${pauseNote(inp)}`);
    }
  }
  if (page && p.jump?.why === 'stall' && nowMs - p.jump.at < TC_JUMP_HOLD_MS) {
    return R('bad', 'skipped ahead', `The LTC this page schedules fell behind ${ms(nowMs - p.jump.at)} ms ago (StruKture paused) and started again ${ms(p.jump.errMs)} ms ahead — a follower sees a jump. This host has no audio worklet, so LTC is scheduled from the page.${pauseNote(inp)}`);
  }
  const mj = mac ? macJump(inp, nowMs) : null;
  if (mj && !mj.by && mj.ageMs < TC_JUMP_HOLD_MS) {
    return R('bad', 're-aligned', `The LTC from StruKture's audio engine jumped ${ms(mj.ageMs)} ms ago to get back on the Generator — it was ${ms(mj.errMs)} ms off (the audio device fell behind).${pauseNote(inp)}`);
  }
  // 20 – 20c: nothing goes out while the music plays; 21s: it cannot be timed — judged before the amber readings (17,
  // 17d, 18), so an output that is dead, silent or unmeasured never reads as one that steps or re-seeks
  const starting = () => R('wait', 'starting', `Starting — ${what} waits for the music to be heard (an audio device waking up takes a few hundred ms), then runs with it.`);
  const notOut = (): SyncReading | null => {
    if (page && p.branch === null) {
      if (!settled(mem, nowMs)) return starting();
      const why = inp.pageMode === 'file' && !inp.pageHasTc ? 'the song\'s timecode side is not loaded yet (the LOG says when it is)' : 'the LTC did not start (the LOG says why)';
      return R('bad', 'not playing', `The music plays but no LTC goes out — ${why}.`);
    }
    if (!page && gs && !gs.running) {
      if (!settled(mem, nowMs)) return starting();
      return R('bad', 'not running', `The music plays but the Generator stands, so ${what} carries a stopped clock. Press play again; the LOG's timecode lines say more.`);
    }
    if (mac && nh && (nh.clock === 'none' || nh.clock === 'silent' || nh.clock === '')) {
      if (!settled(mem, nowMs)) return starting();
      return R('bad', 'silent', 'The music plays but StruKture\'s audio engine plays silence — it has no running Generator clock.');
    }
    return null;
  };
  // Within a second of the output's own jump it may be starting again (the page's branch waits for the music to be heard;
  // the Generator plays again after a quick pause): 16 – 19 then say which jump it was, and the dead reading stands only
  // after them — unless it read so just before (a jump never starts a dead output by itself). Either way 17 and 17d, which
  // say the output runs, never read for it
  const dead = notOut();
  const jumpedAt = page ? p.jump?.at : inp.genJump?.at;
  const inJump = jumpedAt != null && nowMs - jumpedAt < TC_JUMP_HOLD_MS;
  const wasDead = !!dead && !!m.lastBad && m.lastBad.sync.label === dead.label && nowMs - m.lastBad.at < TC_JUMP_HOLD_MS;
  if (dead && (!inJump || wasDead)) return dead;
  const slowEngine = (fastAge: number) => {
    const lastRtt = gs ? Math.round(gs.rttMs) : 0;
    return R('bad', 'engine slow', `StruKture's engine has answered slower than 60 ms for ${secs(fastAge)} s (the last answer took ${lastRtt} ms), so timecode out is kept only within 40 ms plus half that — SHOW CHECK › OUTPUTS says why the engine is slow.`, { rttMs: gs?.rttMs ?? null });
  };
  if (!page) {
    // (read only: the measurement below counts the samples). A quick answer is the engine's, whatever the Generator does
    const quickNow = !!gs && gs.rttMs <= TC_MAX_RTT_MS && nowMs - gs.t1 <= TC_NO_READING_MS;
    const usableNow = !!m.usable && nowMs - m.usable.at <= TC_NO_READING_MS;
    const fastAge = Math.min(inp.fastAgeMs, nowMs - mem.playAt);
    if (!quickNow && !usableNow && fastAge >= TC_SLOW_ENGINE_MS) return slowEngine(fastAge);
  }
  // 17: the Generator runs at ×1.00 while the music does not
  if (!dead && !page && !rateIsUnity(inp.rate)) {
    const n = tcStepEverySec(inp.rate);
    const fix = inp.rateCause === 'deck' ? ` DECK SYNC follows the DJ's pitch; the steps are the price of ${what} while the DJ rides it.` : ' Set TEMPO back to ×1.00.';
    return R('steps', `steps every ${n} s`, `The music plays at ×${fmtRate(inp.rate)} and the Generator runs at ×1.00, so ${what} falls ${inp.rate > 1 ? 'behind' : 'ahead'} and jumps about every ${n} s to catch up — lighting and video that follow it skip.${fix}${!inp.nltc ? ' LTC from this page follows the music\'s speed smoothly.' : ''}`);
  }
  // 17d: DECK SYNC / TC FOLLOW re-seek again and again — for the reason that holds (reseekWords)
  const re = dead ? null : reseekEverySec(m, nowMs);
  if (re) return R('steps', `${re.why === 'deck' ? 'DECK SYNC' : 'TC FOLLOW'} re-seeks every ${re.n} s`, reseekWords(re, what, inp));
  // 18: a jump someone asked for
  if (asked) return R('wait', 'locating', `Locating — ${CAUSE[asked.why]} ${ms(asked.ageMs)} ms ago, and ${what} jumped there with it. A follower relocates.`);
  // 18l: a Timecode lead change still waits for the Generator's seek (it goes out once the slider rests)
  if (!page && inp.leadPending) return R('wait', 'locating', `Locating — the Timecode lead is moving, and ${what} moves with it once the slider rests (StruKture seeks the Generator then). A follower relocates.`);
  // 19: a re-align
  if (page && p.jump?.why === 'realign' && nowMs - p.jump.at < TC_JUMP_HOLD_MS) {
    return R('bad', 're-aligned', `The LTC jumped ${ms(nowMs - p.jump.at)} ms ago to get back on the music — it was ${ms(p.jump.errMs)} ms ${aheadOf(p.jump.errMs)} it. Two audio devices run on two clocks; if this keeps happening, put LTC on the music's own interface (a spare channel).${pauseNote(inp)}`);
  }
  const g = inp.genJump;
  if (!page && g?.why === 'realign' && nowMs - g.at < TC_JUMP_HOLD_MS) {
    return R('bad', 're-aligned', `The Generator jumped ${ms(nowMs - g.at)} ms ago to get back on the music — it was ${ms(g.errMs)} ms ${aheadOf(g.errMs)} it (the computer's clock and the music's audio device drift apart). ${what} jumped with it.${pauseNote(inp)}`);
  }
  // 20 – 20c (late): within a second of a jump that 16 – 19 did not name
  if (dead) return dead;
  // the measurement: the page's own error, or a quick native answer (X46: unc = rtt / 2 across the bridge). An input
  // engine's reading is judged on the same 40 ms: the native decoders already add back the frame they read at its end
  // (LTC one frame, MTC's quarter-frame cycle two)
  let errMs: number | null = null;
  let rttMs: number | null = null;
  let unc = 0;
  if (page) {
    const fresh = gs && nowMs - gs.t1 <= TC_NO_READING_MS ? gs : null;
    const viaInput = inputMeasure(id, fresh);
    if (viaInput !== null && fresh && !modelOutweighs(p.errMs, viaInput, 0)) { errMs = viaInput; measured = 'input'; rttMs = fresh.rttMs; unc = fresh.rttMs / 2; }
    else errMs = p.errMs;
    if (errMs === null) return starting();
    m.badRun = Math.abs(errMs) - unc > THRESHOLD_MS ? m.badRun + 1 : 0;
  } else {
    const fresh = !!gs && gs.t1 !== m.lastSampleT1;
    if (gs && fresh) {
      m.lastSampleT1 = gs.t1;
      if (gs.playing && gs.running && gs.rttMs <= TC_MAX_RTT_MS) {
        const viaInput = inputMeasure(id, gs);
        // StruKture's own side: the Generator's error, plus the Mac LTC's own on top of it
        const model = (gs.currentSec - gs.wantSec) * 1000 + (mac && nh?.clock === 'running' ? nh.errMs : 0);
        const how: 'model' | 'input' = viaInput !== null && !modelOutweighs(model, viaInput, gs.rttMs / 2) ? 'input' : 'model';
        const e = how === 'input' ? viaInput! : model;
        m.usable = { at: gs.t1, errMs: e, rttMs: gs.rttMs, measured: how };
        m.badRun = Math.abs(e) - gs.rttMs / 2 > THRESHOLD_MS ? m.badRun + 1 : 0;
      }
    }
    const u = m.usable && nowMs - m.usable.at <= TC_NO_READING_MS ? m.usable : null;
    if (!u) {
      m.badRun = 0;
      const fastAge = Math.min(inp.fastAgeMs, nowMs - mem.playAt);
      if (fastAge >= TC_SLOW_ENGINE_MS) return slowEngine(fastAge);
      return R('wait', 'not measured', `StruKture's engine answered too slowly (${gs ? Math.round(gs.rttMs) : 0} ms) to time ${what} — the dot judges again once it answers within 60 ms.`, { rttMs: gs?.rttMs ?? null });
    }
    errMs = u.errMs; rttMs = u.rttMs; unc = u.rttMs / 2; measured = u.measured;
  }
  // 22, 23 (a passive read sees one sample: one past the threshold is what it measured)
  if (m.badRun >= (passive ? 1 : TC_BAD_SAMPLES)) {
    const fix = page ? 'Its drift correction re-aligns it within a second.' : 'StruKture re-aligns the Generator within 2 s.';
    return R('bad', `${ms(errMs)} ms off`, `${what} is ${ms(errMs)} ms ${aheadOf(errMs)} the music — past the 40 ms a follower shows as a frame off. ${fix}`, { errMs, rttMs });
  }
  const timed = !page || measured === 'input' ? ` (timed across StruKture's bridge to its audio engine, ±${Math.round(unc)} ms)` : '';
  return R('ok', measured === 'input' ? 'in sync · at the input' : 'in step', `${measured === 'input' ? 'In sync at the input' : 'In step'} — ${ms(errMs)} ms ${aheadOf(errMs)} the music${timed}. It turns red past 40 ms, the step StruKture's own drift corrections take.`, { errMs, rttMs });
}

/** a jump within 1 s someone asked for: the operator's locate, DECK SYNC's or TC FOLLOW's re-seek, a BACKUP STANDBY's follow or a takeover */
function askedJump(id: TcOutId, nowMs: number, inp: TcHealthInput): { why: AskedWhy; ageMs: number } | null {
  const asked = (why: TcJumpWhy | GeneratorJump['why']): why is AskedWhy => why === 'locate' || why === 'deck' || why === 'chase' || why === 'mirror' || why === 'takeover';
  if (id === 'ltc' && !inp.nltc) {
    const j = inp.page?.jump;
    return j && asked(j.why) && nowMs - j.at < TC_JUMP_HOLD_MS ? { why: j.why, ageMs: nowMs - j.at } : null;
  }
  const g = inp.genJump;
  if (g && asked(g.why) && nowMs - g.at < TC_JUMP_HOLD_MS) return { why: g.why, ageMs: nowMs - g.at };
  if (id === 'ltc') {
    const mj = macJump(inp, nowMs);
    if (mj?.by && asked(mj.by.why) && mj.ageMs < TC_JUMP_HOLD_MS) return { why: mj.by.why, ageMs: mj.ageMs };
  }
  return null;
}

/** 100 % SPEED of one output, beside its IN SYNC reading. */
function judgeSpeed(id: TcOutId, inp: TcHealthInput, sync: SyncReading): TcDot {
  const what = WHAT[id];
  const page = id === 'ltc' && !inp.nltc;
  const r = inp.rate;
  const R = (state: TcDotState, label: string, help: string): TcDot => ({ state, label, help: `${help}${SIDE}` });
  if (sync.state === 'off') return { state: 'off', label: sync.label, help: sync.help };
  if (NOT_OUT.includes(sync.label)) return R('idle', '—', `${what} is not going out — its IN SYNC dot says why.`);
  if (!inp.playing) return R('idle', 'stopped', `100 % SPEED says whether the music — and so ${what} — runs at ×1.00, real time. It applies while the music plays; the transport stands.`);
  if (rateIsUnity(r)) {
    const slow = inp.fps === '29.97 NDF' || inp.fps === '23.976' ? ` (${inp.fps} counts 0.1 % slow by definition — that is real time too.)` : '';
    return R('ok', '×1.00', `100 % speed: the music and ${what} run at ×1.00, real time.${slow}`);
  }
  const x = fmtRate(r);
  if (page && inp.rateCause === 'deck' && inp.deckPitch) {
    return R('steps', `×${x} — the DJ's pitch`, `The music follows the DJ's pitch at ×${x}, and the LTC from this page carries it smoothly — a follower that reads the LTC follows; one that runs its own timeline at ×1.00 drifts ${pct(r)} % ${r > 1 ? 'faster' : 'slower'}.`);
  }
  const cause = inp.rateCause === 'deck' ? `DECK SYNC follows the DJ's pitch (${signedPct(r)} %)` : `TEMPO is at ×${x}`;
  const per = page
    ? `The LTC runs with the music at ×${x}: a follower playing its own timeline runs ${pct(r)} % ${r > 1 ? 'faster' : 'slower'} than real time with it.`
    : `${what} runs at ×1.00 on the Generator and jumps about every ${tcStepEverySec(r)} s to catch up (its IN SYNC dot shows it).`;
  const fix = inp.rateCause === 'deck'
    ? 'The steps are the price of MTC and Art-Net timecode while the DJ rides the pitch; a follower that can read the LTC from this page follows it smoothly.'
    : 'Set TEMPO back to ×1.00.';
  return R('bad', `×${x}`, `The music plays at ×${x}, not ×1.00 — ${cause}. ${per} ${fix}`);
}

/**
 * The Generator's re-aligns at ×1.00 since the last judgement, for L1 (counted by timecode.ts with the speed each was
 * made at, so none is lost or misjudged between two samples or while the window is hidden). Those off ×1.00 are the
 * steps: the sampler's L2 names them (logSteps).
 */
function noteGenRealigns(inp: TcHealthInput, mem: TcJudgeMem): void {
  const r = inp.genRealigns;
  if (r.count > mem.seenGenRealigns) mem.events.push({ kind: 'gen-realign', errMs: r.lastErrMs, n: r.count - mem.seenGenRealigns });
  mem.seenGenRealigns = r.count;
}

/**
 * Judge the three outputs (pure but for `mem`, the sampler's memory: the red hold, the two-sample rule, the jump lists,
 * when the play began and was heard). Never reads a store, never logs. `passive`: a read on a copy of the memory (MCP,
 * SHOW CHECK) — one sample past the threshold reads red (judgeSync).
 */
export function judgeTcHealth(nowMs: number, inp: TcHealthInput, mem: TcJudgeMem, passive = false): Record<TcOutId, TcOutHealth> {
  if (inp.playing) {
    if (!mem.wasPlaying) { mem.playAt = nowMs; mem.heardAt = -1; }
    if (inp.musicHeard && mem.heardAt < 0) mem.heardAt = nowMs;
  } else mem.heardAt = -1;
  mem.wasPlaying = inp.playing;
  if (inp.nltc && inp.nltcHealth) mem.nltcSeen = true;
  trackCtx(nowMs, inp, mem);
  noteGenRealigns(inp, mem);
  const out = {} as Record<TcOutId, TcOutHealth>;
  for (const id of IDS) {
    const m = mem.out[id];
    const hidden = id !== 'ltc' && !inp.native;
    const on = inp.outs[id];
    const clock: TcOutHealth['clock'] = id === 'ltc' && !inp.nltc ? 'page' : 'generator';
    let raw: SyncReading;
    if (hidden || !on) {
      // switched off (or no host): its memory starts over
      Object.assign(m, { ...newOutMem(), shownState: m.shownState, since: m.since });
      raw = hidden
        ? { state: 'off', label: 'off', help: `${WHAT[id]} goes out from the StruKture desktop app only.${SIDE}`, errMs: null, rttMs: null, measured: 'model', reason: '' }
        : judgeSync(id, nowMs, inp, mem, passive);
    } else {
      if (m.onAt < 0) m.onAt = nowMs;
      trackJumps(id, nowMs, inp, mem);
      raw = judgeSync(id, nowMs, inp, mem, passive);
    }
    // the red hold: a red stands 1 s after its last bad sample; off and idle apply at once
    let shown = raw;
    if (raw.state === 'bad') m.lastBad = { at: nowMs, sync: raw };
    else if (raw.state === 'off' || raw.state === 'idle') m.lastBad = null;
    else if (m.lastBad && nowMs - m.lastBad.at < TC_JUMP_HOLD_MS) shown = m.lastBad.sync;
    if (shown.state !== m.shownState) { m.shownState = shown.state; m.since = nowMs; }
    // (beside what IN SYNC shows: while it holds a red that nothing goes out, SPEED stands down with it)
    const speed = judgeSpeed(id, inp, shown);
    out[id] = {
      id, name: NAME[id], hidden, on, clock,
      sync: { state: shown.state, label: shown.label, help: shown.help, errMs: shown.errMs, since: m.since, rttMs: shown.rttMs, measured: shown.measured },
      speed: { ...speed, rate: inp.rate },
      realigns: [...m.realigns], reseeks: m.reseeks.map((r) => r.at), reason: shown.reason, lastRealign: m.lastRealign,
    };
  }
  return out;
}

// ---------- the store and the sampler ----------

const offOutput = (id: TcOutId): TcOutHealth => ({
  id, name: NAME[id], hidden: false, on: false, clock: id === 'ltc' ? 'page' : 'generator',
  sync: { state: 'off', label: 'off', help: `${WHAT[id]} out is off — ${PLACE[id]} switches it on.${SIDE}`, errMs: null, since: 0, rttMs: null, measured: 'model' },
  speed: { state: 'off', label: 'off', help: `${WHAT[id]} out is off — ${PLACE[id]} switches it on.${SIDE}`, rate: 1 },
  realigns: [], reseeks: [], reason: '', lastRealign: '',
});
const offOutputs = (): Record<TcOutId, TcOutHealth> => ({ ltc: offOutput('ltc'), mtc: offOutput('mtc'), artnet: offOutput('artnet') });
const INFO0: TcHealthInfo = { native: false, playing: false, rate: 1, fps: '30', hold: true, gen: -1 };

/** The dots as the sampler last read them; `rev` moves when a dot's state or label changed (or its help, at most once a second). */
export const useTcHealth = create<{ outputs: Record<TcOutId, TcOutHealth>; rev: number; sampledAt: number; info: TcHealthInfo }>(() => ({ outputs: offOutputs(), rev: 0, sampledAt: 0, info: INFO0 }));

let mem = newTcJudgeMem();
let lastBumpAt = -Infinity;
let allOffWritten = false;
/** what the LOG last said of a state that lasts (`steps`: L2's line stands — written with the window shown or hidden) */
const newLogMem = () => ({ steps: '' as '' | 'shown' | 'hidden', reseeks: false, deviceGone: '', bad: { ltc: false, mtc: false, artnet: false } as Record<TcOutId, boolean> });
let logMem = newLogMem();

const infoOf = (inp: TcHealthInput): TcHealthInfo => ({ native: inp.native, playing: inp.playing, rate: inp.rate, fps: inp.fps, hold: inp.hold, gen: inp.gen });

/** the Generator outputs switched on, as the LOG names them */
function generatorOutNames(inp: TcHealthInput): string[] {
  if (inp.gen < 0) return [];
  return [inp.native && inp.outs.mtc && 'MTC', inp.native && inp.outs.artnet && 'Art-Net timecode', inp.nltc && inp.outs.ltc && 'LTC (StruKture\'s audio engine)'].filter((x): x is string => !!x);
}

/** the help's first clause, up to its first " — " (or its first sentence) */
function shortOf(help: string): string {
  const dash = help.indexOf(' — ');
  const stop = help.indexOf('. ');
  const end = dash >= 0 && (stop < 0 || dash < stop) ? dash : stop >= 0 ? stop : help.length;
  return help.slice(0, end);
}

/**
 * the LOG lines of what a judgement found happened (L1, L3, L4) — the hidden window's pass writes L1 too. The
 * Generator's are named for the outputs that carry it now: with none on, nothing carried them
 */
function logEvents(inp: TcHealthInput, events: TcEvent[]): void {
  for (const e of events) {
    if (e.kind === 'gen-realign') {
      const outs = generatorOutNames(inp);
      const was = `${ms(e.errMs)} ms ${e.errMs >= 0 ? 'ahead' : 'behind'}`;
      if (outs.length) logRepeat('warn', 'timecode', 'tc-gen-realign', e.n > 1 ? `timecode out re-aligned to the music ${e.n} times · ${outs.join(' · ')} · the last was ${was}` : `timecode out re-aligned to the music · ${outs.join(' · ')} · was ${was}`);
    } else if (e.kind === 'resync') {
      logRepeat('warn', 'timecode', `tc-resync-${e.id}`, `${e.id === 'mtc' ? 'MTC' : 'Art-Net timecode'} skipped ahead to catch up · StruKture's timer stalled for more than two frames`);
    } else {
      logRepeat('warn', 'timecode', 'tc-nltc-jump', `LTC (StruKture's audio engine) re-aligned on its own · was ${ms(e.errMs)} ms off — the audio device fell behind`);
    }
  }
}

/**
 * L2 / L2b: the Generator's steps (its re-aligns off ×1.00, counted by timecode.ts at the speed each was made) are one
 * LOG line for a stretch of them, never one a step. Shown (`stepping`: a Generator dot reads "steps every"), that dot
 * starts the line and none reading it ends it; steps made while no line stood (begun and over between two passes, or
 * after a hidden window's last pass) are named by count. Hidden (`stepping` null: nothing is judged), the first step
 * counted names itself and every one after it until the window shows — the LOG cannot see them stop.
 */
function logSteps(inp: TcHealthInput, stepping: boolean | null): void {
  const r = inp.genRealigns;
  const n = r.steps - mem.seenGenSteps;
  mem.seenGenSteps = r.steps;
  const outs = generatorOutNames(inp);
  const counted = (k: number) => `timecode out stepped to catch up with the music${k > 1 ? ` ${k} times` : ''} · ${outs.join(' · ')} · it runs at ×1.00, the music played at ×${fmtRate(r.stepRate)}${k > 1 ? ' the last time' : ''}`;
  if (stepping === null) {
    if (n > 0 && outs.length && logMem.steps !== 'hidden') {
      log('warn', 'timecode', `${counted(n)} — the window is hidden: the LOG names these steps once, not each one or when they stop`);
      logMem.steps = 'hidden';
    }
    return;
  }
  if (stepping && !logMem.steps) {
    logOnce('warn', 'timecode', 'tc-steps', `timecode out steps every ${tcStepEverySec(inp.rate)} s · the music plays at ×${fmtRate(inp.rate)} (${inp.rateCause === 'deck' ? 'DECK SYNC follows the DJ\'s pitch' : 'TEMPO'}) and ${andList(outs)} run at ×1.00`);
    logMem.steps = 'shown';
  } else if (stepping) {
    logMem.steps = 'shown';
  } else if (logMem.steps) {
    logMem.steps = '';
    clearLogOnce('tc-steps');
    if (rateIsUnity(inp.rate)) log('info', 'timecode', 'timecode out runs with the music again · ×1.00');
  } else if (n > 0 && outs.length) {
    logRepeat('warn', 'timecode', 'tc-gen-steps', counted(n));
  }
}

/** L2d's why: what is so of the re-seeks however they come — never read from the first few (the dot reads them live, reseekWords) */
function reseekLogWhy(why: 'deck' | 'chase', inp: TcHealthInput): string {
  if (why === 'deck') {
    const p = inp.deckPitchPct;
    // PITCH off at a pitch whose drift alone re-seeks often enough for rule 17d (twice within TC_RESEEK_STEADY_MS)
    if (!inp.deckPitch && p !== null && deckReseekEverySec(p) * 1000 <= TC_RESEEK_STEADY_MS) {
      return `PITCH is off and the deck plays at ${p > 0 ? '+' : '−'}${Math.abs(p).toFixed(2)} %, which alone re-seeks about every ${deckReseekEverySec(p)} s — a loop or a hot cue on the deck re-seeks too`;
    }
    return 'the deck jumps (a loop, a hot cue) or drifts';
  }
  return rateIsUnity(inp.rate) ? 'the incoming clock jumps or drifts' : 'TEMPO is off ×1.00';
}

function runLog(nowMs: number, inp: TcHealthInput, outputs: Record<TcOutId, TcOutHealth>, events: TcEvent[]): void {
  logEvents(inp, events);
  logSteps(inp, IDS.some((id) => !outputs[id].hidden && outputs[id].clock === 'generator' && outputs[id].sync.label.startsWith('steps every')));
  // L2d: every follower re-seek is a jump — and why, as it is (reseekLogWhy)
  const reseek = IDS.map((id) => outputs[id]).find((o) => !o.hidden && / re-seeks every /.test(o.sync.label));
  if (reseek && !logMem.reseeks) {
    const why = reseek.sync.label.startsWith('DECK SYNC') ? 'deck' : 'chase';
    logOnce('warn', 'timecode', 'tc-reseeks', `timecode out jumps with every ${why === 'deck' ? 'DECK SYNC' : 'TC FOLLOW'} re-seek · ${reseekLogWhy(why, inp)}`);
    logMem.reseeks = true;
  } else if (!reseek && logMem.reseeks) {
    logMem.reseeks = false;
    clearLogOnce('tc-reseeks');
    log('info', 'timecode', 'timecode out no longer jumps with the re-seeks');
  }
  // L5 / L5b: an output out of sync for 2 s
  for (const id of IDS) {
    const o = outputs[id];
    const key = `tc-health-${id}`;
    if (o.sync.state === 'bad' && !logMem.bad[id] && nowMs - o.sync.since >= 2000 && (L5_LABELS.includes(o.sync.label) || / ms off$/.test(o.sync.label))) {
      logOnce('warn', 'timecode', key, `${OUT_WORDS[id]} is not in sync with the music · ${o.sync.label} — ${shortOf(o.sync.help)}`);
      logMem.bad[id] = true;
    } else if (logMem.bad[id] && o.sync.state !== 'bad') {
      logMem.bad[id] = false;
      clearLogOnce(key);
      if (o.sync.state === 'ok') log('info', 'timecode', `${OUT_WORDS[id]} is in sync with the music again`);
    }
  }
  // L7: the Windows LTC device left (X31)
  const goneNow = inp.pageDeviceGone && inp.outs.ltc && !inp.nltc ? inp.pageDeviceName : '';
  if (goneNow && logMem.deviceGone !== goneNow) {
    logOnce('warn', 'timecode', 'tc-ltc-device-gone', `LTC out · ${goneNow} is not connected — the LTC goes nowhere, or to the default output`);
    logMem.deviceGone = goneNow;
  } else if (!goneNow && logMem.deviceGone) {
    const was = logMem.deviceGone;
    logMem.deviceGone = '';
    clearLogOnce('tc-ltc-device-gone');
    // back only when the same device is asked for and listed again (not LTC switched off or another device picked)
    if (inp.outs.ltc && !inp.nltc && inp.pageDeviceName === was) log('info', 'timecode', `LTC out · ${was} is back`);
  }
}

/**
 * The sampler: judge, keep the readings, write the store, run the LOG transitions. Skipped while the window is hidden,
 * and once every output is off — all but the Generator's re-aligns and steps: the drift check moves the show clock then
 * too, so the LOG names them (the re-aligns as they come, the steps once for the hidden stretch: logSteps) — for the
 * outputs on: with none, nothing carried them, and none is kept back to be named later against an output switched on since.
 */
export function sampleTcHealth(nowMs = performance.now(), inp = readTcInputs(nowMs)): void {
  const anyOn = inp.outs.ltc || (inp.native && (inp.outs.mtc || inp.outs.artnet));
  if (inp.hidden || (!anyOn && allOffWritten)) {
    mem.events = [];
    noteGenRealigns(inp, mem);
    logEvents(inp, mem.events);
    mem.events = [];
    logSteps(inp, inp.hidden ? null : false);
    return;
  }
  mem.events = [];
  const outputs = judgeTcHealth(nowMs, inp, mem);
  const prev = useTcHealth.getState();
  let bump = false;
  let helpMoved = false;
  for (const id of IDS) {
    const a = prev.outputs[id], b = outputs[id];
    if (a.hidden !== b.hidden || a.sync.state !== b.sync.state || a.sync.label !== b.sync.label || a.speed.state !== b.speed.state || a.speed.label !== b.speed.label) bump = true;
    else if (a.sync.help !== b.sync.help || a.speed.help !== b.speed.help) helpMoved = true;
  }
  if (!bump && helpMoved && nowMs - lastBumpAt >= 1000) bump = true;
  if (bump) lastBumpAt = nowMs;
  useTcHealth.setState({ outputs, sampledAt: nowMs, info: infoOf(inp), rev: bump ? prev.rev + 1 : prev.rev });
  runLog(nowMs, inp, outputs, mem.events);
  mem.events = [];
  allOffWritten = !anyOn;
}

/** Start the sampler (every 250 ms) and the output-device watch; returns the stop. */
export function startTcHealth(): () => void {
  // (a hidden window is read too: the sampler skips its judgement then, but logs the Generator's re-aligns and steps)
  const timer = setInterval(() => sampleTcHealth(), TC_HEALTH_MS);
  const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
  // the device list as the system has it now — never refreshOutputDevices, which may ask a permission (X31)
  const peek = () => { void peekOutputDevices().then((p) => { lastPeek = p ? { devices: p.devices, named: p.named } : null; }).catch(() => undefined); };
  md?.addEventListener?.('devicechange', peek);
  peek();
  return () => { clearInterval(timer); md?.removeEventListener?.('devicechange', peek); };
}

/**
 * the store while it is fresh, else a judgement of fresh inputs (`given`, for tests, or the stores now) on a copy of the
 * sampler's memory — passive: no sample counted, no red held, nothing logged (X11, X28)
 */
function current(nowMs: number, given?: TcHealthInput): { outputs: Record<TcOutId, TcOutHealth>; info: TcHealthInfo } {
  const s = useTcHealth.getState();
  if (s.sampledAt > 0 && nowMs - s.sampledAt <= 1000) return { outputs: s.outputs, info: s.info };
  const inp = given ?? readTcInputs(nowMs);
  const copy = cloneMem(mem);
  copy.events = [];
  return { outputs: judgeTcHealth(nowMs, inp, copy, true), info: infoOf(inp) };
}

const round1 = (v: number) => Math.round(v * 10) / 10;
const lastMinute = (ts: number[], nowMs: number) => ts.filter((t) => nowMs - t <= TC_REALIGN_WINDOW_MS).length;

/** get_timecode_health (MCP) — what the dots show, per output (hidden ones left out). Passive (`inp`: a test's inputs for a stale store). */
export function tcHealthOut(nowMs = performance.now(), inp?: TcHealthInput) {
  const { outputs, info } = current(nowMs, inp);
  return {
    playing: info.playing, rate: Math.round(info.rate * 10000) / 10000, fps: info.fps, hold: info.hold,
    generatorEngine: info.gen >= 0 ? `ENG ${info.gen + 1}` : null, thresholdMs: THRESHOLD_MS,
    outputs: IDS.filter((id) => !outputs[id].hidden).map((id) => {
      const o = outputs[id];
      return {
        output: o.name, on: o.on, clock: o.clock, measured: o.sync.measured,
        inSync: { state: o.sync.state, label: o.sync.label, detail: o.sync.help, errMs: o.sync.errMs == null ? null : Math.round(o.sync.errMs), forSec: round1(Math.max(0, nowMs - o.sync.since) / 1000) },
        speed: { state: o.speed.state, label: o.speed.label, detail: o.speed.help, rate: Math.round(o.speed.rate * 10000) / 10000 },
        realignsLastMinute: lastMinute(o.realigns, nowMs), reseeksLastMinute: lastMinute(o.reseeks, nowMs),
      };
    }),
    ...(!info.native ? { note: 'MTC and Art-Net timecode go out from the StruKture desktop app only' } : {}),
    hint: 'the TIMECODE panel\'s OUT line shows the same dots; timecode_out reads and changes the outputs',
  };
}

/** SHOW CHECK: each output as its IN SYNC dot reads it — plain words only (§5.9). Passive. */
export function tcHealthSummary(nowMs = performance.now(), inp?: TcHealthInput): ShowTcOut[] {
  const { outputs } = current(nowMs, inp);
  return IDS.map((id) => {
    const o = outputs[id];
    const bad = o.sync.state === 'bad';
    return {
      id, name: o.name, what: OUT_WORDS[id], on: o.on, hidden: o.hidden, clock: o.clock, measured: o.sync.measured,
      sync: o.sync.state, label: o.sync.label, reason: bad ? o.reason : '', badForMs: bad ? Math.max(0, nowMs - o.sync.since) : 0,
      realigns60: lastMinute(o.realigns, nowMs), lastRealign: o.lastRealign, reseeks60: lastMinute(o.reseeks, nowMs),
    };
  });
}

/** Test hook: the store, the memory and the LOG states start over. */
export function resetTcHealthForTest(): void {
  mem = newTcJudgeMem();
  lastBumpAt = -Infinity;
  allOffWritten = false;
  lastPeek = null;
  for (const k of ['tc-steps', 'tc-reseeks', 'tc-ltc-device-gone', 'tc-health-ltc', 'tc-health-mtc', 'tc-health-artnet']) clearLogOnce(k);
  logMem = newLogMem();
  useTcHealth.setState({ outputs: offOutputs(), rev: 0, sampledAt: 0, info: INFO0 });
}
