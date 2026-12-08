/**
 * FILLER [0.58.0] — set-list entries that are not songs: looks to punt with, mainly at DJ sets, when a track has no
 * programmed visuals. A filler has no audio. Its look is its own ROUTING routes (pinned to its id, as a song's are),
 * KEYFRAMES lanes that loop a few bars on the live beat, a MOODS setting and a TRANSPORT cue per app
 * (engine/transportOut.ts). It starts by a click (SET LIST, SET TRACKER, PERFORM's FILLERS), a learned MIDI button, the
 * MCP, or DECK SYNC FOLLOW on a track that is not in the set list (FILLER FALLBACK: the DEFAULT filler).
 *
 * While a filler is the active entry StruKture's transport is stopped and holds no audio. Its lanes are drawn and
 * sampled on a silent timing of its bars at its BPM (fillerAnalysis) at the place its own clock has in the loop
 * (fillerLoopSec) — ROUTING, the lane meters and KEYFRAMES' playhead read that instead of the playhead. The clock follows
 * the live beat (engine/fillerSources.ts, engine/fillerClock.ts). A switch is a cut: the next send carries the new look.
 *
 * This module is the runtime (no routing or settings import: routing reads it). The edits are engine/fillerEdits.ts,
 * the activation engine/songs.ts (activateSong on a filler entry).
 */
import { create } from 'zustand';
import { isFillerEntry, useApp, type FillerSpec, type Song } from '@/store/app';
import { log } from '@/log/log';
import { E, onActiveSong, setActiveSong } from './state';
import { onPanic } from './perform';
import { FPS, type Analysis, type CurveKey } from './analysis';
import { now, setTransportGuard, type TransportGuardAction } from './clock';
import { setFillerCueRefusal } from './cues';
import { clampFillerBpm, clockLoopBeat, newFillerClock, stepFillerClock, type FillerClock, type FillerClockSource } from './fillerClock';
import { liveBeatReading } from './fillerSources';
import { setMoodWeight, useMoods } from './moods';
import { isStandbyNow } from './backupGate';

/** the loop lengths a filler offers (bars of 4 beats) */
export const FILLER_BARS = [1, 2, 4, 8, 16] as const;
export const FILLER_DEFAULT_BARS = 4;
export const FILLER_DEFAULT_BPM = 120;
export const FILLER_BEATS_PER_BAR = 4;

/** Who started a filler. Every way but DECK SYNC's own fallback is the operator's: FOLLOW holds for those. */
export type FillerBy = 'ui' | 'midi' | 'mcp' | 'remote' | 'follow' | 'backup';

export const isFiller = isFillerEntry;

/** A filler block as a project, the MCP or an older build gives it: whole bars from the list, a BPM in range. */
export function normalizeFillerSpec(v: unknown): FillerSpec | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const b = Math.round(Number(o.bars));
  const bars = (FILLER_BARS as readonly number[]).includes(b) ? b : FILLER_DEFAULT_BARS;
  const n = Number(o.bpm);
  const bpm = Number.isFinite(n) && n > 0 ? clampFillerBpm(Math.round(n * 100) / 100) : FILLER_DEFAULT_BPM;
  const spec: FillerSpec = { bars, bpm };
  if (o.isDefault === true) spec.isDefault = true;
  if (o.moods && typeof o.moods === 'object' && !Array.isArray(o.moods)) {
    const moods: Record<string, number> = {};
    for (const [k, w] of Object.entries(o.moods as Record<string, unknown>)) if (k && typeof w === 'number' && Number.isFinite(w)) moods[k] = Math.max(0, Math.min(1, w));
    if (Object.keys(moods).length) spec.moods = moods;
  }
  return spec;
}

/** An entry's filler block, normalised (a song gets the defaults: callers check isFiller first). */
export function fillerSpecOf(s: Pick<Song, 'filler'>): FillerSpec {
  return normalizeFillerSpec(s.filler) ?? { bars: FILLER_DEFAULT_BARS, bpm: FILLER_DEFAULT_BPM };
}

export const fillerLoopBeats = (spec: Pick<FillerSpec, 'bars'>): number => spec.bars * FILLER_BEATS_PER_BAR;
/** the loop's length in seconds on its own timing (its bars at its BPM) */
export const fillerLoopSecOf = (spec: Pick<FillerSpec, 'bars' | 'bpm'>): number => (fillerLoopBeats(spec) * 60) / spec.bpm;

/** The fillers of the set list, in set order (with their set-list index). */
export function fillerEntries(songs: readonly Song[] = useApp.getState().songs): { i: number; song: Song }[] {
  const out: { i: number; song: Song }[] = [];
  songs.forEach((song, i) => { if (song.filler) out.push({ i, song }); });
  return out;
}

/** The DEFAULT filler's set-list index (the one DECK SYNC falls back to), -1 when there is none. */
export function defaultFillerIndex(songs: readonly Song[] = useApp.getState().songs): number {
  const list = fillerEntries(songs);
  const def = list.find((f) => f.song.filler?.isDefault) ?? list[0];
  return def ? def.i : -1;
}

const CURVE_KEYS: CurveKey[] = ['full', 'low', 'bass', 'mid', 'high', 'pitch', 'energy', 'brightness', 'vocal', 'density'];

/**
 * The silent timing a filler's lanes are drawn and sampled on: its bars of 4 beats at its BPM, one section LOOP, a beat
 * line on every beat, a downbeat on every bar, every analysis curve 0. Its own SIGNAL NOTES and lanes use it as a song's
 * use its analysis; the GENERATOR fills its loop (an audio-driven generator has nothing to follow here).
 */
export function fillerAnalysis(spec: Pick<FillerSpec, 'bars' | 'bpm'>): Analysis {
  const beats = fillerLoopBeats(spec);
  const beatDur = 60 / spec.bpm;
  const dur = beats * beatDur;
  const n = Math.max(1, Math.ceil(dur * FPS));
  const zeros = () => new Float32Array(n);
  const C = Object.fromEntries(CURVE_KEYS.map((k) => [k, zeros()])) as Record<CurveKey, Float32Array>;
  const beatTimes = Array.from({ length: beats }, (_, k) => k * beatDur);
  return {
    dur, sr: 48000, C, pitchData: zeros(), wpk: new Float32Array(1600), flux: zeros(), bpm: spec.bpm, beatDur,
    beats: beatTimes, downbeats: beatTimes.filter((_, k) => k % FILLER_BEATS_PER_BAR === 0),
    events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [],
    sections: [{ start: 0, end: dur, e: 0, name: 'LOOP', color: '#6ee7b7' }],
    bassNotes: [], totalBeats: beats,
  };
}

// ---------- the running filler ----------

export interface FillersState {
  /** the filler running now (its id) — null while a song, or nothing, is the active entry */
  running: string | null;
  /** the operator started it (a click, MIDI, the MCP, the remote): DECK SYNC FOLLOW holds for it until the deck's track changes */
  byHand: boolean;
  /** counts the starts by hand: DECK SYNC arms its hold once per start (deckFollow.ts) */
  handStarts: number;
  /** the song that was the active entry before the filler (PERFORM's SONG goes back to it) */
  from: string | null;
  /** the clock as the panels show it, refreshed a few times a second */
  source: FillerClockSource;
  label: string;
  bpm: number;
  /** where in the loop: bar from 0, beat in the bar from 0 */
  bar: number;
  beat: number;
  rev: number;
}

export const useFillers = create<FillersState>(() => ({ running: null, byHand: false, handStarts: 0, from: null, source: 'free', label: 'FREE', bpm: FILLER_DEFAULT_BPM, bar: 0, beat: 0, rev: 0 }));

let clock: FillerClock | null = null;
/** the MOODS faders the filler moved, as they were before it (they go back when it ends) */
let moodsBack: Record<string, number> | null = null;
/** the next filler activation's who and where-from (songs.ts notes it right before the switch) */
let pending: { id: string; by: FillerBy; from: string | null } | null = null;
let viewAt = 0;

/** The filler running now, when the engine holds it too (its id), else null. */
export function runningFillerId(): string | null {
  const id = useFillers.getState().running;
  return id && id === E.songId ? id : null;
}

export function fillerRunning(): boolean {
  return runningFillerId() !== null;
}

export function runningFiller(): Song | null {
  const id = runningFillerId();
  return id ? useApp.getState().songs.find((s) => s.id === id) ?? null : null;
}

/**
 * songs.ts, right before a filler's switch (the set list's active row is still the one before it): who started it and
 * the song it takes over from. A filler after a filler keeps the first's — and so does one started while a filler PANIC
 * stopped is the active entry (the engine holds nothing then; the stopped one kept its song, endFiller): started again,
 * ↩ SONG still goes back to the song that was playing, not to the set list's first.
 */
export function noteFillerStart(id: string, by: FillerBy, fromId: string | null): void {
  const songs = useApp.getState().songs;
  const fromEntry = fromId ? songs.find((s) => s.id === fromId) : undefined;
  const inherit = fromEntry?.filler || (!fromId && activeFillerEntry() !== null);
  const from = inherit ? useFillers.getState().from : fromEntry ? fromEntry.id : null;
  pending = { id, by, from };
}

/** project.ts, when a show closes for another: the closed show's song is nobody's to go back to. */
export function forgetFillerOrigin(): void {
  if (useFillers.getState().from !== null) useFillers.setState({ from: null });
}

/** One frame (tick.ts): the clock follows the live beat; the panels' view of it a few times a second. */
export function fillerTick(nowMs = performance.now()): void {
  const f = runningFiller();
  if (!f || !clock) return;
  const spec = fillerSpecOf(f);
  const before = clock;
  clock = stepFillerClock(clock, liveBeatReading(spec.bpm, nowMs), nowMs, fillerLoopBeats(spec));
  if (before.started && before.label !== clock.label) log('info', 'filler', `"${f.name}" · follows ${clockText(clock)}`);
  if (nowMs - viewAt >= 150 || before.label !== clock.label) { viewAt = nowMs; publishView(spec, nowMs); }
}

const clockText = (c: Pick<FillerClock, 'label' | 'bpm' | 'source'>): string => (c.source === 'free' ? `its own ${c.bpm.toFixed(1)} BPM (no live beat)` : `${c.label} · ${c.bpm.toFixed(1)} BPM`);

function publishView(spec: FillerSpec, nowMs: number): void {
  if (!clock) return;
  const lb = clockLoopBeat(clock, nowMs, fillerLoopBeats(spec));
  const bar = Math.floor(lb / FILLER_BEATS_PER_BAR);
  const beat = Math.floor(lb % FILLER_BEATS_PER_BAR);
  const bpm = Math.round(clock.bpm * 10) / 10;
  const s = useFillers.getState();
  if (s.source !== clock.source || s.label !== clock.label || s.bpm !== bpm || s.bar !== bar || s.beat !== beat) useFillers.setState({ source: clock.source, label: clock.label, bpm, bar, beat });
}

/** Where the running filler's loop is, in seconds on its own timing (0 with none running) — what its lanes are sampled at. */
export function fillerLoopSec(nowMs = performance.now()): number {
  const f = runningFiller();
  if (!f || !clock) return 0;
  const spec = fillerSpecOf(f);
  return (clockLoopBeat(clock, nowMs, fillerLoopBeats(spec)) * 60) / spec.bpm;
}

/** The time the active entry is sampled at: the running filler's place in its loop, else the playhead. */
export function engineNow(): number {
  return fillerRunning() ? fillerLoopSec() : now();
}

/** The running filler's live tempo (the clock's), null with none running — what the TRANSPORT apps' tempo carries then. */
export function fillerTempo(): number | null {
  return fillerRunning() && clock ? Math.round(clock.bpm * 100) / 100 : null;
}

function beginFiller(entry: Song, by: FillerBy, from: string | null): void {
  const spec = fillerSpecOf(entry);
  const nowMs = performance.now();
  // the first step places the loop where the live beat is: it starts on the beat (and on the deck's or Link's bar)
  clock = stepFillerClock(newFillerClock(nowMs, spec.bpm), liveBeatReading(spec.bpm, nowMs), nowMs, fillerLoopBeats(spec));
  moodsBack = null;
  let moved = 0;
  // a STANDBY's faders are the LIVE computer's (BACKUP copies them): it moves none itself
  if (spec.moods && !isStandbyNow()) {
    const back: Record<string, number> = {};
    for (const [id, w] of Object.entries(spec.moods)) {
      const m = useMoods.getState().moods.find((x) => x.id === id);
      if (!m) continue;
      back[id] = m.weight;
      if (Math.abs(m.weight - w) > 1e-9) { setMoodWeight(id, w); moved++; }
    }
    if (Object.keys(back).length) moodsBack = back;
  }
  viewAt = nowMs;
  useFillers.setState((s) => ({ running: entry.id, byHand: by !== 'follow', handStarts: s.handStarts + (by !== 'follow' ? 1 : 0), from, source: clock!.source, label: clock!.label, bpm: Math.round(clock!.bpm * 10) / 10, bar: 0, beat: 0, rev: s.rev + 1 }));
  const who = by === 'follow' ? ' — DECK SYNC fell back to it (a track not in the set list)' : by === 'midi' ? ' (MIDI)' : by === 'mcp' ? ' (mcp)' : by === 'remote' ? ' (web remote)' : by === 'backup' ? ' (the LIVE computer\'s)' : '';
  log('info', 'filler', `"${entry.name}" running${who} · ${spec.bars} bar${spec.bars === 1 ? '' : 's'} looping on ${clockText(clock)}${moved ? ` · ${moved} MOODS fader${moved === 1 ? '' : 's'} moved` : ''}`);
}

function endFiller(id: string, nextId: string | null): void {
  const songs = useApp.getState().songs;
  const name = songs.find((s) => s.id === id)?.name ?? 'the filler';
  const next = nextId ? songs.find((s) => s.id === nextId) : undefined;
  let back = 0;
  if (moodsBack && !isStandbyNow()) {
    for (const [mid, w] of Object.entries(moodsBack)) {
      const m = useMoods.getState().moods.find((x) => x.id === mid);
      if (!m) continue;
      if (Math.abs(m.weight - w) > 1e-9) { setMoodWeight(mid, w); back++; }
    }
  }
  moodsBack = null;
  clock = null;
  // the song it came from goes on with a filler after it, and with nothing after it (PANIC, a removal that just ends it):
  // its row stays the active one, and the filler started again goes back there (noteFillerStart); a song ends it
  useFillers.setState((s) => ({ running: null, byHand: false, from: !next || next.filler ? s.from : null, rev: s.rev + 1 }));
  log('info', 'filler', `"${name}" ended${next ? ` — ${next.filler ? 'filler' : 'song'} "${next.name}"` : ''}${back ? ` · ${back} MOODS fader${back === 1 ? '' : 's'} back where ${back === 1 ? 'it was' : 'they were'}` : ''}`);
}

// the engine's active entry is the one place a filler begins and ends: a click, MIDI, FOLLOW, the MCP, BACKUP's copy
onActiveSong((id) => {
  const run = useFillers.getState().running;
  if (run && run !== id) endFiller(run, id);
  const p = pending && pending.id === id ? pending : null;
  pending = null;
  if (!id || run === id) return;
  const entry = useApp.getState().songs.find((s) => s.id === id);
  if (entry?.filler) beginFiller(entry, p?.by ?? 'ui', p?.from ?? null);
});

/**
 * The active entry is a filler: one runs, or the set list's active row is a filler with nothing running — PANIC stopped
 * it (the engine holds no entry then, and the row stays highlighted), or a show opened with only fillers in it. Returns
 * that entry and whether it runs; null while a song (or nothing) is the active entry.
 */
export function activeFillerEntry(): { song: Song; running: boolean } | null {
  const run = runningFiller();
  if (run) return { song: run, running: true };
  if (E.songId !== null) return null;
  const app = useApp.getState();
  const row = app.songs[app.activeSong];
  return row?.filler ? { song: row, running: false } : null;
}

export function fillerIsActiveEntry(): boolean {
  return activeFillerEntry() !== null;
}

/** PLAY while a filler runs: there is no song to play (the filler runs on the live beat by itself) */
export const FILLER_PLAY_REFUSED = 'a FILLER is running on the live beat — it has no song to play; pick a song in the SET LIST to play it';
/** PLAY on a filler PANIC stopped (the set list's active row): a click on it starts it again */
export const fillerStoppedPlayRefused = (name: string): string => `"${name}" is a FILLER — it has no song to play: click it to start it again, or pick a song in the SET LIST`;
/** the operator's seeks and scrubs: the filler's place in its loop is its own clock's, not a playhead */
export const FILLER_SEEK_REFUSED = 'a FILLER plays on the live beat and has no playhead to move';
/** I, O, L, ↻ LOOP and the lyric, section and MCP loops: a filler's loop is its LOOP bars */
export const FILLER_LOOP_REFUSED = 'a FILLER loops its own LOOP bars (its ⋯); loop points belong to songs';
/** M: a cue at the playhead goes in a song (CUE CALLER calls the songs' cues) */
export const FILLER_CUE_REFUSED = 'a FILLER has no cues; CUE CALLER calls the songs\' cues';
// cues.ts asks through this (+ MARK, GENERATE, TIMELINE's double-click, a REAPER file): it cannot import this module
setFillerCueRefusal(() => (fillerIsActiveEntry() ? FILLER_CUE_REFUSED : null));
/** BPM / BEAT GRID (the transport bar's, the MCP's grid tools): a filler's tempo is its BPM and the live beat */
export const fillerHasNoGrid = (name: string): string => `"${name}" is a FILLER — it has no beat grid: its tempo is the BPM in its ⋯ and the live beat it follows`;

/** Why the transport keeps `action` off while a filler is the active entry, null while a song (or nothing) is. */
export function fillerTransportRefusal(action: TransportGuardAction): string | null {
  const f = activeFillerEntry();
  if (!f) return null;
  if (action === 'PLAY') return f.running ? FILLER_PLAY_REFUSED : fillerStoppedPlayRefused(f.song.name);
  return action === 'SEEK' || action === 'SCRUB' ? FILLER_SEEK_REFUSED : FILLER_LOOP_REFUSED;
}

// the transport's guard (clock.ts): PLAY, the operator's seeks and scrubs, and the loop points
setTransportGuard(fillerTransportRefusal);

/**
 * End the running filler with nothing in its place (PANIC, a removal with no song to go back to): the engine holds no
 * entry, its MOODS faders go back and its stop cue goes out (transportOut.ts); the set list keeps its row highlighted.
 */
export function stopFiller(why: string): boolean {
  const id = useFillers.getState().running;
  if (!id || id !== E.songId) return false;
  const name = useApp.getState().songs.find((s) => s.id === id)?.name;
  log('warn', 'filler', `${name ? `"${name}"` : 'the filler'} stopped — ${why}`);
  setActiveSong(null);
  useApp.getState().bumpAnalysis();
  return true;
}

// PANIC stops the transport: a filler is the show's transport while it runs — it stops too, before the zeros go out
onPanic(() => { stopFiller('PANIC'); });

/** Tests: the runtime starts over. */
export function resetFillersForTest(): void {
  clock = null;
  moodsBack = null;
  pending = null;
  viewAt = 0;
  useFillers.setState({ running: null, byHand: false, handStarts: 0, from: null, source: 'free', label: 'FREE', bpm: FILLER_DEFAULT_BPM, bar: 0, beat: 0, rev: 0 });
}

/** Tests: the clock as it stands. */
export function fillerClockForTest(): FillerClock | null { return clock; }
