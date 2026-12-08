/**
 * A stand-in for the lanes feed (engine/lanesFeedSource.ts, engine/unrealFeed.ts — FEEDS-MCP's) in the UNREAL BRIDGE
 * page tests [0.41.0]: a body of the song's lanes with the fields BAKE stamps and checks (names, keys spelled exactly,
 * the timing), and for a baked body the mood-baked keys as the Notch bake makes them. Tests vi.mock both modules onto it.
 */
import { useApp } from '@/store/app';
import { allSongData, E, trackLabel } from '@/engine/state';
import { useMoods } from '@/engine/moods';
import { fnv, notchLaneKeysInfo } from '@/engine/notchBridge';
import { applyMoods, exactModeString, moodKeyOf } from '@/engine/parameterEvaluation';
import { tcToSec } from '@/time/smpte';
import type { FeedKey, FeedKind, FeedLane, LanesFeed } from '@/engine/lanesFeedTypes';

export function testLanesFeed(songId: string | null, kind: FeedKind = 'baked'): LanesFeed {
  const song = songId ? useApp.getState().songs.find((s) => s.id === songId) : undefined;
  const d = songId ? allSongData().get(songId) : undefined;
  const tracks = songId && songId === E.songId ? E.kfTracks : d?.kfTracks ?? [];
  const moods = useMoods.getState().moods;
  const A = d?.analysis ?? null;
  const lanes: FeedLane[] = (song ? tracks : []).map((t, i) => {
    const keys = t.keys.map((k) => [k[0], k[1], exactModeString(k, t.smooth)] as FeedKey);
    const baked = kind === 'baked' ? notchLaneKeysInfo(t, moods, exactModeString) : null;
    return {
      id: t.id, index: i, storedName: t.name, name: trackLabel(t, i), addr: t.addr, color: t.color, smooth: t.smooth !== false, moodKey: moodKeyOf(t), nameLink: null,
      sorted: true, skipped: 0, keys, constant: 0, group: null,
      keysMoodBaked: baked ? baked.keys : null, constantMoodBaked: kind === 'keys' ? null : applyMoods(moodKeyOf(t), 0, moods), moodsExact: baked ? baked.resampled === 0 : kind === 'raw' ? false : null, moodsUp: kind === 'keys' ? null : 0,
    };
  });
  const tempoMap = A?.tempoMap?.length ? A.tempoMap.map((r) => ({ start: r.start, bpm: r.bpm })) : null;
  const beatDur = A ? (tempoMap ? 60 / tempoMap[0].bpm : A.beatDur) : null;
  const block = song ? {
    id: song.id, name: song.name, analysed: !!A, durationSec: A?.dur || song.dur || 0, beatDur, bpmExact: beatDur ? 60 / beatDur : null, beatDurAt0: beatDur, detectedBeatDur: A?.beatDur ?? null,
    tempoMap, channel: song.channel === 'left' || song.channel === 'right' ? song.channel : 'stereo' as const, tcOffset: song.tcOffset, tcOffsetSec: tcToSec(song.tcOffset, 30),
    audioPath: song.missing ? null : song.source, audio: { file: song.source.split(/[\\/]/).pop() ?? '', sha256: song.fingerprint?.sha256 ?? null, size: song.fingerprint?.size ?? null, missing: !!song.missing },
  } : null;
  const keysVersion = 'k' + fnv(JSON.stringify({ block, lanes: lanes.map((l) => ({ ...l, keysMoodBaked: null, constantMoodBaked: null, moodsExact: null, moodsUp: null })) }));
  const moodsVersion = kind === 'keys' ? null : 'm' + fnv(JSON.stringify(moods));
  return {
    schema: 'strukture.lanes.1', kind, version: kind === 'keys' ? keysVersion : (kind === 'baked' ? 'v' : 'r') + fnv(`${keysVersion}/${moodsVersion}`), keysVersion, moodsVersion,
    evaluator: 'strukture.eval.3', project: { name: 'Show', fps: '30', fpsRational: [30, 1], df: false }, song: block, lanes, groups: [],
    moods: kind === 'keys' ? null : moods.map((m) => ({ id: m.id, name: m.name, color: m.color, weight: m.weight, up: m.weight > 0, mods: m.mods })),
  };
}

/** flushUnrealFeed as FEEDS-MCP builds it: the keys body and the moods pushed, a baked body built when asked. */
export async function testFlushUnrealFeed(opts: { baked?: boolean } = {}): Promise<{ version: string; keysVersion: string; moodsVersion: string; feed: LanesFeed }> {
  const feed = testLanesFeed(E.songId, opts.baked ? 'baked' : 'keys');
  return { version: feed.version, keysVersion: feed.keysVersion, moodsVersion: feed.moodsVersion ?? '', feed };
}

/** currentLanesFeed as lanesFeedSource answers it. */
export function testCurrentLanesFeed(songId: string | null, opts: { kind?: FeedKind } = {}): { feed: LanesFeed; body: string; version: string; buildMs: number } {
  const feed = testLanesFeed(songId, opts.kind ?? 'baked');
  return { feed, body: JSON.stringify(feed), version: feed.version, buildMs: 0 };
}
