/**
 * One reading of the transport [0.41.0] — what the UNREAL BRIDGE pushes and the MCP lane reads report: the engine
 * position, the position HEARD from the music output at the same instant, the speed, the loop and the song, all taken
 * together at `perfMs` (performance.now()). Without a decoded buffer the clock counts in milliseconds and has no output
 * to hear from, so the heard position is the engine position then (clock.ts hasAudio).
 *
 * A song switch is one song or the other, never a mix: activateSong resets the playhead and loads the next song's audio
 * into the clock BEFORE the engine takes that song (setActiveSong, after its analysis — seconds for a song never
 * analysed). From that reset on, the reading names the incoming song (the one its position and duration are) and says
 * `switching` until the engine holds it, or the activation ends without it (an analysis that fails: then the reading
 * names the engine's song again); the UNREAL BRIDGE holds Unreal's last pose meanwhile (unrealFeed.ts).
 */
import { hasAudio, heardPosAt, now, rate, useTransport } from './clock';
import { E, onActiveSong } from './state';
import { useApp, type Song } from '@/store/app';

export interface TransportReading {
  playing: boolean;
  /** the engine position (song seconds, full precision) */
  positionSec: number;
  /** the position coming out of the speakers at perfMs while playing; the engine position paused or without audio */
  heardSec: number;
  /** when the reading was taken (performance.now ms) */
  perfMs: number;
  /** the same instant on the wall clock (Unix seconds) — information only */
  wallSec: number;
  /** the exact playback speed (TEMPO and DECK SYNC pitch included) */
  rate: number;
  /** the TEMPO readout in percent */
  rateV: number;
  durationSec: number;
  /** the loop while it is on with both ends, else null */
  loop: { a: number; b: number } | null;
  /** the song the position and the duration are: the engine's song, or the song being switched in */
  songId: string | null;
  songName: string | null;
  /** a song switch is under way: songId's audio is in the clock, its analysis and lanes are not in the engine yet (the lanes that play are still the previous song's) */
  switching: boolean;
}

// ---------- the song switch ----------

let switchTo: string | null = null;
/** the song of the last switch its own activation ended without the engine taking it (endSongSwitch), until the next switch */
let notTaken: string | null = null;
// the engine takes a song (this one once it is analysed, another, or none): whatever switch was under way is over
onActiveSong(() => { switchTo = null; });

/**
 * songs.ts, right before it resets the playhead for song `id`: from here the clock is `id`'s, until the engine takes a
 * song. A song activated again (a re-analysis) is no switch. Either way it replaces the switch before it.
 */
export function noteSongSwitch(id: string): void {
  switchTo = id === E.songId ? null : id;
  notTaken = null;
}

/**
 * songs.ts, once an activation of song `id` is over: if the engine did not take it (its analysis failed, or anything
 * after the reset threw) the switch is over all the same [W12] — the readings name the engine's song again and the
 * UNREAL BRIDGE follows what StruKture sends, instead of holding for good. True when it ended one.
 */
export function endSongSwitch(id: string): boolean {
  if (switchTo !== id) return false;
  switchTo = null;
  notTaken = id;
  return true;
}

/** The song being switched in while the engine still holds the one before it, else null. */
export function songSwitchingIn(): string | null {
  return switchTo;
}

/**
 * The song whose switch was the last, ended by its own activation without the engine taking it — it did not load —
 * else null. A switch the operator replaced (another song picked while it loaded) is not one: its song did not fail
 * (X4).
 */
export function songSwitchNotTaken(): string | null {
  return notTaken;
}

/**
 * The song whose TC offset the timecode outputs carry [0.59.9] and whose targets TRANSPORT OUT drives [0.64.0]: the one
 * the clock's position is — the song being switched in from its playhead reset on, else the engine's; the set-list row only
 * before the engine holds any. Never a row picked while its audio still decodes: until its reset the clock still runs the
 * song before it, and its TC offset on that position put a frame of neither song on the wire (DECK SYNC's switch to a deck
 * whose song was not decoded: the new song's hour at the old deck's position, ~250 ms).
 */
export function clockSong(a = useApp.getState()): Song | undefined {
  const id = songSwitchingIn() ?? E.songId;
  return (id ? a.songs.find((s) => s.id === id) : undefined) ?? a.songs[a.activeSong];
}

export function transportReading(perfMs = performance.now()): TransportReading {
  const t = useTransport.getState();
  const positionSec = now();
  const heardSec = t.playing && hasAudio() ? Math.max(0, heardPosAt(perfMs)) : positionSec;
  const incoming = songSwitchingIn();
  const id = incoming ?? E.songId;
  const song = id ? useApp.getState().songs.find((x) => x.id === id) : undefined;
  const loop = t.loopOn && t.loopA != null && t.loopB != null && t.loopB > t.loopA ? { a: t.loopA, b: t.loopB } : null;
  return {
    playing: t.playing, positionSec, heardSec, perfMs, wallSec: (performance.timeOrigin + perfMs) / 1000, rate: rate(), rateV: t.rateV, durationSec: t.dur, loop,
    songId: song?.id ?? null, songName: song?.name ?? null, switching: incoming !== null,
  };
}
