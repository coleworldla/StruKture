/**
 * The page's one pusher to a plugin bridge [0.41.0]: the transport (every 50 ms while it runs and at once on a
 * change), the lanes (keys bodies, as they change) and the moods (a small message of their own, so a fader ride never
 * rebuilds or resends the lanes). The native server keeps the last of each, serves every new pairing from them, sends
 * the transport to the program 20 times a second from its own thread and runs the position on between pushes.
 *
 * Made once for each bridge [0.72.0] — unrealFeed.ts for UNREAL BRIDGE, blenderFeed.ts for BLENDER BRIDGE — with a state
 * of its own, so one bridge's pushes never wait on the other's. The bridge's store starts it once the bridge runs (TEST
 * LIVE on or off) and stops it with the bridge. Every call into the host is gated with hasNativeFunction, so a page on an
 * older host pushes nothing. Pushes write no LOG line of their own but two: a push that fails says so once (and again
 * only after one went through), and a song switch the program is held through says so once (and once more when the
 * engine did not take that song).
 */
import { hasNativeFunction, invoke, isNative } from '@/bridge/juce';
import { heardFollowAt, useTransport } from './clock';
import { E } from './state';
import { useApp } from '@/store/app';
import { useKeyframes } from './keyframes';
import { useMoods } from './moods';
import { useProject } from './projectStore';
import { useSettings } from '@/settings/settings';
import { routingStreaming } from './routing';
import { songSwitchingIn, songSwitchNotTaken, transportReading } from './transportReading';
import { currentLanesFeed, moodsBodyFor } from './lanesFeedSource';
import { clearLogOnce, log, logOnce } from '@/log/log';
import { bridgeAvailable, type BridgeOp, type BridgeProduct } from './bridgeProduct';
import type { UnrealSetResult, UnrealTransportPush } from './unrealProtocol';
import type { LanesFeed } from './lanesFeedTypes';

/** Why a transport push went out (information only: the native host detects its own kicks). */
export type TransportCause = 'start' | 'tick' | 'play' | 'pause' | 'seek' | 'scrub' | 'loop' | 'song' | 'rate' | 'streaming';

export const LANES_DEBOUNCE_MS = 100, LANES_BIG_GAP_MS = 500, LANES_BIG_BYTES = 512 * 1024, MOODS_DEBOUNCE_MS = 100, TRANSPORT_TICK_MS = 50, CLOCK_MAP_MS = 10000;
/** a clock ping slower than this round trip says too little about when the host read it */
const CLOCK_MAX_RTT_MS = 50;
const CLOCK_SAMPLES = 6;

/** The pusher of one bridge: its transport reading, its start and its flush. */
export interface BridgeFeed {
  transportState(cause: TransportCause): UnrealTransportPush;
  startFeed(): () => void;
  flushFeed(opts?: { baked?: boolean }): Promise<{ version: string; keysVersion: string; moodsVersion: string; feed: LanesFeed }>;
}

export function makeBridgeFeed(P: BridgeProduct): BridgeFeed {
  const fn = (op: BridgeOp): string => P.native + op;
  const can = (name: string): boolean => isNative() && hasNativeFunction(name);

  // ---------- the clock map: the page's performance.now() on StruKture's steady clock ----------

  let clockSamples: { rtt: number; offset: number }[] = [];
  /** StruKture's mono seconds − performance.now() / 1000, from the ping with the smallest round trip of the last six */
  let clockOffset: number | null = null;

  async function mapClock(): Promise<void> {
    if (!can(fn('Clock'))) return;
    const a = performance.now();
    let r: { monoSec?: unknown } | null;
    try { r = await invoke<{ monoSec?: unknown }>(fn('Clock'), [a]); } catch { return; }
    const b = performance.now();
    const mono = Number(r?.monoSec);
    if (stopped || !Number.isFinite(mono) || b - a > CLOCK_MAX_RTT_MS) return;
    clockSamples = [...clockSamples, { rtt: b - a, offset: mono - (a + b) / 2000 }].slice(-CLOCK_SAMPLES);
    clockOffset = clockSamples.reduce((m, s) => (s.rtt < m.rtt ? s : m)).offset;
  }

  // ---------- the transport ----------

  /**
   * The transport push for this instant. Playing, the position is the one heard (heardFollowAt): one output latency after
   * a play, a seek or a loop wrap the target is not heard yet, so the push carries the target with `holdSec` — the
   * native side and the program hold there until it is heard, never showing what comes before it [0.41.0].
   *
   * While a song switch is under way (transportReading: the clock already holds the incoming song at 0 s, the engine
   * still the previous song's lanes) it is the last push held: its song, paused where it had got to (a hold it carried
   * held first) — the program holds its last pose until the next song is in, never the previous song at the new song's 0 s.
   */
  function transportState(cause: TransportCause): UnrealTransportPush {
    const r = transportReading();
    const mono = clockOffset !== null ? { pageMonoSec: r.perfMs / 1000 + clockOffset } : {};
    if (r.switching && last) {
      const h = last;
      let p = h.positionSec;
      if (h.playing) {
        p = expectedAt(h, r.perfMs);
        if (h.loopEnabled && h.loopEndSec > h.loopStartSec && h.positionSec < h.loopEndSec && p >= h.loopEndSec) p = h.loopStartSec + ((p - h.loopStartSec) % (h.loopEndSec - h.loopStartSec));
        p = Math.max(0, h.durationSec > 0 ? Math.min(h.durationSec, p) : p);
      }
      return {
        positionSec: p, playing: false, rate: h.rate, durationSec: h.durationSec,
        loopEnabled: h.loopEnabled, loopStartSec: h.loopStartSec, loopEndSec: h.loopEndSec,
        song: h.song, ...mono, pageWallMs: Math.round(r.wallSec * 1000), streaming: routingStreaming(r.playing), cause,
      };
    }
    const heard = r.playing ? heardFollowAt(r.perfMs) : { pos: r.positionSec, holdSec: 0 };
    return {
      positionSec: heard.pos, ...(heard.holdSec > 0 ? { holdSec: heard.holdSec } : {}), playing: r.playing, rate: r.rate, durationSec: r.durationSec,
      loopEnabled: !!r.loop, loopStartSec: r.loop?.a ?? 0, loopEndSec: r.loop?.b ?? r.durationSec,
      song: r.songId ? { id: r.songId, name: r.songName ?? '' } : null,
      ...mono,
      pageWallMs: Math.round(r.wallSec * 1000),
      streaming: routingStreaming(r.playing),
      cause,
    };
  }

  /** A cause waiting behind a push in flight: the weightier one wins. */
  const RANK: TransportCause[] = ['tick', 'scrub', 'streaming', 'play', 'pause', 'rate', 'loop', 'song', 'seek', 'start'];

  let stopped = true;
  let inFlight = false;
  let again: TransportCause | null = null;
  let last: UnrealTransportPush | null = null;
  let lastAt = 0;
  /** the weightiest cause of the transport changes made by the call that is running: they go as one push once it is done */
  let soon: TransportCause | null = null;

  /** the song a switch was under way to when a push last went (null: none) — the LOG says when the program holds for one */
  let heldFor: string | null = null;

  const songNamed = (id: string | null): string => useApp.getState().songs.find((s) => s.id === id)?.name ?? String(id);

  /**
   * A push held through a song switch says so in the LOG once [W12], and the end of a switch whose own activation ended
   * it without the engine taking the song (an analysis that failed) once more: the program follows what StruKture sends again.
   * A switch that ends any other way (the engine took that song, or the operator picked another while it loaded) ends
   * the hold with no line — that song did not fail (X4).
   */
  function noteHold(st: UnrealTransportPush): void {
    const sw = songSwitchingIn();
    if (sw === heldFor) return;
    if (sw) log('info', P.key, `${P.bridge} — ${P.app} holds its last pose${st.song && st.song.id !== sw ? ` (“${st.song.name}” at ${st.positionSec.toFixed(1)} s)` : ''} while “${songNamed(sw)}” loads`);
    else if (heldFor && songSwitchNotTaken() === heldFor) log('warn', P.key, `${P.bridge} — “${songNamed(heldFor)}” did not load, so ${P.app} follows StruKture again${E.songId ? `: the lanes of “${songNamed(E.songId)}”` : ''}`);
    heldFor = sw;
  }

  function pushTransport(cause: TransportCause): void {
    if (stopped || !can(fn('Transport'))) return;
    if (inFlight) { if (!again || RANK.indexOf(cause) > RANK.indexOf(again)) again = cause; return; }
    const st = transportState(cause);
    noteHold(st);
    inFlight = true; last = st; lastAt = performance.now();
    void invoke(fn('Transport'), [st]).catch(() => undefined).finally(() => {
      inFlight = false;
      if (again) { const c = again; again = null; pushTransport(c); }
    });
  }

  /**
   * A transport change goes once the call that made it is done [0.41.0], as one push with what the transport is then:
   * seekTo, a loop wrap and a TEMPO step pause and play again in one call; Transport › Start, DECK SYNC and TC FOLLOW move
   * a playhead and play it; MCP stop pauses and moves to 0 s. Each is one push — never a paused frame between (V2). A
   * pause and a play in one call are a seek.
   */
  function pushSoon(cause: TransportCause): void {
    if (soon === 'pause' && cause === 'play') cause = 'seek';
    if (soon && RANK.indexOf(soon) >= RANK.indexOf(cause)) return;
    const queued = soon !== null;
    soon = cause;
    if (!queued) queueMicrotask(() => { const c = soon; soon = null; if (c) pushTransport(c); });
  }

  /** where the last push puts the playhead at `at` (performance.now ms): held for its holdSec, then running */
  function expectedAt(p: UnrealTransportPush, at: number): number {
    return p.positionSec + Math.max(0, (at - lastAt) / 1000 - (p.holdSec ?? 0)) * p.rate;
  }

  /**
   * Every 50 ms: what no store change says — a song or a speed (DECK SYNC moves the rate without a TEMPO step), ROUTING
   * starting or stopping, a scrub while paused (it moves the clock without a store change), the playing position off its
   * extrapolation by more than 5 ms (a re-anchor), and a keep-alive every 500 ms playing, every second paused.
   */
  function tick(): void {
    if (stopped) return;
    checkSong();
    if (!last) { pushTransport('tick'); return; }
    const st = transportState('tick');
    const at = performance.now();
    let cause: TransportCause | null = null;
    if ((st.song?.id ?? null) !== (last.song?.id ?? null)) cause = 'song';
    else if (st.playing !== last.playing) cause = st.playing ? 'play' : 'pause';
    else if (Math.abs(st.rate - last.rate) > 1e-6) cause = 'rate';
    else if (st.streaming !== last.streaming) cause = 'streaming';
    else if (!st.playing && Math.abs(st.positionSec - last.positionSec) > 0.0005) cause = 'scrub';
    else if (st.playing && Math.abs(st.positionSec - expectedAt(last, at)) > 0.005) cause = 'tick';
    else if (at - lastAt >= (st.playing ? 500 : 1000)) cause = 'tick';
    if (cause) pushTransport(cause);
  }

  // ---------- the lanes (keys bodies) and the moods ----------

  let lastKeysVersion = '';
  /** the song of the keys body last handed to the bridge (undefined: none yet) */
  let lastKeysSong: string | null | undefined;
  let lastMoodsSent = '';
  let lastSongId: string | null = null;
  let lanesTimer: ReturnType<typeof setTimeout> | null = null;
  let moodsTimer: ReturnType<typeof setTimeout> | null = null;
  let lastLanesAt = 0, lastLanesBytes = 0, lastMoodsAt = 0;

  const songName = (feed: LanesFeed): string => feed.song?.name ?? 'no song';

  function pushFailed(error: string): void {
    logOnce('warn', P.key, `${P.key}-feed-push`, `${P.bridge} — the lanes could not be handed to the bridge (${error}); ${P.app} keeps the last lanes it had`);
  }

  /** The active song's keys body, when its version is not the one the bridge has. */
  function pushLanes(): void {
    if (lanesTimer) { clearTimeout(lanesTimer); lanesTimer = null; }
    if (stopped || !can(fn('SetLanes'))) return;
    const songId = E.songId;
    let built;
    try { built = currentLanesFeed(songId, { kind: 'keys' }); } catch (e) { pushFailed((e as Error).message); return; }
    if (built.buildMs > 50) logOnce('warn', P.key, `${P.key}-feed-slow:` + (songId ?? ''), `${P.bridge} — building the lanes of “${songName(built.feed)}” took ${Math.round(built.buildMs)} ms (${built.feed.lanes.length} lanes); edits reach ${P.app} that much later`);
    if (built.tooBig) {
      // the bridge keeps the body it has: an earlier version of this song's lanes plays on; another song's never plays
      // under this song's transport (a keys body plays only under a transport of its own song) — the program holds its pose
      const name = songName(built.feed);
      const then = lastKeysSong === songId && lastKeysVersion ? `${P.app} plays the last lanes of “${name}” it was given` : `${P.app} holds its last pose while “${name}” is the song`;
      logOnce('warn', P.key, `${P.key}-feed-big:` + (songId ?? ''), `${P.bridge} — the lanes of “${name}” are over 4 MB as JSON, so they do not go to ${P.app} — ${then}: fewer keys or fewer lanes`);
      return;
    }
    clearLogOnce(`${P.key}-feed-big:` + (songId ?? ''));
    if (built.version === lastKeysVersion) return;
    const version = built.version;
    lastKeysVersion = version; lastKeysSong = songId; lastLanesAt = performance.now(); lastLanesBytes = built.bytes;
    void invoke<UnrealSetResult>(fn('SetLanes'), [built.body, version, songId, 'keys']).then((r) => {
      if (r && r.ok) { clearLogOnce(`${P.key}-feed-push`); return; }
      if (lastKeysVersion === version) lastKeysVersion = '';
      pushFailed(r?.error || 'no answer');
    }, (e: Error) => {
      if (lastKeysVersion === version) lastKeysVersion = '';
      pushFailed(e?.message || String(e));
    });
    // the moods message names the keys body it shapes, and the song's mood keys may have changed with it
    pushMoods();
  }

  /** An edit arms one timer (the first edit decides); after a body over 512 KiB, half a second between pushes. */
  function lanesSoon(): void {
    if (stopped || lanesTimer) return;
    let wait = LANES_DEBOUNCE_MS;
    if (lastLanesBytes > LANES_BIG_BYTES) wait = Math.max(wait, lastLanesAt + LANES_BIG_GAP_MS - performance.now());
    lanesTimer = setTimeout(() => { lanesTimer = null; pushLanes(); }, wait);
  }

  /** The moods message of the active song, when it changed. */
  function pushMoods(): void {
    if (moodsTimer) { clearTimeout(moodsTimer); moodsTimer = null; }
    if (stopped || !can(fn('SetMoods'))) return;
    const songId = E.songId;
    let m;
    try { m = moodsBodyFor(songId); } catch (e) { pushFailed((e as Error).message); return; }
    const sent = `${songId}|${m.version}|${m.keysVersion}`;
    if (sent === lastMoodsSent) return;
    lastMoodsSent = sent; lastMoodsAt = performance.now();
    void invoke<UnrealSetResult>(fn('SetMoods'), [m.body, m.version, songId, m.keysVersion]).then((r) => {
      if (r && r.ok) { clearLogOnce(`${P.key}-feed-push`); return; }
      if (lastMoodsSent === sent) lastMoodsSent = '';
      pushFailed(r?.error || 'no answer');
    }, (e: Error) => {
      if (lastMoodsSent === sent) lastMoodsSent = '';
      pushFailed(e?.message || String(e));
    });
  }

  /** A fader ride: at most ten small messages a second, never a lanes body. */
  function moodsSoon(): void {
    if (stopped || moodsTimer) return;
    const wait = Math.max(MOODS_DEBOUNCE_MS, lastMoodsAt + MOODS_DEBOUNCE_MS - performance.now());
    moodsTimer = setTimeout(() => { moodsTimer = null; pushMoods(); }, wait);
  }

  /**
   * Another active song: its lanes go at once — before the transport says `song` — and its moods with them. the program plays a
   * keys body only under a transport of its own song, so the transport between the two (the old song with the new lanes'
   * version) and a song whose lanes are over 4 MB (the new song with the old lanes' version) are a held pose, not one
   * song's lanes at the other's playhead.
   */
  function checkSong(): void {
    if (stopped || E.songId === lastSongId) return;
    lastSongId = E.songId;
    pushLanes();
    pushMoods();
    pushTransport('song');
  }

  // ---------- start and stop ----------

  let stopFn: (() => void) | null = null;

  /** Start pushing (idempotent: a second call returns the same stop); returns the function that stops it. */
  function startFeed(): () => void {
    if (stopFn) return stopFn;
    stopped = false;
    inFlight = false; again = null; last = null; lastAt = 0; soon = null; heldFor = null;
    lastKeysVersion = ''; lastKeysSong = undefined; lastMoodsSent = ''; lastLanesAt = 0; lastLanesBytes = 0; lastMoodsAt = 0;
    lastSongId = E.songId;
    const unsubs = [
      useTransport.subscribe((s, p) => {
        checkSong();
        if (s.playing !== p.playing) pushSoon(s.playing ? 'play' : 'pause');
        else if (s.posRev !== p.posRev) pushSoon('seek');
        else if (s.loopOn !== p.loopOn || s.loopA !== p.loopA || s.loopB !== p.loopB) pushSoon('loop');
        else if (s.dur !== p.dur) pushSoon('song');
        else if (s.rateV !== p.rateV) pushSoon('rate');
      }),
      useKeyframes.subscribe(lanesSoon),
      useApp.subscribe((s, p) => {
        if (s.songs !== p.songs || s.analysisRev !== p.analysisRev) lanesSoon();
        if (s.activeSong !== p.activeSong || s.songs !== p.songs) checkSong();
      }),
      useSettings.subscribe((s, p) => { if (s.set.fps !== p.set.fps) lanesSoon(); }),
      useProject.subscribe((s, p) => { if (s.name !== p.name) lanesSoon(); }),
      useMoods.subscribe(moodsSoon),
    ];
    const ticker = setInterval(tick, TRANSPORT_TICK_MS);
    const clockTimer = setInterval(() => { void mapClock(); }, CLOCK_MAP_MS);
    // the clock map, the keys body, the moods, then the transport — in that order to the host
    void mapClock();
    pushLanes();
    pushMoods();
    pushTransport('start');
    const stop = () => {
      if (stopFn !== stop) return;
      stopFn = null;
      stopped = true;
      for (const u of unsubs) u();
      clearInterval(ticker); clearInterval(clockTimer);
      if (lanesTimer) { clearTimeout(lanesTimer); lanesTimer = null; }
      if (moodsTimer) { clearTimeout(moodsTimer); moodsTimer = null; }
      again = null; last = null; soon = null;
      clockSamples = []; clockOffset = null;
    };
    stopFn = stop;
    return stop;
  }

  function need(name: string): void {
    if (!can(name)) throw new Error(bridgeAvailable(P).reason || `This StruKture host has no ${name} — it is an older build; update StruKture.`);
  }

  /**
   * Push the lanes and the moods now — no wait, no skipping a version the bridge has — and with `baked` the baked body of
   * the active song (BAKE's, the mood-baked keys included) after them. Resolves once the host took them, with the versions
   * that went (the baked one with `baked`) and the feed itself: BAKE names that version in its request and stamps from it.
   */
  async function flushFeed(opts: { baked?: boolean } = {}): Promise<{ version: string; keysVersion: string; moodsVersion: string; feed: LanesFeed }> {
    need(fn('SetLanes')); need(fn('SetMoods'));
    if (lanesTimer) { clearTimeout(lanesTimer); lanesTimer = null; }
    if (moodsTimer) { clearTimeout(moodsTimer); moodsTimer = null; }
    const songId = E.songId;
    const keys = currentLanesFeed(songId, { kind: 'keys' });
    if (keys.tooBig) throw new Error(`the lanes of “${songName(keys.feed)}” are over 4 MB as JSON — fewer keys or fewer lanes`);
    const r1 = await invoke<UnrealSetResult>(fn('SetLanes'), [keys.body, keys.version, songId, 'keys']);
    if (!r1?.ok) { lastKeysVersion = ''; throw new Error(`the bridge did not take the lanes (${r1?.error || 'no answer'})`); }
    lastKeysVersion = keys.version; lastKeysSong = songId; lastLanesAt = performance.now(); lastLanesBytes = keys.bytes;
    const moods = moodsBodyFor(songId);
    const r2 = await invoke<UnrealSetResult>(fn('SetMoods'), [moods.body, moods.version, songId, moods.keysVersion]);
    if (!r2?.ok) { lastMoodsSent = ''; throw new Error(`the bridge did not take the moods (${r2?.error || 'no answer'})`); }
    lastMoodsSent = `${songId}|${moods.version}|${moods.keysVersion}`; lastMoodsAt = performance.now();
    clearLogOnce(`${P.key}-feed-push`);
    if (!opts.baked) return { version: keys.version, keysVersion: keys.feed.keysVersion, moodsVersion: moods.version, feed: keys.feed };
    const baked = currentLanesFeed(songId, { kind: 'baked', bridge: P });
    if (baked.tooBig) throw new Error(`the lanes of “${songName(baked.feed)}” are over 4 MB as JSON even without the mood-baked keys — fewer keys or fewer lanes`);
    const r3 = await invoke<UnrealSetResult>(fn('SetLanes'), [baked.body, baked.version, songId, 'baked']);
    if (!r3?.ok) throw new Error(`the bridge did not take the baked lanes (${r3?.error || 'no answer'})`);
    return { version: baked.version, keysVersion: baked.feed.keysVersion, moodsVersion: baked.feed.moodsVersion ?? moods.version, feed: baked.feed };
  }

  return { transportState, startFeed, flushFeed };
}
