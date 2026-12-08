/**
 * The lanes feed [0.41.0] — the TypeScript types of the body StruKture sends Unreal over the UNREAL BRIDGE and answers
 * `get_lanes_feed` with (schema `strukture.lanes.1`, docs/UNREAL_BRIDGE_PROTOCOL.md "The feed body"). Types and two
 * constants only: engine/lanesFeed.ts builds the body, and the field order there is fixed (the versions hash the
 * `JSON.stringify` text), so this file only names what each field holds.
 *
 * Three kinds of body: `keys` (every lane's keys, no moods: what the bridge sends live), `baked` (everything, the
 * mood-baked keys included: what BAKE bakes, and get_lanes_feed with baked: true) and `raw` (everything but the
 * mood-baked keys: what get_lanes_feed answers by default). MCP never answers a `keys` body.
 */
import type { ParameterKind } from './state';
import type { SongChannel } from './channel';

export const LANES_FEED_SCHEMA = 'strukture.lanes.1';
/** A lane whose mood-baked keys would pass this many keys carries `keysMoodBaked: null` (and `moodsExact: false`). */
export const MOOD_BAKE_MAX_KEYS = 50000;

export type FeedKind = 'keys' | 'baked' | 'raw';

/** `[beat, value 0–1, mode]` — every key's mode spelled exactly (exactModeString), the last key's too. */
export type FeedKey = [number, number, string];

export interface FeedProject {
  name: string;
  /** TIMECODE's rate as the project stores it ('23.976', '24', '25', '29.97 NDF', '29.97 DF', '30') */
  fps: string;
  fpsRational: [number, number];
  df: boolean;
}

/** One range of the song's tempo map: lane time ignores anchors, so only these two. */
export interface FeedTempoRange { start: number; bpm: number }

export interface FeedAudio {
  /** the source file's name */
  file: string;
  /** from the song's fingerprint, or null without one */
  sha256: string | null;
  size: number | null;
  /** the file is not on StruKture's computer */
  missing: boolean;
}

export interface FeedSong {
  id: string;
  name: string;
  analysed: boolean;
  durationSec: number;
  /** the lanes' beat at 0 s (60 / tempoMap[0].bpm with a map, else the analysis beat); null when not analysed */
  beatDur: number | null;
  bpmExact: number | null;
  /** = beatDur: it describes 0 s only (with a tempo map, lane time is the map) */
  beatDurAt0: number | null;
  /** the analysis' own beat */
  detectedBeatDur: number | null;
  tempoMap: FeedTempoRange[] | null;
  channel: SongChannel;
  tcOffset: string;
  /** the TC offset at the project rate — information only, never in curve time */
  tcOffsetSec: number;
  /** the source path on StruKture's computer (null when missing) — information only */
  audioPath: string | null;
  audio: FeedAudio;
}

/** `Actor › [Component ›] Property [lo..hi]` as the lane name spells it. */
export interface FeedNameLink { node: string; group: string | null; property: string; range: [number, number] | null }

/** The parameter group component a lane belongs to. */
export interface FeedLaneGroup { id: string; componentId: string; componentIndex: number }

export interface FeedLane {
  id: string;
  /** position in the song's lanes */
  index: number;
  /** the name as stored ('' for an unnamed lane, then named only by its id) */
  storedName: string;
  /** as shown (`Track N` when unnamed) */
  name: string;
  addr: string;
  color: string;
  /** what a key without a mode plays: true smooth, false linear */
  smooth: boolean;
  /** what the moods match (moodKeyOf) */
  moodKey: string;
  nameLink: FeedNameLink | null;
  /** the beats never decrease (else evaluate with the scan, never a binary search) */
  sorted: boolean;
  /** keys left out because a beat or value was not finite */
  skipped: number;
  keys: FeedKey[];
  /** what a keyless lane plays before the moods: its group component's constant, else 0 */
  constant: number;
  group: FeedLaneGroup | null;
  /** the keys with the moods that are up applied (baked bodies only; null in keys / raw bodies, over MOOD_BAKE_MAX_KEYS, or to keep the body under 4 MiB) */
  keysMoodBaked: FeedKey[] | null;
  constantMoodBaked: number | null;
  /** no mood clamped inside a segment (false also when keysMoodBaked is null); null in a keys body */
  moodsExact: boolean | null;
  /** moods with weight > 0 whose row for moodKey is not identity; null in a keys body */
  moodsUp: number | null;
}

export interface FeedComponent {
  id: string;
  index: number;
  label: string;
  laneId: string;
  units: string;
  /** what the lane's 0 and 1 stand for */
  authoredRange: [number, number];
  constantValue: number;
}

export interface FeedGroup {
  id: string;
  label: string;
  kind: ParameterKind;
  linkKeyEdits: boolean;
  components: FeedComponent[];
  /** sRGB → linear: c ≤ 0.04045 ? c/12.92 : ((c+0.055)/1.055)^2.4; alpha never converted */
  colorSemantics: { space: string; alpha: string } | null;
}

export interface FeedMoodMod { gain: number; offset: number; invert: boolean }

export interface FeedMood {
  id: string;
  name: string;
  color: string;
  weight: number;
  /** weight > 0 */
  up: boolean;
  /** only the rows whose key is a moodKey of this song's lanes */
  mods: Record<string, FeedMoodMod>;
}

export interface LanesFeed {
  schema: typeof LANES_FEED_SCHEMA;
  kind: FeedKind;
  /** keysVersion for a keys body, `v…` for baked, `r…` for raw — opaque: echo it, never recompute it */
  version: string;
  keysVersion: string;
  /** null in a keys body */
  moodsVersion: string | null;
  /** EVALUATOR_VERSION */
  evaluator: string;
  project: FeedProject;
  /** null with no song open (lanes and groups empty, the version still real) */
  song: FeedSong | null;
  lanes: FeedLane[];
  groups: FeedGroup[];
  /** the stack in application order, every mood (weight 0 too); null in a keys body */
  moods: FeedMood[] | null;
}
