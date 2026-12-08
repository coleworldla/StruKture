/**
 * A deck's show clock [0.59.0] — the timecode a deck's track is at in the show: the deck's position as its set-list
 * song's time (DECK SYNC's TRIM added, the time FOLLOW plays it at) plus that song's TC offset, at the project frame
 * rate. It is what TIMECODE OUT carries while DECK SYNC follows that deck, and what it would carry for any other deck
 * the moment the DJ brings it in — so every deck in DECK VIEWER reads its own clock before it is on air.
 */
import { smpte } from '@/time/smpte';

/** The clock, or null for a track that is no set-list song (it has no place in the show's timecode). */
export function deckShowClock(posSec: number, song: { tcOffset?: string } | null | undefined, trimMs: number, fps: string): string | null {
  if (!song || !Number.isFinite(posSec)) return null;
  return smpte(Math.max(0, posSec + (Number(trimMs) || 0) / 1000), fps, song.tcOffset);
}
