/**
 * BACKUP STRUKTURE [0.43.0] — DECK SYNC at a takeover (§2.12 decksync): the computer that takes over adopts the LIVE
 * computer's FOLLOW — its player, song and lead, engaged and started — and holds it while it joins the players (about
 * 4 s): what a listen-only snapshot says (the deck "not playing", no deck at all) neither pauses nor releases the running
 * transport until the network is joined and the player's status is younger than 1 s — at most 10 s. Then FOLLOW goes on
 * as if it had always followed: the running transport is not re-seeked, and the deck's next stop pauses it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// (the settings and the app store first: the engine's import cycle through DECK VIEWER's waveforms loads in the app's order)
import '@/settings/settings';
import { useApp } from '@/store/app';
import { adoptDeckFollow, deckFollowMemory, resetDeckFollowForTest, runDeckFollowForTest, setDeckSync, useDeckSync, type DjSnapshot } from './deckSync';
import { DECK_HOLD_MAX_MS } from './deckFollow';
import { deckSyncEngaged } from './deckSyncState';
import { now, pause, play, seekTo, setRateLive, setTransportOwner, useTransport } from './clock';
import { resetBackupGateForTest } from './backupGate';
import { emitInbox, registerRoleStep, resetBackupHooksForTest, runRoleSteps } from './backupHooks';
import { logEntries } from '@/log/log';
import { perfClock } from '@/test/gateTestKit';
import type { DjDeck, DjTrack } from './deckMatch';
import type { BackupLiveState } from './backupProtocol';

const track: DjTrack = {
  state: 'ok', error: '', sourcePlayer: 2, slot: 3, trackType: 1, rekordboxId: 77, title: 'Night Drive', artist: '', album: '', key: '', genre: '',
  durationSec: 245, bpm: 124, beats: 500, firstBeatSec: 0.3,
};
const deck = (p: Partial<DjDeck> = {}): DjDeck => ({
  player: 2, name: 'CDJ-3000', ip: '', playing: true, playState: 3, onAir: true, onAirFromMixer: true, master: true, synced: false,
  pitchPercent: 0, trackBpm: 124, effectiveBpm: 124, beat: 1, beatInBar: 1, positionSec: 30, precise: true, gridTimed: false, trackLengthSec: 245,
  playingForMs: 1000, onAirForMs: 1000, statusAgeMs: 10, track, ...p,
});
const snap = (decks: DjDeck[], o: Partial<DjSnapshot> = {}): DjSnapshot => ({
  ok: true, enabled: true, running: true, state: 'joined', message: '', error: '', joined: true, ourDevice: 5, interfaceIp: '', interfaceName: '',
  mixerPresent: false, mixerName: '', lastPacketAgeMs: 10, statusPackets: 1, beatPackets: 1, positionPackets: 1, devices: [], decks, ...o,
});
/** what a computer that has not joined the players yet hears: no status — "not playing", no status age */
const listenOnly = (p: Partial<DjDeck> = {}) => snap([deck({ playing: false, playState: 0, statusAgeMs: null, ...p })], { joined: false, state: 'joining' });

let perf: ReturnType<typeof perfClock>;
let A = '';
const deckLines = () => logEntries().filter((e) => e.src === 'deck sync').map((e) => e.msg);

beforeEach(() => {
  perf = perfClock(50000);
  setTransportOwner('local', 'test');
  delete window.__STRUKTURE_BACKUP_BOOT__;
  resetBackupGateForTest();
  resetDeckFollowForTest();
  if (useTransport.getState().playing) pause();
  setRateLive(1);
  useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().addSong({ name: 'Night Drive', dur: 245, bpm: 124, nEv: 0, source: '' });
  A = useApp.getState().songs[0].id;
  useApp.setState({ activeSong: 0, ready: true });
  useApp.getState().setSongDj(0, { title: 'Night Drive', via: 'xml' });
  useTransport.setState({ dur: 245 });
  setDeckSync({ on: true, follow: true, mode: 'master', pitch: true });
  // the takeover's transport: the song playing at 30 s, as the LIVE computer left it
  seekTo(30);
  play();
});
afterEach(() => {
  if (useTransport.getState().playing) pause();
  resetDeckFollowForTest();
  resetBackupHooksForTest();
  useApp.setState({ songs: [], activeSong: 0 });
  useTransport.setState({ dur: 60 });
  perf.restore();
});

describe('DECK SYNC FOLLOW adopted at a takeover', () => {
  it('holds through the join: a listen-only "not playing" and a missing deck neither pause nor release; heard, it follows on without a re-seek', () => {
    expect(adoptDeckFollow({ player: 2, songIndex: 0, songId: A, lead: 0.04 })).toBe('held');
    expect(deckFollowMemory()).toMatchObject({ player: 2, songIndex: 0, songId: A, lead: 0.04, engaged: true, started: true });
    expect([deckSyncEngaged(), useDeckSync.getState().following]).toEqual([true, 2]);
    const lines = deckLines().length;
    perf.step(1000); runDeckFollowForTest(listenOnly({ positionSec: 31 }));
    perf.step(1000); runDeckFollowForTest(snap([], { joined: false, state: 'joining' }));
    expect(useDeckSync.getState().following).toBe(2);              // the panel still names the adopted player
    perf.step(1000); runDeckFollowForTest(snap([deck({ playing: false, statusAgeMs: 1500, positionSec: 33 })]));   // joined, its status old
    expect(useTransport.getState().playing).toBe(true);
    expect(now()).toBeCloseTo(33, 6);                              // it ran on: nothing paused, parked or re-seeked
    expect(deckLines().slice(lines)).toEqual([]);
    expect(deckSyncEngaged()).toBe(true);
    // the players talk to this computer now: FOLLOW goes on from the running transport
    perf.step(600); runDeckFollowForTest(snap([deck({ positionSec: 33.61 })]));
    expect(deckLines().slice(lines)).toEqual(['DECK SYNC · player 2 heard — FOLLOW goes on from here']);
    expect([useTransport.getState().playing, Math.round(now() * 100) / 100]).toEqual([true, 33.6]);
    // adopted engaged: the deck's next stop pauses the transport (one never adopted would ignore it)
    perf.step(40); runDeckFollowForTest(snap([deck({ playing: false, positionSec: 33.64 })]));
    expect(useTransport.getState().playing).toBe(false);
    expect(deckLines().at(-1)).toMatch(/^DECK SYNC · player 2 stopped — paused at 33\.64 s/);
  });

  it('at most 10 s: never heard, FOLLOW then goes by what the network says', () => {
    adoptDeckFollow({ player: 2, songIndex: 0, songId: A, lead: 0 });
    for (let t = 1000; t < DECK_HOLD_MAX_MS; t += 1000) { perf.step(1000); runDeckFollowForTest(listenOnly()); }
    expect(useTransport.getState().playing).toBe(true);
    perf.step(1001); runDeckFollowForTest(listenOnly({ positionSec: 40 }));
    expect(deckLines().some((l) => l === 'DECK SYNC · player 2 not heard 10 s after the takeover — FOLLOW goes by what the network says')).toBe(true);
    expect(useTransport.getState().playing).toBe(false);           // the deck says stopped: parked, as FOLLOW does
  });

  it('nothing adopted with FOLLOW off here; a deck MIX hears needs no join and is not held', () => {
    setDeckSync({ follow: false });
    expect(adoptDeckFollow({ player: 2, songIndex: 0, songId: A, lead: 0 })).toBeNull();
    expect(deckSyncEngaged()).toBe(false);
    setDeckSync({ on: false, mix: true, follow: true, mode: 'mix' });
    expect(adoptDeckFollow({ player: 21, songIndex: 0, songId: A, lead: 0 })).toBe('adopted');
    runDeckFollowForTest(snap([], { enabled: false, running: false, joined: false, state: 'off' }));
    expect(useTransport.getState().playing).toBe(false);           // no hold: no deck heard in the mix, FOLLOW lets go at once
    setDeckSync({ on: true, mix: false, mode: 'master' });
  });

  it('the decksync step: a computer that stood by adopts the LIVE computer\'s FOLLOW from its live state, and the LOG says it holds', async () => {
    window.__STRUKTURE_BACKUP_BOOT__ = { enabled: true, designation: 'BACKUP', holds: { osc: true, dmx: true, midi: true, audio: true } };
    resetBackupGateForTest();
    const { startBackupFollow } = await import('./backupFollow');
    const stop = startBackupFollow();
    const order: string[] = [];
    registerRoleStep('decksync', () => { order.push(String(deckFollowMemory()?.engaged ?? false)); });
    try {
      await runRoleSteps({ role: 'standby', epoch: 2, cause: 'boot', forced: false });
      const state: BackupLiveState = {
        v: 1, lv: 4, blackout: false, overrides: [], moods: { version: 0, weights: {} }, resolumeLive: false, notchLive: false, unrealLive: false, arena: null,
        cue: { songId: A, cueT: 30 }, playedSong: A, driver: 'deck', deck: { player: 2, songIndex: 0, songId: A, lead: 0.06, trimMs: 0, engaged: true, started: true }, tc: [],
      };
      emitInbox({ kind: 'live', lv: 4, state });
      await runRoleSteps({ role: 'live', epoch: 3, cause: 'quiet', forced: false, stoodBy: true });
      expect(deckFollowMemory()).toMatchObject({ player: 2, lead: 0.06, engaged: true, started: true });
      expect(order).toEqual(['true']);                             // adopted in its own step, before the steps after it
      expect(logEntries().some((e) => e.src === 'backup' && e.msg === 'BACKUP — DECK SYNC holds FOLLOW until player 2 is heard again (joining the players, about 4 s)')).toBe(true);
      expect(useTransport.getState().playing).toBe(true);
    } finally { stop(); delete window.__STRUKTURE_BACKUP_BOOT__; resetBackupGateForTest(); setTransportOwner('local', 'test'); }
  });
});
