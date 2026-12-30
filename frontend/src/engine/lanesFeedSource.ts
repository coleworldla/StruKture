/**
 * The lanes feed of the running show [0.41.0] — engine/lanesFeed.ts (pure) fed from the stores: the body for a song and
 * kind, and the moods message, each with its version. A body is built again only when something it is made of changed
 * (the keyframes, the analysis, the set list, the frame rate, the project name — and the moods, for the kinds that
 * carry them): a feed polled twice a second, or a moods fader ridden, rebuilds nothing.
 */
import { UNREAL, type BridgeProduct } from './bridgeProduct';
import { buildLanesFeed, moodsBlock, type BuiltLanesFeed, type FeedInput } from './lanesFeed';
import { fnv } from './notchBridge';
import { E, songDataFor } from './state';
import { playedAnalysis } from './songRef';
import { songChannel } from './channel';
import { useKeyframes } from './keyframes';
import { useMoods } from './moods';
import { useProject } from './projectStore';
import { useApp } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { tcFps, tcToSec } from '@/time/smpte';
import { basename } from '@/persist/paths';
import { log } from '@/log/log';
import { MOOD_BAKE_MAX_KEYS, type FeedKind, type FeedMood, type LanesFeed } from './lanesFeedTypes';

/** What the feed of `songId` is made of, read from the stores (the active song from the engine, any other from its saved data). */
export function feedInputFor(songId: string | null): FeedInput {
  const project = { name: useProject.getState().name, fps: useSettings.getState().set.fps };
  const moods = useMoods.getState().moods;
  const song = songId ? useApp.getState().songs.find((s) => s.id === songId) : undefined;
  if (!song) return { project, song: null, tracks: [], groups: [], moods };
  const d = songDataFor(song.id);
  const active = song.id === E.songId;
  const A = active ? E.A : playedAnalysis(song.id, d);
  const fp = song.fingerprint;
  const source = song.source || '';
  return {
    project,
    song: {
      id: song.id, name: song.name, durationSec: A?.dur || song.dur || 0, analysed: !!A,
      beatDur: A ? (A.tempoMap?.length ? 60 / A.tempoMap[0].bpm : A.beatDur) : null,
      detectedBeatDur: A ? A.beatDur : null,
      tempoMap: A?.tempoMap?.length ? A.tempoMap : null,
      channel: songChannel(song),
      tcOffset: song.tcOffset || '00:00:00:00',
      tcOffsetSec: tcToSec(song.tcOffset, tcFps(project.fps).fps),
      audioPath: song.missing || !source ? null : source,
      audio: { file: source ? basename(source) : '', sha256: fp?.sha256 || null, size: fp?.size ?? null, missing: !!song.missing || !source },
    },
    tracks: active ? E.kfTracks : d.kfTracks,
    groups: active ? E.paramGroups : d.paramGroups,
    moods,
  };
}

export interface CurrentLanesFeed {
  feed: LanesFeed;
  body: string;
  version: string;
  /** how long this call took (a memo hit: next to nothing) */
  buildMs: number;
  /** the body's UTF-8 size */
  bytes: number;
  /** over 4 MiB: the bridge is not handed it */
  tooBig: boolean;
  dropped: BuiltLanesFeed['dropped'];
}

interface Memo { key: string; refs: unknown[]; built: BuiltLanesFeed }
const MEMO_SIZE = 4;
const memo: Memo[] = [];
/** lanes (song|lane) and songs already told about in the LOG, so each is one line */
const toldOverKeys = new Set<string>();
const toldDropped = new Set<string>();

/** The memo key: the revisions and the identities of everything a body of this kind is made of. */
function memoKey(songId: string | null, kind: FeedKind): { key: string; refs: unknown[] } {
  const app = useApp.getState();
  const song = songId ? app.songs.find((s) => s.id === songId) : undefined;
  const d = song ? songDataFor(song.id) : null;
  const active = !!song && song.id === E.songId;
  const moods = kind === 'keys' ? null : useMoods.getState();
  const key = [songId ?? '', useKeyframes.getState().rev, app.analysisRev, useSettings.getState().set.fps, useProject.getState().name, moods ? moods.rev : '', kind].join('|');
  const refs = [app.songs, active ? E.kfTracks : d?.kfTracks, active ? E.paramGroups : d?.paramGroups, active ? E.A : d?.analysis, d?.tempoMap, moods?.moods];
  return { key, refs };
}

function tell(songId: string | null, built: BuiltLanesFeed, P: BridgeProduct): void {
  const songName = built.feed.song?.name ?? '';
  for (const o of built.overKeys) {
    const k = `${P.key}|${songId}|${o.laneId}`;
    if (toldOverKeys.has(k)) continue;
    toldOverKeys.add(k);
    log('warn', P.key, `${P.bridge} — “${o.name}”: the moods that are up would bake into ${o.keys.toLocaleString('en-US')} keys, more than the feed carries (${MOOD_BAKE_MAX_KEYS.toLocaleString('en-US')}) — ${P.app} gets the lane’s keys and the moods, and plays them itself`);
  }
  if (built.dropped.length && !toldDropped.has(`${P.key}|${songId ?? ''}`)) {
    toldDropped.add(`${P.key}|${songId ?? ''}`);
    log('warn', P.key, `${P.bridge} — “${songName}”: the mood-baked keys of ${built.dropped.length} lane${built.dropped.length === 1 ? '' : 's'} would make the lanes over 4 MB — those lanes go as keys and moods; ${P.app} bakes them from those`);
  }
}

/** The feed body of a song (null or a song not in the set list: the no-song body) and kind (default `baked`), its JSON text, its version and how long it took. */
export function currentLanesFeed(songId: string | null, opts: { kind?: FeedKind; bridge?: BridgeProduct } = {}): CurrentLanesFeed {
  const t0 = performance.now();
  const kind = opts.kind ?? 'baked';
  const { key, refs } = memoKey(songId, kind);
  const hit = memo.findIndex((m) => m.key === key && m.refs.length === refs.length && m.refs.every((r, i) => r === refs[i]));
  let built: BuiltLanesFeed;
  if (hit >= 0) {
    built = memo[hit].built;
    if (hit > 0) memo.unshift(...memo.splice(hit, 1));
  } else {
    built = buildLanesFeed(feedInputFor(songId), { kind });
    memo.unshift({ key, refs, built });
    if (memo.length > MEMO_SIZE) memo.length = MEMO_SIZE;
    tell(songId, built, opts.bridge ?? UNREAL);
  }
  return { feed: built.feed, body: built.body, version: built.feed.version, buildMs: performance.now() - t0, bytes: built.bytes, tooBig: built.tooBig, dropped: built.dropped };
}

/** The moods message of a song: the stack (rows only for its lanes' mood keys), its JSON text, its `m…` version and the keys version it shapes. */
export function moodsBodyFor(songId: string | null): { moods: FeedMood[]; body: string; version: string; keysVersion: string } {
  const keys = currentLanesFeed(songId, { kind: 'keys' });
  const moods = moodsBlock(useMoods.getState().moods, new Set(keys.feed.lanes.map((l) => l.moodKey)));
  const body = JSON.stringify(moods);
  return { moods, body, version: 'm' + fnv(body), keysVersion: keys.version };
}
