/**
 * The lanes feed over MCP [0.41.0] — get_lanes_feed, get_moods and lane_values: reads of what StruKture plays, for a
 * bridge (Unreal, a custom engine) that talks to the MCP gateway on this computer. get_lanes_feed answers the raw body
 * (the bridge's live keys body with the moods in it, `r…`) by default and the baked body (BAKE's, `v…`) when asked —
 * never the keys body itself (`k…`), whose moods travel apart, in the bridge's moods message.
 * Reads only: nothing here writes the project, takes an undo step or moves the view (FOLLOW THE MODEL has no entry for
 * them), and a model polling one is one LOG line.
 */
import type { McpTool } from './mcp';
import { bool, num, obj, only, str } from './mcpArgs';
import { resolveSongRef } from './songRef';

/** One MCP answer is cut off past this many characters of JSON. */
const MCP_ANSWER_MAX_CHARS = 4_000_000;

/**
 * get_lanes_feed's song [W11]: `ref` as resolveSongRef, but empty is the song get_transport names — the engine's, or the
 * one being switched in (then get_transport says loading) — so a reader that pairs the two never plays one song's lanes
 * at another's playhead. The set list's highlighted song runs ahead of the engine while a song decodes, and stays ahead
 * of it for a song whose audio is missing. With no song in the transport, the set list's active song, as before.
 */
async function feedSongRef(ref: unknown): Promise<ReturnType<typeof resolveSongRef>> {
  if (!String(ref ?? '').trim()) {
    const { transportReading } = await import('./transportReading');
    const id = transportReading().songId;
    if (id) return resolveSongRef(id);
  }
  return resolveSongRef(ref);
}

const MOODS_RULE = 'Moods apply in order after the keys are sampled: for each mood with weight > 0 that has a row for the lane\'s moodKey, base = invert ? 1 − out : out; target = clamp01(base × gain + offset); out += (target − out) × clamp01(weight).';

export const LANES_TOOLS: McpTool[] = [
  {
    name: 'get_lanes_feed',
    description: 'The lanes of a song exactly as StruKture plays them, for a bridge — Unreal, a custom engine — to evaluate or bake: the song\'s timing (beatDur and bpmExact at 0 s — beatDurAt0 says so — the tempoMap ranges, TC offset, channel, the audio\'s sha256 and size); every KEYFRAMES lane (id, storedName — "" for an unnamed lane, then named only by its id — name as shown, addr, smooth, moodKey, keys [beat, value 0–1, mode] with every mode spelled in plain decimals — linear, smooth, stepped, easein, easeout, bend:<τ>, ease:<s0>,<s1> — sorted, constant for a keyless lane, group; constantMoodBaked, moodsUp); every parameter group (float, vec2, vec3, vec4, color: components with their lanes, labels, authoredRange, constantValue; colorSemantics); and the ordered mood stack. It answers the raw body (kind raw, version r…): the keys and the moods side by side, so a live reader applies the moods itself — the UNREAL BRIDGE\'s live keys body with the moods in it, never that body itself (kind keys, version k…). baked: true answers the baked body (kind baked, version v…) instead, what BAKE bakes: keysMoodBaked too, the moods that are up applied to the keys — exact where moodsExact says so, elsewhere straight 1/16-beat steps as in the Notch bake — a heavy build after any change to the moods, so ask for it when you bake, not in a poll. version changes when anything in the answer changes: pass it back as v and an unchanged feed answers {unchanged: true}, so the raw body is safe to poll twice a second. keysVersion leaves the moods out (the bridge\'s keys body has it as its version); moodsVersion is the moods alone. Read-only: it changes nothing and moves nothing on screen.',
    inputSchema: obj({
      song: str('song id or name; empty = the song get_transport names (the engine\'s, or the one loading)'),
      v: str('the version you hold: an unchanged feed answers {unchanged: true}'),
      lanes: { type: 'array', items: { type: 'string' }, description: 'only these lanes: ids, or names as stored; default every lane' },
      baked: bool('true answers the baked body (the mood-baked keys in: BAKE\'s, a heavy build after a moods change); default false, the raw body'),
    }),
    run: async (a) => {
      only(a, ['song', 'v', 'lanes', 'baked']);
      if (a.v !== undefined && typeof a.v !== 'string') throw new Error('v must be a string');
      if (a.lanes !== undefined && (!Array.isArray(a.lanes) || a.lanes.some((x) => typeof x !== 'string'))) throw new Error('lanes must be a list of lane ids or names');
      if (a.baked !== undefined && typeof a.baked !== 'boolean') throw new Error('baked must be true or false');
      const { song } = await feedSongRef(a.song);
      const { currentLanesFeed } = await import('./lanesFeedSource');
      // raw unless asked: a moods fader ride makes every poll after it a new build, cheap for raw, a resample of every
      // clamped segment (up to the 4 MiB drop loop) for baked
      const baked = a.baked === true;
      const built = currentLanesFeed(song.id, { kind: baked ? 'baked' : 'raw' });
      const feed = built.feed;
      if (a.v === feed.version) return { version: feed.version, keysVersion: feed.keysVersion, moodsVersion: feed.moodsVersion, unchanged: true };
      let answer: Record<string, unknown> = feed as unknown as Record<string, unknown>;
      let chars = built.body.length;
      if (a.lanes !== undefined) {
        const picked = new Set<string>();
        for (const x of a.lanes as string[]) {
          const q = x.trim().toLowerCase();
          const lane = feed.lanes.find((l) => l.id.toLowerCase() === q) ?? feed.lanes.find((l) => l.storedName.trim().toLowerCase() === q);
          if (!lane) throw new Error(`no lane "${x}" in "${song.name}" — get_keyframes lists its lanes`);
          picked.add(lane.id);
        }
        answer = { ...feed, lanes: feed.lanes.filter((l) => picked.has(l.id)), filtered: true };
        chars = JSON.stringify(answer).length;
      }
      if (chars > MCP_ANSWER_MAX_CHARS) throw new Error(`the feed of “${song.name}” is ${(chars / 1048576).toFixed(1)} MB — too big for one MCP answer: ask for some lanes (lanes: [ids])${baked ? ' or leave the mood-baked keys out (no baked: true)' : ''}; the UNREAL BRIDGE carries it whole`);
      return answer;
    },
  },
  {
    name: 'get_moods',
    description: `MOODS for a bridge: the ordered stack — each mood's id, name, colour, fader weight 0–1 and whether it is up, with its rows {gain 0–2, offset −1…1, invert} keyed by moodKey — and, for the song's lanes, which moods that are up reshape which lane. ${MOODS_RULE} A two-mood lane needs the order, so keep it. version is the lanes feed's moodsVersion. Read-only.`,
    inputSchema: obj({ song: str('the song whose lanes the moods are matched to; empty = the active song'), all: bool('every row of the project, not only the song\'s lanes') }),
    run: async (a) => {
      only(a, ['song', 'all']);
      if (a.all !== undefined && typeof a.all !== 'boolean') throw new Error('all must be true or false');
      const { useMoods } = await import('./moods');
      const { E, songDataFor, trackLabel } = await import('./state');
      const { moodKeyOf } = await import('./parameterEvaluation');
      const { moodsBlock } = await import('./lanesFeed');
      const { fnv } = await import('./notchBridge');
      const { exportLanes, moodAmount, moodReach } = await import('./lightactExport');
      let song: { id: string; name: string } | null = null;
      try { song = resolveSongRef(a.song).song; } catch (e) { if (String(a.song ?? '').trim()) throw e; }
      const active = !!song && song.id === E.songId;
      const d = song ? songDataFor(song.id) : null;
      const tracks = song ? (active ? E.kfTracks : d!.kfTracks) : [];
      const groups = song ? (active ? E.paramGroups : d!.paramGroups) : [];
      const moods = useMoods.getState().moods;
      const keys = a.all === true ? new Set(moods.flatMap((m) => Object.keys(m.mods ?? {}))) : new Set(tracks.map((t) => moodKeyOf(t)));
      const block = moodsBlock(moods, keys);
      const reach = moodReach(moods, exportLanes(tracks, groups));
      return {
        version: 'm' + fnv(JSON.stringify(block)),
        song: song ? { id: song.id, name: song.name } : null,
        moods: block.map((m) => ({ ...m, amount: m.weight > 0 ? moodAmount(m.weight) : '0 %' })),
        lanes: tracks.map((tr, i) => ({
          id: tr.id, name: trackLabel(tr, i), moodKey: moodKeyOf(tr),
          reachedBy: reach.filter((r) => r.lanes.some((l) => l.track === tr)).map((r) => { const m = r.mood as (typeof moods)[number]; return { id: m.id, name: m.name, weight: m.weight }; }),
        })),
        rule: MOODS_RULE,
      };
    },
  },
  {
    name: 'lane_values',
    description: 'Every KEYFRAMES lane of a song at one time: raw (its keys, or a keyless lane\'s constant) and shaped (after the moods that are up) — what ROUTING would send before RESPONSE, for every lane, routed or not. t is in song seconds without the TC offset; it defaults to the active song\'s playhead (a running FILLER\'s place in its loop), and a song that is not active needs it. Read-only.',
    inputSchema: obj({ song: str('song id or name; empty = the active song'), t: num('song time in seconds (no TC offset); default the playhead of the active song') }),
    run: async (a) => {
      only(a, ['song', 't']);
      if (a.t !== undefined && (typeof a.t !== 'number' || !Number.isFinite(a.t) || a.t < 0)) throw new Error('t must be a number of seconds');
      const { song } = resolveSongRef(a.song);
      const { E, songDataFor, trackLabel } = await import('./state');
      const { useTransport } = await import('./clock');
      // a running FILLER [0.58.0]: the active entry's playhead is its place in its loop
      const { engineNow, fillerRunning } = await import('./fillers');
      const { playedAnalysis } = await import('./songRef');
      const { EVALUATOR_VERSION, evaluateScalar, moodKeyOf, sampleKeys } = await import('./parameterEvaluation');
      const { secondsToBeat } = await import('./tempoMap');
      const { constantForTrack } = await import('./parameterGroups');
      const { useMoods } = await import('./moods');
      const { routeActive, routesReading } = await import('./routing');
      const active = song.id === E.songId;
      if (a.t === undefined && !active) throw new Error(`"${song.name}" is not the active song — pass t (seconds from its start)`);
      const d = songDataFor(song.id);
      const A = active ? E.A : playedAnalysis(song.id, d);
      if (!A) throw new Error(`"${song.name}" is not analysed yet — activate_song analyses it`);
      const t = a.t !== undefined ? (a.t as number) : engineNow();
      const timing = { beatDur: A.beatDur, tempoMap: A.tempoMap };
      const beat = secondsToBeat(timing, t);
      const tracks = active ? E.kfTracks : d.kfTracks;
      const groups = active ? E.paramGroups : d.paramGroups;
      const moods = useMoods.getState().moods;
      return {
        song: { id: song.id, name: song.name }, t, beat, playing: active && (useTransport.getState().playing || fillerRunning()), evaluator: EVALUATOR_VERSION,
        moodsUp: moods.filter((m) => m.weight > 0).length,
        lanes: tracks.map((tr, index) => {
          const c = constantForTrack(tr.id, groups);
          return {
            id: tr.id, index, storedName: tr.name, name: trackLabel(tr, index), moodKey: moodKeyOf(tr),
            raw: tr.keys.length ? sampleKeys(tr.keys, beat, tr.smooth) : (c ?? 0),
            shaped: evaluateScalar(tr, timing, moods, t, c),
            keyless: !tr.keys.length,
            routes: active ? routesReading('kf:' + tr.id).filter((m) => routeActive(m)).length : null,
          };
        }),
      };
    },
  },
];
