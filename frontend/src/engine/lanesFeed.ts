/**
 * The lanes feed [0.41.0] — the body StruKture sends Unreal over the UNREAL BRIDGE and answers `get_lanes_feed` with
 * (schema `strukture.lanes.1`, docs/UNREAL_BRIDGE_PROTOCOL.md "The feed body"). Pure: every input is an argument, so the
 * bridge, the MCP read and the tests build the very same text from the same show. engine/lanesFeedSource.ts feeds it
 * from the stores and memoises it.
 *
 * Exact by construction: every key's mode is spelled so it plays bit for bit as stored (exactModeString), the last key's
 * too; the mood-baked keys (BAKE's) are the Notch baker's, spelled the same way. The field order is fixed — the versions
 * hash the `JSON.stringify` text — and three kinds come out of one build: `keys` (live, no moods), `baked` (everything)
 * and `raw` (everything but the mood-baked keys).
 */
import { EVALUATOR_VERSION, applyMoods, exactModeString, moodKeyOf } from './parameterEvaluation';
import { fnv, notchLaneKeysInfo, parseNotchLaneName } from './notchBridge';
import { constantForTrack, ownerOfTrack } from './parameterGroups';
import { trackLabel, type KfPoint, type KfTrack, type ParameterGroup } from './state';
import type { Mood } from './moods';
import { fpsRational } from '@/time/smpte';
import { UNREAL_LANES_BODY_MAX_BYTES } from './unrealProtocol';
import {
  LANES_FEED_SCHEMA, MOOD_BAKE_MAX_KEYS,
  type FeedAudio, type FeedGroup, type FeedKey, type FeedKind, type FeedLane, type FeedMood, type FeedProject, type FeedSong, type LanesFeed,
} from './lanesFeedTypes';

/** The mode a feed key carries: what plays it exactly (a bend in shortest round-trip digits, an ease as its clamped pair). */
export const feedMode = exactModeString;

/**
 * A lane's keys as the feed carries them: keys whose beat or value is not finite are left out (counted in `skipped`);
 * every other key — the last too — is `[beat, value, mode]` with its mode spelled by feedMode, in stored order. `finite`
 * is those keys as stored (what the mood bake reads); `sorted` says the beats never decrease.
 */
export function feedKeys(tr: Pick<KfTrack, 'keys' | 'smooth'>): { keys: FeedKey[]; finite: KfPoint[]; sorted: boolean; skipped: number } {
  const finite: KfPoint[] = [];
  const keys: FeedKey[] = [];
  let skipped = 0, sorted = true, last = -Infinity;
  for (const k of tr.keys) {
    if (!Number.isFinite(k[0]) || !Number.isFinite(k[1])) { skipped++; continue; }
    if (k[0] < last) sorted = false;
    last = k[0];
    finite.push(k);
    keys.push([k[0], k[1], feedMode(k, tr.smooth)]);
  }
  return { keys, finite, sorted, skipped };
}

export interface FeedSongInput {
  id: string; name: string; durationSec: number; analysed: boolean;
  /** the lanes' beat at 0 s: 60 / tempoMap[0].bpm with a map, else the analysis beat; null when not analysed */
  beatDur: number | null;
  /** the analysis' own beat */
  detectedBeatDur: number | null;
  tempoMap: { start: number; bpm: number }[] | null;
  channel: 'stereo' | 'left' | 'right';
  tcOffset: string;
  /** the TC offset at the project rate (seconds) — information only */
  tcOffsetSec: number;
  audioPath: string | null;
  audio: { file: string; sha256: string | null; size: number | null; missing: boolean } | null;
}
export interface FeedInput { project: { name: string; fps: string }; song: FeedSongInput | null; tracks: readonly KfTrack[]; groups: readonly ParameterGroup[]; moods: readonly Mood[] }

/** The mood stack as the feed and the moods message carry it: every mood in order (weight 0 too), its rows only for these mood keys. */
export function moodsBlock(moods: readonly Mood[], keys: ReadonlySet<string>): FeedMood[] {
  return moods.map((m) => {
    const mods: FeedMood['mods'] = {};
    for (const [k, mod] of Object.entries(m.mods ?? {})) {
      if (!keys.has(k) || !mod) continue;
      mods[k] = { gain: Number(mod.gain), offset: Number(mod.offset), invert: !!mod.invert };
    }
    return { id: m.id, name: m.name, color: m.color, weight: m.weight, up: m.weight > 0, mods };
  });
}

/** Moods with weight > 0 whose row for `key` changes something (gain ≠ 1, offset ≠ 0 or invert) — the moodReach rule. */
function moodsUpFor(key: string, moods: readonly Mood[]): number {
  let n = 0;
  for (const m of moods) {
    if (!(m.weight > 0)) continue;
    const mod = m.mods?.[key];
    if (mod && (mod.gain !== 1 || mod.offset !== 0 || !!mod.invert)) n++;
  }
  return n;
}

/** The UTF-8 size of a string, without encoding it. */
export function utf8Bytes(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

function songBlock(s: FeedSongInput): FeedSong {
  const a = s.analysed;
  const beatDur = a && s.beatDur != null && s.beatDur > 0 ? s.beatDur : null;
  const audio: FeedAudio = s.audio
    ? { file: s.audio.file, sha256: s.audio.sha256, size: s.audio.size, missing: s.audio.missing }
    : { file: '', sha256: null, size: null, missing: true };
  return {
    id: s.id, name: s.name, analysed: a, durationSec: s.durationSec,
    beatDur, bpmExact: beatDur != null ? 60 / beatDur : null, beatDurAt0: beatDur,
    detectedBeatDur: a ? s.detectedBeatDur : null,
    tempoMap: a && s.tempoMap?.length ? s.tempoMap.map((r) => ({ start: r.start, bpm: r.bpm })) : null,
    channel: s.channel, tcOffset: s.tcOffset, tcOffsetSec: s.tcOffsetSec,
    audioPath: s.audioPath, audio,
  };
}

function groupBlock(g: ParameterGroup): FeedGroup {
  return {
    id: g.id, label: g.label, kind: g.kind, linkKeyEdits: !!g.linkKeyEdits,
    components: g.components.map((c, index) => ({ id: c.id, index, label: c.label, laneId: c.scalarTrackId, units: c.units, authoredRange: [c.authoredRange[0], c.authoredRange[1]], constantValue: c.constantValue })),
    colorSemantics: g.colorSemantics ? { space: g.colorSemantics.space, alpha: g.colorSemantics.alpha } : null,
  };
}

/** A lane without its mood fields: what the keys version hashes. */
type LaneBase = Omit<FeedLane, 'keysMoodBaked' | 'constantMoodBaked' | 'moodsExact' | 'moodsUp'>;

export interface BuiltLanesFeed {
  feed: LanesFeed;
  /** the body text (lanesFeedBody(feed)) and its UTF-8 size */
  body: string;
  bytes: number;
  /** lanes whose mood-baked keys were left out to keep the body under 4 MiB (most baked keys first) */
  dropped: { laneId: string; name: string; keys: number }[];
  /** lanes whose mood-baked keys would pass MOOD_BAKE_MAX_KEYS */
  overKeys: { laneId: string; name: string; keys: number }[];
  /** the body is still over 4 MiB (the keys alone): the pusher refuses it */
  tooBig: boolean;
}

/** Build one feed body of `kind` from the show as given. */
export function buildLanesFeed(input: FeedInput, opts: { kind: FeedKind }): BuiltLanesFeed {
  const kind = opts.kind;
  const fr = fpsRational(input.project.fps);
  const project: FeedProject = { name: input.project.name, fps: input.project.fps, fpsRational: fr.fpsRational, df: fr.df };
  const song = input.song ? songBlock(input.song) : null;
  const tracks = song ? input.tracks : [];
  const groupsIn = song ? input.groups : [];
  const finites: KfPoint[][] = [];
  const bases: LaneBase[] = tracks.map((tr, index) => {
    const fk = feedKeys(tr);
    finites.push(fk.finite);
    const p = parseNotchLaneName(tr.name);
    const own = ownerOfTrack(tr.id, groupsIn);
    return {
      id: tr.id, index, storedName: tr.name, name: trackLabel(tr, index), addr: tr.addr, color: tr.color, smooth: tr.smooth !== false,
      moodKey: moodKeyOf(tr),
      nameLink: p ? { node: p.node, group: p.group, property: p.property, range: p.range ? [p.range[0], p.range[1]] : null } : null,
      sorted: fk.sorted, skipped: fk.skipped, keys: fk.keys,
      constant: constantForTrack(tr.id, groupsIn) ?? 0,
      group: own ? { id: own.group.id, componentId: own.component.id, componentIndex: own.index } : null,
    };
  });
  const groups = groupsIn.map(groupBlock);
  const moods = moodsBlock(input.moods, new Set(bases.map((l) => l.moodKey)));
  const keysVersion = 'k' + fnv(JSON.stringify({ schema: LANES_FEED_SCHEMA, evaluator: EVALUATOR_VERSION, project, song, lanes: bases, groups }));
  const moodsVersion = 'm' + fnv(JSON.stringify(moods));
  const overKeys: BuiltLanesFeed['overKeys'] = [];
  const dropped: BuiltLanesFeed['dropped'] = [];

  let lanes: FeedLane[];
  if (kind === 'keys') {
    lanes = bases.map((b) => ({ ...b, keysMoodBaked: null, constantMoodBaked: null, moodsExact: null, moodsUp: null }));
  } else {
    lanes = bases.map((b, i) => {
      let keysMoodBaked: FeedKey[] | null = null;
      let moodsExact = false;
      if (kind === 'baked') {
        const tr = tracks[i];
        const info = notchLaneKeysInfo({ ...tr, keys: finites[i] }, input.moods, feedMode);
        if (info.keys.length > MOOD_BAKE_MAX_KEYS) overKeys.push({ laneId: b.id, name: b.name, keys: info.keys.length });
        else { keysMoodBaked = info.keys; moodsExact = info.resampled === 0; }
      }
      return { ...b, keysMoodBaked, constantMoodBaked: applyMoods(b.moodKey, b.constant, input.moods), moodsExact, moodsUp: moodsUpFor(b.moodKey, input.moods) };
    });
  }

  const version = kind === 'keys' ? keysVersion : (kind === 'baked' ? 'v' : 'r') + fnv(keysVersion + '/' + moodsVersion);
  const feed: LanesFeed = {
    schema: LANES_FEED_SCHEMA, kind, version, keysVersion, moodsVersion: kind === 'keys' ? null : moodsVersion,
    evaluator: EVALUATOR_VERSION, project, song, lanes, groups, moods: kind === 'keys' ? null : moods,
  };
  let body = lanesFeedBody(feed);
  let bytes = utf8Bytes(body);

  // over 4 MiB with the mood-baked keys: those of the lanes with the most baked keys go first, until the body fits
  if (bytes > UNREAL_LANES_BODY_MAX_BYTES && kind === 'baked') {
    const order = lanes.map((_l, i) => i).filter((i) => lanes[i].keysMoodBaked).sort((a, b) => lanes[b].keysMoodBaked!.length - lanes[a].keysMoodBaked!.length);
    let estimate = bytes, fits = false;
    for (const i of order) {
      const l = lanes[i];
      estimate -= utf8Bytes(JSON.stringify(l.keysMoodBaked)) - 4 - (l.moodsExact ? 1 : 0);   // the keys become `null`; true becomes false
      dropped.push({ laneId: l.id, name: l.name, keys: l.keysMoodBaked!.length });
      lanes[i] = { ...l, keysMoodBaked: null, moodsExact: false };
      if (estimate <= UNREAL_LANES_BODY_MAX_BYTES) {
        feed.lanes = lanes;
        body = lanesFeedBody(feed);
        bytes = utf8Bytes(body);
        if (bytes <= UNREAL_LANES_BODY_MAX_BYTES) { fits = true; break; }
        estimate = bytes;
      }
    }
    if (!fits) {
      feed.lanes = lanes;
      body = lanesFeedBody(feed);
      bytes = utf8Bytes(body);
    }
  }
  return { feed, body, bytes, dropped, overKeys, tooBig: bytes > UNREAL_LANES_BODY_MAX_BYTES };
}

/** The body's text: one JSON object, starting with `{` and holding no raw newline (JSON.stringify escapes them). */
export function lanesFeedBody(feed: LanesFeed): string {
  return JSON.stringify(feed);
}
