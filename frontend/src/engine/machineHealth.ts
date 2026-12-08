/**
 * This computer's readings for SHOW CHECK and the TIMECODE OUT dots [0.40.0] — the host round trips (how long
 * StruKture's engine takes to answer the polls), the page's own pauses (the gaps between two frames), the sends a
 * destination with its own RATE skipped meanwhile, incoming OSC the host dropped, the capture's gaps, LTC out's and the
 * capture's callback load, and the audio ESSENTIA LISTEN dropped. Value-imports only `@/log/log` and type-only
 * otherwise; no store, no setState; O(1) per sample (a reader walks its rings when SHOW CHECK or a dot asks).
 *
 * The round-trip ring: 2048 samples (t0 / t1 in performance.now ms, stamped around the invoke) and their call; 64
 * excluded intervals — the page's or SHOW CHECK's own doing (a file pass, a song loading). A sample whose [t0, t1]
 * overlaps one, a frame gap of 100 ms or more (the page's own pause held the answer up — the gaps of the whole minute
 * are kept) or a busy interval (a song loading, a SHOW CHECK run) is left out when the ring is read, never when it is
 * written: an interval recorded after the fact still masks the samples it covered. While the page draws slower than 10
 * frames a second every answer is masked so: the engine is not measured then, and the time it drew so slowly is a
 * reading of its own (slowMs).
 *
 * A pause is any gap of 250 ms or more, however long — a page frozen for a minute and a computer asleep with the window
 * open look the same from here, and the show sent nothing meanwhile either way. It is tagged when it happens — a click,
 * a key, a wheel step or a drag's move just before it or as it began, a song loading — and a SHOW CHECK run recorded after the fact tags
 * the pauses it overlapped as it is recorded: a tag never depends on how many clicks, keys or runs came since.
 *
 * Nothing is measured while the window is minimised: frames, round trips and skipped sends then are not the show's,
 * and the counters that grew meanwhile (the capture's, LTC out's, ESSENTIA's) start again from what they read when it
 * comes back. Every reading covers at most the last minute the window was visible.
 */
import { logRepeat } from '@/log/log';
import type { MachinePause, MachineWindow } from './showChecks/types';

export type BridgeCall = 'timecodeSnapshot' | 'djLinkSnapshot';

/** a timecode answer slower than this cannot steer timecode out's drift correction (= engine/timecode.ts TC_MAX_RTT_MS; not imported: no cycle) */
export const TC_SLOW_RTT_MS = 60;

/** a gap between two frames this long or longer is a pause */
export const PAUSE_MS = 250;
/** a pause this long while the show streams writes a LOG line */
export const LONG_PAUSE_MS = 1000;
/** every reading covers at most this much (the last minute the window was visible) */
export const WINDOW_MS = 60000;
/** a frame gap this long masks the round trips it overlaps (the page, not the host, held the answer up); one under PAUSE_MS is a slow frame */
export const MASK_GAP_MS = 100;
/** a capture stream's first seconds: its counters settle (a device opening reports a gap or two) */
export const CAPTURE_SETTLE_MS = 5000;
/** a capture gap counts only after a snapshot that heard something: one after silence is the stream starting again */
export const GAP_NEEDS_SOUND_DB = -70;
/**
 * An input this long before a pause, or during it, makes the pause the user's edit — unless a pause held it up
 * (noteInput): one made before the last pause ended, or handled PAUSE_MS or more after the last frame, came or waited
 * while the page was already paused — the browser keeps a click or a key made meanwhile until the pause ends — so it is
 * never a pause's cause, that one's or the next's.
 */
export const EDIT_TAG_MS = 300;

const RING = 2048;
const EXCLUDED = 64;
const CALLS: readonly BridgeCall[] = ['timecodeSnapshot', 'djLinkSnapshot'];

const rt0 = new Float64Array(RING);
const rt1 = new Float64Array(RING);
const rcall = new Uint8Array(RING);
let rHead = 0;
let rCount = 0;

const ex0 = new Float64Array(EXCLUDED);
const ex1 = new Float64Array(EXCLUDED);
const exWhy: string[] = new Array<string>(EXCLUDED).fill('');
let exHead = 0;
let exCount = 0;

/** A fixed-size ring: push is O(1), the oldest entry goes once it is full. */
class Ring<T> {
  private readonly a: (T | undefined)[];
  private head = 0;
  private n = 0;
  constructor(private readonly size: number) { this.a = new Array<T | undefined>(size); }
  push(v: T): void {
    this.a[this.head] = v;
    this.head = (this.head + 1) % this.size;
    if (this.n < this.size) this.n++;
  }
  /** newest first */
  each(fn: (v: T) => void): void {
    for (let k = 0; k < this.n; k++) fn(this.a[(this.head - 1 - k + this.size) % this.size]!);
  }
  /** the newest entry that matches */
  find(pred: (v: T) => boolean): T | undefined {
    for (let k = 0; k < this.n; k++) { const v = this.a[(this.head - 1 - k + this.size) % this.size]!; if (pred(v)) return v; }
    return undefined;
  }
  some(pred: (v: T) => boolean): boolean { return this.find(pred) !== undefined; }
  clear(): void { this.a.fill(undefined); this.head = 0; this.n = 0; }
}

/** a song loading, a SHOW CHECK run, a project opening (loadProject [0.43.0]: BACKUP's watch waits on it) */
export type BusyKind = 'load' | 'check' | 'project';
type Cause = MachinePause['cause'];
/** what a pause is put down to when it overlapped more than one: a song loading, then a SHOW CHECK run, then the user's input */
const RANK: Record<Cause, number> = { '': 0, edit: 1, check: 2, load: 3 };
interface Pause { at: number; start: number; ms: number; streaming: boolean; playing: boolean; cause: Cause; label: string }
interface RateSkip { at: number; dest: string; hz: number; skipped: number; ms: number }
interface Count { at: number; n: number }
interface Busy { kind: BusyKind; label: string; start: number; end: number }
interface CaptureEvent { at: number; kind: 'gap' | 'overflow' | 'xrun'; n: number }
interface GateEdgeNote { at: number; late: number; skipped: number; ms: number }
interface CaptureBase { disc: number; over: number; xr: number }

// ---------- state ----------

let hidden = false;
/** perf ms the window last became visible (0 = since the page started) */
let visibleSince = 0;
let listening = false;
/** the last frame (perf ms); null = none since the start or a visibility change */
let lastTickAt: number | null = null;
/** the end of the newest pause, any state (perf ms): an input made before it was held up by it */
let lastPauseEnd = -Infinity;
/** the newest pause your edit caused (perf ms), and when the newest input a pause held up was made */
let lastEditPause: { start: number; end: number } | null = null;
let heldInputMade = -Infinity;
let lastTickStreaming = false;
let lastTickPlaying = false;

/** 60 one-second buckets: how long the show streamed in each (ms), and how much of it went in slow frames (100 to 250 ms) */
const bSec = new Float64Array(60).fill(-1);
const bMs = new Float64Array(60);
const bSlow = new Float64Array(60);

const pauses = new Ring<Pause>(32);
const rateSkips = new Ring<RateSkip>(64);
const oscDrops = new Ring<Count>(64);
/** the user's input (INPUTS): only the ones around a pause as it is recorded are read, so this covers a burst of drag moves or wheel steps */
const inputs = new Ring<number>(64);
const busy = new Ring<Busy>(32);
/** BEAT GATES' edges a stalled frame sent late or jumped [0.42.0] */
const gateEdgeNotes = new Ring<GateEdgeNote>(128);
/** the song loads still going on (markBusy not ended): they tag the pauses in them however many intervals came since they began */
const openBusy = new Set<Busy>();

/**
 * The frame gaps of 100 ms or more, in time order (they never overlap): each is 100 ms or longer, so at most 600 fit in
 * a minute and 1024 hold the whole window even while every frame is slow.
 */
const GAPS = 1024;
const g0 = new Float64Array(GAPS);
const g1 = new Float64Array(GAPS);
let gHead = 0;
let gCount = 0;
/** the physical slot of the k-th oldest gap */
const gapSlot = (k: number) => (gHead - gCount + k + GAPS) % GAPS;

function pushGap(start: number, end: number): void {
  // time went back (a test hook resets the clock): the order the search needs starts again
  if (gCount && start < g1[gapSlot(gCount - 1)]) { gHead = 0; gCount = 0; }
  g0[gHead] = start;
  g1[gHead] = end;
  gHead = (gHead + 1) % GAPS;
  if (gCount < GAPS) gCount++;
}

/** does [t0, t1] overlap a frame gap? Only the first gap ending at or after t0 needs looking at (a binary search): every later one starts after it ends. */
function overlapsGap(t0: number, t1: number): boolean {
  let lo = 0, hi = gCount;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (g1[gapSlot(mid)] < t0) lo = mid + 1; else hi = mid; }
  return lo < gCount && g0[gapSlot(lo)] <= t1;
}

/** no stream seen yet: the first snapshot is a new stream */
const NO_GEN = Number.NaN;
const capture = {
  gen: NO_GEN, startedAt: 0, base: null as CaptureBase | null, lastLevelDb: -Infinity, events: new Ring<CaptureEvent>(64),
  running: false, juce: false, device: '', load: -1, rebase: false,
};
const ltc = { base: null as number | null, events: new Ring<Count>(32), load: -1 };
const ess = { gen: NO_GEN, base: null as number | null, sampleRate: 0, events: new Ring<{ at: number; samples: number }>(32) };

const perfNow = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** the window became visible at visibleSince (false: visible since the page started — nothing came before it) */
let cameBack = false;
/** a round trip or a skipped send that began before the window last became visible straddles the minimised time */
const beforeVisible = (t: number) => cameBack && t <= visibleSince;

// ---------- the round-trip ring (CORE) ----------

/** one host round trip, stamped around the invoke (performance.now ms); not kept while minimised, or across a visibility change */
export function noteBridgeRtt(call: BridgeCall, t0: number, t1: number): void {
  if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 < t0) return;
  if (hidden || beforeVisible(t0)) return;
  rt0[rHead] = t0;
  rt1[rHead] = t1;
  rcall[rHead] = CALLS.indexOf(call);
  rHead = (rHead + 1) % RING;
  if (rCount < RING) rCount++;
}

/** an interval whose round trips are the page's or SHOW CHECK's own doing, not the host's (a file pass, a song loading) */
export function noteExcluded(start: number, end: number, why: string): void {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return;
  ex0[exHead] = start;
  ex1[exHead] = end;
  exWhy[exHead] = why;
  exHead = (exHead + 1) % EXCLUDED;
  if (exCount < EXCLUDED) exCount++;
}

/** a round trip that overlaps an excluded interval, a frame gap of 100 ms or more, or a busy interval */
function masked(t0: number, t1: number): boolean {
  for (let k = 0; k < exCount; k++) if (t0 <= ex1[k] && t1 >= ex0[k]) return true;
  if (overlapsGap(t0, t1)) return true;
  for (const b of openBusy) if (t1 >= b.start) return true;
  return busy.some((b) => t0 <= b.end && t1 >= b.start);
}

export interface BridgeRttStats {
  samples: number;
  /** the newest sample's round trip (ms), 0 without one */
  lastMs: number;
  medianMs: number;
  /** sorted[ceil(0.95·n) − 1] */
  p95Ms: number;
  maxMs: number;
  /** the share of samples slower than TC_SLOW_RTT_MS (0..1) */
  slowShare: number;
}

/** the round trips of the last `windowMs` (by their t1), masked against excluded intervals, the page's own pauses and busy intervals */
export function bridgeRtt(nowMs: number, windowMs = 10000, call?: BridgeCall): BridgeRttStats {
  const from = nowMs - windowMs;
  const want = call === undefined ? -1 : CALLS.indexOf(call);
  const rtts: number[] = [];
  let lastAt = -Infinity;
  let lastMs = 0;
  for (let k = 0; k < rCount; k++) {
    const i = (rHead - 1 - k + RING) % RING;
    const t0 = rt0[i], t1 = rt1[i];
    if (t1 < from || t1 > nowMs) continue;
    if (want >= 0 && rcall[i] !== want) continue;
    if (masked(t0, t1)) continue;
    const ms = t1 - t0;
    rtts.push(ms);
    if (t1 > lastAt) { lastAt = t1; lastMs = ms; }
  }
  const n = rtts.length;
  if (!n) return { samples: 0, lastMs: 0, medianMs: 0, p95Ms: 0, maxMs: 0, slowShare: 0 };
  rtts.sort((a, b) => a - b);
  const median = n % 2 ? rtts[(n - 1) / 2] : (rtts[n / 2 - 1] + rtts[n / 2]) / 2;
  let slow = 0;
  for (const ms of rtts) if (ms > TC_SLOW_RTT_MS) slow++;
  return { samples: n, lastMs, medianMs: median, p95Ms: rtts[Math.ceil(0.95 * n) - 1], maxMs: rtts[n - 1], slowShare: slow / n };
}

// ---------- feeders ----------

/** "1.2 s" · "340 ms" · "5 ms" (= showChecks/machine.ts fmtMs; not imported: this module value-imports only the LOG) */
function fmtMs(ms: number): string {
  if (ms < 10) return `${Math.max(1, Math.round(ms))} ms`;
  if (ms < 1000) return `${Math.round(ms / 10) * 10} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

/** the document listeners are added once per page, whatever the test hook resets */
let docListening = false;
/**
 * The inputs that are the user's edit: a press, a release (a drag or a range committed), a key and its repeats (a held
 * arrow nudging keys), a wheel step (a zoom, a scroll) and a drag's moves (a pointermove with a button held; one without
 * is a hover). A zoom, a drag or a held key redraws what it edits, and on a heavy view that is the pause. They come every
 * frame while they last, so a stall of another cause during a fader ride, a drag or a scroll is put down to the edit
 * too — the accepted cost (it stays a WARNING): the operator's own edits never make NOT READY.
 */
const INPUTS = ['pointerdown', 'pointerup', 'keydown', 'wheel', 'pointermove'] as const;

/** Once: follow the window's visibility and the user's input (capture phase, passive — never in anyone's way). */
function ensureListening(): void {
  if (listening) return;
  listening = true;
  if (docListening || typeof document === 'undefined') return;
  docListening = true;
  try {
    hidden = document.visibilityState === 'hidden';
    document.addEventListener('visibilitychange', () => noteVisibility(document.visibilityState === 'hidden', perfNow()));
    // stamped as it is handled, with when it was made (its own time stamp, on performance.now's clock): a click made while
    // the page is paused is handled once the pause is over, and noteInput leaves it out
    const onInput = (e: Event) => { if (e.type !== 'pointermove' || (e as MouseEvent).buttons) noteInput(perfNow(), e.timeStamp); };
    for (const type of INPUTS) document.addEventListener(type, onInput, { capture: true, passive: true });
  } catch { /* no document events here: frames are still measured */ }
}

/** the newest busy interval of `kind` overlapping [start, at] — a song still loading, or one in the ring — by when it began */
function busyOver(kind: BusyKind, start: number, at: number): Busy | undefined {
  let best: Busy | undefined;
  const pick = (b: Busy) => { if (b.kind === kind && b.start <= at && b.end >= start && (!best || b.start > best.start)) best = b; };
  busy.each(pick);
  openBusy.forEach(pick);
  return best;
}

/**
 * What the pause from `start` (the last frame before it) to `at` overlapped, as it is recorded: a song loading, a SHOW
 * CHECK run, else the user's input from EDIT_TAG_MS before it (the inputs kept were all handled before it was a pause).
 */
function causeOf(start: number, at: number): { cause: Cause; label: string } {
  // a project opening loads its songs: its pauses are a load's
  const b = busyOver('load', start, at) ?? busyOver('project', start, at) ?? busyOver('check', start, at);
  if (b) return { cause: b.kind === 'project' ? 'load' : b.kind, label: b.label };
  return inputs.some((t) => t >= start - EDIT_TAG_MS && t <= at) ? { cause: 'edit', label: 'your edit' } : { cause: '', label: '' };
}

function addStreamed(nowMs: number, ms: number, slow: boolean): void {
  const sec = Math.floor(nowMs / 1000);
  const i = ((sec % 60) + 60) % 60;
  if (bSec[i] !== sec) { bSec[i] = sec; bMs[i] = 0; bSlow[i] = 0; }
  bMs[i] += ms;
  if (slow) bSlow[i] += ms;
}

/**
 * One frame of the tick loop (rAF, or the 50 ms fallback while frames stop): the gap since the last one. `streaming`
 * = ROUTING sends now (routingStreaming); `playing` = StruKture's own transport plays. A gap of 100 to 250 ms while the
 * show streams is a slow frame; one of 250 ms or more, however long, is a pause; one of a second or more while the show
 * streams writes a LOG line.
 */
export function noteFrame(nowMs: number, streaming: boolean, playing: boolean): void {
  ensureListening();
  if (hidden) { lastTickAt = null; return; }
  if (lastTickAt !== null) {
    const from = lastTickAt;
    const gap = nowMs - from;
    if (gap > 0) {
      const both = streaming && lastTickStreaming;
      if (both) addStreamed(nowMs, gap, gap >= MASK_GAP_MS && gap < PAUSE_MS);
      if (gap >= MASK_GAP_MS) pushGap(from, nowMs);
      if (gap >= PAUSE_MS) {
        lastPauseEnd = nowMs;
        // tagged now, from what is known now: the inputs around it, a song loading (a SHOW CHECK run adds its tag once recorded)
        let { cause, label } = causeOf(from, nowMs);
        // a zoom, drag or held key that goes on through its own redraws: every input it sends is held up by the pause before,
        // so the next pause has none of its own. A pause that follows an edit's pause at once, while that input still comes,
        // is the same edit. A freeze nobody caused never starts such a chain: its first pause has no input before it.
        if (!cause && lastEditPause && from - lastEditPause.end < PAUSE_MS && heldInputMade >= lastEditPause.start) { cause = 'edit'; label = 'your edit'; }
        lastEditPause = cause === 'edit' ? { start: from, end: nowMs } : null;
        pauses.push({ at: nowMs, start: from, ms: gap, streaming: both, playing: playing && lastTickPlaying, cause, label });
        if (both && gap >= LONG_PAUSE_MS) {
          logRepeat('warn', 'machine', 'machine:pause', `StruKture paused for ${fmtMs(gap)} while the show was running — OSC, MIDI and DMX routes without their own RATE sent nothing meanwhile${label ? ` (${label})` : ''}`);
        }
      }
    }
  }
  lastTickAt = nowMs;
  lastTickStreaming = streaming;
  lastTickPlaying = playing;
}

/** The window was minimised or came back: no gap spans it, and the counters that grew meanwhile do not count. */
export function noteVisibility(isHidden: boolean, nowMs: number): void {
  hidden = isHidden;
  lastTickAt = null;
  if (!isHidden) {
    visibleSince = nowMs;
    cameBack = true;
    capture.rebase = true;
    ltc.base = null;
    ess.base = null;
  }
}

/**
 * The user's input (INPUTS), as it is handled (`madeMs`: when it was made, the event's own time stamp): a pause right
 * after it is the user's edit. One a pause held up — a pause over between when it was made and now, or one under way
 * now (PAUSE_MS or more since the last frame) — is left out: it came, or waited, while the page was already paused.
 */
export function noteInput(nowMs: number, madeMs = nowMs): void {
  // a stamp that cannot be when it was made (another clock, after now, or a wait no input has): as it is handled
  const made = Number.isFinite(madeMs) && madeMs <= nowMs && nowMs - madeMs < WINDOW_MS ? madeMs : nowMs;
  if (made < lastPauseEnd || (lastTickAt !== null && nowMs - lastTickAt >= PAUSE_MS)) { heldInputMade = Math.max(heldInputMade, made); return; }
  inputs.push(nowMs);
}

/** A heavy job of StruKture's own starts now (a song loading); the returned function ends it. It tags pauses and masks round trips. */
export function markBusy(kind: BusyKind, label: string): () => void {
  const b: Busy = { kind, label, start: perfNow(), end: Infinity };
  busy.push(b);
  openBusy.add(b);
  return () => { openBusy.delete(b); if (b.end === Infinity) b.end = Math.max(b.start, perfNow()); };
}

/** A busy interval recorded after the fact (a SHOW CHECK run, once it is over): it tags the pauses it overlapped now. */
export function noteBusy(kind: BusyKind, label: string, start: number, end: number): void {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return;
  busy.push({ kind, label, start, end });
  const cause: Cause = kind === 'project' ? 'load' : kind;
  pauses.each((p) => { if (p.start <= end && p.at >= start && RANK[cause] > RANK[p.cause]) { p.cause = cause; p.label = label; } });
}

/**
 * What the page is busy with now for BACKUP's push [0.43.0] — a project opening before a song loading (it lasts longer
 * and holds the load), from when it began (perf ms); null when neither runs. A SHOW CHECK run is not the show's: none.
 */
export function busyNow(): { kind: Exclude<BusyKind, 'check'>; sinceMs: number } | null {
  let best: Busy | null = null;
  openBusy.forEach((b) => {
    if (b.kind === 'check') return;
    if (!best || (b.kind === 'project' && best.kind !== 'project') || (b.kind === best.kind && b.start < best.start)) best = b;
  });
  const b = best as Busy | null;
  return b ? { kind: b.kind as Exclude<BusyKind, 'check'>, sinceMs: b.start } : null;
}

/** A destination with its own RATE fell `behindMs` behind its schedule (the page paused, however long): the sends it skipped. */
export function noteRateSkip(dest: string, hz: number, behindMs: number, nowMs: number): void {
  if (hidden || !(behindMs >= 100) || !(hz > 0) || beforeVisible(nowMs - behindMs)) return;
  rateSkips.push({ at: nowMs, dest, hz, skipped: Math.floor((behindMs * hz) / 1000), ms: behindMs });
}

/**
 * BEAT GATES [0.42.0]: gate edges fired in a frame that came STALL_GAP_MS or more after the last (late) and the openings
 * it jumped (skipped), with that frame's gap. Ignored while hidden or with nothing to count; never a LOG line per edge.
 */
export function noteGateEdges(late: number, skipped: number, gapMs: number, nowMs: number): void {
  if (hidden || !(late > 0 || skipped > 0)) return;
  gateEdgeNotes.push({ at: nowMs, late: Math.max(0, late), skipped: Math.max(0, skipped), ms: gapMs });
}

/** incoming OSC messages the host dropped (a batch's `dropped`) */
export function noteOscInDropped(n: number, nowMs: number): void {
  if (typeof n === 'number' && n > 0 && Number.isFinite(n)) oscDrops.push({ at: nowMs, n });
}

/** a counter as the host reports it: −1 when missing or negative (not measured) */
const counter = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : -1);

/** The REALTIME capture's snapshot as it arrives (null = no snapshot): its stream counters and its device's callback load. */
export function noteCapture(snap: {
  active?: boolean; callbackLoad?: number; deviceName?: string; levelDb?: number; analysisStreamGeneration?: number;
  discontinuities?: number; queueOverflowDroppedFrames?: number; xruns?: number;
} | null, nowMs: number): void {
  const c = capture;
  c.running = !!snap?.active;
  c.juce = typeof snap?.callbackLoad === 'number' && snap.callbackLoad >= 0;
  c.load = c.juce ? snap!.callbackLoad! : -1;
  c.device = snap?.deviceName ?? '';
  if (!snap) { c.rebase = true; return; }
  const level = typeof snap.levelDb === 'number' && Number.isFinite(snap.levelDb) ? snap.levelDb : -Infinity;
  const gen = typeof snap.analysisStreamGeneration === 'number' ? snap.analysisStreamGeneration : -1;
  const now: CaptureBase = { disc: counter(snap.discontinuities), over: counter(snap.queueOverflowDroppedFrames), xr: counter(snap.xruns) };
  if (!(gen === c.gen)) { c.gen = gen; c.startedAt = nowMs; c.rebase = true; }
  const base = c.base;
  const lower = !!base && ((now.disc >= 0 && base.disc >= 0 && now.disc < base.disc) || (now.over >= 0 && base.over >= 0 && now.over < base.over) || (now.xr >= 0 && base.xr >= 0 && now.xr < base.xr));
  if (c.rebase || !base || lower) {
    c.base = now; c.rebase = false; c.lastLevelDb = level;
    return;
  }
  if (nowMs - c.startedAt >= CAPTURE_SETTLE_MS) {
    const d = (cur: number, was: number) => (cur >= 0 && was >= 0 ? cur - was : 0);
    const disc = d(now.disc, base.disc), over = d(now.over, base.over), xr = d(now.xr, base.xr);
    if (disc > 0 && c.lastLevelDb > GAP_NEEDS_SOUND_DB) c.events.push({ at: nowMs, kind: 'gap', n: disc });
    if (over > 0) c.events.push({ at: nowMs, kind: 'overflow', n: over });
    if (xr > 0) c.events.push({ at: nowMs, kind: 'xrun', n: xr });
  }
  c.base = now;
  c.lastLevelDb = level;
}

/** LTC OUT's status through StruKture's audio engine (the 2 s poll): its callback load and its xruns while it runs. */
export function noteLtcOut(status: { state?: string; callbackLoad?: number; xruns?: number } | null, nowMs: number): void {
  ltc.load = typeof status?.callbackLoad === 'number' && Number.isFinite(status.callbackLoad) ? status.callbackLoad : -1;
  const xr = status?.xruns;
  if (!status || status.state !== 'running' || typeof xr !== 'number' || !Number.isFinite(xr) || xr < 0) { ltc.base = null; return; }
  if (ltc.base === null || xr < ltc.base) { ltc.base = xr; return; }
  if (xr > ltc.base) ltc.events.push({ at: nowMs, n: xr - ltc.base });
  ltc.base = xr;
}

/** ESSENTIA LISTEN's reply: the audio it dropped (samples), its stream generation and sample rate. */
export function noteEssentia(r: { dropped?: number; generation?: number; sampleRate?: number }, nowMs: number): void {
  if (typeof r.sampleRate === 'number' && r.sampleRate > 0 && Number.isFinite(r.sampleRate)) ess.sampleRate = r.sampleRate;
  const d = counter(r.dropped);
  if (d < 0) { ess.base = null; return; }
  const gen = typeof r.generation === 'number' ? r.generation : -1;
  if (!(gen === ess.gen) || ess.base === null || d < ess.base) { ess.gen = gen; ess.base = d; return; }
  if (d > ess.base) ess.events.push({ at: nowMs, samples: d - ess.base });
  ess.base = d;
}

// ---------- readers ----------

/** This computer's readings over the last minute the window was visible (SHOW CHECK's machine slice). */
export function machineWindow(nowMs: number): MachineWindow {
  const start = Math.max(nowMs - WINDOW_MS, visibleSince);
  const windowMs = hidden ? 0 : Math.max(0, nowMs - start);
  const inWindow = (at: number) => !hidden && at >= start && at <= nowMs;

  let streamedMs = 0, slowMs = 0;
  const s0 = Math.floor(start / 1000), s1 = Math.floor(nowMs / 1000);
  if (!hidden) for (let i = 0; i < 60; i++) if (bSec[i] >= s0 && bSec[i] <= s1) { streamedMs += bMs[i]; slowMs += bSlow[i]; }
  streamedMs = Math.min(windowMs, streamedMs);
  slowMs = Math.min(streamedMs, slowMs);

  const ps: MachinePause[] = [];
  let longestMs = 0;
  pauses.each((p) => {
    if (!p.streaming || !inWindow(p.at)) return;
    ps.push({ at: p.at, ms: p.ms, playing: p.playing, cause: p.cause, label: p.label });
    if (p.ms > longestMs) longestMs = p.ms;
  });

  const byDest = new Map<string, { dest: string; hz: number; skipped: number; longestMs: number }>();
  const skips: RateSkip[] = [];
  rateSkips.each((r) => { if (inWindow(r.at)) skips.push(r); });
  // oldest first: each destination in the order it first skipped, at the rate it skipped at last
  for (const r of skips.reverse()) {
    const g = byDest.get(r.dest) ?? { dest: r.dest, hz: r.hz, skipped: 0, longestMs: 0 };
    g.hz = r.hz;
    g.skipped += r.skipped;
    g.longestMs = Math.max(g.longestMs, r.ms);
    byDest.set(r.dest, g);
  }

  const span = hidden ? 0 : windowMs;
  const all = span > 0 ? bridgeRtt(nowMs, span) : null;
  const tc = span > 0 ? bridgeRtt(nowMs, span, 'timecodeSnapshot') : null;

  let oscInDropped = 0;
  oscDrops.each((d) => { if (inWindow(d.at)) oscInDropped += d.n; });

  let cGaps = 0, cOver = 0, cXr = 0;
  capture.events.each((e) => {
    if (!inWindow(e.at)) return;
    if (e.kind === 'gap') cGaps += e.n; else if (e.kind === 'overflow') cOver += e.n; else cXr += e.n;
  });
  let ltcXr = 0;
  ltc.events.each((e) => { if (inWindow(e.at)) ltcXr += e.n; });
  let essSamples = 0;
  ess.events.each((e) => { if (inWindow(e.at)) essSamples += e.samples; });
  const gateEdges = { late: 0, skipped: 0, longestMs: 0 };
  gateEdgeNotes.each((g) => { if (!inWindow(g.at)) return; gateEdges.late += g.late; gateEdges.skipped += g.skipped; gateEdges.longestMs = Math.max(gateEdges.longestMs, g.ms); });

  return {
    windowMs, streamedMs, slowMs, pauses: ps, longestMs, rateSkips: [...byDest.values()],
    host: { samples: all?.samples ?? 0, medianMs: all?.medianMs ?? 0, p95Ms: all?.p95Ms ?? 0, maxMs: all?.maxMs ?? 0, tcSlowShare: tc?.slowShare ?? 0 },
    oscInDropped,
    capture: {
      running: capture.running, juce: capture.juce, device: capture.device, load: capture.load,
      sinceMs: capture.running && !Number.isNaN(capture.gen) ? Math.max(0, nowMs - capture.startedAt) : 0, gaps: cGaps, overflows: cOver, xruns: cXr,
    },
    ltcOut: { load: ltc.load, xruns: ltcXr },
    essDroppedSec: ess.sampleRate > 0 ? essSamples / ess.sampleRate : 0,
    gateEdges,
  };
}

/** the longest page pause (a frame gap of 100 ms or more, any state) ending in the last `windowMs` — the TIMECODE OUT dots read it */
export function recentPause(nowMs: number, windowMs = 2000): number {
  let longest = 0;
  for (let k = gCount - 1; k >= 0; k--) {
    const i = gapSlot(k);
    if (g1[i] < nowMs - windowMs) break;          // in time order: every older one ended before the window too
    if (g1[i] <= nowMs && g1[i] - g0[i] > longest) longest = g1[i] - g0[i];
  }
  return longest;
}

/**
 * Test hook: every reading cleared, the window visible since `visibleSinceMs`. No document listeners are added unless
 * `listen` (tests drive noteVisibility / noteInput); with it the next frame adds them, once per test file.
 */
export function resetMachineHealthForTest(visibleSinceMs = 0, listen = false): void {
  rHead = 0; rCount = 0;
  exHead = 0; exCount = 0;
  exWhy.fill('');
  hidden = false;
  visibleSince = visibleSinceMs;
  cameBack = visibleSinceMs !== 0;
  listening = !listen;
  lastTickAt = null; lastTickStreaming = false; lastTickPlaying = false; lastPauseEnd = -Infinity;
  lastEditPause = null; heldInputMade = -Infinity;
  bSec.fill(-1); bMs.fill(0); bSlow.fill(0);
  gHead = 0; gCount = 0;
  pauses.clear(); rateSkips.clear(); oscDrops.clear(); inputs.clear(); busy.clear(); openBusy.clear(); gateEdgeNotes.clear();
  Object.assign(capture, { gen: NO_GEN, startedAt: 0, base: null, lastLevelDb: -Infinity, running: false, juce: false, device: '', load: -1, rebase: false });
  capture.events.clear();
  ltc.base = null; ltc.load = -1; ltc.events.clear();
  ess.gen = NO_GEN; ess.base = null; ess.sampleRate = 0; ess.events.clear();
}
