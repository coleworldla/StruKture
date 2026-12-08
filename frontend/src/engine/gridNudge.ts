/**
 * Moving the BPM / BEAT GRID onto the music [0.31.0] — the POPtober TouchDesigner findings, item 2. Measured on the rig:
 * a grid a third of a beat off the kicks (it locked to off-beat hats), one 171 ms (0.43 beat) after them, and live bars
 * a beat late. A grid moves by its Beat-1 references (TempoRange.anchor) and nothing else: lane keys and notes count
 * beats from 0 s and ignore them (secondsToBeat), so they stay where they are in time, while the beats and downbeats
 * (applyTempoMap), PHASE·BEAT / PHASE·BAR, the KEYFRAMES / SIGNAL NOTES bars, BAR RAMPS, DOWNBEAT PULSES, swing and
 * /strukture/time all follow — one undo step, one LOG line (setSongTempoMap). The analysis finds kicks on 30-a-second
 * frames (33 ms), so aligning to a kick reads the kick's attack from the audio itself.
 */
import { E, songDataFor } from './state';
import { bpmAt, gridBarBeatAt, secondsToBeat, type TempoRange } from './tempoMap';
import { fillerGridRefusal, setSongTempoMap } from './tempo';
import { useApp } from '@/store/app';
import type { Analysis } from './analysis';

/** How far one nudge may move the grid, in beats either way. */
export const GRID_OFFSET_MAX = 64;
/** A kick this close to a grid line (in beats) is on the grid. */
export const ON_GRID_BEATS = 0.1;

/** What refineOnset reads: an AudioBuffer, or anything shaped like one. */
export interface AudioLike { sampleRate: number; length: number; numberOfChannels: number; getChannelData(channel: number): Float32Array }

/**
 * The grid as a map whose every range has a Beat-1 reference — what a nudge moves. A song without a BPM / BEAT GRID gets
 * one range at its detected tempo with its first DOWNBEAT as Beat 1 (PHASE·BAR's own origin, gridBarBeatAt); a range
 * without a reference counts beats on from 0 s, and gets the one that keeps its bars where they are.
 */
export function anchoredMap(A: Analysis): TempoRange[] {
  if (!A.tempoMap?.length) return [{ start: 0, bpm: 60 / A.beatDur, anchor: A.downbeats[0] ?? A.beats[0] ?? 0 }];
  return A.tempoMap.map((r) => {
    if (r.anchor !== undefined) return { ...r };
    const phase = ((secondsToBeat(A, r.start) % 4) + 4) % 4;
    return { start: r.start, bpm: r.bpm, anchor: r.start - phase * 60 / r.bpm };
  });
}

/** The grid moved by `offsetBeats` beats (later; negative = earlier): every Beat-1 reference by that many beats of its range. */
export function shiftedMap(A: Analysis, offsetBeats: number): TempoRange[] {
  return anchoredMap(A).map((r) => ({ ...r, anchor: r.anchor! + offsetBeats * 60 / r.bpm }));
}

/**
 * How far the grid sits from the analysis' own detection, in beats (-2 … 2]: 0 on a song nobody moved, +0.43 after a
 * nudge of +0.43, +1 after one that moved the bars a beat. Read off the first range against the first downbeat the
 * analysis found; null when there is nothing to compare with.
 */
export function gridOffsetBeats(A: Analysis): number | null {
  const detected = A.baseGrid?.downbeats[0] ?? (A.tempoMap?.length ? undefined : A.downbeats[0]);
  if (detected === undefined) return null;
  const r = anchoredMap(A)[0];
  const off = (r.anchor! - detected) * r.bpm / 60;
  const wrapped = off - 4 * Math.round(off / 4);
  const v = wrapped <= -2 ? wrapped + 4 : wrapped;
  return Math.abs(v) < 1e-9 ? 0 : v;
}

/** The kicks the analysis found (seconds), in order. */
export function kickTimes(A: Pick<Analysis, 'events'>): number[] {
  return (A.events?.KICK ?? []).map((e) => (e && typeof e === 'object' ? e.t : NaN)).filter((t) => Number.isFinite(t)).sort((a, b) => a - b);
}

/** The kick nearest `t` within `window` seconds, or null. */
export function nearestKick(A: Pick<Analysis, 'events'>, t: number, window: number): number | null {
  let best: number | null = null;
  for (const k of kickTimes(A)) if (Math.abs(k - t) <= window && (best === null || Math.abs(k - t) < Math.abs(best - t))) best = k;
  return best;
}

/**
 * A kick's attack read from the audio, to about a millisecond: the low band (two one-pole low-passes at 150 Hz) around
 * the frame the analysis found, its envelope (peak hold, 10 ms release), and the moment that envelope first crosses half
 * way from the quiet before the kick to its peak — less the filter's own delay. null when nothing rises there.
 */
export function refineOnset(buffer: AudioLike, coarse: number): number | null {
  const sr = buffer.sampleRate;
  const a = Math.max(0, Math.floor((coarse - 0.1) * sr)), b = Math.min(buffer.length, Math.ceil((coarse + 0.07) * sr));
  if (b - a < sr * 0.03 || !buffer.numberOfChannels) return null;
  const chans = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
  const fc = 150, k = 1 - Math.exp(-2 * Math.PI * fc / sr), rel = Math.exp(-1 / (sr * 0.01));
  const env = new Float32Array(b - a);
  let y1 = 0, y2 = 0, e = 0;
  for (let i = 0; i < env.length; i++) {
    let x = 0;
    for (const ch of chans) x += ch[a + i];
    x /= chans.length;
    y1 += k * (x - y1); y2 += k * (y1 - y2);
    const v = Math.abs(y2);
    e = v > e ? v : e * rel;
    env[i] = e;
  }
  // the peak a frame either side of where the analysis put the kick
  const p0 = Math.max(0, Math.floor((coarse - 0.04 - a / sr) * sr)), p1 = Math.min(env.length, Math.ceil((coarse + 0.06 - a / sr) * sr));
  let p = p0;
  for (let i = p0; i < p1; i++) if (env[i] > env[p]) p = i;
  let base = env[p];
  for (let i = Math.max(0, p - Math.round(sr * 0.05)); i < p; i++) if (env[i] < base) base = env[i];
  if (!(env[p] > 1e-4) || env[p] < base * 2) return null;
  const half = base + 0.5 * (env[p] - base);
  let o = p;
  while (o > 0 && env[o - 1] >= half) o--;
  const filterDelay = 2 / (2 * Math.PI * fc);
  return (a + o) / sr - filterDelay;
}

export interface GridChange { offsetBeats: number; shiftMs: number; gridOffsetBeats: number | null; createdGrid: boolean; tempoMap: TempoRange[] }

const signed = (v: number, digits: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(digits)}`;
function activeSongName(): string {
  const app = useApp.getState();
  return app.songs.find((s) => s.id === E.songId)?.name ?? 'the song';
}

/** Move the active song's grid by `offsetBeats` beats (later; negative = earlier): one undo step, one LOG line. */
export function setGridOffset(offsetBeats: number, opts: { log?: string; by?: string } = {}): GridChange {
  const filler = fillerGridRefusal();   // FILLER [0.58.0]: a filler has no grid (WAVEFORM's run() makes it the LOG line)
  if (filler) throw new Error(filler);
  const A = E.A;
  if (!A || !E.songId) throw new Error('activate an analysed song first');
  if (typeof offsetBeats !== 'number' || !Number.isFinite(offsetBeats) || Math.abs(offsetBeats) > GRID_OFFSET_MAX) throw new Error(`offsetBeats must be a number of beats within ±${GRID_OFFSET_MAX}`);
  if (Math.abs(offsetBeats) < 1e-9) throw new Error('offsetBeats is 0 — the grid stays where it is');
  const created = !A.tempoMap?.length;
  const map = shiftedMap(A, offsetBeats);
  const shiftMs = offsetBeats * 60 / map[0].bpm * 1000;
  const tail = `beats, downbeats, PHASE·BEAT / BAR, the KEYFRAMES bars and the GENERATOR follow; keys and notes stay where they are${created ? ' · the song now has a BPM / BEAT GRID' : ''}${opts.by ? ` (${opts.by})` : ''}`;
  setSongTempoMap(map, { label: `grid ${signed(offsetBeats, 2)} beat`, keepView: true, log: `${opts.log ?? `grid moved ${signed(offsetBeats, 3)} beat (${signed(shiftMs, 1)} ms)`} · ${activeSongName()} — ${tail}` });
  return { offsetBeats, shiftMs, gridOffsetBeats: gridOffsetBeats(A), createdGrid: created, tempoMap: map.map((r) => ({ ...r })) };
}

export interface GridAlign extends Partial<GridChange> { kickSec: number; coarseSec: number; fromAudio: boolean; bar: boolean; changed: boolean }

/**
 * Align the grid to the kick nearest `t` (within half a beat): the grid line nearest it moves onto the kick's attack; with
 * `bar` the kick becomes beat 1 of a bar (the bars move by up to two beats). The attack comes from the audio when the song
 * is decoded, else from the analysis' frame (to 33 ms).
 */
export function alignGridToKick(t: number, opts: { bar?: boolean; by?: string } = {}): GridAlign {
  const filler = fillerGridRefusal();   // FILLER [0.58.0]: before the kick search, whose miss would say something else
  if (filler) throw new Error(filler);
  const A = E.A;
  if (!A || !E.songId) throw new Error('activate an analysed song first');
  if (typeof t !== 'number' || !Number.isFinite(t) || t < 0 || t > A.dur) throw new Error('t must be a time in the song, in seconds');
  const beat = 60 / bpmAt(A, t);
  const coarse = nearestKick(A, t, beat / 2);
  if (coarse === null) throw new Error(`no kick within half a beat of ${t.toFixed(3)} s — pick a time on a kick, or move the grid by a number of beats`);
  const buffer = songDataFor(E.songId).buffer;
  const refined = buffer ? refineOnset(buffer, coarse) : null;
  const at = refined ?? coarse;
  const g = gridBarBeatAt(A, at);
  const off = opts.bar ? g - 4 * Math.round(g / 4) : g - Math.round(g);
  const base = { kickSec: at, coarseSec: coarse, fromAudio: refined !== null, bar: !!opts.bar };
  if (Math.abs(off) < 1e-6) return { ...base, changed: false, offsetBeats: 0, shiftMs: 0, gridOffsetBeats: gridOffsetBeats(A) };
  const change = setGridOffset(off, { by: opts.by, log: `grid aligned to the kick at ${at.toFixed(3)} s${opts.bar ? ' as beat 1' : ''}${refined === null ? ' (its analysis frame)' : ''}: ${signed(off, 3)} beat (${signed(off * beat * 1000, 1)} ms)` });
  return { ...base, ...change, changed: true };
}

export interface GridConfidence {
  /** the share of kicks within ON_GRID_BEATS of a grid line, 0–1; null with too few kicks */
  score: number | null;
  /** how alike the kicks' offsets from their lines are, 0–1 (1 = all the same): high with a low score = the grid is off by a fixed amount */
  consistency: number | null;
  kicks: number;
  /** the kicks' typical offset from their nearest line (their circular mean): positive = the kicks come after the lines */
  offsetBeats: number | null;
  offsetMs: number | null;
  /** set_grid_offset that would put the lines on the kicks; 0 when the grid is already on them or the offsets disagree */
  suggestedOffsetBeats: number | null;
  /** of the kicks on the grid, the share on beat 1 of a bar (a four-on-the-floor kick ≈ 0.25, kicks on 1 and 3 ≈ 0.5) */
  downbeatShare: number | null;
  /** 'audio': each kick's attack read from the decoded audio; 'frames': the analysis' 30-a-second frames (33 ms) */
  resolution: 'audio' | 'frames';
  note?: string;
}

const confidenceCache = new WeakMap<Analysis, { key: unknown; kicks: unknown; buffer: unknown; value: GridConfidence }>();
const MAX_KICKS = 400;

/**
 * How well the grid lines up with the kicks — the low-band onsets the analysis found. Up to 400 kicks spread over the song
 * (each read from the audio when it is decoded). Cached per analysis, grid, kicks and buffer.
 */
export function gridConfidence(A: Analysis, buffer?: AudioLike | null): GridConfidence {
  const hit = confidenceCache.get(A);
  if (hit && hit.key === A.tempoMap && hit.kicks === A.events?.KICK && hit.buffer === (buffer ?? null)) return hit.value;
  const all = kickTimes(A);
  const resolution: GridConfidence['resolution'] = buffer ? 'audio' : 'frames';
  let value: GridConfidence;
  if (all.length < 8) {
    value = { score: null, consistency: null, kicks: all.length, offsetBeats: null, offsetMs: null, suggestedOffsetBeats: null, downbeatShare: null, resolution, note: `${all.length} kick${all.length === 1 ? '' : 's'} detected — too few to judge the grid` };
  } else {
    const step = Math.max(1, Math.ceil(all.length / MAX_KICKS));
    const times = all.filter((_, i) => i % step === 0).map((k) => (buffer ? refineOnset(buffer, k) ?? k : k));
    let on = 0, onBar = 0, sx = 0, sy = 0;
    for (const t of times) {
      const g = gridBarBeatAt(A, t), line = Math.round(g), d = g - line;
      if (Math.abs(d) <= ON_GRID_BEATS) { on++; if (((line % 4) + 4) % 4 === 0) onBar++; }
      sx += Math.cos(2 * Math.PI * d); sy += Math.sin(2 * Math.PI * d);
    }
    const n = times.length, consistency = Math.hypot(sx, sy) / n;
    const offsetBeats = Math.atan2(sy, sx) / (2 * Math.PI);
    const beat = 60 / bpmAt(A, times[Math.floor(n / 2)]);
    const round3 = (v: number) => Math.round(v * 1000) / 1000;
    value = {
      score: round3(on / n), consistency: round3(consistency), kicks: all.length, offsetBeats: round3(offsetBeats), offsetMs: Math.round(offsetBeats * beat * 10000) / 10,
      suggestedOffsetBeats: consistency >= 0.5 && Math.abs(offsetBeats) >= 0.03 ? round3(offsetBeats) : 0,
      downbeatShare: on ? round3(onBar / on) : null, resolution,
      ...(consistency < 0.5 && { note: 'the kicks fall all over the beat: a wrong tempo, a sparse or syncopated kick, or kicks the analysis did not find' }),
    };
  }
  confidenceCache.set(A, { key: A.tempoMap, kicks: A.events?.KICK, buffer: buffer ?? null, value });
  return value;
}
