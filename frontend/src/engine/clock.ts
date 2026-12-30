/**
 * Transport: Web Audio playback of the active song (as the prototype does)
 * with a silent fallback clock when no song is loaded. Non-reactive position;
 * React subscribes to coarse state through `useTransport`.
 */
import { isAiff, parseAiff, pcmToAudioBuffer } from './aiff';
import { create } from 'zustand';
import { LS, readNumber, writeNumber } from '@/persist/local';
import { log, logRepeat } from '@/log/log';
import { fmt } from '@/time/smpte';
import { dbToAmp, ltcRate, ltcWorkletSource, newLtcCache, renderLtc } from './ltcGen';
import { backupOn, onHoldsChanged, outputsHeld } from './backupGate';

interface TransportState {
  playing: boolean;
  /** master tempo slider value, 50–150 (×0.5–×1.5) */
  rateV: number;
  loopOn: boolean;
  loopA: number | null;
  loopB: number | null;
  /** song length in seconds */
  dur: number;
  /** bumps whenever the position is changed by a seek/scrub (for React readouts) */
  posRev: number;
}

export const useTransport = create<TransportState>(() => ({
  playing: false, rateV: 100, loopOn: false, loopA: null, loopB: null, dur: 60, posRev: 0,
}));

const clock = {
  offset: 0,
  /** performance.now() (silent) or AudioContext time (audio) at play start */
  startAt: 0,
  rate: 1,
};

/**
 * The segments the clock ran before the current one, oldest first, kept by pause() and setRateLive() — a seek, a loop
 * wrap, a rate change and a stop all go through them: song position `offset` at context time `startAt`, rendering
 * until `stopAt`. What one rendered goes on coming out of the speakers for one output latency after that, so a
 * hand-timed stamp in that window belongs to it (heardStampAt). More than one can still be sounding — DECK SYNC moves
 * the rate every 40 ms during a pitch ride, inside one output latency — so the last ones stay, as long as they can be
 * heard (W9). A new song's buffer clears them: the old song's segments are never the new one's past.
 */
interface Seg { offset: number; startAt: number; rate: number; stopAt: number }
let pastSegs: Seg[] = [];
/** a segment that stopped longer ago than this is heard no more (an output latency is under a second) */
const SEG_KEEP_SEC = 2;
function keepSeg(seg: Seg): void {
  pastSegs = [...pastSegs.filter((p) => p.stopAt > seg.stopAt - SEG_KEEP_SEC), seg].slice(-64);
}
/**
 * End the playing segment at ONE reading `t` of the context clock (returned): it is kept for the heard walk and the
 * position is taken at the same `t`, so the next segment begins exactly where it ends. The render thread moves
 * currentTime on 128 frames at a time between two readings — a segment ended at one and a position taken at the next
 * were 2.7 ms apart, a seam heardFollowAt took for a jump and held for up to one output latency (X2).
 */
function cutSeg(a: AudioContext): number {
  const t = a.currentTime;
  keepSeg({ offset: clock.offset, startAt: clock.startAt, rate: clock.rate, stopAt: t });
  clock.offset = Math.min(duration(), clock.offset + (t - clock.startAt) * clock.rate);
  return t;
}
/** the past segment whose sound is heard at context time `h`, newest first; null = none */
function pastSegAt(h: number): Seg | null {
  for (let i = pastSegs.length - 1; i >= 0; i--) if (h >= pastSegs[i].startAt && h < pastSegs[i].stopAt) return pastSegs[i];
  return null;
}

let ac: AudioContext | null = null;
let buffer: AudioBuffer | null = null;
/** the song's original decode (stereo) kept beside `buffer` when that is a mono music channel */
let original: AudioBuffer | null = null;
/** Settings › AUDIO › Output channels */
export type OutputMode = 'music' | 'stereo' | 'left' | 'right';
let outMode: OutputMode = 'music';

/**
 * Settings › TIMECODE › LTC OUT: LTC on a second device — the file's timecode side, or LTC generated from the show clock
 * for a song without one [0.38.0]. `source` AUTO plays the file's side when the song has one and generates otherwise;
 * `showOffsetSec` is the active song's TC offset in real seconds (the show clock at its first sample), `fpsSel` the
 * project frame rate the generated LTC runs at; `channel` 'both' or one output channel (1-based) of the device.
 */
export interface TimecodeOutConfig {
  on: boolean; deviceId: string; side: 'auto' | 'left' | 'right'; leadMs: number;
  source?: 'auto' | 'file' | 'generate'; levelDb?: number; channel?: string; fpsSel?: string; showOffsetSec?: number;
  /** transport stopped: loop the stopped frame (default) or go silent */
  hold?: boolean;
}
let tcCfg: TimecodeOutConfig = { on: false, deviceId: 'default', side: 'auto', leadMs: 0 };
/** the side of `original` that carries timecode for the active song (opposite its music channel); null = none */
let tcAutoSide: 'left' | 'right' | null = null;
let tcSrc: AudioBufferSourceNode | null = null;
/** the timecode output's own AudioContext: its own sink, the same low-latency path as the music */
let tcCtx: AudioContext | null = null;
/** where the running timecode branch is: song position `tcPos` at tc-context time `tcPosAt` */
let tcPos = 0;
let tcPosAt = 0;
let tcTimer: ReturnType<typeof setInterval> | null = null;
let tcRestarts = 0;
/** the active song's timecode side as a mono buffer (from the song cache or derived from its stereo), and which side it is */
let tcBuffer: AudioBuffer | null = null;
let tcBufferSide: 'left' | 'right' | null = null;
/**
 * The generated-LTC branch: an audio worklet rendering the show clock (`node`), or — where the host has no audio
 * worklet — 0.5 s buffers scheduled a second ahead from here (`chunks`). `anchor` is what it was last told: show time
 * `tau` at tc-context time `at`, running at `rate`.
 */
let tcGen: { node: AudioWorkletNode | null; out: AudioNode; chunks: AudioBufferSourceNode[]; nextAt: number; anchor: { at: number; tau: number; rate: number } } | null = null;
let tcGenToken = 0;
let ltcModule: Promise<void> | null = null;
let ltcModuleFailed = '';

/** The timecode side of a file whose music sits on `musicChannel` ('stereo' = the file has no timecode side). */
export function tcSideFor(musicChannel: 'left' | 'right' | 'stereo' | undefined): 'left' | 'right' | null {
  return musicChannel === 'left' ? 'right' : musicChannel === 'right' ? 'left' : null;
}

/** The side the timecode output plays: the setting, or the song's own when AUTO. */
export function timecodeSourceSide(cfgSide: TimecodeOutConfig['side'], autoSide: 'left' | 'right' | null): 'left' | 'right' | null {
  return cfgSide === 'auto' ? autoSide : cfgSide;
}
/** When set (STEMS: S or M on separated stems — one stem's buffer, or their mix) playback uses this buffer instead of the mix. */
let solo: AudioBuffer | null = null;
let src: AudioBufferSourceNode | null = null;
/** Optional processing chain (stem solo preview, milestone 6). */
let chain: ((source: AudioNode, ctx: AudioContext) => AudioNode) | null = null;

export function audioContext(): AudioContext {
  if (!ac) ac = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
  return ac;
}

export async function decodeAudio(data: ArrayBuffer): Promise<AudioBuffer> {
  // Chromium has no AIFF demuxer — .aif/.aiff go through our own PCM parser (decodeAudioData would detach the buffer, so check first)
  if (isAiff(data)) return pcmToAudioBuffer(parseAiff(data), audioContext());
  return audioContext().decodeAudioData(data);
}

// ---------- the two audio exits: a STANDBY plays into silence [0.43.0] ----------

/**
 * Every sound the page makes leaves through one of two gains: the music's (one per music context) and the timecode
 * output's (one per LTC context). Nothing else connects to a destination (standbyAudioCoverage.test.ts reads the
 * sources). While BACKUP holds the audio (a STANDBY with STANDBY AUDIO SILENT) both stand at 0 and everything behind them
 * runs on — the music's source, the LTC branch, its HOLD frame — so a takeover only ramps them up: no source restarts,
 * the timecode is already where the music is heard. A context a test made without createGain connects straight on.
 */
let musicOut: { ctx: BaseAudioContext; gain: GainNode } | null = null;
let tcOut: { ctx: BaseAudioContext; gain: GainNode } | null = null;

function makeExit(c: BaseAudioContext): GainNode | null {
  if (typeof c.createGain !== 'function') return null;
  const gain = c.createGain();
  gain.gain.value = outputsHeld('audio') ? 0 : 1;
  gain.connect(c.destination);
  return gain;
}

/** The music's exit for `ctx`: playNow connects its source (through the chain and the channel routing) here. */
function musicExit(ctx: AudioContext): AudioNode {
  if (musicOut?.ctx === ctx) return musicOut.gain;
  const gain = makeExit(ctx);
  if (!gain) return ctx.destination;
  musicOut = { ctx, gain };
  return gain;
}

/** The timecode output's exit for `c`: routeTcOut connects the LTC branch, the generator and the HOLD frame here. */
function tcExit(c: AudioContext): AudioNode {
  if (tcOut?.ctx === c) return tcOut.gain;
  const gain = makeExit(c);
  if (!gain) return c.destination;
  tcOut = { ctx: c, gain };
  return gain;
}

/** The gain's value ramps from where it stands now to `to` over `rampMs` (a click-free cut or opening). */
function rampExit(out: { ctx: BaseAudioContext; gain: GainNode } | null, to: number, rampMs: number): void {
  if (!out) return;
  const p = out.gain.gain;
  try {
    const t = out.ctx.currentTime;
    p.cancelScheduledValues(t);
    p.setValueAtTime(p.value, t);
    p.linearRampToValueAtTime(to, t + Math.max(0, rampMs) / 1000);
  } catch { p.value = to; }
}

/**
 * BACKUP: open (true) or silence (false) both audio exits, ramped over `rampMs` — the takeover's opening, a demotion's
 * silence. Never a source restart, never the LTC output switched off: what plays behind the exits plays on.
 */
export function setStandbyAudioGain(open: boolean, rampMs = 10): void {
  rampExit(musicOut, open ? 1 : 0, rampMs);
  rampExit(tcOut, open ? 1 : 0, rampMs);
}

// the page's audio hold (the host's word through the inbox) moves both exits as it changes
onHoldsChanged((h) => setStandbyAudioGain(!h.audio));

export function setPlaybackChain(fn: typeof chain): void {
  chain = fn;
  const was = useTransport.getState().playing;
  if (was) { pauseNow(); playNow(); }
}

export function hasAudio(): boolean {
  return buffer != null;
}

/**
 * Which buffer plays: a stem solo when one is set, the song's music channel (`buffer`) in the
 * default mode, else the original decode so the file's stereo or one of its sides can go out
 * (falls back to `buffer` when the original is missing or is a different length).
 */
export function pickPlaybackBuffer<B extends { duration: number }>(mode: OutputMode, buf: B, orig: B | null, soloBuf: B | null): B {
  if (soloBuf && Math.abs(soloBuf.duration - buf.duration) < 2) return soloBuf;
  if (mode === 'music' || !orig) return buf;
  return Math.abs(orig.duration - buf.duration) < 0.05 ? orig : buf;
}

/**
 * LEFT / RIGHT need the splitter only for a stereo source. A mono source up-mixes to both outputs
 * by itself; through the splitter (discrete interpretation) its second side would be silence — a
 * song from the mono song cache went silent under RIGHT.
 */
export function outputRouteNeeded(mode: OutputMode, channels: number): boolean {
  return (mode === 'left' || mode === 'right') && channels >= 2;
}

/** LEFT / RIGHT: that channel of the playing buffer on both outputs; otherwise the node as is. */
function routeOutput(node: AudioNode, ctx: AudioContext, mode: OutputMode, channels = 2): AudioNode {
  if (!outputRouteNeeded(mode, channels)) return node;
  const split = ctx.createChannelSplitter(2);
  const merge = ctx.createChannelMerger(2);
  node.connect(split);
  const ch = mode === 'left' ? 0 : 1;
  split.connect(merge, ch, 0);
  split.connect(merge, ch, 1);
  return merge;
}

/** Settings › AUDIO › Output channels. Restarts playback in place when playing. */
export function setOutputMode(mode: OutputMode): void {
  if (mode === outMode) return;
  outMode = mode;
  const was = useTransport.getState().playing;
  if (was) { pauseNow(); playNow(); }
}

export function outputMode(): OutputMode { return outMode; }

/**
 * The timecode output's own context. A media stream into an <audio> element (0.17.23) added a
 * fixed lag of 100 ms or more on Windows; a second AudioContext with its own sink is the same
 * low-latency path the music takes. Two contexts run on two device clocks, so the branch is
 * aligned by both outputs' measured latencies at start and held there by the drift loop.
 */
function tcContext(): AudioContext {
  if (!tcCtx) tcCtx = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
  return tcCtx;
}

/** Route the timecode output to a device id ('' / 'default' = the system default). Rejects when the host cannot. */
export async function setTimecodeOutputDevice(id: string): Promise<void> {
  const c = tcContext() as unknown as { setSinkId?: (sinkId: string) => Promise<void> };
  if (typeof c.setSinkId !== 'function') throw new Error('this host cannot route the timecode output (AudioContext.setSinkId missing)');
  await c.setSinkId(id === 'default' ? '' : id);
}

/**
 * getOutputTimestamp() pairs the context time of the sample frame the DEVICE IS OUTPUTTING with the
 * wall time it did so — the output latency is already inside it. Only the fallback (no timestamp)
 * adds outputLatency by hand. (0.17.25 folded the latency in twice; with two near-equal devices
 * the two errors cancelled, with unequal ones they would not.)
 */
function outputTimestamp(ctx: AudioContext): { contextTime: number; performanceTime: number } | null {
  const ts = typeof ctx.getOutputTimestamp === 'function' ? ctx.getOutputTimestamp() : null;
  return ts && typeof ts.contextTime === 'number' && typeof ts.performanceTime === 'number' && ts.contextTime > 0 ? { contextTime: ts.contextTime, performanceTime: ts.performanceTime } : null;
}

/** Wall time (performance.now ms) at which context time `t` of `ctx` is HEARD on its device. */
function wallHeardOf(ctx: AudioContext, t: number): number {
  const ts = outputTimestamp(ctx);
  if (ts) return ts.performanceTime + (t - ts.contextTime) * 1000;
  return performance.now() + (t - ctx.currentTime + (ctx.outputLatency || 0)) * 1000;
}

/** Context time of `ctx` whose sample is heard on its device at wall time `wall`. */
function heardCtxTimeAt(ctx: AudioContext, wall: number): number {
  const ts = outputTimestamp(ctx);
  if (ts) return ts.contextTime + (wall - ts.performanceTime) / 1000;
  return ctx.currentTime - (ctx.outputLatency || 0) + (wall - performance.now()) / 1000;
}

/** The song position the MUSIC output is heard at, at wall time `wall` (performance.now ms). */
export function heardPosAt(wall: number): number {
  if (!ac) return now();
  return clock.offset + (heardCtxTimeAt(ac, wall) - clock.startAt) * clock.rate;
}

/**
 * The song position that was coming out of the speakers at wall time `wall`, for an event stamped by hand
 * (handTimed.ts: M, F, I / O, + MARK, a MIDI pad). heardPosAt runs the current segment backwards past its own start
 * — right for aligning a second output, wrong for a stamp: for one output latency after a play, a seek or a loop
 * wrap, the speakers still play what the PREVIOUS segment rendered (M 0.1 s after a 10–20 s loop wraps, with 0.15 s
 * of latency, heard 19.95 s, not 9.95 s — outside the loop), or nothing after a play from pause. A heard time before
 * the segment start maps through the previous segment while that was still sounding, else to the segment start:
 * never before it.
 */
export function heardStampAt(wall: number): number {
  if (!ac) return now();
  const h = heardCtxTimeAt(ac, wall);
  if (h >= clock.startAt) return clock.offset + (h - clock.startAt) * clock.rate;
  const p = pastSegAt(h);
  if (p) return p.offset + (h - p.startAt) * p.rate;
  return clock.offset;
}

/**
 * The heard position for a follower that runs the playhead on by itself from a stamp (the UNREAL BRIDGE) [0.41.0]:
 * `pos` is heard at wall time `wall`, or — when the playing segment is not heard yet (one output latency after a play,
 * a seek or a loop wrap) — `pos` is the segment's start and `holdSec` how long until it is heard: the follower holds
 * there until then. heardPosAt would run the new segment backwards past its start (content before a loop's start,
 * never heard inside it); heardStampAt would give the old segment, which a follower would run on past its end. Where
 * the audio goes on seamlessly (a DECK SYNC rate change, a restart at the same position) the old segment's own
 * position is the heard one, with no hold — through any number of them (a pitch ride moves the rate every 40 ms, so two
 * or more changes fall inside one output latency): the segments are walked back while each ends where the next begins,
 * and a jump (or the silence of a stop) is held at the first segment after it until that is heard [W9].
 */
export function heardFollowAt(wall: number): { pos: number; holdSec: number } {
  if (!useTransport.getState().playing || !buffer || !ac) return { pos: now(), holdSec: 0 };
  const h = heardCtxTimeAt(ac, wall);
  if (h >= clock.startAt) return { pos: Math.max(0, clock.offset + (h - clock.startAt) * clock.rate), holdSec: 0 };
  let next: { offset: number; startAt: number } = clock;
  for (let i = pastSegs.length - 1; i >= 0; i--) {
    const p = pastSegs[i];
    if (h >= p.stopAt || Math.abs(p.offset + (p.stopAt - p.startAt) * p.rate - next.offset) >= 0.002) break;
    if (h >= p.startAt) return { pos: Math.max(0, p.offset + (h - p.startAt) * p.rate), holdSec: 0 };
    next = p;
  }
  return { pos: next.offset, holdSec: Math.min(1, next.startAt - h) };
}

/** Where the timecode branch starts: the music's heard position at the instant the branch is heard, plus the lead the user set. */
export function tcAlignedOffset(heardPosAtTcStart: number, leadMs: number): number {
  return Math.max(0, heardPosAtTcStart + leadMs / 1000);
}

/**
 * Timecode out's one threshold [0.40.0]: past 40 ms a follower shows a frame off, so the page's drift loop restarts its
 * branch, the Generator's drift check re-seeks it, and the TIMECODE OUT dots read red.
 */
export const TC_DRIFT_SEC = 0.04;
/** a rate this close to ×1.00 is ×1.00 (DECK SYNC's pitch step, deckFollow.ts) [0.40.0] */
export const TC_RATE_EPS = 0.0005;
/** the transport runs at ×1.00, real time (the TIMECODE OUT dots' 100 % SPEED) [0.40.0] */
export function rateIsUnity(r = clock.rate): boolean { return Math.abs(r - 1) < TC_RATE_EPS; }

/**
 * Why the page's LTC last jumped [0.40.0] (the TIMECODE OUT dots): 'locate' — a play, seek, loop wrap, song change or a
 * setting that moves the time; 'realign' — its own drift correction; 'stall' — the scheduled chunks fell behind (the
 * page paused); 'deck' / 'chase' — a re-seek DECK SYNC or TC FOLLOW made; 'mirror' — a STANDBY's follower re-seeking onto
 * the LIVE computer's heard position [0.43.0]; 'takeover' — stamps the dots and the LOG at a takeover (which never seeks).
 */
export type TcJumpWhy = 'locate' | 'realign' | 'stall' | 'deck' | 'chase' | 'mirror' | 'takeover';
/** the page LTC's last jump: when (performance.now ms), why, and how far off it was (ms, + = it was ahead) */
let tcJump: { at: number; why: TcJumpWhy; errMs: number } | null = null;
let jumpCause: TcJumpWhy | null = null;
/** run a seek on behalf of DECK SYNC ('deck') or TC FOLLOW ('chase'): every timecode jump it causes is stamped so [0.40.0] */
export function withJumpCause<T>(why: TcJumpWhy, fn: () => T): T {
  const prev = jumpCause;
  jumpCause = why;
  try { return fn(); } finally { jumpCause = prev; }
}
/** the cause a jump made now is stamped with: a follower's re-seek inside withJumpCause, else the operator's 'locate' */
export function currentJumpCause(): TcJumpWhy { return jumpCause ?? 'locate'; }

// ---------- the transport's owner: this computer, or the LIVE computer it follows [0.43.0] ----------

/**
 * Who drives the transport: 'local' (this computer: the keyboard, the transport bar, the MCP, DECK SYNC, TC FOLLOW) or
 * 'mirror' (a STANDBY: the LIVE computer, through the follower). Under 'mirror' every exported writer below is refused
 * with one LOG line a kind — the follower's own calls run inside asTransportMirror, and the clock's own callers (a buffer
 * change, a loop wrap, the end of the song, a stem solo) use the private bodies and are never refused. With BACKUP off
 * nothing is refused, whatever the flag says.
 */
export type TransportOwner = 'local' | 'mirror';
let owner: TransportOwner = 'local';
let ownerWhy = '';
let mirrorDepth = 0;

/** backupTakeover's owner step only: a demotion hands the transport to the LIVE computer, a promotion takes it back. */
export function setTransportOwner(o: TransportOwner, why: string): void {
  owner = o;
  ownerWhy = why;
}

export function transportOwner(): TransportOwner { return owner; }
/** why the owner was last set (the role change's cause) */
export function transportOwnerWhy(): string { return ownerWhy; }

/** Run the follower's transport calls: they are not refused, and every jump they make is stamped 'mirror'. Synchronous scope. */
export function asTransportMirror<T>(fn: () => T): T {
  mirrorDepth++;
  try { return withJumpCause('mirror', fn); } finally { mirrorDepth--; }
}

/**
 * A local transport writer on a STANDBY: refused (true) with one LOG line per kind (`what`: PLAY, STOP, SEEK, TEMPO …),
 * folded ×N while it repeats. False while this computer owns the transport, inside asTransportMirror, or with BACKUP off.
 */
export function transportRefused(what: string): boolean {
  if (owner !== 'mirror' || mirrorDepth > 0 || !backupOn()) return false;
  logRepeat('info', 'transport', `standby-refused:${what}`, `STANDBY — the LIVE computer drives the transport (${what} not taken)`);
  return true;
}

/** The drift loop's decision: past 40 ms the branch restarts in place; inside it the rate is nudged (2 × the error, ±0.3 %). */
export function tcDriftAction(errSec: number): { restart: boolean; rateFactor: number } {
  if (Math.abs(errSec) > TC_DRIFT_SEC) return { restart: true, rateFactor: 1 };
  return { restart: false, rateFactor: 1 + Math.max(-0.003, Math.min(0.003, errSec * 2)) };
}

/** Settings › TIMECODE › LTC OUT. A change that affects the running branch restarts it in place (the music keeps playing). */
export function setTimecodeOutput(cfg: TimecodeOutConfig): void {
  const prev = tcCfg;
  tcCfg = { ...cfg };
  const changed = (k: keyof TimecodeOutConfig) => cfg[k] !== prev[k];
  // what the branch is made of restarts it; what the generator only reads (level, rate, the song's offset, the lead)
  // re-anchors a running one in place — a level slider dragged mid-show is no dropout
  const restart = (['on', 'side', 'source', 'channel'] as const).some(changed);
  const tune = (['levelDb', 'fpsSel', 'showOffsetSec', 'leadMs', 'hold'] as const).some(changed);
  if (!restart && !tune) return;
  if (cfg.on && cfg.source !== 'file' && typeof window !== 'undefined' && ac) void prepareLtcWorklet(tcContext());
  const playing = useTransport.getState().playing && !!buffer;
  if (!playing) { refreshTcHold(); return; }
  if (!cfg.on) { stopTcBranch(); return; }
  if (restart || (changed('leadMs') && tcSrc)) { startTcBranch(); return; }
  // a new lead, offset or rate moves the time (a jump); a level or HOLD change keeps the waveform continuous
  if (tcGen && tcCtx) anchorLtc(tcCtx.currentTime + 0.01, !(changed('leadMs') || changed('showOffsetSec') || changed('fpsSel')));
  else if (!tcSrc) startTcBranch(); // e.g. AUTO now generates for this song
}

/**
 * What the timecode branch plays for the active song: the file's timecode side, LTC generated from the show clock,
 * or nothing. FILE needs a song with a timecode side; AUTO plays that side when there is one and generates otherwise.
 * (A config from before 0.38.0 has no source: the file's side, as it was.)
 */
export function tcBranchMode(cfg: Pick<TimecodeOutConfig, 'source' | 'side'>, autoSide: 'left' | 'right' | null, hasFileTc = false): 'file' | 'generate' | null {
  const src = cfg.source ?? 'file';
  if (src === 'generate') return 'generate';
  // AUTO: the file's side only for a song that carries one (its music on L / R, or a timecode buffer loaded) — a LEFT /
  // RIGHT forced for some other song must not send a plain stereo song's music as timecode
  if (src === 'auto') return autoSide || hasFileTc ? 'file' : 'generate';
  return timecodeSourceSide(cfg.side, autoSide) ? 'file' : null;
}

/** tcBranchMode for the active song. */
function branchMode(): 'file' | 'generate' | null {
  return tcBranchMode(tcCfg, tcAutoSide, !!tcBuffer);
}

/** What the timecode output does for the active song (for the Settings status line). */
export function timecodeOutputState(): {
  on: boolean; side: 'left' | 'right' | null; hasTc: boolean; latency: { music: number | null; timecode: number | null };
  mode: 'file' | 'generate' | null; generator: 'worklet' | 'scheduled' | null; holding: boolean; error: string; channels: number;
} {
  const side = timecodeSourceSide(tcCfg.side, tcAutoSide);
  const cached = !!tcBuffer && (tcCfg.side === 'auto' || tcBufferSide === side);
  const ms = (c: AudioContext | null) => (c && c.outputLatency > 0 ? Math.round(c.outputLatency * 1000) : null);
  return {
    on: tcCfg.on, side, hasTc: cached || (!!original && original.numberOfChannels >= 2), latency: { music: ms(ac), timecode: ms(tcCtx) },
    mode: branchMode(), generator: tcGen ? (tcGen.node ? 'worklet' : 'scheduled') : null, holding: !!tcHold,
    error: ltcModuleFailed, channels: tcCtx ? Math.max(2, tcCtx.destination.maxChannelCount || 2) : 2,
  };
}

export function timecodeOutputOn(): boolean { return tcCfg.on; }

/**
 * Route a timecode signal to the timecode device: BOTH (mono on every speaker channel) or one output channel of a
 * multichannel interface (1-based; a stereo source is folded to mono — both its sides carry the same timecode). It
 * reaches the device through the timecode exit [0.43.0], which carries the device's channels as they are set here.
 */
function routeTcOut(node: AudioNode, c: AudioContext, channel: string | undefined): void {
  const n = Math.floor(Number(channel));
  const dest = c.destination;
  const exit = tcExit(c);
  if (!(n >= 1)) {
    try { dest.channelCount = 2; dest.channelInterpretation = 'speakers'; } catch { /* the host fixes it */ }
    fitTcExit(exit, dest);
    node.connect(exit);
    return;
  }
  const k = Math.min(n, Math.max(2, dest.maxChannelCount || 2));
  try { dest.channelCount = Math.max(2, k); dest.channelInterpretation = 'discrete'; } catch { /* the host fixes it */ }
  fitTcExit(exit, dest);
  const merger = c.createChannelMerger(Math.max(2, dest.channelCount));
  node.connect(merger, 0, k - 1);
  merger.connect(exit);
}

/** the timecode exit passes the device's channels untouched: as many, read the same way (a channel of a multichannel interface stays that channel) */
function fitTcExit(exit: AudioNode, dest: AudioDestinationNode): void {
  if (exit === dest) return;
  try {
    exit.channelCount = dest.channelCount;
    exit.channelCountMode = 'explicit';
    exit.channelInterpretation = dest.channelInterpretation;
  } catch { /* the host fixes it */ }
}

/**
 * The timecode branch for the active song: its cached timecode side (mono, both outputs) when it
 * matches the side wanted, else that side of its original decode; null when there is none.
 */
function makeTcSource(): AudioBufferSourceNode | null {
  const want = timecodeSourceSide(tcCfg.side, tcAutoSide);
  let buf: AudioBuffer | null = null;
  let side: OutputMode = 'music';
  if (tcBuffer && (tcCfg.side === 'auto' || tcBufferSide === want)) buf = tcBuffer;
  else if (want && original && original.numberOfChannels >= 2) { buf = original; side = want; }
  if (!buf) return null;
  const c = tcContext();
  void c.resume();
  const node = c.createBufferSource();
  node.buffer = buf;
  node.playbackRate.value = clock.rate;
  routeTcOut(routeOutput(node, c, side, buf.numberOfChannels), c, tcCfg.channel);
  return node;
}

/**
 * Start the timecode branch aligned to what the music output is heard at, and keep it there. `why` / `errMs`: the jump
 * this start is, for the TIMECODE OUT dots [0.40.0] — the operator's locate unless a follower or the drift loop says.
 */
function startTcBranch(why: TcJumpWhy = currentJumpCause(), errMs = 0): void {
  // generated LTC: the HOLD frame keeps looping until the generator takes over, sample-exact (no gap at play)
  stopTcBranch(true);
  if (!tcCfg.on || !ac || !buffer) { stopTcHold(); return; }
  tcJump = { at: performance.now(), why, errMs };
  const mode = branchMode();
  if (mode === 'generate') { startLtcGenerator(); return; }
  stopTcHold();
  if (mode !== 'file') return;
  const node = makeTcSource();
  if (!node) return;
  const c = tcContext();
  const at = c.currentTime + 0.03; // scheduled a little ahead so the start lands exactly
  const offset = tcAlignedOffset(heardPosAt(wallHeardOf(c, at)), tcCfg.leadMs);
  tcSrc = node;
  tcPos = offset;
  tcPosAt = at;
  node.start(at, offset);
  tcTimer = setInterval(tcDriftTick, 1000);
}

function stopTcBranch(keepHold = false): void {
  if (tcTimer) { clearInterval(tcTimer); tcTimer = null; }
  if (tcSrc) { try { tcSrc.stop(); } catch { /* already stopped */ } tcSrc = null; }
  stopLtcGenerator();
  if (!keepHold) stopTcHold();
}

/** a device that plays says what it puts out every 10 to 50 ms */
const DEVICE_RUNS_MS = 100;
/** This soon after the last sound the output is taken to be awake still. (After 2.5 min of silence a play took 0.96 s to be heard; where in between it falls asleep was not measured.) */
const AWAKE_MS = 20_000;
/** when music that was heard last stopped (performance.now ms) */
let soundedAt = -Infinity;
/**
 * Resolves once the music of a play is being HEARD — the output's timestamp has reached the play's start — or after
 * `maxMs`. A context resuming on Windows takes up to a few hundred ms: timecode that started counting at the press of
 * play ran that far ahead of the music until its first correction (measured 290 ms on Art-Net, 80 ms on LTC).
 *
 * `leadMs` [0.72.0]: that much before it is heard, for a follower that needs the time to start (STRUKTURE SYNC LOCK). Only when music was
 * heard shortly before: a device that slept looks awake at the press too, and then took 0.96 s to start (measured after 2.5 min).
 */
export function whenAudioHeard(maxMs = 1500, leadMs = 0): Promise<void> {
  return new Promise((resolve) => {
    const t0 = performance.now(), awake = t0 - soundedAt < AWAKE_MS;
    const check = () => {
      if (!useTransport.getState().playing || !ac || !buffer) { resolve(); return; }
      const ts = outputTimestamp(ac);
      const heardCtx = ts ? ts.contextTime : ac.currentTime - (ac.outputLatency || 0);
      const wall = performance.now();
      const soon = leadMs > 0 && awake && !!ts && wall - ts.performanceTime < DEVICE_RUNS_MS && heardCtxTimeAt(ac, wall + leadMs) >= clock.startAt;
      if (soon || heardCtx >= clock.startAt || wall - t0 > maxMs) resolve();
      else setTimeout(check, 4);
    };
    check();
  });
}

/** Once a second: two contexts run on two device clocks; keep the timecode branch on the music's heard position. */
function tcDriftTick(): void {
  if (!tcCtx || !ac || !useTransport.getState().playing) return;
  if (tcGen) { ltcGeneratorTick(); return; }
  if (!tcSrc) return;
  const c = tcCtx;
  const T = c.currentTime;
  if (T < tcPosAt) return; // not started yet
  tcPos += (T - tcPosAt) * tcSrc.playbackRate.value;
  tcPosAt = T;
  const expected = tcAlignedOffset(heardPosAt(wallHeardOf(c, T)), tcCfg.leadMs);
  const err = expected - tcPos;
  const act = tcDriftAction(err);
  if (act.restart) {
    tcRestarts++;
    log('warn', 'audio', `timecode output re-aligned · was ${Math.round(err * 1000)} ms off${tcRestarts > 3 ? ' · the two devices run on very different clocks' : ''}`);
    // err = where it should be − where it is: the branch was ahead by −err
    startTcBranch('realign', Math.round(-err * 1000));
    return;
  }
  tcSrc.playbackRate.value = clock.rate * act.rateFactor;
}

// ---------- generated LTC [0.38.0] ----------

/** Load the LTC worklet into the timecode context once (from its source text, so no extra file ships). False = none. */
async function prepareLtcWorklet(c: AudioContext): Promise<boolean> {
  if (!c.audioWorklet || typeof AudioWorkletNode === 'undefined') { ltcModuleFailed = 'this host has no audio worklet · LTC is scheduled from the page instead'; return false; }
  if (!ltcModule) {
    const url = URL.createObjectURL(new Blob([ltcWorkletSource()], { type: 'text/javascript' }));
    ltcModule = c.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
  }
  try { await ltcModule; return true; } catch (e) { ltcModuleFailed = `LTC worklet · ${(e as Error).message || e} · scheduled from the page instead`; return false; }
}

/** The show time the generated LTC should carry when the timecode device outputs context time `at`. */
function ltcExpectedTau(c: AudioContext, at: number): number {
  return tcAlignedOffset(heardPosAt(wallHeardOf(c, at)), tcCfg.leadMs) + (tcCfg.showOffsetSec || 0);
}

let ltcChunkCache = newLtcCache();
let ltcLastDrift = 0;

function startLtcGenerator(): void {
  const c = tcContext();
  void c.resume();
  const token = ++tcGenToken;
  void prepareLtcWorklet(c).then(async (ok) => {
    await whenAudioHeard();
    if (token !== tcGenToken || !tcCfg.on || !buffer || !useTransport.getState().playing) return;
    const first = ltcAnchor(c, c.currentTime + 0.03);
    // the held frame ends where the running LTC begins
    if (tcHold) { const h = tcHold; tcHold = null; tcHoldFrame = null; try { h.stop(first.anchor.at); } catch { /* already stopped */ } }
    let node: AudioWorkletNode | null = null;
    if (ok) {
      // the first anchor rides with the node, so its very first block already carries timecode
      try { node = new AudioWorkletNode(c, 'strukture-ltc', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { run: first.msg } }); } catch (e) { ltcModuleFailed = `LTC worklet · ${(e as Error).message} · scheduled from the page instead`; }
    }
    const out: AudioNode = node ?? c.createGain();
    routeTcOut(out, c, tcCfg.channel);
    tcGen = { node, out, chunks: [], nextAt: 0, anchor: first.anchor };
    ltcChunkCache = newLtcCache();
    if (!node) { tcGen.nextAt = first.anchor.at; fillLtcChunks(); }
    ltcLastDrift = c.currentTime;
    // the worklet only needs the once-a-second alignment; scheduled buffers are topped up ten times a second
    tcTimer = setInterval(tcDriftTick, node ? 1000 : 100);
  });
}

function stopLtcGenerator(): void {
  tcGenToken++;
  if (!tcGen) return;
  if (tcGen.node) { try { tcGen.node.port.postMessage({ type: 'stop' }); } catch { /* closed */ } }
  for (const ch of tcGen.chunks) { try { ch.stop(); } catch { /* already stopped */ } }
  try { tcGen.out.disconnect(); } catch { /* not connected */ }
  tcGen = null;
}

/** The anchor for context time `at` — the expected show time there, the transport's rate — and its worklet message. */
function ltcAnchor(c: AudioContext, at: number): { anchor: { at: number; tau: number; rate: number }; msg: Record<string, unknown> } {
  const r = ltcRate(tcCfg.fpsSel || '30');
  const anchor = { at, tau: ltcExpectedTau(c, at), rate: clock.rate };
  return { anchor, msg: { type: 'run', ...anchor, fps: r.fps, nom: r.nom, df: r.df, amp: dbToAmp(tcCfg.levelDb ?? -10) } };
}

/**
 * Tell the generator what to carry from context time `at` on. `continuous` keeps the show time where the current
 * anchor already has it (a rate or level change, a drift nudge: the waveform never jumps) at `rate` (default the
 * transport's); otherwise it takes the expected show time — a jump, for a start or a large error, stamped `why` for
 * the TIMECODE OUT dots [0.40.0].
 */
function anchorLtc(at: number, continuous = false, rate = clock.rate, why: TcJumpWhy = currentJumpCause(), errMs = 0): void {
  if (!tcGen || !tcCtx) return;
  if (!continuous) tcJump = { at: performance.now(), why, errMs };
  const { anchor, msg } = ltcAnchor(tcCtx, at);
  if (continuous) {
    const a = tcGen.anchor;
    anchor.tau = a.tau + (at - a.at) * a.rate;
    anchor.rate = rate;
    msg.tau = anchor.tau;
    msg.rate = rate;
  }
  tcGen.anchor = anchor;
  if (tcGen.node) {
    tcGen.node.port.postMessage(msg);
    return;
  }
  // scheduled buffers: every chunk still to sound stops at `at` (a later stop replaces an earlier one) and the queue is
  // rendered again from the new anchor
  for (const ch of tcGen.chunks) { try { ch.stop(at); } catch { /* already stopped */ } }
  tcGen.nextAt = at;
  fillLtcChunks();
}

/** Scheduled buffers (no worklet): keep a second of LTC queued, 0.5 s at a time, back to back on the context clock. */
function fillLtcChunks(): void {
  if (!tcGen || tcGen.node || !tcCtx) return;
  const c = tcCtx;
  const r = ltcRate(tcCfg.fpsSel || '30');
  const amp = dbToAmp(tcCfg.levelDb ?? -10);
  if (tcGen.nextAt < c.currentTime + 0.005) {
    // fell behind (a stalled page): start again just ahead — a jump the follower sees, nobody asked for [0.40.0]
    const skipped = Math.round((c.currentTime + 0.02 - tcGen.nextAt) * 1000);
    tcJump = { at: performance.now(), why: 'stall', errMs: skipped };
    logRepeat('warn', 'audio', 'tc-ltc-stall', `LTC output fell behind and started again ${skipped} ms ahead · StruKture paused (no audio worklet here, so LTC is scheduled from the page)`);
    tcGen.nextAt = c.currentTime + 0.02;
  }
  tcGen.chunks = tcGen.chunks.filter((ch) => (ch as AudioBufferSourceNode & { endsAt?: number }).endsAt! > c.currentTime);
  while (tcGen.nextAt < c.currentTime + 1) {
    const len = Math.round(c.sampleRate * 0.5);
    const buf = c.createBuffer(1, len, c.sampleRate);
    const a = tcGen.anchor;
    renderLtc(buf.getChannelData(0), len, a.tau + (tcGen.nextAt - a.at) * a.rate, a.rate / c.sampleRate, r.fps, r.nom, r.df, amp, ltcChunkCache);
    const src = c.createBufferSource() as AudioBufferSourceNode & { endsAt?: number };
    src.buffer = buf;
    src.connect(tcGen.out);
    src.start(tcGen.nextAt);
    tcGen.nextAt += len / c.sampleRate;
    src.endsAt = tcGen.nextAt;
    tcGen.chunks.push(src);
  }
}

/**
 * The generator's alignment (once a second), as the file branch does it: within 40 ms the rate is nudged (2 × the
 * error, ±0.3 %) with the waveform continuous — a jump would cost the follower a frame each time; past 40 ms it jumps
 * to the music's heard position.
 */
function ltcGeneratorTick(): void {
  if (!tcGen || !tcCtx) return;
  const c = tcCtx;
  if (!tcGen.node) fillLtcChunks();
  if (c.currentTime - ltcLastDrift < 0.95) return;
  ltcLastDrift = c.currentTime;
  const T = c.currentTime + 0.05;
  const a = tcGen.anchor;
  const err = ltcExpectedTau(c, T) - (a.tau + (T - a.at) * a.rate);
  const act = tcDriftAction(err);
  if (act.restart) {
    tcRestarts++;
    log('warn', 'audio', `LTC output re-aligned · was ${Math.round(err * 1000)} ms off${tcRestarts > 3 ? ' · the two devices run on very different clocks' : ''}`);
    // err = where it should be − where it is: the LTC was ahead by −err
    anchorLtc(T, false, clock.rate, 'realign', Math.round(-err * 1000));
    return;
  }
  anchorLtc(T, true, clock.rate * act.rateFactor);
}

// ---------- HOLD: the stopped frame while the transport stands [0.38.0] ----------

let tcHold: AudioBufferSourceNode | null = null;
/** the frame the HOLD node loops (null = none) — the TIMECODE OUT dots compare it with the playhead's [0.40.0] */
let tcHoldFrame: number | null = null;

function stopTcHold(): void {
  if (tcHold) { try { tcHold.stop(); } catch { /* already stopped */ } tcHold = null; }
  tcHoldFrame = null;
}

/**
 * With the transport stopped and HOLD on, the timecode device loops the LTC of the frame the playhead stands on, so
 * a chasing rig holds that frame (and follows a scrub) instead of losing its timecode. Generated LTC only. Called on
 * every stop, paused seek or scrub, song change and setting change; off while playing.
 */
function refreshTcHold(): void {
  stopTcHold();
  if (!tcCfg.on || tcCfg.hold === false || !buffer || useTransport.getState().playing) return;
  // only generated LTC holds: a file's own LTC may run at another rate or time than the show clock labels it
  if (branchMode() !== 'generate') return;
  if (typeof window === 'undefined') return;
  const c = tcContext();
  void c.resume();
  const r = ltcRate(tcCfg.fpsSel || '30');
  const n = Math.floor((clock.offset + (tcCfg.showOffsetSec || 0)) * r.fps + 1e-6);
  if (n < 0) return;
  const len = Math.max(1, Math.round(c.sampleRate / r.fps));
  const buf = c.createBuffer(1, len, c.sampleRate);
  renderLtc(buf.getChannelData(0), len, n / r.fps, 1 / (r.fps * len), r.fps, r.nom, r.df, dbToAmp(tcCfg.levelDb ?? -10), newLtcCache());
  const node = c.createBufferSource();
  node.buffer = buf;
  node.loop = true;
  routeTcOut(node, c, tcCfg.channel);
  node.start();
  tcHold = node;
  tcHoldFrame = n;
}

/**
 * The music of a play is being heard [0.40.0]: false while stopped; true for the silent clock (no song, nothing to wait
 * for); else whenAudioHeard's test — the output's timestamp has reached the play's start.
 */
export function musicHeard(): boolean {
  if (!useTransport.getState().playing) return false;
  if (!ac || !buffer) return true;
  const ts = outputTimestamp(ac);
  const heardCtx = ts ? ts.contextTime : ac.currentTime - (ac.outputLatency || 0);
  return heardCtx >= clock.startAt;
}

/** LTC OUT (the page's branch) as the TIMECODE OUT dots read it [0.40.0] — pure reads: never creates the context (tcContext()), never corrects */
export interface PageLtcHealth {
  /** tcCfg.on (false on a Mac) */
  on: boolean;
  /** tcGen → 'generate', tcSrc → 'file', none → null */
  branch: 'generate' | 'file' | null;
  /** the branch minus where it should be (ms, + = ahead); null = none, or scheduled to start later */
  errMs: number | null;
  /** the frame the HOLD node loops */
  holdFrame: number | null;
  /** the frame HOLD should loop for the playhead (refreshTcHold's formula); null without a buffer */
  wantHoldFrame: number | null;
  /** the branch's last jump */
  jump: { at: number; why: TcJumpWhy; errMs: number } | null;
  /** the LTC context's state ('running' · 'suspended' · 'closed' · 'interrupted'); null = no context yet */
  ctxState: string | null;
  /** its currentTime */
  ctxTime: number | null;
  /** the device the context plays to ('default' for the system default, 'none' for a silent sink); null = the host has no sinkId */
  sinkId: string | null;
  /** the device asked for, as audioOutput.ts normalizes it */
  wantSink: string;
}

/** '' and the pre-0.17.22 label both mean the system default (audioOutput.ts normalizeSink; not imported — it imports this file) */
const sinkOf = (v: string | undefined): string => (!v || v === 'System default output' ? 'default' : v);

export function tcOutHealthNow(): PageLtcHealth {
  const c = tcCtx;
  let errMs: number | null = null;
  if (c && tcGen) {
    const T = c.currentTime + 0.05;
    const a = tcGen.anchor;
    if (T >= a.at) errMs = ((a.tau + (T - a.at) * a.rate) - ltcExpectedTau(c, T)) * 1000;
  } else if (c && tcSrc) {
    const T = c.currentTime;
    if (T >= tcPosAt) {
      const pos = tcPos + (T - tcPosAt) * tcSrc.playbackRate.value;
      errMs = (pos - tcAlignedOffset(heardPosAt(wallHeardOf(c, T)), tcCfg.leadMs)) * 1000;
    }
  }
  let sinkId: string | null = null;
  const raw = c ? (c as unknown as { sinkId?: unknown }).sinkId : undefined;
  if (typeof raw === 'string') sinkId = raw === '' ? 'default' : raw;
  else if (raw && typeof raw === 'object') sinkId = 'none';
  const fps = ltcRate(tcCfg.fpsSel || '30').fps;
  return {
    on: tcCfg.on, branch: tcGen ? 'generate' : tcSrc ? 'file' : null, errMs,
    holdFrame: tcHoldFrame, wantHoldFrame: buffer ? Math.floor((clock.offset + (tcCfg.showOffsetSec || 0)) * fps + 1e-6) : null,
    jump: tcJump ? { ...tcJump } : null,
    ctxState: c ? String(c.state) : null, ctxTime: c ? c.currentTime : null,
    sinkId, wantSink: sinkOf(tcCfg.deviceId),
  };
}

/**
 * The active song's timecode side arrived (from its cache, its stereo, or a decode): keep it and, if
 * the song is playing without a timecode branch yet, start one now at the current position.
 */
export function setTimecodeBuffer(buf: AudioBuffer | null, side: 'left' | 'right' | null): void {
  tcBuffer = buf;
  tcBufferSide = side;
  if (!buf || !tcCfg.on || !ac || !useTransport.getState().playing || tcSrc || tcGen) return;
  startTcBranch();
}

/** Settings › AUDIO › Output device: route the AudioContext to a device ('' / 'default' = the system default). Rejects when the host cannot. */
export async function setOutputDevice(id: string): Promise<void> {
  const ctx = audioContext() as unknown as { setSinkId?: (sinkId: string) => Promise<void> };
  if (typeof ctx.setSinkId !== 'function') throw new Error('this host cannot pick an output device (AudioContext.setSinkId missing)');
  await ctx.setSinkId(id === 'default' ? '' : id);
}

/**
 * stems.ts, on its first S or M: told when another song's buffer is installed (setBuffer drops the solo buffer there).
 * A `var` without an initializer and a setter, never an import of stems.ts here: clock.ts loads under store/app.ts.
 */
// eslint-disable-next-line no-var
var bufferChangedHook: (() => void) | null | undefined;
export function setBufferChangedHook(fn: (() => void) | null): void { bufferChangedHook = fn; }

/** Audition a separated stem in place of the mix (null = back to the mix). Keeps the position. */
export function setSoloBuffer(buf: AudioBuffer | null): void {
  solo = buf;
  const was = useTransport.getState().playing;
  if (was) { pauseNow(); playNow(); }
}

export function soloBuffer(): AudioBuffer | null {
  return solo;
}

/** Install the active song's buffer (or none) and its original decode. Stops playback, keeps position clamped. */
export function setBuffer(buf: AudioBuffer | null, orig: AudioBuffer | null = null, tcSide: 'left' | 'right' | null = null, tc: AudioBuffer | null = null): void {
  if (useTransport.getState().playing) pauseNow();
  pastSegs = [];
  buffer = buf;
  original = orig;
  tcAutoSide = tcSide;
  tcBuffer = tc;
  tcBufferSide = tc ? tcSide : null;
  solo = null;
  // STEMS [0.59.0]: a part of the last song's mix is nothing this one has — the panel's S and M go off with the buffer
  bufferChangedHook?.();
  const dur = buf ? buf.duration : 60;
  useTransport.setState({ dur: Math.max(1, dur) });
  if (clock.offset > dur) clock.offset = dur;
  refreshTcHold();
}

export function duration(): number {
  return useTransport.getState().dur || 60;
}

/**
 * The exact position a pause stopped at and a play starts from (play() leaves it alone but for the end → 0 reset) — BEAT
 * GATES compare a pause and a play on it, never on now(), whose context clock moves between two readings [0.42.0].
 */
export function playheadOffset(): number {
  return clock.offset;
}

export function now(): number {
  const { playing } = useTransport.getState();
  if (!playing) return clock.offset;
  const elapsed = buffer && ac ? ac.currentTime - clock.startAt : (performance.now() - clock.startAt) / 1000;
  return Math.min(duration(), clock.offset + elapsed * clock.rate);
}

/** set while setRateV restarts the source: the music never stopped, so pause and play write no LOG line of their own */
let rateRestart = false;

export function play(): void {
  if (transportRefused('PLAY') || transportGuarded('PLAY')) return;
  playNow();
}

/**
 * FILLER [0.58.0]: what a filler as the active entry keeps off the transport — it runs on the live beat: no song to PLAY,
 * no playhead to SEEK or SCRUB, no loop points of its own (LOOP IN, LOOP OUT, LOOP). The guard says why, or null to let
 * the action through; each refusal is one LOG line, folded while it repeats. Set by engine/fillers.ts. A seek is kept
 * off only when it is the operator's ('locate'): DECK SYNC's, TC FOLLOW's and BACKUP's re-seeks are never.
 */
export type TransportGuardAction = 'PLAY' | 'SEEK' | 'SCRUB' | 'LOOP IN' | 'LOOP OUT' | 'LOOP';
// (`var` without an initializer: fillers.ts installs it at module load, which an import cycle can run before this body)
// eslint-disable-next-line no-var
var transportGuard: ((action: TransportGuardAction) => string | null) | null | undefined;
export function setTransportGuard(fn: ((action: TransportGuardAction) => string | null) | null): void { transportGuard = fn; }
/** Why `action` would be kept off now (no LOG line), null when it may run — the MCP, the menus and the transport bar ask first. */
export function transportGuardWhy(action: TransportGuardAction): string | null {
  return transportGuard?.(action) ?? null;
}
function transportGuarded(action: TransportGuardAction): boolean {
  const why = transportGuardWhy(action);
  if (why) logRepeat('info', 'transport', `transport-guard:${why}`, why);
  return !!why;
}

/**
 * CUE CALLER [0.45.0]: each stretch the playhead runs without a jump is a run — it begins at every play, so at every seek
 * and loop wrap while playing too (both pause and play again) — numbered, with the song second it began at. TEMPO starts
 * none, though it restarts the source: a slider on the move does that faster than the cues are looked at [0.64.0].
 */
let runId = 0;
let runStart = 0;
/** The last run that ended [0.64.0]: the second it played up to, and why — the song's end, a loop's OUT, else what stopped or moved it. */
export interface RunEnd { id: number; at: number; why: 'end' | 'loop' | TcJumpWhy }
export interface PlayRun { id: number; start: number; ended?: RunEnd }
let runEnded: RunEnd | undefined;
/** applyLoop's OUT while it wraps: the run plays up to it, not to the frame that saw it */
let wrappingAt: number | null = null;
export function playRun(): PlayRun { return { id: runId, start: runStart, ended: runEnded }; }

/** a follower's correction up to this plays on (BEAT GATES' NUDGE_MAX_SEC); a longer one is a jump of the DJ's or the clock's */
export const RUN_NUDGE_SEC = 0.5;
/**
 * The run goes on from run `since` as if it had not ended [0.64.0]: from the same place (a stem, PLAY after a
 * pause), or DECK SYNC, TC FOLLOW or a STANDBY's follower set it right by a little — what lies between was not jumped over.
 */
export function runsOn(run: PlayRun, since: number): boolean {
  const e = run.ended;
  if (!e || e.id !== since || run.id !== since + 1) return false;
  const moved = Math.abs(run.start - e.at);
  return moved <= 0.005 || ((e.why === 'deck' || e.why === 'chase' || e.why === 'mirror') && moved <= RUN_NUDGE_SEC);
}

function playNow(): void {
  if (useTransport.getState().playing) return;
  // (TEMPO moved: the same run goes on, in the song's last moment too)
  if (!rateRestart) {
    if (clock.offset >= duration() - 0.05) clock.offset = 0;
    runId++;
    runStart = clock.offset;
  }
  if (buffer) {
    const ctx = audioContext();
    void ctx.resume();
    src = ctx.createBufferSource();
    src.buffer = pickPlaybackBuffer(outMode, buffer, original, solo);
    src.playbackRate.value = clock.rate;
    const out = chain ? chain(src, ctx) : src;
    routeOutput(out, ctx, outMode, src.buffer.numberOfChannels).connect(musicExit(ctx));
    const thisSrc = src;
    src.onended = () => {
      if (src !== thisSrc || loopTakesEnd()) return;
      if (useTransport.getState().playing && now() >= duration() - 0.1) {
        clock.offset = duration();
        runEnded = { id: runId, at: clock.offset, why: 'end' };
        soundedAt = performance.now();
        useTransport.setState({ playing: false });
        // the timecode branch ends with the song (generated LTC would run on with no source to end it)
        stopTcBranch();
        refreshTcHold();
      }
    };
    const when = ctx.currentTime;
    clock.startAt = when;
    src.start(when, clock.offset);
    // the timecode output: the file's timecode side on its own device, aligned to this start
    if (tcCfg.on) startTcBranch();
  } else {
    clock.startAt = performance.now();
  }
  useTransport.setState({ playing: true });
  // a STANDBY's follower plays and seeks quietly: its corrections are no play the operator made
  if (!rateRestart && currentJumpCause() !== 'mirror') log('info', 'transport', `play @ ${fmt(clock.offset)}${clock.rate !== 1 ? ` · rate ${clock.rate.toFixed(2)}` : ''}`);
}

function stopSource() {
  stopTcBranch();
  if (!src) return;
  try { src.onended = null; src.stop(); } catch { /* already stopped */ }
  src = null;
}

export function pause(): void {
  if (transportRefused('STOP')) return;
  pauseNow();
}

function pauseNow(): void {
  if (!useTransport.getState().playing) return;
  if (buffer && musicHeard()) soundedAt = performance.now();
  // (the segment that stops here: what it rendered is still heard for one output latency — heardStampAt)
  if (buffer && ac) cutSeg(ac);
  else { pastSegs = []; clock.offset = now(); }
  if (!rateRestart) runEnded = { id: runId, at: wrappingAt ?? clock.offset, why: wrappingAt != null ? 'loop' : currentJumpCause() };
  stopSource();
  useTransport.setState({ playing: false });
  if (!rateRestart && currentJumpCause() !== 'mirror') log('info', 'transport', `stop @ ${fmt(clock.offset)}`);
  writeNumber(LS.pos, clock.offset);
  refreshTcHold();
}

export function togglePlay(): void {
  const playing = useTransport.getState().playing;
  if (transportRefused(playing ? 'STOP' : 'PLAY')) return;
  if (playing) pauseNow(); else if (!transportGuarded('PLAY')) playNow();
}

export function seekTo(t: number): void {
  if (transportRefused('SEEK')) return;
  // FILLER [0.58.0]: the operator's seek only — a follower's re-seek runs inside withJumpCause and is never kept off
  if (currentJumpCause() === 'locate' && transportGuarded('SEEK')) return;
  seekNow(t);
}

function seekNow(t: number): void {
  const clamped = Math.max(0, Math.min(duration(), t));
  const was = useTransport.getState().playing;
  if (was) pauseNow();
  clock.offset = clamped;
  writeNumber(LS.pos, clamped);
  if (was) playNow(); else { useTransport.setState((s) => ({ posRev: s.posRev + 1 })); refreshTcHold(); }
}

/** Called by the tick loop when playback runs past the end. */
export function onReachedEnd(): void {
  if (!useTransport.getState().playing || loopTakesEnd()) return;
  clock.offset = duration();
  runEnded = { id: runId, at: clock.offset, why: 'end' };
  stopSource();
  useTransport.setState({ playing: false });
  refreshTcHold();
}

/**
 * TEMPO (the transport bar's slider, set_tempo, a learned MIDI control). Playing, the source restarts at the new rate
 * from where it is, and the LOG has one line, `TEMPO 110 % @ 0:50.20` — a slider drag folds into it (×N) — not a stop
 * and a play that never were.
 */
export function setRateV(v: number): void {
  if (transportRefused('TEMPO')) return;
  rateVNow(v);
}

function rateVNow(v: number): void {
  const rate = Math.max(0.5, Math.min(1.5, v / 100));
  const was = useTransport.getState().playing;
  rateRestart = was;
  try {
    if (was) pauseNow();
    clock.rate = rate;
    if (was) playNow();
  } finally { rateRestart = false; }
  useTransport.setState({ rateV: Math.round(rate * 100) });
  if (was && currentJumpCause() !== 'mirror') logRepeat('info', 'transport', 'tempo', `TEMPO ${Math.round(rate * 100)} % @ ${fmt(clock.offset)}`);
}

/**
 * Change the playback rate WITHOUT restarting the source — DECK SYNC follows a DJ's pitch fader,
 * which moves all the time. The clock is re-anchored at the current position and the source's rate
 * changes in place; the segment before stays on record for heardStampAt, like a pause.
 */
export function setRateLive(r: number): void {
  if (transportRefused('RATE')) return;
  rateLiveNow(r);
}

function rateLiveNow(r: number): void {
  const next = Math.max(0.5, Math.min(1.5, r));
  if (next === clock.rate) return;
  if (useTransport.getState().playing) {
    if (buffer && ac && src) {
      const t = cutSeg(ac);
      clock.startAt = t;
      src.playbackRate.setValueAtTime(next, t);
      // TIMECODE OUTPUT: book what the branch played at the old rate, then move it to the new one with its
      // drift nudge kept — left alone, a pitch move of a few % would only be caught by a restart of the branch
      if (tcSrc && tcCtx) {
        const T = tcCtx.currentTime;
        if (T >= tcPosAt) { tcPos += (T - tcPosAt) * tcSrc.playbackRate.value; tcPosAt = T; }
        const nudge = clock.rate > 0 ? tcSrc.playbackRate.value / clock.rate : 1;
        tcSrc.playbackRate.setValueAtTime(next * nudge, T);
      }
    } else {
      clock.offset = now();
      clock.startAt = performance.now();
    }
  }
  clock.rate = next;
  // the generator takes the new rate with its waveform continuous (DECK SYNC moves the pitch all the time)
  if (tcGen && tcCtx) anchorLtc(tcCtx.currentTime + 0.01, true, next);
  useTransport.setState({ rateV: Math.round(next * 100) });
}

export function rate(): number {
  return clock.rate;
}

/** I: the loop in point at `t` — the key passes where it was HEARD (handTimed.ts); without one, the playhead. */
export function setLoopIn(t?: number): void {
  if (transportRefused('LOOP IN') || transportGuarded('LOOP IN')) return;
  const s = useTransport.getState();
  const a = t != null && Number.isFinite(t) ? Math.max(0, Math.min(duration(), t)) : now();
  let b = s.loopB;
  if (b != null && b <= a) b = null;
  log('info', 'transport', `loop in @ ${fmt(a)}`);
  useTransport.setState({ loopA: a, loopB: b, loopOn: b != null ? true : s.loopOn });
}

/** O: the loop out point at `t` (as setLoopIn); without one, the playhead. */
export function setLoopOut(t?: number): void {
  if (transportRefused('LOOP OUT') || transportGuarded('LOOP OUT')) return;
  const s = useTransport.getState();
  const b = t != null && Number.isFinite(t) ? Math.max(0, Math.min(duration(), t)) : now();
  let a = s.loopA;
  if (a != null && a >= b) a = null;
  log('info', 'transport', `loop out @ ${fmt(b)}`);
  useTransport.setState({ loopA: a, loopB: b, loopOn: a != null ? true : s.loopOn });
}

export function toggleLoop(): void {
  if (transportRefused('LOOP') || transportGuarded('LOOP')) return;
  useTransport.setState((s) => ({ loopOn: !s.loopOn }));
}

/** Loop a span directly (a lyric line, a word, a section): both points, loop on. */
export function setLoopRange(a: number, b: number): void {
  if (transportRefused('LOOP') || transportGuarded('LOOP')) return;
  const lo = Math.max(0, Math.min(a, b));
  const hi = Math.min(duration(), Math.max(a, b));
  if (hi - lo < 0.05) return;
  log('info', 'transport', `loop ${fmt(lo)} – ${fmt(hi)}`);
  useTransport.setState({ loopA: lo, loopB: hi, loopOn: true });
}

/** Loop wrap check, run every frame by the tick loop. */
export function applyLoop(): void {
  const s = useTransport.getState();
  if (!s.playing || !s.loopOn || s.loopA == null || s.loopB == null || s.loopB <= s.loopA) return;
  // (a STANDBY wraps at the copied loop's B itself: its journal says 'loop' as the LIVE computer's does)
  if (now() < s.loopB) return;
  wrappingAt = s.loopB;
  try { seekNow(s.loopA); } finally { wrappingAt = null; }
}

/**
 * The song's end belongs to a loop whose OUT is not past it [0.64.0]: an OUT at the end, or closer to it than a frame, is
 * first seen there, and the song stopped instead of looping. True = it wraps, now or in the frame that reaches its OUT.
 */
function loopTakesEnd(): boolean {
  const s = useTransport.getState();
  if (!s.playing || !s.loopOn || s.loopA == null || s.loopB == null || s.loopB <= s.loopA || s.loopB > duration()) return false;
  applyLoop();
  return true;
}

// ---------- scrub (press-drag on any canvas) ----------
interface Scrub { el: Element; toTime: (px: number, rect: DOMRect) => number; was: boolean }
let scrub: Scrub | null = null;

/**
 * Pointer-down on empty canvas space: capture, seek immediately, pause while
 * dragging, resume on release. `toTime` converts an x offset to seconds.
 */
export function scrubStart(e: React.PointerEvent | PointerEvent, toTime: (px: number, rect: DOMRect) => number): void {
  if (transportRefused('SCRUB') || transportGuarded('SCRUB')) return;
  const el = e.currentTarget as Element;
  const r = el.getBoundingClientRect();
  const was = useTransport.getState().playing;
  if (was) pauseNow();
  scrub = { el, toTime, was };
  try { (el as HTMLElement).setPointerCapture(e.pointerId); } catch { /* ignore */ }
  clock.offset = Math.max(0, Math.min(duration(), toTime(e.clientX - r.left, r)));
  useTransport.setState((s) => ({ posRev: s.posRev + 1 }));
  refreshTcHold();
}

let lastHoldScrubMs = 0;

export function scrubMove(e: PointerEvent): void {
  if (!scrub) return;
  // a scrub this computer began before it stood by ends here: the LIVE computer drives the transport now — and one begun
  // on a song before a filler took over (a MIDI pad, DECK SYNC's fallback, the MCP): the filler parked the transport
  if (transportRefused('SCRUB') || transportGuardWhy('SCRUB')) { scrub = null; return; }
  const r = scrub.el.getBoundingClientRect();
  clock.offset = Math.max(0, Math.min(duration(), scrub.toTime(e.clientX - r.left, r)));
  // the held LTC frame follows the scrub (a few times a second is plenty for a follower)
  if (tcHold && performance.now() - lastHoldScrubMs > 80) { lastHoldScrubMs = performance.now(); refreshTcHold(); }
}

export function scrubEnd(): void {
  if (!scrub) return;
  // (as scrubMove: the release neither plays the song under a filler nor sends the apps a seek)
  if (transportRefused('SCRUB') || transportGuardWhy('SCRUB')) { scrub = null; return; }
  const s = scrub;
  scrub = null;
  writeNumber(LS.pos, clock.offset);
  if (s.was) playNow(); else { useTransport.setState((st) => ({ posRev: st.posRev + 1 })); refreshTcHold(); }
}

export function isScrubbing(): boolean {
  return scrub != null;
}

/** Restore the persisted playhead (clamped to ≤ 59 s like the prototype). */
export function restorePosition(): void {
  clock.offset = Math.min(59, readNumber(LS.pos, 0));
}

export function resetPosition(): void {
  if (transportRefused('RESET')) return;
  resetNow();
}

/**
 * The reset a song activation makes (songs.ts, after its awaits — outside any synchronous mirror scope): never refused.
 * Whether the activation itself may run is activateSong's question (SONG).
 */
export function resetPositionForActivation(at = 0): void {
  // DECK SYNC's song comes in at the deck's playhead, not at 0 [0.59.9]: no frame of its start goes out on TIMECODE OUT
  resetNow(Number.isFinite(at) ? Math.max(0, at) : 0);
}

function resetNow(at = 0): void {
  if (useTransport.getState().playing) pauseNow();
  clock.offset = at;
  useTransport.setState((s) => ({ posRev: s.posRev + 1 }));
  refreshTcHold();
}
