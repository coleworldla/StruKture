/**
 * CUE CALLER [0.45.0] — the active song's cues called as a stage manager calls them: each cue goes to STANDBY a number of
 * bars before it on the song's grid (Settings › CUE CALLER lead, 4 bars unless set; the project's), counts down in bars
 * and beats, and is called GO when the playhead reaches it while the song plays. A seek past a cue never calls it; a cue
 * the operator SKIPs is not called. Each GO is a LOG line under `cues`.
 *
 * `callRows` is the whole picture for one instant, pure; the ticker (startCueCaller) only finds the GOs — a cue the
 * playhead crossed while playing — and keeps SKIP, both for the active song until it changes.
 */
import { create } from 'zustand';
import { E, onActiveSong } from './state';
import { now, playRun, runsOn, useTransport } from './clock';
import { secondsToBeat } from './tempoMap';
import { deptName, cueTint } from './cues';
import { fmt } from '@/time/smpte';
import { log } from '@/log/log';
import type { Cue } from './state';

export { CUE_LEAD_BARS, CUE_LEAD_BARS_DEFAULT, cueLeadBars } from './cueCallerConfig';
/** how long GO stays on the panel after it was called (wall ms: a pause right after it does not hold it up) */
export const GO_HOLD_MS = 2500;
/** a run that starts this far before the last position played went back (a loop wrap, a seek back): its cues are called again */
const BACK_SEC = 0.05;
const BEATS_PER_BAR = 4;
/** what the beat count needs of a song: its beat length and tempo map */
type Timing = Parameters<typeof secondsToBeat>[0];

export type CallState = 'go' | 'standby' | 'next' | 'later' | 'done' | 'skipped';

export interface CallRow {
  id: string;
  num: number;
  t: number;
  name: string;
  dept: string;
  /** "LIGHTING 4" — the department and the cue's number, as it is called */
  call: string;
  color: string;
  state: CallState;
  /** beats from the playhead to the cue (negative once passed); null without a grid */
  beatsTo: number | null;
  secTo: number;
}

export interface CallInput {
  cues: readonly Pick<Cue, 'id' | 't' | 'name' | 'dept' | 'color'>[];
  /** the song's timing (beat grid, tempo map), null when it is not analysed */
  A: Timing | null;
  pos: number;
  leadBars: number;
  /** departments shown ('' or empty = all) */
  depts?: readonly string[];
  skipped?: ReadonlySet<string>;
  /** cue id → when it was called GO (wall ms) */
  called?: ReadonlyMap<string, number>;
  /** wall ms now (Date.now()) */
  nowMs?: number;
}

/** 4 beats a bar; without a grid, 120 BPM (a lead of 4 bars = 8 s) */
function beatsBetween(A: Timing | null, from: number, to: number): number | null {
  if (!A) return null;
  return secondsToBeat(A, to) - secondsToBeat(A, from);
}

/** Every cue of the song as the caller sees it now, in time order, the shown departments only. */
export function callRows(inp: CallInput): CallRow[] {
  const sorted = [...inp.cues].sort((a, b) => a.t - b.t);
  const leadBeats = inp.leadBars * BEATS_PER_BAR;
  const shown = inp.depts && inp.depts.length ? new Set(inp.depts) : null;
  const rows: CallRow[] = [];
  let nextGiven = false;
  sorted.forEach((c, i) => {
    if (shown && !shown.has(c.dept)) return;
    const secTo = c.t - inp.pos;
    const beatsTo = beatsBetween(inp.A, inp.pos, c.t);
    const ahead = beatsTo ?? secTo * 2;   // no grid: 120 BPM
    const calledAt = inp.called?.get(c.id);
    let state: CallState;
    if (inp.skipped?.has(c.id)) state = 'skipped';
    else if (calledAt !== undefined && inp.pos >= c.t - 1e-6 && (inp.nowMs ?? Date.now()) - calledAt < GO_HOLD_MS) state = 'go';
    // a cue the playhead stands on is still to come: PLAY from there calls it
    else if (secTo < -1e-6) state = 'done';
    else if (ahead <= leadBeats) state = 'standby';
    else if (!nextGiven) { state = 'next'; nextGiven = true; }
    else state = 'later';
    rows.push({ id: c.id, num: i + 1, t: c.t, name: c.name, dept: c.dept, call: `${deptName(c.dept)} ${i + 1}`, color: cueTint(c), state, beatsTo, secTo });
  });
  return rows;
}

/** "2 BARS 3 BEATS", "3 BEATS", "1 BEAT" — the countdown as a caller says it; without a grid the seconds */
export function countdownText(row: Pick<CallRow, 'beatsTo' | 'secTo'>): string {
  if (row.secTo <= 1e-6) return 'NOW';
  if (row.beatsTo === null) return `${Math.max(0, row.secTo).toFixed(1)} s`;
  const beats = Math.max(0, Math.ceil(row.beatsTo - 1e-6));
  const bars = Math.floor(beats / BEATS_PER_BAR);
  const rest = beats % BEATS_PER_BAR;
  const b = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 'S'}`;
  if (!bars) return b(rest, 'BEAT');
  return rest ? `${b(bars, 'BAR')} ${b(rest, 'BEAT')}` : b(bars, 'BAR');
}

/**
 * The cues the playhead ran into between two ticks: from < t ≤ to within one run; from a run's start (inclusive — PLAY on a
 * cue, a seek onto one, a loop wrap to one) when the run began since. Never the cues a seek jumped over.
 */
export function crossed(cues: readonly Pick<Cue, 'id' | 't'>[], from: number, to: number, fromInclusive = false): string[] {
  if (to < from) return [];
  return cues.filter((c) => (fromInclusive ? c.t >= from : c.t > from) && c.t <= to).sort((a, b) => a.t - b.t).map((c) => c.id);
}

// ---------- the ticker ----------

interface CallerState {
  skipped: ReadonlySet<string>;
  called: ReadonlyMap<string, number>;
  /** the song the skips and calls belong to */
  songId: string | null;
  rev: number;
}

export const useCueCaller = create<CallerState>(() => ({ skipped: new Set(), called: new Map(), songId: null, rev: 0 }));

function forSong(): void {
  if (useCueCaller.getState().songId !== E.songId) useCueCaller.setState((s) => ({ skipped: new Set(), called: new Map(), songId: E.songId, rev: s.rev + 1 }));
}

/** SKIP / UNSKIP a cue of the active song: a skipped cue is never called GO. */
export function toggleSkip(id: string): void {
  forSong();
  const c = E.cues.find((x) => x.id === id);
  const skipped = new Set(useCueCaller.getState().skipped);
  const on = !skipped.has(id);
  if (on) skipped.add(id); else skipped.delete(id);
  useCueCaller.setState((s) => ({ skipped, rev: s.rev + 1 }));
  if (c) log('info', 'cues', `CUE CALLER — ${on ? 'SKIP' : 'UNSKIP'} ${deptName(c.dept)} ${cueNumber(c.id)}${c.name ? ` · ${c.name}` : ''}`);
}

function cueNumber(id: string): number {
  return [...E.cues].sort((a, b) => a.t - b.t).findIndex((c) => c.id === id) + 1;
}

/**
 * CUE OUT [0.59.0]: told of every GO — the cue and its number in the song — as it is called. A hook, set by cueOut.ts at
 * app start: this module imports nothing that sends.
 */
let goHook: ((c: Cue, n: number) => void) | null = null;
export function setCueGoHook(fn: ((c: Cue, n: number) => void) | null): void { goHook = fn; }

/** a tick has run since the app or the song started */
let ticked = false;
/** the last position played and called up to, and its run — a paused tick (a scrub, a cue clicked) never moves it [0.64.0] */
let played: { pos: number; run: number } | null = null;
let lastSong: string | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

/**
 * One tick: the GOs since the last one, each a LOG line. Within a run the playhead ran from the last tick's position,
 * however far (a hidden window ticks once a second); a new run (a play, a seek, a loop wrap) ran from where it began, and
 * one that goes on from the run before it (a follower's correction, TEMPO) from the last position too. The run before
 * ends in full first [0.64.0]: up to the song's end, or up to a loop's OUT — a cue ON the OUT is what comes after the
 * loop, and is not called. A cue already called is not called again until a run starts back before it (a loop, a seek
 * back) — a nudge back (timecode or DECK SYNC chasing) calls nothing twice. Exported for the tests.
 */
export function cueCallerTick(pos = now(), playing = useTransport.getState().playing, run = playRun(), nowMs = Date.now()): void {
  forSong();
  if (lastSong !== E.songId) { lastSong = E.songId; ticked = false; played = null; }
  const first = !ticked, prev = played;
  ticked = true;
  const end = prev && run.ended?.id === prev.run && (run.ended.why === 'end' || run.ended.why === 'loop') ? run.ended : null;
  if (!playing && !end) return;
  played = playing ? { pos, run: run.id } : { pos: end!.at, run: prev!.run };
  // the first tick of the caller or of a song: only a run that has just begun is ours (a cue at 0:00 as the song starts),
  // never everything since some earlier play
  if (playing && first && pos - run.start > 0.5) return;
  const st = useCueCaller.getState();
  const called = new Map(st.called);
  let news = false;
  const call = (from: number, to: number, fromInclusive = false) => {
    for (const id of crossed(E.cues, from, to, fromInclusive)) {
      const c = called.has(id) || st.skipped.has(id) ? undefined : E.cues.find((x) => x.id === id);
      if (!c) continue;
      called.set(id, nowMs);
      news = true;
      const n = cueNumber(id);
      log('info', 'cues', `CUE CALLER — GO ${deptName(c.dept)} ${n}${c.name ? ` · ${c.name}` : ''} @ ${fmt(c.t)}`);
      try { goHook?.(c, n); } catch (err) { console.error(err); }
    }
  };
  if (prev && end) call(prev.pos, end.why === 'loop' ? end.at - 1e-6 : end.at);
  if (playing && prev && (prev.run === run.id || runsOn(run, prev.run))) call(prev.pos, pos);
  else if (playing) {
    // went back (a loop wrap, a seek back — while paused too): the cues from there on are called again
    if (prev && run.start < prev.pos - BACK_SEC) for (const c of E.cues) if (c.t >= run.start - 1e-6 && called.delete(c.id)) news = true;
    call(run.start, pos, true);
  }
  if (news) useCueCaller.setState((s2) => ({ called, rev: s2.rev + 1 }));
}

/** App start: 20 ticks a second. A cue is called within 50 ms of the playhead reaching it. */
export function startCueCaller(): () => void {
  if (!timer) timer = setInterval(() => cueCallerTick(), 50);
  const off = onActiveSong(() => { ticked = false; played = null; });
  return () => { if (timer) clearInterval(timer); timer = null; off(); };
}

export function resetCueCallerForTest(): void {
  ticked = false; played = null; lastSong = null;
  if (timer) clearInterval(timer);
  timer = null;
  useCueCaller.setState({ skipped: new Set(), called: new Map(), songId: null, rev: 0 });
}
