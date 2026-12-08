/**
 * Leaf flag: DECK SYNC drives the transport right now. The TIMECODE panel's FOLLOW stands down
 * while it is set, so two chasers never fight over the playhead. No imports, so any module can read it.
 */
let engaged = false;
/** the followed deck's pitch (%) as DECK SYNC last read it, null when unknown */
let pitchPct: number | null = null;

export function setDeckSyncEngaged(on: boolean, deckPitchPercent: number | null = null): void {
  engaged = on;
  pitchPct = on && deckPitchPercent != null && Number.isFinite(deckPitchPercent) ? deckPitchPercent : null;
}
export function deckSyncEngaged(): boolean { return engaged; }
/** The DJ's pitch (%) on the deck DECK SYNC drives the transport from — null while it does not drive, or the deck gave none [0.40.0]. */
export function deckSyncPitchPercent(): number | null { return engaged ? pitchPct : null; }
