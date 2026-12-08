/**
 * FILLER [0.58.0] — the live beat a filler's clock follows (engine/fillerClock.ts), first that has one:
 * 1. the deck DECK SYNC follows (or the one FOLLOW would follow) while it plays: its tempo at its pitch and, from its
 *    rekordbox beat grid, its beat and its bar — a 4-bar loop restarts with the track's phrases;
 * 2. Ableton Link with another app in the session (StruKture following it): the session tempo, its beat and its bar;
 * 3. ESSENTIA LISTEN's live tempo and beat phase (no downbeat: the loop counts bars from the beat it started on);
 * 4. the REALTIME capture's tempo (no phase);
 * 5. the filler's own BPM, free-running.
 */
import { deckPlayhead } from './deckWave';
import { deckLabel, isMixPlayer } from './deckMatch';
import { linkAt, useAbletonLink } from './abletonLink';
import { essLive, essLiveNow, liveValue } from './essentia';
import { rtNativeLive, useRealtime } from './realtime';
import { gridBeatCount, gridBpmAt, mod, type BeatReading } from './fillerClock';

/** a deck not heard for this long (ms) gives no beat: its playhead is a guess */
const DECK_QUIET_MS = 2000;

/** The deck DECK SYNC follows (or would), while it plays. */
export function deckBeatReading(nowMs = performance.now()): BeatReading | null {
  const h = deckPlayhead('f', nowMs);
  if (!h) return null;
  const d = h.d;
  if (!d.playing || (d.seenAgeMs ?? 0) > DECK_QUIET_MS) return null;
  const label = isMixPlayer(d.player) ? deckLabel(d.player) : `DECK ${d.player}`;
  const pitch = 1 + (Number.isFinite(d.pitchPercent) ? d.pitchPercent : 0) / 100;
  const grid = h.v && d.positionKnown !== false ? gridBeatCount(h.v.beats, h.v.bars, h.pos) : null;
  const gridBpm = h.v ? gridBpmAt(h.v.beats, h.pos) * pitch : 0;
  const bpm = d.effectiveBpm > 0 ? d.effectiveBpm : d.trackBpm > 0 ? d.trackBpm * pitch : gridBpm;
  if (!(bpm > 0)) return null;
  return grid ? { source: 'deck', label, bpm, phase: grid.phase, barBeat: grid.barBeat } : { source: 'deck', label, bpm };
}

/** Ableton Link, while StruKture follows a session that has another app in it. */
export function linkBeatReading(nowMs = performance.now()): BeatReading | null {
  const { state: st, at } = useAbletonLink.getState();
  if (!st || !st.enabled || !st.built || st.lead || !(st.peers > 0) || !(st.tempo > 0)) return null;
  const { beat } = linkAt(st, at, nowMs);
  const q = st.quantum || 4;
  // the session's bars start where its beat is a multiple of the quantum: with a quantum of 1, 2, 4, 8 or 16 every 4th
  // beat from 0 is a downbeat of a 4-beat bar; any other quantum gives the beat alone
  const bars = q % 4 === 0 || 4 % q === 0;
  return { source: 'link', label: 'LINK', bpm: st.tempo, phase: mod(beat, 1), ...(bars ? { barBeat: beat } : {}) };
}

/** ESSENTIA LISTEN hearing the capture, with a tempo. */
export function essentiaBeatReading(nowMs = performance.now()): BeatReading | null {
  if (!essLive(nowMs)) return null;
  const f = essLiveNow().frame;
  if (!f || !(f.bpm > 0)) return null;
  return { source: 'essentia', label: 'ESSENTIA', bpm: f.bpm, phase: liveValue('beatPhase', nowMs) };
}

/** The REALTIME capture's own tempo estimate (no phase). */
export function captureBeatReading(): BeatReading | null {
  if (!rtNativeLive()) return null;
  const bpm = useRealtime.getState().snapshot?.tempoBpm;
  return typeof bpm === 'number' && bpm > 0 ? { source: 'capture', label: 'CAPTURE', bpm } : null;
}

/** The beat a filler follows now: the first live source that has one, else its own BPM. */
export function liveBeatReading(fillerBpm: number, nowMs = performance.now()): BeatReading {
  return deckBeatReading(nowMs) ?? linkBeatReading(nowMs) ?? essentiaBeatReading(nowMs) ?? captureBeatReading() ?? { source: 'free', label: 'FREE', bpm: fillerBpm };
}
